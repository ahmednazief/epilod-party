//! Decoupled embedded text subtitle extractor (`-c:s copy`) for Epilod Live P2P Swarm Streaming.
//!
//! Runs in a separate low-priority `ffmpeg.exe` process so subtitle failures or slow reads
//! never affect the live video/audio pipeline. Bitmap/image tracks (PGS, VobSub, DVB, etc.)
//! are skipped strictly.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

use crate::stream_host::normalize_ffmpeg_input_path;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

pub const MAX_EXTRACTED_SUB_TRACKS: usize = 4;
pub const MAX_EXTRACTED_SUB_BYTES: usize = 2 * 1024 * 1024;
const MAX_CACHED_SUB_FILES: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedTextSubTrack {
    pub ff_index: u32,
    pub codec: String,
    pub ext: String,
    pub lang: Option<String>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedSubtitleDto {
    pub path: String,
    pub file_name: String,
    pub ext: String,
    pub lang: Option<String>,
    pub title: Option<String>,
    pub size_bytes: usize,
}

fn map_text_sub_codec_ext(codec: &str) -> Option<&'static str> {
    match codec {
        "subrip" | "srt" => Some("srt"),
        "ass" | "ssa" => Some("ass"),
        "webvtt" | "vtt" => Some("vtt"),
        "mov_text" => Some("srt"),
        // Explicitly reject bitmap/image codecs (hdmv_pgs_subtitle, dvd_subtitle, dvb_subtitle, etc.)
        _ => None,
    }
}

fn lang_priority(lang: Option<&str>) -> u8 {
    match lang.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "ar" | "ara" | "ar-eg" | "ar-sa" => 0,
        "en" | "eng" | "en-us" | "en-gb" => 1,
        _ => 2,
    }
}

/// Parses `ffmpeg.exe -hide_banner -i <path>` stderr for embedded text subtitle tracks.
/// Bitmap/image subtitles (`pgs`, `dvd_subtitle`, `vobsub`, `dvb_subtitle`, etc.) are skipped.
pub fn parse_embedded_text_subtitles(stderr: &str) -> Vec<EmbeddedTextSubTrack> {
    let mut tracks: Vec<(usize, EmbeddedTextSubTrack)> = Vec::new();
    let mut current_idx: Option<usize> = None;
    let mut order = 0usize;

    for line in stderr.lines() {
        let trimmed = line.trim();
        if let Some(after_stream) = trimmed.strip_prefix("Stream #0:") {
            current_idx = None;
            if let Some(sub_pos) = after_stream.find("Subtitle:") {
                let header_prefix = &after_stream[..sub_pos];
                let digits_end = header_prefix
                    .find(|c: char| !c.is_ascii_digit())
                    .unwrap_or(header_prefix.len());
                let Ok(ff_index) = header_prefix[..digits_end].parse::<u32>() else {
                    continue;
                };
                let lang = header_prefix[digits_end..]
                    .strip_prefix('(')
                    .and_then(|s| s.split(')').next())
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 16 && !s.eq_ignore_ascii_case("und"))
                    .map(|s| s.to_ascii_lowercase());

                let after_sub = after_stream[sub_pos + "Subtitle:".len()..].trim();
                let codec = after_sub
                    .split(|c: char| c.is_whitespace() || c == ',' || c == '(')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let Some(ext) = map_text_sub_codec_ext(&codec) else {
                    continue;
                };

                let pos = tracks.len();
                tracks.push((
                    order,
                    EmbeddedTextSubTrack {
                        ff_index,
                        codec,
                        ext: ext.to_string(),
                        lang,
                        title: None,
                    },
                ));
                order += 1;
                current_idx = Some(pos);
            }
        } else if let Some(idx) = current_idx {
            if let Some(rest) = trimmed.strip_prefix("title") {
                if let Some(val) = rest.trim_start().strip_prefix(':') {
                    let clean: String = val
                        .trim()
                        .chars()
                        .filter(|c| !c.is_control())
                        .take(64)
                        .collect();
                    if !clean.is_empty() && tracks[idx].1.title.is_none() {
                        tracks[idx].1.title = Some(clean);
                    }
                }
            } else if trimmed.starts_with("At least one") || trimmed.starts_with("Output #") {
                current_idx = None;
            }
        }
    }

    tracks.sort_by_key(|(orig, t)| (lang_priority(t.lang.as_deref()), *orig));
    tracks
        .into_iter()
        .take(MAX_EXTRACTED_SUB_TRACKS)
        .map(|(_, t)| t)
        .collect()
}

