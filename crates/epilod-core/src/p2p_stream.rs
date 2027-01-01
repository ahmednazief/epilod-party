//! Zero-cost direct P2P streaming protocol, directional AEAD crypto,
//! Ed25519 segment authentication, binary packet codec, segment assembly,
//! and per-peer LEDBAT uplink congestion control.

use crate::ed25519::{ed25519_sign, ed25519_verify};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    ChaCha20Poly1305, Nonce,
};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};

pub const STREAM_BLOCK_PAYLOAD_BYTES: usize = 1100;
pub const STREAM_TAG_BYTES: usize = 4;
pub const STREAM_SEQ_BYTES: usize = 8;
pub const STREAM_HEADER_BYTES: usize = STREAM_TAG_BYTES + STREAM_SEQ_BYTES;
pub const STREAM_AEAD_TAG_BYTES: usize = 16;
pub const STREAM_AEAD_FRAMING_BYTES: usize = STREAM_HEADER_BYTES + STREAM_AEAD_TAG_BYTES;
pub const STREAM_IPV4_UDP_OVERHEAD_BYTES: usize = 28; // 20B IPv4 + 8B UDP
pub const STREAM_IPV6_UDP_OVERHEAD_BYTES: usize = 48; // 40B IPv6 + 8B UDP

// Plaintext packet header sizes (verified against `StreamPacket::encode`).
pub const STREAM_PKT_SEGMENT_META_PLAINTEXT_BYTES: usize = 131; // 1 + 16 + 4 + 4 + 4 + 4 + 2 + 32 + 64
pub const STREAM_PKT_BLOCK_HEADER_BYTES: usize = 31; // 1 + 16 + 4 + 4 + 2 + 2 + 2
pub const STREAM_PKT_FEC_HEADER_BYTES: usize = 35; // 1 + 16 + 4 + 4 + 2 + 1 + 1 + 2 + 2 + 2
pub const STREAM_PKT_RELAY_HEADER_BYTES: usize = 5; // 1 + 1 + 1 + 2

/// Exact L3 wire bytes (excluding L2 Ethernet/PPPoE framing) for a `Block` datagram.
#[inline]
pub fn wire_bytes_block(payload_len: usize, ip_udp_overhead: usize) -> usize {
    payload_len
        .saturating_add(STREAM_PKT_BLOCK_HEADER_BYTES)
        .saturating_add(STREAM_AEAD_FRAMING_BYTES)
        .saturating_add(ip_udp_overhead)
}

/// Exact L3 wire bytes (excluding L2 Ethernet/PPPoE framing) for an `AudioBlock` datagram.
#[inline]
pub fn wire_bytes_audio_block(payload_len: usize, ip_udp_overhead: usize) -> usize {
    wire_bytes_block(payload_len, ip_udp_overhead)
}

/// Exact L3 wire bytes (excluding L2 Ethernet/PPPoE framing) for a `FecBlock` datagram.
#[inline]
pub fn wire_bytes_fec(payload_len: usize, ip_udp_overhead: usize) -> usize {
    payload_len
        .saturating_add(STREAM_PKT_FEC_HEADER_BYTES)
        .saturating_add(STREAM_AEAD_FRAMING_BYTES)
        .saturating_add(ip_udp_overhead)
}

/// Exact L3 wire bytes (excluding L2 Ethernet/PPPoE framing) for a `SegmentMeta` datagram.
#[inline]
pub fn wire_bytes_segment_meta(ip_udp_overhead: usize) -> usize {
    STREAM_PKT_SEGMENT_META_PLAINTEXT_BYTES
        .saturating_add(STREAM_AEAD_FRAMING_BYTES)
        .saturating_add(ip_udp_overhead)
}

/// Exact L3 wire bytes (excluding L2 Ethernet/PPPoE framing) for a `RelayForward` datagram
/// given `inner_encoded_len` (already-encoded inner packet bytes).
#[inline]
pub fn wire_bytes_relay_forward(inner_encoded_len: usize, ip_udp_overhead: usize) -> usize {
    inner_encoded_len
        .saturating_add(STREAM_PKT_RELAY_HEADER_BYTES)
        .saturating_add(STREAM_AEAD_FRAMING_BYTES)
        .saturating_add(ip_udp_overhead)
}

/// First-byte prefix disjoint from STUN (`0x00..=0x3F`) and TURN (`0x40..=0x7F`).
pub const STREAM_TAG_PREFIX_MASK: u8 = 0xC0;
pub const STREAM_TAG_PREFIX_VAL: u8 = 0x80;

pub const STREAM_REPLAY_WINDOW_PACKETS: u64 = 1024;
pub const MAX_PULL_BLOCKS_PER_REQ: usize = 64;
pub const MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER: usize = 8;
pub const MAX_IN_FLIGHT_SEGMENTS_PER_HOST_PEER: usize = 4;
pub const MAX_CHAPTERS_IN_MANIFEST: usize = 100;
pub const MAX_STREAM_INIT_BYTES: usize = 256 * 1024;
pub const MAX_STREAM_SEGMENT_BYTES: usize = 4 * 1024 * 1024;

pub const STREAM_MIN_BITRATE_KBPS: f64 = 120.0;
pub const STREAM_MAX_PEER_BITRATE_KBPS: f64 = 8_000.0;
pub const STREAM_DEFAULT_INITIAL_KBPS: f64 = 2_500.0;
pub const STREAM_LEDBAT_TARGET_QUEUE_MS: f64 = 75.0;
pub const STREAM_LEDBAT_VOICE_TARGET_QUEUE_MS: f64 = 40.0;
pub const STREAM_VOICE_RESERVE_KBPS: f64 = 48.0;
pub const STREAM_MIN_RTT_WINDOW_MS: u64 = 60_000;
pub const STREAM_CORRELATION_WINDOW_MS: u64 = 500;

pub const MAX_SWARM_PEERS: usize = 16;
pub const SWARM_FLAG_DATA_SAVER: u8 = 0x01;
pub const SWARM_FLAG_ON_BATTERY: u8 = 0x02;
pub const SWARM_FLAG_HAS_LOCAL_FILE: u8 = 0x04;
pub const SWARM_FLAG_MIRROR_READY: u8 = 0x08;
pub const SWARM_FLAG_FULL_SUPPORT: u8 = 0x10;
pub const SWARM_FLAG_HAS_INIT: u8 = 0x20;
pub const SWARM_FLAG_FEC_V1: u8 = 0x40;
// Bit `0x80` is intentionally reserved; new capabilities/states use `PKT_PEER_CAPS` (`0x15`).

pub const PEER_CAPS_VERSION_V1: u8 = 1;
pub const PEER_CAPS_ORIGIN_HOST: u8 = 1;
pub const PEER_CAPS_ORIGIN_VIEWER: u8 = 2;
pub const MAX_PEER_CAPS_ORIGIN_LEN: usize = 64;
pub const MAX_PEER_CAPS_REGISTRY_ENTRIES: usize = MAX_SWARM_PEERS * 2;
pub const STATE_HOST_STAR_UNICAST: u8 = 0x01;
pub const STATE_VIEWER_AUDIO_ONLY: u8 = 0x02;
/// Viewer advertises O7-A/O7-B authenticated variable-GOP duration support in `PKT_PEER_CAPS.cap_bits`.
pub const CAP_VIEWER_DYNAMIC_DURATIONS: u32 = 1 << 0;
/// Viewer advertises O16b Phase 1 verified AV1 decode capability in `PKT_PEER_CAPS.cap_bits`.
pub const CAP_VIEWER_AV1: u32 = 1 << 1;

/// Steady-state `SwarmAdvert` interval (ms) when streaming directly to a single peer
/// with `has_init` confirmed, no relay routes, and unchanged state (O13).
/// Kept strictly below `MIRROR_DISCONNECT_DEMOTE_MS` (`2_500ms`) so quiet links
/// never prematurely trigger stale-peer demotion.
pub const DIRECT_SWARM_ADVERT_INTERVAL_MS: u64 = 2_000;

/// Returns `true` when a `SwarmAdvert` should be emitted on the current tick.
///
/// Throttles ONLY steady-state direct 1-peer adverts (`direct_peer_count == 1`,
/// `!has_relay_routes`, `has_init`, same `epoch`, same `flags`) to
/// `DIRECT_SWARM_ADVERT_INTERVAL_MS` (`2_000ms`). All other conditions — first advert,
/// `!has_init` recovery, epoch bump, flags change, multiple peers, or relay routes —
/// emit immediately.
pub fn should_emit_direct_swarm_advert(
    last_sent: Option<(u64, u32, u8)>,
    now_ms: u64,
    direct_peer_count: usize,
    has_relay_routes: bool,
    has_init: bool,
    epoch: u32,
    flags: u8,
) -> bool {
    if direct_peer_count != 1 || has_relay_routes || !has_init {
        return true;
    }
    match last_sent {
        None => true,
        Some((last_ts, last_epoch, last_flags)) => {
            last_epoch != epoch
                || last_flags != flags
                || now_ms.saturating_sub(last_ts) >= DIRECT_SWARM_ADVERT_INTERVAL_MS
        }
    }
}

pub const SWARM_STATUS_FLAG_BUFFERING: u8 = 0x01;
pub const SWARM_STATUS_FLAG_URGENT_SEEK: u8 = 0x02;

pub const URGENT_ZONE_SECS: f64 = 10.0;
pub const SWARM_ZONE_SECS: f64 = 45.0;
pub const OPPORTUNISTIC_ZONE_SECS: f64 = 120.0;
pub const URGENT_ENDGAME_MAX_MISSING: usize = 6;
pub const MIRROR_PROMOTE_STABLE_MS: u64 = 10_000;
pub const MIRROR_PROMOTE_FAST_MS: u64 = 3_000;
pub const MIRROR_DEMOTE_GRACE_MS: u64 = 5_000;
pub const MIRROR_DISCONNECT_DEMOTE_MS: u64 = 2_500;
pub const FAILOVER_HOST_SILENCE_MS: u64 = 15_000;
pub const NAT_DEAD_END_TIMEOUT_MS: u64 = 6_000;
pub const UPLOAD_PROBE_DURATION_MS: u64 = 1_500;
pub const MAX_RELAYED_VIEWERS_PER_HELPER: usize = 2;
pub const MAX_UPLOAD_PROBE_PACKETS: u16 = 256;

pub const STREAM_TRACK_VIDEO_AUDIO: u8 = 0;
pub const STREAM_TRACK_AUDIO_ONLY: u8 = 1;

const PKT_INIT_CHUNK: u8 = 0x01;
const PKT_SEGMENT_META: u8 = 0x02;
const PKT_BLOCK: u8 = 0x03;
const PKT_PULL_REQUEST: u8 = 0x04;
const PKT_NACK_BITMAP: u8 = 0x05;
const PKT_DELAY_PING: u8 = 0x06;
const PKT_DELAY_PONG: u8 = 0x07;
const PKT_STREAM_EOF: u8 = 0x08;
const PKT_SWARM_STATUS: u8 = 0x09;
const PKT_SWARM_ADVERT: u8 = 0x0A;
const PKT_RELAY_FORWARD: u8 = 0x0B;
const PKT_UPLOAD_PROBE: u8 = 0x0C;
const PKT_UPLOAD_PROBE_ACK: u8 = 0x0D;
const PKT_AUDIO_ONLY_REQ: u8 = 0x0E;
const PKT_AUDIO_INIT_CHUNK: u8 = 0x0F;
const PKT_AUDIO_SEGMENT_META: u8 = 0x10;
const PKT_AUDIO_BLOCK: u8 = 0x11;
const PKT_FEC_BLOCK: u8 = 0x12;
const PKT_QUALITY_REQ: u8 = 0x13;
const PKT_QUALITY_NOTICE: u8 = 0x14;
const PKT_PEER_CAPS: u8 = 0x15;
const PKT_PEER_CAPS_RELAY: u8 = 0x16;

/// Fast wire check for whether a UDP datagram belongs to the P2P stream protocol (`0x80..=0xBF`).
#[inline]
pub fn is_stream_datagram(packet: &[u8]) -> bool {
    packet.len() >= STREAM_HEADER_BYTES + STREAM_AEAD_TAG_BYTES
        && (packet[0] & STREAM_TAG_PREFIX_MASK) == STREAM_TAG_PREFIX_VAL
}

#[inline]
fn ct_eq_4(a: &[u8], b: &[u8; 4]) -> bool {
    if a.len() != 4 {
        return false;
    }
    let diff = (a[0] ^ b[0]) | (a[1] ^ b[1]) | (a[2] ^ b[2]) | (a[3] ^ b[3]);
    diff == 0
}

#[inline]
fn nonce_from_seq(seq: u64) -> Nonce {
    let mut n = [0u8; 12];
    n[4..12].copy_from_slice(&seq.to_be_bytes());
    *Nonce::from_slice(&n)
}

/// 1,024-packet sliding anti-replay window backed by `[u64; 16]`.
#[derive(Debug, Clone, Default)]
pub struct ReplayWindow1024 {
    max_seq: u64,
    initialized: bool,
    bits: [u64; 16],
}

impl ReplayWindow1024 {
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns `true` if `seq` is valid to try decrypting (never seen and within window).
    pub fn check(&self, seq: u64) -> bool {
        if seq == 0 {
            return false;
        }
        if !self.initialized || seq > self.max_seq {
            return true;
        }
        let delta = self.max_seq - seq;
        if delta >= STREAM_REPLAY_WINDOW_PACKETS {
            return false;
        }
        let word = (delta / 64) as usize;
        let bit = delta % 64;
        (self.bits[word] & (1u64 << bit)) == 0
    }

    /// Commits `seq` into the window. Call ONLY after AEAD authentication succeeds.
    pub fn commit(&mut self, seq: u64) {
        if seq == 0 {
            return;
        }
        if !self.initialized {
            self.initialized = true;
            self.max_seq = seq;
            self.bits = [0u64; 16];
            self.bits[0] = 1;
            return;
        }
        if seq > self.max_seq {
            let shift = seq - self.max_seq;
            if shift >= STREAM_REPLAY_WINDOW_PACKETS {
                self.bits = [0u64; 16];
            } else {
                self.shift_left(shift);
            }
            self.max_seq = seq;
            self.bits[0] |= 1;
        } else {
            let delta = self.max_seq - seq;
            if delta < STREAM_REPLAY_WINDOW_PACKETS {
                let word = (delta / 64) as usize;
                let bit = delta % 64;
                self.bits[word] |= 1u64 << bit;
            }
        }
    }

    fn shift_left(&mut self, shift: u64) {
        let word_shift = (shift / 64) as usize;
        let bit_shift = (shift % 64) as u32;
        if word_shift >= 16 {
            self.bits = [0u64; 16];
            return;
        }
        for i in (word_shift..16).rev() {
            let mut val = self.bits[i - word_shift] << bit_shift;
            if bit_shift > 0 && i > word_shift {
                val |= self.bits[i - word_shift - 1] >> (64 - bit_shift);
            }
            self.bits[i] = val;
        }
        for w in &mut self.bits[..word_shift] {
            *w = 0;
        }
    }
}

/// Directional ChaCha20-Poly1305 session cipher with `0x80..=0xBF` 4-byte wire tags,
/// 12-byte header AAD, and a 1,024-packet anti-replay window.
pub struct StreamCrypto {
    tx_cipher: ChaCha20Poly1305,
    rx_cipher: ChaCha20Poly1305,
    tx_tag: [u8; 4],
    rx_tag: [u8; 4],
    tx_seq: u64,
    replay: ReplayWindow1024,
}

impl std::fmt::Debug for StreamCrypto {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StreamCrypto")
            .field("tx_tag", &self.tx_tag)
            .field("rx_tag", &self.rx_tag)
            .field("tx_seq", &self.tx_seq)
            .finish()
    }
}

impl StreamCrypto {
    /// Derives independent directional keys and wire tags from an X25519 shared secret.
    pub fn derive(
        x25519_shared: &[u8; 32],
        local_pub: &[u8; 32],
        remote_pub: &[u8; 32],
        local_sid: &str,
        remote_sid: &str,
    ) -> Self {
        let local_is_a = (local_pub, local_sid) <= (remote_pub, remote_sid);
        let (a_pub, a_sid, b_pub, b_sid) = if local_is_a {
            (local_pub, local_sid, remote_pub, remote_sid)
        } else {
            (remote_pub, remote_sid, local_pub, local_sid)
        };

        let derive_key = |label: &[u8]| -> [u8; 32] {
            let mut h = Sha256::new();
            h.update(b"epilod-stream-v1");
            h.update(label);
            h.update(x25519_shared);
            h.update(a_pub);
            h.update(b_pub);
            h.update((a_sid.len() as u32).to_be_bytes());
            h.update(a_sid.as_bytes());
            h.update((b_sid.len() as u32).to_be_bytes());
            h.update(b_sid.as_bytes());
            h.finalize().into()
        };

        let derive_tag = |label: &[u8]| -> [u8; 4] {
            let mut h = Sha256::new();
            h.update(b"epilod-stream-tag-v1");
            h.update(label);
            h.update(x25519_shared);
            h.update(a_pub);
            h.update(b_pub);
            h.update((a_sid.len() as u32).to_be_bytes());
            h.update(a_sid.as_bytes());
            h.update((b_sid.len() as u32).to_be_bytes());
            h.update(b_sid.as_bytes());
            let digest = h.finalize();
            [
                (digest[0] & 0x3F) | STREAM_TAG_PREFIX_VAL,
                digest[1],
                digest[2],
                digest[3],
            ]
        };

        let key_ab = derive_key(b"a-to-b");
        let key_ba = derive_key(b"b-to-a");
        let tag_ab = derive_tag(b"a-to-b");
        let tag_ba = derive_tag(b"b-to-a");

        let (tx_key, rx_key, tx_tag, rx_tag) = if local_is_a {
            (key_ab, key_ba, tag_ab, tag_ba)
        } else {
            (key_ba, key_ab, tag_ba, tag_ab)
        };

        Self {
            tx_cipher: ChaCha20Poly1305::new((&tx_key).into()),
            rx_cipher: ChaCha20Poly1305::new((&rx_key).into()),
            tx_tag,
            rx_tag,
            tx_seq: 0,
            replay: ReplayWindow1024::new(),
        }
    }

    #[inline]
    pub fn tx_tag(&self) -> [u8; 4] {
        self.tx_tag
    }

    #[inline]
    pub fn rx_tag(&self) -> [u8; 4] {
        self.rx_tag
    }

    /// Encrypts `plaintext` with 12-byte header (`tag[4] || seq[8]`) as AAD.
    pub fn seal(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, &'static str> {
        let seq = self.tx_seq.checked_add(1).ok_or("stream seq exhausted")?;
        let mut header = [0u8; STREAM_HEADER_BYTES];
        header[..4].copy_from_slice(&self.tx_tag);
        header[4..12].copy_from_slice(&seq.to_be_bytes());
        let nonce = nonce_from_seq(seq);
        let ct = self
            .tx_cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: plaintext,
                    aad: &header,
                },
            )
            .map_err(|_| "stream AEAD encrypt failed")?;
        self.tx_seq = seq;
        let mut out = Vec::with_capacity(STREAM_HEADER_BYTES + ct.len());
        out.extend_from_slice(&header);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    /// Authenticates and decrypts a datagram. Replay window is updated only after AEAD succeeds.
    pub fn open(&mut self, packet: &[u8]) -> Result<Vec<u8>, &'static str> {
        if packet.len() < STREAM_HEADER_BYTES + STREAM_AEAD_TAG_BYTES {
            return Err("stream datagram too short");
        }
        let header = &packet[..STREAM_HEADER_BYTES];
        if !ct_eq_4(&header[..4], &self.rx_tag) {
            return Err("stream wire tag mismatch");
        }
        let seq = u64::from_be_bytes(header[4..12].try_into().unwrap());
        if !self.replay.check(seq) {
            return Err("stream packet replayed or outside window");
        }
        let nonce = nonce_from_seq(seq);
        let pt = self
            .rx_cipher
            .decrypt(
                &nonce,
                Payload {
                    msg: &packet[STREAM_HEADER_BYTES..],
                    aad: header,
                },
            )
            .map_err(|_| "stream AEAD decrypt failed")?;
        self.replay.commit(seq);
        Ok(pt)
    }
}

/// Signed metadata for a single fMP4 media segment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamSegmentHeader {
    pub wire_room: String,
    pub session_id: [u8; 16],
    pub epoch: u32,
    pub seg_idx: u32,
    pub byte_len: u32,
    pub duration_ms: u32,
    pub sha256: [u8; 32],
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize().into()
}

fn canonical_init_message(
    wire_room: &str,
    session_id: &[u8; 16],
    init_sha256: &[u8; 32],
    byte_len: u32,
    track_kind: u8,
) -> Vec<u8> {
    let mut msg = Vec::with_capacity(30 + wire_room.len() + 16 + 32 + 4);
    msg.extend_from_slice(b"epilod-stream-init-v1");
    msg.extend_from_slice(&(wire_room.len() as u32).to_be_bytes());
    msg.extend_from_slice(wire_room.as_bytes());
    msg.extend_from_slice(session_id);
    msg.extend_from_slice(init_sha256);
    msg.extend_from_slice(&byte_len.to_be_bytes());
    if track_kind != STREAM_TRACK_VIDEO_AUDIO {
        msg.extend_from_slice(b"track");
        msg.push(track_kind);
    }
    msg
}

fn canonical_segment_message(header: &StreamSegmentHeader, track_kind: u8) -> Vec<u8> {
    let mut msg = Vec::with_capacity(25 + header.wire_room.len() + 16 + 16 + 32);
    msg.extend_from_slice(b"epilod-stream-seg-v1");
    msg.extend_from_slice(&(header.wire_room.len() as u32).to_be_bytes());
    msg.extend_from_slice(header.wire_room.as_bytes());
    msg.extend_from_slice(&header.session_id);
    msg.extend_from_slice(&header.epoch.to_be_bytes());
    msg.extend_from_slice(&header.seg_idx.to_be_bytes());
    msg.extend_from_slice(&header.byte_len.to_be_bytes());
    msg.extend_from_slice(&header.duration_ms.to_be_bytes());
    msg.extend_from_slice(&header.sha256);
    if track_kind != STREAM_TRACK_VIDEO_AUDIO {
        msg.push(track_kind);
    }
    msg
}

fn canonical_peer_caps_relay_message(
    wire_room: &str,
    session_id: &[u8; 16],
    origin_role: u8,
    origin_peer: &str,
    caps_version: u8,
    cap_bits: u32,
    state_bits: u8,
) -> Vec<u8> {
    let mut msg = Vec::with_capacity(32 + wire_room.len() + 16 + origin_peer.len() + 8);
    msg.extend_from_slice(b"epilod-peer-caps-relay-v1");
    msg.extend_from_slice(&(wire_room.len() as u32).to_be_bytes());
    msg.extend_from_slice(wire_room.as_bytes());
    msg.extend_from_slice(session_id);
    msg.push(origin_role);
    msg.push(origin_peer.len() as u8);
    msg.extend_from_slice(origin_peer.as_bytes());
    msg.push(caps_version);
    msg.extend_from_slice(&cap_bits.to_be_bytes());
    msg.push(state_bits);
    msg
}

#[allow(clippy::too_many_arguments)]
pub fn sign_peer_caps_relay(
    ed25519_seed: &[u8; 32],
    wire_room: &str,
    session_id: &[u8; 16],
    origin_role: u8,
    origin_peer: &str,
    caps_version: u8,
    cap_bits: u32,
    state_bits: u8,
) -> Result<[u8; 64], &'static str> {
    validate_peer_caps_origin(origin_role, origin_peer)?;
    if caps_version != PEER_CAPS_VERSION_V1 {
        return Err("unsupported peer caps version");
    }
    let msg = canonical_peer_caps_relay_message(
        wire_room,
        session_id,
        origin_role,
        origin_peer,
        caps_version,
        cap_bits,
        state_bits,
    );
    let (_, sig) = ed25519_sign(ed25519_seed, &msg);
    Ok(sig)
}

#[allow(clippy::too_many_arguments)]
pub fn verify_peer_caps_relay(
    pubkey: &[u8; 32],
    wire_room: &str,
    session_id: &[u8; 16],
    origin_role: u8,
    origin_peer: &str,
    caps_version: u8,
    cap_bits: u32,
    state_bits: u8,
    sig: &[u8; 64],
) -> Result<(), &'static str> {
    validate_peer_caps_origin(origin_role, origin_peer)?;
    if caps_version != PEER_CAPS_VERSION_V1 {
        return Err("unsupported peer caps version");
    }
    let msg = canonical_peer_caps_relay_message(
        wire_room,
        session_id,
        origin_role,
        origin_peer,
        caps_version,
        cap_bits,
        state_bits,
    );
    ed25519_verify(pubkey, &msg, sig)
}

fn validate_peer_caps_origin(origin_role: u8, origin_peer: &str) -> Result<(), &'static str> {
    match origin_role {
        PEER_CAPS_ORIGIN_HOST => {
            if !origin_peer.is_empty() {
                return Err("host peer caps relay must have empty origin_peer");
            }
            Ok(())
        }
        PEER_CAPS_ORIGIN_VIEWER => {
            if origin_peer.is_empty()
                || origin_peer.len() > MAX_PEER_CAPS_ORIGIN_LEN
                || origin_peer.trim() != origin_peer
                || origin_peer != origin_peer.to_ascii_lowercase()
            {
                return Err("invalid viewer peer caps origin");
            }
            Ok(())
        }
        _ => Err("invalid peer caps origin role"),
    }
}

pub fn sign_init_segment(
    ed25519_seed: &[u8; 32],
    wire_room: &str,
    session_id: &[u8; 16],
    init_bytes: &[u8],
) -> Result<[u8; 64], &'static str> {
    sign_init_segment_for_track(
        ed25519_seed,
        wire_room,
        session_id,
        STREAM_TRACK_VIDEO_AUDIO,
        init_bytes,
    )
}

pub fn sign_init_segment_for_track(
    ed25519_seed: &[u8; 32],
    wire_room: &str,
    session_id: &[u8; 16],
    track_kind: u8,
    init_bytes: &[u8],
) -> Result<[u8; 64], &'static str> {
    if init_bytes.is_empty() || init_bytes.len() > MAX_STREAM_INIT_BYTES {
        return Err("init segment size out of bounds");
    }
    let digest = sha256_bytes(init_bytes);
    let msg = canonical_init_message(
        wire_room,
        session_id,
        &digest,
        init_bytes.len() as u32,
        track_kind,
    );
    let (_, sig) = ed25519_sign(ed25519_seed, &msg);
    Ok(sig)
}

pub fn verify_init_segment(
    pubkey: &[u8; 32],
    wire_room: &str,
    session_id: &[u8; 16],
    init_bytes: &[u8],
    sig: &[u8; 64],
) -> Result<(), &'static str> {
    verify_init_segment_for_track(
        pubkey,
        wire_room,
        session_id,
        STREAM_TRACK_VIDEO_AUDIO,
        init_bytes,
        sig,
    )
}

pub fn verify_init_segment_for_track(
    pubkey: &[u8; 32],
    wire_room: &str,
    session_id: &[u8; 16],
    track_kind: u8,
    init_bytes: &[u8],
    sig: &[u8; 64],
) -> Result<(), &'static str> {
    if init_bytes.is_empty() || init_bytes.len() > MAX_STREAM_INIT_BYTES {
        return Err("init segment size out of bounds");
    }
    let digest = sha256_bytes(init_bytes);
    let msg = canonical_init_message(
        wire_room,
        session_id,
        &digest,
        init_bytes.len() as u32,
        track_kind,
    );
    ed25519_verify(pubkey, &msg, sig)
}

pub fn sign_segment_header(
    ed25519_seed: &[u8; 32],
    header: &StreamSegmentHeader,
) -> Result<[u8; 64], &'static str> {
    sign_segment_header_for_track(ed25519_seed, header, STREAM_TRACK_VIDEO_AUDIO)
}

pub fn sign_segment_header_for_track(
    ed25519_seed: &[u8; 32],
    header: &StreamSegmentHeader,
    track_kind: u8,
) -> Result<[u8; 64], &'static str> {
    if header.byte_len == 0 || (header.byte_len as usize) > MAX_STREAM_SEGMENT_BYTES {
        return Err("segment byte_len out of bounds");
    }
    let msg = canonical_segment_message(header, track_kind);
    let (_, sig) = ed25519_sign(ed25519_seed, &msg);
    Ok(sig)
}

pub fn verify_segment_header(
    pubkey: &[u8; 32],
    header: &StreamSegmentHeader,
    sig: &[u8; 64],
) -> Result<(), &'static str> {
    verify_segment_header_for_track(pubkey, header, STREAM_TRACK_VIDEO_AUDIO, sig)
}

pub fn verify_segment_header_for_track(
    pubkey: &[u8; 32],
    header: &StreamSegmentHeader,
    track_kind: u8,
    sig: &[u8; 64],
) -> Result<(), &'static str> {
    if header.byte_len == 0 || (header.byte_len as usize) > MAX_STREAM_SEGMENT_BYTES {
        return Err("segment byte_len out of bounds");
    }
    let msg = canonical_segment_message(header, track_kind);
    ed25519_verify(pubkey, &msg, sig)
}

/// Binary wire packets encrypted inside `StreamCrypto`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamPacket {
    InitChunk {
        session_id: [u8; 16],
        total_len: u32,
        chunk_idx: u16,
        total_chunks: u16,
        sig: [u8; 64],
        data: Vec<u8>,
    },
    SegmentMeta {
        session_id: [u8; 16],
        epoch: u32,
        seg_idx: u32,
        total_len: u32,
        duration_ms: u32,
        total_blocks: u16,
        sha256: [u8; 32],
        sig: [u8; 64],
    },
    Block {
        session_id: [u8; 16],
        epoch: u32,
        seg_idx: u32,
        block_idx: u16,
        total_blocks: u16,
        data: Vec<u8>,
    },
    PullRequest {
        session_id: [u8; 16],
        epoch: u32,
        seg_idx: u32,
        blocks: Vec<u16>,
    },
    NackBitmap {
        session_id: [u8; 16],
        epoch: u32,
        seg_idx: u32,
        start_block: u16,
        bitmap: u64,
    },
    DelayPing {
        nonce: u32,
        sender_tx_ms: u32,
    },
    DelayPong {
        nonce: u32,
        sender_tx_ms: u32,
        receiver_rx_ms: u32,
    },
    StreamEof {
        session_id: [u8; 16],
        epoch: u32,
        final_seg_idx: u32,
    },
    SwarmStatus {
        session_id: [u8; 16],
        epoch: u32,
        buffered_ahead_ms: u32,
        playhead_seg: u32,
        flags: u8,
    },
    SwarmAdvert {
        session_id: [u8; 16],
        epoch: u32,
        peer_slot: u8,
        reachable_peers_mask: u16,
        have_seg_base: u32,
        have_seg_bitmap: u64,
        upload_kbps: u16,
        flags: u8,
    },
    RelayForward {
        target_slot: u8,
        origin_slot: u8,
        payload: Vec<u8>,
    },
    UploadProbe {
        probe_id: u32,
        seq: u16,
        total_pkts: u16,
        payload_len: u16,
        padding: Vec<u8>,
    },
    UploadProbeAck {
        probe_id: u32,
        received_pkts: u16,
        received_bytes: u32,
        elapsed_ms: u32,
        min_rtt_ms: u16,
        max_rtt_ms: u16,
    },
    AudioOnlyRequest {
        session_id: [u8; 16],
        enabled: bool,
    },
    AudioInitChunk {
        session_id: [u8; 16],
        total_len: u32,
        chunk_idx: u16,
        total_chunks: u16,
        sig: [u8; 64],
        data: Vec<u8>,
    },
    AudioSegmentMeta {
        session_id: [u8; 16],
        epoch: u32,
        seg_idx: u32,
        total_len: u32,
        duration_ms: u32,
        total_blocks: u16,
        sha256: [u8; 32],
        sig: [u8; 64],
    },
    AudioBlock {
        session_id: [u8; 16],
        epoch: u32,
        seg_idx: u32,
        block_idx: u16,
        total_blocks: u16,
        data: Vec<u8>,
    },
    FecBlock {
        session_id: [u8; 16],
        epoch: u32,
        seg_idx: u32,
        start_block: u16,
        stride: u8,
        count: u8,
        total_blocks: u16,
        xor_len: u16,
        data: Vec<u8>,
    },
    /// Viewer -> Host request to adjust stream quality (`0, 0` clears lock back to Auto ABR).
    QualityRequest {
        session_id: [u8; 16],
        target_kbps: u16,
        max_height: u16,
    },
    /// Host -> Viewers notice when active encoding bitrate/height changes.
    QualityNotice {
        session_id: [u8; 16],
        target_kbps: u16,
        max_height: u16,
    },
    /// Backward-compatible extensible capability & transient state advertisement (`0x15`).
    /// Old clients silently ignore unknown packet types in `open_from_addr`.
    PeerCaps {
        session_id: [u8; 16],
        caps_version: u8,
        cap_bits: u32,
        state_bits: u8,
    },
    /// Host-signed origin-preserving capability relay (`0x16`).
    /// Preserves `origin_role` and `origin_peer` across 1-hop relays without relying on
    /// mutable canonical `origin_slot` indices or trusting intermediate helpers.
    PeerCapsRelay {
        session_id: [u8; 16],
        origin_role: u8,
        origin_peer: String,
        caps_version: u8,
        cap_bits: u32,
        state_bits: u8,
        host_sig: [u8; 64],
    },
}

