pub mod autosync;
pub mod chat_history;
pub mod dm_extras;
pub mod error_report;
pub mod job_object;

#[cfg(windows)]
pub mod cloud_sync;
pub mod discord_rpc;
#[cfg(windows)]
pub mod intro;
#[cfg(windows)]
pub mod media_library;
#[cfg(windows)]
pub mod mpv;
pub mod oauth;
#[cfg(windows)]
pub mod p2p;
#[cfg(windows)]
pub mod power;
#[cfg(windows)]
pub mod presence;
#[cfg(windows)]
pub mod screenshot;
#[cfg(windows)]
pub mod sparse_align;
pub mod storage;
#[cfg(all(test, windows))]
mod stream_e2e;
#[cfg(windows)]
pub mod stream_host;
#[cfg(windows)]
pub mod stream_shaders;
#[cfg(all(test, windows))]
mod stream_soak;
#[cfg(windows)]
pub mod stream_subtitles;
#[cfg(windows)]
pub mod stream_viewer;
#[cfg(windows)]
pub mod subtitles;
#[cfg(windows)]
pub mod syncplay;
pub mod thumbnails;
pub mod tray;
#[cfg(windows)]
pub mod turn;
#[cfg(windows)]
pub mod updater;
#[cfg(windows)]
pub mod voice;
#[cfg(windows)]
pub mod webview_permissions;
#[cfg(windows)]
pub mod win_toast;

use epilod_core::rate_limit::CommandRateGuard;
use epilod_core::validation::LocalPathOptions;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

#[derive(Debug, Default)]
pub struct NetworkSharePolicy {
    allow: AtomicBool,
}

impl NetworkSharePolicy {
    pub fn new(allow: bool) -> Self {
        Self {
            allow: AtomicBool::new(allow),
        }
    }

    pub fn set(&self, allow: bool) {
        self.allow.store(allow, Ordering::SeqCst);
    }

    pub fn options(&self) -> LocalPathOptions {
        LocalPathOptions {
            allow_network_shares: self.allow.load(Ordering::SeqCst),
        }
    }
}

