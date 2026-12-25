//! Hardened local loopback HTTP/1.1 Virtual VOD HLS server and bounded RAM ring buffer
//! for Epilod Live P2P Swarm Streaming.
//!
//! Security properties:
//! - Binds strictly to `127.0.0.1:0` (never triggers Windows Firewall prompt).
//! - Requires a per-session 256-bit `X-Epilod-Token` header verified in constant time.
//! - Rejects any request carrying an `Origin` header (`403`, blocks DNS-rebinding browser reads).
//! - Rejects mismatched `Host` headers (`403`) and non-`GET`/`HEAD` methods (`405`).
//! - Caps request headers at `8 KiB` with a `5s` read timeout.
//! - Never returns `503` while the stream session is active (long-polls up to 90s on `Notify`).
//! - Immediately returns `410 Gone` for `seg_idx < epoch_start_seg` or stale epochs.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Mutex, Notify, RwLock};
use tokio::task::JoinHandle;

pub const MAX_VIEWER_RAM_BYTES: usize = 120 * 1024 * 1024;
pub const MAX_HTTP_HEADER_BYTES: usize = 8 * 1024;
pub const HTTP_HEADER_READ_TIMEOUT: Duration = Duration::from_secs(5);
pub const SEGMENT_LONG_POLL_TIMEOUT: Duration = Duration::from_secs(90);
pub const INIT_LONG_POLL_TIMEOUT: Duration = Duration::from_secs(30);
const BACK_BUFFER_SEGMENTS: u32 = 40; // ~2 minutes at 3s segments

#[derive(Debug, Clone)]
pub struct ViewerSessionMeta {
    pub session_id: String,
    pub epoch: u16,
    pub epoch_start_seg: u32,
    pub seg_duration_secs: f64,
    pub seg_durations_override: Option<Vec<f64>>,
    pub total_segments: u32,
    pub is_vod: bool,
}

#[derive(Debug)]
pub struct StreamViewerBuffer {
    pub session_id: String,
    pub epoch: u16,
    pub epoch_start_seg: u32,
    pub seg_duration_secs: f64,
    pub seg_durations_override: Option<Vec<f64>>,
    pub total_segments: u32,
    pub is_vod: bool,
    pub eof_reached: bool,
    pub playhead_secs: f64,
    pub init_mp4: Option<Arc<[u8]>>,
    pub segments: BTreeMap<u32, Arc<[u8]>>,
    pub total_bytes: usize,
    pub in_flight_bytes: usize,
}

impl StreamViewerBuffer {
    pub fn new(meta: ViewerSessionMeta) -> Self {
        Self {
            session_id: meta.session_id,
            epoch: meta.epoch,
            epoch_start_seg: meta.epoch_start_seg,
            seg_duration_secs: if meta.seg_duration_secs > 0.0 {
                meta.seg_duration_secs
            } else {
                3.0
            },
            seg_durations_override: meta.seg_durations_override,
            total_segments: meta.total_segments,
            is_vod: meta.is_vod,
            eof_reached: false,
            playhead_secs: meta.epoch_start_seg as f64 * meta.seg_duration_secs.max(0.1),
            init_mp4: None,
            segments: BTreeMap::new(),
            total_bytes: 0,
            in_flight_bytes: 0,
        }
    }

    pub fn seg_duration_at(&self, idx: u32) -> f64 {
        if let Some(ref list) = self.seg_durations_override {
            if let Some(&d) = list.get(idx as usize) {
                if d.is_finite() && d > 0.0 {
                    return d;
                }
            }
        }
        self.seg_duration_secs
    }

    pub fn max_seg_duration(&self) -> f64 {
        if let Some(ref list) = self.seg_durations_override {
            let max_d = list.iter().copied().fold(self.seg_duration_secs, f64::max);
            if max_d.is_finite() && max_d > 0.0 {
                return max_d;
            }
        }
        self.seg_duration_secs
    }

    pub fn seg_idx_for_time(&self, secs: f64) -> u32 {
        if !secs.is_finite() || secs <= 0.0 {
            return 0;
        }
        if let Some(ref list) = self.seg_durations_override {
            let mut acc = 0.0;
            for (i, &d) in list.iter().enumerate() {
                if secs < acc + d {
                    return i as u32;
                }
                acc += d;
            }
            return list.len().saturating_sub(1) as u32;
        }
        (secs / self.seg_duration_secs).floor().max(0.0) as u32
    }

    pub fn epoch_start_secs(&self) -> f64 {
        if let Some(ref list) = self.seg_durations_override {
            return list
                .iter()
                .take(self.epoch_start_seg as usize)
                .copied()
                .sum();
        }
        self.epoch_start_seg as f64 * self.seg_duration_secs
    }

    pub fn set_init(&mut self, data: Vec<u8>) {
        if let Some(prev) = self.init_mp4.take() {
            self.total_bytes = self.total_bytes.saturating_sub(prev.len());
        }
        let arc: Arc<[u8]> = Arc::from(data);
        self.total_bytes = self.total_bytes.saturating_add(arc.len());
        self.init_mp4 = Some(arc);
        self.evict_if_needed();
    }

    pub fn insert_segment(&mut self, seg_idx: u32, data: Vec<u8>) {
        if seg_idx < self.epoch_start_seg {
            return;
        }
        if let Some(prev) = self.segments.remove(&seg_idx) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.len());
        }
        let arc: Arc<[u8]> = Arc::from(data);
        self.total_bytes = self.total_bytes.saturating_add(arc.len());
        self.segments.insert(seg_idx, arc);
        if seg_idx.saturating_add(1) > self.total_segments {
            self.total_segments = seg_idx.saturating_add(1);
        }
        self.evict_if_needed();
    }

    pub fn set_in_flight_bytes(&mut self, bytes: usize) {
        self.in_flight_bytes = bytes;
        self.evict_if_needed();
    }

    pub fn evict_if_needed(&mut self) {
        let playhead_seg = self.seg_idx_for_time(self.playhead_secs);
        let back_floor = playhead_seg.saturating_sub(BACK_BUFFER_SEGMENTS);
        while self.total_bytes.saturating_add(self.in_flight_bytes) > MAX_VIEWER_RAM_BYTES {
            let candidate = self
                .segments
                .keys()
                .next()
                .copied()
                .filter(|&k| k < back_floor)
                .or_else(|| {
                    // If still over cap, evict oldest segment behind playhead first
                    self.segments
                        .keys()
                        .next()
                        .copied()
                        .filter(|&k| k < playhead_seg)
                });
            let Some(evict_idx) = candidate else {
                break;
            };
            if let Some(removed) = self.segments.remove(&evict_idx) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.len());
            }
        }
    }

    pub fn buffered_ahead_ms(&self, playhead_secs: f64) -> u64 {
        let start_idx = self.seg_idx_for_time(playhead_secs);
        let mut secs = 0.0;
        let mut idx = start_idx;
        while self.segments.contains_key(&idx) {
            secs += self.seg_duration_at(idx);
            idx = idx.saturating_add(1);
        }
        (secs * 1000.0).round().max(0.0) as u64
    }

    pub fn is_buffered(&self, target_secs: f64) -> bool {
        let idx = self.seg_idx_for_time(target_secs);
        self.segments.contains_key(&idx)
    }

    /// Updates `seg_duration_secs` (used when remux host reports exact duration).
    pub fn set_default_seg_duration(&mut self, secs: f64) {
        if secs.is_finite() && secs >= 0.5 && secs <= 10.0 {
            self.seg_duration_secs = secs;
        }
    }

    pub fn get_segment_bytes(&self, seg_idx: u32) -> Option<Arc<[u8]>> {
        self.segments.get(&seg_idx).cloned()
    }

    pub fn have_seg_bitmap(&self, base_seg: u32) -> u64 {
        let mut bm = 0u64;
        for &idx in self.segments.keys() {
            if idx >= base_seg && idx - base_seg < 64 {
                bm |= 1u64 << (idx - base_seg);
            }
        }
        bm
    }

    pub fn begin_new_epoch(&mut self, epoch: u16, epoch_start_seg: u32) {
        self.epoch = epoch;
        self.epoch_start_seg = epoch_start_seg;
        self.eof_reached = false;
        self.segments.clear();
        self.init_mp4 = None;
        self.total_bytes = 0;
        self.in_flight_bytes = 0;
        self.playhead_secs = if let Some(ref list) = self.seg_durations_override {
            list.iter().take(epoch_start_seg as usize).copied().sum()
        } else {
            epoch_start_seg as f64 * self.seg_duration_secs
        };
    }

    /// Generates an RFC 8216 compliant HLS v7 playlist (`fMP4` + `#EXT-X-MAP`).
    pub fn build_hls_playlist(&self) -> String {
        let target_dur = self.max_seg_duration().ceil().max(1.0) as u32;
        let mut out = String::with_capacity(self.total_segments as usize * 42 + 256);
        out.push_str("#EXTM3U\n");
        out.push_str("#EXT-X-VERSION:7\n");
        out.push_str(&format!("#EXT-X-TARGETDURATION:{target_dur}\n"));
        out.push_str("#EXT-X-MEDIA-SEQUENCE:0\n");
        if self.is_vod {
            out.push_str("#EXT-X-PLAYLIST-TYPE:VOD\n");
        }
        out.push_str(&format!("#EXT-X-MAP:URI=\"/{}/init.mp4\"\n", self.epoch));
        let count = if self.is_vod {
            self.total_segments
        } else {
            self.segments
                .keys()
                .next_back()
                .map(|k| k.saturating_add(1))
                .unwrap_or(self.total_segments)
        };
        for idx in 0..count {
            let dur = self.seg_duration_at(idx);
            out.push_str(&format!("#EXTINF:{dur:.6},\n"));
            out.push_str(&format!("/{}/seg_{idx:05}.m4s\n", self.epoch));
        }
        if self.is_vod || self.eof_reached {
            out.push_str("#EXT-X-ENDLIST\n");
        }
        out
    }
}

