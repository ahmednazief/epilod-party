use epilod_core::validation::{validate_local_path_syntax_with_options, LocalPathOptions};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_DOMAIN_BYTES: usize = 4 * 1024 * 1024;
const MAX_BACKUP_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_AUTO_SNAPSHOTS: usize = 3;

const VALID_DOMAINS: [&str; 5] = ["settings", "progress", "ratings", "prefs", "rooms"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSnapshotInfo {
    pub file_name: String,
    pub reason: String,
    pub created_at_secs: u64,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStatsDto {
    pub userdata_bytes: u64,
    pub thumbs_bytes: u64,
    pub thumbs_files: u64,
    pub subtitles_bytes: u64,
    pub subtitles_files: u64,
    pub chat_history_bytes: u64,
    pub chat_history_rooms: u64,
    pub other_cache_bytes: u64,
    pub userdata_path: String,
    pub thumb_cache_cap_mb: u64,
    pub snapshots: Vec<BackupSnapshotInfo>,
}

pub fn userdata_root_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA")
        .map(|p| PathBuf::from(p).join("Epilod Party").join("userdata"))
        .or_else(|| {
            std::env::var_os("LOCALAPPDATA")
                .map(|p| PathBuf::from(p).join("EpilodParty").join("userdata"))
        })
}

pub fn local_epilod_root_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("EpilodParty"))
}

pub fn backups_dir_in(root: &Path) -> PathBuf {
    root.join("backups")
}

pub fn resolve_domain_path(root: &Path, domain: &str) -> Result<PathBuf, String> {
    match domain {
        "settings" => Ok(root.join("settings.json")),
        "progress" => Ok(root.join("library").join("progress.json")),
        "ratings" => Ok(root.join("library").join("ratings.json")),
        "prefs" => Ok(root.join("library").join("prefs.json")),
        "rooms" => Ok(root.join("rooms.json")),
        _ => Err(format!("Unsupported storage domain: {domain}")),
    }
}

pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Target path has no parent directory".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed creating directory {}: {e}", parent.display()))?;

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid target filename".to_string())?;
    static WRITE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let seq = WRITE_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp_path = parent.join(format!("{file_name}.{}.{seq}.tmp", std::process::id()));

    fs::write(&tmp_path, bytes).map_err(|e| format!("Failed writing temp file: {e}"))?;
    if let Err(err) = fs::rename(&tmp_path, path) {
        // Fallback: copy over destination without deleting it first so a failed rename
        // never destroys the existing good file.
        if let Err(copy_err) = fs::copy(&tmp_path, path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "Failed finalizing atomic write ({err}; copy fallback: {copy_err})"
            ));
        }
        let _ = fs::remove_file(&tmp_path);
    }
    Ok(())
}

pub fn write_userdata_domain_in(root: &Path, domain: &str, json_str: &str) -> Result<(), String> {
    if json_str.len() > MAX_DOMAIN_BYTES {
        return Err(format!("Domain '{domain}' exceeds max size limit"));
    }
    let path = resolve_domain_path(root, domain)?;
    if path.is_file() {
        if let Ok(prev) = fs::read(&path) {
            if prev == json_str.as_bytes() {
                return Ok(());
            }
            if !prev.is_empty() && serde_json::from_slice::<serde_json::Value>(&prev).is_ok() {
                let bak_path = path.with_extension("json.bak");
                let _ = write_atomic(&bak_path, &prev);
            }
        }
    }
    write_atomic(&path, json_str.as_bytes())
}

pub fn read_userdata_domain_in(root: &Path, domain: &str) -> Result<Option<String>, String> {
    let path = resolve_domain_path(root, domain)?;
    let bak_path = path.with_extension("json.bak");
    if path.is_file() {
        let meta = fs::metadata(&path)
            .map_err(|e| format!("Failed inspecting {}: {e}", path.display()))?;
        if meta.len() > MAX_DOMAIN_BYTES as u64 {
            return Err(format!("Domain '{domain}' file exceeds max size"));
        }
        if let Ok(content) = fs::read_to_string(&path) {
            if serde_json::from_str::<serde_json::Value>(&content).is_ok() {
                return Ok(Some(content));
            }
        }
    }
    if bak_path.is_file() {
        if let Ok(meta) = fs::metadata(&bak_path) {
            if meta.len() <= MAX_DOMAIN_BYTES as u64 {
                if let Ok(bak_content) = fs::read_to_string(&bak_path) {
                    if serde_json::from_str::<serde_json::Value>(&bak_content).is_ok() {
                        return Ok(Some(bak_content));
                    }
                }
            }
        }
    }
    if !path.is_file() {
        return Ok(None);
    }
    Err(format!(
        "Domain '{domain}' JSON corrupted in both primary and backup"
    ))
}

