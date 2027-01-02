//! Lightweight RFC 5766 TURN client (UDP :3478 & TLS :443) for Epilod Party.
//!
//! Uses RFC 5389 STUN framing, long-term credential auth (MD5(user:realm:pass) + HMAC-SHA1
//! MESSAGE-INTEGRITY), ChannelBind + 4-byte ChannelData framing, and clean Refresh(0) teardown.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio::sync::mpsc;

const STUN_MAGIC_COOKIE: u32 = 0x2112_A442;

// STUN / TURN message types
const MSG_ALLOCATE_REQ: u16 = 0x0003;
const MSG_ALLOCATE_OK: u16 = 0x0103;
const MSG_ALLOCATE_ERR: u16 = 0x0113;

const MSG_REFRESH_REQ: u16 = 0x0004;
const MSG_REFRESH_OK: u16 = 0x0104;

const MSG_CREATE_PERM_REQ: u16 = 0x0008;

const MSG_CHANNEL_BIND_REQ: u16 = 0x0009;
const MSG_CHANNEL_BIND_OK: u16 = 0x0109;
const MSG_CHANNEL_BIND_ERR: u16 = 0x0119;

const MSG_DATA_IND: u16 = 0x0017;

// STUN / TURN attribute types
const ATTR_USERNAME: u16 = 0x0006;
const ATTR_MESSAGE_INTEGRITY: u16 = 0x0008;
const ATTR_ERROR_CODE: u16 = 0x0009;
const ATTR_CHANNEL_NUMBER: u16 = 0x000C;
const ATTR_LIFETIME: u16 = 0x000D;
const ATTR_XOR_PEER_ADDRESS: u16 = 0x0012;
const ATTR_DATA: u16 = 0x0013;
const ATTR_REALM: u16 = 0x0014;
const ATTR_NONCE: u16 = 0x0015;
const ATTR_XOR_RELAYED_ADDRESS: u16 = 0x0016;
const ATTR_REQUESTED_TRANSPORT: u16 = 0x0019;

const PROTO_UDP: u8 = 17;

#[derive(Debug, Clone)]
pub struct TurnCredentials {
    pub username: String,
    pub credential: String,
    pub urls: Vec<String>,
    pub fetched_at: Instant,
    pub ttl_secs: u64,
}

