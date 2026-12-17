#![cfg(windows)]

use crate::mpv::MpvController;
use crate::p2p::{P2pAutoAlignment, P2pControlCmd, P2pLocalMedia, P2pSessionHandle};
use std::sync::atomic::Ordering;
use crate::syncplay::{
    build_local_file_identity, build_peer_file_identity, is_peer_file_compatible_for_sync,
    reroll_distinct_six_digit_code, LocalFileMeta, ParticipantDto, RoomOccupancyDto,
    RoomPeerPreviewDto, SyncCommand,
};
use crate::voice::VoiceController;
use crate::windows_app::AppState;
use epilod_core::cloud_sync::{
    build_cloud_http_base, build_cloud_peek_path_with_proofs, build_cloud_ws_url,
    compute_echo_suppression_ms, compute_hold_aware_playback_plan, decode_http_response_body,
    default_peek_secret, evaluate_cloud_hold_state, file_sig_for_wire, hash_room_password,
    peek_proof_for_room, sha256_hex, should_apply_welcome_state,
    should_suppress_remote_state_in_cloud_echo, ClockSyncEstimator, CloudClientMsg,
    CloudParticipant, CloudPeekResponse, CloudPlaybackState, CloudResumeHint, CloudRoomControl,
    CloudServerMsg, DriftAction, DriftController, HybridSyncCoordinator, P2pAcceptResult,
    PendingFallbackAction, ServerAcceptResult, SyncActionKind, P2P_FAILOVER_DEADLINE_MS,
};
use epilod_core::matching::analyze_files;
use epilod_core::mpv_ipc::set_speed_cmd;
use epilod_core::p2p::{ChatFallbackPacket, ChatReactFallbackPacket, ReactionFallbackPacket};
use epilod_core::room_control::RoomControlSummary;
use epilod_core::syncplay::{
    hash_filename, hash_filesize, map_local_to_room_piecewise, map_room_to_local_piecewise,
    ReconnectPolicy, TimelineSegment, TimelineTransform, WireFileInfo,
};
use epilod_core::validation::LocalPathOptions;
use futures_util::{SinkExt, StreamExt};
use native_tls::TlsConnector as NativeTlsConnector;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_native_tls::TlsConnector;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

const MAX_CLAIM_REROLLS: u8 = 5;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const WS_SEND_TIMEOUT: Duration = Duration::from_secs(10);
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(8);
const PING_RETRY_AFTER: Duration = Duration::from_secs(3);
const PONG_DEADLINE: Duration = Duration::from_secs(6);
const WS_CLOSE_TIMEOUT: Duration = Duration::from_millis(500);
const MAX_CLOUD_QUOTA_AUTO_RETRIES: u32 = 4;
const MAX_HEALTH_PROBE_RESTARTS: u32 = 3;

fn next_quota_retry_delay_secs(quota_attempts: u32) -> Option<u64> {
    if quota_attempts >= MAX_CLOUD_QUOTA_AUTO_RETRIES {
        return None;
    }
    Some(10u64.saturating_mul(1u64 << quota_attempts.min(4)))
}

fn next_health_probe_interval_secs(restarts: u32) -> u64 {
    6u64.saturating_mul(1u64 << restarts.min(4))
}

fn encode_cloud_client_frame(msg: &CloudClientMsg) -> Option<Message> {
    serde_json::to_string(msg).ok().map(Message::Text)
}

async fn close_ws_bounded_with_timeout<S>(ws_tx: &mut S, timeout: Duration)
where
    S: SinkExt<Message> + Unpin,
{
    let _ = tokio::time::timeout(timeout, ws_tx.send(Message::Close(None))).await;
}

async fn close_ws_bounded<S>(ws_tx: &mut S)
where
    S: SinkExt<Message> + Unpin,
{
    close_ws_bounded_with_timeout(ws_tx, WS_CLOSE_TIMEOUT).await;
}

async fn drain_outbox_non_playback_with_sink<S, FP2p>(
    ws_tx: &mut S,
    outbox: &mut CloudOutbox,
    last_sent_file_none: &mut bool,
    last_sent_ready: &mut Option<(bool, bool)>,
    now_ms: f64,
    mut send_p2p: FP2p,
) -> Result<(), String>
where
    S: futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
    FP2p: FnMut(P2pControlCmd),
{
    if let Some(meta_opt) = outbox.file.as_ref() {
        if !(meta_opt.is_none() && *last_sent_file_none) {
            let wire = meta_opt.as_ref().map(to_wire_file);
            if let Some(frame) = encode_cloud_client_frame(&CloudClientMsg::File { file: wire }) {
                send_ws_bounded(ws_tx, frame).await?;
            }
            *last_sent_file_none = meta_opt.is_none();
        }
        outbox.file = None;
    }
    if let Some((is_ready, manual)) = outbox.ready {
        if *last_sent_ready != Some((is_ready, manual)) {
            if let Some(frame) =
                encode_cloud_client_frame(&CloudClientMsg::Ready { is_ready, manual })
            {
                send_ws_bounded(ws_tx, frame).await?;
            }
            *last_sent_ready = Some((is_ready, manual));
        }
        outbox.ready = None;
    }
    while let Some(chat_cmd) = outbox.chats.front() {
        match chat_cmd {
            SyncCommand::SendRatingVote {
                key,
                score,
                avatar_id,
                hearted,
            } => {
                if let Some(encoded) =
                    epilod_core::p2p::encode_epv_rating(&epilod_core::p2p::RatingVotePacket {
                        key: key.clone(),
                        score: *score,
                        avatar_id: avatar_id.clone(),
                        hearted: *hearted,
                    })
                {
                    let msg_id = format!("epv-{}-{}-{}", key, score, u8::from(*hearted));
                    if let Some(frame) = encode_cloud_client_frame(&CloudClientMsg::Chat {
                        id: msg_id,
                        text: encoded,
                        avatar_id: avatar_id.clone(),
                        reply_to_id: None,
                    }) {
                        send_ws_bounded(ws_tx, frame).await?;
                    }
                }
            }
            SyncCommand::SendRoomName { room_name } => {
                let encoded = epilod_core::p2p::encode_epn_room_name(room_name);
                let msg_id = format!("rn-{}", now_ms);
                if let Some(frame) = encode_cloud_client_frame(&CloudClientMsg::Chat {
                    id: msg_id,
                    text: encoded,
                    avatar_id: String::new(),
                    reply_to_id: None,
                }) {
                    send_ws_bounded(ws_tx, frame).await?;
                }
            }
            _ => {}
        }
        let Some(chat_cmd) = outbox.chats.pop_front() else {
            break;
        };
        match chat_cmd {
            SyncCommand::SendReaction {
                emoji,
                avatar_id,
                count,
            } => send_p2p(P2pControlCmd::SendReaction {
                emoji,
                avatar_id,
                count,
            }),
            SyncCommand::SendChat {
                id,
                text,
                avatar_id,
                reply_to_id,
            } => send_p2p(P2pControlCmd::SendChat {
                id,
                text,
                avatar_id,
                reply_to_id,
            }),
            SyncCommand::SendChatEdit {
                target_msg_id,
                text,
            } => send_p2p(P2pControlCmd::SendChatEdit {
                target_msg_id,
                text,
            }),
            SyncCommand::SendChatDelete { target_msg_id } => {
                send_p2p(P2pControlCmd::SendChatDelete { target_msg_id })
            }
            SyncCommand::SendChatReact {
                target_msg_id,
                emoji,
            } => send_p2p(P2pControlCmd::SendChatReact {
                target_msg_id,
                emoji,
            }),
            SyncCommand::SendChatSeen { last_msg_id } => {
                send_p2p(P2pControlCmd::SendChatSeen { last_msg_id })
            }
            SyncCommand::SendSubtitleShare {
                id,
                file_name,
                ext,
                lang,
                content,
            } => send_p2p(P2pControlCmd::SendSubtitleShare {
                id,
                file_name,
                ext,
                lang,
                content,
            }),
            _ => {}
        }
    }
    Ok(())
}
const STALL_RECOVERY_THRESHOLD: Duration = Duration::from_secs(4);
const FAST_CLOCK_CALIBRATION_INTERVAL: Duration = Duration::from_secs(15);
const CLOCK_RESYNC_INTERVAL: Duration = Duration::from_secs(180);
const HEALTH_EMIT_INTERVAL: Duration = Duration::from_secs(5);
const SEEK_COOLDOWN: Duration = Duration::from_secs(4);
const POST_SEEK_SETTLE: Duration = Duration::from_millis(1500);
const REMOTE_SEEK_COALESCE_FAST: Duration = Duration::from_millis(80);
const REMOTE_SEEK_COALESCE: Duration = Duration::from_millis(150);
const SEEK_TAP_DEBOUNCE: Duration = Duration::from_millis(40);
const SEEK_SCRUB_DEBOUNCE: Duration = Duration::from_millis(180);

static SHARED_TLS_CONNECTOR: LazyLock<Option<TlsConnector>> =
    LazyLock::new(|| NativeTlsConnector::new().ok().map(TlsConnector::from));

pub(crate) fn shared_tls_connector() -> Option<TlsConnector> {
    SHARED_TLS_CONNECTOR.clone()
}

fn can_use_p2p_sync(
    last_participants: &[CloudParticipant],
    active_username: &str,
    p2p: &P2pSessionHandle,
    server_caps: &HashSet<String>,
) -> bool {
    if !server_caps.contains("p2psync") {
        return false;
    }
    if !p2p.voice.all_peers_direct.load(Ordering::Relaxed) {
        return false;
    }
    let mut has_other = false;
    for p in last_participants {
        if !p.username.eq_ignore_ascii_case(active_username) {
            has_other = true;
            if !p.p2p_sync {
                return false;
            }
        }
    }
    has_other
}

fn collect_p2p_targets(
    last_participants: &[CloudParticipant],
    active_username: &str,
) -> Vec<String> {
    last_participants
        .iter()
        .filter(|p| !p.username.eq_ignore_ascii_case(active_username))
        .map(|p| p.username.clone())
        .collect()
}

fn local_file_sig(local_file: &Arc<Mutex<Option<LocalFileMeta>>>) -> Option<String> {
    let wire = local_file
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(to_wire_file));
    file_sig_for_wire(wire.as_ref())
}

fn client_caps() -> Vec<String> {
    vec![
        "readygate".to_string(),
        "clientts".to_string(),
        "status".to_string(),
        "outbox".to_string(),
        "peekproof".to_string(),
        "p2psync".to_string(),
    ]
}

#[derive(Debug, Clone)]
enum OutboxPlayback {
    Play(f64),
    Pause(f64),
    Seek(f64),
}

#[derive(Default)]
struct CloudOutbox {
    playback: Option<OutboxPlayback>,
    latest_seek: Option<f64>,
    file: Option<Option<LocalFileMeta>>,
    ready: Option<(bool, bool)>,
    chats: VecDeque<SyncCommand>,
}

impl CloudOutbox {
    fn push(&mut self, cmd: SyncCommand) {
        match cmd {
            SyncCommand::SetFile(meta) => {
                if meta.is_none() {
                    self.ready = Some((false, false));
                    self.playback = None;
                    self.latest_seek = None;
                }
                self.file = Some(meta);
            }
            SyncCommand::SetReady { is_ready, manual } => self.ready = Some((is_ready, manual)),
            SyncCommand::UserPlay(p) => {
                self.playback = Some(OutboxPlayback::Play(p));
                self.latest_seek = None;
            }
            SyncCommand::UserPause(p) => {
                self.playback = Some(OutboxPlayback::Pause(p));
                self.latest_seek = None;
            }
            SyncCommand::UserSeek(p) => {
                self.latest_seek = Some(p);
                match &mut self.playback {
                    Some(
                        OutboxPlayback::Play(pos)
                        | OutboxPlayback::Pause(pos)
                        | OutboxPlayback::Seek(pos),
                    ) => {
                        *pos = p;
                    }
                    None => {
                        self.playback = Some(OutboxPlayback::Seek(p));
                    }
                }
            }
            SyncCommand::ResetForNewFile => {
                self.file = Some(None);
                self.ready = Some((false, false));
                self.playback = None;
                self.latest_seek = None;
            }
            c @ (SyncCommand::SendChat { .. }
            | SyncCommand::SendChatEdit { .. }
            | SyncCommand::SendChatDelete { .. }
            | SyncCommand::SendChatReact { .. }
            | SyncCommand::SendChatSeen { .. }
            | SyncCommand::SendReaction { .. }
            | SyncCommand::SendRatingVote { .. }
            | SyncCommand::SendRoomName { .. }
            | SyncCommand::SendSubtitleShare { .. }) => {
                if self.chats.len() >= 20 {
                    self.chats.pop_front();
                }
                self.chats.push_back(c);
            }
            _ => {}
        }
    }

    fn is_empty(&self) -> bool {
        self.playback.is_none()
            && self.latest_seek.is_none()
            && self.file.is_none()
            && self.ready.is_none()
            && self.chats.is_empty()
    }

    /// Builds the ordered `CloudClientMsg` frames for `Welcome` reconnect without removing
    /// the queued playback intent until `send_ws_bounded` succeeds (`commit_playback_messages`).
    fn peek_playback_messages(
        &self,
        tx: TimelineTransform,
        segs: &[TimelineSegment],
        hint_room: Option<f64>,
        srv_now: Option<f64>,
    ) -> Vec<CloudClientMsg> {
        let mut out = Vec::new();
        if let Some(ref intent) = self.playback {
            let msg = match *intent {
                OutboxPlayback::Play(p) => CloudClientMsg::Play {
                    position: map_local_to_room_piecewise(p, tx, segs, hint_room),
                    client_server_ms: srv_now,
                    action_id: None,
                },
                OutboxPlayback::Pause(p) => CloudClientMsg::Pause {
                    position: map_local_to_room_piecewise(p, tx, segs, hint_room),
                    client_server_ms: srv_now,
                    action_id: None,
                },
                OutboxPlayback::Seek(p) => CloudClientMsg::Seek {
                    position: map_local_to_room_piecewise(p, tx, segs, hint_room),
                    client_server_ms: srv_now,
                    action_id: None,
                },
            };
            out.push(msg);
        } else if let Some(sk_pos) = self.latest_seek {
            out.push(CloudClientMsg::Seek {
                position: map_local_to_room_piecewise(sk_pos, tx, segs, hint_room),
                client_server_ms: srv_now,
                action_id: None,
            });
        }
        out
    }

    fn commit_playback_messages(&mut self) {
        self.latest_seek = None;
        self.playback = None;
    }
}

pub(crate) fn parse_endpoint_host_port(endpoint: &str) -> Option<(bool, String, u16)> {
    let trimmed = endpoint.trim();
    let lower = trimmed.to_ascii_lowercase();
    let (is_tls, rest) = if lower.starts_with("wss://") {
        (true, &trimmed[6..])
    } else if lower.starts_with("ws://") {
        (false, &trimmed[5..])
    } else if lower.starts_with("https://") {
        (true, &trimmed[8..])
    } else if lower.starts_with("http://") {
        (false, &trimmed[7..])
    } else {
        return None;
    };
    let host_port = rest.split('/').next().unwrap_or("");
    if host_port.is_empty()
        || host_port
            .bytes()
            .any(|b| b <= 0x20 || b >= 0x7F || matches!(b, b'@' | b'#' | b'\\'))
    {
        return None;
    }
    let (host, port) = if let Some(colon) = host_port.rfind(':') {
        let p = host_port[colon + 1..]
            .parse::<u16>()
            .unwrap_or(if is_tls { 443 } else { 80 });
        (host_port[..colon].to_string(), p)
    } else {
        (host_port.to_string(), if is_tls { 443 } else { 80 })
    };
    Some((is_tls, host, port))
}

pub async fn fetch_cloud_health(endpoint: &str) -> bool {
    fetch_cloud_path(endpoint, "/health").await
}

pub async fn prewarm_cloud(endpoint: &str, _room_code: Option<&str>) -> bool {
    fetch_cloud_path(endpoint, "/health").await
}

async fn fetch_cloud_path(endpoint: &str, path: &str) -> bool {
    let Some((is_tls, host, port)) = parse_endpoint_host_port(&build_cloud_http_base(endpoint))
    else {
        return false;
    };
    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: EpilodParty/1\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    let res = tokio::time::timeout(Duration::from_secs(4), async {
        let tcp = TcpStream::connect((host.as_str(), port)).await.ok()?;
        let _ = tcp.set_nodelay(true);
        let mut buf = Vec::with_capacity(1024);
        if is_tls {
            let connector = shared_tls_connector()?;
            let mut tls = connector.connect(&host, tcp).await.ok()?;
            tls.write_all(req.as_bytes()).await.ok()?;
            tls.flush().await.ok()?;
            tls.take(4096).read_to_end(&mut buf).await.ok()?;
        } else {
            let mut tcp = tcp;
            tcp.write_all(req.as_bytes()).await.ok()?;
            tcp.flush().await.ok()?;
            tcp.take(4096).read_to_end(&mut buf).await.ok()?;
        }
        let (status, _) = decode_http_response_body(&buf)?;
        Some(status == 200)
    })
    .await;
    matches!(res, Ok(Some(true)))
}

fn sanitize_cloud_error_message(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(idx) = rest
        .find("wss://")
        .into_iter()
        .chain(rest.find("ws://"))
        .chain(rest.find("https://"))
        .chain(rest.find("http://"))
        .chain(rest.find("epilod://"))
        .min()
    {
        out.push_str(&rest[..idx]);
        let after = &rest[idx..];
        let end = after
            .find(|c: char| c.is_whitespace() || matches!(c, ')' | ']' | '"' | '\'' | '>' | ','))
            .unwrap_or(after.len());
        rest = &after[end..];
    }
    out.push_str(rest);
    let cleaned = out
        .replace("()", "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let low = cleaned.to_ascii_lowercase();
    if cleaned.is_empty()
        || low.contains("without closing handshake")
        || low.contains("connection reset")
        || low.contains("forcibly closed")
        || low.contains("broken pipe")
    {
        return "Connection interrupted — reconnecting to room.".to_string();
    }
    if low.contains("failed to lookup address")
        || low.contains("no such host")
        || low.contains("dns error")
    {
        return "Unable to reach Epilod Cloud — check your internet connection.".to_string();
    }
    cleaned
}

fn is_internal_wire_chat_payload(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with("~EP2:")
        || t.starts_with("~EPT:")
        || t.starts_with("~EPR:")
        || t.starts_with("~EPV:")
        || t.starts_with("~EPP:")
        || t.starts_with("~EPQ:")
        || t.starts_with("~EPCR:")
        || t.starts_with("~EPCS:")
        || t.starts_with("~EPN:")
        || t.starts_with("~EPC:")
}

pub(crate) async fn connect_ws_nodelay(
    ws_url: &str,
    ws_config: tokio_tungstenite::tungstenite::protocol::WebSocketConfig,
) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, CloudSessionExit> {
    let Some((_, host, port)) = parse_endpoint_host_port(ws_url) else {
        return Err(CloudSessionExit::Error {
            message: "Invalid cloud endpoint URL".to_string(),
            was_connected: false,
        });
    };
    let connect_fut = async {
        let tcp = TcpStream::connect((host.as_str(), port))
            .await
            .map_err(|e| CloudSessionExit::Error {
                message: sanitize_cloud_error_message(&e.to_string()),
                was_connected: false,
            })?;
        let _ = tcp.set_nodelay(true);
        match tokio_tungstenite::client_async_tls_with_config(ws_url, tcp, Some(ws_config), None)
            .await
        {
            Ok((stream, _)) => Ok(stream),
            Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => {
                let status = resp.status().as_u16();
                if status == 409 {
                    return Err(CloudSessionExit::RoomFull);
                }
                if status == 429 || status == 503 {
                    return Err(CloudSessionExit::QuotaExceeded {
                        message: "Epilod Cloud is currently at capacity or rate-limited. Please retry in a moment.".to_string(),
                    });
                }
                Err(CloudSessionExit::Error {
                    message: format!("Cloud server HTTP {status}"),
                    was_connected: false,
                })
            }
            Err(e) => Err(CloudSessionExit::Error {
                message: sanitize_cloud_error_message(&e.to_string()),
                was_connected: false,
            }),
        }
    };
    match tokio::time::timeout(CONNECT_TIMEOUT, connect_fut).await {
        Ok(res) => res,
        Err(_) => Err(CloudSessionExit::Error {
            message: "Connection timed out".to_string(),
            was_connected: false,
        }),
    }
}

async fn send_ws_bounded<S>(ws_tx: &mut S, frame: Message) -> Result<(), String>
where
    S: futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
{
    match tokio::time::timeout(WS_SEND_TIMEOUT, ws_tx.send(frame)).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(e)) => Err(sanitize_cloud_error_message(&e.to_string())),
        Err(_) => Err("WebSocket send timed out".to_string()),
    }
}

fn now_epoch_ms() -> f64 {
    static ANCHOR: std::sync::OnceLock<(Instant, f64)> = std::sync::OnceLock::new();
    let (base_instant, base_epoch_ms) = *ANCHOR.get_or_init(|| {
        let epoch_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(0.0);
        (Instant::now(), epoch_ms)
    });
    base_epoch_ms + base_instant.elapsed().as_secs_f64() * 1000.0
}

fn to_wire_file(meta: &LocalFileMeta) -> WireFileInfo {
    if meta.hash_identity {
        WireFileInfo {
            name: hash_filename(&meta.name),
            size: None,
            size_hash: meta.size_bytes.map(hash_filesize),
            duration: (meta.duration_secs > 0.0).then_some(meta.duration_secs),
        }
    } else {
        WireFileInfo {
            name: meta.name.clone(),
            size: meta.size_bytes,
            size_hash: None,
            duration: (meta.duration_secs > 0.0).then_some(meta.duration_secs),
        }
    }
}

fn build_p2p_local_media(
    local_file: &Arc<Mutex<Option<LocalFileMeta>>>,
    local_media_path: &Arc<Mutex<Option<PathBuf>>>,
    has_user_alignment: &Arc<Mutex<bool>>,
) -> Option<P2pLocalMedia> {
    let id = build_local_file_identity(local_file)?;
    let path = local_media_path.lock().ok().and_then(|g| g.clone());
    let user_aligned = has_user_alignment.lock().ok().map(|g| *g).unwrap_or(false);
    let file_sig = format!(
        "{}|{:?}|{:?}|{:?}",
        id.name,
        id.size_bytes,
        id.size_hash,
        id.duration_secs.map(|d| (d * 10.0).round() as i64)
    );
    Some(P2pLocalMedia {
        file_sig,
        identity: id,
        path,
        has_user_alignment: user_aligned,
    })
}

fn reported_rtt_ms(clock: &ClockSyncEstimator) -> Option<u32> {
    clock
        .smoothed_rtt_ms()
        .or_else(|| clock.best_rtt_ms())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v.round().clamp(0.0, 9999.0) as u32)
}

