#![cfg(windows)]

use super::DeferredLoadState;
use epilod_core::mpv_ipc::{
    encode_observe, parse_line, seek_absolute_cmd, set_pause_cmd, DeferredLoadMetadata, MpvEvent,
    MpvIpcLoadTracker, MpvMessage, MpvReply, PendingSeekTracker, TimePosDecision, TimePosThrottle,
};
use epilod_core::syncplay::PlayerSnapshot;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::ClientOptions;
use tokio::sync::{mpsc, oneshot};

pub type PendingReplyMap = Arc<Mutex<HashMap<u64, oneshot::Sender<MpvReply>>>>;

const MAX_IPC_LINE_BYTES: usize = 8 * 1024 * 1024;
const LINE_BUF_SHRINK_THRESHOLD: usize = 64 * 1024;

async fn read_bounded_ipc_line<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    line_buf: &mut Vec<u8>,
    max_bytes: usize,
) -> Result<bool, &'static str> {
    line_buf.clear();
    if line_buf.capacity() > LINE_BUF_SHRINK_THRESHOLD {
        line_buf.shrink_to(1024);
    }
    loop {
        let avail = reader.fill_buf().await.map_err(|_| "IPC read error.")?;
        if avail.is_empty() {
            if line_buf.is_empty() {
                return Ok(false);
            }
            line_buf.clear();
            return Err("Unterminated mpv IPC message at EOF.");
        }
        if let Some(pos) = avail.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if line_buf.len().saturating_add(take) > max_bytes {
                reader.consume(take);
                line_buf.clear();
                return Err("mpv IPC message exceeded maximum allowed size.");
            }
            line_buf.extend_from_slice(&avail[..take]);
            reader.consume(take);
            return Ok(true);
        }
        let len = avail.len();
        if line_buf.len().saturating_add(len) > max_bytes {
            reader.consume(len);
            line_buf.clear();
            return Err("mpv IPC message exceeded maximum allowed size.");
        }
        line_buf.extend_from_slice(avail);
        reader.consume(len);
    }
}

pub(super) fn init_load_tracker(
    latest_load_gen: &Arc<AtomicU64>,
    pending_load_acks: &Arc<Mutex<std::collections::VecDeque<(u64, u64)>>>,
) -> MpvIpcLoadTracker {
    // Lock `pending_load_acks` while reading `latest_load_gen` so generation allocation
    // and pending ack registration in `prepare_for_load_with_req` are atomic with snapshot init.
    let acks = pending_load_acks.lock().unwrap_or_else(|e| e.into_inner());
    let current_gen = latest_load_gen.load(Ordering::SeqCst);
    let min_pending_gen = acks.iter().map(|(_, g)| *g).min();
    let initial_acked_gen = match min_pending_gen {
        Some(g) => g.saturating_sub(1),
        None => current_gen,
    };
    MpvIpcLoadTracker::new(initial_acked_gen)
}

fn lookup_frontend_gen(
    load_frontend_gens: &Mutex<HashMap<u64, u64>>,
    backend_load_gen: u64,
) -> Option<u64> {
    load_frontend_gens
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&backend_load_gen)
        .copied()
}

pub(super) fn consume_load_ack(
    pending_load_acks: &Mutex<std::collections::VecDeque<(u64, u64)>>,
    request_id: u64,
) -> Option<u64> {
    let mut queue = pending_load_acks.lock().unwrap_or_else(|e| e.into_inner());
    let pos = queue.iter().position(|(id, _)| *id == request_id)?;
    let mut acked_gen = None;
    for _ in 0..=pos {
        if let Some((_, gen)) = queue.pop_front() {
            acked_gen = Some(gen);
        }
    }
    acked_gen
}

