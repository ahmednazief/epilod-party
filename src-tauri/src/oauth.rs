use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Default)]
pub struct OAuthLoopbackState {
    pending: Mutex<HashMap<String, TcpListener>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackStart {
    pub session_id: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackCallback {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

pub fn is_allowed_oauth_authorize_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 4096
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return false;
    }
    let allowed_prefix = trimmed.starts_with("https://accounts.google.com/o/oauth2/v2/auth?")
        || trimmed.starts_with("https://discord.com/oauth2/authorize?")
        || trimmed.starts_with("https://discord.com/api/oauth2/authorize?");
    if !allowed_prefix {
        return false;
    }
    // Reject authority confusion (`@`) or fragment injection (`#`) in authorize URL
    if let Some((before_query, _)) = trimmed.split_once('?') {
        if before_query.contains('@') || before_query.contains('#') {
            return false;
        }
    }
    true
}

fn generate_session_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("oauth_{nanos:x}")
}

fn url_decode_component(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(hi), Some(lo)) = (
                    (bytes[i + 1] as char).to_digit(16),
                    (bytes[i + 2] as char).to_digit(16),
                ) {
                    out.push(((hi << 4) | lo) as u8);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

pub fn parse_oauth_callback_request_line(request_text: &str) -> OAuthLoopbackCallback {
    let first_line = request_text.lines().next().unwrap_or("");
    let path = first_line.split_whitespace().nth(1).unwrap_or("");
    let query = path.split_once('?').map(|(_, q)| q).unwrap_or("");
    let mut code = None;
    let mut state = None;
    let mut error = None;
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let decoded = url_decode_component(v);
        match k {
            "code" if !decoded.is_empty() => code = Some(decoded),
            "state" if !decoded.is_empty() => state = Some(decoded),
            "error" if !decoded.is_empty() => error = Some(decoded),
            _ => {}
        }
    }
    OAuthLoopbackCallback { code, state, error }
}

const DISCORD_LOOPBACK_PORTS: [u16; 3] = [53682, 53683, 53684];

impl OAuthLoopbackState {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn start_loopback(
        &self,
        provider: Option<&str>,
    ) -> Result<OAuthLoopbackStart, String> {
        let listener = if provider == Some("discord") {
            let mut bound: Option<TcpListener> = None;
            for port in DISCORD_LOOPBACK_PORTS {
                if let Ok(l) = TcpListener::bind(("127.0.0.1", port)).await {
                    bound = Some(l);
                    break;
                }
            }
            bound.ok_or_else(|| {
                "Discord sign-in local callback ports (53682-53684) are currently busy.".to_string()
            })?
        } else {
            TcpListener::bind("127.0.0.1:0")
                .await
                .map_err(|e| format!("Failed to start local OAuth listener: {e}"))?
        };
        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed to read OAuth listener port: {e}"))?
            .port();
        let session_id = generate_session_id();
        let mut guard = self
            .pending
            .lock()
            .map_err(|_| "OAuth state lock poisoned.".to_string())?;
        // Keep only bounded recent listeners
        if guard.len() >= 4 {
            guard.clear();
        }
        guard.insert(session_id.clone(), listener);
        Ok(OAuthLoopbackStart { session_id, port })
    }

    pub async fn await_callback(&self, session_id: &str) -> Result<OAuthLoopbackCallback, String> {
        let listener = {
            let mut guard = self
                .pending
                .lock()
                .map_err(|_| "OAuth state lock poisoned.".to_string())?;
            guard
                .remove(session_id)
                .ok_or_else(|| "OAuth session expired or not found.".to_string())?
        };

        let deadline = tokio::time::Instant::now() + Duration::from_secs(180);
        let mut stray_probes = 0usize;
        loop {
            let accept_res = tokio::time::timeout_at(deadline, listener.accept())
                .await
                .map_err(|_| "Sign-in timed out after 3 minutes.".to_string())?;
            let (mut stream, _) =
                accept_res.map_err(|e| format!("Failed accepting OAuth callback: {e}"))?;

            let mut buf = [0u8; 8192];
            let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf))
                .await
                .unwrap_or(Ok(0))
                .unwrap_or(0);
            if n == 0 {
                stray_probes += 1;
                if stray_probes >= 32 {
                    return Err("Too many invalid OAuth loopback probes.".to_string());
                }
                continue;
            }
            let req_text = String::from_utf8_lossy(&buf[..n]);
            let req_path = req_text
                .lines()
                .next()
                .unwrap_or("")
                .split_whitespace()
                .nth(1)
                .unwrap_or("");
            let is_callback = (req_path.starts_with("/auth/callback")
                || req_path.starts_with("/?"))
                && (req_path.contains("code=") || req_path.contains("error="));
            if !is_callback {
                let not_found =
                    "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                let _ = stream.write_all(not_found.as_bytes()).await;
                let _ = stream.shutdown().await;
                stray_probes += 1;
                if stray_probes >= 32 {
                    return Err("Too many invalid OAuth loopback probes.".to_string());
                }
                continue;
            }
            let parsed = parse_oauth_callback_request_line(&req_text);