struct ActiveViewerServer {
    port: u16,
    token: String,
    buffer: Arc<RwLock<StreamViewerBuffer>>,
    notify: Arc<Notify>,
    cancel_tx: watch::Sender<u64>,
    accept_task: JoinHandle<()>,
}

#[derive(Debug, Default)]
struct ViewerSwarmCounters {
    active_mirrors: u32,
    direct_peers: u32,
    relayed_peers: u32,
}

pub struct StreamViewerController {
    inner: Mutex<Option<ActiveViewerServer>>,
    transport: std::sync::RwLock<Option<Arc<crate::p2p::StreamTransportHandle>>>,
    p2p_task: Mutex<Option<JoinHandle<()>>>,
    data_mode: Arc<std::sync::RwLock<epilod_core::p2p_stream::SwarmDataMode>>,
    has_local_file: Arc<std::sync::atomic::AtomicBool>,
    is_p2p_viewer: Arc<std::sync::atomic::AtomicBool>,
    live_playhead_bits: Arc<std::sync::atomic::AtomicU64>,
    audio_only_mode: Arc<std::sync::atomic::AtomicBool>,
    active_host_peer: Arc<std::sync::RwLock<Option<String>>>,
    active_session_id: Arc<std::sync::RwLock<Option<[u8; 16]>>>,
    counters: Arc<std::sync::Mutex<ViewerSwarmCounters>>,
}

impl Default for StreamViewerController {
    fn default() -> Self {
        Self::new()
    }
}

fn decode_hex_16(hex: &str) -> [u8; 16] {
    let mut out = [0u8; 16];
    let bytes = hex.as_bytes();
    for (i, dst) in out.iter_mut().enumerate() {
        if i * 2 + 1 < bytes.len() {
            if let Ok(s) = std::str::from_utf8(&bytes[i * 2..i * 2 + 2]) {
                if let Ok(v) = u8::from_str_radix(s, 16) {
                    *dst = v;
                }
            }
        }
    }
    out
}

