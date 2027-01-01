#![cfg(windows)]

pub mod hwnd;
pub mod ipc;
pub mod process;

use epilod_core::mpv_ipc::{
    screenshot_to_file_cmd, seek_absolute_cmd, seek_keyframes_cmd, set_pause_cmd,
    PendingSeekTracker,
};
use epilod_core::syncplay::PlayerSnapshot;
use hwnd::{
    apply_child_hwnd_size, capture_child_backdrop_rgba, create_child_hwnd, destroy_child_hwnd,
    is_child_window_alive, mark_child_closing_and_hide, nudge_child_hwnd_redraw, resize_child_hwnd,
    set_child_visible, PendingResize, PhysicalRect,
};
use ipc::PendingReplyMap;
use process::{resolve_fonts_dir, resolve_mpv_exe, spawn_mpv};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::process::Child;
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};

static MPV_PIPE_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SyncLoadIdentity {
    pub load_gen: u64,
    pub frontend_gen: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncPauseApplyResult {
    StaleRejected,
    Deferred,
    Sent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvSurfaceState {
    pub running: bool,
    pub has_media: bool,
    pub ui_visible: bool,
    pub surface_visible: bool,
}

pub struct MpvRuntime {
    pub session_id: u64,
    pub app: AppHandle,
    pub parent_hwnd: isize,
    pub hwnd: isize,
    pub child: Child,
    pub tx: mpsc::Sender<String>,
    pub last_rect: Option<PhysicalRect>,
    pub capture_cancel: Arc<AtomicBool>,
}

#[derive(Debug, Default, Clone, Copy)]
pub struct DeferredLoadState {
    pub loading: bool,
    pub seek_secs: Option<f64>,
    pub pause: Option<bool>,
}

type VolumeReassertCallback = Arc<Mutex<Option<Arc<dyn Fn() + Send + Sync>>>>;

fn should_recycle_runtime(
    exited: bool,
    window_alive: bool,
    tx_closed: bool,
    same_parent: bool,
) -> bool {
    exited || !window_alive || tx_closed || !same_parent
}

#[allow(clippy::too_many_arguments)]
fn reset_session_transient_fields(
    loading_media: &AtomicBool,
    deferred_load: &Mutex<DeferredLoadState>,
    has_media: &AtomicBool,
    vo_warming_up: &AtomicBool,
    vo_configured: &AtomicBool,
    buffering: &AtomicBool,
    vo_nudge_pending: &AtomicBool,
    vo_nudge_in_flight: &AtomicBool,
    last_seek_at: &Mutex<Option<Instant>>,
    pending_seek: &Mutex<PendingSeekTracker>,
    pending_replies: &ipc::PendingReplyMap,
    pending_load_acks: &Mutex<std::collections::VecDeque<(u64, u64)>>,
    load_gen: &AtomicU64,
    bump_load_gen: bool,
) {
    {
        let mut def = deferred_load.lock().unwrap_or_else(|e| e.into_inner());
        *def = DeferredLoadState::default();
        loading_media.store(false, Ordering::SeqCst);
    }
    has_media.store(false, Ordering::SeqCst);
    vo_warming_up.store(false, Ordering::SeqCst);
    vo_configured.store(false, Ordering::SeqCst);
    buffering.store(false, Ordering::Release);
    vo_nudge_pending.store(false, Ordering::SeqCst);
    vo_nudge_in_flight.store(false, Ordering::SeqCst);
    *last_seek_at.lock().unwrap_or_else(|e| e.into_inner()) = None;
    pending_seek
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
    pending_replies
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
    let mut acks = pending_load_acks.lock().unwrap_or_else(|e| e.into_inner());
    acks.clear();
    if bump_load_gen {
        load_gen.fetch_add(1, Ordering::SeqCst);
    }
}

pub struct MpvController {
    runtime: Arc<Mutex<Option<MpvRuntime>>>,
    snapshot: Arc<Mutex<PlayerSnapshot>>,
    loading_media: Arc<AtomicBool>,
    deferred_load: Arc<Mutex<DeferredLoadState>>,
    pending_seek: Arc<Mutex<PendingSeekTracker>>,
    pending_replies: PendingReplyMap,
    client_seek_seq: Arc<AtomicU64>,
    pending_resize: Arc<PendingResize>,
    lifecycle_lock: AsyncMutex<()>,
    load_lock: AsyncMutex<()>,
    next_req_id: Arc<AtomicU64>,
    next_session_id: AtomicU64,
    load_gen: Arc<AtomicU64>,
    pending_load_acks: Arc<Mutex<std::collections::VecDeque<(u64, u64)>>>,
    load_frontend_gens: Arc<Mutex<HashMap<u64, u64>>>,
    shutting_down: Arc<AtomicBool>,
    has_media: Arc<AtomicBool>,
    ui_visible: Arc<AtomicBool>,
    last_app: Arc<Mutex<Option<AppHandle>>>,
    capture_busy: Arc<AtomicBool>,
    backdrop_scratch: Arc<Mutex<Option<hwnd::BackdropCaptureScratch>>>,
    freeze_capture_busy: Arc<AtomicBool>,
    vo_warming_up: Arc<AtomicBool>,
    vo_configured: Arc<AtomicBool>,
    vo_nudge_pending: Arc<AtomicBool>,
    vo_nudge_in_flight: Arc<AtomicBool>,
    buffering: Arc<AtomicBool>,
    seek_lead_ms: Arc<AtomicU64>,
    last_seek_at: Arc<Mutex<Option<Instant>>>,
    volume_reassert_cb: VolumeReassertCallback,
}

impl Default for MpvController {
    fn default() -> Self {
        Self::new()
    }
}

impl MpvController {
    pub fn new() -> Self {
        Self {
            runtime: Arc::new(Mutex::new(None)),
            snapshot: Arc::new(Mutex::new(PlayerSnapshot::default())),
            loading_media: Arc::new(AtomicBool::new(false)),
            deferred_load: Arc::new(Mutex::new(DeferredLoadState::default())),
            pending_seek: Arc::new(Mutex::new(PendingSeekTracker::new())),
            pending_replies: Arc::new(Mutex::new(HashMap::new())),
            client_seek_seq: Arc::new(AtomicU64::new(0)),
            pending_resize: Arc::new(PendingResize::default()),
            lifecycle_lock: AsyncMutex::new(()),
            load_lock: AsyncMutex::new(()),
            next_req_id: Arc::new(AtomicU64::new(100)),
            next_session_id: AtomicU64::new(1),
            load_gen: Arc::new(AtomicU64::new(0)),
            pending_load_acks: Arc::new(Mutex::new(std::collections::VecDeque::new())),
            load_frontend_gens: Arc::new(Mutex::new(HashMap::new())),
            shutting_down: Arc::new(AtomicBool::new(false)),
            has_media: Arc::new(AtomicBool::new(false)),
            ui_visible: Arc::new(AtomicBool::new(true)),
            last_app: Arc::new(Mutex::new(None)),
            capture_busy: Arc::new(AtomicBool::new(false)),
            backdrop_scratch: Arc::new(Mutex::new(None)),
            freeze_capture_busy: Arc::new(AtomicBool::new(false)),
            vo_warming_up: Arc::new(AtomicBool::new(false)),
            vo_configured: Arc::new(AtomicBool::new(false)),
            vo_nudge_pending: Arc::new(AtomicBool::new(false)),
            vo_nudge_in_flight: Arc::new(AtomicBool::new(false)),
            buffering: Arc::new(AtomicBool::new(false)),
            seek_lead_ms: Arc::new(AtomicU64::new(0)),
            last_seek_at: Arc::new(Mutex::new(None)),
            volume_reassert_cb: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn acquire_load_lock(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.load_lock.lock().await
    }

    pub fn set_volume_reassert_callback(&self, cb: Arc<dyn Fn() + Send + Sync>) {
        *self
            .volume_reassert_cb
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(cb);
    }

    pub fn surface_state(&self) -> MpvSurfaceState {
        let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        let running = match guard.as_mut() {
            Some(rt) => {
                let exited = matches!(rt.child.try_wait(), Ok(Some(_)));
                !exited
                    && !self.shutting_down.load(Ordering::SeqCst)
                    && is_child_window_alive(rt.hwnd)
            }
            None => false,
        };
        drop(guard);
        let has_media = running && self.has_media.load(Ordering::SeqCst);
        let ui_visible = self.ui_visible.load(Ordering::SeqCst);
        MpvSurfaceState {
            running,
            has_media,
            ui_visible,
            surface_visible: running && has_media && ui_visible,
        }
    }

    fn emit_surface_state_with(&self, app: &AppHandle) {
        let state = self.surface_state();
        let _ = app.emit("mpv://surface-state", state);
    }

    fn emit_surface_state_best_effort(&self) {
        let app = self
            .last_app
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(app_handle) = app {
            self.emit_surface_state_with(&app_handle);
        }
    }

    pub fn next_request_id(&self) -> u64 {
        self.next_req_id.fetch_add(1, Ordering::Relaxed)
    }

    pub fn next_request_id_range(&self, count: u64) -> u64 {
        self.next_req_id.fetch_add(count, Ordering::Relaxed)
    }

    pub fn snapshot(&self) -> PlayerSnapshot {
        *self.snapshot.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn current_load_gen(&self) -> u64 {
        self.load_gen.load(Ordering::SeqCst)
    }

    pub fn current_load_identity(&self) -> SyncLoadIdentity {
        let _acks = self
            .pending_load_acks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let load_gen = self.load_gen.load(Ordering::SeqCst);
        let frontend_gen = self
            .load_frontend_gens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&load_gen)
            .copied();
        SyncLoadIdentity {
            load_gen,
            frontend_gen,
        }
    }

    pub fn try_note_or_queue_sync_pause(
        &self,
        paused: bool,
        origin: SyncLoadIdentity,
    ) -> SyncPauseApplyResult {
        let _acks = self
            .pending_load_acks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if self.load_gen.load(Ordering::SeqCst) != origin.load_gen {
            return SyncPauseApplyResult::StaleRejected;
        }
        {
            let mut def = self.deferred_load.lock().unwrap_or_else(|e| e.into_inner());
            if def.loading {
                def.pause = Some(paused);
                return SyncPauseApplyResult::Deferred;
            }
        }
        let req = self.next_request_id();
        if self.send_command(set_pause_cmd(req, paused)).is_err() {
            return SyncPauseApplyResult::StaleRejected;
        }
        SyncPauseApplyResult::Sent
    }

    pub fn apply_sync_pause_for_identity(
        &self,
        app: &AppHandle,
        paused: bool,
        origin: SyncLoadIdentity,
    ) -> bool {
        match self.try_note_or_queue_sync_pause(paused, origin) {
            SyncPauseApplyResult::StaleRejected => false,
            SyncPauseApplyResult::Deferred => true,
            SyncPauseApplyResult::Sent => {
                let _ = app.emit(
                    "mpv://paused",
                    serde_json::json!({
                        "paused": paused,
                        "source": "sync",
                        "loadGen": origin.load_gen,
                        "frontendGen": origin.frontend_gen,
                    }),
                );
                true
            }
        }
    }

    pub fn emit_sync_paused_for_identity(
        &self,
        app: &AppHandle,
        paused: bool,
        origin: SyncLoadIdentity,
    ) -> bool {
        if self.load_gen.load(Ordering::SeqCst) != origin.load_gen {
            return false;
        }
        let _ = app.emit(
            "mpv://paused",
            serde_json::json!({
                "paused": paused,
                "source": "sync",
                "loadGen": origin.load_gen,
                "frontendGen": origin.frontend_gen,
            }),
        );
        true
    }

    pub fn emit_sync_paused(&self, app: &AppHandle, paused: bool) {
        let origin = self.current_load_identity();
        let _ = self.emit_sync_paused_for_identity(app, paused, origin);
    }

    pub fn prepare_for_load(&self) {
        let _ = self.prepare_for_load_with_req(None);
    }

    pub fn prepare_for_load_with_req(&self, load_req_id: Option<u64>) -> u64 {
        self.prepare_for_load_with_req_and_frontend_gen(load_req_id, None)
    }

    pub fn prepare_for_load_with_req_and_frontend_gen(
        &self,
        load_req_id: Option<u64>,
        frontend_gen: Option<u64>,
    ) -> u64 {
        let gen = {
            let mut acks = self
                .pending_load_acks
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let gen = self.load_gen.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(req_id) = load_req_id {
                acks.push_back((req_id, gen));
            }
            if let Some(fg) = frontend_gen {
                let mut fgs = self
                    .load_frontend_gens
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if fgs.len() >= 64 {
                    let min_key = fgs.keys().copied().min();
                    if let Some(k) = min_key {
                        fgs.remove(&k);
                    }
                }
                fgs.insert(gen, fg);
            }
            gen
        };
        self.vo_warming_up.store(false, Ordering::SeqCst);
        self.vo_configured.store(false, Ordering::SeqCst);
        self.vo_nudge_pending.store(true, Ordering::SeqCst);
        {
            let mut def = self.deferred_load.lock().unwrap_or_else(|e| e.into_inner());
            *def = DeferredLoadState {
                loading: true,
                seek_secs: None,
                pause: None,
            };
            self.loading_media.store(true, Ordering::SeqCst);
        }
        self.pending_seek
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.pending_replies
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        *self.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = PlayerSnapshot {
            position: 0.0,
            paused: true,
        };
        gen
    }

    pub fn cancel_pending_load_req(&self, load_req_id: u64) {
        self.pending_load_acks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|(id, _)| *id != load_req_id);
    }

    pub fn clear_loading_flag(&self) {
        let mut def = self.deferred_load.lock().unwrap_or_else(|e| e.into_inner());
        *def = DeferredLoadState::default();
        self.loading_media.store(false, Ordering::SeqCst);
        self.vo_warming_up.store(false, Ordering::SeqCst);
    }

    pub fn is_loading_media(&self) -> bool {
        self.loading_media.load(Ordering::SeqCst)
    }

    pub fn is_buffering(&self) -> bool {
        self.buffering.load(Ordering::Acquire)
    }

    pub fn seek_lead_secs(&self) -> f64 {
        (self.seek_lead_ms.load(Ordering::Acquire) as f64) / 1000.0
    }

    /// Records the target seek position and returns `true` when deferred until `file-loaded`.
    pub fn note_seek_target(&self, target_secs: f64) -> bool {
        let safe = if target_secs.is_finite() && target_secs >= 0.0 {
            target_secs
        } else {
            0.0
        };
        let deferred = {
            let mut def = self.deferred_load.lock().unwrap_or_else(|e| e.into_inner());
            if def.loading {
                def.seek_secs = Some(safe);
                true
            } else {
                false
            }
        };
        if !deferred {
            self.pending_seek
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .note_dispatched_seek(safe, None, Instant::now());
        }
        self.snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .position = safe;
        deferred
    }

    pub fn is_seeking(&self) -> bool {
        self.pending_seek
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_seeking_at(Instant::now())
    }

    pub fn note_client_seek_seq(&self, client_seek_seq: Option<u64>) {
        if let Some(seq) = client_seek_seq {
            self.client_seek_seq.fetch_max(seq, Ordering::SeqCst);
        }
    }

    pub fn seed_snapshot_position(&self, position: f64) {
        if position.is_finite() && position >= 0.0 {
            self.snapshot
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .position = position;
        }
    }

    /// Dispatches a tracked seek command (deferring exact seeks cleanly if media is still loading)
    /// and rolls back pending seek state if command submission fails.
    pub fn dispatch_seek(
        &self,
        target_secs: f64,
        preview: bool,
        client_seek_seq: Option<u64>,
    ) -> Result<(), String> {
        let safe = if target_secs.is_finite() && target_secs >= 0.0 {
            target_secs
        } else {
            0.0
        };
        {
            let mut def = self.deferred_load.lock().unwrap_or_else(|e| e.into_inner());
            if def.loading {
                if !preview {
                    def.seek_secs = Some(safe);
                    self.snapshot
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .position = safe;
                }
                if let Some(seq) = client_seek_seq {
                    self.client_seek_seq.fetch_max(seq, Ordering::SeqCst);
                }
                return Ok(());
            }
        }
        let req = self.next_request_id();
        self.pending_seek
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .note_dispatched_seek(safe, Some(req), Instant::now());
        if !preview {
            *self.last_seek_at.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
        }
        self.snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .position = safe;
        let cmd = if preview {
            seek_keyframes_cmd(req, safe)
        } else {
            seek_absolute_cmd(req, safe)
        };
        if let Err(err) = self.send_command(cmd) {
            self.pending_seek
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .on_reply_error(req);
            return Err(err);
        }
        if let Some(seq) = client_seek_seq {
            self.client_seek_seq.fetch_max(seq, Ordering::SeqCst);
        }
        Ok(())
    }

    /// Records desired pause state and returns `true` when deferred until `file-loaded`.
    pub fn note_paused(&self, paused: bool) -> bool {
        let deferred = {
            let mut def = self.deferred_load.lock().unwrap_or_else(|e| e.into_inner());
            if def.loading {
                def.pause = Some(paused);
                true
            } else {
                false
            }
        };
        self.snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .paused = paused;
        deferred
    }

    pub async fn start(
        &self,
        app: &AppHandle,
        parent_hwnd: isize,
        rect: PhysicalRect,
    ) -> Result<(), String> {
        let _lifecycle = self.lifecycle_lock.lock().await;
        {
            let mut last = self.last_app.lock().unwrap_or_else(|e| e.into_inner());
            *last = Some(app.clone());
        }

        let stale_runtime = {
            let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            let should_recycle = match guard.as_mut() {
                Some(rt) => {
                    let exited = matches!(rt.child.try_wait(), Ok(Some(_)));
                    let alive = is_child_window_alive(rt.hwnd);
                    should_recycle_runtime(
                        exited,
                        alive,
                        rt.tx.is_closed(),
                        rt.parent_hwnd == parent_hwnd,
                    )
                }
                None => false,
            };
            if should_recycle {
                guard.take()
            } else {
                None
            }
        };

        if let Some(mut stale) = stale_runtime {
            stale.capture_cancel.store(true, Ordering::Release);
            mark_child_closing_and_hide(&stale.app, stale.hwnd);
            drop(stale.tx);
            let _ = stale.child.start_kill();
            let _ = tokio::time::timeout(Duration::from_millis(250), stale.child.wait()).await;
            let scratch_drain = Arc::clone(&self.backdrop_scratch);
            let _ = tokio::task::spawn_blocking(move || {
                let mut guard = scratch_drain.lock().unwrap_or_else(|e| e.into_inner());
                *guard = None;
            })
            .await;
            destroy_child_hwnd(&stale.app, stale.hwnd);
            self.has_media.store(false, Ordering::SeqCst);
            self.clear_loading_flag();
        }

        {
            let guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            if guard.is_some() {
                drop(guard);
                let _ = self.resize(rect, true);
                self.emit_surface_state_with(app);
                return Ok(());
            }
        }

        self.shutting_down.store(false, Ordering::SeqCst);
        self.pending_resize.cancel();
        reset_session_transient_fields(
            &self.loading_media,
            &self.deferred_load,
            &self.has_media,
            &self.vo_warming_up,
            &self.vo_configured,
            &self.buffering,
            &self.vo_nudge_pending,
            &self.vo_nudge_in_flight,
            &self.last_seek_at,
            &self.pending_seek,
            &self.pending_replies,
            &self.pending_load_acks,
            &self.load_gen,
            true,
        );

        let app_for_paths = app.clone();
        let (mpv_exe, fonts_dir) = tokio::task::spawn_blocking(move || {
            let exe = resolve_mpv_exe(&app_for_paths)?;
            let fonts = resolve_fonts_dir(&app_for_paths);
            Ok::<_, String>((exe, fonts))
        })
        .await
        .map_err(|e| format!("Failed resolving mpv paths: {e}"))??;

        let child_hwnd = create_child_hwnd(parent_hwnd, rect, app.clone())?;
        let seq = MPV_PIPE_SEQ.fetch_add(1, Ordering::Relaxed);
        let mut pipe_rand = [0u8; 8];
        epilod_core::p2p::fill_random_bytes(&mut pipe_rand);
        let pipe_name = format!(
            "epilod-mpv-{}-{seq}-{:016x}",
            std::process::id(),
            u64::from_le_bytes(pipe_rand)
        );
        let session_id = self.next_session_id.fetch_add(1, Ordering::Relaxed);

        let (child, stderr_tail) = match spawn_mpv(
            &mpv_exe,
            child_hwnd as u64,
            &pipe_name,
            fonts_dir.as_deref(),
        ) {
            Ok(res) => res,
            Err(e) => {
                destroy_child_hwnd(app, child_hwnd);
                return Err(e);
            }
        };

        let (tx, rx) = mpsc::channel::<String>(256);
        let cmd_tx_ipc = tx.clone();

        // Fix 15: Only cache last_rect if viewport dimensions are non-zero (not minimized).
        let cached_rect = if rect.width > 0 && rect.height > 0 {
            Some(rect)
        } else {
            None
        };

        {
            let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some(MpvRuntime {
                session_id,
                app: app.clone(),
                parent_hwnd,
                hwnd: child_hwnd,
                child,
                tx,
                last_rect: cached_rect,
                capture_cancel: Arc::new(AtomicBool::new(false)),
            });
        }
        if self.has_media.load(Ordering::SeqCst) && self.ui_visible.load(Ordering::SeqCst) {
            set_child_visible(app, child_hwnd, true);
        }
        self.emit_surface_state_with(app);

        let app_clone = app.clone();
        let runtime_clone = Arc::clone(&self.runtime);
        let runtime_for_probe = Arc::clone(&self.runtime);
        let snap_clone = Arc::clone(&self.snapshot);
        let loading_clone = Arc::clone(&self.loading_media);
        let deferred_load_clone = Arc::clone(&self.deferred_load);
        let pending_seek_clone = Arc::clone(&self.pending_seek);
        let pending_replies_clone = Arc::clone(&self.pending_replies);
        let client_seek_seq_clone = Arc::clone(&self.client_seek_seq);
        let pending_resize_clone = Arc::clone(&self.pending_resize);
        let shutdown_flag = Arc::clone(&self.shutting_down);
        let has_media_clone = Arc::clone(&self.has_media);
        let ui_visible_clone = Arc::clone(&self.ui_visible);
        let volume_reassert_clone = Arc::clone(&self.volume_reassert_cb);
        let runtime_for_file_loaded = Arc::clone(&self.runtime);
        let has_media_for_file_loaded = Arc::clone(&self.has_media);
        let loading_media_for_file_loaded = Arc::clone(&self.loading_media);
        let ui_visible_for_file_loaded = Arc::clone(&self.ui_visible);
        let pending_resize_for_file_loaded = Arc::clone(&self.pending_resize);
        let vo_nudge_pending_for_file_loaded = Arc::clone(&self.vo_nudge_pending);
        let vo_warming_up_for_file_loaded = Arc::clone(&self.vo_warming_up);
        let vo_configured_for_file_loaded = Arc::clone(&self.vo_configured);
        let vo_nudge_in_flight_for_file_loaded = Arc::clone(&self.vo_nudge_in_flight);
        let load_gen_for_file_loaded = Arc::clone(&self.load_gen);
        let buffering_for_file_loaded = Arc::clone(&self.buffering);
        let app_for_file_loaded = app.clone();
        let file_loaded_cb: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            let expected_load_gen = load_gen_for_file_loaded.load(Ordering::SeqCst);
            let ui_vis = ui_visible_for_file_loaded.load(Ordering::SeqCst);
            let mut running = false;
            if let Ok(mut guard) = runtime_for_file_loaded.lock() {
                if let Some(ref mut rt) = *guard {
                    if rt.session_id == session_id {
                        running = !matches!(rt.child.try_wait(), Ok(Some(_)))
                            && is_child_window_alive(rt.hwnd);
                        if !has_media_for_file_loaded.load(Ordering::SeqCst) {
                            vo_warming_up_for_file_loaded.store(true, Ordering::SeqCst);
                        }
                        // Keep the child HWND visible behind the still-opaque WebView2 canvas
                        // so mpv's vo configures and paints frame #1 before we punch out WebView2.
                        set_child_visible(&rt.app, rt.hwnd, ui_vis);
                        if let Some(r) = rt.last_rect {
                            if r.width > 0 && r.height > 0 {
                                resize_child_hwnd(
                                    &rt.app,
                                    rt.hwnd,
                                    r,
                                    &pending_resize_for_file_loaded,
                                );
                            }
                        }
                    }
                }
            }
            let has_media = running && has_media_for_file_loaded.load(Ordering::SeqCst);
            let _ = app_for_file_loaded.emit(
                "mpv://surface-state",
                MpvSurfaceState {
                    running,
                    has_media,
                    ui_visible: ui_vis,
                    surface_visible: running && has_media && ui_vis,
                },
            );

            // Fallback reveal if PlaybackRestart fires before FileLoaded or is suppressed on a paused load.
            let app_fb = app_for_file_loaded.clone();
            let runtime_fb = Arc::clone(&runtime_for_file_loaded);
            let has_media_fb = Arc::clone(&has_media_for_file_loaded);
            let loading_fb = Arc::clone(&loading_media_for_file_loaded);
            let ui_visible_fb = Arc::clone(&ui_visible_for_file_loaded);
            let vo_nudge_fb = Arc::clone(&vo_nudge_pending_for_file_loaded);
            let vo_nudge_in_flight_fb = Arc::clone(&vo_nudge_in_flight_for_file_loaded);
            let load_gen_fb = Arc::clone(&load_gen_for_file_loaded);
            let vo_warming_up_fb = Arc::clone(&vo_warming_up_for_file_loaded);
            let vo_configured_fb = Arc::clone(&vo_configured_for_file_loaded);
            let buffering_fb = Arc::clone(&buffering_for_file_loaded);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(350)).await;
                if load_gen_fb.load(Ordering::SeqCst) != expected_load_gen
                    || loading_fb.load(Ordering::SeqCst)
                    || has_media_fb.load(Ordering::SeqCst)
                    || buffering_fb.load(Ordering::Acquire)
                    || !vo_configured_fb.load(Ordering::Acquire)
                {
                    return;
                }
                let ui_vis_now = ui_visible_fb.load(Ordering::SeqCst);
                let mut running_now = false;
                let mut nudge_target: Option<(AppHandle, isize, PhysicalRect)> = None;
                if let Ok(mut guard) = runtime_fb.lock() {
                    if let Some(ref mut rt) = *guard {
                        if rt.session_id == session_id {
                            running_now = !matches!(rt.child.try_wait(), Ok(Some(_)))
                                && is_child_window_alive(rt.hwnd);
                            if running_now && !loading_fb.load(Ordering::SeqCst) {
                                has_media_fb.store(true, Ordering::SeqCst);
                                vo_warming_up_fb.store(false, Ordering::SeqCst);
                                set_child_visible(&rt.app, rt.hwnd, ui_vis_now);
                                if ui_vis_now
                                    && vo_nudge_fb.swap(false, Ordering::AcqRel)
                                    && vo_nudge_in_flight_fb
                                        .compare_exchange(
                                            false,
                                            true,
                                            Ordering::AcqRel,
                                            Ordering::Acquire,
                                        )
                                        .is_ok()
                                {
                                    nudge_target = rt
                                        .last_rect
                                        .filter(|r| r.width > 1 && r.height > 1)
                                        .map(|r| (rt.app.clone(), rt.hwnd, r));
                                    if nudge_target.is_none() {
                                        vo_nudge_in_flight_fb.store(false, Ordering::Release);
                                    }
                                }
                            }
                        }
                    }
                }
                let has_media_now = running_now && has_media_fb.load(Ordering::SeqCst);
                let _ = app_fb.emit(
                    "mpv://surface-state",
                    MpvSurfaceState {
                        running: running_now,
                        has_media: has_media_now,
                        ui_visible: ui_vis_now,
                        surface_visible: running_now && has_media_now && ui_vis_now,
                    },
                );
                if let Some((app_handle, hwnd, r)) = nudge_target {
                    struct FallbackInFlightReset(Arc<AtomicBool>);
                    impl Drop for FallbackInFlightReset {
                        fn drop(&mut self) {
                            self.0.store(false, Ordering::Release);
                        }
                    }
                    let _reset = FallbackInFlightReset(vo_nudge_in_flight_fb);
                    nudge_child_hwnd_redraw(&app_handle, hwnd, r);
                    tokio::time::sleep(Duration::from_millis(30)).await;
                    if load_gen_fb.load(Ordering::SeqCst) != expected_load_gen {
                        return;
                    }
                    if let Ok(guard) = runtime_fb.lock() {
                        if let Some(ref rt2) = *guard {
                            if rt2.session_id == session_id {
                                if let Some(latest_r) = rt2.last_rect {
                                    apply_child_hwnd_size(&rt2.app, rt2.hwnd, latest_r);
                                }
                            }
                        }
                    }
                }
            });
        });
        let app_for_vo_ready = app.clone();
        let runtime_for_vo_ready = Arc::clone(&self.runtime);
        let has_media_for_vo_ready = Arc::clone(&self.has_media);
        let loading_media_for_vo_ready = Arc::clone(&self.loading_media);
        let ui_visible_for_vo_ready = Arc::clone(&self.ui_visible);
        let vo_nudge_pending_cb = Arc::clone(&self.vo_nudge_pending);
        let vo_nudge_in_flight_cb = Arc::clone(&self.vo_nudge_in_flight);
        let vo_warming_up_for_vo_ready = Arc::clone(&self.vo_warming_up);
        let vo_configured_for_vo_ready = Arc::clone(&self.vo_configured);
        let buffering_for_vo_ready = Arc::clone(&self.buffering);
        let vo_ready_cb: Arc<dyn Fn(bool) + Send + Sync> = Arc::new(move |is_playback_restart| {
            vo_configured_for_vo_ready.store(true, Ordering::SeqCst);
            if !has_media_for_vo_ready.load(Ordering::SeqCst)
                && !loading_media_for_vo_ready.load(Ordering::SeqCst)
                && !buffering_for_vo_ready.load(Ordering::Acquire)
            {
                let app_reveal = app_for_vo_ready.clone();
                let runtime_reveal = Arc::clone(&runtime_for_vo_ready);
                let has_media_reveal = Arc::clone(&has_media_for_vo_ready);
                let loading_media_reveal = Arc::clone(&loading_media_for_vo_ready);
                let ui_visible_reveal = Arc::clone(&ui_visible_for_vo_ready);
                let vo_warming_up_reveal = Arc::clone(&vo_warming_up_for_vo_ready);
                let vo_nudge_pending_reveal = Arc::clone(&vo_nudge_pending_cb);
                let vo_nudge_in_flight_reveal = Arc::clone(&vo_nudge_in_flight_cb);
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(60)).await;
                    if loading_media_reveal.load(Ordering::SeqCst) {
                        return;
                    }
                    let ui_vis = ui_visible_reveal.load(Ordering::SeqCst);
                    let mut running = false;
                    let mut reveal_nudge_target: Option<(AppHandle, isize, PhysicalRect)> = None;
                    if let Ok(mut guard) = runtime_reveal.lock() {
                        if let Some(ref mut rt) = *guard {
                            if rt.session_id == session_id {
                                running = !matches!(rt.child.try_wait(), Ok(Some(_)))
                                    && is_child_window_alive(rt.hwnd);
                                if running && !loading_media_reveal.load(Ordering::SeqCst) {
                                    has_media_reveal.store(true, Ordering::SeqCst);
                                    vo_warming_up_reveal.store(false, Ordering::SeqCst);
                                    set_child_visible(&rt.app, rt.hwnd, ui_vis);
                                    if ui_vis
                                        && vo_nudge_pending_reveal.swap(false, Ordering::AcqRel)
                                        && vo_nudge_in_flight_reveal
                                            .compare_exchange(
                                                false,
                                                true,
                                                Ordering::AcqRel,
                                                Ordering::Acquire,
                                            )
                                            .is_ok()
                                    {
                                        reveal_nudge_target = rt
                                            .last_rect
                                            .filter(|r| r.width > 1 && r.height > 1)
                                            .map(|r| (rt.app.clone(), rt.hwnd, r));
                                        if reveal_nudge_target.is_none() {
                                            vo_nudge_in_flight_reveal
                                                .store(false, Ordering::Release);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    let has_media = running && has_media_reveal.load(Ordering::SeqCst);
                    let _ = app_reveal.emit(
                        "mpv://surface-state",
                        MpvSurfaceState {
                            running,
                            has_media,
                            ui_visible: ui_vis,
                            surface_visible: running && has_media && ui_vis,
                        },
                    );
                    if let Some((app_handle, hwnd, r)) = reveal_nudge_target {
                        struct RevealInFlightReset(Arc<AtomicBool>);
                        impl Drop for RevealInFlightReset {
                            fn drop(&mut self) {
                                self.0.store(false, Ordering::Release);
                            }
                        }
                        let _reset = RevealInFlightReset(vo_nudge_in_flight_reveal);
                        nudge_child_hwnd_redraw(&app_handle, hwnd, r);
                        tokio::time::sleep(Duration::from_millis(30)).await;
                        if let Ok(guard) = runtime_reveal.lock() {
                            if let Some(ref rt2) = *guard {
                                if rt2.session_id == session_id {
                                    if let Some(latest_r) = rt2.last_rect {
                                        apply_child_hwnd_size(&rt2.app, rt2.hwnd, latest_r);
                                    }
                                }
                            }
                        }
                    }
                });
            }
            let has_media_now = has_media_for_vo_ready.load(Ordering::Acquire);
            let should_nudge = if is_playback_restart {
                has_media_now && vo_nudge_pending_cb.swap(false, Ordering::AcqRel)
            } else {
                has_media_now && vo_nudge_pending_cb.load(Ordering::Acquire)
            };
            if !should_nudge {
                return;
            }
            if vo_nudge_in_flight_cb
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
            {
                return;
            }
            let runtime_nudge = Arc::clone(&runtime_for_vo_ready);
            let has_media_nudge = Arc::clone(&has_media_for_vo_ready);
            let ui_visible_nudge = Arc::clone(&ui_visible_for_vo_ready);
            let in_flight_reset = Arc::clone(&vo_nudge_in_flight_cb);
            let initial_delay_ms = if is_playback_restart { 20 } else { 40 };
            tokio::spawn(async move {
                struct InFlightReset(Arc<AtomicBool>);
                impl Drop for InFlightReset {
                    fn drop(&mut self) {
                        self.0.store(false, Ordering::Release);
                    }
                }
                let _reset = InFlightReset(in_flight_reset);
                tokio::time::sleep(Duration::from_millis(initial_delay_ms)).await;
                let effective = has_media_nudge.load(Ordering::Acquire)
                    && ui_visible_nudge.load(Ordering::Acquire);
                if !effective {
                    return;
                }
                let nudge_target = {
                    let Ok(guard) = runtime_nudge.lock() else {
                        return;
                    };
                    let Some(ref rt) = *guard else {
                        return;
                    };
                    if rt.session_id != session_id {
                        return;
                    }
                    rt.last_rect
                        .filter(|r| r.width > 1 && r.height > 1)
                        .map(|r| (rt.app.clone(), rt.hwnd, r))
                };
                if let Some((app_handle, hwnd, r)) = nudge_target {
                    nudge_child_hwnd_redraw(&app_handle, hwnd, r);
                    tokio::time::sleep(Duration::from_millis(30)).await;
                    if let Ok(guard) = runtime_nudge.lock() {
                        if let Some(ref rt2) = *guard {
                            if rt2.session_id == session_id {
                                if let Some(latest_r) = rt2.last_rect {
                                    apply_child_hwnd_size(&rt2.app, rt2.hwnd, latest_r);
                                }
                            }
                        }
                    }
                }
            });
        });
        let buffering_for_ipc = Arc::clone(&self.buffering);
        let buffering_for_exit = Arc::clone(&self.buffering);
        let vo_warming_up_for_exit = Arc::clone(&self.vo_warming_up);
        let vo_configured_for_exit = Arc::clone(&self.vo_configured);
        let vo_nudge_pending_for_exit = Arc::clone(&self.vo_nudge_pending);
        let vo_nudge_in_flight_for_exit = Arc::clone(&self.vo_nudge_in_flight);
        let seek_lead_for_ipc = Arc::clone(&self.seek_lead_ms);
        let last_seek_for_ipc = Arc::clone(&self.last_seek_at);
        let last_seek_for_exit = Arc::clone(&self.last_seek_at);
        let next_req_id_for_ipc = Arc::clone(&self.next_req_id);
        let load_gen_for_ipc = Arc::clone(&self.load_gen);
        let load_gen_for_exit = Arc::clone(&self.load_gen);
        let pending_load_acks_for_ipc = Arc::clone(&self.pending_load_acks);
        let pending_load_acks_for_exit = Arc::clone(&self.pending_load_acks);
        let deferred_load_for_exit = Arc::clone(&self.deferred_load);
        let pending_replies_for_exit = Arc::clone(&self.pending_replies);
        let load_frontend_gens_for_ipc = Arc::clone(&self.load_frontend_gens);
        let load_frontend_gens_for_exit = Arc::clone(&self.load_frontend_gens);
        let backdrop_scratch_for_exit = Arc::clone(&self.backdrop_scratch);
        tokio::spawn(async move {
            let reason = ipc::connect_and_run_ipc(
                pipe_name,
                app_clone.clone(),
                cmd_tx_ipc,
                rx,
                Arc::clone(&snap_clone),
                Arc::clone(&loading_clone),
                Arc::clone(&deferred_load_clone),
                Arc::clone(&pending_seek_clone),
                Arc::clone(&pending_replies_clone),
                Arc::clone(&client_seek_seq_clone),
                next_req_id_for_ipc,
                load_gen_for_ipc,
                pending_load_acks_for_ipc,
                load_frontend_gens_for_ipc,
                Arc::clone(&volume_reassert_clone),
                file_loaded_cb,
                vo_ready_cb,
                buffering_for_ipc,
                seek_lead_for_ipc,
                last_seek_for_ipc,
                move || {
                    if let Ok(mut guard) = runtime_for_probe.try_lock() {
                        if let Some(rt) = guard.as_mut() {
                            if rt.session_id == session_id {
                                if let Ok(Some(status)) = rt.child.try_wait() {
                                    return Some(format!("exit status {status}"));
                                }
                            }
                        }
                    }
                    None
                },
            )
            .await;

            if !shutdown_flag.load(Ordering::SeqCst) {
                let taken = {
                    let mut guard = runtime_clone.lock().unwrap_or_else(|e| e.into_inner());
                    let is_same = guard
                        .as_ref()
                        .map(|rt| rt.session_id == session_id)
                        .unwrap_or(false);
                    if is_same {
                        guard.take()
                    } else {
                        None
                    }
                };
                if let Some(mut rt) = taken {
                    rt.capture_cancel.store(true, Ordering::Release);
                    pending_resize_clone.cancel();
                    mark_child_closing_and_hide(&rt.app, rt.hwnd);
                    drop(rt.tx);
                    let exit_note = match rt.child.try_wait() {
                        Ok(Some(status)) => Some(format!("exit {status}")),
                        _ => None,
                    };
                    let _ = rt.child.start_kill();
                    let _ = tokio::time::timeout(Duration::from_millis(250), rt.child.wait()).await;
                    let scratch_drain = Arc::clone(&backdrop_scratch_for_exit);
                    let _ = tokio::task::spawn_blocking(move || {
                        let mut guard = scratch_drain.lock().unwrap_or_else(|e| e.into_inner());
                        *guard = None;
                    })
                    .await;
                    destroy_child_hwnd(&rt.app, rt.hwnd);
                    reset_session_transient_fields(
                        &loading_clone,
                        &deferred_load_for_exit,
                        &has_media_clone,
                        &vo_warming_up_for_exit,
                        &vo_configured_for_exit,
                        &buffering_for_exit,
                        &vo_nudge_pending_for_exit,
                        &vo_nudge_in_flight_for_exit,
                        &last_seek_for_exit,
                        &pending_seek_clone,
                        &pending_replies_for_exit,
                        &pending_load_acks_for_exit,
                        &load_gen_for_exit,
                        false,
                    );
                    *snap_clone.lock().unwrap_or_else(|e| e.into_inner()) =
                        PlayerSnapshot::default();
                    let _ = app_clone.emit(
                        "mpv://surface-state",
                        MpvSurfaceState {
                            running: false,
                            has_media: false,
                            ui_visible: ui_visible_clone.load(Ordering::SeqCst),
                            surface_visible: false,
                        },
                    );
                    let mut full_msg = reason;
                    if let Some(ex) = exit_note {
                        if !full_msg.contains("exit") {
                            full_msg = format!("{full_msg} ({ex})");
                        }
                    }
                    if let Some(stderr_info) = stderr_tail.summary() {
                        full_msg = format!("{full_msg} — {stderr_info}");
                    }
                    let exit_load_gen = load_gen_for_exit.load(Ordering::SeqCst);
                    let exit_frontend_gen = load_frontend_gens_for_exit
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .get(&exit_load_gen)
                        .copied();
                    let _ = app_clone.emit(
                        "mpv://error",
                        serde_json::json!({
                            "message": full_msg,
                            "loadGen": exit_load_gen,
                            "frontendGen": exit_frontend_gen,
                        }),
                    );
                }
            }
        });

        Ok(())
    }

    pub fn invalidate_last_rect(&self) {
        if let Ok(mut guard) = self.runtime.lock() {
            if let Some(ref mut rt) = *guard {
                rt.last_rect = None;
            }
        }
    }

    pub fn resize_for_window_size(&self, width: u32, height: u32) {
        if width == 0 || height == 0 {
            self.invalidate_last_rect();
        }
    }

    pub fn resize(&self, rect: PhysicalRect, force: bool) -> Result<(), String> {
        let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        let Some(ref mut rt) = *guard else {
            return Ok(());
        };
        // Fix 15: Invalidate cached rect on 0x0 minimize so restore to exact same bounds resizes.
        if rect.width <= 0 || rect.height <= 0 {
            rt.last_rect = None;
            return Ok(());
        }
        if !force && rt.last_rect == Some(rect) {
            return Ok(());
        }
        rt.last_rect = Some(rect);
        resize_child_hwnd(&rt.app, rt.hwnd, rect, &self.pending_resize);
        Ok(())
    }

    pub fn set_visible(&self, visible: bool) -> Result<(), String> {
        self.ui_visible.store(visible, Ordering::SeqCst);
        let effective = visible
            && (self.has_media.load(Ordering::SeqCst) || self.vo_warming_up.load(Ordering::SeqCst));
        let app_to_emit = {
            let guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ref rt) = *guard {
                set_child_visible(&rt.app, rt.hwnd, effective);
                Some(rt.app.clone())
            } else {
                None
            }
        };
        if let Some(app_handle) = app_to_emit {
            self.emit_surface_state_with(&app_handle);
        } else {
            self.emit_surface_state_best_effort();
        }
        Ok(())
    }

    pub fn set_media_loaded(&self, loaded: bool) {
        self.has_media.store(loaded, Ordering::SeqCst);
        self.vo_warming_up.store(false, Ordering::SeqCst);
        let effective = loaded && self.ui_visible.load(Ordering::SeqCst);
        let app_to_emit = {
            let guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ref rt) = *guard {
                set_child_visible(&rt.app, rt.hwnd, effective);
                Some(rt.app.clone())
            } else {
                None
            }
        };
        if let Some(app_handle) = app_to_emit {
            self.emit_surface_state_with(&app_handle);
        } else {
            self.emit_surface_state_best_effort();
        }
    }

    pub fn send_command(&self, cmd_line: String) -> Result<(), String> {
        let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        let exited_or_dead = match guard.as_mut() {
            Some(rt) => {
                matches!(rt.child.try_wait(), Ok(Some(_))) || !is_child_window_alive(rt.hwnd)
            }
            None => true,
        };
        if exited_or_dead {
            drop(guard);
            self.has_media.store(false, Ordering::SeqCst);
            self.emit_surface_state_best_effort();
            return Err("Video player is not running.".to_string());
        }
        let Some(ref rt) = *guard else {
            drop(guard);
            self.has_media.store(false, Ordering::SeqCst);
            self.emit_surface_state_best_effort();
            return Err("Video player is not running.".to_string());
        };
        match rt.tx.try_send(cmd_line) {
            Ok(()) => Ok(()),
            Err(mpsc::error::TrySendError::Full(_)) => {
                Err("Video player command queue is busy.".to_string())
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {
                drop(guard);
                self.has_media.store(false, Ordering::SeqCst);
                self.emit_surface_state_best_effort();
                Err("Video player command queue is unavailable.".to_string())
            }
        }
    }

    /// Non-blocking teardown invoked synchronously from `WindowEvent::Destroyed` so
    /// `mpv.exe` is killed and the child HWND is destroyed before process exit.
    /// Never blocks on `backdrop_scratch` in case `PrintWindow` is sending to the UI thread.
    pub fn stop_sync_for_exit(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        self.pending_resize.cancel();
        reset_session_transient_fields(
            &self.loading_media,
            &self.deferred_load,
            &self.has_media,
            &self.vo_warming_up,
            &self.vo_configured,
            &self.buffering,
            &self.vo_nudge_pending,
            &self.vo_nudge_in_flight,
            &self.last_seek_at,
            &self.pending_seek,
            &self.pending_replies,
            &self.pending_load_acks,
            &self.load_gen,
            true,
        );
        let taken = self
            .runtime
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        *self.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = PlayerSnapshot::default();
        if let Some(mut rt) = taken {
            rt.capture_cancel.store(true, Ordering::Release);
            mark_child_closing_and_hide(&rt.app, rt.hwnd);
            let _ = rt.tx.try_send("{\"command\":[\"quit\"]}\n".to_string());
            drop(rt.tx);
            let _ = rt.child.start_kill();
            if let Ok(mut scratch) = self.backdrop_scratch.try_lock() {
                *scratch = None;
            }
            destroy_child_hwnd(&rt.app, rt.hwnd);
        }
    }

    /// Fix 18: Cleanly stop and await child exit up to 500ms before destroying HWND.
    pub async fn stop_and_clear(&self) {
        let _lifecycle = self.lifecycle_lock.lock().await;
        self.shutting_down.store(true, Ordering::SeqCst);
        self.pending_resize.cancel();
        reset_session_transient_fields(
            &self.loading_media,
            &self.deferred_load,
            &self.has_media,
            &self.vo_warming_up,
            &self.vo_configured,
            &self.buffering,
            &self.vo_nudge_pending,
            &self.vo_nudge_in_flight,
            &self.last_seek_at,
            &self.pending_seek,
            &self.pending_replies,
            &self.pending_load_acks,
            &self.load_gen,
            true,
        );
        let taken = self
            .runtime
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        *self.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = PlayerSnapshot::default();
        if let Some(mut rt) = taken {
            rt.capture_cancel.store(true, Ordering::Release);
            let app_clone = rt.app.clone();
            mark_child_closing_and_hide(&rt.app, rt.hwnd);
            let _ = rt.tx.try_send("{\"command\":[\"quit\"]}\n".to_string());
            drop(rt.tx);
            let _ = tokio::time::timeout(Duration::from_millis(250), rt.child.wait()).await;
            let _ = rt.child.start_kill();
            let _ = tokio::time::timeout(Duration::from_millis(250), rt.child.wait()).await;
            let scratch_drain = Arc::clone(&self.backdrop_scratch);
            let _ = tokio::task::spawn_blocking(move || {
                let mut guard = scratch_drain.lock().unwrap_or_else(|e| e.into_inner());
                *guard = None;
            })
            .await;
            destroy_child_hwnd(&rt.app, rt.hwnd);
            self.emit_surface_state_with(&app_clone);
        } else {
            self.emit_surface_state_best_effort();
        }
    }

    /// Captures a downsampled RGBA snapshot of the active hardware mpv surface so
    /// translucent UI chrome can blur and refract live video underneath.
    pub async fn capture_backdrop_frame(
        &self,
        max_width: i32,
        max_height: i32,
    ) -> Result<Vec<u8>, String> {
        if self.shutting_down.load(Ordering::SeqCst)
            || !self.has_media.load(Ordering::SeqCst)
            || !self.ui_visible.load(Ordering::SeqCst)
        {
            return Ok(Vec::new());
        }
        let Some((hwnd, capture_cancel)) = ({
            let guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .as_ref()
                .map(|rt| (rt.hwnd, Arc::clone(&rt.capture_cancel)))
        }) else {
            return Ok(Vec::new());
        };
        if hwnd == 0 || capture_cancel.load(Ordering::Acquire) {
            return Ok(Vec::new());
        }
        if self
            .capture_busy
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .is_err()
        {
            return Ok(Vec::new());
        }

        struct BusyReset(Arc<AtomicBool>);
        impl Drop for BusyReset {
            fn drop(&mut self) {
                self.0.store(false, Ordering::Release);
            }
        }
        let busy_guard = BusyReset(Arc::clone(&self.capture_busy));
        let scratch = Arc::clone(&self.backdrop_scratch);

        tokio::task::spawn_blocking(move || {
            let _guard = busy_guard;
            capture_child_backdrop_rgba(hwnd, max_width, max_height, &capture_cancel, &scratch)
        })
        .await
        .map_err(|e| format!("Backdrop capture task failed: {e}"))?
    }

    /// Captures an uncropped, UI-chrome-free video frame directly from `mpv` via `screenshot-to-file`
    /// JPEG so layout freeze transitions (`ChatSidebar`, `SettingsModal`, drag resize) scale smoothly
    /// at full clarity with zero duplicate TitleBar/Play Bar artifacts and zero HWND letterbox bars.
    pub async fn capture_clean_freeze_frame(&self) -> Result<Vec<u8>, String> {
        if self.shutting_down.load(Ordering::SeqCst)
            || !self.has_media.load(Ordering::SeqCst)
            || self.loading_media.load(Ordering::SeqCst)
        {
            return Ok(Vec::new());
        }
        if self
            .freeze_capture_busy
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .is_err()
        {
            return Ok(Vec::new());
        }

        struct BusyReset(Arc<AtomicBool>);
        impl Drop for BusyReset {
            fn drop(&mut self) {
                self.0.store(false, Ordering::Release);
            }
        }
        let _busy_guard = BusyReset(Arc::clone(&self.freeze_capture_busy));

        struct ReplyCleanup {
            map: PendingReplyMap,
            req_id: u64,
        }
        impl Drop for ReplyCleanup {
            fn drop(&mut self) {
                self.map
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&self.req_id);
            }
        }

        struct TempFileCleanup(std::path::PathBuf);
        impl Drop for TempFileCleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_file(&self.0);
            }
        }

        let req_id = self.next_request_id();
        let temp_path =
            std::env::temp_dir().join(format!("epilod_freeze_{}_{req_id}.jpg", std::process::id()));
        let _file_cleanup = TempFileCleanup(temp_path.clone());
        let Some(path_str) = temp_path.to_str() else {
            return Ok(Vec::new());
        };

        let (tx, rx) = oneshot::channel();
        {
            let mut map = self
                .pending_replies
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            map.insert(req_id, tx);
        }
        let _cleanup = ReplyCleanup {
            map: Arc::clone(&self.pending_replies),
            req_id,
        };

        let cmd = screenshot_to_file_cmd(req_id, path_str, true);
        if self.send_command(cmd).is_err() {
            return Ok(Vec::new());
        }

        let Ok(Ok(reply)) = tokio::time::timeout(Duration::from_millis(350), rx).await else {
            let late_path = temp_path.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(1500)).await;
                let _ = tokio::fs::remove_file(&late_path).await;
            });
            return Ok(Vec::new());
        };
        if reply.error != "success" && !reply.error.is_empty() {
            return Ok(Vec::new());
        }

        Ok(tokio::fs::read(&temp_path).await.unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surface_state_is_never_visible_without_running_runtime() {
        let ctrl = MpvController::new();
        let initial = ctrl.surface_state();
        assert!(!initial.running);
        assert!(!initial.has_media);
        assert!(!initial.surface_visible);

        // Even if load/visibility flags flip while stopped, surface_visible must remain false
        // so the frontend never reveals a transparent desktop cutout.
        ctrl.set_media_loaded(true);
        let _ = ctrl.set_visible(true);
        let state = ctrl.surface_state();
        assert!(!state.running);
        assert!(!state.has_media);
        assert!(!state.surface_visible);

        let err = ctrl
            .send_command("{\"command\":[\"get_property\",\"pause\"]}\n".to_string())
            .expect_err("send_command must fail when mpv runtime is absent");
        assert!(err.contains("not running"));
        assert!(!ctrl.surface_state().surface_visible);
    }

    #[test]
    fn deferred_load_defers_pause_and_seek_until_cleared_or_file_loaded() {
        let ctrl = MpvController::new();
        ctrl.prepare_for_load();
        assert!(ctrl.loading_media.load(Ordering::SeqCst));
        assert!(ctrl.note_seek_target(12.5));
        assert!(ctrl.note_paused(false));

        {
            let def = ctrl.deferred_load.lock().unwrap();
            assert!(def.loading);
            assert_eq!(def.seek_secs, Some(12.5));
            assert_eq!(def.pause, Some(false));
        }

        ctrl.clear_loading_flag();
        assert!(!ctrl.loading_media.load(Ordering::SeqCst));
        assert!(!ctrl.note_seek_target(20.0));
        assert!(!ctrl.note_paused(true));

        let def = ctrl.deferred_load.lock().unwrap();
        assert!(!def.loading);
        assert_eq!(def.seek_secs, None);
        assert_eq!(def.pause, None);
    }

    #[tokio::test]
    async fn dispatch_seek_does_not_advance_client_seek_seq_on_send_failure() {
        let ctrl = MpvController::new();
        // mpv runtime is absent, so send_command fails -> client_seek_seq must stay 0
        let err = ctrl.dispatch_seek(42.0, false, Some(7));
        assert!(err.is_err());
        assert_eq!(ctrl.client_seek_seq.load(Ordering::SeqCst), 0);

        // During deferred load, seek is queued cleanly and advances client_seek_seq
        ctrl.prepare_for_load();
        assert!(ctrl.dispatch_seek(42.0, false, Some(7)).is_ok());
        assert_eq!(ctrl.client_seek_seq.load(Ordering::SeqCst), 7);
    }

    #[tokio::test]
    async fn stop_and_clear_resets_buffering_and_nudge_flags() {
        let ctrl = MpvController::new();
        ctrl.buffering.store(true, Ordering::Release);
        ctrl.vo_nudge_pending.store(true, Ordering::SeqCst);
        ctrl.vo_nudge_in_flight.store(true, Ordering::SeqCst);
        *ctrl.last_seek_at.lock().unwrap() = Some(Instant::now());

        ctrl.stop_and_clear().await;

        assert!(!ctrl.is_buffering());
        assert!(!ctrl.vo_nudge_pending.load(Ordering::SeqCst));
        assert!(!ctrl.vo_nudge_in_flight.load(Ordering::SeqCst));
        assert!(ctrl.last_seek_at.lock().unwrap().is_none());
    }

    #[test]
    fn load_generation_ack_correlation_filters_stale_loads() {
        let ctrl = MpvController::new();
        let req_a = ctrl.next_request_id();
        let gen_a = ctrl.prepare_for_load_with_req(Some(req_a));
        let req_b = ctrl.next_request_id();
        let gen_b = ctrl.prepare_for_load_with_req(Some(req_b));
        assert_eq!(gen_a, 1);
        assert_eq!(gen_b, 2);
        assert_eq!(ctrl.current_load_gen(), 2);

        // When A's reply arrives, active_ipc_load_gen (1) < latest_load_gen (2), so A's events stay gated
        let acked_a = ipc::consume_load_ack(&ctrl.pending_load_acks, req_a);
        assert_eq!(acked_a, Some(1));
        assert!(acked_a.unwrap() < ctrl.current_load_gen());

        // When B's reply arrives, active_ipc_load_gen reaches 2 == latest_load_gen (2)
        let acked_b = ipc::consume_load_ack(&ctrl.pending_load_acks, req_b);
        assert_eq!(acked_b, Some(2));
        assert_eq!(acked_b.unwrap(), ctrl.current_load_gen());

        // Cancelled load removes pending ACK cleanly
        let req_c = ctrl.next_request_id();
        let _gen_c = ctrl.prepare_for_load_with_req(Some(req_c));
        ctrl.cancel_pending_load_req(req_c);
        assert!(ipc::consume_load_ack(&ctrl.pending_load_acks, req_c).is_none());
    }

    #[tokio::test]
    async fn cold_start_init_load_tracker_is_atomic_with_concurrent_load_registration() {
        use std::sync::Barrier;

        // 1. Barrier-synchronized race between `prepare_for_load_with_req` and `init_load_tracker`
        for _ in 0..100 {
            let ctrl = MpvController::new();
            let req = ctrl.next_request_id();
            let barrier = Barrier::new(2);
            let (gen, mut tracker) = std::thread::scope(|s| {
                let h1 = s.spawn(|| {
                    barrier.wait();
                    ctrl.prepare_for_load_with_req(Some(req))
                });
                let h2 = s.spawn(|| {
                    barrier.wait();
                    ipc::init_load_tracker(&ctrl.load_gen, &ctrl.pending_load_acks)
                });
                (h1.join().unwrap(), h2.join().unwrap())
            });
            // Regardless of which thread won the mutex, `tracker.latest_acked_gen` must NEVER
            // equal `gen` while `req` is unacked: early `start-file` before reply must buffer.
            assert!(tracker.is_stale_for_events(gen));
            assert!(!tracker.on_start_file(Some(10), gen));
            let acked = ipc::consume_load_ack(&ctrl.pending_load_acks, req).expect("pending ack");
            tracker.on_loadfile_reply(
                acked,
                ctrl.current_load_gen(),
                Some(&serde_json::json!({"playlist_entry_id": 10})),
                true,
            );
            assert!(!tracker.is_stale_for_events(gen));
            assert_eq!(tracker.active_ipc_load_gen, gen);
            assert_eq!(tracker.active_playlist_entry_id, Some(10));
        }

        // 2. Multiple queued loads (B, C) before IPC connection + load queued after init
        let ctrl = MpvController::new();
        let req_b = ctrl.next_request_id();
        let gen_b = ctrl.prepare_for_load_with_req(Some(req_b));
        let req_c = ctrl.next_request_id();
        let gen_c = ctrl.prepare_for_load_with_req(Some(req_c));
        let mut tracker = ipc::init_load_tracker(&ctrl.load_gen, &ctrl.pending_load_acks);
        assert!(tracker.is_stale_for_events(gen_c));
        assert!(!tracker.on_start_file(Some(20), gen_c));
        assert!(!tracker.on_start_file(Some(30), gen_c));
        let ack_b = ipc::consume_load_ack(&ctrl.pending_load_acks, req_b).unwrap();
        tracker.on_loadfile_reply(
            ack_b,
            ctrl.current_load_gen(),
            Some(&serde_json::json!({"playlist_entry_id": 20})),
            true,
        );
        assert!(tracker.is_stale_for_events(gen_c));
        let ack_c = ipc::consume_load_ack(&ctrl.pending_load_acks, req_c).unwrap();
        tracker.on_loadfile_reply(
            ack_c,
            ctrl.current_load_gen(),
            Some(&serde_json::json!({"playlist_entry_id": 30})),
            true,
        );
        assert!(!tracker.is_stale_for_events(gen_c));
        assert_eq!(tracker.active_ipc_load_gen, gen_c);
        assert_eq!(tracker.active_playlist_entry_id, Some(30));
        let _ = gen_b;

        // 3. Load queued immediately after tracker initialization
        let req_d = ctrl.next_request_id();
        let gen_d = ctrl.prepare_for_load_with_req(Some(req_d));
        assert!(tracker.is_stale_for_events(gen_d));
        assert!(!tracker.on_start_file(Some(40), gen_d));
        let ack_d = ipc::consume_load_ack(&ctrl.pending_load_acks, req_d).unwrap();
        tracker.on_loadfile_reply(
            ack_d,
            ctrl.current_load_gen(),
            Some(&serde_json::json!({"playlist_entry_id": 40})),
            true,
        );
        assert!(!tracker.is_stale_for_events(gen_d));
        assert_eq!(tracker.active_playlist_entry_id, Some(40));

        // 4. Restart (`stop_and_clear`) clears old pending acks and accepts new load cleanly
        let stale_req = ctrl.next_request_id();
        let _stale_gen = ctrl.prepare_for_load_with_req(Some(stale_req));
        ctrl.stop_and_clear().await;
        assert!(ipc::consume_load_ack(&ctrl.pending_load_acks, stale_req).is_none());
        let new_req = ctrl.next_request_id();
        let new_gen = ctrl.prepare_for_load_with_req(Some(new_req));
        let mut restarted = ipc::init_load_tracker(&ctrl.load_gen, &ctrl.pending_load_acks);
        assert!(restarted.is_stale_for_events(new_gen));
        assert!(!restarted.on_start_file(Some(50), new_gen));
        let new_ack = ipc::consume_load_ack(&ctrl.pending_load_acks, new_req).unwrap();
        restarted.on_loadfile_reply(
            new_ack,
            ctrl.current_load_gen(),
            Some(&serde_json::json!({"playlist_entry_id": 50})),
            true,
        );
        assert!(!restarted.is_stale_for_events(new_gen));
        assert_eq!(restarted.active_ipc_load_gen, new_gen);
        assert_eq!(restarted.active_playlist_entry_id, Some(50));
    }

    #[tokio::test]
    async fn ambiguity_followed_by_stop_clear_and_reconnect_recovers_with_fresh_load() {
        let ctrl = MpvController::new();
        let req_b = ctrl.next_request_id();
        let _gen_b = ctrl.prepare_for_load_with_req_and_frontend_gen(Some(req_b), Some(1));
        let req_c = ctrl.next_request_id();
        let gen_c = ctrl.prepare_for_load_with_req_and_frontend_gen(Some(req_c), Some(2));

        let mut tracker = ipc::init_load_tracker(&ctrl.load_gen, &ctrl.pending_load_acks);
        let ack_b = ipc::consume_load_ack(&ctrl.pending_load_acks, req_b).unwrap();
        tracker.on_loadfile_reply(ack_b, ctrl.current_load_gen(), None, true);
        let ack_c = ipc::consume_load_ack(&ctrl.pending_load_acks, req_c).unwrap();
        tracker.on_loadfile_reply(ack_c, ctrl.current_load_gen(), None, true);
        assert!(tracker.ambiguous_unidentified);
        assert!(tracker.is_stale_for_events(gen_c));

        // Stop/clear + IPC reconnect resets pending acks and creates a fresh non-ambiguous tracker
        ctrl.stop_and_clear().await;
        let req_d = ctrl.next_request_id();
        let gen_d = ctrl.prepare_for_load_with_req_and_frontend_gen(Some(req_d), Some(3));
        let mut reconnected = ipc::init_load_tracker(&ctrl.load_gen, &ctrl.pending_load_acks);
        assert!(!reconnected.ambiguous_unidentified);
        let ack_d = ipc::consume_load_ack(&ctrl.pending_load_acks, req_d).unwrap();
        reconnected.on_loadfile_reply(
            ack_d,
            ctrl.current_load_gen(),
            Some(&serde_json::json!({"playlist_entry_id": 77})),
            true,
        );
        assert!(reconnected.on_start_file(Some(77), gen_d));
        assert!(!reconnected.is_stale_for_events(gen_d));
        assert_eq!(reconnected.active_ipc_load_gen, gen_d);
        assert_eq!(
            ctrl.load_frontend_gens.lock().unwrap().get(&gen_d).copied(),
            Some(3)
        );
    }

    #[test]
    fn sync_pause_origin_identity_discards_delayed_pause_after_media_switch() {
        let ctrl = MpvController::new();
        let req_b = ctrl.next_request_id();
        let gen_b = ctrl.prepare_for_load_with_req_and_frontend_gen(Some(req_b), Some(10));
        let origin_b = ctrl.current_load_identity();
        assert_eq!(origin_b.load_gen, gen_b);
        assert_eq!(origin_b.frontend_gen, Some(10));

        // Media switches to C before B's sync pause emits -> origin_b is now stale
        let req_c = ctrl.next_request_id();
        let gen_c = ctrl.prepare_for_load_with_req_and_frontend_gen(Some(req_c), Some(11));
        let origin_c = ctrl.current_load_identity();
        assert_eq!(origin_c.load_gen, gen_c);
        assert_eq!(origin_c.frontend_gen, Some(11));
        assert_ne!(origin_b.load_gen, ctrl.current_load_gen());
        assert_eq!(origin_c.load_gen, ctrl.current_load_gen());

        // Stale B pause is rejected atomically without mutating C's deferred_load.pause
        assert_eq!(
            ctrl.try_note_or_queue_sync_pause(false, origin_b),
            SyncPauseApplyResult::StaleRejected
        );
        assert_eq!(ctrl.deferred_load.lock().unwrap().pause, None);

        // Current C pause succeeds (Deferred while C is loading)
        assert_eq!(
            ctrl.try_note_or_queue_sync_pause(false, origin_c),
            SyncPauseApplyResult::Deferred
        );
        assert_eq!(ctrl.deferred_load.lock().unwrap().pause, Some(false));
    }

    #[test]
    fn sync_pause_concurrent_race_with_mpv_load_never_mutates_new_load() {
        use std::sync::Barrier;

        for _ in 0..100 {
            let ctrl = MpvController::new();
            let req_b = ctrl.next_request_id();
            let _gen_b = ctrl.prepare_for_load_with_req_and_frontend_gen(Some(req_b), Some(1));
            ctrl.clear_loading_flag();
            let origin_b = ctrl.current_load_identity();
            let req_c = ctrl.next_request_id();
            let barrier = Barrier::new(2);

            let (pause_res, _gen_c) = std::thread::scope(|s| {
                let h1 = s.spawn(|| {
                    barrier.wait();
                    ctrl.try_note_or_queue_sync_pause(false, origin_b)
                });
                let h2 = s.spawn(|| {
                    barrier.wait();
                    ctrl.prepare_for_load_with_req_and_frontend_gen(Some(req_c), Some(2))
                });
                (h1.join().unwrap(), h2.join().unwrap())
            });

            // Regardless of thread scheduling, C's deferred_load.pause must NEVER be polluted by B
            assert!(matches!(
                pause_res,
                SyncPauseApplyResult::StaleRejected | SyncPauseApplyResult::Sent
            ));
            assert_eq!(ctrl.deferred_load.lock().unwrap().pause, None);
        }
    }

    #[test]
    fn crash_cleanup_resets_deferred_load_buffering_and_pending_acks() {
        let ctrl = MpvController::new();
        let req = ctrl.next_request_id();
        let _gen = ctrl.prepare_for_load_with_req_and_frontend_gen(Some(req), Some(7));
        ctrl.buffering.store(true, Ordering::Release);
        ctrl.has_media.store(true, Ordering::SeqCst);
        ctrl.vo_nudge_pending.store(true, Ordering::SeqCst);
        ctrl.vo_nudge_in_flight.store(true, Ordering::SeqCst);
        *ctrl.last_seek_at.lock().unwrap() = Some(Instant::now());

        reset_session_transient_fields(
            &ctrl.loading_media,
            &ctrl.deferred_load,
            &ctrl.has_media,
            &ctrl.vo_warming_up,
            &ctrl.vo_configured,
            &ctrl.buffering,
            &ctrl.vo_nudge_pending,
            &ctrl.vo_nudge_in_flight,
            &ctrl.last_seek_at,
            &ctrl.pending_seek,
            &ctrl.pending_replies,
            &ctrl.pending_load_acks,
            &ctrl.load_gen,
            false,
        );

        assert!(!ctrl.is_loading_media());
        assert!(!ctrl.deferred_load.lock().unwrap().loading);
        assert!(!ctrl.is_buffering());
        assert!(!ctrl.has_media.load(Ordering::SeqCst));
        assert!(!ctrl.vo_nudge_pending.load(Ordering::SeqCst));
        assert!(!ctrl.vo_nudge_in_flight.load(Ordering::SeqCst));
        assert!(ctrl.last_seek_at.lock().unwrap().is_none());
        assert!(ctrl.pending_load_acks.lock().unwrap().is_empty());
        // Subsequent pause/seek no longer defers into dead state
        assert!(!ctrl.note_paused(true));
    }

    #[test]
    fn should_recycle_runtime_detects_closed_writer_channel() {
        assert!(!should_recycle_runtime(false, true, false, true));
        assert!(should_recycle_runtime(false, true, true, true));
        assert!(should_recycle_runtime(true, true, false, true));
        assert!(should_recycle_runtime(false, false, false, true));
        assert!(should_recycle_runtime(false, true, false, false));
    }

    #[test]
    fn set_visible_preserves_warmup_and_set_media_loaded_clears_it() {
        let ctrl = MpvController::new();
        ctrl.vo_warming_up.store(true, Ordering::SeqCst);
        ctrl.set_visible(true).unwrap();
        assert!(ctrl.ui_visible.load(Ordering::SeqCst));
        assert!(ctrl.vo_warming_up.load(Ordering::SeqCst));
        // Clearing media loaded also clears vo_warming_up
        ctrl.set_media_loaded(false);
        assert!(!ctrl.has_media.load(Ordering::SeqCst));
        assert!(!ctrl.vo_warming_up.load(Ordering::SeqCst));
    }

    #[test]
    fn prepare_for_load_clears_vo_warming_up_and_arms_vo_nudge() {
        let ctrl = MpvController::new();
        ctrl.vo_warming_up.store(true, Ordering::SeqCst);
        ctrl.vo_configured.store(true, Ordering::SeqCst);
        let req = ctrl.next_request_id();
        let _gen = ctrl.prepare_for_load_with_req_and_frontend_gen(Some(req), Some(1));
        assert!(!ctrl.vo_warming_up.load(Ordering::SeqCst));
        assert!(!ctrl.vo_configured.load(Ordering::SeqCst));
        assert!(ctrl.vo_nudge_pending.load(Ordering::SeqCst));
        ctrl.clear_loading_flag();
        assert!(!ctrl.is_loading_media());
        assert!(!ctrl.vo_warming_up.load(Ordering::SeqCst));
    }

    #[test]
    fn vo_configured_gate_resets_cleanly_on_crash_cleanup() {
        let ctrl = MpvController::new();
        ctrl.vo_configured.store(true, Ordering::SeqCst);
        ctrl.buffering.store(true, Ordering::Release);
        reset_session_transient_fields(
            &ctrl.loading_media,
            &ctrl.deferred_load,
            &ctrl.has_media,
            &ctrl.vo_warming_up,
            &ctrl.vo_configured,
            &ctrl.buffering,
            &ctrl.vo_nudge_pending,
            &ctrl.vo_nudge_in_flight,
            &ctrl.last_seek_at,
            &ctrl.pending_seek,
            &ctrl.pending_replies,
            &ctrl.pending_load_acks,
            &ctrl.load_gen,
            false,
        );
        assert!(!ctrl.vo_configured.load(Ordering::SeqCst));
        assert!(!ctrl.is_buffering());
        assert!(!ctrl.surface_state().surface_visible);
    }

    #[test]
    fn stop_sync_for_exit_sets_shutdown_and_resets_transient_state() {
        let ctrl = MpvController::new();
        ctrl.prepare_for_load();
        ctrl.buffering.store(true, Ordering::Release);
        ctrl.has_media.store(true, Ordering::SeqCst);
        ctrl.invalidate_last_rect();

        ctrl.stop_sync_for_exit();

        assert!(ctrl.shutting_down.load(Ordering::SeqCst));
        assert!(!ctrl.is_loading_media());
        assert!(!ctrl.is_buffering());
        assert!(!ctrl.has_media.load(Ordering::SeqCst));
        assert!(!ctrl.surface_state().surface_visible);
    }
}