pub fn read_all_userdata_domains_in(root: &Path) -> Result<HashMap<String, String>, String> {
    let mut out = HashMap::new();
    for domain in VALID_DOMAINS {
        if let Ok(Some(content)) = read_userdata_domain_in(root, domain) {
            out.insert(domain.to_string(), content);
        }
    }
    Ok(out)
}

fn dir_size_and_files(dir: &Path) -> (u64, u64) {
    if !dir.is_dir() {
        return (0, 0);
    }
    let mut bytes = 0u64;
    let mut files = 0u64;
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let (sub_b, sub_f) = dir_size_and_files(&path);
            bytes = bytes.saturating_add(sub_b);
            files = files.saturating_add(sub_f);
        } else if path.is_file() {
            if let Ok(meta) = entry.metadata() {
                bytes = bytes.saturating_add(meta.len());
                files = files.saturating_add(1);
            }
        }
    }
    (bytes, files)
}

fn clear_dir_contents(dir: &Path) -> u64 {
    if !dir.is_dir() {
        return 0;
    }
    let mut freed = 0u64;
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            let (b, _) = dir_size_and_files(&p);
            if fs::remove_dir_all(&p).is_ok() {
                freed = freed.saturating_add(b);
            }
        } else if p.is_file() {
            let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&p).is_ok() {
                freed = freed.saturating_add(len);
            }
        }
    }
    freed
}

fn sanitize_reason(reason: &str) -> String {
    let clean: String = reason
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = clean.trim_matches('-');
    if trimmed.is_empty() {
        "manual".to_string()
    } else {
        trimmed.chars().take(24).collect()
    }
}

fn parse_snapshot_filename(name: &str) -> Option<(u64, String)> {
    let stem = name
        .strip_prefix("epilod-backup-")?
        .strip_suffix(".epilodbackup")?;
    let (ts_part, reason_part) = stem.split_once('-')?;
    let ts = ts_part.parse::<u64>().ok()?;
    Some((ts, reason_part.to_string()))
}

pub fn list_auto_snapshots_in(root: &Path) -> Vec<BackupSnapshotInfo> {
    let dir = backups_dir_in(root);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let Some(name) = p
            .file_name()
            .and_then(|n| n.to_str())
            .map(ToOwned::to_owned)
        else {
            continue;
        };
        let Some((parsed_ts, reason)) = parse_snapshot_filename(&name) else {
            continue;
        };
        let meta = entry.metadata().ok();
        let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let created_at_secs = parsed_ts;
        out.push(BackupSnapshotInfo {
            file_name: name,
            reason,
            created_at_secs,
            size_bytes,
        });
    }
    out.sort_by(|a, b| {
        b.created_at_secs
            .cmp(&a.created_at_secs)
            .then_with(|| b.file_name.cmp(&a.file_name))
    });
    out
}

pub fn create_auto_snapshot_in(
    root: &Path,
    reason: &str,
    payload_json: &str,
) -> Result<BackupSnapshotInfo, String> {
    if payload_json.len() > MAX_BACKUP_BYTES {
        return Err("Backup payload exceeds max allowed size".to_string());
    }
    let dir = backups_dir_in(root);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating backups folder: {e}"))?;

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let clean_reason = sanitize_reason(reason);
    let existing = list_auto_snapshots_in(root);
    let max_existing_ts = existing.first().map(|s| s.created_at_secs).unwrap_or(0);
    let target_ts = if now_secs <= max_existing_ts {
        max_existing_ts + 1
    } else {
        now_secs
    };
    let candidate_name = format!("epilod-backup-{target_ts}-{clean_reason}.epilodbackup");
    let target = dir.join(&candidate_name);

    write_atomic(&target, payload_json.as_bytes())?;
    let size_bytes = payload_json.len() as u64;

    let all = list_auto_snapshots_in(root);
    for stale in all.into_iter().skip(MAX_AUTO_SNAPSHOTS) {
        let _ = fs::remove_file(dir.join(&stale.file_name));
    }

    Ok(BackupSnapshotInfo {
        file_name: candidate_name,
        reason: clean_reason,
        created_at_secs: target_ts,
        size_bytes,
    })
}