impl StreamViewerController {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            transport: std::sync::RwLock::new(None),
            p2p_task: Mutex::new(None),
            data_mode: Arc::new(std::sync::RwLock::new(
                epilod_core::p2p_stream::SwarmDataMode::Balanced,
            )),
            has_local_file: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            is_p2p_viewer: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            live_playhead_bits: Arc::new(std::sync::atomic::AtomicU64::new(0.0f64.to_bits())),
            audio_only_mode: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            active_host_peer: Arc::new(std::sync::RwLock::new(None)),
            active_session_id: Arc::new(std::sync::RwLock::new(None)),
            counters: Arc::new(std::sync::Mutex::new(ViewerSwarmCounters::default())),
        }
    }

    pub fn is_p2p_viewer(&self) -> bool {
        self.is_p2p_viewer
            .load(std::sync::atomic::Ordering::Acquire)
    }

    pub fn set_playhead_secs_sync(&self, secs: f64) {
        if secs.is_finite() && secs >= 0.0 {
            self.live_playhead_bits
                .store(secs.to_bits(), std::sync::atomic::Ordering::Relaxed);
        }
    }

    pub async fn set_audio_only_mode(&self, enabled: bool) -> Result<(), String> {
        self.audio_only_mode
            .store(enabled, std::sync::atomic::Ordering::Release);
        let maybe_transport = self
            .transport
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let maybe_host = self
            .active_host_peer
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let maybe_sid = *self
            .active_session_id
            .read()
            .unwrap_or_else(|e| e.into_inner());
        if let (Some(t), Some(host), Some(session_id)) = (maybe_transport, maybe_host, maybe_sid) {
            let _ = t
                .send_packet(
                    &host,
                    &epilod_core::p2p_stream::StreamPacket::AudioOnlyRequest {
                        session_id,
                        enabled,
                    },
                )
                .await;
        }
        Ok(())
    }

    pub fn attach_transport(&self, transport: Arc<crate::p2p::StreamTransportHandle>) {
        *self.transport.write().unwrap_or_else(|e| e.into_inner()) = Some(transport);
    }

    pub fn set_data_mode(&self, mode: epilod_core::p2p_stream::SwarmDataMode) {
        *self.data_mode.write().unwrap_or_else(|e| e.into_inner()) = mode;
    }

    pub fn set_has_local_file(&self, has: bool) {
        self.has_local_file
            .store(has, std::sync::atomic::Ordering::Relaxed);
    }

    pub async fn swarm_stats_snapshot(&self) -> crate::stream_host::StreamSwarmStatsDto {
        let (active_mirrors, relayed_peers, direct_peers) = {
            let c = self.counters.lock().unwrap_or_else(|e| e.into_inner());
            (c.active_mirrors, c.relayed_peers, c.direct_peers)
        };
        let est_kbps = self
            .transport
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map(|t| t.local_upload_kbps() as u32)
            .unwrap_or(0);
        let dm = *self.data_mode.read().unwrap_or_else(|e| e.into_inner());
        let (epoch, epoch_start_secs, buffered_ahead_ms) = match self.session_snapshot().await {
            Some((_, ep, _, ep_start, ahead)) => (ep, ep_start, ahead),
            None => (0, 0.0, 0),
        };
        crate::stream_host::StreamSwarmStatsDto {
            role: "viewer".to_string(),
            active_mirrors,
            relayed_peers,
            direct_peers,
            upload_multiplier: 0.0,
            est_upload_kbps: est_kbps,
            data_mode: dm.as_wire().to_string(),
            buffered_ahead_ms,
            epoch,
            epoch_start_secs,
        }
    }

    pub async fn has_init(&self) -> bool {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => b.read().await.init_mp4.is_some(),
            None => false,
        }
    }

    pub async fn epoch_start_seg(&self) -> u32 {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => b.read().await.epoch_start_seg,
            None => 0,
        }
    }

    pub async fn buffered_segment_count(&self) -> usize {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => b.read().await.segments.len(),
            None => 0,
        }
    }

    pub async fn get_buffered_segment(&self, seg_idx: u32) -> Option<Arc<[u8]>> {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        }?;
        let out = buf.read().await.get_segment_bytes(seg_idx);
        out
    }

    pub async fn get_have_bitmap(&self, base_seg: u32) -> u64 {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => b.read().await.have_seg_bitmap(base_seg),
            None => 0,
        }
    }

    pub async fn start_p2p_viewer(
        self: &Arc<Self>,
        session_id: String,
        host_username: String,
        duration_secs: Option<f64>,
        seg_duration_ms: Option<u32>,
        app_handle: Option<tauri::AppHandle>,
    ) -> Result<(u16, String, String), String> {
        let seg_dur = seg_duration_ms
            .map(|ms| (ms as f64 / 1000.0).clamp(0.5, 10.0))
            .unwrap_or(3.003);
        let (total_segments, is_vod) = match duration_secs {
            Some(dur) if dur.is_finite() && dur > 0.0 => {
                ((dur / seg_dur).ceil().max(1.0) as u32, true)
            }
            _ => (1, false),
        };
        let (port, token) = self
            .start_session(ViewerSessionMeta {
                session_id: session_id.clone(),
                epoch: 1,
                epoch_start_seg: 0,
                seg_duration_secs: seg_dur,
                seg_durations_override: None,
                total_segments,
                is_vod,
            })
            .await?;

        let maybe_transport = self
            .transport
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let host_lower_save = host_username.trim().to_ascii_lowercase();
        let sid_bytes_save = decode_hex_16(&session_id);
        *self
            .active_host_peer
            .write()
            .unwrap_or_else(|e| e.into_inner()) = Some(host_lower_save.clone());
        *self
            .active_session_id
            .write()
            .unwrap_or_else(|e| e.into_inner()) = Some(sid_bytes_save);
        self.audio_only_mode
            .store(false, std::sync::atomic::Ordering::Release);
        self.is_p2p_viewer
            .store(true, std::sync::atomic::Ordering::Release);
        self.live_playhead_bits
            .store(0.0f64.to_bits(), std::sync::atomic::Ordering::Relaxed);
        if let Some(t) = maybe_transport {
            let (in_tx, mut in_rx) =
                tokio::sync::mpsc::channel::<(std::net::SocketAddr, Vec<u8>)>(512);
            t.set_inbound_tx(in_tx);
            let me = Arc::clone(self);
            let host_lower = host_lower_save;
            let sid_str = session_id.clone();
            let sid_bytes = sid_bytes_save;
            let data_mode = Arc::clone(&self.data_mode);
            let has_local = Arc::clone(&self.has_local_file);
            let audio_only_mode = Arc::clone(&self.audio_only_mode);
            let counters = Arc::clone(&self.counters);
            let task = tokio::spawn(async move {
                use epilod_core::p2p_stream::{
                    check_nat_dead_end, AssembleResult, FailoverCandidate, FailoverCoordinator,
                    InitSegmentAssembler, PerPeerLedbatPacer, StreamPacket, StreamSegmentAssembler,
                    SwarmDataMode, SwarmScheduler, STREAM_BLOCK_PAYLOAD_BYTES,
                    STREAM_TRACK_AUDIO_ONLY,
                };
                let wire_room = t
                    .wire_room
                    .read()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                let host_pk = t.peer_ed25519_key(&host_lower);
                let mut init_asm = InitSegmentAssembler::new(sid_bytes);
                let mut seg_asm =
                    StreamSegmentAssembler::new(wire_room.clone(), sid_bytes, 1, host_pk);
                let mut audio_init_asm =
                    InitSegmentAssembler::new_with_track(sid_bytes, STREAM_TRACK_AUDIO_ONLY);
                let mut audio_seg_asm = StreamSegmentAssembler::new_with_track(
                    wire_room.clone(),
                    sid_bytes,
                    1,
                    host_pk,
                    STREAM_TRACK_AUDIO_ONLY,
                );
                let mut sched = SwarmScheduler::new();
                let t0 = std::time::Instant::now();
                let now_ms = || t0.elapsed().as_millis() as u64;
                let mut failover = FailoverCoordinator::new(0);
                let mut peer_pacer = PerPeerLedbatPacer::new(0, 1_200.0);
                let mut active_epoch = 1u16;
                let mut active_track_audio = false;
                let mut got_first_seg_meta = false;
                let mut latest_video_init: Option<Vec<u8>> = None;
                let mut latest_audio_init: Option<Vec<u8>> = None;
                let mut in_flight_segs = std::collections::BTreeMap::<u32, u64>::new();
                let mut nack_tick = tokio::time::interval(Duration::from_millis(350));
                let mut advert_tick = tokio::time::interval(Duration::from_millis(1_000));
                let mut nat_blocked_emitted = false;
                let mut failover_emitted = false;

                loop {
                    tokio::select! {
                        _ = advert_tick.tick() => {
                            let now = now_ms();
                            sched.update_mirrors(now);
                            let direct_peers = t.list_direct_peers();
                            let mask = t.reachable_peers_mask();
                            let dm = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                            let on_bat = t.local_on_battery();
                            let has_file = has_local.load(std::sync::atomic::Ordering::Relaxed);
                            let want_audio =
                                audio_only_mode.load(std::sync::atomic::Ordering::Acquire);
                            if want_audio != active_track_audio {
                                let _ = t
                                    .send_packet(
                                        &host_lower,
                                        &StreamPacket::AudioOnlyRequest {
                                            session_id: sid_bytes,
                                            enabled: want_audio,
                                        },
                                    )
                                    .await;
                            }
                            let base_seg = {
                                let ph = me.playhead_secs().await;
                                (ph / seg_dur).floor().max(0.0) as u32
                            };
                            let have_bm = if want_audio {
                                0
                            } else {
                                me.get_have_bitmap(base_seg).await
                            };
                            let mut flags = dm.to_flags(on_bat, has_file, true);
                            if me.has_init().await {
                                flags |= epilod_core::p2p_stream::SWARM_FLAG_HAS_INIT;
                            }
                            let advert = StreamPacket::SwarmAdvert {
                                session_id: sid_bytes,
                                epoch: active_epoch as u32,
                                peer_slot: t.assign_or_get_slot(&host_lower),
                                reachable_peers_mask: mask,
                                have_seg_base: base_seg,
                                have_seg_bitmap: have_bm,
                                upload_kbps: t.local_upload_kbps(),
                                flags,
                            };
                            for peer in &direct_peers {
                                let _ = t.send_packet(peer, &advert).await;
                            }
                            if let Ok(mut c) = counters.lock() {
                                c.active_mirrors = sched.active_mirror_count() as u32;
                                c.direct_peers = direct_peers.len() as u32;
                                c.relayed_peers = 0;
                            }
                            if !nat_blocked_emitted && check_nat_dead_end(1, direct_peers.len(), now) && direct_peers.is_empty() {
                                nat_blocked_emitted = true;
                                if let Some(ref app) = app_handle {
                                    use tauri::Emitter;
                                    let _ = app.emit(
                                        "stream://nat-blocked",
                                        serde_json::json!({ "sessionId": sid_str }),
                                    );
                                }
                            }
                            if !failover_emitted && has_file {
                                failover.upsert_standby(FailoverCandidate {
                                    username_lower: "local".to_string(),
                                    on_battery: on_bat,
                                    data_saver: dm == SwarmDataMode::DataSaver,
                                    upload_kbps: t.local_upload_kbps(),
                                });
                                if failover.evaluate_failover(now).as_deref() == Some("local") {
                                    failover_emitted = true;
                                    if let Some(ref app) = app_handle {
                                        use tauri::Emitter;
                                        let _ = app.emit(
                                            "stream://failover-promote",
                                            serde_json::json!({ "sessionId": sid_str }),
                                        );
                                    }
                                }
                            }
                        }
                        _ = nack_tick.tick() => {
                            let now = now_ms();
                            let is_audio = audio_only_mode.load(std::sync::atomic::Ordering::Acquire);
                            let ph = me.playhead_secs().await;
                            let ahead_secs = (me.buffered_ahead_ms(ph).await as f64) / 1000.0;
                            let mask = t.reachable_peers_mask();
                            let host_slot = t.peer_addrs_contains(&host_lower).then(|| t.assign_or_get_slot(&host_lower));
                            // Recover from a lost opening SegmentMeta of a new epoch (e.g. seg_3 arrived before seg_2).
                            let ep_start = me.epoch_start_seg().await;
                            if ep_start > 0 && me.buffered_segment_count().await < 4 {
                                let prev_seg = ep_start - 1;
                                if !in_flight_segs.contains_key(&prev_seg) {
                                    let _ = t.send_packet(&host_lower, &StreamPacket::NackBitmap {
                                        session_id: sid_bytes,
                                        epoch: active_epoch as u32,
                                        seg_idx: prev_seg,
                                        start_block: 0,
                                        bitmap: u64::MAX,
                                    }).await;
                                }
                            }
                            // Recover from a lost SegmentMeta packet for the next 3 unbuffered segments ahead.
                            let base_seg = (ph / seg_dur).floor().max(0.0) as u32;
                            let have_bm = me.get_have_bitmap(base_seg).await;
                            for offset in 0..3u32 {
                                let cand = base_seg.saturating_add(offset);
                                if (have_bm & (1u64 << offset)) == 0 && !in_flight_segs.contains_key(&cand) {
                                    let _ = t.send_packet(&host_lower, &StreamPacket::NackBitmap {
                                        session_id: sid_bytes,
                                        epoch: active_epoch as u32,
                                        seg_idx: cand,
                                        start_block: 0,
                                        bitmap: u64::MAX,
                                    }).await;
                                }
                            }
                            for (&sidx, &first_ms) in in_flight_segs.iter().take(4) {
                                if is_audio {
                                    if let Some((start_block, bitmap)) = audio_seg_asm.missing_nack_bitmap(sidx) {
                                        let _ = t.send_packet(&host_lower, &StreamPacket::NackBitmap {
                                            session_id: sid_bytes,
                                            epoch: active_epoch as u32,
                                            seg_idx: sidx,
                                            start_block,
                                            bitmap,
                                        }).await;
                                    }
                                    continue;
                                }
                                let missing = seg_asm.missing_blocks(sidx, 64);
                                if missing.is_empty() {
                                    continue;
                                }
                                let pulls = sched.plan_viewer_pulls(
                                    sidx,
                                    &missing,
                                    ahead_secs,
                                    first_ms,
                                    now,
                                    mask,
                                    host_slot,
                                );
                                if pulls.is_empty() {
                                    if let Some((start_block, bitmap)) = seg_asm.missing_nack_bitmap(sidx) {
                                        let _ = t.send_packet(&host_lower, &StreamPacket::NackBitmap {
                                            session_id: sid_bytes,
                                            epoch: active_epoch as u32,
                                            seg_idx: sidx,
                                            start_block,
                                            bitmap,
                                        }).await;
                                    }
                                } else {
                                    for (slot, blocks) in pulls {
                                        let _ = t.send_to_slot(slot, &StreamPacket::PullRequest {
                                            session_id: sid_bytes,
                                            epoch: active_epoch as u32,
                                            seg_idx: sidx,
                                            blocks,
                                        }).await;
                                    }
                                }
                            }
                        }
                        maybe = in_rx.recv() => {
                            let Some((src, raw)) = maybe else { break; };
                            let Some((peer_key, pkt)) = t.open_from_addr(src, &raw) else { continue; };
                            let now = now_ms();
                            if peer_key == host_lower {
                                failover.note_host_activity(now);
                            }
                            match pkt {
                                StreamPacket::SwarmAdvert {
                                    session_id: psid,
                                    epoch: adv_epoch,
                                    reachable_peers_mask,
                                    have_seg_base,
                                    have_seg_bitmap,
                                    upload_kbps,
                                    flags,
                                    ..
                                } => {
                                    if psid == sid_bytes {
                                        let slot = t.assign_or_get_slot(&peer_key);
                                        sched.upsert_advert(
                                            slot,
                                            &peer_key,
                                            reachable_peers_mask,
                                            have_seg_base,
                                            have_seg_bitmap,
                                            upload_kbps,
                                            flags,
                                            now,
                                        );
                                        // Late-joining viewer connecting to a paused host on Epoch 2+:
                                        // sync active_epoch immediately from the host's SwarmAdvert.
                                        if peer_key == host_lower && (adv_epoch as u16) > active_epoch {
                                            let is_audio = audio_only_mode.load(std::sync::atomic::Ordering::Acquire);
                                            active_epoch = adv_epoch as u16;
                                            got_first_seg_meta = true;
                                            init_asm.reset();
                                            audio_init_asm.reset();
                                            seg_asm.reset_epoch(adv_epoch);
                                            audio_seg_asm.reset_epoch(adv_epoch);
                                            in_flight_segs.clear();
                                            me.begin_new_epoch(&sid_str, active_epoch, have_seg_base).await;
                                            if is_audio {
                                                if let Some(ref init_b) = latest_audio_init {
                                                    me.push_init(&sid_str, active_epoch, init_b.clone()).await;
                                                }
                                            } else if let Some(ref init_b) = latest_video_init {
                                                me.push_init(&sid_str, active_epoch, init_b.clone()).await;
                                            }
                                            if let Some(ref app) = app_handle {
                                                use tauri::Emitter;
                                                let start_secs = have_seg_base as f64 * seg_dur;
                                                let _ = app.emit(
                                                    "stream://epoch-reload",
                                                    serde_json::json!({
                                                        "sessionId": sid_str,
                                                        "epoch": active_epoch,
                                                        "startSecs": start_secs,
                                                    }),
                                                );
                                            }
                                        }
                                    }
                                }
                                StreamPacket::RelayForward { target_slot, origin_slot, payload } => {
                                    let dm = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                                    if dm != SwarmDataMode::DataSaver && !t.local_on_battery() {
                                        if let Some(target_peer) = t.peer_for_slot(target_slot) {
                                            // Forward strictly 1 hop (nested RelayForward already rejected by codec).
                                            if let Ok(inner) = StreamPacket::decode(&payload) {
                                                let _ = origin_slot;
                                                let _ = t.send_packet(&target_peer, &inner).await;
                                            }
                                        }
                                    }
                                }
                                StreamPacket::UploadProbe { probe_id, payload_len, .. } => {
                                    let _ = t.send_packet(&peer_key, &StreamPacket::UploadProbeAck {
                                        probe_id,
                                        received_pkts: 1,
                                        received_bytes: payload_len as u32,
                                        elapsed_ms: 1,
                                        min_rtt_ms: 20,
                                        max_rtt_ms: 40,
                                    }).await;
                                }
                                StreamPacket::PullRequest { session_id: psid, epoch, seg_idx, blocks } => {
                                    let dm = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                                    if psid == sid_bytes
                                        && epoch as u16 == active_epoch
                                        && !audio_only_mode.load(std::sync::atomic::Ordering::Acquire)
                                        && dm != SwarmDataMode::DataSaver
                                        && !t.local_on_battery()
                                    {
                                        if let Some(seg_arc) = me.get_buffered_segment(seg_idx).await {
                                            let total_blocks = seg_arc.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES) as u16;
                                            for b in blocks {
                                                let start = (b as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
                                                if start >= seg_arc.len() { continue; }
                                                let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(seg_arc.len());
                                                if !peer_pacer.try_consume(now, end - start + 48, 2_000.0) {
                                                    break;
                                                }
                                                let _ = t.send_packet(&peer_key, &StreamPacket::Block {
                                                    session_id: psid,
                                                    epoch,
                                                    seg_idx,
                                                    block_idx: b,
                                                    total_blocks,
                                                    data: seg_arc[start..end].to_vec(),
                                                }).await;
                                            }
                                        }
                                    }
                                }
                                StreamPacket::DelayPing { nonce, sender_tx_ms } => {
                                    let _ = t.send_packet(&peer_key, &StreamPacket::DelayPong {
                                        nonce,
                                        sender_tx_ms,
                                        receiver_rx_ms: now as u32,
                                    }).await;
                                }
                                StreamPacket::InitChunk {
                                    session_id: psid,
                                    total_len,
                                    chunk_idx,
                                    total_chunks,
                                    sig,
                                    data,
                                } => {
                                    if audio_only_mode.load(std::sync::atomic::Ordering::Acquire) {
                                        continue;
                                    }
                                    let pk = t.peer_ed25519_key(&host_lower);
                                    if let Ok(Some(init_bytes)) = init_asm.insert_chunk(
                                        &psid,
                                        total_len,
                                        chunk_idx,
                                        total_chunks,
                                        &sig,
                                        &data,
                                        &wire_room,
                                        pk.as_ref(),
                                    ) {
                                        init_asm.reset();
                                        latest_video_init = Some(init_bytes.clone());
                                        me.push_init(&sid_str, active_epoch, init_bytes).await;
                                    }
                                }
                                StreamPacket::SegmentMeta {
                                    session_id: psid,
                                    epoch,
                                    seg_idx,
                                    total_len,
                                    duration_ms,
                                    total_blocks,
                                    sha256,
                                    sig,
                                } => {
                                    if psid != sid_bytes || audio_only_mode.load(std::sync::atomic::Ordering::Acquire) {
                                        continue;
                                    }
                                    if epoch as u16 > active_epoch || active_track_audio {
                                        active_track_audio = false;
                                        active_epoch = (epoch as u16).max(active_epoch);
                                        got_first_seg_meta = true;
                                        init_asm.reset();
                                        seg_asm.reset_epoch(epoch);
                                        audio_seg_asm.reset_epoch(epoch);
                                        in_flight_segs.clear();
                                        me.begin_new_epoch(&sid_str, active_epoch, seg_idx).await;
                                        if let Some(ref init_b) = latest_video_init {
                                            me.push_init(&sid_str, active_epoch, init_b.clone()).await;
                                        }
                                        if let Some(ref app) = app_handle {
                                            use tauri::Emitter;
                                            let start_secs = seg_idx as f64 * seg_dur;
                                            let _ = app.emit(
                                                "stream://epoch-reload",
                                                serde_json::json!({
                                                    "sessionId": sid_str,
                                                    "epoch": active_epoch,
                                                    "startSecs": start_secs,
                                                }),
                                            );
                                        }
                                    } else if (epoch as u16) == active_epoch {
                                        if !got_first_seg_meta {
                                            got_first_seg_meta = true;
                                            if seg_idx > 0 {
                                                me.begin_new_epoch(&sid_str, active_epoch, seg_idx).await;
                                                if let Some(ref init_b) = latest_video_init {
                                                    me.push_init(&sid_str, active_epoch, init_b.clone()).await;
                                                }
                                                if let Some(ref app) = app_handle {
                                                    use tauri::Emitter;
                                                    let start_secs = seg_idx as f64 * seg_dur;
                                                    let _ = app.emit(
                                                        "stream://epoch-reload",
                                                        serde_json::json!({
                                                            "sessionId": sid_str,
                                                            "epoch": active_epoch,
                                                            "startSecs": start_secs,
                                                        }),
                                                    );
                                                }
                                            }
                                        } else if me.lower_epoch_start_seg(&sid_str, active_epoch, seg_idx).await {
                                            // If an earlier opening segment arrived after a later segment bumped
                                            // the epoch, emit an epoch-reload so mpv starts from the earlier frame.
                                            if let Some(ref app) = app_handle {
                                                use tauri::Emitter;
                                                let start_secs = seg_idx as f64 * seg_dur;
                                                let _ = app.emit(
                                                    "stream://epoch-reload",
                                                    serde_json::json!({
                                                        "sessionId": sid_str,
                                                        "epoch": active_epoch,
                                                        "startSecs": start_secs,
                                                    }),
                                                );
                                            }
                                        }
                                    }
                                    if seg_asm.accept_meta(
                                        &psid,
                                        epoch,
                                        seg_idx,
                                        total_len,
                                        duration_ms,
                                        total_blocks,
                                        sha256,
                                        &sig,
                                    ).unwrap_or(false) {
                                        in_flight_segs.entry(seg_idx).or_insert(now);
                                    }
                                }
                                StreamPacket::Block {
                                    session_id: psid,
                                    epoch,
                                    seg_idx,
                                    block_idx,
                                    total_blocks,
                                    data,
                                } => {
                                    if audio_only_mode.load(std::sync::atomic::Ordering::Acquire) {
                                        continue;
                                    }
                                    if let Ok(AssembleResult::Complete { seg_idx: done_idx, epoch: done_ep, bytes, .. }) =
                                        seg_asm.insert_block(&psid, epoch, seg_idx, block_idx, total_blocks, &data)
                                    {
                                        in_flight_segs.remove(&done_idx);
                                        me.push_segment(&sid_str, done_ep as u16, done_idx, bytes).await;
                                    }
                                }
                                StreamPacket::AudioInitChunk {
                                    session_id: psid,
                                    total_len,
                                    chunk_idx,
                                    total_chunks,
                                    sig,
                                    data,
                                } => {
                                    if !audio_only_mode.load(std::sync::atomic::Ordering::Acquire) {
                                        continue;
                                    }
                                    let pk = t.peer_ed25519_key(&host_lower);
                                    if let Ok(Some(init_bytes)) = audio_init_asm.insert_chunk(
                                        &psid,
                                        total_len,
                                        chunk_idx,
                                        total_chunks,
                                        &sig,
                                        &data,
                                        &wire_room,
                                        pk.as_ref(),
                                    ) {
                                        audio_init_asm.reset();
                                        latest_audio_init = Some(init_bytes.clone());
                                        me.push_init(&sid_str, active_epoch, init_bytes).await;
                                    }
                                }
                                StreamPacket::AudioSegmentMeta {
                                    session_id: psid,
                                    epoch,
                                    seg_idx,
                                    total_len,
                                    duration_ms,
                                    total_blocks,
                                    sha256,
                                    sig,
                                } => {
                                    if psid != sid_bytes || !audio_only_mode.load(std::sync::atomic::Ordering::Acquire) {
                                        continue;
                                    }
                                    if epoch as u16 > active_epoch || !active_track_audio {
                                        active_track_audio = true;
                                        active_epoch = (epoch as u16).max(active_epoch);
                                        got_first_seg_meta = true;
                                        audio_init_asm.reset();
                                        seg_asm.reset_epoch(epoch);
                                        audio_seg_asm.reset_epoch(epoch);
                                        in_flight_segs.clear();
                                        me.begin_new_epoch(&sid_str, active_epoch, seg_idx).await;
                                        if let Some(ref init_b) = latest_audio_init {
                                            me.push_init(&sid_str, active_epoch, init_b.clone()).await;
                                        }
                                        if let Some(ref app) = app_handle {
                                            use tauri::Emitter;
                                            let start_secs = seg_idx as f64 * seg_dur;
                                            let _ = app.emit(
                                                "stream://epoch-reload",
                                                serde_json::json!({
                                                    "sessionId": sid_str,
                                                    "epoch": active_epoch,
                                                    "startSecs": start_secs,
                                                }),
                                            );
                                        }
                                    } else if (epoch as u16) == active_epoch
                                        && me.lower_epoch_start_seg(&sid_str, active_epoch, seg_idx).await
                                    {
                                        if let Some(ref app) = app_handle {
                                            use tauri::Emitter;
                                            let start_secs = seg_idx as f64 * seg_dur;
                                            let _ = app.emit(
                                                "stream://epoch-reload",
                                                serde_json::json!({
                                                    "sessionId": sid_str,
                                                    "epoch": active_epoch,
                                                    "startSecs": start_secs,
                                                }),
                                            );
                                        }
                                    }
                                    if audio_seg_asm.accept_meta(
                                        &psid,
                                        epoch,
                                        seg_idx,
                                        total_len,
                                        duration_ms,
                                        total_blocks,
                                        sha256,
                                        &sig,
                                    ).unwrap_or(false) {
                                        in_flight_segs.entry(seg_idx).or_insert(now);
                                    }
                                }
                                StreamPacket::AudioBlock {
                                    session_id: psid,
                                    epoch,
                                    seg_idx,
                                    block_idx,
                                    total_blocks,
                                    data,
                                } => {
                                    if !audio_only_mode.load(std::sync::atomic::Ordering::Acquire) {
                                        continue;
                                    }
                                    if let Ok(AssembleResult::Complete { seg_idx: done_idx, epoch: done_ep, bytes, .. }) =
                                        audio_seg_asm.insert_block(&psid, epoch, seg_idx, block_idx, total_blocks, &data)
                                    {
                                        in_flight_segs.remove(&done_idx);
                                        me.push_segment(&sid_str, done_ep as u16, done_idx, bytes).await;
                                    }
                                }
                                StreamPacket::StreamEof { session_id: psid, epoch, .. } => {
                                    if psid == sid_bytes {
                                        me.mark_eof(&sid_str, epoch as u16).await;
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                }
                t.clear_inbound_tx();
            });
            if let Some(old) = self.p2p_task.lock().await.replace(task) {
                old.abort();
            }
        }
        let url = format!("http://127.0.0.1:{port}/1/stream.m3u8");
        Ok((port, token, url))
    }

    pub async fn start_session(&self, meta: ViewerSessionMeta) -> Result<(u16, String), String> {
        let mut guard = self.inner.lock().await;
        if let Some(prev) = guard.take() {
            let _ = prev.cancel_tx.send(u64::MAX);
            prev.accept_task.abort();
        }
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Failed binding loopback HLS server: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed reading loopback server addr: {e}"))?
            .port();
        let mut token_bytes = [0u8; 32];
        epilod_core::p2p::fill_random_bytes(&mut token_bytes);
        let token = hex_encode(&token_bytes);
        let expected_host = format!("127.0.0.1:{port}");
        let buffer = Arc::new(RwLock::new(StreamViewerBuffer::new(meta)));
        let notify = Arc::new(Notify::new());
        let (cancel_tx, mut cancel_rx) = watch::channel(0u64);

        let srv_buf = Arc::clone(&buffer);
        let srv_notify = Arc::clone(&notify);
        let srv_token = token.clone();
        let srv_cancel_tx = cancel_tx.clone();
        let accept_task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = cancel_rx.changed() => {
                        if *cancel_rx.borrow() == u64::MAX {
                            break;
                        }
                    }
                    accept_res = listener.accept() => {
                        match accept_res {
                            Ok((stream, _peer)) => {
                                let _ = stream.set_nodelay(true);
                                let b = Arc::clone(&srv_buf);
                                let n = Arc::clone(&srv_notify);
                                let tok = srv_token.clone();
                                let host = expected_host.clone();
                                let rx = srv_cancel_tx.subscribe();
                                tokio::spawn(async move {
                                    handle_http_connection(stream, b, n, tok, host, rx).await;
                                });
                            }
                            Err(_) => {
                                tokio::time::sleep(Duration::from_millis(10)).await;
                            }
                        }
                    }
                }
            }
        });

        *guard = Some(ActiveViewerServer {
            port,
            token: token.clone(),
            buffer,
            notify,
            cancel_tx,
            accept_task,
        });
        Ok((port, token))
    }

    pub async fn push_init(&self, session_id: &str, epoch: u16, data: Vec<u8>) {
        let (buf, notify) = {
            let guard = self.inner.lock().await;
            let Some(srv) = guard.as_ref() else {
                return;
            };
            (Arc::clone(&srv.buffer), Arc::clone(&srv.notify))
        };
        let mut w = buf.write().await;
        if w.session_id == session_id && w.epoch == epoch {
            w.set_init(data);
            drop(w);
            notify.notify_waiters();
        }
    }

    pub async fn push_segment(&self, session_id: &str, epoch: u16, seg_idx: u32, data: Vec<u8>) {
        let (buf, notify) = {
            let guard = self.inner.lock().await;
            let Some(srv) = guard.as_ref() else {
                return;
            };
            (Arc::clone(&srv.buffer), Arc::clone(&srv.notify))
        };
        let mut w = buf.write().await;
        if w.session_id == session_id && w.epoch == epoch {
            let live_ph = f64::from_bits(
                self.live_playhead_bits
                    .load(std::sync::atomic::Ordering::Relaxed),
            );
            if live_ph > w.playhead_secs {
                w.playhead_secs = live_ph;
            }
            w.insert_segment(seg_idx, data);
            drop(w);
            notify.notify_waiters();
        }
    }

    pub async fn mark_eof(&self, session_id: &str, epoch: u16) {
        let (buf, notify) = {
            let guard = self.inner.lock().await;
            let Some(srv) = guard.as_ref() else {
                return;
            };
            (Arc::clone(&srv.buffer), Arc::clone(&srv.notify))
        };
        let mut w = buf.write().await;
        if w.session_id == session_id && w.epoch == epoch {
            w.eof_reached = true;
            drop(w);
            notify.notify_waiters();
        }
    }

    pub async fn lower_epoch_start_seg(&self, session_id: &str, epoch: u16, seg_idx: u32) -> bool {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        if let Some(b) = buf {
            let mut w = b.write().await;
            if w.session_id == session_id && w.epoch == epoch && seg_idx < w.epoch_start_seg {
                w.epoch_start_seg = seg_idx;
                let ep_start = w.epoch_start_secs();
                w.playhead_secs = ep_start;
                self.live_playhead_bits
                    .store(ep_start.to_bits(), std::sync::atomic::Ordering::Relaxed);
                return true;
            }
        }
        false
    }

    pub async fn begin_new_epoch(
        &self,
        session_id: &str,
        epoch: u16,
        epoch_start_seg: u32,
    ) -> bool {
        let (buf, notify, cancel_tx) = {
            let guard = self.inner.lock().await;
            let Some(srv) = guard.as_ref() else {
                return false;
            };
            (
                Arc::clone(&srv.buffer),
                Arc::clone(&srv.notify),
                srv.cancel_tx.clone(),
            )
        };
        let mut w = buf.write().await;
        if w.session_id != session_id {
            return false;
        }
        w.begin_new_epoch(epoch, epoch_start_seg);
        let ep_start = w.epoch_start_secs();
        self.live_playhead_bits
            .store(ep_start.to_bits(), std::sync::atomic::Ordering::Relaxed);
        drop(w);
        let next = cancel_tx.borrow().saturating_add(1);
        if next != u64::MAX {
            let _ = cancel_tx.send(next);
        }
        notify.notify_waiters();
        true
    }

    pub async fn active_session_info(
        &self,
        session_id: &str,
    ) -> Option<(u16, String, String, f64)> {
        let guard = self.inner.lock().await;
        let srv = guard.as_ref()?;
        let r = srv.buffer.read().await;
        if r.session_id != session_id {
            return None;
        }
        let url = format!("http://127.0.0.1:{}/{}/stream.m3u8", srv.port, r.epoch);
        Some((srv.port, srv.token.clone(), url, r.epoch_start_secs()))
    }

    pub async fn session_snapshot(&self) -> Option<(String, u16, u16, f64, u64)> {
        let guard = self.inner.lock().await;
        let srv = guard.as_ref()?;
        let r = srv.buffer.read().await;
        let live_ph = f64::from_bits(
            self.live_playhead_bits
                .load(std::sync::atomic::Ordering::Relaxed),
        );
        let eff_ph = live_ph.max(r.epoch_start_secs());
        let ahead = r.buffered_ahead_ms(eff_ph);
        Some((
            r.session_id.clone(),
            r.epoch,
            srv.port,
            r.epoch_start_secs(),
            ahead,
        ))
    }

    pub async fn set_playhead_secs(&self, secs: f64) {
        self.set_playhead_secs_sync(secs);
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        if let Some(b) = buf {
            let mut w = b.write().await;
            if secs.is_finite() && secs >= 0.0 {
                w.playhead_secs = secs;
            }
        }
    }

    pub async fn playhead_secs(&self) -> f64 {
        let live = f64::from_bits(
            self.live_playhead_bits
                .load(std::sync::atomic::Ordering::Relaxed),
        );
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => {
                let r = b.read().await;
                let ep_start = r.epoch_start_secs();
                if live > 0.0 {
                    live.max(ep_start)
                } else {
                    r.playhead_secs.max(ep_start)
                }
            }
            None => live.max(0.0),
        }
    }

    pub async fn is_buffered(&self, target_secs: f64) -> bool {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => b.read().await.is_buffered(target_secs),
            None => false,
        }
    }

    pub async fn buffered_ahead_ms(&self, playhead_secs: f64) -> u64 {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => b.read().await.buffered_ahead_ms(playhead_secs),
            None => 0,
        }
    }

    pub async fn stop(&self) {
        self.audio_only_mode
            .store(false, std::sync::atomic::Ordering::Release);
        self.is_p2p_viewer
            .store(false, std::sync::atomic::Ordering::Release);
        self.live_playhead_bits
            .store(0.0f64.to_bits(), std::sync::atomic::Ordering::Relaxed);
        *self
            .active_host_peer
            .write()
            .unwrap_or_else(|e| e.into_inner()) = None;
        *self
            .active_session_id
            .write()
            .unwrap_or_else(|e| e.into_inner()) = None;
        if let Some(task) = self.p2p_task.lock().await.take() {
            task.abort();
            let _ = task.await;
        }
        let maybe_transport = self
            .transport
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(t) = maybe_transport {
            t.clear_inbound_tx();
        }
        let prev = self.inner.lock().await.take();
        if let Some(srv) = prev {
            let _ = srv.cancel_tx.send(u64::MAX);
            srv.notify.notify_waiters();
            srv.accept_task.abort();
        }
    }
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() || a.is_empty() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ParsedRange {
    Full,
    Partial { start: usize, end: usize },
    Unsatisfiable,
}