fn take_bytes<'a>(buf: &mut &'a [u8], n: usize) -> Result<&'a [u8], &'static str> {
    if buf.len() < n {
        return Err("truncated stream packet");
    }
    let (head, tail) = buf.split_at(n);
    *buf = tail;
    Ok(head)
}

fn take_u8(buf: &mut &[u8]) -> Result<u8, &'static str> {
    Ok(take_bytes(buf, 1)?[0])
}

fn take_u16(buf: &mut &[u8]) -> Result<u16, &'static str> {
    Ok(u16::from_be_bytes(take_bytes(buf, 2)?.try_into().unwrap()))
}

fn take_u32(buf: &mut &[u8]) -> Result<u32, &'static str> {
    Ok(u32::from_be_bytes(take_bytes(buf, 4)?.try_into().unwrap()))
}

fn take_u64(buf: &mut &[u8]) -> Result<u64, &'static str> {
    Ok(u64::from_be_bytes(take_bytes(buf, 8)?.try_into().unwrap()))
}

fn take_arr<const N: usize>(buf: &mut &[u8]) -> Result<[u8; N], &'static str> {
    Ok(take_bytes(buf, N)?.try_into().unwrap())
}

impl StreamPacket {
    pub fn encode(&self) -> Result<Vec<u8>, &'static str> {
        let mut out = Vec::with_capacity(64);
        match self {
            Self::InitChunk {
                session_id,
                total_len,
                chunk_idx,
                total_chunks,
                sig,
                data,
            } => {
                if *total_len == 0 || (*total_len as usize) > MAX_STREAM_INIT_BYTES {
                    return Err("init chunk total_len out of bounds");
                }
                if data.len() > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("init chunk payload exceeds block limit");
                }
                if *total_chunks == 0 || *chunk_idx >= *total_chunks {
                    return Err("invalid init chunk index");
                }
                out.push(PKT_INIT_CHUNK);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&total_len.to_be_bytes());
                out.extend_from_slice(&chunk_idx.to_be_bytes());
                out.extend_from_slice(&total_chunks.to_be_bytes());
                out.extend_from_slice(sig);
                out.extend_from_slice(&(data.len() as u16).to_be_bytes());
                out.extend_from_slice(data);
            }
            Self::SegmentMeta {
                session_id,
                epoch,
                seg_idx,
                total_len,
                duration_ms,
                total_blocks,
                sha256,
                sig,
            } => {
                if *total_len == 0 || (*total_len as usize) > MAX_STREAM_SEGMENT_BYTES {
                    return Err("segment meta total_len out of bounds");
                }
                out.push(PKT_SEGMENT_META);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&epoch.to_be_bytes());
                out.extend_from_slice(&seg_idx.to_be_bytes());
                out.extend_from_slice(&total_len.to_be_bytes());
                out.extend_from_slice(&duration_ms.to_be_bytes());
                out.extend_from_slice(&total_blocks.to_be_bytes());
                out.extend_from_slice(sha256);
                out.extend_from_slice(sig);
            }
            Self::Block {
                session_id,
                epoch,
                seg_idx,
                block_idx,
                total_blocks,
                data,
            } => {
                if data.is_empty() || data.len() > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("block data len out of bounds");
                }
                if *total_blocks == 0 || *block_idx >= *total_blocks {
                    return Err("invalid block index");
                }
                out.push(PKT_BLOCK);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&epoch.to_be_bytes());
                out.extend_from_slice(&seg_idx.to_be_bytes());
                out.extend_from_slice(&block_idx.to_be_bytes());
                out.extend_from_slice(&total_blocks.to_be_bytes());
                out.extend_from_slice(&(data.len() as u16).to_be_bytes());
                out.extend_from_slice(data);
            }
            Self::PullRequest {
                session_id,
                epoch,
                seg_idx,
                blocks,
            } => {
                if blocks.is_empty() || blocks.len() > MAX_PULL_BLOCKS_PER_REQ {
                    return Err("pull request block count out of bounds");
                }
                out.push(PKT_PULL_REQUEST);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&epoch.to_be_bytes());
                out.extend_from_slice(&seg_idx.to_be_bytes());
                out.push(blocks.len() as u8);
                for b in blocks {
                    out.extend_from_slice(&b.to_be_bytes());
                }
            }
            Self::NackBitmap {
                session_id,
                epoch,
                seg_idx,
                start_block,
                bitmap,
            } => {
                out.push(PKT_NACK_BITMAP);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&epoch.to_be_bytes());
                out.extend_from_slice(&seg_idx.to_be_bytes());
                out.extend_from_slice(&start_block.to_be_bytes());
                out.extend_from_slice(&bitmap.to_be_bytes());
            }
            Self::DelayPing {
                nonce,
                sender_tx_ms,
            } => {
                out.push(PKT_DELAY_PING);
                out.extend_from_slice(&nonce.to_be_bytes());
                out.extend_from_slice(&sender_tx_ms.to_be_bytes());
            }
            Self::DelayPong {
                nonce,
                sender_tx_ms,
                receiver_rx_ms,
            } => {
                out.push(PKT_DELAY_PONG);
                out.extend_from_slice(&nonce.to_be_bytes());
                out.extend_from_slice(&sender_tx_ms.to_be_bytes());
                out.extend_from_slice(&receiver_rx_ms.to_be_bytes());
            }
            Self::StreamEof {
                session_id,
                epoch,
                final_seg_idx,
            } => {
                out.push(PKT_STREAM_EOF);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&epoch.to_be_bytes());
                out.extend_from_slice(&final_seg_idx.to_be_bytes());
            }
            Self::SwarmStatus {
                session_id,
                epoch,
                buffered_ahead_ms,
                playhead_seg,
                flags,
            } => {
                out.push(PKT_SWARM_STATUS);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&epoch.to_be_bytes());
                out.extend_from_slice(&buffered_ahead_ms.to_be_bytes());
                out.extend_from_slice(&playhead_seg.to_be_bytes());
                out.push(*flags);
            }
            Self::SwarmAdvert {
                session_id,
                epoch,
                peer_slot,
                reachable_peers_mask,
                have_seg_base,
                have_seg_bitmap,
                upload_kbps,
                flags,
            } => {
                if (*peer_slot as usize) >= MAX_SWARM_PEERS {
                    return Err("swarm advert peer_slot out of bounds");
                }
                out.push(PKT_SWARM_ADVERT);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&epoch.to_be_bytes());
                out.push(*peer_slot);
                out.extend_from_slice(&reachable_peers_mask.to_be_bytes());
                out.extend_from_slice(&have_seg_base.to_be_bytes());
                out.extend_from_slice(&have_seg_bitmap.to_be_bytes());
                out.extend_from_slice(&upload_kbps.to_be_bytes());
                out.push(*flags);
            }
            Self::RelayForward {
                target_slot,
                origin_slot,
                payload,
            } => {
                if (*target_slot as usize) >= MAX_SWARM_PEERS
                    || (*origin_slot as usize) >= MAX_SWARM_PEERS
                {
                    return Err("relay slot out of bounds");
                }
                if payload.is_empty() || payload.len() > STREAM_BLOCK_PAYLOAD_BYTES + 128 {
                    return Err("relay payload len out of bounds");
                }
                // Strictly 1-hop max: reject nested RelayForward payloads.
                if payload[0] == PKT_RELAY_FORWARD {
                    return Err("nested relay forward rejected");
                }
                out.push(PKT_RELAY_FORWARD);
                out.push(*target_slot);
                out.push(*origin_slot);
                out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
                out.extend_from_slice(payload);
            }
            Self::UploadProbe {
                probe_id,
                seq,
                total_pkts,
                payload_len,
                padding,
            } => {
                if *total_pkts == 0 || *total_pkts > MAX_UPLOAD_PROBE_PACKETS || *seq >= *total_pkts
                {
                    return Err("upload probe seq out of bounds");
                }
                if padding.len() > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("upload probe padding too large");
                }
                out.push(PKT_UPLOAD_PROBE);
                out.extend_from_slice(&probe_id.to_be_bytes());
                out.extend_from_slice(&seq.to_be_bytes());
                out.extend_from_slice(&total_pkts.to_be_bytes());
                out.extend_from_slice(&payload_len.to_be_bytes());
                out.extend_from_slice(&(padding.len() as u16).to_be_bytes());
                out.extend_from_slice(padding);
            }
            Self::UploadProbeAck {
                probe_id,
                received_pkts,
                received_bytes,
                elapsed_ms,
                min_rtt_ms,
                max_rtt_ms,
            } => {
                out.push(PKT_UPLOAD_PROBE_ACK);
                out.extend_from_slice(&probe_id.to_be_bytes());
                out.extend_from_slice(&received_pkts.to_be_bytes());
                out.extend_from_slice(&received_bytes.to_be_bytes());
                out.extend_from_slice(&elapsed_ms.to_be_bytes());
                out.extend_from_slice(&min_rtt_ms.to_be_bytes());
                out.extend_from_slice(&max_rtt_ms.to_be_bytes());
            }
            Self::AudioOnlyRequest {
                session_id,
                enabled,
            } => {
                out.push(PKT_AUDIO_ONLY_REQ);
                out.extend_from_slice(session_id);
                out.push(u8::from(*enabled));
            }
            Self::AudioInitChunk {
                session_id,
                total_len,
                chunk_idx,
                total_chunks,
                sig,
                data,
            } => {
                if *total_len == 0 || (*total_len as usize) > MAX_STREAM_INIT_BYTES {
                    return Err("audio init chunk total_len out of bounds");
                }
                if data.len() > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("audio init chunk payload exceeds block limit");
                }
                if *total_chunks == 0 || *chunk_idx >= *total_chunks {
                    return Err("invalid audio init chunk index");
                }
                out.push(PKT_AUDIO_INIT_CHUNK);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&total_len.to_be_bytes());
                out.extend_from_slice(&chunk_idx.to_be_bytes());
                out.extend_from_slice(&total_chunks.to_be_bytes());
                out.extend_from_slice(sig);
                out.extend_from_slice(&(data.len() as u16).to_be_bytes());
                out.extend_from_slice(data);
            }
            Self::AudioSegmentMeta {
                session_id,
                epoch,
                seg_idx,
                total_len,
                duration_ms,
                total_blocks,
                sha256,
                sig,
            } => {
                if *total_len == 0 || (*total_len as usize) > MAX_STREAM_SEGMENT_BYTES {
                    return Err("audio segment meta total_len out of bounds");
                }
                out.push(PKT_AUDIO_SEGMENT_META);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&epoch.to_be_bytes());
                out.extend_from_slice(&seg_idx.to_be_bytes());
                out.extend_from_slice(&total_len.to_be_bytes());
                out.extend_from_slice(&duration_ms.to_be_bytes());
                out.extend_from_slice(&total_blocks.to_be_bytes());
                out.extend_from_slice(sha256);
                out.extend_from_slice(sig);
            }
            Self::AudioBlock {
                session_id,
                epoch,
                seg_idx,
                block_idx,
                total_blocks,
                data,
            } => {
                if data.is_empty() || data.len() > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("audio block data len out of bounds");
                }
                if *total_blocks == 0 || *block_idx >= *total_blocks {
                    return Err("invalid audio block index");
                }
                out.push(PKT_AUDIO_BLOCK);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&epoch.to_be_bytes());
                out.extend_from_slice(&seg_idx.to_be_bytes());
                out.extend_from_slice(&block_idx.to_be_bytes());
                out.extend_from_slice(&total_blocks.to_be_bytes());
                out.extend_from_slice(&(data.len() as u16).to_be_bytes());
                out.extend_from_slice(data);
            }
            Self::FecBlock {
                session_id,
                epoch,
                seg_idx,
                start_block,
                stride,
                count,
                total_blocks,
                xor_len,
                data,
            } => {
                if !((1..=8).contains(stride)) {
                    return Err("fec stride out of bounds");
                }
                if !((2..=16).contains(count)) {
                    return Err("fec count out of bounds");
                }
                if *total_blocks == 0 || *start_block >= *total_blocks {
                    return Err("invalid fec start_block");
                }
                let last_covered =
                    (*start_block as usize) + ((*count as usize) - 1) * (*stride as usize);
                if last_covered >= (*total_blocks as usize) {
                    return Err("fec group exceeds total_blocks");
                }
                if data.is_empty() || data.len() > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("fec data len out of bounds");
                }
                let max_xor_len = (STREAM_BLOCK_PAYLOAD_BYTES.next_power_of_two() - 1) as u16;
                if *xor_len > max_xor_len {
                    return Err("fec xor_len out of bounds");
                }
                out.push(PKT_FEC_BLOCK);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&epoch.to_be_bytes());
                out.extend_from_slice(&seg_idx.to_be_bytes());
                out.extend_from_slice(&start_block.to_be_bytes());
                out.push(*stride);
                out.push(*count);
                out.extend_from_slice(&total_blocks.to_be_bytes());
                out.extend_from_slice(&xor_len.to_be_bytes());
                out.extend_from_slice(&(data.len() as u16).to_be_bytes());
                out.extend_from_slice(data);
            }
            Self::QualityRequest {
                session_id,
                target_kbps,
                max_height,
            } => {
                out.push(PKT_QUALITY_REQ);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&target_kbps.to_be_bytes());
                out.extend_from_slice(&max_height.to_be_bytes());
            }
            Self::QualityNotice {
                session_id,
                target_kbps,
                max_height,
            } => {
                out.push(PKT_QUALITY_NOTICE);
                out.extend_from_slice(session_id);
                out.extend_from_slice(&target_kbps.to_be_bytes());
                out.extend_from_slice(&max_height.to_be_bytes());
            }
            Self::PeerCaps {
                session_id,
                caps_version,
                cap_bits,
                state_bits,
            } => {
                if *caps_version != PEER_CAPS_VERSION_V1 {
                    return Err("unsupported peer caps version");
                }
                out.push(PKT_PEER_CAPS);
                out.extend_from_slice(session_id);
                out.push(*caps_version);
                out.extend_from_slice(&cap_bits.to_be_bytes());
                out.push(*state_bits);
            }
            Self::PeerCapsRelay {
                session_id,
                origin_role,
                origin_peer,
                caps_version,
                cap_bits,
                state_bits,
                host_sig,
            } => {
                if *caps_version != PEER_CAPS_VERSION_V1 {
                    return Err("unsupported peer caps version");
                }
                validate_peer_caps_origin(*origin_role, origin_peer)?;
                out.push(PKT_PEER_CAPS_RELAY);
                out.extend_from_slice(session_id);
                out.push(*origin_role);
                out.push(origin_peer.len() as u8);
                out.extend_from_slice(origin_peer.as_bytes());
                out.push(*caps_version);
                out.extend_from_slice(&cap_bits.to_be_bytes());
                out.push(*state_bits);
                out.extend_from_slice(host_sig);
            }
        }
        Ok(out)
    }

    pub fn decode(mut buf: &[u8]) -> Result<Self, &'static str> {
        let pkt_type = take_u8(&mut buf)?;
        let pkt = match pkt_type {
            PKT_INIT_CHUNK => {
                let session_id = take_arr::<16>(&mut buf)?;
                let total_len = take_u32(&mut buf)?;
                if total_len == 0 || (total_len as usize) > MAX_STREAM_INIT_BYTES {
                    return Err("init chunk total_len out of bounds");
                }
                let chunk_idx = take_u16(&mut buf)?;
                let total_chunks = take_u16(&mut buf)?;
                if total_chunks == 0 || chunk_idx >= total_chunks {
                    return Err("invalid init chunk index");
                }
                let sig = take_arr::<64>(&mut buf)?;
                let data_len = take_u16(&mut buf)? as usize;
                if data_len > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("init chunk payload exceeds block limit");
                }
                let data = take_bytes(&mut buf, data_len)?.to_vec();
                Self::InitChunk {
                    session_id,
                    total_len,
                    chunk_idx,
                    total_chunks,
                    sig,
                    data,
                }
            }
            PKT_SEGMENT_META => {
                let session_id = take_arr::<16>(&mut buf)?;
                let epoch = take_u32(&mut buf)?;
                let seg_idx = take_u32(&mut buf)?;
                let total_len = take_u32(&mut buf)?;
                if total_len == 0 || (total_len as usize) > MAX_STREAM_SEGMENT_BYTES {
                    return Err("segment meta total_len out of bounds");
                }
                let duration_ms = take_u32(&mut buf)?;
                let total_blocks = take_u16(&mut buf)?;
                let expected_blocks = expected_block_count(total_len)?;
                if total_blocks != expected_blocks {
                    return Err("segment meta total_blocks mismatch");
                }
                let sha256 = take_arr::<32>(&mut buf)?;
                let sig = take_arr::<64>(&mut buf)?;
                Self::SegmentMeta {
                    session_id,
                    epoch,
                    seg_idx,
                    total_len,
                    duration_ms,
                    total_blocks,
                    sha256,
                    sig,
                }
            }
            PKT_BLOCK => {
                let session_id = take_arr::<16>(&mut buf)?;
                let epoch = take_u32(&mut buf)?;
                let seg_idx = take_u32(&mut buf)?;
                let block_idx = take_u16(&mut buf)?;
                let total_blocks = take_u16(&mut buf)?;
                if total_blocks == 0 || block_idx >= total_blocks {
                    return Err("invalid block index");
                }
                let data_len = take_u16(&mut buf)? as usize;
                if data_len == 0 || data_len > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("block data len out of bounds");
                }
                let data = take_bytes(&mut buf, data_len)?.to_vec();
                Self::Block {
                    session_id,
                    epoch,
                    seg_idx,
                    block_idx,
                    total_blocks,
                    data,
                }
            }
            PKT_PULL_REQUEST => {
                let session_id = take_arr::<16>(&mut buf)?;
                let epoch = take_u32(&mut buf)?;
                let seg_idx = take_u32(&mut buf)?;
                let count = take_u8(&mut buf)? as usize;
                if count == 0 || count > MAX_PULL_BLOCKS_PER_REQ {
                    return Err("pull request block count out of bounds");
                }
                let mut blocks = Vec::with_capacity(count);
                for _ in 0..count {
                    blocks.push(take_u16(&mut buf)?);
                }
                Self::PullRequest {
                    session_id,
                    epoch,
                    seg_idx,
                    blocks,
                }
            }
            PKT_NACK_BITMAP => {
                let session_id = take_arr::<16>(&mut buf)?;
                let epoch = take_u32(&mut buf)?;
                let seg_idx = take_u32(&mut buf)?;
                let start_block = take_u16(&mut buf)?;
                let bitmap = take_u64(&mut buf)?;
                Self::NackBitmap {
                    session_id,
                    epoch,
                    seg_idx,
                    start_block,
                    bitmap,
                }
            }
            PKT_DELAY_PING => Self::DelayPing {
                nonce: take_u32(&mut buf)?,
                sender_tx_ms: take_u32(&mut buf)?,
            },
            PKT_DELAY_PONG => Self::DelayPong {
                nonce: take_u32(&mut buf)?,
                sender_tx_ms: take_u32(&mut buf)?,
                receiver_rx_ms: take_u32(&mut buf)?,
            },
            PKT_STREAM_EOF => Self::StreamEof {
                session_id: take_arr::<16>(&mut buf)?,
                epoch: take_u32(&mut buf)?,
                final_seg_idx: take_u32(&mut buf)?,
            },
            PKT_SWARM_STATUS => Self::SwarmStatus {
                session_id: take_arr::<16>(&mut buf)?,
                epoch: take_u32(&mut buf)?,
                buffered_ahead_ms: take_u32(&mut buf)?,
                playhead_seg: take_u32(&mut buf)?,
                flags: take_u8(&mut buf)?,
            },
            PKT_SWARM_ADVERT => {
                let session_id = take_arr::<16>(&mut buf)?;
                let epoch = take_u32(&mut buf)?;
                let peer_slot = take_u8(&mut buf)?;
                if (peer_slot as usize) >= MAX_SWARM_PEERS {
                    return Err("swarm advert peer_slot out of bounds");
                }
                Self::SwarmAdvert {
                    session_id,
                    epoch,
                    peer_slot,
                    reachable_peers_mask: take_u16(&mut buf)?,
                    have_seg_base: take_u32(&mut buf)?,
                    have_seg_bitmap: take_u64(&mut buf)?,
                    upload_kbps: take_u16(&mut buf)?,
                    flags: take_u8(&mut buf)?,
                }
            }
            PKT_RELAY_FORWARD => {
                let target_slot = take_u8(&mut buf)?;
                let origin_slot = take_u8(&mut buf)?;
                if (target_slot as usize) >= MAX_SWARM_PEERS
                    || (origin_slot as usize) >= MAX_SWARM_PEERS
                {
                    return Err("relay slot out of bounds");
                }
                let plen = take_u16(&mut buf)? as usize;
                if plen == 0 || plen > STREAM_BLOCK_PAYLOAD_BYTES + 128 {
                    return Err("relay payload len out of bounds");
                }
                let payload = take_bytes(&mut buf, plen)?.to_vec();
                if payload[0] == PKT_RELAY_FORWARD {
                    return Err("nested relay forward rejected");
                }
                Self::RelayForward {
                    target_slot,
                    origin_slot,
                    payload,
                }
            }
            PKT_UPLOAD_PROBE => {
                let probe_id = take_u32(&mut buf)?;
                let seq = take_u16(&mut buf)?;
                let total_pkts = take_u16(&mut buf)?;
                if total_pkts == 0 || total_pkts > MAX_UPLOAD_PROBE_PACKETS || seq >= total_pkts {
                    return Err("upload probe seq out of bounds");
                }
                let payload_len = take_u16(&mut buf)?;
                let pad_len = take_u16(&mut buf)? as usize;
                if pad_len > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("upload probe padding too large");
                }
                let padding = take_bytes(&mut buf, pad_len)?.to_vec();
                Self::UploadProbe {
                    probe_id,
                    seq,
                    total_pkts,
                    payload_len,
                    padding,
                }
            }
            PKT_UPLOAD_PROBE_ACK => Self::UploadProbeAck {
                probe_id: take_u32(&mut buf)?,
                received_pkts: take_u16(&mut buf)?,
                received_bytes: take_u32(&mut buf)?,
                elapsed_ms: take_u32(&mut buf)?,
                min_rtt_ms: take_u16(&mut buf)?,
                max_rtt_ms: take_u16(&mut buf)?,
            },
            PKT_AUDIO_ONLY_REQ => {
                let session_id = take_arr::<16>(&mut buf)?;
                let flag = take_u8(&mut buf)?;
                if flag > 1 {
                    return Err("invalid audio only request flag");
                }
                Self::AudioOnlyRequest {
                    session_id,
                    enabled: flag == 1,
                }
            }
            PKT_AUDIO_INIT_CHUNK => {
                let session_id = take_arr::<16>(&mut buf)?;
                let total_len = take_u32(&mut buf)?;
                if total_len == 0 || (total_len as usize) > MAX_STREAM_INIT_BYTES {
                    return Err("audio init chunk total_len out of bounds");
                }
                let chunk_idx = take_u16(&mut buf)?;
                let total_chunks = take_u16(&mut buf)?;
                if total_chunks == 0 || chunk_idx >= total_chunks {
                    return Err("invalid audio init chunk index");
                }
                let sig = take_arr::<64>(&mut buf)?;
                let data_len = take_u16(&mut buf)? as usize;
                if data_len > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("audio init chunk payload exceeds block limit");
                }
                let data = take_bytes(&mut buf, data_len)?.to_vec();
                Self::AudioInitChunk {
                    session_id,
                    total_len,
                    chunk_idx,
                    total_chunks,
                    sig,
                    data,
                }
            }
            PKT_AUDIO_SEGMENT_META => {
                let session_id = take_arr::<16>(&mut buf)?;
                let epoch = take_u32(&mut buf)?;
                let seg_idx = take_u32(&mut buf)?;
                let total_len = take_u32(&mut buf)?;
                if total_len == 0 || (total_len as usize) > MAX_STREAM_SEGMENT_BYTES {
                    return Err("audio segment meta total_len out of bounds");
                }
                let duration_ms = take_u32(&mut buf)?;
                let total_blocks = take_u16(&mut buf)?;
                let expected_blocks = expected_block_count(total_len)?;
                if total_blocks != expected_blocks {
                    return Err("audio segment meta total_blocks mismatch");
                }
                let sha256 = take_arr::<32>(&mut buf)?;
                let sig = take_arr::<64>(&mut buf)?;
                Self::AudioSegmentMeta {
                    session_id,
                    epoch,
                    seg_idx,
                    total_len,
                    duration_ms,
                    total_blocks,
                    sha256,
                    sig,
                }
            }
            PKT_AUDIO_BLOCK => {
                let session_id = take_arr::<16>(&mut buf)?;
                let epoch = take_u32(&mut buf)?;
                let seg_idx = take_u32(&mut buf)?;
                let block_idx = take_u16(&mut buf)?;
                let total_blocks = take_u16(&mut buf)?;
                if total_blocks == 0 || block_idx >= total_blocks {
                    return Err("invalid audio block index");
                }
                let data_len = take_u16(&mut buf)? as usize;
                if data_len == 0 || data_len > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("audio block data len out of bounds");
                }
                let data = take_bytes(&mut buf, data_len)?.to_vec();
                Self::AudioBlock {
                    session_id,
                    epoch,
                    seg_idx,
                    block_idx,
                    total_blocks,
                    data,
                }
            }
            PKT_FEC_BLOCK => {
                let session_id = take_arr::<16>(&mut buf)?;
                let epoch = take_u32(&mut buf)?;
                let seg_idx = take_u32(&mut buf)?;
                let start_block = take_u16(&mut buf)?;
                let stride = take_u8(&mut buf)?;
                if !(1..=8).contains(&stride) {
                    return Err("fec stride out of bounds");
                }
                let count = take_u8(&mut buf)?;
                if !(2..=16).contains(&count) {
                    return Err("fec count out of bounds");
                }
                let total_blocks = take_u16(&mut buf)?;
                if total_blocks == 0 || start_block >= total_blocks {
                    return Err("invalid fec start_block");
                }
                let last_covered =
                    (start_block as usize) + ((count as usize) - 1) * (stride as usize);
                if last_covered >= (total_blocks as usize) {
                    return Err("fec group exceeds total_blocks");
                }
                let xor_len = take_u16(&mut buf)?;
                let max_xor_len = (STREAM_BLOCK_PAYLOAD_BYTES.next_power_of_two() - 1) as u16;
                if xor_len > max_xor_len {
                    return Err("fec xor_len out of bounds");
                }
                let data_len = take_u16(&mut buf)? as usize;
                if data_len == 0 || data_len > STREAM_BLOCK_PAYLOAD_BYTES {
                    return Err("fec data len out of bounds");
                }
                let data = take_bytes(&mut buf, data_len)?.to_vec();
                Self::FecBlock {
                    session_id,
                    epoch,
                    seg_idx,
                    start_block,
                    stride,
                    count,
                    total_blocks,
                    xor_len,
                    data,
                }
            }
            PKT_QUALITY_REQ => Self::QualityRequest {
                session_id: take_arr::<16>(&mut buf)?,
                target_kbps: take_u16(&mut buf)?,
                max_height: take_u16(&mut buf)?,
            },
            PKT_QUALITY_NOTICE => Self::QualityNotice {
                session_id: take_arr::<16>(&mut buf)?,
                target_kbps: take_u16(&mut buf)?,
                max_height: take_u16(&mut buf)?,
            },
            PKT_PEER_CAPS => {
                let session_id = take_arr::<16>(&mut buf)?;
                let caps_version = take_u8(&mut buf)?;
                if caps_version != PEER_CAPS_VERSION_V1 {
                    return Err("unsupported peer caps version");
                }
                let cap_bits = take_u32(&mut buf)?;
                let state_bits = take_u8(&mut buf)?;
                Self::PeerCaps {
                    session_id,
                    caps_version,
                    cap_bits,
                    state_bits,
                }
            }
            PKT_PEER_CAPS_RELAY => {
                let session_id = take_arr::<16>(&mut buf)?;
                let origin_role = take_u8(&mut buf)?;
                let origin_len = take_u8(&mut buf)? as usize;
                if origin_len > MAX_PEER_CAPS_ORIGIN_LEN {
                    return Err("peer caps origin len out of bounds");
                }
                let origin_bytes = take_bytes(&mut buf, origin_len)?;
                let origin_peer = std::str::from_utf8(origin_bytes)
                    .map_err(|_| "invalid utf8 in peer caps origin")?
                    .to_string();
                validate_peer_caps_origin(origin_role, &origin_peer)?;
                let caps_version = take_u8(&mut buf)?;
                if caps_version != PEER_CAPS_VERSION_V1 {
                    return Err("unsupported peer caps version");
                }
                let cap_bits = take_u32(&mut buf)?;
                let state_bits = take_u8(&mut buf)?;
                let host_sig = take_arr::<64>(&mut buf)?;
                Self::PeerCapsRelay {
                    session_id,
                    origin_role,
                    origin_peer,
                    caps_version,
                    cap_bits,
                    state_bits,
                    host_sig,
                }
            }
            _ => return Err("unknown stream packet type"),
        };
        if !buf.is_empty() {
            return Err("trailing bytes in stream packet");
        }
        Ok(pkt)
    }
}

pub fn expected_block_count(total_len: u32) -> Result<u16, &'static str> {
    if total_len == 0 || (total_len as usize) > MAX_STREAM_SEGMENT_BYTES {
        return Err("segment total_len out of bounds");
    }
    let blocks = (total_len as usize).div_ceil(STREAM_BLOCK_PAYLOAD_BYTES);
    u16::try_from(blocks).map_err(|_| "segment too many blocks")
}

/// Reassembles an Ed25519-authenticated init segment (`<= 256 KiB`).
pub struct InitSegmentAssembler {
    session_id: [u8; 16],
    track_kind: u8,
    total_len: usize,
    total_chunks: u16,
    sig: [u8; 64],
    received: Vec<bool>,
    received_count: usize,
    buf: Vec<u8>,
}

impl InitSegmentAssembler {
    pub fn new(session_id: [u8; 16]) -> Self {
        Self::new_with_track(session_id, STREAM_TRACK_VIDEO_AUDIO)
    }

    pub fn new_with_track(session_id: [u8; 16], track_kind: u8) -> Self {
        Self {
            session_id,
            track_kind,
            total_len: 0,
            total_chunks: 0,
            sig: [0u8; 64],
            received: Vec::new(),
            received_count: 0,
            buf: Vec::new(),
        }
    }