/// Fix 15: Returns true when viewport dimensions are collapsed (e.g. minimized),
/// meaning any cached HWND rect must be invalidated.
pub fn is_zero_viewport(width: i32, height: i32) -> bool {
    width <= 0 || height <= 0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DragRestoreBounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

pub fn scale_logical_min_size(min_w: i32, min_h: i32, scale_factor: f64) -> (i32, i32) {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    (
        ((min_w as f64) * scale).round() as i32,
        ((min_h as f64) * scale).round() as i32,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn compute_drag_restore_bounds(
    cursor_x: i32,
    cursor_y: i32,
    max_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    normal_size: (i32, i32),
    min_size: (i32, i32),
) -> DragRestoreBounds {
    let max_w = (max_rect.2 - max_rect.0).max(1);
    let max_h = (max_rect.3 - max_rect.1).max(1);
    let min_w = min_size.0.max(320).min(max_w);
    let min_h = min_size.1.max(240).min(max_h);

    let mut width = normal_size.0.max(min_w).min(max_w);
    let mut height = normal_size.1.max(min_h).min(max_h);
    if width >= max_w - 24 && height >= max_h - 24 {
        width = (((max_w as f64) * 0.80).round() as i32)
            .max(min_w)
            .min(max_w);
        height = (((max_h as f64) * 0.82).round() as i32)
            .max(min_h)
            .min(max_h);
    }

    let ratio = ((cursor_x - max_rect.0) as f64 / max_w as f64).clamp(0.08, 0.92);
    let offset_y = (cursor_y - max_rect.1).clamp(8, 44);
    let x = cursor_x - ((width as f64 * ratio).round() as i32);
    let y = (cursor_y - offset_y).max(work_rect.1);

    DragRestoreBounds {
        x,
        y,
        width,
        height,
    }
}

/// Tracks minimize/restore and fullscreen state transitions so `on_window_event`
/// only emits `window://restored` or `window://fullscreen` on actual transitions,
/// preventing IPC storms during drag-resizing and focus changes.
#[derive(Debug, Default)]
pub struct WindowTransitionTracker {
    was_minimized: AtomicBool,
    last_fullscreen: AtomicBool,
}

impl WindowTransitionTracker {
    pub fn on_resize(&self, width: u32, height: u32) -> bool {
        if width == 0 || height == 0 {
            self.was_minimized.store(true, Ordering::Release);
            false
        } else {
            self.was_minimized.swap(false, Ordering::AcqRel)
        }
    }

    pub fn on_fullscreen_sample(&self, is_fullscreen: bool) -> Option<bool> {
        let prev = self.last_fullscreen.swap(is_fullscreen, Ordering::AcqRel);
        if prev != is_fullscreen {
            Some(is_fullscreen)
        } else {
            None
        }
    }
}

/// Fix 18: Exempt explicit backup switches and distinct room/endpoint transitions
/// from aggressive `sync_connect` rate lockouts while still bounding abusive repeats.
pub fn check_sync_connect_allowed(
    guard: &mut CommandRateGuard,
    endpoint: &str,
    room: &str,
    is_backup_switch: bool,
    now: Instant,
) -> bool {
    if is_backup_switch {
        return guard.allow("sync_backup", 6, Duration::from_secs(10), now);
    }
    let key = format!("sync_connect:{endpoint}:{room}");
    guard.allow(&key, 6, Duration::from_secs(10), now)
}

pub fn resolve_update_target_dir(
    exe_dir: Option<&Path>,
    registry_dir: Option<&Path>,
    default_dir: &Path,
) -> PathBuf {
    if let Some(dir) = exe_dir {
        let norm = dir
            .to_string_lossy()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_ascii_lowercase();
        let is_cargo_dev = norm.ends_with("/target/debug") || norm.ends_with("/target/release");
        if !is_cargo_dev
            && (dir.join("epilod-install-manifest.json").is_file()
                || dir.join("Epilod Party.exe").is_file()
                || dir.join("epilod-party.exe").is_file())
        {
            return dir.to_path_buf();
        }
    }

    if let Some(reg) = registry_dir {
        if !reg.as_os_str().is_empty() {
            return reg.to_path_buf();
        }
    }

    default_dir.to_path_buf()
}

#[cfg(windows)]
mod windows_app {
    use super::*;
    use crate::autosync::{
        detect_embedded_subtitle_languages_from_video, execute_auto_sync, execute_two_anchor_sync,
        AutoSyncController, AutoSyncResultDto, DetectedSubtitleLangDto, SubtitleLangProbeTrackDto,
    };
    use crate::mpv::hwnd::PhysicalRect;
    use crate::mpv::MpvController;
    use crate::syncplay::{LocalFileMeta, SyncCommand, SyncController};
    use epilod_core::logging::{LogLevel, LogsSnapshot, RingLogger};
    use epilod_core::mpv_ipc::{
        loadfile_cmd, reset_p2p_stream_mpv_props_cmds, set_aid_cmd, set_aspect_mode_cmds,
        set_audio_delay_cmd, set_dialogue_boost_cmd, set_loop_cmd, set_mute_cmd,
        set_p2p_cinema_restore_cmds, set_p2p_stream_mpv_props_cmds, set_pause_cmd,
        set_secondary_sub_delay_cmd, set_secondary_sub_pos_cmd, set_secondary_sub_track_cmd,
        set_sid_cmd, set_speed_cmd, set_sub_delay_cmd, set_sub_style_cmds_with_bold,
        set_video_margin_left_cmd, set_video_margin_right_cmd, set_volume_cmd, show_osd_text_cmd,
        sub_add_cmd_with_title, sub_remove_cmd,
    };
    use epilod_core::p2p::{
        sanitize_chat_id, sanitize_shared_subtitle_ext, sanitize_shared_subtitle_name,
        MAX_SHARED_SUBTITLE_BYTES,
    };
    use epilod_core::subtitle_sync::{
        contains_arabic, decode_subtitle_bytes_with_hint, fix_rtl_subtitles, SubtitleEncodingHint,
    };
    use epilod_core::validation::{
        is_allowed_webview_url, sanitize_aspect_mode, sanitize_hex_color, sanitize_playback_speed,
        sanitize_username, validate_existing_local_file_with_options,
    };
    use std::path::PathBuf;
    use std::sync::atomic::AtomicU64;
    use std::sync::{Arc, Mutex};
    use std::time::SystemTime;
    use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

    static DECODED_SUB_SEQ: AtomicU64 = AtomicU64::new(1);
    static SHARED_SUB_SEQ: AtomicU64 = AtomicU64::new(1);

    use crate::intro::{execute_detect_intro, IntroDetectController, IntroDetectRequest};
    use crate::media_library::{
        check_local_files_exist as check_local_files_exist_impl,
        dpapi_protect_secret as dpapi_protect_impl, dpapi_unprotect_secret as dpapi_unprotect_impl,
        FindLocalMatchesRequest, MediaLibraryState,
    };
    use crate::syncplay::{
        build_room_watch_targets as build_room_watch_targets_impl,
        probe_pinned_rooms as probe_pinned_rooms_impl, ProbeRoomRequest, RoomOccupancyDto,
        RoomWatchTargetDto,
    };
    use crate::voice::{
        list_voice_devices, VoiceConfigDto, VoiceController, VoiceDeviceListDto,
        VoiceDiagnosticsDto,
    };
    use epilod_core::intro_detect::IntroDetectionOutcome;
    use epilod_core::matching::LocalMatchCandidate;
    use epilod_core::mpv_ipc::MpvChapter;
    use epilod_core::room_code::{parse_invite_link, DeepLinkInvite};

    const DEEP_LINK_PIPE_NAME: &str = r"\\.\pipe\EpilodParty_DeepLink_v1";

    pub struct AppState {
        pub mpv: Arc<MpvController>,
        pub sync: Arc<SyncController>,
        pub voice: Arc<VoiceController>,
        pub presence: Arc<crate::presence::PresenceHandle>,
        pub autosync: Arc<AutoSyncController>,
        pub intro_detect: Arc<IntroDetectController>,
        pub media_library: Arc<MediaLibraryState>,
        pub thumbnails: Arc<crate::thumbnails::ThumbnailController>,
        pub pending_deep_link: Arc<Mutex<Option<DeepLinkInvite>>>,
        pub pending_open_file: Arc<Mutex<Option<String>>>,
        pub logger: Arc<Mutex<RingLogger>>,
        pub rate_guard: Arc<Mutex<CommandRateGuard>>,
        pub network_policy: Arc<NetworkSharePolicy>,
        pub updater: Arc<crate::updater::UpdaterState>,
        pub oauth: Arc<crate::oauth::OAuthLoopbackState>,
        pub discord_rpc: Arc<crate::discord_rpc::DiscordRpcManager>,
        pub minimize_to_tray: Arc<AtomicBool>,
        pub force_quit: Arc<AtomicBool>,
        pub start_maximized: Arc<AtomicBool>,
        pub tray: crate::tray::TrayState,
        pub stream_host: Arc<crate::stream_host::StreamHostController>,
        pub stream_viewer: Arc<crate::stream_viewer::StreamViewerController>,
    }

    fn reset_p2p_stream_props(mpv: &MpvController) {
        let first_req = mpv.next_request_id();
        for _ in 0..5 {
            let _ = mpv.next_request_id();
        }
        for cmd in reset_p2p_stream_mpv_props_cmds(first_req) {
            let _ = mpv.send_command(cmd);
        }
        let restore_req = mpv.next_request_id();
        let _ = mpv.next_request_id();
        for cmd in set_p2p_cinema_restore_cmds(restore_req, false) {
            let _ = mpv.send_command(cmd);
        }
    }

    fn log_backend(state: &AppState, level: LogLevel, target: &str, code: Option<&str>, msg: &str) {
        if let Ok(mut lg) = state.logger.lock() {
            lg.log(level, target, code, msg, SystemTime::now(), Instant::now());
        }
    }

    fn check_rate(
        state: &AppState,
        bucket: &str,
        limit: usize,
        window: Duration,
    ) -> Result<(), String> {
        let mut guard = state
            .rate_guard
            .lock()
            .map_err(|_| "Rate guard poisoned".to_string())?;
        if guard.allow(bucket, limit, window, Instant::now()) {
            Ok(())
        } else {
            Err("Too many rapid commands. Please slow down slightly.".to_string())
        }
    }

    #[tauri::command]
    async fn mpv_start(
        app: AppHandle,
        window: WebviewWindow,
        state: State<'_, AppState>,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    ) -> Result<(), String> {
        let hwnd = window
            .hwnd()
            .map_err(|e| format!("Could not resolve parent HWND: {e}"))?
            .0 as isize;
        let rect = PhysicalRect {
            x,
            y,
            width,
            height,
        };
        state.mpv.start(&app, hwnd, rect).await.inspect_err(|e| {
            log_backend(
                &state,
                LogLevel::Error,
                "mpv.start",
                Some("ERR_MPV_START"),
                e,
            );
        })
    }

    #[tauri::command]
    async fn mpv_resize(
        state: State<'_, AppState>,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        force: Option<bool>,
    ) -> Result<(), String> {
        state.mpv.resize(
            PhysicalRect {
                x,
                y,
                width,
                height,
            },
            force.unwrap_or(false),
        )
    }

    #[tauri::command]
    async fn mpv_set_visible(state: State<'_, AppState>, visible: bool) -> Result<(), String> {
        state.mpv.set_visible(visible)
    }

    #[tauri::command]
    async fn mpv_get_surface_state(
        state: State<'_, AppState>,
    ) -> Result<crate::mpv::MpvSurfaceState, String> {
        Ok(state.mpv.surface_state())
    }

    #[tauri::command]
    async fn mpv_backdrop_frame(
        state: State<'_, AppState>,
        max_width: Option<i32>,
        max_height: Option<i32>,
    ) -> Result<tauri::ipc::Response, String> {
        let w = max_width.unwrap_or(240);
        let h = max_height.unwrap_or(135);
        let bytes = state.mpv.capture_backdrop_frame(w, h).await?;
        Ok(tauri::ipc::Response::new(bytes))
    }

    #[tauri::command]
    async fn mpv_capture_freeze_frame(
        state: State<'_, AppState>,
    ) -> Result<tauri::ipc::Response, String> {
        let bytes = state.mpv.capture_clean_freeze_frame().await?;
        Ok(tauri::ipc::Response::new(bytes))
    }

    #[tauri::command]
    async fn mpv_load(
        state: State<'_, AppState>,
        path: String,
        frontend_gen: Option<u64>,
    ) -> Result<u64, String> {
        let opts = state.network_policy.options();
        let valid_path = tokio::task::spawn_blocking(move || {
            validate_existing_local_file_with_options(&path, opts).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("Failed validating video path: {e}"))??;
        let path_str = valid_path.to_string_lossy().into_owned();

        state.autosync.cancel();
        state.intro_detect.cancel();
        let _load_guard = state.mpv.acquire_load_lock().await;
        state.stream_viewer.stop().await;
        reset_p2p_stream_props(&state.mpv);
        let req = state.mpv.next_request_id();
        let gen = state
            .mpv
            .prepare_for_load_with_req_and_frontend_gen(Some(req), frontend_gen);
        state.mpv.set_media_loaded(false);
        let pause_req = state.mpv.next_request_id();
        let _ = state.mpv.send_command(set_pause_cmd(pause_req, true));

        if let Err(e) = state.mpv.send_command(loadfile_cmd(req, &path_str)) {
            state.mpv.cancel_pending_load_req(req);
            state.mpv.set_media_loaded(false);
            state.mpv.clear_loading_flag();
            return Err(e);
        }
        state.sync.reset_for_new_file();
        state.sync.set_local_file(None);
        state.sync.set_local_media_path(Some(valid_path.clone()));

        log_backend(
            &state,
            LogLevel::Info,
            "mpv.load",
            None,
            &format!(
                "Loaded local media file ({})",
                valid_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("video")
            ),
        );
        Ok(gen)
    }

    #[tauri::command]
    async fn mpv_load_stream_url(
        state: State<'_, AppState>,
        url: String,
        frontend_gen: Option<u64>,
    ) -> Result<u64, String> {
        let valid_url =
            epilod_core::validation::validate_stream_url(&url).map_err(|e| e.to_string())?;
        // DEF-025: Resolve stream host and block private/loopback/CGNAT/link-local IPs
        {
            let after_scheme = valid_url
                .split_once("://")
                .map(|(_, rest)| rest)
                .unwrap_or("");
            let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
            let host_port = authority.rsplit('@').next().unwrap_or("");
            let default_port: u16 =
                if valid_url.starts_with("https://") || valid_url.starts_with("wss://") {
                    443
                } else {
                    80
                };
            let (host, port) = if host_port.starts_with('[') {
                if let Some(end) = host_port.find(']') {
                    let h = &host_port[1..end];
                    let p = host_port[end + 1..]
                        .strip_prefix(':')
                        .and_then(|s| s.parse::<u16>().ok())
                        .unwrap_or(default_port);
                    (h.to_string(), p)
                } else {
                    return Err("Invalid stream URL host.".to_string());
                }
            } else if let Some((h, p_str)) = host_port.rsplit_once(':') {
                let p = p_str.parse::<u16>().unwrap_or(default_port);
                (h.to_string(), p)
            } else {
                (host_port.to_string(), default_port)
            };
            if host.is_empty() {
                return Err("Invalid stream URL host.".to_string());
            }
            let addrs: Vec<std::net::SocketAddr> = tokio::time::timeout(
                Duration::from_secs(3),
                tokio::net::lookup_host((host.as_str(), port)),
            )
            .await
            .map_err(|_| "Timed out resolving stream host.".to_string())?
            .map_err(|e| format!("Failed resolving stream host: {e}"))?
            .collect();
            if addrs.is_empty()
                || addrs
                    .iter()
                    .any(|a| crate::dm_extras::is_private_or_disallowed_ip(a.ip()))
            {
                return Err("Blocked stream URL resolving to a non-public IP address.".to_string());
            }
        }
        state.autosync.cancel();
        state.intro_detect.cancel();
        let _load_guard = state.mpv.acquire_load_lock().await;
        state.stream_viewer.stop().await;
        reset_p2p_stream_props(&state.mpv);
        let req = state.mpv.next_request_id();
        let gen = state
            .mpv
            .prepare_for_load_with_req_and_frontend_gen(Some(req), frontend_gen);
        state.mpv.set_media_loaded(false);
        let pause_req = state.mpv.next_request_id();
        let _ = state.mpv.send_command(set_pause_cmd(pause_req, true));

        if let Err(e) = state.mpv.send_command(loadfile_cmd(req, &valid_url)) {
            state.mpv.cancel_pending_load_req(req);
            state.mpv.set_media_loaded(false);
            state.mpv.clear_loading_flag();
            return Err(e);
        }
        state.sync.reset_for_new_file();
        state.sync.set_local_file(None);
        state.sync.set_local_media_path(None);
        Ok(gen)
    }

    #[tauri::command]
    async fn mpv_set_pause(state: State<'_, AppState>, paused: bool) -> Result<(), String> {
        check_rate(&state, "mpv_transport", 40, Duration::from_secs(2))?;
        if state.mpv.note_paused(paused) {
            return Ok(());
        }
        let req = state.mpv.next_request_id();
        state.mpv.send_command(set_pause_cmd(req, paused))
    }

    #[tauri::command]
    async fn mpv_seek(
        app: AppHandle,
        state: State<'_, AppState>,
        seconds: f64,
        preview: Option<bool>,
        client_seek_seq: Option<u64>,
    ) -> Result<(), String> {
        check_rate(&state, "mpv_transport", 40, Duration::from_secs(2))?;
        if state.stream_viewer.is_p2p_viewer() && !state.stream_viewer.is_buffered(seconds).await {
            if preview.unwrap_or(false) {
                state.mpv.note_client_seek_seq(client_seek_seq);
                return Ok(());
            }
            let target_secs = seconds.max(0.0);
            state.mpv.note_client_seek_seq(client_seek_seq);
            state.stream_viewer.set_playhead_secs(target_secs).await;
            state.stream_viewer.notify_urgent_seek(target_secs);
            let load_id = state.mpv.current_load_identity();
            let _ = state.mpv.apply_sync_pause_for_identity(&app, true, load_id);
            let _ = app.emit(
                "stream://big-seek-start",
                serde_json::json!({ "targetSecs": target_secs }),
            );
            return Ok(());
        }
        state
            .mpv
            .dispatch_seek(seconds, preview.unwrap_or(false), client_seek_seq)
    }

    #[tauri::command]
    async fn mpv_load_p2p_stream(
        state: State<'_, AppState>,
        session_id: String,
        epoch: u16,
        start_secs: f64,
        is_epoch_reload: bool,
        frontend_gen: Option<u64>,
    ) -> Result<u64, String> {
        check_rate(&state, "p2p_stream_load", 16, Duration::from_secs(4))?;
        let Some((port, token, _cur_url, epoch_start_secs)) =
            state.stream_viewer.active_session_info(&session_id).await
        else {
            return Err("No matching active P2P stream viewer session.".to_string());
        };
        let url = format!("http://127.0.0.1:{port}/{epoch}/stream.m3u8");
        let safe_start = epilod_core::fmp4::safe_mpv_epoch_start_secs(start_secs, epoch_start_secs);
        state.stream_viewer.set_playhead_secs(safe_start).await;
        if is_epoch_reload {
            state.stream_viewer.cancel_stale_long_polls().await;
        }

        state.autosync.cancel();
        state.intro_detect.cancel();
        let _load_guard = state.mpv.acquire_load_lock().await;
        let first_req = state.mpv.next_request_id();
        for _ in 0..5 {
            let _ = state.mpv.next_request_id();
        }
        // Set mpv v0.42.0 stream options under `_load_guard`. Do NOT reset `start` immediately
        // after async `loadfile`; it resets on `mpv_load`, `mpv_load_stream_url`, or `mpv_stop`.
        for cmd in set_p2p_stream_mpv_props_cmds(first_req, &token, safe_start) {
            let _ = state.mpv.send_command(cmd);
        }
        if !is_epoch_reload {
            let pause_req = state.mpv.next_request_id();
            let _ = state.mpv.send_command(set_pause_cmd(pause_req, true));
        }

        let req = state.mpv.next_request_id();
        let gen = state
            .mpv
            .prepare_for_load_with_req_and_frontend_gen(Some(req), frontend_gen);
        state.mpv.seed_snapshot_position(safe_start);
        if !is_epoch_reload {
            state.mpv.set_media_loaded(false);
        }
        if let Err(e) = state.mpv.send_command(loadfile_cmd(req, &url)) {
            state.mpv.cancel_pending_load_req(req);
            if !is_epoch_reload {
                state.mpv.set_media_loaded(false);
            }
            state.mpv.clear_loading_flag();
            return Err(e);
        }
        if !is_epoch_reload {
            state.sync.set_local_media_path(None);
        }
        Ok(gen)
    }

    #[tauri::command]
    async fn stream_probe_encoders(
        app: AppHandle,
        state: State<'_, AppState>,
    ) -> Result<crate::stream_host::EncoderProbeResult, String> {
        check_rate(&state, "p2p_stream_probe_enc", 8, Duration::from_secs(10))?;
        let ffmpeg = crate::mpv::process::resolve_ffmpeg_exe(&app)
            .ok_or_else(|| "ffmpeg.exe not found in bundled resources.".to_string())?;
        Ok(crate::stream_host::probe_encoders_cached(&ffmpeg).await)
    }

    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct LocalLoopbackStreamInfo {
        session_id: String,
        epoch: u16,
        port: u16,
    }

    #[tauri::command]
    async fn stream_local_loopback_start(
        app: AppHandle,
        state: State<'_, AppState>,
        file_path: String,
        target_kbps: u32,
        max_height: u32,
        audio_ff_index: Option<u32>,
    ) -> Result<LocalLoopbackStreamInfo, String> {
        check_rate(&state, "p2p_stream_loopback", 8, Duration::from_secs(10))?;
        let opts = state.network_policy.options();
        let valid_path = tokio::task::spawn_blocking(move || {
            validate_existing_local_file_with_options(&file_path, opts).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("Failed validating stream source path: {e}"))??;
        let ffmpeg = crate::mpv::process::resolve_ffmpeg_exe(&app)
            .ok_or_else(|| "ffmpeg.exe not found in bundled resources.".to_string())?;
        let (session_id, epoch, port, _url) = state
            .stream_host
            .start_local_loopback(
                ffmpeg,
                valid_path,
                target_kbps,
                max_height,
                audio_ff_index,
                Arc::clone(&state.stream_viewer),
            )
            .await?;
        Ok(LocalLoopbackStreamInfo {
            session_id,
            epoch,
            port,
        })
    }

    #[tauri::command]
    async fn stream_local_loopback_seek(
        state: State<'_, AppState>,
        target_secs: f64,
    ) -> Result<(u16, f64), String> {
        check_rate(
            &state,
            "p2p_stream_loopback_seek",
            12,
            Duration::from_secs(5),
        )?;
        state
            .stream_host
            .seek_local_loopback(target_secs, Arc::clone(&state.stream_viewer))
            .await
    }

    #[tauri::command]
    async fn stream_local_loopback_stop(state: State<'_, AppState>) -> Result<(), String> {
        check_rate(
            &state,
            "p2p_stream_loopback_stop",
            12,
            Duration::from_secs(5),
        )?;
        state.stream_host.stop().await;
        state.stream_viewer.stop().await;
        reset_p2p_stream_props(&state.mpv);
        Ok(())
    }

    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct StreamHostStartDto {
        session_id: String,
        mode: String,
        duration_secs: Option<f64>,
        seg_duration_ms: u32,
        has_hdr: bool,
        epoch: u16,
        port: u16,
        url: String,
    }

    #[tauri::command]
    #[allow(clippy::too_many_arguments)]
    async fn stream_host_start(
        app: AppHandle,
        state: State<'_, AppState>,
        file_path: String,
        target_kbps: Option<u32>,
        max_height: Option<u32>,
        audio_ff_index: Option<u32>,
        replace: Option<bool>,
        start_secs: Option<f64>,
    ) -> Result<StreamHostStartDto, String> {
        check_rate(&state, "p2p_stream_host_start", 16, Duration::from_secs(10))?;
        let validated =
            validate_existing_local_file_with_options(&file_path, state.network_policy.options())
                .map_err(|e| e.to_string())?;
        let media_name = validated
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Stream")
            .to_string();
        let ffmpeg_exe = crate::mpv::process::resolve_ffmpeg_exe(&app)
            .ok_or_else(|| "ffmpeg.exe not found in application resources".to_string())?;
        let bitrate = target_kbps.unwrap_or(750).clamp(64, 8_000);
        let max_h = max_height.unwrap_or(720).clamp(240, 1080);
        let resolved_start = start_secs
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or_else(|| state.mpv.snapshot().position.max(0.0));
        // Production P2P host watches its own local file, so pass `viewer = None` (zero redundant 120 MiB buffer).
        state.stream_host.set_app_handle(app.clone());
        let (session_id, mode, duration_secs, seg_duration_ms, has_hdr, epoch, port, url) = state
            .stream_host
            .start_p2p_stream(
                ffmpeg_exe,
                validated,
                bitrate,
                max_h,
                audio_ff_index,
                resolved_start,
                None,
            )
            .await?;
        let (start_seg_idx, aligned_start_secs) =
            match state.stream_host.active_aligned_start().await {
                Some((idx, secs)) => (Some(idx), Some(secs)),
                None => (None, None),
            };
        let info = epilod_core::cloud_sync::CloudStreamInfo {
            session_id: session_id.clone(),
            host_username: String::new(),
            mode: mode.clone(),
            media_name,
            duration_secs,
            seg_duration_ms: Some(seg_duration_ms),
            size_hash: None,
            bitrate_kbps: Some(bitrate),
            has_hdr,
            start_seg_idx,
            aligned_start_secs,
        };
        state.sync.stream_start(info, replace.unwrap_or(false));
        Ok(StreamHostStartDto {
            session_id,
            mode,
            duration_secs,
            seg_duration_ms,
            has_hdr,
            epoch,
            port,
            url,
        })
    }

    #[tauri::command]
    async fn stream_host_stop(state: State<'_, AppState>) -> Result<(), String> {
        check_rate(&state, "p2p_stream_host_stop", 16, Duration::from_secs(10))?;
        if let Some(sid) = state.stream_host.active_session_id().await {
            state.sync.stream_stop(sid);
        }
        state.stream_host.stop().await;
        if state.stream_viewer.is_p2p_viewer() {
            state.stream_viewer.stop().await;
            reset_p2p_stream_props(&state.mpv);
        }
        Ok(())
    }

    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct StreamViewerJoinDto {
        session_id: String,
        port: u16,
        url: String,
        epoch: u16,
        start_secs: f64,
    }

    #[tauri::command]
    #[allow(clippy::too_many_arguments)]
    async fn stream_viewer_join(
        app: AppHandle,
        state: State<'_, AppState>,
        session_id: String,
        host_username: String,
        media_name: String,
        duration_secs: Option<f64>,
        seg_duration_ms: Option<u32>,
        start_secs: Option<f64>,
        start_seg_idx: Option<u32>,
        aligned_start_secs: Option<f64>,
    ) -> Result<StreamViewerJoinDto, String> {
        check_rate(
            &state,
            "p2p_stream_viewer_join",
            12,
            Duration::from_secs(10),
        )?;
        let clean_sid = session_id.trim().to_ascii_lowercase();
        if clean_sid.len() < 16 || !clean_sid.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Invalid stream session ID".to_string());
        }
        let aligned_start = match (start_seg_idx, aligned_start_secs) {
            (None, None) => None,
            (Some(idx), Some(secs)) if secs.is_finite() && secs >= 0.0 => Some((idx, secs)),
            (Some(_), Some(_)) => return Err("Invalid aligned_start_secs".to_string()),
            _ => return Err("Partial stream alignment metadata".to_string()),
        };
        let (port, _token, url, epoch, settled_start_secs) = if aligned_start.is_some() {
            state
                .stream_viewer
                .start_p2p_viewer_aligned(
                    clean_sid.clone(),
                    host_username,
                    duration_secs,
                    seg_duration_ms,
                    Some(app),
                    start_secs,
                    aligned_start,
                )
                .await?
        } else {
            state
                .stream_viewer
                .start_p2p_viewer(
                    clean_sid.clone(),
                    host_username,
                    duration_secs,
                    seg_duration_ms,
                    Some(app),
                    start_secs,
                )
                .await?
        };
        state.sync.reset_for_new_file();
        state.sync.set_local_file(Some(LocalFileMeta {
            name: media_name,
            size_bytes: None,
            duration_secs: duration_secs.unwrap_or(0.0).max(0.0),
            hash_identity: false,
            is_stream_viewer: true,
        }));
        Ok(StreamViewerJoinDto {
            session_id: clean_sid,
            port,
            url,
            epoch,
            start_secs: settled_start_secs,
        })
    }

    #[tauri::command]
    async fn stream_viewer_leave(state: State<'_, AppState>) -> Result<(), String> {
        check_rate(
            &state,
            "p2p_stream_viewer_leave",
            16,
            Duration::from_secs(10),
        )?;
        state.stream_viewer.stop().await;
        state.sync.set_local_file(None);
        reset_p2p_stream_props(&state.mpv);
        Ok(())
    }

    #[tauri::command]
    async fn stream_request_from_host(state: State<'_, AppState>) -> Result<(), String> {
        check_rate(&state, "p2p_stream_req", 1, Duration::from_secs(30))?;
        state.sync.stream_request();
        Ok(())
    }

    #[tauri::command]
    async fn stream_set_data_mode(state: State<'_, AppState>, mode: String) -> Result<(), String> {
        check_rate(&state, "p2p_stream_data_mode", 24, Duration::from_secs(10))?;
        let parsed = epilod_core::p2p_stream::SwarmDataMode::from_wire(&mode);
        state.stream_host.set_data_mode_and_adapt(parsed).await;
        state.stream_viewer.set_data_mode(parsed);
        Ok(())
    }

    #[tauri::command]
    async fn stream_set_quality_priority(
        state: State<'_, AppState>,
        enabled: bool,
    ) -> Result<(), String> {
        check_rate(
            &state,
            "p2p_stream_quality_priority",
            24,
            Duration::from_secs(10),
        )?;
        state.stream_host.set_quality_priority(enabled);
        Ok(())
    }

    #[tauri::command]
    async fn stream_set_allow_viewer_quality(
        state: State<'_, AppState>,
        enabled: bool,
    ) -> Result<(), String> {
        check_rate(
            &state,
            "p2p_stream_allow_viewer_quality",
            24,
            Duration::from_secs(10),
        )?;
        state.stream_host.set_allow_viewer_quality_control(enabled);
        Ok(())
    }

    #[tauri::command]
    async fn stream_get_swarm_stats(
        state: State<'_, AppState>,
    ) -> Result<crate::stream_host::StreamSwarmStatsDto, String> {
        if state.stream_host.is_hosting() {
            Ok(state.stream_host.swarm_stats_snapshot())
        } else {
            Ok(state.stream_viewer.swarm_stats_snapshot().await)
        }
    }

    #[tauri::command]
    async fn stream_probe_upload(
        state: State<'_, AppState>,
        data_saver: Option<bool>,
    ) -> Result<crate::stream_host::StreamUploadProbeDto, String> {
        check_rate(
            &state,
            "p2p_stream_probe_upload",
            16,
            Duration::from_secs(10),
        )?;
        Ok(state
            .stream_host
            .probe_upload(data_saver.unwrap_or(false))
            .await)
    }

    #[tauri::command]
    fn mpv_set_stream_cinema_restore(
        state: State<'_, AppState>,
        enabled: bool,
    ) -> Result<(), String> {
        let first_req = state.mpv.next_request_id();
        for _ in 0..(if enabled { 2 } else { 1 }) {
            let _ = state.mpv.next_request_id();
        }
        for cmd in set_p2p_cinema_restore_cmds(first_req, enabled) {
            state.mpv.send_command(cmd)?;
        }
        Ok(())
    }

    #[tauri::command]
    async fn mpv_set_stream_shaders(
        state: State<'_, AppState>,
        cas_fsr: bool,
        anime4k: bool,
    ) -> Result<Vec<String>, String> {
        check_rate(&state, "p2p_stream_shaders", 20, Duration::from_secs(4))?;
        let paths = crate::stream_shaders::ensure_stream_shader_paths(cas_fsr, anime4k)?;
        let req = state.mpv.next_request_id();
        state
            .mpv
            .send_command(epilod_core::mpv_ipc::set_glsl_shaders_cmd(req, &paths))?;
        Ok(paths)
    }

    #[tauri::command]
    async fn mpv_set_hwdec(state: State<'_, AppState>, mode: String) -> Result<(), String> {
        check_rate(&state, "p2p_stream_hwdec", 20, Duration::from_secs(4))?;
        let safe_mode = match mode.as_str() {
            "auto" | "auto-safe" | "d3d11va" | "no" => mode.as_str(),
            _ => return Err("Unsupported hwdec mode.".to_string()),
        };
        let req = state.mpv.next_request_id();
        state
            .mpv
            .send_command(epilod_core::mpv_ipc::set_hwdec_cmd(req, safe_mode))
    }

    #[tauri::command]
    async fn stream_viewer_set_audio_only(
        state: State<'_, AppState>,
        enabled: bool,
    ) -> Result<(), String> {
        check_rate(&state, "p2p_stream_audio_only", 12, Duration::from_secs(10))?;
        state.stream_viewer.set_audio_only_mode(enabled).await
    }

    #[tauri::command]
    async fn stream_viewer_request_quality(
        state: State<'_, AppState>,
        target_kbps: u16,
        max_height: u16,
    ) -> Result<(), String> {
        check_rate(
            &state,
            "p2p_stream_quality_req",
            12,
            Duration::from_secs(10),
        )?;
        state
            .stream_viewer
            .request_quality(target_kbps, max_height)
            .await
    }

    #[tauri::command]
    async fn stream_host_set_quality(
        state: State<'_, AppState>,
        target_kbps: u32,
        max_height: u32,
    ) -> Result<bool, String> {
        check_rate(
            &state,
            "p2p_stream_host_quality",
            12,
            Duration::from_secs(10),
        )?;
        state
            .stream_host
            .set_manual_quality(target_kbps, max_height)
            .await
    }

    #[tauri::command]
    async fn stream_host_set_audio_only_branch(
        state: State<'_, AppState>,
        enabled: bool,
    ) -> Result<bool, String> {
        check_rate(
            &state,
            "p2p_stream_audio_branch",
            12,
            Duration::from_secs(10),
        )?;
        state.stream_host.set_audio_only_branch(enabled, None).await
    }

    #[tauri::command]
    async fn stream_extract_embedded_subtitles(
        app: AppHandle,
        state: State<'_, AppState>,
        file_path: String,
    ) -> Result<Vec<crate::stream_subtitles::ExtractedSubtitleDto>, String> {
        check_rate(&state, "p2p_stream_subs", 8, Duration::from_secs(15))?;
        let opts = state.network_policy.options();
        let valid_path = tokio::task::spawn_blocking(move || {
            validate_existing_local_file_with_options(&file_path, opts).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("Failed validating subtitle source path: {e}"))??;
        let ffmpeg = crate::mpv::process::resolve_ffmpeg_exe(&app)
            .ok_or_else(|| "ffmpeg.exe not found in bundled resources.".to_string())?;
        let out_dir = crate::stream_shaders::stream_cache_dir().join("subs");
        Ok(
            crate::stream_subtitles::extract_embedded_text_subtitles(
                &ffmpeg,
                &valid_path,
                &out_dir,
            )
            .await,
        )
    }

    #[tauri::command]
    async fn stream_prewarm_next(
        app: AppHandle,
        state: State<'_, AppState>,
        file_path: String,
        target_kbps: Option<u32>,
    ) -> Result<crate::stream_host::StreamPrewarmDto, String> {
        check_rate(&state, "p2p_stream_prewarm", 8, Duration::from_secs(15))?;
        let opts = state.network_policy.options();
        let valid_path = tokio::task::spawn_blocking(move || {
            validate_existing_local_file_with_options(&file_path, opts).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("Failed validating pre-warm source path: {e}"))??;
        let ffmpeg = crate::mpv::process::resolve_ffmpeg_exe(&app)
            .ok_or_else(|| "ffmpeg.exe not found in bundled resources.".to_string())?;
        let kbps = target_kbps.unwrap_or(750).clamp(120, 8_000);
        Ok(state
            .stream_host
            .prewarm_next_episode(ffmpeg, valid_path, kbps)
            .await)
    }

    #[tauri::command]
    async fn mpv_stop(state: State<'_, AppState>) -> Result<(), String> {
        state.autosync.cancel();
        state.intro_detect.cancel();
        if let Some(sid) = state.stream_host.active_session_id().await {
            state.sync.stream_stop(sid);
            state.stream_host.stop().await;
        }
        let _load_guard = state.mpv.acquire_load_lock().await;
        state.stream_viewer.stop().await;
        reset_p2p_stream_props(&state.mpv);
        drop(_load_guard);
        state.mpv.stop_and_clear().await;
        Ok(())
    }

    #[tauri::command]
    async fn mpv_set_volume(state: State<'_, AppState>, volume: f64) -> Result<(), String> {
        check_rate(&state, "mpv_volume", 60, Duration::from_secs(2))?;
        let effective = state.voice.duck().set_user_volume(volume);
        let req = state.mpv.next_request_id();
        state.mpv.send_command(set_volume_cmd(req, effective))
    }

    #[tauri::command]
    async fn mpv_set_mute(state: State<'_, AppState>, muted: bool) -> Result<(), String> {
        check_rate(&state, "mpv_volume", 60, Duration::from_secs(2))?;
        let req = state.mpv.next_request_id();
        state.mpv.send_command(set_mute_cmd(req, muted))
    }

    #[tauri::command]
    async fn mpv_set_speed(state: State<'_, AppState>, speed: f64) -> Result<(), String> {
        let safe = sanitize_playback_speed(speed).map_err(|e| e.to_string())?;
        let req = state.mpv.next_request_id();
        state.mpv.send_command(set_speed_cmd(req, safe))
    }

    #[tauri::command]
    async fn mpv_set_loop(state: State<'_, AppState>, looping: bool) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state.mpv.send_command(set_loop_cmd(req, looping))
    }

    #[tauri::command]
    async fn mpv_set_aspect_mode(state: State<'_, AppState>, aspect: String) -> Result<(), String> {
        let safe = sanitize_aspect_mode(&aspect).map_err(|e| e.to_string())?;
        let first_id = state.mpv.next_request_id_range(2);
        for cmd in set_aspect_mode_cmds(first_id, safe) {
            state.mpv.send_command(cmd)?;
        }
        Ok(())
    }

    #[tauri::command]
    async fn mpv_set_dialogue_boost(
        state: State<'_, AppState>,
        enabled: bool,
    ) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state.mpv.send_command(set_dialogue_boost_cmd(req, enabled))
    }

    #[tauri::command]
    async fn mpv_set_video_margin_left(
        state: State<'_, AppState>,
        ratio: f64,
    ) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state
            .mpv
            .send_command(set_video_margin_left_cmd(req, ratio))
    }

    #[tauri::command]
    async fn mpv_set_video_margin_right(
        state: State<'_, AppState>,
        ratio: f64,
    ) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state
            .mpv
            .send_command(set_video_margin_right_cmd(req, ratio))
    }

    fn prune_decoded_subs_dir(sub_dir: &Path, keep_latest: usize) {
        let Ok(entries) = std::fs::read_dir(sub_dir) else {
            return;
        };
        let mut files: Vec<(SystemTime, PathBuf)> = entries
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let p = e.path();
                let name = p.file_name()?.to_str()?;
                if !name.starts_with("decoded_") {
                    return None;
                }
                let modified = e
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .unwrap_or(SystemTime::UNIX_EPOCH);
                Some((modified, p))
            })
            .collect();
        if files.len() <= keep_latest {
            return;
        }
        files.sort_by_key(|b| std::cmp::Reverse(b.0));
        for (_, old_path) in files.into_iter().skip(keep_latest) {
            let _ = std::fs::remove_file(old_path);
        }
    }

    fn is_internal_temp_sub_name(name: &str) -> bool {
        let lower = name.trim().to_ascii_lowercase();
        lower.starts_with("decoded_")
            || lower.starts_with("synced_")
            || lower.starts_with("epilod_synced_")
            || lower.starts_with("embedded_")
            || lower.starts_with("autosync_")
            || lower.starts_with("shared_")
    }

    fn derive_external_sub_title(path: &Path, explicit_title: Option<&str>) -> Option<String> {
        if let Some(raw) = explicit_title {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && !is_internal_temp_sub_name(trimmed) {
                return Some(trimmed.chars().take(120).collect());
            }
        }
        let fname = path.file_name()?.to_str()?.trim();
        if fname.is_empty() || is_internal_temp_sub_name(fname) {
            None
        } else {
            Some(fname.chars().take(120).collect())
        }
    }

    pub(super) const MAX_SUBTITLE_FILE_BYTES: u64 = 32 * 1024 * 1024;
    pub(super) const SUBTITLE_TOO_LARGE_MSG: &str = "Subtitle file exceeds the 32 MiB size limit.";
    pub(super) const SHARED_SUBTITLE_TOO_LARGE_MSG: &str =
        "Subtitle file is too large to share (max 384 KB).";

    pub(super) fn read_bounded_from_reader<R: std::io::Read>(
        reader: R,
        max_bytes: u64,
        too_large_msg: &str,
    ) -> Result<Vec<u8>, String> {
        use std::io::Read;
        let take_limit = max_bytes.saturating_add(1);
        let mut buf = Vec::new();
        reader
            .take(take_limit)
            .read_to_end(&mut buf)
            .map_err(|e| format!("Failed reading subtitle file: {e}"))?;
        if (buf.len() as u64) > max_bytes {
            return Err(too_large_msg.to_string());
        }
        Ok(buf)
    }

    pub(super) fn read_bounded_subtitle_file(
        path: &std::path::Path,
        max_bytes: u64,
        too_large_msg: &str,
    ) -> Result<Vec<u8>, String> {
        let file =
            std::fs::File::open(path).map_err(|e| format!("Failed reading subtitle file: {e}"))?;
        read_bounded_from_reader(file, max_bytes, too_large_msg)
    }

    pub(super) fn prepare_external_subtitle_load(
        path: &str,
        opts: epilod_core::validation::LocalPathOptions,
        hint: SubtitleEncodingHint,
        display_title: Option<&str>,
        apply_fix_rtl: bool,
    ) -> Result<(String, Option<String>), String> {
        let valid =
            validate_existing_local_file_with_options(path, opts).map_err(|e| e.to_string())?;
        let title = derive_external_sub_title(&valid, display_title);
        let ext = valid.extension().and_then(|e| e.to_str()).unwrap_or("srt");
        // Bitmap/companion subtitle formats (VobSub .idx/.sub, PGS .sup) must not be
        // text-transcoded or moved away from their companion files.
        if ext.eq_ignore_ascii_case("idx") || ext.eq_ignore_ascii_case("sup") {
            return Ok((valid.to_string_lossy().into_owned(), title));
        }
        let bytes =
            read_bounded_subtitle_file(&valid, MAX_SUBTITLE_FILE_BYTES, SUBTITLE_TOO_LARGE_MSG)?;
        let utf8_str = std::str::from_utf8(&bytes).ok();
        if ext.eq_ignore_ascii_case("sub") && utf8_str.is_none() {
            return Ok((valid.to_string_lossy().into_owned(), title));
        }
        let is_srt_or_vtt = ext.eq_ignore_ascii_case("srt") || ext.eq_ignore_ascii_case("vtt");
        let needs_rtl_fix = apply_fix_rtl && is_srt_or_vtt && utf8_str.is_some_and(contains_arabic);
        let needs_transcode =
            hint != SubtitleEncodingHint::Auto || utf8_str.is_none() || needs_rtl_fix;
        if needs_transcode {
            let decoded =
                decode_subtitle_bytes_with_hint(&bytes, hint).map_err(|e| e.to_string())?;
            let final_text = if apply_fix_rtl && is_srt_or_vtt {
                fix_rtl_subtitles(&decoded, ext)
            } else {
                decoded
            };
            let sub_dir = std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .unwrap_or_else(std::env::temp_dir)
                .join("EpilodParty")
                .join("cache")
                .join("subs");
            std::fs::create_dir_all(&sub_dir)
                .map_err(|e| format!("Failed creating temp subtitle dir: {e}"))?;
            let seq = DECODED_SUB_SEQ.fetch_add(1, Ordering::Relaxed);
            let out = sub_dir.join(format!("decoded_{}_{seq}.{ext}", std::process::id()));
            std::fs::write(&out, final_text.as_bytes())
                .map_err(|e| format!("Failed writing decoded UTF-8 subtitle: {e}"))?;
            prune_decoded_subs_dir(&sub_dir, 10);
            Ok((out.to_string_lossy().into_owned(), title))
        } else {
            Ok((valid.to_string_lossy().into_owned(), title))
        }
    }

    pub(super) fn build_add_subtitle_cmds(
        sub_req: u64,
        vis_req: u64,
        load_path: &str,
        resolved_title: Option<&str>,
    ) -> [String; 2] {
        [
            sub_add_cmd_with_title(sub_req, load_path, resolved_title),
            epilod_core::mpv_ipc::set_property_cmd(
                vis_req,
                "sub-visibility",
                serde_json::json!(true),
            ),
        ]
    }

    #[tauri::command]
    async fn mpv_add_subtitle(
        state: State<'_, AppState>,
        path: String,
        encoding_hint: Option<SubtitleEncodingHint>,
        display_title: Option<String>,
        fix_rtl: Option<bool>,
    ) -> Result<(), String> {
        let opts = state.network_policy.options();
        let hint = encoding_hint.unwrap_or_default();
        let apply_fix_rtl = fix_rtl.unwrap_or(true);

        // Fix 25: Convert legacy non-UTF8 or explicit-hint subtitle files to clean UTF-8 temp file for libass.
        // Run all filesystem & decoding work off the async executor so UNC/large files never stall IPC.
        let (load_path, resolved_title) =
            tokio::task::spawn_blocking(move || -> Result<(String, Option<String>), String> {
                prepare_external_subtitle_load(
                    &path,
                    opts,
                    hint,
                    display_title.as_deref(),
                    apply_fix_rtl,
                )
            })
            .await
            .map_err(|e| format!("Subtitle processing task failed: {e}"))??;

        let req = state.mpv.next_request_id();
        let vis_req = state.mpv.next_request_id();
        for cmd in build_add_subtitle_cmds(req, vis_req, &load_path, resolved_title.as_deref()) {
            state.mpv.send_command(cmd)?;
        }
        Ok(())
    }

    #[tauri::command]
    async fn mpv_remove_subtitle(state: State<'_, AppState>, sid: u64) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state.mpv.send_command(sub_remove_cmd(req, sid))
    }

    #[tauri::command]
    #[allow(clippy::too_many_arguments)]
    async fn mpv_set_sub_style(
        state: State<'_, AppState>,
        font: String,
        bold: Option<bool>,
        font_size: u32,
        color: String,
        border_size: f64,
        pos: u32,
        visible: bool,
        override_ass: Option<bool>,
    ) -> Result<(), String> {
        let safe_color = sanitize_hex_color(&color).map_err(|e| e.to_string())?;
        let first_id = state.mpv.next_request_id_range(8);
        let cmds = set_sub_style_cmds_with_bold(
            first_id,
            font.trim(),
            font_size,
            &safe_color,
            border_size,
            pos,
            visible,
            override_ass.unwrap_or(false),
            bold.unwrap_or(false),
        );
        for c in cmds {
            state.mpv.send_command(c)?;
        }
        Ok(())
    }

    #[tauri::command]
    async fn mpv_set_sub_delay(state: State<'_, AppState>, delay_secs: f64) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state.mpv.send_command(set_sub_delay_cmd(req, delay_secs))
    }

    #[tauri::command]
    async fn mpv_set_audio_delay(
        state: State<'_, AppState>,
        delay_secs: f64,
    ) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state.mpv.send_command(set_audio_delay_cmd(req, delay_secs))
    }

    #[tauri::command]
    async fn mpv_set_audio_track(
        state: State<'_, AppState>,
        aid: Option<u64>,
    ) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state.mpv.send_command(set_aid_cmd(req, aid))
    }

    #[tauri::command]
    async fn mpv_set_secondary_sub_track(
        state: State<'_, AppState>,
        sid: Option<u64>,
        pos: Option<u32>,
    ) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state
            .mpv
            .send_command(set_secondary_sub_track_cmd(req, sid))?;
        if sid.is_some() {
            let pos_req = state.mpv.next_request_id();
            state
                .mpv
                .send_command(set_secondary_sub_pos_cmd(pos_req, pos.unwrap_or(10)))?;
        }
        Ok(())
    }

    #[tauri::command]
    async fn mpv_set_secondary_sub_delay(
        state: State<'_, AppState>,
        delay_secs: f64,
    ) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state
            .mpv
            .send_command(set_secondary_sub_delay_cmd(req, delay_secs))
    }

    #[tauri::command]
    async fn mpv_show_osd_text(
        state: State<'_, AppState>,
        text: String,
        duration_ms: Option<u32>,
    ) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state
            .mpv
            .send_command(show_osd_text_cmd(req, &text, duration_ms.unwrap_or(2400)))
    }

    #[tauri::command]
    async fn mpv_set_sub_track(state: State<'_, AppState>, sid: Option<u64>) -> Result<(), String> {
        let req = state.mpv.next_request_id();
        state.mpv.send_command(set_sid_cmd(req, sid))?;
        // Selecting a track must also make subtitles visible in mpv; otherwise a
        // previously hidden state (sub-visibility=no) keeps the chosen CC invisible.
        let vis_req = state.mpv.next_request_id();
        state
            .mpv
            .send_command(epilod_core::mpv_ipc::set_property_cmd(
                vis_req,
                "sub-visibility",
                serde_json::json!(sid.is_some()),
            ))
    }

    #[tauri::command]
    #[allow(clippy::too_many_arguments)]
    async fn subtitle_auto_sync(
        app: AppHandle,
        state: State<'_, AppState>,
        video_path: String,
        subtitle_path: Option<String>,
        audio_track_id: Option<u64>,
        embedded_sub_idx: Option<usize>,
        embedded_sub_ff_idx: Option<u64>,
        embedded_sub_codec: Option<String>,
        encoding_hint: Option<SubtitleEncodingHint>,
        low_power: Option<bool>,
    ) -> Result<AutoSyncResultDto, String> {
        let opts = state.network_policy.options();
        execute_auto_sync(
            &app,
            &state.autosync,
            &video_path,
            subtitle_path.as_deref(),
            audio_track_id,
            embedded_sub_idx,
            embedded_sub_ff_idx,
            embedded_sub_codec.as_deref(),
            encoding_hint.unwrap_or_default(),
            low_power.unwrap_or(false),
            opts,
        )
        .await
    }

    #[tauri::command]
    #[allow(clippy::too_many_arguments)]
    async fn subtitle_two_anchor_sync(
        app: AppHandle,
        state: State<'_, AppState>,
        subtitle_path: Option<String>,
        video_path: Option<String>,
        embedded_sub_idx: Option<usize>,
        embedded_sub_ff_idx: Option<u64>,
        embedded_sub_codec: Option<String>,
        src_a_secs: f64,
        dst_a_secs: f64,
        src_b_secs: f64,
        dst_b_secs: f64,
        encoding_hint: Option<SubtitleEncodingHint>,
    ) -> Result<AutoSyncResultDto, String> {
        let opts = state.network_policy.options();
        let hint = encoding_hint.unwrap_or_default();
        execute_two_anchor_sync(
            &app,
            subtitle_path.as_deref(),
            video_path.as_deref(),
            embedded_sub_idx,
            embedded_sub_ff_idx,
            embedded_sub_codec.as_deref(),
            src_a_secs,
            dst_a_secs,
            src_b_secs,
            dst_b_secs,
            hint,
            opts,
        )
        .await
    }

    #[tauri::command]
    async fn subtitle_cancel_auto_sync(state: State<'_, AppState>) -> Result<(), String> {
        state.autosync.cancel();
        Ok(())
    }

    #[tauri::command]
    async fn subtitle_search_online(
        state: State<'_, AppState>,
        req: crate::subtitles::SubtitleSearchRequest,
    ) -> Result<crate::subtitles::SubtitleSearchResultDto, String> {
        check_rate(&state, "sub_online_search", 16, Duration::from_secs(6))?;
        let opts = state.network_policy.options();
        crate::subtitles::search_online_subtitles_impl(req, opts).await
    }

    #[tauri::command]
    async fn subtitle_download_online(
        state: State<'_, AppState>,
        req: crate::subtitles::SubtitleDownloadRequest,
    ) -> Result<crate::subtitles::DownloadedSubtitleDto, String> {
        check_rate(&state, "sub_online_download", 16, Duration::from_secs(6))?;
        crate::subtitles::download_online_subtitle_impl(req).await
    }

    #[tauri::command]
    async fn subtitle_auto_fetch_online(
        state: State<'_, AppState>,
        req: crate::subtitles::AutoFetchSubtitleRequest,
    ) -> Result<crate::subtitles::AutoFetchSubtitleResultDto, String> {
        check_rate(&state, "sub_online_autofetch", 12, Duration::from_secs(6))?;
        let opts = state.network_policy.options();
        crate::subtitles::auto_fetch_online_subtitle_impl(req, opts).await
    }

    #[tauri::command]
    async fn detect_embedded_subtitle_languages(
        app: AppHandle,
        state: State<'_, AppState>,
        video_path: String,
        tracks: Vec<SubtitleLangProbeTrackDto>,
    ) -> Result<Vec<DetectedSubtitleLangDto>, String> {
        check_rate(&state, "sub_lang_probe", 20, Duration::from_secs(4))?;
        let opts = state.network_policy.options();
        detect_embedded_subtitle_languages_from_video(&app, &video_path, &tracks, opts).await
    }

    #[allow(clippy::too_many_arguments)]
    #[tauri::command]
    async fn detect_video_intro(
        app: AppHandle,
        state: State<'_, AppState>,
        video_path: String,
        duration_secs: f64,
        chapters: Vec<MpvChapter>,
        sibling_paths: Vec<String>,
        subtitle_path: Option<String>,
        embedded_sub_idx: Option<usize>,
        embedded_sub_codec: Option<String>,
        audio_stream_idx: Option<usize>,
        low_power: bool,
    ) -> Result<IntroDetectionOutcome, String> {
        check_rate(&state, "intro_detect", 16, Duration::from_secs(4))?;
        let opts = state.network_policy.options();
        let req = IntroDetectRequest {
            video_path,
            duration_secs,
            chapters,
            sibling_paths,
            subtitle_path,
            embedded_sub_idx,
            embedded_sub_codec,
            audio_stream_idx,
            low_power,
        };
        execute_detect_intro(&app, &state.intro_detect, req, opts).await
    }

    #[tauri::command]
    async fn intro_cancel_detect(state: State<'_, AppState>) -> Result<(), String> {
        state.intro_detect.cancel();
        Ok(())
    }

    #[tauri::command]
    async fn window_set_fullscreen(window: WebviewWindow, fullscreen: bool) -> Result<(), String> {
        window
            .set_fullscreen(fullscreen)
            .map_err(|e| format!("Fullscreen update failed: {e}"))?;
        let _ = window.emit(
            "window://fullscreen",
            serde_json::json!({ "fullscreen": fullscreen }),
        );
        Ok(())
    }

    #[tauri::command]
    async fn window_is_fullscreen(window: WebviewWindow) -> Result<bool, String> {
        window
            .is_fullscreen()
            .map_err(|e| format!("Could not read fullscreen state: {e}"))
    }

    #[tauri::command]
    async fn network_is_metered() -> bool {
        tokio::task::spawn_blocking(crate::power::is_connection_metered_blocking)
            .await
            .unwrap_or(false)
    }

    #[tauri::command]
    async fn window_drag_from_maximized(window: WebviewWindow) -> Result<(), String> {
        use std::sync::mpsc;
        use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
        use windows_sys::Win32::Graphics::Gdi::{
            GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetCursorPos, GetWindowPlacement, GetWindowRect, IsZoomed, SetWindowPlacement,
            SetWindowPos, ShowWindow, SWP_NOACTIVATE, SWP_NOZORDER, SW_SHOWNORMAL, WINDOWPLACEMENT,
        };

        let (tx, rx) = mpsc::sync_channel::<Result<(), String>>(1);
        let win_for_ui = window.clone();
        window
            .run_on_main_thread(move || {
                let res = (|| -> Result<(), String> {
                    let hwnd = win_for_ui
                        .hwnd()
                        .map_err(|e| format!("Could not resolve window HWND: {e}"))?
                        .0 as HWND;
                    unsafe {
                        if IsZoomed(hwnd) != 0 {
                            let mut cursor_pt: POINT = std::mem::zeroed();
                            let _ = GetCursorPos(&mut cursor_pt);

                            let mut max_rect: RECT = std::mem::zeroed();
                            let _ = GetWindowRect(hwnd, &mut max_rect);

                            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                            let mut mi: MONITORINFO = std::mem::zeroed();
                            mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                            let has_mi = GetMonitorInfoW(monitor, &mut mi) != 0;
                            let work_rect = if has_mi { mi.rcWork } else { max_rect };
                            let mon_rect = if has_mi { mi.rcMonitor } else { max_rect };

                            let mut wp: WINDOWPLACEMENT = std::mem::zeroed();
                            wp.length = std::mem::size_of::<WINDOWPLACEMENT>() as u32;
                            let _ = GetWindowPlacement(hwnd, &mut wp);

                            let scale = win_for_ui.scale_factor().unwrap_or(1.0);
                            let (min_w_phys, min_h_phys) = scale_logical_min_size(1024, 640, scale);
                            let normal_w = (wp.rcNormalPosition.right - wp.rcNormalPosition.left)
                                .max(min_w_phys);
                            let normal_h = (wp.rcNormalPosition.bottom - wp.rcNormalPosition.top)
                                .max(min_h_phys);
                            let target = compute_drag_restore_bounds(
                                cursor_pt.x,
                                cursor_pt.y,
                                (max_rect.left, max_rect.top, max_rect.right, max_rect.bottom),
                                (
                                    work_rect.left,
                                    work_rect.top,
                                    work_rect.right,
                                    work_rect.bottom,
                                ),
                                (normal_w, normal_h),
                                (min_w_phys, min_h_phys),
                            );

                            let ws_dx = work_rect.left - mon_rect.left;
                            let ws_dy = work_rect.top - mon_rect.top;
                            wp.showCmd = SW_SHOWNORMAL as u32;
                            wp.rcNormalPosition = RECT {
                                left: target.x - ws_dx,
                                top: target.y - ws_dy,
                                right: (target.x - ws_dx) + target.width,
                                bottom: (target.y - ws_dy) + target.height,
                            };
                            let _ = SetWindowPlacement(hwnd, &wp);
                            let _ = ShowWindow(hwnd, SW_SHOWNORMAL);
                            let _ = SetWindowPos(
                                hwnd,
                                std::ptr::null_mut(),
                                target.x,
                                target.y,
                                target.width,
                                target.height,
                                SWP_NOZORDER | SWP_NOACTIVATE,
                            );
                        }
                    }
                    win_for_ui
                        .start_dragging()
                        .map_err(|e| format!("Window drag start failed: {e}"))
                })();
                let _ = tx.send(res);
            })
            .map_err(|e| format!("Failed dispatching drag restore to main thread: {e}"))?;

        rx.recv_timeout(Duration::from_secs(2))
            .map_err(|e| format!("Timed out starting window drag: {e}"))?
    }

    #[tauri::command]
    async fn set_allow_network_shares(
        state: State<'_, AppState>,
        allow: bool,
    ) -> Result<(), String> {
        state.network_policy.set(allow);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    #[tauri::command]
    async fn sync_connect(
        app: AppHandle,
        state: State<'_, AppState>,
        endpoint: String,
        username: String,
        room_code: String,
        literal_room: Option<bool>,
        password: Option<String>,
        host_only: Option<bool>,
        claim_empty: Option<bool>,
    ) -> Result<u64, String> {
        let clean_user = sanitize_username(&username).map_err(|e| e.to_string())?;
        {
            let mut rg = state
                .rate_guard
                .lock()
                .map_err(|_| "Rate guard poisoned".to_string())?;
            if !check_sync_connect_allowed(&mut rg, &endpoint, &room_code, false, Instant::now()) {
                return Err("Too many room connection attempts. Please wait a moment.".to_string());
            }
        }
        state
            .sync
            .connect(
                app,
                Arc::clone(&state.mpv),
                endpoint,
                clean_user,
                room_code,
                literal_room.unwrap_or(false),
                password,
                host_only.unwrap_or(false),
                claim_empty.unwrap_or(false),
                state.network_policy.options(),
            )
            .await
    }

    #[tauri::command]
    async fn sync_reconnect(app: AppHandle, state: State<'_, AppState>) -> Result<u64, String> {
        state.sync.reconnect(app, Arc::clone(&state.mpv)).await
    }

    #[tauri::command]
    async fn sync_force_resync(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
        check_rate(&state, "sync_resync", 6, Duration::from_secs(5))?;
        state.sync.force_resync(app, Arc::clone(&state.mpv)).await
    }

    #[tauri::command]
    async fn sync_set_room_admin(
        state: State<'_, AppState>,
        username: String,
        grant: bool,
    ) -> Result<(), String> {
        check_rate(&state, "sync_admin", 12, Duration::from_secs(5))?;
        let trimmed = username.trim();
        if trimmed.is_empty() || trimmed.len() > 64 {
            return Err("Invalid participant username.".to_string());
        }
        state.sync.set_room_admin(trimmed.to_string(), grant).await
    }

    #[tauri::command]
    async fn sync_set_room_lock(state: State<'_, AppState>, locked: bool) -> Result<(), String> {
        check_rate(&state, "sync_admin", 12, Duration::from_secs(5))?;
        state.sync.set_room_lock(locked).await
    }

    #[tauri::command]
    async fn sync_kick_peer(state: State<'_, AppState>, username: String) -> Result<(), String> {
        check_rate(&state, "sync_admin", 10, Duration::from_secs(10))?;
        let trimmed = username.trim();
        if trimmed.is_empty() || trimmed.len() > 64 {
            return Err("Invalid participant username.".to_string());
        }
        state.sync.kick_peer(trimmed.to_string()).await
    }

    #[tauri::command]
    async fn sync_host_mute_peer(
        state: State<'_, AppState>,
        username: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_admin", 12, Duration::from_secs(5))?;
        let trimmed = username.trim();
        if trimmed.is_empty() || trimmed.len() > 64 {
            return Err("Invalid participant username.".to_string());
        }
        state.sync.host_mute_peer(trimmed.to_string()).await
    }

    #[tauri::command]
    async fn sync_push_sub_delay(
        state: State<'_, AppState>,
        delay_secs: f64,
        file_key: String,
        sub_file_name: String,
        from_magic_sync: bool,
    ) -> Result<(), String> {
        check_rate(&state, "sync_sub_delay", 6, Duration::from_secs(15))?;
        let clean_key: String = file_key.trim().chars().take(128).collect();
        let clean_sub: String = sub_file_name.trim().chars().take(160).collect();
        state
            .sync
            .push_sub_delay(delay_secs, clean_key, clean_sub, from_magic_sync)
            .await
    }

    #[tauri::command]
    async fn set_global_shortcuts_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
        use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

        let shortcuts = [
            (
                "Ctrl+Alt+Space",
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Space),
            ),
            (
                "Ctrl+Alt+Left",
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::ArrowLeft),
            ),
            (
                "Ctrl+Alt+Right",
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::ArrowRight),
            ),
        ];

        let mgr = app.global_shortcut();
        for (_, sc) in &shortcuts {
            let _ = mgr.unregister(*sc);
        }
        if !enabled {
            return Ok(());
        }

        let mut registered: Vec<Shortcut> = Vec::new();
        for (label, sc) in &shortcuts {
            if let Err(err) = mgr.register(*sc) {
                for prev in registered {
                    let _ = mgr.unregister(prev);
                }
                return Err(format!(
                    "Could not register global shortcut ({label}): {err}. Another app may already be using it."
                ));
            }
            registered.push(*sc);
        }
        Ok(())
    }

    #[tauri::command]
    async fn scan_media_paths(
        state: State<'_, AppState>,
        paths: Vec<String>,
    ) -> Result<epilod_core::playlist::MediaScanResultDto, String> {
        let opts = state.network_policy.options();
        tokio::task::spawn_blocking(move || epilod_core::playlist::scan_media_paths(&paths, opts))
            .await
            .map_err(|e| format!("Failed scanning media paths: {e}"))?
    }

    #[tauri::command]
    async fn sync_prewarm(endpoint: String, room_code: Option<String>) -> bool {
        let Ok(valid) = epilod_core::validation::validate_endpoint(&endpoint) else {
            return false;
        };
        if !epilod_core::validation::is_cloud_ws_endpoint(&valid) {
            return false;
        }
        crate::cloud_sync::prewarm_cloud(&valid, room_code.as_deref()).await
    }

    #[tauri::command]
    async fn sync_disconnect(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
        let voice = Arc::clone(&state.voice);
        let _ = tokio::task::spawn_blocking(move || voice.leave_voice()).await;
        state.sync.disconnect().await;
        let _ = app.emit(
            "sync://status",
            serde_json::json!({ "state": "disconnected" }),
        );
        let _ = app.emit("sync://participants", Vec::<serde_json::Value>::new());
        let _ = app.emit(
            "sync://room-control",
            serde_json::json!({
                "hostControlActive": false,
                "localIsHost": false,
                "localIsAdmin": false,
                "hostUsername": null,
                "adminUsernames": [],
            }),
        );
        Ok(())
    }

    #[tauri::command]
    async fn sync_set_file(
        state: State<'_, AppState>,
        name: String,
        path: Option<String>,
        size_bytes: Option<u64>,
        duration_secs: f64,
        hash_identity: Option<bool>,
    ) -> Result<(), String> {
        if name.trim().is_empty() && path.is_none() {
            state.sync.set_local_media_path(None);
            state.sync.set_local_file(None);
            return Ok(());
        }
        let opts = state.network_policy.options();
        let validated_path = match path {
            Some(ref p) => {
                let p_clone = p.clone();
                tokio::task::spawn_blocking(move || {
                    validate_existing_local_file_with_options(&p_clone, opts).ok()
                })
                .await
                .ok()
                .flatten()
            }
            None => None,
        };
        if let Some(ref vp) = validated_path {
            state.sync.set_local_media_path(Some(vp.clone()));
        }
        let resolved_size = match (size_bytes, validated_path) {
            (Some(s), _) => Some(s),
            (None, Some(p)) => {
                tokio::task::spawn_blocking(move || std::fs::metadata(p).ok().map(|m| m.len()))
                    .await
                    .ok()
                    .flatten()
            }
            (None, None) => None,
        };
        state.sync.set_local_file(Some(LocalFileMeta {
            name,
            size_bytes: resolved_size,
            duration_secs,
            hash_identity: hash_identity.unwrap_or(false),
            is_stream_viewer: false,
        }));
        Ok(())
    }

    #[tauri::command]
    async fn sync_set_ready(
        state: State<'_, AppState>,
        is_ready: bool,
        manual: Option<bool>,
    ) -> Result<(), String> {
        state.sync.set_local_ready(is_ready, manual.unwrap_or(true));
        Ok(())
    }

    #[tauri::command]
    async fn sync_user_play(state: State<'_, AppState>, position: f64) -> Result<(), String> {
        check_rate(&state, "sync_ctl", 30, Duration::from_secs(2))?;
        state.sync.send_command(SyncCommand::UserPlay(position));
        Ok(())
    }

    #[tauri::command]
    async fn sync_user_pause(state: State<'_, AppState>, position: f64) -> Result<(), String> {
        check_rate(&state, "sync_ctl", 30, Duration::from_secs(2))?;
        state.sync.send_command(SyncCommand::UserPause(position));
        Ok(())
    }

    #[tauri::command]
    async fn sync_user_seek(state: State<'_, AppState>, position: f64) -> Result<(), String> {
        check_rate(&state, "sync_ctl", 30, Duration::from_secs(2))?;
        state.sync.send_command(SyncCommand::UserSeek(position));
        Ok(())
    }

    #[tauri::command]
    async fn sync_set_scrubbing(state: State<'_, AppState>, scrubbing: bool) -> Result<(), String> {
        state.sync.set_scrubbing(scrubbing);
        Ok(())
    }

    #[tauri::command]
    async fn sync_set_timeline_transform(
        app: AppHandle,
        state: State<'_, AppState>,
        offset_secs: f64,
        scale: f64,
    ) -> Result<(), String> {
        let tx = epilod_core::syncplay::TimelineTransform { offset_secs, scale }.sanitized();
        state.sync.set_timeline_transform(&app, tx);
        Ok(())
    }

    #[tauri::command]
    async fn sync_nudge_timeline_offset(
        state: State<'_, AppState>,
        delta_secs: f64,
    ) -> Result<(), String> {
        check_rate(&state, "sync_ctl", 40, Duration::from_secs(2))?;
        state.sync.nudge_timeline_offset(delta_secs);
        Ok(())
    }

    #[tauri::command]
    async fn sync_set_align_mode(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
        state.sync.set_align_mode(enabled);
        Ok(())
    }

    #[tauri::command]
    async fn sync_align_scene_here(
        state: State<'_, AppState>,
        local_pos_secs: Option<f64>,
    ) -> Result<epilod_core::syncplay::TimelineTransform, String> {
        state.sync.align_scene_here(local_pos_secs).await
    }

    #[tauri::command]
    async fn sync_run_p2p_auto_align(
        state: State<'_, AppState>,
        force: Option<bool>,
    ) -> Result<(), String> {
        check_rate(&state, "p2p_align", 6, Duration::from_secs(10))?;
        state.sync.trigger_p2p_realign(force.unwrap_or(true));
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_rating_vote(
        state: State<'_, AppState>,
        key: String,
        score: f32,
        avatar_id: Option<String>,
        hearted: Option<bool>,
    ) -> Result<(), String> {
        check_rate(&state, "sync_rating_vote", 20, Duration::from_secs(5))?;
        let clean_score = epilod_core::p2p::normalize_rating_vote_score(score)
            .ok_or_else(|| "Rating score must be 0 or between 1 and 10.".to_string())?;
        let clean_key = epilod_core::p2p::sanitize_rating_key(&key)
            .ok_or_else(|| "Invalid rating key.".to_string())?;
        let clean_avatar = epilod_core::p2p::sanitize_avatar_id(avatar_id.as_deref().unwrap_or(""));
        state.sync.send_rating_vote(
            clean_key,
            clean_score,
            clean_avatar,
            hearted.unwrap_or(false),
        );
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_outro_hint(
        state: State<'_, AppState>,
        key: String,
        start_secs: f32,
        end_secs: Option<f32>,
    ) -> Result<(), String> {
        check_rate(&state, "sync_outro_hint", 12, Duration::from_secs(10))?;
        if !start_secs.is_finite() || !(0.0..=86_400.0).contains(&start_secs) {
            return Err("Invalid outro start time.".to_string());
        }
        let clean_end = end_secs
            .filter(|v| v.is_finite() && (0.0..=86_400.0).contains(v))
            .unwrap_or(0.0);
        let clean_key = epilod_core::p2p::sanitize_rating_key(&key)
            .ok_or_else(|| "Invalid rating key.".to_string())?;
        state.sync.send_outro_hint(clean_key, start_secs, clean_end);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_poll_create(
        state: State<'_, AppState>,
        id: String,
        question: String,
        options: Vec<String>,
        ttl_secs: Option<u16>,
        allow_add_options: Option<bool>,
    ) -> Result<(), String> {
        check_rate(&state, "sync_poll_create", 6, Duration::from_secs(15))?;
        let encoded =
            epilod_core::p2p::encode_epp_poll_create(&epilod_core::p2p::PollCreatePacket {
                id: id.clone(),
                question,
                options,
                ttl_secs: ttl_secs.unwrap_or(30),
                allow_add_options: allow_add_options.unwrap_or(false),
            })
            .ok_or_else(|| "Invalid poll parameters.".to_string())?;
        state
            .sync
            .send_chat(format!("poll-{id}"), encoded, String::new(), None);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_poll_vote(
        state: State<'_, AppState>,
        poll_id: String,
        option_idx: u8,
    ) -> Result<(), String> {
        check_rate(&state, "sync_poll_vote", 20, Duration::from_secs(5))?;
        let encoded = epilod_core::p2p::encode_epq_poll_vote(&epilod_core::p2p::PollVotePacket {
            poll_id: poll_id.clone(),
            option_idx,
        })
        .ok_or_else(|| "Invalid poll vote.".to_string())?;
        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        state
            .sync
            .send_chat(format!("pv-{poll_id}-{uniq}"), encoded, String::new(), None);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_poll_add_option(
        state: State<'_, AppState>,
        poll_id: String,
        text: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_poll_add_option", 8, Duration::from_secs(15))?;
        let encoded =
            epilod_core::p2p::encode_epo_poll_add_option(&epilod_core::p2p::PollAddOptionPacket {
                poll_id: poll_id.clone(),
                text,
            })
            .ok_or_else(|| "Invalid poll option.".to_string())?;
        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        state
            .sync
            .send_chat(format!("po-{poll_id}-{uniq}"), encoded, String::new(), None);
        Ok(())
    }

    #[tauri::command]
    async fn sync_set_party_speed(state: State<'_, AppState>, speed: f64) -> Result<(), String> {
        check_rate(&state, "sync_set_party_speed", 12, Duration::from_secs(5))?;
        if !speed.is_finite() {
            return Err("Invalid playback speed.".to_string());
        }
        state.sync.set_party_speed(speed.clamp(0.5, 2.0));
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_spot_ping(state: State<'_, AppState>, x: f32, y: f32) -> Result<(), String> {
        check_rate(&state, "sync_send_spot_ping", 8, Duration::from_secs(4))?;
        if !x.is_finite()
            || !y.is_finite()
            || !(0.0..=1.0).contains(&x)
            || !(0.0..=1.0).contains(&y)
        {
            return Err("Invalid spot ping coordinates.".to_string());
        }
        let x_mil = (x * 1000.0).round().clamp(0.0, 1000.0) as u16;
        let y_mil = (y * 1000.0).round().clamp(0.0, 1000.0) as u16;
        state.sync.send_spot_ping(x_mil, y_mil);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_party_brb(
        state: State<'_, AppState>,
        active: bool,
        duration_secs: u16,
        countdown_secs: Option<u8>,
    ) -> Result<(), String> {
        check_rate(&state, "sync_send_party_brb", 6, Duration::from_secs(10))?;
        let encoded = epilod_core::p2p::encode_epb_brb(&epilod_core::p2p::BrbPacket {
            active,
            duration_secs,
            countdown_secs: countdown_secs.unwrap_or(3),
        })
        .ok_or_else(|| "Invalid BRB packet.".to_string())?;
        let id = format!(
            "brb-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
        state.sync.send_chat(id, encoded, String::new(), None);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_timeline_highlight(
        state: State<'_, AppState>,
        position_secs: f64,
        label: String,
        id: Option<String>,
    ) -> Result<(), String> {
        check_rate(&state, "sync_send_highlight", 8, Duration::from_secs(10))?;
        if !position_secs.is_finite() || position_secs < 0.0 {
            return Err("Invalid highlight position.".to_string());
        }
        let hl_id = id.unwrap_or_else(|| {
            format!(
                "hl{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0)
            )
        });
        let encoded = epilod_core::p2p::encode_eph_highlight(&epilod_core::p2p::HighlightPacket {
            id: hl_id.clone(),
            position_secs,
            label,
        })
        .ok_or_else(|| "Invalid highlight payload.".to_string())?;
        let msg_id = format!("hl-{hl_id}");
        state.sync.send_chat(msg_id, encoded, String::new(), None);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_room_voice_note(
        state: State<'_, AppState>,
        id: String,
        avatar_id: String,
        duration_ms: u32,
        data_b64: String,
        waveform: Vec<u8>,
    ) -> Result<(), String> {
        check_rate(
            &state,
            "sync_send_room_voice_note",
            4,
            Duration::from_secs(15),
        )?;
        if duration_ms == 0 || duration_ms > 22_000 {
            return Err("Voice note duration must be 1–20s.".to_string());
        }
        if data_b64.is_empty() || data_b64.len() > 64 * 1024 {
            return Err("Voice note payload exceeds limit.".to_string());
        }
        state
            .sync
            .send_room_voice_note(id, avatar_id, duration_ms, data_b64, waveform);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_avatar_presence(
        state: State<'_, AppState>,
        avatar_id: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_avatar_presence", 12, Duration::from_secs(5))?;
        let clean_avatar = epilod_core::p2p::sanitize_avatar_id(&avatar_id);
        if clean_avatar.is_empty() {
            return Ok(());
        }
        state.sync.send_avatar_presence(clean_avatar);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_watcher_card(
        state: State<'_, AppState>,
        watcher_id: String,
        invite_cap: String,
        avatar_id: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_watcher_card", 12, Duration::from_secs(5))?;
        let wid = watcher_id.trim().to_ascii_lowercase();
        let cap = invite_cap.trim().to_ascii_lowercase();
        let valid_wid = wid.len() == 26
            && wid.starts_with("w_")
            && wid[2..].bytes().all(|b| b.is_ascii_hexdigit());
        let valid_cap = cap.len() == 32 && cap.bytes().all(|b| b.is_ascii_hexdigit());
        if !valid_wid || !valid_cap {
            return Err("Invalid watcher identity.".to_string());
        }
        let clean_av = epilod_core::p2p::sanitize_avatar_id(&avatar_id);
        state.sync.send_watcher_card(wid, cap, clean_av);
        Ok(())
    }

    #[tauri::command]
    async fn identity_get_or_create(
        legacy_watcher_id: Option<String>,
        legacy_secret: Option<String>,
        legacy_encrypted_secret: Option<String>,
        legacy_invite_cap: Option<String>,
        legacy_friend_tag: Option<String>,
    ) -> Result<crate::presence::PublicIdentityDto, String> {
        tokio::task::spawn_blocking(move || {
            crate::presence::load_or_create_dpapi_identity(
                legacy_watcher_id,
                legacy_secret,
                legacy_encrypted_secret,
                legacy_invite_cap,
                legacy_friend_tag,
            )
        })
        .await
        .map_err(|_| "Identity task failed.".to_string())?
    }

    #[tauri::command]
    async fn identity_rotate_friend_tag(
        new_tag: Option<String>,
    ) -> Result<crate::presence::PublicIdentityDto, String> {
        tokio::task::spawn_blocking(move || crate::presence::rotate_dpapi_friend_tag(new_tag))
            .await
            .map_err(|_| "Identity rotate task failed.".to_string())?
    }

    #[tauri::command]
    async fn backup_encrypt_envelope(
        envelope_json: String,
        passphrase: String,
        app_version: String,
        created_at: u64,
    ) -> Result<String, String> {
        tokio::task::spawn_blocking(move || {
            let _: serde_json::Value = serde_json::from_str(&envelope_json)
                .map_err(|_| "Invalid backup envelope JSON.".to_string())?;
            let combined =
                if let Ok(Some(vault)) = crate::presence::export_dpapi_identity_for_backup() {
                    let vault_json = serde_json::to_string(&vault)
                        .map_err(|_| "Failed to serialize vault identity.".to_string())?;
                    epilod_core::backup_crypto::insert_top_level_json_field_raw(
                        &envelope_json,
                        "vaultIdentity",
                        &vault_json,
                    )?
                } else {
                    envelope_json
                };
            epilod_core::backup_crypto::encrypt_backup_json(
                &combined,
                &passphrase,
                &app_version,
                created_at,
            )
        })
        .await
        .map_err(|_| "Backup encryption task failed.".to_string())?
    }

    #[tauri::command]
    fn win_toast_ready(app: tauri::AppHandle) {
        crate::win_toast::emit_latest_to_overlay(&app);
    }

    #[tauri::command]
    fn win_toast_click(app: tauri::AppHandle, invite_id: String) {
        crate::win_toast::handle_overlay_click(&app, &invite_id);
    }

    #[tauri::command]
    fn win_toast_dismiss(app: tauri::AppHandle) {
        crate::win_toast::hide_overlay(&app);
    }

    #[tauri::command]
    async fn backup_decrypt_envelope_readonly(
        encrypted_json: String,
        passphrase: String,
    ) -> Result<String, String> {
        tokio::task::spawn_blocking(move || {
            let plain =
                epilod_core::backup_crypto::decrypt_backup_json(&encrypted_json, &passphrase)?;
            epilod_core::backup_crypto::validate_decrypted_backup_envelope(&plain)?;
            epilod_core::backup_crypto::remove_top_level_json_field(&plain, "vaultIdentity")
        })
        .await
        .map_err(|_| "Backup validation task failed.".to_string())?
    }

    #[tauri::command]
    async fn backup_decrypt_envelope(
        encrypted_json: String,
        passphrase: String,
    ) -> Result<String, String> {
        tokio::task::spawn_blocking(move || {
            let plain = epilod_core::backup_crypto::decrypt_backup_json(&encrypted_json, &passphrase)?;
            let val = epilod_core::backup_crypto::validate_decrypted_backup_envelope(&plain)
                .map_err(|e| format!("{e} Existing identity preserved."))?;
            if let Some(vault_val) = val.get("vaultIdentity") {
                if let Ok(vault) =
                    serde_json::from_value::<crate::presence::VaultWatcherIdentity>(vault_val.clone())
                {
                    crate::presence::restore_dpapi_identity_from_backup(vault)?;
                } else {
                    return Err("Invalid identity payload in encrypted backup; existing identity preserved.".to_string());
                }
            }
            epilod_core::backup_crypto::remove_top_level_json_field(&plain, "vaultIdentity")
        })
        .await
        .map_err(|_| "Backup decryption task failed.".to_string())?
    }

    #[tauri::command]
    async fn discord_rpc_update(
        state: State<'_, AppState>,
        payload: Option<crate::discord_rpc::DiscordPresencePayload>,
    ) -> Result<crate::discord_rpc::DiscordRpcStatus, String> {
        let rpc = Arc::clone(&state.discord_rpc);
        tokio::task::spawn_blocking(move || rpc.update(payload))
            .await
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    async fn discord_rpc_clear(state: State<'_, AppState>) -> Result<(), String> {
        let rpc = Arc::clone(&state.discord_rpc);
        tokio::task::spawn_blocking(move || rpc.clear())
            .await
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    async fn discord_rpc_status(
        state: State<'_, AppState>,
    ) -> Result<crate::discord_rpc::DiscordRpcStatus, String> {
        Ok(state.discord_rpc.status())
    }

    #[tauri::command]
    async fn discord_rpc_set_app_id(
        state: State<'_, AppState>,
        app_id: String,
    ) -> Result<(), String> {
        let trimmed = app_id.trim();
        if trimmed.len() > 32
            || (!trimmed.is_empty() && !trimmed.chars().all(|c| c.is_ascii_digit()))
        {
            return Err("Invalid Discord Application ID.".to_string());
        }
        state.discord_rpc.set_app_id(trimmed.to_string());
        Ok(())
    }

    #[tauri::command]
    async fn set_minimize_to_tray(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
        state.minimize_to_tray.store(enabled, Ordering::Release);
        Ok(())
    }

    #[tauri::command]
    fn reveal_main_window(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
        if let Some(win) = app.get_webview_window("main") {
            let want_max = state.start_maximized.swap(false, Ordering::AcqRel);
            if want_max {
                let _ = win.maximize();
            }
            if !win.is_visible().unwrap_or(false) {
                let _ = win.show();
            }
            let _ = win.set_focus();
        }
        Ok(())
    }

    #[tauri::command]
    async fn tray_set_locale(
        state: State<'_, AppState>,
        labels: crate::tray::TrayLocaleLabels,
    ) -> Result<(), String> {
        state.tray.set_labels(&labels);
        Ok(())
    }

    #[tauri::command]
    async fn set_media_keys_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
        use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut};
        let keys = [
            Shortcut::new(None, Code::MediaPlayPause),
            Shortcut::new(None, Code::MediaTrackNext),
            Shortcut::new(None, Code::MediaTrackPrevious),
        ];
        if enabled {
            for sc in keys {
                if !app.global_shortcut().is_registered(sc) {
                    // Best-effort: never fail if another media app currently owns a key
                    let _ = app.global_shortcut().register(sc);
                }
            }
        } else {
            for sc in keys {
                if app.global_shortcut().is_registered(sc) {
                    let _ = app.global_shortcut().unregister(sc);
                }
            }
        }
        Ok(())
    }

    #[tauri::command]
    async fn oauth_start_loopback(
        state: State<'_, AppState>,
        provider: Option<String>,
    ) -> Result<crate::oauth::OAuthLoopbackStart, String> {
        state.oauth.start_loopback(provider.as_deref()).await
    }

    #[tauri::command]
    async fn oauth_await_loopback_callback(
        state: State<'_, AppState>,
        session_id: String,
    ) -> Result<crate::oauth::OAuthLoopbackCallback, String> {
        state.oauth.await_callback(&session_id).await
    }

    #[tauri::command]
    fn oauth_open_url(url: String) -> Result<(), String> {
        crate::oauth::open_allowed_oauth_url(&url)
    }

    #[tauri::command]
    fn open_windows_mic_privacy_settings() -> Result<(), String> {
        let wide_op: Vec<u16> = "open\0".encode_utf16().collect();
        let wide_uri: Vec<u16> = "ms-settings:privacy-microphone\0".encode_utf16().collect();
        let rc = unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                wide_op.as_ptr(),
                wide_uri.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        } as isize;
        if rc <= 32 {
            return Err("Could not open Windows Microphone Privacy Settings.".to_string());
        }
        Ok(())
    }

    #[tauri::command]
    async fn presence_sign_payload(
        payload: String,
    ) -> Result<crate::presence::SignedPayloadDto, String> {
        tokio::task::spawn_blocking(move || crate::presence::sign_domain_payload(&payload))
            .await
            .map_err(|e| format!("Failed signing payload: {e}"))?
    }

    #[tauri::command]
    async fn presence_export_encrypted_cloud_vault(
        passphrase: String,
        app_version: String,
    ) -> Result<crate::presence::CloudVaultExportDto, String> {
        tokio::task::spawn_blocking(move || {
            crate::presence::export_encrypted_cloud_vault(&passphrase, &app_version)
        })
        .await
        .map_err(|e| format!("Failed exporting encrypted cloud vault: {e}"))?
    }

    #[tauri::command]
    async fn presence_validate_encrypted_cloud_vault(
        encrypted_vault_json: String,
        passphrase: String,
    ) -> Result<crate::presence::PublicIdentityDto, String> {
        tokio::task::spawn_blocking(move || {
            crate::presence::validate_encrypted_cloud_vault(&encrypted_vault_json, &passphrase)
        })
        .await
        .map_err(|e| format!("Failed validating encrypted cloud vault: {e}"))?
    }

    #[tauri::command]
    async fn presence_restore_encrypted_cloud_vault(
        encrypted_vault_json: String,
        passphrase: String,
    ) -> Result<crate::presence::PublicIdentityDto, String> {
        tokio::task::spawn_blocking(move || {
            crate::presence::restore_encrypted_cloud_vault(&encrypted_vault_json, &passphrase)
        })
        .await
        .map_err(|e| format!("Failed restoring encrypted cloud vault: {e}"))?
    }

    #[tauri::command]
    async fn presence_rollback_vault_restore() -> Result<bool, String> {
        tokio::task::spawn_blocking(crate::presence::rollback_vault_restore)
            .await
            .map_err(|e| format!("Failed rolling back vault restore: {e}"))?
    }

    #[tauri::command]
    fn presence_commit_vault_restore() {
        crate::presence::commit_vault_restore();
    }

    #[tauri::command]
    #[allow(clippy::too_many_arguments)]
    async fn presence_configure(
        app: AppHandle,
        state: State<'_, AppState>,
        endpoint: String,
        watcher_id: String,
        secret: Option<String>,
        cap: String,
        friend_tag: Option<String>,
        username: Option<String>,
        avatar_id: Option<String>,
        in_room: bool,
        invisible: Option<bool>,
        media_label: Option<String>,
        availability: Option<String>,
        custom_status: Option<String>,
        muted: bool,
        dm_muted: Option<bool>,
    ) -> Result<(), String> {
        let clean_av = epilod_core::p2p::sanitize_avatar_id(avatar_id.as_deref().unwrap_or(""));
        let clean_availability = match availability.as_deref().map(str::trim) {
            Some("dnd") => "dnd".to_string(),
            Some("idle") => "idle".to_string(),
            _ => "online".to_string(),
        };
        let clean_custom_status: String = custom_status
            .unwrap_or_default()
            .trim()
            .chars()
            .take(48)
            .collect();
        state.presence.configure(
            &app,
            endpoint,
            watcher_id,
            secret.unwrap_or_default(),
            cap,
            friend_tag.unwrap_or_default(),
            username.unwrap_or_default(),
            clean_av,
            in_room,
            invisible.unwrap_or(false),
            media_label.unwrap_or_default(),
            clean_availability,
            clean_custom_status,
            muted,
            dm_muted.unwrap_or(false),
        );
        Ok(())
    }

    #[tauri::command]
    async fn presence_reconnect(state: State<'_, AppState>) -> Result<(), String> {
        state.presence.wake_reconnect();
        Ok(())
    }

    #[tauri::command]
    async fn presence_set_notification_prefs(
        state: State<'_, AppState>,
        enabled: bool,
        windows_desktop: bool,
        direct_messages: bool,
        friend_requests: bool,
        party_invites: bool,
        hide_message_preview: Option<bool>,
    ) -> Result<(), String> {
        state
            .presence
            .set_notification_prefs(crate::presence::PresenceNotificationPrefs {
                enabled,
                windows_desktop,
                direct_messages,
                friend_requests,
                party_invites,
                hide_message_preview: hide_message_preview.unwrap_or(false),
            });
        Ok(())
    }

    #[tauri::command]
    #[allow(clippy::too_many_arguments)]
    async fn presence_set_state(
        state: State<'_, AppState>,
        in_room: bool,
        invisible: Option<bool>,
        media_label: Option<String>,
        availability: Option<String>,
        custom_status: Option<String>,
        username: Option<String>,
        avatar_id: Option<String>,
        muted: bool,
        dm_muted: Option<bool>,
    ) -> Result<(), String> {
        let clean_av = avatar_id.map(|a| epilod_core::p2p::sanitize_avatar_id(&a));
        let clean_availability = availability.map(|raw| match raw.trim() {
            "dnd" => "dnd".to_string(),
            "idle" => "idle".to_string(),
            _ => "online".to_string(),
        });
        let clean_custom_status =
            custom_status.map(|raw| raw.trim().chars().take(48).collect::<String>());
        state.presence.set_state(
            in_room,
            invisible,
            media_label,
            clean_availability,
            clean_custom_status,
            username,
            clean_av,
            muted,
            dm_muted.unwrap_or(false),
        );
        Ok(())
    }

    #[tauri::command]
    async fn presence_peek(
        state: State<'_, AppState>,
        endpoint: String,
        peers: Vec<(String, String)>,
    ) -> Result<std::collections::HashMap<String, crate::presence::PresencePeekEntry>, String> {
        check_rate(&state, "presence_peek", 20, Duration::from_secs(10))?;
        Ok(crate::presence::peek_presence_peers(&endpoint, peers).await)
    }

    #[tauri::command]
    async fn presence_send_invite(
        state: State<'_, AppState>,
        args: crate::presence::SendPresenceInviteArgs,
    ) -> Result<crate::presence::PresenceInviteResult, String> {
        check_rate(&state, "presence_send_invite", 12, Duration::from_secs(60))?;
        state.presence.send_invite(args).await
    }

    #[tauri::command]
    async fn presence_rpc(
        state: State<'_, AppState>,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        check_rate(&state, "presence_rpc", 40, Duration::from_secs(10))?;
        state.presence.rpc(payload).await
    }

    #[tauri::command]
    async fn presence_send_ephemeral(
        state: State<'_, AppState>,
        payload: serde_json::Value,
    ) -> Result<(), String> {
        check_rate(&state, "presence_ephemeral", 60, Duration::from_secs(10))?;
        state.presence.send_ephemeral(payload)
    }

    #[tauri::command]
    async fn sync_send_room_name(
        state: State<'_, AppState>,
        room_name: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_room_name", 12, Duration::from_secs(5))?;
        state.sync.send_room_name(room_name);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_reaction(
        state: State<'_, AppState>,
        emoji: String,
        avatar_id: Option<String>,
        count: Option<u8>,
    ) -> Result<(), String> {
        check_rate(&state, "sync_reaction", 80, Duration::from_secs(2))?;
        let clean_emoji = epilod_core::p2p::sanitize_reaction_emoji(&emoji)
            .ok_or_else(|| "Unsupported reaction emoji.".to_string())?;
        let clean_avatar = epilod_core::p2p::sanitize_avatar_id(avatar_id.as_deref().unwrap_or(""));
        let safe_count = count
            .unwrap_or(1)
            .clamp(1, epilod_core::p2p::MAX_REACTION_BURST_COUNT);
        state
            .sync
            .send_reaction(clean_emoji, clean_avatar, safe_count);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_chat(
        state: State<'_, AppState>,
        id: String,
        text: String,
        avatar_id: Option<String>,
        reply_to_id: Option<String>,
    ) -> Result<(), String> {
        check_rate(&state, "sync_chat", 20, Duration::from_secs(5))?;
        let clean_id = epilod_core::p2p::sanitize_chat_id(&id);
        if clean_id.is_empty() {
            return Err("Invalid chat message id.".to_string());
        }
        let clean_text = epilod_core::p2p::sanitize_chat_text(&text)
            .ok_or_else(|| "Chat message cannot be empty.".to_string())?;
        let clean_avatar = epilod_core::p2p::sanitize_avatar_id(avatar_id.as_deref().unwrap_or(""));
        let clean_reply = reply_to_id
            .as_deref()
            .map(epilod_core::p2p::sanitize_chat_id)
            .filter(|s| !s.is_empty());
        state
            .sync
            .send_chat(clean_id, clean_text, clean_avatar, clean_reply);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_chat_typing(
        state: State<'_, AppState>,
        is_typing: bool,
    ) -> Result<(), String> {
        check_rate(&state, "sync_chat_typing", 16, Duration::from_secs(5))?;
        state.sync.send_typing(is_typing);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_chat_edit(
        state: State<'_, AppState>,
        target_msg_id: String,
        text: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_chat_edit", 16, Duration::from_secs(5))?;
        let clean_id = epilod_core::p2p::sanitize_chat_id(&target_msg_id);
        if clean_id.is_empty() {
            return Err("Invalid chat message id.".to_string());
        }
        let clean_text = epilod_core::p2p::sanitize_chat_text(&text)
            .ok_or_else(|| "Edited message cannot be empty.".to_string())?;
        state.sync.send_chat_edit(clean_id, clean_text);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_chat_delete(
        state: State<'_, AppState>,
        target_msg_id: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_chat_delete", 16, Duration::from_secs(5))?;
        let clean_id = epilod_core::p2p::sanitize_chat_id(&target_msg_id);
        if clean_id.is_empty() {
            return Err("Invalid chat message id.".to_string());
        }
        state.sync.send_chat_delete(clean_id);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_chat_react(
        state: State<'_, AppState>,
        target_msg_id: String,
        emoji: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_chat_react", 30, Duration::from_secs(5))?;
        let clean_id = epilod_core::p2p::sanitize_chat_id(&target_msg_id);
        if clean_id.is_empty() {
            return Err("Invalid chat message id.".to_string());
        }
        let clean_emoji = epilod_core::p2p::sanitize_reaction_emoji(&emoji)
            .ok_or_else(|| "Unsupported reaction emoji.".to_string())?;
        state.sync.send_chat_react(clean_id, clean_emoji);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_chat_seen(
        state: State<'_, AppState>,
        last_msg_id: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_chat_seen", 20, Duration::from_secs(5))?;
        let clean_id = epilod_core::p2p::sanitize_chat_id(&last_msg_id);
        if clean_id.is_empty() {
            return Err("Invalid chat message id.".to_string());
        }
        state.sync.send_chat_seen(clean_id);
        Ok(())
    }

    #[tauri::command]
    async fn sync_send_intro_skip_vote(
        state: State<'_, AppState>,
        seg_key: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_intro_skip_vote", 12, Duration::from_secs(5))?;
        let clean_key: String = seg_key
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(128)
            .collect();
        if clean_key.is_empty() {
            return Err("Invalid intro segment key.".to_string());
        }
        state.sync.send_intro_skip_vote(clean_key);
        Ok(())
    }

    #[tauri::command]
    async fn sync_set_chat_image_mode(
        state: State<'_, AppState>,
        mode: String,
    ) -> Result<(), String> {
        let code = match mode.trim().to_ascii_lowercase().as_str() {
            "auto" => 0u8,
            "tap" => 1u8,
            "off" => 2u8,
            _ => return Err("Invalid chat image mode.".to_string()),
        };
        state.sync.set_chat_image_mode(code);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    #[tauri::command]
    async fn sync_send_chat_image(
        state: State<'_, AppState>,
        id: String,
        avatar_id: Option<String>,
        caption: Option<String>,
        spoiler: bool,
        width: u16,
        height: u16,
        data_b64: String,
        reply_to_id: Option<String>,
    ) -> Result<(), String> {
        check_rate(&state, "sync_chat_image", 4, Duration::from_secs(10))?;
        let clean_id = epilod_core::p2p::sanitize_chat_id(&id);
        if clean_id.is_empty() {
            return Err("Invalid chat image id.".to_string());
        }
        if width == 0 || height == 0 || width > 2048 || height > 2048 {
            return Err("Invalid chat image dimensions.".to_string());
        }
        let max_b64 = epilod_core::p2p::MAX_CHAT_IMAGE_BYTES * 4 / 3 + 16;
        if data_b64.is_empty() || data_b64.len() > max_b64 {
            return Err("Compressed image exceeds 200 KB limit.".to_string());
        }
        let clean_avatar = avatar_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(32).collect::<String>())
            .unwrap_or_default();
        let clean_caption = caption
            .as_deref()
            .and_then(epilod_core::p2p::sanitize_chat_text)
            .map(|s| {
                s.chars()
                    .take(epilod_core::p2p::MAX_CHAT_IMAGE_CAPTION_CHARS)
                    .collect::<String>()
            });
        let clean_reply = reply_to_id
            .as_deref()
            .map(epilod_core::p2p::sanitize_chat_id)
            .filter(|s| !s.is_empty());
        if !state.sync.send_chat_image(
            clean_id,
            clean_avatar,
            clean_caption,
            spoiler,
            width,
            height,
            data_b64,
            clean_reply,
        ) {
            return Err("Not connected to a Watch Party room.".to_string());
        }
        Ok(())
    }

    #[tauri::command]
    async fn sync_request_chat_image(
        state: State<'_, AppState>,
        id: String,
        sender: String,
    ) -> Result<(), String> {
        check_rate(&state, "sync_chat_img_req", 12, Duration::from_secs(5))?;
        let clean_id = epilod_core::p2p::sanitize_chat_id(&id);
        if clean_id.is_empty() {
            return Err("Invalid chat image id.".to_string());
        }
        state.sync.request_chat_image(clean_id, sender);
        Ok(())
    }

    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ShareSubtitleResultDto {
        id: String,
        file_name: String,
        size_bytes: usize,
    }

    #[tauri::command]
    async fn sync_share_subtitle(
        state: State<'_, AppState>,
        path: String,
        encoding_hint: Option<SubtitleEncodingHint>,
        display_name: Option<String>,
        lang: Option<String>,
    ) -> Result<ShareSubtitleResultDto, String> {
        check_rate(&state, "sync_share_subtitle", 6, Duration::from_secs(10))?;
        let opts = state.network_policy.options();
        let hint = encoding_hint.unwrap_or_default();

        let (clean_name, safe_ext, decoded) =
            tokio::task::spawn_blocking(move || -> Result<(String, String, String), String> {
                let valid = validate_existing_local_file_with_options(&path, opts)
                    .map_err(|e| e.to_string())?;
                let raw_ext = valid.extension().and_then(|e| e.to_str()).unwrap_or("");
                let safe_ext = sanitize_shared_subtitle_ext(raw_ext).ok_or_else(|| {
                    "Only text subtitles (.srt, .vtt, .ass, .ssa) can be shared.".to_string()
                })?;
                let bytes = read_bounded_subtitle_file(
                    &valid,
                    (MAX_SHARED_SUBTITLE_BYTES as u64) * 2,
                    SHARED_SUBTITLE_TOO_LARGE_MSG,
                )?;
                let decoded =
                    decode_subtitle_bytes_with_hint(&bytes, hint).map_err(|e| e.to_string())?;
                if decoded.trim().is_empty() {
                    return Err("Subtitle file is empty.".to_string());
                }
                if decoded.len() > MAX_SHARED_SUBTITLE_BYTES {
                    return Err(SHARED_SUBTITLE_TOO_LARGE_MSG.to_string());
                }
                let fallback_name = valid
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("shared");
                let raw_name = display_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && !is_internal_temp_sub_name(s))
                    .unwrap_or(fallback_name);
                let clean_name = sanitize_shared_subtitle_name(raw_name, safe_ext);
                Ok((clean_name, safe_ext.to_string(), decoded))
            })
            .await
            .map_err(|e| format!("Subtitle share preparation failed: {e}"))??;

        let ts_secs = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let seq = SHARED_SUB_SEQ.fetch_add(1, Ordering::Relaxed);
        let id = sanitize_chat_id(&format!("sub_{ts_secs:x}_{seq:x}"));
        let clean_lang = lang
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(16).collect::<String>());
        let size_bytes = decoded.len();

        if !state.sync.send_subtitle_share(
            id.clone(),
            clean_name.clone(),
            safe_ext,
            clean_lang,
            decoded,
        ) {
            return Err("Connect to a Watch Party room before sharing subtitles.".to_string());
        }

        Ok(ShareSubtitleResultDto {
            id,
            file_name: clean_name,
            size_bytes,
        })
    }

    #[tauri::command]
    async fn apply_shared_subtitle(
        state: State<'_, AppState>,
        id: String,
        file_name: String,
        ext: String,
        content: String,
        fix_rtl: Option<bool>,
    ) -> Result<String, String> {
        check_rate(&state, "apply_shared_subtitle", 10, Duration::from_secs(5))?;
        if content.trim().is_empty() {
            return Err("Shared subtitle content is empty.".to_string());
        }
        if content.len() > MAX_SHARED_SUBTITLE_BYTES {
            return Err("Shared subtitle exceeds maximum allowed size.".to_string());
        }
        let safe_ext = sanitize_shared_subtitle_ext(&ext)
            .ok_or_else(|| "Unsupported shared subtitle format.".to_string())?;
        let raw_id = sanitize_chat_id(&id);
        let clean_id = if raw_id.is_empty() {
            let seq = SHARED_SUB_SEQ.fetch_add(1, Ordering::Relaxed);
            format!("room_{seq}")
        } else {
            raw_id
        };
        let clean_name = sanitize_shared_subtitle_name(&file_name, safe_ext);
        let apply_fix_rtl = fix_rtl.unwrap_or(true);

        let saved_path = tokio::task::spawn_blocking(move || -> Result<String, String> {
            let is_srt_or_vtt = safe_ext == "srt" || safe_ext == "vtt";
            let final_text = if apply_fix_rtl && is_srt_or_vtt && contains_arabic(&content) {
                fix_rtl_subtitles(&content, safe_ext)
            } else {
                content
            };
            let dir = crate::subtitles::shared_subtitle_cache_dir();
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("Failed creating shared subtitle cache: {e}"))?;
            let dest = dir.join(format!("shared_{clean_id}.{safe_ext}"));
            std::fs::write(&dest, final_text.as_bytes())
                .map_err(|e| format!("Failed saving shared subtitle: {e}"))?;
            crate::subtitles::prune_shared_subtitle_cache(25, 14);
            Ok(dest.to_string_lossy().into_owned())
        })
        .await
        .map_err(|e| format!("Shared subtitle task failed: {e}"))??;

        let req = state.mpv.next_request_id();
        state
            .mpv
            .send_command(sub_add_cmd_with_title(req, &saved_path, Some(&clean_name)))?;
        Ok(saved_path)
    }

    #[tauri::command]
    async fn log_frontend_event(
        state: State<'_, AppState>,
        level: String,
        target: String,
        code: Option<String>,
        message: String,
    ) -> Result<(), String> {
        let lvl = match level.to_ascii_lowercase().as_str() {
            "error" => LogLevel::Error,
            "warn" => LogLevel::Warn,
            "debug" => LogLevel::Debug,
            _ => LogLevel::Info,
        };
        log_backend(&state, lvl, &target, code.as_deref(), &message);
        if matches!(lvl, LogLevel::Error) {
            let subsystem = if target.contains("voice") {
                "voice_audio"
            } else {
                "app_runtime"
            };
            crate::error_report::report_error(crate::error_report::ErrorReportInput {
                severity: "error",
                subsystem,
                operation: target,
                error_code: code.unwrap_or_else(|| "ERR_FRONTEND".to_string()),
                message,
                ..Default::default()
            });
        }
        Ok(())
    }

    #[tauri::command]
    async fn get_logs_snapshot(
        state: State<'_, AppState>,
        limit: Option<usize>,
    ) -> Result<LogsSnapshot, String> {
        let guard = state
            .logger
            .lock()
            .map_err(|_| "Logger lock poisoned".to_string())?;
        Ok(guard.snapshot(limit.unwrap_or(150)))
    }

    #[tauri::command]
    async fn capture_app_window_screenshot(
        window: tauri::WebviewWindow,
    ) -> Result<crate::screenshot::CapturedWindowScreenshot, String> {
        let hwnd = window
            .hwnd()
            .map_err(|e| format!("Failed to get window handle: {e}"))?
            .0 as isize;
        tauri::async_runtime::spawn_blocking(move || {
            crate::screenshot::capture_hwnd_png_data_url(hwnd)
        })
        .await
        .map_err(|e| format!("Screenshot task failed: {e}"))?
    }

    #[tauri::command]
    async fn get_recent_breadcrumbs() -> Vec<crate::error_report::ErrorBreadcrumb> {
        crate::error_report::ErrorReporter::global().recent_breadcrumbs()
    }

    #[tauri::command]
    async fn update_get_status(
        state: State<'_, AppState>,
    ) -> Result<crate::updater::AppUpdateStatusDto, String> {
        let updater = Arc::clone(&state.updater);
        tokio::task::spawn_blocking(move || crate::updater::get_app_update_status(&updater))
            .await
            .map_err(|e| format!("Failed checking cached update status: {e}"))
    }

    #[tauri::command]
    async fn update_check(
        state: State<'_, AppState>,
    ) -> Result<crate::updater::AppUpdateStatusDto, String> {
        let res = crate::updater::check_for_updates(&state.updater).await;
        if let Err(ref e) = res {
            log_backend(
                &state,
                LogLevel::Warn,
                "updater.check",
                Some("WARN_UPDATE_CHECK"),
                e,
            );
        }
        res
    }

    #[tauri::command]
    async fn update_download(
        app: AppHandle,
        state: State<'_, AppState>,
        manifest: Option<epilod_core::updater::ReleaseManifest>,
    ) -> Result<crate::updater::AppUpdateStatusDto, String> {
        crate::updater::download_update(app, &state.updater, manifest).await
    }

    #[tauri::command]
    async fn update_cancel_download(state: State<'_, AppState>) -> Result<(), String> {
        state.updater.cancel_download.store(true, Ordering::SeqCst);
        state.updater.cancel_notify.notify_waiters();
        Ok(())
    }

    #[tauri::command]
    async fn update_apply_and_restart(
        app: AppHandle,
        state: State<'_, AppState>,
    ) -> Result<(), String> {
        let apply_guard = state.updater.try_begin_apply()?;
        let cache_dir = crate::updater::update_cache_dir();
        let cache_clone = cache_dir.clone();
        let (setup_exe, install_dir, manifest, needs_elevation) =
            tokio::task::spawn_blocking(move || {
                crate::updater::prepare_verified_updater_launch(&cache_clone)
            })
            .await
            .map_err(|e| format!("Updater pre-launch verification failed: {e}"))??;

        log_backend(
            &state,
            LogLevel::Info,
            "updater.apply",
            None,
            &format!(
                "Launching verified updater v{} for {} (elevated={})",
                manifest.version,
                install_dir.display(),
                needs_elevation
            ),
        );

        if needs_elevation {
            let setup_clone = setup_exe.clone();
            let dir_clone = install_dir.clone();
            let cache_clone = cache_dir.clone();
            tokio::task::spawn_blocking(move || {
                crate::updater::spawn_elevated_updater(&setup_clone, &dir_clone, &cache_clone)
            })
            .await
            .map_err(|e| format!("Updater elevation task failed: {e}"))??;
        } else {
            let mut child = crate::updater::spawn_downloaded_updater(
                &setup_exe,
                &install_dir,
                &cache_dir,
                false,
            )?;
            tokio::time::sleep(Duration::from_millis(400)).await;
            if let Ok(Some(exit_status)) = child.try_wait() {
                if !exit_status.success() {
                    let mut silent_child = crate::updater::spawn_downloaded_updater(
                        &setup_exe,
                        &install_dir,
                        &cache_dir,
                        true,
                    )?;
                    tokio::time::sleep(Duration::from_millis(400)).await;
                    if let Ok(Some(silent_status)) = silent_child.try_wait() {
                        if !silent_status.success() {
                            return Err(format!(
                                "Updater exited prematurely (code {:?}); please run the downloaded installer from {}.",
                                silent_status.code(),
                                cache_dir.display()
                            ));
                        }
                    }
                }
            }
        }

        state.autosync.cancel();
        state.intro_detect.cancel();
        state.voice.shutdown();
        state.mpv.stop_and_clear().await;
        state.sync.disconnect().await;

        apply_guard.disarm();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(150)).await;
            app.exit(0);
        });
        Ok(())
    }

    #[tauri::command]
    async fn voice_list_devices(
        selected_input: Option<String>,
        selected_output: Option<String>,
    ) -> Result<VoiceDeviceListDto, String> {
        let sel_in = selected_input.unwrap_or_else(|| "default".to_string());
        let sel_out = selected_output.unwrap_or_else(|| "default".to_string());
        tokio::task::spawn_blocking(move || list_voice_devices(&sel_in, &sel_out))
            .await
            .map_err(|e| format!("Failed listing audio devices: {e}"))
    }

    #[tauri::command]
    async fn voice_set_config(
        app: AppHandle,
        state: State<'_, AppState>,
        config: VoiceConfigDto,
    ) -> Result<(), String> {
        let voice = Arc::clone(&state.voice);
        let _ = tokio::task::spawn_blocking(move || voice.set_config(app, config)).await;
        Ok(())
    }

    #[tauri::command]
    async fn voice_set_movie_playing(
        state: State<'_, AppState>,
        playing: bool,
    ) -> Result<(), String> {
        state.voice.set_movie_playing(playing);
        Ok(())
    }

    #[tauri::command]
    async fn voice_join(
        app: AppHandle,
        state: State<'_, AppState>,
        start_muted: Option<bool>,
    ) -> Result<(), String> {
        let res = state.voice.join_voice(app, start_muted);
        if res.is_ok() {
            state.stream_host.set_voice_active(true);
        }
        res
    }

    #[tauri::command]
    async fn voice_leave(state: State<'_, AppState>) -> Result<(), String> {
        state.stream_host.set_voice_active(false);
        let voice = Arc::clone(&state.voice);
        let _ = tokio::task::spawn_blocking(move || voice.leave_voice()).await;
        Ok(())
    }

    #[tauri::command]
    async fn voice_set_mute(state: State<'_, AppState>, muted: bool) -> Result<(), String> {
        state.voice.set_mute(muted);
        Ok(())
    }

    #[tauri::command]
    async fn voice_set_deafen(state: State<'_, AppState>, deafened: bool) -> Result<(), String> {
        state.voice.set_deafen(deafened);
        Ok(())
    }

    #[tauri::command]
    async fn voice_set_peer_volume(
        state: State<'_, AppState>,
        username: String,
        volume: f32,
        muted: bool,
    ) -> Result<(), String> {
        state.voice.set_peer_volume(&username, volume, muted);
        Ok(())
    }

    #[tauri::command]
    async fn voice_start_mic_monitor(
        app: AppHandle,
        state: State<'_, AppState>,
        loopback: bool,
    ) -> Result<(), String> {
        state.voice.start_mic_monitor(app, loopback);
        Ok(())
    }

    #[tauri::command]
    async fn voice_stop_mic_monitor(state: State<'_, AppState>) -> Result<(), String> {
        let voice = Arc::clone(&state.voice);
        let _ = tokio::task::spawn_blocking(move || voice.stop_mic_monitor()).await;
        Ok(())
    }

    #[tauri::command]
    async fn voice_get_diagnostics(
        state: State<'_, AppState>,
    ) -> Result<VoiceDiagnosticsDto, String> {
        Ok(state.voice.diagnostics())
    }

    #[tauri::command]
    async fn get_session_network_usage(
        state: State<'_, AppState>,
    ) -> Result<crate::p2p::NetworkUsageSnapshotDto, String> {
        Ok(state.voice.network_usage_snapshot())
    }

    #[tauri::command]
    async fn reset_session_network_usage(state: State<'_, AppState>) -> Result<(), String> {
        state.voice.reset_network_usage();
        Ok(())
    }

    #[tauri::command]
    async fn voice_start_calibration(
        app: AppHandle,
        state: State<'_, AppState>,
    ) -> Result<(), String> {
        state.voice.start_calibration(app);
        Ok(())
    }

    #[tauri::command]
    async fn voice_get_report(
        app: AppHandle,
        state: State<'_, AppState>,
    ) -> Result<String, String> {
        let entries = state
            .logger
            .lock()
            .map(|g| g.snapshot(400).entries)
            .unwrap_or_default();
        let ver = app.package_info().version.to_string();
        Ok(state.voice.build_voice_report(&ver, &entries))
    }

    #[tauri::command]
    async fn voice_start_diagnostic_capture(
        app: AppHandle,
        state: State<'_, AppState>,
        max_seconds: u32,
    ) -> Result<(), String> {
        state.voice.start_diagnostic_capture(app, max_seconds)
    }

    #[tauri::command]
    async fn voice_stop_diagnostic_capture(
        state: State<'_, AppState>,
    ) -> Result<crate::voice::DiagnosticCaptureResultDto, String> {
        let voice = Arc::clone(&state.voice);
        tokio::task::spawn_blocking(move || voice.stop_diagnostic_capture())
            .await
            .map_err(|e| format!("Voice diagnostic capture stop failed: {e}"))?
    }

    #[tauri::command]
    async fn consume_pending_deep_link(
        state: State<'_, AppState>,
    ) -> Result<Option<DeepLinkInvite>, String> {
        let mut guard = state
            .pending_deep_link
            .lock()
            .map_err(|_| "Deep link lock poisoned".to_string())?;
        Ok(guard.take())
    }

    #[tauri::command]
    async fn probe_pinned_rooms(
        state: State<'_, AppState>,
        rooms: Vec<ProbeRoomRequest>,
    ) -> Result<Vec<RoomOccupancyDto>, String> {
        check_rate(&state, "probe_pinned_rooms", 12, Duration::from_secs(20))?;
        Ok(probe_pinned_rooms_impl(rooms).await)
    }

    #[tauri::command]
    fn get_room_watch_targets(
        state: State<'_, AppState>,
        rooms: Vec<ProbeRoomRequest>,
    ) -> Result<Vec<RoomWatchTargetDto>, String> {
        check_rate(
            &state,
            "get_room_watch_targets",
            20,
            Duration::from_secs(20),
        )?;
        Ok(build_room_watch_targets_impl(rooms))
    }

    #[tauri::command]
    async fn find_local_media_matches(
        app: AppHandle,
        state: State<'_, AppState>,
        request: FindLocalMatchesRequest,
    ) -> Result<Vec<LocalMatchCandidate>, String> {
        check_rate(
            &state,
            "find_local_media_matches",
            12,
            Duration::from_secs(10),
        )?;
        let opts = state.network_policy.options();
        Ok(state.media_library.find_matches(&app, request, opts).await)
    }

    #[tauri::command]
    async fn check_local_files_exist(
        state: State<'_, AppState>,
        paths: Vec<String>,
    ) -> Result<Vec<bool>, String> {
        let opts = state.network_policy.options();
        tokio::task::spawn_blocking(move || check_local_files_exist_impl(&paths, opts))
            .await
            .map_err(|e| format!("Failed checking file existence: {e}"))
    }

    #[tauri::command]
    async fn dpapi_protect_secret(plaintext: String) -> Result<String, String> {
        tokio::task::spawn_blocking(move || dpapi_protect_impl(&plaintext))
            .await
            .map_err(|e| format!("Failed protecting secret: {e}"))?
    }

    #[tauri::command]
    async fn dpapi_unprotect_secret(encoded: String) -> Result<String, String> {
        tokio::task::spawn_blocking(move || dpapi_unprotect_impl(&encoded))
            .await
            .map_err(|e| format!("Failed restoring secret: {e}"))?
    }

    #[tauri::command]
    async fn generate_seekbar_thumbnails(
        app: AppHandle,
        state: State<'_, AppState>,
        path: String,
        duration_secs: f64,
    ) -> Result<Option<crate::thumbnails::ThumbnailSpriteDto>, String> {
        check_rate(
            &state,
            "generate_seekbar_thumbnails",
            12,
            Duration::from_secs(10),
        )?;
        let opts = state.network_policy.options();
        state
            .thumbnails
            .generate(&app, &path, duration_secs, opts)
            .await
    }

    #[tauri::command]
    async fn cancel_seekbar_thumbnails(state: State<'_, AppState>) -> Result<(), String> {
        state.thumbnails.cancel();
        Ok(())
    }

    #[tauri::command]
    async fn clear_thumbnail_cache() -> Result<u64, String> {
        let Some(dir) = crate::thumbnails::thumbnail_cache_dir() else {
            return Ok(0);
        };
        tokio::task::spawn_blocking(move || crate::thumbnails::clear_all_thumbnail_cache(&dir))
            .await
            .map_err(|e| format!("Failed clearing thumbnail cache: {e}"))
    }

    #[tauri::command]
    async fn capture_resume_thumbnail(
        app: AppHandle,
        state: State<'_, AppState>,
        path: String,
        position_secs: f64,
        key: String,
    ) -> Result<Option<String>, String> {
        let opts = state.network_policy.options();
        state
            .thumbnails
            .capture_resume_frame(&app, &path, position_secs, &key, opts)
            .await
    }

    #[tauri::command]
    async fn delete_resume_thumbnail(key: String) -> Result<(), String> {
        tokio::task::spawn_blocking(move || crate::thumbnails::delete_resume_thumbnail_file(&key))
            .await
            .map_err(|e| format!("Failed deleting resume thumbnail: {e}"))
    }

    #[tauri::command]
    async fn storage_read_all_domains() -> Result<std::collections::HashMap<String, String>, String>
    {
        tokio::task::spawn_blocking(|| {
            let Some(root) = crate::storage::userdata_root_dir() else {
                return Ok(std::collections::HashMap::new());
            };
            crate::storage::read_all_userdata_domains_in(&root)
        })
        .await
        .map_err(|e| format!("Storage read task failed: {e}"))?
    }

    #[tauri::command]
    async fn storage_write_domain(domain: String, json_str: String) -> Result<(), String> {
        tokio::task::spawn_blocking(move || {
            let root = crate::storage::userdata_root_dir()
                .ok_or_else(|| "User data folder path unavailable".to_string())?;
            crate::storage::write_userdata_domain_in(&root, &domain, &json_str)
        })
        .await
        .map_err(|e| format!("Storage write task failed: {e}"))?
    }

    #[tauri::command]
    async fn storage_get_stats() -> Result<crate::storage::StorageStatsDto, String> {
        tokio::task::spawn_blocking(|| {
            let userdata = crate::storage::userdata_root_dir();
            let thumbs = crate::thumbnails::thumbnail_cache_dir();
            let subs = crate::subtitles::subtitle_cache_dir();
            let local = crate::storage::local_epilod_root_dir();
            let cap_mb = crate::thumbnails::get_thumb_cache_cap_bytes() / (1024 * 1024);
            crate::storage::compute_storage_stats_with_dirs(
                userdata.as_deref(),
                thumbs.as_deref(),
                Some(&subs),
                local.as_deref(),
                cap_mb,
            )
        })
        .await
        .map_err(|e| format!("Storage stats task failed: {e}"))
    }

    #[tauri::command]
    async fn storage_clear_cache(target: String) -> Result<u64, String> {
        tokio::task::spawn_blocking(move || {
            let thumbs = crate::thumbnails::thumbnail_cache_dir();
            let subs = crate::subtitles::subtitle_cache_dir();
            let local = crate::storage::local_epilod_root_dir();
            crate::storage::clear_storage_cache_with_dirs(
                &target,
                thumbs.as_deref(),
                Some(&subs),
                local.as_deref(),
            )
        })
        .await
        .map_err(|e| format!("Clear cache task failed: {e}"))?
    }

    #[tauri::command]
    async fn storage_set_thumb_cap_mb(mb: u64) -> Result<u64, String> {
        tokio::task::spawn_blocking(move || {
            let bytes = crate::thumbnails::set_thumb_cache_cap_mb(mb);
            bytes / (1024 * 1024)
        })
        .await
        .map_err(|e| format!("Failed updating thumbnail cache cap: {e}"))
    }

    #[tauri::command]
    async fn storage_export_backup(path: String, payload_json: String) -> Result<u64, String> {
        tokio::task::spawn_blocking(move || {
            crate::storage::export_backup_file(&path, &payload_json)
        })
        .await
        .map_err(|e| format!("Export backup task failed: {e}"))?
    }

    #[tauri::command]
    async fn save_chat_image_file(path: String, bytes: Vec<u8>) -> Result<(), String> {
        const MAX_IMAGE_SAVE_BYTES: usize = 20 * 1024 * 1024;
        if bytes.is_empty() {
            return Err("Image payload is empty.".to_string());
        }
        if bytes.len() > MAX_IMAGE_SAVE_BYTES {
            return Err("Image exceeds maximum 20 MB save limit.".to_string());
        }
        tokio::task::spawn_blocking(move || {
            crate::storage::save_validated_file(
                &path,
                &["png", "jpg", "jpeg", "webp", "gif"],
                &bytes,
            )
        })
        .await
        .map_err(|e| format!("Save image task failed: {e}"))?
    }

    #[tauri::command]
    async fn storage_import_backup(path: String) -> Result<String, String> {
        tokio::task::spawn_blocking(move || crate::storage::import_backup_file(&path))
            .await
            .map_err(|e| format!("Import backup task failed: {e}"))?
    }

    #[tauri::command]
    async fn storage_create_snapshot(
        reason: String,
        payload_json: String,
    ) -> Result<crate::storage::BackupSnapshotInfo, String> {
        tokio::task::spawn_blocking(move || {
            let root = crate::storage::userdata_root_dir()
                .ok_or_else(|| "User data folder path unavailable".to_string())?;
            crate::storage::create_auto_snapshot_in(&root, &reason, &payload_json)
        })
        .await
        .map_err(|e| format!("Create snapshot task failed: {e}"))?
    }

    #[tauri::command]
    async fn storage_list_snapshots() -> Result<Vec<crate::storage::BackupSnapshotInfo>, String> {
        tokio::task::spawn_blocking(|| {
            let Some(root) = crate::storage::userdata_root_dir() else {
                return Vec::new();
            };
            crate::storage::list_auto_snapshots_in(&root)
        })
        .await
        .map_err(|e| format!("List snapshots task failed: {e}"))
    }

    #[tauri::command]
    async fn storage_read_snapshot(file_name: String) -> Result<String, String> {
        tokio::task::spawn_blocking(move || {
            let root = crate::storage::userdata_root_dir()
                .ok_or_else(|| "User data folder path unavailable".to_string())?;
            crate::storage::read_auto_snapshot_in(&root, &file_name)
        })
        .await
        .map_err(|e| format!("Read snapshot task failed: {e}"))?
    }

    #[tauri::command]
    async fn storage_open_userdata_folder() -> Result<String, String> {
        tokio::task::spawn_blocking(crate::storage::open_userdata_folder)
            .await
            .map_err(|e| format!("Open userdata folder task failed: {e}"))?
    }

    #[tauri::command]
    async fn chat_history_append_event(
        room_meta: crate::chat_history::ChatRoomMetaInput,
        event: crate::chat_history::ChatHistoryEvent,
    ) -> Result<(), String> {
        tokio::task::spawn_blocking(move || {
            let root = crate::storage::userdata_root_dir()
                .ok_or_else(|| "User data folder path unavailable".to_string())?;
            crate::chat_history::append_event_in(&root, room_meta, event)
        })
        .await
        .map_err(|e| format!("Chat history append task failed: {e}"))?
    }

    #[tauri::command]
    async fn chat_history_load_page(
        room_id: String,
        before_ts_ms: Option<i64>,
        limit: Option<usize>,
    ) -> Result<crate::chat_history::ChatHistoryPageDto, String> {
        tokio::task::spawn_blocking(move || {
            let Some(root) = crate::storage::userdata_root_dir() else {
                return Ok(crate::chat_history::ChatHistoryPageDto {
                    messages: Vec::new(),
                    has_more: false,
                    total_count: 0,
                });
            };
            crate::chat_history::load_page_in(&root, &room_id, before_ts_ms, limit.unwrap_or(80))
        })
        .await
        .map_err(|e| format!("Chat history load task failed: {e}"))?
    }

    #[tauri::command]
    async fn chat_history_list_rooms(
    ) -> Result<Vec<crate::chat_history::ChatRoomStorageDto>, String> {
        tokio::task::spawn_blocking(|| {
            let Some(root) = crate::storage::userdata_root_dir() else {
                return Ok(Vec::new());
            };
            crate::chat_history::list_rooms_in(&root)
        })
        .await
        .map_err(|e| format!("Chat history list task failed: {e}"))?
    }

    #[tauri::command]
    async fn chat_history_delete_room(room_hash: String) -> Result<u64, String> {
        tokio::task::spawn_blocking(move || {
            let root = crate::storage::userdata_root_dir()
                .ok_or_else(|| "User data folder path unavailable".to_string())?;
            crate::chat_history::delete_room_in(&root, &room_hash)
        })
        .await
        .map_err(|e| format!("Chat history delete task failed: {e}"))?
    }

    #[tauri::command]
    async fn chat_history_delete_by_room_id(room_id: String) -> Result<u64, String> {
        tokio::task::spawn_blocking(move || {
            let Some(root) = crate::storage::userdata_root_dir() else {
                return Ok(0);
            };
            crate::chat_history::delete_room_by_id_in(&root, &room_id)
        })
        .await
        .map_err(|e| format!("Chat history delete task failed: {e}"))?
    }

    #[tauri::command]
    async fn chat_history_search(
        room_id: String,
        query: String,
        limit: Option<usize>,
    ) -> Result<Vec<crate::chat_history::PersistedChatMessageDto>, String> {
        tokio::task::spawn_blocking(move || {
            let Some(root) = crate::storage::userdata_root_dir() else {
                return Ok(Vec::new());
            };
            crate::chat_history::search_room_in(&root, &room_id, &query, limit.unwrap_or(40))
        })
        .await
        .map_err(|e| format!("Chat history search task failed: {e}"))?
    }

    #[tauri::command]
    async fn dm_fetch_link_preview(url: String) -> Result<crate::dm_extras::LinkPreview, String> {
        crate::dm_extras::fetch_link_preview(url).await
    }

    #[tauri::command]
    async fn dm_media_cache_put(
        media_id: String,
        mime: String,
        data_b64: String,
        created_at_ms: u64,
    ) -> Result<(), String> {
        tokio::task::spawn_blocking(move || {
            let Some(root) = crate::storage::local_epilod_root_dir() else {
                return Ok(());
            };
            let dir = root.join("cache").join("dm_media");
            crate::dm_extras::put_dm_media_cache_in(
                &dir,
                &media_id,
                &mime,
                &data_b64,
                created_at_ms,
            )
        })
        .await
        .map_err(|e| format!("DM media cache put failed: {e}"))?
    }

    #[tauri::command]
    async fn dm_media_cache_get(
        media_id: String,
    ) -> Result<crate::dm_extras::CachedMediaResult, String> {
        tokio::task::spawn_blocking(move || {
            let Some(root) = crate::storage::local_epilod_root_dir() else {
                return Ok(crate::dm_extras::CachedMediaResult {
                    found: false,
                    expired: true,
                    mime: String::new(),
                    data_b64: String::new(),
                });
            };
            let dir = root.join("cache").join("dm_media");
            crate::dm_extras::get_dm_media_cache_in(&dir, &media_id)
        })
        .await
        .map_err(|e| format!("DM media cache get failed: {e}"))?
    }

    #[tauri::command]
    async fn chat_history_clear_all() -> Result<u64, String> {
        tokio::task::spawn_blocking(|| {
            let Some(root) = crate::storage::userdata_root_dir() else {
                return Ok(0);
            };
            crate::chat_history::clear_all_in(&root)
        })
        .await
        .map_err(|e| format!("Chat history clear task failed: {e}"))?
    }

    #[tauri::command]
    async fn chat_history_set_nickname(
        room_id: String,
        nickname: Option<String>,
    ) -> Result<(), String> {
        tokio::task::spawn_blocking(move || {
            let Some(root) = crate::storage::userdata_root_dir() else {
                return Ok(());
            };
            crate::chat_history::update_room_nickname_in(&root, &room_id, nickname.as_deref())
        })
        .await
        .map_err(|e| format!("Chat history nickname task failed: {e}"))?
    }

    #[tauri::command]
    async fn consume_pending_open_file(
        state: State<'_, AppState>,
    ) -> Result<Option<String>, String> {
        let mut guard = state
            .pending_open_file
            .lock()
            .map_err(|_| "Open-file lock poisoned".to_string())?;
        Ok(guard.take())
    }

    const OPEN_FILE_VIDEO_EXTS: &[&str] = &[
        "mkv", "mp4", "ts", "m2ts", "avi", "webm", "flv", "wmv", "ogv", "3gp", "mov", "m4v", "mpg",
        "mpeg", "vob",
    ];

    /// Accepts a Windows "Open with" argument: an existing local video file path.
    /// Returns None for invites, flags, non-video files, missing files, and unsafe paths.
    pub(crate) fn parse_open_file_arg(raw: &str) -> Option<String> {
        let trimmed = raw.trim().trim_matches('"').trim();
        if trimmed.is_empty() || trimmed.starts_with("--") || parse_invite_link(trimmed).is_some() {
            return None;
        }
        let path = epilod_core::validation::validate_local_path_syntax_with_options(
            trimmed,
            LocalPathOptions {
                allow_network_shares: true,
            },
        )
        .ok()?;
        let ext = std::path::Path::new(&path)
            .extension()
            .and_then(|e| e.to_str())?
            .to_ascii_lowercase();
        if !OPEN_FILE_VIDEO_EXTS.contains(&ext.as_str()) {
            return None;
        }
        if !std::path::Path::new(&path).is_file() {
            return None;
        }
        Some(path)
    }

    fn extract_startup_deep_link() -> Option<DeepLinkInvite> {
        std::env::args()
            .skip(1)
            .find_map(|arg| parse_invite_link(&arg))
    }

    fn extract_startup_open_file() -> Option<String> {
        std::env::args()
            .skip(1)
            .find_map(|arg| parse_open_file_arg(&arg))
    }

    fn try_forward_deep_link_to_running_instance(invite: &DeepLinkInvite) -> bool {
        try_forward_line_to_running_instance(&invite.uri)
    }

    fn try_forward_line_to_running_instance(line: &str) -> bool {
        use std::io::Write;
        for _ in 0..4 {
            if let Ok(mut file) = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(DEEP_LINK_PIPE_NAME)
            {
                let payload = format!("{}\n", line);
                if file.write_all(payload.as_bytes()).is_ok() && file.flush().is_ok() {
                    return true;
                }
            }
            std::thread::sleep(Duration::from_millis(75));
        }
        false
    }

    fn ensure_epilod_protocol_registered() {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::System::Registry::{
            RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
            REG_OPTION_NON_VOLATILE, REG_SZ,
        };

        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let norm = exe
            .to_string_lossy()
            .replace('\\', "/")
            .to_ascii_lowercase();
        if norm.contains("/target/debug/") || norm.contains("/target/release/") {
            // Do not overwrite user's installed protocol handler during local cargo runs.
            return;
        }

        fn wide(s: &str) -> Vec<u16> {
            OsStr::new(s)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        }
        unsafe fn set_sz(hkey: HKEY, name: &str, val: &str) {
            let wname = wide(name);
            let wval = wide(val);
            let name_ptr = if name.is_empty() {
                std::ptr::null()
            } else {
                wname.as_ptr()
            };
            let _ = RegSetValueExW(
                hkey,
                name_ptr,
                0,
                REG_SZ,
                wval.as_ptr() as *const u8,
                (wval.len() * 2) as u32,
            );
        }

        unsafe {
            let subkey = wide(r"Software\Classes\epilod");
            let mut hkey: HKEY = std::ptr::null_mut();
            if RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                std::ptr::null_mut(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                std::ptr::null(),
                &mut hkey,
                std::ptr::null_mut(),
            ) == 0
            {
                set_sz(hkey, "", "URL:Epilod Party Protocol");
                set_sz(hkey, "URL Protocol", "");
                RegCloseKey(hkey);
            }

            let icon_key = wide(r"Software\Classes\epilod\DefaultIcon");
            let mut hicon: HKEY = std::ptr::null_mut();
            if RegCreateKeyExW(
                HKEY_CURRENT_USER,
                icon_key.as_ptr(),
                0,
                std::ptr::null_mut(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                std::ptr::null(),
                &mut hicon,
                std::ptr::null_mut(),
            ) == 0
            {
                set_sz(hicon, "", &format!("\"{}\",0", exe.display()));
                RegCloseKey(hicon);
            }

            let cmd_key = wide(r"Software\Classes\epilod\shell\open\command");
            let mut hcmd: HKEY = std::ptr::null_mut();
            if RegCreateKeyExW(
                HKEY_CURRENT_USER,
                cmd_key.as_ptr(),
                0,
                std::ptr::null_mut(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                std::ptr::null(),
                &mut hcmd,
                std::ptr::null_mut(),
            ) == 0
            {
                set_sz(hcmd, "", &format!("\"{}\" \"%1\"", exe.display()));
                RegCloseKey(hcmd);
            }
        }
    }

    fn spawn_deep_link_pipe_listener(app: AppHandle) {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
        use tokio::net::windows::named_pipe::ServerOptions;

        tauri::async_runtime::spawn(async move {
            let mut first = true;
            loop {
                let mut opts = ServerOptions::new();
                opts.reject_remote_clients(true);
                if first {
                    opts.first_pipe_instance(true);
                    first = false;
                }
                let Ok(server) = opts.create(DEEP_LINK_PIPE_NAME) else {
                    break;
                };
                if server.connect().await.is_err() {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                }
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    let mut reader = BufReader::new(server.take(2048));
                    let mut line = String::new();
                    if let Ok(Ok(n)) = tokio::time::timeout(
                        Duration::from_millis(500),
                        reader.read_line(&mut line),
                    )
                    .await
                    {
                        if n > 0 {
                            if let Some(path) = parse_open_file_arg(&line) {
                                if let Some(state) = app_clone.try_state::<AppState>() {
                                    if let Ok(mut guard) = state.pending_open_file.lock() {
                                        *guard = Some(path.clone());
                                    }
                                }
                                if let Some(win) = app_clone.get_webview_window("main") {
                                    let _ = win.unminimize();
                                    let _ = win.show();
                                    let _ = win.set_focus();
                                }
                                let _ = app_clone.emit("app://open-file", path);
                            } else if let Some(invite) = parse_invite_link(&line) {
                                if let Some(state) = app_clone.try_state::<AppState>() {
                                    if let Ok(mut guard) = state.pending_deep_link.lock() {
                                        *guard = Some(invite.clone());
                                    }
                                }
                                if let Some(win) = app_clone.get_webview_window("main") {
                                    let _ = win.unminimize();
                                    let _ = win.show();
                                    let _ = win.set_focus();
                                }
                                let _ = app_clone.emit("app://deep-link", invite);
                            }
                        }
                    }
                });
            }
        });
    }

    fn prune_startup_temp_orphans() {
        let now = SystemTime::now();
        let seven_days = Duration::from_secs(7 * 86_400);
        let one_hour = Duration::from_secs(3600);

        if let Some(thumbs_dir) = crate::thumbnails::thumbnail_cache_dir() {
            crate::thumbnails::prune_thumbnail_cache_by_age(
                &thumbs_dir,
                Duration::from_secs(crate::thumbnails::THUMB_CACHE_MAX_IDLE_SECS),
            );
            crate::thumbnails::prune_thumbnail_cache(
                &thumbs_dir,
                crate::thumbnails::get_thumb_cache_cap_bytes(),
            );
        }
        if let Some(local_root) = crate::storage::local_epilod_root_dir() {
            let dm_media_dir = local_root.join("cache").join("dm_media");
            let now_ms = now
                .duration_since(SystemTime::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let _ = crate::dm_extras::prune_dm_media_cache_in(&dm_media_dir, now_ms);
        }
        if let Some(userdata_root) = crate::storage::userdata_root_dir() {
            let legacy_dm_media = userdata_root.join("dm_media_cache");
            if legacy_dm_media.is_dir() {
                let _ = std::fs::remove_dir_all(&legacy_dm_media);
            }
        }
        if let Some(roaming_app) = std::env::var_os("APPDATA").map(PathBuf::from) {
            let cap_root = roaming_app.join("com.epilod.party").join("voice-captures");
            if let Ok(entries) = std::fs::read_dir(&cap_root) {
                let mut dirs: Vec<(PathBuf, SystemTime)> = entries
                    .flatten()
                    .filter_map(|e| {
                        let p = e.path();
                        if !p.is_dir() {
                            return None;
                        }
                        let mt = e
                            .metadata()
                            .and_then(|m| m.modified())
                            .unwrap_or(SystemTime::UNIX_EPOCH);
                        Some((p, mt))
                    })
                    .collect();
                dirs.sort_by_key(|b| std::cmp::Reverse(b.1));
                for (idx, (p, mt)) in dirs.into_iter().enumerate() {
                    let too_old = now
                        .duration_since(mt)
                        .ok()
                        .is_some_and(|age| age > seven_days);
                    if idx >= 3 || too_old {
                        let _ = std::fs::remove_dir_all(p);
                    }
                }
            }
        }
        if let Some(local_app) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            let subs_dir = local_app.join("EpilodParty").join("cache").join("subs");
            if let Ok(entries) = std::fs::read_dir(&subs_dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if !p.is_file() {
                        continue;
                    }
                    let is_old = entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|mt| now.duration_since(mt).ok())
                        .is_some_and(|age| age > seven_days);
                    if is_old {
                        let _ = std::fs::remove_file(p);
                    }
                }
            }
        }

        if let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_file() {
                    continue;
                }
                let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if !(name.starts_with("epilod_freeze_") || name.starts_with("epilod_intro_")) {
                    continue;
                }
                let is_old = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|mt| now.duration_since(mt).ok())
                    .is_some_and(|age| age > one_hour);
                if is_old {
                    let _ = std::fs::remove_file(p);
                }
            }
        }
    }

    #[tauri::command]
    fn read_clipboard_text(state: State<'_, AppState>) -> Result<String, String> {
        check_rate(&state, "read_clipboard_text", 20, Duration::from_secs(5))?;
        use windows_sys::Win32::System::DataExchange::{
            CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
        };
        use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

        const CF_UNICODETEXT: u32 = 13;
        const MAX_CLIPBOARD_BYTES: usize = 16 * 1024;

        unsafe {
            if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
                return Ok(String::new());
            }
            if OpenClipboard(std::ptr::null_mut()) == 0 {
                return Ok(String::new());
            }

            struct ClipboardGuard;
            impl Drop for ClipboardGuard {
                fn drop(&mut self) {
                    unsafe {
                        CloseClipboard();
                    }
                }
            }
            let _guard = ClipboardGuard;

            let handle = GetClipboardData(CF_UNICODETEXT);
            if handle.is_null() {
                return Ok(String::new());
            }
            let byte_len = GlobalSize(handle);
            if byte_len < 2 {
                return Ok(String::new());
            }
            let ptr = GlobalLock(handle) as *const u16;
            if ptr.is_null() {
                return Ok(String::new());
            }
            let max_u16 = (byte_len.min(MAX_CLIPBOARD_BYTES)) / 2;
            let slice = std::slice::from_raw_parts(ptr, max_u16);
            let nul_pos = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
            let text = String::from_utf16_lossy(&slice[..nul_pos]);
            GlobalUnlock(handle);
            Ok(text)
        }
    }

    #[tauri::command]
    fn resolve_webview_permission(app: AppHandle, id: u64, allow: bool) {
        crate::webview_permissions::resolve_permission(&app, id, allow);
    }

    pub(crate) fn is_allowed_webview_navigation_url(url: &tauri::Url) -> bool {
        let scheme = url.scheme();
        if scheme == "about" {
            return true;
        }
        let host = url.host_str().unwrap_or("");
        if scheme == "tauri" && host.eq_ignore_ascii_case("localhost") {
            return true;
        }
        if (scheme == "https" || scheme == "http") && host.eq_ignore_ascii_case("tauri.localhost") {
            return true;
        }
        #[cfg(debug_assertions)]
        if scheme == "http"
            && (host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1")
            && url.port() == Some(1420)
        {
            return true;
        }
        false
    }

    pub fn run() {
        // SEC-006 (CWE-427): Restrict Windows DLL search order to System32 + application directory
        // to mitigate DLL planting from CWD or untrusted PATH entries.
        unsafe {
            let _ = windows_sys::Win32::System::LibraryLoader::SetDefaultDllDirectories(
                windows_sys::Win32::System::LibraryLoader::LOAD_LIBRARY_SEARCH_SYSTEM32
                    | windows_sys::Win32::System::LibraryLoader::LOAD_LIBRARY_SEARCH_APPLICATION_DIR,
            );
        }
        let initial_deep_link = extract_startup_deep_link();
        if let Some(ref invite) = initial_deep_link {
            if try_forward_deep_link_to_running_instance(invite) {
                return;
            }
        }
        let initial_open_file = if initial_deep_link.is_none() {
            extract_startup_open_file()
        } else {
            None
        };
        if let Some(ref path) = initial_open_file {
            if try_forward_line_to_running_instance(path) {
                return;
            }
        }
        ensure_epilod_protocol_registered();
        crate::updater::spawn_startup_cache_cleanup();

        let log_path: Option<PathBuf> = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|p| p.join("EpilodParty").join("logs").join("epilod-party.log"));

        let logger = Arc::new(Mutex::new(RingLogger::new_async(log_path, 512 * 1024)));
        let logger_for_panic = Arc::clone(&logger);
        let prev_hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let thread_name = std::thread::current()
                .name()
                .unwrap_or("unnamed")
                .to_string();
            let msg = format!("PANIC on thread '{thread_name}': {info}");
            if let Ok(mut lg) = logger_for_panic.lock() {
                lg.log(
                    LogLevel::Error,
                    "rust.panic",
                    Some("ERR_PANIC"),
                    &msg,
                    SystemTime::now(),
                    Instant::now(),
                );
            }
            let bt = std::backtrace::Backtrace::force_capture().to_string();
            crate::error_report::ErrorReporter::global().write_crash_record(&msg, &bt);
            prev_hook(info);
        }));

        let watchdog_stop = Arc::new(AtomicBool::new(false));
        let watchdog_stop_for_event = Arc::clone(&watchdog_stop);
        let transitions = Arc::new(WindowTransitionTracker::default());
        let transitions_for_event = Arc::clone(&transitions);
        let logger_for_watchdog = Arc::clone(&logger);

        let mpv = Arc::new(MpvController::new());
        let voice = Arc::new(VoiceController::new(Arc::clone(&mpv)));
        let sync = Arc::new(SyncController::new());
        let presence = Arc::new(crate::presence::PresenceHandle::new());
        sync.set_voice_controller(Arc::clone(&voice));
        sync.set_trusted_friends(presence.trusted_friends_map());
        let voice_for_destroy = Arc::clone(&voice);
        let sync_for_destroy = Arc::clone(&sync);
        let mpv_for_destroy = Arc::clone(&mpv);

        let media_library = Arc::new(MediaLibraryState::default());
        let media_library_for_setup = Arc::clone(&media_library);

        let stream_host = Arc::new(crate::stream_host::StreamHostController::new());
        let stream_viewer = Arc::new(crate::stream_viewer::StreamViewerController::new());
        stream_host.attach_logger(Arc::clone(&logger));
        stream_viewer.attach_logger(Arc::clone(&logger));
        let stream_host_managed = Arc::clone(&stream_host);
        let stream_viewer_managed = Arc::clone(&stream_viewer);

        let app_state = AppState {
            mpv,
            sync,
            voice,
            presence,
            autosync: Arc::new(AutoSyncController::new()),
            intro_detect: Arc::new(IntroDetectController::new()),
            media_library,
            thumbnails: Arc::new(crate::thumbnails::ThumbnailController::default()),
            pending_deep_link: Arc::new(Mutex::new(initial_deep_link)),
            pending_open_file: Arc::new(Mutex::new(initial_open_file)),
            logger,
            rate_guard: Arc::new(Mutex::new(CommandRateGuard::new())),
            network_policy: Arc::new(NetworkSharePolicy::new(false)),
            updater: Arc::new(crate::updater::UpdaterState::new()),
            oauth: Arc::new(crate::oauth::OAuthLoopbackState::new()),
            discord_rpc: Arc::new(crate::discord_rpc::DiscordRpcManager::new()),
            minimize_to_tray: Arc::new(AtomicBool::new(false)),
            force_quit: Arc::new(AtomicBool::new(false)),
            start_maximized: Arc::new(AtomicBool::new(false)),
            tray: crate::tray::TrayState::default(),
            stream_host,
            stream_viewer,
        };

        tauri::Builder::default()
            .plugin(
                tauri::plugin::Builder::<tauri::Wry, ()>::new("epilod-nav-guard")
                    .on_navigation(|_webview, url| is_allowed_webview_navigation_url(url))
                    .build(),
            )
            .plugin(tauri_plugin_dialog::init())
            .plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(|app, shortcut, event| {
                        use tauri_plugin_global_shortcut::{Code, ShortcutState};
                        if event.state() != ShortcutState::Pressed {
                            return;
                        }
                        match shortcut.key {
                            Code::Space => {
                                let _ = app.emit("app://global-shortcut", "toggle-play");
                            }
                            Code::ArrowLeft => {
                                let _ = app.emit("app://global-shortcut", "seek-back");
                            }
                            Code::ArrowRight => {
                                let _ = app.emit("app://global-shortcut", "seek-forward");
                            }
                            Code::MediaPlayPause => {
                                let _ = app.emit(
                                    "app://media-key",
                                    serde_json::json!({ "action": "play-pause" }),
                                );
                            }
                            Code::MediaTrackNext => {
                                let _ = app.emit(
                                    "app://media-key",
                                    serde_json::json!({ "action": "next" }),
                                );
                            }
                            Code::MediaTrackPrevious => {
                                let _ = app.emit(
                                    "app://media-key",
                                    serde_json::json!({ "action": "previous" }),
                                );
                            }
                            _ => {}
                        };
                    })
                    .build(),
            )
            .manage(stream_host_managed)
            .manage(stream_viewer_managed)
            .manage(app_state)
            .on_window_event(move |window, event| {
                if window.label() != "main" {
                    return;
                }
                match event {
                    tauri::WindowEvent::Resized(size) => {
                        if let Some(state) = window.try_state::<AppState>() {
                            state.mpv.resize_for_window_size(size.width, size.height);
                        }
                        if let Ok(fs) = window.is_fullscreen() {
                            if let Some(changed) = transitions_for_event.on_fullscreen_sample(fs) {
                                let _ = window.emit(
                                    "window://fullscreen",
                                    serde_json::json!({ "fullscreen": changed }),
                                );
                            }
                        }
                        if transitions_for_event.on_resize(size.width, size.height) {
                            let _ = window.emit("window://restored", ());
                        }
                    }
                    tauri::WindowEvent::ScaleFactorChanged { .. } => {
                        if let Some(state) = window.try_state::<AppState>() {
                            state.mpv.invalidate_last_rect();
                        }
                        let _ = window.emit("window://restored", ());
                    }
                    tauri::WindowEvent::Focused(focused) => {
                        let _ = window
                            .emit("window://focus", serde_json::json!({ "focused": *focused }));
                        if *focused {
                            if let Ok(fs) = window.is_fullscreen() {
                                if let Some(changed) =
                                    transitions_for_event.on_fullscreen_sample(fs)
                                {
                                    let _ = window.emit(
                                        "window://fullscreen",
                                        serde_json::json!({ "fullscreen": changed }),
                                    );
                                }
                            }
                        }
                    }
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        if let Some(state) = window.try_state::<AppState>() {
                            if state.minimize_to_tray.load(Ordering::Acquire)
                                && !state.force_quit.load(Ordering::Acquire)
                            {
                                api.prevent_close();
                                let _ = window.hide();
                                return;
                            }
                        }
                        let is_fs = window.is_fullscreen().unwrap_or(false);
                        if !is_fs {
                            if let (Ok(sz), Ok(maximized), Ok(minimized)) = (
                                window.outer_size(),
                                window.is_maximized(),
                                window.is_minimized(),
                            ) {
                                let pos = window.outer_position().ok();
                                let prev = crate::storage::load_window_bounds();
                                if let Some(bounds) = crate::storage::merge_window_bounds_on_close(
                                    prev,
                                    crate::storage::WindowBounds {
                                        width: sz.width,
                                        height: sz.height,
                                        x: pos.map(|p| p.x),
                                        y: pos.map(|p| p.y),
                                        maximized,
                                    },
                                    minimized,
                                ) {
                                    let _ = crate::storage::save_window_bounds(bounds);
                                }
                            }
                        }
                        if let Some(toast_win) = window
                            .app_handle()
                            .get_webview_window(crate::win_toast::TOAST_WINDOW_LABEL)
                        {
                            let _ = toast_win.destroy();
                        }
                    }
                    tauri::WindowEvent::Destroyed => {
                        if let Some(toast_win) = window
                            .app_handle()
                            .get_webview_window(crate::win_toast::TOAST_WINDOW_LABEL)
                        {
                            let _ = toast_win.destroy();
                        }
                        watchdog_stop_for_event.store(true, Ordering::Release);
                        voice_for_destroy.shutdown();
                        if let Some(state) = window.app_handle().try_state::<AppState>() {
                            state.discord_rpc.shutdown();
                        }
                        crate::error_report::ErrorReporter::global().persist_queue_bounded();
                        let sync_shutdown = Arc::clone(&sync_for_destroy);
                        mpv_for_destroy.stop_sync_for_exit();
                        tauri::async_runtime::spawn(async move {
                            sync_shutdown.disconnect().await;
                        });
                    }
                    _ => {}
                }
            })
            .setup(move |app| {
                if let Some(state) = app.try_state::<AppState>() {
                    let _ = crate::tray::setup_tray(app, &state.tray);
                }
                if let Some(win) = app.get_webview_window("main") {
                    let url_str = win.url().map(|u| u.to_string()).unwrap_or_default();
                    if !url_str.is_empty()
                        && url_str != "about:blank"
                        && !is_allowed_webview_url(&url_str)
                    {
                        return Err(format!("Blocked unexpected WebView origin: {url_str}").into());
                    }
                    let _ = win.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
                    crate::webview_permissions::attach_permission_handler(&win);
                    if let Some(saved_bounds) = crate::storage::load_window_bounds() {
                        let target_mon = win
                            .available_monitors()
                            .ok()
                            .and_then(|mons| {
                                let (sx, sy) = (saved_bounds.x?, saved_bounds.y?);
                                mons.into_iter().find(|m| {
                                    let wa = m.work_area();
                                    sx >= wa.position.x
                                        && sx < wa.position.x + wa.size.width as i32
                                        && sy >= wa.position.y
                                        && sy < wa.position.y + wa.size.height as i32
                                })
                            })
                            .or_else(|| {
                                win.current_monitor()
                                    .ok()
                                    .flatten()
                                    .or_else(|| win.primary_monitor().ok().flatten())
                            });
                        if let Some(mon) = target_mon {
                            let wa = mon.work_area();
                            let clamped = crate::storage::clamp_window_bounds(
                                saved_bounds,
                                wa.position.x,
                                wa.position.y,
                                wa.size.width,
                                wa.size.height,
                            );
                            let _ = win
                                .set_size(tauri::PhysicalSize::new(clamped.width, clamped.height));
                            if let (Some(x), Some(y)) = (clamped.x, clamped.y) {
                                let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
                            }
                            if clamped.maximized {
                                if let Some(state) = app.try_state::<AppState>() {
                                    state.start_maximized.store(true, Ordering::Release);
                                }
                            }
                        }
                    }
                }
                crate::power::spawn_power_resume_listener(app.handle().clone(), |app_handle| {
                    if let Some(state) = app_handle.try_state::<AppState>() {
                        state.presence.wake_reconnect();
                        state.voice.on_system_resume();
                        let sync = Arc::clone(&state.sync);
                        let mpv = Arc::clone(&state.mpv);
                        let handle = app_handle.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = sync.reconnect(handle, mpv).await;
                        });
                    }
                });

                // Safety fallback: never leave the user with an invisible window if the WebView fails to signal readiness.
                let app_for_reveal = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(4)).await;
                    if let Some(win) = app_for_reveal.get_webview_window("main") {
                        if !win.is_visible().unwrap_or(true) {
                            if let Some(state) = app_for_reveal.try_state::<AppState>() {
                                if state.start_maximized.swap(false, Ordering::AcqRel) {
                                    let _ = win.maximize();
                                }
                            }
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                });

                spawn_deep_link_pipe_listener(app.handle().clone());
                crate::error_report::ErrorReporter::global().spawn_uploader();

                let media_library_prewarm = Arc::clone(&media_library_for_setup);
                tauri::async_runtime::spawn(async move {
                    let _ = tokio::task::spawn_blocking(|| {
                        crate::subtitles::prune_shared_subtitle_cache(25, 14);
                        crate::subtitles::prune_subtitle_cache_startup();
                        crate::autosync::prune_stale_work_files_startup();
                        prune_startup_temp_orphans();
                    })
                    .await;
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    media_library_prewarm
                        .prewarm_default_roots(LocalPathOptions::default())
                        .await;
                });

                // Lightweight UI-thread heartbeat watchdog: detects and logs main-thread stalls.
                let app_handle = app.handle().clone();
                let stop_flag = Arc::clone(&watchdog_stop);
                let wd_logger = Arc::clone(&logger_for_watchdog);
                let _ = std::thread::Builder::new()
                    .name("epilod-ui-watchdog".to_string())
                    .spawn(move || {
                        while !stop_flag.load(Ordering::Acquire) {
                            std::thread::sleep(Duration::from_secs(2));
                            if stop_flag.load(Ordering::Acquire) {
                                break;
                            }
                            let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
                            let sent_at = Instant::now();
                            if app_handle
                                .run_on_main_thread(move || {
                                    let _ = tx.send(());
                                })
                                .is_err()
                            {
                                break;
                            }
                            match rx.recv_timeout(Duration::from_secs(5)) {
                                Ok(()) => {
                                    let rtt = sent_at.elapsed();
                                    if rtt >= Duration::from_millis(400) {
                                        let lvl = if rtt >= Duration::from_secs(2) {
                                            LogLevel::Error
                                        } else {
                                            LogLevel::Warn
                                        };
                                        if let Ok(mut lg) = wd_logger.lock() {
                                            lg.log(
                                                lvl,
                                                "ui.watchdog",
                                                Some("WARN_UI_STALL"),
                                                &format!(
                                                    "Main UI thread stalled for {} ms",
                                                    rtt.as_millis()
                                                ),
                                                SystemTime::now(),
                                                Instant::now(),
                                            );
                                        }
                                    }
                                }
                                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                                    if !stop_flag.load(Ordering::Acquire) {
                                        if let Ok(mut lg) = wd_logger.lock() {
                                            lg.log(
                                                LogLevel::Error,
                                                "ui.watchdog",
                                                Some("ERR_UI_HANG"),
                                                "Main UI thread unresponsive for >5000 ms",
                                                SystemTime::now(),
                                                Instant::now(),
                                            );
                                        }
                                    }
                                }
                                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                            }
                        }
                    });
                Ok(())
            })
            .invoke_handler(tauri::generate_handler![
                mpv_start,
                mpv_resize,
                mpv_set_visible,
                mpv_get_surface_state,
                mpv_backdrop_frame,
                mpv_capture_freeze_frame,
                mpv_load,
                mpv_load_stream_url,
                mpv_load_p2p_stream,
                stream_probe_encoders,
                stream_local_loopback_start,
                stream_local_loopback_seek,
                stream_local_loopback_stop,
                stream_host_start,
                stream_host_stop,
                stream_viewer_join,
                stream_viewer_leave,
                stream_request_from_host,
                stream_set_data_mode,
                stream_set_quality_priority,
                stream_set_allow_viewer_quality,
                stream_get_swarm_stats,
                stream_probe_upload,
                get_session_network_usage,
                reset_session_network_usage,
                mpv_set_stream_shaders,
                mpv_set_stream_cinema_restore,
                mpv_set_hwdec,
                stream_viewer_set_audio_only,
                stream_viewer_request_quality,
                stream_host_set_quality,
                stream_host_set_audio_only_branch,
                stream_extract_embedded_subtitles,
                stream_prewarm_next,
                mpv_set_pause,
                mpv_seek,
                mpv_stop,
                mpv_set_volume,
                mpv_set_mute,
                mpv_set_speed,
                mpv_set_loop,
                mpv_set_aspect_mode,
                mpv_set_dialogue_boost,
                mpv_set_video_margin_left,
                mpv_set_video_margin_right,
                mpv_add_subtitle,
                mpv_remove_subtitle,
                mpv_set_sub_style,
                mpv_set_sub_delay,
                mpv_set_audio_delay,
                mpv_set_audio_track,
                mpv_set_sub_track,
                mpv_set_secondary_sub_track,
                mpv_set_secondary_sub_delay,
                mpv_show_osd_text,
                subtitle_auto_sync,
                subtitle_two_anchor_sync,
                subtitle_cancel_auto_sync,
                subtitle_search_online,
                subtitle_download_online,
                subtitle_auto_fetch_online,
                detect_embedded_subtitle_languages,
                detect_video_intro,
                intro_cancel_detect,
                window_set_fullscreen,
                window_is_fullscreen,
                network_is_metered,
                window_drag_from_maximized,
                set_allow_network_shares,
                sync_connect,
                sync_prewarm,
                sync_reconnect,
                sync_force_resync,
                sync_set_room_admin,
                sync_set_room_lock,
                sync_kick_peer,
                sync_host_mute_peer,
                sync_push_sub_delay,
                sync_disconnect,
                sync_set_file,
                sync_set_ready,
                sync_user_play,
                sync_user_pause,
                sync_user_seek,
                sync_set_scrubbing,
                sync_set_timeline_transform,
                sync_nudge_timeline_offset,
                sync_set_align_mode,
                sync_align_scene_here,
                sync_run_p2p_auto_align,
                sync_send_reaction,
                sync_send_rating_vote,
                sync_send_outro_hint,
                sync_send_poll_create,
                sync_send_poll_vote,
                sync_send_poll_add_option,
                sync_set_party_speed,
                sync_send_spot_ping,
                sync_send_party_brb,
                sync_send_timeline_highlight,
                sync_send_room_voice_note,
                sync_send_avatar_presence,
                sync_send_watcher_card,
                identity_get_or_create,
                identity_rotate_friend_tag,
                backup_encrypt_envelope,
                backup_decrypt_envelope,
                backup_decrypt_envelope_readonly,
                oauth_start_loopback,
                discord_rpc_update,
                discord_rpc_clear,
                discord_rpc_status,
                discord_rpc_set_app_id,
                set_minimize_to_tray,
                reveal_main_window,
                tray_set_locale,
                set_media_keys_enabled,
                oauth_await_loopback_callback,
                oauth_open_url,
                open_windows_mic_privacy_settings,
                presence_sign_payload,
                presence_export_encrypted_cloud_vault,
                presence_validate_encrypted_cloud_vault,
                presence_restore_encrypted_cloud_vault,
                presence_rollback_vault_restore,
                presence_commit_vault_restore,
                presence_configure,
                presence_reconnect,
                presence_set_notification_prefs,
                presence_set_state,
                presence_peek,
                presence_send_invite,
                presence_rpc,
                presence_send_ephemeral,
                win_toast_ready,
                win_toast_click,
                win_toast_dismiss,
                sync_send_room_name,
                sync_send_chat,
                sync_send_chat_edit,
                sync_send_chat_delete,
                sync_send_chat_react,
                sync_send_chat_seen,
                sync_send_intro_skip_vote,
                sync_set_chat_image_mode,
                sync_send_chat_image,
                sync_request_chat_image,
                sync_send_chat_typing,
                sync_share_subtitle,
                apply_shared_subtitle,
                scan_media_paths,
                consume_pending_deep_link,
                consume_pending_open_file,
                generate_seekbar_thumbnails,
                cancel_seekbar_thumbnails,
                clear_thumbnail_cache,
                capture_resume_thumbnail,
                delete_resume_thumbnail,
                storage_read_all_domains,
                storage_write_domain,
                storage_get_stats,
                storage_clear_cache,
                storage_set_thumb_cap_mb,
                storage_export_backup,
                save_chat_image_file,
                storage_import_backup,
                storage_create_snapshot,
                storage_list_snapshots,
                storage_read_snapshot,
                storage_open_userdata_folder,
                chat_history_append_event,
                chat_history_load_page,
                chat_history_list_rooms,
                chat_history_delete_room,
                chat_history_delete_by_room_id,
                chat_history_search,
                dm_fetch_link_preview,
                dm_media_cache_put,
                dm_media_cache_get,
                chat_history_clear_all,
                chat_history_set_nickname,
                probe_pinned_rooms,
                get_room_watch_targets,
                find_local_media_matches,
                check_local_files_exist,
                dpapi_protect_secret,
                dpapi_unprotect_secret,
                set_global_shortcuts_enabled,
                log_frontend_event,
                get_logs_snapshot,
                update_get_status,
                update_check,
                update_download,
                update_cancel_download,
                update_apply_and_restart,
                voice_list_devices,
                voice_set_config,
                voice_set_movie_playing,
                voice_join,
                voice_leave,
                voice_set_mute,
                voice_set_deafen,
                voice_set_peer_volume,
                voice_start_mic_monitor,
                voice_stop_mic_monitor,
                voice_get_diagnostics,
                voice_start_calibration,
                voice_get_report,
                voice_start_diagnostic_capture,
                voice_stop_diagnostic_capture,
                read_clipboard_text,
                resolve_webview_permission,
                capture_app_window_screenshot,
                get_recent_breadcrumbs,
            ])
            .build(tauri::generate_context!())
            .expect("error while building Epilod Party")
            .run(|app_handle, event| {
                if matches!(event, tauri::RunEvent::ExitRequested { .. }) {
                    if let Some(state) = app_handle.try_state::<AppState>() {
                        let host = Arc::clone(&state.stream_host);
                        let viewer = Arc::clone(&state.stream_viewer);
                        tauri::async_runtime::block_on(async move {
                            let _ = tokio::time::timeout(Duration::from_millis(800), async move {
                                host.stop().await;
                                viewer.stop().await;
                            })
                            .await;
                        });
                    }
                }
            });
    }
}