pub fn read_auto_snapshot_in(root: &Path, file_name: &str) -> Result<String, String> {
    if file_name.is_empty()
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains("..")
        || !file_name.ends_with(".epilodbackup")
    {
        return Err("Invalid snapshot filename".to_string());
    }
    let path = backups_dir_in(root).join(file_name);
    if !path.is_file() {
        return Err("Snapshot file not found".to_string());
    }
    let meta = fs::metadata(&path).map_err(|e| format!("Failed inspecting snapshot: {e}"))?;
    if meta.len() > MAX_BACKUP_BYTES as u64 {
        return Err("Snapshot file exceeds max backup size".to_string());
    }
    fs::read_to_string(&path).map_err(|e| format!("Failed reading snapshot: {e}"))
}

pub fn compute_storage_stats_with_dirs(
    userdata_root: Option<&Path>,
    thumbs_dir: Option<&Path>,
    subs_dir: Option<&Path>,
    local_root: Option<&Path>,
    thumb_cache_cap_mb: u64,
) -> StorageStatsDto {
    let (userdata_bytes, _) = userdata_root.map(dir_size_and_files).unwrap_or((0, 0));
    let (thumbs_bytes, thumbs_files) = thumbs_dir.map(dir_size_and_files).unwrap_or((0, 0));
    let (subtitles_bytes, subtitles_files) = subs_dir.map(dir_size_and_files).unwrap_or((0, 0));
    let (chat_history_bytes, chat_history_rooms) = userdata_root
        .map(crate::chat_history::compute_chat_history_bytes_in)
        .unwrap_or((0, 0));

    let mut other_cache_bytes = 0u64;
    if let Some(local) = local_root {
        other_cache_bytes = other_cache_bytes
            .saturating_add(dir_size_and_files(&local.join("cache").join("subs")).0)
            .saturating_add(dir_size_and_files(&local.join("cache").join("dm_media")).0)
            .saturating_add(dir_size_and_files(&local.join("cache").join("autosync")).0)
            .saturating_add(dir_size_and_files(&local.join("updates")).0)
            .saturating_add(dir_size_and_files(&local.join("logs")).0);
    }

    let snapshots = userdata_root
        .map(list_auto_snapshots_in)
        .unwrap_or_default();

    StorageStatsDto {
        userdata_bytes,
        thumbs_bytes,
        thumbs_files,
        subtitles_bytes,
        subtitles_files,
        chat_history_bytes,
        chat_history_rooms,
        other_cache_bytes,
        userdata_path: userdata_root
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        thumb_cache_cap_mb,
        snapshots,
    }
}

pub fn clear_storage_cache_with_dirs(
    target: &str,
    thumbs_dir: Option<&Path>,
    subs_dir: Option<&Path>,
    local_root: Option<&Path>,
) -> Result<u64, String> {
    let mut freed = 0u64;
    match target {
        "thumbs" => {
            if let Some(dir) = thumbs_dir {
                freed = freed.saturating_add(crate::thumbnails::clear_all_thumbnail_cache(dir));
            }
        }
        "subtitles" => {
            if let Some(dir) = subs_dir {
                freed = freed.saturating_add(clear_dir_contents(dir));
            }
            if let Some(local) = local_root {
                freed = freed.saturating_add(clear_dir_contents(&local.join("cache").join("subs")));
            }
        }
        "all" => {
            if let Some(dir) = thumbs_dir {
                freed = freed.saturating_add(crate::thumbnails::clear_all_thumbnail_cache(dir));
            }
            if let Some(dir) = subs_dir {
                freed = freed.saturating_add(clear_dir_contents(dir));
            }
            if let Some(local) = local_root {
                freed = freed.saturating_add(clear_dir_contents(&local.join("cache").join("subs")));
                freed =
                    freed.saturating_add(clear_dir_contents(&local.join("cache").join("dm_media")));
                freed =
                    freed.saturating_add(clear_dir_contents(&local.join("cache").join("autosync")));
                freed = freed.saturating_add(clear_dir_contents(&local.join("updates")));
            }
        }
        _ => return Err(format!("Unsupported cache target: {target}")),
    }
    Ok(freed)
}

