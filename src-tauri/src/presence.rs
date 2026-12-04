#![cfg(windows)]

use epilod_core::cloud_sync::{build_cloud_http_base, decode_http_response_body};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

static NEXT_INVITE_REQ: AtomicU64 = AtomicU64::new(1);
const PRESENCE_WS_SEND_TIMEOUT: Duration = Duration::from_secs(8);

async fn send_ws_bounded<S>(ws_tx: &mut S, frame: Message) -> Result<(), ()>
where
    S: futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
{
    match tokio::time::timeout(PRESENCE_WS_SEND_TIMEOUT, ws_tx.send(frame)).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(()),
    }
}

fn emit_presence_status(app: &AppHandle, state: &str) {
    let _ = app.emit("presence://status", serde_json::json!({ "state": state }));
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresencePeekEntry {
    pub online: bool,
    pub in_room: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceInviteResult {
    pub delivered: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendPresenceInviteArgs {
    pub target_id: String,
    pub target_cap: String,
    pub from_watcher_id: String,
    pub from_username: String,
    pub from_avatar_id: String,
    pub room_name: String,
    pub room_nickname: String,
    pub literal_room: bool,
    pub server_host: String,
    pub media_title: String,
    pub room_password: String,
}

#[derive(Debug, Clone, Deserialize)]
struct CloudPresencePeekResponse {
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    peers: HashMap<String, CloudPresencePeekEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudPresencePeekEntry {
    #[serde(default)]
    online: bool,
    #[serde(default)]
    in_room: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PresenceConfig {
    endpoint: String,
    watcher_id: String,
    secret: String,
    cap: String,
    friend_tag: String,
    username: String,
    avatar_id: String,
    in_room: bool,
    invisible: bool,
    media_label: String,
}

enum PresenceCmd {
    Configure(PresenceConfig),
    SetState {
        in_room: bool,
        invisible: Option<bool>,
        media_label: Option<String>,
        username: Option<String>,
        avatar_id: Option<String>,
    },
    SendInvite {
        payload_json: String,
        req_id: String,
        reply: oneshot::Sender<PresenceInviteResult>,
    },
    Rpc {
        payload_json: String,
        req_id: String,
        reply: oneshot::Sender<Result<serde_json::Value, String>>,
    },
    Ephemeral {
        payload_json: String,
    },
}

#[derive(Default)]
pub struct PresenceHandle {
    tx: Mutex<Option<mpsc::UnboundedSender<PresenceCmd>>>,
    muted: Arc<AtomicBool>,
    dm_muted: Arc<AtomicBool>,
}

impl PresenceHandle {
    pub fn new() -> Self {
        Self {
            tx: Mutex::new(None),
            muted: Arc::new(AtomicBool::new(false)),
            dm_muted: Arc::new(AtomicBool::new(false)),
        }
    }

    fn ensure_sender(&self, app: &AppHandle) -> Option<mpsc::UnboundedSender<PresenceCmd>> {
        let mut guard = self.tx.lock().ok()?;
        if let Some(ref existing) = *guard {
            if !existing.is_closed() {
                return Some(existing.clone());
            }
        }
        let (tx, rx) = mpsc::unbounded_channel();
        let app_clone = app.clone();
        let muted_clone = Arc::clone(&self.muted);
        let dm_muted_clone = Arc::clone(&self.dm_muted);
        tauri::async_runtime::spawn(async move {
            run_presence_loop(app_clone, rx, muted_clone, dm_muted_clone).await;
        });
        *guard = Some(tx.clone());
        Some(tx)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn configure(
        &self,
        app: &AppHandle,
        endpoint: String,
        watcher_id: String,
        secret: String,
        cap: String,
        friend_tag: String,
        username: String,
        avatar_id: String,
        in_room: bool,
        invisible: bool,
        media_label: String,
        muted: bool,
        dm_muted: bool,
    ) {
        self.muted.store(muted, Ordering::Release);
        self.dm_muted.store(dm_muted, Ordering::Release);
        if let Some(tx) = self.ensure_sender(app) {
            let _ = tx.send(PresenceCmd::Configure(PresenceConfig {
                endpoint,
                watcher_id,
                secret,
                cap,
                friend_tag,
                username,
                avatar_id,
                in_room,
                invisible,
                media_label,
            }));
        }
    }

    pub fn set_state(
        &self,
        in_room: bool,
        invisible: Option<bool>,
        media_label: Option<String>,
        username: Option<String>,
        avatar_id: Option<String>,
        muted: bool,
        dm_muted: bool,
    ) {
        self.muted.store(muted, Ordering::Release);
        self.dm_muted.store(dm_muted, Ordering::Release);
        if let Ok(guard) = self.tx.lock() {
            if let Some(ref tx) = *guard {
                let _ = tx.send(PresenceCmd::SetState {
                    in_room,
                    invisible,
                    media_label,
                    username,
                    avatar_id,
                });
            }
        }
    }

    pub async fn send_invite(
        &self,
        args: SendPresenceInviteArgs,
    ) -> Result<PresenceInviteResult, String> {
        let tx = {
            let guard = self
                .tx
                .lock()
                .map_err(|_| "Presence handle poisoned".to_string())?;
            guard
                .as_ref()
                .cloned()
                .ok_or_else(|| "Presence channel is offline".to_string())?
        };

        let req_id = format!("inv-{}", NEXT_INVITE_REQ.fetch_add(1, Ordering::Relaxed));
        let payload = serde_json::json!({
            "type": "sendInvite",
            "reqId": req_id,
            "targetId": args.target_id,
            "targetCap": args.target_cap,
            "fromWatcherId": args.from_watcher_id,
            "fromUsername": args.from_username,
            "fromAvatarId": args.from_avatar_id,
            "roomName": args.room_name,
            "roomNickname": args.room_nickname,
            "literalRoom": args.literal_room,
            "serverHost": args.server_host,
            "mediaTitle": args.media_title,
            "roomPassword": args.room_password,
        });

        let (reply_tx, reply_rx) = oneshot::channel();
        tx.send(PresenceCmd::SendInvite {
            payload_json: payload.to_string(),
            req_id,
            reply: reply_tx,
        })
        .map_err(|_| "Presence loop unavailable".to_string())?;

        tokio::time::timeout(Duration::from_secs(6), reply_rx)
            .await
            .map_err(|_| "Invite request timed out".to_string())?
            .map_err(|_| "Invite request cancelled".to_string())
    }

    pub async fn rpc(&self, mut payload: serde_json::Value) -> Result<serde_json::Value, String> {
        let obj = payload
            .as_object_mut()
            .ok_or_else(|| "Presence RPC payload must be a JSON object".to_string())?;
        let tx = {
            let guard = self
                .tx
                .lock()
                .map_err(|_| "Presence handle poisoned".to_string())?;
            guard
                .as_ref()
                .cloned()
                .ok_or_else(|| "Presence channel is offline".to_string())?
        };

        let req_id = format!("rpc-{}", NEXT_INVITE_REQ.fetch_add(1, Ordering::Relaxed));
        obj.insert("reqId".to_string(), serde_json::Value::String(req_id.clone()));
        let payload_json = serde_json::to_string(&payload)
            .map_err(|_| "Invalid RPC payload".to_string())?;
        if payload_json.len() > 6144 {
            return Err("Presence RPC payload too large".to_string());
        }

        let (reply_tx, reply_rx) = oneshot::channel();
        tx.send(PresenceCmd::Rpc {
            payload_json,
            req_id,
            reply: reply_tx,
        })
        .map_err(|_| "Presence loop unavailable".to_string())?;

        tokio::time::timeout(Duration::from_secs(6), reply_rx)
            .await
            .map_err(|_| "Presence request timed out".to_string())?
            .map_err(|_| "Presence request cancelled".to_string())?
    }

    pub fn send_ephemeral(&self, payload: serde_json::Value) -> Result<(), String> {
        if !payload.is_object() {
            return Err("Presence payload must be a JSON object".to_string());
        }
        let payload_json = serde_json::to_string(&payload)
            .map_err(|_| "Invalid presence payload".to_string())?;
        if payload_json.len() > 4096 {
            return Err("Presence payload too large".to_string());
        }
        if let Ok(guard) = self.tx.lock() {
            if let Some(ref tx) = *guard {
                let _ = tx.send(PresenceCmd::Ephemeral { payload_json });
            }
        }
        Ok(())
    }
}

fn build_presence_ws_url(endpoint: &str, watcher_id: &str) -> Option<String> {
    let trimmed = endpoint.trim().trim_end_matches('/');
    let low = trimmed.to_ascii_lowercase();
    let ws_base = if low.starts_with("wss://") || low.starts_with("ws://") {
        trimmed.to_string()
    } else if low.starts_with("https://") {
        format!("wss://{}", &trimmed[8..])
    } else if low.starts_with("http://") {
        format!("ws://{}", &trimmed[7..])
    } else {
        return None;
    };
    Some(format!("{ws_base}/presence?v=1&id={watcher_id}"))
}

fn is_valid_watcher_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 26
        && bytes[0] == b'w'
        && bytes[1] == b'_'
        && bytes[2..].iter().all(|b| b.is_ascii_hexdigit())
}

fn is_valid_hex(s: &str, expected_len: usize) -> bool {
    s.len() == expected_len && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn window_needs_toast(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .map(|win| win.is_minimized().unwrap_or(false) || !win.is_focused().unwrap_or(true))
        .unwrap_or(true)
}

pub async fn peek_presence_peers(
    endpoint: &str,
    peers: Vec<(String, String)>,
) -> HashMap<String, PresencePeekEntry> {
    let clean: Vec<(String, String)> = peers
        .into_iter()
        .take(16)
        .filter_map(|(id, cap)| {
            let id_low = id.trim().to_ascii_lowercase();
            let cap_low = cap.trim().to_ascii_lowercase();
            if is_valid_watcher_id(&id_low) && is_valid_hex(&cap_low, 32) {
                Some((id_low, cap_low))
            } else {
                None
            }
        })
        .collect();
    if clean.is_empty() {
        return HashMap::new();
    }

    let Some((is_tls, host, port)) =
        crate::cloud_sync::parse_endpoint_host_port(&build_cloud_http_base(endpoint))
    else {
        return HashMap::new();
    };

    let joined = clean
        .iter()
        .map(|(id, cap)| format!("{id}:{cap}"))
        .collect::<Vec<_>>()
        .join(",");
    let path = format!("/presence-peek?peers={joined}");
    let http_req = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: EpilodParty/1\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );

    const MAX_RESP_BYTES: usize = 32 * 1024;
    let body_res = tokio::time::timeout(Duration::from_secs(5), async {
        let tcp = TcpStream::connect((host.as_str(), port)).await.ok()?;
        let _ = tcp.set_nodelay(true);
        let mut buf = Vec::with_capacity(2048);
        if is_tls {
            let connector = crate::cloud_sync::shared_tls_connector()?;
            let mut tls = connector.connect(&host, tcp).await.ok()?;
            tls.write_all(http_req.as_bytes()).await.ok()?;
            tls.flush().await.ok()?;
            tls.take((MAX_RESP_BYTES as u64) + 1)
                .read_to_end(&mut buf)
                .await
                .ok()?;
        } else {
            let mut tcp = tcp;
            tcp.write_all(http_req.as_bytes()).await.ok()?;
            tcp.flush().await.ok()?;
            tcp.take((MAX_RESP_BYTES as u64) + 1)
                .read_to_end(&mut buf)
                .await
                .ok()?;
        }
        if buf.len() > MAX_RESP_BYTES {
            return None;
        }
        let (status, decoded_body) = decode_http_response_body(&buf)?;
        if status != 200 {
            return None;
        }
        serde_json::from_slice::<CloudPresencePeekResponse>(&decoded_body).ok()
    })
    .await;

    let Ok(Some(parsed)) = body_res else {
        return HashMap::new();
    };
    if !parsed.ok {
        return HashMap::new();
    }

    parsed
        .peers
        .into_iter()
        .map(|(k, v)| {
            (
                k,
                PresencePeekEntry {
                    online: v.online,
                    in_room: v.in_room,
                },
            )
        })
        .collect()
}

fn handle_incoming_presence_message(
    app: &AppHandle,
    val: &serde_json::Value,
    muted: &Arc<AtomicBool>,
    dm_muted: &Arc<AtomicBool>,
) {
    let msg_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match msg_type {
        "ready" => {
            emit_presence_status(app, "connected");
            let _ = app.emit("presence://ready", val);
            if !dm_muted.load(Ordering::Acquire) && window_needs_toast(app) {
                if let Some(inbox) = val.get("inbox").and_then(|v| v.as_array()) {
                    if let Some(last) = inbox.last() {
                        let count = inbox.len();
                        let from_id = last
                            .get("fromWatcherId")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let from_user = last
                            .get("fromUsername")
                            .and_then(|v| v.as_str())
                            .unwrap_or("A friend");
                        if !from_id.is_empty() {
                            let body = if count > 1 {
                                format!("{count} unread messages from friends · Click to open")
                            } else {
                                last.get("text")
                                    .and_then(|v| v.as_str())
                                    .filter(|s| !s.trim().is_empty())
                                    .unwrap_or("Sent you a message")
                                    .to_string()
                            };
                            crate::win_toast::show_invite_toast(
                                app,
                                format!("dm:{from_id}"),
                                format!("{from_user} · Epilod DM"),
                                body,
                            );
                        }
                    }
                }
            }
        }
        "friendPresence" | "friendAccepted" | "friendRemoved" | "dmTyping" | "dmRead"
        | "dmReaction" | "dmEdit" | "dmDelete" | "handleUpdated" => {
            let _ = app.emit("presence://event", val);
        }
        "dmKnock" => {
            let _ = app.emit("presence://event", val);
            if !dm_muted.load(Ordering::Acquire) && window_needs_toast(app) {
                let from_id = val
                    .get("fromWatcherId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let from_user = val
                    .get("fromUsername")
                    .and_then(|v| v.as_str())
                    .unwrap_or("A friend");
                if !from_id.is_empty() {
                    crate::win_toast::show_invite_toast(
                        app,
                        format!("dm:{from_id}"),
                        format!("{from_user} · Watch Party"),
                        "Wants to join your room · Click to open".to_string(),
                    );
                }
            }
        }
        "friendRequest" => {
            let _ = app.emit("presence://event", val);
            if !dm_muted.load(Ordering::Acquire) && window_needs_toast(app) {
                let from_id = val
                    .get("fromWatcherId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let from_user = val
                    .get("fromUsername")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Someone");
                if !from_id.is_empty() {
                    crate::win_toast::show_invite_toast(
                        app,
                        format!("freq:{from_id}"),
                        "New Friend Request".to_string(),
                        format!("{from_user} wants to connect · Click to review"),
                    );
                }
            }
        }
        "directMessage" => {
            let _ = app.emit("presence://event", val);
            if !dm_muted.load(Ordering::Acquire) && window_needs_toast(app) {
                let from_id = val
                    .get("fromWatcherId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let from_user = val
                    .get("fromUsername")
                    .and_then(|v| v.as_str())
                    .unwrap_or("A friend");
                let kind = val.get("kind").and_then(|v| v.as_str()).unwrap_or("text");
                let text = val.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if !from_id.is_empty() {
                    let preview = if kind == "partyInvite" {
                        "Invited you to Watch Party · Click to open".to_string()
                    } else if text.trim().is_empty() {
                        "New message · Click to reply".to_string()
                    } else {
                        let clipped: String = text.chars().take(110).collect();
                        clipped
                    };
                    crate::win_toast::show_invite_toast(
                        app,
                        format!("dm:{from_id}"),
                        from_user.to_string(),
                        preview,
                    );
                }
            }
        }
        "invite" if !muted.load(Ordering::Acquire) => {
            let _ = app.emit("presence://invite", val);
            if window_needs_toast(app) {
                let invite_id = val
                    .get("inviteId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let from_user = val
                    .get("fromUsername")
                    .and_then(|v| v.as_str())
                    .unwrap_or("A friend");
                let room_nick = val
                    .get("roomNickname")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .unwrap_or("");
                let media_title = val
                    .get("mediaTitle")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .unwrap_or("");
                let room_name = val.get("roomName").and_then(|v| v.as_str()).unwrap_or("");
                let detail = if !media_title.is_empty() {
                    format!("Watching {media_title} · Click to join")
                } else if !room_nick.is_empty() {
                    format!("Room: {room_nick} · Click to join")
                } else {
                    format!("Room {room_name} · Click to join")
                };
                if !invite_id.is_empty() {
                    crate::win_toast::show_invite_toast(
                        app,
                        invite_id,
                        format!("{from_user} invited you to Watch Party"),
                        detail,
                    );
                }
            }
        }
        _ => {}
    }
}

async fn run_presence_loop(
    app: AppHandle,
    mut rx: mpsc::UnboundedReceiver<PresenceCmd>,
    muted: Arc<AtomicBool>,
    dm_muted: Arc<AtomicBool>,
) {
    let mut current_cfg: Option<PresenceConfig> = None;
    let mut backoff_secs: u64 = 2;

    loop {
        if current_cfg.is_none() {
            match rx.recv().await {
                None => break,
                Some(PresenceCmd::Configure(cfg)) => {
                    current_cfg = Some(cfg);
                    backoff_secs = 2;
                }
                Some(PresenceCmd::SetState { .. }) | Some(PresenceCmd::Ephemeral { .. }) => {
                    continue;
                }
                Some(PresenceCmd::SendInvite { reply, .. }) => {
                    let _ = reply.send(PresenceInviteResult {
                        delivered: false,
                        reason: Some("offline".to_string()),
                    });
                    continue;
                }
                Some(PresenceCmd::Rpc { reply, .. }) => {
                    let _ = reply.send(Err("Presence channel is offline".to_string()));
                    continue;
                }
            }
        }

        let cfg = current_cfg.clone().unwrap();
        let Some(ws_url) = build_presence_ws_url(&cfg.endpoint, &cfg.watcher_id) else {
            current_cfg = None;
            continue;
        };
        if !is_valid_watcher_id(&cfg.watcher_id)
            || !is_valid_hex(&cfg.secret, 64)
            || !is_valid_hex(&cfg.cap, 32)
            || (!cfg.friend_tag.is_empty() && !is_valid_hex(&cfg.friend_tag, 6))
        {
            current_cfg = None;
            continue;
        }

        let ws_config = WebSocketConfig {
            max_message_size: Some(256 * 1024),
            max_frame_size: Some(256 * 1024),
            ..Default::default()
        };

        let mut reconnect_now = false;
        emit_presence_status(&app, "connecting");
        if let Ok(stream) = crate::cloud_sync::connect_ws_nodelay(&ws_url, ws_config).await {
            backoff_secs = 2;
            let (mut ws_tx, mut ws_rx) = stream.split();
            let hello = serde_json::json!({
                "type": "hello",
                "secret": cfg.secret,
                "cap": cfg.cap,
                "friendTag": cfg.friend_tag,
                "watcherId": cfg.watcher_id,
                "username": cfg.username,
                "avatarId": cfg.avatar_id,
                "inRoom": cfg.in_room,
                "invisible": cfg.invisible,
                "mediaLabel": cfg.media_label,
            });
            if send_ws_bounded(&mut ws_tx, Message::Text(hello.to_string()))
                .await
                .is_ok()
            {
                let mut ping_tick = tokio::time::interval(Duration::from_secs(25));
                ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                ping_tick.tick().await;

                let mut pending_replies: HashMap<String, oneshot::Sender<PresenceInviteResult>> =
                    HashMap::new();
                let mut pending_rpc: HashMap<
                    String,
                    oneshot::Sender<Result<serde_json::Value, String>>,
                > = HashMap::new();
                let mut awaiting_pong = false;
                let mut conn_cfg = cfg;

                loop {
                    tokio::select! {
                        _ = ping_tick.tick() => {
                            if awaiting_pong {
                                break;
                            }
                            awaiting_pong = true;
                            if send_ws_bounded(&mut ws_tx, Message::Text("ping".to_string())).await.is_err() {
                                break;
                            }
                        }
                        cmd = rx.recv() => {
                            match cmd {
                                None => return,
                                Some(PresenceCmd::Configure(next)) => {
                                    let needs_reconnect = next.endpoint != conn_cfg.endpoint
                                        || next.watcher_id != conn_cfg.watcher_id
                                        || next.secret != conn_cfg.secret
                                        || next.cap != conn_cfg.cap
                                        || next.friend_tag != conn_cfg.friend_tag;
                                    let state_changed = next.in_room != conn_cfg.in_room
                                        || next.invisible != conn_cfg.invisible
                                        || next.media_label != conn_cfg.media_label
                                        || next.username != conn_cfg.username
                                        || next.avatar_id != conn_cfg.avatar_id;
                                    conn_cfg = next.clone();
                                    current_cfg = Some(next);
                                    if needs_reconnect {
                                        reconnect_now = true;
                                        break;
                                    }
                                    if state_changed {
                                        let msg = serde_json::json!({
                                            "type": "state",
                                            "inRoom": conn_cfg.in_room,
                                            "invisible": conn_cfg.invisible,
                                            "mediaLabel": conn_cfg.media_label,
                                            "username": conn_cfg.username,
                                            "avatarId": conn_cfg.avatar_id,
                                        });
                                        if send_ws_bounded(&mut ws_tx, Message::Text(msg.to_string())).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                Some(PresenceCmd::SetState { in_room, invisible, media_label, username, avatar_id }) => {
                                    let next_invisible = invisible.unwrap_or(conn_cfg.invisible);
                                    let next_media = media_label.unwrap_or_else(|| conn_cfg.media_label.clone());
                                    let next_user = username.unwrap_or_else(|| conn_cfg.username.clone());
                                    let next_av = avatar_id.unwrap_or_else(|| conn_cfg.avatar_id.clone());
                                    if conn_cfg.in_room != in_room
                                        || conn_cfg.invisible != next_invisible
                                        || conn_cfg.media_label != next_media
                                        || conn_cfg.username != next_user
                                        || conn_cfg.avatar_id != next_av
                                    {
                                        conn_cfg.in_room = in_room;
                                        conn_cfg.invisible = next_invisible;
                                        conn_cfg.media_label = next_media;
                                        conn_cfg.username = next_user;
                                        conn_cfg.avatar_id = next_av;
                                        current_cfg = Some(conn_cfg.clone());
                                        let msg = serde_json::json!({
                                            "type": "state",
                                            "inRoom": conn_cfg.in_room,
                                            "invisible": conn_cfg.invisible,
                                            "mediaLabel": conn_cfg.media_label,
                                            "username": conn_cfg.username,
                                            "avatarId": conn_cfg.avatar_id,
                                        });
                                        if send_ws_bounded(&mut ws_tx, Message::Text(msg.to_string())).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                Some(PresenceCmd::SendInvite { payload_json, req_id, reply }) => {
                                    pending_replies.retain(|_, tx| !tx.is_closed());
                                    pending_replies.insert(req_id.clone(), reply);
                                    if send_ws_bounded(&mut ws_tx, Message::Text(payload_json)).await.is_err() {
                                        if let Some(tx_reply) = pending_replies.remove(&req_id) {
                                            let _ = tx_reply.send(PresenceInviteResult {
                                                delivered: false,
                                                reason: Some("offline".to_string()),
                                            });
                                        }
                                        break;
                                    }
                                }
                                Some(PresenceCmd::Rpc { payload_json, req_id, reply }) => {
                                    pending_rpc.retain(|_, tx| !tx.is_closed());
                                    pending_rpc.insert(req_id.clone(), reply);
                                    if send_ws_bounded(&mut ws_tx, Message::Text(payload_json)).await.is_err() {
                                        if let Some(tx_reply) = pending_rpc.remove(&req_id) {
                                            let _ = tx_reply.send(Err("Presence channel disconnected".to_string()));
                                        }
                                        break;
                                    }
                                }
                                Some(PresenceCmd::Ephemeral { payload_json }) => {
                                    if send_ws_bounded(&mut ws_tx, Message::Text(payload_json)).await.is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                        incoming = ws_rx.next() => {
                            match incoming {
                                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                                Some(Ok(Message::Text(txt))) => {
                                    awaiting_pong = false;
                                    if txt == "pong" {
                                        continue;
                                    }
                                    let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) else {
                                        continue;
                                    };
                                    if let Some(req_id) = val.get("reqId").and_then(|v| v.as_str()) {
                                        if let Some(tx_rpc) = pending_rpc.remove(req_id) {
                                            let _ = tx_rpc.send(Ok(val.clone()));
                                            continue;
                                        }
                                        if val.get("type").and_then(|v| v.as_str()) == Some("inviteResult") {
                                            if let Some(tx_reply) = pending_replies.remove(req_id) {
                                                let delivered = val.get("delivered").and_then(|v| v.as_bool()).unwrap_or(false);
                                                let reason = val.get("reason").and_then(|v| v.as_str()).map(|s| s.to_string());
                                                let _ = tx_reply.send(PresenceInviteResult { delivered, reason });
                                            }
                                            continue;
                                        }
                                    }
                                    handle_incoming_presence_message(&app, &val, &muted, &dm_muted);
                                }
                                _ => {}
                            }
                        }
                    }
                }

                for (_, tx_reply) in pending_replies.drain() {
                    let _ = tx_reply.send(PresenceInviteResult {
                        delivered: false,
                        reason: Some("disconnected".to_string()),
                    });
                }
                for (_, tx_rpc) in pending_rpc.drain() {
                    let _ = tx_rpc.send(Err("Presence channel disconnected".to_string()));
                }
            }
        }

        if reconnect_now {
            backoff_secs = 2;
            continue;
        }

        emit_presence_status(&app, "offline");
        let wait = Duration::from_secs(backoff_secs);
        backoff_secs = (backoff_secs * 2).min(30);
        let sleep = tokio::time::sleep(wait);
        tokio::pin!(sleep);
        loop {
            tokio::select! {
                _ = &mut sleep => break,
                cmd = rx.recv() => {
                    match cmd {
                        None => return,
                        Some(PresenceCmd::Configure(next)) => {
                            current_cfg = Some(next);
                            backoff_secs = 2;
                            break;
                        }
                        Some(PresenceCmd::SetState { in_room, media_label, username, avatar_id, invisible }) => {
                            if let Some(ref mut cfg_mut) = current_cfg {
                                cfg_mut.in_room = in_room;
                                if let Some(m) = media_label { cfg_mut.media_label = m; }
                                if let Some(u) = username { cfg_mut.username = u; }
                                if let Some(a) = avatar_id { cfg_mut.avatar_id = a; }
                                if let Some(inv) = invisible { cfg_mut.invisible = inv; }
                            }
                        }
                        Some(PresenceCmd::Ephemeral { .. }) => {}
                        Some(PresenceCmd::SendInvite { reply, .. }) => {
                            let _ = reply.send(PresenceInviteResult {
                                delivered: false,
                                reason: Some("offline".to_string()),
                            });
                        }
                        Some(PresenceCmd::Rpc { reply, .. }) => {
                            let _ = reply.send(Err("Presence channel is offline".to_string()));
                        }
                    }
                }
            }
        }
    }
}