    pub fn reset(&mut self) {
        self.total_len = 0;
        self.total_chunks = 0;
        self.sig = [0u8; 64];
        self.received.clear();
        self.received_count = 0;
        self.buf.clear();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn insert_chunk(
        &mut self,
        session_id: &[u8; 16],
        total_len: u32,
        chunk_idx: u16,
        total_chunks: u16,
        sig: &[u8; 64],
        data: &[u8],
        wire_room: &str,
        host_pubkey: Option<&[u8; 32]>,
    ) -> Result<Option<Vec<u8>>, &'static str> {
        if session_id != &self.session_id {
            return Ok(None);
        }
        let len = total_len as usize;
        if len == 0 || len > MAX_STREAM_INIT_BYTES {
            return Err("init total_len out of bounds");
        }
        let expected_chunks = len.div_ceil(STREAM_BLOCK_PAYLOAD_BYTES);
        if total_chunks as usize != expected_chunks || chunk_idx >= total_chunks {
            return Err("init chunk geometry mismatch");
        }
        if self.total_len == 0 {
            self.total_len = len;
            self.total_chunks = total_chunks;
            self.sig = *sig;
            self.received = vec![false; expected_chunks];
            self.buf = vec![0u8; len];
        } else if self.total_len != len || self.total_chunks != total_chunks || self.sig != *sig {
            return Err("init chunk header mismatch");
        }

        let start = (chunk_idx as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
        let expected_slice = (len - start).min(STREAM_BLOCK_PAYLOAD_BYTES);
        if data.len() != expected_slice {
            return Err("init chunk slice len mismatch");
        }
        if !self.received[chunk_idx as usize] {
            self.buf[start..start + expected_slice].copy_from_slice(data);
            self.received[chunk_idx as usize] = true;
            self.received_count += 1;
        }
        if self.received_count == self.received.len() {
            if let Some(pk) = host_pubkey {
                verify_init_segment_for_track(
                    pk,
                    wire_room,
                    &self.session_id,
                    self.track_kind,
                    &self.buf,
                    &self.sig,
                )?;
            }
            return Ok(Some(std::mem::take(&mut self.buf)));
        }
        Ok(None)
    }

    pub fn missing_chunks(&self, max_count: usize) -> Vec<u16> {
        self.received
            .iter()
            .enumerate()
            .filter_map(|(idx, &got)| (!got).then_some(idx as u16))
            .take(max_count)
            .collect()
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum AssembleResult {
    Pending,
    Ignored,
    Complete {
        seg_idx: u32,
        epoch: u32,
        duration_ms: u32,
        bytes: Vec<u8>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FecParityGroup {
    pub start_block: u16,
    pub stride: u8,
    pub count: u8,
    pub xor_len: u16,
    pub data: Vec<u8>,
}

/// Generates interleaved XOR FEC parity groups across `seg_bytes` using stripe stride `stride`
/// and at most `max_group_size` data blocks per parity packet.
/// Repairs up to `stride` consecutive lost packets in 0 ms without a NACK round-trip.
pub fn generate_interleaved_xor_fec(
    seg_bytes: &[u8],
    stride: u8,
    max_group_size: u8,
) -> Vec<FecParityGroup> {
    let total_blocks = seg_bytes.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES);
    if total_blocks < 2 {
        return Vec::new();
    }
    let s = stride.clamp(1, 8) as usize;
    let g = max_group_size.clamp(2, 16) as usize;
    let mut out = Vec::new();
    for r in 0..s {
        let mut stripe: Vec<usize> = Vec::new();
        let mut idx = r;
        while idx < total_blocks {
            stripe.push(idx);
            idx += s;
        }
        for chunk in stripe.chunks(g) {
            if chunk.len() < 2 {
                continue;
            }
            let mut max_len = 0usize;
            for &bidx in chunk {
                let start = bidx * STREAM_BLOCK_PAYLOAD_BYTES;
                let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(seg_bytes.len());
                max_len = max_len.max(end - start);
            }
            if max_len == 0 {
                continue;
            }
            let mut xor_buf = vec![0u8; max_len];
            let mut xor_len = 0u16;
            for &bidx in chunk {
                let start = bidx * STREAM_BLOCK_PAYLOAD_BYTES;
                let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(seg_bytes.len());
                let slice = &seg_bytes[start..end];
                xor_len ^= slice.len() as u16;
                for (dst, &src) in xor_buf.iter_mut().zip(slice.iter()) {
                    *dst ^= src;
                }
            }
            out.push(FecParityGroup {
                start_block: chunk[0] as u16,
                stride: s as u8,
                count: chunk.len() as u8,
                xor_len,
                data: xor_buf,
            });
        }
    }
    out
}

/// Chooses the adaptive XOR FEC group size based on random loss vs. RTT/buffer congestion.
/// Returns `None` on clean links (0% overhead) and during congestion spikes (avoids death spirals).
pub fn select_fec_group_size(
    nack_ratio: f64,
    congestion_streak_ms: u64,
    data_saver: bool,
) -> Option<u8> {
    if congestion_streak_ms >= 1_500 {
        return None;
    }
    if nack_ratio > 0.06 {
        return Some(if data_saver { 10 } else { 6 });
    }
    if nack_ratio > 0.015 {
        return Some(if data_saver { 12 } else { 8 });
    }
    None
}

pub const MAX_FEC_GROUPS_PER_SEGMENT_MIN: usize = 64;
pub const MAX_FEC_GROUPS_PER_SEGMENT_MAX: usize = 192;

/// Bounded dynamic pending-FEC group cap per in-flight segment.
/// Scales with segment size while keeping worst-case RAM bounded across all
/// `MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER` (8) segments (`8 * 192 * ~1.14 KiB ≈ 1.75 MiB`).
#[inline]
pub fn max_pending_fec_groups(total_blocks: u16) -> usize {
    ((total_blocks as usize) / 2).clamp(
        MAX_FEC_GROUPS_PER_SEGMENT_MIN,
        MAX_FEC_GROUPS_PER_SEGMENT_MAX,
    )
}

/// Attempts immediate zero-allocation recovery for an incoming XOR FEC group.
/// - Returns `Some(false)` when all covered blocks are already present (nothing to store).
/// - Returns `Some(true)` when exactly 1 block was missing and recovered directly into `seg.buf`.
/// - Returns `None` when 2+ blocks are missing (caller may queue in `seg.fec_groups`).
fn try_recover_fec_group_in_place(
    seg: &mut InFlightSegment,
    start_block: u16,
    stride: u8,
    count: u8,
    xor_len: u16,
    data: &[u8],
) -> Option<bool> {
    let mut missing_idx: Option<usize> = None;
    let mut missing_count = 0usize;
    for k in 0..(count as usize) {
        let bidx = (start_block as usize) + k * (stride as usize);
        if bidx >= seg.received.len() {
            return Some(false);
        }
        if !seg.received[bidx] {
            missing_idx = Some(bidx);
            missing_count += 1;
            if missing_count > 1 {
                return None;
            }
        }
    }
    if missing_count == 0 {
        return Some(false);
    }
    let m_idx = missing_idx?;
    let m_start = m_idx * STREAM_BLOCK_PAYLOAD_BYTES;
    let m_expected_len = (seg.total_len - m_start).min(STREAM_BLOCK_PAYLOAD_BYTES);
    let mut rec_len = xor_len;
    for k in 0..(count as usize) {
        let bidx = (start_block as usize) + k * (stride as usize);
        if bidx == m_idx {
            continue;
        }
        let b_start = bidx * STREAM_BLOCK_PAYLOAD_BYTES;
        let b_len = (seg.total_len - b_start).min(STREAM_BLOCK_PAYLOAD_BYTES);
        rec_len ^= b_len as u16;
    }
    if (rec_len as usize) == m_expected_len && m_expected_len <= data.len() {
        let dst = &mut seg.buf[m_start..m_start + m_expected_len];
        dst.copy_from_slice(&data[..m_expected_len]);
        for k in 0..(count as usize) {
            let bidx = (start_block as usize) + k * (stride as usize);
            if bidx == m_idx {
                continue;
            }
            let b_start = bidx * STREAM_BLOCK_PAYLOAD_BYTES;
            let b_len = (seg.total_len - b_start).min(STREAM_BLOCK_PAYLOAD_BYTES);
            let copy_len = b_len.min(m_expected_len);
            for j in 0..copy_len {
                seg.buf[m_start + j] ^= seg.buf[b_start + j];
            }
        }
        seg.received[m_idx] = true;
        seg.received_count += 1;
        let m_u16 = m_idx as u16;
        seg.highest_received_block =
            Some(seg.highest_received_block.map_or(m_u16, |h| h.max(m_u16)));
        Some(true)
    } else {
        Some(false)
    }
}

struct PendingFecGroup {
    start_block: u16,
    stride: u8,
    count: u8,
    xor_len: u16,
    data: Vec<u8>,
}

fn resolve_pending_fec(seg: &mut InFlightSegment) {
    loop {
        let mut recovered_any = false;
        let mut i = 0;
        while i < seg.fec_groups.len() {
            let group = &seg.fec_groups[i];
            let mut missing_idx: Option<usize> = None;
            let mut missing_count = 0usize;
            for k in 0..(group.count as usize) {
                let bidx = (group.start_block as usize) + k * (group.stride as usize);
                if bidx >= seg.received.len() {
                    missing_count = 2;
                    break;
                }
                if !seg.received[bidx] {
                    missing_idx = Some(bidx);
                    missing_count += 1;
                    if missing_count > 1 {
                        break;
                    }
                }
            }
            if missing_count == 0 {
                seg.fec_groups.swap_remove(i);
                continue;
            }
            if missing_count == 1 {
                let m_idx = missing_idx.unwrap();
                let m_start = m_idx * STREAM_BLOCK_PAYLOAD_BYTES;
                let m_expected_len = (seg.total_len - m_start).min(STREAM_BLOCK_PAYLOAD_BYTES);
                let mut rec_len = group.xor_len;
                for k in 0..(group.count as usize) {
                    let bidx = (group.start_block as usize) + k * (group.stride as usize);
                    if bidx == m_idx {
                        continue;
                    }
                    let b_start = bidx * STREAM_BLOCK_PAYLOAD_BYTES;
                    let b_len = (seg.total_len - b_start).min(STREAM_BLOCK_PAYLOAD_BYTES);
                    rec_len ^= b_len as u16;
                }
                if (rec_len as usize) == m_expected_len && m_expected_len <= group.data.len() {
                    let dst = &mut seg.buf[m_start..m_start + m_expected_len];
                    dst.copy_from_slice(&group.data[..m_expected_len]);
                    for k in 0..(group.count as usize) {
                        let bidx = (group.start_block as usize) + k * (group.stride as usize);
                        if bidx == m_idx {
                            continue;
                        }
                        let b_start = bidx * STREAM_BLOCK_PAYLOAD_BYTES;
                        let b_len = (seg.total_len - b_start).min(STREAM_BLOCK_PAYLOAD_BYTES);
                        let copy_len = b_len.min(m_expected_len);
                        for j in 0..copy_len {
                            seg.buf[m_start + j] ^= seg.buf[b_start + j];
                        }
                    }
                    seg.received[m_idx] = true;
                    seg.received_count += 1;
                    let m_u16 = m_idx as u16;
                    seg.highest_received_block =
                        Some(seg.highest_received_block.map_or(m_u16, |h| h.max(m_u16)));
                    recovered_any = true;
                }
                seg.fec_groups.swap_remove(i);
                continue;
            }
            i += 1;
        }
        if !recovered_any {
            break;
        }
    }
}

struct InFlightSegment {
    duration_ms: u32,
    total_len: usize,
    total_blocks: u16,
    sha256: [u8; 32],
    received: Vec<bool>,
    received_count: usize,
    highest_received_block: Option<u16>,
    buf: Vec<u8>,
    fec_groups: Vec<PendingFecGroup>,
}

/// Viewer-side segment reassembler capped at `MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER` (8).
/// Drops stale `(session_id, epoch)` packets, validates block bounds, and checks SHA-256.
pub struct StreamSegmentAssembler {
    wire_room: String,
    session_id: [u8; 16],
    epoch: u32,
    host_pubkey: Option<[u8; 32]>,
    track_kind: u8,
    in_flight: BTreeMap<u32, InFlightSegment>,
}

impl StreamSegmentAssembler {
    pub fn new(
        wire_room: String,
        session_id: [u8; 16],
        epoch: u32,
        host_pubkey: Option<[u8; 32]>,
    ) -> Self {
        Self::new_with_track(
            wire_room,
            session_id,
            epoch,
            host_pubkey,
            STREAM_TRACK_VIDEO_AUDIO,
        )
    }

    pub fn new_with_track(
        wire_room: String,
        session_id: [u8; 16],
        epoch: u32,
        host_pubkey: Option<[u8; 32]>,
        track_kind: u8,
    ) -> Self {
        Self {
            wire_room,
            session_id,
            epoch,
            host_pubkey,
            track_kind,
            in_flight: BTreeMap::new(),
        }
    }

    pub fn reset_epoch(&mut self, epoch: u32) {
        self.epoch = epoch;
        self.in_flight.clear();
    }

    pub fn set_host_pubkey(&mut self, host_pubkey: Option<[u8; 32]>) {
        self.host_pubkey = host_pubkey;
    }

    pub fn in_flight_count(&self) -> usize {
        self.in_flight.len()
    }

    /// Drops all in-flight entries strictly below `min_seg_idx` (e.g. stale pre-seek segments).
    pub fn prune_below(&mut self, min_seg_idx: u32) -> usize {
        let before = self.in_flight.len();
        self.in_flight.retain(|&k, _| k >= min_seg_idx);
        before.saturating_sub(self.in_flight.len())
    }

    /// Evicts the in-flight segment furthest from `focus_seg` ONLY if it is strictly farther
    /// than `candidate_seg`, keeping the assembly window anchored around the active playhead.
    pub fn evict_furthest_if_farther(&mut self, focus_seg: u32, candidate_seg: u32) -> Option<u32> {
        let cand_dist = candidate_seg.abs_diff(focus_seg);
        let (&victim, _) = self
            .in_flight
            .iter()
            .max_by_key(|(&k, _)| k.abs_diff(focus_seg))?;
        if victim.abs_diff(focus_seg) > cand_dist {
            self.in_flight.remove(&victim);
            Some(victim)
        } else {
            None
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn accept_meta(
        &mut self,
        session_id: &[u8; 16],
        epoch: u32,
        seg_idx: u32,
        total_len: u32,
        duration_ms: u32,
        total_blocks: u16,
        sha256: [u8; 32],
        sig: &[u8; 64],
    ) -> Result<bool, &'static str> {
        if session_id != &self.session_id || epoch != self.epoch {
            return Ok(false);
        }
        let expected_blocks = expected_block_count(total_len)?;
        if total_blocks != expected_blocks {
            return Err("total_blocks mismatch");
        }
        if let Some(pk) = &self.host_pubkey {
            let hdr = StreamSegmentHeader {
                wire_room: self.wire_room.clone(),
                session_id: *session_id,
                epoch,
                seg_idx,
                byte_len: total_len,
                duration_ms,
                sha256,
            };
            verify_segment_header_for_track(pk, &hdr, self.track_kind, sig)?;
        }
        if let Some(existing) = self.in_flight.get(&seg_idx) {
            if existing.sha256 == sha256 && existing.total_len == total_len as usize {
                return Ok(true);
            }
            // Authenticated same-epoch ABR handoff superseded this segment with a new
            // bitrate/size — drop the stale in-flight buffer so incoming blocks match cleanly.
            self.in_flight.remove(&seg_idx);
        }
        if self.in_flight.len() >= MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER {
            return Err("in-flight segment limit reached");
        }
        let len = total_len as usize;
        self.in_flight.insert(
            seg_idx,
            InFlightSegment {
                duration_ms,
                total_len: len,
                total_blocks,
                sha256,
                received: vec![false; total_blocks as usize],
                received_count: 0,
                highest_received_block: None,
                buf: vec![0u8; len],
                fec_groups: Vec::new(),
            },
        );
        Ok(true)
    }

    pub fn insert_block(
        &mut self,
        session_id: &[u8; 16],
        epoch: u32,
        seg_idx: u32,
        block_idx: u16,
        total_blocks: u16,
        data: &[u8],
    ) -> Result<AssembleResult, &'static str> {
        if session_id != &self.session_id || epoch != self.epoch {
            return Ok(AssembleResult::Ignored);
        }
        let Some(seg) = self.in_flight.get_mut(&seg_idx) else {
            return Ok(AssembleResult::Ignored);
        };
        if total_blocks != seg.total_blocks || block_idx >= seg.total_blocks {
            return Err("block_idx out of bounds");
        }
        let start = (block_idx as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
        let expected_len = (seg.total_len - start).min(STREAM_BLOCK_PAYLOAD_BYTES);
        if data.len() != expected_len {
            return Err("block payload len mismatch");
        }
        if !seg.received[block_idx as usize] {
            seg.buf[start..start + expected_len].copy_from_slice(data);
            seg.received[block_idx as usize] = true;
            seg.received_count += 1;
            seg.highest_received_block = Some(
                seg.highest_received_block
                    .map_or(block_idx, |h| h.max(block_idx)),
            );
            if !seg.fec_groups.is_empty() {
                resolve_pending_fec(seg);
            }
        }
        if seg.received_count == seg.total_blocks as usize {
            let done = self.in_flight.remove(&seg_idx).unwrap();
            let digest = sha256_bytes(&done.buf);
            if digest != done.sha256 {
                return Err("segment SHA-256 verification failed");
            }
            return Ok(AssembleResult::Complete {
                seg_idx,
                epoch: self.epoch,
                duration_ms: done.duration_ms,
                bytes: done.buf,
            });
        }
        Ok(AssembleResult::Pending)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn insert_fec_block(
        &mut self,
        session_id: &[u8; 16],
        epoch: u32,
        seg_idx: u32,
        start_block: u16,
        stride: u8,
        count: u8,
        total_blocks: u16,
        xor_len: u16,
        data: &[u8],
    ) -> Result<AssembleResult, &'static str> {
        if session_id != &self.session_id || epoch != self.epoch {
            return Ok(AssembleResult::Ignored);
        }
        let Some(seg) = self.in_flight.get_mut(&seg_idx) else {
            return Ok(AssembleResult::Ignored);
        };
        if total_blocks != seg.total_blocks {
            return Err("fec total_blocks mismatch");
        }
        if !(1..=8).contains(&stride) || !(2..=16).contains(&count) {
            return Err("fec stride/count out of bounds");
        }
        let last_covered = (start_block as usize) + ((count as usize) - 1) * (stride as usize);
        if start_block >= seg.total_blocks || last_covered >= (seg.total_blocks as usize) {
            return Err("fec group out of bounds");
        }
        if data.is_empty() || data.len() > STREAM_BLOCK_PAYLOAD_BYTES {
            return Err("fec data len out of bounds");
        }
        let max_xor_len = (STREAM_BLOCK_PAYLOAD_BYTES.next_power_of_two() - 1) as u16;
        if xor_len > max_xor_len {
            return Err("fec xor_len out of bounds");
        }
        let cap = max_pending_fec_groups(seg.total_blocks);
        match try_recover_fec_group_in_place(seg, start_block, stride, count, xor_len, data) {
            Some(true) => {
                // Recovered immediately without allocating/queuing; cascade any waiting groups.
                if !seg.fec_groups.is_empty() {
                    resolve_pending_fec(seg);
                }
            }
            Some(false) => {}
            None => {
                let already_stored = seg.fec_groups.iter().any(|g| {
                    g.start_block == start_block && g.stride == stride && g.count == count
                });
                if !already_stored && seg.fec_groups.len() < cap {
                    seg.fec_groups.push(PendingFecGroup {
                        start_block,
                        stride,
                        count,
                        xor_len,
                        data: data.to_vec(),
                    });
                }
            }
        }
        if seg.received_count == seg.total_blocks as usize {
            let done = self.in_flight.remove(&seg_idx).unwrap();
            let digest = sha256_bytes(&done.buf);
            if digest != done.sha256 {
                return Err("segment SHA-256 verification failed");
            }
            return Ok(AssembleResult::Complete {
                seg_idx,
                epoch: self.epoch,
                duration_ms: done.duration_ms,
                bytes: done.buf,
            });
        }
        Ok(AssembleResult::Pending)
    }

    pub fn missing_blocks(&self, seg_idx: u32, max_count: usize) -> Vec<u16> {
        let Some(seg) = self.in_flight.get(&seg_idx) else {
            return Vec::new();
        };
        seg.received
            .iter()
            .enumerate()
            .filter_map(|(idx, &got)| (!got).then_some(idx as u16))
            .take(max_count.min(MAX_PULL_BLOCKS_PER_REQ))
            .collect()
    }

    /// Returns `(start_block, bitmap)` where bit `i` is `1` when block `start_block + i` is missing.
    pub fn missing_nack_bitmap(&self, seg_idx: u32) -> Option<(u16, u64)> {
        self.missing_nack_bitmap_capped(seg_idx, 64)
    }

    /// Same as `missing_nack_bitmap`, but caps the number of requested missing blocks to `max_bits` (`1..=64`)
    /// so WAN recovery bursts stay router-friendly.
    pub fn missing_nack_bitmap_capped(&self, seg_idx: u32, max_bits: usize) -> Option<(u16, u64)> {
        let seg = self.in_flight.get(&seg_idx)?;
        let first_missing = seg.received.iter().position(|&got| !got)?;
        let cap = max_bits.clamp(1, 64);
        let mut bitmap = 0u64;
        let mut set_count = 0usize;
        for i in 0..64 {
            let idx = first_missing + i;
            if idx >= seg.received.len() {
                break;
            }
            if !seg.received[idx] {
                bitmap |= 1u64 << i;
                set_count += 1;
                if set_count >= cap {
                    break;
                }
            }
        }
        Some((first_missing as u16, bitmap))
    }

    /// Returns missing block indices strictly below the highest received block minus a 2-packet
    /// WAN reorder margin (unless `include_tail` is true, in which case all remaining blocks are returned).
    pub fn missing_blocks_below_frontier(
        &self,
        seg_idx: u32,
        max_count: usize,
        include_tail: bool,
    ) -> Vec<u16> {
        if include_tail {
            return self.missing_blocks(seg_idx, max_count);
        }
        let Some(seg) = self.in_flight.get(&seg_idx) else {
            return Vec::new();
        };
        let Some(highest) = seg.highest_received_block else {
            return Vec::new();
        };
        let limit = (highest.saturating_sub(2) as usize).min(seg.received.len());
        seg.received[..limit]
            .iter()
            .enumerate()
            .filter_map(|(idx, &got)| (!got).then_some(idx as u16))
            .take(max_count.min(MAX_PULL_BLOCKS_PER_REQ))
            .collect()
    }

    /// Frontier-aware variant of `missing_nack_bitmap_capped`: avoids NACKing unsent blocks while
    /// Host is still transmitting sequentially.
    pub fn missing_nack_bitmap_below_frontier(
        &self,
        seg_idx: u32,
        max_bits: usize,
        include_tail: bool,
    ) -> Option<(u16, u64)> {
        if include_tail {
            return self.missing_nack_bitmap_capped(seg_idx, max_bits);
        }
        let seg = self.in_flight.get(&seg_idx)?;
        let highest = seg.highest_received_block?;
        let limit = (highest.saturating_sub(2) as usize).min(seg.received.len());
        let first_missing = seg.received[..limit].iter().position(|&got| !got)?;
        let cap = max_bits.clamp(1, 64);
        let mut bitmap = 0u64;
        let mut set_count = 0usize;
        for i in 0..64 {
            let idx = first_missing + i;
            if idx >= limit {
                break;
            }
            if !seg.received[idx] {
                bitmap |= 1u64 << i;
                set_count += 1;
                if set_count >= cap {
                    break;
                }
            }
        }
        Some((first_missing as u16, bitmap))
    }

    pub fn drop_segment(&mut self, seg_idx: u32) {
        self.in_flight.remove(&seg_idx);
    }
}

/// Per-peer LEDBAT delay-based congestion controller & token-bucket pacer
/// with a 2-bucket 60s sliding min-RTT window and configurable queue target.
#[derive(Debug, Clone)]
pub struct PerPeerLedbatPacer {
    base_rtt_ms: Option<f64>,
    next_window_min_rtt_ms: Option<f64>,
    window_started_ms: u64,
    smoothed_rtt_ms: Option<f64>,
    rtt_var_ms: f64,
    target_queue_ms: f64,
    rate_kbps: f64,
    tokens_bytes: f64,
    last_refill_ms: u64,
    last_congest_ms: Option<u64>,
    last_rtt_congest_ms: Option<u64>,
    ip_udp_overhead_bytes: usize,
    overhead_reconciled: bool,
}

impl PerPeerLedbatPacer {
    pub fn new(now_ms: u64, initial_kbps: f64) -> Self {
        Self::new_with_overhead(now_ms, initial_kbps, STREAM_IPV4_UDP_OVERHEAD_BYTES, false)
    }

    /// Creates a pacer initialized for the peer's exact L3 IP+UDP overhead (`28` IPv4, `48` IPv6)
    /// so two full wire-sized blocks are immediately available without waiting for refill.
    pub fn new_with_overhead(
        now_ms: u64,
        initial_kbps: f64,
        ip_udp_overhead_bytes: usize,
        overhead_known: bool,
    ) -> Self {
        let rate = initial_kbps.clamp(STREAM_MIN_BITRATE_KBPS, STREAM_MAX_PEER_BITRATE_KBPS);
        let oh = ip_udp_overhead_bytes.clamp(
            STREAM_IPV4_UDP_OVERHEAD_BYTES,
            STREAM_IPV6_UDP_OVERHEAD_BYTES,
        );
        Self {
            base_rtt_ms: None,
            next_window_min_rtt_ms: None,
            window_started_ms: now_ms,
            smoothed_rtt_ms: None,
            rtt_var_ms: 0.0,
            target_queue_ms: STREAM_LEDBAT_TARGET_QUEUE_MS,
            rate_kbps: rate,
            tokens_bytes: (wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, oh) * 2) as f64,
            last_refill_ms: now_ms,
            last_congest_ms: None,
            last_rtt_congest_ms: None,
            ip_udp_overhead_bytes: oh,
            overhead_reconciled: overhead_known,
        }
    }

    /// Sets the L3 IP+UDP overhead (`28` for IPv4, `48` for IPv6).
    /// When reconciling a peer from default/smaller overhead to a larger overhead (e.g. IPv6)
    /// before initial burst reconciliation, tops up `tokens_bytes` by the bounded 2-block delta
    /// (at most `40 B`) so two full wire blocks fit without creating an unbounded burst.
    pub fn set_ip_udp_overhead_bytes(&mut self, overhead: usize) {
        let new_oh = overhead.clamp(
            STREAM_IPV4_UDP_OVERHEAD_BYTES,
            STREAM_IPV6_UDP_OVERHEAD_BYTES,
        );
        if !self.overhead_reconciled || new_oh > self.ip_udp_overhead_bytes {
            let old_2blk =
                (wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, self.ip_udp_overhead_bytes) * 2)
                    as f64;
            let new_2blk = (wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, new_oh) * 2) as f64;
            if new_2blk > old_2blk {
                let delta = new_2blk - old_2blk;
                self.tokens_bytes = (self.tokens_bytes + delta).min(new_2blk);
            }
        }
        self.ip_udp_overhead_bytes = new_oh;
        self.overhead_reconciled = true;
    }

    #[inline]
    pub fn ip_udp_overhead_bytes(&self) -> usize {
        self.ip_udp_overhead_bytes
    }

    #[inline]
    pub fn tokens_bytes(&self) -> f64 {
        self.tokens_bytes
    }

    pub fn set_target_queue_ms(&mut self, target_ms: f64) {
        if target_ms.is_finite() {
            self.target_queue_ms = target_ms.clamp(20.0, 120.0);
        }
    }

    #[inline]
    pub fn rate_kbps(&self) -> f64 {
        self.rate_kbps
    }

    #[inline]
    pub fn last_congest_ms(&self) -> Option<u64> {
        self.last_congest_ms
    }

    #[inline]
    pub fn last_rtt_congest_ms(&self) -> Option<u64> {
        self.last_rtt_congest_ms
    }

    #[inline]
    pub fn smoothed_rtt_ms(&self) -> f64 {
        self.smoothed_rtt_ms.unwrap_or(100.0)
    }

    /// Updates delay estimate. Returns `true` if queue delay exceeded `target_queue_ms` (`-15%` backoff).
    pub fn on_rtt_sample(&mut self, now_ms: u64, rtt_ms: f64) -> bool {
        if !rtt_ms.is_finite() || !(0.0..=30_000.0).contains(&rtt_ms) {
            return false;
        }
        if self.base_rtt_ms.is_none() {
            self.window_started_ms = now_ms;
        } else if now_ms.saturating_sub(self.window_started_ms) >= STREAM_MIN_RTT_WINDOW_MS / 2 {
            self.base_rtt_ms = self.next_window_min_rtt_ms.or(Some(rtt_ms));
            self.next_window_min_rtt_ms = Some(rtt_ms);
            self.window_started_ms = now_ms;
        }
        let base = match self.base_rtt_ms {
            None => rtt_ms,
            Some(prev) => prev.min(rtt_ms),
        };
        self.base_rtt_ms = Some(base);
        self.next_window_min_rtt_ms = Some(match self.next_window_min_rtt_ms {
            None => rtt_ms,
            Some(prev) => prev.min(rtt_ms),
        });
        if let Some(prev_s) = self.smoothed_rtt_ms {
            let diff = (rtt_ms - prev_s).abs();
            self.rtt_var_ms = self.rtt_var_ms * 0.75 + diff * 0.25;
        }
        self.smoothed_rtt_ms = Some(match self.smoothed_rtt_ms {
            None => rtt_ms,
            Some(prev) => prev * 0.75 + rtt_ms * 0.25,
        });
        let queue_delay_ms = rtt_ms - base;
        let low_rate_pkt_ms = if self.rate_kbps <= 350.0 {
            (wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, self.ip_udp_overhead_bytes) as f64 * 8.0
                / self.rate_kbps.max(120.0))
            .min(40.0)
                * 0.5
        } else {
            0.0
        };
        let effective_target =
            self.target_queue_ms + (self.rtt_var_ms * 0.45).min(14.0) + low_rate_pkt_ms;
        if queue_delay_ms > effective_target {
            let factor = if self.rate_kbps <= 300.0 { 0.92 } else { 0.85 };
            self.rate_kbps = (self.rate_kbps * factor).max(STREAM_MIN_BITRATE_KBPS);
            self.last_congest_ms = Some(now_ms);
            self.last_rtt_congest_ms = Some(now_ms);
            true
        } else {
            let gain = ((effective_target - queue_delay_ms) / effective_target).clamp(0.0, 1.0);
            let step = (self.rate_kbps * 0.12).clamp(20.0, 110.0);
            self.rate_kbps = (self.rate_kbps + step * gain)
                .clamp(STREAM_MIN_BITRATE_KBPS, STREAM_MAX_PEER_BITRATE_KBPS);
            false
        }
    }

    /// Backoff on confirmed packet loss (e.g. NACK).
    /// At ultra-low bitrates (`<= 300 kbps`), use a gentler multiplicative decrease (`0.90` vs
    /// `0.80`) so a single random 4% loss cannot collapse pacing below the real-time media floor
    /// while sustained congestion still ramps down to `STREAM_MIN_BITRATE_KBPS`.
    pub fn on_packet_loss(&mut self, now_ms: u64) {
        let factor = if self.rate_kbps <= 300.0 { 0.90 } else { 0.80 };
        self.rate_kbps = (self.rate_kbps * factor).max(STREAM_MIN_BITRATE_KBPS);
        self.last_congest_ms = Some(now_ms);
    }

    /// Aggressive backoff when consecutive DelayPing/DelayPong probes vanish
    /// (indicates flooded tail-drop queue where delay samples can no longer get through).
    pub fn on_ping_timeout(&mut self, now_ms: u64) {
        self.rate_kbps = (self.rate_kbps * 0.65).max(STREAM_MIN_BITRATE_KBPS);
        self.last_congest_ms = Some(now_ms);
    }

    /// Gently restores pacing rate after a transient network blackout ends (healthy pong
    /// received after >= 4 consecutive missed pings) so a 500k link doesn't crawl from 110k.
    pub fn on_blackout_recovery(&mut self, floor_kbps: f64) {
        let target = floor_kbps.clamp(STREAM_MIN_BITRATE_KBPS, STREAM_MAX_PEER_BITRATE_KBPS);
        if self.rate_kbps < target {
            self.rate_kbps = target;
        }
    }

    pub fn refill(&mut self, now_ms: u64, global_cap_kbps: f64) {
        let elapsed_ms = now_ms.saturating_sub(self.last_refill_ms);
        if elapsed_ms == 0 {
            return;
        }
        self.last_refill_ms = now_ms;
        let effective_kbps = self
            .rate_kbps
            .min(global_cap_kbps)
            .max(STREAM_MIN_BITRATE_KBPS);
        let bytes_per_ms = (effective_kbps * 1000.0 / 8.0) / 1000.0;
        let burst_ms = if effective_kbps <= 1_500.0 {
            45.0
        } else if effective_kbps >= 3_000.0 {
            70.0
        } else {
            45.0 + 25.0 * ((effective_kbps - 1_500.0) / 1_500.0)
        };
        let min_burst =
            (wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, self.ip_udp_overhead_bytes) * 2) as f64;
        let burst_cap = (bytes_per_ms * burst_ms).max(min_burst);
        self.tokens_bytes = (self.tokens_bytes + bytes_per_ms * (elapsed_ms as f64)).min(burst_cap);
    }

    pub fn try_consume(&mut self, now_ms: u64, bytes: usize, global_cap_kbps: f64) -> bool {
        self.refill(now_ms, global_cap_kbps);
        let cost = bytes as f64;
        if self.tokens_bytes >= cost {
            self.tokens_bytes -= cost;
            true
        } else {
            false
        }
    }
}

/// Coordinates per-peer LEDBAT pacers and triggers correlated global uplink backoff
/// ONLY when `>= 50%` AND `>= 2` peers jump simultaneously.
#[derive(Debug)]
pub struct HostUplinkCoordinator {
    peers: HashMap<String, PerPeerLedbatPacer>,
    global_cap_kbps: f64,
    max_global_cap_kbps: f64,
    last_global_backoff_ms: Option<u64>,
    initial_peer_kbps: f64,
    voice_active: bool,
}

impl HostUplinkCoordinator {
    pub fn new(initial_global_kbps: f64) -> Self {
        Self::new_with_peer_initial(initial_global_kbps, STREAM_DEFAULT_INITIAL_KBPS)
    }

    pub fn new_with_peer_initial(initial_global_kbps: f64, initial_peer_kbps: f64) -> Self {
        let cap =
            initial_global_kbps.clamp(STREAM_MIN_BITRATE_KBPS, STREAM_MAX_PEER_BITRATE_KBPS * 4.0);
        let peer_init = initial_peer_kbps.clamp(STREAM_MIN_BITRATE_KBPS, cap);
        Self {
            peers: HashMap::new(),
            global_cap_kbps: cap,
            max_global_cap_kbps: cap,
            last_global_backoff_ms: None,
            initial_peer_kbps: peer_init,
            voice_active: false,
        }
    }