fn is_symlink_or_reparse_point(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    false
}

fn validate_backup_file_path(raw_path: &str) -> Result<PathBuf, String> {
    let clean = validate_local_path_syntax_with_options(
        raw_path,
        LocalPathOptions {
            allow_network_shares: false,
        },
    )
    .map_err(|_| "Invalid backup file path.".to_string())?;

    let path = PathBuf::from(&clean);
    if !path.is_absolute() {
        return Err("Backup path must be an absolute path.".to_string());
    }

    for comp in path.components() {
        match comp {
            Component::ParentDir => {
                return Err("Backup path cannot contain parent directory traversal.".to_string());
            }
            Component::Normal(seg) => {
                let s = seg
                    .to_str()
                    .ok_or_else(|| "Invalid backup file path.".to_string())?;
                if s.is_empty()
                    || s.chars()
                        .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
                {
                    return Err("Backup path contains invalid characters.".to_string());
                }
            }
            Component::CurDir | Component::RootDir | Component::Prefix(_) => {}
        }
    }

    let has_valid_ext = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("epilodbackup"));
    let has_stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|s| !s.is_empty());
    if !has_valid_ext || !has_stem {
        return Err("Backup file must use the .epilodbackup extension.".to_string());
    }

    Ok(path)
}

pub fn save_validated_file(
    raw_path: &str,
    allowed_exts: &[&str],
    bytes: &[u8],
) -> Result<(), String> {
    let clean = validate_local_path_syntax_with_options(
        raw_path,
        LocalPathOptions {
            allow_network_shares: false,
        },
    )
    .map_err(|e| e.to_string())?;

    let p = PathBuf::from(&clean);
    if !p.is_absolute() {
        return Err("Destination path must be an absolute path.".to_string());
    }
    for comp in p.components() {
        match comp {
            Component::ParentDir => {
                return Err(
                    "Destination path cannot contain parent directory traversal.".to_string(),
                );
            }
            Component::Normal(seg) => {
                let s = seg
                    .to_str()
                    .ok_or_else(|| "Invalid destination file path.".to_string())?;
                if s.is_empty()
                    || s.chars()
                        .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
                {
                    return Err("Destination path contains invalid characters.".to_string());
                }
            }
            Component::CurDir | Component::RootDir | Component::Prefix(_) => {}
        }
    }

    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    let has_stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|s| !s.is_empty());
    if !has_stem
        || !allowed_exts
            .iter()
            .any(|allowed| ext.eq_ignore_ascii_case(allowed))
    {
        return Err("Unsupported destination file extension.".to_string());
    }

    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            if let Ok(parent_meta) = fs::symlink_metadata(parent) {
                if is_symlink_or_reparse_point(&parent_meta) {
                    return Err(
                        "Destination folder cannot be a symbolic link or reparse point."
                            .to_string(),
                    );
                }
                if !parent_meta.is_dir() {
                    return Err("Destination parent is not a directory.".to_string());
                }
            } else {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed creating target folder: {e}"))?;
            }
        }
    }
    if let Ok(dest_meta) = fs::symlink_metadata(&p) {
        if is_symlink_or_reparse_point(&dest_meta) {
            return Err("Destination cannot be a symbolic link or reparse point.".to_string());
        }
        if !dest_meta.is_file() {
            return Err("Destination is not a regular file.".to_string());
        }
    }

    write_atomic(&p, bytes).map_err(|e| format!("Failed writing file: {e}"))
}