fn parse_range_header(header_val: Option<&str>, total_len: usize) -> ParsedRange {
    let Some(raw) = header_val else {
        return ParsedRange::Full;
    };
    let trimmed = raw.trim();
    let Some(spec) = trimmed.strip_prefix("bytes=") else {
        return ParsedRange::Full;
    };
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((s_str, e_str)) = first.split_once('-') else {
        return ParsedRange::Full;
    };
    if total_len == 0 {
        return ParsedRange::Unsatisfiable;
    }
    if s_str.is_empty() {
        let Ok(suffix) = e_str.parse::<usize>() else {
            return ParsedRange::Unsatisfiable;
        };
        if suffix == 0 {
            return ParsedRange::Unsatisfiable;
        }
        let start = total_len.saturating_sub(suffix);
        return ParsedRange::Partial {
            start,
            end: total_len - 1,
        };
    }
    let Ok(start) = s_str.parse::<usize>() else {
        return ParsedRange::Unsatisfiable;
    };
    if start >= total_len {
        return ParsedRange::Unsatisfiable;
    }
    let end = if e_str.is_empty() {
        total_len - 1
    } else {
        match e_str.parse::<usize>() {
            Ok(e) => e.min(total_len - 1),
            Err(_) => return ParsedRange::Unsatisfiable,
        }
    };
    if end < start {
        return ParsedRange::Unsatisfiable;
    }
    ParsedRange::Partial { start, end }
}