            let html = if parsed.error.is_some() {
                "<!doctype html><html><body style='font-family:system-ui;background:#0c0c14;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center'><h2>Sign-in cancelled</h2><p style='opacity:.7'>You can close this tab and return to Epilod Party.</p></div></body></html>"
            } else {
                "<!doctype html><html><body style='font-family:system-ui;background:#0c0c14;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center'><h2>Connected to Epilod Party</h2><p style='opacity:.7'>You can close this tab and return to the app.</p></div></body></html>"
            };
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                html.len(),
                html
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.shutdown().await;
            return Ok(parsed);
        }
    }
}

#[cfg(windows)]
pub fn open_allowed_oauth_url(url: &str) -> Result<(), String> {
    if !is_allowed_oauth_authorize_url(url) {
        return Err("Blocked unsupported OAuth URL.".to_string());
    }
    let wide_op: Vec<u16> = "open\0".encode_utf16().collect();
    let mut wide_url: Vec<u16> = url.trim().encode_utf16().collect();
    wide_url.push(0);
    let rc = unsafe {
        windows_sys::Win32::UI::Shell::ShellExecuteW(
            std::ptr::null_mut(),
            wide_op.as_ptr(),
            wide_url.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    } as isize;
    if rc <= 32 {
        return Err("Could not open browser for sign-in.".to_string());
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn open_allowed_oauth_url(_url: &str) -> Result<(), String> {
    Err("OAuth browser launch is only supported on Windows desktop.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oauth_url_allowlist_accepts_google_and_discord_only() {
        assert!(is_allowed_oauth_authorize_url(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=abc"
        ));
        assert!(is_allowed_oauth_authorize_url(
            "https://discord.com/oauth2/authorize?client_id=123"
        ));
        assert!(!is_allowed_oauth_authorize_url(
            "https://evil.example.com/?a=1"
        ));
        assert!(!is_allowed_oauth_authorize_url(
            "file:///C:/Windows/calc.exe"
        ));
        assert!(!is_allowed_oauth_authorize_url("javascript:alert(1)"));
    }

    #[test]
    fn oauth_callback_query_parser_decodes_code_state_and_error() {
        let req =
            "GET /auth/callback?code=abc%2B123&state=st_99 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        let parsed = parse_oauth_callback_request_line(req);
        assert_eq!(parsed.code.as_deref(), Some("abc+123"));
        assert_eq!(parsed.state.as_deref(), Some("st_99"));
        assert!(parsed.error.is_none());

        let err_req = "GET /auth/callback?error=access_denied&state=s1 HTTP/1.1\r\n\r\n";
        let err_parsed = parse_oauth_callback_request_line(err_req);
        assert!(err_parsed.code.is_none());
        assert_eq!(err_parsed.error.as_deref(), Some("access_denied"));
        assert_eq!(err_parsed.state.as_deref(), Some("s1"));
    }

    #[tokio::test]
    async fn discord_loopback_uses_fixed_port_list() {
        let st = OAuthLoopbackState::new();
        let started = st
            .start_loopback(Some("discord"))
            .await
            .expect("bind discord port");
        assert!(DISCORD_LOOPBACK_PORTS.contains(&started.port));
    }

    #[tokio::test]
    async fn oauth_loopback_ignores_favicon_and_accepts_callback() {
        let st = std::sync::Arc::new(OAuthLoopbackState::new());
        let started = st
            .start_loopback(Some("google"))
            .await
            .expect("bind google port");
        let st_wait = std::sync::Arc::clone(&st);
        let waiter = tokio::spawn(async move { st_wait.await_callback(&started.session_id).await });

        // Stray /favicon.ico probe first
        let mut s1 = tokio::net::TcpStream::connect(("127.0.0.1", started.port))
            .await
            .unwrap();
        s1.write_all(b"GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .await
            .unwrap();
        let mut resp1 = [0u8; 256];
        let n1 = s1.read(&mut resp1).await.unwrap();
        assert!(String::from_utf8_lossy(&resp1[..n1]).contains("404"));

        // Empty /auth/callback prefetch without code/error must also be ignored
        let mut s_empty = tokio::net::TcpStream::connect(("127.0.0.1", started.port))
            .await
            .unwrap();
        s_empty
            .write_all(b"GET /auth/callback HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .await
            .unwrap();
        let mut resp_empty = [0u8; 256];
        let n_empty = s_empty.read(&mut resp_empty).await.unwrap();
        assert!(String::from_utf8_lossy(&resp_empty[..n_empty]).contains("404"));

        // Actual OAuth callback next
        let mut s2 = tokio::net::TcpStream::connect(("127.0.0.1", started.port))
            .await
            .unwrap();
        s2.write_all(
            b"GET /auth/callback?code=ok123&state=st456 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await
        .unwrap();
        let cb = waiter.await.unwrap().expect("callback result");
        assert_eq!(cb.code.as_deref(), Some("ok123"));
        assert_eq!(cb.state.as_deref(), Some("st456"));
    }
}
