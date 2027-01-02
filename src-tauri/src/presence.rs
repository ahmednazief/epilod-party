#![cfg(windows)]

use epilod_core::cloud_sync::{build_cloud_http_base, decode_http_response_body};
use epilod_core::ed25519::{
    decode_hex_fixed, ed25519_public_key_from_seed, ed25519_sign, encode_hex,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

static NEXT_INVITE_REQ: AtomicU64 = AtomicU64::new(1);
const PRESENCE_WS_SEND_TIMEOUT: Duration = Duration::from_secs(8);
const PRESENCE_PING_INTERVAL: Duration = Duration::from_secs(10);
const PRESENCE_PONG_DEADLINE: Duration = Duration::from_secs(12);
const PRESENCE_CHALLENGE_TIMEOUT: Duration = Duration::from_secs(5);

fn vault_identity_path() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|p| p.join("EpilodParty").join("identity.v2.dpapi"))
}

fn load_or_create_device_id() -> String {
    let Some(path) = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|p| p.join("EpilodParty").join("device_id.txt"))
    else {
        return format!("dev_{}", random_hex(12));
    };
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let clean = existing.trim().to_ascii_lowercase();
        if clean.starts_with("dev_") && is_valid_hex(&clean[4..], 24) {
            return clean;
        }
    }
    let created = format!("dev_{}", random_hex(12));
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&path, &created);
    created
}