pub fn export_backup_file(path: &str, payload_json: &str) -> Result<u64, String> {
    if payload_json.len() > MAX_BACKUP_BYTES {
        return Err("Backup payload exceeds max size limit".to_string());
    }
    let p = validate_backup_file_path(path)?;
    if let Some(parent) = p.parent() {
        if let Ok(parent_meta) = fs::symlink_metadata(parent) {
            if is_symlink_or_reparse_point(&parent_meta) {
                return Err("Backup destination folder cannot be a symbolic link.".to_string());
            }
            if !parent_meta.is_dir() {
                return Err("Backup destination parent is not a directory.".to_string());
            }
        }
    }
    if let Ok(dest_meta) = fs::symlink_metadata(&p) {
        if is_symlink_or_reparse_point(&dest_meta) {
            return Err("Backup destination cannot be a symbolic link.".to_string());
        }
        if !dest_meta.is_file() {
            return Err("Backup destination is not a regular file.".to_string());
        }
    }
    write_atomic(&p, payload_json.as_bytes())
        .map_err(|_| "Failed writing backup file.".to_string())?;
    Ok(payload_json.len() as u64)
}

pub fn import_backup_file(path: &str) -> Result<String, String> {
    let p = validate_backup_file_path(path)?;
    if let Some(parent) = p.parent() {
        if let Ok(parent_meta) = fs::symlink_metadata(parent) {
            if is_symlink_or_reparse_point(&parent_meta) {
                return Err("Backup source folder cannot be a symbolic link.".to_string());
            }
        }
    }
    let meta =
        fs::symlink_metadata(&p).map_err(|_| "Selected backup file does not exist.".to_string())?;
    if is_symlink_or_reparse_point(&meta) {
        return Err("Backup file cannot be a symbolic link.".to_string());
    }
    if !meta.is_file() {
        return Err("Selected backup path is not a regular file.".to_string());
    }
    if meta.len() > MAX_BACKUP_BYTES as u64 {
        return Err("Backup file exceeds max 10 MB size limit.".to_string());
    }

    use std::io::Read;
    let mut opts = fs::OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        opts.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = opts
        .open(&p)
        .map_err(|_| "Failed reading backup file.".to_string())?;
    let handle_meta = file
        .metadata()
        .map_err(|_| "Failed inspecting backup file.".to_string())?;
    if is_symlink_or_reparse_point(&handle_meta) {
        return Err("Backup file cannot be a symbolic link.".to_string());
    }
    if !handle_meta.is_file() {
        return Err("Selected backup path is not a regular file.".to_string());
    }
    if handle_meta.len() > MAX_BACKUP_BYTES as u64 {
        return Err("Backup file exceeds max 10 MB size limit.".to_string());
    }
    let mut out = String::new();
    file.read_to_string(&mut out)
        .map_err(|_| "Failed reading backup file.".to_string())?;
    Ok(out)
}