#[allow(clippy::type_complexity)]
#[allow(clippy::too_many_arguments)]
pub async fn connect_and_run_ipc<F>(
    pipe_name: String,
    app: AppHandle,
    cmd_tx: mpsc::Sender<String>,
    mut cmd_rx: mpsc::Receiver<String>,
    snapshot: Arc<Mutex<PlayerSnapshot>>,
    loading_media: Arc<AtomicBool>,
    deferred_load: Arc<Mutex<DeferredLoadState>>,
    pending_seek: Arc<Mutex<PendingSeekTracker>>,
    pending_replies: PendingReplyMap,
    client_seek_seq: Arc<AtomicU64>,
    next_req_id: Arc<AtomicU64>,
    latest_load_gen: Arc<AtomicU64>,
    pending_load_acks: Arc<Mutex<std::collections::VecDeque<(u64, u64)>>>,
    load_frontend_gens: Arc<Mutex<HashMap<u64, u64>>>,
    volume_reassert_cb: Arc<Mutex<Option<Arc<dyn Fn() + Send + Sync>>>>,
    file_loaded_cb: Arc<dyn Fn() + Send + Sync>,
    vo_ready_cb: Arc<dyn Fn(bool) + Send + Sync>,
    buffering: Arc<AtomicBool>,
    seek_lead_ms: Arc<AtomicU64>,
    last_seek_at: Arc<Mutex<Option<Instant>>>,
    check_child_exited: F,
) -> String
where
    F: Fn() -> Option<String> + Send,
{
    let full_pipe = format!(r"\\.\pipe\{pipe_name}");
    let mut client = None;
    for _ in 0..200 {
        match ClientOptions::new().open(&full_pipe) {
            Ok(c) => {
                client = Some(c);
                break;
            }
            Err(_) => {
                if let Some(status_msg) = check_child_exited() {
                    return format!("Playback engine exited during startup ({status_msg}).");
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }
    }

    let Some(stream) = client else {
        return "Timed out connecting to mpv IPC pipe.".to_string();
    };

    let (reader_half, mut writer_half) = tokio::io::split(stream);

    // Observe key properties immediately on connect
    let init_cmds = [
        encode_observe(1, 1, "time-pos"),
        encode_observe(2, 2, "duration"),
        encode_observe(3, 3, "pause"),
        encode_observe(4, 4, "track-list"),
        encode_observe(5, 5, "eof-reached"),
        encode_observe(6, 6, "chapter-list"),
        encode_observe(7, 7, "seeking"),
        encode_observe(8, 8, "vo-configured"),
        encode_observe(9, 9, "paused-for-cache"),
        encode_observe(10, 10, "decoder-frame-drop-count"),
    ];
    for c in init_cmds {
        if writer_half.write_all(c.as_bytes()).await.is_err() {
            return "mpv IPC write error during initialization.".to_string();
        }
    }

    let writer_task = tokio::spawn(async move {
        while let Some(cmd) = cmd_rx.recv().await {
            if writer_half.write_all(cmd.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    if let Some(cb) = volume_reassert_cb
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
    {
        cb();
    }

    let mut ui_time_throttle = TimePosThrottle::ui_default();
    let mut eof_emitted = false;
    let mut load_tracker = init_load_tracker(&latest_load_gen, &pending_load_acks);
    let mut deferred_metadata = DeferredLoadMetadata::default();
    let mut reader = BufReader::new(reader_half);
    let mut line_buf: Vec<u8> = Vec::with_capacity(1024);
    let mut loop_exit_reason: Option<&'static str> = None;
    loop {
        match read_bounded_ipc_line(&mut reader, &mut line_buf, MAX_IPC_LINE_BYTES).await {
            Ok(true) => {}
            Ok(false) => break,
            Err(reason) => {
                loop_exit_reason = Some(reason);
                break;
            }
        }
        let line_cow = String::from_utf8_lossy(&line_buf);
        let line = line_cow.trim_end_matches(&['\r', '\n'][..]);
        if line.is_empty() {
            continue;
        }
        match parse_line(line) {
            Ok(MpvMessage::Event(ev)) => {
                let expected_gen = latest_load_gen.load(Ordering::SeqCst);
                let stale_load = load_tracker.is_stale_for_events(expected_gen);
                let active_ipc_load_gen = load_tracker.active_ipc_load_gen;
                let active_frontend_gen =
                    lookup_frontend_gen(&load_frontend_gens, active_ipc_load_gen);
                match ev {
                    MpvEvent::StartFile { playlist_entry_id } => {
                        if load_tracker.on_start_file(playlist_entry_id, expected_gen) {
                            deferred_metadata.clear();
                        }
                    }
                    MpvEvent::TimePos(position) => {
                        if stale_load {
                            deferred_metadata.clear();
                            continue;
                        }
                        if loading_media.load(Ordering::SeqCst) {
                            deferred_metadata.on_time_pos(position, false, true);
                            continue;
                        }
                        let decision = {
                            let mut ps = pending_seek.lock().unwrap_or_else(|e| e.into_inner());
                            ps.filter_time_pos(position, Instant::now())
                        };
                        let emit_pos = match decision {
                            TimePosDecision::Drop => continue,
                            TimePosDecision::AcceptAfterSeek(pos) => {
                                ui_time_throttle.reset();
                                let _ = ui_time_throttle.should_emit(pos, Instant::now());
                                snapshot.lock().unwrap_or_else(|e| e.into_inner()).position = pos;
                                Some(pos)
                            }
                            TimePosDecision::Accept(pos) => {
                                snapshot.lock().unwrap_or_else(|e| e.into_inner()).position = pos;
                                if ui_time_throttle.should_emit(pos, Instant::now()) {
                                    Some(pos)
                                } else {
                                    None
                                }
                            }
                        };
                        if let Some(pos) = emit_pos {
                            if let Some(sv) =
                                app.try_state::<Arc<crate::stream_viewer::StreamViewerController>>()
                            {
                                sv.set_playhead_secs_sync(pos);
                            }
                            if let Some(sh) =
                                app.try_state::<Arc<crate::stream_host::StreamHostController>>()
                            {
                                sh.set_playhead_secs(pos);
                            }
                            let _ = app.emit(
                                "mpv://time",
                                serde_json::json!({
                                    "position": pos,
                                    "clientSeekSeq": client_seek_seq.load(Ordering::SeqCst),
                                    "loadGen": active_ipc_load_gen,
                                    "frontendGen": active_frontend_gen,
                                }),
                            );
                        }
                    }
                    MpvEvent::Seek => {
                        if !stale_load && !loading_media.load(Ordering::SeqCst) {
                            pending_seek
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .on_seek_event();
                        }
                    }
                    MpvEvent::PlaybackRestart => {
                        vo_ready_cb(true);
                        if !stale_load && !loading_media.load(Ordering::SeqCst) {
                            let all_restarted = pending_seek
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .on_playback_restart();
                            if all_restarted {
                                let settled_pos = pending_seek
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .take_settled_position_on_restart();
                                ui_time_throttle.reset();
                                if let Some(pos) = settled_pos {
                                    let _ = ui_time_throttle.should_emit(pos, Instant::now());
                                    snapshot.lock().unwrap_or_else(|e| e.into_inner()).position =
                                        pos;
                                    if let Some(sv) = app.try_state::<Arc<crate::stream_viewer::StreamViewerController>>() {
                                        sv.set_playhead_secs_sync(pos);
                                    }
                                    if let Some(sh) = app
                                        .try_state::<Arc<crate::stream_host::StreamHostController>>(
                                        )
                                    {
                                        sh.set_playhead_secs(pos);
                                    }
                                    let _ = app.emit(
                                        "mpv://time",
                                        serde_json::json!({
                                            "position": pos,
                                            "clientSeekSeq": client_seek_seq.load(Ordering::SeqCst),
                                            "loadGen": active_ipc_load_gen,
                                            "frontendGen": active_frontend_gen,
                                        }),
                                    );
                                }
                                let _ = app.emit("mpv://seek-settled", ());
                                if let Ok(mut g) = last_seek_at.lock() {
                                    if let Some(started) = g.take() {
                                        let elapsed = started.elapsed();
                                        if elapsed <= Duration::from_millis(1500) {
                                            let sample_ms = (elapsed.as_millis() as u64).min(500);
                                            let prev = seek_lead_ms.load(Ordering::Acquire);
                                            let next = if prev == 0 {
                                                sample_ms
                                            } else {
                                                ((prev as f64) * 0.7 + (sample_ms as f64) * 0.3)
                                                    .round()
                                                    as u64
                                            };
                                            seek_lead_ms.store(next, Ordering::Release);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    MpvEvent::VoConfigured(true) | MpvEvent::VideoReconfig => {
                        vo_ready_cb(false);
                    }
                    MpvEvent::VoConfigured(false) => {}
                    MpvEvent::Seeking(seeking) => {
                        if !stale_load && !loading_media.load(Ordering::SeqCst) {
                            let settled = pending_seek
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .on_seeking_prop(seeking);
                            if let Some(pos) = settled {
                                ui_time_throttle.reset();
                                let _ = ui_time_throttle.should_emit(pos, Instant::now());
                                snapshot.lock().unwrap_or_else(|e| e.into_inner()).position = pos;
                                if let Some(sv) = app
                                    .try_state::<Arc<crate::stream_viewer::StreamViewerController>>(
                                    )
                                {
                                    sv.set_playhead_secs_sync(pos);
                                }
                                if let Some(sh) =
                                    app.try_state::<Arc<crate::stream_host::StreamHostController>>()
                                {
                                    sh.set_playhead_secs(pos);
                                }
                                let _ = app.emit(
                                    "mpv://time",
                                    serde_json::json!({
                                        "position": pos,
                                        "clientSeekSeq": client_seek_seq.load(Ordering::SeqCst),
                                        "loadGen": active_ipc_load_gen,
                                        "frontendGen": active_frontend_gen,
                                    }),
                                );
                                let _ = app.emit("mpv://seek-settled", ());
                            }
                        }
                    }
                    MpvEvent::Duration(duration) => {
                        if stale_load || loading_media.load(Ordering::SeqCst) {
                            continue;
                        }
                        let _ = app.emit(
                            "mpv://duration",
                            serde_json::json!({
                                "duration": duration,
                                "loadGen": active_ipc_load_gen,
                                "frontendGen": active_frontend_gen,
                            }),
                        );
                    }
                    MpvEvent::Paused(paused) => {
                        if stale_load || loading_media.load(Ordering::SeqCst) {
                            continue;
                        }
                        {
                            let mut snap = snapshot.lock().unwrap_or_else(|e| e.into_inner());
                            snap.paused = paused;
                        }
                        let _ = app.emit(
                            "mpv://paused",
                            serde_json::json!({
                                "paused": paused,
                                "loadGen": active_ipc_load_gen,
                                "frontendGen": active_frontend_gen,
                            }),
                        );
                    }
                    MpvEvent::PausedForCache(b) => {
                        buffering.store(b, Ordering::Release);
                        if !stale_load && !loading_media.load(Ordering::SeqCst) {
                            let _ = app.emit(
                                "mpv://paused-for-cache",
                                serde_json::json!({
                                    "buffering": b,
                                    "loadGen": active_ipc_load_gen,
                                    "frontendGen": active_frontend_gen,
                                }),
                            );
                        }
                    }
                    MpvEvent::DecoderFrameDropCount(count) => {
                        if !stale_load && !loading_media.load(Ordering::SeqCst) {
                            let _ = app.emit(
                                "mpv://decoder-frame-drops",
                                serde_json::json!({
                                    "count": count,
                                    "loadGen": active_ipc_load_gen,
                                    "frontendGen": active_frontend_gen,
                                }),
                            );
                        }
                    }
                    MpvEvent::EofReached(eof) => {
                        if !eof {
                            eof_emitted = false;
                        } else if !stale_load
                            && !loading_media.load(Ordering::SeqCst)
                            && !eof_emitted
                        {
                            eof_emitted = true;
                            let _ = app.emit(
                                "mpv://ended",
                                serde_json::json!({
                                    "reason": "eof",
                                    "error": serde_json::Value::Null,
                                    "loadGen": active_ipc_load_gen,
                                    "frontendGen": active_frontend_gen,
                                }),
                            );
                        }
                    }
                    MpvEvent::FileLoaded => {
                        if stale_load {
                            continue;
                        }
                        let (deferred_seek, deferred_pause) = {
                            let mut def = deferred_load.lock().unwrap_or_else(|e| e.into_inner());
                            def.loading = false;
                            loading_media.store(false, Ordering::SeqCst);
                            (def.seek_secs.take(), def.pause.take())
                        };
                        eof_emitted = false;
                        pending_seek
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .clear();
                        ui_time_throttle.reset();
                        let vid_req = next_req_id.fetch_add(1, Ordering::Relaxed);
                        let _ = cmd_tx.try_send(format!(
                        "{{\"command\":[\"set_property\",\"vid\",\"auto\"],\"request_id\":{vid_req}}}\n"
                    ));
                        file_loaded_cb();
                        let _ = app.emit(
                            "mpv://file-loaded",
                            serde_json::json!({
                                "loadGen": active_ipc_load_gen,
                                "frontendGen": active_frontend_gen,
                            }),
                        );
                        let (deferred_tracks, deferred_chapters) =
                            deferred_metadata.take_on_file_loaded();
                        let deferred_time = deferred_metadata.take_time_pos_on_file_loaded();
                        if let Some(tracks) = deferred_tracks {
                            let _ = app.emit(
                                "mpv://tracks",
                                serde_json::json!({
                                    "tracks": tracks,
                                    "loadGen": active_ipc_load_gen,
                                    "frontendGen": active_frontend_gen,
                                }),
                            );
                        }
                        if let Some(chapters) = deferred_chapters {
                            let _ = app.emit(
                                "mpv://chapters",
                                serde_json::json!({
                                    "chapters": chapters,
                                    "loadGen": active_ipc_load_gen,
                                    "frontendGen": active_frontend_gen,
                                }),
                            );
                        }
                        if deferred_seek.is_none() {
                            let emit_pos = deferred_time.or_else(|| {
                                let p = snapshot.lock().unwrap_or_else(|e| e.into_inner()).position;
                                (p > 0.0).then_some(p)
                            });
                            if let Some(pos) = emit_pos {
                                ui_time_throttle.reset();
                                let _ = ui_time_throttle.should_emit(pos, Instant::now());
                                snapshot.lock().unwrap_or_else(|e| e.into_inner()).position = pos;
                                if let Some(sv) = app
                                    .try_state::<Arc<crate::stream_viewer::StreamViewerController>>(
                                    )
                                {
                                    sv.set_playhead_secs_sync(pos);
                                }
                                if let Some(sh) =
                                    app.try_state::<Arc<crate::stream_host::StreamHostController>>()
                                {
                                    sh.set_playhead_secs(pos);
                                }
                                let _ = app.emit(
                                    "mpv://time",
                                    serde_json::json!({
                                        "position": pos,
                                        "clientSeekSeq": client_seek_seq.load(Ordering::SeqCst),
                                        "loadGen": active_ipc_load_gen,
                                        "frontendGen": active_frontend_gen,
                                    }),
                                );
                            }
                        }
                        if let Some(cb) = volume_reassert_cb
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .clone()
                        {
                            cb();
                        }
                        if let Some(target) = deferred_seek {
                            let seek_req = next_req_id.fetch_add(1, Ordering::Relaxed);
                            pending_seek
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .note_dispatched_seek(target, Some(seek_req), Instant::now());
                            snapshot.lock().unwrap_or_else(|e| e.into_inner()).position = target;
                            if cmd_tx
                                .try_send(seek_absolute_cmd(seek_req, target))
                                .is_err()
                            {
                                pending_seek
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .on_reply_error(seek_req);
                            }
                        }
                        if let Some(paused) = deferred_pause {
                            let pause_req = next_req_id.fetch_add(1, Ordering::Relaxed);
                            if cmd_tx.try_send(set_pause_cmd(pause_req, paused)).is_ok() {
                                snapshot.lock().unwrap_or_else(|e| e.into_inner()).paused = paused;
                                let _ = app.emit(
                                    "mpv://paused",
                                    serde_json::json!({
                                        "paused": paused,
                                        "loadGen": active_ipc_load_gen,
                                        "frontendGen": active_frontend_gen,
                                    }),
                                );
                            }
                        }
                    }
                    MpvEvent::EndFile {
                        reason,
                        file_error,
                        playlist_entry_id,
                    } => {
                        if !load_tracker.accepts_end_file(playlist_entry_id, expected_gen) {
                            continue;
                        }
                        // Note: `loadfile <next> replace` emits `end-file` with `reason: "stop"` on the
                        // outgoing entry before `file-loaded` of the replacement fires. Never clear
                        // `loading_media` on `"stop"` / `"replace"` / `"redirect"`, or delayed EOF/pause
                        // events from the outgoing episode will leak into the incoming episode.
                        match classify_end_file_action(
                            reason.as_deref(),
                            file_error,
                            loading_media.load(Ordering::SeqCst),
                            eof_emitted,
                        ) {
                            EndFileAction::ClearLoadingError(error) => {
                                {
                                    let mut def =
                                        deferred_load.lock().unwrap_or_else(|e| e.into_inner());
                                    *def = DeferredLoadState::default();
                                    loading_media.store(false, Ordering::SeqCst);
                                }
                                pending_seek
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .clear();
                                deferred_metadata.clear();
                                let _ = app.emit(
                                    "mpv://ended",
                                    serde_json::json!({
                                        "reason": "error",
                                        "error": Some(error),
                                        "loadGen": active_ipc_load_gen,
                                        "frontendGen": active_frontend_gen,
                                    }),
                                );
                            }
                            EndFileAction::EmitEof => {
                                eof_emitted = true;
                                pending_seek
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .clear();
                                deferred_metadata.clear();
                                let _ = app.emit(
                                    "mpv://ended",
                                    serde_json::json!({
                                        "reason": "eof",
                                        "error": serde_json::Value::Null,
                                        "loadGen": active_ipc_load_gen,
                                        "frontendGen": active_frontend_gen,
                                    }),
                                );
                            }
                            EndFileAction::EmitOther { reason } => {
                                let _ = app.emit(
                                    "mpv://ended",
                                    serde_json::json!({
                                        "reason": reason,
                                        "error": serde_json::Value::Null,
                                        "loadGen": active_ipc_load_gen,
                                        "frontendGen": active_frontend_gen,
                                    }),
                                );
                            }
                            EndFileAction::Ignore => {}
                        }
                    }
                    MpvEvent::TrackList(tracks) => {
                        if let Some(ready_tracks) = deferred_metadata.on_tracks(
                            tracks,
                            stale_load,
                            loading_media.load(Ordering::SeqCst),
                        ) {
                            let _ = app.emit(
                                "mpv://tracks",
                                serde_json::json!({
                                    "tracks": ready_tracks,
                                    "loadGen": active_ipc_load_gen,
                                    "frontendGen": active_frontend_gen,
                                }),
                            );
                        }
                    }
                    MpvEvent::ChapterList(chapters) => {
                        if let Some(ready_chapters) = deferred_metadata.on_chapters(
                            chapters,
                            stale_load,
                            loading_media.load(Ordering::SeqCst),
                        ) {
                            let _ = app.emit(
                                "mpv://chapters",
                                serde_json::json!({
                                    "chapters": ready_chapters,
                                    "loadGen": active_ipc_load_gen,
                                    "frontendGen": active_frontend_gen,
                                }),
                            );
                        }
                    }
                    MpvEvent::Other => {}
                }
            }
            Ok(MpvMessage::Reply(rep)) => {
                if let Some(acked_gen) = consume_load_ack(&pending_load_acks, rep.request_id) {
                    let is_success = rep.error == "success" || rep.error.is_empty();
                    let expected_gen = latest_load_gen.load(Ordering::SeqCst);
                    load_tracker.on_loadfile_reply(
                        acked_gen,
                        expected_gen,
                        rep.data.as_ref(),
                        is_success,
                    );
                    deferred_metadata.clear();
                    if (!is_success || load_tracker.ambiguous_unidentified)
                        && acked_gen == expected_gen
                    {
                        {
                            let mut def = deferred_load.lock().unwrap_or_else(|e| e.into_inner());
                            def.loading = false;
                            def.seek_secs = None;
                            def.pause = None;
                        }
                        loading_media.store(false, Ordering::SeqCst);
                        let err_frontend_gen = lookup_frontend_gen(&load_frontend_gens, acked_gen);
                        let msg = if load_tracker.ambiguous_unidentified {
                            "Playback load correlation was ambiguous (missing playlist_entry_id); please retry.".to_string()
                        } else {
                            format!("Failed to load media: {}", rep.error)
                        };
                        let _ = app.emit(
                            "mpv://error",
                            serde_json::json!({
                                "message": msg,
                                "loadGen": acked_gen,
                                "frontendGen": err_frontend_gen,
                            }),
                        );
                    }
                    continue;
                }
                let pending_tx = pending_replies
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&rep.request_id);
                if let Some(tx) = pending_tx {
                    let _ = tx.send(rep);
                    continue;
                }
                if rep.error == "success" || rep.error.is_empty() {
                    pending_seek
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .on_reply_success(rep.request_id);
                } else if rep.error != "property unavailable" {
                    pending_seek
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .on_reply_error(rep.request_id);
                    let _ = app.emit(
                        "mpv://command-warning",
                        serde_json::json!({ "message": format!("mpv command warning: {}", rep.error) }),
                    );
                }
            }
            Err(_) => {}
        }
    }

    pending_replies
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
    writer_task.abort();
    loop_exit_reason
        .unwrap_or("Playback engine stopped unexpectedly.")
        .to_string()
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum EndFileAction {
    ClearLoadingError(String),
    EmitEof,
    EmitOther { reason: Option<String> },
    Ignore,
}

fn classify_end_file_action(
    reason: Option<&str>,
    file_error: Option<String>,
    loading_media: bool,
    eof_emitted: bool,
) -> EndFileAction {
    match reason {
        Some("error") => EndFileAction::ClearLoadingError(
            file_error
                .map(|e| format!("Media playback failed: {e}"))
                .unwrap_or_else(|| "Media playback failed.".to_string()),
        ),
        Some("eof") => {
            if loading_media {
                EndFileAction::ClearLoadingError(
                    file_error
                        .map(|e| format!("Media playback failed: {e}"))
                        .unwrap_or_else(|| {
                            "Media ended before loading (empty or unreadable file).".to_string()
                        }),
                )
            } else if !eof_emitted {
                EndFileAction::EmitEof
            } else {
                EndFileAction::Ignore
            }
        }
        other => EndFileAction::EmitOther {
            reason: other.map(str::to_string),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eof_while_loading_clears_loading_with_error_and_respects_normal_eof() {
        // 1. Empty/unreadable stream hitting EOF while still loading -> ClearLoadingError
        assert_eq!(
            classify_end_file_action(Some("eof"), None, true, false),
            EndFileAction::ClearLoadingError(
                "Media ended before loading (empty or unreadable file).".to_string()
            )
        );
        // 2. EOF with file_error while loading -> includes error detail
        assert_eq!(
            classify_end_file_action(Some("eof"), Some("unrecognized format".into()), true, false),
            EndFileAction::ClearLoadingError("Media playback failed: unrecognized format".into())
        );
        // 3. Normal EOF after file-loaded -> EmitEof once, then Ignore duplicate
        assert_eq!(
            classify_end_file_action(Some("eof"), None, false, false),
            EndFileAction::EmitEof
        );
        assert_eq!(
            classify_end_file_action(Some("eof"), None, false, true),
            EndFileAction::Ignore
        );
    }

    #[test]
    fn init_load_tracker_preserves_pending_cold_start_loads_and_reconciles_early_start_file() {
        // 1. Controller start -> load command queued BEFORE IPC connects
        let latest_load_gen = Arc::new(AtomicU64::new(1));
        let pending_load_acks = Arc::new(Mutex::new(std::collections::VecDeque::from([(
            101u64, 1u64,
        )])));

        // 2. Tracker initializes when IPC pipe connects -> must not mark gen 1 as already acked
        let mut tracker = init_load_tracker(&latest_load_gen, &pending_load_acks);
        assert!(tracker.is_stale_for_events(1));

        // 3. start-file(10) arrives BEFORE loadfile reply on cold start
        assert!(!tracker.on_start_file(Some(10), 1));
        assert!(tracker.is_stale_for_events(1));

        // 4. loadfile reply arrives -> reconciles immediately without wedging
        let acked = consume_load_ack(&pending_load_acks, 101).expect("pending ack");
        tracker.on_loadfile_reply(
            acked,
            latest_load_gen.load(Ordering::SeqCst),
            Some(&serde_json::json!({"playlist_entry_id": 10})),
            true,
        );
        assert!(!tracker.is_stale_for_events(1));
        assert_eq!(tracker.active_ipc_load_gen, 1);
        assert_eq!(tracker.active_playlist_entry_id, Some(10));

        // 5. Repeat after mpv restart (old acks cleared, new load gen=2 queued before pipe connects)
        pending_load_acks.lock().unwrap().clear();
        latest_load_gen.store(2, Ordering::SeqCst);
        pending_load_acks.lock().unwrap().push_back((202u64, 2u64));
        let mut restarted = init_load_tracker(&latest_load_gen, &pending_load_acks);
        assert!(!restarted.on_start_file(Some(99), 2));
        let acked2 = consume_load_ack(&pending_load_acks, 202).expect("restarted ack");
        restarted.on_loadfile_reply(
            acked2,
            latest_load_gen.load(Ordering::SeqCst),
            Some(&serde_json::json!({"playlist_entry_id": 99})),
            true,
        );
        assert!(!restarted.is_stale_for_events(2));
        assert_eq!(restarted.active_ipc_load_gen, 2);
        assert_eq!(restarted.active_playlist_entry_id, Some(99));
        assert!(!restarted.accepts_end_file(Some(10), 2));
    }

    #[test]
    fn terminal_error_cleanup_clears_deferred_metadata_before_fresh_load() {
        let mut meta = DeferredLoadMetadata::default();
        let stale_tracks = vec![epilod_core::mpv_ipc::MpvTrack {
            id: 7,
            kind: "sub".into(),
            title: Some("Old".into()),
            lang: Some("eng".into()),
            codec: None,
            selected: false,
            external: false,
            is_default: false,
            forced: false,
            ff_index: None,
            demux_w: None,
            demux_h: None,
            external_filename: None,
        }];
        assert!(meta.on_tracks(stale_tracks, false, true).is_none());
        // Simulate EndFileAction::ClearLoadingError terminal cleanup
        assert!(matches!(
            classify_end_file_action(Some("eof"), None, true, false),
            EndFileAction::ClearLoadingError(_)
        ));
        meta.clear();
        assert_eq!(meta.take_on_file_loaded(), (None, None));
    }

    #[tokio::test]
    async fn read_bounded_ipc_line_rejects_oversized_and_unterminated_and_shrinks_after_spike() {
        let mut buf = Vec::with_capacity(1024);

        // 1. Normal large-but-valid line (>64 KiB) succeeds and next read shrinks capacity
        let big_valid = format!("{{\"event\":\"{}\"}}\n", "a".repeat(70 * 1024));
        let next_small = "{\"event\":\"idle\"}\n";
        let combined = format!("{big_valid}{next_small}");
        let mut reader = BufReader::new(combined.as_bytes());
        assert_eq!(
            read_bounded_ipc_line(&mut reader, &mut buf, MAX_IPC_LINE_BYTES).await,
            Ok(true)
        );
        assert!(buf.capacity() > LINE_BUF_SHRINK_THRESHOLD);
        assert_eq!(
            read_bounded_ipc_line(&mut reader, &mut buf, MAX_IPC_LINE_BYTES).await,
            Ok(true)
        );
        assert!(buf.capacity() <= LINE_BUF_SHRINK_THRESHOLD);
        assert_eq!(
            read_bounded_ipc_line(&mut reader, &mut buf, MAX_IPC_LINE_BYTES).await,
            Ok(false)
        );

        // 2. Oversized line (> limit) is rejected without allocating past limit
        let huge = vec![b'x'; 256];
        let mut huge_reader = BufReader::new(&huge[..]);
        assert!(read_bounded_ipc_line(&mut huge_reader, &mut buf, 128)
            .await
            .is_err());
        assert!(buf.is_empty());

        // 3. Unterminated partial message at EOF is rejected cleanly
        let partial = b"{\"event\":\"file-loaded\"";
        let mut partial_reader = BufReader::new(&partial[..]);
        assert!(read_bounded_ipc_line(&mut partial_reader, &mut buf, 1024)
            .await
            .is_err());
        assert!(buf.is_empty());
    }

    #[test]
    fn deferred_pause_delivery_fails_cleanly_on_full_or_closed_cmd_channel() {
        let (tx, rx) = mpsc::channel::<String>(1);
        assert!(tx.try_send("first".into()).is_ok());
        // Full channel must return Err so callers do not emit mpv://paused
        assert!(tx.try_send(set_pause_cmd(1, true)).is_err());
        drop(rx);
        // Closed channel must return Err
        assert!(tx.try_send(set_pause_cmd(2, false)).is_err());
    }
}