fn random_hex(byte_count: usize) -> String {
    let mut bytes = vec![0u8; byte_count];
    epilod_core::p2p::fill_random_bytes(&mut bytes);
    encode_hex(&bytes)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultWatcherIdentity {
    pub watcher_id: String,
    pub ed25519_seed_hex: String,
    pub pubkey_hex: String,
    pub invite_cap: String,
    pub friend_tag: String,
    #[serde(default)]
    pub legacy_secret_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicIdentityDto {
    pub watcher_id: String,
    pub pubkey_hex: String,
    pub invite_cap: String,
    pub friend_tag: String,
    pub has_legacy_secret: bool,
    #[serde(default)]
    pub newly_created: bool,
}

impl From<&VaultWatcherIdentity> for PublicIdentityDto {
    fn from(v: &VaultWatcherIdentity) -> Self {
        Self {
            watcher_id: v.watcher_id.clone(),
            pubkey_hex: v.pubkey_hex.clone(),
            invite_cap: v.invite_cap.clone(),
            friend_tag: v.friend_tag.clone(),
            has_legacy_secret: !v.legacy_secret_hex.is_empty(),
            newly_created: false,
        }
    }
}

fn read_vault_identity_from_path_checked(
    path: &std::path::Path,
) -> Result<Option<VaultWatcherIdentity>, String> {
    let tmp_path = path.with_extension("dpapi.tmp");
    if tmp_path.exists() {
        let _ = std::fs::remove_file(&tmp_path);
    }

    let mut last_io_err: Option<std::io::Error> = None;
    let mut encoded_opt: Option<String> = None;
    for attempt in 0..3 {
        match std::fs::read_to_string(path) {
            Ok(content) => {
                encoded_opt = Some(content);
                last_io_err = None;
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(None);
            }
            Err(e) => {
                last_io_err = Some(e);
                if attempt < 2 {
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
        }
    }

    if let Some(e) = last_io_err {
        return Err(format!(
            "Unable to read existing Epilod identity vault ({}): {e}",
            path.display()
        ));
    }

    let encoded = encoded_opt.unwrap_or_default();
    let plain = crate::media_library::dpapi_unprotect_secret(encoded.trim()).map_err(|e| {
        format!(
            "Failed to decrypt existing Epilod identity vault ({}): {e}",
            path.display()
        )
    })?;
    let parsed: VaultWatcherIdentity = serde_json::from_str(&plain).map_err(|e| {
        format!(
            "Existing Epilod identity vault is corrupted ({}): {e}",
            path.display()
        )
    })?;
    validate_vault_identity(&parsed)?;
    Ok(Some(parsed))
}

fn read_vault_identity_from_path(path: &std::path::Path) -> Option<VaultWatcherIdentity> {
    read_vault_identity_from_path_checked(path).ok().flatten()
}

pub fn read_vault_identity() -> Option<VaultWatcherIdentity> {
    let path = vault_identity_path()?;
    read_vault_identity_from_path(&path)
}

fn validate_vault_identity(vault: &VaultWatcherIdentity) -> Result<(), String> {
    if !is_valid_watcher_id(&vault.watcher_id)
        || !is_valid_hex(&vault.ed25519_seed_hex, 64)
        || !is_valid_hex(&vault.pubkey_hex, 64)
        || !is_valid_hex(&vault.invite_cap, 32)
    {
        return Err("Invalid identity payload in backup.".to_string());
    }
    let seed = decode_hex_fixed::<32>(&vault.ed25519_seed_hex)
        .map_err(|_| "Invalid Ed25519 seed in identity payload.".to_string())?;
    let expected_pub = encode_hex(&ed25519_public_key_from_seed(&seed));
    if expected_pub != vault.pubkey_hex.trim().to_ascii_lowercase() {
        return Err("Identity public key does not match private seed.".to_string());
    }
    Ok(())
}

fn write_vault_identity_to_path_with_hooks<F1, F2>(
    path: &std::path::Path,
    vault: &VaultWatcherIdentity,
    before_tmp_write: F1,
    before_commit: F2,
) -> Result<(), String>
where
    F1: FnOnce(&std::path::Path) -> Result<(), String>,
    F2: FnOnce(&std::path::Path) -> Result<(), String>,
{
    use std::io::Write;
    validate_vault_identity(vault)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| "Failed to create identity dir".to_string())?;
    }
    let json = serde_json::to_string(vault).map_err(|_| "Serialize identity failed".to_string())?;
    let protected = crate::media_library::dpapi_protect_secret(&json)?;
    let tmp_path = path.with_extension("dpapi.tmp");

    before_tmp_write(&tmp_path)?;
    let write_res = (|| -> std::io::Result<()> {
        let mut f = std::fs::File::create(&tmp_path)?;
        f.write_all(protected.as_bytes())?;
        f.sync_all()?;
        Ok(())
    })();
    if write_res.is_err() {
        let _ = std::fs::remove_file(&tmp_path);
        return Err("Failed to write temporary DPAPI identity vault".to_string());
    }

    if let Err(e) = before_commit(&tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(e);
    }

    if std::fs::rename(&tmp_path, path).is_err() {
        let _ = std::fs::remove_file(&tmp_path);
        return Err("Failed to atomically commit DPAPI identity vault".to_string());
    }
    Ok(())
}

fn write_vault_identity_to_path(
    path: &std::path::Path,
    vault: &VaultWatcherIdentity,
) -> Result<(), String> {
    write_vault_identity_to_path_with_hooks(path, vault, |_| Ok(()), |_| Ok(()))
}

fn write_vault_identity(vault: &VaultWatcherIdentity) -> Result<(), String> {
    let path = vault_identity_path().ok_or_else(|| "LOCALAPPDATA unavailable".to_string())?;
    write_vault_identity_to_path(&path, vault)
}

pub fn load_or_create_dpapi_identity(
    legacy_watcher_id: Option<String>,
    legacy_secret: Option<String>,
    legacy_encrypted_secret: Option<String>,
    legacy_invite_cap: Option<String>,
    legacy_friend_tag: Option<String>,
) -> Result<PublicIdentityDto, String> {
    let path = vault_identity_path().ok_or_else(|| "LOCALAPPDATA unavailable".to_string())?;
    load_or_create_dpapi_identity_at_path(
        &path,
        legacy_watcher_id,
        legacy_secret,
        legacy_encrypted_secret,
        legacy_invite_cap,
        legacy_friend_tag,
    )
}

fn load_or_create_dpapi_identity_at_path(
    path: &std::path::Path,
    legacy_watcher_id: Option<String>,
    legacy_secret: Option<String>,
    legacy_encrypted_secret: Option<String>,
    legacy_invite_cap: Option<String>,
    legacy_friend_tag: Option<String>,
) -> Result<PublicIdentityDto, String> {
    if let Some(existing) = read_vault_identity_from_path_checked(path)? {
        return Ok(PublicIdentityDto::from(&existing));
    }

    let mut seed = [0u8; 32];
    epilod_core::p2p::fill_random_bytes(&mut seed);
    let pubkey = ed25519_public_key_from_seed(&seed);
    let ed25519_seed_hex = encode_hex(&seed);
    let pubkey_hex = encode_hex(&pubkey);

    let leg_id = legacy_watcher_id
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let mut leg_sec = legacy_secret
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if !is_valid_hex(&leg_sec, 64) {
        if let Some(enc) = legacy_encrypted_secret {
            let trimmed = enc.trim();
            if !trimmed.is_empty() {
                if let Ok(plain) = crate::media_library::dpapi_unprotect_secret(trimmed) {
                    let dec = plain.trim().to_ascii_lowercase();
                    if is_valid_hex(&dec, 64) {
                        leg_sec = dec;
                    }
                }
            }
        }
    }
    let leg_cap = legacy_invite_cap
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let leg_tag = legacy_friend_tag
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();

    let valid_legacy = is_valid_watcher_id(&leg_id) && is_valid_hex(&leg_sec, 64);
    let watcher_id = if valid_legacy {
        leg_id
    } else {
        format!("w_{}", random_hex(12))
    };
    let invite_cap = if valid_legacy && is_valid_hex(&leg_cap, 32) {
        leg_cap
    } else {
        random_hex(16)
    };
    let friend_tag = if is_valid_hex(&leg_tag, 6) || is_valid_hex(&leg_tag, 32) {
        leg_tag
    } else {
        random_hex(16)
    };

    let vault = VaultWatcherIdentity {
        watcher_id,
        ed25519_seed_hex,
        pubkey_hex,
        invite_cap,
        friend_tag,
        legacy_secret_hex: if valid_legacy { leg_sec } else { String::new() },
    };
    write_vault_identity_to_path(path, &vault)?;
    let mut dto = PublicIdentityDto::from(&vault);
    dto.newly_created = !valid_legacy;
    Ok(dto)
}

pub fn rotate_dpapi_friend_tag(new_tag: Option<String>) -> Result<PublicIdentityDto, String> {
    let mut vault =
        read_vault_identity().ok_or_else(|| "Identity vault not initialized".to_string())?;
    let next = match new_tag {
        Some(t) => {
            let clean = t.trim().to_ascii_lowercase();
            if is_valid_hex(&clean, 6) || is_valid_hex(&clean, 32) {
                clean
            } else {
                random_hex(16)
            }
        }
        None => random_hex(16),
    };
    vault.friend_tag = next;
    write_vault_identity(&vault)?;
    Ok(PublicIdentityDto::from(&vault))
}

pub fn export_dpapi_identity_for_backup() -> Result<Option<VaultWatcherIdentity>, String> {
    Ok(read_vault_identity())
}

pub fn restore_dpapi_identity_from_backup(
    vault: VaultWatcherIdentity,
) -> Result<PublicIdentityDto, String> {
    validate_vault_identity(&vault)?;
    write_vault_identity(&vault)?;
    Ok(PublicIdentityDto::from(&vault))
}

pub fn export_dpapi_identity_for_cloud() -> Option<VaultWatcherIdentity> {
    read_vault_identity()
}

fn clear_legacy_secret_in_vault() {
    if let Some(mut vault) = read_vault_identity() {
        if !vault.legacy_secret_hex.is_empty() {
            vault.legacy_secret_hex.clear();
            let _ = write_vault_identity(&vault);
        }
    }
}

fn jittered_backoff_duration(base_secs: u64) -> Duration {
    let mut rand_bytes = [0u8; 2];
    epilod_core::p2p::fill_random_bytes(&mut rand_bytes);
    let r = u16::from_le_bytes(rand_bytes) as f64 / 65535.0; // [0.0, 1.0]
    let factor = 0.75 + r * 0.50; // [0.75, 1.25] (+/- 25% jitter)
    let ms = ((base_secs as f64) * 1000.0 * factor).round().max(500.0) as u64;
    Duration::from_millis(ms)
}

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
    availability: String,
    custom_status: String,
}

enum PresenceCmd {
    Configure(PresenceConfig),
    SetState {
        in_room: bool,
        invisible: Option<bool>,
        media_label: Option<String>,
        availability: Option<String>,
        custom_status: Option<String>,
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
    WakeReconnect,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustedFriendKey {
    pub watcher_id: String,
    pub username: String,
    pub ed25519_prefix: Option<[u8; 12]>,
    pub ed25519_pubkey: Option<[u8; 32]>,
}

#[derive(Debug, Clone, Default)]
pub struct TrustedFriendsStore {
    pub configured: bool,
    pub ready: bool,
    pub by_watcher_id: HashMap<String, TrustedFriendKey>,
}

pub type TrustedFriendsMap = Arc<std::sync::RwLock<TrustedFriendsStore>>;

fn parse_trusted_friend_entry(val: &serde_json::Value) -> Option<TrustedFriendKey> {
    let watcher_id = val.get("watcherId")?.as_str()?.trim().to_ascii_lowercase();
    let username = val.get("username")?.as_str()?.trim().to_ascii_lowercase();
    if !is_valid_watcher_id(&watcher_id) || username.is_empty() {
        return None;
    }
    let ed25519_prefix = watcher_id
        .strip_prefix("pk_")
        .filter(|h| h.len() == 24)
        .and_then(|h| decode_hex_fixed::<12>(h).ok());
    let ed25519_pubkey = val
        .get("pubkeyHex")
        .or_else(|| val.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| s.len() == 64)
        .and_then(|h| decode_hex_fixed::<32>(h).ok());
    Some(TrustedFriendKey {
        watcher_id,
        username,
        ed25519_prefix,
        ed25519_pubkey,
    })
}

fn upsert_trusted_friend(store: &mut TrustedFriendsStore, mut tf: TrustedFriendKey) -> bool {
    if let Some(prev) = store.by_watcher_id.get(&tf.watcher_id) {
        match (prev.ed25519_pubkey, tf.ed25519_pubkey) {
            (Some(old_pk), Some(new_pk)) if old_pk != new_pk => {
                // Reject silent key replacement for an already-known watcher_id.
                return false;
            }
            (Some(old_pk), None) => {
                tf.ed25519_pubkey = Some(old_pk);
            }
            _ => {}
        }
    }
    store.by_watcher_id.insert(tf.watcher_id.clone(), tf);
    true
}

#[derive(Debug, Clone, Copy)]
pub struct PresenceNotificationPrefs {
    pub enabled: bool,
    pub windows_desktop: bool,
    pub direct_messages: bool,
    pub friend_requests: bool,
    pub party_invites: bool,
    pub hide_message_preview: bool,
}

impl Default for PresenceNotificationPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            windows_desktop: true,
            direct_messages: true,
            friend_requests: true,
            party_invites: true,
            hide_message_preview: false,
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum NativeToastCategory {
    DirectMessage,
    FriendRequest,
    PartyInvite,
}

fn should_show_native_toast(
    prefs: &Arc<std::sync::RwLock<PresenceNotificationPrefs>>,
    synced: &Arc<AtomicBool>,
    category: NativeToastCategory,
) -> bool {
    if !synced.load(Ordering::Acquire) {
        return false;
    }
    let p = prefs.read().map(|g| *g).unwrap_or_default();
    if !p.enabled || !p.windows_desktop {
        return false;
    }
    match category {
        NativeToastCategory::DirectMessage => p.direct_messages,
        NativeToastCategory::FriendRequest => p.friend_requests,
        NativeToastCategory::PartyInvite => p.party_invites,
    }
}

#[derive(Default)]
pub struct PresenceHandle {
    tx: Mutex<Option<mpsc::UnboundedSender<PresenceCmd>>>,
    muted: Arc<AtomicBool>,
    dm_muted: Arc<AtomicBool>,
    notif_prefs: Arc<std::sync::RwLock<PresenceNotificationPrefs>>,
    notif_prefs_synced: Arc<AtomicBool>,
    trusted_friends: TrustedFriendsMap,
}

impl PresenceHandle {
    pub fn new() -> Self {
        Self {
            tx: Mutex::new(None),
            muted: Arc::new(AtomicBool::new(false)),
            dm_muted: Arc::new(AtomicBool::new(false)),
            notif_prefs: Arc::new(std::sync::RwLock::new(PresenceNotificationPrefs::default())),
            notif_prefs_synced: Arc::new(AtomicBool::new(false)),
            trusted_friends: Arc::new(std::sync::RwLock::new(TrustedFriendsStore::default())),
        }
    }

    pub fn set_notification_prefs(&self, next: PresenceNotificationPrefs) {
        if let Ok(mut guard) = self.notif_prefs.write() {
            *guard = next;
        }
        self.notif_prefs_synced.store(true, Ordering::Release);
    }

    pub fn trusted_friends_map(&self) -> TrustedFriendsMap {
        Arc::clone(&self.trusted_friends)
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
        let notif_prefs_clone = Arc::clone(&self.notif_prefs);
        let notif_prefs_synced_clone = Arc::clone(&self.notif_prefs_synced);
        let friends_clone = Arc::clone(&self.trusted_friends);
        tauri::async_runtime::spawn(async move {
            run_presence_loop(
                app_clone,
                rx,
                muted_clone,
                dm_muted_clone,
                notif_prefs_clone,
                notif_prefs_synced_clone,
                friends_clone,
            )
            .await;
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
        availability: String,
        custom_status: String,
        muted: bool,
        dm_muted: bool,
    ) {
        self.muted.store(muted, Ordering::Release);
        self.dm_muted.store(dm_muted, Ordering::Release);
        if !watcher_id.trim().is_empty() {
            let mut guard = self
                .trusted_friends
                .write()
                .unwrap_or_else(|e| e.into_inner());
            guard.configured = true;
        }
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
                availability,
                custom_status,
            }));
        }
    }

    /// Wakes the presence loop from backoff sleep after an OS network/focus recovery event
    /// without resetting exponential backoff (backoff resets only on authenticated `ready`).
    pub fn wake_reconnect(&self) {
        if let Ok(guard) = self.tx.lock() {
            if let Some(ref tx) = *guard {
                if !tx.is_closed() {
                    let _ = tx.send(PresenceCmd::WakeReconnect);
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set_state(
        &self,
        in_room: bool,
        invisible: Option<bool>,
        media_label: Option<String>,
        availability: Option<String>,
        custom_status: Option<String>,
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
                    availability,
                    custom_status,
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

        let is_media_rpc = obj.get("type").and_then(|v| v.as_str()) == Some("sendDirectMedia");
        let max_rpc_bytes = if is_media_rpc { 245_760 } else { 6144 };
        let rpc_timeout_secs = if is_media_rpc { 15 } else { 6 };

        let req_id = format!("rpc-{}", NEXT_INVITE_REQ.fetch_add(1, Ordering::Relaxed));
        obj.insert(
            "reqId".to_string(),
            serde_json::Value::String(req_id.clone()),
        );
        let payload_json =
            serde_json::to_string(&payload).map_err(|_| "Invalid RPC payload".to_string())?;
        if payload_json.len() > max_rpc_bytes {
            return Err("Presence RPC payload too large".to_string());
        }

        let (reply_tx, reply_rx) = oneshot::channel();
        tx.send(PresenceCmd::Rpc {
            payload_json,
            req_id,
            reply: reply_tx,
        })
        .map_err(|_| "Presence loop unavailable".to_string())?;

        tokio::time::timeout(Duration::from_secs(rpc_timeout_secs), reply_rx)
            .await
            .map_err(|_| "Presence request timed out".to_string())?
            .map_err(|_| "Presence request cancelled".to_string())?
    }

    pub fn send_ephemeral(&self, payload: serde_json::Value) -> Result<(), String> {
        if !payload.is_object() {
            return Err("Presence payload must be a JSON object".to_string());
        }
        let payload_json =
            serde_json::to_string(&payload).map_err(|_| "Invalid presence payload".to_string())?;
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

fn is_forwarded_presence_event(msg_type: &str) -> bool {
    matches!(
        msg_type,
        "friendPresence"
            | "friendAccepted"
            | "friendRemoved"
            | "friendCloseFriend"
            | "selfCloseFriendSync"
            | "sharedWatchlistUpdated"
            | "dmEcdhKey"
            | "dmTyping"
            | "dmRead"
            | "dmReaction"
            | "dmEdit"
            | "dmDelete"
            | "handleUpdated"
            | "friendRequestCancelled"
            | "outboundRequestCancelled"
            | "selfDirectMessageEcho"
            | "selfDmMutationEcho"
            | "directMedia"
            | "selfDirectMediaEcho"
            | "adminNotice"
            | "adminStatus"
            | "adminRestriction"
            | "adminKick"
            | "adminProfileReset"
    )
}

fn handle_incoming_presence_message(
    app: &AppHandle,
    val: &serde_json::Value,
    muted: &Arc<AtomicBool>,
    dm_muted: &Arc<AtomicBool>,
    notif_prefs: &Arc<std::sync::RwLock<PresenceNotificationPrefs>>,
    notif_prefs_synced: &Arc<AtomicBool>,
    trusted_friends: &TrustedFriendsMap,
) {
    let msg_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match msg_type {
        "ready" => {
            if let Some(friends) = val.get("friends").and_then(|v| v.as_array()) {
                let mut guard = trusted_friends.write().unwrap_or_else(|e| e.into_inner());
                let mut next = TrustedFriendsStore {
                    configured: true,
                    ready: true,
                    by_watcher_id: HashMap::new(),
                };
                for f in friends {
                    if let Some(mut tf) = parse_trusted_friend_entry(f) {
                        if let Some(prev) = guard.by_watcher_id.get(&tf.watcher_id) {
                            match (prev.ed25519_pubkey, tf.ed25519_pubkey) {
                                (Some(old_pk), Some(new_pk)) if old_pk != new_pk => {
                                    tf.ed25519_pubkey = Some(old_pk);
                                }
                                (Some(old_pk), None) => {
                                    tf.ed25519_pubkey = Some(old_pk);
                                }
                                _ => {}
                            }
                        }
                        upsert_trusted_friend(&mut next, tf);
                    }
                }
                *guard = next;
            } else {
                let mut guard = trusted_friends.write().unwrap_or_else(|e| e.into_inner());
                guard.configured = true;
                guard.ready = true;
            }
            emit_presence_status(app, "connected");
            let _ = app.emit("presence://ready", val);
            if !dm_muted.load(Ordering::Acquire)
                && should_show_native_toast(
                    notif_prefs,
                    notif_prefs_synced,
                    NativeToastCategory::DirectMessage,
                )
                && window_needs_toast(app)
            {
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
                            let hide_preview = notif_prefs
                                .read()
                                .map(|g| g.hide_message_preview)
                                .unwrap_or(false);
                            let from_avatar = last
                                .get("avatarId")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(ToOwned::to_owned);
                            let body = if count > 1 {
                                format!("{count} unread messages from friends")
                            } else if hide_preview {
                                "New direct message".to_string()
                            } else {
                                let raw_txt = last
                                    .get("text")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .trim();
                                if raw_txt.starts_with("__EP_E2EE_V1__:") {
                                    "Encrypted message".to_string()
                                } else if raw_txt.starts_with("__EP_DM_STICKER__:") {
                                    "Sent a sticker".to_string()
                                } else if raw_txt.is_empty() {
                                    "Sent you a message".to_string()
                                } else {
                                    raw_txt.to_string()
                                }
                            };
                            crate::win_toast::show_rich_toast(
                                app,
                                format!("dm:{from_id}"),
                                from_user.to_string(),
                                body,
                                from_avatar,
                                Some("dm".to_string()),
                            );
                        }
                    }
                }
            }
        }
        t if is_forwarded_presence_event(t) => {
            if msg_type == "friendPresence" {
                if let Some(tf) = parse_trusted_friend_entry(val) {
                    let wid = tf.watcher_id.clone();
                    let ok = {
                        let mut guard = trusted_friends.write().unwrap_or_else(|e| e.into_inner());
                        upsert_trusted_friend(&mut guard, tf)
                    };
                    if !ok {
                        let _ = app.emit(
                            "presence://event",
                            serde_json::json!({ "type": "keyChanged", "watcherId": wid }),
                        );
                    }
                }
            } else if msg_type == "friendAccepted" {
                if let Some(f) = val.get("friend") {
                    if let Some(tf) = parse_trusted_friend_entry(f) {
                        let wid = tf.watcher_id.clone();
                        let ok = {
                            let mut guard =
                                trusted_friends.write().unwrap_or_else(|e| e.into_inner());
                            upsert_trusted_friend(&mut guard, tf)
                        };
                        if !ok {
                            let _ = app.emit(
                                "presence://event",
                                serde_json::json!({ "type": "keyChanged", "watcherId": wid }),
                            );
                        }
                    }
                }
            } else if msg_type == "friendRemoved" {
                if let Some(wid) = val.get("watcherId").and_then(|v| v.as_str()) {
                    let clean = wid.trim().to_ascii_lowercase();
                    trusted_friends
                        .write()
                        .unwrap_or_else(|e| e.into_inner())
                        .by_watcher_id
                        .remove(&clean);
                }
            }
            let _ = app.emit("presence://event", val);
        }
        "dmKnock" => {
            let _ = app.emit("presence://event", val);
            if !dm_muted.load(Ordering::Acquire)
                && should_show_native_toast(
                    notif_prefs,
                    notif_prefs_synced,
                    NativeToastCategory::DirectMessage,
                )
                && window_needs_toast(app)
            {
                let from_id = val
                    .get("fromWatcherId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let from_user = val
                    .get("fromUsername")
                    .and_then(|v| v.as_str())
                    .unwrap_or("A friend");
                let from_avatar = val
                    .get("fromAvatarId")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                if !from_id.is_empty() {
                    crate::win_toast::show_rich_toast(
                        app,
                        format!("dm:{from_id}"),
                        from_user.to_string(),
                        "Wants to join your Watch Party".to_string(),
                        from_avatar,
                        Some("knock".to_string()),
                    );
                }
            }
        }
        "friendRequest" => {
            let _ = app.emit("presence://event", val);
            if should_show_native_toast(
                notif_prefs,
                notif_prefs_synced,
                NativeToastCategory::FriendRequest,
            ) && window_needs_toast(app)
            {
                let from_id = val
                    .get("fromWatcherId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let from_user = val
                    .get("fromUsername")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Someone");
                let from_avatar = val
                    .get("fromAvatarId")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                if !from_id.is_empty() {
                    crate::win_toast::show_rich_toast(
                        app,
                        format!("freq:{from_id}"),
                        from_user.to_string(),
                        "Sent you a friend request".to_string(),
                        from_avatar,
                        Some("friendRequest".to_string()),
                    );
                }
            }
        }
        "directMessage" => {
            let _ = app.emit("presence://event", val);
            if !dm_muted.load(Ordering::Acquire)
                && should_show_native_toast(
                    notif_prefs,
                    notif_prefs_synced,
                    NativeToastCategory::DirectMessage,
                )
                && window_needs_toast(app)
            {
                let from_id = val
                    .get("fromWatcherId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let from_user = val
                    .get("fromUsername")
                    .and_then(|v| v.as_str())
                    .unwrap_or("A friend");
                let from_avatar = val
                    .get("fromAvatarId")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                let kind = val.get("kind").and_then(|v| v.as_str()).unwrap_or("text");
                let text = val.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if !from_id.is_empty() {
                    let hide_preview = notif_prefs
                        .read()
                        .map(|g| g.hide_message_preview)
                        .unwrap_or(false);
                    let preview = if hide_preview {
                        "New direct message".to_string()
                    } else if kind == "partyInvite" {
                        "Invited you to Watch Party".to_string()
                    } else if kind == "watchTogetherCard" {
                        if text.trim().is_empty() {
                            "Shared your watch time together".to_string()
                        } else {
                            let clipped: String = text.chars().take(110).collect();
                            clipped
                        }
                    } else if text.trim().starts_with("__EP_E2EE_V1__:") {
                        "Encrypted message".to_string()
                    } else if text.trim().starts_with("__EP_DM_STICKER__:") {
                        "Sent a sticker".to_string()
                    } else if text.trim().is_empty() {
                        "Sent you a message".to_string()
                    } else {
                        let clipped: String = text.chars().take(110).collect();
                        clipped
                    };
                    let toast_kind = if kind == "partyInvite" {
                        "invite"
                    } else {
                        "dm"
                    };
                    crate::win_toast::flash_main_window_if_unfocused(app);
                    crate::win_toast::show_rich_toast(
                        app,
                        format!("dm:{from_id}"),
                        from_user.to_string(),
                        preview,
                        from_avatar,
                        Some(toast_kind.to_string()),
                    );
                }
            }
        }
        "invite" if !muted.load(Ordering::Acquire) => {
            let _ = app.emit("presence://invite", val);
            if should_show_native_toast(
                notif_prefs,
                notif_prefs_synced,
                NativeToastCategory::PartyInvite,
            ) && window_needs_toast(app)
            {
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
                let from_avatar = val
                    .get("fromAvatarId")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                let detail = if !media_title.is_empty() {
                    media_title.to_string()
                } else if !room_nick.is_empty() {
                    room_nick.to_string()
                } else {
                    format!("Room {room_name}")
                };
                if !invite_id.is_empty() {
                    crate::win_toast::show_rich_toast(
                        app,
                        invite_id,
                        format!("{from_user} invited you"),
                        detail,
                        from_avatar,
                        Some("invite".to_string()),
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
    notif_prefs: Arc<std::sync::RwLock<PresenceNotificationPrefs>>,
    notif_prefs_synced: Arc<AtomicBool>,
    trusted_friends: TrustedFriendsMap,
) {
    let mut current_cfg: Option<PresenceConfig> = None;
    let mut backoff_secs: u64 = 2;
    let mut admin_restricted = false;
    let mut auth_restricted = false;

    loop {
        if current_cfg.is_none() {
            match rx.recv().await {
                None => break,
                Some(PresenceCmd::Configure(cfg)) => {
                    current_cfg = Some(cfg);
                    backoff_secs = 2;
                }
                Some(PresenceCmd::SetState { .. })
                | Some(PresenceCmd::Ephemeral { .. })
                | Some(PresenceCmd::WakeReconnect) => {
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
        let vault_opt = read_vault_identity().filter(|v| v.watcher_id == cfg.watcher_id);
        let has_legacy_secret = is_valid_hex(&cfg.secret, 64);
        let has_ed25519_vault = vault_opt.is_some();
        if !is_valid_watcher_id(&cfg.watcher_id)
            || (!has_ed25519_vault && !has_legacy_secret)
            || !is_valid_hex(&cfg.cap, 32)
            || (!cfg.friend_tag.is_empty()
                && !is_valid_hex(&cfg.friend_tag, 6)
                && !is_valid_hex(&cfg.friend_tag, 32))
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
        let mut quota_limited = false;
        emit_presence_status(&app, "connecting");
        match crate::cloud_sync::connect_ws_nodelay(&ws_url, ws_config).await {
            Err(crate::cloud_sync::CloudSessionExit::QuotaExceeded { .. }) => {
                quota_limited = true;
            }
            Err(crate::cloud_sync::CloudSessionExit::FatalAuth { .. }) => {
                auth_restricted = true;
                backoff_secs = backoff_secs.max(300);
            }
            Err(_) => {}
            Ok(stream) => {
                let (mut ws_tx, mut ws_rx) = stream.split();

                // Read initial server challenge (Ed25519 challenge-response handshake).
                let mut challenge_opt: Option<(String, u64)> = None;
                if let Ok(Some(Ok(Message::Text(first_txt)))) =
                    tokio::time::timeout(PRESENCE_CHALLENGE_TIMEOUT, ws_rx.next()).await
                {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&first_txt) {
                        if val.get("type").and_then(|v| v.as_str()) == Some("challenge") {
                            let nonce = val
                                .get("nonce")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .trim()
                                .to_ascii_lowercase();
                            let issued_at =
                                val.get("issuedAt").and_then(|v| v.as_u64()).unwrap_or(0);
                            if is_valid_hex(&nonce, 32) && issued_at > 0 {
                                challenge_opt = Some((nonce, issued_at));
                            }
                        }
                    }
                }

                let device_id = load_or_create_device_id();
                let mut hello = serde_json::json!({
                    "type": "hello",
                    "cap": cfg.cap,
                    "friendTag": cfg.friend_tag,
                    "watcherId": cfg.watcher_id,
                    "deviceId": device_id,
                    "username": cfg.username,
                    "avatarId": cfg.avatar_id,
                    "inRoom": cfg.in_room,
                    "invisible": cfg.invisible,
                    "mediaLabel": cfg.media_label,
                    "availability": cfg.availability,
                    "customStatus": cfg.custom_status,
                });

                let mut handshake_ready = false;
                if let (Some(ref vault), Some((ref nonce, issued_at))) =
                    (&vault_opt, &challenge_opt)
                {
                    if let Ok(seed) = decode_hex_fixed::<32>(&vault.ed25519_seed_hex) {
                        let msg = format!(
                            "epilod-presence-auth-v1:{}:{}:{}",
                            vault.watcher_id, nonce, issued_at
                        );
                        let (pubkey, sig) = ed25519_sign(&seed, msg.as_bytes());
                        if let Some(obj) = hello.as_object_mut() {
                            obj.insert(
                                "pubkey".to_string(),
                                serde_json::json!(encode_hex(&pubkey)),
                            );
                            obj.insert(
                                "signature".to_string(),
                                serde_json::json!(encode_hex(&sig)),
                            );
                            obj.insert("nonce".to_string(), serde_json::json!(nonce));
                            if !vault.legacy_secret_hex.is_empty() {
                                obj.insert(
                                    "secret".to_string(),
                                    serde_json::json!(vault.legacy_secret_hex),
                                );
                            }
                        }
                        handshake_ready = true;
                    }
                } else if has_legacy_secret {
                    if let Some(obj) = hello.as_object_mut() {
                        obj.insert("secret".to_string(), serde_json::json!(cfg.secret));
                    }
                    handshake_ready = true;
                }

                if handshake_ready
                    && send_ws_bounded(&mut ws_tx, Message::Text(hello.to_string()))
                        .await
                        .is_ok()
                {
                    let mut ping_tick = tokio::time::interval(PRESENCE_PING_INTERVAL);
                    ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                    ping_tick.tick().await;
                    let mut watchdog_tick = tokio::time::interval(Duration::from_secs(2));
                    watchdog_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                    watchdog_tick.tick().await;

                    let mut pending_replies: HashMap<
                        String,
                        oneshot::Sender<PresenceInviteResult>,
                    > = HashMap::new();
                    let mut pending_rpc: HashMap<
                        String,
                        oneshot::Sender<Result<serde_json::Value, String>>,
                    > = HashMap::new();
                    let mut awaiting_pong_since: Option<Instant> = None;
                    let mut conn_cfg = cfg;

                    loop {
                        tokio::select! {
                            _ = ping_tick.tick() => {
                                if awaiting_pong_since.is_none() {
                                    awaiting_pong_since = Some(Instant::now());
                                }
                                if send_ws_bounded(&mut ws_tx, Message::Text("ping".to_string())).await.is_err() {
                                    break;
                                }
                            }
                            _ = watchdog_tick.tick() => {
                                if awaiting_pong_since.is_some_and(|s| s.elapsed() >= PRESENCE_PONG_DEADLINE) {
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
                                            || next.availability != conn_cfg.availability
                                            || next.custom_status != conn_cfg.custom_status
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
                                                "availability": conn_cfg.availability,
                                                "customStatus": conn_cfg.custom_status,
                                                "username": conn_cfg.username,
                                                "avatarId": conn_cfg.avatar_id,
                                            });
                                            if send_ws_bounded(&mut ws_tx, Message::Text(msg.to_string())).await.is_err() {
                                                break;
                                            }
                                        }
                                    }
                                    Some(PresenceCmd::SetState { in_room, invisible, media_label, availability, custom_status, username, avatar_id }) => {
                                        let next_invisible = invisible.unwrap_or(conn_cfg.invisible);
                                        let next_media = media_label.unwrap_or_else(|| conn_cfg.media_label.clone());
                                        let next_availability = availability.unwrap_or_else(|| conn_cfg.availability.clone());
                                        let next_custom_status = custom_status.unwrap_or_else(|| conn_cfg.custom_status.clone());
                                        let next_user = username.unwrap_or_else(|| conn_cfg.username.clone());
                                        let next_av = avatar_id.unwrap_or_else(|| conn_cfg.avatar_id.clone());
                                        if conn_cfg.in_room != in_room
                                            || conn_cfg.invisible != next_invisible
                                            || conn_cfg.media_label != next_media
                                            || conn_cfg.availability != next_availability
                                            || conn_cfg.custom_status != next_custom_status
                                            || conn_cfg.username != next_user
                                            || conn_cfg.avatar_id != next_av
                                        {
                                            conn_cfg.in_room = in_room;
                                            conn_cfg.invisible = next_invisible;
                                            conn_cfg.media_label = next_media;
                                            conn_cfg.availability = next_availability;
                                            conn_cfg.custom_status = next_custom_status;
                                            conn_cfg.username = next_user;
                                            conn_cfg.avatar_id = next_av;
                                            current_cfg = Some(conn_cfg.clone());
                                            let msg = serde_json::json!({
                                                "type": "state",
                                                "inRoom": conn_cfg.in_room,
                                                "invisible": conn_cfg.invisible,
                                                "mediaLabel": conn_cfg.media_label,
                                                "availability": conn_cfg.availability,
                                                "customStatus": conn_cfg.custom_status,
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
                                    Some(PresenceCmd::WakeReconnect) => {}
                                }
                            }
                            incoming = ws_rx.next() => {
                                match incoming {
                                    None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                                    Some(Ok(Message::Text(txt))) => {
                                        awaiting_pong_since = None;
                                        if txt == "pong" {
                                            continue;
                                        }
                                        let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) else {
                                            continue;
                                        };
                                        if val.get("type").and_then(|v| v.as_str()) == Some("ready") {
                                            clear_legacy_secret_in_vault();
                                            backoff_secs = 2;
                                            admin_restricted = false;
                                            auth_restricted = false;
                                            // The live server's `hello` handler ignores availability & customStatus,
                                            // so replay a `state` frame immediately after `ready` when non-default.
                                            if conn_cfg.availability != "online" || !conn_cfg.custom_status.is_empty() {
                                                let msg = serde_json::json!({
                                                    "type": "state",
                                                    "inRoom": conn_cfg.in_room,
                                                    "invisible": conn_cfg.invisible,
                                                    "mediaLabel": conn_cfg.media_label,
                                                    "availability": conn_cfg.availability,
                                                    "customStatus": conn_cfg.custom_status,
                                                    "username": conn_cfg.username,
                                                    "avatarId": conn_cfg.avatar_id,
                                                });
                                                if send_ws_bounded(&mut ws_tx, Message::Text(msg.to_string())).await.is_err() {
                                                    break;
                                                }
                                            }
                                        }
                                        if val.get("type").and_then(|v| v.as_str()) == Some("adminRestriction") {
                                            admin_restricted = true;
                                            backoff_secs = 300;
                                        }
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
                                        handle_incoming_presence_message(
                                            &app,
                                            &val,
                                            &muted,
                                            &dm_muted,
                                            &notif_prefs,
                                            &notif_prefs_synced,
                                            &trusted_friends,
                                        );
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
        }

        if reconnect_now {
            backoff_secs = 2;
            continue;
        }

        emit_presence_status(&app, "offline");
        let hard_restricted = quota_limited || admin_restricted || auth_restricted;
        let base_wait = if hard_restricted {
            backoff_secs.max(if quota_limited { 10 } else { 300 })
        } else {
            backoff_secs
        };
        let wait = jittered_backoff_duration(base_wait);
        let max_backoff = if auth_restricted {
            900
        } else if admin_restricted {
            600
        } else if quota_limited {
            120
        } else {
            30
        };
        backoff_secs = (backoff_secs * 2).min(max_backoff);
        let sleep = tokio::time::sleep(wait);
        tokio::pin!(sleep);
        loop {
            tokio::select! {
                _ = &mut sleep => break,
                cmd = rx.recv() => {
                    match cmd {
                        None => return,
                        Some(PresenceCmd::Configure(next)) => {
                            let identity_changed = current_cfg
                                .as_ref()
                                .is_none_or(|c| c.watcher_id != next.watcher_id || c.endpoint != next.endpoint);
                            current_cfg = Some(next);
                            if identity_changed {
                                auth_restricted = false;
                                admin_restricted = false;
                            }
                            if !quota_limited && !admin_restricted && !auth_restricted {
                                backoff_secs = 2;
                                break;
                            }
                        }
                        Some(PresenceCmd::SetState { in_room, media_label, availability, custom_status, username, avatar_id, invisible }) => {
                            if let Some(ref mut cfg_mut) = current_cfg {
                                cfg_mut.in_room = in_room;
                                if let Some(m) = media_label { cfg_mut.media_label = m; }
                                if let Some(av) = availability { cfg_mut.availability = av; }
                                if let Some(cs) = custom_status { cfg_mut.custom_status = cs; }
                                if let Some(u) = username { cfg_mut.username = u; }
                                if let Some(a) = avatar_id { cfg_mut.avatar_id = a; }
                                if let Some(inv) = invisible { cfg_mut.invisible = inv; }
                            }
                        }
                        Some(PresenceCmd::Ephemeral { .. }) => {}
                        Some(PresenceCmd::WakeReconnect) => {
                            if !hard_restricted {
                                backoff_secs = 2;
                                break;
                            }
                        }
                        Some(PresenceCmd::SendInvite { reply, .. }) => {
                            let _ = reply.send(PresenceInviteResult {
                                delivered: false,
                                reason: Some("offline".to_string()),
                            });
                            if !hard_restricted {
                                backoff_secs = 2;
                                break;
                            }
                        }
                        Some(PresenceCmd::Rpc { reply, .. }) => {
                            let _ = reply.send(Err("Presence channel is offline".to_string()));
                            if !hard_restricted {
                                backoff_secs = 2;
                                break;
                            }
                        }
                    }
                }
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedPayloadDto {
    pub watcher_id: String,
    pub pubkey_hex: String,
    pub sig_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudVaultExportDto {
    pub watcher_id: String,
    pub encrypted_vault_json: String,
}

const ALLOWED_SIGNING_DOMAINS: &[&str] = &[
    "epilod-squad-v1:",
    "epilod-oauth-v1:",
    "epilod-dm-ecdh-v2:",
    "epilod-room-wc-v1:",
];

pub fn sign_domain_payload_with_vault(
    vault: &VaultWatcherIdentity,
    payload: &str,
) -> Result<SignedPayloadDto, String> {
    if payload.is_empty()
        || payload.len() > 1024
        || !ALLOWED_SIGNING_DOMAINS
            .iter()
            .any(|prefix| payload.starts_with(prefix))
    {
        return Err("Unsupported signing domain prefix.".to_string());
    }
    let seed = decode_hex_fixed::<32>(&vault.ed25519_seed_hex)
        .map_err(|_| "Invalid local Ed25519 seed.".to_string())?;
    let (pk, sig) = ed25519_sign(&seed, payload.as_bytes());
    Ok(SignedPayloadDto {
        watcher_id: vault.watcher_id.clone(),
        pubkey_hex: encode_hex(&pk),
        sig_hex: encode_hex(&sig),
    })
}

pub fn sign_domain_payload(payload: &str) -> Result<SignedPayloadDto, String> {
    let vault = read_vault_identity()
        .ok_or_else(|| "Local watcher identity is not initialized.".to_string())?;
    sign_domain_payload_with_vault(&vault, payload)
}

pub fn export_encrypted_cloud_vault_with_vault(
    vault: &VaultWatcherIdentity,
    passphrase: &str,
    app_version: &str,
) -> Result<CloudVaultExportDto, String> {
    let clean_pass = passphrase.trim();
    if clean_pass.len() < 6 {
        return Err("Recovery passphrase must be at least 6 characters.".to_string());
    }
    validate_vault_identity(vault)?;
    let vault_json = serde_json::to_string(vault)
        .map_err(|_| "Failed serializing watcher vault.".to_string())?;
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let encrypted = epilod_core::backup_crypto::encrypt_backup_json(
        &vault_json,
        clean_pass,
        app_version,
        now_secs,
    )?;
    Ok(CloudVaultExportDto {
        watcher_id: vault.watcher_id.clone(),
        encrypted_vault_json: encrypted,
    })
}

pub fn export_encrypted_cloud_vault(
    passphrase: &str,
    app_version: &str,
) -> Result<CloudVaultExportDto, String> {
    let vault = read_vault_identity()
        .ok_or_else(|| "Local watcher identity is not initialized.".to_string())?;
    export_encrypted_cloud_vault_with_vault(&vault, passphrase, app_version)
}

pub fn parse_encrypted_cloud_vault_to_dto(
    encrypted_vault_json: &str,
    passphrase: &str,
) -> Result<VaultWatcherIdentity, String> {
    let clean_pass = passphrase.trim();
    if clean_pass.is_empty() {
        return Err("Recovery passphrase cannot be empty.".to_string());
    }
    let plain_json =
        epilod_core::backup_crypto::decrypt_backup_json(encrypted_vault_json, clean_pass)?;
    let vault: VaultWatcherIdentity = serde_json::from_str(&plain_json)
        .map_err(|_| "Decrypted cloud vault payload is malformed.".to_string())?;
    validate_vault_identity(&vault)?;
    Ok(vault)
}

static PRE_RESTORE_VAULT_SLOT: std::sync::Mutex<Option<VaultWatcherIdentity>> =
    std::sync::Mutex::new(None);

pub fn validate_encrypted_cloud_vault(
    encrypted_vault_json: &str,
    passphrase: &str,
) -> Result<PublicIdentityDto, String> {
    let vault = parse_encrypted_cloud_vault_to_dto(encrypted_vault_json, passphrase)?;
    Ok(PublicIdentityDto::from(&vault))
}

pub fn restore_encrypted_cloud_vault(
    encrypted_vault_json: &str,
    passphrase: &str,
) -> Result<PublicIdentityDto, String> {
    let vault = parse_encrypted_cloud_vault_to_dto(encrypted_vault_json, passphrase)?;
    if let Some(prev) = read_vault_identity() {
        if let Ok(mut guard) = PRE_RESTORE_VAULT_SLOT.lock() {
            *guard = Some(prev);
        }
    }
    write_vault_identity(&vault)?;
    Ok(PublicIdentityDto::from(&vault))
}

pub fn rollback_vault_restore() -> Result<bool, String> {
    let prev = PRE_RESTORE_VAULT_SLOT
        .lock()
        .map_err(|_| "Vault rollback lock poisoned.".to_string())?
        .take();
    if let Some(vault) = prev {
        write_vault_identity(&vault)?;
        return Ok(true);
    }
    Ok(false)
}

pub fn commit_vault_restore() {
    if let Ok(mut guard) = PRE_RESTORE_VAULT_SLOT.lock() {
        *guard = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_valid_vault(watcher_id: &str, seed_byte: u8) -> VaultWatcherIdentity {
        let seed = [seed_byte; 32];
        let pubkey = ed25519_public_key_from_seed(&seed);
        VaultWatcherIdentity {
            watcher_id: watcher_id.to_string(),
            ed25519_seed_hex: encode_hex(&seed),
            pubkey_hex: encode_hex(&pubkey),
            invite_cap: "a".repeat(32),
            friend_tag: "b".repeat(32),
            legacy_secret_hex: String::new(),
        }
    }

    #[test]
    fn atomic_vault_restore_preserves_existing_identity_on_all_failures() {
        let dir = std::env::temp_dir().join(format!("epilod_vault_test_{}", random_hex(6)));
        std::fs::create_dir_all(&dir).unwrap();
        let vault_path = dir.join("identity.v2.dpapi");

        let original = make_valid_vault("w_111111111111111111111111", 0x11);
        write_vault_identity_to_path(&vault_path, &original).expect("write original");
        assert_eq!(
            read_vault_identity_from_path(&vault_path)
                .unwrap()
                .watcher_id,
            original.watcher_id
        );

        // 1. Missing/invalid identity fields or mismatched pubkey rejected before I/O
        let mut bad_vault = make_valid_vault("w_222222222222222222222222", 0x22);
        bad_vault.pubkey_hex = "0".repeat(64);
        assert!(write_vault_identity_to_path(&vault_path, &bad_vault).is_err());
        assert_eq!(
            read_vault_identity_from_path(&vault_path)
                .unwrap()
                .watcher_id,
            original.watcher_id
        );

        // 2. Failure during temporary vault creation preserves original
        let replacement = make_valid_vault("w_333333333333333333333333", 0x33);
        let res_tmp_fail = write_vault_identity_to_path_with_hooks(
            &vault_path,
            &replacement,
            |_| Err("simulated tmp creation failure".to_string()),
            |_| Ok(()),
        );
        assert!(res_tmp_fail.is_err());
        assert_eq!(
            read_vault_identity_from_path(&vault_path)
                .unwrap()
                .watcher_id,
            original.watcher_id
        );

        // 3. Failure during final commit preserves original and removes .dpapi.tmp
        let res_commit_fail = write_vault_identity_to_path_with_hooks(
            &vault_path,
            &replacement,
            |_| Ok(()),
            |_| Err("simulated commit failure".to_string()),
        );
        assert!(res_commit_fail.is_err());
        assert!(!vault_path.with_extension("dpapi.tmp").exists());
        assert_eq!(
            read_vault_identity_from_path(&vault_path)
                .unwrap()
                .watcher_id,
            original.watcher_id
        );

        // 4. Simulated interruption leaving stale .dpapi.tmp recovers cleanly without losing original
        std::fs::write(
            vault_path.with_extension("dpapi.tmp"),
            "partial-corrupt-tmp",
        )
        .unwrap();
        let recovered = read_vault_identity_from_path(&vault_path).expect("recover original");
        assert_eq!(recovered.watcher_id, original.watcher_id);
        assert!(!vault_path.with_extension("dpapi.tmp").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn trusted_friend_parser_accepts_w_watcher_id_with_pubkey_and_rejects_key_swap() {
        let pk_a = [0x42u8; 32];
        let pk_b = [0x99u8; 32];
        let wid_a = "w_0123456789abcdef01234567";
        let wid_b = "w_fedcba9876543210fedcba98";
        let entry = serde_json::json!({
            "watcherId": wid_a,
            "username": "FriendAlice",
            "pubkey": encode_hex(&pk_a),
        });
        let tf = parse_trusted_friend_entry(&entry).expect("valid w_ friend");
        assert_eq!(tf.username, "friendalice");
        assert_eq!(tf.watcher_id, wid_a);
        assert_eq!(tf.ed25519_pubkey, Some(pk_a));
        assert!(tf.ed25519_prefix.is_none());

        let mut store = TrustedFriendsStore::default();
        upsert_trusted_friend(&mut store, tf);

        // Second friend with IDENTICAL display username must NOT overwrite the first!
        let dup_entry = serde_json::json!({
            "watcherId": wid_b,
            "username": "FriendAlice",
            "pubkey": encode_hex(&pk_b),
        });
        let tf_dup = parse_trusted_friend_entry(&dup_entry).unwrap();
        upsert_trusted_friend(&mut store, tf_dup);
        assert_eq!(store.by_watcher_id.len(), 2);
        assert_eq!(
            store.by_watcher_id.get(wid_a).unwrap().ed25519_pubkey,
            Some(pk_a)
        );
        assert_eq!(
            store.by_watcher_id.get(wid_b).unwrap().ed25519_pubkey,
            Some(pk_b)
        );

        // Silent key replacement for the same watcherId must be rejected
        let swap_entry = serde_json::json!({
            "watcherId": wid_a,
            "username": "FriendAlice",
            "pubkey": encode_hex(&pk_b),
        });
        let tf_swap = parse_trusted_friend_entry(&swap_entry).unwrap();
        upsert_trusted_friend(&mut store, tf_swap);
        assert_eq!(
            store.by_watcher_id.get(wid_a).unwrap().ed25519_pubkey,
            Some(pk_a)
        );

        // Partial presence update without pubkey preserves existing pubkey and updates username
        let rename_entry = serde_json::json!({
            "watcherId": wid_a,
            "username": "FriendAliceRenamed",
        });
        let tf_rename = parse_trusted_friend_entry(&rename_entry).unwrap();
        upsert_trusted_friend(&mut store, tf_rename);
        assert_eq!(
            store.by_watcher_id.get(wid_a).unwrap().username,
            "friendalicerenamed"
        );
        assert_eq!(
            store.by_watcher_id.get(wid_a).unwrap().ed25519_pubkey,
            Some(pk_a)
        );

        // Invalid watcherId rejected
        let bad_id = serde_json::json!({
            "watcherId": "bad_id",
            "username": "Mallory",
            "pubkey": encode_hex(&pk_b),
        });
        assert!(parse_trusted_friend_entry(&bad_id).is_none());
    }

    #[test]
    fn net07_jittered_backoff_duration_stays_within_bounds() {
        for base in [2u64, 4, 8, 16, 30, 120] {
            let d = jittered_backoff_duration(base);
            assert!(d >= Duration::from_millis(base * 750));
            assert!(d <= Duration::from_millis(base * 1250));
        }
    }

    #[test]
    fn net10_wake_reconnect_enqueues_without_panicking_when_handle_idle() {
        let handle = PresenceHandle::new();
        handle.wake_reconnect();
        let (tx, mut rx) = mpsc::unbounded_channel();
        {
            let mut guard = handle.tx.lock().unwrap();
            *guard = Some(tx);
        }
        handle.wake_reconnect();
        assert!(matches!(rx.try_recv(), Ok(PresenceCmd::WakeReconnect)));
    }

    #[test]
    fn legacy_v032_dpapi_encrypted_secret_migrates_without_losing_identity() {
        let dir =
            std::env::temp_dir().join(format!("epilod-presence-migrate-test-{}", random_hex(8)));
        let path = dir.join("identity.v2.dpapi");
        let legacy_id = "w_112233445566778899aabbcc";
        let legacy_secret = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
        let legacy_cap = "00112233445566778899aabbccddeeff";
        let legacy_tag = "a1b2c3";
        let encrypted_secret = crate::media_library::dpapi_protect_secret(legacy_secret)
            .expect("dpapi_protect_secret");

        // Simulate JS failing to decrypt legacy_secret (passes None) while forwarding legacy_encrypted_secret
        let dto = load_or_create_dpapi_identity_at_path(
            &path,
            Some(legacy_id.to_string()),
            None,
            Some(encrypted_secret),
            Some(legacy_cap.to_string()),
            Some(legacy_tag.to_string()),
        )
        .expect("migrate legacy identity");

        assert_eq!(dto.watcher_id, legacy_id);
        assert_eq!(dto.invite_cap, legacy_cap);
        assert_eq!(dto.friend_tag, legacy_tag);
        assert!(dto.has_legacy_secret);

        let stored = read_vault_identity_from_path(&path).expect("read migrated vault");
        assert_eq!(stored.watcher_id, legacy_id);
        assert_eq!(stored.legacy_secret_hex, legacy_secret);

        // Subsequent launch without legacy args preserves the migrated vault
        let dto2 = load_or_create_dpapi_identity_at_path(&path, None, None, None, None, None)
            .expect("reload migrated vault");
        assert_eq!(dto2.watcher_id, legacy_id);
        assert_eq!(dto2.pubkey_hex, dto.pubkey_hex);
        assert_eq!(dto2.friend_tag, legacy_tag);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn native_toast_gating_respects_master_windows_and_category_flags() {
        let prefs = Arc::new(std::sync::RwLock::new(PresenceNotificationPrefs::default()));
        let synced = Arc::new(AtomicBool::new(false));

        // Before preferences are synced from frontend, native toasts must fail closed
        assert!(!should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::DirectMessage
        ));
        assert!(!should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::FriendRequest
        ));
        assert!(!should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::PartyInvite
        ));

        // Once synced, defaults allow all categories
        synced.store(true, Ordering::Release);
        assert!(should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::DirectMessage
        ));
        assert!(should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::FriendRequest
        ));
        assert!(should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::PartyInvite
        ));

        // Master switch off suppresses all native toast categories
        {
            let mut g = prefs.write().unwrap();
            g.enabled = false;
        }
        assert!(!should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::DirectMessage
        ));
        assert!(!should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::FriendRequest
        ));
        assert!(!should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::PartyInvite
        ));

        // Re-enable master, disable Windows Desktop channel
        {
            let mut g = prefs.write().unwrap();
            g.enabled = true;
            g.windows_desktop = false;
        }
        assert!(!should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::DirectMessage
        ));
        assert!(!should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::PartyInvite
        ));

        // Re-enable Windows Desktop, disable only party_invites
        {
            let mut g = prefs.write().unwrap();
            g.windows_desktop = true;
            g.party_invites = false;
        }
        assert!(should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::DirectMessage
        ));
        assert!(should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::FriendRequest
        ));
        assert!(!should_show_native_toast(
            &prefs,
            &synced,
            NativeToastCategory::PartyInvite
        ));
    }

    #[test]
    fn native_toast_startup_sync_and_independent_friend_requests() {
        let handle = PresenceHandle::new();
        // Fresh handle starts unsynced -> blocks all categories safely even though default struct has true
        assert!(!should_show_native_toast(
            &handle.notif_prefs,
            &handle.notif_prefs_synced,
            NativeToastCategory::DirectMessage
        ));
        assert!(!should_show_native_toast(
            &handle.notif_prefs,
            &handle.notif_prefs_synced,
            NativeToastCategory::FriendRequest
        ));
        assert!(!should_show_native_toast(
            &handle.notif_prefs,
            &handle.notif_prefs_synced,
            NativeToastCategory::PartyInvite
        ));

        // Apply prefs with Direct Messages OFF, Friend Requests ON, Party Invites ON
        handle.set_notification_prefs(PresenceNotificationPrefs {
            enabled: true,
            windows_desktop: true,
            direct_messages: false,
            friend_requests: true,
            party_invites: true,
            hide_message_preview: false,
        });
        assert!(!should_show_native_toast(
            &handle.notif_prefs,
            &handle.notif_prefs_synced,
            NativeToastCategory::DirectMessage
        ));
        assert!(should_show_native_toast(
            &handle.notif_prefs,
            &handle.notif_prefs_synced,
            NativeToastCategory::FriendRequest
        ));
        assert!(should_show_native_toast(
            &handle.notif_prefs,
            &handle.notif_prefs_synced,
            NativeToastCategory::PartyInvite
        ));
    }

    #[test]
    fn dpapi_vault_upgrade_and_corrupt_read_never_overwrites_identity() {
        let dir = std::env::temp_dir().join(format!(
            "epilod_identity_upgrade_test_{}_{}",
            std::process::id(),
            random_hex(6)
        ));
        std::fs::create_dir_all(&dir).expect("create test dir");
        let vault_path = dir.join("identity.v2.dpapi");

        // 1. Fresh install creates persistent vault identity
        let first =
            load_or_create_dpapi_identity_at_path(&vault_path, None, None, None, None, None)
                .expect("initial vault create");
        let original_bytes = std::fs::read(&vault_path).expect("read original vault bytes");

        // 2. Repeated startups / simulated installer upgrade relaunches preserve exact identity & tag
        for _ in 0..3 {
            let next =
                load_or_create_dpapi_identity_at_path(&vault_path, None, None, None, None, None)
                    .expect("reload existing vault");
            assert_eq!(next.watcher_id, first.watcher_id);
            assert_eq!(next.pubkey_hex, first.pubkey_hex);
            assert_eq!(next.invite_cap, first.invite_cap);
            assert_eq!(next.friend_tag, first.friend_tag);
        }

        // 3. Corrupted / unreadable existing vault MUST fail safely and NEVER overwrite with a new identity
        std::fs::write(&vault_path, b"corrupted-or-unreadable-vault").expect("write corrupt bytes");
        let err = load_or_create_dpapi_identity_at_path(&vault_path, None, None, None, None, None)
            .expect_err("corrupt existing vault must not silently regenerate");
        assert!(
            err.contains("decrypt") || err.contains("corrupt") || err.contains("read"),
            "unexpected error: {err}"
        );
        assert_eq!(
            std::fs::read(&vault_path).expect("vault file must remain untouched"),
            b"corrupted-or-unreadable-vault"
        );

        // 4. Restoring original vault file recovers the exact original identity
        std::fs::write(&vault_path, &original_bytes).expect("restore original vault bytes");
        let restored =
            load_or_create_dpapi_identity_at_path(&vault_path, None, None, None, None, None)
                .expect("restore original identity");
        assert_eq!(restored.watcher_id, first.watcher_id);
        assert_eq!(restored.friend_tag, first.friend_tag);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cloud_vault_export_encrypts_seed_and_domain_signing_enforces_prefixes() {
        let seed = [0x42u8; 32];
        let pk = ed25519_public_key_from_seed(&seed);
        let vault = VaultWatcherIdentity {
            watcher_id: "w_0123456789abcdef01234567".to_string(),
            ed25519_seed_hex: encode_hex(&seed),
            pubkey_hex: encode_hex(&pk),
            invite_cap: "ab".repeat(16),
            friend_tag: "123456".to_string(),
            legacy_secret_hex: String::new(),
        };

        let exported = export_encrypted_cloud_vault_with_vault(&vault, "secret-pass-2026", "0.4.3")
            .expect("export encrypted vault");
        assert!(!exported
            .encrypted_vault_json
            .contains(&vault.ed25519_seed_hex));
        assert!(
            parse_encrypted_cloud_vault_to_dto(&exported.encrypted_vault_json, "wrong-pass")
                .is_err()
        );
        let decrypted =
            parse_encrypted_cloud_vault_to_dto(&exported.encrypted_vault_json, "secret-pass-2026")
                .expect("decrypt with right passphrase");
        assert_eq!(decrypted.watcher_id, vault.watcher_id);
        assert_eq!(decrypted.ed25519_seed_hex, vault.ed25519_seed_hex);

        // Domain signing rejects arbitrary prefixes
        assert!(sign_domain_payload_with_vault(&vault, "arbitrary:evil").is_err());
        let signed = sign_domain_payload_with_vault(
            &vault,
            "epilod-squad-v1:create:sq_1:w_0123456789abcdef01234567:100",
        )
        .expect("sign allowed squad prefix");
        assert_eq!(signed.pubkey_hex, vault.pubkey_hex);
        assert_eq!(signed.sig_hex.len(), 128);

        // Read-only cloud vault validation succeeds for right passphrase and fails for wrong passphrase
        assert!(validate_encrypted_cloud_vault(&exported.encrypted_vault_json, "wrong").is_err());
        let pub_dto =
            validate_encrypted_cloud_vault(&exported.encrypted_vault_json, "secret-pass-2026")
                .expect("validate read-only");
        assert_eq!(pub_dto.watcher_id, vault.watcher_id);
    }

    #[test]
    fn forwarded_presence_events_include_close_friend_and_ecdh_sync() {
        assert!(is_forwarded_presence_event("friendCloseFriend"));
        assert!(is_forwarded_presence_event("selfCloseFriendSync"));
        assert!(is_forwarded_presence_event("sharedWatchlistUpdated"));
        assert!(is_forwarded_presence_event("dmEcdhKey"));
        assert!(is_forwarded_presence_event("friendPresence"));
        assert!(!is_forwarded_presence_event("pong"));
        assert!(!is_forwarded_presence_event("unknown"));
    }
}