    pub fn set_voice_active(&mut self, active: bool) {
        self.voice_active = active;
        let target = if active {
            STREAM_LEDBAT_VOICE_TARGET_QUEUE_MS
        } else {
            STREAM_LEDBAT_TARGET_QUEUE_MS
        };
        for p in self.peers.values_mut() {
            p.set_target_queue_ms(target);
        }
    }

    #[inline]
    pub fn global_cap_kbps(&self) -> f64 {
        self.global_cap_kbps
    }

    pub fn ensure_peer(&mut self, peer_sid: &str, now_ms: u64) -> &mut PerPeerLedbatPacer {
        let voice_active = self.voice_active;
        let init_kbps = self.initial_peer_kbps;
        self.peers.entry(peer_sid.to_string()).or_insert_with(|| {
            let mut p = PerPeerLedbatPacer::new(now_ms, init_kbps);
            if voice_active {
                p.set_target_queue_ms(STREAM_LEDBAT_VOICE_TARGET_QUEUE_MS);
            }
            p
        })
    }

    pub fn ensure_peer_with_overhead(
        &mut self,
        peer_sid: &str,
        now_ms: u64,
        ip_udp_overhead: usize,
    ) -> &mut PerPeerLedbatPacer {
        let voice_active = self.voice_active;
        let init_kbps = self.initial_peer_kbps;
        let p = self.peers.entry(peer_sid.to_string()).or_insert_with(|| {
            let mut p =
                PerPeerLedbatPacer::new_with_overhead(now_ms, init_kbps, ip_udp_overhead, true);
            if voice_active {
                p.set_target_queue_ms(STREAM_LEDBAT_VOICE_TARGET_QUEUE_MS);
            }
            p
        });
        if !p.overhead_reconciled || ip_udp_overhead > p.ip_udp_overhead_bytes {
            p.set_ip_udp_overhead_bytes(ip_udp_overhead);
        }
        p
    }

    pub fn try_consume_send_with_overhead(
        &mut self,
        peer_sid: &str,
        now_ms: u64,
        bytes: usize,
        ip_udp_overhead: usize,
    ) -> bool {
        let effective_cap = if self.voice_active {
            (self.global_cap_kbps - STREAM_VOICE_RESERVE_KBPS).max(STREAM_MIN_BITRATE_KBPS)
        } else {
            self.global_cap_kbps
        };
        self.ensure_peer_with_overhead(peer_sid, now_ms, ip_udp_overhead)
            .try_consume(now_ms, bytes, effective_cap)
    }

    pub fn set_peer_ip_udp_overhead(&mut self, peer_sid: &str, now_ms: u64, overhead: usize) {
        self.ensure_peer_with_overhead(peer_sid, now_ms, overhead);
    }

    pub fn remove_peer(&mut self, peer_sid: &str) {
        self.peers.remove(peer_sid);
    }

    pub fn peer_rate_kbps(&self, peer_sid: &str) -> Option<f64> {
        self.peers.get(peer_sid).map(|p| p.rate_kbps())
    }

    pub fn peer_rtt_ms(&self, peer_sid: &str) -> f64 {
        self.peers
            .get(peer_sid)
            .map_or(100.0, |p| p.smoothed_rtt_ms())
    }

    pub fn peer_recently_congested(&self, peer_sid: &str, now_ms: u64, window_ms: u64) -> bool {
        self.peers.get(peer_sid).is_some_and(|p| {
            p.last_congest_ms()
                .is_some_and(|t| now_ms.saturating_sub(t) <= window_ms)
        })
    }

    /// Records an RTT sample for `peer_sid`. Returns `true` if correlated global backoff fired.
    pub fn on_peer_rtt(&mut self, peer_sid: &str, now_ms: u64, rtt_ms: f64) -> bool {
        let congested = self
            .ensure_peer(peer_sid, now_ms)
            .on_rtt_sample(now_ms, rtt_ms);
        if !congested {
            // Recover global cap on uncongested RTT samples once the last correlated
            // host-uplink backoff has cooled down, so a single slow/lossy peer never
            // permanently pins the shared cap down and starves healthy viewers.
            let backoff_cooled = self
                .last_global_backoff_ms
                .is_none_or(|t| now_ms.saturating_sub(t) >= 2_000);
            if backoff_cooled {
                self.global_cap_kbps = (self.global_cap_kbps + 50.0).min(self.max_global_cap_kbps);
            }
            return false;
        }
        let active = self.peers.len();
        let jumped = self
            .peers
            .values()
            .filter(|p| {
                p.last_rtt_congest_ms()
                    .is_some_and(|t| now_ms.saturating_sub(t) <= STREAM_CORRELATION_WINDOW_MS)
            })
            .count();
        let cooldown_ok = self
            .last_global_backoff_ms
            .is_none_or(|t| now_ms.saturating_sub(t) >= STREAM_CORRELATION_WINDOW_MS);
        if jumped >= 2 && jumped * 2 >= active && cooldown_ok {
            self.global_cap_kbps = (self.global_cap_kbps * 0.85).max(STREAM_MIN_BITRATE_KBPS);
            self.last_global_backoff_ms = Some(now_ms);
            true
        } else {
            false
        }
    }

    pub fn on_peer_loss(&mut self, peer_sid: &str, now_ms: u64) {
        self.ensure_peer(peer_sid, now_ms).on_packet_loss(now_ms);
    }

    pub fn on_peer_ping_timeout(&mut self, peer_sid: &str, now_ms: u64) {
        self.ensure_peer(peer_sid, now_ms).on_ping_timeout(now_ms);
    }

    pub fn on_peer_blackout_recovery(&mut self, peer_sid: &str, now_ms: u64, floor_kbps: f64) {
        self.ensure_peer(peer_sid, now_ms)
            .on_blackout_recovery(floor_kbps);
    }

    pub fn try_consume_send(&mut self, peer_sid: &str, now_ms: u64, bytes: usize) -> bool {
        let effective_cap = if self.voice_active {
            (self.global_cap_kbps - STREAM_VOICE_RESERVE_KBPS).max(STREAM_MIN_BITRATE_KBPS)
        } else {
            self.global_cap_kbps
        };
        self.ensure_peer(peer_sid, now_ms)
            .try_consume(now_ms, bytes, effective_cap)
    }

    pub fn min_peer_rate_kbps(&self) -> Option<f64> {
        self.peers.values().map(|p| p.rate_kbps()).reduce(f64::min)
    }

    pub fn update_target_cap_kbps(&mut self, new_global_kbps: f64) {
        let cap =
            new_global_kbps.clamp(STREAM_MIN_BITRATE_KBPS, STREAM_MAX_PEER_BITRATE_KBPS * 4.0);
        self.max_global_cap_kbps = cap;
        // Preserve any active correlated congestion backoff when the ceiling stays above it;
        // only tighten global_cap_kbps downward if the new ceiling is lower.
        self.global_cap_kbps = self.global_cap_kbps.min(cap);
    }
}

/// User-selectable swarm participation mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SwarmDataMode {
    #[default]
    Balanced,
    DataSaver,
    FullSupport,
}

impl SwarmDataMode {
    pub fn from_wire(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "saver" | "datasaver" | "data_saver" => Self::DataSaver,
            "full" | "fullsupport" | "full_support" => Self::FullSupport,
            _ => Self::Balanced,
        }
    }

    pub fn as_wire(self) -> &'static str {
        match self {
            Self::Balanced => "balanced",
            Self::DataSaver => "saver",
            Self::FullSupport => "full",
        }
    }

    pub fn to_flags(self, on_battery: bool, has_local_file: bool, mirror_ready: bool) -> u8 {
        let mut f = 0u8;
        if self == Self::DataSaver {
            f |= SWARM_FLAG_DATA_SAVER;
        } else if self == Self::FullSupport {
            f |= SWARM_FLAG_FULL_SUPPORT;
        }
        if on_battery {
            f |= SWARM_FLAG_ON_BATTERY;
        }
        if has_local_file {
            f |= SWARM_FLAG_HAS_LOCAL_FILE;
        }
        if mirror_ready && !on_battery && self != Self::DataSaver {
            f |= SWARM_FLAG_MIRROR_READY;
        }
        f
    }
}

/// 3-zone cooperative scheduler priority bands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SwarmZone {
    Urgent,
    Swarm,
    Opportunistic,
}

impl SwarmZone {
    pub fn classify(ahead_secs: f64) -> Self {
        if !ahead_secs.is_finite() || ahead_secs < URGENT_ZONE_SECS {
            Self::Urgent
        } else if ahead_secs < SWARM_ZONE_SECS {
            Self::Swarm
        } else {
            Self::Opportunistic
        }
    }
}

#[derive(Debug, Clone)]
pub struct SwarmPeerState {
    pub peer_slot: u8,
    pub username_lower: String,
    pub reachable_peers_mask: u16,
    pub have_seg_base: u32,
    pub have_seg_bitmap: u64,
    pub upload_kbps: u16,
    pub rtt_ms: f64,
    pub loss_pct: f32,
    pub flags: u8,
    pub last_seen_ms: u64,
    pub eligible_since_ms: Option<u64>,
    pub degraded_since_ms: Option<u64>,
    pub is_mirror: bool,
    pub blocks_received: u64,
    pub blocks_expected: u64,
}

impl SwarmPeerState {
    pub fn new(peer_slot: u8, username_lower: String, now_ms: u64) -> Self {
        Self {
            peer_slot,
            username_lower,
            reachable_peers_mask: 0,
            have_seg_base: 0,
            have_seg_bitmap: 0,
            upload_kbps: 0,
            rtt_ms: 80.0,
            loss_pct: 0.0,
            flags: 0,
            last_seen_ms: now_ms,
            eligible_since_ms: None,
            degraded_since_ms: None,
            is_mirror: false,
            blocks_received: 0,
            blocks_expected: 0,
        }
    }

    #[inline]
    pub fn is_data_saver(&self) -> bool {
        (self.flags & SWARM_FLAG_DATA_SAVER) != 0
    }

    #[inline]
    pub fn is_on_battery(&self) -> bool {
        (self.flags & SWARM_FLAG_ON_BATTERY) != 0
    }

    #[inline]
    pub fn is_full_support(&self) -> bool {
        (self.flags & SWARM_FLAG_FULL_SUPPORT) != 0
    }

    #[inline]
    pub fn has_local_file(&self) -> bool {
        (self.flags & SWARM_FLAG_HAS_LOCAL_FILE) != 0
    }

    #[inline]
    pub fn has_segment(&self, seg_idx: u32) -> bool {
        if seg_idx < self.have_seg_base {
            return false;
        }
        let off = seg_idx - self.have_seg_base;
        if off >= 64 {
            return false;
        }
        (self.have_seg_bitmap & (1u64 << off)) != 0
    }

    #[inline]
    pub fn can_reach(&self, other_slot: u8) -> bool {
        if (other_slot as usize) >= MAX_SWARM_PEERS {
            return false;
        }
        (self.reachable_peers_mask & (1u16 << other_slot)) != 0
    }

    pub fn is_healthy_seeder(&self, now_ms: u64) -> bool {
        !self.is_on_battery()
            && !self.is_data_saver()
            && self.upload_kbps >= 400
            && self.loss_pct <= 4.0
            && now_ms.saturating_sub(self.last_seen_ms) < MIRROR_DISCONNECT_DEMOTE_MS
    }

    pub fn is_mirror_eligible(&self, now_ms: u64) -> bool {
        !self.is_on_battery()
            && !self.is_data_saver()
            && self.upload_kbps >= 600
            && self.rtt_ms <= 120.0
            && self.loss_pct <= 2.0
            && self.reachable_peers_mask != 0
            && now_ms.saturating_sub(self.last_seen_ms) < MIRROR_DISCONNECT_DEMOTE_MS
    }

    pub fn seed_weight(&self) -> u32 {
        if self.is_on_battery() || self.is_data_saver() {
            0
        } else if self.is_full_support() {
            3
        } else {
            1
        }
    }
}

/// Tracks authenticated per-peer `PeerCaps` (`0x15`) state with soft-state expiration.
/// Role sanitization MUST be enforced by the caller before `upsert`:
/// - Only the authenticated Host peer may set `STATE_HOST_STAR_UNICAST`.
/// - Only authenticated viewer peers (or Host-propagated viewer records) may set `STATE_VIEWER_AUDIO_ONLY`.
#[derive(Debug, Clone, Default)]
pub struct PeerCapsRegistry {
    entries: HashMap<String, (u32, u8, u64)>,
}

impl PeerCapsRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn upsert(&mut self, peer_key: &str, cap_bits: u32, state_bits: u8, now_ms: u64) {
        self.upsert_with_active(peer_key, cap_bits, state_bits, now_ms, &[]);
    }

    /// Inserts or updates `peer_key`. When inserting a new key at `MAX_PEER_CAPS_REGISTRY_ENTRIES`,
    /// evicts deterministically by `(timestamp, peer_key)`, preferring inactive peers over any peer
    /// listed in `active_peers`.
    pub fn upsert_with_active(
        &mut self,
        peer_key: &str,
        cap_bits: u32,
        state_bits: u8,
        now_ms: u64,
        active_peers: &[String],
    ) {
        if !self.entries.contains_key(peer_key)
            && self.entries.len() >= MAX_PEER_CAPS_REGISTRY_ENTRIES
        {
            let evict_inactive = self
                .entries
                .iter()
                .filter(|(k, _)| !active_peers.iter().any(|a| a == k.as_str()))
                .min_by(|(k1, &(_, _, t1)), (k2, &(_, _, t2))| t1.cmp(&t2).then_with(|| k1.cmp(k2)))
                .map(|(k, _)| k.clone());
            let victim = evict_inactive.or_else(|| {
                self.entries
                    .iter()
                    .min_by(|(k1, &(_, _, t1)), (k2, &(_, _, t2))| {
                        t1.cmp(&t2).then_with(|| k1.cmp(k2))
                    })
                    .map(|(k, _)| k.clone())
            });
            if let Some(oldest_key) = victim {
                self.entries.remove(&oldest_key);
            }
        }
        self.entries
            .insert(peer_key.to_string(), (cap_bits, state_bits, now_ms));
    }

    pub fn remove(&mut self, peer_key: &str) {
        self.entries.remove(peer_key);
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    pub fn prune_stale(&mut self, now_ms: u64, max_silent_ms: u64) {
        self.entries.retain(|_, &mut (_, _, updated_ms)| {
            now_ms.saturating_sub(updated_ms) <= max_silent_ms
        });
    }

    /// Returns `true` ONLY when a fresh authenticated Host `PeerCaps` actively signals star unicast.
    /// Defaults to `false` when no Host `PeerCaps` has been received (preserves legacy Old Host behavior).
    pub fn host_star_unicast(&self, host_key: &str, now_ms: u64, max_silent_ms: u64) -> bool {
        self.entries.get(host_key).is_some_and(|&(_, st, ts)| {
            now_ms.saturating_sub(ts) <= max_silent_ms && (st & STATE_HOST_STAR_UNICAST) != 0
        })
    }

    /// Returns `true` when a fresh authenticated viewer `PeerCaps` actively signals `AudioOnly`.
    pub fn is_audio_only(&self, peer_key: &str, now_ms: u64, max_silent_ms: u64) -> bool {
        self.entries.get(peer_key).is_some_and(|&(_, st, ts)| {
            now_ms.saturating_sub(ts) <= max_silent_ms && (st & STATE_VIEWER_AUDIO_ONLY) != 0
        })
    }

    /// Returns `Some(cap_bits)` when a fresh entry exists for `peer_key`, or `None` if missing/stale.
    pub fn get_cap_bits(&self, peer_key: &str, now_ms: u64, max_silent_ms: u64) -> Option<u32> {
        self.entries
            .get(peer_key)
            .filter(|&&(_, _, ts)| now_ms.saturating_sub(ts) <= max_silent_ms)
            .map(|&(cap, _, _)| cap)
    }

    /// Returns `true` ONLY when a fresh authenticated viewer `PeerCaps` advertises
    /// `CAP_VIEWER_DYNAMIC_DURATIONS` in `cap_bits`. Missing, stale, or `cap_bits == 0`
    /// entries fail closed as unsupported (`false`).
    pub fn supports_dynamic_durations(
        &self,
        peer_key: &str,
        now_ms: u64,
        max_silent_ms: u64,
    ) -> bool {
        self.entries.get(peer_key).is_some_and(|&(cap, _, ts)| {
            now_ms.saturating_sub(ts) <= max_silent_ms && (cap & CAP_VIEWER_DYNAMIC_DURATIONS) != 0
        })
    }

    /// Returns `true` ONLY when every peer in `peer_keys` (non-empty) has a fresh
    /// `CAP_VIEWER_DYNAMIC_DURATIONS` advertisement. Unknown/stale/empty fails closed.
    pub fn all_support_dynamic_durations(
        &self,
        peer_keys: &[String],
        now_ms: u64,
        max_silent_ms: u64,
    ) -> bool {
        !peer_keys.is_empty()
            && peer_keys
                .iter()
                .all(|k| self.supports_dynamic_durations(k, now_ms, max_silent_ms))
    }

    /// Returns `true` ONLY when a fresh authenticated viewer `PeerCaps` advertises
    /// `CAP_VIEWER_AV1` in `cap_bits`. Missing, stale, or older-client entries fail closed.
    pub fn supports_av1(&self, peer_key: &str, now_ms: u64, max_silent_ms: u64) -> bool {
        self.entries.get(peer_key).is_some_and(|&(cap, _, ts)| {
            now_ms.saturating_sub(ts) <= max_silent_ms && (cap & CAP_VIEWER_AV1) != 0
        })
    }

    /// Returns `true` ONLY when every peer in `peer_keys` (non-empty) has a fresh
    /// `CAP_VIEWER_AV1` advertisement. Unknown/stale/empty fails closed.
    pub fn all_support_av1(&self, peer_keys: &[String], now_ms: u64, max_silent_ms: u64) -> bool {
        !peer_keys.is_empty()
            && peer_keys
                .iter()
                .all(|k| self.supports_av1(k, now_ms, max_silent_ms))
    }
}

/// Returns `true` ONLY when:
/// 1. Authenticated Host `PeerCaps` actively signals `STATE_HOST_STAR_UNICAST`, AND
/// 2. A fresh Host `SwarmAdvert` confirms the Host can directly reach `target_slot`.
///
/// Otherwise returns `false` so proactive forwarding continues for CGNAT / partial-mesh peers.
pub fn should_suppress_proactive_forward_to_target(
    peer_caps: &PeerCapsRegistry,
    sched: &SwarmScheduler,
    host_key: &str,
    host_slot: Option<u8>,
    target_slot: u8,
    now_ms: u64,
    max_silent_ms: u64,
) -> bool {
    if !peer_caps.host_star_unicast(host_key, now_ms, max_silent_ms) {
        return false;
    }
    let Some(hs) = host_slot else {
        return false;
    };
    sched.get_peer(hs).is_some_and(|h| {
        now_ms.saturating_sub(h.last_seen_ms) <= max_silent_ms && h.can_reach(target_slot)
    })
}

/// Tracks a single host-side upload probe with per-sequence cryptographic tokens (`probe_id`),
/// deduplication, sender identity check, and strict sent-byte bounding.
#[derive(Debug)]
pub struct UploadProbeTracker {
    target_peer: String,
    seed: [u8; 32],
    total_pkts: u16,
    sent_by_id: HashMap<u32, (u16, u16)>,
    acked_seqs: HashSet<u16>,
    sent_pkts: u16,
    sent_bytes: u32,
    acked_pkts: u16,
    acked_bytes: u32,
}

impl UploadProbeTracker {
    pub fn new(target_peer: String, seed: [u8; 32], total_pkts: u16) -> Result<Self, &'static str> {
        if target_peer.is_empty() || total_pkts == 0 || total_pkts > MAX_UPLOAD_PROBE_PACKETS {
            return Err("invalid upload probe parameters");
        }
        Ok(Self {
            target_peer,
            seed,
            total_pkts,
            sent_by_id: HashMap::with_capacity(total_pkts as usize),
            acked_seqs: HashSet::with_capacity(total_pkts as usize),
            sent_pkts: 0,
            sent_bytes: 0,
            acked_pkts: 0,
            acked_bytes: 0,
        })
    }

    pub fn register_sent(&mut self, seq: u16, payload_len: u16) -> Result<u32, &'static str> {
        if seq >= self.total_pkts
            || payload_len == 0
            || (payload_len as usize) > STREAM_BLOCK_PAYLOAD_BYTES
        {
            return Err("upload probe packet out of bounds");
        }
        let mut attempt: u8 = 0;
        let probe_id = loop {
            let mut h = Sha256::new();
            h.update(b"epilod-upload-probe-id-v1");
            h.update(self.seed);
            h.update(seq.to_be_bytes());
            h.update([attempt]);
            let d = h.finalize();
            let id = u32::from_be_bytes([d[0], d[1], d[2], d[3]]) | 1;
            if !self.sent_by_id.contains_key(&id) {
                break id;
            }
            attempt = attempt
                .checked_add(1)
                .ok_or("probe id collision exhaustion")?;
        };
        self.sent_by_id.insert(probe_id, (seq, payload_len));
        self.sent_pkts = self.sent_pkts.saturating_add(1);
        self.sent_bytes = self.sent_bytes.saturating_add(payload_len as u32);
        Ok(probe_id)
    }

    /// Validates an incoming `UploadProbeAck` and counts at most 1 packet and `sent_len` bytes
    /// per unique locally-sent `seq`. Never trusts peer-reported `received_pkts > 1`.
    pub fn record_ack(
        &mut self,
        sender_peer: &str,
        probe_id: u32,
        received_pkts: u16,
        received_bytes: u32,
    ) -> bool {
        if sender_peer != self.target_peer || received_pkts == 0 || received_bytes == 0 {
            return false;
        }
        let Some(&(seq, sent_len)) = self.sent_by_id.get(&probe_id) else {
            return false;
        };
        if !self.acked_seqs.insert(seq) {
            return false;
        }
        self.acked_pkts = self.acked_pkts.saturating_add(1);
        let bounded = received_bytes.min(sent_len as u32);
        self.acked_bytes = self
            .acked_bytes
            .saturating_add(bounded)
            .min(self.sent_bytes);
        true
    }

    #[inline]
    pub fn is_complete(&self) -> bool {
        self.sent_pkts > 0 && self.acked_pkts >= self.sent_pkts
    }

    #[inline]
    pub fn sent_pkts(&self) -> u16 {
        self.sent_pkts
    }

    #[inline]
    pub fn sent_bytes(&self) -> u32 {
        self.sent_bytes
    }

    #[inline]
    pub fn acked_pkts(&self) -> u16 {
        self.acked_pkts
    }

    #[inline]
    pub fn acked_bytes(&self) -> u32 {
        self.acked_bytes
    }

    #[inline]
    pub fn effective_elapsed_ms(raw_elapsed_ms: u64, min_duration_ms: u64) -> u32 {
        raw_elapsed_ms.max(min_duration_ms).min(u32::MAX as u64) as u32
    }
}

/// 3-Zone Cooperative Deficit Scheduler with partial-mesh reachability guards,
/// mirror super-seeder hysteresis, Urgent Endgame deduplication, and 1-hop Peer Relay.
#[derive(Debug, Default)]
pub struct SwarmScheduler {
    peers: BTreeMap<u8, SwarmPeerState>,
}

