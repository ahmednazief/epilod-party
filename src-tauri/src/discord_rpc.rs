//! Lightweight native Discord Rich Presence client over Windows Named Pipes
//! (`\\.\pipe\discord-ipc-0..9`). Fails silently when Discord is not running.

use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

/// Configurable via `EPILOD_DISCORD_APP_ID` at compile time. When unset, RPC
/// stays idle without spamming errors.
pub const DEFAULT_DISCORD_APP_ID: &str = match option_env!("EPILOD_DISCORD_APP_ID") {
    Some(id) => id,
    None => "",
};

const OPCODE_HANDSHAKE: u32 = 0;
const OPCODE_FRAME: u32 = 1;
const OPCODE_CLOSE: u32 = 2;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordPresencePayload {
    pub details: Option<String>,
    pub state: Option<String>,
    pub start_timestamp: Option<i64>,
    pub end_timestamp: Option<i64>,
    pub party_id: Option<String>,
    pub party_size: Option<u32>,
    pub party_max: Option<u32>,
    pub join_secret: Option<String>,
    pub large_image: Option<String>,
    pub large_text: Option<String>,
    pub small_image: Option<String>,
    pub small_text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordRpcStatus {
    pub connected: bool,
    pub configured: bool,
}

struct RpcInner {
    #[cfg(windows)]
    pipe: Option<std::fs::File>,
    #[cfg(not(windows))]
    pipe: Option<()>,
    app_id: String,
    nonce_seq: u64,
}

impl Default for RpcInner {
    fn default() -> Self {
        Self {
            pipe: None,
            app_id: DEFAULT_DISCORD_APP_ID.trim().to_string(),
            nonce_seq: 1,
        }
    }
}

#[derive(Clone, Default)]
pub struct DiscordRpcManager {
    inner: Arc<Mutex<RpcInner>>,
}

#[cfg(windows)]
fn write_ipc_packet(
    pipe: &mut std::fs::File,
    opcode: u32,
    payload: &serde_json::Value,
) -> Result<(), String> {
    let body = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    let len = u32::try_from(body.len()).map_err(|_| "Discord IPC payload too large".to_string())?;
    let mut frame = Vec::with_capacity(8 + body.len());
    frame.extend_from_slice(&opcode.to_le_bytes());
    frame.extend_from_slice(&len.to_le_bytes());
    frame.extend_from_slice(&body);
    pipe.write_all(&frame).map_err(|e| e.to_string())?;
    pipe.flush().map_err(|e| e.to_string())
}

#[cfg(windows)]
fn read_ipc_packet_best_effort(pipe: &mut std::fs::File) -> Result<serde_json::Value, String> {
    let mut header = [0u8; 8];
    pipe.read_exact(&mut header).map_err(|e| e.to_string())?;
    let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if len == 0 || len > 65_536 {
        return Err("Invalid Discord IPC response length".to_string());
    }
    let mut buf = vec![0u8; len];
    pipe.read_exact(&mut buf).map_err(|e| e.to_string())?;
    serde_json::from_slice(&buf).map_err(|e| e.to_string())
}

fn current_pid() -> u32 {
    std::process::id()
}

fn build_activity_json(payload: Option<&DiscordPresencePayload>) -> Option<serde_json::Value> {
    let p = payload?;
    let mut activity = serde_json::Map::new();
    if let Some(d) = p
        .details
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        activity.insert(
            "details".into(),
            serde_json::Value::String(d.chars().take(128).collect()),
        );
    }
    if let Some(s) = p.state.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        activity.insert(
            "state".into(),
            serde_json::Value::String(s.chars().take(128).collect()),
        );
    }
    if p.start_timestamp.is_some() || p.end_timestamp.is_some() {
        let mut ts = serde_json::Map::new();
        if let Some(start) = p.start_timestamp {
            ts.insert("start".into(), serde_json::Value::Number(start.into()));
        }
        if let Some(end) = p.end_timestamp {
            ts.insert("end".into(), serde_json::Value::Number(end.into()));
        }
        activity.insert("timestamps".into(), serde_json::Value::Object(ts));
    }
    if let (Some(pid), Some(size), Some(max)) = (p.party_id.as_deref(), p.party_size, p.party_max) {
        if !pid.trim().is_empty() && size > 0 && max >= size {
            activity.insert(
                "party".into(),
                serde_json::json!({
                    "id": pid.trim(),
                    "size": [size, max],
                }),
            );
        }
    }
    if let Some(secret) = p
        .join_secret
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        activity.insert(
            "secrets".into(),
            serde_json::json!({ "join": secret.chars().take(128).collect::<String>() }),
        );
    }
    let mut assets = serde_json::Map::new();
    if let Some(img) = p.large_image.as_deref().filter(|s| !s.trim().is_empty()) {
        assets.insert(
            "large_image".into(),
            serde_json::Value::String(img.trim().to_string()),
        );
    }
    if let Some(txt) = p.large_text.as_deref().filter(|s| !s.trim().is_empty()) {
        assets.insert(
            "large_text".into(),
            serde_json::Value::String(txt.trim().chars().take(128).collect()),
        );
    }
    if let Some(img) = p.small_image.as_deref().filter(|s| !s.trim().is_empty()) {
        assets.insert(
            "small_image".into(),
            serde_json::Value::String(img.trim().to_string()),
        );
    }
    if let Some(txt) = p.small_text.as_deref().filter(|s| !s.trim().is_empty()) {
        assets.insert(
            "small_text".into(),
            serde_json::Value::String(txt.trim().chars().take(128).collect()),
        );
    }
    if !assets.is_empty() {
        activity.insert("assets".into(), serde_json::Value::Object(assets));
    }
    Some(serde_json::Value::Object(activity))
}

