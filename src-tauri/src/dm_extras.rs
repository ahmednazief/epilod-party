use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{lookup_host, TcpStream};

const LINK_PREVIEW_MAX_BYTES: usize = 64 * 1024;
const LINK_PREVIEW_TIMEOUT: Duration = Duration::from_millis(2500);
const LINK_PREVIEW_CACHE_CAP: usize = 50;

pub const DM_MEDIA_CACHE_MAX_BYTES: u64 = 25 * 1024 * 1024;
pub const DM_MEDIA_CACHE_TTL_MS: u64 = 24 * 60 * 60 * 1000;
pub const DM_VOICE_CACHE_TTL_MS: u64 = 30 * 60 * 1000;

const ALLOWED_LINK_HOSTS: &[&str] = &[
    "imdb.com",
    "www.imdb.com",
    "themoviedb.org",
    "www.themoviedb.org",
    "letterboxd.com",
    "www.letterboxd.com",
    "youtube.com",
    "www.youtube.com",
    "youtu.be",
    "myanimelist.net",
    "www.myanimelist.net",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreview {
    pub url: String,
    pub site_name: String,
    pub title: String,
    pub description: String,
    pub image_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedMediaResult {
    pub found: bool,
    pub expired: bool,
    pub mime: String,
    pub data_b64: String,
}

static PREVIEW_CACHE: OnceLock<Mutex<VecDeque<(String, LinkPreview)>>> = OnceLock::new();

fn preview_cache() -> &'static Mutex<VecDeque<(String, LinkPreview)>> {
    PREVIEW_CACHE.get_or_init(|| Mutex::new(VecDeque::with_capacity(LINK_PREVIEW_CACHE_CAP)))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn is_allowed_preview_url(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim();
    let rest = trimmed.strip_prefix("https://")?;
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if host_port.contains('@') || host_port.contains(':') || host_port.is_empty() {
        return None;
    }
    let host = host_port.to_ascii_lowercase();
    if !ALLOWED_LINK_HOSTS.contains(&host.as_str()) {
        return None;
    }
    let clean_path = if path.is_empty() { "/" } else { path };
    if clean_path.contains('\r') || clean_path.contains('\n') || clean_path.contains(' ') {
        return None;
    }
    Some((host, clean_path.to_string()))
}

pub fn is_private_or_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
        }
    }
}

fn decode_html_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .trim()
        .to_string()
}

fn extract_attr(tag: &str, attr_name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    for quote in ['"', '\''] {
        let needle = format!("{attr_name}={quote}");
        if let Some(start) = lower.find(&needle) {
            let val_start = start + needle.len();
            if let Some(rel_end) = tag[val_start..].find(quote) {
                return Some(decode_html_entities(&tag[val_start..val_start + rel_end]));
            }
        }
    }
    None
}

pub fn parse_link_preview_html(url: &str, host: &str, html: &str) -> Option<LinkPreview> {
    let mut og_title = String::new();
    let mut og_desc = String::new();
    let mut og_site = String::new();
    let mut og_image = String::new();

    let mut pos = 0;
    while let Some(rel_start) = html[pos..].find('<') {
        let tag_start = pos + rel_start;
        let Some(rel_end) = html[tag_start..].find('>') else {
            break;
        };
        let tag = &html[tag_start..=tag_start + rel_end];
        let lower = tag.to_ascii_lowercase();
        if lower.starts_with("<meta ") {
            let prop = extract_attr(tag, "property")
                .or_else(|| extract_attr(tag, "name"))
                .unwrap_or_default()
                .to_ascii_lowercase();
            let content = extract_attr(tag, "content").unwrap_or_default();
            if !content.is_empty() {
                match prop.as_str() {
                    "og:title" | "twitter:title" if og_title.is_empty() => og_title = content,
                    "og:description" | "twitter:description" | "description"
                        if og_desc.is_empty() =>
                    {
                        og_desc = content
                    }
                    "og:site_name" if og_site.is_empty() => og_site = content,
                    "og:image" | "twitter:image"
                        if og_image.is_empty() && content.starts_with("https://") =>
                    {
                        og_image = content
                    }
                    _ => {}
                }
            }
        }
        pos = tag_start + rel_end + 1;
    }

    if og_title.is_empty() {
        let lower_html = html.to_ascii_lowercase();
        if let Some(t_start) = lower_html.find("<title") {
            if let Some(gt) = html[t_start..].find('>') {
                let body_start = t_start + gt + 1;
                if let Some(t_end) = lower_html[body_start..].find("</title>") {
                    og_title = decode_html_entities(&html[body_start..body_start + t_end]);
                }
            }
        }
    }

    if og_title.is_empty() {
        return None;
    }

    let fallback_site = host.strip_prefix("www.").unwrap_or(host).to_string();
    Some(LinkPreview {
        url: url.to_string(),
        site_name: if og_site.is_empty() {
            fallback_site
        } else {
            og_site
        },
        title: og_title.chars().take(120).collect(),
        description: og_desc.chars().take(200).collect(),
        image_url: og_image.chars().take(400).collect(),
    })
}