impl SwarmScheduler {
    pub fn new() -> Self {
        Self::default()
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_advert(
        &mut self,
        peer_slot: u8,
        username_lower: &str,
        reachable_peers_mask: u16,
        have_seg_base: u32,
        have_seg_bitmap: u64,
        upload_kbps: u16,
        flags: u8,
        now_ms: u64,
    ) {
        if (peer_slot as usize) >= MAX_SWARM_PEERS {
            return;
        }
        let entry = self
            .peers
            .entry(peer_slot)
            .or_insert_with(|| SwarmPeerState::new(peer_slot, username_lower.to_string(), now_ms));
        entry.username_lower = username_lower.to_string();
        entry.reachable_peers_mask = reachable_peers_mask;
        entry.have_seg_base = have_seg_base;
        entry.have_seg_bitmap = have_seg_bitmap;
        entry.upload_kbps = upload_kbps;
        entry.flags = flags;
        entry.last_seen_ms = now_ms;
    }

    pub fn update_peer_metrics(&mut self, peer_slot: u8, rtt_ms: f64, loss_pct: f32, now_ms: u64) {
        if let Some(p) = self.peers.get_mut(&peer_slot) {
            if rtt_ms.is_finite() && rtt_ms >= 0.0 {
                p.rtt_ms = rtt_ms;
            }
            if loss_pct.is_finite() && loss_pct >= 0.0 {
                p.loss_pct = loss_pct;
            }
            p.last_seen_ms = now_ms;
        }
    }

    pub fn remove_peer(&mut self, peer_slot: u8) {
        self.peers.remove(&peer_slot);
    }

    /// Clears cached `reachable_peers_mask` on every peer entry after canonical slot renumbering
    /// so stale reachability bits can never be interpreted under the new slot mapping.
    pub fn clear_all_reachability_masks(&mut self) {
        for p in self.peers.values_mut() {
            p.reachable_peers_mask = 0;
        }
    }

    /// Drops peers silent for longer than `max_silent_ms` so churned mirrors stop occupying
    /// `relay_routes` or mesh coverage checks.
    pub fn prune_stale_peers(&mut self, now_ms: u64, max_silent_ms: u64) {
        self.peers
            .retain(|_, p| now_ms.saturating_sub(p.last_seen_ms) <= max_silent_ms);
    }

    pub fn peer_count(&self) -> usize {
        self.peers.len()
    }

    pub fn get_peer(&self, peer_slot: u8) -> Option<&SwarmPeerState> {
        self.peers.get(&peer_slot)
    }

    pub fn all_peers(&self) -> impl Iterator<Item = &SwarmPeerState> {
        self.peers.values()
    }

    /// Returns `true` when 1 or fewer viewers are present (Direct 1-to-1 fast path).
    #[inline]
    pub fn is_direct_fast_mode(&self) -> bool {
        self.peers.len() <= 1
    }

    /// Returns `true` ONLY when >= 2 directly-reachable peers exist AND at least one
    /// healthy seeder (`upload >= 400 kbps`, `loss <= 4%`, not battery/DataSaver, fresh)
    /// can directly reach another direct peer. Prevents premature striping on CGNAT or
    /// weak-link rooms where viewers cannot reliably forward blocks to each other.
    pub fn has_healthy_mesh(&self, host_reachable_mask: u16, now_ms: u64) -> bool {
        let direct_peers: Vec<&SwarmPeerState> = self
            .peers
            .values()
            .filter(|p| (host_reachable_mask & (1u16 << p.peer_slot)) != 0)
            .collect();
        if direct_peers.len() < 2 {
            return false;
        }
        direct_peers.iter().any(|seeder| {
            seeder.is_healthy_seeder(now_ms)
                && direct_peers.iter().any(|other| {
                    other.peer_slot != seeder.peer_slot && seeder.can_reach(other.peer_slot)
                })
        })
    }

    /// Updates Mirror Super-Seeder promotion/demotion using asymmetric hysteresis:
    /// 10s sustained eligibility to promote, 5s grace to demote, 2.5s on disconnect.
    pub fn update_mirrors(&mut self, now_ms: u64) {
        self.update_mirrors_for_host_upload(now_ms, 0);
    }

    /// Host-upload-aware mirror promotion: drops promotion delay to 3s when the host's
    /// upload is weak (`< 900 kbps`) so strong friends offload fan-out almost immediately.
    pub fn update_mirrors_for_host_upload(&mut self, now_ms: u64, host_upload_kbps: u16) {
        let promote_ms = if host_upload_kbps > 0 && host_upload_kbps < 900 {
            MIRROR_PROMOTE_FAST_MS
        } else {
            MIRROR_PROMOTE_STABLE_MS
        };
        for p in self.peers.values_mut() {
            let silent_ms = now_ms.saturating_sub(p.last_seen_ms);
            if silent_ms >= MIRROR_DISCONNECT_DEMOTE_MS || p.is_on_battery() || p.is_data_saver() {
                p.eligible_since_ms = None;
                p.degraded_since_ms = None;
                p.is_mirror = false;
                continue;
            }
            if p.is_mirror_eligible(now_ms) {
                p.degraded_since_ms = None;
                let since = *p.eligible_since_ms.get_or_insert(now_ms);
                if !p.is_mirror && now_ms.saturating_sub(since) >= promote_ms {
                    p.is_mirror = true;
                }
            } else {
                p.eligible_since_ms = None;
                if p.is_mirror {
                    let deg = *p.degraded_since_ms.get_or_insert(now_ms);
                    if now_ms.saturating_sub(deg) >= MIRROR_DEMOTE_GRACE_MS {
                        p.is_mirror = false;
                        p.degraded_since_ms = None;
                    }
                }
            }
        }
    }

    /// Recommends a peer who already holds the local file and has at least 2x the host's
    /// upload (>= 1200 kbps), excluding peers on battery or Data Saver.
    pub fn recommend_better_host(
        &self,
        local_upload_kbps: u16,
        now_ms: u64,
    ) -> Option<(String, u16)> {
        if local_upload_kbps == 0 {
            return None;
        }
        let min_req = local_upload_kbps.saturating_mul(2).max(1_200);
        self.peers
            .values()
            .filter(|p| {
                now_ms.saturating_sub(p.last_seen_ms) < MIRROR_DISCONNECT_DEMOTE_MS
                    && !p.is_on_battery()
                    && !p.is_data_saver()
                    && p.has_local_file()
                    && p.upload_kbps >= min_req
            })
            .max_by_key(|p| p.upload_kbps)
            .map(|p| (p.username_lower.clone(), p.upload_kbps))
    }

    pub fn active_mirror_count(&self) -> usize {
        self.peers.values().filter(|p| p.is_mirror).count()
    }

    pub fn can_mirror_serve(&self, mirror_slot: u8, viewer_slot: u8) -> bool {
        self.peers
            .get(&mirror_slot)
            .is_some_and(|m| m.is_mirror && m.can_reach(viewer_slot))
    }

    /// Selects a 1-hop Peer Relay helper for `target_slot` when unreachable directly by host.
    pub fn plan_relay_helper(
        &self,
        target_slot: u8,
        host_reachable_mask: u16,
        assigned_relays: &HashMap<u8, usize>,
    ) -> Option<u8> {
        if (target_slot as usize) >= MAX_SWARM_PEERS {
            return None;
        }
        if (host_reachable_mask & (1u16 << target_slot)) != 0 {
            return None;
        }
        self.peers
            .values()
            .filter(|h| {
                h.peer_slot != target_slot
                    && (host_reachable_mask & (1u16 << h.peer_slot)) != 0
                    && h.can_reach(target_slot)
                    && !h.is_on_battery()
                    && !h.is_data_saver()
                    && assigned_relays.get(&h.peer_slot).copied().unwrap_or(0)
                        < MAX_RELAYED_VIEWERS_PER_HELPER
            })
            .max_by(|a, b| {
                a.is_mirror
                    .cmp(&b.is_mirror)
                    .then_with(|| a.upload_kbps.cmp(&b.upload_kbps))
                    .then_with(|| b.rtt_ms.total_cmp(&a.rtt_ms))
            })
            .map(|h| h.peer_slot)
    }

    /// Assigns each block `0..total_blocks` to its primary direct seed recipient(s) from the Host.
    /// In Direct fast mode, sends every block to the single viewer.
    /// In 3+ peer Swarm, sends each block ONCE to a weighted primary seeder (keeping host upload
    /// near `~1.0–1.2x`), while adding extra direct targets only when a viewer would otherwise be
    /// unreachable by every peer holding that block (partial-mesh safety).
    pub fn assign_host_stripe_targets(
        &self,
        seg_idx: u32,
        total_blocks: u16,
        host_reachable_mask: u16,
    ) -> Vec<Vec<u8>> {
        let mut out = vec![Vec::new(); total_blocks as usize];
        if total_blocks == 0 || self.peers.is_empty() {
            return out;
        }
        let direct_peers: Vec<&SwarmPeerState> = self
            .peers
            .values()
            .filter(|p| (host_reachable_mask & (1u16 << p.peer_slot)) != 0)
            .collect();
        if direct_peers.is_empty() {
            return out;
        }
        if self.peers.len() == 1 {
            let slot = direct_peers[0].peer_slot;
            for targets in &mut out {
                targets.push(slot);
            }
            return out;
        }

        // Build weighted ring favoring full-coverage healthy seeders (can reach every other
        // direct peer) so partially-connected peers never trigger extra Host copies; fall back
        // to all healthy direct peers if no single peer has full coverage.
        let full_coverage_seeders: Vec<&SwarmPeerState> = direct_peers
            .iter()
            .copied()
            .filter(|p| {
                p.upload_kbps >= 400
                    && p.loss_pct <= 4.0
                    && !p.is_data_saver()
                    && !p.is_on_battery()
                    && direct_peers
                        .iter()
                        .all(|o| o.peer_slot == p.peer_slot || p.can_reach(o.peer_slot))
            })
            .collect();
        let ring_candidates: &[&SwarmPeerState] = if !full_coverage_seeders.is_empty() {
            &full_coverage_seeders
        } else {
            &direct_peers
        };
        let mut ring: Vec<u8> = Vec::new();
        for p in ring_candidates {
            if p.upload_kbps < 400 || p.loss_pct > 4.0 {
                continue;
            }
            let mut w = p.seed_weight();
            if p.is_mirror {
                w = w.saturating_add(if p.upload_kbps >= 1_200 { 3 } else { 2 });
            }
            for _ in 0..w {
                ring.push(p.peer_slot);
            }
        }
        if ring.is_empty() {
            for p in &direct_peers {
                ring.push(p.peer_slot);
            }
        }

        let offset = (seg_idx as usize).wrapping_mul(7);
        for (b, targets) in out.iter_mut().enumerate() {
            let primary = ring[(b + offset) % ring.len()];
            targets.push(primary);

            // Partial-mesh safety: guarantee every directly-reachable viewer has at least one
            // healthy peer holding this block that can reach it directly.
            for viewer in &direct_peers {
                let vslot = viewer.peer_slot;
                if targets.contains(&vslot) {
                    continue;
                }
                let covered = targets.iter().any(|&holder| {
                    self.peers.get(&holder).is_some_and(|h| {
                        h.can_reach(vslot)
                            && !h.is_data_saver()
                            && !h.is_on_battery()
                            && h.upload_kbps >= 400
                            && h.loss_pct <= 4.0
                    })
                });
                if !covered {
                    targets.push(vslot);
                }
            }
        }
        out
    }

    /// Plans viewer pull requests for missing blocks of `seg_idx`, applying Urgent Endgame
    /// duplication when `<= 6` blocks remain in the Urgent zone past `1.5*RTT + 60ms`.
    #[allow(clippy::too_many_arguments)]
    pub fn plan_viewer_pulls(
        &self,
        seg_idx: u32,
        missing_blocks: &[u16],
        ahead_secs: f64,
        first_missing_ms: u64,
        now_ms: u64,
        local_reachable_mask: u16,
        host_slot: Option<u8>,
    ) -> Vec<(u8, Vec<u16>)> {
        if missing_blocks.is_empty() {
            return Vec::new();
        }
        let zone = SwarmZone::classify(ahead_secs);
        let mut candidates: Vec<&SwarmPeerState> = self
            .peers
            .values()
            .filter(|p| {
                (local_reachable_mask & (1u16 << p.peer_slot)) != 0
                    && p.has_segment(seg_idx)
                    && !p.is_data_saver()
                    && !p.is_on_battery()
            })
            .collect();

        match zone {
            SwarmZone::Urgent => {
                candidates.sort_by(|a, b| a.rtt_ms.total_cmp(&b.rtt_ms));
            }
            SwarmZone::Swarm | SwarmZone::Opportunistic => {
                // Prefer mirrors / FullSupport peers over the Host so Host upload stays ~1.1x.
                candidates.sort_by(|a, b| {
                    let a_host = Some(a.peer_slot) == host_slot;
                    let b_host = Some(b.peer_slot) == host_slot;
                    a_host
                        .cmp(&b_host)
                        .then_with(|| b.is_mirror.cmp(&a.is_mirror))
                        .then_with(|| b.is_full_support().cmp(&a.is_full_support()))
                        .then_with(|| a.rtt_ms.total_cmp(&b.rtt_ms))
                });
            }
        }

        let cap_blocks = missing_blocks.len().min(MAX_PULL_BLOCKS_PER_REQ);
        let slice = &missing_blocks[..cap_blocks];
        let Some(best) = candidates.first() else {
            return host_slot
                .map(|hs| vec![(hs, slice.to_vec())])
                .unwrap_or_default();
        };

        let mut plan = Vec::new();
        let endgame_wait = (1.5 * best.rtt_ms + 60.0) as u64;
        if zone == SwarmZone::Urgent
            && slice.len() <= URGENT_ENDGAME_MAX_MISSING
            && now_ms.saturating_sub(first_missing_ms) >= endgame_wait
        {
            // Urgent Endgame: duplicate remaining <= 6 blocks to up to 2 distinct peers.
            plan.push((best.peer_slot, slice.to_vec()));
            if let Some(second) = candidates.get(1) {
                plan.push((second.peer_slot, slice.to_vec()));
            } else if let Some(hs) = host_slot {
                if hs != best.peer_slot {
                    plan.push((hs, slice.to_vec()));
                }
            }
            return plan;
        }

        // Stripe requests across top reachable candidates.
        let spread = candidates.len().min(3);
        let mut buckets: Vec<Vec<u16>> = vec![Vec::new(); spread];
        for (i, &b) in slice.iter().enumerate() {
            buckets[i % spread].push(b);
        }
        for (i, blocks) in buckets.into_iter().enumerate() {
            if !blocks.is_empty() {
                plan.push((candidates[i].peer_slot, blocks));
            }
        }
        plan
    }
}

/// Detects the unsolvable 2-peer double-symmetric-CGNAT dead-end (no relay peer exists).
#[inline]
pub fn check_nat_dead_end(
    room_other_peers: usize,
    direct_peer_count: usize,
    elapsed_ms: u64,
) -> bool {
    room_other_peers == 1 && direct_peer_count == 0 && elapsed_ms >= NAT_DEAD_END_TIMEOUT_MS
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailoverCandidate {
    pub username_lower: String,
    pub on_battery: bool,
    pub data_saver: bool,
    pub upload_kbps: u16,
}

/// Deterministic Hot-Standby Failover coordinator when the host goes silent > 15s.
#[derive(Debug, Default)]
pub struct FailoverCoordinator {
    last_host_activity_ms: u64,
    standbys: HashMap<String, FailoverCandidate>,
}

impl FailoverCoordinator {
    pub fn new(now_ms: u64) -> Self {
        Self {
            last_host_activity_ms: now_ms,
            standbys: HashMap::new(),
        }
    }

    pub fn note_host_activity(&mut self, now_ms: u64) {
        self.last_host_activity_ms = now_ms;
    }

    pub fn upsert_standby(&mut self, candidate: FailoverCandidate) {
        self.standbys
            .insert(candidate.username_lower.clone(), candidate);
    }

    pub fn remove_standby(&mut self, username_lower: &str) {
        self.standbys.remove(username_lower);
    }

    pub fn evaluate_failover(&self, now_ms: u64) -> Option<String> {
        if now_ms.saturating_sub(self.last_host_activity_ms) <= FAILOVER_HOST_SILENCE_MS {
            return None;
        }
        let mut list: Vec<&FailoverCandidate> = self.standbys.values().collect();
        list.sort_by(|a, b| {
            a.on_battery
                .cmp(&b.on_battery)
                .then_with(|| a.data_saver.cmp(&b.data_saver))
                .then_with(|| b.upload_kbps.cmp(&a.upload_kbps))
                .then_with(|| a.username_lower.cmp(&b.username_lower))
        });
        list.first().map(|c| c.username_lower.clone())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UploadProbeRecommendation {
    pub measured_kbps: u32,
    pub target_kbps: u32,
    pub max_height: u32,
}

/// Computes safe bitrate and resolution from a 1.5s pre-flight upload probe ack.
pub fn recommend_profile_from_probe(
    received_bytes: u32,
    elapsed_ms: u32,
    data_saver: bool,
) -> UploadProbeRecommendation {
    let safe_elapsed = elapsed_ms.max(1) as u64;
    let measured_kbps = ((received_bytes as u64).saturating_mul(8) / safe_elapsed) as u32;
    let headroom = ((measured_kbps as f64) * 0.70).round() as u32;
    let cap = if data_saver { 420 } else { 3_800 };
    let target_kbps = headroom.clamp(80, cap);
    let max_height = if target_kbps < 150 {
        240
    } else if target_kbps < 260 {
        360
    } else if target_kbps < 550 {
        480
    } else if target_kbps < 1_050 {
        720
    } else {
        1_080
    };
    UploadProbeRecommendation {
        measured_kbps,
        target_kbps,
        max_height,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AbrRung {
    pub target_kbps: u32,
    pub max_height: u32,
}

pub const STREAM_ABR_LADDER: &[AbrRung] = &[
    AbrRung {
        target_kbps: 80,
        max_height: 240,
    },
    AbrRung {
        target_kbps: 110,
        max_height: 240,
    },
    AbrRung {
        target_kbps: 180,
        max_height: 360,
    },
    AbrRung {
        target_kbps: 280,
        max_height: 360,
    },
    AbrRung {
        target_kbps: 420,
        max_height: 480,
    },
    AbrRung {
        target_kbps: 650,
        max_height: 720,
    },
    AbrRung {
        target_kbps: 950,
        max_height: 720,
    },
    AbrRung {
        target_kbps: 1_450,
        max_height: 1_080,
    },
    AbrRung {
        target_kbps: 2_400,
        max_height: 1_080,
    },
    AbrRung {
        target_kbps: 3_800,
        max_height: 1_080,
    },
];

pub const DATA_SAVER_TARGET_RUNG: AbrRung = AbrRung {
    target_kbps: 280,
    max_height: 360,
};

pub const AUTO_CONSERVATIVE_START_RUNG: AbrRung = AbrRung {
    target_kbps: 420,
    max_height: 480,
};

pub const DATA_SAVER_MAX_KBPS: u32 = 420;

/// Returns the next lower ABR rung strictly below `current_kbps`.
/// When `data_saver` is enabled and `current_kbps` is above `DATA_SAVER_TARGET_RUNG`,
/// jumps straight down to `260 kbps @ 360p` so Saver mode immediately cuts bandwidth.
pub fn abr_step_down(current_kbps: u32, data_saver: bool) -> Option<AbrRung> {
    if data_saver && current_kbps > DATA_SAVER_TARGET_RUNG.target_kbps {
        return Some(DATA_SAVER_TARGET_RUNG);
    }
    STREAM_ABR_LADDER
        .iter()
        .copied()
        .rev()
        .find(|rung| rung.target_kbps < current_kbps)
}

/// One-shot jump-to-bandwidth ABR target strictly below `current_kbps`.
/// Lands directly on the highest safe rung fitting within `78%` of `measured_kbps`
/// minus audio overhead, avoiding multi-step reload cascades on weak connections.
pub fn abr_target_for_throughput(
    current_kbps: u32,
    measured_kbps: f64,
    audio_kbps: f64,
    data_saver: bool,
) -> Option<AbrRung> {
    let budget = if measured_kbps.is_finite() && measured_kbps > 0.0 {
        ((measured_kbps * 0.78) - audio_kbps).max(80.0)
    } else {
        (current_kbps as f64) * 0.65
    };
    let saver_cap = if data_saver {
        DATA_SAVER_TARGET_RUNG.target_kbps
    } else {
        u32::MAX
    };
    if let Some(rung) = STREAM_ABR_LADDER.iter().copied().rev().find(|rung| {
        rung.target_kbps < current_kbps
            && rung.target_kbps <= saver_cap
            && (rung.target_kbps as f64) <= budget
    }) {
        return Some(rung);
    }
    STREAM_ABR_LADDER
        .iter()
        .copied()
        .find(|rung| rung.target_kbps < current_kbps && rung.target_kbps <= saver_cap)
}

pub const ABR_NORMAL_HEADROOM_MULT: f64 = 0.78;
pub const ABR_STARVING_HEADROOM_MULT: f64 = 0.62;
pub const ABR_LOSS_ADJUST_MAX_RATIO: f64 = 0.40;

/// Loss- and starvation-aware variant of `abr_target_for_throughput`.
///
/// - `nack_ratio` is the host's `recovery_sent / (blocks_sent + 1)` share over the current
///   500ms ABR window (the fraction of LEDBAT's gross wire pacing rate spent on retransmissions,
///   excluding losses already hidden by XOR FEC). Invalid/negative values clamp to `0.0`, and
///   excessive values clamp to `ABR_LOSS_ADJUST_MAX_RATIO` (`0.40`).
/// - `starving` must be `true` ONLY when a viewer is actively starving (`min_buf_ms == 0` and
///   `abr_any_starving == true`), NOT merely on a transient low-buffer dip.
/// - Clean, non-starving links (`safe_nack == 0.0 && !starving`) delegate directly to
///   `abr_target_for_throughput` with zero behavior change.
///
/// Sanitizes `nack_ratio` (`NaN`/negative/non-finite -> `0.0`, capped at `ABR_LOSS_ADJUST_MAX_RATIO`)
/// and returns `(safe_nack_ratio, effective_kbps)` for ABR throughput budgeting.
#[inline]
pub fn abr_effective_throughput_kbps(measured_kbps: f64, nack_ratio: f64) -> (f64, f64) {
    let safe_nack = if nack_ratio.is_finite() {
        nack_ratio.clamp(0.0, ABR_LOSS_ADJUST_MAX_RATIO)
    } else {
        0.0
    };
    let effective_kbps = if measured_kbps.is_finite() && measured_kbps > 0.0 {
        measured_kbps * (1.0 - safe_nack)
    } else {
        measured_kbps
    };
    (safe_nack, effective_kbps)
}

pub fn abr_target_for_throughput_aware(
    current_kbps: u32,
    measured_kbps: f64,
    audio_kbps: f64,
    data_saver: bool,
    nack_ratio: f64,
    starving: bool,
) -> Option<AbrRung> {
    let (safe_nack, effective_kbps) = abr_effective_throughput_kbps(measured_kbps, nack_ratio);
    if safe_nack == 0.0 && !starving {
        return abr_target_for_throughput(current_kbps, measured_kbps, audio_kbps, data_saver);
    }
    let mult = if starving {
        ABR_STARVING_HEADROOM_MULT
    } else {
        ABR_NORMAL_HEADROOM_MULT
    };
    let budget = if effective_kbps.is_finite() && effective_kbps > 0.0 {
        let safe_audio = if audio_kbps.is_finite() && audio_kbps >= 0.0 {
            audio_kbps
        } else {
            0.0
        };
        ((effective_kbps * mult) - safe_audio).max(80.0)
    } else {
        (current_kbps as f64) * 0.65
    };
    let saver_cap = if data_saver {
        DATA_SAVER_TARGET_RUNG.target_kbps
    } else {
        u32::MAX
    };
    if let Some(rung) = STREAM_ABR_LADDER.iter().copied().rev().find(|rung| {
        rung.target_kbps < current_kbps
            && rung.target_kbps <= saver_cap
            && (rung.target_kbps as f64) <= budget
    }) {
        return Some(rung);
    }
    STREAM_ABR_LADDER
        .iter()
        .copied()
        .find(|rung| rung.target_kbps < current_kbps && rung.target_kbps <= saver_cap)
}

/// Returns the next higher ABR rung strictly above `current_kbps`, respecting the
/// `DATA_SAVER_MAX_KBPS` ceiling when `data_saver` is enabled.
pub fn abr_step_up(current_kbps: u32, data_saver: bool) -> Option<AbrRung> {
    let max_kbps = if data_saver {
        DATA_SAVER_MAX_KBPS
    } else {
        3_800
    };
    STREAM_ABR_LADDER
        .iter()
        .copied()
        .find(|rung| rung.target_kbps > current_kbps && rung.target_kbps <= max_kbps)
}

/// One-shot jump-up ABR target strictly above `current_kbps` when bandwidth recovers.
/// Respects `headroom_mult`, `overhead_kbps`, `data_saver`, and `max_ceiling_kbps`
/// (e.g. source media bitrate) so high-speed links jump straight back to HD without
/// overshooting source quality or ping-ponging.
pub fn abr_target_up_for_throughput(
    current_kbps: u32,
    measured_kbps: f64,
    overhead_kbps: f64,
    headroom_mult: f64,
    data_saver: bool,
    max_ceiling_kbps: u32,
) -> Option<AbrRung> {
    if !measured_kbps.is_finite() || measured_kbps <= 0.0 || !headroom_mult.is_finite() {
        return None;
    }
    let cap = if data_saver {
        DATA_SAVER_MAX_KBPS.min(max_ceiling_kbps)
    } else {
        max_ceiling_kbps.min(3_800)
    };
    STREAM_ABR_LADDER.iter().copied().rev().find(|rung| {
        rung.target_kbps > current_kbps
            && rung.target_kbps <= cap
            && ((rung.target_kbps as f64) + overhead_kbps) * headroom_mult <= measured_kbps
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ed25519::ed25519_public_key_from_seed;

    #[test]
    fn stream_crypto_roundtrip_tag_prefix_aad_and_replay_1024() {
        let shared = [0x42u8; 32];
        let pub_a = [0x11u8; 32];
        let pub_b = [0x22u8; 32];
        let mut a = StreamCrypto::derive(&shared, &pub_a, &pub_b, "sid-a", "sid-b");
        let mut b = StreamCrypto::derive(&shared, &pub_b, &pub_a, "sid-b", "sid-a");

        assert_eq!(a.tx_tag()[0] & 0xC0, 0x80);
        assert_eq!(a.tx_tag(), b.rx_tag());
        assert_eq!(b.tx_tag(), a.rx_tag());
        assert_ne!(a.tx_tag(), b.tx_tag());

        let mut packets = Vec::new();
        for i in 0..1030u32 {
            let p = a.seal(&i.to_be_bytes()).unwrap();
            assert!(is_stream_datagram(&p));
            assert!((0x80..=0xBF).contains(&p[0]));
            packets.push(p);
        }

        // Tampered header AAD must fail and must NOT poison replay window.
        let mut tampered = packets[0].clone();
        tampered[11] ^= 0x01;
        assert!(b.open(&tampered).is_err());

        // Receive highest packet first (seq = 1030), then valid in-window out-of-order (seq = 7),
        // then reject too-old (seq = 6, delta = 1024).
        assert_eq!(b.open(&packets[1029]).unwrap(), 1029u32.to_be_bytes());
        assert_eq!(b.open(&packets[6]).unwrap(), 6u32.to_be_bytes());
        assert!(b.open(&packets[6]).is_err()); // duplicate
        assert!(b.open(&packets[5]).is_err()); // outside 1024-pkt window
    }

    #[test]
    fn ed25519_auth_rejects_cross_room_forged_and_oversized() {
        let seed = [0x77u8; 32];
        let pk = ed25519_public_key_from_seed(&seed);
        let sid = [0xAAu8; 16];
        let init = b"ftypisom-mock-init";
        let sig = sign_init_segment(&seed, "room-alpha", &sid, init).unwrap();
        assert!(verify_init_segment(&pk, "room-alpha", &sid, init, &sig).is_ok());
        assert!(verify_init_segment(&pk, "room-beta", &sid, init, &sig).is_err());

        let hdr = StreamSegmentHeader {
            wire_room: "room-alpha".into(),
            session_id: sid,
            epoch: 2,
            seg_idx: 5,
            byte_len: 1024,
            duration_ms: 3003,
            sha256: sha256_bytes(b"payload"),
        };
        let seg_sig = sign_segment_header(&seed, &hdr).unwrap();
        assert!(verify_segment_header(&pk, &hdr, &seg_sig).is_ok());

        let mut wrong_sid = hdr.clone();
        wrong_sid.session_id = [0xBBu8; 16];
        assert!(verify_segment_header(&pk, &wrong_sid, &seg_sig).is_err());

        let mut zero_len = hdr.clone();
        zero_len.byte_len = 0;
        assert!(verify_segment_header(&pk, &zero_len, &seg_sig).is_err());

        let mut too_big = hdr;
        too_big.byte_len = (MAX_STREAM_SEGMENT_BYTES as u32) + 1;
        assert!(verify_segment_header(&pk, &too_big, &seg_sig).is_err());
    }

    #[test]
    fn stream_packet_codec_roundtrip_and_limits() {
        let sid = [0x12u8; 16];
        let pkts = vec![
            StreamPacket::InitChunk {
                session_id: sid,
                total_len: 2048,
                chunk_idx: 0,
                total_chunks: 2,
                sig: [0x33u8; 64],
                data: vec![7u8; 1100],
            },
            StreamPacket::SegmentMeta {
                session_id: sid,
                epoch: 1,
                seg_idx: 3,
                total_len: 2201,
                duration_ms: 3003,
                total_blocks: 3,
                sha256: [0x44u8; 32],
                sig: [0x55u8; 64],
            },
            StreamPacket::Block {
                session_id: sid,
                epoch: 1,
                seg_idx: 3,
                block_idx: 2,
                total_blocks: 3,
                data: vec![9u8; 1],
            },
            StreamPacket::PullRequest {
                session_id: sid,
                epoch: 1,
                seg_idx: 3,
                blocks: vec![0, 1, 2],
            },
            StreamPacket::NackBitmap {
                session_id: sid,
                epoch: 1,
                seg_idx: 3,
                start_block: 0,
                bitmap: 0b1011,
            },
            StreamPacket::DelayPing {
                nonce: 99,
                sender_tx_ms: 1234,
            },
            StreamPacket::DelayPong {
                nonce: 99,
                sender_tx_ms: 1234,
                receiver_rx_ms: 1260,
            },
            StreamPacket::StreamEof {
                session_id: sid,
                epoch: 1,
                final_seg_idx: 42,
            },
            StreamPacket::SwarmStatus {
                session_id: sid,
                epoch: 1,
                buffered_ahead_ms: 18_500,
                playhead_seg: 5,
                flags: 0b01,
            },
        ];
        for p in pkts {
            let enc = p.encode().unwrap();
            let dec = StreamPacket::decode(&enc).unwrap();
            assert_eq!(dec, p);
        }

        let too_many_pulls = StreamPacket::PullRequest {
            session_id: sid,
            epoch: 1,
            seg_idx: 0,
            blocks: (0..65u16).collect(),
        };
        assert!(too_many_pulls.encode().is_err());
    }

    #[test]
    fn segment_assembler_validates_bounds_sha256_and_cap() {
        let seed = [0x99u8; 32];
        let pk = ed25519_public_key_from_seed(&seed);
        let sid = [0x55u8; 16];
        let payload = vec![0xABu8; STREAM_BLOCK_PAYLOAD_BYTES * 2 + 17];
        let sha = sha256_bytes(&payload);
        let hdr = StreamSegmentHeader {
            wire_room: "room-z".into(),
            session_id: sid,
            epoch: 1,
            seg_idx: 0,
            byte_len: payload.len() as u32,
            duration_ms: 3003,
            sha256: sha,
        };
        let sig = sign_segment_header(&seed, &hdr).unwrap();

        let mut asm = StreamSegmentAssembler::new("room-z".into(), sid, 1, Some(pk));
        assert!(asm
            .accept_meta(&sid, 1, 0, payload.len() as u32, 3003, 3, sha, &sig)
            .unwrap());

        // Stale epoch ignored.
        assert_eq!(
            asm.insert_block(&sid, 0, 0, 0, 3, &payload[..1100])
                .unwrap(),
            AssembleResult::Ignored
        );
        // Out-of-bounds block rejected.
        assert!(asm.insert_block(&sid, 1, 0, 3, 3, &[0u8; 1]).is_err());

        // Insert block 2 and 0 out of order, verify missing bitmap reports block 1.
        assert_eq!(
            asm.insert_block(&sid, 1, 0, 2, 3, &payload[2200..])
                .unwrap(),
            AssembleResult::Pending
        );
        assert_eq!(
            asm.insert_block(&sid, 1, 0, 0, 3, &payload[..1100])
                .unwrap(),
            AssembleResult::Pending
        );
        assert_eq!(asm.missing_blocks(0, 10), vec![1]);
        assert_eq!(asm.missing_nack_bitmap(0), Some((1, 1)));

        // Final block completes and matches payload.
        assert_eq!(
            asm.insert_block(&sid, 1, 0, 1, 3, &payload[1100..2200])
                .unwrap(),
            AssembleResult::Complete {
                seg_idx: 0,
                epoch: 1,
                duration_ms: 3003,
                bytes: payload,
            }
        );

        // Enforce max 8 in-flight segments.
        for i in 1..=8u32 {
            let h = StreamSegmentHeader {
                wire_room: "room-z".into(),
                session_id: sid,
                epoch: 1,
                seg_idx: i,
                byte_len: 100,
                duration_ms: 3003,
                sha256: sha256_bytes(&[i as u8; 100]),
            };
            let s = sign_segment_header(&seed, &h).unwrap();
            assert!(asm
                .accept_meta(&sid, 1, i, 100, 3003, 1, h.sha256, &s)
                .unwrap());
        }
        let h9 = StreamSegmentHeader {
            wire_room: "room-z".into(),
            session_id: sid,
            epoch: 1,
            seg_idx: 9,
            byte_len: 100,
            duration_ms: 3003,
            sha256: sha256_bytes(&[9u8; 100]),
        };
        let s9 = sign_segment_header(&seed, &h9).unwrap();
        assert!(asm
            .accept_meta(&sid, 1, 9, 100, 3003, 1, h9.sha256, &s9)
            .is_err());
    }

    #[test]
    fn ledbat_isolates_single_bad_peer_and_triggers_correlated_global_backoff() {
        let mut coord = HostUplinkCoordinator::new(800.0);
        // Baseline RTTs.
        coord.on_peer_rtt("p1", 0, 40.0);
        coord.on_peer_rtt("p2", 0, 40.0);
        coord.on_peer_rtt("p3", 0, 40.0);

        let p2_before = coord.peer_rate_kbps("p2").unwrap();
        // Only p1 spikes + 5% loss: global cap must NOT drop.
        assert!(!coord.on_peer_rtt("p1", 100, 140.0));
        coord.on_peer_loss("p1", 120);
        assert_eq!(coord.global_cap_kbps(), 800.0);
        assert!(coord.peer_rate_kbps("p1").unwrap() < p2_before);
        assert_eq!(coord.peer_rate_kbps("p2").unwrap(), p2_before);

        // Now p2 also jumps within 500ms -> 2/3 (>= 50% and >= 2) triggers global backoff!
        assert!(coord.on_peer_rtt("p2", 250, 130.0));
        assert!((coord.global_cap_kbps() - 680.0).abs() < 0.01);

        // Repeated congestion never drops below 120 kbps floor.
        for i in 0..40u64 {
            let t = 1_000 + i * 600;
            coord.on_peer_rtt("p1", t, 300.0);
            coord.on_peer_rtt("p2", t + 50, 300.0);
        }
        assert_eq!(coord.global_cap_kbps(), STREAM_MIN_BITRATE_KBPS);
        assert_eq!(coord.peer_rate_kbps("p1").unwrap(), STREAM_MIN_BITRATE_KBPS);
    }

    #[test]
    fn slow_peer_loss_never_ratchets_global_cap_or_blocks_recovery() {
        let mut coord = HostUplinkCoordinator::new(2_500.0);
        // Baseline RTTs for fast viewer A and slow/lossy viewer B.
        coord.on_peer_rtt("viewer_a", 0, 80.0);
        coord.on_peer_rtt("viewer_b", 0, 180.0);

        // Viewer B suffers continuous downlink packet loss & ping timeouts.
        coord.on_peer_loss("viewer_b", 1_000);
        coord.on_peer_ping_timeout("viewer_b", 1_100);
        // Viewer A gets a single transient RTT spike within 500ms:
        // must NOT collide with Viewer B's isolated downlink loss to slash global_cap_kbps.
        assert!(!coord.on_peer_rtt("viewer_a", 1_200, 200.0));
        assert!((coord.global_cap_kbps() - 2_500.0).abs() < 0.01);

        // Now trigger a genuine correlated RTT congestion event on BOTH peers within 500ms.
        assert!(!coord.on_peer_rtt("viewer_a", 2_000, 220.0));
        assert!(coord.on_peer_rtt("viewer_b", 2_100, 350.0));
        let slashed = coord.global_cap_kbps();
        assert!(slashed < 2_500.0);

        // Even while Viewer B keeps suffering isolated downlink loss, healthy RTT samples
        // from Viewer A after the 2s cooldown must recover global_cap_kbps cleanly.
        coord.on_peer_loss("viewer_b", 3_500);
        coord.on_peer_loss("viewer_b", 4_200);
        coord.on_peer_rtt("viewer_a", 4_300, 80.0);
        assert!(
            coord.global_cap_kbps() > slashed,
            "global_cap_kbps must recover past {slashed} despite isolated slow-peer loss (got {})",
            coord.global_cap_kbps()
        );
    }

    #[test]
    fn phase3_packet_codec_and_nested_relay_rejection() {
        let sid = [0x21u8; 16];
        let packets = vec![
            StreamPacket::SwarmAdvert {
                session_id: sid,
                epoch: 2,
                peer_slot: 3,
                reachable_peers_mask: 0b0011_0101,
                have_seg_base: 10,
                have_seg_bitmap: 0x00FF_00AA,
                upload_kbps: 1200,
                flags: SWARM_FLAG_FULL_SUPPORT | SWARM_FLAG_MIRROR_READY,
            },
            StreamPacket::RelayForward {
                target_slot: 4,
                origin_slot: 1,
                payload: StreamPacket::DelayPing {
                    nonce: 5,
                    sender_tx_ms: 99,
                }
                .encode()
                .unwrap(),
            },
            StreamPacket::UploadProbe {
                probe_id: 42,
                seq: 0,
                total_pkts: 12,
                payload_len: 1100,
                padding: vec![0xCCu8; 1100],
            },
            StreamPacket::UploadProbeAck {
                probe_id: 42,
                received_pkts: 12,
                received_bytes: 13_200,
                elapsed_ms: 150,
                min_rtt_ms: 28,
                max_rtt_ms: 52,
            },
        ];
        for p in packets {
            let enc = p.encode().unwrap();
            let dec = StreamPacket::decode(&enc).unwrap();
            assert_eq!(dec, p);
        }

        // Nested RelayForward (hop > 1) MUST be rejected on encode and decode.
        let inner = StreamPacket::RelayForward {
            target_slot: 2,
            origin_slot: 0,
            payload: vec![PKT_DELAY_PING, 0, 0, 0, 1, 0, 0, 0, 2],
        };
        let nested = StreamPacket::RelayForward {
            target_slot: 3,
            origin_slot: 1,
            payload: inner.encode().unwrap(),
        };
        assert!(nested.encode().is_err());
    }

    #[test]
    fn mirror_hysteresis_excludes_battery_and_enforces_10s_5s_2500ms() {
        let mut sched = SwarmScheduler::new();
        // Slot 1: healthy full-support mirror candidate.
        sched.upsert_advert(1, "desktop", 0b1110, 0, 1, 1500, SWARM_FLAG_FULL_SUPPORT, 0);
        sched.update_peer_metrics(1, 35.0, 0.5, 0);
        // Slot 2: high upload laptop ON BATTERY -> must NEVER become mirror.
        sched.upsert_advert(
            2,
            "laptop",
            0b1110,
            0,
            1,
            3000,
            SWARM_FLAG_ON_BATTERY | SWARM_FLAG_FULL_SUPPORT,
            0,
        );
        sched.update_peer_metrics(2, 20.0, 0.0, 0);
        sched.update_mirrors(0);
        for t in (1_000..=9_000).step_by(1_000) {
            sched.upsert_advert(1, "desktop", 0b1110, 0, 1, 1500, SWARM_FLAG_FULL_SUPPORT, t);
            sched.upsert_advert(
                2,
                "laptop",
                0b1110,
                0,
                1,
                3000,
                SWARM_FLAG_ON_BATTERY | SWARM_FLAG_FULL_SUPPORT,
                t,
            );
            sched.update_mirrors(t);
        }
        assert!(!sched.get_peer(1).unwrap().is_mirror);
        assert!(!sched.get_peer(2).unwrap().is_mirror);

        // At 10s sustained stability -> slot 1 promotes, slot 2 stays excluded.
        sched.upsert_advert(
            1,
            "desktop",
            0b1110,
            0,
            1,
            1500,
            SWARM_FLAG_FULL_SUPPORT,
            10_000,
        );
        sched.upsert_advert(
            2,
            "laptop",
            0b1110,
            0,
            1,
            3000,
            SWARM_FLAG_ON_BATTERY | SWARM_FLAG_FULL_SUPPORT,
            10_000,
        );
        sched.update_mirrors(10_000);
        assert!(sched.get_peer(1).unwrap().is_mirror);
        assert!(!sched.get_peer(2).unwrap().is_mirror);

        // Brief RTT spike -> stays mirror during 5s grace (with regular adverts).
        for t in [11_000u64, 13_000, 15_000, 15_900] {
            sched.upsert_advert(1, "desktop", 0b1110, 0, 1, 1500, SWARM_FLAG_FULL_SUPPORT, t);
            sched.update_peer_metrics(1, 200.0, 0.5, t);
            sched.update_mirrors(t);
            assert!(sched.get_peer(1).unwrap().is_mirror);
        }
        sched.upsert_advert(
            1,
            "desktop",
            0b1110,
            0,
            1,
            1500,
            SWARM_FLAG_FULL_SUPPORT,
            16_100,
        );
        sched.update_peer_metrics(1, 200.0, 0.5, 16_100);
        sched.update_mirrors(16_100);
        assert!(!sched.get_peer(1).unwrap().is_mirror);

        // Re-promote over 10s of clean heartbeats, then silence >= 2.5s demotes immediately.
        for t in (20_000..=30_000).step_by(1_000) {
            sched.upsert_advert(1, "desktop", 0b1110, 0, 1, 1500, SWARM_FLAG_FULL_SUPPORT, t);
            sched.update_peer_metrics(1, 30.0, 0.0, t);
            sched.update_mirrors(t);
        }
        assert!(sched.get_peer(1).unwrap().is_mirror);
        sched.update_mirrors(32_500);
        assert!(!sched.get_peer(1).unwrap().is_mirror);
    }

    #[test]
    fn urgent_endgame_duplicates_pull_when_6_or_fewer_blocks_remain() {
        let mut sched = SwarmScheduler::new();
        sched.upsert_advert(1, "p1", 0b111, 0, 0b1, 1200, SWARM_FLAG_FULL_SUPPORT, 100);
        sched.update_peer_metrics(1, 40.0, 0.0, 100);
        sched.upsert_advert(2, "p2", 0b111, 0, 0b1, 1200, SWARM_FLAG_MIRROR_READY, 100);
        sched.update_peer_metrics(2, 60.0, 0.0, 100);

        // Threshold for fastest RTT 40ms is 1.5*40 + 60 = 120ms.
        let missing = vec![3u16, 7, 9, 12];
        let plan_early = sched.plan_viewer_pulls(0, &missing, 4.0, 100, 180, 0b111, Some(0));
        assert!(plan_early.iter().flat_map(|(_, b)| b.iter()).count() == 4);

        let plan_endgame = sched.plan_viewer_pulls(0, &missing, 4.0, 100, 230, 0b111, Some(0));
        assert_eq!(plan_endgame.len(), 2);
        assert_eq!(plan_endgame[0].1, missing);
        assert_eq!(plan_endgame[1].1, missing);
    }

    #[test]
    fn failover_coordinator_elects_deterministic_standby_after_15s() {
        let mut fc = FailoverCoordinator::new(1_000);
        fc.upsert_standby(FailoverCandidate {
            username_lower: "charlie".into(),
            on_battery: true,
            data_saver: false,
            upload_kbps: 4000,
        });
        fc.upsert_standby(FailoverCandidate {
            username_lower: "bob".into(),
            on_battery: false,
            data_saver: false,
            upload_kbps: 1500,
        });
        fc.upsert_standby(FailoverCandidate {
            username_lower: "alice".into(),
            on_battery: false,
            data_saver: false,
            upload_kbps: 1500,
        });
        assert_eq!(fc.evaluate_failover(16_000), None);
        // Plugged-in non-saver tie broken deterministically by username ("alice").
        assert_eq!(fc.evaluate_failover(16_001), Some("alice".into()));
    }

    #[test]
    fn upload_probe_recommendation_respects_headroom_and_data_saver() {
        // 187_500 bytes in 1500ms = 1000 kbps raw -> 700 kbps safe -> 720p.
        let rec = recommend_profile_from_probe(187_500, 1_500, false);
        assert_eq!(rec.measured_kbps, 1_000);
        assert_eq!(rec.target_kbps, 700);
        assert_eq!(rec.max_height, 720);

        let saver = recommend_profile_from_probe(500_000, 1_500, true);
        assert!(saver.target_kbps <= 420);
        assert_eq!(saver.max_height, 480);

        assert!(check_nat_dead_end(1, 0, 6_000));
        assert!(!check_nat_dead_end(2, 0, 6_000));
    }

    #[test]
    fn abr_ladder_steps_respect_data_saver_and_coordinator_helpers() {
        let mut cur = 1_450u32;
        let mut down_seq = Vec::new();
        while let Some(r) = abr_step_down(cur, false) {
            down_seq.push((r.target_kbps, r.max_height));
            cur = r.target_kbps;
        }
        assert_eq!(
            down_seq,
            vec![
                (950, 720),
                (650, 720),
                (420, 480),
                (280, 360),
                (180, 360),
                (110, 240),
                (80, 240),
            ]
        );
        assert_eq!(abr_step_down(80, false), None);

        // Saver jumps straight down from 700 -> 280 -> 180 -> 110 -> 80 -> None
        assert_eq!(abr_step_down(700, true), Some(DATA_SAVER_TARGET_RUNG));
        assert_eq!(
            abr_step_down(280, true),
            Some(AbrRung {
                target_kbps: 180,
                max_height: 360
            })
        );
        assert_eq!(
            abr_step_down(180, true),
            Some(AbrRung {
                target_kbps: 110,
                max_height: 240
            })
        );
        assert_eq!(
            abr_step_down(110, true),
            Some(AbrRung {
                target_kbps: 80,
                max_height: 240
            })
        );
        assert_eq!(abr_step_down(80, true), None);

        // Step up respects data saver cap (<= 420)
        assert_eq!(
            abr_step_up(80, true),
            Some(AbrRung {
                target_kbps: 110,
                max_height: 240
            })
        );
        assert_eq!(
            abr_step_up(110, true),
            Some(AbrRung {
                target_kbps: 180,
                max_height: 360
            })
        );
        assert_eq!(
            abr_step_up(180, true),
            Some(AbrRung {
                target_kbps: 280,
                max_height: 360
            })
        );
        assert_eq!(
            abr_step_up(280, true),
            Some(AbrRung {
                target_kbps: 420,
                max_height: 480
            })
        );
        assert_eq!(abr_step_up(420, true), None);
        assert_eq!(
            abr_step_up(950, false),
            Some(AbrRung {
                target_kbps: 1_450,
                max_height: 1_080
            })
        );
        assert_eq!(
            abr_step_up(1_450, false),
            Some(AbrRung {
                target_kbps: 2_400,
                max_height: 1_080
            })
        );
        assert_eq!(
            abr_step_up(2_400, false),
            Some(AbrRung {
                target_kbps: 3_800,
                max_height: 1_080
            })
        );
        assert_eq!(abr_step_up(3_800, false), None);

        // One-shot jump up respects headroom, source ceiling, and Data Saver.
        assert_eq!(
            abr_target_up_for_throughput(180, 1_500.0, 70.0, 1.35, false, 3_800),
            Some(AbrRung {
                target_kbps: 950,
                max_height: 720
            })
        );
        assert_eq!(
            abr_target_up_for_throughput(180, 6_000.0, 70.0, 1.35, false, 1_450),
            Some(AbrRung {
                target_kbps: 1_450,
                max_height: 1_080
            })
        );
        assert_eq!(
            abr_target_up_for_throughput(180, 6_000.0, 70.0, 1.35, true, 3_800),
            Some(AbrRung {
                target_kbps: 420,
                max_height: 480
            })
        );
        assert_eq!(
            abr_target_up_for_throughput(280, 350.0, 70.0, 1.35, false, 3_800),
            None
        );

        // Probe recommendations cover ultra-low 250 kbps and high-speed 5 Mbps links.
        let low_probe = recommend_profile_from_probe(46_875, 1_500, false);
        assert_eq!(low_probe.measured_kbps, 250);
        assert_eq!(low_probe.target_kbps, 175);
        assert_eq!(low_probe.max_height, 360);
        let fast_probe = recommend_profile_from_probe(937_500, 1_500, false);
        assert_eq!(fast_probe.measured_kbps, 5_000);
        assert_eq!(fast_probe.target_kbps, 3_500);
        assert_eq!(fast_probe.max_height, 1_080);

        let mut coord = HostUplinkCoordinator::new(2_500.0);
        assert_eq!(coord.min_peer_rate_kbps(), None);
        coord.on_peer_rtt("p1", 0, 30.0);
        coord.on_peer_rtt("p2", 0, 30.0);
        coord.on_peer_loss("p2", 100);
        let min_r = coord.min_peer_rate_kbps().unwrap();
        assert!(min_r < coord.peer_rate_kbps("p1").unwrap());
        coord.update_target_cap_kbps(600.0);
        assert!((coord.global_cap_kbps() - 600.0).abs() < 0.01);
    }

    #[test]
    fn update_target_cap_preserves_active_congestion_backoff() {
        let mut coord = HostUplinkCoordinator::new(2_500.0);
        // Simulate correlated congestion across two peers so global_cap_kbps backs off below 2500.
        coord.on_peer_rtt("p1", 0, 30.0);
        coord.on_peer_rtt("p2", 0, 30.0);
        coord.on_peer_rtt("p1", 100, 300.0);
        coord.on_peer_rtt("p2", 120, 320.0);
        let backed_off = coord.global_cap_kbps();
        assert!(
            backed_off < 2_500.0,
            "expected correlated backoff below 2500, got {backed_off}"
        );

        // ABR bitrate downgrade sends (target * 3).max(2500) = 2500. Repeated updates must NOT
        // wipe out the active congestion backoff.
        coord.update_target_cap_kbps(2_500.0);
        assert!(
            (coord.global_cap_kbps() - backed_off).abs() < 1e-6,
            "global backoff reset upward after first UpdateTargetKbps: {} vs {backed_off}",
            coord.global_cap_kbps()
        );
        coord.update_target_cap_kbps(2_500.0);
        assert!(
            (coord.global_cap_kbps() - backed_off).abs() < 1e-6,
            "global backoff reset upward after repeated UpdateTargetKbps"
        );

        // Lowering the ceiling below the backed-off cap must tighten global_cap_kbps downward.
        let tighter = (backed_off * 0.5).max(STREAM_MIN_BITRATE_KBPS);
        coord.update_target_cap_kbps(tighter);
        assert!((coord.global_cap_kbps() - tighter).abs() < 1e-6);

        // Raising the ceiling again must still not jump global_cap_kbps upward instantaneously.
        coord.update_target_cap_kbps(2_500.0);
        assert!((coord.global_cap_kbps() - tighter).abs() < 1e-6);

        // Healthy RTT samples allow natural recovery upward toward max_global_cap_kbps.
        for step in 1..=20 {
            let t = 5_000 + step * 1_000;
            coord.on_peer_rtt("p1", t, 30.0);
            coord.on_peer_rtt("p2", t, 30.0);
        }
        assert!(coord.global_cap_kbps() > tighter);
    }

    #[test]
    fn frontier_nack_ignores_unsent_blocks_and_recovers_only_real_gaps_and_tail() {
        let seed = [0x55u8; 32];
        let pk = ed25519_public_key_from_seed(&seed);
        let sid = [0x33u8; 16];
        let total_blocks = 20u16;
        let payload = vec![0xABu8; (total_blocks as usize) * STREAM_BLOCK_PAYLOAD_BYTES];
        let sha = sha256_bytes(&payload);
        let hdr = StreamSegmentHeader {
            wire_room: "room-f".into(),
            session_id: sid,
            epoch: 1,
            seg_idx: 0,
            byte_len: payload.len() as u32,
            duration_ms: 3003,
            sha256: sha,
        };
        let sig = sign_segment_header(&seed, &hdr).unwrap();
        let mut asm = StreamSegmentAssembler::new("room-f".into(), sid, 1, Some(pk));
        assert!(asm
            .accept_meta(
                &sid,
                1,
                0,
                payload.len() as u32,
                3003,
                total_blocks,
                sha,
                &sig
            )
            .unwrap());

        // Receive blocks 0..=5 sequentially -> zero gaps below frontier!
        for b in 0..=5u16 {
            let s = (b as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
            asm.insert_block(
                &sid,
                1,
                0,
                b,
                total_blocks,
                &payload[s..s + STREAM_BLOCK_PAYLOAD_BYTES],
            )
            .unwrap();
        }
        assert!(asm.missing_blocks_below_frontier(0, 32, false).is_empty());
        assert_eq!(asm.missing_nack_bitmap_below_frontier(0, 32, false), None);

        // Now receive block 10 (gaps at 6,7,8,9; reorder margin excludes 8,9).
        let s10 = 10 * STREAM_BLOCK_PAYLOAD_BYTES;
        asm.insert_block(
            &sid,
            1,
            0,
            10,
            total_blocks,
            &payload[s10..s10 + STREAM_BLOCK_PAYLOAD_BYTES],
        )
        .unwrap();
        assert_eq!(asm.missing_blocks_below_frontier(0, 32, false), vec![6, 7]);
        assert_eq!(
            asm.missing_nack_bitmap_below_frontier(0, 32, false),
            Some((6, 0b11))
        );

        // With include_tail=true (tail stalled >= 650ms), reports all remaining blocks starting at 6.
        let tail = asm.missing_blocks_below_frontier(0, 32, true);
        assert_eq!(tail.first(), Some(&6));
        assert_eq!(tail.len(), 13);
    }

    #[test]
    fn swarm_10_peer_partial_mesh_churn_and_data_saver_simulation() {
        // Host = slot 0; viewers = slots 1..=10:
        // - 1, 2: FullSupport plugged-in mirrors
        // - 3, 4: DataSaver mobile viewers (still must receive 100% of blocks!)
        // - 5: On-battery laptop (must NEVER be promoted to mirror!)
        // - 6: Symmetric CGNAT partial-mesh peer unreachable directly by host; relayed via slot 1
        // - 7, 8: Balanced viewers that churn out after segment 10
        // - 9, 10: Balanced viewers
        let mut sched = SwarmScheduler::new();
        let host_reachable_mask: u16 = 0b111_1011_1110; // all except slot 6
        let full_mesh_except_6: u16 = 0b111_1011_1110;
        let full_mesh_with_6: u16 = 0b111_1111_1110;

        for slot in 1..=10u8 {
            let flags = match slot {
                1 | 2 => SWARM_FLAG_FULL_SUPPORT,
                3 | 4 => SWARM_FLAG_DATA_SAVER,
                5 => SWARM_FLAG_ON_BATTERY | SWARM_FLAG_FULL_SUPPORT,
                _ => 0,
            };
            let reach = match slot {
                1 | 2 => full_mesh_with_6, // mirrors can reach symmetric-CGNAT slot 6
                6 => 1u16 << 1,            // only reachable by mirror slot 1
                _ => full_mesh_except_6,
            };
            sched.upsert_advert(slot, &format!("p{slot}"), reach, 0, 0, 1_500, flags, 0);
            sched.update_peer_metrics(slot, 35.0, 0.2, 0);
        }
        sched.update_mirrors(0);
        // Sustain stability for 10s with periodic adverts to promote mirrors.
        for t in (1_000..=10_000).step_by(1_000) {
            for slot in 1..=10u8 {
                let p = sched.get_peer(slot).unwrap().clone();
                sched.upsert_advert(
                    slot,
                    &p.username_lower,
                    p.reachable_peers_mask,
                    0,
                    0,
                    p.upload_kbps,
                    p.flags,
                    t,
                );
            }
            sched.update_mirrors(t);
        }
        assert!(sched.get_peer(1).unwrap().is_mirror);
        assert!(sched.get_peer(2).unwrap().is_mirror);
        assert!(!sched.get_peer(5).unwrap().is_mirror); // battery excluded!

        // Slot 6 unreachable directly by host -> must get relayed by slot 1 or 2.
        let assigned_relays = HashMap::new();
        let relay_helper = sched.plan_relay_helper(6, host_reachable_mask, &assigned_relays);
        assert!(matches!(relay_helper, Some(1 | 2)));

        let blocks_per_seg = 40u16;
        let mut total_unique_blocks = 0u64;
        let mut host_blocks_sent = 0u64;
        let mut received: HashMap<u8, u64> = (1..=10u8).map(|s| (s, 0)).collect();

        for seg in 0..20u32 {
            if seg == 10 {
                // Churn out peers 7 and 8 mid-stream.
                sched.remove_peer(7);
                sched.remove_peer(8);
            }
            let targets =
                sched.assign_host_stripe_targets(seg, blocks_per_seg, host_reachable_mask);
            total_unique_blocks += blocks_per_seg as u64;
            for bt in &targets {
                host_blocks_sent += bt.len() as u64;
                // Every directly seeded non-saver/non-battery peer forwards to peers it reaches.
                for &v in bt {
                    *received.entry(v).or_default() += 1;
                }
                for peer_slot in 1..=10u8 {
                    if sched.get_peer(peer_slot).is_none() || bt.contains(&peer_slot) {
                        continue;
                    }
                    let got_from_swarm = bt.iter().any(|&holder| {
                        sched.get_peer(holder).is_some_and(|h| {
                            h.can_reach(peer_slot) && !h.is_data_saver() && !h.is_on_battery()
                        })
                    });
                    if got_from_swarm || (peer_slot == 6 && relay_helper.is_some()) {
                        *received.entry(peer_slot).or_default() += 1;
                    }
                }
            }
        }

        let multiplier = (host_blocks_sent as f64) / (total_unique_blocks as f64);
        assert!(
            multiplier <= 1.25,
            "Host upload multiplier too high: {multiplier:.3}x"
        );
        // DataSaver peers (3, 4), battery peer (5), and relayed partial-mesh peer (6) got 100%!
        let expected_blocks = 20 * blocks_per_seg as u64;
        for &slot in &[1u8, 2, 3, 4, 5, 6, 9, 10] {
            assert_eq!(
                received[&slot], expected_blocks,
                "Peer slot {slot} did not receive 100% of blocks"
            );
        }
    }

    #[test]
    fn audio_only_packets_roundtrip_and_track_kind_domain_separation() {
        let sid = [0xABu8; 16];
        let seed = [0x42u8; 32];
        let init_data = b"ftypisom...moov...audio_only".to_vec();
        let (pub_key, _) = ed25519_sign(&seed, b"probe");

        let audio_sig = sign_init_segment_for_track(
            &seed,
            "room-p4",
            &sid,
            STREAM_TRACK_AUDIO_ONLY,
            &init_data,
        )
        .expect("sign audio init");
        assert!(verify_init_segment_for_track(
            &pub_key,
            "room-p4",
            &sid,
            STREAM_TRACK_AUDIO_ONLY,
            &init_data,
            &audio_sig
        )
        .is_ok());
        assert!(verify_init_segment_for_track(
            &pub_key,
            "room-p4",
            &sid,
            STREAM_TRACK_VIDEO_AUDIO,
            &init_data,
            &audio_sig
        )
        .is_err());

        let seg_hdr = StreamSegmentHeader {
            wire_room: "room-p4".into(),
            session_id: sid,
            epoch: 2,
            seg_idx: 5,
            byte_len: 1100,
            duration_ms: 3003,
            sha256: sha256_bytes(&vec![7u8; 1100]),
        };
        let seg_sig =
            sign_segment_header_for_track(&seed, &seg_hdr, STREAM_TRACK_AUDIO_ONLY).unwrap();
        assert!(verify_segment_header_for_track(
            &pub_key,
            &seg_hdr,
            STREAM_TRACK_AUDIO_ONLY,
            &seg_sig
        )
        .is_ok());
        assert!(verify_segment_header_for_track(
            &pub_key,
            &seg_hdr,
            STREAM_TRACK_VIDEO_AUDIO,
            &seg_sig
        )
        .is_err());

        let packets = [
            StreamPacket::AudioOnlyRequest {
                session_id: sid,
                enabled: true,
            },
            StreamPacket::AudioInitChunk {
                session_id: sid,
                total_len: init_data.len() as u32,
                chunk_idx: 0,
                total_chunks: 1,
                sig: audio_sig,
                data: init_data,
            },
            StreamPacket::AudioSegmentMeta {
                session_id: sid,
                epoch: 2,
                seg_idx: 5,
                total_len: 1100,
                duration_ms: 3003,
                total_blocks: 1,
                sha256: seg_hdr.sha256,
                sig: seg_sig,
            },
            StreamPacket::AudioBlock {
                session_id: sid,
                epoch: 2,
                seg_idx: 5,
                block_idx: 0,
                total_blocks: 1,
                data: vec![7u8; 1100],
            },
            StreamPacket::QualityRequest {
                session_id: sid,
                target_kbps: 750,
                max_height: 720,
            },
            StreamPacket::QualityRequest {
                session_id: sid,
                target_kbps: 0,
                max_height: 0,
            },
            StreamPacket::QualityNotice {
                session_id: sid,
                target_kbps: 380,
                max_height: 480,
            },
        ];
        for p in packets {
            let encoded = p.encode().expect("encode audio packet");
            let decoded = StreamPacket::decode(&encoded).expect("decode audio packet");
            assert_eq!(decoded, p);
        }
    }

    #[test]
    fn ledbat_windowed_min_rtt_recovers_after_isp_route_shift() {
        let mut pacer = PerPeerLedbatPacer::new(0, 600.0);
        // Initial baseline at 40ms
        assert!(!pacer.on_rtt_sample(0, 40.0));
        // ISP route shifts permanently to 130ms; initially triggers congestion
        assert!(pacer.on_rtt_sample(1_000, 130.0));
        // Keep sampling 130ms across two half-windows (>60s)
        assert!(pacer.on_rtt_sample(31_000, 130.0));
        // After 61s, the old 40ms baseline has rotated out -> 130ms is now healthy
        assert!(!pacer.on_rtt_sample(62_000, 130.0));
    }

    #[test]
    fn coordinator_voice_active_tightens_queue_target_and_reserves_headroom() {
        let mut coord = HostUplinkCoordinator::new(400.0);
        coord.on_peer_rtt("p1", 0, 40.0);
        // With voice inactive (75ms target), 55ms queue delay (95ms RTT) does NOT back off.
        assert!(!coord.on_peer_rtt("p1", 100, 95.0));

        let rate_before = coord.peer_rate_kbps("p1").unwrap();
        // With voice active (40ms target), 55ms queue delay MUST back off p1's rate.
        coord.set_voice_active(true);
        coord.on_peer_rtt("p1", 200, 95.0);
        assert!(coord.peer_rate_kbps("p1").unwrap() < rate_before);

        // Refill reserve check: ensure coordinator never panics and still paces cleanly.
        let mut c2 = HostUplinkCoordinator::new_with_peer_initial(200.0, 200.0);
        c2.set_voice_active(true);
        // Drain initial 2-block burst (2200 bytes) then confirm refill uses 152 kbps (200 - 48).
        assert!(c2.try_consume_send("p1", 0, 2200));
        // After 100ms at 152 kbps = 1900 bytes (whereas at 200 kbps it would be 2500 bytes).
        assert!(!c2.try_consume_send("p1", 100, 2200));
        assert!(c2.try_consume_send("p1", 100, 1800));
    }

    #[test]
    fn abr_one_shot_lands_directly_on_safe_rung_for_weak_upload() {
        // 1450k stream on 400 kbps link with 48k audio: budget = 400*0.78 - 48 = 264 -> lands directly on 180k @ 360p.
        let r1 = abr_target_for_throughput(1_450, 400.0, 48.0, false).expect("rung");
        assert_eq!(r1.target_kbps, 180);
        assert_eq!(r1.max_height, 360);

        // 1450k stream on 500 kbps link with 48k audio: budget = 500*0.78 - 48 = 342 -> lands directly on 280k @ 360p.
        let r2 = abr_target_for_throughput(1_450, 500.0, 48.0, false).expect("rung");
        assert_eq!(r2.target_kbps, 280);
        assert_eq!(r2.max_height, 360);

        // 250 kbps uplink with 32k voice: budget = 250*0.78 - 32 = 163 -> lands on 110k @ 240p.
        let r_250 = abr_target_for_throughput(750, 250.0, 32.0, false).expect("250k rung");
        assert_eq!(r_250.target_kbps, 110);
        assert_eq!(r_250.max_height, 240);

        // 180 kbps uplink with 32k voice: budget = 180*0.78 - 32 = 108.4 -> lands on 80k @ 240p.
        let r_180 = abr_target_for_throughput(750, 180.0, 32.0, false).expect("180k rung");
        assert_eq!(r_180.target_kbps, 80);
        assert_eq!(r_180.max_height, 240);

        // Already at floor 80k -> None.
        assert_eq!(abr_target_for_throughput(80, 100.0, 24.0, false), None);

        // Data saver clamps <= 280k.
        let r3 = abr_target_for_throughput(1_450, 1_200.0, 48.0, true).expect("saver rung");
        assert_eq!(r3.target_kbps, 280);
    }

    #[test]
    fn abr_target_for_throughput_aware_matches_matrix_and_preserves_clean_links() {
        let audio = 64.0 + 22.0; // 750k tier: audio_k=64 + 22 overhead
        let rates = [320.0, 380.0, 430.0, 469.0, 500.0, 560.0];
        let nacks = [0.0, 0.02, 0.05, 0.07, 0.10];

        // Clean, non-starving links MUST match existing abr_target_for_throughput identically.
        for &rate in &rates {
            let base = abr_target_for_throughput(750, rate, audio, false);
            let aware = abr_target_for_throughput_aware(750, rate, audio, false, 0.0, false);
            assert_eq!(aware, base, "clean link mismatch at rate={rate}");
        }

        // Non-starving loss-aware matrix (B).
        let expected_non_starving: [[u32; 5]; 6] = [
            [110, 110, 110, 110, 110], // 320
            [180, 180, 180, 180, 180], // 380
            [180, 180, 180, 180, 180], // 430
            [180, 180, 180, 180, 180], // 469
            [280, 280, 280, 180, 180], // 500
            [280, 280, 280, 280, 280], // 560
        ];
        for (ri, &rate) in rates.iter().enumerate() {
            for (ni, &nack) in nacks.iter().enumerate() {
                let r = abr_target_for_throughput_aware(750, rate, audio, false, nack, false)
                    .expect("rung");
                assert_eq!(
                    r.target_kbps, expected_non_starving[ri][ni],
                    "non-starving mismatch rate={rate} nack={nack}"
                );
                assert!(r.target_kbps < 750);
            }
        }

        // Starving (buf=0 && abr_any_starving) combined matrix (D).
        let expected_starving: [[u32; 5]; 6] = [
            [110, 80, 80, 80, 80],     // 320
            [110, 110, 110, 110, 110], // 380
            [180, 110, 110, 110, 110], // 430
            [180, 180, 180, 180, 110], // 469
            [180, 180, 180, 180, 180], // 500
            [180, 180, 180, 180, 180], // 560
        ];
        for (ri, &rate) in rates.iter().enumerate() {
            for (ni, &nack) in nacks.iter().enumerate() {
                let r = abr_target_for_throughput_aware(750, rate, audio, false, nack, true)
                    .expect("rung");
                assert_eq!(
                    r.target_kbps, expected_starving[ri][ni],
                    "starving mismatch rate={rate} nack={nack}"
                );
                assert!(r.target_kbps < 750);
            }
        }

        // Invalid / clamped nack_ratio inputs.
        assert_eq!(
            abr_target_for_throughput_aware(750, 500.0, audio, false, f64::NAN, false),
            abr_target_for_throughput(750, 500.0, audio, false)
        );
        assert_eq!(
            abr_target_for_throughput_aware(750, 500.0, audio, false, -0.5, false),
            abr_target_for_throughput(750, 500.0, audio, false)
        );
        assert_eq!(
            abr_target_for_throughput_aware(750, 500.0, audio, false, f64::INFINITY, false),
            abr_target_for_throughput(750, 500.0, audio, false)
        );
        assert_eq!(
            abr_target_for_throughput_aware(750, 500.0, audio, false, 0.99, false),
            abr_target_for_throughput_aware(750, 500.0, audio, false, 0.40, false)
        );

        // Floor, invalid rate, and data-saver invariants.
        assert_eq!(
            abr_target_for_throughput_aware(80, 100.0, 24.0, false, 0.10, true),
            None
        );
        assert_eq!(
            abr_target_for_throughput_aware(750, f64::NAN, audio, false, 0.05, true),
            abr_target_for_throughput(750, f64::NAN, audio, false)
        );
        assert_eq!(
            abr_target_for_throughput_aware(1_450, 1_200.0, 48.0, true, 0.0, false)
                .expect("saver rung")
                .target_kbps,
            280
        );
    }

    #[test]
    fn fec_block_roundtrip_and_bounds_validation() {
        let sid = [7u8; 16];
        // xor_len == 0 is valid when an even number of equal-length blocks are XORed.
        let pkt = StreamPacket::FecBlock {
            session_id: sid,
            epoch: 2,
            seg_idx: 11,
            start_block: 1,
            stride: 4,
            count: 2,
            total_blocks: 12,
            xor_len: 0,
            data: vec![0x5Au8; 1100],
        };
        let enc = pkt.encode().expect("encode fec");
        let dec = StreamPacket::decode(&enc).expect("decode fec");
        assert_eq!(dec, pkt);

        // Out-of-bounds stride, count, and covered range must fail.
        let bad_stride = StreamPacket::FecBlock {
            session_id: sid,
            epoch: 2,
            seg_idx: 11,
            start_block: 1,
            stride: 0,
            count: 2,
            total_blocks: 12,
            xor_len: 0,
            data: vec![0x5Au8; 1100],
        };
        assert!(bad_stride.encode().is_err());
        let bad_count = StreamPacket::FecBlock {
            session_id: sid,
            epoch: 2,
            seg_idx: 11,
            start_block: 1,
            stride: 4,
            count: 1,
            total_blocks: 12,
            xor_len: 0,
            data: vec![0x5Au8; 1100],
        };
        assert!(bad_count.encode().is_err());
        let bad_range = StreamPacket::FecBlock {
            session_id: sid,
            epoch: 2,
            seg_idx: 11,
            start_block: 10,
            stride: 4,
            count: 2,
            total_blocks: 12,
            xor_len: 0,
            data: vec![0x5Au8; 1100],
        };
        assert!(bad_range.encode().is_err());
    }

    #[test]
    fn interleaved_xor_fec_recovers_four_consecutive_lost_packets_and_short_tail() {
        // 15 full blocks + 1 short final block (373 bytes) = 16 blocks total.
        let total_len = 15 * STREAM_BLOCK_PAYLOAD_BYTES + 373;
        let payload: Vec<u8> = (0..total_len)
            .map(|i| ((i * 37 + 13) & 0xFF) as u8)
            .collect();
        let total_blocks = expected_block_count(total_len as u32).unwrap();
        assert_eq!(total_blocks, 16);
        let sha = sha256_bytes(&payload);
        let sid = [9u8; 16];
        let mut asm = StreamSegmentAssembler::new("room".into(), sid, 1, None);
        assert!(asm
            .accept_meta(
                &sid,
                1,
                0,
                total_len as u32,
                3000,
                total_blocks,
                sha,
                &[0u8; 64]
            )
            .unwrap());

        let fec_groups = generate_interleaved_xor_fec(&payload, 4, 8);
        assert_eq!(fec_groups.len(), 4);

        // Drop 4 consecutive packets including the short final block (12, 13, 14, 15).
        let dropped = [12u16, 13, 14, 15];
        for bidx in 0..total_blocks {
            if dropped.contains(&bidx) {
                continue;
            }
            let start = (bidx as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
            let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(payload.len());
            let res = asm
                .insert_block(&sid, 1, 0, bidx, total_blocks, &payload[start..end])
                .unwrap();
            assert_eq!(res, AssembleResult::Pending);
        }

        // Push the 4 interleaved FEC blocks -> all 4 missing packets recover in 0 ms with exact SHA-256!
        let mut completed = None;
        for g in fec_groups {
            match asm
                .insert_fec_block(
                    &sid,
                    1,
                    0,
                    g.start_block,
                    g.stride,
                    g.count,
                    total_blocks,
                    g.xor_len,
                    &g.data,
                )
                .unwrap()
            {
                AssembleResult::Complete { bytes, .. } => completed = Some(bytes),
                other => assert_eq!(other, AssembleResult::Pending),
            }
        }
        assert_eq!(completed.as_deref(), Some(payload.as_slice()));
    }

    #[test]
    fn interleaved_xor_fec_lazy_recovery_when_fec_arrives_before_data_blocks() {
        let total_len = 8 * STREAM_BLOCK_PAYLOAD_BYTES + 201;
        let payload: Vec<u8> = (0..total_len)
            .map(|i| ((i * 53 + 7) & 0xFF) as u8)
            .collect();
        let total_blocks = expected_block_count(total_len as u32).unwrap();
        let sha = sha256_bytes(&payload);
        let sid = [3u8; 16];
        let mut asm = StreamSegmentAssembler::new("room".into(), sid, 1, None);
        assert!(asm
            .accept_meta(
                &sid,
                1,
                2,
                total_len as u32,
                3000,
                total_blocks,
                sha,
                &[0u8; 64]
            )
            .unwrap());

        let fec_groups = generate_interleaved_xor_fec(&payload, 4, 8);
        // Send ALL FEC blocks first before any data blocks arrive.
        for g in fec_groups {
            let res = asm
                .insert_fec_block(
                    &sid,
                    1,
                    2,
                    g.start_block,
                    g.stride,
                    g.count,
                    total_blocks,
                    g.xor_len,
                    &g.data,
                )
                .unwrap();
            assert_eq!(res, AssembleResult::Pending);
        }

        // Send all blocks except block 4 (stripe 0: blocks 0, 4, 8).
        let mut completed = None;
        for bidx in 0..total_blocks {
            if bidx == 4 {
                continue;
            }
            let start = (bidx as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
            let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(payload.len());
            if let AssembleResult::Complete { bytes, .. } = asm
                .insert_block(&sid, 1, 2, bidx, total_blocks, &payload[start..end])
                .unwrap()
            {
                completed = Some(bytes);
            }
        }
        assert_eq!(completed.as_deref(), Some(payload.as_slice()));
    }

    #[test]
    fn select_fec_group_size_disables_under_congestion_and_scales_on_random_loss() {
        assert_eq!(select_fec_group_size(0.0, 0, false), None);
        assert_eq!(select_fec_group_size(0.01, 0, false), None);
        assert_eq!(select_fec_group_size(0.03, 0, false), Some(8));
        assert_eq!(select_fec_group_size(0.03, 0, true), Some(12));
        assert_eq!(select_fec_group_size(0.09, 0, false), Some(6));
        assert_eq!(select_fec_group_size(0.09, 0, true), Some(10));
        // Congestion streak >= 1500ms MUST disable FEC regardless of loss ratio.
        assert_eq!(select_fec_group_size(0.12, 1_500, false), None);
        assert_eq!(select_fec_group_size(0.12, 3_000, true), None);
    }

    #[test]
    fn fast_mirror_promotion_activates_in_3s_when_host_upload_is_weak() {
        let mut sched = SwarmScheduler::new();
        sched.upsert_advert(1, "omar", 0b0100, 0, 1, 1_600, SWARM_FLAG_FULL_SUPPORT, 0);
        sched.update_peer_metrics(1, 35.0, 0.2, 0);

        // Strong host (2500 kbps) still waits full 10s.
        sched.update_mirrors_for_host_upload(0, 2_500);
        sched.update_peer_metrics(1, 35.0, 0.2, 2_000);
        sched.update_mirrors_for_host_upload(2_000, 2_500);
        sched.update_peer_metrics(1, 35.0, 0.2, 3_100);
        sched.update_mirrors_for_host_upload(3_100, 2_500);
        assert!(!sched.get_peer(1).unwrap().is_mirror);

        // Weak host (500 kbps) promotes in 3s.
        sched.update_mirrors_for_host_upload(3_100, 500);
        assert!(sched.get_peer(1).unwrap().is_mirror);
    }

    #[test]
    fn recommend_better_host_requires_local_file_2x_upload_and_excludes_battery_or_saver() {
        let mut sched = SwarmScheduler::new();
        // Fast peer without local file -> excluded.
        sched.upsert_advert(
            1,
            "nofil",
            0b1111,
            0,
            1,
            4_000,
            SWARM_FLAG_FULL_SUPPORT,
            1_000,
        );
        // Fast peer with local file on battery -> excluded.
        sched.upsert_advert(
            2,
            "batt",
            0b1111,
            0,
            1,
            4_000,
            SWARM_FLAG_HAS_LOCAL_FILE | SWARM_FLAG_ON_BATTERY,
            1_000,
        );
        // Fast peer with local file in Data Saver -> excluded.
        sched.upsert_advert(
            3,
            "saver",
            0b1111,
            0,
            1,
            4_000,
            SWARM_FLAG_HAS_LOCAL_FILE | SWARM_FLAG_DATA_SAVER,
            1_000,
        );
        // Eligible peer with 2400 kbps and local file.
        sched.upsert_advert(
            4,
            "karim",
            0b1111,
            0,
            1,
            2_400,
            SWARM_FLAG_HAS_LOCAL_FILE | SWARM_FLAG_FULL_SUPPORT,
            1_000,
        );
        assert_eq!(
            sched.recommend_better_host(800, 1_500),
            Some(("karim".to_string(), 2_400))
        );
        // Unmeasured host upload (0) -> None (avoid false delegation prompt).
        assert_eq!(sched.recommend_better_host(0, 1_500), None);
        // Host already at 1500 kbps -> 2x is 3000 > 2400 -> None.
        assert_eq!(sched.recommend_better_host(1_500, 1_500), None);
    }

    #[test]
    fn ledbat_ping_timeout_and_proportional_aimd_prevent_220k_flooding() {
        let mut pacer = PerPeerLedbatPacer::new(0, 600.0);
        // Ping timeout drops aggressively (600 * 0.65 = 390)
        pacer.on_ping_timeout(1_000);
        assert!((pacer.rate_kbps() - 390.0).abs() < 0.01);
        // Packet loss drops by 0.80 (390 * 0.80 = 312.0)
        pacer.on_packet_loss(1_500);
        assert!((pacer.rate_kbps() - 312.0).abs() < 0.05);

        // On a 220 kbps link, proportional AIMD gain steps gently (~+26.4 kbps) instead of +150 kbps.
        let mut slow = PerPeerLedbatPacer::new(0, 220.0);
        assert!(!slow.on_rtt_sample(0, 40.0)); // baseline = 40, gain = 1.0, step = max(20, 220*0.12=26.4)
        let after = slow.rate_kbps();
        assert!(
            (after - 246.4).abs() < 0.5,
            "expected proportional ~246.4 kbps ramp, got {after}"
        );
    }

    #[test]
    fn swarm_has_healthy_mesh_gates_cgnat_and_weak_peers() {
        let mut sched = SwarmScheduler::new();
        let mask_1_2 = (1u16 << 1) | (1u16 << 2);

        // Case 1: 2 healthy peers behind CGNAT with NO peer-to-peer reachability -> false.
        sched.upsert_advert(1, "alice", 0, 0, 0, 1_200, SWARM_FLAG_FULL_SUPPORT, 1_000);
        sched.upsert_advert(2, "bob", 0, 0, 0, 1_200, SWARM_FLAG_FULL_SUPPORT, 1_000);
        sched.update_peer_metrics(1, 40.0, 0.5, 1_000);
        sched.update_peer_metrics(2, 40.0, 0.5, 1_000);
        assert!(!sched.has_healthy_mesh(mask_1_2, 1_000));

        // Case 2: 2 reachable peers, but both are weak (220 kbps, 8% loss) -> false.
        sched.upsert_advert(1, "alice", 1u16 << 2, 0, 0, 220, 0, 1_000);
        sched.upsert_advert(2, "bob", 1u16 << 1, 0, 0, 220, 0, 1_000);
        sched.update_peer_metrics(1, 180.0, 8.0, 1_000);
        sched.update_peer_metrics(2, 180.0, 8.0, 1_000);
        assert!(!sched.has_healthy_mesh(mask_1_2, 1_000));

        // Case 3: Slot 1 is fast/healthy & reaches slot 2; slot 2 is weak (220 kbps, 8% loss).
        sched.upsert_advert(
            1,
            "fast",
            1u16 << 2,
            0,
            0,
            1_200,
            SWARM_FLAG_FULL_SUPPORT,
            1_000,
        );
        sched.upsert_advert(2, "weak", 1u16 << 1, 0, 0, 220, 0, 1_000);
        sched.update_peer_metrics(1, 40.0, 0.5, 1_000);
        sched.update_peer_metrics(2, 190.0, 8.0, 1_000);
        assert!(sched.has_healthy_mesh(mask_1_2, 1_000));
        // assign_host_stripe_targets MUST send every block to slot 1 (fast never depends on weak).
        let targets = sched.assign_host_stripe_targets(0, 12, mask_1_2);
        for bt in &targets {
            assert!(
                bt.contains(&1),
                "fast peer slot 1 must NEVER depend on weak peer slot 2: {bt:?}"
            );
        }
    }

    #[test]
    fn ledbat_jitter_adaptive_target_survives_cellular_jitter_but_backs_off_on_bloat() {
        let mut p = PerPeerLedbatPacer::new(0, 220.0);
        p.set_target_queue_ms(STREAM_LEDBAT_VOICE_TARGET_QUEUE_MS);
        // Simulate normal 4G RTT oscillation between 150ms and 200ms (50ms jitter).
        for i in 0..12u64 {
            let rtt = if i % 2 == 0 { 150.0 } else { 200.0 };
            p.on_rtt_sample(i * 500, rtt);
        }
        assert!(
            p.rate_kbps() >= 180.0,
            "normal 50ms cellular jitter must not collapse 220k pacer (got {})",
            p.rate_kbps()
        );
        // Sustained queue bloat (+100ms above baseline = 250ms) MUST back off.
        let before_bloat = p.rate_kbps();
        assert!(p.on_rtt_sample(10_000, 250.0));
        assert!(p.rate_kbps() < before_bloat);
    }

    #[test]
    fn accept_meta_supersedes_stale_in_flight_segment_on_verified_same_epoch_abr_handoff() {
        let seed = [0x91u8; 32];
        let pk = ed25519_public_key_from_seed(&seed);
        let sid = [0x44u8; 16];
        let mut asm = StreamSegmentAssembler::new("room-abr".into(), sid, 1, Some(pk));

        // Old high-bitrate seg=1 (3 blocks)
        let old_data = vec![0xAAu8; 2 * STREAM_BLOCK_PAYLOAD_BYTES + 123];
        let old_sha = sha256_bytes(&old_data);
        let old_tb = expected_block_count(old_data.len() as u32).unwrap();
        let old_hdr = StreamSegmentHeader {
            wire_room: "room-abr".into(),
            session_id: sid,
            epoch: 1,
            seg_idx: 1,
            byte_len: old_data.len() as u32,
            duration_ms: 3000,
            sha256: old_sha,
        };
        let old_sig = sign_segment_header(&seed, &old_hdr).unwrap();
        assert!(asm
            .accept_meta(
                &sid,
                1,
                1,
                old_data.len() as u32,
                3000,
                old_tb,
                old_sha,
                &old_sig
            )
            .unwrap());
        asm.insert_block(
            &sid,
            1,
            1,
            0,
            old_tb,
            &old_data[..STREAM_BLOCK_PAYLOAD_BYTES],
        )
        .unwrap();

        // New low-bitrate post-ABR seg=1 (2 blocks, different sha256/size) in SAME epoch=1
        let new_data = vec![0x55u8; STREAM_BLOCK_PAYLOAD_BYTES + 77];
        let new_sha = sha256_bytes(&new_data);
        let new_tb = expected_block_count(new_data.len() as u32).unwrap();
        let new_hdr = StreamSegmentHeader {
            wire_room: "room-abr".into(),
            session_id: sid,
            epoch: 1,
            seg_idx: 1,
            byte_len: new_data.len() as u32,
            duration_ms: 3000,
            sha256: new_sha,
        };
        let new_sig = sign_segment_header(&seed, &new_hdr).unwrap();
        assert!(asm
            .accept_meta(
                &sid,
                1,
                1,
                new_data.len() as u32,
                3000,
                new_tb,
                new_sha,
                &new_sig
            )
            .unwrap());
        let r0 = asm
            .insert_block(
                &sid,
                1,
                1,
                0,
                new_tb,
                &new_data[..STREAM_BLOCK_PAYLOAD_BYTES],
            )
            .unwrap();
        assert_eq!(r0, AssembleResult::Pending);
        let r1 = asm
            .insert_block(
                &sid,
                1,
                1,
                1,
                new_tb,
                &new_data[STREAM_BLOCK_PAYLOAD_BYTES..],
            )
            .unwrap();
        assert!(matches!(r1, AssembleResult::Complete { bytes, .. } if bytes == new_data));
    }

    #[test]
    fn assign_host_stripe_targets_prefers_full_coverage_seeders_over_partial_mesh_peers() {
        let mut sched = SwarmScheduler::new();
        let all_mask = (1u16 << 1) | (1u16 << 2) | (1u16 << 3) | (1u16 << 4);
        // Slots 1 and 2 are full-coverage seeders reaching everyone (1..=4).
        sched.upsert_advert(
            1,
            "s1",
            all_mask,
            0,
            0,
            2_000,
            SWARM_FLAG_FULL_SUPPORT,
            1_000,
        );
        sched.upsert_advert(
            2,
            "s2",
            all_mask,
            0,
            0,
            2_000,
            SWARM_FLAG_FULL_SUPPORT,
            1_000,
        );
        sched.update_peer_metrics(1, 30.0, 0.5, 1_000);
        sched.update_peer_metrics(2, 30.0, 0.5, 1_000);
        // Slots 3 and 4 are partially connected (reach s1/s2 only, NOT each other).
        let partial_mask = (1u16 << 1) | (1u16 << 2);
        sched.upsert_advert(3, "p3", partial_mask, 0, 0, 1_000, 0, 1_000);
        sched.upsert_advert(4, "p4", partial_mask, 0, 0, 1_000, 0, 1_000);
        sched.update_peer_metrics(3, 45.0, 1.0, 1_000);
        sched.update_peer_metrics(4, 45.0, 1.0, 1_000);

        let targets = sched.assign_host_stripe_targets(0, 16, all_mask);
        assert_eq!(targets.len(), 16);
        for bt in &targets {
            assert_eq!(
                bt.len(),
                1,
                "full-coverage seeders must keep Host stripe count at 1x: {bt:?}"
            );
            assert!(
                bt[0] == 1 || bt[0] == 2,
                "primary target must be a full-coverage seeder (got {})",
                bt[0]
            );
        }
    }

    #[test]
    fn segment_assembler_prunes_stale_pre_seek_segments_without_breaking_cap() {
        let sid = [0x77u8; 16];
        let payload = vec![0x33u8; STREAM_BLOCK_PAYLOAD_BYTES];
        let sha = sha256_bytes(&payload);
        let mut asm = StreamSegmentAssembler::new("room-prune".into(), sid, 1, None);
        for s in 0..MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER as u32 {
            assert!(asm
                .accept_meta(&sid, 1, s, payload.len() as u32, 3000, 1, sha, &[0u8; 64])
                .unwrap());
        }
        assert_eq!(asm.in_flight_count(), MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER);
        // Raw cap still blocks when nothing is pruned.
        assert!(asm
            .accept_meta(&sid, 1, 20, payload.len() as u32, 3000, 1, sha, &[0u8; 64])
            .is_err());

        // Candidate closer to focus (20 vs 0..7 around focus=18) evicts furthest segment (0).
        assert_eq!(asm.evict_furthest_if_farther(18, 20), Some(0));
        assert_eq!(asm.in_flight_count(), MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER - 1);
        // Candidate strictly farther than remaining segments (99 vs 1..7 around focus=2) does NOT evict.
        assert_eq!(asm.evict_furthest_if_farther(2, 99), None);

        // prune_below clears all stale pre-seek entries and unblocks seg=20.
        let pruned = asm.prune_below(15);
        assert_eq!(pruned, MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER - 1);
        assert_eq!(asm.in_flight_count(), 0);
        assert!(asm
            .accept_meta(&sid, 1, 20, payload.len() as u32, 3000, 1, sha, &[0u8; 64])
            .unwrap());
    }

    #[test]
    fn fec_dynamic_cap_bounds_and_high_bitrate_burst_recovery() {
        assert_eq!(max_pending_fec_groups(1), 64);
        assert_eq!(max_pending_fec_groups(128), 64);
        assert_eq!(max_pending_fec_groups(200), 100);
        assert_eq!(max_pending_fec_groups(495), 192);
        assert_eq!(max_pending_fec_groups(u16::MAX), 192);

        // High-bitrate 1,450 kbps (~543,750 B -> 495 blocks -> 84 groups at stride=4, group=6)
        // and 2,000 kbps (~750,000 B -> 682 blocks -> 116 groups).
        for &(seg_bytes, min_groups) in &[(543_750usize, 80usize), (750_000usize, 110usize)] {
            let sid = [0x91u8; 16];
            let data: Vec<u8> = (0..seg_bytes)
                .map(|i| ((i * 31 + 7) & 0xFF) as u8)
                .collect();
            let sha = sha256_bytes(&data);
            let total_blocks = expected_block_count(data.len() as u32).unwrap();
            let groups = generate_interleaved_xor_fec(&data, 4, 6);
            assert!(
                groups.len() >= min_groups,
                "expected >= {min_groups} groups, got {}",
                groups.len()
            );

            let mut asm = StreamSegmentAssembler::new("room-fec-hi".into(), sid, 1, None);
            assert!(asm
                .accept_meta(
                    &sid,
                    1,
                    0,
                    data.len() as u32,
                    3000,
                    total_blocks,
                    sha,
                    &[0u8; 64]
                )
                .unwrap());

            // Simulate severe burst loss / reordering: withhold the first 2 blocks of EVERY group
            // while feeding ALL FEC groups first (forces >64 simultaneously unresolved groups!).
            let mut withheld = std::collections::HashSet::new();
            for g in &groups {
                withheld.insert(g.start_block);
                withheld.insert(g.start_block + g.stride as u16);
                let res = asm
                    .insert_fec_block(
                        &sid,
                        1,
                        0,
                        g.start_block,
                        g.stride,
                        g.count,
                        total_blocks,
                        g.xor_len,
                        &g.data,
                    )
                    .unwrap();
                assert!(matches!(res, AssembleResult::Pending));
            }
            let pending_after_all_fec = asm.in_flight.get(&0).unwrap().fec_groups.len();
            assert!(
                pending_after_all_fec > 64,
                "dynamic cap must retain >64 simultaneously unresolved groups (got {pending_after_all_fec})"
            );
            assert_eq!(pending_after_all_fec, groups.len());

            // Now deliver all non-withheld blocks + 1 of the 2 withheld blocks per group;
            // FEC must recover the final missing block of every single group including groups >= 64!
            let mut completed: Option<Vec<u8>> = None;
            for b in 0..total_blocks {
                if groups.iter().any(|g| g.start_block == b) {
                    continue; // Leave g.start_block missing to be recovered by queued FEC!
                }
                let start = (b as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
                let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(data.len());
                if let AssembleResult::Complete { bytes, .. } = asm
                    .insert_block(&sid, 1, 0, b, total_blocks, &data[start..end])
                    .unwrap()
                {
                    completed = Some(bytes);
                }
            }
            assert_eq!(completed.as_deref(), Some(data.as_slice()));
            let _ = withheld;
        }
    }

    #[test]
    fn fec_immediate_recovery_succeeds_when_pending_buffer_is_at_exact_cap() {
        let sid = [0x92u8; 16];
        // 132 blocks -> cap = max(64, 132 / 2) = 66.
        let total_blocks = 132u16;
        assert_eq!(max_pending_fec_groups(total_blocks), 66);
        let seg_len = (total_blocks as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
        let data: Vec<u8> = (0..seg_len).map(|i| ((i * 17 + 3) & 0xFF) as u8).collect();
        let sha = sha256_bytes(&data);

        let mut asm = StreamSegmentAssembler::new("room-fec-cap".into(), sid, 1, None);
        assert!(asm
            .accept_meta(
                &sid,
                1,
                0,
                data.len() as u32,
                3000,
                total_blocks,
                sha,
                &[0u8; 64]
            )
            .unwrap());

        // Deliver ONLY block 131 so blocks 0..=130 are missing.
        let b131_start = 131 * STREAM_BLOCK_PAYLOAD_BYTES;
        let b131 = &data[b131_start..b131_start + STREAM_BLOCK_PAYLOAD_BYTES];
        assert!(matches!(
            asm.insert_block(&sid, 1, 0, 131, total_blocks, b131)
                .unwrap(),
            AssembleResult::Pending
        ));

        // Fill pending buffer to EXACT cap = 66 unresolved 2-block groups covering 0..130:
        // 65 pairs (0,1)..(128,129) with stride=1, plus 1 overlapping pair (0,2) with stride=2.
        let pairs = generate_interleaved_xor_fec(&data[..130 * STREAM_BLOCK_PAYLOAD_BYTES], 1, 2);
        assert_eq!(pairs.len(), 65);
        for g in &pairs {
            let res = asm
                .insert_fec_block(
                    &sid,
                    1,
                    0,
                    g.start_block,
                    g.stride,
                    g.count,
                    total_blocks,
                    g.xor_len,
                    &g.data,
                )
                .unwrap();
            assert!(matches!(res, AssembleResult::Pending));
        }
        let b0 = &data[0..STREAM_BLOCK_PAYLOAD_BYTES];
        let b2 = &data[2 * STREAM_BLOCK_PAYLOAD_BYTES..3 * STREAM_BLOCK_PAYLOAD_BYTES];
        let xor_0_2: Vec<u8> = b0.iter().zip(b2.iter()).map(|(a, b)| a ^ b).collect();
        let res_66 = asm
            .insert_fec_block(&sid, 1, 0, 0, 2, 2, total_blocks, 0, &xor_0_2)
            .unwrap();
        assert!(matches!(res_66, AssembleResult::Pending));
        assert_eq!(asm.in_flight.get(&0).unwrap().fec_groups.len(), 66);
        assert!(!asm.in_flight.get(&0).unwrap().received[130]);

        // Construct valid FEC group for (130, 131) with ONLY block 130 missing.
        let b130_start = 130 * STREAM_BLOCK_PAYLOAD_BYTES;
        let b130 = &data[b130_start..b130_start + STREAM_BLOCK_PAYLOAD_BYTES];
        let xor_130_131: Vec<u8> = b130.iter().zip(b131.iter()).map(|(a, b)| a ^ b).collect();
        let rec_res = asm
            .insert_fec_block(&sid, 1, 0, 130, 1, 2, total_blocks, 0, &xor_130_131)
            .unwrap();
        assert!(matches!(rec_res, AssembleResult::Pending));
        let seg = asm.in_flight.get(&0).unwrap();
        assert!(
            seg.received[130],
            "missing block 130 must recover immediately at exact cap"
        );
        assert_eq!(
            &seg.buf[b130_start..b130_start + STREAM_BLOCK_PAYLOAD_BYTES],
            b130
        );
        assert_eq!(
            seg.fec_groups.len(),
            66,
            "immediate recovery must not allocate/push a 67th group"
        );

        // An unresolvable 67th group (1, 3) must be dropped without exceeding cap=66.
        let b1 = &data[STREAM_BLOCK_PAYLOAD_BYTES..2 * STREAM_BLOCK_PAYLOAD_BYTES];
        let b3 = &data[3 * STREAM_BLOCK_PAYLOAD_BYTES..4 * STREAM_BLOCK_PAYLOAD_BYTES];
        let xor_1_3: Vec<u8> = b1.iter().zip(b3.iter()).map(|(a, b)| a ^ b).collect();
        assert!(matches!(
            asm.insert_fec_block(&sid, 1, 0, 1, 2, 2, total_blocks, 0, &xor_1_3)
                .unwrap(),
            AssembleResult::Pending
        ));
        assert_eq!(asm.in_flight.get(&0).unwrap().fec_groups.len(), 66);

        // Malformed inputs remain rejected even at exact cap.
        assert!(asm
            .insert_fec_block(&sid, 1, 0, 0, 0, 2, total_blocks, 0, &xor_1_3)
            .is_err());
        assert!(asm
            .insert_fec_block(&sid, 1, 0, 0, 1, 1, total_blocks, 0, &xor_1_3)
            .is_err());
        assert!(asm
            .insert_fec_block(&sid, 1, 0, 131, 1, 2, total_blocks, 0, &xor_1_3)
            .is_err());
    }

    #[test]
    fn fec_rejects_malformed_and_boundary_inputs() {
        let sid = [0x93u8; 16];
        let payload = vec![0x44u8; STREAM_BLOCK_PAYLOAD_BYTES * 4];
        let sha = sha256_bytes(&payload);
        let mut asm = StreamSegmentAssembler::new("room-fec-bad".into(), sid, 1, None);
        assert!(asm
            .accept_meta(&sid, 1, 0, payload.len() as u32, 3000, 4, sha, &[0u8; 64])
            .unwrap());
        let good = vec![0u8; STREAM_BLOCK_PAYLOAD_BYTES];
        assert!(asm
            .insert_fec_block(&sid, 1, 0, u16::MAX, 8, 16, 4, 0, &good)
            .is_err());
        assert!(asm
            .insert_fec_block(&sid, 1, 0, 0, 0, 2, 4, 0, &good)
            .is_err());
        assert!(asm
            .insert_fec_block(&sid, 1, 0, 0, 9, 2, 4, 0, &good)
            .is_err());
        assert!(asm
            .insert_fec_block(&sid, 1, 0, 0, 1, 1, 4, 0, &good)
            .is_err());
        assert!(asm
            .insert_fec_block(&sid, 1, 0, 0, 1, 17, 4, 0, &good)
            .is_err());
        assert!(asm
            .insert_fec_block(&sid, 1, 0, 0, 1, 2, 4, 2048, &good)
            .is_err());
        assert!(asm
            .insert_fec_block(&sid, 1, 0, 0, 1, 2, 4, 0, &[])
            .is_err());
        assert!(asm
            .insert_fec_block(
                &sid,
                1,
                0,
                0,
                1,
                2,
                4,
                0,
                &vec![0u8; STREAM_BLOCK_PAYLOAD_BYTES + 1]
            )
            .is_err());
        assert!(asm
            .insert_fec_block(&sid, 1, 0, 3, 1, 2, 4, 0, &good)
            .is_err());
    }

    #[test]
    fn wire_bytes_helpers_match_actual_encoded_and_sealed_packets() {
        let shared = [0x42u8; 32];
        let a_pub = [0x01u8; 32];
        let b_pub = [0x02u8; 32];
        let sid = [0x11u8; 16];
        let mut tx = StreamCrypto::derive(&shared, &a_pub, &b_pub, "host", "viewer");

        let payload = vec![0xABu8; STREAM_BLOCK_PAYLOAD_BYTES];
        let blk = StreamPacket::Block {
            session_id: sid,
            epoch: 1,
            seg_idx: 2,
            block_idx: 3,
            total_blocks: 10,
            data: payload.clone(),
        };
        let blk_sealed = tx.seal(&blk.encode().unwrap()).unwrap();
        assert_eq!(
            wire_bytes_block(payload.len(), STREAM_IPV4_UDP_OVERHEAD_BYTES),
            blk_sealed.len() + STREAM_IPV4_UDP_OVERHEAD_BYTES
        );
        assert_eq!(
            wire_bytes_block(payload.len(), STREAM_IPV6_UDP_OVERHEAD_BYTES),
            blk_sealed.len() + STREAM_IPV6_UDP_OVERHEAD_BYTES
        );
        assert_eq!(
            wire_bytes_block(payload.len(), STREAM_IPV4_UDP_OVERHEAD_BYTES),
            payload.len() + 87
        );
        assert_eq!(
            wire_bytes_block(payload.len(), STREAM_IPV6_UDP_OVERHEAD_BYTES),
            payload.len() + 107
        );

        let ablk = StreamPacket::AudioBlock {
            session_id: sid,
            epoch: 1,
            seg_idx: 2,
            block_idx: 0,
            total_blocks: 1,
            data: vec![0xCDu8; 512],
        };
        let ablk_sealed = tx.seal(&ablk.encode().unwrap()).unwrap();
        assert_eq!(
            wire_bytes_audio_block(512, STREAM_IPV4_UDP_OVERHEAD_BYTES),
            ablk_sealed.len() + STREAM_IPV4_UDP_OVERHEAD_BYTES
        );
        assert_eq!(
            wire_bytes_audio_block(512, STREAM_IPV6_UDP_OVERHEAD_BYTES),
            ablk_sealed.len() + STREAM_IPV6_UDP_OVERHEAD_BYTES
        );

        let fec = StreamPacket::FecBlock {
            session_id: sid,
            epoch: 1,
            seg_idx: 2,
            start_block: 0,
            stride: 4,
            count: 2,
            total_blocks: 10,
            xor_len: 1100,
            data: payload.clone(),
        };
        let fec_sealed = tx.seal(&fec.encode().unwrap()).unwrap();
        assert_eq!(
            wire_bytes_fec(payload.len(), STREAM_IPV4_UDP_OVERHEAD_BYTES),
            fec_sealed.len() + STREAM_IPV4_UDP_OVERHEAD_BYTES
        );
        assert_eq!(
            wire_bytes_fec(payload.len(), STREAM_IPV6_UDP_OVERHEAD_BYTES),
            fec_sealed.len() + STREAM_IPV6_UDP_OVERHEAD_BYTES
        );
        assert_eq!(
            wire_bytes_fec(payload.len(), STREAM_IPV4_UDP_OVERHEAD_BYTES),
            payload.len() + 91
        );
        assert_eq!(
            wire_bytes_fec(payload.len(), STREAM_IPV6_UDP_OVERHEAD_BYTES),
            payload.len() + 111
        );

        let meta = StreamPacket::SegmentMeta {
            session_id: sid,
            epoch: 1,
            seg_idx: 2,
            total_len: 1100,
            duration_ms: 3000,
            total_blocks: 1,
            sha256: [0x11u8; 32],
            sig: [0x22u8; 64],
        };
        let meta_sealed = tx.seal(&meta.encode().unwrap()).unwrap();
        assert_eq!(
            wire_bytes_segment_meta(STREAM_IPV4_UDP_OVERHEAD_BYTES),
            meta_sealed.len() + STREAM_IPV4_UDP_OVERHEAD_BYTES
        );
        assert_eq!(
            wire_bytes_segment_meta(STREAM_IPV6_UDP_OVERHEAD_BYTES),
            meta_sealed.len() + STREAM_IPV6_UDP_OVERHEAD_BYTES
        );
        assert_eq!(wire_bytes_segment_meta(STREAM_IPV4_UDP_OVERHEAD_BYTES), 187);
        assert_eq!(wire_bytes_segment_meta(STREAM_IPV6_UDP_OVERHEAD_BYTES), 207);

        let inner = meta.encode().unwrap();
        let rf = StreamPacket::RelayForward {
            target_slot: 2,
            origin_slot: 0,
            payload: inner.clone(),
        };
        let rf_sealed = tx.seal(&rf.encode().unwrap()).unwrap();
        assert_eq!(
            wire_bytes_relay_forward(inner.len(), STREAM_IPV4_UDP_OVERHEAD_BYTES),
            rf_sealed.len() + STREAM_IPV4_UDP_OVERHEAD_BYTES
        );
        assert_eq!(
            wire_bytes_relay_forward(inner.len(), STREAM_IPV6_UDP_OVERHEAD_BYTES),
            rf_sealed.len() + STREAM_IPV6_UDP_OVERHEAD_BYTES
        );
    }

    #[test]
    fn ledbat_min_bitrate_and_voice_reserve_allow_full_block_pacing() {
        let mut coord = HostUplinkCoordinator::new(STREAM_MIN_BITRATE_KBPS);
        coord.set_voice_active(true);
        coord.set_peer_ip_udp_overhead("v6_peer", 0, STREAM_IPV6_UDP_OVERHEAD_BYTES);
        let cost_v4 = wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, STREAM_IPV4_UDP_OVERHEAD_BYTES);
        let cost_v6 = wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, STREAM_IPV6_UDP_OVERHEAD_BYTES);
        assert!(coord.try_consume_send("v4_peer", 0, cost_v4));
        // Over 1 second at 120 kbps floor (15,000 B/s), pacer must allow steady transmission without starvation.
        let mut sent_v4 = 1usize;
        let mut sent_v6 = 0usize;
        for t in (10..=1_000).step_by(10) {
            if coord.try_consume_send("v4_peer", t, cost_v4) {
                sent_v4 += 1;
            }
            if coord.try_consume_send("v6_peer", t, cost_v6) {
                sent_v6 += 1;
            }
        }
        assert!(
            sent_v4 >= 10,
            "expected >=10 IPv4 blocks/s at 120k floor, got {sent_v4}"
        );
        assert!(
            sent_v6 >= 10,
            "expected >=10 IPv6 blocks/s at 120k floor, got {sent_v6}"
        );
    }

    #[test]
    fn peer_caps_roundtrip_version_check_and_stale_expiration() {
        let sid = [0xA5u8; 16];
        let pkt = StreamPacket::PeerCaps {
            session_id: sid,
            caps_version: PEER_CAPS_VERSION_V1,
            cap_bits: 0x0000_0005,
            state_bits: STATE_HOST_STAR_UNICAST,
        };
        let enc = pkt.encode().unwrap();
        assert_eq!(enc.len(), 23);
        assert_eq!(StreamPacket::decode(&enc).unwrap(), pkt);

        // Unsupported version is rejected cleanly on both encode and decode.
        let bad = StreamPacket::PeerCaps {
            session_id: sid,
            caps_version: 2,
            cap_bits: 0,
            state_bits: 0,
        };
        assert!(bad.encode().is_err());
        let mut raw_bad = enc.clone();
        raw_bad[17] = 2; // caps_version offset: 1 + 16
        assert!(StreamPacket::decode(&raw_bad).is_err());

        // Registry defaults host_star_unicast to false (Old Host + New Viewer compatibility).
        let mut reg = PeerCapsRegistry::new();
        assert!(!reg.host_star_unicast("host", 1_000, 8_000));
        assert!(!reg.is_audio_only("alice", 1_000, 8_000));

        // Fresh updates take effect and expire cleanly after max_silent_ms.
        reg.upsert("host", 0, STATE_HOST_STAR_UNICAST, 1_000);
        reg.upsert("alice", 0, STATE_VIEWER_AUDIO_ONLY, 1_000);
        assert!(reg.host_star_unicast("host", 5_000, 8_000));
        assert!(reg.is_audio_only("alice", 5_000, 8_000));
        assert!(!reg.host_star_unicast("host", 9_500, 8_000));
        assert!(!reg.is_audio_only("alice", 9_500, 8_000));
        reg.prune_stale(9_500, 8_000);
        assert!(!reg.host_star_unicast("host", 9_500, 100_000));
        assert!(!reg.is_audio_only("alice", 9_500, 100_000));
    }

    #[test]
    fn peer_caps_relay_signed_roundtrip_tamper_and_role_validation() {
        let seed = [0x55u8; 32];
        let (host_pub, _) = ed25519_sign(&seed, b"test");
        let sid = [0xC1u8; 16];
        let room = "room-caps-relay";

        // Host-originated relay packet roundtrips and verifies.
        let host_sig = sign_peer_caps_relay(
            &seed,
            room,
            &sid,
            PEER_CAPS_ORIGIN_HOST,
            "",
            PEER_CAPS_VERSION_V1,
            0,
            STATE_HOST_STAR_UNICAST,
        )
        .unwrap();
        let host_pkt = StreamPacket::PeerCapsRelay {
            session_id: sid,
            origin_role: PEER_CAPS_ORIGIN_HOST,
            origin_peer: String::new(),
            caps_version: PEER_CAPS_VERSION_V1,
            cap_bits: 0,
            state_bits: STATE_HOST_STAR_UNICAST,
            host_sig,
        };
        let enc = host_pkt.encode().unwrap();
        let dec = StreamPacket::decode(&enc).unwrap();
        assert_eq!(dec, host_pkt);
        assert!(verify_peer_caps_relay(
            &host_pub,
            room,
            &sid,
            PEER_CAPS_ORIGIN_HOST,
            "",
            PEER_CAPS_VERSION_V1,
            0,
            STATE_HOST_STAR_UNICAST,
            &host_sig,
        )
        .is_ok());

        // Viewer-originated relay packet roundtrips and verifies.
        let viewer_sig = sign_peer_caps_relay(
            &seed,
            room,
            &sid,
            PEER_CAPS_ORIGIN_VIEWER,
            "alice",
            PEER_CAPS_VERSION_V1,
            0,
            STATE_VIEWER_AUDIO_ONLY,
        )
        .unwrap();
        let viewer_pkt = StreamPacket::PeerCapsRelay {
            session_id: sid,
            origin_role: PEER_CAPS_ORIGIN_VIEWER,
            origin_peer: "alice".into(),
            caps_version: PEER_CAPS_VERSION_V1,
            cap_bits: 0,
            state_bits: STATE_VIEWER_AUDIO_ONLY,
            host_sig: viewer_sig,
        };
        assert_eq!(
            StreamPacket::decode(&viewer_pkt.encode().unwrap()).unwrap(),
            viewer_pkt
        );

        // Tampering with origin_peer, state_bits, or room fails signature verification.
        assert!(verify_peer_caps_relay(
            &host_pub,
            room,
            &sid,
            PEER_CAPS_ORIGIN_VIEWER,
            "bob",
            PEER_CAPS_VERSION_V1,
            0,
            STATE_VIEWER_AUDIO_ONLY,
            &viewer_sig,
        )
        .is_err());
        assert!(verify_peer_caps_relay(
            &host_pub,
            room,
            &sid,
            PEER_CAPS_ORIGIN_HOST,
            "",
            PEER_CAPS_VERSION_V1,
            0,
            0,
            &host_sig,
        )
        .is_err());
        assert!(verify_peer_caps_relay(
            &host_pub,
            "other-room",
            &sid,
            PEER_CAPS_ORIGIN_HOST,
            "",
            PEER_CAPS_VERSION_V1,
            0,
            STATE_HOST_STAR_UNICAST,
            &host_sig,
        )
        .is_err());

        // Invalid role / origin combinations are rejected at encode and decode.
        assert!(sign_peer_caps_relay(
            &seed,
            room,
            &sid,
            PEER_CAPS_ORIGIN_HOST,
            "alice",
            PEER_CAPS_VERSION_V1,
            0,
            STATE_HOST_STAR_UNICAST,
        )
        .is_err());
        assert!(sign_peer_caps_relay(
            &seed,
            room,
            &sid,
            PEER_CAPS_ORIGIN_VIEWER,
            "",
            PEER_CAPS_VERSION_V1,
            0,
            STATE_VIEWER_AUDIO_ONLY,
        )
        .is_err());
        assert!(sign_peer_caps_relay(
            &seed,
            room,
            &sid,
            PEER_CAPS_ORIGIN_VIEWER,
            "Alice",
            PEER_CAPS_VERSION_V1,
            0,
            STATE_VIEWER_AUDIO_ONLY,
        )
        .is_err());
        assert!(
            sign_peer_caps_relay(&seed, room, &sid, 99, "alice", PEER_CAPS_VERSION_V1, 0, 0,)
                .is_err()
        );
    }

    #[test]
    fn star_unicast_per_peer_reachability_all_five_topologies() {
        let mut caps = PeerCapsRegistry::new();
        let mut sched = SwarmScheduler::new();
        let now = 1_000u64;
        // Host advertises star-unicast.
        caps.upsert("host", 0, STATE_HOST_STAR_UNICAST, now);

        // Topology 1: Host <-> A (slot 1) <-> B (slot 2), Host CANNOT reach B.
        sched.upsert_advert(1, "host", 1u16 << 2, 0, 0, 1_000, 0, now); // host reaches slot 2? Wait: use slot 5 for host
        let mut sched1 = SwarmScheduler::new();
        sched1.upsert_advert(5, "host", 1u16 << 1, 0, 0, 1_000, 0, now); // Host reaches A(1), NOT B(2)
        assert!(should_suppress_proactive_forward_to_target(
            &caps,
            &sched1,
            "host",
            Some(5),
            1,
            now,
            8_000
        ));
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched1,
            "host",
            Some(5),
            2,
            now,
            8_000
        ));

        // Topology 2: Host <-> A(1), Host <-> B(2), A <-> C(3), Host CANNOT reach C(3).
        let mut sched2 = SwarmScheduler::new();
        sched2.upsert_advert(5, "host", (1u16 << 1) | (1u16 << 2), 0, 0, 1_000, 0, now);
        assert!(should_suppress_proactive_forward_to_target(
            &caps,
            &sched2,
            "host",
            Some(5),
            1,
            now,
            8_000
        ));
        assert!(should_suppress_proactive_forward_to_target(
            &caps,
            &sched2,
            "host",
            Some(5),
            2,
            now,
            8_000
        ));
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched2,
            "host",
            Some(5),
            3,
            now,
            8_000
        ));

        // Topology 3: Host initially reaches A(1) & B(2), then loses B(2) while A still reaches B(2).
        sched2.upsert_advert(5, "host", 1u16 << 1, 0, 0, 1_000, 0, now + 1_000);
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched2,
            "host",
            Some(5),
            2,
            now + 1_000,
            8_000
        ));

        // Topology 4: Host regains direct connectivity to B(2).
        sched2.upsert_advert(
            5,
            "host",
            (1u16 << 1) | (1u16 << 2),
            0,
            0,
            1_000,
            0,
            now + 2_000,
        );
        assert!(should_suppress_proactive_forward_to_target(
            &caps,
            &sched2,
            "host",
            Some(5),
            2,
            now + 2_000,
            8_000
        ));

        // Topology 5: Capability refresh dropped -> expires after TTL (never suppresses stale state).
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched2,
            "host",
            Some(5),
            2,
            now + 9_001,
            8_000
        ));
        // Also when Host SwarmAdvert is missing or stale -> never suppresses.
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched2,
            "host",
            None,
            2,
            now + 2_000,
            8_000
        ));
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched2,
            "host",
            Some(5),
            2,
            now + 10_500,
            8_000
        ));
        let _ = sched;
    }

    #[test]
    fn upload_probe_tracker_anti_replay_and_bounds() {
        let seed = [0x33u8; 32];
        let mut tr = UploadProbeTracker::new("viewer_a".into(), seed, 32).unwrap();
        let mut ids = Vec::new();
        for seq in 0..32u16 {
            ids.push(tr.register_sent(seq, 1_100).unwrap());
        }
        assert_eq!(tr.sent_pkts(), 32);
        assert_eq!(tr.sent_bytes(), 35_200);
        // Out-of-range seq rejected.
        assert!(tr.register_sent(32, 1_100).is_err());

        // 1. Single ACK claiming all 32 packets and 35,200 bytes counts as AT MOST 1 packet & 1,100 B.
        assert!(tr.record_ack("viewer_a", ids[0], 32, 35_200));
        assert_eq!(tr.acked_pkts(), 1);
        assert_eq!(tr.acked_bytes(), 1_100);
        assert!(!tr.is_complete());

        // 2. Duplicate ACK for same seq is rejected.
        assert!(!tr.record_ack("viewer_a", ids[0], 1, 1_100));
        assert_eq!(tr.acked_pkts(), 1);
        assert_eq!(tr.acked_bytes(), 1_100);

        // 3. Unknown / forged / replayed previous-probe probe_id rejected.
        let mut old_tr = UploadProbeTracker::new("viewer_a".into(), [0x44u8; 32], 32).unwrap();
        let old_id = old_tr.register_sent(0, 1_100).unwrap();
        assert!(!tr.record_ack("viewer_a", old_id, 1, 1_100));
        assert!(!tr.record_ack("viewer_a", 0xDEAD_BEEF, 1, 1_100));

        // 4. Forged byte count u32::MAX capped to sent_len (1,100 B).
        assert!(tr.record_ack("viewer_a", ids[1], 1, u32::MAX));
        assert_eq!(tr.acked_pkts(), 2);
        assert_eq!(tr.acked_bytes(), 2_200);

        // 5. ACK from unexpected peer rejected.
        assert!(!tr.record_ack("mallory", ids[2], 1, 1_100));
        assert_eq!(tr.acked_pkts(), 2);

        // 6. Zero pkts/bytes rejected.
        assert!(!tr.record_ack("viewer_a", ids[2], 0, 1_100));
        assert!(!tr.record_ack("viewer_a", ids[2], 1, 0));

        // 7. Legitimate partial reception completes accurately.
        for id in &ids[2..16] {
            assert!(tr.record_ack("viewer_a", *id, 1, 1_100));
        }
        assert_eq!(tr.acked_pkts(), 16);
        assert_eq!(tr.acked_bytes(), 17_600);
        assert!(!tr.is_complete());

        // 8. Integer-boundary elapsed_ms respects min floor and caps u64::MAX.
        assert_eq!(UploadProbeTracker::effective_elapsed_ms(0, 50), 50);
        assert_eq!(UploadProbeTracker::effective_elapsed_ms(12, 50), 50);
        assert_eq!(UploadProbeTracker::effective_elapsed_ms(900, 50), 900);
        assert_eq!(
            UploadProbeTracker::effective_elapsed_ms(u64::MAX, 50),
            u32::MAX
        );
    }

    #[test]
    fn ledbat_burst_cap_allows_two_full_wire_blocks_ipv4_and_ipv6_with_voice_reserve() {
        let cost_v4 = wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, STREAM_IPV4_UDP_OVERHEAD_BYTES);
        let cost_v6 = wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, STREAM_IPV6_UDP_OVERHEAD_BYTES);
        assert_eq!(cost_v4, 1_187);
        assert_eq!(cost_v6, 1_207);

        let mut coord = HostUplinkCoordinator::new(STREAM_MIN_BITRATE_KBPS);
        coord.set_voice_active(true);
        coord.set_peer_ip_udp_overhead("v4_peer", 0, STREAM_IPV4_UDP_OVERHEAD_BYTES);
        coord.set_peer_ip_udp_overhead("v6_peer", 0, STREAM_IPV6_UDP_OVERHEAD_BYTES);

        // IPv4 pacer starts with 2 * 1,187 = 2,374 B -> allows 2 immediate full wire blocks.
        assert!(coord.try_consume_send("v4_peer", 0, cost_v4));
        assert!(coord.try_consume_send("v4_peer", 0, cost_v4));
        assert!(!coord.try_consume_send("v4_peer", 0, cost_v4));

        // After full idle refill, IPv6 burst cap reaches 2 * 1,207 = 2,414 B -> allows 2 full blocks.
        let _ = coord.try_consume_send("v6_peer", 500, 1);
        let mut v6_burst = 0usize;
        for _ in 0..3 {
            if coord.try_consume_send("v6_peer", 1_000, cost_v6) {
                v6_burst += 1;
            }
        }
        assert_eq!(
            v6_burst, 2,
            "IPv6 burst floor must permit 2 full 1,207 B wire blocks"
        );
    }

    #[test]
    fn slot_renumber_invalidates_cached_reachability_masks_and_fails_open() {
        let mut caps = PeerCapsRegistry::new();
        let mut sched = SwarmScheduler::new();
        let now = 1_000u64;
        caps.upsert("host", 0, STATE_HOST_STAR_UNICAST, now);

        // Initial mapping: host=5, alice=1 (reachable), bob=2 (unreachable).
        sched.upsert_advert(5, "host", 1u16 << 1, 0, 0, 1_000, 0, now);
        assert!(should_suppress_proactive_forward_to_target(
            &caps,
            &sched,
            "host",
            Some(5),
            1,
            now,
            8_000
        ));
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched,
            "host",
            Some(5),
            2,
            now,
            8_000
        ));

        // 1. Peer joins and shifts existing slots (e.g. aaa -> 1, alice -> 2, bob -> 3).
        // Topology change clears cached reachability masks immediately -> MUST fail open for all slots.
        sched.clear_all_reachability_masks();
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched,
            "host",
            Some(5),
            1,
            now + 50,
            8_000
        ));
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched,
            "host",
            Some(5),
            2,
            now + 50,
            8_000
        ));
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched,
            "host",
            Some(5),
            3,
            now + 50,
            8_000
        ));

        // 2. Fresh Host advert arrives under new mapping: host reaches alice(2), NOT aaa(1) or bob(3).
        sched.upsert_advert(5, "host", 1u16 << 2, 0, 0, 1_000, 0, now + 100);
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched,
            "host",
            Some(5),
            1,
            now + 100,
            8_000
        ));
        assert!(should_suppress_proactive_forward_to_target(
            &caps,
            &sched,
            "host",
            Some(5),
            2,
            now + 100,
            8_000
        ));
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched,
            "host",
            Some(5),
            3,
            now + 100,
            8_000
        ));

        // 3. Peer leaves and shifts slots again -> cleared again, fails open until fresh advert.
        sched.clear_all_reachability_masks();
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched,
            "host",
            Some(5),
            2,
            now + 200,
            8_000
        ));

        // 4. Repeated topology changes during active stream always fail open when stale.
        for step in 0..5u64 {
            sched.upsert_advert(5, "host", 1u16 << 1, 0, 0, 1_000, 0, now + 300 + step * 10);
            assert!(should_suppress_proactive_forward_to_target(
                &caps,
                &sched,
                "host",
                Some(5),
                1,
                now + 300 + step * 10,
                8_000
            ));
            sched.clear_all_reachability_masks();
            assert!(!should_suppress_proactive_forward_to_target(
                &caps,
                &sched,
                "host",
                Some(5),
                1,
                now + 305 + step * 10,
                8_000
            ));
        }

        // 5. Advert arriving before topology update (host_slot=None) never suppresses.
        assert!(!should_suppress_proactive_forward_to_target(
            &caps,
            &sched,
            "host",
            None,
            1,
            now + 400,
            8_000
        ));
    }

    #[test]
    fn ledbat_initial_burst_ipv4_ipv6_pre_pong_and_voice_reserve() {
        let cost_v4 = wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, STREAM_IPV4_UDP_OVERHEAD_BYTES);
        let cost_v6 = wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, STREAM_IPV6_UDP_OVERHEAD_BYTES);
        assert_eq!(cost_v4, 1_187);
        assert_eq!(cost_v6, 1_207);

        let mut coord = HostUplinkCoordinator::new(STREAM_MIN_BITRATE_KBPS);
        coord.set_voice_active(true);

        // IPv4: 2 full blocks immediately available at t=0 (2,374 B exact).
        assert!(coord.try_consume_send_with_overhead(
            "v4",
            0,
            cost_v4,
            STREAM_IPV4_UDP_OVERHEAD_BYTES
        ));
        assert!(coord.try_consume_send_with_overhead(
            "v4",
            0,
            cost_v4,
            STREAM_IPV4_UDP_OVERHEAD_BYTES
        ));
        assert!(!coord.try_consume_send_with_overhead("v4", 0, 1, STREAM_IPV4_UDP_OVERHEAD_BYTES));
        assert_eq!(coord.ensure_peer("v4", 0).tokens_bytes(), 0.0);

        // IPv6 BEFORE first DelayPong: 2 full blocks immediately available at t=0 (2,414 B exact).
        assert!(coord.try_consume_send_with_overhead(
            "v6_pre_pong",
            0,
            cost_v6,
            STREAM_IPV6_UDP_OVERHEAD_BYTES
        ));
        assert!(coord.try_consume_send_with_overhead(
            "v6_pre_pong",
            0,
            cost_v6,
            STREAM_IPV6_UDP_OVERHEAD_BYTES
        ));
        assert!(!coord.try_consume_send_with_overhead(
            "v6_pre_pong",
            0,
            1,
            STREAM_IPV6_UDP_OVERHEAD_BYTES
        ));
        assert_eq!(coord.ensure_peer("v6_pre_pong", 0).tokens_bytes(), 0.0);

        // Transition from default/unknown overhead (28 B) to IPv6 (48 B) reconciles +40 B bounded.
        let mut p_unk = PerPeerLedbatPacer::new(0, STREAM_MIN_BITRATE_KBPS);
        assert_eq!(p_unk.tokens_bytes(), 2_374.0);
        p_unk.set_ip_udp_overhead_bytes(STREAM_IPV6_UDP_OVERHEAD_BYTES);
        assert_eq!(p_unk.tokens_bytes(), 2_414.0);
        assert_eq!(
            p_unk.ip_udp_overhead_bytes(),
            STREAM_IPV6_UDP_OVERHEAD_BYTES
        );
        assert!(p_unk.try_consume(0, cost_v6, STREAM_MIN_BITRATE_KBPS));
        assert!(p_unk.try_consume(0, cost_v6, STREAM_MIN_BITRATE_KBPS));
        assert!(!p_unk.try_consume(0, 1, STREAM_MIN_BITRATE_KBPS));

        // Transition from IPv4 to IPv6 mid-stream adds at most 40 B delta capped at 2,414 B.
        let mut p_v4_to_v6 = PerPeerLedbatPacer::new_with_overhead(
            0,
            STREAM_MIN_BITRATE_KBPS,
            STREAM_IPV4_UDP_OVERHEAD_BYTES,
            true,
        );
        assert!(p_v4_to_v6.try_consume(0, cost_v4, STREAM_MIN_BITRATE_KBPS));
        assert_eq!(p_v4_to_v6.tokens_bytes(), 1_187.0);
        p_v4_to_v6.set_ip_udp_overhead_bytes(STREAM_IPV6_UDP_OVERHEAD_BYTES);
        assert_eq!(p_v4_to_v6.tokens_bytes(), 1_227.0); // +40 B exact delta
        assert!(p_v4_to_v6.try_consume(0, cost_v6, STREAM_MIN_BITRATE_KBPS));
        assert_eq!(p_v4_to_v6.tokens_bytes(), 20.0);
    }

    #[test]
    fn peer_caps_registry_eviction_is_deterministic_and_preserves_active_peers() {
        let active: Vec<String> = (0..16).map(|i| format!("active_{i:02}")).collect();
        let mut reg = PeerCapsRegistry::new();
        for p in &active {
            reg.upsert_with_active(p, 0, STATE_VIEWER_AUDIO_ONLY, 1_000, &active);
        }
        // Fill remaining 16 slots with inactive peers at identical timestamp 1_000.
        for i in 0..16 {
            reg.upsert_with_active(
                &format!("stale_{i:02}"),
                0,
                STATE_VIEWER_AUDIO_ONLY,
                1_000,
                &active,
            );
        }
        assert_eq!(reg.entries.len(), MAX_PEER_CAPS_REGISTRY_ENTRIES);

        // Insert 2 new peers beyond cap at newer timestamp: must deterministically evict stale_00 then stale_01 (never active_*).
        reg.upsert_with_active("new_00", 0, STATE_VIEWER_AUDIO_ONLY, 1_001, &active);
        reg.upsert_with_active("new_01", 0, STATE_VIEWER_AUDIO_ONLY, 1_002, &active);
        assert!(!reg.entries.contains_key("stale_00"));
        assert!(!reg.entries.contains_key("stale_01"));
        assert!(reg.entries.contains_key("stale_02"));
        for p in &active {
            assert!(
                reg.is_audio_only(p, 1_000, 8_000),
                "active peer {p} must not be evicted"
            );
        }

        // Remove and re-register clears old state cleanly.
        reg.remove("active_00");
        assert!(!reg.is_audio_only("active_00", 1_000, 8_000));
        reg.upsert_with_active("active_00", 0, 0, 1_001, &active);
        assert!(!reg.is_audio_only("active_00", 1_001, 8_000));

        // Deterministic across repeated identical runs (without active list: ties break by peer_key asc).
        let mut r1 = PeerCapsRegistry::new();
        let mut r2 = PeerCapsRegistry::new();
        for i in 0..MAX_PEER_CAPS_REGISTRY_ENTRIES {
            r1.upsert(&format!("peer_{i:02}"), 0, 0, 500);
            r2.upsert(
                &format!("peer_{:02}", MAX_PEER_CAPS_REGISTRY_ENTRIES - 1 - i),
                0,
                0,
                500,
            );
        }
        r1.upsert("overflow", 0, 0, 501);
        r2.upsert("overflow", 0, 0, 501);
        assert!(!r1.entries.contains_key("peer_00"));
        assert!(!r2.entries.contains_key("peer_00"));
        assert_eq!(r1.entries.len(), r2.entries.len());
    }

    #[test]
    fn same_epoch_abr_splice_replaces_stale_meta_after_total_blocks_mismatch() {
        let sid = [0xD4u8; 16];
        let old_seg = vec![0x11u8; 291 * STREAM_BLOCK_PAYLOAD_BYTES];
        let new_seg: Vec<u8> = (0..43 * STREAM_BLOCK_PAYLOAD_BYTES)
            .map(|i| ((i * 37 + 9) & 0xFF) as u8)
            .collect();
        let old_sha = sha256_bytes(&old_seg);
        let new_sha = sha256_bytes(&new_seg);

        let mut asm = StreamSegmentAssembler::new("room-splice".into(), sid, 1, None);
        assert!(asm
            .accept_meta(
                &sid,
                1,
                1,
                old_seg.len() as u32,
                3000,
                291,
                old_sha,
                &[0u8; 64]
            )
            .unwrap());
        // Block 0 from old 291-block segment arrives.
        assert!(matches!(
            asm.insert_block(&sid, 1, 1, 0, 291, &old_seg[..STREAM_BLOCK_PAYLOAD_BYTES])
                .unwrap(),
            AssembleResult::Pending
        ));
        // ABR replaces seg=1 with new 43-block segment; block 1 arrives before new SegmentMeta -> mismatch error.
        assert_eq!(
            asm.insert_block(
                &sid,
                1,
                1,
                1,
                43,
                &new_seg[STREAM_BLOCK_PAYLOAD_BYTES..2 * STREAM_BLOCK_PAYLOAD_BYTES],
            ),
            Err("block_idx out of bounds")
        );
        // Host re-sends new SegmentMeta -> assembler drops stale 291-block buffer and completes 43-block segment.
        assert!(asm
            .accept_meta(
                &sid,
                1,
                1,
                new_seg.len() as u32,
                3000,
                43,
                new_sha,
                &[0u8; 64]
            )
            .unwrap());
        let mut completed = None;
        for b in 0..43u16 {
            let s = (b as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
            let e = s + STREAM_BLOCK_PAYLOAD_BYTES;
            if let AssembleResult::Complete { bytes, .. } =
                asm.insert_block(&sid, 1, 1, b, 43, &new_seg[s..e]).unwrap()
            {
                completed = Some(bytes);
            }
        }
        assert_eq!(completed.as_deref(), Some(new_seg.as_slice()));
    }

    #[test]
    fn ledbat_low_rate_gentle_backoff_prevents_sub_realtime_collapse() {
        // 1. At <= 300 kbps, a single packet loss backs off gently (0.90) instead of 0.80,
        // keeping pacing above the ~143 kbps real-time wire requirement for 80 kbps video.
        let mut p_low = PerPeerLedbatPacer::new(0, 220.0);
        p_low.on_packet_loss(100);
        assert!(
            (p_low.rate_kbps - 198.0).abs() < 0.01,
            "expected gentle 0.90 backoff at 220 kbps, got {}",
            p_low.rate_kbps
        );
        // Sustained congestion still drives rate down to STREAM_MIN_BITRATE_KBPS.
        for i in 1..=20 {
            p_low.on_packet_loss(100 + i * 250);
        }
        assert!(
            (p_low.rate_kbps - STREAM_MIN_BITRATE_KBPS).abs() < 0.01,
            "sustained loss must still reach min bitrate floor, got {}",
            p_low.rate_kbps
        );

        // 2. At <= 300 kbps, delay congestion backs off gently (0.92) instead of 0.85.
        let mut p_delay = PerPeerLedbatPacer::new(0, 220.0);
        assert!(!p_delay.on_rtt_sample(0, 80.0));
        let pre_delay_low = p_delay.rate_kbps;
        assert!(pre_delay_low <= 300.0);
        assert!(p_delay.on_rtt_sample(200, 200.0));
        assert!(
            (p_delay.rate_kbps - pre_delay_low * 0.92).abs() < 0.01,
            "expected gentle 0.92 delay backoff from {pre_delay_low}, got {}",
            p_delay.rate_kbps
        );

        // 3. Above 300 kbps, existing 0.80 loss and 0.85 delay backoffs remain unchanged.
        let mut p_hi = PerPeerLedbatPacer::new(0, 1_000.0);
        p_hi.on_packet_loss(100);
        assert!((p_hi.rate_kbps - 800.0).abs() < 0.01);
        assert!(!p_hi.on_rtt_sample(200, 80.0));
        let pre_delay_hi = p_hi.rate_kbps;
        assert!(p_hi.on_rtt_sample(400, 200.0));
        assert!((p_hi.rate_kbps - pre_delay_hi * 0.85).abs() < 0.01);
    }

    #[test]
    fn peer_caps_dynamic_durations_capability_roundtrip_and_fail_closed() {
        let mut reg = PeerCapsRegistry::new();
        // Missing peer fails closed.
        assert!(!reg.supports_dynamic_durations("alice", 1_000, 8_000));
        assert!(!reg.all_support_dynamic_durations(&[], 1_000, 8_000));
        // Old viewer (cap_bits == 0) fails closed.
        reg.upsert("old_v", 0, STATE_VIEWER_AUDIO_ONLY, 1_000);
        assert!(!reg.supports_dynamic_durations("old_v", 1_500, 8_000));
        // New viewer advertising CAP_VIEWER_DYNAMIC_DURATIONS passes until stale.
        reg.upsert("new_v", CAP_VIEWER_DYNAMIC_DURATIONS, 0, 1_000);
        assert!(reg.supports_dynamic_durations("new_v", 9_000, 8_000));
        assert!(!reg.supports_dynamic_durations("new_v", 9_001, 8_000));
        assert!(reg.all_support_dynamic_durations(&["new_v".to_string()], 2_000, 8_000));
        assert!(!reg.all_support_dynamic_durations(
            &["new_v".to_string(), "old_v".to_string()],
            2_000,
            8_000
        ));
        // Wire encode/decode round-trip preserves cap_bits without altering PEER_CAPS_VERSION_V1.
        let pkt = StreamPacket::PeerCaps {
            session_id: [0x42; 16],
            caps_version: PEER_CAPS_VERSION_V1,
            cap_bits: CAP_VIEWER_DYNAMIC_DURATIONS,
            state_bits: STATE_VIEWER_AUDIO_ONLY,
        };
        let encoded = pkt.encode().unwrap();
        let decoded = StreamPacket::decode(&encoded).unwrap();
        assert_eq!(decoded, pkt);
    }

    #[test]
    fn o16b_cap_viewer_av1_registry_and_wire_roundtrip() {
        let mut reg = PeerCapsRegistry::new();
        let peers_a = vec!["va".to_string()];
        let peers_ab = vec!["va".to_string(), "vb".to_string()];

        // Unknown / empty fail closed.
        assert!(!reg.supports_av1("va", 1_000, 8_000));
        assert!(!reg.all_support_av1(&[], 1_000, 8_000));
        assert!(!reg.all_support_av1(&peers_a, 1_000, 8_000));

        // Legacy client (cap_bits == 0) and O7-only client (DYNAMIC_DURATIONS only) fail closed for AV1.
        reg.upsert("va", 0, 0, 1_000);
        assert!(!reg.supports_av1("va", 1_000, 8_000));
        reg.upsert("va", CAP_VIEWER_DYNAMIC_DURATIONS, 0, 1_000);
        assert!(reg.supports_dynamic_durations("va", 1_000, 8_000));
        assert!(!reg.supports_av1("va", 1_000, 8_000));

        // AV1-capable client passes independently of DYNAMIC_DURATIONS.
        reg.upsert("va", CAP_VIEWER_AV1, 0, 1_000);
        assert!(reg.supports_av1("va", 1_000, 8_000));
        assert!(!reg.supports_dynamic_durations("va", 1_000, 8_000));
        assert!(reg.all_support_av1(&peers_a, 9_000, 8_000));
        assert!(!reg.all_support_av1(&peers_a, 9_001, 8_000)); // stale fails closed

        // Mixed peers fail closed until BOTH advertise CAP_VIEWER_AV1.
        reg.upsert("vb", CAP_VIEWER_DYNAMIC_DURATIONS, 0, 2_000);
        assert!(!reg.all_support_av1(&peers_ab, 2_000, 8_000));
        reg.upsert(
            "vb",
            CAP_VIEWER_DYNAMIC_DURATIONS | CAP_VIEWER_AV1,
            0,
            2_000,
        );
        assert!(reg.all_support_av1(&peers_ab, 2_000, 8_000));
        assert!(reg.supports_dynamic_durations("vb", 2_000, 8_000));

        // Capability withdrawal immediately flips to false.
        reg.upsert("vb", CAP_VIEWER_DYNAMIC_DURATIONS, 0, 2_500);
        assert!(!reg.all_support_av1(&peers_ab, 2_500, 8_000));

        // Wire round-trip preserves both bits under PEER_CAPS_VERSION_V1.
        let pkt = StreamPacket::PeerCaps {
            session_id: [0x22u8; 16],
            caps_version: PEER_CAPS_VERSION_V1,
            cap_bits: CAP_VIEWER_DYNAMIC_DURATIONS | CAP_VIEWER_AV1,
            state_bits: 0,
        };
        let encoded = pkt.encode().unwrap();
        let decoded = StreamPacket::decode(&encoded).unwrap();
        assert_eq!(decoded, pkt);
    }

    #[test]
    fn o13_should_emit_direct_swarm_advert_throttles_only_steady_single_peer() {
        // 0. Invariant: steady-state advert interval must stay strictly below stale-peer demotion TTL.
        const {
            assert!(
                DIRECT_SWARM_ADVERT_INTERVAL_MS < MIRROR_DISCONNECT_DEMOTE_MS,
                "DIRECT_SWARM_ADVERT_INTERVAL_MS must be < MIRROR_DISCONNECT_DEMOTE_MS"
            );
        }
        // 1. First advert is always immediate.
        assert!(should_emit_direct_swarm_advert(
            None, 0, 1, false, true, 1, 0x05
        ));
        // 2. Single direct peer after init is throttled inside 2000ms window.
        let prev = Some((1_000, 1, 0x05));
        assert!(!should_emit_direct_swarm_advert(
            prev, 1_000, 1, false, true, 1, 0x05
        ));
        assert!(!should_emit_direct_swarm_advert(
            prev, 2_999, 1, false, true, 1, 0x05
        ));
        // 3. Becomes eligible at exact 2000ms boundary and beyond.
        assert!(should_emit_direct_swarm_advert(
            prev, 3_000, 1, false, true, 1, 0x05
        ));
        assert!(should_emit_direct_swarm_advert(
            prev, 4_000, 1, false, true, 1, 0x05
        ));
        // 4. !has_init bypasses throttling (O10 recovery preserved).
        assert!(should_emit_direct_swarm_advert(
            prev, 1_500, 1, false, false, 1, 0x05
        ));
        // 5. Epoch bump bypasses throttling.
        assert!(should_emit_direct_swarm_advert(
            prev, 1_500, 1, false, true, 2, 0x05
        ));
        // 6. Flags change (e.g. HAS_INIT / FEC / data_mode) bypasses throttling.
        assert!(should_emit_direct_swarm_advert(
            prev, 1_500, 1, false, true, 1, 0x07
        ));
        // 7. Multiple direct peers bypass throttling.
        assert!(should_emit_direct_swarm_advert(
            prev, 1_500, 2, false, true, 1, 0x05
        ));
        // 8. Relay routes bypass Host throttling.
        assert!(should_emit_direct_swarm_advert(
            prev, 1_500, 1, true, true, 1, 0x05
        ));
        // 9. Recovery -> steady state transition emits on has_init flip then throttles.
        let rec = Some((1_000, 1, 0x01));
        assert!(should_emit_direct_swarm_advert(
            rec, 1_200, 1, false, true, 1, 0x05
        ));
        let steady = Some((1_200, 1, 0x05));
        assert!(!should_emit_direct_swarm_advert(
            steady, 2_200, 1, false, true, 1, 0x05
        ));
        assert!(should_emit_direct_swarm_advert(
            steady, 3_200, 1, false, true, 1, 0x05
        ));
        // 10. Clock regression saturates safely without panicking or emitting spuriously.
        assert!(!should_emit_direct_swarm_advert(
            Some((5_000, 1, 0x05)),
            4_000,
            1,
            false,
            true,
            1,
            0x05
        ));
    }
}
