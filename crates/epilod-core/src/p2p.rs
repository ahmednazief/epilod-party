use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    ChaCha20Poly1305, Nonce,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, VecDeque};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV4, SocketAddrV6};
use x25519_dalek::{PublicKey, StaticSecret};

pub const EP2_CHAT_PREFIX: &str = "~EP2:";
pub const EP2_V2_BEACON_PREFIX: &str = "~EP2:V2:";
pub const EP2_AVATAR_PREFIX: &str = "~EP2:AV:";
pub const EP2_VOICE_STATE_PREFIX: &str = "~EP2:VS:";
pub const MAX_EP2_VOICE_STATE_CHARS: usize = 240;
pub const EP_REACTION_CHAT_PREFIX: &str = "~EPR:";
pub const EP_RATING_CHAT_PREFIX: &str = "~EPV:";
pub const EP_CHAT_TEXT_PREFIX: &str = "~EPT:";
pub const EP_CHAT_REACT_PREFIX: &str = "~EPCR:";
pub const EP_CHAT_SEEN_PREFIX: &str = "~EPCS:";
pub const EP_POLL_CREATE_PREFIX: &str = "~EPP:";
pub const EP_POLL_VOTE_PREFIX: &str = "~EPQ:";
pub const EP_POLL_ADD_OPTION_PREFIX: &str = "~EPO:";
pub const MAX_POLL_OPTIONS: usize = 8;
pub const EP_ROOM_NAME_PREFIX: &str = "~EPN:";
pub const EP_BRB_PREFIX: &str = "~EPB:";
pub const EP_HIGHLIGHT_PREFIX: &str = "~EPH:";
pub const MAX_CHAT_IMAGE_BYTES: usize = 200 * 1024;
pub const MAX_CHAT_IMAGE_CAPTION_CHARS: usize = 220;
pub const MAX_CHAT_BEACON_CHARS: usize = 144;
pub const MAX_CHAT_REACTION_CHARS: usize = 144;
pub const MAX_CHAT_FALLBACK_LINE_CHARS: usize = 144;
pub const MAX_CHAT_MESSAGE_CHARS: usize = 500;
pub const MAX_ROOM_NAME_CHARS: usize = 40;
pub const MAX_CHAT_ID_LEN: usize = 24;
pub const MAX_EPT_CHUNKS: usize = 24;
pub const MAX_P2P_DATAGRAM_BYTES: usize = 1024;
pub const MAX_VOICE_OPUS_BYTES: usize = 400;
pub const VOICE_FLAG_END_OF_TALK: u8 = 0b0000_0001;
pub const VOICE_FLAG_RELAYED: u8 = 0b0000_0010;
pub const MAX_REACTION_EMOJI_BYTES: usize = 48;
pub const MAX_REACTION_BURST_COUNT: u8 = 25;
pub const P2P_CHUNK_PAYLOAD_BYTES: usize = 920;
pub const MAX_RELIABLE_CHUNKS: u16 = 1024;
pub const MAX_RELIABLE_MSG_BYTES: usize = 512 * 1024;
pub const MAX_SHARED_SUBTITLE_BYTES: usize = 384 * 1024;
pub const MAX_SHARED_SUBTITLE_NAME_CHARS: usize = 120;
pub const STUN_SERVERS: [&str; 4] = [
    "stun.l.google.com:19302",
    "stun.cloudflare.com:3478",
    "stun1.l.google.com:19302",
    "stun.stunprotocol.org:3478",
];
pub const SSDP_MULTICAST_ADDR: &str = "239.255.255.250:1900";
pub const NATPMP_PCP_PORT: u16 = 5351;

const B64_URL_ALPHA: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

pub fn encode_base64_url(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_URL_ALPHA[((triple >> 18) & 0x3F) as usize] as char);
        out.push(B64_URL_ALPHA[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() >= 2 {
            out.push(B64_URL_ALPHA[((triple >> 6) & 0x3F) as usize] as char);
        }
        if chunk.len() == 3 {
            out.push(B64_URL_ALPHA[(triple & 0x3F) as usize] as char);
        }
    }
    out
}