async fn read_http_headers(
    stream: &mut TcpStream,
    pending: &mut Vec<u8>,
) -> Result<Option<String>, ()> {
    loop {
        if let Some(pos) = pending.windows(4).position(|w| w == b"\r\n\r\n") {
            let hdr_bytes: Vec<u8> = pending.drain(..pos + 4).collect();
            return std::str::from_utf8(&hdr_bytes[..pos])
                .map(|s| Some(s.to_string()))
                .map_err(|_| ());
        }
        if pending.len() >= MAX_HTTP_HEADER_BYTES {
            return Err(());
        }
        let mut tmp = [0u8; 2048];
        match tokio::time::timeout(HTTP_HEADER_READ_TIMEOUT, stream.read(&mut tmp)).await {
            Ok(Ok(0)) => {
                return if pending.is_empty() {
                    Ok(None)
                } else {
                    Err(())
                };
            }
            Ok(Ok(n)) => {
                pending.extend_from_slice(&tmp[..n]);
                if pending.len() > MAX_HTTP_HEADER_BYTES {
                    return Err(());
                }
            }
            _ => return Err(()),
        }
    }
}

async fn write_simple_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
    is_head: bool,
    keep_alive: bool,
) -> std::io::Result<()> {
    let conn = if keep_alive { "keep-alive" } else { "close" };
    let hdr = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: {conn}\r\n\r\n",
        body.len()
    );
    stream.write_all(hdr.as_bytes()).await?;
    if !is_head && !body.is_empty() {
        stream.write_all(body).await?;
    }
    stream.flush().await
}

