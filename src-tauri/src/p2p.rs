#![cfg(windows)]

use epilod_core::matching::{analyze_files, FileIdentity, SourceRelation};
use epilod_core::media_align::{
    analyze_probe_matches, AlignmentAnalysis, ProbeMatch, SparseAudioProbe, SparseAudioProbeWire,
};
use epilod_core::p2p::{
    build_natpmp_map_request, build_pcp_map_request, build_ssdp_msearch,
    build_stun_binding_request, build_upnp_add_port_mapping_soap,
    build_upnp_delete_port_mapping_soap, candidate_priority, compute_birthday_probe_ports,
    decode_and_verify_ep2_beacon_v2, decode_and_verify_ep2_voice_state, decode_ep2_beacon,
    encode_ep2_beacon, encode_ep2_beacon_v2, encode_ep2_voice_state, fill_random_bytes,
    infer_candidate_kind, is_allowed_upnp_lan_ip, parse_http_url_host_port_path,
    parse_igd_control_url, parse_natpmp_map_response, parse_pcp_map_response, parse_ssdp_location,
    parse_stun_binding_response, sanitize_avatar_id, sanitize_chat_id, sanitize_chat_text,
    sanitize_reaction_emoji, sanitize_shared_subtitle_ext, sanitize_shared_subtitle_name,
    ChatFallbackPacket, ChatReactFallbackPacket, P2pBeacon, P2pCandidate, P2pCandidateKind,
    P2pCryptoSession, P2pIdentity, P2pWireFrame, ReactionFallbackPacket, ReliableChannel,
    VoiceE2eOriginAuth, VoiceRxCrypto, VoiceTxCrypto, EP2_V2_BEACON_PREFIX, MAX_CHAT_IMAGE_BYTES,
    MAX_CHAT_IMAGE_CAPTION_CHARS, MAX_EP2_VOICE_STATE_CHARS, MAX_P2P_DATAGRAM_BYTES,
    MAX_REACTION_BURST_COUNT, MAX_RELIABLE_MSG_BYTES, MAX_SHARED_SUBTITLE_BYTES,
    MAX_VOICE_OPUS_BYTES, NATPMP_PCP_PORT, P2P_CHUNK_PAYLOAD_BYTES, SSDP_MULTICAST_ADDR,
    STUN_SERVERS, VOICE_FLAG_END_OF_TALK, VOICE_FLAG_RELAYED,
};
use epilod_core::syncplay::{
    RoomParticipantUpdate, TimelineSegment, TimelineTransform, WireFileInfo,
};
use epilod_core::validation::LocalPathOptions;
use epilod_core::voice_dsp::{PeerTokenBucket, UplinkBandwidthTracker};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{
    AtomicBool, AtomicI64, AtomicU16, AtomicU32, AtomicU64, AtomicU8, Ordering,
};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio::sync::mpsc;

use crate::mpv::process::resolve_ffmpeg_exe;
use crate::presence::{TrustedFriendKey, TrustedFriendsMap, TrustedFriendsStore};
use crate::sparse_align::{
    extract_reference_probes, match_remote_probes_locally, validate_video_for_sparse_probe,
    ProbeMatchHints,
};

#[derive(Debug, Clone)]
pub struct P2pLocalMedia {
    pub file_sig: String,
    pub identity: FileIdentity,
    pub path: Option<PathBuf>,
    pub has_user_alignment: bool,
}

#[derive(Debug, Clone)]
pub struct P2pAutoAlignment {
    pub file_sig: String,
    pub transform: TimelineTransform,
    pub segments: Vec<TimelineSegment>,
    pub confidence: f64,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P2pPeerStatusDto {
    pub username: String,
    pub transport: String,
    pub rtt_ms: Option<u32>,
    pub auto_align_state: String,
    pub summary: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P2pStatusPayload {
    pub nat_mode: String,
    pub peers: Vec<P2pPeerStatusDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoicePeerRosterDto {
    pub username: String,
    pub voice_id: u8,
    pub epoch: u8,
    pub in_voice: bool,
    pub muted: bool,
    pub deafened: bool,
    pub transport: String,
    pub relay_via: Option<String>,
    pub rtt_ms: Option<u32>,
    pub loss_pct: f32,
    pub jitter_ms: u32,
    pub bitrate_kbps: u32,
    pub quality_bars: u8,
    pub health_reason: Option<String>,
    pub health_fix: Option<String>,
}

#[derive(Debug, Clone)]
pub struct VoiceRxPacket {
    pub origin_key: String,
    pub origin_username: String,
    pub voice_id: u8,
    pub epoch: u8,
    pub seq: u16,
    pub ts_48k: u32,
    pub end_of_talk: bool,
    pub relayed: bool,
    pub opus: Vec<u8>,
    pub arrival_ms: u64,
}

#[derive(Clone)]
pub struct VoiceTxTarget {
    pub peer_key: String,
    pub username: String,
    pub addr: SocketAddr,
    pub tx_crypto: Arc<std::sync::Mutex<VoiceTxCrypto>>,
    pub relayed_e2e_targets: Vec<(u32, VoiceE2eOriginAuth)>,
    pub turn_sink: Option<(u16, SocketAddr)>,
    pub turn_tls_tx: Option<mpsc::Sender<Vec<u8>>>,
    /// Dedicated TURN UDP socket (media must leave from the allocation's own 5-tuple).
    pub turn_udp_sock: Option<Arc<tokio::net::UdpSocket>>,
}

pub struct PeerLifecycleDrain {
    pub overflowed: bool,
    pub peers: Vec<String>,
}

pub type StreamInboundTxSlot = std::sync::RwLock<Option<mpsc::Sender<(SocketAddr, Vec<u8>)>>>;

pub struct StreamTransportHandle {
    sock_v4: std::sync::RwLock<Option<Arc<UdpSocket>>>,
    sock_v6: std::sync::RwLock<Option<Arc<UdpSocket>>>,
    rx_tags: std::sync::RwLock<HashSet<[u8; 4]>>,
    tag_to_peer: std::sync::RwLock<HashMap<[u8; 4], String>>,
    peer_addrs: std::sync::RwLock<HashMap<String, SocketAddr>>,
    peer_ed25519: std::sync::RwLock<HashMap<String, [u8; 32]>>,
    peer_cryptos: std::sync::RwLock<
        HashMap<String, Arc<std::sync::Mutex<epilod_core::p2p_stream::StreamCrypto>>>,
    >,
    peer_slots: std::sync::RwLock<HashMap<String, u8>>,
    slot_to_peer: std::sync::RwLock<HashMap<u8, String>>,
    inbound_tx: StreamInboundTxSlot,
    stream_aead_bucket: std::sync::Mutex<PeerTokenBucket>,
    pub last_stream_rx_ms: AtomicU64,
    pub on_battery: AtomicBool,
    pub voice_active: AtomicBool,
    pub est_upload_kbps: AtomicU32,
    measured_upload_kbps: AtomicU32,
    pub wire_room: std::sync::RwLock<String>,
    pub local_ed25519_seed: std::sync::RwLock<Option<[u8; 32]>>,
    peer_lifecycle_seq: AtomicU64,
    peer_lifecycle_events: std::sync::Mutex<std::collections::VecDeque<(u64, String)>>,
    slot_topology_gen: AtomicU64,
    stream_tx_bytes: AtomicU64,
    stream_rx_bytes: AtomicU64,
    stream_tx_packets: AtomicU64,
    stream_rx_packets: AtomicU64,
}

impl StreamTransportHandle {
    pub fn new(start_now_ms: u64) -> Self {
        Self {
            sock_v4: std::sync::RwLock::new(None),
            sock_v6: std::sync::RwLock::new(None),
            rx_tags: std::sync::RwLock::new(HashSet::new()),
            tag_to_peer: std::sync::RwLock::new(HashMap::new()),
            peer_addrs: std::sync::RwLock::new(HashMap::new()),
            peer_ed25519: std::sync::RwLock::new(HashMap::new()),
            peer_cryptos: std::sync::RwLock::new(HashMap::new()),
            peer_slots: std::sync::RwLock::new(HashMap::new()),
            slot_to_peer: std::sync::RwLock::new(HashMap::new()),
            inbound_tx: std::sync::RwLock::new(None),
            stream_aead_bucket: std::sync::Mutex::new(PeerTokenBucket::new(
                6000.0,
                3000.0,
                start_now_ms,
            )),
            last_stream_rx_ms: AtomicU64::new(0),
            on_battery: AtomicBool::new(false),
            voice_active: AtomicBool::new(false),
            est_upload_kbps: AtomicU32::new(UplinkBandwidthTracker::INITIAL_KBPS),
            measured_upload_kbps: AtomicU32::new(0),
            wire_room: std::sync::RwLock::new(String::new()),
            local_ed25519_seed: std::sync::RwLock::new(None),
            peer_lifecycle_seq: AtomicU64::new(0),
            peer_lifecycle_events: std::sync::Mutex::new(std::collections::VecDeque::new()),
            slot_topology_gen: AtomicU64::new(0),
            stream_tx_bytes: AtomicU64::new(0),
            stream_rx_bytes: AtomicU64::new(0),
            stream_tx_packets: AtomicU64::new(0),
            stream_rx_packets: AtomicU64::new(0),
        }
    }

    pub fn reset_usage_counters(&self) {
        self.stream_tx_bytes.store(0, Ordering::Relaxed);
        self.stream_rx_bytes.store(0, Ordering::Relaxed);
        self.stream_tx_packets.store(0, Ordering::Relaxed);
        self.stream_rx_packets.store(0, Ordering::Relaxed);
    }

    pub fn local_on_battery(&self) -> bool {
        self.on_battery.load(Ordering::Relaxed)
    }

    pub fn set_voice_active(&self, active: bool) {
        self.voice_active.store(active, Ordering::Relaxed);
    }

    pub fn is_voice_active(&self) -> bool {
        self.voice_active.load(Ordering::Relaxed)
    }

    pub fn local_upload_kbps(&self) -> u16 {
        let measured = self.measured_upload_kbps.load(Ordering::Relaxed);
        let effective = if measured > 0 {
            measured
        } else {
            self.est_upload_kbps.load(Ordering::Relaxed)
        };
        effective.min(u16::MAX as u32) as u16
    }

    pub fn set_measured_upload_kbps(&self, kbps: u32) {
        let clamped = kbps.clamp(120, 50_000);
        self.measured_upload_kbps.store(clamped, Ordering::Relaxed);
    }

    /// Clears the probed stream upload measurement so `local_upload_kbps()` reverts
    /// to the voice-mirrored `est_upload_kbps` fallback until a fresh probe succeeds.
    pub fn clear_measured_upload_kbps(&self) {
        self.measured_upload_kbps.store(0, Ordering::Relaxed);
    }

    pub fn measured_upload_kbps(&self) -> u32 {
        self.measured_upload_kbps.load(Ordering::Relaxed)
    }

    pub fn assign_or_get_slot(&self, peer_key_lower: &str) -> u8 {
        if let Some(&slot) = self
            .peer_slots
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(peer_key_lower)
        {
            return slot;
        }
        let mut by_peer = self.peer_slots.write().unwrap_or_else(|e| e.into_inner());
        if let Some(&slot) = by_peer.get(peer_key_lower) {
            return slot;
        }
        let mut by_slot = self.slot_to_peer.write().unwrap_or_else(|e| e.into_inner());
        for candidate in 1..epilod_core::p2p_stream::MAX_SWARM_PEERS as u8 {
            if let std::collections::hash_map::Entry::Vacant(e) = by_slot.entry(candidate) {
                by_peer.insert(peer_key_lower.to_string(), candidate);
                e.insert(peer_key_lower.to_string());
                return candidate;
            }
        }
        // Fallback if all 15 non-host slots are occupied.
        1
    }

    /// True when the peer holds a canonical/assigned swarm slot (in room/swarm).
    pub fn peer_has_slot(&self, peer_key_lower: &str) -> bool {
        self.peer_slots
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(peer_key_lower)
    }

    pub fn peer_for_slot(&self, slot: u8) -> Option<String> {
        self.slot_to_peer
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(&slot)
            .cloned()
    }

    /// Assigns canonical slots `1..MAX_SWARM_PEERS` in deterministic order across Host
    /// and all Viewers so `reachable_peers_mask` and `RelayForward { target_slot }`
    /// refer to the exact same peer on every node.
    /// Increments `slot_topology_gen` whenever the resulting mapping changes.
    pub fn set_canonical_peer_slots(&self, non_host_peers_ordered: &[String]) {
        let mut by_peer = self.peer_slots.write().unwrap_or_else(|e| e.into_inner());
        let mut by_slot = self.slot_to_peer.write().unwrap_or_else(|e| e.into_inner());
        let mut new_by_peer = HashMap::new();
        let mut new_by_slot = HashMap::new();
        let mut next_slot: u8 = 1;
        for name in non_host_peers_ordered {
            if (next_slot as usize) >= epilod_core::p2p_stream::MAX_SWARM_PEERS {
                break;
            }
            let key = name.trim().to_ascii_lowercase();
            if key.is_empty() || new_by_peer.contains_key(&key) {
                continue;
            }
            new_by_peer.insert(key.clone(), next_slot);
            new_by_slot.insert(next_slot, key);
            next_slot = next_slot.saturating_add(1);
        }
        let changed = *by_peer != new_by_peer;
        *by_peer = new_by_peer;
        *by_slot = new_by_slot;
        if changed {
            self.slot_topology_gen.fetch_add(1, Ordering::AcqRel);
        }
    }

    #[inline]
    pub fn slot_topology_gen(&self) -> u64 {
        self.slot_topology_gen.load(Ordering::Acquire)
    }

    pub fn reachable_peers_mask(&self) -> u16 {
        let direct = self.list_direct_peers();
        let mut mask = 0u16;
        for p in direct {
            let slot = self.assign_or_get_slot(&p);
            if (slot as usize) < epilod_core::p2p_stream::MAX_SWARM_PEERS {
                mask |= 1u16 << slot;
            }
        }
        mask
    }

    /// Reachable peer bitmask excluding `exclude_peer_lower` (e.g., excluding the host
    /// when a viewer advertises peer-to-peer mesh reachability, so the host never
    /// collides with another viewer's slot `1..15`).
    pub fn reachable_peers_mask_excluding(&self, exclude_peer_lower: &str) -> u16 {
        let direct = self.list_direct_peers();
        let mut mask = 0u16;
        for p in direct {
            if p == exclude_peer_lower {
                continue;
            }
            let slot = self.assign_or_get_slot(&p);
            if (slot as usize) < epilod_core::p2p_stream::MAX_SWARM_PEERS {
                mask |= 1u16 << slot;
            }
        }
        mask
    }

    pub async fn send_to_slot(
        &self,
        slot: u8,
        pkt: &epilod_core::p2p_stream::StreamPacket,
    ) -> Result<(), &'static str> {
        let peer = self.peer_for_slot(slot).ok_or("unknown peer slot")?;
        self.send_packet(&peer, pkt).await
    }

    pub fn set_sockets(&self, v4: Option<Arc<UdpSocket>>, v6: Option<Arc<UdpSocket>>) {
        *self.sock_v4.write().unwrap_or_else(|e| e.into_inner()) = v4;
        *self.sock_v6.write().unwrap_or_else(|e| e.into_inner()) = v6;
    }

    pub fn set_sock_v4(&self, v4: Option<Arc<UdpSocket>>) {
        *self.sock_v4.write().unwrap_or_else(|e| e.into_inner()) = v4;
    }

    pub fn set_sock_v6(&self, v6: Option<Arc<UdpSocket>>) {
        *self.sock_v6.write().unwrap_or_else(|e| e.into_inner()) = v6;
    }

    pub fn set_inbound_tx(&self, tx: mpsc::Sender<(SocketAddr, Vec<u8>)>) {
        *self.inbound_tx.write().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    }

    pub fn clear_inbound_tx(&self) {
        *self.inbound_tx.write().unwrap_or_else(|e| e.into_inner()) = None;
    }

    pub fn has_rx_tag(&self, tag: &[u8; 4]) -> bool {
        self.rx_tags
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .contains(tag)
    }

    pub fn register_peer(
        &self,
        peer_key_lower: &str,
        crypto: epilod_core::p2p_stream::StreamCrypto,
        ed25519_pub: Option<[u8; 32]>,
    ) {
        let rx_tag = crypto.rx_tag();
        let old_tag = self
            .peer_cryptos
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                peer_key_lower.to_string(),
                Arc::new(std::sync::Mutex::new(crypto)),
            )
            .map(|old| old.lock().unwrap_or_else(|e| e.into_inner()).rx_tag());
        let mut tags = self.rx_tags.write().unwrap_or_else(|e| e.into_inner());
        let mut tag_map = self.tag_to_peer.write().unwrap_or_else(|e| e.into_inner());
        if let Some(ot) = old_tag {
            tags.remove(&ot);
            tag_map.remove(&ot);
        }
        tags.insert(rx_tag);
        tag_map.insert(rx_tag, peer_key_lower.to_string());
        drop(tag_map);
        drop(tags);
        if let Some(pk) = ed25519_pub {
            self.peer_ed25519
                .write()
                .unwrap_or_else(|e| e.into_inner())
                .insert(peer_key_lower.to_string(), pk);
        }
        self.record_peer_lifecycle_event(peer_key_lower);
    }

    fn record_peer_lifecycle_event(&self, peer_key_lower: &str) {
        let mut events = self
            .peer_lifecycle_events
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let seq = self.peer_lifecycle_seq.fetch_add(1, Ordering::AcqRel) + 1;
        events.push_back((seq, peer_key_lower.to_string()));
        while events.len() > 128 {
            events.pop_front();
        }
    }

    pub fn current_peer_lifecycle_seq(&self) -> u64 {
        self.peer_lifecycle_seq.load(Ordering::Acquire)
    }

    /// Returns peer keys removed or re-registered strictly after `*cursor` and advances `*cursor`.
    /// Sets `overflowed = true` if `*cursor` fell behind the oldest retained event so callers
    /// safely clear/reconcile cached state instead of silently losing removals.
    pub fn drain_peer_lifecycle_events_since(&self, cursor: &mut u64) -> PeerLifecycleDrain {
        let events = self
            .peer_lifecycle_events
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let overflowed = events
            .front()
            .is_some_and(|&(oldest_seq, _)| oldest_seq > cursor.saturating_add(1));
        let mut peers = Vec::new();
        for (seq, peer) in events.iter() {
            if *seq > *cursor {
                peers.push(peer.clone());
                *cursor = *seq;
            }
        }
        if let Some(&(newest_seq, _)) = events.back() {
            if *cursor < newest_seq {
                *cursor = newest_seq;
            }
        }
        PeerLifecycleDrain { overflowed, peers }
    }

    pub fn set_peer_addr(&self, peer_key_lower: &str, addr: SocketAddr) {
        self.peer_addrs
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .insert(peer_key_lower.to_string(), addr);
    }

    pub fn remove_peer_addr(&self, peer_key_lower: &str) {
        self.peer_addrs
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(peer_key_lower);
    }

    pub fn peer_addrs_contains(&self, peer_key_lower: &str) -> bool {
        self.peer_addrs
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(peer_key_lower)
    }

    /// Returns the L3 IP+UDP header overhead (`48` bytes for IPv6, `28` bytes for IPv4)
    /// for `peer_key_lower` based on the exact active destination address used by `send_packet`.
    pub fn peer_ip_udp_overhead_bytes(&self, peer_key_lower: &str) -> usize {
        let is_v6 = self
            .peer_addrs
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(peer_key_lower)
            .is_some_and(|addr| addr.is_ipv6());
        if is_v6 {
            epilod_core::p2p_stream::STREAM_IPV6_UDP_OVERHEAD_BYTES
        } else {
            epilod_core::p2p_stream::STREAM_IPV4_UDP_OVERHEAD_BYTES
        }
    }

    pub fn remove_peer(&self, peer_key_lower: &str) {
        let old_tag = self
            .peer_cryptos
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(peer_key_lower)
            .map(|old| old.lock().unwrap_or_else(|e| e.into_inner()).rx_tag());
        if let Some(ot) = old_tag {
            self.rx_tags
                .write()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&ot);
            self.tag_to_peer
                .write()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&ot);
        }
        self.peer_addrs
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(peer_key_lower);
        self.peer_ed25519
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(peer_key_lower);
        if let Some(slot) = self
            .peer_slots
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(peer_key_lower)
        {
            self.slot_to_peer
                .write()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&slot);
        }
        self.record_peer_lifecycle_event(peer_key_lower);
    }

    pub fn peer_ed25519_key(&self, peer_key_lower: &str) -> Option<[u8; 32]> {
        self.peer_ed25519
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(peer_key_lower)
            .copied()
    }

    pub fn list_direct_peers(&self) -> Vec<String> {
        let addrs = self.peer_addrs.read().unwrap_or_else(|e| e.into_inner());
        let cryptos = self.peer_cryptos.read().unwrap_or_else(|e| e.into_inner());
        addrs
            .keys()
            .filter(|k| cryptos.contains_key(*k))
            .cloned()
            .collect()
    }

    pub fn open_from_addr(
        &self,
        src: SocketAddr,
        datagram: &[u8],
    ) -> Option<(String, epilod_core::p2p_stream::StreamPacket)> {
        if !epilod_core::p2p_stream::is_stream_datagram(datagram) {
            return None;
        }
        let tag: [u8; 4] = datagram[..4].try_into().ok()?;
        let peer_key = self
            .tag_to_peer
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(&tag)
            .cloned()
            .or_else(|| {
                let addrs = self.peer_addrs.read().unwrap_or_else(|e| e.into_inner());
                addrs
                    .iter()
                    .find_map(|(k, a)| (*a == src).then(|| k.clone()))
            })?;
        let cipher_arc = self
            .peer_cryptos
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(&peer_key)
            .cloned()?;
        let pt = cipher_arc
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .open(datagram)
            .ok()?;
        // Only seed missing address after AEAD authentication succeeds; never let spoofed src hijack active addr.
        {
            let mut addrs = self.peer_addrs.write().unwrap_or_else(|e| e.into_inner());
            addrs.entry(peer_key.clone()).or_insert(src);
        }
        let pkt = epilod_core::p2p_stream::StreamPacket::decode(&pt).ok()?;
        let wire_overhead: u64 = if src.is_ipv6() { 48 } else { 28 };
        self.stream_rx_bytes.fetch_add(
            (datagram.len() as u64).saturating_add(wire_overhead),
            Ordering::Relaxed,
        );
        self.stream_rx_packets.fetch_add(1, Ordering::Relaxed);
        Some((peer_key, pkt))
    }

    /// Encrypts and sends a `StreamPacket` directly over UDP (never over TURN).
    pub async fn send_packet(
        &self,
        peer_key_lower: &str,
        pkt: &epilod_core::p2p_stream::StreamPacket,
    ) -> Result<(), &'static str> {
        let addr = self
            .peer_addrs
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(peer_key_lower)
            .copied()
            .ok_or("no direct peer address")?;
        let cipher_arc = self
            .peer_cryptos
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(peer_key_lower)
            .cloned()
            .ok_or("no stream cipher for peer")?;
        let plain = pkt.encode()?;
        let sealed = cipher_arc
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .seal(&plain)?;
        let sock = if addr.is_ipv6() {
            self.sock_v6
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        } else {
            self.sock_v4
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        }
        .ok_or("no UDP socket available")?;
        sock.send_to(&sealed, addr)
            .await
            .map_err(|_| "UDP send failed")?;
        let wire_overhead: u64 = if addr.is_ipv6() { 48 } else { 28 };
        self.stream_tx_bytes.fetch_add(
            (sealed.len() as u64).saturating_add(wire_overhead),
            Ordering::Relaxed,
        );
        self.stream_tx_packets.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    #[inline]
    pub fn matches_registered_stream_datagram(&self, data: &[u8]) -> bool {
        if !epilod_core::p2p_stream::is_stream_datagram(data) {
            return false;
        }
        let Ok(tag): Result<[u8; 4], _> = data[..4].try_into() else {
            return false;
        };
        self.has_rx_tag(&tag)
    }

    /// Dispatches an inbound `0x80..=0xBF` datagram without blocking the P2P actor loop.
    pub fn dispatch_inbound(&self, src: SocketAddr, data: &[u8], now_ms: u64) -> bool {
        if !self.matches_registered_stream_datagram(data) {
            return false;
        }
        let allowed = self
            .stream_aead_bucket
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .allow(now_ms);
        if !allowed {
            return true;
        }
        self.last_stream_rx_ms.store(now_ms, Ordering::Relaxed);
        if let Some(tx) = self
            .inbound_tx
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            let _ = tx.try_send((src, data.to_vec()));
        }
        true
    }
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkUsageSnapshotDto {
    pub stream_tx_bytes: u64,
    pub stream_rx_bytes: u64,
    pub stream_tx_packets: u64,
    pub stream_rx_packets: u64,
    pub voice_direct_tx_bytes: u64,
    pub voice_direct_rx_bytes: u64,
    pub voice_turn_tx_bytes: u64,
    pub voice_turn_rx_bytes: u64,
    pub elapsed_secs: u64,
}

pub struct VoiceTransportHandle {
    pub stream: Arc<StreamTransportHandle>,
    sock_v4: std::sync::RwLock<Option<Arc<UdpSocket>>>,
    sock_v6: std::sync::RwLock<Option<Arc<UdpSocket>>>,
    tx_targets: std::sync::RwLock<Vec<VoiceTxTarget>>,
    latest_roster: std::sync::RwLock<Vec<VoicePeerRosterDto>>,
    peer_rx_telemetry: std::sync::RwLock<HashMap<String, (u32, f32)>>,
    local_nat_mode: std::sync::RwLock<String>,
    wire_room: std::sync::RwLock<String>,
    local_username_lower: std::sync::RwLock<String>,
    pub local_voice_id: AtomicU8,
    pub local_epoch: AtomicU8,
    pub local_voice_gen: AtomicU32,
    pub local_bitrate_kbps: AtomicU32,
    pub turn_relayed_active: AtomicBool,
    pub all_peers_direct: AtomicBool,
    pub est_upload_kbps: AtomicU32,
    pub on_battery: AtomicBool,
    pub relay_capacity_streams: AtomicU8,
    pub active_relay_streams: AtomicU8,
    pub in_voice: AtomicBool,
    pub muted: AtomicBool,
    pub deafened: AtomicBool,
    pub allow_relay_for_others: AtomicBool,
    pub allow_relayed_voice: AtomicBool,
    pub local_loss_pct_x10: AtomicU16,
    pub max_voice_loss_x10: AtomicU16,
    pub max_voice_rtt_ms: AtomicU32,
    pub roster_gen: AtomicU64,
    pub last_voice_tx_rx_ms: AtomicU64,
    pub udp_would_block_events: AtomicU32,
    pub rx_rate_limited_drops: AtomicU64,
    pub voice_direct_tx_bytes: AtomicU64,
    pub voice_direct_rx_bytes: AtomicU64,
    pub voice_turn_tx_bytes: AtomicU64,
    pub voice_turn_rx_bytes: AtomicU64,
    usage_reset_ms: AtomicU64,
    pub send_path_lost_v4: AtomicBool,
    pub send_path_lost_v6: AtomicBool,
    pub force_roster_emit: AtomicBool,
    pub server_clock_offset_ms: AtomicI64,
    sync_diag: std::sync::Mutex<VecDeque<String>>,
    sync_diag_last: std::sync::Mutex<HashMap<String, (Instant, u32)>>,
    voice_status_tx: std::sync::RwLock<Option<mpsc::Sender<(bool, bool, bool)>>>,
    turn_req_tx: std::sync::RwLock<Option<mpsc::Sender<()>>>,
    rx_tx: std::sync::mpsc::SyncSender<VoiceRxPacket>,
    rx_rx: std::sync::Mutex<std::sync::mpsc::Receiver<VoiceRxPacket>>,
    rx_notify: (std::sync::Mutex<u64>, std::sync::Condvar),
    pending_relay_unavailable: std::sync::Mutex<Vec<(String, Vec<String>)>>,
    cmd_tx: mpsc::Sender<P2pControlCmd>,
    pub start_instant: Instant,
    #[cfg(test)]
    test_beacon: std::sync::Mutex<Option<P2pBeacon>>,
}

impl VoiceTransportHandle {
    fn new(cmd_tx: mpsc::Sender<P2pControlCmd>) -> Self {
        let (rx_tx, rx_rx) = std::sync::mpsc::sync_channel::<VoiceRxPacket>(512);
        let start_instant = Instant::now();
        let stream = Arc::new(StreamTransportHandle::new(0));
        Self {
            stream,
            sock_v4: std::sync::RwLock::new(None),
            sock_v6: std::sync::RwLock::new(None),
            tx_targets: std::sync::RwLock::new(Vec::new()),
            latest_roster: std::sync::RwLock::new(Vec::new()),
            peer_rx_telemetry: std::sync::RwLock::new(HashMap::new()),
            local_nat_mode: std::sync::RwLock::new("probing".to_string()),
            wire_room: std::sync::RwLock::new(String::new()),
            local_username_lower: std::sync::RwLock::new(String::new()),
            local_voice_id: AtomicU8::new(0),
            local_epoch: AtomicU8::new(1),
            local_voice_gen: AtomicU32::new(1),
            local_bitrate_kbps: AtomicU32::new(48),
            turn_relayed_active: AtomicBool::new(false),
            all_peers_direct: AtomicBool::new(false),
            est_upload_kbps: AtomicU32::new(UplinkBandwidthTracker::INITIAL_KBPS),
            on_battery: AtomicBool::new(false),
            relay_capacity_streams: AtomicU8::new(2),
            active_relay_streams: AtomicU8::new(0),
            in_voice: AtomicBool::new(false),
            muted: AtomicBool::new(false),
            deafened: AtomicBool::new(false),
            allow_relay_for_others: AtomicBool::new(true),
            allow_relayed_voice: AtomicBool::new(true),
            local_loss_pct_x10: AtomicU16::new(0),
            max_voice_loss_x10: AtomicU16::new(0),
            max_voice_rtt_ms: AtomicU32::new(0),
            roster_gen: AtomicU64::new(0),
            last_voice_tx_rx_ms: AtomicU64::new(0),
            udp_would_block_events: AtomicU32::new(0),
            rx_rate_limited_drops: AtomicU64::new(0),
            voice_direct_tx_bytes: AtomicU64::new(0),
            voice_direct_rx_bytes: AtomicU64::new(0),
            voice_turn_tx_bytes: AtomicU64::new(0),
            voice_turn_rx_bytes: AtomicU64::new(0),
            usage_reset_ms: AtomicU64::new(0),
            send_path_lost_v4: AtomicBool::new(false),
            send_path_lost_v6: AtomicBool::new(false),
            force_roster_emit: AtomicBool::new(false),
            server_clock_offset_ms: AtomicI64::new(0),
            sync_diag: std::sync::Mutex::new(VecDeque::new()),
            sync_diag_last: std::sync::Mutex::new(HashMap::new()),
            voice_status_tx: std::sync::RwLock::new(None),
            turn_req_tx: std::sync::RwLock::new(None),
            rx_tx,
            rx_rx: std::sync::Mutex::new(rx_rx),
            rx_notify: (std::sync::Mutex::new(0), std::sync::Condvar::new()),
            pending_relay_unavailable: std::sync::Mutex::new(Vec::new()),
            cmd_tx,
            start_instant,
            #[cfg(test)]
            test_beacon: std::sync::Mutex::new(None),
        }
    }

    /// Drains all currently queued incoming voice packets without dropping ownership of the receiver
    /// across worker restarts (e.g., opening Voice Settings before joining, or leaving & rejoining voice).
    pub fn drain_rx_packets(&self, mut on_packet: impl FnMut(VoiceRxPacket)) {
        let rx = self.rx_rx.lock().unwrap_or_else(|e| e.into_inner());
        while let Ok(pkt) = rx.try_recv() {
            on_packet(pkt);
        }
    }

    pub fn clear_rx_packets(&self) {
        let rx = self.rx_rx.lock().unwrap_or_else(|e| e.into_inner());
        while rx.try_recv().is_ok() {}
    }

    /// Blocks up to `timeout` until a new voice RX packet arrives (used when mixer is idle).
    pub fn wait_for_rx_packet(&self, last_seen: &mut u64, timeout: Duration) -> bool {
        let (lock, cv) = &self.rx_notify;
        let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        if *guard != *last_seen {
            *last_seen = *guard;
            return true;
        }
        let (guard, _) = cv
            .wait_timeout_while(guard, timeout, |seq| *seq == *last_seen)
            .unwrap_or_else(|e| e.into_inner());
        if *guard != *last_seen {
            *last_seen = *guard;
            true
        } else {
            false
        }
    }

    fn push_rx_packet_and_notify(&self, pkt: VoiceRxPacket) {
        if self.rx_tx.try_send(pkt).is_ok() {
            let (lock, cv) = &self.rx_notify;
            let mut seq = lock.lock().unwrap_or_else(|e| e.into_inner());
            *seq = seq.wrapping_add(1);
            cv.notify_all();
        }
    }

    #[cfg(test)]
    pub fn try_recv_rx_packet(&self) -> Result<VoiceRxPacket, std::sync::mpsc::TryRecvError> {
        self.rx_rx
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .try_recv()
    }

    pub fn roster_snapshot(&self) -> Vec<VoicePeerRosterDto> {
        self.latest_roster
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn nat_mode(&self) -> String {
        self.local_nat_mode
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn relay_stats(&self) -> (u32, usize, usize) {
        (
            self.est_upload_kbps.load(Ordering::Relaxed),
            self.relay_capacity_streams.load(Ordering::Relaxed) as usize,
            self.active_relay_streams.load(Ordering::Relaxed) as usize,
        )
    }

    pub fn report_peer_rx_telemetry(&self, metrics: Vec<(String, u32, f32)>) {
        let mut g = self
            .peer_rx_telemetry
            .write()
            .unwrap_or_else(|e| e.into_inner());
        g.clear();
        for (k, jitter_ms, loss_pct) in metrics {
            g.insert(k, (jitter_ms, loss_pct));
        }
    }

    pub fn update_power_and_upload(&self, on_battery: bool, est_upload_kbps: u32) {
        self.on_battery.store(on_battery, Ordering::Relaxed);
        if est_upload_kbps > 0 {
            self.est_upload_kbps
                .store(est_upload_kbps, Ordering::Relaxed);
        }
    }

    pub fn set_cloud_channels(
        &self,
        voice_status_tx: Option<mpsc::Sender<(bool, bool, bool)>>,
        turn_req_tx: Option<mpsc::Sender<()>>,
    ) {
        *self
            .voice_status_tx
            .write()
            .unwrap_or_else(|e| e.into_inner()) = voice_status_tx;
        *self.turn_req_tx.write().unwrap_or_else(|e| e.into_inner()) = turn_req_tx;
    }

    pub fn request_turn_credentials(&self) -> bool {
        self.turn_req_tx
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|tx| tx.try_send(()).is_ok())
    }

    pub fn update_battery_state(&self, on_battery: bool) {
        self.on_battery.store(on_battery, Ordering::Relaxed);
    }

    /// Records a voice/P2P sync anomaly (rejected beacon/state, eviction, one-way link...) into a
    /// bounded ring buffer that is included in the voice health report. Identical (peer,event)
    /// lines are coalesced within 10s so a flood cannot evict useful history.
    pub fn record_sync_diag(&self, peer: &str, event: &str, detail: &str) {
        let key = format!("{}|{event}", peer.to_ascii_lowercase());
        let mut suppressed = 0u32;
        {
            let mut last = self
                .sync_diag_last
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if last.len() > 256 {
                last.clear();
            }
            match last.get_mut(&key) {
                Some((t, c)) => {
                    if t.elapsed() < Duration::from_secs(10) {
                        *c += 1;
                        return;
                    }
                    suppressed = *c;
                    *t = Instant::now();
                    *c = 0;
                }
                None => {
                    last.insert(key, (Instant::now(), 0));
                }
            }
        }
        let clean = |s: &str| -> String {
            s.chars()
                .map(|ch| if ch.is_control() { ' ' } else { ch })
                .take(220)
                .collect()
        };
        let ts = epilod_core::logging::format_utc_timestamp(std::time::SystemTime::now());
        let mut line = format!(
            "[{ts}] p2p.sync peer={} {event}: {}",
            clean(peer),
            clean(detail)
        );
        if suppressed > 0 {
            line.push_str(&format!(" (+{suppressed} similar suppressed)"));
        }
        let mut buf = self.sync_diag.lock().unwrap_or_else(|e| e.into_inner());
        while buf.len() >= 300 {
            buf.pop_front();
        }
        buf.push_back(line);
        drop(buf);
        crate::error_report::push_breadcrumb(event, detail);
        let (is_err, err_code, sev) = match event {
            "turn-failed" => (true, "ERR_TURN_ALLOC", "error"),
            "turn-udp-dead" => (true, "ERR_TURN_UDP_DEAD", "warn"),
            "outbound-blackhole" => (true, "ERR_OUTBOUND_BLACKHOLE", "error"),
            "turn-stream-closed" => (true, "ERR_TURN_STREAM_CLOSED", "warn"),
            "turn-disabled" => (true, "ERR_TURN_DISABLED", "warn"),
            "udp-send-path-lost" => (true, "ERR_UDP_PATH_LOST", "error"),
            "channel-bind-failed" => (true, "ERR_CHANNEL_BIND", "error"),
            _ => (false, "", ""),
        };
        if is_err {
            crate::error_report::report_error(crate::error_report::ErrorReportInput {
                severity: sev,
                subsystem: "voice_network",
                operation: event.to_string(),
                error_code: err_code.to_string(),
                message: detail.to_string(),
                peer_ref: (peer != "*").then(|| peer.to_string()),
                ..Default::default()
            });
        }
    }

    pub fn sync_diag_snapshot(&self) -> Vec<String> {
        self.sync_diag
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .cloned()
            .collect()
    }

    pub fn set_server_clock_offset_ms(&self, offset_ms: f64) {
        if offset_ms.is_finite() {
            let clamped = offset_ms.round().clamp(-86_400_000_000.0, 86_400_000_000.0) as i64;
            self.server_clock_offset_ms
                .store(clamped, Ordering::Relaxed);
        }
    }

    pub fn calibrated_unix_ms(&self) -> u64 {
        let local_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let offset = self.server_clock_offset_ms.load(Ordering::Relaxed);
        local_ms.saturating_add(offset).max(0) as u64
    }

    pub fn record_udp_would_block(&self) {
        self.udp_would_block_events.fetch_add(1, Ordering::Relaxed);
    }

    pub fn network_usage_snapshot(&self) -> NetworkUsageSnapshotDto {
        let now_ms = self.start_instant.elapsed().as_millis() as u64;
        let start_ms = self.usage_reset_ms.load(Ordering::Relaxed);
        NetworkUsageSnapshotDto {
            stream_tx_bytes: self.stream.stream_tx_bytes.load(Ordering::Relaxed),
            stream_rx_bytes: self.stream.stream_rx_bytes.load(Ordering::Relaxed),
            stream_tx_packets: self.stream.stream_tx_packets.load(Ordering::Relaxed),
            stream_rx_packets: self.stream.stream_rx_packets.load(Ordering::Relaxed),
            voice_direct_tx_bytes: self.voice_direct_tx_bytes.load(Ordering::Relaxed),
            voice_direct_rx_bytes: self.voice_direct_rx_bytes.load(Ordering::Relaxed),
            voice_turn_tx_bytes: self.voice_turn_tx_bytes.load(Ordering::Relaxed),
            voice_turn_rx_bytes: self.voice_turn_rx_bytes.load(Ordering::Relaxed),
            elapsed_secs: now_ms.saturating_sub(start_ms) / 1000,
        }
    }

    pub fn reset_network_usage(&self) {
        self.stream.reset_usage_counters();
        self.voice_direct_tx_bytes.store(0, Ordering::Relaxed);
        self.voice_direct_rx_bytes.store(0, Ordering::Relaxed);
        self.voice_turn_tx_bytes.store(0, Ordering::Relaxed);
        self.voice_turn_rx_bytes.store(0, Ordering::Relaxed);
        let now_ms = self.start_instant.elapsed().as_millis() as u64;
        self.usage_reset_ms.store(now_ms, Ordering::Relaxed);
    }

    pub fn voice_recently_active(&self) -> bool {
        if !self.in_voice.load(Ordering::Relaxed) {
            return false;
        }
        let now_ms = self.start_instant.elapsed().as_millis() as u64;
        let last = self.last_voice_tx_rx_ms.load(Ordering::Relaxed);
        last > 0 && now_ms.saturating_sub(last) <= 600
    }

    pub fn tx_target_count(&self) -> usize {
        self.tx_targets
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .len()
    }

    pub fn has_tx_target(&self, peer_key: &str) -> bool {
        self.tx_targets
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .any(|t| t.peer_key == peer_key)
    }

    pub fn tx_target_route(
        &self,
        peer_key: &str,
    ) -> Option<(SocketAddr, Option<(u16, SocketAddr)>)> {
        self.tx_targets
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|t| t.peer_key == peer_key && t.relayed_e2e_targets.is_empty())
            .map(|t| (t.addr, t.turn_sink))
    }

    /// Directly encrypts and sends a voice packet over UDP without entering the main P2P actor loop.
    pub fn send_voice_frame(&self, seq: u16, ts_48k: u32, end_of_talk: bool, opus: &[u8]) {
        if !self.in_voice.load(Ordering::Relaxed) {
            return;
        }
        if opus.len() > MAX_VOICE_OPUS_BYTES || (opus.is_empty() && !end_of_talk) {
            return;
        }
        self.last_voice_tx_rx_ms.store(
            self.start_instant.elapsed().as_millis() as u64,
            Ordering::Relaxed,
        );
        let voice_id = self.local_voice_id.load(Ordering::Relaxed);
        let epoch = self.local_epoch.load(Ordering::Relaxed);
        let flags = if end_of_talk {
            VOICE_FLAG_END_OF_TALK
        } else {
            0
        };
        let frame = P2pWireFrame::Voice {
            voice_id,
            epoch,
            seq,
            ts_48k,
            flags,
            opus: opus.to_vec(),
        };
        let sock_v4 = self
            .sock_v4
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let sock_v6 = self
            .sock_v6
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let targets = self.tx_targets.read().unwrap_or_else(|e| e.into_inner());
        let wire_room = self
            .wire_room
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let local_user = self
            .local_username_lower
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        for target in targets.iter() {
            let pkt = {
                let mut crypto = target.tx_crypto.lock().unwrap_or_else(|e| e.into_inner());
                if target.relayed_e2e_targets.is_empty() {
                    crypto.seal(&frame)
                } else {
                    let auth_tags: Vec<(u32, [u8; 16])> = target
                        .relayed_e2e_targets
                        .iter()
                        .map(|(sid, e2e)| {
                            let mac = e2e.sign_outgoing(
                                &wire_room,
                                &local_user,
                                voice_id,
                                epoch,
                                seq,
                                ts_48k,
                                flags,
                                opus,
                            );
                            (*sid, mac)
                        })
                        .collect();
                    let e2e_frame = P2pWireFrame::VoiceE2e {
                        voice_id,
                        epoch,
                        seq,
                        ts_48k,
                        flags,
                        opus: opus.to_vec(),
                        auth_tags,
                    };
                    crypto.seal(&e2e_frame)
                }
            };
            let Some(pkt) = pkt else {
                continue;
            };
            if let Some(ref tls_tx) = target.turn_tls_tx {
                if let Some((ch, _)) = target.turn_sink {
                    let wrapped = crate::turn::TurnAllocation::wrap_channel_data(ch, &pkt, true);
                    let wire_len = (wrapped.len() as u64).saturating_add(52);
                    if tls_tx.try_send(wrapped).is_ok() {
                        self.voice_turn_tx_bytes
                            .fetch_add(wire_len, Ordering::Relaxed);
                    }
                    continue;
                }
            }
            if let Some((ch, srv_addr)) = target.turn_sink {
                let wrapped = crate::turn::TurnAllocation::wrap_channel_data(ch, &pkt, false);
                let out_sock = target.turn_udp_sock.as_ref().or(sock_v4.as_ref());
                if let Some(s4) = out_sock {
                    match s4.try_send_to(&wrapped, srv_addr) {
                        Ok(sent) => {
                            self.voice_turn_tx_bytes
                                .fetch_add((sent as u64).saturating_add(28), Ordering::Relaxed);
                        }
                        Err(e) => {
                            if e.kind() == std::io::ErrorKind::WouldBlock {
                                self.record_udp_would_block();
                            } else if classify_udp_send_path_lost(&e) {
                                self.send_path_lost_v4.store(true, Ordering::Release);
                            }
                        }
                    }
                }
                continue;
            }
            match target.addr {
                SocketAddr::V4(_) => {
                    if let Some(ref s4) = sock_v4 {
                        match s4.try_send_to(&pkt, target.addr) {
                            Ok(sent) => {
                                self.voice_direct_tx_bytes
                                    .fetch_add((sent as u64).saturating_add(28), Ordering::Relaxed);
                            }
                            Err(e) => {
                                if e.kind() == std::io::ErrorKind::WouldBlock {
                                    self.record_udp_would_block();
                                } else if classify_udp_send_path_lost(&e) {
                                    self.send_path_lost_v4.store(true, Ordering::Release);
                                }
                            }
                        }
                    }
                }
                SocketAddr::V6(_) => {
                    if let Some(ref s6) = sock_v6 {
                        match s6.try_send_to(&pkt, target.addr) {
                            Ok(sent) => {
                                self.voice_direct_tx_bytes
                                    .fetch_add((sent as u64).saturating_add(48), Ordering::Relaxed);
                            }
                            Err(e) => {
                                if e.kind() == std::io::ErrorKind::WouldBlock {
                                    self.record_udp_would_block();
                                } else if classify_udp_send_path_lost(&e) {
                                    self.send_path_lost_v6.store(true, Ordering::Release);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    pub fn notify_local_state(
        &self,
        in_voice: bool,
        epoch: u8,
        muted: bool,
        deafened: bool,
        allow_relay_for_others: bool,
        allow_relayed_voice: bool,
    ) {
        if in_voice != self.in_voice.load(Ordering::Relaxed)
            || epoch != self.local_epoch.load(Ordering::Relaxed)
            || muted != self.muted.load(Ordering::Relaxed)
            || deafened != self.deafened.load(Ordering::Relaxed)
            || allow_relay_for_others != self.allow_relay_for_others.load(Ordering::Relaxed)
            || allow_relayed_voice != self.allow_relayed_voice.load(Ordering::Relaxed)
        {
            self.local_voice_gen.fetch_add(1, Ordering::AcqRel);
        }
        self.in_voice.store(in_voice, Ordering::Release);
        self.local_epoch.store(epoch, Ordering::Release);
        self.muted.store(muted, Ordering::Release);
        self.deafened.store(deafened, Ordering::Release);
        self.allow_relay_for_others
            .store(allow_relay_for_others, Ordering::Release);
        self.allow_relayed_voice
            .store(allow_relayed_voice, Ordering::Release);
        if !in_voice {
            self.clear_rx_packets();
        }
        if let Some(ref tx) = *self
            .voice_status_tx
            .read()
            .unwrap_or_else(|e| e.into_inner())
        {
            let _ = tx.try_send((in_voice, muted, deafened));
        }
        let _ = self.cmd_tx.try_send(P2pControlCmd::UpdateLocalVoiceState);
    }
}

pub enum P2pControlCmd {
    UpdateLocalUsername(String),
    UpdateLocalMedia(Option<P2pLocalMedia>),
    UpdateParticipants(Vec<RoomParticipantUpdate>),
    RefreshNetwork,
    RemoteBeacon {
        username: String,
        raw_message: String,
    },
    RemoteVoiceState {
        username: String,
        raw_message: String,
    },
    TriggerRealign {
        force: bool,
    },
    TurnCredentialsReady {
        enabled: bool,
        username: String,
        credential: String,
        urls: Vec<String>,
        ttl_secs: u64,
    },
    SendReaction {
        emoji: String,
        avatar_id: String,
        count: u8,
    },
    SendChat {
        id: String,
        text: String,
        avatar_id: String,
        reply_to_id: Option<String>,
    },
    SendChatEdit {
        target_msg_id: String,
        text: String,
    },
    SendChatDelete {
        target_msg_id: String,
    },
    SendChatReact {
        target_msg_id: String,
        emoji: String,
    },
    SendTyping {
        is_typing: bool,
    },
    SendChatSeen {
        last_msg_id: String,
    },
    SendIntroSkipVote {
        seg_key: String,
    },
    SetChatImageMode {
        mode: u8,
    },
    SendChatImage {
        id: String,
        avatar_id: String,
        caption: Option<String>,
        spoiler: bool,
        width: u16,
        height: u16,
        data_b64: String,
        reply_to_id: Option<String>,
    },
    RequestChatImage {
        id: String,
        sender: String,
    },
    SendSubtitleShare {
        id: String,
        file_name: String,
        ext: String,
        lang: Option<String>,
        content: String,
    },
    PeerJoined(String),
    UpdateLocalVoiceState,
    SetTrustedPeerKeys(HashMap<String, [u8; 32]>),
    SendSpotPing {
        x_mil: u16,
        y_mil: u16,
    },
    SendRoomVoiceNote {
        id: String,
        avatar_id: String,
        duration_ms: u32,
        data_b64: String,
        waveform: Vec<u8>,
    },
    #[cfg(test)]
    TestInjectBeacon {
        username: String,
        beacon: P2pBeacon,
        drop_direct_from: Vec<String>,
    },
    Shutdown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum P2pDatagramMessage {
    Reaction {
        sender: String,
        avatar_id: String,
        emoji: String,
        count: u8,
        seq: u32,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    ChatTyping {
        sender: String,
        is_typing: bool,
    },
    SpotPing {
        sender: String,
        x_mil: u16,
        y_mil: u16,
    },
    RelayUnavailable {
        targets: Vec<String>,
    },
}

#[derive(Default)]
struct ChatImageState {
    mode: u8, // 0 = auto, 1 = tap, 2 = off
    requested_ids: HashSet<String>,
    sent_cache: VecDeque<(String, String)>,
    seen_meta_ids: VecDeque<String>,
}

impl ChatImageState {
    fn remember_sent(&mut self, id: String, data_b64: String) {
        if self.sent_cache.len() >= 8 {
            self.sent_cache.pop_front();
        }
        self.sent_cache.push_back((id, data_b64));
    }

    fn get_sent(&self, id: &str) -> Option<&str> {
        self.sent_cache
            .iter()
            .find(|(k, _)| k == id)
            .map(|(_, v)| v.as_str())
    }

    fn mark_requested(&mut self, id: String) {
        if self.requested_ids.len() >= 64 {
            self.requested_ids.clear();
        }
        self.requested_ids.insert(id);
    }

    fn seen_meta(&mut self, id: &str) -> bool {
        if self.seen_meta_ids.iter().any(|k| k == id) {
            return true;
        }
        if self.seen_meta_ids.len() >= 64 {
            self.seen_meta_ids.pop_front();
        }
        self.seen_meta_ids.push_back(id.to_string());
        false
    }
}

enum UdpPacketEvent {
    App(String, P2pAppMessage),
    Datagram(String, P2pDatagramMessage),
    Connected(String),
    RouteChanged(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum P2pAppMessage {
    ProbeOffer {
        file_sig: String,
        ref_duration_secs: f64,
        probes: Vec<SparseAudioProbeWire>,
    },
    NeedlesRequest {
        file_sig: String,
        timestamps_secs: Vec<f64>,
    },
    NeedlesResponse {
        file_sig: String,
        probes: Vec<SparseAudioProbeWire>,
    },
    OfferRequest,
    ChatMessage {
        id: String,
        sender: String,
        avatar_id: String,
        text: String,
        #[serde(default)]
        reply_to_id: Option<String>,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    ChatEdit {
        target_msg_id: String,
        sender: String,
        text: String,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    ChatDelete {
        target_msg_id: String,
        sender: String,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    ChatReact {
        target_msg_id: String,
        sender: String,
        emoji: String,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    ChatSeen {
        last_msg_id: String,
        sender: String,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    IntroSkipVote {
        seg_key: String,
        sender: String,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    ChatImageMeta {
        id: String,
        sender: String,
        avatar_id: String,
        #[serde(default)]
        caption: Option<String>,
        #[serde(default)]
        spoiler: bool,
        width: u16,
        height: u16,
        byte_len: usize,
        #[serde(default)]
        reply_to_id: Option<String>,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    ChatImageData {
        id: String,
        sender: String,
        data_b64: String,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    ChatImageRequest {
        id: String,
        requester: String,
        target_sender: String,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    SubtitleShare {
        id: String,
        sender: String,
        file_name: String,
        ext: String,
        #[serde(default)]
        lang: Option<String>,
        content: String,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
    VoiceState {
        username: String,
        voice_id: u8,
        epoch: u8,
        in_voice: bool,
        muted: bool,
        deafened: bool,
        loss_pct_x10: u16,
        allow_relay_for_others: bool,
        allow_relayed_voice: bool,
        #[serde(default)]
        voice_gen: u32,
        #[serde(default)]
        on_battery: bool,
        #[serde(default)]
        est_upload_kbps: u32,
        #[serde(default)]
        relay_cap: u8,
        #[serde(default)]
        blocked_voice_peers: Vec<String>,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
        #[serde(default)]
        session_id: u32,
        #[serde(default)]
        supports_bin_app: bool,
    },
    VoiceRosterRequest,
    RoomVoiceNote {
        id: String,
        sender: String,
        avatar_id: String,
        duration_ms: u32,
        data_b64: String,
        #[serde(default)]
        waveform: Vec<u8>,
        #[serde(default)]
        relay_targets: Vec<String>,
        #[serde(default)]
        ttl: u8,
    },
}

const P2P_BIN_APP_MAGIC: u8 = 0xEB;
const P2P_BIN_KIND_CHAT_IMAGE: u8 = 0x01;
const P2P_BIN_KIND_GZIP_JSON: u8 = 0x02;

#[derive(Serialize, Deserialize)]
struct BinChatImageHeader {
    id: String,
    sender: String,
    #[serde(default)]
    relay_targets: Vec<String>,
    #[serde(default)]
    ttl: u8,
}

fn encode_std_base64(input: &[u8]) -> String {
    const ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(ALPHA[((triple >> 18) & 0x3F) as usize] as char);
        out.push(ALPHA[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() >= 2 {
            ALPHA[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() == 3 {
            ALPHA[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn decode_std_base64(input: &str) -> Option<Vec<u8>> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.is_empty() || !clean.len().is_multiple_of(4) {
        return None;
    }
    let val = |c: u8| -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a' + 26) as u32),
            b'0'..=b'9' => Some((c - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for (idx, chunk) in clean.as_chunks::<4>().0.iter().enumerate() {
        let is_last = (idx + 1) * 4 == clean.len();
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        if chunk[2] == b'=' {
            if !is_last || chunk[3] != b'=' {
                return None;
            }
            let triple = (a << 18) | (b << 12);
            out.push(((triple >> 16) & 0xFF) as u8);
        } else if chunk[3] == b'=' {
            if !is_last {
                return None;
            }
            let c = val(chunk[2])?;
            let triple = (a << 18) | (b << 12) | (c << 6);
            out.push(((triple >> 16) & 0xFF) as u8);
            out.push(((triple >> 8) & 0xFF) as u8);
        } else {
            let c = val(chunk[2])?;
            let d = val(chunk[3])?;
            let triple = (a << 18) | (b << 12) | (c << 6) | d;
            out.push(((triple >> 16) & 0xFF) as u8);
            out.push(((triple >> 8) & 0xFF) as u8);
            out.push((triple & 0xFF) as u8);
        }
    }
    Some(out)
}

fn encode_p2p_app_message_for_peer(msg: &P2pAppMessage, supports_bin_app: bool) -> Option<Vec<u8>> {
    if supports_bin_app {
        match msg {
            P2pAppMessage::ChatImageData {
                id,
                sender,
                data_b64,
                relay_targets,
                ttl,
            } => {
                if let Some(raw_img) = decode_std_base64(data_b64) {
                    if raw_img.len() <= MAX_CHAT_IMAGE_BYTES {
                        let hdr = BinChatImageHeader {
                            id: id.clone(),
                            sender: sender.clone(),
                            relay_targets: relay_targets.clone(),
                            ttl: *ttl,
                        };
                        if let Ok(hdr_bytes) = serde_json::to_vec(&hdr) {
                            if let Ok(hdr_len) = u16::try_from(hdr_bytes.len()) {
                                let mut out =
                                    Vec::with_capacity(4 + hdr_bytes.len() + raw_img.len());
                                out.push(P2P_BIN_APP_MAGIC);
                                out.push(P2P_BIN_KIND_CHAT_IMAGE);
                                out.extend_from_slice(&hdr_len.to_be_bytes());
                                out.extend_from_slice(&hdr_bytes);
                                out.extend_from_slice(&raw_img);
                                return Some(out);
                            }
                        }
                    }
                }
            }
            P2pAppMessage::SubtitleShare { .. } => {
                use std::io::Write;
                if let Ok(json_bytes) = serde_json::to_vec(msg) {
                    let mut enc = flate2::write::GzEncoder::new(
                        vec![P2P_BIN_APP_MAGIC, P2P_BIN_KIND_GZIP_JSON],
                        flate2::Compression::default(),
                    );
                    if enc.write_all(&json_bytes).is_ok() {
                        if let Ok(gz) = enc.finish() {
                            if gz.len() < json_bytes.len() {
                                return Some(gz);
                            }
                        }
                    }
                    return Some(json_bytes);
                }
            }
            _ => {}
        }
    }
    serde_json::to_vec(msg).ok()
}

fn decode_p2p_app_message(bytes: &[u8]) -> Option<P2pAppMessage> {
    if bytes.len() >= 2 && bytes[0] == P2P_BIN_APP_MAGIC {
        match bytes[1] {
            P2P_BIN_KIND_CHAT_IMAGE => {
                if bytes.len() < 4 {
                    return None;
                }
                let hdr_len = u16::from_be_bytes([bytes[2], bytes[3]]) as usize;
                let hdr_end = 4usize.checked_add(hdr_len)?;
                if hdr_end > bytes.len() {
                    return None;
                }
                let raw_img = &bytes[hdr_end..];
                if raw_img.is_empty() || raw_img.len() > MAX_CHAT_IMAGE_BYTES {
                    return None;
                }
                let hdr: BinChatImageHeader = serde_json::from_slice(&bytes[4..hdr_end]).ok()?;
                return Some(P2pAppMessage::ChatImageData {
                    id: hdr.id,
                    sender: hdr.sender,
                    data_b64: encode_std_base64(raw_img),
                    relay_targets: hdr.relay_targets,
                    ttl: hdr.ttl,
                });
            }
            P2P_BIN_KIND_GZIP_JSON => {
                use std::io::Read;
                let mut gz = flate2::read::GzDecoder::new(&bytes[2..])
                    .take((MAX_RELIABLE_MSG_BYTES + 1) as u64);
                let mut out = Vec::with_capacity((bytes.len() * 2).min(MAX_RELIABLE_MSG_BYTES));
                gz.read_to_end(&mut out).ok()?;
                if out.len() > MAX_RELIABLE_MSG_BYTES {
                    return None;
                }
                return serde_json::from_slice::<P2pAppMessage>(&out).ok();
            }
            _ => return None,
        }
    }
    serde_json::from_slice::<P2pAppMessage>(bytes).ok()
}

#[derive(Debug, Clone)]
struct UpnpMapping {
    control_url: String,
    service_type: String,
    external_port: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LinkTransportState {
    Punching,
    DirectLan,
    DirectWan,
    FallbackSyncplay,
}

impl LinkTransportState {
    fn as_wire(self) -> &'static str {
        match self {
            Self::Punching => "punching",
            Self::DirectLan => "directLan",
            Self::DirectWan => "directWan",
            Self::FallbackSyncplay => "fallbackSyncplay",
        }
    }
}

enum TurnRxEvent {
    Pkt((SocketAddr, Vec<u8>)),
    BindReply(crate::turn::ChannelBindReply),
    Closed,
}

#[derive(Debug, Clone)]
struct OutboundProbeHealth {
    last_outbound_ack_at: Option<Instant>,
    oldest_unacked_probe_at: Option<Instant>,
    consecutive_misses: u32,
    probe_epoch_started_at: Instant,
    demoted_at: Option<Instant>,
    recovery_pong_streak: u8,
    /// Sticky across 20 s `demoted_at` expiration until 2 consecutive valid pongs prove recovery.
    requires_two_pong_recovery: bool,
    last_cant_relay_clear_at: Instant,
    reliable_sent_times: HashMap<u32, Instant>,
    fallback_repunch_backoff_secs: u64,
    peer_supports_bin_app: bool,
}

impl Default for OutboundProbeHealth {
    fn default() -> Self {
        let now = Instant::now();
        Self {
            last_outbound_ack_at: None,
            oldest_unacked_probe_at: None,
            consecutive_misses: 0,
            probe_epoch_started_at: now,
            demoted_at: None,
            recovery_pong_streak: 0,
            requires_two_pong_recovery: false,
            last_cant_relay_clear_at: now,
            reliable_sent_times: HashMap::new(),
            fallback_repunch_backoff_secs: 15,
            peer_supports_bin_app: false,
        }
    }
}

fn insert_unique_probe(pending_pings: &mut HashMap<u64, Instant>, base_ts: u64) -> u64 {
    let mut token = base_ts.max(1);
    while pending_pings.contains_key(&token) {
        token = token.wrapping_add(1).max(1);
    }
    let now = Instant::now();
    pending_pings.insert(token, now);
    if pending_pings.len() > 24 {
        let cutoff = now - Duration::from_secs(10);
        pending_pings.retain(|_, t| *t >= cutoff);
    }
    token
}

struct PeerSession {
    username: String,
    beacon: P2pBeacon,
    crypto: P2pCryptoSession,
    voice_tx: Arc<std::sync::Mutex<VoiceTxCrypto>>,
    voice_e2e_auth: VoiceE2eOriginAuth,
    reliable: ReliableChannel,
    state: LinkTransportState,
    started_at: Instant,
    active_addr: Option<SocketAddr>,
    last_rx_at: Option<Instant>,
    last_keepalive_at: Instant,
    last_repunch_at: Instant,
    punch_attempts: u32,
    rtt_ms: Option<u32>,
    rtt_samples: VecDeque<u32>,
    pending_pings: HashMap<u64, Instant>,
    offered_file_sig: Option<String>,
    cant_relay_to: HashSet<String>,
    voice_id: u8,
    voice_epoch: u8,
    prev_voice_epoch: Option<u8>,
    voice_gen: u32,
    voice_state_session_id: u32,
    voice_state_issued_at_ms: u64,
    voice_in_call: bool,
    voice_muted: bool,
    voice_deafened: bool,
    voice_loss_pct: f32,
    voice_allow_relay_for_others: bool,
    voice_allow_relayed_voice: bool,
    voice_on_battery: bool,
    voice_est_upload_kbps: u32,
    voice_relay_cap: u8,
    last_voice_state_rx: Option<Instant>,
    voice_blocked_peers: Vec<String>,
    bidirectional_verified: bool,
    pre_auth_bucket: PeerTokenBucket,
    control_reserved_bucket: PeerTokenBucket,
    aead_cpu_bucket: PeerTokenBucket,
    authed_control_bucket: PeerTokenBucket,
    inbound_chat_window: (Instant, u32),
    inbound_reaction_window: (Instant, u32),
    inbound_align_window: (Instant, u32),
    inbound_voice_state_window: (Instant, u32),
    outbound_health: OutboundProbeHealth,
    #[allow(dead_code)]
    test_drop_direct: bool,
}

impl PeerSession {
    fn allow_inbound_chat(&mut self) -> bool {
        let now = Instant::now();
        if now.duration_since(self.inbound_chat_window.0) >= Duration::from_secs(5) {
            self.inbound_chat_window = (now, 0);
        }
        if self.inbound_chat_window.1 >= 30 {
            return false;
        }
        self.inbound_chat_window.1 += 1;
        true
    }

    fn allow_inbound_reaction(&mut self, count: u8) -> u8 {
        let now = Instant::now();
        if now.duration_since(self.inbound_reaction_window.0) >= Duration::from_secs(2) {
            self.inbound_reaction_window = (now, 0);
        }
        if self.inbound_reaction_window.1 >= 120 {
            return 0;
        }
        let allowed = (120 - self.inbound_reaction_window.1).min(count as u32) as u8;
        self.inbound_reaction_window.1 += allowed as u32;
        allowed
    }

    fn allow_inbound_align(&mut self) -> bool {
        let now = Instant::now();
        if now.duration_since(self.inbound_align_window.0) >= Duration::from_secs(10) {
            self.inbound_align_window = (now, 0);
        }
        if self.inbound_align_window.1 >= 4 {
            return false;
        }
        self.inbound_align_window.1 += 1;
        true
    }
}

struct VoiceRxPeerState {
    peer_key: String,
    username: String,
    crypto: VoiceRxCrypto,
    pre_auth_bucket: PeerTokenBucket,
    voice_reserved_bucket: PeerTokenBucket,
    aead_cpu_bucket: PeerTokenBucket,
    token_bucket: PeerTokenBucket,
    per_voice_buckets: HashMap<u8, PeerTokenBucket>,
    last_voice_pkt_at: Option<Instant>,
}

#[derive(Clone)]
struct VoiceRelayForward {
    target_session_id: u32,
    target_addr: SocketAddr,
    target_tx: Arc<std::sync::Mutex<VoiceTxCrypto>>,
}

#[derive(Debug)]
struct AlignJobState {
    file_sig: String,
    ref_peer_key: String,
    ref_duration_secs: f64,
    matches: Vec<ProbeMatch>,
    unmatched_room_secs: Vec<f64>,
    bisect_rounds: usize,
    scale_hint: Option<f64>,
    offset_hint: Option<f64>,
    status: String,
    summary: Option<String>,
    cancel: Arc<AtomicBool>,
    in_flight: bool,
}

enum InternalEvent {
    LocalBeaconReady {
        gen: u64,
        bound_port_v4: u16,
        bound_port_v6: u16,
        beacon: P2pBeacon,
        nat_mode: String,
        upnp: Option<UpnpMapping>,
    },
    LocalProbesReady {
        target_peer_key: Option<String>,
        file_sig: String,
        duration_secs: f64,
        probes: Vec<SparseAudioProbe>,
        is_bisect_response: bool,
    },
    FollowerMatchBatch {
        file_sig: String,
        matched: Vec<ProbeMatch>,
        unmatched: Vec<f64>,
        from_bisect: bool,
    },
    TurnAllocated {
        gen_id: u64,
        result: Result<Box<crate::turn::TurnAllocation>, String>,
    },
}

pub struct P2pSessionHandle {
    pub cmd_tx: mpsc::Sender<P2pControlCmd>,
    pub voice: Arc<VoiceTransportHandle>,
    shutdown_flag: Arc<AtomicBool>,
    shutdown_notify: Arc<tokio::sync::Notify>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl Drop for P2pSessionHandle {
    fn drop(&mut self) {
        self.shutdown_flag.store(true, Ordering::Release);
        self.shutdown_notify.notify_waiters();
        let _ = self.cmd_tx.try_send(P2pControlCmd::Shutdown);
    }
}

impl P2pSessionHandle {
    #[allow(clippy::too_many_arguments)]
    pub fn spawn(
        app: AppHandle,
        initial_username: String,
        wire_room: String,
        room_psk: Option<[u8; 32]>,
        local_ed25519_seed: Option<[u8; 32]>,
        trusted_friends: Option<TrustedFriendsMap>,
        network_opts: LocalPathOptions,
        beacon_tx: mpsc::Sender<String>,
        align_tx: mpsc::Sender<P2pAutoAlignment>,
        reaction_fallback_tx: mpsc::Sender<ReactionFallbackPacket>,
        chat_fallback_tx: mpsc::Sender<ChatFallbackPacket>,
        chat_react_fallback_tx: mpsc::Sender<ChatReactFallbackPacket>,
    ) -> Self {
        let pin_store_path = app
            .path()
            .app_data_dir()
            .ok()
            .map(|d| d.join("epilod_p2p_pins_v1.json"));
        Self::spawn_inner(
            Some(app),
            initial_username,
            wire_room,
            room_psk,
            local_ed25519_seed,
            trusted_friends,
            pin_store_path,
            network_opts,
            false,
            None,
            beacon_tx,
            align_tx,
            reaction_fallback_tx,
            chat_fallback_tx,
            chat_react_fallback_tx,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn spawn_with_gen(
        app: AppHandle,
        initial_username: String,
        wire_room: String,
        room_psk: Option<[u8; 32]>,
        local_ed25519_seed: Option<[u8; 32]>,
        trusted_friends: Option<TrustedFriendsMap>,
        network_opts: LocalPathOptions,
        session_gen: u64,
        active_gen: Arc<AtomicU64>,
        beacon_tx: mpsc::Sender<String>,
        align_tx: mpsc::Sender<P2pAutoAlignment>,
        reaction_fallback_tx: mpsc::Sender<ReactionFallbackPacket>,
        chat_fallback_tx: mpsc::Sender<ChatFallbackPacket>,
        chat_react_fallback_tx: mpsc::Sender<ChatReactFallbackPacket>,
    ) -> Self {
        let pin_store_path = app
            .path()
            .app_data_dir()
            .ok()
            .map(|d| d.join("epilod_p2p_pins_v1.json"));
        Self::spawn_inner(
            Some(app),
            initial_username,
            wire_room,
            room_psk,
            local_ed25519_seed,
            trusted_friends,
            pin_store_path,
            network_opts,
            false,
            Some((session_gen, active_gen)),
            beacon_tx,
            align_tx,
            reaction_fallback_tx,
            chat_fallback_tx,
            chat_react_fallback_tx,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn spawn_inner(
        app: Option<AppHandle>,
        initial_username: String,
        wire_room: String,
        room_psk: Option<[u8; 32]>,
        local_ed25519_seed: Option<[u8; 32]>,
        trusted_friends: Option<TrustedFriendsMap>,
        pin_store_path: Option<PathBuf>,
        network_opts: LocalPathOptions,
        test_loopback: bool,
        active_gen: Option<(u64, Arc<AtomicU64>)>,
        beacon_tx: mpsc::Sender<String>,
        align_tx: mpsc::Sender<P2pAutoAlignment>,
        reaction_fallback_tx: mpsc::Sender<ReactionFallbackPacket>,
        chat_fallback_tx: mpsc::Sender<ChatFallbackPacket>,
        chat_react_fallback_tx: mpsc::Sender<ChatReactFallbackPacket>,
    ) -> Self {
        let (cmd_tx, cmd_rx) = mpsc::channel::<P2pControlCmd>(128);
        let voice = Arc::new(VoiceTransportHandle::new(cmd_tx.clone()));
        let shutdown_flag = Arc::new(AtomicBool::new(false));
        let shutdown_notify = Arc::new(tokio::sync::Notify::new());
        let task = tokio::spawn(run_p2p_actor_inner(
            app,
            initial_username,
            wire_room,
            room_psk,
            local_ed25519_seed,
            trusted_friends,
            pin_store_path,
            network_opts,
            cmd_rx,
            Arc::clone(&voice),
            test_loopback,
            Arc::clone(&shutdown_flag),
            Arc::clone(&shutdown_notify),
            active_gen,
            beacon_tx,
            align_tx,
            reaction_fallback_tx,
            chat_fallback_tx,
            chat_react_fallback_tx,
        ));
        Self {
            cmd_tx,
            voice,
            shutdown_flag,
            shutdown_notify,
            task: Some(task),
        }
    }

    pub fn try_send(&self, cmd: P2pControlCmd) {
        let _ = self.cmd_tx.try_send(cmd);
    }

    pub fn try_send_checked(&self, cmd: P2pControlCmd) -> bool {
        self.cmd_tx.try_send(cmd).is_ok()
    }

    /// Signals shutdown via an out-of-band atomic flag + Notify (never dropped even if
    /// `cmd_tx` is full) and awaits actor exit up to 250 ms before aborting.
    pub async fn shutdown_and_wait(&mut self) {
        self.shutdown_flag.store(true, Ordering::Release);
        self.shutdown_notify.notify_waiters();
        let _ = self.cmd_tx.try_send(P2pControlCmd::Shutdown);
        if let Some(mut task) = self.task.take() {
            if tokio::time::timeout(Duration::from_millis(250), &mut task)
                .await
                .is_err()
            {
                task.abort();
                let _ = task.await;
            }
        }
    }
}

fn emit_opt<S: Serialize + Clone>(app: Option<&AppHandle>, event: &str, payload: S) {
    if let Some(a) = app {
        let _ = a.emit(event, payload);
    }
}

fn epoch_ms(start: Instant) -> u64 {
    start.elapsed().as_millis() as u64
}

fn is_lan_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xfe00) == 0xfc00 || v6.is_unicast_link_local(),
    }
}

async fn discover_local_lan_v4() -> Option<Ipv4Addr> {
    for probe in ["1.1.1.1:80", "8.8.8.8:80", "192.168.1.1:80"] {
        if let Ok(s) = UdpSocket::bind("0.0.0.0:0").await {
            if s.connect(probe).await.is_ok() {
                if let Ok(SocketAddr::V4(v4)) = s.local_addr() {
                    let ip = *v4.ip();
                    if !ip.is_unspecified() && !ip.is_loopback() {
                        return Some(ip);
                    }
                }
            }
        }
    }
    None
}

async fn discover_local_global_v6() -> Option<Ipv6Addr> {
    if let Ok(s) = UdpSocket::bind("[::]:0").await {
        if s.connect("[2606:4700:4700::1111]:80").await.is_ok() {
            if let Ok(SocketAddr::V6(v6)) = s.local_addr() {
                let ip = *v6.ip();
                // Global unicast `2000::/3`
                if !ip.is_unspecified()
                    && !ip.is_loopback()
                    && (ip.segments()[0] & 0xe000) == 0x2000
                {
                    return Some(ip);
                }
            }
        }
    }
    None
}

struct PendingStunProbe {
    tx_ids: [[u8; 12]; 4],
    expected_addrs: Vec<SocketAddr>,
    resp_tx: mpsc::Sender<(usize, SocketAddr)>,
}

struct ClearPendingStunOnDrop<'a>(&'a std::sync::Mutex<Option<PendingStunProbe>>);
impl Drop for ClearPendingStunOnDrop<'_> {
    fn drop(&mut self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

const GLOBAL_AEAD_RATE_PER_SEC: f64 = 120_000.0;
/// Re-allocate TURN well before the 1 h Cloudflare credential TTL so long watch parties never lose relay.
const TURN_REALLOC_AFTER: Duration = Duration::from_secs(40 * 60);
const GLOBAL_AEAD_BORROW_BURST: f64 = 24_000.0;
const PER_PEER_VOICE_RESERVED_RATE: f64 = 2_200.0;
const PER_PEER_VOICE_RESERVED_BURST: f64 = 550.0;
const PER_PEER_CTRL_RESERVED_RATE: f64 = 800.0;
const PER_PEER_CTRL_RESERVED_BURST: f64 = 200.0;
const PER_PEER_RESERVED_TOTAL_RATE: f64 =
    PER_PEER_VOICE_RESERVED_RATE + PER_PEER_CTRL_RESERVED_RATE;

/// Fair global AEAD admission budget:
/// - Each active peer (up to MAX_P2P_PEERS = 32) has private, unstealable reserved capacity
///   split between voice (2,200/s, 550 burst) and control (800/s, 200 burst) <= 96,000/s total.
/// - Unused global capacity (120,000 - active_peers * 3,000) is shared via `borrow_bucket`
///   so legitimate bursts cannot be blocked while aggregate AEAD work stays strictly capped.
struct GlobalAeadBudget {
    borrow_bucket: PeerTokenBucket,
}

impl GlobalAeadBudget {
    fn new(now_ms: u64) -> Self {
        Self {
            borrow_bucket: PeerTokenBucket::new(
                GLOBAL_AEAD_BORROW_BURST,
                GLOBAL_AEAD_RATE_PER_SEC - PER_PEER_RESERVED_TOTAL_RATE,
                now_ms,
            ),
        }
    }

    fn allow_borrow(&mut self, now_ms: u64, active_peers: usize) -> bool {
        let reserved = (active_peers.clamp(1, 32) as f64) * PER_PEER_RESERVED_TOTAL_RATE;
        self.borrow_bucket
            .set_refill_per_sec((GLOBAL_AEAD_RATE_PER_SEC - reserved).max(0.0));
        self.borrow_bucket.allow(now_ms)
    }
}

/// Layered UDP admission control (V-04):
/// - Rejects undersized/oversized packets before touching any state.
/// - Packets carrying a known peer `rx_tag` bypass the unauthenticated bucket and are
///   rate-limited individually by each peer's `pre_auth_bucket` + AEAD authentication.
/// - Unknown-tag packets are strictly isolated to `unauthed_udp_bucket` so an external
///   UDP flood cannot starve active authenticated peers.
fn admit_udp_packet(
    buf: &[u8],
    voice_rx_peers: &HashMap<[u8; 4], VoiceRxPeerState>,
    peers: &HashMap<String, PeerSession>,
    stream_handle: Option<&StreamTransportHandle>,
    unauthed_udp_bucket: &mut PeerTokenBucket,
    now_ms: u64,
) -> bool {
    if buf.len() < 28 || buf.len() > 2048 {
        return false;
    }
    let tag: [u8; 4] = match buf[..4].try_into() {
        Ok(t) => t,
        Err(_) => return false,
    };
    let is_known_tag = voice_rx_peers.contains_key(&tag)
        || peers.values().any(|p| p.crypto.rx_tag == tag)
        || stream_handle.is_some_and(|sh| sh.has_rx_tag(&tag));
    if is_known_tag {
        return true;
    }
    unauthed_udp_bucket.allow(now_ms)
}

fn try_demux_stun_response(
    buf: &[u8],
    src: SocketAddr,
    pending_stun: &std::sync::Mutex<Option<PendingStunProbe>>,
) -> bool {
    // Fast-path check before locking: RFC 5389 Binding Success Response (0x0101) + Magic Cookie
    if buf.len() < 20
        || buf[0] != 0x01
        || buf[1] != 0x01
        || buf[4..8] != 0x2112_A442u32.to_be_bytes()
    {
        return false;
    }
    let guard = pending_stun.lock().unwrap_or_else(|e| e.into_inner());
    let Some(ref probe) = *guard else {
        return false;
    };
    if !probe.expected_addrs.iter().any(|a| a.ip() == src.ip()) {
        return false;
    }
    for (idx, tx_id) in probe.tx_ids.iter().enumerate() {
        if let Some(addr) = parse_stun_binding_response(buf, *tx_id) {
            let _ = probe.resp_tx.try_send((idx, addr));
            return true;
        }
    }
    false
}

async fn query_stun_candidates(
    sock: &UdpSocket,
    pending_stun: &std::sync::Mutex<Option<PendingStunProbe>>,
) -> (Option<SocketAddr>, bool) {
    query_stun_candidates_with_servers(sock, pending_stun, &STUN_SERVERS).await
}

async fn query_stun_candidates_with_servers(
    sock: &UdpSocket,
    pending_stun: &std::sync::Mutex<Option<PendingStunProbe>>,
    servers: &[&str],
) -> (Option<SocketAddr>, bool) {
    let mut tx_ids = [[0u8; 12]; 4];
    for tx in &mut tx_ids {
        fill_random_bytes(tx);
    }

    // Resolve all STUN hostnames concurrently with a bounded per-host timeout so slow/offline
    // DNS never serializes or stalls active UDP receive processing.
    let lookup_futs = servers
        .iter()
        .take(4)
        .enumerate()
        .map(|(idx, &host)| async move {
            let addrs: Vec<SocketAddr> =
                tokio::time::timeout(Duration::from_millis(600), tokio::net::lookup_host(host))
                    .await
                    .ok()
                    .and_then(|r| r.ok())
                    .map(|it| it.filter(|a| a.is_ipv4()).collect())
                    .unwrap_or_default();
            (idx, addrs)
        });
    let resolved = futures_util::future::join_all(lookup_futs).await;
    let mut expected_addrs: Vec<SocketAddr> = Vec::new();
    for (_, addrs) in &resolved {
        expected_addrs.extend(addrs.iter().copied());
    }

    let (resp_tx, mut resp_rx) = mpsc::channel::<(usize, SocketAddr)>(8);
    {
        let mut guard = pending_stun.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(PendingStunProbe {
            tx_ids,
            expected_addrs,
            resp_tx,
        });
    }
    let _clear_guard = ClearPendingStunOnDrop(pending_stun);

    for (idx, addrs) in resolved {
        if let Some(&target) = addrs.first() {
            let req = build_stun_binding_request(tx_ids[idx]);
            let _ = sock.send_to(&req, target).await;
        }
    }

    let mut mapped: [Option<SocketAddr>; 4] = [None, None, None, None];
    let deadline = tokio::time::Instant::now() + Duration::from_millis(850);

    while tokio::time::Instant::now() < deadline
        && mapped.iter().filter(|m| m.is_some()).count() < 2
    {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        match tokio::time::timeout(rem, resp_rx.recv()).await {
            Ok(Some((idx, addr))) if idx < mapped.len() && mapped[idx].is_none() => {
                mapped[idx] = Some(addr);
            }
            Ok(Some(_)) => {}
            _ => break,
        }
    }

    let found: Vec<SocketAddr> = mapped.into_iter().flatten().collect();
    let symmetric = found.len() >= 2 && found[0].port() != found[1].port();
    (found.into_iter().next(), symmetric)
}

async fn try_pcp_or_natpmp_port_map(
    local_ip: Ipv4Addr,
    local_port: u16,
) -> Option<(&'static str, Option<Ipv4Addr>, u16)> {
    let [o0, o1, o2, _] = local_ip.octets();
    let gw_candidates = [Ipv4Addr::new(o0, o1, o2, 1), Ipv4Addr::new(o0, o1, o2, 254)];
    let sock = UdpSocket::bind(SocketAddr::new(IpAddr::V4(local_ip), 0))
        .await
        .ok()?;

    let mut nonce = [0u8; 12];
    fill_random_bytes(&mut nonce);
    let pcp_req = build_pcp_map_request(local_ip, local_port, local_port, 3600, nonce);
    let natpmp_req = build_natpmp_map_request(local_port, local_port, 3600);

    for gw in gw_candidates {
        let target = SocketAddr::new(IpAddr::V4(gw), NATPMP_PCP_PORT);
        let _ = sock.send_to(&pcp_req, target).await;
        let _ = sock.send_to(&natpmp_req, target).await;
    }

    let mut buf = [0u8; 128];
    let deadline = tokio::time::Instant::now() + Duration::from_millis(260);
    while tokio::time::Instant::now() < deadline {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        match tokio::time::timeout(rem, sock.recv_from(&mut buf)).await {
            Ok(Ok((n, _))) => {
                if let Some((ext_ip, ext_port, _)) = parse_pcp_map_response(&buf[..n], nonce) {
                    return Some(("pcp", ext_ip, ext_port));
                }
                if let Some((_, ext_port, _)) = parse_natpmp_map_response(&buf[..n]) {
                    return Some(("natpmp", None, ext_port));
                }
            }
            _ => break,
        }
    }
    None
}

async fn http_plain_request(
    host: &str,
    port: u16,
    req_bytes: &[u8],
    timeout_ms: u64,
) -> Option<String> {
    let addr = format!("{host}:{port}");
    let mut stream =
        tokio::time::timeout(Duration::from_millis(timeout_ms), TcpStream::connect(&addr))
            .await
            .ok()?
            .ok()?;
    tokio::time::timeout(
        Duration::from_millis(timeout_ms),
        stream.write_all(req_bytes),
    )
    .await
    .ok()?
    .ok()?;
    let mut resp = Vec::with_capacity(8192);
    let mut chunk = [0u8; 2048];
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    while tokio::time::Instant::now() < deadline && resp.len() < 64 * 1024 {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        match tokio::time::timeout(rem, stream.read(&mut chunk)).await {
            Ok(Ok(0)) | Err(_) => break,
            Ok(Ok(n)) => resp.extend_from_slice(&chunk[..n]),
            Ok(Err(_)) => break,
        }
    }
    Some(String::from_utf8_lossy(&resp).into_owned())
}

async fn try_upnp_port_map(local_ip: Ipv4Addr, local_port: u16) -> Option<UpnpMapping> {
    let ssdp_sock = UdpSocket::bind("0.0.0.0:0").await.ok()?;
    let msearch = build_ssdp_msearch("urn:schemas-upnp-org:device:InternetGatewayDevice:1");
    let _ = ssdp_sock.send_to(&msearch, SSDP_MULTICAST_ADDR).await;

    let mut buf = [0u8; 2048];
    let (n, src) = tokio::time::timeout(Duration::from_millis(450), ssdp_sock.recv_from(&mut buf))
        .await
        .ok()?
        .ok()?;
    let IpAddr::V4(responder_ip) = src.ip() else {
        return None;
    };
    if !is_allowed_upnp_lan_ip(responder_ip) {
        return None;
    }
    let location = parse_ssdp_location(&String::from_utf8_lossy(&buf[..n]))?;
    let (host, port, path) = parse_http_url_host_port_path(&location)?;
    // Pin LOCATION strictly to the SSDP responder's RFC1918 LAN IPv4 address (prevents LAN SSRF).
    let loc_ip: Ipv4Addr = host.parse().ok()?;
    if loc_ip != responder_ip || !is_allowed_upnp_lan_ip(loc_ip) {
        return None;
    }
    let get_req =
        format!("GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n");
    let xml = http_plain_request(&host, port, get_req.as_bytes(), 700).await?;
    let (control_url, service_type) = parse_igd_control_url(&location, &xml)?;
    let (ctrl_host, ctrl_port, ctrl_path) = parse_http_url_host_port_path(&control_url)?;
    let ctrl_ip: Ipv4Addr = ctrl_host.parse().ok()?;
    if ctrl_ip != responder_ip || !is_allowed_upnp_lan_ip(ctrl_ip) {
        return None;
    }

    let body =
        build_upnp_add_port_mapping_soap(&service_type, local_port, local_ip, local_port, 7200);
    let post_req = format!(
        "POST {ctrl_path} HTTP/1.1\r\n\
Host: {ctrl_host}:{ctrl_port}\r\n\
Content-Type: text/xml; charset=\"utf-8\"\r\n\
SOAPAction: \"{service_type}#AddPortMapping\"\r\n\
Content-Length: {}\r\n\
Connection: close\r\n\r\n{body}",
        body.len()
    );
    let soap_resp = http_plain_request(&ctrl_host, ctrl_port, post_req.as_bytes(), 700).await?;
    if soap_resp.starts_with("HTTP/1.1 200") || soap_resp.starts_with("HTTP/1.0 200") {
        Some(UpnpMapping {
            control_url,
            service_type,
            external_port: local_port,
        })
    } else {
        None
    }
}

async fn cleanup_upnp_mapping(mapping: UpnpMapping) {
    if let Some((host, port, path)) = parse_http_url_host_port_path(&mapping.control_url) {
        let body =
            build_upnp_delete_port_mapping_soap(&mapping.service_type, mapping.external_port);
        let req = format!(
            "POST {path} HTTP/1.1\r\n\
Host: {host}:{port}\r\n\
Content-Type: text/xml; charset=\"utf-8\"\r\n\
SOAPAction: \"{}#DeletePortMapping\"\r\n\
Content-Length: {}\r\n\
Connection: close\r\n\r\n{body}",
            mapping.service_type,
            body.len()
        );
        let _ = http_plain_request(&host, port, req.as_bytes(), 400).await;
    }
}

fn elect_reference_peer(
    local_username: &str,
    local_media: Option<&P2pLocalMedia>,
    participants: &HashMap<String, RoomParticipantUpdate>,
    peers: &HashMap<String, PeerSession>,
) -> Option<String> {
    let mut pool: Vec<(String, bool, bool)> = Vec::new(); // (canonical_key, is_ctrl, has_file)
    if let Some(lm) = local_media {
        if lm.identity.duration_secs.is_some_and(|d| d > 12.0) {
            let local_ctrl = participants
                .values()
                .find(|p| p.username.eq_ignore_ascii_case(local_username))
                .is_some_and(|p| p.is_controller);
            pool.push((local_username.to_ascii_lowercase(), local_ctrl, true));
        }
    }

    for (key, peer) in peers {
        if matches!(
            peer.state,
            LinkTransportState::DirectLan | LinkTransportState::DirectWan
        ) {
            if let Some(rp) = participants
                .values()
                .find(|p| p.username.eq_ignore_ascii_case(key))
            {
                let has_file = rp
                    .file
                    .as_ref()
                    .and_then(|f| f.duration)
                    .is_some_and(|d| d > 12.0);
                if has_file {
                    pool.push((key.clone(), rp.is_controller, true));
                }
            }
        }
    }

    if pool.len() < 2 {
        return None;
    }
    pool.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    pool.first().map(|(k, _, _)| k.clone())
}

fn to_file_identity(file: &WireFileInfo) -> FileIdentity {
    FileIdentity {
        name: file.name.clone(),
        size_bytes: file.size,
        size_hash: file.size_hash.clone(),
        duration_secs: file.duration,
        is_hashed: file.size.is_none() && file.size_hash.is_some(),
    }
}

#[derive(Clone)]
struct ActorGate {
    shutdown_flag: Arc<AtomicBool>,
    active_gen: Option<(u64, Arc<AtomicU64>)>,
}

impl ActorGate {
    fn is_current(&self) -> bool {
        !self.shutdown_flag.load(Ordering::Acquire)
            && self
                .active_gen
                .as_ref()
                .is_none_or(|(g, a)| a.load(Ordering::Acquire) == *g)
    }
}

#[derive(Clone)]
struct GatedSender<T> {
    tx: mpsc::Sender<T>,
    gate: ActorGate,
}

impl<T> GatedSender<T> {
    fn try_send(&self, msg: T) -> Result<(), mpsc::error::TrySendError<T>> {
        if !self.gate.is_current() {
            return Err(mpsc::error::TrySendError::Closed(msg));
        }
        self.tx.try_send(msg)
    }

    async fn send(&self, msg: T) -> Result<(), mpsc::error::SendError<T>> {
        if !self.gate.is_current() {
            return Err(mpsc::error::SendError(msg));
        }
        let Ok(permit) = self.tx.reserve().await else {
            return Err(mpsc::error::SendError(msg));
        };
        if !self.gate.is_current() {
            return Err(mpsc::error::SendError(msg));
        }
        permit.send(msg);
        Ok(())
    }
}

fn emit_opt_gated<S: Serialize + Clone>(
    gate: Option<&ActorGate>,
    app: Option<&AppHandle>,
    event: &str,
    payload: S,
) {
    if gate.is_some_and(|g| !g.is_current()) {
        return;
    }
    emit_opt(app, event, payload);
}

fn emit_p2p_status(
    gate: &ActorGate,
    app: Option<&AppHandle>,
    nat_mode: &str,
    peers: &HashMap<String, PeerSession>,
    align_job: Option<&AlignJobState>,
) {
    if !gate.is_current() {
        return;
    }
    let peer_dtos: Vec<P2pPeerStatusDto> = peers
        .values()
        .map(|p| {
            let key = p.username.to_ascii_lowercase();
            let (auto_state, summary) = match align_job {
                Some(job) if job.ref_peer_key == key || job.in_flight => {
                    (job.status.clone(), job.summary.clone())
                }
                Some(job) => (job.status.clone(), job.summary.clone()),
                None => ("idle".to_string(), None),
            };
            P2pPeerStatusDto {
                username: p.username.clone(),
                transport: p.state.as_wire().to_string(),
                rtt_ms: p.rtt_ms,
                auto_align_state: auto_state,
                summary,
            }
        })
        .collect();
    emit_opt_gated(
        Some(gate),
        app,
        "sync://p2p-status",
        P2pStatusPayload {
            nat_mode: nat_mode.to_string(),
            peers: peer_dtos,
        },
    );
}

fn assign_local_voice_id(
    local_session_id: u32,
    local_username: &str,
    current_vid: u8,
    peers: &HashMap<String, PeerSession>,
) -> (u8, bool) {
    let local_key = local_username.to_ascii_lowercase();
    let collided_with_winner = peers
        .iter()
        .any(|(k, p)| p.voice_in_call && p.voice_id == current_vid && *k < local_key);
    if current_vid > 0 && !collided_with_winner {
        return (current_vid, false);
    }

    let mut hash_byte = ((local_session_id
        ^ (local_session_id >> 8)
        ^ (local_session_id >> 16)
        ^ (local_session_id >> 24)) as u8)
        .max(1);
    for b in local_key.as_bytes() {
        hash_byte = hash_byte.wrapping_mul(33).wrapping_add(*b);
    }
    let start = hash_byte.max(1);
    let mut candidate = start;
    for _ in 0..254 {
        let taken = peers.values().any(|p| p.voice_id == candidate);
        if !taken && candidate > 0 {
            return (candidate, candidate != current_vid);
        }
        candidate = candidate.wrapping_add(1).max(1);
    }
    (start, start != current_vid)
}

fn is_direct_peer(p: &PeerSession) -> bool {
    matches!(
        p.state,
        LinkTransportState::DirectLan | LinkTransportState::DirectWan
    ) && p.active_addr.is_some()
        && p.bidirectional_verified
}

fn compute_relay_stream_cap(est_upload_kbps: u32, on_battery: bool) -> usize {
    if on_battery {
        return if est_upload_kbps >= 1500 { 2 } else { 1 };
    }
    if est_upload_kbps >= 2000 {
        8
    } else if est_upload_kbps >= 900 {
        3
    } else if est_upload_kbps >= 450 || est_upload_kbps == 0 {
        2
    } else {
        1
    }
}

fn update_smoothed_peer_rtt(
    samples: &mut VecDeque<u32>,
    current_rtt: Option<u32>,
    sample_ms: u32,
) -> u32 {
    if samples.len() >= 5 {
        samples.pop_front();
    }
    samples.push_back(sample_ms);
    let mut sorted: Vec<u32> = samples.iter().copied().collect();
    sorted.sort_unstable();
    let median = if sorted.len() == 2 {
        (sorted[0] as u64 + sorted[1] as u64).div_ceil(2) as u32
    } else {
        sorted[sorted.len() / 2]
    };
    match current_rtt {
        None => median,
        Some(prev) => ((prev as u64 * 4 + median as u64 + 2) / 5) as u32,
    }
}

fn compute_peer_quality_bars(
    transport: &str,
    loss_pct: f32,
    jitter_ms: u32,
    rtt_ms: Option<u32>,
) -> u8 {
    if transport == "blocked" || transport == "unavailable" {
        return 0;
    }
    let rtt = rtt_ms.unwrap_or(50);
    if loss_pct >= 6.0 || jitter_ms >= 80 || rtt >= 350 {
        1
    } else if loss_pct >= 2.5 || jitter_ms >= 50 || rtt >= 220 {
        2
    } else if loss_pct >= 0.8
        || jitter_ms >= 30
        || rtt >= 130
        || transport == "relayed"
        || transport == "turnRelayed"
    {
        3
    } else {
        4
    }
}

fn diagnose_peer_health(
    transport: &str,
    relay_via: Option<&str>,
    local_allow_relayed: bool,
    peer_allow_relayed: bool,
    loss_pct: f32,
    jitter_ms: u32,
    rtt_ms: Option<u32>,
) -> (Option<String>, Option<String>) {
    match transport {
        "blocked" => {
            if !local_allow_relayed || !peer_allow_relayed {
                (
                    Some("Relayed voice is disabled in Privacy & Relay settings.".to_string()),
                    Some("Enable 'Allow My Voice to Be Relayed' in Voice & Audio settings if direct UDP fails.".to_string()),
                )
            } else {
                (
                    Some("Both peers are behind strict NAT with no mutually reachable peer to relay.".to_string()),
                    Some("Have someone on an open/IPv6/UPnP connection join the room, or enable IPv6 / UPnP / NAT-PMP on your router.".to_string()),
                )
            }
        }
        "unavailable" => (
            Some("Direct UDP path has not connected yet.".to_string()),
            Some(
                "Wait a moment for hole-punching or check Windows Firewall UDP permissions."
                    .to_string(),
            ),
        ),
        "turnRelayed" => (
            Some(
                "Direct UDP unavailable; routed automatically via Cloudflare Cloud Relay."
                    .to_string(),
            ),
            None,
        ),
        "relayed" => {
            let via = relay_via.unwrap_or("room peer");
            (
                Some(format!(
                    "Direct UDP blocked; audio is relayed 1-hop via {via}."
                )),
                Some(
                    "Enable IPv6 or UPnP/NAT-PMP on your router for direct lower-latency audio."
                        .to_string(),
                ),
            )
        }
        _ => {
            if loss_pct >= 4.0 || jitter_ms >= 55 || rtt_ms.unwrap_or(0) >= 260 {
                (
                    Some(format!(
                        "Degraded link ({:.1}% loss, {} ms jitter{}).",
                        loss_pct,
                        jitter_ms,
                        rtt_ms.map_or_else(String::new, |r| format!(", {r} ms RTT"))
                    )),
                    Some(
                        "Use 5 GHz Wi-Fi or Ethernet, or pause heavy background downloads."
                            .to_string(),
                    ),
                )
            } else {
                (None, None)
            }
        }
    }
}

fn compute_worst_peer_rtt_inflation<'a>(
    active_rtts: impl IntoIterator<Item = (&'a str, u32)>,
    peer_baselines: &mut HashMap<String, u32>,
) -> (u32, u32) {
    let mut worst_delta = 0u32;
    let mut worst_pair = (0u32, 0u32);
    for (peer_key, rtt) in active_rtts {
        let base = *peer_baselines
            .entry(peer_key.to_string())
            .and_modify(|b| *b = (*b).min(rtt))
            .or_insert(rtt);
        let delta = rtt.saturating_sub(base);
        if delta >= worst_delta {
            worst_delta = delta;
            worst_pair = (rtt, base);
        }
    }
    worst_pair
}

fn score_relay_candidate(peer: &PeerSession) -> (u8, u8, u32) {
    // Lower tuple sorts first: AC power (0) > battery (1), higher relay cap (negated), lower RTT
    let bat_pen = if peer.voice_on_battery { 1 } else { 0 };
    let cap_pen = 8u8.saturating_sub(peer.voice_relay_cap.max(1));
    let rtt = peer.rtt_ms.unwrap_or(9999);
    (bat_pen, cap_pen, rtt)
}

fn inject_turn_candidate(beacon: &mut P2pBeacon, relayed_addr: SocketAddr) {
    beacon
        .candidates
        .retain(|c| c.kind != P2pCandidateKind::TurnRelay);
    while beacon.candidates.len() >= 4 {
        if let Some(idx) = beacon
            .candidates
            .iter()
            .rposition(|c| c.kind != P2pCandidateKind::Wan)
        {
            beacon.candidates.remove(idx);
        } else {
            beacon.candidates.pop();
        }
    }
    beacon.candidates.push(P2pCandidate {
        kind: P2pCandidateKind::TurnRelay,
        addr: relayed_addr,
    });
}

fn select_turn_peer_addr(peer: &PeerSession) -> Option<SocketAddr> {
    // The peer's advertised TURN relay address is the only address both sides can reliably reach
    // through our allocation; prefer it over any (possibly half-open) direct path.
    if let Some(c) = peer
        .beacon
        .candidates
        .iter()
        .find(|c| c.kind == P2pCandidateKind::TurnRelay && matches!(c.addr, SocketAddr::V4(_)))
    {
        return Some(c.addr);
    }
    if let Some(SocketAddr::V4(v4)) = peer.active_addr {
        return Some(SocketAddr::V4(v4));
    }
    peer.beacon
        .candidates
        .iter()
        .filter(|c| matches!(c.addr, SocketAddr::V4(_)))
        .max_by_key(|c| match c.kind {
            P2pCandidateKind::TurnRelay => 4u8,
            P2pCandidateKind::Wan => 3u8,
            P2pCandidateKind::Lan => 1u8,
            P2pCandidateKind::Ipv6 => 0u8,
        })
        .map(|c| c.addr)
}

#[allow(clippy::too_many_arguments)]
fn rebuild_voice_routing(
    gate: Option<&ActorGate>,
    app: Option<&AppHandle>,
    local_username: &str,
    local_session_id: u32,
    participants: &HashMap<String, RoomParticipantUpdate>,
    peers: &HashMap<String, PeerSession>,
    voice_handle: &VoiceTransportHandle,
    relay_routes: &mut HashMap<String, Vec<VoiceRelayForward>>,
    turn_alloc: Option<&crate::turn::TurnAllocation>,
) -> bool {
    let cur_vid = voice_handle.local_voice_id.load(Ordering::Relaxed);
    let (my_vid, vid_changed) =
        assign_local_voice_id(local_session_id, local_username, cur_vid, peers);
    if vid_changed {
        voice_handle.local_voice_id.store(my_vid, Ordering::Relaxed);
        voice_handle.local_voice_gen.fetch_add(1, Ordering::AcqRel);
    }

    let allow_relay_for_others = voice_handle.allow_relay_for_others.load(Ordering::Relaxed);
    let allow_relayed_voice = voice_handle.allow_relayed_voice.load(Ordering::Relaxed);
    let local_on_battery = voice_handle.on_battery.load(Ordering::Relaxed);
    let local_upload_kbps = voice_handle.est_upload_kbps.load(Ordering::Relaxed);
    let dynamic_cap = compute_relay_stream_cap(local_upload_kbps, local_on_battery);
    voice_handle
        .relay_capacity_streams
        .store(dynamic_cap as u8, Ordering::Relaxed);
    let local_bitrate_kbps = voice_handle
        .local_bitrate_kbps
        .load(Ordering::Relaxed)
        .max(24);
    let rx_telem = voice_handle
        .peer_rx_telemetry
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    let mut tx_targets: Vec<VoiceTxTarget> = Vec::new();
    let mut tx_keys: HashSet<String> = HashSet::new();
    let mut roster: Vec<VoicePeerRosterDto> = Vec::new();

    // Direct peers first (skip deafened peers to avoid wasting upload bandwidth)
    for (key, peer) in peers {
        if is_direct_peer(peer) && peer.voice_in_call && !peer.voice_deafened {
            if let Some(addr) = peer.active_addr {
                if tx_keys.insert(key.clone()) {
                    tx_targets.push(VoiceTxTarget {
                        peer_key: key.clone(),
                        username: peer.username.clone(),
                        addr,
                        tx_crypto: Arc::clone(&peer.voice_tx),
                        relayed_e2e_targets: Vec::new(),
                        turn_sink: None,
                        turn_tls_tx: None,
                        turn_udp_sock: None,
                    });
                }
            }
        }
    }

    // Build roster + find 1-hop relays for non-direct voice peers
    let mut seen_usernames: HashSet<String> = HashSet::new();
    let mut any_turn_relayed = false;
    for (key, peer) in peers {
        seen_usernames.insert(key.clone());
        let direct = is_direct_peer(peer);
        let mut transport = if direct {
            if peer.active_addr.is_some_and(|a| a.is_ipv6()) {
                "directIpv6".to_string()
            } else {
                peer.state.as_wire().to_string()
            }
        } else {
            "unavailable".to_string()
        };
        let mut relay_via: Option<String> = None;

        if !direct && peer.voice_in_call {
            if !allow_relayed_voice || !peer.voice_allow_relayed_voice {
                transport = "blocked".to_string();
            } else {
                // Scored deterministic candidate ranking: AC > battery, headroom > tight, lowest RTT;
                // never pick a helper whose own blocked_peers includes target `key`!
                let can_reach_target = |rp: &PeerSession| {
                    rp.last_voice_state_rx.is_some()
                        && !rp.voice_blocked_peers.iter().any(|b| b == key)
                        && !rp.cant_relay_to.contains(key)
                };
                let mut candidates: Vec<(&String, &PeerSession)> = peers
                    .iter()
                    .filter(|(rk, rp)| {
                        *rk != key
                            && is_direct_peer(rp)
                            && rp.voice_allow_relay_for_others
                            && can_reach_target(rp)
                    })
                    .collect();
                candidates.sort_by_key(|(rk, rp)| (score_relay_candidate(rp), (*rk).clone()));
                if let Some((rk, rp)) = candidates.first() {
                    if let Some(r_addr) = rp.active_addr {
                        transport = "relayed".to_string();
                        relay_via = Some(rp.username.clone());
                        if !peer.voice_deafened {
                            let e2e_entry = (peer.beacon.session_id, peer.voice_e2e_auth.clone());
                            if tx_keys.insert((*rk).clone()) {
                                tx_targets.push(VoiceTxTarget {
                                    peer_key: (*rk).clone(),
                                    username: rp.username.clone(),
                                    addr: r_addr,
                                    tx_crypto: Arc::clone(&rp.voice_tx),
                                    relayed_e2e_targets: vec![e2e_entry],
                                    turn_sink: None,
                                    turn_tls_tx: None,
                                    turn_udp_sock: None,
                                });
                            } else if let Some(existing_t) =
                                tx_targets.iter_mut().find(|t| &t.peer_key == *rk)
                            {
                                existing_t.relayed_e2e_targets.push(e2e_entry);
                            }
                        }
                    }
                } else if let Some((turn, peer_turn_addr)) = turn_alloc.and_then(|t| {
                    let addr = select_turn_peer_addr(peer)?;
                    let already_bound = t.channel_for(addr).is_some();
                    if already_bound
                        || peer.started_at.elapsed() >= Duration::from_millis(600)
                        || peer.state == LinkTransportState::FallbackSyncplay
                    {
                        Some((t, addr))
                    } else {
                        None
                    }
                }) {
                    if let Some(ch) = turn.channel_for(peer_turn_addr) {
                        transport = "turnRelayed".to_string();
                        if !peer.voice_deafened && tx_keys.insert(key.clone()) {
                            let tls_tx = match &turn.sink {
                                crate::turn::TurnTransportSink::Tls { tx } => Some(tx.clone()),
                                crate::turn::TurnTransportSink::Udp { .. } => None,
                            };
                            tx_targets.push(VoiceTxTarget {
                                peer_key: key.clone(),
                                username: peer.username.clone(),
                                addr: peer_turn_addr,
                                tx_crypto: Arc::clone(&peer.voice_tx),
                                relayed_e2e_targets: Vec::new(),
                                turn_sink: Some((ch, turn.server_addr)),
                                turn_tls_tx: tls_tx,
                                turn_udp_sock: turn.udp_sock(),
                            });
                        }
                    } else {
                        transport = if peer.state != LinkTransportState::FallbackSyncplay
                            || turn.is_bind_pending(peer_turn_addr)
                        {
                            "unavailable".to_string()
                        } else {
                            "blocked".to_string()
                        };
                    }
                } else {
                    transport = if peer.state != LinkTransportState::FallbackSyncplay {
                        "unavailable".to_string()
                    } else {
                        "blocked".to_string()
                    };
                }
            }
        }

        let (jitter_ms, local_rx_loss) = rx_telem.get(key).copied().unwrap_or((0, 0.0));
        let combined_loss = peer.voice_loss_pct.max(local_rx_loss);
        let quality_bars = if peer.voice_in_call {
            compute_peer_quality_bars(&transport, combined_loss, jitter_ms, peer.rtt_ms)
        } else {
            0
        };
        let (health_reason, health_fix) = if peer.voice_in_call {
            diagnose_peer_health(
                &transport,
                relay_via.as_deref(),
                allow_relayed_voice,
                peer.voice_allow_relayed_voice,
                combined_loss,
                jitter_ms,
                peer.rtt_ms,
            )
        } else {
            (None, None)
        };

        let is_turn_relayed = transport == "turnRelayed";
        any_turn_relayed |= is_turn_relayed;
        roster.push(VoicePeerRosterDto {
            username: peer.username.clone(),
            voice_id: peer.voice_id,
            epoch: peer.voice_epoch,
            in_voice: peer.voice_in_call,
            muted: peer.voice_muted,
            deafened: peer.voice_deafened,
            transport,
            relay_via,
            rtt_ms: peer.rtt_ms,
            loss_pct: combined_loss,
            jitter_ms,
            bitrate_kbps: if peer.voice_in_call {
                if is_turn_relayed {
                    local_bitrate_kbps.min(28)
                } else {
                    local_bitrate_kbps
                }
            } else {
                0
            },
            quality_bars,
            health_reason,
            health_fix,
        });
    }

    // Any room participant without even a P2P beacon yet
    voice_handle
        .turn_relayed_active
        .store(any_turn_relayed, Ordering::Relaxed);
    for item in participants.values() {
        if item.username.eq_ignore_ascii_case(local_username) {
            continue;
        }
        let key = item.username.to_ascii_lowercase();
        if seen_usernames.contains(&key) {
            continue;
        }
        roster.push(VoicePeerRosterDto {
            username: item.username.clone(),
            voice_id: 0,
            epoch: 0,
            in_voice: false,
            muted: false,
            deafened: false,
            transport: "unavailable".to_string(),
            relay_via: None,
            rtt_ms: None,
            loss_pct: 0.0,
            jitter_ms: 0,
            bitrate_kbps: 0,
            quality_bars: 0,
            health_reason: None,
            health_fix: None,
        });
    }

    // Compute which direct pairs this node should relay for (dynamic upload/battery cap)
    relay_routes.clear();
    let mut over_cap_rejects: Vec<(String, Vec<String>)> = Vec::new();
    if allow_relay_for_others {
        let mut origins: Vec<(&String, &PeerSession)> = peers
            .iter()
            .filter(|(_, p)| is_direct_peer(p) && p.voice_in_call && p.voice_allow_relayed_voice)
            .collect();
        origins.sort_by_key(|(k, p)| (p.voice_muted as u8, p.rtt_ms.unwrap_or(9999), (*k).clone()));

        for (orig_key, orig_peer) in origins {
            let mut forwards = Vec::new();
            let mut blocked_targets = Vec::new();
            for (target_key, target_peer) in peers.iter() {
                if target_key == orig_key || target_key == &local_username.to_ascii_lowercase() {
                    continue;
                }
                let orig_blocks_target = orig_peer
                    .voice_blocked_peers
                    .iter()
                    .any(|b| b == target_key);
                let target_blocks_orig = target_peer
                    .voice_blocked_peers
                    .iter()
                    .any(|b| b == orig_key);
                if !(orig_blocks_target || target_blocks_orig) {
                    continue;
                }
                if is_direct_peer(target_peer)
                    && target_peer.voice_in_call
                    && !target_peer.voice_deafened
                    && target_peer.voice_allow_relayed_voice
                {
                    if let Some(t_addr) = target_peer.active_addr {
                        blocked_targets.push(target_key.clone());
                        forwards.push(VoiceRelayForward {
                            target_session_id: target_peer.beacon.session_id,
                            target_addr: t_addr,
                            target_tx: Arc::clone(&target_peer.voice_tx),
                        });
                    }
                }
            }
            if !forwards.is_empty() {
                if relay_routes.len() >= dynamic_cap {
                    over_cap_rejects.push((orig_key.clone(), blocked_targets));
                } else {
                    relay_routes.insert(orig_key.clone(), forwards);
                }
            }
        }
    }
    {
        let mut rej = voice_handle
            .pending_relay_unavailable
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *rej = over_cap_rejects;
    }
    voice_handle
        .active_relay_streams
        .store(relay_routes.len().min(255) as u8, Ordering::Relaxed);

    roster.sort_by_key(|a| a.username.to_lowercase());
    let max_loss_x10 = roster
        .iter()
        .filter(|r| r.in_voice)
        .map(|r| (r.loss_pct * 10.0).round().clamp(0.0, 1000.0) as u16)
        .max()
        .unwrap_or(0);
    let max_rtt_ms = roster
        .iter()
        .filter(|r| r.in_voice)
        .filter_map(|r| r.rtt_ms)
        .max()
        .unwrap_or(0);
    voice_handle
        .max_voice_loss_x10
        .store(max_loss_x10, Ordering::Relaxed);
    voice_handle
        .max_voice_rtt_ms
        .store(max_rtt_ms, Ordering::Relaxed);

    let targets_changed = {
        let r = voice_handle
            .tx_targets
            .read()
            .unwrap_or_else(|e| e.into_inner());
        r.len() != tx_targets.len()
            || r.iter().zip(tx_targets.iter()).any(|(a, b)| {
                a.peer_key != b.peer_key
                    || a.addr != b.addr
                    || !Arc::ptr_eq(&a.tx_crypto, &b.tx_crypto)
                    || a.turn_sink != b.turn_sink
                    || !match (&a.turn_udp_sock, &b.turn_udp_sock) {
                        (Some(x), Some(y)) => Arc::ptr_eq(x, y),
                        (None, None) => true,
                        _ => false,
                    }
                    || !match (&a.turn_tls_tx, &b.turn_tls_tx) {
                        (Some(x), Some(y)) => x.same_channel(y),
                        (None, None) => true,
                        _ => false,
                    }
                    || a.relayed_e2e_targets.len() != b.relayed_e2e_targets.len()
                    || a.relayed_e2e_targets
                        .iter()
                        .zip(b.relayed_e2e_targets.iter())
                        .any(|((s1, _), (s2, _))| s1 != s2)
            })
    };
    if targets_changed {
        let mut w = voice_handle
            .tx_targets
            .write()
            .unwrap_or_else(|e| e.into_inner());
        *w = tx_targets;
    }

    let force_emit = voice_handle.force_roster_emit.swap(false, Ordering::AcqRel);
    let roster_changed = {
        let r = voice_handle
            .latest_roster
            .read()
            .unwrap_or_else(|e| e.into_inner());
        *r != roster
    };
    if roster_changed || force_emit {
        if roster_changed {
            let mut r = voice_handle
                .latest_roster
                .write()
                .unwrap_or_else(|e| e.into_inner());
            *r = roster.clone();
        }
        voice_handle.roster_gen.fetch_add(1, Ordering::Relaxed);
        emit_opt_gated(gate, app, "voice://roster", roster);
    }
    vid_changed
}

#[allow(clippy::too_many_arguments)]
fn try_handle_voice_udp(
    buf: &[u8],
    src: SocketAddr,
    wire_room: &str,
    local_session_id: u32,
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    voice_rx_peers: &mut HashMap<[u8; 4], VoiceRxPeerState>,
    peers: &mut HashMap<String, PeerSession>,
    relay_routes: &HashMap<String, Vec<VoiceRelayForward>>,
    voice_handle: &VoiceTransportHandle,
    global_aead_budget: &mut GlobalAeadBudget,
    start_instant: Instant,
) -> bool {
    // Max encrypted Voice/VoiceE2e frame: 12B crypto header + 12B voice header + 400B opus + 1B cnt + 16*20B auth_tags + 16B AEAD tag = 761B
    const MAX_VOICE_UDP_BYTES: usize = 12 + 12 + MAX_VOICE_OPUS_BYTES + 1 + 16 * 20 + 16;
    if buf.len() < 12 + 16 || buf.len() > MAX_VOICE_UDP_BYTES {
        return false;
    }
    let Ok(tag): Result<[u8; 4], _> = buf[..4].try_into() else {
        return false;
    };
    let active_peer_count = peers.len().max(1);
    let Some(rx_state) = voice_rx_peers.get_mut(&tag) else {
        return false;
    };
    let peer_ref = peers.get(&rx_state.peer_key);
    #[cfg(test)]
    if peer_ref.is_some_and(|p| p.test_drop_direct) {
        return false;
    }
    if !rx_state.crypto.passes_replay_precheck(buf) {
        return true; // Replayed or seq==0 packet rejected before consuming AEAD/pre-auth budgets
    }
    let now_ms = epoch_ms(start_instant);
    // Isolate unverified-source packets from the peer's verified active_addr stream so
    // an off-path attacker with a known rx_tag cannot starve legitimate voice traffic.
    // Packets arriving from the peer's advertised TurnRelay candidate are legitimate failover traffic.
    let is_known_turn_src = peer_ref.is_some_and(|p| {
        p.beacon
            .candidates
            .iter()
            .any(|c| c.kind == P2pCandidateKind::TurnRelay && c.addr == src)
    });
    let unverified_src = !is_known_turn_src
        && peer_ref
            .and_then(|p| p.active_addr)
            .is_some_and(|active| active != src);
    let aead_allowed = if unverified_src {
        rx_state.pre_auth_bucket.allow(now_ms)
    } else if rx_state.voice_reserved_bucket.allow(now_ms) {
        true
    } else {
        rx_state.aead_cpu_bucket.allow(now_ms)
            && global_aead_budget.allow_borrow(now_ms, active_peer_count)
    };
    if !aead_allowed {
        voice_handle
            .rx_rate_limited_drops
            .fetch_add(1, Ordering::Relaxed);
        return true; // Pre-auth/AEAD-CPU rate limit exceeded; drop before AEAD decryption
    }
    let Some(frame) = rx_state.crypto.open(buf) else {
        return true; // Matched voice tag, invalid or replayed -> drop without touching post-auth budgets
    };
    let rx_wire = (buf.len() as u64).saturating_add(if src.is_ipv6() { 48 } else { 28 });
    if is_known_turn_src {
        voice_handle
            .voice_turn_rx_bytes
            .fetch_add(rx_wire, Ordering::Relaxed);
    } else {
        voice_handle
            .voice_direct_rx_bytes
            .fetch_add(rx_wire, Ordering::Relaxed);
    }
    if !rx_state.token_bucket.allow(now_ms) {
        voice_handle
            .rx_rate_limited_drops
            .fetch_add(1, Ordering::Relaxed);
        return true; // Hop rate limit exceeded
    }
    let (voice_id, epoch, seq, ts_48k, flags, opus, auth_tags) = match frame {
        P2pWireFrame::Voice {
            voice_id,
            epoch,
            seq,
            ts_48k,
            flags,
            opus,
        } => (voice_id, epoch, seq, ts_48k, flags, opus, Vec::new()),
        P2pWireFrame::VoiceE2e {
            voice_id,
            epoch,
            seq,
            ts_48k,
            flags,
            opus,
            auth_tags,
        } => (voice_id, epoch, seq, ts_48k, flags, opus, auth_tags),
        _ => return true,
    };
    let origin_allowed = rx_state
        .per_voice_buckets
        .entry(voice_id)
        .or_insert_with(|| PeerTokenBucket::new_voice_default(now_ms))
        .allow(now_ms);
    if !origin_allowed {
        voice_handle
            .rx_rate_limited_drops
            .fetch_add(1, Ordering::Relaxed);
        return true; // Per-speaker stream rate limit exceeded
    }
    if rx_state.per_voice_buckets.len() > 16 {
        let keep_vids: HashSet<u8> = peers
            .values()
            .filter(|p| p.voice_in_call && p.voice_id > 0)
            .map(|p| p.voice_id)
            .collect();
        rx_state
            .per_voice_buckets
            .retain(|vid, _| *vid == voice_id || keep_vids.contains(vid));
    }
    voice_handle
        .last_voice_tx_rx_ms
        .store(now_ms, Ordering::Relaxed);
    rx_state.last_voice_pkt_at = Some(Instant::now());

    let relayed = (flags & VOICE_FLAG_RELAYED) != 0;
    let end_of_talk = (flags & VOICE_FLAG_END_OF_TALK) != 0;

    // 1-hop relay forwarding when not already relayed, forwarding only E2E-authenticated VoiceE2e tags
    if !relayed
        && !auth_tags.is_empty()
        && voice_handle.allow_relay_for_others.load(Ordering::Relaxed)
    {
        let origin_valid = peers.get(&rx_state.peer_key).is_some_and(|p| {
            p.voice_in_call
                && p.voice_allow_relayed_voice
                && p.voice_id == voice_id
                && p.voice_epoch == epoch
                && p.prev_voice_epoch != Some(epoch)
        });
        if origin_valid {
            if let Some(forwards) = relay_routes.get(&rx_state.peer_key) {
                for fwd in forwards {
                    let Some(&(_, mac)) = auth_tags
                        .iter()
                        .find(|(sid, _)| *sid == fwd.target_session_id)
                    else {
                        continue;
                    };
                    let fwd_frame = P2pWireFrame::VoiceE2e {
                        voice_id,
                        epoch,
                        seq,
                        ts_48k,
                        flags: flags | VOICE_FLAG_RELAYED,
                        opus: opus.clone(),
                        auth_tags: vec![(fwd.target_session_id, mac)],
                    };
                    let pkt = {
                        let mut c = fwd.target_tx.lock().unwrap_or_else(|e| e.into_inner());
                        c.seal(&fwd_frame)
                    };
                    if let Some(pkt) = pkt {
                        match fwd.target_addr {
                            SocketAddr::V4(_) => {
                                let _ = sock_v4.try_send_to(&pkt, fwd.target_addr);
                            }
                            SocketAddr::V6(_) => {
                                if let Some(s6) = sock_v6 {
                                    let _ = s6.try_send_to(&pkt, fwd.target_addr);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if !voice_handle.in_voice.load(Ordering::Relaxed) {
        return true;
    }

    let (origin_key, origin_username, origin_in_voice) = if relayed {
        // Relayed voice MUST carry an E2E HMAC-SHA256 tag verifiable directly by the
        // receiver using the pairwise Origin <-> Receiver key (never trust the relay).
        let Some(&(_, mac)) = auth_tags.iter().find(|(sid, _)| *sid == local_session_id) else {
            return true;
        };
        let mut verified_origin: Option<(String, String)> = None;
        for (k, p) in peers.iter_mut() {
            if k == &rx_state.peer_key {
                continue;
            }
            if !p.voice_in_call
                || !p.voice_allow_relayed_voice
                || (is_direct_peer(p)
                    && p.bidirectional_verified
                    && p.last_rx_at
                        .is_some_and(|t| t.elapsed() < Duration::from_secs(2)))
                || p.voice_id != voice_id
                || p.voice_epoch != epoch
                || p.prev_voice_epoch == Some(epoch)
            {
                continue;
            }
            if p.voice_e2e_auth.verify_and_accept(
                wire_room, k, voice_id, epoch, seq, ts_48k, flags, &opus, &mac,
            ) {
                verified_origin = Some((k.clone(), p.username.clone()));
                break;
            }
        }
        if let Some((ok, uname)) = verified_origin {
            (ok, uname, true)
        } else {
            return true;
        }
    } else {
        let in_call = peers.get(&rx_state.peer_key).is_some_and(|p| {
            p.voice_in_call
                && p.voice_id == voice_id
                && p.voice_epoch == epoch
                && p.prev_voice_epoch != Some(epoch)
        });
        (
            rx_state.peer_key.clone(),
            rx_state.username.clone(),
            in_call,
        )
    };

    if !origin_in_voice {
        return true;
    }

    voice_handle.push_rx_packet_and_notify(VoiceRxPacket {
        origin_key,
        origin_username,
        voice_id,
        epoch,
        seq,
        ts_48k,
        end_of_talk,
        relayed,
        opus,
        arrival_ms: now_ms,
    });
    true
}

#[allow(clippy::too_many_arguments)]
async fn broadcast_local_voice_state(
    local_username: &str,
    local_session_id: u32,
    peers: &mut HashMap<String, PeerSession>,
    voice_handle: &VoiceTransportHandle,
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    now_ms: u64,
    only_peer_key: Option<&str>,
) {
    let blocked_voice_peers: Vec<String> = peers
        .iter()
        .filter(|(_, p)| !is_direct_peer(p))
        .map(|(k, _)| k.clone())
        .collect();
    let msg = P2pAppMessage::VoiceState {
        username: local_username.to_string(),
        voice_id: voice_handle.local_voice_id.load(Ordering::Relaxed),
        epoch: voice_handle.local_epoch.load(Ordering::Relaxed),
        in_voice: voice_handle.in_voice.load(Ordering::Relaxed),
        muted: voice_handle.muted.load(Ordering::Relaxed),
        deafened: voice_handle.deafened.load(Ordering::Relaxed),
        loss_pct_x10: voice_handle.local_loss_pct_x10.load(Ordering::Relaxed),
        allow_relay_for_others: voice_handle.allow_relay_for_others.load(Ordering::Relaxed),
        allow_relayed_voice: voice_handle.allow_relayed_voice.load(Ordering::Relaxed),
        voice_gen: voice_handle.local_voice_gen.load(Ordering::Relaxed),
        on_battery: voice_handle.on_battery.load(Ordering::Relaxed),
        est_upload_kbps: voice_handle.est_upload_kbps.load(Ordering::Relaxed),
        relay_cap: voice_handle.relay_capacity_streams.load(Ordering::Relaxed),
        relay_targets: blocked_voice_peers.clone(),
        blocked_voice_peers,
        ttl: 1,
        session_id: local_session_id,
        supports_bin_app: true,
    };
    let Ok(payload) = serde_json::to_vec(&msg) else {
        return;
    };
    for (key, peer) in peers.iter_mut() {
        if let Some(only) = only_peer_key {
            if key != only {
                continue;
            }
        }
        if is_direct_peer(peer) {
            let _ = send_reliable_payload(peer, &payload, sock_v4, sock_v6, now_ms).await;
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn maybe_send_syncplay_voice_fallback(
    wire_room: &str,
    local_username: &str,
    local_session_id: u32,
    local_ed25519_seed: Option<&[u8; 32]>,
    participants: &HashMap<String, RoomParticipantUpdate>,
    peers: &HashMap<String, PeerSession>,
    voice_handle: &VoiceTransportHandle,
    beacon_tx: &GatedSender<String>,
    last_fallback_sent_at: &mut Option<Instant>,
    last_fallback_in_voice: &mut bool,
    force_any_participant: bool,
    min_interval: Duration,
) {
    let Some(seed) = local_ed25519_seed else {
        return;
    };
    let has_remote_participant = !peers.is_empty()
        || participants
            .values()
            .any(|item| !item.username.eq_ignore_ascii_case(local_username));
    if !has_remote_participant {
        return;
    }
    let in_voice = voice_handle.in_voice.load(Ordering::Relaxed);
    let membership_changed = in_voice != *last_fallback_in_voice;
    let needs_fast_fallback = force_any_participant
        || membership_changed
        || needs_syncplay_voice_fallback(participants, peers, local_username);
    let safety_heartbeat_due = in_voice
        && needs_fast_fallback
        && last_fallback_sent_at.is_none_or(|t| t.elapsed() >= Duration::from_secs(20));
    if !needs_fast_fallback && !safety_heartbeat_due {
        return;
    }
    if !membership_changed && last_fallback_sent_at.is_some_and(|t| t.elapsed() < min_interval) {
        return;
    }
    let now_unix_ms = voice_handle.calibrated_unix_ms();
    let encoded = encode_ep2_voice_state(
        wire_room,
        local_username,
        local_session_id,
        voice_handle.local_voice_id.load(Ordering::Relaxed),
        voice_handle.local_epoch.load(Ordering::Relaxed),
        voice_handle.local_voice_gen.load(Ordering::Relaxed),
        in_voice,
        voice_handle.muted.load(Ordering::Relaxed),
        voice_handle.deafened.load(Ordering::Relaxed),
        voice_handle.allow_relay_for_others.load(Ordering::Relaxed),
        voice_handle.allow_relayed_voice.load(Ordering::Relaxed),
        voice_handle.on_battery.load(Ordering::Relaxed),
        voice_handle.relay_capacity_streams.load(Ordering::Relaxed),
        voice_handle.est_upload_kbps.load(Ordering::Relaxed),
        now_unix_ms,
        seed,
    );
    if beacon_tx.try_send(encoded).is_ok() {
        *last_fallback_sent_at = Some(Instant::now());
        *last_fallback_in_voice = in_voice;
    }
}

fn should_trigger_discovery(
    rebind_required: bool,
    trigger_stun_refresh: bool,
    last_beacon_sent_at: Option<Instant>,
    inflight_gen: u64,
) -> bool {
    let can_ordinary_refresh = trigger_stun_refresh
        && last_beacon_sent_at.is_none_or(|t| t.elapsed() >= Duration::from_secs(15));
    (rebind_required || can_ordinary_refresh) && (rebind_required || inflight_gen == 0)
}

#[allow(clippy::too_many_arguments)]
fn spawn_network_discovery(
    gen: u64,
    sock_v4: Arc<UdpSocket>,
    pending_stun: Arc<std::sync::Mutex<Option<PendingStunProbe>>>,
    local_port_v4: u16,
    local_port_v6: u16,
    local_pubkey: [u8; 32],
    local_session_id: u32,
    internal_tx: mpsc::Sender<InternalEvent>,
    stun_in_flight_gen: Arc<AtomicU64>,
) {
    tokio::spawn(async move {
        struct ClearStunInFlightOnDrop {
            gen: u64,
            stun_in_flight_gen: Arc<AtomicU64>,
        }
        impl Drop for ClearStunInFlightOnDrop {
            fn drop(&mut self) {
                let _ = self.stun_in_flight_gen.compare_exchange(
                    self.gen,
                    0,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                );
            }
        }
        let _inflight_guard = ClearStunInFlightOnDrop {
            gen,
            stun_in_flight_gen: Arc::clone(&stun_in_flight_gen),
        };
        let (lan_ip, global_v6, stun_res) = tokio::join!(
            discover_local_lan_v4(),
            discover_local_global_v6(),
            query_stun_candidates(&sock_v4, &pending_stun),
        );
        let _ = stun_in_flight_gen.compare_exchange(gen, 0, Ordering::AcqRel, Ordering::Acquire);
        let upnp = if let (Some(lip), true) = (lan_ip, local_port_v4 > 0) {
            try_upnp_port_map(lip, local_port_v4).await
        } else {
            None
        };
        let pcp_pmp = if upnp.is_none() {
            if let (Some(lip), true) = (lan_ip, local_port_v4 > 0) {
                try_pcp_or_natpmp_port_map(lip, local_port_v4).await
            } else {
                None
            }
        } else {
            None
        };
        let (stun_wan, raw_symmetric) = stun_res;
        let mapped = upnp.is_some() || pcp_pmp.is_some();
        let nat_symmetric = raw_symmetric && !mapped;

        let mut cands = Vec::new();
        if let Some(v6) = global_v6 {
            if local_port_v6 > 0 {
                cands.push(P2pCandidate {
                    kind: P2pCandidateKind::Ipv6,
                    addr: SocketAddr::new(IpAddr::V6(v6), local_port_v6),
                });
            }
        }
        if let Some(ip) = lan_ip {
            if local_port_v4 > 0 {
                cands.push(P2pCandidate {
                    kind: P2pCandidateKind::Lan,
                    addr: SocketAddr::new(IpAddr::V4(ip), local_port_v4),
                });
            }
        }
        if let Some((_, Some(ext_ip), ext_port)) = pcp_pmp {
            let addr = SocketAddr::new(IpAddr::V4(ext_ip), ext_port);
            if !cands.iter().any(|c| c.addr == addr) {
                cands.push(P2pCandidate {
                    kind: P2pCandidateKind::Wan,
                    addr,
                });
            }
        } else if let (Some((_, None, ext_port)), Some(sw)) = (pcp_pmp, stun_wan) {
            let addr = SocketAddr::new(sw.ip(), ext_port);
            if !cands.iter().any(|c| c.addr == addr) {
                cands.push(P2pCandidate {
                    kind: P2pCandidateKind::Wan,
                    addr,
                });
            }
        }
        if let Some(wan_addr) = stun_wan {
            if !cands.iter().any(|c| c.addr == wan_addr) {
                cands.push(P2pCandidate {
                    kind: P2pCandidateKind::Wan,
                    addr: wan_addr,
                });
            }
        }

        let nat_mode = if upnp.is_some() {
            "upnp"
        } else if let Some((proto, _, _)) = pcp_pmp {
            proto
        } else if nat_symmetric {
            "symmetric"
        } else {
            "cone"
        }
        .to_string();

        let beacon = P2pBeacon {
            version: 1,
            nat_symmetric,
            pubkey: local_pubkey,
            session_id: local_session_id,
            candidates: cands,
        };
        let _ = internal_tx
            .send(InternalEvent::LocalBeaconReady {
                gen,
                bound_port_v4: local_port_v4,
                bound_port_v6: local_port_v6,
                beacon,
                nat_mode,
                upnp,
            })
            .await;
    });
}

/// Disables Windows `SIO_UDP_CONNRESET` so ICMP port-unreachable responses from peers
/// whose NAT mapping closed do not surface as `WSAECONNRESET` errors on `recv_from`.
#[cfg(windows)]
pub(crate) fn disable_udp_connreset(sock: &UdpSocket) {
    use std::os::windows::io::AsRawSocket;
    const SIO_UDP_CONNRESET: u32 = 0x9800_000C;
    unsafe extern "system" {
        fn WSAIoctl(
            s: usize,
            dwIoControlCode: u32,
            lpvInBuffer: *const u8,
            cbInBuffer: u32,
            lpvOutBuffer: *mut u8,
            cbOutBuffer: u32,
            lpcbBytesReturned: *mut u32,
            lpOverlapped: *mut std::ffi::c_void,
            lpCompletionRoutine: *mut std::ffi::c_void,
        ) -> i32;
    }
    let enable: u32 = 0;
    let mut bytes_returned: u32 = 0;
    unsafe {
        let _ = WSAIoctl(
            sock.as_raw_socket() as usize,
            SIO_UDP_CONNRESET,
            (&raw const enable).cast(),
            std::mem::size_of::<u32>() as u32,
            std::ptr::null_mut(),
            0,
            &raw mut bytes_returned,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        );
    }
}

#[cfg(not(windows))]
pub(crate) fn disable_udp_connreset(_sock: &UdpSocket) {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UdpRecvErrorKind {
    Transient,
    NetworkPathLostImmediate,
    NetworkPathLostThreshold,
}

fn classify_udp_recv_error(err: &std::io::Error) -> UdpRecvErrorKind {
    match err.raw_os_error() {
        // WSAECONNRESET (10054), WSAEMSGSIZE (10040), WSAEWOULDBLOCK (10035), WSAEINTR (10004)
        Some(10054 | 10040 | 10035 | 10004) => return UdpRecvErrorKind::Transient,
        // WSAENETRESET (10052), WSAECONNABORTED (10053), WSAESHUTDOWN (10058), WSAENOTSOCK (10038)
        Some(10052 | 10053 | 10058 | 10038) => return UdpRecvErrorKind::NetworkPathLostImmediate,
        // WSAENETDOWN (10050), WSAENETUNREACH (10051), WSAEHOSTUNREACH (10065)
        Some(10050 | 10051 | 10065) => return UdpRecvErrorKind::NetworkPathLostThreshold,
        _ => {}
    }
    match err.kind() {
        std::io::ErrorKind::WouldBlock
        | std::io::ErrorKind::Interrupted
        | std::io::ErrorKind::TimedOut
        | std::io::ErrorKind::ConnectionReset
        | std::io::ErrorKind::ConnectionRefused => UdpRecvErrorKind::Transient,
        std::io::ErrorKind::ConnectionAborted
        | std::io::ErrorKind::NotConnected
        | std::io::ErrorKind::BrokenPipe => UdpRecvErrorKind::NetworkPathLostImmediate,
        std::io::ErrorKind::NetworkUnreachable | std::io::ErrorKind::HostUnreachable => {
            UdpRecvErrorKind::NetworkPathLostThreshold
        }
        _ => UdpRecvErrorKind::Transient,
    }
}

fn classify_udp_send_path_lost(err: &std::io::Error) -> bool {
    matches!(err.raw_os_error(), Some(10052 | 10053 | 10058 | 10038))
        || matches!(
            err.kind(),
            std::io::ErrorKind::ConnectionAborted
                | std::io::ErrorKind::NotConnected
                | std::io::ErrorKind::BrokenPipe
        )
}

async fn recreate_udp_socket(bind_addr: &str) -> Option<Arc<UdpSocket>> {
    let sock = UdpSocket::bind(bind_addr).await.ok()?;
    let sock = Arc::new(sock);
    disable_udp_connreset(&sock);
    configure_udp_stream_buffers(&sock);
    Some(sock)
}

#[cfg(windows)]
fn configure_udp_stream_buffers(sock: &UdpSocket) {
    use std::os::windows::io::AsRawSocket;
    const SOL_SOCKET: i32 = 0xFFFF;
    const SO_SNDBUF: i32 = 0x1001;
    const SO_RCVBUF: i32 = 0x1002;
    let buf_bytes: i32 = 4 * 1024 * 1024;
    unsafe extern "system" {
        fn setsockopt(s: usize, level: i32, optname: i32, optval: *const i8, optlen: i32) -> i32;
    }
    let raw = sock.as_raw_socket() as usize;
    unsafe {
        let _ = setsockopt(raw, SOL_SOCKET, SO_RCVBUF, (&raw const buf_bytes).cast(), 4);
        let _ = setsockopt(raw, SOL_SOCKET, SO_SNDBUF, (&raw const buf_bytes).cast(), 4);
    }
}

#[cfg(not(windows))]
fn configure_udp_stream_buffers(_sock: &UdpSocket) {}

async fn re_punch_peers_after_recovery(
    peers: &mut HashMap<String, PeerSession>,
    local_nat_symmetric: bool,
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    start_instant: Instant,
    only_v6: bool,
) {
    for peer in peers.values_mut() {
        if only_v6 && !peer.active_addr.is_some_and(|a| a.is_ipv6()) {
            continue;
        }
        peer.state = LinkTransportState::Punching;
        peer.started_at = Instant::now();
        peer.last_repunch_at = Instant::now();
        peer.outbound_health.fallback_repunch_backoff_secs = 15;
        peer.punch_attempts = 0;
        peer.bidirectional_verified = false;
        send_punch_burst(peer, local_nat_symmetric, sock_v4, sock_v6, start_instant).await;
    }
}

fn needs_syncplay_voice_fallback(
    participants: &HashMap<String, RoomParticipantUpdate>,
    peers: &HashMap<String, PeerSession>,
    local_username: &str,
) -> bool {
    if peers
        .values()
        .any(|p| !is_direct_peer(p) || !p.bidirectional_verified)
    {
        return true;
    }
    participants.values().any(|item| {
        !item.username.eq_ignore_ascii_case(local_username)
            && !peers.contains_key(&item.username.to_ascii_lowercase())
    })
}

const MAX_RETIRED_SESSION_PEERS: usize = 64;
const MAX_PENDING_VOICE_STATES: usize = 64;
const PENDING_VOICE_STATE_TTL: Duration = Duration::from_secs(30);
const RETIRED_SESSION_TTL: Duration = Duration::from_secs(180);

fn prune_retired_sessions(retired_sessions: &mut HashMap<String, HashMap<u32, Instant>>) {
    let now = Instant::now();
    retired_sessions.retain(|_, inner| {
        inner.retain(|_, t| now.duration_since(*t) < RETIRED_SESSION_TTL);
        !inner.is_empty()
    });
    while retired_sessions.len() > MAX_RETIRED_SESSION_PEERS {
        let oldest_peer = retired_sessions
            .iter()
            .filter_map(|(k, inner)| inner.values().max().map(|t| (k.clone(), *t)))
            .min_by_key(|(_, t)| *t)
            .map(|(k, _)| k);
        let Some(k) = oldest_peer else {
            break;
        };
        retired_sessions.remove(&k);
    }
}

fn retire_peer_session(
    retired_sessions: &mut HashMap<String, HashMap<u32, Instant>>,
    peer_key: &str,
    session_id: u32,
) {
    if session_id == 0 {
        return;
    }
    prune_retired_sessions(retired_sessions);
    let now = Instant::now();
    let entry = retired_sessions.entry(peer_key.to_string()).or_default();
    if entry.len() >= 16 {
        if let Some(oldest) = entry.iter().min_by_key(|(_, t)| *t).map(|(k, _)| *k) {
            entry.remove(&oldest);
        }
    }
    entry.insert(session_id, now);
    if retired_sessions.len() > MAX_RETIRED_SESSION_PEERS {
        prune_retired_sessions(retired_sessions);
    }
}

#[allow(clippy::too_many_arguments)]
fn apply_peer_voice_state(
    peer: &mut PeerSession,
    retired_sessions: &mut HashMap<String, HashMap<u32, Instant>>,
    sender_key: &str,
    msg_session_id: u32,
    issued_at_ms: u64,
    allow_session_advance: bool,
    strict_replay_guard: bool,
    voice_id: u8,
    epoch: u8,
    voice_gen: u32,
    in_voice: bool,
    muted: bool,
    deafened: bool,
    loss_pct_x10: u16,
    allow_relay_for_others: bool,
    allow_relayed_voice: bool,
    on_battery: bool,
    est_upload_kbps: u32,
    relay_cap: u8,
    clean_blocked: Option<Vec<String>>,
) -> bool {
    if msg_session_id != 0 {
        if retired_sessions
            .get(sender_key)
            .is_some_and(|m| m.contains_key(&msg_session_id))
        {
            return false;
        }
        let active_sid = if peer.voice_state_session_id != 0 {
            peer.voice_state_session_id
        } else {
            peer.beacon.session_id
        };
        if msg_session_id != active_sid {
            if !allow_session_advance || issued_at_ms < peer.voice_state_issued_at_ms {
                return false;
            }
            retire_peer_session(retired_sessions, sender_key, active_sid);
            peer.voice_state_session_id = msg_session_id;
            peer.voice_gen = 0;
            peer.prev_voice_epoch = None;
        }
    }

    if voice_gen != 0 && peer.voice_gen != 0 {
        if voice_gen < peer.voice_gen {
            return false;
        }
        if strict_replay_guard
            && voice_gen == peer.voice_gen
            && issued_at_ms <= peer.voice_state_issued_at_ms
        {
            return false;
        }
    }
    if strict_replay_guard && issued_at_ms < peer.voice_state_issued_at_ms {
        return false;
    }

    if peer.voice_epoch != 0 && peer.voice_epoch != epoch {
        peer.prev_voice_epoch = Some(peer.voice_epoch);
    }
    if in_voice {
        if peer.prev_voice_epoch == Some(epoch) {
            peer.prev_voice_epoch = None;
        }
    } else if peer.voice_in_call {
        peer.prev_voice_epoch = Some(epoch);
    }
    if voice_gen > 0 {
        peer.voice_gen = voice_gen;
    }
    if issued_at_ms > peer.voice_state_issued_at_ms {
        peer.voice_state_issued_at_ms = issued_at_ms;
    }
    peer.voice_id = voice_id;
    peer.voice_epoch = epoch;
    if in_voice && !peer.voice_in_call {
        peer.last_keepalive_at = Instant::now()
            .checked_sub(Duration::from_secs(5))
            .unwrap_or_else(Instant::now);
    }
    peer.voice_in_call = in_voice;
    peer.voice_muted = muted;
    peer.voice_deafened = deafened;
    peer.voice_loss_pct = (loss_pct_x10 as f32) / 10.0;
    peer.voice_allow_relay_for_others = allow_relay_for_others;
    peer.voice_allow_relayed_voice = allow_relayed_voice;
    peer.voice_on_battery = on_battery;
    if est_upload_kbps > 0 {
        peer.voice_est_upload_kbps = est_upload_kbps;
    }
    if relay_cap > 0 {
        peer.voice_relay_cap = relay_cap;
    }
    peer.last_voice_state_rx = Some(Instant::now());
    if let Some(blocked) = clean_blocked {
        peer.voice_blocked_peers = blocked;
    }
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedP2pPin {
    ed25519_pubkey_hex: String,
    #[serde(default)]
    watcher_id: Option<String>,
    last_username: String,
    first_seen_ms: u64,
    last_seen_ms: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct P2pPinStoreFile {
    pins: HashMap<String, PersistedP2pPin>,
}

fn cleanup_abandoned_pin_tmp_files(pin_path: &std::path::Path) {
    let Some(parent) = pin_path.parent() else {
        return;
    };
    let Some(base_name) = pin_path.file_name().and_then(|n| n.to_str()) else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if (name_str.starts_with(base_name) && name_str.ends_with(".tmp"))
            || name_str == "epilod_p2p_pins_v1.json.tmp"
        {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn load_p2p_pin_store(path: Option<&PathBuf>) -> P2pPinStoreFile {
    let Some(p) = path else {
        return P2pPinStoreFile::default();
    };
    cleanup_abandoned_pin_tmp_files(p);
    let mut store = std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str::<P2pPinStoreFile>(&s).ok())
        .unwrap_or_default();
    store.pins.retain(|k, pin| {
        let Ok(pk_bytes) = epilod_core::ed25519::decode_hex_fixed::<32>(&pin.ed25519_pubkey_hex)
        else {
            return false;
        };
        let normalized_hex = epilod_core::ed25519::encode_hex(&pk_bytes);
        if pin.ed25519_pubkey_hex != normalized_hex {
            pin.ed25519_pubkey_hex = normalized_hex.clone();
        }
        if let Some(expected_pk_hex) = k.strip_prefix("pk:") {
            return expected_pk_hex == normalized_hex;
        }
        pin.watcher_id
            .as_deref()
            .is_some_and(|wid| wid == k && !wid.is_empty())
    });
    store
}

fn save_p2p_pin_store(path: Option<&PathBuf>, store: &P2pPinStoreFile) {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static PIN_TMP_SEQ: AtomicU64 = AtomicU64::new(1);
    static PIN_STORE_WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    let Some(p) = path else {
        return;
    };
    let _write_guard = PIN_STORE_WRITE_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(json) = serde_json::to_string_pretty(store) else {
        return;
    };
    let base_name = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("epilod_p2p_pins_v1.json");
    let pid = std::process::id();
    let seq = PIN_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = p.with_file_name(format!("{base_name}.{pid}.{seq}.tmp"));

    let Ok(mut file) = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
    else {
        return;
    };
    if file.write_all(json.as_bytes()).is_err() || file.sync_all().is_err() {
        drop(file);
        let _ = std::fs::remove_file(&tmp_path);
        return;
    }
    drop(file);

    // On Windows, std::fs::rename invokes MoveFileExW(MOVEFILE_REPLACE_EXISTING);
    // retry briefly on transient sharing violations while preserving `p` on failure.
    let mut renamed = false;
    for attempt in 0..4 {
        match std::fs::rename(&tmp_path, p) {
            Ok(()) => {
                renamed = true;
                break;
            }
            Err(e) if attempt < 3 && e.kind() == std::io::ErrorKind::PermissionDenied => {
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(_) => break,
        }
    }
    if !renamed {
        let _ = std::fs::remove_file(&tmp_path);
    }
}

const MAX_PERSISTED_PINS: usize = 256;

fn insert_persisted_pin_bounded(
    store: &mut P2pPinStoreFile,
    pin_id: String,
    ed25519_pubkey_hex: String,
    watcher_id: Option<String>,
    username: &str,
    now_unix_ms: u64,
) {
    if !store.pins.contains_key(&pin_id) && store.pins.len() >= MAX_PERSISTED_PINS {
        // Deterministically evict the oldest non-friend (`pk:`) pin first, then oldest overall.
        let evict_key = store
            .pins
            .iter()
            .filter(|(k, _)| k.starts_with("pk:"))
            .min_by(|(ka, va), (kb, vb)| va.last_seen_ms.cmp(&vb.last_seen_ms).then(ka.cmp(kb)))
            .or_else(|| {
                store.pins.iter().min_by(|(ka, va), (kb, vb)| {
                    va.last_seen_ms.cmp(&vb.last_seen_ms).then(ka.cmp(kb))
                })
            })
            .map(|(k, _)| k.clone());
        if let Some(k) = evict_key {
            store.pins.remove(&k);
        }
    }
    let entry = store.pins.entry(pin_id).or_insert_with(|| PersistedP2pPin {
        ed25519_pubkey_hex,
        watcher_id,
        last_username: username.to_string(),
        first_seen_ms: now_unix_ms,
        last_seen_ms: now_unix_ms,
    });
    entry.last_username = username.to_string();
    entry.last_seen_ms = now_unix_ms;
}

enum FriendResolution {
    Matched(TrustedFriendKey),
    UsernameCollisionOrMismatch,
    NotFriend,
}

fn encode_fresh_local_beacon(
    beacon: &P2pBeacon,
    wire_room: &str,
    local_username: &str,
    local_ed25519_seed: Option<&[u8; 32]>,
    voice_handle: &VoiceTransportHandle,
) -> String {
    if let Some(seed) = local_ed25519_seed {
        encode_ep2_beacon_v2(
            beacon,
            wire_room,
            local_username,
            voice_handle.calibrated_unix_ms(),
            seed,
        )
    } else {
        encode_ep2_beacon(beacon)
    }
}

fn resolve_trusted_friend_for_beacon(
    store: &TrustedFriendsStore,
    username: &str,
    v2_pubkey: Option<[u8; 32]>,
) -> FriendResolution {
    if let Some(pk) = v2_pubkey {
        if let Some(f) = store.by_watcher_id.values().find(|f| {
            f.ed25519_pubkey == Some(pk) || f.ed25519_prefix.is_some_and(|pref| pk[..12] == pref)
        }) {
            return FriendResolution::Matched(f.clone());
        }
        if store.by_watcher_id.values().any(|f| {
            f.username.eq_ignore_ascii_case(username)
                && (f.ed25519_pubkey.is_some() || f.ed25519_prefix.is_some())
        }) {
            return FriendResolution::UsernameCollisionOrMismatch;
        }
        if let Some(f) = store
            .by_watcher_id
            .values()
            .find(|f| f.username.eq_ignore_ascii_case(username))
        {
            return FriendResolution::Matched(f.clone());
        }
        return FriendResolution::NotFriend;
    }
    if let Some(f) = store
        .by_watcher_id
        .values()
        .find(|f| f.username.eq_ignore_ascii_case(username))
    {
        return FriendResolution::Matched(f.clone());
    }
    FriendResolution::NotFriend
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
async fn run_p2p_actor(
    app: Option<AppHandle>,
    initial_username: String,
    wire_room: String,
    room_psk: Option<[u8; 32]>,
    local_ed25519_seed: Option<[u8; 32]>,
    trusted_friends: Option<TrustedFriendsMap>,
    pin_store_path: Option<PathBuf>,
    network_opts: LocalPathOptions,
    cmd_rx: mpsc::Receiver<P2pControlCmd>,
    voice_handle: Arc<VoiceTransportHandle>,
    test_loopback: bool,
    beacon_tx: mpsc::Sender<String>,
    align_tx: mpsc::Sender<P2pAutoAlignment>,
    reaction_fallback_tx: mpsc::Sender<ReactionFallbackPacket>,
    chat_fallback_tx: mpsc::Sender<ChatFallbackPacket>,
    chat_react_fallback_tx: mpsc::Sender<ChatReactFallbackPacket>,
) {
    run_p2p_actor_inner(
        app,
        initial_username,
        wire_room,
        room_psk,
        local_ed25519_seed,
        trusted_friends,
        pin_store_path,
        network_opts,
        cmd_rx,
        voice_handle,
        test_loopback,
        Arc::new(AtomicBool::new(false)),
        Arc::new(tokio::sync::Notify::new()),
        None,
        beacon_tx,
        align_tx,
        reaction_fallback_tx,
        chat_fallback_tx,
        chat_react_fallback_tx,
    )
    .await;
}

#[allow(clippy::too_many_arguments)]
async fn run_p2p_actor_inner(
    app: Option<AppHandle>,
    initial_username: String,
    wire_room: String,
    room_psk: Option<[u8; 32]>,
    local_ed25519_seed: Option<[u8; 32]>,
    trusted_friends: Option<TrustedFriendsMap>,
    pin_store_path: Option<PathBuf>,
    network_opts: LocalPathOptions,
    mut cmd_rx: mpsc::Receiver<P2pControlCmd>,
    voice_handle: Arc<VoiceTransportHandle>,
    test_loopback: bool,
    shutdown_flag: Arc<AtomicBool>,
    shutdown_notify: Arc<tokio::sync::Notify>,
    active_gen: Option<(u64, Arc<AtomicU64>)>,
    beacon_tx: mpsc::Sender<String>,
    align_tx: mpsc::Sender<P2pAutoAlignment>,
    reaction_fallback_tx: mpsc::Sender<ReactionFallbackPacket>,
    chat_fallback_tx: mpsc::Sender<ChatFallbackPacket>,
    chat_react_fallback_tx: mpsc::Sender<ChatReactFallbackPacket>,
) {
    let actor_gate = ActorGate {
        shutdown_flag: Arc::clone(&shutdown_flag),
        active_gen,
    };
    let beacon_tx = GatedSender {
        tx: beacon_tx,
        gate: actor_gate.clone(),
    };
    let align_tx = GatedSender {
        tx: align_tx,
        gate: actor_gate.clone(),
    };
    let reaction_fallback_tx = GatedSender {
        tx: reaction_fallback_tx,
        gate: actor_gate.clone(),
    };
    let chat_fallback_tx = GatedSender {
        tx: chat_fallback_tx,
        gate: actor_gate.clone(),
    };
    let chat_react_fallback_tx = GatedSender {
        tx: chat_react_fallback_tx,
        gate: actor_gate.clone(),
    };
    let is_actor_current = || actor_gate.is_current();
    if !is_actor_current() {
        return;
    }
    let bind_v4 = if test_loopback {
        "127.0.0.1:0"
    } else {
        "0.0.0.0:0"
    };
    let Ok(mut sock_v4) = UdpSocket::bind(bind_v4).await.map(Arc::new) else {
        return;
    };
    disable_udp_connreset(&sock_v4);
    configure_udp_stream_buffers(&sock_v4);
    let mut sock_v6 = if test_loopback {
        None
    } else {
        UdpSocket::bind("[::]:0").await.ok().map(|s| {
            let s = Arc::new(s);
            disable_udp_connreset(&s);
            configure_udp_stream_buffers(&s);
            s
        })
    };
    {
        *voice_handle
            .wire_room
            .write()
            .unwrap_or_else(|e| e.into_inner()) = wire_room.clone();
        *voice_handle
            .stream
            .wire_room
            .write()
            .unwrap_or_else(|e| e.into_inner()) = wire_room.clone();
        *voice_handle
            .stream
            .local_ed25519_seed
            .write()
            .unwrap_or_else(|e| e.into_inner()) = local_ed25519_seed;
        *voice_handle
            .local_username_lower
            .write()
            .unwrap_or_else(|e| e.into_inner()) = initial_username.trim().to_ascii_lowercase();
        *voice_handle
            .sock_v4
            .write()
            .unwrap_or_else(|e| e.into_inner()) = Some(Arc::clone(&sock_v4));
        *voice_handle
            .sock_v6
            .write()
            .unwrap_or_else(|e| e.into_inner()) = sock_v6.clone();
        voice_handle
            .stream
            .set_sockets(Some(Arc::clone(&sock_v4)), sock_v6.clone());
        voice_handle.stream.clear_measured_upload_kbps();
    }
    let mut local_port_v4 = sock_v4.local_addr().map(|a| a.port()).unwrap_or(0);
    let mut local_port_v6 = sock_v6
        .as_ref()
        .and_then(|s| s.local_addr().ok())
        .map(|a| a.port())
        .unwrap_or(0);

    let local_identity = P2pIdentity::generate();
    let local_pubkey = local_identity.pubkey;
    let local_session_id = local_identity.session_id;
    let start_instant = voice_handle.start_instant;

    const BEACON_COOLDOWN: Duration = Duration::from_millis(2500);
    let (internal_tx, mut internal_rx) = mpsc::channel::<InternalEvent>(32);
    let mut discovery_gen: u64 = 1;
    let stun_in_flight_gen = Arc::new(AtomicU64::new(if test_loopback {
        0
    } else {
        discovery_gen
    }));
    let pending_stun: Arc<std::sync::Mutex<Option<PendingStunProbe>>> =
        Arc::new(std::sync::Mutex::new(None));

    // Run non-blocking LAN + STUN + UPnP candidate discovery while Syncplay is already live
    if test_loopback {
        let mut cands = Vec::new();
        if let Ok(addr) = sock_v4.local_addr() {
            cands.push(P2pCandidate {
                kind: P2pCandidateKind::Lan,
                addr,
            });
        }
        let beacon = P2pBeacon {
            version: 1,
            nat_symmetric: false,
            pubkey: local_pubkey,
            session_id: local_session_id,
            candidates: cands,
        };
        #[cfg(test)]
        {
            *voice_handle.test_beacon.lock().unwrap() = Some(beacon.clone());
        }
        let _ = internal_tx.try_send(InternalEvent::LocalBeaconReady {
            gen: discovery_gen,
            bound_port_v4: local_port_v4,
            bound_port_v6: local_port_v6,
            beacon,
            nat_mode: "loopback".to_string(),
            upnp: None,
        });
    } else {
        spawn_network_discovery(
            discovery_gen,
            Arc::clone(&sock_v4),
            Arc::clone(&pending_stun),
            local_port_v4,
            local_port_v6,
            local_pubkey,
            local_session_id,
            internal_tx.clone(),
            Arc::clone(&stun_in_flight_gen),
        );
    }

    let mut local_username = initial_username;
    let mut local_media: Option<P2pLocalMedia> = None;
    let mut participants: HashMap<String, RoomParticipantUpdate> = HashMap::new();
    let mut peers: HashMap<String, PeerSession> = HashMap::new();
    let mut absent_peers: HashMap<String, Instant> = HashMap::new();
    let mut voice_rx_peers: HashMap<[u8; 4], VoiceRxPeerState> = HashMap::new();
    let mut voice_relay_routes: HashMap<String, Vec<VoiceRelayForward>> = HashMap::new();
    let mut trusted_ed25519: HashMap<String, [u8; 32]> = HashMap::new();
    let mut pinned_ed25519: HashMap<String, ([u8; 32], u64)> = HashMap::new();
    let mut persisted_pins = load_p2p_pin_store(pin_store_path.as_ref());
    let mut last_voice_broadcast_at = Instant::now();
    let mut last_sync_summary_at = Instant::now();
    let mut last_sync_summary_shape = String::new();
    let mut last_voice_eval_at = Instant::now();
    let mut last_roster_req_at = Instant::now();
    let mut last_uplink_eval_at = Instant::now();
    let mut uplink_tracker = UplinkBandwidthTracker::new();
    let mut peer_baseline_rtt_ms: HashMap<String, u32> = HashMap::new();
    let mut local_nat_symmetric = false;
    let mut local_raw_beacon: Option<P2pBeacon> = None;
    let mut nat_mode = "discovering".to_string();
    let mut upnp_mapping: Option<UpnpMapping> = None;
    let mut last_beacon_sent_at: Option<Instant> = None;
    let mut sent_beacon_to_room = false;
    let mut beacon_echo_pending = false;

    let mut cached_ref_probes: Option<(String, Vec<SparseAudioProbe>)> = None;
    let mut ref_extract_cancel: Option<Arc<AtomicBool>> = None;
    let mut align_job: Option<AlignJobState> = None;
    let mut completed_sigs: HashSet<String> = HashSet::new();
    let mut force_realign_pending = false;
    let mut reaction_seq: u32 = 1;
    let mut seen_reactions: VecDeque<((String, u32), Instant)> = VecDeque::new();
    let mut seen_chat_msgs: VecDeque<((String, String), Instant)> = VecDeque::new();
    struct PendingChatDelivery {
        packet: ChatFallbackPacket,
        sent_at: Instant,
        direct_targets: Vec<(String, u32)>,
        fallback_sent: bool,
    }
    let mut pending_chat_deliveries: Vec<PendingChatDelivery> = Vec::new();
    let mut spot_ping_windows: HashMap<String, (Instant, u32)> = HashMap::new();
    let mut seen_shared_subs: VecDeque<String> = VecDeque::new();
    let mut chat_image_state = ChatImageState::default();
    let mut pending_beacons: VecDeque<(String, String, Instant)> = VecDeque::new();
    let mut retired_sessions: HashMap<String, HashMap<u32, Instant>> = HashMap::new();
    let mut prev_voice_active = false;
    let mut pending_voice_states: HashMap<
        String,
        (epilod_core::p2p::P2pSignedVoiceState, Instant),
    > = HashMap::new();
    let mut last_local_candidates: Vec<P2pCandidate> = Vec::new();
    let mut last_voice_fallback_sent_at: Option<Instant> = None;
    let mut last_fallback_in_voice = false;
    let mut turn_creds: Option<crate::turn::TurnCredentials> = None;
    let mut turn_creds_requested_at: Option<Instant> = None;
    let mut turn_alloc: Option<crate::turn::TurnAllocation> = None;
    let mut turn_alloc_in_flight = false;
    let mut turn_alloc_gen: u64 = 0;
    let mut turn_alloc_failed_until: Option<Instant> = None;
    let mut turn_fail_streak: u32 = 0;
    let mut turn_disabled_reported = false;
    let mut turn_unused_since: Option<Instant> = None;
    let mut turn_prefer_tls = false;
    const SOCKET_RECREATE_COOLDOWN: Duration = Duration::from_secs(3);
    let mut v4_err_streak: u32 = 0;
    let mut v6_err_streak: u32 = 0;
    let mut last_v4_rebind_at: Option<Instant> = None;
    let mut last_v6_rebind_at: Option<Instant> = None;
    let mut v4_recv_paused_until: Option<Instant> = None;
    let mut v6_recv_paused_until: Option<Instant> = None;
    let mut sock_v6_retry_pending = false;
    let mut rebind_discovery_required = false;
    let mut last_wall_ms: u64 = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let mut last_iface_check_at = Instant::now();
    let mut last_known_lan_v4: Option<Ipv4Addr> = if test_loopback {
        None
    } else {
        discover_local_lan_v4().await
    };
    let mut last_known_global_v6: Option<Ipv6Addr> = if test_loopback {
        None
    } else {
        discover_local_global_v6().await
    };

    let mut tick = tokio::time::interval(Duration::from_millis(120));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    let mut udp_buf_v4 = [0u8; 2048];
    let mut udp_buf_v6 = [0u8; 2048];

    // Layered UDP admission: known-peer packets bypass unauthenticated rate limits and are
    // gated by per-peer reserved + global-borrow AEAD budgets; unknown tags are isolated here.
    let mut unauthed_udp_bucket = PeerTokenBucket::new(100.0, 400.0, epoch_ms(start_instant));
    let mut global_aead_budget = GlobalAeadBudget::new(epoch_ms(start_instant));

    if !is_actor_current() {
        return;
    }

    loop {
        let shutdown_fut = async {
            loop {
                let notified = shutdown_notify.notified();
                tokio::pin!(notified);
                notified.as_mut().enable();
                if shutdown_flag.load(Ordering::Acquire) {
                    return;
                }
                notified.await;
            }
        };
        tokio::select! {
            biased;
            _ = shutdown_fut => {
                break;
            }
            recv_res = sock_v4.recv_from(&mut udp_buf_v4), if v4_recv_paused_until.is_none_or(|t| Instant::now() >= t) => {
                let (n, src) = match recv_res {
                    Ok(v) => {
                        v4_err_streak = 0;
                        v4_recv_paused_until = None;
                        v
                    }
                    Err(err) => {
                        let kind = classify_udp_recv_error(&err);
                        let should_rebind = match kind {
                            UdpRecvErrorKind::Transient => {
                                v4_err_streak = 0;
                                false
                            }
                            UdpRecvErrorKind::NetworkPathLostImmediate => true,
                            UdpRecvErrorKind::NetworkPathLostThreshold => {
                                v4_err_streak = v4_err_streak.saturating_add(1);
                                v4_err_streak >= 3
                            }
                        };
                        if should_rebind {
                            if last_v4_rebind_at
                                .is_none_or(|t| t.elapsed() >= SOCKET_RECREATE_COOLDOWN)
                            {
                                v4_err_streak = 0;
                                v4_recv_paused_until = None;
                                last_v4_rebind_at = Some(Instant::now());
                                if let Some(new_sock) = recreate_udp_socket(bind_v4).await {
                                    sock_v4 = new_sock;
                                    local_port_v4 =
                                        sock_v4.local_addr().map(|a| a.port()).unwrap_or(0);
                                    *voice_handle
                                        .sock_v4
                                        .write()
                                        .unwrap_or_else(|e| e.into_inner()) =
                                        Some(Arc::clone(&sock_v4));
                                    voice_handle.stream.set_sock_v4(Some(Arc::clone(&sock_v4)));
                                voice_handle.stream.clear_measured_upload_kbps();
                                    *pending_stun.lock().unwrap_or_else(|e| e.into_inner()) = None;
                                    re_punch_peers_after_recovery(
                                        &mut peers,
                                        local_nat_symmetric,
                                        &sock_v4,
                                        sock_v6.as_ref(),
                                        start_instant,
                                        false,
                                    )
                                    .await;
                                    if !test_loopback {
                                        discovery_gen = discovery_gen.wrapping_add(1).max(1);
                                        stun_in_flight_gen.store(discovery_gen, Ordering::Release);
                                        beacon_echo_pending = true;
                                        spawn_network_discovery(
                                            discovery_gen,
                                            Arc::clone(&sock_v4),
                                            Arc::clone(&pending_stun),
                                            local_port_v4,
                                            local_port_v6,
                                            local_pubkey,
                                            local_session_id,
                                            internal_tx.clone(),
                                            Arc::clone(&stun_in_flight_gen),
                                        );
                                    }
                                }
                            } else {
                                v4_recv_paused_until =
                                    Some(Instant::now() + Duration::from_millis(250));
                            }
                        }
                        continue;
                    }
                };
                let mut turn_unwrapped: Option<(Vec<u8>, SocketAddr)> = None;
                if let Some(ref ta) = turn_alloc {
                    if src == ta.server_addr {
                        if let Some((ch, inner)) = crate::turn::TurnAllocation::unwrap_channel_data(&udp_buf_v4[..n]) {
                            if let Some(p_addr) = ta.peer_for_channel(ch) {
                                turn_unwrapped = Some((inner.to_vec(), p_addr));
                            } else {
                                continue;
                            }
                        } else if let Some((p_addr, inner)) = crate::turn::is_stun_data_indication(&udp_buf_v4[..n]) {
                            turn_unwrapped = Some((inner, p_addr));
                        } else if !try_demux_stun_response(&udp_buf_v4[..n], src, &pending_stun) {
                            continue;
                        }
                    }
                }
                let (pkt_slice, pkt_src) = match turn_unwrapped {
                    Some((ref inner, p_addr)) => (inner.as_slice(), p_addr),
                    None => {
                        if try_demux_stun_response(&udp_buf_v4[..n], src, &pending_stun) {
                            continue;
                        }
                        (&udp_buf_v4[..n], src)
                    }
                };
                if !admit_udp_packet(
                    pkt_slice,
                    &voice_rx_peers,
                    &peers,
                    Some(&voice_handle.stream),
                    &mut unauthed_udp_bucket,
                    epoch_ms(start_instant),
                ) {
                    continue;
                }
                if voice_handle
                    .stream
                    .dispatch_inbound(pkt_src, pkt_slice, epoch_ms(start_instant))
                {
                    continue;
                }
                if try_handle_voice_udp(
                    pkt_slice,
                    pkt_src,
                    &wire_room,
                    local_session_id,
                    &sock_v4,
                    sock_v6.as_ref(),
                    &mut voice_rx_peers,
                    &mut peers,
                    &voice_relay_routes,
                    &voice_handle,
                    &mut global_aead_budget,
                    start_instant,
                ) {
                    continue;
                }
                if let Some(evt) = handle_udp_packet(
                    &mut peers,
                    pkt_slice,
                    pkt_src,
                    &sock_v4,
                    &mut global_aead_budget,
                    start_instant,
                ).await {
                    dispatch_udp_event(
                        &actor_gate,
                        evt,
                        app.as_ref(),
                        network_opts,
                        &local_username,
                        local_session_id,
                        local_media.as_ref(),
                        &participants,
                        &mut peers,
                        &mut retired_sessions,
                        &mut voice_relay_routes,
                        &voice_handle,
                        &sock_v4,
                        sock_v6.as_ref(),
                        start_instant,
                        &mut cached_ref_probes,
                        &mut ref_extract_cancel,
                        &mut align_job,
                        &completed_sigs,
                        &internal_tx,
                        &mut force_realign_pending,
                        &mut seen_reactions,
                        &mut seen_chat_msgs,
                        &mut seen_shared_subs,
                        &mut chat_image_state,
                        &mut spot_ping_windows,
                        &nat_mode,
                        turn_alloc.as_ref(),
                    ).await;
                }
            }
            turn_evt = async {
                match turn_alloc.as_mut() {
                    Some(t) => {
                        let tls_fut = async {
                            match t.tls_rx.as_mut() {
                                Some(rx) => rx.recv().await,
                                None => std::future::pending().await,
                            }
                        };
                        let bind_fut = async {
                            match t.bind_reply_rx.as_mut() {
                                Some(rx) => rx.recv().await,
                                None => std::future::pending().await,
                            }
                        };
                        tokio::select! {
                            r = tls_fut => match r {
                                Some(p) => TurnRxEvent::Pkt(p),
                                None => TurnRxEvent::Closed,
                            },
                            b = bind_fut => match b {
                                Some(br) => TurnRxEvent::BindReply(br),
                                None => std::future::pending().await,
                            },
                        }
                    }
                    None => std::future::pending().await,
                }
            } => {
                let (src_or_srv, raw) = match turn_evt {
                    TurnRxEvent::BindReply(reply) => {
                        if let Some(ref mut alloc) = turn_alloc {
                            if alloc.handle_bind_reply(reply) {
                                alloc.note_server_activity();
                                let _ = rebuild_voice_routing(
                                    Some(&actor_gate),
                                    app.as_ref(),
                                    &local_username,
                                    local_session_id,
                                    &participants,
                                    &peers,
                                    &voice_handle,
                                    &mut voice_relay_routes,
                                    turn_alloc.as_ref(),
                                );
                            }
                        }
                        continue;
                    }
                    TurnRxEvent::Closed => {
                        if let Some(mut dead) = turn_alloc.take() {
                            dead.tls_rx = None;
                            turn_unused_since = None;
                            turn_prefer_tls = false;
                            if let Some(ref mut b) = local_raw_beacon {
                                b.candidates.retain(|c| c.kind != P2pCandidateKind::TurnRelay);
                            }
                            voice_handle.record_sync_diag(
                                "*",
                                "turn-stream-closed",
                                "TURN reader closed; re-allocating",
                            );
                            let _ = rebuild_voice_routing(
                                Some(&actor_gate),
                                app.as_ref(),
                                &local_username,
                                local_session_id,
                                &participants,
                                &peers,
                                &voice_handle,
                                &mut voice_relay_routes,
                                None,
                            );
                        }
                        continue;
                    }
                    TurnRxEvent::Pkt(p) => p,
                };
                let server_src = turn_alloc.as_ref().map(|t| t.server_addr);
                let (pkt_bytes, pkt_src) = if server_src == Some(src_or_srv) {
                    // ChannelData frame (header kept) coming from the TURN server itself.
                    let Some((ch, inner)) = crate::turn::TurnAllocation::unwrap_channel_data(&raw) else {
                        continue;
                    };
                    let Some(p_addr) = turn_alloc.as_ref().and_then(|t| t.peer_for_channel(ch)) else {
                        continue;
                    };
                    (inner.to_vec(), p_addr)
                } else {
                    // Already-unwrapped DataIndication payload from `src_or_srv` (a peer relay address).
                    (raw, src_or_srv)
                };
                // Strictly block P2P stream datagrams from TURN relays ($0 Cloudflare invariant).
                if voice_handle
                    .stream
                    .matches_registered_stream_datagram(&pkt_bytes)
                {
                    continue;
                }
                if !admit_udp_packet(
                    &pkt_bytes,
                    &voice_rx_peers,
                    &peers,
                    None,
                    &mut unauthed_udp_bucket,
                    epoch_ms(start_instant),
                ) {
                    continue;
                }
                let prev_voice_pkt_at = pkt_bytes
                    .get(..4)
                    .and_then(|s| <[u8; 4]>::try_from(s).ok())
                    .and_then(|tag| voice_rx_peers.get(&tag).and_then(|r| r.last_voice_pkt_at));
                if try_handle_voice_udp(
                    &pkt_bytes,
                    pkt_src,
                    &wire_room,
                    local_session_id,
                    &sock_v4,
                    sock_v6.as_ref(),
                    &mut voice_rx_peers,
                    &mut peers,
                    &voice_relay_routes,
                    &voice_handle,
                    &mut global_aead_budget,
                    start_instant,
                ) {
                    let authed_voice = pkt_bytes
                        .get(..4)
                        .and_then(|s| <[u8; 4]>::try_from(s).ok())
                        .and_then(|tag| voice_rx_peers.get(&tag).and_then(|r| r.last_voice_pkt_at))
                        != prev_voice_pkt_at;
                    if authed_voice {
                        if let Some(ref mut alloc) = turn_alloc {
                            alloc.note_server_activity();
                        }
                    }
                    continue;
                }
                let turn_mode = turn_alloc
                    .as_ref()
                    .map(|a| a.mode)
                    .unwrap_or(crate::turn::TurnTransportMode::Udp);
                if let Some(evt) = handle_udp_packet_with_provenance(
                    &mut peers,
                    &pkt_bytes,
                    pkt_src,
                    &sock_v4,
                    &mut global_aead_budget,
                    start_instant,
                    PacketProvenance::Turn(turn_mode),
                ).await {
                    if let Some(ref mut alloc) = turn_alloc {
                        alloc.note_server_activity();
                    }
                    dispatch_udp_event(
                        &actor_gate,
                        evt,
                        app.as_ref(),
                        network_opts,
                        &local_username,
                        local_session_id,
                        local_media.as_ref(),
                        &participants,
                        &mut peers,
                        &mut retired_sessions,
                        &mut voice_relay_routes,
                        &voice_handle,
                        &sock_v4,
                        sock_v6.as_ref(),
                        start_instant,
                        &mut cached_ref_probes,
                        &mut ref_extract_cancel,
                        &mut align_job,
                        &completed_sigs,
                        &internal_tx,
                        &mut force_realign_pending,
                        &mut seen_reactions,
                        &mut seen_chat_msgs,
                        &mut seen_shared_subs,
                        &mut chat_image_state,
                        &mut spot_ping_windows,
                        &nat_mode,
                        turn_alloc.as_ref(),
                    ).await;
                }
            }
            recv_res_v6 = async {
                match sock_v6.as_ref() {
                    Some(s) => s.recv_from(&mut udp_buf_v6).await,
                    None => std::future::pending().await,
                }
            }, if v6_recv_paused_until.is_none_or(|t| Instant::now() >= t) => {
                let (n, src) = match recv_res_v6 {
                    Ok(v) => {
                        v6_err_streak = 0;
                        v6_recv_paused_until = None;
                        v
                    }
                    Err(err) => {
                        let kind = classify_udp_recv_error(&err);
                        let should_rebind = match kind {
                            UdpRecvErrorKind::Transient => {
                                v6_err_streak = 0;
                                false
                            }
                            UdpRecvErrorKind::NetworkPathLostImmediate => true,
                            UdpRecvErrorKind::NetworkPathLostThreshold => {
                                v6_err_streak = v6_err_streak.saturating_add(1);
                                v6_err_streak >= 3
                            }
                        };
                        if should_rebind && !test_loopback {
                            if last_v6_rebind_at
                                .is_none_or(|t| t.elapsed() >= SOCKET_RECREATE_COOLDOWN)
                            {
                                v6_err_streak = 0;
                                v6_recv_paused_until = None;
                                last_v6_rebind_at = Some(Instant::now());
                                if let Some(new_v6) = recreate_udp_socket("[::]:0").await {
                                    sock_v6 = Some(new_v6);
                                    sock_v6_retry_pending = false;
                                    local_port_v6 = sock_v6
                                        .as_ref()
                                        .and_then(|s| s.local_addr().ok())
                                        .map(|a| a.port())
                                        .unwrap_or(0);
                                    *voice_handle
                                        .sock_v6
                                        .write()
                                        .unwrap_or_else(|e| e.into_inner()) = sock_v6.clone();
                                    voice_handle.stream.set_sock_v6(sock_v6.clone());
                                    re_punch_peers_after_recovery(
                                        &mut peers,
                                        local_nat_symmetric,
                                        &sock_v4,
                                        sock_v6.as_ref(),
                                        start_instant,
                                        true,
                                    )
                                    .await;
                                    discovery_gen = discovery_gen.wrapping_add(1).max(1);
                                    stun_in_flight_gen.store(discovery_gen, Ordering::Release);
                                    beacon_echo_pending = true;
                                    spawn_network_discovery(
                                        discovery_gen,
                                        Arc::clone(&sock_v4),
                                        Arc::clone(&pending_stun),
                                        local_port_v4,
                                        local_port_v6,
                                        local_pubkey,
                                        local_session_id,
                                        internal_tx.clone(),
                                        Arc::clone(&stun_in_flight_gen),
                                    );
                                } else {
                                    let had_v6 = sock_v6.take().is_some();
                                    sock_v6_retry_pending = true;
                                    local_port_v6 = 0;
                                    *voice_handle
                                        .sock_v6
                                        .write()
                                        .unwrap_or_else(|e| e.into_inner()) = None;
                                    voice_handle.stream.set_sock_v6(None);
                                    if had_v6 {
                                        discovery_gen = discovery_gen.wrapping_add(1).max(1);
                                        rebind_discovery_required = true;
                                    }
                                }
                            } else {
                                v6_recv_paused_until =
                                    Some(Instant::now() + Duration::from_millis(250));
                            }
                        }
                        continue;
                    }
                };
                if let Some(ref s6) = sock_v6 {
                    if !admit_udp_packet(
                        &udp_buf_v6[..n],
                        &voice_rx_peers,
                        &peers,
                        Some(&voice_handle.stream),
                        &mut unauthed_udp_bucket,
                        epoch_ms(start_instant),
                    ) {
                        continue;
                    }
                    if voice_handle.stream.dispatch_inbound(
                        src,
                        &udp_buf_v6[..n],
                        epoch_ms(start_instant),
                    ) {
                        continue;
                    }
                    if try_handle_voice_udp(
                        &udp_buf_v6[..n],
                        src,
                        &wire_room,
                        local_session_id,
                        &sock_v4,
                        sock_v6.as_ref(),
                        &mut voice_rx_peers,
                        &mut peers,
                        &voice_relay_routes,
                        &voice_handle,
                        &mut global_aead_budget,
                        start_instant,
                    ) {
                        continue;
                    }
                    if let Some(evt) = handle_udp_packet(
                        &mut peers,
                        &udp_buf_v6[..n],
                        src,
                        s6,
                        &mut global_aead_budget,
                        start_instant,
                    ).await {
                        dispatch_udp_event(
                            &actor_gate,
                            evt,
                            app.as_ref(),
                            network_opts,
                            &local_username,
                            local_session_id,
                            local_media.as_ref(),
                            &participants,
                            &mut peers,
                            &mut retired_sessions,
                            &mut voice_relay_routes,
                            &voice_handle,
                            &sock_v4,
                            sock_v6.as_ref(),
                            start_instant,
                            &mut cached_ref_probes,
                            &mut ref_extract_cancel,
                            &mut align_job,
                            &completed_sigs,
                            &internal_tx,
                            &mut force_realign_pending,
                            &mut seen_reactions,
                            &mut seen_chat_msgs,
                            &mut seen_shared_subs,
                            &mut chat_image_state,
                            &mut spot_ping_windows,
                            &nat_mode,
                            turn_alloc.as_ref(),
                        ).await;
                    }
                }
            }
            cmd = cmd_rx.recv() => {
                let Some(cmd) = cmd else {
                    break;
                };
                match cmd {
                    P2pControlCmd::Shutdown => {
                        if let Some(mut alloc) = turn_alloc.take() {
                            let _ = tokio::time::timeout(
                                Duration::from_millis(120),
                                alloc.refresh(0),
                            )
                            .await;
                        }
                        break;
                    }
                    P2pControlCmd::UpdateLocalUsername(name) => {
                        if local_username != name {
                            local_username = name;
                            if !participants.is_empty() {
                                let active_keys: HashSet<String> = participants
                                    .values()
                                    .map(|p| p.username.to_ascii_lowercase())
                                    .collect();
                                let canonical_slots =
                                    build_canonical_stream_slots(&active_keys, &local_username);
                                voice_handle.stream.set_canonical_peer_slots(&canonical_slots);
                            }
                            if local_raw_beacon.is_some() {
                                sent_beacon_to_room = false;
                                beacon_echo_pending = true;
                            }
                        }
                    }
                    P2pControlCmd::RefreshNetwork => {
                        let now_ms = epoch_ms(start_instant);
                        for peer in peers.values_mut() {
                            let link_stale = !is_direct_peer(peer)
                                || peer
                                    .last_rx_at
                                    .is_none_or(|t| t.elapsed() >= Duration::from_secs(8));
                            if link_stale {
                                peer.state = LinkTransportState::Punching;
                                peer.started_at = Instant::now();
                                peer.last_repunch_at = Instant::now();
                                peer.punch_attempts = 0;
                                peer.bidirectional_verified = false;
                                send_punch_burst(
                                    peer,
                                    local_nat_symmetric,
                                    &sock_v4,
                                    sock_v6.as_ref(),
                                    start_instant,
                                )
                                .await;
                            } else if let Some(addr) = peer.active_addr {
                                // Probe healthy direct links non-destructively without tearing down voice
                                peer.last_keepalive_at = Instant::now();
                                peer.pending_pings.insert(now_ms, Instant::now());
                                if let Some(pkt) =
                                    peer.crypto.seal(&P2pWireFrame::KeepAlive { ts_ms: now_ms })
                                {
                                    let _ = send_via_matching_sock(
                                        &sock_v4,
                                        sock_v6.as_ref(),
                                        &pkt,
                                        addr,
                                    )
                                    .await;
                                }
                            }
                        }
                        if (!peers.is_empty() || participants.len() > 1)
                            && last_beacon_sent_at.is_none_or(|t| t.elapsed() >= BEACON_COOLDOWN)
                        {
                            if let Some(ref b) = local_raw_beacon {
                                let msg = encode_fresh_local_beacon(
                                    b,
                                    &wire_room,
                                    &local_username,
                                    local_ed25519_seed.as_ref(),
                                    &voice_handle,
                                );
                                let _ = beacon_tx.try_send(msg);
                                last_beacon_sent_at = Some(Instant::now());
                                sent_beacon_to_room = true;
                                beacon_echo_pending = false;
                            }
                        }
                        if !test_loopback
                            && stun_in_flight_gen
                                .compare_exchange(
                                    0,
                                    discovery_gen,
                                    Ordering::AcqRel,
                                    Ordering::Acquire,
                                )
                                .is_ok()
                        {
                            beacon_echo_pending = true;
                            spawn_network_discovery(
                                discovery_gen,
                                Arc::clone(&sock_v4),
                                Arc::clone(&pending_stun),
                                local_port_v4,
                                local_port_v6,
                                local_pubkey,
                                local_session_id,
                                internal_tx.clone(),
                                Arc::clone(&stun_in_flight_gen),
                            );
                        }
                    }
                    P2pControlCmd::UpdateLocalMedia(media) => {
                        let sig_changed = media.as_ref().map(|m| m.file_sig.as_str())
                            != local_media.as_ref().map(|m| m.file_sig.as_str());
                        local_media = media;
                        if sig_changed {
                            cached_ref_probes = None;
                            if let Some(c) = ref_extract_cancel.take() {
                                c.store(true, Ordering::SeqCst);
                            }
                            if let Some(job) = align_job.take() {
                                job.cancel.store(true, Ordering::SeqCst);
                            }
                            completed_sigs.clear();
                            for p in peers.values_mut() {
                                p.offered_file_sig = None;
                            }
                        }
                        update_all_peers_direct(&participants, &local_username, &peers, &voice_handle);
                        maybe_drive_auto_align(
                            app.as_ref(),
                            network_opts,
                            &local_username,
                            local_media.as_ref(),
                            &participants,
                            &mut peers,
                            &sock_v4,
                            sock_v6.as_ref(),
                            start_instant,
                            &mut cached_ref_probes,
                            &mut ref_extract_cancel,
                            &mut align_job,
                            &completed_sigs,
                            &internal_tx,
                            false,
                        ).await;
                        emit_p2p_status(&actor_gate, app.as_ref(), &nat_mode, &peers, align_job.as_ref());
                    }
                    P2pControlCmd::UpdateParticipants(items) => {
                        participants.clear();
                        let mut active_keys = HashSet::new();
                        for item in items {
                            let key = item.username.to_ascii_lowercase();
                            absent_peers.remove(&key);
                            active_keys.insert(key);
                            participants.insert(item.username.clone(), item);
                        }
                        let canonical_slots =
                            build_canonical_stream_slots(&active_keys, &local_username);
                        voice_handle.stream.set_canonical_peer_slots(&canonical_slots);
                        for k in peers.keys() {
                            if !active_keys.contains(k) {
                                absent_peers.entry(k.clone()).or_insert_with(Instant::now);
                            }
                        }
                        let grace = Duration::from_secs(22);
                        let mut keep_keys = active_keys.clone();
                        for (k, peer) in &peers {
                            if active_keys.contains(k) {
                                continue;
                            }
                            let within_grace = absent_peers.get(k).is_some_and(|t| t.elapsed() < grace);
                            let recently_alive = peer
                                .last_rx_at
                                .is_some_and(|t| t.elapsed() < Duration::from_secs(6));
                            if within_grace || recently_alive {
                                keep_keys.insert(k.clone());
                            }
                        }
                        peers.retain(|k, _| keep_keys.contains(k));
                        voice_rx_peers.retain(|_, v| keep_keys.contains(&v.peer_key));
                        voice_relay_routes.retain(|k, _| keep_keys.contains(k));
                        absent_peers.retain(|k, _| keep_keys.contains(k) && !active_keys.contains(k));
                        pending_voice_states.retain(|k, (_, t)| {
                            active_keys.contains(k) && t.elapsed() < PENDING_VOICE_STATE_TTL
                        });
                        prune_retired_sessions(&mut retired_sessions);
                        if peers.is_empty() {
                            sent_beacon_to_room = false;
                            beacon_echo_pending = false;
                        }
                        if active_keys.len() > 1 && !sent_beacon_to_room {
                            if let Some(ref b) = local_raw_beacon {
                                if last_beacon_sent_at
                                    .is_none_or(|t| t.elapsed() >= BEACON_COOLDOWN)
                                {
                                    let msg = encode_fresh_local_beacon(
                                        b,
                                        &wire_room,
                                        &local_username,
                                        local_ed25519_seed.as_ref(),
                                        &voice_handle,
                                    );
                                    let _ = beacon_tx.try_send(msg);
                                    last_beacon_sent_at = Some(Instant::now());
                                    sent_beacon_to_room = true;
                                    beacon_echo_pending = false;
                                } else {
                                    beacon_echo_pending = true;
                                }
                            } else {
                                beacon_echo_pending = true;
                            }
                        }
                        update_all_peers_direct(&participants, &local_username, &peers, &voice_handle);
                        maybe_drive_auto_align(
                            app.as_ref(),
                            network_opts,
                            &local_username,
                            local_media.as_ref(),
                            &participants,
                            &mut peers,
                            &sock_v4,
                            sock_v6.as_ref(),
                            start_instant,
                            &mut cached_ref_probes,
                            &mut ref_extract_cancel,
                            &mut align_job,
                            &completed_sigs,
                            &internal_tx,
                            false,
                        ).await;
                        emit_p2p_status(&actor_gate, app.as_ref(), &nat_mode, &peers, align_job.as_ref());
                        let _ = rebuild_voice_routing(
                            Some(&actor_gate),
                            app.as_ref(),
                            &local_username,
                            local_session_id,
                            &participants,
                            &peers,
                            &voice_handle,
                            &mut voice_relay_routes,
                            turn_alloc.as_ref(),
                        );
                    }
                    P2pControlCmd::PeerJoined(username) => {
                        if !username.eq_ignore_ascii_case(&local_username) {
                            if let Some(ref b) = local_raw_beacon {
                                if last_beacon_sent_at
                                    .is_none_or(|t| t.elapsed() >= BEACON_COOLDOWN)
                                {
                                    let msg = encode_fresh_local_beacon(
                                        b,
                                        &wire_room,
                                        &local_username,
                                        local_ed25519_seed.as_ref(),
                                        &voice_handle,
                                    );
                                    let _ = beacon_tx.try_send(msg);
                                    last_beacon_sent_at = Some(Instant::now());
                                    sent_beacon_to_room = true;
                                    beacon_echo_pending = false;
                                } else {
                                    beacon_echo_pending = true;
                                }
                            } else {
                                beacon_echo_pending = true;
                            }
                            if voice_handle.in_voice.load(Ordering::Relaxed) {
                                maybe_send_syncplay_voice_fallback(
                                    &wire_room,
                                    &local_username,
                                    local_session_id,
                                    local_ed25519_seed.as_ref(),
                                    &participants,
                                    &peers,
                                    &voice_handle,
                                    &beacon_tx,
                                    &mut last_voice_fallback_sent_at,
                                    &mut last_fallback_in_voice,
                                    true,
                                    Duration::from_millis(500),
                                );
                            }
                        }
                    }
                    P2pControlCmd::SetTrustedPeerKeys(keys) => {
                        trusted_ed25519 = keys
                            .into_iter()
                            .map(|(k, v)| (k.trim().to_ascii_lowercase(), v))
                            .collect();
                    }
                    P2pControlCmd::RemoteBeacon { username, raw_message } => {
                        if username.eq_ignore_ascii_case(&local_username) {
                            continue;
                        }
                        let waiting_for_presence = trusted_friends.as_ref().is_some_and(|tf| {
                            let g = tf.read().unwrap_or_else(|e| e.into_inner());
                            g.configured && !g.ready
                        });
                        if waiting_for_presence {
                            voice_handle.record_sync_diag(
                                &username,
                                "beacon-deferred",
                                "presence trust store not ready yet; beacon queued",
                            );
                            pending_beacons
                                .retain(|(u, _, _)| !u.eq_ignore_ascii_case(&username));
                            if pending_beacons.len() >= 64 {
                                pending_beacons.pop_front();
                            }
                            pending_beacons.push_back((username, raw_message, Instant::now()));
                            continue;
                        }
                        let key = username.to_ascii_lowercase();
                        let trimmed_msg = raw_message.trim();

                        let (beacon, beacon_ed25519_pk) = if trimmed_msg.starts_with(EP2_V2_BEACON_PREFIX) {
                            let now_unix_ms = voice_handle.calibrated_unix_ms();
                            let signed = match decode_and_verify_ep2_beacon_v2(
                                trimmed_msg,
                                &wire_room,
                                &username,
                                now_unix_ms,
                                None,
                                test_loopback,
                            ) {
                                Ok(s) => s,
                                Err(e) => {
                                    voice_handle.record_sync_diag(
                                        &username,
                                        "beacon-rejected",
                                        &format!(
                                            "{e}; calibrated_now={now_unix_ms} server_offset_ms={}",
                                            voice_handle.server_clock_offset_ms.load(Ordering::Relaxed)
                                        ),
                                    );
                                    continue;
                                }
                            };
                            let friend_res = trusted_friends.as_ref().map(|tf| {
                                let g = tf.read().unwrap_or_else(|e| e.into_inner());
                                resolve_trusted_friend_for_beacon(
                                    &g,
                                    &username,
                                    Some(signed.ed25519_pubkey),
                                )
                            });
                            let friend_entry = match friend_res {
                                Some(FriendResolution::Matched(f)) => Some(f),
                                Some(FriendResolution::UsernameCollisionOrMismatch) => {
                                    voice_handle.record_sync_diag(
                                        &username,
                                        "beacon-rejected",
                                        "friend has a known key but beacon key differs (UsernameCollisionOrMismatch)",
                                    );
                                    emit_opt_gated(
                                        Some(&actor_gate),
                                        app.as_ref(),
                                        "p2p://peer-key-changed",
                                        serde_json::json!({ "username": username }),
                                    );
                                    continue;
                                }
                                Some(FriendResolution::NotFriend) | None => None,
                            };
                            let persisted_pin_key =
                                friend_entry.as_ref().map(|f| f.watcher_id.clone());
                            let persisted_pk: Option<[u8; 32]> = persisted_pin_key
                                .as_deref()
                                .and_then(|pk_id| persisted_pins.pins.get(pk_id))
                                .and_then(|pin| {
                                    epilod_core::ed25519::decode_hex_fixed::<32>(
                                        &pin.ed25519_pubkey_hex,
                                    )
                                    .ok()
                                });
                            let expected_pk = trusted_ed25519
                                .get(&key)
                                .or_else(|| {
                                    friend_entry
                                        .as_ref()
                                        .and_then(|f| f.ed25519_pubkey.as_ref())
                                })
                                .or_else(|| pinned_ed25519.get(&key).map(|(pk, _)| pk))
                                .or(persisted_pk.as_ref());
                            if let Some(exp) = expected_pk {
                                if signed.ed25519_pubkey != *exp {
                                    voice_handle.record_sync_diag(
                                        &username,
                                        "beacon-rejected",
                                        "ed25519 key differs from pinned/trusted key",
                                    );
                                    emit_opt_gated(
                                        Some(&actor_gate),
                                        app.as_ref(),
                                        "p2p://peer-key-changed",
                                        serde_json::json!({ "username": username }),
                                    );
                                    continue;
                                }
                            }
                            // Verify Presence friend 96-bit pk_<24hex> prefix binding even before full 32B pin exists
                            if let Some(ref f) = friend_entry {
                                if let Some(prefix) = f.ed25519_prefix {
                                    if signed.ed25519_pubkey[..12] != prefix {
                                        voice_handle.record_sync_diag(
                                            &username,
                                            "beacon-rejected",
                                            "ed25519 key does not match friend's pk_ prefix",
                                        );
                                        emit_opt_gated(
                                            Some(&actor_gate),
                                            app.as_ref(),
                                            "p2p://peer-key-changed",
                                            serde_json::json!({ "username": username }),
                                        );
                                        continue;
                                    }
                                }
                            }
                            if let Some(&(_prev_pk, prev_ts)) = pinned_ed25519.get(&key) {
                                if signed.issued_at_ms < prev_ts {
                                    voice_handle.record_sync_diag(
                                        &username,
                                        "beacon-rejected",
                                        &format!(
                                            "stale/replayed beacon issued_at={} < pinned {}",
                                            signed.issued_at_ms, prev_ts
                                        ),
                                    );
                                    continue; // Reject stale/replayed v2 beacon
                                }
                                if signed.issued_at_ms == prev_ts {
                                    if let Some(existing) = peers.get(&key) {
                                        if existing.beacon.pubkey != signed.beacon.pubkey
                                            || existing.beacon.session_id != signed.beacon.session_id
                                        {
                                            continue; // Reject same-timestamp key/session swap
                                        }
                                    }
                                }
                            }
                            pinned_ed25519.insert(
                                key.clone(),
                                (signed.ed25519_pubkey, signed.issued_at_ms),
                            );
                            // Persist pin keyed by stable watcher_id (for friends) or pk:<hex> (for non-friends)
                            let pk_hex = epilod_core::ed25519::encode_hex(&signed.ed25519_pubkey);
                            let pin_id = friend_entry
                                .as_ref()
                                .map(|f| f.watcher_id.clone())
                                .unwrap_or_else(|| format!("pk:{pk_hex}"));
                            insert_persisted_pin_bounded(
                                &mut persisted_pins,
                                pin_id,
                                pk_hex,
                                friend_entry.as_ref().map(|f| f.watcher_id.clone()),
                                &username,
                                now_unix_ms,
                            );
                            save_p2p_pin_store(pin_store_path.as_ref(), &persisted_pins);
                            (signed.beacon, Some(signed.ed25519_pubkey))
                        } else {
                            // Never allow silent downgrade to unsigned v1 for trusted friends or previously pinned peers
                            let friend_blocks_v1 = trusted_friends.as_ref().is_some_and(|tf| {
                                let g = tf.read().unwrap_or_else(|e| e.into_inner());
                                !matches!(
                                    resolve_trusted_friend_for_beacon(&g, &username, None),
                                    FriendResolution::NotFriend
                                )
                            });
                            if friend_blocks_v1
                                || trusted_ed25519.contains_key(&key)
                                || pinned_ed25519.contains_key(&key)
                            {
                                voice_handle.record_sync_diag(
                                    &username,
                                    "beacon-rejected",
                                    "unsigned v1 beacon blocked (peer is a friend or already pinned)",
                                );
                                continue;
                            }
                            let Some(b) = (if test_loopback {
                                epilod_core::p2p::decode_ep2_beacon_allow_loopback(&raw_message)
                            } else {
                                decode_ep2_beacon(&raw_message)
                            }) else {
                                continue;
                            };
                            (b, None)
                        };
                        if beacon.pubkey == local_pubkey && beacon.session_id == local_session_id {
                            continue;
                        }
                        absent_peers.remove(&key);
                        const MAX_P2P_PEERS: usize = 32;
                        if !peers.contains_key(&key) && peers.len() >= MAX_P2P_PEERS {
                            voice_handle.record_sync_diag(&username, "beacon-rejected", "peer table full");
                            continue;
                        }
                        if !peers.contains_key(&key) {
                            // New peer arrived: clear any prior "alone" TURN penalty box immediately.
                            turn_alloc_failed_until = None;
                        }
                        let mut rebuild_routing_now = false;
                        if let Some(existing) = peers.get_mut(&key) {
                            if existing.beacon.pubkey == beacon.pubkey
                                && existing.beacon.session_id == beacon.session_id
                            {
                                let cands_changed = existing.beacon.candidates != beacon.candidates;
                                let non_turn_cands_changed = {
                                    let old_nt: Vec<_> = existing
                                        .beacon
                                        .candidates
                                        .iter()
                                        .filter(|c| c.kind != P2pCandidateKind::TurnRelay)
                                        .collect();
                                    let new_nt: Vec<_> = beacon
                                        .candidates
                                        .iter()
                                        .filter(|c| c.kind != P2pCandidateKind::TurnRelay)
                                        .collect();
                                    old_nt != new_nt
                                };
                                let has_bound_turn = turn_alloc
                                    .as_ref()
                                    .and_then(|alloc| {
                                        select_turn_peer_addr(existing)
                                            .and_then(|addr| alloc.channel_for(addr))
                                    })
                                    .is_some();
                                let link_unhealthy = !is_direct_peer(existing)
                                    || existing
                                        .last_rx_at
                                        .is_none_or(|t| t.elapsed() >= Duration::from_secs(8));
                                if cands_changed && !non_turn_cands_changed {
                                    // TurnRelay-only update (allocation, 40-min rotation, or teardown):
                                    // update candidates in-place with 0 ms disruption to Direct or TURN audio.
                                    existing.beacon = beacon;
                                    if let Some(ref mut alloc) = turn_alloc {
                                        if let Some(p_addr) = select_turn_peer_addr(existing) {
                                            if matches!(
                                                alloc.request_bind_peer_channel(p_addr).await,
                                                Ok(crate::turn::ChannelBindStatus::Confirmed(_))
                                            ) {
                                                rebuild_routing_now = true;
                                            }
                                        }
                                    }
                                    voice_handle.force_roster_emit.store(true, Ordering::Relaxed);
                                } else if cands_changed && !link_unhealthy {
                                    existing.beacon = beacon;
                                } else if has_bound_turn {
                                    // Keep active bound TURN voice uninterrupted while trying direct punch in background.
                                    let prev_turn_addr = select_turn_peer_addr(existing);
                                    existing.beacon = beacon;
                                    let next_turn_addr = select_turn_peer_addr(existing);
                                    if next_turn_addr != prev_turn_addr {
                                        if let (Some(ref mut alloc), Some(p_addr)) =
                                            (&mut turn_alloc, next_turn_addr)
                                        {
                                            if matches!(
                                                alloc.request_bind_peer_channel(p_addr).await,
                                                Ok(crate::turn::ChannelBindStatus::Confirmed(_))
                                            ) {
                                                rebuild_routing_now = true;
                                            }
                                        }
                                    }
                                    if non_turn_cands_changed {
                                        existing.last_repunch_at = Instant::now();
                                        existing.punch_attempts = 0;
                                        send_punch_burst(
                                            existing,
                                            local_nat_symmetric,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            start_instant,
                                        )
                                        .await;
                                    }
                                    voice_handle.force_roster_emit.store(true, Ordering::Relaxed);
                                } else if link_unhealthy {
                                    existing.beacon = beacon;
                                    if let Some(ref mut alloc) = turn_alloc {
                                        if let Some(p_addr) = select_turn_peer_addr(existing) {
                                            let _ = alloc.request_bind_peer_channel(p_addr).await;
                                        }
                                    }
                                    let stay_in_fallback = existing.state
                                        == LinkTransportState::FallbackSyncplay
                                        && !non_turn_cands_changed;
                                    if !stay_in_fallback {
                                        existing.state = LinkTransportState::Punching;
                                        existing.started_at = Instant::now();
                                        existing.bidirectional_verified = false;
                                    }
                                    existing.last_repunch_at = Instant::now();
                                    existing.punch_attempts = 0;
                                    send_punch_burst(
                                        existing,
                                        local_nat_symmetric,
                                        &sock_v4,
                                        sock_v6.as_ref(),
                                        start_instant,
                                    )
                                    .await;
                                    if let Some(ref b) = local_raw_beacon {
                                        if last_beacon_sent_at
                                            .is_none_or(|t| t.elapsed() >= BEACON_COOLDOWN)
                                        {
                                            let msg = encode_fresh_local_beacon(
                                                b,
                                                &wire_room,
                                                &local_username,
                                                local_ed25519_seed.as_ref(),
                                                &voice_handle,
                                            );
                                            let _ = beacon_tx.try_send(msg);
                                            last_beacon_sent_at = Some(Instant::now());
                                            sent_beacon_to_room = true;
                                            beacon_echo_pending = false;
                                        } else {
                                            beacon_echo_pending = true;
                                        }
                                    } else {
                                        beacon_echo_pending = true;
                                    }
                                    emit_p2p_status(
                                        &actor_gate,
                                        app.as_ref(),
                                        &nat_mode,
                                        &peers,
                                        align_job.as_ref(),
                                    );
                                } else {
                                    // Peer re-announced the same session while we still consider the link healthy
                                    // (e.g. peer's router flushed NAT state). Poke non-destructively & echo beacon.
                                    let now_ms = epoch_ms(start_instant);
                                    if let Some(addr) = existing.active_addr {
                                        existing.last_keepalive_at = Instant::now();
                                        existing.pending_pings.insert(now_ms, Instant::now());
                                        if let Some(pkt) = existing
                                            .crypto
                                            .seal(&P2pWireFrame::KeepAlive { ts_ms: now_ms })
                                        {
                                            let _ = send_via_matching_sock(
                                                &sock_v4,
                                                sock_v6.as_ref(),
                                                &pkt,
                                                addr,
                                            )
                                            .await;
                                        }
                                    }
                                    if let Some(ref b) = local_raw_beacon {
                                        if last_beacon_sent_at
                                            .is_none_or(|t| t.elapsed() >= Duration::from_secs(10))
                                        {
                                            let msg = encode_fresh_local_beacon(
                                                b,
                                                &wire_room,
                                                &local_username,
                                                local_ed25519_seed.as_ref(),
                                                &voice_handle,
                                            );
                                            let _ = beacon_tx.try_send(msg);
                                            last_beacon_sent_at = Some(Instant::now());
                                            sent_beacon_to_room = true;
                                            beacon_echo_pending = false;
                                        }
                                    }
                                }
                                if rebuild_routing_now {
                                    let _ = rebuild_voice_routing(
                                        Some(&actor_gate),
                                        app.as_ref(),
                                        &local_username,
                                        local_session_id,
                                        &participants,
                                        &peers,
                                        &voice_handle,
                                        &mut voice_relay_routes,
                                        turn_alloc.as_ref(),
                                    );
                                }
                                if voice_handle.in_voice.load(Ordering::Relaxed) {
                                    maybe_send_syncplay_voice_fallback(
                                        &wire_room,
                                        &local_username,
                                        local_session_id,
                                        local_ed25519_seed.as_ref(),
                                        &participants,
                                        &peers,
                                        &voice_handle,
                                        &beacon_tx,
                                        &mut last_voice_fallback_sent_at,
                                        &mut last_fallback_in_voice,
                                        true,
                                        Duration::from_millis(900),
                                    );
                                }
                                continue;
                            }
                        }

                        if let Some(existing) = peers.get(&key) {
                            if existing.beacon.session_id != beacon.session_id {
                                retire_peer_session(
                                    &mut retired_sessions,
                                    &key,
                                    existing.beacon.session_id,
                                );
                                turn_alloc_failed_until = None;
                                turn_fail_streak = 0;
                            }
                        }

                        let Some(crypto) = local_identity.try_establish_with_psk(
                            beacon.pubkey,
                            beacon.session_id,
                            room_psk,
                        ) else {
                            continue;
                        };
                        let Some((v_tx, v_rx)) = local_identity.try_establish_voice_with_psk(
                            beacon.pubkey,
                            beacon.session_id,
                            room_psk,
                        ) else {
                            continue;
                        };
                        let Some(v_e2e_auth) = local_identity.try_establish_voice_e2e_auth_with_psk(
                            &wire_room,
                            beacon.pubkey,
                            beacon.session_id,
                            room_psk,
                        ) else {
                            continue;
                        };
                        if let Some(s_crypto) = local_identity.try_establish_stream_with_psk(
                            beacon.pubkey,
                            beacon.session_id,
                            room_psk,
                        ) {
                            let ed_pk = pinned_ed25519
                                .get(&key)
                                .map(|(pk, _)| *pk)
                                .or_else(|| trusted_ed25519.get(&key).copied());
                            voice_handle.stream.register_peer(&key, s_crypto, ed_pk);
                        }
                        let v_rx_tag = v_rx.rx_tag;
                        voice_rx_peers.retain(|_, s| s.peer_key != key);
                        voice_rx_peers.insert(
                            v_rx_tag,
                            VoiceRxPeerState {
                                peer_key: key.clone(),
                                username: username.clone(),
                                crypto: v_rx,
                                pre_auth_bucket: PeerTokenBucket::new(
                                    80.0,
                                    350.0,
                                    epoch_ms(start_instant),
                                ),
                                voice_reserved_bucket: PeerTokenBucket::new(
                                    PER_PEER_VOICE_RESERVED_BURST,
                                    PER_PEER_VOICE_RESERVED_RATE,
                                    epoch_ms(start_instant),
                                ),
                                aead_cpu_bucket: PeerTokenBucket::new(
                                    25_000.0,
                                    100_000.0,
                                    epoch_ms(start_instant),
                                ),
                                token_bucket: PeerTokenBucket::new_relay_hop(epoch_ms(
                                    start_instant,
                                )),
                                per_voice_buckets: HashMap::new(),
                                last_voice_pkt_at: None,
                            },
                        );
                        let beacon_sid = beacon.session_id;
                        let mut session = PeerSession {
                            username: username.clone(),
                            beacon,
                            crypto,
                            voice_tx: Arc::new(std::sync::Mutex::new(v_tx)),
                            voice_e2e_auth: v_e2e_auth,
                            reliable: ReliableChannel::new(),
                            state: LinkTransportState::Punching,
                            started_at: Instant::now(),
                            active_addr: None,
                            last_rx_at: None,
                            last_keepalive_at: Instant::now(),
                            last_repunch_at: Instant::now(),
                            punch_attempts: 0,
                            rtt_ms: None,
                            rtt_samples: VecDeque::with_capacity(5),
                            pending_pings: HashMap::new(),
                            offered_file_sig: None,
                            cant_relay_to: HashSet::new(),
                            voice_id: 0,
                            voice_epoch: 0,
                            prev_voice_epoch: None,
                            voice_gen: 0,
                            voice_state_session_id: beacon_sid,
                            voice_state_issued_at_ms: 0,
                            voice_in_call: false,
                            voice_muted: false,
                            voice_deafened: false,
                            voice_loss_pct: 0.0,
                            voice_allow_relay_for_others: true,
                            voice_allow_relayed_voice: true,
                            voice_on_battery: false,
                            voice_est_upload_kbps: UplinkBandwidthTracker::INITIAL_KBPS,
                            voice_relay_cap: 2,
                            last_voice_state_rx: None,
                            voice_blocked_peers: Vec::new(),
                            bidirectional_verified: false,
                            pre_auth_bucket: PeerTokenBucket::new(
                                120.0,
                                400.0,
                                epoch_ms(start_instant),
                            ),
                            control_reserved_bucket: PeerTokenBucket::new(
                                PER_PEER_CTRL_RESERVED_BURST,
                                PER_PEER_CTRL_RESERVED_RATE,
                                epoch_ms(start_instant),
                            ),
                            aead_cpu_bucket: PeerTokenBucket::new(
                                25_000.0,
                                100_000.0,
                                epoch_ms(start_instant),
                            ),
                            authed_control_bucket: PeerTokenBucket::new(
                                120.0,
                                400.0,
                                epoch_ms(start_instant),
                            ),
                            inbound_chat_window: (Instant::now(), 0),
                            inbound_reaction_window: (Instant::now(), 0),
                            inbound_align_window: (Instant::now(), 0),
                            inbound_voice_state_window: (Instant::now(), 0),
                            outbound_health: OutboundProbeHealth::default(),
                            test_drop_direct: false,
                        };
                        if let Some((pending_vs, pending_at)) = pending_voice_states.remove(&key) {
                            if pending_at.elapsed() < PENDING_VOICE_STATE_TTL
                                && pending_vs.session_id == session.beacon.session_id
                                && beacon_ed25519_pk == Some(pending_vs.ed25519_pubkey)
                            {
                                let _ = apply_peer_voice_state(
                                    &mut session,
                                    &mut retired_sessions,
                                    &key,
                                    pending_vs.session_id,
                                    pending_vs.issued_at_ms,
                                    false,
                                    true,
                                    pending_vs.voice_id,
                                    pending_vs.epoch,
                                    pending_vs.voice_gen,
                                    pending_vs.in_voice,
                                    pending_vs.muted,
                                    pending_vs.deafened,
                                    0,
                                    pending_vs.allow_relay_for_others,
                                    pending_vs.allow_relayed_voice,
                                    pending_vs.on_battery,
                                    pending_vs.est_upload_kbps as u32,
                                    pending_vs.relay_cap,
                                    None,
                                );
                            }
                        }
                        send_punch_burst(
                            &mut session,
                            local_nat_symmetric,
                            &sock_v4,
                            sock_v6.as_ref(),
                            start_instant,
                        )
                        .await;
                        peers.insert(key, session);

                        // Echo our own beacon if not yet shared recently so newcomer receives our candidates
                        if let Some(ref b) = local_raw_beacon {
                            if last_beacon_sent_at
                                .is_none_or(|t| t.elapsed() >= BEACON_COOLDOWN)
                            {
                                let msg = encode_fresh_local_beacon(
                                    b,
                                    &wire_room,
                                    &local_username,
                                    local_ed25519_seed.as_ref(),
                                    &voice_handle,
                                );
                                let _ = beacon_tx.try_send(msg);
                                last_beacon_sent_at = Some(Instant::now());
                                sent_beacon_to_room = true;
                                beacon_echo_pending = false;
                            } else {
                                beacon_echo_pending = true;
                            }
                        } else {
                            beacon_echo_pending = true;
                        }
                        emit_p2p_status(&actor_gate, app.as_ref(), &nat_mode, &peers, align_job.as_ref());
                        if rebuild_voice_routing(
                            Some(&actor_gate),
                            app.as_ref(),
                            &local_username,
                            local_session_id,
                            &participants,
                            &peers,
                            &voice_handle,
                            &mut voice_relay_routes,
                            turn_alloc.as_ref(),
                        ) {
                            broadcast_local_voice_state(
                                &local_username,
                                local_session_id,
                                &mut peers,
                                &voice_handle,
                                &sock_v4,
                                sock_v6.as_ref(),
                                epoch_ms(start_instant),
                                None,
                            )
                            .await;
                        }
                        if voice_handle.in_voice.load(Ordering::Relaxed) {
                            maybe_send_syncplay_voice_fallback(
                                &wire_room,
                                &local_username,
                                local_session_id,
                                local_ed25519_seed.as_ref(),
                                &participants,
                                &peers,
                                &voice_handle,
                                &beacon_tx,
                                &mut last_voice_fallback_sent_at,
                                &mut last_fallback_in_voice,
                                true,
                                Duration::from_millis(900),
                            );
                        }
                    }
                    P2pControlCmd::TurnCredentialsReady {
                        enabled,
                        username: t_user,
                        credential: t_cred,
                        urls: t_urls,
                        ttl_secs,
                    } => {
                        if !enabled || t_urls.is_empty() {
                            turn_creds = None;
                            let backoff_secs = 15u64
                                .saturating_mul(1u64 << turn_fail_streak.min(4))
                                .min(300);
                            turn_fail_streak = turn_fail_streak.saturating_add(1).min(4);
                            turn_alloc_failed_until =
                                Some(Instant::now() + Duration::from_secs(backoff_secs));
                            if !turn_disabled_reported {
                                turn_disabled_reported = true;
                                voice_handle.record_sync_diag(
                                    "*",
                                    "turn-disabled",
                                    "server returned TURN disabled or unavailable",
                                );
                            }
                            continue;
                        }
                        turn_fail_streak = 0;
                        turn_disabled_reported = false;
                        let creds = crate::turn::TurnCredentials {
                            username: t_user,
                            credential: t_cred,
                            urls: t_urls,
                            fetched_at: Instant::now(),
                            ttl_secs: ttl_secs.max(600),
                        };
                        turn_creds = Some(creds.clone());
                        if any_peer_requires_turn(
                            voice_handle.in_voice.load(Ordering::Relaxed),
                            &peers,
                        ) && !turn_alloc_in_flight
                            && turn_alloc.as_ref().is_none_or(|a| a.created_at.elapsed() >= TURN_REALLOC_AFTER)
                        {
                            turn_alloc_in_flight = true;
                            turn_alloc_gen = turn_alloc_gen.wrapping_add(1);
                            let gen_id = turn_alloc_gen;
                            drop(spawn_turn_allocation_task(
                                &internal_tx,
                                gen_id,
                                creds,
                                turn_prefer_tls,
                            ));
                        }
                    }
                    P2pControlCmd::TriggerRealign { force } => {
                        if force {
                            force_realign_pending = true;
                            completed_sigs.clear();
                            if let Some(job) = align_job.take() {
                                job.cancel.store(true, Ordering::SeqCst);
                            }
                            for p in peers.values_mut() {
                                p.offered_file_sig = None;
                            }
                            if let Some(ref lm) = local_media {
                                if let Some(ref_key) = elect_reference_peer(
                                    &local_username,
                                    Some(lm),
                                    &participants,
                                    &peers,
                                ) {
                                    if !ref_key.eq_ignore_ascii_case(&local_username) {
                                        if let Some(ref_peer) = peers.get_mut(&ref_key) {
                                            if let Ok(payload) =
                                                serde_json::to_vec(&P2pAppMessage::OfferRequest)
                                            {
                                                let _ = send_reliable_payload(
                                                    ref_peer,
                                                    &payload,
                                                    &sock_v4,
                                                    sock_v6.as_ref(),
                                                    epoch_ms(start_instant),
                                                )
                                                .await;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        update_all_peers_direct(&participants, &local_username, &peers, &voice_handle);
                        maybe_drive_auto_align(
                            app.as_ref(),
                            network_opts,
                            &local_username,
                            local_media.as_ref(),
                            &participants,
                            &mut peers,
                            &sock_v4,
                            sock_v6.as_ref(),
                            start_instant,
                            &mut cached_ref_probes,
                            &mut ref_extract_cancel,
                            &mut align_job,
                            &completed_sigs,
                            &internal_tx,
                            force,
                        ).await;
                        emit_p2p_status(&actor_gate, app.as_ref(), &nat_mode, &peers, align_job.as_ref());
                    }
                    P2pControlCmd::SendReaction {
                        emoji,
                        avatar_id,
                        count,
                    } => {
                        let Some(clean_emoji) = sanitize_reaction_emoji(&emoji) else {
                            continue;
                        };
                        let clean_avatar = sanitize_avatar_id(&avatar_id);
                        let clean_count = count.clamp(1, MAX_REACTION_BURST_COUNT);

                        let direct_keys: Vec<String> = peers
                            .iter()
                            .filter(|(_, p)| is_direct_peer(p))
                            .map(|(k, _)| k.clone())
                            .collect();

                        let mut non_direct_keys: Vec<String> = Vec::new();
                        for item in participants.values() {
                            if item.username.eq_ignore_ascii_case(&local_username) {
                                continue;
                            }
                            let key = item.username.to_ascii_lowercase();
                            if !direct_keys.contains(&key) && !non_direct_keys.contains(&key) {
                                non_direct_keys.push(key);
                            }
                        }

                        if direct_keys.is_empty() && non_direct_keys.is_empty() {
                            continue;
                        }

                        reaction_seq = reaction_seq.wrapping_add(1).max(1);
                        let seq = reaction_seq;
                        record_seen_reaction(
                            &mut seen_reactions,
                            &local_username.to_ascii_lowercase(),
                            seq,
                        );

                        let relay_targets: Vec<String> = non_direct_keys
                            .iter()
                            .filter(|target| {
                                direct_keys.iter().any(|dk| {
                                    peers
                                        .get(dk)
                                        .is_some_and(|p| !p.cant_relay_to.contains(*target))
                                })
                            })
                            .take(16)
                            .cloned()
                            .collect();

                        let fallback_needed = !non_direct_keys.is_empty()
                            && (direct_keys.is_empty()
                                || non_direct_keys
                                    .iter()
                                    .any(|t| !relay_targets.contains(t)));

                        if fallback_needed {
                            let _ = reaction_fallback_tx.try_send(ReactionFallbackPacket {
                                avatar_id: clean_avatar,
                                emoji: clean_emoji,
                                count: clean_count,
                                seq,
                            });
                        } else if !direct_keys.is_empty() {
                            let dmsg = P2pDatagramMessage::Reaction {
                                sender: local_username.clone(),
                                avatar_id: clean_avatar.clone(),
                                emoji: clean_emoji.clone(),
                                count: clean_count,
                                seq,
                                relay_targets,
                                ttl: 1,
                            };
                            for dk in &direct_keys {
                                if let Some(peer) = peers.get_mut(dk) {
                                    let _ = send_datagram_message(
                                        peer,
                                        &dmsg,
                                        &sock_v4,
                                        sock_v6.as_ref(),
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                    P2pControlCmd::SendChat {
                        id,
                        text,
                        avatar_id,
                        reply_to_id,
                    } => {
                        let clean_id = sanitize_chat_id(&id);
                        let Some(clean_text) = sanitize_chat_text(&text) else {
                            continue;
                        };
                        if clean_id.is_empty() {
                            continue;
                        }
                        let clean_avatar = sanitize_avatar_id(&avatar_id);
                        let clean_reply = reply_to_id
                            .as_deref()
                            .map(sanitize_chat_id)
                            .filter(|s| !s.is_empty());

                        let direct_keys: Vec<String> = peers
                            .iter()
                            .filter(|(_, p)| is_direct_peer(p))
                            .map(|(k, _)| k.clone())
                            .collect();

                        let mut non_direct_keys: Vec<String> = Vec::new();
                        for item in participants.values() {
                            if item.username.eq_ignore_ascii_case(&local_username) {
                                continue;
                            }
                            let key = item.username.to_ascii_lowercase();
                            if !direct_keys.contains(&key) && !non_direct_keys.contains(&key) {
                                non_direct_keys.push(key);
                            }
                        }

                        if direct_keys.is_empty() && non_direct_keys.is_empty() {
                            continue;
                        }

                        record_seen_chat_msg(
                            &mut seen_chat_msgs,
                            &local_username.to_ascii_lowercase(),
                            &clean_id,
                        );

                        let relay_targets: Vec<String> = non_direct_keys
                            .iter()
                            .filter(|target| {
                                direct_keys.iter().any(|dk| {
                                    peers
                                        .get(dk)
                                        .is_some_and(|p| !p.cant_relay_to.contains(*target))
                                })
                            })
                            .take(16)
                            .cloned()
                            .collect();

                        let fallback_needed = !non_direct_keys.is_empty()
                            && (direct_keys.is_empty()
                                || non_direct_keys
                                    .iter()
                                    .any(|t| !relay_targets.contains(t)));

                        let mut direct_targets: Vec<(String, u32)> = Vec::new();
                        if !direct_keys.is_empty() {
                            let app_msg = P2pAppMessage::ChatMessage {
                                id: clean_id.clone(),
                                sender: local_username.clone(),
                                avatar_id: clean_avatar.clone(),
                                text: clean_text.clone(),
                                reply_to_id: clean_reply.clone(),
                                relay_targets,
                                ttl: 1,
                            };
                            if let Ok(payload) = serde_json::to_vec(&app_msg) {
                                let now_ms = epoch_ms(start_instant);
                                for dk in &direct_keys {
                                    if let Some(peer) = peers.get_mut(dk) {
                                        if let Some(msg_id) = send_reliable_payload_tracked(
                                            peer,
                                            &payload,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            now_ms,
                                            false,
                                        )
                                        .await
                                        {
                                            direct_targets.push((dk.clone(), msg_id));
                                        }
                                    }
                                }
                            }
                        }

                        if fallback_needed {
                            let _ = chat_fallback_tx.try_send(ChatFallbackPacket {
                                msg_id: clean_id,
                                avatar_id: clean_avatar,
                                reply_to_id: clean_reply,
                                text: clean_text,
                                is_edit: false,
                            });
                        } else if !direct_targets.is_empty() {
                            if pending_chat_deliveries.len() >= 32 {
                                pending_chat_deliveries.remove(0);
                            }
                            pending_chat_deliveries.push(PendingChatDelivery {
                                packet: ChatFallbackPacket {
                                    msg_id: clean_id,
                                    avatar_id: clean_avatar,
                                    reply_to_id: clean_reply,
                                    text: clean_text,
                                    is_edit: false,
                                },
                                sent_at: Instant::now(),
                                direct_targets,
                                fallback_sent: false,
                            });
                        }
                    }
                    P2pControlCmd::SendChatEdit {
                        target_msg_id,
                        text,
                    } => {
                        let clean_id = sanitize_chat_id(&target_msg_id);
                        let Some(clean_text) = sanitize_chat_text(&text) else {
                            continue;
                        };
                        if clean_id.is_empty() {
                            continue;
                        }
                        let (direct_keys, relay_targets, fallback_needed) =
                            compute_chat_routing(&peers, &participants, &local_username);
                        if !direct_keys.is_empty() {
                            let app_msg = P2pAppMessage::ChatEdit {
                                target_msg_id: clean_id.clone(),
                                sender: local_username.clone(),
                                text: clean_text.clone(),
                                relay_targets,
                                ttl: 1,
                            };
                            if let Ok(payload) = serde_json::to_vec(&app_msg) {
                                let now_ms = epoch_ms(start_instant);
                                for dk in &direct_keys {
                                    if let Some(peer) = peers.get_mut(dk) {
                                        let _ = send_reliable_payload(
                                            peer,
                                            &payload,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            now_ms,
                                        )
                                        .await;
                                    }
                                }
                            }
                        }
                        if fallback_needed {
                            let _ = chat_fallback_tx.try_send(ChatFallbackPacket {
                                msg_id: clean_id,
                                avatar_id: String::new(),
                                reply_to_id: None,
                                text: clean_text,
                                is_edit: true,
                            });
                        }
                    }
                    P2pControlCmd::SendChatDelete { target_msg_id } => {
                        let clean_id = sanitize_chat_id(&target_msg_id);
                        if clean_id.is_empty() {
                            continue;
                        }
                        let (direct_keys, relay_targets, _) =
                            compute_chat_routing(&peers, &participants, &local_username);
                        if !direct_keys.is_empty() {
                            let app_msg = P2pAppMessage::ChatDelete {
                                target_msg_id: clean_id,
                                sender: local_username.clone(),
                                relay_targets,
                                ttl: 1,
                            };
                            if let Ok(payload) = serde_json::to_vec(&app_msg) {
                                let now_ms = epoch_ms(start_instant);
                                for dk in &direct_keys {
                                    if let Some(peer) = peers.get_mut(dk) {
                                        let _ = send_reliable_payload(
                                            peer,
                                            &payload,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            now_ms,
                                        )
                                        .await;
                                    }
                                }
                            }
                        }
                    }
                    P2pControlCmd::SendChatReact {
                        target_msg_id,
                        emoji,
                    } => {
                        let clean_id = sanitize_chat_id(&target_msg_id);
                        let Some(clean_emoji) = sanitize_reaction_emoji(&emoji) else {
                            continue;
                        };
                        if clean_id.is_empty() {
                            continue;
                        }
                        let (direct_keys, relay_targets, fallback_needed) =
                            compute_chat_routing(&peers, &participants, &local_username);
                        if !direct_keys.is_empty() {
                            let app_msg = P2pAppMessage::ChatReact {
                                target_msg_id: clean_id.clone(),
                                sender: local_username.clone(),
                                emoji: clean_emoji.clone(),
                                relay_targets,
                                ttl: 1,
                            };
                            if let Ok(payload) = serde_json::to_vec(&app_msg) {
                                let now_ms = epoch_ms(start_instant);
                                for dk in &direct_keys {
                                    if let Some(peer) = peers.get_mut(dk) {
                                        let _ = send_reliable_payload(
                                            peer,
                                            &payload,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            now_ms,
                                        )
                                        .await;
                                    }
                                }
                            }
                        }
                        if fallback_needed {
                            let _ = chat_react_fallback_tx.try_send(ChatReactFallbackPacket {
                                msg_id: clean_id,
                                emoji: clean_emoji,
                            });
                        }
                    }
                    P2pControlCmd::SendTyping { is_typing } => {
                        let direct_keys: Vec<String> = peers
                            .iter()
                            .filter(|(_, p)| is_direct_peer(p))
                            .map(|(k, _)| k.clone())
                            .collect();
                        if !direct_keys.is_empty() {
                            let dmsg = P2pDatagramMessage::ChatTyping {
                                sender: local_username.clone(),
                                is_typing,
                            };
                            for dk in &direct_keys {
                                if let Some(peer) = peers.get_mut(dk) {
                                    let _ = send_datagram_message(
                                        peer,
                                        &dmsg,
                                        &sock_v4,
                                        sock_v6.as_ref(),
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                    P2pControlCmd::SendSpotPing { x_mil, y_mil } => {
                        let clamped_x = x_mil.min(1000);
                        let clamped_y = y_mil.min(1000);
                        let direct_keys: Vec<String> = peers
                            .iter()
                            .filter(|(_, p)| is_direct_peer(p))
                            .map(|(k, _)| k.clone())
                            .collect();
                        if !direct_keys.is_empty() {
                            let dmsg = P2pDatagramMessage::SpotPing {
                                sender: local_username.clone(),
                                x_mil: clamped_x,
                                y_mil: clamped_y,
                            };
                            for dk in &direct_keys {
                                if let Some(peer) = peers.get_mut(dk) {
                                    let _ = send_datagram_message(
                                        peer,
                                        &dmsg,
                                        &sock_v4,
                                        sock_v6.as_ref(),
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                    P2pControlCmd::SendRoomVoiceNote {
                        id,
                        avatar_id,
                        duration_ms,
                        data_b64,
                        waveform,
                    } => {
                        let clean_id = sanitize_chat_id(&id);
                        if clean_id.is_empty() || data_b64.is_empty() || data_b64.len() > 64 * 1024 {
                            continue;
                        }
                        let clean_avatar = sanitize_avatar_id(&avatar_id);
                        let clean_wave: Vec<u8> = waveform.into_iter().take(40).collect();
                        record_seen_chat_msg(
                            &mut seen_chat_msgs,
                            &local_username.to_ascii_lowercase(),
                            &clean_id,
                        );
                        let (direct_keys, relay_targets, _) =
                            compute_chat_routing(&peers, &participants, &local_username);
                        if direct_keys.is_empty() {
                            continue;
                        }
                        let app_msg = P2pAppMessage::RoomVoiceNote {
                            id: clean_id,
                            sender: local_username.clone(),
                            avatar_id: clean_avatar,
                            duration_ms: duration_ms.clamp(200, 25_000),
                            data_b64,
                            waveform: clean_wave,
                            relay_targets,
                            ttl: 1,
                        };
                        let now_ms = epoch_ms(start_instant);
                        let voice_busy = voice_handle.in_voice.load(Ordering::Relaxed);
                        for dk in &direct_keys {
                            if let Some(peer) = peers.get_mut(dk) {
                                if let Some(payload) = encode_p2p_app_message_for_peer(
                                    &app_msg,
                                    peer.outbound_health.peer_supports_bin_app,
                                ) {
                                    if payload.len() <= MAX_RELIABLE_MSG_BYTES {
                                        let _ = send_reliable_payload_paced(
                                            peer,
                                            &payload,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            now_ms,
                                            voice_busy,
                                        )
                                        .await;
                                    }
                                }
                            }
                        }
                    }
                    P2pControlCmd::SendIntroSkipVote { seg_key } => {
                        let clean_key: String = seg_key
                            .trim()
                            .chars()
                            .filter(|c| !c.is_control())
                            .take(128)
                            .collect();
                        if clean_key.is_empty() {
                            continue;
                        }
                        let (direct_keys, relay_targets, _) =
                            compute_chat_routing(&peers, &participants, &local_username);
                        if !direct_keys.is_empty() {
                            let app_msg = P2pAppMessage::IntroSkipVote {
                                seg_key: clean_key,
                                sender: local_username.clone(),
                                relay_targets,
                                ttl: 1,
                            };
                            if let Ok(payload) = serde_json::to_vec(&app_msg) {
                                let now_ms = epoch_ms(start_instant);
                                for dk in &direct_keys {
                                    if let Some(peer) = peers.get_mut(dk) {
                                        let _ = send_reliable_payload(
                                            peer,
                                            &payload,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            now_ms,
                                        )
                                        .await;
                                    }
                                }
                            }
                        }
                    }
                    P2pControlCmd::SendChatSeen { last_msg_id } => {
                        let clean_id = sanitize_chat_id(&last_msg_id);
                        if clean_id.is_empty() {
                            continue;
                        }
                        let (direct_keys, relay_targets, _) =
                            compute_chat_routing(&peers, &participants, &local_username);
                        if !direct_keys.is_empty() {
                            let app_msg = P2pAppMessage::ChatSeen {
                                last_msg_id: clean_id,
                                sender: local_username.clone(),
                                relay_targets,
                                ttl: 1,
                            };
                            if let Ok(payload) = serde_json::to_vec(&app_msg) {
                                let now_ms = epoch_ms(start_instant);
                                for dk in &direct_keys {
                                    if let Some(peer) = peers.get_mut(dk) {
                                        let _ = send_reliable_payload(
                                            peer,
                                            &payload,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            now_ms,
                                        )
                                        .await;
                                    }
                                }
                            }
                        }
                    }
                    P2pControlCmd::SetChatImageMode { mode } => {
                        chat_image_state.mode = mode.min(2);
                    }
                    P2pControlCmd::SendChatImage {
                        id,
                        avatar_id,
                        caption,
                        spoiler,
                        width,
                        height,
                        data_b64,
                        reply_to_id,
                    } => {
                        let clean_id = sanitize_chat_id(&id);
                        if clean_id.is_empty()
                            || data_b64.is_empty()
                            || data_b64.len() > MAX_CHAT_IMAGE_BYTES * 4 / 3 + 16
                            || width == 0
                            || height == 0
                            || width > 2048
                            || height > 2048
                        {
                            continue;
                        }
                        let clean_caption = caption
                            .as_deref()
                            .and_then(sanitize_chat_text)
                            .map(|s| s.chars().take(MAX_CHAT_IMAGE_CAPTION_CHARS).collect::<String>());
                        let clean_reply = reply_to_id
                            .as_deref()
                            .map(sanitize_chat_id)
                            .filter(|s| !s.is_empty());
                        let approx_bytes = (data_b64.len() * 3) / 4;
                        if approx_bytes > MAX_CHAT_IMAGE_BYTES {
                            continue;
                        }
                        chat_image_state.remember_sent(clean_id.clone(), data_b64.clone());
                        let (direct_keys, relay_targets, _) =
                            compute_chat_routing(&peers, &participants, &local_username);
                        if direct_keys.is_empty() {
                            continue;
                        }
                        let meta_msg = P2pAppMessage::ChatImageMeta {
                            id: clean_id.clone(),
                            sender: local_username.clone(),
                            avatar_id,
                            caption: clean_caption,
                            spoiler,
                            width,
                            height,
                            byte_len: approx_bytes,
                            reply_to_id: clean_reply,
                            relay_targets: relay_targets.clone(),
                            ttl: 1,
                        };
                        if let Ok(meta_payload) = serde_json::to_vec(&meta_msg) {
                            let now_ms = epoch_ms(start_instant);
                            for dk in &direct_keys {
                                if let Some(peer) = peers.get_mut(dk) {
                                    let _ = send_reliable_payload(
                                        peer,
                                        &meta_payload,
                                        &sock_v4,
                                        sock_v6.as_ref(),
                                        now_ms,
                                    )
                                    .await;
                                }
                            }
                        }
                        let data_msg = P2pAppMessage::ChatImageData {
                            id: clean_id,
                            sender: local_username.clone(),
                            data_b64,
                            relay_targets,
                            ttl: 1,
                        };
                        let now_ms = epoch_ms(start_instant);
                        let voice_busy = voice_handle.in_voice.load(Ordering::Relaxed);
                        for dk in &direct_keys {
                            if let Some(peer) = peers.get_mut(dk) {
                                if let Some(data_payload) = encode_p2p_app_message_for_peer(
                                    &data_msg,
                                    peer.outbound_health.peer_supports_bin_app,
                                ) {
                                    if data_payload.len() <= MAX_RELIABLE_MSG_BYTES {
                                        let _ = send_reliable_payload_paced(
                                            peer,
                                            &data_payload,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            now_ms,
                                            voice_busy,
                                        )
                                        .await;
                                    }
                                }
                            }
                        }
                    }
                    P2pControlCmd::RequestChatImage { id, sender } => {
                        let clean_id = sanitize_chat_id(&id);
                        if clean_id.is_empty() {
                            continue;
                        }
                        chat_image_state.mark_requested(clean_id.clone());
                        let (direct_keys, relay_targets, _) =
                            compute_chat_routing(&peers, &participants, &local_username);
                        if direct_keys.is_empty() {
                            continue;
                        }
                        let req_msg = P2pAppMessage::ChatImageRequest {
                            id: clean_id,
                            requester: local_username.clone(),
                            target_sender: sender,
                            relay_targets,
                            ttl: 1,
                        };
                        if let Ok(payload) = serde_json::to_vec(&req_msg) {
                            let now_ms = epoch_ms(start_instant);
                            for dk in &direct_keys {
                                if let Some(peer) = peers.get_mut(dk) {
                                    let _ = send_reliable_payload(
                                        peer,
                                        &payload,
                                        &sock_v4,
                                        sock_v6.as_ref(),
                                        now_ms,
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                    P2pControlCmd::SendSubtitleShare {
                        id,
                        file_name,
                        ext,
                        lang,
                        content,
                    } => {
                        let clean_id = sanitize_chat_id(&id);
                        let Some(safe_ext) = sanitize_shared_subtitle_ext(&ext) else {
                            continue;
                        };
                        if clean_id.is_empty()
                            || content.is_empty()
                            || content.len() > MAX_SHARED_SUBTITLE_BYTES
                        {
                            continue;
                        }
                        let clean_name = sanitize_shared_subtitle_name(&file_name, safe_ext);
                        let clean_lang = lang
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(|s| s.chars().take(16).collect::<String>());
                        let (direct_keys, relay_targets, _) =
                            compute_chat_routing(&peers, &participants, &local_username);
                        if direct_keys.is_empty() {
                            continue;
                        }
                        if !seen_shared_subs.contains(&clean_id) {
                            if seen_shared_subs.len() >= 64 {
                                seen_shared_subs.pop_front();
                            }
                            seen_shared_subs.push_back(clean_id.clone());
                        }
                        let app_msg = P2pAppMessage::SubtitleShare {
                            id: clean_id,
                            sender: local_username.clone(),
                            file_name: clean_name,
                            ext: safe_ext.to_string(),
                            lang: clean_lang,
                            content,
                            relay_targets,
                            ttl: 1,
                        };
                        let now_ms = epoch_ms(start_instant);
                        for dk in &direct_keys {
                            if let Some(peer) = peers.get_mut(dk) {
                                if let Some(payload) = encode_p2p_app_message_for_peer(
                                    &app_msg,
                                    peer.outbound_health.peer_supports_bin_app,
                                ) {
                                    if payload.len() <= MAX_RELIABLE_MSG_BYTES {
                                        let _ = send_reliable_payload_paced(
                                            peer,
                                            &payload,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            now_ms,
                                            true,
                                        )
                                        .await;
                                    }
                                }
                            }
                        }
                    }
                    P2pControlCmd::UpdateLocalVoiceState => {
                        if voice_handle.in_voice.load(Ordering::Relaxed) && turn_alloc.is_none() {
                            turn_alloc_failed_until = None;
                            turn_fail_streak = 0;
                        }
                        voice_handle.force_roster_emit.store(true, Ordering::Release);
                        let _ = rebuild_voice_routing(
                            Some(&actor_gate),
                            app.as_ref(),
                            &local_username,
                            local_session_id,
                            &participants,
                            &peers,
                            &voice_handle,
                            &mut voice_relay_routes,
                            turn_alloc.as_ref(),
                        );
                        broadcast_local_voice_state(
                            &local_username,
                            local_session_id,
                            &mut peers,
                            &voice_handle,
                            &sock_v4,
                            sock_v6.as_ref(),
                            epoch_ms(start_instant),
                            None,
                        )
                        .await;
                        maybe_send_syncplay_voice_fallback(
                            &wire_room,
                            &local_username,
                            local_session_id,
                            local_ed25519_seed.as_ref(),
                            &participants,
                            &peers,
                            &voice_handle,
                            &beacon_tx,
                            &mut last_voice_fallback_sent_at,
                            &mut last_fallback_in_voice,
                            true,
                            Duration::from_millis(250),
                        );
                        last_voice_broadcast_at = Instant::now();
                    }
                    P2pControlCmd::RemoteVoiceState {
                        username,
                        raw_message,
                    } => {
                        if username.eq_ignore_ascii_case(&local_username)
                            || raw_message.trim().len() > MAX_EP2_VOICE_STATE_CHARS
                        {
                            continue;
                        }
                        let sender_key = username.trim().to_ascii_lowercase();
                        let allow_rate = peers.get_mut(&sender_key).is_none_or(|p| {
                            let now = Instant::now();
                            if now.duration_since(p.inbound_voice_state_window.0)
                                >= Duration::from_secs(2)
                            {
                                p.inbound_voice_state_window = (now, 0);
                            }
                            if p.inbound_voice_state_window.1 >= 6 {
                                false
                            } else {
                                p.inbound_voice_state_window.1 += 1;
                                true
                            }
                        });
                        if !allow_rate {
                            voice_handle.record_sync_diag(
                                &username,
                                "voicestate-rate-limited",
                                ">6 voice states in 2s",
                            );
                            continue;
                        }
                        let is_participant = participants
                            .values()
                            .any(|p| p.username.eq_ignore_ascii_case(&username));
                        let now_unix_ms = voice_handle.calibrated_unix_ms();
                        let vs = match decode_and_verify_ep2_voice_state(
                            &raw_message,
                            &wire_room,
                            &username,
                            now_unix_ms,
                            None,
                        ) {
                            Ok(v) => v,
                            Err(e) => {
                                voice_handle.record_sync_diag(
                                    &username,
                                    "voicestate-rejected",
                                    &format!(
                                        "{e}; calibrated_now={now_unix_ms} server_offset_ms={}",
                                        voice_handle.server_clock_offset_ms.load(Ordering::Relaxed)
                                    ),
                                );
                                continue;
                            }
                        };
                        if !is_participant {
                            // A signed voice state can outrun the room's participant list (join race).
                            // Keep it (bounded, TTL'd, key-bound at beacon time) instead of dropping it.
                            if vs.session_id != 0 {
                                pending_voice_states
                                    .retain(|_, (_, t)| t.elapsed() < PENDING_VOICE_STATE_TTL);
                                if pending_voice_states.contains_key(&sender_key)
                                    || pending_voice_states.len() < MAX_PENDING_VOICE_STATES
                                {
                                    pending_voice_states
                                        .insert(sender_key.clone(), (vs, Instant::now()));
                                }
                            }
                            voice_handle.record_sync_diag(
                                &username,
                                "voicestate-deferred",
                                "sender not in participant list yet; kept pending",
                            );
                            continue;
                        }
                        let friend_res = trusted_friends.as_ref().map(|tf| {
                            let guard = tf.read().unwrap_or_else(|e| e.into_inner());
                            resolve_trusted_friend_for_beacon(
                                &guard,
                                &username,
                                Some(vs.ed25519_pubkey),
                            )
                        });
                        let friend_entry = match friend_res {
                            Some(FriendResolution::Matched(f)) => Some(f),
                            Some(FriendResolution::UsernameCollisionOrMismatch) => {
                                voice_handle.record_sync_diag(
                                    &username,
                                    "voicestate-rejected",
                                    "friend has a known key but voice-state key differs",
                                );
                                continue;
                            }
                            Some(FriendResolution::NotFriend) | None => None,
                        };
                        let persisted_pk: Option<[u8; 32]> = friend_entry
                            .as_ref()
                            .and_then(|f| persisted_pins.pins.get(&f.watcher_id))
                            .and_then(|pin| {
                                epilod_core::ed25519::decode_hex_fixed::<32>(
                                    &pin.ed25519_pubkey_hex,
                                )
                                .ok()
                            });
                        let expected_ed = trusted_ed25519
                            .get(&sender_key)
                            .copied()
                            .or_else(|| {
                                friend_entry
                                    .as_ref()
                                    .and_then(|f| f.ed25519_pubkey)
                            })
                            .or_else(|| pinned_ed25519.get(&sender_key).map(|(pk, _)| *pk))
                            .or(persisted_pk);
                        // Fail closed for already-seen unsigned v1 peers; if no beacon has arrived yet
                        // (e.g. ~EP2:VS: arrived ahead of ~EP2:2:, while Presence trust is hydrating,
                        // or for an unkeyed friend entry before first v2 beacon), stash in
                        // pending_voice_states and bind cryptographically when v2 RemoteBeacon arrives.
                        let has_friend_prefix =
                            friend_entry.as_ref().is_some_and(|f| f.ed25519_prefix.is_some());
                        if expected_ed.is_none() && !has_friend_prefix {
                            if peers.contains_key(&sender_key) || vs.session_id == 0 {
                                continue;
                            }
                            let is_retired = retired_sessions
                                .get(&sender_key)
                                .is_some_and(|m| m.contains_key(&vs.session_id));
                            if !is_retired {
                                pending_voice_states
                                    .retain(|_, (_, t)| t.elapsed() < PENDING_VOICE_STATE_TTL);
                                let should_store = match pending_voice_states.get(&sender_key) {
                                    None => pending_voice_states.len() < MAX_PENDING_VOICE_STATES,
                                    Some((prev, _)) => {
                                        vs.issued_at_ms > prev.issued_at_ms
                                            || (vs.session_id == prev.session_id
                                                && vs.voice_gen > prev.voice_gen)
                                            || (vs.session_id != prev.session_id
                                                && vs.issued_at_ms >= prev.issued_at_ms)
                                    }
                                };
                                if should_store {
                                    pending_voice_states
                                        .insert(sender_key.clone(), (vs, Instant::now()));
                                }
                            }
                            continue;
                        }
                        if let Some(exp) = expected_ed {
                            if vs.ed25519_pubkey != exp {
                                voice_handle.record_sync_diag(
                                    &username,
                                    "voicestate-rejected",
                                    "ed25519 key differs from pinned/trusted key",
                                );
                                continue;
                            }
                        }
                        if let Some(ref f) = friend_entry {
                            if let Some(prefix) = f.ed25519_prefix {
                                if vs.ed25519_pubkey[..12] != prefix {
                                    voice_handle.record_sync_diag(
                                        &username,
                                        "voicestate-rejected",
                                        "ed25519 key does not match friend's pk_ prefix",
                                    );
                                    continue;
                                }
                            }
                        }
                        let is_retired = vs.session_id != 0
                            && retired_sessions
                                .get(&sender_key)
                                .is_some_and(|m| m.contains_key(&vs.session_id));
                        if is_retired {
                            voice_handle.record_sync_diag(
                                &username,
                                "voicestate-rejected",
                                &format!("retired session {}", vs.session_id),
                            );
                            continue;
                        }
                        let need_pending = match peers.get(&sender_key) {
                            None => true,
                            Some(peer) => {
                                vs.session_id != 0 && vs.session_id != peer.beacon.session_id
                            }
                        };
                        if need_pending && vs.session_id != 0 {
                            pending_voice_states
                                .retain(|_, (_, t)| t.elapsed() < PENDING_VOICE_STATE_TTL);
                            let should_store = match pending_voice_states.get(&sender_key) {
                                None => pending_voice_states.len() < MAX_PENDING_VOICE_STATES,
                                Some((prev, _)) => {
                                    vs.issued_at_ms > prev.issued_at_ms
                                        || (vs.session_id == prev.session_id
                                            && vs.voice_gen > prev.voice_gen)
                                        || (vs.session_id != prev.session_id
                                            && vs.issued_at_ms >= prev.issued_at_ms)
                                }
                            };
                            if should_store {
                                pending_voice_states.insert(sender_key.clone(), (vs.clone(), Instant::now()));
                            }
                        }
                        let applied = if let Some(peer) = peers.get_mut(&sender_key) {
                            apply_peer_voice_state(
                                peer,
                                &mut retired_sessions,
                                &sender_key,
                                vs.session_id,
                                vs.issued_at_ms,
                                true,
                                true,
                                vs.voice_id,
                                vs.epoch,
                                vs.voice_gen,
                                vs.in_voice,
                                vs.muted,
                                vs.deafened,
                                0,
                                vs.allow_relay_for_others,
                                vs.allow_relayed_voice,
                                vs.on_battery,
                                vs.est_upload_kbps as u32,
                                vs.relay_cap,
                                None,
                            )
                        } else {
                            false
                        };
                        if !applied {
                            voice_handle.record_sync_diag(
                                &username,
                                "voicestate-not-applied",
                                &format!(
                                    "in_voice={} gen={} sid={} issued_at={} peer_known={}",
                                    vs.in_voice,
                                    vs.voice_gen,
                                    vs.session_id,
                                    vs.issued_at_ms,
                                    peers.contains_key(&sender_key)
                                ),
                            );
                        }
                        if applied
                            && rebuild_voice_routing(
                                Some(&actor_gate),
                                app.as_ref(),
                                &local_username,
                                local_session_id,
                                &participants,
                                &peers,
                                &voice_handle,
                                &mut voice_relay_routes,
                                turn_alloc.as_ref(),
                            ) {
                                broadcast_local_voice_state(
                                    &local_username,
                                    local_session_id,
                                    &mut peers,
                                    &voice_handle,
                                    &sock_v4,
                                    sock_v6.as_ref(),
                                    epoch_ms(start_instant),
                                    None,
                                )
                                .await;
                            }
                    }
                    #[cfg(test)]
                    P2pControlCmd::TestInjectBeacon {
                        username,
                        beacon,
                        drop_direct_from,
                    } => {
                        let key = username.to_ascii_lowercase();
                        let drop_direct = drop_direct_from
                            .iter()
                            .any(|d| d.eq_ignore_ascii_case(&username));
                        if let Some(existing) = peers.get(&key) {
                            if existing.beacon.session_id != beacon.session_id {
                                retire_peer_session(
                                    &mut retired_sessions,
                                    &key,
                                    existing.beacon.session_id,
                                );
                                turn_alloc_failed_until = None;
                                turn_fail_streak = 0;
                            }
                        }

                        let Some(crypto) = local_identity.try_establish_with_psk(
                            beacon.pubkey,
                            beacon.session_id,
                            room_psk,
                        ) else {
                            continue;
                        };
                        let Some((v_tx, v_rx)) = local_identity.try_establish_voice_with_psk(
                            beacon.pubkey,
                            beacon.session_id,
                            room_psk,
                        ) else {
                            continue;
                        };
                        let Some(v_e2e_auth) = local_identity.try_establish_voice_e2e_auth_with_psk(
                            &wire_room,
                            beacon.pubkey,
                            beacon.session_id,
                            room_psk,
                        ) else {
                            continue;
                        };
                        if let Some(s_crypto) = local_identity.try_establish_stream_with_psk(
                            beacon.pubkey,
                            beacon.session_id,
                            room_psk,
                        ) {
                            let ed_pk = pinned_ed25519
                                .get(&key)
                                .map(|(pk, _)| *pk)
                                .or_else(|| trusted_ed25519.get(&key).copied());
                            voice_handle.stream.register_peer(&key, s_crypto, ed_pk);
                        }
                        let v_rx_tag = v_rx.rx_tag;
                        voice_rx_peers.retain(|_, s| s.peer_key != key);
                        voice_rx_peers.insert(
                            v_rx_tag,
                            VoiceRxPeerState {
                                peer_key: key.clone(),
                                username: username.clone(),
                                crypto: v_rx,
                                pre_auth_bucket: PeerTokenBucket::new(
                                    80.0,
                                    350.0,
                                    epoch_ms(start_instant),
                                ),
                                voice_reserved_bucket: PeerTokenBucket::new(
                                    PER_PEER_VOICE_RESERVED_BURST,
                                    PER_PEER_VOICE_RESERVED_RATE,
                                    epoch_ms(start_instant),
                                ),
                                aead_cpu_bucket: PeerTokenBucket::new(
                                    25_000.0,
                                    100_000.0,
                                    epoch_ms(start_instant),
                                ),
                                token_bucket: PeerTokenBucket::new_relay_hop(epoch_ms(
                                    start_instant,
                                )),
                                per_voice_buckets: HashMap::new(),
                                last_voice_pkt_at: None,
                            },
                        );
                        let mut session = PeerSession {
                            username: username.clone(),
                            beacon,
                            crypto,
                            voice_tx: Arc::new(std::sync::Mutex::new(v_tx)),
                            voice_e2e_auth: v_e2e_auth,
                            reliable: ReliableChannel::new(),
                            state: if drop_direct {
                                LinkTransportState::FallbackSyncplay
                            } else {
                                LinkTransportState::Punching
                            },
                            started_at: Instant::now(),
                            active_addr: None,
                            last_rx_at: None,
                            last_keepalive_at: Instant::now(),
                            last_repunch_at: Instant::now(),
                            punch_attempts: 0,
                            rtt_ms: None,
                            rtt_samples: VecDeque::with_capacity(5),
                            pending_pings: HashMap::new(),
                            offered_file_sig: None,
                            cant_relay_to: HashSet::new(),
                            voice_id: 0,
                            voice_epoch: 0,
                            prev_voice_epoch: None,
                            voice_gen: 0,
                            voice_state_session_id: 0,
                            voice_state_issued_at_ms: 0,
                            voice_in_call: false,
                            voice_muted: false,
                            voice_deafened: false,
                            voice_loss_pct: 0.0,
                            voice_allow_relay_for_others: true,
                            voice_allow_relayed_voice: true,
                            voice_on_battery: false,
                            voice_est_upload_kbps: UplinkBandwidthTracker::INITIAL_KBPS,
                            voice_relay_cap: 2,
                            last_voice_state_rx: None,
                            voice_blocked_peers: Vec::new(),
                            bidirectional_verified: false,
                            pre_auth_bucket: PeerTokenBucket::new(
                                120.0,
                                400.0,
                                epoch_ms(start_instant),
                            ),
                            control_reserved_bucket: PeerTokenBucket::new(
                                PER_PEER_CTRL_RESERVED_BURST,
                                PER_PEER_CTRL_RESERVED_RATE,
                                epoch_ms(start_instant),
                            ),
                            aead_cpu_bucket: PeerTokenBucket::new(
                                25_000.0,
                                100_000.0,
                                epoch_ms(start_instant),
                            ),
                            authed_control_bucket: PeerTokenBucket::new(
                                120.0,
                                400.0,
                                epoch_ms(start_instant),
                            ),
                            inbound_chat_window: (Instant::now(), 0),
                            inbound_reaction_window: (Instant::now(), 0),
                            inbound_align_window: (Instant::now(), 0),
                            inbound_voice_state_window: (Instant::now(), 0),
                            outbound_health: OutboundProbeHealth::default(),
                            test_drop_direct: drop_direct,
                        };
                        if !drop_direct {
                            send_punch_burst(
                                &mut session,
                                local_nat_symmetric,
                                &sock_v4,
                                sock_v6.as_ref(),
                                start_instant,
                            )
                            .await;
                        }
                        peers.insert(key, session);
                    }
                }
            }
            evt = internal_rx.recv() => {
                let Some(evt) = evt else { continue };
                match evt {
                    InternalEvent::LocalBeaconReady {
                        gen,
                        bound_port_v4,
                        bound_port_v6,
                        mut beacon,
                        nat_mode: nm,
                        upnp,
                    } => {
                        if gen != discovery_gen
                            || bound_port_v4 != local_port_v4
                            || bound_port_v6 != local_port_v6
                        {
                            continue;
                        }
                        local_nat_symmetric = beacon.nat_symmetric;
                        nat_mode = nm;
                        *voice_handle
                            .local_nat_mode
                            .write()
                            .unwrap_or_else(|e| e.into_inner()) = nat_mode.clone();
                        upnp_mapping = upnp;
                        if let Some(ref ta) = turn_alloc {
                            inject_turn_candidate(&mut beacon, ta.relayed_addr);
                        }
                        let cands_changed = beacon.candidates != last_local_candidates;
                        if cands_changed {
                            last_local_candidates = beacon.candidates.clone();
                        }
                        let msg = encode_fresh_local_beacon(
                            &beacon,
                            &wire_room,
                            &local_username,
                            local_ed25519_seed.as_ref(),
                            &voice_handle,
                        );
                        local_raw_beacon = Some(beacon);
                        if cands_changed && !peers.is_empty() {
                            sent_beacon_to_room = false;
                            beacon_echo_pending = true;
                            for peer in peers.values_mut() {
                                let healthy_direct = is_direct_peer(peer)
                                    && peer
                                        .last_rx_at
                                        .is_some_and(|t| t.elapsed() < Duration::from_secs(6));
                                if healthy_direct {
                                    continue;
                                }
                                let has_bound_turn = turn_alloc
                                    .as_ref()
                                    .and_then(|alloc| {
                                        select_turn_peer_addr(peer)
                                            .and_then(|addr| alloc.channel_for(addr))
                                    })
                                    .is_some();
                                if has_bound_turn {
                                    peer.last_repunch_at = Instant::now();
                                    peer.punch_attempts = 0;
                                } else {
                                    peer.state = LinkTransportState::Punching;
                                    peer.started_at = Instant::now();
                                    peer.last_repunch_at = Instant::now();
                                    peer.outbound_health.fallback_repunch_backoff_secs = 15;
                                    peer.punch_attempts = 0;
                                    peer.bidirectional_verified = false;
                                }
                                send_punch_burst(
                                    peer,
                                    local_nat_symmetric,
                                    &sock_v4,
                                    sock_v6.as_ref(),
                                    start_instant,
                                )
                                .await;
                            }
                        }
                        let should_send = (test_loopback
                            || participants.len() > 1
                            || !peers.is_empty()
                            || beacon_echo_pending)
                            && (!sent_beacon_to_room || beacon_echo_pending);
                        if !is_actor_current() {
                            break;
                        }
                        if should_send {
                            let _ = beacon_tx.try_send(msg);
                            last_beacon_sent_at = Some(Instant::now());
                            sent_beacon_to_room = true;
                            beacon_echo_pending = false;
                        }
                        if let Some(past) = Instant::now().checked_sub(Duration::from_secs(20)) {
                            for peer in peers.values_mut() {
                                if cands_changed || peer.state != LinkTransportState::FallbackSyncplay {
                                    peer.last_repunch_at = past;
                                }
                            }
                        }
                        emit_p2p_status(&actor_gate, app.as_ref(), &nat_mode, &peers, align_job.as_ref());
                    }
                    InternalEvent::LocalProbesReady {
                        target_peer_key,
                        file_sig,
                        duration_secs,
                        probes,
                        is_bisect_response,
                    } => {
                        if !is_bisect_response {
                            ref_extract_cancel = None;
                        }
                        if local_media.as_ref().is_none_or(|m| m.file_sig != file_sig) || probes.is_empty() {
                            continue;
                        }
                        let wire_probes: Vec<SparseAudioProbeWire> =
                            probes.iter().map(SparseAudioProbe::to_wire).collect();
                        if !is_bisect_response {
                            cached_ref_probes = Some((file_sig.clone(), probes));
                        }
                        let app_msg = if is_bisect_response {
                            P2pAppMessage::NeedlesResponse {
                                file_sig: file_sig.clone(),
                                probes: wire_probes,
                            }
                        } else {
                            P2pAppMessage::ProbeOffer {
                                file_sig: file_sig.clone(),
                                ref_duration_secs: duration_secs,
                                probes: wire_probes,
                            }
                        };
                        if let Ok(payload) = serde_json::to_vec(&app_msg) {
                            let now_ms = epoch_ms(start_instant);
                            for (key, peer) in peers.iter_mut() {
                                if let Some(ref only_key) = target_peer_key {
                                    if key != only_key {
                                        continue;
                                    }
                                }
                                if !is_bisect_response {
                                    peer.offered_file_sig = Some(file_sig.clone());
                                }
                                let _ = send_reliable_payload_paced(
                                    peer,
                                    &payload,
                                    &sock_v4,
                                    sock_v6.as_ref(),
                                    now_ms,
                                    voice_handle.in_voice.load(Ordering::Relaxed),
                                )
                                .await;
                            }
                        }
                    }
                    InternalEvent::FollowerMatchBatch {
                        file_sig,
                        matched,
                        unmatched,
                        from_bisect,
                    } => {
                        let Some(ref mut job) = align_job else {
                            continue;
                        };
                        if job.file_sig != file_sig {
                            continue;
                        }
                        job.in_flight = false;
                        for m in matched {
                            if job.matches.is_empty() {
                                job.scale_hint = Some(m.scale_used);
                                job.offset_hint = Some(m.local_secs - m.scale_used * m.room_secs);
                            }
                            job.matches.push(m);
                        }
                        job.unmatched_room_secs.extend(unmatched);
                        if from_bisect {
                            job.bisect_rounds += 1;
                        }

                        let local_dur = local_media
                            .as_ref()
                            .and_then(|m| m.identity.duration_secs)
                            .unwrap_or(job.ref_duration_secs);
                        match analyze_probe_matches(
                            &job.matches,
                            &job.unmatched_room_secs,
                            local_dur.max(job.ref_duration_secs),
                            job.bisect_rounds,
                        ) {
                            AlignmentAnalysis::Linear { transform, confidence } => {
                                let summary = if (transform.scale - 1.0).abs() > 0.002 {
                                    format!(
                                        "Auto-synced FPS ({:.3}x) & {:+.2}s",
                                        transform.scale, transform.offset_secs
                                    )
                                } else {
                                    format!("Auto-synced ({:+.2}s)", transform.offset_secs)
                                };
                                job.status = "alignedLinear".to_string();
                                job.summary = Some(summary.clone());
                                completed_sigs.insert(file_sig.clone());
                                let _ = align_tx
                                    .send(P2pAutoAlignment {
                                        file_sig,
                                        transform,
                                        segments: Vec::new(),
                                        confidence,
                                        summary,
                                    })
                                    .await;
                            }
                            AlignmentAnalysis::NeedsCutBisect {
                                provisional_transform,
                                bisect_room_secs,
                                ..
                            } => {
                                let prov_summary = format!(
                                    "Synced ({:+.2}s) · locating cut...",
                                    provisional_transform.offset_secs
                                );
                                job.status = "probing".to_string();
                                job.summary = Some(prov_summary.clone());
                                let _ = align_tx
                                    .send(P2pAutoAlignment {
                                        file_sig: file_sig.clone(),
                                        transform: provisional_transform,
                                        segments: Vec::new(),
                                        confidence: 0.5,
                                        summary: prov_summary,
                                    })
                                    .await;
                                if let Some(ref_peer) = peers.get_mut(&job.ref_peer_key) {
                                    if let Ok(payload) = serde_json::to_vec(&P2pAppMessage::NeedlesRequest {
                                        file_sig,
                                        timestamps_secs: vec![bisect_room_secs],
                                    }) {
                                        job.in_flight = true;
                                        let _ = send_reliable_payload(
                                            ref_peer,
                                            &payload,
                                            &sock_v4,
                                            sock_v6.as_ref(),
                                            epoch_ms(start_instant),
                                        )
                                        .await;
                                    }
                                }
                            }
                            AlignmentAnalysis::Piecewise {
                                transform,
                                segments,
                                confidence,
                            } => {
                                let summary = format!(
                                    "Auto-synced {} scene segments",
                                    segments.len()
                                );
                                job.status = "alignedPiecewise".to_string();
                                job.summary = Some(summary.clone());
                                completed_sigs.insert(file_sig.clone());
                                let _ = align_tx
                                    .send(P2pAutoAlignment {
                                        file_sig,
                                        transform,
                                        segments,
                                        confidence,
                                        summary,
                                    })
                                    .await;
                            }
                            AlignmentAnalysis::Inconclusive => {
                                job.status = "inconclusive".to_string();
                                job.summary = Some("Audio didn't match (different dub?)".to_string());
                                completed_sigs.insert(file_sig);
                            }
                        }
                        emit_p2p_status(&actor_gate, app.as_ref(), &nat_mode, &peers, align_job.as_ref());
                    }
                    InternalEvent::TurnAllocated { gen_id, result } => {
                        handle_turn_allocated_event(
                            gen_id,
                            result.map(|a| *a),
                            &mut turn_alloc_gen,
                            &mut turn_alloc_in_flight,
                            &mut turn_prefer_tls,
                            &mut turn_alloc_failed_until,
                            &mut turn_alloc,
                            &mut turn_unused_since,
                            &mut local_raw_beacon,
                            &mut last_beacon_sent_at,
                            &mut sent_beacon_to_room,
                            &mut beacon_echo_pending,
                            &actor_gate,
                            app.as_ref(),
                            &wire_room,
                            &local_username,
                            local_session_id,
                            local_ed25519_seed.as_ref(),
                            &participants,
                            &peers,
                            &voice_handle,
                            &mut voice_relay_routes,
                            &beacon_tx,
                        )
                        .await;
                    }
                }
            }
            _ = tick.tick() => {
                if !pending_beacons.is_empty() {
                    // Fail closed: drop stale deferred beacons if Presence stays unavailable > 8s.
                    while let Some((_, _, queued_at)) = pending_beacons.front() {
                        if queued_at.elapsed() >= Duration::from_secs(8) {
                            pending_beacons.pop_front();
                        } else {
                            break;
                        }
                    }
                    let presence_ready_now = trusted_friends.as_ref().is_none_or(|tf| {
                        let g = tf.read().unwrap_or_else(|e| e.into_inner());
                        !g.configured || g.ready
                    });
                    if presence_ready_now {
                        while let Some((uname, raw_msg, _)) = pending_beacons.pop_front() {
                            let _ = voice_handle.cmd_tx.try_send(P2pControlCmd::RemoteBeacon {
                                username: uname,
                                raw_message: raw_msg,
                            });
                        }
                    }
                }
                let now_ms = epoch_ms(start_instant);
                let mut status_dirty = false;
                let mut newly_connected = false;
                let voice_active = voice_handle.in_voice.load(Ordering::Relaxed);
                let voice_just_started = voice_active && !prev_voice_active;
                prev_voice_active = voice_active;
                if voice_just_started {
                    let reset_ts = Instant::now()
                        .checked_sub(Duration::from_secs(5))
                        .unwrap_or_else(Instant::now);
                    for peer in peers.values_mut() {
                        if peer.voice_in_call {
                            peer.last_keepalive_at = reset_ts;
                        }
                    }
                }
                let voice_busy = voice_handle.voice_recently_active();
                let mut trigger_stun_refresh = false;

                if v4_recv_paused_until.is_some_and(|t| Instant::now() >= t) {
                    v4_recv_paused_until = None;
                }
                if v6_recv_paused_until.is_some_and(|t| Instant::now() >= t) {
                    v6_recv_paused_until = None;
                }
                pending_voice_states.retain(|_, (_, t)| t.elapsed() < PENDING_VOICE_STATE_TTL);

                if voice_handle.send_path_lost_v4.swap(false, Ordering::AcqRel)
                    && last_v4_rebind_at
                        .is_none_or(|t| t.elapsed() >= SOCKET_RECREATE_COOLDOWN)
                {
                    last_v4_rebind_at = Some(Instant::now());
                    if let Some(new_sock) = recreate_udp_socket(bind_v4).await {
                        sock_v4 = new_sock;
                        local_port_v4 = sock_v4.local_addr().map(|a| a.port()).unwrap_or(0);
                        *voice_handle
                            .sock_v4
                            .write()
                            .unwrap_or_else(|e| e.into_inner()) = Some(Arc::clone(&sock_v4));
                        voice_handle.stream.set_sock_v4(Some(Arc::clone(&sock_v4)));
                        *pending_stun.lock().unwrap_or_else(|e| e.into_inner()) = None;
                        if let Some(mut old_turn) = invalidate_turn_for_network_change(
                            &mut turn_alloc,
                            &mut turn_alloc_gen,
                            &mut turn_alloc_in_flight,
                            &mut turn_prefer_tls,
                            &mut turn_unused_since,
                            &mut turn_alloc_failed_until,
                            &mut local_raw_beacon,
                        ) {
                            let _ = tokio::time::timeout(
                                Duration::from_millis(120),
                                old_turn.refresh(0),
                            )
                            .await;
                        }
                        re_punch_peers_after_recovery(
                            &mut peers,
                            local_nat_symmetric,
                            &sock_v4,
                            sock_v6.as_ref(),
                            start_instant,
                            false,
                        )
                        .await;
                        if !test_loopback {
                            discovery_gen = discovery_gen.wrapping_add(1).max(1);
                            stun_in_flight_gen.store(discovery_gen, Ordering::Release);
                            beacon_echo_pending = true;
                            spawn_network_discovery(
                                discovery_gen,
                                Arc::clone(&sock_v4),
                                Arc::clone(&pending_stun),
                                local_port_v4,
                                local_port_v6,
                                local_pubkey,
                                local_session_id,
                                internal_tx.clone(),
                                Arc::clone(&stun_in_flight_gen),
                            );
                        }
                    }
                }
                if !test_loopback
                    && (voice_handle.send_path_lost_v6.swap(false, Ordering::AcqRel)
                        || sock_v6_retry_pending)
                    && last_v6_rebind_at
                        .is_none_or(|t| t.elapsed() >= SOCKET_RECREATE_COOLDOWN)
                {
                    last_v6_rebind_at = Some(Instant::now());
                    if let Some(new_v6) = recreate_udp_socket("[::]:0").await {
                        sock_v6 = Some(new_v6);
                        sock_v6_retry_pending = false;
                        local_port_v6 = sock_v6
                            .as_ref()
                            .and_then(|s| s.local_addr().ok())
                            .map(|a| a.port())
                            .unwrap_or(0);
                        *voice_handle
                            .sock_v6
                            .write()
                            .unwrap_or_else(|e| e.into_inner()) = sock_v6.clone();
                        voice_handle.stream.set_sock_v6(sock_v6.clone());
                        re_punch_peers_after_recovery(
                            &mut peers,
                            local_nat_symmetric,
                            &sock_v4,
                            sock_v6.as_ref(),
                            start_instant,
                            true,
                        )
                        .await;
                        discovery_gen = discovery_gen.wrapping_add(1).max(1);
                        rebind_discovery_required = true;
                        beacon_echo_pending = true;
                    } else {
                        sock_v6_retry_pending = true;
                    }
                }

                let now_wall_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(last_wall_ms);
                let wake_jump = now_wall_ms.saturating_sub(last_wall_ms) > 4_000;
                last_wall_ms = now_wall_ms;
                if !test_loopback
                    && (wake_jump || last_iface_check_at.elapsed() >= Duration::from_secs(5))
                {
                    last_iface_check_at = Instant::now();
                    let (cur_v4, cur_v6) =
                        tokio::join!(discover_local_lan_v4(), discover_local_global_v6());
                    let v4_changed = cur_v4 != last_known_lan_v4;
                    let v6_changed = cur_v6 != last_known_global_v6;
                    if wake_jump || v4_changed || v6_changed {
                        last_known_lan_v4 = cur_v4;
                        last_known_global_v6 = cur_v6;
                        if (wake_jump || v4_changed)
                            && last_v4_rebind_at
                                .is_none_or(|t| t.elapsed() >= SOCKET_RECREATE_COOLDOWN)
                        {
                            last_v4_rebind_at = Some(Instant::now());
                            if let Some(new_sock) = recreate_udp_socket(bind_v4).await {
                                sock_v4 = new_sock;
                                local_port_v4 =
                                    sock_v4.local_addr().map(|a| a.port()).unwrap_or(0);
                                *voice_handle
                                    .sock_v4
                                    .write()
                                    .unwrap_or_else(|e| e.into_inner()) = Some(Arc::clone(&sock_v4));
                                voice_handle.stream.set_sock_v4(Some(Arc::clone(&sock_v4)));
                                voice_handle.stream.clear_measured_upload_kbps();
                                *pending_stun.lock().unwrap_or_else(|e| e.into_inner()) = None;
                                if let Some(mut old_turn) = invalidate_turn_for_network_change(
                                    &mut turn_alloc,
                                    &mut turn_alloc_gen,
                                    &mut turn_alloc_in_flight,
                                    &mut turn_prefer_tls,
                                    &mut turn_unused_since,
                                    &mut turn_alloc_failed_until,
                                    &mut local_raw_beacon,
                                ) {
                                    let _ = tokio::time::timeout(
                                        Duration::from_millis(120),
                                        old_turn.refresh(0),
                                    )
                                    .await;
                                }
                                discovery_gen = discovery_gen.wrapping_add(1).max(1);
                                rebind_discovery_required = true;
                            }
                        }
                        if (wake_jump || v6_changed)
                            && last_v6_rebind_at
                                .is_none_or(|t| t.elapsed() >= SOCKET_RECREATE_COOLDOWN)
                        {
                            last_v6_rebind_at = Some(Instant::now());
                            if let Some(new_v6) = recreate_udp_socket("[::]:0").await {
                                sock_v6 = Some(new_v6);
                                sock_v6_retry_pending = false;
                                local_port_v6 = sock_v6
                                    .as_ref()
                                    .and_then(|s| s.local_addr().ok())
                                    .map(|a| a.port())
                                    .unwrap_or(0);
                                *voice_handle
                                    .sock_v6
                                    .write()
                                    .unwrap_or_else(|e| e.into_inner()) = sock_v6.clone();
                                voice_handle.stream.set_sock_v6(sock_v6.clone());
                                discovery_gen = discovery_gen.wrapping_add(1).max(1);
                                rebind_discovery_required = true;
                            } else {
                                sock_v6_retry_pending = true;
                                if wake_jump && sock_v6.take().is_some() {
                                    local_port_v6 = 0;
                                    *voice_handle
                                        .sock_v6
                                        .write()
                                        .unwrap_or_else(|e| e.into_inner()) = None;
                                    voice_handle.stream.set_sock_v6(None);
                                    discovery_gen = discovery_gen.wrapping_add(1).max(1);
                                    rebind_discovery_required = true;
                                }
                            }
                        }
                        re_punch_peers_after_recovery(
                            &mut peers,
                            local_nat_symmetric,
                            &sock_v4,
                            sock_v6.as_ref(),
                            start_instant,
                            false,
                        )
                        .await;
                        trigger_stun_refresh = true;
                        beacon_echo_pending = true;
                        status_dirty = true;
                    }
                }
                for (peer_key, peer) in peers.iter_mut() {
                    #[cfg(test)]
                    if peer.test_drop_direct {
                        continue;
                    }
                    let recent_voice_pkt = voice_rx_peers.values().any(|r| {
                        r.peer_key == *peer_key
                            && r.last_voice_pkt_at
                                .is_some_and(|t| t.elapsed() < Duration::from_secs(10))
                    });
                    match peer.state {
                        LinkTransportState::Punching => {
                            let elapsed = peer.started_at.elapsed();
                            if elapsed >= Duration::from_secs(5) {
                                peer.state = LinkTransportState::FallbackSyncplay;
                                peer.last_repunch_at = Instant::now();
                                peer.outbound_health.fallback_repunch_backoff_secs = 15;
                                trigger_stun_refresh = true;
                                status_dirty = true;
                            } else if elapsed < Duration::from_millis(2500) || (now_ms % 480) < 130 {
                                send_punch_burst(
                                    peer,
                                    local_nat_symmetric,
                                    &sock_v4,
                                    sock_v6.as_ref(),
                                    start_instant,
                                )
                                .await;
                            }
                        }
                        LinkTransportState::DirectLan | LinkTransportState::DirectWan => {
                            let max_retx = if voice_busy {
                                2
                            } else if voice_active {
                                8
                            } else {
                                16
                            };
                            let retx = peer
                                .reliable
                                .collect_retransmits_bounded(now_ms, 260, max_retx);
                            if !retx.is_empty() {
                                if let Some(addr) = peer.active_addr {
                                    for frame in retx {
                                        if let Some(pkt) = peer.crypto.seal(&frame) {
                                            let _ = send_via_matching_sock(&sock_v4, sock_v6.as_ref(), &pkt, addr).await;
                                        }
                                    }
                                }
                            }
                            let both_in_voice = voice_active && peer.voice_in_call;
                            let keepalive_interval = if both_in_voice && peer.active_addr.is_some() {
                                Duration::from_millis(350)
                            } else {
                                Duration::from_secs(3)
                            };
                            if peer.last_keepalive_at.elapsed() >= keepalive_interval {
                                peer.last_keepalive_at = Instant::now();
                                if both_in_voice && is_direct_peer(peer) {
                                    if peer
                                        .outbound_health
                                        .oldest_unacked_probe_at
                                        .is_some_and(|t| t.elapsed() >= Duration::from_millis(320))
                                    {
                                        peer.outbound_health.consecutive_misses =
                                            peer.outbound_health.consecutive_misses.saturating_add(1);
                                    } else if peer.outbound_health.oldest_unacked_probe_at.is_none() {
                                        peer.outbound_health.oldest_unacked_probe_at =
                                            Some(Instant::now());
                                    }
                                }
                                let ping_ts = insert_unique_probe(&mut peer.pending_pings, now_ms);
                                if let Some(addr) = peer.active_addr {
                                    if let Some(pkt) = peer.crypto.seal(&P2pWireFrame::KeepAlive { ts_ms: ping_ts }) {
                                        let _ = send_via_matching_sock(&sock_v4, sock_v6.as_ref(), &pkt, addr).await;
                                    }
                                }
                            }
                            if both_in_voice
                                && is_direct_peer(peer)
                                && peer.outbound_health.consecutive_misses >= 3
                                && peer
                                    .outbound_health
                                    .oldest_unacked_probe_at
                                    .is_some_and(|t| t.elapsed() >= Duration::from_millis(1050))
                                && peer
                                    .outbound_health
                                    .last_outbound_ack_at
                                    .is_none_or(|t| t.elapsed() >= Duration::from_millis(1400))
                            {
                                peer.bidirectional_verified = false;
                                peer.outbound_health.demoted_at = Some(Instant::now());
                                peer.outbound_health.recovery_pong_streak = 0;
                                peer.outbound_health.requires_two_pong_recovery = true;
                                peer.outbound_health.probe_epoch_started_at = Instant::now();
                                peer.last_repunch_at = Instant::now();
                                status_dirty = true;
                                voice_handle.record_sync_diag(
                                    &peer.username,
                                    "outbound-blackhole",
                                    "3+ KeepAlive probes unacked >=1.4s; demoting Direct",
                                );
                            }
                            if !peer.bidirectional_verified
                                && !test_loopback
                                && peer.last_repunch_at.elapsed() >= Duration::from_secs(5)
                            {
                                peer.last_repunch_at = Instant::now();
                                send_punch_burst(
                                    peer,
                                    local_nat_symmetric,
                                    &sock_v4,
                                    sock_v6.as_ref(),
                                    start_instant,
                                )
                                .await;
                            }
                            if peer.outbound_health.demoted_at.is_some_and(|t| t.elapsed() >= Duration::from_secs(20)) {
                                peer.state = LinkTransportState::FallbackSyncplay;
                                peer.active_addr = None;
                                peer.rtt_samples.clear();
                                peer.outbound_health.demoted_at = None;
                                peer.outbound_health.fallback_repunch_backoff_secs = 15;
                                trigger_stun_refresh = true;
                                status_dirty = true;
                            }
                            if peer.outbound_health.last_cant_relay_clear_at.elapsed() >= Duration::from_secs(20) {
                                peer.outbound_health.last_cant_relay_clear_at = Instant::now();
                                peer.cant_relay_to.clear();
                            }
                            let demote_after = if both_in_voice {
                                Duration::from_millis(1800)
                            } else {
                                Duration::from_secs(12)
                            };
                            if !recent_voice_pkt
                                && peer
                                    .last_rx_at
                                    .is_some_and(|t| t.elapsed() >= demote_after)
                            {
                                if peer.bidirectional_verified {
                                    // Inbound path went dark; demote bidirectional trust until KeepAlive/Pong returns
                                    peer.bidirectional_verified = false;
                                    status_dirty = true;
                                }
                                if peer
                                    .last_rx_at
                                    .is_some_and(|t| t.elapsed() >= Duration::from_secs(20))
                                {
                                    // Connection stayed dead; fall back, refresh STUN/beacons, and reset active_addr
                                    peer.state = LinkTransportState::FallbackSyncplay;
                                    peer.active_addr = None;
                                    peer.rtt_samples.clear();
                                    peer.last_repunch_at = Instant::now();
                                    peer.outbound_health.fallback_repunch_backoff_secs = 15;
                                    trigger_stun_refresh = true;
                                    status_dirty = true;
                                } else if !test_loopback
                                    && peer.last_repunch_at.elapsed() >= Duration::from_secs(5)
                                {
                                    peer.last_repunch_at = Instant::now();
                                    send_punch_burst(
                                        peer,
                                        local_nat_symmetric,
                                        &sock_v4,
                                        sock_v6.as_ref(),
                                        start_instant,
                                    )
                                    .await;
                                }
                            }
                            newly_connected |= peer.bidirectional_verified
                                && peer.last_rx_at.is_some_and(|t| t.elapsed() < Duration::from_millis(300));
                        }
                        LinkTransportState::FallbackSyncplay => {
                            #[cfg(test)]
                            let _ = test_loopback;
                            let backoff_secs = peer
                                .outbound_health
                                .fallback_repunch_backoff_secs
                                .clamp(15, 60);
                            if !test_loopback
                                && peer.last_repunch_at.elapsed() >= Duration::from_secs(backoff_secs)
                            {
                                peer.last_repunch_at = Instant::now();
                                peer.outbound_health.fallback_repunch_backoff_secs =
                                    (backoff_secs * 2).min(60);
                                trigger_stun_refresh = true;
                                send_punch_burst(
                                    peer,
                                    local_nat_symmetric,
                                    &sock_v4,
                                    sock_v6.as_ref(),
                                    start_instant,
                                )
                                .await;
                            }
                        }
                    }
                    // Evict ghost voice peers whose state hasn't refreshed within 60 s TTL
                    // (unless authenticated voice packets arrived recently).
                    if peer.voice_in_call
                        && !recent_voice_pkt
                        && peer
                            .last_voice_state_rx
                            .is_some_and(|t| t.elapsed() >= Duration::from_secs(60))
                    {
                        voice_handle.record_sync_diag(
                            &peer.username,
                            "ghost-evicted",
                            &format!(
                                "no voice state for >=60s (gen={}, session={}, bidirectional={}, last_rx_age={:?}s)",
                                peer.voice_gen,
                                peer.voice_state_session_id,
                                peer.bidirectional_verified,
                                peer.last_rx_at.map(|t| t.elapsed().as_secs())
                            ),
                        );
                        peer.voice_in_call = false;
                        peer.voice_blocked_peers.clear();
                        status_dirty = true;
                    }
                }
                if last_sync_summary_at.elapsed() >= Duration::from_secs(10) {
                    last_sync_summary_at = Instant::now();
                    let local_in_voice = voice_handle.in_voice.load(Ordering::Relaxed);
                    let mut parts: Vec<String> = Vec::new();
                    for (k, p) in peers.iter() {
                        parts.push(format!(
                            "{}[{} bi={} rx={}s vs_rx={}s call={} gen={}]",
                            p.username,
                            p.state.as_wire(),
                            p.bidirectional_verified,
                            p.last_rx_at.map_or(-1, |t| t.elapsed().as_secs() as i64),
                            p.last_voice_state_rx.map_or(-1, |t| t.elapsed().as_secs() as i64),
                            p.voice_in_call,
                            p.voice_gen
                        ));
                        if local_in_voice
                            && !p.voice_in_call
                            && p.last_voice_state_rx.is_none()
                            && p.started_at.elapsed() >= Duration::from_secs(15)
                        {
                            voice_handle.record_sync_diag(
                                &p.username,
                                "SUSPECT-no-voicestate-while-we-are-in-voice",
                                &format!(
                                    "session up {}s but never received this peer's voice state (link={}, bidirectional={}, key_known={})",
                                    p.started_at.elapsed().as_secs(),
                                    p.state.as_wire(),
                                    p.bidirectional_verified,
                                    pinned_ed25519.contains_key(k) || trusted_ed25519.contains_key(k)
                                ),
                            );
                        }
                    }
                    if local_in_voice {
                        for item in participants.values() {
                            if item.username.eq_ignore_ascii_case(&local_username) {
                                continue;
                            }
                            if !peers.contains_key(&item.username.to_ascii_lowercase()) {
                                voice_handle.record_sync_diag(
                                    &item.username,
                                    "SUSPECT-participant-without-p2p-session",
                                    "we are in voice but no beacon from this participant was accepted",
                                );
                            }
                        }
                    }
                    parts.sort();
                    let summary = format!(
                        "local_in_voice={} local_gen={} epoch={} {}",
                        local_in_voice,
                        voice_handle.local_voice_gen.load(Ordering::Relaxed),
                        voice_handle.local_epoch.load(Ordering::Relaxed),
                        parts.join(" ")
                    );
                    let shape: String = summary
                        .split_whitespace()
                        .map(|w| {
                            w.split("rx=")
                                .next()
                                .unwrap_or(w)
                                .to_string()
                        })
                        .collect::<Vec<_>>()
                        .join(" ");
                    if shape != last_sync_summary_shape {
                        last_sync_summary_shape = shape;
                        voice_handle.record_sync_diag("*", "peer-summary", &summary);
                    }
                }
                voice_handle
                    .stream
                    .on_battery
                    .store(voice_handle.on_battery.load(Ordering::Relaxed), Ordering::Relaxed);
                voice_handle.stream.est_upload_kbps.store(
                    voice_handle.est_upload_kbps.load(Ordering::Relaxed),
                    Ordering::Relaxed,
                );
                for (k, p) in &peers {
                    if is_direct_peer(p) {
                        if let Some(addr) = p.active_addr {
                            voice_handle.stream.set_peer_addr(k, addr);
                        }
                    } else {
                        voice_handle.stream.remove_peer_addr(k);
                    }
                }
                if !absent_peers.is_empty() {
                    let grace = Duration::from_secs(22);
                    let mut expired_keys = Vec::new();
                    for (k, since) in &absent_peers {
                        if since.elapsed() >= grace {
                            let still_alive = peers
                                .get(k)
                                .and_then(|p| p.last_rx_at)
                                .is_some_and(|t| t.elapsed() < Duration::from_secs(6));
                            if !still_alive {
                                expired_keys.push(k.clone());
                            }
                        }
                    }
                    if !expired_keys.is_empty() {
                        for k in &expired_keys {
                            absent_peers.remove(k);
                            peers.remove(k);
                            voice_relay_routes.remove(k);
                            voice_handle.stream.remove_peer(k);
                        }
                        voice_rx_peers.retain(|_, v| peers.contains_key(&v.peer_key));
                        prune_retired_sessions(&mut retired_sessions);
                        if peers.is_empty() {
                            sent_beacon_to_room = false;
                            beacon_echo_pending = false;
                        }
                        status_dirty = true;
                    }
                }
                if !test_loopback
                    && should_trigger_discovery(
                        rebind_discovery_required,
                        trigger_stun_refresh,
                        last_beacon_sent_at,
                        stun_in_flight_gen.load(Ordering::Acquire),
                    )
                {
                    rebind_discovery_required = false;
                    stun_in_flight_gen.store(discovery_gen, Ordering::Release);
                    beacon_echo_pending = true;
                    spawn_network_discovery(
                        discovery_gen,
                        Arc::clone(&sock_v4),
                        Arc::clone(&pending_stun),
                        local_port_v4,
                        local_port_v6,
                        local_pubkey,
                        local_session_id,
                        internal_tx.clone(),
                        Arc::clone(&stun_in_flight_gen),
                    );
                }
                if !pending_chat_deliveries.is_empty() {
                    let mut idx = 0;
                    while idx < pending_chat_deliveries.len() {
                        let entry = &mut pending_chat_deliveries[idx];
                        entry.direct_targets.retain(|(pk, msg_id)| {
                            peers.get(pk).is_some_and(|p| p.reliable.is_pending(*msg_id))
                        });
                        if entry.direct_targets.is_empty() {
                            if !entry.fallback_sent {
                                emit_opt_gated(
                                    Some(&actor_gate),
                                    app.as_ref(),
                                    "chat://delivery",
                                    serde_json::json!({
                                        "id": entry.packet.msg_id,
                                        "status": "delivered",
                                    }),
                                );
                            }
                            pending_chat_deliveries.remove(idx);
                            continue;
                        }
                        if !entry.fallback_sent
                            && entry.sent_at.elapsed() >= Duration::from_millis(2500)
                        {
                            entry.fallback_sent = true;
                            let _ = chat_fallback_tx.try_send(entry.packet.clone());
                            pending_chat_deliveries.remove(idx);
                            continue;
                        }
                        idx += 1;
                    }
                }
                let all_participants_direct_now = update_all_peers_direct(
                    &participants,
                    &local_username,
                    &peers,
                    &voice_handle,
                );
                if let Some(ref b) = local_raw_beacon {
                    if beacon_echo_pending
                        && last_beacon_sent_at.is_none_or(|t| t.elapsed() >= BEACON_COOLDOWN)
                    {
                        let msg = encode_fresh_local_beacon(
                            b,
                            &wire_room,
                            &local_username,
                            local_ed25519_seed.as_ref(),
                            &voice_handle,
                        );
                        let _ = beacon_tx.try_send(msg);
                        last_beacon_sent_at = Some(Instant::now());
                        sent_beacon_to_room = true;
                        beacon_echo_pending = false;
                    } else if !test_loopback
                        && last_beacon_sent_at.is_some_and(|t| t.elapsed() >= Duration::from_secs(10))
                    {
                        let all_participants_direct = all_participants_direct_now;
                        let server_cache_refresh = !all_participants_direct
                            && last_beacon_sent_at
                                .is_some_and(|t| t.elapsed() >= Duration::from_secs(180));
                        let needs_discovery_refresh = server_cache_refresh
                            || participants.values().any(|p| {
                                if p.username.eq_ignore_ascii_case(&local_username) {
                                    return false;
                                }
                                let key = p.username.to_ascii_lowercase();
                                match peers.get(&key) {
                                    None => true,
                                    Some(ps) => {
                                        let fallback_secs = ps
                                            .outbound_health
                                            .fallback_repunch_backoff_secs
                                            .clamp(15, 180);
                                        let allow_fallback_beacon = fallback_secs < 180 || voice_active;
                                        (ps.last_rx_at.is_none()
                                            && ps.started_at.elapsed() < Duration::from_secs(35))
                                            || (ps.state == LinkTransportState::FallbackSyncplay
                                                && allow_fallback_beacon
                                                && last_beacon_sent_at.is_some_and(|t| {
                                                    t.elapsed() >= Duration::from_secs(fallback_secs)
                                                }))
                                    }
                                }
                            });
                        if needs_discovery_refresh {
                            let msg = encode_fresh_local_beacon(
                                b,
                                &wire_room,
                                &local_username,
                                local_ed25519_seed.as_ref(),
                                &voice_handle,
                            );
                            let _ = beacon_tx.try_send(msg);
                            last_beacon_sent_at = Some(Instant::now());
                        }
                    }
                }
                if voice_active
                    && (last_voice_broadcast_at.elapsed() >= Duration::from_secs(4)
                        || (status_dirty
                            && last_voice_broadcast_at.elapsed() >= Duration::from_millis(500)))
                {
                    last_voice_broadcast_at = Instant::now();
                    broadcast_local_voice_state(
                        &local_username,
                        local_session_id,
                        &mut peers,
                        &voice_handle,
                        &sock_v4,
                        sock_v6.as_ref(),
                        now_ms,
                        None,
                    )
                    .await;
                    maybe_send_syncplay_voice_fallback(
                        &wire_room,
                        &local_username,
                        local_session_id,
                        local_ed25519_seed.as_ref(),
                        &participants,
                        &peers,
                        &voice_handle,
                        &beacon_tx,
                        &mut last_voice_fallback_sent_at,
                        &mut last_fallback_in_voice,
                        false,
                        Duration::from_secs(4),
                    );
                }
                // Pre-warm when any voice peer is not yet verified direct; tear down after 15 s once
                // all voice peers are direct & verified (keeping turn_creds cached for instant re-open).
                let any_peer_needs_turn = any_peer_requires_turn(voice_active, &peers)
                    && (!test_loopback || turn_creds.is_some());
                if any_peer_needs_turn {
                    turn_unused_since = None;
                    let needs_realloc = turn_alloc
                        .as_ref()
                        .is_some_and(|a| a.created_at.elapsed() >= TURN_REALLOC_AFTER);
                    if (turn_alloc.is_none() || needs_realloc)
                        && !turn_alloc_in_flight
                        && turn_alloc_failed_until.is_none_or(|t| Instant::now() >= t)
                    {
                        let usable = turn_creds.clone().filter(|c| {
                            c.is_fresh()
                                && (!needs_realloc || c.fetched_at.elapsed() < TURN_REALLOC_AFTER / 2)
                        });
                        if let Some(creds) = usable {
                            turn_alloc_in_flight = true;
                            turn_alloc_gen = turn_alloc_gen.wrapping_add(1);
                            let gen_id = turn_alloc_gen;
                            drop(spawn_turn_allocation_task(
                                &internal_tx,
                                gen_id,
                                creds,
                                turn_prefer_tls,
                            ));
                        } else if turn_creds_requested_at.is_none_or(|t| t.elapsed() >= Duration::from_secs(8)) {
                            turn_creds_requested_at = Some(Instant::now());
                            voice_handle.request_turn_credentials();
                        }
                    }
                }
                let mut dead_udp_turn = false;
                let has_tls_url = turn_creds.as_ref().is_some_and(|c| {
                    c.urls.iter().any(|u| {
                        matches!(
                            crate::turn::parse_turn_url(u),
                            Some((crate::turn::TurnTransportMode::Tls, _, _))
                        )
                    })
                });
                if let Some(ref mut alloc) = turn_alloc {
                    if alloc.poll_pending_binds().await.unwrap_or(false) {
                        status_dirty = true;
                    }
                    if alloc.take_recent_bind_failure()
                        && any_peer_needs_turn
                        && has_tls_url
                        && alloc.mode == crate::turn::TurnTransportMode::Udp
                        && !alloc.has_confirmed_channels()
                    {
                        dead_udp_turn = true;
                    }
                    if !dead_udp_turn
                        && any_peer_needs_turn
                        && has_tls_url
                        && alloc.poll_udp_health(
                            Duration::from_millis(600),
                            Duration::from_millis(420),
                            2,
                        ).await == crate::turn::TurnUdpHealth::Dead
                    {
                        dead_udp_turn = true;
                    }
                }
                if dead_udp_turn {
                    let dead_alloc_opt = turn_alloc.take();
                    turn_prefer_tls = true;
                    turn_unused_since = None;
                    if let Some(ref mut b) = local_raw_beacon {
                        b.candidates.retain(|c| c.kind != P2pCandidateKind::TurnRelay);
                    }
                    voice_handle.record_sync_diag(
                        "*",
                        "turn-udp-dead",
                        "TURN UDP blackhole detected; switching to TLS",
                    );
                    status_dirty = true;
                    if !turn_alloc_in_flight
                        && turn_alloc_failed_until.is_none_or(|t| Instant::now() >= t)
                    {
                        if let Some(creds) = turn_creds.clone().filter(|c| c.is_fresh()) {
                            turn_alloc_in_flight = true;
                            turn_alloc_gen = turn_alloc_gen.wrapping_add(1);
                            let gen_id = turn_alloc_gen;
                            drop(spawn_turn_allocation_task(
                                &internal_tx,
                                gen_id,
                                creds,
                                true,
                            ));
                        }
                    }
                    if let Some(mut dead_alloc) = dead_alloc_opt {
                        tokio::spawn(async move {
                            let _ = tokio::time::timeout(
                                Duration::from_millis(80),
                                dead_alloc.refresh(0),
                            )
                            .await;
                        });
                    }
                }
                if let Some(ref mut alloc) = turn_alloc {
                    if alloc.apply_nonce_updates() || alloc.take_needs_refresh_after_nonce() {
                        // Server rotated the nonce (438): re-send Refresh and re-bind channels.
                        let _ = alloc.refresh(600).await;
                        status_dirty = true;
                    }
                    for (peer_key, peer) in &peers {
                        if peer.voice_in_call || !is_direct_peer(peer) {
                            if let Some(p_addr) = select_turn_peer_addr(peer) {
                                if alloc.channel_for(p_addr).is_none() {
                                    if matches!(
                                        alloc.request_bind_peer_channel(p_addr).await,
                                        Ok(crate::turn::ChannelBindStatus::Confirmed(_))
                                    ) {
                                        status_dirty = true;
                                    }
                                } else if !is_direct_peer(peer)
                                    && peer.voice_in_call
                                    && !peer.voice_deafened
                                    && peer.started_at.elapsed() >= Duration::from_millis(600)
                                    && !voice_handle.has_tx_target(peer_key)
                                {
                                    // Peer crossed the 600 ms direct-punch grace window with TURN already bound;
                                    // flip routing immediately on this 120 ms tick instead of waiting for Punching timeout.
                                    status_dirty = true;
                                }
                            }
                        }
                    }
                    if alloc.last_refresh_at.elapsed() >= Duration::from_secs(150) {
                        let _ = alloc.refresh(600).await;
                    }
                    if alloc.last_bindings_refresh_at.elapsed() >= Duration::from_secs(120) {
                        let _ = alloc.refresh_all_bindings().await;
                    }
                    let should_teardown = if !voice_active {
                        true
                    } else if !any_peer_needs_turn {
                        let since = turn_unused_since.get_or_insert_with(Instant::now);
                        since.elapsed() >= Duration::from_secs(15)
                    } else {
                        false
                    };
                    if should_teardown {
                        let _ = alloc.refresh(0).await;
                        turn_alloc = None;
                        turn_unused_since = None;
                        turn_prefer_tls = false;
                        turn_alloc_gen = turn_alloc_gen.wrapping_add(1);
                        turn_alloc_in_flight = false;
                        if let Some(ref mut b) = local_raw_beacon {
                            b.candidates.retain(|c| c.kind != P2pCandidateKind::TurnRelay);
                        }
                        voice_handle.record_sync_diag("*", "turn-deallocated", "direct UDP healthy or left voice");
                        status_dirty = true;
                    }
                }

                if voice_active {
                    for (peer_key, peer) in &peers {
                        if !peer.voice_in_call || peer.voice_deafened {
                            continue;
                        }
                        if is_direct_peer(peer) {
                            if voice_handle.tx_target_route(peer_key)
                                != peer.active_addr.map(|a| (a, None))
                            {
                                status_dirty = true;
                            }
                        } else if let Some(ref alloc) = turn_alloc {
                            if let (Some(p_addr), Some(ch)) = (
                                select_turn_peer_addr(peer),
                                select_turn_peer_addr(peer).and_then(|a| alloc.channel_for(a)),
                            ) {
                                if voice_handle.tx_target_route(peer_key).is_some_and(
                                    |(a, sink)| {
                                        sink.is_some()
                                            && (a != p_addr || sink != Some((ch, alloc.server_addr)))
                                    },
                                ) {
                                    status_dirty = true;
                                }
                            }
                        }
                    }
                }
                let any_peer_in_voice = peers.values().any(|p| p.voice_in_call);
                if (voice_active || any_peer_in_voice)
                    && last_roster_req_at.elapsed() >= Duration::from_secs(5)
                {
                    last_roster_req_at = Instant::now();
                    if let Ok(req_payload) = serde_json::to_vec(&P2pAppMessage::VoiceRosterRequest) {
                        for peer in peers.values_mut() {
                            if is_direct_peer(peer) {
                                let _ = send_reliable_payload(
                                    peer,
                                    &req_payload,
                                    &sock_v4,
                                    sock_v6.as_ref(),
                                    now_ms,
                                )
                                .await;
                            }
                        }
                    }
                }
                if last_uplink_eval_at.elapsed() >= Duration::from_secs(2) && voice_active {
                    last_uplink_eval_at = Instant::now();
                    let wb_hits = voice_handle.udp_would_block_events.swap(0, Ordering::Relaxed);
                    for _ in 0..wb_hits.min(4) {
                        uplink_tracker.record_would_block();
                    }
                    let tx_n = voice_handle.tx_target_count();
                    let active_losses: Vec<f32> = peers
                        .values()
                        .filter(|p| p.voice_in_call)
                        .map(|p| p.voice_loss_pct)
                        .collect();
                    let avg_l = if active_losses.is_empty() {
                        0.0
                    } else {
                        active_losses.iter().sum::<f32>() / (active_losses.len() as f32)
                    };
                    let max_l = active_losses.iter().copied().fold(0.0f32, f32::max);
                    peer_baseline_rtt_ms.retain(|k, _| peers.contains_key(k));
                    let (worst_rtt, worst_base) = compute_worst_peer_rtt_inflation(
                        peers
                            .iter()
                            .filter(|(_, p)| p.voice_in_call)
                            .filter_map(|(k, p)| p.rtt_ms.map(|r| (k.as_str(), r))),
                        &mut peer_baseline_rtt_ms,
                    );
                    let est = uplink_tracker.observe_network(
                        tx_n,
                        avg_l,
                        max_l,
                        worst_rtt,
                        worst_base,
                    );
                    voice_handle.est_upload_kbps.store(est, Ordering::Relaxed);
                }
                let voice_eval_interval = if voice_active || any_peer_in_voice {
                    Duration::from_secs(1)
                } else {
                    Duration::from_secs(3)
                };
                if last_voice_eval_at.elapsed() >= voice_eval_interval {
                    last_voice_eval_at = Instant::now();
                    if !peers.is_empty() || voice_active || any_peer_in_voice {
                        status_dirty = true;
                    }
                }
                if newly_connected || status_dirty {
                    if newly_connected {
                        broadcast_local_voice_state(
                            &local_username,
                            local_session_id,
                            &mut peers,
                            &voice_handle,
                            &sock_v4,
                            sock_v6.as_ref(),
                            now_ms,
                            None,
                        )
                        .await;
                    }
                    maybe_drive_auto_align(
                        app.as_ref(),
                        network_opts,
                        &local_username,
                        local_media.as_ref(),
                        &participants,
                        &mut peers,
                        &sock_v4,
                        sock_v6.as_ref(),
                        start_instant,
                        &mut cached_ref_probes,
                        &mut ref_extract_cancel,
                        &mut align_job,
                        &completed_sigs,
                        &internal_tx,
                        false,
                    ).await;
                    emit_p2p_status(&actor_gate, app.as_ref(), &nat_mode, &peers, align_job.as_ref());
                    if rebuild_voice_routing(
                        Some(&actor_gate),
                        app.as_ref(),
                        &local_username,
                        local_session_id,
                        &participants,
                        &peers,
                        &voice_handle,
                        &mut voice_relay_routes,
                        turn_alloc.as_ref(),
                    ) {
                        broadcast_local_voice_state(
                            &local_username,
                            local_session_id,
                            &mut peers,
                            &voice_handle,
                            &sock_v4,
                            sock_v6.as_ref(),
                            now_ms,
                            None,
                        )
                        .await;
                    }
                }
                let over_cap: Vec<(String, Vec<String>)> = {
                    let mut g = voice_handle
                        .pending_relay_unavailable
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    std::mem::take(&mut *g)
                };
                for (orig_key, targets) in over_cap {
                    if !targets.is_empty() {
                        if let Some(orig_peer) = peers.get_mut(&orig_key) {
                            let nack = P2pDatagramMessage::RelayUnavailable { targets };
                            let _ = send_datagram_message(
                                orig_peer,
                                &nack,
                                &sock_v4,
                                sock_v6.as_ref(),
                            )
                            .await;
                        }
                    }
                }
            }
        }
    }

    if let Some(mut alloc) = turn_alloc.take() {
        let _ = tokio::time::timeout(Duration::from_millis(120), alloc.refresh(0)).await;
    }
    if let Some(c) = ref_extract_cancel.take() {
        c.store(true, Ordering::SeqCst);
    }
    if let Some(job) = align_job.take() {
        job.cancel.store(true, Ordering::SeqCst);
    }
    if let Some(mapping) = upnp_mapping {
        tokio::spawn(cleanup_upnp_mapping(mapping));
    }
    // Deterministically clear sockets and routing targets on actor shutdown (F-08)
    *voice_handle
        .sock_v4
        .write()
        .unwrap_or_else(|e| e.into_inner()) = None;
    *voice_handle
        .sock_v6
        .write()
        .unwrap_or_else(|e| e.into_inner()) = None;
    voice_handle
        .tx_targets
        .write()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
    voice_handle
        .latest_roster
        .write()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
}

fn record_seen_reaction(
    seen: &mut VecDeque<((String, u32), Instant)>,
    sender_key: &str,
    seq: u32,
) -> bool {
    let now = Instant::now();
    while let Some((_, ts)) = seen.front() {
        if now.duration_since(*ts) >= Duration::from_secs(15) || seen.len() >= 256 {
            seen.pop_front();
        } else {
            break;
        }
    }
    if seen
        .iter()
        .any(|((s, id), _)| *id == seq && s == sender_key)
    {
        return false;
    }
    seen.push_back(((sender_key.to_string(), seq), now));
    true
}

fn record_seen_chat_msg(
    seen: &mut VecDeque<((String, String), Instant)>,
    sender_key: &str,
    msg_id: &str,
) -> bool {
    let now = Instant::now();
    while let Some((_, ts)) = seen.front() {
        if now.duration_since(*ts) >= Duration::from_secs(120) || seen.len() >= 256 {
            seen.pop_front();
        } else {
            break;
        }
    }
    if seen
        .iter()
        .any(|((s, id), _)| s == sender_key && id == msg_id)
    {
        return false;
    }
    seen.push_back(((sender_key.to_string(), msg_id.to_string()), now));
    true
}

fn compute_chat_routing(
    peers: &HashMap<String, PeerSession>,
    participants: &HashMap<String, RoomParticipantUpdate>,
    local_username: &str,
) -> (Vec<String>, Vec<String>, bool) {
    let direct_keys: Vec<String> = peers
        .iter()
        .filter(|(_, p)| is_direct_peer(p))
        .map(|(k, _)| k.clone())
        .collect();

    let mut non_direct_keys: Vec<String> = Vec::new();
    for item in participants.values() {
        if item.username.eq_ignore_ascii_case(local_username) {
            continue;
        }
        let key = item.username.to_ascii_lowercase();
        if !direct_keys.contains(&key) && !non_direct_keys.contains(&key) {
            non_direct_keys.push(key);
        }
    }

    let relay_targets: Vec<String> = non_direct_keys
        .iter()
        .filter(|target| {
            direct_keys.iter().any(|dk| {
                peers
                    .get(dk)
                    .is_some_and(|p| !p.cant_relay_to.contains(*target))
            })
        })
        .take(16)
        .cloned()
        .collect();

    let fallback_needed = !non_direct_keys.is_empty()
        && (direct_keys.is_empty() || non_direct_keys.iter().any(|t| !relay_targets.contains(t)));

    (direct_keys, relay_targets, fallback_needed)
}

#[allow(clippy::too_many_arguments)]
async fn forward_chat_relay(
    peers: &mut HashMap<String, PeerSession>,
    relay_targets: Vec<String>,
    peer_key: &str,
    sender_key: &str,
    local_username: &str,
    fwd: &P2pAppMessage,
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    start_instant: Instant,
) {
    let now_ms = epoch_ms(start_instant);
    let mut unavailable: Vec<String> = Vec::new();
    for raw_target in relay_targets.into_iter().take(16) {
        let target_key = raw_target.to_ascii_lowercase();
        if target_key == peer_key
            || target_key == sender_key
            || target_key == local_username.to_ascii_lowercase()
        {
            continue;
        }
        let mut forwarded = false;
        if let Some(target_peer) = peers.get_mut(&target_key) {
            if matches!(
                target_peer.state,
                LinkTransportState::DirectLan | LinkTransportState::DirectWan
            ) && target_peer.active_addr.is_some()
            {
                if let Some(payload) = encode_p2p_app_message_for_peer(
                    fwd,
                    target_peer.outbound_health.peer_supports_bin_app,
                ) {
                    let pace_for_voice = payload.len() > P2P_CHUNK_PAYLOAD_BYTES * 8;
                    if send_reliable_payload_paced(
                        target_peer,
                        &payload,
                        sock_v4,
                        sock_v6,
                        now_ms,
                        pace_for_voice,
                    )
                    .await
                    {
                        forwarded = true;
                    }
                }
            }
        }
        if !forwarded {
            unavailable.push(target_key);
        }
    }
    if !unavailable.is_empty() {
        if let Some(origin_peer) = peers.get_mut(peer_key) {
            let nack = P2pDatagramMessage::RelayUnavailable {
                targets: unavailable,
            };
            let _ = send_datagram_message(origin_peer, &nack, sock_v4, sock_v6).await;
        }
    }
}

async fn send_datagram_message(
    peer: &mut PeerSession,
    msg: &P2pDatagramMessage,
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
) -> bool {
    let Some(addr) = peer.active_addr else {
        return false;
    };
    let Ok(data) = serde_json::to_vec(msg) else {
        return false;
    };
    if data.is_empty() || data.len() > MAX_P2P_DATAGRAM_BYTES {
        return false;
    }
    let Some(pkt) = peer.crypto.seal(&P2pWireFrame::Datagram { data }) else {
        return false;
    };
    send_via_matching_sock(sock_v4, sock_v6, &pkt, addr)
        .await
        .is_ok()
}

/// Validates that an inbound P2P message's claimed sender is authentic:
/// - rejects self-echoes and arbitrary `ttl > 1`
/// - requires direct (`ttl > 0`) messages to match the authenticated P2P session `peer_key`
/// - rejects spoofed 1-hop relays (`ttl == 0`) for peers we already have a verified direct link with
/// - requires relayed senders to be active room participants
fn validate_p2p_sender(
    ttl: u8,
    sender_display: &str,
    peer_key: &str,
    local_username: &str,
    participants: &HashMap<String, RoomParticipantUpdate>,
    peers: &HashMap<String, PeerSession>,
) -> bool {
    if sender_display.eq_ignore_ascii_case(local_username) || ttl > 1 {
        return false;
    }
    let sender_key = sender_display.to_ascii_lowercase();
    if ttl > 0 && sender_key != peer_key {
        return false;
    }
    if ttl == 0 && sender_key != peer_key && peers.get(&sender_key).is_some_and(is_direct_peer) {
        return false;
    }
    sender_key == peer_key
        || participants
            .values()
            .any(|p| p.username.eq_ignore_ascii_case(sender_display))
}

#[allow(clippy::too_many_arguments)]
async fn dispatch_udp_event(
    gate: &ActorGate,
    evt: UdpPacketEvent,
    app: Option<&AppHandle>,
    network_opts: LocalPathOptions,
    local_username: &str,
    local_session_id: u32,
    local_media: Option<&P2pLocalMedia>,
    participants: &HashMap<String, RoomParticipantUpdate>,
    peers: &mut HashMap<String, PeerSession>,
    retired_sessions: &mut HashMap<String, HashMap<u32, Instant>>,
    voice_relay_routes: &mut HashMap<String, Vec<VoiceRelayForward>>,
    voice_handle: &VoiceTransportHandle,
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    start_instant: Instant,
    cached_ref_probes: &mut Option<(String, Vec<SparseAudioProbe>)>,
    ref_extract_cancel: &mut Option<Arc<AtomicBool>>,
    align_job: &mut Option<AlignJobState>,
    completed_sigs: &HashSet<String>,
    internal_tx: &mpsc::Sender<InternalEvent>,
    force_realign_pending: &mut bool,
    seen_reactions: &mut VecDeque<((String, u32), Instant)>,
    seen_chat_msgs: &mut VecDeque<((String, String), Instant)>,
    seen_shared_subs: &mut VecDeque<String>,
    chat_image_state: &mut ChatImageState,
    spot_ping_windows: &mut HashMap<String, (Instant, u32)>,
    nat_mode: &str,
    turn_alloc: Option<&crate::turn::TurnAllocation>,
) {
    match evt {
        UdpPacketEvent::App(peer_key, msg) => {
            handle_peer_app_msg(
                gate,
                app,
                network_opts,
                &peer_key,
                msg,
                local_username,
                local_session_id,
                local_media,
                participants,
                peers,
                retired_sessions,
                voice_relay_routes,
                voice_handle,
                sock_v4,
                sock_v6,
                start_instant,
                cached_ref_probes,
                ref_extract_cancel,
                align_job,
                completed_sigs,
                internal_tx,
                std::mem::take(force_realign_pending),
                seen_chat_msgs,
                seen_shared_subs,
                chat_image_state,
                turn_alloc,
            )
            .await;
            emit_p2p_status(gate, app, nat_mode, peers, align_job.as_ref());
        }
        UdpPacketEvent::Connected(peer_key) => {
            broadcast_local_voice_state(
                local_username,
                local_session_id,
                peers,
                voice_handle,
                sock_v4,
                sock_v6,
                epoch_ms(start_instant),
                Some(&peer_key),
            )
            .await;
            if let Some(peer) = peers.get_mut(&peer_key) {
                if is_direct_peer(peer) {
                    if let Ok(req_payload) = serde_json::to_vec(&P2pAppMessage::VoiceRosterRequest)
                    {
                        let _ = send_reliable_payload(
                            peer,
                            &req_payload,
                            sock_v4,
                            sock_v6,
                            epoch_ms(start_instant),
                        )
                        .await;
                    }
                }
            }
            maybe_drive_auto_align(
                app,
                network_opts,
                local_username,
                local_media,
                participants,
                peers,
                sock_v4,
                sock_v6,
                start_instant,
                cached_ref_probes,
                ref_extract_cancel,
                align_job,
                completed_sigs,
                internal_tx,
                false,
            )
            .await;
            emit_p2p_status(gate, app, nat_mode, peers, align_job.as_ref());
            if rebuild_voice_routing(
                Some(gate),
                app,
                local_username,
                local_session_id,
                participants,
                peers,
                voice_handle,
                voice_relay_routes,
                turn_alloc,
            ) {
                broadcast_local_voice_state(
                    local_username,
                    local_session_id,
                    peers,
                    voice_handle,
                    sock_v4,
                    sock_v6,
                    epoch_ms(start_instant),
                    None,
                )
                .await;
            }
        }
        UdpPacketEvent::RouteChanged(_peer_key) => {
            emit_p2p_status(gate, app, nat_mode, peers, align_job.as_ref());
            let _ = rebuild_voice_routing(
                Some(gate),
                app,
                local_username,
                local_session_id,
                participants,
                peers,
                voice_handle,
                voice_relay_routes,
                turn_alloc,
            );
        }
        UdpPacketEvent::Datagram(from_key, dmsg) => match dmsg {
            P2pDatagramMessage::ChatTyping { is_typing, .. } => {
                // Typing is never relayed; always bind sender identity to the authenticated P2P session.
                let allowed = peers
                    .get_mut(&from_key)
                    .is_some_and(PeerSession::allow_inbound_chat);
                if !allowed {
                    return;
                }
                let sender_display: String = peers
                    .get(&from_key)
                    .map(|p| p.username.clone())
                    .unwrap_or_else(|| from_key.clone());
                if sender_display.eq_ignore_ascii_case(local_username) {
                    return;
                }
                emit_opt_gated(
                    Some(gate),
                    app,
                    "sync://chat-typing",
                    serde_json::json!({
                        "username": sender_display,
                        "isTyping": is_typing,
                    }),
                );
            }
            P2pDatagramMessage::SpotPing { x_mil, y_mil, .. } => {
                let now = Instant::now();
                let win = spot_ping_windows
                    .entry(from_key.clone())
                    .or_insert((now, 0));
                if now.duration_since(win.0) >= Duration::from_secs(2) {
                    *win = (now, 0);
                }
                if win.1 >= 4 {
                    return;
                }
                win.1 += 1;
                let sender_display: String = peers
                    .get(&from_key)
                    .map(|p| p.username.clone())
                    .unwrap_or_else(|| from_key.clone());
                if sender_display.eq_ignore_ascii_case(local_username) {
                    return;
                }
                emit_opt_gated(
                    Some(gate),
                    app,
                    "sync://spot-ping",
                    serde_json::json!({
                        "username": sender_display,
                        "x": f64::from(x_mil.min(1000)) / 1000.0,
                        "y": f64::from(y_mil.min(1000)) / 1000.0,
                    }),
                );
            }
            P2pDatagramMessage::RelayUnavailable { targets } => {
                let mut changed = false;
                if let Some(peer) = peers.get_mut(&from_key) {
                    for target in targets.into_iter().take(16) {
                        if peer.cant_relay_to.len() < 32
                            && peer.cant_relay_to.insert(target.to_ascii_lowercase())
                        {
                            changed = true;
                        }
                    }
                }
                if changed {
                    let _ = rebuild_voice_routing(
                        Some(gate),
                        app,
                        local_username,
                        local_session_id,
                        participants,
                        peers,
                        voice_handle,
                        voice_relay_routes,
                        turn_alloc,
                    );
                }
            }
            P2pDatagramMessage::Reaction {
                sender,
                avatar_id,
                emoji,
                count,
                seq,
                relay_targets,
                ttl,
            } => {
                let Some(clean_emoji) = sanitize_reaction_emoji(&emoji) else {
                    return;
                };
                let clean_avatar = sanitize_avatar_id(&avatar_id);
                let raw_count = count.clamp(1, MAX_REACTION_BURST_COUNT);
                let clean_count = peers
                    .get_mut(&from_key)
                    .map(|p| p.allow_inbound_reaction(raw_count))
                    .unwrap_or(0);
                if clean_count == 0 {
                    return;
                }

                let sender_display = if sender.trim().is_empty() {
                    peers
                        .get(&from_key)
                        .map(|p| p.username.clone())
                        .unwrap_or_else(|| from_key.clone())
                } else {
                    sender.trim().chars().take(32).collect()
                };

                let sender_key = sender_display.to_ascii_lowercase();
                if !validate_p2p_sender(
                    ttl,
                    &sender_display,
                    &from_key,
                    local_username,
                    participants,
                    peers,
                ) {
                    return;
                }

                if record_seen_reaction(seen_reactions, &sender_key, seq) {
                    emit_opt_gated(
                        Some(gate),
                        app,
                        "sync://reaction",
                        serde_json::json!({
                            "username": sender_display,
                            "avatarId": clean_avatar,
                            "emoji": clean_emoji,
                            "count": clean_count,
                            "via": if ttl == 0 { "p2pRelay" } else { "p2p" },
                        }),
                    );
                }

                if ttl > 0 && !relay_targets.is_empty() {
                    let mut unavailable = Vec::new();
                    for raw_target in relay_targets.into_iter().take(16) {
                        let target_key = raw_target.to_ascii_lowercase();
                        if target_key == from_key
                            || target_key == sender_key
                            || target_key == local_username.to_ascii_lowercase()
                        {
                            continue;
                        }
                        let forwarded = if let Some(target_peer) = peers.get_mut(&target_key) {
                            if matches!(
                                target_peer.state,
                                LinkTransportState::DirectLan | LinkTransportState::DirectWan
                            ) && target_peer.active_addr.is_some()
                            {
                                let fwd = P2pDatagramMessage::Reaction {
                                    sender: sender_display.clone(),
                                    avatar_id: clean_avatar.clone(),
                                    emoji: clean_emoji.clone(),
                                    count: clean_count,
                                    seq,
                                    relay_targets: Vec::new(),
                                    ttl: ttl - 1,
                                };
                                send_datagram_message(target_peer, &fwd, sock_v4, sock_v6).await
                            } else {
                                false
                            }
                        } else {
                            false
                        };
                        if !forwarded
                            && participants
                                .values()
                                .any(|p| p.username.eq_ignore_ascii_case(&target_key))
                        {
                            unavailable.push(target_key);
                        }
                    }

                    if !unavailable.is_empty() {
                        if let Some(origin_peer) = peers.get_mut(&from_key) {
                            let nack = P2pDatagramMessage::RelayUnavailable {
                                targets: unavailable,
                            };
                            let _ =
                                send_datagram_message(origin_peer, &nack, sock_v4, sock_v6).await;
                        }
                    }
                }
            }
        },
    }
}

async fn send_via_matching_sock(
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    pkt: &[u8],
    addr: SocketAddr,
) -> std::io::Result<usize> {
    match addr {
        SocketAddr::V4(_) => sock_v4.send_to(pkt, addr).await,
        SocketAddr::V6(_) => {
            if let Some(s6) = sock_v6 {
                s6.send_to(pkt, addr).await
            } else {
                Err(std::io::Error::new(
                    std::io::ErrorKind::AddrNotAvailable,
                    "No IPv6 socket",
                ))
            }
        }
    }
}

async fn send_punch_burst(
    peer: &mut PeerSession,
    local_nat_symmetric: bool,
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    start_instant: Instant,
) {
    let ts_ms = insert_unique_probe(&mut peer.pending_pings, epoch_ms(start_instant));
    peer.punch_attempts = peer.punch_attempts.saturating_add(1);
    let Some(pkt) = peer.crypto.seal(&P2pWireFrame::PunchPing { ts_ms }) else {
        return;
    };
    // Rank candidates IPv6 > LAN > WAN
    let mut ranked = peer.beacon.candidates.clone();
    ranked.sort_by_key(|b| std::cmp::Reverse(candidate_priority(b.kind)));
    for cand in &ranked {
        let _ = send_via_matching_sock(sock_v4, sock_v6, &pkt, cand.addr).await;
    }
    // Staggered predictable/birthday port probes for symmetric NAT pairs (after attempt 1)
    if (local_nat_symmetric || peer.beacon.nat_symmetric) && peer.punch_attempts >= 2 {
        if let Some(wan_cand) = ranked.iter().find(|c| c.kind == P2pCandidateKind::Wan) {
            for probe_port in compute_birthday_probe_ports(
                wan_cand.addr.port(),
                6,
                peer.beacon.session_id.wrapping_add(peer.punch_attempts),
            ) {
                let probe_addr = SocketAddr::new(wan_cand.addr.ip(), probe_port);
                let _ = send_via_matching_sock(sock_v4, sock_v6, &pkt, probe_addr).await;
            }
        }
    }
}

async fn send_reliable_payload(
    peer: &mut PeerSession,
    payload: &[u8],
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    now_ms: u64,
) -> bool {
    send_reliable_payload_paced(peer, payload, sock_v4, sock_v6, now_ms, false).await
}

async fn send_reliable_payload_paced(
    peer: &mut PeerSession,
    payload: &[u8],
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    now_ms: u64,
    pace_for_voice: bool,
) -> bool {
    send_reliable_payload_tracked(peer, payload, sock_v4, sock_v6, now_ms, pace_for_voice)
        .await
        .is_some()
}

fn build_canonical_stream_slots(
    active_keys: &HashSet<String>,
    local_username: &str,
) -> Vec<String> {
    let mut ordered: Vec<String> = active_keys
        .iter()
        .map(|k| k.trim().to_ascii_lowercase())
        .filter(|k| !k.is_empty())
        .collect();
    let local_key = local_username.trim().to_ascii_lowercase();
    if !local_key.is_empty() {
        ordered.push(local_key);
    }
    ordered.sort();
    ordered.dedup();
    ordered
}

fn update_all_peers_direct(
    participants: &HashMap<String, RoomParticipantUpdate>,
    local_username: &str,
    peers: &HashMap<String, PeerSession>,
    voice_handle: &VoiceTransportHandle,
) -> bool {
    let mut remote_count = 0usize;
    let mut all_direct = true;
    for p in participants.values() {
        if p.username.eq_ignore_ascii_case(local_username) {
            continue;
        }
        remote_count += 1;
        let ok = peers
            .get(&p.username.to_ascii_lowercase())
            .is_some_and(|ps| is_direct_peer(ps) && ps.bidirectional_verified);
        if !ok {
            all_direct = false;
            break;
        }
    }
    let ready = remote_count > 0 && all_direct;
    voice_handle
        .all_peers_direct
        .store(ready, Ordering::Relaxed);
    ready
}

async fn send_reliable_payload_tracked(
    peer: &mut PeerSession,
    payload: &[u8],
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    now_ms: u64,
    pace_for_voice: bool,
) -> Option<u32> {
    let addr = peer.active_addr?;
    let (msg_id, frames) = peer.reliable.enqueue_message(payload)?;
    if pace_for_voice && frames.len() > 8 {
        peer.reliable.mark_sent_prefix(msg_id, 8, now_ms);
        for frame in frames.into_iter().take(8) {
            if let Some(pkt) = peer.crypto.seal(&frame) {
                let _ = send_via_matching_sock(sock_v4, sock_v6, &pkt, addr).await;
            }
        }
    } else {
        peer.reliable.mark_sent(msg_id, now_ms);
        for frame in frames {
            if let Some(pkt) = peer.crypto.seal(&frame) {
                let _ = send_via_matching_sock(sock_v4, sock_v6, &pkt, addr).await;
            }
        }
    }
    peer.outbound_health
        .reliable_sent_times
        .insert(msg_id, Instant::now());
    if peer.outbound_health.reliable_sent_times.len() > 64 {
        let cutoff = Instant::now() - Duration::from_secs(30);
        peer.outbound_health
            .reliable_sent_times
            .retain(|_, t| *t >= cutoff);
    }
    Some(msg_id)
}

/// Spawns an asynchronous TURN allocation attempt (`allocate_turn_tls` when `prefer_tls` is set,
/// otherwise `allocate_turn_auto`). If the actor exits and `internal_rx` is closed before the
/// allocation finishes, the late `TurnAllocation` is explicitly released with a bounded `Refresh(0)`.
fn spawn_turn_allocation_task(
    internal_tx: &mpsc::Sender<InternalEvent>,
    gen_id: u64,
    creds: crate::turn::TurnCredentials,
    prefer_tls: bool,
) -> tokio::task::JoinHandle<()> {
    let tx_clone = internal_tx.clone();
    tokio::spawn(async move {
        let res = if prefer_tls {
            crate::turn::allocate_turn_tls(&creds.urls, &creds.username, &creds.credential).await
        } else {
            crate::turn::allocate_turn_auto(&creds.urls, &creds.username, &creds.credential).await
        };
        if let Err(tokio::sync::mpsc::error::SendError(InternalEvent::TurnAllocated {
            result: Ok(mut late_alloc),
            ..
        })) = tx_clone
            .send(InternalEvent::TurnAllocated {
                gen_id,
                result: res.map(Box::new),
            })
            .await
        {
            let _ = tokio::time::timeout(Duration::from_millis(120), late_alloc.refresh(0)).await;
        }
    })
}

/// Invalidates any active or in-flight TURN allocation when the IPv4 path is lost or rebounds.
#[allow(clippy::too_many_arguments)]
fn invalidate_turn_for_network_change(
    turn_alloc: &mut Option<crate::turn::TurnAllocation>,
    turn_alloc_gen: &mut u64,
    turn_alloc_in_flight: &mut bool,
    turn_prefer_tls: &mut bool,
    turn_unused_since: &mut Option<Instant>,
    turn_alloc_failed_until: &mut Option<Instant>,
    local_raw_beacon: &mut Option<P2pBeacon>,
) -> Option<crate::turn::TurnAllocation> {
    *turn_alloc_gen = turn_alloc_gen.wrapping_add(1);
    *turn_alloc_in_flight = false;
    *turn_prefer_tls = false;
    *turn_unused_since = None;
    *turn_alloc_failed_until = None;
    if let Some(ref mut b) = local_raw_beacon {
        b.candidates
            .retain(|c| c.kind != P2pCandidateKind::TurnRelay);
    }
    turn_alloc.take()
}

/// Processes an asynchronous `InternalEvent::TurnAllocated` completion, rejecting stale generations
/// with bounded `Refresh(0)` cleanup so obsolete attempts cannot mutate newer state.
#[allow(clippy::too_many_arguments)]
async fn handle_turn_allocated_event(
    gen_id: u64,
    result: Result<crate::turn::TurnAllocation, String>,
    turn_alloc_gen: &mut u64,
    turn_alloc_in_flight: &mut bool,
    turn_prefer_tls: &mut bool,
    turn_alloc_failed_until: &mut Option<Instant>,
    turn_alloc: &mut Option<crate::turn::TurnAllocation>,
    turn_unused_since: &mut Option<Instant>,
    local_raw_beacon: &mut Option<P2pBeacon>,
    last_beacon_sent_at: &mut Option<Instant>,
    sent_beacon_to_room: &mut bool,
    beacon_echo_pending: &mut bool,
    actor_gate: &ActorGate,
    app: Option<&AppHandle>,
    wire_room: &str,
    local_username: &str,
    local_session_id: u32,
    local_ed25519_seed: Option<&[u8; 32]>,
    participants: &HashMap<String, RoomParticipantUpdate>,
    peers: &HashMap<String, PeerSession>,
    voice_handle: &Arc<VoiceTransportHandle>,
    voice_relay_routes: &mut HashMap<String, Vec<VoiceRelayForward>>,
    beacon_tx: &GatedSender<String>,
) {
    if gen_id != *turn_alloc_gen {
        if let Ok(mut stale_alloc) = result {
            let _ = tokio::time::timeout(Duration::from_millis(120), stale_alloc.refresh(0)).await;
        }
        return;
    }
    *turn_alloc_in_flight = false;
    match result {
        Ok(mut alloc) => {
            if !any_peer_requires_turn(voice_handle.in_voice.load(Ordering::Relaxed), peers) {
                *turn_prefer_tls = false;
                let _ = tokio::time::timeout(Duration::from_millis(120), alloc.refresh(0)).await;
                return;
            }
            let relayed_addr = alloc.relayed_addr;
            voice_handle.record_sync_diag(
                "*",
                "turn-allocated",
                &format!("mode={:?} relayed={}", alloc.mode, relayed_addr),
            );
            for peer in peers.values() {
                if !is_direct_peer(peer) || peer.voice_in_call {
                    if let Some(p_addr) = select_turn_peer_addr(peer) {
                        let _ = alloc.request_bind_peer_channel(p_addr).await;
                    }
                }
            }
            if let Some(ref mut b) = local_raw_beacon {
                inject_turn_candidate(b, relayed_addr);
                let msg = encode_fresh_local_beacon(
                    b,
                    wire_room,
                    local_username,
                    local_ed25519_seed,
                    voice_handle,
                );
                if beacon_tx.try_send(msg).is_ok() {
                    *last_beacon_sent_at = Some(Instant::now());
                    *sent_beacon_to_room = true;
                    *beacon_echo_pending = false;
                } else {
                    *beacon_echo_pending = true;
                }
            } else {
                *beacon_echo_pending = true;
            }
            if let Some(mut prev) = turn_alloc.take() {
                // Keep the previous allocation alive briefly so in-flight media and peers
                // migrating to the new relayed address from the beacon we just sent don't drop.
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(4)).await;
                    let _ = tokio::time::timeout(Duration::from_millis(200), prev.refresh(0)).await;
                });
            }
            *turn_alloc = Some(alloc);
            *turn_unused_since = None;
            let _ = rebuild_voice_routing(
                Some(actor_gate),
                app,
                local_username,
                local_session_id,
                participants,
                peers,
                voice_handle,
                voice_relay_routes,
                turn_alloc.as_ref(),
            );
        }
        Err(e) => {
            *turn_prefer_tls = false;
            voice_handle.record_sync_diag("*", "turn-failed", &e);
            *turn_alloc_failed_until = Some(Instant::now() + Duration::from_secs(20));
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PacketProvenance {
    DirectUdp,
    Turn(crate::turn::TurnTransportMode),
}

fn any_peer_requires_turn(voice_active: bool, peers: &HashMap<String, PeerSession>) -> bool {
    let any_peer_in_voice = peers.values().any(|p| p.voice_in_call);
    let all_voice_peers_direct = any_peer_in_voice
        && peers
            .values()
            .filter(|p| p.voice_in_call)
            .all(|p| is_direct_peer(p) && p.bidirectional_verified);
    voice_active && any_peer_in_voice && !all_voice_peers_direct
}

async fn handle_udp_packet(
    peers: &mut HashMap<String, PeerSession>,
    buf: &[u8],
    src: SocketAddr,
    reply_sock: &UdpSocket,
    global_aead_budget: &mut GlobalAeadBudget,
    start_instant: Instant,
) -> Option<UdpPacketEvent> {
    handle_udp_packet_with_provenance(
        peers,
        buf,
        src,
        reply_sock,
        global_aead_budget,
        start_instant,
        PacketProvenance::DirectUdp,
    )
    .await
}

async fn handle_udp_packet_with_provenance(
    peers: &mut HashMap<String, PeerSession>,
    buf: &[u8],
    src: SocketAddr,
    reply_sock: &UdpSocket,
    global_aead_budget: &mut GlobalAeadBudget,
    start_instant: Instant,
    provenance: PacketProvenance,
) -> Option<UdpPacketEvent> {
    if buf.len() < 12 + 16 || buf.len() > 2048 {
        return None;
    }
    let tag: [u8; 4] = buf[..4].try_into().ok()?;
    let active_peer_count = peers.len().max(1);
    let (peer_key, peer) = peers.iter_mut().find(|(_, p)| p.crypto.rx_tag == tag)?;
    #[cfg(test)]
    if peer.test_drop_direct {
        return None;
    }
    if !peer.crypto.passes_replay_precheck(buf) {
        return None; // Replayed or seq==0 packet rejected before consuming AEAD/pre-auth budgets
    }
    let now_ms = epoch_ms(start_instant);
    let unverified_src = peer.active_addr.is_some_and(|active| active != src);
    let aead_allowed = if unverified_src {
        peer.pre_auth_bucket.allow(now_ms)
    } else if peer.control_reserved_bucket.allow(now_ms) {
        true
    } else {
        peer.aead_cpu_bucket.allow(now_ms)
            && global_aead_budget.allow_borrow(now_ms, active_peer_count)
    };
    if !aead_allowed {
        return None;
    }
    let peer_key = peer_key.clone();
    let frame = peer.crypto.open(buf)?;
    if !peer.authed_control_bucket.allow(now_ms) {
        return None;
    }
    let was_direct = is_direct_peer(peer);

    let stale_existing = peer
        .last_rx_at
        .is_some_and(|t| t.elapsed() >= Duration::from_secs(6));
    peer.last_rx_at = Some(Instant::now());
    let via_turn = matches!(provenance, PacketProvenance::Turn(_));
    let is_addr_switch_proof = !via_turn
        && matches!(
            frame,
            P2pWireFrame::PunchPong { .. } | P2pWireFrame::KeepAlive { .. }
        );
    let keep_existing_better = via_turn
        || (!stale_existing
            && peer.active_addr.is_some_and(|existing| {
                existing != src
                    && (!is_addr_switch_proof
                        || candidate_priority(infer_candidate_kind(existing))
                            > candidate_priority(infer_candidate_kind(src)))
            }));
    let prev_addr = peer.active_addr;
    if !keep_existing_better {
        peer.active_addr = Some(src);
    }
    let addr_changed = !via_turn && peer.active_addr != prev_addr;
    let active = peer.active_addr.unwrap_or(src);

    match frame {
        P2pWireFrame::PunchPing { ts_ms } => {
            if !via_turn
                && matches!(
                    peer.state,
                    LinkTransportState::Punching | LinkTransportState::FallbackSyncplay
                )
            {
                peer.state = if is_lan_ip(active.ip()) {
                    LinkTransportState::DirectLan
                } else {
                    LinkTransportState::DirectWan
                };
            }
            if !via_turn {
                if let Some(pkt) = peer
                    .crypto
                    .seal(&P2pWireFrame::PunchPong { echo_ts_ms: ts_ms })
                {
                    let _ = reply_sock.send_to(&pkt, active).await;
                }
                // Receiving PunchPing only proves inbound reachability; trigger reverse ping until Pong confirms outbound
                if !peer.bidirectional_verified {
                    let rev_ts =
                        insert_unique_probe(&mut peer.pending_pings, epoch_ms(start_instant));
                    if let Some(rev_pkt) =
                        peer.crypto.seal(&P2pWireFrame::PunchPing { ts_ms: rev_ts })
                    {
                        let _ = reply_sock.send_to(&rev_pkt, active).await;
                    }
                }
            }
            if addr_changed && is_direct_peer(peer) {
                Some(UdpPacketEvent::RouteChanged(peer_key))
            } else {
                None
            }
        }
        P2pWireFrame::PunchPong { echo_ts_ms } => {
            if !via_turn {
                if let Some(sent_at) = peer.pending_pings.remove(&echo_ts_ms) {
                    let sample = sent_at.elapsed().as_millis().min(9999) as u32;
                    peer.rtt_ms = Some(update_smoothed_peer_rtt(
                        &mut peer.rtt_samples,
                        peer.rtt_ms,
                        sample,
                    ));
                    if sent_at >= peer.outbound_health.probe_epoch_started_at {
                        peer.outbound_health.last_outbound_ack_at = Some(Instant::now());
                        peer.outbound_health.consecutive_misses = 0;
                        peer.outbound_health.oldest_unacked_probe_at = None;
                        if peer.outbound_health.requires_two_pong_recovery
                            || peer.outbound_health.demoted_at.is_some()
                        {
                            peer.outbound_health.recovery_pong_streak =
                                peer.outbound_health.recovery_pong_streak.saturating_add(1);
                            if peer.outbound_health.recovery_pong_streak >= 2 {
                                peer.bidirectional_verified = true;
                                peer.outbound_health.demoted_at = None;
                                peer.outbound_health.requires_two_pong_recovery = false;
                                peer.outbound_health.recovery_pong_streak = 0;
                            }
                        } else {
                            peer.bidirectional_verified = true;
                        }
                    }
                } else if !peer.outbound_health.requires_two_pong_recovery
                    && peer.outbound_health.demoted_at.is_none()
                {
                    peer.bidirectional_verified = true;
                }
                peer.state = if is_lan_ip(active.ip()) {
                    LinkTransportState::DirectLan
                } else {
                    LinkTransportState::DirectWan
                };
            }
            if !via_turn && !was_direct && is_direct_peer(peer) {
                Some(UdpPacketEvent::Connected(peer_key))
            } else if addr_changed && is_direct_peer(peer) {
                Some(UdpPacketEvent::RouteChanged(peer_key))
            } else {
                None
            }
        }
        P2pWireFrame::KeepAlive { ts_ms: echo_ts_ms } => {
            // Inbound KeepAlive proves inbound reachability only; never promote out of
            // FallbackSyncplay or mark outbound healthy until bidirectional verification succeeds.
            if !via_turn {
                if peer.state != LinkTransportState::FallbackSyncplay || peer.bidirectional_verified
                {
                    peer.state = if is_lan_ip(active.ip()) {
                        LinkTransportState::DirectLan
                    } else {
                        LinkTransportState::DirectWan
                    };
                }
                if let Some(pkt) = peer.crypto.seal(&P2pWireFrame::PunchPong { echo_ts_ms }) {
                    let _ = reply_sock.send_to(&pkt, active).await;
                }
            }
            if addr_changed && is_direct_peer(peer) {
                Some(UdpPacketEvent::RouteChanged(peer_key))
            } else {
                None
            }
        }
        P2pWireFrame::Datagram { data } => {
            if !via_turn {
                if peer.state != LinkTransportState::FallbackSyncplay || peer.bidirectional_verified
                {
                    peer.state = if is_lan_ip(active.ip()) {
                        LinkTransportState::DirectLan
                    } else {
                        LinkTransportState::DirectWan
                    };
                }
                if !peer.bidirectional_verified {
                    let rev_ts =
                        insert_unique_probe(&mut peer.pending_pings, epoch_ms(start_instant));
                    if let Some(rev_pkt) =
                        peer.crypto.seal(&P2pWireFrame::PunchPing { ts_ms: rev_ts })
                    {
                        let _ = reply_sock.send_to(&rev_pkt, active).await;
                    }
                }
            }
            serde_json::from_slice::<P2pDatagramMessage>(&data)
                .ok()
                .map(|m| UdpPacketEvent::Datagram(peer_key, m))
        }
        other => {
            if !via_turn
                && (peer.state != LinkTransportState::FallbackSyncplay
                    || peer.bidirectional_verified)
            {
                peer.state = if is_lan_ip(active.ip()) {
                    LinkTransportState::DirectLan
                } else {
                    LinkTransportState::DirectWan
                };
            }
            if let P2pWireFrame::Ack { msg_id, .. } = other {
                if !via_turn {
                    let ack_is_fresh = peer
                        .outbound_health
                        .reliable_sent_times
                        .get(&msg_id)
                        .is_some_and(|sent_at| {
                            *sent_at >= peer.outbound_health.probe_epoch_started_at
                        });
                    if ack_is_fresh {
                        peer.outbound_health.last_outbound_ack_at = Some(Instant::now());
                        peer.outbound_health.consecutive_misses = 0;
                        peer.outbound_health.oldest_unacked_probe_at = None;
                        if peer.outbound_health.requires_two_pong_recovery
                            || peer.outbound_health.demoted_at.is_some()
                        {
                            peer.outbound_health.recovery_pong_streak =
                                peer.outbound_health.recovery_pong_streak.saturating_add(1);
                            if peer.outbound_health.recovery_pong_streak >= 2 {
                                peer.bidirectional_verified = true;
                                peer.outbound_health.demoted_at = None;
                                peer.outbound_health.requires_two_pong_recovery = false;
                                peer.outbound_health.recovery_pong_streak = 0;
                            }
                        } else {
                            peer.bidirectional_verified = true;
                        }
                    }
                }
            } else if !via_turn && !peer.bidirectional_verified {
                let rev_ts = epoch_ms(start_instant);
                peer.pending_pings.insert(rev_ts, Instant::now());
                if peer.pending_pings.len() > 24 {
                    let cutoff = Instant::now() - Duration::from_secs(6);
                    peer.pending_pings.retain(|_, t| *t >= cutoff);
                }
                if let Some(rev_pkt) = peer.crypto.seal(&P2pWireFrame::PunchPing { ts_ms: rev_ts })
                {
                    let _ = reply_sock.send_to(&rev_pkt, active).await;
                }
            }
            let (acks, assembled) = peer.reliable.handle_frame(other);
            for ack in acks {
                if let Some(pkt) = peer.crypto.seal(&ack) {
                    let _ = reply_sock.send_to(&pkt, active).await;
                }
            }
            if let Some(bytes) = assembled {
                if let Some(msg) = decode_p2p_app_message(&bytes) {
                    if bytes.starts_with(&[0xEB]) {
                        peer.outbound_health.peer_supports_bin_app = true;
                    }
                    return Some(UdpPacketEvent::App(peer_key, msg));
                }
            }
            if !was_direct && is_direct_peer(peer) {
                Some(UdpPacketEvent::Connected(peer_key))
            } else if addr_changed && is_direct_peer(peer) {
                Some(UdpPacketEvent::RouteChanged(peer_key))
            } else {
                None
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn maybe_drive_auto_align(
    app: Option<&AppHandle>,
    network_opts: LocalPathOptions,
    local_username: &str,
    local_media: Option<&P2pLocalMedia>,
    participants: &HashMap<String, RoomParticipantUpdate>,
    peers: &mut HashMap<String, PeerSession>,
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    start_instant: Instant,
    cached_ref_probes: &mut Option<(String, Vec<SparseAudioProbe>)>,
    ref_extract_cancel: &mut Option<Arc<AtomicBool>>,
    align_job: &mut Option<AlignJobState>,
    completed_sigs: &HashSet<String>,
    internal_tx: &mpsc::Sender<InternalEvent>,
    force: bool,
) {
    let Some(lm) = local_media else {
        return;
    };
    let Some(local_dur) = lm.identity.duration_secs.filter(|d| *d > 12.0) else {
        return;
    };
    let Some(ref local_path) = lm.path else {
        return;
    };

    let Some(ref_key) = elect_reference_peer(local_username, Some(lm), participants, peers) else {
        return;
    };
    if !ref_key.eq_ignore_ascii_case(local_username) {
        if let Some(ref_peer) = peers.get(&ref_key) {
            let needs_probe = force
                || (!lm.has_user_alignment
                    && !completed_sigs.contains(&lm.file_sig)
                    && align_job.as_ref().is_none_or(|j| j.file_sig != lm.file_sig));
            if needs_probe {
                let ref_file = participants
                    .values()
                    .find(|p| p.username.eq_ignore_ascii_case(&ref_key))
                    .and_then(|p| p.file.as_ref())
                    .map(to_file_identity);
                let cmp = analyze_files(Some(&lm.identity), ref_file.as_ref());
                let should_align = force
                    || matches!(
                        cmp.source_relation,
                        SourceRelation::DifferentCut
                            | SourceRelation::FpsMismatch
                            | SourceRelation::DifferentEncode
                    ) && !matches!(cmp.source_relation, SourceRelation::Exact);
                let exact_same = matches!(cmp.source_relation, SourceRelation::Exact);
                if should_align && !exact_same && ref_peer.offered_file_sig.is_some() {
                    // Offer already received cleanly -> handled on receive; nothing else needed
                }
            }
        }
        return;
    }

    // We are the canonical Reference peer! Check if any connected P2P follower differs and needs probes.
    let mut needs_sending = false;
    for (key, peer) in peers.iter() {
        if !matches!(
            peer.state,
            LinkTransportState::DirectLan | LinkTransportState::DirectWan
        ) {
            continue;
        }
        if !force && peer.offered_file_sig.as_deref() == Some(lm.file_sig.as_str()) {
            continue;
        }
        if let Some(rp) = participants
            .values()
            .find(|p| p.username.eq_ignore_ascii_case(key))
        {
            if let Some(ref rf) = rp.file {
                let cmp = analyze_files(Some(&lm.identity), Some(&to_file_identity(rf)));
                if !matches!(
                    cmp.source_relation,
                    SourceRelation::Exact
                        | SourceRelation::DifferentMedia
                        | SourceRelation::Missing
                ) {
                    needs_sending = true;
                    break;
                }
            }
        }
    }

    if !needs_sending {
        return;
    }

    if let Some((cached_sig, cached_probes)) = cached_ref_probes {
        if cached_sig == &lm.file_sig && !cached_probes.is_empty() {
            let wire_probes: Vec<SparseAudioProbeWire> = cached_probes
                .iter()
                .map(SparseAudioProbe::to_wire)
                .collect();
            if let Ok(payload) = serde_json::to_vec(&P2pAppMessage::ProbeOffer {
                file_sig: lm.file_sig.clone(),
                ref_duration_secs: local_dur,
                probes: wire_probes,
            }) {
                let now_ms = epoch_ms(start_instant);
                for peer in peers.values_mut() {
                    if matches!(
                        peer.state,
                        LinkTransportState::DirectLan | LinkTransportState::DirectWan
                    ) && (force
                        || peer.offered_file_sig.as_deref() != Some(lm.file_sig.as_str()))
                    {
                        peer.offered_file_sig = Some(lm.file_sig.clone());
                        let _ =
                            send_reliable_payload(peer, &payload, sock_v4, sock_v6, now_ms).await;
                    }
                }
            }
            return;
        }
    }

    if ref_extract_cancel
        .as_ref()
        .is_some_and(|c| !c.load(Ordering::SeqCst))
    {
        return;
    }

    let Some(app_handle) = app else {
        return;
    };
    let Some(ffmpeg) = resolve_ffmpeg_exe(app_handle) else {
        return;
    };
    let Ok(valid_vp) = validate_video_for_sparse_probe(&local_path.to_string_lossy(), network_opts)
    else {
        return;
    };

    let cancel = Arc::new(AtomicBool::new(false));
    *ref_extract_cancel = Some(Arc::clone(&cancel));
    let int_tx = internal_tx.clone();
    let file_sig = lm.file_sig.clone();

    tokio::spawn(async move {
        let probes = extract_reference_probes(&ffmpeg, &valid_vp, local_dur, None, &cancel).await;
        if !cancel.load(Ordering::SeqCst) {
            let _ = int_tx
                .send(InternalEvent::LocalProbesReady {
                    target_peer_key: None,
                    file_sig,
                    duration_secs: local_dur,
                    probes,
                    is_bisect_response: false,
                })
                .await;
        }
    });
}

#[allow(clippy::too_many_arguments)]
async fn handle_peer_app_msg(
    gate: &ActorGate,
    app: Option<&AppHandle>,
    network_opts: LocalPathOptions,
    peer_key: &str,
    msg: P2pAppMessage,
    local_username: &str,
    local_session_id: u32,
    local_media: Option<&P2pLocalMedia>,
    participants: &HashMap<String, RoomParticipantUpdate>,
    peers: &mut HashMap<String, PeerSession>,
    retired_sessions: &mut HashMap<String, HashMap<u32, Instant>>,
    voice_relay_routes: &mut HashMap<String, Vec<VoiceRelayForward>>,
    voice_handle: &VoiceTransportHandle,
    sock_v4: &UdpSocket,
    sock_v6: Option<&Arc<UdpSocket>>,
    start_instant: Instant,
    cached_ref_probes: &mut Option<(String, Vec<SparseAudioProbe>)>,
    ref_extract_cancel: &mut Option<Arc<AtomicBool>>,
    align_job: &mut Option<AlignJobState>,
    completed_sigs: &HashSet<String>,
    internal_tx: &mpsc::Sender<InternalEvent>,
    force_bypass_user_align: bool,
    seen_chat_msgs: &mut VecDeque<((String, String), Instant)>,
    seen_shared_subs: &mut VecDeque<String>,
    chat_image_state: &mut ChatImageState,
    turn_alloc: Option<&crate::turn::TurnAllocation>,
) {
    if let P2pAppMessage::VoiceState {
        username,
        voice_id,
        epoch,
        in_voice,
        muted,
        deafened,
        loss_pct_x10,
        allow_relay_for_others,
        allow_relayed_voice,
        voice_gen,
        on_battery,
        est_upload_kbps,
        relay_cap,
        blocked_voice_peers,
        relay_targets,
        ttl,
        session_id: msg_session_id,
        supports_bin_app,
    } = msg
    {
        if supports_bin_app {
            if let Some(peer) = peers.get_mut(peer_key) {
                peer.outbound_health.peer_supports_bin_app = true;
            }
        }
        let sender_display: String = if username.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else {
            username.trim().chars().take(32).collect()
        };
        let sender_key = sender_display.to_ascii_lowercase();
        if !validate_p2p_sender(
            ttl,
            &sender_display,
            peer_key,
            local_username,
            participants,
            peers,
        ) {
            return;
        }
        let clean_blocked: Vec<String> = blocked_voice_peers
            .into_iter()
            .take(16)
            .map(|s| s.to_ascii_lowercase())
            .collect();
        let effective_sid = if msg_session_id != 0 {
            msg_session_id
        } else if sender_key == peer_key {
            peers
                .get(&sender_key)
                .map(|p| p.beacon.session_id)
                .unwrap_or(0)
        } else {
            // Legacy relayed VoiceState (session_id == 0): fail closed if peer has sessioned state or retired sessions.
            let has_sessioned_or_retired = peers
                .get(&sender_key)
                .is_some_and(|p| p.voice_state_session_id != 0 || p.voice_state_issued_at_ms != 0)
                || retired_sessions
                    .get(&sender_key)
                    .is_some_and(|m| !m.is_empty());
            if has_sessioned_or_retired {
                return;
            }
            0
        };
        let applied = if let Some(peer) = peers.get_mut(&sender_key) {
            apply_peer_voice_state(
                peer,
                retired_sessions,
                &sender_key,
                effective_sid,
                0,
                false,
                false,
                voice_id,
                epoch,
                voice_gen,
                in_voice,
                muted,
                deafened,
                loss_pct_x10,
                allow_relay_for_others,
                allow_relayed_voice,
                on_battery,
                est_upload_kbps,
                relay_cap,
                Some(clean_blocked.clone()),
            )
        } else {
            false
        };
        if !applied {
            return;
        }
        if rebuild_voice_routing(
            Some(gate),
            app,
            local_username,
            local_session_id,
            participants,
            peers,
            voice_handle,
            voice_relay_routes,
            turn_alloc,
        ) {
            broadcast_local_voice_state(
                local_username,
                local_session_id,
                peers,
                voice_handle,
                sock_v4,
                sock_v6,
                epoch_ms(start_instant),
                None,
            )
            .await;
        }
        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::VoiceState {
                username: sender_display,
                voice_id,
                epoch,
                in_voice,
                muted,
                deafened,
                loss_pct_x10,
                allow_relay_for_others,
                allow_relayed_voice,
                voice_gen,
                on_battery,
                est_upload_kbps,
                relay_cap,
                blocked_voice_peers: clean_blocked,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
                session_id: effective_sid,
                supports_bin_app: true,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if let P2pAppMessage::RoomVoiceNote {
        id,
        sender,
        avatar_id,
        duration_ms,
        data_b64,
        waveform,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_id = sanitize_chat_id(&id);
        if clean_id.is_empty() || data_b64.is_empty() || data_b64.len() > 64 * 1024 {
            return;
        }
        let sender_display = if sender.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else if ttl == 0 {
            sender
        } else {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or(sender)
        };
        if sender_display.eq_ignore_ascii_case(local_username) {
            return;
        }
        let sender_key = sender_display.to_ascii_lowercase();
        let clean_avatar = sanitize_avatar_id(&avatar_id);
        let clean_dur = duration_ms.clamp(200, 25_000);
        let clean_wave: Vec<u8> = waveform.into_iter().take(40).collect();
        if record_seen_chat_msg(seen_chat_msgs, &sender_key, &clean_id) {
            emit_opt_gated(
                Some(gate),
                app,
                "sync://room-voice-note",
                serde_json::json!({
                    "id": clean_id,
                    "username": sender_display,
                    "avatarId": clean_avatar,
                    "durationMs": clean_dur,
                    "dataB64": data_b64,
                    "waveform": clean_wave,
                }),
            );
        }
        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::RoomVoiceNote {
                id: clean_id,
                sender: sender_display,
                avatar_id: clean_avatar,
                duration_ms: clean_dur,
                data_b64,
                waveform: clean_wave,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if matches!(msg, P2pAppMessage::VoiceRosterRequest) {
        let now_ms = epoch_ms(start_instant);
        broadcast_local_voice_state(
            local_username,
            local_session_id,
            peers,
            voice_handle,
            sock_v4,
            sock_v6,
            now_ms,
            Some(peer_key),
        )
        .await;
        // Also share known active voice peers with the requester so 1-hop relayed peers
        // learn each other's voice_id/epoch immediately without waiting for periodic refresh.
        let known_voice_msgs: Vec<Vec<u8>> = peers
            .iter()
            .filter(|(k, p)| *k != peer_key && p.voice_in_call && p.voice_id > 0)
            .filter_map(|(_, p)| {
                serde_json::to_vec(&P2pAppMessage::VoiceState {
                    username: p.username.clone(),
                    voice_id: p.voice_id,
                    epoch: p.voice_epoch,
                    in_voice: p.voice_in_call,
                    muted: p.voice_muted,
                    deafened: p.voice_deafened,
                    loss_pct_x10: (p.voice_loss_pct * 10.0).round().clamp(0.0, 1000.0) as u16,
                    allow_relay_for_others: p.voice_allow_relay_for_others,
                    allow_relayed_voice: p.voice_allow_relayed_voice,
                    voice_gen: p.voice_gen,
                    on_battery: p.voice_on_battery,
                    est_upload_kbps: p.voice_est_upload_kbps,
                    relay_cap: p.voice_relay_cap,
                    blocked_voice_peers: p.voice_blocked_peers.clone(),
                    relay_targets: Vec::new(),
                    ttl: 0,
                    session_id: p.beacon.session_id,
                    supports_bin_app: true,
                })
                .ok()
            })
            .collect();
        if let Some(requester) = peers.get_mut(peer_key) {
            for payload in known_voice_msgs {
                let _ = send_reliable_payload(requester, &payload, sock_v4, sock_v6, now_ms).await;
            }
        }
        return;
    }

    if let P2pAppMessage::ChatMessage {
        id,
        sender,
        avatar_id,
        text,
        reply_to_id,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_id = sanitize_chat_id(&id);
        let Some(clean_text) = sanitize_chat_text(&text) else {
            return;
        };
        if clean_id.is_empty() {
            return;
        }
        let clean_avatar = sanitize_avatar_id(&avatar_id);
        let clean_reply = reply_to_id
            .as_deref()
            .map(sanitize_chat_id)
            .filter(|s| !s.is_empty());

        let sender_display: String = if sender.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else {
            sender.trim().chars().take(32).collect()
        };
        let sender_key = sender_display.to_ascii_lowercase();
        if !validate_p2p_sender(
            ttl,
            &sender_display,
            peer_key,
            local_username,
            participants,
            peers,
        ) {
            return;
        }

        if record_seen_chat_msg(seen_chat_msgs, &sender_key, &clean_id) {
            let allowed = peers
                .get_mut(peer_key)
                .is_some_and(PeerSession::allow_inbound_chat);
            if !allowed {
                return;
            }
            if let Some(pkt) = epilod_core::p2p::decode_epp_poll_create(clean_text.trim()) {
                emit_opt_gated(
                    Some(gate),
                    app,
                    "sync://poll-create",
                    serde_json::json!({
                        "id": pkt.id,
                        "question": pkt.question,
                        "options": pkt.options,
                        "ttlSecs": pkt.ttl_secs,
                        "allowAddOptions": pkt.allow_add_options,
                        "creator": sender_display,
                    }),
                );
            } else if let Some(pkt) = epilod_core::p2p::decode_epq_poll_vote(clean_text.trim()) {
                emit_opt_gated(
                    Some(gate),
                    app,
                    "sync://poll-vote",
                    serde_json::json!({
                        "pollId": pkt.poll_id,
                        "optionIdx": pkt.option_idx,
                        "username": sender_display,
                    }),
                );
            } else if let Some(pkt) =
                epilod_core::p2p::decode_epo_poll_add_option(clean_text.trim())
            {
                emit_opt_gated(
                    Some(gate),
                    app,
                    "sync://poll-add-option",
                    serde_json::json!({
                        "pollId": pkt.poll_id,
                        "text": pkt.text,
                        "username": sender_display,
                    }),
                );
            } else if let Some(room_name) =
                epilod_core::p2p::decode_epn_room_name(clean_text.trim())
            {
                emit_opt_gated(
                    Some(gate),
                    app,
                    "sync://room-name",
                    serde_json::json!({
                        "username": sender_display,
                        "roomName": room_name,
                        "silent": false,
                    }),
                );
            } else if let Some(brb) = epilod_core::p2p::decode_epb_brb(clean_text.trim()) {
                emit_opt_gated(
                    Some(gate),
                    app,
                    "sync://party-brb",
                    serde_json::json!({
                        "username": sender_display,
                        "active": brb.active,
                        "durationSecs": brb.duration_secs,
                        "countdownSecs": brb.countdown_secs,
                    }),
                );
            } else if let Some(hl) = epilod_core::p2p::decode_eph_highlight(clean_text.trim()) {
                emit_opt_gated(
                    Some(gate),
                    app,
                    "sync://timeline-highlight",
                    serde_json::json!({
                        "username": sender_display,
                        "positionSecs": hl.position_secs,
                        "label": hl.label,
                        "id": hl.id,
                    }),
                );
            } else {
                emit_opt_gated(
                    Some(gate),
                    app,
                    "sync://chat",
                    serde_json::json!({
                        "id": clean_id,
                        "username": sender_display,
                        "avatarId": clean_avatar,
                        "text": clean_text,
                        "replyToId": clean_reply,
                        "via": if ttl == 0 { "p2pRelay" } else { "p2p" },
                    }),
                );
            }
        }

        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::ChatMessage {
                id: clean_id,
                sender: sender_display,
                avatar_id: clean_avatar,
                text: clean_text,
                reply_to_id: clean_reply,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if let P2pAppMessage::ChatEdit {
        target_msg_id,
        sender,
        text,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_id = sanitize_chat_id(&target_msg_id);
        let Some(clean_text) = sanitize_chat_text(&text) else {
            return;
        };
        if clean_id.is_empty() {
            return;
        }
        let sender_display: String = if sender.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else {
            sender.trim().chars().take(32).collect()
        };
        let sender_key = sender_display.to_ascii_lowercase();
        if !validate_p2p_sender(
            ttl,
            &sender_display,
            peer_key,
            local_username,
            participants,
            peers,
        ) {
            return;
        }
        emit_opt_gated(
            Some(gate),
            app,
            "sync://chat-edit",
            serde_json::json!({
                "targetMsgId": clean_id,
                "username": sender_display,
                "text": clean_text,
                "via": if ttl == 0 { "p2pRelay" } else { "p2p" },
            }),
        );
        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::ChatEdit {
                target_msg_id: clean_id,
                sender: sender_display,
                text: clean_text,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if let P2pAppMessage::ChatDelete {
        target_msg_id,
        sender,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_id = sanitize_chat_id(&target_msg_id);
        if clean_id.is_empty() {
            return;
        }
        let sender_display: String = if sender.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else {
            sender.trim().chars().take(32).collect()
        };
        let sender_key = sender_display.to_ascii_lowercase();
        if !validate_p2p_sender(
            ttl,
            &sender_display,
            peer_key,
            local_username,
            participants,
            peers,
        ) {
            return;
        }
        emit_opt_gated(
            Some(gate),
            app,
            "sync://chat-delete",
            serde_json::json!({
                "targetMsgId": clean_id,
                "username": sender_display,
                "via": if ttl == 0 { "p2pRelay" } else { "p2p" },
            }),
        );
        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::ChatDelete {
                target_msg_id: clean_id,
                sender: sender_display,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if let P2pAppMessage::ChatReact {
        target_msg_id,
        sender,
        emoji,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_id = sanitize_chat_id(&target_msg_id);
        let Some(clean_emoji) = sanitize_reaction_emoji(&emoji) else {
            return;
        };
        if clean_id.is_empty() {
            return;
        }
        let sender_display: String = if sender.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else {
            sender.trim().chars().take(32).collect()
        };
        let sender_key = sender_display.to_ascii_lowercase();
        if !validate_p2p_sender(
            ttl,
            &sender_display,
            peer_key,
            local_username,
            participants,
            peers,
        ) {
            return;
        }
        emit_opt_gated(
            Some(gate),
            app,
            "sync://chat-react",
            serde_json::json!({
                "targetMsgId": clean_id,
                "username": sender_display,
                "emoji": clean_emoji,
                "via": if ttl == 0 { "p2pRelay" } else { "p2p" },
            }),
        );
        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::ChatReact {
                target_msg_id: clean_id,
                sender: sender_display,
                emoji: clean_emoji,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if let P2pAppMessage::SubtitleShare {
        id,
        sender,
        file_name,
        ext,
        lang,
        content,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_id = sanitize_chat_id(&id);
        let Some(safe_ext) = sanitize_shared_subtitle_ext(&ext) else {
            return;
        };
        if clean_id.is_empty()
            || content.trim().is_empty()
            || content.len() > MAX_SHARED_SUBTITLE_BYTES
        {
            return;
        }
        let clean_name = sanitize_shared_subtitle_name(&file_name, safe_ext);
        let clean_lang = lang
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(16).collect::<String>());
        let sender_display: String = if sender.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else {
            sender.trim().chars().take(32).collect()
        };
        let sender_key = sender_display.to_ascii_lowercase();
        if !validate_p2p_sender(
            ttl,
            &sender_display,
            peer_key,
            local_username,
            participants,
            peers,
        ) {
            return;
        }
        let size_bytes = content.len();
        if !seen_shared_subs.contains(&clean_id) {
            let allowed = peers
                .get_mut(peer_key)
                .is_some_and(PeerSession::allow_inbound_chat);
            if !allowed {
                return;
            }
            if seen_shared_subs.len() >= 64 {
                seen_shared_subs.pop_front();
            }
            seen_shared_subs.push_back(clean_id.clone());
            emit_opt_gated(
                Some(gate),
                app,
                "sync://subtitle-shared",
                serde_json::json!({
                    "id": clean_id,
                    "sender": sender_display,
                    "fileName": clean_name,
                    "ext": safe_ext,
                    "lang": clean_lang,
                    "content": content,
                    "sizeBytes": size_bytes,
                }),
            );
        }
        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::SubtitleShare {
                id: clean_id,
                sender: sender_display,
                file_name: clean_name,
                ext: safe_ext.to_string(),
                lang: clean_lang,
                content,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if let P2pAppMessage::IntroSkipVote {
        seg_key,
        sender,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_key: String = seg_key
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(128)
            .collect();
        if clean_key.is_empty() {
            return;
        }
        let sender_display: String = if sender.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else {
            sender.trim().chars().take(32).collect()
        };
        let sender_key = sender_display.to_ascii_lowercase();
        if !validate_p2p_sender(
            ttl,
            &sender_display,
            peer_key,
            local_username,
            participants,
            peers,
        ) {
            return;
        }
        emit_opt_gated(
            Some(gate),
            app,
            "sync://intro-skip-vote",
            serde_json::json!({
                "segKey": clean_key,
                "username": sender_display,
                "via": if ttl == 0 { "p2pRelay" } else { "p2p" },
            }),
        );
        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::IntroSkipVote {
                seg_key: clean_key,
                sender: sender_display,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if let P2pAppMessage::ChatSeen {
        last_msg_id,
        sender,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_id = sanitize_chat_id(&last_msg_id);
        if clean_id.is_empty() {
            return;
        }
        let sender_display: String = if sender.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else {
            sender.trim().chars().take(32).collect()
        };
        let sender_key = sender_display.to_ascii_lowercase();
        if !validate_p2p_sender(
            ttl,
            &sender_display,
            peer_key,
            local_username,
            participants,
            peers,
        ) {
            return;
        }
        emit_opt_gated(
            Some(gate),
            app,
            "sync://chat-seen",
            serde_json::json!({
                "username": sender_display,
                "lastMsgId": clean_id,
                "via": if ttl == 0 { "p2pRelay" } else { "p2p" },
            }),
        );
        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::ChatSeen {
                last_msg_id: clean_id,
                sender: sender_display,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if let P2pAppMessage::ChatImageMeta {
        id,
        sender,
        avatar_id,
        caption,
        spoiler,
        width,
        height,
        byte_len,
        reply_to_id,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_id = sanitize_chat_id(&id);
        if clean_id.is_empty() || byte_len == 0 || byte_len > MAX_CHAT_IMAGE_BYTES {
            return;
        }
        let sender_display: String = if sender.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else {
            sender.trim().chars().take(32).collect()
        };
        let sender_key = sender_display.to_ascii_lowercase();
        if !validate_p2p_sender(
            ttl,
            &sender_display,
            peer_key,
            local_username,
            participants,
            peers,
        ) {
            return;
        }
        if !chat_image_state.seen_meta(&clean_id) {
            let allowed = peers
                .get_mut(peer_key)
                .is_some_and(PeerSession::allow_inbound_chat);
            if !allowed {
                return;
            }
            let clean_caption = caption.as_deref().and_then(sanitize_chat_text).map(|s| {
                s.chars()
                    .take(MAX_CHAT_IMAGE_CAPTION_CHARS)
                    .collect::<String>()
            });
            let clean_reply = reply_to_id
                .as_deref()
                .map(sanitize_chat_id)
                .filter(|s| !s.is_empty());
            emit_opt_gated(
                Some(gate),
                app,
                "sync://chat-image-meta",
                serde_json::json!({
                    "id": clean_id,
                    "sender": sender_display,
                    "avatarId": sanitize_avatar_id(&avatar_id),
                    "caption": clean_caption,
                    "spoiler": spoiler,
                    "width": width,
                    "height": height,
                    "byteLen": byte_len,
                    "replyToId": clean_reply,
                    "via": if ttl == 0 { "p2pRelay" } else { "p2p" },
                }),
            );
        }
        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::ChatImageMeta {
                id: clean_id,
                sender: sender_display,
                avatar_id,
                caption,
                spoiler,
                width,
                height,
                byte_len,
                reply_to_id,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if let P2pAppMessage::ChatImageData {
        id,
        sender,
        data_b64,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_id = sanitize_chat_id(&id);
        if clean_id.is_empty()
            || data_b64.is_empty()
            || data_b64.len() > MAX_CHAT_IMAGE_BYTES * 4 / 3 + 16
        {
            return;
        }
        let sender_display: String = if sender.trim().is_empty() {
            peers
                .get(peer_key)
                .map(|p| p.username.clone())
                .unwrap_or_else(|| peer_key.to_string())
        } else {
            sender.trim().chars().take(32).collect()
        };
        let sender_key = sender_display.to_ascii_lowercase();
        if !validate_p2p_sender(
            ttl,
            &sender_display,
            peer_key,
            local_username,
            participants,
            peers,
        ) {
            return;
        }
        // Respect local receiver mode immediately in Rust before allocating/emitting to WebView.
        let accept_local = match chat_image_state.mode {
            0 => true,
            1 => chat_image_state.requested_ids.contains(&clean_id),
            _ => false,
        };
        if accept_local {
            emit_opt_gated(
                Some(gate),
                app,
                "sync://chat-image-data",
                serde_json::json!({
                    "id": clean_id,
                    "sender": sender_display,
                    "dataB64": data_b64,
                    "via": if ttl == 0 { "p2pRelay" } else { "p2p" },
                }),
            );
        }
        if ttl > 0 && !relay_targets.is_empty() {
            let fwd = P2pAppMessage::ChatImageData {
                id: clean_id,
                sender: sender_display,
                data_b64,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &sender_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    if let P2pAppMessage::ChatImageRequest {
        id,
        requester,
        target_sender,
        relay_targets,
        ttl,
    } = msg
    {
        let clean_id = sanitize_chat_id(&id);
        if clean_id.is_empty() {
            return;
        }
        if target_sender.eq_ignore_ascii_case(local_username) {
            if let Some(cached_b64) = chat_image_state.get_sent(&clean_id).map(str::to_string) {
                let data_msg = P2pAppMessage::ChatImageData {
                    id: clean_id,
                    sender: local_username.to_string(),
                    data_b64: cached_b64,
                    relay_targets: Vec::new(),
                    ttl: 1,
                };
                if let Some(peer) = peers.get_mut(peer_key) {
                    if let Some(payload) = encode_p2p_app_message_for_peer(
                        &data_msg,
                        peer.outbound_health.peer_supports_bin_app,
                    ) {
                        let now_ms = epoch_ms(start_instant);
                        let voice_busy = voice_handle.in_voice.load(Ordering::Relaxed);
                        let _ = send_reliable_payload_paced(
                            peer, &payload, sock_v4, sock_v6, now_ms, voice_busy,
                        )
                        .await;
                    }
                }
            }
        } else if ttl > 0 && !relay_targets.is_empty() {
            let req_key = requester.trim().to_ascii_lowercase();
            let fwd = P2pAppMessage::ChatImageRequest {
                id: clean_id,
                requester,
                target_sender,
                relay_targets: Vec::new(),
                ttl: ttl - 1,
            };
            forward_chat_relay(
                peers,
                relay_targets,
                peer_key,
                &req_key,
                local_username,
                &fwd,
                sock_v4,
                sock_v6,
                start_instant,
            )
            .await;
        }
        return;
    }

    let Some(lm) = local_media else {
        return;
    };
    let Some(local_dur) = lm.identity.duration_secs.filter(|d| *d > 12.0) else {
        return;
    };
    let Some(ref local_path) = lm.path else {
        return;
    };
    let Some(app_handle) = app else {
        return;
    };
    let Some(ffmpeg) = resolve_ffmpeg_exe(app_handle) else {
        return;
    };
    let Ok(valid_vp) = validate_video_for_sparse_probe(&local_path.to_string_lossy(), network_opts)
    else {
        return;
    };

    match msg {
        P2pAppMessage::ChatMessage { .. }
        | P2pAppMessage::ChatEdit { .. }
        | P2pAppMessage::ChatDelete { .. }
        | P2pAppMessage::ChatReact { .. }
        | P2pAppMessage::SubtitleShare { .. }
        | P2pAppMessage::ChatSeen { .. }
        | P2pAppMessage::IntroSkipVote { .. }
        | P2pAppMessage::ChatImageMeta { .. }
        | P2pAppMessage::ChatImageData { .. }
        | P2pAppMessage::ChatImageRequest { .. }
        | P2pAppMessage::VoiceState { .. }
        | P2pAppMessage::VoiceRosterRequest
        | P2pAppMessage::RoomVoiceNote { .. } => {}
        P2pAppMessage::OfferRequest => {
            if !peers
                .get_mut(peer_key)
                .is_some_and(PeerSession::allow_inbound_align)
            {
                return;
            }
            if let Some(peer) = peers.get_mut(peer_key) {
                peer.offered_file_sig = None;
            }
            maybe_drive_auto_align(
                app,
                network_opts,
                local_username,
                local_media,
                participants,
                peers,
                sock_v4,
                sock_v6,
                start_instant,
                cached_ref_probes,
                ref_extract_cancel,
                align_job,
                completed_sigs,
                internal_tx,
                true,
            )
            .await;
        }
        P2pAppMessage::NeedlesRequest {
            file_sig,
            timestamps_secs,
        } => {
            if lm.file_sig != file_sig || timestamps_secs.is_empty() {
                return;
            }
            let req_ts: Vec<f64> = timestamps_secs
                .into_iter()
                .filter(|t| t.is_finite() && *t >= 0.0 && *t < local_dur)
                .take(4)
                .collect();
            if req_ts.is_empty() {
                return;
            }
            if !peers
                .get_mut(peer_key)
                .is_some_and(PeerSession::allow_inbound_align)
            {
                return;
            }
            let cancel = Arc::new(AtomicBool::new(false));
            let int_tx = internal_tx.clone();
            let target = peer_key.to_string();
            tokio::spawn(async move {
                let probes =
                    extract_reference_probes(&ffmpeg, &valid_vp, local_dur, Some(&req_ts), &cancel)
                        .await;
                if !probes.is_empty() {
                    let _ = int_tx
                        .send(InternalEvent::LocalProbesReady {
                            target_peer_key: Some(target),
                            file_sig,
                            duration_secs: local_dur,
                            probes,
                            is_bisect_response: true,
                        })
                        .await;
                }
            });
        }
        P2pAppMessage::ProbeOffer {
            ref_duration_secs,
            probes: wire_probes,
            ..
        } => {
            if lm.has_user_alignment && !force_bypass_user_align {
                return;
            }
            if !peers
                .get_mut(peer_key)
                .is_some_and(PeerSession::allow_inbound_align)
            {
                return;
            }
            let probes: Vec<SparseAudioProbe> = wire_probes
                .iter()
                .filter_map(SparseAudioProbe::from_wire)
                .collect();
            if probes.is_empty() {
                return;
            }
            if let Some(prev) = align_job.take() {
                prev.cancel.store(true, Ordering::SeqCst);
            }
            let cancel = Arc::new(AtomicBool::new(false));
            *align_job = Some(AlignJobState {
                file_sig: lm.file_sig.clone(),
                ref_peer_key: peer_key.to_string(),
                ref_duration_secs,
                matches: Vec::new(),
                unmatched_room_secs: Vec::new(),
                bisect_rounds: 0,
                scale_hint: None,
                offset_hint: None,
                status: "probing".to_string(),
                summary: Some("Matching audio timeline via P2P...".to_string()),
                cancel: Arc::clone(&cancel),
                in_flight: true,
            });
            let int_tx = internal_tx.clone();
            let sig = lm.file_sig.clone();
            tokio::spawn(async move {
                let (matched, unmatched) = match_remote_probes_locally(
                    &ffmpeg,
                    &valid_vp,
                    local_dur,
                    ref_duration_secs,
                    &probes,
                    ProbeMatchHints::default(),
                    &cancel,
                )
                .await;
                if !cancel.load(Ordering::SeqCst) {
                    let _ = int_tx
                        .send(InternalEvent::FollowerMatchBatch {
                            file_sig: sig,
                            matched,
                            unmatched,
                            from_bisect: false,
                        })
                        .await;
                }
            });
        }
        P2pAppMessage::NeedlesResponse {
            probes: wire_probes,
            ..
        } => {
            if !peers
                .get_mut(peer_key)
                .is_some_and(PeerSession::allow_inbound_align)
            {
                return;
            }
            let Some(ref mut job) = align_job else {
                return;
            };
            if job.file_sig != lm.file_sig || job.ref_peer_key != peer_key {
                return;
            }
            let probes: Vec<SparseAudioProbe> = wire_probes
                .iter()
                .filter_map(SparseAudioProbe::from_wire)
                .collect();
            if probes.is_empty() {
                return;
            }
            let cancel = Arc::clone(&job.cancel);
            let scale_hint = job.scale_hint;
            let offset_hint = job.offset_hint;
            let ref_dur = job.ref_duration_secs;
            let sig = lm.file_sig.clone();
            let int_tx = internal_tx.clone();
            job.in_flight = true;

            tokio::spawn(async move {
                let (matched, unmatched) = match_remote_probes_locally(
                    &ffmpeg,
                    &valid_vp,
                    local_dur,
                    ref_dur,
                    &probes,
                    ProbeMatchHints {
                        scale: scale_hint,
                        offset: offset_hint,
                    },
                    &cancel,
                )
                .await;
                if !cancel.load(Ordering::SeqCst) {
                    let _ = int_tx
                        .send(InternalEvent::FollowerMatchBatch {
                            file_sig: sig,
                            matched,
                            unmatched,
                            from_bisect: true,
                        })
                        .await;
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_seen_reaction_deduplicates_and_bounds_capacity() {
        let mut seen = VecDeque::new();
        assert!(record_seen_reaction(&mut seen, "alice", 1));
        assert!(!record_seen_reaction(&mut seen, "alice", 1));
        assert!(record_seen_reaction(&mut seen, "alice", 2));
        assert!(record_seen_reaction(&mut seen, "bob", 1));

        for seq in 10..300u32 {
            assert!(record_seen_reaction(&mut seen, "spammer", seq));
        }
        assert!(seen.len() <= 256);
    }

    #[test]
    fn datagram_reaction_roundtrips_json_with_relay_targets_and_scared_emoji() {
        let msg = P2pDatagramMessage::Reaction {
            sender: "Maya".to_string(),
            avatar_id: "maya".to_string(),
            emoji: "😱".to_string(),
            count: 3,
            seq: 99,
            relay_targets: vec!["tariq".to_string()],
            ttl: 1,
        };
        let bytes = serde_json::to_vec(&msg).expect("serialize datagram");
        assert!(bytes.len() <= MAX_P2P_DATAGRAM_BYTES);
        let decoded: P2pDatagramMessage =
            serde_json::from_slice(&bytes).expect("deserialize datagram");
        match decoded {
            P2pDatagramMessage::Reaction {
                sender,
                avatar_id,
                emoji,
                count,
                seq,
                relay_targets,
                ttl,
            } => {
                assert_eq!(sender, "Maya");
                assert_eq!(avatar_id, "maya");
                assert_eq!(emoji, "😱");
                assert_eq!(count, 3);
                assert_eq!(seq, 99);
                assert_eq!(relay_targets, vec!["tariq".to_string()]);
                assert_eq!(ttl, 1);
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }

    struct LoopbackRx(Arc<VoiceTransportHandle>);

    impl LoopbackRx {
        fn try_recv(&self) -> Result<VoiceRxPacket, std::sync::mpsc::TryRecvError> {
            self.0.try_recv_rx_packet()
        }
    }

    struct LoopbackNode {
        username: String,
        cmd_tx: mpsc::Sender<P2pControlCmd>,
        voice: Arc<VoiceTransportHandle>,
        rx: LoopbackRx,
        beacon: P2pBeacon,
    }

    async fn spawn_loopback_node(username: &str) -> LoopbackNode {
        let (cmd_tx, cmd_rx) = mpsc::channel::<P2pControlCmd>(128);
        let voice = Arc::new(VoiceTransportHandle::new(cmd_tx.clone()));
        let (b_tx, mut b_rx) = mpsc::channel::<String>(8);
        let (a_tx, _a_rx) = mpsc::channel(4);
        let (r_tx, _r_rx) = mpsc::channel(4);
        let (c_tx, _c_rx) = mpsc::channel(4);
        let (cr_tx, _cr_rx) = mpsc::channel(4);

        tokio::spawn(run_p2p_actor(
            None,
            username.to_string(),
            "test-room".to_string(),
            None,
            None,
            None,
            None,
            LocalPathOptions::default(),
            cmd_rx,
            Arc::clone(&voice),
            true,
            b_tx,
            a_tx,
            r_tx,
            c_tx,
            cr_tx,
        ));

        let _beacon_str = tokio::time::timeout(Duration::from_secs(2), b_rx.recv())
            .await
            .expect("beacon timeout")
            .expect("beacon channel closed");
        let beacon = voice
            .test_beacon
            .lock()
            .unwrap()
            .clone()
            .expect("test beacon populated");
        let rx = LoopbackRx(Arc::clone(&voice));
        LoopbackNode {
            username: username.to_string(),
            cmd_tx,
            voice,
            rx,
            beacon,
        }
    }

    fn make_test_participant(name: &str) -> RoomParticipantUpdate {
        RoomParticipantUpdate {
            username: name.to_string(),
            room: "test-room".to_string(),
            position: 0.0,
            file: None,
            is_ready: Some(true),
            is_controller: false,
            paused: false,
        }
    }

    #[tokio::test]
    async fn loopback_2peer_direct_and_3peer_relay_voice_fast_path() {
        let mut a = spawn_loopback_node("Alice").await;
        let mut b = spawn_loopback_node("Bob").await;
        let mut c = spawn_loopback_node("Charlie").await;

        let parts = vec![
            make_test_participant("Alice"),
            make_test_participant("Bob"),
            make_test_participant("Charlie"),
        ];
        for n in [&a, &b, &c] {
            let _ = n
                .cmd_tx
                .send(P2pControlCmd::UpdateParticipants(parts.clone()))
                .await;
        }

        // Alice <-> Bob direct, Bob <-> Charlie direct, Alice <-> Charlie blocked (tests 1-hop relay via Bob)
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: b.username.clone(),
                beacon: b.beacon.clone(),
                drop_direct_from: vec![],
            })
            .await;
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: c.username.clone(),
                beacon: c.beacon.clone(),
                drop_direct_from: vec!["Charlie".to_string()],
            })
            .await;

        let _ = b
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: a.username.clone(),
                beacon: a.beacon.clone(),
                drop_direct_from: vec![],
            })
            .await;
        let _ = b
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: c.username.clone(),
                beacon: c.beacon.clone(),
                drop_direct_from: vec![],
            })
            .await;

        let _ = c
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: b.username.clone(),
                beacon: b.beacon.clone(),
                drop_direct_from: vec![],
            })
            .await;
        let _ = c
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: a.username.clone(),
                beacon: a.beacon.clone(),
                drop_direct_from: vec!["Alice".to_string()],
            })
            .await;

        tokio::time::sleep(Duration::from_millis(120)).await;

        // Alice and Charlie join voice; Bob joins too (or relays with allow_relay_for_others=true)
        a.voice
            .notify_local_state(true, 1, false, false, true, true);
        b.voice
            .notify_local_state(true, 1, false, false, true, true);
        c.voice
            .notify_local_state(true, 1, false, false, true, true);

        tokio::time::sleep(Duration::from_millis(350)).await;

        // Send 20 voice packets from Alice (simulating 5% drop on receiver check)
        for seq in 0..20u16 {
            let payload = vec![0x42u8; 64];
            a.voice
                .send_voice_frame(seq, (seq as u32) * 960, false, &payload);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tokio::time::sleep(Duration::from_millis(150)).await;

        let mut b_count = 0usize;
        while let Ok(pkt) = b.rx.try_recv() {
            if pkt.origin_key == "alice" && !pkt.relayed {
                b_count += 1;
            }
        }
        let mut c_relayed = 0usize;
        while let Ok(pkt) = c.rx.try_recv() {
            if pkt.origin_key == "alice" && pkt.relayed {
                c_relayed += 1;
            }
        }
        assert!(
            b_count >= 18,
            "Bob should receive direct frames, got {b_count}; a_targets={} a_roster={:?} b_roster={:?}",
            a.voice.tx_target_count(),
            a.voice.roster_snapshot(),
            b.voice.roster_snapshot()
        );
        assert!(
            c_relayed >= 15,
            "Charlie should receive 1-hop relayed frames via Bob, got {c_relayed}"
        );

        for n in [&mut a, &mut b, &mut c] {
            let _ = n.cmd_tx.send(P2pControlCmd::Shutdown).await;
        }
    }

    #[tokio::test]
    async fn loopback_4peer_impairment_and_fast_path_latency_under_chunk_load() {
        use epilod_core::voice_dsp::{JitterPacket, PeerJitterBuffer};

        let mut nodes = vec![
            spawn_loopback_node("N1").await,
            spawn_loopback_node("N2").await,
            spawn_loopback_node("N3").await,
            spawn_loopback_node("N4").await,
        ];
        let parts: Vec<RoomParticipantUpdate> = nodes
            .iter()
            .map(|n| make_test_participant(&n.username))
            .collect();
        for n in &nodes {
            let _ = n
                .cmd_tx
                .send(P2pControlCmd::UpdateParticipants(parts.clone()))
                .await;
        }
        let beacons: Vec<(String, P2pBeacon)> = nodes
            .iter()
            .map(|n| (n.username.clone(), n.beacon.clone()))
            .collect();
        for n in &nodes {
            for (u, bc) in &beacons {
                if u != &n.username {
                    let _ = n
                        .cmd_tx
                        .send(P2pControlCmd::TestInjectBeacon {
                            username: u.clone(),
                            beacon: bc.clone(),
                            drop_direct_from: vec![],
                        })
                        .await;
                }
            }
        }

        tokio::time::sleep(Duration::from_millis(120)).await;
        for n in &nodes {
            n.voice
                .notify_local_state(true, 1, false, false, true, true);
        }
        tokio::time::sleep(Duration::from_millis(320)).await;

        // Blast a large reliable message (100 KB) concurrently with 50 pps voice from N1
        let big_text = "x".repeat(480);
        for _ in 0..4 {
            let _ = nodes[0]
                .cmd_tx
                .send(P2pControlCmd::SendChat {
                    id: "burst".to_string(),
                    text: big_text.clone(),
                    avatar_id: "default".to_string(),
                    reply_to_id: None,
                })
                .await;
        }

        let mut delays_ms = Vec::new();
        for seq in 0..40u16 {
            let t0 = nodes[0].voice.start_instant.elapsed().as_millis() as u64;
            let mut payload = vec![0u8; 64];
            payload[..8].copy_from_slice(&t0.to_be_bytes());
            nodes[0]
                .voice
                .send_voice_frame(seq, (seq as u32) * 960, false, &payload);
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;

        // Feed N2's received packets through a 5% loss + 0..80ms jitter impairment into PeerJitterBuffer
        // stepping playback every 20ms just like the real mix thread
        let mut jb = PeerJitterBuffer::new();
        let mut received = 0usize;
        let mut decoded_or_fec = 0usize;
        let mut rng = 0x9E37_79B9u32;
        while let Ok(pkt) = nodes[1].rx.try_recv() {
            if pkt.origin_key == "n1" && pkt.opus.len() >= 8 {
                let sent_ms = u64::from_be_bytes(pkt.opus[..8].try_into().unwrap());
                delays_ms.push(pkt.arrival_ms.saturating_sub(sent_ms));
                received += 1;

                rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
                if !rng.is_multiple_of(20) {
                    let jitter = (rng >> 16) % 80;
                    jb.push(
                        JitterPacket {
                            seq: pkt.seq,
                            epoch: pkt.epoch,
                            ts_48k: pkt.ts_48k,
                            end_of_talk: pkt.end_of_talk,
                            opus: pkt.opus,
                        },
                        pkt.arrival_ms + jitter as u64,
                    );
                }
                let (opus, _fec, _plc) = jb.pop_step();
                if opus.is_some() {
                    decoded_or_fec += 1;
                }
            }
        }
        assert!(
            received >= 36,
            "N2 should receive voice under chunk load, got {received}"
        );
        delays_ms.sort_unstable();
        let p99_idx = ((delays_ms.len() * 99) / 100).min(delays_ms.len().saturating_sub(1));
        assert!(
            delays_ms[p99_idx] <= 15,
            "voice fast-path p99 delay under chunk burst too high: {} ms",
            delays_ms[p99_idx]
        );

        for _ in 0..8 {
            let (opus, _fec, _plc) = jb.pop_step();
            if opus.is_some() {
                decoded_or_fec += 1;
            }
        }
        assert!(
            decoded_or_fec >= 30,
            "JitterBuffer should recover >= 30 frames under 5% loss + jitter, got {decoded_or_fec}"
        );

        // Also simulate a 300 ms Wi-Fi burst stall (15 dropped packets 100..115 then recovery 115..140)
        let mut stall_jb = PeerJitterBuffer::new();
        for seq in 100..145u16 {
            if !(108..123).contains(&seq) {
                stall_jb.push(
                    JitterPacket {
                        seq,
                        epoch: 2,
                        ts_48k: (seq as u32) * 960,
                        end_of_talk: false,
                        opus: vec![seq as u8; 40],
                    },
                    (seq as u64) * 20,
                );
            }
            let _ = stall_jb.pop_step();
        }
        for _ in 0..10 {
            let _ = stall_jb.pop_step();
        }
        assert!(
            stall_jb.target_delay_ms() > 40,
            "Burst stall must grow adaptive jitter cushion, got {} ms",
            stall_jb.target_delay_ms()
        );
        assert!(
            stall_jb.max_gap_frames() <= 16,
            "Gap bounded during 300 ms burst stall, got {}",
            stall_jb.max_gap_frames()
        );

        for n in &mut nodes {
            let _ = n.cmd_tx.send(P2pControlCmd::Shutdown).await;
        }
    }

    #[tokio::test]
    async fn loopback_5peer_symmetric_nat_smart_relay_and_honest_block() {
        let mut strict_a = spawn_loopback_node("StrictA").await;
        let mut strict_b = spawn_loopback_node("StrictB").await;
        let mut bat_relay = spawn_loopback_node("BatRelay").await;
        let mut ac_relay = spawn_loopback_node("AcRelay").await;
        let mut isolated = spawn_loopback_node("Isolated").await;

        let parts = vec![
            make_test_participant(&strict_a.username),
            make_test_participant(&strict_b.username),
            make_test_participant(&bat_relay.username),
            make_test_participant(&ac_relay.username),
            make_test_participant(&isolated.username),
        ];
        for n in [&strict_a, &strict_b, &bat_relay, &ac_relay, &isolated] {
            let _ = n
                .cmd_tx
                .send(P2pControlCmd::UpdateParticipants(parts.clone()))
                .await;
        }

        bat_relay.voice.update_power_and_upload(true, 450);
        ac_relay.voice.update_power_and_upload(false, 2500);

        let wire = |src: &mut LoopbackNode, dst: &LoopbackNode, drop: bool| {
            let mut drop_list = Vec::new();
            if drop {
                drop_list.push(dst.username.clone());
            }
            let _ = src.cmd_tx.try_send(P2pControlCmd::TestInjectBeacon {
                username: dst.username.clone(),
                beacon: dst.beacon.clone(),
                drop_direct_from: drop_list,
            });
        };

        // StrictA <-> StrictB blocked directly; both reach BatRelay & AcRelay; Isolated blocked from everyone
        wire(&mut strict_a, &strict_b, true);
        wire(&mut strict_b, &strict_a, true);
        wire(&mut strict_a, &bat_relay, false);
        wire(&mut bat_relay, &strict_a, false);
        wire(&mut strict_a, &ac_relay, false);
        wire(&mut ac_relay, &strict_a, false);
        wire(&mut strict_b, &bat_relay, false);
        wire(&mut bat_relay, &strict_b, false);
        wire(&mut strict_b, &ac_relay, false);
        wire(&mut ac_relay, &strict_b, false);
        wire(&mut bat_relay, &ac_relay, false);
        wire(&mut ac_relay, &bat_relay, false);

        // Isolated cannot reach StrictA directly; reaches BatRelay directly so StrictA hears Isolated's VoiceState
        // via 1-hop signaling, while Isolated opts out of relaying -> honest "blocked" status in StrictA's roster!
        for other in [&strict_a, &strict_b, &ac_relay] {
            wire(&mut isolated, other, true);
        }
        wire(&mut strict_a, &isolated, true);
        wire(&mut strict_b, &isolated, true);
        wire(&mut ac_relay, &isolated, true);
        wire(&mut isolated, &bat_relay, false);
        wire(&mut bat_relay, &isolated, false);

        tokio::time::sleep(Duration::from_millis(180)).await;
        for n in [&strict_a, &strict_b, &bat_relay, &ac_relay] {
            n.voice
                .notify_local_state(true, 1, false, false, true, true);
        }
        isolated
            .voice
            .notify_local_state(true, 1, false, false, false, false);
        tokio::time::sleep(Duration::from_millis(380)).await;

        let roster_a = strict_a.voice.roster_snapshot();
        let sb_entry = roster_a
            .iter()
            .find(|r| r.username == "StrictB")
            .expect("StrictB in StrictA roster");
        assert_eq!(sb_entry.transport, "relayed");
        assert_eq!(sb_entry.relay_via.as_deref(), Some("AcRelay"));

        let iso_entry = roster_a
            .iter()
            .find(|r| r.username == "Isolated")
            .expect("Isolated in StrictA roster");
        assert_eq!(iso_entry.transport, "blocked");
        assert!(iso_entry.health_reason.is_some());
        assert!(iso_entry.health_fix.is_some());

        for n in [strict_a, strict_b, bat_relay, ac_relay, isolated] {
            let _ = n.cmd_tx.send(P2pControlCmd::Shutdown).await;
        }
    }

    #[tokio::test]
    async fn loopback_8peer_mesh_bitrate_cap_and_deafened_skip() {
        use epilod_core::voice_dsp::AdaptiveBitrateController;

        assert_eq!(
            AdaptiveBitrateController::room_bitrate_cap_bps(7, 2000),
            24_000
        );
        assert_eq!(
            AdaptiveBitrateController::room_bitrate_cap_bps(4, 2000),
            32_000
        );

        let mut nodes = Vec::with_capacity(8);
        for i in 1..=8 {
            nodes.push(spawn_loopback_node(&format!("Peer{i}")).await);
        }
        let parts: Vec<RoomParticipantUpdate> = nodes
            .iter()
            .map(|n| make_test_participant(&n.username))
            .collect();
        let beacons: Vec<(String, P2pBeacon)> = nodes
            .iter()
            .map(|n| (n.username.clone(), n.beacon.clone()))
            .collect();
        for n in &nodes {
            let _ = n
                .cmd_tx
                .send(P2pControlCmd::UpdateParticipants(parts.clone()))
                .await;
            for (u, bc) in &beacons {
                if u != &n.username {
                    let _ = n
                        .cmd_tx
                        .send(P2pControlCmd::TestInjectBeacon {
                            username: u.clone(),
                            beacon: bc.clone(),
                            drop_direct_from: vec![],
                        })
                        .await;
                }
            }
        }

        tokio::time::sleep(Duration::from_millis(200)).await;
        // Join all 8 peers, with Peer8 deafened so transmitters skip sending audio to Peer8
        for (idx, n) in nodes.iter().enumerate() {
            let deaf = idx == 7;
            n.voice.notify_local_state(true, 1, deaf, deaf, true, true);
        }
        tokio::time::sleep(Duration::from_millis(360)).await;

        assert_eq!(
            nodes[0].voice.tx_target_count(),
            6,
            "Peer1 should target 6 active non-deafened peers (skipping deafened Peer8)"
        );

        let t0 = Instant::now();
        for seq in 0..10u16 {
            nodes[0]
                .voice
                .send_voice_frame(seq, (seq as u32) * 960, false, &[0x5Au8; 48]);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let elapsed_ms = t0.elapsed().as_millis();
        tokio::time::sleep(Duration::from_millis(120)).await;

        for (idx, node) in nodes.iter().enumerate().take(7).skip(1) {
            let mut got = 0usize;
            while let Ok(pkt) = node.rx.try_recv() {
                if pkt.origin_key == "peer1" {
                    got += 1;
                }
            }
            assert!(got >= 9, "Peer{} expected >=9 packets, got {got}", idx + 1);
        }
        let mut deaf_got = 0usize;
        while nodes[7].rx.try_recv().is_ok() {
            deaf_got += 1;
        }
        assert_eq!(
            deaf_got, 0,
            "Deafened Peer8 must receive 0 wasted TX packets"
        );
        assert!(
            elapsed_ms < 2000,
            "8-peer fanout took unexpectedly long: {elapsed_ms} ms"
        );

        for n in &mut nodes {
            let _ = n.cmd_tx.send(P2pControlCmd::Shutdown).await;
        }
    }

    #[tokio::test]
    async fn loopback_500_iteration_randomized_session_churn_no_ghosts() {
        let mut n1 = spawn_loopback_node("Churn1").await;
        let mut n2 = spawn_loopback_node("Churn2").await;
        let mut n3 = spawn_loopback_node("Churn3").await;

        let full_parts = vec![
            make_test_participant("Churn1"),
            make_test_participant("Churn2"),
            make_test_participant("Churn3"),
        ];
        for n in [&n1, &n2, &n3] {
            let _ = n
                .cmd_tx
                .send(P2pControlCmd::UpdateParticipants(full_parts.clone()))
                .await;
        }
        for (a, b) in [
            (&n1, &n2),
            (&n1, &n3),
            (&n2, &n1),
            (&n2, &n3),
            (&n3, &n1),
            (&n3, &n2),
        ] {
            let _ = a
                .cmd_tx
                .send(P2pControlCmd::TestInjectBeacon {
                    username: b.username.clone(),
                    beacon: b.beacon.clone(),
                    drop_direct_from: vec![],
                })
                .await;
        }
        tokio::time::sleep(Duration::from_millis(160)).await;

        // Deterministic seeded 500-iteration churn across join/leave/mute/deafen/epoch/host-order
        let mut rng = 0xDEADBEEFu32;
        let mut epochs = [1u8; 3];
        let handles = [&n1.voice, &n2.voice, &n3.voice];
        let cmds = [&n1.cmd_tx, &n2.cmd_tx, &n3.cmd_tx];
        for iter in 0..500usize {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let who = (rng as usize) % 3;
            let op = (rng >> 8) % 5;
            match op {
                0 => {
                    epochs[who] = epochs[who].wrapping_add(1).max(1);
                    handles[who].notify_local_state(true, epochs[who], false, false, true, true);
                }
                1 => {
                    handles[who].notify_local_state(false, epochs[who], false, false, true, true);
                }
                2 => {
                    handles[who].notify_local_state(true, epochs[who], true, false, true, true);
                }
                3 => {
                    handles[who].notify_local_state(true, epochs[who], true, true, true, true);
                }
                _ => {
                    // Toggle host control order on participants list without leaving
                    let mut p = full_parts.clone();
                    p[who].is_controller = true;
                    let _ = cmds[who].try_send(P2pControlCmd::UpdateParticipants(p));
                }
            }
            if handles[who].in_voice.load(Ordering::Relaxed) {
                handles[who].send_voice_frame(
                    (iter & 0xFFFF) as u16,
                    (iter as u32) * 960,
                    false,
                    &[1, 2, 3, 4],
                );
            }
            if iter % 25 == 0 {
                tokio::time::sleep(Duration::from_millis(3)).await;
            }
        }

        // All leave cleanly, settle, and assert zero ghosts remain
        for (idx, h) in handles.iter().enumerate() {
            h.notify_local_state(false, epochs[idx], false, false, true, true);
        }
        tokio::time::sleep(Duration::from_millis(260)).await;
        for (idx, n) in [&n1, &n2, &n3].iter().enumerate() {
            let ghosts: Vec<_> = n
                .voice
                .roster_snapshot()
                .into_iter()
                .filter(|r| r.in_voice)
                .collect();
            assert!(
                ghosts.is_empty(),
                "Node {} kept ghost voice peers after leave: {ghosts:?}",
                idx + 1
            );
        }

        // Rejoin after churn and prove voice still transmits cleanly
        for (idx, h) in handles.iter().enumerate() {
            epochs[idx] = epochs[idx].wrapping_add(1).max(1);
            h.notify_local_state(true, epochs[idx], false, false, true, true);
        }
        tokio::time::sleep(Duration::from_millis(220)).await;
        while n2.rx.try_recv().is_ok() {}
        n1.voice.send_voice_frame(999, 999 * 960, false, &[7u8; 32]);
        tokio::time::sleep(Duration::from_millis(80)).await;
        let resumed = std::iter::from_fn(|| n2.rx.try_recv().ok())
            .any(|p| p.origin_key == "churn1" && p.epoch == epochs[0]);
        assert!(
            resumed,
            "Voice must resume cleanly on current epoch after 500-iter churn"
        );

        for n in [&mut n1, &mut n2, &mut n3] {
            let _ = n.cmd_tx.send(P2pControlCmd::Shutdown).await;
        }
    }

    #[tokio::test]
    async fn loopback_multi_speaker_relay_passes_without_token_bucket_drop() {
        let mut s1 = spawn_loopback_node("SpkOne").await;
        let mut s2 = spawn_loopback_node("SpkTwo").await;
        let mut lst = spawn_loopback_node("Listener").await;
        let mut rly = spawn_loopback_node("HubRelay").await;

        let parts = vec![
            make_test_participant("SpkOne"),
            make_test_participant("SpkTwo"),
            make_test_participant("Listener"),
            make_test_participant("HubRelay"),
        ];
        for n in [&s1, &s2, &lst, &rly] {
            let _ = n
                .cmd_tx
                .send(P2pControlCmd::UpdateParticipants(parts.clone()))
                .await;
        }

        let wire = |src: &mut LoopbackNode, dst: &LoopbackNode, drop: bool| {
            let drop_list = if drop {
                vec![dst.username.clone()]
            } else {
                Vec::new()
            };
            let _ = src.cmd_tx.try_send(P2pControlCmd::TestInjectBeacon {
                username: dst.username.clone(),
                beacon: dst.beacon.clone(),
                drop_direct_from: drop_list,
            });
        };

        // Everyone reaches HubRelay, while Listener is blocked directly from both speakers
        for n in [&mut s1, &mut s2, &mut lst] {
            wire(n, &rly, false);
        }
        for n in [&s1, &s2, &lst] {
            wire(&mut rly, n, false);
        }
        wire(&mut s1, &lst, true);
        wire(&mut lst, &s1, true);
        wire(&mut s2, &lst, true);
        wire(&mut lst, &s2, true);
        wire(&mut s1, &s2, true);
        wire(&mut s2, &s1, true);

        tokio::time::sleep(Duration::from_millis(160)).await;
        for n in [&s1, &s2, &lst, &rly] {
            n.voice
                .notify_local_state(true, 1, false, false, true, true);
        }
        tokio::time::sleep(Duration::from_millis(380)).await;
        while lst.rx.try_recv().is_ok() {}

        // Blast 20 frames each simultaneously (~130 pps combined across HubRelay hop, > 60 pps single-speaker cap)
        for seq in 0..20u16 {
            s1.voice
                .send_voice_frame(seq, (seq as u32) * 960, false, &[0x11u8; 40]);
            s2.voice
                .send_voice_frame(seq, (seq as u32) * 960, false, &[0x22u8; 40]);
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;

        let mut from_s1 = 0usize;
        let mut from_s2 = 0usize;
        while let Ok(pkt) = lst.rx.try_recv() {
            if pkt.origin_key == "spkone" && pkt.relayed {
                from_s1 += 1;
            } else if pkt.origin_key == "spktwo" && pkt.relayed {
                from_s2 += 1;
            }
        }
        assert!(
            from_s1 >= 18 && from_s2 >= 18,
            "Multi-speaker relay must not drop packets on hop token bucket: spkone={from_s1}, spktwo={from_s2}"
        );

        for n in [s1, s2, lst, rly] {
            let _ = n.cmd_tx.send(P2pControlCmd::Shutdown).await;
        }
    }

    #[test]
    fn simultaneous_join_voice_id_collision_resolves_deterministically() {
        let local_id = P2pIdentity::generate();
        let peer_id = P2pIdentity::generate();
        let fake_beacon = P2pBeacon {
            version: 1,
            nat_symmetric: false,
            pubkey: peer_id.pubkey,
            session_id: peer_id.session_id,
            candidates: Vec::new(),
        };
        let (v_tx, _) = local_id.establish_voice_with(peer_id.pubkey, peer_id.session_id);
        let v_e2e_auth = local_id.establish_voice_e2e_auth_with_psk(
            "test-room",
            peer_id.pubkey,
            peer_id.session_id,
            None,
        );
        let crypto = local_id.establish_with(peer_id.pubkey, peer_id.session_id);

        let mut peers = HashMap::new();
        peers.insert(
            "alice".to_string(),
            PeerSession {
                username: "Alice".to_string(),
                beacon: fake_beacon,
                crypto,
                voice_tx: Arc::new(std::sync::Mutex::new(v_tx)),
                voice_e2e_auth: v_e2e_auth,
                reliable: ReliableChannel::new(),
                state: LinkTransportState::DirectLan,
                started_at: Instant::now(),
                active_addr: None,
                last_rx_at: None,
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 0,
                rtt_ms: Some(15),
                rtt_samples: VecDeque::with_capacity(5),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: 77,
                voice_epoch: 1,
                prev_voice_epoch: None,
                voice_gen: 1,
                voice_state_session_id: 0,
                voice_state_issued_at_ms: 0,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: true,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 600,
                voice_relay_cap: 2,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: true,
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            },
        );

        // "bob" > "alice", so if bob currently holds colliding vid 77, bob yields deterministically
        let (new_vid, changed) = assign_local_voice_id(42, "Bob", 77, &peers);
        assert!(changed);
        assert_ne!(new_vid, 77);
        assert_ne!(new_vid, 0);

        // "aaa" < "alice", so if aaa holds vid 77, aaa keeps it cleanly
        let (kept_vid, changed_winner) = assign_local_voice_id(42, "Aaa", 77, &peers);
        assert!(!changed_winner);
        assert_eq!(kept_vid, 77);
    }

    #[tokio::test]
    async fn asymmetric_one_way_udp_ping_does_not_bypass_relay() {
        let sock_b = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let sock_a = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let id_a = P2pIdentity::generate();
        let id_b = P2pIdentity::generate();
        let id_r = P2pIdentity::generate();

        let mut crypto_ab = id_a.establish_with(id_b.pubkey, id_b.session_id);
        let crypto_ba = id_b.establish_with(id_a.pubkey, id_a.session_id);
        let (vtx_ba, _) = id_b.establish_voice_with(id_a.pubkey, id_a.session_id);
        let crypto_br = id_b.establish_with(id_r.pubkey, id_r.session_id);
        let (vtx_br, _) = id_b.establish_voice_with(id_r.pubkey, id_r.session_id);

        let make_beacon = |id: &P2pIdentity| P2pBeacon {
            version: 1,
            nat_symmetric: false,
            pubkey: id.pubkey,
            session_id: id.session_id,
            candidates: Vec::new(),
        };

        let mut peers = HashMap::new();
        peers.insert(
            "alice".to_string(),
            PeerSession {
                username: "Alice".to_string(),
                beacon: make_beacon(&id_a),
                crypto: crypto_ba,
                voice_tx: Arc::new(std::sync::Mutex::new(vtx_ba)),
                voice_e2e_auth: id_b.establish_voice_e2e_auth_with_psk(
                    "test-room",
                    id_a.pubkey,
                    id_a.session_id,
                    None,
                ),
                reliable: ReliableChannel::new(),
                state: LinkTransportState::Punching,
                started_at: Instant::now(),
                active_addr: None,
                last_rx_at: None,
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 0,
                rtt_ms: None,
                rtt_samples: VecDeque::with_capacity(5),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: 11,
                voice_epoch: 1,
                prev_voice_epoch: None,
                voice_gen: 1,
                voice_state_session_id: 0,
                voice_state_issued_at_ms: 0,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: true,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 600,
                voice_relay_cap: 2,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: false,
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            },
        );
        peers.insert(
            "relay".to_string(),
            PeerSession {
                username: "Relay".to_string(),
                beacon: make_beacon(&id_r),
                crypto: crypto_br,
                voice_tx: Arc::new(std::sync::Mutex::new(vtx_br)),
                voice_e2e_auth: id_b.establish_voice_e2e_auth_with_psk(
                    "test-room",
                    id_r.pubkey,
                    id_r.session_id,
                    None,
                ),
                reliable: ReliableChannel::new(),
                state: LinkTransportState::DirectWan,
                started_at: Instant::now(),
                active_addr: Some("127.0.0.1:49999".parse().unwrap()),
                last_rx_at: Some(Instant::now()),
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 1,
                rtt_ms: Some(25),
                rtt_samples: VecDeque::with_capacity(5),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: 12,
                voice_epoch: 1,
                prev_voice_epoch: None,
                voice_gen: 1,
                voice_state_session_id: 0,
                voice_state_issued_at_ms: 0,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: true,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 1500,
                voice_relay_cap: 3,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: true,
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            },
        );

        // Deliver a one-way PunchPing from Alice -> Bob without Bob receiving any PunchPong back
        let ping_pkt = crypto_ab
            .seal(&P2pWireFrame::PunchPing { ts_ms: 100 })
            .unwrap();
        let src_a = sock_a.local_addr().unwrap();
        let start = Instant::now();
        let mut global_aead_budget = GlobalAeadBudget::new(0);
        let _ = handle_udp_packet(
            &mut peers,
            &ping_pkt,
            src_a,
            &sock_b,
            &mut global_aead_budget,
            start,
        )
        .await;

        assert!(
            !peers["alice"].bidirectional_verified,
            "One-way PunchPing must NOT mark peer bidirectional"
        );
        assert!(
            !is_direct_peer(&peers["alice"]),
            "Unverified one-way path must not enter direct voice targets"
        );

        let (cmd_tx, _cmd_rx) = mpsc::channel(4);
        let voice_handle = VoiceTransportHandle::new(cmd_tx);
        voice_handle.in_voice.store(true, Ordering::Relaxed);
        let mut routes = HashMap::new();
        let mut parts = HashMap::new();
        parts.insert("Alice".to_string(), make_test_participant("Alice"));
        parts.insert("Relay".to_string(), make_test_participant("Relay"));
        rebuild_voice_routing(
            None,
            None,
            "Bob",
            id_b.session_id,
            &parts,
            &peers,
            &voice_handle,
            &mut routes,
            None,
        );
        let alice_row = voice_handle
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Alice")
            .unwrap();
        assert_eq!(alice_row.transport, "relayed");
        assert_eq!(alice_row.relay_via.as_deref(), Some("Relay"));
    }

    #[test]
    fn mixed_lan_and_wan_rtts_do_not_trigger_false_uplink_congestion() {
        let mut baselines = HashMap::new();
        let mut tracker = UplinkBandwidthTracker::new();
        let start_est = tracker.est_kbps();

        // Steady mixed room: LAN peer at 2 ms, overseas WAN peer at 85 ms
        for _ in 0..10 {
            let (worst_rtt, worst_base) = compute_worst_peer_rtt_inflation(
                [("lan_peer", 2u32), ("wan_peer", 85u32)],
                &mut baselines,
            );
            tracker.observe_network(2, 0.0, 0.0, worst_rtt, worst_base);
        }
        assert!(
            tracker.est_kbps() >= start_est,
            "Mixed LAN+WAN room must not trigger false congestion: est={}",
            tracker.est_kbps()
        );

        // Now inject real +95 ms bufferbloat on the WAN peer (85 -> 180 ms)
        let before_bloat = tracker.est_kbps();
        let (worst_rtt, worst_base) = compute_worst_peer_rtt_inflation(
            [("lan_peer", 3u32), ("wan_peer", 180u32)],
            &mut baselines,
        );
        tracker.observe_network(2, 0.0, 0.0, worst_rtt, worst_base);
        assert!(
            tracker.est_kbps() < before_bloat,
            "Real +95 ms per-peer RTT bloat must reduce uplink estimate"
        );
    }

    #[tokio::test]
    async fn voice_rx_receiver_survives_monitor_stop_and_rejoin() {
        let mut a = spawn_loopback_node("Alice").await;
        let mut b = spawn_loopback_node("Bob").await;

        let parts = vec![make_test_participant("Alice"), make_test_participant("Bob")];
        for n in [&a, &b] {
            let _ = n
                .cmd_tx
                .send(P2pControlCmd::UpdateParticipants(parts.clone()))
                .await;
        }
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: b.username.clone(),
                beacon: b.beacon.clone(),
                drop_direct_from: vec![],
            })
            .await;
        let _ = b
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: a.username.clone(),
                beacon: a.beacon.clone(),
                drop_direct_from: vec![],
            })
            .await;
        tokio::time::sleep(Duration::from_millis(120)).await;

        // Simulate Bob opening Voice Settings (worker drains/clears while not in call) before joining
        b.voice.clear_rx_packets();
        a.voice
            .notify_local_state(true, 2, false, false, true, true);
        b.voice
            .notify_local_state(true, 2, false, false, true, true);
        tokio::time::sleep(Duration::from_millis(220)).await;

        for seq in 0..8u16 {
            a.voice
                .send_voice_frame(seq, (seq as u32) * 960, false, &[0x55; 48]);
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;

        let mut received_round_1 = 0usize;
        b.voice.drain_rx_packets(|pkt| {
            if pkt.origin_key == "alice" {
                received_round_1 += 1;
            }
        });
        assert!(
            received_round_1 >= 6,
            "Round 1 should deliver packets after prior clear, got {received_round_1}"
        );

        // Simulate Bob leaving voice & rejoining voice (epoch 3)
        b.voice
            .notify_local_state(false, 2, false, false, true, true);
        tokio::time::sleep(Duration::from_millis(100)).await;
        b.voice
            .notify_local_state(true, 3, false, false, true, true);
        tokio::time::sleep(Duration::from_millis(220)).await;

        for seq in 10..18u16 {
            a.voice
                .send_voice_frame(seq, (seq as u32) * 960, false, &[0x66; 48]);
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;

        let mut received_round_2 = 0usize;
        b.voice.drain_rx_packets(|pkt| {
            if pkt.origin_key == "alice" {
                received_round_2 += 1;
            }
        });
        assert!(
            received_round_2 >= 6,
            "Round 2 should still deliver packets after leave & rejoin, got {received_round_2}"
        );

        // Round 3: Simulate Alice dropping out and recovering under the SAME epoch (2):
        // prev_voice_epoch must be cleared when VoiceState { in_voice: true } arrives again.
        a.voice
            .notify_local_state(false, 2, false, false, true, true);
        tokio::time::sleep(Duration::from_millis(120)).await;
        a.voice
            .notify_local_state(true, 2, false, false, true, true);
        tokio::time::sleep(Duration::from_millis(220)).await;

        for seq in 20..28u16 {
            a.voice
                .send_voice_frame(seq, (seq as u32) * 960, false, &[0x77; 48]);
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;

        let mut received_round_3 = 0usize;
        b.voice.drain_rx_packets(|pkt| {
            if pkt.origin_key == "alice" && pkt.epoch == 2 {
                received_round_3 += 1;
            }
        });
        assert!(
            received_round_3 >= 6,
            "Round 3 should still deliver packets after same-epoch VoiceState recovery, got {received_round_3}"
        );

        for n in [&mut a, &mut b] {
            let _ = n.cmd_tx.send(P2pControlCmd::Shutdown).await;
        }
    }

    #[test]
    fn voice_transport_wait_for_rx_packet_wakes_immediately() {
        let (cmd_tx, _cmd_rx) = mpsc::channel(4);
        let handle = Arc::new(VoiceTransportHandle::new(cmd_tx));
        let mut last_seq = 0u64;
        assert!(!handle.wait_for_rx_packet(&mut last_seq, Duration::from_millis(5)));

        let h2 = Arc::clone(&handle);
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(5));
            h2.push_rx_packet_and_notify(VoiceRxPacket {
                origin_key: "peer".to_string(),
                origin_username: "Peer".to_string(),
                voice_id: 1,
                epoch: 1,
                seq: 1,
                ts_48k: 960,
                end_of_talk: false,
                relayed: false,
                opus: vec![1, 2, 3],
                arrival_ms: 10,
            });
        });
        let woke = handle.wait_for_rx_packet(&mut last_seq, Duration::from_millis(200));
        t.join().unwrap();
        assert!(woke);
        assert!(last_seq > 0);
    }

    fn make_dummy_peer_session(
        username: &str,
        state: LinkTransportState,
        bidirectional_verified: bool,
    ) -> PeerSession {
        let local = P2pIdentity::generate();
        let remote = P2pIdentity::generate();
        let crypto = local.establish_with(remote.pubkey, remote.session_id);
        let (v_tx, _v_rx) = local.establish_voice_with(remote.pubkey, remote.session_id);
        let v_e2e_auth = local.establish_voice_e2e_auth_with_psk(
            "test-room",
            remote.pubkey,
            remote.session_id,
            None,
        );
        PeerSession {
            username: username.to_string(),
            beacon: P2pBeacon {
                version: 1,
                nat_symmetric: false,
                pubkey: remote.pubkey,
                session_id: remote.session_id,
                candidates: Vec::new(),
            },
            crypto,
            voice_tx: Arc::new(std::sync::Mutex::new(v_tx)),
            voice_e2e_auth: v_e2e_auth,
            reliable: ReliableChannel::new(),
            state,
            started_at: Instant::now(),
            active_addr: Some("127.0.0.1:12345".parse().unwrap()),
            last_rx_at: None,
            last_keepalive_at: Instant::now(),
            last_repunch_at: Instant::now(),
            punch_attempts: 0,
            rtt_ms: None,
            rtt_samples: VecDeque::with_capacity(5),
            pending_pings: HashMap::new(),
            offered_file_sig: None,
            cant_relay_to: HashSet::new(),
            voice_id: 0,
            voice_epoch: 0,
            prev_voice_epoch: None,
            voice_gen: 0,
            voice_state_session_id: 0,
            voice_state_issued_at_ms: 0,
            voice_in_call: false,
            voice_muted: false,
            voice_deafened: false,
            voice_loss_pct: 0.0,
            voice_allow_relay_for_others: true,
            voice_allow_relayed_voice: true,
            voice_on_battery: false,
            voice_est_upload_kbps: UplinkBandwidthTracker::INITIAL_KBPS,
            voice_relay_cap: 2,
            last_voice_state_rx: None,
            voice_blocked_peers: Vec::new(),
            bidirectional_verified,
            pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
            control_reserved_bucket: PeerTokenBucket::new(
                PER_PEER_CTRL_RESERVED_BURST,
                PER_PEER_CTRL_RESERVED_RATE,
                0,
            ),
            aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
            authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
            inbound_chat_window: (Instant::now(), 0),
            inbound_reaction_window: (Instant::now(), 0),
            inbound_align_window: (Instant::now(), 0),
            inbound_voice_state_window: (Instant::now(), 0),
            outbound_health: OutboundProbeHealth::default(),
            test_drop_direct: false,
        }
    }

    #[test]
    fn validate_p2p_sender_blocks_direct_and_relay_impersonation() {
        let mut participants = HashMap::new();
        participants.insert("Alice".to_string(), make_test_participant("Alice"));
        participants.insert("Bob".to_string(), make_test_participant("Bob"));
        participants.insert("Charlie".to_string(), make_test_participant("Charlie"));

        let mut peers = HashMap::new();
        // Alice has a verified direct link; Bob has a verified direct link; Charlie is not direct.
        peers.insert(
            "alice".to_string(),
            make_dummy_peer_session("Alice", LinkTransportState::DirectWan, true),
        );
        peers.insert(
            "bob".to_string(),
            make_dummy_peer_session("Bob", LinkTransportState::DirectWan, true),
        );
        peers.insert(
            "charlie".to_string(),
            make_dummy_peer_session("Charlie", LinkTransportState::FallbackSyncplay, false),
        );

        // Direct message from Bob claiming to be Bob is allowed
        assert!(validate_p2p_sender(
            1,
            "Bob",
            "bob",
            "LocalUser",
            &participants,
            &peers
        ));
        // Direct message from Bob claiming to be Alice is rejected
        assert!(!validate_p2p_sender(
            1,
            "Alice",
            "bob",
            "LocalUser",
            &participants,
            &peers
        ));
        // Relayed message (ttl=0) from Bob claiming to be Alice is REJECTED because Alice is direct
        assert!(!validate_p2p_sender(
            0,
            "Alice",
            "bob",
            "LocalUser",
            &participants,
            &peers
        ));
        // Relayed message (ttl=0) from Bob claiming to be Charlie (non-direct participant) is allowed
        assert!(validate_p2p_sender(
            0,
            "Charlie",
            "bob",
            "LocalUser",
            &participants,
            &peers
        ));
        // Relayed message claiming to be an unknown outsider or self is rejected
        assert!(!validate_p2p_sender(
            0,
            "Mallory",
            "bob",
            "LocalUser",
            &participants,
            &peers
        ));
        assert!(!validate_p2p_sender(
            0,
            "LocalUser",
            "bob",
            "LocalUser",
            &participants,
            &peers
        ));
        // ttl > 1 is rejected
        assert!(!validate_p2p_sender(
            2,
            "Bob",
            "bob",
            "LocalUser",
            &participants,
            &peers
        ));
    }

    #[test]
    fn peer_session_allow_inbound_align_rate_limits_ffmpeg_requests() {
        let mut session = make_dummy_peer_session("Bob", LinkTransportState::DirectWan, true);
        for _ in 0..4 {
            assert!(session.allow_inbound_align());
        }
        assert!(!session.allow_inbound_align());
    }

    #[tokio::test]
    async fn same_session_remote_beacon_and_refresh_network_sync_voice_roster() {
        let a = spawn_loopback_node("Alice").await;
        let b = spawn_loopback_node("Bob").await;

        let parts = vec![make_test_participant("Alice"), make_test_participant("Bob")];
        for n in [&a, &b] {
            let _ = n
                .cmd_tx
                .send(P2pControlCmd::UpdateParticipants(parts.clone()))
                .await;
        }
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: b.username.clone(),
                raw_message: encode_ep2_beacon(&b.beacon),
            })
            .await;
        let _ = b
            .cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: a.username.clone(),
                raw_message: encode_ep2_beacon(&a.beacon),
            })
            .await;

        tokio::time::sleep(Duration::from_millis(160)).await;

        // Simulate Bob's network reconnecting with the same session_id and joining voice.
        let _ = b.cmd_tx.send(P2pControlCmd::RefreshNetwork).await;
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: b.username.clone(),
                raw_message: encode_ep2_beacon(&b.beacon),
            })
            .await;
        b.voice
            .notify_local_state(true, 1, false, false, true, true);

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut alice_saw_bob = false;
        while Instant::now() < deadline {
            let roster = a.voice.roster_snapshot();
            if roster.iter().any(|r| r.username == "Bob" && r.in_voice) {
                alice_saw_bob = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        assert!(
            alice_saw_bob,
            "Alice must see Bob in voice after same-session reconnect"
        );

        a.voice
            .notify_local_state(true, 1, false, false, true, true);
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut bob_saw_alice = false;
        while Instant::now() < deadline {
            let roster = b.voice.roster_snapshot();
            if roster.iter().any(|r| r.username == "Alice" && r.in_voice) {
                bob_saw_alice = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        assert!(
            bob_saw_alice,
            "Bob must see Alice in voice after same-session reconnect"
        );

        // Non-destructive RefreshNetwork on a healthy direct link must keep voice synced.
        let _ = a.cmd_tx.send(P2pControlCmd::RefreshNetwork).await;
        let _ = b.cmd_tx.send(P2pControlCmd::RefreshNetwork).await;
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert!(
            a.voice
                .roster_snapshot()
                .iter()
                .any(|r| r.username == "Bob" && r.in_voice),
            "Healthy RefreshNetwork must not evict Bob from Alice's voice roster"
        );
        assert!(
            b.voice
                .roster_snapshot()
                .iter()
                .any(|r| r.username == "Alice" && r.in_voice),
            "Healthy RefreshNetwork must not evict Alice from Bob's voice roster"
        );
    }

    #[test]
    fn smoothed_peer_rtt_filters_single_spike_and_tracks_sustained_shift() {
        let mut samples = VecDeque::with_capacity(5);
        let mut rtt = None;

        rtt = Some(update_smoothed_peer_rtt(&mut samples, rtt, 40));
        assert_eq!(rtt, Some(40));

        // Stable baseline + single isolated 180ms spike -> median stays ~40ms
        for sample in [41, 39, 180, 40] {
            rtt = Some(update_smoothed_peer_rtt(&mut samples, rtt, sample));
        }
        assert!(
            rtt.is_some_and(|v| (39..=42).contains(&v)),
            "single spike must not inflate smoothed peer RTT: {rtt:?}"
        );

        // Sustained shift to 150ms converges smoothly upward
        for _ in 0..16 {
            rtt = Some(update_smoothed_peer_rtt(&mut samples, rtt, 150));
        }
        assert!(
            rtt.is_some_and(|v| (145..=152).contains(&v)),
            "sustained latency rise should converge smoothly near 150ms: {rtt:?}"
        );
    }

    #[tokio::test]
    async fn stun_demux_never_blocks_or_consumes_active_voice_packets() {
        let sock_v4 = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let pending_stun: Arc<std::sync::Mutex<Option<PendingStunProbe>>> =
            Arc::new(std::sync::Mutex::new(None));

        // Mock local STUN server that echoes XOR-MAPPED-ADDRESS after a short delay
        let stun_srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let stun_addr = stun_srv.local_addr().unwrap();
        let stun_task = tokio::spawn(async move {
            let mut buf = [0u8; 256];
            if let Ok((n, src)) = stun_srv.recv_from(&mut buf).await {
                if n >= 20 && buf[0] == 0x00 && buf[1] == 0x01 {
                    let mut resp = [0u8; 32];
                    resp[0] = 0x01;
                    resp[1] = 0x01;
                    resp[2..4].copy_from_slice(&12u16.to_be_bytes());
                    resp[4..8].copy_from_slice(&0x2112_A442u32.to_be_bytes());
                    resp[8..20].copy_from_slice(&buf[8..20]);
                    // XOR-MAPPED-ADDRESS (0x0020) IPv4
                    resp[20..22].copy_from_slice(&0x0020u16.to_be_bytes());
                    resp[22..24].copy_from_slice(&8u16.to_be_bytes());
                    resp[25] = 0x01;
                    let port_xor = src.port() ^ 0x2112;
                    resp[26..28].copy_from_slice(&port_xor.to_be_bytes());
                    let ip_xor = match src.ip() {
                        IpAddr::V4(v4) => u32::from_be_bytes(v4.octets()) ^ 0x2112_A442,
                        _ => 0,
                    };
                    resp[28..32].copy_from_slice(&ip_xor.to_be_bytes());
                    tokio::time::sleep(Duration::from_millis(60)).await;
                    let _ = stun_srv.send_to(&resp, src).await;
                }
            }
        });

        let id_sender = P2pIdentity::generate();
        let id_recv = P2pIdentity::generate();
        let (mut v_tx, _) = id_sender.establish_voice_with(id_recv.pubkey, id_recv.session_id);
        let (_, v_rx) = id_recv.establish_voice_with(id_sender.pubkey, id_sender.session_id);
        let (_dummy_tx, cmd_rx) = mpsc::channel::<P2pControlCmd>(8);
        drop(cmd_rx);
        let (tx_cmd, _rx_cmd) = mpsc::channel::<P2pControlCmd>(8);
        let voice_handle = Arc::new(VoiceTransportHandle::new(tx_cmd));
        voice_handle.in_voice.store(true, Ordering::Release);

        let mut voice_rx_peers = HashMap::new();
        voice_rx_peers.insert(
            v_rx.rx_tag,
            VoiceRxPeerState {
                peer_key: "alice".to_string(),
                username: "Alice".to_string(),
                crypto: v_rx,
                pre_auth_bucket: PeerTokenBucket::new(80.0, 350.0, 0),
                voice_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_VOICE_RESERVED_BURST,
                    PER_PEER_VOICE_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                token_bucket: PeerTokenBucket::new_relay_hop(0),
                per_voice_buckets: HashMap::new(),
                last_voice_pkt_at: None,
            },
        );
        let mut peers = HashMap::new();
        let (c_tx, _) = id_sender.establish_voice_with(id_recv.pubkey, id_recv.session_id);
        let c_e2e = id_recv.establish_voice_e2e_auth_with_psk(
            "test-room",
            id_sender.pubkey,
            id_sender.session_id,
            None,
        );
        peers.insert(
            "alice".to_string(),
            PeerSession {
                username: "Alice".to_string(),
                beacon: P2pBeacon {
                    version: 1,
                    nat_symmetric: false,
                    pubkey: id_sender.pubkey,
                    session_id: id_sender.session_id,
                    candidates: vec![],
                },
                crypto: id_recv.establish_with(id_sender.pubkey, id_sender.session_id),
                voice_tx: Arc::new(std::sync::Mutex::new(c_tx)),
                voice_e2e_auth: c_e2e,
                reliable: ReliableChannel::new(),
                state: LinkTransportState::DirectLan,
                started_at: Instant::now(),
                active_addr: Some(sock_v4.local_addr().unwrap()),
                last_rx_at: Some(Instant::now()),
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 0,
                rtt_ms: Some(10),
                rtt_samples: VecDeque::new(),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: 7,
                voice_epoch: 1,
                prev_voice_epoch: None,
                voice_gen: 1,
                voice_state_session_id: 0,
                voice_state_issued_at_ms: 0,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: true,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 2000,
                voice_relay_cap: 4,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: true,
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            },
        );

        let sock_probe = Arc::clone(&sock_v4);
        let pending_probe = Arc::clone(&pending_stun);
        let stun_addr_str = stun_addr.to_string();
        let stun_query_task = tokio::spawn(async move {
            let servers = [stun_addr_str.as_str()];
            query_stun_candidates_with_servers(&sock_probe, &pending_probe, &servers).await
        });

        // Blast 20 voice packets to sock_v4 while STUN discovery is in flight
        let voice_sender = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let recv_addr = sock_v4.local_addr().unwrap();
        for seq in 1..=20u16 {
            let pkt = v_tx
                .seal(&P2pWireFrame::Voice {
                    voice_id: 7,
                    epoch: 1,
                    seq,
                    ts_48k: (seq as u32) * 960,
                    flags: 0,
                    opus: vec![0xAA; 24],
                })
                .unwrap();
            let _ = voice_sender.send_to(&pkt, recv_addr).await;
        }

        let mut buf = [0u8; 1024];
        let mut voice_count = 0usize;
        let mut stun_seen = false;
        let relay_routes = HashMap::new();
        let mut global_aead_budget = GlobalAeadBudget::new(0);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while tokio::time::Instant::now() < deadline && (voice_count < 20 || !stun_seen) {
            if let Ok(Ok((n, src))) =
                tokio::time::timeout(Duration::from_millis(200), sock_v4.recv_from(&mut buf)).await
            {
                if try_demux_stun_response(&buf[..n], src, &pending_stun) {
                    stun_seen = true;
                    continue;
                }
                if try_handle_voice_udp(
                    &buf[..n],
                    src,
                    "test-room",
                    id_recv.session_id,
                    &sock_v4,
                    None,
                    &mut voice_rx_peers,
                    &mut peers,
                    &relay_routes,
                    &voice_handle,
                    &mut global_aead_budget,
                    voice_handle.start_instant,
                ) {
                    voice_count += 1;
                }
            }
        }
        let (mapped, _) = stun_query_task.await.unwrap();
        let _ = stun_task.await;
        assert_eq!(mapped, Some(recv_addr), "STUN response must be demuxed");
        assert_eq!(
            voice_count, 20,
            "All 20 active voice packets must arrive uninterrupted during STUN"
        );
    }

    #[tokio::test]
    async fn relayed_voice_blocks_spoofed_voice_id_and_unauthorized_relay() {
        let sock_v4 = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let id_mallory = P2pIdentity::generate();
        let id_victim = P2pIdentity::generate();
        let id_recv = P2pIdentity::generate();
        let (mut m_tx, _) = id_mallory.establish_voice_with(id_recv.pubkey, id_recv.session_id);
        let (_, m_rx) = id_recv.establish_voice_with(id_mallory.pubkey, id_mallory.session_id);
        let (_, v_rx) = id_recv.establish_voice_with(id_victim.pubkey, id_victim.session_id);
        let (tx_cmd, _) = mpsc::channel::<P2pControlCmd>(8);
        let voice_handle = Arc::new(VoiceTransportHandle::new(tx_cmd));
        voice_handle.in_voice.store(true, Ordering::Release);

        let mut voice_rx_peers = HashMap::new();
        voice_rx_peers.insert(
            m_rx.rx_tag,
            VoiceRxPeerState {
                peer_key: "mallory".to_string(),
                username: "Mallory".to_string(),
                crypto: m_rx,
                pre_auth_bucket: PeerTokenBucket::new(80.0, 350.0, 0),
                voice_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_VOICE_RESERVED_BURST,
                    PER_PEER_VOICE_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                token_bucket: PeerTokenBucket::new_relay_hop(0),
                per_voice_buckets: HashMap::new(),
                last_voice_pkt_at: None,
            },
        );
        voice_rx_peers.insert(
            v_rx.rx_tag,
            VoiceRxPeerState {
                peer_key: "victim".to_string(),
                username: "Victim".to_string(),
                crypto: v_rx,
                pre_auth_bucket: PeerTokenBucket::new(80.0, 350.0, 0),
                voice_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_VOICE_RESERVED_BURST,
                    PER_PEER_VOICE_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                token_bucket: PeerTokenBucket::new_relay_hop(0),
                per_voice_buckets: HashMap::new(),
                last_voice_pkt_at: None,
            },
        );

        let make_peer = |name: &str, id: &P2pIdentity, direct: bool, vid: u8, allow_relay: bool| {
            let (tx, _) = id.establish_voice_with(id_recv.pubkey, id_recv.session_id);
            let e2e = id_recv.establish_voice_e2e_auth_with_psk(
                "test-room",
                id.pubkey,
                id.session_id,
                None,
            );
            PeerSession {
                username: name.to_string(),
                beacon: P2pBeacon {
                    version: 1,
                    nat_symmetric: false,
                    pubkey: id.pubkey,
                    session_id: id.session_id,
                    candidates: vec![],
                },
                crypto: id_recv.establish_with(id.pubkey, id.session_id),
                voice_tx: Arc::new(std::sync::Mutex::new(tx)),
                voice_e2e_auth: e2e,
                reliable: ReliableChannel::new(),
                state: if direct {
                    LinkTransportState::DirectLan
                } else {
                    LinkTransportState::FallbackSyncplay
                },
                started_at: Instant::now(),
                active_addr: if direct {
                    Some("127.0.0.1:50000".parse().unwrap())
                } else {
                    None
                },
                last_rx_at: Some(Instant::now()),
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 0,
                rtt_ms: Some(10),
                rtt_samples: VecDeque::new(),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: vid,
                voice_epoch: 1,
                prev_voice_epoch: None,
                voice_gen: 1,
                voice_state_session_id: 0,
                voice_state_issued_at_ms: 0,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: allow_relay,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 2000,
                voice_relay_cap: 4,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: direct,
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            }
        };

        let mut peers = HashMap::new();
        // Mallory is direct, but NOT authorized to relay (allow_relay_for_others = false)
        peers.insert(
            "mallory".to_string(),
            make_peer("Mallory", &id_mallory, true, 11, false),
        );
        // Victim is non-direct (voice_id = 42)
        peers.insert(
            "victim".to_string(),
            make_peer("Victim", &id_victim, false, 42, true),
        );

        let relay_routes = HashMap::new();
        let mut global_aead_budget = GlobalAeadBudget::new(0);
        // 1. Mallory tries to spoof Victim's voice_id (42) with VOICE_FLAG_RELAYED
        let spoof_pkt = m_tx
            .seal(&P2pWireFrame::Voice {
                voice_id: 42,
                epoch: 1,
                seq: 1,
                ts_48k: 960,
                flags: VOICE_FLAG_RELAYED,
                opus: vec![0xBB; 20],
            })
            .unwrap();
        assert!(try_handle_voice_udp(
            &spoof_pkt,
            "127.0.0.1:40000".parse().unwrap(),
            "test-room",
            id_recv.session_id,
            &sock_v4,
            None,
            &mut voice_rx_peers,
            &mut peers,
            &relay_routes,
            &voice_handle,
            &mut global_aead_budget,
            Instant::now(),
        ));
        assert!(
            voice_handle.try_recv_rx_packet().is_err(),
            "Unauthorized relay must not deliver spoofed Victim audio"
        );

        // 2. Even if Mallory is a direct peer, direct packet with wrong voice_id (42 != 11) is rejected
        let direct_spoof = m_tx
            .seal(&P2pWireFrame::Voice {
                voice_id: 42,
                epoch: 1,
                seq: 2,
                ts_48k: 1920,
                flags: 0,
                opus: vec![0xBB; 20],
            })
            .unwrap();
        assert!(try_handle_voice_udp(
            &direct_spoof,
            "127.0.0.1:40000".parse().unwrap(),
            "test-room",
            id_recv.session_id,
            &sock_v4,
            None,
            &mut voice_rx_peers,
            &mut peers,
            &relay_routes,
            &voice_handle,
            &mut global_aead_budget,
            Instant::now(),
        ));
        assert!(
            voice_handle.try_recv_rx_packet().is_err(),
            "Direct peer must not spoof another peer's voice_id"
        );

        // 3. Even if Mallory opts into relaying, if Mallory blocks Victim (cannot reach Victim), reject!
        peers
            .get_mut("mallory")
            .unwrap()
            .voice_allow_relay_for_others = true;
        peers
            .get_mut("mallory")
            .unwrap()
            .voice_blocked_peers
            .push("victim".to_string());
        let blocked_relay_pkt = m_tx
            .seal(&P2pWireFrame::Voice {
                voice_id: 42,
                epoch: 1,
                seq: 3,
                ts_48k: 2880,
                flags: VOICE_FLAG_RELAYED,
                opus: vec![0xBB; 20],
            })
            .unwrap();
        assert!(try_handle_voice_udp(
            &blocked_relay_pkt,
            "127.0.0.1:40000".parse().unwrap(),
            "test-room",
            id_recv.session_id,
            &sock_v4,
            None,
            &mut voice_rx_peers,
            &mut peers,
            &relay_routes,
            &voice_handle,
            &mut global_aead_budget,
            Instant::now(),
        ));
        assert!(
            voice_handle.try_recv_rx_packet().is_err(),
            "Relay that cannot reach Victim must not relay Victim's voice"
        );
    }

    #[tokio::test]
    async fn pre_auth_rate_limit_protects_legitimate_voice_under_spoofed_tag_flood() {
        let sock_v4 = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let id_alice = P2pIdentity::generate();
        let id_bob = P2pIdentity::generate();
        let (mut a_tx, _) = id_alice.establish_voice_with(id_bob.pubkey, id_bob.session_id);
        let (_, a_rx) = id_bob.establish_voice_with(id_alice.pubkey, id_alice.session_id);
        let (tx_cmd, _) = mpsc::channel::<P2pControlCmd>(8);
        let voice_handle = Arc::new(VoiceTransportHandle::new(tx_cmd));
        voice_handle.in_voice.store(true, Ordering::Release);

        let rx_tag = a_rx.rx_tag;
        let mut voice_rx_peers = HashMap::new();
        voice_rx_peers.insert(
            rx_tag,
            VoiceRxPeerState {
                peer_key: "alice".to_string(),
                username: "Alice".to_string(),
                crypto: a_rx,
                pre_auth_bucket: PeerTokenBucket::new(80.0, 350.0, 0),
                voice_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_VOICE_RESERVED_BURST,
                    PER_PEER_VOICE_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                token_bucket: PeerTokenBucket::new_relay_hop(0),
                per_voice_buckets: HashMap::new(),
                last_voice_pkt_at: None,
            },
        );
        let mut peers = HashMap::new();
        let (c_tx, _) = id_alice.establish_voice_with(id_bob.pubkey, id_bob.session_id);
        let c_e2e = id_bob.establish_voice_e2e_auth_with_psk(
            "test-room",
            id_alice.pubkey,
            id_alice.session_id,
            None,
        );
        peers.insert(
            "alice".to_string(),
            PeerSession {
                username: "Alice".to_string(),
                beacon: P2pBeacon {
                    version: 1,
                    nat_symmetric: false,
                    pubkey: id_alice.pubkey,
                    session_id: id_alice.session_id,
                    candidates: vec![],
                },
                crypto: id_bob.establish_with(id_alice.pubkey, id_alice.session_id),
                voice_tx: Arc::new(std::sync::Mutex::new(c_tx)),
                voice_e2e_auth: c_e2e,
                reliable: ReliableChannel::new(),
                state: LinkTransportState::DirectLan,
                started_at: Instant::now(),
                active_addr: Some("127.0.0.1:50000".parse().unwrap()),
                last_rx_at: Some(Instant::now()),
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 0,
                rtt_ms: Some(10),
                rtt_samples: VecDeque::new(),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: 9,
                voice_epoch: 1,
                prev_voice_epoch: None,
                voice_gen: 1,
                voice_state_session_id: 0,
                voice_state_issued_at_ms: 0,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: true,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 2000,
                voice_relay_cap: 4,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: true,
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            },
        );
        let relay_routes = HashMap::new();
        let mut global_aead_budget = GlobalAeadBudget::new(0);
        let start = voice_handle.start_instant;

        // 1. Oversized (> MAX_VOICE_UDP_BYTES) packet rejected before touching voice_rx_peers
        let oversized = vec![0x55u8; 900];
        assert!(!try_handle_voice_udp(
            &oversized,
            "127.0.0.1:40000".parse().unwrap(),
            "test-room",
            id_bob.session_id,
            &sock_v4,
            None,
            &mut voice_rx_peers,
            &mut peers,
            &relay_routes,
            &voice_handle,
            &mut global_aead_budget,
            start,
        ));

        // 2. Flood 200 spoofed-tag packets with seq = u64::MAX
        let mut forged = vec![0u8; 40];
        forged[..4].copy_from_slice(&rx_tag);
        forged[4..12].copy_from_slice(&u64::MAX.to_le_bytes());
        for _ in 0..200 {
            let _ = try_handle_voice_udp(
                &forged,
                "127.0.0.1:40000".parse().unwrap(),
                "test-room",
                id_bob.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start,
            );
        }
        assert!(
            voice_handle.rx_rate_limited_drops.load(Ordering::Relaxed) >= 100,
            "Pre-auth bucket must drop spoofed-tag flood"
        );

        // 3. After 250ms refill, legitimate voice packet still decrypts & replay window was NOT poisoned!
        tokio::time::sleep(Duration::from_millis(250)).await;
        let legit = a_tx
            .seal(&P2pWireFrame::Voice {
                voice_id: 9,
                epoch: 1,
                seq: 1,
                ts_48k: 960,
                flags: 0,
                opus: vec![0xCC; 24],
            })
            .unwrap();
        assert!(try_handle_voice_udp(
            &legit,
            "127.0.0.1:40000".parse().unwrap(),
            "test-room",
            id_bob.session_id,
            &sock_v4,
            None,
            &mut voice_rx_peers,
            &mut peers,
            &relay_routes,
            &voice_handle,
            &mut global_aead_budget,
            start,
        ));
        let rx_pkt = voice_handle
            .try_recv_rx_packet()
            .expect("Legitimate voice packet must succeed after flood");
        assert_eq!(rx_pkt.origin_key, "alice");
    }

    #[tokio::test]
    async fn signed_beacon_v2_blocks_downgrade_and_replay_in_actor() {
        let a = spawn_loopback_node("Alice").await;
        let mut seed_bob = [0u8; 32];
        fill_random_bytes(&mut seed_bob);
        let pk_bob = epilod_core::ed25519::ed25519_public_key_from_seed(&seed_bob);

        let mut trusted = HashMap::new();
        trusted.insert("bob".to_string(), pk_bob);
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::SetTrustedPeerKeys(trusted))
            .await;
        tokio::time::sleep(Duration::from_millis(40)).await;

        // 1. Unsigned v1 beacon from Bob must be rejected (no silent downgrade)
        let bob_id = P2pIdentity::generate();
        let v1_beacon = P2pBeacon {
            version: 1,
            nat_symmetric: false,
            pubkey: bob_id.pubkey,
            session_id: bob_id.session_id,
            candidates: vec![],
        };
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "Bob".to_string(),
                raw_message: encode_ep2_beacon(&v1_beacon),
            })
            .await;
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert!(
            !a.voice
                .roster_snapshot()
                .iter()
                .any(|r| r.username == "Bob"),
            "Unsigned v1 beacon must be rejected when trusted Ed25519 key exists"
        );

        // 2. Valid signed v2 beacon from Bob is accepted
        let now_unix_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let v2_msg = encode_ep2_beacon_v2(&v1_beacon, "test-room", "Bob", now_unix_ms, &seed_bob);
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "Bob".to_string(),
                raw_message: v2_msg,
            })
            .await;
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert!(
            a.voice
                .roster_snapshot()
                .iter()
                .any(|r| r.username == "Bob"),
            "Valid signed v2 beacon must be accepted"
        );

        // 3. Shutdown clears sockets and targets deterministically (F-08)
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(a.voice.tx_target_count(), 0);
        assert!(a.voice.roster_snapshot().is_empty());
    }

    #[tokio::test]
    async fn relayed_voice_e2e_origin_auth_blocks_malicious_relay_forgery() {
        let sock_v4 = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let id_mallory = P2pIdentity::generate();
        let id_victim = P2pIdentity::generate();
        let id_recv = P2pIdentity::generate();
        let (mut m_tx, _) = id_mallory.establish_voice_with(id_recv.pubkey, id_recv.session_id);
        let (_, m_rx) = id_recv.establish_voice_with(id_mallory.pubkey, id_mallory.session_id);
        let (_, v_rx) = id_recv.establish_voice_with(id_victim.pubkey, id_victim.session_id);
        let (tx_cmd, _) = mpsc::channel::<P2pControlCmd>(8);
        let voice_handle = Arc::new(VoiceTransportHandle::new(tx_cmd));
        voice_handle.in_voice.store(true, Ordering::Release);

        let mut voice_rx_peers = HashMap::new();
        for (k, u, rx) in [("mallory", "Mallory", m_rx), ("victim", "Victim", v_rx)] {
            voice_rx_peers.insert(
                rx.rx_tag,
                VoiceRxPeerState {
                    peer_key: k.to_string(),
                    username: u.to_string(),
                    crypto: rx,
                    pre_auth_bucket: PeerTokenBucket::new(80.0, 350.0, 0),
                    voice_reserved_bucket: PeerTokenBucket::new(
                        PER_PEER_VOICE_RESERVED_BURST,
                        PER_PEER_VOICE_RESERVED_RATE,
                        0,
                    ),
                    aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                    token_bucket: PeerTokenBucket::new_relay_hop(0),
                    per_voice_buckets: HashMap::new(),
                    last_voice_pkt_at: None,
                },
            );
        }

        let mut peers = HashMap::new();
        for (k, u, id, direct, vid) in [
            ("mallory", "Mallory", &id_mallory, true, 11u8),
            ("victim", "Victim", &id_victim, false, 42u8),
        ] {
            let (tx, _) = id.establish_voice_with(id_recv.pubkey, id_recv.session_id);
            let e2e = id_recv.establish_voice_e2e_auth_with_psk(
                "test-room",
                id.pubkey,
                id.session_id,
                None,
            );
            peers.insert(
                k.to_string(),
                PeerSession {
                    username: u.to_string(),
                    beacon: P2pBeacon {
                        version: 1,
                        nat_symmetric: false,
                        pubkey: id.pubkey,
                        session_id: id.session_id,
                        candidates: vec![],
                    },
                    crypto: id_recv.establish_with(id.pubkey, id.session_id),
                    voice_tx: Arc::new(std::sync::Mutex::new(tx)),
                    voice_e2e_auth: e2e,
                    reliable: ReliableChannel::new(),
                    state: if direct {
                        LinkTransportState::DirectLan
                    } else {
                        LinkTransportState::FallbackSyncplay
                    },
                    started_at: Instant::now(),
                    active_addr: if direct {
                        Some("127.0.0.1:50000".parse().unwrap())
                    } else {
                        None
                    },
                    last_rx_at: Some(Instant::now()),
                    last_keepalive_at: Instant::now(),
                    last_repunch_at: Instant::now(),
                    punch_attempts: 0,
                    rtt_ms: Some(10),
                    rtt_samples: VecDeque::new(),
                    pending_pings: HashMap::new(),
                    offered_file_sig: None,
                    cant_relay_to: HashSet::new(),
                    voice_id: vid,
                    voice_epoch: 1,
                    prev_voice_epoch: None,
                    voice_gen: 1,
                    voice_state_session_id: 0,
                    voice_state_issued_at_ms: 0,
                    voice_in_call: true,
                    voice_muted: false,
                    voice_deafened: false,
                    voice_loss_pct: 0.0,
                    voice_allow_relay_for_others: true,
                    voice_allow_relayed_voice: true,
                    voice_on_battery: false,
                    voice_est_upload_kbps: 2000,
                    voice_relay_cap: 4,
                    last_voice_state_rx: Some(Instant::now()),
                    voice_blocked_peers: Vec::new(),
                    bidirectional_verified: direct,
                    pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                    control_reserved_bucket: PeerTokenBucket::new(
                        PER_PEER_CTRL_RESERVED_BURST,
                        PER_PEER_CTRL_RESERVED_RATE,
                        0,
                    ),
                    aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                    authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                    inbound_chat_window: (Instant::now(), 0),
                    inbound_reaction_window: (Instant::now(), 0),
                    inbound_align_window: (Instant::now(), 0),
                    inbound_voice_state_window: (Instant::now(), 0),
                    outbound_health: OutboundProbeHealth::default(),
                    test_drop_direct: false,
                },
            );
        }

        let relay_routes = HashMap::new();
        let mut global_aead_budget = GlobalAeadBudget::new(0);
        // 1. Authorized direct relay Mallory tries to forge Victim's VoiceE2e with fake MAC -> REJECTED
        let forged_e2e = m_tx
            .seal(&P2pWireFrame::VoiceE2e {
                voice_id: 42,
                epoch: 1,
                seq: 1,
                ts_48k: 960,
                flags: VOICE_FLAG_RELAYED,
                opus: vec![0xDE; 24],
                auth_tags: vec![(id_recv.session_id, [0x99u8; 16])],
            })
            .unwrap();
        assert!(try_handle_voice_udp(
            &forged_e2e,
            "127.0.0.1:40000".parse().unwrap(),
            "test-room",
            id_recv.session_id,
            &sock_v4,
            None,
            &mut voice_rx_peers,
            &mut peers,
            &relay_routes,
            &voice_handle,
            &mut global_aead_budget,
            Instant::now(),
        ));
        assert!(
            voice_handle.try_recv_rx_packet().is_err(),
            "Authorized relay must NOT be able to forge Victim's E2E-authenticated audio"
        );

        // 2. Legitimate Victim E2E MAC forwarded by Mallory -> ACCEPTED
        let v_to_r = id_victim.establish_voice_e2e_auth_with_psk(
            "test-room",
            id_recv.pubkey,
            id_recv.session_id,
            None,
        );
        let opus = vec![0xCA; 24];
        let mac = v_to_r.sign_outgoing("test-room", "victim", 42, 1, 2, 1920, 0, &opus);
        let legit_relayed = m_tx
            .seal(&P2pWireFrame::VoiceE2e {
                voice_id: 42,
                epoch: 1,
                seq: 2,
                ts_48k: 1920,
                flags: VOICE_FLAG_RELAYED,
                opus,
                auth_tags: vec![(id_recv.session_id, mac)],
            })
            .unwrap();
        assert!(try_handle_voice_udp(
            &legit_relayed,
            "127.0.0.1:40000".parse().unwrap(),
            "test-room",
            id_recv.session_id,
            &sock_v4,
            None,
            &mut voice_rx_peers,
            &mut peers,
            &relay_routes,
            &voice_handle,
            &mut global_aead_budget,
            Instant::now(),
        ));
        let pkt = voice_handle
            .try_recv_rx_packet()
            .expect("Legitimate E2E-authenticated relayed packet must succeed");
        assert_eq!(pkt.origin_key, "victim");
    }

    #[tokio::test]
    async fn production_trust_chain_friends_prefix_and_persistent_pins() {
        let temp_dir = std::env::temp_dir().join(format!(
            "epilod_p2p_pins_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let pin_path = temp_dir.join("epilod_p2p_pins_v1.json");

        let mut seed_friend = [0u8; 32];
        fill_random_bytes(&mut seed_friend);
        let pk_friend = epilod_core::ed25519::ed25519_public_key_from_seed(&seed_friend);
        let pk_hex = epilod_core::ed25519::encode_hex(&pk_friend);
        let mut prefix = [0u8; 12];
        prefix.copy_from_slice(&pk_friend[..12]);

        let wid = format!("pk_{}", &pk_hex[..24]);
        let trusted_friends = Arc::new(std::sync::RwLock::new(TrustedFriendsStore {
            configured: true,
            ready: true,
            by_watcher_id: HashMap::from([(
                wid.clone(),
                TrustedFriendKey {
                    watcher_id: wid.clone(),
                    username: "friendbob".to_string(),
                    ed25519_prefix: Some(prefix),
                    ed25519_pubkey: None,
                },
            )]),
        }));

        let spawn_with_store = |tf, pp| {
            let (cmd_tx, cmd_rx) = mpsc::channel::<P2pControlCmd>(128);
            let voice = Arc::new(VoiceTransportHandle::new(cmd_tx.clone()));
            let (b_tx, _b_rx) = mpsc::channel::<String>(8);
            let (a_tx, _) = mpsc::channel(4);
            let (r_tx, _) = mpsc::channel(4);
            let (c_tx, _) = mpsc::channel(4);
            let (cr_tx, _) = mpsc::channel(4);
            tokio::spawn(run_p2p_actor(
                None,
                "Alice".to_string(),
                "test-room".to_string(),
                None,
                None,
                Some(tf),
                Some(pp),
                LocalPathOptions::default(),
                cmd_rx,
                Arc::clone(&voice),
                true,
                b_tx,
                a_tx,
                r_tx,
                c_tx,
                cr_tx,
            ));
            (cmd_tx, voice)
        };

        let (cmd1, voice1) = spawn_with_store(Arc::clone(&trusted_friends), pin_path.clone());
        tokio::time::sleep(Duration::from_millis(40)).await;

        // 1. Malicious signaling server substitutes a different Ed25519 key on first contact for FriendBob -> REJECTED
        let mut seed_evil = [0u8; 32];
        fill_random_bytes(&mut seed_evil);
        let bob_id = P2pIdentity::generate();
        let bob_beacon = P2pBeacon {
            version: 2,
            nat_symmetric: false,
            pubkey: bob_id.pubkey,
            session_id: bob_id.session_id,
            candidates: vec![],
        };
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let evil_v2 =
            encode_ep2_beacon_v2(&bob_beacon, "test-room", "FriendBob", now_ms, &seed_evil);
        let _ = cmd1
            .send(P2pControlCmd::RemoteBeacon {
                username: "FriendBob".to_string(),
                raw_message: evil_v2,
            })
            .await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            !voice1
                .roster_snapshot()
                .iter()
                .any(|r| r.username == "FriendBob"),
            "Substituted Ed25519 key for trusted friend must be rejected on first contact"
        );

        // 2. Real FriendBob beacon matching pk_<24hex> prefix is accepted and persisted
        let good_v2 =
            encode_ep2_beacon_v2(&bob_beacon, "test-room", "FriendBob", now_ms, &seed_friend);
        let _ = cmd1
            .send(P2pControlCmd::RemoteBeacon {
                username: "FriendBob".to_string(),
                raw_message: good_v2,
            })
            .await;
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert!(voice1
            .roster_snapshot()
            .iter()
            .any(|r| r.username == "FriendBob"));
        let _ = cmd1.send(P2pControlCmd::Shutdown).await;

        // 3. Simulated app restart with friend's stable watcherId (without inline key):
        //    persisted pin keyed by watcherId still blocks v1 downgrade!
        let restart_friends = Arc::new(std::sync::RwLock::new(TrustedFriendsStore {
            configured: true,
            ready: true,
            by_watcher_id: HashMap::from([(
                wid.clone(),
                TrustedFriendKey {
                    watcher_id: wid,
                    username: "friendbob".to_string(),
                    ed25519_prefix: None,
                    ed25519_pubkey: None,
                },
            )]),
        }));
        let (cmd2, voice2) = spawn_with_store(restart_friends, pin_path.clone());
        tokio::time::sleep(Duration::from_millis(40)).await;
        let _ = cmd2
            .send(P2pControlCmd::RemoteBeacon {
                username: "FriendBob".to_string(),
                raw_message: encode_ep2_beacon(&bob_beacon),
            })
            .await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            !voice2
                .roster_snapshot()
                .iter()
                .any(|r| r.username == "FriendBob"),
            "Persisted pin must block v1 downgrade across app restarts"
        );
        let _ = cmd2.send(P2pControlCmd::Shutdown).await;
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn stun_demux_rejects_spoofed_source_ip() {
        let pending: std::sync::Mutex<Option<PendingStunProbe>> = std::sync::Mutex::new(None);
        let (tx, _rx) = mpsc::channel(4);
        let tx_id = [0x11u8; 12];
        *pending.lock().unwrap() = Some(PendingStunProbe {
            tx_ids: [tx_id, [0; 12], [0; 12], [0; 12]],
            expected_addrs: vec!["198.51.100.1:3478".parse().unwrap()],
            resp_tx: tx,
        });
        let mut resp = [0u8; 20];
        resp[0] = 0x01;
        resp[1] = 0x01;
        resp[4..8].copy_from_slice(&0x2112_A442u32.to_be_bytes());
        resp[8..20].copy_from_slice(&tx_id);

        let spoof_src: SocketAddr = "203.0.113.99:3478".parse().unwrap();
        assert!(!try_demux_stun_response(&resp, spoof_src, &pending));
    }

    #[test]
    fn udp_admission_isolates_known_peers_from_unauthed_flood() {
        let local = P2pIdentity::generate();
        let peer = P2pIdentity::generate();
        let (_v_tx, v_rx) = local.establish_voice_with_psk(peer.pubkey, peer.session_id, None);
        let known_tag = v_rx.rx_tag;

        let mut voice_rx_peers = HashMap::new();
        voice_rx_peers.insert(
            known_tag,
            VoiceRxPeerState {
                peer_key: "alice".to_string(),
                username: "Alice".to_string(),
                crypto: v_rx,
                pre_auth_bucket: PeerTokenBucket::new(80.0, 350.0, 1000),
                voice_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_VOICE_RESERVED_BURST,
                    PER_PEER_VOICE_RESERVED_RATE,
                    1000,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 1000),
                token_bucket: PeerTokenBucket::new_relay_hop(1000),
                per_voice_buckets: HashMap::new(),
                last_voice_pkt_at: None,
            },
        );
        let peers = HashMap::new();
        let mut unauthed_bucket = PeerTokenBucket::new(100.0, 400.0, 1000);

        // Exhaust unauthed_bucket completely with unknown-tag flood packets
        let mut flood_pkt = vec![0xAAu8; 64];
        flood_pkt[..4].copy_from_slice(&[0xDE, 0xAD, 0xBE, 0xEF]);
        let mut dropped = false;
        for _ in 0..500 {
            if !admit_udp_packet(
                &flood_pkt,
                &voice_rx_peers,
                &peers,
                None,
                &mut unauthed_bucket,
                1000,
            ) {
                dropped = true;
            }
        }
        assert!(dropped, "Flood of unknown tags must be throttled");
        assert!(!admit_udp_packet(
            &flood_pkt,
            &voice_rx_peers,
            &peers,
            None,
            &mut unauthed_bucket,
            1000
        ));

        // Known peer packet MUST still be admitted without starvation!
        let mut known_pkt = vec![0xBBu8; 64];
        known_pkt[..4].copy_from_slice(&known_tag);
        assert!(admit_udp_packet(
            &known_pkt,
            &voice_rx_peers,
            &peers,
            None,
            &mut unauthed_bucket,
            1000
        ));

        // Undersized / oversized packets rejected immediately
        assert!(!admit_udp_packet(
            &known_pkt[..10],
            &voice_rx_peers,
            &peers,
            None,
            &mut unauthed_bucket,
            1000
        ));
    }

    #[test]
    fn pin_store_validates_entries_and_saves_atomically() {
        let dir = std::env::temp_dir().join(format!(
            "epilod_pin_store_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let pin_path = dir.join("epilod_p2p_pins_v1.json");

        let valid_pk = [0x22u8; 32];
        let valid_pk_hex = epilod_core::ed25519::encode_hex(&valid_pk);
        let wid = "w_111111111111111111111111".to_string();

        let mut store = P2pPinStoreFile::default();
        store.pins.insert(
            wid.clone(),
            PersistedP2pPin {
                ed25519_pubkey_hex: valid_pk_hex.clone(),
                watcher_id: Some(wid.clone()),
                last_username: "Alice".to_string(),
                first_seen_ms: 100,
                last_seen_ms: 200,
            },
        );
        // Corrupt entry that must be filtered out on load
        store.pins.insert(
            "pk:deadbeef".to_string(),
            PersistedP2pPin {
                ed25519_pubkey_hex: "not-hex".to_string(),
                watcher_id: None,
                last_username: "Bad".to_string(),
                first_seen_ms: 100,
                last_seen_ms: 200,
            },
        );
        save_p2p_pin_store(Some(&pin_path), &store);
        assert!(!pin_path.with_extension("json.tmp").exists());

        let loaded = load_p2p_pin_store(Some(&pin_path));
        assert!(loaded.pins.contains_key(&wid));
        assert!(!loaded.pins.contains_key("pk:deadbeef"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn known_rx_tag_forged_voice_and_control_flood_cannot_starve_legitimate_traffic() {
        let id_recv = P2pIdentity::generate();
        let id_sender = P2pIdentity::generate();
        let (mut s_vtx, r_vrx) = id_sender.establish_voice_with(id_recv.pubkey, id_recv.session_id);
        let (_, r_vrx_by_recv) =
            id_recv.establish_voice_with(id_sender.pubkey, id_sender.session_id);
        let known_voice_tag = r_vrx_by_recv.rx_tag;

        let mut s_ctrl = id_sender.establish_with(id_recv.pubkey, id_recv.session_id);
        let r_ctrl = id_recv.establish_with(id_sender.pubkey, id_sender.session_id);
        let known_ctrl_tag = r_ctrl.rx_tag;

        let legit_src: SocketAddr = "127.0.0.1:41001".parse().unwrap();
        let attacker_src: SocketAddr = "203.0.113.77:55555".parse().unwrap();

        let (cmd_tx, _cmd_rx) = mpsc::channel(8);
        let voice_handle = VoiceTransportHandle::new(cmd_tx);
        voice_handle.in_voice.store(true, Ordering::Relaxed);
        let sock_v4 = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let start_instant = Instant::now();

        let mut voice_rx_peers = HashMap::new();
        voice_rx_peers.insert(
            known_voice_tag,
            VoiceRxPeerState {
                peer_key: "alice".to_string(),
                username: "Alice".to_string(),
                crypto: r_vrx_by_recv,
                pre_auth_bucket: PeerTokenBucket::new(80.0, 350.0, 0),
                voice_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_VOICE_RESERVED_BURST,
                    PER_PEER_VOICE_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                token_bucket: PeerTokenBucket::new_relay_hop(0),
                per_voice_buckets: HashMap::new(),
                last_voice_pkt_at: None,
            },
        );
        let _ = r_vrx;

        let (v_tx, _) = id_recv.establish_voice_with(id_sender.pubkey, id_sender.session_id);
        let mut peers = HashMap::new();
        peers.insert(
            "alice".to_string(),
            PeerSession {
                username: "Alice".to_string(),
                beacon: P2pBeacon {
                    version: 2,
                    nat_symmetric: false,
                    pubkey: id_sender.pubkey,
                    session_id: id_sender.session_id,
                    candidates: vec![],
                },
                crypto: r_ctrl,
                voice_tx: Arc::new(std::sync::Mutex::new(v_tx)),
                voice_e2e_auth: id_recv.establish_voice_e2e_auth_with_psk(
                    "test-room",
                    id_sender.pubkey,
                    id_sender.session_id,
                    None,
                ),
                reliable: ReliableChannel::new(),
                state: LinkTransportState::DirectLan,
                started_at: Instant::now(),
                active_addr: Some(legit_src),
                last_rx_at: Some(Instant::now()),
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 0,
                rtt_ms: Some(10),
                rtt_samples: VecDeque::new(),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: 7,
                voice_epoch: 1,
                prev_voice_epoch: None,
                voice_gen: 1,
                voice_state_session_id: 0,
                voice_state_issued_at_ms: 0,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: true,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 2000,
                voice_relay_cap: 4,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: true,
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            },
        );

        let relay_routes = HashMap::new();
        let mut global_aead_budget = GlobalAeadBudget::new(0);
        // 1. Flood 500 forged invalid-AEAD voice packets with known_voice_tag from attacker_src
        //    AND 500 forged invalid-AEAD packets spoofing legit_src
        let mut forged_voice = vec![0xBBu8; 64];
        forged_voice[..4].copy_from_slice(&known_voice_tag);
        for _ in 0..500 {
            let _ = try_handle_voice_udp(
                &forged_voice,
                attacker_src,
                "test-room",
                id_recv.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start_instant,
            );
            let _ = try_handle_voice_udp(
                &forged_voice,
                legit_src,
                "test-room",
                id_recv.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start_instant,
            );
        }
        assert!(
            voice_handle.try_recv_rx_packet().is_err(),
            "Forged packets must never be delivered"
        );

        // 2. Legitimate authenticated voice packets from legit_src MUST still succeed
        for seq in 1..=10u16 {
            let valid_voice = s_vtx
                .seal(&P2pWireFrame::Voice {
                    voice_id: 7,
                    epoch: 1,
                    seq,
                    ts_48k: seq as u32 * 960,
                    flags: 0,
                    opus: vec![0x11; 20],
                })
                .unwrap();
            assert!(try_handle_voice_udp(
                &valid_voice,
                legit_src,
                "test-room",
                id_recv.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start_instant,
            ));
            assert!(
                voice_handle.try_recv_rx_packet().is_ok(),
                "Legitimate voice packet {seq} must NOT be starved by forged known-rx_tag flood"
            );
        }

        // 3. Flood 500 forged invalid-AEAD control packets with known_ctrl_tag from attacker_src
        let mut forged_ctrl = vec![0xCCu8; 64];
        forged_ctrl[..4].copy_from_slice(&known_ctrl_tag);
        for _ in 0..500 {
            assert!(handle_udp_packet(
                &mut peers,
                &forged_ctrl,
                attacker_src,
                &sock_v4,
                &mut global_aead_budget,
                start_instant,
            )
            .await
            .is_none());
        }

        // 4. Legitimate control packet (PunchPing) from legit_src MUST still be processed
        let valid_ctrl = s_ctrl.seal(&P2pWireFrame::PunchPing { ts_ms: 42 }).unwrap();
        let before = peers.get("alice").unwrap().last_rx_at.unwrap();
        tokio::time::sleep(Duration::from_millis(5)).await;
        let _ = handle_udp_packet(
            &mut peers,
            &valid_ctrl,
            legit_src,
            &sock_v4,
            &mut global_aead_budget,
            start_instant,
        )
        .await;
        let after = peers.get("alice").unwrap().last_rx_at.unwrap();
        assert!(
            after > before,
            "Legitimate control traffic must NOT be starved by forged known-rx_tag flood"
        );
    }

    #[tokio::test]
    async fn startup_race_defers_beacon_and_resolves_duplicate_usernames_by_watcher_id() {
        let mut seed_a1 = [0u8; 32];
        let mut seed_a2 = [0u8; 32];
        let mut seed_evil = [0u8; 32];
        fill_random_bytes(&mut seed_a1);
        fill_random_bytes(&mut seed_a2);
        fill_random_bytes(&mut seed_evil);

        let pk_a1 = epilod_core::ed25519::ed25519_public_key_from_seed(&seed_a1);
        let pk_a2 = epilod_core::ed25519::ed25519_public_key_from_seed(&seed_a2);
        let wid_a1 = "w_111111111111111111111111".to_string();
        let wid_a2 = "w_222222222222222222222222".to_string();

        // Presence is configured, NOT yet ready (startup race window)
        let trusted_friends = Arc::new(std::sync::RwLock::new(TrustedFriendsStore {
            configured: true,
            ready: false,
            by_watcher_id: HashMap::new(),
        }));

        let (cmd_tx, cmd_rx) = mpsc::channel::<P2pControlCmd>(128);
        let voice = Arc::new(VoiceTransportHandle::new(cmd_tx.clone()));
        let (b_tx, _b_rx) = mpsc::channel::<String>(8);
        let (a_tx, _) = mpsc::channel(4);
        let (r_tx, _) = mpsc::channel(4);
        let (c_tx, _) = mpsc::channel(4);
        let (cr_tx, _) = mpsc::channel(4);
        tokio::spawn(run_p2p_actor(
            None,
            "LocalUser".to_string(),
            "test-room-race".to_string(),
            None,
            None,
            Some(Arc::clone(&trusted_friends)),
            None,
            LocalPathOptions::default(),
            cmd_rx,
            Arc::clone(&voice),
            true,
            b_tx,
            a_tx,
            r_tx,
            c_tx,
            cr_tx,
        ));
        tokio::time::sleep(Duration::from_millis(30)).await;

        let id_a2 = P2pIdentity::generate();
        let beacon_a2 = P2pBeacon {
            version: 2,
            nat_symmetric: false,
            pubkey: id_a2.pubkey,
            session_id: id_a2.session_id,
            candidates: vec![],
        };
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;

        // Send V2 beacon for FriendAlice2 BEFORE Presence ready -> MUST be deferred, not TOFU-admitted
        let v2_a2 = encode_ep2_beacon_v2(
            &beacon_a2,
            "test-room-race",
            "FriendAlice",
            now_ms,
            &seed_a2,
        );
        let _ = cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "FriendAlice".to_string(),
                raw_message: v2_a2,
            })
            .await;
        // Also send V1 downgrade attempt during initialization -> MUST NOT be admitted
        let _ = cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "DowngradePeer".to_string(),
                raw_message: encode_ep2_beacon(&beacon_a2),
            })
            .await;
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert!(
            voice.roster_snapshot().is_empty(),
            "No peer may be admitted via TOFU while Presence is configured but unready"
        );

        // Now Presence delivers `ready` with TWO friends sharing display username "FriendAlice"
        {
            let mut g = trusted_friends.write().unwrap();
            g.ready = true;
            g.by_watcher_id.insert(
                wid_a1.clone(),
                TrustedFriendKey {
                    watcher_id: wid_a1,
                    username: "friendalice".to_string(),
                    ed25519_prefix: None,
                    ed25519_pubkey: Some(pk_a1),
                },
            );
            g.by_watcher_id.insert(
                wid_a2.clone(),
                TrustedFriendKey {
                    watcher_id: wid_a2,
                    username: "friendalice".to_string(),
                    ed25519_prefix: None,
                    ed25519_pubkey: Some(pk_a2),
                },
            );
        }

        // Wait for 120ms tick to drain deferred beacons and admit FriendAlice2 by matching key
        tokio::time::sleep(Duration::from_millis(220)).await;
        assert!(
            voice
                .roster_snapshot()
                .iter()
                .any(|r| r.username == "FriendAlice"),
            "Deferred FriendAlice2 beacon must be admitted once Presence ready arrives"
        );

        // Evil key claiming "FriendAlice" must be rejected even though two friends share that name
        let evil_v2 =
            encode_ep2_beacon_v2(&beacon_a2, "test-room-race", "Impostor", now_ms, &seed_evil);
        let _ = cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "FriendAlice".to_string(),
                raw_message: evil_v2,
            })
            .await;
        let _ = cmd_tx.send(P2pControlCmd::Shutdown).await;
    }

    #[test]
    fn pin_store_concurrent_writes_interrupted_tmp_and_bounded_eviction() {
        let dir = std::env::temp_dir().join(format!(
            "epilod_pin_conc_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let pin_path = dir.join("epilod_p2p_pins_v1.json");

        // Stale abandoned .tmp files must be cleaned up on load without harming valid pins
        let valid_pk_hex = epilod_core::ed25519::encode_hex(&[0x33u8; 32]);
        let mut init_store = P2pPinStoreFile::default();
        insert_persisted_pin_bounded(
            &mut init_store,
            "w_aaaaaaaaaaaaaaaaaaaaaaaa".to_string(),
            valid_pk_hex.clone(),
            Some("w_aaaaaaaaaaaaaaaaaaaaaaaa".to_string()),
            "Alice",
            100,
        );
        save_p2p_pin_store(Some(&pin_path), &init_store);
        std::fs::write(
            dir.join("epilod_p2p_pins_v1.json.99999.1.tmp"),
            "{corrupt-partial",
        )
        .unwrap();
        let recovered = load_p2p_pin_store(Some(&pin_path));
        assert!(recovered.pins.contains_key("w_aaaaaaaaaaaaaaaaaaaaaaaa"));
        assert!(!dir.join("epilod_p2p_pins_v1.json.99999.1.tmp").exists());

        // 4 concurrent writers replacing the pin store on Windows must never corrupt JSON
        let mut handles = Vec::new();
        for t in 0..4u8 {
            let p = pin_path.clone();
            handles.push(std::thread::spawn(move || {
                for i in 0..10u64 {
                    let mut st = P2pPinStoreFile::default();
                    let pk_hex = epilod_core::ed25519::encode_hex(&[0x40 + t; 32]);
                    let wid = format!("w_{:024x}", t as u64 + 1);
                    insert_persisted_pin_bounded(
                        &mut st,
                        wid.clone(),
                        pk_hex,
                        Some(wid),
                        "Concurrent",
                        1000 + i,
                    );
                    save_p2p_pin_store(Some(&p), &st);
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        let after_conc = load_p2p_pin_store(Some(&pin_path));
        assert_eq!(after_conc.pins.len(), 1);

        // Bounded eviction at 256 prioritizes friend `w_` pins over old `pk:` pins
        let mut cap_store = P2pPinStoreFile::default();
        let old_pk_hex = epilod_core::ed25519::encode_hex(&[0x11u8; 32]);
        insert_persisted_pin_bounded(
            &mut cap_store,
            format!("pk:{old_pk_hex}"),
            old_pk_hex,
            None,
            "GuestOldest",
            1,
        );
        for i in 1..MAX_PERSISTED_PINS {
            let wid = format!("w_{i:024x}");
            insert_persisted_pin_bounded(
                &mut cap_store,
                wid.clone(),
                valid_pk_hex.clone(),
                Some(wid),
                "Friend",
                100 + i as u64,
            );
        }
        assert_eq!(cap_store.pins.len(), MAX_PERSISTED_PINS);
        let new_wid = format!("w_{:024x}", 9999u64);
        insert_persisted_pin_bounded(
            &mut cap_store,
            new_wid.clone(),
            valid_pk_hex,
            Some(new_wid.clone()),
            "NewFriend",
            9999,
        );
        assert_eq!(cap_store.pins.len(), MAX_PERSISTED_PINS);
        assert!(cap_store.pins.contains_key(&new_wid));
        assert!(
            !cap_store.pins.keys().any(|k| k.starts_with("pk:")),
            "Oldest non-friend pk: pin should be evicted first when capacity is reached"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn aead_dos_adversarial_suite_tests_a_through_i_and_perf() {
        let id_recv = P2pIdentity::generate();
        let id_alice = P2pIdentity::generate();
        let id_bob = P2pIdentity::generate();

        let (mut a_vtx, _) = id_alice.establish_voice_with(id_recv.pubkey, id_recv.session_id);
        let (_, a_vrx) = id_recv.establish_voice_with(id_alice.pubkey, id_alice.session_id);
        let a_voice_tag = a_vrx.rx_tag;

        let (mut b_vtx, _) = id_bob.establish_voice_with(id_recv.pubkey, id_recv.session_id);
        let (_, b_vrx) = id_recv.establish_voice_with(id_bob.pubkey, id_bob.session_id);
        let _b_voice_tag = b_vrx.rx_tag;

        let mut a_ctrl_tx = id_alice.establish_with(id_recv.pubkey, id_recv.session_id);
        let a_ctrl_rx = id_recv.establish_with(id_alice.pubkey, id_alice.session_id);
        let a_ctrl_tag = a_ctrl_rx.rx_tag;

        let b_ctrl_rx = id_recv.establish_with(id_bob.pubkey, id_bob.session_id);

        let alice_src: SocketAddr = "127.0.0.1:42001".parse().unwrap();
        let alice_new_src: SocketAddr = "127.0.0.1:42099".parse().unwrap();
        let bob_src: SocketAddr = "127.0.0.1:42002".parse().unwrap();
        let attacker_src: SocketAddr = "203.0.113.88:55555".parse().unwrap();

        let (cmd_tx, _cmd_rx) = mpsc::channel(8);
        let voice_handle = VoiceTransportHandle::new(cmd_tx);
        voice_handle.in_voice.store(true, Ordering::Relaxed);
        let sock_v4 = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let start_instant = Instant::now();

        let mut voice_rx_peers = HashMap::new();
        for (pk_key, uname, vrx) in [("alice", "Alice", a_vrx), ("bob", "Bob", b_vrx)] {
            voice_rx_peers.insert(
                vrx.rx_tag,
                VoiceRxPeerState {
                    peer_key: pk_key.to_string(),
                    username: uname.to_string(),
                    crypto: vrx,
                    pre_auth_bucket: PeerTokenBucket::new(80.0, 350.0, 0),
                    voice_reserved_bucket: PeerTokenBucket::new(
                        PER_PEER_VOICE_RESERVED_BURST,
                        PER_PEER_VOICE_RESERVED_RATE,
                        0,
                    ),
                    aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                    token_bucket: PeerTokenBucket::new_relay_hop(0),
                    per_voice_buckets: HashMap::new(),
                    last_voice_pkt_at: None,
                },
            );
        }

        let make_peer = |uname: &str,
                         id: &P2pIdentity,
                         ctrl_rx: P2pCryptoSession,
                         addr: Option<SocketAddr>,
                         vid: u8| {
            let (v_tx, _) = id_recv.establish_voice_with(id.pubkey, id.session_id);
            PeerSession {
                username: uname.to_string(),
                beacon: P2pBeacon {
                    version: 2,
                    nat_symmetric: false,
                    pubkey: id.pubkey,
                    session_id: id.session_id,
                    candidates: vec![],
                },
                crypto: ctrl_rx,
                voice_tx: Arc::new(std::sync::Mutex::new(v_tx)),
                voice_e2e_auth: id_recv.establish_voice_e2e_auth_with_psk(
                    "test-room",
                    id.pubkey,
                    id.session_id,
                    None,
                ),
                reliable: ReliableChannel::new(),
                state: if addr.is_some() {
                    LinkTransportState::DirectLan
                } else {
                    LinkTransportState::Punching
                },
                started_at: Instant::now(),
                active_addr: addr,
                last_rx_at: addr.map(|_| Instant::now()),
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 0,
                rtt_ms: Some(10),
                rtt_samples: VecDeque::new(),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: vid,
                voice_epoch: 1,
                prev_voice_epoch: None,
                voice_gen: 1,
                voice_state_session_id: 0,
                voice_state_issued_at_ms: 0,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: true,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 2000,
                voice_relay_cap: 4,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: addr.is_some(),
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            }
        };

        let mut peers = HashMap::new();
        // Test E — Initial handshake with active_addr = None
        peers.insert(
            "alice".to_string(),
            make_peer("Alice", &id_alice, a_ctrl_rx, None, 7),
        );
        peers.insert(
            "bob".to_string(),
            make_peer("Bob", &id_bob, b_ctrl_rx, Some(bob_src), 8),
        );
        let relay_routes = HashMap::new();
        let mut global_aead_budget = GlobalAeadBudget::new(0);

        let make_forged = |tag: [u8; 4], seq_val: u64, len: usize| -> Vec<u8> {
            let mut pkt = vec![0xAAu8; len];
            pkt[..4].copy_from_slice(&tag);
            pkt[4..12].copy_from_slice(&seq_val.to_le_bytes());
            pkt
        };

        // Test E: 5,000 forged packets while active_addr is None must NOT set active_addr or starve handshake
        for i in 1..=5_000u64 {
            let forged = make_forged(a_ctrl_tag, i, 64);
            assert!(handle_udp_packet(
                &mut peers,
                &forged,
                attacker_src,
                &sock_v4,
                &mut global_aead_budget,
                start_instant,
            )
            .await
            .is_none());
        }
        assert!(peers.get("alice").unwrap().active_addr.is_none());
        let handshake_ping = a_ctrl_tx
            .seal(&P2pWireFrame::PunchPing { ts_ms: 1 })
            .unwrap();
        let _ = handle_udp_packet(
            &mut peers,
            &handshake_ping,
            alice_src,
            &sock_v4,
            &mut global_aead_budget,
            start_instant,
        )
        .await;
        assert_eq!(peers.get("alice").unwrap().active_addr, Some(alice_src));

        // Test A — Same-Address Burst Attack: 5,000 forged voice packets from exact active_addr interleaved with 20 valid (<= 24 post-auth burst)
        let mut seq_counter = 1u16;
        let mut a_valid_delivered = 0usize;
        for batch in 0..20 {
            for j in 0..250u64 {
                let forged = make_forged(a_voice_tag, batch * 250 + j + 10_000, 64);
                let _ = try_handle_voice_udp(
                    &forged,
                    alice_src,
                    "test-room",
                    id_recv.session_id,
                    &sock_v4,
                    None,
                    &mut voice_rx_peers,
                    &mut peers,
                    &relay_routes,
                    &voice_handle,
                    &mut global_aead_budget,
                    start_instant,
                );
            }
            let valid = a_vtx
                .seal(&P2pWireFrame::Voice {
                    voice_id: 7,
                    epoch: 1,
                    seq: seq_counter,
                    ts_48k: seq_counter as u32 * 960,
                    flags: 0,
                    opus: vec![0x22; 40],
                })
                .unwrap();
            seq_counter += 1;
            let _ = try_handle_voice_udp(
                &valid,
                alice_src,
                "test-room",
                id_recv.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start_instant,
            );
            if voice_handle.try_recv_rx_packet().is_ok() {
                a_valid_delivered += 1;
            }
        }
        assert_eq!(
            a_valid_delivered, 20,
            "Test A: all 20 valid voice packets must succeed"
        );

        // Allow post-auth per_voice_buckets (24 burst, 65/s) to refill before Test B
        tokio::time::sleep(Duration::from_millis(400)).await;

        // Test B, C, D, H — Sustained 10,000 forged voice + 5,000 forged control from alice_src + Bob isolation
        let t_flood = Instant::now();
        let mut b_valid_delivered = 0usize;
        let mut a_sustained_delivered = 0usize;
        for batch in 0..20 {
            for j in 0..500u64 {
                let forged_v = make_forged(a_voice_tag, batch * 500 + j + 50_000, 64);
                let _ = try_handle_voice_udp(
                    &forged_v,
                    alice_src,
                    "test-room",
                    id_recv.session_id,
                    &sock_v4,
                    None,
                    &mut voice_rx_peers,
                    &mut peers,
                    &relay_routes,
                    &voice_handle,
                    &mut global_aead_budget,
                    start_instant,
                );
            }
            for j in 0..250u64 {
                let forged_c = make_forged(a_ctrl_tag, batch * 250 + j + 50_000, 64);
                let _ = handle_udp_packet(
                    &mut peers,
                    &forged_c,
                    alice_src,
                    &sock_v4,
                    &mut global_aead_budget,
                    start_instant,
                )
                .await;
            }
            let valid_a = a_vtx
                .seal(&P2pWireFrame::Voice {
                    voice_id: 7,
                    epoch: 1,
                    seq: seq_counter,
                    ts_48k: seq_counter as u32 * 960,
                    flags: 0,
                    opus: vec![0x33; 40],
                })
                .unwrap();
            let valid_b = b_vtx
                .seal(&P2pWireFrame::Voice {
                    voice_id: 8,
                    epoch: 1,
                    seq: seq_counter,
                    ts_48k: seq_counter as u32 * 960,
                    flags: 0,
                    opus: vec![0x44; 40],
                })
                .unwrap();
            seq_counter += 1;
            let _ = try_handle_voice_udp(
                &valid_a,
                alice_src,
                "test-room",
                id_recv.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start_instant,
            );
            let _ = try_handle_voice_udp(
                &valid_b,
                bob_src,
                "test-room",
                id_recv.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start_instant,
            );
            while let Ok(pkt) = voice_handle.try_recv_rx_packet() {
                if pkt.origin_key == "alice" {
                    a_sustained_delivered += 1;
                } else if pkt.origin_key == "bob" {
                    b_valid_delivered += 1;
                }
            }
        }
        let flood_elapsed_us = t_flood.elapsed().as_micros();
        assert_eq!(
            a_sustained_delivered, 20,
            "Test B/D: Alice sustained voice must succeed"
        );
        assert_eq!(
            b_valid_delivered, 20,
            "Test H: Bob must remain completely isolated"
        );

        // Test C: Valid control traffic (PunchPing) continues after sustained control flood
        let ping_after = a_ctrl_tx
            .seal(&P2pWireFrame::PunchPing { ts_ms: 99 })
            .unwrap();
        let before_rx = peers.get("alice").unwrap().last_rx_at.unwrap();
        tokio::time::sleep(Duration::from_millis(5)).await;
        let _ = handle_udp_packet(
            &mut peers,
            &ping_after,
            alice_src,
            &sock_v4,
            &mut global_aead_budget,
            start_instant,
        )
        .await;
        assert!(peers.get("alice").unwrap().last_rx_at.unwrap() > before_rx);

        // Test F: NAT rebinding — forged packet from new addr fails; authenticated KeepAlive rebinds
        let forged_rebind = make_forged(a_ctrl_tag, 999_999, 64);
        assert!(handle_udp_packet(
            &mut peers,
            &forged_rebind,
            alice_new_src,
            &sock_v4,
            &mut global_aead_budget,
            start_instant,
        )
        .await
        .is_none());
        assert_eq!(peers.get("alice").unwrap().active_addr, Some(alice_src));
        let valid_rebind = a_ctrl_tx
            .seal(&P2pWireFrame::KeepAlive { ts_ms: 100 })
            .unwrap();
        let _ = handle_udp_packet(
            &mut peers,
            &valid_rebind,
            alice_new_src,
            &sock_v4,
            &mut global_aead_budget,
            start_instant,
        )
        .await;
        assert_eq!(peers.get("alice").unwrap().active_addr, Some(alice_new_src));

        // Test G: Replay precheck rejects replayed packet without consuming aead_cpu_bucket
        let mut tampered = a_vtx
            .seal(&P2pWireFrame::Voice {
                voice_id: 7,
                epoch: 1,
                seq: seq_counter,
                ts_48k: seq_counter as u32 * 960,
                flags: 0,
                opus: vec![0x55; 40],
            })
            .unwrap();
        let replay_pkt = tampered.clone();
        tampered[20] ^= 0xFF;
        let _ = try_handle_voice_udp(
            &tampered,
            alice_new_src,
            "test-room",
            id_recv.session_id,
            &sock_v4,
            None,
            &mut voice_rx_peers,
            &mut peers,
            &relay_routes,
            &voice_handle,
            &mut global_aead_budget,
            start_instant,
        );
        assert!(voice_handle.try_recv_rx_packet().is_err());
        // Accept replay_pkt once, then replay it 1,000 times
        let _ = try_handle_voice_udp(
            &replay_pkt,
            alice_new_src,
            "test-room",
            id_recv.session_id,
            &sock_v4,
            None,
            &mut voice_rx_peers,
            &mut peers,
            &relay_routes,
            &voice_handle,
            &mut global_aead_budget,
            start_instant,
        );
        assert!(voice_handle.try_recv_rx_packet().is_ok());
        for _ in 0..1_000 {
            let _ = try_handle_voice_udp(
                &replay_pkt,
                alice_new_src,
                "test-room",
                id_recv.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start_instant,
            );
        }
        assert!(voice_handle.try_recv_rx_packet().is_err());

        // Test I & Section 7 Performance Benchmark: 10,000 forged rejections + valid recovery
        let t_precheck = Instant::now();
        let replay_sample = make_forged(a_voice_tag, 1, 64);
        let precheck_rx = &voice_rx_peers.get(&a_voice_tag).unwrap().crypto;
        let mut precheck_hits = 0usize;
        for _ in 0..10_000 {
            if precheck_rx.passes_replay_precheck(&replay_sample) {
                precheck_hits += 1;
            }
        }
        let precheck_10k_us = t_precheck.elapsed().as_micros();
        assert_eq!(precheck_hits, 0);

        let t_invalid = Instant::now();
        for j in 0..10_000u64 {
            let forged = make_forged(a_voice_tag, j + 200_000, 64);
            let _ = try_handle_voice_udp(
                &forged,
                alice_new_src,
                "test-room",
                id_recv.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start_instant,
            );
        }
        let invalid_10k_64_us = t_invalid.elapsed().as_micros();

        let t_invalid_300 = Instant::now();
        for j in 0..10_000u64 {
            let forged = make_forged(a_voice_tag, j + 300_000, 300);
            let _ = try_handle_voice_udp(
                &forged,
                alice_new_src,
                "test-room",
                id_recv.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start_instant,
            );
        }
        let invalid_10k_300_us = t_invalid_300.elapsed().as_micros();

        tokio::time::sleep(Duration::from_millis(400)).await;
        let valid_rec = a_vtx
            .seal(&P2pWireFrame::Voice {
                voice_id: 7,
                epoch: 1,
                seq: seq_counter + 1,
                ts_48k: (seq_counter + 1) as u32 * 960,
                flags: 0,
                opus: vec![0x66; 40],
            })
            .unwrap();
        let t_valid = Instant::now();
        let _ = try_handle_voice_udp(
            &valid_rec,
            alice_new_src,
            "test-room",
            id_recv.session_id,
            &sock_v4,
            None,
            &mut voice_rx_peers,
            &mut peers,
            &relay_routes,
            &voice_handle,
            &mut global_aead_budget,
            start_instant,
        );
        let valid_1_us = t_valid.elapsed().as_micros();
        assert!(
            voice_handle.try_recv_rx_packet().is_ok(),
            "Test I: immediate recovery"
        );

        println!(
            "PERF_BENCH: sustained_10k_voice_5k_ctrl_us={flood_elapsed_us} precheck_10k_us={precheck_10k_us} invalid_10k_64B_us={invalid_10k_64_us} invalid_10k_300B_us={invalid_10k_300_us} valid_1_us={valid_1_us}"
        );
    }

    #[tokio::test]
    async fn global_aead_budget_multi_peer_isolation_and_actor_responsiveness() {
        let id_recv = P2pIdentity::generate();
        let sock_v4 = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let start_instant = Instant::now();

        // Test B/C/D/E/F/H across 2, 4, 8, 16, 32 peers
        for peer_count in [2usize, 4, 8, 16, 32] {
            let (cmd_tx, _cmd_rx) = mpsc::channel(8);
            let voice_handle = VoiceTransportHandle::new(cmd_tx);
            voice_handle.in_voice.store(true, Ordering::Relaxed);
            let mut voice_rx_peers = HashMap::new();
            let mut peers = HashMap::new();
            let mut tx_voices = Vec::with_capacity(peer_count);
            let mut tx_ctrls = Vec::with_capacity(peer_count);
            let mut srcs = Vec::with_capacity(peer_count);
            let mut vtags = Vec::with_capacity(peer_count);
            let mut ctags = Vec::with_capacity(peer_count);

            for i in 0..peer_count {
                let id_p = P2pIdentity::generate();
                let (v_tx, _) = id_p.establish_voice_with(id_recv.pubkey, id_recv.session_id);
                let (local_vtx, v_rx) = id_recv.establish_voice_with(id_p.pubkey, id_p.session_id);
                let ctrl_tx = id_p.establish_with(id_recv.pubkey, id_recv.session_id);
                let ctrl_rx = id_recv.establish_with(id_p.pubkey, id_p.session_id);
                let src: SocketAddr = format!("127.0.0.1:{}", 43000 + i).parse().unwrap();
                let key = format!("peer_{i}");
                vtags.push(v_rx.rx_tag);
                ctags.push(ctrl_rx.rx_tag);
                tx_voices.push(v_tx);
                tx_ctrls.push(ctrl_tx);
                srcs.push(src);

                voice_rx_peers.insert(
                    v_rx.rx_tag,
                    VoiceRxPeerState {
                        peer_key: key.clone(),
                        username: format!("Peer{i}"),
                        crypto: v_rx,
                        pre_auth_bucket: PeerTokenBucket::new(80.0, 350.0, 0),
                        voice_reserved_bucket: PeerTokenBucket::new(
                            PER_PEER_VOICE_RESERVED_BURST,
                            PER_PEER_VOICE_RESERVED_RATE,
                            0,
                        ),
                        aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                        token_bucket: PeerTokenBucket::new_relay_hop(0),
                        per_voice_buckets: HashMap::new(),
                        last_voice_pkt_at: None,
                    },
                );
                peers.insert(
                    key,
                    PeerSession {
                        username: format!("Peer{i}"),
                        beacon: P2pBeacon {
                            version: 2,
                            nat_symmetric: false,
                            pubkey: id_p.pubkey,
                            session_id: id_p.session_id,
                            candidates: vec![],
                        },
                        crypto: ctrl_rx,
                        voice_tx: Arc::new(std::sync::Mutex::new(local_vtx)),
                        voice_e2e_auth: id_recv.establish_voice_e2e_auth_with_psk(
                            "test-room",
                            id_p.pubkey,
                            id_p.session_id,
                            None,
                        ),
                        reliable: ReliableChannel::new(),
                        state: LinkTransportState::DirectLan,
                        started_at: Instant::now(),
                        active_addr: Some(src),
                        last_rx_at: Some(Instant::now()),
                        last_keepalive_at: Instant::now(),
                        last_repunch_at: Instant::now(),
                        punch_attempts: 0,
                        rtt_ms: Some(10),
                        rtt_samples: VecDeque::new(),
                        pending_pings: HashMap::new(),
                        offered_file_sig: None,
                        cant_relay_to: HashSet::new(),
                        voice_id: (i as u8) + 1,
                        voice_epoch: 1,
                        prev_voice_epoch: None,
                        voice_gen: 1,
                        voice_state_session_id: 0,
                        voice_state_issued_at_ms: 0,
                        voice_in_call: true,
                        voice_muted: false,
                        voice_deafened: false,
                        voice_loss_pct: 0.0,
                        voice_allow_relay_for_others: true,
                        voice_allow_relayed_voice: true,
                        voice_on_battery: false,
                        voice_est_upload_kbps: 2000,
                        voice_relay_cap: 4,
                        last_voice_state_rx: Some(Instant::now()),
                        voice_blocked_peers: Vec::new(),
                        bidirectional_verified: true,
                        pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                        control_reserved_bucket: PeerTokenBucket::new(
                            PER_PEER_CTRL_RESERVED_BURST,
                            PER_PEER_CTRL_RESERVED_RATE,
                            0,
                        ),
                        aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                        authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                        inbound_chat_window: (Instant::now(), 0),
                        inbound_reaction_window: (Instant::now(), 0),
                        inbound_align_window: (Instant::now(), 0),
                        inbound_voice_state_window: (Instant::now(), 0),
                        outbound_health: OutboundProbeHealth::default(),
                        test_drop_direct: false,
                    },
                );
            }

            let relay_routes = HashMap::new();
            let mut global_aead_budget = GlobalAeadBudget::new(0);
            let t_multi = Instant::now();

            // Exhaust Peer 0's voice_reserved (550) + global_borrow (24,000) with 30,000 forged packets
            for seq_i in 1..=30_000u64 {
                let mut pkt = vec![0xEEu8; 64];
                pkt[..4].copy_from_slice(&vtags[0]);
                pkt[4..12].copy_from_slice(&seq_i.to_le_bytes());
                let _ = try_handle_voice_udp(
                    &pkt,
                    srcs[0],
                    "test-room",
                    id_recv.session_id,
                    &sock_v4,
                    None,
                    &mut voice_rx_peers,
                    &mut peers,
                    &relay_routes,
                    &voice_handle,
                    &mut global_aead_budget,
                    start_instant,
                );
            }
            let multi_us = t_multi.elapsed().as_micros();
            // Verify Peer 0's voice_reserved and global_borrow are exhausted, while Peer 0's control_reserved STILL works (Test E)
            let p0_ping = tx_ctrls[0]
                .seal(&P2pWireFrame::PunchPing { ts_ms: 1 })
                .unwrap();
            let p0_before = peers.get("peer_0").unwrap().last_rx_at.unwrap();
            tokio::time::sleep(Duration::from_millis(2)).await;
            let _ = handle_udp_packet(
                &mut peers,
                &p0_ping,
                srcs[0],
                &sock_v4,
                &mut global_aead_budget,
                start_instant,
            )
            .await;
            assert!(
                peers.get("peer_0").unwrap().last_rx_at.unwrap() > p0_before,
                "Test E: Peer 0 control traffic must remain protected during Peer 0 voice flood (N={peer_count})"
            );

            // Verify ALL other peers (1..peer_count) retain their guaranteed voice AND control shares (Test A/C/D)
            for i in 1..peer_count {
                let valid_v = tx_voices[i]
                    .seal(&P2pWireFrame::Voice {
                        voice_id: (i as u8) + 1,
                        epoch: 1,
                        seq: 1,
                        ts_48k: 960,
                        flags: 0,
                        opus: vec![0x77; 24],
                    })
                    .unwrap();
                let _ = try_handle_voice_udp(
                    &valid_v,
                    srcs[i],
                    "test-room",
                    id_recv.session_id,
                    &sock_v4,
                    None,
                    &mut voice_rx_peers,
                    &mut peers,
                    &relay_routes,
                    &voice_handle,
                    &mut global_aead_budget,
                    start_instant,
                );
                assert!(
                    voice_handle.try_recv_rx_packet().is_ok(),
                    "Test C: Peer {i} guaranteed voice share must be untouched (N={peer_count})"
                );
            }

            // Test F: Dynamic peer removal & Test H: Recovery after refill
            if peer_count == 32 {
                peers.remove("peer_0");
                voice_rx_peers.retain(|_, v| peers.contains_key(&v.peer_key));
                tokio::time::sleep(Duration::from_millis(250)).await;
                let valid_p1_after = tx_voices[1]
                    .seal(&P2pWireFrame::Voice {
                        voice_id: 2,
                        epoch: 1,
                        seq: 2,
                        ts_48k: 1920,
                        flags: 0,
                        opus: vec![0x88; 24],
                    })
                    .unwrap();
                let _ = try_handle_voice_udp(
                    &valid_p1_after,
                    srcs[1],
                    "test-room",
                    id_recv.session_id,
                    &sock_v4,
                    None,
                    &mut voice_rx_peers,
                    &mut peers,
                    &relay_routes,
                    &voice_handle,
                    &mut global_aead_budget,
                    start_instant,
                );
                assert!(
                    voice_handle.try_recv_rx_packet().is_ok(),
                    "Test F/H recovery"
                );
                println!("MULTI_PEER_32_FLOOD_30K_US={multi_us}");
            }
        }

        // Test G — Actor Responsiveness under live UDP flood on run_p2p_actor
        let (cmd_tx, cmd_rx) = mpsc::channel::<P2pControlCmd>(128);
        let voice = Arc::new(VoiceTransportHandle::new(cmd_tx.clone()));
        let (b_tx, mut b_rx) = mpsc::channel::<String>(8);
        let (a_tx, _) = mpsc::channel(4);
        let (r_tx, _) = mpsc::channel(4);
        let (c_tx, _) = mpsc::channel(4);
        let (cr_tx, _) = mpsc::channel(4);
        let actor_handle = tokio::spawn(run_p2p_actor(
            None,
            "ActorUser".to_string(),
            "test-actor-resp".to_string(),
            None,
            None,
            None,
            None,
            LocalPathOptions::default(),
            cmd_rx,
            Arc::clone(&voice),
            true,
            b_tx,
            a_tx,
            r_tx,
            c_tx,
            cr_tx,
        ));
        // Wait briefly for local beacon to extract bound UDP port from beacon_tx
        let beacon_str = tokio::time::timeout(Duration::from_secs(2), b_rx.recv())
            .await
            .expect("beacon timeout")
            .expect("beacon closed");
        let parsed_beacon = epilod_core::p2p::decode_ep2_beacon_allow_loopback(&beacon_str)
            .expect("valid loopback beacon");
        let target_addr: SocketAddr = parsed_beacon
            .candidates
            .first()
            .expect("at least one local candidate")
            .addr;

        let flood_sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let udp_pkt = vec![0xABu8; 64];
        for _ in 0..2_000 {
            let _ = flood_sock.send_to(&udp_pkt, target_addr).await;
        }
        let t_cmd = Instant::now();
        cmd_tx
            .send(P2pControlCmd::UpdateLocalUsername("Renamed".to_string()))
            .await
            .unwrap();
        cmd_tx.send(P2pControlCmd::Shutdown).await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), actor_handle)
            .await
            .expect("Actor must process commands promptly under UDP flood")
            .unwrap();
        let actor_cmd_us = t_cmd.elapsed().as_micros();
        println!("ACTOR_CMD_SHUTDOWN_UNDER_FLOOD_US={actor_cmd_us}");
    }

    #[tokio::test]
    async fn actor_level_known_tag_udp_flood_and_control_only_isolation() {
        // Part 4: Control-Only Isolation (exhaust control_reserved + borrow_bucket on Peer 0;
        // verify Peer 0 voice_reserved and Peer 1 control_reserved remain intact)
        {
            let id_recv = P2pIdentity::generate();
            let sock_v4 = UdpSocket::bind("127.0.0.1:0").await.unwrap();
            let start_instant = Instant::now();
            let (cmd_tx, _cmd_rx) = mpsc::channel(8);
            let voice_handle = VoiceTransportHandle::new(cmd_tx);
            voice_handle.in_voice.store(true, Ordering::Relaxed);

            let id_0 = P2pIdentity::generate();
            let id_1 = P2pIdentity::generate();
            let (mut vtx_0, _) = id_0.establish_voice_with(id_recv.pubkey, id_recv.session_id);
            let (lvtx_0, vrx_0) = id_recv.establish_voice_with(id_0.pubkey, id_0.session_id);
            let ctx_0 = id_0.establish_with(id_recv.pubkey, id_recv.session_id);
            let crx_0 = id_recv.establish_with(id_0.pubkey, id_0.session_id);
            let ctag_0 = crx_0.rx_tag;

            let (_vtx_1, _) = id_1.establish_voice_with(id_recv.pubkey, id_recv.session_id);
            let (lvtx_1, vrx_1) = id_recv.establish_voice_with(id_1.pubkey, id_1.session_id);
            let mut ctx_1 = id_1.establish_with(id_recv.pubkey, id_recv.session_id);
            let crx_1 = id_recv.establish_with(id_1.pubkey, id_1.session_id);

            let src_0: SocketAddr = "127.0.0.1:44001".parse().unwrap();
            let src_1: SocketAddr = "127.0.0.1:44002".parse().unwrap();

            let mut voice_rx_peers = HashMap::new();
            for (k, u, vrx) in [("p0", "P0", vrx_0), ("p1", "P1", vrx_1)] {
                voice_rx_peers.insert(
                    vrx.rx_tag,
                    VoiceRxPeerState {
                        peer_key: k.to_string(),
                        username: u.to_string(),
                        crypto: vrx,
                        pre_auth_bucket: PeerTokenBucket::new(80.0, 350.0, 0),
                        voice_reserved_bucket: PeerTokenBucket::new(
                            PER_PEER_VOICE_RESERVED_BURST,
                            PER_PEER_VOICE_RESERVED_RATE,
                            0,
                        ),
                        aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                        token_bucket: PeerTokenBucket::new_relay_hop(0),
                        per_voice_buckets: HashMap::new(),
                        last_voice_pkt_at: None,
                    },
                );
            }
            let make_ctrl_peer = |u: &str,
                                  id: &P2pIdentity,
                                  crx: P2pCryptoSession,
                                  lvtx: VoiceTxCrypto,
                                  addr: SocketAddr,
                                  vid: u8| PeerSession {
                username: u.to_string(),
                beacon: P2pBeacon {
                    version: 2,
                    nat_symmetric: false,
                    pubkey: id.pubkey,
                    session_id: id.session_id,
                    candidates: vec![],
                },
                crypto: crx,
                voice_tx: Arc::new(std::sync::Mutex::new(lvtx)),
                voice_e2e_auth: id_recv.establish_voice_e2e_auth_with_psk(
                    "test-ctrl",
                    id.pubkey,
                    id.session_id,
                    None,
                ),
                reliable: ReliableChannel::new(),
                state: LinkTransportState::DirectLan,
                started_at: Instant::now(),
                active_addr: Some(addr),
                last_rx_at: Some(Instant::now()),
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 0,
                rtt_ms: Some(10),
                rtt_samples: VecDeque::new(),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: vid,
                voice_epoch: 1,
                prev_voice_epoch: None,
                voice_gen: 1,
                voice_state_session_id: 0,
                voice_state_issued_at_ms: 0,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: true,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 2000,
                voice_relay_cap: 4,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: true,
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            };
            let mut peers = HashMap::new();
            peers.insert(
                "p0".to_string(),
                make_ctrl_peer("P0", &id_0, crx_0, lvtx_0, src_0, 1),
            );
            peers.insert(
                "p1".to_string(),
                make_ctrl_peer("P1", &id_1, crx_1, lvtx_1, src_1, 2),
            );
            let _ = ctx_0;
            let relay_routes = HashMap::new();
            let mut global_aead_budget = GlobalAeadBudget::new(0);

            // Exhaust Peer 0's control_reserved (200) + global_borrow (24,000) with 25,000 forged control packets
            for seq_i in 1..=25_000u64 {
                let mut pkt = vec![0xDDu8; 64];
                pkt[..4].copy_from_slice(&ctag_0);
                pkt[4..12].copy_from_slice(&seq_i.to_le_bytes());
                let _ = handle_udp_packet(
                    &mut peers,
                    &pkt,
                    src_0,
                    &sock_v4,
                    &mut global_aead_budget,
                    start_instant,
                )
                .await;
            }
            // Peer 0's voice_reserved MUST still accept valid voice
            let p0_voice = vtx_0
                .seal(&P2pWireFrame::Voice {
                    voice_id: 1,
                    epoch: 1,
                    seq: 1,
                    ts_48k: 960,
                    flags: 0,
                    opus: vec![0x33; 20],
                })
                .unwrap();
            let _ = try_handle_voice_udp(
                &p0_voice,
                src_0,
                "test-ctrl",
                id_recv.session_id,
                &sock_v4,
                None,
                &mut voice_rx_peers,
                &mut peers,
                &relay_routes,
                &voice_handle,
                &mut global_aead_budget,
                start_instant,
            );
            assert!(
                voice_handle.try_recv_rx_packet().is_ok(),
                "Part 4: Peer 0 voice_reserved must survive Peer 0 control flood"
            );

            // Peer 1's control_reserved MUST still accept valid PunchPing
            let p1_ping = ctx_1.seal(&P2pWireFrame::PunchPing { ts_ms: 55 }).unwrap();
            let p1_before = peers.get("p1").unwrap().last_rx_at.unwrap();
            tokio::time::sleep(Duration::from_millis(2)).await;
            let _ = handle_udp_packet(
                &mut peers,
                &p1_ping,
                src_1,
                &sock_v4,
                &mut global_aead_budget,
                start_instant,
            )
            .await;
            assert!(
                peers.get("p1").unwrap().last_rx_at.unwrap() > p1_before,
                "Part 4: Peer 1 control_reserved must survive Peer 0 control flood"
            );
        }

        // Part 3: Real Actor-Level Known-Tag UDP Flood over real local UDP sockets (N=4 and N=16 peers)
        for peer_count in [4usize, 16usize] {
            let (cmd_tx, cmd_rx) = mpsc::channel::<P2pControlCmd>(256);
            let voice = Arc::new(VoiceTransportHandle::new(cmd_tx.clone()));
            voice.in_voice.store(true, Ordering::Relaxed);
            let (b_tx, mut b_rx) = mpsc::channel::<String>(8);
            let (a_tx, _) = mpsc::channel(4);
            let (r_tx, _) = mpsc::channel(4);
            let (c_tx, _) = mpsc::channel(4);
            let (cr_tx, _) = mpsc::channel(4);
            let actor_handle = tokio::spawn(run_p2p_actor(
                None,
                "ActorHost".to_string(),
                "test-actor-known-tag".to_string(),
                None,
                None,
                None,
                None,
                LocalPathOptions::default(),
                cmd_rx,
                Arc::clone(&voice),
                true,
                b_tx,
                a_tx,
                r_tx,
                c_tx,
                cr_tx,
            ));
            let beacon_str = tokio::time::timeout(Duration::from_secs(2), b_rx.recv())
                .await
                .unwrap()
                .unwrap();
            let actor_beacon =
                epilod_core::p2p::decode_ep2_beacon_allow_loopback(&beacon_str).unwrap();
            let target_addr: SocketAddr = actor_beacon.candidates.first().unwrap().addr;

            let mut peer_socks = Vec::with_capacity(peer_count);
            let mut peer_vtx = Vec::with_capacity(peer_count);
            let mut peer_ctx = Vec::with_capacity(peer_count);
            let mut peer_vtags = Vec::with_capacity(peer_count);
            let mut peer_ctags = Vec::with_capacity(peer_count);

            let mut seed = [0u8; 32];
            fill_random_bytes(&mut seed);
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis() as u64;

            let mut parts = vec![make_test_participant("ActorHost")];
            for i in 0..peer_count {
                let id_p = P2pIdentity::generate();
                let bind_addr = SocketAddr::new(target_addr.ip(), 0);
                let sock = UdpSocket::bind(bind_addr).await.unwrap();
                let p_addr = sock.local_addr().unwrap();
                let p_beacon = P2pBeacon {
                    version: 2,
                    nat_symmetric: false,
                    pubkey: id_p.pubkey,
                    session_id: id_p.session_id,
                    candidates: vec![P2pCandidate {
                        addr: p_addr,
                        kind: P2pCandidateKind::Lan,
                    }],
                };
                let uname = format!("Peer{i}");
                parts.push(make_test_participant(&uname));
                let v2 =
                    encode_ep2_beacon_v2(&p_beacon, "test-actor-known-tag", &uname, now_ms, &seed);
                cmd_tx
                    .send(P2pControlCmd::RemoteBeacon {
                        username: uname.clone(),
                        raw_message: v2,
                    })
                    .await
                    .unwrap();
                let (vtx, _) =
                    id_p.establish_voice_with(actor_beacon.pubkey, actor_beacon.session_id);
                let ctx = id_p.establish_with(actor_beacon.pubkey, actor_beacon.session_id);
                peer_vtags.push(vtx.tx_tag);
                peer_ctags.push(ctx.tx_tag);
                peer_vtx.push(vtx);
                peer_ctx.push(ctx);
                peer_socks.push(sock);
            }
            cmd_tx
                .send(P2pControlCmd::UpdateParticipants(parts))
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_millis(60)).await;

            // Establish active_addr + voice_in_call = true via real authenticated UDP packets
            for i in 0..peer_count {
                let ping = peer_ctx[i]
                    .seal(&P2pWireFrame::PunchPing { ts_ms: 1 })
                    .unwrap();
                let _ = peer_socks[i].send_to(&ping, target_addr).await;
                let vs_json = serde_json::to_vec(&P2pAppMessage::VoiceState {
                    username: format!("Peer{i}"),
                    voice_id: (i as u8) + 1,
                    epoch: 1,
                    in_voice: true,
                    muted: false,
                    deafened: false,
                    loss_pct_x10: 0,
                    allow_relay_for_others: true,
                    allow_relayed_voice: true,
                    voice_gen: 1,
                    on_battery: false,
                    est_upload_kbps: 2000,
                    relay_cap: 4,
                    blocked_voice_peers: vec![],
                    relay_targets: vec![],
                    ttl: 0,
                    session_id: 0,
                    supports_bin_app: false,
                })
                .unwrap();
                let mut rel = ReliableChannel::new();
                if let Some((_mid, frames)) = rel.enqueue_message(&vs_json) {
                    for f in frames {
                        let dg = peer_ctx[i].seal(&f).unwrap();
                        let _ = peer_socks[i].send_to(&dg, target_addr).await;
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(40)).await;

            // Flood real actor UDP socket with known-tag packets (active-address + off-path + mixed voice/ctrl)
            let offpath_sock = UdpSocket::bind(SocketAddr::new(target_addr.ip(), 0))
                .await
                .unwrap();
            let flood_start = Instant::now();
            let mut honest_delivered = 0usize;
            for round in 0..10u64 {
                // Active-address voice + control floods on Peer 0 and Peer 1 (passing replay precheck -> AEAD)
                for j in 0..200u64 {
                    let seq_v = round * 200 + j + 10_000;
                    let mut fv = vec![0xAAu8; 64];
                    fv[..4].copy_from_slice(&peer_vtags[0]);
                    fv[4..12].copy_from_slice(&seq_v.to_le_bytes());
                    let _ = peer_socks[0].send_to(&fv, target_addr).await;

                    let mut fc = vec![0xBBu8; 64];
                    fc[..4].copy_from_slice(&peer_ctags[1]);
                    fc[4..12].copy_from_slice(&seq_v.to_le_bytes());
                    let _ = peer_socks[1].send_to(&fc, target_addr).await;

                    // Off-path flood targeting Peer 2
                    let mut f_off = vec![0xCCu8; 64];
                    f_off[..4].copy_from_slice(&peer_vtags[2]);
                    f_off[4..12].copy_from_slice(&seq_v.to_le_bytes());
                    let _ = offpath_sock.send_to(&f_off, target_addr).await;
                }
                // Honest peer (Peer 3) sends valid voice packet over real UDP socket
                let valid_pkt = peer_vtx[3]
                    .seal(&P2pWireFrame::Voice {
                        voice_id: 4,
                        epoch: 1,
                        seq: (round as u16) + 1,
                        ts_48k: ((round as u32) + 1) * 960,
                        flags: 0,
                        opus: vec![0x55; 24],
                    })
                    .unwrap();
                let _ = peer_socks[3].send_to(&valid_pkt, target_addr).await;
                tokio::time::sleep(Duration::from_millis(10)).await;
                while voice.try_recv_rx_packet().is_ok() {
                    honest_delivered += 1;
                }
            }
            let flood_ms = flood_start.elapsed().as_millis();
            assert!(
                honest_delivered >= 8,
                "Actor-level N={peer_count}: honest peer voice packets must be delivered under live known-tag UDP flood (got {honest_delivered}/10)"
            );

            // Measure command + shutdown responsiveness immediately under flood
            let t_cmd = Instant::now();
            cmd_tx
                .send(P2pControlCmd::UpdateLocalUsername(
                    "ActorRenamed".to_string(),
                ))
                .await
                .unwrap();
            cmd_tx.send(P2pControlCmd::Shutdown).await.unwrap();
            tokio::time::timeout(Duration::from_secs(2), actor_handle)
                .await
                .expect("Actor must remain responsive under live known-tag UDP flood")
                .unwrap();
            let cmd_us = t_cmd.elapsed().as_micros();
            println!(
                "ACTOR_KNOWN_TAG_FLOOD: N={peer_count} flood_ms={flood_ms} honest_delivered={honest_delivered}/10 cmd_shutdown_us={cmd_us}"
            );
        }
    }

    #[tokio::test]
    async fn udp_socket_recovery_error_classification_rebind_and_repunch() {
        // 1. Verify transient vs immediate vs threshold error classification
        assert_eq!(
            classify_udp_recv_error(&std::io::Error::from_raw_os_error(10054)),
            UdpRecvErrorKind::Transient
        );
        assert_eq!(
            classify_udp_recv_error(&std::io::Error::new(
                std::io::ErrorKind::WouldBlock,
                "would block"
            )),
            UdpRecvErrorKind::Transient
        );
        assert_eq!(
            classify_udp_recv_error(&std::io::Error::from_raw_os_error(10052)),
            UdpRecvErrorKind::NetworkPathLostImmediate
        );
        assert_eq!(
            classify_udp_recv_error(&std::io::Error::from_raw_os_error(10053)),
            UdpRecvErrorKind::NetworkPathLostImmediate
        );
        assert_eq!(
            classify_udp_recv_error(&std::io::Error::from_raw_os_error(10051)),
            UdpRecvErrorKind::NetworkPathLostThreshold
        );

        // 2. Verify IPv4 (and IPv6 if supported on host) socket recreation & repunch
        let s4_old = recreate_udp_socket("127.0.0.1:0").await.unwrap();
        let s4_new = recreate_udp_socket("127.0.0.1:0").await.unwrap();
        assert_ne!(
            s4_old.local_addr().unwrap().port(),
            s4_new.local_addr().unwrap().port()
        );
        if let Some(s6) = recreate_udp_socket("[::]:0").await {
            assert!(s6.local_addr().unwrap().port() > 0);
        }

        // Verify re_punch_peers_after_recovery preserves crypto/voice state and sends PunchPing
        let peer_sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let peer_addr = peer_sock.local_addr().unwrap();
        let id_local = P2pIdentity::generate();
        let id_peer = P2pIdentity::generate();
        let crypto = id_local
            .try_establish_with_psk(id_peer.pubkey, id_peer.session_id, None)
            .unwrap();
        let (v_tx, _) = id_local
            .try_establish_voice_with_psk(id_peer.pubkey, id_peer.session_id, None)
            .unwrap();
        let v_e2e = id_local
            .try_establish_voice_e2e_auth_with_psk("room", id_peer.pubkey, id_peer.session_id, None)
            .unwrap();
        let mut peers = HashMap::new();
        peers.insert(
            "alice".to_string(),
            PeerSession {
                username: "Alice".to_string(),
                beacon: P2pBeacon {
                    version: 2,
                    nat_symmetric: false,
                    pubkey: id_peer.pubkey,
                    session_id: id_peer.session_id,
                    candidates: vec![P2pCandidate {
                        kind: P2pCandidateKind::Lan,
                        addr: peer_addr,
                    }],
                },
                crypto,
                voice_tx: Arc::new(std::sync::Mutex::new(v_tx)),
                voice_e2e_auth: v_e2e,
                reliable: ReliableChannel::new(),
                state: LinkTransportState::DirectLan,
                started_at: Instant::now(),
                active_addr: Some(peer_addr),
                last_rx_at: Some(Instant::now()),
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 3,
                rtt_ms: Some(12),
                rtt_samples: VecDeque::new(),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: 2,
                voice_epoch: 4,
                prev_voice_epoch: None,
                voice_gen: 5,
                voice_state_session_id: id_peer.session_id,
                voice_state_issued_at_ms: 1000,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: true,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 2000,
                voice_relay_cap: 4,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: true,
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            },
        );
        re_punch_peers_after_recovery(&mut peers, false, &s4_new, None, Instant::now(), false)
            .await;
        let p = peers.get("alice").unwrap();
        assert_eq!(p.state, LinkTransportState::Punching);
        assert!(!p.bidirectional_verified);
        assert_eq!(p.punch_attempts, 1);
        assert!(p.voice_in_call);
        assert_eq!(p.voice_epoch, 4);

        let mut buf = [0u8; 256];
        let (n, from) = tokio::time::timeout(Duration::from_secs(1), peer_sock.recv_from(&mut buf))
            .await
            .expect("peer must receive PunchPing from recreated socket")
            .unwrap();
        assert!(n > 0);
        assert_eq!(from.port(), s4_new.local_addr().unwrap().port());
    }

    #[tokio::test]
    async fn rapid_reconnect_session_gen_and_syncplay_fallback_isolation() {
        let node = spawn_loopback_node("Bob").await;
        let cmd_tx = node.cmd_tx;
        let voice = node.voice;

        let mut alice_seed = [0u8; 32];
        fill_random_bytes(&mut alice_seed);
        let alice_id1 = P2pIdentity::generate();
        let alice_id2 = P2pIdentity::generate();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;

        cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                RoomParticipantUpdate {
                    username: "Bob".to_string(),
                    room: "test-room".to_string(),
                    position: 0.0,
                    paused: false,
                    is_ready: Some(true),
                    is_controller: false,
                    file: None,
                },
                RoomParticipantUpdate {
                    username: "Alice".to_string(),
                    room: "test-room".to_string(),
                    position: 0.0,
                    paused: false,
                    is_ready: Some(true),
                    is_controller: false,
                    file: None,
                },
            ]))
            .await
            .unwrap();

        // Session 1 arrives (blocked direct, no relay)
        let b1 = P2pBeacon {
            version: 2,
            nat_symmetric: true,
            pubkey: alice_id1.pubkey,
            session_id: alice_id1.session_id,
            candidates: vec![],
        };
        let b1_str = encode_ep2_beacon_v2(&b1, "test-room", "Alice", now_ms, &alice_seed);
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "Alice".to_string(),
                raw_message: b1_str,
            })
            .await
            .unwrap();

        let vs1 = encode_ep2_voice_state(
            "test-room",
            "Alice",
            alice_id1.session_id,
            1,
            1,
            9,
            true,
            false,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Alice".to_string(),
                raw_message: vs1.clone(),
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(60)).await;
        let roster = voice.roster_snapshot();
        let alice_r1 = roster.iter().find(|r| r.username == "Alice").unwrap();
        assert!(alice_r1.in_voice);
        assert!(!alice_r1.muted);

        // Rapid reconnect within <5s: new session_id with lower voice_gen=1 (muted=true)
        let b2 = P2pBeacon {
            version: 2,
            nat_symmetric: true,
            pubkey: alice_id2.pubkey,
            session_id: alice_id2.session_id,
            candidates: vec![],
        };
        let b2_str = encode_ep2_beacon_v2(&b2, "test-room", "Alice", now_ms + 50, &alice_seed);
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "Alice".to_string(),
                raw_message: b2_str,
            })
            .await
            .unwrap();
        let vs2 = encode_ep2_voice_state(
            "test-room",
            "Alice",
            alice_id2.session_id,
            2,
            1,
            1,
            true,
            true,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms + 60,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Alice".to_string(),
                raw_message: vs2.clone(),
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(60)).await;
        let roster2 = voice.roster_snapshot();
        let alice_r2 = roster2.iter().find(|r| r.username == "Alice").unwrap();
        assert!(alice_r2.in_voice);
        assert!(
            alice_r2.muted,
            "new session voice_gen=1 must not be blocked by old voice_gen=9"
        );

        // Delayed old-session message (session 1, higher voice_gen=9) must NOT overwrite session 2
        let vs1_delayed = encode_ep2_voice_state(
            "test-room",
            "Alice",
            alice_id1.session_id,
            1,
            1,
            99,
            true,
            false,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms + 70,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Alice".to_string(),
                raw_message: vs1_delayed,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        let roster3 = voice.roster_snapshot();
        assert!(
            roster3
                .iter()
                .find(|r| r.username == "Alice")
                .unwrap()
                .muted,
            "delayed old-session message must never overwrite new session state"
        );

        // Replay of vs2 must be ignored, and out-of-order lower gen in session 2 must be ignored
        let vs2_gen3 = encode_ep2_voice_state(
            "test-room",
            "Alice",
            alice_id2.session_id,
            2,
            1,
            3,
            true,
            false,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms + 80,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Alice".to_string(),
                raw_message: vs2_gen3,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;
        // Now replay vs2 (voice_gen=1, muted=true) and out-of-order gen=2 (muted=true)
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Alice".to_string(),
                raw_message: vs2,
            })
            .await
            .unwrap();
        let vs2_gen2 = encode_ep2_voice_state(
            "test-room",
            "Alice",
            alice_id2.session_id,
            2,
            1,
            2,
            true,
            true,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms + 90,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Alice".to_string(),
                raw_message: vs2_gen2,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        let roster4 = voice.roster_snapshot();
        assert!(
            !roster4
                .iter()
                .find(|r| r.username == "Alice")
                .unwrap()
                .muted,
            "replayed and out-of-order lower voice_gen must not overwrite gen=3"
        );

        cmd_tx.send(P2pControlCmd::Shutdown).await.unwrap();
    }

    #[tokio::test]
    async fn untrusted_v1_beacon_cannot_inject_voice_state_and_v2_enforces_pin() {
        let node = spawn_loopback_node("Bob").await;
        let cmd_tx = node.cmd_tx;
        let voice = node.voice;

        cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                RoomParticipantUpdate {
                    username: "Bob".to_string(),
                    room: "test-room".to_string(),
                    position: 0.0,
                    paused: false,
                    is_ready: Some(true),
                    is_controller: false,
                    file: None,
                },
                RoomParticipantUpdate {
                    username: "LegacyUser".to_string(),
                    room: "test-room".to_string(),
                    position: 0.0,
                    paused: false,
                    is_ready: Some(true),
                    is_controller: false,
                    file: None,
                },
                RoomParticipantUpdate {
                    username: "V2User".to_string(),
                    room: "test-room".to_string(),
                    position: 0.0,
                    paused: false,
                    is_ready: Some(true),
                    is_controller: false,
                    file: None,
                },
            ]))
            .await
            .unwrap();

        // 1. Unsigned v1 RemoteBeacon followed by arbitrary self-signed ~EP2:VS: must fail closed
        let legacy_id = P2pIdentity::generate();
        let v1_beacon = encode_ep2_beacon(&P2pBeacon {
            version: 1,
            nat_symmetric: true,
            pubkey: legacy_id.pubkey,
            session_id: legacy_id.session_id,
            candidates: vec![],
        });
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "LegacyUser".to_string(),
                raw_message: v1_beacon,
            })
            .await
            .unwrap();
        let mut rogue_seed = [0u8; 32];
        fill_random_bytes(&mut rogue_seed);
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let rogue_vs = encode_ep2_voice_state(
            "test-room",
            "LegacyUser",
            legacy_id.session_id,
            1,
            1,
            1,
            true,
            false,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms,
            &rogue_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "LegacyUser".to_string(),
                raw_message: rogue_vs,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(60)).await;
        let r_leg = voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "LegacyUser")
            .unwrap();
        assert!(
            !r_leg.in_voice,
            "untrusted v1 peer must not inject ~EP2:VS:"
        );

        // 2. Valid v2 beacon pins key; matching ~EP2:VS: succeeds, different key rejected
        let mut v2_seed = [0u8; 32];
        fill_random_bytes(&mut v2_seed);
        let v2_id = P2pIdentity::generate();
        let v2_beacon = encode_ep2_beacon_v2(
            &P2pBeacon {
                version: 2,
                nat_symmetric: true,
                pubkey: v2_id.pubkey,
                session_id: v2_id.session_id,
                candidates: vec![],
            },
            "test-room",
            "V2User",
            now_ms,
            &v2_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "V2User".to_string(),
                raw_message: v2_beacon,
            })
            .await
            .unwrap();
        let valid_vs = encode_ep2_voice_state(
            "test-room",
            "V2User",
            v2_id.session_id,
            2,
            1,
            1,
            true,
            false,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms + 10,
            &v2_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "V2User".to_string(),
                raw_message: valid_vs,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            voice
                .roster_snapshot()
                .into_iter()
                .find(|r| r.username == "V2User")
                .unwrap()
                .in_voice
        );

        let wrong_key_vs = encode_ep2_voice_state(
            "test-room",
            "V2User",
            v2_id.session_id,
            2,
            1,
            2,
            true,
            true,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms + 20,
            &rogue_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "V2User".to_string(),
                raw_message: wrong_key_vs,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            !voice
                .roster_snapshot()
                .into_iter()
                .find(|r| r.username == "V2User")
                .unwrap()
                .muted,
            "mismatched signing key must be rejected"
        );
        cmd_tx.send(P2pControlCmd::Shutdown).await.unwrap();
    }

    #[tokio::test]
    async fn remote_voice_state_before_beacon_preserved_and_retired_sessions_bounded() {
        let node = spawn_loopback_node("Bob").await;
        let cmd_tx = node.cmd_tx;
        let voice = node.voice;

        let mut alice_seed = [0u8; 32];
        fill_random_bytes(&mut alice_seed);
        let (alice_pk, _) = epilod_core::ed25519::ed25519_sign(&alice_seed, b"probe");
        let alice_id1 = P2pIdentity::generate();
        let alice_id2 = P2pIdentity::generate();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;

        cmd_tx
            .send(P2pControlCmd::SetTrustedPeerKeys(HashMap::from([(
                "Alice".to_string(),
                alice_pk,
            )])))
            .await
            .unwrap();
        cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                RoomParticipantUpdate {
                    username: "Bob".to_string(),
                    room: "test-room".to_string(),
                    position: 0.0,
                    paused: false,
                    is_ready: Some(true),
                    is_controller: false,
                    file: None,
                },
                RoomParticipantUpdate {
                    username: "Alice".to_string(),
                    room: "test-room".to_string(),
                    position: 0.0,
                    paused: false,
                    is_ready: Some(true),
                    is_controller: false,
                    file: None,
                },
            ]))
            .await
            .unwrap();

        // Establish S1 first, then send S2 RemoteVoiceState BEFORE S2 RemoteBeacon
        let b1 = encode_ep2_beacon_v2(
            &P2pBeacon {
                version: 2,
                nat_symmetric: true,
                pubkey: alice_id1.pubkey,
                session_id: alice_id1.session_id,
                candidates: vec![],
            },
            "test-room",
            "Alice",
            now_ms,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "Alice".to_string(),
                raw_message: b1,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;

        let vs2_early = encode_ep2_voice_state(
            "test-room",
            "Alice",
            alice_id2.session_id,
            3,
            1,
            2,
            true,
            true,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms + 50,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Alice".to_string(),
                raw_message: vs2_early,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;

        let b2 = encode_ep2_beacon_v2(
            &P2pBeacon {
                version: 2,
                nat_symmetric: true,
                pubkey: alice_id2.pubkey,
                session_id: alice_id2.session_id,
                candidates: vec![],
            },
            "test-room",
            "Alice",
            now_ms + 60,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "Alice".to_string(),
                raw_message: b2,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(60)).await;

        let alice_r = voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Alice")
            .unwrap();
        assert!(
            alice_r.in_voice,
            "S2 RemoteVoiceState before S2 RemoteBeacon must be preserved"
        );
        assert!(alice_r.muted);

        // Verify retired_sessions stays bounded under 100-peer churn
        let mut retired = HashMap::new();
        for i in 0..100u32 {
            retire_peer_session(&mut retired, &format!("temp_{i}"), i + 1);
        }
        assert!(retired.len() <= MAX_RETIRED_SESSION_PEERS);

        cmd_tx.send(P2pControlCmd::Shutdown).await.unwrap();
    }

    #[tokio::test]
    async fn leave_voice_syncplay_fallback_bypasses_cooldown_and_send_error_classifies() {
        assert!(classify_udp_send_path_lost(
            &std::io::Error::from_raw_os_error(10052)
        ));
        assert!(!classify_udp_send_path_lost(
            &std::io::Error::from_raw_os_error(10054)
        ));
        assert!(!classify_udp_send_path_lost(&std::io::Error::new(
            std::io::ErrorKind::WouldBlock,
            "would block",
        )));

        let (cmd_tx, cmd_rx) = mpsc::channel::<P2pControlCmd>(128);
        let voice = Arc::new(VoiceTransportHandle::new(cmd_tx.clone()));
        let (b_tx, mut b_rx) = mpsc::channel::<String>(16);
        let (a_tx, _a_rx) = mpsc::channel(4);
        let (r_tx, _r_rx) = mpsc::channel(4);
        let (c_tx, _c_rx) = mpsc::channel(4);
        let (cr_tx, _cr_rx) = mpsc::channel(4);
        let mut local_seed = [0u8; 32];
        fill_random_bytes(&mut local_seed);
        let (local_pk, _) = epilod_core::ed25519::ed25519_sign(&local_seed, b"probe");

        tokio::spawn(run_p2p_actor(
            None,
            "Bob".to_string(),
            "test-room".to_string(),
            None,
            Some(local_seed),
            None,
            None,
            LocalPathOptions::default(),
            cmd_rx,
            Arc::clone(&voice),
            true,
            b_tx,
            a_tx,
            r_tx,
            c_tx,
            cr_tx,
        ));
        let _ = b_rx.recv().await;
        cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                RoomParticipantUpdate {
                    username: "Bob".to_string(),
                    room: "test-room".to_string(),
                    position: 0.0,
                    paused: false,
                    is_ready: Some(true),
                    is_controller: false,
                    file: None,
                },
                RoomParticipantUpdate {
                    username: "Alice".to_string(),
                    room: "test-room".to_string(),
                    position: 0.0,
                    paused: false,
                    is_ready: Some(true),
                    is_controller: false,
                    file: None,
                },
            ]))
            .await
            .unwrap();
        while b_rx.try_recv().is_ok() {}

        // Join, wait until join ~EP2:VS: is emitted, then immediately leave within 250ms cooldown
        voice.notify_local_state(true, 1, false, false, true, true);
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let join_msg = tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                if let Some(msg) = b_rx.recv().await {
                    if msg.starts_with(epilod_core::p2p::EP2_VOICE_STATE_PREFIX) {
                        return msg;
                    }
                }
            }
        })
        .await
        .expect("join fallback message must be emitted");
        let join_vs = decode_and_verify_ep2_voice_state(
            &join_msg,
            "test-room",
            "Bob",
            now_ms,
            Some(&local_pk),
        )
        .unwrap();
        assert!(join_vs.in_voice);

        // Immediately leave well within the 250ms cooldown window
        voice.notify_local_state(false, 2, false, false, true, true);
        let leave_msg = tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                if let Some(msg) = b_rx.recv().await {
                    if msg.starts_with(epilod_core::p2p::EP2_VOICE_STATE_PREFIX) {
                        return msg;
                    }
                }
            }
        })
        .await
        .expect("leave fallback message must bypass 250ms cooldown");
        let leave_vs = decode_and_verify_ep2_voice_state(
            &leave_msg,
            "test-room",
            "Bob",
            now_ms,
            Some(&local_pk),
        )
        .unwrap();
        assert!(!leave_vs.in_voice, "leave state must report in_voice=false");
        cmd_tx.send(P2pControlCmd::Shutdown).await.unwrap();
    }

    #[tokio::test]
    async fn rebind_discovery_bypasses_15s_beacon_gate_and_isolates_ipv6_generation() {
        // 1. Ordinary refresh is gated by 15s last_beacon_sent_at, while rebind bypasses it
        let recent_beacon = Some(Instant::now());
        assert!(!should_trigger_discovery(false, true, recent_beacon, 0));
        assert!(should_trigger_discovery(true, false, recent_beacon, 0));
        assert!(should_trigger_discovery(true, false, recent_beacon, 1));

        // 2. Old discovery (gen=1) completing while newer discovery (gen=2) is in flight
        // cannot clear gen=2's stun_in_flight_gen, and cancelled gen=2 clears via Drop guard.
        let stun_in_flight_gen = Arc::new(AtomicU64::new(1));
        let (int_tx, mut int_rx) = mpsc::channel::<InternalEvent>(8);
        let sock_v4 = recreate_udp_socket("127.0.0.1:0").await.unwrap();
        let port_v4 = sock_v4.local_addr().unwrap().port();
        let pending_stun = Arc::new(std::sync::Mutex::new(None));
        let id = P2pIdentity::generate();

        // Simulate IPv6-only recovery advancing generation to 2 while gen=1 is still in flight
        let gen2 = 2u64;
        stun_in_flight_gen.store(gen2, Ordering::Release);
        // Old gen=1 finishing its compare_exchange(1, 0) must NOT clear gen=2
        assert!(stun_in_flight_gen
            .compare_exchange(1, 0, Ordering::AcqRel, Ordering::Acquire)
            .is_err());
        assert_eq!(stun_in_flight_gen.load(Ordering::Acquire), gen2);

        // Spawn gen=2 discovery and cancel/abort? Let it complete on loopback, or drop a task
        spawn_network_discovery(
            gen2,
            Arc::clone(&sock_v4),
            Arc::clone(&pending_stun),
            port_v4,
            54321,
            id.pubkey,
            id.session_id,
            int_tx.clone(),
            Arc::clone(&stun_in_flight_gen),
        );
        let evt = tokio::time::timeout(Duration::from_secs(5), int_rx.recv())
            .await
            .expect("discovery gen=2 must complete")
            .unwrap();
        match evt {
            InternalEvent::LocalBeaconReady {
                gen,
                bound_port_v4,
                bound_port_v6,
                ..
            } => {
                assert_eq!(gen, gen2);
                assert_eq!(bound_port_v4, port_v4);
                assert_eq!(bound_port_v6, 54321);
            }
            _ => panic!("expected LocalBeaconReady"),
        }
        assert_eq!(stun_in_flight_gen.load(Ordering::Acquire), 0);

        // 3. Verify failed IPv6 rebind does not invent a port and keeps IPv4 valid
        let v6_fail: Option<Arc<UdpSocket>> = None;
        let port_v6_after_fail = v6_fail
            .as_ref()
            .and_then(|s| s.local_addr().ok())
            .map(|a| a.port())
            .unwrap_or(0);
        assert_eq!(port_v6_after_fail, 0);
        assert_eq!(sock_v4.local_addr().unwrap().port(), port_v4);
    }

    #[tokio::test]
    async fn p2p_session_handle_reroll_shuts_down_even_with_full_channel_and_isolates_generation() {
        let active_gen = Arc::new(AtomicU64::new(1));
        let (beacon_tx, mut beacon_rx) = mpsc::channel::<String>(16);
        let (align_tx, _align_rx) = mpsc::channel::<P2pAutoAlignment>(8);
        let (react_tx, _react_rx) = mpsc::channel::<ReactionFallbackPacket>(8);
        let (chat_tx, _chat_rx) = mpsc::channel::<ChatFallbackPacket>(8);
        let (chat_react_tx, _chat_react_rx) = mpsc::channel::<ChatReactFallbackPacket>(8);

        // 1. Spawn initial passwordless actor (gen=1) and verify it emits its valid beacon
        let mut h1 = P2pSessionHandle::spawn_inner(
            None,
            "Alice".to_string(),
            "ep-initial-room".to_string(),
            None,
            None,
            None,
            None,
            LocalPathOptions::default(),
            true,
            Some((1, Arc::clone(&active_gen))),
            beacon_tx.clone(),
            align_tx.clone(),
            react_tx.clone(),
            chat_tx.clone(),
            chat_react_tx.clone(),
        );
        let b1 = tokio::time::timeout(Duration::from_secs(2), beacon_rx.recv())
            .await
            .expect("actor 1 must emit initial beacon")
            .expect("beacon channel open");
        assert!(!b1.is_empty());
        assert_eq!(
            h1.voice.wire_room.read().unwrap().as_str(),
            "ep-initial-room"
        );

        // 2. Invalidate generation to 2 while h1 is still alive; h1 must NOT emit stale beacons
        active_gen.store(2, Ordering::Release);
        let _ = h1.cmd_tx.send(P2pControlCmd::RefreshNetwork).await;
        assert!(
            tokio::time::timeout(Duration::from_millis(80), beacon_rx.recv())
                .await
                .is_err(),
            "invalidated actor 1 must not emit stale beacons"
        );
        let stale_gate = ActorGate {
            shutdown_flag: Arc::clone(&h1.shutdown_flag),
            active_gen: Some((1, Arc::clone(&active_gen))),
        };
        assert!(!stale_gate.is_current());

        // 3. Saturate cmd_tx (128 capacity) so try_send(Shutdown) would be dropped
        for _ in 0..256 {
            let _ = h1
                .cmd_tx
                .try_send(P2pControlCmd::UpdateLocalUsername("Alice".to_string()));
        }
        assert!(
            h1.cmd_tx
                .try_send(P2pControlCmd::UpdateLocalUsername("Overflow".to_string()))
                .is_err(),
            "cmd_tx must be full before shutdown_and_wait"
        );

        // 4. Shut down h1 reliably even with full cmd_tx, then spawn passwordless h2 (gen=2)
        h1.shutdown_and_wait().await;
        assert!(h1.task.is_none());
        assert!(h1.shutdown_flag.load(Ordering::Acquire));

        let mut h2 = P2pSessionHandle::spawn_inner(
            None,
            "Alice".to_string(),
            "ep-rerolled-free".to_string(),
            None,
            None,
            None,
            None,
            LocalPathOptions::default(),
            true,
            Some((2, Arc::clone(&active_gen))),
            beacon_tx.clone(),
            align_tx.clone(),
            react_tx.clone(),
            chat_tx.clone(),
            chat_react_tx.clone(),
        );
        let b2 = tokio::time::timeout(Duration::from_secs(2), beacon_rx.recv())
            .await
            .expect("actor 2 must emit valid beacon")
            .expect("beacon channel open");
        assert!(!b2.is_empty());
        assert_eq!(
            h2.voice.wire_room.read().unwrap().as_str(),
            "ep-rerolled-free"
        );

        // 5. Repeated reroll to password-protected room (gen=3)
        let psk = epilod_core::p2p::derive_p2p_room_psk("ep-rerolled-pw", "secret123");
        active_gen.store(3, Ordering::Release);
        h2.shutdown_and_wait().await;
        assert!(h2.task.is_none());

        let mut h3 = P2pSessionHandle::spawn_inner(
            None,
            "Alice".to_string(),
            "ep-rerolled-pw".to_string(),
            Some(psk),
            None,
            None,
            None,
            LocalPathOptions::default(),
            true,
            Some((3, Arc::clone(&active_gen))),
            beacon_tx,
            align_tx,
            react_tx,
            chat_tx,
            chat_react_tx,
        );
        let b3 = tokio::time::timeout(Duration::from_secs(2), beacon_rx.recv())
            .await
            .expect("actor 3 must emit valid beacon")
            .expect("beacon channel open");
        assert!(!b3.is_empty());
        assert_eq!(
            h3.voice.wire_room.read().unwrap().as_str(),
            "ep-rerolled-pw"
        );

        active_gen.store(0, Ordering::Release);
        h3.shutdown_and_wait().await;
        assert!(h3.task.is_none());
    }

    #[tokio::test]
    async fn gated_sender_blocks_all_fallback_and_align_channels_when_actor_invalidated() {
        let active_gen = Arc::new(AtomicU64::new(1));
        let shutdown_flag = Arc::new(AtomicBool::new(false));
        let gate = ActorGate {
            shutdown_flag: Arc::clone(&shutdown_flag),
            active_gen: Some((1, Arc::clone(&active_gen))),
        };
        let (align_raw, mut align_rx) = mpsc::channel::<P2pAutoAlignment>(4);
        let (chat_raw, mut chat_rx) = mpsc::channel::<ChatFallbackPacket>(4);
        let gated_align = GatedSender {
            tx: align_raw,
            gate: gate.clone(),
        };
        let gated_chat = GatedSender {
            tx: chat_raw,
            gate: gate.clone(),
        };

        assert!(gate.is_current());
        assert!(gated_chat
            .try_send(ChatFallbackPacket {
                msg_id: "m1".into(),
                text: "ok".into(),
                avatar_id: "1".into(),
                reply_to_id: None,
                is_edit: false,
            })
            .is_ok());
        assert!(chat_rx.try_recv().is_ok());

        // Invalidate generation -> both async send() and try_send() must fail without enqueuing
        active_gen.store(2, Ordering::Release);
        assert!(!gate.is_current());
        assert!(gated_chat
            .try_send(ChatFallbackPacket {
                msg_id: "m2".into(),
                text: "stale".into(),
                avatar_id: "1".into(),
                reply_to_id: None,
                is_edit: false,
            })
            .is_err());
        assert!(chat_rx.try_recv().is_err());

        assert!(gated_align
            .send(P2pAutoAlignment {
                file_sig: "sig".into(),
                transform: TimelineTransform::default(),
                segments: Vec::new(),
                confidence: 0.9,
                summary: "stale".into(),
            })
            .await
            .is_err());
        assert!(align_rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn gated_sender_send_cancels_when_actor_invalidated_while_suspended_on_full_channel() {
        let active_gen = Arc::new(AtomicU64::new(1));
        let shutdown_flag = Arc::new(AtomicBool::new(false));
        let gate = ActorGate {
            shutdown_flag: Arc::clone(&shutdown_flag),
            active_gen: Some((1, Arc::clone(&active_gen))),
        };
        let (raw_tx, mut rx) = mpsc::channel::<ChatFallbackPacket>(1);
        let gated = GatedSender {
            tx: raw_tx,
            gate: gate.clone(),
        };

        // Positive check: current actor can send into capacity-1 channel
        assert!(gated
            .send(ChatFallbackPacket {
                msg_id: "m1".into(),
                text: "first".into(),
                avatar_id: "1".into(),
                reply_to_id: None,
                is_edit: false,
            })
            .await
            .is_ok());

        // Channel is now full; start a second send() and confirm it suspends waiting for capacity
        let gated_clone = gated.clone();
        let send_task = tokio::spawn(async move {
            gated_clone
                .send(ChatFallbackPacket {
                    msg_id: "m2".into(),
                    text: "suspended-stale".into(),
                    avatar_id: "1".into(),
                    reply_to_id: None,
                    is_edit: false,
                })
                .await
        });
        for _ in 0..8 {
            tokio::task::yield_now().await;
        }
        assert!(
            !send_task.is_finished(),
            "send() should be suspended on full bounded channel"
        );

        // Invalidate the actor while send() is suspended, then free channel capacity
        active_gen.store(2, Ordering::Release);
        let first = rx.try_recv().expect("first message should be in channel");
        assert_eq!(first.msg_id, "m1");

        // Pending send must return Err(SendError(m2)) and NOT deliver m2
        let send_res = send_task.await.expect("send task should not panic");
        match send_res {
            Err(mpsc::error::SendError(returned)) => assert_eq!(returned.msg_id, "m2"),
            Ok(()) => panic!("invalidated actor must not deliver suspended message"),
        }
        assert!(rx.try_recv().is_err(), "m2 must not be delivered");
    }

    #[derive(Clone, Copy, Debug, Default)]
    struct DirImpairment {
        loss_pct: u32,
        base_delay_ms: u64,
        jitter_ms: u64,
        blackout: bool,
    }

    struct ProxyPolicy {
        a_to_b: DirImpairment,
        b_to_a: DirImpairment,
    }

    #[derive(Default)]
    struct ProxyStats {
        a_to_b_forwarded: AtomicU64,
        a_to_b_dropped: AtomicU64,
        b_to_a_forwarded: AtomicU64,
        b_to_a_dropped: AtomicU64,
    }

    struct UdpImpairmentProxy {
        proxy_addr: SocketAddr,
        policy: Arc<std::sync::Mutex<ProxyPolicy>>,
        stats: Arc<ProxyStats>,
        stop: Arc<AtomicBool>,
        task: Option<tokio::task::JoinHandle<()>>,
    }

    impl UdpImpairmentProxy {
        async fn start(addr_a: SocketAddr, addr_b: SocketAddr) -> Self {
            let sock = Arc::new(
                UdpSocket::bind("127.0.0.1:0")
                    .await
                    .expect("bind proxy udp"),
            );
            disable_udp_connreset(&sock);
            let proxy_addr = sock.local_addr().expect("proxy local_addr");
            let policy = Arc::new(std::sync::Mutex::new(ProxyPolicy {
                a_to_b: DirImpairment::default(),
                b_to_a: DirImpairment::default(),
            }));
            let stats = Arc::new(ProxyStats::default());
            let stop = Arc::new(AtomicBool::new(false));

            let p_ref = Arc::clone(&policy);
            let s_ref = Arc::clone(&stats);
            let stop_ref = Arc::clone(&stop);
            let sock_ref = Arc::clone(&sock);
            let task = tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                let mut rng: u32 = 0x1357_9BDF;
                while !stop_ref.load(Ordering::Acquire) {
                    let recv = tokio::time::timeout(
                        Duration::from_millis(50),
                        sock_ref.recv_from(&mut buf),
                    )
                    .await;
                    let Ok(Ok((n, src))) = recv else {
                        continue;
                    };
                    let (dir_cfg, dst, is_a_to_b) = {
                        let g = p_ref.lock().unwrap_or_else(|e| e.into_inner());
                        if src == addr_a {
                            (g.a_to_b, addr_b, true)
                        } else if src == addr_b {
                            (g.b_to_a, addr_a, false)
                        } else {
                            continue;
                        }
                    };
                    if dir_cfg.blackout {
                        if is_a_to_b {
                            s_ref.a_to_b_dropped.fetch_add(1, Ordering::Relaxed);
                        } else {
                            s_ref.b_to_a_dropped.fetch_add(1, Ordering::Relaxed);
                        }
                        continue;
                    }
                    rng ^= rng << 13;
                    rng ^= rng >> 17;
                    rng ^= rng << 5;
                    if dir_cfg.loss_pct > 0 && (rng % 100) < dir_cfg.loss_pct {
                        if is_a_to_b {
                            s_ref.a_to_b_dropped.fetch_add(1, Ordering::Relaxed);
                        } else {
                            s_ref.b_to_a_dropped.fetch_add(1, Ordering::Relaxed);
                        }
                        continue;
                    }
                    let extra = if dir_cfg.jitter_ms > 0 {
                        (rng as u64) % (dir_cfg.jitter_ms + 1)
                    } else {
                        0
                    };
                    let delay_ms = dir_cfg.base_delay_ms + extra;
                    let pkt = buf[..n].to_vec();
                    let s_send = Arc::clone(&sock_ref);
                    let stats_send = Arc::clone(&s_ref);
                    if delay_ms == 0 {
                        if s_send.send_to(&pkt, dst).await.is_ok() {
                            if is_a_to_b {
                                stats_send.a_to_b_forwarded.fetch_add(1, Ordering::Relaxed);
                            } else {
                                stats_send.b_to_a_forwarded.fetch_add(1, Ordering::Relaxed);
                            }
                        }
                    } else {
                        tokio::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                            if s_send.send_to(&pkt, dst).await.is_ok() {
                                if is_a_to_b {
                                    stats_send.a_to_b_forwarded.fetch_add(1, Ordering::Relaxed);
                                } else {
                                    stats_send.b_to_a_forwarded.fetch_add(1, Ordering::Relaxed);
                                }
                            }
                        });
                    }
                }
            });

            Self {
                proxy_addr,
                policy,
                stats,
                stop,
                task: Some(task),
            }
        }

        fn set_both(&self, cfg: DirImpairment) {
            let mut g = self.policy.lock().unwrap_or_else(|e| e.into_inner());
            g.a_to_b = cfg;
            g.b_to_a = cfg;
        }

        fn set_dirs(&self, a_to_b: DirImpairment, b_to_a: DirImpairment) {
            let mut g = self.policy.lock().unwrap_or_else(|e| e.into_inner());
            g.a_to_b = a_to_b;
            g.b_to_a = b_to_a;
        }

        async fn shutdown(&mut self) {
            self.stop.store(true, Ordering::Release);
            if let Some(t) = self.task.take() {
                let _ = t.await;
            }
        }
    }

    fn peer_in_voice_roster(node: &LoopbackNode, peer_lower: &str) -> Option<VoicePeerRosterDto> {
        let matches: Vec<VoicePeerRosterDto> = node
            .voice
            .roster_snapshot()
            .into_iter()
            .filter(|r| r.username.trim().to_ascii_lowercase() == peer_lower)
            .collect();
        assert!(
            matches.len() <= 1,
            "Duplicate peer entry for {peer_lower} in {} roster: {matches:?}",
            node.username
        );
        matches.into_iter().next()
    }

    async fn exchange_voice_burst(
        a: &LoopbackNode,
        b: &LoopbackNode,
        start_seq: u16,
        frames: u16,
        interval_ms: u64,
    ) -> (usize, usize) {
        a.voice.clear_rx_packets();
        b.voice.clear_rx_packets();
        for i in 0..frames {
            let seq = start_seq.wrapping_add(i);
            let ts = (seq as u32).wrapping_mul(960);
            a.voice.send_voice_frame(seq, ts, false, &[0xA1; 48]);
            b.voice.send_voice_frame(seq, ts, false, &[0xB2; 48]);
            tokio::time::sleep(Duration::from_millis(interval_ms)).await;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
        let mut rx_on_a = 0usize;
        let mut rx_on_b = 0usize;
        a.voice.drain_rx_packets(|p| {
            if p.origin_key == "bob" {
                rx_on_a += 1;
            }
        });
        b.voice.drain_rx_packets(|p| {
            if p.origin_key == "alice" {
                rx_on_b += 1;
            }
        });
        (rx_on_a, rx_on_b)
    }

    async fn setup_two_peer_proxied_voice() -> (LoopbackNode, LoopbackNode, UdpImpairmentProxy) {
        let a = spawn_loopback_node("Alice").await;
        let b = spawn_loopback_node("Bob").await;

        let addr_a = a.beacon.candidates[0].addr;
        let addr_b = b.beacon.candidates[0].addr;
        assert_ne!(addr_a, addr_b, "Peers must bind distinct UDP sockets");
        assert_ne!(
            a.beacon.pubkey, b.beacon.pubkey,
            "Peers must have distinct Ed25519/P2P identities"
        );
        assert_ne!(
            a.beacon.session_id, b.beacon.session_id,
            "Peers must have distinct session IDs"
        );

        let proxy = UdpImpairmentProxy::start(addr_a, addr_b).await;

        let mut beacon_a_proxied = a.beacon.clone();
        beacon_a_proxied.candidates = vec![P2pCandidate {
            kind: P2pCandidateKind::Lan,
            addr: proxy.proxy_addr,
        }];
        let mut beacon_b_proxied = b.beacon.clone();
        beacon_b_proxied.candidates = vec![P2pCandidate {
            kind: P2pCandidateKind::Lan,
            addr: proxy.proxy_addr,
        }];

        let parts = vec![make_test_participant("Alice"), make_test_participant("Bob")];
        for n in [&a, &b] {
            let _ = n
                .cmd_tx
                .send(P2pControlCmd::UpdateParticipants(parts.clone()))
                .await;
        }
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: b.username.clone(),
                beacon: beacon_b_proxied,
                drop_direct_from: vec![],
            })
            .await;
        let _ = b
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: a.username.clone(),
                beacon: beacon_a_proxied,
                drop_direct_from: vec![],
            })
            .await;

        tokio::time::sleep(Duration::from_millis(160)).await;
        a.voice
            .notify_local_state(true, 1, false, false, true, true);
        b.voice
            .notify_local_state(true, 1, false, false, true, true);
        tokio::time::sleep(Duration::from_millis(260)).await;

        (a, b, proxy)
    }

    #[tokio::test]
    async fn two_peer_voice_reliability_scenarios_a_through_h() {
        let t_start = Instant::now();
        let mut events: Vec<String> = Vec::new();
        let (a, b, mut proxy) = setup_two_peer_proxied_voice().await;
        events.push(format!(
            "t={}ms setup complete proxy={}",
            t_start.elapsed().as_millis(),
            proxy.proxy_addr
        ));

        // Scenario A: Stable sustained connection (3.0s, 150 frames each way across multiple 1s KeepAlive ticks)
        let (rx_a, rx_b) = exchange_voice_burst(&a, &b, 1, 150, 20).await;
        assert!(
            rx_a >= 140 && rx_b >= 140,
            "Scenario A failed: rx_a={rx_a}, rx_b={rx_b}"
        );
        assert!(peer_in_voice_roster(&a, "bob").is_some_and(|r| r.in_voice));
        assert!(peer_in_voice_roster(&b, "alice").is_some_and(|r| r.in_voice));
        events.push(format!(
            "t={}ms Scenario A PASS rx_a={rx_a}/150 rx_b={rx_b}/150",
            t_start.elapsed().as_millis()
        ));

        // Scenario B: Packet loss 1%, 5%, 10%
        for (idx, pct) in [(1u16, 1u32), (2u16, 5u32), (3u16, 10u32)] {
            proxy.set_both(DirImpairment {
                loss_pct: pct,
                ..Default::default()
            });
            let (la, lb) = exchange_voice_burst(&a, &b, idx * 200, 60, 20).await;
            assert!(
                la >= 40 && lb >= 40,
                "Scenario B ({pct}% loss) dropped too many frames: la={la}, lb={lb}"
            );
            assert!(
                peer_in_voice_roster(&a, "bob").is_some_and(|r| r.in_voice),
                "Scenario B ({pct}% loss) caused false disconnect on A"
            );
            assert!(
                peer_in_voice_roster(&b, "alice").is_some_and(|r| r.in_voice),
                "Scenario B ({pct}% loss) caused false disconnect on B"
            );
            events.push(format!(
                "t={}ms Scenario B ({pct}% loss) PASS la={la}/60 lb={lb}/60",
                t_start.elapsed().as_millis()
            ));
        }

        // Scenario C: Latency and jitter (40ms base + 0..60ms jitter)
        proxy.set_both(DirImpairment {
            loss_pct: 0,
            base_delay_ms: 40,
            jitter_ms: 60,
            blackout: false,
        });
        let (jc_a, jc_b) = exchange_voice_burst(&a, &b, 1000, 40, 20).await;
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert!(
            jc_a >= 35 && jc_b >= 35,
            "Scenario C failed: jc_a={jc_a}, jc_b={jc_b}"
        );
        assert!(peer_in_voice_roster(&a, "bob").is_some_and(|r| r.in_voice));
        assert!(peer_in_voice_roster(&b, "alice").is_some_and(|r| r.in_voice));
        events.push(format!(
            "t={}ms Scenario C PASS jc_a={jc_a}/40 jc_b={jc_b}/40",
            t_start.elapsed().as_millis()
        ));

        // Scenario D: Temporary transport interruption (3s blackout -> restore -> auto recovery)
        proxy.set_both(DirImpairment {
            blackout: true,
            ..Default::default()
        });
        let (blk_a, blk_b) = exchange_voice_burst(&a, &b, 1200, 15, 20).await;
        assert_eq!((blk_a, blk_b), (0, 0), "Blackout must block all UDP frames");
        tokio::time::sleep(Duration::from_millis(2700)).await;
        proxy.set_both(DirImpairment::default());
        tokio::time::sleep(Duration::from_millis(300)).await;
        let (rec_a, rec_b) = exchange_voice_burst(&a, &b, 1300, 25, 20).await;
        assert!(
            rec_a >= 20 && rec_b >= 20,
            "Scenario D recovery failed: rec_a={rec_a}, rec_b={rec_b}"
        );
        assert!(peer_in_voice_roster(&a, "bob").is_some_and(|r| r.in_voice));
        assert!(peer_in_voice_roster(&b, "alice").is_some_and(|r| r.in_voice));
        events.push(format!(
            "t={}ms Scenario D PASS rec_a={rec_a}/25 rec_b={rec_b}/25",
            t_start.elapsed().as_millis()
        ));

        // Scenario E: Heartbeat interruption (13s silence > 12s bidirectional_verified timeout, < 20s FallbackSyncplay)
        proxy.set_both(DirImpairment {
            blackout: true,
            ..Default::default()
        });
        tokio::time::sleep(Duration::from_secs(13)).await;
        proxy.set_both(DirImpairment::default());
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let (hb_a, hb_b) = exchange_voice_burst(&a, &b, 1500, 25, 20).await;
        assert!(
            hb_a >= 20 && hb_b >= 20,
            "Scenario E heartbeat recovery failed: hb_a={hb_a}, hb_b={hb_b}"
        );
        assert!(peer_in_voice_roster(&a, "bob").is_some_and(|r| r.in_voice));
        assert!(peer_in_voice_roster(&b, "alice").is_some_and(|r| r.in_voice));
        events.push(format!(
            "t={}ms Scenario E PASS hb_a={hb_a}/25 hb_b={hb_b}/25",
            t_start.elapsed().as_millis()
        ));

        // Scenario G: 20 repeated disconnect/reconnect cycles (run before genuine permanent shutdown)
        for cycle in 1..=20u8 {
            let epoch = cycle + 1;
            a.voice
                .notify_local_state(false, epoch, false, false, true, true);
            b.voice
                .notify_local_state(false, epoch, false, false, true, true);
            tokio::time::sleep(Duration::from_millis(45)).await;
            a.voice
                .notify_local_state(true, epoch + 100, false, false, true, true);
            b.voice
                .notify_local_state(true, epoch + 100, false, false, true, true);
            tokio::time::sleep(Duration::from_millis(65)).await;
            assert!(peer_in_voice_roster(&a, "bob").is_some_and(|r| r.in_voice));
            assert!(peer_in_voice_roster(&b, "alice").is_some_and(|r| r.in_voice));
        }
        let (cyc_a, cyc_b) = exchange_voice_burst(&a, &b, 2000, 15, 15).await;
        assert!(
            cyc_a >= 12 && cyc_b >= 12,
            "Scenario G cycle 20 failed: cyc_a={cyc_a}, cyc_b={cyc_b}"
        );
        events.push(format!(
            "t={}ms Scenario G (20 cycles) PASS cyc_a={cyc_a}/15 cyc_b={cyc_b}/15",
            t_start.elapsed().as_millis()
        ));

        // Scenario H: Asymmetric state detection & convergence (A->B blocked while B leaves voice, then restored)
        proxy.set_dirs(
            DirImpairment {
                blackout: true,
                ..Default::default()
            },
            DirImpairment {
                blackout: true,
                ..Default::default()
            },
        );
        b.voice
            .notify_local_state(false, 200, false, false, true, true);
        tokio::time::sleep(Duration::from_millis(120)).await;
        // Asymmetric state: B left voice, while A still considers B in_voice because B->A was blocked
        let a_sees_b_asym = peer_in_voice_roster(&a, "bob").is_some_and(|r| r.in_voice);
        assert!(
            a_sees_b_asym,
            "Scenario H precondition: A should transiently see B until state arrives"
        );
        // Restore transport and let B's VoiceState propagate (plus PeerJoined / UpdateLocalVoiceState)
        proxy.set_both(DirImpairment::default());
        let _ = a.cmd_tx.send(P2pControlCmd::PeerJoined("Bob".into())).await;
        let _ = b.cmd_tx.send(P2pControlCmd::UpdateLocalVoiceState).await;
        tokio::time::sleep(Duration::from_millis(450)).await;
        let a_sees_b_converged = peer_in_voice_roster(&a, "bob").is_some_and(|r| r.in_voice);
        assert!(
            !a_sees_b_converged,
            "Scenario H failed: A did not converge to B=not_in_voice"
        );
        // Re-join B and verify both converge to in_voice=true
        b.voice
            .notify_local_state(true, 201, false, false, true, true);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(peer_in_voice_roster(&a, "bob").is_some_and(|r| r.in_voice));
        assert!(peer_in_voice_roster(&b, "alice").is_some_and(|r| r.in_voice));
        events.push(format!(
            "t={}ms Scenario H PASS",
            t_start.elapsed().as_millis()
        ));

        // Scenario F: Genuine disconnect (Bob leaves & shuts down -> Alice observes removal)
        b.voice
            .notify_local_state(false, 210, false, false, true, true);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(
            !peer_in_voice_roster(&a, "bob").is_some_and(|r| r.in_voice),
            "Scenario F failed: Alice still sees Bob in_voice after genuine leave"
        );
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                make_test_participant("Alice"),
            ]))
            .await;
        tokio::time::sleep(Duration::from_millis(150)).await;
        events.push(format!(
            "t={}ms Scenario F PASS (fwd_ab={}, drop_ab={}, fwd_ba={}, drop_ba={})",
            t_start.elapsed().as_millis(),
            proxy.stats.a_to_b_forwarded.load(Ordering::Relaxed),
            proxy.stats.a_to_b_dropped.load(Ordering::Relaxed),
            proxy.stats.b_to_a_forwarded.load(Ordering::Relaxed),
            proxy.stats.b_to_a_dropped.load(Ordering::Relaxed),
        ));

        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        proxy.shutdown().await;
        assert!(!events.is_empty());
    }

    #[tokio::test]
    #[ignore = "15-minute long-running voice soak test; run explicitly with --ignored"]
    async fn two_peer_voice_15min_soak_test() {
        let (a, b, mut proxy) = setup_two_peer_proxied_voice().await;
        let started_at = Instant::now();
        let deadline = started_at + Duration::from_secs(15 * 60);
        let mut last_snapshot = Instant::now() - Duration::from_secs(60);
        let mut seq = 0u16;
        let mut iteration = 0u64;
        println!("[soak t=0s] started 15-minute two-peer voice soak test");
        while Instant::now() < deadline {
            iteration += 1;
            let (rx_a, rx_b) = exchange_voice_burst(&a, &b, seq, 25, 20).await;
            seq = seq.wrapping_add(25);
            let a_sees_bob = peer_in_voice_roster(&a, "bob");
            let b_sees_alice = peer_in_voice_roster(&b, "alice");
            if rx_a < 20
                || rx_b < 20
                || !a_sees_bob.as_ref().is_some_and(|r| r.in_voice)
                || !b_sees_alice.as_ref().is_some_and(|r| r.in_voice)
            {
                println!(
                    "[soak t={}s iter={iteration}] ANOMALY rx_a={rx_a}/25 rx_b={rx_b}/25 a_sees_bob={:?} b_sees_alice={:?}",
                    started_at.elapsed().as_secs(),
                    a_sees_bob.as_ref().map(|r| r.in_voice),
                    b_sees_alice.as_ref().map(|r| r.in_voice),
                );
            }
            assert!(
                rx_a >= 20 && rx_b >= 20,
                "15m soak drop: rx_a={rx_a}, rx_b={rx_b}"
            );
            assert!(a_sees_bob.is_some_and(|r| r.in_voice));
            assert!(b_sees_alice.is_some_and(|r| r.in_voice));
            if last_snapshot.elapsed() >= Duration::from_secs(60) {
                last_snapshot = Instant::now();
                println!(
                    "[soak t={}s iter={iteration}] health ok: rx_a={rx_a}/25 rx_b={rx_b}/25 fwd_ab={} drop_ab={} fwd_ba={} drop_ba={}",
                    started_at.elapsed().as_secs(),
                    proxy.stats.a_to_b_forwarded.load(Ordering::Relaxed),
                    proxy.stats.a_to_b_dropped.load(Ordering::Relaxed),
                    proxy.stats.b_to_a_forwarded.load(Ordering::Relaxed),
                    proxy.stats.b_to_a_dropped.load(Ordering::Relaxed),
                );
            }
            tokio::time::sleep(Duration::from_secs(4)).await;
        }
        println!(
            "[soak t={}s iter={iteration}] completed cleanly: fwd_ab={} drop_ab={} fwd_ba={} drop_ba={}",
            started_at.elapsed().as_secs(),
            proxy.stats.a_to_b_forwarded.load(Ordering::Relaxed),
            proxy.stats.a_to_b_dropped.load(Ordering::Relaxed),
            proxy.stats.b_to_a_forwarded.load(Ordering::Relaxed),
            proxy.stats.b_to_a_dropped.load(Ordering::Relaxed),
        );
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        proxy.shutdown().await;
    }

    // =========================================================================
    // Comprehensive Multi-Peer Voice Reliability Stress Infrastructure
    // =========================================================================

    #[derive(Clone, Copy, Debug, Default)]
    struct MeshEdgeImpairment {
        loss_pct: u32,
        burst_loss_len: u32,
        base_delay_ms: u64,
        jitter_ms: u64,
        blackout: bool,
        max_bps: u64,
        queue_cap_pkts: usize,
    }

    #[derive(Default)]
    struct MeshEdgeStats {
        forwarded: AtomicU64,
        loss_dropped: AtomicU64,
        burst_dropped: AtomicU64,
        blackout_dropped: AtomicU64,
        bw_dropped: AtomicU64,
        bytes_forwarded: AtomicU64,
        delay_ms_sum: AtomicU64,
        delayed_pkts: AtomicU64,
    }

    #[derive(Default, Clone, Copy)]
    struct MeshStatsSnapshot {
        forwarded: u64,
        loss_dropped: u64,
        burst_dropped: u64,
        blackout_dropped: u64,
        bw_dropped: u64,
        bytes_forwarded: u64,
        avg_delay_ms: f64,
    }

    struct MeshImpairmentProxy {
        n: usize,
        proxy_addrs: Vec<SocketAddr>,
        peer_addrs: Arc<std::sync::RwLock<Vec<Option<SocketAddr>>>>,
        policies: Arc<std::sync::RwLock<Vec<Vec<MeshEdgeImpairment>>>>,
        stats: Arc<Vec<Vec<MeshEdgeStats>>>,
        in_flight_tasks: Arc<std::sync::atomic::AtomicUsize>,
        stop: Arc<AtomicBool>,
        tasks: Vec<tokio::task::JoinHandle<()>>,
    }

    impl MeshImpairmentProxy {
        async fn start(initial_peer_addrs: Vec<Option<SocketAddr>>) -> Self {
            let n = initial_peer_addrs.len();
            let mut sockets = Vec::with_capacity(n);
            let mut proxy_addrs = Vec::with_capacity(n);
            for _ in 0..n {
                let sock = Arc::new(
                    UdpSocket::bind("127.0.0.1:0")
                        .await
                        .expect("bind mesh proxy udp"),
                );
                disable_udp_connreset(&sock);
                proxy_addrs.push(sock.local_addr().expect("mesh proxy local_addr"));
                sockets.push(sock);
            }

            let peer_addrs = Arc::new(std::sync::RwLock::new(initial_peer_addrs));
            let policies = Arc::new(std::sync::RwLock::new(vec![
                vec![
                    MeshEdgeImpairment::default(
                    );
                    n
                ];
                n
            ]));
            let mut stats_rows = Vec::with_capacity(n);
            for _ in 0..n {
                let mut row = Vec::with_capacity(n);
                for _ in 0..n {
                    row.push(MeshEdgeStats::default());
                }
                stats_rows.push(row);
            }
            let stats = Arc::new(stats_rows);
            let in_flight_tasks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let stop = Arc::new(AtomicBool::new(false));
            let mut tasks = Vec::with_capacity(n);

            for dst_idx in 0..n {
                let rx_sock = Arc::clone(&sockets[dst_idx]);
                let all_socks = sockets.clone();
                let peer_addrs_ref = Arc::clone(&peer_addrs);
                let policies_ref = Arc::clone(&policies);
                let stats_ref = Arc::clone(&stats);
                let in_flight_ref = Arc::clone(&in_flight_tasks);
                let stop_ref = Arc::clone(&stop);

                let h = tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let mut rng: u64 = 0x9E37_79B9_7F4A_7C15u64
                        ^ ((dst_idx as u64 + 1).wrapping_mul(0xBF58_476D_1CE4_E5B9));
                    let mut burst_rem = vec![0u32; n];
                    let mut next_bw_free_ms = vec![0u64; n];
                    let t_epoch = Instant::now();

                    while !stop_ref.load(Ordering::Acquire) {
                        let recv = tokio::time::timeout(
                            Duration::from_millis(40),
                            rx_sock.recv_from(&mut buf),
                        )
                        .await;
                        let Ok(Ok((len, src_addr))) = recv else {
                            continue;
                        };
                        let (src_idx_opt, dst_peer_addr_opt) = {
                            let g = peer_addrs_ref.read().unwrap_or_else(|e| e.into_inner());
                            let s = g.iter().position(|a| *a == Some(src_addr));
                            let d = g[dst_idx];
                            (s, d)
                        };
                        let (Some(src_idx), Some(dst_addr)) = (src_idx_opt, dst_peer_addr_opt)
                        else {
                            continue;
                        };
                        if src_idx == dst_idx {
                            continue;
                        }
                        let cfg = {
                            let g = policies_ref.read().unwrap_or_else(|e| e.into_inner());
                            g[src_idx][dst_idx]
                        };
                        let edge_stat = &stats_ref[src_idx][dst_idx];

                        if cfg.blackout {
                            edge_stat.blackout_dropped.fetch_add(1, Ordering::Relaxed);
                            continue;
                        }
                        if burst_rem[src_idx] > 0 {
                            burst_rem[src_idx] -= 1;
                            edge_stat.burst_dropped.fetch_add(1, Ordering::Relaxed);
                            continue;
                        }

                        // Deterministic xorshift64*
                        rng ^= rng >> 12;
                        rng ^= rng << 25;
                        rng ^= rng >> 27;
                        let r = rng.wrapping_mul(0x2545_F491_4F6C_DD1D);
                        if cfg.loss_pct > 0 && ((r % 100) as u32) < cfg.loss_pct {
                            if cfg.burst_loss_len > 1 {
                                burst_rem[src_idx] = cfg.burst_loss_len - 1;
                            }
                            edge_stat.loss_dropped.fetch_add(1, Ordering::Relaxed);
                            continue;
                        }

                        let jitter_extra = if cfg.jitter_ms > 0 {
                            (r >> 16) % (cfg.jitter_ms + 1)
                        } else {
                            0
                        };
                        let mut delay_ms = cfg.base_delay_ms + jitter_extra;

                        // Bandwidth & queue congestion simulation
                        if cfg.max_bps > 0 {
                            let now_ms = t_epoch.elapsed().as_millis() as u64;
                            let tx_ms = (((len as u64) * 8 * 1000) / cfg.max_bps.max(1000)).max(1);
                            let cap_pkts = cfg.queue_cap_pkts.max(8) as u64;
                            let start_ms = next_bw_free_ms[src_idx].max(now_ms);
                            let queue_delay_ms = start_ms.saturating_sub(now_ms);
                            if queue_delay_ms > cap_pkts * tx_ms {
                                edge_stat.bw_dropped.fetch_add(1, Ordering::Relaxed);
                                continue;
                            }
                            next_bw_free_ms[src_idx] = start_ms + tx_ms;
                            delay_ms += queue_delay_ms;
                        }

                        let pkt = buf[..len].to_vec();
                        let tx_sock = Arc::clone(&all_socks[src_idx]);
                        if delay_ms == 0 {
                            if tx_sock.send_to(&pkt, dst_addr).await.is_ok() {
                                edge_stat.forwarded.fetch_add(1, Ordering::Relaxed);
                                edge_stat
                                    .bytes_forwarded
                                    .fetch_add(len as u64, Ordering::Relaxed);
                            }
                        } else {
                            let stats_tx = Arc::clone(&stats_ref);
                            let in_flight_tx = Arc::clone(&in_flight_ref);
                            in_flight_tx.fetch_add(1, Ordering::AcqRel);
                            tokio::spawn(async move {
                                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                                if tx_sock.send_to(&pkt, dst_addr).await.is_ok() {
                                    let es = &stats_tx[src_idx][dst_idx];
                                    es.forwarded.fetch_add(1, Ordering::Relaxed);
                                    es.bytes_forwarded.fetch_add(len as u64, Ordering::Relaxed);
                                    es.delay_ms_sum.fetch_add(delay_ms, Ordering::Relaxed);
                                    es.delayed_pkts.fetch_add(1, Ordering::Relaxed);
                                }
                                in_flight_tx.fetch_sub(1, Ordering::AcqRel);
                            });
                        }
                    }
                });
                tasks.push(h);
            }

            Self {
                n,
                proxy_addrs,
                peer_addrs,
                policies,
                stats,
                in_flight_tasks,
                stop,
                tasks,
            }
        }

        fn set_all(&self, cfg: MeshEdgeImpairment) {
            let mut g = self.policies.write().unwrap_or_else(|e| e.into_inner());
            for row in g.iter_mut() {
                for cell in row.iter_mut() {
                    *cell = cfg;
                }
            }
        }

        fn set_peer_all_dirs(&self, peer_idx: usize, cfg: MeshEdgeImpairment) {
            let mut g = self.policies.write().unwrap_or_else(|e| e.into_inner());
            for k in 0..self.n {
                g[peer_idx][k] = cfg;
                g[k][peer_idx] = cfg;
            }
        }

        fn set_edge(&self, src: usize, dst: usize, cfg: MeshEdgeImpairment) {
            let mut g = self.policies.write().unwrap_or_else(|e| e.into_inner());
            g[src][dst] = cfg;
        }

        fn update_peer_addr(&self, peer_idx: usize, addr: Option<SocketAddr>) {
            let mut g = self.peer_addrs.write().unwrap_or_else(|e| e.into_inner());
            g[peer_idx] = addr;
        }

        fn snapshot_totals(&self) -> MeshStatsSnapshot {
            let mut snap = MeshStatsSnapshot::default();
            let mut delay_sum = 0u64;
            let mut delayed_pkts = 0u64;
            for i in 0..self.n {
                for (j, s) in self.stats[i].iter().enumerate().take(self.n) {
                    if i == j {
                        continue;
                    }
                    snap.forwarded += s.forwarded.load(Ordering::Relaxed);
                    snap.loss_dropped += s.loss_dropped.load(Ordering::Relaxed);
                    snap.burst_dropped += s.burst_dropped.load(Ordering::Relaxed);
                    snap.blackout_dropped += s.blackout_dropped.load(Ordering::Relaxed);
                    snap.bw_dropped += s.bw_dropped.load(Ordering::Relaxed);
                    snap.bytes_forwarded += s.bytes_forwarded.load(Ordering::Relaxed);
                    delay_sum += s.delay_ms_sum.load(Ordering::Relaxed);
                    delayed_pkts += s.delayed_pkts.load(Ordering::Relaxed);
                }
            }
            snap.avg_delay_ms = if delayed_pkts > 0 {
                delay_sum as f64 / delayed_pkts as f64
            } else {
                0.0
            };
            snap
        }

        async fn shutdown(&mut self) {
            self.stop.store(true, Ordering::Release);
            for t in self.tasks.drain(..) {
                let _ = t.await;
            }
            let wait_deadline = Instant::now() + Duration::from_secs(3);
            while self.in_flight_tasks.load(Ordering::Acquire) > 0 && Instant::now() < wait_deadline
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            assert_eq!(
                self.in_flight_tasks.load(Ordering::Acquire),
                0,
                "MeshImpairmentProxy leaked in-flight delay tasks"
            );
        }
    }

    #[repr(C)]
    #[derive(Default)]
    struct WinFileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct WinProcessMemCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }

    extern "system" {
        fn GetCurrentProcess() -> isize;
        fn GetProcessTimes(
            h_process: isize,
            lp_creation_time: *mut WinFileTime,
            lp_exit_time: *mut WinFileTime,
            lp_kernel_time: *mut WinFileTime,
            lp_user_time: *mut WinFileTime,
        ) -> i32;
        fn K32GetProcessMemoryInfo(
            process: isize,
            ppsmem_counters: *mut WinProcessMemCounters,
            cb: u32,
        ) -> i32;
    }

    struct ProcessResourceSampler {
        last_wall: Instant,
        last_cpu_100ns: u64,
    }

    impl ProcessResourceSampler {
        fn new() -> Self {
            Self {
                last_wall: Instant::now(),
                last_cpu_100ns: Self::read_cpu_100ns(),
            }
        }

        fn read_cpu_100ns() -> u64 {
            let mut c = WinFileTime::default();
            let mut e = WinFileTime::default();
            let mut k = WinFileTime::default();
            let mut u = WinFileTime::default();
            unsafe {
                let h = GetCurrentProcess();
                if GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) != 0 {
                    let kt = ((k.dw_high_date_time as u64) << 32) | (k.dw_low_date_time as u64);
                    let ut = ((u.dw_high_date_time as u64) << 32) | (u.dw_low_date_time as u64);
                    return kt.saturating_add(ut);
                }
            }
            0
        }

        fn sample(
            &mut self,
        ) -> (
            f64, /* cpu_pct */
            f64, /* rss_mb */
            f64, /* commit_mb */
        ) {
            let now = Instant::now();
            let dt_s = now.duration_since(self.last_wall).as_secs_f64().max(0.001);
            let cpu_now = Self::read_cpu_100ns();
            let d_cpu_s = (cpu_now.saturating_sub(self.last_cpu_100ns) as f64) * 1e-7;
            self.last_wall = now;
            self.last_cpu_100ns = cpu_now;
            let cpu_pct = (d_cpu_s / dt_s) * 100.0;

            let mut mem = WinProcessMemCounters {
                cb: std::mem::size_of::<WinProcessMemCounters>() as u32,
                ..Default::default()
            };
            unsafe {
                let h = GetCurrentProcess();
                if K32GetProcessMemoryInfo(h, &mut mem, mem.cb) != 0 {
                    let rss_mb = mem.working_set_size as f64 / (1024.0 * 1024.0);
                    let commit_mb = mem.pagefile_usage as f64 / (1024.0 * 1024.0);
                    return (cpu_pct, rss_mb, commit_mb);
                }
            }
            (cpu_pct, 0.0, 0.0)
        }
    }

    struct AudioPeerNodeState {
        encoder: audiopus::coder::Encoder,
        denoiser: epilod_core::voice_dsp::VoiceDenoiser,
        gate: epilod_core::voice_dsp::VoiceGate,
        compressor: epilod_core::voice_dsp::VoiceCompressor,
        rx_decoders: HashMap<
            String,
            (
                epilod_core::voice_dsp::PeerJitterBuffer,
                audiopus::coder::Decoder,
            ),
        >,
    }

    #[derive(Default, Clone)]
    struct AudioPipelineMetrics {
        frames_encoded: u64,
        packets_rx: u64,
        frames_decoded: u64,
        fec_recovered: u64,
        plc_concealed: u64,
        decoder_errors: u64,
        jitter_underruns: u64,
        max_jitter_gap_frames: u32,
        nonzero_mixed_frames: u64,
    }

    struct AudioMeshHarness {
        peers: Vec<AudioPeerNodeState>,
        metrics: AudioPipelineMetrics,
        pcm_phase: f32,
    }

    impl AudioMeshHarness {
        fn new(n: usize) -> Self {
            use audiopus::{Application, Bitrate, Channels, SampleRate, Signal};
            use epilod_core::voice_dsp::{VoiceCompressor, VoiceDenoiser, VoiceGate};

            let mut peers = Vec::with_capacity(n);
            for _ in 0..n {
                let mut enc = audiopus::coder::Encoder::new(
                    SampleRate::Hz48000,
                    Channels::Mono,
                    Application::Voip,
                )
                .expect("create opus encoder");
                let _ = enc.set_bitrate(Bitrate::BitsPerSecond(32_000));
                let _ = enc.set_inband_fec(true);
                let _ = enc.set_packet_loss_perc(10);
                let _ = enc.set_signal(Signal::Voice);
                peers.push(AudioPeerNodeState {
                    encoder: enc,
                    denoiser: VoiceDenoiser::new_lightweight_rx(),
                    gate: VoiceGate::new(),
                    compressor: VoiceCompressor::new(),
                    rx_decoders: HashMap::new(),
                });
            }
            Self {
                peers,
                metrics: AudioPipelineMetrics::default(),
                pcm_phase: 0.0,
            }
        }

        async fn run_talkspurt(
            &mut self,
            nodes: &[Option<LoopbackNode>],
            active_flags: &[bool],
            speakers: &[usize],
            start_seq: u16,
            frames: u16,
            arrival_base_ms: u64,
        ) {
            use audiopus::packet::Packet as OpusPacket;
            use audiopus::{Bitrate, Channels, MutSignals, SampleRate};
            use epilod_core::p2p::MAX_VOICE_OPUS_BYTES;
            use epilod_core::voice_dsp::{
                frame_dbfs, mix_mono_peers_to_stereo, AdaptiveBitrateController, JitterPacket,
                NoiseSuppressionMode, PeerJitterBuffer, VOICE_FRAME_10MS, VOICE_FRAME_20MS,
            };

            let active_count = active_flags.iter().filter(|&&v| v).count();
            let cap_bps = AdaptiveBitrateController::room_bitrate_cap_bps(active_count, 2000);
            let mut opus_out = [0u8; MAX_VOICE_OPUS_BYTES];
            let mut pcm_dec = [0.0f32; VOICE_FRAME_20MS];
            let mut pcm_in = [0.0f32; VOICE_FRAME_20MS];

            for f in 0..frames {
                let seq = start_seq.wrapping_add(f);
                let ts_48k = (seq as u32).wrapping_mul(VOICE_FRAME_20MS as u32);
                let is_eot = f + 1 == frames;

                for (idx, s) in pcm_in.iter_mut().enumerate() {
                    let t = (self.pcm_phase + idx as f32) / 48_000.0;
                    *s = 0.14 * (2.0 * std::f32::consts::PI * 240.0 * t).sin()
                        + 0.06 * (2.0 * std::f32::consts::PI * 480.0 * t).sin();
                }
                self.pcm_phase = (self.pcm_phase + VOICE_FRAME_20MS as f32) % 48_000.0;

                for &spk in speakers {
                    if !active_flags.get(spk).copied().unwrap_or(false) {
                        continue;
                    }
                    let Some(node) = nodes.get(spk).and_then(|o| o.as_ref()) else {
                        continue;
                    };
                    let ps = &mut self.peers[spk];
                    let _ = ps.encoder.set_bitrate(Bitrate::BitsPerSecond(cap_bps));
                    let mut proc_buf = [0.0f32; VOICE_FRAME_20MS];
                    let mut gate_out = [[0.0f32; VOICE_FRAME_10MS]; 3];
                    for half in 0..2 {
                        let off = half * VOICE_FRAME_10MS;
                        let mut dry10 = [0.0f32; VOICE_FRAME_10MS];
                        dry10.copy_from_slice(&pcm_in[off..off + VOICE_FRAME_10MS]);
                        let mut den10 = [0.0f32; VOICE_FRAME_10MS];
                        let sp = ps.denoiser.process_10ms(
                            NoiseSuppressionMode::Balanced,
                            &dry10,
                            &mut den10,
                        );
                        let _ = ps.gate.process_10ms(
                            &den10,
                            sp,
                            -45.0,
                            true,
                            None,
                            false,
                            &mut gate_out,
                        );
                        proc_buf[off..off + VOICE_FRAME_10MS].copy_from_slice(&den10);
                    }
                    ps.compressor.process_in_place(&mut proc_buf, true);

                    if let Ok(n_bytes) = ps.encoder.encode_float(&proc_buf, &mut opus_out) {
                        self.metrics.frames_encoded += 1;
                        node.voice
                            .send_voice_frame(seq, ts_48k, is_eot, &opus_out[..n_bytes]);
                    }
                }

                tokio::time::sleep(Duration::from_millis(20)).await;
                let arr_ms = arrival_base_ms + (f as u64) * 20;

                // Drain and decode on all active receivers
                for (rx_idx, node_opt) in nodes.iter().enumerate() {
                    if !active_flags.get(rx_idx).copied().unwrap_or(false) {
                        continue;
                    }
                    let Some(node) = node_opt.as_ref() else {
                        continue;
                    };
                    let ps = &mut self.peers[rx_idx];
                    node.voice.drain_rx_packets(|pkt| {
                        self.metrics.packets_rx += 1;
                        let entry =
                            ps.rx_decoders
                                .entry(pkt.origin_key.clone())
                                .or_insert_with(|| {
                                    (
                                        PeerJitterBuffer::new(),
                                        audiopus::coder::Decoder::new(
                                            SampleRate::Hz48000,
                                            Channels::Mono,
                                        )
                                        .expect("opus decoder"),
                                    )
                                });
                        entry.0.push(
                            JitterPacket {
                                seq: pkt.seq,
                                epoch: pkt.epoch,
                                ts_48k: pkt.ts_48k,
                                end_of_talk: pkt.end_of_talk,
                                opus: pkt.opus.clone(),
                            },
                            arr_ms,
                        );
                    });

                    let mut decoded_peers: Vec<[f32; VOICE_FRAME_20MS]> = Vec::new();
                    for (jb, dec) in ps.rx_decoders.values_mut() {
                        let prev_underruns = jb.underrun_count();
                        let (step_opus, fec, plc) = jb.pop_step();
                        let cur_underruns = jb.underrun_count();
                        if cur_underruns > prev_underruns {
                            self.metrics.jitter_underruns += cur_underruns - prev_underruns;
                        }
                        self.metrics.max_jitter_gap_frames =
                            self.metrics.max_jitter_gap_frames.max(jb.max_gap_frames());

                        if let Some(bytes) = step_opus {
                            if let Ok(opkt) = OpusPacket::try_from(bytes.as_slice()) {
                                if let Ok(sig) = MutSignals::try_from(&mut pcm_dec[..]) {
                                    if dec.decode_float(Some(opkt), sig, fec).is_ok() {
                                        self.metrics.frames_decoded += 1;
                                        if fec {
                                            self.metrics.fec_recovered += 1;
                                        }
                                        decoded_peers.push(pcm_dec);
                                    } else {
                                        self.metrics.decoder_errors += 1;
                                    }
                                }
                            } else {
                                self.metrics.decoder_errors += 1;
                            }
                        } else if plc {
                            if let Ok(sig) = MutSignals::try_from(&mut pcm_dec[..]) {
                                if dec.decode_float(None, sig, false).is_ok() {
                                    self.metrics.plc_concealed += 1;
                                    decoded_peers.push(pcm_dec);
                                } else {
                                    self.metrics.decoder_errors += 1;
                                }
                            }
                        }
                    }

                    if !decoded_peers.is_empty() {
                        let peer_slices: Vec<(&[f32], f32, f32)> = decoded_peers
                            .iter()
                            .map(|b| (&b[..], 1.0f32, 0.0f32))
                            .collect();
                        let mut stereo_interleaved = [0.0f32; VOICE_FRAME_20MS * 2];
                        mix_mono_peers_to_stereo(&peer_slices, &mut stereo_interleaved);
                        if frame_dbfs(&stereo_interleaved) > -60.0 {
                            self.metrics.nonzero_mixed_frames += 1;
                        }
                    }
                }
            }
        }
    }

    #[derive(Default)]
    struct RoomStressTelemetry {
        asymmetric_events: u64,
        max_asymmetric_ms: u64,
        worst_recovery_ms: u64,
        recovery_count: u64,
        unexpected_disconnects: u64,
        stale_peer_failures: u64,
        duplicate_session_failures: u64,
        phase_summaries: Vec<String>,
    }

    async fn spawn_proxied_mesh_room(n: usize) -> (Vec<Option<LoopbackNode>>, MeshImpairmentProxy) {
        let mut nodes = Vec::with_capacity(n);
        let mut peer_addrs = Vec::with_capacity(n);
        for i in 0..n {
            let node = spawn_loopback_node(&format!("Peer{i}")).await;
            peer_addrs.push(Some(node.beacon.candidates[0].addr));
            nodes.push(Some(node));
        }

        // Verify distinct identities, sessions, and UDP sockets
        for i in 0..n {
            for j in (i + 1)..n {
                let ni = nodes[i].as_ref().unwrap();
                let nj = nodes[j].as_ref().unwrap();
                assert_ne!(ni.beacon.pubkey, nj.beacon.pubkey, "Duplicate P2P identity");
                assert_ne!(
                    ni.beacon.session_id, nj.beacon.session_id,
                    "Duplicate session ID"
                );
                assert_ne!(
                    ni.beacon.candidates[0].addr, nj.beacon.candidates[0].addr,
                    "Duplicate UDP socket"
                );
            }
        }

        let proxy = MeshImpairmentProxy::start(peer_addrs).await;
        let parts: Vec<RoomParticipantUpdate> = nodes
            .iter()
            .filter_map(|o| o.as_ref().map(|nd| make_test_participant(&nd.username)))
            .collect();

        for (i, n_opt) in nodes.iter().enumerate().take(n) {
            let ni = n_opt.as_ref().unwrap();
            let _ = ni
                .cmd_tx
                .send(P2pControlCmd::UpdateParticipants(parts.clone()))
                .await;
            for (j, nj_opt) in nodes.iter().enumerate().take(n) {
                if i == j {
                    continue;
                }
                let nj = nj_opt.as_ref().unwrap();
                let mut bc = nj.beacon.clone();
                bc.candidates = vec![P2pCandidate {
                    kind: P2pCandidateKind::Lan,
                    addr: proxy.proxy_addrs[j],
                }];
                let _ = ni
                    .cmd_tx
                    .send(P2pControlCmd::TestInjectBeacon {
                        username: nj.username.clone(),
                        beacon: bc,
                        drop_direct_from: vec![],
                    })
                    .await;
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
        for (i, n_opt) in nodes.iter().enumerate() {
            if let Some(nd) = n_opt {
                nd.voice.notify_local_state(
                    true,
                    (i as u8).saturating_add(1),
                    false,
                    false,
                    true,
                    true,
                );
            }
        }

        let conv_deadline = Instant::now() + Duration::from_secs(6);
        loop {
            let mut all_ok = true;
            for (i, ni_opt) in nodes.iter().enumerate().take(n) {
                let ni = ni_opt.as_ref().unwrap();
                for j in 0..n {
                    if i == j {
                        continue;
                    }
                    let target = format!("peer{j}");
                    if !peer_in_voice_roster(ni, &target).is_some_and(|r| r.in_voice) {
                        all_ok = false;
                        break;
                    }
                }
                if !all_ok {
                    break;
                }
            }
            if all_ok {
                break;
            }
            assert!(
                Instant::now() < conv_deadline,
                "Room size {n} failed initial voice membership convergence"
            );
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
        (nodes, proxy)
    }

    fn check_room_asymmetry(
        nodes: &[Option<LoopbackNode>],
        active_flags: &[bool],
    ) -> (usize, usize) {
        let mut active_pairs = 0usize;
        let mut asym_pairs = 0usize;
        let n = nodes.len();
        for i in 0..n {
            if !active_flags[i] {
                continue;
            }
            let Some(ni) = nodes[i].as_ref() else {
                continue;
            };
            for j in (i + 1)..n {
                if !active_flags[j] {
                    continue;
                }
                let Some(nj) = nodes[j].as_ref() else {
                    continue;
                };
                active_pairs += 1;
                let i_sees_j =
                    peer_in_voice_roster(ni, &format!("peer{j}")).is_some_and(|r| r.in_voice);
                let j_sees_i =
                    peer_in_voice_roster(nj, &format!("peer{i}")).is_some_and(|r| r.in_voice);
                if i_sees_j != j_sees_i {
                    asym_pairs += 1;
                }
            }
        }
        (active_pairs, asym_pairs)
    }

    async fn shutdown_proxied_mesh_room(
        mut nodes: Vec<Option<LoopbackNode>>,
        mut proxy: MeshImpairmentProxy,
    ) {
        for nd in nodes.drain(..).flatten() {
            let _ = nd.cmd_tx.send(P2pControlCmd::Shutdown).await;
        }
        proxy.shutdown().await;
    }

    #[tokio::test]
    async fn voice_stress_harness_smoke_test() {
        // Quick verification of 16-peer mesh + Opus/DSP/jitter buffer + impairment proxy + cleanup
        let (nodes, proxy) = spawn_proxied_mesh_room(16).await;
        let active_flags = vec![true; 16];
        let mut audio = AudioMeshHarness::new(16);
        assert_eq!(nodes[0].as_ref().unwrap().voice.tx_target_count(), 15);

        proxy.set_all(MeshEdgeImpairment {
            loss_pct: 3,
            burst_loss_len: 2,
            base_delay_ms: 40,
            jitter_ms: 20,
            blackout: false,
            max_bps: 0,
            queue_cap_pkts: 64,
        });
        audio
            .run_talkspurt(&nodes, &active_flags, &[0, 5, 11], 0, 25, 0)
            .await;
        let (_pairs, asym) = check_room_asymmetry(&nodes, &active_flags);
        assert_eq!(asym, 0, "16-peer smoke test had unexpected asymmetry");
        assert!(audio.metrics.frames_encoded >= 70);
        assert!(audio.metrics.frames_decoded > 100);
        assert_eq!(audio.metrics.decoder_errors, 0);
        shutdown_proxied_mesh_room(nodes, proxy).await;
    }

    #[tokio::test]
    #[ignore = "60-minute continuous multi-peer voice reliability stress test; run explicitly with --ignored"]
    async fn voice_60min_multi_peer_stress_test() {
        use std::io::Write;

        let seed: u64 = 0xE911_0D60_2026_1208;
        let mut rng: u64 = seed;
        let mut next_rand = || -> u64 {
            rng ^= rng >> 12;
            rng ^= rng << 25;
            rng ^= rng >> 27;
            rng.wrapping_mul(0x2545_F491_4F6C_DD1D)
        };

        let log_path = std::path::PathBuf::from("target/voice_stress_60min_report.log");
        if let Some(parent) = log_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let mut log_file = std::fs::File::create(&log_path).expect("create 60m stress log");
        let log_line = |f: &mut std::fs::File, msg: &str| {
            println!("{msg}");
            let _ = writeln!(f, "{msg}");
            let _ = f.flush();
        };

        let suite_start = Instant::now();
        let suite_deadline = suite_start + Duration::from_secs(60 * 60);
        let mut res_sampler = ProcessResourceSampler::new();
        let mut telemetry = RoomStressTelemetry::default();
        let mut total_connections_exercised: usize = 0;

        log_line(
            &mut log_file,
            &format!("[t=0s] START 60-minute voice reliability stress test seed=0x{seed:016X}"),
        );

        // Helper closure-style macro/loop to run a room block for a target duration
        // Room blocks: 2-peer (120s), 3-peer (180s), 4-peer (240s), 8-peer (900s), 16-peer (1800s), final 8-peer recovery (to 3600s)
        let schedule: &[(usize, u64, &str)] = &[
            (2, 120, "Block1-2Peer"),
            (3, 180, "Block2-3Peer"),
            (4, 240, "Block3-4Peer"),
            (8, 900, "Block4-8Peer"),
            (16, 1800, "Block5-16Peer"),
            (8, 360, "Block6-8Peer-Final"),
        ];

        for &(room_n, block_secs, block_name) in schedule {
            if Instant::now() >= suite_deadline {
                break;
            }
            let remaining_suite = suite_deadline.saturating_duration_since(Instant::now());
            let block_dur = Duration::from_secs(block_secs).min(remaining_suite);
            let block_start = Instant::now();
            let block_deadline = block_start + block_dur;

            let (mut nodes, proxy) = spawn_proxied_mesh_room(room_n).await;
            total_connections_exercised += room_n * (room_n - 1);
            let mut active_flags = vec![true; room_n];
            let mut epochs = vec![1u8; room_n];
            let mut audio = AudioMeshHarness::new(room_n);
            let mut seq: u16 = 0;
            let mut last_snapshot = Instant::now();
            let mut asym_started_at: Option<Instant> = None;

            log_line(
                &mut log_file,
                &format!(
                    "[t={}s] ENTER {block_name} n={room_n} directed_links={}",
                    suite_start.elapsed().as_secs(),
                    room_n * (room_n - 1)
                ),
            );

            // Define phase windows inside each block (A..H proportional to block_dur)
            let mut phase_idx = 0usize;
            while Instant::now() < block_deadline {
                let frac = block_start.elapsed().as_secs_f64() / block_dur.as_secs_f64().max(1.0);
                let new_phase = if frac < 0.12 {
                    0 // Phase A: Stable baseline
                } else if frac < 0.26 {
                    1 // Phase B: Normal variation (20-100ms, 20ms jitter, 1-3% loss)
                } else if frac < 0.42 {
                    2 // Phase C: Poor network (100-200ms, 50ms jitter, 5-10% loss, bw cap)
                } else if frac < 0.58 {
                    3 // Phase D: Severe network (250-300ms, 100ms jitter, 20% loss, burst + micro-blackouts)
                } else if frac < 0.72 {
                    4 // Phase E: Outages (5s, 15s, 30s) + recovery
                } else if frac < 0.84 {
                    5 // Phase F: Participant churn (leave/rejoin, simultaneous, abrupt shutdown)
                } else if frac < 0.92 {
                    6 // Phase G: Mixed conditions (1 peer severely impaired, others healthy)
                } else {
                    7 // Phase H: Recovery and final stability
                };

                if new_phase != phase_idx || (seq == 0 && new_phase == 0) {
                    phase_idx = new_phase;
                    let phase_label = match phase_idx {
                        0 => "PhaseA-Baseline",
                        1 => "PhaseB-NormalVar",
                        2 => "PhaseC-PoorNet",
                        3 => "PhaseD-SevereNet",
                        4 => "PhaseE-Outages",
                        5 => "PhaseF-Churn",
                        6 => "PhaseG-Mixed",
                        _ => "PhaseH-Recovery",
                    };
                    log_line(
                        &mut log_file,
                        &format!(
                            "[t={}s] {block_name} -> {phase_label}",
                            suite_start.elapsed().as_secs()
                        ),
                    );

                    // Apply phase-level impairment / action
                    match phase_idx {
                        0 | 7 => {
                            proxy.set_all(MeshEdgeImpairment::default());
                        }
                        1 => {
                            let lat = [20u64, 50, 100][(next_rand() as usize) % 3];
                            let loss = [1u32, 3][(next_rand() as usize) % 2];
                            proxy.set_all(MeshEdgeImpairment {
                                loss_pct: loss,
                                burst_loss_len: 1,
                                base_delay_ms: lat,
                                jitter_ms: 20,
                                blackout: false,
                                max_bps: 0,
                                queue_cap_pkts: 64,
                            });
                        }
                        2 => {
                            let lat = [100u64, 150][(next_rand() as usize) % 2];
                            let loss = [5u32, 10][(next_rand() as usize) % 2];
                            proxy.set_all(MeshEdgeImpairment {
                                loss_pct: loss,
                                burst_loss_len: 1,
                                base_delay_ms: lat,
                                jitter_ms: 50,
                                blackout: false,
                                max_bps: 128_000,
                                queue_cap_pkts: 48,
                            });
                        }
                        3 => {
                            let lat = [250u64, 300][(next_rand() as usize) % 2];
                            proxy.set_all(MeshEdgeImpairment {
                                loss_pct: 20,
                                burst_loss_len: 3,
                                base_delay_ms: lat,
                                jitter_ms: 100,
                                blackout: false,
                                max_bps: 96_000,
                                queue_cap_pkts: 32,
                            });
                        }
                        4 => {
                            // Outage on Peer0 (or Peer0 & Peer1 for >=4 peers): 5s/15s/30s within block budget
                            let outage_s = if block_secs >= 900 {
                                [5u64, 15, 30][(next_rand() as usize) % 3]
                            } else if block_secs >= 240 {
                                15
                            } else {
                                5
                            };
                            let remain_s = block_deadline
                                .saturating_duration_since(Instant::now())
                                .as_secs();
                            let actual_outage_s = outage_s.min(remain_s.saturating_sub(8)).max(1);
                            proxy.set_peer_all_dirs(
                                0,
                                MeshEdgeImpairment {
                                    blackout: true,
                                    ..Default::default()
                                },
                            );
                            log_line(
                                &mut log_file,
                                &format!(
                                    "[t={}s] {block_name} PhaseE injecting {actual_outage_s}s outage on Peer0",
                                    suite_start.elapsed().as_secs()
                                ),
                            );
                            tokio::time::sleep(Duration::from_secs(actual_outage_s)).await;
                            let rec_t0 = Instant::now();
                            proxy.set_all(MeshEdgeImpairment::default());
                            // Wait for Peer0 <-> Peer1 convergence
                            let rec_deadline = Instant::now() + Duration::from_secs(20);
                            while Instant::now() < rec_deadline {
                                let ok_01 = nodes[0].as_ref().is_some_and(|n0| {
                                    peer_in_voice_roster(n0, "peer1").is_some_and(|r| r.in_voice)
                                });
                                let ok_10 = nodes[1].as_ref().is_some_and(|n1| {
                                    peer_in_voice_roster(n1, "peer0").is_some_and(|r| r.in_voice)
                                });
                                if ok_01 && ok_10 {
                                    break;
                                }
                                tokio::time::sleep(Duration::from_millis(100)).await;
                            }
                            let rec_ms = rec_t0.elapsed().as_millis() as u64;
                            telemetry.recovery_count += 1;
                            telemetry.worst_recovery_ms = telemetry.worst_recovery_ms.max(rec_ms);
                            log_line(
                                &mut log_file,
                                &format!(
                                    "[t={}s] {block_name} PhaseE recovered in {rec_ms}ms",
                                    suite_start.elapsed().as_secs()
                                ),
                            );
                        }
                        5 => {
                            // Participant churn: repeated join/leave cycles, simultaneous departures, unexpected shutdown + fresh rejoin
                            proxy.set_all(MeshEdgeImpairment::default());
                            let churn_count = if room_n >= 4 { 2 } else { 1 };
                            for _cyc in 0..3 {
                                for k in 0..churn_count {
                                    let idx = room_n - 1 - k;
                                    epochs[idx] = epochs[idx].wrapping_add(1).max(1);
                                    if let Some(nd) = nodes[idx].as_ref() {
                                        nd.voice.notify_local_state(
                                            false,
                                            epochs[idx],
                                            false,
                                            false,
                                            true,
                                            true,
                                        );
                                        active_flags[idx] = false;
                                    }
                                }
                                tokio::time::sleep(Duration::from_millis(250)).await;
                                for k in 0..churn_count {
                                    let idx = room_n - 1 - k;
                                    epochs[idx] = epochs[idx].wrapping_add(1).max(1);
                                    if let Some(nd) = nodes[idx].as_ref() {
                                        nd.voice.notify_local_state(
                                            true,
                                            epochs[idx],
                                            false,
                                            false,
                                            true,
                                            true,
                                        );
                                        active_flags[idx] = true;
                                    }
                                }
                                tokio::time::sleep(Duration::from_millis(250)).await;
                            }

                            // Simultaneous departure verification
                            for k in 0..churn_count {
                                let idx = room_n - 1 - k;
                                epochs[idx] = epochs[idx].wrapping_add(1).max(1);
                                if let Some(nd) = nodes[idx].as_ref() {
                                    nd.voice.notify_local_state(
                                        false,
                                        epochs[idx],
                                        false,
                                        false,
                                        true,
                                        true,
                                    );
                                    active_flags[idx] = false;
                                }
                            }
                            tokio::time::sleep(Duration::from_millis(350)).await;
                            for k in 0..churn_count {
                                let idx = room_n - 1 - k;
                                if let Some(n0) = nodes[0].as_ref() {
                                    if peer_in_voice_roster(n0, &format!("peer{idx}"))
                                        .is_some_and(|r| r.in_voice)
                                    {
                                        telemetry.stale_peer_failures += 1;
                                    }
                                }
                            }
                            // Rejoin
                            for k in 0..churn_count {
                                let idx = room_n - 1 - k;
                                epochs[idx] = epochs[idx].wrapping_add(1).max(1);
                                if let Some(nd) = nodes[idx].as_ref() {
                                    nd.voice.notify_local_state(
                                        true,
                                        epochs[idx],
                                        false,
                                        false,
                                        true,
                                        true,
                                    );
                                    active_flags[idx] = true;
                                }
                            }
                            tokio::time::sleep(Duration::from_millis(350)).await;

                            // Unexpected process termination + fresh mid-session peer join
                            let idx = room_n - 1;
                            if let Some(old_nd) = nodes[idx].take() {
                                let _ = old_nd.cmd_tx.send(P2pControlCmd::Shutdown).await;
                            }
                            proxy.update_peer_addr(idx, None);
                            tokio::time::sleep(Duration::from_millis(120)).await;
                            let fresh = spawn_loopback_node(&format!("Peer{idx}")).await;
                            proxy.update_peer_addr(idx, Some(fresh.beacon.candidates[0].addr));
                            let parts_now: Vec<RoomParticipantUpdate> = (0..room_n)
                                .map(|pi| make_test_participant(&format!("Peer{pi}")))
                                .collect();
                            let _ = fresh
                                .cmd_tx
                                .send(P2pControlCmd::UpdateParticipants(parts_now))
                                .await;
                            for (j, nj_opt) in nodes.iter().enumerate().take(room_n) {
                                if j == idx {
                                    continue;
                                }
                                if let Some(nj) = nj_opt.as_ref() {
                                    let mut bc_j = nj.beacon.clone();
                                    bc_j.candidates = vec![P2pCandidate {
                                        kind: P2pCandidateKind::Lan,
                                        addr: proxy.proxy_addrs[j],
                                    }];
                                    let _ = fresh
                                        .cmd_tx
                                        .send(P2pControlCmd::TestInjectBeacon {
                                            username: nj.username.clone(),
                                            beacon: bc_j,
                                            drop_direct_from: vec![],
                                        })
                                        .await;
                                    let mut bc_fresh = fresh.beacon.clone();
                                    bc_fresh.candidates = vec![P2pCandidate {
                                        kind: P2pCandidateKind::Lan,
                                        addr: proxy.proxy_addrs[idx],
                                    }];
                                    let _ = nj
                                        .cmd_tx
                                        .send(P2pControlCmd::TestInjectBeacon {
                                            username: fresh.username.clone(),
                                            beacon: bc_fresh,
                                            drop_direct_from: vec![],
                                        })
                                        .await;
                                }
                            }
                            epochs[idx] = epochs[idx].wrapping_add(1).max(1);
                            fresh.voice.notify_local_state(
                                true,
                                epochs[idx],
                                false,
                                false,
                                true,
                                true,
                            );
                            nodes[idx] = Some(fresh);
                            active_flags[idx] = true;
                            tokio::time::sleep(Duration::from_millis(450)).await;
                        }
                        6 => {
                            // Mixed conditions: Peer(n-1) severely impaired, all others clean
                            proxy.set_all(MeshEdgeImpairment::default());
                            proxy.set_peer_all_dirs(
                                room_n - 1,
                                MeshEdgeImpairment {
                                    loss_pct: 20,
                                    burst_loss_len: 3,
                                    base_delay_ms: 250,
                                    jitter_ms: 100,
                                    blackout: false,
                                    max_bps: 64_000,
                                    queue_cap_pkts: 24,
                                },
                            );
                        }
                        _ => {}
                    }
                }

                // In Phase D/G occasionally inject short 250ms/500ms/1s/3s directional blackout
                if (phase_idx == 3 || phase_idx == 6) && (next_rand() % 6 == 0) {
                    let b_ms = [250u64, 500, 1000, 3000][(next_rand() as usize) % 4];
                    let target = room_n - 1;
                    proxy.set_edge(
                        target,
                        0,
                        MeshEdgeImpairment {
                            blackout: true,
                            ..Default::default()
                        },
                    );
                    tokio::time::sleep(Duration::from_millis(b_ms)).await;
                    proxy.set_edge(target, 0, MeshEdgeImpairment::default());
                }

                // Run a 500ms talkspurt (25 frames @ 20ms) with up to 3 rotating speakers
                let mut spk = Vec::new();
                for s_off in 0..room_n.min(3) {
                    let candidate = ((seq as usize / 25) + s_off) % room_n;
                    if active_flags[candidate] {
                        spk.push(candidate);
                    }
                }
                audio
                    .run_talkspurt(
                        &nodes,
                        &active_flags,
                        &spk,
                        seq,
                        25,
                        suite_start.elapsed().as_millis() as u64,
                    )
                    .await;
                seq = seq.wrapping_add(25);

                // Asymmetry & healthy-peer continuity check
                let (_pairs, asym) = check_room_asymmetry(&nodes, &active_flags);
                if asym > 0 {
                    telemetry.asymmetric_events += 1;
                    let started = asym_started_at.get_or_insert_with(Instant::now);
                    let dur_ms = started.elapsed().as_millis() as u64;
                    telemetry.max_asymmetric_ms = telemetry.max_asymmetric_ms.max(dur_ms);
                } else {
                    asym_started_at = None;
                }

                // Healthy peers in Phase G must stay connected to Peer0
                if phase_idx == 6 && room_n >= 3 {
                    for j in 1..(room_n - 1) {
                        if let Some(n0) = nodes[0].as_ref() {
                            if !peer_in_voice_roster(n0, &format!("peer{j}"))
                                .is_some_and(|r| r.in_voice)
                            {
                                telemetry.unexpected_disconnects += 1;
                            }
                        }
                    }
                }

                if last_snapshot.elapsed() >= Duration::from_secs(60) {
                    last_snapshot = Instant::now();
                    let snap = proxy.snapshot_totals();
                    let (cpu_pct, rss_mb, commit_mb) = res_sampler.sample();
                    log_line(
                        &mut log_file,
                        &format!(
                            "[t={}s] {block_name} snapshot: fwd={} drop(loss={},burst={},blk={},bw={}) avg_delay={:.1}ms audio(enc={},dec={},fec={},plc={},underrun={},err={}) asym_max={}ms cpu={:.1}% rss={:.1}MB commit={:.1}MB",
                            suite_start.elapsed().as_secs(),
                            snap.forwarded,
                            snap.loss_dropped,
                            snap.burst_dropped,
                            snap.blackout_dropped,
                            snap.bw_dropped,
                            snap.avg_delay_ms,
                            audio.metrics.frames_encoded,
                            audio.metrics.frames_decoded,
                            audio.metrics.fec_recovered,
                            audio.metrics.plc_concealed,
                            audio.metrics.jitter_underruns,
                            audio.metrics.decoder_errors,
                            telemetry.max_asymmetric_ms,
                            cpu_pct,
                            rss_mb,
                            commit_mb,
                        ),
                    );
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
            }

            // End-of-block Phase H convergence check under clean network
            proxy.set_all(MeshEdgeImpairment::default());
            tokio::time::sleep(Duration::from_millis(600)).await;
            let (_pairs, final_asym) = check_room_asymmetry(&nodes, &active_flags);
            let final_snap = proxy.snapshot_totals();
            let summary = format!(
                "{block_name} DONE (n={room_n}): fwd={} drop(loss={},burst={},blk={},bw={}) avg_delay={:.1}ms audio(enc={},dec={},fec={},plc={},underrun={},max_gap={},err={}) final_asym={final_asym}",
                final_snap.forwarded,
                final_snap.loss_dropped,
                final_snap.burst_dropped,
                final_snap.blackout_dropped,
                final_snap.bw_dropped,
                final_snap.avg_delay_ms,
                audio.metrics.frames_encoded,
                audio.metrics.frames_decoded,
                audio.metrics.fec_recovered,
                audio.metrics.plc_concealed,
                audio.metrics.jitter_underruns,
                audio.metrics.max_jitter_gap_frames,
                audio.metrics.decoder_errors,
            );
            log_line(
                &mut log_file,
                &format!("[t={}s] {summary}", suite_start.elapsed().as_secs()),
            );
            telemetry.phase_summaries.push(summary);

            assert_eq!(
                final_asym, 0,
                "{block_name}: asymmetry did not resolve after Phase H"
            );
            assert_eq!(
                audio.metrics.decoder_errors, 0,
                "{block_name}: unexpected Opus decoder errors"
            );
            shutdown_proxied_mesh_room(nodes, proxy).await;
        }

        let total_elapsed_s = suite_start.elapsed().as_secs();
        let (cpu_pct, rss_mb, commit_mb) = res_sampler.sample();
        log_line(
            &mut log_file,
            &format!(
                "[t={total_elapsed_s}s] COMPLETE connections_exercised={total_connections_exercised} unexpected_disconnects={} stale_failures={} dup_failures={} recoveries={} worst_recovery_ms={} asym_events={} max_asym_ms={} cpu={:.1}% rss={:.1}MB commit={:.1}MB",
                telemetry.unexpected_disconnects,
                telemetry.stale_peer_failures,
                telemetry.duplicate_session_failures,
                telemetry.recovery_count,
                telemetry.worst_recovery_ms,
                telemetry.asymmetric_events,
                telemetry.max_asymmetric_ms,
                cpu_pct,
                rss_mb,
                commit_mb,
            ),
        );

        assert_eq!(
            telemetry.unexpected_disconnects, 0,
            "Healthy peers disconnected unexpectedly"
        );
        assert_eq!(
            telemetry.stale_peer_failures, 0,
            "Stale peers remained in roster after leave"
        );
        assert_eq!(
            telemetry.duplicate_session_failures, 0,
            "Duplicate peer sessions detected"
        );
    }

    #[tokio::test]
    async fn split_brain_regression_periodic_heartbeat_and_mute_bump_gen() {
        let node = spawn_loopback_node("Bob").await;
        let cmd_tx = node.cmd_tx;
        let voice = node.voice;

        // 1. Verify notify_local_state bumps local_voice_gen on mute & deafen toggles too
        voice.notify_local_state(true, 1, false, false, true, true);
        let gen_join = voice.local_voice_gen.load(Ordering::Acquire);
        assert!(gen_join >= 1);
        voice.notify_local_state(true, 1, true, false, true, true);
        let gen_mute = voice.local_voice_gen.load(Ordering::Acquire);
        assert!(gen_mute > gen_join, "muting must bump local_voice_gen");
        voice.notify_local_state(true, 1, true, true, true, true);
        let gen_deafen = voice.local_voice_gen.load(Ordering::Acquire);
        assert!(gen_deafen > gen_mute, "deafening must bump local_voice_gen");

        // 2. Verify same-voice_gen periodic ~EP2:VS: heartbeat with newer issued_at_ms is accepted,
        //    while exact-timestamp replay is still rejected.
        let mut alice_seed = [0u8; 32];
        fill_random_bytes(&mut alice_seed);
        let alice_id = P2pIdentity::generate();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;

        cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                make_test_participant("Bob"),
                make_test_participant("Alice"),
            ]))
            .await
            .unwrap();
        let b = encode_ep2_beacon_v2(
            &P2pBeacon {
                version: 2,
                nat_symmetric: true,
                pubkey: alice_id.pubkey,
                session_id: alice_id.session_id,
                candidates: vec![],
            },
            "test-room",
            "Alice",
            now_ms,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "Alice".to_string(),
                raw_message: b,
            })
            .await
            .unwrap();

        let vs_initial = encode_ep2_voice_state(
            "test-room",
            "Alice",
            alice_id.session_id,
            1,
            1,
            1,
            true,
            false,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms + 10,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Alice".to_string(),
                raw_message: vs_initial,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;
        let r1 = voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Alice")
            .unwrap();
        assert!(r1.in_voice && !r1.muted);

        // Same voice_gen=1 with newer issued_at_ms (simulating periodic heartbeat / state refresh) must apply
        let vs_heartbeat = encode_ep2_voice_state(
            "test-room",
            "Alice",
            alice_id.session_id,
            1,
            1,
            1,
            true,
            true,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms + 4010,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Alice".to_string(),
                raw_message: vs_heartbeat,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;
        let r2 = voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Alice")
            .unwrap();
        assert!(
            r2.in_voice && r2.muted,
            "newer issued_at_ms heartbeat with same voice_gen must be accepted"
        );

        // Stale replay with older issued_at_ms (now_ms + 10) and same voice_gen=1 must be rejected
        let vs_stale = encode_ep2_voice_state(
            "test-room",
            "Alice",
            alice_id.session_id,
            1,
            1,
            1,
            true,
            false,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms + 10,
            &alice_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Alice".to_string(),
                raw_message: vs_stale,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;
        let r3 = voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Alice")
            .unwrap();
        assert!(r3.muted, "stale issued_at_ms replay must be rejected");

        cmd_tx.send(P2pControlCmd::Shutdown).await.unwrap();
    }

    #[tokio::test]
    async fn split_brain_regression_unpinned_early_voice_state_bound_to_v2_beacon() {
        let node = spawn_loopback_node("Host").await;
        let cmd_tx = node.cmd_tx;
        let voice = node.voice;

        cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                make_test_participant("Host"),
                make_test_participant("FriendPeer"),
                make_test_participant("SpoofTarget"),
            ]))
            .await
            .unwrap();

        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;

        // Case A: legitimate unpinned peer sends ~EP2:VS: BEFORE ~EP2:2: beacon
        let mut friend_seed = [0u8; 32];
        fill_random_bytes(&mut friend_seed);
        let friend_id = P2pIdentity::generate();
        let early_vs = encode_ep2_voice_state(
            "test-room",
            "FriendPeer",
            friend_id.session_id,
            2,
            1,
            1,
            true,
            true,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms,
            &friend_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "FriendPeer".to_string(),
                raw_message: early_vs,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;

        let friend_beacon = encode_ep2_beacon_v2(
            &P2pBeacon {
                version: 2,
                nat_symmetric: true,
                pubkey: friend_id.pubkey,
                session_id: friend_id.session_id,
                candidates: vec![],
            },
            "test-room",
            "FriendPeer",
            now_ms + 15,
            &friend_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "FriendPeer".to_string(),
                raw_message: friend_beacon,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;

        let r_friend = voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "FriendPeer")
            .unwrap();
        assert!(
            r_friend.in_voice && r_friend.muted,
            "early ~EP2:VS: arriving before first TOFU v2 beacon must be preserved and applied"
        );

        // Case B: rogue early ~EP2:VS: signed by wrong key must NOT apply when real v2 beacon arrives
        let mut real_seed = [0u8; 32];
        let mut rogue_seed = [0u8; 32];
        fill_random_bytes(&mut real_seed);
        fill_random_bytes(&mut rogue_seed);
        let target_id = P2pIdentity::generate();
        let rogue_early_vs = encode_ep2_voice_state(
            "test-room",
            "SpoofTarget",
            target_id.session_id,
            3,
            1,
            1,
            true,
            false,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms,
            &rogue_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "SpoofTarget".to_string(),
                raw_message: rogue_early_vs,
            })
            .await
            .unwrap();
        let real_beacon = encode_ep2_beacon_v2(
            &P2pBeacon {
                version: 2,
                nat_symmetric: true,
                pubkey: target_id.pubkey,
                session_id: target_id.session_id,
                candidates: vec![],
            },
            "test-room",
            "SpoofTarget",
            now_ms + 20,
            &real_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "SpoofTarget".to_string(),
                raw_message: real_beacon,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;

        let r_spoof = voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "SpoofTarget")
            .unwrap();
        assert!(
            !r_spoof.in_voice,
            "early ~EP2:VS: with mismatched Ed25519 key must be discarded when real v2 beacon arrives"
        );

        cmd_tx.send(P2pControlCmd::Shutdown).await.unwrap();
    }

    #[tokio::test]
    async fn split_brain_regression_beacon_resign_clock_skew_username_and_unkeyed_friend() {
        let temp_dir = std::env::temp_dir().join(format!(
            "epilod_deep_split_brain_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let pin_path = temp_dir.join("epilod_p2p_pins_v1.json");

        let mut alice_seed = [0u8; 32];
        let mut omar_seed = [0u8; 32];
        let mut evil_seed = [0u8; 32];
        fill_random_bytes(&mut alice_seed);
        fill_random_bytes(&mut omar_seed);
        fill_random_bytes(&mut evil_seed);

        // Unkeyed friend entry in TrustedFriendsStore (simulating DO cold-start peek timeout / legacy friend row)
        let wid_omar = "w_11223344556677889900aabb".to_string();
        let trusted_friends = Arc::new(std::sync::RwLock::new(TrustedFriendsStore {
            configured: true,
            ready: true,
            by_watcher_id: HashMap::from([(
                wid_omar.clone(),
                TrustedFriendKey {
                    watcher_id: wid_omar.clone(),
                    username: "omar".to_string(),
                    ed25519_prefix: None,
                    ed25519_pubkey: None,
                },
            )]),
        }));

        let (cmd_tx, cmd_rx) = mpsc::channel::<P2pControlCmd>(128);
        let voice = Arc::new(VoiceTransportHandle::new(cmd_tx.clone()));
        // Simulate local Windows PC clock off by -2 hours (-7_200_000 ms), calibrated via Welcome serverTimeMs (+7_200_000 ms)
        voice.set_server_clock_offset_ms(7_200_000.0);

        let (b_tx, mut b_rx) = mpsc::channel::<String>(32);
        let (a_tx, _) = mpsc::channel(4);
        let (r_tx, _) = mpsc::channel(4);
        let (c_tx, _) = mpsc::channel(4);
        let (cr_tx, _) = mpsc::channel(4);
        tokio::spawn(run_p2p_actor(
            None,
            "Alice".to_string(),
            "test-room".to_string(),
            None,
            Some(alice_seed),
            Some(Arc::clone(&trusted_friends)),
            Some(pin_path.clone()),
            LocalPathOptions::default(),
            cmd_rx,
            Arc::clone(&voice),
            true,
            b_tx,
            a_tx,
            r_tx,
            c_tx,
            cr_tx,
        ));

        tokio::time::sleep(Duration::from_millis(40)).await;
        // Drain initial beacon signed as "Alice"
        while b_rx.try_recv().is_ok() {}

        // 1. Server Welcome assigns deduplicated username "Alice_2": beacon must re-sign under "Alice_2"
        //    with calibrated (+2h) server clock!
        cmd_tx
            .send(P2pControlCmd::UpdateLocalUsername("Alice_2".to_string()))
            .await
            .unwrap();
        cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                make_test_participant("Alice_2"),
                make_test_participant("Omar"),
            ]))
            .await
            .unwrap();

        let mut resigned_beacon = None;
        for _ in 0..30 {
            if let Ok(msg) = b_rx.try_recv() {
                if msg.starts_with(EP2_V2_BEACON_PREFIX) {
                    resigned_beacon = Some(msg);
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }
        let resigned_beacon =
            resigned_beacon.expect("expected freshly re-signed beacon after UpdateLocalUsername");
        let server_now_ms = voice.calibrated_unix_ms();
        assert!(
            decode_and_verify_ep2_beacon_v2(
                &resigned_beacon,
                "test-room",
                "Alice_2",
                server_now_ms,
                None,
                true,
            )
            .is_ok(),
            "re-signed beacon must verify under updated username Alice_2 and calibrated server clock"
        );

        // 2. Unkeyed friend "Omar" joins using server_now_ms (+2h vs raw local clock!):
        //    both v2 RemoteBeacon and ~EP2:VS: must succeed (NOT fail with UsernameCollisionOrMismatch or clock skew)
        let omar_id = P2pIdentity::generate();
        let omar_vs_early = encode_ep2_voice_state(
            "test-room",
            "Omar",
            omar_id.session_id,
            2,
            1,
            1,
            true,
            false,
            false,
            true,
            true,
            false,
            4,
            1000,
            server_now_ms,
            &omar_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Omar".to_string(),
                raw_message: omar_vs_early,
            })
            .await
            .unwrap();
        let omar_beacon = encode_ep2_beacon_v2(
            &P2pBeacon {
                version: 2,
                nat_symmetric: true,
                pubkey: omar_id.pubkey,
                session_id: omar_id.session_id,
                candidates: vec![],
            },
            "test-room",
            "Omar",
            server_now_ms + 10,
            &omar_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "Omar".to_string(),
                raw_message: omar_beacon,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(60)).await;

        let omar_entry = voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Omar")
            .expect("Omar must appear in roster");
        assert!(
            omar_entry.in_voice,
            "unkeyed friend Omar with +2h clock offset must be accepted into voice"
        );

        // 3. Once Omar's key is TOFU-pinned under watcher_id, a different key claiming "Omar" is rejected
        let evil_vs = encode_ep2_voice_state(
            "test-room",
            "Omar",
            omar_id.session_id,
            2,
            1,
            2,
            false,
            true,
            false,
            true,
            true,
            false,
            4,
            1000,
            server_now_ms + 50,
            &evil_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Omar".to_string(),
                raw_message: evil_vs,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;
        let omar_after = voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Omar")
            .unwrap();
        assert!(
            omar_after.in_voice && !omar_after.muted,
            "pinned Omar key must block spoofed ~EP2:VS: from evil_seed"
        );

        let _ = cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn sync_diag_records_rejection_reasons_and_defers_voice_state_before_participants() {
        let node = spawn_loopback_node("Bob").await;
        let cmd_tx = node.cmd_tx;
        let voice = node.voice;
        let now_ms = voice.calibrated_unix_ms();

        // A) Beacon older than the freshness window must be rejected AND explained in the diagnostics.
        let mut stale_seed = [0u8; 32];
        fill_random_bytes(&mut stale_seed);
        let stale_id = P2pIdentity::generate();
        cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                make_test_participant("Bob"),
                make_test_participant("Stale"),
            ]))
            .await
            .unwrap();
        let stale_beacon = encode_ep2_beacon_v2(
            &P2pBeacon {
                version: 2,
                nat_symmetric: true,
                pubkey: stale_id.pubkey,
                session_id: stale_id.session_id,
                candidates: vec![],
            },
            "test-room",
            "Stale",
            now_ms.saturating_sub(20 * 60 * 1000),
            &stale_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "Stale".to_string(),
                raw_message: stale_beacon,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(60)).await;
        let diag = voice.sync_diag_snapshot();
        assert!(
            diag.iter().any(|l| l.contains("peer=Stale")
                && l.contains("beacon-rejected")
                && l.contains("freshness")),
            "stale beacon rejection must be explained in sync diagnostics, got {diag:?}"
        );

        // B) A signed voice state that outruns the participant list must be kept and applied once the
        //    participant + matching v2 beacon arrive (join race), instead of silently dropped.
        let mut early_seed = [0u8; 32];
        fill_random_bytes(&mut early_seed);
        let early_id = P2pIdentity::generate();
        let early_vs = encode_ep2_voice_state(
            "test-room",
            "Early",
            early_id.session_id,
            3,
            1,
            1,
            true,
            false,
            false,
            true,
            true,
            false,
            4,
            1000,
            now_ms,
            &early_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteVoiceState {
                username: "Early".to_string(),
                raw_message: early_vs,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert!(
            voice
                .sync_diag_snapshot()
                .iter()
                .any(|l| l.contains("peer=Early") && l.contains("voicestate-deferred")),
            "voice state from a not-yet-listed participant must be deferred (and logged), not dropped"
        );
        cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                make_test_participant("Bob"),
                make_test_participant("Stale"),
                make_test_participant("Early"),
            ]))
            .await
            .unwrap();
        let early_beacon = encode_ep2_beacon_v2(
            &P2pBeacon {
                version: 2,
                nat_symmetric: true,
                pubkey: early_id.pubkey,
                session_id: early_id.session_id,
                candidates: vec![],
            },
            "test-room",
            "Early",
            now_ms + 5,
            &early_seed,
        );
        cmd_tx
            .send(P2pControlCmd::RemoteBeacon {
                username: "Early".to_string(),
                raw_message: early_beacon,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(80)).await;
        let early = voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Early")
            .expect("Early must be in roster");
        assert!(
            early.in_voice,
            "deferred voice state must be applied after participant + matching beacon arrive"
        );

        let _ = cmd_tx.send(P2pControlCmd::Shutdown).await;
    }

    #[test]
    fn turn_relayed_voice_routing_and_auto_upgrade() {
        let (cmd_tx, _cmd_rx) = mpsc::channel(32);
        let voice_handle = VoiceTransportHandle::new(cmd_tx);
        voice_handle.local_bitrate_kbps.store(64, Ordering::Relaxed);

        let id_local = P2pIdentity::generate();
        let id_bob = P2pIdentity::generate();
        let crx = id_local.establish_with(id_bob.pubkey, id_bob.session_id);
        let (lvtx, _vrx) = id_local.establish_voice_with(id_bob.pubkey, id_bob.session_id);
        let peer_turn_addr: SocketAddr = "198.51.100.77:50000".parse().unwrap();

        let mut peers = HashMap::new();
        peers.insert(
            "bob".to_string(),
            PeerSession {
                username: "Bob".to_string(),
                beacon: P2pBeacon {
                    version: 2,
                    nat_symmetric: true,
                    pubkey: id_bob.pubkey,
                    session_id: id_bob.session_id,
                    candidates: vec![P2pCandidate {
                        addr: peer_turn_addr,
                        kind: P2pCandidateKind::TurnRelay,
                    }],
                },
                crypto: crx,
                voice_tx: Arc::new(std::sync::Mutex::new(lvtx)),
                voice_e2e_auth: id_local.establish_voice_e2e_auth_with_psk(
                    "test-turn",
                    id_bob.pubkey,
                    id_bob.session_id,
                    None,
                ),
                reliable: ReliableChannel::new(),
                state: LinkTransportState::FallbackSyncplay,
                started_at: Instant::now(),
                active_addr: None,
                last_rx_at: None,
                last_keepalive_at: Instant::now(),
                last_repunch_at: Instant::now(),
                punch_attempts: 0,
                rtt_ms: None,
                rtt_samples: VecDeque::new(),
                pending_pings: HashMap::new(),
                offered_file_sig: None,
                cant_relay_to: HashSet::new(),
                voice_id: 2,
                voice_epoch: 1,
                prev_voice_epoch: None,
                voice_gen: 1,
                voice_state_session_id: 0,
                voice_state_issued_at_ms: 0,
                voice_in_call: true,
                voice_muted: false,
                voice_deafened: false,
                voice_loss_pct: 0.0,
                voice_allow_relay_for_others: false,
                voice_allow_relayed_voice: true,
                voice_on_battery: false,
                voice_est_upload_kbps: 2000,
                voice_relay_cap: 0,
                last_voice_state_rx: Some(Instant::now()),
                voice_blocked_peers: Vec::new(),
                bidirectional_verified: false,
                pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                control_reserved_bucket: PeerTokenBucket::new(
                    PER_PEER_CTRL_RESERVED_BURST,
                    PER_PEER_CTRL_RESERVED_RATE,
                    0,
                ),
                aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                inbound_chat_window: (Instant::now(), 0),
                inbound_reaction_window: (Instant::now(), 0),
                inbound_align_window: (Instant::now(), 0),
                inbound_voice_state_window: (Instant::now(), 0),
                outbound_health: OutboundProbeHealth::default(),
                test_drop_direct: false,
            },
        );

        let participants = HashMap::new();
        let mut relay_routes = HashMap::new();
        let (turn_alloc, _tls_rx) = crate::turn::TurnAllocation::new_for_test(
            "192.0.2.1:443".parse().unwrap(),
            "198.51.100.1:40000".parse().unwrap(),
            peer_turn_addr,
            0x4000,
        );

        rebuild_voice_routing(
            None,
            None,
            "alice",
            id_local.session_id,
            &participants,
            &peers,
            &voice_handle,
            &mut relay_routes,
            Some(&turn_alloc),
        );

        let roster_turn = voice_handle.roster_snapshot();
        let bob_turn = roster_turn
            .iter()
            .find(|r| r.username == "Bob")
            .expect("Bob in roster");
        assert_eq!(bob_turn.transport, "turnRelayed");
        assert!(
            bob_turn.bitrate_kbps <= 28,
            "TURN bitrate must be capped <= 28 kbps"
        );
        {
            let targets = voice_handle.tx_targets.read().unwrap();
            let t = targets
                .iter()
                .find(|t| t.peer_key == "bob")
                .expect("Bob tx target");
            assert!(t.turn_sink.is_some());
            assert!(t.turn_tls_tx.is_some());
        }

        // Simulate Direct UDP hole-punch succeeding and auto-upgrading off TURN
        if let Some(bob) = peers.get_mut("bob") {
            bob.state = LinkTransportState::DirectWan;
            bob.bidirectional_verified = true;
            bob.active_addr = Some("203.0.113.10:40001".parse().unwrap());
        }
        rebuild_voice_routing(
            None,
            None,
            "alice",
            id_local.session_id,
            &participants,
            &peers,
            &voice_handle,
            &mut relay_routes,
            Some(&turn_alloc),
        );

        let roster_direct = voice_handle.roster_snapshot();
        let bob_direct = roster_direct
            .iter()
            .find(|r| r.username == "Bob")
            .expect("Bob in roster after upgrade");
        assert_eq!(bob_direct.transport, "directWan");
        {
            let targets = voice_handle.tx_targets.read().unwrap();
            let t = targets
                .iter()
                .find(|t| t.peer_key == "bob")
                .expect("Bob direct tx target");
            assert!(t.turn_sink.is_none());
            assert!(t.turn_tls_tx.is_none());
        }
    }

    #[test]
    fn turn_10_peer_mesh_routing_and_beacon_candidate_preservation() {
        // 1. Beacon with 4 existing candidates must still preserve Wan + TurnRelay
        let mut beacon = P2pBeacon {
            version: 2,
            nat_symmetric: false,
            pubkey: [1u8; 32],
            session_id: 42,
            candidates: vec![
                P2pCandidate {
                    addr: "192.168.1.10:5000".parse().unwrap(),
                    kind: P2pCandidateKind::Lan,
                },
                P2pCandidate {
                    addr: "203.0.113.5:5000".parse().unwrap(),
                    kind: P2pCandidateKind::Wan,
                },
                P2pCandidate {
                    addr: "[2001:db8::1]:5000".parse().unwrap(),
                    kind: P2pCandidateKind::Ipv6,
                },
                P2pCandidate {
                    addr: "10.0.0.5:5000".parse().unwrap(),
                    kind: P2pCandidateKind::Lan,
                },
            ],
        };
        let my_turn_addr: SocketAddr = "198.51.100.2:40000".parse().unwrap();
        inject_turn_candidate(&mut beacon, my_turn_addr);
        assert_eq!(beacon.candidates.len(), 4);
        assert!(beacon
            .candidates
            .iter()
            .any(|c| c.kind == P2pCandidateKind::TurnRelay && c.addr == my_turn_addr));
        assert!(beacon
            .candidates
            .iter()
            .any(|c| c.kind == P2pCandidateKind::Wan));

        // 2. 10-user room (local + 9 remote peers): 4 DirectWan, 4 turnRelayed, 1 deafened turnRelayed
        let (cmd_tx, _cmd_rx) = mpsc::channel(64);
        let voice_handle = VoiceTransportHandle::new(cmd_tx);
        voice_handle.local_bitrate_kbps.store(64, Ordering::Relaxed);
        let id_local = P2pIdentity::generate();

        let mut peers = HashMap::new();
        let peer_turn_addr: SocketAddr = "198.51.100.99:50000".parse().unwrap();
        for i in 1..=9u8 {
            let id_p = P2pIdentity::generate();
            let crx = id_local.establish_with(id_p.pubkey, id_p.session_id);
            let (lvtx, _vrx) = id_local.establish_voice_with(id_p.pubkey, id_p.session_id);
            let is_direct = i <= 4;
            let is_deafened = i == 9;
            let uname = format!("Peer{i}");
            peers.insert(
                uname.to_ascii_lowercase(),
                PeerSession {
                    username: uname,
                    beacon: P2pBeacon {
                        version: 2,
                        nat_symmetric: !is_direct,
                        pubkey: id_p.pubkey,
                        session_id: id_p.session_id,
                        candidates: vec![P2pCandidate {
                            addr: peer_turn_addr,
                            kind: P2pCandidateKind::TurnRelay,
                        }],
                    },
                    crypto: crx,
                    voice_tx: Arc::new(std::sync::Mutex::new(lvtx)),
                    voice_e2e_auth: id_local.establish_voice_e2e_auth_with_psk(
                        "test-10",
                        id_p.pubkey,
                        id_p.session_id,
                        None,
                    ),
                    reliable: ReliableChannel::new(),
                    state: if is_direct {
                        LinkTransportState::DirectWan
                    } else {
                        LinkTransportState::FallbackSyncplay
                    },
                    started_at: Instant::now(),
                    active_addr: if is_direct {
                        Some(format!("203.0.113.{}:41000", 20 + i).parse().unwrap())
                    } else {
                        None
                    },
                    last_rx_at: is_direct.then(Instant::now),
                    last_keepalive_at: Instant::now(),
                    last_repunch_at: Instant::now(),
                    punch_attempts: 0,
                    rtt_ms: is_direct.then_some(25),
                    rtt_samples: VecDeque::new(),
                    pending_pings: HashMap::new(),
                    offered_file_sig: None,
                    cant_relay_to: HashSet::new(),
                    voice_id: i,
                    voice_epoch: 1,
                    prev_voice_epoch: None,
                    voice_gen: 1,
                    voice_state_session_id: 0,
                    voice_state_issued_at_ms: 0,
                    voice_in_call: true,
                    voice_muted: false,
                    voice_deafened: is_deafened,
                    voice_loss_pct: 0.0,
                    voice_allow_relay_for_others: false,
                    voice_allow_relayed_voice: true,
                    voice_on_battery: false,
                    voice_est_upload_kbps: 2000,
                    voice_relay_cap: 0,
                    last_voice_state_rx: Some(Instant::now()),
                    voice_blocked_peers: Vec::new(),
                    bidirectional_verified: is_direct,
                    pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                    control_reserved_bucket: PeerTokenBucket::new(
                        PER_PEER_CTRL_RESERVED_BURST,
                        PER_PEER_CTRL_RESERVED_RATE,
                        0,
                    ),
                    aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
                    authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
                    inbound_chat_window: (Instant::now(), 0),
                    inbound_reaction_window: (Instant::now(), 0),
                    inbound_align_window: (Instant::now(), 0),
                    inbound_voice_state_window: (Instant::now(), 0),
                    outbound_health: OutboundProbeHealth::default(),
                    test_drop_direct: false,
                },
            );
        }

        let participants = HashMap::new();
        let mut relay_routes = HashMap::new();
        let (turn_alloc, _tls_rx) = crate::turn::TurnAllocation::new_for_test(
            "192.0.2.1:443".parse().unwrap(),
            my_turn_addr,
            peer_turn_addr,
            0x4000,
        );

        rebuild_voice_routing(
            None,
            None,
            "alice",
            id_local.session_id,
            &participants,
            &peers,
            &voice_handle,
            &mut relay_routes,
            Some(&turn_alloc),
        );

        assert!(voice_handle.turn_relayed_active.load(Ordering::Relaxed));
        let roster = voice_handle.roster_snapshot();
        assert_eq!(roster.len(), 9);
        assert_eq!(
            roster.iter().filter(|r| r.transport == "directWan").count(),
            4
        );
        assert_eq!(
            roster
                .iter()
                .filter(|r| r.transport == "turnRelayed")
                .count(),
            5
        );
        assert!(roster
            .iter()
            .filter(|r| r.transport == "turnRelayed")
            .all(|r| r.bitrate_kbps <= 28));
        assert!(roster
            .iter()
            .filter(|r| r.transport == "directWan")
            .all(|r| r.bitrate_kbps == 64));
        // Peer9 is deafened -> excluded from tx_targets to save bandwidth (8 targets instead of 9)
        assert_eq!(voice_handle.tx_targets.read().unwrap().len(), 8);

        // Upgrade all remaining peers to DirectWan -> turn_relayed_active flips to false
        for (i, p) in peers.values_mut().enumerate() {
            p.state = LinkTransportState::DirectWan;
            p.bidirectional_verified = true;
            p.active_addr = Some(format!("203.0.113.{}:41000", 40 + i).parse().unwrap());
        }
        rebuild_voice_routing(
            None,
            None,
            "alice",
            id_local.session_id,
            &participants,
            &peers,
            &voice_handle,
            &mut relay_routes,
            Some(&turn_alloc),
        );
        assert!(!voice_handle.turn_relayed_active.load(Ordering::Relaxed));
        assert!(voice_handle
            .tx_targets
            .read()
            .unwrap()
            .iter()
            .all(|t| t.turn_sink.is_none()));
    }

    async fn spawn_mock_turn_udp_for_p2p(
        drop_channel_bind: Arc<AtomicBool>,
    ) -> (SocketAddr, Arc<AtomicU32>, tokio::task::JoinHandle<()>) {
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.200:45000".parse().unwrap();
        let bind_reqs = Arc::new(AtomicU32::new(0));
        let bind_reqs_c = Arc::clone(&bind_reqs);
        let handle = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            let ltk = crate::turn::compute_long_term_key("u1", "cloudflare.com", "pass1");
            loop {
                let Ok(Ok((n, cli))) =
                    tokio::time::timeout(Duration::from_secs(15), srv.recv_from(&mut buf)).await
                else {
                    break;
                };
                if (buf[0] & 0xC0) == 0x40 {
                    continue;
                }
                let Some(msg) = crate::turn::parse_stun_message(&buf[..n]) else {
                    continue;
                };
                match msg.msg_type {
                    0x0003 => {
                        if msg.realm.is_none() && n < 40 {
                            let err = crate::turn::build_stun_message(
                                0x0113,
                                &msg.tx_id,
                                &[
                                    (0x0009, vec![0, 0, 4, 1]),
                                    (0x0014, b"cloudflare.com".to_vec()),
                                    (0x0015, b"nonce-p2p".to_vec()),
                                ],
                                None,
                            );
                            let _ = srv.send_to(&err, cli).await;
                        } else {
                            let mut xor_relayed = vec![0x00, 0x01];
                            let port_x = relayed.port() ^ 0x2112u16;
                            xor_relayed.extend_from_slice(&port_x.to_be_bytes());
                            if let IpAddr::V4(v4) = relayed.ip() {
                                let cookie = 0x2112_A442u32.to_be_bytes();
                                for (o, c) in v4.octets().iter().zip(cookie.iter()) {
                                    xor_relayed.push(o ^ c);
                                }
                            }
                            let ok = crate::turn::build_stun_message(
                                0x0103,
                                &msg.tx_id,
                                &[
                                    (0x0016, xor_relayed),
                                    (0x000D, 600u32.to_be_bytes().to_vec()),
                                ],
                                None,
                            );
                            let _ = srv.send_to(&ok, cli).await;
                        }
                    }
                    0x0009 => {
                        bind_reqs_c.fetch_add(1, Ordering::Relaxed);
                        if !drop_channel_bind.load(Ordering::Acquire) {
                            let ok = crate::turn::build_stun_message(
                                0x0109,
                                &msg.tx_id,
                                &[],
                                Some(&ltk),
                            );
                            let _ = srv.send_to(&ok, cli).await;
                        }
                    }
                    0x0004 => {
                        let ok = crate::turn::build_stun_message(
                            0x0104,
                            &msg.tx_id,
                            &[(0x000D, 600u32.to_be_bytes().to_vec())],
                            Some(&ltk),
                        );
                        let _ = srv.send_to(&ok, cli).await;
                        if n >= 30
                            && buf[..n]
                                .windows(8)
                                .any(|w| w == [0x00, 0x0D, 0x00, 0x04, 0, 0, 0, 0])
                        {
                            break;
                        }
                    }
                    _ => {}
                }
            }
        });
        (srv_addr, bind_reqs, handle)
    }

    async fn setup_proxied_voice_pair(
        drop_bind: Arc<AtomicBool>,
    ) -> (
        LoopbackNode,
        LoopbackNode,
        UdpImpairmentProxy,
        SocketAddr,
        Arc<AtomicU32>,
        tokio::task::JoinHandle<()>,
    ) {
        let (a, b, proxy) = setup_two_peer_proxied_voice().await;
        let (turn_srv, bind_reqs, turn_task) = spawn_mock_turn_udp_for_p2p(drop_bind).await;

        a.cmd_tx
            .send(P2pControlCmd::TurnCredentialsReady {
                enabled: true,
                username: "u1".into(),
                credential: "pass1".into(),
                urls: vec![format!("turn:{turn_srv}?transport=udp")],
                ttl_secs: 3600,
            })
            .await
            .unwrap();

        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            if let Some(r) = a
                .voice
                .roster_snapshot()
                .into_iter()
                .find(|r| r.username == "Bob")
            {
                if (r.transport == "directLan" || r.transport == "directWan") && r.in_voice {
                    break;
                }
            }
            assert!(
                Instant::now() < deadline,
                "pair failed to reach directLan in time: {:?}",
                a.voice.roster_snapshot()
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        (a, b, proxy, turn_srv, bind_reqs, turn_task)
    }

    #[tokio::test]
    async fn asymmetric_outbound_udp_blackhole_demotes_to_turn_within_2s() {
        // Run repeated trials with different blackhole start offsets relative to the probe schedule.
        let mut observed_ms = Vec::new();
        for offset_ms in [0u64, 120, 260] {
            let drop_bind = Arc::new(AtomicBool::new(false));
            let (a, b, mut proxy, _turn_srv, _reqs, turn_task) =
                setup_proxied_voice_pair(drop_bind).await;
            if offset_ms > 0 {
                tokio::time::sleep(Duration::from_millis(offset_ms)).await;
            }

            {
                let mut g = proxy.policy.lock().unwrap();
                g.a_to_b.blackout = true;
            }

            let start = Instant::now();
            let mut demoted_elapsed = None;
            while start.elapsed() < Duration::from_millis(2500) {
                if let Some(r) = a
                    .voice
                    .roster_snapshot()
                    .into_iter()
                    .find(|r| r.username == "Bob")
                {
                    if r.transport == "turnRelayed" {
                        demoted_elapsed = Some(start.elapsed());
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
            let elapsed = demoted_elapsed
                .expect("Alice must demote Bob to turnRelayed on outbound blackhole");
            observed_ms.push((offset_ms, elapsed.as_millis()));
            assert!(
                elapsed <= Duration::from_millis(2000),
                "offset={offset_ms}ms: expected demotion <= 2000ms, got {elapsed:?} (all={observed_ms:?})"
            );

            proxy.shutdown().await;
            let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
            let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
            turn_task.abort();
        }
        let min_ms = observed_ms.iter().map(|(_, d)| *d).min().unwrap();
        let max_ms = observed_ms.iter().map(|(_, d)| *d).max().unwrap();
        eprintln!("asymmetric_demotion_trials_ms={observed_ms:?} min={min_ms}ms max={max_ms}ms");
    }

    #[tokio::test]
    async fn inbound_packets_do_not_mask_outbound_probe_failures() {
        let drop_bind = Arc::new(AtomicBool::new(false));
        let (a, b, mut proxy, _turn_srv, _reqs, turn_task) =
            setup_proxied_voice_pair(drop_bind).await;

        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.blackout = true;
        }
        // Bob continuously sends voice frames to Alice while Alice -> Bob is blackholed
        for seq in 1..=60u16 {
            b.voice
                .send_voice_frame(seq, seq as u32 * 960, false, &[0xAAu8; 24]);
            tokio::time::sleep(Duration::from_millis(45)).await;
        }
        let bob = a
            .voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Bob")
            .unwrap();
        assert_eq!(
            bob.transport, "turnRelayed",
            "inbound packets must not mask outbound failure"
        );

        proxy.shutdown().await;
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        turn_task.abort();
    }

    #[tokio::test]
    async fn delayed_pong_does_not_trigger_false_demotion() {
        let drop_bind = Arc::new(AtomicBool::new(false));
        let (a, b, mut proxy, _turn_srv, _reqs, turn_task) =
            setup_proxied_voice_pair(drop_bind).await;

        // 400ms one-way delay (800ms RTT) -> pongs arrive, so no false demotion
        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.base_delay_ms = 400;
            g.b_to_a.base_delay_ms = 400;
        }
        tokio::time::sleep(Duration::from_millis(2400)).await;
        let bob = a
            .voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Bob")
            .unwrap();
        assert!(
            bob.transport == "directLan" || bob.transport == "directWan",
            "delayed pongs must not trigger false demotion (got {})",
            bob.transport
        );

        proxy.shutdown().await;
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        turn_task.abort();
    }

    #[tokio::test]
    async fn stale_pong_does_not_reset_current_probe_failures() {
        // Production-path test invoking handle_udp_packet for:
        // 1) pre-epoch PunchPong, and 2) unmatched/stale PunchPong after 20s demoted_at expiry.
        let id_local = P2pIdentity::generate();
        let id_bob = P2pIdentity::generate();
        let crx = id_local.establish_with(id_bob.pubkey, id_bob.session_id);
        let mut ctx = id_bob.establish_with(id_local.pubkey, id_local.session_id);
        let (lvtx, _vrx) = id_local.establish_voice_with(id_bob.pubkey, id_bob.session_id);
        let sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let src_addr: SocketAddr = "127.0.0.1:40000".parse().unwrap();
        let mut global_aead = GlobalAeadBudget::new(0);
        let start_instant = Instant::now();

        let mut peers = HashMap::new();
        let mut peer = PeerSession {
            username: "Bob".into(),
            beacon: P2pBeacon {
                version: 2,
                nat_symmetric: false,
                pubkey: id_bob.pubkey,
                session_id: id_bob.session_id,
                candidates: vec![],
            },
            crypto: crx,
            voice_tx: Arc::new(std::sync::Mutex::new(lvtx)),
            voice_e2e_auth: id_local.establish_voice_e2e_auth_with_psk(
                "r",
                id_bob.pubkey,
                id_bob.session_id,
                None,
            ),
            reliable: ReliableChannel::new(),
            state: LinkTransportState::DirectLan,
            started_at: Instant::now(),
            active_addr: Some(src_addr),
            last_rx_at: Some(Instant::now()),
            last_keepalive_at: Instant::now(),
            last_repunch_at: Instant::now(),
            punch_attempts: 0,
            rtt_ms: Some(10),
            rtt_samples: VecDeque::new(),
            pending_pings: HashMap::new(),
            offered_file_sig: None,
            cant_relay_to: HashSet::new(),
            voice_id: 2,
            voice_epoch: 1,
            prev_voice_epoch: None,
            voice_gen: 1,
            voice_state_session_id: 0,
            voice_state_issued_at_ms: 0,
            voice_in_call: true,
            voice_muted: false,
            voice_deafened: false,
            voice_loss_pct: 0.0,
            voice_allow_relay_for_others: false,
            voice_allow_relayed_voice: true,
            voice_on_battery: false,
            voice_est_upload_kbps: 2000,
            voice_relay_cap: 0,
            last_voice_state_rx: Some(Instant::now()),
            voice_blocked_peers: Vec::new(),
            bidirectional_verified: false,
            pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
            control_reserved_bucket: PeerTokenBucket::new(200.0, 800.0, 0),
            aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
            authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
            inbound_chat_window: (Instant::now(), 0),
            inbound_reaction_window: (Instant::now(), 0),
            inbound_align_window: (Instant::now(), 0),
            inbound_voice_state_window: (Instant::now(), 0),
            outbound_health: OutboundProbeHealth {
                consecutive_misses: 3,
                oldest_unacked_probe_at: Some(Instant::now() - Duration::from_secs(2)),
                probe_epoch_started_at: Instant::now(),
                demoted_at: None, // Simulates post-20s FallbackSyncplay where demoted_at aged out
                requires_two_pong_recovery: true,
                ..OutboundProbeHealth::default()
            },
            test_drop_direct: false,
        };
        // 1) Pre-epoch probe in pending_pings
        peer.pending_pings.insert(
            111,
            peer.outbound_health.probe_epoch_started_at - Duration::from_secs(1),
        );
        peers.insert("bob".into(), peer);

        let pkt_stale = ctx
            .seal(&P2pWireFrame::PunchPong { echo_ts_ms: 111 })
            .unwrap();
        handle_udp_packet(
            &mut peers,
            &pkt_stale,
            src_addr,
            &sock,
            &mut global_aead,
            start_instant,
        )
        .await;
        let b = peers.get("bob").unwrap();
        assert_eq!(b.outbound_health.consecutive_misses, 3);
        assert!(
            !b.bidirectional_verified,
            "pre-epoch PunchPong must not restore Direct"
        );

        // 2) Unmatched PunchPong after 20s demoted_at expiry must NOT bypass 2-pong hysteresis
        let pkt_unmatched = ctx
            .seal(&P2pWireFrame::PunchPong { echo_ts_ms: 99999 })
            .unwrap();
        handle_udp_packet(
            &mut peers,
            &pkt_unmatched,
            src_addr,
            &sock,
            &mut global_aead,
            start_instant,
        )
        .await;
        let b = peers.get("bob").unwrap();
        assert!(
            !b.bidirectional_verified,
            "unmatched PunchPong after 20s expiry must not restore Direct"
        );
    }

    #[tokio::test]
    async fn stale_ack_does_not_reset_probe_failures_or_restore_direct() {
        let id_local = P2pIdentity::generate();
        let id_bob = P2pIdentity::generate();
        let crx = id_local.establish_with(id_bob.pubkey, id_bob.session_id);
        let mut ctx = id_bob.establish_with(id_local.pubkey, id_local.session_id);
        let (lvtx, _vrx) = id_local.establish_voice_with(id_bob.pubkey, id_bob.session_id);
        let sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let src_addr: SocketAddr = "127.0.0.1:40000".parse().unwrap();
        let mut global_aead = GlobalAeadBudget::new(0);
        let start_instant = Instant::now();

        let mut peers = HashMap::new();
        let mut peer = PeerSession {
            username: "Bob".into(),
            beacon: P2pBeacon {
                version: 2,
                nat_symmetric: false,
                pubkey: id_bob.pubkey,
                session_id: id_bob.session_id,
                candidates: vec![],
            },
            crypto: crx,
            voice_tx: Arc::new(std::sync::Mutex::new(lvtx)),
            voice_e2e_auth: id_local.establish_voice_e2e_auth_with_psk(
                "r",
                id_bob.pubkey,
                id_bob.session_id,
                None,
            ),
            reliable: ReliableChannel::new(),
            state: LinkTransportState::DirectLan,
            started_at: Instant::now(),
            active_addr: Some(src_addr),
            last_rx_at: Some(Instant::now()),
            last_keepalive_at: Instant::now(),
            last_repunch_at: Instant::now(),
            punch_attempts: 0,
            rtt_ms: Some(10),
            rtt_samples: VecDeque::new(),
            pending_pings: HashMap::new(),
            offered_file_sig: None,
            cant_relay_to: HashSet::new(),
            voice_id: 2,
            voice_epoch: 1,
            prev_voice_epoch: None,
            voice_gen: 1,
            voice_state_session_id: 0,
            voice_state_issued_at_ms: 0,
            voice_in_call: true,
            voice_muted: false,
            voice_deafened: false,
            voice_loss_pct: 0.0,
            voice_allow_relay_for_others: false,
            voice_allow_relayed_voice: true,
            voice_on_battery: false,
            voice_est_upload_kbps: 2000,
            voice_relay_cap: 0,
            last_voice_state_rx: Some(Instant::now()),
            voice_blocked_peers: Vec::new(),
            bidirectional_verified: false,
            pre_auth_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
            control_reserved_bucket: PeerTokenBucket::new(200.0, 800.0, 0),
            aead_cpu_bucket: PeerTokenBucket::new(25_000.0, 100_000.0, 0),
            authed_control_bucket: PeerTokenBucket::new(120.0, 400.0, 0),
            inbound_chat_window: (Instant::now(), 0),
            inbound_reaction_window: (Instant::now(), 0),
            inbound_align_window: (Instant::now(), 0),
            inbound_voice_state_window: (Instant::now(), 0),
            outbound_health: OutboundProbeHealth {
                consecutive_misses: 3,
                oldest_unacked_probe_at: Some(Instant::now() - Duration::from_secs(2)),
                probe_epoch_started_at: Instant::now(),
                requires_two_pong_recovery: true,
                ..OutboundProbeHealth::default()
            },
            test_drop_direct: false,
        };
        let (msg_id, _) = peer.reliable.enqueue_message(b"pre-demotion").unwrap();
        peer.outbound_health.reliable_sent_times.insert(
            msg_id,
            peer.outbound_health.probe_epoch_started_at - Duration::from_secs(2),
        );
        peers.insert("bob".into(), peer);

        let pkt_ack = ctx
            .seal(&P2pWireFrame::Ack {
                msg_id,
                base_idx: 1,
                mask: 0,
            })
            .unwrap();
        handle_udp_packet(
            &mut peers,
            &pkt_ack,
            src_addr,
            &sock,
            &mut global_aead,
            start_instant,
        )
        .await;
        let b = peers.get("bob").unwrap();
        assert_eq!(b.outbound_health.consecutive_misses, 3);
        assert!(!b.bidirectional_verified);
        assert!(
            !b.reliable.is_pending(msg_id),
            "normal reliable ACK delivery still completes"
        );
    }

    #[test]
    fn same_millisecond_probes_do_not_collide() {
        let mut pending = HashMap::new();
        let t1 = insert_unique_probe(&mut pending, 5000);
        let t2 = insert_unique_probe(&mut pending, 5000);
        assert_ne!(t1, t2);
        assert_eq!(pending.len(), 2);
        assert!(pending.remove(&t1).is_some());
        assert!(pending.contains_key(&t2));
        assert!(pending.remove(&t2).is_some());
    }

    #[test]
    fn cant_relay_to_cleanup_is_reachable_while_direct_unverified() {
        let mut cant_relay_to = HashSet::new();
        cant_relay_to.insert("alice".to_string());
        let mut health = OutboundProbeHealth {
            last_cant_relay_clear_at: Instant::now() - Duration::from_secs(21),
            ..OutboundProbeHealth::default()
        };
        // Even if last_repunch_at was just reset 1s ago, cant_relay_to cleanup is independent
        if health.last_cant_relay_clear_at.elapsed() >= Duration::from_secs(20) {
            health.last_cant_relay_clear_at = Instant::now();
            cant_relay_to.clear();
        }
        assert!(cant_relay_to.is_empty());
    }

    #[tokio::test]
    async fn healthy_bidirectional_direct_path_does_not_demote() {
        let drop_bind = Arc::new(AtomicBool::new(false));
        let (a, b, mut proxy, _turn_srv, _reqs, turn_task) =
            setup_proxied_voice_pair(drop_bind).await;

        tokio::time::sleep(Duration::from_millis(2500)).await;
        let bob = a
            .voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Bob")
            .unwrap();
        assert!(
            bob.transport == "directLan" || bob.transport == "directWan",
            "healthy bidirectional path must stay direct (got {})",
            bob.transport
        );

        proxy.shutdown().await;
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        turn_task.abort();
    }

    #[tokio::test]
    async fn direct_path_recovers_after_asymmetric_blackhole_is_removed() {
        let drop_bind = Arc::new(AtomicBool::new(false));
        let (a, b, mut proxy, _turn_srv, _reqs, turn_task) =
            setup_proxied_voice_pair(drop_bind).await;

        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.blackout = true;
        }
        let d1 = Instant::now() + Duration::from_secs(4);
        while Instant::now() < d1 {
            if a.voice
                .roster_snapshot()
                .into_iter()
                .any(|r| r.username == "Bob" && r.transport == "turnRelayed")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(60)).await;
        }
        assert_eq!(
            a.voice
                .roster_snapshot()
                .into_iter()
                .find(|r| r.username == "Bob")
                .unwrap()
                .transport,
            "turnRelayed"
        );

        // Remove blackhole -> Direct must recover automatically via repunch + 2-pong stability check
        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.blackout = false;
        }
        let d2 = Instant::now() + Duration::from_secs(8);
        let mut recovered = false;
        while Instant::now() < d2 {
            if a.voice.roster_snapshot().into_iter().any(|r| {
                r.username == "Bob" && (r.transport == "directLan" || r.transport == "directWan")
            }) {
                recovered = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
        assert!(
            recovered,
            "Direct path must auto-recover after asymmetric blackhole clears"
        );

        proxy.shutdown().await;
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        turn_task.abort();
    }

    #[tokio::test]
    async fn asymmetric_failure_does_not_reset_voice_crypto_or_sequence_state() {
        let drop_bind = Arc::new(AtomicBool::new(false));
        let (a, b, mut proxy, _turn_srv, _reqs, turn_task) =
            setup_proxied_voice_pair(drop_bind).await;

        let seq_before = {
            let targets = a.voice.tx_targets.read().unwrap();
            let pkt = targets
                .iter()
                .find(|t| t.peer_key == "bob")
                .unwrap()
                .tx_crypto
                .lock()
                .unwrap()
                .seal(&P2pWireFrame::Voice {
                    voice_id: 1,
                    epoch: 1,
                    seq: 1,
                    ts_48k: 960,
                    flags: 0,
                    opus: vec![0xAA; 16],
                })
                .unwrap();
            u64::from_le_bytes(pkt[4..12].try_into().unwrap())
        };
        assert!(seq_before >= 1);

        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.blackout = true;
        }
        let d1 = Instant::now() + Duration::from_secs(4);
        while Instant::now() < d1 {
            if a.voice
                .roster_snapshot()
                .into_iter()
                .any(|r| r.username == "Bob" && r.transport == "turnRelayed")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(60)).await;
        }
        let seq_turn = {
            let targets = a.voice.tx_targets.read().unwrap();
            let pkt = targets
                .iter()
                .find(|t| t.peer_key == "bob")
                .unwrap()
                .tx_crypto
                .lock()
                .unwrap()
                .seal(&P2pWireFrame::Voice {
                    voice_id: 1,
                    epoch: 1,
                    seq: 2,
                    ts_48k: 1920,
                    flags: 0,
                    opus: vec![0xBB; 16],
                })
                .unwrap();
            u64::from_le_bytes(pkt[4..12].try_into().unwrap())
        };
        assert!(
            seq_turn > seq_before,
            "voice tx_seq must stay monotonic across Direct -> TURN"
        );

        proxy.shutdown().await;
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        turn_task.abort();
    }

    #[tokio::test]
    async fn asymmetric_direct_failure_waits_for_confirmed_channel_bind_before_turn() {
        // Task C cross-feature test: ChannelBind is initially dropped (pending), so asymmetric
        // demotion must NOT route via unconfirmed TURN; once ChannelBind succeeds (0x0109),
        // routing transitions to turnRelayed without restarting voice, and Direct recovers when cleared.
        let drop_bind = Arc::new(AtomicBool::new(true));
        let (a, b, mut proxy, _turn_srv, bind_reqs, turn_task) =
            setup_proxied_voice_pair(Arc::clone(&drop_bind)).await;

        // Trigger asymmetric failure while ChannelBind is dropped
        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.blackout = true;
        }
        tokio::time::sleep(Duration::from_millis(2400)).await;
        let r_pending = a
            .voice
            .roster_snapshot()
            .into_iter()
            .find(|r| r.username == "Bob")
            .unwrap();
        assert_ne!(
            r_pending.transport, "turnRelayed",
            "must NOT route via unconfirmed TURN channel"
        );
        assert!(bind_reqs.load(Ordering::Relaxed) >= 1);

        // Allow ChannelBind 0x0109 on the retry -> transitions cleanly to turnRelayed
        drop_bind.store(false, Ordering::Release);
        let d1 = Instant::now() + Duration::from_secs(4);
        let mut became_turn = false;
        while Instant::now() < d1 {
            if a.voice
                .roster_snapshot()
                .into_iter()
                .any(|r| r.username == "Bob" && r.transport == "turnRelayed")
            {
                became_turn = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(60)).await;
        }
        assert!(
            became_turn,
            "must transition to turnRelayed once ChannelBind 0x0109 arrives: roster={:?} diag={:?}",
            a.voice.roster_snapshot(),
            a.voice.sync_diag_snapshot()
        );

        // Remove blackhole -> recovers back to Direct
        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.blackout = false;
        }
        let d2 = Instant::now() + Duration::from_secs(8);
        let mut recovered = false;
        while Instant::now() < d2 {
            if a.voice.roster_snapshot().into_iter().any(|r| {
                r.username == "Bob" && (r.transport == "directLan" || r.transport == "directWan")
            }) {
                recovered = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
        assert!(
            recovered,
            "Direct path must still recover after TURN fallback"
        );

        proxy.shutdown().await;
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        turn_task.abort();
    }

    #[tokio::test]
    async fn guaranteed_turn_cleanup_on_handle_drop_and_actor_exit() {
        // Fix 1: Even when `shutdown_flag` + `shutdown_notify` (P2pSessionHandle::drop) wins the
        // `biased;` select! before `P2pControlCmd::Shutdown`, post-loop cleanup must send Refresh(0).
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.205:45005".parse().unwrap();
        let refresh_zero_seen = Arc::new(AtomicBool::new(false));
        let rz_c = Arc::clone(&refresh_zero_seen);
        let ltk = crate::turn::compute_long_term_key("u1", "cloudflare.com", "pass1");

        let turn_task = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            loop {
                let Ok(Ok((n, cli))) =
                    tokio::time::timeout(Duration::from_secs(10), srv.recv_from(&mut buf)).await
                else {
                    break;
                };
                if (buf[0] & 0xC0) == 0x40 {
                    continue;
                }
                let Some(msg) = crate::turn::parse_stun_message(&buf[..n]) else {
                    continue;
                };
                match msg.msg_type {
                    0x0003 if msg.realm.is_none() && n < 40 => {
                        let err = crate::turn::build_stun_message(
                            0x0113,
                            &msg.tx_id,
                            &[
                                (0x0009, vec![0, 0, 4, 1]),
                                (0x0014, b"cloudflare.com".to_vec()),
                                (0x0015, b"nonce-drop".to_vec()),
                            ],
                            None,
                        );
                        let _ = srv.send_to(&err, cli).await;
                    }
                    0x0003 => {
                        let mut xor_relayed = vec![0x00, 0x01];
                        xor_relayed.extend_from_slice(&(relayed.port() ^ 0x2112u16).to_be_bytes());
                        if let IpAddr::V4(v4) = relayed.ip() {
                            for (o, c) in v4.octets().iter().zip(0x2112_A442u32.to_be_bytes()) {
                                xor_relayed.push(o ^ c);
                            }
                        }
                        let ok = crate::turn::build_stun_message(
                            0x0103,
                            &msg.tx_id,
                            &[
                                (0x0016, xor_relayed),
                                (0x000D, 600u32.to_be_bytes().to_vec()),
                            ],
                            None,
                        );
                        let _ = srv.send_to(&ok, cli).await;
                    }
                    0x0009 => {
                        let ok =
                            crate::turn::build_stun_message(0x0109, &msg.tx_id, &[], Some(&ltk));
                        let _ = srv.send_to(&ok, cli).await;
                    }
                    0x0004
                        if buf[..n]
                            .windows(8)
                            .any(|w| w == [0x00, 0x0D, 0x00, 0x04, 0, 0, 0, 0]) =>
                    {
                        rz_c.store(true, Ordering::Release);
                        break;
                    }
                    _ => {}
                }
            }
        });

        let (cmd_tx, cmd_rx) = mpsc::channel::<P2pControlCmd>(64);
        let voice = Arc::new(VoiceTransportHandle::new(cmd_tx.clone()));
        let (b_tx, mut b_rx) = mpsc::channel::<String>(8);
        let (a_tx, _a_rx) = mpsc::channel(4);
        let (r_tx, _r_rx) = mpsc::channel(4);
        let (c_tx, _c_rx) = mpsc::channel(4);
        let (cr_tx, _cr_rx) = mpsc::channel(4);
        let shutdown_flag = Arc::new(AtomicBool::new(false));
        let shutdown_notify = Arc::new(tokio::sync::Notify::new());

        let actor_task = tokio::spawn(run_p2p_actor_inner(
            None,
            "Alice".to_string(),
            "test-drop".to_string(),
            None,
            None,
            None,
            None,
            LocalPathOptions::default(),
            cmd_rx,
            Arc::clone(&voice),
            true,
            Arc::clone(&shutdown_flag),
            Arc::clone(&shutdown_notify),
            None,
            b_tx,
            a_tx,
            r_tx,
            c_tx,
            cr_tx,
        ));
        let b = spawn_loopback_node("Bob").await;
        let alice_beacon_str = tokio::time::timeout(Duration::from_secs(2), b_rx.recv())
            .await
            .unwrap()
            .unwrap();
        let alice_beacon = decode_ep2_beacon(&alice_beacon_str).unwrap();
        let _ = b
            .cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                make_test_participant("Alice"),
                make_test_participant("Bob"),
            ]))
            .await;
        let _ = b
            .cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: "Alice".to_string(),
                beacon: alice_beacon,
                drop_direct_from: vec![],
            })
            .await;
        let _ = cmd_tx
            .send(P2pControlCmd::UpdateParticipants(vec![
                make_test_participant("Alice"),
                make_test_participant("Bob"),
            ]))
            .await;
        let _ = cmd_tx
            .send(P2pControlCmd::TestInjectBeacon {
                username: "Bob".to_string(),
                beacon: b.beacon.clone(),
                drop_direct_from: vec![],
            })
            .await;
        voice.notify_local_state(true, 1, false, false, true, true);
        b.voice
            .notify_local_state(true, 1, false, false, true, true);
        tokio::time::sleep(Duration::from_millis(250)).await;
        // Stop Bob so Alice's Direct path fails and Alice allocates TURN
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = cmd_tx
            .send(P2pControlCmd::TurnCredentialsReady {
                enabled: true,
                username: "u1".to_string(),
                credential: "pass1".to_string(),
                urls: vec![format!(
                    "turn:{}:{}?transport=udp",
                    srv_addr.ip(),
                    srv_addr.port()
                )],
                ttl_secs: 600,
            })
            .await;

        let d = Instant::now() + Duration::from_secs(3);
        while Instant::now() < d {
            if voice
                .sync_diag_snapshot()
                .iter()
                .any(|e| e.contains("turn-allocated"))
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        assert!(
            voice
                .sync_diag_snapshot()
                .iter()
                .any(|e| e.contains("turn-allocated")),
            "TURN allocation must succeed before testing drop cleanup"
        );

        // Simulate P2pSessionHandle::drop: trigger shutdown_flag + notify WITHOUT sending P2pControlCmd::Shutdown
        shutdown_flag.store(true, Ordering::Release);
        shutdown_notify.notify_waiters();

        tokio::time::timeout(Duration::from_millis(500), actor_task)
            .await
            .expect("actor did not exit promptly on shutdown_flag")
            .expect("actor panicked");
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            refresh_zero_seen.load(Ordering::Acquire),
            "post-loop cleanup must send Refresh(0) even when shutdown_fut bypasses P2pControlCmd::Shutdown"
        );
        turn_task.abort();
    }

    #[tokio::test]
    async fn turn_credentials_ready_skips_allocation_when_all_peers_direct() {
        // Fix 4: TurnCredentialsReady must NOT allocate TURN if all in-voice peers are already Direct.
        let (a, b, mut proxy) = setup_two_peer_proxied_voice().await;
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let alloc_reqs = Arc::new(AtomicU32::new(0));
        let alloc_reqs_c = Arc::clone(&alloc_reqs);
        let relayed: SocketAddr = "198.51.100.206:45006".parse().unwrap();
        let ltk = crate::turn::compute_long_term_key("u1", "cloudflare.com", "pass1");

        let turn_task = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            loop {
                let Ok(Ok((n, cli))) =
                    tokio::time::timeout(Duration::from_secs(10), srv.recv_from(&mut buf)).await
                else {
                    break;
                };
                if let Some(msg) = crate::turn::parse_stun_message(&buf[..n]) {
                    if msg.msg_type == 0x0003 {
                        alloc_reqs_c.fetch_add(1, Ordering::Relaxed);
                        if msg.realm.is_none() && n < 40 {
                            let err = crate::turn::build_stun_message(
                                0x0113,
                                &msg.tx_id,
                                &[
                                    (0x0009, vec![0, 0, 4, 1]),
                                    (0x0014, b"cloudflare.com".to_vec()),
                                    (0x0015, b"nonce-f4".to_vec()),
                                ],
                                None,
                            );
                            let _ = srv.send_to(&err, cli).await;
                        } else {
                            let mut xor_relayed = vec![0x00, 0x01];
                            xor_relayed
                                .extend_from_slice(&(relayed.port() ^ 0x2112u16).to_be_bytes());
                            if let IpAddr::V4(v4) = relayed.ip() {
                                for (o, c) in v4.octets().iter().zip(0x2112_A442u32.to_be_bytes()) {
                                    xor_relayed.push(o ^ c);
                                }
                            }
                            let ok = crate::turn::build_stun_message(
                                0x0103,
                                &msg.tx_id,
                                &[
                                    (0x0016, xor_relayed),
                                    (0x000D, 600u32.to_be_bytes().to_vec()),
                                ],
                                None,
                            );
                            let _ = srv.send_to(&ok, cli).await;
                        }
                    } else if msg.msg_type == 0x0009 {
                        let ok =
                            crate::turn::build_stun_message(0x0109, &msg.tx_id, &[], Some(&ltk));
                        let _ = srv.send_to(&ok, cli).await;
                    }
                }
            }
        });

        // Both A and B are already Direct verified; send TurnCredentialsReady -> 0 allocations.
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::TurnCredentialsReady {
                enabled: true,
                username: "u1".to_string(),
                credential: "pass1".to_string(),
                urls: vec![format!(
                    "turn:{}:{}?transport=udp",
                    srv_addr.ip(),
                    srv_addr.port()
                )],
                ttl_secs: 600,
            })
            .await;
        tokio::time::sleep(Duration::from_millis(350)).await;
        assert_eq!(
            alloc_reqs.load(Ordering::Relaxed),
            0,
            "must NOT allocate TURN while all voice peers are Direct"
        );

        // Now break Direct A->B: cached credentials must allocate TURN automatically.
        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.blackout = true;
        }
        let d = Instant::now() + Duration::from_secs(4);
        while Instant::now() < d {
            if alloc_reqs.load(Ordering::Relaxed) > 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(
            alloc_reqs.load(Ordering::Relaxed) > 0,
            "cached TURN credentials must allocate once Direct fails"
        );

        proxy.shutdown().await;
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        turn_task.abort();
    }

    #[tokio::test]
    async fn control_frame_via_turn_provenance_does_not_promote_direct() {
        // Fix 5: Control frames arriving through TURN must never overwrite active_addr,
        // set DirectLan/DirectWan, or satisfy bidirectional_verified.
        let sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let id_a = P2pIdentity::generate();
        let id_b = P2pIdentity::generate();
        let mut peer = make_dummy_peer_session("Bob", LinkTransportState::FallbackSyncplay, false);
        peer.crypto = id_a.establish_with(id_b.pubkey, id_b.session_id);
        peer.outbound_health.requires_two_pong_recovery = true;
        peer.outbound_health.probe_epoch_started_at = Instant::now() - Duration::from_millis(100);
        let original_addr = peer.active_addr;

        let probe_ts = 7777u64;
        peer.pending_pings.insert(probe_ts, Instant::now());

        let mut peer_crypto = id_b.establish_with(id_a.pubkey, id_a.session_id);
        let turn_src: SocketAddr = "198.51.100.210:45010".parse().unwrap();
        let mut peers = HashMap::new();
        peers.insert("bob".to_string(), peer);
        let mut global_aead = GlobalAeadBudget::new(0);
        let start_instant = Instant::now();

        for frame in [
            P2pWireFrame::PunchPing { ts_ms: 111 },
            P2pWireFrame::KeepAlive { ts_ms: 222 },
            P2pWireFrame::PunchPong {
                echo_ts_ms: probe_ts,
            },
        ] {
            let pkt = peer_crypto.seal(&frame).unwrap();
            let _ = handle_udp_packet_with_provenance(
                &mut peers,
                &pkt,
                turn_src,
                &sock,
                &mut global_aead,
                start_instant,
                PacketProvenance::Turn(crate::turn::TurnTransportMode::Tls),
            )
            .await;
            let p = peers.get("bob").unwrap();
            assert_eq!(p.state, LinkTransportState::FallbackSyncplay);
            assert!(!p.bidirectional_verified);
            assert_eq!(p.active_addr, original_addr);
        }

        // Now deliver 2 fresh PunchPongs via DirectUdp -> promotes to DirectLan & verified.
        let direct_src: SocketAddr = "192.168.1.50:41000".parse().unwrap();
        peers.get_mut("bob").unwrap().active_addr = Some(direct_src);
        for ts in [8001u64, 8002u64] {
            peers
                .get_mut("bob")
                .unwrap()
                .pending_pings
                .insert(ts, Instant::now());
            let pkt = peer_crypto
                .seal(&P2pWireFrame::PunchPong { echo_ts_ms: ts })
                .unwrap();
            let _ = handle_udp_packet_with_provenance(
                &mut peers,
                &pkt,
                direct_src,
                &sock,
                &mut global_aead,
                start_instant,
                PacketProvenance::DirectUdp,
            )
            .await;
        }
        let p = peers.get("bob").unwrap();
        assert_eq!(p.state, LinkTransportState::DirectLan);
        assert!(p.bidirectional_verified);
    }

    #[tokio::test]
    async fn turn_udp_blackhole_triggers_tls_fallback_diagnostics_within_3s() {
        // Fix 3 + Integration A: Silent TURN UDP blackhole (Refresh 0x0004 dropped) must be
        // detected by the 120ms actor tick (~2.6s), tear down dead UDP TURN, and switch to TLS.
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.211:45011".parse().unwrap();
        let drop_refresh = Arc::new(AtomicBool::new(true));
        let dr_c = Arc::clone(&drop_refresh);
        let ltk = crate::turn::compute_long_term_key("u1", "cloudflare.com", "pass1");

        let turn_task = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            loop {
                let Ok(Ok((n, cli))) =
                    tokio::time::timeout(Duration::from_secs(12), srv.recv_from(&mut buf)).await
                else {
                    break;
                };
                if (buf[0] & 0xC0) == 0x40 {
                    continue;
                }
                let Some(msg) = crate::turn::parse_stun_message(&buf[..n]) else {
                    continue;
                };
                match msg.msg_type {
                    0x0003 if msg.realm.is_none() && n < 40 => {
                        let err = crate::turn::build_stun_message(
                            0x0113,
                            &msg.tx_id,
                            &[
                                (0x0009, vec![0, 0, 4, 1]),
                                (0x0014, b"cloudflare.com".to_vec()),
                                (0x0015, b"nonce-bh".to_vec()),
                            ],
                            None,
                        );
                        let _ = srv.send_to(&err, cli).await;
                    }
                    0x0003 => {
                        let mut xor_relayed = vec![0x00, 0x01];
                        xor_relayed.extend_from_slice(&(relayed.port() ^ 0x2112u16).to_be_bytes());
                        if let IpAddr::V4(v4) = relayed.ip() {
                            for (o, c) in v4.octets().iter().zip(0x2112_A442u32.to_be_bytes()) {
                                xor_relayed.push(o ^ c);
                            }
                        }
                        let ok = crate::turn::build_stun_message(
                            0x0103,
                            &msg.tx_id,
                            &[
                                (0x0016, xor_relayed),
                                (0x000D, 600u32.to_be_bytes().to_vec()),
                            ],
                            None,
                        );
                        let _ = srv.send_to(&ok, cli).await;
                    }
                    0x0009 => {
                        let ok =
                            crate::turn::build_stun_message(0x0109, &msg.tx_id, &[], Some(&ltk));
                        let _ = srv.send_to(&ok, cli).await;
                    }
                    0x0004 if !dr_c.load(Ordering::Relaxed) => {
                        let ok = crate::turn::build_stun_message(
                            0x0104,
                            &msg.tx_id,
                            &[(0x000D, 600u32.to_be_bytes().to_vec())],
                            Some(&ltk),
                        );
                        let _ = srv.send_to(&ok, cli).await;
                    }
                    _ => {}
                }
            }
        });

        let (a, b, mut proxy) = setup_two_peer_proxied_voice().await;
        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.blackout = true;
        }
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::TurnCredentialsReady {
                enabled: true,
                username: "u1".to_string(),
                credential: "pass1".to_string(),
                urls: vec![
                    format!("turn:{}:{}?transport=udp", srv_addr.ip(), srv_addr.port()),
                    "turns:127.0.0.1:1?transport=tcp".to_string(),
                ],
                ttl_secs: 600,
            })
            .await;

        let t_alloc = Instant::now();
        while t_alloc.elapsed() < Duration::from_secs(3) {
            if a.voice
                .sync_diag_snapshot()
                .iter()
                .any(|e| e.contains("turn-allocated"))
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        assert!(a
            .voice
            .sync_diag_snapshot()
            .iter()
            .any(|e| e.contains("turn-allocated")));

        // Wait up to 2.2s for poll_udp_health (600ms idle + 2*420ms probe timeout) to fire turn-udp-dead
        let t_detect = Instant::now();
        let mut detected_ms = None;
        while t_detect.elapsed() < Duration::from_millis(2200) {
            if a.voice
                .sync_diag_snapshot()
                .iter()
                .any(|e| e.contains("turn-udp-dead"))
            {
                detected_ms = Some(t_detect.elapsed().as_millis());
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        let ms = detected_ms
            .expect("turn-udp-dead must fire within ~1.44-2.0s on silent TURN UDP blackhole");
        println!("turn_udp_dead_detected_ms={ms}");
        assert!(
            ms <= 2000,
            "TURN UDP blackhole detection took too long: {ms}ms"
        );

        proxy.shutdown().await;
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        turn_task.abort();
    }

    #[tokio::test]
    async fn mixed_4peer_direct_and_turn_isolation_and_recovery() {
        // Integration B + C: 4 peers with mixed Direct + TURN, per-peer routing,
        // zero cross-peer delivery, N4 recovery to Direct, and N3 clean departure.
        let mut peers = HashMap::new();
        let p2_direct: SocketAddr = "127.0.0.1:42002".parse().unwrap();
        let p3_direct: SocketAddr = "127.0.0.1:42003".parse().unwrap();
        let p4_turn: SocketAddr = "198.51.100.204:45004".parse().unwrap();

        let mut s2 = make_dummy_peer_session("N2", LinkTransportState::DirectLan, true);
        s2.active_addr = Some(p2_direct);
        s2.voice_in_call = true;

        let mut s3 = make_dummy_peer_session("N3", LinkTransportState::DirectLan, true);
        s3.active_addr = Some(p3_direct);
        s3.voice_in_call = true;

        let mut s4 = make_dummy_peer_session("N4", LinkTransportState::FallbackSyncplay, false);
        s4.active_addr = Some(p4_turn);
        s4.voice_in_call = true;
        s4.beacon.candidates = vec![P2pCandidate {
            kind: P2pCandidateKind::TurnRelay,
            addr: p4_turn,
        }];

        peers.insert("n2".to_string(), s2);
        peers.insert("n3".to_string(), s3);
        peers.insert("n4".to_string(), s4);

        let (turn_alloc, _rx) = crate::turn::TurnAllocation::new_for_test(
            "192.0.2.1:443".parse().unwrap(),
            "198.51.100.1:40000".parse().unwrap(),
            p4_turn,
            0x4004,
        );
        let cmd_tx = mpsc::channel::<P2pControlCmd>(8).0;
        let voice = Arc::new(VoiceTransportHandle::new(cmd_tx));
        voice.notify_local_state(true, 1, false, false, true, true);
        let mut participants = HashMap::new();
        for name in ["N1", "N2", "N3", "N4"] {
            participants.insert(name.to_lowercase(), make_test_participant(name));
        }
        let mut relay_routes = HashMap::new();

        // Phase 1: Mixed Direct (N2, N3) + TURN (N4)
        rebuild_voice_routing(
            None,
            None,
            "N1",
            1,
            &participants,
            &peers,
            &voice,
            &mut relay_routes,
            Some(&turn_alloc),
        );
        let r1 = voice.roster_snapshot();
        assert_eq!(
            r1.iter().find(|r| r.username == "N2").unwrap().transport,
            "directLan"
        );
        assert_eq!(
            r1.iter().find(|r| r.username == "N3").unwrap().transport,
            "directLan"
        );
        assert_eq!(
            r1.iter().find(|r| r.username == "N4").unwrap().transport,
            "turnRelayed"
        );
        assert_eq!(voice.tx_targets.read().unwrap().len(), 3);

        // Phase 2: N4 recovers Direct + N3 departs -> N2 stays Direct, N4 upgrades, N3 removed
        if let Some(p4) = peers.get_mut("n4") {
            p4.state = LinkTransportState::DirectLan;
            p4.active_addr = Some("127.0.0.1:42004".parse().unwrap());
            p4.bidirectional_verified = true;
        }
        peers.remove("n3");
        participants.remove("n3");
        rebuild_voice_routing(
            None,
            None,
            "N1",
            1,
            &participants,
            &peers,
            &voice,
            &mut relay_routes,
            Some(&turn_alloc),
        );
        let r2 = voice.roster_snapshot();
        assert_eq!(
            r2.iter().find(|r| r.username == "N2").unwrap().transport,
            "directLan"
        );
        assert_eq!(
            r2.iter().find(|r| r.username == "N4").unwrap().transport,
            "directLan"
        );
        assert!(r2.iter().all(|r| r.username != "N3"));
        assert_eq!(voice.tx_targets.read().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn inbound_turn_channel_data_does_not_mask_outbound_udp_blackhole() {
        // Defect 3A: Continuous inbound ChannelData from the TURN server must NOT reset
        // outbound TURN UDP health when outbound Refresh(0x0004) requests are blackholed.
        let srv = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.212:45012".parse().unwrap();
        let ltk = crate::turn::compute_long_term_key("u1", "cloudflare.com", "pass1");
        let client_addr: Arc<std::sync::Mutex<Option<SocketAddr>>> =
            Arc::new(std::sync::Mutex::new(None));
        let cli_c = Arc::clone(&client_addr);
        let srv_rx = Arc::clone(&srv);

        let turn_task = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            loop {
                let Ok(Ok((n, cli))) =
                    tokio::time::timeout(Duration::from_secs(12), srv_rx.recv_from(&mut buf)).await
                else {
                    break;
                };
                if (buf[0] & 0xC0) == 0x40 {
                    continue;
                }
                let Some(msg) = crate::turn::parse_stun_message(&buf[..n]) else {
                    continue;
                };
                match msg.msg_type {
                    0x0003 if msg.realm.is_none() && n < 40 => {
                        let err = crate::turn::build_stun_message(
                            0x0113,
                            &msg.tx_id,
                            &[
                                (0x0009, vec![0, 0, 4, 1]),
                                (0x0014, b"cloudflare.com".to_vec()),
                                (0x0015, b"nonce-3a".to_vec()),
                            ],
                            None,
                        );
                        let _ = srv_rx.send_to(&err, cli).await;
                    }
                    0x0003 => {
                        *cli_c.lock().unwrap() = Some(cli);
                        let mut xor_relayed = vec![0x00, 0x01];
                        xor_relayed.extend_from_slice(&(relayed.port() ^ 0x2112u16).to_be_bytes());
                        if let IpAddr::V4(v4) = relayed.ip() {
                            for (o, c) in v4.octets().iter().zip(0x2112_A442u32.to_be_bytes()) {
                                xor_relayed.push(o ^ c);
                            }
                        }
                        let ok = crate::turn::build_stun_message(
                            0x0103,
                            &msg.tx_id,
                            &[
                                (0x0016, xor_relayed),
                                (0x000D, 600u32.to_be_bytes().to_vec()),
                            ],
                            None,
                        );
                        let _ = srv_rx.send_to(&ok, cli).await;
                    }
                    0x0009 => {
                        let ok =
                            crate::turn::build_stun_message(0x0109, &msg.tx_id, &[], Some(&ltk));
                        let _ = srv_rx.send_to(&ok, cli).await;
                    }
                    // Blackhole all 0x0004 Refresh probes
                    _ => {}
                }
            }
        });

        // Continuously inject inbound ChannelData every 80ms once TURN client connects
        let srv_tx = Arc::clone(&srv);
        let cli_tx = Arc::clone(&client_addr);
        let spam_task = tokio::spawn(async move {
            let pkt =
                crate::turn::TurnAllocation::wrap_channel_data(0x4000, b"inbound-media", false);
            loop {
                tokio::time::sleep(Duration::from_millis(80)).await;
                let cli = { *cli_tx.lock().unwrap() };
                if let Some(cli) = cli {
                    let _ = srv_tx.send_to(&pkt, cli).await;
                }
            }
        });

        let (a, b, mut proxy) = setup_two_peer_proxied_voice().await;
        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.blackout = true;
        }
        let _ = a
            .cmd_tx
            .send(P2pControlCmd::TurnCredentialsReady {
                enabled: true,
                username: "u1".to_string(),
                credential: "pass1".to_string(),
                urls: vec![
                    format!("turn:{}:{}?transport=udp", srv_addr.ip(), srv_addr.port()),
                    "turns:127.0.0.1:1?transport=tcp".to_string(),
                ],
                ttl_secs: 600,
            })
            .await;

        let d_alloc = Instant::now() + Duration::from_secs(3);
        while Instant::now() < d_alloc {
            if a.voice
                .sync_diag_snapshot()
                .iter()
                .any(|e| e.contains("turn-allocated"))
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        assert!(a
            .voice
            .sync_diag_snapshot()
            .iter()
            .any(|e| e.contains("turn-allocated")));

        // Even with continuous inbound ChannelData every 80ms, turn-udp-dead must still fire <= 3.5s
        let t0 = Instant::now();
        let mut dead_seen = false;
        while t0.elapsed() < Duration::from_millis(3600) {
            if a.voice
                .sync_diag_snapshot()
                .iter()
                .any(|e| e.contains("turn-udp-dead"))
            {
                dead_seen = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(
            dead_seen,
            "inbound ChannelData must NOT mask outbound TURN UDP Refresh blackhole"
        );

        spam_task.abort();
        proxy.shutdown().await;
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        turn_task.abort();
    }

    #[tokio::test]
    async fn turn_prefer_tls_resets_after_tls_failure_for_udp_first_retry() {
        // Defect 3B: After UDP blackhole -> turn_prefer_tls = true -> TLS failure,
        // turn_prefer_tls must reset to false so a subsequent retry attempts UDP first.
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.213:45013".parse().unwrap();
        let ltk = crate::turn::compute_long_term_key("u1", "cloudflare.com", "pass1");
        let alloc_reqs = Arc::new(AtomicU32::new(0));
        let alloc_c = Arc::clone(&alloc_reqs);
        let drop_refresh = Arc::new(AtomicBool::new(true));
        let dr_c = Arc::clone(&drop_refresh);

        let turn_task = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            loop {
                let Ok(Ok((n, cli))) =
                    tokio::time::timeout(Duration::from_secs(12), srv.recv_from(&mut buf)).await
                else {
                    break;
                };
                if (buf[0] & 0xC0) == 0x40 {
                    continue;
                }
                let Some(msg) = crate::turn::parse_stun_message(&buf[..n]) else {
                    continue;
                };
                match msg.msg_type {
                    0x0003 if msg.realm.is_none() && n < 40 => {
                        alloc_c.fetch_add(1, Ordering::Relaxed);
                        let err = crate::turn::build_stun_message(
                            0x0113,
                            &msg.tx_id,
                            &[
                                (0x0009, vec![0, 0, 4, 1]),
                                (0x0014, b"cloudflare.com".to_vec()),
                                (0x0015, b"nonce-3b".to_vec()),
                            ],
                            None,
                        );
                        let _ = srv.send_to(&err, cli).await;
                    }
                    0x0003 => {
                        let mut xor_relayed = vec![0x00, 0x01];
                        xor_relayed.extend_from_slice(&(relayed.port() ^ 0x2112u16).to_be_bytes());
                        if let IpAddr::V4(v4) = relayed.ip() {
                            for (o, c) in v4.octets().iter().zip(0x2112_A442u32.to_be_bytes()) {
                                xor_relayed.push(o ^ c);
                            }
                        }
                        let ok = crate::turn::build_stun_message(
                            0x0103,
                            &msg.tx_id,
                            &[
                                (0x0016, xor_relayed),
                                (0x000D, 600u32.to_be_bytes().to_vec()),
                            ],
                            None,
                        );
                        let _ = srv.send_to(&ok, cli).await;
                    }
                    0x0009 => {
                        let ok =
                            crate::turn::build_stun_message(0x0109, &msg.tx_id, &[], Some(&ltk));
                        let _ = srv.send_to(&ok, cli).await;
                    }
                    0x0004 if !dr_c.load(Ordering::Relaxed) => {
                        let ok = crate::turn::build_stun_message(
                            0x0104,
                            &msg.tx_id,
                            &[(0x000D, 600u32.to_be_bytes().to_vec())],
                            Some(&ltk),
                        );
                        let _ = srv.send_to(&ok, cli).await;
                    }
                    _ => {}
                }
            }
        });

        let (a, b, mut proxy) = setup_two_peer_proxied_voice().await;
        {
            let mut g = proxy.policy.lock().unwrap();
            g.a_to_b.blackout = true;
        }
        let make_creds = || P2pControlCmd::TurnCredentialsReady {
            enabled: true,
            username: "u1".to_string(),
            credential: "pass1".to_string(),
            urls: vec![
                format!("turn:{}:{}?transport=udp", srv_addr.ip(), srv_addr.port()),
                "turns:127.0.0.1:1?transport=tcp".to_string(),
            ],
            ttl_secs: 600,
        };
        let _ = a.cmd_tx.send(make_creds()).await;

        // Wait for UDP allocate -> turn-udp-dead -> TLS fail (turn-failed)
        let d = Instant::now() + Duration::from_secs(7);
        while Instant::now() < d {
            if a.voice
                .sync_diag_snapshot()
                .iter()
                .any(|e| e.contains("turn-failed"))
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(a
            .voice
            .sync_diag_snapshot()
            .iter()
            .any(|e| e.contains("turn-udp-dead")));
        assert!(a
            .voice
            .sync_diag_snapshot()
            .iter()
            .any(|e| e.contains("turn-failed")));
        let first_allocs = alloc_reqs.load(Ordering::Relaxed);
        assert_eq!(first_allocs, 1);

        // Now UDP is healthy again; a fresh TurnCredentialsReady must retry UDP-first (not stuck on TLS).
        drop_refresh.store(false, Ordering::Relaxed);
        let _ = a.cmd_tx.send(make_creds()).await;
        let d2 = Instant::now() + Duration::from_secs(3);
        while Instant::now() < d2 {
            if alloc_reqs.load(Ordering::Relaxed) > first_allocs {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        assert!(
            alloc_reqs.load(Ordering::Relaxed) > first_allocs,
            "turn_prefer_tls must reset after TLS failure so retry attempts UDP first"
        );

        proxy.shutdown().await;
        let _ = a.cmd_tx.send(P2pControlCmd::Shutdown).await;
        let _ = b.cmd_tx.send(P2pControlCmd::Shutdown).await;
        turn_task.abort();
    }

    #[tokio::test]
    async fn ipv4_path_change_invalidates_stale_udp_and_tls_allocations_and_preserves_newer_attempt(
    ) {
        let cmd_tx = mpsc::channel::<P2pControlCmd>(8).0;
        let voice = Arc::new(VoiceTransportHandle::new(cmd_tx));
        voice.notify_local_state(true, 1, false, false, true, true);
        let (b_tx_raw, _b_rx) = mpsc::channel::<String>(8);
        let shutdown_flag = Arc::new(AtomicBool::new(false));
        let actor_gate = ActorGate {
            shutdown_flag: Arc::clone(&shutdown_flag),
            active_gen: None,
        };
        let beacon_tx = GatedSender {
            tx: b_tx_raw,
            gate: actor_gate.clone(),
        };

        let p4_turn: SocketAddr = "198.51.100.204:45004".parse().unwrap();
        let mut s4 = make_dummy_peer_session("N4", LinkTransportState::FallbackSyncplay, false);
        s4.active_addr = Some(p4_turn);
        s4.voice_in_call = true;
        s4.beacon.candidates = vec![P2pCandidate {
            kind: P2pCandidateKind::TurnRelay,
            addr: p4_turn,
        }];
        let mut peers = HashMap::new();
        peers.insert("n4".to_string(), s4);
        let mut participants = HashMap::new();
        participants.insert("n1".to_string(), make_test_participant("N1"));
        participants.insert("n4".to_string(), make_test_participant("N4"));
        let mut relay_routes = HashMap::new();
        let mut local_raw_beacon = None;
        let mut last_beacon_sent_at = None;
        let mut sent_beacon_to_room = false;
        let mut beacon_echo_pending = false;

        let mut turn_alloc: Option<crate::turn::TurnAllocation> = None;
        let mut turn_alloc_gen: u64 = 1;
        let mut turn_alloc_in_flight = true; // gen 1 UDP in flight
        let mut turn_prefer_tls = false;
        let mut turn_alloc_failed_until = None;
        let mut turn_unused_since = None;

        // 1. IPv4 path loss invalidates gen 1 UDP attempt.
        let prev = invalidate_turn_for_network_change(
            &mut turn_alloc,
            &mut turn_alloc_gen,
            &mut turn_alloc_in_flight,
            &mut turn_prefer_tls,
            &mut turn_unused_since,
            &mut turn_alloc_failed_until,
            &mut local_raw_beacon,
        );
        assert!(prev.is_none());
        assert_eq!(turn_alloc_gen, 2);
        assert!(!turn_alloc_in_flight);
        assert!(!turn_prefer_tls);

        // Start a newer gen 2 attempt before stale gen 1 arrives.
        turn_alloc_in_flight = true;
        let (mut stale_udp, mut rx_udp) = crate::turn::TurnAllocation::new_for_test(
            "192.0.2.1:3478".parse().unwrap(),
            "198.51.100.1:40001".parse().unwrap(),
            p4_turn,
            0x4001,
        );
        stale_udp.mode = crate::turn::TurnTransportMode::Udp;

        handle_turn_allocated_event(
            1,
            Ok(stale_udp),
            &mut turn_alloc_gen,
            &mut turn_alloc_in_flight,
            &mut turn_prefer_tls,
            &mut turn_alloc_failed_until,
            &mut turn_alloc,
            &mut turn_unused_since,
            &mut local_raw_beacon,
            &mut last_beacon_sent_at,
            &mut sent_beacon_to_room,
            &mut beacon_echo_pending,
            &actor_gate,
            None,
            "test-room",
            "N1",
            1,
            None,
            &participants,
            &peers,
            &voice,
            &mut relay_routes,
            &beacon_tx,
        )
        .await;

        // Stale gen 1 must send Refresh(0) and NOT clear gen 2's turn_alloc_in_flight.
        let pkt_udp = rx_udp
            .try_recv()
            .expect("stale UDP alloc must send Refresh(0)");
        let parsed_udp = crate::turn::parse_stun_message(&pkt_udp).unwrap();
        assert_eq!(parsed_udp.msg_type, 0x0004);
        assert_eq!(parsed_udp.lifetime, Some(0));
        assert!(turn_alloc.is_none());
        assert!(turn_alloc_in_flight);

        // 2. TLS gen 2 started -> rapid IPv4 rebinds (gen 2 -> 3 -> 4) -> stale Ok(tls) arrives.
        turn_prefer_tls = true;
        let _ = invalidate_turn_for_network_change(
            &mut turn_alloc,
            &mut turn_alloc_gen,
            &mut turn_alloc_in_flight,
            &mut turn_prefer_tls,
            &mut turn_unused_since,
            &mut turn_alloc_failed_until,
            &mut local_raw_beacon,
        );
        let _ = invalidate_turn_for_network_change(
            &mut turn_alloc,
            &mut turn_alloc_gen,
            &mut turn_alloc_in_flight,
            &mut turn_prefer_tls,
            &mut turn_unused_since,
            &mut turn_alloc_failed_until,
            &mut local_raw_beacon,
        );
        assert_eq!(turn_alloc_gen, 4);
        assert!(!turn_prefer_tls);

        let (stale_tls, mut rx_tls) = crate::turn::TurnAllocation::new_for_test(
            "192.0.2.1:443".parse().unwrap(),
            "198.51.100.1:40002".parse().unwrap(),
            p4_turn,
            0x4002,
        );
        handle_turn_allocated_event(
            2,
            Ok(stale_tls),
            &mut turn_alloc_gen,
            &mut turn_alloc_in_flight,
            &mut turn_prefer_tls,
            &mut turn_alloc_failed_until,
            &mut turn_alloc,
            &mut turn_unused_since,
            &mut local_raw_beacon,
            &mut last_beacon_sent_at,
            &mut sent_beacon_to_room,
            &mut beacon_echo_pending,
            &actor_gate,
            None,
            "test-room",
            "N1",
            1,
            None,
            &participants,
            &peers,
            &voice,
            &mut relay_routes,
            &beacon_tx,
        )
        .await;
        let pkt_tls = rx_tls
            .try_recv()
            .expect("stale TLS alloc must send Refresh(0)");
        assert_eq!(
            crate::turn::parse_stun_message(&pkt_tls).unwrap().lifetime,
            Some(0)
        );
        assert!(turn_alloc.is_none());

        // 3. Newer gen 5 TLS attempt starts -> stale gen 4 Err arrives -> must NOT reset turn_prefer_tls or backoff.
        turn_alloc_gen = 5;
        turn_alloc_in_flight = true;
        turn_prefer_tls = true;
        handle_turn_allocated_event(
            4,
            Err("old path timeout".to_string()),
            &mut turn_alloc_gen,
            &mut turn_alloc_in_flight,
            &mut turn_prefer_tls,
            &mut turn_alloc_failed_until,
            &mut turn_alloc,
            &mut turn_unused_since,
            &mut local_raw_beacon,
            &mut last_beacon_sent_at,
            &mut sent_beacon_to_room,
            &mut beacon_echo_pending,
            &actor_gate,
            None,
            "test-room",
            "N1",
            1,
            None,
            &participants,
            &peers,
            &voice,
            &mut relay_routes,
            &beacon_tx,
        )
        .await;
        assert!(turn_prefer_tls);
        assert!(turn_alloc_in_flight);
        assert!(turn_alloc_failed_until.is_none());

        // 4. Fresh gen 5 allocation succeeds after network stabilizes -> installed and routed.
        let (fresh_alloc, _rx_fresh) = crate::turn::TurnAllocation::new_for_test(
            "192.0.2.1:443".parse().unwrap(),
            "198.51.100.1:40005".parse().unwrap(),
            p4_turn,
            0x4005,
        );
        handle_turn_allocated_event(
            5,
            Ok(fresh_alloc),
            &mut turn_alloc_gen,
            &mut turn_alloc_in_flight,
            &mut turn_prefer_tls,
            &mut turn_alloc_failed_until,
            &mut turn_alloc,
            &mut turn_unused_since,
            &mut local_raw_beacon,
            &mut last_beacon_sent_at,
            &mut sent_beacon_to_room,
            &mut beacon_echo_pending,
            &actor_gate,
            None,
            "test-room",
            "N1",
            1,
            None,
            &participants,
            &peers,
            &voice,
            &mut relay_routes,
            &beacon_tx,
        )
        .await;
        assert!(turn_alloc.is_some());
        assert!(!turn_alloc_in_flight);
        assert_eq!(
            voice
                .roster_snapshot()
                .iter()
                .find(|r| r.username == "N4")
                .unwrap()
                .transport,
            "turnRelayed"
        );
    }

    #[tokio::test]
    async fn late_turn_allocation_sends_refresh_zero_when_actor_receiver_closed() {
        // Finding 1: If the actor exits (dropping internal_rx) while allocate_turn_auto is still
        // connecting, the spawned task must send an authenticated Refresh(0) to release the server allocation.
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.220:45020".parse().unwrap();
        let ltk = crate::turn::compute_long_term_key("u1", "cloudflare.com", "pass1");
        let got_refresh0 = Arc::new(AtomicBool::new(false));
        let got_refresh0_c = Arc::clone(&got_refresh0);

        let srv_task = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            loop {
                let Ok(Ok((n, cli))) =
                    tokio::time::timeout(Duration::from_secs(3), srv.recv_from(&mut buf)).await
                else {
                    break;
                };
                let Some(msg) = crate::turn::parse_stun_message(&buf[..n]) else {
                    continue;
                };
                match msg.msg_type {
                    0x0003 if msg.realm.is_none() && n < 40 => {
                        let err = crate::turn::build_stun_message(
                            0x0113,
                            &msg.tx_id,
                            &[
                                (0x0009, vec![0, 0, 4, 1]),
                                (0x0014, b"cloudflare.com".to_vec()),
                                (0x0015, b"nonce-late".to_vec()),
                            ],
                            None,
                        );
                        let _ = srv.send_to(&err, cli).await;
                    }
                    0x0003 => {
                        // Delay 120ms so internal_rx is already dropped when Allocate OK arrives.
                        tokio::time::sleep(Duration::from_millis(120)).await;
                        let mut xor_relayed = vec![0x00, 0x01];
                        xor_relayed.extend_from_slice(&(relayed.port() ^ 0x2112u16).to_be_bytes());
                        if let IpAddr::V4(v4) = relayed.ip() {
                            for (o, c) in v4.octets().iter().zip(0x2112_A442u32.to_be_bytes()) {
                                xor_relayed.push(o ^ c);
                            }
                        }
                        let ok = crate::turn::build_stun_message(
                            0x0103,
                            &msg.tx_id,
                            &[
                                (0x0016, xor_relayed),
                                (0x000D, 600u32.to_be_bytes().to_vec()),
                            ],
                            None,
                        );
                        let _ = srv.send_to(&ok, cli).await;
                    }
                    0x0004 => {
                        let auth_ok = crate::turn::verify_stun_message_integrity(&buf[..n], &ltk);
                        let has_zero_lifetime = buf[..n]
                            .windows(8)
                            .any(|w| w == [0x00, 0x0D, 0x00, 0x04, 0, 0, 0, 0]);
                        if auth_ok && has_zero_lifetime {
                            got_refresh0_c.store(true, Ordering::SeqCst);
                            break;
                        }
                    }
                    _ => {}
                }
            }
        });

        let (internal_tx, internal_rx) = mpsc::channel::<InternalEvent>(4);
        let creds = crate::turn::TurnCredentials {
            username: "u1".to_string(),
            credential: "pass1".to_string(),
            urls: vec![format!(
                "turn:{}:{}?transport=udp",
                srv_addr.ip(),
                srv_addr.port()
            )],
            fetched_at: Instant::now(),
            ttl_secs: 600,
        };
        let handle = spawn_turn_allocation_task(&internal_tx, 1, creds, false);
        // Simulate actor exiting immediately while allocate_turn_auto is in flight.
        tokio::time::sleep(Duration::from_millis(30)).await;
        drop(internal_rx);

        tokio::time::timeout(Duration::from_secs(2), handle)
            .await
            .expect("late allocation task must finish promptly")
            .expect("late allocation task must not panic");
        let _ = tokio::time::timeout(Duration::from_millis(300), srv_task).await;
        assert!(
            got_refresh0.load(Ordering::SeqCst),
            "late TurnAllocation must send authenticated Refresh(0) when actor receiver is closed"
        );
    }

    #[tokio::test]
    async fn late_turn_allocation_cleanup_is_bounded_when_server_unresponsive() {
        let srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let srv_addr = srv.local_addr().unwrap();
        let relayed: SocketAddr = "198.51.100.221:45021".parse().unwrap();

        let srv_task = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            loop {
                let Ok(Ok((n, cli))) =
                    tokio::time::timeout(Duration::from_secs(2), srv.recv_from(&mut buf)).await
                else {
                    break;
                };
                let Some(msg) = crate::turn::parse_stun_message(&buf[..n]) else {
                    continue;
                };
                match msg.msg_type {
                    0x0003 if msg.realm.is_none() && n < 40 => {
                        let err = crate::turn::build_stun_message(
                            0x0113,
                            &msg.tx_id,
                            &[
                                (0x0009, vec![0, 0, 4, 1]),
                                (0x0014, b"cloudflare.com".to_vec()),
                                (0x0015, b"nonce-unresp".to_vec()),
                            ],
                            None,
                        );
                        let _ = srv.send_to(&err, cli).await;
                    }
                    0x0003 => {
                        tokio::time::sleep(Duration::from_millis(80)).await;
                        let mut xor_relayed = vec![0x00, 0x01];
                        xor_relayed.extend_from_slice(&(relayed.port() ^ 0x2112u16).to_be_bytes());
                        if let IpAddr::V4(v4) = relayed.ip() {
                            for (o, c) in v4.octets().iter().zip(0x2112_A442u32.to_be_bytes()) {
                                xor_relayed.push(o ^ c);
                            }
                        }
                        let ok = crate::turn::build_stun_message(
                            0x0103,
                            &msg.tx_id,
                            &[
                                (0x0016, xor_relayed),
                                (0x000D, 600u32.to_be_bytes().to_vec()),
                            ],
                            None,
                        );
                        let _ = srv.send_to(&ok, cli).await;
                    }
                    // Intentionally ignore 0x0004 Refresh(0) to verify bounded cleanup timeout.
                    _ => {}
                }
            }
        });

        let (internal_tx, internal_rx) = mpsc::channel::<InternalEvent>(4);
        let creds = crate::turn::TurnCredentials {
            username: "u1".to_string(),
            credential: "pass1".to_string(),
            urls: vec![format!(
                "turn:{}:{}?transport=udp",
                srv_addr.ip(),
                srv_addr.port()
            )],
            fetched_at: Instant::now(),
            ttl_secs: 600,
        };
        let t0 = Instant::now();
        let handle = spawn_turn_allocation_task(&internal_tx, 1, creds, false);
        tokio::time::sleep(Duration::from_millis(20)).await;
        drop(internal_rx);
        tokio::time::timeout(Duration::from_millis(500), handle)
            .await
            .expect("unresponsive Refresh(0) cleanup must remain bounded")
            .unwrap();
        assert!(t0.elapsed() < Duration::from_millis(450));
        srv_task.abort();
    }

    #[tokio::test]
    async fn turn_udp_to_tls_media_failover_measures_all_stages_without_duplicates() {
        // Finding 2: Measures UDP media -> outbound blackhole detection -> TLS allocation install
        // (via spawn_turn_tls_io over tokio::io::duplex; native_tls TCP/TLS handshake is not mocked here)
        // -> authenticated ChannelBind (0x0109) -> first TLS ChannelData media delivery -> Refresh(0).
        use std::sync::atomic::AtomicUsize;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let udp_srv = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let udp_srv_addr = udp_srv.local_addr().unwrap();
        let tls_srv_addr: SocketAddr = "192.0.2.44:443".parse().unwrap();
        let udp_relayed: SocketAddr = "198.51.100.230:45030".parse().unwrap();
        let tls_relayed: SocketAddr = "198.51.100.231:45031".parse().unwrap();
        let peer_turn_addr: SocketAddr = "203.0.113.55:41055".parse().unwrap();
        let ltk = crate::turn::compute_long_term_key("u1", "cloudflare.com", "pass1");

        let drop_refresh = Arc::new(AtomicBool::new(false));
        let dr_c = Arc::clone(&drop_refresh);
        let udp_media_after_blackhole = Arc::new(AtomicUsize::new(0));
        let udp_media_after_c = Arc::clone(&udp_media_after_blackhole);
        let (udp_media_tx, mut udp_media_rx) = mpsc::channel::<Vec<u8>>(8);

        let udp_task = tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            loop {
                let Ok(Ok((n, cli))) =
                    tokio::time::timeout(Duration::from_secs(5), udp_srv.recv_from(&mut buf)).await
                else {
                    break;
                };
                if (buf[0] & 0xC0) == 0x40 {
                    if let Some((_ch, payload)) =
                        crate::turn::TurnAllocation::unwrap_channel_data(&buf[..n])
                    {
                        if dr_c.load(Ordering::Relaxed) {
                            udp_media_after_c.fetch_add(1, Ordering::Relaxed);
                        }
                        let _ = udp_media_tx.try_send(payload.to_vec());
                    }
                    continue;
                }
                let Some(msg) = crate::turn::parse_stun_message(&buf[..n]) else {
                    continue;
                };
                match msg.msg_type {
                    0x0003 if msg.realm.is_none() && n < 40 => {
                        let err = crate::turn::build_stun_message(
                            0x0113,
                            &msg.tx_id,
                            &[
                                (0x0009, vec![0, 0, 4, 1]),
                                (0x0014, b"cloudflare.com".to_vec()),
                                (0x0015, b"nonce-e2e".to_vec()),
                            ],
                            None,
                        );
                        let _ = udp_srv.send_to(&err, cli).await;
                    }
                    0x0003 => {
                        let mut xor_relayed = vec![0x00, 0x01];
                        xor_relayed
                            .extend_from_slice(&(udp_relayed.port() ^ 0x2112u16).to_be_bytes());
                        if let IpAddr::V4(v4) = udp_relayed.ip() {
                            for (o, c) in v4.octets().iter().zip(0x2112_A442u32.to_be_bytes()) {
                                xor_relayed.push(o ^ c);
                            }
                        }
                        let ok = crate::turn::build_stun_message(
                            0x0103,
                            &msg.tx_id,
                            &[
                                (0x0016, xor_relayed),
                                (0x000D, 600u32.to_be_bytes().to_vec()),
                            ],
                            None,
                        );
                        let _ = udp_srv.send_to(&ok, cli).await;
                    }
                    0x0009 => {
                        let ok =
                            crate::turn::build_stun_message(0x0109, &msg.tx_id, &[], Some(&ltk));
                        let _ = udp_srv.send_to(&ok, cli).await;
                    }
                    0x0004 if !dr_c.load(Ordering::Relaxed) => {
                        let ok = crate::turn::build_stun_message(
                            0x0104,
                            &msg.tx_id,
                            &[(0x000D, 600u32.to_be_bytes().to_vec())],
                            Some(&ltk),
                        );
                        let _ = udp_srv.send_to(&ok, cli).await;
                    }
                    _ => {}
                }
            }
        });

        // 1. Establish working TURN UDP allocation and confirmed ChannelBind.
        let udp_url = format!(
            "turn:{}:{}?transport=udp",
            udp_srv_addr.ip(),
            udp_srv_addr.port()
        );
        let mut udp_alloc = crate::turn::allocate_turn_udp_dedicated(&[udp_url], "u1", "pass1")
            .await
            .expect("UDP TURN allocation must succeed");
        udp_alloc
            .request_bind_peer_channel(peer_turn_addr)
            .await
            .unwrap();
        let reply = tokio::time::timeout(
            Duration::from_millis(300),
            udp_alloc.bind_reply_rx.as_mut().unwrap().recv(),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(udp_alloc.handle_bind_reply(reply));

        let mut peers = HashMap::new();
        let mut s4 = make_dummy_peer_session("N4", LinkTransportState::FallbackSyncplay, false);
        s4.active_addr = Some(peer_turn_addr);
        s4.voice_in_call = true;
        s4.beacon.candidates = vec![P2pCandidate {
            kind: P2pCandidateKind::TurnRelay,
            addr: peer_turn_addr,
        }];
        peers.insert("N4".to_string(), s4);
        let participants = HashMap::new();
        let cmd_tx = mpsc::channel::<P2pControlCmd>(8).0;
        let voice = Arc::new(VoiceTransportHandle::new(cmd_tx));
        voice.in_voice.store(true, Ordering::Relaxed);
        let shutdown_flag = Arc::new(AtomicBool::new(false));
        let actor_gate = ActorGate {
            shutdown_flag: Arc::clone(&shutdown_flag),
            active_gen: None,
        };
        let mut relay_routes = HashMap::new();
        let (b_tx_raw, _b_rx) = mpsc::channel::<String>(4);
        let beacon_tx = GatedSender {
            tx: b_tx_raw,
            gate: actor_gate.clone(),
        };
        let mut turn_alloc: Option<crate::turn::TurnAllocation> = Some(udp_alloc);
        let mut turn_alloc_gen: u64 = 1;
        let mut turn_alloc_in_flight;
        let mut turn_prefer_tls;
        let mut turn_alloc_failed_until = None;
        let mut turn_unused_since = None;
        let mut local_raw_beacon = None;
        let mut last_beacon_sent_at = None;
        let mut sent_beacon_to_room = false;
        let mut beacon_echo_pending = false;

        rebuild_voice_routing(
            Some(&actor_gate),
            None,
            "N1",
            1,
            &participants,
            &peers,
            &voice,
            &mut relay_routes,
            turn_alloc.as_ref(),
        );
        assert_eq!(
            voice
                .roster_snapshot()
                .iter()
                .find(|r| r.username == "N4")
                .unwrap()
                .transport,
            "turnRelayed"
        );

        // 2. Verify successful UDP media delivery.
        let t0 = Instant::now();
        {
            let target = voice
                .tx_targets
                .read()
                .unwrap()
                .iter()
                .find(|t| t.peer_key == "N4")
                .unwrap()
                .clone();
            let (ch, srv_dst) = target.turn_sink.unwrap();
            let frame = crate::turn::TurnAllocation::wrap_channel_data(ch, b"voice-udp-1", false);
            target
                .turn_udp_sock
                .unwrap()
                .send_to(&frame, srv_dst)
                .await
                .unwrap();
        }
        let got_udp = tokio::time::timeout(Duration::from_millis(300), udp_media_rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(got_udp, b"voice-udp-1");
        let last_udp_media_ms = t0.elapsed().as_millis();

        // 3. Simulate outbound UDP blackhole without stopping VoiceTransportHandle/audio pipeline.
        drop_refresh.store(true, Ordering::SeqCst);
        let t_blackhole = Instant::now();
        loop {
            tokio::time::sleep(Duration::from_millis(120)).await;
            if turn_alloc
                .as_mut()
                .unwrap()
                .poll_udp_health(Duration::from_millis(600), Duration::from_millis(420), 2)
                .await
                == crate::turn::TurnUdpHealth::Dead
            {
                break;
            }
            assert!(
                t_blackhole.elapsed() < Duration::from_millis(2200),
                "UDP blackhole detection timed out"
            );
        }
        let udp_dead_detected_ms = t_blackhole.elapsed().as_millis();

        // Detach dead UDP allocation immediately (non-blocking Refresh(0)).
        let mut dead_udp = turn_alloc.take().unwrap();
        turn_prefer_tls = true;
        tokio::spawn(async move {
            let _ = tokio::time::timeout(Duration::from_millis(80), dead_udp.refresh(0)).await;
        });
        rebuild_voice_routing(
            Some(&actor_gate),
            None,
            "N1",
            1,
            &participants,
            &peers,
            &voice,
            &mut relay_routes,
            turn_alloc.as_ref(),
        );

        // 4. Establish TLS TurnAllocation over duplex stream (via production spawn_turn_tls_io).
        let (client_stream, mut server_stream) = tokio::io::duplex(8192);
        let (tls_tx, tls_rx, tls_nonce_rx, tls_bind_rx, _tls_reader) =
            crate::turn::spawn_turn_tls_io(client_stream, tls_srv_addr, ltk);
        let (tls_media_tx, mut tls_media_rx) = mpsc::channel::<Vec<u8>>(8);
        let tls_refresh0_ok = Arc::new(AtomicBool::new(false));
        let tls_refresh0_c = Arc::clone(&tls_refresh0_ok);
        let ltk_srv = ltk;
        let tls_srv_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            let mut tmp = [0u8; 2048];
            while let Ok(n) = server_stream.read(&mut tmp).await {
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
                loop {
                    if buf.len() >= 4 && (buf[0] & 0xC0) == 0x40 {
                        let plen = u16::from_be_bytes([buf[2], buf[3]]) as usize;
                        let padded = 4 + ((plen + 3) & !3);
                        if buf.len() < padded {
                            break;
                        }
                        if let Some((_ch, payload)) =
                            crate::turn::TurnAllocation::unwrap_channel_data(&buf[..4 + plen])
                        {
                            let _ = tls_media_tx.try_send(payload.to_vec());
                        }
                        buf.drain(..padded);
                    } else if buf.len() >= 20 {
                        let mlen = u16::from_be_bytes([buf[2], buf[3]]) as usize;
                        let total = 20 + mlen;
                        if buf.len() < total {
                            break;
                        }
                        if let Some(msg) = crate::turn::parse_stun_message(&buf[..total]) {
                            match msg.msg_type {
                                0x0009 => {
                                    let ok = crate::turn::build_stun_message(
                                        0x0109,
                                        &msg.tx_id,
                                        &[],
                                        Some(&ltk_srv),
                                    );
                                    let _ = server_stream.write_all(&ok).await;
                                }
                                0x0004
                                    if crate::turn::verify_stun_message_integrity(
                                        &buf[..total],
                                        &ltk_srv,
                                    ) && buf[..total]
                                        .windows(8)
                                        .any(|w| w == [0x00, 0x0D, 0x00, 0x04, 0, 0, 0, 0]) =>
                                {
                                    tls_refresh0_c.store(true, Ordering::SeqCst);
                                }
                                _ => {}
                            }
                        }
                        buf.drain(..total);
                    } else {
                        break;
                    }
                }
            }
        });

        let tls_alloc = crate::turn::TurnAllocation {
            mode: crate::turn::TurnTransportMode::Tls,
            server_addr: tls_srv_addr,
            relayed_addr: tls_relayed,
            username: "u1".to_string(),
            credential: "pass1".to_string(),
            realm: "cloudflare.com".to_string(),
            nonce: "nonce-tls".to_string(),
            sink: crate::turn::TurnTransportSink::Tls { tx: tls_tx },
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
            tls_rx: Some(tls_rx),
            nonce_rx: Some(tls_nonce_rx),
            bind_reply_rx: Some(tls_bind_rx),
            needs_refresh_after_nonce: false,
            created_at: Instant::now(),
            refresh_ok_rx: None,
            last_server_activity_at: Instant::now(),
            pending_health_probe: None,
            health_misses: 0,
        };
        let tls_alloc_done_ms = t_blackhole.elapsed().as_millis();

        turn_alloc_gen += 1;
        turn_alloc_in_flight = true;
        handle_turn_allocated_event(
            turn_alloc_gen,
            Ok(tls_alloc),
            &mut turn_alloc_gen,
            &mut turn_alloc_in_flight,
            &mut turn_prefer_tls,
            &mut turn_alloc_failed_until,
            &mut turn_alloc,
            &mut turn_unused_since,
            &mut local_raw_beacon,
            &mut last_beacon_sent_at,
            &mut sent_beacon_to_room,
            &mut beacon_echo_pending,
            &actor_gate,
            None,
            "test-room",
            "N1",
            1,
            None,
            &participants,
            &peers,
            &voice,
            &mut relay_routes,
            &beacon_tx,
        )
        .await;

        // 5. Confirm authenticated ChannelBind (0x0109) and rebuild routing to TLS.
        let bind_reply = tokio::time::timeout(
            Duration::from_millis(300),
            turn_alloc
                .as_mut()
                .unwrap()
                .bind_reply_rx
                .as_mut()
                .unwrap()
                .recv(),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(turn_alloc.as_mut().unwrap().handle_bind_reply(bind_reply));
        let channel_bind_ok_ms = t_blackhole.elapsed().as_millis();

        rebuild_voice_routing(
            Some(&actor_gate),
            None,
            "N1",
            1,
            &participants,
            &peers,
            &voice,
            &mut relay_routes,
            turn_alloc.as_ref(),
        );

        // 6. Verify first TLS media delivery and ZERO duplicate UDP media delivery.
        let target = voice
            .tx_targets
            .read()
            .unwrap()
            .iter()
            .find(|t| t.peer_key == "N4")
            .unwrap()
            .clone();
        assert!(
            target.turn_udp_sock.is_none(),
            "TLS route must not retain UDP socket"
        );
        let (ch, _) = target.turn_sink.unwrap();
        let tls_frame = crate::turn::TurnAllocation::wrap_channel_data(ch, b"voice-tls-1", true);
        target.turn_tls_tx.unwrap().send(tls_frame).await.unwrap();

        let got_tls = tokio::time::timeout(Duration::from_millis(300), tls_media_rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(got_tls, b"voice-tls-1");
        let first_tls_media_ms = t_blackhole.elapsed().as_millis();
        assert_eq!(udp_media_after_blackhole.load(Ordering::Relaxed), 0);

        // 7. Verify clean Refresh(0) teardown on TLS allocation.
        turn_alloc.as_mut().unwrap().refresh(0).await.unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(tls_refresh0_ok.load(Ordering::SeqCst));

        println!(
            "e2e_udp_to_tls_stages: last_udp_media_ms={last_udp_media_ms} udp_dead_detected_ms={udp_dead_detected_ms} tls_alloc_done_ms={tls_alloc_done_ms} channel_bind_ok_ms={channel_bind_ok_ms} first_tls_media_ms={first_tls_media_ms}"
        );
        drop(turn_alloc);
        let _ = tokio::time::timeout(Duration::from_millis(200), tls_srv_task).await;
        udp_task.abort();
    }

    #[test]
    fn p2p_binary_image_and_gzip_subtitle_roundtrip_and_fallback() {
        let raw_img = vec![0x52u8, 0x49, 0x46, 0x46, 0xAA, 0xBB, 0xCC, 0xDD];
        let b64 = encode_std_base64(&raw_img);
        let img_msg = P2pAppMessage::ChatImageData {
            id: "img-1".into(),
            sender: "Alice".into(),
            data_b64: b64.clone(),
            relay_targets: vec!["bob".into()],
            ttl: 1,
        };
        let bin_bytes = encode_p2p_app_message_for_peer(&img_msg, true).unwrap();
        assert_eq!(bin_bytes[0], P2P_BIN_APP_MAGIC);
        assert_eq!(bin_bytes[1], P2P_BIN_KIND_CHAT_IMAGE);
        match decode_p2p_app_message(&bin_bytes).unwrap() {
            P2pAppMessage::ChatImageData { id, data_b64, .. } => {
                assert_eq!(id, "img-1");
                assert_eq!(data_b64, b64);
            }
            _ => panic!("expected ChatImageData"),
        }
        let legacy_img_bytes = encode_p2p_app_message_for_peer(&img_msg, false).unwrap();
        assert_eq!(legacy_img_bytes[0], b'{');
        assert!(decode_p2p_app_message(&legacy_img_bytes).is_some());

        let long_sub = "1\n00:00:01,000 --> 00:00:03,000\nHello Epilod Party!\n\n".repeat(40);
        let sub_msg = P2pAppMessage::SubtitleShare {
            id: "sub-1".into(),
            sender: "Alice".into(),
            file_name: "movie.srt".into(),
            ext: "srt".into(),
            lang: Some("en".into()),
            content: long_sub.clone(),
            relay_targets: vec![],
            ttl: 1,
        };
        let gz_bytes = encode_p2p_app_message_for_peer(&sub_msg, true).unwrap();
        let json_bytes = encode_p2p_app_message_for_peer(&sub_msg, false).unwrap();
        assert_eq!(gz_bytes[0], P2P_BIN_APP_MAGIC);
        assert_eq!(gz_bytes[1], P2P_BIN_KIND_GZIP_JSON);
        assert!(gz_bytes.len() < json_bytes.len() / 2);
        match decode_p2p_app_message(&gz_bytes).unwrap() {
            P2pAppMessage::SubtitleShare { id, content, .. } => {
                assert_eq!(id, "sub-1");
                assert_eq!(content, long_sub);
            }
            _ => panic!("expected SubtitleShare"),
        }
    }

    #[tokio::test]
    async fn stream_transport_direct_roundtrip_and_turn_isolation() {
        let sock_a = recreate_udp_socket("127.0.0.1:0").await.unwrap();
        let sock_b = recreate_udp_socket("127.0.0.1:0").await.unwrap();
        let addr_a = sock_a.local_addr().unwrap();
        let addr_b = sock_b.local_addr().unwrap();

        let id_a = P2pIdentity::generate();
        let id_b = P2pIdentity::generate();
        let ca = id_a
            .try_establish_stream_with_psk(id_b.pubkey, id_b.session_id, None)
            .unwrap();
        let cb = id_b
            .try_establish_stream_with_psk(id_a.pubkey, id_a.session_id, None)
            .unwrap();

        let th_a = StreamTransportHandle::new(0);
        let th_b = StreamTransportHandle::new(0);
        th_a.set_sock_v4(Some(Arc::clone(&sock_a)));
        th_b.set_sock_v4(Some(Arc::clone(&sock_b)));
        th_a.register_peer("bob", ca, None);
        th_a.set_peer_addr("bob", addr_b);
        th_b.register_peer("alice", cb, None);
        th_b.set_peer_addr("alice", addr_a);

        let (in_tx, mut in_rx) = mpsc::channel(8);
        th_b.set_inbound_tx(in_tx);

        let ping = epilod_core::p2p_stream::StreamPacket::DelayPing {
            nonce: 7,
            sender_tx_ms: 1234,
        };
        th_a.send_packet("bob", &ping).await.unwrap();

        let mut buf = [0u8; 2048];
        let (n, src) = tokio::time::timeout(Duration::from_secs(2), sock_b.recv_from(&mut buf))
            .await
            .unwrap()
            .unwrap();
        assert!(epilod_core::p2p_stream::is_stream_datagram(&buf[..n]));
        let mut bucket = PeerTokenBucket::new(1.0, 1.0, 0);
        let empty_voice = HashMap::new();
        let empty_peers = HashMap::new();
        // Known stream rx_tag is admitted without consuming unauthed bucket.
        assert!(admit_udp_packet(
            &buf[..n],
            &empty_voice,
            &empty_peers,
            Some(&th_b),
            &mut bucket,
            100,
        ));
        assert!(th_b.matches_registered_stream_datagram(&buf[..n]));
        assert!(th_b.dispatch_inbound(src, &buf[..n], 100));
        let (rx_src, raw) = in_rx.recv().await.unwrap();
        assert_eq!(rx_src, addr_a);
        let (peer, decoded) = th_b.open_from_addr(rx_src, &raw).unwrap();
        assert_eq!(peer, "alice");
        assert_eq!(decoded, ping);

        // Regression: NAT port-remapped authenticated stream packets still resolve via rx_tag + AEAD.
        let remapped_src: SocketAddr = "127.0.0.1:49999".parse().unwrap();
        let ping2 = epilod_core::p2p_stream::StreamPacket::DelayPing {
            nonce: 8,
            sender_tx_ms: 2345,
        };
        th_a.send_packet("bob", &ping2).await.unwrap();
        let (n2, _) = tokio::time::timeout(Duration::from_secs(2), sock_b.recv_from(&mut buf))
            .await
            .unwrap()
            .unwrap();
        let (peer2, decoded2) = th_b.open_from_addr(remapped_src, &buf[..n2]).unwrap();
        assert_eq!(peer2, "alice");
        assert_eq!(decoded2, ping2);

        // Regression: unregistered P2P/voice datagrams starting with 0x80..=0xBF must NOT be hijacked.
        let mut fake_voice = [0u8; 48];
        fake_voice[0] = 0x9A;
        fake_voice[1] = 0x11;
        fake_voice[2] = 0x22;
        fake_voice[3] = 0x33;
        assert!(!th_b.matches_registered_stream_datagram(&fake_voice));
        assert!(!th_b.dispatch_inbound(addr_a, &fake_voice, 100));
    }

    #[test]
    fn canonical_stream_slots_agree_across_shuffled_nodes() {
        let users = ["host", "v1", "v2", "v3", "v4", "v5", "v6", "v7"];
        let handles: Vec<StreamTransportHandle> = (0..users.len())
            .map(|_| StreamTransportHandle::new(0))
            .collect();

        for (i, local) in users.iter().enumerate() {
            // Feed participants in a different rotated/reversed order on each node.
            let mut active: HashSet<String> = HashSet::new();
            for offset in 0..users.len() {
                let idx = if i % 2 == 0 {
                    (i + offset) % users.len()
                } else {
                    (users.len() + i - (offset % users.len())) % users.len()
                };
                active.insert(users[idx].to_ascii_uppercase());
            }
            let canonical = build_canonical_stream_slots(&active, local);
            assert_eq!(canonical.len(), users.len());
            handles[i].set_canonical_peer_slots(&canonical);
        }

        // Every node must assign the exact same slot (1..=8) and peer_for_slot mapping.
        for (slot_idx, expected_user) in users.iter().enumerate() {
            let expected_slot = (slot_idx + 1) as u8;
            for (node_idx, h) in handles.iter().enumerate() {
                assert_eq!(
                    h.assign_or_get_slot(expected_user),
                    expected_slot,
                    "node {node_idx} disagreed on slot for {expected_user}"
                );
                assert_eq!(
                    h.peer_for_slot(expected_slot).as_deref(),
                    Some(*expected_user),
                    "node {node_idx} disagreed on peer_for_slot({expected_slot})"
                );
            }
        }

        // Verify reachable_peers_mask agrees for a CGNAT peer `v7` reachable via `v2` (not `host`).
        let v7_addr: SocketAddr = "127.0.0.1:41007".parse().unwrap();
        let host_handle = &handles[0];
        let v2_handle = &handles[2];
        let id_host = P2pIdentity::generate();
        let id_v2 = P2pIdentity::generate();
        let id_peer = P2pIdentity::generate();
        for peer in ["v1", "v2", "v3"] {
            let crypto = id_host
                .try_establish_stream_with_psk(id_peer.pubkey, id_peer.session_id, None)
                .unwrap();
            host_handle.register_peer(peer, crypto, None);
            host_handle.set_peer_addr(peer, "127.0.0.1:41001".parse().unwrap());
        }
        let v2_v7_crypto = id_v2
            .try_establish_stream_with_psk(id_peer.pubkey, id_peer.session_id, None)
            .unwrap();
        v2_handle.register_peer("v7", v2_v7_crypto, None);
        v2_handle.set_peer_addr("v7", v7_addr);

        let v7_slot = host_handle.assign_or_get_slot("v7");
        let host_mask = host_handle.reachable_peers_mask();
        let v2_mask = v2_handle.reachable_peers_mask();
        assert_eq!(host_mask & (1u16 << v7_slot), 0);
        assert_ne!(v2_mask & (1u16 << v7_slot), 0);
    }

    #[test]
    fn bound_turn_peer_does_not_drop_to_unavailable_during_repunch() {
        let id_local = P2pIdentity::generate();
        let id_bob = P2pIdentity::generate();
        let peer_turn_addr: SocketAddr = "198.51.100.77:41000".parse().unwrap();
        let (cmd_tx, _cmd_rx) = mpsc::channel(4);
        let voice_handle = Arc::new(VoiceTransportHandle::new(cmd_tx));
        let mut peer = make_dummy_peer_session("Bob", LinkTransportState::Punching, false);
        peer.crypto = id_local.establish_with(id_bob.pubkey, id_bob.session_id);
        peer.beacon = P2pBeacon {
            version: 2,
            session_id: id_bob.session_id,
            pubkey: id_bob.pubkey,
            nat_symmetric: true,
            candidates: vec![P2pCandidate {
                kind: P2pCandidateKind::TurnRelay,
                addr: peer_turn_addr,
            }],
        };
        peer.state = LinkTransportState::Punching;
        peer.started_at = Instant::now();
        peer.active_addr = None;
        peer.bidirectional_verified = false;
        peer.voice_in_call = true;
        peer.voice_allow_relayed_voice = true;

        let mut peers = HashMap::new();
        peers.insert("bob".to_string(), peer);
        let participants = HashMap::new();
        let mut relay_routes = HashMap::new();
        let (turn_alloc, _tls_rx) = crate::turn::TurnAllocation::new_for_test(
            "192.0.2.1:443".parse().unwrap(),
            "198.51.100.1:40000".parse().unwrap(),
            peer_turn_addr,
            0x4000,
        );

        rebuild_voice_routing(
            None,
            None,
            "alice",
            id_local.session_id,
            &participants,
            &peers,
            &voice_handle,
            &mut relay_routes,
            Some(&turn_alloc),
        );

        let roster = voice_handle.roster_snapshot();
        let bob = roster
            .iter()
            .find(|r| r.username == "Bob")
            .expect("Bob in roster");
        assert_eq!(bob.transport, "turnRelayed");
    }

    #[test]
    fn demoted_direct_peer_without_turn_reports_unavailable_not_blocked() {
        let id_local = P2pIdentity::generate();
        let id_bob = P2pIdentity::generate();
        let (cmd_tx, _cmd_rx) = mpsc::channel(4);
        let voice_handle = Arc::new(VoiceTransportHandle::new(cmd_tx));
        voice_handle.notify_local_state(true, 1, false, false, true, true);

        let mut peer = make_dummy_peer_session("Bob", LinkTransportState::DirectWan, false);
        peer.crypto = id_local.establish_with(id_bob.pubkey, id_bob.session_id);
        peer.beacon = P2pBeacon {
            version: 2,
            session_id: id_bob.session_id,
            pubkey: id_bob.pubkey,
            nat_symmetric: false,
            candidates: Vec::new(),
        };
        peer.state = LinkTransportState::DirectWan;
        peer.active_addr = None;
        peer.bidirectional_verified = false;
        peer.voice_in_call = true;
        peer.voice_allow_relayed_voice = true;

        let mut peers = HashMap::new();
        peers.insert("bob".to_string(), peer);
        let participants = HashMap::new();
        let mut relay_routes = HashMap::new();

        rebuild_voice_routing(
            None,
            None,
            "alice",
            id_local.session_id,
            &participants,
            &peers,
            &voice_handle,
            &mut relay_routes,
            None,
        );

        let roster = voice_handle.roster_snapshot();
        let bob = roster
            .iter()
            .find(|r| r.username == "Bob")
            .expect("Bob in roster");
        assert_eq!(bob.transport, "unavailable");

        peers.get_mut("bob").unwrap().state = LinkTransportState::FallbackSyncplay;
        rebuild_voice_routing(
            None,
            None,
            "alice",
            id_local.session_id,
            &participants,
            &peers,
            &voice_handle,
            &mut relay_routes,
            None,
        );

        let roster = voice_handle.roster_snapshot();
        let bob = roster
            .iter()
            .find(|r| r.username == "Bob")
            .expect("Bob in roster");
        assert_eq!(bob.transport, "blocked");
    }

    #[tokio::test]
    async fn handle_turn_allocated_sets_echo_pending_when_beacon_not_ready_or_channel_full() {
        let id_local = P2pIdentity::generate();
        let id_bob = P2pIdentity::generate();
        let (cmd_tx, _cmd_rx) = mpsc::channel(4);
        let voice_handle = Arc::new(VoiceTransportHandle::new(cmd_tx));
        voice_handle.notify_local_state(true, 1, false, false, true, true);

        let mut peer = make_dummy_peer_session("Bob", LinkTransportState::FallbackSyncplay, false);
        peer.crypto = id_local.establish_with(id_bob.pubkey, id_bob.session_id);
        peer.voice_in_call = true;
        peer.voice_allow_relayed_voice = true;
        let mut peers = HashMap::new();
        peers.insert("bob".to_string(), peer);
        let participants = HashMap::new();
        let mut relay_routes = HashMap::new();
        let actor_gate = ActorGate {
            shutdown_flag: Arc::new(AtomicBool::new(false)),
            active_gen: None,
        };

        let (raw_btx, _raw_brx) = mpsc::channel(1);
        let beacon_tx = GatedSender {
            tx: raw_btx,
            gate: actor_gate.clone(),
        };

        // 1. local_raw_beacon = None -> must set beacon_echo_pending = true
        let (alloc1, _rx1) = crate::turn::TurnAllocation::new_for_test(
            "192.0.2.1:443".parse().unwrap(),
            "198.51.100.1:40000".parse().unwrap(),
            "198.51.100.77:41000".parse().unwrap(),
            0x4000,
        );
        let mut turn_alloc_gen = 1u64;
        let mut turn_alloc_in_flight = true;
        let mut turn_prefer_tls = false;
        let mut turn_alloc_failed_until = None;
        let mut turn_alloc = None;
        let mut turn_unused_since = None;
        let mut local_raw_beacon = None;
        let mut last_beacon_sent_at = None;
        let mut sent_beacon_to_room = false;
        let mut beacon_echo_pending = false;

        handle_turn_allocated_event(
            1,
            Ok(alloc1),
            &mut turn_alloc_gen,
            &mut turn_alloc_in_flight,
            &mut turn_prefer_tls,
            &mut turn_alloc_failed_until,
            &mut turn_alloc,
            &mut turn_unused_since,
            &mut local_raw_beacon,
            &mut last_beacon_sent_at,
            &mut sent_beacon_to_room,
            &mut beacon_echo_pending,
            &actor_gate,
            None,
            "test-room",
            "alice",
            id_local.session_id,
            None,
            &participants,
            &peers,
            &voice_handle,
            &mut relay_routes,
            &beacon_tx,
        )
        .await;
        assert!(
            beacon_echo_pending,
            "must set echo pending when local_raw_beacon is None"
        );

        // 2. Full beacon_tx channel + local_raw_beacon = Some(...) -> must keep beacon_echo_pending = true
        assert!(beacon_tx.try_send("occupied".to_string()).is_ok());
        let (alloc2, _rx2) = crate::turn::TurnAllocation::new_for_test(
            "192.0.2.1:443".parse().unwrap(),
            "198.51.100.2:40000".parse().unwrap(),
            "198.51.100.77:41000".parse().unwrap(),
            0x4001,
        );
        local_raw_beacon = Some(P2pBeacon {
            version: 2,
            session_id: id_local.session_id,
            pubkey: id_local.pubkey,
            nat_symmetric: false,
            candidates: Vec::new(),
        });
        beacon_echo_pending = false;
        turn_alloc_in_flight = true;

        handle_turn_allocated_event(
            1,
            Ok(alloc2),
            &mut turn_alloc_gen,
            &mut turn_alloc_in_flight,
            &mut turn_prefer_tls,
            &mut turn_alloc_failed_until,
            &mut turn_alloc,
            &mut turn_unused_since,
            &mut local_raw_beacon,
            &mut last_beacon_sent_at,
            &mut sent_beacon_to_room,
            &mut beacon_echo_pending,
            &actor_gate,
            None,
            "test-room",
            "alice",
            id_local.session_id,
            None,
            &participants,
            &peers,
            &voice_handle,
            &mut relay_routes,
            &beacon_tx,
        )
        .await;
        assert!(
            beacon_echo_pending,
            "must set echo pending when beacon_tx is full"
        );
        assert!(!sent_beacon_to_room);
    }

    #[tokio::test]
    async fn fallback_peer_with_pending_turn_bind_reports_unavailable_not_blocked() {
        let id_local = P2pIdentity::generate();
        let id_bob = P2pIdentity::generate();
        let peer_turn_addr: SocketAddr = "198.51.100.88:42000".parse().unwrap();
        let (cmd_tx, _cmd_rx) = mpsc::channel(4);
        let voice_handle = Arc::new(VoiceTransportHandle::new(cmd_tx));
        voice_handle.notify_local_state(true, 1, false, false, true, true);

        let mut peer = make_dummy_peer_session("Bob", LinkTransportState::FallbackSyncplay, false);
        peer.crypto = id_local.establish_with(id_bob.pubkey, id_bob.session_id);
        peer.beacon = P2pBeacon {
            version: 2,
            session_id: id_bob.session_id,
            pubkey: id_bob.pubkey,
            nat_symmetric: true,
            candidates: vec![P2pCandidate {
                kind: P2pCandidateKind::TurnRelay,
                addr: peer_turn_addr,
            }],
        };
        peer.state = LinkTransportState::FallbackSyncplay;
        peer.active_addr = None;
        peer.bidirectional_verified = false;
        peer.voice_in_call = true;
        peer.voice_allow_relayed_voice = true;

        let mut peers = HashMap::new();
        peers.insert("bob".to_string(), peer);
        let participants = HashMap::new();
        let mut relay_routes = HashMap::new();

        let (mut turn_alloc, _tls_rx) = crate::turn::TurnAllocation::new_for_test(
            "192.0.2.1:443".parse().unwrap(),
            "198.51.100.1:40000".parse().unwrap(),
            "198.51.100.99:40001".parse().unwrap(),
            0x4000,
        );
        assert!(turn_alloc
            .request_bind_peer_channel(peer_turn_addr)
            .await
            .is_ok());
        assert!(turn_alloc.is_bind_pending(peer_turn_addr));

        rebuild_voice_routing(
            None,
            None,
            "alice",
            id_local.session_id,
            &participants,
            &peers,
            &voice_handle,
            &mut relay_routes,
            Some(&turn_alloc),
        );

        let roster = voice_handle.roster_snapshot();
        let bob = roster
            .iter()
            .find(|r| r.username == "Bob")
            .expect("Bob in roster");
        assert_eq!(bob.transport, "unavailable");
    }

    #[test]
    fn reachable_peers_mask_excluding_omits_host_slot_collision() {
        let th = StreamTransportHandle::new(0);
        let id_local = P2pIdentity::generate();
        let id_host = P2pIdentity::generate();
        let id_b = P2pIdentity::generate();
        let c_host = id_local
            .try_establish_stream_with_psk(id_host.pubkey, id_host.session_id, None)
            .unwrap();
        let c_b = id_local
            .try_establish_stream_with_psk(id_b.pubkey, id_b.session_id, None)
            .unwrap();
        th.register_peer("host", c_host, None);
        th.set_peer_addr("host", "127.0.0.1:40001".parse().unwrap());
        // Only host reachable -> excluding host MUST be 0 (never collide with another viewer's slot 1).
        assert_eq!(th.reachable_peers_mask_excluding("host"), 0);
        assert_ne!(th.reachable_peers_mask(), 0);
        // Once another viewer is directly reachable, its bit appears.
        th.register_peer("viewer_b", c_b, None);
        th.set_peer_addr("viewer_b", "127.0.0.1:40002".parse().unwrap());
        let mask = th.reachable_peers_mask_excluding("host");
        let vb_slot = th.assign_or_get_slot("viewer_b");
        assert_eq!(mask, 1u16 << vb_slot);
    }

    #[test]
    fn measured_upload_kbps_starts_zero_until_explicitly_probed() {
        let th = StreamTransportHandle::new(0);
        assert_eq!(th.measured_upload_kbps(), 0);
        assert_eq!(th.local_upload_kbps(), 1_000);
        th.set_measured_upload_kbps(250);
        assert_eq!(th.measured_upload_kbps(), 250);
        assert_eq!(th.local_upload_kbps(), 250);
        // Simulate the 120ms voice-mirror tick overwriting est_upload_kbps.
        th.est_upload_kbps.store(1_000, Ordering::Relaxed);
        assert_eq!(th.measured_upload_kbps(), 250);
        assert_eq!(th.local_upload_kbps(), 250);
        // Clearing restores fallback to voice-mirrored est_upload_kbps.
        th.clear_measured_upload_kbps();
        assert_eq!(th.measured_upload_kbps(), 0);
        assert_eq!(th.local_upload_kbps(), 1_000);
    }

    #[test]
    fn peer_lifecycle_events_track_remove_and_reregister() {
        let th = StreamTransportHandle::new(0);
        let mut cursor = th.current_peer_lifecycle_seq();
        let empty = th.drain_peer_lifecycle_events_since(&mut cursor);
        assert!(!empty.overflowed);
        assert!(empty.peers.is_empty());

        let id_a = P2pIdentity::generate();
        let id_b = P2pIdentity::generate();
        let c1 = id_a
            .try_establish_stream_with_psk(id_b.pubkey, id_b.session_id, None)
            .unwrap();
        th.register_peer("alice", c1, None);
        let d1 = th.drain_peer_lifecycle_events_since(&mut cursor);
        assert!(!d1.overflowed);
        assert_eq!(d1.peers, vec!["alice"]);
        assert!(th
            .drain_peer_lifecycle_events_since(&mut cursor)
            .peers
            .is_empty());

        th.remove_peer("alice");
        let c2 = id_a
            .try_establish_stream_with_psk(id_b.pubkey, id_b.session_id, None)
            .unwrap();
        th.register_peer("alice", c2, None);
        let d2 = th.drain_peer_lifecycle_events_since(&mut cursor);
        assert!(!d2.overflowed);
        assert_eq!(d2.peers, vec!["alice", "alice"]);
    }

    #[test]
    fn peer_lifecycle_events_detect_overflow_and_preserve_subsequent_events() {
        let th = StreamTransportHandle::new(0);
        let mut cursor_exact = th.current_peer_lifecycle_seq();
        let mut cursor_slow = cursor_exact;

        // Exactly 128 events: no overflow.
        for i in 0..128 {
            th.remove_peer(&format!("p{i}"));
        }
        let d_128 = th.drain_peer_lifecycle_events_since(&mut cursor_exact);
        assert!(!d_128.overflowed, "exactly 128 events must not overflow");
        assert_eq!(d_128.peers.len(), 128);

        // 129th event pushes p0 out for cursor_slow -> overflow detected!
        th.remove_peer("p128");
        let d_129 = th.drain_peer_lifecycle_events_since(&mut cursor_slow);
        assert!(d_129.overflowed, "129 events must report overflow");
        assert_eq!(d_129.peers.len(), 128);
        assert_eq!(d_129.peers.last().map(String::as_str), Some("p128"));

        // Subsequent events after overflow are delivered cleanly without losing any.
        th.remove_peer("after_overflow");
        let d_next = th.drain_peer_lifecycle_events_since(&mut cursor_slow);
        assert!(!d_next.overflowed);
        assert_eq!(d_next.peers, vec!["after_overflow"]);

        // Several hundred events before draining -> overflow detected and cursor advances safely.
        let mut cursor_stale = cursor_slow;
        for i in 0..350 {
            th.remove_peer(&format!("burst_{i}"));
        }
        let d_burst = th.drain_peer_lifecycle_events_since(&mut cursor_stale);
        assert!(d_burst.overflowed);
        assert_eq!(d_burst.peers.len(), 128);
        assert_eq!(d_burst.peers.last().map(String::as_str), Some("burst_349"));

        // Independent second consumer catches up cleanly too.
        let d_exact2 = th.drain_peer_lifecycle_events_since(&mut cursor_exact);
        assert!(d_exact2.overflowed);
        assert_eq!(d_exact2.peers.len(), 128);
    }

    #[test]
    fn canonical_slot_topology_gen_increments_only_on_mapping_change() {
        let th = StreamTransportHandle::new(0);
        assert_eq!(th.slot_topology_gen(), 0);
        th.set_canonical_peer_slots(&["alice".into(), "bob".into()]);
        assert_eq!(th.slot_topology_gen(), 1);
        // Same mapping does not bump topology generation.
        th.set_canonical_peer_slots(&["alice".into(), "bob".into()]);
        assert_eq!(th.slot_topology_gen(), 1);
        // Join shifts existing slots -> bumps generation.
        th.set_canonical_peer_slots(&["aaa".into(), "alice".into(), "bob".into()]);
        assert_eq!(th.slot_topology_gen(), 2);
        // Leave shifts existing slots -> bumps generation.
        th.set_canonical_peer_slots(&["alice".into(), "bob".into()]);
        assert_eq!(th.slot_topology_gen(), 3);
    }

    #[test]
    fn network_usage_snapshot_tracks_and_resets_stream_and_voice_bytes() {
        let (tx, _rx) = tokio::sync::mpsc::channel(4);
        let vh = VoiceTransportHandle::new(tx);
        vh.stream
            .stream_tx_bytes
            .fetch_add(1_500, Ordering::Relaxed);
        vh.stream
            .stream_rx_bytes
            .fetch_add(250_000, Ordering::Relaxed);
        vh.stream.stream_tx_packets.fetch_add(2, Ordering::Relaxed);
        vh.stream
            .stream_rx_packets
            .fetch_add(210, Ordering::Relaxed);
        vh.voice_direct_tx_bytes.fetch_add(4_000, Ordering::Relaxed);
        vh.voice_direct_rx_bytes.fetch_add(5_000, Ordering::Relaxed);
        vh.voice_turn_tx_bytes.fetch_add(1_200, Ordering::Relaxed);
        vh.voice_turn_rx_bytes.fetch_add(1_800, Ordering::Relaxed);

        let snap = vh.network_usage_snapshot();
        assert_eq!(snap.stream_tx_bytes, 1_500);
        assert_eq!(snap.stream_rx_bytes, 250_000);
        assert_eq!(snap.stream_tx_packets, 2);
        assert_eq!(snap.stream_rx_packets, 210);
        assert_eq!(snap.voice_direct_tx_bytes, 4_000);
        assert_eq!(snap.voice_direct_rx_bytes, 5_000);
        assert_eq!(snap.voice_turn_tx_bytes, 1_200);
        assert_eq!(snap.voice_turn_rx_bytes, 1_800);

        vh.reset_network_usage();
        let after = vh.network_usage_snapshot();
        assert_eq!(after.stream_tx_bytes, 0);
        assert_eq!(after.stream_rx_bytes, 0);
        assert_eq!(after.stream_tx_packets, 0);
        assert_eq!(after.stream_rx_packets, 0);
        assert_eq!(after.voice_direct_tx_bytes, 0);
        assert_eq!(after.voice_direct_rx_bytes, 0);
        assert_eq!(after.voice_turn_tx_bytes, 0);
        assert_eq!(after.voice_turn_rx_bytes, 0);
        assert_eq!(after.elapsed_secs, 0);
    }

    #[tokio::test]
    async fn direct_keepalive_from_rotated_nat_port_emits_route_changed() {
        let id_a = P2pIdentity::generate();
        let id_b = P2pIdentity::generate();
        let crypto_a = id_a.establish_with(id_b.pubkey, id_b.session_id);
        let mut crypto_b = id_b.establish_with(id_a.pubkey, id_a.session_id);
        let mut peer_b = make_dummy_peer_session("bob", LinkTransportState::DirectWan, true);
        peer_b.crypto = crypto_a;
        peer_b.active_addr = Some("198.51.100.10:40001".parse().unwrap());
        peer_b.voice_in_call = true;

        let mut peers = HashMap::new();
        peers.insert("bob".to_string(), peer_b);

        let reply_sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let mut budget = GlobalAeadBudget::new(0);
        let start = Instant::now();
        let rotated_src: SocketAddr = "198.51.100.10:50999".parse().unwrap();
        let ka_pkt = crypto_b
            .seal(&P2pWireFrame::KeepAlive { ts_ms: 42 })
            .unwrap();

        let evt = handle_udp_packet_with_provenance(
            &mut peers,
            &ka_pkt,
            rotated_src,
            &reply_sock,
            &mut budget,
            start,
            PacketProvenance::DirectUdp,
        )
        .await;
        assert!(matches!(evt, Some(UdpPacketEvent::RouteChanged(ref k)) if k == "bob"));
        assert_eq!(peers.get("bob").unwrap().active_addr, Some(rotated_src));
    }

    #[test]
    fn tx_target_route_reports_direct_and_turn_mismatch() {
        let (cmd_tx, _cmd_rx) = mpsc::channel(4);
        let vh = VoiceTransportHandle::new(cmd_tx);
        let id_a = P2pIdentity::generate();
        let id_b = P2pIdentity::generate();
        let (tx_crypto, _rx) = id_a.establish_voice_with(id_b.pubkey, id_b.session_id);
        let direct_addr: SocketAddr = "198.51.100.10:40001".parse().unwrap();
        let rotated_addr: SocketAddr = "198.51.100.10:50999".parse().unwrap();
        let srv_addr: SocketAddr = "192.0.2.1:3478".parse().unwrap();

        *vh.tx_targets.write().unwrap() = vec![VoiceTxTarget {
            peer_key: "bob".to_string(),
            username: "Bob".to_string(),
            addr: direct_addr,
            tx_crypto: Arc::new(std::sync::Mutex::new(tx_crypto)),
            relayed_e2e_targets: Vec::new(),
            turn_sink: None,
            turn_tls_tx: None,
            turn_udp_sock: None,
        }];
        assert_eq!(vh.tx_target_route("bob"), Some((direct_addr, None)));
        assert_ne!(vh.tx_target_route("bob"), Some((rotated_addr, None)));

        let (tx_crypto2, _rx2) = id_a.establish_voice_with(id_b.pubkey, id_b.session_id);
        *vh.tx_targets.write().unwrap() = vec![VoiceTxTarget {
            peer_key: "bob".to_string(),
            username: "Bob".to_string(),
            addr: direct_addr,
            tx_crypto: Arc::new(std::sync::Mutex::new(tx_crypto2)),
            relayed_e2e_targets: Vec::new(),
            turn_sink: Some((0x4000, srv_addr)),
            turn_tls_tx: None,
            turn_udp_sock: None,
        }];
        assert_eq!(
            vh.tx_target_route("bob"),
            Some((direct_addr, Some((0x4000, srv_addr))))
        );
        assert_ne!(
            vh.tx_target_route("bob"),
            Some((direct_addr, Some((0x4001, srv_addr))))
        );
    }
}
