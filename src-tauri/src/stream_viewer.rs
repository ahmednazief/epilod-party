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
pub const INIT_LONG_POLL_TIMEOUT: Duration = Duration::from_secs(45);
const STALE_EPOCH_GRACE: Duration = Duration::from_millis(300);
const BACK_BUFFER_SEGMENTS: u32 = 40; // ~2 minutes at 3s segments
const MAX_BLOCK_NACK_TRACKER_ENTRIES: usize = 2_048;
/// Matches Host `keyframes_to_seg_durations` `.max(0.1)` floor (`stream_host.rs`).
const MIN_DYNAMIC_SEG_DURATION_MS: u32 = 100;
/// Matches `StreamViewerBuffer::set_default_seg_duration` `<= 10.0` ceiling.
const MAX_DYNAMIC_SEG_DURATION_MS: u32 = 10_000;
const MAX_DYNAMIC_SEG_DURATIONS_ENTRIES: usize = 4_096;

#[inline]
fn validate_dynamic_duration_ms(duration_ms: u32) -> Option<f64> {
    if !(MIN_DYNAMIC_SEG_DURATION_MS..=MAX_DYNAMIC_SEG_DURATION_MS).contains(&duration_ms) {
        return None;
    }
    let secs = (duration_ms as f64) / 1000.0;
    if secs.is_finite() && secs > 0.0 {
        Some(secs)
    } else {
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BlockNackPhase {
    NeverRequested,
    RequestPending,
    RetryEligible,
}

#[derive(Debug, Clone, Copy)]
struct BlockNackEntry {
    last_sent_ms: u64,
    attempts: u8,
}

/// Explicit, bounded per-block NACK state machine keyed by `(epoch, seg_idx, block_idx)`.
/// Zero wire-protocol changes: selects only `NeverRequested` or individually timed-out
/// `RetryEligible` blocks when constructing a `NackBitmap`.
#[derive(Debug, Default)]
pub(crate) struct BlockNackTracker {
    entries: std::collections::HashMap<(u32, u32, u16), BlockNackEntry>,
}

impl BlockNackTracker {
    pub(crate) fn new() -> Self {
        Self {
            entries: std::collections::HashMap::new(),
        }
    }

    pub(crate) fn phase(
        &self,
        epoch: u32,
        seg_idx: u32,
        block_idx: u16,
        now_ms: u64,
        retry_timeout_ms: u64,
    ) -> BlockNackPhase {
        match self.entries.get(&(epoch, seg_idx, block_idx)) {
            None => BlockNackPhase::NeverRequested,
            Some(e) if now_ms.saturating_sub(e.last_sent_ms) >= retry_timeout_ms => {
                BlockNackPhase::RetryEligible
            }
            Some(_) => BlockNackPhase::RequestPending,
        }
    }

    pub(crate) fn mark_recovered(&mut self, epoch: u32, seg_idx: u32, block_idx: u16) {
        self.entries.remove(&(epoch, seg_idx, block_idx));
    }

    pub(crate) fn clear_segment(&mut self, epoch: u32, seg_idx: u32) {
        self.entries
            .retain(|&(ep, s, _), _| !(ep == epoch && s == seg_idx));
    }

    pub(crate) fn clear_below_epoch(&mut self, min_epoch: u32) {
        self.entries.retain(|&(ep, _, _), _| ep >= min_epoch);
    }

    #[cfg(test)]
    pub(crate) fn clear(&mut self) {
        self.entries.clear();
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    /// Filters `missing` to only blocks eligible for a NACK right now:
    /// - `NeverRequested` blocks are included only when `allow_new` is `true` (preserving the
    ///   existing segment-level baseline cadence for newly discovered gaps).
    /// - `RetryEligible` blocks are included independently once their own per-block RTT-bounded
    ///   `retry_timeout_ms` expires.
    /// - `RequestPending` siblings are never re-requested while in flight.
    ///
    /// Returns `(start_block, bitmap)` with up to `max_bits` (<= 64) selected bits and marks
    /// only the emitted blocks as `RequestPending`.
    // Preserves the existing internal NACK selector signature shared across viewer and tests.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn select_nack_bitmap(
        &mut self,
        epoch: u32,
        seg_idx: u32,
        missing: &[u16],
        now_ms: u64,
        allow_new: bool,
        retry_timeout_ms: u64,
        max_bits: usize,
    ) -> Option<(u16, u64)> {
        let cap = max_bits.clamp(1, 64);
        let mut eligible: Vec<u16> = Vec::new();
        for &b in missing {
            match self.phase(epoch, seg_idx, b, now_ms, retry_timeout_ms) {
                BlockNackPhase::NeverRequested if allow_new => eligible.push(b),
                BlockNackPhase::RetryEligible => eligible.push(b),
                _ => {}
            }
        }
        if eligible.is_empty() {
            return None;
        }
        eligible.sort_unstable();
        eligible.dedup();
        let start_block = eligible[0];
        let mut bitmap = 0u64;
        let mut selected = 0usize;
        let mut emitted: Vec<u16> = Vec::new();
        for b in eligible {
            let offset = b.saturating_sub(start_block);
            if offset >= 64 {
                break;
            }
            bitmap |= 1u64 << offset;
            emitted.push(b);
            selected += 1;
            if selected >= cap {
                break;
            }
        }
        if bitmap == 0 {
            return None;
        }
        for b in emitted {
            let key = (epoch, seg_idx, b);
            let next_attempts = self
                .entries
                .get(&key)
                .map_or(1, |e| e.attempts.saturating_add(1));
            self.entries.insert(
                key,
                BlockNackEntry {
                    last_sent_ms: now_ms,
                    attempts: next_attempts,
                },
            );
        }
        // Keep memory strictly bounded across in-flight segments.
        while self.entries.len() > MAX_BLOCK_NACK_TRACKER_ENTRIES {
            let oldest = self
                .entries
                .iter()
                .min_by_key(|(k, v)| (v.last_sent_ms, *k))
                .map(|(k, _)| *k);
            if let Some(k) = oldest {
                self.entries.remove(&k);
            } else {
                break;
            }
        }
        Some((start_block, bitmap))
    }
}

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
    pub dynamic_seg_durations: BTreeMap<u32, f64>,
    /// Strictly monotonic lower bound for detailed `dynamic_seg_durations` entries.
    /// Any trimmed key `< dynamic_dur_floor_seg` has already been folded into `evicted_dur_delta_secs`.
    pub dynamic_dur_floor_seg: u32,
    /// Cumulative `(d - seg_duration_secs)` sum for entries trimmed below `dynamic_dur_floor_seg`.
    pub evicted_dur_delta_secs: f64,
    pub total_segments: u32,
    pub is_vod: bool,
    pub eof_reached: bool,
    pub playhead_secs: f64,
    pub init_mp4: Option<Arc<[u8]>>,
    pub init_timescales: Vec<(u32, u32)>,
    pub epoch_tfdt_offset_secs: f64,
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
            dynamic_seg_durations: BTreeMap::new(),
            dynamic_dur_floor_seg: meta.epoch_start_seg,
            evicted_dur_delta_secs: 0.0,
            total_segments: meta.total_segments,
            is_vod: meta.is_vod,
            eof_reached: false,
            playhead_secs: meta.epoch_start_seg as f64 * meta.seg_duration_secs.max(0.1),
            init_mp4: None,
            init_timescales: Vec::new(),
            epoch_tfdt_offset_secs: 0.0,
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
        if let Some(&d) = self.dynamic_seg_durations.get(&idx) {
            if d.is_finite() && d > 0.0 {
                return d;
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
        if !self.dynamic_seg_durations.is_empty() {
            let max_d = self
                .dynamic_seg_durations
                .values()
                .copied()
                .fold(self.seg_duration_secs, f64::max);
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
        if !self.dynamic_seg_durations.is_empty() || self.evicted_dur_delta_secs != 0.0 {
            let start_seg = self.dynamic_dur_floor_seg.max(self.epoch_start_seg);
            let base_secs = start_seg as f64 * self.seg_duration_secs
                + self.epoch_tfdt_offset_secs
                + self.evicted_dur_delta_secs;
            if secs + 1e-6 >= base_secs {
                let mut acc = base_secs;
                let max_idx = self.total_segments.max(
                    self.dynamic_seg_durations
                        .keys()
                        .next_back()
                        .map(|k| k.saturating_add(1))
                        .unwrap_or(start_seg.saturating_add(1)),
                );
                for idx in start_seg..max_idx {
                    let d = self.seg_duration_at(idx);
                    if secs < acc + d {
                        return idx;
                    }
                    acc += d;
                }
                return max_idx.saturating_sub(1);
            }
        }
        let adj = (secs - self.epoch_tfdt_offset_secs).max(0.0);
        (adj / self.seg_duration_secs).floor().max(0.0) as u32
    }

    pub fn playlist_epoch_start_secs(&self) -> f64 {
        if let Some(ref list) = self.seg_durations_override {
            return list
                .iter()
                .take(self.epoch_start_seg as usize)
                .copied()
                .sum();
        }
        self.epoch_start_seg as f64 * self.seg_duration_secs
    }

    pub fn epoch_start_secs(&self) -> f64 {
        self.playlist_epoch_start_secs()
            + if self.seg_durations_override.is_none() {
                self.epoch_tfdt_offset_secs
            } else {
                0.0
            }
    }

    pub fn set_init(&mut self, data: Vec<u8>) {
        if let Ok(ts) = epilod_core::fmp4::parse_init_track_timescales(&data) {
            self.init_timescales = ts;
        }
        if let Some(prev) = self.init_mp4.take() {
            self.total_bytes = self.total_bytes.saturating_sub(prev.len());
        }
        let arc: Arc<[u8]> = Arc::from(data);
        self.total_bytes = self.total_bytes.saturating_add(arc.len());
        self.init_mp4 = Some(arc);
        self.evict_if_needed();
    }

    pub fn insert_segment(&mut self, seg_idx: u32, data: Vec<u8>) {
        self.insert_segment_with_duration(seg_idx, data, None);
    }

    pub fn insert_segment_with_duration(
        &mut self,
        seg_idx: u32,
        data: Vec<u8>,
        duration_ms: Option<u32>,
    ) {
        if seg_idx < self.epoch_start_seg
            || (self.seg_durations_override.is_none()
                && duration_ms.is_some()
                && seg_idx < self.dynamic_dur_floor_seg)
        {
            return;
        }
        if let Some(ms) = duration_ms {
            if let Some(secs) = validate_dynamic_duration_ms(ms) {
                self.dynamic_seg_durations.insert(seg_idx, secs);
            } else {
                // Invalid duration falls back to the session default duration.
                self.dynamic_seg_durations.remove(&seg_idx);
            }
            while self.dynamic_seg_durations.len() > MAX_DYNAMIC_SEG_DURATIONS_ENTRIES {
                if let Some((oldest_idx, oldest_d)) = self.dynamic_seg_durations.pop_first() {
                    self.evicted_dur_delta_secs += oldest_d - self.seg_duration_secs;
                    self.dynamic_dur_floor_seg =
                        self.dynamic_dur_floor_seg.max(oldest_idx.saturating_add(1));
                } else {
                    break;
                }
            }
        }
        if seg_idx == self.epoch_start_seg
            && self.seg_durations_override.is_none()
            && !self.init_timescales.is_empty()
        {
            if let Some(actual_secs) =
                epilod_core::fmp4::parse_moof_first_tfdt_secs(&data, &self.init_timescales)
            {
                if actual_secs.is_finite() && actual_secs >= 0.0 {
                    let nominal = seg_idx as f64 * self.seg_duration_secs;
                    self.epoch_tfdt_offset_secs = if (actual_secs - nominal).abs() > 0.25 {
                        actual_secs - nominal
                    } else {
                        0.0
                    };
                }
            }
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
            // Do NOT remove `evict_idx` from `dynamic_seg_durations`: evicting media bytes must
            // never alter historical segment timestamps or `#EXTINF` entries within the active epoch.
        }
    }

    pub fn seg_start_secs(&self, idx: u32) -> f64 {
        if let Some(ref list) = self.seg_durations_override {
            return list.iter().take(idx as usize).copied().sum();
        }
        let mut secs = idx as f64 * self.seg_duration_secs + self.epoch_tfdt_offset_secs;
        if idx >= self.dynamic_dur_floor_seg {
            secs += self.evicted_dur_delta_secs;
            if !self.dynamic_seg_durations.is_empty() && idx > self.dynamic_dur_floor_seg {
                for (_, &d) in self
                    .dynamic_seg_durations
                    .range(self.dynamic_dur_floor_seg..idx)
                {
                    secs += d - self.seg_duration_secs;
                }
            }
        }
        secs
    }

    pub fn buffered_ahead_ms(&self, playhead_secs: f64) -> u64 {
        let start_idx = self.seg_idx_for_time(playhead_secs);
        if !self.segments.contains_key(&start_idx) {
            return 0;
        }
        let first_start = self.seg_start_secs(start_idx);
        let first_dur = self.seg_duration_at(start_idx);
        let intra = (playhead_secs - first_start).clamp(0.0, first_dur);
        let mut secs = (first_dur - intra).max(0.0);
        let mut idx = start_idx.saturating_add(1);
        while self.segments.contains_key(&idx) {
            secs += self.seg_duration_at(idx);
            idx = idx.saturating_add(1);
        }
        (secs * 1000.0).round().max(0.0) as u64
    }

    pub fn is_buffered(&self, target_secs: f64) -> bool {
        let idx = self.seg_idx_for_time(target_secs);
        self.init_mp4.is_some() && idx >= self.epoch_start_seg && self.segments.contains_key(&idx)
    }

    /// Updates `seg_duration_secs` (used when remux host reports exact duration).
    pub fn set_default_seg_duration(&mut self, secs: f64) {
        if secs.is_finite() && (0.5..=10.0).contains(&secs) {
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
        self.epoch_tfdt_offset_secs = 0.0;
        self.eof_reached = false;
        self.segments.clear();
        self.dynamic_seg_durations.clear();
        self.dynamic_dur_floor_seg = epoch_start_seg;
        self.evicted_dur_delta_secs = 0.0;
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

pub(crate) fn build_epoch_reload_payload(
    session_id: &str,
    epoch: u16,
    start_secs: f64,
) -> serde_json::Value {
    serde_json::json!({
        "sessionId": session_id,
        "epoch": epoch,
        "startSecs": start_secs,
    })
}

pub(crate) fn select_epoch_reload_target_seg(pend_start_seg: u32, done_idx: Option<u32>) -> u32 {
    match done_idx {
        Some(idx) => pend_start_seg.min(idx),
        None => pend_start_seg,
    }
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
    requested_quality: Arc<std::sync::Mutex<Option<(u16, u16)>>>,
    active_host_peer: Arc<std::sync::RwLock<Option<String>>>,
    active_session_id: Arc<std::sync::RwLock<Option<[u8; 16]>>>,
    pending_big_seek_secs: Arc<std::sync::Mutex<Option<f64>>>,
    urgent_status_notify: Arc<Notify>,
    urgent_seek_flag: Arc<std::sync::atomic::AtomicBool>,
    app_handle: Arc<std::sync::RwLock<Option<tauri::AppHandle>>>,
    counters: Arc<std::sync::Mutex<ViewerSwarmCounters>>,
    logger: std::sync::RwLock<Option<Arc<std::sync::Mutex<epilod_core::logging::RingLogger>>>>,
}

fn log_viewer(
    logger: &Option<Arc<std::sync::Mutex<epilod_core::logging::RingLogger>>>,
    level: epilod_core::logging::LogLevel,
    msg: &str,
) {
    if let Some(ref lg) = logger {
        if let Ok(mut guard) = lg.lock() {
            guard.log(
                level,
                "stream.viewer",
                None,
                msg,
                std::time::SystemTime::now(),
                std::time::Instant::now(),
            );
        }
    }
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
            requested_quality: Arc::new(std::sync::Mutex::new(None)),
            active_host_peer: Arc::new(std::sync::RwLock::new(None)),
            active_session_id: Arc::new(std::sync::RwLock::new(None)),
            pending_big_seek_secs: Arc::new(std::sync::Mutex::new(None)),
            urgent_status_notify: Arc::new(Notify::new()),
            urgent_seek_flag: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            app_handle: Arc::new(std::sync::RwLock::new(None)),
            counters: Arc::new(std::sync::Mutex::new(ViewerSwarmCounters::default())),
            logger: std::sync::RwLock::new(None),
        }
    }

    pub fn attach_logger(&self, logger: Arc<std::sync::Mutex<epilod_core::logging::RingLogger>>) {
        *self.logger.write().unwrap_or_else(|e| e.into_inner()) = Some(logger);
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

    pub fn set_pending_big_seek(&self, target: Option<f64>) {
        let sanitized = target.filter(|v| v.is_finite() && *v >= 0.0);
        *self
            .pending_big_seek_secs
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = sanitized;
    }

    pub fn pending_big_seek(&self) -> Option<f64> {
        *self
            .pending_big_seek_secs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    pub fn notify_urgent_seek(&self, target_secs: f64) {
        self.set_playhead_secs_sync(target_secs);
        self.set_pending_big_seek(Some(target_secs));
        self.urgent_seek_flag
            .store(true, std::sync::atomic::Ordering::Release);
        self.urgent_status_notify.notify_one();
    }

    pub async fn seg_idx_for_time(&self, secs: f64) -> u32 {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => b.read().await.seg_idx_for_time(secs),
            None => (secs.max(0.0) / 3.003).floor().max(0.0) as u32,
        }
    }

    pub async fn is_eof(&self) -> bool {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => b.read().await.eof_reached,
            None => false,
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
            let res = t
                .send_packet(
                    &host,
                    &epilod_core::p2p_stream::StreamPacket::AudioOnlyRequest {
                        session_id,
                        enabled,
                    },
                )
                .await;
            let caps_pkt = epilod_core::p2p_stream::StreamPacket::PeerCaps {
                session_id,
                caps_version: epilod_core::p2p_stream::PEER_CAPS_VERSION_V1,
                cap_bits: current_viewer_cap_bits(),
                state_bits: if enabled {
                    epilod_core::p2p_stream::STATE_VIEWER_AUDIO_ONLY
                } else {
                    0
                },
            };
            for peer in t.list_direct_peers() {
                let _ = t.send_packet(&peer, &caps_pkt).await;
            }
            let lg = self
                .logger
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            log_viewer(
                &lg,
                epilod_core::logging::LogLevel::Info,
                &format!("set_audio_only_mode({enabled}) host={host} send_res={res:?}"),
            );
        }
        Ok(())
    }

    pub async fn request_quality(&self, target_kbps: u16, max_height: u16) -> Result<(), String> {
        let is_auto = target_kbps == 0 || max_height == 0;
        let normalized = if is_auto {
            (0u16, 0u16)
        } else {
            (target_kbps.clamp(120, 2_500), max_height.clamp(360, 1_080))
        };
        *self
            .requested_quality
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = if is_auto { None } else { Some(normalized) };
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
            let pkt = epilod_core::p2p_stream::StreamPacket::QualityRequest {
                session_id,
                target_kbps: normalized.0,
                max_height: normalized.1,
            };
            if t.peer_addrs_contains(&host) {
                let _ = t.send_packet(&host, &pkt).await;
                let _ = t.send_packet(&host, &pkt).await;
            } else if let Some(relay_peer) = t.list_direct_peers().into_iter().next() {
                if let Ok(payload) = pkt.encode() {
                    let rf = epilod_core::p2p_stream::StreamPacket::RelayForward {
                        target_slot: 0,
                        origin_slot: 0, // relay re-wraps with the sender's slot
                        payload,
                    };
                    let _ = t.send_packet(&relay_peer, &rf).await;
                    let _ = t.send_packet(&relay_peer, &rf).await;
                }
            }
            let lg = self
                .logger
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            log_viewer(
                &lg,
                epilod_core::logging::LogLevel::Info,
                &format!(
                    "request_quality({}k/{}p) host={host}",
                    normalized.0, normalized.1
                ),
            );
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
            better_host_peer: None,
            better_host_upload_kbps: None,
            dual_tier_active: false,
            quality_priority: false,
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

    pub async fn seg_start_secs(&self, idx: u32) -> f64 {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => b.read().await.seg_start_secs(idx),
            None => 0.0,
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

    pub async fn has_segment(&self, seg_idx: u32) -> bool {
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        };
        match buf {
            Some(b) => b.read().await.segments.contains_key(&seg_idx),
            None => false,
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
        initial_start_secs: Option<f64>,
    ) -> Result<(u16, String, String, u16, f64), String> {
        self.start_p2p_viewer_aligned(
            session_id,
            host_username,
            duration_secs,
            seg_duration_ms,
            app_handle,
            initial_start_secs,
            None,
        )
        .await
    }

    /// Starts a P2P viewer session, optionally using explicit Host-provided keyframe-snapped
    /// `(start_seg_idx, aligned_start_secs)` so variable-GOP late joins never guess the segment
    /// index via `floor(start_secs / seg_dur)`.
    // Preserves the existing public viewer startup signature used by commands and E2E tests.
    #[allow(clippy::too_many_arguments)]
    pub async fn start_p2p_viewer_aligned(
        self: &Arc<Self>,
        session_id: String,
        host_username: String,
        duration_secs: Option<f64>,
        seg_duration_ms: Option<u32>,
        app_handle: Option<tauri::AppHandle>,
        initial_start_secs: Option<f64>,
        aligned_start: Option<(u32, f64)>,
    ) -> Result<(u16, String, String, u16, f64), String> {
        spawn_viewer_av1_decode_probe_if_needed();
        let seg_dur = seg_duration_ms
            .map(|ms| (ms as f64 / 1000.0).clamp(0.5, 10.0))
            .unwrap_or(3.003);
        let (total_segments, is_vod) = match duration_secs {
            Some(dur) if dur.is_finite() && dur > 0.0 => {
                ((dur / seg_dur).ceil().max(1.0) as u32, true)
            }
            _ => (1, false),
        };
        let (initial_start_seg, initial_playhead, initial_tfdt_offset) =
            if let Some((seg_idx, aligned_secs)) = aligned_start {
                if !aligned_secs.is_finite() || aligned_secs < 0.0 {
                    return Err("invalid aligned_start_secs".to_string());
                }
                let eff_total = if is_vod {
                    total_segments.max(seg_idx.saturating_add(1))
                } else {
                    total_segments
                };
                if is_vod && seg_idx >= eff_total {
                    return Err("aligned start_seg_idx out of bounds".to_string());
                }
                let nominal = seg_idx as f64 * seg_dur;
                (seg_idx, aligned_secs, aligned_secs - nominal)
            } else {
                let s = initial_start_secs
                    .filter(|s| s.is_finite() && *s > 0.5)
                    .map(|s| {
                        let raw = (s / seg_dur).floor().max(0.0) as u32;
                        if is_vod {
                            raw.min(total_segments.saturating_sub(1))
                        } else {
                            raw
                        }
                    })
                    .unwrap_or(0);
                (s, s as f64 * seg_dur, 0.0)
            };
        let eff_total_segments = if is_vod {
            total_segments.max(initial_start_seg.saturating_add(1))
        } else {
            total_segments
        };
        let (port, token) = self
            .start_session(ViewerSessionMeta {
                session_id: session_id.clone(),
                epoch: 1,
                epoch_start_seg: initial_start_seg,
                seg_duration_secs: seg_dur,
                seg_durations_override: None,
                total_segments: eff_total_segments,
                is_vod,
            })
            .await?;
        if initial_tfdt_offset != 0.0 {
            if let Some(buf) = self
                .inner
                .lock()
                .await
                .as_ref()
                .map(|s| Arc::clone(&s.buffer))
            {
                let mut w = buf.write().await;
                if w.session_id == session_id && w.epoch == 1 {
                    w.epoch_tfdt_offset_secs = initial_tfdt_offset;
                    w.playhead_secs = initial_playhead;
                }
            }
        }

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
        *self.app_handle.write().unwrap_or_else(|e| e.into_inner()) = app_handle.clone();
        self.set_pending_big_seek(None);
        self.audio_only_mode
            .store(false, std::sync::atomic::Ordering::Release);
        *self
            .requested_quality
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
        self.is_p2p_viewer
            .store(true, std::sync::atomic::Ordering::Release);
        self.live_playhead_bits.store(
            initial_playhead.to_bits(),
            std::sync::atomic::Ordering::Relaxed,
        );
        let mut boot_rx: Option<tokio::sync::oneshot::Receiver<()>> = None;
        if let Some(t) = maybe_transport {
            let (tx, rx) = tokio::sync::oneshot::channel::<()>();
            boot_rx = Some(rx);
            let mut boot_tx = Some(tx);
            let logger_clone = self
                .logger
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let direct_count = t.list_direct_peers().len();
            let has_pk = t.peer_ed25519_key(&host_lower_save).is_some();
            log_viewer(
                &logger_clone,
                epilod_core::logging::LogLevel::Info,
                &format!(
                    "Joined P2P stream (host={host_lower_save}, direct_peers={direct_count}, has_ed25519={has_pk})"
                ),
            );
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
                    SwarmDataMode, SwarmScheduler, MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER,
                    STREAM_BLOCK_PAYLOAD_BYTES, STREAM_TRACK_AUDIO_ONLY,
                };
                let wire_room = t
                    .wire_room
                    .read()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                let mut host_pk = t.peer_ed25519_key(&host_lower);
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
                let mut peer_pacer = PerPeerLedbatPacer::new(0, 2_400.0);
                let mut peer_caps = epilod_core::p2p_stream::PeerCapsRegistry::new();
                let mut peer_lifecycle_cursor: u64 = t.current_peer_lifecycle_seq();
                let mut last_slot_topo_gen: u64 = t.slot_topology_gen();
                let mut host_advert_topo_gen: Option<u64> = None;
                let mut last_sent_audio_cap: Option<bool> = None;
                let mut last_sent_av1_cap: Option<bool> = None;
                let mut last_caps_refresh_ms: u64 = 0;
                let mut active_epoch = 1u16;
                let mut active_track_audio = false;
                let mut got_first_seg_meta = false;
                let mut host_adv_base: Option<u32> = None;
                let mut init_ok_logged = false;
                let mut first_seg_logged = false;
                let mut warn_err_count: u8 = 0;
                let mut latest_video_init: Option<Vec<u8>> = None;
                let mut latest_video_init_at_ms: u64 = 0;
                let mut latest_audio_init: Option<Vec<u8>> = None;
                let mut pending_epoch_reload: Option<(u16, u32)> = None;
                let mut pending_epoch_reload_since_ms: u64 = 0;
                let mut in_flight_segs = std::collections::BTreeMap::<u32, (u64, u64)>::new();
                let mut orphan_blocks: std::collections::BTreeMap<u32, Vec<(u16, u16, Vec<u8>)>> =
                    std::collections::BTreeMap::new();
                let mut orphan_total_bytes: usize = 0;
                const MAX_ORPHAN_SEGS: usize = 2;
                const MAX_ORPHAN_BYTES: usize = 512 * 1024;
                let mut forwarded_blocks: std::collections::HashSet<(u32, u16)> =
                    std::collections::HashSet::new();
                let mut last_any_block_rx_ms: u64 = 0;
                let mut last_quick_advert_ms: u64 = 0;
                let mut last_seg_nack_ms = std::collections::HashMap::<u32, u64>::new();
                let mut block_nack_tracker = BlockNackTracker::new();
                let mut last_meta_refresh_ms = std::collections::HashMap::<(u32, u16), u64>::new();
                let mut nack_tick = tokio::time::interval(Duration::from_millis(100));
                let mut advert_tick = tokio::time::interval(Duration::from_millis(1_000));
                let mut status_tick = tokio::time::interval(Duration::from_millis(500));
                let status_notify = Arc::clone(&me.urgent_status_notify);
                let urgent_seek_flag = Arc::clone(&me.urgent_seek_flag);
                let mut nat_blocked_emitted = false;
                let mut failover_emitted = false;

                macro_rules! sync_slot_topology {
                    () => {{
                        let cur_gen = t.slot_topology_gen();
                        if cur_gen != last_slot_topo_gen {
                            last_slot_topo_gen = cur_gen;
                            host_advert_topo_gen = None;
                            sched.clear_all_reachability_masks();
                        }
                    }};
                }

                macro_rules! drain_peer_caps_lifecycle {
                    () => {{
                        let drain = t.drain_peer_lifecycle_events_since(&mut peer_lifecycle_cursor);
                        if drain.overflowed {
                            peer_caps.clear();
                        } else {
                            for gone in drain.peers {
                                peer_caps.remove(&gone);
                            }
                        }
                        sync_slot_topology!();
                    }};
                }

                macro_rules! maybe_send_quick_advert {
                    ($now_q:expr) => {{
                        let dm_q = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                        let on_bat_q = t.local_on_battery();
                        let want_audio_q =
                            audio_only_mode.load(std::sync::atomic::Ordering::Acquire);
                        if dm_q != SwarmDataMode::DataSaver
                            && !on_bat_q
                            && !want_audio_q
                            && $now_q.saturating_sub(last_quick_advert_ms) >= 150
                        {
                            last_quick_advert_ms = $now_q;
                            let direct_peers_q = t.list_direct_peers();
                            let mask_q = t.reachable_peers_mask_excluding(&host_lower);
                            let has_file_q = has_local.load(std::sync::atomic::Ordering::Relaxed);
                            let base_seg_q = {
                                let ph_q = me.playhead_secs().await;
                                (ph_q / seg_dur).floor().max(0.0) as u32
                            };
                            let have_bm_q = me.get_have_bitmap(base_seg_q).await;
                            let mut flags_q = dm_q.to_flags(on_bat_q, has_file_q, true)
                                | epilod_core::p2p_stream::SWARM_FLAG_FEC_V1;
                            if me.has_init().await {
                                flags_q |= epilod_core::p2p_stream::SWARM_FLAG_HAS_INIT;
                            }
                            let advert_q = StreamPacket::SwarmAdvert {
                                session_id: sid_bytes,
                                epoch: active_epoch as u32,
                                peer_slot: t.assign_or_get_slot(&host_lower),
                                reachable_peers_mask: mask_q,
                                have_seg_base: base_seg_q,
                                have_seg_bitmap: have_bm_q,
                                upload_kbps: t.local_upload_kbps(),
                                flags: flags_q,
                            };
                            for peer_q in &direct_peers_q {
                                let _ = t.send_packet(peer_q, &advert_q).await;
                            }
                        }
                    }};
                }

                macro_rules! send_swarm_status {
                    () => {{
                        let pending = me.pending_big_seek();
                        let target_secs = match pending {
                            Some(p) => p,
                            None => me.playhead_secs().await,
                        };
                        let playhead_seg = me.seg_idx_for_time(target_secs).await;
                        let buffered_ahead_ms =
                            me.buffered_ahead_ms(target_secs).await.min(u32::MAX as u64) as u32;
                        let is_eof = me.is_eof().await;
                        let mut sflags = 0u8;
                        if (!is_eof && buffered_ahead_ms < 1_000) || pending.is_some() {
                            sflags |= epilod_core::p2p_stream::SWARM_STATUS_FLAG_BUFFERING;
                        }
                        if urgent_seek_flag.swap(false, std::sync::atomic::Ordering::AcqRel)
                            || pending.is_some()
                        {
                            sflags |= epilod_core::p2p_stream::SWARM_STATUS_FLAG_URGENT_SEEK;
                        }
                        let _ = t
                            .send_packet(
                                &host_lower,
                                &StreamPacket::SwarmStatus {
                                    session_id: sid_bytes,
                                    epoch: active_epoch as u32,
                                    buffered_ahead_ms,
                                    playhead_seg,
                                    flags: sflags,
                                },
                            )
                            .await;
                    }};
                }

                loop {
                    tokio::select! {
                        _ = status_tick.tick() => {
                            send_swarm_status!();
                        }
                        _ = status_notify.notified() => {
                            send_swarm_status!();
                        }
                        _ = advert_tick.tick() => {
                            let now = now_ms();
                            if host_pk.is_none() {
                                if let Some(pk) = t.peer_ed25519_key(&host_lower) {
                                    host_pk = Some(pk);
                                    seg_asm.set_host_pubkey(Some(pk));
                                    audio_seg_asm.set_host_pubkey(Some(pk));
                                }
                            }
                            sched.update_mirrors(now);
                            drain_peer_caps_lifecycle!();
                            peer_caps.prune_stale(now, 8_000);
                            let direct_peers = t.list_direct_peers();
                            let mask = t.reachable_peers_mask_excluding(&host_lower);
                            let dm = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                            let on_bat = t.local_on_battery();
                            let has_file = has_local.load(std::sync::atomic::Ordering::Relaxed);
                            let want_audio =
                                audio_only_mode.load(std::sync::atomic::Ordering::Acquire);
                            let av1_ok = av1_decode_supported();
                            if last_sent_audio_cap != Some(want_audio)
                                || last_sent_av1_cap != Some(av1_ok)
                                || now.saturating_sub(last_caps_refresh_ms) >= 2_000
                            {
                                last_sent_audio_cap = Some(want_audio);
                                last_sent_av1_cap = Some(av1_ok);
                                last_caps_refresh_ms = now;
                                let caps_pkt = StreamPacket::PeerCaps {
                                    session_id: sid_bytes,
                                    caps_version: epilod_core::p2p_stream::PEER_CAPS_VERSION_V1,
                                    // O16b Phase 2: advertise CAP_VIEWER_AV1 only after explicit
                                    // runtime playback-stack decode verification (never from an
                                    // FFmpeg decoder listing alone); re-emit immediately on change.
                                    cap_bits: current_viewer_cap_bits(),
                                    state_bits: if want_audio {
                                        epilod_core::p2p_stream::STATE_VIEWER_AUDIO_ONLY
                                    } else {
                                        0
                                    },
                                };
                                for peer in &direct_peers {
                                    let _ = t.send_packet(peer, &caps_pkt).await;
                                }
                            }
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
                            let mut flags = dm.to_flags(on_bat, has_file, true)
                                | epilod_core::p2p_stream::SWARM_FLAG_FEC_V1;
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
                                log_viewer(
                                    &logger_clone,
                                    epilod_core::logging::LogLevel::Warn,
                                    &format!("NAT dead end detected (no direct peer to {host_lower} after {now}ms)"),
                                );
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
                            if let Some((pend_ep, pend_start_seg)) = pending_epoch_reload {
                                if now.saturating_sub(pending_epoch_reload_since_ms) >= 1_200
                                    && me.has_init().await
                                {
                                    pending_epoch_reload = None;
                                    if let Some(ref app) = app_handle {
                                        use tauri::Emitter;
                                        let target_seg = select_epoch_reload_target_seg(pend_start_seg, None);
                                        let start_secs = me.seg_start_secs(target_seg).await;
                                        let _ = app.emit(
                                            "stream://epoch-reload",
                                            build_epoch_reload_payload(&sid_str, pend_ep, start_secs),
                                        );
                                    }
                                }
                            }
                            let is_audio = audio_only_mode.load(std::sync::atomic::Ordering::Acquire);
                            if is_audio != active_track_audio {
                                orphan_blocks.clear();
                                orphan_total_bytes = 0;
                                continue;
                            }
                            let ph = me.playhead_secs().await;
                            let pending_seek = me.pending_big_seek();
                            let focus_secs = pending_seek.unwrap_or(ph);
                            let focus_seg = me.seg_idx_for_time(focus_secs).await;
                            let prune_floor = if pending_seek.is_some() {
                                focus_seg
                            } else {
                                focus_seg.saturating_sub(1)
                            };
                            if prune_floor > 0 {
                                seg_asm.prune_below(prune_floor);
                                audio_seg_asm.prune_below(prune_floor);
                                in_flight_segs.retain(|&k, _| k >= prune_floor);
                            }
                            let ahead_secs = (me.buffered_ahead_ms(ph).await as f64) / 1000.0;
                            let mask = t.reachable_peers_mask();
                            let host_slot = t.peer_addrs_contains(&host_lower).then(|| t.assign_or_get_slot(&host_lower));
                            // Recover from a lost opening SegmentMeta of a new epoch (e.g. seg_3 arrived before seg_2).
                            let ep_start = me.epoch_start_seg().await;
                            let mut probed_unstarted = false;
                            if ep_start > 0 && me.buffered_segment_count().await < 4 {
                                let prev_seg = ep_start - 1;
                                let last_ms = last_seg_nack_ms.get(&prev_seg).copied().unwrap_or(0);
                                if host_adv_base.is_none_or(|b| prev_seg >= b)
                                    && !in_flight_segs.contains_key(&prev_seg)
                                    && now.saturating_sub(last_ms) >= 800
                                {
                                    last_seg_nack_ms.insert(prev_seg, now);
                                    probed_unstarted = true;
                                    let nack_target = if t.peer_addrs_contains(&host_lower) {
                                        Some(host_lower.clone())
                                    } else if is_audio {
                                        None
                                    } else {
                                        t.list_direct_peers().into_iter().next()
                                    };
                                    if let Some(target) = nack_target {
                                        let _ = t.send_packet(&target, &StreamPacket::NackBitmap {
                                            session_id: sid_bytes,
                                            epoch: active_epoch as u32,
                                            seg_idx: prev_seg,
                                            start_block: 0,
                                            bitmap: 0x0001,
                                        }).await;
                                    }
                                }
                            }
                            // Active hole detector: runs even while later segments are in flight so a
                            // missing SegmentMeta between received/in-flight segments is probed immediately.
                            if !probed_unstarted {
                                let target_secs = me.pending_big_seek().unwrap_or(ph);
                                let base_seg = me.seg_idx_for_time(target_secs).await;
                                let have_bm = me.get_have_bitmap(base_seg).await;
                                let mut highest_known_offset: Option<u32> = None;
                                for off in 0..8u32 {
                                    if (have_bm & (1u64 << off)) != 0 {
                                        highest_known_offset = Some(off);
                                    }
                                }
                                for &sidx in in_flight_segs.keys() {
                                    if sidx >= base_seg {
                                        let off = sidx - base_seg;
                                        if off < 8 {
                                            highest_known_offset = Some(
                                                highest_known_offset.map_or(off, |h| h.max(off)),
                                            );
                                        }
                                    }
                                }
                                if let Some(max_off) = highest_known_offset {
                                    for offset in 0..max_off {
                                        let cand = base_seg.saturating_add(offset);
                                        let last_ms = last_seg_nack_ms.get(&cand).copied().unwrap_or(0);
                                        if (have_bm & (1u64 << offset)) == 0
                                            && !in_flight_segs.contains_key(&cand)
                                            && now.saturating_sub(last_ms) >= 500
                                        {
                                            last_seg_nack_ms.insert(cand, now);
                                            probed_unstarted = true;
                                            let nack_target = if t.peer_addrs_contains(&host_lower) {
                                                Some(host_lower.clone())
                                            } else if is_audio {
                                                None
                                            } else {
                                                t.list_direct_peers().into_iter().next()
                                            };
                                            if let Some(target) = nack_target {
                                                let _ = t.send_packet(&target, &StreamPacket::NackBitmap {
                                                    session_id: sid_bytes,
                                                    epoch: active_epoch as u32,
                                                    seg_idx: cand,
                                                    start_block: 0,
                                                    bitmap: 0x0001,
                                                }).await;
                                            }
                                            break;
                                        }
                                    }
                                }
                            }
                            // Quiet-wire 1-block probe: poke faster while seeking or low buffer,
                            // wait longer when healthy to avoid premature NACK floods on slow links.
                            let quiet_probe_ms = if me.pending_big_seek().is_some() || ahead_secs < 2.0 {
                                500
                            } else {
                                900
                            };
                            if !probed_unstarted
                                && in_flight_segs.is_empty()
                                && now.saturating_sub(last_any_block_rx_ms) >= quiet_probe_ms
                            {
                                let target_secs = me.pending_big_seek().unwrap_or(ph);
                                let base_seg = me.seg_idx_for_time(target_secs).await;
                                let have_bm = me.get_have_bitmap(base_seg).await;
                                for offset in 0..4u32 {
                                    let cand = base_seg.saturating_add(offset);
                                    let last_ms = last_seg_nack_ms.get(&cand).copied().unwrap_or(0);
                                    if (have_bm & (1u64 << offset)) == 0
                                        && !in_flight_segs.contains_key(&cand)
                                        && now.saturating_sub(last_ms) >= 800
                                    {
                                        last_seg_nack_ms.insert(cand, now);
                                        let nack_target = if t.peer_addrs_contains(&host_lower) {
                                            Some(host_lower.clone())
                                        } else if is_audio {
                                            None
                                        } else {
                                            t.list_direct_peers().into_iter().next()
                                        };
                                        if let Some(target) = nack_target {
                                            let _ = t.send_packet(&target, &StreamPacket::NackBitmap {
                                                session_id: sid_bytes,
                                                epoch: active_epoch as u32,
                                                seg_idx: cand,
                                                start_block: 0,
                                                bitmap: 0x0001,
                                            }).await;
                                        }
                                        break;
                                    }
                                }
                            }
                            let nack_interval_ms = if ahead_secs >= 2.0 { 320 } else { 180 };
                            let per_block_retry_ms = 240u64;
                            for (&sidx, &(first_ms, last_rx_ms)) in in_flight_segs.iter().take(2) {
                                if me.has_segment(sidx).await {
                                    block_nack_tracker.clear_segment(active_epoch as u32, sidx);
                                    continue;
                                }
                                let last_ms = last_seg_nack_ms.get(&sidx).copied().unwrap_or(0);
                                let allow_new = now.saturating_sub(last_ms) >= nack_interval_ms;
                                let has_newer_seg = in_flight_segs.keys().any(|&k| k > sidx);
                                let tail_ms = if has_newer_seg {
                                    100
                                } else if ahead_secs < 3.0 {
                                    180
                                } else {
                                    380
                                };
                                let tail_stalled = now.saturating_sub(last_rx_ms) >= tail_ms;
                                if is_audio {
                                    if let Some((start_block, bitmap)) =
                                        audio_seg_asm.missing_nack_bitmap_below_frontier(
                                            sidx,
                                            32,
                                            tail_stalled,
                                        )
                                    {
                                        last_seg_nack_ms.insert(sidx, now);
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
                                if !allow_new && is_audio {
                                    continue;
                                }
                                let missing = seg_asm.missing_blocks_below_frontier(
                                    sidx,
                                    32,
                                    tail_stalled,
                                );
                                if missing.is_empty() {
                                    continue;
                                }
                                let pulls = if allow_new {
                                    sched.plan_viewer_pulls(
                                        sidx,
                                        &missing,
                                        ahead_secs,
                                        first_ms,
                                        now,
                                        mask,
                                        host_slot,
                                    )
                                } else {
                                    Vec::new()
                                };
                                if pulls.is_empty() {
                                    let has_mesh_peers =
                                        t.list_direct_peers().iter().any(|p| p != &host_lower);
                                    let host_grace_active = has_mesh_peers
                                        && t.peer_addrs_contains(&host_lower)
                                        && ahead_secs >= 2.0
                                        && now.saturating_sub(last_rx_ms) < 550
                                        && now.saturating_sub(first_ms) < 1_400;
                                    if !host_grace_active {
                                        if let Some((start_block, bitmap)) = block_nack_tracker
                                            .select_nack_bitmap(
                                                active_epoch as u32,
                                                sidx,
                                                &missing,
                                                now,
                                                allow_new,
                                                per_block_retry_ms,
                                                32,
                                            )
                                        {
                                            if allow_new {
                                                last_seg_nack_ms.insert(sidx, now);
                                            }
                                            if std::env::var_os("EPILOD_250K_FORENSICS").is_some() {
                                                let wall_ms = std::time::SystemTime::now()
                                                    .duration_since(std::time::UNIX_EPOCH)
                                                    .unwrap_or_default()
                                                    .as_millis();
                                                eprintln!(
                                                    "[250K-V wall={wall_ms}ms] NACK-TX seg={sidx} start={start_block} bm={bitmap:#x} tail={tail_stalled} newer={has_newer_seg} ahead={ahead_secs:.2}s since_rx={}ms",
                                                    now.saturating_sub(last_rx_ms),
                                                );
                                            }
                                            let nack_target = if t.peer_addrs_contains(&host_lower) {
                                                Some(host_lower.clone())
                                            } else if is_audio {
                                                None
                                            } else {
                                                t.list_direct_peers().into_iter().next()
                                            };
                                            if let Some(target) = nack_target {
                                                let _ = t.send_packet(&target, &StreamPacket::NackBitmap {
                                                    session_id: sid_bytes,
                                                    epoch: active_epoch as u32,
                                                    seg_idx: sidx,
                                                    start_block,
                                                    bitmap,
                                                }).await;
                                            }
                                        }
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
                            drain_peer_caps_lifecycle!();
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
                                        if peer_key == host_lower {
                                            host_advert_topo_gen = Some(last_slot_topo_gen);
                                        }
                                        // 1-hop CGNAT advert relay: if a neighbor cannot reach Host
                                        // directly, relay its SwarmAdvert to Host so Host discovers it
                                        // and populates `relay_routes` immediately.
                                        if peer_key != host_lower && t.peer_addrs_contains(&host_lower) {
                                            let dm = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                                            let host_slot_opt = t.peer_addrs_contains(&host_lower)
                                                .then(|| t.assign_or_get_slot(&host_lower));
                                            let host_reaches_peer = host_slot_opt
                                                .and_then(|hs| sched.get_peer(hs))
                                                .is_some_and(|h| h.can_reach(slot));
                                            if !host_reaches_peer
                                                && dm != SwarmDataMode::DataSaver
                                                && !t.local_on_battery()
                                            {
                                                let fwd_adv = StreamPacket::SwarmAdvert {
                                                    session_id: psid,
                                                    epoch: adv_epoch,
                                                    peer_slot: slot,
                                                    reachable_peers_mask,
                                                    have_seg_base,
                                                    have_seg_bitmap,
                                                    upload_kbps,
                                                    flags,
                                                };
                                                if let Ok(payload) = fwd_adv.encode() {
                                                    let _ = t.send_packet(
                                                        &host_lower,
                                                        &StreamPacket::RelayForward {
                                                            target_slot: 0,
                                                            origin_slot: slot,
                                                            payload,
                                                        },
                                                    ).await;
                                                }
                                            }
                                        }
                                        // Late-joining viewer connecting to a host on Epoch 2+, OR on Epoch 1 after
                                        // earlier segments were already evicted from the host cache:
                                        if peer_key == host_lower
                                            && have_seg_bitmap != 0
                                            && (adv_epoch as u16) == active_epoch
                                        {
                                            host_adv_base = Some(have_seg_base);
                                        }
                                        let cur_ep_start = me.epoch_start_seg().await;
                                        if peer_key == host_lower
                                            && (adv_epoch as u16) > active_epoch
                                            && have_seg_bitmap != 0
                                        {
                                            let is_audio = audio_only_mode.load(std::sync::atomic::Ordering::Acquire);
                                            if is_audio {
                                                active_track_audio = true;
                                            }
                                            active_epoch = adv_epoch as u16;
                                            got_first_seg_meta = true;
                                            host_adv_base = Some(have_seg_base);
                                            init_asm.reset();
                                            audio_init_asm.reset();
                                            seg_asm.reset_epoch(adv_epoch);
                                            audio_seg_asm.reset_epoch(adv_epoch);
                                            in_flight_segs.clear();
                                            orphan_blocks.clear();
                                            orphan_total_bytes = 0;
                                            forwarded_blocks.clear();
                                            last_seg_nack_ms.clear();
                                            block_nack_tracker.clear_below_epoch(adv_epoch);
                                            last_meta_refresh_ms.clear();
                                            me.begin_new_epoch(&sid_str, active_epoch, have_seg_base).await;
                                            if is_audio {
                                                if let Some(ref init_b) = latest_audio_init {
                                                    me.push_init(&sid_str, active_epoch, init_b.clone()).await;
                                                }
                                            } else if let Some(ref init_b) = latest_video_init {
                                                if now.saturating_sub(latest_video_init_at_ms) <= 15_000 {
                                                    me.push_init(&sid_str, active_epoch, init_b.clone()).await;
                                                }
                                            }
                                            if boot_tx.is_none() {
                                                pending_epoch_reload = Some((active_epoch, have_seg_base));
                                                pending_epoch_reload_since_ms = now;
                                            }
                                        } else if peer_key == host_lower
                                            && (adv_epoch as u16) == active_epoch
                                            && have_seg_bitmap != 0
                                            && have_seg_base > cur_ep_start
                                            && !me.has_segment(cur_ep_start).await
                                            && me
                                                .advance_epoch_start_seg(
                                                    &sid_str,
                                                    active_epoch,
                                                    have_seg_base,
                                                )
                                                .await
                                        {
                                            got_first_seg_meta = true;
                                            if boot_tx.is_none() {
                                                pending_epoch_reload = Some((active_epoch, have_seg_base));
                                                pending_epoch_reload_since_ms = now;
                                            }
                                        }
                                    }
                                }
                                StreamPacket::PeerCaps {
                                    session_id: psid,
                                    caps_version,
                                    cap_bits,
                                    state_bits,
                                } => {
                                    if psid != sid_bytes
                                        || caps_version
                                            != epilod_core::p2p_stream::PEER_CAPS_VERSION_V1
                                    {
                                        continue;
                                    }
                                    // Strict sender-role sanitization: only Host may set HOST_STAR_UNICAST;
                                    // only sibling viewers may set VIEWER_AUDIO_ONLY.
                                    let sanitized_state = if peer_key == host_lower {
                                        state_bits & epilod_core::p2p_stream::STATE_HOST_STAR_UNICAST
                                    } else {
                                        state_bits & epilod_core::p2p_stream::STATE_VIEWER_AUDIO_ONLY
                                    };
                                    peer_caps.upsert(&peer_key, cap_bits, sanitized_state, now);
                                }
                                StreamPacket::PeerCapsRelay {
                                    session_id: psid,
                                    origin_role,
                                    origin_peer,
                                    caps_version,
                                    cap_bits,
                                    state_bits,
                                    host_sig,
                                } => {
                                    if psid != sid_bytes
                                        || caps_version
                                            != epilod_core::p2p_stream::PEER_CAPS_VERSION_V1
                                    {
                                        continue;
                                    }
                                    if host_pk.is_none() {
                                        host_pk = t.peer_ed25519_key(&host_lower);
                                    }
                                    let sig_ok = match host_pk.as_ref() {
                                        Some(pk) => epilod_core::p2p_stream::verify_peer_caps_relay(
                                            pk,
                                            &wire_room,
                                            &psid,
                                            origin_role,
                                            &origin_peer,
                                            caps_version,
                                            cap_bits,
                                            state_bits,
                                            &host_sig,
                                        )
                                        .is_ok(),
                                        None => peer_key == host_lower,
                                    };
                                    if !sig_ok {
                                        continue;
                                    }
                                    match origin_role {
                                        epilod_core::p2p_stream::PEER_CAPS_ORIGIN_HOST => {
                                            if !origin_peer.is_empty() {
                                                continue;
                                            }
                                            let sanitized_state = state_bits
                                                & epilod_core::p2p_stream::STATE_HOST_STAR_UNICAST;
                                            peer_caps.upsert(
                                                &host_lower,
                                                cap_bits,
                                                sanitized_state,
                                                now,
                                            );
                                        }
                                        epilod_core::p2p_stream::PEER_CAPS_ORIGIN_VIEWER => {
                                            if origin_peer.is_empty() || origin_peer == host_lower {
                                                continue;
                                            }
                                            let sanitized_state = state_bits
                                                & epilod_core::p2p_stream::STATE_VIEWER_AUDIO_ONLY;
                                            peer_caps.upsert(
                                                &origin_peer,
                                                cap_bits,
                                                sanitized_state,
                                                now,
                                            );
                                        }
                                        _ => continue,
                                    }
                                }
                                StreamPacket::RelayForward { target_slot, origin_slot, payload } => {
                                    let dm = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                                    if dm != SwarmDataMode::DataSaver && !t.local_on_battery() {
                                        if target_slot == 0 {
                                            // Slot 0 is the Host: re-wrap with the sender's slot so Host can attribute it.
                                            if peer_key != host_lower && t.peer_addrs_contains(&host_lower) {
                                                let _ = origin_slot;
                                                let origin = t.assign_or_get_slot(&peer_key);
                                                let _ = t.send_packet(&host_lower, &StreamPacket::RelayForward { target_slot: 0, origin_slot: origin, payload }).await;
                                            }
                                        } else if let Some(target_peer) = t.peer_for_slot(target_slot) {
                                            if target_peer != peer_key {
                                                // Forward strictly 1 hop (nested RelayForward already rejected by codec).
                                                // NEVER forward raw unsigned `PeerCaps` (would lose original sender identity);
                                                // only host-signed `PeerCapsRelay` preserves origin across relays.
                                                if let Ok(inner) = StreamPacket::decode(&payload) {
                                                    if matches!(inner, StreamPacket::PeerCaps { .. }) {
                                                        continue;
                                                    }
                                                    let _ = origin_slot;
                                                    let _ = t.send_packet(&target_peer, &inner).await;
                                                }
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
                                StreamPacket::NackBitmap {
                                    session_id: psid,
                                    epoch,
                                    seg_idx,
                                    start_block,
                                    bitmap,
                                } => {
                                    let dm = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                                    if psid == sid_bytes
                                        && epoch as u16 == active_epoch
                                        && !audio_only_mode.load(std::sync::atomic::Ordering::Acquire)
                                        && dm != SwarmDataMode::DataSaver
                                        && !t.local_on_battery()
                                    {
                                        if let Some(seg_arc) = me.get_buffered_segment(seg_idx).await {
                                            let total_blocks = seg_arc.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES) as u16;
                                            let push_cap = (t.local_upload_kbps() as f64 * 0.75)
                                                .clamp(600.0, 4_000.0);
                                            let mut served = 0usize;
                                            for i in 0..64u16 {
                                                if (bitmap & (1u64 << i)) == 0 {
                                                    continue;
                                                }
                                                let b = start_block.saturating_add(i);
                                                let start = (b as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
                                                if start >= seg_arc.len() {
                                                    break;
                                                }
                                                let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(seg_arc.len());
                                                let cost = epilod_core::p2p_stream::wire_bytes_block(
                                                    end - start,
                                                    t.peer_ip_udp_overhead_bytes(&peer_key),
                                                );
                                                if !peer_pacer.try_consume(now, cost, push_cap) {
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
                                                served += 1;
                                                if served >= 32 {
                                                    break;
                                                }
                                            }
                                        } else if start_block == 0
                                            && bitmap == 0x0001
                                            && t.peer_addrs_contains(&host_lower)
                                        {
                                            let probe = StreamPacket::NackBitmap {
                                                session_id: psid,
                                                epoch,
                                                seg_idx,
                                                start_block,
                                                bitmap,
                                            };
                                            if let Ok(payload) = probe.encode() {
                                                let origin_slot = t.assign_or_get_slot(&peer_key);
                                                let _ = t.send_packet(
                                                    &host_lower,
                                                    &StreamPacket::RelayForward {
                                                        target_slot: 0,
                                                        origin_slot,
                                                        payload,
                                                    },
                                                ).await;
                                            }
                                        }
                                    }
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
                                            let push_cap = (t.local_upload_kbps() as f64 * 0.75)
                                                .clamp(600.0, 4_000.0);
                                            for b in blocks {
                                                let start = (b as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
                                                if start >= seg_arc.len() { continue; }
                                                let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(seg_arc.len());
                                                let cost = epilod_core::p2p_stream::wire_bytes_block(
                                                    end - start,
                                                    t.peer_ip_udp_overhead_bytes(&peer_key),
                                                );
                                                if !peer_pacer.try_consume(now, cost, push_cap) {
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
                                    match init_asm.insert_chunk(
                                        &psid,
                                        total_len,
                                        chunk_idx,
                                        total_chunks,
                                        &sig,
                                        &data,
                                        &wire_room,
                                        pk.as_ref(),
                                    ) {
                                        Ok(Some(init_bytes)) => {
                                            if !init_ok_logged {
                                                init_ok_logged = true;
                                                log_viewer(
                                                    &logger_clone,
                                                    epilod_core::logging::LogLevel::Info,
                                                    &format!(
                                                        "Received verified init.mp4 ({} bytes, elapsed={}ms)",
                                                        init_bytes.len(),
                                                        now
                                                    ),
                                                );
                                            }
                                            init_asm.reset();
                                            // Immediately confirm current viewer capabilities
                                            // once verified `init.mp4` arrives so the Host's
                                            // `current_sid` is guaranteed active and any O7-B
                                            // `var_gop_hold` releases without waiting 2s, without
                                            // stripping `CAP_VIEWER_AV1` during active AV1 streams.
                                            let init_caps_pkt = StreamPacket::PeerCaps {
                                                session_id: sid_bytes,
                                                caps_version:
                                                    epilod_core::p2p_stream::PEER_CAPS_VERSION_V1,
                                                cap_bits: current_viewer_cap_bits(),
                                                state_bits: if audio_only_mode
                                                    .load(std::sync::atomic::Ordering::Acquire)
                                                {
                                                    epilod_core::p2p_stream::STATE_VIEWER_AUDIO_ONLY
                                                } else {
                                                    0
                                                },
                                            };
                                            for p in t.list_direct_peers() {
                                                let _ = t.send_packet(&p, &init_caps_pkt).await;
                                            }
                                            latest_video_init = Some(init_bytes.clone());
                                            latest_video_init_at_ms = now;
                                            me.push_init(&sid_str, active_epoch, init_bytes).await;
                                            if me.buffered_segment_count().await > 0 {
                                                if let Some(tx) = boot_tx.take() {
                                                    let _ = tx.send(());
                                                } else if let Some((pend_ep, pend_start_seg)) = pending_epoch_reload {
                                                    if pend_ep == active_epoch {
                                                        pending_epoch_reload = None;
                                                        if let Some(ref app) = app_handle {
                                                            use tauri::Emitter;
                                                            let target_seg = select_epoch_reload_target_seg(pend_start_seg, None);
                                                            let start_secs = me.seg_start_secs(target_seg).await;
                                                            let _ = app.emit(
                                                                "stream://epoch-reload",
                                                                build_epoch_reload_payload(&sid_str, pend_ep, start_secs),
                                                            );
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        Ok(None) => {}
                                        Err(e) => {
                                            if warn_err_count < 3 {
                                                warn_err_count += 1;
                                                log_viewer(
                                                    &logger_clone,
                                                    epilod_core::logging::LogLevel::Warn,
                                                    &format!("init_asm error: {e}"),
                                                );
                                            }
                                        }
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
                                        host_adv_base = None;
                                        init_asm.reset();
                                        seg_asm.reset_epoch(epoch);
                                        audio_seg_asm.reset_epoch(epoch);
                                        in_flight_segs.clear();
                                        orphan_blocks.clear();
                                        orphan_total_bytes = 0;
                                        forwarded_blocks.clear();
                                        last_seg_nack_ms.clear();
                                        block_nack_tracker.clear_below_epoch(epoch);
                                        last_meta_refresh_ms.clear();
                                        me.begin_new_epoch(&sid_str, active_epoch, seg_idx).await;
                                        if let Some(ref init_b) = latest_video_init {
                                            if now.saturating_sub(latest_video_init_at_ms) <= 15_000 {
                                                me.push_init(&sid_str, active_epoch, init_b.clone()).await;
                                            }
                                        }
                                        if boot_tx.is_none() {
                                            pending_epoch_reload = Some((active_epoch, seg_idx));
                                            pending_epoch_reload_since_ms = now;
                                        }
                                    } else if (epoch as u16) == active_epoch {
                                        if !got_first_seg_meta {
                                            got_first_seg_meta = true;
                                            let bump_start = if let Some(adv_base) = host_adv_base {
                                                (adv_base > 0).then_some(adv_base.min(seg_idx))
                                            } else {
                                                (seg_idx >= 3).then_some(seg_idx)
                                            };
                                            if let Some(start_seg) = bump_start {
                                                // Preserve Host-provided `aligned_start` offset
                                                // when the first SegmentMeta confirms the exact
                                                // same `(epoch, initial_start_seg)`.
                                                if !(initial_tfdt_offset != 0.0
                                                    && start_seg == initial_start_seg)
                                                {
                                                    me.begin_new_epoch(&sid_str, active_epoch, start_seg).await;
                                                    if let Some(ref init_b) = latest_video_init {
                                                        me.push_init(&sid_str, active_epoch, init_b.clone()).await;
                                                    }
                                                    if boot_tx.is_none() {
                                                        pending_epoch_reload = Some((active_epoch, start_seg));
                                                        pending_epoch_reload_since_ms = now;
                                                    }
                                                }
                                            }
                                        } else {
                                            let prev_start = me.epoch_start_seg().await;
                                            if me.lower_epoch_start_seg(&sid_str, active_epoch, seg_idx).await
                                                && boot_tx.is_none()
                                                && prev_start.saturating_sub(seg_idx) >= 2
                                            {
                                                pending_epoch_reload = Some((active_epoch, seg_idx));
                                                pending_epoch_reload_since_ms = now;
                                            }
                                        }
                                    }
                                    if (epoch as u16) == active_epoch && me.has_segment(seg_idx).await {
                                        in_flight_segs.remove(&seg_idx);
                                        if let Some(parked) = orphan_blocks.remove(&seg_idx) {
                                            for (_, _, bdata) in parked {
                                                orphan_total_bytes =
                                                    orphan_total_bytes.saturating_sub(bdata.len());
                                            }
                                        }
                                        continue;
                                    }
                                    if seg_asm.in_flight_count() >= MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER {
                                        let pending_seek = me.pending_big_seek();
                                        let focus_secs = match pending_seek {
                                            Some(p) => p,
                                            None => me.playhead_secs().await,
                                        };
                                        let focus_seg = me.seg_idx_for_time(focus_secs).await;
                                        seg_asm.prune_below(focus_seg);
                                        in_flight_segs.retain(|&k, _| k >= focus_seg);
                                        if seg_asm.in_flight_count() >= MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER {
                                            if let Some(victim) = seg_asm.evict_furthest_if_farther(focus_seg, seg_idx) {
                                                in_flight_segs.remove(&victim);
                                            }
                                        }
                                    }
                                    match seg_asm.accept_meta(
                                        &psid,
                                        epoch,
                                        seg_idx,
                                        total_len,
                                        duration_ms,
                                        total_blocks,
                                        sha256,
                                        &sig,
                                    ) {
                                        Ok(true) => {
                                            if std::env::var_os("EPILOD_SEG_FORENSICS").is_some() && seg_idx <= 3 {
                                                eprintln!(
                                                    "[FORENSICS-V t={}ms] META-OK seg={} ep={} len={} blks={} sha={:02x}{:02x}{:02x}{:02x}",
                                                    now, seg_idx, epoch, total_len, total_blocks,
                                                    sha256[0], sha256[1], sha256[2], sha256[3],
                                                );
                                            }
                                            in_flight_segs.entry(seg_idx).or_insert((now, now));
                                            if let Some(parked) = orphan_blocks.remove(&seg_idx) {
                                                let mut replayed_complete: Option<(u32, u32, u32, Vec<u8>)> = None;
                                                for (bidx, tblocks, bdata) in parked {
                                                    orphan_total_bytes = orphan_total_bytes.saturating_sub(bdata.len());
                                                    if tblocks != total_blocks {
                                                        continue;
                                                    }
                                                    match seg_asm.insert_block(
                                                        &psid,
                                                        epoch,
                                                        seg_idx,
                                                        bidx,
                                                        tblocks,
                                                        &bdata,
                                                    ) {
                                                        Ok(AssembleResult::Pending) => {
                                                            last_any_block_rx_ms = now;
                                                            if let Some(entry) = in_flight_segs.get_mut(&seg_idx) {
                                                                entry.1 = now;
                                                            }
                                                        }
                                                        Ok(AssembleResult::Complete {
                                                            seg_idx: done_idx,
                                                            epoch: done_ep,
                                                            duration_ms: done_dur_ms,
                                                            bytes,
                                                        }) => {
                                                            last_any_block_rx_ms = now;
                                                            replayed_complete = Some((done_idx, done_ep, done_dur_ms, bytes));
                                                            break;
                                                        }
                                                        _ => {}
                                                    }
                                                }
                                                if let Some((done_idx, done_ep, done_dur_ms, bytes)) = replayed_complete {
                                                    in_flight_segs.remove(&done_idx);
                                                    last_seg_nack_ms.remove(&done_idx);
                                            block_nack_tracker.clear_segment(done_ep, done_idx);
                                                    if !first_seg_logged {
                                                        first_seg_logged = true;
                                                        log_viewer(
                                                            &logger_clone,
                                                            epilod_core::logging::LogLevel::Info,
                                                            &format!(
                                                                "First segment complete via orphan replay (seg={done_idx}, bytes={}, elapsed={}ms)",
                                                                bytes.len(),
                                                                now
                                                            ),
                                                        );
                                                    }
                                                    me.push_segment_with_duration(&sid_str, done_ep as u16, done_idx, bytes, Some(done_dur_ms)).await;
                                                    maybe_send_quick_advert!(now);
                                                    if me.has_init().await {
                                                        if let Some(tx) = boot_tx.take() {
                                                            let _ = tx.send(());
                                                        } else if let Some((pend_ep, pend_start_seg)) = pending_epoch_reload {
                                                            if pend_ep == done_ep as u16 {
                                                                pending_epoch_reload = None;
                                                                if let Some(ref app) = app_handle {
                                                                    use tauri::Emitter;
                                                                    let target_seg = select_epoch_reload_target_seg(pend_start_seg, Some(done_idx));
                                                                    let start_secs = me.seg_start_secs(target_seg).await;
                                                                    let _ = app.emit(
                                                                        "stream://epoch-reload",
                                                                        build_epoch_reload_payload(&sid_str, pend_ep, start_secs),
                                                                    );
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        Ok(false) => {}
                                        Err(e) => {
                                            if warn_err_count < 3 {
                                                warn_err_count += 1;
                                                log_viewer(
                                                    &logger_clone,
                                                    epilod_core::logging::LogLevel::Warn,
                                                    &format!("seg_asm accept_meta error (seg={seg_idx}): {e}"),
                                                );
                                            }
                                        }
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
                                    let asm_res = seg_asm.insert_block(&psid, epoch, seg_idx, block_idx, total_blocks, &data);
                                    if matches!(asm_res, Ok(AssembleResult::Pending | AssembleResult::Complete { .. })) {
                                        block_nack_tracker.mark_recovered(epoch, seg_idx, block_idx);
                                    }
                                    if matches!(asm_res, Err("block_idx out of bounds"))
                                        && peer_key == host_lower
                                    {
                                        // Stale SegmentMeta after same-epoch ABR or Dual-Tier splice:
                                        // ask authenticated Host to re-send SegmentMeta (rate-limited).
                                        let mkey = (seg_idx, total_blocks);
                                        let prev_ms = last_meta_refresh_ms.get(&mkey).copied().unwrap_or(0);
                                        if now.saturating_sub(prev_ms) >= 400 {
                                            last_meta_refresh_ms.insert(mkey, now);
                                            let _ = t
                                                .send_packet(
                                                    &host_lower,
                                                    &StreamPacket::NackBitmap {
                                                        session_id: psid,
                                                        epoch,
                                                        seg_idx,
                                                        start_block: 0,
                                                        bitmap: 0x0001,
                                                    },
                                                )
                                                .await;
                                        }
                                    }
                                    if std::env::var_os("EPILOD_SEG_FORENSICS").is_some() && seg_idx <= 2 {
                                        if let Err(e) = &asm_res {
                                            eprintln!(
                                                "[FORENSICS-V t={}ms] BLK-ERR seg={} b={}/{} err={}",
                                                now, seg_idx, block_idx, total_blocks, e,
                                            );
                                        }
                                    }
                                    // Proactive 1-hop Swarm push: healthy viewers immediately relay
                                    // fresh host blocks to directly-reachable mesh peers (zero NACK wait!).
                                    if peer_key == host_lower
                                        && matches!(
                                            asm_res,
                                            Ok(AssembleResult::Pending | AssembleResult::Complete { .. })
                                        )
                                    {
                                        let dm = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                                        if dm != SwarmDataMode::DataSaver && !t.local_on_battery() {
                                            sync_slot_topology!();
                                            let host_slot = if host_advert_topo_gen
                                                == Some(last_slot_topo_gen)
                                            {
                                                t.peer_has_slot(&host_lower)
                                                    .then(|| t.assign_or_get_slot(&host_lower))
                                            } else {
                                                None
                                            };
                                            let push_targets: Vec<String> = t
                                                .list_direct_peers()
                                                .into_iter()
                                                .filter(|p| {
                                                    if p == &host_lower {
                                                        return false;
                                                    }
                                                    if peer_caps.is_audio_only(p, now, 8_000) {
                                                        return false;
                                                    }
                                                    let slot = t.assign_or_get_slot(p);
                                                    if epilod_core::p2p_stream::should_suppress_proactive_forward_to_target(
                                                        &peer_caps,
                                                        &sched,
                                                        &host_lower,
                                                        host_slot,
                                                        slot,
                                                        now,
                                                        8_000,
                                                    ) {
                                                        return false;
                                                    }
                                                    !sched
                                                        .get_peer(slot)
                                                        .is_some_and(|st| st.has_segment(seg_idx))
                                                })
                                                .collect();
                                            if !push_targets.is_empty() {
                                                if forwarded_blocks.len() > 2048 {
                                                    let min_keep = seg_idx.saturating_sub(4);
                                                    forwarded_blocks.retain(|&(s, _)| s >= min_keep);
                                                }
                                                if forwarded_blocks.insert((seg_idx, block_idx)) {
                                                    let push_cap = (t.local_upload_kbps() as f64 * 0.75)
                                                        .clamp(400.0, 4_000.0);
                                                    let fwd_pkt = StreamPacket::Block {
                                                        session_id: psid,
                                                        epoch,
                                                        seg_idx,
                                                        block_idx,
                                                        total_blocks,
                                                        data: data.clone(),
                                                    };
                                                    for target in push_targets {
                                                        let cost =
                                                            epilod_core::p2p_stream::wire_bytes_block(
                                                                data.len(),
                                                                t.peer_ip_udp_overhead_bytes(&target),
                                                            );
                                                        if peer_pacer.try_consume(now, cost, push_cap) {
                                                            let _ = t.send_packet(&target, &fwd_pkt).await;
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    match asm_res {
                                        Ok(AssembleResult::Pending) => {
                                            last_any_block_rx_ms = now;
                                            if let Some(entry) = in_flight_segs.get_mut(&seg_idx) {
                                                entry.1 = now;
                                            }
                                        }
                                        Ok(AssembleResult::Complete { seg_idx: done_idx, epoch: done_ep, duration_ms: done_dur_ms, bytes }) => {
                                            last_any_block_rx_ms = now;
                                            in_flight_segs.remove(&done_idx);
                                            last_seg_nack_ms.remove(&done_idx);
                                            block_nack_tracker.clear_segment(done_ep, done_idx);
                                            if std::env::var_os("EPILOD_ABR_FORENSICS").is_some() {
                                                let wall_ms = std::time::SystemTime::now()
                                                    .duration_since(std::time::UNIX_EPOCH)
                                                    .unwrap_or_default()
                                                    .as_millis();
                                                eprintln!(
                                                    "[ABR-V wall={wall_ms}ms t={now}ms] SEG-COMPLETE seg={done_idx} ep={done_ep} bytes={}",
                                                    bytes.len(),
                                                );
                                            }
                                            if !first_seg_logged {
                                                first_seg_logged = true;
                                                log_viewer(
                                                    &logger_clone,
                                                    epilod_core::logging::LogLevel::Info,
                                                    &format!(
                                                        "First segment complete (seg={done_idx}, bytes={}, elapsed={}ms)",
                                                        bytes.len(),
                                                        now
                                                    ),
                                                );
                                            }
                                            me.push_segment_with_duration(&sid_str, done_ep as u16, done_idx, bytes, Some(done_dur_ms)).await;
                                            maybe_send_quick_advert!(now);
                                            if me.has_init().await {
                                                if let Some(tx) = boot_tx.take() {
                                                    let _ = tx.send(());
                                                } else if let Some((pend_ep, pend_start_seg)) = pending_epoch_reload {
                                                    if pend_ep == done_ep as u16 {
                                                        pending_epoch_reload = None;
                                                        if let Some(ref app) = app_handle {
                                                            use tauri::Emitter;
                                                            let target_seg = select_epoch_reload_target_seg(pend_start_seg, Some(done_idx));
                                                            let start_secs = me.seg_start_secs(target_seg).await;
                                                            let _ = app.emit(
                                                                "stream://epoch-reload",
                                                                build_epoch_reload_payload(&sid_str, pend_ep, start_secs),
                                                            );
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        Ok(AssembleResult::Ignored) => {
                                            // Do NOT update last_any_block_rx_ms when ignored.
                                            // If this block belongs to an active-epoch segment missing SegmentMeta
                                            // (and not already buffered), park it in the bounded orphan buffer and
                                            // immediately ask the host to re-send SegmentMeta via block-0 NACK probe.
                                            if psid == sid_bytes
                                                && (epoch as u16) == active_epoch
                                                && !me.has_segment(seg_idx).await
                                            {
                                                let can_insert_seg = orphan_blocks.contains_key(&seg_idx)
                                                    || orphan_blocks.len() < MAX_ORPHAN_SEGS;
                                                if can_insert_seg
                                                    && orphan_total_bytes.saturating_add(data.len()) <= MAX_ORPHAN_BYTES
                                                {
                                                    let entry = orphan_blocks.entry(seg_idx).or_default();
                                                    if !entry.iter().any(|(bi, _, _)| *bi == block_idx) {
                                                        orphan_total_bytes = orphan_total_bytes.saturating_add(data.len());
                                                        entry.push((block_idx, total_blocks, data));
                                                    }
                                                }
                                                let last_ms = last_seg_nack_ms.get(&seg_idx).copied().unwrap_or(0);
                                                if now.saturating_sub(last_ms) >= 300 {
                                                    last_seg_nack_ms.insert(seg_idx, now);
                                                    let nack_target = if t.peer_addrs_contains(&host_lower) {
                                                        Some(host_lower.clone())
                                                    } else {
                                                        t.list_direct_peers().into_iter().next()
                                                    };
                                                    if let Some(target) = nack_target {
                                                        let _ = t.send_packet(&target, &StreamPacket::NackBitmap {
                                                            session_id: sid_bytes,
                                                            epoch,
                                                            seg_idx,
                                                            start_block: 0,
                                                            bitmap: 0x0001,
                                                        }).await;
                                                    }
                                                }
                                            }
                                        }
                                        Err(e) => {
                                            if e == "block_idx out of bounds"
                                                && psid == sid_bytes
                                                && (epoch as u16) == active_epoch
                                                && !me.has_segment(seg_idx).await
                                            {
                                                // Same-epoch ABR handoff: new-bitrate blocks arrived before the new
                                                // SegmentMeta superseded the stale in-flight geometry. Park blocks for
                                                // the newest total_blocks and probe Host for the updated SegmentMeta.
                                                let can_insert_seg = orphan_blocks.contains_key(&seg_idx)
                                                    || orphan_blocks.len() < MAX_ORPHAN_SEGS;
                                                if can_insert_seg {
                                                    let entry = orphan_blocks.entry(seg_idx).or_default();
                                                    if entry.first().is_some_and(|(_, tb, _)| *tb != total_blocks) {
                                                        let dropped: usize = entry.iter().map(|(_, _, d)| d.len()).sum();
                                                        orphan_total_bytes = orphan_total_bytes.saturating_sub(dropped);
                                                        entry.clear();
                                                    }
                                                    if orphan_total_bytes.saturating_add(data.len()) <= MAX_ORPHAN_BYTES
                                                        && !entry.iter().any(|(bi, _, _)| *bi == block_idx)
                                                    {
                                                        orphan_total_bytes = orphan_total_bytes.saturating_add(data.len());
                                                        entry.push((block_idx, total_blocks, data));
                                                    }
                                                }
                                                let last_ms = last_seg_nack_ms.get(&seg_idx).copied().unwrap_or(0);
                                                if now.saturating_sub(last_ms) >= 300 {
                                                    last_seg_nack_ms.insert(seg_idx, now);
                                                    let nack_target = if t.peer_addrs_contains(&host_lower) {
                                                        Some(host_lower.clone())
                                                    } else {
                                                        t.list_direct_peers().into_iter().next()
                                                    };
                                                    if let Some(target) = nack_target {
                                                        let _ = t.send_packet(&target, &StreamPacket::NackBitmap {
                                                            session_id: sid_bytes,
                                                            epoch,
                                                            seg_idx,
                                                            start_block: 0,
                                                            bitmap: 0x0001,
                                                        }).await;
                                                    }
                                                }
                                            } else if warn_err_count < 5 {
                                                warn_err_count += 1;
                                                log_viewer(
                                                    &logger_clone,
                                                    epilod_core::logging::LogLevel::Warn,
                                                    &format!("seg_asm insert_block error (seg={seg_idx}, b={block_idx}, tb={total_blocks}): {e}"),
                                                );
                                            }
                                        }
                                    }
                                }
                                StreamPacket::FecBlock {
                                    session_id: psid,
                                    epoch,
                                    seg_idx,
                                    start_block,
                                    stride,
                                    count,
                                    total_blocks,
                                    xor_len,
                                    data,
                                } => {
                                    if audio_only_mode.load(std::sync::atomic::Ordering::Acquire) {
                                        continue;
                                    }
                                    match seg_asm.insert_fec_block(
                                        &psid,
                                        epoch,
                                        seg_idx,
                                        start_block,
                                        stride,
                                        count,
                                        total_blocks,
                                        xor_len,
                                        &data,
                                    ) {
                                        Ok(AssembleResult::Pending) => {
                                            last_any_block_rx_ms = now;
                                            if let Some(entry) = in_flight_segs.get_mut(&seg_idx) {
                                                entry.1 = now;
                                            }
                                        }
                                        Ok(AssembleResult::Complete { seg_idx: done_idx, epoch: done_ep, duration_ms: done_dur_ms, bytes }) => {
                                            last_any_block_rx_ms = now;
                                            in_flight_segs.remove(&done_idx);
                                            last_seg_nack_ms.remove(&done_idx);
                                            block_nack_tracker.clear_segment(done_ep, done_idx);
                                            if std::env::var_os("EPILOD_ABR_FORENSICS").is_some() {
                                                let wall_ms = std::time::SystemTime::now()
                                                    .duration_since(std::time::UNIX_EPOCH)
                                                    .unwrap_or_default()
                                                    .as_millis();
                                                eprintln!(
                                                    "[ABR-V wall={wall_ms}ms t={now}ms] SEG-COMPLETE seg={done_idx} ep={done_ep} bytes={}",
                                                    bytes.len(),
                                                );
                                            }
                                            if !first_seg_logged {
                                                first_seg_logged = true;
                                                log_viewer(
                                                    &logger_clone,
                                                    epilod_core::logging::LogLevel::Info,
                                                    &format!(
                                                        "First segment complete via FEC (seg={done_idx}, bytes={}, elapsed={}ms)",
                                                        bytes.len(),
                                                        now
                                                    ),
                                                );
                                            }
                                            me.push_segment_with_duration(&sid_str, done_ep as u16, done_idx, bytes, Some(done_dur_ms)).await;
                                            maybe_send_quick_advert!(now);
                                            if me.has_init().await {
                                                if let Some(tx) = boot_tx.take() {
                                                    let _ = tx.send(());
                                                } else if let Some((pend_ep, pend_start_seg)) = pending_epoch_reload {
                                                    if pend_ep == done_ep as u16 {
                                                        pending_epoch_reload = None;
                                                        if let Some(ref app) = app_handle {
                                                            use tauri::Emitter;
                                                            let target_seg = select_epoch_reload_target_seg(pend_start_seg, Some(done_idx));
                                                            let start_secs = me.seg_start_secs(target_seg).await;
                                                            let _ = app.emit(
                                                                "stream://epoch-reload",
                                                                build_epoch_reload_payload(&sid_str, pend_ep, start_secs),
                                                            );
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        _ => {}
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
                                        if me.buffered_segment_count().await > 0 {
                                            if let Some(tx) = boot_tx.take() {
                                                let _ = tx.send(());
                                            } else if let Some((pend_ep, pend_start_seg)) = pending_epoch_reload {
                                                if pend_ep == active_epoch {
                                                    pending_epoch_reload = None;
                                                    if let Some(ref app) = app_handle {
                                                        use tauri::Emitter;
                                                        let target_seg = select_epoch_reload_target_seg(pend_start_seg, None);
                                                        let start_secs = me.seg_start_secs(target_seg).await;
                                                        let _ = app.emit(
                                                            "stream://epoch-reload",
                                                            build_epoch_reload_payload(&sid_str, pend_ep, start_secs),
                                                        );
                                                    }
                                                }
                                            }
                                        }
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
                                        host_adv_base = None;
                                        audio_init_asm.reset();
                                        seg_asm.reset_epoch(epoch);
                                        audio_seg_asm.reset_epoch(epoch);
                                        in_flight_segs.clear();
                                        orphan_blocks.clear();
                                        orphan_total_bytes = 0;
                                        forwarded_blocks.clear();
                                        last_seg_nack_ms.clear();
                                        block_nack_tracker.clear_below_epoch(epoch);
                                        last_meta_refresh_ms.clear();
                                        me.begin_new_epoch(&sid_str, active_epoch, seg_idx).await;
                                        if let Some(ref init_b) = latest_audio_init {
                                            me.push_init(&sid_str, active_epoch, init_b.clone()).await;
                                        }
                                        if boot_tx.is_none() {
                                            pending_epoch_reload = Some((active_epoch, seg_idx));
                                            pending_epoch_reload_since_ms = now;
                                        }
                                    } else if (epoch as u16) == active_epoch {
                                        let prev_start = me.epoch_start_seg().await;
                                        if me.lower_epoch_start_seg(&sid_str, active_epoch, seg_idx).await
                                            && boot_tx.is_none()
                                            && prev_start.saturating_sub(seg_idx) >= 2
                                        {
                                            pending_epoch_reload = Some((active_epoch, seg_idx));
                                            pending_epoch_reload_since_ms = now;
                                        }
                                    }
                                    if (epoch as u16) == active_epoch && me.has_segment(seg_idx).await {
                                        in_flight_segs.remove(&seg_idx);
                                        continue;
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
                                        in_flight_segs.entry(seg_idx).or_insert((now, now));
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
                                    last_any_block_rx_ms = now;
                                    if let Some(entry) = in_flight_segs.get_mut(&seg_idx) {
                                        entry.1 = now;
                                    }
                                    if let Ok(AssembleResult::Complete { seg_idx: done_idx, epoch: done_ep, duration_ms: done_dur_ms, bytes }) =
                                        audio_seg_asm.insert_block(&psid, epoch, seg_idx, block_idx, total_blocks, &data)
                                    {
                                        in_flight_segs.remove(&done_idx);
                                        last_seg_nack_ms.remove(&done_idx);
                                        me.push_segment_with_duration(&sid_str, done_ep as u16, done_idx, bytes, Some(done_dur_ms)).await;
                                        if me.has_init().await {
                                            if let Some(tx) = boot_tx.take() {
                                                let _ = tx.send(());
                                            } else if let Some((pend_ep, pend_start_seg)) = pending_epoch_reload {
                                                if pend_ep == done_ep as u16 {
                                                    pending_epoch_reload = None;
                                                    if let Some(ref app) = app_handle {
                                                        use tauri::Emitter;
                                                        let target_seg = select_epoch_reload_target_seg(pend_start_seg, Some(done_idx));
                                                        let start_secs = me.seg_start_secs(target_seg).await;
                                                        let _ = app.emit(
                                                            "stream://epoch-reload",
                                                            build_epoch_reload_payload(&sid_str, pend_ep, start_secs),
                                                        );
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                StreamPacket::QualityNotice {
                                    session_id: psid,
                                    target_kbps,
                                    max_height,
                                } => {
                                    if psid == sid_bytes && target_kbps > 0 {
                                        if let Some(ref app) = app_handle {
                                            use tauri::Emitter;
                                            let _ = app.emit(
                                                "stream://bitrate-adapted",
                                                serde_json::json!({
                                                    "bitrateKbps": target_kbps,
                                                    "maxHeight": max_height,
                                                }),
                                            );
                                        }
                                    }
                                }
                                StreamPacket::StreamEof { session_id: psid, epoch, .. }
                                    if psid == sid_bytes =>
                                {
                                    me.mark_eof(&sid_str, epoch as u16).await;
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
        if let Some(rx) = boot_rx {
            // Wait up to 1.2s so the initial mpv load targets the host's real (epoch, start_seg)
            // with init.mp4 + first segment already in RAM.
            let _ = tokio::time::timeout(Duration::from_millis(1_200), rx).await;
        }
        let (settled_epoch, settled_start_secs) = {
            let guard = self.inner.lock().await;
            if let Some(srv) = guard.as_ref() {
                let r = srv.buffer.read().await;
                (r.epoch.max(1), r.epoch_start_secs().max(0.0))
            } else {
                (1u16, initial_playhead.max(0.0))
            }
        };
        let url = format!("http://127.0.0.1:{port}/{settled_epoch}/stream.m3u8");
        Ok((port, token, url, settled_epoch, settled_start_secs))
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
        self.push_segment_with_duration(session_id, epoch, seg_idx, data, None)
            .await;
    }

    pub async fn push_segment_with_duration(
        &self,
        session_id: &str,
        epoch: u16,
        seg_idx: u32,
        data: Vec<u8>,
        duration_ms: Option<u32>,
    ) {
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
            w.insert_segment_with_duration(seg_idx, data, duration_ms);
            let ready_payload = self
                .pending_big_seek()
                .filter(|&target| w.is_buffered(target))
                .map(|target| {
                    let target_seg = w.seg_idx_for_time(target);
                    let gap_skipped = target_seg > w.epoch_start_seg
                        && !w.segments.contains_key(&target_seg.saturating_sub(1));
                    (target, w.session_id.clone(), w.epoch, gap_skipped)
                });
            if ready_payload.is_some() {
                self.set_pending_big_seek(None);
            }
            drop(w);
            notify.notify_waiters();
            if let Some((target, sid_emit, ep_emit, gap_skipped)) = ready_payload {
                if let Some(app) = self
                    .app_handle
                    .read()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone()
                {
                    use tauri::Emitter;
                    let _ = app.emit(
                        "stream://big-seek-ready",
                        serde_json::json!({
                            "targetSecs": target,
                            "sessionId": sid_emit,
                            "epoch": ep_emit,
                            "gapSkipped": gap_skipped,
                        }),
                    );
                }
            }
        }
    }

    /// Atomically checks whether a pending big-seek target is buffered and clears it.
    /// Returns `(target_secs, session_id, epoch, gap_skipped)` so callers can trigger an
    /// immediate `loadfile replace` instead of deadlocking on a missing prior segment.
    pub async fn take_ready_big_seek(&self) -> Option<(f64, String, u16, bool)> {
        let pending = self.pending_big_seek()?;
        let buf = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| Arc::clone(&s.buffer))
        }?;
        let r = buf.read().await;
        if !r.is_buffered(pending) {
            return None;
        }
        let target_seg = r.seg_idx_for_time(pending);
        let gap_skipped = target_seg > r.epoch_start_seg
            && !r.segments.contains_key(&target_seg.saturating_sub(1));
        let out = (pending, r.session_id.clone(), r.epoch, gap_skipped);
        drop(r);
        // Compare-and-clear: don't clobber a newer urgent seek set meanwhile.
        if self.pending_big_seek() == Some(pending) {
            self.set_pending_big_seek(None);
        } else {
            return None;
        }
        Some(out)
    }

    /// Cancels in-flight loopback HTTP long-polls without shutting down the accept loop.
    pub async fn cancel_stale_long_polls(&self) {
        let (notify, cancel_tx) = {
            let guard = self.inner.lock().await;
            let Some(srv) = guard.as_ref() else {
                return;
            };
            (Arc::clone(&srv.notify), srv.cancel_tx.clone())
        };
        let next = cancel_tx.borrow().saturating_add(1);
        if next != u64::MAX {
            let _ = cancel_tx.send(next);
        }
        notify.notify_waiters();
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
                let prev_start = w.epoch_start_seg;
                w.epoch_start_seg = seg_idx;
                // Keep the duration watermark aligned when lowering `epoch_start_seg`
                // before any cap-trimming has advanced `dynamic_dur_floor_seg` past it.
                if w.dynamic_dur_floor_seg == prev_start && w.evicted_dur_delta_secs == 0.0 {
                    w.dynamic_dur_floor_seg = seg_idx;
                }
                let ep_start = w.epoch_start_secs();
                w.playhead_secs = ep_start;
                self.live_playhead_bits
                    .store(ep_start.to_bits(), std::sync::atomic::Ordering::Relaxed);
                return true;
            }
        }
        false
    }

    pub async fn advance_epoch_start_seg(
        &self,
        session_id: &str,
        epoch: u16,
        new_start_seg: u32,
    ) -> bool {
        let (buf, notify) = {
            let guard = self.inner.lock().await;
            let Some(srv) = guard.as_ref() else {
                return false;
            };
            (Arc::clone(&srv.buffer), Arc::clone(&srv.notify))
        };
        let mut w = buf.write().await;
        if w.session_id == session_id && w.epoch == epoch && new_start_seg > w.epoch_start_seg {
            let prev_start = w.epoch_start_seg;
            w.epoch_start_seg = new_start_seg;
            if w.dynamic_dur_floor_seg == prev_start
                && w.evicted_dur_delta_secs == 0.0
                && w.dynamic_seg_durations.is_empty()
            {
                w.dynamic_dur_floor_seg = new_start_seg;
            }
            let ep_start = w.epoch_start_secs();
            w.playhead_secs = ep_start;
            self.live_playhead_bits
                .store(ep_start.to_bits(), std::sync::atomic::Ordering::Relaxed);
            drop(w);
            notify.notify_waiters();
            return true;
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
        self.set_pending_big_seek(None);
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
        Some((
            srv.port,
            srv.token.clone(),
            url,
            r.playlist_epoch_start_secs(),
        ))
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
        *self
            .requested_quality
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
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
        *self.app_handle.write().unwrap_or_else(|e| e.into_inner()) = None;
        self.set_pending_big_seek(None);
        self.urgent_seek_flag
            .store(false, std::sync::atomic::Ordering::Release);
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

async fn wait_stale_epoch_grace(cancel_rx: &mut watch::Receiver<u64>) {
    if *cancel_rx.borrow() == u64::MAX {
        return;
    }
    let deadline = tokio::time::Instant::now() + STALE_EPOCH_GRACE;
    loop {
        if *cancel_rx.borrow() == u64::MAX {
            return;
        }
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        if rem.is_zero() {
            return;
        }
        tokio::select! {
            changed = cancel_rx.changed() => {
                if changed.is_err() || *cancel_rx.borrow() == u64::MAX {
                    return;
                }
            }
            _ = tokio::time::sleep(rem) => return,
        }
    }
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
    loop {
        if *cancel_rx.borrow() == u64::MAX {
            break;
        }
        // Capture the cancel generation per request, not once per connection.
        let initial_gen = *cancel_rx.borrow();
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
                    wait_stale_epoch_grace(&mut cancel_rx).await;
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
                            break Err(("410 Gone", true));
                        }
                        if let Some(init) = r.init_mp4.clone() {
                            break Ok(init);
                        }
                    }
                    if *cancel_rx.borrow() != initial_gen {
                        let wait_grace = *cancel_rx.borrow() != u64::MAX;
                        break Err(("410 Gone", wait_grace));
                    }
                    let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
                    if rem.is_zero() {
                        break Err(("404 Not Found", false));
                    }
                    tokio::select! {
                        _ = notified => {}
                        _ = cancel_rx.changed() => {
                            let wait_grace = *cancel_rx.borrow() != u64::MAX;
                            break Err(("410 Gone", wait_grace));
                        }
                        _ = tokio::time::sleep(rem) => {
                            break Err(("404 Not Found", false));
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
                    Err((status, wait_grace)) => {
                        if status == "410 Gone" && wait_grace {
                            wait_stale_epoch_grace(&mut cancel_rx).await;
                        }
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
                        if r.epoch != req_epoch {
                            break Err(("410 Gone", true));
                        }
                        if seg_idx < r.epoch_start_seg {
                            break Err(("410 Gone", false));
                        }
                        if (r.is_vod || r.eof_reached) && seg_idx >= r.total_segments {
                            break Err(("404 Not Found", false));
                        }
                        if let Some(seg) = r.segments.get(&seg_idx).cloned() {
                            break Ok(seg);
                        }
                    }
                    if *cancel_rx.borrow() != initial_gen {
                        let wait_grace = *cancel_rx.borrow() != u64::MAX;
                        break Err(("410 Gone", wait_grace));
                    }
                    let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
                    if rem.is_zero() {
                        break Err(("404 Not Found", false));
                    }
                    tokio::select! {
                        _ = notified => {}
                        _ = cancel_rx.changed() => {
                            let wait_grace = *cancel_rx.borrow() != u64::MAX;
                            break Err(("410 Gone", wait_grace));
                        }
                        _ = tokio::time::sleep(rem) => {
                            break Err(("404 Not Found", false));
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
                    Err((status, wait_grace)) => {
                        if status == "410 Gone" && wait_grace {
                            wait_stale_epoch_grace(&mut cancel_rx).await;
                        }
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

/// Global runtime gate for `CAP_VIEWER_AV1` advertisement (O16b Phase 1/2).
/// Defaults conservatively to `false` until verified by an actual playback-stack decode
/// probe; cleared immediately on runtime AV1 decode failure.
static VIEWER_AV1_DECODE_SUPPORTED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
static VIEWER_AV1_PROBE_STARTED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
static VIEWER_AV1_WITHDRAWN: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
static VIEWER_AV1_PROBE_CACHE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

/// Atomically claims ownership of starting the single process-wide AV1 decode probe.
pub(crate) fn try_claim_av1_probe_start(started: &std::sync::atomic::AtomicBool) -> bool {
    started
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::AcqRel,
            std::sync::atomic::Ordering::Acquire,
        )
        .is_ok()
}

/// Applies a probe result without allowing a late `true` to override an explicit withdrawal.
pub(crate) fn apply_av1_probe_result_with_flags(
    ok: bool,
    withdrawn: &std::sync::atomic::AtomicBool,
    supported: &std::sync::atomic::AtomicBool,
) -> bool {
    let effective = ok && !withdrawn.load(std::sync::atomic::Ordering::Acquire);
    supported.store(effective, std::sync::atomic::Ordering::Release);
    effective
}

#[inline]
fn current_viewer_cap_bits() -> u32 {
    epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS
        | if av1_decode_supported() {
            epilod_core::p2p_stream::CAP_VIEWER_AV1
        } else {
            0
        }
}

pub fn av1_decode_supported() -> bool {
    VIEWER_AV1_DECODE_SUPPORTED.load(std::sync::atomic::Ordering::Acquire)
}

#[cfg(test)]
pub(crate) fn clear_av1_withdrawn_for_test() {
    VIEWER_AV1_WITHDRAWN.store(false, std::sync::atomic::Ordering::Release);
}

pub fn set_av1_decode_supported(supported: bool) {
    if !supported {
        VIEWER_AV1_WITHDRAWN.store(true, std::sync::atomic::Ordering::Release);
    } else {
        VIEWER_AV1_WITHDRAWN.store(false, std::sync::atomic::Ordering::Release);
    }
    VIEWER_AV1_DECODE_SUPPORTED.store(supported, std::sync::atomic::Ordering::Release);
}

/// Resolves bundled `ffmpeg.exe` and `mpv.exe` relative to the current executable.
fn resolve_bundled_av1_probe_bins() -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    for rel in ["resources/mpv", "mpv"] {
        let base = dir.join(rel);
        let ff = base.join("ffmpeg.exe");
        let mpv = base.join("mpv.exe");
        if ff.exists() && mpv.exists() {
            return Some((ff, mpv));
        }
    }
    None
}

/// Spawns `probe_viewer_av1_decode_once` in the background without blocking startup,
/// joining, playback, or initial `PeerCaps` transmission (O16b Phase 2).
pub fn spawn_viewer_av1_decode_probe_if_needed() {
    if VIEWER_AV1_PROBE_CACHE.get().is_some() {
        return;
    }
    let Some((ff, mpv)) = resolve_bundled_av1_probe_bins() else {
        return;
    };
    if !try_claim_av1_probe_start(&VIEWER_AV1_PROBE_STARTED) {
        return;
    }
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(async move {
            let _ = probe_viewer_av1_decode_once(&ff, &mpv).await;
        });
    } else {
        // No active runtime: release start guard without enabling AV1.
        VIEWER_AV1_PROBE_STARTED.store(false, std::sync::atomic::Ordering::Release);
    }
}

/// Real playback-stack AV1 decode probe (O16b Phase 2).
///
/// Generates a tiny 6-frame `64x64` AV1 fMP4 sample with `ffmpeg_exe` (`libsvtav1`),
/// decodes it to EOF with bundled `mpv_exe` (`--vo=null --ao=null`), cleans up the
/// temp file unconditionally, caches the outcome in `VIEWER_AV1_PROBE_CACHE`, and
/// fails closed (`false`) on missing binaries, timeout, or any non-zero exit status.
#[cfg_attr(not(test), allow(dead_code))]
pub async fn probe_viewer_av1_decode_once(
    ffmpeg_exe: &std::path::Path,
    mpv_exe: &std::path::Path,
) -> bool {
    if let Some(&cached) = VIEWER_AV1_PROBE_CACHE.get() {
        return apply_av1_probe_result_with_flags(
            cached,
            &VIEWER_AV1_WITHDRAWN,
            &VIEWER_AV1_DECODE_SUPPORTED,
        );
    }
    let ok = run_viewer_av1_decode_probe(ffmpeg_exe, mpv_exe).await;
    let _ = VIEWER_AV1_PROBE_CACHE.set(ok);
    apply_av1_probe_result_with_flags(ok, &VIEWER_AV1_WITHDRAWN, &VIEWER_AV1_DECODE_SUPPORTED)
}

pub async fn run_viewer_av1_decode_probe(
    ffmpeg_exe: &std::path::Path,
    mpv_exe: &std::path::Path,
) -> bool {
    if !ffmpeg_exe.exists() || !mpv_exe.exists() {
        return false;
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let sample = std::env::temp_dir().join(format!(
        "epilod-av1-probe-{}-{stamp}.mp4",
        std::process::id()
    ));

    let mut enc = tokio::process::Command::new(ffmpeg_exe);
    enc.args([
        "-y",
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=64x64:r=24:d=0.25",
        "-frames:v",
        "6",
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "libsvtav1",
        "-preset",
        "12",
        "-g",
        "6",
        "-tag:v",
        "av01",
        "-f",
        "mp4",
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
    ])
    .arg(&sample)
    .stdin(std::process::Stdio::null())
    .stdout(std::process::Stdio::null())
    .stderr(std::process::Stdio::null())
    .kill_on_drop(true);
    #[cfg(windows)]
    enc.creation_flags(0x0800_0000);

    let enc_ok = matches!(
        tokio::time::timeout(std::time::Duration::from_secs(2), enc.status()).await,
        Ok(Ok(s)) if s.success()
    ) && sample.exists();

    let dec_ok = if enc_ok {
        let mut dec = tokio::process::Command::new(mpv_exe);
        dec.args([
            "--no-config",
            "--vo=null",
            "--ao=null",
            "--msg-level=all=error",
        ])
        .arg(&sample)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
        #[cfg(windows)]
        dec.creation_flags(0x0800_0000);

        matches!(
            tokio::time::timeout(std::time::Duration::from_secs(2), dec.status()).await,
            Ok(Ok(s)) if s.success()
        )
    } else {
        false
    };

    let _ = std::fs::remove_file(&sample);
    dec_ok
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

    fn mk_box(fourcc: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let len = (body.len() + 8) as u32;
        let mut out = Vec::with_capacity(len as usize);
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(fourcc);
        out.extend_from_slice(body);
        out
    }

    fn mk_init_single_track(track_id: u32, timescale: u32) -> Vec<u8> {
        let mut tkhd = vec![0u8; 84];
        tkhd[12..16].copy_from_slice(&track_id.to_be_bytes());
        let mut mdhd = vec![0u8; 24];
        mdhd[12..16].copy_from_slice(&timescale.to_be_bytes());
        let mut hdlr = vec![0u8; 24];
        hdlr[8..12].copy_from_slice(b"vide");
        let mut mdia = mk_box(b"mdhd", &mdhd);
        mdia.extend_from_slice(&mk_box(b"hdlr", &hdlr));
        let mut trak_body = mk_box(b"tkhd", &tkhd);
        trak_body.extend_from_slice(&mk_box(b"mdia", &mdia));
        mk_box(b"moov", &mk_box(b"trak", &trak_body))
    }

    fn mk_moof_tfdt_v1(track_id: u32, tfdt_ticks: u64) -> Vec<u8> {
        let mut tfhd = vec![0u8; 8];
        tfhd[4..8].copy_from_slice(&track_id.to_be_bytes());
        let mut tfdt = vec![0u8; 12];
        tfdt[0] = 1;
        tfdt[4..12].copy_from_slice(&tfdt_ticks.to_be_bytes());
        let mut traf_body = mk_box(b"tfhd", &tfhd);
        traf_body.extend_from_slice(&mk_box(b"tfdt", &tfdt));
        let mut out = mk_box(b"moof", &mk_box(b"traf", &traf_body));
        out.extend_from_slice(&mk_box(b"mdat", b"DATA"));
        out
    }

    #[test]
    fn variable_gop_tfdt_offset_keeps_playlist_and_movie_time_accurate() {
        let mut buf = StreamViewerBuffer::new(ViewerSessionMeta {
            session_id: "remux1".into(),
            epoch: 2,
            epoch_start_seg: 200,
            seg_duration_secs: 3.005,
            seg_durations_override: None,
            total_segments: 400,
            is_vod: true,
        });
        buf.set_init(mk_init_single_track(1, 24_000));
        buf.insert_segment(200, mk_moof_tfdt_v1(1, 712 * 24_000));
        buf.insert_segment(201, mk_moof_tfdt_v1(1, 715 * 24_000));
        assert!((buf.playlist_epoch_start_secs() - 601.0).abs() < 0.01);
        assert!((buf.epoch_start_secs() - 712.0).abs() < 0.01);
        assert!(buf.is_buffered(713.0));
        assert!(buf.buffered_ahead_ms(712.5) >= 3_000);
    }

    #[tokio::test]
    async fn pending_big_seek_clears_on_target_segment_and_epoch_bump() {
        let ctrl = StreamViewerController::new();
        let (_port, _token) = ctrl
            .start_session(ViewerSessionMeta {
                session_id: "bs1".into(),
                epoch: 1,
                epoch_start_seg: 0,
                seg_duration_secs: 3.0,
                seg_durations_override: None,
                total_segments: 10,
                is_vod: true,
            })
            .await
            .unwrap();
        ctrl.push_init("bs1", 1, b"INIT".to_vec()).await;
        ctrl.push_segment("bs1", 1, 0, b"S0".to_vec()).await;
        ctrl.set_pending_big_seek(Some(4.0));
        assert_eq!(ctrl.pending_big_seek(), Some(4.0));
        // Pushing target segment (seg_1 covers 3..6s, predecessor seg_0 exists) clears pending seek.
        ctrl.push_segment("bs1", 1, 1, b"S1".to_vec()).await;
        assert_eq!(ctrl.pending_big_seek(), None);
        // Epoch bump also clears any pending big seek.
        ctrl.set_pending_big_seek(Some(12.0));
        assert!(ctrl.begin_new_epoch("bs1", 2, 4).await);
        assert_eq!(ctrl.pending_big_seek(), None);
        ctrl.stop().await;
    }

    #[test]
    fn buffered_ahead_subtracts_intra_segment_offset_and_is_buffered_requires_init() {
        let mut buf = StreamViewerBuffer::new(ViewerSessionMeta {
            session_id: "buf1".into(),
            epoch: 1,
            epoch_start_seg: 2,
            seg_duration_secs: 3.0,
            seg_durations_override: None,
            total_segments: 10,
            is_vod: true,
        });
        buf.insert_segment(2, b"S2".to_vec());
        buf.insert_segment(3, b"S3".to_vec());
        // Missing init.mp4 must report not buffered so mpv never opens an uninitialized stream.
        assert!(!buf.is_buffered(6.5));
        buf.set_init(b"INIT".to_vec());
        // Single segment present (no predecessor required) is buffered once init.mp4 is ready.
        assert!(buf.is_buffered(6.5));
        assert!(buf.is_buffered(9.1));
        assert!(!buf.is_buffered(3.0));
        // seg_2 covers [6.0, 9.0), seg_3 covers [9.0, 12.0). At 8.0s, 1.0s left in seg_2 + 3.0s in seg_3 = 4000ms.
        assert_eq!(buf.buffered_ahead_ms(8.0), 4_000);
        assert_eq!(buf.buffered_ahead_ms(9.5), 2_500);
        assert_eq!(buf.buffered_ahead_ms(12.5), 0);
    }

    #[tokio::test]
    async fn mixed_version_peer_caps_relay_and_star_unicast_local_harness() {
        use crate::p2p::StreamTransportHandle;
        use epilod_core::ed25519::ed25519_sign;
        use epilod_core::p2p::P2pIdentity;
        use epilod_core::p2p_stream::{
            sign_peer_caps_relay, StreamPacket, PEER_CAPS_ORIGIN_HOST, PEER_CAPS_ORIGIN_VIEWER,
            PEER_CAPS_VERSION_V1, STATE_HOST_STAR_UNICAST, STATE_VIEWER_AUDIO_ONLY,
        };
        use tokio::net::UdpSocket;

        // Topology: Host <-> A (viewer under test) <-> B (target viewer, NOT reachable by Host).
        let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let sock_a = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let sock_b = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let addr_a = sock_a.local_addr().unwrap();
        let addr_b = sock_b.local_addr().unwrap();
        let addr_h = sock_h.local_addr().unwrap();

        let id_h = P2pIdentity::generate();
        let id_a = P2pIdentity::generate();
        let id_b = P2pIdentity::generate();
        let host_seed = [0x77u8; 32];
        let (host_pub, _) = ed25519_sign(&host_seed, b"caps-harness");
        let room = "caps-harness-room";
        let sid_hex = "0102030405060708090a0b0c0d0e0f10".to_string();
        let sid_bytes = decode_hex_16(&sid_hex);

        let th_h = Arc::new(StreamTransportHandle::new(0));
        let th_a = Arc::new(StreamTransportHandle::new(0));
        let th_b = Arc::new(StreamTransportHandle::new(0));
        for th in [&th_h, &th_a, &th_b] {
            *th.wire_room.write().unwrap() = room.to_string();
        }
        *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
        th_h.set_sock_v4(Some(Arc::clone(&sock_h)));
        th_a.set_sock_v4(Some(Arc::clone(&sock_a)));
        th_b.set_sock_v4(Some(Arc::clone(&sock_b)));

        let c_ha = id_h
            .try_establish_stream_with_psk(id_a.pubkey, id_a.session_id, None)
            .unwrap();
        let c_ah = id_a
            .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
            .unwrap();
        let c_ab = id_a
            .try_establish_stream_with_psk(id_b.pubkey, id_b.session_id, None)
            .unwrap();
        let c_ba = id_b
            .try_establish_stream_with_psk(id_a.pubkey, id_a.session_id, None)
            .unwrap();
        th_h.register_peer("viewer_a", c_ha, None);
        th_h.set_peer_addr("viewer_a", addr_a);
        th_a.register_peer("host", c_ah, Some(host_pub));
        th_a.set_peer_addr("host", addr_h);
        th_a.register_peer("viewer_b", c_ab, None);
        th_a.set_peer_addr("viewer_b", addr_b);
        th_b.register_peer("viewer_a", c_ba, None);
        th_b.set_peer_addr("viewer_a", addr_a);

        // Assign canonical slots on A (viewer_a=1, viewer_b=2, host=3).
        let slot_b = th_a.assign_or_get_slot("viewer_b");
        let _slot_h = th_a.assign_or_get_slot("host");

        let th_a_rx = Arc::clone(&th_a);
        let sa_rx = Arc::clone(&sock_a);
        let rx_a = tokio::spawn(async move {
            let t0 = std::time::Instant::now();
            let mut buf = [0u8; 2048];
            while let Ok((n, src)) = sa_rx.recv_from(&mut buf).await {
                th_a_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
            }
        });

        let va = Arc::new(StreamViewerController::new());
        va.attach_transport(Arc::clone(&th_a));
        let _ = va
            .start_p2p_viewer(
                sid_hex.clone(),
                "host".into(),
                Some(12.0),
                Some(3000),
                None,
                None,
            )
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(80)).await;

        // 1. Old Host + New Viewer (no PeerCaps sent) with Host advertising reachability only to A:
        // Send a raw unsigned PeerCaps inside RelayForward from Host -> A MUST NOT forward it raw to B!
        let raw_host_caps = StreamPacket::PeerCaps {
            session_id: sid_bytes,
            caps_version: PEER_CAPS_VERSION_V1,
            cap_bits: 0,
            state_bits: STATE_HOST_STAR_UNICAST,
        };
        th_h.send_packet(
            "viewer_a",
            &StreamPacket::RelayForward {
                target_slot: slot_b,
                origin_slot: 0,
                payload: raw_host_caps.encode().unwrap(),
            },
        )
        .await
        .unwrap();

        // 2. Host sends a signed PeerCapsRelay for HOST -> A MUST forward PeerCapsRelay intact to B!
        let h_sig = sign_peer_caps_relay(
            &host_seed,
            room,
            &sid_bytes,
            PEER_CAPS_ORIGIN_HOST,
            "",
            PEER_CAPS_VERSION_V1,
            0,
            STATE_HOST_STAR_UNICAST,
        )
        .unwrap();
        let signed_host_relay = StreamPacket::PeerCapsRelay {
            session_id: sid_bytes,
            origin_role: PEER_CAPS_ORIGIN_HOST,
            origin_peer: String::new(),
            caps_version: PEER_CAPS_VERSION_V1,
            cap_bits: 0,
            state_bits: STATE_HOST_STAR_UNICAST,
            host_sig: h_sig,
        };
        th_h.send_packet(
            "viewer_a",
            &StreamPacket::RelayForward {
                target_slot: slot_b,
                origin_slot: 0,
                payload: signed_host_relay.encode().unwrap(),
            },
        )
        .await
        .unwrap();

        let mut raw_seen = false;
        let mut signed_relay_seen = false;
        let deadline = tokio::time::Instant::now() + Duration::from_millis(600);
        let mut buf = [0u8; 2048];
        while tokio::time::Instant::now() < deadline && !signed_relay_seen {
            if let Ok(Ok((n, src))) =
                tokio::time::timeout(Duration::from_millis(100), sock_b.recv_from(&mut buf)).await
            {
                if let Some((from, pkt)) = th_b.open_from_addr(src, &buf[..n]) {
                    assert_eq!(from, "viewer_a");
                    match pkt {
                        StreamPacket::PeerCaps { state_bits, .. }
                            if (state_bits & STATE_HOST_STAR_UNICAST) != 0 =>
                        {
                            raw_seen = true;
                        }
                        StreamPacket::PeerCapsRelay {
                            origin_role: PEER_CAPS_ORIGIN_HOST,
                            origin_peer,
                            state_bits,
                            ..
                        } if origin_peer.is_empty()
                            && (state_bits & STATE_HOST_STAR_UNICAST) != 0 =>
                        {
                            signed_relay_seen = true;
                        }
                        _ => {}
                    }
                }
            }
        }
        assert!(
            !raw_seen,
            "A must never forward raw unsigned PeerCaps from Host to B"
        );
        assert!(
            signed_relay_seen,
            "A must forward host-signed PeerCapsRelay intact to B"
        );

        // 3. Stale session_id PeerCapsRelay and PeerCapsViewer with mismatched origin are ignored cleanly.
        let stale_sid = [0x99u8; 16];
        let stale_sig = sign_peer_caps_relay(
            &host_seed,
            room,
            &stale_sid,
            PEER_CAPS_ORIGIN_VIEWER,
            "viewer_b",
            PEER_CAPS_VERSION_V1,
            0,
            STATE_VIEWER_AUDIO_ONLY,
        )
        .unwrap();
        let _ = th_h
            .send_packet(
                "viewer_a",
                &StreamPacket::PeerCapsRelay {
                    session_id: stale_sid,
                    origin_role: PEER_CAPS_ORIGIN_VIEWER,
                    origin_peer: "viewer_b".into(),
                    caps_version: PEER_CAPS_VERSION_V1,
                    cap_bits: 0,
                    state_bits: STATE_VIEWER_AUDIO_ONLY,
                    host_sig: stale_sig,
                },
            )
            .await;

        va.stop().await;
        rx_a.abort();
    }

    #[tokio::test]
    async fn same_epoch_abr_replacement_triggers_meta_refresh_and_completes_sha256() {
        use crate::p2p::StreamTransportHandle;
        use epilod_core::ed25519::ed25519_sign;
        use epilod_core::p2p::P2pIdentity;
        use epilod_core::p2p_stream::{
            expected_block_count, sha256_bytes as sha256_32, sign_segment_header, StreamPacket,
            StreamSegmentHeader, STREAM_BLOCK_PAYLOAD_BYTES,
        };
        use std::sync::Arc;
        use std::time::Duration;

        let room = "meta-refresh-room";
        let sid_hex = "42424242424242424242424242424242".to_string();
        let sid = decode_hex_16(&sid_hex);
        let epoch = 1u32;
        let seg_idx = 1u32;
        let host_seed = [0x17u8; 32];
        let (host_pub, _) = ed25519_sign(&host_seed, b"meta-refresh-harness");

        let sock_h = Arc::new(tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let sock_v = Arc::new(tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let addr_h = sock_h.local_addr().unwrap();
        let addr_v = sock_v.local_addr().unwrap();

        let id_h = P2pIdentity::generate();
        let id_v = P2pIdentity::generate();
        let th_h = Arc::new(StreamTransportHandle::new(0));
        let th_v = Arc::new(StreamTransportHandle::new(0));
        for th in [&th_h, &th_v] {
            *th.wire_room.write().unwrap() = room.to_string();
        }
        *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
        th_h.set_sock_v4(Some(Arc::clone(&sock_h)));
        th_v.set_sock_v4(Some(Arc::clone(&sock_v)));
        let c_hv = id_h
            .try_establish_stream_with_psk(id_v.pubkey, id_v.session_id, None)
            .unwrap();
        let c_vh = id_v
            .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
            .unwrap();
        th_h.register_peer("viewer_b", c_hv, None);
        th_h.set_peer_addr("viewer_b", addr_v);
        th_v.register_peer("host", c_vh, Some(host_pub));
        th_v.set_peer_addr("host", addr_h);

        let rx_task = {
            let th_v = Arc::clone(&th_v);
            let sock_v = Arc::clone(&sock_v);
            tokio::spawn(async move {
                let t0 = std::time::Instant::now();
                let mut buf = [0u8; 2048];
                while let Ok((n, src)) = sock_v.recv_from(&mut buf).await {
                    th_v.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
                }
            })
        };

        let v = Arc::new(StreamViewerController::new());
        v.attach_transport(Arc::clone(&th_v));
        let _ = v
            .start_p2p_viewer(sid_hex, "host".into(), Some(12.0), Some(3000), None, None)
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(80)).await;

        let make_signed_meta = |data: &[u8]| {
            let sha = sha256_32(data);
            let total_blocks = expected_block_count(data.len() as u32).unwrap();
            let hdr = StreamSegmentHeader {
                wire_room: room.to_string(),
                session_id: sid,
                epoch,
                seg_idx,
                byte_len: data.len() as u32,
                duration_ms: 3_000,
                sha256: sha,
            };
            let sig = sign_segment_header(&host_seed, &hdr).unwrap();
            (
                StreamPacket::SegmentMeta {
                    session_id: sid,
                    epoch,
                    seg_idx,
                    total_len: data.len() as u32,
                    duration_ms: 3_000,
                    total_blocks,
                    sha256: sha,
                    sig,
                },
                total_blocks,
                sha,
            )
        };

        // 1. Old metadata with 291 blocks + 2. Partial old block 0/291.
        let old_data = vec![0xAAu8; 291 * STREAM_BLOCK_PAYLOAD_BYTES];
        let (old_meta, old_total, _) = make_signed_meta(&old_data);
        assert_eq!(old_total, 291);
        th_h.send_packet("viewer_b", &old_meta).await.unwrap();
        th_h.send_packet(
            "viewer_b",
            &StreamPacket::Block {
                session_id: sid,
                epoch,
                seg_idx,
                block_idx: 0,
                total_blocks: old_total,
                data: old_data[..STREAM_BLOCK_PAYLOAD_BYTES].to_vec(),
            },
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;

        // 3. Same-epoch replacement with 43 blocks + 4. Send new block 1/43 before new SegmentMeta.
        let new_data = vec![0x55u8; 43 * STREAM_BLOCK_PAYLOAD_BYTES];
        let (new_meta, new_total, new_sha) = make_signed_meta(&new_data);
        assert_eq!(new_total, 43);
        th_h.send_packet(
            "viewer_b",
            &StreamPacket::Block {
                session_id: sid,
                epoch,
                seg_idx,
                block_idx: 1,
                total_blocks: new_total,
                data: new_data[STREAM_BLOCK_PAYLOAD_BYTES..2 * STREAM_BLOCK_PAYLOAD_BYTES].to_vec(),
            },
        )
        .await
        .unwrap();

        // 5. Verify Viewer sends meta-refresh NackBitmap(start_block=0, bitmap=0x0001).
        let mut saw_refresh = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        let mut buf = [0u8; 2048];
        while tokio::time::Instant::now() < deadline && !saw_refresh {
            if let Ok(Ok((n, src))) =
                tokio::time::timeout(Duration::from_millis(120), sock_h.recv_from(&mut buf)).await
            {
                if let Some((from, pkt)) = th_h.open_from_addr(src, &buf[..n]) {
                    if from == "viewer_b" {
                        if let StreamPacket::NackBitmap {
                            seg_idx: r_seg,
                            start_block: 0,
                            bitmap: 1,
                            ..
                        } = pkt
                        {
                            if r_seg == seg_idx {
                                saw_refresh = true;
                            }
                        }
                    }
                }
            }
        }
        assert!(
            saw_refresh,
            "Viewer must send NackBitmap(start_block=0, bitmap=1) meta-refresh after total_blocks mismatch"
        );

        // 6. Host resends new 43-block SegmentMeta + 7. all 43 blocks -> Viewer completes & verifies SHA-256.
        th_h.send_packet("viewer_b", &new_meta).await.unwrap();
        for (bidx, chunk) in new_data.chunks(STREAM_BLOCK_PAYLOAD_BYTES).enumerate() {
            th_h.send_packet(
                "viewer_b",
                &StreamPacket::Block {
                    session_id: sid,
                    epoch,
                    seg_idx,
                    block_idx: bidx as u16,
                    total_blocks: new_total,
                    data: chunk.to_vec(),
                },
            )
            .await
            .unwrap();
        }
        let mut completed = None;
        let complete_deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while tokio::time::Instant::now() < complete_deadline {
            if let Some(bytes) = v.get_buffered_segment(seg_idx).await {
                completed = Some(bytes);
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let got = completed.expect("Viewer must complete replacement 43-block segment");
        assert_eq!(got.len(), new_data.len());
        assert_eq!(sha256_32(&got), new_sha);

        v.stop().await;
        rx_task.abort();
    }

    #[test]
    fn block_nack_tracker_selective_retry_isolation_and_pruning() {
        let mut t = BlockNackTracker::new();
        let ep = 1u32;
        let seg = 2u32;

        // 1. Newly discovered block is ignored when baseline allow_new=false.
        assert_eq!(
            t.phase(ep, seg, 110, 1_000, 240),
            BlockNackPhase::NeverRequested
        );
        assert_eq!(
            t.select_nack_bitmap(ep, seg, &[110, 112], 1_000, false, 240, 32),
            None
        );

        // 2. First NACK requests both 110 and 112 when allow_new=true.
        let got = t
            .select_nack_bitmap(ep, seg, &[110, 112], 1_000, true, 240, 32)
            .expect("first NACK");
        assert_eq!(got, (110, 0b101));
        assert_eq!(
            t.phase(ep, seg, 110, 1_100, 240),
            BlockNackPhase::RequestPending
        );
        assert_eq!(
            t.phase(ep, seg, 112, 1_100, 240),
            BlockNackPhase::RequestPending
        );

        // 3. In-flight retransmission is NOT duplicated while pending.
        assert_eq!(
            t.select_nack_bitmap(ep, seg, &[110, 112], 1_200, true, 240, 32),
            None
        );

        // 4. New sibling block 115 arrives while 110/112 are pending -> only 115 sent if allow_new.
        let sib = t
            .select_nack_bitmap(ep, seg, &[110, 112, 115], 1_210, true, 240, 32)
            .expect("sibling only");
        assert_eq!(sib, (115, 0b1));

        // 5. At t=1240, 110 & 112 are RetryEligible while sibling 115 is still RequestPending!
        assert_eq!(
            t.phase(ep, seg, 110, 1_240, 240),
            BlockNackPhase::RetryEligible
        );
        assert_eq!(
            t.phase(ep, seg, 115, 1_240, 240),
            BlockNackPhase::RequestPending
        );
        let retry = t
            .select_nack_bitmap(ep, seg, &[110, 112, 115], 1_240, false, 240, 32)
            .expect("only timed-out blocks retried");
        assert_eq!(retry, (110, 0b101));

        // 6. Block 112 recovers -> never requested again; 110 survives 3 consecutive drops.
        t.mark_recovered(ep, seg, 112);
        let retry2 = t
            .select_nack_bitmap(ep, seg, &[110, 115], 1_480, false, 240, 32)
            .expect("retry 110 and 115");
        assert_eq!(retry2, (110, (1u64 << 0) | (1u64 << 5)));
        let retry3 = t
            .select_nack_bitmap(ep, seg, &[110], 1_720, false, 240, 32)
            .expect("3rd attempt for 110");
        assert_eq!(retry3, (110, 0b1));

        // 7. High RTT (300ms) respects larger timeout bound.
        assert_eq!(
            t.phase(ep, seg, 110, 1_960, 360),
            BlockNackPhase::RequestPending
        );
        assert_eq!(
            t.phase(ep, seg, 110, 2_080, 360),
            BlockNackPhase::RetryEligible
        );

        // 8. Segment completion and epoch reset prune all associated state cleanly.
        t.clear_segment(ep, seg);
        assert_eq!(t.len(), 0);
        t.select_nack_bitmap(1, 5, &[1], 2_100, true, 240, 32);
        t.select_nack_bitmap(2, 5, &[1], 2_100, true, 240, 32);
        assert_eq!(t.len(), 2);
        t.clear_below_epoch(2);
        assert_eq!(t.len(), 1);
        t.clear();
        assert_eq!(t.len(), 0);
    }

    #[test]
    fn o16b_p1_viewer_probe_start_guard_and_withdrawal_latch() {
        use std::sync::atomic::{AtomicBool, Ordering};

        // 1. Two rapid startup calls produce at most one probe task/process.
        let started = AtomicBool::new(false);
        assert!(try_claim_av1_probe_start(&started));
        assert!(!try_claim_av1_probe_start(&started));
        assert!(!try_claim_av1_probe_start(&started));

        // 2. Late successful probe cannot override an explicit capability withdrawal.
        let withdrawn = AtomicBool::new(true);
        let supported = AtomicBool::new(false);
        assert!(!apply_av1_probe_result_with_flags(
            true, &withdrawn, &supported
        ));
        assert!(!supported.load(Ordering::Acquire));

        // 3. Probe failure remains fail-closed even when not withdrawn.
        withdrawn.store(false, Ordering::Release);
        assert!(!apply_av1_probe_result_with_flags(
            false, &withdrawn, &supported
        ));
        assert!(!supported.load(Ordering::Acquire));

        // 4. Legitimate probe success sets supported when not withdrawn.
        assert!(apply_av1_probe_result_with_flags(
            true, &withdrawn, &supported
        ));
        assert!(supported.load(Ordering::Acquire));
    }

    #[tokio::test]
    async fn o16b_phase2_viewer_av1_probe_fails_closed_on_missing_and_verifies_bundled_stack() {
        let prev = av1_decode_supported();
        set_av1_decode_supported(false);
        assert!(!av1_decode_supported());

        // Missing binaries always fail closed.
        let missing = std::path::Path::new("nonexistent-epilod-bin-o16b.exe");
        assert!(!run_viewer_av1_decode_probe(missing, missing).await);

        // Capability toggle / withdrawal works atomically.
        set_av1_decode_supported(true);
        assert!(av1_decode_supported());
        set_av1_decode_supported(false);
        assert!(!av1_decode_supported());

        // Verify real bundled ffmpeg + mpv decode probe when present.
        let ff = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("mpv")
            .join("ffmpeg.exe");
        let mpv = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("mpv")
            .join("mpv.exe");
        if ff.exists() && mpv.exists() {
            let t0 = std::time::Instant::now();
            let ok = run_viewer_av1_decode_probe(&ff, &mpv).await;
            let ms = t0.elapsed().as_millis();
            eprintln!("[O16B-P2 PROBE] bundled ok={ok} elapsed={ms}ms");
            assert!(ok, "bundled ffmpeg+mpv AV1 decode probe should succeed");
        }
        set_av1_decode_supported(prev);
    }

    #[test]
    fn dynamic_seg_durations_handle_variable_gop_ooo_mid_join_invalid_epoch_and_eviction() {
        let mut buf = StreamViewerBuffer::new(ViewerSessionMeta {
            session_id: "o7a-test".into(),
            epoch: 1,
            epoch_start_seg: 0,
            seg_duration_secs: 3.0,
            seg_durations_override: None,
            total_segments: 0,
            is_vod: false,
        });

        // 1. Out-of-order mixed durations: seg=2 (2.5s), seg=0 (1.8s), seg=1 (4.2s).
        buf.insert_segment_with_duration(2, vec![2; 16], Some(2_500));
        buf.insert_segment_with_duration(0, vec![0; 16], Some(1_800));
        buf.insert_segment_with_duration(1, vec![1; 16], Some(4_200));

        assert!((buf.seg_duration_at(0) - 1.8).abs() < 1e-6);
        assert!((buf.seg_duration_at(1) - 4.2).abs() < 1e-6);
        assert!((buf.seg_duration_at(2) - 2.5).abs() < 1e-6);
        assert!((buf.max_seg_duration() - 4.2).abs() < 1e-6);
        assert!((buf.seg_start_secs(0) - 0.0).abs() < 1e-6);
        assert!((buf.seg_start_secs(1) - 1.8).abs() < 1e-6);
        assert!((buf.seg_start_secs(2) - 6.0).abs() < 1e-6);
        assert_eq!(buf.seg_idx_for_time(0.5), 0);
        assert_eq!(buf.seg_idx_for_time(2.0), 1);
        assert_eq!(buf.seg_idx_for_time(6.1), 2);
        // Total buffered ahead from 0.0 = 1.8 + 4.2 + 2.5 = 8.5s.
        assert_eq!(buf.buffered_ahead_ms(0.0), 8_500);
        assert_eq!(buf.buffered_ahead_ms(1.8), 6_700);

        let pl = buf.build_hls_playlist();
        assert!(pl.contains("#EXT-X-TARGETDURATION:5\n"));
        assert!(pl.contains("#EXTINF:1.800000,\n"));
        assert!(pl.contains("#EXTINF:4.200000,\n"));
        assert!(pl.contains("#EXTINF:2.500000,\n"));

        // 2. Invalid durations (0, <100ms, >10_000ms) fall back cleanly to session default (3.0s).
        buf.insert_segment_with_duration(3, vec![3; 16], Some(0));
        buf.insert_segment_with_duration(4, vec![4; 16], Some(50));
        buf.insert_segment_with_duration(5, vec![5; 16], Some(25_000));
        assert!((buf.seg_duration_at(3) - 3.0).abs() < 1e-6);
        assert!((buf.seg_duration_at(4) - 3.0).abs() < 1e-6);
        assert!((buf.seg_duration_at(5) - 3.0).abs() < 1e-6);
        assert!(!buf.dynamic_seg_durations.contains_key(&3));
        assert!(!buf.dynamic_seg_durations.contains_key(&4));
        assert!(!buf.dynamic_seg_durations.contains_key(&5));

        // 3. Eviction removes media bytes ONLY — historical durations & later timestamps stay exact!
        let start1_before = buf.seg_start_secs(1);
        let start2_before = buf.seg_start_secs(2);
        let pl_before = buf.build_hls_playlist();
        buf.playhead_secs = 20.0;
        buf.set_in_flight_bytes(MAX_VIEWER_RAM_BYTES + 1);
        assert!(!buf.segments.contains_key(&0));
        assert!(buf.dynamic_seg_durations.contains_key(&0));
        assert!((buf.seg_start_secs(1) - start1_before).abs() < 1e-9);
        assert!((buf.seg_start_secs(2) - start2_before).abs() < 1e-9);
        assert!((buf.seg_start_secs(1) - 1.8).abs() < 1e-6);
        assert_eq!(buf.seg_idx_for_time(buf.seg_start_secs(1) + 0.1), 1);
        assert_eq!(buf.seg_idx_for_time(buf.seg_start_secs(2) + 0.1), 2);
        assert_eq!(buf.build_hls_playlist(), pl_before);

        // 4. Cap trimming (> 4,096 entries) folds oldest deltas into `evicted_dur_delta_secs`
        // without shifting later timestamps, and rejects late arrivals below `dynamic_dur_floor_seg`.
        let mut cap_buf = StreamViewerBuffer::new(ViewerSessionMeta {
            session_id: "o7a-cap".into(),
            epoch: 1,
            epoch_start_seg: 0,
            seg_duration_secs: 3.0,
            seg_durations_override: None,
            total_segments: 0,
            is_vod: false,
        });
        for i in 0..=MAX_DYNAMIC_SEG_DURATIONS_ENTRIES as u32 {
            // seg=0 is 1.8s (-1.2s delta); all others are 3.0s.
            let ms = if i == 0 { 1_800 } else { 3_000 };
            cap_buf.insert_segment_with_duration(i, vec![1; 4], Some(ms));
        }
        assert_eq!(
            cap_buf.dynamic_seg_durations.len(),
            MAX_DYNAMIC_SEG_DURATIONS_ENTRIES
        );
        assert_eq!(cap_buf.dynamic_dur_floor_seg, 1);
        assert!((cap_buf.evicted_dur_delta_secs - (-1.2)).abs() < 1e-6);
        // Timestamp of seg=1 and seg=4096 remain exact (1.8s and 4096*3 - 1.2).
        assert!((cap_buf.seg_start_secs(1) - 1.8).abs() < 1e-6);
        assert!((cap_buf.seg_start_secs(4_096) - (4_096.0 * 3.0 - 1.2)).abs() < 1e-6);
        assert_eq!(cap_buf.seg_idx_for_time(1.9), 1);
        // Late arrival below watermark is rejected entirely (neither media bytes nor duration
        // accepted), preventing silent `#EXTINF` mismatch or double-counting.
        cap_buf.insert_segment_with_duration(0, vec![0; 4], Some(4_500));
        assert!(!cap_buf.segments.contains_key(&0) || cap_buf.seg_duration_at(0) == 3.0);
        assert!(!cap_buf.dynamic_seg_durations.contains_key(&0));
        assert!((cap_buf.evicted_dur_delta_secs - (-1.2)).abs() < 1e-6);
        assert!((cap_buf.seg_start_secs(1) - 1.8).abs() < 1e-6);

        // Gap-watermark case: missing seg=0 when seg=1..=4097 arrive advances watermark to 2.
        // Late seg=0 with non-default duration (1.8s) MUST be rejected completely.
        let mut gap_buf = StreamViewerBuffer::new(ViewerSessionMeta {
            session_id: "o7a-gap".into(),
            epoch: 1,
            epoch_start_seg: 0,
            seg_duration_secs: 3.0,
            seg_durations_override: None,
            total_segments: 0,
            is_vod: false,
        });
        for i in 1..=(MAX_DYNAMIC_SEG_DURATIONS_ENTRIES as u32 + 1) {
            gap_buf.insert_segment_with_duration(i, vec![1; 4], Some(3_000));
        }
        assert_eq!(gap_buf.dynamic_dur_floor_seg, 2);
        let seg2_before = gap_buf.seg_start_secs(2);
        gap_buf.insert_segment_with_duration(0, vec![9; 8], Some(1_800));
        assert!(!gap_buf.segments.contains_key(&0));
        assert!(!gap_buf.dynamic_seg_durations.contains_key(&0));
        assert!((gap_buf.seg_start_secs(2) - seg2_before).abs() < 1e-9);

        // 5. Epoch reset clears all stale dynamic durations & folded delta & handles mid-movie joins.
        buf.begin_new_epoch(2, 500);
        assert!(buf.dynamic_seg_durations.is_empty());
        assert_eq!(buf.dynamic_dur_floor_seg, 500);
        assert_eq!(buf.evicted_dur_delta_secs, 0.0);
        // Pre-epoch segment is ignored.
        buf.insert_segment_with_duration(499, vec![9; 16], Some(2_000));
        assert!(!buf.dynamic_seg_durations.contains_key(&499));
        buf.insert_segment_with_duration(500, vec![5; 16], Some(2_200));
        buf.insert_segment_with_duration(501, vec![6; 16], Some(3_800));
        assert!((buf.seg_start_secs(500) - 1500.0).abs() < 1e-6);
        assert!((buf.seg_start_secs(501) - 1502.2).abs() < 1e-6);
        assert_eq!(buf.seg_idx_for_time(1502.5), 501);
        assert_eq!(buf.buffered_ahead_ms(1500.0), 6_000);
    }

    #[tokio::test]
    async fn push_segment_with_duration_rejects_mismatched_session_and_epoch() {
        let ctrl = StreamViewerController::new();
        let (_port, _token) = ctrl
            .start_session(ViewerSessionMeta {
                session_id: "o7a-ctrl".into(),
                epoch: 2,
                epoch_start_seg: 0,
                seg_duration_secs: 3.0,
                seg_durations_override: None,
                total_segments: 0,
                is_vod: false,
            })
            .await
            .unwrap();
        // Wrong session_id rejected.
        ctrl.push_segment_with_duration("wrong", 2, 0, vec![1; 8], Some(1_800))
            .await;
        assert_eq!(ctrl.buffered_segment_count().await, 0);
        // Stale epoch rejected.
        ctrl.push_segment_with_duration("o7a-ctrl", 1, 0, vec![1; 8], Some(1_800))
            .await;
        assert_eq!(ctrl.buffered_segment_count().await, 0);
        // Matching session & epoch accepted.
        ctrl.push_segment_with_duration("o7a-ctrl", 2, 0, vec![1; 8], Some(1_800))
            .await;
        assert_eq!(ctrl.buffered_segment_count().await, 1);
        assert_eq!(ctrl.buffered_ahead_ms(0.0).await, 1_800);
        ctrl.stop().await;
    }

    #[tokio::test]
    async fn lower_epoch_start_seg_syncs_untrimmed_duration_watermark() {
        let ctrl = StreamViewerController::new();
        let (_port, _token) = ctrl
            .start_session(ViewerSessionMeta {
                session_id: "o7a-lower".into(),
                epoch: 2,
                epoch_start_seg: 4,
                seg_duration_secs: 3.0,
                seg_durations_override: None,
                total_segments: 0,
                is_vod: false,
            })
            .await
            .unwrap();
        // Lowering epoch_start_seg from 4 -> 2 before any cap-trimming must allow seg=2 & seg=3.
        assert!(ctrl.lower_epoch_start_seg("o7a-lower", 2, 2).await);
        ctrl.push_segment_with_duration("o7a-lower", 2, 2, vec![2; 8], Some(3_000))
            .await;
        ctrl.push_segment_with_duration("o7a-lower", 2, 3, vec![3; 8], Some(3_020))
            .await;
        assert_eq!(ctrl.buffered_segment_count().await, 2);
        assert_eq!(ctrl.buffered_ahead_ms(6.0).await, 6_020);
        ctrl.stop().await;
    }

    #[tokio::test]
    async fn start_p2p_viewer_aligned_uses_exact_keyframe_start_and_rejects_invalid() {
        let ctrl = Arc::new(StreamViewerController::new());
        // Invalid aligned_start rejected rather than silently falling back to uniform grid.
        assert!(ctrl
            .start_p2p_viewer_aligned(
                "o7b-bad".into(),
                "host".into(),
                Some(12.0),
                Some(3_000),
                None,
                Some(11.0),
                Some((2, -1.0)),
            )
            .await
            .is_err());
        assert!(ctrl
            .start_p2p_viewer_aligned(
                "o7b-bad2".into(),
                "host".into(),
                Some(12.0),
                Some(3_000),
                None,
                Some(11.0),
                Some((2, f64::NAN)),
            )
            .await
            .is_err());

        // Concrete O7-B example: keyframes=[0,2,6,12], durs=[2,4,6], late join at 11s -> seg=2, 6.0s.
        let (_port, _token, _url, ep, start_secs) = ctrl
            .start_p2p_viewer_aligned(
                "o7b-join".into(),
                "host".into(),
                Some(12.0),
                Some(3_000),
                None,
                Some(11.0),
                Some((2, 6.0)),
            )
            .await
            .unwrap();
        assert_eq!(ep, 1);
        assert!((start_secs - 6.0).abs() < 1e-6);
        ctrl.push_segment_with_duration("o7b-join", 1, 2, vec![2; 16], Some(6_000))
            .await;
        assert_eq!(ctrl.buffered_segment_count().await, 1);
        assert_eq!(ctrl.buffered_ahead_ms(6.0).await, 6_000);
        // Pre-join segment rejected.
        ctrl.push_segment_with_duration("o7b-join", 1, 1, vec![1; 16], Some(4_000))
            .await;
        assert_eq!(ctrl.buffered_segment_count().await, 1);
        ctrl.stop().await;
    }

    #[tokio::test]
    async fn epoch_reload_seg_start_secs_respects_variable_gop_durations() {
        let ctrl = Arc::new(StreamViewerController::new());
        // Uniform seg_dur is 3.0s, but real variable-GOP durations are [2.0, 4.0, 6.0].
        // Uniform multiplication would give 2 * 3.0 = 6.0 (wrong for seg 1: 1 * 3.0 = 3.0 vs 2.0).
        let (_port, _token, _url, _ep, _start) = ctrl
            .start_p2p_viewer_aligned(
                "var-gop-reload".into(),
                "host".into(),
                Some(12.0),
                Some(3_000),
                None,
                Some(0.0),
                None,
            )
            .await
            .unwrap();
        ctrl.push_segment_with_duration("var-gop-reload", 1, 0, vec![0; 16], Some(2_000))
            .await;
        ctrl.push_segment_with_duration("var-gop-reload", 1, 1, vec![1; 16], Some(4_000))
            .await;
        ctrl.push_segment_with_duration("var-gop-reload", 1, 2, vec![2; 16], Some(6_000))
            .await;
        assert!((ctrl.seg_start_secs(0).await - 0.0).abs() < 1e-6);
        assert!((ctrl.seg_start_secs(1).await - 2.0).abs() < 1e-6);
        assert!((ctrl.seg_start_secs(2).await - 6.0).abs() < 1e-6);
        assert!((ctrl.seg_start_secs(3).await - 12.0).abs() < 1e-6);
        ctrl.stop().await;
    }

    #[tokio::test]
    async fn epoch_reload_payload_handles_variable_gop_offset_and_clamping() {
        let mut buf = StreamViewerBuffer::new(ViewerSessionMeta {
            session_id: "sid-vargop".into(),
            epoch: 3,
            epoch_start_seg: 0,
            seg_duration_secs: 3.0,
            seg_durations_override: None,
            total_segments: 0,
            is_vod: false,
        });
        // Non-zero epoch_tfdt_offset_secs (e.g., after seek/ABR handoff) + variable durations.
        buf.epoch_tfdt_offset_secs = 1.25;
        buf.dynamic_dur_floor_seg = 0;
        buf.dynamic_seg_durations.insert(0, 2.0);
        buf.dynamic_seg_durations.insert(1, 4.5);
        buf.dynamic_seg_durations.insert(2, 6.0);

        // Unclamped pending start segment (1464/2191/2819 semantics).
        let pending_target = select_epoch_reload_target_seg(2, None);
        assert_eq!(pending_target, 2);
        let pending_payload =
            build_epoch_reload_payload("sid-vargop", 3, buf.seg_start_secs(pending_target));
        assert_eq!(pending_payload["sessionId"], "sid-vargop");
        assert_eq!(pending_payload["epoch"], 3);
        assert!((pending_payload["startSecs"].as_f64().unwrap() - (1.25 + 2.0 + 4.5)).abs() < 1e-6);

        // Clamped completed boundary (2396/2592/2769/2926 semantics): done_idx < pend_start_seg.
        let clamped_target = select_epoch_reload_target_seg(2, Some(1));
        assert_eq!(clamped_target, 1);
        let clamped_payload =
            build_epoch_reload_payload("sid-vargop", 3, buf.seg_start_secs(clamped_target));
        assert!((clamped_payload["startSecs"].as_f64().unwrap() - (1.25 + 2.0)).abs() < 1e-6);

        // Completed segment ahead of pending start keeps pend_start_seg.
        let ahead_target = select_epoch_reload_target_seg(1, Some(2));
        assert_eq!(ahead_target, 1);
        let ahead_payload =
            build_epoch_reload_payload("sid-vargop", 3, buf.seg_start_secs(ahead_target));
        assert!((ahead_payload["startSecs"].as_f64().unwrap() - (1.25 + 2.0)).abs() < 1e-6);
    }
}
