//! Embedded clean-room GLSL shaders (`CAS/FSR` and manual `Anime4K Lite`) for mpv.
//!
//! Shaders are compiled into the binary via `include_str!` (zero installer or partial-updater
//! payload changes) and materialized lazily to `%LOCALAPPDATA%\com.epilod.party\cache\stream\`
//! only when the user enables them.

use std::fs;
use std::path::{Path, PathBuf};

pub const CAS_FSR_GLSL: &str = include_str!("../shaders/cas_fsr.glsl");
pub const ANIME4K_LITE_GLSL: &str = include_str!("../shaders/anime4k_lite.glsl");

const CAS_FSR_FILENAME: &str = "cas_fsr.glsl";
const ANIME4K_FILENAME: &str = "anime4k_lite.glsl";

/// Returns `%LOCALAPPDATA%\com.epilod.party\cache\stream` (with a safe temp fallback).
pub fn stream_cache_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(|p| {
            PathBuf::from(p)
                .join("com.epilod.party")
                .join("cache")
                .join("stream")
        })
        .unwrap_or_else(|| std::env::temp_dir().join("epilod-stream-cache"))
}

fn write_shader_if_changed(path: &Path, content: &str) -> Result<(), String> {
    if let Ok(existing) = fs::read_to_string(path) {
        if existing == content {
            return Ok(());
        }
    }
    crate::storage::write_atomic(path, content.as_bytes())
}

/// Materializes only the requested shader files inside `dir` and returns their paths
/// in deterministic order `[cas_fsr?, anime4k?]`. Performs zero disk I/O when both are false.
pub fn ensure_stream_shader_paths_in(
    dir: &Path,
    cas_fsr: bool,
    anime4k: bool,
) -> Result<Vec<String>, String> {
    if !cas_fsr && !anime4k {
        return Ok(Vec::new());
    }
    fs::create_dir_all(dir).map_err(|e| {
        format!(
            "Failed creating stream shader cache dir {}: {e}",
            dir.display()
        )
    })?;

    let mut paths = Vec::with_capacity(2);
    if cas_fsr {
        let p = dir.join(CAS_FSR_FILENAME);
        write_shader_if_changed(&p, CAS_FSR_GLSL)?;
        paths.push(p.to_string_lossy().into_owned());
    }
    if anime4k {
        let p = dir.join(ANIME4K_FILENAME);
        write_shader_if_changed(&p, ANIME4K_LITE_GLSL)?;
        paths.push(p.to_string_lossy().into_owned());
    }
    Ok(paths)
}

pub fn ensure_stream_shader_paths(cas_fsr: bool, anime4k: bool) -> Result<Vec<String>, String> {
    ensure_stream_shader_paths_in(&stream_cache_dir(), cas_fsr, anime4k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_shaders_have_valid_mpv_hook_headers() {
        for (name, src) in [
            ("cas_fsr.glsl", CAS_FSR_GLSL),
            ("anime4k_lite.glsl", ANIME4K_LITE_GLSL),
        ] {
            assert!(src.contains("//!HOOK MAIN"), "{name} missing HOOK MAIN");
            assert!(src.contains("//!BIND HOOKED"), "{name} missing BIND HOOKED");
            assert!(src.contains("vec4 hook()"), "{name} missing vec4 hook()");
        }
    }

    #[test]
    fn ensure_stream_shader_paths_materializes_and_clears_lazily() {
        let unique = format!(
            "epilod-shaders-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let dir = std::env::temp_dir().join(unique);

        let none = ensure_stream_shader_paths_in(&dir, false, false).expect("false/false failed");
        assert!(none.is_empty());
        assert!(!dir.exists(), "cache dir must not be created when disabled");

        let cas_only = ensure_stream_shader_paths_in(&dir, true, false).expect("true/false failed");
        assert_eq!(cas_only.len(), 1);
        assert!(cas_only[0].ends_with(CAS_FSR_FILENAME));
        assert_eq!(fs::read_to_string(&cas_only[0]).unwrap(), CAS_FSR_GLSL);
        assert!(!dir.join(ANIME4K_FILENAME).exists());

        let both = ensure_stream_shader_paths_in(&dir, true, true).expect("true/true failed");
        assert_eq!(both.len(), 2);
        assert!(both[0].ends_with(CAS_FSR_FILENAME));
        assert!(both[1].ends_with(ANIME4K_FILENAME));
        assert_eq!(fs::read_to_string(&both[1]).unwrap(), ANIME4K_LITE_GLSL);

        let _ = fs::remove_dir_all(&dir);
    }
}