async fn write_range_response(
    stream: &mut TcpStream,
    content_type: &str,
    data: &[u8],
    range_hdr: Option<&str>,
    is_head: bool,
    keep_alive: bool,
) -> std::io::Result<()> {
    let conn = if keep_alive { "keep-alive" } else { "close" };
    match parse_range_header(range_hdr, data.len()) {
        ParsedRange::Full => {
            write_simple_response(stream, "200 OK", content_type, data, is_head, keep_alive).await
        }
        ParsedRange::Partial { start, end } => {
            let slice = &data[start..=end];
            let hdr = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{end}/{}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: {conn}\r\n\r\n",
                slice.len(),
                data.len()
            );
            stream.write_all(hdr.as_bytes()).await?;
            if !is_head && !slice.is_empty() {
                stream.write_all(slice).await?;
            }
            stream.flush().await
        }
        ParsedRange::Unsatisfiable => {
            let hdr = format!(
                "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nContent-Length: 0\r\nConnection: {conn}\r\n\r\n",
                data.len()
            );
            stream.write_all(hdr.as_bytes()).await?;
            stream.flush().await
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Route {
    Playlist(u16),
    Init(u16),
    Segment(u16, u32),
    NotFound,
}

fn parse_route(raw_path: &str) -> Route {
    let path = raw_path.split(['?', '#']).next().unwrap_or("");
    let trimmed = path.strip_prefix('/').unwrap_or(path);
    let Some((ep_str, rest)) = trimmed.split_once('/') else {
        return Route::NotFound;
    };
    let Ok(epoch) = ep_str.parse::<u16>() else {
        return Route::NotFound;
    };
    if rest == "stream.m3u8" {
        return Route::Playlist(epoch);
    }
    if rest == "init.mp4" {
        return Route::Init(epoch);
    }
    if let Some(num_str) = rest
        .strip_prefix("seg_")
        .and_then(|s| s.strip_suffix(".m4s"))
    {
        if let Ok(idx) = num_str.parse::<u32>() {
            return Route::Segment(epoch, idx);
        }
    }
    Route::NotFound
}

async fn handle_http_connection(
    mut stream: TcpStream,
    buffer: Arc<RwLock<StreamViewerBuffer>>,
    notify: Arc<Notify>,
    expected_token: String,
    expected_host: String,
    mut cancel_rx: watch::Receiver<u64>,
) {
    let mut pending = Vec::with_capacity(1024);
    let initial_gen = *cancel_rx.borrow();
    loop {
        if *cancel_rx.borrow() == u64::MAX {
            break;
        }
        let Ok(Some(raw_hdr)) = read_http_headers(&mut stream, &mut pending).await else {
            break;
        };
        let mut lines = raw_hdr.split("\r\n");
        let Some(req_line) = lines.next() else {
            break;
        };
        let mut parts = req_line.split_whitespace();
        let (Some(method), Some(path), Some(version)) = (parts.next(), parts.next(), parts.next())
        else {
            let _ = write_simple_response(
                &mut stream,
                "400 Bad Request",
                "text/plain",
                b"",
                false,
                false,
            )
            .await;
            break;
        };
        let is_head = method == "HEAD";
        let default_keep_alive = version.eq_ignore_ascii_case("HTTP/1.1");
        let mut keep_alive = default_keep_alive;
        let mut has_origin = false;
        let mut host_hdr: Option<&str> = None;
        let mut token_hdr: Option<&str> = None;
        let mut range_hdr: Option<&str> = None;

        for line in lines {
            let Some((k, v)) = line.split_once(':') else {
                continue;
            };
            let key = k.trim();
            let val = v.trim();
            if key.eq_ignore_ascii_case("origin") {
                has_origin = true;
            } else if key.eq_ignore_ascii_case("host") {
                host_hdr = Some(val);
            } else if key.eq_ignore_ascii_case("x-epilod-token") {
                token_hdr = Some(val);
            } else if key.eq_ignore_ascii_case("range") {
                range_hdr = Some(val);
            } else if key.eq_ignore_ascii_case("connection") {
                if val.eq_ignore_ascii_case("close") {
                    keep_alive = false;
                } else if val.eq_ignore_ascii_case("keep-alive") {
                    keep_alive = true;
                }
            }
        }

        if method != "GET" && method != "HEAD" {
            let _ = write_simple_response(
                &mut stream,
                "405 Method Not Allowed",
                "text/plain",
                b"Method not allowed",
                is_head,
                false,
            )
            .await;
            break;
        }
        if has_origin {
            let _ = write_simple_response(
                &mut stream,
                "403 Forbidden",
                "text/plain",
                b"Origin header rejected",
                is_head,
                false,
            )
            .await;
            break;
        }
        if host_hdr != Some(expected_host.as_str()) {
            let _ = write_simple_response(
                &mut stream,
                "403 Forbidden",
                "text/plain",
                b"Invalid Host header",
                is_head,
                false,
            )
            .await;
            break;
        }
        let token_ok = token_hdr
            .map(|t| constant_time_eq(t.as_bytes(), expected_token.as_bytes()))
            .unwrap_or(false);
        if !token_ok {
            let _ = write_simple_response(
                &mut stream,
                "403 Forbidden",
                "text/plain",
                b"Unauthorized",
                is_head,
                false,
            )
            .await;
            break;
        }

        match parse_route(path) {
            Route::Playlist(req_epoch) => {
                let (cur_epoch, body) = {
                    let r = buffer.read().await;
                    (r.epoch, r.build_hls_playlist())
                };
                if req_epoch != cur_epoch {
                    if write_simple_response(
                        &mut stream,
                        "410 Gone",
                        "text/plain",
                        b"",
                        is_head,
                        keep_alive,
                    )
                    .await
                    .is_err()
                    {
                        break;
                    }
                } else if write_simple_response(
                    &mut stream,
                    "200 OK",
                    "application/vnd.apple.mpegurl",
                    body.as_bytes(),
                    is_head,
                    keep_alive,
                )
                .await
                .is_err()
                {
                    break;
                }
            }
            Route::Init(req_epoch) => {
                let deadline = tokio::time::Instant::now() + INIT_LONG_POLL_TIMEOUT;
                let res = loop {
                    let notified = notify.notified();
                    {
                        let r = buffer.read().await;
                        if r.epoch != req_epoch {
                            break Err("410 Gone");
                        }
                        if let Some(init) = r.init_mp4.clone() {
                            break Ok(init);
                        }
                    }
                    if *cancel_rx.borrow() != initial_gen {
                        break Err("410 Gone");
                    }
                    let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
                    if rem.is_zero() {
                        break Err("404 Not Found");
                    }
                    tokio::select! {
                        _ = notified => {}
                        _ = cancel_rx.changed() => {
                            break Err("410 Gone");
                        }
                        _ = tokio::time::sleep(rem) => {
                            break Err("404 Not Found");
                        }
                    }
                };
                match res {
                    Ok(data) => {
                        if write_range_response(
                            &mut stream,
                            "video/mp4",
                            &data,
                            range_hdr,
                            is_head,
                            keep_alive,
                        )
                        .await
                        .is_err()
                        {
                            break;
                        }
                    }
                    Err(status) => {
                        if write_simple_response(
                            &mut stream,
                            status,
                            "text/plain",
                            b"",
                            is_head,
                            keep_alive,
                        )
                        .await
                        .is_err()
                        {
                            break;
                        }
                    }
                }
            }
            Route::Segment(req_epoch, seg_idx) => {
                let deadline = tokio::time::Instant::now() + SEGMENT_LONG_POLL_TIMEOUT;
                let res = loop {
                    let notified = notify.notified();
                    {
                        let r = buffer.read().await;
                        if r.epoch != req_epoch || seg_idx < r.epoch_start_seg {
                            break Err("410 Gone");
                        }
                        if (r.is_vod || r.eof_reached) && seg_idx >= r.total_segments {
                            break Err("404 Not Found");
                        }
                        if let Some(seg) = r.segments.get(&seg_idx).cloned() {
                            break Ok(seg);
                        }
                    }
                    if *cancel_rx.borrow() != initial_gen {
                        break Err("410 Gone");
                    }
                    let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
                    if rem.is_zero() {
                        break Err("404 Not Found");
                    }
                    tokio::select! {
                        _ = notified => {}
                        _ = cancel_rx.changed() => {
                            break Err("410 Gone");
                        }
                        _ = tokio::time::sleep(rem) => {
                            break Err("404 Not Found");
                        }
                    }
                };
                match res {
                    Ok(data) => {
                        if write_range_response(
                            &mut stream,
                            "video/mp4",
                            &data,
                            range_hdr,
                            is_head,
                            keep_alive,
                        )
                        .await
                        .is_err()
                        {
                            break;
                        }
                    }
                    Err(status) => {
                        if write_simple_response(
                            &mut stream,
                            status,
                            "text/plain",
                            b"",
                            is_head,
                            keep_alive,
                        )
                        .await
                        .is_err()
                        {
                            break;
                        }
                    }
                }
            }
            Route::NotFound => {
                if write_simple_response(
                    &mut stream,
                    "404 Not Found",
                    "text/plain",
                    b"Not found",
                    is_head,
                    keep_alive,
                )
                .await
                .is_err()
                {
                    break;
                }
            }
        }
        if !keep_alive {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn send_raw(port: u16, req: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s.write_all(req.as_bytes()).await.unwrap();
        s.flush().await.unwrap();
        let mut buf = Vec::new();
        s.read_to_end(&mut buf).await.unwrap();
        String::from_utf8_lossy(&buf).into_owned()
    }

    #[test]
    fn hls_playlist_complies_with_rfc_8216_v7_and_ceil_targetduration() {
        let buf = StreamViewerBuffer::new(ViewerSessionMeta {
            session_id: "sess1".into(),
            epoch: 2,
            epoch_start_seg: 1,
            seg_duration_secs: 3.003,
            seg_durations_override: None,
            total_segments: 4,
            is_vod: true,
        });
        let m3u8 = buf.build_hls_playlist();
        assert!(m3u8.contains("#EXT-X-VERSION:7\n"));
        assert!(m3u8.contains("#EXT-X-TARGETDURATION:4\n"));
        assert!(m3u8.contains("#EXT-X-PLAYLIST-TYPE:VOD\n"));
        assert!(m3u8.contains("#EXT-X-MAP:URI=\"/2/init.mp4\"\n"));
        assert!(m3u8.contains("#EXTINF:3.003000,\n/2/seg_00000.m4s\n"));
        assert!(m3u8.contains("#EXT-X-ENDLIST\n"));
    }

    #[tokio::test]
    async fn loopback_http_enforces_security_ranges_head_keepalive_and_410() {
        let ctrl = StreamViewerController::new();
        let (port, token) = ctrl
            .start_session(ViewerSessionMeta {
                session_id: "s1".into(),
                epoch: 1,
                epoch_start_seg: 5,
                seg_duration_secs: 3.0,
                seg_durations_override: None,
                total_segments: 10,
                is_vod: true,
            })
            .await
            .unwrap();
        ctrl.push_init("s1", 1, b"INITDATA".to_vec()).await;
        ctrl.push_segment("s1", 1, 5, b"0123456789ABCDEF".to_vec())
            .await;

        // 403 on bad token
        let r = send_raw(
            port,
            &format!("GET /1/stream.m3u8 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: wrong\r\nConnection: close\r\n\r\n"),
        ).await;
        assert!(r.starts_with("HTTP/1.1 403"));

        // 403 on Origin header (DNS rebinding guard)
        let r = send_raw(
            port,
            &format!("GET /1/stream.m3u8 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.example\r\nX-Epilod-Token: {token}\r\nConnection: close\r\n\r\n"),
        ).await;
        assert!(r.starts_with("HTTP/1.1 403"));

        // 403 on bad Host header
        let r = send_raw(
            port,
            &format!("GET /1/stream.m3u8 HTTP/1.1\r\nHost: evil.example:{port}\r\nX-Epilod-Token: {token}\r\nConnection: close\r\n\r\n"),
        ).await;
        assert!(r.starts_with("HTTP/1.1 403"));

        // 405 on POST
        let r = send_raw(
            port,
            &format!("POST /1/stream.m3u8 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: {token}\r\nConnection: close\r\n\r\n"),
        ).await;
        assert!(r.starts_with("HTTP/1.1 405"));

        // 410 Gone immediately on seg < epoch_start_seg
        let r = send_raw(
            port,
            &format!("GET /1/seg_00002.m4s HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: {token}\r\nConnection: close\r\n\r\n"),
        ).await;
        assert!(r.starts_with("HTTP/1.1 410"));

        // Case-insensitive header name + Range closed + Range open + 416 + HEAD
        let r = send_raw(
            port,
            &format!("GET /1/seg_00005.m4s HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nx-epilod-token: {token}\r\nRange: bytes=2-5\r\nConnection: close\r\n\r\n"),
        ).await;
        assert!(r.starts_with("HTTP/1.1 206"));
        assert!(r.contains("Content-Range: bytes 2-5/16\r\n"));
        assert!(r.ends_with("2345"));

        let r = send_raw(
            port,
            &format!("GET /1/seg_00005.m4s HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: {token}\r\nRange: bytes=10-\r\nConnection: close\r\n\r\n"),
        ).await;
        assert!(r.starts_with("HTTP/1.1 206"));
        assert!(r.ends_with("ABCDEF"));

        let r = send_raw(
            port,
            &format!("GET /1/seg_00005.m4s HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: {token}\r\nRange: bytes=99-\r\nConnection: close\r\n\r\n"),
        ).await;
        assert!(r.starts_with("HTTP/1.1 416"));

        let r = send_raw(
            port,
            &format!("HEAD /1/seg_00005.m4s HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: {token}\r\nConnection: close\r\n\r\n"),
        ).await;
        assert!(r.starts_with("HTTP/1.1 200 OK"));
        assert!(r.contains("Content-Length: 16\r\n"));
        assert!(r.ends_with("\r\n\r\n"));

        // Keep-Alive: 2 sequential requests on a single TCP connection
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req1 = format!(
            "GET /1/init.mp4 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: {token}\r\n\r\n"
        );
        s.write_all(req1.as_bytes()).await.unwrap();
        let mut buf1 = [0u8; 512];
        let n1 = s.read(&mut buf1).await.unwrap();
        assert!(String::from_utf8_lossy(&buf1[..n1]).ends_with("INITDATA"));
        let req2 = format!(
            "GET /1/seg_00005.m4s HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: {token}\r\nConnection: close\r\n\r\n"
        );
        s.write_all(req2.as_bytes()).await.unwrap();
        let mut rest = Vec::new();
        s.read_to_end(&mut rest).await.unwrap();
        assert!(String::from_utf8_lossy(&rest).ends_with("0123456789ABCDEF"));

        ctrl.stop().await;
    }

    #[tokio::test]
    async fn long_poll_wakes_on_segment_and_cancels_on_epoch_bump() {
        let ctrl = Arc::new(StreamViewerController::new());
        let (port, token) = ctrl
            .start_session(ViewerSessionMeta {
                session_id: "s2".into(),
                epoch: 1,
                epoch_start_seg: 0,
                seg_duration_secs: 3.0,
                seg_durations_override: None,
                total_segments: 10,
                is_vod: true,
            })
            .await
            .unwrap();

        let c2 = Arc::clone(&ctrl);
        let tok2 = token.clone();
        let waiter = tokio::spawn(async move {
            send_raw(
                port,
                &format!("GET /1/seg_00000.m4s HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: {tok2}\r\nConnection: close\r\n\r\n"),
            ).await
        });
        tokio::time::sleep(Duration::from_millis(60)).await;
        c2.push_segment("s2", 1, 0, b"ARRIVED".to_vec()).await;
        let resp = tokio::time::timeout(Duration::from_secs(2), waiter)
            .await
            .unwrap()
            .unwrap();
        assert!(resp.starts_with("HTTP/1.1 200 OK"));
        assert!(resp.ends_with("ARRIVED"));

        // Epoch bump cancels hanging long-poll immediately with 410 Gone
        let c3 = Arc::clone(&ctrl);
        let waiter2 = tokio::spawn(async move {
            send_raw(
                port,
                &format!("GET /1/seg_00001.m4s HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: {token}\r\nConnection: close\r\n\r\n"),
            ).await
        });
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert!(c3.begin_new_epoch("s2", 2, 3).await);
        assert!((c3.playhead_secs().await - 9.0).abs() < 0.01);
        let resp2 = tokio::time::timeout(Duration::from_secs(2), waiter2)
            .await
            .unwrap()
            .unwrap();
        assert!(resp2.starts_with("HTTP/1.1 410 Gone"));

        ctrl.stop().await;
    }

    #[test]
    fn insert_segment_grows_total_segments_even_for_vod_variable_gop() {
        let mut buf = StreamViewerBuffer::new(ViewerSessionMeta {
            session_id: "vod1".into(),
            epoch: 1,
            epoch_start_seg: 0,
            seg_duration_secs: 3.0,
            seg_durations_override: None,
            total_segments: 2,
            is_vod: true,
        });
        buf.insert_segment(3, b"seg3".to_vec());
        assert_eq!(buf.total_segments, 4);
    }
}