fn emit_cloud_participants(
    app: &AppHandle,
    participants: &[CloudParticipant],
    local_file: &Arc<Mutex<Option<LocalFileMeta>>>,
) {
    let local_id = build_local_file_identity(local_file);
    let mut list: Vec<ParticipantDto> = participants
        .iter()
        .map(|p| {
            let peer_id = p.file.as_ref().map(build_peer_file_identity);
            let cmp = analyze_files(local_id.as_ref(), peer_id.as_ref());
            ParticipantDto {
                username: p.username.clone(),
                room: p.room.clone(),
                // Cloud participants snapshots are only broadcast on discrete events (join,
                // ready, file, lag-delta), so `p.position` freezes between broadcasts. Emit 0.0
                // (matching Syncplay's List convention) and rely on `lag_secs` for peer drift.
                position: 0.0,
                file_name: p.file.as_ref().map(|f| f.name.clone()),
                file_duration: p.file.as_ref().and_then(|f| f.duration),
                is_ready: p.is_ready,
                is_controller: p.is_controller || p.is_host || p.is_admin,
                is_host: p.is_host,
                is_admin: p.is_admin,
                file_match: cmp.status,
                source_relation: cmp.source_relation,
                duration_delta_secs: cmp.duration_delta_secs,
                suggested_fps_scale: cmp.suggested_fps_scale,
                suggested_fps_label: cmp.suggested_fps_label,
                buffering: p.buffering,
                lag_secs: p.lag_secs,
                rtt_ms: p.rtt_ms,
                in_voice: p.in_voice,
                voice_muted: p.voice_muted,
                voice_deafened: p.voice_deafened,
            }
        })
        .collect();
    list.sort_by(|a, b| a.username.cmp(&b.username));
    let _ = app.emit("sync://participants", list);
}

fn should_emit_disconnected_on_exit(emitted_terminal_error: bool) -> bool {
    !emitted_terminal_error
}

fn derive_p2p_room_psk_opt(wire: &str, password: Option<&str>) -> Option<[u8; 32]> {
    password
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| epilod_core::p2p::derive_p2p_room_psk(wire, p))
}

pub(crate) enum CloudSessionExit {
    Clean,
    RoomFull,
    RoomOccupiedCollision,
    QuotaExceeded {
        message: String,
    },
    FatalAuth {
        message: String,
    },
    Error {
        message: String,
        was_connected: bool,
    },
}