pub async fn fetch_link_preview(url: String) -> Result<LinkPreview, String> {
    let trimmed = url.trim().to_string();
    let (host, path) = is_allowed_preview_url(&trimmed)
        .ok_or_else(|| "URL host is not in preview allowlist".to_string())?;

    if let Ok(guard) = preview_cache().lock() {
        if let Some((_, hit)) = guard.iter().find(|(k, _)| k == &trimmed) {
            return Ok(hit.clone());
        }
    }

    let url_for_task = trimmed.clone();
    let preview = tokio::time::timeout(LINK_PREVIEW_TIMEOUT, async move {
        let addrs: Vec<SocketAddr> = lookup_host((host.as_str(), 443))
            .await
            .map_err(|e| format!("DNS lookup failed: {e}"))?
            .collect();
        let valid_addr = addrs
            .into_iter()
            .find(|a| !is_private_or_disallowed_ip(a.ip()))
            .ok_or_else(|| "Blocked non-public IP address".to_string())?;

        let stream = TcpStream::connect(valid_addr)
            .await
            .map_err(|e| format!("Connect failed: {e}"))?;
        let connector = native_tls::TlsConnector::new().map_err(|e| format!("TLS init failed: {e}"))?;
        let tls_connector = tokio_native_tls::TlsConnector::from(connector);
        let mut tls = tls_connector
            .connect(&host, stream)
            .await
            .map_err(|e| format!("TLS handshake failed: {e}"))?;

        let req = format!(
            "GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: EpilodParty/1.0\r\nAccept: text/html\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n"
        );
        tls.write_all(req.as_bytes())
            .await
            .map_err(|e| format!("Write failed: {e}"))?;

        let mut buf = Vec::with_capacity(16 * 1024);
        let mut chunk = [0u8; 4096];
        while buf.len() < LINK_PREVIEW_MAX_BYTES {
            let n = tls.read(&mut chunk).await.unwrap_or(0);
            if n == 0 {
                break;
            }
            let take = n.min(LINK_PREVIEW_MAX_BYTES - buf.len());
            buf.extend_from_slice(&chunk[..take]);
            if buf
                .windows(7)
                .any(|w| w.eq_ignore_ascii_case(b"</head>"))
            {
                break;
            }
        }

        let raw = String::from_utf8_lossy(&buf);
        let body = raw
            .split_once("\r\n\r\n")
            .map(|(_, b)| b)
            .unwrap_or(&raw);
        parse_link_preview_html(&url_for_task, &host, body)
            .ok_or_else(|| "No preview metadata found".to_string())
    })
    .await
    .map_err(|_| "Link preview timed out".to_string())??;

    if let Ok(mut guard) = preview_cache().lock() {
        if guard.len() >= LINK_PREVIEW_CACHE_CAP {
            guard.pop_front();
        }
        guard.push_back((trimmed, preview.clone()));
    }
    Ok(preview)
}