pub fn decode_base64_url(input: &str) -> Option<Vec<u8>> {
    let s = input.trim().trim_end_matches('=');
    if s.is_empty() || s.len() % 4 == 1 {
        return None;
    }
    let decode_char = |c: u8| -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a' + 26) as u32),
            b'0'..=b'9' => Some((c - b'0' + 52) as u32),
            b'-' => Some(62),
            b'_' => Some(63),
            _ => None,
        }
    };
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity((bytes.len() * 3) / 4);
    let mut i = 0;
    while i + 4 <= bytes.len() {
        let a = decode_char(bytes[i])?;
        let b = decode_char(bytes[i + 1])?;
        let c = decode_char(bytes[i + 2])?;
        let d = decode_char(bytes[i + 3])?;
        let triple = (a << 18) | (b << 12) | (c << 6) | d;
        out.push(((triple >> 16) & 0xFF) as u8);
        out.push(((triple >> 8) & 0xFF) as u8);
        out.push((triple & 0xFF) as u8);
        i += 4;
    }
    let rem = bytes.len() - i;
    if rem == 2 {
        let a = decode_char(bytes[i])?;
        let b = decode_char(bytes[i + 1])?;
        out.push((((a << 18) | (b << 12)) >> 16) as u8);
    } else if rem == 3 {
        let a = decode_char(bytes[i])?;
        let b = decode_char(bytes[i + 1])?;
        let c = decode_char(bytes[i + 2])?;
        let triple = (a << 18) | (b << 12) | (c << 6);
        out.push(((triple >> 16) & 0xFF) as u8);
        out.push(((triple >> 8) & 0xFF) as u8);
    }
    Some(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum P2pCandidateKind {
    Lan,
    Wan,
    Ipv6,
    TurnRelay,
}

/// Preferred path rank: IPv6 direct > LAN direct > mapped/STUN WAN > TURN relay.
pub fn candidate_priority(kind: P2pCandidateKind) -> u8 {
    match kind {
        P2pCandidateKind::Ipv6 => 3,
        P2pCandidateKind::Lan => 2,
        P2pCandidateKind::Wan => 1,
        P2pCandidateKind::TurnRelay => 0,
    }
}

pub fn infer_candidate_kind(addr: SocketAddr) -> P2pCandidateKind {
    match addr {
        SocketAddr::V6(_) => P2pCandidateKind::Ipv6,
        SocketAddr::V4(v4) => {
            let ip = v4.ip();
            if ip.is_private() || ip.is_loopback() || ip.is_link_local() {
                P2pCandidateKind::Lan
            } else {
                P2pCandidateKind::Wan
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P2pCandidate {
    pub kind: P2pCandidateKind,
    pub addr: SocketAddr,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct P2pBeacon {
    pub version: u8,
    pub nat_symmetric: bool,
    pub pubkey: [u8; 32],
    pub session_id: u32,
    pub candidates: Vec<P2pCandidate>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct P2pSignedBeaconV2 {
    pub beacon: P2pBeacon,
    pub issued_at_ms: u64,
    pub ed25519_pubkey: [u8; 32],
    pub signature: [u8; 64],
}

pub const BEACON_V2_MAX_CLOCK_SKEW_MS: u64 = 300_000;

fn beacon_v2_transcript(
    wire_room: &str,
    sender_username: &str,
    nat_symmetric: bool,
    x25519_pubkey: &[u8; 32],
    session_id: u32,
    issued_at_ms: u64,
    candidates: &[P2pCandidate],
) -> Vec<u8> {
    let mut msg = Vec::with_capacity(160);
    msg.extend_from_slice(b"epilod-p2p-beacon-v2:");
    msg.extend_from_slice(wire_room.trim().as_bytes());
    msg.push(b':');
    msg.extend_from_slice(sender_username.trim().to_ascii_lowercase().as_bytes());
    msg.push(b':');
    msg.push(2u8);
    msg.push(u8::from(nat_symmetric));
    msg.extend_from_slice(x25519_pubkey);
    msg.extend_from_slice(&session_id.to_be_bytes());
    msg.extend_from_slice(&issued_at_ms.to_be_bytes());
    let kept = candidates.len().min(4);
    msg.push(kept as u8);
    for &cand in candidates.iter().take(kept) {
        push_candidate_bytes(&mut msg, cand);
    }
    msg
}

pub fn encode_ep2_beacon_v2(
    beacon: &P2pBeacon,
    wire_room: &str,
    sender_username: &str,
    issued_at_ms: u64,
    ed25519_seed: &[u8; 32],
) -> String {
    let transcript = beacon_v2_transcript(
        wire_room,
        sender_username,
        beacon.nat_symmetric,
        &beacon.pubkey,
        beacon.session_id,
        issued_at_ms,
        &beacon.candidates,
    );
    let (ed25519_pubkey, signature) = crate::ed25519::ed25519_sign(ed25519_seed, &transcript);
    let mut raw = Vec::with_capacity(160);
    raw.push(2u8);
    raw.push(u8::from(beacon.nat_symmetric));
    raw.extend_from_slice(&beacon.pubkey);
    raw.extend_from_slice(&beacon.session_id.to_be_bytes());
    raw.extend_from_slice(&issued_at_ms.to_be_bytes());
    raw.extend_from_slice(&ed25519_pubkey);
    let kept = beacon.candidates.len().min(4);
    raw.push(kept as u8);
    for &cand in beacon.candidates.iter().take(kept) {
        push_candidate_bytes(&mut raw, cand);
    }
    raw.extend_from_slice(&signature);
    format!("{EP2_V2_BEACON_PREFIX}{}", encode_base64_url(&raw))
}

pub fn decode_and_verify_ep2_beacon_v2(
    message: &str,
    wire_room: &str,
    sender_username: &str,
    now_ms: u64,
    expected_ed25519_pubkey: Option<&[u8; 32]>,
    allow_loopback: bool,
) -> Result<P2pSignedBeaconV2, &'static str> {
    let payload = message
        .trim()
        .strip_prefix(EP2_V2_BEACON_PREFIX)
        .ok_or("Not an EP2 v2 beacon")?;
    let bytes = decode_base64_url(payload).ok_or("Invalid base64url in EP2 v2 beacon")?;
    // Minimum size: 1(ver) + 1(nat) + 32(x25519) + 4(sid) + 8(ts) + 32(ed_pk) + 1(cnt) + 64(sig) = 143
    if bytes.len() < 143 || bytes[0] != 2 {
        return Err("Invalid EP2 v2 beacon header or length");
    }
    let nat_symmetric = (bytes[1] & 1) != 0;
    let mut pubkey = [0u8; 32];
    pubkey.copy_from_slice(&bytes[2..34]);
    let session_id = u32::from_be_bytes(bytes[34..38].try_into().map_err(|_| "Bad session_id")?);
    let issued_at_ms = u64::from_be_bytes(bytes[38..46].try_into().map_err(|_| "Bad issued_at")?);
    let mut ed25519_pubkey = [0u8; 32];
    ed25519_pubkey.copy_from_slice(&bytes[46..78]);

    if let Some(expected) = expected_ed25519_pubkey {
        if &ed25519_pubkey != expected {
            return Err("Ed25519 identity key mismatch for participant");
        }
    }
    if issued_at_ms.abs_diff(now_ms) > BEACON_V2_MAX_CLOCK_SKEW_MS {
        return Err("EP2 v2 beacon timestamp outside freshness window");
    }

    let cand_count = bytes[78] as usize;
    if cand_count > 4 {
        return Err("Too many candidates in EP2 v2 beacon");
    }
    let mut pos = 79usize;
    let sig_start = bytes.len() - 64;
    let mut candidates = Vec::with_capacity(cand_count);
    for _ in 0..cand_count {
        if pos >= sig_start {
            return Err("Truncated candidate list in EP2 v2 beacon");
        }
        let tag = bytes[pos];
        pos += 1;
        match tag {
            1 | 2 | 4 => {
                if pos + 6 > sig_start {
                    return Err("Truncated IPv4 candidate");
                }
                let ip = Ipv4Addr::new(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
                let port = u16::from_be_bytes([bytes[pos + 4], bytes[pos + 5]]);
                pos += 6;
                if port > 0
                    && ((allow_loopback && ip.is_loopback()) || is_valid_beacon_v4(ip, tag == 1))
                {
                    candidates.push(P2pCandidate {
                        kind: match tag {
                            1 => P2pCandidateKind::Lan,
                            4 => P2pCandidateKind::TurnRelay,
                            _ => P2pCandidateKind::Wan,
                        },
                        addr: SocketAddr::V4(SocketAddrV4::new(ip, port)),
                    });
                }
            }
            3 => {
                if pos + 18 > sig_start {
                    return Err("Truncated IPv6 candidate");
                }
                let octets: [u8; 16] = bytes[pos..pos + 16]
                    .try_into()
                    .map_err(|_| "Bad IPv6 octets")?;
                let ip = Ipv6Addr::from(octets);
                let port = u16::from_be_bytes([bytes[pos + 16], bytes[pos + 17]]);
                pos += 18;
                if port > 0 && ((allow_loopback && ip.is_loopback()) || is_valid_beacon_v6(ip)) {
                    candidates.push(P2pCandidate {
                        kind: P2pCandidateKind::Ipv6,
                        addr: SocketAddr::V6(SocketAddrV6::new(ip, port, 0, 0)),
                    });
                }
            }
            _ => return Err("Unknown candidate tag in EP2 v2 beacon"),
        }
    }
    if pos != sig_start {
        return Err("Trailing bytes in EP2 v2 beacon");
    }
    let mut signature = [0u8; 64];
    signature.copy_from_slice(&bytes[sig_start..]);

    let transcript = beacon_v2_transcript(
        wire_room,
        sender_username,
        nat_symmetric,
        &pubkey,
        session_id,
        issued_at_ms,
        &candidates,
    );
    crate::ed25519::ed25519_verify(&ed25519_pubkey, &transcript, &signature)?;

    Ok(P2pSignedBeaconV2 {
        beacon: P2pBeacon {
            version: 2,
            nat_symmetric,
            pubkey,
            session_id,
            candidates,
        },
        issued_at_ms,
        ed25519_pubkey,
        signature,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct P2pSignedVoiceState {
    pub session_id: u32,
    pub voice_id: u8,
    pub epoch: u8,
    pub voice_gen: u32,
    pub in_voice: bool,
    pub muted: bool,
    pub deafened: bool,
    pub allow_relay_for_others: bool,
    pub allow_relayed_voice: bool,
    pub on_battery: bool,
    pub relay_cap: u8,
    pub est_upload_kbps: u16,
    pub issued_at_ms: u64,
    pub ed25519_pubkey: [u8; 32],
}

fn voice_state_transcript(wire_room: &str, sender_username: &str, body: &[u8]) -> Vec<u8> {
    let mut msg = Vec::with_capacity(96 + body.len());
    msg.extend_from_slice(b"epilod-p2p-voice-state-v1:");
    msg.extend_from_slice(wire_room.trim().as_bytes());
    msg.push(b':');
    msg.extend_from_slice(sender_username.trim().to_ascii_lowercase().as_bytes());
    msg.push(b':');
    msg.extend_from_slice(body);
    msg
}

#[allow(clippy::too_many_arguments)]
pub fn encode_ep2_voice_state(
    wire_room: &str,
    sender_username: &str,
    session_id: u32,
    voice_id: u8,
    epoch: u8,
    voice_gen: u32,
    in_voice: bool,
    muted: bool,
    deafened: bool,
    allow_relay_for_others: bool,
    allow_relayed_voice: bool,
    on_battery: bool,
    relay_cap: u8,
    est_upload_kbps: u32,
    issued_at_ms: u64,
    ed25519_seed: &[u8; 32],
) -> String {
    let flags = u8::from(in_voice)
        | (u8::from(muted) << 1)
        | (u8::from(deafened) << 2)
        | (u8::from(allow_relay_for_others) << 3)
        | (u8::from(allow_relayed_voice) << 4)
        | (u8::from(on_battery) << 5);
    let kbps = est_upload_kbps.min(u16::MAX as u32) as u16;
    let mut body = Vec::with_capacity(26);
    body.push(1u8); // version
    body.extend_from_slice(&session_id.to_be_bytes());
    body.push(voice_id);
    body.push(epoch);
    body.extend_from_slice(&voice_gen.to_be_bytes());
    body.push(flags);
    body.push(relay_cap);
    body.extend_from_slice(&kbps.to_be_bytes());
    body.extend_from_slice(&issued_at_ms.to_be_bytes());

    let transcript = voice_state_transcript(wire_room, sender_username, &body);
    let (ed25519_pubkey, signature) = crate::ed25519::ed25519_sign(ed25519_seed, &transcript);

    let mut raw = Vec::with_capacity(body.len() + 32 + 64);
    raw.extend_from_slice(&body);
    raw.extend_from_slice(&ed25519_pubkey);
    raw.extend_from_slice(&signature);
    format!("{EP2_VOICE_STATE_PREFIX}{}", encode_base64_url(&raw))
}

pub fn decode_and_verify_ep2_voice_state(
    message: &str,
    wire_room: &str,
    sender_username: &str,
    now_ms: u64,
    expected_ed25519_pubkey: Option<&[u8; 32]>,
) -> Result<P2pSignedVoiceState, &'static str> {
    let trimmed = message.trim();
    if trimmed.len() > MAX_EP2_VOICE_STATE_CHARS {
        return Err("EP2 voice state message exceeds size limit");
    }
    let payload = trimmed
        .strip_prefix(EP2_VOICE_STATE_PREFIX)
        .ok_or("Not an EP2 voice state message")?;
    let bytes = decode_base64_url(payload).ok_or("Invalid base64url in EP2 voice state")?;
    // 23 (body) + 32 (ed_pk) + 64 (sig) = 119 bytes exact
    if bytes.len() != 119 || bytes[0] != 1 {
        return Err("Invalid EP2 voice state header or length");
    }
    let session_id = u32::from_be_bytes(bytes[1..5].try_into().map_err(|_| "Bad session_id")?);
    let voice_id = bytes[5];
    let epoch = bytes[6];
    let voice_gen = u32::from_be_bytes(bytes[7..11].try_into().map_err(|_| "Bad voice_gen")?);
    let flags = bytes[11];
    let relay_cap = bytes[12];
    let est_upload_kbps = u16::from_be_bytes([bytes[13], bytes[14]]);
    let issued_at_ms = u64::from_be_bytes(bytes[15..23].try_into().map_err(|_| "Bad issued_at")?);
    let mut ed25519_pubkey = [0u8; 32];
    ed25519_pubkey.copy_from_slice(&bytes[23..55]);
    let mut signature = [0u8; 64];
    signature.copy_from_slice(&bytes[55..119]);

    if let Some(expected) = expected_ed25519_pubkey {
        if &ed25519_pubkey != expected {
            return Err("Ed25519 identity key mismatch for voice state");
        }
    }
    if issued_at_ms.abs_diff(now_ms) > BEACON_V2_MAX_CLOCK_SKEW_MS {
        return Err("EP2 voice state timestamp outside freshness window");
    }

    let transcript = voice_state_transcript(wire_room, sender_username, &bytes[..23]);
    crate::ed25519::ed25519_verify(&ed25519_pubkey, &transcript, &signature)?;

    Ok(P2pSignedVoiceState {
        session_id,
        voice_id,
        epoch,
        voice_gen,
        in_voice: (flags & 1) != 0,
        muted: (flags & (1 << 1)) != 0,
        deafened: (flags & (1 << 2)) != 0,
        allow_relay_for_others: (flags & (1 << 3)) != 0,
        allow_relayed_voice: (flags & (1 << 4)) != 0,
        on_battery: (flags & (1 << 5)) != 0,
        relay_cap,
        est_upload_kbps,
        issued_at_ms,
        ed25519_pubkey,
    })
}

fn push_candidate_bytes(out: &mut Vec<u8>, cand: P2pCandidate) {
    match cand.addr {
        SocketAddr::V4(v4) => {
            let tag = match cand.kind {
                P2pCandidateKind::Lan => 1u8,
                P2pCandidateKind::Wan | P2pCandidateKind::Ipv6 => 2u8,
                P2pCandidateKind::TurnRelay => 4u8,
            };
            out.push(tag);
            out.extend_from_slice(&v4.ip().octets());
            out.extend_from_slice(&v4.port().to_be_bytes());
        }
        SocketAddr::V6(v6) => {
            out.push(3u8);
            out.extend_from_slice(&v6.ip().octets());
            out.extend_from_slice(&v6.port().to_be_bytes());
        }
    }
}

pub fn encode_ep2_beacon(beacon: &P2pBeacon) -> String {
    let mut raw = Vec::with_capacity(96);
    raw.push(1u8);
    raw.push(u8::from(beacon.nat_symmetric));
    raw.extend_from_slice(&beacon.pubkey);
    raw.extend_from_slice(&beacon.session_id.to_be_bytes());

    // Keep within Syncplay's 150-char chat budget (`<= 144` chars) by prioritizing compact
    // candidates and dropping overflow IPv6 if many candidates exist.
    let count_idx = raw.len();
    raw.push(0u8);
    for (kept, &cand) in beacon.candidates.iter().take(4).enumerate() {
        let prev_len = raw.len();
        push_candidate_bytes(&mut raw, cand);
        raw[count_idx] = (kept + 1) as u8;
        let encoded_len = EP2_CHAT_PREFIX.len() + encode_base64_url(&raw).len();
        if encoded_len > MAX_CHAT_BEACON_CHARS {
            raw.truncate(prev_len);
            raw[count_idx] = kept as u8;
            break;
        }
    }

    format!("{EP2_CHAT_PREFIX}{}", encode_base64_url(&raw))
}

fn is_valid_beacon_v4(ip: Ipv4Addr, is_lan_tag: bool) -> bool {
    if ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
    {
        return false;
    }
    if is_lan_tag {
        ip.is_private()
    } else {
        !ip.is_private()
    }
}

fn is_valid_beacon_v6(ip: Ipv6Addr) -> bool {
    !ip.is_unspecified() && !ip.is_loopback() && !ip.is_multicast() && !ip.is_unicast_link_local()
}

pub fn decode_ep2_beacon(message: &str) -> Option<P2pBeacon> {
    decode_ep2_beacon_inner(message, false)
}

#[doc(hidden)]
pub fn decode_ep2_beacon_allow_loopback(message: &str) -> Option<P2pBeacon> {
    decode_ep2_beacon_inner(message, true)
}

fn decode_ep2_beacon_inner(message: &str, allow_loopback: bool) -> Option<P2pBeacon> {
    let payload = message.trim().strip_prefix(EP2_CHAT_PREFIX)?;
    let bytes = decode_base64_url(payload)?;
    if bytes.len() < 39 {
        return None;
    }
    let version = bytes[0];
    if version != 1 {
        return None;
    }
    let nat_symmetric = (bytes[1] & 1) != 0;
    let mut pubkey = [0u8; 32];
    pubkey.copy_from_slice(&bytes[2..34]);
    let session_id = u32::from_be_bytes(bytes[34..38].try_into().ok()?);
    let cand_count = bytes[38] as usize;
    let mut pos = 39usize;
    let mut candidates = Vec::with_capacity(cand_count.min(4));
    for _ in 0..cand_count.min(6) {
        if pos >= bytes.len() {
            return None;
        }
        let tag = bytes[pos];
        pos += 1;
        match tag {
            1 | 2 | 4 => {
                if pos + 6 > bytes.len() {
                    return None;
                }
                let ip = Ipv4Addr::new(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
                let port = u16::from_be_bytes([bytes[pos + 4], bytes[pos + 5]]);
                pos += 6;
                if port > 0
                    && ((allow_loopback && ip.is_loopback()) || is_valid_beacon_v4(ip, tag == 1))
                {
                    candidates.push(P2pCandidate {
                        kind: match tag {
                            1 => P2pCandidateKind::Lan,
                            4 => P2pCandidateKind::TurnRelay,
                            _ => P2pCandidateKind::Wan,
                        },
                        addr: SocketAddr::V4(SocketAddrV4::new(ip, port)),
                    });
                }
            }
            3 => {
                if pos + 18 > bytes.len() {
                    return None;
                }
                let octets: [u8; 16] = bytes[pos..pos + 16].try_into().ok()?;
                let ip = Ipv6Addr::from(octets);
                let port = u16::from_be_bytes([bytes[pos + 16], bytes[pos + 17]]);
                pos += 18;
                if port > 0 && ((allow_loopback && ip.is_loopback()) || is_valid_beacon_v6(ip)) {
                    candidates.push(P2pCandidate {
                        kind: P2pCandidateKind::Ipv6,
                        addr: SocketAddr::V6(SocketAddrV6::new(ip, port, 0, 0)),
                    });
                }
            }
            _ => return None,
        }
    }

    Some(P2pBeacon {
        version,
        nat_symmetric,
        pubkey,
        session_id,
        candidates,
    })
}

pub fn sanitize_reaction_emoji(raw: &str) -> Option<String> {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|&c| {
            !c.is_control()
                && !c.is_whitespace()
                && !matches!(
                    c,
                    '\u{00AD}'
                        | '\u{061C}'
                        | '\u{200B}'
                        | '\u{200C}'
                        | '\u{200E}'
                        | '\u{200F}'
                        | '\u{202A}'..='\u{202E}'
                        | '\u{2060}'
                        | '\u{2066}'..='\u{2069}'
                        | '\u{FEFF}'
                )
        })
        .collect();
    if clean.is_empty()
        || clean.len() > MAX_REACTION_EMOJI_BYTES
        || clean.is_ascii()
        || clean.starts_with('\u{200D}')
        || clean.ends_with('\u{200D}')
    {
        return None;
    }
    let has_invalid_ascii = clean.chars().any(|c| {
        c.is_ascii() && !(matches!(c, '0'..='9' | '*' | '#') && clean.contains('\u{20E3}'))
    });
    if has_invalid_ascii {
        return None;
    }
    Some(clean)
}

pub fn sanitize_avatar_id(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect()
}

pub fn encode_ep2_avatar(avatar_id: &str) -> Option<String> {
    let clean = sanitize_avatar_id(avatar_id);
    if clean.is_empty() {
        None
    } else {
        Some(format!("{EP2_AVATAR_PREFIX}{clean}"))
    }
}

pub fn decode_ep2_avatar(raw: &str) -> Option<String> {
    let body = raw.trim().strip_prefix(EP2_AVATAR_PREFIX)?;
    let clean = sanitize_avatar_id(body);
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReactionFallbackPacket {
    pub avatar_id: String,
    pub emoji: String,
    pub count: u8,
    pub seq: u32,
}

pub fn encode_epr_reaction(packet: &ReactionFallbackPacket) -> Option<String> {
    let emoji = sanitize_reaction_emoji(&packet.emoji)?;
    let avatar_id = sanitize_avatar_id(&packet.avatar_id);
    let avatar_bytes = avatar_id.as_bytes();
    let emoji_bytes = emoji.as_bytes();
    if avatar_bytes.len() > 24 || emoji_bytes.len() > MAX_REACTION_EMOJI_BYTES {
        return None;
    }
    let count = packet.count.clamp(1, MAX_REACTION_BURST_COUNT);
    let mut raw = Vec::with_capacity(8 + avatar_bytes.len() + emoji_bytes.len());
    raw.push(1u8);
    raw.push(count);
    raw.extend_from_slice(&packet.seq.to_be_bytes());
    raw.push(avatar_bytes.len() as u8);
    raw.extend_from_slice(avatar_bytes);
    raw.push(emoji_bytes.len() as u8);
    raw.extend_from_slice(emoji_bytes);
    let encoded = format!("{EP_REACTION_CHAT_PREFIX}{}", encode_base64_url(&raw));
    if encoded.len() > MAX_CHAT_REACTION_CHARS {
        return None;
    }
    Some(encoded)
}

#[derive(Debug, Clone, PartialEq)]
pub struct RatingVotePacket {
    pub key: String,
    pub score: f32,
    pub avatar_id: String,
    pub hearted: bool,
}

pub fn normalize_rating_score(raw: f32) -> Option<f32> {
    if !raw.is_finite() {
        return None;
    }
    let x2 = (raw * 2.0).round();
    if !(2.0..=20.0).contains(&x2) {
        return None;
    }
    Some(x2 * 0.5)
}

pub fn normalize_rating_vote_score(raw: f32) -> Option<f32> {
    if !raw.is_finite() {
        return None;
    }
    let x2 = (raw * 2.0).round();
    if x2 == 0.0 {
        return Some(0.0);
    }
    if !(2.0..=20.0).contains(&x2) {
        return None;
    }
    Some(x2 * 0.5)
}

pub fn sanitize_rating_key(raw: &str) -> Option<String> {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(48)
        .collect();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

pub fn encode_epv_rating(packet: &RatingVotePacket) -> Option<String> {
    let norm = normalize_rating_vote_score(packet.score)?;
    let x2 = (norm * 2.0).round() as u8;
    let key = sanitize_rating_key(&packet.key)?;
    let avatar_id = sanitize_avatar_id(&packet.avatar_id);
    let key_bytes = key.as_bytes();
    let avatar_bytes = avatar_id.as_bytes();
    if avatar_bytes.len() > 24 {
        return None;
    }
    let mut raw = Vec::with_capacity(4 + key_bytes.len() + avatar_bytes.len());
    if x2 == 0 {
        raw.push(if packet.hearted { 3u8 } else { 4u8 }); // 3: heart-only, 4: unheart-only
        raw.push(0u8);
    } else if packet.hearted {
        raw.push(3u8); // v3: score (2x) + hearted flag
        raw.push(x2);
    } else if x2.is_multiple_of(2) {
        raw.push(1u8); // v1: whole-number 1..=10 (backwards-compatible)
        raw.push(x2 / 2);
    } else {
        raw.push(2u8); // v2: half-point 1.5..=9.5 encoded as 2x (3..=19)
        raw.push(x2);
    }
    raw.push(key_bytes.len() as u8);
    raw.extend_from_slice(key_bytes);
    raw.push(avatar_bytes.len() as u8);
    raw.extend_from_slice(avatar_bytes);
    let encoded = format!("{EP_RATING_CHAT_PREFIX}{}", encode_base64_url(&raw));
    if encoded.len() > MAX_CHAT_REACTION_CHARS {
        return None;
    }
    Some(encoded)
}

pub fn decode_epv_rating(message: &str) -> Option<RatingVotePacket> {
    let payload = message.trim().strip_prefix(EP_RATING_CHAT_PREFIX)?;
    let bytes = decode_base64_url(payload)?;
    if bytes.len() < 5 {
        return None;
    }
    let (score, hearted) = match bytes[0] {
        1 => {
            let s = bytes[1];
            if !(1..=10).contains(&s) {
                return None;
            }
            (s as f32, false)
        }
        2 => {
            let x2 = bytes[1];
            if !(2..=20).contains(&x2) {
                return None;
            }
            ((x2 as f32) * 0.5, false)
        }
        3 => {
            let x2 = bytes[1];
            if x2 == 0 {
                (0.0, true)
            } else if (2..=20).contains(&x2) {
                ((x2 as f32) * 0.5, true)
            } else {
                return None;
            }
        }
        4 => {
            if bytes[1] != 0 {
                return None;
            }
            (0.0, false)
        }
        _ => return None,
    };
    let key_len = bytes[2] as usize;
    let mut pos = 3usize;
    if key_len == 0 || key_len > 48 || pos + key_len + 1 > bytes.len() {
        return None;
    }
    let key_raw = std::str::from_utf8(&bytes[pos..pos + key_len]).ok()?;
    let key = sanitize_rating_key(key_raw)?;
    pos += key_len;
    let avatar_len = bytes[pos] as usize;
    pos += 1;
    if avatar_len > 24 || pos + avatar_len != bytes.len() {
        return None;
    }
    let avatar_raw = std::str::from_utf8(&bytes[pos..]).ok()?;
    let avatar_id = sanitize_avatar_id(avatar_raw);
    Some(RatingVotePacket {
        key,
        score,
        avatar_id,
        hearted,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct RatingOutroHintPacket {
    pub key: String,
    pub start_secs: f32,
    pub end_secs: f32,
}

pub fn encode_epv_outro_hint(packet: &RatingOutroHintPacket) -> Option<String> {
    if !packet.start_secs.is_finite() || !(0.0..=86_400.0).contains(&packet.start_secs) {
        return None;
    }
    if !packet.end_secs.is_finite() || !(0.0..=86_400.0).contains(&packet.end_secs) {
        return None;
    }
    let key = sanitize_rating_key(&packet.key)?;
    let key_bytes = key.as_bytes();
    let start_tenths = (packet.start_secs * 10.0).round() as u32;
    let end_tenths = (packet.end_secs * 10.0).round() as u32;
    let mut raw = Vec::with_capacity(10 + key_bytes.len());
    raw.push(5u8); // v5: outro timing hint (shares ~EPV: prefix for silent filtering)
    raw.extend_from_slice(&start_tenths.to_be_bytes());
    raw.extend_from_slice(&end_tenths.to_be_bytes());
    raw.push(key_bytes.len() as u8);
    raw.extend_from_slice(key_bytes);
    let encoded = format!("{EP_RATING_CHAT_PREFIX}{}", encode_base64_url(&raw));
    if encoded.len() > MAX_CHAT_REACTION_CHARS {
        return None;
    }
    Some(encoded)
}

pub fn decode_epv_outro_hint(message: &str) -> Option<RatingOutroHintPacket> {
    let payload = message.trim().strip_prefix(EP_RATING_CHAT_PREFIX)?;
    let bytes = decode_base64_url(payload)?;
    if bytes.len() < 11 || bytes[0] != 5 {
        return None;
    }
    let start_tenths = u32::from_be_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]);
    let end_tenths = u32::from_be_bytes([bytes[5], bytes[6], bytes[7], bytes[8]]);
    if start_tenths > 864_000 || end_tenths > 864_000 {
        return None;
    }
    let key_len = bytes[9] as usize;
    if key_len == 0 || key_len > 48 || 10 + key_len != bytes.len() {
        return None;
    }
    let key_raw = std::str::from_utf8(&bytes[10..]).ok()?;
    let key = sanitize_rating_key(key_raw)?;
    Some(RatingOutroHintPacket {
        key,
        start_secs: (start_tenths as f32) / 10.0,
        end_secs: (end_tenths as f32) / 10.0,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PollCreatePacket {
    pub id: String,
    pub question: String,
    pub options: Vec<String>,
    pub ttl_secs: u16,
    pub allow_add_options: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PollVotePacket {
    pub poll_id: String,
    pub option_idx: u8, // 0..MAX_POLL_OPTIONS for option vote, 255 for close early
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PollAddOptionPacket {
    pub poll_id: String,
    pub text: String,
}

pub fn sanitize_poll_id(raw: &str) -> Option<String> {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

fn sanitize_poll_text(raw: &str, max_chars: usize) -> Option<String> {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control() || *c == ' ')
        .take(max_chars)
        .collect();
    let trimmed = clean.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

pub fn encode_epp_poll_create(packet: &PollCreatePacket) -> Option<String> {
    let id = sanitize_poll_id(&packet.id)?;
    let question = sanitize_poll_text(&packet.question, 80)?;
    if !(2..=4).contains(&packet.options.len()) {
        return None;
    }
    let mut clean_opts = Vec::with_capacity(packet.options.len());
    for opt in &packet.options {
        clean_opts.push(sanitize_poll_text(opt, 32)?);
    }
    let ttl = packet.ttl_secs.clamp(10, 120);
    let id_b = id.as_bytes();
    let q_b = question.as_bytes();
    if id_b.len() > 24 || q_b.len() > 240 {
        return None;
    }
    let mut raw = Vec::with_capacity(17 + q_b.len());
    // Emit v1 (no trailing flags byte) when allow_add_options is false for full backwards compatibility.
    let version = if packet.allow_add_options { 2u8 } else { 1u8 };
    raw.push(version);
    raw.extend_from_slice(&ttl.to_le_bytes());
    raw.push(id_b.len() as u8);
    raw.extend_from_slice(id_b);
    raw.push(q_b.len() as u8);
    raw.extend_from_slice(q_b);
    raw.push(clean_opts.len() as u8);
    for opt in &clean_opts {
        let ob = opt.as_bytes();
        if ob.len() > 128 {
            return None;
        }
        raw.push(ob.len() as u8);
        raw.extend_from_slice(ob);
    }
    if packet.allow_add_options {
        raw.push(0x01u8); // flags: bit 0 = allow_add_options
    }
    let encoded = format!("{EP_POLL_CREATE_PREFIX}{}", encode_base64_url(&raw));
    if encoded.len() > MAX_CHAT_MESSAGE_CHARS {
        return None;
    }
    Some(encoded)
}

pub fn decode_epp_poll_create(message: &str) -> Option<PollCreatePacket> {
    let payload = message.trim().strip_prefix(EP_POLL_CREATE_PREFIX)?;
    let bytes = decode_base64_url(payload)?;
    if bytes.len() < 8 || (bytes[0] != 1 && bytes[0] != 2) {
        return None;
    }
    let version = bytes[0];
    let ttl_secs = u16::from_le_bytes([bytes[1], bytes[2]]).clamp(10, 120);
    let mut pos = 3usize;
    let id_len = *bytes.get(pos)? as usize;
    pos += 1;
    if id_len == 0 || id_len > 24 || pos + id_len > bytes.len() {
        return None;
    }
    let id = sanitize_poll_id(std::str::from_utf8(&bytes[pos..pos + id_len]).ok()?)?;
    pos += id_len;
    let q_len = *bytes.get(pos)? as usize;
    pos += 1;
    if q_len == 0 || q_len > 240 || pos + q_len > bytes.len() {
        return None;
    }
    let question = sanitize_poll_text(std::str::from_utf8(&bytes[pos..pos + q_len]).ok()?, 80)?;
    pos += q_len;
    let opt_count = *bytes.get(pos)? as usize;
    pos += 1;
    if !(2..=4).contains(&opt_count) {
        return None;
    }
    let mut options = Vec::with_capacity(opt_count);
    for _ in 0..opt_count {
        let ob_len = *bytes.get(pos)? as usize;
        pos += 1;
        if ob_len == 0 || ob_len > 128 || pos + ob_len > bytes.len() {
            return None;
        }
        let opt = sanitize_poll_text(std::str::from_utf8(&bytes[pos..pos + ob_len]).ok()?, 32)?;
        options.push(opt);
        pos += ob_len;
    }
    let allow_add_options = if version == 2 {
        let flags = *bytes.get(pos)?;
        pos += 1;
        if pos != bytes.len() {
            return None;
        }
        (flags & 0x01) != 0
    } else {
        if pos != bytes.len() {
            return None;
        }
        false
    };
    Some(PollCreatePacket {
        id,
        question,
        options,
        ttl_secs,
        allow_add_options,
    })
}

pub fn encode_epq_poll_vote(packet: &PollVotePacket) -> Option<String> {
    let poll_id = sanitize_poll_id(&packet.poll_id)?;
    if packet.option_idx >= MAX_POLL_OPTIONS as u8 && packet.option_idx != 255 {
        return None;
    }
    let id_b = poll_id.as_bytes();
    let mut raw = Vec::with_capacity(3 + id_b.len());
    raw.push(1u8); // version
    raw.push(packet.option_idx);
    raw.push(id_b.len() as u8);
    raw.extend_from_slice(id_b);
    let encoded = format!("{EP_POLL_VOTE_PREFIX}{}", encode_base64_url(&raw));
    if encoded.len() > MAX_CHAT_REACTION_CHARS {
        return None;
    }
    Some(encoded)
}

pub fn decode_epq_poll_vote(message: &str) -> Option<PollVotePacket> {
    let payload = message.trim().strip_prefix(EP_POLL_VOTE_PREFIX)?;
    let bytes = decode_base64_url(payload)?;
    if bytes.len() < 4 || bytes[0] != 1 {
        return None;
    }
    let option_idx = bytes[1];
    if option_idx >= MAX_POLL_OPTIONS as u8 && option_idx != 255 {
        return None;
    }
    let id_len = bytes[2] as usize;
    if id_len == 0 || id_len > 24 || 3 + id_len != bytes.len() {
        return None;
    }
    let poll_id = sanitize_poll_id(std::str::from_utf8(&bytes[3..]).ok()?)?;
    Some(PollVotePacket {
        poll_id,
        option_idx,
    })
}

pub fn encode_epo_poll_add_option(packet: &PollAddOptionPacket) -> Option<String> {
    let poll_id = sanitize_poll_id(&packet.poll_id)?;
    let text = sanitize_poll_text(&packet.text, 32)?;
    let id_b = poll_id.as_bytes();
    let text_b = text.as_bytes();
    if id_b.len() > 24 || text_b.is_empty() || text_b.len() > 128 {
        return None;
    }
    let mut raw = Vec::with_capacity(3 + id_b.len() + text_b.len());
    raw.push(1u8); // version
    raw.push(id_b.len() as u8);
    raw.extend_from_slice(id_b);
    raw.push(text_b.len() as u8);
    raw.extend_from_slice(text_b);
    let encoded = format!("{EP_POLL_ADD_OPTION_PREFIX}{}", encode_base64_url(&raw));
    if encoded.len() > MAX_CHAT_MESSAGE_CHARS {
        return None;
    }
    Some(encoded)
}

pub fn decode_epo_poll_add_option(message: &str) -> Option<PollAddOptionPacket> {
    let payload = message.trim().strip_prefix(EP_POLL_ADD_OPTION_PREFIX)?;
    let bytes = decode_base64_url(payload)?;
    if bytes.len() < 4 || bytes[0] != 1 {
        return None;
    }
    let mut pos = 1usize;
    let id_len = *bytes.get(pos)? as usize;
    pos += 1;
    if id_len == 0 || id_len > 24 || pos + id_len > bytes.len() {
        return None;
    }
    let poll_id = sanitize_poll_id(std::str::from_utf8(&bytes[pos..pos + id_len]).ok()?)?;
    pos += id_len;
    let text_len = *bytes.get(pos)? as usize;
    pos += 1;
    if text_len == 0 || text_len > 128 || pos + text_len != bytes.len() {
        return None;
    }
    let text = sanitize_poll_text(std::str::from_utf8(&bytes[pos..pos + text_len]).ok()?, 32)?;
    Some(PollAddOptionPacket { poll_id, text })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrbPacket {
    pub active: bool,
    pub duration_secs: u16,
    pub countdown_secs: u8,
}

pub fn encode_epb_brb(packet: &BrbPacket) -> Option<String> {
    let dur = packet.duration_secs.clamp(0, 1800);
    let cd = packet.countdown_secs.min(10);
    let mut raw = Vec::with_capacity(5);
    raw.push(1u8);
    raw.push(if packet.active { 1 } else { 0 });
    raw.extend_from_slice(&dur.to_le_bytes());
    raw.push(cd);
    Some(format!("{EP_BRB_PREFIX}{}", encode_base64_url(&raw)))
}

pub fn decode_epb_brb(message: &str) -> Option<BrbPacket> {
    let payload = message.trim().strip_prefix(EP_BRB_PREFIX)?;
    let bytes = decode_base64_url(payload)?;
    if bytes.len() != 5 || bytes[0] != 1 {
        return None;
    }
    Some(BrbPacket {
        active: bytes[1] != 0,
        duration_secs: u16::from_le_bytes([bytes[2], bytes[3]]).clamp(0, 1800),
        countdown_secs: bytes[4].min(10),
    })
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightPacket {
    pub id: String,
    pub position_secs: f64,
    pub label: String,
}

pub fn encode_eph_highlight(packet: &HighlightPacket) -> Option<String> {
    let id = sanitize_poll_id(&packet.id)?;
    if !packet.position_secs.is_finite() || packet.position_secs < 0.0 {
        return None;
    }
    let pos_ms = (packet.position_secs * 1000.0)
        .round()
        .clamp(0.0, 86_400_000.0) as u32;
    let label = sanitize_poll_text(&packet.label, 48).unwrap_or_default();
    let id_b = id.as_bytes();
    let lbl_b = label.as_bytes();
    let mut raw = Vec::with_capacity(7 + id_b.len() + lbl_b.len());
    raw.push(1u8);
    raw.extend_from_slice(&pos_ms.to_le_bytes());
    raw.push(id_b.len() as u8);
    raw.extend_from_slice(id_b);
    raw.push(lbl_b.len() as u8);
    raw.extend_from_slice(lbl_b);
    let encoded = format!("{EP_HIGHLIGHT_PREFIX}{}", encode_base64_url(&raw));
    if encoded.len() > MAX_CHAT_REACTION_CHARS {
        return None;
    }
    Some(encoded)
}

pub fn decode_eph_highlight(message: &str) -> Option<HighlightPacket> {
    let payload = message.trim().strip_prefix(EP_HIGHLIGHT_PREFIX)?;
    let bytes = decode_base64_url(payload)?;
    if bytes.len() < 7 || bytes[0] != 1 {
        return None;
    }
    let pos_ms = u32::from_le_bytes(bytes[1..5].try_into().ok()?);
    let mut pos = 5usize;
    let id_len = *bytes.get(pos)? as usize;
    pos += 1;
    if id_len == 0 || id_len > 24 || pos + id_len > bytes.len() {
        return None;
    }
    let id = sanitize_poll_id(std::str::from_utf8(&bytes[pos..pos + id_len]).ok()?)?;
    pos += id_len;
    let lbl_len = *bytes.get(pos)? as usize;
    pos += 1;
    if lbl_len > 192 || pos + lbl_len != bytes.len() {
        return None;
    }
    let label = if lbl_len == 0 {
        String::new()
    } else {
        sanitize_poll_text(std::str::from_utf8(&bytes[pos..pos + lbl_len]).ok()?, 48)
            .unwrap_or_default()
    };
    Some(HighlightPacket {
        id,
        position_secs: f64::from(pos_ms) / 1000.0,
        label,
    })
}

pub fn decode_epr_reaction(message: &str) -> Option<ReactionFallbackPacket> {
    let payload = message.trim().strip_prefix(EP_REACTION_CHAT_PREFIX)?;
    let bytes = decode_base64_url(payload)?;
    if bytes.len() < 9 || bytes[0] != 1 {
        return None;
    }
    let count = bytes[1].clamp(1, MAX_REACTION_BURST_COUNT);
    let seq = u32::from_be_bytes(bytes[2..6].try_into().ok()?);
    let avatar_len = bytes[6] as usize;
    let mut pos = 7usize;
    if avatar_len > 24 || pos + avatar_len + 1 > bytes.len() {
        return None;
    }
    let avatar_raw = std::str::from_utf8(&bytes[pos..pos + avatar_len]).ok()?;
    let avatar_id = sanitize_avatar_id(avatar_raw);
    pos += avatar_len;
    let emoji_len = bytes[pos] as usize;
    pos += 1;
    if emoji_len == 0 || emoji_len > MAX_REACTION_EMOJI_BYTES || pos + emoji_len != bytes.len() {
        return None;
    }
    let emoji_raw = std::str::from_utf8(&bytes[pos..]).ok()?;
    let emoji = sanitize_reaction_emoji(emoji_raw)?;
    Some(ReactionFallbackPacket {
        avatar_id,
        emoji,
        count,
        seq,
    })
}

pub fn sanitize_chat_id(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(MAX_CHAT_ID_LEN)
        .collect()
}

/// Validates and normalizes an extension for room-shared text subtitles.
pub fn sanitize_shared_subtitle_ext(raw: &str) -> Option<&'static str> {
    let cleaned = raw.trim().trim_start_matches('.');
    if cleaned.eq_ignore_ascii_case("srt") {
        Some("srt")
    } else if cleaned.eq_ignore_ascii_case("vtt") {
        Some("vtt")
    } else if cleaned.eq_ignore_ascii_case("ass") {
        Some("ass")
    } else if cleaned.eq_ignore_ascii_case("ssa") {
        Some("ssa")
    } else {
        None
    }
}

/// Sanitizes a user-facing filename for a room-shared subtitle, stripping path components,
/// control characters, bidi overrides, and invalid Windows filename characters.
pub fn sanitize_shared_subtitle_name(raw: &str, fallback_ext: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let cleaned: String = base
        .chars()
        .filter(|&c| {
            !c.is_control()
                && !matches!(
                    c,
                    '<' | '>'
                        | ':'
                        | '"'
                        | '/'
                        | '\\'
                        | '|'
                        | '?'
                        | '*'
                        | '\u{00AD}'
                        | '\u{061C}'
                        | '\u{200B}'
                        | '\u{200E}'
                        | '\u{200F}'
                        | '\u{202A}'..='\u{202E}'
                        | '\u{2060}'
                        | '\u{2066}'..='\u{2069}'
                        | '\u{FEFF}'
                )
        })
        .take(MAX_SHARED_SUBTITLE_NAME_CHARS)
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        let ext = sanitize_shared_subtitle_ext(fallback_ext).unwrap_or("srt");
        format!("shared.{ext}")
    } else {
        trimmed.to_string()
    }
}

pub fn sanitize_chat_text(raw: &str) -> Option<String> {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(normalized.len().min(MAX_CHAT_MESSAGE_CHARS * 4));
    let mut consecutive_newlines = 0u8;
    let mut char_count = 0usize;

    for c in normalized.chars() {
        if c == '\n' {
            if consecutive_newlines < 2 {
                out.push('\n');
                consecutive_newlines += 1;
                char_count += 1;
            }
        } else if c.is_control()
            || matches!(
                c,
                '\u{00AD}'
                    | '\u{061C}'
                    | '\u{200B}'
                    | '\u{200E}'
                    | '\u{200F}'
                    | '\u{202A}'..='\u{202E}'
                    | '\u{2060}'
                    | '\u{2066}'..='\u{2069}'
                    | '\u{FEFF}'
            )
        {
            continue;
        } else {
            consecutive_newlines = 0;
            out.push(c);
            char_count += 1;
        }
        if char_count >= MAX_CHAT_MESSAGE_CHARS {
            break;
        }
    }

    let trimmed = out.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatFallbackPacket {
    pub msg_id: String,
    pub avatar_id: String,
    pub reply_to_id: Option<String>,
    pub text: String,
    pub is_edit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatReactFallbackPacket {
    pub msg_id: String,
    pub emoji: String,
}

pub fn encode_epcr_chat_react(packet: &ChatReactFallbackPacket) -> Option<String> {
    let msg_id = sanitize_chat_id(&packet.msg_id);
    let emoji = sanitize_reaction_emoji(&packet.emoji)?;
    if msg_id.is_empty() {
        return None;
    }
    let short_id: String = msg_id.chars().take(12).collect();
    let encoded = format!(
        "{EP_CHAT_REACT_PREFIX}{short_id}:{}",
        encode_base64_url(emoji.as_bytes())
    );
    if encoded.len() > MAX_CHAT_FALLBACK_LINE_CHARS {
        None
    } else {
        Some(encoded)
    }
}

pub fn decode_epcr_chat_react(message: &str) -> Option<ChatReactFallbackPacket> {
    let body = message.trim().strip_prefix(EP_CHAT_REACT_PREFIX)?;
    let (raw_id, b64_emoji) = body.split_once(':')?;
    let msg_id = sanitize_chat_id(raw_id);
    if msg_id.is_empty() {
        return None;
    }
    let bytes = decode_base64_url(b64_emoji)?;
    let raw_emoji = std::str::from_utf8(&bytes).ok()?;
    let emoji = sanitize_reaction_emoji(raw_emoji)?;
    Some(ChatReactFallbackPacket { msg_id, emoji })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatSeenFallbackPacket {
    pub last_msg_id: String,
}

pub fn encode_epcs_chat_seen(last_msg_id: &str) -> Option<String> {
    let msg_id = sanitize_chat_id(last_msg_id);
    if msg_id.is_empty() {
        return None;
    }
    let short_id: String = msg_id.chars().take(16).collect();
    let encoded = format!("{EP_CHAT_SEEN_PREFIX}{short_id}");
    if encoded.len() > MAX_CHAT_FALLBACK_LINE_CHARS {
        None
    } else {
        Some(encoded)
    }
}

pub fn decode_epcs_chat_seen(message: &str) -> Option<ChatSeenFallbackPacket> {
    let body = message.trim().strip_prefix(EP_CHAT_SEEN_PREFIX)?;
    let last_msg_id = sanitize_chat_id(body);
    if last_msg_id.is_empty() {
        return None;
    }
    Some(ChatSeenFallbackPacket { last_msg_id })
}

pub fn sanitize_room_name(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if matches!(ch, '\r' | '\n' | '\t') {
            out.push(' ');
        } else if !ch.is_control() {
            out.push(ch);
        }
    }
    out.trim().chars().take(MAX_ROOM_NAME_CHARS).collect()
}

pub fn encode_epn_room_name(raw_name: &str) -> String {
    let clean = sanitize_room_name(raw_name);
    let b64 = encode_base64_url(clean.as_bytes());
    format!("{EP_ROOM_NAME_PREFIX}1:{b64}")
}

pub fn decode_epn_room_name(message: &str) -> Option<String> {
    let body = message.trim().strip_prefix("~EPN:1:")?;
    if body.len() > 256 {
        return None;
    }
    if body.is_empty() {
        return Some(String::new());
    }
    let bytes = decode_base64_url(body)?;
    let decoded = std::str::from_utf8(&bytes).ok()?;
    Some(sanitize_room_name(decoded))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EptChatChunk {
    pub msg_id: String,
    pub idx: usize,
    pub total: usize,
    pub payload_part: String,
}

fn encode_ept_binary_payload(packet: &ChatFallbackPacket) -> Option<Vec<u8>> {
    let text = sanitize_chat_text(&packet.text)?;
    let avatar_id = sanitize_avatar_id(&packet.avatar_id);
    let reply_id = packet
        .reply_to_id
        .as_deref()
        .map(sanitize_chat_id)
        .filter(|s| !s.is_empty());

    let avatar_bytes = avatar_id.as_bytes();
    let reply_bytes = reply_id.as_deref().unwrap_or("").as_bytes();
    let text_bytes = text.as_bytes();
    if avatar_bytes.len() > 24 || reply_bytes.len() > MAX_CHAT_ID_LEN || text_bytes.len() > 2400 {
        return None;
    }

    let mut raw = Vec::with_capacity(5 + avatar_bytes.len() + reply_bytes.len() + text_bytes.len());
    raw.push(if packet.is_edit { 2u8 } else { 1u8 });
    raw.push(avatar_bytes.len() as u8);
    raw.extend_from_slice(avatar_bytes);
    raw.push(reply_bytes.len() as u8);
    raw.extend_from_slice(reply_bytes);
    raw.extend_from_slice(&(text_bytes.len() as u16).to_be_bytes());
    raw.extend_from_slice(text_bytes);
    Some(raw)
}

fn decode_ept_binary_payload(msg_id: String, bytes: &[u8]) -> Option<ChatFallbackPacket> {
    if bytes.len() < 5 || (bytes[0] != 1 && bytes[0] != 2) {
        return None;
    }
    let is_edit = bytes[0] == 2;
    let mut pos = 1usize;
    let avatar_len = bytes[pos] as usize;
    pos += 1;
    if avatar_len > 24 || pos + avatar_len + 1 > bytes.len() {
        return None;
    }
    let avatar_raw = std::str::from_utf8(&bytes[pos..pos + avatar_len]).ok()?;
    let avatar_id = sanitize_avatar_id(avatar_raw);
    pos += avatar_len;

    let reply_len = bytes[pos] as usize;
    pos += 1;
    if reply_len > MAX_CHAT_ID_LEN || pos + reply_len + 2 > bytes.len() {
        return None;
    }
    let reply_to_id = if reply_len > 0 {
        let raw_reply = std::str::from_utf8(&bytes[pos..pos + reply_len]).ok()?;
        let clean_reply = sanitize_chat_id(raw_reply);
        if clean_reply.is_empty() {
            None
        } else {
            Some(clean_reply)
        }
    } else {
        None
    };
    pos += reply_len;

    let text_len = u16::from_be_bytes(bytes[pos..pos + 2].try_into().ok()?) as usize;
    pos += 2;
    if text_len == 0 || text_len > 2400 || pos + text_len != bytes.len() {
        return None;
    }
    let text_raw = std::str::from_utf8(&bytes[pos..]).ok()?;
    let text = sanitize_chat_text(text_raw)?;

    Some(ChatFallbackPacket {
        msg_id,
        avatar_id,
        reply_to_id,
        text,
        is_edit,
    })
}

pub fn encode_ept_chat_chunks(packet: &ChatFallbackPacket) -> Option<Vec<String>> {
    let msg_id = sanitize_chat_id(&packet.msg_id);
    if msg_id.is_empty() {
        return None;
    }
    let short_id: String = msg_id.chars().take(12).collect();
    let raw = encode_ept_binary_payload(packet)?;
    let b64 = encode_base64_url(&raw);
    // Header `~EPT:<id>/<idx>/<total>:` is <= 5 + 12 + 1 + 2 + 1 + 2 + 1 = 24 bytes, leaving >= 120 chars.
    let max_part = MAX_CHAT_FALLBACK_LINE_CHARS.saturating_sub(24).max(64);
    let total = b64.len().div_ceil(max_part).max(1);
    if total > MAX_EPT_CHUNKS {
        return None;
    }
    let mut lines = Vec::with_capacity(total);
    for (idx, chunk) in b64.as_bytes().chunks(max_part).enumerate() {
        let part = std::str::from_utf8(chunk).ok()?;
        let line = format!("{EP_CHAT_TEXT_PREFIX}{short_id}/{}/{total}:{part}", idx + 1);
        if line.len() > MAX_CHAT_FALLBACK_LINE_CHARS {
            return None;
        }
        lines.push(line);
    }
    Some(lines)
}

pub fn decode_ept_chat_chunk(message: &str) -> Option<EptChatChunk> {
    let body = message.trim().strip_prefix(EP_CHAT_TEXT_PREFIX)?;
    let (header, payload_part) = body.split_once(':')?;
    let mut header_parts = header.split('/');
    let raw_id = header_parts.next()?;
    let idx_str = header_parts.next()?;
    let total_str = header_parts.next()?;
    if header_parts.next().is_some() {
        return None;
    }
    let msg_id = sanitize_chat_id(raw_id);
    if msg_id.is_empty() {
        return None;
    }
    let idx: usize = idx_str.parse().ok()?;
    let total: usize = total_str.parse().ok()?;
    if idx == 0 || total == 0 || idx > total || total > MAX_EPT_CHUNKS {
        return None;
    }
    if payload_part.is_empty()
        || !payload_part
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    Some(EptChatChunk {
        msg_id,
        idx,
        total,
        payload_part: payload_part.to_string(),
    })
}

#[derive(Debug, Clone)]
struct EptChunkAssembly {
    total: usize,
    parts: Vec<Option<String>>,
    order_seq: u64,
}

#[derive(Debug, Default)]
pub struct EptChatReassembler {
    entries: std::collections::HashMap<(String, String), EptChunkAssembly>,
    order_counter: u64,
}

impl EptChatReassembler {
    pub fn push_chunk(&mut self, sender: &str, chunk: EptChatChunk) -> Option<ChatFallbackPacket> {
        let sender_key = sender.trim().to_ascii_lowercase();
        if sender_key.is_empty() {
            return None;
        }
        if chunk.total == 1 && chunk.idx == 1 {
            let bytes = decode_base64_url(&chunk.payload_part)?;
            return decode_ept_binary_payload(chunk.msg_id, &bytes);
        }

        let key = (sender_key, chunk.msg_id.clone());
        self.order_counter = self.order_counter.wrapping_add(1);
        let order_seq = self.order_counter;

        if !self.entries.contains_key(&key) && self.entries.len() >= 32 {
            if let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, v)| v.order_seq)
                .map(|(k, _)| k.clone())
            {
                self.entries.remove(&oldest_key);
            }
        }

        let entry = self
            .entries
            .entry(key.clone())
            .or_insert_with(|| EptChunkAssembly {
                total: chunk.total,
                parts: vec![None; chunk.total],
                order_seq,
            });
        if entry.total != chunk.total || entry.parts.len() != chunk.total {
            *entry = EptChunkAssembly {
                total: chunk.total,
                parts: vec![None; chunk.total],
                order_seq,
            };
        } else {
            entry.order_seq = order_seq;
        }
        entry.parts[chunk.idx - 1] = Some(chunk.payload_part);

        if entry.parts.iter().all(Option::is_some) {
            let full_b64: String = entry.parts.iter().filter_map(|p| p.as_deref()).collect();
            self.entries.remove(&key);
            let bytes = decode_base64_url(&full_b64)?;
            decode_ept_binary_payload(chunk.msg_id, &bytes)
        } else {
            None
        }
    }
}

/// Builds an RFC 5389 STUN Binding Request (20 bytes).
pub fn build_stun_binding_request(tx_id: [u8; 12]) -> [u8; 20] {
    let mut req = [0u8; 20];
    // Binding Request (0x0001), message length = 0 (0x0000), Magic Cookie = 0x2112A442
    req[0] = 0x00;
    req[1] = 0x01;
    req[4..8].copy_from_slice(&0x2112_A442u32.to_be_bytes());
    req[8..20].copy_from_slice(&tx_id);
    req
}

/// Parses an RFC 5389 STUN Binding Success Response, validating transaction ID and magic cookie.
pub fn parse_stun_binding_response(packet: &[u8], expected_tx: [u8; 12]) -> Option<SocketAddr> {
    if packet.len() < 20 {
        return None;
    }
    let msg_type = u16::from_be_bytes([packet[0], packet[1]]);
    if msg_type != 0x0101 {
        return None;
    }
    if packet[4..8] != 0x2112_A442u32.to_be_bytes() || packet[8..20] != expected_tx {
        return None;
    }
    let msg_len = u16::from_be_bytes([packet[2], packet[3]]) as usize;
    let attr_end = (20 + msg_len).min(packet.len());
    let mut pos = 20usize;
    let mut fallback_mapped: Option<SocketAddr> = None;

    while pos + 4 <= attr_end {
        let attr_type = u16::from_be_bytes([packet[pos], packet[pos + 1]]);
        let attr_len = u16::from_be_bytes([packet[pos + 2], packet[pos + 3]]) as usize;
        pos += 4;
        if pos + attr_len > attr_end {
            break;
        }
        let val = &packet[pos..pos + attr_len];
        match attr_type {
            0x0020 => {
                // XOR-MAPPED-ADDRESS
                if let Some(addr) = parse_stun_addr_attr(val, true, &expected_tx) {
                    return Some(addr);
                }
            }
            0x0001 if fallback_mapped.is_none() => {
                fallback_mapped = parse_stun_addr_attr(val, false, &expected_tx);
            }
            _ => {}
        }
        let padded = (attr_len + 3) & !3;
        pos = pos.saturating_add(padded);
    }

    fallback_mapped
}

fn parse_stun_addr_attr(val: &[u8], xored: bool, tx_id: &[u8; 12]) -> Option<SocketAddr> {
    if val.len() < 4 {
        return None;
    }
    let family = val[1];
    let raw_port = u16::from_be_bytes([val[2], val[3]]);
    let port = if xored { raw_port ^ 0x2112 } else { raw_port };
    if port == 0 {
        return None;
    }
    match family {
        0x01 if val.len() >= 8 => {
            let mut ip = [val[4], val[5], val[6], val[7]];
            if xored {
                let cookie = 0x2112_A442u32.to_be_bytes();
                for i in 0..4 {
                    ip[i] ^= cookie[i];
                }
            }
            Some(SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::from(ip), port)))
        }
        0x02 if val.len() >= 20 => {
            let mut ip = [0u8; 16];
            ip.copy_from_slice(&val[4..20]);
            if xored {
                let cookie = 0x2112_A442u32.to_be_bytes();
                for i in 0..4 {
                    ip[i] ^= cookie[i];
                }
                for i in 0..12 {
                    ip[4 + i] ^= tx_id[i];
                }
            }
            Some(SocketAddr::V6(SocketAddrV6::new(
                Ipv6Addr::from(ip),
                port,
                0,
                0,
            )))
        }
        _ => None,
    }
}

pub fn build_ssdp_msearch(search_target: &str) -> Vec<u8> {
    format!(
        "M-SEARCH * HTTP/1.1\r\n\
HOST: 239.255.255.250:1900\r\n\
MAN: \"ssdp:discover\"\r\n\
MX: 1\r\n\
ST: {search_target}\r\n\r\n"
    )
    .into_bytes()
}

/// Returns true only for RFC1918 private LAN IPv4 addresses (rejecting loopback, link-local,
/// multicast, broadcast, unspecified, and public WAN addresses).
pub fn is_allowed_upnp_lan_ip(ip: Ipv4Addr) -> bool {
    ip.is_private()
        && !ip.is_loopback()
        && !ip.is_link_local()
        && !ip.is_unspecified()
        && !ip.is_broadcast()
        && !ip.is_multicast()
}

fn has_unsafe_http_chars(s: &str) -> bool {
    s.bytes()
        .any(|b| b <= 0x20 || b >= 0x7F || matches!(b, b'@' | b'#' | b'\\'))
}

pub fn parse_ssdp_location(response: &str) -> Option<String> {
    for line in response.lines() {
        let trimmed = line.trim();
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.trim().eq_ignore_ascii_case("location") {
                let url = v.trim();
                if url.starts_with("http://") && !has_unsafe_http_chars(url) {
                    return Some(url.to_string());
                }
            }
        }
    }
    None
}

pub fn parse_http_url_host_port_path(url: &str) -> Option<(String, u16, String)> {
    let trimmed = url.trim();
    if trimmed.len() > 1024 || has_unsafe_http_chars(trimmed) {
        return None;
    }
    let rest = trimmed.strip_prefix("http://")?;
    let (authority, path_raw) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if authority.is_empty() || !path_raw.starts_with('/') {
        return None;
    }
    let (host, port) = if let Some((h, p)) = authority.rsplit_once(':') {
        let port = p.parse::<u16>().ok()?;
        if port == 0 {
            return None;
        }
        (h.to_string(), port)
    } else {
        (authority.to_string(), 80u16)
    };
    if host.is_empty() || has_unsafe_http_chars(&host) || has_unsafe_http_chars(path_raw) {
        return None;
    }
    Some((host, port, path_raw.to_string()))
}

fn extract_xml_tag_value<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(xml[start..end].trim())
}

/// Extracts `(control_url, service_type)` for WANIPConnection or WANPPPConnection from an IGD XML doc.
pub fn parse_igd_control_url(base_location_url: &str, xml: &str) -> Option<(String, String)> {
    let targets = [
        "urn:schemas-upnp-org:service:WANIPConnection:2",
        "urn:schemas-upnp-org:service:WANIPConnection:1",
        "urn:schemas-upnp-org:service:WANPPPConnection:1",
    ];
    for service_type in targets {
        let mut cursor = xml;
        while let Some(svc_pos) = cursor.find("<service>") {
            let after_open = &cursor[svc_pos..];
            let Some(end_pos) = after_open.find("</service>") else {
                break;
            };
            let block = &after_open[..end_pos];
            if extract_xml_tag_value(block, "serviceType") == Some(service_type) {
                if let Some(ctrl) = extract_xml_tag_value(block, "controlURL") {
                    let resolved = resolve_upnp_url(base_location_url, ctrl)?;
                    return Some((resolved, service_type.to_string()));
                }
            }
            cursor = &after_open[end_pos + "</service>".len()..];
        }
    }
    None
}

fn resolve_upnp_url(base_url: &str, rel_or_abs: &str) -> Option<String> {
    let (base_host, base_port, _) = parse_http_url_host_port_path(base_url)?;
    let trimmed = rel_or_abs.trim();
    if trimmed.is_empty() || trimmed.len() > 512 || has_unsafe_http_chars(trimmed) {
        return None;
    }
    if trimmed.starts_with("http://") {
        let (abs_host, abs_port, abs_path) = parse_http_url_host_port_path(trimmed)?;
        // Pin controlURL strictly to the same host and port as the IGD LOCATION URL
        // to prevent LAN SSDP SSRF against localhost or other internal services.
        if !abs_host.eq_ignore_ascii_case(&base_host) || abs_port != base_port {
            return None;
        }
        return Some(format!("http://{abs_host}:{abs_port}{abs_path}"));
    }
    if trimmed.contains("://") {
        return None;
    }
    let path = if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{trimmed}")
    };
    Some(format!("http://{base_host}:{base_port}{path}"))
}

pub fn build_upnp_add_port_mapping_soap(
    service_type: &str,
    external_port: u16,
    internal_ip: Ipv4Addr,
    internal_port: u16,
    lease_secs: u32,
) -> String {
    format!(
        "<?xml version=\"1.0\"?>\
<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\">\
<s:Body>\
<u:AddPortMapping xmlns:u=\"{service_type}\">\
<NewRemoteHost></NewRemoteHost>\
<NewExternalPort>{external_port}</NewExternalPort>\
<NewProtocol>UDP</NewProtocol>\
<NewInternalPort>{internal_port}</NewInternalPort>\
<NewInternalClient>{internal_ip}</NewInternalClient>\
<NewEnabled>1</NewEnabled>\
<NewPortMappingDescription>Epilod Party P2P</NewPortMappingDescription>\
<NewLeaseDuration>{lease_secs}</NewLeaseDuration>\
</u:AddPortMapping>\
</s:Body>\
</s:Envelope>"
    )
}

pub fn build_upnp_delete_port_mapping_soap(service_type: &str, external_port: u16) -> String {
    format!(
        "<?xml version=\"1.0\"?>\
<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\">\
<s:Body>\
<u:DeletePortMapping xmlns:u=\"{service_type}\">\
<NewRemoteHost></NewRemoteHost>\
<NewExternalPort>{external_port}</NewExternalPort>\
<NewProtocol>UDP</NewProtocol>\
</u:DeletePortMapping>\
</s:Body>\
</s:Envelope>"
    )
}

/// Builds a RFC 6886 NAT-PMP UDP mapping request (12 bytes).
pub fn build_natpmp_map_request(
    internal_port: u16,
    suggested_external_port: u16,
    lifetime_secs: u32,
) -> [u8; 12] {
    let mut pkt = [0u8; 12];
    pkt[0] = 0; // Version 0
    pkt[1] = 1; // Opcode 1 = Map UDP
    pkt[4..6].copy_from_slice(&internal_port.to_be_bytes());
    pkt[6..8].copy_from_slice(&suggested_external_port.to_be_bytes());
    pkt[8..12].copy_from_slice(&lifetime_secs.to_be_bytes());
    pkt
}

/// Parses a RFC 6886 NAT-PMP UDP mapping response -> `(internal_port, external_port, lifetime_secs)`.
pub fn parse_natpmp_map_response(buf: &[u8]) -> Option<(u16, u16, u32)> {
    if buf.len() < 16 || buf[0] != 0 || buf[1] != 129 {
        return None;
    }
    let result_code = u16::from_be_bytes([buf[2], buf[3]]);
    if result_code != 0 {
        return None;
    }
    let internal = u16::from_be_bytes([buf[8], buf[9]]);
    let external = u16::from_be_bytes([buf[10], buf[11]]);
    let lifetime = u32::from_be_bytes([buf[12], buf[13], buf[14], buf[15]]);
    (external > 0).then_some((internal, external, lifetime))
}

/// Builds a RFC 6887 PCP MAP UDP request (60 bytes: 24-byte header + 36-byte MAP payload).
pub fn build_pcp_map_request(
    client_ip: Ipv4Addr,
    internal_port: u16,
    suggested_external_port: u16,
    lifetime_secs: u32,
    nonce: [u8; 12],
) -> [u8; 60] {
    let mut pkt = [0u8; 60];
    pkt[0] = 2; // PCP version 2
    pkt[1] = 1; // MAP opcode (request R=0)
    pkt[4..8].copy_from_slice(&lifetime_secs.to_be_bytes());
    // IPv4-mapped IPv6 address (::ffff:a.b.c.d) in bytes 8..24
    pkt[18] = 0xFF;
    pkt[19] = 0xFF;
    pkt[20..24].copy_from_slice(&client_ip.octets());
    // MAP opcode payload (bytes 24..60)
    pkt[24..36].copy_from_slice(&nonce);
    pkt[36] = 17; // Protocol UDP
    pkt[40..42].copy_from_slice(&internal_port.to_be_bytes());
    pkt[42..44].copy_from_slice(&suggested_external_port.to_be_bytes());
    // Suggested external IPv6 ::ffff:0.0.0.0
    pkt[54] = 0xFF;
    pkt[55] = 0xFF;
    pkt
}

/// Parses a RFC 6887 PCP MAP UDP response -> `(external_addr_v4, external_port, lifetime_secs)`.
pub fn parse_pcp_map_response(
    buf: &[u8],
    expected_nonce: [u8; 12],
) -> Option<(Option<Ipv4Addr>, u16, u32)> {
    if buf.len() < 60 || buf[0] != 2 || buf[1] != 0x81 {
        return None;
    }
    let result_code = buf[3];
    if result_code != 0 || buf[24..36] != expected_nonce {
        return None;
    }
    let lifetime = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]);
    let ext_port = u16::from_be_bytes([buf[42], buf[43]]);
    if ext_port == 0 {
        return None;
    }
    let v4 = if buf[44..54].iter().all(|&b| b == 0) && buf[54] == 0xFF && buf[55] == 0xFF {
        let ip = Ipv4Addr::new(buf[56], buf[57], buf[58], buf[59]);
        (!ip.is_unspecified()).then_some(ip)
    } else {
        None
    };
    Some((v4, ext_port, lifetime))
}

/// Generates deterministic predictable-offset + birthday probe ports around a NAT-mapped port.
pub fn compute_birthday_probe_ports(base_port: u16, count: usize, seed: u32) -> Vec<u16> {
    if base_port < 1024 || count == 0 {
        return Vec::new();
    }
    let mut ports = Vec::with_capacity(count);
    // Include adjacent sequential NAT allocations first (+/-1, +/-2) then deterministic birthday offsets
    for delta in [1i32, -1, 2, -2, 3, 4] {
        if ports.len() >= count {
            break;
        }
        let cand = (base_port as i32) + delta;
        if (1024..=65535).contains(&cand) {
            let p = cand as u16;
            if p != base_port && !ports.contains(&p) {
                ports.push(p);
            }
        }
    }
    let mut state = seed ^ ((base_port as u32) << 16) ^ 0x9E37_79B9;
    let mut attempts = 0;
    while ports.len() < count && attempts < 32 {
        attempts += 1;
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let offset = ((state >> 16) % 64) as u16 + 5;
        let p = base_port.wrapping_add(offset).max(1024);
        if p != base_port && !ports.contains(&p) {
            ports.push(p);
        }
    }
    ports
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum P2pWireFrame {
    PunchPing {
        ts_ms: u64,
    },
    PunchPong {
        echo_ts_ms: u64,
    },
    KeepAlive {
        ts_ms: u64,
    },
    Chunk {
        msg_id: u32,
        idx: u16,
        total: u16,
        data: Vec<u8>,
    },
    Ack {
        msg_id: u32,
        base_idx: u16,
        mask: u64,
    },
    Datagram {
        data: Vec<u8>,
    },
    Voice {
        voice_id: u8,
        epoch: u8,
        seq: u16,
        ts_48k: u32,
        flags: u8,
        opus: Vec<u8>,
    },
    VoiceE2e {
        voice_id: u8,
        epoch: u8,
        seq: u16,
        ts_48k: u32,
        flags: u8,
        opus: Vec<u8>,
        auth_tags: Vec<(u32, [u8; 16])>,
    },
}

impl P2pWireFrame {
    pub fn encode_binary(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(32);
        match self {
            Self::PunchPing { ts_ms } => {
                out.push(1);
                out.extend_from_slice(&ts_ms.to_be_bytes());
            }
            Self::PunchPong { echo_ts_ms } => {
                out.push(2);
                out.extend_from_slice(&echo_ts_ms.to_be_bytes());
            }
            Self::KeepAlive { ts_ms } => {
                out.push(3);
                out.extend_from_slice(&ts_ms.to_be_bytes());
            }
            Self::Chunk {
                msg_id,
                idx,
                total,
                data,
            } => {
                out.push(4);
                out.extend_from_slice(&msg_id.to_be_bytes());
                out.extend_from_slice(&idx.to_be_bytes());
                out.extend_from_slice(&total.to_be_bytes());
                out.extend_from_slice(&(data.len().min(u16::MAX as usize) as u16).to_be_bytes());
                out.extend_from_slice(&data[..data.len().min(u16::MAX as usize)]);
            }
            Self::Ack {
                msg_id,
                base_idx,
                mask,
            } => {
                out.push(5);
                out.extend_from_slice(&msg_id.to_be_bytes());
                out.extend_from_slice(&base_idx.to_be_bytes());
                out.extend_from_slice(&mask.to_be_bytes());
            }
            Self::Datagram { data } => {
                let len = data.len().min(MAX_P2P_DATAGRAM_BYTES);
                out.push(6);
                out.extend_from_slice(&(len as u16).to_be_bytes());
                out.extend_from_slice(&data[..len]);
            }
            Self::Voice {
                voice_id,
                epoch,
                seq,
                ts_48k,
                flags,
                opus,
            } => {
                let len = opus.len().min(MAX_VOICE_OPUS_BYTES);
                out.push(7);
                out.push(*voice_id);
                out.push(*epoch);
                out.extend_from_slice(&seq.to_be_bytes());
                out.extend_from_slice(&ts_48k.to_be_bytes());
                out.push(*flags);
                out.extend_from_slice(&(len as u16).to_be_bytes());
                out.extend_from_slice(&opus[..len]);
            }
            Self::VoiceE2e {
                voice_id,
                epoch,
                seq,
                ts_48k,
                flags,
                opus,
                auth_tags,
            } => {
                let len = opus.len().min(MAX_VOICE_OPUS_BYTES);
                let tag_cnt = auth_tags.len().min(16);
                out.push(8);
                out.push(*voice_id);
                out.push(*epoch);
                out.extend_from_slice(&seq.to_be_bytes());
                out.extend_from_slice(&ts_48k.to_be_bytes());
                out.push(*flags);
                out.extend_from_slice(&(len as u16).to_be_bytes());
                out.extend_from_slice(&opus[..len]);
                out.push(tag_cnt as u8);
                for (sid, mac) in auth_tags.iter().take(tag_cnt) {
                    out.extend_from_slice(&sid.to_be_bytes());
                    out.extend_from_slice(mac);
                }
            }
        }
        out
    }

    pub fn decode_binary(bytes: &[u8]) -> Option<Self> {
        let (&kind, rest) = bytes.split_first()?;
        match kind {
            1 if rest.len() == 8 => Some(Self::PunchPing {
                ts_ms: u64::from_be_bytes(rest.try_into().ok()?),
            }),
            2 if rest.len() == 8 => Some(Self::PunchPong {
                echo_ts_ms: u64::from_be_bytes(rest.try_into().ok()?),
            }),
            3 if rest.len() == 8 => Some(Self::KeepAlive {
                ts_ms: u64::from_be_bytes(rest.try_into().ok()?),
            }),
            4 if rest.len() >= 10 => {
                let msg_id = u32::from_be_bytes(rest[0..4].try_into().ok()?);
                let idx = u16::from_be_bytes(rest[4..6].try_into().ok()?);
                let total = u16::from_be_bytes(rest[6..8].try_into().ok()?);
                let len = u16::from_be_bytes(rest[8..10].try_into().ok()?) as usize;
                if total == 0
                    || total > MAX_RELIABLE_CHUNKS
                    || idx >= total
                    || len > P2P_CHUNK_PAYLOAD_BYTES + 64
                    || rest.len() != 10 + len
                {
                    return None;
                }
                Some(Self::Chunk {
                    msg_id,
                    idx,
                    total,
                    data: rest[10..].to_vec(),
                })
            }
            5 if rest.len() == 14 => Some(Self::Ack {
                msg_id: u32::from_be_bytes(rest[0..4].try_into().ok()?),
                base_idx: u16::from_be_bytes(rest[4..6].try_into().ok()?),
                mask: u64::from_be_bytes(rest[6..14].try_into().ok()?),
            }),
            6 if rest.len() >= 3 => {
                let len = u16::from_be_bytes([rest[0], rest[1]]) as usize;
                if len == 0 || len > MAX_P2P_DATAGRAM_BYTES || rest.len() != 2 + len {
                    return None;
                }
                Some(Self::Datagram {
                    data: rest[2..].to_vec(),
                })
            }
            7 if rest.len() >= 11 => {
                let voice_id = rest[0];
                let epoch = rest[1];
                let seq = u16::from_be_bytes([rest[2], rest[3]]);
                let ts_48k = u32::from_be_bytes(rest[4..8].try_into().ok()?);
                let flags = rest[8];
                let len = u16::from_be_bytes([rest[9], rest[10]]) as usize;
                let end_of_talk = (flags & VOICE_FLAG_END_OF_TALK) != 0;
                if len > MAX_VOICE_OPUS_BYTES
                    || (len == 0 && !end_of_talk)
                    || rest.len() != 11 + len
                {
                    return None;
                }
                Some(Self::Voice {
                    voice_id,
                    epoch,
                    seq,
                    ts_48k,
                    flags,
                    opus: rest[11..].to_vec(),
                })
            }
            8 if rest.len() >= 12 => {
                let voice_id = rest[0];
                let epoch = rest[1];
                let seq = u16::from_be_bytes([rest[2], rest[3]]);
                let ts_48k = u32::from_be_bytes(rest[4..8].try_into().ok()?);
                let flags = rest[8];
                let len = u16::from_be_bytes([rest[9], rest[10]]) as usize;
                let end_of_talk = (flags & VOICE_FLAG_END_OF_TALK) != 0;
                if len > MAX_VOICE_OPUS_BYTES || (len == 0 && !end_of_talk) || rest.len() < 12 + len
                {
                    return None;
                }
                let opus = rest[11..11 + len].to_vec();
                let tag_cnt = rest[11 + len] as usize;
                if tag_cnt == 0 || tag_cnt > 16 || rest.len() != 12 + len + tag_cnt * 20 {
                    return None;
                }
                let mut auth_tags = Vec::with_capacity(tag_cnt);
                let mut pos = 12 + len;
                for _ in 0..tag_cnt {
                    let sid = u32::from_be_bytes(rest[pos..pos + 4].try_into().ok()?);
                    let mut mac = [0u8; 16];
                    mac.copy_from_slice(&rest[pos + 4..pos + 20]);
                    auth_tags.push((sid, mac));
                    pos += 20;
                }
                Some(Self::VoiceE2e {
                    voice_id,
                    epoch,
                    seq,
                    ts_48k,
                    flags,
                    opus,
                    auth_tags,
                })
            }
            _ => None,
        }
    }
}

pub struct VoiceTxCrypto {
    send_cipher: ChaCha20Poly1305,
    pub tx_tag: [u8; 4],
    tx_seq: u64,
}

pub struct VoiceRxCrypto {
    recv_cipher: ChaCha20Poly1305,
    pub rx_tag: [u8; 4],
    rx_highest_seq: u64,
    rx_window_mask: u64,
    rx_seen_any: bool,
}

/// Pairwise end-to-end voice origin authentication state (independent of hop-by-hop `VoiceTxCrypto`).
/// Derives directional HMAC-SHA256 keys from the X25519 shared secret + optional room PSK + room ID,
/// and enforces an independent 64-packet replay window per `(origin, epoch)`.
#[derive(Clone)]
pub struct VoiceE2eOriginAuth {
    e2e_send_key: [u8; 32],
    e2e_recv_key: [u8; 32],
    local_pubkey: [u8; 32],
    local_session_id: u32,
    peer_pubkey: [u8; 32],
    peer_session_id: u32,
    rx_epoch: u8,
    rx_highest_seq: u64,
    rx_window_mask: u64,
    rx_seen_any: bool,
}

fn hmac_sha256(key: &[u8; 32], msg: &[u8]) -> [u8; 32] {
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..32 {
        ipad[i] ^= key[i];
        opad[i] ^= key[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(msg);
    let inner_hash: [u8; 32] = inner.finalize().into();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    outer.finalize().into()
}

fn constant_time_eq_16(a: &[u8; 16], b: &[u8; 16]) -> bool {
    let mut diff = 0u8;
    for i in 0..16 {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

#[allow(clippy::too_many_arguments)]
fn e2e_voice_mac_transcript(
    wire_room: &str,
    origin_username_lower: &str,
    origin_pubkey: &[u8; 32],
    origin_session_id: u32,
    receiver_pubkey: &[u8; 32],
    receiver_session_id: u32,
    voice_id: u8,
    epoch: u8,
    seq: u16,
    ts_48k: u32,
    flags: u8,
    opus: &[u8],
) -> Vec<u8> {
    let mut msg = Vec::with_capacity(128 + opus.len());
    msg.extend_from_slice(b"epilod-voice-e2e-mac-v1:");
    msg.extend_from_slice(wire_room.trim().as_bytes());
    msg.push(b':');
    msg.extend_from_slice(origin_username_lower.trim().to_ascii_lowercase().as_bytes());
    msg.push(b':');
    msg.extend_from_slice(origin_pubkey);
    msg.extend_from_slice(&origin_session_id.to_be_bytes());
    msg.extend_from_slice(receiver_pubkey);
    msg.extend_from_slice(&receiver_session_id.to_be_bytes());
    msg.push(1u8); // protocol version
    msg.push(voice_id);
    msg.push(epoch);
    msg.extend_from_slice(&seq.to_be_bytes());
    msg.extend_from_slice(&ts_48k.to_be_bytes());
    msg.push(flags & !VOICE_FLAG_RELAYED);
    msg.extend_from_slice(&(opus.len() as u16).to_be_bytes());
    msg.extend_from_slice(opus);
    msg
}

impl VoiceE2eOriginAuth {
    #[allow(clippy::too_many_arguments)]
    pub fn sign_outgoing(
        &self,
        wire_room: &str,
        local_username_lower: &str,
        voice_id: u8,
        epoch: u8,
        seq: u16,
        ts_48k: u32,
        flags: u8,
        opus: &[u8],
    ) -> [u8; 16] {
        let transcript = e2e_voice_mac_transcript(
            wire_room,
            local_username_lower,
            &self.local_pubkey,
            self.local_session_id,
            &self.peer_pubkey,
            self.peer_session_id,
            voice_id,
            epoch,
            seq,
            ts_48k,
            flags,
            opus,
        );
        let full = hmac_sha256(&self.e2e_send_key, &transcript);
        let mut tag = [0u8; 16];
        tag.copy_from_slice(&full[..16]);
        tag
    }

    #[allow(clippy::too_many_arguments)]
    pub fn verify_and_accept(
        &mut self,
        wire_room: &str,
        origin_username_lower: &str,
        voice_id: u8,
        epoch: u8,
        seq: u16,
        ts_48k: u32,
        flags: u8,
        opus: &[u8],
        mac: &[u8; 16],
    ) -> bool {
        let transcript = e2e_voice_mac_transcript(
            wire_room,
            origin_username_lower,
            &self.peer_pubkey,
            self.peer_session_id,
            &self.local_pubkey,
            self.local_session_id,
            voice_id,
            epoch,
            seq,
            ts_48k,
            flags,
            opus,
        );
        let full = hmac_sha256(&self.e2e_recv_key, &transcript);
        let mut expected = [0u8; 16];
        expected.copy_from_slice(&full[..16]);
        if !constant_time_eq_16(&expected, mac) {
            return false;
        }

        if epoch == 0 {
            return false;
        }

        // Reset E2E replay window on forward epoch change; reject stale/backward epochs.
        if self.rx_seen_any && epoch != self.rx_epoch {
            if self.rx_epoch != 0 {
                let forward_delta = if epoch > self.rx_epoch {
                    epoch - self.rx_epoch
                } else {
                    (255u8 - self.rx_epoch) + epoch
                };
                if forward_delta > 127 {
                    return false;
                }
            }
            self.rx_epoch = epoch;
            self.rx_highest_seq = 0;
            self.rx_window_mask = 0;
            self.rx_seen_any = false;
        }
        if !self.rx_seen_any {
            self.rx_epoch = epoch;
        }

        // Unwrap 16-bit voice sequence into monotonic 64-bit space for sliding window replay protection
        let ext_seq = if !self.rx_seen_any {
            seq as u64
        } else {
            let high = self.rx_highest_seq & !0xFFFFu64;
            let cand = high | (seq as u64);
            if cand + 32768 < self.rx_highest_seq {
                cand + 65536
            } else if self.rx_highest_seq + 32768 < cand && cand >= 65536 {
                cand - 65536
            } else {
                cand
            }
        };

        if self.rx_seen_any && ext_seq <= self.rx_highest_seq {
            let diff = self.rx_highest_seq - ext_seq;
            if diff >= 64 || ((self.rx_window_mask >> diff) & 1) != 0 {
                return false;
            }
        }

        if !self.rx_seen_any {
            self.rx_seen_any = true;
            self.rx_highest_seq = ext_seq;
            self.rx_window_mask = 1;
        } else if ext_seq > self.rx_highest_seq {
            let shift = ext_seq - self.rx_highest_seq;
            self.rx_window_mask = if shift >= 64 {
                1
            } else {
                (self.rx_window_mask << shift) | 1
            };
            self.rx_highest_seq = ext_seq;
        } else {
            let diff = self.rx_highest_seq - ext_seq;
            self.rx_window_mask |= 1u64 << diff;
        }
        true
    }
}

impl VoiceTxCrypto {
    pub fn seal(&mut self, frame: &P2pWireFrame) -> Option<Vec<u8>> {
        seal_frame_with_cipher(&mut self.send_cipher, &self.tx_tag, &mut self.tx_seq, frame)
    }
}

impl VoiceRxCrypto {
    pub fn passes_replay_precheck(&self, packet: &[u8]) -> bool {
        passes_replay_precheck(
            &self.rx_tag,
            self.rx_highest_seq,
            self.rx_window_mask,
            self.rx_seen_any,
            packet,
        )
        .is_some()
    }

    pub fn open(&mut self, packet: &[u8]) -> Option<P2pWireFrame> {
        open_frame_with_cipher(
            &self.recv_cipher,
            &self.rx_tag,
            &mut self.rx_highest_seq,
            &mut self.rx_window_mask,
            &mut self.rx_seen_any,
            packet,
        )
    }
}

pub struct P2pCryptoSession {
    send_cipher: ChaCha20Poly1305,
    recv_cipher: ChaCha20Poly1305,
    pub tx_tag: [u8; 4],
    pub rx_tag: [u8; 4],
    tx_seq: u64,
    rx_highest_seq: u64,
    rx_window_mask: u64,
    rx_seen_any: bool,
}

pub struct P2pIdentity {
    secret: StaticSecret,
    pub pubkey: [u8; 32],
    pub session_id: u32,
}

/// Derives a 32-byte room-specific P2P pre-shared key from the room name and plaintext password
/// using a domain separator distinct from both Cloudflare (`epilod-pw-v1:`) and Syncplay (`md5`),
/// so the sync server cannot derive the P2P PSK or MITM P2P chat/voice sessions.
pub fn derive_p2p_room_psk(wire_room: &str, password: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"epilod-p2p-psk-v1:");
    h.update(wire_room.trim().as_bytes());
    h.update(b":");
    h.update(password.trim().as_bytes());
    h.finalize().into()
}

impl P2pIdentity {
    pub fn generate() -> Self {
        let mut raw = [0u8; 32];
        let _ = getrandom::getrandom(&mut raw);
        let secret = StaticSecret::from(raw);
        let pubkey = PublicKey::from(&secret).to_bytes();
        let mut sid = [0u8; 4];
        let _ = getrandom::getrandom(&mut sid);
        let session_id = u32::from_be_bytes(sid).max(1);
        Self {
            secret,
            pubkey,
            session_id,
        }
    }

    pub fn establish_with(&self, peer_pubkey: [u8; 32], peer_session_id: u32) -> P2pCryptoSession {
        self.establish_with_psk(peer_pubkey, peer_session_id, None)
    }

    pub fn try_establish_with_psk(
        &self,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
        room_psk: Option<[u8; 32]>,
    ) -> Option<P2pCryptoSession> {
        P2pCryptoSession::try_establish_with_psk(
            &self.secret,
            self.pubkey,
            self.session_id,
            peer_pubkey,
            peer_session_id,
            room_psk,
        )
    }

    pub fn establish_with_psk(
        &self,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
        room_psk: Option<[u8; 32]>,
    ) -> P2pCryptoSession {
        self.try_establish_with_psk(peer_pubkey, peer_session_id, room_psk)
            .expect("non-contributory X25519 peer public key")
    }

    pub fn establish_voice_with(
        &self,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
    ) -> (VoiceTxCrypto, VoiceRxCrypto) {
        self.establish_voice_with_psk(peer_pubkey, peer_session_id, None)
    }

    pub fn try_establish_voice_with_psk(
        &self,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
        room_psk: Option<[u8; 32]>,
    ) -> Option<(VoiceTxCrypto, VoiceRxCrypto)> {
        let (key_domain, tag_domain): (&[u8], &[u8]) = if room_psk.is_some() {
            (b"epilod-voice-v1-psk:", b"epilod-voice-tag-v1-psk:")
        } else {
            (b"epilod-voice-v1:", b"epilod-voice-tag-v1:")
        };
        let (send_cipher, recv_cipher, tx_tag, rx_tag) = derive_directional_ciphers(
            key_domain,
            tag_domain,
            &self.secret,
            self.pubkey,
            self.session_id,
            peer_pubkey,
            peer_session_id,
            room_psk.as_ref(),
        )?;
        Some((
            VoiceTxCrypto {
                send_cipher,
                tx_tag,
                tx_seq: 1,
            },
            VoiceRxCrypto {
                recv_cipher,
                rx_tag,
                rx_highest_seq: 0,
                rx_window_mask: 0,
                rx_seen_any: false,
            },
        ))
    }

    pub fn establish_voice_with_psk(
        &self,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
        room_psk: Option<[u8; 32]>,
    ) -> (VoiceTxCrypto, VoiceRxCrypto) {
        self.try_establish_voice_with_psk(peer_pubkey, peer_session_id, room_psk)
            .expect("non-contributory X25519 peer public key")
    }

    /// Derives a directional `StreamCrypto` session cipher for zero-cost direct P2P streaming,
    /// reusing this peer's X25519 shared secret (optionally mixed with `room_psk`).
    pub fn try_establish_stream_with_psk(
        &self,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
        room_psk: Option<[u8; 32]>,
    ) -> Option<crate::p2p_stream::StreamCrypto> {
        let shared = self.secret.diffie_hellman(&PublicKey::from(peer_pubkey));
        if !shared.was_contributory() {
            return None;
        }
        let mut mixed = [0u8; 32];
        let mut h = Sha256::new();
        if let Some(psk) = room_psk.as_ref() {
            h.update(b"epilod-stream-x25519-psk-v1:");
            h.update(shared.as_bytes());
            h.update(psk);
        } else {
            h.update(b"epilod-stream-x25519-v1:");
            h.update(shared.as_bytes());
        }
        mixed.copy_from_slice(&h.finalize());
        let local_sid = format!("{:08x}", self.session_id);
        let remote_sid = format!("{:08x}", peer_session_id);
        Some(crate::p2p_stream::StreamCrypto::derive(
            &mixed,
            &self.pubkey,
            &peer_pubkey,
            &local_sid,
            &remote_sid,
        ))
    }

    pub fn try_establish_voice_e2e_auth_with_psk(
        &self,
        wire_room: &str,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
        room_psk: Option<[u8; 32]>,
    ) -> Option<VoiceE2eOriginAuth> {
        let domain: &[u8] = if room_psk.is_some() {
            b"epilod-voice-e2e-origin-v1-psk:"
        } else {
            b"epilod-voice-e2e-origin-v1:"
        };
        let shared = self.secret.diffie_hellman(&PublicKey::from(peer_pubkey));
        if !shared.was_contributory() {
            return None;
        }
        let is_initiator = (self.pubkey, self.session_id) < (peer_pubkey, peer_session_id);
        let (min_pub, min_sid, max_pub, max_sid) = if is_initiator {
            (self.pubkey, self.session_id, peer_pubkey, peer_session_id)
        } else {
            (peer_pubkey, peer_session_id, self.pubkey, self.session_id)
        };
        let derive_key = |label: &[u8]| -> [u8; 32] {
            let mut h = Sha256::new();
            h.update(domain);
            h.update(label);
            h.update(wire_room.trim().as_bytes());
            h.update(b":");
            h.update(shared.as_bytes());
            if let Some(ref psk) = room_psk {
                h.update(psk);
            }
            h.update(min_pub);
            h.update(min_sid.to_be_bytes());
            h.update(max_pub);
            h.update(max_sid.to_be_bytes());
            h.finalize().into()
        };
        let (e2e_send_key, e2e_recv_key) = if is_initiator {
            (derive_key(b"init->resp"), derive_key(b"resp->init"))
        } else {
            (derive_key(b"resp->init"), derive_key(b"init->resp"))
        };
        Some(VoiceE2eOriginAuth {
            e2e_send_key,
            e2e_recv_key,
            local_pubkey: self.pubkey,
            local_session_id: self.session_id,
            peer_pubkey,
            peer_session_id,
            rx_epoch: 0,
            rx_highest_seq: 0,
            rx_window_mask: 0,
            rx_seen_any: false,
        })
    }

    pub fn establish_voice_e2e_auth_with_psk(
        &self,
        wire_room: &str,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
        room_psk: Option<[u8; 32]>,
    ) -> VoiceE2eOriginAuth {
        self.try_establish_voice_e2e_auth_with_psk(
            wire_room,
            peer_pubkey,
            peer_session_id,
            room_psk,
        )
        .expect("non-contributory X25519 peer public key")
    }
}

pub fn fill_random_bytes(dst: &mut [u8]) {
    let _ = getrandom::getrandom(dst);
}

#[allow(clippy::too_many_arguments)]
fn derive_directional_ciphers(
    key_domain: &[u8],
    tag_domain: &[u8],
    local_secret: &StaticSecret,
    local_pubkey: [u8; 32],
    local_session_id: u32,
    peer_pubkey: [u8; 32],
    peer_session_id: u32,
    room_psk: Option<&[u8; 32]>,
) -> Option<(ChaCha20Poly1305, ChaCha20Poly1305, [u8; 4], [u8; 4])> {
    let shared = local_secret.diffie_hellman(&PublicKey::from(peer_pubkey));
    if !shared.was_contributory() {
        return None;
    }
    let local_id = (local_pubkey, local_session_id);
    let peer_id = (peer_pubkey, peer_session_id);
    let is_initiator = local_id < peer_id;

    let (min_pub, min_sid, max_pub, max_sid) = if is_initiator {
        (local_pubkey, local_session_id, peer_pubkey, peer_session_id)
    } else {
        (peer_pubkey, peer_session_id, local_pubkey, local_session_id)
    };

    let derive_key = |label: &[u8]| -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(key_domain);
        h.update(label);
        h.update(shared.as_bytes());
        if let Some(psk) = room_psk {
            h.update(psk);
        }
        h.update(min_pub);
        h.update(min_sid.to_be_bytes());
        h.update(max_pub);
        h.update(max_sid.to_be_bytes());
        h.finalize().into()
    };

    let derive_tag = |sender_pub: &[u8; 32], sender_sid: u32| -> [u8; 4] {
        let mut h = Sha256::new();
        h.update(tag_domain);
        h.update(shared.as_bytes());
        if let Some(psk) = room_psk {
            h.update(psk);
        }
        h.update(sender_pub);
        h.update(sender_sid.to_be_bytes());
        let d: [u8; 32] = h.finalize().into();
        [d[0], d[1], d[2], d[3]]
    };

    let (send_key, recv_key) = if is_initiator {
        (derive_key(b"init->resp"), derive_key(b"resp->init"))
    } else {
        (derive_key(b"resp->init"), derive_key(b"init->resp"))
    };

    Some((
        ChaCha20Poly1305::new((&send_key).into()),
        ChaCha20Poly1305::new((&recv_key).into()),
        derive_tag(&local_pubkey, local_session_id),
        derive_tag(&peer_pubkey, peer_session_id),
    ))
}

fn seal_frame_with_cipher(
    send_cipher: &mut ChaCha20Poly1305,
    tx_tag: &[u8; 4],
    tx_seq: &mut u64,
    frame: &P2pWireFrame,
) -> Option<Vec<u8>> {
    let seq = *tx_seq;
    *tx_seq = tx_seq.checked_add(1)?;
    let mut header = [0u8; 12];
    header[..4].copy_from_slice(tx_tag);
    header[4..12].copy_from_slice(&seq.to_le_bytes());

    let mut nonce_bytes = [0u8; 12];
    nonce_bytes[4..12].copy_from_slice(&seq.to_le_bytes());
    let plaintext = frame.encode_binary();
    let ciphertext = send_cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: &plaintext,
                aad: &header,
            },
        )
        .ok()?;

    let mut pkt = Vec::with_capacity(12 + ciphertext.len());
    pkt.extend_from_slice(&header);
    pkt.extend_from_slice(&ciphertext);
    Some(pkt)
}

fn passes_replay_precheck(
    rx_tag: &[u8; 4],
    rx_highest_seq: u64,
    rx_window_mask: u64,
    rx_seen_any: bool,
    packet: &[u8],
) -> Option<u64> {
    if packet.len() < 12 + 16 {
        return None;
    }
    if packet[..4] != *rx_tag {
        return None;
    }
    let seq = u64::from_le_bytes(packet[4..12].try_into().ok()?);
    if seq == 0 {
        return None;
    }
    if rx_seen_any && seq <= rx_highest_seq {
        let diff = rx_highest_seq - seq;
        if diff >= 64 || ((rx_window_mask >> diff) & 1) != 0 {
            return None;
        }
    }
    Some(seq)
}

fn open_frame_with_cipher(
    recv_cipher: &ChaCha20Poly1305,
    rx_tag: &[u8; 4],
    rx_highest_seq: &mut u64,
    rx_window_mask: &mut u64,
    rx_seen_any: &mut bool,
    packet: &[u8],
) -> Option<P2pWireFrame> {
    let seq = passes_replay_precheck(
        rx_tag,
        *rx_highest_seq,
        *rx_window_mask,
        *rx_seen_any,
        packet,
    )?;

    let mut nonce_bytes = [0u8; 12];
    nonce_bytes[4..12].copy_from_slice(&seq.to_le_bytes());
    let plaintext = recv_cipher
        .decrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: &packet[12..],
                aad: &packet[..12],
            },
        )
        .ok()?;

    let frame = P2pWireFrame::decode_binary(&plaintext)?;

    if !*rx_seen_any {
        *rx_seen_any = true;
        *rx_highest_seq = seq;
        *rx_window_mask = 1;
    } else if seq > *rx_highest_seq {
        let shift = seq - *rx_highest_seq;
        *rx_window_mask = if shift >= 64 {
            1
        } else {
            (*rx_window_mask << shift) | 1
        };
        *rx_highest_seq = seq;
    } else {
        let diff = *rx_highest_seq - seq;
        *rx_window_mask |= 1u64 << diff;
    }

    Some(frame)
}

impl P2pCryptoSession {
    pub fn establish(
        local_secret: &StaticSecret,
        local_pubkey: [u8; 32],
        local_session_id: u32,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
    ) -> Self {
        Self::establish_with_psk(
            local_secret,
            local_pubkey,
            local_session_id,
            peer_pubkey,
            peer_session_id,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn try_establish_with_psk(
        local_secret: &StaticSecret,
        local_pubkey: [u8; 32],
        local_session_id: u32,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
        room_psk: Option<[u8; 32]>,
    ) -> Option<Self> {
        let (key_domain, tag_domain): (&[u8], &[u8]) = if room_psk.is_some() {
            (b"epilod-p2p-v1-psk:", b"epilod-p2p-tag-v1-psk:")
        } else {
            (b"epilod-p2p-v1:", b"epilod-p2p-tag-v1:")
        };
        let (send_cipher, recv_cipher, tx_tag, rx_tag) = derive_directional_ciphers(
            key_domain,
            tag_domain,
            local_secret,
            local_pubkey,
            local_session_id,
            peer_pubkey,
            peer_session_id,
            room_psk.as_ref(),
        )?;

        Some(Self {
            send_cipher,
            recv_cipher,
            tx_tag,
            rx_tag,
            tx_seq: 1,
            rx_highest_seq: 0,
            rx_window_mask: 0,
            rx_seen_any: false,
        })
    }

    pub fn establish_with_psk(
        local_secret: &StaticSecret,
        local_pubkey: [u8; 32],
        local_session_id: u32,
        peer_pubkey: [u8; 32],
        peer_session_id: u32,
        room_psk: Option<[u8; 32]>,
    ) -> Self {
        Self::try_establish_with_psk(
            local_secret,
            local_pubkey,
            local_session_id,
            peer_pubkey,
            peer_session_id,
            room_psk,
        )
        .expect("non-contributory X25519 peer public key")
    }

    pub fn seal(&mut self, frame: &P2pWireFrame) -> Option<Vec<u8>> {
        seal_frame_with_cipher(&mut self.send_cipher, &self.tx_tag, &mut self.tx_seq, frame)
    }

    pub fn passes_replay_precheck(&self, packet: &[u8]) -> bool {
        passes_replay_precheck(
            &self.rx_tag,
            self.rx_highest_seq,
            self.rx_window_mask,
            self.rx_seen_any,
            packet,
        )
        .is_some()
    }

    pub fn open(&mut self, packet: &[u8]) -> Option<P2pWireFrame> {
        open_frame_with_cipher(
            &self.recv_cipher,
            &self.rx_tag,
            &mut self.rx_highest_seq,
            &mut self.rx_window_mask,
            &mut self.rx_seen_any,
            packet,
        )
    }
}

#[derive(Debug, Clone)]
struct OutgoingMsg {
    msg_id: u32,
    chunks: Vec<Vec<u8>>,
    acked: Vec<bool>,
    last_sent_ms: Vec<u64>,
}

#[derive(Debug, Clone)]
struct IncomingMsg {
    total: u16,
    slots: Vec<Option<Vec<u8>>>,
    received_count: usize,
    total_bytes: usize,
}

#[derive(Debug, Default)]
pub struct ReliableChannel {
    next_msg_id: u32,
    outgoing: BTreeMap<u32, OutgoingMsg>,
    incoming: BTreeMap<u32, IncomingMsg>,
    completed_ids: VecDeque<u32>,
    acked_ids: VecDeque<u32>,
}

impl ReliableChannel {
    pub fn new() -> Self {
        Self {
            next_msg_id: 1,
            outgoing: BTreeMap::new(),
            incoming: BTreeMap::new(),
            completed_ids: VecDeque::new(),
            acked_ids: VecDeque::new(),
        }
    }

    pub fn enqueue_message(&mut self, payload: &[u8]) -> Option<(u32, Vec<P2pWireFrame>)> {
        if payload.is_empty() || payload.len() > MAX_RELIABLE_MSG_BYTES {
            return None;
        }
        let chunks: Vec<Vec<u8>> = payload
            .chunks(P2P_CHUNK_PAYLOAD_BYTES)
            .map(|c| c.to_vec())
            .collect();
        if chunks.len() > MAX_RELIABLE_CHUNKS as usize {
            return None;
        }
        let msg_id = self.next_msg_id;
        self.next_msg_id = self.next_msg_id.wrapping_add(1).max(1);
        let total = chunks.len() as u16;
        let frames = chunks
            .iter()
            .enumerate()
            .map(|(idx, data)| P2pWireFrame::Chunk {
                msg_id,
                idx: idx as u16,
                total,
                data: data.clone(),
            })
            .collect();
        self.outgoing.insert(
            msg_id,
            OutgoingMsg {
                msg_id,
                acked: vec![false; chunks.len()],
                last_sent_ms: vec![0; chunks.len()],
                chunks,
            },
        );
        while self.outgoing.len() > 24 {
            if let Some(first) = self.outgoing.keys().next().copied() {
                self.outgoing.remove(&first);
            }
        }
        Some((msg_id, frames))
    }

    pub fn handle_frame(&mut self, frame: P2pWireFrame) -> (Vec<P2pWireFrame>, Option<Vec<u8>>) {
        match frame {
            P2pWireFrame::Chunk {
                msg_id,
                idx,
                total,
                data,
            } => {
                if total == 0
                    || total > MAX_RELIABLE_CHUNKS
                    || idx >= total
                    || data.len() > P2P_CHUNK_PAYLOAD_BYTES
                {
                    return (Vec::new(), None);
                }
                if self.completed_ids.contains(&msg_id) {
                    let ack = P2pWireFrame::Ack {
                        msg_id,
                        base_idx: total,
                        mask: u64::MAX,
                    };
                    return (vec![ack], None);
                }

                let entry = self.incoming.entry(msg_id).or_insert_with(|| IncomingMsg {
                    total,
                    slots: vec![None; total as usize],
                    received_count: 0,
                    total_bytes: 0,
                });
                if entry.total != total {
                    return (Vec::new(), None);
                }
                let idx_usize = idx as usize;
                if idx_usize < entry.slots.len() && entry.slots[idx_usize].is_none() {
                    if entry.total_bytes + data.len() > MAX_RELIABLE_MSG_BYTES {
                        self.incoming.remove(&msg_id);
                        return (Vec::new(), None);
                    }
                    entry.total_bytes += data.len();
                    entry.slots[idx_usize] = Some(data);
                    entry.received_count += 1;
                }

                let mut base_idx = 0usize;
                while base_idx < entry.slots.len() && entry.slots[base_idx].is_some() {
                    base_idx += 1;
                }
                let mut mask = 0u64;
                for bit in 0..64 {
                    let check = base_idx + bit;
                    if check >= entry.slots.len() {
                        break;
                    }
                    if entry.slots[check].is_some() {
                        mask |= 1u64 << bit;
                    }
                }
                let ack = P2pWireFrame::Ack {
                    msg_id,
                    base_idx: base_idx as u16,
                    mask,
                };

                let completed = if entry.received_count == entry.total as usize {
                    if let Some(finished) = self.incoming.remove(&msg_id) {
                        self.completed_ids.push_back(msg_id);
                        while self.completed_ids.len() > 64 {
                            self.completed_ids.pop_front();
                        }
                        let mut assembled = Vec::with_capacity(finished.total_bytes);
                        for part in finished.slots.into_iter().flatten() {
                            assembled.extend_from_slice(&part);
                        }
                        Some(assembled)
                    } else {
                        None
                    }
                } else {
                    while self.incoming.len() > 16 {
                        if let Some(first) = self.incoming.keys().next().copied() {
                            self.incoming.remove(&first);
                        }
                    }
                    None
                };

                (vec![ack], completed)
            }
            P2pWireFrame::Ack {
                msg_id,
                base_idx,
                mask,
            } => {
                if let Some(msg) = self.outgoing.get_mut(&msg_id) {
                    let base = (base_idx as usize).min(msg.acked.len());
                    for flag in &mut msg.acked[..base] {
                        *flag = true;
                    }
                    for bit in 0..64 {
                        let idx = base + bit;
                        if idx >= msg.acked.len() {
                            break;
                        }
                        if ((mask >> bit) & 1) != 0 {
                            msg.acked[idx] = true;
                        }
                    }
                    if msg.acked.iter().all(|&a| a) {
                        self.outgoing.remove(&msg_id);
                        self.acked_ids.push_back(msg_id);
                        while self.acked_ids.len() > 64 {
                            self.acked_ids.pop_front();
                        }
                    }
                }
                (Vec::new(), None)
            }
            _ => (Vec::new(), None),
        }
    }

    pub fn collect_retransmits(&mut self, now_ms: u64, rto_ms: u64) -> Vec<P2pWireFrame> {
        self.collect_retransmits_bounded(now_ms, rto_ms, 16)
    }

    pub fn collect_retransmits_bounded(
        &mut self,
        now_ms: u64,
        rto_ms: u64,
        max_frames: usize,
    ) -> Vec<P2pWireFrame> {
        if max_frames == 0 {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(max_frames.min(16));
        for single_chunk_first in [true, false] {
            for msg in self.outgoing.values_mut() {
                if (msg.chunks.len() == 1) != single_chunk_first {
                    continue;
                }
                let total = msg.chunks.len() as u16;
                for idx in 0..msg.chunks.len() {
                    let last = msg.last_sent_ms[idx];
                    if !msg.acked[idx] && (last == 0 || now_ms.saturating_sub(last) >= rto_ms) {
                        msg.last_sent_ms[idx] = now_ms.max(1);
                        out.push(P2pWireFrame::Chunk {
                            msg_id: msg.msg_id,
                            idx: idx as u16,
                            total,
                            data: msg.chunks[idx].clone(),
                        });
                        if out.len() >= max_frames {
                            return out;
                        }
                    }
                }
            }
        }
        out
    }

    pub fn mark_sent(&mut self, msg_id: u32, now_ms: u64) {
        if let Some(msg) = self.outgoing.get_mut(&msg_id) {
            let stamped = now_ms.max(1);
            for ts in &mut msg.last_sent_ms {
                *ts = stamped;
            }
        }
    }

    pub fn mark_sent_prefix(&mut self, msg_id: u32, count: usize, now_ms: u64) {
        if let Some(msg) = self.outgoing.get_mut(&msg_id) {
            let stamped = now_ms.max(1);
            for ts in msg.last_sent_ms.iter_mut().take(count) {
                *ts = stamped;
            }
        }
    }

    pub fn is_pending(&self, msg_id: u32) -> bool {
        self.outgoing.contains_key(&msg_id)
    }

    pub fn is_acked(&self, msg_id: u32) -> bool {
        self.acked_ids.contains(&msg_id)
    }

    pub fn unacked_frames_for_message(&self, msg_id: u32) -> Option<Vec<P2pWireFrame>> {
        let msg = self.outgoing.get(&msg_id)?;
        let total = msg.chunks.len() as u16;
        let mut frames = Vec::new();
        for (idx, chunk) in msg.chunks.iter().enumerate() {
            if !msg.acked.get(idx).copied().unwrap_or(false) {
                frames.push(P2pWireFrame::Chunk {
                    msg_id: msg.msg_id,
                    idx: idx as u16,
                    total,
                    data: chunk.clone(),
                });
            }
        }
        Some(frames)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ep2_beacon_fits_syncplay_chat_budget_and_roundtrips() {
        let beacon = P2pBeacon {
            version: 1,
            nat_symmetric: false,
            pubkey: [0xAB; 32],
            session_id: 0x1234_5678,
            candidates: vec![
                P2pCandidate {
                    kind: P2pCandidateKind::Lan,
                    addr: "192.168.1.44:51234".parse().unwrap(),
                },
                P2pCandidate {
                    kind: P2pCandidateKind::Wan,
                    addr: "203.0.113.19:51234".parse().unwrap(),
                },
                P2pCandidate {
                    kind: P2pCandidateKind::Ipv6,
                    addr: "[2001:db8::42]:51234".parse().unwrap(),
                },
            ],
        };
        let encoded = encode_ep2_beacon(&beacon);
        assert!(encoded.starts_with(EP2_CHAT_PREFIX));
        assert!(
            encoded.len() <= MAX_CHAT_BEACON_CHARS,
            "len={}",
            encoded.len()
        );

        let decoded = decode_ep2_beacon(&encoded).expect("decode beacon");
        assert_eq!(decoded, beacon);
    }

    #[test]
    fn stun_xor_mapped_ipv4_and_ipv6_decode_correctly() {
        let tx = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        let req = build_stun_binding_request(tx);
        assert_eq!(req.len(), 20);

        // Build Binding Success response with XOR-MAPPED-ADDRESS for 198.51.100.77:43210
        let cookie = 0x2112_A442u32.to_be_bytes();
        let xport = 43210u16 ^ 0x2112;
        let ip = [198u8, 51, 100, 77];
        let mut resp = vec![0x01, 0x01, 0x00, 0x0C];
        resp.extend_from_slice(&cookie);
        resp.extend_from_slice(&tx);
        resp.extend_from_slice(&[0x00, 0x20, 0x00, 0x08, 0x00, 0x01]);
        resp.extend_from_slice(&xport.to_be_bytes());
        for i in 0..4 {
            resp.push(ip[i] ^ cookie[i]);
        }
        assert_eq!(
            parse_stun_binding_response(&resp, tx),
            Some("198.51.100.77:43210".parse().unwrap())
        );
    }

    #[test]
    fn upnp_ssdp_and_igd_xml_parse_control_url() {
        let ssdp = "HTTP/1.1 200 OK\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\nLOCATION: http://192.168.1.1:5000/rootDesc.xml\r\n\r\n";
        let loc = parse_ssdp_location(ssdp).unwrap();
        let xml = r#"<root><device><serviceList>
            <service><serviceType>urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1</serviceType><controlURL>/ctl/comm</controlURL></service>
            <service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service>
        </serviceList></device></root>"#;
        let (ctrl, svc) = parse_igd_control_url(&loc, xml).unwrap();
        assert_eq!(ctrl, "http://192.168.1.1:5000/ctl/IPConn");
        assert_eq!(svc, "urn:schemas-upnp-org:service:WANIPConnection:1");
    }

    #[test]
    fn x25519_aead_session_encrypts_bidirectionally_and_blocks_replays() {
        let sk_a = StaticSecret::from([0x11u8; 32]);
        let pk_a = PublicKey::from(&sk_a).to_bytes();
        let sk_b = StaticSecret::from([0x22u8; 32]);
        let pk_b = PublicKey::from(&sk_b).to_bytes();

        let mut a = P2pCryptoSession::establish(&sk_a, pk_a, 10, pk_b, 20);
        let mut b = P2pCryptoSession::establish(&sk_b, pk_b, 20, pk_a, 10);

        let ping = P2pWireFrame::PunchPing { ts_ms: 999 };
        let pkt = a.seal(&ping).unwrap();
        assert_eq!(b.open(&pkt), Some(ping));
        // Replay must be rejected
        assert_eq!(b.open(&pkt), None);
        // Tamper must fail AEAD
        let mut tampered = b
            .seal(&P2pWireFrame::PunchPong { echo_ts_ms: 999 })
            .unwrap();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xFF;
        assert_eq!(a.open(&tampered), None);
    }

    #[test]
    fn reliable_channel_chunks_recovers_drops_and_reassembles() {
        let payload: Vec<u8> = (0..5000).map(|i| (i % 251) as u8).collect();
        let mut tx = ReliableChannel::new();
        let mut rx = ReliableChannel::new();

        let (msg_id, frames) = tx.enqueue_message(&payload).unwrap();
        assert!(frames.len() >= 5);
        tx.mark_sent(msg_id, 100);

        // Deliver all except index 2 to simulate packet drop
        for (i, frame) in frames.iter().enumerate() {
            if i == 2 {
                continue;
            }
            let (acks, done) = rx.handle_frame(frame.clone());
            assert!(done.is_none());
            for ack in acks {
                tx.handle_frame(ack);
            }
        }

        // Retransmit recovers only the dropped chunk
        let retx = tx.collect_retransmits(500, 200);
        assert_eq!(retx.len(), 1);
        let (acks, assembled) = rx.handle_frame(retx.into_iter().next().unwrap());
        assert_eq!(assembled.as_deref(), Some(payload.as_slice()));
        for ack in acks {
            tx.handle_frame(ack);
        }
        assert!(tx.collect_retransmits(2000, 200).is_empty());
    }

    #[test]
    fn p2p_datagram_frame_roundtrips_and_enforces_size_limit() {
        let frame = P2pWireFrame::Datagram {
            data: b"{\"kind\":\"reaction\",\"emoji\":\"\xF0\x9F\x98\xB1\"}".to_vec(),
        };
        let encoded = frame.encode_binary();
        assert_eq!(P2pWireFrame::decode_binary(&encoded), Some(frame));

        let empty = P2pWireFrame::Datagram { data: Vec::new() }.encode_binary();
        assert_eq!(P2pWireFrame::decode_binary(&empty), None);

        let mut oversized = vec![6u8];
        oversized.extend_from_slice(&((MAX_P2P_DATAGRAM_BYTES as u16) + 1).to_be_bytes());
        oversized.resize(3 + MAX_P2P_DATAGRAM_BYTES + 1, 0x41);
        assert_eq!(P2pWireFrame::decode_binary(&oversized), None);
    }

    #[test]
    fn epv_rating_roundtrips_and_rejects_bad_scores_or_versions() {
        let pkt = RatingVotePacket {
            key: "ep_s01e04_abc123".to_string(),
            score: 9.0,
            avatar_id: "fox".to_string(),
            hearted: false,
        };
        let encoded = encode_epv_rating(&pkt).expect("encode");
        assert!(encoded.starts_with(EP_RATING_CHAT_PREFIX));
        assert_eq!(decode_epv_rating(&encoded), Some(pkt));

        let hearted_pkt = RatingVotePacket {
            key: "ep_s01e04_abc123".to_string(),
            score: 10.0,
            avatar_id: "fox".to_string(),
            hearted: true,
        };
        let encoded_heart = encode_epv_rating(&hearted_pkt).expect("encode heart");
        assert_eq!(decode_epv_rating(&encoded_heart), Some(hearted_pkt));

        for half in [6.5f32, 7.5f32, 1.5f32, 9.5f32] {
            let half_pkt = RatingVotePacket {
                key: "ep_s01e05_half".to_string(),
                score: half,
                avatar_id: "luna".to_string(),
                hearted: false,
            };
            let enc = encode_epv_rating(&half_pkt).expect("encode half");
            assert_eq!(decode_epv_rating(&enc), Some(half_pkt));
        }

        let heart_only_pkt = RatingVotePacket {
            key: "k1".to_string(),
            score: 0.0,
            avatar_id: "fox".to_string(),
            hearted: true,
        };
        let enc_heart_only = encode_epv_rating(&heart_only_pkt).expect("encode heart-only");
        assert_eq!(decode_epv_rating(&enc_heart_only), Some(heart_only_pkt));

        let unheart_only_pkt = RatingVotePacket {
            key: "k1".to_string(),
            score: 0.0,
            avatar_id: "fox".to_string(),
            hearted: false,
        };
        let enc_unheart_only = encode_epv_rating(&unheart_only_pkt).expect("encode unheart-only");
        assert_eq!(decode_epv_rating(&enc_unheart_only), Some(unheart_only_pkt));

        assert!(encode_epv_rating(&RatingVotePacket {
            key: "k1".to_string(),
            score: 0.5,
            avatar_id: "fox".to_string(),
            hearted: false,
        })
        .is_none());
        assert!(encode_epv_rating(&RatingVotePacket {
            key: "k1".to_string(),
            score: 11.0,
            avatar_id: "fox".to_string(),
            hearted: false,
        })
        .is_none());
        let bad_ver = format!(
            "{EP_RATING_CHAT_PREFIX}{}",
            encode_base64_url(&[99, 8, 2, 107, 49, 0])
        );
        assert!(decode_epv_rating(&bad_ver).is_none());
    }

    #[test]
    fn epv_outro_hint_roundtrip_and_validate() {
        let hint = RatingOutroHintPacket {
            key: "solo_leveling_s02e01_1a2b3c_48".to_string(),
            start_secs: 1320.4,
            end_secs: 1410.0,
        };
        let encoded = encode_epv_outro_hint(&hint).expect("encode outro hint");
        assert!(encoded.starts_with(EP_RATING_CHAT_PREFIX));
        assert!(decode_epv_rating(&encoded).is_none());
        let decoded = decode_epv_outro_hint(&encoded).expect("decode outro hint");
        assert_eq!(decoded.key, hint.key);
        assert!((decoded.start_secs - hint.start_secs).abs() < 0.05);
        assert!((decoded.end_secs - hint.end_secs).abs() < 0.05);

        assert!(encode_epv_outro_hint(&RatingOutroHintPacket {
            key: "k1".to_string(),
            start_secs: -1.0,
            end_secs: 10.0,
        })
        .is_none());
        assert!(encode_epv_outro_hint(&RatingOutroHintPacket {
            key: "k1".to_string(),
            start_secs: 90_000.0,
            end_secs: 10.0,
        })
        .is_none());
        assert!(encode_epv_outro_hint(&RatingOutroHintPacket {
            key: "".to_string(),
            start_secs: 100.0,
            end_secs: 120.0,
        })
        .is_none());
    }

    #[test]
    fn epp_poll_and_epq_vote_roundtrip_and_validate() {
        let poll = PollCreatePacket {
            id: "poll_123".to_string(),
            question: "What should we watch next?".to_string(),
            options: vec![
                "Dune 2".to_string(),
                "Interstellar".to_string(),
                "Arrival".to_string(),
            ],
            ttl_secs: 30,
            allow_add_options: false,
        };
        let encoded = encode_epp_poll_create(&poll).expect("encode poll");
        assert!(encoded.starts_with(EP_POLL_CREATE_PREFIX));
        assert_eq!(decode_epp_poll_create(&encoded), Some(poll));

        let poll_v2 = PollCreatePacket {
            id: "poll_open".to_string(),
            question: "Any suggestions?".to_string(),
            options: vec!["Dune".to_string(), "Heat".to_string()],
            ttl_secs: 60,
            allow_add_options: true,
        };
        let encoded_v2 = encode_epp_poll_create(&poll_v2).expect("encode poll v2");
        assert!(encoded_v2.starts_with(EP_POLL_CREATE_PREFIX));
        assert_eq!(decode_epp_poll_create(&encoded_v2), Some(poll_v2));

        let vote = PollVotePacket {
            poll_id: "poll_123".to_string(),
            option_idx: 1,
        };
        let v_enc = encode_epq_poll_vote(&vote).expect("encode poll vote");
        assert!(v_enc.starts_with(EP_POLL_VOTE_PREFIX));
        assert_eq!(decode_epq_poll_vote(&v_enc), Some(vote));

        // Dynamic added options (indices 4..=7) and close sentinel (255) are valid.
        let added_vote = PollVotePacket {
            poll_id: "poll_open".to_string(),
            option_idx: 7,
        };
        assert_eq!(
            decode_epq_poll_vote(&encode_epq_poll_vote(&added_vote).expect("encode vote idx 7")),
            Some(added_vote)
        );
        assert!(encode_epq_poll_vote(&PollVotePacket {
            poll_id: "poll_open".to_string(),
            option_idx: 255,
        })
        .is_some());

        // Reject out-of-range option index
        assert!(encode_epq_poll_vote(&PollVotePacket {
            poll_id: "poll_123".to_string(),
            option_idx: 8,
        })
        .is_none());

        let add_opt = PollAddOptionPacket {
            poll_id: "poll_open".to_string(),
            text: "Inception".to_string(),
        };
        let add_enc = encode_epo_poll_add_option(&add_opt).expect("encode add option");
        assert!(add_enc.starts_with(EP_POLL_ADD_OPTION_PREFIX));
        assert_eq!(decode_epo_poll_add_option(&add_enc), Some(add_opt));
        assert!(encode_epo_poll_add_option(&PollAddOptionPacket {
            poll_id: "poll_open".to_string(),
            text: "   ".to_string(),
        })
        .is_none());
    }

    #[test]
    fn epr_reaction_roundtrips_including_zwj_and_scared_emojis() {
        for emoji in ["😱", "❤️", "❤️‍🔥", "👏🏽", "1️⃣"] {
            let pkt = ReactionFallbackPacket {
                avatar_id: "snoo-violet".to_string(),
                emoji: emoji.to_string(),
                count: 14,
                seq: 4242,
            };
            let encoded = encode_epr_reaction(&pkt).expect("encode epr");
            assert!(encoded.starts_with(EP_REACTION_CHAT_PREFIX));
            assert!(encoded.len() <= MAX_CHAT_REACTION_CHARS);
            let decoded = decode_epr_reaction(&encoded).expect("decode epr");
            assert_eq!(decoded, pkt);
        }

        // Plain ASCII or control characters must be rejected
        assert_eq!(sanitize_reaction_emoji("hello"), None);
        assert_eq!(
            sanitize_reaction_emoji("❤️\u{202E}"),
            Some("❤️".to_string())
        );
        assert_eq!(sanitize_reaction_emoji("\u{200D}😱"), None);
    }

    #[test]
    fn ep2_avatar_presence_roundtrip_and_beacon_isolation() {
        let custom_id = "c1-0123456789abcde";
        assert_eq!(sanitize_avatar_id(custom_id), custom_id);

        let encoded = encode_ep2_avatar(custom_id).expect("encode custom avatar");
        assert_eq!(encoded, "~EP2:AV:c1-0123456789abcde");
        assert_eq!(decode_ep2_avatar(&encoded), Some(custom_id.to_string()));
        assert_eq!(decode_ep2_avatar("~EP2:AV:"), None);
        assert!(decode_ep2_beacon(&encoded).is_none());
    }

    #[test]
    fn ept_chat_single_and_multichunk_roundtrip_including_arabic_and_emoji() {
        let short = ChatFallbackPacket {
            msg_id: "m1234567890".to_string(),
            avatar_id: "violet-fox".to_string(),
            reply_to_id: Some("m0987654321".to_string()),
            text: "يلا نبدأ؟ 🍿".to_string(),
            is_edit: false,
        };
        let chunks = encode_ept_chat_chunks(&short).expect("encode short ept");
        assert_eq!(chunks.len(), 1);
        assert!(chunks[0].len() <= MAX_CHAT_FALLBACK_LINE_CHARS);

        let mut reassembler = EptChatReassembler::default();
        let parsed_chunk = decode_ept_chat_chunk(&chunks[0]).expect("decode chunk");
        let decoded = reassembler
            .push_chunk("Maya", parsed_chunk)
            .expect("reassemble single");
        assert_eq!(decoded, short);

        let edit_pkt = ChatFallbackPacket {
            msg_id: "m1234567890".to_string(),
            avatar_id: "violet-fox".to_string(),
            reply_to_id: None,
            text: "edited line".to_string(),
            is_edit: true,
        };
        let edit_chunks = encode_ept_chat_chunks(&edit_pkt).expect("encode edit ept");
        let edit_decoded = reassembler
            .push_chunk("Maya", decode_ept_chat_chunk(&edit_chunks[0]).unwrap())
            .expect("decode edit");
        assert_eq!(edit_decoded, edit_pkt);

        let react_pkt = ChatReactFallbackPacket {
            msg_id: "m1234567890".to_string(),
            emoji: "🔥".to_string(),
        };
        let react_wire = encode_epcr_chat_react(&react_pkt).expect("encode epcr");
        assert!(react_wire.len() <= MAX_CHAT_FALLBACK_LINE_CHARS);
        assert_eq!(decode_epcr_chat_react(&react_wire), Some(react_pkt));

        let seen_wire = encode_epcs_chat_seen("m1234567890").expect("encode epcs");
        assert_eq!(seen_wire, "~EPCS:m1234567890");
        assert_eq!(
            decode_epcs_chat_seen(&seen_wire),
            Some(ChatSeenFallbackPacket {
                last_msg_id: "m1234567890".to_string()
            })
        );
        assert_eq!(decode_epcs_chat_seen("~EPCS:"), None);

        let long_text = "Hold on!! ".repeat(45);
        let long = ChatFallbackPacket {
            msg_id: "m9988776655".to_string(),
            avatar_id: "luna".to_string(),
            reply_to_id: None,
            text: long_text.trim().to_string(),
            is_edit: false,
        };
        let long_chunks = encode_ept_chat_chunks(&long).expect("encode long ept");
        assert!(long_chunks.len() >= 3);
        for line in &long_chunks {
            assert!(line.len() <= MAX_CHAT_FALLBACK_LINE_CHARS);
        }

        // Deliver out of order
        let mut out = None;
        for line in long_chunks.into_iter().rev() {
            let c = decode_ept_chat_chunk(&line).expect("decode multi chunk");
            out = reassembler.push_chunk("Tariq", c);
        }
        assert_eq!(out, Some(long));
    }

    #[test]
    fn sanitize_chat_text_strips_controls_and_caps_length() {
        assert_eq!(sanitize_chat_text("   \n\t  "), None);
        assert_eq!(
            sanitize_chat_text("  hello\u{202E}\n\n\n\nworld  "),
            Some("hello\n\nworld".to_string())
        );
        let huge = "a".repeat(MAX_CHAT_MESSAGE_CHARS + 50);
        assert_eq!(
            sanitize_chat_text(&huge).unwrap().chars().count(),
            MAX_CHAT_MESSAGE_CHARS
        );
    }

    #[test]
    fn voice_frame_roundtrips_and_enforces_size_limit() {
        let frame = P2pWireFrame::Voice {
            voice_id: 3,
            epoch: 2,
            seq: 512,
            ts_48k: 960 * 512,
            flags: 0,
            opus: vec![0xAA; 120],
        };
        let encoded = frame.encode_binary();
        assert_eq!(P2pWireFrame::decode_binary(&encoded), Some(frame));

        let eot_empty = P2pWireFrame::Voice {
            voice_id: 3,
            epoch: 2,
            seq: 513,
            ts_48k: 960 * 513,
            flags: VOICE_FLAG_END_OF_TALK,
            opus: Vec::new(),
        };
        let eot_bytes = eot_empty.encode_binary();
        assert_eq!(P2pWireFrame::decode_binary(&eot_bytes), Some(eot_empty));

        let empty_non_eot = P2pWireFrame::Voice {
            voice_id: 3,
            epoch: 2,
            seq: 514,
            ts_48k: 960 * 514,
            flags: 0,
            opus: Vec::new(),
        }
        .encode_binary();
        assert_eq!(P2pWireFrame::decode_binary(&empty_non_eot), None);

        let mut oversized = vec![7u8, 3, 2, 0, 1, 0, 0, 0, 0, 0];
        oversized.extend_from_slice(&((MAX_VOICE_OPUS_BYTES as u16) + 1).to_be_bytes());
        oversized.resize(12 + MAX_VOICE_OPUS_BYTES + 1, 0x55);
        assert_eq!(P2pWireFrame::decode_binary(&oversized), None);
    }

    #[test]
    fn voice_crypto_isolates_tags_and_blocks_replays_alongside_chunk_bursts() {
        let a = P2pIdentity::generate();
        let b = P2pIdentity::generate();
        let mut a_ctrl = a.establish_with(b.pubkey, b.session_id);
        let mut b_ctrl = b.establish_with(a.pubkey, a.session_id);
        let (mut a_vtx, _a_vrx) = a.establish_voice_with(b.pubkey, b.session_id);
        let (_b_vtx, mut b_vrx) = b.establish_voice_with(a.pubkey, a.session_id);

        assert_ne!(a_ctrl.tx_tag, a_vtx.tx_tag);
        assert_eq!(a_vtx.tx_tag, b_vrx.rx_tag);

        // Interleave a 100-packet reliable chunk burst with 50 pps voice packets
        for i in 0..100u16 {
            let chunk_pkt = a_ctrl
                .seal(&P2pWireFrame::KeepAlive { ts_ms: i as u64 })
                .unwrap();
            assert!(b_ctrl.open(&chunk_pkt).is_some());
            assert!(b_vrx.open(&chunk_pkt).is_none());

            let voice_pkt = a_vtx
                .seal(&P2pWireFrame::Voice {
                    voice_id: 1,
                    epoch: 1,
                    seq: i,
                    ts_48k: (i as u32) * 960,
                    flags: 0,
                    opus: vec![0x77; 80],
                })
                .unwrap();
            assert!(b_ctrl.open(&voice_pkt).is_none());
            assert!(b_vrx.open(&voice_pkt).is_some());
            assert!(b_vrx.open(&voice_pkt).is_none()); // Replay blocked
        }
    }

    #[test]
    fn natpmp_pcp_candidate_priority_and_birthday_probes_behave_cleanly() {
        assert!(
            candidate_priority(P2pCandidateKind::Ipv6) > candidate_priority(P2pCandidateKind::Lan)
        );
        assert!(
            candidate_priority(P2pCandidateKind::Lan) > candidate_priority(P2pCandidateKind::Wan)
        );

        let req = build_natpmp_map_request(50000, 50000, 3600);
        assert_eq!(req[0], 0);
        assert_eq!(req[1], 1);
        let mut resp = [0u8; 16];
        resp[0] = 0;
        resp[1] = 129;
        resp[8..10].copy_from_slice(&50000u16.to_be_bytes());
        resp[10..12].copy_from_slice(&50123u16.to_be_bytes());
        resp[12..16].copy_from_slice(&3600u32.to_be_bytes());
        assert_eq!(parse_natpmp_map_response(&resp), Some((50000, 50123, 3600)));

        let nonce = [7u8; 12];
        let mut pcp_resp =
            build_pcp_map_request(Ipv4Addr::new(192, 168, 1, 20), 50000, 50000, 3600, nonce);
        pcp_resp[1] = 0x81;
        pcp_resp[42..44].copy_from_slice(&54321u16.to_be_bytes());
        pcp_resp[56..60].copy_from_slice(&[203, 0, 113, 9]);
        assert_eq!(
            parse_pcp_map_response(&pcp_resp, nonce),
            Some((Some(Ipv4Addr::new(203, 0, 113, 9)), 54321, 3600))
        );

        let probes = compute_birthday_probe_ports(40000, 6, 42);
        assert_eq!(probes.len(), 6);
        assert!(!probes.contains(&40000));
        assert!(probes.contains(&40001));
    }

    #[test]
    fn reliable_channel_bounded_retransmits_prioritize_control_frames_and_do_not_starve() {
        let mut ch = ReliableChannel::new();
        let bulk = vec![0xAB; P2P_CHUNK_PAYLOAD_BYTES * 5];
        let (bulk_id, bulk_frames) = ch.enqueue_message(&bulk).unwrap();
        assert_eq!(bulk_frames.len(), 5);
        ch.mark_sent(bulk_id, 100);

        let ctrl = br#"{"kind":"voiceState","inVoice":true}"#;
        let (ctrl_id, ctrl_frames) = ch.enqueue_message(ctrl).unwrap();
        assert_eq!(ctrl_frames.len(), 1);
        ch.mark_sent(ctrl_id, 100);

        // At t=400ms with max_frames=2, the single-chunk control message must go first
        // and only 1 bulk chunk should be stamped, leaving bulk chunks 1..5 ready immediately.
        let r1 = ch.collect_retransmits_bounded(400, 260, 2);
        assert_eq!(r1.len(), 2);
        assert!(matches!(r1[0], P2pWireFrame::Chunk { msg_id, .. } if msg_id == ctrl_id));
        assert!(matches!(r1[1], P2pWireFrame::Chunk { msg_id, idx: 0, .. } if msg_id == bulk_id));

        // Immediately afterwards at t=401ms, bulk chunks 1..3 are still unstamped and ready!
        let r2 = ch.collect_retransmits_bounded(401, 260, 2);
        assert_eq!(r2.len(), 2);
        assert!(matches!(r2[0], P2pWireFrame::Chunk { msg_id, idx: 1, .. } if msg_id == bulk_id));
        assert!(matches!(r2[1], P2pWireFrame::Chunk { msg_id, idx: 2, .. } if msg_id == bulk_id));
    }

    #[test]
    fn upnp_rejects_ssrf_cross_host_and_crlf_smuggling() {
        assert!(is_allowed_upnp_lan_ip(Ipv4Addr::new(192, 168, 1, 1)));
        assert!(is_allowed_upnp_lan_ip(Ipv4Addr::new(10, 0, 0, 1)));
        assert!(!is_allowed_upnp_lan_ip(Ipv4Addr::new(127, 0, 0, 1)));
        assert!(!is_allowed_upnp_lan_ip(Ipv4Addr::new(169, 254, 169, 254)));
        assert!(!is_allowed_upnp_lan_ip(Ipv4Addr::new(8, 8, 8, 8)));

        let base = "http://192.168.1.1:5000/rootDesc.xml";
        // Cross-host controlURL to localhost must be rejected
        let evil_ssrf = "<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>http://127.0.0.1:9222/ctl</controlURL></service>";
        assert!(parse_igd_control_url(base, evil_ssrf).is_none());

        // CRLF / whitespace smuggling in controlURL must be rejected
        let evil_crlf = "<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\nDELETE /x</controlURL></service>";
        assert!(parse_igd_control_url(base, evil_crlf).is_none());

        // Same-host absolute or relative path succeeds
        let ok_rel = "<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service>";
        assert_eq!(
            parse_igd_control_url(base, ok_rel).unwrap().0,
            "http://192.168.1.1:5000/ctl/IPConn"
        );
    }

    #[test]
    fn reliable_channel_rejects_oversized_or_zero_total_chunks() {
        let mut ch = ReliableChannel::new();
        let (acks_big, done_big) = ch.handle_frame(P2pWireFrame::Chunk {
            msg_id: 1,
            idx: 0,
            total: 65535,
            data: vec![0u8; 8],
        });
        assert!(acks_big.is_empty() && done_big.is_none());

        let (acks_zero, done_zero) = ch.handle_frame(P2pWireFrame::Chunk {
            msg_id: 2,
            idx: 0,
            total: 0,
            data: vec![1u8],
        });
        assert!(acks_zero.is_empty() && done_zero.is_none());
    }

    #[test]
    fn beacon_decode_filters_link_local_and_mismatched_candidate_kinds() {
        let b = P2pBeacon {
            version: 1,
            nat_symmetric: false,
            pubkey: [7u8; 32],
            session_id: 42,
            candidates: vec![
                P2pCandidate {
                    kind: P2pCandidateKind::Lan,
                    addr: SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(169, 254, 169, 254), 80)),
                },
                P2pCandidate {
                    kind: P2pCandidateKind::Wan,
                    addr: SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(192, 168, 1, 1), 80)),
                },
                P2pCandidate {
                    kind: P2pCandidateKind::Lan,
                    addr: SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(192, 168, 1, 20), 50000)),
                },
            ],
        };
        let enc = encode_ep2_beacon(&b);
        let dec = decode_ep2_beacon(&enc).unwrap();
        assert_eq!(dec.candidates.len(), 1);
        assert_eq!(
            dec.candidates[0].addr,
            SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(192, 168, 1, 20), 50000))
        );
    }

    #[test]
    fn p2p_room_psk_binds_session_keys_and_blocks_mitm_without_password() {
        let a = P2pIdentity::generate();
        let b = P2pIdentity::generate();
        let mallory = P2pIdentity::generate();
        let psk = derive_p2p_room_psk("ep-room-123", "SquadSecret!2026");

        let mut a_to_b = a.establish_with_psk(b.pubkey, b.session_id, Some(psk));
        let mut b_from_a = b.establish_with_psk(a.pubkey, a.session_id, Some(psk));
        let pkt = a_to_b
            .seal(&P2pWireFrame::Datagram {
                data: b"private watch party".to_vec(),
            })
            .unwrap();
        assert!(b_from_a.open(&pkt).is_some());

        // MITM who substitutes their own pubkey without knowing the room password cannot decrypt
        let mut a_to_m = a.establish_with_psk(mallory.pubkey, mallory.session_id, Some(psk));
        let mut m_from_a_no_psk = mallory.establish_with_psk(a.pubkey, a.session_id, None);
        let mut m_from_a_wrong_psk = mallory.establish_with_psk(
            a.pubkey,
            a.session_id,
            Some(derive_p2p_room_psk("ep-room-123", "WrongPass")),
        );
        let pkt_m = a_to_m
            .seal(&P2pWireFrame::Datagram {
                data: b"secret".to_vec(),
            })
            .unwrap();
        assert!(m_from_a_no_psk.open(&pkt_m).is_none());
        assert!(m_from_a_wrong_psk.open(&pkt_m).is_none());
    }

    #[test]
    fn sanitize_shared_subtitle_ext_allows_only_text_formats() {
        assert_eq!(sanitize_shared_subtitle_ext("srt"), Some("srt"));
        assert_eq!(sanitize_shared_subtitle_ext(" .ASS "), Some("ass"));
        assert_eq!(sanitize_shared_subtitle_ext("VTT"), Some("vtt"));
        assert_eq!(sanitize_shared_subtitle_ext("ssa"), Some("ssa"));
        assert_eq!(sanitize_shared_subtitle_ext("sub"), None);
        assert_eq!(sanitize_shared_subtitle_ext("idx"), None);
        assert_eq!(sanitize_shared_subtitle_ext("exe"), None);
        assert_eq!(sanitize_shared_subtitle_ext(""), None);
    }

    #[test]
    fn sanitize_shared_subtitle_name_strips_paths_controls_and_invalid_chars() {
        assert_eq!(
            sanitize_shared_subtitle_name(r"C:\Temp\..\..\Show.E04.ar.srt", "srt"),
            "Show.E04.ar.srt"
        );
        assert_eq!(
            sanitize_shared_subtitle_name("/tmp/sub:bad*name?.ass", "ass"),
            "subbadname.ass"
        );
        assert_eq!(
            sanitize_shared_subtitle_name("///...  ", "vtt"),
            "shared.vtt"
        );
        let long = format!("{}.srt", "a".repeat(200));
        assert_eq!(
            sanitize_shared_subtitle_name(&long, "srt").chars().count(),
            MAX_SHARED_SUBTITLE_NAME_CHARS
        );
    }

    #[test]
    fn reliable_channel_transfers_384kb_subtitle_payload() {
        let payload = vec![b'a'; MAX_SHARED_SUBTITLE_BYTES];
        let mut tx = ReliableChannel::new();
        let mut rx = ReliableChannel::new();
        let (msg_id, frames) = tx
            .enqueue_message(&payload)
            .expect("384KB fits reliable channel");
        tx.mark_sent(msg_id, 0);
        let mut assembled = None;
        for frame in frames {
            let (_acks, done) = rx.handle_frame(frame);
            if let Some(bytes) = done {
                assembled = Some(bytes);
            }
        }
        assert_eq!(assembled.as_deref(), Some(payload.as_slice()));
    }

    #[test]
    fn epn_room_name_roundtrips_utf8_resets_and_rejects_invalid_packets() {
        let english = encode_epn_room_name("Movie Night");
        assert_eq!(
            decode_epn_room_name(&english),
            Some("Movie Night".to_string())
        );

        let arabic_emoji = encode_epn_room_name("سهرة الجمعة 🍿");
        assert_eq!(
            decode_epn_room_name(&arabic_emoji),
            Some("سهرة الجمعة 🍿".to_string())
        );

        let cleared = encode_epn_room_name("   \r\n ");
        assert_eq!(cleared, "~EPN:1:");
        assert_eq!(decode_epn_room_name(&cleared), Some(String::new()));

        let truncated = encode_epn_room_name(&format!("A\n{}", "x".repeat(55)));
        let decoded_trunc = decode_epn_room_name(&truncated).expect("decode truncated");
        assert_eq!(decoded_trunc.chars().count(), MAX_ROOM_NAME_CHARS);
        assert!(!decoded_trunc.contains('\n'));

        assert_eq!(decode_epn_room_name("~EPX:1:YWJj"), None);
        assert_eq!(decode_epn_room_name("~EPN:1:!!!"), None);
        assert_eq!(
            decode_epn_room_name(&format!("~EPN:1:{}", "A".repeat(257))),
            None
        );
    }

    #[test]
    fn epb_brb_roundtrips_and_rejects_invalid_packets() {
        let active = encode_epb_brb(&BrbPacket {
            active: true,
            duration_secs: 180,
            countdown_secs: 3,
        })
        .expect("encode active brb");
        let decoded = decode_epb_brb(&active).expect("decode active brb");
        assert!(decoded.active);
        assert_eq!(decoded.duration_secs, 180);
        assert_eq!(decoded.countdown_secs, 3);

        let cleared = encode_epb_brb(&BrbPacket {
            active: false,
            duration_secs: 0,
            countdown_secs: 0,
        })
        .expect("encode cleared brb");
        let decoded_clear = decode_epb_brb(&cleared).expect("decode cleared brb");
        assert!(!decoded_clear.active);
        assert_eq!(decoded_clear.duration_secs, 0);
        assert_eq!(decoded_clear.countdown_secs, 0);

        assert_eq!(decode_epb_brb("~EPB:2:1:60:"), None);
        assert_eq!(decode_epb_brb("~EPB:1:1:abc:"), None);
    }

    #[test]
    fn eph_highlight_roundtrips_and_rejects_invalid_packets() {
        let pkt = encode_eph_highlight(&HighlightPacket {
            id: "id-42".to_string(),
            position_secs: 1234.567,
            label: "Plot twist! 😱".to_string(),
        })
        .expect("encode highlight");
        let decoded = decode_eph_highlight(&pkt).expect("decode highlight");
        assert!((decoded.position_secs - 1234.57).abs() < 0.02);
        assert_eq!(decoded.label, "Plot twist! 😱");
        assert_eq!(decoded.id, "id-42");

        assert_eq!(decode_eph_highlight("~EPH:1:NaN::"), None);
        assert_eq!(decode_eph_highlight("~EPH:1:-5.0::"), None);
    }

    #[test]
    fn ep2_beacon_v2_signs_verifies_and_blocks_mitm_tamper_replay_and_downgrade() {
        let mut seed_alice = [0u8; 32];
        fill_random_bytes(&mut seed_alice);
        let pk_alice = crate::ed25519::ed25519_public_key_from_seed(&seed_alice);

        let mut seed_mallory = [0u8; 32];
        fill_random_bytes(&mut seed_mallory);
        let pk_mallory = crate::ed25519::ed25519_public_key_from_seed(&seed_mallory);

        let alice_x25519 = P2pIdentity::generate();
        let beacon = P2pBeacon {
            version: 2,
            nat_symmetric: false,
            pubkey: alice_x25519.pubkey,
            session_id: alice_x25519.session_id,
            candidates: vec![P2pCandidate {
                kind: P2pCandidateKind::Wan,
                addr: "203.0.113.42:51234".parse().unwrap(),
            }],
        };
        let now_ms = 1_796_000_000_000u64;
        let encoded = encode_ep2_beacon_v2(&beacon, "movie-room", "Alice", now_ms, &seed_alice);
        assert!(encoded.starts_with(EP2_V2_BEACON_PREFIX));

        // Valid verification against trusted Ed25519 key
        let verified = decode_and_verify_ep2_beacon_v2(
            &encoded,
            "movie-room",
            "alice",
            now_ms + 1_000,
            Some(&pk_alice),
            false,
        )
        .expect("valid v2 beacon should verify");
        assert_eq!(verified.beacon.pubkey, alice_x25519.pubkey);
        assert_eq!(verified.ed25519_pubkey, pk_alice);

        // Wrong trusted Ed25519 key (MITM identity substitution)
        assert!(decode_and_verify_ep2_beacon_v2(
            &encoded,
            "movie-room",
            "Alice",
            now_ms,
            Some(&pk_mallory),
            false,
        )
        .is_err());

        // Cross-room replay rejected
        assert!(decode_and_verify_ep2_beacon_v2(
            &encoded,
            "other-room",
            "Alice",
            now_ms,
            Some(&pk_alice),
            false,
        )
        .is_err());

        // Cross-sender identity substitution rejected
        assert!(decode_and_verify_ep2_beacon_v2(
            &encoded,
            "movie-room",
            "Bob",
            now_ms,
            Some(&pk_alice),
            false,
        )
        .is_err());

        // Stale/expired timestamp rejected
        assert!(decode_and_verify_ep2_beacon_v2(
            &encoded,
            "movie-room",
            "Alice",
            now_ms + BEACON_V2_MAX_CLOCK_SKEW_MS + 1_000,
            Some(&pk_alice),
            false,
        )
        .is_err());

        // Signature tampering rejected
        let mut raw =
            decode_base64_url(encoded.strip_prefix(EP2_V2_BEACON_PREFIX).unwrap()).unwrap();
        let last = raw.len() - 1;
        raw[last] ^= 0x55;
        let tampered = format!("{EP2_V2_BEACON_PREFIX}{}", encode_base64_url(&raw));
        assert!(decode_and_verify_ep2_beacon_v2(
            &tampered,
            "movie-room",
            "Alice",
            now_ms,
            Some(&pk_alice),
            false,
        )
        .is_err());

        // MITM X25519 key substitution in payload rejected
        let mut raw_mitm =
            decode_base64_url(encoded.strip_prefix(EP2_V2_BEACON_PREFIX).unwrap()).unwrap();
        raw_mitm[2] ^= 0x01;
        let mitm_encoded = format!("{EP2_V2_BEACON_PREFIX}{}", encode_base64_url(&raw_mitm));
        assert!(decode_and_verify_ep2_beacon_v2(
            &mitm_encoded,
            "movie-room",
            "Alice",
            now_ms,
            Some(&pk_alice),
            false,
        )
        .is_err());
    }

    #[test]
    fn voice_e2e_origin_auth_survives_relay_and_blocks_forgery_tamper_and_replay() {
        let victim = P2pIdentity::generate();
        let receiver = P2pIdentity::generate();
        let mallory = P2pIdentity::generate();

        let v_to_r = victim.establish_voice_e2e_auth_with_psk(
            "room-alpha",
            receiver.pubkey,
            receiver.session_id,
            None,
        );
        let mut r_from_v = receiver.establish_voice_e2e_auth_with_psk(
            "room-alpha",
            victim.pubkey,
            victim.session_id,
            None,
        );
        let m_to_r = mallory.establish_voice_e2e_auth_with_psk(
            "room-alpha",
            receiver.pubkey,
            receiver.session_id,
            None,
        );

        let opus = vec![0xAB; 32];
        let mac = v_to_r.sign_outgoing("room-alpha", "victim", 42, 1, 10, 9600, 0, &opus);

        // Wire roundtrip of VoiceE2e
        let frame = P2pWireFrame::VoiceE2e {
            voice_id: 42,
            epoch: 1,
            seq: 10,
            ts_48k: 9600,
            flags: VOICE_FLAG_RELAYED,
            opus: opus.clone(),
            auth_tags: vec![(receiver.session_id, mac)],
        };
        let decoded = P2pWireFrame::decode_binary(&frame.encode_binary()).unwrap();
        assert_eq!(decoded, frame);

        // 1. Legitimate relayed packet verifies
        assert!(r_from_v.verify_and_accept(
            "room-alpha",
            "victim",
            42,
            1,
            10,
            9600,
            VOICE_FLAG_RELAYED,
            &opus,
            &mac
        ));

        // 2. Replay of same (epoch, seq) rejected
        assert!(!r_from_v.verify_and_accept(
            "room-alpha",
            "victim",
            42,
            1,
            10,
            9600,
            VOICE_FLAG_RELAYED,
            &opus,
            &mac
        ));

        // 3. Mallory's forged MAC for Victim rejected
        let forged_mac = m_to_r.sign_outgoing("room-alpha", "victim", 42, 1, 11, 10560, 0, &opus);
        assert!(!r_from_v.verify_and_accept(
            "room-alpha",
            "victim",
            42,
            1,
            11,
            10560,
            VOICE_FLAG_RELAYED,
            &opus,
            &forged_mac
        ));

        // 4. Tampered opus rejected
        let mac12 = v_to_r.sign_outgoing("room-alpha", "victim", 42, 1, 12, 11520, 0, &opus);
        let mut bad_opus = opus.clone();
        bad_opus[0] ^= 0xFF;
        assert!(!r_from_v.verify_and_accept(
            "room-alpha",
            "victim",
            42,
            1,
            12,
            11520,
            VOICE_FLAG_RELAYED,
            &bad_opus,
            &mac12
        ));

        // 5. Cross-room replay rejected
        assert!(!r_from_v.verify_and_accept(
            "room-beta",
            "victim",
            42,
            1,
            12,
            11520,
            VOICE_FLAG_RELAYED,
            &opus,
            &mac12
        ));
    }

    #[test]
    fn e2e_origin_auth_rejects_arbitrary_epoch_rollback_and_epoch_zero() {
        let sender = P2pIdentity::generate();
        let receiver = P2pIdentity::generate();
        let tx = sender.establish_voice_e2e_auth_with_psk(
            "room-epoch",
            receiver.pubkey,
            receiver.session_id,
            None,
        );
        let mut rx = receiver.establish_voice_e2e_auth_with_psk(
            "room-epoch",
            sender.pubkey,
            sender.session_id,
            None,
        );
        let opus = vec![0x55; 24];

        // Epoch 0 is always invalid
        let mac_e0 = tx.sign_outgoing("room-epoch", "sender", 1, 0, 1, 960, 0, &opus);
        assert!(!rx.verify_and_accept("room-epoch", "sender", 1, 0, 1, 960, 0, &opus, &mac_e0));

        // Advance epoch 1 -> 2 -> 3
        let mac_e1 = tx.sign_outgoing("room-epoch", "sender", 1, 1, 1, 960, 0, &opus);
        assert!(rx.verify_and_accept("room-epoch", "sender", 1, 1, 1, 960, 0, &opus, &mac_e1));

        let mac_e3 = tx.sign_outgoing("room-epoch", "sender", 1, 3, 1, 1920, 0, &opus);
        assert!(rx.verify_and_accept("room-epoch", "sender", 1, 3, 1, 1920, 0, &opus, &mac_e3));

        // Rollback to epoch 2 AND arbitrary rollback to epoch 1 must both be rejected
        let mac_e2_stale = tx.sign_outgoing("room-epoch", "sender", 1, 2, 1, 2880, 0, &opus);
        assert!(!rx.verify_and_accept(
            "room-epoch",
            "sender",
            1,
            2,
            1,
            2880,
            0,
            &opus,
            &mac_e2_stale
        ));

        let mac_e1_replay = tx.sign_outgoing("room-epoch", "sender", 1, 1, 2, 3840, 0, &opus);
        assert!(!rx.verify_and_accept(
            "room-epoch",
            "sender",
            1,
            1,
            2,
            3840,
            0,
            &opus,
            &mac_e1_replay
        ));

        // Forward wraparound 255 -> 1 is still allowed
        let mac_e255 = tx.sign_outgoing("room-epoch", "sender", 1, 255, 1, 4800, 0, &opus);
        // Jump to 120 first (forward delta = 117), then 240 (delta = 120), then 255 (delta = 15), then 1 (delta = 1)
        let mac_e120 = tx.sign_outgoing("room-epoch", "sender", 1, 120, 1, 4000, 0, &opus);
        assert!(rx.verify_and_accept("room-epoch", "sender", 1, 120, 1, 4000, 0, &opus, &mac_e120));
        let mac_e240 = tx.sign_outgoing("room-epoch", "sender", 1, 240, 1, 4400, 0, &opus);
        assert!(rx.verify_and_accept("room-epoch", "sender", 1, 240, 1, 4400, 0, &opus, &mac_e240));
        assert!(rx.verify_and_accept("room-epoch", "sender", 1, 255, 1, 4800, 0, &opus, &mac_e255));

        let mac_wrap_1 = tx.sign_outgoing("room-epoch", "sender", 1, 1, 1, 5760, 0, &opus);
        assert!(rx.verify_and_accept("room-epoch", "sender", 1, 1, 1, 5760, 0, &opus, &mac_wrap_1));

        // After wrapping to 1, jumping back to 255 is rejected
        let mac_back_255 = tx.sign_outgoing("room-epoch", "sender", 1, 255, 2, 6720, 0, &opus);
        assert!(!rx.verify_and_accept(
            "room-epoch",
            "sender",
            1,
            255,
            2,
            6720,
            0,
            &opus,
            &mac_back_255
        ));
    }

    #[test]
    fn rejects_non_contributory_low_order_x25519_public_keys() {
        let local = P2pIdentity::generate();
        let all_zero = [0u8; 32];
        let mut order_one = [0u8; 32];
        order_one[0] = 1;
        let low_order_eight: [u8; 32] = [
            0xe0, 0xeb, 0x7a, 0x7c, 0x3b, 0x41, 0xb8, 0xae, 0x16, 0x56, 0xe3, 0xfa, 0xf1, 0x9f,
            0xc4, 0x6a, 0xda, 0x09, 0x8d, 0xeb, 0x9c, 0x32, 0xb1, 0xfd, 0x86, 0x62, 0x05, 0x16,
            0x5f, 0x49, 0xb8, 0x00,
        ];

        for bad_pk in [all_zero, order_one, low_order_eight] {
            assert!(local.try_establish_with_psk(bad_pk, 7, None).is_none());
            assert!(local
                .try_establish_voice_with_psk(bad_pk, 7, None)
                .is_none());
            assert!(local
                .try_establish_voice_e2e_auth_with_psk("room", bad_pk, 7, None)
                .is_none());
        }
    }

    #[test]
    fn ep2_voice_state_signs_verifies_and_blocks_tamper_room_sender_and_replay() {
        let mut seed = [0u8; 32];
        fill_random_bytes(&mut seed);
        let (pk, _) = crate::ed25519::ed25519_sign(&seed, b"probe");
        let now_ms = 1_700_000_000_000u64;
        let msg = encode_ep2_voice_state(
            "party-room-1",
            "Alice",
            42,
            3,
            2,
            7,
            true,
            true,
            false,
            true,
            true,
            false,
            4,
            1500,
            now_ms,
            &seed,
        );
        assert!(msg.starts_with(EP2_VOICE_STATE_PREFIX));
        assert!(msg.len() <= MAX_EP2_VOICE_STATE_CHARS);

        let dec = decode_and_verify_ep2_voice_state(
            &msg,
            "party-room-1",
            "alice",
            now_ms + 1_000,
            Some(&pk),
        )
        .expect("valid signed voice state must verify");
        assert_eq!(dec.session_id, 42);
        assert_eq!(dec.voice_id, 3);
        assert_eq!(dec.epoch, 2);
        assert_eq!(dec.voice_gen, 7);
        assert!(dec.in_voice);
        assert!(dec.muted);
        assert!(!dec.deafened);

        // Wrong room, wrong sender, wrong key, expired timestamp must all fail
        assert!(
            decode_and_verify_ep2_voice_state(&msg, "other-room", "alice", now_ms, Some(&pk),)
                .is_err()
        );
        assert!(decode_and_verify_ep2_voice_state(
            &msg,
            "party-room-1",
            "mallory",
            now_ms,
            Some(&pk),
        )
        .is_err());
        let mut other_pk = pk;
        other_pk[0] ^= 0xFF;
        assert!(decode_and_verify_ep2_voice_state(
            &msg,
            "party-room-1",
            "alice",
            now_ms,
            Some(&other_pk),
        )
        .is_err());
        assert!(decode_and_verify_ep2_voice_state(
            &msg,
            "party-room-1",
            "alice",
            now_ms + BEACON_V2_MAX_CLOCK_SKEW_MS + 10,
            Some(&pk),
        )
        .is_err());
    }

    #[test]
    fn reliable_channel_distinguishes_acked_from_evicted_messages() {
        let mut sender = ReliableChannel::new();
        let mut receiver = ReliableChannel::new();

        let (acked_id, frames) = sender.enqueue_message(b"hello sync").unwrap();
        assert!(sender.is_pending(acked_id));
        assert!(!sender.is_acked(acked_id));
        for frame in frames {
            let (acks, _) = receiver.handle_frame(frame);
            for ack in acks {
                sender.handle_frame(ack);
            }
        }
        assert!(!sender.is_pending(acked_id));
        assert!(sender.is_acked(acked_id));

        // Evict an unacked message by pushing 25 unacked messages (> 24 cap)
        let (first_unacked_id, _) = sender.enqueue_message(b"evict-me").unwrap();
        for i in 0..24 {
            let msg = format!("fill-{i}");
            assert!(sender.enqueue_message(msg.as_bytes()).is_some());
        }
        assert!(!sender.is_pending(first_unacked_id));
        assert!(!sender.is_acked(first_unacked_id));
    }
}