/// Builds exact `ffmpeg.exe` arguments for decoupled subtitle extraction (no shell).
pub fn build_subtitle_extract_args(
    input_path: &Path,
    track: &EmbeddedTextSubTrack,
    out_path: &Path,
) -> Vec<String> {
    let codec_arg = if track.codec == "mov_text" {
        "srt"
    } else {
        "copy"
    };
    vec![
        "-hide_banner".to_string(),
        "-nostdin".to_string(),
        "-y".to_string(),
        "-i".to_string(),
        normalize_ffmpeg_input_path(input_path),
        "-map".to_string(),
        format!("0:{}", track.ff_index),
        "-vn".to_string(),
        "-an".to_string(),
        "-c:s".to_string(),
        codec_arg.to_string(),
        out_path.to_string_lossy().into_owned(),
    ]
}

fn prune_old_extracted_subs(out_dir: &Path) {
    let Ok(entries) = fs::read_dir(out_dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, std::path::PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
            Some((modified, e.path()))
        })
        .collect();
    if files.len() <= MAX_CACHED_SUB_FILES {
        return;
    }
    files.sort_by_key(|(m, _)| *m);
    let drop_count = files.len().saturating_sub(MAX_CACHED_SUB_FILES);
    for (_, p) in files.into_iter().take(drop_count) {
        let _ = fs::remove_file(p);
    }
}

fn sanitize_sub_slug(raw: &str) -> String {
    let slug: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect();
    if slug.is_empty() {
        "sub".to_string()
    } else {
        slug
    }
}