#[allow(clippy::too_many_arguments)]
pub async fn run_cloud_sync_loop(
    app: AppHandle,
    mpv: Arc<MpvController>,
    session_gen: u64,
    endpoint: String,
    username: String,
    client_id: String,
    initial_wire_room: String,
    shared_wire_room: Arc<Mutex<String>>,
    initial_six_digit: Option<String>,
    initial_claim_empty: bool,
    password: Option<String>,
    host_only: bool,
    network_opts: LocalPathOptions,
    mut rx: mpsc::Receiver<SyncCommand>,
    local_file: Arc<Mutex<Option<LocalFileMeta>>>,
    local_media_path: Arc<Mutex<Option<PathBuf>>>,
    local_ready: Arc<Mutex<bool>>,
    timeline_transform: Arc<Mutex<TimelineTransform>>,
    timeline_segments: Arc<Mutex<Vec<TimelineSegment>>>,
    has_user_alignment: Arc<Mutex<bool>>,
    align_mode: Arc<Mutex<bool>>,
    voice: Arc<Mutex<Option<Arc<VoiceController>>>>,
) {
    let mut policy = ReconnectPolicy::new();
    let mut current_wire_room = initial_wire_room;
    let mut current_six_digit = initial_six_digit;
    let mut claim_empty = initial_claim_empty;
    let mut claim_rerolls: u8 = 0;
    let mut rerolled_code_to_emit: Option<String> = None;
    let mut persisted_host_token: Option<String> = None;
    let mut last_known_room_state: Option<(f64, bool)> = None;
    let mut clock = ClockSyncEstimator::new();
    let mut outbox = CloudOutbox::default();
    let mut reconnects: u32 = 0;
    let mut quota_attempts: u32 = 0;
    let mut health_probe_restarts: u32 = 0;
    let mut emitted_terminal_error = false;

    // Hoist P2P engine outside the WS reconnect loop so voice & direct channels survive blips (T2.2).
    let (p2p_beacon_tx, mut p2p_beacon_rx) = mpsc::channel::<String>(64);
    let (p2p_align_tx, mut p2p_align_rx) = mpsc::channel::<P2pAutoAlignment>(8);
    let (p2p_reaction_fallback_tx, mut p2p_reaction_fallback_rx) =
        mpsc::channel::<ReactionFallbackPacket>(64);
    let (p2p_chat_fallback_tx, mut p2p_chat_fallback_rx) = mpsc::channel::<ChatFallbackPacket>(32);
    let (p2p_chat_react_fallback_tx, mut p2p_chat_react_fallback_rx) =
        mpsc::channel::<ChatReactFallbackPacket>(32);
    let (p2p_voice_status_tx, mut p2p_voice_status_rx) = mpsc::channel::<(bool, bool, bool)>(16);
    let (p2p_turn_req_tx, mut p2p_turn_req_rx) = mpsc::channel::<()>(8);
    let room_psk_for_wire = |wire: &str| derive_p2p_room_psk_opt(wire, password.as_deref());
    let local_ed25519_seed = crate::presence::export_dpapi_identity_for_backup()
        .ok()
        .flatten()
        .and_then(|v| epilod_core::ed25519::decode_hex_fixed::<32>(&v.ed25519_seed_hex).ok());
    let trusted_friends = app
        .try_state::<AppState>()
        .map(|s| s.presence.trusted_friends_map());
    let mut p2p_gen: u64 = 1;
    let active_p2p_gen = Arc::new(std::sync::atomic::AtomicU64::new(p2p_gen));
    let mut p2p = P2pSessionHandle::spawn_with_gen(
        app.clone(),
        username.clone(),
        current_wire_room.clone(),
        room_psk_for_wire(&current_wire_room),
        local_ed25519_seed,
        trusted_friends.clone(),
        network_opts,
        p2p_gen,
        Arc::clone(&active_p2p_gen),
        p2p_beacon_tx.clone(),
        p2p_align_tx.clone(),
        p2p_reaction_fallback_tx.clone(),
        p2p_chat_fallback_tx.clone(),
        p2p_chat_react_fallback_tx.clone(),
    );
    p2p.voice.set_cloud_channels(
        Some(p2p_voice_status_tx.clone()),
        Some(p2p_turn_req_tx.clone()),
    );
    if let Ok(guard) = voice.lock() {
        if let Some(ref vc) = *guard {
            vc.attach_p2p(Arc::clone(&p2p.voice));
        }
    }

    loop {
        let attempt = policy.attempt + 1;
        let _ = app.emit(
            "sync://status",
            serde_json::json!({
                "state": "connecting",
                "endpoint": endpoint,
                "attempt": attempt,
                "sessionGen": session_gen,
            }),
        );

        let exit = run_single_cloud_session(
            &app,
            &mpv,
            session_gen,
            &endpoint,
            &username,
            &client_id,
            &current_wire_room,
            current_six_digit.as_deref(),
            rerolled_code_to_emit.as_deref(),
            claim_empty,
            password.as_deref(),
            host_only,
            &mut persisted_host_token,
            &mut last_known_room_state,
            &mut clock,
            &mut outbox,
            reconnects,
            &mut rx,
            &local_file,
            &local_media_path,
            &local_ready,
            &timeline_transform,
            &timeline_segments,
            &has_user_alignment,
            &align_mode,
            &p2p,
            &mut p2p_beacon_rx,
            &mut p2p_align_rx,
            &mut p2p_reaction_fallback_rx,
            &mut p2p_chat_fallback_rx,
            &mut p2p_chat_react_fallback_rx,
            &mut p2p_voice_status_rx,
            &mut p2p_turn_req_rx,
        )
        .await;

        match exit {
            CloudSessionExit::Clean => break,
            CloudSessionExit::RoomFull => {
                let msg = "This room is full (16/16).".to_string();
                let _ = app.emit("sync://participants", Vec::<ParticipantDto>::new());
                let _ = app.emit("sync://error", serde_json::json!({ "message": msg }));
                let _ = app.emit(
                    "sync://status",
                    serde_json::json!({
                        "state": "error",
                        "endpoint": endpoint,
                        "message": msg,
                        "suggestBackup": false,
                        "circuitOpen": false,
                        "sessionGen": session_gen,
                    }),
                );
                emitted_terminal_error = true;
                break;
            }
            CloudSessionExit::RoomOccupiedCollision => {
                if claim_rerolls < MAX_CLAIM_REROLLS {
                    if let Some((new_code, new_wire)) =
                        reroll_distinct_six_digit_code(current_six_digit.as_deref())
                    {
                        claim_rerolls += 1;
                        current_six_digit = Some(new_code.clone());
                        current_wire_room = new_wire.clone();
                        rerolled_code_to_emit = Some(new_code);
                        if let Ok(mut guard) = shared_wire_room.lock() {
                            *guard = new_wire.clone();
                        }
                        p2p_gen = p2p_gen.wrapping_add(1).max(1);
                        active_p2p_gen.store(p2p_gen, std::sync::atomic::Ordering::Release);
                        p2p.shutdown_and_wait().await;
                        p2p = P2pSessionHandle::spawn_with_gen(
                            app.clone(),
                            username.clone(),
                            new_wire.clone(),
                            room_psk_for_wire(&new_wire),
                            local_ed25519_seed,
                            trusted_friends.clone(),
                            network_opts,
                            p2p_gen,
                            Arc::clone(&active_p2p_gen),
                            p2p_beacon_tx.clone(),
                            p2p_align_tx.clone(),
                            p2p_reaction_fallback_tx.clone(),
                            p2p_chat_fallback_tx.clone(),
                            p2p_chat_react_fallback_tx.clone(),
                        );
                        p2p.voice.set_cloud_channels(
                            Some(p2p_voice_status_tx.clone()),
                            Some(p2p_turn_req_tx.clone()),
                        );
                        if let Ok(guard) = voice.lock() {
                            if let Some(ref vc) = *guard {
                                vc.attach_p2p(Arc::clone(&p2p.voice));
                            }
                        }
                        continue;
                    }
                }
                let _ = app.emit("sync://participants", Vec::<ParticipantDto>::new());
                let _ = app.emit(
                    "sync://status",
                    serde_json::json!({
                        "state": "error",
                        "endpoint": endpoint,
                        "message": "Could not find an empty 6-digit room code. Please try again.",
                        "suggestBackup": false,
                        "circuitOpen": true,
                        "sessionGen": session_gen,
                    }),
                );
                emitted_terminal_error = true;
                break;
            }
            CloudSessionExit::QuotaExceeded { message } => {
                let _ = app.emit("sync://participants", Vec::<ParticipantDto>::new());
                let _ = app.emit("sync://error", serde_json::json!({ "message": message }));
                let _ = app.emit(
                    "sync://status",
                    serde_json::json!({
                        "state": "error",
                        "endpoint": endpoint,
                        "message": message,
                        "suggestBackup": true,
                        "circuitOpen": true,
                        "sessionGen": session_gen,
                    }),
                );
                let mut retry = false;
                if let Some(wait_secs) = next_quota_retry_delay_secs(quota_attempts) {
                    quota_attempts = quota_attempts.saturating_add(1);
                    let auto_retry_sleep = tokio::time::sleep(Duration::from_secs(wait_secs));
                    tokio::pin!(auto_retry_sleep);
                    loop {
                        tokio::select! {
                            _ = &mut auto_retry_sleep => {
                                retry = true;
                                break;
                            }
                            cmd = rx.recv() => {
                                match cmd {
                                    None => break,
                                    Some(SyncCommand::ManualRetry | SyncCommand::ForceResync) => {
                                        quota_attempts = 0;
                                        health_probe_restarts = 0;
                                        policy.manual_retry();
                                        retry = true;
                                        break;
                                    }
                                    Some(other) => outbox.push(other),
                                }
                            }
                        }
                    }
                } else {
                    while let Some(cmd) = rx.recv().await {
                        match cmd {
                            SyncCommand::ManualRetry | SyncCommand::ForceResync => {
                                quota_attempts = 0;
                                health_probe_restarts = 0;
                                policy.manual_retry();
                                retry = true;
                                break;
                            }
                            other => outbox.push(other),
                        }
                    }
                }
                if !retry {
                    break;
                }
            }
            CloudSessionExit::FatalAuth { message } => {
                let _ = app.emit("sync://participants", Vec::<ParticipantDto>::new());
                let _ = app.emit("sync://error", serde_json::json!({ "message": message }));
                let _ = app.emit(
                    "sync://status",
                    serde_json::json!({
                        "state": "error",
                        "endpoint": endpoint,
                        "message": message,
                        "suggestBackup": false,
                        "circuitOpen": true,
                        "sessionGen": session_gen,
                    }),
                );
                emitted_terminal_error = true;
                break;
            }
            CloudSessionExit::Error {
                message,
                was_connected,
            } => {
                reconnects = reconnects.saturating_add(1);
                if was_connected {
                    quota_attempts = 0;
                    health_probe_restarts = 0;
                    policy.on_connected();
                    claim_empty = false;
                    rerolled_code_to_emit = None;
                }
                let Some(wait_ms) = policy.next_delay_millis() else {
                    let clean_msg = sanitize_cloud_error_message(&message);
                    let _ = app.emit("sync://participants", Vec::<ParticipantDto>::new());
                    let _ = app.emit(
                        "sync://status",
                        serde_json::json!({
                            "state": "error",
                            "endpoint": endpoint,
                            "message": clean_msg,
                            "suggestBackup": true,
                            "circuitOpen": true,
                            "sessionGen": session_gen,
                        }),
                    );
                    let mut retry = false;
                    if health_probe_restarts < MAX_HEALTH_PROBE_RESTARTS {
                        let probe_secs = next_health_probe_interval_secs(health_probe_restarts);
                        let mut health_probe =
                            tokio::time::interval(Duration::from_secs(probe_secs));
                        health_probe
                            .set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                        health_probe.tick().await;
                        loop {
                            tokio::select! {
                                _ = health_probe.tick() => {
                                    if fetch_cloud_health(&endpoint).await {
                                        health_probe_restarts = health_probe_restarts.saturating_add(1);
                                        policy.manual_retry();
                                        retry = true;
                                        break;
                                    }
                                }
                                cmd = rx.recv() => {
                                    match cmd {
                                        None => break,
                                        Some(SyncCommand::ManualRetry | SyncCommand::ForceResync) => {
                                            quota_attempts = 0;
                                            health_probe_restarts = 0;
                                            policy.manual_retry();
                                            retry = true;
                                            break;
                                        }
                                        Some(other) => outbox.push(other),
                                    }
                                }
                            }
                        }
                    } else {
                        while let Some(cmd) = rx.recv().await {
                            match cmd {
                                SyncCommand::ManualRetry | SyncCommand::ForceResync => {
                                    quota_attempts = 0;
                                    health_probe_restarts = 0;
                                    policy.manual_retry();
                                    retry = true;
                                    break;
                                }
                                other => outbox.push(other),
                            }
                        }
                    }
                    if !retry {
                        break;
                    }
                    continue;
                };

                let suggest_backup = policy.suggest_backup();
                let wait_secs_rounded = wait_ms.div_ceil(1000).max(1);
                let _ = app.emit(
                    "sync://status",
                    serde_json::json!({
                        "state": "reconnecting",
                        "endpoint": endpoint,
                        "attempt": policy.attempt,
                        "retryInSecs": wait_secs_rounded,
                        "suggestBackup": suggest_backup,
                        "sessionGen": session_gen,
                    }),
                );

                let sleep = tokio::time::sleep(Duration::from_millis(wait_ms));
                tokio::pin!(sleep);
                let mut should_exit = false;
                loop {
                    tokio::select! {
                        _ = &mut sleep => break,
                        cmd = rx.recv() => {
                            match cmd {
                                None => { should_exit = true; break; }
                                Some(SyncCommand::ManualRetry | SyncCommand::ForceResync) => {
                                    quota_attempts = 0;
                                    health_probe_restarts = 0;
                                    policy.manual_retry();
                                    break;
                                }
                                Some(other) => outbox.push(other),
                            }
                        }
                    }
                }
                if should_exit {
                    break;
                }
            }
        }
    }

    active_p2p_gen.store(0, std::sync::atomic::Ordering::Release);
    p2p.shutdown_and_wait().await;
    if should_emit_disconnected_on_exit(emitted_terminal_error) {
        let _ = app.emit(
            "sync://status",
            serde_json::json!({
                "state": "disconnected",
                "sessionGen": session_gen,
            }),
        );
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_single_cloud_session(
    app: &AppHandle,
    mpv: &Arc<MpvController>,
    session_gen: u64,
    endpoint: &str,
    username: &str,
    client_id: &str,
    wire_room: &str,
    six_digit: Option<&str>,
    rerolled_code: Option<&str>,
    claim_empty: bool,
    password: Option<&str>,
    host_only: bool,
    persisted_host_token: &mut Option<String>,
    last_known_room_state: &mut Option<(f64, bool)>,
    clock: &mut ClockSyncEstimator,
    outbox: &mut CloudOutbox,
    reconnects: u32,
    rx: &mut mpsc::Receiver<SyncCommand>,
    local_file: &Arc<Mutex<Option<LocalFileMeta>>>,
    local_media_path: &Arc<Mutex<Option<PathBuf>>>,
    local_ready: &Arc<Mutex<bool>>,
    timeline_transform: &Arc<Mutex<TimelineTransform>>,
    timeline_segments: &Arc<Mutex<Vec<TimelineSegment>>>,
    has_user_alignment: &Arc<Mutex<bool>>,
    align_mode: &Arc<Mutex<bool>>,
    p2p: &P2pSessionHandle,
    p2p_beacon_rx: &mut mpsc::Receiver<String>,
    p2p_align_rx: &mut mpsc::Receiver<P2pAutoAlignment>,
    p2p_reaction_fallback_rx: &mut mpsc::Receiver<ReactionFallbackPacket>,
    p2p_chat_fallback_rx: &mut mpsc::Receiver<ChatFallbackPacket>,
    p2p_chat_react_fallback_rx: &mut mpsc::Receiver<ChatReactFallbackPacket>,
    p2p_voice_status_rx: &mut mpsc::Receiver<(bool, bool, bool)>,
    p2p_turn_req_rx: &mut mpsc::Receiver<()>,
) -> CloudSessionExit {
    let mut ws_url = build_cloud_ws_url(endpoint, wire_room);
    if reconnects > 0 {
        ws_url.push_str("&reconn=1");
    }
    let tls_active = endpoint.to_ascii_lowercase().starts_with("wss://");

    let ws_config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig {
        max_message_size: Some(64 * 1024),
        max_frame_size: Some(64 * 1024),
        ..Default::default()
    };

    let ws_stream = match connect_ws_nodelay(&ws_url, ws_config).await {
        Ok(stream) => stream,
        Err(exit) => return exit,
    };

    let (mut ws_tx, mut ws_rx) = ws_stream.split();

    let send_msg = |msg: &CloudClientMsg| -> Option<Message> {
        serde_json::to_string(msg).ok().map(Message::Text)
    };

    // Send hello + initial clock-sync ping immediately.
    let initial_file = local_file
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(to_wire_file));
    let initial_file_is_none = initial_file.is_none();
    let initial_ready = local_ready.lock().ok().map(|g| *g).unwrap_or(false);
    let trimmed_pw = password.map(str::trim).filter(|p| !p.is_empty());
    let password_hash = trimmed_pw.map(|p| hash_room_password(wire_room, p));
    let peek_secret = default_peek_secret(wire_room, six_digit, trimmed_pw);
    let peek_proof = peek_proof_for_room(wire_room, peek_secret);
    let peek_proof_hash = sha256_hex(&peek_proof);
    let resume_hint =
        last_known_room_state.map(|(position, paused)| CloudResumeHint { position, paused });

    let hello_sent_at_ms = now_epoch_ms();
    let hello = CloudClientMsg::Hello {
        username: username.to_string(),
        claim_empty,
        host_only,
        password_hash,
        host_token: persisted_host_token.clone(),
        file: initial_file,
        is_ready: initial_ready,
        resume: resume_hint,
        caps: Some(client_caps()),
        client_version: Some(env!("CARGO_PKG_VERSION").to_string()),
        peek_proof_hash: Some(peek_proof_hash),
        client_ms: Some(hello_sent_at_ms),
        client_id: Some(client_id.to_string()),
        in_voice: p2p.voice.in_voice.load(std::sync::atomic::Ordering::Acquire),
        voice_muted: p2p.voice.muted.load(std::sync::atomic::Ordering::Acquire),
        voice_deafened: p2p.voice.deafened.load(std::sync::atomic::Ordering::Acquire),
    };
    if let Some(frame) = send_msg(&hello) {
        if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
            return CloudSessionExit::Error {
                message,
                was_connected: false,
            };
        }
    }
    let mut last_sent_file_none = initial_file_is_none;
    let mut last_sent_ready: Option<(bool, bool)> = Some((initial_ready, false));

    let drift_ctrl = DriftController::cloud_resilient();
    let mut active_username = username.to_string();
    let mut was_connected = false;
    let mut needs_initial_media_sync = false;
    let mut last_state: Option<CloudPlaybackState> = None;
    let mut party_speed: f64 = 1.0;
    let mut last_participants: Vec<CloudParticipant> = Vec::new();
    let mut known_peers: HashSet<String> = HashSet::new();
    let mut server_caps: HashSet<String> = HashSet::new();
    let mut current_control = CloudRoomControl {
        host_control_active: host_only,
        local_is_host: host_only,
        local_is_admin: false,
        host_username: host_only.then(|| username.to_string()),
        admin_usernames: Vec::new(),
        session_elapsed_ms: None,
        coordinator_username: None,
        coordinator_epoch: None,
    };
    let mut is_scrubbing = false;
    let mut scrubbing_started_at: Option<Instant> = None;
    let mut waiting_hold = false;
    let mut soft_speed_active = false;
    let mut last_speed: f64 = 1.0;
    let mut last_applied_mpv_speed: f64 = 1.0;
    let mut last_local_action_at: Option<Instant> = None;
    let mut awaiting_self_echo = false;
    let mut last_seek_dispatched_at: Option<Instant> = None;
    let mut pause_mismatch_ticks: u8 = 0;
    let mut drift_breach_ticks: u8 = 0;
    let mut seek_breach_ticks: u8 = 0;
    let mut force_snap_next_state = false;
    let mut extra_pings_left: u8 = 1;
    let mut awaiting_pong_since: Option<Instant> = None;
    let mut sent_ping_retry = false;
    let mut last_buffering_sent = mpv.is_buffering();
    let mut unparseable_count: u32 = 0;
    let mut unparseable_window_start = Instant::now();
    let mut warned_newer_server = false;
    let mut last_drift_secs: f64 = 0.0;
    let mut last_reported_drift_secs: Option<f64> = None;
    let mut last_reported_rtt_ms: Option<u32> = None;
    let mut last_status_sent_at: Option<Instant> = None;
    let mut pending_seek_pos: Option<f64> = None;
    let mut pending_seek_deadline: Option<tokio::time::Instant> = None;
    let mut last_seek_sent_at: Option<Instant> = None;
    let mut pending_remote_state: Option<CloudPlaybackState> = None;
    let mut pending_remote_deadline: Option<tokio::time::Instant> = None;
    let mut last_remote_seek_applied_at: Option<Instant> = None;
    let (p2p_sync_tx, mut p2p_sync_rx) = mpsc::channel::<crate::p2p::P2pSyncInboundEvent>(128);
    p2p.voice.set_sync_event_tx(Some(p2p_sync_tx));
    let mut hybrid_sync = HybridSyncCoordinator::new();
    let mut next_action_id_seq: u64 = 1;
    let mut next_action_id = |actor: &str| -> String {
        let id = format!("{actor}:{next_action_id_seq}");
        next_action_id_seq = next_action_id_seq.saturating_add(1);
        id
    };

    // Local-only 500ms drift monitor (does NOT send network traffic — keeps DO hibernating!).
    let mut local_drift_tick = tokio::time::interval(Duration::from_millis(500));
    local_drift_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    // Lightweight edge ping every 20s (handled by DO auto-response with 0 compute wake-up!).
    let mut keepalive_tick = tokio::time::interval(KEEPALIVE_INTERVAL);
    keepalive_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    keepalive_tick.tick().await;

    // Fast 15s clock calibration while only high-RTT / cold-start samples are available.
    let mut fast_clock_tick = tokio::time::interval(FAST_CLOCK_CALIBRATION_INTERVAL);
    fast_clock_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    fast_clock_tick.tick().await;

    // Periodic JSON ping every 3 min to keep ClockSyncEstimator calibrated across route changes.
    let mut clock_resync_tick = tokio::time::interval(CLOCK_RESYNC_INTERVAL);
    clock_resync_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    clock_resync_tick.tick().await;

    // 5s health telemetry & sparse peer status tick.
    let mut health_status_tick = tokio::time::interval(HEALTH_EMIT_INTERVAL);
    health_status_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    health_status_tick.tick().await;

    let exit_reason = loop {
        let seek_sleep = async {
            match pending_seek_deadline {
                Some(dl) => tokio::time::sleep_until(dl).await,
                None => std::future::pending::<()>().await,
            }
        };
        let remote_seek_sleep = async {
            match pending_remote_deadline {
                Some(dl) => tokio::time::sleep_until(dl).await,
                None => std::future::pending::<()>().await,
            }
        };
        let p2p_now_ms = p2p.voice.start_instant.elapsed().as_secs_f64() * 1000.0;
        let next_fallback_ms = hybrid_sync.next_fallback_deadline_ms();
        let next_checkpoint_ms = if hybrid_sync.is_coordinator(&active_username) {
            hybrid_sync.next_lazy_checkpoint_ms()
        } else {
            None
        };
        let next_hybrid_ms = match (next_fallback_ms, next_checkpoint_ms) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let hybrid_sleep = async move {
            match next_hybrid_ms {
                Some(target_ms) => {
                    let wait_ms = (target_ms - p2p_now_ms).max(0.0);
                    tokio::time::sleep(Duration::from_secs_f64(wait_ms / 1000.0)).await;
                }
                None => std::future::pending::<()>().await,
            }
        };
        tokio::select! {
            _ = hybrid_sleep => {
                let now_ms = p2p.voice.start_instant.elapsed().as_secs_f64() * 1000.0;
                let srv_ms_now = clock.estimated_server_ms(now_epoch_ms());
                let mut fb_err: Option<String> = None;
                for fb in hybrid_sync.take_expired_fallbacks(now_ms) {
                    let msg = match fb.kind {
                        SyncActionKind::Play => CloudClientMsg::Play {
                            position: fb.position,
                            client_server_ms: Some(srv_ms_now),
                            action_id: Some(fb.action_id),
                        },
                        SyncActionKind::Pause => CloudClientMsg::Pause {
                            position: fb.position,
                            client_server_ms: Some(srv_ms_now),
                            action_id: Some(fb.action_id),
                        },
                        SyncActionKind::Seek | SyncActionKind::Resync => CloudClientMsg::Seek {
                            position: fb.position,
                            client_server_ms: Some(srv_ms_now),
                            action_id: Some(fb.action_id),
                        },
                    };
                    if let Some(frame) = send_msg(&msg) {
                        if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                            fb_err = Some(message);
                            break;
                        }
                    }
                }
                if let Some(message) = fb_err {
                    break CloudSessionExit::Error {
                        message,
                        was_connected,
                    };
                }
                if hybrid_sync.is_coordinator(&active_username)
                    && hybrid_sync.needs_lazy_checkpoint(now_ms)
                {
                    let (cp_pos, cp_paused) = if let Some(ref st) = last_state {
                        let srv_now = clock.estimated_server_ms(now_epoch_ms());
                        (st.projected_position(srv_now), st.paused)
                    } else {
                        let snap = mpv.snapshot();
                        let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                        let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                        (map_local_to_room_piecewise(snap.position, tx, &segs, None), snap.paused)
                    };
                    if let Some(frame) = send_msg(&CloudClientMsg::SyncCheckpoint {
                        position: cp_pos,
                        paused: cp_paused,
                        seq: hybrid_sync.seq,
                    }) {
                        if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                            break CloudSessionExit::Error {
                                message,
                                was_connected,
                            };
                        }
                        hybrid_sync.mark_server_synced();
                    }
                }
            }
            Some(p2p_ev) = p2p_sync_rx.recv() => {
                let now_ms = p2p.voice.start_instant.elapsed().as_secs_f64() * 1000.0;
                match p2p_ev {
                    crate::p2p::P2pSyncInboundEvent::Acked { action_id } => {
                        if hybrid_sync.cancel_fallback(&action_id) > 0
                            && hybrid_sync.is_coordinator(&active_username)
                        {
                            awaiting_self_echo = false;
                        }
                    }
                    crate::p2p::P2pSyncInboundEvent::ClockPong {
                        peer_key,
                        session_id,
                        t1,
                        t2_mono,
                        t3_mono,
                        t4,
                    } => {
                        hybrid_sync.record_peer_clock_pong(&peer_key, session_id, t1, t2_mono, t3_mono, t4);
                    }
                    crate::p2p::P2pSyncInboundEvent::SyncRejected {
                        sender,
                        action_id,
                        reason: _,
                    } => {
                        hybrid_sync.cancel_fallback(&action_id);
                        awaiting_self_echo = false;
                        force_snap_next_state = true;
                        last_local_action_at = None;
                        let _ = app.emit(
                            "sync://server-override",
                            serde_json::json!({ "setBy": sender }),
                        );
                    }
                    crate::p2p::P2pSyncInboundEvent::SyncPlayBlocked {
                        sender: _,
                        action_id,
                        unready_users,
                    } => {
                        hybrid_sync.cancel_fallback(&action_id);
                        let msg_load_origin = mpv.current_load_identity();
                        awaiting_self_echo = false;
                        force_snap_next_state = true;
                        last_local_action_at = None;
                        let _ = mpv.apply_sync_pause_for_identity(app, true, msg_load_origin);
                        let _ = app.emit(
                            "sync://play-blocked",
                            serde_json::json!({ "usernames": unready_users }),
                        );
                    }
                    crate::p2p::P2pSyncInboundEvent::SyncRequest {
                        sender,
                        action,
                        position,
                        action_id,
                        epoch,
                        sender_mono_ms: _,
                        file_sig,
                    } => {
                        if !hybrid_sync.is_coordinator(&active_username) {
                            continue;
                        }
                        let sender_allowed = if !current_control.host_control_active {
                            true
                        } else {
                            let is_host = current_control
                                .host_username
                                .as_deref()
                                .is_some_and(|h| h.eq_ignore_ascii_case(&sender));
                            let is_admin = current_control
                                .admin_usernames
                                .iter()
                                .any(|a| a.eq_ignore_ascii_case(&sender));
                            is_host || is_admin
                        };
                        if !sender_allowed || epoch < hybrid_sync.epoch {
                            p2p.try_send(P2pControlCmd::SendSyncRejected {
                                target_peer: sender,
                                action_id,
                                reason: "rejected".to_string(),
                            });
                            continue;
                        }
                        let expected_fsig = local_file_sig(local_file);
                        if let (Some(msig), Some(esig)) = (file_sig.as_deref(), expected_fsig.as_deref()) {
                            if msig != esig {
                                p2p.try_send(P2pControlCmd::SendSyncRejected {
                                    target_peer: sender,
                                    action_id,
                                    reason: "file_mismatch".to_string(),
                                });
                                continue;
                            }
                        }
                        if !hybrid_sync.record_action_id(&action_id) {
                            continue;
                        }
                        if action == "play" {
                            let blocked_users: Vec<String> = last_participants
                                .iter()
                                .filter(|p| {
                                    !p.username.eq_ignore_ascii_case(&sender)
                                        && p.manual_not_ready
                                        && !p.is_ready
                                })
                                .map(|p| p.username.clone())
                                .collect();
                            if !blocked_users.is_empty() {
                                p2p.try_send(P2pControlCmd::SendSyncPlayBlocked {
                                    target_peer: sender,
                                    action_id,
                                    unready_users: blocked_users,
                                });
                                continue;
                            }
                        }
                        let paused = action == "pause"
                            || (action == "seek" && last_state.as_ref().is_some_and(|s| s.paused));
                        let do_seek = action == "seek";
                        let seq = hybrid_sync.next_seq();
                        hybrid_sync.mark_p2p_mutation(now_ms);
                        let srv_ms = clock.estimated_server_ms(now_epoch_ms());
                        let prev_pos = last_state.as_ref().map(|s| s.position).unwrap_or(position);
                        let next_state = CloudPlaybackState {
                            position,
                            paused,
                            seq: hybrid_sync.last_server_seq,
                            server_time_ms: srv_ms,
                            set_by: Some(sender.clone()),
                            do_seek,
                            speed: Some(party_speed),
                        };
                        last_state = Some(next_state.clone());
                        *last_known_room_state = Some((position, paused));
                        let _ = app.emit(
                            "sync://room-state",
                            serde_json::json!({ "position": position, "paused": paused }),
                        );
                        let has_local_file = local_file.lock().ok().is_some_and(|g| g.is_some());
                        let in_align_mode = align_mode.lock().ok().map(|g| *g).unwrap_or(false);
                        if has_local_file && !is_scrubbing && !in_align_mode && !mpv.is_loading_media() {
                            if do_seek {
                                let _ = app.emit(
                                    "sync://peer-seek",
                                    serde_json::json!({
                                        "username": sender,
                                        "deltaSecs": position - prev_pos,
                                        "positionSecs": position,
                                    }),
                                );
                            }
                            if apply_remote_playback_state(
                                app,
                                mpv,
                                &next_state,
                                clock,
                                &drift_ctrl,
                                timeline_transform,
                                timeline_segments,
                                local_media_duration(local_file),
                                &mut waiting_hold,
                            ) {
                                last_seek_dispatched_at = Some(Instant::now());
                            }
                        }
                        let targets = collect_p2p_targets(&last_participants, &active_username);
                        if !targets.is_empty() {
                            p2p.try_send(P2pControlCmd::SendSyncState {
                                position,
                                paused,
                                seq,
                                epoch: hybrid_sync.epoch,
                                do_seek,
                                speed: Some(party_speed),
                                action_id: Some(action_id),
                                reason: Some(action),
                                file_sig: local_file_sig(local_file),
                                targets,
                            });
                        }
                    }
                    crate::p2p::P2pSyncInboundEvent::SyncState {
                        sender,
                        position,
                        paused,
                        seq,
                        epoch,
                        do_seek,
                        speed,
                        action_id,
                        reason: _,
                        sender_mono_ms,
                        sender_session_id,
                        file_sig,
                    } => {
                        let coord_name = hybrid_sync
                            .coordinator_username
                            .clone()
                            .or_else(|| current_control.coordinator_username.clone())
                            .unwrap_or_default();
                        let expected_fsig = local_file_sig(local_file);
                        match hybrid_sync.accept_p2p_state(
                            &sender,
                            &coord_name,
                            epoch,
                            seq,
                            action_id.as_deref(),
                            file_sig.as_deref(),
                            expected_fsig.as_deref(),
                            now_ms,
                        ) {
                            P2pAcceptResult::RejectedFileMismatch => {
                                if let Some(ref aid) = action_id {
                                    hybrid_sync.cancel_fallback(aid);
                                }
                            }
                            P2pAcceptResult::DuplicateAction
                            | P2pAcceptResult::RejectedStaleEpochOrSeq
                            | P2pAcceptResult::RejectedSpoofedSender => {}
                            P2pAcceptResult::Accepted { .. } => {
                                let is_self_action = action_id.as_deref().is_some_and(|aid| {
                                    hybrid_sync.cancel_fallback(aid) > 0
                                });
                                let sender_key = sender.to_ascii_lowercase();
                                let peer_est = hybrid_sync.estimate_peer_mono_ms(
                                    &sender_key,
                                    sender_session_id,
                                    now_ms,
                                );
                                if !paused && peer_est.is_none() {
                                    p2p.try_send(P2pControlCmd::SendSyncClockPing {
                                        peer_key: sender_key,
                                    });
                                }
                                let now_srv_ms = clock.estimated_server_ms(now_epoch_ms());
                                let age_ms = peer_est
                                    .map(|est| (est - sender_mono_ms).clamp(0.0, 2000.0))
                                    .unwrap_or(0.0);
                                let prev_pos = last_state.as_ref().map(|s| s.position).unwrap_or(position);
                                if let Some(sp) = speed {
                                    let clamped = sp.clamp(0.5, 2.0);
                                    if (clamped - party_speed).abs() > 0.01 {
                                        party_speed = clamped;
                                        let _ = app.emit(
                                            "sync://party-speed",
                                            serde_json::json!({ "speed": party_speed, "username": sender }),
                                        );
                                        let tx_cur = timeline_transform
                                            .lock()
                                            .ok()
                                            .map(|g| *g)
                                            .unwrap_or_default();
                                        let eff = tx_cur.effective_speed(party_speed);
                                        last_applied_mpv_speed = eff;
                                        let req = mpv.next_request_id();
                                        let _ = mpv.send_command(set_speed_cmd(req, eff));
                                    }
                                }
                                let next_state = CloudPlaybackState {
                                    position,
                                    paused,
                                    seq: hybrid_sync.last_server_seq,
                                    server_time_ms: now_srv_ms - age_ms,
                                    set_by: Some(sender.clone()),
                                    do_seek,
                                    speed: Some(party_speed),
                                };
                                last_state = Some(next_state.clone());
                                *last_known_room_state = Some((position, paused));
                                let _ = app.emit(
                                    "sync://room-state",
                                    serde_json::json!({ "position": position, "paused": paused }),
                                );
                                if is_self_action {
                                    awaiting_self_echo = false;
                                } else {
                                    awaiting_self_echo = false;
                                    last_local_action_at = None;
                                    let has_local_file =
                                        local_file.lock().ok().is_some_and(|g| g.is_some());
                                    let in_align_mode =
                                        align_mode.lock().ok().map(|g| *g).unwrap_or(false);
                                    if has_local_file
                                        && !is_scrubbing
                                        && !in_align_mode
                                        && !mpv.is_loading_media()
                                    {
                                        if do_seek {
                                            let _ = app.emit(
                                                "sync://peer-seek",
                                                serde_json::json!({
                                                    "username": sender,
                                                    "deltaSecs": position - prev_pos,
                                                    "positionSecs": position,
                                                }),
                                            );
                                        }
                                        let coalesce_window = if last_remote_seek_applied_at
                                            .is_some_and(|t| t.elapsed() < Duration::from_millis(250))
                                        {
                                            REMOTE_SEEK_COALESCE
                                        } else {
                                            REMOTE_SEEK_COALESCE_FAST
                                        };
                                        let coalesce_remote_seek = do_seek
                                            && last_remote_seek_applied_at
                                                .is_some_and(|t| t.elapsed() < coalesce_window);
                                        if coalesce_remote_seek {
                                            pending_remote_state = Some(next_state);
                                            if pending_remote_deadline.is_none() {
                                                pending_remote_deadline =
                                                    Some(tokio::time::Instant::now() + coalesce_window);
                                            }
                                        } else {
                                            pending_remote_state = None;
                                            pending_remote_deadline = None;
                                            if apply_remote_playback_state(
                                                app,
                                                mpv,
                                                &next_state,
                                                clock,
                                                &drift_ctrl,
                                                timeline_transform,
                                                timeline_segments,
                                                local_media_duration(local_file),
                                                &mut waiting_hold,
                                            ) {
                                                let now_inst = Instant::now();
                                                last_seek_dispatched_at = Some(now_inst);
                                                if do_seek {
                                                    last_remote_seek_applied_at = Some(now_inst);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            _ = remote_seek_sleep => {
                pending_remote_deadline = None;
                if let Some(st) = pending_remote_state.take() {
                    let has_local_file = local_file.lock().ok().is_some_and(|g| g.is_some());
                    let in_align_mode = align_mode.lock().ok().map(|g| *g).unwrap_or(false);
                    if has_local_file
                        && !is_scrubbing
                        && !in_align_mode
                        && !mpv.is_loading_media()
                        && apply_remote_playback_state(
                            app,
                            mpv,
                            &st,
                            clock,
                            &drift_ctrl,
                            timeline_transform,
                            timeline_segments,
                            local_media_duration(local_file),
                            &mut waiting_hold,
                        )
                    {
                        let now_inst = Instant::now();
                        last_seek_dispatched_at = Some(now_inst);
                        last_remote_seek_applied_at = Some(now_inst);
                    }
                }
            }

            _ = seek_sleep => {
                pending_seek_deadline = None;
                if let Some(local_pos) = pending_seek_pos.take() {
                    awaiting_self_echo = true;
                    last_local_action_at = Some(Instant::now());
                    let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                    let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                    let hint_room = last_state
                        .as_ref()
                        .map(|s| s.projected_position(clock.estimated_server_ms(now_epoch_ms())));
                    let room_pos = map_local_to_room_piecewise(local_pos, tx, &segs, hint_room);
                    let srv_ms = clock.estimated_server_ms(now_epoch_ms());
                    let aid = next_action_id(&active_username);
                    hybrid_sync.record_action_id(&aid);
                    let p2p_now_ms = p2p.voice.start_instant.elapsed().as_secs_f64() * 1000.0;
                    let mut sent_p2p = false;
                    if can_use_p2p_sync(&last_participants, &active_username, &p2p, &server_caps) {
                        if hybrid_sync.is_coordinator(&active_username) {
                            let targets = collect_p2p_targets(&last_participants, &active_username);
                            let seq = hybrid_sync.next_seq();
                            let paused_now = last_state.as_ref().is_some_and(|s| s.paused);
                            if p2p.try_send_checked(P2pControlCmd::SendSyncState {
                                position: room_pos,
                                paused: paused_now,
                                seq,
                                epoch: hybrid_sync.epoch,
                                do_seek: true,
                                speed: Some(party_speed),
                                action_id: Some(aid.clone()),
                                reason: Some("seek".to_string()),
                                file_sig: local_file_sig(local_file),
                                targets,
                            }) {
                                hybrid_sync.mark_p2p_mutation(p2p_now_ms);
                                last_state = Some(CloudPlaybackState {
                                    position: room_pos,
                                    paused: paused_now,
                                    seq: hybrid_sync.last_server_seq,
                                    server_time_ms: srv_ms,
                                    set_by: Some(active_username.clone()),
                                    do_seek: true,
                                    speed: Some(party_speed),
                                });
                                *last_known_room_state = Some((room_pos, paused_now));
                                let _ = app.emit(
                                    "sync://room-state",
                                    serde_json::json!({ "position": room_pos, "paused": paused_now }),
                                );
                                hybrid_sync.schedule_fallback(PendingFallbackAction {
                                    action_id: aid.clone(),
                                    kind: SyncActionKind::Seek,
                                    position: room_pos,
                                    deadline_ms: p2p_now_ms + P2P_FAILOVER_DEADLINE_MS,
                                    sent_via_p2p: true,
                                });
                                sent_p2p = true;
                            }
                        } else if let Some(coord) = hybrid_sync.coordinator_username.clone() {
                            if p2p.try_send_checked(P2pControlCmd::SendSyncRequest {
                                action: "seek".to_string(),
                                position: room_pos,
                                action_id: aid.clone(),
                                epoch: hybrid_sync.epoch,
                                file_sig: local_file_sig(local_file),
                                targets: vec![coord],
                            }) {
                                hybrid_sync.schedule_fallback(PendingFallbackAction {
                                    action_id: aid.clone(),
                                    kind: SyncActionKind::Seek,
                                    position: room_pos,
                                    deadline_ms: p2p_now_ms + P2P_FAILOVER_DEADLINE_MS,
                                    sent_via_p2p: true,
                                });
                                sent_p2p = true;
                            }
                        }
                    }
                    last_seek_sent_at = Some(Instant::now());
                    if !sent_p2p {
                        if let Some(frame) = send_msg(&CloudClientMsg::Seek {
                            position: room_pos,
                            client_server_ms: Some(srv_ms),
                            action_id: Some(aid),
                        }) {
                            if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                break CloudSessionExit::Error {
                                    message,
                                    was_connected,
                                };
                            }
                        }
                    }
                }
            }

            _ = local_drift_tick.tick() => {
                if let Some(since) = awaiting_pong_since {
                    let elapsed = since.elapsed();
                    if elapsed >= PONG_DEADLINE {
                        break CloudSessionExit::Error {
                            message: "Connection stalled (keepalive timeout)".to_string(),
                            was_connected,
                        };
                    }
                    if elapsed >= PING_RETRY_AFTER && !sent_ping_retry {
                        sent_ping_retry = true;
                        if let Err(message) =
                            send_ws_bounded(&mut ws_tx, Message::Text("ping".to_string())).await
                        {
                            break CloudSessionExit::Error {
                                message,
                                was_connected,
                            };
                        }
                    }
                }
                if is_scrubbing
                    && scrubbing_started_at
                        .is_some_and(|t| t.elapsed() >= Duration::from_secs(12))
                {
                    is_scrubbing = false;
                    scrubbing_started_at = None;
                }
                if is_scrubbing || mpv.is_loading_media() || mpv.is_seeking() {
                    continue;
                }
                if local_file.lock().ok().is_none_or(|g| g.is_none()) {
                    continue;
                }
                if align_mode.lock().ok().map(|g| *g).unwrap_or(false) {
                    continue;
                }
                let Some(ref st) = last_state else { continue };
                let server_now = clock.estimated_server_ms(now_epoch_ms());
                let room_pos = st.projected_position(server_now);
                *last_known_room_state = Some((room_pos, st.paused));
                let _ = app.emit(
                    "sync://room-state",
                    serde_json::json!({ "position": room_pos, "paused": st.paused }),
                );
                if needs_initial_media_sync && local_file.lock().ok().is_some_and(|g| g.is_some()) {
                    needs_initial_media_sync = false;
                    let did_seek = apply_welcome_playback_state(
                        app,
                        mpv,
                        st,
                        clock,
                        timeline_transform,
                        timeline_segments,
                        local_media_duration(local_file),
                        &mut waiting_hold,
                        reconnects > 0,
                    );
                    if did_seek {
                        last_seek_dispatched_at = Some(Instant::now());
                    }
                    continue;
                }
                let echo_ms = compute_echo_suppression_ms(
                    clock.last_rtt_ms().or_else(|| clock.best_rtt_ms()),
                    awaiting_self_echo,
                );
                let in_echo = last_local_action_at
                    .is_some_and(|t| t.elapsed() < Duration::from_millis(echo_ms));
                if in_echo {
                    continue;
                }
                awaiting_self_echo = false;
                let tick_load_origin = mpv.current_load_identity();
                let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                let local_dur = local_file
                    .lock()
                    .ok()
                    .and_then(|g| g.as_ref().map(|f| f.duration_secs))
                    .filter(|d| *d > 0.0);
                let hold_eval =
                    evaluate_cloud_hold_state(room_pos, st.paused, tx, &segs, local_dur);
                let target_local = hold_eval.target_local;
                let snap = mpv.snapshot();

                if hold_eval.is_hold {
                    seek_breach_ticks = 0;
                    drift_breach_ticks = 0;
                    pause_mismatch_ticks = 0;
                    let base_speed = tx.effective_speed(party_speed);
                    if soft_speed_active || (last_applied_mpv_speed - base_speed).abs() > 0.0005 {
                        soft_speed_active = false;
                        last_speed = 1.0;
                        last_applied_mpv_speed = base_speed;
                        let req = mpv.next_request_id();
                        let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                    }
                    if !snap.paused {
                        let _ = mpv.apply_sync_pause_for_identity(app, true, tick_load_origin);
                    }
                    if !waiting_hold && (target_local - snap.position).abs() > 0.25 {
                        last_seek_dispatched_at = Some(Instant::now());
                        let _ = mpv.dispatch_seek(target_local.max(0.0), false, None);
                    }
                    waiting_hold = true;
                    continue;
                }
                let exited_hold = waiting_hold;
                waiting_hold = false;

                // T3.2: Reconcile paused/playing state continuously if mismatched for 2 consecutive ticks
                // (or immediately when exiting a cut-hold/preroll/postroll wait).
                if snap.paused != st.paused {
                    pause_mismatch_ticks = pause_mismatch_ticks.saturating_add(1);
                    if exited_hold || pause_mismatch_ticks >= 2 {
                        pause_mismatch_ticks = 0;
                        let _ = mpv.apply_sync_pause_for_identity(
                            app,
                            st.paused,
                            tick_load_origin,
                        );
                    }
                } else {
                    pause_mismatch_ticks = 0;
                }
                if exited_hold && (target_local - snap.position).abs() > 0.25 {
                    last_seek_dispatched_at = Some(Instant::now());
                    let lead = if st.paused { 0.0 } else { mpv.seek_lead_secs() };
                    let _ = mpv.dispatch_seek((target_local + lead).max(0.0), false, None);
                    continue;
                }

                let drift = target_local - snap.position;
                last_drift_secs = drift;
                let seek_on_cooldown = last_seek_dispatched_at
                    .is_some_and(|t| t.elapsed() < SEEK_COOLDOWN);
                let in_post_seek_settle = last_seek_dispatched_at
                    .is_some_and(|t| t.elapsed() < POST_SEEK_SETTLE);

                if st.paused {
                    seek_breach_ticks = 0;
                    drift_breach_ticks = 0;
                    let base_speed = tx.effective_speed(party_speed);
                    if soft_speed_active || (last_applied_mpv_speed - base_speed).abs() > 0.0005 {
                        soft_speed_active = false;
                        last_speed = 1.0;
                        last_applied_mpv_speed = base_speed;
                        let req = mpv.next_request_id();
                        let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                    }
                    if drift.abs() > 0.25 && !seek_on_cooldown {
                        last_seek_dispatched_at = Some(Instant::now());
                        let _ = mpv.dispatch_seek(target_local.max(0.0), false, None);
                    }
                    continue;
                }

                let jitter_secs = clock.jitter_ms() / 1000.0;
                match drift_ctrl.decide(drift, jitter_secs, soft_speed_active, last_speed) {
                    DriftAction::Seek => {
                        seek_breach_ticks = seek_breach_ticks.saturating_add(1);
                        drift_breach_ticks = 0;
                        if seek_breach_ticks >= 2 {
                            seek_breach_ticks = 0;
                            let base_speed = tx.effective_speed(party_speed);
                            if soft_speed_active || (last_applied_mpv_speed - base_speed).abs() > 0.0005 {
                                soft_speed_active = false;
                                last_speed = 1.0;
                                last_applied_mpv_speed = base_speed;
                                let req = mpv.next_request_id();
                                let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                            }
                            if !seek_on_cooldown {
                                last_seek_dispatched_at = Some(Instant::now());
                                let lead = mpv.seek_lead_secs();
                                let _ = mpv.dispatch_seek((target_local + lead).max(0.0), false, None);
                            }
                        }
                    }
                    DriftAction::SetSpeed(speed) if !in_post_seek_settle => {
                        seek_breach_ticks = 0;
                        drift_breach_ticks = drift_breach_ticks.saturating_add(1);
                        if soft_speed_active || drift_breach_ticks >= 2 {
                            soft_speed_active = true;
                            last_speed = speed;
                            let effective_speed = tx.effective_speed(party_speed * speed);
                            last_applied_mpv_speed = effective_speed;
                            let req = mpv.next_request_id();
                            let _ = mpv.send_command(set_speed_cmd(req, effective_speed));
                        }
                    }
                    DriftAction::SetSpeed(_) => {
                        seek_breach_ticks = 0;
                    }
                    DriftAction::ResetSpeed => {
                        seek_breach_ticks = 0;
                        drift_breach_ticks = 0;
                        soft_speed_active = false;
                        last_speed = 1.0;
                        let base_speed = tx.effective_speed(party_speed);
                        last_applied_mpv_speed = base_speed;
                        let req = mpv.next_request_id();
                        let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                    }
                    DriftAction::None => {
                        seek_breach_ticks = 0;
                        if !soft_speed_active {
                            drift_breach_ticks = 0;
                            let base_speed = tx.effective_speed(party_speed);
                            if (last_applied_mpv_speed - base_speed).abs() > 0.0005 {
                                last_applied_mpv_speed = base_speed;
                                let req = mpv.next_request_id();
                                let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                            }
                        }
                    }
                }

                // Immediate buffering flip report (T3.7) & post-buffering catch-up snap
                let cur_buf = mpv.is_buffering();
                if cur_buf != last_buffering_sent {
                    if !cur_buf && !st.paused && drift.abs() >= 0.80 && !seek_on_cooldown {
                        soft_speed_active = false;
                        last_speed = 1.0;
                        let base_speed = tx.effective_speed(party_speed);
                        if (last_applied_mpv_speed - base_speed).abs() > 0.0005 {
                            last_applied_mpv_speed = base_speed;
                            let req = mpv.next_request_id();
                            let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                        }
                        last_seek_dispatched_at = Some(Instant::now());
                        let lead = mpv.seek_lead_secs();
                        let _ = mpv.dispatch_seek((target_local + lead).max(0.0), false, None);
                    }
                    last_buffering_sent = cur_buf;
                    if server_caps.contains("status") {
                        let rtt_now = reported_rtt_ms(clock);
                        last_reported_drift_secs = Some(last_drift_secs);
                        last_reported_rtt_ms = rtt_now;
                        last_status_sent_at = Some(Instant::now());
                        let mapped_pos =
                            map_local_to_room_piecewise(snap.position, tx, &segs, Some(room_pos));
                        if let Some(frame) = send_msg(&CloudClientMsg::Status {
                            position: mapped_pos,
                            buffering: cur_buf,
                            rtt_ms: rtt_now,
                        }) {
                            if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                break CloudSessionExit::Error {
                                    message,
                                    was_connected,
                                };
                            }
                        }
                    }
                }
            }

            _ = keepalive_tick.tick() => {
                // Zero-compute edge auto-response ("ping" -> "pong") keeps NAT/TLS alive & detects dead sockets.
                if awaiting_pong_since.is_none() {
                    awaiting_pong_since = Some(Instant::now());
                    sent_ping_retry = false;
                }
                if let Err(message) =
                    send_ws_bounded(&mut ws_tx, Message::Text("ping".to_string())).await
                {
                    break CloudSessionExit::Error { message, was_connected };
                }
            }

            _ = fast_clock_tick.tick() => {
                if was_connected && clock.needs_fast_calibration() {
                    if let Some(frame) = send_msg(&CloudClientMsg::Ping {
                        client_ms: now_epoch_ms(),
                        rtt_ms: reported_rtt_ms(clock),
                    }) {
                        let _ = send_ws_bounded(&mut ws_tx, frame).await;
                    }
                }
            }

            _ = clock_resync_tick.tick() => {
                if was_connected {
                    if let Some(frame) = send_msg(&CloudClientMsg::Ping {
                        client_ms: now_epoch_ms(),
                        rtt_ms: reported_rtt_ms(clock),
                    }) {
                        let _ = send_ws_bounded(&mut ws_tx, frame).await;
                    }
                }
            }

            _ = health_status_tick.tick() => {
                if was_connected {
                    let _ = app.emit(
                        "sync://health",
                        serde_json::json!({
                            "rttMs": clock.smoothed_rtt_ms().or_else(|| clock.best_rtt_ms()),
                            "jitterMs": clock.jitter_ms(),
                            "offsetMs": clock.offset_ms(),
                            "driftSecs": last_drift_secs,
                            "seekLeadMs": (mpv.seek_lead_secs() * 1000.0).round(),
                            "endpoint": endpoint,
                            "seq": last_state.as_ref().map(|s| s.seq).unwrap_or(0),
                            "reconnects": reconnects,
                        }),
                    );
                    if server_caps.contains("status")
                        && last_state.as_ref().is_some_and(|s| !s.paused)
                    {
                        let cur_buf = mpv.is_buffering();
                        let rtt_now = reported_rtt_ms(clock);
                        let initial_due = last_status_sent_at.is_none();
                        let drift_changed = last_reported_drift_secs
                            .is_none_or(|prev| (last_drift_secs - prev).abs() >= 0.4);
                        let buffering_changed = cur_buf != last_buffering_sent;
                        let rtt_changed = match (last_reported_rtt_ms, rtt_now) {
                            (Some(prev), Some(cur)) => prev.abs_diff(cur) >= 8,
                            (None, Some(_)) | (Some(_), None) => true,
                            (None, None) => false,
                        };
                        if (initial_due || drift_changed || buffering_changed || rtt_changed)
                            && (!hybrid_sync.p2p_dirty_on_server || buffering_changed)
                        {
                            let snap = mpv.snapshot();
                            last_buffering_sent = cur_buf;
                            last_reported_drift_secs = Some(last_drift_secs);
                            last_reported_rtt_ms = rtt_now;
                            last_status_sent_at = Some(Instant::now());
                            let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                            let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                            let hint_room = last_state
                                .as_ref()
                                .map(|s| s.projected_position(clock.estimated_server_ms(now_epoch_ms())));
                            let mapped_pos =
                                map_local_to_room_piecewise(snap.position, tx, &segs, hint_room);
                            if let Some(frame) = send_msg(&CloudClientMsg::Status {
                                position: mapped_pos,
                                buffering: cur_buf,
                                rtt_ms: rtt_now,
                            }) {
                                if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                    break CloudSessionExit::Error {
                                        message,
                                        was_connected,
                                    };
                                }
                            }
                        }
                    }
                }
            }

            Some(beacon) = p2p_beacon_rx.recv() => {
                if let Some(frame) = send_msg(&CloudClientMsg::P2pSignal { payload: beacon }) {
                    let _ = send_ws_bounded(&mut ws_tx, frame).await;
                }
            }

            Some((in_voice, muted, deafened)) = p2p_voice_status_rx.recv() => {
                if was_connected {
                    if let Some(frame) = send_msg(&CloudClientMsg::VoiceStatus {
                        in_voice,
                        muted,
                        deafened,
                    }) {
                        let _ = send_ws_bounded(&mut ws_tx, frame).await;
                    }
                }
            }

            Some(()) = p2p_turn_req_rx.recv() => {
                if was_connected {
                    if let Some(frame) = send_msg(&CloudClientMsg::RequestTurnCredentials) {
                        let _ = send_ws_bounded(&mut ws_tx, frame).await;
                    }
                    if let Some((_sid, wid)) = crate::error_report::ErrorReporter::global().take_diag_token_request_needed() {
                        if let Some(frame) = send_msg(&CloudClientMsg::RequestDiagToken {
                            watcher_id: (!wid.is_empty()).then_some(wid),
                        }) {
                            let _ = send_ws_bounded(&mut ws_tx, frame).await;
                        }
                    }
                }
            }

            Some(auto_align) = p2p_align_rx.recv() => {
                let current_sig = build_p2p_local_media(
                    local_file,
                    local_media_path,
                    has_user_alignment,
                )
                .map(|m| m.file_sig);
                let user_locked = has_user_alignment.lock().map(|g| *g).unwrap_or(false);
                if current_sig.as_deref() == Some(auto_align.file_sig.as_str()) && !user_locked {
                    let next_tx = auto_align.transform.sanitized();
                    let seg_count = auto_align.segments.len();
                    if let Ok(mut guard) = timeline_transform.lock() {
                        *guard = next_tx;
                    }
                    if let Ok(mut guard) = timeline_segments.lock() {
                        *guard = auto_align.segments.clone();
                    }
                    let _ = app.emit("sync://timeline-transform", next_tx);
                    let _ = app.emit("sync://timeline-segments", &auto_align.segments);
                    let _ = app.emit(
                        "sync://auto-aligned",
                        serde_json::json!({
                            "offsetSecs": next_tx.offset_secs,
                            "scale": next_tx.scale,
                            "segmentCount": seg_count.max(1),
                            "confidence": auto_align.confidence,
                            "summary": auto_align.summary,
                        }),
                    );
                    let in_align_mode = align_mode.lock().ok().map(|g| *g).unwrap_or(false);
                    waiting_hold = false;
                    if !in_align_mode && !is_scrubbing {
                        let base_speed = next_tx.effective_speed(party_speed);
                        soft_speed_active = false;
                        last_speed = 1.0;
                        last_applied_mpv_speed = base_speed;
                        let req = mpv.next_request_id();
                        let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                        if let Some(ref st) = last_state {
                            let mut snap_st = st.clone();
                            snap_st.do_seek = true;
                            if apply_remote_playback_state(
                                app,
                                mpv,
                                &snap_st,
                                clock,
                                &drift_ctrl,
                                timeline_transform,
                                timeline_segments,
                                local_media_duration(local_file),
                                &mut waiting_hold,
                            ) {
                                last_seek_dispatched_at = Some(Instant::now());
                            }
                        }
                    }
                }
            }

            Some(pkt) = p2p_reaction_fallback_rx.recv() => {
                if let Some(frame) = send_msg(&CloudClientMsg::Reaction {
                    emoji: pkt.emoji,
                    avatar_id: pkt.avatar_id,
                    count: pkt.count,
                }) {
                    let _ = send_ws_bounded(&mut ws_tx, frame).await;
                }
            }

            Some(pkt) = p2p_chat_fallback_rx.recv() => {
                let is_edit = pkt.is_edit;
                let msg = if is_edit {
                    CloudClientMsg::ChatEdit {
                        target_msg_id: pkt.msg_id.clone(),
                        text: pkt.text.clone(),
                    }
                } else {
                    CloudClientMsg::Chat {
                        id: pkt.msg_id.clone(),
                        text: pkt.text.clone(),
                        avatar_id: pkt.avatar_id.clone(),
                        reply_to_id: pkt.reply_to_id.clone(),
                    }
                };
                if let Some(frame) = send_msg(&msg) {
                    if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                        if !is_edit {
                            outbox.push(SyncCommand::SendChat {
                                id: pkt.msg_id,
                                text: pkt.text,
                                avatar_id: pkt.avatar_id,
                                reply_to_id: pkt.reply_to_id,
                            });
                        }
                        break CloudSessionExit::Error {
                            message,
                            was_connected,
                        };
                    }
                }
            }

            Some(pkt) = p2p_chat_react_fallback_rx.recv() => {
                if let Some(frame) = send_msg(&CloudClientMsg::ChatReact {
                    target_msg_id: pkt.msg_id,
                    emoji: pkt.emoji,
                }) {
                    let _ = send_ws_bounded(&mut ws_tx, frame).await;
                }
            }

            ws_item = ws_rx.next() => {
                match ws_item {
                    None => break CloudSessionExit::Error {
                        message: "Server closed connection".to_string(),
                        was_connected,
                    },
                    Some(Err(e)) => break CloudSessionExit::Error {
                        message: sanitize_cloud_error_message(&e.to_string()),
                        was_connected,
                    },
                    Some(Ok(Message::Close(frame))) => {
                        let code = frame.as_ref().map(|f| u16::from(f.code)).unwrap_or(1000);
                        if code == 4009 {
                            break CloudSessionExit::RoomOccupiedCollision;
                        }
                        if code == 4003 {
                            break CloudSessionExit::FatalAuth {
                                message: "Incorrect room password.".to_string(),
                            };
                        }
                        if code == 4029 {
                            break CloudSessionExit::FatalAuth {
                                message: "Too many failed password attempts. Please wait before retrying."
                                    .to_string(),
                            };
                        }
                        break CloudSessionExit::Error {
                            message: format!("Connection closed ({code})"),
                            was_connected,
                        };
                    }
                    Some(Ok(Message::Text(text))) => {
                        let stalled_for = awaiting_pong_since.map(|since| since.elapsed());
                        awaiting_pong_since = None;
                        sent_ping_retry = false;
                        if stalled_for.is_some_and(|d| d >= STALL_RECOVERY_THRESHOLD) && was_connected
                        {
                            // Connection just recovered from a severe packet-loss/ping stall without
                            // dropping the WebSocket; pull authoritative room state immediately and refresh P2P.
                            force_snap_next_state = true;
                            p2p.try_send(P2pControlCmd::RefreshNetwork);
                            if let Some(frame) = send_msg(&CloudClientMsg::Resync) {
                                if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                    break CloudSessionExit::Error {
                                        message,
                                        was_connected,
                                    };
                                }
                            }
                        }
                        if text == "pong" {
                            // Edge auto-response keeps the socket alive (watchdog already cleared above);
                            // do not feed local Cloudflare Edge PoP latency into Durable Object clock RTT.
                            continue;
                        }
                        let Ok(parsed) = serde_json::from_str::<CloudServerMsg>(&text) else {
                            if unparseable_window_start.elapsed() >= Duration::from_secs(60) {
                                unparseable_window_start = Instant::now();
                                unparseable_count = 0;
                            }
                            unparseable_count = unparseable_count.saturating_add(1);
                            if unparseable_count > 5 && !warned_newer_server {
                                warned_newer_server = true;
                                let _ = app.emit(
                                    "sync://error",
                                    serde_json::json!({
                                        "message": "A newer version of Epilod Party is available."
                                    }),
                                );
                            }
                            continue;
                        };
                        match parsed {
                            CloudServerMsg::Welcome {
                                username: assigned,
                                room: welcomed_room,
                                host_token,
                                server_time_ms,
                                client_ms,
                                recv_ms,
                                retained,
                                server_caps: caps_list,
                                state,
                                participants,
                                room_control,
                                ..
                            } => {
                                let local_wid = crate::presence::export_dpapi_identity_for_cloud()
                                    .map(|v| v.watcher_id)
                                    .unwrap_or_default();
                                crate::error_report::ErrorReporter::global()
                                    .set_session_context(welcomed_room.clone(), local_wid);
                                let t4 = now_epoch_ms();
                                if let Some(c_ms) = client_ms {
                                    if let Some(r_ms) = recv_ms {
                                        clock.record_ntp_sample(c_ms, r_ms, server_time_ms, t4);
                                    } else {
                                        clock.record_pong(c_ms, t4, server_time_ms);
                                    }
                                    // Send one warm Ping with initial RTT right away while RoomDO is
                                    // already awake so participant ping displays immediately and
                                    // ClockSyncEstimator reaches 3 samples without waking DO at t=15s.
                                    if let Some(frame) = send_msg(&CloudClientMsg::Ping {
                                        client_ms: now_epoch_ms(),
                                        rtt_ms: reported_rtt_ms(clock),
                                    }) {
                                        let _ = send_ws_bounded(&mut ws_tx, frame).await;
                                    }
                                } else if let Some(frame) = send_msg(&CloudClientMsg::Ping {
                                    client_ms: now_epoch_ms(),
                                    rtt_ms: None,
                                }) {
                                    let _ = send_ws_bounded(&mut ws_tx, frame).await;
                                } else if server_time_ms > 0.0 {
                                    // Fallback for workers that do not echo clientMs in Welcome:
                                    // calibrate immediately from Hello's send timestamp so
                                    // projected_position never stalls when the local PC clock is skewed.
                                    clock.record_pong(hello_sent_at_ms, t4, server_time_ms);
                                }
                                p2p.voice.set_server_clock_offset_ms(clock.offset_ms());
                                was_connected = true;
                                server_caps = caps_list.into_iter().collect();
                                active_username = assigned.clone();
                                if let Some(tok) = host_token {
                                    *persisted_host_token = Some(tok);
                                }
                                current_control = room_control.clone();
                                hybrid_sync.sync_from_welcome(
                                    state.seq,
                                    room_control.coordinator_username.clone(),
                                    room_control.coordinator_epoch,
                                );
                                last_participants = participants.clone();
                                known_peers = participants
                                    .iter()
                                    .map(|p| p.username.to_ascii_lowercase())
                                    .collect();
                                last_state = Some(state.clone());
                                *last_known_room_state = Some((state.position, state.paused));
                                if let Some(sp) = state.speed {
                                    let clamped = sp.clamp(0.5, 2.0);
                                    if (clamped - party_speed).abs() > 0.01 {
                                        party_speed = clamped;
                                        let _ = app.emit(
                                            "sync://party-speed",
                                            serde_json::json!({ "speed": party_speed }),
                                        );
                                        if local_file.lock().ok().is_some_and(|g| g.is_some())
                                            && !mpv.is_loading_media()
                                        {
                                            let tx_cur = timeline_transform
                                                .lock()
                                                .ok()
                                                .map(|g| *g)
                                                .unwrap_or_default();
                                            let eff = tx_cur.effective_speed(party_speed);
                                            last_applied_mpv_speed = eff;
                                            let req = mpv.next_request_id();
                                            let _ = mpv.send_command(set_speed_cmd(req, eff));
                                        }
                                    }
                                }

                                if let Some(code) = rerolled_code {
                                    let _ = app.emit(
                                        "sync://room-rerolled",
                                        serde_json::json!({
                                            "roomCode": code,
                                            "sessionGen": session_gen,
                                        }),
                                    );
                                }
                                let _ = app.emit(
                                    "sync://status",
                                    serde_json::json!({
                                        "state": "connected",
                                        "endpoint": endpoint,
                                        "tls": tls_active,
                                        "username": active_username,
                                        "sessionGen": session_gen,
                                    }),
                                );
                                let _ = app.emit(
                                    "sync://room-control",
                                    RoomControlSummary::from(room_control),
                                );
                                emit_cloud_participants(app, &participants, local_file);
                                let _ = app.emit(
                                    "sync://room-state",
                                    serde_json::json!({ "position": state.position, "paused": state.paused }),
                                );

                                // Sync P2P session with local username, media, and peers.
                                p2p.try_send(P2pControlCmd::UpdateLocalUsername(active_username.clone()));
                                p2p.try_send(P2pControlCmd::UpdateLocalMedia(build_p2p_local_media(
                                    local_file,
                                    local_media_path,
                                    has_user_alignment,
                                )));
                                p2p.try_send(P2pControlCmd::UpdateParticipants(
                                    participants.iter().map(CloudParticipant::to_room_participant).collect(),
                                ));
                                if reconnects > 0 {
                                    p2p.try_send(P2pControlCmd::RefreshNetwork);
                                }
                                p2p.try_send(P2pControlCmd::UpdateLocalVoiceState);

                                // T2.6 + T1.1: Reconcile on Welcome when retained, multi-peer, or non-zero seq,
                                // unless we have a queued offline playback command that we are allowed to push right below.
                                // On reconnect into an active multi-peer room, discard stale queued playback intents
                                // from non-host peers so a reconnecting bad-network client cannot yank the room back.
                                if reconnects > 0 && participants.len() > 1 && !current_control.local_is_host {
                                    outbox.playback = None;
                                    outbox.latest_seek = None;
                                }
                                let can_control_welcome = !current_control.host_control_active
                                    || current_control.local_is_host
                                    || current_control.local_is_admin;
                                let has_queued_playback =
                                    can_control_welcome && (outbox.playback.is_some() || outbox.latest_seek.is_some());
                                if !has_queued_playback
                                    && should_apply_welcome_state(retained, state.seq, participants.len())
                                {
                                    let has_media = local_file.lock().ok().is_some_and(|g| g.is_some());
                                    if has_media && !mpv.is_loading_media() {
                                        if apply_welcome_playback_state(
                                            app,
                                            mpv,
                                            &state,
                                            clock,
                                            timeline_transform,
                                            timeline_segments,
                                            local_media_duration(local_file),
                                            &mut waiting_hold,
                                            reconnects > 0,
                                        ) {
                                            last_seek_dispatched_at = Some(Instant::now());
                                        }
                                    } else {
                                        needs_initial_media_sync = true;
                                    }
                                } else if outbox.playback.is_none() && !mpv.is_loading_media() {
                                    let snap = mpv.snapshot();
                                    let has_media = local_file.lock().ok().is_some_and(|g| g.is_some());
                                    if has_media && !snap.paused {
                                        awaiting_self_echo = true;
                                        last_local_action_at = Some(Instant::now());
                                        let tx = timeline_transform
                                            .lock()
                                            .ok()
                                            .map(|g| *g)
                                            .unwrap_or_default();
                                        let segs = timeline_segments
                                            .lock()
                                            .ok()
                                            .map(|g| g.clone())
                                            .unwrap_or_default();
                                        let room_pos =
                                            map_local_to_room_piecewise(snap.position, tx, &segs, None);
                                        if let Some(frame) = send_msg(&CloudClientMsg::Play {
                                            position: room_pos,
                                            client_server_ms: Some(
                                                clock.estimated_server_ms(now_epoch_ms()),
                                            ),
                                            action_id: None,
                                        }) {
                                            let _ = send_ws_bounded(&mut ws_tx, frame).await;
                                        }
                                    }
                                }

                                // T2.1: Drain any queued offline commands in order: file -> ready -> chats -> playback.
                                if !outbox.is_empty() {
                                    if let Err(message) = drain_outbox_non_playback_with_sink(
                                        &mut ws_tx,
                                        &mut *outbox,
                                        &mut last_sent_file_none,
                                        &mut last_sent_ready,
                                        now_epoch_ms(),
                                        |cmd| p2p.try_send(cmd),
                                    )
                                    .await
                                    {
                                        break CloudSessionExit::Error {
                                            message,
                                            was_connected,
                                        };
                                    }
                                    let can_control = !current_control.host_control_active
                                        || current_control.local_is_host
                                        || current_control.local_is_admin;
                                    if can_control {
                                        let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                                        let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                                        let srv_now = Some(clock.estimated_server_ms(now_epoch_ms()));
                                        let hint_room = last_state
                                            .as_ref()
                                            .map(|s| s.projected_position(clock.estimated_server_ms(now_epoch_ms())));
                                        let drained = outbox.peek_playback_messages(tx, &segs, hint_room, srv_now);
                                        if !drained.is_empty() {
                                            awaiting_self_echo = true;
                                            last_local_action_at = Some(Instant::now());
                                            let mut send_err: Option<String> = None;
                                            for msg in drained {
                                                if let Some(frame) = send_msg(&msg) {
                                                    if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                                        send_err = Some(message);
                                                        break;
                                                    }
                                                }
                                            }
                                            if let Some(message) = send_err {
                                                break CloudSessionExit::Error {
                                                    message,
                                                    was_connected,
                                                };
                                            }
                                            outbox.commit_playback_messages();
                                        }
                                    } else {
                                        outbox.commit_playback_messages();
                                    }
                                }
                            }
                            CloudServerMsg::Pong { client_ms, server_time_ms } => {
                                clock.record_pong(client_ms, now_epoch_ms(), server_time_ms);
                                p2p.voice.set_server_clock_offset_ms(clock.offset_ms());
                                if extra_pings_left > 0 {
                                    extra_pings_left -= 1;
                                    if let Some(frame) = send_msg(&CloudClientMsg::Ping {
                                        client_ms: now_epoch_ms(),
                                        rtt_ms: reported_rtt_ms(clock),
                                    }) {
                                        let _ = send_ws_bounded(&mut ws_tx, frame).await;
                                    }
                                }
                            }
                            CloudServerMsg::State {
                                position,
                                paused,
                                seq,
                                server_time_ms,
                                set_by,
                                do_seek,
                                speed,
                                reason,
                                action_id,
                                coord_epoch,
                            } => {
                                let is_checkpoint = reason.as_deref() == Some("checkpoint");
                                let is_resync = reason.as_deref() == Some("resync");
                                if is_resync && hybrid_sync.p2p_dirty_on_server {
                                    continue;
                                }
                                let is_passive = is_checkpoint || is_resync;
                                match hybrid_sync.accept_server_state(
                                    action_id.as_deref(),
                                    seq,
                                    is_passive,
                                    coord_epoch,
                                ) {
                                    ServerAcceptResult::DuplicateAction => {
                                        continue;
                                    }
                                    ServerAcceptResult::Accepted { .. } => {}
                                }
                                let prev_seq = last_state.as_ref().map(|prev| prev.seq).unwrap_or(0);
                                if last_state.as_ref().is_some_and(|prev| seq < prev.seq)
                                    && !force_snap_next_state
                                {
                                    continue;
                                }
                                let forced_snap = std::mem::take(&mut force_snap_next_state);
                                let is_self = set_by
                                    .as_deref()
                                    .is_some_and(|u| u.eq_ignore_ascii_case(&active_username));
                                let seq_skipped = seq > prev_seq.saturating_add(1);
                                let prev_pos = last_state.as_ref().map(|s| s.position).unwrap_or(position);
                                let prev_paused = last_state.as_ref().map(|s| s.paused);
                                if let Some(sp) = speed {
                                    let clamped = sp.clamp(0.5, 2.0);
                                    if (clamped - party_speed).abs() > 0.01 {
                                        party_speed = clamped;
                                        let _ = app.emit(
                                            "sync://party-speed",
                                            serde_json::json!({ "speed": party_speed, "username": set_by }),
                                        );
                                        let tx_cur = timeline_transform
                                            .lock()
                                            .ok()
                                            .map(|g| *g)
                                            .unwrap_or_default();
                                        let eff = tx_cur.effective_speed(party_speed);
                                        last_applied_mpv_speed = eff;
                                        let req = mpv.next_request_id();
                                        let _ = mpv.send_command(set_speed_cmd(req, eff));
                                    }
                                }
                                let next_state = CloudPlaybackState {
                                    position,
                                    paused,
                                    seq,
                                    server_time_ms,
                                    set_by: set_by.clone(),
                                    do_seek,
                                    speed: Some(party_speed),
                                };
                                last_state = Some(next_state.clone());
                                *last_known_room_state = Some((position, paused));
                                let _ = app.emit(
                                    "sync://room-state",
                                    serde_json::json!({ "position": position, "paused": paused }),
                                );

                                let in_align_mode = align_mode.lock().ok().map(|g| *g).unwrap_or(false);
                                let echo_ms = compute_echo_suppression_ms(
                                    clock.last_rtt_ms().or_else(|| clock.best_rtt_ms()),
                                    awaiting_self_echo,
                                );
                                let in_echo_window = last_local_action_at
                                    .is_some_and(|t| t.elapsed() < Duration::from_millis(echo_ms));
                                let suppress_remote = should_suppress_remote_state_in_cloud_echo(
                                    is_self,
                                    in_echo_window,
                                    do_seek,
                                    paused,
                                    prev_paused,
                                    forced_snap,
                                    seq_skipped,
                                );
                                if is_self || !suppress_remote {
                                    awaiting_self_echo = false;
                                    if !is_self {
                                        last_local_action_at = None;
                                    }
                                }
                                let self_desynced = if is_self
                                    && !is_scrubbing
                                    && !in_align_mode
                                    && !mpv.is_loading_media()
                                    && pending_seek_pos.is_none()
                                {
                                    let server_now = clock.estimated_server_ms(now_epoch_ms());
                                    let room_pos = next_state.projected_position(server_now);
                                    let tx = timeline_transform
                                        .lock()
                                        .ok()
                                        .map(|g| *g)
                                        .unwrap_or_default();
                                    let segs = timeline_segments
                                        .lock()
                                        .ok()
                                        .map(|g| g.clone())
                                        .unwrap_or_default();
                                    let target_local =
                                        map_room_to_local_piecewise(room_pos, tx, &segs);
                                    let snap = mpv.snapshot();
                                    snap.paused != paused || (target_local - snap.position).abs() >= 1.25
                                } else {
                                    false
                                };

                                if (!is_self && !suppress_remote) || forced_snap || seq_skipped || self_desynced {
                                    if do_seek && !is_self && !is_checkpoint {
                                        if let Some(ref actor) = set_by {
                                            let _ = app.emit(
                                                "sync://peer-seek",
                                                serde_json::json!({
                                                    "username": actor,
                                                    "deltaSecs": position - prev_pos,
                                                    "positionSecs": position,
                                                }),
                                            );
                                        }
                                    }
                                    let has_local_file = local_file.lock().ok().is_some_and(|g| g.is_some());
                                    if has_local_file
                                        && ((!is_scrubbing && !in_align_mode && !mpv.is_loading_media())
                                            || forced_snap)
                                    {
                                        let coalesce_window = if last_remote_seek_applied_at
                                            .is_some_and(|t| t.elapsed() < Duration::from_millis(250))
                                        {
                                            REMOTE_SEEK_COALESCE
                                        } else {
                                            REMOTE_SEEK_COALESCE_FAST
                                        };
                                        let coalesce_remote_seek = do_seek
                                            && !is_self
                                            && !forced_snap
                                            && last_remote_seek_applied_at
                                                .is_some_and(|t| t.elapsed() < coalesce_window);
                                        if coalesce_remote_seek {
                                            pending_remote_state = Some(next_state.clone());
                                            if pending_remote_deadline.is_none() {
                                                pending_remote_deadline =
                                                    Some(tokio::time::Instant::now() + coalesce_window);
                                            }
                                        } else {
                                            pending_remote_state = None;
                                            pending_remote_deadline = None;
                                            let mut state_to_apply = next_state.clone();
                                            if seq_skipped || forced_snap {
                                                state_to_apply.do_seek = true;
                                            }
                                            if apply_remote_playback_state(
                                                app,
                                                mpv,
                                                &state_to_apply,
                                                clock,
                                                &drift_ctrl,
                                                timeline_transform,
                                                timeline_segments,
                                                local_media_duration(local_file),
                                                &mut waiting_hold,
                                            ) {
                                                let now_inst = Instant::now();
                                                last_seek_dispatched_at = Some(now_inst);
                                                soft_speed_active = false;
                                                last_speed = 1.0;
                                                last_applied_mpv_speed = timeline_transform
                                                    .lock()
                                                    .ok()
                                                    .map(|g| g.effective_speed(party_speed))
                                                    .unwrap_or(1.0);
                                                if do_seek {
                                                    last_remote_seek_applied_at = Some(now_inst);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            CloudServerMsg::PlayBlocked { usernames } => {
                                let msg_load_origin = mpv.current_load_identity();
                                awaiting_self_echo = false;
                                force_snap_next_state = true;
                                last_local_action_at = None;
                                let _ = mpv.apply_sync_pause_for_identity(
                                    app,
                                    true,
                                    msg_load_origin,
                                );
                                let _ = app.emit(
                                    "sync://play-blocked",
                                    serde_json::json!({ "usernames": usernames }),
                                );
                            }
                            CloudServerMsg::RateLimited { bucket: _, retry_after_ms: _ } => {
                                awaiting_self_echo = false;
                                force_snap_next_state = true;
                                last_local_action_at = None;
                            }
                            CloudServerMsg::Participants { participants } => {
                                let mut next_known = HashSet::with_capacity(participants.len());
                                let mut new_peer_joined = false;
                                for p in &participants {
                                    let low = p.username.to_ascii_lowercase();
                                    if !known_peers.contains(&low)
                                        && !p.username.eq_ignore_ascii_case(&active_username)
                                    {
                                        new_peer_joined = true;
                                        p2p.try_send(P2pControlCmd::PeerJoined(p.username.clone()));
                                    }
                                    next_known.insert(low);
                                }
                                known_peers = next_known;
                                last_participants = participants.clone();
                                emit_cloud_participants(app, &participants, local_file);
                                p2p.try_send(P2pControlCmd::UpdateParticipants(
                                    participants.iter().map(CloudParticipant::to_room_participant).collect(),
                                ));
                                if new_peer_joined
                                    && hybrid_sync.is_coordinator(&active_username)
                                    && hybrid_sync.p2p_dirty_on_server
                                {
                                    let (cp_pos, cp_paused) = if let Some(ref st) = last_state {
                                        let srv_now = clock.estimated_server_ms(now_epoch_ms());
                                        (st.projected_position(srv_now), st.paused)
                                    } else {
                                        let snap = mpv.snapshot();
                                        let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                                        let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                                        (map_local_to_room_piecewise(snap.position, tx, &segs, None), snap.paused)
                                    };
                                    if let Some(frame) = send_msg(&CloudClientMsg::SyncCheckpoint {
                                        position: cp_pos,
                                        paused: cp_paused,
                                        seq: hybrid_sync.seq,
                                    }) {
                                        let _ = send_ws_bounded(&mut ws_tx, frame).await;
                                        hybrid_sync.mark_server_synced();
                                    }
                                }
                            }
                            CloudServerMsg::RoomControl { room_control, notice } => {
                                hybrid_sync.apply_room_control(
                                    room_control.coordinator_username.clone(),
                                    room_control.coordinator_epoch,
                                );
                                current_control = room_control.clone();
                                let _ = app.emit(
                                    "sync://room-control",
                                    RoomControlSummary::from(room_control),
                                );
                                if let Some(n) = notice {
                                    if n.kind == "guestBlocked" {
                                        awaiting_self_echo = false;
                                        force_snap_next_state = true;
                                        last_local_action_at = None;
                                        let _ = app.emit(
                                            "sync://server-override",
                                            serde_json::json!({
                                                "setBy": n.actor.clone().unwrap_or_else(|| "Host".to_string())
                                            }),
                                        );
                                    }
                                    let _ = app.emit("sync://control-notice", n);
                                }
                            }
                            CloudServerMsg::PeerLeft { username: departed } => {
                                let clean = departed.trim();
                                if !clean.is_empty()
                                    && !clean.starts_with("__ep_peek_")
                                    && !clean.eq_ignore_ascii_case(&active_username)
                                {
                                    if hybrid_sync.is_coordinator(&active_username)
                                        && hybrid_sync.p2p_dirty_on_server
                                    {
                                        let (cp_pos, cp_paused) = if let Some(ref st) = last_state {
                                            let srv_now = clock.estimated_server_ms(now_epoch_ms());
                                            (st.projected_position(srv_now), st.paused)
                                        } else {
                                            let snap = mpv.snapshot();
                                            let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                                            let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                                            (map_local_to_room_piecewise(snap.position, tx, &segs, None), snap.paused)
                                        };
                                        if let Some(frame) = send_msg(&CloudClientMsg::SyncCheckpoint {
                                            position: cp_pos,
                                            paused: cp_paused,
                                            seq: hybrid_sync.seq,
                                        }) {
                                            let _ = send_ws_bounded(&mut ws_tx, frame).await;
                                            hybrid_sync.mark_server_synced();
                                        }
                                    }
                                    let _ = app.emit(
                                        "sync://peer-left",
                                        serde_json::json!({ "username": clean }),
                                    );
                                }
                            }
                            CloudServerMsg::PeerNotReady { username: peer, manual } => {
                                let _ = app.emit(
                                    "sync://peer-not-ready",
                                    serde_json::json!({
                                        "username": peer,
                                        "manual": manual,
                                    }),
                                );
                            }
                            CloudServerMsg::P2pSignal { username: sender, payload } => {
                                let trimmed_sig = payload.trim();
                                if trimmed_sig.starts_with(epilod_core::p2p::EP2_VOICE_STATE_PREFIX) {
                                    if !sender.eq_ignore_ascii_case(&active_username) {
                                        p2p.try_send(P2pControlCmd::RemoteVoiceState {
                                            username: sender,
                                            raw_message: payload,
                                        });
                                    }
                                } else if let Some(av) = epilod_core::p2p::decode_ep2_avatar(&payload) {
                                    if !sender.eq_ignore_ascii_case(&active_username) {
                                        let _ = app.emit(
                                            "sync://peer-avatar",
                                            serde_json::json!({
                                                "username": sender,
                                                "avatarId": av,
                                            }),
                                        );
                                    }
                                } else if let Some(rest) = payload.strip_prefix("~EP2:WT:") {
                                    if !sender.eq_ignore_ascii_case(&active_username) {
                                        let tf_map = app
                                            .try_state::<AppState>()
                                            .map(|s| s.presence.trusted_friends_map());
                                        let self_wid = crate::presence::read_vault_identity()
                                            .map(|v| v.watcher_id);
                                        if let Some(card) = verify_signed_watcher_card(
                                            rest,
                                            wire_room,
                                            &sender,
                                            now_epoch_ms() as i64,
                                            tf_map.as_ref(),
                                            self_wid.as_deref(),
                                        ) {
                                            let _ = app.emit(
                                                "sync://peer-watcher",
                                                serde_json::json!({
                                                    "username": sender,
                                                    "watcherId": card.watcher_id,
                                                    "inviteCap": card.invite_cap,
                                                    "avatarId": card.avatar_id,
                                                    "pubkey": card.pubkey_hex,
                                                    "pubkeyVerified": card.pubkey_verified,
                                                }),
                                            );
                                        }
                                    }
                                } else {
                                    p2p.try_send(P2pControlCmd::RemoteBeacon {
                                        username: sender,
                                        raw_message: payload,
                                    });
                                }
                            }
                            CloudServerMsg::Chat {
                                id,
                                username: sender,
                                avatar_id,
                                text,
                                reply_to_id,
                            } => {
                                if let Some(pkt) = epilod_core::p2p::decode_epv_rating(text.trim()) {
                                    let _ = app.emit(
                                        "sync://rating-vote",
                                        serde_json::json!({
                                            "username": sender,
                                            "avatarId": pkt.avatar_id,
                                            "key": pkt.key,
                                            "score": pkt.score,
                                            "hearted": pkt.hearted,
                                            "via": "cloud",
                                        }),
                                    );
                                } else if let Some(pkt) =
                                    epilod_core::p2p::decode_epp_poll_create(text.trim())
                                {
                                    let _ = app.emit(
                                        "sync://poll-create",
                                        serde_json::json!({
                                            "id": pkt.id,
                                            "question": pkt.question,
                                            "options": pkt.options,
                                            "ttlSecs": pkt.ttl_secs,
                                            "creator": sender,
                                        }),
                                    );
                                } else if let Some(pkt) =
                                    epilod_core::p2p::decode_epq_poll_vote(text.trim())
                                {
                                    let _ = app.emit(
                                        "sync://poll-vote",
                                        serde_json::json!({
                                            "pollId": pkt.poll_id,
                                            "optionIdx": pkt.option_idx,
                                            "username": sender,
                                        }),
                                    );
                                } else if let Some(room_name) =
                                    epilod_core::p2p::decode_epn_room_name(text.trim())
                                {
                                    let _ = app.emit(
                                        "sync://room-name",
                                        serde_json::json!({
                                            "username": sender,
                                            "roomName": room_name,
                                            "silent": id == "rn-sync",
                                        }),
                                    );
                                } else if let Some(brb) =
                                    epilod_core::p2p::decode_epb_brb(text.trim())
                                {
                                    let _ = app.emit(
                                        "sync://party-brb",
                                        serde_json::json!({
                                            "username": sender,
                                            "active": brb.active,
                                            "durationSecs": brb.duration_secs,
                                            "countdownSecs": brb.countdown_secs,
                                        }),
                                    );
                                } else if let Some(hl) =
                                    epilod_core::p2p::decode_eph_highlight(text.trim())
                                {
                                    let _ = app.emit(
                                        "sync://timeline-highlight",
                                        serde_json::json!({
                                            "username": sender,
                                            "positionSecs": hl.position_secs,
                                            "label": hl.label,
                                            "id": hl.id,
                                        }),
                                    );
                                } else if let Some(pkt) =
                                    epilod_core::p2p::decode_epr_reaction(text.trim())
                                {
                                    let _ = app.emit(
                                        "sync://reaction",
                                        serde_json::json!({
                                            "username": sender,
                                            "emoji": pkt.emoji,
                                            "avatarId": pkt.avatar_id,
                                            "count": pkt.count,
                                            "via": "cloud",
                                        }),
                                    );
                                } else if let Some(pkt) =
                                    epilod_core::p2p::decode_epcr_chat_react(text.trim())
                                {
                                    let _ = app.emit(
                                        "sync://chat-react",
                                        serde_json::json!({
                                            "targetMsgId": pkt.msg_id,
                                            "username": sender,
                                            "emoji": pkt.emoji,
                                            "via": "syncplay",
                                        }),
                                    );
                                } else if let Some(seen_pkt) =
                                    epilod_core::p2p::decode_epcs_chat_seen(text.trim())
                                {
                                    let _ = app.emit(
                                        "sync://chat-seen",
                                        serde_json::json!({
                                            "username": sender,
                                            "lastMsgId": seen_pkt.last_msg_id,
                                        }),
                                    );
                                } else if !is_internal_wire_chat_payload(&text) {
                                    let _ = app.emit(
                                        "sync://chat",
                                        serde_json::json!({
                                            "id": id,
                                            "username": sender,
                                            "avatarId": avatar_id,
                                            "text": text,
                                            "replyToId": reply_to_id,
                                            "via": "syncplay",
                                        }),
                                    );
                                }
                            }
                            CloudServerMsg::ChatAck { id } => {
                                let _ = app.emit(
                                    "chat://delivery",
                                    serde_json::json!({
                                        "id": id,
                                        "status": "delivered",
                                    }),
                                );
                            }
                            CloudServerMsg::ChatEdit {
                                target_msg_id,
                                username: sender,
                                text,
                            } => {
                                let _ = app.emit(
                                    "sync://chat-edit",
                                    serde_json::json!({
                                        "targetMsgId": target_msg_id,
                                        "username": sender,
                                        "text": text,
                                        "via": "syncplay",
                                    }),
                                );
                            }
                            CloudServerMsg::ChatDelete {
                                target_msg_id,
                                username: sender,
                            } => {
                                let _ = app.emit(
                                    "sync://chat-delete",
                                    serde_json::json!({
                                        "targetMsgId": target_msg_id,
                                        "username": sender,
                                        "via": "syncplay",
                                    }),
                                );
                            }
                            CloudServerMsg::ChatReact {
                                target_msg_id,
                                username: sender,
                                emoji,
                            } => {
                                let _ = app.emit(
                                    "sync://chat-react",
                                    serde_json::json!({
                                        "targetMsgId": target_msg_id,
                                        "username": sender,
                                        "emoji": emoji,
                                        "via": "syncplay",
                                    }),
                                );
                            }
                            CloudServerMsg::ChatSeen {
                                username: sender,
                                last_msg_id,
                            } => {
                                let _ = app.emit(
                                    "sync://chat-seen",
                                    serde_json::json!({
                                        "username": sender,
                                        "lastMsgId": last_msg_id,
                                        "via": "syncplay",
                                    }),
                                );
                            }
                            CloudServerMsg::IntroSkipVote {
                                username: sender,
                                seg_key,
                            } => {
                                let _ = app.emit(
                                    "sync://intro-skip-vote",
                                    serde_json::json!({
                                        "username": sender,
                                        "segKey": seg_key,
                                        "via": "p2pRelay",
                                    }),
                                );
                            }
                            CloudServerMsg::Reaction {
                                username: sender,
                                avatar_id,
                                emoji,
                                count,
                            } => {
                                let _ = app.emit(
                                    "sync://reaction",
                                    serde_json::json!({
                                        "username": sender,
                                        "avatarId": avatar_id,
                                        "emoji": emoji,
                                        "count": count,
                                        "via": "syncplay",
                                    }),
                                );
                            }
                            CloudServerMsg::Typing { username: sender, is_typing } => {
                                let _ = app.emit(
                                    "sync://chat-typing",
                                    serde_json::json!({
                                        "username": sender,
                                        "isTyping": is_typing,
                                    }),
                                );
                            }
                            CloudServerMsg::TurnCredentials {
                                enabled,
                                username,
                                credential,
                                urls,
                                ttl_secs,
                                reason: _,
                            } => {
                                p2p.try_send(P2pControlCmd::TurnCredentialsReady {
                                    enabled,
                                    username,
                                    credential,
                                    urls,
                                    ttl_secs,
                                });
                            }
                            CloudServerMsg::DiagToken {
                                enabled,
                                token,
                                session_id,
                                exp_ms,
                            } => {
                                if enabled {
                                    if let (Some(tok), Some(sid), Some(exp)) = (token, session_id, exp_ms) {
                                        crate::error_report::ErrorReporter::global()
                                            .set_diag_token(sid, tok, exp);
                                    }
                                }
                            }
                            CloudServerMsg::RoomVoiceNote {
                                id,
                                username: sender,
                                avatar_id,
                                duration_ms,
                                data_b64,
                                waveform,
                            } => {
                                let _ = app.emit(
                                    "sync://room-voice-note",
                                    serde_json::json!({
                                        "id": id,
                                        "username": sender,
                                        "avatarId": avatar_id,
                                        "durationMs": duration_ms,
                                        "dataB64": data_b64,
                                        "waveform": waveform,
                                    }),
                                );
                            }
                            CloudServerMsg::Error { code, message } => {
                                if code == "ROOM_OCCUPIED" {
                                    break CloudSessionExit::RoomOccupiedCollision;
                                }
                                if code == "BAD_PASSWORD" || code == "RATE_LIMITED" {
                                    break CloudSessionExit::FatalAuth { message };
                                }
                                if code != "UNSUPPORTED" {
                                    let _ = app.emit("sync://error", serde_json::json!({ "message": message }));
                                }
                            }
                        }
                    }
                    Some(Ok(_)) => {
                        awaiting_pong_since = None;
                        sent_ping_retry = false;
                    }
                }
            }

            cmd = rx.recv() => {
                let Some(cmd) = cmd else {
                    if hybrid_sync.is_coordinator(&active_username)
                        && hybrid_sync.p2p_dirty_on_server
                    {
                        let (cp_pos, cp_paused) = if let Some(ref st) = last_state {
                            let srv_now = clock.estimated_server_ms(now_epoch_ms());
                            (st.projected_position(srv_now), st.paused)
                        } else {
                            let snap = mpv.snapshot();
                            let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                            let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                            (map_local_to_room_piecewise(snap.position, tx, &segs, None), snap.paused)
                        };
                        if let Some(frame) = send_msg(&CloudClientMsg::SyncCheckpoint {
                            position: cp_pos,
                            paused: cp_paused,
                            seq: hybrid_sync.seq,
                        }) {
                            let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            hybrid_sync.mark_server_synced();
                        }
                    }
                    break CloudSessionExit::Clean;
                };
                if !was_connected {
                    match &cmd {
                        SyncCommand::SetFile(_)
                        | SyncCommand::SetReady { .. }
                        | SyncCommand::UserPlay(_)
                        | SyncCommand::UserPause(_)
                        | SyncCommand::UserSeek(_)
                        | SyncCommand::SendChat { .. }
                        | SyncCommand::SendChatEdit { .. }
                        | SyncCommand::SendChatDelete { .. }
                        | SyncCommand::SendChatReact { .. }
                        | SyncCommand::SendChatSeen { .. }
                        | SyncCommand::SendReaction { .. }
                        | SyncCommand::SendRatingVote { .. }
                        | SyncCommand::SendRoomName { .. }
                        | SyncCommand::SendSubtitleShare { .. } => {
                            outbox.push(cmd);
                            continue;
                        }
                        _ => {}
                    }
                }
                match cmd {
                    SyncCommand::SetFile(meta) => {
                        if !(meta.is_none() && last_sent_file_none) {
                            let wire = meta.as_ref().map(to_wire_file);
                            if let Some(frame) = send_msg(&CloudClientMsg::File { file: wire }) {
                                if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                    break CloudSessionExit::Error {
                                        message,
                                        was_connected,
                                    };
                                }
                            }
                            last_sent_file_none = meta.is_none();
                        }
                        emit_cloud_participants(app, &last_participants, local_file);
                        p2p.try_send(P2pControlCmd::UpdateLocalMedia(build_p2p_local_media(
                            local_file,
                            local_media_path,
                            has_user_alignment,
                        )));
                        if meta.is_none() {
                            needs_initial_media_sync = false;
                            pending_remote_state = None;
                            pending_remote_deadline = None;
                            waiting_hold = false;
                            outbox.playback = None;
                            outbox.latest_seek = None;
                        }
                        if let Some(ref m) = meta {
                            if m.duration_secs > 0.0 {
                                let in_align_mode =
                                    align_mode.lock().ok().map(|g| *g).unwrap_or(false);
                                let recent_local_action = last_local_action_at
                                    .is_some_and(|t| t.elapsed() < Duration::from_millis(800));
                                let local_id = build_local_file_identity(local_file);
                                let has_compatible_active_peer = last_participants.iter().any(|p| {
                                    if p.username.eq_ignore_ascii_case(&active_username) {
                                        return false;
                                    }
                                    let Some(ref pf) = p.file else {
                                        return false;
                                    };
                                    is_peer_file_compatible_for_sync(local_id.as_ref(), pf)
                                });
                                if should_clear_initial_sync_on_set_file(has_compatible_active_peer) {
                                    needs_initial_media_sync = false;
                                }
                                if !is_scrubbing
                                    && !in_align_mode
                                    && !awaiting_self_echo
                                    && !recent_local_action
                                    && pending_seek_pos.is_none()
                                    && has_compatible_active_peer
                                {
                                    if mpv.is_loading_media() {
                                        needs_initial_media_sync = true;
                                    } else if let Some(ref st) = last_state {
                                        needs_initial_media_sync = false;
                                        pause_mismatch_ticks = 0;
                                        seek_breach_ticks = 0;
                                        if apply_welcome_playback_state(
                                            app,
                                            mpv,
                                            st,
                                            clock,
                                            timeline_transform,
                                            timeline_segments,
                                            local_media_duration(local_file),
                                            &mut waiting_hold,
                                            false,
                                        ) {
                                            last_seek_dispatched_at = Some(Instant::now());
                                        }
                                    }
                                }
                            }
                        }
                    }
                    SyncCommand::SetReady { is_ready, manual } => {
                        if last_sent_ready != Some((is_ready, manual)) {
                            if let Some(frame) = send_msg(&CloudClientMsg::Ready { is_ready, manual }) {
                                if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                    break CloudSessionExit::Error {
                                        message,
                                        was_connected,
                                    };
                                }
                            }
                            last_sent_ready = Some((is_ready, manual));
                        }
                    }
                    SyncCommand::UserPlay(local_pos) => {
                        let locked_out = current_control.host_control_active
                            && !current_control.local_is_host
                            && !current_control.local_is_admin;
                        if locked_out {
                            if let Some(ref st) = last_state {
                                if apply_remote_playback_state(
                                    app,
                                    mpv,
                                    st,
                                    clock,
                                    &drift_ctrl,
                                    timeline_transform,
                                    timeline_segments,
                                    local_media_duration(local_file),
                                    &mut waiting_hold,
                                ) {
                                    last_seek_dispatched_at = Some(Instant::now());
                                }
                            } else {
                                let cmd_load_origin = mpv.current_load_identity();
                                let _ = mpv.apply_sync_pause_for_identity(app, true, cmd_load_origin);
                            }
                            continue;
                        }
                        is_scrubbing = false;
                        scrubbing_started_at = None;
                        pending_seek_pos = None;
                        pending_seek_deadline = None;
                        // Ready-Play Gate: block Play if any peer manually marked Not Ready.
                        let blocked_users: Vec<String> = last_participants
                            .iter()
                            .filter(|p| {
                                !p.username.eq_ignore_ascii_case(&active_username)
                                    && p.manual_not_ready
                                    && !p.is_ready
                            })
                            .map(|p| p.username.clone())
                            .collect();
                        if !blocked_users.is_empty() {
                            let cmd_load_origin = mpv.current_load_identity();
                            let _ = mpv.apply_sync_pause_for_identity(app, true, cmd_load_origin);
                            let _ = app.emit(
                                "sync://play-blocked",
                                serde_json::json!({ "usernames": blocked_users }),
                            );
                            continue;
                        }
                        let cmd_load_origin = mpv.current_load_identity();
                        if let Ok(mut guard) = local_ready.lock() {
                            *guard = true;
                        }
                        let _ = mpv.apply_sync_pause_for_identity(app, false, cmd_load_origin);
                        waiting_hold = false;
                        awaiting_self_echo = true;
                        last_local_action_at = Some(Instant::now());
                        pending_seek_pos = None;
                        pending_seek_deadline = None;
                        let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                        let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                        let hint_room = last_state
                            .as_ref()
                            .map(|s| s.projected_position(clock.estimated_server_ms(now_epoch_ms())));
                        let room_pos = map_local_to_room_piecewise(local_pos, tx, &segs, hint_room);
                        // T2.8: Send latency-critical Play BEFORE Ready.
                        let srv_ms = clock.estimated_server_ms(now_epoch_ms());
                        let aid = next_action_id(&active_username);
                        hybrid_sync.record_action_id(&aid);
                        let p2p_now_ms = p2p.voice.start_instant.elapsed().as_secs_f64() * 1000.0;
                        let mut sent_p2p = false;
                        if can_use_p2p_sync(&last_participants, &active_username, &p2p, &server_caps) {
                            if hybrid_sync.is_coordinator(&active_username) {
                                let targets = collect_p2p_targets(&last_participants, &active_username);
                                let seq = hybrid_sync.next_seq();
                                if p2p.try_send_checked(P2pControlCmd::SendSyncState {
                                    position: room_pos,
                                    paused: false,
                                    seq,
                                    epoch: hybrid_sync.epoch,
                                    do_seek: false,
                                    speed: Some(party_speed),
                                    action_id: Some(aid.clone()),
                                    reason: Some("play".to_string()),
                                    file_sig: local_file_sig(local_file),
                                    targets,
                                }) {
                                    hybrid_sync.mark_p2p_mutation(p2p_now_ms);
                                    last_state = Some(CloudPlaybackState {
                                        position: room_pos,
                                        paused: false,
                                        seq: hybrid_sync.last_server_seq,
                                        server_time_ms: srv_ms,
                                        set_by: Some(active_username.clone()),
                                        do_seek: false,
                                        speed: Some(party_speed),
                                    });
                                    *last_known_room_state = Some((room_pos, false));
                                    let _ = app.emit(
                                        "sync://room-state",
                                        serde_json::json!({ "position": room_pos, "paused": false }),
                                    );
                                    hybrid_sync.schedule_fallback(PendingFallbackAction {
                                        action_id: aid.clone(),
                                        kind: SyncActionKind::Play,
                                        position: room_pos,
                                        deadline_ms: p2p_now_ms + P2P_FAILOVER_DEADLINE_MS,
                                        sent_via_p2p: true,
                                    });
                                    sent_p2p = true;
                                }
                            } else if let Some(coord) = hybrid_sync.coordinator_username.clone() {
                                if p2p.try_send_checked(P2pControlCmd::SendSyncRequest {
                                    action: "play".to_string(),
                                    position: room_pos,
                                    action_id: aid.clone(),
                                    epoch: hybrid_sync.epoch,
                                    file_sig: local_file_sig(local_file),
                                    targets: vec![coord],
                                }) {
                                    hybrid_sync.schedule_fallback(PendingFallbackAction {
                                        action_id: aid.clone(),
                                        kind: SyncActionKind::Play,
                                        position: room_pos,
                                        deadline_ms: p2p_now_ms + P2P_FAILOVER_DEADLINE_MS,
                                        sent_via_p2p: true,
                                    });
                                    sent_p2p = true;
                                }
                            }
                        }
                        if !sent_p2p {
                            if let Some(frame) = send_msg(&CloudClientMsg::Play {
                                position: room_pos,
                                client_server_ms: Some(srv_ms),
                                action_id: Some(aid),
                            }) {
                                if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                    break CloudSessionExit::Error {
                                        message,
                                        was_connected,
                                    };
                                }
                            }
                        }
                        if !last_sent_ready.is_some_and(|(r, _)| r) {
                            if let Some(frame) = send_msg(&CloudClientMsg::Ready {
                                is_ready: true,
                                manual: true,
                            }) {
                                if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                    break CloudSessionExit::Error {
                                        message,
                                        was_connected,
                                    };
                                }
                                last_sent_ready = Some((true, true));
                            }
                        }
                    }
                    SyncCommand::UserPause(local_pos) => {
                        is_scrubbing = false;
                        scrubbing_started_at = None;
                        waiting_hold = false;
                        let locked_out = current_control.host_control_active
                            && !current_control.local_is_host
                            && !current_control.local_is_admin;
                        if locked_out {
                            if let Some(ref st) = last_state {
                                if apply_remote_playback_state(
                                    app,
                                    mpv,
                                    st,
                                    clock,
                                    &drift_ctrl,
                                    timeline_transform,
                                    timeline_segments,
                                    local_media_duration(local_file),
                                    &mut waiting_hold,
                                ) {
                                    last_seek_dispatched_at = Some(Instant::now());
                                }
                            } else {
                                let cmd_load_origin = mpv.current_load_identity();
                                let _ = mpv.apply_sync_pause_for_identity(app, true, cmd_load_origin);
                            }
                            continue;
                        }
                        let cmd_load_origin = mpv.current_load_identity();
                        let _ = mpv.apply_sync_pause_for_identity(app, true, cmd_load_origin);
                        waiting_hold = false;
                        awaiting_self_echo = true;
                        last_local_action_at = Some(Instant::now());
                        pending_seek_pos = None;
                        pending_seek_deadline = None;
                        let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                        let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                        let hint_room = last_state
                            .as_ref()
                            .map(|s| s.projected_position(clock.estimated_server_ms(now_epoch_ms())));
                        let room_pos = map_local_to_room_piecewise(local_pos, tx, &segs, hint_room);
                        let srv_ms = clock.estimated_server_ms(now_epoch_ms());
                        let aid = next_action_id(&active_username);
                        hybrid_sync.record_action_id(&aid);
                        let p2p_now_ms = p2p.voice.start_instant.elapsed().as_secs_f64() * 1000.0;
                        let mut sent_p2p = false;
                        if can_use_p2p_sync(&last_participants, &active_username, &p2p, &server_caps) {
                            if hybrid_sync.is_coordinator(&active_username) {
                                let targets = collect_p2p_targets(&last_participants, &active_username);
                                let seq = hybrid_sync.next_seq();
                                if p2p.try_send_checked(P2pControlCmd::SendSyncState {
                                    position: room_pos,
                                    paused: true,
                                    seq,
                                    epoch: hybrid_sync.epoch,
                                    do_seek: false,
                                    speed: Some(party_speed),
                                    action_id: Some(aid.clone()),
                                    reason: Some("pause".to_string()),
                                    file_sig: local_file_sig(local_file),
                                    targets,
                                }) {
                                    hybrid_sync.mark_p2p_mutation(p2p_now_ms);
                                    last_state = Some(CloudPlaybackState {
                                        position: room_pos,
                                        paused: true,
                                        seq: hybrid_sync.last_server_seq,
                                        server_time_ms: srv_ms,
                                        set_by: Some(active_username.clone()),
                                        do_seek: false,
                                        speed: Some(party_speed),
                                    });
                                    *last_known_room_state = Some((room_pos, true));
                                    let _ = app.emit(
                                        "sync://room-state",
                                        serde_json::json!({ "position": room_pos, "paused": true }),
                                    );
                                    hybrid_sync.schedule_fallback(PendingFallbackAction {
                                        action_id: aid.clone(),
                                        kind: SyncActionKind::Pause,
                                        position: room_pos,
                                        deadline_ms: p2p_now_ms + P2P_FAILOVER_DEADLINE_MS,
                                        sent_via_p2p: true,
                                    });
                                    sent_p2p = true;
                                }
                            } else if let Some(coord) = hybrid_sync.coordinator_username.clone() {
                                if p2p.try_send_checked(P2pControlCmd::SendSyncRequest {
                                    action: "pause".to_string(),
                                    position: room_pos,
                                    action_id: aid.clone(),
                                    epoch: hybrid_sync.epoch,
                                    file_sig: local_file_sig(local_file),
                                    targets: vec![coord],
                                }) {
                                    hybrid_sync.schedule_fallback(PendingFallbackAction {
                                        action_id: aid.clone(),
                                        kind: SyncActionKind::Pause,
                                        position: room_pos,
                                        deadline_ms: p2p_now_ms + P2P_FAILOVER_DEADLINE_MS,
                                        sent_via_p2p: true,
                                    });
                                    sent_p2p = true;
                                }
                            }
                        }
                        if !sent_p2p {
                            if let Some(frame) = send_msg(&CloudClientMsg::Pause {
                                position: room_pos,
                                client_server_ms: Some(srv_ms),
                                action_id: Some(aid),
                            }) {
                                if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                    break CloudSessionExit::Error {
                                        message,
                                        was_connected,
                                    };
                                }
                            }
                        }
                    }
                    SyncCommand::UserSeek(local_pos) => {
                        waiting_hold = false;
                        let locked_out = current_control.host_control_active
                            && !current_control.local_is_host
                            && !current_control.local_is_admin;
                        if locked_out {
                            if let Some(ref st) = last_state {
                                if apply_remote_playback_state(
                                    app,
                                    mpv,
                                    st,
                                    clock,
                                    &drift_ctrl,
                                    timeline_transform,
                                    timeline_segments,
                                    local_media_duration(local_file),
                                    &mut waiting_hold,
                                ) {
                                    last_seek_dispatched_at = Some(Instant::now());
                                }
                            } else {
                                let cmd_load_origin = mpv.current_load_identity();
                                let _ = mpv.apply_sync_pause_for_identity(app, true, cmd_load_origin);
                            }
                            continue;
                        }
                        awaiting_self_echo = true;
                        last_local_action_at = Some(Instant::now());
                        let leading_edge = !is_scrubbing
                            && last_seek_sent_at
                                .is_none_or(|t| t.elapsed() >= Duration::from_millis(150));
                        if leading_edge {
                            pending_seek_pos = None;
                            pending_seek_deadline = None;
                            let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                            let segs = timeline_segments.lock().ok().map(|g| g.clone()).unwrap_or_default();
                            let hint_room = last_state
                                .as_ref()
                                .map(|s| s.projected_position(clock.estimated_server_ms(now_epoch_ms())));
                            let room_pos = map_local_to_room_piecewise(local_pos, tx, &segs, hint_room);
                            let srv_ms = clock.estimated_server_ms(now_epoch_ms());
                            let aid = next_action_id(&active_username);
                            hybrid_sync.record_action_id(&aid);
                            let p2p_now_ms = p2p.voice.start_instant.elapsed().as_secs_f64() * 1000.0;
                            let mut sent_p2p = false;
                            if can_use_p2p_sync(&last_participants, &active_username, &p2p, &server_caps) {
                                if hybrid_sync.is_coordinator(&active_username) {
                                    let targets = collect_p2p_targets(&last_participants, &active_username);
                                    let seq = hybrid_sync.next_seq();
                                    let paused_now = last_state.as_ref().is_some_and(|s| s.paused);
                                    if p2p.try_send_checked(P2pControlCmd::SendSyncState {
                                        position: room_pos,
                                        paused: paused_now,
                                        seq,
                                        epoch: hybrid_sync.epoch,
                                        do_seek: true,
                                        speed: Some(party_speed),
                                        action_id: Some(aid.clone()),
                                        reason: Some("seek".to_string()),
                                        file_sig: local_file_sig(local_file),
                                        targets,
                                    }) {
                                        hybrid_sync.mark_p2p_mutation(p2p_now_ms);
                                        last_state = Some(CloudPlaybackState {
                                            position: room_pos,
                                            paused: paused_now,
                                            seq: hybrid_sync.last_server_seq,
                                            server_time_ms: srv_ms,
                                            set_by: Some(active_username.clone()),
                                            do_seek: true,
                                            speed: Some(party_speed),
                                        });
                                        *last_known_room_state = Some((room_pos, paused_now));
                                        let _ = app.emit(
                                            "sync://room-state",
                                            serde_json::json!({ "position": room_pos, "paused": paused_now }),
                                        );
                                        hybrid_sync.schedule_fallback(PendingFallbackAction {
                                            action_id: aid.clone(),
                                            kind: SyncActionKind::Seek,
                                            position: room_pos,
                                            deadline_ms: p2p_now_ms + P2P_FAILOVER_DEADLINE_MS,
                                            sent_via_p2p: true,
                                        });
                                        sent_p2p = true;
                                    }
                                } else if let Some(coord) = hybrid_sync.coordinator_username.clone() {
                                    if p2p.try_send_checked(P2pControlCmd::SendSyncRequest {
                                        action: "seek".to_string(),
                                        position: room_pos,
                                        action_id: aid.clone(),
                                        epoch: hybrid_sync.epoch,
                                        file_sig: local_file_sig(local_file),
                                        targets: vec![coord],
                                    }) {
                                        hybrid_sync.schedule_fallback(PendingFallbackAction {
                                            action_id: aid.clone(),
                                            kind: SyncActionKind::Seek,
                                            position: room_pos,
                                            deadline_ms: p2p_now_ms + P2P_FAILOVER_DEADLINE_MS,
                                            sent_via_p2p: true,
                                        });
                                        sent_p2p = true;
                                    }
                                }
                            }
                            last_seek_sent_at = Some(Instant::now());
                            if !sent_p2p {
                                if let Some(frame) = send_msg(&CloudClientMsg::Seek {
                                    position: room_pos,
                                    client_server_ms: Some(srv_ms),
                                    action_id: Some(aid),
                                }) {
                                    if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                        break CloudSessionExit::Error {
                                            message,
                                            was_connected,
                                        };
                                    }
                                }
                            }
                        } else {
                            pending_seek_pos = Some(local_pos);
                            if pending_seek_deadline.is_none() {
                                let debounce = if is_scrubbing {
                                    SEEK_SCRUB_DEBOUNCE
                                } else {
                                    SEEK_TAP_DEBOUNCE
                                };
                                pending_seek_deadline =
                                    Some(tokio::time::Instant::now() + debounce);
                            }
                        }
                    }
                    SyncCommand::ResetForNewFile => {
                        is_scrubbing = false;
                        scrubbing_started_at = None;
                        waiting_hold = false;
                        pending_seek_pos = None;
                        pending_seek_deadline = None;
                        pending_remote_state = None;
                        pending_remote_deadline = None;
                        needs_initial_media_sync = false;
                        if let Ok(mut g) = timeline_transform.lock() {
                            *g = TimelineTransform::default();
                        }
                        if let Ok(mut g) = timeline_segments.lock() {
                            g.clear();
                        }
                        if let Ok(mut g) = has_user_alignment.lock() {
                            *g = false;
                        }
                        soft_speed_active = false;
                        last_speed = 1.0;
                        last_applied_mpv_speed = 1.0;
                        p2p.try_send(P2pControlCmd::UpdateLocalMedia(None));
                        let req = mpv.next_request_id();
                        let _ = mpv.send_command(set_speed_cmd(req, 1.0));
                        let _ = app.emit("sync://timeline-transform", TimelineTransform::default());
                        let _ = app.emit("sync://timeline-segments", Vec::<TimelineSegment>::new());
                        if !was_connected {
                            outbox.push(SyncCommand::ResetForNewFile);
                            continue;
                        }
                        if !last_sent_file_none {
                            if let Some(frame) = send_msg(&CloudClientMsg::File { file: None }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                            last_sent_file_none = true;
                        }
                        if last_sent_ready != Some((false, false)) {
                            if let Some(frame) = send_msg(&CloudClientMsg::Ready {
                                is_ready: false,
                                manual: false,
                            }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                            last_sent_ready = Some((false, false));
                        }
                    }
                    SyncCommand::ForceResync => {
                        is_scrubbing = false;
                        scrubbing_started_at = None;
                        waiting_hold = false;
                        if let Ok(mut g) = align_mode.lock() {
                            *g = false;
                        }
                        force_snap_next_state = true;
                        if let Some(frame) = send_msg(&CloudClientMsg::Ping {
                            client_ms: now_epoch_ms(),
                            rtt_ms: reported_rtt_ms(clock),
                        }) {
                            if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                break CloudSessionExit::Error {
                                    message,
                                    was_connected,
                                };
                            }
                        }
                        if let Some(frame) = send_msg(&CloudClientMsg::Resync) {
                            if let Err(message) = send_ws_bounded(&mut ws_tx, frame).await {
                                break CloudSessionExit::Error {
                                    message,
                                    was_connected,
                                };
                            }
                        }
                    }
                    SyncCommand::SetScrubbing(s) => {
                        is_scrubbing = s;
                        scrubbing_started_at = s.then(Instant::now);
                    }
                    SyncCommand::SetTimelineTransform(tx) => {
                        waiting_hold = false;
                        let next_tx = tx.sanitized();
                        if let Ok(mut g) = timeline_transform.lock() {
                            *g = next_tx;
                        }
                        if let Ok(mut g) = timeline_segments.lock() {
                            g.clear();
                        }
                        if let Ok(mut g) = has_user_alignment.lock() {
                            *g = !next_tx.is_identity();
                        }
                        let _ = app.emit("sync://timeline-segments", Vec::<TimelineSegment>::new());
                        p2p.try_send(P2pControlCmd::UpdateLocalMedia(build_p2p_local_media(
                            local_file,
                            local_media_path,
                            has_user_alignment,
                        )));
                        let in_align_mode = align_mode.lock().ok().map(|g| *g).unwrap_or(false);
                        if !in_align_mode {
                            let base_speed = next_tx.effective_speed(party_speed);
                            soft_speed_active = false;
                            last_speed = 1.0;
                            last_applied_mpv_speed = base_speed;
                            let req = mpv.next_request_id();
                            let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                            if !is_scrubbing {
                                if let Some(ref st) = last_state {
                                    let mut snap_st = st.clone();
                                    snap_st.do_seek = true;
                                    if apply_remote_playback_state(
                                        app,
                                        mpv,
                                        &snap_st,
                                        clock,
                                        &drift_ctrl,
                                        timeline_transform,
                                        timeline_segments,
                                        local_media_duration(local_file),
                                        &mut waiting_hold,
                                    ) {
                                        last_seek_dispatched_at = Some(Instant::now());
                                    }
                                }
                            }
                        }
                    }
                    SyncCommand::NudgeTimelineOffset(delta) => {
                        waiting_hold = false;
                        let next_tx = if let Ok(mut g) = timeline_transform.lock() {
                            g.offset_secs += delta;
                            *g = g.sanitized();
                            *g
                        } else {
                            TimelineTransform::default()
                        };
                        if let Ok(mut g) = timeline_segments.lock() {
                            g.clear();
                        }
                        if let Ok(mut g) = has_user_alignment.lock() {
                            *g = true;
                        }
                        let _ = app.emit("sync://timeline-transform", next_tx);
                        let _ = app.emit("sync://timeline-segments", Vec::<TimelineSegment>::new());
                        p2p.try_send(P2pControlCmd::UpdateLocalMedia(build_p2p_local_media(
                            local_file,
                            local_media_path,
                            has_user_alignment,
                        )));
                        let in_align_mode = align_mode.lock().ok().map(|g| *g).unwrap_or(false);
                        if !in_align_mode {
                            let base_speed = next_tx.effective_speed(party_speed);
                            soft_speed_active = false;
                            last_speed = 1.0;
                            last_applied_mpv_speed = base_speed;
                            let req = mpv.next_request_id();
                            let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                            if !is_scrubbing {
                                if let Some(ref st) = last_state {
                                    let mut snap_st = st.clone();
                                    snap_st.do_seek = true;
                                    if apply_remote_playback_state(
                                        app,
                                        mpv,
                                        &snap_st,
                                        clock,
                                        &drift_ctrl,
                                        timeline_transform,
                                        timeline_segments,
                                        local_media_duration(local_file),
                                        &mut waiting_hold,
                                    ) {
                                        last_seek_dispatched_at = Some(Instant::now());
                                    }
                                }
                            }
                        }
                    }
                    SyncCommand::SetAlignMode(enabled) => {
                        if let Ok(mut g) = align_mode.lock() {
                            *g = enabled;
                        }
                        if enabled {
                            if let Some(ref st) = last_state {
                                let server_now = clock.estimated_server_ms(now_epoch_ms());
                                let room_pos = st.projected_position(server_now);
                                *last_known_room_state = Some((room_pos, st.paused));
                                let _ = app.emit(
                                    "sync://room-state",
                                    serde_json::json!({ "position": room_pos, "paused": st.paused }),
                                );
                            }
                        } else {
                            waiting_hold = false;
                            let tx = timeline_transform.lock().ok().map(|g| *g).unwrap_or_default();
                            let base_speed = tx.effective_speed(party_speed);
                            soft_speed_active = false;
                            last_speed = 1.0;
                            last_applied_mpv_speed = base_speed;
                            let req = mpv.next_request_id();
                            let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                            if !is_scrubbing {
                                if let Some(ref st) = last_state {
                                    let mut snap_st = st.clone();
                                    snap_st.do_seek = true;
                                    if apply_remote_playback_state(
                                        app,
                                        mpv,
                                        &snap_st,
                                        clock,
                                        &drift_ctrl,
                                        timeline_transform,
                                        timeline_segments,
                                        local_media_duration(local_file),
                                        &mut waiting_hold,
                                    ) {
                                        last_seek_dispatched_at = Some(Instant::now());
                                    }
                                }
                            }
                        }
                    }
                    SyncCommand::AlignSceneHere { local_pos_secs, reply } => {
                        waiting_hold = false;
                        let local_pos = local_pos_secs.unwrap_or_else(|| mpv.snapshot().position);
                        let room_pos = last_state
                            .as_ref()
                            .map(|s| s.projected_position(clock.estimated_server_ms(now_epoch_ms())))
                            .unwrap_or(local_pos);
                        let next_tx = if let Ok(mut g) = timeline_transform.lock() {
                            g.offset_secs = local_pos - room_pos * g.scale;
                            *g = g.sanitized();
                            *g
                        } else {
                            TimelineTransform::default()
                        };
                        if let Ok(mut g) = timeline_segments.lock() {
                            g.clear();
                        }
                        if let Ok(mut g) = has_user_alignment.lock() {
                            *g = true;
                        }
                        if let Ok(mut g) = align_mode.lock() {
                            *g = false;
                        }
                        let _ = app.emit("sync://timeline-transform", next_tx);
                        let _ = app.emit("sync://timeline-segments", Vec::<TimelineSegment>::new());
                        p2p.try_send(P2pControlCmd::UpdateLocalMedia(build_p2p_local_media(
                            local_file,
                            local_media_path,
                            has_user_alignment,
                        )));
                        let base_speed = next_tx.effective_speed(party_speed);
                        soft_speed_active = false;
                        last_speed = 1.0;
                        last_applied_mpv_speed = base_speed;
                        let req = mpv.next_request_id();
                        let _ = mpv.send_command(set_speed_cmd(req, base_speed));
                        if let Some(ref st) = last_state {
                            let mut snap_st = st.clone();
                            snap_st.do_seek = true;
                            if apply_remote_playback_state(
                                app,
                                mpv,
                                &snap_st,
                                clock,
                                &drift_ctrl,
                                timeline_transform,
                                timeline_segments,
                                local_media_duration(local_file),
                                &mut waiting_hold,
                            ) {
                                last_seek_dispatched_at = Some(Instant::now());
                            }
                        }
                        let _ = reply.send(next_tx);
                    }
                    SyncCommand::TriggerP2pRealign { force } => {
                        p2p.try_send(P2pControlCmd::TriggerRealign { force });
                    }
                    SyncCommand::SetAdmin { username: target, grant, reply } => {
                        if !current_control.local_is_host {
                            let _ = reply.send(Err("Only the room host can manage admins.".to_string()));
                        } else {
                            if let Some(frame) = send_msg(&CloudClientMsg::SetAdmin {
                                username: target,
                                grant,
                            }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                            let _ = reply.send(Ok(()));
                        }
                    }
                    SyncCommand::ReleaseHostControlOnLeave { reply } => {
                        if current_control.local_is_host {
                            if let Some(frame) = send_msg(&CloudClientMsg::ReleaseHost) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                        }
                        let _ = reply.send(());
                    }
                    SyncCommand::SendReaction { emoji, avatar_id, count } => {
                        p2p.try_send(P2pControlCmd::SendReaction { emoji, avatar_id, count });
                    }
                    SyncCommand::SendRatingVote { key, score, avatar_id, hearted } => {
                        if let Some(encoded) = epilod_core::p2p::encode_epv_rating(&epilod_core::p2p::RatingVotePacket {
                            key: key.clone(),
                            score,
                            avatar_id: avatar_id.clone(),
                            hearted,
                        }) {
                            let msg_id = format!("epv-{}-{}-{}", key, score, u8::from(hearted));
                            if let Some(frame) = send_msg(&CloudClientMsg::Chat {
                                id: msg_id,
                                text: encoded,
                                avatar_id,
                                reply_to_id: None,
                            }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                        }
                    }
                    SyncCommand::SendRoomName { room_name } => {
                        let encoded = epilod_core::p2p::encode_epn_room_name(&room_name);
                        let msg_id = format!("rn-{}", now_epoch_ms());
                        if let Some(frame) = send_msg(&CloudClientMsg::Chat {
                            id: msg_id,
                            text: encoded,
                            avatar_id: String::new(),
                            reply_to_id: None,
                        }) {
                            let _ = send_ws_bounded(&mut ws_tx, frame).await;
                        }
                    }
                    SyncCommand::SetPartySpeed(spd) => {
                        let clamped = spd.clamp(0.5, 2.0);
                        if !current_control.host_control_active
                            || current_control.local_is_host
                            || current_control.local_is_admin
                        {
                            party_speed = clamped;
                            let _ = app.emit(
                                "sync://party-speed",
                                serde_json::json!({ "speed": party_speed, "username": active_username }),
                            );
                            let tx_cur = timeline_transform
                                .lock()
                                .ok()
                                .map(|g| *g)
                                .unwrap_or_default();
                            let eff = tx_cur.effective_speed(party_speed);
                            last_applied_mpv_speed = eff;
                            let req = mpv.next_request_id();
                            let _ = mpv.send_command(set_speed_cmd(req, eff));

                            let aid = next_action_id(&active_username);
                            hybrid_sync.record_action_id(&aid);
                            let srv_ms = clock.estimated_server_ms(now_epoch_ms());
                            let cur_pos = last_state
                                .as_ref()
                                .map(|s| s.projected_position(srv_ms))
                                .unwrap_or(0.0);
                            let cur_paused = last_state.as_ref().is_some_and(|s| s.paused);
                            last_state = Some(CloudPlaybackState {
                                position: cur_pos,
                                paused: cur_paused,
                                seq: hybrid_sync.last_server_seq,
                                server_time_ms: srv_ms,
                                set_by: Some(active_username.clone()),
                                do_seek: false,
                                speed: Some(party_speed),
                            });
                            let targets = collect_p2p_targets(&last_participants, &active_username);
                            if !targets.is_empty() && can_use_p2p_sync(&last_participants, &active_username, &p2p, &server_caps) {
                                let seq = hybrid_sync.next_seq();
                                let _ = p2p.try_send_checked(P2pControlCmd::SendSyncState {
                                    position: cur_pos,
                                    paused: cur_paused,
                                    seq,
                                    epoch: hybrid_sync.epoch,
                                    do_seek: false,
                                    speed: Some(party_speed),
                                    action_id: Some(aid.clone()),
                                    reason: Some("speed".to_string()),
                                    file_sig: local_file_sig(local_file),
                                    targets,
                                });
                            }
                            if let Some(frame) = send_msg(&CloudClientMsg::SetSpeed {
                                speed: party_speed,
                                action_id: Some(aid),
                            }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                        }
                    }
                    SyncCommand::SendSpotPing { x_mil, y_mil } => {
                        p2p.try_send(P2pControlCmd::SendSpotPing { x_mil, y_mil });
                    }
                    SyncCommand::SendRoomVoiceNote {
                        id,
                        avatar_id,
                        duration_ms,
                        data_b64,
                        waveform,
                    } => {
                        p2p.try_send(P2pControlCmd::SendRoomVoiceNote {
                            id: id.clone(),
                            avatar_id: avatar_id.clone(),
                            duration_ms,
                            data_b64: data_b64.clone(),
                            waveform: waveform.clone(),
                        });
                        if !p2p.voice.all_peers_direct.load(std::sync::atomic::Ordering::Relaxed) {
                            if let Some(frame) = send_msg(&CloudClientMsg::RoomVoiceNote {
                                id,
                                avatar_id,
                                duration_ms,
                                data_b64,
                                waveform,
                            }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                        }
                    }
                    SyncCommand::SendChat { id, text, avatar_id, reply_to_id } => {
                        p2p.try_send(P2pControlCmd::SendChat {
                            id,
                            text,
                            avatar_id,
                            reply_to_id,
                        });
                    }
                    SyncCommand::SendChatEdit { target_msg_id, text } => {
                        p2p.try_send(P2pControlCmd::SendChatEdit { target_msg_id, text });
                    }
                    SyncCommand::SendChatDelete { target_msg_id } => {
                        p2p.try_send(P2pControlCmd::SendChatDelete {
                            target_msg_id: target_msg_id.clone(),
                        });
                        if !p2p.voice.all_peers_direct.load(std::sync::atomic::Ordering::Relaxed) {
                            if let Some(frame) = send_msg(&CloudClientMsg::ChatDelete { target_msg_id }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                        }
                    }
                    SyncCommand::SendChatReact { target_msg_id, emoji } => {
                        p2p.try_send(P2pControlCmd::SendChatReact { target_msg_id, emoji });
                    }
                    SyncCommand::SendTyping { is_typing } => {
                        p2p.try_send(P2pControlCmd::SendTyping { is_typing });
                        if !p2p.voice.all_peers_direct.load(std::sync::atomic::Ordering::Relaxed) {
                            if let Some(frame) = send_msg(&CloudClientMsg::Typing { is_typing }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                        }
                    }
                    SyncCommand::SendChatSeen { last_msg_id } => {
                        p2p.try_send(P2pControlCmd::SendChatSeen {
                            last_msg_id: last_msg_id.clone(),
                        });
                        if !p2p.voice.all_peers_direct.load(std::sync::atomic::Ordering::Relaxed) {
                            if let Some(frame) = send_msg(&CloudClientMsg::ChatSeen { last_msg_id }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                        }
                    }
                    SyncCommand::SendIntroSkipVote { seg_key } => {
                        p2p.try_send(P2pControlCmd::SendIntroSkipVote {
                            seg_key: seg_key.clone(),
                        });
                        if !p2p.voice.all_peers_direct.load(std::sync::atomic::Ordering::Relaxed) {
                            if let Some(frame) = send_msg(&CloudClientMsg::IntroSkipVote { seg_key }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                        }
                    }
                    SyncCommand::SendAvatarPresence { avatar_id } => {
                        if let Some(payload) = epilod_core::p2p::encode_ep2_avatar(&avatar_id) {
                            if let Some(frame) = send_msg(&CloudClientMsg::P2pSignal { payload }) {
                                let _ = send_ws_bounded(&mut ws_tx, frame).await;
                            }
                        }
                    }
                    SyncCommand::SendWatcherCard {
                        watcher_id,
                        invite_cap,
                        avatar_id,
                    } => {
                        let ts_ms = now_epoch_ms() as i64;
                        let canonical = format!(
                            "epilod-room-wc-v1:{wire_room}:{active_username}:{watcher_id}:{ts_ms}"
                        );
                        if let Ok(signed) = crate::presence::sign_domain_payload(&canonical) {
                            if signed.watcher_id == watcher_id {
                                let payload = format!(
                                    "~EP2:WT:{watcher_id}:{invite_cap}:{avatar_id}:{ts_ms}:{}:{}",
                                    signed.pubkey_hex, signed.sig_hex
                                );
                                if let Some(frame) = send_msg(&CloudClientMsg::P2pSignal { payload }) {
                                    let _ = send_ws_bounded(&mut ws_tx, frame).await;
                                }
                            }
                        }
                    }
                    SyncCommand::SetChatImageMode { mode } => {
                        p2p.try_send(P2pControlCmd::SetChatImageMode { mode });
                    }
                    SyncCommand::SendChatImage {
                        id,
                        avatar_id,
                        caption,
                        spoiler,
                        width,
                        height,
                        data_b64,
                        reply_to_id,
                    } => {
                        p2p.try_send(P2pControlCmd::SendChatImage {
                            id,
                            avatar_id,
                            caption,
                            spoiler,
                            width,
                            height,
                            data_b64,
                            reply_to_id,
                        });
                    }
                    SyncCommand::RequestChatImage { id, sender } => {
                        p2p.try_send(P2pControlCmd::RequestChatImage { id, sender });
                    }
                    SyncCommand::SendSubtitleShare {
                        id,
                        file_name,
                        ext,
                        lang,
                        content,
                    } => {
                        p2p.try_send(P2pControlCmd::SendSubtitleShare {
                            id,
                            file_name,
                            ext,
                            lang,
                            content,
                        });
                    }
                    SyncCommand::ManualRetry => {}
                }
            }
        }
    };

    close_ws_bounded(&mut ws_tx).await;
    exit_reason
}

fn should_clear_initial_sync_on_set_file(has_compatible_active_peer: bool) -> bool {
    !has_compatible_active_peer
}

fn local_media_duration(local_file: &Arc<Mutex<Option<LocalFileMeta>>>) -> Option<f64> {
    local_file
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|f| f.duration_secs))
        .filter(|d| d.is_finite() && *d > 0.0)
}

#[allow(clippy::too_many_arguments)]
fn apply_remote_playback_state(
    app: &AppHandle,
    mpv: &Arc<MpvController>,
    state: &CloudPlaybackState,
    clock: &ClockSyncEstimator,
    drift_ctrl: &DriftController,
    timeline_transform: &Arc<Mutex<TimelineTransform>>,
    timeline_segments: &Arc<Mutex<Vec<TimelineSegment>>>,
    local_duration: Option<f64>,
    waiting_hold: &mut bool,
) -> bool {
    let apply_load_origin = mpv.current_load_identity();
    let server_now = clock.estimated_server_ms(now_epoch_ms());
    let room_pos = state.projected_position(server_now);
    let tx = timeline_transform
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or_default();
    let segs = timeline_segments
        .lock()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_default();
    let snap = mpv.snapshot();
    let seek_thr = drift_ctrl.seek_threshold_secs(clock.jitter_ms() / 1000.0);
    let plan = compute_hold_aware_playback_plan(
        state,
        room_pos,
        tx,
        &segs,
        local_duration,
        snap.position,
        snap.paused,
        seek_thr,
        false,
        false,
    );
    *waiting_hold = plan.is_hold;

    if let Some(paused) = plan.action.set_pause {
        if paused {
            let req = mpv.next_request_id();
            let _ = mpv.send_command(set_speed_cmd(req, plan.base_speed));
        }
        let _ = mpv.apply_sync_pause_for_identity(app, paused, apply_load_origin);
    }

    if let Some(seek_base) = plan.action.seek_to {
        let req = mpv.next_request_id();
        let _ = mpv.send_command(set_speed_cmd(req, plan.base_speed));
        let lead = if plan.effective_paused {
            0.0
        } else {
            mpv.seek_lead_secs()
        };
        let _ = mpv.dispatch_seek((seek_base + lead).max(0.0), false, None);
        return true;
    }
    false
}

#[allow(clippy::too_many_arguments)]
fn apply_welcome_playback_state(
    app: &AppHandle,
    mpv: &Arc<MpvController>,
    state: &CloudPlaybackState,
    clock: &ClockSyncEstimator,
    timeline_transform: &Arc<Mutex<TimelineTransform>>,
    timeline_segments: &Arc<Mutex<Vec<TimelineSegment>>>,
    local_duration: Option<f64>,
    waiting_hold: &mut bool,
    is_reconnect: bool,
) -> bool {
    let apply_load_origin = mpv.current_load_identity();
    let server_now = clock.estimated_server_ms(now_epoch_ms());
    let room_pos = state.projected_position(server_now);
    let tx = timeline_transform
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or_default();
    let segs = timeline_segments
        .lock()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_default();
    let snap = mpv.snapshot();
    let plan = compute_hold_aware_playback_plan(
        state,
        room_pos,
        tx,
        &segs,
        local_duration,
        snap.position,
        snap.paused,
        0.0,
        true,
        is_reconnect,
    );
    *waiting_hold = plan.is_hold;

    if let Some(paused) = plan.action.set_pause {
        if paused {
            let req = mpv.next_request_id();
            let _ = mpv.send_command(set_speed_cmd(req, plan.base_speed));
        }
        let _ = mpv.apply_sync_pause_for_identity(app, paused, apply_load_origin);
    }

    if let Some(seek_base) = plan.action.seek_to {
        let req = mpv.next_request_id();
        let _ = mpv.send_command(set_speed_cmd(req, plan.base_speed));
        let lead = if plan.effective_paused {
            0.0
        } else {
            mpv.seek_lead_secs()
        };
        let _ = mpv.dispatch_seek((seek_base + lead).max(0.0), false, None);
        return true;
    }
    false
}

/// Fast batched HTTPS `/peek` for Cloudflare endpoints (replaces `__ep_peek_` ghost TCP joins).
pub fn build_cloud_watch_url(endpoint: &str, wire_room: &str, peek_secret: &str) -> Option<String> {
    let base = endpoint.trim().trim_end_matches('/');
    if !base.starts_with("ws://") && !base.starts_with("wss://") {
        return None;
    }
    let ws_url = build_cloud_ws_url(base, wire_room);
    let prefix = format!("{base}/ws");
    let rest = ws_url.strip_prefix(&prefix)?;
    let proof = peek_proof_for_room(wire_room, peek_secret);
    Some(format!("{base}/watch{rest}&proof={proof}"))
}

pub async fn probe_cloud_rooms(
    endpoint: &str,
    targets: &[(String, String, String)],
    checked_at: u64,
) -> Vec<RoomOccupancyDto> {
    let empty_all = || {
        targets
            .iter()
            .map(|(id, _, _)| RoomOccupancyDto {
                id: id.clone(),
                ok: false,
                online_count: 0,
                usernames_preview: Vec::new(),
                peers_preview: Vec::new(),
                active_media_hint: None,
                checked_at,
            })
            .collect::<Vec<_>>()
    };

    let Some((is_tls, host, port)) = parse_endpoint_host_port(&build_cloud_http_base(endpoint))
    else {
        return empty_all();
    };

    const MAX_PEEK_RESPONSE_BYTES: usize = 64 * 1024;
    let wire_rooms: Vec<String> = targets.iter().map(|(_, w, _)| w.clone()).collect();
    let proofs: Vec<String> = targets
        .iter()
        .map(|(_, w, secret)| peek_proof_for_room(w, secret))
        .collect();
    let path = build_cloud_peek_path_with_proofs(&wire_rooms, &proofs);
    let http_req = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: EpilodParty/1\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );

    let body_res = tokio::time::timeout(Duration::from_secs(5), async {
        let tcp = TcpStream::connect((host.as_str(), port)).await.ok()?;
        let _ = tcp.set_nodelay(true);
        let mut buf = Vec::with_capacity(4096);
        if is_tls {
            let connector = shared_tls_connector()?;
            let mut tls = connector.connect(&host, tcp).await.ok()?;
            tls.write_all(http_req.as_bytes()).await.ok()?;
            tls.flush().await.ok()?;
            tls.take((MAX_PEEK_RESPONSE_BYTES as u64) + 1)
                .read_to_end(&mut buf)
                .await
                .ok()?;
        } else {
            let mut tcp = tcp;
            tcp.write_all(http_req.as_bytes()).await.ok()?;
            tcp.flush().await.ok()?;
            tcp.take((MAX_PEEK_RESPONSE_BYTES as u64) + 1)
                .read_to_end(&mut buf)
                .await
                .ok()?;
        }
        if buf.len() > MAX_PEEK_RESPONSE_BYTES {
            return None;
        }
        let (status, decoded_body) = decode_http_response_body(&buf)?;
        if status != 200 {
            return None;
        }
        serde_json::from_slice::<CloudPeekResponse>(&decoded_body).ok()
    })
    .await;

    let Ok(Some(parsed)) = body_res else {
        return empty_all();
    };
    if !parsed.ok {
        return empty_all();
    }

    let map: HashMap<String, _> = parsed.rooms;
    targets
        .iter()
        .map(|(id, wire_room, _)| {
            if let Some(info) = map.get(wire_room) {
                let peers_preview = if !info.peers_preview.is_empty() {
                    info.peers_preview
                        .iter()
                        .take(12)
                        .map(|p| {
                            let clean_av = p
                                .avatar_id
                                .as_deref()
                                .map(epilod_core::p2p::sanitize_avatar_id)
                                .filter(|s| !s.is_empty());
                            RoomPeerPreviewDto {
                                username: p.username.clone(),
                                avatar_id: clean_av,
                            }
                        })
                        .collect()
                } else {
                    info.usernames_preview
                        .iter()
                        .take(12)
                        .map(|u| RoomPeerPreviewDto {
                            username: u.clone(),
                            avatar_id: None,
                        })
                        .collect()
                };
                RoomOccupancyDto {
                    id: id.clone(),
                    ok: true,
                    online_count: info.online_count,
                    usernames_preview: info.usernames_preview.clone(),
                    peers_preview,
                    active_media_hint: info.active_media_hint.clone(),
                    checked_at,
                }
            } else {
                RoomOccupancyDto {
                    id: id.clone(),
                    ok: true,
                    online_count: 0,
                    usernames_preview: Vec::new(),
                    peers_preview: Vec::new(),
                    active_media_hint: None,
                    checked_at,
                }
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outbox_coalesces_playback_and_caps_chats() {
        let mut ob = CloudOutbox::default();
        assert!(ob.is_empty());

        ob.push(SyncCommand::UserPlay(10.0));
        ob.push(SyncCommand::UserSeek(25.0));
        ob.push(SyncCommand::UserPause(26.0));
        assert!(matches!(ob.playback, Some(OutboxPlayback::Pause(p)) if (p - 26.0).abs() < 1e-6));
        assert_eq!(ob.latest_seek, None);

        for i in 0..25 {
            ob.push(SyncCommand::SendChat {
                id: format!("m{i}"),
                text: "hi".into(),
                avatar_id: "1".into(),
                reply_to_id: None,
            });
        }
        assert_eq!(ob.chats.len(), 20);
    }

    #[test]
    fn reroll_p2p_config_handles_passwordless_and_password_protected_rooms() {
        let initial_code = "482915";
        let (new_code, new_wire) =
            crate::syncplay::reroll_distinct_six_digit_code(Some(initial_code)).unwrap();
        assert_ne!(new_code, initial_code);
        assert!(new_wire.starts_with("ep-"));

        // Passwordless room: PSK is None, but P2P still must respawn on new_wire
        let psk_none = derive_p2p_room_psk_opt(&new_wire, None);
        assert!(psk_none.is_none());
        let psk_blank = derive_p2p_room_psk_opt(&new_wire, Some("   "));
        assert!(psk_blank.is_none());

        // Password-protected room: PSK is derived for the new wire room (not the old one)
        let old_wire = epilod_core::room_code::resolve_syncplay_room(initial_code, false).unwrap();
        let psk_new = derive_p2p_room_psk_opt(&new_wire, Some("secret123")).unwrap();
        let psk_old = derive_p2p_room_psk_opt(&old_wire, Some("secret123")).unwrap();
        assert_ne!(psk_new, psk_old);
        assert_eq!(
            psk_new,
            epilod_core::p2p::derive_p2p_room_psk(&new_wire, "secret123")
        );
    }

    #[test]
    fn terminal_error_exit_is_not_overwritten_by_disconnected() {
        assert!(!should_emit_disconnected_on_exit(true));
        assert!(should_emit_disconnected_on_exit(false));
    }

    #[test]
    fn cloud_outbox_preserves_latest_seek_position_across_play_and_pause() {
        let tx = TimelineTransform::default();

        // 1. Seek(50) -> Play(55) drains ONLY Play(55)
        let mut ob1 = CloudOutbox::default();
        ob1.push(SyncCommand::UserSeek(50.0));
        ob1.push(SyncCommand::UserPlay(55.0));
        let d1 = ob1.peek_playback_messages(tx, &[], None, None);
        ob1.commit_playback_messages();
        assert_eq!(d1.len(), 1);
        assert!(
            matches!(d1[0], CloudClientMsg::Play { position, .. } if (position - 55.0).abs() < 1e-6)
        );

        // 2. Play(10) -> Seek(50) drains ONLY Play(50)
        let mut ob2 = CloudOutbox::default();
        ob2.push(SyncCommand::UserPlay(10.0));
        ob2.push(SyncCommand::UserSeek(50.0));
        let d2 = ob2.peek_playback_messages(tx, &[], None, None);
        ob2.commit_playback_messages();
        assert_eq!(d2.len(), 1);
        assert!(
            matches!(d2[0], CloudClientMsg::Play { position, .. } if (position - 50.0).abs() < 1e-6)
        );

        // 3. Play(10) -> Seek(50) -> Pause(60) drains ONLY Pause(60)
        let mut ob3 = CloudOutbox::default();
        ob3.push(SyncCommand::UserPlay(10.0));
        ob3.push(SyncCommand::UserSeek(50.0));
        ob3.push(SyncCommand::UserPause(60.0));
        let d3 = ob3.peek_playback_messages(tx, &[], None, None);
        ob3.commit_playback_messages();
        assert_eq!(d3.len(), 1);
        assert!(
            matches!(d3[0], CloudClientMsg::Pause { position, .. } if (position - 60.0).abs() < 1e-6)
        );

        // 4. Pause(20) -> Seek(50) -> Play(55) drains ONLY Play(55)
        let mut ob4 = CloudOutbox::default();
        ob4.push(SyncCommand::UserPause(20.0));
        ob4.push(SyncCommand::UserSeek(50.0));
        ob4.push(SyncCommand::UserPlay(55.0));
        let d4 = ob4.peek_playback_messages(tx, &[], None, None);
        ob4.commit_playback_messages();
        assert_eq!(d4.len(), 1);
        assert!(
            matches!(d4[0], CloudClientMsg::Play { position, .. } if (position - 55.0).abs() < 1e-6)
        );

        // 5. Seek(50) -> Seek(70) drains ONLY Seek(70)
        let mut ob5 = CloudOutbox::default();
        ob5.push(SyncCommand::UserSeek(50.0));
        ob5.push(SyncCommand::UserSeek(70.0));
        let d5 = ob5.peek_playback_messages(tx, &[], None, None);
        ob5.commit_playback_messages();
        assert_eq!(d5.len(), 1);
        assert!(
            matches!(d5[0], CloudClientMsg::Seek { position, .. } if (position - 70.0).abs() < 1e-6)
        );
    }

    #[test]
    fn cloud_outbox_non_destructive_peek_preserves_intent_on_send_failure_and_respects_newer_actions(
    ) {
        let tx = TimelineTransform::default();
        let mut ob = CloudOutbox::default();
        ob.push(SyncCommand::UserPlay(42.0));

        // Simulate Welcome drain peeking, then send_ws_bounded failing before commit.
        let peek1 = ob.peek_playback_messages(tx, &[], None, None);
        assert_eq!(peek1.len(), 1);
        assert!(
            matches!(peek1[0], CloudClientMsg::Play { position, .. } if (position - 42.0).abs() < 1e-6)
        );

        // Without commit, intent is still preserved for the next Welcome retry.
        let peek2 = ob.peek_playback_messages(tx, &[], None, None);
        assert_eq!(peek2.len(), 1);
        assert!(
            matches!(peek2[0], CloudClientMsg::Play { position, .. } if (position - 42.0).abs() < 1e-6)
        );

        // A newer user action while disconnected supersedes without losing intent, and commit clears it.
        ob.push(SyncCommand::UserPause(44.0));
        let peek3 = ob.peek_playback_messages(tx, &[], None, None);
        assert_eq!(peek3.len(), 1);
        assert!(
            matches!(peek3[0], CloudClientMsg::Pause { position, .. } if (position - 44.0).abs() < 1e-6)
        );

        ob.commit_playback_messages();
        assert!(ob.peek_playback_messages(tx, &[], None, None).is_empty());
    }

    #[test]
    fn now_epoch_ms_is_monotonic() {
        let t1 = now_epoch_ms();
        std::thread::sleep(Duration::from_millis(2));
        let t2 = now_epoch_ms();
        assert!(t2 >= t1);
    }

    #[tokio::test]
    async fn net06_close_ws_bounded_times_out_on_stalled_sink() {
        struct StalledSink;
        impl futures_util::Sink<Message> for StalledSink {
            type Error = tokio_tungstenite::tungstenite::Error;
            fn poll_ready(
                self: std::pin::Pin<&mut Self>,
                _cx: &mut std::task::Context<'_>,
            ) -> std::task::Poll<Result<(), Self::Error>> {
                std::task::Poll::Pending
            }
            fn start_send(
                self: std::pin::Pin<&mut Self>,
                _item: Message,
            ) -> Result<(), Self::Error> {
                Ok(())
            }
            fn poll_flush(
                self: std::pin::Pin<&mut Self>,
                _cx: &mut std::task::Context<'_>,
            ) -> std::task::Poll<Result<(), Self::Error>> {
                std::task::Poll::Pending
            }
            fn poll_close(
                self: std::pin::Pin<&mut Self>,
                _cx: &mut std::task::Context<'_>,
            ) -> std::task::Poll<Result<(), Self::Error>> {
                std::task::Poll::Pending
            }
        }

        let mut sink = StalledSink;
        let start = tokio::time::Instant::now();
        close_ws_bounded_with_timeout(&mut sink, Duration::from_millis(25)).await;
        assert!(start.elapsed() >= Duration::from_millis(20));
    }

    #[test]
    fn net07_quota_retry_and_health_probe_backoff_are_bounded() {
        assert_eq!(next_quota_retry_delay_secs(0), Some(10));
        assert_eq!(next_quota_retry_delay_secs(1), Some(20));
        assert_eq!(next_quota_retry_delay_secs(2), Some(40));
        assert_eq!(next_quota_retry_delay_secs(3), Some(80));
        assert_eq!(next_quota_retry_delay_secs(4), None);
        assert_eq!(next_quota_retry_delay_secs(5), None);

        assert_eq!(next_health_probe_interval_secs(0), 6);
        assert_eq!(next_health_probe_interval_secs(1), 12);
        assert_eq!(next_health_probe_interval_secs(2), 24);
        assert_eq!(next_health_probe_interval_secs(3), 48);
    }

    #[tokio::test]
    async fn net08_drain_outbox_non_playback_preserves_undelivered_items_on_send_failure() {
        let mut outbox = CloudOutbox::default();
        outbox.push(SyncCommand::SetFile(Some(LocalFileMeta {
            name: "movie.mkv".into(),
            size_bytes: Some(1234),
            duration_secs: 120.0,
            hash_identity: true,
        })));
        outbox.push(SyncCommand::SetReady {
            is_ready: true,
            manual: false,
        });
        outbox.push(SyncCommand::SendRoomName {
            room_name: "Night".into(),
        });
        outbox.push(SyncCommand::SendRatingVote {
            key: "k1".into(),
            score: 9.0,
            avatar_id: "a1".into(),
            hearted: true,
        });
        outbox.push(SyncCommand::SendChat {
            id: "c1".into(),
            text: "hi".into(),
            avatar_id: "a1".into(),
            reply_to_id: None,
        });

        struct MockWsSink {
            fail_on_call: Option<usize>,
            calls: usize,
            sent: Vec<Message>,
        }
        impl futures_util::Sink<Message> for MockWsSink {
            type Error = tokio_tungstenite::tungstenite::Error;
            fn poll_ready(
                self: std::pin::Pin<&mut Self>,
                _cx: &mut std::task::Context<'_>,
            ) -> std::task::Poll<Result<(), Self::Error>> {
                std::task::Poll::Ready(Ok(()))
            }
            fn start_send(
                mut self: std::pin::Pin<&mut Self>,
                item: Message,
            ) -> Result<(), Self::Error> {
                self.calls += 1;
                if self.fail_on_call == Some(self.calls) {
                    return Err(tokio_tungstenite::tungstenite::Error::ConnectionClosed);
                }
                self.sent.push(item);
                Ok(())
            }
            fn poll_flush(
                self: std::pin::Pin<&mut Self>,
                _cx: &mut std::task::Context<'_>,
            ) -> std::task::Poll<Result<(), Self::Error>> {
                std::task::Poll::Ready(Ok(()))
            }
            fn poll_close(
                self: std::pin::Pin<&mut Self>,
                _cx: &mut std::task::Context<'_>,
            ) -> std::task::Poll<Result<(), Self::Error>> {
                std::task::Poll::Ready(Ok(()))
            }
        }

        let mut last_file_none = false;
        let mut last_ready = None;
        let mut p2p_cmds = Vec::new();

        // Fail on the 2nd WS frame (SetReady). File (1st) is consumed; Ready + 3 chats remain.
        let mut sink1 = MockWsSink {
            fail_on_call: Some(2),
            calls: 0,
            sent: Vec::new(),
        };
        let res = drain_outbox_non_playback_with_sink(
            &mut sink1,
            &mut outbox,
            &mut last_file_none,
            &mut last_ready,
            1000.0,
            |cmd| p2p_cmds.push(cmd),
        )
        .await;
        assert!(res.is_err());
        assert!(outbox.file.is_none());
        assert_eq!(outbox.ready, Some((true, false)));
        assert_eq!(outbox.chats.len(), 3);
        assert!(p2p_cmds.is_empty());

        // Retry: Ready + SendRoomName succeed, SendRatingVote (3rd frame in this pass) fails.
        let mut sink2 = MockWsSink {
            fail_on_call: Some(3),
            calls: 0,
            sent: Vec::new(),
        };
        let res2 = drain_outbox_non_playback_with_sink(
            &mut sink2,
            &mut outbox,
            &mut last_file_none,
            &mut last_ready,
            1001.0,
            |cmd| p2p_cmds.push(cmd),
        )
        .await;
        assert!(res2.is_err());
        assert!(outbox.ready.is_none());
        assert_eq!(outbox.chats.len(), 2);
        assert!(matches!(
            outbox.chats.front(),
            Some(SyncCommand::SendRatingVote { .. })
        ));

        // Final retry: remaining rating vote and P2P chat drain cleanly.
        let mut sink3 = MockWsSink {
            fail_on_call: None,
            calls: 0,
            sent: Vec::new(),
        };
        let res3 = drain_outbox_non_playback_with_sink(
            &mut sink3,
            &mut outbox,
            &mut last_file_none,
            &mut last_ready,
            1002.0,
            |cmd| p2p_cmds.push(cmd),
        )
        .await;
        assert!(res3.is_ok());
        assert!(outbox.is_empty());
        assert_eq!(p2p_cmds.len(), 1);
    }

    #[test]
    fn media_lifecycle_close_clears_outbox_playback_and_unmatched_set_file_clears_initial_sync() {
        let mut outbox = CloudOutbox::default();
        outbox.push(SyncCommand::UserPlay(420.0));
        outbox.push(SyncCommand::UserSeek(500.0));
        assert!(outbox.playback.is_some());
        assert_eq!(outbox.latest_seek, Some(500.0));

        // Closing media offline must discard stale playback/seek intents from the closed file
        outbox.push(SyncCommand::SetFile(None));
        assert!(outbox.playback.is_none());
        assert!(outbox.latest_seek.is_none());
        assert_eq!(outbox.ready, Some((false, false)));
        assert!(matches!(outbox.file, Some(None)));

        // Switching to a new file without a compatible peer must clear pending initial-sync snap
        assert!(should_clear_initial_sync_on_set_file(false));
        assert!(!should_clear_initial_sync_on_set_file(true));
    }

    #[test]
    fn signed_watcher_card_rejects_unsigned_spoofed_stale_and_key_mismatch() {
        use crate::presence::{TrustedFriendKey, TrustedFriendsStore};
        use epilod_core::ed25519::{ed25519_sign, encode_hex};
        use std::sync::{Arc, RwLock};

        let seed = [0x42u8; 32];
        let wid = format!("w_{}", "ab".repeat(12));
        let cap = "cd".repeat(16);
        let now_ms: i64 = 1_700_000_000_000;
        let room = "room-123";
        let sender = "Alice";

        let msg = format!("epilod-room-wc-v1:{room}:{sender}:{wid}:{now_ms}");
        let (pk, sig) = ed25519_sign(&seed, msg.as_bytes());
        let pk_hex = encode_hex(&pk);
        let sig_hex = encode_hex(&sig);

        // 1. Legacy unsigned card rejected
        let legacy = format!("{wid}:{cap}:moon");
        assert!(verify_signed_watcher_card(&legacy, room, sender, now_ms, None, None).is_none());

        // 2. Valid signed card accepted (unpinned stranger -> pubkey_verified = false)
        let valid = format!("{wid}:{cap}:moon:{now_ms}:{pk_hex}:{sig_hex}");
        let card = verify_signed_watcher_card(&valid, room, sender, now_ms, None, None).unwrap();
        assert_eq!(card.watcher_id, wid);
        assert_eq!(card.invite_cap, cap);
        assert_eq!(card.pubkey_hex, pk_hex);
        assert!(!card.pubkey_verified);

        // 3. Self watcher_id impersonation rejected
        assert!(verify_signed_watcher_card(&valid, room, sender, now_ms, None, Some(&wid)).is_none());

        // 4. Wrong room / wrong sender / stale timestamp rejected
        assert!(verify_signed_watcher_card(&valid, "other-room", sender, now_ms, None, None).is_none());
        assert!(verify_signed_watcher_card(&valid, room, "Mallory", now_ms, None, None).is_none());
        assert!(
            verify_signed_watcher_card(&valid, room, sender, now_ms + 360_000, None, None).is_none()
        );

        // 5. Pinned TrustedFriendsStore pubkey mismatch rejected, exact match -> pubkey_verified = true
        let mut store = TrustedFriendsStore::default();
        store.by_watcher_id.insert(
            wid.clone(),
            TrustedFriendKey {
                watcher_id: wid.clone(),
                username: "alice".to_string(),
                ed25519_prefix: None,
                ed25519_pubkey: Some([0x99u8; 32]),
            },
        );
        let tf_map = Arc::new(RwLock::new(store));
        assert!(verify_signed_watcher_card(&valid, room, sender, now_ms, Some(&tf_map), None).is_none());

        let mut store_ok = TrustedFriendsStore::default();
        store_ok.by_watcher_id.insert(
            wid.clone(),
            TrustedFriendKey {
                watcher_id: wid.clone(),
                username: "alice".to_string(),
                ed25519_prefix: None,
                ed25519_pubkey: Some(pk),
            },
        );
        let tf_ok = Arc::new(RwLock::new(store_ok));
        let verified_card =
            verify_signed_watcher_card(&valid, room, sender, now_ms, Some(&tf_ok), None).unwrap();
        assert!(verified_card.pubkey_verified);
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct VerifiedWatcherCard {
    watcher_id: String,
    invite_cap: String,
    avatar_id: String,
    pubkey_hex: String,
    pubkey_verified: bool,
}

fn verify_signed_watcher_card(
    rest: &str,
    wire_room: &str,
    sender: &str,
    now_ms: i64,
    trusted_friends: Option<&crate::presence::TrustedFriendsMap>,
    self_watcher_id: Option<&str>,
) -> Option<VerifiedWatcherCard> {
    const WATCHER_CARD_MAX_SKEW_MS: i64 = 5 * 60 * 1000;
    let mut parts = rest.splitn(6, ':');
    let wid = parts.next()?.trim().to_ascii_lowercase();
    let cap = parts.next()?.trim().to_ascii_lowercase();
    let raw_av = parts.next()?.trim();
    let ts_str = parts.next()?.trim();
    let pubkey_hex = parts.next()?.trim().to_ascii_lowercase();
    let sig_hex = parts.next()?.trim().to_ascii_lowercase();

    let valid_wid = wid.len() == 26
        && wid.starts_with("w_")
        && wid[2..].bytes().all(|b| b.is_ascii_hexdigit());
    let valid_cap = cap.len() == 32 && cap.bytes().all(|b| b.is_ascii_hexdigit());
    if !valid_wid || !valid_cap || pubkey_hex.len() != 64 || sig_hex.len() != 128 {
        return None;
    }
    if let Some(self_wid) = self_watcher_id {
        if wid.eq_ignore_ascii_case(self_wid) {
            return None;
        }
    }
    let ts_ms: i64 = ts_str.parse().ok()?;
    if (now_ms - ts_ms).abs() > WATCHER_CARD_MAX_SKEW_MS {
        return None;
    }
    let pk = epilod_core::ed25519::decode_hex_fixed::<32>(&pubkey_hex).ok()?;
    let sig = epilod_core::ed25519::decode_hex_fixed::<64>(&sig_hex).ok()?;
    let canonical = format!("epilod-room-wc-v1:{wire_room}:{sender}:{wid}:{ts_ms}");
    epilod_core::ed25519::ed25519_verify(&pk, canonical.as_bytes(), &sig).ok()?;

    let mut pubkey_verified = false;
    if let Some(tf_map) = trusted_friends {
        if let Ok(guard) = tf_map.read() {
            if let Some(pinned) = guard.by_watcher_id.get(&wid).and_then(|f| f.ed25519_pubkey) {
                if pinned != pk {
                    return None;
                }
                pubkey_verified = true;
            }
        }
    }

    Some(VerifiedWatcherCard {
        watcher_id: wid,
        invite_cap: cap,
        avatar_id: epilod_core::p2p::sanitize_avatar_id(raw_av),
        pubkey_hex,
        pubkey_verified,
    })
}