fn sanitize_media_id(raw: &str) -> Result<String, String> {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(48)
        .collect();
    if clean.is_empty() {
        Err("Invalid media id".to_string())
    } else {
        Ok(clean)
    }
}

#[derive(Serialize, Deserialize)]
struct CachedMediaEnvelope {
    mime: String,
    data_b64: String,
    created_at_ms: u64,
}

pub fn prune_dm_media_cache_in(dir: &Path, current_ms: u64) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }
    let mut entries: Vec<(PathBuf, u64, u64)> = Vec::new();
    let rd = fs::read_dir(dir).map_err(|e| format!("Failed reading dm_media_cache: {e}"))?;
    for entry in rd.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let age = current_ms.saturating_sub(modified_ms);
        if age > DM_MEDIA_CACHE_TTL_MS {
            let _ = fs::remove_file(&path);
            continue;
        }
        if age > DM_VOICE_CACHE_TTL_MS {
            let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if fname.ends_with(".aud.json") {
                let _ = fs::remove_file(&path);
                continue;
            }
        }
        entries.push((path, meta.len(), modified_ms));
    }

    let mut total: u64 = entries.iter().map(|(_, len, _)| *len).sum();
    if total > DM_MEDIA_CACHE_MAX_BYTES {
        entries.sort_by_key(|(_, _, ts)| *ts);
        for (path, len, _) in entries {
            if total <= DM_MEDIA_CACHE_MAX_BYTES {
                break;
            }
            if fs::remove_file(&path).is_ok() {
                total = total.saturating_sub(len);
            }
        }
    }
    Ok(())
}

pub fn put_dm_media_cache_in(
    dir: &Path,
    media_id: &str,
    mime: &str,
    data_b64: &str,
    created_at_ms: u64,
) -> Result<(), String> {
    let clean_id = sanitize_media_id(media_id)?;
    fs::create_dir_all(dir).map_err(|e| format!("Failed creating dm_media_cache: {e}"))?;
    let envelope = CachedMediaEnvelope {
        mime: mime.trim().to_string(),
        data_b64: data_b64.trim().to_string(),
        created_at_ms,
    };
    let json = serde_json::to_string(&envelope).map_err(|e| format!("Serialize error: {e}"))?;
    let is_audio = mime.trim().to_ascii_lowercase().starts_with("audio/");
    let ext = if is_audio { "aud.json" } else { "img.json" };
    let path = dir.join(format!("{clean_id}.{ext}"));
    fs::write(&path, json.as_bytes()).map_err(|e| format!("Write media cache failed: {e}"))?;
    prune_dm_media_cache_in(dir, now_ms())?;
    Ok(())
}