impl TurnCredentials {
    pub fn is_fresh(&self) -> bool {
        self.fetched_at.elapsed().as_secs() < self.ttl_secs.saturating_sub(300)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnTransportMode {
    Udp,
    Tls,
}

#[derive(Debug)]
pub enum TurnTransportSink {
    Udp {
        sock: Arc<UdpSocket>,
        server_addr: SocketAddr,
    },
    Tls {
        tx: mpsc::Sender<Vec<u8>>,
    },
}

impl TurnTransportSink {
    pub async fn send_packet(&self, packet: &[u8]) -> Result<(), String> {
        match self {
            TurnTransportSink::Udp { sock, server_addr } => sock
                .send_to(packet, *server_addr)
                .await
                .map(|_| ())
                .map_err(|e| format!("TURN UDP send failed: {e}")),
            TurnTransportSink::Tls { tx } => tx
                .try_send(packet.to_vec())
                .map_err(|_| "TURN TLS tx queue full or closed".to_string()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct PendingChannelBind {
    pub peer_addr: SocketAddr,
    pub channel: u16,
    pub tx_id: [u8; 12],
    pub sent_at: Instant,
    pub attempts: u8,
}

#[derive(Debug, Clone)]
pub struct ChannelBindReply {
    pub tx_id: [u8; 12],
    pub error_code: Option<u16>,
    pub nonce: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChannelBindStatus {
    Confirmed(u16),
    Pending,
}

pub const CHANNEL_BIND_RETRY_INTERVAL: Duration = Duration::from_millis(1500);
pub const CHANNEL_BIND_MAX_ATTEMPTS: u8 = 3;
pub const CHANNEL_BIND_FAILURE_COOLDOWN: Duration = Duration::from_secs(12);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TurnUdpHealth {
    Healthy,
    Dead,
}

pub struct TurnAllocation {
    pub mode: TurnTransportMode,
    pub server_addr: SocketAddr,
    pub relayed_addr: SocketAddr,
    pub username: String,
    pub credential: String,
    pub realm: String,
    pub nonce: String,
    pub sink: TurnTransportSink,
    pub lifetime_secs: u32,
    pub last_refresh_at: Instant,
    /// Separate timer for periodic `ChannelBind` refreshes so UDP health probes never starve them.
    pub last_bindings_refresh_at: Instant,
    /// ONLY confirmed (0x0109 ChannelBind Success) peer -> channel mappings.
    pub peer_channels: HashMap<SocketAddr, u16>,
    /// ONLY confirmed channel -> peer mappings.
    pub channel_peers: HashMap<u16, SocketAddr>,
    /// Stable per-peer channel number assigned for the lifetime of this allocation (RFC 5766 §11.2).
    /// Reusing the same channel across `438 Stale Nonce` rotations and re-binds avoids `400 Bad Request`.
    pub assigned_channels: HashMap<SocketAddr, u16>,
    /// Unconfirmed ChannelBind requests awaiting 0x0109 matching `tx_id`.
    pub pending_binds: HashMap<SocketAddr, PendingChannelBind>,
    /// Peers whose ChannelBind exhausted retries on this allocation (with failure timestamp for cooldown).
    pub failed_binds: HashMap<SocketAddr, Instant>,
    /// Set whenever a ChannelBind exhausts retries or errors out fatally on this allocation.
    pub recent_bind_failure: bool,
    pub(crate) next_channel: u16,
    /// Incoming ChannelData / DataIndications (TLS reader task or dedicated UDP reader task).
    pub tls_rx: Option<mpsc::Receiver<(SocketAddr, Vec<u8>)>>,
    /// Fresh NONCE values from `438 Stale Nonce` replies, so refresh/bind never silently die.
    pub nonce_rx: Option<mpsc::Receiver<String>>,
    /// Authenticated ChannelBind Success/Error replies matched by STUN transaction ID.
    pub bind_reply_rx: Option<mpsc::Receiver<ChannelBindReply>>,
    /// Set when a 438 Stale Nonce rotation occurred and a Refresh(600) should be issued.
    pub needs_refresh_after_nonce: bool,
    pub created_at: Instant,
    /// Authenticated Refresh(600) Success (0x0104) transaction IDs for UDP liveness probing.
    pub refresh_ok_rx: Option<mpsc::Receiver<[u8; 12]>>,
    pub last_server_activity_at: Instant,
    pub pending_health_probe: Option<([u8; 12], Instant)>,
    pub health_misses: u8,
}

impl TurnAllocation {
    #[cfg(test)]
    pub fn new_for_test(
        server_addr: SocketAddr,
        relayed_addr: SocketAddr,
        peer_addr: SocketAddr,
        channel: u16,
    ) -> (Self, mpsc::Receiver<Vec<u8>>) {
        let (tx, rx) = mpsc::channel(16);
        let mut peer_channels = HashMap::new();
        peer_channels.insert(peer_addr, channel);
        let mut channel_peers = HashMap::new();
        channel_peers.insert(channel, peer_addr);
        let mut assigned_channels = HashMap::new();
        assigned_channels.insert(peer_addr, channel);
        (
            Self {
                mode: TurnTransportMode::Tls,
                server_addr,
                relayed_addr,
                username: "u".to_string(),
                credential: "c".to_string(),
                realm: "r".to_string(),
                nonce: "n".to_string(),
                sink: TurnTransportSink::Tls { tx },
                lifetime_secs: 600,
                last_refresh_at: Instant::now(),
                last_bindings_refresh_at: Instant::now(),
                peer_channels,
                channel_peers,
                assigned_channels,
                pending_binds: HashMap::new(),
                failed_binds: HashMap::new(),
                recent_bind_failure: false,
                next_channel: 0x4001,
                tls_rx: None,
                nonce_rx: None,
                bind_reply_rx: None,
                needs_refresh_after_nonce: false,
                created_at: Instant::now(),
                refresh_ok_rx: None,
                last_server_activity_at: Instant::now(),
                pending_health_probe: None,
                health_misses: 0,
            },
            rx,
        )
    }

    fn long_term_key(&self) -> [u8; 16] {
        compute_long_term_key(&self.username, &self.realm, &self.credential)
    }

    pub fn take_recent_bind_failure(&mut self) -> bool {
        std::mem::replace(&mut self.recent_bind_failure, false)
    }

    pub fn has_confirmed_channels(&self) -> bool {
        !self.peer_channels.is_empty()
    }

    pub fn is_bind_pending(&self, peer_addr: SocketAddr) -> bool {
        self.pending_binds.contains_key(&peer_addr)
    }

    /// Applies any pending `438 Stale Nonce` replacement. Channel bindings are forgotten so they are
    /// re-issued with the fresh nonce (a bind rejected with 438 would otherwise stay silently dead).
    /// Returns true when the caller should immediately re-send `Refresh` and rebuild voice routing.
    pub fn apply_nonce_updates(&mut self) -> bool {
        let mut latest: Option<String> = None;
        if let Some(rx) = self.nonce_rx.as_mut() {
            while let Ok(n) = rx.try_recv() {
                latest = Some(n);
            }
        }
        match latest {
            Some(n) if n != self.nonce => {
                self.nonce = n;
                self.failed_binds.clear();
                self.needs_refresh_after_nonce = true;
                // Preserve confirmed channel mappings (and `assigned_channels`) so in-flight
                // media keeps flowing while we re-issue ChannelBinds on the SAME channel numbers.
                let confirmed: Vec<(SocketAddr, u16)> = self
                    .peer_channels
                    .iter()
                    .map(|(&addr, &ch)| (addr, ch))
                    .collect();
                for (addr, ch) in confirmed {
                    self.pending_binds
                        .entry(addr)
                        .or_insert_with(|| PendingChannelBind {
                            peer_addr: addr,
                            channel: ch,
                            tx_id: [0u8; 12],
                            sent_at: Instant::now()
                                .checked_sub(CHANNEL_BIND_RETRY_INTERVAL)
                                .unwrap_or_else(Instant::now),
                            attempts: 0,
                        });
                }
                for pending in self.pending_binds.values_mut() {
                    // Force immediate retry with the rotated nonce without burning an attempt.
                    pending.attempts = pending.attempts.saturating_sub(1);
                    if let Some(past) = Instant::now().checked_sub(CHANNEL_BIND_RETRY_INTERVAL) {
                        pending.sent_at = past;
                    }
                }
                true
            }
            _ => false,
        }
    }

    pub fn take_needs_refresh_after_nonce(&mut self) -> bool {
        std::mem::take(&mut self.needs_refresh_after_nonce)
    }

    pub fn udp_sock(&self) -> Option<Arc<UdpSocket>> {
        match &self.sink {
            TurnTransportSink::Udp { sock, .. } => Some(Arc::clone(sock)),
            TurnTransportSink::Tls { .. } => None,
        }
    }

    pub fn channel_for(&self, peer_addr: SocketAddr) -> Option<u16> {
        self.peer_channels.get(&peer_addr).copied()
    }

    pub fn peer_for_channel(&self, channel: u16) -> Option<SocketAddr> {
        self.channel_peers.get(&channel).copied()
    }

    /// Wraps a payload in a 4-byte RFC 5766 ChannelData frame (padded to 4-byte boundary on TCP/TLS).
    pub fn wrap_channel_data(channel: u16, payload: &[u8], pad_to_4: bool) -> Vec<u8> {
        let len = payload.len() as u16;
        let padded_len = if pad_to_4 {
            (4 + payload.len() + 3) & !3
        } else {
            4 + payload.len()
        };
        let mut out = Vec::with_capacity(padded_len);
        out.extend_from_slice(&channel.to_be_bytes());
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(payload);
        while out.len() < padded_len {
            out.push(0);
        }
        out
    }

    /// Parses a 4-byte ChannelData frame (`0x4000..=0x7FFF`).
    pub fn unwrap_channel_data(buf: &[u8]) -> Option<(u16, &[u8])> {
        if buf.len() < 4 || (buf[0] & 0xC0) != 0x40 {
            return None;
        }
        let ch = u16::from_be_bytes([buf[0], buf[1]]);
        if !(0x4000..=0x7FFF).contains(&ch) {
            return None;
        }
        let len = u16::from_be_bytes([buf[2], buf[3]]) as usize;
        if buf.len() < 4 + len {
            return None;
        }
        Some((ch, &buf[4..4 + len]))
    }

    /// Starts or checks a non-blocking `ChannelBind` for `peer_addr`.
    /// Never marks the channel ready until an authenticated `0x0109` matching `tx_id` arrives.
    pub async fn request_bind_peer_channel(
        &mut self,
        peer_addr: SocketAddr,
    ) -> Result<ChannelBindStatus, String> {
        if let Some(&ch) = self.peer_channels.get(&peer_addr) {
            return Ok(ChannelBindStatus::Confirmed(ch));
        }
        if let Some(&failed_at) = self.failed_binds.get(&peer_addr) {
            if failed_at.elapsed() < CHANNEL_BIND_FAILURE_COOLDOWN {
                return Err(format!("TURN ChannelBind cooling down for {peer_addr}"));
            }
            self.failed_binds.remove(&peer_addr);
        }
        if self.pending_binds.contains_key(&peer_addr) {
            return Ok(ChannelBindStatus::Pending);
        }
        let ch = if let Some(&existing_ch) = self.assigned_channels.get(&peer_addr) {
            existing_ch
        } else {
            let allocated = self.next_channel;
            self.next_channel = if self.next_channel >= 0x7FFE {
                0x4000
            } else {
                self.next_channel + 1
            };
            self.assigned_channels.insert(peer_addr, allocated);
            allocated
        };

        let tx_id = random_tx_id();
        let key = self.long_term_key();
        let attrs = vec![
            (ATTR_CHANNEL_NUMBER, encode_channel_number(ch)),
            (ATTR_XOR_PEER_ADDRESS, encode_xor_addr(peer_addr, &tx_id)),
            (ATTR_USERNAME, self.username.as_bytes().to_vec()),
            (ATTR_REALM, self.realm.as_bytes().to_vec()),
            (ATTR_NONCE, self.nonce.as_bytes().to_vec()),
        ];
        let pkt = build_stun_message(MSG_CHANNEL_BIND_REQ, &tx_id, &attrs, Some(&key));
        self.sink.send_packet(&pkt).await?;

        self.pending_binds.insert(
            peer_addr,
            PendingChannelBind {
                peer_addr,
                channel: ch,
                tx_id,
                sent_at: Instant::now(),
                attempts: 1,
            },
        );
        Ok(ChannelBindStatus::Pending)
    }

    /// Processes a single `ChannelBind` reply matched strictly by STUN `tx_id`.
    /// Returns `true` if a channel transitioned to confirmed.
    pub fn handle_bind_reply(&mut self, reply: ChannelBindReply) -> bool {
        let matched_addr = self
            .pending_binds
            .iter()
            .find(|(_, p)| p.tx_id == reply.tx_id)
            .map(|(addr, _)| *addr);
        let Some(peer_addr) = matched_addr else {
            // Unsolicited, duplicate, or stale-tx_id response -> ignore safely.
            return false;
        };
        match reply.error_code {
            None => {
                if let Some(pending) = self.pending_binds.remove(&peer_addr) {
                    self.failed_binds.remove(&peer_addr);
                    self.peer_channels.insert(peer_addr, pending.channel);
                    self.channel_peers.insert(pending.channel, peer_addr);
                    return true;
                }
                false
            }
            Some(438) => {
                if let Some(n) = reply.nonce {
                    if n != self.nonce {
                        self.nonce = n;
                        self.needs_refresh_after_nonce = true;
                    }
                }
                if let Some(pending) = self.pending_binds.get_mut(&peer_addr) {
                    pending.attempts = pending.attempts.saturating_sub(1);
                    if let Some(past) = Instant::now().checked_sub(CHANNEL_BIND_RETRY_INTERVAL) {
                        pending.sent_at = past;
                    }
                }
                false
            }
            Some(_err) => {
                let exhausted = self
                    .pending_binds
                    .get(&peer_addr)
                    .is_some_and(|p| p.attempts >= CHANNEL_BIND_MAX_ATTEMPTS);
                if exhausted {
                    if let Some(pending) = self.pending_binds.remove(&peer_addr) {
                        if self.peer_channels.get(&peer_addr) == Some(&pending.channel) {
                            self.peer_channels.remove(&peer_addr);
                            self.channel_peers.remove(&pending.channel);
                        }
                    }
                    self.failed_binds.insert(peer_addr, Instant::now());
                    self.recent_bind_failure = true;
                }
                exhausted
            }
        }
    }

    /// Processes any queued `ChannelBind` responses matched strictly by STUN `tx_id`.
    /// Returns `true` if any channel transitioned to confirmed.
    pub fn process_bind_replies(&mut self) -> bool {
        let mut replies = Vec::new();
        if let Some(rx) = self.bind_reply_rx.as_mut() {
            while let Ok(r) = rx.try_recv() {
                replies.push(r);
            }
        }
        let mut confirmed_any = false;
        for reply in replies {
            if self.handle_bind_reply(reply) {
                confirmed_any = true;
            }
        }
        confirmed_any
    }

    /// Polls pending `ChannelBind`s, retrying after `1.5 s` up to `3` total attempts.
    /// Returns `Ok(true)` if any binding newly confirmed or permanently failed (routing should rebuild).
    pub async fn poll_pending_binds(&mut self) -> Result<bool, String> {
        let mut changed = self.apply_nonce_updates();
        if self.process_bind_replies() {
            changed = true;
        }
        let due_addrs: Vec<SocketAddr> = self
            .pending_binds
            .iter()
            .filter(|(_, p)| p.sent_at.elapsed() >= CHANNEL_BIND_RETRY_INTERVAL)
            .map(|(a, _)| *a)
            .collect();
        for addr in due_addrs {
            let Some(pending) = self.pending_binds.get(&addr).cloned() else {
                continue;
            };
            if pending.attempts >= CHANNEL_BIND_MAX_ATTEMPTS {
                if let Some(removed) = self.pending_binds.remove(&addr) {
                    if self.peer_channels.get(&addr) == Some(&removed.channel) {
                        self.peer_channels.remove(&addr);
                        self.channel_peers.remove(&removed.channel);
                    }
                }
                self.failed_binds.insert(addr, Instant::now());
                self.recent_bind_failure = true;
                changed = true;
                continue;
            }
            let new_tx_id = random_tx_id();
            let key = self.long_term_key();
            let attrs = vec![
                (ATTR_CHANNEL_NUMBER, encode_channel_number(pending.channel)),
                (ATTR_XOR_PEER_ADDRESS, encode_xor_addr(addr, &new_tx_id)),
                (ATTR_USERNAME, self.username.as_bytes().to_vec()),
                (ATTR_REALM, self.realm.as_bytes().to_vec()),
                (ATTR_NONCE, self.nonce.as_bytes().to_vec()),
            ];
            let pkt = build_stun_message(MSG_CHANNEL_BIND_REQ, &new_tx_id, &attrs, Some(&key));
            let _ = self.sink.send_packet(&pkt).await;
            if let Some(entry) = self.pending_binds.get_mut(&addr) {
                entry.tx_id = new_tx_id;
                entry.sent_at = Instant::now();
                entry.attempts += 1;
            }
        }
        Ok(changed)
    }

    /// Sends a `ChannelBind` for `peer_addr` and waits for `0x0109 ChannelBind Success` (used by tests / `send_to_peer`).
    pub async fn bind_peer_channel(&mut self, peer_addr: SocketAddr) -> Result<u16, String> {
        if let Some(&ch) = self.peer_channels.get(&peer_addr) {
            return Ok(ch);
        }
        let ch = if let Some(&existing_ch) = self.assigned_channels.get(&peer_addr) {
            existing_ch
        } else {
            let allocated = self.next_channel;
            self.next_channel = if self.next_channel >= 0x7FFE {
                0x4000
            } else {
                self.next_channel + 1
            };
            self.assigned_channels.insert(peer_addr, allocated);
            allocated
        };

        let key = self.long_term_key();
        let tx_id = random_tx_id();
        let attrs = vec![
            (ATTR_CHANNEL_NUMBER, encode_channel_number(ch)),
            (ATTR_XOR_PEER_ADDRESS, encode_xor_addr(peer_addr, &tx_id)),
            (ATTR_USERNAME, self.username.as_bytes().to_vec()),
            (ATTR_REALM, self.realm.as_bytes().to_vec()),
            (ATTR_NONCE, self.nonce.as_bytes().to_vec()),
        ];
        let pkt = build_stun_message(MSG_CHANNEL_BIND_REQ, &tx_id, &attrs, Some(&key));
        self.sink.send_packet(&pkt).await?;

        if let Some(rx) = self.bind_reply_rx.as_mut() {
            let deadline = tokio::time::Instant::now() + Duration::from_millis(900);
            loop {
                let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
                if rem.is_zero() {
                    return Err("TURN ChannelBind timed out".to_string());
                }
                match tokio::time::timeout(rem, rx.recv()).await {
                    Ok(Some(reply)) if reply.tx_id == tx_id => {
                        if let Some(err) = reply.error_code {
                            return Err(format!("TURN ChannelBind error {err}"));
                        }
                        self.peer_channels.insert(peer_addr, ch);
                        self.channel_peers.insert(ch, peer_addr);
                        return Ok(ch);
                    }
                    Ok(Some(_)) => continue,
                    _ => return Err("TURN ChannelBind failed".to_string()),
                }
            }
        } else if let TurnTransportSink::Udp { sock, server_addr } = &self.sink {
            let resp =
                recv_stun_matching_tx(sock, *server_addr, &tx_id, Duration::from_millis(750))
                    .await?;
            if resp.msg_type != MSG_CHANNEL_BIND_OK {
                return Err(format!(
                    "TURN ChannelBind failed (code={:?})",
                    resp.error_code
                ));
            }
            self.peer_channels.insert(peer_addr, ch);
            self.channel_peers.insert(ch, peer_addr);
            return Ok(ch);
        }
        Err("No TURN reply channel available for ChannelBind".to_string())
    }

    /// Sends a `CreatePermission` request (UDP fire-and-forget or TLS).
    pub async fn create_permission(&self, peer_addr: SocketAddr) -> Result<(), String> {
        let key = self.long_term_key();
        let tx_id = random_tx_id();
        let attrs = vec![
            (ATTR_XOR_PEER_ADDRESS, encode_xor_addr(peer_addr, &tx_id)),
            (ATTR_USERNAME, self.username.as_bytes().to_vec()),
            (ATTR_REALM, self.realm.as_bytes().to_vec()),
            (ATTR_NONCE, self.nonce.as_bytes().to_vec()),
        ];
        let pkt = build_stun_message(MSG_CREATE_PERM_REQ, &tx_id, &attrs, Some(&key));
        self.sink.send_packet(&pkt).await
    }

    /// Re-sends `ChannelBind` for every active peer channel so RFC 5766 5-min Permissions and
    /// 10-min ChannelBindings never expire mid-call.
    pub async fn refresh_all_bindings(&mut self) -> Result<(), String> {
        self.last_bindings_refresh_at = Instant::now();
        let key = self.long_term_key();
        let active: Vec<(SocketAddr, u16)> = self
            .peer_channels
            .iter()
            .map(|(&addr, &ch)| (addr, ch))
            .collect();
        for (peer_addr, ch) in active {
            let tx_id = random_tx_id();
            let attrs = vec![
                (ATTR_CHANNEL_NUMBER, encode_channel_number(ch)),
                (ATTR_XOR_PEER_ADDRESS, encode_xor_addr(peer_addr, &tx_id)),
                (ATTR_USERNAME, self.username.as_bytes().to_vec()),
                (ATTR_REALM, self.realm.as_bytes().to_vec()),
                (ATTR_NONCE, self.nonce.as_bytes().to_vec()),
            ];
            let pkt = build_stun_message(MSG_CHANNEL_BIND_REQ, &tx_id, &attrs, Some(&key));
            self.sink.send_packet(&pkt).await?;
            self.pending_binds.insert(
                peer_addr,
                PendingChannelBind {
                    peer_addr,
                    channel: ch,
                    tx_id,
                    sent_at: Instant::now(),
                    attempts: 1,
                },
            );
        }
        Ok(())
    }

    /// Sends a `Refresh` request (`lifetime_secs = 0` tears down the allocation immediately).
    pub async fn refresh(&mut self, lifetime_secs: u32) -> Result<(), String> {
        let key = self.long_term_key();
        let tx_id = random_tx_id();
        let attrs = vec![
            (ATTR_LIFETIME, lifetime_secs.to_be_bytes().to_vec()),
            (ATTR_USERNAME, self.username.as_bytes().to_vec()),
            (ATTR_REALM, self.realm.as_bytes().to_vec()),
            (ATTR_NONCE, self.nonce.as_bytes().to_vec()),
        ];
        let pkt = build_stun_message(MSG_REFRESH_REQ, &tx_id, &attrs, Some(&key));
        self.last_refresh_at = Instant::now();
        self.sink.send_packet(&pkt).await
    }

    /// Records authenticated TURN server activity (e.g. ChannelData, DataIndication, or Bind reply)
    /// so active media traffic resets UDP blackhole probe counters without extra Refresh probes.
    pub fn note_server_activity(&mut self) {
        self.last_server_activity_at = Instant::now();
        self.pending_health_probe = None;
        self.health_misses = 0;
    }

    /// Sends an authenticated Refresh(600) health probe and tracks its transaction ID.
    pub async fn send_health_probe(&mut self) -> Result<[u8; 12], String> {
        let key = self.long_term_key();
        let tx_id = random_tx_id();
        let attrs = vec![
            (ATTR_LIFETIME, 600u32.to_be_bytes().to_vec()),
            (ATTR_USERNAME, self.username.as_bytes().to_vec()),
            (ATTR_REALM, self.realm.as_bytes().to_vec()),
            (ATTR_NONCE, self.nonce.as_bytes().to_vec()),
        ];
        let pkt = build_stun_message(MSG_REFRESH_REQ, &tx_id, &attrs, Some(&key));
        self.last_refresh_at = Instant::now();
        self.sink.send_packet(&pkt).await?;
        self.pending_health_probe = Some((tx_id, Instant::now()));
        Ok(tx_id)
    }

    /// Monitors UDP TURN transport liveness independently of Direct P2P health.
    /// Sends bounded authenticated `Refresh(600)` probes when no server activity has been observed
    /// for `idle_before_probe`, and declares `TurnUdpHealth::Dead` after `max_misses` timeouts.
    pub async fn poll_udp_health(
        &mut self,
        idle_before_probe: Duration,
        probe_timeout: Duration,
        max_misses: u8,
    ) -> TurnUdpHealth {
        if self.mode != TurnTransportMode::Udp {
            return TurnUdpHealth::Healthy;
        }
        let mut matched_probe = false;
        if let Some(ref mut rx) = self.refresh_ok_rx {
            while let Ok(tx_id) = rx.try_recv() {
                if self
                    .pending_health_probe
                    .is_some_and(|(pending_id, _)| pending_id == tx_id)
                {
                    matched_probe = true;
                }
            }
        }
        if matched_probe {
            self.note_server_activity();
            return TurnUdpHealth::Healthy;
        }
        if let Some((_, sent_at)) = self.pending_health_probe {
            if sent_at.elapsed() >= probe_timeout {
                self.pending_health_probe = None;
                self.health_misses = self.health_misses.saturating_add(1);
                if self.health_misses >= max_misses {
                    return TurnUdpHealth::Dead;
                }
                if self.send_health_probe().await.is_err() {
                    self.health_misses = self.health_misses.saturating_add(1);
                    if self.health_misses >= max_misses {
                        return TurnUdpHealth::Dead;
                    }
                }
            }
        } else if self.last_server_activity_at.elapsed() >= idle_before_probe
            && self.send_health_probe().await.is_err()
        {
            self.health_misses = self.health_misses.saturating_add(1);
            if self.health_misses >= max_misses {
                return TurnUdpHealth::Dead;
            }
        }
        TurnUdpHealth::Healthy
    }

    /// Sends a payload to `peer_addr` over the TURN allocation (using ChannelData if bound, else SendIndication).
    pub async fn send_to_peer(
        &mut self,
        peer_addr: SocketAddr,
        payload: &[u8],
    ) -> Result<(), String> {
        let pad = self.mode == TurnTransportMode::Tls;
        if let Some(ch) = self.channel_for(peer_addr) {
            let frame = Self::wrap_channel_data(ch, payload, pad);
            return self.sink.send_packet(&frame).await;
        }
        let ch = self.bind_peer_channel(peer_addr).await?;
        let frame = Self::wrap_channel_data(ch, payload, pad);
        self.sink.send_packet(&frame).await
    }
}

/// Parses a TURN URL like `turn:turn.cloudflare.com:3478?transport=udp` or `turns:turn.cloudflare.com:443?transport=tcp`.
pub fn parse_turn_url(url: &str) -> Option<(TurnTransportMode, String, u16)> {
    let trimmed = url.trim();
    let (scheme, rest) = trimmed.split_once(':')?;
    let is_turns = scheme.eq_ignore_ascii_case("turns");
    if !is_turns && !scheme.eq_ignore_ascii_case("turn") {
        return None;
    }
    let (host_port, query) = rest.split_once('?').unwrap_or((rest, ""));
    let (host, port_str) = if let Some((h, p)) = host_port.rsplit_once(':') {
        (h.trim(), Some(p.trim()))
    } else {
        (host_port.trim(), None)
    };
    if host.is_empty() {
        return None;
    }
    let default_port = if is_turns { 443 } else { 3478 };
    let port = port_str
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(default_port);
    let mode = if is_turns {
        TurnTransportMode::Tls
    } else if query.to_ascii_lowercase().contains("transport=tcp") {
        // Plain `turn:` over TCP (e.g. :3478) is not TLS; our client only speaks UDP or TLS.
        // Picking it as a TLS target made the handshake fail on Cloudflare's URL list.
        return None;
    } else {
        TurnTransportMode::Udp
    };
    Some((mode, host.to_string(), port))
}

/// Performs an RFC 5766 UDP TURN `Allocate` on an existing UDP socket (so STUN/TURN/direct share `sock_v4`).
pub async fn allocate_turn_udp(
    sock: Arc<UdpSocket>,
    urls: &[String],
    username: &str,
    credential: &str,
) -> Result<TurnAllocation, String> {
    let mut target: Option<(String, u16)> = None;
    for u in urls {
        if let Some((TurnTransportMode::Udp, host, port)) = parse_turn_url(u) {
            target = Some((host, port));
            break;
        }
    }
    let (host, port) = target.ok_or_else(|| "No UDP TURN URL available".to_string())?;
    let mut resolved = tokio::net::lookup_host((host.as_str(), port))
        .await
        .map_err(|e| format!("TURN DNS lookup failed: {e}"))?;
    let server_addr = resolved
        .find(|a| a.is_ipv4())
        .ok_or_else(|| "No IPv4 address for TURN server".to_string())?;

    // Step 1: Unauthenticated Allocate to obtain REALM and NONCE (401 Unauthorized)
    let tx1 = random_tx_id();
    let req1 = build_stun_message(
        MSG_ALLOCATE_REQ,
        &tx1,
        &[(ATTR_REQUESTED_TRANSPORT, vec![PROTO_UDP, 0, 0, 0])],
        None,
    );
    sock.send_to(&req1, server_addr)
        .await
        .map_err(|e| format!("TURN UDP send failed: {e}"))?;

    let challenge =
        recv_stun_matching_tx(&sock, server_addr, &tx1, Duration::from_millis(650)).await?;
    let (realm, nonce) = match challenge.msg_type {
        MSG_ALLOCATE_ERR => {
            let realm = challenge.realm.ok_or("Missing REALM in TURN 401")?;
            let nonce = challenge.nonce.ok_or("Missing NONCE in TURN 401")?;
            (realm, nonce)
        }
        MSG_ALLOCATE_OK => {
            let relayed = challenge
                .relayed_addr
                .ok_or("Missing XOR-RELAYED-ADDRESS")?;
            return Ok(TurnAllocation {
                mode: TurnTransportMode::Udp,
                server_addr,
                relayed_addr: relayed,
                username: username.to_string(),
                credential: credential.to_string(),
                realm: String::new(),
                nonce: String::new(),
                sink: TurnTransportSink::Udp { sock, server_addr },
                lifetime_secs: challenge.lifetime.unwrap_or(600),
                last_refresh_at: Instant::now(),
                last_bindings_refresh_at: Instant::now(),
                peer_channels: HashMap::new(),
                channel_peers: HashMap::new(),
                assigned_channels: HashMap::new(),
                pending_binds: HashMap::new(),
                failed_binds: HashMap::new(),
                recent_bind_failure: false,
                next_channel: 0x4000,
                tls_rx: None,
                nonce_rx: None,
                bind_reply_rx: None,
                needs_refresh_after_nonce: false,
                created_at: Instant::now(),
                refresh_ok_rx: None,
                last_server_activity_at: Instant::now(),
                pending_health_probe: None,
                health_misses: 0,
            });
        }
        other => return Err(format!("Unexpected TURN Allocate response 0x{other:04x}")),
    };

    // Step 2: Authenticated Allocate with MD5(username:realm:credential) + HMAC-SHA1
    let key = compute_long_term_key(username, &realm, credential);
    let tx2 = random_tx_id();
    let attrs2 = vec![
        (ATTR_REQUESTED_TRANSPORT, vec![PROTO_UDP, 0, 0, 0]),
        (ATTR_USERNAME, username.as_bytes().to_vec()),
        (ATTR_REALM, realm.as_bytes().to_vec()),
        (ATTR_NONCE, nonce.as_bytes().to_vec()),
    ];
    let req2 = build_stun_message(MSG_ALLOCATE_REQ, &tx2, &attrs2, Some(&key));
    sock.send_to(&req2, server_addr)
        .await
        .map_err(|e| format!("TURN UDP auth send failed: {e}"))?;

    let ok_resp =
        recv_stun_matching_tx(&sock, server_addr, &tx2, Duration::from_millis(750)).await?;
    if ok_resp.msg_type != MSG_ALLOCATE_OK {
        return Err(format!(
            "TURN Allocate failed (code={:?})",
            ok_resp.error_code
        ));
    }
    let relayed_addr = ok_resp
        .relayed_addr
        .ok_or_else(|| "Missing XOR-RELAYED-ADDRESS in TURN Allocate OK".to_string())?;

    Ok(TurnAllocation {
        mode: TurnTransportMode::Udp,
        server_addr,
        relayed_addr,
        username: username.to_string(),
        credential: credential.to_string(),
        realm,
        nonce,
        sink: TurnTransportSink::Udp { sock, server_addr },
        lifetime_secs: ok_resp.lifetime.unwrap_or(600),
        last_refresh_at: Instant::now(),
        last_bindings_refresh_at: Instant::now(),
        peer_channels: HashMap::new(),
        channel_peers: HashMap::new(),
        assigned_channels: HashMap::new(),
        pending_binds: HashMap::new(),
        failed_binds: HashMap::new(),
        recent_bind_failure: false,
        next_channel: 0x4000,
        tls_rx: None,
        nonce_rx: None,
        bind_reply_rx: None,
        needs_refresh_after_nonce: false,
        created_at: Instant::now(),
        refresh_ok_rx: None,
        last_server_activity_at: Instant::now(),
        pending_health_probe: None,
        health_misses: 0,
    })
}

/// UDP TURN on its OWN socket. The shared voice/P2P socket is read concurrently by the actor loop,
/// which made Allocate replies race with it and fail intermittently. A dedicated socket + reader
/// task removes the race; media is sent through `TurnAllocation::udp_sock`.
pub async fn allocate_turn_udp_dedicated(
    urls: &[String],
    username: &str,
    credential: &str,
) -> Result<TurnAllocation, String> {
    let sock = Arc::new(
        UdpSocket::bind("0.0.0.0:0")
            .await
            .map_err(|e| format!("TURN UDP bind failed: {e}"))?,
    );
    crate::p2p::disable_udp_connreset(&sock);
    let mut alloc = allocate_turn_udp(Arc::clone(&sock), urls, username, credential).await?;
    let server_addr = alloc.server_addr;
    let integrity_key = (!alloc.realm.is_empty()).then(|| alloc.long_term_key());
    let (tx_in, rx_in) = mpsc::channel::<(SocketAddr, Vec<u8>)>(512);
    let (nonce_tx, nonce_rx) = mpsc::channel::<String>(4);
    let (bind_tx, bind_rx) = mpsc::channel::<ChannelBindReply>(32);
    let (refresh_ok_tx, refresh_ok_rx) = mpsc::channel::<[u8; 12]>(8);
    let rsock = Arc::clone(&sock);
    tokio::spawn(async move {
        let mut buf = vec![0u8; 2048];
        loop {
            tokio::select! {
                _ = tx_in.closed() => break,
                r = rsock.recv_from(&mut buf) => match r {
                    Ok((n, src)) if src == server_addr => {
                        handle_udp_turn_datagram(
                            &buf[..n],
                            &tx_in,
                            &nonce_tx,
                            Some(&bind_tx),
                            Some(&refresh_ok_tx),
                            integrity_key.as_ref(),
                            server_addr,
                        );
                    }
                    Ok(_) => {}
                    // Windows reports ICMP port-unreachable as a recv error; never kill the reader for it.
                    Err(_) => tokio::time::sleep(Duration::from_millis(20)).await,
                }
            }
        }
    });
    alloc.tls_rx = Some(rx_in);
    alloc.nonce_rx = Some(nonce_rx);
    alloc.bind_reply_rx = Some(bind_rx);
    alloc.refresh_ok_rx = Some(refresh_ok_rx);
    Ok(alloc)
}

fn handle_udp_turn_datagram(
    buf: &[u8],
    tx_in: &mpsc::Sender<(SocketAddr, Vec<u8>)>,
    nonce_tx: &mpsc::Sender<String>,
    bind_tx: Option<&mpsc::Sender<ChannelBindReply>>,
    refresh_ok_tx: Option<&mpsc::Sender<[u8; 12]>>,
    integrity_key: Option<&[u8; 16]>,
    server_addr: SocketAddr,
) {
    if buf.len() >= 4 && (buf[0] & 0xC0) == 0x40 {
        let len = u16::from_be_bytes([buf[2], buf[3]]) as usize;
        if buf.len() >= 4 + len {
            let _ = tx_in.try_send((server_addr, buf[..4 + len].to_vec()));
        }
        return;
    }
    if let Some(parsed) = parse_stun_message(buf) {
        match parsed.msg_type {
            MSG_DATA_IND => {
                if let (Some(peer), Some(data)) = (parsed.peer_addr, parsed.data) {
                    let _ = tx_in.try_send((peer, data));
                }
            }
            MSG_CHANNEL_BIND_OK => {
                let auth_ok = integrity_key.is_none_or(|k| verify_stun_message_integrity(buf, k));
                if auth_ok {
                    if let Some(btx) = bind_tx {
                        let _ = btx.try_send(ChannelBindReply {
                            tx_id: parsed.tx_id,
                            error_code: None,
                            nonce: None,
                        });
                    }
                }
            }
            MSG_CHANNEL_BIND_ERR => {
                let err = parsed.error_code.unwrap_or(400);
                if err == 438 {
                    if let Some(ref n) = parsed.nonce {
                        let _ = nonce_tx.try_send(n.clone());
                    }
                }
                if let Some(btx) = bind_tx {
                    let _ = btx.try_send(ChannelBindReply {
                        tx_id: parsed.tx_id,
                        error_code: Some(err),
                        nonce: parsed.nonce,
                    });
                }
            }
            MSG_REFRESH_OK => {
                let auth_ok = integrity_key.is_none_or(|k| verify_stun_message_integrity(buf, k));
                if auth_ok {
                    if let Some(rtx) = refresh_ok_tx {
                        let _ = rtx.try_send(parsed.tx_id);
                    }
                }
            }
            _ => {
                if parsed.error_code == Some(438) {
                    if let Some(n) = parsed.nonce {
                        let _ = nonce_tx.try_send(n);
                    }
                }
            }
        }
    }
}

/// Races UDP (immediately) against TLS-over-443 (started 350 ms later so healthy networks never open
/// a TCP connection). First success wins, so UDP-blocked networks pay ~350 ms instead of a sequential
/// UDP timeout followed by TLS.
pub async fn allocate_turn_auto(
    urls: &[String],
    username: &str,
    credential: &str,
) -> Result<TurnAllocation, String> {
    let has = |want: TurnTransportMode| {
        urls.iter()
            .any(|u| matches!(parse_turn_url(u), Some((m, _, _)) if m == want))
    };
    let (has_udp, has_tls) = (has(TurnTransportMode::Udp), has(TurnTransportMode::Tls));
    let udp_fut = async {
        if has_udp {
            allocate_turn_udp_dedicated(urls, username, credential).await
        } else {
            Err("no UDP TURN URL".to_string())
        }
    };
    let tls_fut = async {
        if !has_tls {
            return Err("no TLS TURN URL".to_string());
        }
        tokio::time::sleep(Duration::from_millis(350)).await;
        allocate_turn_tls(urls, username, credential).await
    };
    tokio::pin!(udp_fut, tls_fut);
    let (mut udp_done, mut tls_done) = (false, false);
    let mut errs: Vec<String> = Vec::new();
    loop {
        tokio::select! {
            r = &mut udp_fut, if !udp_done => {
                udp_done = true;
                match r { Ok(a) => return Ok(a), Err(e) => errs.push(e) }
            }
            r = &mut tls_fut, if !tls_done => {
                tls_done = true;
                match r { Ok(a) => return Ok(a), Err(e) => errs.push(e) }
            }
            else => return Err(errs.join("; ")),
        }
    }
}

/// Collects `turns:` `(host, port)` targets, prioritizing port `443` for restrictive firewalls
/// and adding a fallback `:443` entry for `turn.cloudflare.com` if only `:5349` was returned.
pub fn collect_tls_turn_targets(urls: &[String]) -> Vec<(String, u16)> {
    let mut targets: Vec<(String, u16)> = Vec::new();
    let mut cf_hosts: Vec<String> = Vec::new();
    for u in urls {
        if let Some((TurnTransportMode::Tls, host, port)) = parse_turn_url(u) {
            if host.eq_ignore_ascii_case("turn.cloudflare.com")
                && !cf_hosts.iter().any(|h| h.eq_ignore_ascii_case(&host))
            {
                cf_hosts.push(host.clone());
            }
            if !targets
                .iter()
                .any(|(h, p)| h.eq_ignore_ascii_case(&host) && *p == port)
            {
                targets.push((host, port));
            }
        }
    }
    for host in cf_hosts {
        if !targets
            .iter()
            .any(|(h, p)| h.eq_ignore_ascii_case(&host) && *p == 443)
        {
            targets.push((host, 443));
        }
    }
    targets.sort_by_key(|(_, port)| if *port == 443 { 0u8 } else { 1u8 });
    targets
}

/// Fallback: RFC 5766 TURN-over-TLS (`turns:...:443` preferred, then `:5349`) for strict firewalls blocking outbound UDP.
pub async fn allocate_turn_tls(
    urls: &[String],
    username: &str,
    credential: &str,
) -> Result<TurnAllocation, String> {
    let targets = collect_tls_turn_targets(urls);
    if targets.is_empty() {
        return Err("No TLS TURN URL available".to_string());
    }
    let mut last_err = String::from("No TLS TURN URL available");
    for (host, port) in targets {
        match allocate_turn_tls_single(&host, port, username, credential).await {
            Ok(alloc) => return Ok(alloc),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

async fn allocate_turn_tls_single(
    host: &str,
    port: u16,
    username: &str,
    credential: &str,
) -> Result<TurnAllocation, String> {
    let tcp = tokio::time::timeout(
        Duration::from_millis(3000),
        TcpStream::connect((host, port)),
    )
    .await
    .map_err(|_| "TURN TLS TCP connect timed out".to_string())?
    .map_err(|e| format!("TURN TLS TCP connect failed: {e}"))?;
    let _ = tcp.set_nodelay(true);
    let server_addr = tcp
        .peer_addr()
        .map_err(|e| format!("TURN TLS peer_addr failed: {e}"))?;

    let connector =
        native_tls::TlsConnector::new().map_err(|e| format!("TLS connector init failed: {e}"))?;
    let tls_connector = tokio_native_tls::TlsConnector::from(connector);
    let mut stream = tokio::time::timeout(
        Duration::from_millis(3000),
        tls_connector.connect(host, tcp),
    )
    .await
    .map_err(|_| "TURN TLS handshake timed out".to_string())?
    .map_err(|e| format!("TURN TLS handshake failed: {e}"))?;

    // Step 1: Unauthenticated Allocate
    let tx1 = random_tx_id();
    let req1 = build_stun_message(
        MSG_ALLOCATE_REQ,
        &tx1,
        &[(ATTR_REQUESTED_TRANSPORT, vec![PROTO_UDP, 0, 0, 0])],
        None,
    );
    stream
        .write_all(&req1)
        .await
        .map_err(|e| format!("TURN TLS write failed: {e}"))?;
    let challenge = read_stun_over_stream(&mut stream, &tx1, Duration::from_millis(1000)).await?;
    let (realm, nonce) = match challenge.msg_type {
        MSG_ALLOCATE_ERR => (
            challenge.realm.ok_or("Missing REALM in TURN TLS 401")?,
            challenge.nonce.ok_or("Missing NONCE in TURN TLS 401")?,
        ),
        _ => return Err("Unexpected TURN TLS initial response".to_string()),
    };

    // Step 2: Authenticated Allocate
    let key = compute_long_term_key(username, &realm, credential);
    let tx2 = random_tx_id();
    let attrs2 = vec![
        (ATTR_REQUESTED_TRANSPORT, vec![PROTO_UDP, 0, 0, 0]),
        (ATTR_USERNAME, username.as_bytes().to_vec()),
        (ATTR_REALM, realm.as_bytes().to_vec()),
        (ATTR_NONCE, nonce.as_bytes().to_vec()),
    ];
    let req2 = build_stun_message(MSG_ALLOCATE_REQ, &tx2, &attrs2, Some(&key));
    stream
        .write_all(&req2)
        .await
        .map_err(|e| format!("TURN TLS auth write failed: {e}"))?;
    let ok_resp = read_stun_over_stream(&mut stream, &tx2, Duration::from_millis(1000)).await?;
    if ok_resp.msg_type != MSG_ALLOCATE_OK {
        return Err(format!(
            "TURN TLS Allocate failed (code={:?})",
            ok_resp.error_code
        ));
    }
    let relayed_addr = ok_resp
        .relayed_addr
        .ok_or_else(|| "Missing XOR-RELAYED-ADDRESS in TURN TLS OK".to_string())?;

    let (tx_out, rx_in, nonce_rx, bind_rx, _reader_task) =
        spawn_turn_tls_io(stream, server_addr, key);

    Ok(TurnAllocation {
        mode: TurnTransportMode::Tls,
        server_addr,
        relayed_addr,
        username: username.to_string(),
        credential: credential.to_string(),
        realm,
        nonce,
        sink: TurnTransportSink::Tls { tx: tx_out },
        lifetime_secs: ok_resp.lifetime.unwrap_or(600),
        last_refresh_at: Instant::now(),
        last_bindings_refresh_at: Instant::now(),
        peer_channels: HashMap::new(),
        channel_peers: HashMap::new(),
        assigned_channels: HashMap::new(),
        pending_binds: HashMap::new(),
        failed_binds: HashMap::new(),
        recent_bind_failure: false,
        next_channel: 0x4000,
        tls_rx: Some(rx_in),
        nonce_rx: Some(nonce_rx),
        bind_reply_rx: Some(bind_rx),
        needs_refresh_after_nonce: false,
        created_at: Instant::now(),
        refresh_ok_rx: None,
        last_server_activity_at: Instant::now(),
        pending_health_probe: None,
        health_misses: 0,
    })
}

pub(crate) type TurnTlsIoHandles = (
    mpsc::Sender<Vec<u8>>,
    mpsc::Receiver<(SocketAddr, Vec<u8>)>,
    mpsc::Receiver<String>,
    mpsc::Receiver<ChannelBindReply>,
    tokio::task::JoinHandle<()>,
);

pub(crate) fn spawn_turn_tls_io<S>(
    stream: S,
    server_addr: SocketAddr,
    integrity_key: [u8; 16],
) -> TurnTlsIoHandles
where
    S: AsyncReadExt + AsyncWriteExt + Unpin + Send + 'static,
{
    let (tx_out, mut rx_out) = mpsc::channel::<Vec<u8>>(512);
    let (tx_in, rx_in) = mpsc::channel::<(SocketAddr, Vec<u8>)>(512);
    let (nonce_tx, nonce_rx) = mpsc::channel::<String>(4);
    let (bind_tx, bind_rx) = mpsc::channel::<ChannelBindReply>(32);
    let (mut rd, mut wr) = tokio::io::split(stream);
    tokio::spawn(async move {
        while let Some(frame) = rx_out.recv().await {
            if wr.write_all(&frame).await.is_err() {
                break;
            }
        }
    });
    let reader_handle = tokio::spawn(async move {
        let mut buf = Vec::with_capacity(4096);
        let mut tmp = [0u8; 2048];
        loop {
            tokio::select! {
                _ = tx_in.closed() => break,
                r = rd.read(&mut tmp) => match r {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        buf.extend_from_slice(&tmp[..n]);
                        while let Some(consumed) = drain_tls_turn_frame(
                            &buf,
                            &tx_in,
                            &nonce_tx,
                            Some(&bind_tx),
                            Some(&integrity_key),
                            server_addr,
                        ) {
                            buf.drain(..consumed);
                        }
                        if buf.len() > 16384 {
                            buf.clear();
                        }
                    }
                }
            }
        }
    });
    (tx_out, rx_in, nonce_rx, bind_rx, reader_handle)
}

fn drain_tls_turn_frame(
    buf: &[u8],
    tx_in: &mpsc::Sender<(SocketAddr, Vec<u8>)>,
    nonce_tx: &mpsc::Sender<String>,
    bind_tx: Option<&mpsc::Sender<ChannelBindReply>>,
    integrity_key: Option<&[u8; 16]>,
    server_addr: SocketAddr,
) -> Option<usize> {
    if buf.len() < 4 {
        return None;
    }
    if (buf[0] & 0xC0) == 0x40 {
        let len = u16::from_be_bytes([buf[2], buf[3]]) as usize;
        let padded = (4 + len + 3) & !3;
        if buf.len() < padded {
            return None;
        }
        let _ = tx_in.try_send((server_addr, buf[..4 + len].to_vec()));
        return Some(padded);
    }
    if (buf[0] & 0xC0) == 0x00 {
        if buf.len() < 20 {
            return None;
        }
        let attr_len = u16::from_be_bytes([buf[2], buf[3]]) as usize;
        let total = 20 + attr_len;
        if buf.len() < total {
            return None;
        }
        if let Some(parsed) = parse_stun_message(&buf[..total]) {
            match parsed.msg_type {
                MSG_DATA_IND => {
                    if let (Some(peer), Some(data)) = (parsed.peer_addr, parsed.data) {
                        let _ = tx_in.try_send((peer, data));
                    }
                }
                MSG_CHANNEL_BIND_OK => {
                    let auth_ok = integrity_key
                        .is_none_or(|k| verify_stun_message_integrity(&buf[..total], k));
                    if auth_ok {
                        if let Some(btx) = bind_tx {
                            let _ = btx.try_send(ChannelBindReply {
                                tx_id: parsed.tx_id,
                                error_code: None,
                                nonce: None,
                            });
                        }
                    }
                }
                MSG_CHANNEL_BIND_ERR => {
                    let err = parsed.error_code.unwrap_or(400);
                    if err == 438 {
                        if let Some(ref n) = parsed.nonce {
                            let _ = nonce_tx.try_send(n.clone());
                        }
                    }
                    if let Some(btx) = bind_tx {
                        let _ = btx.try_send(ChannelBindReply {
                            tx_id: parsed.tx_id,
                            error_code: Some(err),
                            nonce: parsed.nonce,
                        });
                    }
                }
                _ => {
                    if parsed.error_code == Some(438) {
                        if let Some(n) = parsed.nonce {
                            let _ = nonce_tx.try_send(n);
                        }
                    }
                }
            }
        }
        return Some(total);
    }
    Some(1)
}

async fn recv_stun_matching_tx(
    sock: &UdpSocket,
    server_addr: SocketAddr,
    expected_tx: &[u8; 12],
    timeout: Duration,
) -> Result<ParsedStunMessage, String> {
    let deadline = tokio::time::Instant::now() + timeout;
    let mut buf = [0u8; 1500];
    loop {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        if rem.is_zero() {
            return Err("TURN UDP request timed out".to_string());
        }
        let (n, src) = tokio::time::timeout(rem, sock.recv_from(&mut buf))
            .await
            .map_err(|_| "TURN UDP request timed out".to_string())?
            .map_err(|e| format!("TURN UDP recv error: {e}"))?;
        if src != server_addr {
            continue;
        }
        if let Some(parsed) = parse_stun_message(&buf[..n]) {
            if &parsed.tx_id == expected_tx {
                return Ok(parsed);
            }
        }
    }
}

async fn read_stun_over_stream<S: AsyncReadExt + Unpin>(
    stream: &mut S,
    expected_tx: &[u8; 12],
    timeout: Duration,
) -> Result<ParsedStunMessage, String> {
    let deadline = tokio::time::Instant::now() + timeout;
    let mut hdr = [0u8; 20];
    loop {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        if rem.is_zero() {
            return Err("TURN TLS response timed out".to_string());
        }
        tokio::time::timeout(rem, stream.read_exact(&mut hdr))
            .await
            .map_err(|_| "TURN TLS response timed out".to_string())?
            .map_err(|e| format!("TURN TLS read failed: {e}"))?;
        let attr_len = u16::from_be_bytes([hdr[2], hdr[3]]) as usize;
        if attr_len > 4096 {
            return Err("TURN TLS response too large".to_string());
        }
        let mut full = Vec::with_capacity(20 + attr_len);
        full.extend_from_slice(&hdr);
        full.resize(20 + attr_len, 0);
        if attr_len > 0 {
            let rem2 = deadline.saturating_duration_since(tokio::time::Instant::now());
            tokio::time::timeout(rem2, stream.read_exact(&mut full[20..]))
                .await
                .map_err(|_| "TURN TLS body timed out".to_string())?
                .map_err(|e| format!("TURN TLS body read failed: {e}"))?;
        }
        if let Some(parsed) = parse_stun_message(&full) {
            if &parsed.tx_id == expected_tx {
                return Ok(parsed);
            }
        }
    }
}

pub struct ParsedStunMessage {
    pub msg_type: u16,
    pub tx_id: [u8; 12],
    pub realm: Option<String>,
    pub nonce: Option<String>,
    pub error_code: Option<u16>,
    pub lifetime: Option<u32>,
    pub relayed_addr: Option<SocketAddr>,
    pub peer_addr: Option<SocketAddr>,
    pub data: Option<Vec<u8>>,
}

pub fn parse_stun_message(buf: &[u8]) -> Option<ParsedStunMessage> {
    if buf.len() < 20 || (buf[0] & 0xC0) != 0 {
        return None;
    }
    let cookie = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]);
    if cookie != STUN_MAGIC_COOKIE {
        return None;
    }
    let msg_type = u16::from_be_bytes([buf[0], buf[1]]);
    let attr_len = u16::from_be_bytes([buf[2], buf[3]]) as usize;
    if buf.len() < 20 + attr_len {
        return None;
    }
    let mut tx_id = [0u8; 12];
    tx_id.copy_from_slice(&buf[8..20]);

    let mut out = ParsedStunMessage {
        msg_type,
        tx_id,
        realm: None,
        nonce: None,
        error_code: None,
        lifetime: None,
        relayed_addr: None,
        peer_addr: None,
        data: None,
    };

    let mut pos = 20;
    let end = 20 + attr_len;
    while pos + 4 <= end {
        let a_type = u16::from_be_bytes([buf[pos], buf[pos + 1]]);
        let a_len = u16::from_be_bytes([buf[pos + 2], buf[pos + 3]]) as usize;
        pos += 4;
        if pos + a_len > end {
            break;
        }
        let val = &buf[pos..pos + a_len];
        match a_type {
            ATTR_REALM => {
                out.realm = std::str::from_utf8(val).ok().map(ToOwned::to_owned);
            }
            ATTR_NONCE => {
                out.nonce = std::str::from_utf8(val).ok().map(ToOwned::to_owned);
            }
            ATTR_ERROR_CODE if val.len() >= 4 => {
                let class = (val[2] & 0x07) as u16;
                let number = val[3] as u16;
                out.error_code = Some(class * 100 + number);
            }
            ATTR_LIFETIME if val.len() >= 4 => {
                out.lifetime = Some(u32::from_be_bytes([val[0], val[1], val[2], val[3]]));
            }
            ATTR_XOR_RELAYED_ADDRESS => {
                out.relayed_addr = decode_xor_addr(val, &tx_id);
            }
            ATTR_XOR_PEER_ADDRESS => {
                out.peer_addr = decode_xor_addr(val, &tx_id);
            }
            ATTR_DATA => {
                out.data = Some(val.to_vec());
            }
            _ => {}
        }
        let padded = (a_len + 3) & !3;
        pos += padded;
    }
    Some(out)
}

pub fn is_stun_data_indication(buf: &[u8]) -> Option<(SocketAddr, Vec<u8>)> {
    let parsed = parse_stun_message(buf)?;
    if parsed.msg_type == MSG_DATA_IND {
        return Some((parsed.peer_addr?, parsed.data?));
    }
    None
}

pub fn build_stun_message(
    msg_type: u16,
    tx_id: &[u8; 12],
    attrs: &[(u16, Vec<u8>)],
    integrity_key: Option<&[u8; 16]>,
) -> Vec<u8> {
    let mut body = Vec::with_capacity(128);
    for (t, v) in attrs {
        body.extend_from_slice(&t.to_be_bytes());
        body.extend_from_slice(&(v.len() as u16).to_be_bytes());
        body.extend_from_slice(v);
        let pad = (4 - (v.len() % 4)) % 4;
        body.extend(std::iter::repeat_n(0u8, pad));
    }
    let total_len_with_mi = body.len() + if integrity_key.is_some() { 24 } else { 0 };
    let mut pkt = Vec::with_capacity(20 + total_len_with_mi);
    pkt.extend_from_slice(&msg_type.to_be_bytes());
    pkt.extend_from_slice(&(total_len_with_mi as u16).to_be_bytes());
    pkt.extend_from_slice(&STUN_MAGIC_COOKIE.to_be_bytes());
    pkt.extend_from_slice(tx_id);
    pkt.extend_from_slice(&body);

    if let Some(key) = integrity_key {
        let mac = hmac_sha1(key, &pkt);
        pkt.extend_from_slice(&ATTR_MESSAGE_INTEGRITY.to_be_bytes());
        pkt.extend_from_slice(&20u16.to_be_bytes());
        pkt.extend_from_slice(&mac);
    }
    pkt
}

fn encode_channel_number(ch: u16) -> Vec<u8> {
    let mut v = Vec::with_capacity(4);
    v.extend_from_slice(&ch.to_be_bytes());
    v.extend_from_slice(&[0u8, 0u8]);
    v
}

fn encode_xor_addr(addr: SocketAddr, tx_id: &[u8; 12]) -> Vec<u8> {
    let cookie = STUN_MAGIC_COOKIE.to_be_bytes();
    let port_x = addr.port() ^ ((STUN_MAGIC_COOKIE >> 16) as u16);
    match addr {
        SocketAddr::V4(v4) => {
            let oct = v4.ip().octets();
            vec![
                0x00,
                0x01,
                (port_x >> 8) as u8,
                (port_x & 0xFF) as u8,
                oct[0] ^ cookie[0],
                oct[1] ^ cookie[1],
                oct[2] ^ cookie[2],
                oct[3] ^ cookie[3],
            ]
        }
        SocketAddr::V6(v6) => {
            let oct = v6.ip().octets();
            let mut out = Vec::with_capacity(20);
            out.extend_from_slice(&[0x00, 0x02, (port_x >> 8) as u8, (port_x & 0xFF) as u8]);
            for i in 0..4 {
                out.push(oct[i] ^ cookie[i]);
            }
            for i in 0..12 {
                out.push(oct[4 + i] ^ tx_id[i]);
            }
            out
        }
    }
}

fn decode_xor_addr(val: &[u8], tx_id: &[u8; 12]) -> Option<SocketAddr> {
    if val.len() < 4 {
        return None;
    }
    let family = val[1];
    let port = u16::from_be_bytes([val[2], val[3]]) ^ ((STUN_MAGIC_COOKIE >> 16) as u16);
    let cookie = STUN_MAGIC_COOKIE.to_be_bytes();
    match family {
        0x01 if val.len() >= 8 => {
            let ip = Ipv4Addr::new(
                val[4] ^ cookie[0],
                val[5] ^ cookie[1],
                val[6] ^ cookie[2],
                val[7] ^ cookie[3],
            );
            Some(SocketAddr::new(IpAddr::V4(ip), port))
        }
        0x02 if val.len() >= 20 => {
            let mut oct = [0u8; 16];
            for i in 0..4 {
                oct[i] = val[4 + i] ^ cookie[i];
            }
            for i in 0..12 {
                oct[4 + i] = val[8 + i] ^ tx_id[i];
            }
            Some(SocketAddr::new(IpAddr::V6(Ipv6Addr::from(oct)), port))
        }
        _ => None,
    }
}

fn random_tx_id() -> [u8; 12] {
    let mut id = [0u8; 12];
    epilod_core::p2p::fill_random_bytes(&mut id);
    id
}

pub fn compute_long_term_key(username: &str, realm: &str, password: &str) -> [u8; 16] {
    let input = format!("{username}:{realm}:{password}");
    md5_digest(input.as_bytes())
}

// --- Compact, self-contained RFC 1321 MD5 & RFC 2104 HMAC-SHA1 (for STUN/TURN auth) ---

fn md5_digest(data: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5,
        9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10,
        15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];
    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let (mut a0, mut b0, mut c0, mut d0) =
        (0x67452301u32, 0xefcdab89u32, 0x98badcfeu32, 0x10325476u32);
    for chunk in msg.as_chunks::<64>().0 {
        let mut m = [0u32; 16];
        for (i, w) in m.iter_mut().enumerate() {
            *w = u32::from_le_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let tmp = d;
            d = c;
            c = b;
            b = b.wrapping_add(
                a.wrapping_add(f)
                    .wrapping_add(K[i])
                    .wrapping_add(m[g])
                    .rotate_left(S[i]),
            );
            a = tmp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }
    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let (mut h0, mut h1, mut h2, mut h3, mut h4) = (
        0x67452301u32,
        0xefcdab89u32,
        0x98badcfeu32,
        0x10325476u32,
        0xc3d2e1f0u32,
    );
    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5a827999u32),
                20..=39 => (b ^ c ^ d, 0x6ed9eba1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdcu32),
                _ => (b ^ c ^ d, 0xca62c1d6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }
    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

pub fn hmac_sha1(key: &[u8], data: &[u8]) -> [u8; 20] {
    let mut k_pad = [0u8; 64];
    if key.len() > 64 {
        let hk = sha1_digest(key);
        k_pad[..20].copy_from_slice(&hk);
    } else {
        k_pad[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k_pad[i];
        opad[i] ^= k_pad[i];
    }
    let mut inner = Vec::with_capacity(64 + data.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(data);
    let inner_hash = sha1_digest(&inner);

    let mut outer = Vec::with_capacity(64 + 20);
    outer.extend_from_slice(&opad);
    outer.extend_from_slice(&inner_hash);
    sha1_digest(&outer)
}

/// Verifies RFC 5389 §15.4 `MESSAGE-INTEGRITY` (HMAC-SHA1) on an incoming STUN/TURN response.
pub fn verify_stun_message_integrity(buf: &[u8], key: &[u8; 16]) -> bool {
    if buf.len() < 20 || (buf[0] & 0xC0) != 0 {
        return false;
    }
    let attr_len = u16::from_be_bytes([buf[2], buf[3]]) as usize;
    let end = 20 + attr_len;
    if buf.len() < end {
        return false;
    }
    let mut pos = 20;
    while pos + 4 <= end {
        let a_type = u16::from_be_bytes([buf[pos], buf[pos + 1]]);
        let a_len = u16::from_be_bytes([buf[pos + 2], buf[pos + 3]]) as usize;
        let val_start = pos + 4;
        if val_start + a_len > end {
            return false;
        }
        if a_type == ATTR_MESSAGE_INTEGRITY {
            if a_len != 20 {
                return false;
            }
            let adjusted_attr_len = (pos + 24 - 20) as u16;
            let mut prefix = Vec::with_capacity(pos);
            prefix.extend_from_slice(&buf[..pos]);
            prefix[2..4].copy_from_slice(&adjusted_attr_len.to_be_bytes());
            let expected = hmac_sha1(key, &prefix);
            let actual = &buf[val_start..val_start + 20];
            let mut diff = 0u8;
            for i in 0..20 {
                diff |= expected[i] ^ actual[i];
            }
            return diff == 0;
        }
        pos = val_start + ((a_len + 3) & !3);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn md5_and_hmac_sha1_match_rfc_vectors() {
        // RFC 1321: MD5("abc") = 900150983cd24fb0d6963f7d28e17f72
        assert_eq!(
            epilod_core::ed25519::encode_hex(&md5_digest(b"abc")),
            "900150983cd24fb0d6963f7d28e17f72"
        );
        // RFC 2202: HMAC-SHA1("Jefe", "what do ya want for nothing?") = effcdf6ae5eb2fa2d27416d5f184df9c259a7c79
        assert_eq!(
            epilod_core::ed25519::encode_hex(&hmac_sha1(b"Jefe", b"what do ya want for nothing?")),
            "effcdf6ae5eb2fa2d27416d5f184df9c259a7c79"
        );
    }

    #[test]
    fn channel_data_wrap_unwrap_and_url_parse() {
        let frame = TurnAllocation::wrap_channel_data(0x4001, b"hello", false);
        let (ch, body) = TurnAllocation::unwrap_channel_data(&frame).unwrap();
        assert_eq!(ch, 0x4001);
        assert_eq!(body, b"hello");

        assert_eq!(
            parse_turn_url("turn:turn.cloudflare.com:3478?transport=udp"),
            Some((
                TurnTransportMode::Udp,
                "turn.cloudflare.com".to_string(),
                3478
            ))
        );
        assert_eq!(
            parse_turn_url("turns:turn.cloudflare.com:443?transport=tcp"),
            Some((
                TurnTransportMode::Tls,
                "turn.cloudflare.com".to_string(),
                443
            ))
        );
        assert_eq!(
            parse_turn_url("turn:turn.cloudflare.com:3478?transport=tcp"),
            None
        );
    }

    #[tokio::test]
    async fn turn_udp_allocate_channel_bind_and_refresh_roundtrip() {
        // Spin up a local mock TURN UDP server to verify full 401 -> Auth Allocate -> ChannelBind -> ChannelData -> Refresh(0)
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.77:54321".parse().unwrap();
        let peer_addr: SocketAddr = "203.0.113.9:40000".parse().unwrap();

        let srv_task = tokio::spawn(async move {
            let mut buf = [0u8; 1500];
            // 1. Unauth Allocate -> 401
            let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
            let p1 = parse_stun_message(&buf[..n]).unwrap();
            assert_eq!(p1.msg_type, MSG_ALLOCATE_REQ);
            let err_pkt = build_stun_message(
                MSG_ALLOCATE_ERR,
                &p1.tx_id,
                &[
                    (ATTR_ERROR_CODE, vec![0, 0, 4, 1]),
                    (ATTR_REALM, b"cloudflare.com".to_vec()),
                    (ATTR_NONCE, b"nonce123".to_vec()),
                ],
                None,
            );
            srv.send_to(&err_pkt, cli).await.unwrap();

            // 2. Auth Allocate -> 200 OK with XOR-RELAYED-ADDRESS
            let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
            let p2 = parse_stun_message(&buf[..n]).unwrap();
            assert_eq!(p2.msg_type, MSG_ALLOCATE_REQ);
            let ok_pkt = build_stun_message(
                MSG_ALLOCATE_OK,
                &p2.tx_id,
                &[
                    (
                        ATTR_XOR_RELAYED_ADDRESS,
                        encode_xor_addr(relayed, &p2.tx_id),
                    ),
                    (ATTR_LIFETIME, 600u32.to_be_bytes().to_vec()),
                ],
                None,
            );
            srv.send_to(&ok_pkt, cli).await.unwrap();

            // 3. ChannelBind -> 0x0109 OK -> ChannelData -> Refresh(0)
            let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
            let p3 = parse_stun_message(&buf[..n]).unwrap();
            assert_eq!(p3.msg_type, MSG_CHANNEL_BIND_REQ);
            let bind_ok = build_stun_message(MSG_CHANNEL_BIND_OK, &p3.tx_id, &[], None);
            srv.send_to(&bind_ok, cli).await.unwrap();

            let (n, _) = srv.recv_from(&mut buf).await.unwrap();
            let (ch, payload) = TurnAllocation::unwrap_channel_data(&buf[..n]).unwrap();
            assert_eq!(ch, 0x4000);
            assert_eq!(payload, b"encrypted-opus-frame");

            let (n, _) = srv.recv_from(&mut buf).await.unwrap();
            let p4 = parse_stun_message(&buf[..n]).unwrap();
            assert_eq!(p4.msg_type, MSG_REFRESH_REQ);
            assert_eq!(p4.lifetime, Some(0));
        });

        let cli_sock = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let urls = vec![format!("turn:{srv_addr}?transport=udp")];
        let mut alloc = allocate_turn_udp(cli_sock, &urls, "u1", "pass1")
            .await
            .unwrap();
        assert_eq!(alloc.relayed_addr, relayed);
        alloc
            .send_to_peer(peer_addr, b"encrypted-opus-frame")
            .await
            .unwrap();
        alloc.refresh(0).await.unwrap();
        srv_task.await.unwrap();
    }

    #[tokio::test]
    async fn turn_dedicated_udp_nonce_rotation_and_refresh_all_bindings() {
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.88:55555".parse().unwrap();
        let p1_addr: SocketAddr = "203.0.113.10:40001".parse().unwrap();
        let p2_addr: SocketAddr = "203.0.113.11:40002".parse().unwrap();

        let srv_task = tokio::spawn(async move {
            let mut buf = [0u8; 1500];
            // 1. Unauth Allocate -> 401
            let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
            let q1 = parse_stun_message(&buf[..n]).unwrap();
            let err1 = build_stun_message(
                MSG_ALLOCATE_ERR,
                &q1.tx_id,
                &[
                    (ATTR_ERROR_CODE, vec![0, 0, 4, 1]),
                    (ATTR_REALM, b"cloudflare.com".to_vec()),
                    (ATTR_NONCE, b"nonce-old".to_vec()),
                ],
                None,
            );
            srv.send_to(&err1, cli).await.unwrap();

            // 2. Auth Allocate -> 200 OK
            let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
            let q2 = parse_stun_message(&buf[..n]).unwrap();
            let ok2 = build_stun_message(
                MSG_ALLOCATE_OK,
                &q2.tx_id,
                &[
                    (
                        ATTR_XOR_RELAYED_ADDRESS,
                        encode_xor_addr(relayed, &q2.tx_id),
                    ),
                    (ATTR_LIFETIME, 600u32.to_be_bytes().to_vec()),
                ],
                None,
            );
            srv.send_to(&ok2, cli).await.unwrap();

            // 3. Two ChannelBind requests (send 0x0109 OK with MESSAGE-INTEGRITY) + refresh_all_bindings
            let ltk = compute_long_term_key("u2", "cloudflare.com", "pass2");
            for i in 0..4 {
                let (n, cli_b) = srv.recv_from(&mut buf).await.unwrap();
                let m = parse_stun_message(&buf[..n]).unwrap();
                assert_eq!(m.msg_type, MSG_CHANNEL_BIND_REQ);
                if i < 2 {
                    let ok = build_stun_message(MSG_CHANNEL_BIND_OK, &m.tx_id, &[], Some(&ltk));
                    srv.send_to(&ok, cli_b).await.unwrap();
                }
            }

            // 4. Server sends 438 Stale Nonce -> client reader must forward "nonce-new"
            let stale_err = build_stun_message(
                0x0114, // Refresh Error Response
                &random_tx_id(),
                &[
                    (ATTR_ERROR_CODE, vec![0, 0, 4, 38]),
                    (ATTR_REALM, b"cloudflare.com".to_vec()),
                    (ATTR_NONCE, b"nonce-new".to_vec()),
                ],
                None,
            );
            srv.send_to(&stale_err, cli).await.unwrap();
        });

        let urls = vec![format!("turn:{srv_addr}?transport=udp")];
        let mut alloc = allocate_turn_udp_dedicated(&urls, "u2", "pass2")
            .await
            .unwrap();
        assert_eq!(alloc.relayed_addr, relayed);
        alloc.bind_peer_channel(p1_addr).await.unwrap();
        alloc.bind_peer_channel(p2_addr).await.unwrap();
        alloc.refresh_all_bindings().await.unwrap();

        srv_task.await.unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(
            alloc.apply_nonce_updates(),
            "438 Stale Nonce must rotate nonce"
        );
        assert_eq!(alloc.nonce, "nonce-new");
        assert_eq!(
            alloc.channel_for(p1_addr),
            Some(0x4000),
            "confirmed channel mapping is preserved during nonce rotation (RFC 5766 §11.2)"
        );
        assert_eq!(
            alloc.pending_binds.get(&p1_addr).map(|p| p.channel),
            Some(0x4000),
            "re-bind after 438 must reuse the exact same channel number"
        );
    }

    #[test]
    fn drain_tls_turn_frame_handles_fragmented_stun_and_channel_data() {
        let (tx_in, mut rx_in) = mpsc::channel(8);
        let (nonce_tx, mut nonce_rx) = mpsc::channel(4);
        let srv: SocketAddr = "192.0.2.1:443".parse().unwrap();

        // Build a 438 Stale Nonce STUN message and feed only the first 10 bytes (fragmented TCP read)
        let stun_pkt = build_stun_message(
            0x0114,
            &[7u8; 12],
            &[
                (ATTR_ERROR_CODE, vec![0, 0, 4, 38]),
                (ATTR_NONCE, b"fresh-tls-nonce".to_vec()),
            ],
            None,
        );
        assert_eq!(
            drain_tls_turn_frame(&stun_pkt[..10], &tx_in, &nonce_tx, None, None, srv),
            None,
            "partial STUN header (<20 bytes) must wait for more TCP bytes, not drop 1 byte"
        );
        assert_eq!(
            drain_tls_turn_frame(&stun_pkt, &tx_in, &nonce_tx, None, None, srv),
            Some(stun_pkt.len())
        );
        assert_eq!(nonce_rx.try_recv().ok().as_deref(), Some("fresh-tls-nonce"));

        // Fragmented padded ChannelData frame over TLS
        let cd = TurnAllocation::wrap_channel_data(0x4000, b"abc", true);
        assert_eq!(cd.len(), 8); // 4 hdr + 3 payload + 1 pad
        assert_eq!(
            drain_tls_turn_frame(&cd[..6], &tx_in, &nonce_tx, None, None, srv),
            None
        );
        assert_eq!(
            drain_tls_turn_frame(&cd, &tx_in, &nonce_tx, None, None, srv),
            Some(8)
        );
        let (from, raw) = rx_in.try_recv().unwrap();
        assert_eq!(from, srv);
        assert_eq!(
            TurnAllocation::unwrap_channel_data(&raw),
            Some((0x4000, &b"abc"[..]))
        );
    }

    async fn spawn_mock_udp_turn_base() -> (UdpSocket, SocketAddr, SocketAddr, TurnAllocation) {
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.77:54321".parse().unwrap();

        let srv_clone = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        drop(srv_clone);

        let urls = vec![format!("turn:{srv_addr}?transport=udp")];
        let alloc_fut = allocate_turn_udp_dedicated(&urls, "u1", "pass1");

        let srv_fut = async {
            let mut buf = [0u8; 1500];
            let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
            let q1 = parse_stun_message(&buf[..n]).unwrap();
            let err1 = build_stun_message(
                MSG_ALLOCATE_ERR,
                &q1.tx_id,
                &[
                    (ATTR_ERROR_CODE, vec![0, 0, 4, 1]),
                    (ATTR_REALM, b"cloudflare.com".to_vec()),
                    (ATTR_NONCE, b"nonce-1".to_vec()),
                ],
                None,
            );
            srv.send_to(&err1, cli).await.unwrap();

            let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
            let q2 = parse_stun_message(&buf[..n]).unwrap();
            let ok2 = build_stun_message(
                MSG_ALLOCATE_OK,
                &q2.tx_id,
                &[
                    (
                        ATTR_XOR_RELAYED_ADDRESS,
                        encode_xor_addr(relayed, &q2.tx_id),
                    ),
                    (ATTR_LIFETIME, 600u32.to_be_bytes().to_vec()),
                ],
                None,
            );
            srv.send_to(&ok2, cli).await.unwrap();
            cli
        };

        let (alloc_res, cli_addr) = tokio::join!(alloc_fut, srv_fut);
        (srv, srv_addr, cli_addr, alloc_res.unwrap())
    }

    #[tokio::test]
    async fn turn_channel_bind_is_not_ready_before_success_response() {
        let (srv, _srv_addr, _cli_addr, mut alloc) = spawn_mock_udp_turn_base().await;
        let peer_addr: SocketAddr = "203.0.113.10:40001".parse().unwrap();

        let st = alloc.request_bind_peer_channel(peer_addr).await.unwrap();
        assert_eq!(st, ChannelBindStatus::Pending);
        assert!(
            alloc.channel_for(peer_addr).is_none(),
            "must not confirm before 0x0109"
        );
        assert!(alloc.pending_binds.contains_key(&peer_addr));

        let mut buf = [0u8; 1500];
        let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
        let req = parse_stun_message(&buf[..n]).unwrap();
        assert_eq!(req.msg_type, MSG_CHANNEL_BIND_REQ);

        let ltk = compute_long_term_key("u1", "cloudflare.com", "pass1");
        let ok = build_stun_message(MSG_CHANNEL_BIND_OK, &req.tx_id, &[], Some(&ltk));
        srv.send_to(&ok, cli).await.unwrap();

        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(alloc.process_bind_replies());
        assert_eq!(alloc.channel_for(peer_addr), Some(0x4000));
        assert!(!alloc.pending_binds.contains_key(&peer_addr));
    }

    #[tokio::test]
    async fn turn_channel_bind_confirms_only_matching_transaction() {
        let (srv, _srv_addr, _cli_addr, mut alloc) = spawn_mock_udp_turn_base().await;
        let peer_addr: SocketAddr = "203.0.113.11:40002".parse().unwrap();
        alloc.request_bind_peer_channel(peer_addr).await.unwrap();

        let mut buf = [0u8; 1500];
        let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
        let req = parse_stun_message(&buf[..n]).unwrap();
        let ltk = compute_long_term_key("u1", "cloudflare.com", "pass1");

        // Wrong transaction ID must be ignored
        let wrong_tx = [0x99u8; 12];
        let bad_ok = build_stun_message(MSG_CHANNEL_BIND_OK, &wrong_tx, &[], Some(&ltk));
        srv.send_to(&bad_ok, cli).await.unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(!alloc.process_bind_replies());
        assert!(alloc.channel_for(peer_addr).is_none());

        // Invalid MESSAGE-INTEGRITY with matching tx_id must also be rejected
        let bad_key = [0x11u8; 16];
        let forged_ok = build_stun_message(MSG_CHANNEL_BIND_OK, &req.tx_id, &[], Some(&bad_key));
        srv.send_to(&forged_ok, cli).await.unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(!alloc.process_bind_replies());
        assert!(alloc.channel_for(peer_addr).is_none());

        // Matching tx_id + valid MESSAGE-INTEGRITY confirms
        let good_ok = build_stun_message(MSG_CHANNEL_BIND_OK, &req.tx_id, &[], Some(&ltk));
        srv.send_to(&good_ok, cli).await.unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(alloc.process_bind_replies());
        assert_eq!(alloc.channel_for(peer_addr), Some(0x4000));
    }

    #[tokio::test]
    async fn turn_channel_bind_retries_when_first_udp_request_dropped() {
        let (srv, _srv_addr, _cli_addr, mut alloc) = spawn_mock_udp_turn_base().await;
        let peer_addr: SocketAddr = "203.0.113.12:40003".parse().unwrap();
        alloc.request_bind_peer_channel(peer_addr).await.unwrap();

        let mut buf = [0u8; 1500];
        let (n, _cli) = srv.recv_from(&mut buf).await.unwrap();
        let first_req = parse_stun_message(&buf[..n]).unwrap();
        assert_eq!(first_req.msg_type, MSG_CHANNEL_BIND_REQ);
        // Simulate first UDP request dropped (no 0x0109 sent)

        tokio::time::sleep(CHANNEL_BIND_RETRY_INTERVAL + Duration::from_millis(40)).await;
        alloc.poll_pending_binds().await.unwrap();

        let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
        let retry_req = parse_stun_message(&buf[..n]).unwrap();
        assert_eq!(retry_req.msg_type, MSG_CHANNEL_BIND_REQ);
        assert_ne!(retry_req.tx_id, first_req.tx_id);
        assert_eq!(
            alloc.pending_binds.get(&peer_addr).unwrap().channel,
            0x4000,
            "must reuse same channel"
        );
        assert_eq!(alloc.pending_binds.get(&peer_addr).unwrap().attempts, 2);

        let ltk = compute_long_term_key("u1", "cloudflare.com", "pass1");
        let ok = build_stun_message(MSG_CHANNEL_BIND_OK, &retry_req.tx_id, &[], Some(&ltk));
        srv.send_to(&ok, cli).await.unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(alloc.poll_pending_binds().await.unwrap());
        assert_eq!(alloc.channel_for(peer_addr), Some(0x4000));
    }

    #[tokio::test]
    async fn turn_channel_bind_stops_after_bounded_retries() {
        let (srv, _srv_addr, _cli_addr, mut alloc) = spawn_mock_udp_turn_base().await;
        let peer_addr: SocketAddr = "203.0.113.13:40004".parse().unwrap();
        alloc.request_bind_peer_channel(peer_addr).await.unwrap();

        let mut buf = [0u8; 1500];
        let _ = srv.recv_from(&mut buf).await.unwrap(); // attempt 1

        // Attempt 2
        tokio::time::sleep(CHANNEL_BIND_RETRY_INTERVAL + Duration::from_millis(30)).await;
        alloc.poll_pending_binds().await.unwrap();
        let _ = srv.recv_from(&mut buf).await.unwrap();

        // Attempt 3
        tokio::time::sleep(CHANNEL_BIND_RETRY_INTERVAL + Duration::from_millis(30)).await;
        alloc.poll_pending_binds().await.unwrap();
        let _ = srv.recv_from(&mut buf).await.unwrap();
        assert_eq!(alloc.pending_binds.get(&peer_addr).unwrap().attempts, 3);

        // After 3 attempts, 4th poll exhausts and moves to failed_binds without confirming
        tokio::time::sleep(CHANNEL_BIND_RETRY_INTERVAL + Duration::from_millis(30)).await;
        let changed = alloc.poll_pending_binds().await.unwrap();
        assert!(changed);
        assert!(alloc.channel_for(peer_addr).is_none());
        assert!(alloc.failed_binds.contains_key(&peer_addr));
        assert!(alloc.request_bind_peer_channel(peer_addr).await.is_err());
    }

    #[tokio::test]
    async fn failed_bind_cooldown_recovers_and_sets_recent_bind_failure_flag() {
        let (_srv, _srv_addr, _cli_addr, mut alloc) = spawn_mock_udp_turn_base().await;
        let peer_addr: SocketAddr = "203.0.113.18:40009".parse().unwrap();

        assert!(alloc.request_bind_peer_channel(peer_addr).await.is_ok());
        // Exhaust via poll_pending_binds
        if let Some(pending) = alloc.pending_binds.get_mut(&peer_addr) {
            pending.attempts = CHANNEL_BIND_MAX_ATTEMPTS;
            pending.sent_at =
                Instant::now() - CHANNEL_BIND_RETRY_INTERVAL - Duration::from_millis(50);
        }
        assert!(alloc.poll_pending_binds().await.unwrap());
        assert!(alloc.failed_binds.contains_key(&peer_addr));
        assert!(alloc.take_recent_bind_failure());
        assert!(!alloc.take_recent_bind_failure());
        // Still cooling down
        assert!(alloc.request_bind_peer_channel(peer_addr).await.is_err());
        // Expire cooldown -> retry allowed
        alloc.failed_binds.insert(
            peer_addr,
            Instant::now() - CHANNEL_BIND_FAILURE_COOLDOWN - Duration::from_secs(1),
        );
        assert!(matches!(
            alloc.request_bind_peer_channel(peer_addr).await.unwrap(),
            ChannelBindStatus::Pending
        ));
        assert!(!alloc.failed_binds.contains_key(&peer_addr));
    }

    #[tokio::test]
    async fn turn_channel_bind_handles_out_of_order_responses() {
        let (srv, _srv_addr, _cli_addr, mut alloc) = spawn_mock_udp_turn_base().await;
        let p1: SocketAddr = "203.0.113.14:40005".parse().unwrap();
        let p2: SocketAddr = "203.0.113.15:40006".parse().unwrap();
        alloc.request_bind_peer_channel(p1).await.unwrap();
        alloc.request_bind_peer_channel(p2).await.unwrap();

        let mut buf = [0u8; 1500];
        let (n1, cli) = srv.recv_from(&mut buf).await.unwrap();
        let r1 = parse_stun_message(&buf[..n1]).unwrap();
        let (n2, _) = srv.recv_from(&mut buf).await.unwrap();
        let r2 = parse_stun_message(&buf[..n2]).unwrap();

        let ltk = compute_long_term_key("u1", "cloudflare.com", "pass1");
        // Confirm p2 BEFORE p1 (out-of-order)
        srv.send_to(
            &build_stun_message(MSG_CHANNEL_BIND_OK, &r2.tx_id, &[], Some(&ltk)),
            cli,
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(alloc.process_bind_replies());
        assert_eq!(alloc.channel_for(p2), Some(0x4001));
        assert!(alloc.channel_for(p1).is_none());

        // Now confirm p1
        srv.send_to(
            &build_stun_message(MSG_CHANNEL_BIND_OK, &r1.tx_id, &[], Some(&ltk)),
            cli,
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(alloc.process_bind_replies());
        assert_eq!(alloc.channel_for(p1), Some(0x4000));
        assert_eq!(alloc.channel_for(p2), Some(0x4001));
    }

    #[tokio::test]
    async fn turn_channel_bind_handles_duplicate_success_response() {
        let (srv, _srv_addr, _cli_addr, mut alloc) = spawn_mock_udp_turn_base().await;
        let peer_addr: SocketAddr = "203.0.113.16:40007".parse().unwrap();
        alloc.request_bind_peer_channel(peer_addr).await.unwrap();

        let mut buf = [0u8; 1500];
        let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
        let req = parse_stun_message(&buf[..n]).unwrap();
        let ltk = compute_long_term_key("u1", "cloudflare.com", "pass1");
        let ok = build_stun_message(MSG_CHANNEL_BIND_OK, &req.tx_id, &[], Some(&ltk));

        srv.send_to(&ok, cli).await.unwrap();
        srv.send_to(&ok, cli).await.unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(alloc.process_bind_replies());
        assert_eq!(alloc.channel_for(peer_addr), Some(0x4000));
        assert_eq!(alloc.peer_channels.len(), 1);
    }

    #[tokio::test]
    async fn turn_channel_bind_handles_438_stale_nonce_without_false_confirmation() {
        let (srv, _srv_addr, _cli_addr, mut alloc) = spawn_mock_udp_turn_base().await;
        let peer_addr: SocketAddr = "203.0.113.17:40008".parse().unwrap();
        alloc.request_bind_peer_channel(peer_addr).await.unwrap();

        let mut buf = [0u8; 1500];
        let (n, cli) = srv.recv_from(&mut buf).await.unwrap();
        let req1 = parse_stun_message(&buf[..n]).unwrap();

        // Server rejects with 438 Stale Nonce
        let err_438 = build_stun_message(
            MSG_CHANNEL_BIND_ERR,
            &req1.tx_id,
            &[
                (ATTR_ERROR_CODE, vec![0, 0, 4, 38]),
                (ATTR_REALM, b"cloudflare.com".to_vec()),
                (ATTR_NONCE, b"nonce-fresh".to_vec()),
            ],
            None,
        );
        srv.send_to(&err_438, cli).await.unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;

        // Poll updates nonce, flags needs_refresh_after_nonce for Refresh(600), and retries without burning attempts
        alloc.poll_pending_binds().await.unwrap();
        assert!(alloc.channel_for(peer_addr).is_none());
        assert_eq!(alloc.nonce, "nonce-fresh");
        assert!(
            alloc.take_needs_refresh_after_nonce(),
            "438 during poll_pending_binds must preserve Refresh(600) signal"
        );
        assert!(
            !alloc.take_needs_refresh_after_nonce(),
            "flag clears once consumed"
        );

        let (n2, cli2) = srv.recv_from(&mut buf).await.unwrap();
        let req2 = parse_stun_message(&buf[..n2]).unwrap();
        assert_eq!(req2.msg_type, MSG_CHANNEL_BIND_REQ);

        let ltk = compute_long_term_key("u1", "cloudflare.com", "pass1");
        srv.send_to(
            &build_stun_message(MSG_CHANNEL_BIND_OK, &req2.tx_id, &[], Some(&ltk)),
            cli2,
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(alloc.poll_pending_binds().await.unwrap());
        assert_eq!(alloc.channel_for(peer_addr), Some(0x4000));
    }

    #[tokio::test]
    async fn turn_tls_channel_bind_requires_success_confirmation() {
        // Note: exercises drain_tls_turn_frame + process_bind_replies over mpsc channels (no live TLS socket).
        let srv: SocketAddr = "192.0.2.1:443".parse().unwrap();
        let relayed: SocketAddr = "198.51.100.2:40000".parse().unwrap();
        let peer_addr: SocketAddr = "203.0.113.18:40009".parse().unwrap();
        let (tx_out, mut rx_out) = mpsc::channel::<Vec<u8>>(16);
        let (tx_in, _rx_in) = mpsc::channel::<(SocketAddr, Vec<u8>)>(16);
        let (nonce_tx, nonce_rx) = mpsc::channel::<String>(4);
        let (bind_tx, bind_rx) = mpsc::channel::<ChannelBindReply>(16);

        let mut alloc = TurnAllocation {
            mode: TurnTransportMode::Tls,
            server_addr: srv,
            relayed_addr: relayed,
            username: "u1".to_string(),
            credential: "pass1".to_string(),
            realm: "cloudflare.com".to_string(),
            nonce: "n1".to_string(),
            sink: TurnTransportSink::Tls { tx: tx_out },
            lifetime_secs: 600,
            last_refresh_at: Instant::now(),
            last_bindings_refresh_at: Instant::now(),
            peer_channels: HashMap::new(),
            channel_peers: HashMap::new(),
            assigned_channels: HashMap::new(),
            pending_binds: HashMap::new(),
            failed_binds: HashMap::new(),
            recent_bind_failure: false,
            next_channel: 0x4000,
            tls_rx: Some(_rx_in),
            nonce_rx: Some(nonce_rx),
            bind_reply_rx: Some(bind_rx),
            needs_refresh_after_nonce: false,
            created_at: Instant::now(),
            refresh_ok_rx: None,
            last_server_activity_at: Instant::now(),
            pending_health_probe: None,
            health_misses: 0,
        };

        assert_eq!(
            alloc.request_bind_peer_channel(peer_addr).await.unwrap(),
            ChannelBindStatus::Pending
        );
        assert!(alloc.channel_for(peer_addr).is_none());

        let sent_req = rx_out.try_recv().unwrap();
        let parsed_req = parse_stun_message(&sent_req).unwrap();
        assert_eq!(parsed_req.msg_type, MSG_CHANNEL_BIND_REQ);

        let ltk = compute_long_term_key("u1", "cloudflare.com", "pass1");
        let ok = build_stun_message(MSG_CHANNEL_BIND_OK, &parsed_req.tx_id, &[], Some(&ltk));
        assert_eq!(
            drain_tls_turn_frame(&ok, &tx_in, &nonce_tx, Some(&bind_tx), Some(&ltk), srv),
            Some(ok.len())
        );
        assert!(alloc.process_bind_replies());
        assert_eq!(alloc.channel_for(peer_addr), Some(0x4000));
    }

    #[tokio::test]
    async fn replaced_turn_allocation_does_not_reuse_old_confirmed_channels() {
        let srv: SocketAddr = "192.0.2.1:443".parse().unwrap();
        let relayed1: SocketAddr = "198.51.100.1:40000".parse().unwrap();
        let relayed2: SocketAddr = "198.51.100.2:40000".parse().unwrap();
        let peer_addr: SocketAddr = "203.0.113.19:40010".parse().unwrap();

        let (alloc1, _rx1) = TurnAllocation::new_for_test(srv, relayed1, peer_addr, 0x4000);
        assert_eq!(alloc1.channel_for(peer_addr), Some(0x4000));

        // New allocation starts with empty peer_channels / channel_peers
        let (tx_out, _rx_out) = mpsc::channel::<Vec<u8>>(16);
        let mut alloc2 = TurnAllocation {
            mode: TurnTransportMode::Tls,
            server_addr: srv,
            relayed_addr: relayed2,
            username: "u1".to_string(),
            credential: "pass1".to_string(),
            realm: "cloudflare.com".to_string(),
            nonce: "n2".to_string(),
            sink: TurnTransportSink::Tls { tx: tx_out },
            lifetime_secs: 600,
            last_refresh_at: Instant::now(),
            last_bindings_refresh_at: Instant::now(),
            peer_channels: HashMap::new(),
            channel_peers: HashMap::new(),
            assigned_channels: HashMap::new(),
            pending_binds: HashMap::new(),
            failed_binds: HashMap::new(),
            recent_bind_failure: false,
            next_channel: 0x4000,
            tls_rx: None,
            nonce_rx: None,
            bind_reply_rx: None,
            needs_refresh_after_nonce: false,
            created_at: Instant::now(),
            refresh_ok_rx: None,
            last_server_activity_at: Instant::now(),
            pending_health_probe: None,
            health_misses: 0,
        };
        assert!(alloc2.channel_for(peer_addr).is_none());
        // Even if an in-flight reply from alloc1's tx_id arrives on alloc2, it must be rejected
        assert!(!alloc2.handle_bind_reply(ChannelBindReply {
            tx_id: [0xAB; 12],
            error_code: None,
            nonce: None,
        }));
        assert!(alloc2.channel_for(peer_addr).is_none());
    }

    #[tokio::test]
    async fn unconfirmed_channel_never_routes_voice_channel_data() {
        let (_srv, _srv_addr, _cli_addr, mut alloc) = spawn_mock_udp_turn_base().await;
        let peer_addr: SocketAddr = "203.0.113.20:40011".parse().unwrap();
        alloc.request_bind_peer_channel(peer_addr).await.unwrap();
        assert!(alloc.channel_for(peer_addr).is_none());
        assert!(alloc.peer_for_channel(0x4000).is_none());
    }

    #[tokio::test]
    async fn turn_tls_reader_exits_promptly_when_receiver_closed() {
        let srv: SocketAddr = "192.0.2.1:443".parse().unwrap();
        let key = compute_long_term_key("u", "r", "p");
        let (client_stream, mut server_stream) = tokio::io::duplex(4096);
        let (tx_out, mut rx_in, _nonce_rx, _bind_rx, reader_handle) =
            spawn_turn_tls_io(client_stream, srv, key);

        // Normal traffic delivery works while receiver is open.
        let cd = TurnAllocation::wrap_channel_data(0x4000, b"hello-tls", true);
        server_stream.write_all(&cd).await.unwrap();
        let (src, got) = tokio::time::timeout(Duration::from_millis(300), rx_in.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(src, srv);
        assert_eq!(
            TurnAllocation::unwrap_channel_data(&got),
            Some((0x4000, b"hello-tls".as_slice()))
        );

        // Dropping rx_in must wake `tx_in.closed()` and exit the reader task promptly
        // even though `server_stream` has not closed or sent EOF.
        drop(rx_in);
        drop(tx_out);
        tokio::time::timeout(Duration::from_millis(250), reader_handle)
            .await
            .expect("TLS reader task did not exit after rx_in dropped")
            .expect("TLS reader task panicked");
        drop(server_stream);
    }

    #[tokio::test]
    async fn turn_udp_health_detects_silent_blackhole_and_tolerates_delayed_refresh() {
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.77:50000".parse().unwrap();
        let realm = "epilod.test";
        let nonce = "n1";
        let ltk = compute_long_term_key("u", realm, "p");
        let blackhole = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let bh_srv = Arc::clone(&blackhole);

        let srv_task = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            let mut req_count = 0u32;
            loop {
                let Ok((n, cli)) = srv.recv_from(&mut buf).await else {
                    break;
                };
                if let Some(p) = parse_stun_message(&buf[..n]) {
                    req_count += 1;
                    match p.msg_type {
                        MSG_ALLOCATE_REQ if req_count == 1 => {
                            let resp = build_stun_message(
                                MSG_ALLOCATE_ERR,
                                &p.tx_id,
                                &[
                                    (ATTR_ERROR_CODE, vec![0, 0, 4, 1]),
                                    (ATTR_REALM, realm.as_bytes().to_vec()),
                                    (ATTR_NONCE, nonce.as_bytes().to_vec()),
                                ],
                                None,
                            );
                            let _ = srv.send_to(&resp, cli).await;
                        }
                        MSG_ALLOCATE_REQ => {
                            let resp = build_stun_message(
                                MSG_ALLOCATE_OK,
                                &p.tx_id,
                                &[
                                    (ATTR_XOR_RELAYED_ADDRESS, encode_xor_addr(relayed, &p.tx_id)),
                                    (ATTR_LIFETIME, 600u32.to_be_bytes().to_vec()),
                                ],
                                Some(&ltk),
                            );
                            let _ = srv.send_to(&resp, cli).await;
                        }
                        MSG_REFRESH_REQ if !bh_srv.load(std::sync::atomic::Ordering::Relaxed) => {
                            // Delayed response (40ms) within probe_timeout (120ms)
                            tokio::time::sleep(Duration::from_millis(40)).await;
                            let resp = build_stun_message(
                                MSG_REFRESH_OK,
                                &p.tx_id,
                                &[(ATTR_LIFETIME, 600u32.to_be_bytes().to_vec())],
                                Some(&ltk),
                            );
                            let _ = srv.send_to(&resp, cli).await;
                        }
                        _ => {}
                    }
                }
            }
        });

        let urls = vec![format!(
            "turn:{}:{}?transport=udp",
            srv_addr.ip(),
            srv_addr.port()
        )];
        let mut alloc = allocate_turn_udp_dedicated(&urls, "u", "p").await.unwrap();

        // 1. Delayed Refresh response keeps UDP TURN healthy.
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert_eq!(
            alloc
                .poll_udp_health(Duration::from_millis(40), Duration::from_millis(120), 2)
                .await,
            TurnUdpHealth::Healthy
        );
        tokio::time::sleep(Duration::from_millis(70)).await;
        assert_eq!(
            alloc
                .poll_udp_health(Duration::from_millis(40), Duration::from_millis(120), 2)
                .await,
            TurnUdpHealth::Healthy
        );
        assert_eq!(alloc.health_misses, 0);

        // 2. Silent UDP blackhole triggers bounded Refresh probes and returns Dead.
        blackhole.store(true, std::sync::atomic::Ordering::Relaxed);
        let t0 = Instant::now();
        let mut dead = false;
        while t0.elapsed() < Duration::from_secs(2) {
            if alloc
                .poll_udp_health(Duration::from_millis(50), Duration::from_millis(80), 2)
                .await
                == TurnUdpHealth::Dead
            {
                dead = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(dead, "silent TURN UDP blackhole must be detected as Dead");
        assert_eq!(alloc.health_misses, 2);

        srv_task.abort();
    }

    #[tokio::test]
    async fn turn_refresh_ok_rejects_unsolicited_or_unauthenticated_and_restores_on_valid_reply() {
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.78:50001".parse().unwrap();
        let realm = "epilod.test";
        let nonce = "n2";
        let ltk = compute_long_term_key("u", realm, "p");
        let wrong_key = compute_long_term_key("u", realm, "wrong");
        let send_mode = Arc::new(std::sync::atomic::AtomicU8::new(0));
        let mode_c = Arc::clone(&send_mode);

        let srv_task = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            let mut req_count = 0u32;
            loop {
                let Ok((n, cli)) = srv.recv_from(&mut buf).await else {
                    break;
                };
                if let Some(p) = parse_stun_message(&buf[..n]) {
                    req_count += 1;
                    match p.msg_type {
                        MSG_ALLOCATE_REQ if req_count == 1 => {
                            let resp = build_stun_message(
                                MSG_ALLOCATE_ERR,
                                &p.tx_id,
                                &[
                                    (ATTR_ERROR_CODE, vec![0, 0, 4, 1]),
                                    (ATTR_REALM, realm.as_bytes().to_vec()),
                                    (ATTR_NONCE, nonce.as_bytes().to_vec()),
                                ],
                                None,
                            );
                            let _ = srv.send_to(&resp, cli).await;
                        }
                        MSG_ALLOCATE_REQ => {
                            let resp = build_stun_message(
                                MSG_ALLOCATE_OK,
                                &p.tx_id,
                                &[
                                    (ATTR_XOR_RELAYED_ADDRESS, encode_xor_addr(relayed, &p.tx_id)),
                                    (ATTR_LIFETIME, 600u32.to_be_bytes().to_vec()),
                                ],
                                Some(&ltk),
                            );
                            let _ = srv.send_to(&resp, cli).await;
                        }
                        MSG_REFRESH_REQ => {
                            match mode_c.load(std::sync::atomic::Ordering::Relaxed) {
                                // 0: send forged/wrong-key 0x0104
                                0 => {
                                    let forged = build_stun_message(
                                        MSG_REFRESH_OK,
                                        &p.tx_id,
                                        &[(ATTR_LIFETIME, 600u32.to_be_bytes().to_vec())],
                                        Some(&wrong_key),
                                    );
                                    let _ = srv.send_to(&forged, cli).await;
                                }
                                // 1: send unsolicited/wrong-tx_id 0x0104 with valid key
                                1 => {
                                    let wrong_tx = build_stun_message(
                                        MSG_REFRESH_OK,
                                        &[0xDE; 12],
                                        &[(ATTR_LIFETIME, 600u32.to_be_bytes().to_vec())],
                                        Some(&ltk),
                                    );
                                    let _ = srv.send_to(&wrong_tx, cli).await;
                                }
                                // 2: send valid authenticated 0x0104 matching tx_id
                                _ => {
                                    let ok = build_stun_message(
                                        MSG_REFRESH_OK,
                                        &p.tx_id,
                                        &[(ATTR_LIFETIME, 600u32.to_be_bytes().to_vec())],
                                        Some(&ltk),
                                    );
                                    let _ = srv.send_to(&ok, cli).await;
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
        });

        let urls = vec![format!(
            "turn:{}:{}?transport=udp",
            srv_addr.ip(),
            srv_addr.port()
        )];
        let mut alloc = allocate_turn_udp_dedicated(&urls, "u", "p").await.unwrap();

        // Trigger probe #1 -> forged 0x0104 must be rejected, so miss increments to 1.
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(
            alloc
                .poll_udp_health(Duration::from_millis(20), Duration::from_millis(60), 3)
                .await,
            TurnUdpHealth::Healthy
        );
        tokio::time::sleep(Duration::from_millis(80)).await;
        send_mode.store(1, std::sync::atomic::Ordering::Relaxed);
        assert_eq!(
            alloc
                .poll_udp_health(Duration::from_millis(20), Duration::from_millis(60), 3)
                .await,
            TurnUdpHealth::Healthy
        );
        assert_eq!(alloc.health_misses, 1);

        // Probe #2 -> wrong tx_id 0x0104 must be rejected, so miss increments to 2.
        tokio::time::sleep(Duration::from_millis(80)).await;
        send_mode.store(2, std::sync::atomic::Ordering::Relaxed);
        assert_eq!(
            alloc
                .poll_udp_health(Duration::from_millis(20), Duration::from_millis(60), 3)
                .await,
            TurnUdpHealth::Healthy
        );
        assert_eq!(alloc.health_misses, 2);

        // Probe #3 -> valid authenticated 0x0104 restores health_misses to 0.
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert_eq!(
            alloc
                .poll_udp_health(Duration::from_millis(20), Duration::from_millis(60), 3)
                .await,
            TurnUdpHealth::Healthy
        );
        assert_eq!(alloc.health_misses, 0);

        srv_task.abort();
    }

    #[test]
    fn collect_tls_turn_targets_prefers_443_and_adds_cloudflare_fallback() {
        let urls = vec![
            "turn:turn.cloudflare.com:3478?transport=udp".to_string(),
            "turns:turn.cloudflare.com:5349?transport=tcp".to_string(),
        ];
        assert_eq!(
            collect_tls_turn_targets(&urls),
            vec![
                ("turn.cloudflare.com".to_string(), 443),
                ("turn.cloudflare.com".to_string(), 5349),
            ]
        );

        let custom = vec![
            "turns:relay.example.com:5349?transport=tcp".to_string(),
            "turns:relay.example.com:443?transport=tcp".to_string(),
        ];
        assert_eq!(
            collect_tls_turn_targets(&custom),
            vec![
                ("relay.example.com".to_string(), 443),
                ("relay.example.com".to_string(), 5349),
            ]
        );
    }

    #[tokio::test]
    async fn turn_438_stale_nonce_reuses_same_channel_and_health_probe_keeps_binding_timer() {
        let srv: SocketAddr = "192.0.2.1:3478".parse().unwrap();
        let relayed: SocketAddr = "198.51.100.2:40000".parse().unwrap();
        let peer_addr: SocketAddr = "203.0.113.21:40012".parse().unwrap();
        let (mut alloc, mut rx_out) = TurnAllocation::new_for_test(srv, relayed, peer_addr, 0x4000);
        let (nonce_tx, nonce_rx) = mpsc::channel::<String>(4);
        alloc.nonce_rx = Some(nonce_rx);

        // Simulate 438 Stale Nonce rotation while 0x4000 is already confirmed.
        nonce_tx.try_send("nonce-rotated".to_string()).unwrap();
        assert!(alloc.apply_nonce_updates());
        assert_eq!(alloc.nonce, "nonce-rotated");
        // Confirmed channel stays mapped and queued for refresh on the EXACT same channel number.
        assert_eq!(alloc.channel_for(peer_addr), Some(0x4000));
        assert_eq!(
            alloc.pending_binds.get(&peer_addr).map(|p| p.channel),
            Some(0x4000)
        );

        // Health probe must NOT reset last_bindings_refresh_at.
        let past = Instant::now() - Duration::from_secs(200);
        alloc.last_bindings_refresh_at = past;
        let _ = alloc.send_health_probe().await.unwrap();
        let _ = rx_out.try_recv().unwrap();
        assert_eq!(alloc.last_bindings_refresh_at, past);
        assert!(alloc.last_refresh_at.elapsed() < Duration::from_secs(5));
    }

    #[tokio::test]
    async fn refresh_all_bindings_tracks_retries_and_evicts_on_exhaustion() {
        let srv: SocketAddr = "192.0.2.1:3478".parse().unwrap();
        let relayed: SocketAddr = "198.51.100.3:40000".parse().unwrap();
        let peer_addr: SocketAddr = "203.0.113.22:40012".parse().unwrap();
        let (mut alloc, mut rx_out) = TurnAllocation::new_for_test(srv, relayed, peer_addr, 0x4000);

        alloc.refresh_all_bindings().await.unwrap();
        assert!(rx_out.try_recv().is_ok());
        assert_eq!(alloc.channel_for(peer_addr), Some(0x4000));
        assert!(alloc.is_bind_pending(peer_addr));

        // Simulate retry exhaustion: channel mapping must be evicted so p2p re-binds or fails over.
        for _ in 0..CHANNEL_BIND_MAX_ATTEMPTS {
            if let Some(p) = alloc.pending_binds.get_mut(&peer_addr) {
                p.sent_at = Instant::now() - CHANNEL_BIND_RETRY_INTERVAL - Duration::from_millis(10);
            }
            let _ = alloc.poll_pending_binds().await.unwrap();
        }
        assert!(alloc.channel_for(peer_addr).is_none());
        assert!(alloc.peer_for_channel(0x4000).is_none());
        assert!(alloc.take_recent_bind_failure());

        // Confirm reply path removes pending bind cleanly without dropping the channel.
        let (mut alloc2, mut rx_out2) = TurnAllocation::new_for_test(srv, relayed, peer_addr, 0x4001);
        alloc2.refresh_all_bindings().await.unwrap();
        let _ = rx_out2.try_recv().unwrap();
        let tx_id = alloc2.pending_binds.get(&peer_addr).unwrap().tx_id;
        assert!(alloc2.handle_bind_reply(ChannelBindReply {
            tx_id,
            error_code: None,
            nonce: None,
        }));
        assert!(!alloc2.is_bind_pending(peer_addr));
        assert_eq!(alloc2.channel_for(peer_addr), Some(0x4001));
    }
}
