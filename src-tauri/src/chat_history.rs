use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_ROOM_FILE_BYTES: u64 = 25 * 1024 * 1024;
const COMPACT_MIN_LINES: usize = 200;
const DEFAULT_PAGE_LIMIT: usize = 80;
const MAX_PAGE_LIMIT: usize = 500;

static CHAT_HISTORY_LOCK: Mutex<()> = Mutex::new(());

fn default_version() -> u8 {
    1
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn chats_dir_in(root: &Path) -> PathBuf {
    root.join("chats")
}

fn index_path_in(root: &Path) -> PathBuf {
    chats_dir_in(root).join("_index.json")
}

/// Deterministic 16-char lowercase hex FNV-1a 64-bit hash of a canonical room ID.
pub fn room_hash_for_id(room_id: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in room_id.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

pub fn is_valid_room_hash(hash: &str) -> bool {
    hash.len() == 16 && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChatImageMetaDto {
    pub width: u32,
    pub height: u32,
    pub byte_len: u64,
    pub spoiler: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedChatMessageDto {
    pub id: String,
    pub sender: String,
    pub avatar_id: String,
    pub text: String,
    #[serde(default)]
    pub reply_to_id: Option<String>,
    pub is_self: bool,
    pub timestamp_ms: i64,
    #[serde(default)]
    pub edited_at_ms: Option<i64>,
    #[serde(default)]
    pub reactions: HashMap<String, Vec<String>>,
    pub via: String,
    #[serde(default)]
    pub image_meta: Option<ChatImageMetaDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRoomMetaInput {
    pub room_id: String,
    pub room_name: String,
    pub server_host: String,
    pub literal_room: bool,
    #[serde(default)]
    pub nickname: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRoomIndexEntry {
    pub room_id: String,
    pub room_name: String,
    pub server_host: String,
    pub literal_room: bool,
    #[serde(default)]
    pub nickname: Option<String>,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRoomStorageDto {
    pub room_hash: String,
    pub room_id: String,
    pub room_name: String,
    pub server_host: String,
    pub literal_room: bool,
    pub nickname: Option<String>,
    pub updated_at_ms: i64,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryPageDto {
    pub messages: Vec<PersistedChatMessageDto>,
    pub has_more: bool,
    pub total_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "t")]
pub enum ChatHistoryEvent {
    #[serde(rename = "msg", rename_all = "camelCase")]
    Msg {
        #[serde(default = "default_version")]
        v: u8,
        id: String,
        sender: String,
        avatar_id: String,
        text: String,
        #[serde(default)]
        reply_to_id: Option<String>,
        is_self: bool,
        timestamp_ms: i64,
        #[serde(default)]
        edited_at_ms: Option<i64>,
        #[serde(default, skip_serializing_if = "HashMap::is_empty")]
        reactions: HashMap<String, Vec<String>>,
        via: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        image_meta: Option<ChatImageMetaDto>,
    },
    #[serde(rename = "edit", rename_all = "camelCase")]
    Edit {
        #[serde(default = "default_version")]
        v: u8,
        id: String,
        text: String,
        edited_at_ms: i64,
    },
    #[serde(rename = "del", rename_all = "camelCase")]
    Del {
        #[serde(default = "default_version")]
        v: u8,
        id: String,
    },
    #[serde(rename = "react", rename_all = "camelCase")]
    React {
        #[serde(default = "default_version")]
        v: u8,
        id: String,
        emoji: String,
        username: String,
        added: bool,
    },
}

fn load_index_map(root: &Path) -> HashMap<String, ChatRoomIndexEntry> {
    let path = index_path_in(root);
    let Ok(raw) = fs::read_to_string(&path) else {
        return HashMap::new();
    };
    serde_json::from_str::<HashMap<String, ChatRoomIndexEntry>>(&raw).unwrap_or_default()
}

fn save_index_map(root: &Path, map: &HashMap<String, ChatRoomIndexEntry>) -> Result<(), String> {
    let path = index_path_in(root);
    let json =
        serde_json::to_string(map).map_err(|e| format!("Failed serializing chat index: {e}"))?;
    crate::storage::write_atomic(&path, json.as_bytes())
}

struct ReplayOutcome {
    messages: Vec<PersistedChatMessageDto>,
    total_lines: usize,
    mutation_lines: usize,
}

fn replay_room_file(path: &Path) -> Result<ReplayOutcome, String> {
    if !path.is_file() {
        return Ok(ReplayOutcome {
            messages: Vec::new(),
            total_lines: 0,
            mutation_lines: 0,
        });
    }
    let file = fs::File::open(path)
        .map_err(|e| format!("Failed opening chat history {}: {e}", path.display()))?;
    let reader = BufReader::new(file);

    let mut slots: Vec<Option<PersistedChatMessageDto>> = Vec::new();
    let mut id_to_slot: HashMap<String, usize> = HashMap::new();
    let mut total_lines = 0usize;
    let mut mutation_lines = 0usize;

    for line_res in reader.lines() {
        let Ok(line) = line_res else {
            continue;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(event) = serde_json::from_str::<ChatHistoryEvent>(trimmed) else {
            // Silently skip corrupted/truncated JSON lines (crash resilience).
            continue;
        };
        total_lines += 1;

        match event {
            ChatHistoryEvent::Msg {
                id,
                sender,
                avatar_id,
                text,
                reply_to_id,
                is_self,
                timestamp_ms,
                edited_at_ms,
                reactions,
                via,
                image_meta,
                ..
            } => {
                if id.trim().is_empty() || id_to_slot.contains_key(&id) {
                    continue;
                }
                let idx = slots.len();
                id_to_slot.insert(id.clone(), idx);
                slots.push(Some(PersistedChatMessageDto {
                    id,
                    sender,
                    avatar_id,
                    text,
                    reply_to_id,
                    is_self,
                    timestamp_ms,
                    edited_at_ms,
                    reactions,
                    via,
                    image_meta,
                }));
            }
            ChatHistoryEvent::Edit {
                id,
                text,
                edited_at_ms,
                ..
            } => {
                mutation_lines += 1;
                if let Some(&idx) = id_to_slot.get(&id) {
                    if let Some(Some(msg)) = slots.get_mut(idx) {
                        msg.text = text;
                        if edited_at_ms > 0 {
                            msg.edited_at_ms = Some(edited_at_ms);
                        }
                    }
                }
            }
            ChatHistoryEvent::Del { id, .. } => {
                mutation_lines += 1;
                if let Some(idx) = id_to_slot.remove(&id) {
                    if let Some(slot) = slots.get_mut(idx) {
                        *slot = None;
                    }
                }
            }
            ChatHistoryEvent::React {
                id,
                emoji,
                username,
                added,
                ..
            } => {
                mutation_lines += 1;
                let clean_user = username.trim();
                if clean_user.is_empty() || emoji.is_empty() {
                    continue;
                }
                let user_lower = clean_user.to_ascii_lowercase();
                if let Some(&idx) = id_to_slot.get(&id) {
                    if let Some(Some(msg)) = slots.get_mut(idx) {
                        let list = msg.reactions.entry(emoji.clone()).or_default();
                        if added {
                            if !list
                                .iter()
                                .any(|u| u.trim().to_ascii_lowercase() == user_lower)
                            {
                                list.push(clean_user.to_string());
                            }
                        } else {
                            list.retain(|u| u.trim().to_ascii_lowercase() != user_lower);
                            if list.is_empty() {
                                msg.reactions.remove(&emoji);
                            }
                        }
                    }
                }
            }
        }
    }

    let mut messages: Vec<PersistedChatMessageDto> = slots.into_iter().flatten().collect();
    messages.sort_by_key(|m| m.timestamp_ms);

    Ok(ReplayOutcome {
        messages,
        total_lines,
        mutation_lines,
    })
}

fn compact_room_file(path: &Path, messages: &[PersistedChatMessageDto]) -> Result<(), String> {
    let mut out = String::with_capacity(messages.len() * 256);
    for msg in messages {
        let ev = ChatHistoryEvent::Msg {
            v: 1,
            id: msg.id.clone(),
            sender: msg.sender.clone(),
            avatar_id: msg.avatar_id.clone(),
            text: msg.text.clone(),
            reply_to_id: msg.reply_to_id.clone(),
            is_self: msg.is_self,
            timestamp_ms: msg.timestamp_ms,
            edited_at_ms: msg.edited_at_ms,
            reactions: msg.reactions.clone(),
            via: msg.via.clone(),
            image_meta: msg.image_meta.clone(),
        };
        let line = serde_json::to_string(&ev)
            .map_err(|e| format!("Failed serializing compacted chat message: {e}"))?;
        out.push_str(&line);
        out.push('\n');
    }
    crate::storage::write_atomic(path, out.as_bytes())
}

fn maybe_compact_room_file(path: &Path) -> Result<(), String> {
    let outcome = replay_room_file(path)?;
    if outcome.total_lines > COMPACT_MIN_LINES
        && outcome.mutation_lines.saturating_mul(10) > outcome.total_lines.saturating_mul(3)
    {
        compact_room_file(path, &outcome.messages)?;
    }
    Ok(())
}

pub fn append_event_in(
    root: &Path,
    room_meta: ChatRoomMetaInput,
    event: ChatHistoryEvent,
) -> Result<(), String> {
    let clean_room_id = room_meta.room_id.trim();
    if clean_room_id.is_empty() {
        return Err("Room ID cannot be empty".to_string());
    }
    let room_hash = room_hash_for_id(clean_room_id);
    if !is_valid_room_hash(&room_hash) {
        return Err("Invalid computed room hash".to_string());
    }

    let _guard = CHAT_HISTORY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let dir = chats_dir_in(root);
    let jsonl_path = dir.join(format!("{room_hash}.jsonl"));

    // Do not create an orphan file if a mutation arrives before any message is stored.
    let is_msg = matches!(event, ChatHistoryEvent::Msg { .. });
    if !is_msg && !jsonl_path.is_file() {
        return Ok(());
    }

    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating chats folder: {e}"))?;

    if jsonl_path.is_file() {
        let file_len = fs::metadata(&jsonl_path).map(|m| m.len()).unwrap_or(0);
        if file_len >= MAX_ROOM_FILE_BYTES {
            let outcome = replay_room_file(&jsonl_path)?;
            compact_room_file(&jsonl_path, &outcome.messages)?;
            let after_len = fs::metadata(&jsonl_path).map(|m| m.len()).unwrap_or(0);
            if after_len >= MAX_ROOM_FILE_BYTES && is_msg {
                return Err("Room chat history reached 25 MB limit".to_string());
            }
        }
    }

    let serialized =
        serde_json::to_string(&event).map_err(|e| format!("Failed serializing chat event: {e}"))?;
    if serialized.contains('\n') || serialized.contains('\r') {
        return Err("Serialized chat event must be single-line".to_string());
    }

    {
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&jsonl_path)
            .map_err(|e| format!("Failed opening chat file for append: {e}"))?;
        writeln!(file, "{serialized}").map_err(|e| format!("Failed writing chat event: {e}"))?;
    }

    let event_ts = match &event {
        ChatHistoryEvent::Msg { timestamp_ms, .. } => *timestamp_ms,
        ChatHistoryEvent::Edit { edited_at_ms, .. } => *edited_at_ms,
        _ => now_ms(),
    };

    let mut index = load_index_map(root);
    let prev_updated = index.get(&room_hash).map(|e| e.updated_at_ms).unwrap_or(0);
    let prev_nick = index.get(&room_hash).and_then(|e| e.nickname.clone());
    let next_nick = room_meta
        .nickname
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or(prev_nick);

    index.insert(
        room_hash,
        ChatRoomIndexEntry {
            room_id: clean_room_id.to_string(),
            room_name: room_meta.room_name.trim().to_string(),
            server_host: room_meta.server_host.trim().to_string(),
            literal_room: room_meta.literal_room,
            nickname: next_nick,
            updated_at_ms: prev_updated.max(event_ts),
        },
    );
    save_index_map(root, &index)?;

    if !is_msg {
        let _ = maybe_compact_room_file(&jsonl_path);
    }

    Ok(())
}

pub fn load_page_in(
    root: &Path,
    room_id: &str,
    before_ts_ms: Option<i64>,
    limit: usize,
) -> Result<ChatHistoryPageDto, String> {
    let clean_room_id = room_id.trim();
    if clean_room_id.is_empty() {
        return Ok(ChatHistoryPageDto {
            messages: Vec::new(),
            has_more: false,
            total_count: 0,
        });
    }
    let room_hash = room_hash_for_id(clean_room_id);
    if !is_valid_room_hash(&room_hash) {
        return Err("Invalid computed room hash".to_string());
    }

    let _guard = CHAT_HISTORY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let jsonl_path = chats_dir_in(root).join(format!("{room_hash}.jsonl"));
    if !jsonl_path.is_file() {
        return Ok(ChatHistoryPageDto {
            messages: Vec::new(),
            has_more: false,
            total_count: 0,
        });
    }

    let outcome = replay_room_file(&jsonl_path)?;
    if outcome.total_lines > COMPACT_MIN_LINES
        && outcome.mutation_lines.saturating_mul(10) > outcome.total_lines.saturating_mul(3)
    {
        let _ = compact_room_file(&jsonl_path, &outcome.messages);
    }

    let total_count = outcome.messages.len();
    let effective_limit = if limit == 0 {
        DEFAULT_PAGE_LIMIT
    } else {
        limit.min(MAX_PAGE_LIMIT)
    };

    let filtered: Vec<PersistedChatMessageDto> = match before_ts_ms {
        Some(before) => outcome
            .messages
            .into_iter()
            .filter(|m| m.timestamp_ms < before)
            .collect(),
        None => outcome.messages,
    };

    let has_more = filtered.len() > effective_limit;
    let start = filtered.len().saturating_sub(effective_limit);
    let page_messages = filtered[start..].to_vec();

    Ok(ChatHistoryPageDto {
        messages: page_messages,
        has_more,
        total_count,
    })
}

pub fn list_rooms_in(root: &Path) -> Result<Vec<ChatRoomStorageDto>, String> {
    let _guard = CHAT_HISTORY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let dir = chats_dir_in(root);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }

    let index = load_index_map(root);
    let entries = fs::read_dir(&dir).map_err(|e| format!("Failed reading chats directory: {e}"))?;

    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(stem) = file_name.strip_suffix(".jsonl") else {
            continue;
        };
        if !is_valid_room_hash(stem) {
            continue;
        }
        let meta = entry.metadata().ok();
        let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let fallback_updated_ms = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        if let Some(idx) = index.get(stem) {
            out.push(ChatRoomStorageDto {
                room_hash: stem.to_string(),
                room_id: idx.room_id.clone(),
                room_name: if idx.room_name.trim().is_empty() {
                    "Unknown room".to_string()
                } else {
                    idx.room_name.clone()
                },
                server_host: idx.server_host.clone(),
                literal_room: idx.literal_room,
                nickname: idx.nickname.clone(),
                updated_at_ms: idx.updated_at_ms,
                size_bytes,
            });
        } else {
            out.push(ChatRoomStorageDto {
                room_hash: stem.to_string(),
                room_id: String::new(),
                room_name: "Unknown room".to_string(),
                server_host: String::new(),
                literal_room: false,
                nickname: None,
                updated_at_ms: fallback_updated_ms,
                size_bytes,
            });
        }
    }

    out.sort_by(|a, b| {
        b.size_bytes
            .cmp(&a.size_bytes)
            .then_with(|| b.updated_at_ms.cmp(&a.updated_at_ms))
            .then_with(|| a.room_hash.cmp(&b.room_hash))
    });

    Ok(out)
}

pub fn delete_room_in(root: &Path, room_hash: &str) -> Result<u64, String> {
    if !is_valid_room_hash(room_hash) {
        return Err("Invalid room hash".to_string());
    }

    let _guard = CHAT_HISTORY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let path = chats_dir_in(root).join(format!("{room_hash}.jsonl"));
    let mut freed = 0u64;
    if path.is_file() {
        freed = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        fs::remove_file(&path).map_err(|e| format!("Failed deleting room chat history: {e}"))?;
    }

    let mut index = load_index_map(root);
    if index.remove(room_hash).is_some() {
        let _ = save_index_map(root, &index);
    }

    Ok(freed)
}

pub fn delete_room_by_id_in(root: &Path, room_id: &str) -> Result<u64, String> {
    let clean_id = room_id.trim();
    if clean_id.is_empty() {
        return Ok(0);
    }
    let room_hash = room_hash_for_id(clean_id);
    delete_room_in(root, &room_hash)
}

pub fn search_room_in(
    root: &Path,
    room_id: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<PersistedChatMessageDto>, String> {
    let clean_id = room_id.trim();
    let needle = query.trim().to_lowercase();
    if clean_id.is_empty() || needle.is_empty() {
        return Ok(Vec::new());
    }
    let room_hash = room_hash_for_id(clean_id);
    if !is_valid_room_hash(&room_hash) {
        return Err("Invalid computed room hash".to_string());
    }

    let _guard = CHAT_HISTORY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let jsonl_path = chats_dir_in(root).join(format!("{room_hash}.jsonl"));
    if !jsonl_path.is_file() {
        return Ok(Vec::new());
    }

    let outcome = replay_room_file(&jsonl_path)?;
    let cap = if limit == 0 { 40 } else { limit.min(100) };
    let mut matches: Vec<PersistedChatMessageDto> = outcome
        .messages
        .into_iter()
        .rev()
        .filter(|m| {
            let searchable = if let Some(rest) = m
                .text
                .strip_prefix("__EP_DM_TICKET__:")
                .or_else(|| m.text.strip_prefix("__EP_DM_WATCH_CARD__:"))
            {
                rest
            } else {
                m.text.as_str()
            };
            searchable.to_lowercase().contains(&needle)
        })
        .take(cap)
        .collect();
    matches.reverse();
    Ok(matches)
}

pub fn update_room_nickname_in(
    root: &Path,
    room_id: &str,
    nickname: Option<&str>,
) -> Result<(), String> {
    let clean_id = room_id.trim();
    if clean_id.is_empty() {
        return Ok(());
    }
    let room_hash = room_hash_for_id(clean_id);
    if !is_valid_room_hash(&room_hash) {
        return Err("Invalid computed room hash".to_string());
    }

    let _guard = CHAT_HISTORY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let mut index = load_index_map(root);
    if let Some(entry) = index.get_mut(&room_hash) {
        entry.nickname = nickname
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(40).collect());
        save_index_map(root, &index)?;
    }
    Ok(())
}

pub fn clear_all_in(root: &Path) -> Result<u64, String> {
    let _guard = CHAT_HISTORY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let dir = chats_dir_in(root);
    if !dir.is_dir() {
        return Ok(0);
    }

    let mut freed = 0u64;
    let entries = fs::read_dir(&dir).map_err(|e| format!("Failed listing chats directory: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let is_room_file = file_name
            .strip_suffix(".jsonl")
            .map(is_valid_room_hash)
            .unwrap_or(false);
        if is_room_file {
            let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&path).is_ok() {
                freed = freed.saturating_add(len);
            }
        } else if file_name == "_index.json" {
            let _ = fs::remove_file(&path);
        }
    }

    Ok(freed)
}

pub fn compute_chat_history_bytes_in(root: &Path) -> (u64, u64) {
    let dir = chats_dir_in(root);
    if !dir.is_dir() {
        return (0, 0);
    }
    let Ok(entries) = fs::read_dir(&dir) else {
        return (0, 0);
    };
    let mut bytes = 0u64;
    let mut rooms = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(stem) = file_name.strip_suffix(".jsonl") else {
            continue;
        };
        if !is_valid_room_hash(stem) {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            bytes = bytes.saturating_add(meta.len());
            rooms = rooms.saturating_add(1);
        }
    }
    (bytes, rooms)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "epilod_chat_history_test_{tag}_{}_{}",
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

    fn meta(room_id: &str, room_name: &str, nick: Option<&str>) -> ChatRoomMetaInput {
        ChatRoomMetaInput {
            room_id: room_id.to_string(),
            room_name: room_name.to_string(),
            server_host: "wss://sync.epilod.app".to_string(),
            literal_room: false,
            nickname: nick.map(ToOwned::to_owned),
        }
    }

    fn msg_event(id: &str, text: &str, ts: i64, sender: &str) -> ChatHistoryEvent {
        ChatHistoryEvent::Msg {
            v: 1,
            id: id.to_string(),
            sender: sender.to_string(),
            avatar_id: "default".to_string(),
            text: text.to_string(),
            reply_to_id: None,
            is_self: sender == "Me",
            timestamp_ms: ts,
            edited_at_ms: None,
            reactions: HashMap::new(),
            via: "local".to_string(),
            image_meta: None,
        }
    }

    #[test]
    fn append_and_pagination_roundtrip() {
        let root = temp_test_dir("pagination");
        let rid = "wss://sync.epilod.app::123456::0";
        for i in 1..=15 {
            append_event_in(
                &root,
                meta(rid, "123456", Some("Friday Night")),
                msg_event(&format!("m{i}"), &format!("Hello {i}"), i * 1000, "Me"),
            )
            .unwrap();
        }

        let page1 = load_page_in(&root, rid, None, 5).unwrap();
        assert_eq!(page1.total_count, 15);
        assert!(page1.has_more);
        assert_eq!(page1.messages.len(), 5);
        assert_eq!(page1.messages[0].id, "m11");
        assert_eq!(page1.messages[4].id, "m15");

        let page2 = load_page_in(&root, rid, Some(page1.messages[0].timestamp_ms), 5).unwrap();
        assert!(page2.has_more);
        assert_eq!(page2.messages[0].id, "m6");
        assert_eq!(page2.messages[4].id, "m10");

        let page3 = load_page_in(&root, rid, Some(page2.messages[0].timestamp_ms), 5).unwrap();
        assert!(!page3.has_more);
        assert_eq!(page3.messages[0].id, "m1");
        assert_eq!(page3.messages[4].id, "m5");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn edit_delete_and_reactions_replay_cleanly() {
        let root = temp_test_dir("replay");
        let rid = "wss://sync.epilod.app::654321::0";
        append_event_in(
            &root,
            meta(rid, "654321", None),
            msg_event("m1", "First", 100, "Me"),
        )
        .unwrap();
        append_event_in(
            &root,
            meta(rid, "654321", None),
            msg_event("m2", "Second", 200, "Ali"),
        )
        .unwrap();
        append_event_in(
            &root,
            meta(rid, "654321", None),
            ChatHistoryEvent::Edit {
                v: 1,
                id: "m1".to_string(),
                text: "First edited".to_string(),
                edited_at_ms: 250,
            },
        )
        .unwrap();
        append_event_in(
            &root,
            meta(rid, "654321", None),
            ChatHistoryEvent::React {
                v: 1,
                id: "m1".to_string(),
                emoji: "🔥".to_string(),
                username: "Ali".to_string(),
                added: true,
            },
        )
        .unwrap();
        append_event_in(
            &root,
            meta(rid, "654321", None),
            ChatHistoryEvent::React {
                v: 1,
                id: "m1".to_string(),
                emoji: "🔥".to_string(),
                username: "ali".to_string(),
                added: true,
            },
        )
        .unwrap();
        append_event_in(
            &root,
            meta(rid, "654321", None),
            ChatHistoryEvent::Del {
                v: 1,
                id: "m2".to_string(),
            },
        )
        .unwrap();

        let page = load_page_in(&root, rid, None, 80).unwrap();
        assert_eq!(page.messages.len(), 1);
        assert_eq!(page.messages[0].text, "First edited");
        assert_eq!(page.messages[0].edited_at_ms, Some(250));
        assert_eq!(
            page.messages[0].reactions.get("🔥").map(Vec::as_slice),
            Some(&["Ali".to_string()][..])
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn skips_corrupted_jsonl_lines() {
        let root = temp_test_dir("corrupt");
        let rid = "wss://sync.epilod.app::777777::0";
        append_event_in(
            &root,
            meta(rid, "777777", None),
            msg_event("m1", "Good 1", 100, "Me"),
        )
        .unwrap();
        let path = chats_dir_in(&root).join(format!("{}.jsonl", room_hash_for_id(rid)));
        {
            let mut file = OpenOptions::new().append(true).open(&path).unwrap();
            writeln!(file, "{{broken truncated json").unwrap();
            writeln!(file).unwrap();
        }
        append_event_in(
            &root,
            meta(rid, "777777", None),
            msg_event("m2", "Good 2", 200, "Ali"),
        )
        .unwrap();

        let page = load_page_in(&root, rid, None, 80).unwrap();
        assert_eq!(page.messages.len(), 2);
        assert_eq!(page.messages[0].id, "m1");
        assert_eq!(page.messages[1].id, "m2");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_path_traversal_on_delete() {
        let root = temp_test_dir("traversal");
        assert!(delete_room_in(&root, "../evil").is_err());
        assert!(delete_room_in(&root, "0123456789abcdef/..").is_err());
        assert!(delete_room_in(&root, "0123456789ABCDEF").is_err());
        assert!(delete_room_in(&root, "short").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn list_rooms_sorted_descending_by_size_and_deletes_cleanly() {
        let root = temp_test_dir("list_delete");
        let small_rid = "wss://sync.epilod.app::111111::0";
        let big_rid = "wss://sync.epilod.app::222222::0";
        append_event_in(
            &root,
            meta(small_rid, "111111", Some("Small")),
            msg_event("m1", "hi", 100, "Me"),
        )
        .unwrap();
        for i in 0..8 {
            append_event_in(
                &root,
                meta(big_rid, "222222", Some("Big")),
                msg_event(
                    &format!("b{i}"),
                    "A much longer message payload for sorting",
                    100 + i,
                    "Me",
                ),
            )
            .unwrap();
        }
        // Add an orphan jsonl to ensure orphan listing works too
        let orphan_hash = "deadbeef00112233";
        fs::write(
            chats_dir_in(&root).join(format!("{orphan_hash}.jsonl")),
            b"{}\n",
        )
        .unwrap();

        let rooms = list_rooms_in(&root).unwrap();
        assert_eq!(rooms.len(), 3);
        assert_eq!(rooms[0].room_id, big_rid);
        assert!(rooms[0].size_bytes > rooms[1].size_bytes);
        assert_eq!(rooms[2].room_hash, orphan_hash);
        assert_eq!(rooms[2].room_name, "Unknown room");

        let (total_bytes, room_count) = compute_chat_history_bytes_in(&root);
        assert_eq!(room_count, 3);
        assert_eq!(total_bytes, rooms.iter().map(|r| r.size_bytes).sum::<u64>());

        let freed = delete_room_in(&root, &rooms[0].room_hash).unwrap();
        assert!(freed > 0);
        assert_eq!(list_rooms_in(&root).unwrap().len(), 2);

        let freed_all = clear_all_in(&root).unwrap();
        assert!(freed_all > 0);
        assert_eq!(list_rooms_in(&root).unwrap().len(), 0);
        assert_eq!(compute_chat_history_bytes_in(&root), (0, 0));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn compacts_file_when_mutations_exceed_threshold() {
        let root = temp_test_dir("compact");
        let rid = "wss://sync.epilod.app::333333::0";
        for i in 0..130 {
            append_event_in(
                &root,
                meta(rid, "333333", None),
                msg_event(&format!("m{i}"), &format!("msg {i}"), i + 1, "Me"),
            )
            .unwrap();
        }
        for i in 0..90 {
            append_event_in(
                &root,
                meta(rid, "333333", None),
                ChatHistoryEvent::Edit {
                    v: 1,
                    id: format!("m{i}"),
                    text: format!("edited {i}"),
                    edited_at_ms: 500 + i,
                },
            )
            .unwrap();
        }

        let path = chats_dir_in(&root).join(format!("{}.jsonl", room_hash_for_id(rid)));
        let lines_after_append = fs::read_to_string(&path).unwrap().lines().count();
        // Compaction triggers automatically once total_lines > 200 and mutations > 30%
        assert!(lines_after_append < 220);

        let page = load_page_in(&root, rid, None, 200).unwrap();
        assert_eq!(page.messages.len(), 130);
        assert_eq!(page.messages[0].text, "edited 0");
        assert_eq!(page.messages[0].edited_at_ms, Some(500));
        assert_eq!(page.messages[89].text, "edited 89");
        assert_eq!(page.messages[89].edited_at_ms, Some(589));

        let _ = fs::remove_dir_all(&root);
    }
}