pub fn open_userdata_folder() -> Result<String, String> {
    let root =
        userdata_root_dir().ok_or_else(|| "User data folder path unavailable".to_string())?;
    fs::create_dir_all(&root).map_err(|e| format!("Failed creating user data folder: {e}"))?;
    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .arg(&root)
            .spawn()
            .map_err(|e| format!("Failed opening Explorer: {e}"))?;
    }
    Ok(root.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "epilod_storage_test_{tag}_{}_{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn domain_write_and_read_roundtrip() {
        let root = temp_test_dir("roundtrip");
        write_userdata_domain_in(&root, "ratings", r#"{"ep1":{"score":9}}"#).unwrap();
        write_userdata_domain_in(&root, "settings", r#"{"username":"Noor"}"#).unwrap();
        let all = read_all_userdata_domains_in(&root).unwrap();
        assert_eq!(
            all.get("ratings").map(String::as_str),
            Some(r#"{"ep1":{"score":9}}"#)
        );
        assert_eq!(
            all.get("settings").map(String::as_str),
            Some(r#"{"username":"Noor"}"#)
        );
        assert!(root.join("library").join("ratings.json").is_file());
        assert!(root.join("settings.json").is_file());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_invalid_domain_traversal() {
        let root = temp_test_dir("traversal");
        assert!(resolve_domain_path(&root, "../evil").is_err());
        assert!(resolve_domain_path(&root, "unknown").is_err());
        assert!(read_auto_snapshot_in(&root, "../secret.epilodbackup").is_err());
        assert!(read_auto_snapshot_in(&root, "bad.json").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn auto_snapshots_prune_to_last_three() {
        let root = temp_test_dir("snaps");
        for idx in 0..5 {
            create_auto_snapshot_in(&root, "weekly", &format!(r#"{{"i":{idx}}}"#)).unwrap();
        }
        let snaps = list_auto_snapshots_in(&root);
        assert_eq!(snaps.len(), MAX_AUTO_SNAPSHOTS);
        let latest = read_auto_snapshot_in(&root, &snaps[0].file_name).unwrap();
        assert!(latest.contains(r#""i":4"#));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn storage_stats_and_cache_clear() {
        let root = temp_test_dir("stats");
        let userdata = root.join("userdata");
        let thumbs = root.join("thumbs");
        let subs = root.join("subs");
        let local = root.join("local");
        fs::create_dir_all(&thumbs).unwrap();
        fs::create_dir_all(&subs).unwrap();
        fs::create_dir_all(local.join("updates")).unwrap();

        write_userdata_domain_in(&userdata, "progress", r#"{"s":1}"#).unwrap();
        fs::write(thumbs.join("a.jpg"), vec![1u8; 400]).unwrap();
        fs::write(subs.join("a.srt"), vec![2u8; 200]).unwrap();
        fs::write(local.join("updates").join("tmp.bin"), vec![3u8; 100]).unwrap();

        let stats = compute_storage_stats_with_dirs(
            Some(&userdata),
            Some(&thumbs),
            Some(&subs),
            Some(&local),
            24,
        );
        assert_eq!(stats.thumbs_bytes, 400);
        assert_eq!(stats.thumbs_files, 1);
        assert_eq!(stats.subtitles_bytes, 200);
        assert_eq!(stats.other_cache_bytes, 100);
        assert!(stats.userdata_bytes > 0);

        let freed =
            clear_storage_cache_with_dirs("thumbs", Some(&thumbs), Some(&subs), Some(&local))
                .unwrap();
        assert_eq!(freed, 400);
        assert!(!thumbs.join("a.jpg").exists());
        assert!(subs.join("a.srt").exists());
        assert!(userdata.join("library").join("progress.json").is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn backup_export_and_import_validates_paths_and_extensions() {
        let root = temp_test_dir("backup_sec");
        let valid_path = root.join("my-backup.epilodbackup");
        let valid_str = valid_path.to_string_lossy().into_owned();
        let payload = r#"{"format":"epilod-backup-v1","encrypted":true}"#;

        // Valid export + import roundtrip
        let written = export_backup_file(&valid_str, payload).unwrap();
        assert_eq!(written, payload.len() as u64);
        let read_back = import_backup_file(&valid_str).unwrap();
        assert_eq!(read_back, payload);

        // Existing destination overwrite succeeds for a regular .epilodbackup file
        let payload2 = r#"{"format":"epilod-backup-v1","v":2}"#;
        export_backup_file(&valid_str, payload2).unwrap();
        assert_eq!(import_backup_file(&valid_str).unwrap(), payload2);

        // Existing directory at destination path must be rejected
        let dir_dest = root.join("folder.epilodbackup");
        fs::create_dir_all(&dir_dest).unwrap();
        let dir_str = dir_dest.to_string_lossy().into_owned();
        assert!(export_backup_file(&dir_str, payload).is_err());
        assert!(import_backup_file(&dir_str).is_err());

        // Missing extension / bare dotfile / incorrect extensions
        for bad in [
            root.join("no_ext"),
            root.join(".epilodbackup"),
            root.join("wrong.json"),
            root.join("wrong.txt"),
            root.join("wrong.exe"),
        ] {
            let s = bad.to_string_lossy().into_owned();
            assert!(
                export_backup_file(&s, payload).is_err(),
                "export should reject {s}"
            );
            assert!(import_backup_file(&s).is_err(), "import should reject {s}");
        }

        // Relative paths & parent-directory traversal
        for rel in [
            "backup.epilodbackup",
            "./backup.epilodbackup",
            "sub/backup.epilodbackup",
            "../evil.epilodbackup",
            r"..\evil.epilodbackup",
            &format!("{}\\..\\evil.epilodbackup", root.display()),
            r"\rooted-without-drive.epilodbackup",
        ] {
            assert!(
                export_backup_file(rel, payload).is_err(),
                "export should reject {rel}"
            );
            assert!(
                import_backup_file(rel).is_err(),
                "import should reject {rel}"
            );
        }

        // UNC paths, device paths, URL schemes, invalid chars, ADS, and bidi unicode
        for unsafe_path in [
            "",
            "   ",
            r"\\server\share\backup.epilodbackup",
            "//server/share/backup.epilodbackup",
            r"\\?\UNC\server\share\backup.epilodbackup",
            r"\\.\C:\temp\backup.epilodbackup",
            "file:///C:/temp/backup.epilodbackup",
            &format!("{}<bad>.epilodbackup", root.join("x").display()),
            &format!("{}:ads", valid_str),
            &format!("{}\u{202E}evil.epilodbackup", root.join("x").display()),
        ] {
            assert!(
                export_backup_file(unsafe_path, payload).is_err(),
                "export should reject {unsafe_path:?}"
            );
            assert!(
                import_backup_file(unsafe_path).is_err(),
                "import should reject {unsafe_path:?}"
            );
        }

        // Symlink / reparse point check (best-effort on Windows if privilege/DevMode is enabled)
        #[cfg(windows)]
        {
            let link_path = root.join("link.epilodbackup");
            if std::os::windows::fs::symlink_file(&valid_path, &link_path).is_ok() {
                let link_str = link_path.to_string_lossy().into_owned();
                assert!(export_backup_file(&link_str, payload).is_err());
                assert!(import_backup_file(&link_str).is_err());
            }
            // Also test directory junction via PowerShell/mklink? Even simpler: verify NTFS ADS/invalid prefix
            let ext_valid = format!(r"\\?\{}", root.join("ext-valid.epilodbackup").display());
            assert!(export_backup_file(&ext_valid, payload).is_ok());
            assert_eq!(import_backup_file(&ext_valid).unwrap(), payload);
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn userdata_domain_bak_recovers_from_corrupt_primary() {
        let root = std::env::temp_dir().join(format!("epilod-bak-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();

        let v1 = r#"{"friends":["alice"]}"#;
        let v2 = r#"{"friends":["alice","bob"]}"#;
        write_userdata_domain_in(&root, "prefs", v1).unwrap();
        write_userdata_domain_in(&root, "prefs", v2).unwrap();

        // Corrupt primary prefs.json; reader must recover v1 from prefs.json.bak
        let primary = resolve_domain_path(&root, "prefs").unwrap();
        fs::write(&primary, "{corrupt_json").unwrap();
        let recovered = read_userdata_domain_in(&root, "prefs").unwrap();
        assert_eq!(recovered.as_deref(), Some(v1));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn save_validated_file_rejects_traversal_relative_and_bad_ext() {
        let root = std::env::temp_dir().join(format!("epilod-save-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();

        assert!(save_validated_file("relative.png", &["png"], b"123").is_err());
        let traversal = format!("{}\\..\\evil.png", root.to_string_lossy());
        assert!(save_validated_file(&traversal, &["png"], b"123").is_err());
        let bad_ext = root.join("script.exe");
        assert!(save_validated_file(&bad_ext.to_string_lossy(), &["png"], b"123").is_err());

        let ok_path = root.join("chat.png");
        save_validated_file(&ok_path.to_string_lossy(), &["png"], b"PNGDATA").unwrap();
        assert_eq!(fs::read(&ok_path).unwrap(), b"PNGDATA");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn corrupt_primary_and_backup_returns_err_instead_of_raw_text() {
        let root = std::env::temp_dir().join(format!("epilod-corrupt-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();

        let primary = resolve_domain_path(&root, "prefs").unwrap();
        if let Some(parent) = primary.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let bak = primary.with_extension("json.bak");
        fs::write(&primary, "{bad_primary").unwrap();
        fs::write(&bak, "{bad_backup").unwrap();

        let res = read_userdata_domain_in(&root, "prefs");
        assert!(res.is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn window_bounds_clamp_enforces_minimum_and_work_area() {
        let clamped = clamp_window_bounds(
            WindowBounds {
                width: 400,
                height: 300,
                x: Some(3000),
                y: Some(-500),
                maximized: false,
            },
            0,
            0,
            1920,
            1040,
        );
        assert_eq!(clamped.width, 1024);
        assert_eq!(clamped.height, 640);
        assert_eq!(clamped.x, Some(1920 - 1024));
        assert_eq!(clamped.y, Some(0));
    }

    #[test]
    fn merge_window_bounds_ignores_minimized_and_preserves_normal_size_when_maximized() {
        let prev = WindowBounds {
            width: 1400,
            height: 860,
            x: Some(120),
            y: Some(80),
            maximized: false,
        };
        // Minimized close (-32000, -32000, 160x28) must be ignored
        assert!(merge_window_bounds_on_close(
            Some(prev),
            WindowBounds {
                width: 160,
                height: 28,
                x: Some(-32000),
                y: Some(-32000),
                maximized: false,
            },
            true,
        )
        .is_none());

        // Maximized close preserves previous normal width/height/position and sets maximized = true
        let merged = merge_window_bounds_on_close(
            Some(prev),
            WindowBounds {
                width: 1920,
                height: 1080,
                x: Some(0),
                y: Some(0),
                maximized: true,
            },
            false,
        )
        .unwrap();
        assert_eq!(merged.width, 1400);
        assert_eq!(merged.height, 860);
        assert_eq!(merged.x, Some(120));
        assert_eq!(merged.y, Some(80));
        assert!(merged.maximized);
    }
}

#[derive(Debug, Clone, Copy, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub width: u32,
    pub height: u32,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub maximized: bool,
}

pub fn clamp_window_bounds(
    mut b: WindowBounds,
    work_x: i32,
    work_y: i32,
    work_w: u32,
    work_h: u32,
) -> WindowBounds {
    let max_w = work_w.max(1024);
    let max_h = work_h.max(640);
    b.width = b.width.clamp(1024, max_w);
    b.height = b.height.clamp(640, max_h);
    if let (Some(x), Some(y)) = (b.x, b.y) {
        let max_x = work_x + (work_w as i32 - b.width as i32).max(0);
        let max_y = work_y + (work_h as i32 - b.height as i32).max(0);
        b.x = Some(x.clamp(work_x, max_x));
        b.y = Some(y.clamp(work_y, max_y));
    }
    b
}

pub fn merge_window_bounds_on_close(
    prev: Option<WindowBounds>,
    current: WindowBounds,
    is_minimized: bool,
) -> Option<WindowBounds> {
    if is_minimized {
        return None;
    }
    if current.maximized {
        let base = prev.unwrap_or(WindowBounds {
            width: 1360,
            height: 820,
            x: None,
            y: None,
            maximized: true,
        });
        return Some(WindowBounds {
            width: base.width.max(1024),
            height: base.height.max(640),
            x: base.x,
            y: base.y,
            maximized: true,
        });
    }
    Some(WindowBounds {
        width: current.width.max(1024),
        height: current.height.max(640),
        x: current.x,
        y: current.y,
        maximized: false,
    })
}

pub fn load_window_bounds() -> Option<WindowBounds> {
    let dir = userdata_root_dir()?;
    let path = dir.join("window_bounds.json");
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str::<WindowBounds>(&raw).ok()
}

pub fn save_window_bounds(bounds: WindowBounds) -> Result<(), String> {
    let Some(dir) = userdata_root_dir() else {
        return Ok(());
    };
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating userdata dir: {e}"))?;
    let path = dir.join("window_bounds.json");
    let json = serde_json::to_string(&bounds)
        .map_err(|e| format!("Failed serializing window bounds: {e}"))?;
    write_atomic(&path, json.as_bytes())
}