pub fn get_dm_media_cache_in(dir: &Path, media_id: &str) -> Result<CachedMediaResult, String> {
    let clean_id = sanitize_media_id(media_id)?;
    let candidates = [
        dir.join(format!("{clean_id}.img.json")),
        dir.join(format!("{clean_id}.aud.json")),
        dir.join(format!("{clean_id}.json")),
    ];
    let Some(path) = candidates.into_iter().find(|p| p.exists()) else {
        return Ok(CachedMediaResult {
            found: false,
            expired: true,
            mime: String::new(),
            data_b64: String::new(),
        });
    };
    let raw = fs::read_to_string(&path).map_err(|e| format!("Read media cache failed: {e}"))?;
    let env: CachedMediaEnvelope =
        serde_json::from_str(&raw).map_err(|e| format!("Corrupt media cache: {e}"))?;
    let age = now_ms().saturating_sub(env.created_at_ms);
    let ttl_ms = if env.mime.starts_with("audio/") {
        DM_VOICE_CACHE_TTL_MS
    } else {
        DM_MEDIA_CACHE_TTL_MS
    };
    if age > ttl_ms {
        let _ = fs::remove_file(&path);
        return Ok(CachedMediaResult {
            found: false,
            expired: true,
            mime: String::new(),
            data_b64: String::new(),
        });
    }
    Ok(CachedMediaResult {
        found: true,
        expired: false,
        mime: env.mime,
        data_b64: env.data_b64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn allowlist_and_ssrf_guards() {
        assert!(is_allowed_preview_url("https://www.imdb.com/title/tt0133093/").is_some());
        assert!(is_allowed_preview_url("https://youtu.be/dQw4w9WgXcQ").is_some());
        assert!(is_allowed_preview_url("http://www.imdb.com/title/tt0133093/").is_none());
        assert!(is_allowed_preview_url("https://evil.example.com/phish").is_none());
        assert!(is_allowed_preview_url("https://127.0.0.1:8080/secret").is_none());

        assert!(is_private_or_disallowed_ip(IpAddr::V4(Ipv4Addr::new(
            127, 0, 0, 1
        ))));
        assert!(is_private_or_disallowed_ip(IpAddr::V4(Ipv4Addr::new(
            10, 0, 0, 5
        ))));
        assert!(is_private_or_disallowed_ip(IpAddr::V4(Ipv4Addr::new(
            192, 168, 1, 1
        ))));
        assert!(is_private_or_disallowed_ip(IpAddr::V6(Ipv6Addr::LOCALHOST)));
        assert!(!is_private_or_disallowed_ip(IpAddr::V4(Ipv4Addr::new(
            13, 224, 10, 5
        ))));
    }

    #[test]
    fn parses_og_tags_safely() {
        let html = r#"<html><head>
            <meta property="og:title" content="The Matrix (1999) &amp; Reloaded" />
            <meta property="og:description" content="A hacker learns the truth." />
            <meta property="og:site_name" content="IMDb" />
            <meta property="og:image" content="https://m.media-amazon.com/poster.jpg" />
        </head></html>"#;
        let parsed = parse_link_preview_html(
            "https://www.imdb.com/title/tt0133093/",
            "www.imdb.com",
            html,
        )
        .expect("should parse preview");
        assert_eq!(parsed.title, "The Matrix (1999) & Reloaded");
        assert_eq!(parsed.site_name, "IMDb");
        assert_eq!(parsed.image_url, "https://m.media-amazon.com/poster.jpg");
    }

    #[test]
    fn dm_media_cache_ttl_expiration() {
        let dir = std::env::temp_dir().join(format!("ep_dm_cache_test_{}", now_ms()));
        let _ = fs::create_dir_all(&dir);
        let fresh_ts = now_ms();
        put_dm_media_cache_in(&dir, "media-1", "image/webp", "UklGRg==", fresh_ts).unwrap();
        let hit = get_dm_media_cache_in(&dir, "media-1").unwrap();
        assert!(hit.found);
        assert!(!hit.expired);

        let old_ts = fresh_ts.saturating_sub(DM_MEDIA_CACHE_TTL_MS + 5000);
        put_dm_media_cache_in(&dir, "media-old", "image/webp", "UklGRg==", old_ts).unwrap();
        let miss = get_dm_media_cache_in(&dir, "media-old").unwrap();
        assert!(!miss.found);
        assert!(miss.expired);

        let voice_fresh_ts = fresh_ts.saturating_sub(DM_VOICE_CACHE_TTL_MS / 2);
        put_dm_media_cache_in(&dir, "voice-fresh", "audio/webm", "GkXf", voice_fresh_ts).unwrap();
        let vhit = get_dm_media_cache_in(&dir, "voice-fresh").unwrap();
        assert!(vhit.found && !vhit.expired);

        let voice_old_ts = fresh_ts.saturating_sub(DM_VOICE_CACHE_TTL_MS + 5000);
        put_dm_media_cache_in(&dir, "voice-old", "audio/webm", "GkXf", voice_old_ts).unwrap();
        let vmiss = get_dm_media_cache_in(&dir, "voice-old").unwrap();
        assert!(!vmiss.found && vmiss.expired);
        let _ = fs::remove_dir_all(&dir);
    }
}