/// Probes and extracts up to `MAX_EXTRACTED_SUB_TRACKS` embedded text subtitle tracks
/// into `out_dir`. Individual track failures are silently skipped so video streaming
/// is never affected.
pub async fn extract_embedded_text_subtitles(
    ffmpeg_exe: &Path,
    media_path: &Path,
    out_dir: &Path,
) -> Vec<ExtractedSubtitleDto> {
    let mut probe_cmd = Command::new(ffmpeg_exe);
    probe_cmd
        .args(["-hide_banner", "-nostdin", "-i"])
        .arg(normalize_ffmpeg_input_path(media_path))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    probe_cmd.creation_flags(CREATE_NO_WINDOW);

    let Ok(Ok(probe_out)) = tokio::time::timeout(Duration::from_secs(8), probe_cmd.output()).await
    else {
        return Vec::new();
    };
    let tracks = parse_embedded_text_subtitles(&String::from_utf8_lossy(&probe_out.stderr));
    if tracks.is_empty() {
        return Vec::new();
    }
    let out_dir_owned = out_dir.to_path_buf();
    let dir_ready = tokio::task::spawn_blocking(move || {
        if fs::create_dir_all(&out_dir_owned).is_err() {
            return false;
        }
        prune_old_extracted_subs(&out_dir_owned);
        true
    })
    .await
    .unwrap_or(false);
    if !dir_ready {
        return Vec::new();
    }

    let stem = media_path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(sanitize_sub_slug)
        .unwrap_or_else(|| "media".to_string());
    let mut extracted = Vec::new();

    for track in tracks {
        let lang_slug = sanitize_sub_slug(track.lang.as_deref().unwrap_or("und"));
        let file_name = format!("{stem}_s{}_{lang_slug}.{}", track.ff_index, track.ext);
        let out_path = out_dir.join(&file_name);
        let args = build_subtitle_extract_args(media_path, &track, &out_path);

        let mut cmd = Command::new(ffmpeg_exe);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);

        let Ok(mut child) = cmd.spawn() else {
            continue;
        };
        #[cfg(windows)]
        if let Some(pid) = child.id() {
            crate::job_object::assign_pid_to_kill_job(pid);
        }
        let status = match tokio::time::timeout(Duration::from_secs(20), child.wait()).await {
            Ok(Ok(st)) => st,
            _ => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                let _ = tokio::fs::remove_file(&out_path).await;
                continue;
            }
        };
        if !status.success() {
            let _ = tokio::fs::remove_file(&out_path).await;
            continue;
        }
        let Ok(meta) = tokio::fs::metadata(&out_path).await else {
            continue;
        };
        let len = meta.len() as usize;
        if len == 0 || len > MAX_EXTRACTED_SUB_BYTES {
            let _ = tokio::fs::remove_file(&out_path).await;
            continue;
        }
        extracted.push(ExtractedSubtitleDto {
            path: out_path.to_string_lossy().into_owned(),
            file_name,
            ext: track.ext,
            lang: track.lang,
            title: track.title,
            size_bytes: len,
        });
    }

    extracted
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn parses_text_subtitle_tracks_and_skips_bitmap_pgs_vobsub() {
        let stderr = r#"
  Stream #0:0(eng): Video: h264 (High), yuv420p, 1920x1080, 23.98 fps
  Stream #0:1(eng): Audio: aac, 48000 Hz, stereo, 192 kb/s
  Stream #0:2(eng): Subtitle: hdmv_pgs_subtitle
  Stream #0:3(eng): Subtitle: dvd_subtitle (default)
  Stream #0:4(fra): Subtitle: subrip
    Metadata:
      title           : French Full
  Stream #0:5(eng): Subtitle: ass (default)
    Metadata:
      title           : English Styled
  Stream #0:6(ara): Subtitle: subrip
    Metadata:
      title           : Arabic Dialogue
  Stream #0:7(spa): Subtitle: webvtt
  Stream #0:8(jpn): Subtitle: mov_text
  Stream #0:9(ger): Subtitle: dvb_subtitle
"#;
        let tracks = parse_embedded_text_subtitles(stderr);
        assert_eq!(tracks.len(), MAX_EXTRACTED_SUB_TRACKS);
        // Priority: Arabic first, English second, then original order.
        assert_eq!(tracks[0].ff_index, 6);
        assert_eq!(tracks[0].ext, "srt");
        assert_eq!(tracks[0].lang.as_deref(), Some("ara"));
        assert_eq!(tracks[0].title.as_deref(), Some("Arabic Dialogue"));

        assert_eq!(tracks[1].ff_index, 5);
        assert_eq!(tracks[1].ext, "ass");
        assert_eq!(tracks[1].lang.as_deref(), Some("eng"));
        assert_eq!(tracks[1].title.as_deref(), Some("English Styled"));

        assert_eq!(tracks[2].ff_index, 4);
        assert_eq!(tracks[2].ext, "srt");
        assert_eq!(tracks[3].ff_index, 7);
        assert_eq!(tracks[3].ext, "vtt");
    }

    #[test]
    fn build_subtitle_extract_args_uses_copy_for_srt_ass_and_converts_mov_text() {
        let input = PathBuf::from(r"\\?\D:\Movies\film.mkv");
        let out = PathBuf::from(r"C:\cache\sub.srt");
        let srt = EmbeddedTextSubTrack {
            ff_index: 4,
            codec: "subrip".into(),
            ext: "srt".into(),
            lang: Some("ara".into()),
            title: None,
        };
        let args = build_subtitle_extract_args(&input, &srt, &out).join(" ");
        assert!(args.contains("-i D:\\Movies\\film.mkv"));
        assert!(args.contains("-map 0:4 -vn -an -c:s copy"));

        let mov_text = EmbeddedTextSubTrack {
            ff_index: 2,
            codec: "mov_text".into(),
            ext: "srt".into(),
            lang: Some("eng".into()),
            title: None,
        };
        let mov_args = build_subtitle_extract_args(&input, &mov_text, &out).join(" ");
        assert!(mov_args.contains("-map 0:2 -vn -an -c:s srt"));
    }

    #[tokio::test]
    async fn real_ffmpeg_extracts_embedded_srt_from_mkv() {
        let ffmpeg = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("mpv")
            .join("ffmpeg.exe");
        if !ffmpeg.is_file() {
            return;
        }
        let unique = format!(
            "epilod-sub-extract-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let dir = std::env::temp_dir().join(unique);
        fs::create_dir_all(&dir).unwrap();

        let srt_src = dir.join("source.srt");
        let mkv_path = dir.join("sample.mkv");
        let out_dir = dir.join("out");
        let cue_text = "Epilod Phase 4 subtitle check";
        fs::write(
            &srt_src,
            format!("1\r\n00:00:00,000 --> 00:00:01,000\r\n{cue_text}\r\n"),
        )
        .unwrap();

        let mut mux = Command::new(&ffmpeg);
        mux.args([
            "-hide_banner",
            "-nostdin",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=160x90:d=1",
            "-i",
        ])
        .arg(&srt_src)
        .args([
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-c:s",
            "srt",
            "-metadata:s:s:0",
            "language=eng",
        ])
        .arg(&mkv_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
        #[cfg(windows)]
        mux.creation_flags(CREATE_NO_WINDOW);
        let status = mux.status().await.expect("failed muxing sample mkv");
        assert!(status.success());

        let extracted = extract_embedded_text_subtitles(&ffmpeg, &mkv_path, &out_dir).await;
        assert_eq!(extracted.len(), 1);
        assert_eq!(extracted[0].ext, "srt");
        assert_eq!(extracted[0].lang.as_deref(), Some("eng"));
        let body = fs::read_to_string(&extracted[0].path).unwrap();
        assert!(body.contains(cue_text), "unexpected extracted srt: {body}");

        let _ = fs::remove_dir_all(&dir);
    }
}