#[cfg(windows)]
pub use windows_app::run;

#[cfg(not(windows))]
pub fn run() {
    eprintln!("Epilod Party desktop shell targets Windows 10/11.");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn test_network_share_policy_defaults_off_and_toggles() {
        let policy = NetworkSharePolicy::default();
        assert!(!policy.options().allow_network_shares);
        policy.set(true);
        assert!(policy.options().allow_network_shares);
        policy.set(false);
        assert!(!policy.options().allow_network_shares);
    }

    #[test]
    fn test_zero_viewport_detection() {
        assert!(is_zero_viewport(0, 0));
        assert!(is_zero_viewport(1280, 0));
        assert!(is_zero_viewport(0, 720));
        assert!(!is_zero_viewport(1280, 720));
    }

    #[test]
    fn test_sync_connect_rate_limit_exempts_distinct_rooms_and_backup_switch() {
        let mut guard = CommandRateGuard::new();
        let t0 = Instant::now();
        for i in 0..6 {
            assert!(check_sync_connect_allowed(
                &mut guard,
                "syncplay.pl:8999",
                "AAAA-BBBB-CCCC",
                false,
                t0 + Duration::from_millis(i * 100),
            ));
        }
        // 7th rapid connect to same endpoint+room is throttled
        assert!(!check_sync_connect_allowed(
            &mut guard,
            "syncplay.pl:8999",
            "AAAA-BBBB-CCCC",
            false,
            t0 + Duration::from_millis(700),
        ));
        // Switching to a different room or backup server works immediately
        assert!(check_sync_connect_allowed(
            &mut guard,
            "syncplay.pl:8999",
            "DDDD-EEEE-FFFF",
            false,
            t0 + Duration::from_millis(750),
        ));
        assert!(check_sync_connect_allowed(
            &mut guard,
            "syncplay.pl:8998",
            "AAAA-BBBB-CCCC",
            true,
            t0 + Duration::from_millis(800),
        ));
    }

    #[test]
    fn test_resolve_update_target_dir_prefers_portable_or_installed_dir_and_skips_cargo_target() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("epilod-upd-dir-{uniq}"));
        let portable_dir = root.join("CustomPortable");
        let cargo_release = root.join("target").join("release");
        let reg_dir = root.join("RegistryInstall");
        let default_dir = root.join("DefaultLocalAppData");

        fs::create_dir_all(&portable_dir).unwrap();
        fs::create_dir_all(&cargo_release).unwrap();
        fs::write(portable_dir.join("epilod-install-manifest.json"), "{}").unwrap();
        fs::write(cargo_release.join("epilod-party.exe"), "dev").unwrap();

        // Installed / portable directory with manifest wins over registry & default
        assert_eq!(
            resolve_update_target_dir(Some(&portable_dir), Some(&reg_dir), &default_dir),
            portable_dir
        );

        // Cargo build directory is ignored so updates target registry install folder
        assert_eq!(
            resolve_update_target_dir(Some(&cargo_release), Some(&reg_dir), &default_dir),
            reg_dir
        );

        // Falls back cleanly to default dir when neither exe_dir nor registry applies
        assert_eq!(
            resolve_update_target_dir(None, None, &default_dir),
            default_dir
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_window_transition_tracker_filters_redundant_events() {
        let tracker = WindowTransitionTracker::default();
        // Normal resizes do not trigger restore
        assert!(!tracker.on_resize(1360, 820));
        assert!(!tracker.on_resize(1400, 850));
        // Minimizing to 0x0 records minimized state without firing restore
        assert!(!tracker.on_resize(0, 0));
        // Restoring from 0x0 fires restore exactly once
        assert!(tracker.on_resize(1360, 820));
        assert!(!tracker.on_resize(1360, 820));

        // Fullscreen only emits on state transitions
        assert_eq!(tracker.on_fullscreen_sample(false), None);
        assert_eq!(tracker.on_fullscreen_sample(true), Some(true));
        assert_eq!(tracker.on_fullscreen_sample(true), None);
        assert_eq!(tracker.on_fullscreen_sample(false), Some(false));
    }

    #[test]
    fn test_compute_drag_restore_bounds_anchors_cursor_and_shrinks_full_normal_rect() {
        let mid = compute_drag_restore_bounds(
            960,
            18,
            (0, 0, 1920, 1032),
            (0, 0, 1920, 1032),
            (1360, 820),
            (1024, 640),
        );
        assert_eq!(mid.width, 1360);
        assert_eq!(mid.height, 820);
        assert_eq!(mid.x, 960 - 680);
        assert_eq!(mid.y, 0);

        // When saved normal rect covers the whole monitor, shrink smoothly below screen bounds.
        let shrunk = compute_drag_restore_bounds(
            1800,
            24,
            (0, 0, 1920, 1040),
            (0, 0, 1920, 1040),
            (1920, 1040),
            (1024, 640),
        );
        assert!(shrunk.width < 1920 && shrunk.width >= 1024);
        assert!(shrunk.height < 1040 && shrunk.height >= 640);
        assert!(shrunk.x + shrunk.width >= 1800);
        assert!(shrunk.y >= 0);
    }

    #[test]
    fn test_compute_drag_restore_bounds_respects_150_percent_dpi_min_bounds() {
        let min_phys = scale_logical_min_size(1024, 640, 1.5);
        assert_eq!(min_phys, (1536, 960));

        let restored = compute_drag_restore_bounds(
            1440,
            24,
            (0, 0, 2880, 1560),
            (0, 0, 2880, 1560),
            (1024, 640),
            min_phys,
        );
        assert_eq!(restored.width, 1536);
        assert_eq!(restored.height, 960);
    }

    #[test]
    fn test_prepare_external_subtitle_load_size_limit_errors_and_visibility() {
        use epilod_core::subtitle_sync::SubtitleEncodingHint;
        use windows_app::{
            build_add_subtitle_cmds, prepare_external_subtitle_load, MAX_SUBTITLE_FILE_BYTES,
        };
        let dir = std::env::temp_dir().join(format!("epilod_sub_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);

        // 1. Oversized subtitle (> 32 MiB) is rejected before reading
        let big_path = dir.join("huge.srt");
        {
            let f = std::fs::File::create(&big_path).unwrap();
            f.set_len(MAX_SUBTITLE_FILE_BYTES + 1).unwrap();
        }
        let err = prepare_external_subtitle_load(
            big_path.to_str().unwrap(),
            epilod_core::validation::LocalPathOptions::default(),
            SubtitleEncodingHint::Auto,
            None,
            false,
        )
        .unwrap_err();
        assert!(err.contains("32 MiB"));

        // 2. Unreadable / missing subtitle returns explicit error (no silent fallback)
        let missing_path = dir.join("missing.srt");
        assert!(prepare_external_subtitle_load(
            missing_path.to_str().unwrap(),
            epilod_core::validation::LocalPathOptions::default(),
            SubtitleEncodingHint::Auto,
            None,
            false,
        )
        .is_err());

        // 3. Valid UTF-8 subtitle succeeds and build_add_subtitle_cmds restores sub-visibility=true
        let ok_path = dir.join("valid.srt");
        std::fs::write(&ok_path, "1\n00:00:01,000 --> 00:00:02,000\nHello\n").unwrap();
        let (loaded, _title) = prepare_external_subtitle_load(
            ok_path.to_str().unwrap(),
            epilod_core::validation::LocalPathOptions::default(),
            SubtitleEncodingHint::Auto,
            Some("English"),
            false,
        )
        .unwrap();
        let cmds = build_add_subtitle_cmds(10, 11, &loaded, Some("English"));
        assert!(cmds[0].contains("sub-add"));
        assert!(cmds[1].contains("sub-visibility") && cmds[1].contains("true"));

        // 4. .idx/.sup bypass text transcode and also get sub-visibility=true
        let idx_path = dir.join("movie.idx");
        std::fs::write(&idx_path, b"idx").unwrap();
        let (idx_loaded, _) = prepare_external_subtitle_load(
            idx_path.to_str().unwrap(),
            epilod_core::validation::LocalPathOptions::default(),
            SubtitleEncodingHint::Auto,
            None,
            false,
        )
        .unwrap();
        assert_eq!(idx_loaded, idx_path.to_string_lossy());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_read_bounded_subtitle_exact_limit_overflow_growth_and_io_errors() {
        use std::io::Read;
        use windows_app::{
            read_bounded_from_reader, read_bounded_subtitle_file, SHARED_SUBTITLE_TOO_LARGE_MSG,
            SUBTITLE_TOO_LARGE_MSG,
        };

        // 1. Exactly at limit is accepted
        let exact = [b'a'; 16];
        let out = read_bounded_from_reader(&exact[..], 16, SUBTITLE_TOO_LARGE_MSG).unwrap();
        assert_eq!(out.len(), 16);

        // 2. One byte above limit is rejected with exact message
        let over = [b'a'; 17];
        let err =
            read_bounded_from_reader(&over[..], 16, SHARED_SUBTITLE_TOO_LARGE_MSG).unwrap_err();
        assert_eq!(err, SHARED_SUBTITLE_TOO_LARGE_MSG);

        // 3. Simulated post-open growing stream: Read::take stops at max_bytes + 1 without reading unboundedly
        struct CountingGrowingReader {
            reads: usize,
            total_bytes_pulled: usize,
        }
        impl Read for CountingGrowingReader {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                self.reads += 1;
                let n = buf.len().min(64);
                buf[..n].fill(b'x');
                self.total_bytes_pulled += n;
                Ok(n)
            }
        }
        let mut growing = CountingGrowingReader {
            reads: 0,
            total_bytes_pulled: 0,
        };
        let err_grow =
            read_bounded_from_reader(&mut growing, 128, SUBTITLE_TOO_LARGE_MSG).unwrap_err();
        assert_eq!(err_grow, SUBTITLE_TOO_LARGE_MSG);
        assert!(growing.total_bytes_pulled <= 129);

        // 4. u64::MAX does not overflow saturating_add(1)
        let small = b"hi";
        assert_eq!(
            read_bounded_from_reader(&small[..], u64::MAX, SUBTITLE_TOO_LARGE_MSG).unwrap(),
            b"hi"
        );

        // 5. Read error from reader propagates explicitly
        struct FailingReader;
        impl Read for FailingReader {
            fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "locked",
                ))
            }
        }
        let err_read =
            read_bounded_from_reader(FailingReader, 128, SUBTITLE_TOO_LARGE_MSG).unwrap_err();
        assert!(err_read.contains("Failed reading subtitle file"));

        // 6. File-open error on missing file propagates explicitly
        let missing = std::env::temp_dir().join("epilod_nonexistent_bounded_sub_12345.srt");
        let err_open =
            read_bounded_subtitle_file(&missing, 128, SUBTITLE_TOO_LARGE_MSG).unwrap_err();
        assert!(err_open.contains("Failed reading subtitle file"));
    }

    #[cfg(windows)]
    #[test]
    fn webview_navigation_guard_blocks_external_origins() {
        let allowed = [
            "tauri://localhost/index.html",
            "https://tauri.localhost/",
            "http://tauri.localhost/toast.html",
            "about:blank",
        ];
        for raw in allowed {
            let url = tauri::Url::parse(raw).unwrap();
            assert!(
                super::windows_app::is_allowed_webview_navigation_url(&url),
                "expected allowed URL: {raw}"
            );
        }
        let blocked = [
            "https://evil.example.com/",
            "http://example.com/phish",
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "https://tauri.localhost.evil.com/",
        ];
        for raw in blocked {
            let url = tauri::Url::parse(raw).unwrap();
            assert!(
                !super::windows_app::is_allowed_webview_navigation_url(&url),
                "expected blocked URL: {raw}"
            );
        }
    }
}