impl DiscordRpcManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_app_id(&self, app_id: String) {
        if let Ok(mut guard) = self.inner.lock() {
            let trimmed = app_id.trim().to_string();
            if guard.app_id != trimmed {
                guard.pipe = None;
                guard.app_id = trimmed;
            }
        }
    }

    pub fn status(&self) -> DiscordRpcStatus {
        match self.inner.lock() {
            Ok(guard) => DiscordRpcStatus {
                connected: guard.pipe.is_some(),
                configured: !guard.app_id.is_empty(),
            },
            Err(_) => DiscordRpcStatus {
                connected: false,
                configured: false,
            },
        }
    }

    #[cfg(windows)]
    fn ensure_connected_locked(inner: &mut RpcInner) -> bool {
        if inner.pipe.is_some() {
            return true;
        }
        if inner.app_id.is_empty() {
            return false;
        }
        use std::fs::OpenOptions;
        for idx in 0..10 {
            let path = format!(r"\\.\pipe\discord-ipc-{idx}");
            if let Ok(mut pipe) = OpenOptions::new().read(true).write(true).open(&path) {
                let handshake = serde_json::json!({
                    "v": 1,
                    "client_id": inner.app_id,
                });
                if write_ipc_packet(&mut pipe, OPCODE_HANDSHAKE, &handshake).is_ok() {
                    let _ = read_ipc_packet_best_effort(&mut pipe);
                    inner.pipe = Some(pipe);
                    return true;
                }
            }
        }
        false
    }

    pub fn update(&self, payload: Option<DiscordPresencePayload>) -> DiscordRpcStatus {
        #[cfg(windows)]
        {
            let Ok(mut guard) = self.inner.lock() else {
                return DiscordRpcStatus {
                    connected: false,
                    configured: false,
                };
            };
            if guard.app_id.is_empty() {
                return DiscordRpcStatus {
                    connected: false,
                    configured: false,
                };
            }
            if !Self::ensure_connected_locked(&mut guard) {
                return DiscordRpcStatus {
                    connected: false,
                    configured: true,
                };
            }
            let nonce = {
                let n = guard.nonce_seq;
                guard.nonce_seq = n.wrapping_add(1);
                let ts = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                format!("ep-{ts}-{n}")
            };
            let activity = build_activity_json(payload.as_ref());
            let frame = serde_json::json!({
                "cmd": "SET_ACTIVITY",
                "args": {
                    "pid": current_pid(),
                    "activity": activity,
                },
                "nonce": nonce,
            });
            let send_res = if let Some(ref mut pipe) = guard.pipe {
                write_ipc_packet(pipe, OPCODE_FRAME, &frame)
            } else {
                Err("No pipe".to_string())
            };
            if send_res.is_err() {
                guard.pipe = None;
            }
            DiscordRpcStatus {
                connected: guard.pipe.is_some(),
                configured: true,
            }
        }
        #[cfg(not(windows))]
        {
            let _ = payload;
            self.status()
        }
    }

    pub fn clear(&self) {
        let _ = self.update(None);
    }

    pub fn shutdown(&self) {
        #[cfg(windows)]
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(mut pipe) = guard.pipe.take() {
                let _ = write_ipc_packet(&mut pipe, OPCODE_CLOSE, &serde_json::json!({}));
            }
        }
    }
}
