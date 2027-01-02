//! Host-side `ffmpeg.exe` fMP4 pipe encoder engine for Epilod Live P2P Swarm Streaming.
//!
//! Uses only the bundled `ffmpeg.exe` (no `ffprobe.exe`), pipes fragmented MP4 directly
//! over `stdout` (`pipe:1`) with zero temp disk writes, shifts dual-`traf` `tfdt` timestamps
//! in-place inside Rust, enforces OS pipe backpressure (`120s` cap, `~2×` pacing above `30s`),
//! and runs with `CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS` + `JobObject` + `KeepAwakeGuard`.

use epilod_core::fmp4::{
    align_seek_to_grid, compute_transcode_grid, extract_mkv_cues_times, extract_mp4_keyframe_times,
    parse_init_track_timescales, shift_moof_tfdt_in_place, Fmp4Chunk, Fmp4StreamSplitter,
    TranscodeGrid,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;

use crate::power::KeepAwakeGuard;
use crate::stream_viewer::{StreamViewerController, ViewerSessionMeta};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

const MAX_ENCODED_AHEAD_SECS: f64 = 120.0;
const SOFT_PACE_AHEAD_SECS: f64 = 30.0;

/// Returns `(soft_pace_ahead_secs, max_encoded_ahead_secs)` adapted for room pause
/// (banks up to 3 minutes into viewer RAM) and Data Saver (strictly protects bundles).
pub fn compute_lookahead_limits(paused: bool, data_saver: bool) -> (f64, f64) {
    if data_saver {
        (20.0, 45.0)
    } else if paused {
        (90.0, 180.0)
    } else {
        (SOFT_PACE_AHEAD_SECS, MAX_ENCODED_AHEAD_SECS)
    }
}

pub const DUAL_TIER_LOW_KBPS: u32 = 80;
pub const DUAL_TIER_LOW_HEIGHT: u32 = 240;

/// Progressive deep-buffer banking: starts tight (`6` segs / `18s`) during initial boot
/// and right after ABR adaptation so `handoff_seg` stays close, then opens up to `40` segs
/// (`2 min`) while playing, `60` segs (`3 min`) while paused or in Quality-First mode.
pub(crate) fn compute_per_peer_lookahead_segs(
    paused: bool,
    data_saver: bool,
    elapsed_since_start_ms: u64,
    elapsed_since_abr_ms: u64,
) -> u32 {
    compute_per_peer_lookahead_segs_with_priority(
        paused,
        data_saver,
        false,
        elapsed_since_start_ms,
        elapsed_since_abr_ms,
    )
}

pub(crate) fn compute_per_peer_lookahead_segs_with_priority(
    paused: bool,
    data_saver: bool,
    quality_priority: bool,
    elapsed_since_start_ms: u64,
    elapsed_since_abr_ms: u64,
) -> u32 {
    if data_saver {
        return 6;
    }
    if elapsed_since_start_ms < 10_000 || elapsed_since_abr_ms < 6_000 {
        return 6;
    }
    if paused || quality_priority {
        60
    } else {
        40
    }
}

/// Returns the minimum allowed ABR floor when Quality-First (Cinema Pre-Buffer) mode is active.
pub(crate) fn quality_priority_min_floor_kbps(data_saver: bool, quality_priority: bool) -> u32 {
    if quality_priority && !data_saver {
        420
    } else {
        80
    }
}

pub(crate) const DUAL_TIER_EXIT_RECOVERY_KBPS: f64 = 460.0;
pub(crate) const DUAL_TIER_EXIT_DWELL_MS: u64 = 3_000;

/// Decides which slow viewers should be isolated onto the secondary `80k/240p` Dual-Tier
/// Survival branch so fast viewers keep HD quality. Returns empty when Dual-Tier should be OFF.
pub(crate) fn evaluate_dual_tier_split(
    current_target_kbps: u32,
    peers: &[(String, f64, u32, bool)],
    prev_low_peers: &std::collections::HashSet<String>,
    host_uplink_congested: bool,
    data_saver: bool,
) -> Vec<String> {
    if data_saver || host_uplink_congested || peers.len() < 2 || current_target_kbps < 280 {
        return Vec::new();
    }
    let mut low_peers = Vec::new();
    let mut has_fast = false;
    // Scale the slow-peer isolation threshold slightly when Main-Tier is >= 600 kbps so a
    // slow viewer in the 321–380 kbps transition window is isolated onto the low tier before
    // it can force a room-wide Main-Tier downgrade (`dual_tier_active=false`).
    let slow_thresh_kbps = if current_target_kbps >= 600 {
        380.0
    } else {
        320.0
    };
    for (peer_key, rate_kbps, buffered_ahead_ms, buffering) in peers {
        let is_low = (*rate_kbps <= slow_thresh_kbps && (*buffered_ahead_ms < 4_500 || *buffering))
            || (prev_low_peers.contains(peer_key) && *rate_kbps < DUAL_TIER_EXIT_RECOVERY_KBPS);
        if is_low {
            low_peers.push(peer_key.clone());
        } else if *rate_kbps >= 450.0 {
            has_fast = true;
        }
    }
    if has_fast && !low_peers.is_empty() {
        low_peers
    } else {
        Vec::new()
    }
}

/// Applies per-peer monotonic exit hysteresis to `evaluate_dual_tier_split`'s output.
///
/// - Existing low-tier peers may exit ONLY after continuously reporting a valid, fresh
///   rate `>= DUAL_TIER_EXIT_RECOVERY_KBPS` (`460.0`) for `DUAL_TIER_EXIT_DWELL_MS` (`3_000ms`).
/// - Any unhealthy (`< 460.0`), missing (`None`), stale, or non-finite sample resets the timer
///   and never counts as healthy.
/// - Disconnected peers (absent from `active_peers`) have their timer removed and exit cleanly.
/// - `force_disable` (data saver, host uplink congested, `< 2` viewers, `< 280k`, or epoch
///   disabled) clears all timers and returns empty immediately.
pub(crate) fn apply_dual_tier_exit_hysteresis(
    prev_low_peers: &std::collections::HashSet<String>,
    desired_low: Vec<String>,
    active_peers: &std::collections::HashSet<String>,
    fresh_rates: &std::collections::HashMap<String, f64>,
    healthy_since_ms: &mut std::collections::HashMap<String, u64>,
    now_ms: u64,
    force_disable: bool,
) -> Vec<String> {
    if force_disable {
        healthy_since_ms.clear();
        return Vec::new();
    }
    healthy_since_ms.retain(|p, _| prev_low_peers.contains(p) && active_peers.contains(p));

    let desired_set: std::collections::HashSet<String> = desired_low.iter().cloned().collect();
    let mut effective_low = desired_low;

    // Any peer still selected as low-tier is unhealthy — clear its recovery timer.
    for p in &effective_low {
        healthy_since_ms.remove(p);
    }

    for peer in prev_low_peers {
        if desired_set.contains(peer.as_str()) {
            continue;
        }
        if !active_peers.contains(peer) {
            healthy_since_ms.remove(peer);
            continue;
        }
        let is_healthy = fresh_rates
            .get(peer)
            .is_some_and(|&r| r.is_finite() && r >= DUAL_TIER_EXIT_RECOVERY_KBPS);
        if !is_healthy {
            healthy_since_ms.remove(peer);
            effective_low.push(peer.clone());
            continue;
        }
        let since = *healthy_since_ms.entry(peer.clone()).or_insert(now_ms);
        if now_ms.saturating_sub(since) >= DUAL_TIER_EXIT_DWELL_MS {
            healthy_since_ms.remove(peer);
        } else {
            effective_low.push(peer.clone());
        }
    }
    effective_low
}

/// Computes the seamless ABR continuation `handoff_seg` given encoder/cursor state.
///
/// Invariant (`sync_next_send_seg_atomic!`): `unsent_next` is the MAX `peer_next_seg`
/// cursor across all active peers — so any segment `>= unsent_next` has NOT been
/// enqueued or transmitted to any peer yet.
///
/// On the very first ABR downgrade (`last_abr_handoff_seg == 0 && is_downgrade`) while
/// `unsent_next == 2`, `seg=1` is already queued/in-flight as the playback cushion, so
/// we replace `seg=2` immediately at the new lower bitrate instead of bumping to `3`
/// and locking an oversized `750 kbps` segment into the pipeline.
/// Once past `seg=2` (or on upgrades / repeated ABR changes), preserve the existing
/// `+1` cushion rule so fast viewers never stall during encoder warm-up.
pub(crate) fn compute_abr_handoff_seg(
    encoded_next: u32,
    unsent_next: u32,
    last_abr_handoff_seg: u32,
    is_downgrade: bool,
) -> u32 {
    let raw = if unsent_next > 0 && unsent_next <= encoded_next {
        let replace_unsent_seg2 = last_abr_handoff_seg == 0 && is_downgrade && unsent_next == 2;
        if unsent_next >= 2 && unsent_next < encoded_next && !replace_unsent_seg2 {
            unsent_next.saturating_add(1)
        } else {
            unsent_next
        }
    } else {
        encoded_next
    };
    if last_abr_handoff_seg > 0 {
        raw.max(last_abr_handoff_seg.saturating_add(1))
    } else {
        raw
    }
}

pub(crate) fn compute_abr_nack_ratio(
    use_main_tier_only: bool,
    abr_peers: &[String],
    blocks_by_peer: &std::collections::HashMap<String, u64>,
    rec_by_peer: &std::collections::HashMap<String, u64>,
    global_blocks: u64,
    global_rec: u64,
) -> f64 {
    if use_main_tier_only {
        let mut main_sent = 0u64;
        let mut main_rec = 0u64;
        for p in abr_peers {
            main_sent = main_sent.saturating_add(blocks_by_peer.get(p).copied().unwrap_or(0));
            main_rec = main_rec.saturating_add(rec_by_peer.get(p).copied().unwrap_or(0));
        }
        (main_rec as f64) / ((main_sent + 1) as f64)
    } else {
        (global_rec as f64) / ((global_blocks + 1) as f64)
    }
}

/// Smart buffer-hold fairness: in intimate 2–3 viewer rooms, hold for ANY starving peer.
/// In larger >= 4 viewer rooms, stop holding indefinitely for a single chronic dead link
/// (`strikes >= 2`) unless another viewer is also starving.
pub(crate) fn evaluate_room_buffer_hold(
    active_video_viewers: usize,
    starving_with_strikes: &[(bool, u8)],
) -> bool {
    if active_video_viewers <= 3 {
        return starving_with_strikes.iter().any(|&(s, _)| s);
    }
    let starving_count = starving_with_strikes.iter().filter(|&&(s, _)| s).count();
    if starving_count >= 2 {
        return true;
    }
    starving_with_strikes
        .iter()
        .any(|&(s, strikes)| s && strikes < 2)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StreamEncoderKind {
    Av1Nvenc,
    HevcNvenc,
    HevcQsv,
    HevcAmf,
    HevcD3d12va,
    H264Nvenc,
    H264Qsv,
    H264Amf,
    H264D3d12va,
    Libx265,
    Libx264,
}

impl StreamEncoderKind {
    pub fn ffmpeg_name(self) -> &'static str {
        match self {
            Self::Av1Nvenc => "av1_nvenc",
            Self::HevcNvenc => "hevc_nvenc",
            Self::HevcQsv => "hevc_qsv",
            Self::HevcAmf => "hevc_amf",
            Self::HevcD3d12va => "hevc_d3d12va",
            Self::H264Nvenc => "h264_nvenc",
            Self::H264Qsv => "h264_qsv",
            Self::H264Amf => "h264_amf",
            Self::H264D3d12va => "h264_d3d12va",
            Self::Libx265 => "libx265",
            Self::Libx264 => "libx264",
        }
    }

    pub fn is_av1(self) -> bool {
        matches!(self, Self::Av1Nvenc)
    }

    pub fn is_hevc(self) -> bool {
        matches!(
            self,
            Self::HevcNvenc | Self::HevcQsv | Self::HevcAmf | Self::HevcD3d12va | Self::Libx265
        )
    }

    pub fn fallback(self) -> Option<Self> {
        match self {
            Self::Av1Nvenc => Some(Self::HevcNvenc),
            Self::HevcNvenc => Some(Self::H264Nvenc),
            Self::HevcQsv => Some(Self::H264Qsv),
            Self::HevcAmf => Some(Self::H264Amf),
            Self::HevcD3d12va => Some(Self::H264D3d12va),
            Self::H264Nvenc | Self::H264Qsv | Self::H264Amf | Self::H264D3d12va => {
                Some(Self::Libx264)
            }
            Self::Libx265 => Some(Self::Libx264),
            Self::Libx264 => None,
        }
    }
}

/// Returns the fMP4 codec tag (`av01`, `hev1`, or `avc3`) for `encoder`.
pub(crate) fn codec_tag_for_encoder(encoder: StreamEncoderKind) -> &'static str {
    if encoder.is_av1() {
        "av01"
    } else if encoder.is_hevc() {
        "hev1"
    } else {
        "avc3"
    }
}

/// Returns `true` when an active `Av1Nvenc` session has at least one connected direct peer
/// lacking a fresh `CAP_VIEWER_AV1` advertisement (fail-closed fallback to `HevcNvenc`).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn should_fallback_av1_to_hevc(
    is_av1_active: bool,
    direct_peers: &[String],
    peer_caps: &epilod_core::p2p_stream::PeerCapsRegistry,
    now_ms: u64,
    max_silent_ms: u64,
) -> bool {
    if !is_av1_active || direct_peers.is_empty() {
        return false;
    }
    !peer_caps.all_support_av1(direct_peers, now_ms, max_silent_ms)
}

/// O8-C Phase 1.6: centralized per-peer AV1 isolation check.
/// Returns `true` when sending AV1 stream init, metadata, adverts, or media to `peer`
/// must be blocked (explicit non-AV1 or missing/stale `CAP_VIEWER_AV1`).
#[inline]
pub(crate) fn is_peer_av1_blocked(
    is_av1_active: bool,
    peer: &str,
    peer_caps: &epilod_core::p2p_stream::PeerCapsRegistry,
    now_ms: u64,
    max_silent_ms: u64,
) -> bool {
    is_av1_active && !peer_caps.supports_av1(peer, now_ms, max_silent_ms)
}

/// O8-C Phase 1.6: fail-closed relay route AV1 isolation check.
/// Blocks if either the relay helper or the resolved target peer lacks fresh `CAP_VIEWER_AV1`
/// (or if the target peer identity cannot be resolved).
#[inline]
pub(crate) fn is_relay_route_av1_blocked(
    is_av1_active: bool,
    helper_name: &str,
    target_peer: Option<&str>,
    peer_caps: &epilod_core::p2p_stream::PeerCapsRegistry,
    now_ms: u64,
    max_silent_ms: u64,
) -> bool {
    if !is_av1_active {
        return false;
    }
    if !peer_caps.supports_av1(helper_name, now_ms, max_silent_ms) {
        return true;
    }
    match target_peer {
        Some(tp) => !peer_caps.supports_av1(tp, now_ms, max_silent_ms),
        None => true,
    }
}

/// O8-C Phase 1.8: final send-boundary isolation check for queued `QueuedHostBlock` items.
/// - For `StreamPacket::RelayForward`: checks BOTH the next-hop helper (`item_peer`) AND the
///   resolved inner destination (`target_slot`) against fresh `CAP_VIEWER_AV1` (fail-closed if
///   `target_slot` cannot be resolved).
/// - For direct `Block` / `FecBlock` / other packets: checks `item_peer`.
/// - Always returns `false` (allow) when `is_av1_active == false`.
#[inline]
pub(crate) fn is_queued_item_av1_blocked(
    is_av1_active: bool,
    item_peer: &str,
    pkt: &epilod_core::p2p_stream::StreamPacket,
    resolve_slot: impl FnOnce(u8) -> Option<String>,
    peer_caps: &epilod_core::p2p_stream::PeerCapsRegistry,
    now_ms: u64,
    max_silent_ms: u64,
) -> bool {
    if !is_av1_active {
        return false;
    }
    if let epilod_core::p2p_stream::StreamPacket::RelayForward { target_slot, .. } = pkt {
        let target = resolve_slot(*target_slot);
        is_relay_route_av1_blocked(
            true,
            item_peer,
            target.as_deref(),
            peer_caps,
            now_ms,
            max_silent_ms,
        )
    } else {
        is_peer_av1_blocked(true, item_peer, peer_caps, now_ms, max_silent_ms)
    }
}

/// O16a guarded `libx265` watchdog constants.
pub(crate) const LIBX265_WATCHDOG_STARTUP_GRACE_MS: u64 = 4_000;
pub(crate) const LIBX265_WATCHDOG_SLOW_WINDOW_MS: u64 = 5_000;
pub(crate) const LIBX265_WATCHDOG_SPEED_THRESHOLD_MILLI: u64 = 1_000;

/// Returns process-visible logical processor count, or `None` conservatively on failure.
pub(crate) fn detect_logical_cpus() -> Option<usize> {
    std::thread::available_parallelism().ok().map(|n| n.get())
}

/// Conservative O16a `libx265` pool/eligibility policy based on affinity-constrained validation.
/// - `< 4` or `None` logical processors: decline (`None` -> `Libx264`).
/// - `4` logical processors: `Some(2)` only for `target_kbps <= 900` (`420k`/`750k`); `None` above.
/// - `5` logical processors: conservative `None` (avoid extrapolating untested 5-LP behavior).
/// - `>= 6` logical processors: `Some(4)` across all tested tiers (`420k`/`750k`/`1200k`).
pub(crate) fn select_libx265_pools(logical_cpus: Option<usize>, target_kbps: u32) -> Option<u32> {
    match logical_cpus {
        Some(4) if target_kbps <= 900 => Some(2),
        Some(n) if n >= 6 => Some(4),
        _ => None,
    }
}

/// Selects the initial software fallback encoder when no usable hardware encoder exists.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn resolve_software_encoder(
    libx265_probed: bool,
    logical_cpus: Option<usize>,
    target_kbps: u32,
) -> StreamEncoderKind {
    if libx265_probed && select_libx265_pools(logical_cpus, target_kbps).is_some() {
        StreamEncoderKind::Libx265
    } else {
        StreamEncoderKind::Libx264
    }
}

/// Downgrades a probed `Libx265` selection to `Libx264` if the session's `target_kbps`
/// is not eligible for the host's visible logical processor count (e.g., `4 LP` at `1200k`).
pub(crate) fn resolve_initial_session_encoder(
    probed: StreamEncoderKind,
    logical_cpus: Option<usize>,
    target_kbps: u32,
) -> StreamEncoderKind {
    if probed == StreamEncoderKind::Libx265
        && select_libx265_pools(logical_cpus, target_kbps).is_none()
    {
        StreamEncoderKind::Libx264
    } else {
        probed
    }
}

/// Returns `true` when an active `Libx265` session is no longer eligible for `target_kbps`
/// on the host's visible logical processors and must transition to `Libx264` in a new epoch.
pub(crate) fn should_fallback_libx265_on_bitrate(
    effective_encoder: StreamEncoderKind,
    logical_cpus: Option<usize>,
    target_kbps: u32,
) -> bool {
    effective_encoder == StreamEncoderKind::Libx265
        && select_libx265_pools(logical_cpus, target_kbps).is_none()
}

const AV1_FB_IDLE: u8 = 0;
const AV1_FB_IN_FLIGHT: u8 = 1;
const AV1_FB_COMPLETED: u8 = 2;

/// Attempts to claim exclusive ownership of an `Av1Nvenc -> HevcNvenc` fallback transition.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn try_claim_av1_fallback(state: &AtomicU8) -> bool {
    state
        .compare_exchange(
            AV1_FB_IDLE,
            AV1_FB_IN_FLIGHT,
            Ordering::AcqRel,
            Ordering::Acquire,
        )
        .is_ok()
}

/// Completes or rolls back an `Av1Nvenc -> HevcNvenc` fallback attempt.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn finish_av1_fallback(state: &AtomicU8, succeeded: bool) {
    let next = if succeeded {
        AV1_FB_COMPLETED
    } else {
        AV1_FB_IDLE
    };
    state.store(next, Ordering::Release);
}

/// Validates and records the `Av1Nvenc -> HevcNvenc` fallback transition atomically (O16b Phase 2).
/// Returns `Some(previous_fallback)` when the transition should proceed, or `None`
/// if the session is no longer running `Av1Nvenc` (preventing duplicate transitions).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn begin_av1_fallback_transition(
    session_encoder: StreamEncoderKind,
    fallback_encoder: &mut Option<StreamEncoderKind>,
) -> Option<Option<StreamEncoderKind>> {
    let effective = fallback_encoder.unwrap_or(session_encoder);
    if effective != StreamEncoderKind::Av1Nvenc {
        return None;
    }
    let prev = *fallback_encoder;
    *fallback_encoder = Some(StreamEncoderKind::HevcNvenc);
    Some(prev)
}

/// O8-C Phase 1: extends AV1 fallback transition to cover both `Av1Nvenc` transcode
/// sessions and `HostEncodeMode::SmartRemux` sessions with an `"av1"` video stream.
/// Returns `Some((prev_mode, prev_fallback_encoder))` on claim for rollback on failure.
pub(crate) fn begin_av1_mode_fallback_transition(
    mode: &mut HostEncodeMode,
    video_codec: Option<&str>,
    session_encoder: StreamEncoderKind,
    fallback_encoder: &mut Option<StreamEncoderKind>,
) -> Option<(HostEncodeMode, Option<StreamEncoderKind>)> {
    let is_av1_remux = matches!(*mode, HostEncodeMode::SmartRemux) && video_codec == Some("av1");
    if is_av1_remux {
        let prev_mode = mode.clone();
        let prev_fb = *fallback_encoder;
        *mode = HostEncodeMode::Transcode;
        if fallback_encoder.unwrap_or(session_encoder) == StreamEncoderKind::Av1Nvenc {
            *fallback_encoder = Some(StreamEncoderKind::HevcNvenc);
        }
        return Some((prev_mode, prev_fb));
    }
    let prev_fb = begin_av1_fallback_transition(session_encoder, fallback_encoder)?;
    Some((mode.clone(), prev_fb))
}

/// Returns `true` when the active session transmits AV1 video (`Av1Nvenc` transcode
/// or `"av1"` SmartRemux) so the fail-closed `CAP_VIEWER_AV1` hold/fallback gate activates.
#[inline]
pub(crate) fn should_activate_av1_gate(
    mode: &HostEncodeMode,
    video_codec: Option<&str>,
    effective_encoder: StreamEncoderKind,
) -> bool {
    effective_encoder == StreamEncoderKind::Av1Nvenc
        || (matches!(*mode, HostEncodeMode::SmartRemux) && video_codec == Some("av1"))
}

/// Validates and records the `Libx265 -> Libx264` fallback transition atomically.
/// Returns `Some(previous_fallback)` when the transition should proceed, or `None`
/// if the session is no longer running `Libx265` (preventing duplicate transitions).
pub(crate) fn begin_libx265_fallback_transition(
    session_encoder: StreamEncoderKind,
    fallback_encoder: &mut Option<StreamEncoderKind>,
) -> Option<Option<StreamEncoderKind>> {
    let effective = fallback_encoder.unwrap_or(session_encoder);
    if effective != StreamEncoderKind::Libx265 {
        return None;
    }
    let prev = *fallback_encoder;
    *fallback_encoder = Some(StreamEncoderKind::Libx264);
    Some(prev)
}

/// Builds explicit closed-GOP, fixed-grid, pool-capped `-x265-params` for `libx265`.
pub(crate) fn format_x265_params(
    gop_frames: u32,
    maxrate_k: u32,
    bufsize_k: u32,
    pools: u32,
) -> String {
    format!(
        "keyint={gop_frames}:min-keyint={gop_frames}:scenecut=0:open-gop=0:repeat-headers=1:vbv-maxrate={maxrate_k}:vbv-bufsize={bufsize_k}:bframes=2:rc-lookahead=10:pools={pools}:log-level=error"
    )
}

/// Deterministic, thread-local state machine monitoring sustained `libx265` under-speed.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Libx265SpeedWatchdog {
    started_ms: u64,
    slow_since_ms: Option<u64>,
    last_sample_seq: u64,
    triggered: bool,
}

impl Libx265SpeedWatchdog {
    pub(crate) fn new(started_ms: u64) -> Self {
        Self {
            started_ms,
            slow_since_ms: None,
            last_sample_seq: 0,
            triggered: false,
        }
    }

    /// Evaluates one tick with an injected timestamp `now_ms`.
    /// Returns `true` exactly once when `speed_milli` remains `< 1_000` continuously
    /// for `LIBX265_WATCHDOG_SLOW_WINDOW_MS` after the startup grace window.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn observe(
        &mut self,
        is_libx265: bool,
        stopping_or_restarting: bool,
        backpressured: bool,
        now_ms: u64,
        sample_seq: u64,
        speed_milli: u64,
    ) -> bool {
        if !is_libx265 || stopping_or_restarting || self.triggered {
            return false;
        }
        if backpressured {
            self.slow_since_ms = None;
            return false;
        }
        if now_ms.saturating_sub(self.started_ms) < LIBX265_WATCHDOG_STARTUP_GRACE_MS {
            self.last_sample_seq = sample_seq;
            self.slow_since_ms = None;
            return false;
        }
        // Ignore missing/stale samples so missing data never triggers a false fallback.
        if sample_seq == 0 || sample_seq == self.last_sample_seq {
            return false;
        }
        self.last_sample_seq = sample_seq;
        if speed_milli >= LIBX265_WATCHDOG_SPEED_THRESHOLD_MILLI {
            self.slow_since_ms = None;
            return false;
        }
        let since = *self.slow_since_ms.get_or_insert(now_ms);
        if now_ms.saturating_sub(since) >= LIBX265_WATCHDOG_SLOW_WINDOW_MS {
            self.triggered = true;
            true
        } else {
            false
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NvencQualityTier {
    HqMultipass,
    Balanced,
    #[default]
    Compat,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderProbeResult {
    pub selected: StreamEncoderKind,
    pub available: Vec<StreamEncoderKind>,
    pub vulkan_libplacebo: bool,
    #[serde(default)]
    pub nvenc_tier: NvencQualityTier,
    #[serde(default)]
    pub nvenc_bframes: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ProbedMediaInfo {
    pub duration_secs: Option<f64>,
    pub total_bitrate_kbps: Option<u32>,
    pub has_video: bool,
    pub video_codec: Option<String>,
    pub width: u32,
    pub height: u32,
    pub pix_fmt: Option<String>,
    pub fps_num: u32,
    pub fps_den: u32,
    pub is_interlaced: bool,
    pub is_hdr10: bool,
    pub is_hlg: bool,
    pub is_dovi_p5: bool,
    pub has_audio: bool,
    pub audio_codec: Option<String>,
    pub audio_channels: u32,
    pub audio_stream_channels: Vec<(u32, u32)>,
    pub audio_bitrate_kbps: Option<u32>,
    pub audio_lang: Option<String>,
    pub audio_title: Option<String>,
}

#[derive(Debug, Clone)]
pub enum HostEncodeMode {
    SmartRemux,
    Transcode,
    AudioOnly,
}

#[derive(Debug, Clone)]
pub struct FfmpegCommandSpec {
    pub input_path: PathBuf,
    pub mode: HostEncodeMode,
    pub encoder: StreamEncoderKind,
    pub use_d3d11va_decode: bool,
    pub vulkan_libplacebo: bool,
    pub nvenc_tier: NvencQualityTier,
    pub nvenc_bframes: bool,
    pub target_kbps: u32,
    pub max_width: u32,
    pub max_height: u32,
    pub aligned_start_secs: f64,
    pub grid: TranscodeGrid,
    pub audio_ff_index: Option<u32>,
    pub audio_only_tee_port: Option<u16>,
    pub media: ProbedMediaInfo,
}

/// Strips Windows `\\?\` extended-length prefix when safe (< 250 chars) because some
/// FFmpeg demuxers reject verbatim device paths.
pub fn normalize_ffmpeg_input_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        if stripped.len() < 250 && !stripped.starts_with(r"UNC\") {
            return stripped.to_string();
        }
    }
    raw.into_owned()
}

pub fn can_smart_remux(path: &Path, media: &ProbedMediaInfo, target_kbps: u32) -> bool {
    if !media.has_video || media.is_dovi_p5 {
        return false;
    }
    // O8-B: Reject contradictory HDR10 + HLG flags conservatively.
    if media.is_hdr10 && media.is_hlg {
        return false;
    }
    let is_hdr = media.is_hdr10 || media.is_hlg;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "mp4" | "mkv" | "mov" | "m4v") {
        return false;
    }
    let codec = media.video_codec.as_deref().unwrap_or("");
    if !matches!(codec, "h264" | "hevc") {
        return false;
    }
    let pix = media.pix_fmt.as_deref().unwrap_or("");
    let pix_ok = if is_hdr {
        // O8-B: HDR10/HLG SmartRemux strictly requires 10-bit HEVC.
        codec == "hevc" && matches!(pix, "yuv420p10le" | "p010le")
    } else {
        match codec {
            // O8-A: Allow 10-bit SDR HEVC (`yuv420p10le` / `p010le`) without opening 10-bit H.264
            // (Hi10P).
            "hevc" => matches!(pix, "yuv420p" | "nv12" | "yuv420p10le" | "p010le"),
            "h264" => matches!(pix, "yuv420p" | "nv12"),
            _ => false,
        }
    };
    if !pix_ok {
        return false;
    }
    matches!(
        media.total_bitrate_kbps,
        Some(br) if br > 0 && br <= target_kbps.saturating_add(120)
    )
}

pub(crate) const AV1_REMUX_CAP_WAIT_DEADLINE_MS: u64 = 1_000;
pub(crate) const AV1_REMUX_CAP_WAIT_POLL_MS: u64 = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Av1RemuxQuery {
    Eligible,
    NotYetEligible,
    Unavailable,
}

/// Checks local metadata eligibility for 8-bit SDR AV1 SmartRemux without consulting peer caps.
fn is_av1_sdr8_smart_remux_source(path: &Path, media: &ProbedMediaInfo, target_kbps: u32) -> bool {
    if media.video_codec.as_deref() != Some("av1")
        || !media.has_video
        || media.is_dovi_p5
        || media.is_hdr10
        || media.is_hlg
        || media.pix_fmt.as_deref() != Some("yuv420p")
    {
        return false;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "mp4" | "mkv" | "mov" | "m4v") {
        return false;
    }
    matches!(
        media.total_bitrate_kbps,
        Some(br) if br > 0 && br <= target_kbps.saturating_add(120)
    )
}

/// O8-C Phase 1 capability-gated SmartRemux eligibility check.
///
/// - For `"av1"` sources: fail-closed. Permits ONLY 8-bit SDR `yuv420p` in
///   `mp4|mkv|mov|m4v` within `target_kbps + 120`, and strictly requires a
///   non-empty `direct_peers` list where every peer holds a fresh `CAP_VIEWER_AV1`.
/// - For HEVC/H.264 (and all other codecs): delegates verbatim to `can_smart_remux`.
pub fn can_smart_remux_for_peers(
    path: &Path,
    media: &ProbedMediaInfo,
    target_kbps: u32,
    direct_peers: &[String],
    peer_caps: &epilod_core::p2p_stream::PeerCapsRegistry,
    now_ms: u64,
    max_silent_ms: u64,
) -> bool {
    if media.video_codec.as_deref() != Some("av1") {
        return can_smart_remux(path, media, target_kbps);
    }
    if !is_av1_sdr8_smart_remux_source(path, media, target_kbps) {
        return false;
    }
    !direct_peers.is_empty() && peer_caps.all_support_av1(direct_peers, now_ms, max_silent_ms)
}

/// Minimum segment duration permitted under the O7-B variable-GOP SmartRemux policy.
/// Prevents tiny-GOP header/`SegmentMeta` overhead storms while staying inside the Viewer O7-A
/// accepted range (`0.10s..=10.0s`).
pub(crate) const VAR_GOP_MIN_SEG_SECS: f64 = 0.50;
/// Maximum segment duration (body & tail) permitted under the O7-B variable-GOP SmartRemux policy.
/// Rejects 8–10s x265 GOPs to keep startup latency, FEC groups, and segment sizes bounded while
/// staying safely inside the Viewer O7-A `10.0s` cap.
pub(crate) const VAR_GOP_MAX_SEG_SECS: f64 = 6.50;

/// Returns `true` when every segment duration is finite and within `[0.50s, 6.50s]`.
/// Only valid when every relevant Viewer advertises `CAP_VIEWER_DYNAMIC_DURATIONS`.
/// Rejects empty, non-finite, zero, negative, too-short, or too-long durations without clamping.
pub(crate) fn are_remux_durations_var_gop_safe(durs: &[f64]) -> bool {
    if durs.is_empty() {
        return false;
    }
    durs.iter()
        .all(|&d| d.is_finite() && (VAR_GOP_MIN_SEG_SECS..=VAR_GOP_MAX_SEG_SECS).contains(&d))
}

/// Returns `true` only when `is_var_gop_remux` is active and at least one peer in `direct_peers`
/// is old (`cap_bits == 0`), unknown (missing entry), or stale (`> max_silent_ms`).
/// Fails closed so no incompatible Viewer receives wide variable-GOP segments.
#[allow(dead_code)]
pub(crate) fn should_fallback_var_gop_to_transcode(
    is_var_gop_remux: bool,
    direct_peers: &[String],
    peer_caps: &epilod_core::p2p_stream::PeerCapsRegistry,
    now_ms: u64,
    max_silent_ms: u64,
) -> bool {
    if !is_var_gop_remux || direct_peers.is_empty() {
        return false;
    }
    !peer_caps.all_support_dynamic_durations(direct_peers, now_ms, max_silent_ms)
}

/// Computes the exact presentation timestamp (seconds) for a `SmartRemux -> Transcode` handoff
/// at `handoff_seg`. Prefers `remux_keyframes[handoff_seg]`, falling back to the cumulative sum
/// `remux_durations[..handoff_seg]`. Never falls back to uniform `handoff_seg * grid_seg_secs`.
pub(crate) fn compute_remux_handoff_secs(
    handoff_seg: u32,
    remux_keyframes: Option<&[f64]>,
    remux_durations: Option<&[f64]>,
) -> Option<f64> {
    let idx = handoff_seg as usize;
    if let Some(kfs) = remux_keyframes {
        if let Some(&t) = kfs.get(idx) {
            if t.is_finite() && t >= 0.0 {
                return Some(t);
            }
        }
    }
    if let Some(durs) = remux_durations {
        if idx <= durs.len() {
            let mut sum = 0.0;
            for &d in &durs[..idx] {
                if !d.is_finite() || d <= 0.0 {
                    return None;
                }
                sum += d;
            }
            if sum.is_finite() && sum >= 0.0 {
                return Some(sum);
            }
        }
    }
    None
}

/// Returns true only when SmartRemux keyframe intervals are short and tightly aligned
/// to the transcode grid (`grid_seg_secs`, ~3.0s) so P2P viewers (which use a uniform
/// `seg_duration_secs` without per-segment duration tables) never drift from host indices,
/// never stall on 8–10s x265 segments, and stay aligned if ABR later switches to Transcode.
pub(crate) fn are_remux_durations_p2p_safe(durs: &[f64], grid_seg_secs: f64) -> bool {
    if durs.is_empty() || !grid_seg_secs.is_finite() || grid_seg_secs <= 0.0 {
        return false;
    }
    let inspected = if durs.len() > 1 {
        let last = durs[durs.len() - 1];
        if !last.is_finite() || last > 4.5 {
            return false;
        }
        &durs[..durs.len() - 1]
    } else {
        durs
    };
    let mut min_d = f64::INFINITY;
    let mut max_d = f64::NEG_INFINITY;
    let mut sum_d = 0.0;
    for &d in inspected {
        if !d.is_finite() || d <= 0.25 || d > 4.25 {
            return false;
        }
        min_d = min_d.min(d);
        max_d = max_d.max(d);
        sum_d += d;
    }
    if max_d - min_d > 0.60 {
        return false;
    }
    let avg_d = sum_d / inspected.len() as f64;
    if (avg_d - grid_seg_secs).abs() > 0.60 {
        return false;
    }
    let tol = avg_d * 0.15 + 0.15;
    inspected.iter().all(|&d| (d - avg_d).abs() <= tol)
}

fn is_high_bitdepth_pix_fmt(pix_fmt: Option<&str>) -> bool {
    let Some(pf) = pix_fmt else {
        return false;
    };
    pf.contains("10") || pf.contains("12") || pf.contains("16")
}

fn is_unsupported_d3d11va_chroma(pix_fmt: Option<&str>) -> bool {
    let Some(pf) = pix_fmt else {
        return false;
    };
    let lower = pf.to_ascii_lowercase();
    ["422", "444", "rgb", "bgr", "gbr", "gray", "pal", "ya"]
        .iter()
        .any(|pat| lower.contains(pat))
}

/// Computes aspect-preserving, no-upscale, even target dimensions `(w, h)` for `scale_cuda`.
/// Returns `None` when source dimensions are missing/invalid.
pub(crate) fn compute_even_scale_dims(
    src_w: u32,
    src_h: u32,
    max_w: u32,
    max_h: u32,
) -> Option<(u32, u32)> {
    if src_w < 2 || src_h < 2 {
        return None;
    }
    let mw = max_w.max(320) & !1;
    let mh = max_h.max(180) & !1;
    let scale = (mw as f64 / src_w as f64)
        .min(mh as f64 / src_h as f64)
        .min(1.0);
    let tw = (((src_w as f64 * scale).round() as u32).clamp(2, mw)) & !1;
    let th = (((src_h as f64 * scale).round() as u32).clamp(2, mh)) & !1;
    if tw < 2 || th < 2 {
        None
    } else {
        Some((tw, th))
    }
}

/// O15 Phase 3: conservative fail-closed eligibility gate for GPU-resident
/// `NVDEC → CUDA → scale_cuda (9-tap Lanczos, NV12) → setsar=1 → NVENC`.
///
/// Explicitly excludes HDR10/HLG/DoVi, interlaced inputs, `hqdn3d` (`<= 300k`),
/// non-8-bit or unsupported pixel formats, non-NVENC encoders (incl. dormant AV1),
/// and SmartRemux / AudioOnly modes.
pub(crate) fn should_use_cuda_scale(spec: &FfmpegCommandSpec, cuda_disabled: bool) -> bool {
    if cuda_disabled || !matches!(spec.mode, HostEncodeMode::Transcode) {
        return false;
    }
    let target_k = spec.target_kbps.clamp(70, 8_000);
    if target_k <= 300 {
        // Keep existing CPU `hqdn3d` path for ultra-low bitrates.
        return false;
    }
    if spec.media.is_hdr10 || spec.media.is_hlg || spec.media.is_dovi_p5 || spec.media.is_interlaced
    {
        return false;
    }
    if spec.media.pix_fmt.as_deref() != Some("yuv420p") {
        return false;
    }
    if !matches!(
        spec.media.video_codec.as_deref(),
        Some("h264" | "hevc" | "av1" | "vp9")
    ) {
        return false;
    }
    let eff_encoder =
        resolve_initial_session_encoder(spec.encoder, detect_logical_cpus(), target_k);
    if !matches!(
        eff_encoder,
        StreamEncoderKind::HevcNvenc | StreamEncoderKind::H264Nvenc
    ) {
        return false;
    }
    compute_even_scale_dims(
        spec.media.width,
        spec.media.height,
        spec.max_width,
        spec.max_height,
    )
    .is_some()
}

pub(crate) fn should_use_d3d11va_for_media(media: &ProbedMediaInfo) -> bool {
    if !media.has_video {
        return false;
    }
    if is_unsupported_d3d11va_chroma(media.pix_fmt.as_deref()) {
        return false;
    }
    let vcodec = media.video_codec.as_deref().unwrap_or("");
    if !matches!(vcodec, "h264" | "hevc" | "av1" | "vp9") {
        return false;
    }
    if is_high_bitdepth_pix_fmt(media.pix_fmt.as_deref()) && media.width <= 2048 {
        return false;
    }
    match vcodec {
        "h264" | "hevc" => media.width > 1920 || media.height > 1080,
        _ => true,
    }
}

pub fn extract_remux_keyframes(path: &Path) -> Result<Vec<f64>, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp4" | "mov" | "m4v" => extract_mp4_keyframe_times(path),
        "mkv" => extract_mkv_cues_times(path),
        _ => Err("Unsupported container for Smart Remux keyframe index".to_string()),
    }
}

/// Pure function building exact `ffmpeg.exe` arguments (never invokes a shell).
pub fn build_ffmpeg_args(spec: &FfmpegCommandSpec) -> Vec<String> {
    build_ffmpeg_args_with_cuda(spec, false)
}

/// Pure function building exact `ffmpeg.exe` arguments, optionally enabling the guarded
/// O15 Phase 3 GPU-resident `cuda → scale_cuda (nv12, lanczos) → setsar=1 → nvenc` path
/// when `cuda_enabled && should_use_cuda_scale(spec, false)`.
pub(crate) fn build_ffmpeg_args_with_cuda(
    spec: &FfmpegCommandSpec,
    cuda_enabled: bool,
) -> Vec<String> {
    let mut args = vec!["-hide_banner".to_string(), "-nostdin".to_string()];
    let input_str = normalize_ffmpeg_input_path(&spec.input_path);
    let target_k = spec.target_kbps.clamp(70, 8_000);
    let is_nvenc = matches!(
        spec.encoder,
        StreamEncoderKind::HevcNvenc | StreamEncoderKind::H264Nvenc
    );
    // Keep tight VBV for CBR, weak-uplink startup (<= 900k incl. 750k initial tier), and non-NVENC.
    // Widen VBV only for NVENC VBR strictly above 900k so seg=0 never bursts into 250k/700k uplinks.
    let (maxrate_mult, bufsize_mult) = if target_k <= 300 {
        (1.04, 0.55)
    } else if target_k <= 500 {
        (1.06, 0.65)
    } else if target_k <= 900 || !is_nvenc {
        (1.08, 0.70)
    } else {
        (1.50, 2.50)
    };
    let maxrate_k = ((target_k as f64) * maxrate_mult).round() as u32;
    let bufsize_k = ((target_k as f64) * bufsize_mult).round() as u32;

    match spec.mode {
        HostEncodeMode::AudioOnly => {
            if spec.aligned_start_secs > 0.001 {
                args.push("-ss".to_string());
                args.push(format!("{:.3}", spec.aligned_start_secs));
            }
            args.push("-i".to_string());
            args.push(input_str);
            let aidx = spec.audio_ff_index;
            args.extend([
                "-map".to_string(),
                match aidx {
                    Some(i) => format!("0:{i}?"),
                    None => "0:a:0?".to_string(),
                },
                "-map_chapters".to_string(),
                "-1".to_string(),
                "-sn".to_string(),
                "-dn".to_string(),
                "-vn".to_string(),
                "-c:a".to_string(),
                "libopus".to_string(),
                "-ar".to_string(),
                "48000".to_string(),
                "-b:a".to_string(),
                "96k".to_string(),
                "-ac".to_string(),
                "2".to_string(),
                "-avoid_negative_ts".to_string(),
                "make_zero".to_string(),
                "-f".to_string(),
                "mp4".to_string(),
                "-frag_duration".to_string(),
                "3000000".to_string(),
                "-movflags".to_string(),
                "empty_moov+default_base_moof".to_string(),
                "pipe:1".to_string(),
            ]);
            return args;
        }
        HostEncodeMode::SmartRemux => {
            if spec.aligned_start_secs > 0.001 {
                // With `-noaccurate_seek` + `-c:v copy`, FFmpeg seeks to the latest keyframe
                // <= `-ss`. Subtracting 50ms (or even passing the exact keyframe timestamp when
                // AAC priming / MP4 edit-list offsets shift it slightly) snaps backward to the
                // PREVIOUS keyframe. Nudging +50ms inside the target GOP (<< 0.50s min GOP)
                // lands strictly on the intended keyframe every time.
                let seek_target = spec.aligned_start_secs + 0.050;
                args.push("-ss".to_string());
                args.push(format!("{seek_target:.3}"));
                args.push("-noaccurate_seek".to_string());
            }
            args.push("-i".to_string());
            args.push(input_str);
            args.extend(["-map".to_string(), "0:V:0".to_string()]);
            if let Some(aidx) = spec.audio_ff_index {
                args.extend(["-map".to_string(), format!("0:{aidx}?")]);
            } else if spec.media.has_audio {
                args.extend(["-map".to_string(), "0:a:0?".to_string()]);
            }
            args.extend([
                "-map_chapters".to_string(),
                "-1".to_string(),
                "-sn".to_string(),
                "-dn".to_string(),
            ]);
            args.extend(["-c:v".to_string(), "copy".to_string()]);
            // O8-B: Stamp exact BT.2020 VUI tags only for validated HDR10 or HLG 10-bit HEVC
            // SmartRemux (never for SDR, never for DoVi-P5, never for conflicting HDR10+HLG).
            if !spec.media.is_dovi_p5 && spec.media.video_codec.as_deref() == Some("hevc") {
                if spec.media.is_hdr10 && !spec.media.is_hlg {
                    args.extend([
                        "-bsf:v".to_string(),
                        "hevc_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9"
                            .to_string(),
                    ]);
                } else if spec.media.is_hlg && !spec.media.is_hdr10 {
                    args.extend([
                        "-bsf:v".to_string(),
                        "hevc_metadata=colour_primaries=9:transfer_characteristics=18:matrix_coefficients=9"
                            .to_string(),
                    ]);
                }
            }
            if spec.media.has_audio {
                let a_codec = spec.media.audio_codec.as_deref().unwrap_or("");
                let a_kbps = spec.media.audio_bitrate_kbps.unwrap_or(256);
                if matches!(a_codec, "aac" | "opus") && a_kbps <= 128 {
                    args.extend(["-c:a".to_string(), "copy".to_string()]);
                } else {
                    append_opus_audio_args(&mut args, &spec.media, spec.audio_ff_index, target_k);
                }
            }
            args.extend([
                "-avoid_negative_ts".to_string(),
                "make_zero".to_string(),
                "-flags".to_string(),
                "+global_header".to_string(),
            ]);
            append_fmp4_or_tee_output(&mut args, spec);
            return args;
        }
        HostEncodeMode::Transcode => {}
    }

    // Hardware decoding:
    // - O15 Phase 3: eligible 8-bit SDR NVENC streams keep frames GPU-resident on CUDA.
    // - Otherwise keep existing d3d11va (no -hwaccel_output_format d3d11 so CPU filters work).
    let use_cuda_zero_copy = cuda_enabled && should_use_cuda_scale(spec, false);
    if use_cuda_zero_copy {
        args.extend([
            "-hwaccel".to_string(),
            "cuda".to_string(),
            "-hwaccel_output_format".to_string(),
            "cuda".to_string(),
        ]);
    } else if spec.use_d3d11va_decode
        && !is_unsupported_d3d11va_chroma(spec.media.pix_fmt.as_deref())
        && !(is_high_bitdepth_pix_fmt(spec.media.pix_fmt.as_deref()) && spec.media.width <= 2048)
    {
        let vcodec = spec.media.video_codec.as_deref().unwrap_or("");
        if matches!(vcodec, "h264" | "hevc" | "av1" | "vp9") {
            args.extend(["-hwaccel".to_string(), "d3d11va".to_string()]);
        }
    }
    if spec.aligned_start_secs > 0.001 {
        args.push("-ss".to_string());
        args.push(format!("{:.3}", spec.aligned_start_secs));
    }
    args.push("-i".to_string());
    args.push(input_str);
    args.extend(["-map".to_string(), "0:V:0".to_string()]);
    if let Some(aidx) = spec.audio_ff_index {
        args.extend(["-map".to_string(), format!("0:{aidx}?")]);
    } else if spec.media.has_audio {
        args.extend(["-map".to_string(), "0:a:0?".to_string()]);
    }
    args.extend([
        "-map_chapters".to_string(),
        "-1".to_string(),
        "-sn".to_string(),
        "-dn".to_string(),
    ]);

    // Video filter graph: deinterlace (if needed) + anamorphic-safe even-dimension scale (no upscale) + HDR tone-map + nv12
    let mut vf_parts = Vec::new();
    if use_cuda_zero_copy {
        let (tw, th) = compute_even_scale_dims(
            spec.media.width,
            spec.media.height,
            spec.max_width,
            spec.max_height,
        )
        .expect("should_use_cuda_scale verified even dims");
        vf_parts.push(format!(
            "scale_cuda=w={tw}:h={th}:interp_algo=lanczos:format=nv12,setsar=1"
        ));
    } else {
        if spec.media.is_interlaced {
            vf_parts.push("bwdif=mode=0:parity=-1:deint=1".to_string());
        }
        let max_w = spec.max_width.max(320) & !1;
        let max_h = spec.max_height.max(180) & !1;
        vf_parts.push(format!(
            "scale='min({max_w},trunc(oh*dar/2)*2)':'min({max_h},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1"
        ));
        if target_k <= 300 {
            // Lightweight post-scale denoise removes grain that steals ~30% of ultra-low bitrates.
            vf_parts.push("hqdn3d=1.2:1.2:3:3".to_string());
        }
        if spec.media.is_hdr10 || spec.media.is_hlg || spec.media.is_dovi_p5 {
            if spec.vulkan_libplacebo {
                vf_parts.push(
                    "libplacebo=tonemapping=hable:colorspace=bt709:color_primaries=bt709:color_trc=bt709:format=nv12"
                        .to_string(),
                );
            } else {
                // Downscale happened first above so CPU tone-map is ~9x faster than full 4K.
                // Prepend setparams so zscale always has explicit input BT.2020/transfer metadata
                // even after scale drops or leaves transfer unset (avoids error 3074).
                let hdr_trc = if spec.media.is_hlg && !spec.media.is_hdr10 {
                    "arib-std-b67"
                } else {
                    "smpte2084"
                };
                vf_parts.push(format!(
                    "setparams=color_primaries=bt2020:color_trc={hdr_trc}:colorspace=bt2020nc:range=tv,zscale=pin=bt2020:tin={hdr_trc}:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=nv12"
                ));
            }
        } else {
            vf_parts.push("format=nv12".to_string());
        }
    }
    args.extend(["-vf".to_string(), vf_parts.join(",")]);

    // Explicit BT.709 color tags so 480p/540p never shift to BT.601 in mpv
    args.extend([
        "-color_primaries".to_string(),
        "bt709".to_string(),
        "-color_trc".to_string(),
        "bt709".to_string(),
        "-colorspace".to_string(),
        "bt709".to_string(),
        "-color_range".to_string(),
        "tv".to_string(),
    ]);

    // Exact CFR GOP matching Virtual VOD #EXTINF grid (never -output_ts_offset!)
    args.extend([
        "-fps_mode".to_string(),
        "cfr".to_string(),
        "-r".to_string(),
        format!("{}/{}", spec.grid.fps_num, spec.grid.fps_den),
        "-g".to_string(),
        spec.grid.gop_frames.to_string(),
        "-keyint_min".to_string(),
        spec.grid.gop_frames.to_string(),
    ]);

    // Per-encoder rate control (never -crf on GPU, never -tune zerolatency on libx264).
    // Never silently substitute an arbitrary x265 pool count if eligibility fails.
    let eff_encoder =
        resolve_initial_session_encoder(spec.encoder, detect_logical_cpus(), target_k);
    args.extend(["-c:v".to_string(), eff_encoder.ffmpeg_name().to_string()]);
    match eff_encoder {
        StreamEncoderKind::Av1Nvenc => {
            // O16b Phase 1: 8-bit SDR AV1 hardware encoding (verified with bundled ffmpeg + mpv).
            args.extend([
                "-preset".to_string(),
                "p5".to_string(),
                "-no-scenecut".to_string(),
                "1".to_string(),
                "-b:v".to_string(),
                format!("{target_k}k"),
            ]);
        }
        StreamEncoderKind::HevcNvenc | StreamEncoderKind::H264Nvenc => {
            let eff_tier =
                if spec.media.width >= 3200 && spec.nvenc_tier == NvencQualityTier::HqMultipass {
                    NvencQualityTier::Balanced
                } else {
                    spec.nvenc_tier
                };
            // O6-A v3: selective spatial AQ ONLY on HevcNvenc <= 900k (tight VBV, no -bf 2),
            // keeping -aq-strength 8 on HqMultipass. Keep NO-AQ on H264Nvenc (all bitrates) and
            // HevcNvenc > 900k (widened 1.50x/2.50x VBV + probe-gated -bf 2). Preserve -no-scenecut 1.
            if spec.nvenc_bframes && target_k > 900 {
                args.extend(["-bf".to_string(), "2".to_string()]);
            }
            let enable_hevc_low_aq = spec.encoder == StreamEncoderKind::HevcNvenc
                && target_k <= 900
                && !(eff_tier == NvencQualityTier::Compat && target_k <= 650);
            if enable_hevc_low_aq {
                args.extend(["-spatial-aq".to_string(), "1".to_string()]);
                if eff_tier == NvencQualityTier::HqMultipass {
                    args.extend(["-aq-strength".to_string(), "8".to_string()]);
                }
            }
            if target_k <= 650 {
                // Strict CBR at <= 650 kbps so NVENC never overshoots into weak uplinks.
                match eff_tier {
                    NvencQualityTier::HqMultipass => args.extend([
                        "-preset".to_string(),
                        "p5".to_string(),
                        "-tune".to_string(),
                        "hq".to_string(),
                        "-multipass".to_string(),
                        "qres".to_string(),
                        "-rc".to_string(),
                        "cbr".to_string(),
                        "-rc-lookahead".to_string(),
                        "20".to_string(),
                        "-no-scenecut".to_string(),
                        "1".to_string(),
                        "-b:v".to_string(),
                        format!("{target_k}k"),
                    ]),
                    NvencQualityTier::Balanced => args.extend([
                        "-preset".to_string(),
                        "p4".to_string(),
                        "-rc".to_string(),
                        "cbr".to_string(),
                        "-no-scenecut".to_string(),
                        "1".to_string(),
                        "-b:v".to_string(),
                        format!("{target_k}k"),
                    ]),
                    NvencQualityTier::Compat => args.extend([
                        "-preset".to_string(),
                        "p2".to_string(),
                        "-rc".to_string(),
                        "cbr".to_string(),
                        "-no-scenecut".to_string(),
                        "1".to_string(),
                        "-b:v".to_string(),
                        format!("{target_k}k"),
                    ]),
                }
            } else {
                match eff_tier {
                    NvencQualityTier::HqMultipass => args.extend([
                        "-preset".to_string(),
                        "p5".to_string(),
                        "-tune".to_string(),
                        "hq".to_string(),
                        "-multipass".to_string(),
                        "qres".to_string(),
                        "-rc".to_string(),
                        "vbr".to_string(),
                        "-cq".to_string(),
                        "0".to_string(),
                        "-rc-lookahead".to_string(),
                        "20".to_string(),
                        "-no-scenecut".to_string(),
                        "1".to_string(),
                        "-b:v".to_string(),
                        format!("{target_k}k"),
                    ]),
                    NvencQualityTier::Balanced => args.extend([
                        "-preset".to_string(),
                        "p4".to_string(),
                        "-rc".to_string(),
                        "vbr".to_string(),
                        "-cq".to_string(),
                        "0".to_string(),
                        "-no-scenecut".to_string(),
                        "1".to_string(),
                        "-b:v".to_string(),
                        format!("{target_k}k"),
                    ]),
                    NvencQualityTier::Compat => args.extend([
                        "-preset".to_string(),
                        "p2".to_string(),
                        "-rc".to_string(),
                        "vbr".to_string(),
                        "-cq".to_string(),
                        "0".to_string(),
                        "-no-scenecut".to_string(),
                        "1".to_string(),
                        "-b:v".to_string(),
                        format!("{target_k}k"),
                    ]),
                }
            }
        }
        StreamEncoderKind::HevcQsv | StreamEncoderKind::H264Qsv => {
            args.extend([
                "-preset".to_string(),
                "fast".to_string(),
                "-global_quality".to_string(),
                "28".to_string(),
                "-b:v".to_string(),
                format!("{target_k}k"),
            ]);
        }
        StreamEncoderKind::HevcAmf | StreamEncoderKind::H264Amf => {
            args.extend([
                "-rc".to_string(),
                "vbr_latency".to_string(),
                "-qp_i".to_string(),
                "26".to_string(),
                "-qp_p".to_string(),
                "28".to_string(),
                "-quality".to_string(),
                "speed".to_string(),
                "-b:v".to_string(),
                format!("{target_k}k"),
            ]);
        }
        StreamEncoderKind::HevcD3d12va | StreamEncoderKind::H264D3d12va => {
            args.extend(["-b:v".to_string(), format!("{target_k}k")]);
        }
        StreamEncoderKind::Libx265 => {
            let pools = select_libx265_pools(detect_logical_cpus(), target_k)
                .expect("resolve_initial_session_encoder guarantees eligible libx265 pools");
            let x265_params = format_x265_params(spec.grid.gop_frames, maxrate_k, bufsize_k, pools);
            args.extend([
                "-preset".to_string(),
                "veryfast".to_string(),
                "-forced-idr".to_string(),
                "1".to_string(),
                "-b:v".to_string(),
                format!("{target_k}k"),
                "-x265-params".to_string(),
                x265_params,
            ]);
        }
        StreamEncoderKind::Libx264 => {
            let crf = if target_k <= 150 {
                "32"
            } else if target_k <= 280 {
                "29"
            } else if target_k <= 500 {
                "26"
            } else {
                "24"
            };
            args.extend([
                "-preset".to_string(),
                "veryfast".to_string(),
                "-crf".to_string(),
                crf.to_string(),
                "-sc_threshold".to_string(),
                "0".to_string(),
                "-bf".to_string(),
                "2".to_string(),
                "-rc-lookahead".to_string(),
                "4".to_string(),
            ]);
        }
    }
    args.extend([
        "-maxrate".to_string(),
        format!("{maxrate_k}k"),
        "-bufsize".to_string(),
        format!("{bufsize_k}k"),
        "-video_track_timescale".to_string(),
        "24000".to_string(),
        "-tag:v".to_string(),
        codec_tag_for_encoder(eff_encoder).to_string(),
        "-bsf:v".to_string(),
        "dump_extra=freq=keyframe".to_string(),
    ]);

    if spec.media.has_audio {
        append_opus_audio_args(&mut args, &spec.media, spec.audio_ff_index, target_k);
    }

    args.extend([
        "-avoid_negative_ts".to_string(),
        "make_zero".to_string(),
        "-flags".to_string(),
        "+global_header".to_string(),
    ]);
    append_fmp4_or_tee_output(&mut args, spec);
    args
}

fn append_fmp4_or_tee_output(args: &mut Vec<String>, spec: &FfmpegCommandSpec) {
    if let Some(port) = spec.audio_only_tee_port {
        if spec.media.has_audio
            && matches!(
                spec.mode,
                HostEncodeMode::Transcode | HostEncodeMode::SmartRemux
            )
        {
            args.extend([
                "-f".to_string(),
                "tee".to_string(),
                format!(
                    "[f=mp4:movflags=frag_keyframe+empty_moov+default_base_moof]pipe:1|[f=mp4:movflags=frag_keyframe+empty_moov+default_base_moof:frag_duration=3000000:select=a]tcp://127.0.0.1:{port}"
                ),
            ]);
            return;
        }
    }
    args.extend([
        "-f".to_string(),
        "mp4".to_string(),
        "-movflags".to_string(),
        "frag_keyframe+empty_moov+default_base_moof".to_string(),
        "pipe:1".to_string(),
    ]);
}

fn append_opus_audio_args(
    args: &mut Vec<String>,
    media: &ProbedMediaInfo,
    audio_ff_index: Option<u32>,
    target_kbps: u32,
) {
    let audio_k = if target_kbps <= 150 {
        "24k"
    } else if target_kbps <= 220 {
        "36k"
    } else if target_kbps <= 450 {
        "48k"
    } else {
        "64k"
    };
    args.extend([
        "-c:a".to_string(),
        "libopus".to_string(),
        "-ar".to_string(),
        "48000".to_string(),
        "-b:a".to_string(),
        audio_k.to_string(),
        "-ac".to_string(),
        "2".to_string(),
        "-application".to_string(),
        "audio".to_string(),
        "-vbr".to_string(),
        "on".to_string(),
        "-compression_level".to_string(),
        "10".to_string(),
    ]);
    let selected_channels = audio_ff_index
        .and_then(|idx| {
            media
                .audio_stream_channels
                .iter()
                .find(|&&(s, _)| s == idx)
                .map(|&(_, ch)| ch)
        })
        .unwrap_or(media.audio_channels);
    if selected_channels >= 6 {
        // Gentle ITU-R BS.775 stereo downmix (+1.5dB center) without aggressive dynaudnorm
        // so mpv's client-side Dialogue Boost remains clean.
        args.extend([
            "-af".to_string(),
            "pan=stereo|FL=0.5*FC+0.707*FL+0.5*BL+0.5*SL|FR=0.5*FC+0.707*FR+0.5*BR+0.5*SR"
                .to_string(),
        ]);
    }
    if let Some(ref lang) = media.audio_lang {
        let clean: String = lang
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .take(12)
            .collect();
        if !clean.is_empty() {
            args.extend(["-metadata:s:a:0".to_string(), format!("language={clean}")]);
        }
    }
    if let Some(ref title) = media.audio_title {
        let clean: String = title.chars().filter(|c| !c.is_control()).take(64).collect();
        if !clean.is_empty() {
            args.extend(["-metadata:s:a:0".to_string(), format!("title={clean}")]);
        }
    }
}

fn parse_ffmpeg_stream_index(line: &str) -> Option<u32> {
    let pos = line.find("Stream #0:")?;
    let after = &line[pos + "Stream #0:".len()..];
    let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    digits.parse::<u32>().ok()
}

fn parse_audio_channel_count(fields: &[&str]) -> u32 {
    for f in fields {
        let fl = f.to_ascii_lowercase();
        if fl == "mono" {
            return 1;
        } else if fl == "stereo" || fl == "downmix" {
            return 2;
        } else if fl.contains("2.1") || fl.contains("3.0") {
            return 3;
        } else if fl == "quad" || fl.contains("quad(") || fl.contains("4.0") || fl.contains("3.1") {
            return 4;
        } else if fl.contains("5.0") || fl.contains("4.1") {
            return 5;
        } else if fl.contains("5.1") {
            return 6;
        } else if fl.contains("6.1") || fl.contains("6.0") {
            return 7;
        } else if fl.contains("7.1") || fl.contains("7.0") || fl.contains("octagonal") {
            return 8;
        } else if let Some(ch_str) = fl.strip_suffix(" channels") {
            if let Ok(v) = ch_str
                .split_whitespace()
                .last()
                .unwrap_or("")
                .parse::<u32>()
            {
                return v.clamp(1, 16);
            }
        }
    }
    0
}

/// Extracts an audio bitrate in kb/s from a single comma-separated FFmpeg `Audio:` field,
/// allowing trailing parenthesized stream disposition metadata such as `(default)` or `(forced)`.
pub(crate) fn parse_ffmpeg_audio_bitrate_kbps(field: &str) -> Option<u32> {
    let mut trimmed = field.trim();
    while let Some(without_paren) = trimmed.strip_suffix(')') {
        let open = without_paren.rfind('(')?;
        let inner = without_paren[open + 1..].trim();
        if inner.is_empty() {
            return None;
        }
        trimmed = without_paren[..open].trim_end();
    }
    let num_part = if let Some(rest) = trimmed.strip_suffix(" kb/s") {
        rest.trim_end()
    } else if let Some(rest) = trimmed.strip_suffix(" KB/S") {
        rest.trim_end()
    } else {
        let lower = trimmed.to_ascii_lowercase();
        if !lower.ends_with(" kb/s") {
            return None;
        }
        trimmed[..trimmed.len() - 5].trim_end()
    };
    let token = num_part.split_whitespace().last()?;
    if token.is_empty() || !token.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    token.parse::<u32>().ok().filter(|&v| v > 0)
}

/// Parses `ffmpeg.exe -hide_banner -i <path>` stderr output (zero `ffprobe.exe` needed).
pub fn parse_ffmpeg_probe_stderr(stderr: &str) -> ProbedMediaInfo {
    let mut info = ProbedMediaInfo {
        fps_num: 24,
        fps_den: 1,
        ..Default::default()
    };
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("smpte2084") {
        info.is_hdr10 = true;
    }
    if lower.contains("arib-std-b67") {
        info.is_hlg = true;
    }
    if lower.contains("dovi configuration record") && lower.contains("profile: 5") {
        info.is_dovi_p5 = true;
    }

    let mut saw_fps = false;
    let mut tbr_fps: Option<f64> = None;

    for line in stderr.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("Duration:") {
            if let Some(ts) = rest.split(',').next() {
                info.duration_secs = parse_hms_duration(ts.trim());
            }
            if let Some(br_pos) = rest.find("bitrate:") {
                let br_part = rest[br_pos + "bitrate:".len()..].trim();
                if let Some(num) = br_part.split_whitespace().next() {
                    if let Ok(k) = num.parse::<u32>() {
                        info.total_bitrate_kbps = Some(k);
                    }
                }
            }
        } else if t.starts_with("Stream #") && t.contains("Video:") && !t.contains("attached pic") {
            if !info.has_video {
                info.has_video = true;
                let tl = t.to_ascii_lowercase();
                if tl.contains("top first")
                    || tl.contains("bottom first")
                    || tl.contains("top coded first")
                    || tl.contains("bottom coded first")
                    || tl.contains(", interlaced")
                {
                    info.is_interlaced = true;
                }
                if let Some(after) = t.split("Video:").nth(1) {
                    let fields: Vec<&str> = after.split(',').map(|s| s.trim()).collect();
                    if let Some(first) = fields.first() {
                        info.video_codec = first
                            .split_whitespace()
                            .next()
                            .map(|c| c.to_ascii_lowercase());
                    }
                    if let Some(pix) = fields.get(1) {
                        info.pix_fmt = pix
                            .split([' ', '('])
                            .next()
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_ascii_lowercase());
                    }
                    for f in &fields {
                        if info.width == 0 {
                            if let Some((w, h)) = parse_resolution_token(f) {
                                info.width = w;
                                info.height = h;
                            }
                        }
                        if let Some(fps_str) = f.strip_suffix(" fps") {
                            if let Ok(fps) = fps_str.trim().parse::<f64>() {
                                let (n, d) = rational_from_fps(fps);
                                info.fps_num = n;
                                info.fps_den = d;
                                saw_fps = true;
                            }
                        } else if let Some(tbr_str) = f.strip_suffix(" tbr") {
                            if let Ok(v) = tbr_str.trim().parse::<f64>() {
                                if v.is_finite() && v > 1.0 && v <= 240.0 {
                                    tbr_fps = Some(v);
                                }
                            }
                        }
                    }
                }
            }
        } else if t.starts_with("Stream #") && t.contains("Audio:") {
            if let Some(after) = t.split("Audio:").nth(1) {
                let fields: Vec<&str> = after.split(',').map(|s| s.trim()).collect();
                let ch = parse_audio_channel_count(&fields);
                if ch > 0 {
                    if let Some(sidx) = parse_ffmpeg_stream_index(t) {
                        info.audio_stream_channels.push((sidx, ch));
                    }
                }
                if !info.has_audio {
                    info.has_audio = true;
                    if let Some(first) = fields.first() {
                        info.audio_codec = first
                            .split_whitespace()
                            .next()
                            .map(|c| c.to_ascii_lowercase());
                    }
                    info.audio_channels = ch;
                    for f in &fields {
                        if let Some(v) = parse_ffmpeg_audio_bitrate_kbps(f) {
                            info.audio_bitrate_kbps = Some(v);
                        }
                    }
                }
            }
        }
    }
    if !saw_fps {
        if let Some(v) = tbr_fps {
            let (n, d) = rational_from_fps(v);
            info.fps_num = n;
            info.fps_den = d;
        }
    }
    info
}

fn parse_hms_duration(ts: &str) -> Option<f64> {
    if ts.eq_ignore_ascii_case("N/A") {
        return None;
    }
    let mut parts = ts.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    let total = h * 3600.0 + m * 60.0 + s;
    if total.is_finite() && total > 0.0 {
        Some(total)
    } else {
        None
    }
}

fn parse_resolution_token(field: &str) -> Option<(u32, u32)> {
    let tok = field.split_whitespace().next()?;
    let (w, h) = tok.split_once('x')?;
    let width = w.parse::<u32>().ok()?;
    let height = h.parse::<u32>().ok()?;
    if width >= 16 && height >= 16 && width <= 16_384 && height <= 16_384 {
        Some((width, height))
    } else {
        None
    }
}

fn rational_from_fps(fps: f64) -> (u32, u32) {
    if (fps - 23.976).abs() < 0.05 {
        (24_000, 1_001)
    } else if (fps - 29.97).abs() < 0.05 {
        (30_000, 1_001)
    } else if (fps - 59.94).abs() < 0.05 {
        (60_000, 1_001)
    } else if fps.is_finite() && fps > 1.0 && fps <= 240.0 {
        (fps.round() as u32, 1)
    } else {
        (24, 1)
    }
}

pub fn parse_ffmpeg_speed(line: &str) -> Option<f64> {
    let pos = line.find("speed=")?;
    let after = line[pos + "speed=".len()..].trim_start();
    let token = after.split(['x', ' ', '\t']).next()?;
    let val = token.parse::<f64>().ok()?;
    if val.is_finite() && val >= 0.0 {
        Some(val)
    } else {
        None
    }
}

pub async fn probe_media_file(ffmpeg_exe: &Path, file_path: &Path) -> ProbedMediaInfo {
    let mut cmd = Command::new(ffmpeg_exe);
    cmd.args(["-hide_banner", "-nostdin", "-i"])
        .arg(normalize_ffmpeg_input_path(file_path))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let fallback = || ProbedMediaInfo {
        has_video: true,
        has_audio: true,
        fps_num: 24,
        fps_den: 1,
        ..Default::default()
    };
    let Ok(output) = tokio::time::timeout(Duration::from_secs(8), cmd.output()).await else {
        return fallback();
    };
    match output {
        Ok(out) => {
            let info = parse_ffmpeg_probe_stderr(&String::from_utf8_lossy(&out.stderr));
            if !info.has_video && !info.has_audio {
                fallback()
            } else {
                info
            }
        }
        Err(_) => fallback(),
    }
}

async fn test_encoder_available(ffmpeg_exe: &Path, encoder: StreamEncoderKind) -> bool {
    let mut cmd = Command::new(ffmpeg_exe);
    cmd.args([
        "-hide_banner",
        "-nostdin",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x144:d=0.1",
        "-frames:v",
        "1",
        "-pix_fmt",
        "nv12",
        "-c:v",
        encoder.ffmpeg_name(),
        "-f",
        "null",
        "-",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    match tokio::time::timeout(Duration::from_secs(2), cmd.status()).await {
        Ok(Ok(status)) => status.success(),
        _ => false,
    }
}

async fn test_vulkan_libplacebo(ffmpeg_exe: &Path) -> bool {
    let mut cmd = Command::new(ffmpeg_exe);
    cmd.args([
        "-hide_banner",
        "-nostdin",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x144:d=0.1",
        "-frames:v",
        "1",
        "-vf",
        "libplacebo=colorspace=bt709:color_primaries=bt709:color_trc=bt709:format=nv12",
        "-f",
        "null",
        "-",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    match tokio::time::timeout(Duration::from_secs(2), cmd.status()).await {
        Ok(Ok(status)) => status.success(),
        _ => false,
    }
}

async fn probe_nvenc_quality_tier(
    ffmpeg_exe: &Path,
    encoder: StreamEncoderKind,
) -> NvencQualityTier {
    if !matches!(
        encoder,
        StreamEncoderKind::HevcNvenc | StreamEncoderKind::H264Nvenc
    ) {
        return NvencQualityTier::Compat;
    }
    let test_args = |extra: &[&str]| {
        let mut cmd = Command::new(ffmpeg_exe);
        cmd.args([
            "-hide_banner",
            "-nostdin",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x144:d=0.1",
            "-frames:v",
            "1",
            "-pix_fmt",
            "nv12",
            "-c:v",
            encoder.ffmpeg_name(),
        ])
        .args(extra)
        .args(["-f", "null", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    };
    let hq = [
        "-preset",
        "p5",
        "-tune",
        "hq",
        "-multipass",
        "qres",
        "-rc",
        "cbr",
        "-rc-lookahead",
        "20",
        "-no-scenecut",
        "1",
        "-b:v",
        "400k",
        "-maxrate",
        "424k",
        "-bufsize",
        "260k",
    ];
    let mut c1 = test_args(&hq);
    if matches!(tokio::time::timeout(Duration::from_secs(2), c1.status()).await, Ok(Ok(s)) if s.success())
    {
        return NvencQualityTier::HqMultipass;
    }
    let bal = [
        "-preset",
        "p4",
        "-rc",
        "cbr",
        "-no-scenecut",
        "1",
        "-b:v",
        "400k",
        "-maxrate",
        "424k",
        "-bufsize",
        "260k",
    ];
    let mut c2 = test_args(&bal);
    if matches!(tokio::time::timeout(Duration::from_secs(2), c2.status()).await, Ok(Ok(s)) if s.success())
    {
        return NvencQualityTier::Balanced;
    }
    NvencQualityTier::Compat
}

async fn probe_nvenc_bframes(ffmpeg_exe: &Path, encoder: StreamEncoderKind) -> bool {
    if !matches!(
        encoder,
        StreamEncoderKind::HevcNvenc | StreamEncoderKind::H264Nvenc
    ) {
        return false;
    }
    let mut cmd = Command::new(ffmpeg_exe);
    cmd.args([
        "-hide_banner",
        "-nostdin",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x144:d=0.25",
        "-frames:v",
        "6",
        "-pix_fmt",
        "nv12",
        "-c:v",
        encoder.ffmpeg_name(),
        "-bf",
        "2",
        "-rc",
        "vbr",
        "-no-scenecut",
        "1",
        "-b:v",
        "750k",
        "-maxrate",
        "1125k",
        "-bufsize",
        "1875k",
        "-f",
        "null",
        "-",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    matches!(
        tokio::time::timeout(Duration::from_secs(2), cmd.status()).await,
        Ok(Ok(s)) if s.success()
    )
}

static CACHED_PROBE: OnceLock<EncoderProbeResult> = OnceLock::new();

pub async fn probe_encoders_cached(ffmpeg_exe: &Path) -> EncoderProbeResult {
    if let Some(res) = CACHED_PROBE.get() {
        return res.clone();
    }
    let candidates = [
        StreamEncoderKind::HevcNvenc,
        StreamEncoderKind::HevcQsv,
        StreamEncoderKind::HevcAmf,
        StreamEncoderKind::HevcD3d12va,
        StreamEncoderKind::H264Nvenc,
        StreamEncoderKind::H264Qsv,
        StreamEncoderKind::H264Amf,
        StreamEncoderKind::H264D3d12va,
        StreamEncoderKind::Libx264,
    ];
    let mut available = Vec::new();
    for enc in candidates {
        if enc == StreamEncoderKind::Libx264 || test_encoder_available(ffmpeg_exe, enc).await {
            available.push(enc);
            if available.len() == 1 && enc != StreamEncoderKind::Libx264 {
                // Keep H.264/libx264 fallback known without probing every driver unnecessarily
                if let Some(fb) = enc.fallback() {
                    if fb != StreamEncoderKind::Libx264
                        && test_encoder_available(ffmpeg_exe, fb).await
                    {
                        available.push(fb);
                    }
                }
                available.push(StreamEncoderKind::Libx264);
                break;
            }
        }
    }
    if available.is_empty()
        && select_libx265_pools(detect_logical_cpus(), 750).is_some()
        && test_encoder_available(ffmpeg_exe, StreamEncoderKind::Libx265).await
    {
        available.push(StreamEncoderKind::Libx265);
        available.push(StreamEncoderKind::Libx264);
    }
    if available.first() == Some(&StreamEncoderKind::HevcNvenc)
        && test_encoder_available(ffmpeg_exe, StreamEncoderKind::Av1Nvenc).await
    {
        // Keep HevcNvenc as `selected` (default) until session peers confirm CAP_VIEWER_AV1.
        available.push(StreamEncoderKind::Av1Nvenc);
    }
    let selected = available
        .first()
        .copied()
        .unwrap_or(StreamEncoderKind::Libx264);
    let vulkan_libplacebo = test_vulkan_libplacebo(ffmpeg_exe).await;
    let nvenc_tier = probe_nvenc_quality_tier(ffmpeg_exe, selected).await;
    let nvenc_bframes = probe_nvenc_bframes(ffmpeg_exe, selected).await;
    let res = EncoderProbeResult {
        selected,
        available,
        vulkan_libplacebo,
        nvenc_tier,
        nvenc_bframes,
    };
    let _ = CACHED_PROBE.set(res.clone());
    res
}

/// Converts sorted keyframe timestamps into per-segment durations for Smart Remux Virtual VOD.
pub fn keyframes_to_seg_durations(keyframes: &[f64], total_duration: Option<f64>) -> Vec<f64> {
    if keyframes.is_empty() {
        return Vec::new();
    }
    let mut durations = Vec::with_capacity(keyframes.len());
    for i in 0..keyframes.len() {
        let cur = keyframes[i].max(0.0);
        let dur = if i + 1 < keyframes.len() {
            keyframes[i + 1] - cur
        } else if let Some(total) = total_duration {
            total - cur
        } else {
            3.0
        };
        durations.push(dur.max(0.1));
    }
    durations
}

/// Snaps a seek target to the largest keyframe index with `keyframes[i] <= target_secs`.
pub fn snap_seek_to_keyframe(keyframes: &[f64], target_secs: f64) -> (u32, f64) {
    if keyframes.is_empty() || !target_secs.is_finite() || target_secs <= 0.0 {
        return (0, 0.0);
    }
    let mut best = 0usize;
    for (i, &t) in keyframes.iter().enumerate() {
        if t <= target_secs + 1e-6 {
            best = i;
        } else {
            break;
        }
    }
    (best as u32, keyframes[best].max(0.0))
}

/// Computes seconds encoded ahead of the current viewer playhead (prevents post-120s deadlock).
pub fn compute_encoded_ahead_secs(
    aligned_start_secs: f64,
    encoded_secs: f64,
    playhead_secs: f64,
) -> f64 {
    let frontier = aligned_start_secs.max(0.0) + encoded_secs.max(0.0);
    (frontier - playhead_secs.max(0.0)).max(0.0)
}

struct ActiveHostSession {
    session_id: String,
    ffmpeg_exe: PathBuf,
    file_path: PathBuf,
    media: ProbedMediaInfo,
    mode: HostEncodeMode,
    encoder: StreamEncoderKind,
    cuda_disabled: Arc<AtomicBool>,
    d3d11va_disabled: Arc<AtomicBool>,
    hdr_fallback_stage: Arc<AtomicU8>,
    fallback_encoder: Arc<std::sync::Mutex<Option<StreamEncoderKind>>>,
    libx265_fallback_pending: Arc<AtomicBool>,
    vulkan_libplacebo: bool,
    nvenc_tier: NvencQualityTier,
    nvenc_bframes: bool,
    target_kbps: u32,
    max_width: u32,
    max_height: u32,
    audio_ff_index: Option<u32>,
    grid: TranscodeGrid,
    remux_keyframes: Option<Vec<f64>>,
    remux_durations: Option<Vec<f64>>,
    epoch: u16,
    epoch_start_secs: f64,
    epoch_started_at_ms: u64,
    next_seg_idx: Arc<AtomicU32>,
    last_abr_handoff_seg: u32,
    encoded_frontier_bits: Arc<AtomicU64>,
    audio_branch_active: bool,
    low_tier_stop_flag: Arc<AtomicBool>,
    low_tier_child: Arc<Mutex<Option<Child>>>,
    low_tier_task: Option<JoinHandle<()>>,
    low_tier_active: bool,
    low_tier_failed: bool,
    stop_flag: Arc<AtomicBool>,
    child: Arc<Mutex<Option<Child>>>,
    pump_task: Option<JoinHandle<()>>,
    ctrl_req_tx: Option<tokio::sync::mpsc::Sender<HostControlReq>>,
    _keep_awake: KeepAwakeGuard,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamPrewarmDto {
    pub file_path: String,
    pub mode: String,
    pub duration_secs: Option<f64>,
    pub has_hdr: bool,
}

struct PrewarmedEpisode {
    file_path: PathBuf,
    target_kbps: u32,
    media: ProbedMediaInfo,
    remux_keyframes: Option<Vec<f64>>,
    remux_durations: Option<Vec<f64>>,
    probed_at: std::time::Instant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamSwarmStatsDto {
    pub role: String,
    pub active_mirrors: u32,
    pub relayed_peers: u32,
    pub direct_peers: u32,
    pub upload_multiplier: f64,
    pub est_upload_kbps: u32,
    pub data_mode: String,
    pub buffered_ahead_ms: u64,
    pub epoch: u16,
    pub epoch_start_secs: f64,
    #[serde(default)]
    pub better_host_peer: Option<String>,
    #[serde(default)]
    pub better_host_upload_kbps: Option<u32>,
    #[serde(default)]
    pub dual_tier_active: bool,
    #[serde(default)]
    pub quality_priority: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamUploadProbeDto {
    pub measured_kbps: u32,
    pub recommended_kbps: u32,
    pub recommended_height: u32,
    pub direct_peer_used: bool,
}

#[derive(Debug, Default)]
struct HostSwarmCounters {
    active_mirrors: u32,
    relayed_peers: u32,
    direct_peers: u32,
    host_blocks_sent: u64,
    total_unique_blocks: u64,
    better_host_peer: Option<String>,
    better_host_upload_kbps: Option<u32>,
}

pub struct StreamHostController {
    inner: Mutex<Option<ActiveHostSession>>,
    transport: std::sync::RwLock<Option<Arc<crate::p2p::StreamTransportHandle>>>,
    p2p_tx: Mutex<Option<tokio::sync::mpsc::Sender<HostP2pEvent>>>,
    p2p_task: Mutex<Option<JoinHandle<()>>>,
    audio_watch_task: Mutex<Option<JoinHandle<()>>>,
    ctrl_req_tx: std::sync::Mutex<Option<tokio::sync::mpsc::Sender<HostControlReq>>>,
    audio_only_requesters: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    is_var_gop_remux: Arc<AtomicBool>,
    is_av1_active: Arc<AtomicBool>,
    av1_fallback_state: Arc<AtomicU8>,
    av1_session_gen: Arc<AtomicU64>,
    audio_only_branch_enabled: Arc<AtomicBool>,
    prewarm: Mutex<Option<PrewarmedEpisode>>,
    counters: Arc<std::sync::Mutex<HostSwarmCounters>>,
    data_mode: Arc<std::sync::RwLock<epilod_core::p2p_stream::SwarmDataMode>>,
    room_paused: Arc<AtomicBool>,
    playhead_bits: Arc<AtomicU64>,
    viewer_playhead_bits: Arc<AtomicU64>,
    viewer_last_seen_ms: Arc<AtomicU64>,
    viewer_needs_buffer_hold: Arc<AtomicBool>,
    active_seg_dur_bits: Arc<AtomicU64>,
    active_epoch: Arc<AtomicU32>,
    oldest_cached_seg: Arc<AtomicU32>,
    next_send_seg_atomic: Arc<AtomicU32>,
    max_abr_ceiling_kbps: Arc<AtomicU32>,
    active_max_height: Arc<AtomicU32>,
    quality_priority: Arc<AtomicBool>,
    allow_viewer_quality_control: Arc<AtomicBool>,
    dual_tier_active: Arc<AtomicBool>,
    has_active_session: Arc<AtomicBool>,
    seek_req_gen: Arc<AtomicU64>,
    pub last_speed_milli: Arc<AtomicU64>,
    app_handle: std::sync::RwLock<Option<tauri::AppHandle>>,
    logger: std::sync::RwLock<Option<Arc<std::sync::Mutex<epilod_core::logging::RingLogger>>>>,
}

fn wall_now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn log_host(
    logger: &Option<Arc<std::sync::Mutex<epilod_core::logging::RingLogger>>>,
    level: epilod_core::logging::LogLevel,
    msg: &str,
) {
    if let Some(ref lg) = logger {
        if let Ok(mut guard) = lg.lock() {
            guard.log(
                level,
                "stream.host",
                None,
                msg,
                std::time::SystemTime::now(),
                std::time::Instant::now(),
            );
        }
    }
}

const MAX_RECOVERY_BLOCKS_PER_REQ: usize = 40;
const RECOVERY_SEG_DEDUP_MS: u64 = 150;
const LOSS_BACKOFF_COOLDOWN_MS: u64 = 500;
const MAX_QUEUED_RECOVERY_BLOCKS: usize = 640;
const MAX_HOST_SEG_CACHE: usize = 80;
const VIEWER_HOLD_STARVE_MS: u64 = 2_500;
const VIEWER_HOLD_RESUME_BUF_MS: u32 = 4_500;
const ABR_DOWNGRADE_STREAK_MS: u64 = 2_500;
const ABR_DOWNGRADE_COOLDOWN_MS: u64 = 10_000;
const EMERGENCY_ABR_STREAK_MS: u64 = 1_500;
const EMERGENCY_ABR_COOLDOWN_MS: u64 = 4_000;
const URGENT_CACHE_SEEK_COOLDOWN_MS: u64 = 800;
const URGENT_GLOBAL_SEEK_COOLDOWN_MS: u64 = 1_200;
const URGENT_SEEK_SETTLE_MS: u64 = 400;

/// Returns `true` only when `target_kbps` requests the explicit Audio-Only preset (`<= 64k`),
/// keeping `80k/240p` and `110k/240p` survival video rungs in video transcode mode.
pub(crate) fn is_audio_only_target_kbps(target_kbps: u32) -> bool {
    target_kbps <= 64
}

/// Halves high-framerate sources (`> 35fps`, e.g. 60fps -> 30fps) ONLY at stream start
/// when targeting `<= 500 kbps` so `gop_frames` and `init.mp4` remain invariant across ABR.
pub(crate) fn effective_stream_fps(fps_num: u32, fps_den: u32, target_kbps: u32) -> (u32, u32) {
    if fps_num > 0 && fps_den > 0 && (fps_num as f64 / fps_den as f64) > 35.0 && target_kbps <= 500
    {
        return ((fps_num / 2).max(1), fps_den);
    }
    (fps_num, fps_den)
}

/// Adaptive anti-ping-pong ABR upgrade policy: `(streak_ms, cooldown_ms, headroom_mult)`.
/// Starts fast (`12s`, `1.35x`) and backs off progressively if a recent upgrade downgraded.
pub(crate) fn compute_abr_upgrade_policy(failed_strikes: u32) -> (u64, u64, f64) {
    match failed_strikes {
        0 => (12_000, 12_000, 1.35),
        1 => (25_000, 25_000, 1.50),
        _ => (45_000, 45_000, 1.65),
    }
}

pub(crate) fn resolve_upload_aware_start_rung(
    target_kbps: u32,
    max_height: u32,
    known_upload_kbps: u32,
    data_saver: bool,
) -> (u32, u32) {
    if known_upload_kbps < 120 {
        return (target_kbps, max_height);
    }
    let audio_kbps = 32.0;
    let safe_video_budget = (known_upload_kbps as f64 * 0.78) - audio_kbps;
    if (target_kbps as f64) <= safe_video_budget {
        return (target_kbps, max_height);
    }
    if let Some(rung) = epilod_core::p2p_stream::abr_target_for_throughput(
        target_kbps,
        known_upload_kbps as f64,
        audio_kbps,
        data_saver,
    ) {
        if rung.target_kbps < target_kbps {
            return (rung.target_kbps, rung.max_height.min(max_height));
        }
    }
    (target_kbps, max_height)
}

pub(crate) fn should_trigger_abr_downgrade(
    congestion_streak_ms: u64,
    since_last_change_ms: u64,
    min_buf_ms: u32,
    any_starving: bool,
    paused: bool,
) -> bool {
    if !paused && any_starving && min_buf_ms < 500 {
        return congestion_streak_ms >= EMERGENCY_ABR_STREAK_MS
            && since_last_change_ms >= EMERGENCY_ABR_COOLDOWN_MS;
    }
    congestion_streak_ms >= ABR_DOWNGRADE_STREAK_MS
        && since_last_change_ms >= ABR_DOWNGRADE_COOLDOWN_MS
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AbrDowngradeReason {
    None,
    ManualLockStarving,
    VarGopStartupGrace,
    QpCongestion,
    EmergencyFastDrop,
    EmergencyStarving,
    NormalCongestion,
}

impl AbrDowngradeReason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::ManualLockStarving => "manual_lock_starving",
            Self::VarGopStartupGrace => "var_gop_startup_grace",
            Self::QpCongestion => "qp_congestion",
            Self::EmergencyFastDrop => "emergency_fast_drop",
            Self::EmergencyStarving => "emergency_starving",
            Self::NormalCongestion => "normal_congestion",
        }
    }
}

/// Monotonic per-epoch lifecycle latch helper.
/// Becomes `true` only when a `SwarmStatus` packet matches `current_epoch` and reports
/// `buffered_ahead_ms > 0`; stale/mismatched epoch packets never latch `true`.
#[inline]
pub(crate) fn update_has_seen_playable_buffer(
    prev: bool,
    packet_epoch: u32,
    current_epoch: u32,
    buffered_ahead_ms: u32,
) -> bool {
    prev || (packet_epoch == current_epoch && buffered_ahead_ms > 0)
}

/// Activates the starvation headroom multiplier (`0.62`) immediately when `min_buf_ms == 0`
/// and the current downgrade decision is backed by a confirmed congestion trigger,
/// sustained `abr_any_starving`, or post-startup underrun (`any_seen_playable_buffer == true`).
///
/// B3.2: for `NormalCongestion` with `min_buf_ms == 0`, uses `0.78` ONLY when
/// `abr_any_starving == false`, ALL relevant ABR peers have `has_seen_playable_buffer == false`,
/// and `effective_kbps` is finite and `>= current_target_kbps`.
pub(crate) fn should_apply_starvation_protect(
    min_buf_ms: u32,
    abr_any_starving: bool,
    any_seen_playable_buffer: bool,
    reason: AbrDowngradeReason,
    effective_kbps: f64,
    current_target_kbps: u32,
) -> bool {
    if min_buf_ms != 0 {
        return false;
    }
    if abr_any_starving || any_seen_playable_buffer {
        return true;
    }
    match reason {
        AbrDowngradeReason::EmergencyFastDrop
        | AbrDowngradeReason::EmergencyStarving
        | AbrDowngradeReason::QpCongestion
        | AbrDowngradeReason::ManualLockStarving => true,
        AbrDowngradeReason::NormalCongestion => {
            !(effective_kbps.is_finite() && effective_kbps >= current_target_kbps as f64)
        }
        AbrDowngradeReason::None | AbrDowngradeReason::VarGopStartupGrace => false,
    }
}

/// Host ABR downgrade target selector.
// Preserves the existing internal signature shared across host ABR logic and tests.
#[allow(clippy::too_many_arguments)]
pub(crate) fn select_host_abr_downgrade_target(
    current_target_kbps: u32,
    min_peer_kbps: f64,
    audio_overhead_kbps: f64,
    data_saver: bool,
    nack_ratio: f64,
    min_buf_ms: u32,
    abr_any_starving: bool,
    any_seen_playable_buffer: bool,
    reason: AbrDowngradeReason,
) -> (Option<epilod_core::p2p_stream::AbrRung>, bool) {
    let (safe_nack, effective_kbps) =
        epilod_core::p2p_stream::abr_effective_throughput_kbps(min_peer_kbps, nack_ratio);
    let starving_protect = should_apply_starvation_protect(
        min_buf_ms,
        abr_any_starving,
        any_seen_playable_buffer,
        reason,
        effective_kbps,
        current_target_kbps,
    );
    let rung = epilod_core::p2p_stream::abr_target_for_throughput_aware(
        current_target_kbps,
        min_peer_kbps,
        audio_overhead_kbps,
        data_saver,
        safe_nack,
        starving_protect,
    );
    (rung, starving_protect)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct AbrColdStartSample {
    pub(crate) handoff_seg: u32,
    pub(crate) first_seg_idx: u32,
    pub(crate) spawn_start_ms: u64,
    pub(crate) spawn_ok_ms: u64,
    pub(crate) first_frag_ms: u64,
}

impl AbrColdStartSample {
    pub(crate) fn spawn_to_first_frag_ms(self) -> u64 {
        self.first_frag_ms.saturating_sub(self.spawn_start_ms)
    }

    pub(crate) fn spawn_ok_to_first_frag_ms(self) -> u64 {
        self.first_frag_ms.saturating_sub(self.spawn_ok_ms)
    }
}

/// One-shot monotonic cold-start tracker for a single same-epoch ABR restart subprocess.
/// Emits AT MOST ONE sample on the first valid parsed `moof+mdat` fragment when not cancelled.
#[derive(Debug, Clone, Copy)]
pub(crate) struct AbrColdStartTracker {
    handoff_seg: u32,
    spawn_start_ms: u64,
    spawn_ok_ms: Option<u64>,
    emitted: bool,
}

impl AbrColdStartTracker {
    pub(crate) fn new(handoff_seg: u32, spawn_start_ms: u64) -> Self {
        Self {
            handoff_seg,
            spawn_start_ms,
            spawn_ok_ms: None,
            emitted: false,
        }
    }

    pub(crate) fn mark_spawn_ok(&mut self, now_ms: u64) {
        if self.spawn_ok_ms.is_none() {
            self.spawn_ok_ms = Some(now_ms);
        }
    }

    pub(crate) fn record_first_valid_fragment(
        &mut self,
        seg_idx: u32,
        now_ms: u64,
        cancelled: bool,
    ) -> Option<AbrColdStartSample> {
        if self.emitted || cancelled {
            return None;
        }
        let spawn_ok_ms = self.spawn_ok_ms?;
        self.emitted = true;
        Some(AbrColdStartSample {
            handoff_seg: self.handoff_seg,
            first_seg_idx: seg_idx,
            spawn_start_ms: self.spawn_start_ms,
            spawn_ok_ms,
            first_frag_ms: now_ms,
        })
    }
}

pub(crate) fn evaluate_urgent_seek_dispatch(
    now: u64,
    prev_peer_urgent_ms: u64,
    last_global_seek_ms: u64,
    in_cache: bool,
) -> bool {
    if in_cache {
        now.saturating_sub(prev_peer_urgent_ms) >= URGENT_CACHE_SEEK_COOLDOWN_MS
    } else {
        now.saturating_sub(last_global_seek_ms) >= URGENT_GLOBAL_SEEK_COOLDOWN_MS
    }
}

/// Resolves the effective `(target_kbps, max_height)` from all active viewer quality requests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ViewerQualityDecision {
    ApplyNow,
    AskHostApproval { target_kbps: u32, max_height: u32 },
}

pub(crate) fn evaluate_viewer_quality_request(
    allow_viewer_quality: bool,
    target_kbps: u16,
    max_height: u16,
) -> ViewerQualityDecision {
    if allow_viewer_quality {
        ViewerQualityDecision::ApplyNow
    } else if target_kbps == 0 || max_height == 0 {
        ViewerQualityDecision::AskHostApproval {
            target_kbps: 0,
            max_height: 0,
        }
    } else {
        ViewerQualityDecision::AskHostApproval {
            target_kbps: (target_kbps as u32).clamp(80, 3_800),
            max_height: (max_height as u32).clamp(240, 1_080),
        }
    }
}

/// Picks the lowest requested rung so the weakest requesting viewer stays smooth, and respects
/// the host's Data Saver ceiling when enabled. Returns `None` when all viewers are on `auto`.
pub(crate) fn resolve_viewer_quality_target(
    reqs: &std::collections::HashMap<String, (u32, u32)>,
    host_data_saver: bool,
) -> Option<(u32, u32)> {
    if reqs.is_empty() {
        return None;
    }
    let mut min_kbps = u32::MAX;
    let mut min_height = u32::MAX;
    for &(kbps, height) in reqs.values() {
        if kbps > 0 && height > 0 {
            min_kbps = min_kbps.min(kbps);
            min_height = min_height.min(height);
        }
    }
    if min_kbps == u32::MAX || min_height == u32::MAX {
        return None;
    }
    let mut kbps = min_kbps.clamp(120, 2_500);
    let mut height = min_height.clamp(360, 1_080);
    if host_data_saver {
        let cap = epilod_core::p2p_stream::DATA_SAVER_TARGET_RUNG;
        kbps = kbps.min(cap.target_kbps);
        height = height.min(cap.max_height);
    }
    Some((kbps, height))
}

/// Decides whether a seek target requires killing and restarting FFmpeg on a new epoch.
/// Suppresses spurious double restarts right after an epoch starts and while segments are
/// actively being encoded for the requested window.
pub(crate) fn should_restart_host_for_seek(
    target_secs: f64,
    epoch_start_secs: f64,
    oldest_seg: u32,
    oldest_secs: f64,
    frontier_secs: f64,
    seg_dur: f64,
    elapsed_since_epoch_start_ms: u64,
) -> bool {
    let t = target_secs.max(0.0);
    let recently_started = elapsed_since_epoch_start_ms < 4_000;
    if recently_started && t >= epoch_start_secs - 0.5 && t <= epoch_start_secs + seg_dur + 1.5 {
        return false;
    }
    let ahead_margin = if recently_started {
        seg_dur + 2.5
    } else {
        seg_dur + 1.0
    };
    t + 0.5 < epoch_start_secs
        || (oldest_seg > 0 && oldest_secs > epoch_start_secs + 0.5 && t + 0.5 < oldest_secs)
        || t > frontier_secs + ahead_margin
}

enum HostControlReq {
    SetAudioBranch(bool),
    SetLowTierBranch {
        enable: bool,
        start_seg: u32,
    },
    SeekToSecs(f64),
    AdaptBitrate {
        target_kbps: u32,
        max_height: u32,
        resume_secs: f64,
        requested_by: Option<String>,
    },
    NotifyViewerQualityRequest {
        requested_by: String,
        target_kbps: u32,
        max_height: u32,
    },
    FallbackEncoderToHevc {
        session_gen: u64,
        resume_secs: f64,
    },
    FallbackEncoderToLibx264 {
        resume_secs: f64,
    },
}

struct QueuedHostBlock {
    peer: String,
    epoch: u32,
    approx_bytes: usize,
    pkt: epilod_core::p2p_stream::StreamPacket,
}

/// Round-robin per-peer send queues so one token-starved slow viewer
/// never head-of-line blocks fast viewers.
struct PerPeerSendQueues {
    queues: std::collections::HashMap<String, std::collections::VecDeque<QueuedHostBlock>>,
    order: Vec<String>,
    cursor: usize,
    total_len: usize,
}

impl PerPeerSendQueues {
    fn new() -> Self {
        Self {
            queues: std::collections::HashMap::new(),
            order: Vec::new(),
            cursor: 0,
            total_len: 0,
        }
    }

    fn is_empty(&self) -> bool {
        self.total_len == 0
    }

    fn len(&self) -> usize {
        self.total_len
    }

    fn peer_is_empty(&self, peer: &str) -> bool {
        self.queues.get(peer).is_none_or(|q| q.is_empty())
    }

    fn contains_block(&self, peer: &str, epoch: u32, seg_idx: u32, block_idx: u16) -> bool {
        self.queues.get(peer).is_some_and(|q| {
            q.iter().any(|item| match &item.pkt {
                epilod_core::p2p_stream::StreamPacket::Block {
                    epoch: ep,
                    seg_idx: si,
                    block_idx: bi,
                    ..
                }
                | epilod_core::p2p_stream::StreamPacket::AudioBlock {
                    epoch: ep,
                    seg_idx: si,
                    block_idx: bi,
                    ..
                } => *ep == epoch && *si == seg_idx && *bi == block_idx,
                _ => false,
            })
        })
    }

    fn clear_peer(&mut self, peer: &str) {
        if let Some(q) = self.queues.remove(peer) {
            self.total_len = self.total_len.saturating_sub(q.len());
        }
        if let Some(pos) = self.order.iter().position(|p| p == peer) {
            self.order.remove(pos);
            if !self.order.is_empty() {
                self.cursor %= self.order.len();
            } else {
                self.cursor = 0;
            }
        }
    }

    #[cfg(test)]
    fn retain_below_seg(&mut self, floor_seg: u32) {
        let empty = std::collections::HashSet::new();
        self.retain_below_seg_except_peers(floor_seg, &empty);
    }

    fn retain_below_seg_except_peers(
        &mut self,
        floor_seg: u32,
        exempt: &std::collections::HashSet<String>,
    ) {
        let mut empty_peers = Vec::new();
        for (peer, q) in self.queues.iter_mut() {
            if exempt.contains(peer) {
                continue;
            }
            let before = q.len();
            q.retain(|item| match &item.pkt {
                epilod_core::p2p_stream::StreamPacket::Block { seg_idx, .. }
                | epilod_core::p2p_stream::StreamPacket::FecBlock { seg_idx, .. }
                | epilod_core::p2p_stream::StreamPacket::SegmentMeta { seg_idx, .. } => {
                    *seg_idx < floor_seg
                }
                _ => true,
            });
            let removed = before.saturating_sub(q.len());
            self.total_len = self.total_len.saturating_sub(removed);
            if q.is_empty() {
                empty_peers.push(peer.clone());
            }
        }
        for peer in empty_peers {
            self.queues.remove(&peer);
            self.order.retain(|p| p != &peer);
        }
        if !self.order.is_empty() {
            self.cursor %= self.order.len();
        } else {
            self.cursor = 0;
        }
    }

    fn clear(&mut self) {
        self.queues.clear();
        self.order.clear();
        self.cursor = 0;
        self.total_len = 0;
    }

    fn push_back(&mut self, item: QueuedHostBlock, max_per_peer: Option<usize>) {
        let key = item.peer.clone();
        if !self.queues.contains_key(&key) {
            self.order.push(key.clone());
        }
        let q = self.queues.entry(key).or_default();
        if let Some(cap) = max_per_peer {
            while q.len() >= cap {
                if q.pop_front().is_some() {
                    self.total_len = self.total_len.saturating_sub(1);
                }
            }
        }
        q.push_back(item);
        self.total_len = self.total_len.saturating_add(1);
    }

    fn pop_next_ready(
        &mut self,
        latest_ep: u32,
        mut can_send: impl FnMut(&str, usize) -> bool,
    ) -> Option<QueuedHostBlock> {
        if self.total_len == 0 || self.order.is_empty() {
            return None;
        }
        let n = self.order.len();
        let mut checked = 0usize;
        while checked < n && !self.order.is_empty() {
            let idx = self.cursor % self.order.len();
            let peer = self.order[idx].clone();
            let drop_empty;
            let mut result = None;
            if let Some(q) = self.queues.get_mut(&peer) {
                while let Some(front) = q.front() {
                    if front.epoch < latest_ep {
                        q.pop_front();
                        self.total_len = self.total_len.saturating_sub(1);
                    } else {
                        break;
                    }
                }
                if let Some(front) = q.front() {
                    if can_send(&front.peer, front.approx_bytes) {
                        result = q.pop_front();
                        if result.is_some() {
                            self.total_len = self.total_len.saturating_sub(1);
                        }
                    }
                }
                drop_empty = q.is_empty();
            } else {
                drop_empty = true;
            }
            if drop_empty {
                self.queues.remove(&peer);
                self.order.remove(idx);
                if !self.order.is_empty() {
                    self.cursor = idx % self.order.len();
                } else {
                    self.cursor = 0;
                }
            } else {
                self.cursor = (idx + 1) % self.order.len();
            }
            if result.is_some() {
                return result;
            }
            if !drop_empty {
                checked += 1;
            }
        }
        None
    }
}

type CachedHostSegment = (u32, u32, [u8; 32], [u8; 64], Vec<u8>);

/// First 8 init chunks (~8.8 KiB) send immediately so typical small fMP4 init segments
/// incur zero startup delay. Larger init segments (up to 256 KiB / 238 chunks) are paced
/// non-blockingly via `PendingInitTransfers` on `pace_tick` so they never stall NACK/ACK
/// or video delivery for unrelated peers.
const INIT_CHUNK_BURST_FREE_COUNT: usize = 8;
const MAX_PENDING_INIT_TRANSFERS: usize = 64;

pub(crate) fn init_chunk_pacing_delay_us(chunk_idx: usize, target_kbps: u32) -> u64 {
    if chunk_idx < INIT_CHUNK_BURST_FREE_COUNT {
        return 0;
    }
    // Wire payload is ~1,187 B (IPv4) / 1,207 B (IPv6); use 1,200 B = 9,600 bits per chunk.
    let safe_kbps = target_kbps.max(120) as u64;
    let raw_us = (1_200u64 * 8 * 1_000) / safe_kbps;
    raw_us.clamp(1_000, 15_000)
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum InitTransferTarget {
    Direct(String),
    Relay { helper: String, target_slot: u8 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum InitTransferKind {
    Video,
    Audio,
}

#[derive(Clone, Debug)]
pub(crate) struct PendingInitTransfer {
    pub target: InitTransferTarget,
    pub kind: InitTransferKind,
    pub session_id: [u8; 16],
    pub epoch: u32,
    pub total_len: u32,
    pub total_chunks: u16,
    pub sig: [u8; 64],
    pub bytes: Arc<Vec<u8>>,
    pub next_chunk: u16,
    pub next_send_at_us: u64,
}

pub(crate) struct DueInitChunk {
    pub target: InitTransferTarget,
    pub kind: InitTransferKind,
    pub session_id: [u8; 16],
    pub epoch: u32,
    pub chunk_idx: u16,
    pub total_len: u32,
    pub total_chunks: u16,
    pub sig: [u8; 64],
    pub data: Vec<u8>,
    pub is_final: bool,
}

/// Bounded, round-robin, non-blocking per-peer scheduler for paced InitChunk / AudioInitChunk
/// tails (`chunk_idx >= INIT_CHUNK_BURST_FREE_COUNT`). No locks or sleeps are held across awaits.
#[derive(Default)]
pub(crate) struct PendingInitTransfers {
    entries: Vec<PendingInitTransfer>,
    cursor: usize,
}

impl PendingInitTransfers {
    pub(crate) fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` when an identical, fresh transfer is already queued and draining
    /// so callers do not restart `0..8` bursts or reset `next_chunk` back to `8`.
    pub(crate) fn has_active(
        &self,
        target: &InitTransferTarget,
        kind: InitTransferKind,
        session_id: &[u8; 16],
        epoch: u32,
        total_len: u32,
        sig: &[u8; 64],
    ) -> bool {
        self.entries.iter().any(|e| {
            &e.target == target
                && e.kind == kind
                && &e.session_id == session_id
                && e.epoch == epoch
                && e.total_len == total_len
                && &e.sig == sig
                && e.next_chunk < e.total_chunks
        })
    }

    /// Enqueues or replaces the remaining tail for `(target, kind)`.
    /// Returns `false` if the bounded cap (`MAX_PENDING_INIT_TRANSFERS`) rejects a new target.
    pub(crate) fn schedule(&mut self, transfer: PendingInitTransfer) -> bool {
        if transfer.next_chunk >= transfer.total_chunks {
            return true;
        }
        if let Some(existing) = self
            .entries
            .iter_mut()
            .find(|e| e.target == transfer.target && e.kind == transfer.kind)
        {
            let same_payload = existing.session_id == transfer.session_id
                && existing.epoch == transfer.epoch
                && existing.total_len == transfer.total_len
                && existing.sig == transfer.sig;
            if same_payload && existing.next_chunk < existing.total_chunks {
                // Keep active progress and round-robin position intact.
                return true;
            }
            *existing = transfer;
            return true;
        }
        if self.entries.len() >= MAX_PENDING_INIT_TRANSFERS {
            return false;
        }
        self.entries.push(transfer);
        true
    }

    pub(crate) fn retain_fresh(
        &mut self,
        current_sid: &[u8; 16],
        latest_epoch: u32,
        direct_peers: &std::collections::HashSet<String>,
    ) {
        self.entries.retain(|e| {
            let sid_ok = &e.session_id == current_sid;
            let epoch_ok = is_cached_init_fresh(e.epoch, latest_epoch);
            let peer_ok = match &e.target {
                InitTransferTarget::Direct(p) => direct_peers.contains(p),
                InitTransferTarget::Relay { helper, .. } => direct_peers.contains(helper),
            };
            sid_ok && epoch_ok && peer_ok
        });
        if self.entries.is_empty() {
            self.cursor = 0;
        } else {
            self.cursor %= self.entries.len();
        }
    }

    #[cfg(test)]
    pub(crate) fn remove_peer(&mut self, peer: &str) {
        self.entries.retain(|e| match &e.target {
            InitTransferTarget::Direct(p) => p != peer,
            InitTransferTarget::Relay { helper, .. } => helper != peer,
        });
        if self.entries.is_empty() {
            self.cursor = 0;
        } else {
            self.cursor %= self.entries.len();
        }
    }

    /// Pops at most one due chunk using round-robin selection across active transfers.
    /// Drops stale-epoch or stale-session entries immediately without emitting them.
    pub(crate) fn pop_next_due(
        &mut self,
        now_us: u64,
        current_sid: &[u8; 16],
        latest_epoch: u32,
        target_kbps: u32,
    ) -> Option<DueInitChunk> {
        let len = self.entries.len();
        if len == 0 {
            self.cursor = 0;
            return None;
        }
        let mut checked = 0usize;
        while checked < self.entries.len() {
            let idx = self.cursor % self.entries.len();
            let stale = &self.entries[idx].session_id != current_sid
                || !is_cached_init_fresh(self.entries[idx].epoch, latest_epoch)
                || self.entries[idx].next_chunk >= self.entries[idx].total_chunks;
            if stale {
                self.entries.remove(idx);
                if self.entries.is_empty() {
                    self.cursor = 0;
                    return None;
                }
                self.cursor = idx % self.entries.len();
                continue;
            }
            if now_us >= self.entries[idx].next_send_at_us {
                let entry = &mut self.entries[idx];
                let chunk_idx = entry.next_chunk;
                let start =
                    (chunk_idx as usize) * epilod_core::p2p_stream::STREAM_BLOCK_PAYLOAD_BYTES;
                let end = (start + epilod_core::p2p_stream::STREAM_BLOCK_PAYLOAD_BYTES)
                    .min(entry.bytes.len());
                let data = entry.bytes[start..end].to_vec();
                entry.next_chunk = entry.next_chunk.saturating_add(1);
                let is_final = entry.next_chunk >= entry.total_chunks;
                let out = DueInitChunk {
                    target: entry.target.clone(),
                    kind: entry.kind,
                    session_id: entry.session_id,
                    epoch: entry.epoch,
                    chunk_idx,
                    total_len: entry.total_len,
                    total_chunks: entry.total_chunks,
                    sig: entry.sig,
                    data,
                    is_final,
                };
                if is_final {
                    self.entries.remove(idx);
                    if self.entries.is_empty() {
                        self.cursor = 0;
                    } else {
                        self.cursor = idx % self.entries.len();
                    }
                } else {
                    let delay_us =
                        init_chunk_pacing_delay_us(entry.next_chunk as usize, target_kbps);
                    entry.next_send_at_us = now_us.saturating_add(delay_us);
                    self.cursor = (idx + 1) % self.entries.len();
                }
                return Some(out);
            }
            self.cursor = (idx + 1) % self.entries.len();
            checked += 1;
        }
        None
    }
}

/// Returns `true` only when a cached `init.mp4` originates from at least the currently active epoch.
/// Prevents stale prior-epoch initialization (e.g., AV1 epoch 1) from being sent after
/// `active_epoch` advances (e.g., fallback to HEVC epoch 2) before the new `Init` arrives.
#[inline]
pub(crate) fn is_cached_init_fresh(init_epoch: u32, latest_epoch: u32) -> bool {
    init_epoch >= latest_epoch
}

/// Applies the synchronous state-transition portion of `HostP2pEvent::Init`.
/// Returns `true` when the incoming init is fresh enough to accept and broadcast,
/// or `false` when it is stale (leaving all state untouched).
#[allow(clippy::too_many_arguments)]
pub(crate) fn apply_host_init_event_state(
    incoming_sid: [u8; 16],
    incoming_epoch: u32,
    latest_active_epoch: u32,
    current_sid: &mut [u8; 16],
    peer_caps: &mut epilod_core::p2p_stream::PeerCapsRegistry,
    last_use_swarm: &mut Option<bool>,
    init_sent_to: &mut std::collections::HashSet<String>,
    relay_init_sent_to: &mut std::collections::HashSet<u8>,
) -> bool {
    if !is_cached_init_fresh(incoming_epoch, latest_active_epoch) {
        return false;
    }
    if *current_sid != [0u8; 16] && incoming_sid != *current_sid {
        peer_caps.clear();
        *last_use_swarm = None;
    }
    *current_sid = incoming_sid;
    init_sent_to.clear();
    relay_init_sent_to.clear();
    true
}

pub(crate) type CachedInitEntry = ([u8; 16], u32, Vec<u8>, [u8; 64]);
pub(crate) type FreshCachedInit<'a> = (&'a [u8; 16], u32, &'a [u8], &'a [u8; 64]);

/// Returns `Some((sid, epoch, bytes, sig))` only when `cached_init` matches `expected_sid`
/// and is fresh against `latest_active_epoch`.
#[inline]
pub(crate) fn get_fresh_cached_init<'a>(
    cached_init: &'a Option<CachedInitEntry>,
    expected_sid: &[u8; 16],
    latest_active_epoch: u32,
) -> Option<FreshCachedInit<'a>> {
    let (sid, ep, bytes, sig) = cached_init.as_ref()?;
    if sid == expected_sid && is_cached_init_fresh(*ep, latest_active_epoch) {
        Some((sid, *ep, bytes.as_slice(), sig))
    } else {
        None
    }
}

/// Pure sequential demand-driven feeder step: chooses the next segment to feed into `normal_queue`
/// ONLY when `normal_queue` is empty and there is at least one cached segment ready.
fn select_next_segment_to_feed(
    normal_queue_empty: bool,
    has_video_peers: bool,
    next_send_seg: &mut Option<u32>,
    seg_cache: &std::collections::BTreeMap<u32, CachedHostSegment>,
) -> Option<u32> {
    if !normal_queue_empty || !has_video_peers {
        return None;
    }
    let (&oldest, _) = seg_cache.iter().next()?;
    let target = match *next_send_seg {
        Some(n) if n < oldest => oldest,
        Some(n) => n,
        None => oldest,
    };
    if !seg_cache.contains_key(&target) {
        return None;
    }
    *next_send_seg = Some(target.saturating_add(1));
    Some(target)
}

#[derive(Debug, Clone)]
struct ViewerStatusEntry {
    buffered_ahead_ms: u32,
    playhead_seg: u32,
    buffering: bool,
    updated_ms: u64,
    starving_since_ms: Option<u64>,
    last_urgent_seek_ms: u64,
    /// Monotonic per-epoch latch: `true` once this peer reports `buffered_ahead_ms > 0`
    /// for the current session epoch. Cleared on `viewer_status.clear()` (epoch reset) and
    /// stale-peer eviction (`retain <= 6_000ms`).
    has_seen_playable_buffer: bool,
}

impl Default for StreamHostController {
    fn default() -> Self {
        Self::new()
    }
}

enum HostP2pEvent {
    /// Host picked a manual quality: lock ABR and drop stale viewer requests.
    ManualQualityLock,
    /// O8-C Phase 1.5: publish the upcoming session ID before `Init` so `PeerCaps`
    /// packets arriving during the bounded AV1 SmartRemux capability wait are accepted
    /// rather than dropped against the initial `[0u8; 16]` sentinel.
    PrepareSession {
        session_id: [u8; 16],
    },
    /// O8-C Phase 1.1: query authoritative `PeerCapsRegistry` inside the P2P task for
    /// 8-bit SDR AV1 SmartRemux eligibility (no duplicated capability cache).
    CheckAv1SmartRemuxEligibility {
        path: PathBuf,
        media: ProbedMediaInfo,
        target_kbps: u32,
        reply: tokio::sync::oneshot::Sender<bool>,
    },
    Init {
        session_id: [u8; 16],
        epoch: u32,
        bytes: Vec<u8>,
    },
    Segment {
        session_id: [u8; 16],
        epoch: u32,
        seg_idx: u32,
        duration_ms: u32,
        bytes: Vec<u8>,
    },
    Eof {
        session_id: [u8; 16],
        epoch: u32,
        final_seg_idx: u32,
    },
    AudioInit {
        session_id: [u8; 16],
        bytes: Vec<u8>,
    },
    AudioSegment {
        session_id: [u8; 16],
        epoch: u32,
        seg_idx: u32,
        duration_ms: u32,
        bytes: Vec<u8>,
    },
    LowTierSegment {
        session_id: [u8; 16],
        epoch: u32,
        seg_idx: u32,
        duration_ms: u32,
        bytes: Vec<u8>,
    },
    LowTierDisabled,
    PrioritizeSeg {
        seg_idx: u32,
    },
    TruncateUnsentFrom {
        epoch: u32,
        from_seg: u32,
    },
    UpdateTargetKbps(u32),
    BroadcastQuality {
        session_id: [u8; 16],
        target_kbps: u16,
        max_height: u16,
    },
}

fn decode_session_id_16(hex: &str) -> [u8; 16] {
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

fn sha256_32(data: &[u8]) -> [u8; 32] {
    epilod_core::p2p_stream::sha256_bytes(data)
}

async fn send_p2p_evt(
    tx: &tokio::sync::mpsc::Sender<HostP2pEvent>,
    stop_flag: &AtomicBool,
    evt: HostP2pEvent,
) {
    let mut pending = Some(evt);
    while let Some(e) = pending.take() {
        if stop_flag.load(Ordering::Acquire) {
            break;
        }
        match tx.try_send(e) {
            Ok(()) => break,
            Err(tokio::sync::mpsc::error::TrySendError::Closed(_)) => break,
            Err(tokio::sync::mpsc::error::TrySendError::Full(returned)) => {
                pending = Some(returned);
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn seg_forensics_enabled() -> bool {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ENABLED.get_or_init(|| std::env::var_os("EPILOD_SEG_FORENSICS").is_some())
}

#[inline]
fn abr_forensics_enabled() -> bool {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ENABLED.get_or_init(|| std::env::var_os("EPILOD_ABR_FORENSICS").is_some())
}

#[inline]
fn abr_wall_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

/// Host-side steady-state `SwarmAdvert` throttle state machine (O13).
///
/// Wraps `epilod_core::p2p_stream::should_emit_direct_swarm_advert` with `have_seg_base`
/// change tracking while preserving exact state-update semantics (including skipping
/// state updates when `direct_peer_count == 0`).
#[derive(Debug, Default, Clone, Copy)]
struct HostAdvertThrottle {
    last_sent: Option<(u64, u32, u8)>,
    last_base: Option<u32>,
}

impl HostAdvertThrottle {
    fn new() -> Self {
        Self::default()
    }

    #[allow(clippy::too_many_arguments)]
    fn should_emit(
        &mut self,
        now_ms: u64,
        direct_peer_count: usize,
        has_relay_routes: bool,
        all_have_init_sent: bool,
        epoch: u32,
        flags: u8,
        advert_base: u32,
    ) -> bool {
        let emit = self.last_base != Some(advert_base)
            || epilod_core::p2p_stream::should_emit_direct_swarm_advert(
                self.last_sent,
                now_ms,
                direct_peer_count,
                has_relay_routes,
                all_have_init_sent,
                epoch,
                flags,
            );
        if emit && direct_peer_count > 0 {
            self.last_sent = Some((now_ms, epoch, flags));
            self.last_base = Some(advert_base);
        }
        emit
    }
}

// Preserves the existing internal pump task launch signature without introducing a throwaway struct.
#[allow(clippy::too_many_arguments)]
fn spawn_host_p2p_pump(
    transport: Arc<crate::p2p::StreamTransportHandle>,
    target_kbps: u32,
    stop_flag: Arc<AtomicBool>,
    active_epoch: Arc<AtomicU32>,
    oldest_cached_seg: Arc<AtomicU32>,
    next_send_seg_atomic: Arc<AtomicU32>,
    max_abr_ceiling_kbps: Arc<AtomicU32>,
    active_max_height: Arc<AtomicU32>,
    quality_priority: Arc<AtomicBool>,
    allow_viewer_quality_control: Arc<AtomicBool>,
    dual_tier_active_atomic: Arc<AtomicBool>,
    counters: Arc<std::sync::Mutex<HostSwarmCounters>>,
    data_mode: Arc<std::sync::RwLock<epilod_core::p2p_stream::SwarmDataMode>>,
    room_paused: Arc<AtomicBool>,
    host_playhead_bits: Arc<AtomicU64>,
    viewer_playhead_bits: Arc<AtomicU64>,
    viewer_last_seen_ms: Arc<AtomicU64>,
    viewer_needs_buffer_hold: Arc<AtomicBool>,
    active_seg_dur_bits: Arc<AtomicU64>,
    audio_only_requesters: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    is_var_gop_remux: Arc<AtomicBool>,
    is_av1_active: Arc<AtomicBool>,
    av1_fallback_state: Arc<AtomicU8>,
    av1_session_gen: Arc<AtomicU64>,
    ctrl_req_tx: tokio::sync::mpsc::Sender<HostControlReq>,
    logger: Option<Arc<std::sync::Mutex<epilod_core::logging::RingLogger>>>,
) -> (tokio::sync::mpsc::Sender<HostP2pEvent>, JoinHandle<()>) {
    let (evt_tx, mut evt_rx) = tokio::sync::mpsc::channel::<HostP2pEvent>(64);
    let (in_tx, mut in_rx) = tokio::sync::mpsc::channel::<(std::net::SocketAddr, Vec<u8>)>(512);
    transport.set_inbound_tx(in_tx);

    let handle = tokio::spawn(async move {
        use epilod_core::p2p_stream::{
            abr_step_down, abr_target_up_for_throughput, expected_block_count,
            generate_interleaved_xor_fec, select_fec_group_size, sign_init_segment,
            sign_init_segment_for_track, sign_segment_header, sign_segment_header_for_track,
            HostUplinkCoordinator, StreamPacket, StreamSegmentHeader, SwarmDataMode,
            SwarmScheduler, STREAM_BLOCK_PAYLOAD_BYTES, STREAM_TRACK_AUDIO_ONLY, SWARM_FLAG_FEC_V1,
            SWARM_STATUS_FLAG_BUFFERING, SWARM_STATUS_FLAG_URGENT_SEEK,
        };
        let t0 = std::time::Instant::now();
        let now_ms = || t0.elapsed().as_millis() as u64;
        let mut current_target_kbps = target_kbps.max(80);
        let raw_init = (current_target_kbps as f64 * 1.15).clamp(280.0, 1_800.0);
        let known_up = transport.measured_upload_kbps() as f64;
        let initial_peer_kbps = if known_up >= 120.0 {
            raw_init.min((known_up * 0.92).max(120.0))
        } else {
            raw_init
        };
        let mut coord = HostUplinkCoordinator::new_with_peer_initial(
            (current_target_kbps as f64 * 3.0).max(2_500.0),
            initial_peer_kbps,
        );
        let mut sched = SwarmScheduler::new();
        let mut peer_caps = epilod_core::p2p_stream::PeerCapsRegistry::new();
        let mut peer_lifecycle_cursor: u64 = transport.current_peer_lifecycle_seq();
        let mut var_gop_fallback_triggered = false;
        let mut var_gop_unknown_since_ms: Option<u64> = None;
        let mut av1_unknown_since_ms: Option<u64> = None;
        let mut last_use_swarm: Option<bool> = None;
        let mut last_caps_refresh_ms: u64 = 0;
        let mut host_advert_throttle = HostAdvertThrottle::new();
        let mut cached_init: Option<CachedInitEntry> = None;
        let mut cached_audio_init: Option<([u8; 16], Vec<u8>, [u8; 64])> = None;
        let mut audio_init_sent_to: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        let mut seg_cache: std::collections::BTreeMap<u32, CachedHostSegment> =
            std::collections::BTreeMap::new();
        let mut low_tier_seg_cache: std::collections::BTreeMap<u32, CachedHostSegment> =
            std::collections::BTreeMap::new();
        let mut low_tier_peers: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        let mut low_tier_exit_healthy_since: std::collections::HashMap<String, u64> =
            std::collections::HashMap::new();
        let mut low_tier_switched_peers: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        let mut low_tier_requested = false;
        let mut low_tier_disabled_for_epoch = false;
        let mut audio_seg_cache: std::collections::BTreeMap<u32, CachedHostSegment> =
            std::collections::BTreeMap::new();
        let mut normal_queue = PerPeerSendQueues::new();
        let mut recovery_queue = PerPeerSendQueues::new();
        let mut peer_next_seg: std::collections::HashMap<String, u32> =
            std::collections::HashMap::new();
        let mut relay_next_seg: Option<u32> = None;
        let mut epoch_first_meta_sent_to: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        let mut relay_first_meta_sent = false;
        let mut current_audio_epoch = 0u32;
        let mut init_sent_to: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut relay_init_sent_to: std::collections::HashSet<u8> =
            std::collections::HashSet::new();
        let mut pending_inits = PendingInitTransfers::default();
        let mut relay_routes: Vec<(String, u8)> = Vec::new();
        let mut meta_seeded_to: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        let mut last_meta_sha_sent: std::collections::HashMap<(String, u32, u32), [u8; 32]> =
            std::collections::HashMap::new();
        let mut last_recovery_served_ms: std::collections::HashMap<(String, u32, u32), u64> =
            std::collections::HashMap::new();
        let mut last_block_recovery_ms: std::collections::HashMap<(String, u32, u16), u64> =
            std::collections::HashMap::new();
        let mut last_quality_prompt: std::collections::HashMap<String, (u64, u32, u32)> =
            std::collections::HashMap::new();
        let mut last_loss_backoff_ms: std::collections::HashMap<String, u64> =
            std::collections::HashMap::new();
        let mut highest_sent_block: std::collections::HashMap<(String, u32), u16> =
            std::collections::HashMap::new();
        let mut unacked_pings: std::collections::HashMap<String, u32> =
            std::collections::HashMap::new();
        let mut blocks_sent_peer_window: std::collections::HashMap<String, u64> =
            std::collections::HashMap::new();
        let mut recovery_sent_peer_window: std::collections::HashMap<String, u64> =
            std::collections::HashMap::new();
        let mut viewer_status: std::collections::HashMap<String, ViewerStatusEntry> =
            std::collections::HashMap::new();
        let mut viewer_quality_reqs: std::collections::HashMap<String, (u32, u32)> =
            std::collections::HashMap::new();
        let mut manual_quality_locked = false;
        let mut hold_strikes: std::collections::HashMap<String, u8> =
            std::collections::HashMap::new();
        let mut prev_hold_active = false;
        let mut blocks_sent_window = 0u64;
        let mut recovery_sent_window = 0u64;
        let mut congestion_streak_ms = 0u64;
        let mut healthy_streak_ms = 0u64;
        let mut sustained_healthy_ms = 0u64;
        let mut last_upgrade_ms: Option<u64> = None;
        let mut failed_upgrade_strikes = 0u32;
        let mut last_abr_change_ms: Option<u64> = None;
        let mut last_abr_handoff_seg: Option<u32> = None;
        let mut fec_capable_peers: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        let mut active_fec_group_size: Option<u8> = None;
        let mut peer_active_fec_group_size: std::collections::HashMap<String, u8> =
            std::collections::HashMap::new();
        let mut last_global_seek_req_ms = 0u64;
        let mut pending_urgent_seek: Option<(String, u32, u64)> = None;
        let mut first_rx_logged = false;
        let mut open_fail_count = 0u32;
        let mut rx_total = 0u64;
        let mut current_sid = [0u8; 16];
        let mut current_epoch = 1u32;
        let mut pace_tick = tokio::time::interval(Duration::from_millis(4));
        pace_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut ping_tick = tokio::time::interval(Duration::from_millis(500));
        let mut ping_nonce = 1u32;

        // Keep `next_send_seg_atomic` at the MAX cursor across all active video peers
        // so seamless ABR `handoff_seg` never reuses a seg_idx already started for a faster peer.
        macro_rules! sync_next_send_seg_atomic {
            () => {{
                let max_c = peer_next_seg
                    .values()
                    .copied()
                    .chain(relay_next_seg)
                    .max()
                    .unwrap_or_else(|| seg_cache.keys().next().copied().unwrap_or(0));
                next_send_seg_atomic.fetch_max(max_c, Ordering::AcqRel);
            }};
        }

        // Helper: enqueue init (if not yet sent) + SegmentMeta (+ spaced dup after block 4)
        // + all blocks + per-peer XOR FEC for a single peer.
        macro_rules! enqueue_seg_for_peer {
            ($peer:expr, $sidx:expr) => {{
                let peer_ref: &String = $peer;
                let sidx_val: u32 = $sidx;
                let seg_entry_opt = if low_tier_peers.contains(peer_ref) {
                    low_tier_seg_cache
                        .get(&sidx_val)
                        .or_else(|| seg_cache.get(&sidx_val))
                } else {
                    seg_cache.get(&sidx_val)
                };
                if let Some(&(c_ep, duration_ms, sha, sig, ref data)) = seg_entry_opt {
                    let latest_ep = active_epoch.load(Ordering::Acquire);
                    if c_ep >= latest_ep {
                        if let Ok(total_blocks) = expected_block_count(data.len() as u32) {
                            if abr_forensics_enabled() || (seg_forensics_enabled() && sidx_val <= 3) {
                                let tier = if low_tier_peers.contains(peer_ref) && low_tier_seg_cache.contains_key(&sidx_val) { "low" } else { "main" };
                                eprintln!(
                                    "[ABR-H wall={}ms t={}ms] ENQ peer={} seg={} ep={} tier={} bytes={} blks={} rate={:.0}k gcap={:.0}k nq={} rq={}",
                                    abr_wall_ms(),
                                    now_ms(),
                                    peer_ref,
                                    sidx_val,
                                    c_ep,
                                    tier,
                                    data.len(),
                                    total_blocks,
                                    coord.peer_rate_kbps(peer_ref).unwrap_or(-1.0),
                                    coord.global_cap_kbps(),
                                    normal_queue.len(),
                                    recovery_queue.len(),
                                );
                            }
                            if is_peer_av1_blocked(
                                is_av1_active.load(Ordering::Acquire),
                                peer_ref,
                                &peer_caps,
                                now_ms(),
                                8_000,
                            ) {
                                continue;
                            }
                            let meta = StreamPacket::SegmentMeta {
                                session_id: current_sid,
                                epoch: c_ep,
                                seg_idx: sidx_val,
                                total_len: data.len() as u32,
                                duration_ms,
                                total_blocks,
                                sha256: sha,
                                sig,
                            };
                            let dup_meta_now = epoch_first_meta_sent_to.insert(peer_ref.clone());
                            if let Some((&sid, init_ep, init_bytes, &isig)) =
                                get_fresh_cached_init(
                                    &cached_init,
                                    &current_sid,
                                    active_epoch.load(Ordering::Acquire),
                                )
                            {
                                let direct_target = InitTransferTarget::Direct(peer_ref.clone());
                                if !init_sent_to.contains(peer_ref)
                                    && !pending_inits.has_active(
                                        &direct_target,
                                        InitTransferKind::Video,
                                        &sid,
                                        init_ep,
                                        init_bytes.len() as u32,
                                        &isig,
                                    )
                                {
                                    let total_chunks = init_bytes
                                        .len()
                                        .div_ceil(STREAM_BLOCK_PAYLOAD_BYTES)
                                        as u16;
                                    let immediate_end =
                                        (total_chunks as usize).min(INIT_CHUNK_BURST_FREE_COUNT);
                                    let mut completed = true;
                                    for idx in 0..immediate_end {
                                        if !is_cached_init_fresh(
                                            init_ep,
                                            active_epoch.load(Ordering::Acquire),
                                        ) {
                                            completed = false;
                                            break;
                                        }
                                        let start = idx * STREAM_BLOCK_PAYLOAD_BYTES;
                                        let end = (start + STREAM_BLOCK_PAYLOAD_BYTES)
                                            .min(init_bytes.len());
                                        let pkt = StreamPacket::InitChunk {
                                            session_id: sid,
                                            total_len: init_bytes.len() as u32,
                                            chunk_idx: idx as u16,
                                            total_chunks,
                                            sig: isig,
                                            data: init_bytes[start..end].to_vec(),
                                        };
                                        let _ = transport.send_packet(peer_ref, &pkt).await;
                                    }
                                    if completed {
                                        if (immediate_end as u16) >= total_chunks {
                                            init_sent_to.insert(peer_ref.clone());
                                        } else {
                                            let next_us = now_ms()
                                                .saturating_mul(1_000)
                                                .saturating_add(init_chunk_pacing_delay_us(
                                                    immediate_end,
                                                    current_target_kbps,
                                                ));
                                            let scheduled =
                                                pending_inits.schedule(PendingInitTransfer {
                                                    target: InitTransferTarget::Direct(
                                                        peer_ref.clone(),
                                                    ),
                                                    kind: InitTransferKind::Video,
                                                    session_id: sid,
                                                    epoch: init_ep,
                                                    total_len: init_bytes.len() as u32,
                                                    total_chunks,
                                                    sig: isig,
                                                    bytes: Arc::new(init_bytes.to_vec()),
                                                    next_chunk: immediate_end as u16,
                                                    next_send_at_us: next_us,
                                                });
                                            if !scheduled {
                                                // Leave peer out of init_sent_to so a later tick retries cleanly.
                                                init_sent_to.remove(peer_ref);
                                            }
                                        }
                                    }
                                }
                            }
                            let _ = transport.send_packet(peer_ref, &meta).await;
                            if dup_meta_now {
                                let _ = transport.send_packet(peer_ref, &meta).await;
                            }
                            last_meta_sha_sent.insert((peer_ref.clone(), c_ep, sidx_val), sha);
                            let mut fec_by_last_block: std::collections::HashMap<
                                usize,
                                Vec<epilod_core::p2p_stream::FecParityGroup>,
                            > = std::collections::HashMap::new();
                            if total_blocks >= 8 && fec_capable_peers.contains(peer_ref) {
                                let fec_sz = peer_active_fec_group_size
                                    .get(peer_ref)
                                    .copied()
                                    .or(active_fec_group_size);
                                if let Some(group_sz) = fec_sz {
                                    for g in generate_interleaved_xor_fec(data, 4, group_sz) {
                                        let last_block = (g.start_block as usize)
                                            + ((g.count as usize) - 1) * (g.stride as usize);
                                        fec_by_last_block
                                            .entry(last_block)
                                            .or_default()
                                            .push(g);
                                    }
                                }
                            }
                            let spaced_dup_after = 4usize.min(total_blocks.saturating_sub(1) as usize);
                            for (bidx, chunk) in
                                data.chunks(STREAM_BLOCK_PAYLOAD_BYTES).enumerate()
                            {
                                if stop_flag.load(Ordering::Acquire)
                                    || c_ep < active_epoch.load(Ordering::Acquire)
                                {
                                    break;
                                }
                                let pkt = StreamPacket::Block {
                                    session_id: current_sid,
                                    epoch: c_ep,
                                    seg_idx: sidx_val,
                                    block_idx: bidx as u16,
                                    total_blocks,
                                    data: chunk.to_vec(),
                                };
                                let peer_ip_oh = transport.peer_ip_udp_overhead_bytes(peer_ref);
                                normal_queue.push_back(
                                    QueuedHostBlock {
                                        peer: peer_ref.clone(),
                                        epoch: c_ep,
                                        approx_bytes: epilod_core::p2p_stream::wire_bytes_block(
                                            chunk.len(),
                                            peer_ip_oh,
                                        ),
                                        pkt,
                                    },
                                    None,
                                );
                                if bidx == spaced_dup_after && total_blocks >= 2 {
                                    normal_queue.push_back(
                                        QueuedHostBlock {
                                            peer: peer_ref.clone(),
                                            epoch: c_ep,
                                            approx_bytes:
                                                epilod_core::p2p_stream::wire_bytes_segment_meta(
                                                    peer_ip_oh,
                                                ),
                                            pkt: meta.clone(),
                                        },
                                        None,
                                    );
                                }
                                if let Some(groups) = fec_by_last_block.remove(&bidx) {
                                    for g in groups {
                                        let approx_bytes = epilod_core::p2p_stream::wire_bytes_fec(
                                            g.data.len(),
                                            peer_ip_oh,
                                        );
                                        normal_queue.push_back(
                                            QueuedHostBlock {
                                                peer: peer_ref.clone(),
                                                epoch: c_ep,
                                                approx_bytes,
                                                pkt: StreamPacket::FecBlock {
                                                    session_id: current_sid,
                                                    epoch: c_ep,
                                                    seg_idx: sidx_val,
                                                    start_block: g.start_block,
                                                    stride: g.stride,
                                                    count: g.count,
                                                    total_blocks,
                                                    xor_len: g.xor_len,
                                                    data: g.data,
                                                },
                                            },
                                            None,
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }};
        }

        // Feed a single direct peer independently when its own queue is empty.
        macro_rules! feed_peer_if_idle {
            ($peer:expr) => {{
                let peer_key_f: String = $peer.clone();
                let is_audio_f = audio_only_requesters
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .contains(&peer_key_f);
                if !is_audio_f
                    && normal_queue.peer_is_empty(&peer_key_f)
                    && (!seg_cache.is_empty() || !low_tier_seg_cache.is_empty())
                {
                    let use_low_cache =
                        low_tier_peers.contains(&peer_key_f) && !low_tier_seg_cache.is_empty();
                    let active_cache = if use_low_cache {
                        &low_tier_seg_cache
                    } else {
                        &seg_cache
                    };
                    let oldest_k = active_cache.keys().next().copied().unwrap_or(0);
                    let mut cursor = peer_next_seg.get(&peer_key_f).copied().unwrap_or(oldest_k);
                    if cursor < oldest_k {
                        cursor = oldest_k;
                    }
                    // Skip segments this peer already advertised having.
                    let slot_f = transport.assign_or_get_slot(&peer_key_f);
                    if let Some(pstate) = sched.get_peer(slot_f) {
                        while active_cache.contains_key(&cursor) && pstate.has_segment(cursor) {
                            cursor = cursor.saturating_add(1);
                        }
                    }
                    let now_la = now_ms();
                    let dm_la = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                    let is_saver_la = dm_la == SwarmDataMode::DataSaver;
                    let qp_la = quality_priority.load(Ordering::Relaxed) && !is_saver_la;
                    let since_abr_la =
                        last_abr_change_ms.map_or(u64::MAX, |t| now_la.saturating_sub(t));
                    let is_paused_la = room_paused.load(Ordering::Relaxed);
                    let peer_healthy_for_deep_bank =
                        viewer_status.get(&peer_key_f).is_some_and(|vs| {
                            now_la.saturating_sub(vs.updated_ms) <= 6_000
                                && !vs.buffering
                                && vs.buffered_ahead_ms >= 4_500
                        });
                    let lookahead_segs = if peer_healthy_for_deep_bank || is_paused_la {
                        compute_per_peer_lookahead_segs_with_priority(
                            is_paused_la,
                            is_saver_la,
                            qp_la,
                            now_la,
                            since_abr_la,
                        )
                    } else {
                        4
                    };
                    let within_lookahead = match viewer_status.get(&peer_key_f) {
                        Some(vs) if now_la.saturating_sub(vs.updated_ms) <= 6_000 => {
                            cursor <= vs.playhead_seg.saturating_add(lookahead_segs)
                        }
                        _ => true,
                    };
                    if within_lookahead && active_cache.contains_key(&cursor) {
                        peer_next_seg.insert(peer_key_f.clone(), cursor.saturating_add(1));
                        sync_next_send_seg_atomic!();
                        enqueue_seg_for_peer!(&peer_key_f, cursor);
                    }
                }
            }};
        }

        // Compute the bitmask of direct video-eligible peers (excluding AudioOnly and low-tier peers).
        macro_rules! compute_video_host_mask {
            ($direct_peers:expr) => {{
                let a_set = audio_only_requesters
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let mut m = 0u16;
                for p in $direct_peers {
                    if !a_set.contains(p) && !low_tier_peers.contains(p) {
                        let s = transport.assign_or_get_slot(p);
                        if (s as usize) < epilod_core::p2p_stream::MAX_SWARM_PEERS {
                            m |= 1u16 << s;
                        }
                    }
                }
                m
            }};
        }

        // Helper: drain peer remove/re-register events so stale PeerCaps never survive reconnect.
        macro_rules! drain_peer_caps_lifecycle {
            () => {{
                let drain = transport.drain_peer_lifecycle_events_since(&mut peer_lifecycle_cursor);
                if drain.overflowed {
                    peer_caps.clear();
                    last_meta_sha_sent.clear();
                } else {
                    for gone in drain.peers {
                        peer_caps.remove(&gone);
                        last_meta_sha_sent.retain(|(p, _, _), _| p != &gone);
                    }
                }
            }};
        }

        // Helper macro: feed idle peers independently when no verified healthy mesh exists,
        // or stripe across the healthy mesh when >= 2 peers can reliably forward to each other.
        macro_rules! feed_next_seg_if_idle {
            () => {{
                let now_f = now_ms();
                let all_video_peers: Vec<String> = transport
                    .list_direct_peers()
                    .into_iter()
                    .filter(|p| {
                        !audio_only_requesters
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .contains(p)
                    })
                    .collect();
                for lp in &all_video_peers {
                    if low_tier_peers.contains(lp) {
                        feed_peer_if_idle!(lp);
                    }
                }
                let peers: Vec<String> = all_video_peers
                    .into_iter()
                    .filter(|p| !low_tier_peers.contains(p))
                    .collect();
                let mut video_host_mask: u16 = 0;
                for p in &peers {
                    let s = transport.assign_or_get_slot(p);
                    if (s as usize) < epilod_core::p2p_stream::MAX_SWARM_PEERS {
                        video_host_mask |= 1u16 << s;
                    }
                }
                let use_swarm = peers.len() >= 2 && sched.has_healthy_mesh(video_host_mask, now_f);
                if !use_swarm {
                    for peer in &peers {
                        feed_peer_if_idle!(peer);
                    }
                    if !relay_routes.is_empty() {
                        let oldest_k = seg_cache.keys().next().copied().unwrap_or(0);
                        let mut r_cur = relay_next_seg.unwrap_or(oldest_k);
                        if r_cur < oldest_k {
                            r_cur = oldest_k;
                        }
                        let relay_idle = relay_routes
                            .iter()
                            .all(|(h, _)| normal_queue.peer_is_empty(h));
                        if relay_idle && seg_cache.contains_key(&r_cur) {
                            relay_next_seg = Some(r_cur.saturating_add(1));
                            sync_next_send_seg_atomic!();
                            if let Some(&(c_ep, duration_ms, sha, sig, ref data)) =
                                seg_cache.get(&r_cur)
                            {
                                let latest_ep = active_epoch.load(Ordering::Acquire);
                                if c_ep >= latest_ep {
                                    if let Ok(total_blocks) = expected_block_count(data.len() as u32)
                                    {
                                        let meta = StreamPacket::SegmentMeta {
                                            session_id: current_sid,
                                            epoch: c_ep,
                                            seg_idx: r_cur,
                                            total_len: data.len() as u32,
                                            duration_ms,
                                            total_blocks,
                                            sha256: sha,
                                            sig,
                                        };
                                        let dup_r = !relay_first_meta_sent;
                                        relay_first_meta_sent = true;
                                        if let Ok(meta_bytes) = meta.encode() {
                                            let av1_now = is_av1_active.load(Ordering::Acquire);
                                            let now_r = now_ms();
                                            for (helper_name, target_slot) in &relay_routes {
                                                let target_name = transport.peer_for_slot(*target_slot);
                                                if is_relay_route_av1_blocked(
                                                    av1_now,
                                                    helper_name,
                                                    target_name.as_deref(),
                                                    &peer_caps,
                                                    now_r,
                                                    8_000,
                                                ) {
                                                    continue;
                                                }
                                                let rf = StreamPacket::RelayForward {
                                                    target_slot: *target_slot,
                                                    origin_slot: 0,
                                                    payload: meta_bytes.clone(),
                                                };
                                                let _ = transport.send_packet(helper_name, &rf).await;
                                                if dup_r {
                                                    let _ = transport.send_packet(helper_name, &rf).await;
                                                }
                                            }
                                        }
                                        for (bidx, chunk) in
                                            data.chunks(STREAM_BLOCK_PAYLOAD_BYTES).enumerate()
                                        {
                                            if stop_flag.load(Ordering::Acquire)
                                                || c_ep < active_epoch.load(Ordering::Acquire)
                                            {
                                                break;
                                            }
                                            let pkt = StreamPacket::Block {
                                                session_id: current_sid,
                                                epoch: c_ep,
                                                seg_idx: r_cur,
                                                block_idx: bidx as u16,
                                                total_blocks,
                                                data: chunk.to_vec(),
                                            };
                                            if let Ok(payload) = pkt.encode() {
                                                let av1_now = is_av1_active.load(Ordering::Acquire);
                                                let now_r = now_ms();
                                                for (helper_name, target_slot) in &relay_routes {
                                                    let target_name = transport.peer_for_slot(*target_slot);
                                                    if is_relay_route_av1_blocked(
                                                        av1_now,
                                                        helper_name,
                                                        target_name.as_deref(),
                                                        &peer_caps,
                                                        now_r,
                                                        8_000,
                                                    ) {
                                                        continue;
                                                    }
                                                    let h_oh = transport
                                                        .peer_ip_udp_overhead_bytes(helper_name);
                                                    let rf_bytes =
                                                        epilod_core::p2p_stream::wire_bytes_relay_forward(
                                                            payload.len(),
                                                            h_oh,
                                                        );
                                                    normal_queue.push_back(
                                                        QueuedHostBlock {
                                                            peer: helper_name.clone(),
                                                            epoch: c_ep,
                                                            approx_bytes: rf_bytes,
                                                            pkt: StreamPacket::RelayForward {
                                                                target_slot: *target_slot,
                                                                origin_slot: 0,
                                                                payload: payload.clone(),
                                                            },
                                                        },
                                                        None,
                                                    );
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    // Verified healthy mesh: non-blocking feeder checks only healthy seeders
                    // (so 1 slow peer never stalls the other 7) and uses progressive deep banking.
                    let dm_sw = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                    let since_abr_sw = last_abr_change_ms
                        .map_or(u64::MAX, |t| now_f.saturating_sub(t));
                    let sw_lookahead = compute_per_peer_lookahead_segs(
                        room_paused.load(Ordering::Relaxed),
                        dm_sw == SwarmDataMode::DataSaver,
                        now_f,
                        since_abr_sw,
                    );
                    let healthy_seeders_idle = peers
                        .iter()
                        .filter(|p| {
                            let s = transport.assign_or_get_slot(p);
                            sched.get_peer(s).is_some_and(|st| st.is_healthy_seeder(now_f))
                        })
                        .all(|p| normal_queue.peer_is_empty(p));
                    let mut swarm_cur = relay_next_seg.or_else(|| {
                        peers
                            .iter()
                            .filter_map(|p| peer_next_seg.get(p).copied())
                            .min()
                    });
                    let min_healthy_ph = peers
                        .iter()
                        .filter(|p| {
                            let s = transport.assign_or_get_slot(p);
                            sched.get_peer(s).is_some_and(|st| st.is_healthy_seeder(now_f))
                        })
                        .filter_map(|p| {
                            viewer_status
                                .get(p)
                                .filter(|vs| now_f.saturating_sub(vs.updated_ms) <= 6_000)
                                .map(|vs| vs.playhead_seg)
                        })
                        .min();
                    let sw_within_lookahead = match (swarm_cur, min_healthy_ph) {
                        (Some(cur), Some(ph)) => cur <= ph.saturating_add(sw_lookahead),
                        _ => true,
                    };
                    if let Some(sidx) = select_next_segment_to_feed(
                        healthy_seeders_idle && sw_within_lookahead,
                        !peers.is_empty() || !relay_routes.is_empty(),
                        &mut swarm_cur,
                        &seg_cache,
                    ) {
                        relay_next_seg = swarm_cur;
                        for peer in &peers {
                            peer_next_seg.insert(peer.clone(), swarm_cur.unwrap_or(sidx + 1));
                        }
                        sync_next_send_seg_atomic!();
                        if let Some(&(c_ep, duration_ms, sha, sig, ref data)) = seg_cache.get(&sidx)
                        {
                            let latest_ep = active_epoch.load(Ordering::Acquire);
                            if c_ep >= latest_ep {
                                if let Ok(total_blocks) = expected_block_count(data.len() as u32) {
                                    let meta = StreamPacket::SegmentMeta {
                                        session_id: current_sid,
                                        epoch: c_ep,
                                        seg_idx: sidx,
                                        total_len: data.len() as u32,
                                        duration_ms,
                                        total_blocks,
                                        sha256: sha,
                                        sig,
                                    };
                                    for peer in &peers {
                                        if is_peer_av1_blocked(
                                            is_av1_active.load(Ordering::Acquire),
                                            peer,
                                            &peer_caps,
                                            now_ms(),
                                            8_000,
                                        ) {
                                            continue;
                                        }
                                        let dup_meta = epoch_first_meta_sent_to.insert(peer.clone());
                                        if let Some((&sid, init_ep, init_bytes, &isig)) =
                                            get_fresh_cached_init(
                                                &cached_init,
                                                &current_sid,
                                                active_epoch.load(Ordering::Acquire),
                                            )
                                        {
                                            let direct_target = InitTransferTarget::Direct(peer.clone());
                                            if !init_sent_to.contains(peer)
                                                && !pending_inits.has_active(
                                                    &direct_target,
                                                    InitTransferKind::Video,
                                                    &sid,
                                                    init_ep,
                                                    init_bytes.len() as u32,
                                                    &isig,
                                                )
                                            {
                                                let total_chunks = init_bytes
                                                    .len()
                                                    .div_ceil(STREAM_BLOCK_PAYLOAD_BYTES)
                                                    as u16;
                                                let mut completed = true;
                                                for (idx, chunk) in init_bytes
                                                    .chunks(STREAM_BLOCK_PAYLOAD_BYTES)
                                                    .enumerate()
                                                {
                                                    if !is_cached_init_fresh(
                                                        init_ep,
                                                        active_epoch.load(Ordering::Acquire),
                                                    ) {
                                                        completed = false;
                                                        break;
                                                    }
                                                    let pkt = StreamPacket::InitChunk {
                                                        session_id: sid,
                                                        total_len: init_bytes.len() as u32,
                                                        chunk_idx: idx as u16,
                                                        total_chunks,
                                                        sig: isig,
                                                        data: chunk.to_vec(),
                                                    };
                                                    let _ = transport.send_packet(peer, &pkt).await;
                                                }
                                                if completed {
                                                    init_sent_to.insert(peer.clone());
                                                }
                                            }
                                        }
                                        let _ = transport.send_packet(peer, &meta).await;
                                        if dup_meta {
                                            let _ = transport.send_packet(peer, &meta).await;
                                        }
                                    }
                                    if !relay_routes.is_empty() {
                                        let dup_r = !relay_first_meta_sent;
                                        relay_first_meta_sent = true;
                                        if let Ok(meta_bytes) = meta.encode() {
                                            let av1_now = is_av1_active.load(Ordering::Acquire);
                                            let now_r = now_ms();
                                            for (helper_name, target_slot) in &relay_routes {
                                                let target_name = transport.peer_for_slot(*target_slot);
                                                if is_relay_route_av1_blocked(
                                                    av1_now,
                                                    helper_name,
                                                    target_name.as_deref(),
                                                    &peer_caps,
                                                    now_r,
                                                    8_000,
                                                ) {
                                                    continue;
                                                }
                                                let rf = StreamPacket::RelayForward {
                                                    target_slot: *target_slot,
                                                    origin_slot: 0,
                                                    payload: meta_bytes.clone(),
                                                };
                                                let _ = transport.send_packet(helper_name, &rf).await;
                                                if dup_r {
                                                    let _ = transport.send_packet(helper_name, &rf).await;
                                                }
                                            }
                                        }
                                    }
                                    let stripe_targets =
                                        sched.assign_host_stripe_targets(sidx, total_blocks, video_host_mask);
                                    let spaced_dup_after =
                                        4usize.min(total_blocks.saturating_sub(1) as usize);
                                    for (bidx, chunk) in
                                        data.chunks(STREAM_BLOCK_PAYLOAD_BYTES).enumerate()
                                    {
                                        if stop_flag.load(Ordering::Acquire)
                                            || c_ep < active_epoch.load(Ordering::Acquire)
                                        {
                                            break;
                                        }
                                        let pkt = StreamPacket::Block {
                                            session_id: current_sid,
                                            epoch: c_ep,
                                            seg_idx: sidx,
                                            block_idx: bidx as u16,
                                            total_blocks,
                                            data: chunk.to_vec(),
                                        };
                                        if let Some(slots) = stripe_targets.get(bidx) {
                                            for &slot in slots {
                                                if let Some(peer) = transport.peer_for_slot(slot) {
                                                    let p_oh = transport
                                                        .peer_ip_udp_overhead_bytes(&peer);
                                                    let approx_bytes =
                                                        epilod_core::p2p_stream::wire_bytes_block(
                                                            chunk.len(),
                                                            p_oh,
                                                        );
                                                    normal_queue.push_back(
                                                        QueuedHostBlock {
                                                            peer,
                                                            epoch: c_ep,
                                                            approx_bytes,
                                                            pkt: pkt.clone(),
                                                        },
                                                        None,
                                                    );
                                                }
                                            }
                                        }
                                        if bidx == spaced_dup_after && total_blocks >= 2 {
                                            for peer in &peers {
                                                let p_oh =
                                                    transport.peer_ip_udp_overhead_bytes(peer);
                                                normal_queue.push_back(
                                                    QueuedHostBlock {
                                                        peer: peer.clone(),
                                                        epoch: c_ep,
                                                        approx_bytes:
                                                            epilod_core::p2p_stream::wire_bytes_segment_meta(
                                                                p_oh,
                                                            ),
                                                        pkt: meta.clone(),
                                                    },
                                                    None,
                                                );
                                            }
                                            if !relay_routes.is_empty() {
                                                if let Ok(meta_bytes) = meta.encode() {
                                                    let av1_now = is_av1_active.load(Ordering::Acquire);
                                                    let now_r = now_ms();
                                                    for (helper_name, target_slot) in &relay_routes {
                                                        let target_name = transport.peer_for_slot(*target_slot);
                                                        if is_relay_route_av1_blocked(
                                                            av1_now,
                                                            helper_name,
                                                            target_name.as_deref(),
                                                            &peer_caps,
                                                            now_r,
                                                            8_000,
                                                        ) {
                                                            continue;
                                                        }
                                                        let h_oh = transport
                                                            .peer_ip_udp_overhead_bytes(helper_name);
                                                        normal_queue.push_back(
                                                            QueuedHostBlock {
                                                                peer: helper_name.clone(),
                                                                epoch: c_ep,
                                                                approx_bytes:
                                                                    epilod_core::p2p_stream::wire_bytes_relay_forward(
                                                                        meta_bytes.len(),
                                                                        h_oh,
                                                                    ),
                                                                pkt: StreamPacket::RelayForward {
                                                                    target_slot: *target_slot,
                                                                    origin_slot: 0,
                                                                    payload: meta_bytes.clone(),
                                                                },
                                                            },
                                                            None,
                                                        );
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    // In verified healthy mesh mode, Host stripes 1 copy across
                                    // healthy seeders and lets peers recover/FEC amongst themselves
                                    // (including 1-hop relayed CGNAT peers) so Host upload stays
                                    // near ~1.05–1.35x even at 8 peers.
                                }
                            }
                        }
                    }
                }
            }};
        }

        loop {
            if stop_flag.load(Ordering::Acquire) {
                break;
            }
            tokio::select! {
                _ = pace_tick.tick(), if !recovery_queue.is_empty() || !normal_queue.is_empty() || !pending_inits.is_empty() => {
                    let latest_ep = active_epoch.load(Ordering::Acquire);
                    if !pending_inits.is_empty() {
                        let direct_set: std::collections::HashSet<String> =
                            transport.list_direct_peers().into_iter().collect();
                        pending_inits.retain_fresh(&current_sid, latest_ep, &direct_set);
                        let now_us = now_ms().saturating_mul(1_000);
                        let mut init_sent_this_tick = 0usize;
                        while init_sent_this_tick < 4 {
                            let Some(due) = pending_inits.pop_next_due(
                                now_us,
                                &current_sid,
                                active_epoch.load(Ordering::Acquire),
                                current_target_kbps,
                            ) else {
                                break;
                            };
                            if !is_cached_init_fresh(due.epoch, active_epoch.load(Ordering::Acquire))
                            {
                                continue;
                            }
                            let pkt = match due.kind {
                                InitTransferKind::Video => StreamPacket::InitChunk {
                                    session_id: due.session_id,
                                    total_len: due.total_len,
                                    chunk_idx: due.chunk_idx,
                                    total_chunks: due.total_chunks,
                                    sig: due.sig,
                                    data: due.data,
                                },
                                InitTransferKind::Audio => StreamPacket::AudioInitChunk {
                                    session_id: due.session_id,
                                    total_len: due.total_len,
                                    chunk_idx: due.chunk_idx,
                                    total_chunks: due.total_chunks,
                                    sig: due.sig,
                                    data: due.data,
                                },
                            };
                            match due.target {
                                InitTransferTarget::Direct(peer) => {
                                    let _ = transport.send_packet(&peer, &pkt).await;
                                    if due.is_final {
                                        match due.kind {
                                            InitTransferKind::Video => {
                                                init_sent_to.insert(peer);
                                            }
                                            InitTransferKind::Audio => {
                                                audio_init_sent_to.insert(peer);
                                            }
                                        }
                                    }
                                }
                                InitTransferTarget::Relay {
                                    helper,
                                    target_slot,
                                } => {
                                    if let Ok(payload) = pkt.encode() {
                                        let rf = StreamPacket::RelayForward {
                                            target_slot,
                                            origin_slot: 0,
                                            payload,
                                        };
                                        let _ = transport.send_packet(&helper, &rf).await;
                                        if due.is_final {
                                            relay_init_sent_to.insert(target_slot);
                                        }
                                    }
                                }
                            }
                            init_sent_this_tick += 1;
                        }
                    }
                    let mut sent_this_tick = 0usize;
                    let mut rec_burst = 0u8;
                    // O7-B per-peer hard send gate (F1/F2/F4):
                    // - Capture `now_gate = now_ms()` once for monotonic consistency (F4).
                    // - Hold ONLY peers lacking a fresh `CAP_VIEWER_DYNAMIC_DURATIONS` so
                    //   already-connected capable viewers keep streaming without stalling (F2).
                    // - Explicit old peer (`cap_bits == 0`): trigger fallback immediately.
                    // - Unknown / stale peer: hold its queue intact for up to 4_500 ms before
                    //   triggering one-shot Transcode fallback at the active `max_height` (F1).
                    let var_gop_blocked_peers: std::collections::HashSet<String> =
                        if is_var_gop_remux.load(Ordering::Acquire) {
                            let now_gate = now_ms();
                            let peers_now = transport.list_direct_peers();
                            let blocked: std::collections::HashSet<String> = peers_now
                                .iter()
                                .filter(|p| {
                                    !peer_caps.supports_dynamic_durations(p, now_gate, 8_000)
                                })
                                .cloned()
                                .collect();
                            if !blocked.is_empty() {
                                let has_explicit_old_peer = blocked.iter().any(|p| {
                                    peer_caps
                                        .get_cap_bits(p, now_gate, 8_000)
                                        .is_some_and(|cap| {
                                            (cap
                                                & epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS)
                                                == 0
                                        })
                                });
                                let first_unknown =
                                    *var_gop_unknown_since_ms.get_or_insert(now_gate);
                                if !var_gop_fallback_triggered
                                    && (has_explicit_old_peer
                                        || now_gate.saturating_sub(first_unknown) >= 4_500)
                                {
                                    var_gop_fallback_triggered = true;
                                    is_var_gop_remux.store(false, Ordering::Release);
                                    let _ = ctrl_req_tx.try_send(HostControlReq::AdaptBitrate {
                                        target_kbps: current_target_kbps,
                                        max_height: active_max_height
                                            .load(Ordering::Relaxed)
                                            .clamp(240, 1080),
                                        resume_secs: f64::from_bits(
                                            host_playhead_bits.load(Ordering::Relaxed),
                                        ),
                                        requested_by: None,
                                    });
                                }
                            } else {
                                var_gop_unknown_since_ms = None;
                            }
                            blocked
                        } else {
                            var_gop_unknown_since_ms = None;
                            std::collections::HashSet::new()
                        };
                    // O16b Phase 2 per-peer AV1 hold/fallback gate (mirrors O7-B):
                    // - Hold ONLY peers lacking a fresh `CAP_VIEWER_AV1`.
                    // - Explicit non-AV1 peer: trigger one-shot new-epoch `Av1Nvenc -> HevcNvenc`.
                    // - Unknown/stale peer: hold up to 4_500ms before triggering fallback.
                    let av1_blocked_peers: std::collections::HashSet<String> =
                        if is_av1_active.load(Ordering::Acquire) {
                            let now_av1 = now_ms();
                            let peers_now = transport.list_direct_peers();
                            let blocked: std::collections::HashSet<String> = peers_now
                                .iter()
                                .filter(|p| !peer_caps.supports_av1(p, now_av1, 8_000))
                                .cloned()
                                .collect();
                            if !blocked.is_empty() {
                                let has_explicit_non_av1 = blocked.iter().any(|p| {
                                    peer_caps
                                        .get_cap_bits(p, now_av1, 8_000)
                                        .is_some_and(|cap| {
                                            (cap & epilod_core::p2p_stream::CAP_VIEWER_AV1) == 0
                                        })
                                });
                                let first_unknown =
                                    *av1_unknown_since_ms.get_or_insert(now_av1);
                                if (has_explicit_non_av1
                                    || now_av1.saturating_sub(first_unknown) >= 4_500)
                                    && try_claim_av1_fallback(&av1_fallback_state)
                                {
                                    let session_gen = av1_session_gen.load(Ordering::Acquire);
                                    let queued = ctrl_req_tx
                                        .try_send(HostControlReq::FallbackEncoderToHevc {
                                            session_gen,
                                            resume_secs: f64::from_bits(
                                                host_playhead_bits.load(Ordering::Relaxed),
                                            ),
                                        })
                                        .is_ok();
                                    if !queued {
                                        finish_av1_fallback(&av1_fallback_state, false);
                                    }
                                }
                            } else {
                                av1_unknown_since_ms = None;
                            }
                            blocked
                        } else {
                            av1_unknown_since_ms = None;
                            std::collections::HashSet::new()
                        };
                    while sent_this_tick < 24 {
                        let now_tick = now_ms();
                        let prefer_normal = rec_burst >= 4 && !normal_queue.is_empty();
                        let (from_recovery, next_item) = if prefer_normal {
                            if let Some(item) = normal_queue.pop_next_ready(latest_ep, |peer, bytes| {
                                !var_gop_blocked_peers.contains(peer)
                                    && !av1_blocked_peers.contains(peer)
                                    && coord.try_consume_send_with_overhead(
                                        peer,
                                        now_tick,
                                        bytes,
                                        transport.peer_ip_udp_overhead_bytes(peer),
                                    )
                            }) {
                                rec_burst = 0;
                                (false, Some(item))
                            } else {
                                (
                                    true,
                                    recovery_queue.pop_next_ready(latest_ep, |peer, bytes| {
                                        !var_gop_blocked_peers.contains(peer)
                                            && !av1_blocked_peers.contains(peer)
                                            && coord.try_consume_send_with_overhead(
                                                peer,
                                                now_tick,
                                                bytes,
                                                transport.peer_ip_udp_overhead_bytes(peer),
                                            )
                                    }),
                                )
                            }
                        } else if let Some(item) = recovery_queue.pop_next_ready(latest_ep, |peer, bytes| {
                            !var_gop_blocked_peers.contains(peer)
                                && !av1_blocked_peers.contains(peer)
                                && coord.try_consume_send_with_overhead(
                                    peer,
                                    now_tick,
                                    bytes,
                                    transport.peer_ip_udp_overhead_bytes(peer),
                                )
                        }) {
                            rec_burst = rec_burst.saturating_add(1);
                            (true, Some(item))
                        } else {
                            rec_burst = 0;
                            (
                                false,
                                normal_queue.pop_next_ready(latest_ep, |peer, bytes| {
                                    !var_gop_blocked_peers.contains(peer)
                                        && !av1_blocked_peers.contains(peer)
                                        && coord.try_consume_send_with_overhead(
                                            peer,
                                            now_tick,
                                            bytes,
                                            transport.peer_ip_udp_overhead_bytes(peer),
                                        )
                                }),
                            )
                        };
                        let Some(item) = next_item else {
                            break;
                        };
                        if is_queued_item_av1_blocked(
                            is_av1_active.load(Ordering::Acquire),
                            &item.peer,
                            &item.pkt,
                            |slot| transport.peer_for_slot(slot),
                            &peer_caps,
                            now_tick,
                            8_000,
                        ) {
                            // O8-C Phase 1.8: drop queued direct/relayed AV1 item whose
                            // destination (including RelayForward.target_slot) is blocked.
                            continue;
                        }
                        let _ = transport.send_packet(&item.peer, &item.pkt).await;
                        if let StreamPacket::Block {
                            seg_idx, block_idx, total_blocks, ..
                        } = &item.pkt
                        {
                            if (abr_forensics_enabled() && (*block_idx == 0 || *block_idx + 1 == *total_blocks))
                                || (from_recovery && std::env::var_os("EPILOD_250K_FORENSICS").is_some())
                            {
                                eprintln!(
                                    "[ABR-H wall={}ms t={}ms] TX peer={} seg={} b={}/{} rec={} rate={:.0}k rtt={:.0}ms nq={} rq={}",
                                    abr_wall_ms(),
                                    now_tick,
                                    item.peer,
                                    seg_idx,
                                    block_idx,
                                    total_blocks,
                                    from_recovery,
                                    coord.peer_rate_kbps(&item.peer).unwrap_or(-1.0),
                                    coord.peer_rtt_ms(&item.peer),
                                    normal_queue.len(),
                                    recovery_queue.len(),
                                );
                            }
                            highest_sent_block
                                .entry((item.peer.clone(), *seg_idx))
                                .and_modify(|h| *h = (*h).max(*block_idx))
                                .or_insert(*block_idx);
                            // Record actual wire TX time for recovery blocks so queued/in-flight
                            // retries cannot be re-NACKed into a duplicate storm before arrival,
                            // without delaying the very first NACK for a dropped normal block.
                            if from_recovery {
                                last_block_recovery_ms
                                    .insert((item.peer.clone(), *seg_idx, *block_idx), now_tick);
                            }
                        }
                        sent_this_tick += 1;
                        blocks_sent_window = blocks_sent_window.saturating_add(1);
                        *blocks_sent_peer_window.entry(item.peer.clone()).or_insert(0) += 1;
                        if from_recovery {
                            recovery_sent_window = recovery_sent_window.saturating_add(1);
                            *recovery_sent_peer_window.entry(item.peer.clone()).or_insert(0) += 1;
                        }
                        if matches!(
                            item.pkt,
                            StreamPacket::Block { .. }
                                | StreamPacket::FecBlock { .. }
                                | StreamPacket::RelayForward { .. }
                        ) {
                            if let Ok(mut c) = counters.lock() {
                                c.host_blocks_sent = c.host_blocks_sent.saturating_add(1);
                            }
                        }
                        if normal_queue.peer_is_empty(&item.peer) {
                            feed_next_seg_if_idle!();
                        }
                    }
                    feed_next_seg_if_idle!();
                }
                _ = ping_tick.tick() => {
                    let now = now_ms();
                    let local_up = transport.local_upload_kbps();
                    drain_peer_caps_lifecycle!();
                    sched.prune_stale_peers(now, 8_000);
                    peer_caps.prune_stale(now, 8_000);
                    sched.update_mirrors_for_host_upload(now, local_up);
                    let peers = transport.list_direct_peers();
                    let host_mask = transport.reachable_peers_mask();
                    let tx_ms = now as u32;
                    // Rebuild relay_routes BEFORE emitting PeerCapsRelay so we never use 1-tick stale routes.
                    relay_routes.clear();
                    let mut assigned_relays: std::collections::HashMap<u8, usize> = std::collections::HashMap::new();
                    for p in sched.all_peers() {
                        if (host_mask & (1u16 << p.peer_slot)) == 0 {
                            if let Some(helper_slot) = sched.plan_relay_helper(p.peer_slot, host_mask, &assigned_relays) {
                                *assigned_relays.entry(helper_slot).or_insert(0) += 1;
                                if let Some(helper_name) = transport.peer_for_slot(helper_slot) {
                                    relay_routes.push((helper_name, p.peer_slot));
                                }
                            }
                        }
                    }
                    let video_mask_tick = compute_video_host_mask!(&peers);
                    let video_peer_count = video_mask_tick.count_ones() as usize;
                    let use_swarm_now =
                        video_peer_count >= 2 && sched.has_healthy_mesh(video_mask_tick, now);
                    let should_emit_caps = last_use_swarm != Some(use_swarm_now)
                        || now.saturating_sub(last_caps_refresh_ms) >= 2_000;
                    if should_emit_caps {
                        last_use_swarm = Some(use_swarm_now);
                        last_caps_refresh_ms = now;
                        let host_state_bits = if !use_swarm_now {
                            epilod_core::p2p_stream::STATE_HOST_STAR_UNICAST
                        } else {
                            0
                        };
                        let host_caps_pkt = StreamPacket::PeerCaps {
                            session_id: current_sid,
                            caps_version: epilod_core::p2p_stream::PEER_CAPS_VERSION_V1,
                            cap_bits: 0,
                            state_bits: host_state_bits,
                        };
                        for p in &peers {
                            let _ = transport.send_packet(p, &host_caps_pkt).await;
                        }
                        if !relay_routes.is_empty() {
                            let seed_opt = *transport
                                .local_ed25519_seed
                                .read()
                                .unwrap_or_else(|e| e.into_inner());
                            if let Some(seed) = seed_opt {
                                let wire_room_now = transport
                                    .wire_room
                                    .read()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .clone();
                                if let Ok(host_sig) = epilod_core::p2p_stream::sign_peer_caps_relay(
                                    &seed,
                                    &wire_room_now,
                                    &current_sid,
                                    epilod_core::p2p_stream::PEER_CAPS_ORIGIN_HOST,
                                    "",
                                    epilod_core::p2p_stream::PEER_CAPS_VERSION_V1,
                                    0,
                                    host_state_bits,
                                ) {
                                    let relay_caps_pkt = StreamPacket::PeerCapsRelay {
                                        session_id: current_sid,
                                        origin_role: epilod_core::p2p_stream::PEER_CAPS_ORIGIN_HOST,
                                        origin_peer: String::new(),
                                        caps_version: epilod_core::p2p_stream::PEER_CAPS_VERSION_V1,
                                        cap_bits: 0,
                                        state_bits: host_state_bits,
                                        host_sig,
                                    };
                                    if let Ok(payload) = relay_caps_pkt.encode() {
                                        for (helper_name, target_slot) in &relay_routes {
                                            let rf = StreamPacket::RelayForward {
                                                target_slot: *target_slot,
                                                origin_slot: 0,
                                                payload: payload.clone(),
                                            };
                                            let _ = transport.send_packet(helper_name, &rf).await;
                                        }
                                    }
                                }
                            }
                        }
                    }
                    let relayed = relay_routes.len() as u32;
                    let better_host = sched.recommend_better_host(local_up, now);
                    if let Ok(mut c) = counters.lock() {
                        c.active_mirrors = sched.active_mirror_count() as u32;
                        c.direct_peers = peers.len() as u32;
                        c.relayed_peers = relayed;
                        c.better_host_peer = better_host.as_ref().map(|(u, _)| u.clone());
                        c.better_host_upload_kbps = better_host.as_ref().map(|(_, k)| *k as u32);
                    }
                    let dm = *data_mode.read().unwrap_or_else(|e| e.into_inner());
                    let is_saver = dm == SwarmDataMode::DataSaver;
                    coord.set_voice_active(transport.is_voice_active());
                    let advert_flags = dm.to_flags(
                        transport.local_on_battery(),
                        true,
                        true,
                    );
                    let advert_base = seg_cache.keys().next().copied().unwrap_or(0);
                    let advert = StreamPacket::SwarmAdvert {
                        session_id: current_sid,
                        epoch: current_epoch,
                        peer_slot: 0,
                        reachable_peers_mask: host_mask,
                        have_seg_base: advert_base,
                        have_seg_bitmap: {
                            let base = advert_base;
                            let mut bm = 0u64;
                            for &k in seg_cache.keys() {
                                if k >= base && k - base < 64 {
                                    bm |= 1u64 << (k - base);
                                }
                            }
                            bm
                        },
                        upload_kbps: transport.local_upload_kbps(),
                        flags: advert_flags,
                    };
                    let peers_for_ping = peers.clone();
                    let all_have_init_sent =
                        peers.len() == 1 && init_sent_to.contains(&peers[0]);
                    let emit_host_advert = host_advert_throttle.should_emit(
                        now,
                        peers.len(),
                        !relay_routes.is_empty(),
                        all_have_init_sent,
                        current_epoch,
                        advert_flags,
                        advert_base,
                    );
                    for peer in peers {
                        let peer_blocked_av1 = is_peer_av1_blocked(
                            is_av1_active.load(Ordering::Acquire),
                            &peer,
                            &peer_caps,
                            now_ms(),
                            8_000,
                        );
                        if !peer_blocked_av1 {
                            if let Some((&sid, init_ep, init_bytes, &sig)) =
                                get_fresh_cached_init(
                                    &cached_init,
                                    &current_sid,
                                    active_epoch.load(Ordering::Acquire),
                                )
                            {
                                let direct_target = InitTransferTarget::Direct(peer.clone());
                                if !init_sent_to.contains(&peer)
                                    && !pending_inits.has_active(
                                        &direct_target,
                                        InitTransferKind::Video,
                                        &sid,
                                        init_ep,
                                        init_bytes.len() as u32,
                                        &sig,
                                    )
                                {
                                    let total_chunks = init_bytes.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES) as u16;
                                    let mut completed = true;
                                    for (idx, chunk) in init_bytes.chunks(STREAM_BLOCK_PAYLOAD_BYTES).enumerate() {
                                        if !is_cached_init_fresh(
                                            init_ep,
                                            active_epoch.load(Ordering::Acquire),
                                        ) {
                                            completed = false;
                                            break;
                                        }
                                        let pkt = StreamPacket::InitChunk {
                                            session_id: sid,
                                            total_len: init_bytes.len() as u32,
                                            chunk_idx: idx as u16,
                                            total_chunks,
                                            sig,
                                            data: chunk.to_vec(),
                                        };
                                        let _ = transport.send_packet(&peer, &pkt).await;
                                    }
                                    if completed {
                                        init_sent_to.insert(peer.clone());
                                    }
                                }
                            }
                            if emit_host_advert {
                                let _ = transport.send_packet(&peer, &advert).await;
                            }
                        }
                        let _ = transport.send_packet(&peer, &StreamPacket::DelayPing {
                            nonce: ping_nonce,
                            sender_tx_ms: tx_ms,
                        }).await;
                        ping_nonce = ping_nonce.wrapping_add(1);
                    }
                    // Detect flooded tail-drop queues where DelayPing/DelayPong cannot get through.
                    for peer in &peers_for_ping {
                        let sent_p = blocks_sent_peer_window.get(peer).copied().unwrap_or(0);
                        if sent_p > 0 {
                            let missed = {
                                let e = unacked_pings.entry(peer.clone()).or_insert(0);
                                *e = e.saturating_add(1);
                                *e
                            };
                            if missed >= 2 {
                                coord.on_peer_ping_timeout(peer, now);
                                let slot = transport.assign_or_get_slot(peer);
                                let cur_rtt = sched.get_peer(slot).map(|p| p.rtt_ms).unwrap_or(200.0);
                                sched.update_peer_metrics(slot, cur_rtt, 15.0, now);
                            }
                        }
                        let rec_p = recovery_sent_peer_window.get(peer).copied().unwrap_or(0);
                        let nack_p = (rec_p as f64) / ((sent_p + 1) as f64);
                        if sent_p >= 8 && nack_p > 0.08 {
                            let slot = transport.assign_or_get_slot(peer);
                            let cur_rtt = sched.get_peer(slot).map(|p| p.rtt_ms).unwrap_or(120.0);
                            let prev_loss = sched.get_peer(slot).map(|p| p.loss_pct).unwrap_or(0.0);
                            let obs_loss = ((nack_p * 100.0) as f32).max(prev_loss * 0.75).min(50.0);
                            sched.update_peer_metrics(slot, cur_rtt, obs_loss, now);
                        }
                        let peer_congested_ms = if unacked_pings.get(peer).copied().unwrap_or(0) >= 2
                            || coord.peer_recently_congested(peer, now, 2_000)
                        {
                            1_500
                        } else if peers_for_ping.len() == 1 {
                            congestion_streak_ms
                        } else {
                            viewer_status
                                .get(peer)
                                .and_then(|v| v.starving_since_ms)
                                .map(|s| now.saturating_sub(s))
                                .unwrap_or(0)
                        };
                        if let Some(sz) = select_fec_group_size(nack_p, peer_congested_ms, is_saver) {
                            peer_active_fec_group_size.insert(peer.clone(), sz);
                        } else {
                            peer_active_fec_group_size.remove(peer);
                        }
                    }
                    if !relay_routes.is_empty() {
                        if let Ok(adv_bytes) = advert.encode() {
                            let av1_now = is_av1_active.load(Ordering::Acquire);
                            let now_r = now_ms();
                            for (helper_name, target_slot) in &relay_routes {
                                let target_name = transport.peer_for_slot(*target_slot);
                                if is_relay_route_av1_blocked(
                                    av1_now,
                                    helper_name,
                                    target_name.as_deref(),
                                    &peer_caps,
                                    now_r,
                                    8_000,
                                ) {
                                    continue;
                                }
                                if let Some((&sid, init_ep, init_bytes, &sig)) =
                                    get_fresh_cached_init(
                                        &cached_init,
                                        &current_sid,
                                        active_epoch.load(Ordering::Acquire),
                                    )
                                {
                                    let relay_target = InitTransferTarget::Relay {
                                        helper: helper_name.clone(),
                                        target_slot: *target_slot,
                                    };
                                    if !relay_init_sent_to.contains(target_slot)
                                        && !pending_inits.has_active(
                                            &relay_target,
                                            InitTransferKind::Video,
                                            &sid,
                                            init_ep,
                                            init_bytes.len() as u32,
                                            &sig,
                                        )
                                    {
                                        let total_chunks = init_bytes.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES) as u16;
                                        let immediate_end = (total_chunks as usize).min(INIT_CHUNK_BURST_FREE_COUNT);
                                        let mut completed = true;
                                        for idx in 0..immediate_end {
                                            if !is_cached_init_fresh(
                                                init_ep,
                                                active_epoch.load(Ordering::Acquire),
                                            ) {
                                                completed = false;
                                                break;
                                            }
                                            let start = idx * STREAM_BLOCK_PAYLOAD_BYTES;
                                            let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(init_bytes.len());
                                            let pkt = StreamPacket::InitChunk {
                                                session_id: sid,
                                                total_len: init_bytes.len() as u32,
                                                chunk_idx: idx as u16,
                                                total_chunks,
                                                sig,
                                                data: init_bytes[start..end].to_vec(),
                                            };
                                            if let Ok(payload) = pkt.encode() {
                                                let rf = StreamPacket::RelayForward {
                                                    target_slot: *target_slot,
                                                    origin_slot: 0,
                                                    payload,
                                                };
                                                let _ = transport.send_packet(helper_name, &rf).await;
                                            }
                                        }
                                        if completed {
                                            if (immediate_end as u16) >= total_chunks {
                                                relay_init_sent_to.insert(*target_slot);
                                            } else {
                                                let next_us = now_ms().saturating_mul(1_000).saturating_add(
                                                    init_chunk_pacing_delay_us(immediate_end, current_target_kbps),
                                                );
                                                let scheduled = pending_inits.schedule(PendingInitTransfer {
                                                    target: InitTransferTarget::Relay {
                                                        helper: helper_name.clone(),
                                                        target_slot: *target_slot,
                                                    },
                                                    kind: InitTransferKind::Video,
                                                    session_id: sid,
                                                    epoch: init_ep,
                                                    total_len: init_bytes.len() as u32,
                                                    total_chunks,
                                                    sig,
                                                    bytes: Arc::new(init_bytes.to_vec()),
                                                    next_chunk: immediate_end as u16,
                                                    next_send_at_us: next_us,
                                                });
                                                if !scheduled {
                                                    relay_init_sent_to.remove(target_slot);
                                                }
                                            }
                                        }
                                    }
                                }
                                let rf_adv = StreamPacket::RelayForward {
                                    target_slot: *target_slot,
                                    origin_slot: 0,
                                    payload: adv_bytes.clone(),
                                };
                                let _ = transport.send_packet(helper_name, &rf_adv).await;
                            }
                        }
                    }
                    // Ensure sequential feeder kicks in if a peer connected while segments waited in seg_cache.
                    feed_next_seg_if_idle!();

                    // Flush coalesced Last-Write-Wins rapid urgent seek once settled and cooldown clears.
                    if let Some((pk, target_seg, rx_ms)) = pending_urgent_seek.clone() {
                        if now.saturating_sub(rx_ms) >= URGENT_SEEK_SETTLE_MS {
                            let prev_last_urgent = viewer_status
                                .get(&pk)
                                .map(|v| v.last_urgent_seek_ms)
                                .unwrap_or(0);
                            let in_cache = seg_cache.contains_key(&target_seg);
                            if evaluate_urgent_seek_dispatch(
                                now,
                                prev_last_urgent,
                                last_global_seek_req_ms,
                                in_cache,
                            ) {
                                pending_urgent_seek = None;
                                if in_cache {
                                    if let Some(entry) = viewer_status.get_mut(&pk) {
                                        entry.last_urgent_seek_ms = now;
                                    }
                                    normal_queue.clear_peer(&pk);
                                    peer_next_seg.insert(pk.clone(), target_seg);
                                    sync_next_send_seg_atomic!();
                                    feed_peer_if_idle!(&pk);
                                } else {
                                    let oldest_c = seg_cache.keys().next().copied().unwrap_or(0);
                                    let newest_c =
                                        seg_cache.keys().next_back().copied().unwrap_or(0);
                                    let out_of_cache = seg_cache.is_empty()
                                        || target_seg < oldest_c
                                        || target_seg > newest_c.saturating_add(3);
                                    if out_of_cache {
                                        let seg_dur = f64::from_bits(
                                            active_seg_dur_bits.load(Ordering::Relaxed),
                                        )
                                        .clamp(0.5, 10.0);
                                        last_global_seek_req_ms = now;
                                        let _ = ctrl_req_tx.try_send(HostControlReq::SeekToSecs(
                                            (target_seg as f64) * seg_dur,
                                        ));
                                    }
                                }
                            }
                        }
                    }

                    // Prune stale viewer statuses (> 6s) and evaluate smart buffer-hold & live ABR.
                    viewer_status.retain(|_, v| now.saturating_sub(v.updated_ms) <= 6_000);
                    let had_q_reqs = !viewer_quality_reqs.is_empty();
                    if had_q_reqs {
                        viewer_quality_reqs.retain(|k, _| {
                            viewer_status.contains_key(k)
                                || transport.peer_addrs_contains(k)
                                || transport.peer_has_slot(k)
                        });
                        if viewer_quality_reqs.is_empty() {
                            manual_quality_locked = false;
                        }
                    }
                    let active_video_entries: Vec<(String, ViewerStatusEntry)> = {
                        let a_set = audio_only_requesters
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        viewer_status
                            .iter()
                            .filter(|(k, _)| !a_set.contains(*k))
                            .map(|(k, v)| (k.clone(), v.clone()))
                            .collect()
                    };
                    if active_video_entries.is_empty() {
                        viewer_needs_buffer_hold.store(false, Ordering::Release);
                        prev_hold_active = false;
                        congestion_streak_ms = 0;
                        healthy_streak_ms = 0;
                        active_fec_group_size = None;
                    } else {
                        for (k, v) in &active_video_entries {
                            if !v.buffering && v.buffered_ahead_ms >= 6_000 {
                                hold_strikes.remove(k);
                            }
                        }
                        let starving_flags: Vec<(String, bool, u8)> = active_video_entries
                            .iter()
                            .map(|(k, v)| {
                                let is_st = v
                                    .starving_since_ms
                                    .is_some_and(|s| now.saturating_sub(s) >= VIEWER_HOLD_STARVE_MS);
                                let strikes = hold_strikes.get(k).copied().unwrap_or(0);
                                (k.clone(), is_st, strikes)
                            })
                            .collect();
                        let pairs: Vec<(bool, u8)> =
                            starving_flags.iter().map(|(_, s, st)| (*s, *st)).collect();
                        let any_starving =
                            evaluate_room_buffer_hold(active_video_entries.len(), &pairs);
                        let active_video_viewers: Vec<&ViewerStatusEntry> =
                            active_video_entries.iter().map(|(_, v)| v).collect();
                        let all_recovered = active_video_viewers.iter().all(|v| {
                            !v.buffering && v.buffered_ahead_ms >= VIEWER_HOLD_RESUME_BUF_MS
                        });
                        if any_starving {
                            if !prev_hold_active {
                                for (k, is_st, _) in &starving_flags {
                                    if *is_st {
                                        let entry = hold_strikes.entry(k.clone()).or_insert(0);
                                        *entry = entry.saturating_add(1);
                                    }
                                }
                            }
                            prev_hold_active = true;
                            viewer_needs_buffer_hold.store(true, Ordering::Release);
                        } else if all_recovered || !starving_flags.iter().any(|(_, s, _)| *s) {
                            prev_hold_active = false;
                            viewer_needs_buffer_hold.store(false, Ordering::Release);
                        }

                        let seg_dur = f64::from_bits(active_seg_dur_bits.load(Ordering::Relaxed))
                            .clamp(0.5, 10.0);
                        // Dual-Tier Simulcast evaluation: isolate slow viewers onto 80k/240p branch
                        // so fast viewers keep HD whenever the host uplink has headroom.
                        let host_uplink_congested =
                            coord.global_cap_kbps() < (current_target_kbps as f64 + 260.0);
                        let peer_snap: Vec<(String, f64, u32, bool)> = active_video_entries
                            .iter()
                            .map(|(k, v)| {
                                (
                                    k.clone(),
                                    coord.peer_rate_kbps(k).unwrap_or(9_999.0),
                                    v.buffered_ahead_ms,
                                    v.buffering,
                                )
                            })
                            .collect();
                        let force_disable_dual_tier = low_tier_disabled_for_epoch
                            || is_saver
                            || host_uplink_congested
                            || peer_snap.len() < 2
                            || current_target_kbps < 280;
                        let raw_desired_low = if force_disable_dual_tier {
                            Vec::new()
                        } else {
                            evaluate_dual_tier_split(
                                current_target_kbps,
                                &peer_snap,
                                &low_tier_peers,
                                host_uplink_congested,
                                is_saver,
                            )
                        };
                        let active_peer_set: std::collections::HashSet<String> = active_video_entries
                            .iter()
                            .map(|(k, _)| k.clone())
                            .collect();
                        let fresh_peer_rates: std::collections::HashMap<String, f64> =
                            active_video_entries
                                .iter()
                                .filter(|(_, v)| now.saturating_sub(v.updated_ms) <= 6_000)
                                .filter_map(|(k, _)| coord.peer_rate_kbps(k).map(|r| (k.clone(), r)))
                                .collect();
                        let desired_low = apply_dual_tier_exit_hysteresis(
                            &low_tier_peers,
                            raw_desired_low,
                            &active_peer_set,
                            &fresh_peer_rates,
                            &mut low_tier_exit_healthy_since,
                            now,
                            force_disable_dual_tier,
                        );
                        let height_for_kbps = |kbps: u32| -> u16 {
                            if kbps <= 280 {
                                360
                            } else if kbps <= 420 {
                                480
                            } else if kbps <= 950 {
                                720
                            } else {
                                1_080
                            }
                        };
                        if !desired_low.is_empty() {
                            let new_low_set: std::collections::HashSet<String> =
                                desired_low.into_iter().collect();
                            let exiting_peers: Vec<String> =
                                low_tier_peers.difference(&new_low_set).cloned().collect();
                            for prev_lp in &exiting_peers {
                                if low_tier_switched_peers.remove(prev_lp) {
                                    normal_queue.clear_peer(prev_lp);
                                    recovery_queue.clear_peer(prev_lp);
                                    highest_sent_block.retain(|(p, _), _| p != prev_lp);
                                    last_block_recovery_ms.retain(|(p, _, _), _| p != prev_lp);
                                    if let Some(&oldest_s) = seg_cache.keys().next() {
                                        let newest_s = seg_cache.keys().next_back().copied().unwrap_or(oldest_s);
                                        let ph_s = viewer_status
                                            .get(prev_lp)
                                            .map(|v| v.playhead_seg)
                                            .unwrap_or(oldest_s)
                                            .clamp(oldest_s, newest_s);
                                        peer_next_seg.insert(prev_lp.clone(), ph_s);
                                    }
                                }
                                let notice = StreamPacket::QualityNotice {
                                    session_id: current_sid,
                                    target_kbps: current_target_kbps.min(u16::MAX as u32) as u16,
                                    max_height: height_for_kbps(current_target_kbps),
                                };
                                let _ = transport.send_packet(prev_lp, &notice).await;
                            }
                            low_tier_peers = new_low_set;
                            for prev_lp in &exiting_peers {
                                feed_peer_if_idle!(prev_lp);
                            }
                            if !low_tier_requested {
                                let start_seg = low_tier_peers
                                    .iter()
                                    .filter_map(|p| viewer_status.get(p).map(|v| v.playhead_seg))
                                    .min()
                                    .unwrap_or(0);
                                low_tier_requested = true;
                                dual_tier_active_atomic.store(true, Ordering::Release);
                                let _ = ctrl_req_tx.try_send(HostControlReq::SetLowTierBranch {
                                    enable: true,
                                    start_seg,
                                });
                            }
                        } else if low_tier_requested {
                            let notice = StreamPacket::QualityNotice {
                                session_id: current_sid,
                                target_kbps: current_target_kbps.min(u16::MAX as u32) as u16,
                                max_height: height_for_kbps(current_target_kbps),
                            };
                            let exiting_all: Vec<String> = low_tier_peers.iter().cloned().collect();
                            for prev_lp in &exiting_all {
                                if seg_forensics_enabled() {
                                    eprintln!(
                                        "[FORENSICS-H t={}ms] DUAL-EXIT-ALL peer={} switched={} cur_kbps={} low_cache={}",
                                        now,
                                        prev_lp,
                                        low_tier_switched_peers.contains(prev_lp),
                                        current_target_kbps,
                                        low_tier_seg_cache.len(),
                                    );
                                }
                                // Only discard/rewind queues if the peer had ACTUALLY switched onto low-tier
                                // segments; peers still receiving main-tier seg=0 keep their in-flight progress!
                                if low_tier_switched_peers.contains(prev_lp) {
                                    normal_queue.clear_peer(prev_lp);
                                    recovery_queue.clear_peer(prev_lp);
                                    highest_sent_block.retain(|(p, _), _| p != prev_lp);
                                    last_block_recovery_ms.retain(|(p, _, _), _| p != prev_lp);
                                    if let Some(&oldest_s) = seg_cache.keys().next() {
                                        let newest_s = seg_cache.keys().next_back().copied().unwrap_or(oldest_s);
                                        let ph_s = viewer_status
                                            .get(prev_lp)
                                            .map(|v| v.playhead_seg)
                                            .unwrap_or(oldest_s)
                                            .clamp(oldest_s, newest_s);
                                        peer_next_seg.insert(prev_lp.clone(), ph_s);
                                    }
                                }
                                let _ = transport.send_packet(prev_lp, &notice).await;
                            }
                            low_tier_seg_cache.clear();
                            low_tier_peers.clear();
                            low_tier_exit_healthy_since.clear();
                            low_tier_switched_peers.clear();
                            low_tier_requested = false;
                            dual_tier_active_atomic.store(false, Ordering::Release);
                            for prev_lp in &exiting_all {
                                feed_peer_if_idle!(prev_lp);
                            }
                            let _ = ctrl_req_tx.try_send(HostControlReq::SetLowTierBranch {
                                enable: false,
                                start_seg: 0,
                            });
                        }

                        // Main-tier ABR evaluates only fast/main-tier peers when Dual-Tier is active
                        // so isolated slow viewers never drag HD viewers down.
                        let use_main_tier_only = low_tier_requested && !low_tier_peers.is_empty();
                        let abr_entries: Vec<(String, ViewerStatusEntry)> =
                            if use_main_tier_only {
                                active_video_entries
                                    .iter()
                                    .filter(|(k, _)| !low_tier_peers.contains(k))
                                    .cloned()
                                    .collect()
                            } else {
                                active_video_entries.clone()
                            };
                        let abr_peer_keys: Vec<String> =
                            abr_entries.iter().map(|(k, _)| k.clone()).collect();
                        let abr_viewers: Vec<&ViewerStatusEntry> =
                            abr_entries.iter().map(|(_, v)| v).collect();
                        let abr_any_starving = if use_main_tier_only {
                            let abr_pairs: Vec<(bool, u8)> = abr_entries
                                .iter()
                                .map(|(k, v)| {
                                    let is_st = v
                                        .starving_since_ms
                                        .is_some_and(|s| now.saturating_sub(s) >= VIEWER_HOLD_STARVE_MS);
                                    (is_st, hold_strikes.get(k).copied().unwrap_or(0))
                                })
                                .collect();
                            evaluate_room_buffer_hold(abr_entries.len(), &abr_pairs)
                        } else {
                            any_starving
                        };
                        let min_buf_ms = abr_viewers
                            .iter()
                            .map(|v| v.buffered_ahead_ms)
                            .min()
                            .unwrap_or(0);
                        let any_seen_playable_buffer = abr_viewers
                            .iter()
                            .any(|v| v.has_seen_playable_buffer);
                        let min_viewer_seg = abr_viewers
                            .iter()
                            .map(|v| v.playhead_seg)
                            .min()
                            .unwrap_or(0);
                        let min_peer_kbps = if use_main_tier_only {
                            abr_entries
                                .iter()
                                .filter_map(|(k, _)| coord.peer_rate_kbps(k))
                                .reduce(f64::min)
                                .unwrap_or(9_999.0)
                        } else {
                            coord.min_peer_rate_kbps().unwrap_or(9_999.0)
                        };
                        let nack_ratio = compute_abr_nack_ratio(
                            use_main_tier_only,
                            &abr_peer_keys,
                            &blocks_sent_peer_window,
                            &recovery_sent_peer_window,
                            blocks_sent_window,
                            recovery_sent_window,
                        );
                        let audio_k = if current_target_kbps <= 150 {
                            24.0
                        } else if current_target_kbps <= 220 {
                            36.0
                        } else if current_target_kbps <= 450 {
                            48.0
                        } else {
                            64.0
                        };
                        let paused = room_paused.load(Ordering::Relaxed);
                        let qp = quality_priority.load(Ordering::Relaxed) && !is_saver;
                        let buf_protect_ms = if qp { 6_000 } else { 10_000 };
                        // Buffer-protected congestion: let banked RAM buffer absorb brief dips
                        // without dropping HD quality.
                        let is_congested = if !paused && min_buf_ms >= buf_protect_ms {
                            false
                        } else {
                            (!paused && min_buf_ms < 2_000)
                                || (min_buf_ms < 3_500
                                    && (min_peer_kbps
                                        < (current_target_kbps as f64 + audio_k) * 1.12
                                        || nack_ratio > 0.14))
                        };
                        if var_gop_unknown_since_ms.is_some() {
                            congestion_streak_ms = 0;
                        } else if is_congested {
                            congestion_streak_ms = congestion_streak_ms.saturating_add(500);
                            healthy_streak_ms = 0;
                            sustained_healthy_ms = 0;
                        } else if min_buf_ms >= 5_000 {
                            congestion_streak_ms = 0;
                        }
                        active_fec_group_size = select_fec_group_size(
                            nack_ratio,
                            congestion_streak_ms,
                            is_saver,
                        );
                        if min_buf_ms >= 9_000 && nack_ratio < 0.02 {
                            healthy_streak_ms = healthy_streak_ms.saturating_add(500);
                            sustained_healthy_ms = sustained_healthy_ms.saturating_add(500);
                            if sustained_healthy_ms >= 60_000 {
                                failed_upgrade_strikes = 0;
                            }
                        } else if min_buf_ms < 6_000 || nack_ratio >= 0.04 {
                            healthy_streak_ms = 0;
                            sustained_healthy_ms = 0;
                        }

                        let since_last_abr = last_abr_change_ms
                            .map_or(u64::MAX, |t| now.saturating_sub(t));
                        let cur_frontier_seg = next_send_seg_atomic.load(Ordering::Acquire);
                        let min_peer_cursor_seg = abr_entries
                            .iter()
                            .filter_map(|(k, _)| peer_next_seg.get(k).copied())
                            .min()
                            .unwrap_or(cur_frontier_seg);
                        let abr_handoff_progressed = last_abr_handoff_seg.is_none_or(|prev_seg| {
                            min_peer_cursor_seg > prev_seg || since_last_abr >= 20_000
                        });
                        let var_gop_startup_grace = is_var_gop_remux.load(Ordering::Acquire)
                            && min_buf_ms == 0
                            && congestion_streak_ms < 6_500;
                        let (allow_abr_down, abr_down_reason) = if manual_quality_locked {
                            let trig = !paused
                                && abr_any_starving
                                && min_buf_ms < 500
                                && congestion_streak_ms >= 4_000;
                            (
                                trig,
                                if trig {
                                    AbrDowngradeReason::ManualLockStarving
                                } else {
                                    AbrDowngradeReason::None
                                },
                            )
                        } else if var_gop_startup_grace {
                            (false, AbrDowngradeReason::VarGopStartupGrace)
                        } else if qp {
                            let trig = !paused
                                && congestion_streak_ms >= 5_000
                                && since_last_abr >= EMERGENCY_ABR_COOLDOWN_MS;
                            (
                                trig,
                                if trig {
                                    AbrDowngradeReason::QpCongestion
                                } else {
                                    AbrDowngradeReason::None
                                },
                            )
                        } else if !paused
                            && min_buf_ms == 0
                            && min_peer_kbps < (current_target_kbps as f64) * 0.60
                            && congestion_streak_ms >= 2_500
                            && since_last_abr >= EMERGENCY_ABR_COOLDOWN_MS
                        {
                            (true, AbrDowngradeReason::EmergencyFastDrop)
                        } else {
                            let trig = should_trigger_abr_downgrade(
                                congestion_streak_ms,
                                since_last_abr,
                                min_buf_ms,
                                abr_any_starving,
                                paused,
                            );
                            let reason = if !trig {
                                AbrDowngradeReason::None
                            } else if !paused && abr_any_starving && min_buf_ms < 500 {
                                AbrDowngradeReason::EmergencyStarving
                            } else {
                                AbrDowngradeReason::NormalCongestion
                            };
                            (trig, reason)
                        };
                        if var_gop_unknown_since_ms.is_none() && abr_handoff_progressed && allow_abr_down {
                            let (raw_next_opt, starving_protect) =
                                select_host_abr_downgrade_target(
                                    current_target_kbps,
                                    min_peer_kbps,
                                    audio_k + 22.0,
                                    is_saver,
                                    nack_ratio,
                                    min_buf_ms,
                                    abr_any_starving,
                                    any_seen_playable_buffer,
                                    abr_down_reason,
                                );
                            if let Some(raw_next) = raw_next_opt {
                                let qp_floor = quality_priority_min_floor_kbps(is_saver, qp);
                                let emergency_below_floor = qp
                                    && abr_any_starving
                                    && min_buf_ms == 0
                                    && congestion_streak_ms >= 6_000;
                                let clamped_next = if qp
                                    && !emergency_below_floor
                                    && raw_next.target_kbps < qp_floor
                                {
                                    epilod_core::p2p_stream::AbrRung {
                                        target_kbps: qp_floor,
                                        max_height: 480,
                                    }
                                } else {
                                    raw_next
                                };
                                let effective_next = if clamped_next.target_kbps >= current_target_kbps {
                                    None
                                } else if (clamped_next.target_kbps as f64)
                                    > (current_target_kbps as f64) * 0.85
                                {
                                    if !paused && abr_any_starving && min_buf_ms < 500 {
                                        abr_step_down(clamped_next.target_kbps, is_saver)
                                    } else {
                                        None
                                    }
                                } else {
                                    Some(clamped_next)
                                };
                                if let Some(next) = effective_next {
                                    let host_ph =
                                        f64::from_bits(host_playhead_bits.load(Ordering::Relaxed));
                                    let viewer_ph = (min_viewer_seg as f64) * seg_dur;
                                    let resume_secs = if viewer_ph.is_finite() && viewer_ph > 0.0 {
                                        viewer_ph
                                    } else {
                                        host_ph.max(0.0)
                                    };
                                    if last_upgrade_ms
                                        .is_some_and(|t| now.saturating_sub(t) <= 25_000)
                                    {
                                        failed_upgrade_strikes =
                                            failed_upgrade_strikes.saturating_add(1).min(3);
                                    }
                                    last_abr_change_ms = Some(now);
                                    last_abr_handoff_seg = Some(cur_frontier_seg.max(1));
                                    congestion_streak_ms = 0;
                                    healthy_streak_ms = 0;
                                    sustained_healthy_ms = 0;
                                    let (safe_nack, eff_rate_kbps) =
                                        epilod_core::p2p_stream::abr_effective_throughput_kbps(
                                            min_peer_kbps,
                                            nack_ratio,
                                        );
                                    let applied_mult = if starving_protect {
                                        epilod_core::p2p_stream::ABR_STARVING_HEADROOM_MULT
                                    } else {
                                        epilod_core::p2p_stream::ABR_NORMAL_HEADROOM_MULT
                                    };
                                    let _ = ctrl_req_tx.try_send(HostControlReq::AdaptBitrate {
                                        target_kbps: next.target_kbps,
                                        max_height: next.max_height,
                                        resume_secs,
                                        requested_by: None,
                                    });
                                    log_host(
                                        &logger,
                                        epilod_core::logging::LogLevel::Info,
                                        &format!(
                                            "ABR downgrade decision: {current_target_kbps}k -> {}k/{}p reason={} peer_kbps={min_peer_kbps:.1} nack={nack_ratio:.3} safe_nack={safe_nack:.3} eff_kbps={eff_rate_kbps:.1} mult={applied_mult:.2} buf_ms={min_buf_ms} starving={abr_any_starving} seen_buf={any_seen_playable_buffer} starve_protect={starving_protect}",
                                            next.target_kbps,
                                            next.max_height,
                                            abr_down_reason.as_str(),
                                        ),
                                    );
                                }
                            }
                        } else if !manual_quality_locked && !paused {
                            let (up_streak_ms, up_cooldown_ms, headroom_mult) =
                                if qp && failed_upgrade_strikes == 0 {
                                    (8_000, 8_000, 1.25)
                                } else {
                                    compute_abr_upgrade_policy(failed_upgrade_strikes)
                                };
                            if healthy_streak_ms >= up_streak_ms && since_last_abr >= up_cooldown_ms
                            {
                                let ceiling = max_abr_ceiling_kbps.load(Ordering::Relaxed);
                                if let Some(next) = abr_target_up_for_throughput(
                                    current_target_kbps,
                                    min_peer_kbps,
                                    audio_k + 22.0,
                                    headroom_mult,
                                    is_saver,
                                    ceiling,
                                ) {
                                    let host_ph = f64::from_bits(
                                        host_playhead_bits.load(Ordering::Relaxed),
                                    );
                                    let viewer_ph = (min_viewer_seg as f64) * seg_dur;
                                    let resume_secs = if viewer_ph.is_finite() && viewer_ph > 0.0 {
                                        viewer_ph
                                    } else {
                                        host_ph.max(0.0)
                                    };
                                    last_abr_change_ms = Some(now);
                                    last_upgrade_ms = Some(now);
                                    healthy_streak_ms = 0;
                                    let _ = ctrl_req_tx.try_send(HostControlReq::AdaptBitrate {
                                        target_kbps: next.target_kbps,
                                        max_height: next.max_height,
                                        resume_secs,
                                        requested_by: None,
                                    });
                                }
                            }
                        }
                    }
                    blocks_sent_window = 0;
                    recovery_sent_window = 0;
                    blocks_sent_peer_window.clear();
                    recovery_sent_peer_window.clear();
                }
                maybe_evt = evt_rx.recv() => {
                    let Some(evt) = maybe_evt else { break; };
                    match evt {
                        HostP2pEvent::Init { session_id, epoch, bytes } => {
                            if !apply_host_init_event_state(
                                session_id,
                                epoch,
                                active_epoch.load(Ordering::Acquire),
                                &mut current_sid,
                                &mut peer_caps,
                                &mut last_use_swarm,
                                &mut init_sent_to,
                                &mut relay_init_sent_to,
                            ) {
                                continue;
                            }
                            let wire_room = transport.wire_room.read().unwrap_or_else(|e| e.into_inner()).clone();
                            let seed = *transport.local_ed25519_seed.read().unwrap_or_else(|e| e.into_inner());
                            let sig = seed
                                .and_then(|s| sign_init_segment(&s, &wire_room, &session_id, &bytes).ok())
                                .unwrap_or([0u8; 64]);
                            let total_chunks = bytes.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES) as u16;
                            let shared_bytes = Arc::new(bytes.clone());
                            let immediate_end = (total_chunks as usize).min(INIT_CHUNK_BURST_FREE_COUNT);
                            for peer in transport.list_direct_peers() {
                                if !is_cached_init_fresh(epoch, active_epoch.load(Ordering::Acquire))
                                    || is_peer_av1_blocked(
                                        is_av1_active.load(Ordering::Acquire),
                                        &peer,
                                        &peer_caps,
                                        now_ms(),
                                        8_000,
                                    )
                                {
                                    continue;
                                }
                                let mut completed = true;
                                for idx in 0..immediate_end {
                                    if !is_cached_init_fresh(epoch, active_epoch.load(Ordering::Acquire)) {
                                        completed = false;
                                        break;
                                    }
                                    let start = idx * STREAM_BLOCK_PAYLOAD_BYTES;
                                    let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(shared_bytes.len());
                                    let pkt = StreamPacket::InitChunk {
                                        session_id,
                                        total_len: shared_bytes.len() as u32,
                                        chunk_idx: idx as u16,
                                        total_chunks,
                                        sig,
                                        data: shared_bytes[start..end].to_vec(),
                                    };
                                    let _ = transport.send_packet(&peer, &pkt).await;
                                }
                                if completed {
                                    if (immediate_end as u16) >= total_chunks {
                                        init_sent_to.insert(peer);
                                    } else {
                                        let next_us = now_ms().saturating_mul(1_000).saturating_add(
                                            init_chunk_pacing_delay_us(immediate_end, current_target_kbps),
                                        );
                                        let scheduled = pending_inits.schedule(PendingInitTransfer {
                                            target: InitTransferTarget::Direct(peer.clone()),
                                            kind: InitTransferKind::Video,
                                            session_id,
                                            epoch,
                                            total_len: shared_bytes.len() as u32,
                                            total_chunks,
                                            sig,
                                            bytes: Arc::clone(&shared_bytes),
                                            next_chunk: immediate_end as u16,
                                            next_send_at_us: next_us,
                                        });
                                        if !scheduled {
                                            init_sent_to.remove(&peer);
                                        }
                                    }
                                }
                            }
                            if is_cached_init_fresh(epoch, active_epoch.load(Ordering::Acquire)) {
                                cached_init = Some((session_id, epoch, bytes, sig));
                            }
                        }
                        HostP2pEvent::ManualQualityLock => {
                            manual_quality_locked = true;
                            viewer_quality_reqs.clear();
                            last_abr_change_ms = Some(now_ms());
                        }
                        HostP2pEvent::PrepareSession { session_id } => {
                            if session_id != current_sid {
                                peer_caps.clear();
                                last_use_swarm = None;
                            }
                            current_sid = session_id;
                        }
                        HostP2pEvent::CheckAv1SmartRemuxEligibility {
                            path,
                            media,
                            target_kbps,
                            reply,
                        } => {
                            let peers_now = transport.list_direct_peers();
                            let ok = can_smart_remux_for_peers(
                                &path,
                                &media,
                                target_kbps,
                                &peers_now,
                                &peer_caps,
                                now_ms(),
                                8_000,
                            );
                            let _ = reply.send(ok);
                        }
                        HostP2pEvent::UpdateTargetKbps(new_kbps) => {
                            current_target_kbps = new_kbps.max(80);
                            coord.update_target_cap_kbps(
                                (current_target_kbps as f64 * 3.0).max(2_500.0),
                            );
                            congestion_streak_ms = 0;
                            healthy_streak_ms = 0;
                        }
                        HostP2pEvent::BroadcastQuality {
                            session_id,
                            target_kbps,
                            max_height,
                        } => {
                            let notice = StreamPacket::QualityNotice {
                                session_id,
                                target_kbps,
                                max_height,
                            };
                            for peer in transport.list_direct_peers() {
                                if !low_tier_peers.contains(&peer) {
                                    let _ = transport.send_packet(&peer, &notice).await;
                                    let _ = transport.send_packet(&peer, &notice).await;
                                }
                            }
                            if !relay_routes.is_empty() {
                                if let Ok(payload) = notice.encode() {
                                    for (helper_name, target_slot) in &relay_routes {
                                        let rf = StreamPacket::RelayForward {
                                            target_slot: *target_slot,
                                            origin_slot: 0,
                                            payload: payload.clone(),
                                        };
                                        let _ = transport.send_packet(helper_name, &rf).await;
                                    }
                                }
                            }
                        }
                        HostP2pEvent::Segment { session_id, epoch, seg_idx, duration_ms, bytes } => {
                            let latest_epoch = active_epoch.load(Ordering::Acquire);
                            if epoch < latest_epoch || epoch < current_epoch {
                                continue;
                            }
                            let is_new_epoch = epoch > current_epoch;
                            if current_sid != [0u8; 16] && session_id != current_sid {
                                peer_caps.clear();
                                last_use_swarm = None;
                            }
                            current_sid = session_id;
                            current_epoch = epoch;
                            if is_new_epoch {
                                seg_cache.clear();
                                low_tier_seg_cache.clear();
                                low_tier_peers.clear();
                                low_tier_exit_healthy_since.clear();
                                low_tier_switched_peers.clear();
                                low_tier_requested = false;
                                low_tier_disabled_for_epoch = false;
                                dual_tier_active_atomic.store(false, Ordering::Release);
                                normal_queue.clear();
                                recovery_queue.clear();
                                init_sent_to.clear();
                                relay_init_sent_to.clear();
                                meta_seeded_to.clear();
                                last_meta_sha_sent.clear();
                                last_recovery_served_ms.clear();
                                last_block_recovery_ms.clear();
                                highest_sent_block.clear();
                                peer_next_seg.clear();
                                relay_next_seg = Some(seg_idx);
                                epoch_first_meta_sent_to.clear();
                                relay_first_meta_sent = false;
                                congestion_streak_ms = 0;
                                healthy_streak_ms = 0;
                                last_abr_change_ms = Some(now_ms());
                                last_abr_handoff_seg = None;
                                viewer_status.clear();
                                unacked_pings.clear();
                                next_send_seg_atomic.store(seg_idx, Ordering::Release);
                                oldest_cached_seg.store(seg_idx, Ordering::Release);
                            }
                            let min_cursor = peer_next_seg
                                .values()
                                .copied()
                                .chain(relay_next_seg)
                                .min();
                            if !is_new_epoch
                                && min_cursor.is_some_and(|ns| seg_idx < ns)
                                && seg_cache.contains_key(&seg_idx)
                            {
                                continue;
                            }
                            let Ok(total_blocks) = expected_block_count(bytes.len() as u32) else { continue; };
                            let sha = sha256_32(&bytes);
                            let wire_room = transport.wire_room.read().unwrap_or_else(|e| e.into_inner()).clone();
                            let seed = *transport.local_ed25519_seed.read().unwrap_or_else(|e| e.into_inner());
                            let hdr = StreamSegmentHeader {
                                wire_room,
                                session_id,
                                epoch,
                                seg_idx,
                                byte_len: bytes.len() as u32,
                                duration_ms,
                                sha256: sha,
                            };
                            let sig = seed
                                .and_then(|s| sign_segment_header(&s, &hdr).ok())
                                .unwrap_or([0u8; 64]);
                            // Save in cache BEFORE feeding so NACK/PullRequest & sequential feeder work immediately.
                            seg_cache.insert(seg_idx, (epoch, duration_ms, sha, sig, bytes));
                            while seg_cache.len() > MAX_HOST_SEG_CACHE {
                                if let Some(first_key) = seg_cache.keys().next().copied() {
                                    seg_cache.remove(&first_key);
                                } else {
                                    break;
                                }
                            }
                            if let Some(&oldest) = seg_cache.keys().next() {
                                oldest_cached_seg.store(oldest, Ordering::Release);
                            }
                            if peer_next_seg.is_empty() && relay_next_seg.is_none() {
                                relay_next_seg = Some(seg_idx);
                                next_send_seg_atomic.store(seg_idx, Ordering::Release);
                            }
                            if let Ok(mut c) = counters.lock() {
                                c.total_unique_blocks = c.total_unique_blocks.saturating_add(total_blocks as u64);
                            }
                            // Demand-driven per-peer sequential feeder.
                            feed_next_seg_if_idle!();
                        }
                        HostP2pEvent::Eof { session_id, epoch, final_seg_idx } => {
                            let pkt = StreamPacket::StreamEof { session_id, epoch, final_seg_idx };
                            for peer in transport.list_direct_peers() {
                                let _ = transport.send_packet(&peer, &pkt).await;
                            }
                        }
                        HostP2pEvent::AudioInit { session_id, bytes } => {
                            audio_init_sent_to.clear();
                            let wire_room = transport.wire_room.read().unwrap_or_else(|e| e.into_inner()).clone();
                            let seed = *transport.local_ed25519_seed.read().unwrap_or_else(|e| e.into_inner());
                            let sig = seed
                                .and_then(|s| {
                                    sign_init_segment_for_track(
                                        &s,
                                        &wire_room,
                                        &session_id,
                                        STREAM_TRACK_AUDIO_ONLY,
                                        &bytes,
                                    )
                                    .ok()
                                })
                                .unwrap_or([0u8; 64]);
                            let total_chunks = bytes.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES) as u16;
                            let targets: Vec<String> = audio_only_requesters
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .iter()
                                .cloned()
                                .collect();
                            let shared_audio_bytes = Arc::new(bytes.clone());
                            let immediate_audio_end = (total_chunks as usize).min(INIT_CHUNK_BURST_FREE_COUNT);
                            let audio_epoch = active_epoch.load(Ordering::Acquire);
                            for peer in targets {
                                let mut completed = true;
                                for idx in 0..immediate_audio_end {
                                    if !is_cached_init_fresh(audio_epoch, active_epoch.load(Ordering::Acquire)) {
                                        completed = false;
                                        break;
                                    }
                                    let start = idx * STREAM_BLOCK_PAYLOAD_BYTES;
                                    let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(shared_audio_bytes.len());
                                    let pkt = StreamPacket::AudioInitChunk {
                                        session_id,
                                        total_len: shared_audio_bytes.len() as u32,
                                        chunk_idx: idx as u16,
                                        total_chunks,
                                        sig,
                                        data: shared_audio_bytes[start..end].to_vec(),
                                    };
                                    let _ = transport.send_packet(&peer, &pkt).await;
                                }
                                if completed {
                                    if (immediate_audio_end as u16) >= total_chunks {
                                        audio_init_sent_to.insert(peer);
                                    } else {
                                        let next_us = now_ms().saturating_mul(1_000).saturating_add(
                                            init_chunk_pacing_delay_us(immediate_audio_end, current_target_kbps),
                                        );
                                        let scheduled = pending_inits.schedule(PendingInitTransfer {
                                            target: InitTransferTarget::Direct(peer.clone()),
                                            kind: InitTransferKind::Audio,
                                            session_id,
                                            epoch: audio_epoch,
                                            total_len: shared_audio_bytes.len() as u32,
                                            total_chunks,
                                            sig,
                                            bytes: Arc::clone(&shared_audio_bytes),
                                            next_chunk: immediate_audio_end as u16,
                                            next_send_at_us: next_us,
                                        });
                                        if !scheduled {
                                            audio_init_sent_to.remove(&peer);
                                        }
                                    }
                                }
                            }
                            cached_audio_init = Some((session_id, bytes, sig));
                        }
                        HostP2pEvent::PrioritizeSeg { seg_idx: target_seg } => {
                            normal_queue.clear();
                            peer_next_seg.clear();
                            for p in transport.list_direct_peers() {
                                peer_next_seg.insert(p, target_seg);
                            }
                            relay_next_seg = Some(target_seg);
                            next_send_seg_atomic.store(target_seg, Ordering::Release);
                            feed_next_seg_if_idle!();
                        }
                        HostP2pEvent::TruncateUnsentFrom { epoch, from_seg } => {
                            if epoch == current_epoch {
                                normal_queue.retain_below_seg_except_peers(from_seg, &low_tier_peers);
                                recovery_queue.retain_below_seg_except_peers(from_seg, &low_tier_peers);
                                seg_cache.retain(|&k, _| k < from_seg);
                                highest_sent_block.retain(|(p, si), _| low_tier_peers.contains(p) || *si < from_seg);
                                last_block_recovery_ms.retain(|(p, si, _), _| low_tier_peers.contains(p) || *si < from_seg);
                                for (peer, cur) in peer_next_seg.iter_mut() {
                                    if low_tier_peers.contains(peer) {
                                        continue;
                                    }
                                    if *cur > from_seg {
                                        let slot = transport.assign_or_get_slot(peer);
                                        let already_has = sched
                                            .get_peer(slot)
                                            .is_some_and(|p| p.has_segment(from_seg));
                                        if !already_has {
                                            *cur = from_seg;
                                        }
                                    }
                                }
                                if let Some(&oldest) = seg_cache.keys().next() {
                                    oldest_cached_seg.store(oldest, Ordering::Release);
                                }
                            }
                        }
                        HostP2pEvent::LowTierSegment { session_id, epoch, seg_idx, duration_ms, bytes } => {
                            let latest_epoch = active_epoch.load(Ordering::Acquire);
                            if epoch < latest_epoch || epoch < current_epoch {
                                continue;
                            }
                            let sha = sha256_32(&bytes);
                            let wire_room = transport.wire_room.read().unwrap_or_else(|e| e.into_inner()).clone();
                            let seed = *transport.local_ed25519_seed.read().unwrap_or_else(|e| e.into_inner());
                            let hdr = StreamSegmentHeader {
                                wire_room,
                                session_id,
                                epoch,
                                seg_idx,
                                byte_len: bytes.len() as u32,
                                duration_ms,
                                sha256: sha,
                            };
                            let sig = seed
                                .and_then(|s| sign_segment_header(&s, &hdr).ok())
                                .unwrap_or([0u8; 64]);
                            low_tier_seg_cache.insert(seg_idx, (epoch, duration_ms, sha, sig, bytes));
                            while low_tier_seg_cache.len() > MAX_HOST_SEG_CACHE {
                                if let Some(first_key) = low_tier_seg_cache.keys().next().copied() {
                                    low_tier_seg_cache.remove(&first_key);
                                } else {
                                    break;
                                }
                            }
                            let lp_list: Vec<String> = low_tier_peers.iter().cloned().collect();
                            for lp in lp_list {
                                if !low_tier_switched_peers.contains(&lp) {
                                    let slot = transport.assign_or_get_slot(&lp);
                                    let already_has = sched
                                        .get_peer(slot)
                                        .is_some_and(|p| p.has_segment(seg_idx));
                                    if seg_forensics_enabled() {
                                        eprintln!(
                                            "[FORENSICS-H t={}ms] LOW-SEG-SWITCH peer={} seg={} already_has={} prev_cursor={:?}",
                                            now_ms(),
                                            lp,
                                            seg_idx,
                                            already_has,
                                            peer_next_seg.get(&lp),
                                        );
                                    }
                                    if !already_has {
                                        low_tier_switched_peers.insert(lp.clone());
                                        normal_queue.clear_peer(&lp);
                                        recovery_queue.clear_peer(&lp);
                                        highest_sent_block.retain(|(p, si), _| p != &lp || *si < seg_idx);
                                        last_block_recovery_ms.retain(|(p, si, _), _| p != &lp || *si < seg_idx);
                                        peer_next_seg.insert(lp.clone(), seg_idx);
                                        let notice = StreamPacket::QualityNotice {
                                            session_id: current_sid,
                                            target_kbps: DUAL_TIER_LOW_KBPS as u16,
                                            max_height: DUAL_TIER_LOW_HEIGHT as u16,
                                        };
                                        let _ = transport.send_packet(&lp, &notice).await;
                                        let _ = transport.send_packet(&lp, &notice).await;
                                    }
                                }
                                feed_peer_if_idle!(&lp);
                            }
                        }
                        HostP2pEvent::LowTierDisabled => {
                            let exiting_all: Vec<String> = low_tier_peers.iter().cloned().collect();
                            for prev_lp in &exiting_all {
                                if low_tier_switched_peers.contains(prev_lp) {
                                    normal_queue.clear_peer(prev_lp);
                                    recovery_queue.clear_peer(prev_lp);
                                    highest_sent_block.retain(|(p, _), _| p != prev_lp);
                                    last_block_recovery_ms.retain(|(p, _, _), _| p != prev_lp);
                                    if let Some(&oldest_s) = seg_cache.keys().next() {
                                        let newest_s = seg_cache.keys().next_back().copied().unwrap_or(oldest_s);
                                        let ph_s = viewer_status
                                            .get(prev_lp)
                                            .map(|v| v.playhead_seg)
                                            .unwrap_or(oldest_s)
                                            .clamp(oldest_s, newest_s);
                                        peer_next_seg.insert(prev_lp.clone(), ph_s);
                                    }
                                }
                            }
                            low_tier_seg_cache.clear();
                            low_tier_peers.clear();
                            low_tier_exit_healthy_since.clear();
                            low_tier_switched_peers.clear();
                            low_tier_requested = false;
                            low_tier_disabled_for_epoch = true;
                            dual_tier_active_atomic.store(false, Ordering::Release);
                            for prev_lp in &exiting_all {
                                feed_peer_if_idle!(prev_lp);
                            }
                        }
                        HostP2pEvent::AudioSegment { session_id, epoch, seg_idx, duration_ms, bytes } => {
                            let latest_epoch = active_epoch.load(Ordering::Acquire);
                            if epoch < latest_epoch {
                                continue;
                            }
                            let is_new_audio_epoch = epoch > current_audio_epoch;
                            if is_new_audio_epoch {
                                current_audio_epoch = epoch;
                                audio_seg_cache.clear();
                                last_recovery_served_ms.clear();
                                last_block_recovery_ms.clear();
                            }
                            let targets: Vec<String> = audio_only_requesters
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .iter()
                                .cloned()
                                .collect();
                            let Ok(total_blocks) = expected_block_count(bytes.len() as u32) else { continue; };
                            let sha = sha256_32(&bytes);
                            let wire_room = transport.wire_room.read().unwrap_or_else(|e| e.into_inner()).clone();
                            let seed = *transport.local_ed25519_seed.read().unwrap_or_else(|e| e.into_inner());
                            let hdr = StreamSegmentHeader {
                                wire_room,
                                session_id,
                                epoch,
                                seg_idx,
                                byte_len: bytes.len() as u32,
                                duration_ms,
                                sha256: sha,
                            };
                            let sig = seed
                                .and_then(|s| sign_segment_header_for_track(&s, &hdr, STREAM_TRACK_AUDIO_ONLY).ok())
                                .unwrap_or([0u8; 64]);
                            let meta = StreamPacket::AudioSegmentMeta {
                                session_id,
                                epoch,
                                seg_idx,
                                total_len: bytes.len() as u32,
                                duration_ms,
                                total_blocks,
                                sha256: sha,
                                sig,
                            };
                            // Cache audio segment BEFORE sending so NACKs recover immediately.
                            audio_seg_cache.insert(seg_idx, (epoch, duration_ms, sha, sig, bytes.clone()));
                            while audio_seg_cache.len() > 40 {
                                if let Some(first_key) = audio_seg_cache.keys().next().copied() {
                                    audio_seg_cache.remove(&first_key);
                                } else {
                                    break;
                                }
                            }
                            if targets.is_empty() {
                                continue;
                            }
                            for peer in &targets {
                                if let Some((sid, ref init_bytes, isig)) = cached_audio_init {
                                    let audio_target = InitTransferTarget::Direct(peer.clone());
                                    if sid == session_id
                                        && !audio_init_sent_to.contains(peer)
                                        && !pending_inits.has_active(
                                            &audio_target,
                                            InitTransferKind::Audio,
                                            &sid,
                                            active_epoch.load(Ordering::Acquire),
                                            init_bytes.len() as u32,
                                            &isig,
                                        )
                                    {
                                        let total_chunks = init_bytes.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES) as u16;
                                        for (idx, chunk) in init_bytes.chunks(STREAM_BLOCK_PAYLOAD_BYTES).enumerate() {
                                            let pkt = StreamPacket::AudioInitChunk {
                                                session_id: sid,
                                                total_len: init_bytes.len() as u32,
                                                chunk_idx: idx as u16,
                                                total_chunks,
                                                sig: isig,
                                                data: chunk.to_vec(),
                                            };
                                            let _ = transport.send_packet(peer, &pkt).await;
                                        }
                                        audio_init_sent_to.insert(peer.clone());
                                    }
                                }
                                let _ = transport.send_packet(peer, &meta).await;
                                if is_new_audio_epoch {
                                    let _ = transport.send_packet(peer, &meta).await;
                                }
                            }
                            for (bidx, chunk) in bytes.chunks(STREAM_BLOCK_PAYLOAD_BYTES).enumerate() {
                                if stop_flag.load(Ordering::Acquire)
                                    || epoch < active_epoch.load(Ordering::Acquire)
                                {
                                    break;
                                }
                                let pkt = StreamPacket::AudioBlock {
                                    session_id,
                                    epoch,
                                    seg_idx,
                                    block_idx: bidx as u16,
                                    total_blocks,
                                    data: chunk.to_vec(),
                                };
                                for peer in &targets {
                                    let _ = transport.send_packet(peer, &pkt).await;
                                }
                            }
                        }
                    }
                }
                maybe_in = in_rx.recv() => {
                    let Some((src, raw)) = maybe_in else { break; };
                    rx_total = rx_total.saturating_add(1);
                    let Some((peer_key, pkt)) = transport.open_from_addr(src, &raw) else {
                        open_fail_count = open_fail_count.saturating_add(1);
                        if open_fail_count <= 3 {
                            log_host(
                                &logger,
                                epilod_core::logging::LogLevel::Warn,
                                &format!(
                                    "open_from_addr failed #{open_fail_count} len={} src={src} rx_total={rx_total}",
                                    raw.len()
                                ),
                            );
                        }
                        continue;
                    };
                    if !first_rx_logged {
                        first_rx_logged = true;
                        log_host(
                            &logger,
                            epilod_core::logging::LogLevel::Info,
                            &format!("First inbound stream packet from {peer_key} via {src}"),
                        );
                    }
                    let now = now_ms();
                    drain_peer_caps_lifecycle!();
                    match pkt {
                        StreamPacket::RelayForward {
                            target_slot: 0,
                            origin_slot,
                            payload,
                        } => {
                            // 1-hop relayed control message from a CGNAT viewer (SwarmAdvert or Meta probe).
                            match StreamPacket::decode(&payload) {
                                Ok(StreamPacket::SwarmAdvert {
                                    session_id: psid,
                                    reachable_peers_mask,
                                    have_seg_base,
                                    have_seg_bitmap,
                                    upload_kbps,
                                    flags,
                                    ..
                                }) => {
                                    if psid == current_sid {
                                        if let Some(relayed_name) =
                                            transport.peer_for_slot(origin_slot)
                                        {
                                            sched.upsert_advert(
                                                origin_slot,
                                                &relayed_name,
                                                reachable_peers_mask,
                                                have_seg_base,
                                                have_seg_bitmap,
                                                upload_kbps,
                                                flags,
                                                now,
                                            );
                                            if (flags & epilod_core::p2p_stream::SWARM_FLAG_HAS_INIT)
                                                == 0
                                            {
                                                relay_init_sent_to.remove(&origin_slot);
                                            }
                                        }
                                    }
                                }
                                Ok(StreamPacket::NackBitmap {
                                    session_id: psid,
                                    epoch,
                                    seg_idx,
                                    start_block: 0,
                                    bitmap: 0x0001,
                                }) => {
                                    if psid == current_sid && epoch == current_epoch {
                                        let target_name = transport.peer_for_slot(origin_slot);
                                        if is_relay_route_av1_blocked(
                                            is_av1_active.load(Ordering::Acquire),
                                            &peer_key,
                                            target_name.as_deref(),
                                            &peer_caps,
                                            now_ms(),
                                            8_000,
                                        ) {
                                            continue;
                                        }
                                        if let Some(&(c_ep, duration_ms, sha, sig, ref data)) =
                                            seg_cache.get(&seg_idx)
                                        {
                                            if let Ok(total_blocks) =
                                                expected_block_count(data.len() as u32)
                                            {
                                                let meta = StreamPacket::SegmentMeta {
                                                    session_id: current_sid,
                                                    epoch: c_ep,
                                                    seg_idx,
                                                    total_len: data.len() as u32,
                                                    duration_ms,
                                                    total_blocks,
                                                    sha256: sha,
                                                    sig,
                                                };
                                                if let Ok(meta_bytes) = meta.encode() {
                                                    let rf = StreamPacket::RelayForward {
                                                        target_slot: origin_slot,
                                                        origin_slot: 0,
                                                        payload: meta_bytes,
                                                    };
                                                    let _ =
                                                        transport.send_packet(&peer_key, &rf).await;
                                                }
                                            }
                                        }
                                    }
                                }
                                Ok(StreamPacket::QualityRequest {
                                    session_id: psid,
                                    target_kbps,
                                    max_height,
                                }) if psid == current_sid => {
                                    if let Some(relayed_name) =
                                        transport.peer_for_slot(origin_slot)
                                    {
                                        match evaluate_viewer_quality_request(
                                            allow_viewer_quality_control.load(Ordering::Acquire),
                                            target_kbps,
                                            max_height,
                                        ) {
                                            ViewerQualityDecision::AskHostApproval {
                                                target_kbps: req_k,
                                                max_height: req_h,
                                            } => {
                                                let should_emit = match last_quality_prompt
                                                    .get(&relayed_name)
                                                {
                                                    Some(&(prev_ms, prev_k, prev_h))
                                                        if prev_k == req_k
                                                            && prev_h == req_h
                                                            && now.saturating_sub(prev_ms)
                                                                < 4_000 =>
                                                    {
                                                        false
                                                    }
                                                    _ => true,
                                                };
                                                if should_emit {
                                                    last_quality_prompt.insert(
                                                        relayed_name.clone(),
                                                        (now, req_k, req_h),
                                                    );
                                                    let _ = ctrl_req_tx.try_send(
                                                        HostControlReq::NotifyViewerQualityRequest {
                                                            requested_by: relayed_name,
                                                            target_kbps: req_k,
                                                            max_height: req_h,
                                                        },
                                                    );
                                                }
                                            }
                                            ViewerQualityDecision::ApplyNow => {
                                                if target_kbps == 0 || max_height == 0 {
                                                    viewer_quality_reqs.remove(&relayed_name);
                                                } else {
                                                    viewer_quality_reqs.insert(
                                                        relayed_name.clone(),
                                                        (
                                                            (target_kbps as u32).clamp(120, 2_500),
                                                            (max_height as u32).clamp(360, 1_080),
                                                        ),
                                                    );
                                                }
                                                let is_saver_now = *data_mode
                                                    .read()
                                                    .unwrap_or_else(|e| e.into_inner())
                                                    == SwarmDataMode::DataSaver;
                                                if let Some((eff_k, eff_h)) =
                                                    resolve_viewer_quality_target(
                                                        &viewer_quality_reqs,
                                                        is_saver_now,
                                                    )
                                                {
                                                    manual_quality_locked = true;
                                                    last_abr_change_ms = Some(now);
                                                    let host_ph = f64::from_bits(
                                                        host_playhead_bits.load(Ordering::Relaxed),
                                                    );
                                                    let _ = ctrl_req_tx.try_send(
                                                        HostControlReq::AdaptBitrate {
                                                            target_kbps: eff_k,
                                                            max_height: eff_h,
                                                            resume_secs: host_ph.max(0.0),
                                                            requested_by: Some(relayed_name),
                                                        },
                                                    );
                                                } else {
                                                    manual_quality_locked = false;
                                                }
                                            }
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                        StreamPacket::SwarmAdvert {
                            session_id: psid,
                            reachable_peers_mask,
                            have_seg_base,
                            have_seg_bitmap,
                            upload_kbps,
                            flags,
                            ..
                        } => {
                            if psid == current_sid {
                                let slot = transport.assign_or_get_slot(&peer_key);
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
                                if (flags & SWARM_FLAG_FEC_V1) != 0 {
                                    fec_capable_peers.insert(peer_key.clone());
                                } else {
                                    fec_capable_peers.remove(&peer_key);
                                }
                                // If viewer hasn't confirmed init.mp4 yet (e.g. UDP drop or late join),
                                // clear its sent marker and re-send the matching init chunks immediately.
                                if (flags & epilod_core::p2p_stream::SWARM_FLAG_HAS_INIT) == 0 {
                                    let wants_audio = audio_only_requesters
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner())
                                        .contains(&peer_key);
                                    if wants_audio {
                                        audio_init_sent_to.remove(&peer_key);
                                        if let Some((sid, ref init_bytes, isig)) = cached_audio_init {
                                            if sid == current_sid {
                                                let total_chunks = init_bytes
                                                    .len()
                                                    .div_ceil(STREAM_BLOCK_PAYLOAD_BYTES)
                                                    as u16;
                                                for (idx, chunk) in init_bytes
                                                    .chunks(STREAM_BLOCK_PAYLOAD_BYTES)
                                                    .enumerate()
                                                {
                                                    let pkt = StreamPacket::AudioInitChunk {
                                                        session_id: sid,
                                                        total_len: init_bytes.len() as u32,
                                                        chunk_idx: idx as u16,
                                                        total_chunks,
                                                        sig: isig,
                                                        data: chunk.to_vec(),
                                                    };
                                                    let _ = transport.send_packet(&peer_key, &pkt).await;
                                                }
                                                audio_init_sent_to.insert(peer_key.clone());
                                            }
                                        }
                                    } else if !is_peer_av1_blocked(
                                        is_av1_active.load(Ordering::Acquire),
                                        &peer_key,
                                        &peer_caps,
                                        now_ms(),
                                        8_000,
                                    ) {
                                        init_sent_to.remove(&peer_key);
                                        if let Some((&sid, init_ep, init_bytes, &isig)) =
                                            get_fresh_cached_init(
                                                &cached_init,
                                                &current_sid,
                                                active_epoch.load(Ordering::Acquire),
                                            )
                                        {
                                            {
                                                let total_chunks = init_bytes
                                                    .len()
                                                    .div_ceil(STREAM_BLOCK_PAYLOAD_BYTES)
                                                    as u16;
                                                let mut completed = true;
                                                for (idx, chunk) in init_bytes
                                                    .chunks(STREAM_BLOCK_PAYLOAD_BYTES)
                                                    .enumerate()
                                                {
                                                    if !is_cached_init_fresh(
                                                        init_ep,
                                                        active_epoch.load(Ordering::Acquire),
                                                    ) {
                                                        completed = false;
                                                        break;
                                                    }
                                                    let pkt = StreamPacket::InitChunk {
                                                        session_id: sid,
                                                        total_len: init_bytes.len() as u32,
                                                        chunk_idx: idx as u16,
                                                        total_chunks,
                                                        sig: isig,
                                                        data: chunk.to_vec(),
                                                    };
                                                    let _ = transport.send_packet(&peer_key, &pkt).await;
                                                }
                                                if completed {
                                                    init_sent_to.insert(peer_key.clone());
                                                }
                                            }
                                        }
                                    }
                                }
                                if have_seg_bitmap == 0
                                    && !seg_cache.is_empty()
                                    && !meta_seeded_to.contains(&peer_key)
                                    && !is_peer_av1_blocked(
                                        is_av1_active.load(Ordering::Acquire),
                                        &peer_key,
                                        &peer_caps,
                                        now_ms(),
                                        8_000,
                                    )
                                {
                                    let wants_audio = audio_only_requesters
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner())
                                        .contains(&peer_key);
                                    if !wants_audio {
                                        let seed_entry = seg_cache
                                            .get(&have_seg_base)
                                            .map(|v| (have_seg_base, v))
                                            .or_else(|| {
                                                seg_cache
                                                    .iter()
                                                    .next()
                                                    .map(|(&k, v)| (k, v))
                                            });
                                        if let Some((seed_idx, &(c_ep, duration_ms, sha, sig, ref data))) =
                                            seed_entry
                                        {
                                            if let Ok(total_blocks) =
                                                expected_block_count(data.len() as u32)
                                            {
                                                let meta = StreamPacket::SegmentMeta {
                                                    session_id: current_sid,
                                                    epoch: c_ep,
                                                    seg_idx: seed_idx,
                                                    total_len: data.len() as u32,
                                                    duration_ms,
                                                    total_blocks,
                                                    sha256: sha,
                                                    sig,
                                                };
                                                let _ = transport.send_packet(&peer_key, &meta).await;
                                                last_meta_sha_sent.insert((peer_key.clone(), c_ep, seed_idx), sha);
                                                meta_seeded_to.insert(peer_key.clone());
                                            }
                                            let video_mask_adv = compute_video_host_mask!(&transport.list_direct_peers());
                                            let in_healthy_swarm =
                                                video_mask_adv.count_ones() >= 2
                                                    && sched.has_healthy_mesh(
                                                        video_mask_adv,
                                                        now,
                                                    );
                                            if !in_healthy_swarm {
                                                let cur_p = peer_next_seg.get(&peer_key).copied();
                                                if cur_p.is_none_or(|ns| {
                                                    ns > seed_idx.saturating_add(2)
                                                }) {
                                                    normal_queue.clear_peer(&peer_key);
                                                    peer_next_seg.insert(peer_key.clone(), seed_idx);
                                                    sync_next_send_seg_atomic!();
                                                }
                                                feed_peer_if_idle!(&peer_key);
                                            } else {
                                                feed_next_seg_if_idle!();
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        StreamPacket::SwarmStatus {
                            session_id: psid,
                            epoch: st_epoch,
                            buffered_ahead_ms,
                            playhead_seg,
                            flags,
                        } => {
                            if psid != current_sid {
                                continue;
                            }
                            let is_buffering = (flags & SWARM_STATUS_FLAG_BUFFERING) != 0
                                || buffered_ahead_ms < 800;
                            let is_urgent_seek = (flags & SWARM_STATUS_FLAG_URGENT_SEEK) != 0;
                            let prev_last_urgent = viewer_status
                                .get(&peer_key)
                                .map(|v| v.last_urgent_seek_ms)
                                .unwrap_or(0);
                            let prev_starve = viewer_status
                                .get(&peer_key)
                                .and_then(|v| v.starving_since_ms);
                            let starving_since_ms = if is_buffering {
                                Some(prev_starve.unwrap_or(now))
                            } else {
                                None
                            };
                            let prev_seen_playable = viewer_status
                                .get(&peer_key)
                                .is_some_and(|v| v.has_seen_playable_buffer);
                            let has_seen_playable_buffer = update_has_seen_playable_buffer(
                                prev_seen_playable,
                                st_epoch,
                                current_epoch,
                                buffered_ahead_ms,
                            );
                            viewer_status.insert(
                                peer_key.clone(),
                                ViewerStatusEntry {
                                    buffered_ahead_ms,
                                    playhead_seg,
                                    buffering: is_buffering,
                                    updated_ms: now,
                                    starving_since_ms,
                                    last_urgent_seek_ms: prev_last_urgent,
                                    has_seen_playable_buffer,
                                },
                            );
                            let seg_dur = f64::from_bits(active_seg_dur_bits.load(Ordering::Relaxed))
                                .clamp(0.5, 10.0);
                            let min_seg = viewer_status
                                .values()
                                .filter(|v| now.saturating_sub(v.updated_ms) <= 6_000)
                                .map(|v| v.playhead_seg)
                                .min()
                                .unwrap_or(playhead_seg);
                            viewer_playhead_bits
                                .store(((min_seg as f64) * seg_dur).to_bits(), Ordering::Relaxed);
                            viewer_last_seen_ms.store(wall_now_ms(), Ordering::Relaxed);

                            // Epoch mismatch fast-heal: immediately resend current Init + opening SegmentMeta.
                            if st_epoch < current_epoch {
                                let is_audio_ep = audio_only_requesters
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .contains(&peer_key);
                                if is_audio_ep {
                                    continue;
                                }
                                if is_peer_av1_blocked(
                                    is_av1_active.load(Ordering::Acquire),
                                    &peer_key,
                                    &peer_caps,
                                    now_ms(),
                                    8_000,
                                ) {
                                    continue;
                                }
                                if let Some((&sid, init_ep, init_bytes, &isig)) =
                                    get_fresh_cached_init(
                                        &cached_init,
                                        &current_sid,
                                        active_epoch.load(Ordering::Acquire),
                                    )
                                {
                                    {
                                        let total_chunks = init_bytes
                                            .len()
                                            .div_ceil(STREAM_BLOCK_PAYLOAD_BYTES)
                                            as u16;
                                        let mut completed = true;
                                        for (idx, chunk) in init_bytes
                                            .chunks(STREAM_BLOCK_PAYLOAD_BYTES)
                                            .enumerate()
                                        {
                                            if !is_cached_init_fresh(
                                                init_ep,
                                                active_epoch.load(Ordering::Acquire),
                                            ) {
                                                completed = false;
                                                break;
                                            }
                                            let pkt = StreamPacket::InitChunk {
                                                session_id: sid,
                                                total_len: init_bytes.len() as u32,
                                                chunk_idx: idx as u16,
                                                total_chunks,
                                                sig: isig,
                                                data: chunk.to_vec(),
                                            };
                                            let _ = transport.send_packet(&peer_key, &pkt).await;
                                        }
                                        if completed {
                                            init_sent_to.insert(peer_key.clone());
                                        }
                                    }
                                }
                                let hint_seg = peer_next_seg
                                    .get(&peer_key)
                                    .copied()
                                    .and_then(|ns| seg_cache.get(&ns).map(|v| (ns, v)))
                                    .or_else(|| seg_cache.iter().next().map(|(&k, v)| (k, v)));
                                if let Some((sidx, &(c_ep, duration_ms, sha, sig, ref data))) =
                                    hint_seg
                                {
                                    if let Ok(total_blocks) =
                                        expected_block_count(data.len() as u32)
                                    {
                                        let meta = StreamPacket::SegmentMeta {
                                            session_id: current_sid,
                                            epoch: c_ep,
                                            seg_idx: sidx,
                                            total_len: data.len() as u32,
                                            duration_ms,
                                            total_blocks,
                                            sha256: sha,
                                            sig,
                                        };
                                        let _ = transport.send_packet(&peer_key, &meta).await;
                                        last_meta_sha_sent.insert((peer_key.clone(), c_ep, sidx), sha);
                                    }
                                }
                                continue;
                            }

                            // Per-peer isolated resync: a buffering slow viewer only rewinds its OWN
                            // cursor and queue; fast viewers are NEVER cleared or starved.
                            let video_mask_st = compute_video_host_mask!(&transport.list_direct_peers());
                            let in_healthy_swarm = video_mask_st.count_ones() >= 2
                                && sched.has_healthy_mesh(video_mask_st, now);
                            let peer_cur = peer_next_seg.get(&peer_key).copied();
                            let far_from_next = peer_cur.is_some_and(|ns| {
                                ns > playhead_seg.saturating_add(2)
                                    || playhead_seg > ns.saturating_add(2)
                            });
                            if is_urgent_seek {
                                let in_cache = seg_cache.contains_key(&playhead_seg);
                                if evaluate_urgent_seek_dispatch(
                                    now,
                                    prev_last_urgent,
                                    last_global_seek_req_ms,
                                    in_cache,
                                ) {
                                    pending_urgent_seek = None;
                                    if let Some(entry) = viewer_status.get_mut(&peer_key) {
                                        entry.last_urgent_seek_ms = now;
                                    }
                                    if in_cache {
                                        if !in_healthy_swarm {
                                            normal_queue.clear_peer(&peer_key);
                                            peer_next_seg.insert(peer_key.clone(), playhead_seg);
                                            sync_next_send_seg_atomic!();
                                            feed_peer_if_idle!(&peer_key);
                                        } else {
                                            if let Some(&(c_ep, duration_ms, sha, sig, ref data)) =
                                                seg_cache.get(&playhead_seg)
                                            {
                                                if !is_peer_av1_blocked(
                                                    is_av1_active.load(Ordering::Acquire),
                                                    &peer_key,
                                                    &peer_caps,
                                                    now_ms(),
                                                    8_000,
                                                ) {
                                                    if let Ok(total_blocks) =
                                                        expected_block_count(data.len() as u32)
                                                    {
                                                        let meta = StreamPacket::SegmentMeta {
                                                            session_id: current_sid,
                                                            epoch: c_ep,
                                                            seg_idx: playhead_seg,
                                                            total_len: data.len() as u32,
                                                            duration_ms,
                                                            total_blocks,
                                                            sha256: sha,
                                                            sig,
                                                        };
                                                        let _ = transport
                                                            .send_packet(&peer_key, &meta)
                                                            .await;
                                                    }
                                                }
                                            }
                                            feed_next_seg_if_idle!();
                                        }
                                    } else {
                                        let oldest_c =
                                            seg_cache.keys().next().copied().unwrap_or(0);
                                        let newest_c =
                                            seg_cache.keys().next_back().copied().unwrap_or(0);
                                        let out_of_cache = seg_cache.is_empty()
                                            || playhead_seg < oldest_c
                                            || playhead_seg > newest_c.saturating_add(3);
                                        if out_of_cache {
                                            last_global_seek_req_ms = now;
                                            let _ = ctrl_req_tx.try_send(
                                                HostControlReq::SeekToSecs(
                                                    (playhead_seg as f64) * seg_dur,
                                                ),
                                            );
                                        }
                                    }
                                } else {
                                    // Preserve latest rapid seek target instead of dropping it silently.
                                    pending_urgent_seek =
                                        Some((peer_key.clone(), playhead_seg, now));
                                }
                            } else if !in_healthy_swarm
                                && buffered_ahead_ms == 0
                                && is_buffering
                                && far_from_next
                                && !highest_sent_block.contains_key(&(peer_key.clone(), playhead_seg))
                            {
                                let in_cache = seg_cache.contains_key(&playhead_seg);
                                if in_cache
                                    && now.saturating_sub(prev_last_urgent)
                                        >= URGENT_CACHE_SEEK_COOLDOWN_MS
                                {
                                    if let Some(entry) = viewer_status.get_mut(&peer_key) {
                                        entry.last_urgent_seek_ms = now;
                                    }
                                    normal_queue.clear_peer(&peer_key);
                                    peer_next_seg.insert(peer_key.clone(), playhead_seg);
                                    sync_next_send_seg_atomic!();
                                    feed_peer_if_idle!(&peer_key);
                                }
                            } else if normal_queue.peer_is_empty(&peer_key) {
                                feed_next_seg_if_idle!();
                            }
                        }
                        StreamPacket::DelayPing { nonce, sender_tx_ms } => {
                            let _ = transport.send_packet(&peer_key, &StreamPacket::DelayPong {
                                nonce,
                                sender_tx_ms,
                                receiver_rx_ms: now as u32,
                            }).await;
                        }
                        StreamPacket::DelayPong { sender_tx_ms, .. } => {
                            let prev_unacked = unacked_pings.insert(peer_key.clone(), 0).unwrap_or(0);
                            let rtt = (now as u32).saturating_sub(sender_tx_ms) as f64;
                            coord.set_peer_ip_udp_overhead(
                                &peer_key,
                                now,
                                transport.peer_ip_udp_overhead_bytes(&peer_key),
                            );
                            let congested = coord.on_peer_rtt(&peer_key, now, rtt);
                            if prev_unacked >= 4 && !congested {
                                let floor_kbps = (current_target_kbps as f64 * 0.85).clamp(220.0, 500.0);
                                coord.on_peer_blackout_recovery(&peer_key, now, floor_kbps);
                            }
                            let slot = transport.assign_or_get_slot(&peer_key);
                            let prev_loss = sched.get_peer(slot).map(|p| p.loss_pct).unwrap_or(0.0);
                            let decayed_loss = if prev_loss < 0.25 { 0.0 } else { prev_loss * 0.75 };
                            sched.update_peer_metrics(slot, rtt, decayed_loss, now);
                        }
                        StreamPacket::QualityRequest {
                            session_id: psid,
                            target_kbps,
                            max_height,
                        } => {
                            if psid != current_sid {
                                continue;
                            }
                            match evaluate_viewer_quality_request(
                                allow_viewer_quality_control.load(Ordering::Acquire),
                                target_kbps,
                                max_height,
                            ) {
                                ViewerQualityDecision::AskHostApproval {
                                    target_kbps: req_k,
                                    max_height: req_h,
                                } => {
                                    let should_emit = match last_quality_prompt.get(&peer_key) {
                                        Some(&(prev_ms, prev_k, prev_h))
                                            if prev_k == req_k
                                                && prev_h == req_h
                                                && now.saturating_sub(prev_ms) < 4_000 =>
                                        {
                                            false
                                        }
                                        _ => true,
                                    };
                                    if should_emit {
                                        last_quality_prompt
                                            .insert(peer_key.clone(), (now, req_k, req_h));
                                        let _ = ctrl_req_tx.try_send(
                                            HostControlReq::NotifyViewerQualityRequest {
                                                requested_by: peer_key.clone(),
                                                target_kbps: req_k,
                                                max_height: req_h,
                                            },
                                        );
                                    }
                                }
                                ViewerQualityDecision::ApplyNow => {
                                    if target_kbps == 0 || max_height == 0 {
                                        viewer_quality_reqs.remove(&peer_key);
                                    } else {
                                        viewer_quality_reqs.insert(
                                            peer_key.clone(),
                                            (
                                                (target_kbps as u32).clamp(80, 3_800),
                                                (max_height as u32).clamp(240, 1_080),
                                            ),
                                        );
                                    }
                                    let is_saver_now = *data_mode
                                        .read()
                                        .unwrap_or_else(|e| e.into_inner())
                                        == SwarmDataMode::DataSaver;
                                    if let Some((eff_k, eff_h)) =
                                        resolve_viewer_quality_target(
                                            &viewer_quality_reqs,
                                            is_saver_now,
                                        )
                                    {
                                        manual_quality_locked = true;
                                        last_abr_change_ms = Some(now);
                                        let host_ph = f64::from_bits(
                                            host_playhead_bits.load(Ordering::Relaxed),
                                        );
                                        log_host(
                                            &logger,
                                            epilod_core::logging::LogLevel::Info,
                                            &format!(
                                                "QualityRequest from {peer_key}: effective {eff_k}k/{eff_h}p"
                                            ),
                                        );
                                        let _ = ctrl_req_tx.try_send(HostControlReq::AdaptBitrate {
                                            target_kbps: eff_k,
                                            max_height: eff_h,
                                            resume_secs: host_ph.max(0.0),
                                            requested_by: Some(peer_key.clone()),
                                        });
                                    } else {
                                        manual_quality_locked = false;
                                    }
                                }
                            }
                        }
                        StreamPacket::AudioOnlyRequest { session_id, enabled } => {
                            let sid_match = session_id == current_sid;
                            if !sid_match {
                                log_host(
                                    &logger,
                                    epilod_core::logging::LogLevel::Info,
                                    &format!(
                                        "AudioOnlyRequest sid_match=false enabled={enabled} peer={peer_key}"
                                    ),
                                );
                                continue;
                            }
                            let (was_empty, is_empty) = {
                                let mut set = audio_only_requesters
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner());
                                let was_empty = set.is_empty();
                                if enabled {
                                    set.insert(peer_key.clone());
                                } else {
                                    set.remove(&peer_key);
                                    audio_init_sent_to.remove(&peer_key);
                                    init_sent_to.remove(&peer_key);
                                }
                                (was_empty, set.is_empty())
                            };
                            let send_res = if was_empty && !is_empty {
                                Some(ctrl_req_tx.try_send(HostControlReq::SetAudioBranch(true)))
                            } else if !was_empty && is_empty {
                                Some(ctrl_req_tx.try_send(HostControlReq::SetAudioBranch(false)))
                            } else {
                                None
                            };
                            log_host(
                                &logger,
                                epilod_core::logging::LogLevel::Info,
                                &format!(
                                    "AudioOnlyRequest sid_match=true enabled={enabled} peer={peer_key} was_empty={was_empty} is_empty={is_empty} send_res={send_res:?}"
                                ),
                            );
                        }
                        StreamPacket::UploadProbe { probe_id, payload_len, .. } => {
                            let _ = transport.send_packet(&peer_key, &StreamPacket::UploadProbeAck {
                                probe_id,
                                received_pkts: 1,
                                received_bytes: payload_len as u32,
                                elapsed_ms: 1,
                                min_rtt_ms: 20,
                                max_rtt_ms: 40,
                            }).await;
                        }
                        StreamPacket::PeerCaps {
                            session_id: psid,
                            caps_version,
                            cap_bits,
                            state_bits,
                        } => {
                            if psid != current_sid
                                || caps_version != epilod_core::p2p_stream::PEER_CAPS_VERSION_V1
                                || peer_key.is_empty()
                            {
                                continue;
                            }
                            // Only viewer-allowed state bits are accepted from viewers (never HOST_STAR_UNICAST).
                            let sanitized_state =
                                state_bits & epilod_core::p2p_stream::STATE_VIEWER_AUDIO_ONLY;
                            peer_caps.upsert(&peer_key, cap_bits, sanitized_state, now);
                            let seed_opt = *transport
                                .local_ed25519_seed
                                .read()
                                .unwrap_or_else(|e| e.into_inner());
                            let wire_room_now = transport
                                .wire_room
                                .read()
                                .unwrap_or_else(|e| e.into_inner())
                                .clone();
                            let signed_sig = seed_opt.and_then(|seed| {
                                epilod_core::p2p_stream::sign_peer_caps_relay(
                                    &seed,
                                    &wire_room_now,
                                    &current_sid,
                                    epilod_core::p2p_stream::PEER_CAPS_ORIGIN_VIEWER,
                                    &peer_key,
                                    caps_version,
                                    cap_bits,
                                    sanitized_state,
                                )
                                .ok()
                            });
                            let relay_pkt = StreamPacket::PeerCapsRelay {
                                session_id: current_sid,
                                origin_role: epilod_core::p2p_stream::PEER_CAPS_ORIGIN_VIEWER,
                                origin_peer: peer_key.clone(),
                                caps_version,
                                cap_bits,
                                state_bits: sanitized_state,
                                host_sig: signed_sig.unwrap_or([0u8; 64]),
                            };
                            for other in transport.list_direct_peers() {
                                if other != peer_key {
                                    let _ = transport.send_packet(&other, &relay_pkt).await;
                                }
                            }
                            if signed_sig.is_some() && !relay_routes.is_empty() {
                                if let Ok(payload) = relay_pkt.encode() {
                                    for (helper_name, target_slot) in &relay_routes {
                                        if transport
                                            .peer_for_slot(*target_slot)
                                            .as_deref()
                                            == Some(peer_key.as_str())
                                        {
                                            continue;
                                        }
                                        let rf = StreamPacket::RelayForward {
                                            target_slot: *target_slot,
                                            origin_slot: 0,
                                            payload: payload.clone(),
                                        };
                                        let _ = transport.send_packet(helper_name, &rf).await;
                                    }
                                }
                            }
                        }
                        StreamPacket::PullRequest { session_id, epoch, seg_idx, blocks } => {
                            if session_id != current_sid { continue; }
                            let is_audio_pull = audio_only_requesters
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .contains(&peer_key);
                            if is_audio_pull {
                                continue;
                            }
                            let rec_key = (peer_key.clone(), epoch, seg_idx);
                            if last_recovery_served_ms
                                .get(&rec_key)
                                .copied()
                                .is_some_and(|prev| now.saturating_sub(prev) < RECOVERY_SEG_DEDUP_MS)
                            {
                                continue;
                            }
                            let pull_entry = if low_tier_peers.contains(&peer_key) {
                                low_tier_seg_cache
                                    .get(&seg_idx)
                                    .or_else(|| seg_cache.get(&seg_idx))
                            } else {
                                seg_cache.get(&seg_idx)
                            };
                            if let Some((c_ep, duration_ms, sha, sig, data)) = pull_entry {
                                if *c_ep != epoch { continue; }
                                last_recovery_served_ms.insert(rec_key, now);
                                let first_req_block = blocks.iter().copied().min().unwrap_or(0);
                                let req_blocks = blocks.len();
                                let sent_w = blocks_sent_peer_window.get(&peer_key).copied().unwrap_or(0);
                                let rec_w = recovery_sent_peer_window.get(&peer_key).copied().unwrap_or(0);
                                let high_loss = sent_w >= 12 && (rec_w as f64) / ((sent_w + 1) as f64) >= 0.14;
                                let is_real_loss = blocks.len() > 1
                                    && highest_sent_block
                                        .get(&(peer_key.clone(), seg_idx))
                                        .is_some_and(|&hs| first_req_block <= hs);
                                if is_real_loss
                                    && (req_blocks >= 6 || high_loss)
                                    && last_loss_backoff_ms
                                        .get(&peer_key)
                                        .copied()
                                        .is_none_or(|prev| {
                                            now.saturating_sub(prev) >= LOSS_BACKOFF_COOLDOWN_MS
                                        })
                                {
                                    last_loss_backoff_ms.insert(peer_key.clone(), now);
                                    coord.on_peer_loss(&peer_key, now);
                                }
                                let total_blocks = data.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES) as u16;
                                // Always re-send SegmentMeta if block 0 is requested OR if the cached
                                // segment's SHA changed since we last sent SegmentMeta to this peer
                                // (prevents permanent total_blocks mismatch after ABR / Dual-Tier splice).
                                let meta_sha_changed = last_meta_sha_sent
                                    .get(&(peer_key.clone(), *c_ep, seg_idx))
                                    .copied()
                                    != Some(*sha);
                                if is_peer_av1_blocked(
                                    is_av1_active.load(Ordering::Acquire),
                                    &peer_key,
                                    &peer_caps,
                                    now_ms(),
                                    8_000,
                                ) {
                                    continue;
                                }
                                if blocks.contains(&0) || meta_sha_changed {
                                    let meta = StreamPacket::SegmentMeta {
                                        session_id,
                                        epoch: *c_ep,
                                        seg_idx,
                                        total_len: data.len() as u32,
                                        duration_ms: *duration_ms,
                                        total_blocks,
                                        sha256: *sha,
                                        sig: *sig,
                                    };
                                    let _ = transport.send_packet(&peer_key, &meta).await;
                                    last_meta_sha_sent.insert((peer_key.clone(), *c_ep, seg_idx), *sha);
                                }
                                let block_cooldown_ms =
                                    (coord.peer_rtt_ms(&peer_key) * 1.4).clamp(240.0, 900.0) as u64;
                                let mut enqueued_in_req = 0usize;
                                for b in blocks {
                                    if enqueued_in_req >= MAX_RECOVERY_BLOCKS_PER_REQ
                                        || stop_flag.load(Ordering::Acquire)
                                        || epoch < active_epoch.load(Ordering::Acquire)
                                    {
                                        break;
                                    }
                                    if recovery_queue.contains_block(&peer_key, epoch, seg_idx, b) {
                                        continue;
                                    }
                                    let bkey = (peer_key.clone(), seg_idx, b);
                                    if last_block_recovery_ms
                                        .get(&bkey)
                                        .copied()
                                        .is_some_and(|t| now.saturating_sub(t) < block_cooldown_ms)
                                    {
                                        continue;
                                    }
                                    let start = (b as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
                                    if start >= data.len() { continue; }
                                    let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(data.len());
                                    last_block_recovery_ms.insert(bkey, now);
                                    recovery_queue.push_back(QueuedHostBlock {
                                        peer: peer_key.clone(),
                                        epoch,
                                        approx_bytes: epilod_core::p2p_stream::wire_bytes_block(
                                            end - start,
                                            transport.peer_ip_udp_overhead_bytes(&peer_key),
                                        ),
                                        pkt: StreamPacket::Block {
                                            session_id,
                                            epoch,
                                            seg_idx,
                                            block_idx: b,
                                            total_blocks,
                                            data: data[start..end].to_vec(),
                                        },
                                    }, Some(MAX_QUEUED_RECOVERY_BLOCKS));
                                    enqueued_in_req += 1;
                                }
                            }
                        }
                        StreamPacket::NackBitmap { session_id, epoch, seg_idx, start_block, bitmap } => {
                            if session_id != current_sid { continue; }
                            let rec_key = (peer_key.clone(), epoch, seg_idx);
                            if last_recovery_served_ms
                                .get(&rec_key)
                                .copied()
                                .is_some_and(|prev| now.saturating_sub(prev) < RECOVERY_SEG_DEDUP_MS)
                            {
                                continue;
                            }
                            let is_audio_peer = audio_only_requesters
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .contains(&peer_key);
                            if is_audio_peer {
                                if let Some((c_ep, duration_ms, sha, sig, data)) = audio_seg_cache.get(&seg_idx) {
                                    if *c_ep != epoch { continue; }
                                    last_recovery_served_ms.insert(rec_key, now);
                                    if last_loss_backoff_ms
                                        .get(&peer_key)
                                        .copied()
                                        .is_none_or(|prev| now.saturating_sub(prev) >= LOSS_BACKOFF_COOLDOWN_MS)
                                    {
                                        last_loss_backoff_ms.insert(peer_key.clone(), now);
                                        coord.on_peer_loss(&peer_key, now);
                                    }
                                    let total_blocks = data.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES) as u16;
                                    if start_block == 0 {
                                        let meta = StreamPacket::AudioSegmentMeta {
                                            session_id,
                                            epoch: *c_ep,
                                            seg_idx,
                                            total_len: data.len() as u32,
                                            duration_ms: *duration_ms,
                                            total_blocks,
                                            sha256: *sha,
                                            sig: *sig,
                                        };
                                        let _ = transport.send_packet(&peer_key, &meta).await;
                                    }
                                    let block_cooldown_ms =
                                        (coord.peer_rtt_ms(&peer_key) * 1.4).clamp(240.0, 900.0) as u64;
                                    let mut enqueued_in_req = 0usize;
                                    for i in 0..64u16 {
                                        if (bitmap & (1u64 << i)) == 0 { continue; }
                                        if enqueued_in_req >= MAX_RECOVERY_BLOCKS_PER_REQ
                                            || stop_flag.load(Ordering::Acquire)
                                            || epoch < active_epoch.load(Ordering::Acquire)
                                        {
                                            break;
                                        }
                                        let b = start_block.saturating_add(i);
                                        if recovery_queue.contains_block(&peer_key, epoch, seg_idx, b) {
                                            continue;
                                        }
                                        let bkey = (peer_key.clone(), seg_idx, b);
                                        if last_block_recovery_ms
                                            .get(&bkey)
                                            .copied()
                                            .is_some_and(|t| now.saturating_sub(t) < block_cooldown_ms)
                                        {
                                            continue;
                                        }
                                        let start = (b as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
                                        if start >= data.len() { break; }
                                        let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(data.len());
                                        last_block_recovery_ms.insert(bkey, now);
                                        recovery_queue.push_back(QueuedHostBlock {
                                            peer: peer_key.clone(),
                                            epoch,
                                            approx_bytes:
                                                epilod_core::p2p_stream::wire_bytes_audio_block(
                                                    end - start,
                                                    transport.peer_ip_udp_overhead_bytes(&peer_key),
                                                ),
                                            pkt: StreamPacket::AudioBlock {
                                                session_id,
                                                epoch,
                                                seg_idx,
                                                block_idx: b,
                                                total_blocks,
                                                data: data[start..end].to_vec(),
                                            },
                                        }, Some(MAX_QUEUED_RECOVERY_BLOCKS));
                                        enqueued_in_req += 1;
                                    }
                                }
                            } else if let Some((c_ep, duration_ms, sha, sig, data)) = if low_tier_peers.contains(&peer_key) {
                                low_tier_seg_cache
                                    .get(&seg_idx)
                                    .or_else(|| seg_cache.get(&seg_idx))
                            } else {
                                seg_cache.get(&seg_idx)
                            } {
                                if *c_ep != epoch { continue; }
                                if seg_forensics_enabled() && seg_idx <= 3 {
                                    let tier = if low_tier_peers.contains(&peer_key) && low_tier_seg_cache.contains_key(&seg_idx) { "low" } else { "main" };
                                    eprintln!(
                                        "[FORENSICS-H t={}ms] NACK peer={} seg={} ep={} start={} ones={} tier={} bytes={} rate={:.0}k",
                                        now,
                                        peer_key,
                                        seg_idx,
                                        c_ep,
                                        start_block,
                                        bitmap.count_ones(),
                                        tier,
                                        data.len(),
                                        coord.peer_rate_kbps(&peer_key).unwrap_or(-1.0),
                                    );
                                }
                                last_recovery_served_ms.insert(rec_key, now);
                                let is_single_probe = start_block == 0 && bitmap == 1;
                                let req_blocks = bitmap.count_ones() as usize;
                                let sent_w = blocks_sent_peer_window.get(&peer_key).copied().unwrap_or(0);
                                let rec_w = recovery_sent_peer_window.get(&peer_key).copied().unwrap_or(0);
                                let high_loss = sent_w >= 12 && (rec_w as f64) / ((sent_w + 1) as f64) >= 0.14;
                                let already_sent_seg = highest_sent_block
                                    .get(&(peer_key.clone(), seg_idx))
                                    .copied();
                                let is_real_loss = already_sent_seg.is_some_and(|hs| {
                                    is_single_probe || start_block <= hs
                                });
                                if is_real_loss
                                    && (req_blocks >= 6 || high_loss || (is_single_probe && already_sent_seg.is_some()))
                                    && last_loss_backoff_ms
                                        .get(&peer_key)
                                        .copied()
                                        .is_none_or(|prev| {
                                            now.saturating_sub(prev) >= LOSS_BACKOFF_COOLDOWN_MS
                                        })
                                {
                                    last_loss_backoff_ms.insert(peer_key.clone(), now);
                                    coord.on_peer_loss(&peer_key, now);
                                }
                                let total_blocks = data.len().div_ceil(STREAM_BLOCK_PAYLOAD_BYTES) as u16;
                                let meta_sha_changed = last_meta_sha_sent
                                    .get(&(peer_key.clone(), *c_ep, seg_idx))
                                    .copied()
                                    != Some(*sha);
                                if is_peer_av1_blocked(
                                    is_av1_active.load(Ordering::Acquire),
                                    &peer_key,
                                    &peer_caps,
                                    now_ms(),
                                    8_000,
                                ) {
                                    continue;
                                }
                                if start_block == 0 || meta_sha_changed {
                                    let meta = StreamPacket::SegmentMeta {
                                        session_id,
                                        epoch: *c_ep,
                                        seg_idx,
                                        total_len: data.len() as u32,
                                        duration_ms: *duration_ms,
                                        total_blocks,
                                        sha256: *sha,
                                        sig: *sig,
                                    };
                                    let _ = transport.send_packet(&peer_key, &meta).await;
                                    last_meta_sha_sent.insert((peer_key.clone(), *c_ep, seg_idx), *sha);
                                }
                                let block_cooldown_ms =
                                    (coord.peer_rtt_ms(&peer_key) * 1.4).clamp(240.0, 900.0) as u64;
                                let mut enqueued_in_req = 0usize;
                                for i in 0..64u16 {
                                    if (bitmap & (1u64 << i)) == 0 { continue; }
                                    if enqueued_in_req >= MAX_RECOVERY_BLOCKS_PER_REQ
                                        || stop_flag.load(Ordering::Acquire)
                                        || epoch < active_epoch.load(Ordering::Acquire)
                                    {
                                        break;
                                    }
                                    let b = start_block.saturating_add(i);
                                    if recovery_queue.contains_block(&peer_key, epoch, seg_idx, b) {
                                        continue;
                                    }
                                    let bkey = (peer_key.clone(), seg_idx, b);
                                    if last_block_recovery_ms
                                        .get(&bkey)
                                        .copied()
                                        .is_some_and(|t| now.saturating_sub(t) < block_cooldown_ms)
                                    {
                                        continue;
                                    }
                                    let start = (b as usize) * STREAM_BLOCK_PAYLOAD_BYTES;
                                    if start >= data.len() { break; }
                                    let end = (start + STREAM_BLOCK_PAYLOAD_BYTES).min(data.len());
                                    last_block_recovery_ms.insert(bkey, now);
                                    recovery_queue.push_back(QueuedHostBlock {
                                        peer: peer_key.clone(),
                                        epoch,
                                        approx_bytes: epilod_core::p2p_stream::wire_bytes_block(
                                            end - start,
                                            transport.peer_ip_udp_overhead_bytes(&peer_key),
                                        ),
                                        pkt: StreamPacket::Block {
                                            session_id,
                                            epoch,
                                            seg_idx,
                                            block_idx: b,
                                            total_blocks,
                                            data: data[start..end].to_vec(),
                                        },
                                    }, Some(MAX_QUEUED_RECOVERY_BLOCKS));
                                    enqueued_in_req += 1;
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        transport.clear_inbound_tx();
    });
    (evt_tx, handle)
}

impl StreamHostController {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            transport: std::sync::RwLock::new(None),
            p2p_tx: Mutex::new(None),
            p2p_task: Mutex::new(None),
            audio_watch_task: Mutex::new(None),
            ctrl_req_tx: std::sync::Mutex::new(None),
            audio_only_requesters: Arc::new(
                std::sync::Mutex::new(std::collections::HashSet::new()),
            ),
            is_var_gop_remux: Arc::new(AtomicBool::new(false)),
            is_av1_active: Arc::new(AtomicBool::new(false)),
            av1_fallback_state: Arc::new(AtomicU8::new(AV1_FB_IDLE)),
            av1_session_gen: Arc::new(AtomicU64::new(0)),
            audio_only_branch_enabled: Arc::new(AtomicBool::new(false)),
            prewarm: Mutex::new(None),
            counters: Arc::new(std::sync::Mutex::new(HostSwarmCounters::default())),
            data_mode: Arc::new(std::sync::RwLock::new(
                epilod_core::p2p_stream::SwarmDataMode::Balanced,
            )),
            room_paused: Arc::new(AtomicBool::new(false)),
            playhead_bits: Arc::new(AtomicU64::new(0.0f64.to_bits())),
            viewer_playhead_bits: Arc::new(AtomicU64::new(f64::NAN.to_bits())),
            viewer_last_seen_ms: Arc::new(AtomicU64::new(0)),
            viewer_needs_buffer_hold: Arc::new(AtomicBool::new(false)),
            active_seg_dur_bits: Arc::new(AtomicU64::new(3.003f64.to_bits())),
            active_epoch: Arc::new(AtomicU32::new(1)),
            oldest_cached_seg: Arc::new(AtomicU32::new(0)),
            next_send_seg_atomic: Arc::new(AtomicU32::new(0)),
            max_abr_ceiling_kbps: Arc::new(AtomicU32::new(3_800)),
            active_max_height: Arc::new(AtomicU32::new(720)),
            quality_priority: Arc::new(AtomicBool::new(false)),
            allow_viewer_quality_control: Arc::new(AtomicBool::new(false)),
            dual_tier_active: Arc::new(AtomicBool::new(false)),
            has_active_session: Arc::new(AtomicBool::new(false)),
            seek_req_gen: Arc::new(AtomicU64::new(0)),
            last_speed_milli: Arc::new(AtomicU64::new(0)),
            app_handle: std::sync::RwLock::new(None),
            logger: std::sync::RwLock::new(None),
        }
    }

    pub fn attach_logger(&self, logger: Arc<std::sync::Mutex<epilod_core::logging::RingLogger>>) {
        *self.logger.write().unwrap_or_else(|e| e.into_inner()) = Some(logger);
    }

    pub fn set_playhead_secs(&self, secs: f64) {
        if secs.is_finite() && secs >= 0.0 {
            self.playhead_bits.store(secs.to_bits(), Ordering::Relaxed);
        }
    }

    pub fn playhead_secs(&self) -> f64 {
        f64::from_bits(self.playhead_bits.load(Ordering::Relaxed))
    }

    pub async fn prewarm_next_episode(
        &self,
        ffmpeg_exe: PathBuf,
        file_path: PathBuf,
        target_kbps: u32,
    ) -> StreamPrewarmDto {
        let _ = probe_encoders_cached(&ffmpeg_exe).await;
        let media = probe_media_file(&ffmpeg_exe, &file_path).await;
        let grid = compute_transcode_grid(media.fps_num, media.fps_den);
        let (mode_str, remux_keyframes, remux_durations) =
            if (!media.has_video && media.has_audio) || (target_kbps <= 112 && media.has_audio) {
                ("audio_only", None, None)
            } else if can_smart_remux(&file_path, &media, target_kbps) {
                match extract_remux_keyframes(&file_path) {
                    Ok(kfs) if !kfs.is_empty() => {
                        let durs = keyframes_to_seg_durations(&kfs, media.duration_secs);
                        if are_remux_durations_p2p_safe(&durs, grid.seg_duration_secs)
                            || are_remux_durations_var_gop_safe(&durs)
                        {
                            ("remux", Some(kfs), Some(durs))
                        } else {
                            ("transcode", None, None)
                        }
                    }
                    _ => ("transcode", None, None),
                }
            } else {
                ("transcode", None, None)
            };
        let dto = StreamPrewarmDto {
            file_path: file_path.to_string_lossy().into_owned(),
            mode: mode_str.to_string(),
            duration_secs: media.duration_secs,
            has_hdr: media.is_hdr10 || media.is_hlg || media.is_dovi_p5,
        };
        *self.prewarm.lock().await = Some(PrewarmedEpisode {
            file_path,
            target_kbps,
            media,
            remux_keyframes,
            remux_durations,
            probed_at: std::time::Instant::now(),
        });
        dto
    }

    pub async fn set_audio_only_branch(
        &self,
        enabled: bool,
        viewer: Option<Arc<StreamViewerController>>,
    ) -> Result<bool, String> {
        let lg = self
            .logger
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        log_host(
            &lg,
            epilod_core::logging::LogLevel::Info,
            &format!("set_audio_only_branch enter enabled={enabled}"),
        );
        self.audio_only_branch_enabled
            .store(enabled, Ordering::Release);
        let mut guard = self.inner.lock().await;
        let Some(session) = guard.as_mut() else {
            log_host(
                &lg,
                epilod_core::logging::LogLevel::Info,
                "set_audio_only_branch early return: no_session",
            );
            return Ok(enabled);
        };
        if matches!(session.mode, HostEncodeMode::AudioOnly) || !session.media.has_audio {
            log_host(
                &lg,
                epilod_core::logging::LogLevel::Info,
                "set_audio_only_branch early return: mode_or_no_audio",
            );
            return Ok(false);
        }
        if session.audio_branch_active == enabled {
            log_host(
                &lg,
                epilod_core::logging::LogLevel::Info,
                "set_audio_only_branch early return: already_active",
            );
            return Ok(enabled);
        }
        let target_secs = if let Some(ref v) = viewer {
            v.playhead_secs().await
        } else {
            self.playhead_secs()
        };
        Self::kill_child_and_pump(session).await;
        Self::kill_low_tier(session).await;
        session.low_tier_failed = false;
        self.dual_tier_active.store(false, Ordering::Release);
        let (seg_idx, aligned_secs) = if let Some(ref kfs) = session.remux_keyframes {
            snap_seek_to_keyframe(kfs, target_secs)
        } else {
            align_seek_to_grid(target_secs, session.grid.seg_duration_secs)
        };
        let next_epoch = session.epoch.wrapping_add(1).max(1);
        session.epoch = next_epoch;
        session.last_abr_handoff_seg = 0;
        self.active_epoch
            .store(next_epoch as u32, Ordering::Release);
        session.epoch_start_secs = aligned_secs;
        session.epoch_started_at_ms = wall_now_ms();
        session.next_seg_idx.store(seg_idx, Ordering::Release);
        session
            .encoded_frontier_bits
            .store(aligned_secs.to_bits(), Ordering::Relaxed);
        session.audio_branch_active = enabled;
        session.stop_flag = Arc::new(AtomicBool::new(false));
        log_host(
            &lg,
            epilod_core::logging::LogLevel::Info,
            &format!(
                "set_audio_only_branch epoch bump next_epoch={next_epoch} aligned_secs={aligned_secs:.3} seg_idx={seg_idx}"
            ),
        );
        if let Some(ref v) = viewer {
            v.begin_new_epoch(&session.session_id, next_epoch, seg_idx)
                .await;
        }
        Self::spawn_epoch_locked(
            session,
            aligned_secs,
            seg_idx,
            viewer,
            Arc::clone(&self.playhead_bits),
            Arc::clone(&self.viewer_playhead_bits),
            Arc::clone(&self.viewer_last_seen_ms),
            Arc::clone(&self.last_speed_milli),
            Arc::clone(&self.room_paused),
            Arc::clone(&self.data_mode),
            self.p2p_tx.lock().await.clone(),
            true,
            enabled,
            true,
            None,
            lg.clone(),
        )?;
        Ok(enabled)
    }

    pub fn set_data_mode(&self, mode: epilod_core::p2p_stream::SwarmDataMode) {
        *self.data_mode.write().unwrap_or_else(|e| e.into_inner()) = mode;
    }

    pub fn set_app_handle(&self, app: tauri::AppHandle) {
        *self.app_handle.write().unwrap_or_else(|e| e.into_inner()) = Some(app);
    }

    pub fn set_quality_priority(&self, enabled: bool) {
        self.quality_priority.store(enabled, Ordering::Release);
    }

    pub fn set_allow_viewer_quality_control(&self, enabled: bool) {
        self.allow_viewer_quality_control
            .store(enabled, Ordering::Release);
    }

    pub fn emit_viewer_quality_request(
        &self,
        requested_by: &str,
        target_kbps: u32,
        max_height: u32,
    ) {
        use tauri::Emitter;
        if let Some(app) = self
            .app_handle
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            let _ = app.emit(
                "stream://quality-request",
                serde_json::json!({
                    "requestedBy": requested_by,
                    "targetKbps": target_kbps,
                    "maxHeight": max_height,
                }),
            );
        }
    }

    pub async fn set_low_tier_branch(&self, enable: bool, start_seg: u32) {
        let lg = self
            .logger
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if !enable {
            let mut guard = self.inner.lock().await;
            if let Some(session) = guard.as_mut() {
                Self::kill_low_tier(session).await;
            }
            self.dual_tier_active.store(false, Ordering::Release);
            return;
        }
        let p2p_tx = self.p2p_tx.lock().await.clone();
        let mut guard = self.inner.lock().await;
        let Some(session) = guard.as_mut() else {
            return;
        };
        if session.low_tier_active {
            return;
        }
        if !matches!(session.mode, HostEncodeMode::Transcode)
            || session.low_tier_failed
            || session.audio_branch_active
        {
            self.dual_tier_active.store(false, Ordering::Release);
            if let Some(ref tx) = p2p_tx {
                let _ = tx.try_send(HostP2pEvent::LowTierDisabled);
            }
            return;
        }
        let aligned_start_secs = (start_seg as f64) * session.grid.seg_duration_secs;
        let past_eof = session
            .media
            .duration_secs
            .is_some_and(|d| aligned_start_secs >= (d - 0.5).max(0.0));
        if past_eof {
            self.dual_tier_active.store(false, Ordering::Release);
            if let Some(ref tx) = p2p_tx {
                let _ = tx.try_send(HostP2pEvent::LowTierDisabled);
            }
            return;
        }
        let effective_encoder = session
            .fallback_encoder
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .unwrap_or(session.encoder);
        let effective_d3d11va = !session.d3d11va_disabled.load(Ordering::Acquire);
        let hdr_stage = session.hdr_fallback_stage.load(Ordering::Acquire);
        let mut effective_media = session.media.clone();
        if hdr_stage >= 2 {
            effective_media.is_hdr10 = false;
            effective_media.is_hlg = false;
            effective_media.is_dovi_p5 = false;
        }
        // Secondary Dual-Tier branch uses lightweight Compat tier so the GPU easily runs both.
        let spec = FfmpegCommandSpec {
            input_path: session.file_path.clone(),
            mode: HostEncodeMode::Transcode,
            encoder: effective_encoder,
            use_d3d11va_decode: effective_d3d11va,
            vulkan_libplacebo: session.vulkan_libplacebo && hdr_stage < 1,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: DUAL_TIER_LOW_KBPS,
            max_width: 426,
            max_height: DUAL_TIER_LOW_HEIGHT,
            aligned_start_secs,
            grid: session.grid,
            audio_ff_index: session.audio_ff_index,
            audio_only_tee_port: None,
            media: effective_media,
        };
        let args = build_ffmpeg_args(&spec);
        let mut cmd = Command::new(&session.ffmpeg_exe);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
        let Ok(mut child) = cmd.spawn() else {
            session.low_tier_failed = true;
            self.dual_tier_active.store(false, Ordering::Release);
            if let Some(ref tx) = p2p_tx {
                let _ = tx.try_send(HostP2pEvent::LowTierDisabled);
            }
            return;
        };
        #[cfg(windows)]
        if let Some(pid) = child.id() {
            crate::job_object::assign_pid_to_kill_job(pid);
        }
        let Some(mut stdout) = child.stdout.take() else {
            let _ = child.kill().await;
            let _ = child.wait().await;
            session.low_tier_failed = true;
            self.dual_tier_active.store(false, Ordering::Release);
            if let Some(ref tx) = p2p_tx {
                let _ = tx.try_send(HostP2pEvent::LowTierDisabled);
            }
            return;
        };
        let stop_flag = Arc::new(AtomicBool::new(false));
        let child_slot = Arc::new(Mutex::new(Some(child)));
        session.low_tier_stop_flag = Arc::clone(&stop_flag);
        session.low_tier_child = Arc::clone(&child_slot);
        session.low_tier_active = true;
        self.dual_tier_active.store(true, Ordering::Release);

        let sid_b = decode_session_id_16(&session.session_id);
        let epoch = session.epoch as u32;
        let seg_dur = session.grid.seg_duration_secs;
        let expected_dur = session.media.duration_secs;
        let dual_flag = Arc::clone(&self.dual_tier_active);
        let host_ph_bits = Arc::clone(&self.playhead_bits);
        let viewer_ph_bits = Arc::clone(&self.viewer_playhead_bits);
        let viewer_seen_ms = Arc::clone(&self.viewer_last_seen_ms);
        let paused_flag = Arc::clone(&self.room_paused);
        let dm_lock = Arc::clone(&self.data_mode);
        let lg_task = lg.clone();

        log_host(
            &lg,
            epilod_core::logging::LogLevel::Info,
            &format!(
                "Dual-Tier Simulcast started (epoch={epoch}, start_seg={start_seg}, low={}k/{}p)",
                DUAL_TIER_LOW_KBPS, DUAL_TIER_LOW_HEIGHT
            ),
        );

        let task = tokio::spawn(async move {
            let mut splitter = Fmp4StreamSplitter::new();
            let mut timescales: Vec<(u32, u32)> = Vec::new();
            let mut buf = vec![0u8; 16 * 1024];
            let mut seg_idx = start_seg;
            let mut encoded_secs = 0.0f64;
            loop {
                if stop_flag.load(Ordering::Acquire) {
                    break;
                }
                let host_ph = f64::from_bits(host_ph_bits.load(Ordering::Relaxed));
                let last_seen = viewer_seen_ms.load(Ordering::Relaxed);
                let viewer_ph = f64::from_bits(viewer_ph_bits.load(Ordering::Relaxed));
                let playhead = if last_seen > 0
                    && wall_now_ms().saturating_sub(last_seen) <= 10_000
                    && viewer_ph.is_finite()
                    && viewer_ph >= aligned_start_secs - 5.0
                {
                    host_ph.min(viewer_ph)
                } else {
                    host_ph
                };
                let is_paused = paused_flag.load(Ordering::Relaxed);
                let is_saver = *dm_lock.read().unwrap_or_else(|e| e.into_inner())
                    == epilod_core::p2p_stream::SwarmDataMode::DataSaver;
                let (soft_ahead_secs, max_ahead_secs) =
                    compute_lookahead_limits(is_paused, is_saver);
                let ahead_secs =
                    compute_encoded_ahead_secs(aligned_start_secs, encoded_secs, playhead);
                if ahead_secs >= max_ahead_secs {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    continue;
                }
                if ahead_secs >= soft_ahead_secs {
                    tokio::time::sleep(Duration::from_millis(60)).await;
                }
                let n = match stdout.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                let Ok(chunks) = splitter.push(&buf[..n]) else {
                    break;
                };
                for chunk in chunks {
                    match chunk {
                        Fmp4Chunk::Init(init_bytes) => {
                            if let Ok(ts) = parse_init_track_timescales(&init_bytes) {
                                timescales = ts;
                            }
                        }
                        Fmp4Chunk::Segment(mut seg_bytes) => {
                            if !timescales.is_empty() && aligned_start_secs > 0.001 {
                                let _ = shift_moof_tfdt_in_place(
                                    &mut seg_bytes,
                                    &timescales,
                                    aligned_start_secs,
                                );
                            }
                            if let Some(ref tx) = p2p_tx {
                                send_p2p_evt(
                                    tx,
                                    &stop_flag,
                                    HostP2pEvent::LowTierSegment {
                                        session_id: sid_b,
                                        epoch,
                                        seg_idx,
                                        duration_ms: (seg_dur * 1000.0).round() as u32,
                                        bytes: seg_bytes,
                                    },
                                )
                                .await;
                            }
                            seg_idx = seg_idx.saturating_add(1);
                            encoded_secs += seg_dur;
                        }
                    }
                }
            }
            let exit_ok = if let Some(mut c) = child_slot.lock().await.take() {
                if stop_flag.load(Ordering::Acquire) {
                    let _ = c.kill().await;
                    let _ = c.wait().await;
                    return;
                }
                c.wait().await.map(|s| s.success()).unwrap_or(false)
            } else {
                false
            };
            let near_end = expected_dur
                .map(|d| aligned_start_secs + encoded_secs >= (d - 6.0).max(0.0))
                .unwrap_or(exit_ok && encoded_secs > 0.0);
            if !near_end && !stop_flag.load(Ordering::Acquire) {
                log_host(
                    &lg_task,
                    epilod_core::logging::LogLevel::Warn,
                    &format!(
                        "Dual-Tier Simulcast exited early (encoded={encoded_secs:.1}s); falling back to single-tier ABR"
                    ),
                );
                dual_flag.store(false, Ordering::Release);
                if let Some(ref tx) = p2p_tx {
                    let _ = tx.try_send(HostP2pEvent::LowTierDisabled);
                }
            }
        });
        session.low_tier_task = Some(task);
    }

    pub fn viewer_needs_buffer_hold(&self) -> bool {
        self.viewer_needs_buffer_hold.load(Ordering::Acquire)
    }

    pub fn active_seg_duration_secs(&self) -> f64 {
        f64::from_bits(self.active_seg_dur_bits.load(Ordering::Relaxed)).clamp(0.5, 10.0)
    }

    pub async fn set_data_mode_and_adapt(&self, mode: epilod_core::p2p_stream::SwarmDataMode) {
        self.set_data_mode(mode);
        if mode == epilod_core::p2p_stream::SwarmDataMode::DataSaver {
            let needs_drop = {
                let guard = self.inner.lock().await;
                guard.as_ref().and_then(|s| {
                    let target = epilod_core::p2p_stream::DATA_SAVER_TARGET_RUNG;
                    if s.target_kbps > target.target_kbps
                        && !matches!(s.mode, HostEncodeMode::AudioOnly)
                    {
                        Some((target.target_kbps, target.max_height, self.playhead_secs()))
                    } else {
                        None
                    }
                })
            };
            if let Some((kbps, height, resume)) = needs_drop {
                let _ = self
                    .adapt_bitrate_in_place(kbps, height, resume, None)
                    .await;
            }
        }
    }

    /// Seamless host-initiated quality change when already streaming video.
    /// Returns `Ok(true)` if handled in-place without restarting the room stream session,
    /// or `Ok(false)` when caller should fall back to `stream_host_start(replace=true)`.
    pub async fn set_manual_quality(
        &self,
        target_kbps: u32,
        max_height: u32,
    ) -> Result<bool, String> {
        if target_kbps <= 112 {
            return Ok(false);
        }
        let can_adapt = {
            let guard = self.inner.lock().await;
            guard
                .as_ref()
                .is_some_and(|s| !matches!(s.mode, HostEncodeMode::AudioOnly))
        };
        if !can_adapt {
            return Ok(false);
        }
        let resume = self.playhead_secs().max(0.0);
        self.adapt_bitrate_in_place_with_actor(target_kbps, max_height, resume, None, None)
            .await?;
        if let Some(ref tx) = *self.p2p_tx.lock().await {
            let _ = tx.try_send(HostP2pEvent::ManualQualityLock);
        }
        Ok(true)
    }

    pub async fn adapt_bitrate_in_place(
        &self,
        new_kbps: u32,
        new_height: u32,
        resume_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
    ) -> Result<(), String> {
        self.adapt_bitrate_in_place_with_actor(new_kbps, new_height, resume_secs, viewer, None)
            .await
    }

    pub async fn adapt_bitrate_in_place_with_actor(
        &self,
        new_kbps: u32,
        new_height: u32,
        resume_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
        requested_by: Option<String>,
    ) -> Result<(), String> {
        let safe_kbps = new_kbps.clamp(70, 8_000);
        let safe_h = new_height.clamp(240, 1_080);
        let safe_w = (((safe_h as f64) * 16.0 / 9.0).round() as u32) & !1;
        let lg = self
            .logger
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let (
            old_kbps,
            old_h,
            was_transcode,
            audio_branch_active,
            remux_handoff_secs,
            needs_libx265_fallback,
        ) = {
            let mut guard = self.inner.lock().await;
            let Some(session) = guard.as_mut() else {
                return Ok(());
            };
            if matches!(session.mode, HostEncodeMode::AudioOnly) {
                return Ok(());
            }
            // Allow same-bitrate/same-height calls on `SmartRemux` so the O7-B
            // legacy/unknown-peer fallback (`SmartRemux -> Transcode`) is never short-circuited.
            if !matches!(session.mode, HostEncodeMode::SmartRemux)
                && session.target_kbps == safe_kbps
                && session.max_height == safe_h
            {
                return Ok(());
            }
            let old_kbps = session.target_kbps;
            let old_h = session.max_height;
            let was_transcode = matches!(session.mode, HostEncodeMode::Transcode);
            let audio_branch_active = session.audio_branch_active;
            let effective_enc = session
                .fallback_encoder
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .unwrap_or(session.encoder);
            let needs_libx265_fallback =
                should_fallback_libx265_on_bitrate(effective_enc, detect_logical_cpus(), safe_kbps);
            let handoff_seg_for_remux = self.next_send_seg_atomic.load(Ordering::Acquire);
            let remux_handoff_secs = if matches!(session.mode, HostEncodeMode::SmartRemux) {
                compute_remux_handoff_secs(
                    handoff_seg_for_remux,
                    session.remux_keyframes.as_deref(),
                    session.remux_durations.as_deref(),
                )
            } else {
                None
            };
            session.target_kbps = safe_kbps;
            session.max_height = safe_h;
            session.max_width = safe_w;
            self.active_max_height.store(safe_h, Ordering::Relaxed);
            if matches!(session.mode, HostEncodeMode::SmartRemux) {
                session.mode = HostEncodeMode::Transcode;
                session.remux_keyframes = None;
                session.remux_durations = None;
                self.active_seg_dur_bits.store(
                    session.grid.seg_duration_secs.clamp(0.5, 10.0).to_bits(),
                    Ordering::Relaxed,
                );
            }
            (
                old_kbps,
                old_h,
                was_transcode,
                audio_branch_active,
                remux_handoff_secs,
                needs_libx265_fallback,
            )
        };
        let resume_secs = if !was_transcode {
            remux_handoff_secs.unwrap_or(resume_secs)
        } else {
            resume_secs
        };
        log_host(
            &lg,
            epilod_core::logging::LogLevel::Info,
            &format!(
                "ABR adapted stream: {old_kbps}k/{old_h}p -> {safe_kbps}k/{safe_h}p at {resume_secs:.1}s"
            ),
        );
        if let Some(ref tx) = *self.p2p_tx.lock().await {
            let _ = tx.try_send(HostP2pEvent::UpdateTargetKbps(safe_kbps));
        }
        if needs_libx265_fallback {
            log_host(
                &lg,
                epilod_core::logging::LogLevel::Info,
                &format!(
                    "ABR target {safe_kbps}k exceeds Libx265 eligibility; transitioning to Libx264 in a new epoch"
                ),
            );
            let _ = self.fallback_libx265_to_libx264(resume_secs, viewer).await;
            return Ok(());
        }

        let mut seamless_done = false;
        if was_transcode && !audio_branch_active {
            let mut guard = self.inner.lock().await;
            if let Some(session) = guard.as_mut() {
                let is_downgrade = safe_kbps < old_kbps;
                let pre_encoded = session.next_seg_idx.load(Ordering::Acquire);
                let pre_unsent = self.next_send_seg_atomic.load(Ordering::Acquire);
                let pre_handoff = compute_abr_handoff_seg(
                    pre_encoded,
                    pre_unsent,
                    session.last_abr_handoff_seg,
                    is_downgrade,
                );
                let pre_handoff_secs = (pre_handoff as f64) * session.grid.seg_duration_secs;
                let pre_past_eof = session
                    .media
                    .duration_secs
                    .is_some_and(|d| pre_handoff_secs >= (d - 0.5).max(0.0));
                if pre_handoff > 0 && pre_past_eof {
                    // All remaining segments up to EOF are already queued/encoded in this epoch;
                    // never wipe active viewers with a full seek_internal epoch-2 reload.
                    log_host(
                        &lg,
                        epilod_core::logging::LogLevel::Info,
                        &format!(
                            "ABR skipped restart near EOF (handoff_seg={pre_handoff}, handoff_secs={pre_handoff_secs:.2}s)"
                        ),
                    );
                    seamless_done = true;
                } else {
                    let abr_t0 = std::time::Instant::now();
                    if abr_forensics_enabled() {
                        eprintln!(
                            "[ABR-H wall={}ms] ABR-START {old_kbps}k/{old_h}p->{safe_kbps}k/{safe_h}p pre_encoded={pre_encoded} pre_unsent={pre_unsent} pre_handoff={pre_handoff}",
                            abr_wall_ms(),
                        );
                    }
                    Self::kill_child_and_pump(session).await;
                    let kill_ms = abr_t0.elapsed().as_millis();
                    let encoded_next = session.next_seg_idx.load(Ordering::Acquire);
                    let unsent_next = self.next_send_seg_atomic.load(Ordering::Acquire);
                    let handoff_seg = compute_abr_handoff_seg(
                        encoded_next,
                        unsent_next,
                        session.last_abr_handoff_seg,
                        is_downgrade,
                    );
                    let handoff_secs = (handoff_seg as f64) * session.grid.seg_duration_secs;
                    let past_eof = session
                        .media
                        .duration_secs
                        .is_some_and(|d| handoff_secs >= (d - 0.5).max(0.0));
                    if handoff_seg > 0 && past_eof {
                        log_host(
                            &lg,
                            epilod_core::logging::LogLevel::Info,
                            &format!(
                                "ABR skipped restart near EOF (handoff_seg={handoff_seg}, handoff_secs={handoff_secs:.2}s)"
                            ),
                        );
                        seamless_done = true;
                    } else if handoff_seg > 0 && handoff_secs <= resume_secs.max(0.0) + 135.0 {
                        let p2p_tx_opt = self.p2p_tx.lock().await.clone();
                        if let Some(ref tx) = p2p_tx_opt {
                            let _ = tx
                                .send(HostP2pEvent::TruncateUnsentFrom {
                                    epoch: session.epoch as u32,
                                    from_seg: handoff_seg,
                                })
                                .await;
                        }
                        session.next_seg_idx.store(handoff_seg, Ordering::Release);
                        session.last_abr_handoff_seg = handoff_seg;
                        session.stop_flag = Arc::new(AtomicBool::new(false));
                        let ep = session.epoch;
                        Self::spawn_epoch_locked(
                            session,
                            handoff_secs,
                            handoff_seg,
                            viewer.clone(),
                            Arc::clone(&self.playhead_bits),
                            Arc::clone(&self.viewer_playhead_bits),
                            Arc::clone(&self.viewer_last_seen_ms),
                            Arc::clone(&self.last_speed_milli),
                            Arc::clone(&self.room_paused),
                            Arc::clone(&self.data_mode),
                            p2p_tx_opt,
                            true,
                            false,
                            false,
                            Some(handoff_seg),
                            lg.clone(),
                        )?;
                        if abr_forensics_enabled() {
                            eprintln!(
                                "[ABR-H wall={}ms] ABR-SPAWN-DONE handoff_seg={handoff_seg} handoff_secs={handoff_secs:.2}s kill_ms={kill_ms} total_ms={}",
                                abr_wall_ms(),
                                abr_t0.elapsed().as_millis(),
                            );
                        }
                        log_host(
                            &lg,
                            epilod_core::logging::LogLevel::Info,
                            &format!(
                                "ABR seamless continuation (same epoch={ep}, handoff_seg={handoff_seg}, handoff_secs={handoff_secs:.2}s)"
                            ),
                        );
                        seamless_done = true;
                    }
                }
            }
        }
        if !seamless_done {
            self.seek_internal(resume_secs.max(0.0), viewer).await?;
        }

        let sid_for_notice = {
            let guard = self.inner.lock().await;
            guard.as_ref().map(|s| decode_session_id_16(&s.session_id))
        };
        if let (Some(sid_b), Some(ref tx)) = (sid_for_notice, &*self.p2p_tx.lock().await) {
            let _ = tx.try_send(HostP2pEvent::BroadcastQuality {
                session_id: sid_b,
                target_kbps: safe_kbps.min(u16::MAX as u32) as u16,
                max_height: safe_h.min(u16::MAX as u32) as u16,
            });
        }

        let app_opt = self
            .app_handle
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(app) = app_opt {
            use tauri::Emitter;
            let _ = app.emit(
                "stream://bitrate-adapted",
                serde_json::json!({
                    "bitrateKbps": safe_kbps,
                    "maxHeight": safe_h,
                    "requestedBy": requested_by,
                }),
            );
        }
        Ok(())
    }

    pub fn set_room_paused(&self, paused: bool) {
        self.room_paused.store(paused, Ordering::Relaxed);
    }

    pub fn swarm_stats_snapshot(&self) -> StreamSwarmStatsDto {
        let c = self.counters.lock().unwrap_or_else(|e| e.into_inner());
        let mult = if c.total_unique_blocks > 0 {
            ((c.host_blocks_sent as f64) / (c.total_unique_blocks as f64) * 100.0).round() / 100.0
        } else {
            1.0
        };
        let est_kbps = self
            .transport
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map(|t| t.local_upload_kbps() as u32)
            .unwrap_or(0);
        let dm = *self.data_mode.read().unwrap_or_else(|e| e.into_inner());
        let (epoch, epoch_start_secs) = self
            .inner
            .try_lock()
            .ok()
            .and_then(|g| g.as_ref().map(|s| (s.epoch, s.epoch_start_secs)))
            .unwrap_or((0, 0.0));
        StreamSwarmStatsDto {
            role: "host".to_string(),
            active_mirrors: c.active_mirrors,
            relayed_peers: c.relayed_peers,
            direct_peers: c.direct_peers,
            upload_multiplier: mult,
            est_upload_kbps: est_kbps,
            data_mode: dm.as_wire().to_string(),
            buffered_ahead_ms: 0,
            epoch,
            epoch_start_secs,
            better_host_peer: c.better_host_peer.clone(),
            better_host_upload_kbps: c.better_host_upload_kbps,
            dual_tier_active: self.dual_tier_active.load(Ordering::Relaxed),
            quality_priority: self.quality_priority.load(Ordering::Relaxed),
        }
    }

    pub async fn probe_upload(&self, data_saver: bool) -> StreamUploadProbeDto {
        use epilod_core::p2p_stream::{
            recommend_profile_from_probe, StreamPacket, UPLOAD_PROBE_DURATION_MS,
        };
        let maybe_transport = self
            .transport
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let Some(t) = maybe_transport else {
            let rec =
                recommend_profile_from_probe(140_000, UPLOAD_PROBE_DURATION_MS as u32, data_saver);
            let rung = if data_saver {
                epilod_core::p2p_stream::DATA_SAVER_TARGET_RUNG
            } else {
                epilod_core::p2p_stream::AUTO_CONSERVATIVE_START_RUNG
            };
            return StreamUploadProbeDto {
                measured_kbps: rec.measured_kbps,
                recommended_kbps: rec.target_kbps.min(rung.target_kbps),
                recommended_height: rec.max_height.min(rung.max_height),
                direct_peer_used: false,
            };
        };
        let peers = t.list_direct_peers();
        let Some(peer) = peers.first().cloned() else {
            let est = t.local_upload_kbps().max(300) as u32;
            let bytes = ((est as u64) * UPLOAD_PROBE_DURATION_MS / 8) as u32;
            let rec =
                recommend_profile_from_probe(bytes, UPLOAD_PROBE_DURATION_MS as u32, data_saver);
            let rung = if data_saver {
                epilod_core::p2p_stream::DATA_SAVER_TARGET_RUNG
            } else {
                epilod_core::p2p_stream::AUTO_CONSERVATIVE_START_RUNG
            };
            return StreamUploadProbeDto {
                measured_kbps: rec.measured_kbps,
                recommended_kbps: rec.target_kbps.min(rung.target_kbps),
                recommended_height: rec.max_height.min(rung.max_height),
                direct_peer_used: false,
            };
        };

        // Pre-flight multi-packet 1.5s probe when no active stream pump owns inbound_tx.
        let can_own_rx = self.p2p_task.lock().await.is_none();
        if can_own_rx {
            static PROBE_NONCE_COUNTER: std::sync::atomic::AtomicU64 =
                std::sync::atomic::AtomicU64::new(1);
            let (rx_tx, mut rx) = tokio::sync::mpsc::channel::<(std::net::SocketAddr, Vec<u8>)>(64);
            t.set_inbound_tx(rx_tx);
            let now_nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let probe_seq = PROBE_NONCE_COUNTER.fetch_add(1, Ordering::Relaxed);
            let mut seed_buf = Vec::with_capacity(32 + peer.len());
            seed_buf.extend_from_slice(&now_nanos.to_be_bytes());
            seed_buf.extend_from_slice(&probe_seq.to_be_bytes());
            seed_buf.extend_from_slice(peer.as_bytes());
            let probe_seed = epilod_core::p2p_stream::sha256_bytes(&seed_buf);
            let total_pkts: u16 = 32;
            let mut tracker = match epilod_core::p2p_stream::UploadProbeTracker::new(
                peer.clone(),
                probe_seed,
                total_pkts,
            ) {
                Ok(tr) => tr,
                Err(_) => {
                    t.clear_inbound_tx();
                    return StreamUploadProbeDto {
                        measured_kbps: 0,
                        recommended_kbps: epilod_core::p2p_stream::AUTO_CONSERVATIVE_START_RUNG
                            .target_kbps,
                        recommended_height: epilod_core::p2p_stream::AUTO_CONSERVATIVE_START_RUNG
                            .max_height,
                        direct_peer_used: false,
                    };
                }
            };
            let t0 = std::time::Instant::now();
            for seq in 0..total_pkts {
                let Ok(pkt_probe_id) = tracker.register_sent(seq, 1_100) else {
                    break;
                };
                let pkt = StreamPacket::UploadProbe {
                    probe_id: pkt_probe_id,
                    seq,
                    total_pkts,
                    payload_len: 1_100,
                    padding: vec![0u8; 1_100],
                };
                let _ = t.send_packet(&peer, &pkt).await;
                if (seq + 1) % 8 == 0 && seq + 1 < total_pkts {
                    tokio::time::sleep(Duration::from_millis(15)).await;
                }
            }
            let deadline = tokio::time::Instant::now() + Duration::from_millis(900);
            while tracker.sent_pkts() > 0 && !tracker.is_complete() {
                let now = tokio::time::Instant::now();
                if now >= deadline {
                    break;
                }
                let remain = deadline - now;
                match tokio::time::timeout(remain, rx.recv()).await {
                    Ok(Some((src, raw))) => {
                        if let Some((
                            ack_peer,
                            StreamPacket::UploadProbeAck {
                                probe_id: rid,
                                received_pkts,
                                received_bytes,
                                ..
                            },
                        )) = t.open_from_addr(src, &raw)
                        {
                            let _ =
                                tracker.record_ack(&ack_peer, rid, received_pkts, received_bytes);
                        }
                    }
                    _ => break,
                }
            }
            t.clear_inbound_tx();
            if tracker.acked_bytes() > 0 {
                let elapsed = epilod_core::p2p_stream::UploadProbeTracker::effective_elapsed_ms(
                    t0.elapsed().as_millis() as u64,
                    50,
                );
                let rec = recommend_profile_from_probe(tracker.acked_bytes(), elapsed, data_saver);
                t.set_measured_upload_kbps(rec.measured_kbps);
                return StreamUploadProbeDto {
                    measured_kbps: rec.measured_kbps,
                    recommended_kbps: rec.target_kbps,
                    recommended_height: rec.max_height,
                    direct_peer_used: true,
                };
            }
        }

        let est = t.local_upload_kbps().max(400) as u32;
        let bytes = ((est as u64) * UPLOAD_PROBE_DURATION_MS / 8) as u32;
        let rec = recommend_profile_from_probe(bytes, UPLOAD_PROBE_DURATION_MS as u32, data_saver);
        let (rec_kbps, rec_h) = if data_saver {
            let saver = epilod_core::p2p_stream::DATA_SAVER_TARGET_RUNG;
            (rec.target_kbps.min(saver.target_kbps), saver.max_height)
        } else {
            let start = epilod_core::p2p_stream::AUTO_CONSERVATIVE_START_RUNG;
            (
                rec.target_kbps.min(start.target_kbps),
                rec.max_height.min(start.max_height),
            )
        };
        StreamUploadProbeDto {
            measured_kbps: rec.measured_kbps,
            recommended_kbps: rec_kbps,
            recommended_height: rec_h,
            direct_peer_used: false,
        }
    }

    pub fn attach_transport(&self, transport: Arc<crate::p2p::StreamTransportHandle>) {
        *self.transport.write().unwrap_or_else(|e| e.into_inner()) = Some(transport);
    }

    pub fn set_voice_active(&self, active: bool) {
        if let Some(ref tr) = *self.transport.read().unwrap_or_else(|e| e.into_inner()) {
            tr.set_voice_active(active);
        }
    }

    pub async fn active_session_id(&self) -> Option<String> {
        self.inner
            .lock()
            .await
            .as_ref()
            .map(|s| s.session_id.clone())
    }

    /// Returns the exact keyframe-snapped `(start_seg_idx, aligned_start_secs)` for an active
    /// `SmartRemux` session so remote late-joining Viewers never guess their starting segment
    /// index from uniform `seg_duration_ms`. Returns `None` for non-remux or invalid sessions.
    pub async fn active_aligned_start(&self) -> Option<(u32, f64)> {
        let guard = self.inner.lock().await;
        let s = guard.as_ref()?;
        if !matches!(s.mode, HostEncodeMode::SmartRemux) {
            return None;
        }
        let kfs = s.remux_keyframes.as_deref()?;
        if kfs.is_empty() || !s.epoch_start_secs.is_finite() || s.epoch_start_secs < 0.0 {
            return None;
        }
        let (idx, snapped) = snap_seek_to_keyframe(kfs, s.epoch_start_secs);
        if snapped.is_finite() && snapped >= 0.0 {
            Some((idx, snapped))
        } else {
            None
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_p2p_stream(
        self: &Arc<Self>,
        ffmpeg_exe: PathBuf,
        file_path: PathBuf,
        target_kbps: u32,
        max_height: u32,
        audio_ff_index: Option<u32>,
        start_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
    ) -> Result<(String, String, Option<f64>, u32, bool, u16, u16, String), String> {
        self.start_p2p_stream_inner(
            ffmpeg_exe,
            file_path,
            target_kbps,
            max_height,
            audio_ff_index,
            start_secs,
            viewer,
            None,
        )
        .await
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn start_p2p_stream_with_sid_notify(
        self: &Arc<Self>,
        ffmpeg_exe: PathBuf,
        file_path: PathBuf,
        target_kbps: u32,
        max_height: u32,
        audio_ff_index: Option<u32>,
        start_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
        sid_tx: tokio::sync::oneshot::Sender<String>,
    ) -> Result<(String, String, Option<f64>, u32, bool, u16, u16, String), String> {
        self.start_p2p_stream_inner(
            ffmpeg_exe,
            file_path,
            target_kbps,
            max_height,
            audio_ff_index,
            start_secs,
            viewer,
            Some(sid_tx),
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn start_p2p_stream_inner(
        self: &Arc<Self>,
        ffmpeg_exe: PathBuf,
        file_path: PathBuf,
        target_kbps: u32,
        max_height: u32,
        audio_ff_index: Option<u32>,
        start_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
        sid_tx: Option<tokio::sync::oneshot::Sender<String>>,
    ) -> Result<(String, String, Option<f64>, u32, bool, u16, u16, String), String> {
        self.stop().await;
        if let Ok(mut set) = self.audio_only_requesters.lock() {
            set.clear();
        }
        self.audio_only_branch_enabled
            .store(false, Ordering::Release);
        self.dual_tier_active.store(false, Ordering::Release);
        self.oldest_cached_seg.store(0, Ordering::Release);
        self.next_send_seg_atomic.store(0, Ordering::Release);
        self.viewer_playhead_bits
            .store(f64::NAN.to_bits(), Ordering::Relaxed);
        self.viewer_last_seen_ms.store(0, Ordering::Relaxed);
        self.viewer_needs_buffer_hold
            .store(false, Ordering::Release);
        let p2p_stop = Arc::new(AtomicBool::new(false));
        let maybe_transport = self
            .transport
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let known_upload_kbps = maybe_transport
            .as_ref()
            .map(|t| t.measured_upload_kbps())
            .unwrap_or(0);
        let is_saver_start = *self.data_mode.read().unwrap_or_else(|e| e.into_inner())
            == epilod_core::p2p_stream::SwarmDataMode::DataSaver;
        let (target_kbps, max_height) = resolve_upload_aware_start_rung(
            target_kbps,
            max_height,
            known_upload_kbps,
            is_saver_start,
        );
        if let Some(t) = maybe_transport {
            if let Ok(mut c) = self.counters.lock() {
                *c = HostSwarmCounters::default();
            }
            let logger_clone = self
                .logger
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let (ctrl_tx, mut ctrl_rx) = tokio::sync::mpsc::channel::<HostControlReq>(16);
            *self.ctrl_req_tx.lock().unwrap_or_else(|e| e.into_inner()) = Some(ctrl_tx.clone());
            let (tx, task) = spawn_host_p2p_pump(
                t,
                target_kbps,
                Arc::clone(&p2p_stop),
                Arc::clone(&self.active_epoch),
                Arc::clone(&self.oldest_cached_seg),
                Arc::clone(&self.next_send_seg_atomic),
                Arc::clone(&self.max_abr_ceiling_kbps),
                Arc::clone(&self.active_max_height),
                Arc::clone(&self.quality_priority),
                Arc::clone(&self.allow_viewer_quality_control),
                Arc::clone(&self.dual_tier_active),
                Arc::clone(&self.counters),
                Arc::clone(&self.data_mode),
                Arc::clone(&self.room_paused),
                Arc::clone(&self.playhead_bits),
                Arc::clone(&self.viewer_playhead_bits),
                Arc::clone(&self.viewer_last_seen_ms),
                Arc::clone(&self.viewer_needs_buffer_hold),
                Arc::clone(&self.active_seg_dur_bits),
                Arc::clone(&self.audio_only_requesters),
                Arc::clone(&self.is_var_gop_remux),
                Arc::clone(&self.is_av1_active),
                Arc::clone(&self.av1_fallback_state),
                Arc::clone(&self.av1_session_gen),
                ctrl_tx,
                logger_clone,
            );
            *self.p2p_tx.lock().await = Some(tx);
            if let Some(old) = self.p2p_task.lock().await.replace(task) {
                old.abort();
            }
            let host_watch = Arc::clone(self);
            let viewer_watch = viewer.clone();
            let watch_task = tokio::spawn(async move {
                while let Some(req) = ctrl_rx.recv().await {
                    match req {
                        HostControlReq::SetAudioBranch(enable) => {
                            let _ = host_watch
                                .set_audio_only_branch(enable, viewer_watch.clone())
                                .await;
                        }
                        HostControlReq::SetLowTierBranch { enable, start_seg } => {
                            host_watch.set_low_tier_branch(enable, start_seg).await;
                        }
                        HostControlReq::SeekToSecs(target_secs) => {
                            let _ = host_watch
                                .seek_p2p_stream_if_needed(target_secs, viewer_watch.clone())
                                .await;
                        }
                        HostControlReq::AdaptBitrate {
                            target_kbps,
                            max_height,
                            resume_secs,
                            requested_by,
                        } => {
                            let _ = host_watch
                                .adapt_bitrate_in_place_with_actor(
                                    target_kbps,
                                    max_height,
                                    resume_secs,
                                    viewer_watch.clone(),
                                    requested_by,
                                )
                                .await;
                        }
                        HostControlReq::NotifyViewerQualityRequest {
                            requested_by,
                            target_kbps,
                            max_height,
                        } => {
                            host_watch.emit_viewer_quality_request(
                                &requested_by,
                                target_kbps,
                                max_height,
                            );
                        }
                        HostControlReq::FallbackEncoderToHevc {
                            session_gen,
                            resume_secs,
                        } => {
                            let _ = host_watch
                                .fallback_av1_to_hevc(
                                    session_gen,
                                    resume_secs,
                                    viewer_watch.clone(),
                                )
                                .await;
                        }
                        HostControlReq::FallbackEncoderToLibx264 { resume_secs } => {
                            let _ = host_watch
                                .fallback_libx265_to_libx264(resume_secs, viewer_watch.clone())
                                .await;
                        }
                    }
                }
            });
            if let Some(old) = self.audio_watch_task.lock().await.replace(watch_task) {
                old.abort();
            }
        }
        let mut id_bytes = [0u8; 16];
        epilod_core::p2p::fill_random_bytes(&mut id_bytes);
        let pre_sid_hex = id_bytes
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        if let Some(ref tx) = *self.p2p_tx.lock().await {
            let _ = tx.try_send(HostP2pEvent::PrepareSession {
                session_id: id_bytes,
            });
        }
        if let Some(tx) = sid_tx {
            let _ = tx.send(pre_sid_hex);
        }
        let (session_id, epoch, port, url) = match self
            .start_internal(
                ffmpeg_exe,
                file_path,
                target_kbps,
                max_height,
                audio_ff_index,
                start_secs,
                viewer,
                Some(id_bytes),
            )
            .await
        {
            Ok(v) => v,
            Err(e) => {
                p2p_stop.store(true, Ordering::Release);
                self.stop().await;
                return Err(e);
            }
        };
        let (mode_str, dur_secs, seg_ms, has_hdr, encoder_used) = {
            let guard = self.inner.lock().await;
            let s = guard.as_ref().ok_or("stream session vanished")?;
            let mode = match s.mode {
                HostEncodeMode::SmartRemux => "remux",
                HostEncodeMode::Transcode => "transcode",
                HostEncodeMode::AudioOnly => "audio_only",
            };
            let (seg_dur_ms_out, has_hdr_out) = match s.mode {
                HostEncodeMode::SmartRemux => {
                    let avg_ms = s
                        .remux_durations
                        .as_ref()
                        .filter(|d| !d.is_empty())
                        .map(|d| (d.iter().sum::<f64>() / d.len() as f64 * 1000.0).round() as u32)
                        .unwrap_or((s.grid.seg_duration_secs * 1000.0).round() as u32);
                    (
                        avg_ms,
                        s.media.is_hdr10 || s.media.is_hlg || s.media.is_dovi_p5,
                    )
                }
                _ => (
                    (s.grid.seg_duration_secs * 1000.0).round() as u32,
                    s.media.is_hdr10 || s.media.is_hlg || s.media.is_dovi_p5,
                ),
            };
            (
                mode.to_string(),
                s.media.duration_secs,
                seg_dur_ms_out,
                has_hdr_out,
                s.encoder,
            )
        };
        let direct_count = self
            .transport
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map(|t| t.list_direct_peers().len())
            .unwrap_or(0);
        let lg = self
            .logger
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        log_host(
            &lg,
            epilod_core::logging::LogLevel::Info,
            &format!(
                "Started P2P stream (mode={mode_str}, encoder={encoder_used:?}, kbps={target_kbps}, start={start_secs:.1}s, direct_peers={direct_count})"
            ),
        );
        Ok((
            session_id, mode_str, dur_secs, seg_ms, has_hdr, epoch, port, url,
        ))
    }

    pub async fn seek_p2p_stream(
        &self,
        target_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
    ) -> Result<(u16, f64), String> {
        self.seek_internal(target_secs, viewer).await
    }

    #[inline]
    pub fn is_hosting(&self) -> bool {
        self.has_active_session.load(Ordering::Acquire)
    }

    #[cfg(test)]
    #[inline]
    pub(crate) fn is_av1_active_for_test(&self) -> bool {
        self.is_av1_active.load(Ordering::Acquire)
    }

    /// Fire-and-forget host seek offload so `cloud_sync` never blocks Play/Pause/Seek
    /// while FFmpeg restarts; rapid scrub bursts supersede stale intermediate requests.
    pub fn spawn_seek_p2p_stream_if_needed(self: &Arc<Self>, target_secs: f64) {
        if !self.is_hosting() {
            return;
        }
        let my_gen = self
            .seek_req_gen
            .fetch_add(1, Ordering::AcqRel)
            .wrapping_add(1);
        let me = Arc::clone(self);
        tokio::spawn(async move {
            if me.seek_req_gen.load(Ordering::Acquire) != my_gen || !me.is_hosting() {
                return;
            }
            let _ = me
                .seek_p2p_stream_if_needed_for_gen(target_secs, None, Some(my_gen))
                .await;
        });
    }

    /// Restarts the host encoder ONLY when `target_secs` falls outside the encoded/retained window.
    pub async fn seek_p2p_stream_if_needed(
        &self,
        target_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
    ) -> Result<Option<(u16, f64)>, String> {
        self.seek_p2p_stream_if_needed_for_gen(target_secs, viewer, None)
            .await
    }

    async fn seek_p2p_stream_if_needed_for_gen(
        &self,
        target_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
        expected_gen: Option<u64>,
    ) -> Result<Option<(u16, f64)>, String> {
        let (needs_restart, target_seg) = {
            let guard = self.inner.lock().await;
            let Some(s) = guard.as_ref() else {
                return Ok(None);
            };
            let frontier = f64::from_bits(s.encoded_frontier_bits.load(Ordering::Relaxed));
            let t = target_secs.max(0.0);
            let oldest_seg = self.oldest_cached_seg.load(Ordering::Acquire);
            let oldest_secs = if oldest_seg > 0 {
                if let Some(ref kfs) = s.remux_keyframes {
                    kfs.get(oldest_seg as usize)
                        .copied()
                        .unwrap_or(oldest_seg as f64 * s.grid.seg_duration_secs)
                } else {
                    oldest_seg as f64 * s.grid.seg_duration_secs
                }
            } else {
                0.0
            };
            let tgt_seg = if let Some(ref kfs) = s.remux_keyframes {
                snap_seek_to_keyframe(kfs, t).0
            } else {
                align_seek_to_grid(t, s.grid.seg_duration_secs).0
            };
            let seg_dur = s.grid.seg_duration_secs.clamp(0.5, 10.0);
            let elapsed_since_start = wall_now_ms().saturating_sub(s.epoch_started_at_ms);
            let restart = should_restart_host_for_seek(
                t,
                s.epoch_start_secs,
                oldest_seg,
                oldest_secs,
                frontier,
                seg_dur,
                elapsed_since_start,
            );
            (restart, tgt_seg)
        };
        if let Some(gen) = expected_gen {
            if self.seek_req_gen.load(Ordering::Acquire) != gen || !self.is_hosting() {
                return Ok(None);
            }
        }
        if !needs_restart {
            self.set_playhead_secs(target_secs.max(0.0));
            if let Some(ref tx) = *self.p2p_tx.lock().await {
                let _ = tx.try_send(HostP2pEvent::PrioritizeSeg {
                    seg_idx: target_seg,
                });
            }
            return Ok(None);
        }
        self.seek_internal(target_secs, viewer).await.map(Some)
    }

    /// O8-C Phase 1.1: single query against the authoritative `PeerCapsRegistry` owned by the
    /// P2P task. Returns `Unavailable` if the P2P task is absent/closed, or `NotYetEligible`
    /// if the response times out or peers are not all fresh AV1-capable.
    async fn query_av1_smart_remux_once(
        &self,
        path: &Path,
        media: &ProbedMediaInfo,
        target_kbps: u32,
        timeout: Duration,
    ) -> Av1RemuxQuery {
        if media.video_codec.as_deref() != Some("av1") {
            return Av1RemuxQuery::Unavailable;
        }
        let Some(tx) = self.p2p_tx.lock().await.clone() else {
            return Av1RemuxQuery::Unavailable;
        };
        let (reply_tx, reply_rx) = tokio::sync::oneshot::channel();
        if let Err(err) = tx.try_send(HostP2pEvent::CheckAv1SmartRemuxEligibility {
            path: path.to_path_buf(),
            media: media.clone(),
            target_kbps,
            reply: reply_tx,
        }) {
            return match err {
                tokio::sync::mpsc::error::TrySendError::Closed(_) => Av1RemuxQuery::Unavailable,
                tokio::sync::mpsc::error::TrySendError::Full(_) => Av1RemuxQuery::NotYetEligible,
            };
        }
        match tokio::time::timeout(timeout, reply_rx).await {
            Ok(Ok(true)) => Av1RemuxQuery::Eligible,
            Ok(Ok(false)) => Av1RemuxQuery::NotYetEligible,
            Ok(Err(_)) => Av1RemuxQuery::Unavailable,
            Err(_) => Av1RemuxQuery::NotYetEligible,
        }
    }

    #[cfg(test)]
    async fn can_start_av1_smart_remux(
        &self,
        path: &Path,
        media: &ProbedMediaInfo,
        target_kbps: u32,
    ) -> bool {
        matches!(
            self.query_av1_smart_remux_once(path, media, target_kbps, Duration::from_millis(150))
                .await,
            Av1RemuxQuery::Eligible
        )
    }

    /// O8-C Phase 1.3 (Option B): bounded wait for all required peers to register fresh
    /// `CAP_VIEWER_AV1` against the authoritative `PeerCapsRegistry` before committing the
    /// initial `HostEncodeMode`. Call WITHOUT holding `self.inner.lock()`.
    async fn wait_for_av1_smart_remux_eligibility(
        &self,
        path: &Path,
        media: &ProbedMediaInfo,
        target_kbps: u32,
        expected_gen: u64,
        max_wait: Duration,
        poll_interval: Duration,
    ) -> bool {
        if !is_av1_sdr8_smart_remux_source(path, media, target_kbps) {
            return false;
        }
        let deadline = tokio::time::Instant::now() + max_wait;
        loop {
            if self.av1_session_gen.load(Ordering::Acquire) != expected_gen {
                return false;
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return false;
            }
            let per_req = remaining.min(Duration::from_millis(150));
            match self
                .query_av1_smart_remux_once(path, media, target_kbps, per_req)
                .await
            {
                Av1RemuxQuery::Eligible => {
                    return self.av1_session_gen.load(Ordering::Acquire) == expected_gen;
                }
                Av1RemuxQuery::Unavailable => return false,
                Av1RemuxQuery::NotYetEligible => {
                    let sleep_rem = deadline.saturating_duration_since(tokio::time::Instant::now());
                    if sleep_rem.is_zero() {
                        return false;
                    }
                    tokio::time::sleep(poll_interval.min(sleep_rem)).await;
                }
            }
        }
    }

    pub async fn start_local_loopback(
        &self,
        ffmpeg_exe: PathBuf,
        file_path: PathBuf,
        target_kbps: u32,
        max_height: u32,
        audio_ff_index: Option<u32>,
        viewer: Arc<StreamViewerController>,
    ) -> Result<(String, u16, u16, String), String> {
        self.start_internal(
            ffmpeg_exe,
            file_path,
            target_kbps,
            max_height,
            audio_ff_index,
            0.0,
            Some(viewer),
            None,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn start_internal(
        &self,
        ffmpeg_exe: PathBuf,
        file_path: PathBuf,
        target_kbps: u32,
        max_height: u32,
        audio_ff_index: Option<u32>,
        start_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
        pre_session_id: Option<[u8; 16]>,
    ) -> Result<(String, u16, u16, String), String> {
        let mut guard = self.inner.lock().await;
        self.has_active_session.store(false, Ordering::Release);
        Self::stop_locked(&mut guard).await;

        let probe = probe_encoders_cached(&ffmpeg_exe).await;
        let cached = self.prewarm.lock().await.take().filter(|p| {
            p.file_path == file_path
                && p.target_kbps == target_kbps
                && p.probed_at.elapsed() < Duration::from_secs(120)
        });
        let is_local_loopback = viewer.is_some();
        let (media, mode, remux_keyframes, remux_durations) = if let Some(p) = cached {
            let p_grid = compute_transcode_grid(p.media.fps_num, p.media.fps_den);
            if (!p.media.has_video && p.media.has_audio)
                || (is_audio_only_target_kbps(target_kbps) && p.media.has_audio)
            {
                (p.media, HostEncodeMode::AudioOnly, None, None)
            } else if p.remux_keyframes.is_some()
                && p.media.video_codec.as_deref() != Some("av1")
                && (is_local_loopback
                    || p.remux_durations.as_deref().is_some_and(|d| {
                        are_remux_durations_p2p_safe(d, p_grid.seg_duration_secs)
                            || are_remux_durations_var_gop_safe(d)
                    }))
            {
                (
                    p.media,
                    HostEncodeMode::SmartRemux,
                    p.remux_keyframes,
                    p.remux_durations,
                )
            } else {
                (p.media, HostEncodeMode::Transcode, None, None)
            }
        } else {
            let media = probe_media_file(&ffmpeg_exe, &file_path).await;
            let m_grid = compute_transcode_grid(media.fps_num, media.fps_den);
            let remux_eligible = if media.video_codec.as_deref() == Some("av1") {
                if is_av1_sdr8_smart_remux_source(&file_path, &media, target_kbps) {
                    let wait_gen = self.av1_session_gen.load(Ordering::Acquire);
                    // Release session mutex during bounded PeerCaps wait so stop()/cancel
                    // is never blocked.
                    drop(guard);
                    let ok = self
                        .wait_for_av1_smart_remux_eligibility(
                            &file_path,
                            &media,
                            target_kbps,
                            wait_gen,
                            Duration::from_millis(AV1_REMUX_CAP_WAIT_DEADLINE_MS),
                            Duration::from_millis(AV1_REMUX_CAP_WAIT_POLL_MS),
                        )
                        .await;
                    guard = self.inner.lock().await;
                    if self.av1_session_gen.load(Ordering::Acquire) != wait_gen {
                        return Err(
                            "Stream startup cancelled during AV1 capability wait".to_string()
                        );
                    }
                    ok
                } else {
                    false
                }
            } else {
                can_smart_remux(&file_path, &media, target_kbps)
            };
            let (mode, kfs, durs) = if (!media.has_video && media.has_audio)
                || (is_audio_only_target_kbps(target_kbps) && media.has_audio)
            {
                (HostEncodeMode::AudioOnly, None, None)
            } else if remux_eligible {
                match extract_remux_keyframes(&file_path) {
                    Ok(kfs) if !kfs.is_empty() => {
                        let durs = keyframes_to_seg_durations(&kfs, media.duration_secs);
                        if is_local_loopback
                            || are_remux_durations_p2p_safe(&durs, m_grid.seg_duration_secs)
                            || are_remux_durations_var_gop_safe(&durs)
                        {
                            (HostEncodeMode::SmartRemux, Some(kfs), Some(durs))
                        } else {
                            (HostEncodeMode::Transcode, None, None)
                        }
                    }
                    _ => (HostEncodeMode::Transcode, None, None),
                }
            } else {
                (HostEncodeMode::Transcode, None, None)
            };
            (media, mode, kfs, durs)
        };
        let (eff_fps_num, eff_fps_den) =
            effective_stream_fps(media.fps_num, media.fps_den, target_kbps);
        let grid = compute_transcode_grid(eff_fps_num, eff_fps_den);
        let is_wide_var_gop = matches!(mode, HostEncodeMode::SmartRemux)
            && remux_durations.as_deref().is_some_and(|d| {
                !are_remux_durations_p2p_safe(d, grid.seg_duration_secs)
                    && are_remux_durations_var_gop_safe(d)
            });
        self.is_var_gop_remux
            .store(is_wide_var_gop, Ordering::Release);
        let init_av1_active =
            should_activate_av1_gate(&mode, media.video_codec.as_deref(), probe.selected);
        self.is_av1_active.store(init_av1_active, Ordering::Release);
        let ceiling_kbps = media
            .total_bitrate_kbps
            .filter(|&b| b > 0)
            .map(|b| b.saturating_add(200).max(target_kbps).min(3_800))
            .unwrap_or_else(|| target_kbps.clamp(1_450, 3_800));
        self.max_abr_ceiling_kbps
            .store(ceiling_kbps, Ordering::Release);
        let max_h = max_height.clamp(240, 1080);
        let max_w = ((max_h as f64 * 16.0 / 9.0).round() as u32) & !1;
        self.active_max_height.store(max_h, Ordering::Relaxed);

        let id_bytes = pre_session_id.unwrap_or_else(|| {
            let mut b = [0u8; 16];
            epilod_core::p2p::fill_random_bytes(&mut b);
            b
        });
        let session_id = id_bytes
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();

        let (total_segments, is_vod) = if let Some(ref durs) = remux_durations {
            (durs.len().max(1) as u32, true)
        } else {
            match media.duration_secs {
                Some(dur) if dur > 0.0 => {
                    let n = (dur / grid.seg_duration_secs).ceil().max(1.0) as u32;
                    (n, true)
                }
                _ => (1, false),
            }
        };
        let (start_seg_idx, aligned_start_secs) = if start_secs.is_finite() && start_secs > 0.5 {
            if let Some(ref kfs) = remux_keyframes {
                snap_seek_to_keyframe(kfs, start_secs)
            } else {
                align_seek_to_grid(start_secs, grid.seg_duration_secs)
            }
        } else {
            (0, 0.0)
        };
        self.set_playhead_secs(aligned_start_secs);
        let (port, url) = if let Some(ref v) = viewer {
            let (p, _token) = v
                .start_session(ViewerSessionMeta {
                    session_id: session_id.clone(),
                    epoch: 1,
                    epoch_start_seg: start_seg_idx,
                    seg_duration_secs: grid.seg_duration_secs,
                    seg_durations_override: remux_durations.clone(),
                    total_segments,
                    is_vod,
                })
                .await?;
            (p, format!("http://127.0.0.1:{p}/1/stream.m3u8"))
        } else {
            (0, String::new())
        };

        let initial_d3d11va_disabled = !should_use_d3d11va_for_media(&media);
        let frontier_bits = Arc::new(AtomicU64::new(aligned_start_secs.to_bits()));
        let initial_encoder =
            resolve_initial_session_encoder(probe.selected, detect_logical_cpus(), target_kbps);
        let initial_ctrl_req_tx = self
            .ctrl_req_tx
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let mut session = ActiveHostSession {
            session_id: session_id.clone(),
            ffmpeg_exe,
            file_path,
            media,
            mode,
            encoder: initial_encoder,
            cuda_disabled: Arc::new(AtomicBool::new(false)),
            d3d11va_disabled: Arc::new(AtomicBool::new(initial_d3d11va_disabled)),
            hdr_fallback_stage: Arc::new(AtomicU8::new(0)),
            fallback_encoder: Arc::new(std::sync::Mutex::new(None)),
            libx265_fallback_pending: Arc::new(AtomicBool::new(false)),
            vulkan_libplacebo: probe.vulkan_libplacebo,
            nvenc_tier: probe.nvenc_tier,
            nvenc_bframes: probe.nvenc_bframes,
            target_kbps,
            max_width: max_w,
            max_height: max_h,
            audio_ff_index,
            grid,
            remux_keyframes,
            remux_durations,
            epoch: 1,
            epoch_start_secs: aligned_start_secs,
            epoch_started_at_ms: wall_now_ms(),
            next_seg_idx: Arc::new(AtomicU32::new(start_seg_idx)),
            last_abr_handoff_seg: 0,
            encoded_frontier_bits: frontier_bits,
            audio_branch_active: false,
            low_tier_stop_flag: Arc::new(AtomicBool::new(false)),
            low_tier_child: Arc::new(Mutex::new(None)),
            low_tier_task: None,
            low_tier_active: false,
            low_tier_failed: false,
            stop_flag: Arc::new(AtomicBool::new(false)),
            child: Arc::new(Mutex::new(None)),
            pump_task: None,
            ctrl_req_tx: initial_ctrl_req_tx,
            _keep_awake: KeepAwakeGuard::acquire(),
        };
        let use_audio_branch = self.audio_only_branch_enabled.load(Ordering::Acquire);
        session.audio_branch_active = use_audio_branch;
        let seg_dur_save = match session.mode {
            HostEncodeMode::SmartRemux => session
                .remux_durations
                .as_ref()
                .filter(|d| !d.is_empty())
                .map(|d| d.iter().sum::<f64>() / d.len() as f64)
                .unwrap_or(session.grid.seg_duration_secs),
            _ => session.grid.seg_duration_secs,
        };
        self.active_seg_dur_bits
            .store(seg_dur_save.clamp(0.5, 10.0).to_bits(), Ordering::Relaxed);
        self.active_epoch.store(1, Ordering::Release);
        Self::spawn_epoch_locked(
            &mut session,
            aligned_start_secs,
            start_seg_idx,
            viewer,
            Arc::clone(&self.playhead_bits),
            Arc::clone(&self.viewer_playhead_bits),
            Arc::clone(&self.viewer_last_seen_ms),
            Arc::clone(&self.last_speed_milli),
            Arc::clone(&self.room_paused),
            Arc::clone(&self.data_mode),
            self.p2p_tx.lock().await.clone(),
            true,
            use_audio_branch,
            true,
            None,
            self.logger
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
        )?;
        *guard = Some(session);
        self.has_active_session.store(true, Ordering::Release);
        Ok((session_id, 1, port, url))
    }

    pub async fn seek_local_loopback(
        &self,
        target_secs: f64,
        viewer: Arc<StreamViewerController>,
    ) -> Result<(u16, f64), String> {
        self.seek_internal(target_secs, Some(viewer)).await
    }

    async fn fallback_av1_to_hevc(
        &self,
        session_gen: u64,
        resume_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
    ) -> Result<(u16, f64), String> {
        if self.av1_session_gen.load(Ordering::Acquire) != session_gen {
            return Err("Stale AV1 fallback request from previous session".to_string());
        }
        let (prev_mode, prev_fb) = {
            let mut guard = self.inner.lock().await;
            if self.av1_session_gen.load(Ordering::Acquire) != session_gen {
                return Err("Stale AV1 fallback request from previous session".to_string());
            }
            let Some(session) = guard.as_mut() else {
                finish_av1_fallback(&self.av1_fallback_state, false);
                return Err("No active stream host session".to_string());
            };
            let mut fb = session
                .fallback_encoder
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match begin_av1_mode_fallback_transition(
                &mut session.mode,
                session.media.video_codec.as_deref(),
                session.encoder,
                &mut fb,
            ) {
                Some(prev) => prev,
                None => {
                    finish_av1_fallback(&self.av1_fallback_state, false);
                    return Err(
                        "Session is not currently AV1 transcode or AV1 SmartRemux".to_string()
                    );
                }
            }
        };
        match self.seek_internal(resume_secs, viewer).await {
            Ok(res) => {
                if self.av1_session_gen.load(Ordering::Acquire) == session_gen {
                    if let Some(session) = self.inner.lock().await.as_mut() {
                        if matches!(prev_mode, HostEncodeMode::SmartRemux) {
                            session.remux_keyframes = None;
                            session.remux_durations = None;
                        }
                    }
                    self.is_av1_active.store(false, Ordering::Release);
                    finish_av1_fallback(&self.av1_fallback_state, true);
                }
                Ok(res)
            }
            Err(err) => {
                // Roll back mode, effective encoder state, and fallback claim so retry is safe.
                if self.av1_session_gen.load(Ordering::Acquire) == session_gen {
                    if let Some(session) = self.inner.lock().await.as_mut() {
                        session.mode = prev_mode;
                        *session
                            .fallback_encoder
                            .lock()
                            .unwrap_or_else(|e| e.into_inner()) = prev_fb;
                    }
                    finish_av1_fallback(&self.av1_fallback_state, false);
                }
                Err(err)
            }
        }
    }

    async fn fallback_libx265_to_libx264(
        &self,
        resume_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
    ) -> Result<(u16, f64), String> {
        let prev_fb = {
            let guard = self.inner.lock().await;
            let Some(session) = guard.as_ref() else {
                return Err("No active stream host session".to_string());
            };
            let mut fb = session
                .fallback_encoder
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match begin_libx265_fallback_transition(session.encoder, &mut fb) {
                Some(prev) => prev,
                None => {
                    session
                        .libx265_fallback_pending
                        .store(false, Ordering::Release);
                    return Err("Encoder is not currently Libx265".to_string());
                }
            }
        };
        match self.seek_internal(resume_secs, viewer).await {
            Ok(res) => {
                if let Some(session) = self.inner.lock().await.as_ref() {
                    session
                        .libx265_fallback_pending
                        .store(false, Ordering::Release);
                }
                Ok(res)
            }
            Err(err) => {
                // Roll back effective encoder state so a failed transition never falsely reports Libx264.
                if let Some(session) = self.inner.lock().await.as_ref() {
                    *session
                        .fallback_encoder
                        .lock()
                        .unwrap_or_else(|e| e.into_inner()) = prev_fb;
                    session
                        .libx265_fallback_pending
                        .store(false, Ordering::Release);
                }
                Err(err)
            }
        }
    }

    async fn seek_internal(
        &self,
        target_secs: f64,
        viewer: Option<Arc<StreamViewerController>>,
    ) -> Result<(u16, f64), String> {
        let mut guard = self.inner.lock().await;
        let Some(session) = guard.as_mut() else {
            return Err("No active stream host session".to_string());
        };
        Self::kill_low_tier(session).await;
        Self::kill_child_and_pump(session).await;
        session.low_tier_failed = false;
        self.dual_tier_active.store(false, Ordering::Release);
        let (seg_idx, aligned_secs) = if let Some(ref kfs) = session.remux_keyframes {
            snap_seek_to_keyframe(kfs, target_secs)
        } else {
            align_seek_to_grid(target_secs, session.grid.seg_duration_secs)
        };
        let next_epoch = session.epoch.wrapping_add(1).max(1);
        session.epoch = next_epoch;
        session.last_abr_handoff_seg = 0;
        self.active_epoch
            .store(next_epoch as u32, Ordering::Release);
        self.oldest_cached_seg.store(seg_idx, Ordering::Release);
        self.next_send_seg_atomic.store(seg_idx, Ordering::Release);
        session.epoch_start_secs = aligned_secs;
        session.epoch_started_at_ms = wall_now_ms();
        session.next_seg_idx.store(seg_idx, Ordering::Release);
        session
            .encoded_frontier_bits
            .store(aligned_secs.to_bits(), Ordering::Relaxed);
        self.set_playhead_secs(aligned_secs);
        session.stop_flag = Arc::new(AtomicBool::new(false));
        if let Some(ref v) = viewer {
            v.begin_new_epoch(&session.session_id, next_epoch, seg_idx)
                .await;
        }
        let use_audio_branch = session.audio_branch_active;
        Self::spawn_epoch_locked(
            session,
            aligned_secs,
            seg_idx,
            viewer,
            Arc::clone(&self.playhead_bits),
            Arc::clone(&self.viewer_playhead_bits),
            Arc::clone(&self.viewer_last_seen_ms),
            Arc::clone(&self.last_speed_milli),
            Arc::clone(&self.room_paused),
            Arc::clone(&self.data_mode),
            self.p2p_tx.lock().await.clone(),
            true,
            use_audio_branch,
            true,
            None,
            self.logger
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
        )?;
        Ok((next_epoch, aligned_secs))
    }

    pub async fn stop(&self) {
        let had_active = self.has_active_session.swap(false, Ordering::AcqRel);
        self.seek_req_gen.fetch_add(1, Ordering::AcqRel);
        // Abort audio_watch_task BEFORE locking self.inner so an in-flight set_audio_only_branch
        // cannot race to respawn ffmpeg after teardown starts.
        if let Some(task) = self.audio_watch_task.lock().await.take() {
            task.abort();
            let _ = task.await;
        }
        let mut guard = self.inner.lock().await;
        self.has_active_session.store(false, Ordering::Release);
        Self::stop_locked(&mut guard).await;
        *self.p2p_tx.lock().await = None;
        *self.ctrl_req_tx.lock().unwrap_or_else(|e| e.into_inner()) = None;
        if let Some(task) = self.p2p_task.lock().await.take() {
            task.abort();
            let _ = task.await;
        }
        if let Ok(mut set) = self.audio_only_requesters.lock() {
            set.clear();
        }
        self.audio_only_branch_enabled
            .store(false, Ordering::Release);
        self.dual_tier_active.store(false, Ordering::Release);
        self.av1_session_gen.fetch_add(1, Ordering::AcqRel);
        self.av1_fallback_state
            .store(AV1_FB_IDLE, Ordering::Release);
        self.is_av1_active.store(false, Ordering::Release);
        self.quality_priority.store(false, Ordering::Release);
        self.oldest_cached_seg.store(0, Ordering::Release);
        self.next_send_seg_atomic.store(0, Ordering::Release);
        self.viewer_playhead_bits
            .store(f64::NAN.to_bits(), Ordering::Relaxed);
        self.viewer_last_seen_ms.store(0, Ordering::Relaxed);
        self.viewer_needs_buffer_hold
            .store(false, Ordering::Release);
        let maybe_transport = self
            .transport
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(t) = maybe_transport {
            t.clear_inbound_tx();
            if had_active {
                t.clear_measured_upload_kbps();
            }
        }
    }

    async fn stop_locked(slot: &mut Option<ActiveHostSession>) {
        if let Some(mut session) = slot.take() {
            Self::kill_low_tier(&mut session).await;
            Self::kill_child_and_pump(&mut session).await;
        }
    }

    async fn kill_low_tier(session: &mut ActiveHostSession) {
        session.low_tier_stop_flag.store(true, Ordering::Release);
        if let Some(mut child) = session.low_tier_child.lock().await.take() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        if let Some(task) = session.low_tier_task.take() {
            task.abort();
            let _ = task.await;
        }
        session.low_tier_active = false;
    }

    async fn kill_child_and_pump(session: &mut ActiveHostSession) {
        session.stop_flag.store(true, Ordering::Release);
        if let Some(mut child) = session.child.lock().await.take() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        if let Some(task) = session.pump_task.take() {
            task.abort();
            let _ = task.await;
        }
        if let Some(mut child) = session.child.lock().await.take() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_epoch_locked(
        session: &mut ActiveHostSession,
        aligned_start_secs: f64,
        start_seg_idx: u32,
        viewer: Option<Arc<StreamViewerController>>,
        host_playhead_bits: Arc<AtomicU64>,
        viewer_playhead_bits: Arc<AtomicU64>,
        viewer_last_seen_ms: Arc<AtomicU64>,
        last_speed_milli: Arc<AtomicU64>,
        room_paused: Arc<AtomicBool>,
        data_mode: Arc<std::sync::RwLock<epilod_core::p2p_stream::SwarmDataMode>>,
        p2p_tx: Option<tokio::sync::mpsc::Sender<HostP2pEvent>>,
        initial_d3d11va: bool,
        enable_audio_only_branch: bool,
        emit_init: bool,
        abr_cold_start_handoff: Option<u32>,
        logger: Option<Arc<std::sync::Mutex<epilod_core::logging::RingLogger>>>,
    ) -> Result<(), String> {
        let ffmpeg_exe = session.ffmpeg_exe.clone();
        let frontier_bits = Arc::clone(&session.encoded_frontier_bits);
        let next_seg_slot = Arc::clone(&session.next_seg_idx);
        let cuda_disabled = Arc::clone(&session.cuda_disabled);
        let d3d11va_disabled = Arc::clone(&session.d3d11va_disabled);
        let hdr_fallback_stage = Arc::clone(&session.hdr_fallback_stage);
        let fallback_encoder = Arc::clone(&session.fallback_encoder);
        let libx265_fallback_pending = Arc::clone(&session.libx265_fallback_pending);
        let ctrl_req_tx = session.ctrl_req_tx.clone();
        let effective_encoder = fallback_encoder
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .unwrap_or(session.encoder);
        let effective_d3d11va = initial_d3d11va && !d3d11va_disabled.load(Ordering::Acquire);
        let hdr_stage = hdr_fallback_stage.load(Ordering::Acquire);
        let mut effective_media = session.media.clone();
        if hdr_stage >= 2 {
            effective_media.is_hdr10 = false;
            effective_media.is_hlg = false;
            effective_media.is_dovi_p5 = false;
        }
        let base_spec = FfmpegCommandSpec {
            input_path: session.file_path.clone(),
            mode: session.mode.clone(),
            encoder: effective_encoder,
            use_d3d11va_decode: effective_d3d11va,
            vulkan_libplacebo: session.vulkan_libplacebo && hdr_stage < 1,
            nvenc_tier: session.nvenc_tier,
            nvenc_bframes: session.nvenc_bframes,
            target_kbps: session.target_kbps,
            max_width: session.max_width,
            max_height: session.max_height,
            aligned_start_secs,
            grid: session.grid,
            audio_ff_index: session.audio_ff_index,
            audio_only_tee_port: None,
            media: effective_media,
        };
        let stop_flag = Arc::clone(&session.stop_flag);
        let child_slot = Arc::clone(&session.child);
        let session_id = session.session_id.clone();
        let epoch = session.epoch;
        let seg_dur = session.grid.seg_duration_secs;
        let remux_durations = session.remux_durations.clone();
        let expected_dur = session.media.duration_secs;

        let task = tokio::spawn(async move {
            let mut seg_idx = start_seg_idx;
            let mut encoded_secs = 0.0f64;
            let mut attempt_spec = base_spec;
            let mut attempt_use_cuda =
                should_use_cuda_scale(&attempt_spec, cuda_disabled.load(Ordering::Acquire));

            for attempt in 0..=6 {
                if stop_flag.load(Ordering::Acquire) {
                    break;
                }
                if libx265_fallback_pending.load(Ordering::Acquire)
                    && attempt_spec.encoder == StreamEncoderKind::Libx265
                {
                    break;
                }
                let attempt_start = attempt_spec.aligned_start_secs;
                // Critical invariant: ALWAYS bind the loopback TcpListener BEFORE spawning ffmpeg -f tee.
                let audio_branch_task = if enable_audio_only_branch
                    && attempt_spec.media.has_audio
                    && !matches!(attempt_spec.mode, HostEncodeMode::AudioOnly)
                {
                    if let Ok(listener) = tokio::net::TcpListener::bind("127.0.0.1:0").await {
                        if let Ok(addr) = listener.local_addr() {
                            attempt_spec.audio_only_tee_port = Some(addr.port());
                            let ab_stop = Arc::clone(&stop_flag);
                            let ab_tx = p2p_tx.clone();
                            let ab_sid = decode_session_id_16(&session_id);
                            let ab_start = attempt_start;
                            let ab_durs = remux_durations.clone();
                            let ab_seg_dur = seg_dur;
                            let mut ab_seg_idx = seg_idx;
                            Some(tokio::spawn(async move {
                                let accept = tokio::time::timeout(
                                    Duration::from_secs(10),
                                    listener.accept(),
                                )
                                .await;
                                let Ok(Ok((mut sock, _))) = accept else {
                                    return;
                                };
                                let mut a_splitter = Fmp4StreamSplitter::new();
                                let mut a_ts: Vec<(u32, u32)> = Vec::new();
                                let mut a_buf = vec![0u8; 16 * 1024];
                                loop {
                                    if ab_stop.load(Ordering::Acquire) {
                                        break;
                                    }
                                    let n = match sock.read(&mut a_buf).await {
                                        Ok(0) | Err(_) => break,
                                        Ok(n) => n,
                                    };
                                    let Ok(chunks) = a_splitter.push(&a_buf[..n]) else {
                                        break;
                                    };
                                    for chunk in chunks {
                                        match chunk {
                                            Fmp4Chunk::Init(init_bytes) => {
                                                if let Ok(ts) =
                                                    parse_init_track_timescales(&init_bytes)
                                                {
                                                    a_ts = ts;
                                                }
                                                if let Some(ref tx) = ab_tx {
                                                    send_p2p_evt(
                                                        tx,
                                                        &ab_stop,
                                                        HostP2pEvent::AudioInit {
                                                            session_id: ab_sid,
                                                            bytes: init_bytes,
                                                        },
                                                    )
                                                    .await;
                                                }
                                            }
                                            Fmp4Chunk::Segment(mut seg_bytes) => {
                                                if !a_ts.is_empty() && ab_start > 0.001 {
                                                    let _ = shift_moof_tfdt_in_place(
                                                        &mut seg_bytes,
                                                        &a_ts,
                                                        ab_start,
                                                    );
                                                }
                                                let this_dur = ab_durs
                                                    .as_ref()
                                                    .and_then(|d| {
                                                        d.get(ab_seg_idx as usize).copied()
                                                    })
                                                    .unwrap_or(ab_seg_dur);
                                                if let Some(ref tx) = ab_tx {
                                                    send_p2p_evt(
                                                        tx,
                                                        &ab_stop,
                                                        HostP2pEvent::AudioSegment {
                                                            session_id: ab_sid,
                                                            epoch: epoch as u32,
                                                            seg_idx: ab_seg_idx,
                                                            duration_ms: (this_dur * 1000.0).round()
                                                                as u32,
                                                            bytes: seg_bytes,
                                                        },
                                                    )
                                                    .await;
                                                }
                                                ab_seg_idx = ab_seg_idx.saturating_add(1);
                                            }
                                        }
                                    }
                                }
                            }))
                        } else {
                            None
                        }
                    } else {
                        attempt_spec.audio_only_tee_port = None;
                        None
                    }
                } else {
                    attempt_spec.audio_only_tee_port = None;
                    None
                };
                let args = build_ffmpeg_args_with_cuda(&attempt_spec, attempt_use_cuda);
                let cs_t0 = std::time::Instant::now();
                let mut abr_cold_start =
                    abr_cold_start_handoff.map(|hs| AbrColdStartTracker::new(hs, 0));
                let mut cmd = Command::new(&ffmpeg_exe);
                cmd.args(&args)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .kill_on_drop(true);
                #[cfg(windows)]
                cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);

                let Ok(mut child) = cmd.spawn() else {
                    if let Some(ab) = audio_branch_task {
                        ab.abort();
                    }
                    if !stop_flag.load(Ordering::Acquire) {
                        if attempt_use_cuda {
                            log_host(
                                &logger,
                                epilod_core::logging::LogLevel::Warn,
                                &format!(
                                    "FFmpeg spawn failed (attempt={attempt}, encoder={:?}, cuda=true); disabling cuda and falling back to d3d11va/CPU",
                                    attempt_spec.encoder
                                ),
                            );
                            attempt_use_cuda = false;
                            cuda_disabled.store(true, Ordering::Release);
                            attempt_spec.aligned_start_secs = aligned_start_secs + encoded_secs;
                            continue;
                        } else if attempt_spec.use_d3d11va_decode {
                            log_host(
                                &logger,
                                epilod_core::logging::LogLevel::Warn,
                                &format!(
                                    "FFmpeg spawn failed (attempt={attempt}, encoder={:?}, d3d11va=true); disabling d3d11va",
                                    attempt_spec.encoder
                                ),
                            );
                            attempt_spec.use_d3d11va_decode = false;
                            d3d11va_disabled.store(true, Ordering::Release);
                            attempt_spec.aligned_start_secs = aligned_start_secs + encoded_secs;
                            continue;
                        } else if let Some(fb) = attempt_spec.encoder.fallback() {
                            log_host(
                                &logger,
                                epilod_core::logging::LogLevel::Warn,
                                &format!(
                                    "FFmpeg spawn failed (attempt={attempt}, encoder={:?}); falling back to {fb:?}",
                                    attempt_spec.encoder
                                ),
                            );
                            attempt_spec.encoder = fb;
                            *fallback_encoder.lock().unwrap_or_else(|e| e.into_inner()) = Some(fb);
                            d3d11va_disabled.store(true, Ordering::Release);
                            attempt_spec.aligned_start_secs = aligned_start_secs + encoded_secs;
                            continue;
                        }
                    }
                    break;
                };
                if let Some(ref mut cs) = abr_cold_start {
                    cs.mark_spawn_ok(cs_t0.elapsed().as_millis() as u64);
                }
                #[cfg(windows)]
                if let Some(pid) = child.id() {
                    crate::job_object::assign_pid_to_kill_job(pid);
                }

                let Some(mut stdout) = child.stdout.take() else {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    if let Some(ab) = audio_branch_task {
                        ab.abort();
                    }
                    break;
                };
                let stderr = child.stderr.take();
                *child_slot.lock().await = Some(child);

                let speed_sample_seq = Arc::new(AtomicU64::new(0));
                let mut speed_watchdog = Libx265SpeedWatchdog::new(wall_now_ms());
                let stderr_tail: Arc<std::sync::Mutex<Vec<String>>> =
                    Arc::new(std::sync::Mutex::new(Vec::new()));
                let stderr_task = if let Some(se) = stderr {
                    let speed_slot = Arc::clone(&last_speed_milli);
                    let seq_slot = Arc::clone(&speed_sample_seq);
                    let tail_slot = Arc::clone(&stderr_tail);
                    Some(tokio::spawn(async move {
                        let mut lines = BufReader::new(se).lines();
                        while let Ok(Some(line)) = lines.next_line().await {
                            if let Some(spd) = parse_ffmpeg_speed(&line) {
                                speed_slot.store((spd * 1000.0) as u64, Ordering::Relaxed);
                                seq_slot.fetch_add(1, Ordering::Release);
                            }
                            let trimmed = line.trim();
                            if !trimmed.is_empty() && !trimmed.starts_with("frame=") {
                                let mut t = tail_slot.lock().unwrap_or_else(|e| e.into_inner());
                                if t.len() >= 4 {
                                    t.remove(0);
                                }
                                t.push(trimmed.to_string());
                            }
                        }
                    }))
                } else {
                    None
                };

                let mut splitter = Fmp4StreamSplitter::new();
                let mut timescales: Vec<(u32, u32)> = Vec::new();
                let mut buf = vec![0u8; 32 * 1024];

                loop {
                    if stop_flag.load(Ordering::Acquire) {
                        break;
                    }
                    // OS pipe backpressure: measure distance from min(host_playhead, viewer_playhead)
                    // so FFmpeg never outruns a slower viewer and seg_cache never evicts unsent segments.
                    let playhead = if let Some(ref v) = viewer {
                        v.playhead_secs().await
                    } else {
                        let host_ph = f64::from_bits(host_playhead_bits.load(Ordering::Relaxed));
                        let last_seen = viewer_last_seen_ms.load(Ordering::Relaxed);
                        let viewer_ph =
                            f64::from_bits(viewer_playhead_bits.load(Ordering::Relaxed));
                        if last_seen > 0
                            && wall_now_ms().saturating_sub(last_seen) <= 10_000
                            && viewer_ph.is_finite()
                            && viewer_ph >= aligned_start_secs - 5.0
                        {
                            host_ph.min(viewer_ph)
                        } else {
                            host_ph
                        }
                    };
                    let is_paused = room_paused.load(Ordering::Relaxed);
                    let is_saver = *data_mode.read().unwrap_or_else(|e| e.into_inner())
                        == epilod_core::p2p_stream::SwarmDataMode::DataSaver;
                    let (soft_ahead_secs, max_ahead_secs) =
                        compute_lookahead_limits(is_paused, is_saver);
                    let ahead_secs =
                        compute_encoded_ahead_secs(aligned_start_secs, encoded_secs, playhead);
                    if ahead_secs >= max_ahead_secs {
                        let _ = speed_watchdog.observe(
                            attempt_spec.encoder == StreamEncoderKind::Libx265,
                            stop_flag.load(Ordering::Acquire),
                            true,
                            wall_now_ms(),
                            speed_sample_seq.load(Ordering::Acquire),
                            last_speed_milli.load(Ordering::Relaxed),
                        );
                        tokio::time::sleep(Duration::from_millis(250)).await;
                        continue;
                    }
                    if speed_watchdog.observe(
                        attempt_spec.encoder == StreamEncoderKind::Libx265,
                        stop_flag.load(Ordering::Acquire),
                        ahead_secs >= soft_ahead_secs,
                        wall_now_ms(),
                        speed_sample_seq.load(Ordering::Acquire),
                        last_speed_milli.load(Ordering::Relaxed),
                    ) {
                        log_host(
                            &logger,
                            epilod_core::logging::LogLevel::Warn,
                            "Libx265 sustained below 1.0x speed for 5s; requesting one-shot epoch fallback to Libx264",
                        );
                        // Do NOT mutate `fallback_encoder` before `fallback_libx265_to_libx264`
                        // validates and begins the transition; only mark pending if queued.
                        let queued = ctrl_req_tx.as_ref().is_some_and(|tx| {
                            tx.try_send(HostControlReq::FallbackEncoderToLibx264 {
                                resume_secs: playhead,
                            })
                            .is_ok()
                        });
                        if queued {
                            libx265_fallback_pending.store(true, Ordering::Release);
                            if let Some(mut c) = child_slot.lock().await.take() {
                                let _ = c.kill().await;
                                let _ = c.wait().await;
                            }
                            break;
                        }
                        log_host(
                            &logger,
                            epilod_core::logging::LogLevel::Warn,
                            "Failed to queue Libx265 -> Libx264 fallback request; leaving effective encoder unchanged",
                        );
                    }
                    if ahead_secs >= soft_ahead_secs {
                        tokio::time::sleep(Duration::from_millis(60)).await;
                    }

                    let n = match stdout.read(&mut buf).await {
                        Ok(0) => break,
                        Ok(n) => n,
                        Err(_) => break,
                    };
                    let chunks = match splitter.push(&buf[..n]) {
                        Ok(c) => c,
                        Err(_) => break,
                    };
                    for chunk in chunks {
                        match chunk {
                            Fmp4Chunk::Init(init_bytes) => {
                                if let Ok(ts) = parse_init_track_timescales(&init_bytes) {
                                    timescales = ts;
                                }
                                if emit_init {
                                    if let Some(ref tx) = p2p_tx {
                                        send_p2p_evt(
                                            tx,
                                            &stop_flag,
                                            HostP2pEvent::Init {
                                                session_id: decode_session_id_16(&session_id),
                                                epoch: epoch as u32,
                                                bytes: init_bytes.clone(),
                                            },
                                        )
                                        .await;
                                    }
                                    if let Some(ref v) = viewer {
                                        v.push_init(&session_id, epoch, init_bytes).await;
                                    }
                                }
                            }
                            Fmp4Chunk::Segment(mut seg_bytes) => {
                                if !timescales.is_empty() && attempt_start > 0.001 {
                                    let _ = shift_moof_tfdt_in_place(
                                        &mut seg_bytes,
                                        &timescales,
                                        attempt_start,
                                    );
                                }
                                if let Some(ref mut cs) = abr_cold_start {
                                    if let Some(sample) = cs.record_first_valid_fragment(
                                        seg_idx,
                                        cs_t0.elapsed().as_millis() as u64,
                                        stop_flag.load(Ordering::Acquire),
                                    ) {
                                        log_host(
                                            &logger,
                                            epilod_core::logging::LogLevel::Info,
                                            &format!(
                                                "ABR cold-start: handoff_seg={} first_seg={} spawn_to_frag_ms={} spawn_ok_to_frag_ms={} spawn_start_ms={} spawn_ok_ms={} first_frag_ms={}",
                                                sample.handoff_seg,
                                                sample.first_seg_idx,
                                                sample.spawn_to_first_frag_ms(),
                                                sample.spawn_ok_to_first_frag_ms(),
                                                sample.spawn_start_ms,
                                                sample.spawn_ok_ms,
                                                sample.first_frag_ms,
                                            ),
                                        );
                                        if abr_forensics_enabled() {
                                            eprintln!(
                                                "[ABR-H wall={}ms] ABR-COLD-START handoff_seg={} first_seg={} spawn_to_frag_ms={} spawn_ok_to_frag_ms={}",
                                                abr_wall_ms(),
                                                sample.handoff_seg,
                                                sample.first_seg_idx,
                                                sample.spawn_to_first_frag_ms(),
                                                sample.spawn_ok_to_first_frag_ms(),
                                            );
                                        }
                                    }
                                }
                                let this_dur = remux_durations
                                    .as_ref()
                                    .and_then(|d| d.get(seg_idx as usize).copied())
                                    .unwrap_or(seg_dur);
                                if let Some(ref tx) = p2p_tx {
                                    send_p2p_evt(
                                        tx,
                                        &stop_flag,
                                        HostP2pEvent::Segment {
                                            session_id: decode_session_id_16(&session_id),
                                            epoch: epoch as u32,
                                            seg_idx,
                                            duration_ms: (this_dur * 1000.0).round() as u32,
                                            bytes: seg_bytes.clone(),
                                        },
                                    )
                                    .await;
                                }
                                if let Some(ref v) = viewer {
                                    v.push_segment(&session_id, epoch, seg_idx, seg_bytes).await;
                                }
                                seg_idx = seg_idx.saturating_add(1);
                                next_seg_slot.store(seg_idx, Ordering::Release);
                                encoded_secs += this_dur;
                                let frontier = aligned_start_secs + encoded_secs;
                                frontier_bits.store(frontier.to_bits(), Ordering::Relaxed);
                            }
                        }
                    }
                }

                let exit_ok = if let Some(mut c) = child_slot.lock().await.take() {
                    if stop_flag.load(Ordering::Acquire) {
                        let _ = c.kill().await;
                        let _ = c.wait().await;
                        if let Some(ab) = audio_branch_task {
                            ab.abort();
                        }
                        break;
                    }
                    c.wait().await.map(|s| s.success()).unwrap_or(false)
                } else {
                    false
                };
                if let Some(ab) = audio_branch_task {
                    ab.abort();
                }
                if let Some(st) = stderr_task {
                    let _ = tokio::time::timeout(Duration::from_millis(150), st).await;
                }

                if stop_flag.load(Ordering::Acquire) {
                    break;
                }

                let near_end = if !exit_ok && encoded_secs <= 0.0 {
                    // Never mistake a startup crash (exit != 0, 0s encoded) for EOF on
                    // short clips (duration <= 6s) or seeks within 6s of EOF; allow the
                    // CUDA -> D3D11VA -> CPU -> encoder fallback ladder to run.
                    false
                } else {
                    expected_dur
                        .map(|d| aligned_start_secs + encoded_secs >= (d - 6.0).max(0.0))
                        .unwrap_or(exit_ok && encoded_secs > 0.0)
                };
                if near_end {
                    if let Some(ref tx) = p2p_tx {
                        send_p2p_evt(
                            tx,
                            &stop_flag,
                            HostP2pEvent::Eof {
                                session_id: decode_session_id_16(&session_id),
                                epoch: epoch as u32,
                                final_seg_idx: seg_idx.saturating_sub(1),
                            },
                        )
                        .await;
                    }
                    if let Some(ref v) = viewer {
                        v.mark_eof(&session_id, epoch).await;
                    }
                    break;
                }
                let tail_summary = stderr_tail
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .join(" | ");
                if attempt_use_cuda {
                    log_host(
                        &logger,
                        epilod_core::logging::LogLevel::Warn,
                        &format!(
                            "FFmpeg exited early (attempt={attempt}, encoder={:?}, cuda=true, encoded={encoded_secs:.1}s); disabling cuda and falling back to d3d11va/CPU. stderr=[{tail_summary}]",
                            attempt_spec.encoder
                        ),
                    );
                    attempt_use_cuda = false;
                    cuda_disabled.store(true, Ordering::Release);
                    attempt_spec.aligned_start_secs = aligned_start_secs + encoded_secs;
                    continue;
                }
                if attempt_spec.use_d3d11va_decode {
                    log_host(
                        &logger,
                        epilod_core::logging::LogLevel::Warn,
                        &format!(
                            "FFmpeg exited early (attempt={attempt}, encoder={:?}, d3d11va=true, encoded={encoded_secs:.1}s); disabling d3d11va. stderr=[{tail_summary}]",
                            attempt_spec.encoder
                        ),
                    );
                    attempt_spec.use_d3d11va_decode = false;
                    d3d11va_disabled.store(true, Ordering::Release);
                    attempt_spec.aligned_start_secs = aligned_start_secs + encoded_secs;
                    continue;
                }
                if attempt_spec.media.is_hdr10
                    || attempt_spec.media.is_hlg
                    || attempt_spec.media.is_dovi_p5
                {
                    if attempt_spec.vulkan_libplacebo {
                        log_host(
                            &logger,
                            epilod_core::logging::LogLevel::Warn,
                            &format!(
                                "FFmpeg exited early (attempt={attempt}, hdr=libplacebo, encoded={encoded_secs:.1}s); falling back to CPU zscale. stderr=[{tail_summary}]"
                            ),
                        );
                        attempt_spec.vulkan_libplacebo = false;
                        hdr_fallback_stage.store(1, Ordering::Release);
                        attempt_spec.aligned_start_secs = aligned_start_secs + encoded_secs;
                        continue;
                    }
                    log_host(
                        &logger,
                        epilod_core::logging::LogLevel::Warn,
                        &format!(
                            "FFmpeg exited early (attempt={attempt}, hdr=zscale, encoded={encoded_secs:.1}s); bypassing HDR tone-map. stderr=[{tail_summary}]"
                        ),
                    );
                    attempt_spec.media.is_hdr10 = false;
                    attempt_spec.media.is_hlg = false;
                    attempt_spec.media.is_dovi_p5 = false;
                    hdr_fallback_stage.store(2, Ordering::Release);
                    attempt_spec.aligned_start_secs = aligned_start_secs + encoded_secs;
                    continue;
                }
                if matches!(
                    attempt_spec.encoder,
                    StreamEncoderKind::HevcNvenc | StreamEncoderKind::H264Nvenc
                ) && attempt_spec.nvenc_bframes
                {
                    log_host(
                        &logger,
                        epilod_core::logging::LogLevel::Warn,
                        &format!(
                            "FFmpeg exited early (attempt={attempt}, encoder={:?}, nvenc_bframes=true, encoded={encoded_secs:.1}s); disabling NVENC B-frames. stderr=[{tail_summary}]",
                            attempt_spec.encoder
                        ),
                    );
                    attempt_spec.nvenc_bframes = false;
                    attempt_spec.aligned_start_secs = aligned_start_secs + encoded_secs;
                    continue;
                }
                if matches!(
                    attempt_spec.encoder,
                    StreamEncoderKind::HevcNvenc | StreamEncoderKind::H264Nvenc
                ) && attempt_spec.nvenc_tier != NvencQualityTier::Compat
                {
                    log_host(
                        &logger,
                        epilod_core::logging::LogLevel::Warn,
                        &format!(
                            "FFmpeg exited early (attempt={attempt}, encoder={:?}, nvenc_tier={:?}, encoded={encoded_secs:.1}s); stepping down to Compat. stderr=[{tail_summary}]",
                            attempt_spec.encoder, attempt_spec.nvenc_tier
                        ),
                    );
                    attempt_spec.nvenc_tier = NvencQualityTier::Compat;
                    attempt_spec.aligned_start_secs = aligned_start_secs + encoded_secs;
                    continue;
                }
                if let Some(fb) = attempt_spec.encoder.fallback() {
                    log_host(
                        &logger,
                        epilod_core::logging::LogLevel::Warn,
                        &format!(
                            "FFmpeg exited early (attempt={attempt}, encoder={:?}, encoded={encoded_secs:.1}s); falling back to {fb:?}. stderr=[{tail_summary}]",
                            attempt_spec.encoder
                        ),
                    );
                    attempt_spec.encoder = fb;
                    *fallback_encoder.lock().unwrap_or_else(|e| e.into_inner()) = Some(fb);
                    d3d11va_disabled.store(true, Ordering::Release);
                    attempt_spec.aligned_start_secs = aligned_start_secs + encoded_secs;
                    continue;
                }
                log_host(
                    &logger,
                    epilod_core::logging::LogLevel::Warn,
                    &format!(
                        "FFmpeg exited early with no fallback left (attempt={attempt}, encoder={:?}, encoded={encoded_secs:.1}s). stderr=[{tail_summary}]",
                        attempt_spec.encoder
                    ),
                );
                break;
            }
        });

        session.pump_task = Some(task);
        Ok(())
    }
}

/// Caps peer-reported `UploadProbeAck.received_bytes` to the maximum bytes actually sent
/// (`sent_pkts * 1_100`) using overflow-safe arithmetic so a forged ack cannot inflate
/// `measured_upload_kbps`.
#[cfg(test)]
pub(crate) fn bound_upload_probe_acked_bytes(
    prev_acked: u32,
    received_bytes: u32,
    sent_pkts: u16,
) -> u32 {
    let max_acked_bytes = (sent_pkts as u32).saturating_mul(1_100);
    prev_acked
        .saturating_add(received_bytes)
        .min(max_acked_bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn o16b_p1_av1_fallback_state_machine_retry_and_stale_gen() {
        let state = AtomicU8::new(AV1_FB_IDLE);

        // 1. Only one caller can claim IN_FLIGHT.
        assert!(try_claim_av1_fallback(&state));
        assert!(!try_claim_av1_fallback(&state));
        assert_eq!(state.load(Ordering::Acquire), AV1_FB_IN_FLIGHT);

        // 2. Failed transition resets to IDLE, permitting a safe retry.
        finish_av1_fallback(&state, false);
        assert_eq!(state.load(Ordering::Acquire), AV1_FB_IDLE);
        assert!(try_claim_av1_fallback(&state));

        // 3. Successful transition moves to COMPLETED and stays permanently one-shot.
        finish_av1_fallback(&state, true);
        assert_eq!(state.load(Ordering::Acquire), AV1_FB_COMPLETED);
        assert!(!try_claim_av1_fallback(&state));
    }

    #[test]
    fn o16b_phase2_av1_to_hevc_transition_and_mixed_peer_scenarios() {
        // 1. One-shot Av1Nvenc -> HevcNvenc transition & duplicate suppression.
        let mut fb: Option<StreamEncoderKind> = None;
        let prev = begin_av1_fallback_transition(StreamEncoderKind::Av1Nvenc, &mut fb);
        assert_eq!(prev, Some(None));
        assert_eq!(fb, Some(StreamEncoderKind::HevcNvenc));
        assert_eq!(
            begin_av1_fallback_transition(StreamEncoderKind::Av1Nvenc, &mut fb),
            None
        );
        // Rollback on failure restores exact previous state.
        fb = prev.unwrap();
        assert_eq!(fb, None);
        // Non-AV1 sessions (HEVC / Libx265 / Libx264) are untouched.
        let mut hevc_fb = None;
        assert_eq!(
            begin_av1_fallback_transition(StreamEncoderKind::HevcNvenc, &mut hevc_fb),
            None
        );
        assert_eq!(hevc_fb, None);
        let mut x265_fb = None;
        assert_eq!(
            begin_av1_fallback_transition(StreamEncoderKind::Libx265, &mut x265_fb),
            None
        );
        assert_eq!(x265_fb, None);

        // 2. Full mixed-viewer matrix via PeerCapsRegistry.
        let mut reg = epilod_core::p2p_stream::PeerCapsRegistry::new();
        let va = vec!["va".to_string()];
        let vab = vec!["va".to_string(), "vb".to_string()];
        let av1_bits = epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS
            | epilod_core::p2p_stream::CAP_VIEWER_AV1;

        // Unknown capability fails closed.
        assert!(should_fallback_av1_to_hevc(true, &va, &reg, 1_000, 8_000));
        // All viewers support AV1 -> stay on AV1.
        reg.upsert("va", av1_bits, 0, 1_000);
        assert!(!should_fallback_av1_to_hevc(true, &va, &reg, 1_500, 8_000));
        // New non-AV1 viewer joins -> fallback to HEVC.
        reg.upsert(
            "vb",
            epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS,
            0,
            2_000,
        );
        assert!(should_fallback_av1_to_hevc(true, &vab, &reg, 2_000, 8_000));
        // Rapid burst of updates ending with both AV1-capable -> eligible.
        reg.upsert("vb", av1_bits, 0, 2_100);
        assert!(!should_fallback_av1_to_hevc(true, &vab, &reg, 2_100, 8_000));
        // Viewer withdraws AV1 after runtime decode error -> immediate fallback.
        reg.upsert(
            "vb",
            epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS,
            0,
            2_200,
        );
        assert!(should_fallback_av1_to_hevc(true, &vab, &reg, 2_200, 8_000));
        // Viewer disconnects -> remaining AV1-capable viewer stays eligible.
        assert!(!should_fallback_av1_to_hevc(true, &va, &reg, 2_300, 8_000));
        // Once fallback completed (is_av1_active=false), no further fallback loop.
        assert!(!should_fallback_av1_to_hevc(
            false, &vab, &reg, 2_400, 8_000
        ));
    }

    #[test]
    fn o16b_av1_nvenc_args_tags_fallback_chain_and_mixed_peer_gate() {
        // 1. Encoder metadata and full fallback chain.
        assert_eq!(StreamEncoderKind::Av1Nvenc.ffmpeg_name(), "av1_nvenc");
        assert!(StreamEncoderKind::Av1Nvenc.is_av1());
        assert!(!StreamEncoderKind::Av1Nvenc.is_hevc());
        assert_eq!(
            StreamEncoderKind::Av1Nvenc.fallback(),
            Some(StreamEncoderKind::HevcNvenc)
        );
        assert_eq!(
            StreamEncoderKind::HevcNvenc.fallback(),
            Some(StreamEncoderKind::H264Nvenc)
        );
        assert_eq!(
            StreamEncoderKind::H264Nvenc.fallback(),
            Some(StreamEncoderKind::Libx264)
        );
        assert_eq!(
            StreamEncoderKind::Libx265.fallback(),
            Some(StreamEncoderKind::Libx264)
        );

        // 2. Three-way codec tags.
        assert_eq!(codec_tag_for_encoder(StreamEncoderKind::Av1Nvenc), "av01");
        assert_eq!(codec_tag_for_encoder(StreamEncoderKind::HevcNvenc), "hev1");
        assert_eq!(codec_tag_for_encoder(StreamEncoderKind::Libx265), "hev1");
        assert_eq!(codec_tag_for_encoder(StreamEncoderKind::H264Nvenc), "avc3");
        assert_eq!(codec_tag_for_encoder(StreamEncoderKind::Libx264), "avc3");

        // 3. Verified O16b Phase 1 FFmpeg arguments (8-bit SDR closed fixed-grid fMP4).
        let av1_args = build_ffmpeg_args(&FfmpegCommandSpec {
            input_path: PathBuf::from("movie.mkv"),
            mode: HostEncodeMode::Transcode,
            encoder: StreamEncoderKind::Av1Nvenc,
            use_d3d11va_decode: false,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::HqMultipass,
            nvenc_bframes: true,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(24000, 1001),
            audio_ff_index: None,
            audio_only_tee_port: None,
            media: ProbedMediaInfo {
                has_video: true,
                width: 1280,
                height: 720,
                ..Default::default()
            },
        })
        .join(" ");
        assert!(av1_args.contains("-c:v av1_nvenc"), "got: {av1_args}");
        assert!(av1_args.contains("-preset p5"), "got: {av1_args}");
        assert!(av1_args.contains("-no-scenecut 1"), "got: {av1_args}");
        assert!(av1_args.contains("-tag:v av01"), "got: {av1_args}");
        assert!(av1_args.contains("-g 72 -keyint_min 72"), "got: {av1_args}");
        assert!(
            av1_args.contains("-bsf:v dump_extra=freq=keyframe"),
            "got: {av1_args}"
        );
        assert!(
            av1_args.contains("-flags +global_header"),
            "got: {av1_args}"
        );
        assert!(!av1_args.contains("-spatial-aq"), "got: {av1_args}");
        assert!(!av1_args.contains("-bf 2"), "got: {av1_args}");

        // 4. Fail-closed mixed-capability peer gate.
        let mut reg = epilod_core::p2p_stream::PeerCapsRegistry::new();
        let peers_a = vec!["va".to_string()];
        let peers_ab = vec!["va".to_string(), "vb".to_string()];
        assert!(should_fallback_av1_to_hevc(
            true, &peers_a, &reg, 1_000, 8_000
        ));
        reg.upsert(
            "va",
            epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS
                | epilod_core::p2p_stream::CAP_VIEWER_AV1,
            0,
            1_000,
        );
        assert!(!should_fallback_av1_to_hevc(
            true, &peers_a, &reg, 2_000, 8_000
        ));
        assert!(should_fallback_av1_to_hevc(
            true, &peers_ab, &reg, 2_000, 8_000
        ));
        reg.upsert(
            "vb",
            epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS,
            0,
            2_000,
        );
        assert!(should_fallback_av1_to_hevc(
            true, &peers_ab, &reg, 2_000, 8_000
        ));
        reg.upsert("vb", epilod_core::p2p_stream::CAP_VIEWER_AV1, 0, 2_000);
        assert!(!should_fallback_av1_to_hevc(
            true, &peers_ab, &reg, 2_000, 8_000
        ));
        assert!(should_fallback_av1_to_hevc(
            true, &peers_ab, &reg, 10_001, 8_000
        ));
        assert!(!should_fallback_av1_to_hevc(
            false, &peers_ab, &reg, 10_001, 8_000
        ));
    }

    #[test]
    fn o16a_libx265_eligibility_pools_args_and_fallback_chain() {
        assert_eq!(StreamEncoderKind::Libx265.ffmpeg_name(), "libx265");
        assert!(StreamEncoderKind::Libx265.is_hevc());
        assert_eq!(
            StreamEncoderKind::Libx265.fallback(),
            Some(StreamEncoderKind::Libx264)
        );
        // Hardware preference & fallbacks remain unchanged.
        assert_eq!(
            StreamEncoderKind::HevcNvenc.fallback(),
            Some(StreamEncoderKind::H264Nvenc)
        );
        assert_eq!(
            StreamEncoderKind::H264Nvenc.fallback(),
            Some(StreamEncoderKind::Libx264)
        );
        assert_eq!(StreamEncoderKind::Libx264.fallback(), None);

        // Eligibility at None / 3 / 4 / 5 / 6+ logical processors.
        assert_eq!(select_libx265_pools(None, 420), None);
        assert_eq!(select_libx265_pools(Some(3), 420), None);
        assert_eq!(select_libx265_pools(Some(4), 420), Some(2));
        assert_eq!(select_libx265_pools(Some(4), 750), Some(2));
        assert_eq!(select_libx265_pools(Some(4), 1200), None);
        assert_eq!(select_libx265_pools(Some(5), 420), None);
        assert_eq!(select_libx265_pools(Some(5), 750), None);
        assert_eq!(select_libx265_pools(Some(6), 420), Some(4));
        assert_eq!(select_libx265_pools(Some(6), 750), Some(4));
        assert_eq!(select_libx265_pools(Some(6), 1200), Some(4));
        assert_eq!(select_libx265_pools(Some(20), 1200), Some(4));

        // Probe failure -> Libx264; session cap downgrades 4-LP 1200k -> Libx264.
        assert_eq!(
            resolve_software_encoder(false, Some(8), 750),
            StreamEncoderKind::Libx264
        );
        assert_eq!(
            resolve_software_encoder(true, Some(8), 750),
            StreamEncoderKind::Libx265
        );
        assert_eq!(
            resolve_initial_session_encoder(StreamEncoderKind::Libx265, Some(4), 1200),
            StreamEncoderKind::Libx264
        );
        assert_eq!(
            resolve_initial_session_encoder(StreamEncoderKind::HevcNvenc, Some(4), 1200),
            StreamEncoderKind::HevcNvenc
        );

        // Explicit closed-GOP, fixed-grid, pool-capped x265-params.
        let p2 = format_x265_params(72, 810, 525, 2);
        assert_eq!(
            p2,
            "keyint=72:min-keyint=72:scenecut=0:open-gop=0:repeat-headers=1:vbv-maxrate=810:vbv-bufsize=525:bframes=2:rc-lookahead=10:pools=2:log-level=error"
        );
        let p4 = format_x265_params(72, 1800, 3000, 4);
        assert!(p4.contains("pools=4"));
        assert!(p4.contains("vbv-maxrate=1800:vbv-bufsize=3000"));

        // build_ffmpeg_args emits libx265, hev1, forced-idr, fixed-grid GOP, and dump_extra.
        let args = build_ffmpeg_args(&FfmpegCommandSpec {
            input_path: PathBuf::from("movie.mkv"),
            mode: HostEncodeMode::Transcode,
            encoder: StreamEncoderKind::Libx265,
            use_d3d11va_decode: false,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Balanced,
            nvenc_bframes: false,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(24000, 1001),
            audio_ff_index: None,
            audio_only_tee_port: None,
            media: ProbedMediaInfo {
                has_video: true,
                width: 1280,
                height: 720,
                ..Default::default()
            },
        })
        .join(" ");
        assert!(args.contains("-c:v libx265"), "got: {args}");
        assert!(args.contains("-preset veryfast"), "got: {args}");
        assert!(args.contains("-forced-idr 1"), "got: {args}");
        assert!(args.contains("-tag:v hev1"), "got: {args}");
        assert!(args.contains("-g 72 -keyint_min 72"), "got: {args}");
        assert!(
            args.contains("-bsf:v dump_extra=freq=keyframe"),
            "got: {args}"
        );
        assert!(
            args.contains(
                "-x265-params keyint=72:min-keyint=72:scenecut=0:open-gop=0:repeat-headers=1"
            ),
            "got: {args}"
        );
        assert!(!args.contains("-no-scenecut"), "got: {args}");
        assert!(!args.contains("-spatial-aq"), "got: {args}");
    }

    #[test]
    fn o16a_p1_fallback_transition_and_abr_eligibility_regressions() {
        // 1. Transition helper recognizes active Libx265 and rejects duplicate transitions.
        let mut fb: Option<StreamEncoderKind> = None;
        let prev = begin_libx265_fallback_transition(StreamEncoderKind::Libx265, &mut fb);
        assert_eq!(prev, Some(None));
        assert_eq!(fb, Some(StreamEncoderKind::Libx264));
        // Duplicate call while already Libx264 must return None.
        assert_eq!(
            begin_libx265_fallback_transition(StreamEncoderKind::Libx265, &mut fb),
            None
        );
        // Hardware session is untouched.
        let mut hw_fb: Option<StreamEncoderKind> = None;
        assert_eq!(
            begin_libx265_fallback_transition(StreamEncoderKind::HevcNvenc, &mut hw_fb),
            None
        );
        assert_eq!(hw_fb, None);
        // Rollback restores exact previous state if seek_internal fails.
        fb = prev.unwrap();
        assert_eq!(fb, None);

        // 2. ABR eligibility checks across 4/5/6+/None logical processors.
        assert!(!should_fallback_libx265_on_bitrate(
            StreamEncoderKind::Libx265,
            Some(4),
            750
        ));
        assert!(should_fallback_libx265_on_bitrate(
            StreamEncoderKind::Libx265,
            Some(4),
            1200
        ));
        assert!(should_fallback_libx265_on_bitrate(
            StreamEncoderKind::Libx265,
            Some(5),
            420
        ));
        assert!(!should_fallback_libx265_on_bitrate(
            StreamEncoderKind::Libx265,
            Some(6),
            1200
        ));
        assert!(should_fallback_libx265_on_bitrate(
            StreamEncoderKind::Libx265,
            None,
            420
        ));
        assert!(!should_fallback_libx265_on_bitrate(
            StreamEncoderKind::HevcNvenc,
            Some(4),
            1200
        ));
    }

    #[test]
    fn o16a_libx265_speed_watchdog_deterministic_state_machine() {
        let mut wd = Libx265SpeedWatchdog::new(1_000);

        // Startup grace (4_000ms) suppresses even very low speed.
        assert!(!wd.observe(true, false, false, 1_500, 1, 400));
        assert!(!wd.observe(true, false, false, 4_999, 2, 400));

        // Non-Libx265 / stopping / backpressured always suppress.
        assert!(!wd.observe(false, false, false, 6_000, 3, 400));
        assert!(!wd.observe(true, true, false, 6_000, 3, 400));
        assert!(!wd.observe(true, false, true, 6_000, 3, 400));

        // Single low sample starts the window but does not trigger.
        assert!(!wd.observe(true, false, false, 6_000, 3, 800));
        // Stale sample (same seq) or missing sample (seq=0) never triggers.
        assert!(!wd.observe(true, false, false, 12_000, 3, 800));
        assert!(!wd.observe(true, false, false, 13_000, 0, 800));

        // Recovery >= 1.0x resets the sustained window.
        assert!(!wd.observe(true, false, false, 13_500, 4, 1_000));
        assert!(!wd.observe(true, false, false, 14_000, 5, 850));
        assert!(!wd.observe(true, false, false, 18_999, 6, 850));

        // Reaching 5_000ms continuously triggers exactly once.
        assert!(wd.observe(true, false, false, 19_000, 7, 850));
        assert!(!wd.observe(true, false, false, 25_000, 8, 500));
    }

    #[test]
    fn o13_host_advert_throttle_deterministic_cases_a_through_k() {
        use epilod_core::p2p_stream::{
            DIRECT_SWARM_ADVERT_INTERVAL_MS, MIRROR_DISCONNECT_DEMOTE_MS,
        };

        const {
            assert!(
                DIRECT_SWARM_ADVERT_INTERVAL_MS < MIRROR_DISCONNECT_DEMOTE_MS,
                "DIRECT_SWARM_ADVERT_INTERVAL_MS must be < MIRROR_DISCONNECT_DEMOTE_MS"
            );
        }

        let mut t = HostAdvertThrottle::new();

        // Case A: First eligible advert emits immediately and records state.
        assert!(t.should_emit(1_000, 1, false, true, 1, 0x05, 0));
        assert_eq!(t.last_sent, Some((1_000, 1, 0x05)));
        assert_eq!(t.last_base, Some(0));

        // Case B: Repeated eligible adverts at +1_000ms and +1_999ms are suppressed.
        assert!(!t.should_emit(2_000, 1, false, true, 1, 0x05, 0));
        assert!(!t.should_emit(2_999, 1, false, true, 1, 0x05, 0));
        assert_eq!(t.last_sent, Some((1_000, 1, 0x05)));

        // Case C: Eligible advert at exactly +2_000ms emits and refreshes timestamp.
        assert!(t.should_emit(3_000, 1, false, true, 1, 0x05, 0));
        assert_eq!(t.last_sent, Some((3_000, 1, 0x05)));

        // Case D: Two direct peers bypass throttling and update state (Case J).
        assert!(t.should_emit(3_500, 2, false, false, 1, 0x05, 0));
        assert_eq!(t.last_sent, Some((3_500, 1, 0x05)));
        assert_eq!(t.last_base, Some(0));
        // Transition back to 1 eligible peer respects the timestamp recorded by the bypass send.
        assert!(!t.should_emit(4_500, 1, false, true, 1, 0x05, 0));
        assert!(!t.should_emit(5_499, 1, false, true, 1, 0x05, 0));
        assert!(t.should_emit(5_500, 1, false, true, 1, 0x05, 0));

        // Case E: Active relay route bypasses throttling and updates state (Case J).
        assert!(t.should_emit(6_000, 1, true, true, 1, 0x05, 0));
        assert_eq!(t.last_sent, Some((6_000, 1, 0x05)));
        assert!(!t.should_emit(7_000, 1, false, true, 1, 0x05, 0));

        // Case F: Unconfirmed init / recovery bypasses throttling and updates state (Case J).
        assert!(t.should_emit(7_200, 1, false, false, 1, 0x05, 0));
        assert_eq!(t.last_sent, Some((7_200, 1, 0x05)));
        assert!(!t.should_emit(8_200, 1, false, true, 1, 0x05, 0));

        // Case G: Epoch change emits immediately and records new epoch.
        assert!(t.should_emit(8_400, 1, false, true, 2, 0x05, 0));
        assert_eq!(t.last_sent, Some((8_400, 2, 0x05)));
        assert!(!t.should_emit(9_400, 1, false, true, 2, 0x05, 0));

        // Case H: Flags change emits immediately and records new flags.
        assert!(t.should_emit(9_600, 1, false, true, 2, 0x07, 0));
        assert_eq!(t.last_sent, Some((9_600, 2, 0x07)));
        assert!(!t.should_emit(10_600, 1, false, true, 2, 0x07, 0));

        // Case I: Segment-base change emits immediately and records new base.
        assert!(t.should_emit(10_800, 1, false, true, 2, 0x07, 1));
        assert_eq!(t.last_sent, Some((10_800, 2, 0x07)));
        assert_eq!(t.last_base, Some(1));
        assert!(!t.should_emit(11_800, 1, false, true, 2, 0x07, 1));

        // Case J (zero peers): emits true without mutating last_sent / last_base.
        let prev_sent = t.last_sent;
        let prev_base = t.last_base;
        assert!(t.should_emit(11_900, 0, false, false, 2, 0x07, 2));
        assert_eq!(t.last_sent, prev_sent);
        assert_eq!(t.last_base, prev_base);

        // Case K: Backwards timestamp saturates safely via saturating_sub (no panic, no spurious emit).
        assert!(!t.should_emit(9_000, 1, false, true, 2, 0x07, 1));
        assert_eq!(t.last_sent, prev_sent);
    }

    #[test]
    fn normalize_path_strips_verbatim_prefix_for_short_paths() {
        let p = PathBuf::from(r"\\?\D:\Movies\film.mkv");
        assert_eq!(normalize_ffmpeg_input_path(&p), r"D:\Movies\film.mkv");
    }

    #[test]
    fn keyframes_to_seg_durations_and_seek_snapping_work() {
        let kfs = vec![0.0, 2.5, 7.5, 11.0];
        let durs = keyframes_to_seg_durations(&kfs, Some(15.2));
        assert_eq!(durs.len(), 4);
        assert!((durs[0] - 2.5).abs() < 1e-6);
        assert!((durs[1] - 5.0).abs() < 1e-6);
        assert!((durs[2] - 3.5).abs() < 1e-6);
        assert!((durs[3] - 4.2).abs() < 1e-6);

        assert_eq!(snap_seek_to_keyframe(&kfs, 0.0), (0, 0.0));
        assert_eq!(snap_seek_to_keyframe(&kfs, 7.4), (1, 2.5));
        assert_eq!(snap_seek_to_keyframe(&kfs, 7.5), (2, 7.5));
        assert_eq!(snap_seek_to_keyframe(&kfs, 12.0), (3, 11.0));
    }

    #[test]
    fn compute_encoded_ahead_secs_releases_backpressure_as_playhead_advances() {
        assert!((compute_encoded_ahead_secs(0.0, 120.0, 0.0) - 120.0).abs() < 1e-6);
        assert!((compute_encoded_ahead_secs(0.0, 120.0, 30.0) - 90.0).abs() < 1e-6);
        assert!((compute_encoded_ahead_secs(0.0, 120.0, 150.0) - 0.0).abs() < 1e-6);
        assert!((compute_encoded_ahead_secs(2700.0, 120.0, 2745.0) - 75.0).abs() < 1e-6);
    }

    #[test]
    fn build_ffmpeg_args_transcode_respects_gpu_flags_bt709_cfr_gop_and_no_output_ts_offset() {
        let spec = FfmpegCommandSpec {
            input_path: PathBuf::from(r"\\?\D:\Movies\film.mkv"),
            mode: HostEncodeMode::Transcode,
            encoder: StreamEncoderKind::HevcNvenc,
            use_d3d11va_decode: true,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: 950,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 2699.697,
            grid: compute_transcode_grid(24_000, 1_001),
            audio_ff_index: Some(2),
            audio_only_tee_port: None,
            media: ProbedMediaInfo {
                has_video: true,
                video_codec: Some("hevc".into()),
                width: 1920,
                height: 1080,
                pix_fmt: Some("yuv420p".into()),
                has_audio: true,
                audio_channels: 6,
                audio_lang: Some("jpn".into()),
                ..Default::default()
            },
        };
        let args = build_ffmpeg_args(&spec);
        let joined = args.join(" ");
        assert!(joined.contains("-hwaccel d3d11va"));
        assert!(!joined.contains("-hwaccel_output_format"));
        assert!(!joined.contains("-output_ts_offset"));
        assert!(!joined.contains("-crf "));
        assert!(joined.contains("-rc vbr -cq 0 -no-scenecut 1"));
        assert!(joined.contains("-map 0:V:0 -map 0:2?"));
        assert!(joined.contains("-color_primaries bt709"));
        assert!(joined.contains("-r 24000/1001 -g 72 -keyint_min 72"));
        assert!(joined.contains("-video_track_timescale 24000"));
        assert!(joined.contains("-ar 48000 -b:a 64k"));
        assert!(joined.contains("pan=stereo|"));
        assert!(!joined.contains("dynaudnorm"));
        assert!(joined.contains("-flags +global_header"));
        assert!(joined.ends_with(" pipe:1"));
    }

    #[test]
    fn build_ffmpeg_args_libx264_omits_zerolatency_and_smart_remux_uses_noaccurate_seek() {
        let mut spec = FfmpegCommandSpec {
            input_path: PathBuf::from(r"D:\Movies\show.mp4"),
            mode: HostEncodeMode::Transcode,
            encoder: StreamEncoderKind::Libx264,
            use_d3d11va_decode: false,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: 900,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(25, 1),
            audio_ff_index: None,
            audio_only_tee_port: None,
            media: ProbedMediaInfo {
                has_video: true,
                has_audio: false,
                ..Default::default()
            },
        };
        let args = build_ffmpeg_args(&spec).join(" ");
        assert!(args.contains("-crf 24 -sc_threshold 0"));
        assert!(!args.contains("zerolatency"));
        assert!(!args.contains("-c:a libopus"));

        spec.mode = HostEncodeMode::SmartRemux;
        spec.aligned_start_secs = 120.0;
        let remux = build_ffmpeg_args(&spec).join(" ");
        assert!(remux.contains("-ss 120.050 -noaccurate_seek"));
        assert!(remux.contains("-c:v copy"));
    }

    #[test]
    fn parses_ffmpeg_probe_stderr_hdr_dv_and_speed() {
        let stderr = r#"
  Duration: 01:42:10.50, start: 0.000000, bitrate: 4520 kb/s
  Stream #0:0(eng): Video: hevc (Main 10), yuv420p10le(tv, bt2020nc/bt2020/smpte2084), 3840x2160, 23.98 fps, 23.98 tbr
  Stream #0:1(eng): Video: mjpeg, yuvj420p, 600x900 (attached pic)
  Stream #0:2(eng): Audio: eac3, 48000 Hz, 5.1(side), 640 kb/s
  DOVI configuration record: version: 1.0, profile: 5
"#;
        let info = parse_ffmpeg_probe_stderr(stderr);
        assert!((info.duration_secs.unwrap() - 6130.5).abs() < 0.01);
        assert_eq!(info.total_bitrate_kbps, Some(4520));
        assert!(info.has_video);
        assert_eq!(info.width, 3840);
        assert_eq!(info.height, 2160);
        assert_eq!(info.fps_num, 24_000);
        assert_eq!(info.fps_den, 1_001);
        assert!(info.is_hdr10);
        assert!(info.is_dovi_p5);
        assert!(info.has_audio);
        assert_eq!(info.audio_channels, 6);
        assert_eq!(info.audio_bitrate_kbps, Some(640));
        assert!((parse_ffmpeg_speed("frame=120 speed=3.45x").unwrap() - 3.45).abs() < 1e-6);
    }

    #[tokio::test]
    async fn real_ffmpeg_fmp4_pipe_silent_anamorphic_44100_and_tfdt_seek() {
        let ffmpeg = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("mpv")
            .join("ffmpeg.exe");
        if !ffmpeg.is_file() {
            // Gracefully skip on CI runners without bundled ffmpeg.exe
            return;
        }
        let mut cmd = Command::new(&ffmpeg);
        cmd.args([
            "-hide_banner",
            "-nostdin",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=720x480:rate=24000/1001:duration=6,setsar=32/27",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=44100:duration=6",
            "-map",
            "0:V:0",
            "-map",
            "1:a:0",
            "-vf",
            "scale='min(1280,trunc(oh*dar/2)*2)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,format=nv12",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-colorspace",
            "bt709",
            "-color_range",
            "tv",
            "-fps_mode",
            "cfr",
            "-r",
            "24000/1001",
            "-g",
            "72",
            "-keyint_min",
            "72",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-sc_threshold",
            "0",
            "-video_track_timescale",
            "24000",
            "-c:a",
            "libopus",
            "-ar",
            "48000",
            "-b:a",
            "64k",
            "-avoid_negative_ts",
            "make_zero",
            "-f",
            "mp4",
            "-movflags",
            "frag_keyframe+empty_moov+default_base_moof",
            "-flags",
            "+global_header",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let out = cmd.output().await.expect("ffmpeg run failed");
        assert!(out.status.success());

        let mut splitter = Fmp4StreamSplitter::new();
        let chunks = splitter.push(&out.stdout).expect("fMP4 split failed");
        let mut got_init = None;
        let mut segs = Vec::new();
        for c in chunks {
            match c {
                Fmp4Chunk::Init(b) => got_init = Some(b),
                Fmp4Chunk::Segment(b) => segs.push(b),
            }
        }
        let init = got_init.expect("missing init.mp4");
        let ts = parse_init_track_timescales(&init).expect("failed parsing timescales");
        assert_eq!(ts.len(), 2);
        assert!(
            segs.len() >= 2,
            "expected >= 2 segments, got {}",
            segs.len()
        );

        // Shift first segment to 2699.697s and verify dual-traf in-place tfdt update
        let pts = shift_moof_tfdt_in_place(&mut segs[0], &ts, 2699.697)
            .expect("tfdt shift failed")
            .expect("no traf shifted");
        assert!(
            (pts - 2699.697).abs() < 0.05,
            "unexpected shifted pts={pts}"
        );
    }

    #[test]
    fn build_ffmpeg_args_audio_only_tee_branch_uses_select_a_and_loopback_tcp() {
        let spec = FfmpegCommandSpec {
            input_path: PathBuf::from(r"D:\Movies\film.mkv"),
            mode: HostEncodeMode::Transcode,
            encoder: StreamEncoderKind::Libx264,
            use_d3d11va_decode: false,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(24, 1),
            audio_ff_index: None,
            audio_only_tee_port: Some(45_678),
            media: ProbedMediaInfo {
                has_video: true,
                has_audio: true,
                audio_channels: 2,
                ..Default::default()
            },
        };
        let args = build_ffmpeg_args(&spec).join(" ");
        assert!(args.contains("-f tee"));
        assert!(args.contains("pipe:1|[f=mp4:movflags=frag_keyframe+empty_moov+default_base_moof:frag_duration=3000000:select=a]tcp://127.0.0.1:45678"));
    }

    #[test]
    fn build_ffmpeg_args_audio_only_maps_audio_stream_and_uses_3s_frag_duration() {
        let spec = FfmpegCommandSpec {
            input_path: PathBuf::from(r"D:\Movies\film.mkv"),
            mode: HostEncodeMode::AudioOnly,
            encoder: StreamEncoderKind::Libx264,
            use_d3d11va_decode: false,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: 96,
            max_width: 640,
            max_height: 360,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(24, 1),
            audio_ff_index: None,
            audio_only_tee_port: None,
            media: ProbedMediaInfo {
                has_video: true,
                has_audio: true,
                audio_channels: 2,
                ..Default::default()
            },
        };
        let args = build_ffmpeg_args(&spec).join(" ");
        assert!(args.contains("-map 0:a:0?"), "got: {args}");
        assert!(!args.contains("-map 0:0"), "must never map stream 0:0");
        assert!(args.contains("-frag_duration 3000000"), "got: {args}");
        assert!(
            !args.contains("frag_keyframe"),
            "must omit frag_keyframe for audio-only"
        );
    }

    #[tokio::test]
    async fn real_ffmpeg_fmp4_tee_audio_only_branch_tcp_listener_before_spawn() {
        let ffmpeg = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("mpv")
            .join("ffmpeg.exe");
        if !ffmpeg.is_file() {
            return;
        }
        // Always bind TcpListener BEFORE spawning ffmpeg -f tee.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind loopback tee listener");
        let port = listener.local_addr().unwrap().port();
        let tee_target = format!(
            "[f=mp4:movflags=frag_keyframe+empty_moov+default_base_moof]pipe:1|[f=mp4:movflags=frag_keyframe+empty_moov+default_base_moof:frag_duration=3000000:select=a]tcp://127.0.0.1:{port}"
        );

        let tcp_task = tokio::spawn(async move {
            let (mut sock, _) = tokio::time::timeout(Duration::from_secs(10), listener.accept())
                .await
                .expect("tee tcp accept timeout")
                .expect("tee tcp accept failed");
            let mut raw = Vec::new();
            let mut buf = vec![0u8; 8192];
            loop {
                match tokio::time::timeout(Duration::from_secs(10), sock.read(&mut buf)).await {
                    Ok(Ok(0)) | Err(_) => break,
                    Ok(Ok(n)) => raw.extend_from_slice(&buf[..n]),
                    Ok(Err(_)) => break,
                }
            }
            raw
        });

        let mut cmd = Command::new(&ffmpeg);
        cmd.args([
            "-hide_banner",
            "-nostdin",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x180:rate=24:duration=6",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=6",
            "-map",
            "0:V:0",
            "-map",
            "1:a:0",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-g",
            "72",
            "-keyint_min",
            "72",
            "-sc_threshold",
            "0",
            "-c:a",
            "libopus",
            "-ar",
            "48000",
            "-b:a",
            "64k",
            "-avoid_negative_ts",
            "make_zero",
            "-flags",
            "+global_header",
            "-f",
            "tee",
            &tee_target,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let out = cmd.output().await.expect("ffmpeg tee run failed");
        assert!(
            out.status.success(),
            "ffmpeg tee failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let audio_raw = tcp_task.await.expect("tcp reader task panicked");
        assert!(
            !audio_raw.is_empty(),
            "audio-only tee branch produced zero bytes"
        );

        let mut main_splitter = Fmp4StreamSplitter::new();
        let main_chunks = main_splitter.push(&out.stdout).expect("main split failed");
        let main_init = main_chunks
            .iter()
            .find_map(|c| match c {
                Fmp4Chunk::Init(b) => Some(b),
                _ => None,
            })
            .expect("missing main init");
        let main_segs = main_chunks
            .iter()
            .filter(|c| matches!(c, Fmp4Chunk::Segment(_)))
            .count();
        assert_eq!(parse_init_track_timescales(main_init).unwrap().len(), 2);
        assert!(main_segs >= 2, "expected >=2 main segs, got {main_segs}");

        let mut audio_splitter = Fmp4StreamSplitter::new();
        let audio_chunks = audio_splitter.push(&audio_raw).expect("audio split failed");
        let audio_init = audio_chunks
            .iter()
            .find_map(|c| match c {
                Fmp4Chunk::Init(b) => Some(b),
                _ => None,
            })
            .expect("missing audio init");
        let audio_segs = audio_chunks
            .iter()
            .filter(|c| matches!(c, Fmp4Chunk::Segment(_)))
            .count();
        assert_eq!(parse_init_track_timescales(audio_init).unwrap().len(), 1);
        assert!(audio_segs >= 2, "expected >=2 audio segs, got {audio_segs}");
        assert!(
            audio_raw.len() < out.stdout.len(),
            "audio-only ({}) must be smaller than video+audio ({})",
            audio_raw.len(),
            out.stdout.len()
        );
    }

    #[test]
    fn host_uplink_coordinator_cap_clears_vbr_overhead() {
        let target_kbps = 700u32;
        let coord = epilod_core::p2p_stream::HostUplinkCoordinator::new(
            (target_kbps as f64 * 3.0).max(2_500.0),
        );
        assert!(coord.global_cap_kbps() >= 2_500.0);
        assert!(coord.global_cap_kbps() > target_kbps as f64);
    }

    #[test]
    fn build_ffmpeg_args_strips_chapters_subs_data_and_supports_160k_abr_floor() {
        let base_media = ProbedMediaInfo {
            has_video: true,
            has_audio: true,
            video_codec: Some("hevc".into()),
            audio_codec: Some("eac3".into()),
            audio_bitrate_kbps: Some(640),
            audio_channels: 2,
            ..Default::default()
        };
        for mode in [
            HostEncodeMode::Transcode,
            HostEncodeMode::SmartRemux,
            HostEncodeMode::AudioOnly,
        ] {
            let spec = FfmpegCommandSpec {
                input_path: PathBuf::from(r"D:\Movies\film.mkv"),
                mode,
                encoder: StreamEncoderKind::HevcNvenc,
                use_d3d11va_decode: false,
                vulkan_libplacebo: false,
                nvenc_tier: NvencQualityTier::Compat,
                nvenc_bframes: false,
                target_kbps: 110,
                max_width: 426,
                max_height: 240,
                aligned_start_secs: 0.0,
                grid: compute_transcode_grid(24, 1),
                audio_ff_index: None,
                audio_only_tee_port: None,
                media: base_media.clone(),
            };
            let joined = build_ffmpeg_args(&spec).join(" ");
            assert!(
                joined.contains("-map_chapters -1 -sn -dn"),
                "missing chapter/subtitle strip for {:?}: {joined}",
                spec.mode
            );
            if matches!(spec.mode, HostEncodeMode::Transcode) {
                assert!(joined.contains("-b:v 110k"), "expected -b:v 110k: {joined}");
                assert!(joined.contains("-b:a 24k"), "expected -b:a 24k: {joined}");
                assert!(joined.contains("-rc cbr"), "expected -rc cbr: {joined}");
                assert!(
                    !joined.contains("-cq "),
                    "unexpected -cq at <=300k: {joined}"
                );
                assert!(
                    !joined.contains("-spatial-aq"),
                    "unexpected -spatial-aq at <=300k: {joined}"
                );
            }
        }
    }

    #[test]
    fn sequential_feeder_never_drops_early_segments_on_40_seg_burst() {
        let mut cache: std::collections::BTreeMap<u32, CachedHostSegment> =
            std::collections::BTreeMap::new();
        for i in 0..40u32 {
            cache.insert(i, (1, 3_003, [0u8; 32], [0u8; 64], vec![i as u8; 16]));
        }
        let mut next_send_seg: Option<u32> = Some(0);
        assert_eq!(
            select_next_segment_to_feed(false, true, &mut next_send_seg, &cache),
            None
        );
        assert_eq!(next_send_seg, Some(0));
        assert_eq!(
            select_next_segment_to_feed(true, false, &mut next_send_seg, &cache),
            None
        );
        assert_eq!(next_send_seg, Some(0));
        let mut delivered = Vec::new();
        while let Some(sidx) = select_next_segment_to_feed(true, true, &mut next_send_seg, &cache) {
            delivered.push(sidx);
        }
        assert_eq!(delivered, (0..40u32).collect::<Vec<_>>());
    }

    #[test]
    fn per_peer_send_queues_never_head_of_line_block_fast_peer() {
        let mut q = PerPeerSendQueues::new();
        let make_pkt =
            |seg_idx: u32, block_idx: u16| epilod_core::p2p_stream::StreamPacket::Block {
                session_id: [1u8; 16],
                epoch: 2,
                seg_idx,
                block_idx,
                total_blocks: 4,
                data: vec![0u8; 8],
            };
        q.push_back(
            QueuedHostBlock {
                peer: "slow".into(),
                epoch: 2,
                approx_bytes: 1000,
                pkt: make_pkt(0, 0),
            },
            None,
        );
        q.push_back(
            QueuedHostBlock {
                peer: "fast".into(),
                epoch: 2,
                approx_bytes: 1000,
                pkt: make_pkt(0, 1),
            },
            None,
        );
        // Also verify stale epoch drops silently
        q.push_back(
            QueuedHostBlock {
                peer: "fast".into(),
                epoch: 1,
                approx_bytes: 1000,
                pkt: make_pkt(0, 2),
            },
            None,
        );

        // Slow peer has no tokens; fast peer MUST still pop immediately.
        let popped = q
            .pop_next_ready(2, |peer, _| peer == "fast")
            .expect("fast pkt");
        assert_eq!(popped.peer, "fast");
        assert_eq!(popped.epoch, 2);

        // Stale epoch 1 packet for fast peer is skipped when checked.
        assert!(q.pop_next_ready(2, |peer, _| peer == "fast").is_none());
        // Slow peer's packet remains intact until slow peer has tokens.
        let slow_popped = q
            .pop_next_ready(2, |peer, _| peer == "slow")
            .expect("slow pkt");
        assert_eq!(slow_popped.peer, "slow");
        assert!(q.is_empty());
    }

    #[test]
    fn compute_lookahead_limits_banks_on_pause_and_caps_in_data_saver() {
        assert_eq!(compute_lookahead_limits(false, false), (30.0, 120.0));
        assert_eq!(compute_lookahead_limits(true, false), (90.0, 180.0));
        assert_eq!(compute_lookahead_limits(false, true), (20.0, 45.0));
        assert_eq!(compute_lookahead_limits(true, true), (20.0, 45.0));
    }

    #[test]
    fn progressive_deep_buffer_banking_and_smart_hold_fairness() {
        // Startup (< 10s) and post-ABR (< 6s) keep tight 6-seg lookahead.
        assert_eq!(
            compute_per_peer_lookahead_segs(false, false, 5_000, 99_000),
            6
        );
        assert_eq!(
            compute_per_peer_lookahead_segs(false, false, 20_000, 3_000),
            6
        );
        // Once settled, bank 40 segs (2 min) playing and 60 segs (3 min) paused.
        assert_eq!(
            compute_per_peer_lookahead_segs(false, false, 20_000, 10_000),
            40
        );
        assert_eq!(
            compute_per_peer_lookahead_segs(true, false, 20_000, 10_000),
            60
        );
        // Data saver always stays capped at 6 segs (18s).
        assert_eq!(
            compute_per_peer_lookahead_segs(true, true, 60_000, 60_000),
            6
        );

        // Intimate rooms (<= 3 viewers) hold for any starving peer regardless of strikes.
        assert!(evaluate_room_buffer_hold(2, &[(true, 5), (false, 0)]));
        assert!(evaluate_room_buffer_hold(
            3,
            &[(true, 3), (false, 0), (false, 0)]
        ));
        // Large rooms (>= 4 viewers) stop holding for 1 chronic dead link (strikes >= 2),
        // unless another viewer is also starving.
        assert!(!evaluate_room_buffer_hold(
            8,
            &[(true, 2), (false, 0), (false, 0), (false, 0)]
        ));
        assert!(evaluate_room_buffer_hold(
            8,
            &[(true, 1), (false, 0), (false, 0), (false, 0)]
        ));
        assert!(evaluate_room_buffer_hold(
            8,
            &[(true, 3), (true, 2), (false, 0), (false, 0)]
        ));
    }

    #[test]
    fn build_ffmpeg_args_enables_nvenc_spatial_aq_and_adaptive_x264_crf() {
        let base_media = ProbedMediaInfo {
            has_video: true,
            has_audio: true,
            audio_channels: 2,
            ..Default::default()
        };
        let nvenc_spec = FfmpegCommandSpec {
            input_path: PathBuf::from(r"D:\Movies\film.mkv"),
            mode: HostEncodeMode::Transcode,
            encoder: StreamEncoderKind::H264Nvenc,
            use_d3d11va_decode: false,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: 750,
            max_width: 854,
            max_height: 480,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(24, 1),
            audio_ff_index: None,
            audio_only_tee_port: None,
            media: base_media.clone(),
        };
        let nvenc_args = build_ffmpeg_args(&nvenc_spec).join(" ");
        assert!(!nvenc_args.contains("-spatial-aq"), "got: {nvenc_args}");
        assert!(!nvenc_args.contains("-aq-strength"), "got: {nvenc_args}");
        assert!(nvenc_args.contains("-no-scenecut 1"), "got: {nvenc_args}");
        assert!(!nvenc_args.contains("-bf 2"), "got: {nvenc_args}");
        assert!(
            nvenc_args.contains("-maxrate 810k -bufsize 525k"),
            "got: {nvenc_args}"
        );
        assert!(nvenc_args.contains("-tag:v avc3"), "got: {nvenc_args}");
        assert!(
            nvenc_args.contains("-bsf:v dump_extra=freq=keyframe"),
            "got: {nvenc_args}"
        );

        let hevc_spec = FfmpegCommandSpec {
            encoder: StreamEncoderKind::HevcNvenc,
            ..nvenc_spec.clone()
        };
        let hevc_args = build_ffmpeg_args(&hevc_spec).join(" ");
        assert!(hevc_args.contains("-tag:v hev1"), "got: {hevc_args}");
        assert!(
            hevc_args.contains("-bsf:v dump_extra=freq=keyframe"),
            "got: {hevc_args}"
        );

        let remux_spec = FfmpegCommandSpec {
            mode: HostEncodeMode::SmartRemux,
            ..nvenc_spec.clone()
        };
        let remux_args = build_ffmpeg_args(&remux_spec).join(" ");
        assert!(!remux_args.contains("-tag:v avc3"), "got: {remux_args}");
        assert!(
            !remux_args.contains("-bsf:v dump_extra=freq=keyframe"),
            "got: {remux_args}"
        );

        for (kbps, expected_crf) in [(80, "32"), (250, "29"), (420, "26"), (750, "24")] {
            let x264_spec = FfmpegCommandSpec {
                encoder: StreamEncoderKind::Libx264,
                target_kbps: kbps,
                ..nvenc_spec.clone()
            };
            let x264_args = build_ffmpeg_args(&x264_spec).join(" ");
            assert!(
                x264_args.contains(&format!("-crf {expected_crf}")),
                "expected -crf {expected_crf} for {kbps}k: {x264_args}"
            );
            assert!(x264_args.contains("-bf 2"), "expected -bf 2: {x264_args}");
        }

        // Ultra-low 80k/240p NVENC uses strict CBR, no -cq, no -spatial-aq, no -bf 2, and 24k Opus.
        let low_nvenc_spec = FfmpegCommandSpec {
            encoder: StreamEncoderKind::HevcNvenc,
            nvenc_tier: NvencQualityTier::Compat,
            target_kbps: 80,
            max_width: 426,
            max_height: 240,
            ..nvenc_spec.clone()
        };
        let low_nvenc_args = build_ffmpeg_args(&low_nvenc_spec).join(" ");
        assert!(low_nvenc_args.contains("-b:v 80k"), "got: {low_nvenc_args}");
        assert!(low_nvenc_args.contains("-rc cbr"), "got: {low_nvenc_args}");
        assert!(!low_nvenc_args.contains("-cq "), "got: {low_nvenc_args}");
        assert!(
            !low_nvenc_args.contains("-spatial-aq"),
            "got: {low_nvenc_args}"
        );
        assert!(!low_nvenc_args.contains("-bf 2"), "got: {low_nvenc_args}");
        assert!(low_nvenc_args.contains("-b:a 24k"), "got: {low_nvenc_args}");
        assert!(
            low_nvenc_args.contains("-application audio"),
            "got: {low_nvenc_args}"
        );
        assert!(
            low_nvenc_args.contains(":flags=lanczos"),
            "got: {low_nvenc_args}"
        );
        assert!(
            low_nvenc_args.contains("hqdn3d=1.2:1.2:3:3"),
            "got: {low_nvenc_args}"
        );

        // HqMultipass NVENC emits p5 + tune hq + multipass qres + rc-lookahead 20 + NO-AQ.
        let hq_low_spec = FfmpegCommandSpec {
            nvenc_tier: NvencQualityTier::HqMultipass,
            nvenc_bframes: false,
            target_kbps: 180,
            ..low_nvenc_spec.clone()
        };
        let hq_low_args = build_ffmpeg_args(&hq_low_spec).join(" ");
        assert!(
            hq_low_args.contains(
                "-preset p5 -tune hq -multipass qres -rc cbr -rc-lookahead 20 -no-scenecut 1"
            ),
            "got: {hq_low_args}"
        );
        assert!(
            hq_low_args.contains("-spatial-aq 1 -aq-strength 8"),
            "got: {hq_low_args}"
        );
        assert!(!hq_low_args.contains("-bf 2"), "got: {hq_low_args}");

        // O6-A v3: HEVC <= 900k keeps spatial-aq 1 (tight VBV, no -bf 2); HEVC > 900k uses NO-AQ + wide VBV + probe-gated -bf 2.
        let hevc_750_hq = build_ffmpeg_args(&FfmpegCommandSpec {
            encoder: StreamEncoderKind::HevcNvenc,
            nvenc_tier: NvencQualityTier::HqMultipass,
            nvenc_bframes: true,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            ..nvenc_spec.clone()
        })
        .join(" ");
        assert!(
            hevc_750_hq.contains("-spatial-aq 1 -aq-strength 8"),
            "got: {hevc_750_hq}"
        );
        assert!(
            hevc_750_hq.contains("-maxrate 810k -bufsize 525k"),
            "got: {hevc_750_hq}"
        );
        assert!(!hevc_750_hq.contains("-bf 2"), "got: {hevc_750_hq}");
        assert!(hevc_750_hq.contains("-no-scenecut 1"), "got: {hevc_750_hq}");

        let hevc_900_bal = build_ffmpeg_args(&FfmpegCommandSpec {
            encoder: StreamEncoderKind::HevcNvenc,
            nvenc_tier: NvencQualityTier::Balanced,
            nvenc_bframes: true,
            target_kbps: 900,
            max_width: 1280,
            max_height: 720,
            ..nvenc_spec.clone()
        })
        .join(" ");
        assert!(
            hevc_900_bal.contains("-spatial-aq 1"),
            "got: {hevc_900_bal}"
        );
        assert!(
            !hevc_900_bal.contains("-aq-strength"),
            "got: {hevc_900_bal}"
        );
        assert!(
            hevc_900_bal.contains("-maxrate 972k -bufsize 630k"),
            "got: {hevc_900_bal}"
        );
        assert!(!hevc_900_bal.contains("-bf 2"), "got: {hevc_900_bal}");

        let hevc_1200_hq = build_ffmpeg_args(&FfmpegCommandSpec {
            encoder: StreamEncoderKind::HevcNvenc,
            nvenc_tier: NvencQualityTier::HqMultipass,
            nvenc_bframes: true,
            target_kbps: 1200,
            max_width: 1280,
            max_height: 720,
            ..nvenc_spec.clone()
        })
        .join(" ");
        assert!(!hevc_1200_hq.contains("-spatial-aq"), "got: {hevc_1200_hq}");
        assert!(
            !hevc_1200_hq.contains("-aq-strength"),
            "got: {hevc_1200_hq}"
        );
        assert!(
            hevc_1200_hq.contains("-maxrate 1800k -bufsize 3000k"),
            "got: {hevc_1200_hq}"
        );
        assert!(hevc_1200_hq.contains("-bf 2"), "got: {hevc_1200_hq}");
        assert!(
            hevc_1200_hq.contains("-no-scenecut 1"),
            "got: {hevc_1200_hq}"
        );

        // Above 300k, hqdn3d is omitted so HD detail stays crisp.
        let hq_hd_spec = FfmpegCommandSpec {
            nvenc_tier: NvencQualityTier::HqMultipass,
            nvenc_bframes: false,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            ..nvenc_spec.clone()
        };
        let hq_hd_args = build_ffmpeg_args(&hq_hd_spec).join(" ");
        assert!(!hq_hd_args.contains("hqdn3d"), "got: {hq_hd_args}");
        assert!(!hq_hd_args.contains("-spatial-aq"), "got: {hq_hd_args}");
        assert!(!hq_hd_args.contains("-aq-strength"), "got: {hq_hd_args}");
        assert!(
            hq_hd_args.contains("-rc vbr -cq 0 -rc-lookahead 20 -no-scenecut 1"),
            "got: {hq_hd_args}"
        );
        assert!(
            hq_hd_args.contains("-maxrate 810k -bufsize 525k"),
            "got: {hq_hd_args}"
        );

        // O6-A: probe-gated -bf 2 + widened VBV active ONLY strictly above 900k NVENC VBR.
        let bf_750_args = build_ffmpeg_args(&FfmpegCommandSpec {
            nvenc_bframes: true,
            ..hq_hd_spec.clone()
        })
        .join(" ");
        assert!(!bf_750_args.contains("-bf 2"), "got: {bf_750_args}");
        assert!(
            bf_750_args.contains("-maxrate 810k -bufsize 525k"),
            "got: {bf_750_args}"
        );

        let bf_1200_args = build_ffmpeg_args(&FfmpegCommandSpec {
            nvenc_bframes: true,
            target_kbps: 1200,
            ..hq_hd_spec.clone()
        })
        .join(" ");
        assert!(bf_1200_args.contains("-bf 2"), "got: {bf_1200_args}");
        assert!(
            bf_1200_args.contains("-maxrate 1800k -bufsize 3000k"),
            "got: {bf_1200_args}"
        );

        let nobf_1200_args = build_ffmpeg_args(&FfmpegCommandSpec {
            nvenc_bframes: false,
            target_kbps: 1200,
            ..hq_hd_spec.clone()
        })
        .join(" ");
        assert!(!nobf_1200_args.contains("-bf 2"), "got: {nobf_1200_args}");

        let bf_ultra_low_args = build_ffmpeg_args(&FfmpegCommandSpec {
            nvenc_bframes: true,
            target_kbps: 250,
            ..low_nvenc_spec.clone()
        })
        .join(" ");
        assert!(
            !bf_ultra_low_args.contains("-bf 2"),
            "got: {bf_ultra_low_args}"
        );
        assert!(
            bf_ultra_low_args.contains("-maxrate 260k -bufsize 138k"),
            "got: {bf_ultra_low_args}"
        );

        let cbr_650_args = build_ffmpeg_args(&FfmpegCommandSpec {
            nvenc_bframes: true,
            target_kbps: 650,
            ..hq_hd_spec.clone()
        })
        .join(" ");
        assert!(cbr_650_args.contains("-rc cbr"), "got: {cbr_650_args}");
        assert!(
            cbr_650_args.contains("-maxrate 702k -bufsize 455k"),
            "got: {cbr_650_args}"
        );
        assert!(!cbr_650_args.contains("-bf 2"), "got: {cbr_650_args}");

        let qsv_1200_args = build_ffmpeg_args(&FfmpegCommandSpec {
            encoder: StreamEncoderKind::HevcQsv,
            nvenc_bframes: true,
            target_kbps: 1200,
            ..hq_hd_spec.clone()
        })
        .join(" ");
        assert!(!qsv_1200_args.contains("-bf 2"), "got: {qsv_1200_args}");
        assert!(
            qsv_1200_args.contains("-maxrate 1296k -bufsize 840k"),
            "got: {qsv_1200_args}"
        );

        // 4K sources auto-step HqMultipass down to Balanced (p4) for real-time safety.
        let hq_4k_spec = FfmpegCommandSpec {
            media: ProbedMediaInfo {
                width: 3840,
                height: 2160,
                ..base_media.clone()
            },
            ..hq_hd_spec.clone()
        };
        let hq_4k_args = build_ffmpeg_args(&hq_4k_spec).join(" ");
        assert!(hq_4k_args.contains("-preset p4"), "got: {hq_4k_args}");
        assert!(!hq_4k_args.contains("-multipass qres"), "got: {hq_4k_args}");
    }

    #[test]
    fn effective_stream_fps_and_abr_upgrade_policy_guards() {
        assert!(is_audio_only_target_kbps(64));
        assert!(!is_audio_only_target_kbps(80));
        assert!(!is_audio_only_target_kbps(110));

        assert_eq!(effective_stream_fps(60, 1, 420), (30, 1));
        assert_eq!(effective_stream_fps(60, 1, 950), (60, 1));
        assert_eq!(effective_stream_fps(24000, 1001, 180), (24000, 1001));
        assert_eq!(effective_stream_fps(30, 1, 180), (30, 1));

        assert_eq!(compute_abr_upgrade_policy(0), (12_000, 12_000, 1.35));
        assert_eq!(compute_abr_upgrade_policy(1), (25_000, 25_000, 1.50));
        assert_eq!(compute_abr_upgrade_policy(2), (45_000, 45_000, 1.65));
        assert_eq!(compute_abr_upgrade_policy(9), (45_000, 45_000, 1.65));
    }

    #[test]
    fn resolve_upload_aware_start_rung_clamps_weak_known_upload() {
        // Unknown upload (0 or < 120) preserves requested rung.
        assert_eq!(
            resolve_upload_aware_start_rung(750, 720, 0, false),
            (750, 720)
        );
        assert_eq!(
            resolve_upload_aware_start_rung(750, 720, 80, false),
            (750, 720)
        );
        // Known 250 kbps upload clamps 750k/720p down to 110k/240p.
        assert_eq!(
            resolve_upload_aware_start_rung(750, 720, 250, false),
            (110, 240)
        );
        // Known 180 kbps upload clamps 750k/720p down to 80k/240p.
        assert_eq!(
            resolve_upload_aware_start_rung(750, 720, 180, false),
            (80, 240)
        );
        // Fast upload leaves requested rung alone.
        assert_eq!(
            resolve_upload_aware_start_rung(750, 720, 4_000, false),
            (750, 720)
        );
    }

    #[tokio::test]
    async fn seek_p2p_stream_if_needed_skips_restart_for_large_cached_jump() {
        let host = StreamHostController::new();
        assert!(!host.is_hosting());
        let session = ActiveHostSession {
            session_id: "0123456789abcdef0123456789abcdef".to_string(),
            ffmpeg_exe: PathBuf::from("ffmpeg.exe"),
            file_path: PathBuf::from("movie.mkv"),
            media: ProbedMediaInfo::default(),
            mode: HostEncodeMode::Transcode,
            encoder: StreamEncoderKind::Libx264,
            cuda_disabled: Arc::new(AtomicBool::new(false)),
            d3d11va_disabled: Arc::new(AtomicBool::new(false)),
            hdr_fallback_stage: Arc::new(AtomicU8::new(0)),
            fallback_encoder: Arc::new(std::sync::Mutex::new(None)),
            libx265_fallback_pending: Arc::new(AtomicBool::new(false)),
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            audio_ff_index: None,
            grid: compute_transcode_grid(24, 1),
            remux_keyframes: None,
            remux_durations: None,
            epoch: 1,
            epoch_start_secs: 0.0,
            epoch_started_at_ms: 0,
            next_seg_idx: Arc::new(AtomicU32::new(30)),
            last_abr_handoff_seg: 0,
            encoded_frontier_bits: Arc::new(AtomicU64::new(90.0f64.to_bits())),
            audio_branch_active: false,
            low_tier_stop_flag: Arc::new(AtomicBool::new(false)),
            low_tier_child: Arc::new(Mutex::new(None)),
            low_tier_task: None,
            low_tier_active: false,
            low_tier_failed: false,
            stop_flag: Arc::new(AtomicBool::new(false)),
            child: Arc::new(Mutex::new(None)),
            pump_task: None,
            ctrl_req_tx: None,
            _keep_awake: KeepAwakeGuard::acquire(),
        };
        host.set_playhead_secs(5.0);
        *host.inner.lock().await = Some(session);
        host.has_active_session.store(true, Ordering::Release);
        assert!(host.is_hosting());

        // +35s jump inside [0.0, 90.0] cached window MUST NOT restart epoch, and updates playhead.
        let res = host
            .seek_p2p_stream_if_needed(40.0, None)
            .await
            .expect("cached jump ok");
        assert!(res.is_none(), "cached +35s jump must not restart epoch");
        assert!((host.playhead_secs() - 40.0).abs() < 0.01);

        // Clean teardown without spawning ffmpeg.
        host.stop().await;
        assert!(!host.is_hosting());
    }

    #[test]
    fn emergency_abr_fast_drop_triggers_sooner_when_viewer_starving() {
        // Normal congestion: waits for 2.5s streak & 10s cooldown.
        assert!(!should_trigger_abr_downgrade(
            1_500, 4_000, 1_800, false, false
        ));
        assert!(!should_trigger_abr_downgrade(
            2_500, 6_000, 1_800, false, false
        ));
        assert!(should_trigger_abr_downgrade(
            2_500, 10_000, 1_800, false, false
        ));

        // Starving (< 500ms buffer, not paused): fast-drops at 1.5s streak & 4s cooldown.
        assert!(!should_trigger_abr_downgrade(1_000, 4_000, 0, true, false));
        assert!(!should_trigger_abr_downgrade(1_500, 3_000, 0, true, false));
        assert!(should_trigger_abr_downgrade(1_500, 4_000, 0, true, false));

        // Paused room must never use emergency fast-drop.
        assert!(!should_trigger_abr_downgrade(1_500, 4_000, 0, true, true));
    }

    #[test]
    fn o8c_delayed_init_event_and_epoch_transitions_production_path() {
        use epilod_core::p2p_stream::{
            PeerCapsRegistry, CAP_VIEWER_AV1, CAP_VIEWER_DYNAMIC_DURATIONS,
        };
        let sid_a = [0xAAu8; 16];
        let sid_b = [0xBBu8; 16];
        let av1_init = b"ftyp-moov-av01-av1C".to_vec();
        let hevc_init = b"ftyp-moov-hvc1-hvcC".to_vec();
        let h264_init = b"ftyp-moov-avc1-avcC".to_vec();
        let sig1 = [0x11u8; 64];
        let sig2 = [0x22u8; 64];
        let sig3 = [0x33u8; 64];

        let mut current_sid = [0u8; 16];
        let mut peer_caps = PeerCapsRegistry::new();
        let mut last_use_swarm = Some(true);
        let mut init_sent_to = std::collections::HashSet::new();
        let mut relay_init_sent_to = std::collections::HashSet::new();
        let mut cached_init: Option<CachedInitEntry>;

        // A. Accept epoch-1 AV1 Init in session A.
        assert!(apply_host_init_event_state(
            sid_a,
            1,
            1,
            &mut current_sid,
            &mut peer_caps,
            &mut last_use_swarm,
            &mut init_sent_to,
            &mut relay_init_sent_to,
        ));
        peer_caps.upsert(
            "bob",
            CAP_VIEWER_DYNAMIC_DURATIONS | CAP_VIEWER_AV1,
            0,
            1_000,
        );
        init_sent_to.insert("bob".to_string());
        relay_init_sent_to.insert(2);
        cached_init = Some((sid_a, 1, av1_init.clone(), sig1));
        assert!(get_fresh_cached_init(&cached_init, &sid_a, 1).is_some());

        // B. Advance active_epoch to 2 while old AV1 cached_init still sits in memory.
        let active_ep = 2u32;
        assert!(
            get_fresh_cached_init(&cached_init, &sid_a, active_ep).is_none(),
            "stale epoch-1 AV1 cached_init must never be served once active_epoch == 2"
        );

        // C & D. Deliver a delayed epoch-1 Init event; state & cached_init must remain untouched.
        assert!(!apply_host_init_event_state(
            sid_a,
            1,
            active_ep,
            &mut current_sid,
            &mut peer_caps,
            &mut last_use_swarm,
            &mut init_sent_to,
            &mut relay_init_sent_to,
        ));
        assert!(init_sent_to.contains("bob"));
        assert!(relay_init_sent_to.contains(&2));
        assert!(peer_caps.supports_av1("bob", 1_500, 8_000));
        assert_eq!(cached_init.as_ref().unwrap().1, 1);

        // E & F. Deliver epoch-2 HEVC Init; accepted, sent sets cleared, fresh init served.
        assert!(apply_host_init_event_state(
            sid_a,
            2,
            active_ep,
            &mut current_sid,
            &mut peer_caps,
            &mut last_use_swarm,
            &mut init_sent_to,
            &mut relay_init_sent_to,
        ));
        assert!(init_sent_to.is_empty());
        assert!(relay_init_sent_to.is_empty());
        assert!(
            peer_caps.supports_av1("bob", 1_500, 8_000),
            "same-session epoch bump keeps peer_caps"
        );
        cached_init = Some((sid_a, 2, hevc_init.clone(), sig2));
        let served =
            get_fresh_cached_init(&cached_init, &sid_a, 2).expect("fresh epoch-2 HEVC init");
        assert_eq!(served.1, 2);
        assert_eq!(served.2, hevc_init.as_slice());

        // Multiple epoch transitions (1 -> 2 -> 3): stale epoch-1 and epoch-2 rejected at epoch 3.
        assert!(!apply_host_init_event_state(
            sid_a,
            1,
            3,
            &mut current_sid,
            &mut peer_caps,
            &mut last_use_swarm,
            &mut init_sent_to,
            &mut relay_init_sent_to,
        ));
        assert!(!apply_host_init_event_state(
            sid_a,
            2,
            3,
            &mut current_sid,
            &mut peer_caps,
            &mut last_use_swarm,
            &mut init_sent_to,
            &mut relay_init_sent_to,
        ));
        assert!(apply_host_init_event_state(
            sid_a,
            3,
            3,
            &mut current_sid,
            &mut peer_caps,
            &mut last_use_swarm,
            &mut init_sent_to,
            &mut relay_init_sent_to,
        ));
        cached_init = Some((sid_a, 3, h264_init.clone(), sig3));
        assert_eq!(
            get_fresh_cached_init(&cached_init, &sid_a, 3).unwrap().2,
            h264_init.as_slice()
        );

        // Session boundary: new session_id clears peer_caps and last_use_swarm; old sid rejected.
        assert!(get_fresh_cached_init(&cached_init, &sid_b, 1).is_none());
        assert!(apply_host_init_event_state(
            sid_b,
            1,
            1,
            &mut current_sid,
            &mut peer_caps,
            &mut last_use_swarm,
            &mut init_sent_to,
            &mut relay_init_sent_to,
        ));
        assert_eq!(current_sid, sid_b);
        assert!(last_use_swarm.is_none());
        assert!(!peer_caps.supports_av1("bob", 1_500, 8_000));
    }

    #[test]
    fn o8c_cached_init_epoch_freshness_prevents_stale_av1_leak() {
        // Epoch 1 AV1 init is stale as soon as active_epoch advances to 2 (before HEVC Init arrives).
        assert!(!is_cached_init_fresh(1, 2));
        // Delayed stale Init event from epoch 1 or 2 after epoch 3 started must be ignored.
        assert!(!is_cached_init_fresh(1, 3));
        assert!(!is_cached_init_fresh(2, 3));
        // Same-epoch or newer init is accepted.
        assert!(is_cached_init_fresh(1, 1));
        assert!(is_cached_init_fresh(2, 2));
        assert!(is_cached_init_fresh(3, 2));
        // Initial epoch 0 edge case.
        assert!(is_cached_init_fresh(0, 0));
        assert!(!is_cached_init_fresh(0, 1));
    }

    #[test]
    fn o14_phase1_audio_bitrate_parser_and_smart_remux_copy_decision() {
        // Valid formats incl. trailing FFmpeg stream disposition suffixes.
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("95 kb/s"), Some(95));
        assert_eq!(
            parse_ffmpeg_audio_bitrate_kbps("95 kb/s (default)"),
            Some(95)
        );
        assert_eq!(
            parse_ffmpeg_audio_bitrate_kbps("95 kb/s (forced)"),
            Some(95)
        );
        assert_eq!(
            parse_ffmpeg_audio_bitrate_kbps("95 kb/s (default) (forced)"),
            Some(95)
        );
        assert_eq!(
            parse_ffmpeg_audio_bitrate_kbps("  128 kb/s (default) (comment)  "),
            Some(128)
        );
        assert_eq!(
            parse_ffmpeg_audio_bitrate_kbps("64 KB/S (Default)"),
            Some(64)
        );

        // Reject malformed, missing unit, zero, decimal, empty, and unrelated fields.
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps(""), None);
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("   "), None);
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("48000 Hz"), None);
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("stereo"), None);
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("95"), None);
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("0 kb/s"), None);
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("95.5 kb/s"), None);
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("abc kb/s"), None);
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("95 kb/s trailing"), None);
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("95 kb/s ()"), None);
        assert_eq!(parse_ffmpeg_audio_bitrate_kbps("95 kb/s (unclosed"), None);

        // End-to-end probe -> SmartRemux decision proof: default low-bitrate AAC must use `-c:a copy`.
        let stderr = r#"
  Duration: 00:00:06.00, start: 0.000000, bitrate: 635 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main) (hev1 / 0x31766568), yuv420p(tv, progressive), 1280x720 [SAR 1:1 DAR 16:9], 560 kb/s, 24 fps, 24 tbr (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, mono, fltp, 64 kb/s (default)
"#;
        let probed = parse_ffmpeg_probe_stderr(stderr);
        assert_eq!(probed.audio_codec.as_deref(), Some("aac"));
        assert_eq!(probed.audio_bitrate_kbps, Some(64));

        let remux_args = build_ffmpeg_args(&FfmpegCommandSpec {
            input_path: PathBuf::from(r"C:\media\in.mp4"),
            mode: HostEncodeMode::SmartRemux,
            encoder: StreamEncoderKind::HevcNvenc,
            use_d3d11va_decode: false,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Balanced,
            nvenc_bframes: false,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(24, 1),
            audio_ff_index: None,
            audio_only_tee_port: None,
            media: probed,
        });
        assert!(
            remux_args.windows(2).any(|w| w == ["-c:a", "copy"]),
            "expected SmartRemux to copy default 64 kb/s AAC instead of transcoding to libopus: {remux_args:?}"
        );
        assert!(
            !remux_args.iter().any(|a| a == "libopus"),
            "did not expect libopus transcode for default 64 kb/s AAC"
        );
    }

    #[test]
    fn o15_phase3_cuda_scale_eligibility_dims_and_fallback_args() {
        let base_media = ProbedMediaInfo {
            has_video: true,
            has_audio: true,
            duration_secs: Some(10.0),
            width: 1920,
            height: 1080,
            fps_num: 24,
            fps_den: 1,
            video_codec: Some("h264".to_string()),
            audio_codec: Some("aac".to_string()),
            pix_fmt: Some("yuv420p".to_string()),
            total_bitrate_kbps: Some(4000),
            audio_bitrate_kbps: Some(128),
            audio_channels: 2,
            is_hdr10: false,
            is_hlg: false,
            is_dovi_p5: false,
            is_interlaced: false,
            ..Default::default()
        };
        let make_spec = |media: ProbedMediaInfo,
                         mode: HostEncodeMode,
                         encoder: StreamEncoderKind,
                         target_kbps: u32| FfmpegCommandSpec {
            input_path: PathBuf::from(r"C:\media\in.mp4"),
            mode,
            encoder,
            use_d3d11va_decode: true,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Balanced,
            nvenc_bframes: true,
            target_kbps,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(24, 1),
            audio_ff_index: None,
            audio_only_tee_port: None,
            media,
        };

        // 1. Even aspect-preserving no-upscale dims.
        assert_eq!(
            compute_even_scale_dims(1920, 1080, 1280, 720),
            Some((1280, 720))
        );
        assert_eq!(
            compute_even_scale_dims(854, 480, 1280, 720),
            Some((854, 480))
        );
        let odd = compute_even_scale_dims(1921, 1081, 1280, 720).unwrap();
        assert_eq!(odd.0 % 2, 0);
        assert_eq!(odd.1 % 2, 0);
        assert_eq!(compute_even_scale_dims(0, 720, 1280, 720), None);

        // 2. Eligible 8-bit SDR H.264/HEVC/AV1/VP9 + HevcNvenc/H264Nvenc > 300k.
        for codec in ["h264", "hevc", "av1", "vp9"] {
            let mut m = base_media.clone();
            m.video_codec = Some(codec.to_string());
            let spec = make_spec(
                m,
                HostEncodeMode::Transcode,
                StreamEncoderKind::HevcNvenc,
                750,
            );
            assert!(
                should_use_cuda_scale(&spec, false),
                "expected cuda eligible for {codec}"
            );
            assert!(
                !should_use_cuda_scale(&spec, true),
                "cuda_disabled must suppress cuda"
            );
        }
        let spec_ok = make_spec(
            base_media.clone(),
            HostEncodeMode::Transcode,
            StreamEncoderKind::HevcNvenc,
            750,
        );
        assert!(should_use_cuda_scale(&spec_ok, false));
        let spec_h264 = make_spec(
            base_media.clone(),
            HostEncodeMode::Transcode,
            StreamEncoderKind::H264Nvenc,
            750,
        );
        assert!(should_use_cuda_scale(&spec_h264, false));

        // 3. CUDA args vs fallback args preserve bitrate, color tags, CFR/GOP, and d3d11va.
        let cuda_args = build_ffmpeg_args_with_cuda(&spec_ok, true);
        assert!(cuda_args.windows(2).any(|w| w == ["-hwaccel", "cuda"]));
        assert!(cuda_args
            .windows(2)
            .any(|w| w == ["-hwaccel_output_format", "cuda"]));
        assert!(cuda_args
            .iter()
            .any(|a| a == "scale_cuda=w=1280:h=720:interp_algo=lanczos:format=nv12,setsar=1"));
        assert!(cuda_args.windows(2).any(|w| w == ["-b:v", "750k"]));
        assert!(cuda_args
            .windows(2)
            .any(|w| w == ["-color_primaries", "bt709"]));
        assert!(cuda_args.windows(2).any(|w| w == ["-fps_mode", "cfr"]));
        assert!(cuda_args.windows(2).any(|w| w == ["-c:v", "hevc_nvenc"]));

        let fb_args = build_ffmpeg_args(&spec_ok);
        assert!(fb_args.windows(2).any(|w| w == ["-hwaccel", "d3d11va"]));
        assert!(!fb_args.iter().any(|a| a.contains("scale_cuda")));
        assert!(fb_args.windows(2).any(|w| w == ["-b:v", "750k"]));
        assert!(fb_args.windows(2).any(|w| w == ["-c:v", "hevc_nvenc"]));

        // 4. Strict fail-closed rejections.
        let mut m_hdr = base_media.clone();
        m_hdr.is_hdr10 = true;
        assert!(!should_use_cuda_scale(
            &make_spec(
                m_hdr,
                HostEncodeMode::Transcode,
                StreamEncoderKind::HevcNvenc,
                750
            ),
            false
        ));
        let mut m_hlg = base_media.clone();
        m_hlg.is_hlg = true;
        assert!(!should_use_cuda_scale(
            &make_spec(
                m_hlg,
                HostEncodeMode::Transcode,
                StreamEncoderKind::HevcNvenc,
                750
            ),
            false
        ));
        let mut m_dovi = base_media.clone();
        m_dovi.is_dovi_p5 = true;
        assert!(!should_use_cuda_scale(
            &make_spec(
                m_dovi,
                HostEncodeMode::Transcode,
                StreamEncoderKind::HevcNvenc,
                750
            ),
            false
        ));
        let mut m_int = base_media.clone();
        m_int.is_interlaced = true;
        assert!(!should_use_cuda_scale(
            &make_spec(
                m_int,
                HostEncodeMode::Transcode,
                StreamEncoderKind::HevcNvenc,
                750
            ),
            false
        ));
        let mut m_10b = base_media.clone();
        m_10b.pix_fmt = Some("yuv420p10le".to_string());
        assert!(!should_use_cuda_scale(
            &make_spec(
                m_10b,
                HostEncodeMode::Transcode,
                StreamEncoderKind::HevcNvenc,
                750
            ),
            false
        ));
        let mut m_444 = base_media.clone();
        m_444.pix_fmt = Some("yuv444p".to_string());
        assert!(!should_use_cuda_scale(
            &make_spec(
                m_444,
                HostEncodeMode::Transcode,
                StreamEncoderKind::HevcNvenc,
                750
            ),
            false
        ));
        let mut m_unk_codec = base_media.clone();
        m_unk_codec.video_codec = Some("mpeg2video".to_string());
        assert!(!should_use_cuda_scale(
            &make_spec(
                m_unk_codec,
                HostEncodeMode::Transcode,
                StreamEncoderKind::HevcNvenc,
                750
            ),
            false
        ));
        // hqdn3d ultra-low bitrate (<= 300k).
        assert!(!should_use_cuda_scale(
            &make_spec(
                base_media.clone(),
                HostEncodeMode::Transcode,
                StreamEncoderKind::HevcNvenc,
                300
            ),
            false
        ));
        // Non-NVENC & dormant AV1 & non-Transcode modes.
        for enc in [
            StreamEncoderKind::Libx264,
            StreamEncoderKind::Libx265,
            StreamEncoderKind::H264Qsv,
            StreamEncoderKind::H264Amf,
            StreamEncoderKind::Av1Nvenc,
        ] {
            assert!(
                !should_use_cuda_scale(
                    &make_spec(base_media.clone(), HostEncodeMode::Transcode, enc, 750),
                    false
                ),
                "expected cuda rejected for encoder {enc:?}"
            );
        }
        assert!(!should_use_cuda_scale(
            &make_spec(
                base_media.clone(),
                HostEncodeMode::SmartRemux,
                StreamEncoderKind::HevcNvenc,
                750
            ),
            false
        ));
        assert!(!should_use_cuda_scale(
            &make_spec(
                base_media,
                HostEncodeMode::AudioOnly,
                StreamEncoderKind::HevcNvenc,
                750
            ),
            false
        ));
    }

    #[test]
    fn o8c_phase1_8_queued_relay_target_isolation_and_boundaries() {
        use epilod_core::p2p_stream::{
            PeerCapsRegistry, CAP_VIEWER_AV1, CAP_VIEWER_DYNAMIC_DURATIONS,
        };
        let mut reg = PeerCapsRegistry::new();
        let now = 20_000u64;
        reg.upsert(
            "helper_av1",
            CAP_VIEWER_DYNAMIC_DURATIONS | CAP_VIEWER_AV1,
            0,
            now,
        );
        reg.upsert(
            "target_av1",
            CAP_VIEWER_DYNAMIC_DURATIONS | CAP_VIEWER_AV1,
            0,
            now,
        );
        reg.upsert("target_non_av1", CAP_VIEWER_DYNAMIC_DURATIONS, 0, now);
        reg.upsert(
            "target_edge_ok",
            CAP_VIEWER_DYNAMIC_DURATIONS | CAP_VIEWER_AV1,
            0,
            now - 8_000,
        );
        reg.upsert(
            "target_edge_stale",
            CAP_VIEWER_DYNAMIC_DURATIONS | CAP_VIEWER_AV1,
            0,
            now - 8_001,
        );
        reg.upsert(
            "helper_stale",
            CAP_VIEWER_DYNAMIC_DURATIONS | CAP_VIEWER_AV1,
            0,
            now - 8_001,
        );

        let relay_pkt = |slot: u8| epilod_core::p2p_stream::StreamPacket::RelayForward {
            target_slot: slot,
            origin_slot: 0,
            payload: vec![1, 2, 3],
        };
        let direct_blk = epilod_core::p2p_stream::StreamPacket::Block {
            session_id: [0u8; 16],
            epoch: 1,
            seg_idx: 0,
            block_idx: 0,
            total_blocks: 1,
            data: vec![1, 2, 3],
        };

        let resolve = |slot: u8| match slot {
            1 => Some("target_av1".to_string()),
            2 => Some("target_non_av1".to_string()),
            3 => Some("target_edge_ok".to_string()),
            4 => Some("target_edge_stale".to_string()),
            _ => None,
        };

        // 1. AV1 helper -> AV1 target: allowed.
        assert!(!is_queued_item_av1_blocked(
            true,
            "helper_av1",
            &relay_pkt(1),
            resolve,
            &reg,
            now,
            8_000
        ));
        // 2. AV1 helper -> non-AV1 target: denied.
        assert!(is_queued_item_av1_blocked(
            true,
            "helper_av1",
            &relay_pkt(2),
            resolve,
            &reg,
            now,
            8_000
        ));
        // 3. AV1 helper -> unknown/unresolved target slot: fail-closed (denied).
        assert!(is_queued_item_av1_blocked(
            true,
            "helper_av1",
            &relay_pkt(9),
            resolve,
            &reg,
            now,
            8_000
        ));
        // 4. Exact freshness boundary: 8_000ms allowed, 8_001ms denied.
        assert!(!is_queued_item_av1_blocked(
            true,
            "helper_av1",
            &relay_pkt(3),
            resolve,
            &reg,
            now,
            8_000
        ));
        assert!(is_queued_item_av1_blocked(
            true,
            "helper_av1",
            &relay_pkt(4),
            resolve,
            &reg,
            now,
            8_000
        ));
        // 5. Stale helper -> AV1 target: denied.
        assert!(is_queued_item_av1_blocked(
            true,
            "helper_stale",
            &relay_pkt(1),
            resolve,
            &reg,
            now,
            8_000
        ));
        // 6. Non-AV1 active stream: relay traffic unaffected (even unknown target).
        assert!(!is_queued_item_av1_blocked(
            false,
            "helper_stale",
            &relay_pkt(9),
            resolve,
            &reg,
            now,
            8_000
        ));
        // 7. Target becomes incompatible after enqueue (before drain): denied.
        reg.upsert("target_av1", CAP_VIEWER_DYNAMIC_DURATIONS, 0, now + 10);
        assert!(is_queued_item_av1_blocked(
            true,
            "helper_av1",
            &relay_pkt(1),
            resolve,
            &reg,
            now + 10,
            8_000
        ));
        // 8. Direct Block item checked against item.peer.
        assert!(!is_queued_item_av1_blocked(
            true,
            "helper_av1",
            &direct_blk,
            resolve,
            &reg,
            now + 10,
            8_000
        ));
        assert!(is_queued_item_av1_blocked(
            true,
            "target_non_av1",
            &direct_blk,
            resolve,
            &reg,
            now + 10,
            8_000
        ));
    }

    #[test]
    fn o8c_phase1_6_av1_peer_and_relay_isolation_helper_works() {
        use epilod_core::p2p_stream::{
            PeerCapsRegistry, CAP_VIEWER_AV1, CAP_VIEWER_DYNAMIC_DURATIONS,
        };
        let mut reg = PeerCapsRegistry::new();
        let now = 10_000u64;
        reg.upsert(
            "av1_ok",
            CAP_VIEWER_DYNAMIC_DURATIONS | CAP_VIEWER_AV1,
            0,
            now,
        );
        reg.upsert("non_av1", CAP_VIEWER_DYNAMIC_DURATIONS, 0, now);
        reg.upsert(
            "av1_stale",
            CAP_VIEWER_DYNAMIC_DURATIONS | CAP_VIEWER_AV1,
            0,
            now - 9_000,
        );

        // Non-AV1 active streams never block direct or relay peers.
        assert!(!is_peer_av1_blocked(false, "non_av1", &reg, now, 8_000));
        assert!(!is_peer_av1_blocked(false, "unknown", &reg, now, 8_000));
        assert!(!is_relay_route_av1_blocked(
            false, "non_av1", None, &reg, now, 8_000
        ));

        // Active AV1 strictly isolates non-AV1, unknown, and stale peers.
        assert!(!is_peer_av1_blocked(true, "av1_ok", &reg, now, 8_000));
        assert!(is_peer_av1_blocked(true, "non_av1", &reg, now, 8_000));
        assert!(is_peer_av1_blocked(true, "unknown", &reg, now, 8_000));
        assert!(is_peer_av1_blocked(true, "av1_stale", &reg, now, 8_000));

        // Relay routes fail closed unless BOTH helper and resolved target are fresh AV1.
        assert!(!is_relay_route_av1_blocked(
            true,
            "av1_ok",
            Some("av1_ok"),
            &reg,
            now,
            8_000
        ));
        assert!(is_relay_route_av1_blocked(
            true,
            "non_av1",
            Some("av1_ok"),
            &reg,
            now,
            8_000
        ));
        assert!(is_relay_route_av1_blocked(
            true,
            "av1_ok",
            Some("non_av1"),
            &reg,
            now,
            8_000
        ));
        assert!(is_relay_route_av1_blocked(
            true,
            "av1_ok",
            Some("av1_stale"),
            &reg,
            now,
            8_000
        ));
        assert!(is_relay_route_av1_blocked(
            true, "av1_ok", None, &reg, now, 8_000
        ));
    }

    #[test]
    fn o8c_phase1_av1_smart_remux_capability_gate_and_fallback_work() {
        use epilod_core::p2p_stream::{PeerCapsRegistry, CAP_VIEWER_AV1};
        let mut caps = PeerCapsRegistry::new();
        let now = 10_000u64;
        let av1_sdr = ProbedMediaInfo {
            has_video: true,
            has_audio: true,
            video_codec: Some("av1".into()),
            audio_codec: Some("aac".into()),
            audio_bitrate_kbps: Some(96),
            pix_fmt: Some("yuv420p".into()),
            total_bitrate_kbps: Some(780),
            width: 1280,
            height: 720,
            fps_num: 24,
            fps_den: 1,
            duration_secs: Some(10.0),
            is_hdr10: false,
            is_hlg: false,
            is_dovi_p5: false,
            is_interlaced: false,
            audio_channels: 2,
            audio_stream_channels: vec![],
            audio_lang: None,
            audio_title: None,
        };
        let mp4 = Path::new("movie.mp4");
        let mkv = Path::new("movie.mkv");
        let webm = Path::new("movie.webm");

        // 1. Un-gated can_smart_remux still rejects AV1 (remains dormant by default).
        assert!(!can_smart_remux(mp4, &av1_sdr, 900));

        // 2. Empty peer set fails closed.
        assert!(!can_smart_remux_for_peers(
            mp4,
            &av1_sdr,
            900,
            &[],
            &caps,
            now,
            8_000
        ));

        // 3. Unknown peer fails closed.
        let p1 = vec!["peer_a".to_string()];
        assert!(!can_smart_remux_for_peers(
            mp4, &av1_sdr, 900, &p1, &caps, now, 8_000
        ));

        // 4. All-AV1 peers permit 8-bit SDR AV1 in mp4/mkv.
        caps.upsert("peer_a", CAP_VIEWER_AV1, 0, now);
        assert!(can_smart_remux_for_peers(
            mp4, &av1_sdr, 900, &p1, &caps, now, 8_000
        ));
        assert!(can_smart_remux_for_peers(
            mkv, &av1_sdr, 900, &p1, &caps, now, 8_000
        ));

        // 5. Rejects unsupported containers, 10-bit, HDR10, HLG, DoVi, and over-bitrate.
        assert!(!can_smart_remux_for_peers(
            webm, &av1_sdr, 900, &p1, &caps, now, 8_000
        ));
        for bad in [
            ProbedMediaInfo {
                pix_fmt: Some("yuv420p10le".into()),
                ..av1_sdr.clone()
            },
            ProbedMediaInfo {
                is_hdr10: true,
                ..av1_sdr.clone()
            },
            ProbedMediaInfo {
                is_hlg: true,
                ..av1_sdr.clone()
            },
            ProbedMediaInfo {
                is_dovi_p5: true,
                ..av1_sdr.clone()
            },
            ProbedMediaInfo {
                total_bitrate_kbps: Some(1_500),
                ..av1_sdr.clone()
            },
        ] {
            assert!(!can_smart_remux_for_peers(
                mp4, &bad, 900, &p1, &caps, now, 8_000
            ));
        }

        // 6. Stale or mixed-capability peers fail closed.
        assert!(!can_smart_remux_for_peers(
            mp4,
            &av1_sdr,
            900,
            &p1,
            &caps,
            now + 9_000,
            8_000
        ));
        caps.upsert("peer_b", 0, 0, now);
        let both = vec!["peer_a".to_string(), "peer_b".to_string()];
        assert!(!can_smart_remux_for_peers(
            mp4, &av1_sdr, 900, &both, &caps, now, 8_000
        ));

        // 7. should_activate_av1_gate activates for AV1 SmartRemux and Av1Nvenc only.
        assert!(should_activate_av1_gate(
            &HostEncodeMode::SmartRemux,
            Some("av1"),
            StreamEncoderKind::HevcNvenc
        ));
        assert!(should_activate_av1_gate(
            &HostEncodeMode::Transcode,
            Some("h264"),
            StreamEncoderKind::Av1Nvenc
        ));
        assert!(!should_activate_av1_gate(
            &HostEncodeMode::SmartRemux,
            Some("hevc"),
            StreamEncoderKind::HevcNvenc
        ));

        // 8. Fallback transition switches AV1 SmartRemux -> Transcode and preserves rollback info.
        let mut mode = HostEncodeMode::SmartRemux;
        let mut fb: Option<StreamEncoderKind> = None;
        let (prev_mode, prev_fb) = begin_av1_mode_fallback_transition(
            &mut mode,
            Some("av1"),
            StreamEncoderKind::HevcNvenc,
            &mut fb,
        )
        .expect("should claim AV1 SmartRemux fallback");
        assert!(matches!(prev_mode, HostEncodeMode::SmartRemux));
        assert_eq!(prev_fb, None);
        assert!(matches!(mode, HostEncodeMode::Transcode));
        assert_eq!(fb, None);

        // If session encoder was Av1Nvenc, fallback also swaps to HevcNvenc.
        let mut mode2 = HostEncodeMode::SmartRemux;
        let mut fb2: Option<StreamEncoderKind> = None;
        let (prev_mode2, prev_fb2) = begin_av1_mode_fallback_transition(
            &mut mode2,
            Some("av1"),
            StreamEncoderKind::Av1Nvenc,
            &mut fb2,
        )
        .expect("should claim AV1 SmartRemux+Av1Nvenc fallback");
        assert!(matches!(prev_mode2, HostEncodeMode::SmartRemux));
        assert_eq!(prev_fb2, None);
        assert!(matches!(mode2, HostEncodeMode::Transcode));
        assert_eq!(fb2, Some(StreamEncoderKind::HevcNvenc));

        // Non-AV1 SmartRemux is rejected by fallback transition.
        let mut mode3 = HostEncodeMode::SmartRemux;
        let mut fb3: Option<StreamEncoderKind> = None;
        assert!(begin_av1_mode_fallback_transition(
            &mut mode3,
            Some("hevc"),
            StreamEncoderKind::HevcNvenc,
            &mut fb3
        )
        .is_none());

        // 9. build_ffmpeg_args for AV1 SmartRemux never emits hevc_metadata.
        let av1_args = build_ffmpeg_args(&FfmpegCommandSpec {
            input_path: mp4.to_path_buf(),
            mode: HostEncodeMode::SmartRemux,
            encoder: StreamEncoderKind::HevcNvenc,
            use_d3d11va_decode: false,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(24, 1),
            media: av1_sdr,
            audio_ff_index: None,
            audio_only_tee_port: None,
        })
        .join(" ");
        assert!(av1_args.contains("-c:v copy"), "got: {av1_args}");
        assert!(av1_args.contains("-c:a copy"), "got: {av1_args}");
        assert!(!av1_args.contains("hevc_metadata"), "got: {av1_args}");
    }

    #[tokio::test]
    async fn o8c_phase1_1_runtime_gate_queries_authoritative_registry_and_fails_closed() {
        use epilod_core::p2p_stream::{PeerCapsRegistry, CAP_VIEWER_AV1};
        let av1_sdr = ProbedMediaInfo {
            has_video: true,
            has_audio: true,
            video_codec: Some("av1".into()),
            audio_codec: Some("aac".into()),
            audio_bitrate_kbps: Some(96),
            pix_fmt: Some("yuv420p".into()),
            total_bitrate_kbps: Some(780),
            width: 1280,
            height: 720,
            fps_num: 24,
            fps_den: 1,
            duration_secs: Some(10.0),
            is_hdr10: false,
            is_hlg: false,
            is_dovi_p5: false,
            is_interlaced: false,
            audio_channels: 2,
            audio_stream_channels: vec![],
            audio_lang: None,
            audio_title: None,
        };
        let mp4 = Path::new("movie.mp4");
        let host = StreamHostController::new();

        // 1. No P2P task -> fails closed (false) and is_av1_active stays false.
        assert!(!host.can_start_av1_smart_remux(mp4, &av1_sdr, 900).await);
        assert!(!host.is_av1_active.load(Ordering::Acquire));

        // 2. Dropped P2P receiver -> fails closed (false).
        let (tx_drop, rx_drop) = tokio::sync::mpsc::channel::<HostP2pEvent>(4);
        drop(rx_drop);
        *host.p2p_tx.lock().await = Some(tx_drop);
        assert!(!host.can_start_av1_smart_remux(mp4, &av1_sdr, 900).await);

        // 3. Authoritative P2P responder backed by PeerCapsRegistry.
        let (tx, mut rx) = tokio::sync::mpsc::channel::<HostP2pEvent>(8);
        *host.p2p_tx.lock().await = Some(tx);
        let peers_state = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let caps_state = Arc::new(std::sync::Mutex::new(PeerCapsRegistry::new()));
        let now_state = Arc::new(AtomicU64::new(10_000));
        let p_c = Arc::clone(&peers_state);
        let c_c = Arc::clone(&caps_state);
        let n_c = Arc::clone(&now_state);
        let responder = tokio::spawn(async move {
            while let Some(evt) = rx.recv().await {
                if let HostP2pEvent::CheckAv1SmartRemuxEligibility {
                    path,
                    media,
                    target_kbps,
                    reply,
                } = evt
                {
                    let peers = p_c.lock().unwrap().clone();
                    let caps = c_c.lock().unwrap();
                    let ok = can_smart_remux_for_peers(
                        &path,
                        &media,
                        target_kbps,
                        &peers,
                        &caps,
                        n_c.load(Ordering::Acquire),
                        8_000,
                    );
                    let _ = reply.send(ok);
                }
            }
        });

        // Empty peer set -> false.
        assert!(!host.can_start_av1_smart_remux(mp4, &av1_sdr, 900).await);

        // All-AV1 peer -> true.
        *peers_state.lock().unwrap() = vec!["peer_a".to_string()];
        caps_state
            .lock()
            .unwrap()
            .upsert("peer_a", CAP_VIEWER_AV1, 0, 10_000);
        assert!(host.can_start_av1_smart_remux(mp4, &av1_sdr, 900).await);

        // Mixed-capability peer joins -> false.
        *peers_state.lock().unwrap() = vec!["peer_a".to_string(), "peer_b".to_string()];
        caps_state.lock().unwrap().upsert("peer_b", 0, 0, 10_000);
        assert!(!host.can_start_av1_smart_remux(mp4, &av1_sdr, 900).await);

        // Non-AV1 peer disconnects -> true again.
        *peers_state.lock().unwrap() = vec!["peer_a".to_string()];
        assert!(host.can_start_av1_smart_remux(mp4, &av1_sdr, 900).await);

        // Capability becomes stale -> false.
        now_state.store(19_000, Ordering::Release);
        assert!(!host.can_start_av1_smart_remux(mp4, &av1_sdr, 900).await);

        // Reconnect without AV1 -> false; reconnect with AV1 -> true.
        caps_state.lock().unwrap().upsert("peer_a", 0, 0, 19_000);
        assert!(!host.can_start_av1_smart_remux(mp4, &av1_sdr, 900).await);
        caps_state
            .lock()
            .unwrap()
            .upsert("peer_a", CAP_VIEWER_AV1, 0, 19_000);
        assert!(host.can_start_av1_smart_remux(mp4, &av1_sdr, 900).await);

        // Non-AV1 codec is rejected by AV1 gate helper (HEVC/H264 use can_smart_remux directly).
        let hevc = ProbedMediaInfo {
            video_codec: Some("hevc".into()),
            ..av1_sdr.clone()
        };
        assert!(!host.can_start_av1_smart_remux(mp4, &hevc, 900).await);
        assert!(can_smart_remux(mp4, &hevc, 900));

        // stop() clears is_av1_active.
        host.is_av1_active.store(true, Ordering::Release);
        host.stop().await;
        assert!(!host.is_av1_active.load(Ordering::Acquire));

        let _ = responder.await;
    }

    #[tokio::test]
    async fn o8c_phase1_3_bounded_capability_wait_handles_late_caps_cancel_and_races() {
        use epilod_core::p2p_stream::{PeerCapsRegistry, CAP_VIEWER_AV1};
        let av1_sdr = ProbedMediaInfo {
            has_video: true,
            has_audio: true,
            video_codec: Some("av1".into()),
            audio_codec: Some("aac".into()),
            audio_bitrate_kbps: Some(96),
            pix_fmt: Some("yuv420p".into()),
            total_bitrate_kbps: Some(780),
            width: 1280,
            height: 720,
            fps_num: 24,
            fps_den: 1,
            duration_secs: Some(10.0),
            is_hdr10: false,
            is_hlg: false,
            is_dovi_p5: false,
            is_interlaced: false,
            audio_channels: 2,
            audio_stream_channels: vec![],
            audio_lang: None,
            audio_title: None,
        };
        let mp4 = Path::new("movie.mp4");
        let spawn_responder = || {
            let (tx, mut rx) = tokio::sync::mpsc::channel::<HostP2pEvent>(16);
            let peers = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
            let caps = Arc::new(std::sync::Mutex::new(PeerCapsRegistry::new()));
            let now = Arc::new(AtomicU64::new(10_000));
            let p_c = Arc::clone(&peers);
            let c_c = Arc::clone(&caps);
            let n_c = Arc::clone(&now);
            let task = tokio::spawn(async move {
                while let Some(evt) = rx.recv().await {
                    if let HostP2pEvent::CheckAv1SmartRemuxEligibility {
                        path,
                        media,
                        target_kbps,
                        reply,
                    } = evt
                    {
                        let ok = can_smart_remux_for_peers(
                            &path,
                            &media,
                            target_kbps,
                            &p_c.lock().unwrap().clone(),
                            &c_c.lock().unwrap(),
                            n_c.load(Ordering::Acquire),
                            8_000,
                        );
                        let _ = reply.send(ok);
                    }
                }
            });
            (tx, peers, caps, now, task)
        };

        // 1. All peers become AV1-capable before deadline -> Eligible (true).
        let host = StreamHostController::new();
        let (tx, peers, caps, _now, task) = spawn_responder();
        *host.p2p_tx.lock().await = Some(tx);
        let gen = host.av1_session_gen.load(Ordering::Acquire);
        let p_upd = Arc::clone(&peers);
        let c_upd = Arc::clone(&caps);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(30)).await;
            *p_upd.lock().unwrap() = vec!["peer_a".to_string()];
            c_upd
                .lock()
                .unwrap()
                .upsert("peer_a", CAP_VIEWER_AV1, 0, 10_000);
        });
        assert!(
            host.wait_for_av1_smart_remux_eligibility(
                mp4,
                &av1_sdr,
                900,
                gen,
                Duration::from_millis(250),
                Duration::from_millis(15),
            )
            .await
        );
        host.stop().await;
        let _ = task.await;

        // 2. Empty registry until timeout -> false within bounded deadline.
        let host2 = StreamHostController::new();
        let (tx2, _p2, _c2, _n2, task2) = spawn_responder();
        *host2.p2p_tx.lock().await = Some(tx2);
        let gen2 = host2.av1_session_gen.load(Ordering::Acquire);
        let t0 = std::time::Instant::now();
        assert!(
            !host2
                .wait_for_av1_smart_remux_eligibility(
                    mp4,
                    &av1_sdr,
                    900,
                    gen2,
                    Duration::from_millis(120),
                    Duration::from_millis(20),
                )
                .await
        );
        assert!(t0.elapsed() < Duration::from_millis(400));
        host2.stop().await;
        let _ = task2.await;

        // 3. Session cancellation (av1_session_gen bump) exits immediately with false.
        let host3 = StreamHostController::new();
        let (tx3, _p3, _c3, _n3, task3) = spawn_responder();
        *host3.p2p_tx.lock().await = Some(tx3);
        let gen3 = host3.av1_session_gen.load(Ordering::Acquire);
        host3.av1_session_gen.fetch_add(1, Ordering::AcqRel);
        assert!(
            !host3
                .wait_for_av1_smart_remux_eligibility(
                    mp4,
                    &av1_sdr,
                    900,
                    gen3,
                    Duration::from_millis(500),
                    Duration::from_millis(20),
                )
                .await
        );
        host3.stop().await;
        let _ = task3.await;

        // 4. Dropped P2P task returns Unavailable immediately (false).
        let host4 = StreamHostController::new();
        let (tx4, rx4) = tokio::sync::mpsc::channel::<HostP2pEvent>(4);
        drop(rx4);
        *host4.p2p_tx.lock().await = Some(tx4);
        let gen4 = host4.av1_session_gen.load(Ordering::Acquire);
        let t4 = std::time::Instant::now();
        assert!(
            !host4
                .wait_for_av1_smart_remux_eligibility(
                    mp4,
                    &av1_sdr,
                    900,
                    gen4,
                    Duration::from_millis(500),
                    Duration::from_millis(20),
                )
                .await
        );
        assert!(t4.elapsed() < Duration::from_millis(100));

        // 5. Mixed peers during wait fail closed (false).
        let host5 = StreamHostController::new();
        let (tx5, p5, c5, _n5, task5) = spawn_responder();
        *host5.p2p_tx.lock().await = Some(tx5);
        *p5.lock().unwrap() = vec!["peer_a".to_string(), "peer_b".to_string()];
        c5.lock()
            .unwrap()
            .upsert("peer_a", CAP_VIEWER_AV1, 0, 10_000);
        c5.lock().unwrap().upsert("peer_b", 0, 0, 10_000);
        let gen5 = host5.av1_session_gen.load(Ordering::Acquire);
        assert!(
            !host5
                .wait_for_av1_smart_remux_eligibility(
                    mp4,
                    &av1_sdr,
                    900,
                    gen5,
                    Duration::from_millis(100),
                    Duration::from_millis(20),
                )
                .await
        );
        host5.stop().await;
        let _ = task5.await;

        // 6. Non-eligible AV1 (10-bit / HDR) skips wait immediately.
        let av1_10bit = ProbedMediaInfo {
            pix_fmt: Some("yuv420p10le".into()),
            ..av1_sdr.clone()
        };
        assert!(!is_av1_sdr8_smart_remux_source(mp4, &av1_10bit, 900));
        assert!(
            !host4
                .wait_for_av1_smart_remux_eligibility(
                    mp4,
                    &av1_10bit,
                    900,
                    gen4,
                    Duration::from_millis(500),
                    Duration::from_millis(20),
                )
                .await
        );
    }

    #[test]
    fn o9_abr_cold_start_tracker_emits_once_and_rejects_cancelled_or_unspawned() {
        // 1. Non-ABR subprocesses use None and emit no tracker.
        let non_abr: Option<AbrColdStartTracker> = None;
        assert!(non_abr.is_none());

        // 2. Unspawned process cannot emit a false cold-start sample.
        let mut t = AbrColdStartTracker::new(4, 1_000);
        assert_eq!(t.record_first_valid_fragment(4, 1_250, false), None);

        // 3. Cancelled process cannot emit a false success measurement.
        t.mark_spawn_ok(1_012);
        assert_eq!(t.record_first_valid_fragment(4, 1_250, true), None);

        // 4. First valid fragment records exact monotonic deltas and transition correlation.
        let sample = t
            .record_first_valid_fragment(4, 1_312, false)
            .expect("first valid fragment sample");
        assert_eq!(sample.handoff_seg, 4);
        assert_eq!(sample.first_seg_idx, 4);
        assert_eq!(sample.spawn_start_ms, 1_000);
        assert_eq!(sample.spawn_ok_ms, 1_012);
        assert_eq!(sample.first_frag_ms, 1_312);
        assert_eq!(sample.spawn_to_first_frag_ms(), 312);
        assert_eq!(sample.spawn_ok_to_first_frag_ms(), 300);

        // 5. Subsequent fragments emit nothing (exactly once per ABR restart).
        assert_eq!(t.record_first_valid_fragment(5, 2_000, false), None);

        // 6. mark_spawn_ok is idempotent (preserves initial spawn timestamp).
        t.mark_spawn_ok(9_999);
        assert_eq!(t.spawn_ok_ms, Some(1_012));
    }

    #[test]
    fn dual_tier_exit_hysteresis_requires_3s_continuous_recovery_per_peer() {
        use std::collections::{HashMap, HashSet};
        let mut timers = HashMap::<String, u64>::new();
        let active: HashSet<String> = ["va", "vb", "vc"].into_iter().map(str::to_string).collect();
        let prev_low: HashSet<String> = ["vb"].into_iter().map(str::to_string).collect();

        let mk_rates = |pairs: &[(&str, f64)]| -> HashMap<String, f64> {
            pairs.iter().map(|(k, v)| ((*k).to_string(), *v)).collect()
        };

        // 1. One healthy sample (>= 460) cannot trigger exit.
        let out = apply_dual_tier_exit_hysteresis(
            &prev_low,
            vec![],
            &active,
            &mk_rates(&[("vb", 500.0)]),
            &mut timers,
            1_000,
            false,
        );
        assert_eq!(out, vec!["vb".to_string()]);
        assert_eq!(timers.get("vb").copied(), Some(1_000));

        // 2. Less than 3,000ms (2,999ms) cannot trigger exit.
        let out = apply_dual_tier_exit_hysteresis(
            &prev_low,
            vec![],
            &active,
            &mk_rates(&[("vb", 500.0)]),
            &mut timers,
            3_999,
            false,
        );
        assert_eq!(out, vec!["vb".to_string()]);

        // 3. Exactly 3,000ms of continuous healthy measurements permits exit.
        let out = apply_dual_tier_exit_hysteresis(
            &prev_low,
            vec![],
            &active,
            &mk_rates(&[("vb", 460.0)]),
            &mut timers,
            4_000,
            false,
        );
        assert!(out.is_empty());
        assert!(!timers.contains_key("vb"));

        // 4. An unhealthy sample resets the timer.
        let out = apply_dual_tier_exit_hysteresis(
            &prev_low,
            vec![],
            &active,
            &mk_rates(&[("vb", 500.0)]),
            &mut timers,
            10_000,
            false,
        );
        assert_eq!(out, vec!["vb".to_string()]);
        let out = apply_dual_tier_exit_hysteresis(
            &prev_low,
            vec!["vb".to_string()],
            &active,
            &mk_rates(&[("vb", 459.9)]),
            &mut timers,
            12_000,
            false,
        );
        assert_eq!(out, vec!["vb".to_string()]);
        assert!(!timers.contains_key("vb"));
        let out = apply_dual_tier_exit_hysteresis(
            &prev_low,
            vec![],
            &active,
            &mk_rates(&[("vb", 500.0)]),
            &mut timers,
            14_000,
            false,
        );
        assert_eq!(out, vec!["vb".to_string()]);
        assert_eq!(timers.get("vb").copied(), Some(14_000));

        // 5. Missing/stale/NaN measurements reset timer and never advance or exit.
        for bad_rates in [
            mk_rates(&[]),
            mk_rates(&[("vb", f64::NAN)]),
            mk_rates(&[("vb", f64::INFINITY)]),
        ] {
            timers.insert("vb".to_string(), 20_000);
            let out = apply_dual_tier_exit_hysteresis(
                &prev_low,
                vec![],
                &active,
                &bad_rates,
                &mut timers,
                25_000,
                false,
            );
            assert_eq!(out, vec!["vb".to_string()]);
            assert!(!timers.contains_key("vb"));
        }

        // 6. Independent timers for multiple low-tier peers.
        let prev_two: HashSet<String> = ["vb", "vc"].into_iter().map(str::to_string).collect();
        let _ = apply_dual_tier_exit_hysteresis(
            &prev_two,
            vec![],
            &active,
            &mk_rates(&[("vb", 500.0), ("vc", 400.0)]),
            &mut timers,
            30_000,
            false,
        );
        let out = apply_dual_tier_exit_hysteresis(
            &prev_two,
            vec![],
            &active,
            &mk_rates(&[("vb", 500.0), ("vc", 500.0)]),
            &mut timers,
            32_000,
            false,
        );
        assert_eq!(out.len(), 2);
        let out = apply_dual_tier_exit_hysteresis(
            &prev_two,
            vec![],
            &active,
            &mk_rates(&[("vb", 500.0), ("vc", 500.0)]),
            &mut timers,
            33_000,
            false,
        );
        // vb started at 30_000 -> exits at 33_000; vc started at 32_000 -> stays in low tier.
        assert_eq!(out, vec!["vc".to_string()]);
        assert!(!timers.contains_key("vb"));
        assert_eq!(timers.get("vc").copied(), Some(32_000));

        // 7. Peer removal / disconnect resets timer state and permits clean removal.
        let active_no_vb: HashSet<String> = ["va", "vc"].into_iter().map(str::to_string).collect();
        timers.insert("vb".to_string(), 30_000);
        let out = apply_dual_tier_exit_hysteresis(
            &prev_two,
            vec![],
            &active_no_vb,
            &mk_rates(&[("vc", 500.0)]),
            &mut timers,
            33_000,
            false,
        );
        assert_eq!(out, vec!["vc".to_string()]);
        assert!(!timers.contains_key("vb"));

        // 8. force_disable clears all timers immediately.
        let out = apply_dual_tier_exit_hysteresis(
            &prev_two,
            vec![],
            &active,
            &mk_rates(&[("vb", 500.0), ("vc", 500.0)]),
            &mut timers,
            40_000,
            true,
        );
        assert!(out.is_empty());
        assert!(timers.is_empty());
    }

    #[test]
    fn host_abr_downgrade_passes_loss_and_starvation_only_when_genuinely_starving() {
        // 1. Zero buffer + confirmed normal congestion activates protection (weak rate).
        let (r_norm, sp_norm) = select_host_abr_downgrade_target(
            750,
            507.6,
            86.0,
            false,
            0.034,
            0,
            false,
            false,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(sp_norm);
        assert_eq!(r_norm.expect("rung").target_kbps, 180); // ADSL-700k B2 inputs

        // 2. Zero buffer + emergency fast-drop activates protection.
        let (r_fast, sp_fast) = select_host_abr_downgrade_target(
            750,
            406.5,
            86.0,
            false,
            0.044,
            0,
            false,
            false,
            AbrDowngradeReason::EmergencyFastDrop,
        );
        assert!(sp_fast);
        assert_eq!(r_fast.expect("rung").target_kbps, 110); // MIXED-SPEED B2 inputs

        // 3. Zero buffer + sustained starvation activates protection (DUAL-TIER B2 inputs).
        let (r_dual, sp_dual) = select_host_abr_downgrade_target(
            750,
            1068.0,
            86.0,
            false,
            0.017,
            0,
            true,
            true,
            AbrDowngradeReason::EmergencyStarving,
        );
        assert!(sp_dual);
        assert_eq!(r_dual.expect("rung").target_kbps, 420);

        // 4. Zero buffer without a qualifying congestion trigger MUST NOT activate protection.
        let (r_none, sp_none) = select_host_abr_downgrade_target(
            750,
            500.0,
            86.0,
            false,
            0.0,
            0,
            false,
            false,
            AbrDowngradeReason::None,
        );
        assert!(!sp_none);
        assert_eq!(r_none.expect("rung").target_kbps, 280);
        assert!(!should_apply_starvation_protect(
            0,
            false,
            false,
            AbrDowngradeReason::VarGopStartupGrace,
            500.0,
            750,
        ));

        // 5. Nonzero buffer MUST NOT activate emergency protection even if abr_any_starving is true.
        let (r_low_buf, sp_low_buf) = select_host_abr_downgrade_target(
            750,
            500.0,
            86.0,
            false,
            0.0,
            500,
            true,
            true,
            AbrDowngradeReason::EmergencyStarving,
        );
        assert!(!sp_low_buf);
        assert_eq!(r_low_buf.expect("rung").target_kbps, 280);

        // 6. Clean-link rung decisions remain exactly unchanged.
        let (r_clean, sp_clean) = select_host_abr_downgrade_target(
            750,
            500.0,
            86.0,
            false,
            0.0,
            1_500,
            false,
            true,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(!sp_clean);
        assert_eq!(
            r_clean,
            epilod_core::p2p_stream::abr_target_for_throughput(750, 500.0, 86.0, false)
        );

        // Non-starving loss-aware deduction (500 kbps @ 7% NACK) drops 280k -> 180k.
        let (r_loss, sp_loss) = select_host_abr_downgrade_target(
            750,
            500.0,
            86.0,
            false,
            0.07,
            1_500,
            false,
            true,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(!sp_loss);
        assert_eq!(r_loss.expect("rung").target_kbps, 180);

        // Never selects >= current_target_kbps.
        let (r_floor, _) = select_host_abr_downgrade_target(
            80,
            500.0,
            24.0,
            false,
            0.10,
            0,
            true,
            true,
            AbrDowngradeReason::EmergencyStarving,
        );
        assert_eq!(r_floor, None);
    }

    #[test]
    fn b3_1_normal_congestion_skips_starve_protect_when_effective_rate_meets_target() {
        use epilod_core::p2p_stream::{
            abr_effective_throughput_kbps, ABR_NORMAL_HEADROOM_MULT, ABR_STARVING_HEADROOM_MULT,
        };
        let audio = 86.0;

        // 1. DUAL-TIER B3 runs 06, 07, 09 in startup fill (seen_buf=false): 0.78, 420k.
        for (peer_k, nack) in [(796.3, 0.049), (787.9, 0.0), (825.8, 0.048)] {
            let (_, eff) = abr_effective_throughput_kbps(peer_k, nack);
            assert!(
                eff >= 750.0,
                "expected eff >= 750 for ({peer_k}, {nack}), got {eff}"
            );
            let (rung, sp) = select_host_abr_downgrade_target(
                750,
                peer_k,
                audio,
                false,
                nack,
                0,
                false,
                false,
                AbrDowngradeReason::NormalCongestion,
            );
            assert!(
                !sp,
                "B3.2 startup fill must use 0.78 for ({peer_k}, {nack})"
            );
            assert_eq!(rung.expect("rung").target_kbps, 420);
        }

        // 2. Boundary: immediately below, equal to, and above current_target_kbps=750 (nack=0).
        let (r_below, sp_below) = select_host_abr_downgrade_target(
            750,
            749.9,
            audio,
            false,
            0.0,
            0,
            false,
            false,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(sp_below);
        assert_eq!(r_below.expect("rung").target_kbps, 280);

        let (r_eq, sp_eq) = select_host_abr_downgrade_target(
            750,
            750.0,
            audio,
            false,
            0.0,
            0,
            false,
            false,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(!sp_eq);
        assert_eq!(r_eq.expect("rung").target_kbps, 420);

        let (r_above, sp_above) = select_host_abr_downgrade_target(
            750,
            750.1,
            audio,
            false,
            0.0,
            0,
            false,
            false,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(!sp_above);
        assert_eq!(r_above.expect("rung").target_kbps, 420);

        // 3. ADSL-700k weak-link & MIXED-SPEED high-NACK inputs stay protected (0.62).
        let (r_adsl, sp_adsl) = select_host_abr_downgrade_target(
            750,
            559.9,
            audio,
            false,
            0.033,
            0,
            false,
            false,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(sp_adsl);
        assert_eq!(r_adsl.expect("rung").target_kbps, 180);

        let (r_mixed, sp_mixed) = select_host_abr_downgrade_target(
            750,
            516.0,
            audio,
            false,
            0.500,
            0,
            false,
            false,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(sp_mixed);
        assert_eq!(r_mixed.expect("rung").target_kbps, 80);

        // 4. All other qualifying triggers stay protected even when eff >= 750 & seen_buf=false.
        for reason in [
            AbrDowngradeReason::EmergencyFastDrop,
            AbrDowngradeReason::EmergencyStarving,
            AbrDowngradeReason::QpCongestion,
            AbrDowngradeReason::ManualLockStarving,
        ] {
            let (r, sp) = select_host_abr_downgrade_target(
                750, 787.9, audio, false, 0.0, 0, false, false, reason,
            );
            assert!(sp, "{reason:?} must keep 0.62 protection");
            assert_eq!(r.expect("rung").target_kbps, 280);
        }

        // 5. Confirmed sustained starvation keeps 0.62 even on NormalCongestion with eff >= 750.
        let (r_stv, sp_stv) = select_host_abr_downgrade_target(
            750,
            787.9,
            audio,
            false,
            0.0,
            0,
            true,
            false,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(sp_stv);
        assert_eq!(r_stv.expect("rung").target_kbps, 280);

        // 6. Nonzero buffer keeps 0.78 even with eff < 750, starving=true, seen_buf=true.
        let (r_nz, sp_nz) = select_host_abr_downgrade_target(
            750,
            500.0,
            audio,
            false,
            0.0,
            500,
            true,
            true,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(!sp_nz);
        assert_eq!(r_nz.expect("rung").target_kbps, 280);

        // 7. Non-finite / negative effective throughput stays fail-safe protected (0.62).
        for bad_rate in [f64::NAN, f64::INFINITY, -100.0] {
            assert!(should_apply_starvation_protect(
                0,
                false,
                false,
                AbrDowngradeReason::NormalCongestion,
                bad_rate,
                750,
            ));
        }

        // 8. Verify constants unchanged.
        assert_eq!(ABR_NORMAL_HEADROOM_MULT, 0.78);
        assert_eq!(ABR_STARVING_HEADROOM_MULT, 0.62);
    }

    #[test]
    fn b3_2_startup_fill_lifecycle_latch_and_dual_tier_isolation() {
        let mk_entry = |buf_ms: u32, updated_ms: u64, seen: bool| ViewerStatusEntry {
            buffered_ahead_ms: buf_ms,
            playhead_seg: 0,
            buffering: buf_ms < 800,
            updated_ms,
            starving_since_ms: None,
            last_urgent_seek_ms: 0,
            has_seen_playable_buffer: seen,
        };

        // 1-2. New entry starts false; zero buffer does not latch.
        let mut seen = false;
        seen = update_has_seen_playable_buffer(seen, 1, 1, 0);
        assert!(!seen);

        // 3. Stale/mismatched epoch packet cannot latch current epoch.
        seen = update_has_seen_playable_buffer(seen, 1, 2, 3_000);
        assert!(!seen);
        seen = update_has_seen_playable_buffer(seen, 3, 2, 3_000);
        assert!(!seen);

        // 4. Matching epoch positive buffer latches true monotonically.
        seen = update_has_seen_playable_buffer(seen, 2, 2, 1_500);
        assert!(seen);

        // 5. Later zero buffer does not clear the latch.
        seen = update_has_seen_playable_buffer(seen, 2, 2, 0);
        assert!(seen);

        // 6-7. Epoch reset (clear) & stale eviction/reconnect start fresh false.
        let mut status_map = std::collections::HashMap::<String, ViewerStatusEntry>::new();
        status_map.insert("va".to_string(), mk_entry(0, 1_000, true));
        status_map.clear();
        assert!(!status_map
            .get("va")
            .is_some_and(|v| v.has_seen_playable_buffer));

        status_map.insert("va".to_string(), mk_entry(0, 1_000, true));
        status_map.retain(|_, v| 8_000u64.saturating_sub(v.updated_ms) <= 6_000);
        assert!(!status_map
            .get("va")
            .is_some_and(|v| v.has_seen_playable_buffer));

        // 8. Post-startup zero-buffer underrun retains 0.62 even when eff >= target!
        let (r_underrun, sp_underrun) = select_host_abr_downgrade_target(
            750,
            787.9,
            86.0,
            false,
            0.0,
            0,
            false,
            true,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(sp_underrun);
        assert_eq!(r_underrun.expect("rung").target_kbps, 280);

        // 9. Dual-Tier: slow/non-contributing viewer with seen=true cannot contaminate fast tier.
        let main_only_entries = [("va".to_string(), mk_entry(0, 8_000, false))];
        let slow_entry = mk_entry(0, 8_000, true);
        assert!(slow_entry.has_seen_playable_buffer);
        let any_seen_main = main_only_entries
            .iter()
            .any(|(_, v)| v.has_seen_playable_buffer);
        assert!(!any_seen_main);
        let (r_dt_clean, sp_dt_clean) = select_host_abr_downgrade_target(
            750,
            787.9,
            86.0,
            false,
            0.0,
            0,
            false,
            any_seen_main,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(!sp_dt_clean);
        assert_eq!(r_dt_clean.expect("rung").target_kbps, 420);

        // 10. If ANY contributing ABR peer has seen playable buffer, protection remains enabled.
        let mixed_main_entries = [
            ("va".to_string(), mk_entry(0, 8_000, false)),
            ("vc".to_string(), mk_entry(0, 8_000, true)),
        ];
        let any_seen_mixed = mixed_main_entries
            .iter()
            .any(|(_, v)| v.has_seen_playable_buffer);
        assert!(any_seen_mixed);
        let (r_dt_prot, sp_dt_prot) = select_host_abr_downgrade_target(
            750,
            787.9,
            86.0,
            false,
            0.0,
            0,
            false,
            any_seen_mixed,
            AbrDowngradeReason::NormalCongestion,
        );
        assert!(sp_dt_prot);
        assert_eq!(r_dt_prot.expect("rung").target_kbps, 280);

        // 11. Invalid effective throughput target check (fail-safe 0.62).
        for bad_rate in [f64::NAN, -100.0] {
            let (r_bad, sp_bad) = select_host_abr_downgrade_target(
                750,
                bad_rate,
                86.0,
                false,
                0.0,
                0,
                false,
                false,
                AbrDowngradeReason::NormalCongestion,
            );
            assert!(sp_bad);
            assert!(r_bad.expect("rung").target_kbps < 750);
        }
    }

    #[test]
    fn urgent_seek_dispatch_respects_cache_and_global_cooldowns() {
        // Cached jump uses short 800ms cooldown.
        assert!(!evaluate_urgent_seek_dispatch(1_500, 1_000, 1_400, true));
        assert!(evaluate_urgent_seek_dispatch(1_800, 1_000, 1_700, true));

        // Out-of-cache jump uses 1200ms global cooldown.
        assert!(!evaluate_urgent_seek_dispatch(2_000, 0, 1_000, false));
        assert!(evaluate_urgent_seek_dispatch(2_200, 0, 1_000, false));
    }

    #[test]
    fn per_peer_send_queues_clear_peer_and_retain_below_seg_isolate_slow_peer() {
        let mut q = PerPeerSendQueues::new();
        let make_block =
            |seg_idx: u32, block_idx: u16| epilod_core::p2p_stream::StreamPacket::Block {
                session_id: [1u8; 16],
                epoch: 1,
                seg_idx,
                block_idx,
                total_blocks: 4,
                data: vec![0u8; 8],
            };
        let make_meta = |seg_idx: u32| epilod_core::p2p_stream::StreamPacket::SegmentMeta {
            session_id: [1u8; 16],
            epoch: 1,
            seg_idx,
            total_len: 100,
            duration_ms: 3000,
            total_blocks: 1,
            sha256: [0u8; 32],
            sig: [0u8; 64],
        };
        q.push_back(
            QueuedHostBlock {
                peer: "fast".into(),
                epoch: 1,
                approx_bytes: 64,
                pkt: make_block(1, 0),
            },
            None,
        );
        q.push_back(
            QueuedHostBlock {
                peer: "fast".into(),
                epoch: 1,
                approx_bytes: 64,
                pkt: make_block(3, 0),
            },
            None,
        );
        q.push_back(
            QueuedHostBlock {
                peer: "slow".into(),
                epoch: 1,
                approx_bytes: 64,
                pkt: make_meta(0),
            },
            None,
        );
        q.push_back(
            QueuedHostBlock {
                peer: "slow".into(),
                epoch: 1,
                approx_bytes: 64,
                pkt: make_block(0, 0),
            },
            None,
        );

        assert!(!q.peer_is_empty("fast"));
        assert!(!q.peer_is_empty("slow"));

        // Clearing slow peer must NOT disturb fast peer.
        q.clear_peer("slow");
        assert!(q.peer_is_empty("slow"));
        assert!(!q.peer_is_empty("fast"));

        // Truncating unsent >= seg 2 drops seg 3 while keeping seg 1 intact.
        q.retain_below_seg(2);
        let p = q.pop_next_ready(1, |_, _| true).expect("seg 1 remains");
        assert_eq!(p.peer, "fast");
        if let epilod_core::p2p_stream::StreamPacket::Block { seg_idx, .. } = p.pkt {
            assert_eq!(seg_idx, 1);
        } else {
            panic!("expected block");
        }
        assert!(q.is_empty());
    }

    #[test]
    fn per_peer_send_queues_contains_block_prevents_duplicate_recovery() {
        let mut q = PerPeerSendQueues::new();
        let make_block = |epoch: u32, seg_idx: u32, block_idx: u16| {
            epilod_core::p2p_stream::StreamPacket::Block {
                session_id: [2u8; 16],
                epoch,
                seg_idx,
                block_idx,
                total_blocks: 10,
                data: vec![0u8; 8],
            }
        };
        q.push_back(
            QueuedHostBlock {
                peer: "viewer_b".into(),
                epoch: 1,
                approx_bytes: 64,
                pkt: make_block(1, 0, 5),
            },
            None,
        );
        assert!(q.contains_block("viewer_b", 1, 0, 5));
        assert!(!q.contains_block("viewer_b", 1, 0, 6));
        assert!(!q.contains_block("viewer_b", 2, 0, 5));
        assert!(!q.contains_block("viewer_a", 1, 0, 5));
    }

    #[test]
    fn should_restart_host_for_seek_suppresses_double_restarts_near_fresh_epoch() {
        // Fresh epoch starting at 100s with frontier still at 100s (first segment encoding).
        assert!(!should_restart_host_for_seek(
            102.0, 100.0, 33, 99.0, 100.0, 3.0, 600
        ));
        // Far jump well past frontier + margin still restarts.
        assert!(should_restart_host_for_seek(
            500.0, 100.0, 33, 99.0, 100.0, 3.0, 600
        ));
        // Seek behind epoch_start_secs restarts.
        assert!(should_restart_host_for_seek(
            50.0, 100.0, 33, 99.0, 120.0, 3.0, 10_000
        ));
        // Oldest segment sitting at epoch_start_secs does not falsely trigger restart.
        assert!(!should_restart_host_for_seek(
            100.2, 100.0, 33, 100.0, 120.0, 3.0, 10_000
        ));
    }

    #[test]
    fn should_restart_host_for_seek_fast_path_is_asymmetric() {
        // Recently started epoch at 100s, frontier still 100s: a seek far behind must restart.
        assert!(should_restart_host_for_seek(
            98.0, 100.0, 0, 0.0, 100.0, 3.0, 600
        ));
        // Within the 0.5s lower tolerance: suppressed.
        assert!(!should_restart_host_for_seek(
            99.6, 100.0, 0, 0.0, 100.0, 3.0, 600
        ));
    }

    #[test]
    fn resolve_viewer_quality_target_picks_min_rung_and_respects_saver_cap() {
        let mut reqs = std::collections::HashMap::new();
        assert_eq!(resolve_viewer_quality_target(&reqs, false), None);

        reqs.insert("engy".to_string(), (750, 720));
        assert_eq!(
            resolve_viewer_quality_target(&reqs, false),
            Some((750, 720))
        );

        // Multi-viewer room: weakest viewer wins so nobody stalls.
        reqs.insert("omar".to_string(), (380, 480));
        assert_eq!(
            resolve_viewer_quality_target(&reqs, false),
            Some((380, 480))
        );

        // Host Data Saver mode caps requested quality cleanly.
        reqs.clear();
        reqs.insert("engy".to_string(), (1450, 1080));
        let saver = epilod_core::p2p_stream::DATA_SAVER_TARGET_RUNG;
        assert_eq!(
            resolve_viewer_quality_target(&reqs, true),
            Some((saver.target_kbps, saver.max_height))
        );
    }

    #[test]
    fn are_remux_durations_p2p_safe_rejects_x265_variable_and_long_gops() {
        assert!(!are_remux_durations_p2p_safe(&[], 3.0));
        assert!(!are_remux_durations_p2p_safe(
            &[2.4, 10.4, 4.1, 10.0, 3.2],
            3.0
        ));
        assert!(!are_remux_durations_p2p_safe(&[8.0, 8.0, 8.0], 3.0));
        assert!(!are_remux_durations_p2p_safe(&[2.0, 2.0, 2.0], 3.0));
        assert!(!are_remux_durations_p2p_safe(&[3.0, 3.0, 5.2], 3.0));
        assert!(are_remux_durations_p2p_safe(&[3.0, 3.0, 3.0, 1.2], 3.0));
        assert!(are_remux_durations_p2p_safe(
            &[3.003, 3.003, 2.999, 1.5],
            3.003
        ));
    }

    #[test]
    fn o8a_can_smart_remux_allows_10bit_sdr_hevc_and_rejects_hdr_dovi_and_bad_pixfmt() {
        let base = ProbedMediaInfo {
            has_video: true,
            video_codec: Some("hevc".into()),
            pix_fmt: Some("yuv420p".into()),
            total_bitrate_kbps: Some(900),
            ..Default::default()
        };
        let p = Path::new(r"D:\Movies\ep.mkv");
        assert!(can_smart_remux(p, &base, 900));
        assert!(can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("yuv420p10le".into()),
                ..base.clone()
            },
            900
        ));
        assert!(can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("p010le".into()),
                ..base.clone()
            },
            900
        ));
        // O8-B: HDR10 & HLG allowed strictly for 10-bit HEVC; contradictory/DoVi-P5/8-bit/H.264 rejected.
        assert!(can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("yuv420p10le".into()),
                is_hdr10: true,
                ..base.clone()
            },
            900
        ));
        assert!(can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("p010le".into()),
                is_hdr10: true,
                ..base.clone()
            },
            900
        ));
        assert!(can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("yuv420p10le".into()),
                is_hlg: true,
                ..base.clone()
            },
            900
        ));
        assert!(can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("p010le".into()),
                is_hlg: true,
                ..base.clone()
            },
            900
        ));
        // Contradictory HDR10 + HLG, DoVi-P5, 8-bit HDR, and H.264 HDR remain strictly rejected.
        assert!(!can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("yuv420p10le".into()),
                is_hdr10: true,
                is_hlg: true,
                ..base.clone()
            },
            900
        ));
        assert!(!can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("yuv420p10le".into()),
                is_hdr10: true,
                is_dovi_p5: true,
                ..base.clone()
            },
            900
        ));
        assert!(!can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("yuv420p".into()),
                is_hdr10: true,
                ..base.clone()
            },
            900
        ));
        assert!(!can_smart_remux(
            p,
            &ProbedMediaInfo {
                video_codec: Some("h264".into()),
                pix_fmt: Some("yuv420p10le".into()),
                is_hdr10: true,
                ..base.clone()
            },
            900
        ));
        assert!(!can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("yuv420p10le".into()),
                is_dovi_p5: true,
                ..base.clone()
            },
            900
        ));
        // Unsupported pixel formats and 10-bit H.264 (Hi10P) remain rejected.
        assert!(!can_smart_remux(
            p,
            &ProbedMediaInfo {
                pix_fmt: Some("yuv444p".into()),
                ..base.clone()
            },
            900
        ));
        assert!(!can_smart_remux(
            p,
            &ProbedMediaInfo {
                video_codec: Some("h264".into()),
                pix_fmt: Some("yuv420p10le".into()),
                ..base.clone()
            },
            900
        ));
        // Bitrate safety gate unchanged: > target_kbps + 120 rejected.
        assert!(can_smart_remux(
            p,
            &ProbedMediaInfo {
                total_bitrate_kbps: Some(1020),
                ..base.clone()
            },
            900
        ));
        assert!(!can_smart_remux(
            p,
            &ProbedMediaInfo {
                total_bitrate_kbps: Some(1021),
                ..base
            },
            900
        ));
    }

    #[test]
    fn o7b_var_gop_policy_fallback_and_abr_handoff_work() {
        // Variable-GOP eligibility policy: [0.50s, 6.50s], no 0.60s spread cap, no clamping.
        assert!(are_remux_durations_var_gop_safe(&[2.0, 4.0, 6.0]));
        assert!(are_remux_durations_var_gop_safe(&[1.8, 4.2, 2.5, 5.5]));
        assert!(are_remux_durations_var_gop_safe(&[0.50, 6.50]));
        assert!(!are_remux_durations_var_gop_safe(&[1.0, 3.0, 8.0]));
        assert!(!are_remux_durations_var_gop_safe(&[0.2, 3.0, 3.0]));
        assert!(!are_remux_durations_var_gop_safe(&[8.0, 8.0, 8.0]));
        assert!(!are_remux_durations_var_gop_safe(&[]));
        assert!(!are_remux_durations_var_gop_safe(&[f64::NAN, 3.0]));
        assert!(!are_remux_durations_var_gop_safe(&[f64::INFINITY, 3.0]));
        assert!(!are_remux_durations_var_gop_safe(&[-1.0, 3.0]));
        assert!(!are_remux_durations_var_gop_safe(&[0.0, 3.0]));

        // Dynamic fallback check: fail-closed on old, unknown, or stale viewers.
        let mut reg = epilod_core::p2p_stream::PeerCapsRegistry::new();
        let peers_a = vec!["alice".to_string()];
        let peers_ab = vec!["alice".to_string(), "bob".to_string()];
        // Unknown peer (missing entry) forces fallback.
        assert!(should_fallback_var_gop_to_transcode(
            true, &peers_a, &reg, 1_000, 8_000
        ));
        // Capable peer allows variable-GOP.
        reg.upsert(
            "alice",
            epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS,
            0,
            1_000,
        );
        assert!(!should_fallback_var_gop_to_transcode(
            true, &peers_a, &reg, 2_000, 8_000
        ));
        // Adding unknown bob forces fallback.
        assert!(should_fallback_var_gop_to_transcode(
            true, &peers_ab, &reg, 2_000, 8_000
        ));
        // Old bob (cap_bits == 0) forces fallback.
        reg.upsert("bob", 0, 0, 2_000);
        assert!(should_fallback_var_gop_to_transcode(
            true, &peers_ab, &reg, 2_000, 8_000
        ));
        // New bob allows variable-GOP until alice goes stale (> 8_000 ms).
        reg.upsert(
            "bob",
            epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS,
            0,
            9_000,
        );
        assert!(!should_fallback_var_gop_to_transcode(
            true, &peers_ab, &reg, 9_000, 8_000
        ));
        assert!(should_fallback_var_gop_to_transcode(
            true, &peers_ab, &reg, 9_001, 8_000
        ));
        // Non-var-GOP sessions never trigger fallback.
        assert!(!should_fallback_var_gop_to_transcode(
            false, &peers_ab, &reg, 9_001, 8_000
        ));

        // ABR SmartRemux -> Transcode handoff: [2.0, 4.0, 6.0], keyframes [0.0, 2.0, 6.0, 12.0].
        let kfs = [0.0, 2.0, 6.0, 12.0];
        let durs = [2.0, 4.0, 6.0];
        assert_eq!(
            compute_remux_handoff_secs(3, Some(&kfs), Some(&durs)),
            Some(12.0)
        );
        assert_eq!(compute_remux_handoff_secs(3, None, Some(&durs)), Some(12.0));
        assert_eq!(compute_remux_handoff_secs(2, Some(&kfs), None), Some(6.0));
        // Out-of-bounds / invalid returns None (never silently guesses uniform grid).
        assert_eq!(compute_remux_handoff_secs(4, Some(&kfs), Some(&durs)), None);
        assert_eq!(compute_remux_handoff_secs(3, None, None), None);
    }

    #[test]
    fn o7b_f1_f2_per_peer_var_gop_hold_and_active_max_height() {
        // O7B-F1: active_max_height preserves 720p and 1080p instead of hardcoding 720p.
        let host = StreamHostController::new();
        assert_eq!(host.active_max_height.load(Ordering::Relaxed), 720);
        host.active_max_height.store(1080, Ordering::Relaxed);
        assert_eq!(
            host.active_max_height
                .load(Ordering::Relaxed)
                .clamp(240, 1080),
            1080
        );

        // O7B-F2: Per-peer hold blocks ONLY unknown peer `bob`; capable peer `alice`
        // keeps receiving every queued block intact in FIFO order with zero drops.
        let mut reg = epilod_core::p2p_stream::PeerCapsRegistry::new();
        reg.upsert(
            "alice",
            epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS,
            0,
            1_000,
        );
        let peers = ["alice".to_string(), "bob".to_string()];
        let now_gate = 2_000u64;
        let blocked: std::collections::HashSet<String> = peers
            .iter()
            .filter(|p| !reg.supports_dynamic_durations(p, now_gate, 8_000))
            .cloned()
            .collect();
        assert!(!blocked.contains("alice"));
        assert!(blocked.contains("bob"));

        let mut q = PerPeerSendQueues::new();
        for seq in 0u16..3 {
            q.push_back(
                QueuedHostBlock {
                    peer: "alice".to_string(),
                    epoch: 1,
                    approx_bytes: 1_000,
                    pkt: epilod_core::p2p_stream::StreamPacket::Block {
                        session_id: [0x11; 16],
                        epoch: 1,
                        seg_idx: 0,
                        block_idx: seq,
                        total_blocks: 3,
                        data: vec![seq as u8],
                    },
                },
                None,
            );
            q.push_back(
                QueuedHostBlock {
                    peer: "bob".to_string(),
                    epoch: 1,
                    approx_bytes: 1_000,
                    pkt: epilod_core::p2p_stream::StreamPacket::Block {
                        session_id: [0x11; 16],
                        epoch: 1,
                        seg_idx: 0,
                        block_idx: seq,
                        total_blocks: 3,
                        data: vec![100 + seq as u8],
                    },
                },
                None,
            );
        }
        let mut alice_received = Vec::new();
        while let Some(item) = q.pop_next_ready(1, |peer, _| !blocked.contains(peer)) {
            assert_eq!(item.peer, "alice");
            if let epilod_core::p2p_stream::StreamPacket::Block { block_idx, .. } = item.pkt {
                alice_received.push(block_idx);
            }
        }
        assert_eq!(alice_received, vec![0, 1, 2]);
        // All 3 of bob's packets remain queued intact — zero drops, zero reordering.
        assert_eq!(q.len(), 3);
        // Once bob advertises capability, bob drains cleanly in order.
        let mut bob_received = Vec::new();
        while let Some(item) = q.pop_next_ready(1, |_, _| true) {
            assert_eq!(item.peer, "bob");
            if let epilod_core::p2p_stream::StreamPacket::Block { block_idx, .. } = item.pkt {
                bob_received.push(block_idx);
            }
        }
        assert_eq!(bob_received, vec![0, 1, 2]);
        assert_eq!(q.len(), 0);
    }

    #[test]
    fn should_use_d3d11va_for_media_skips_1080p_hevc_and_10bit_keeps_4k_8bit_and_av1() {
        let base = ProbedMediaInfo {
            has_video: true,
            ..Default::default()
        };
        assert!(!should_use_d3d11va_for_media(&ProbedMediaInfo {
            video_codec: Some("hevc".into()),
            pix_fmt: Some("yuv420p".into()),
            width: 1920,
            height: 1080,
            ..base.clone()
        }));
        assert!(!should_use_d3d11va_for_media(&ProbedMediaInfo {
            video_codec: Some("hevc".into()),
            pix_fmt: Some("yuv420p10le".into()),
            width: 1920,
            height: 1080,
            ..base.clone()
        }));
        assert!(should_use_d3d11va_for_media(&ProbedMediaInfo {
            video_codec: Some("hevc".into()),
            pix_fmt: Some("yuv420p".into()),
            width: 3840,
            height: 2160,
            ..base.clone()
        }));
        assert!(should_use_d3d11va_for_media(&ProbedMediaInfo {
            video_codec: Some("hevc".into()),
            pix_fmt: Some("yuv420p10le".into()),
            width: 3840,
            height: 2160,
            ..base.clone()
        }));
        assert!(should_use_d3d11va_for_media(&ProbedMediaInfo {
            video_codec: Some("av1".into()),
            pix_fmt: Some("yuv420p".into()),
            width: 1920,
            height: 1080,
            ..base
        }));
    }

    #[test]
    fn build_ffmpeg_args_omits_d3d11va_for_1080p_10bit_hevc() {
        let base_spec = FfmpegCommandSpec {
            input_path: PathBuf::from(r"D:\Movies\x265_10bit.mkv"),
            mode: HostEncodeMode::Transcode,
            encoder: StreamEncoderKind::HevcNvenc,
            use_d3d11va_decode: true,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(24, 1),
            audio_ff_index: None,
            audio_only_tee_port: None,
            media: ProbedMediaInfo {
                has_video: true,
                video_codec: Some("hevc".into()),
                pix_fmt: Some("yuv420p10le".into()),
                width: 1920,
                height: 1080,
                has_audio: true,
                audio_channels: 2,
                ..Default::default()
            },
        };
        let args_1080p = build_ffmpeg_args(&base_spec).join(" ");
        assert!(
            !args_1080p.contains("-hwaccel d3d11va"),
            "got: {args_1080p}"
        );

        let spec_4k = FfmpegCommandSpec {
            media: ProbedMediaInfo {
                width: 3840,
                height: 2160,
                ..base_spec.media.clone()
            },
            ..base_spec
        };
        let args_4k = build_ffmpeg_args(&spec_4k).join(" ");
        assert!(args_4k.contains("-hwaccel d3d11va"), "got: {args_4k}");
    }

    #[test]
    fn parses_multi_track_audio_interlaced_and_tbr_fallback() {
        let stderr = r#"
  Duration: 00:45:00.00, start: 0.000000, bitrate: 3200 kb/s
  Stream #0:0[0x100]: Video: mpeg2video (Main), yuv420p(tv, bottom first), 720x480 [SAR 32:27 DAR 16:9], 29.97 tbr, 90k tbn
  Stream #0:1(eng): Audio: eac3, 48000 Hz, 5.1(side), 640 kb/s
  Stream #0:2(ara): Audio: aac, 48000 Hz, mono, 64 kb/s
"#;
        let info = parse_ffmpeg_probe_stderr(stderr);
        assert!(info.has_video);
        assert!(info.is_interlaced);
        assert_eq!(info.fps_num, 30_000);
        assert_eq!(info.fps_den, 1_001);
        assert_eq!(info.audio_channels, 6);
        assert_eq!(info.audio_stream_channels, vec![(1, 6), (2, 1)]);

        let base_spec = FfmpegCommandSpec {
            input_path: PathBuf::from(r"D:\Movies\multi.mkv"),
            mode: HostEncodeMode::Transcode,
            encoder: StreamEncoderKind::Libx264,
            use_d3d11va_decode: false,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(info.fps_num, info.fps_den),
            audio_ff_index: Some(2),
            audio_only_tee_port: None,
            media: info.clone(),
        };
        let args_mono = build_ffmpeg_args(&base_spec).join(" ");
        assert!(!args_mono.contains("pan=stereo|"), "got: {args_mono}");
        assert!(
            args_mono.contains("bwdif=mode=0:parity=-1:deint=1"),
            "got: {args_mono}"
        );

        let args_51 = build_ffmpeg_args(&FfmpegCommandSpec {
            audio_ff_index: Some(1),
            media: ProbedMediaInfo {
                is_interlaced: false,
                ..info
            },
            ..base_spec
        })
        .join(" ");
        assert!(args_51.contains("pan=stereo|"), "got: {args_51}");
        assert!(!args_51.contains("bwdif="), "got: {args_51}");
    }

    #[test]
    fn build_ffmpeg_args_hdr10_hlg_setparams_zscale_and_444_d3d11va_guard() {
        let base_media = ProbedMediaInfo {
            has_video: true,
            video_codec: Some("hevc".into()),
            pix_fmt: Some("yuv420p10le".into()),
            width: 3840,
            height: 2160,
            has_audio: false,
            ..Default::default()
        };
        let base_spec = FfmpegCommandSpec {
            input_path: PathBuf::from(r"D:\Movies\hdr.mkv"),
            mode: HostEncodeMode::Transcode,
            encoder: StreamEncoderKind::Libx264,
            use_d3d11va_decode: true,
            vulkan_libplacebo: false,
            nvenc_tier: NvencQualityTier::Compat,
            nvenc_bframes: false,
            target_kbps: 750,
            max_width: 1280,
            max_height: 720,
            aligned_start_secs: 0.0,
            grid: compute_transcode_grid(24, 1),
            audio_ff_index: None,
            audio_only_tee_port: None,
            media: base_media.clone(),
        };

        let hdr10_args = build_ffmpeg_args(&FfmpegCommandSpec {
            media: ProbedMediaInfo {
                is_hdr10: true,
                ..base_media.clone()
            },
            ..base_spec.clone()
        })
        .join(" ");
        assert!(
            hdr10_args.contains(
                "setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc:range=tv,zscale=pin=bt2020:tin=smpte2084:min=bt2020nc:t=linear:npl=100"
            ),
            "got: {hdr10_args}"
        );

        let hlg_args = build_ffmpeg_args(&FfmpegCommandSpec {
            media: ProbedMediaInfo {
                is_hlg: true,
                is_hdr10: false,
                ..base_media.clone()
            },
            ..base_spec.clone()
        })
        .join(" ");
        assert!(
            hlg_args.contains(
                "setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv,zscale=pin=bt2020:tin=arib-std-b67:min=bt2020nc:t=linear:npl=100"
            ),
            "got: {hlg_args}"
        );

        // O8-B SmartRemux BSF signaling: exact HDR10 (16) and HLG (18); omitted for SDR.
        let remux_hdr10_args = build_ffmpeg_args(&FfmpegCommandSpec {
            mode: HostEncodeMode::SmartRemux,
            media: ProbedMediaInfo {
                video_codec: Some("hevc".into()),
                pix_fmt: Some("yuv420p10le".into()),
                is_hdr10: true,
                ..base_media.clone()
            },
            ..base_spec.clone()
        })
        .join(" ");
        assert!(
            remux_hdr10_args.contains(
                "-bsf:v hevc_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9"
            ),
            "got: {remux_hdr10_args}"
        );
        assert!(
            !remux_hdr10_args.contains("zscale"),
            "got: {remux_hdr10_args}"
        );

        let remux_hlg_args = build_ffmpeg_args(&FfmpegCommandSpec {
            mode: HostEncodeMode::SmartRemux,
            media: ProbedMediaInfo {
                video_codec: Some("hevc".into()),
                pix_fmt: Some("yuv420p10le".into()),
                is_hlg: true,
                ..base_media.clone()
            },
            ..base_spec.clone()
        })
        .join(" ");
        assert!(
            remux_hlg_args.contains(
                "-bsf:v hevc_metadata=colour_primaries=9:transfer_characteristics=18:matrix_coefficients=9"
            ),
            "got: {remux_hlg_args}"
        );
        assert!(!remux_hlg_args.contains("zscale"), "got: {remux_hlg_args}");

        let remux_sdr_args = build_ffmpeg_args(&FfmpegCommandSpec {
            mode: HostEncodeMode::SmartRemux,
            media: ProbedMediaInfo {
                video_codec: Some("hevc".into()),
                pix_fmt: Some("yuv420p10le".into()),
                ..base_media.clone()
            },
            ..base_spec.clone()
        })
        .join(" ");
        assert!(
            !remux_sdr_args.contains("hevc_metadata"),
            "got: {remux_sdr_args}"
        );

        for pf in ["yuv444p", "yuv422p10le"] {
            let m = ProbedMediaInfo {
                pix_fmt: Some(pf.into()),
                ..base_media.clone()
            };
            assert!(!should_use_d3d11va_for_media(&m), "expected false for {pf}");
            let a = build_ffmpeg_args(&FfmpegCommandSpec {
                media: m,
                ..base_spec.clone()
            })
            .join(" ");
            assert!(!a.contains("-hwaccel d3d11va"), "got for {pf}: {a}");
        }
    }

    #[tokio::test]
    async fn real_ffmpeg_universal_format_matrix_produces_valid_fmp4() {
        let ffmpeg = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("mpv")
            .join("ffmpeg.exe");
        if !ffmpeg.is_file() {
            return;
        }
        struct TempDirGuard(PathBuf);
        impl Drop for TempDirGuard {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let nonce = wall_now_ms();
        let dir = std::env::temp_dir().join(format!(
            "epilod_fmt_matrix_{}_{}",
            std::process::id(),
            nonce
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let _guard = TempDirGuard(dir.clone());

        async fn run_ff_gen(ffmpeg: &Path, args: &[&str], out_path: &Path) -> bool {
            let mut cmd = Command::new(ffmpeg);
            cmd.args(["-hide_banner", "-nostdin", "-y"])
                .args(args)
                .arg(out_path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            #[cfg(windows)]
            cmd.creation_flags(CREATE_NO_WINDOW);
            cmd.status().await.map(|s| s.success()).unwrap_or(false)
        }

        async fn verify_stream(
            ffmpeg: &Path,
            label: &str,
            input: &Path,
            mode: HostEncodeMode,
            audio_ff_index: Option<u32>,
        ) -> ProbedMediaInfo {
            let media = probe_media_file(ffmpeg, input).await;
            let grid = compute_transcode_grid(media.fps_num, media.fps_den);
            let spec = FfmpegCommandSpec {
                input_path: input.to_path_buf(),
                mode,
                encoder: StreamEncoderKind::Libx264,
                use_d3d11va_decode: should_use_d3d11va_for_media(&media),
                vulkan_libplacebo: false,
                nvenc_tier: NvencQualityTier::Compat,
                nvenc_bframes: false,
                target_kbps: 500,
                max_width: 854,
                max_height: 480,
                aligned_start_secs: 0.0,
                grid,
                audio_ff_index,
                audio_only_tee_port: None,
                media: media.clone(),
            };
            let args = build_ffmpeg_args(&spec);
            let mut cmd = Command::new(ffmpeg);
            cmd.args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);
            #[cfg(windows)]
            cmd.creation_flags(CREATE_NO_WINDOW);
            let mut child = cmd
                .spawn()
                .unwrap_or_else(|e| panic!("{label}: spawn failed: {e}"));
            let mut stdout = child.stdout.take().expect("stdout");
            let stderr = child.stderr.take().expect("stderr");
            let stderr_task = tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut se = stderr;
                let _ = se.read_to_end(&mut buf).await;
                String::from_utf8_lossy(&buf).into_owned()
            });
            let mut splitter = Fmp4StreamSplitter::new();
            let mut buf = vec![0u8; 32 * 1024];
            let mut got_init = false;
            let mut seg_count = 0usize;
            loop {
                let n = stdout.read(&mut buf).await.expect("read stdout");
                if n == 0 {
                    break;
                }
                let chunks = splitter
                    .push(&buf[..n])
                    .unwrap_or_else(|e| panic!("{label}: fMP4 split error: {e}"));
                for ch in chunks {
                    match ch {
                        Fmp4Chunk::Init(_) => got_init = true,
                        Fmp4Chunk::Segment(_) => seg_count += 1,
                    }
                }
            }
            let status = child.wait().await.expect("wait child");
            let se_text = stderr_task.await.unwrap_or_default();
            assert!(
                status.success(),
                "{label}: ffmpeg failed ({status}): {se_text}"
            );
            assert!(got_init, "{label}: missing init.mp4");
            assert!(seg_count >= 1, "{label}: expected >= 1 segment, got 0");
            media
        }

        // 1. HDR10 10-bit x265 (exercises CPU setparams + zscale tone-map)
        let f_hdr10 = dir.join("hdr10.mkv");
        assert!(
            run_ff_gen(
                &ffmpeg,
                &[
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=size=640x360:rate=24:duration=2",
                    "-pix_fmt",
                    "yuv420p10le",
                    "-color_primaries",
                    "bt2020",
                    "-color_trc",
                    "smpte2084",
                    "-colorspace",
                    "bt2020nc",
                    "-c:v",
                    "libx265",
                    "-preset",
                    "ultrafast",
                    "-x265-params",
                    "colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:log-level=error",
                ],
                &f_hdr10,
            )
            .await
        );
        let m_hdr10 = verify_stream(
            &ffmpeg,
            "hdr10_x265",
            &f_hdr10,
            HostEncodeMode::Transcode,
            None,
        )
        .await;
        assert!(m_hdr10.is_hdr10);

        // 2. HLG 10-bit x265 (exercises arib-std-b67 + zscale tone-map)
        let f_hlg = dir.join("hlg.mkv");
        assert!(
            run_ff_gen(
                &ffmpeg,
                &[
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=size=640x360:rate=24:duration=2",
                    "-pix_fmt",
                    "yuv420p10le",
                    "-color_primaries",
                    "bt2020",
                    "-color_trc",
                    "arib-std-b67",
                    "-colorspace",
                    "bt2020nc",
                    "-c:v",
                    "libx265",
                    "-preset",
                    "ultrafast",
                    "-x265-params",
                    "colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc:log-level=error",
                ],
                &f_hlg,
            )
            .await
        );
        let m_hlg =
            verify_stream(&ffmpeg, "hlg_x265", &f_hlg, HostEncodeMode::Transcode, None).await;
        assert!(m_hlg.is_hlg);

        // 3. Odd-dimension 853x480 4:4:4 H.264 MKV
        let f_444 = dir.join("odd_444.mkv");
        assert!(
            run_ff_gen(
                &ffmpeg,
                &[
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=size=853x480:rate=24:duration=2",
                    "-pix_fmt",
                    "yuv444p",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                ],
                &f_444,
            )
            .await
        );
        verify_stream(
            &ffmpeg,
            "odd_853x480_yuv444p",
            &f_444,
            HostEncodeMode::Transcode,
            None,
        )
        .await;

        // 4. Interlaced MPEG-2 .ts (verifies interlaced detection -> bwdif)
        let f_int = dir.join("interlaced.ts");
        assert!(
            run_ff_gen(
                &ffmpeg,
                &[
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=size=640x360:rate=29.97:duration=2",
                    "-flags",
                    "+ilme+ildct",
                    "-c:v",
                    "mpeg2video",
                ],
                &f_int,
            )
            .await
        );
        let m_int = verify_stream(
            &ffmpeg,
            "interlaced_mpeg2_ts",
            &f_int,
            HostEncodeMode::Transcode,
            None,
        )
        .await;
        assert!(
            m_int.is_interlaced,
            "expected interlaced detection on mpeg2 .ts"
        );

        // 5. Multi-track MKV (5.1 AC3 + mono AAC, selecting track 2)
        let f_multi = dir.join("multi.mkv");
        assert!(
            run_ff_gen(
                &ffmpeg,
                &[
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=size=640x360:rate=24:duration=2",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:sample_rate=48000:duration=2,aformat=channel_layouts=5.1",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=660:sample_rate=48000:duration=2,aformat=channel_layouts=mono",
                    "-map",
                    "0:v",
                    "-map",
                    "1:a",
                    "-map",
                    "2:a",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-c:a:0",
                    "ac3",
                    "-c:a:1",
                    "aac",
                ],
                &f_multi,
            )
            .await
        );
        let m_multi = verify_stream(
            &ffmpeg,
            "multitrack_51_mono_mkv",
            &f_multi,
            HostEncodeMode::Transcode,
            Some(2),
        )
        .await;
        assert!(m_multi.audio_stream_channels.contains(&(1, 6)));
        assert!(m_multi.audio_stream_channels.contains(&(2, 1)));

        // 6. Audio-only MP3 with attached cover art
        let f_art = dir.join("art.jpg");
        let f_mp3 = dir.join("track.mp3");
        assert!(
            run_ff_gen(
                &ffmpeg,
                &[
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=blue:s=160x160:d=0.1",
                    "-frames:v",
                    "1"
                ],
                &f_art,
            )
            .await
        );
        assert!(
            run_ff_gen(
                &ffmpeg,
                &[
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:sample_rate=44100:duration=2",
                    "-i",
                    f_art.to_str().unwrap(),
                    "-map",
                    "0:a",
                    "-map",
                    "1:v",
                    "-c:a",
                    "libmp3lame",
                    "-c:v",
                    "mjpeg",
                    "-disposition:v",
                    "attached_pic",
                ],
                &f_mp3,
            )
            .await
        );
        let m_mp3 = verify_stream(
            &ffmpeg,
            "mp3_attached_pic",
            &f_mp3,
            HostEncodeMode::AudioOnly,
            None,
        )
        .await;
        assert!(!m_mp3.has_video);
        assert!(m_mp3.has_audio);
    }

    #[test]
    fn evaluate_dual_tier_split_isolates_slow_peer_only_when_host_healthy() {
        let mut prev_low = std::collections::HashSet::new();
        let peers = vec![
            ("viewer_fast".to_string(), 1_200.0, 6_000, false),
            ("viewer_slow".to_string(), 220.0, 2_000, true),
        ];

        // Healthy host + mixed peers -> isolates slow peer.
        assert_eq!(
            evaluate_dual_tier_split(750, &peers, &prev_low, false, false),
            vec!["viewer_slow".to_string()]
        );

        // Congested host uplink -> disabled.
        assert!(evaluate_dual_tier_split(750, &peers, &prev_low, true, false).is_empty());

        // Data Saver -> disabled.
        assert!(evaluate_dual_tier_split(750, &peers, &prev_low, false, true).is_empty());

        // Single viewer -> disabled.
        let one = vec![("viewer_slow".to_string(), 220.0, 2_000, true)];
        assert!(evaluate_dual_tier_split(750, &one, &prev_low, false, false).is_empty());

        // Main rung already below 280k -> disabled.
        assert!(evaluate_dual_tier_split(240, &peers, &prev_low, false, false).is_empty());

        // Hysteresis keeps previously isolated slow peer on low tier until >= 460k.
        prev_low.insert("viewer_slow".to_string());
        let recovering = vec![
            ("viewer_fast".to_string(), 1_200.0, 6_000, false),
            ("viewer_slow".to_string(), 400.0, 6_000, false),
        ];
        assert_eq!(
            evaluate_dual_tier_split(750, &recovering, &prev_low, false, false),
            vec!["viewer_slow".to_string()]
        );
        let recovered = vec![
            ("viewer_fast".to_string(), 1_200.0, 6_000, false),
            ("viewer_slow".to_string(), 500.0, 6_000, false),
        ];
        assert!(evaluate_dual_tier_split(750, &recovered, &prev_low, false, false).is_empty());

        // Startup dead-zone regression: at 750k Main-Tier, a slow viewer at 360 kbps
        // (previously > 320k) is immediately isolated while the fast viewer stays HD.
        let empty_prev = std::collections::HashSet::new();
        let dead_zone = vec![
            ("viewer_fast".to_string(), 1_000.0, 5_000, false),
            ("viewer_slow".to_string(), 360.0, 1_500, true),
        ];
        assert_eq!(
            evaluate_dual_tier_split(750, &dead_zone, &empty_prev, false, false),
            vec!["viewer_slow".to_string()]
        );
        // Below 600k Main-Tier, the tighter 320 kbps threshold remains active.
        assert!(evaluate_dual_tier_split(420, &dead_zone, &empty_prev, false, false).is_empty());
    }

    #[test]
    fn compute_abr_handoff_seg_replaces_unsent_seg2_on_first_downgrade() {
        // 1. unsent_next=2, seg=2 encoded but NOT enqueued/transmitted -> replace seg=2 on first downgrade.
        assert_eq!(compute_abr_handoff_seg(8, 2, 0, true), 2);
        // 2. unsent_next=3 (seg=2 already enqueued/partially transmitted) -> preserve +1 cushion (4).
        assert_eq!(compute_abr_handoff_seg(8, 3, 0, true), 4);
        // 3. Upgrade or past seg=2 -> preserve +1 cushion (3).
        assert_eq!(compute_abr_handoff_seg(8, 2, 0, false), 3);
        // 4. Existing handoff_seg=1 behavior unchanged.
        assert_eq!(compute_abr_handoff_seg(8, 1, 0, true), 1);
        // 5. Repeated ABR transition keeps strictly monotonic handoff > last_abr_handoff_seg.
        assert_eq!(compute_abr_handoff_seg(8, 2, 2, true), 3);
        assert_eq!(compute_abr_handoff_seg(8, 1, 3, true), 4);
        // 6. Fallback when unsent_next == 0 or > encoded_next uses encoded_next.
        assert_eq!(compute_abr_handoff_seg(8, 0, 0, true), 8);
        assert_eq!(compute_abr_handoff_seg(4, 9, 0, true), 4);
    }

    #[test]
    fn quality_priority_protects_480p_floor_until_emergency_and_respects_data_saver() {
        // Quality-First banks 60 segs once warmed up, but stays at 6 in Data Saver or warmup.
        assert_eq!(
            compute_per_peer_lookahead_segs_with_priority(false, false, true, 12_000, 8_000),
            60
        );
        assert_eq!(
            compute_per_peer_lookahead_segs_with_priority(false, false, false, 12_000, 8_000),
            40
        );
        assert_eq!(
            compute_per_peer_lookahead_segs_with_priority(false, true, true, 12_000, 8_000),
            6
        );
        assert_eq!(
            compute_per_peer_lookahead_segs_with_priority(false, false, true, 4_000, 8_000),
            6
        );

        // Floor is 420k (480p) only when Quality-First is ON and Data Saver is OFF.
        assert_eq!(quality_priority_min_floor_kbps(false, true), 420);
        assert_eq!(quality_priority_min_floor_kbps(true, true), 80);
        assert_eq!(quality_priority_min_floor_kbps(false, false), 80);
    }

    #[test]
    fn evaluate_viewer_quality_request_gates_on_host_permission() {
        assert_eq!(
            evaluate_viewer_quality_request(true, 1450, 1080),
            ViewerQualityDecision::ApplyNow
        );
        assert_eq!(
            evaluate_viewer_quality_request(true, 0, 0),
            ViewerQualityDecision::ApplyNow
        );
        assert_eq!(
            evaluate_viewer_quality_request(false, 1450, 1080),
            ViewerQualityDecision::AskHostApproval {
                target_kbps: 1450,
                max_height: 1080,
            }
        );
        assert_eq!(
            evaluate_viewer_quality_request(false, 0, 720),
            ViewerQualityDecision::AskHostApproval {
                target_kbps: 0,
                max_height: 0,
            }
        );
        assert_eq!(
            evaluate_viewer_quality_request(false, 10, 120),
            ViewerQualityDecision::AskHostApproval {
                target_kbps: 80,
                max_height: 240,
            }
        );
        assert_eq!(
            evaluate_viewer_quality_request(false, 9999, 2160),
            ViewerQualityDecision::AskHostApproval {
                target_kbps: 3_800,
                max_height: 1_080,
            }
        );
    }

    #[test]
    fn bound_upload_probe_acked_bytes_caps_forged_and_overflow_values() {
        assert_eq!(bound_upload_probe_acked_bytes(0, 1_100, 32), 1_100);
        assert_eq!(bound_upload_probe_acked_bytes(30_000, 10_000, 32), 35_200);
        assert_eq!(
            bound_upload_probe_acked_bytes(u32::MAX, u32::MAX, 32),
            35_200
        );
        assert_eq!(bound_upload_probe_acked_bytes(0, 5_000, 0), 0);
        assert_eq!(
            bound_upload_probe_acked_bytes(0, u32::MAX, u16::MAX),
            u16::MAX as u32 * 1_100
        );
    }

    #[test]
    fn dual_tier_main_tier_nack_ratio_isolates_slow_peer_drops() {
        let mut sent = std::collections::HashMap::new();
        let mut rec = std::collections::HashMap::new();
        sent.insert("fast".to_string(), 100);
        rec.insert("fast".to_string(), 1);
        sent.insert("slow".to_string(), 100);
        rec.insert("slow".to_string(), 30);

        let global_ratio = compute_abr_nack_ratio(
            false,
            &["fast".to_string(), "slow".to_string()],
            &sent,
            &rec,
            200,
            31,
        );
        assert!(
            global_ratio > 0.14,
            "global ratio includes slow peer drops: {global_ratio}"
        );

        let main_only_ratio =
            compute_abr_nack_ratio(true, &["fast".to_string()], &sent, &rec, 200, 31);
        assert!(
            main_only_ratio < 0.02,
            "main-tier ratio must isolate slow peer drops: {main_only_ratio}"
        );
    }

    #[test]
    fn init_chunk_pacing_keeps_small_init_instant_and_bounds_weak_uplink_bursts() {
        // First 8 chunks (~8.8 KiB) must send with zero delay on any link speed.
        for idx in 0..INIT_CHUNK_BURST_FREE_COUNT {
            assert_eq!(init_chunk_pacing_delay_us(idx, 120), 0);
            assert_eq!(init_chunk_pacing_delay_us(idx, 250), 0);
            assert_eq!(init_chunk_pacing_delay_us(idx, 5_000), 0);
        }
        // Beyond 8 chunks, delay is bounded to [1_000us, 15_000us] and scales inversely with bitrate.
        let slow = init_chunk_pacing_delay_us(8, 250);
        let ultra_slow = init_chunk_pacing_delay_us(8, 80);
        let fast = init_chunk_pacing_delay_us(8, 10_000);
        assert_eq!(ultra_slow, 15_000);
        assert!(
            slow > fast,
            "expected slower link delay {slow} > fast {fast}"
        );
        assert!(slow <= 15_000);
        assert_eq!(fast, 1_000);
        // Worst-case 256 KiB init (~238 chunks) finishes pacing in well under 3.5s at 250 kbps
        // without blocking forever or dropping into a deadlock.
        let total_us: u64 = (0..238)
            .map(|idx| init_chunk_pacing_delay_us(idx, 250))
            .sum();
        assert!(total_us > 0 && total_us <= 3_500_000);
    }

    #[test]
    fn pending_init_transfers_enforces_fairness_epoch_freshness_disconnect_and_cap() {
        use epilod_core::p2p_stream::STREAM_BLOCK_PAYLOAD_BYTES;
        let sid = [0x42u8; 16];
        let other_sid = [0x99u8; 16];
        let sig = [0u8; 64];
        let mut sched = PendingInitTransfers::default();

        // 1. Small init (<= 8 chunks) needs zero queued tail.
        let small_bytes = Arc::new(vec![1u8; 4 * STREAM_BLOCK_PAYLOAD_BYTES]);
        assert!(sched.schedule(PendingInitTransfer {
            target: InitTransferTarget::Direct("small".into()),
            kind: InitTransferKind::Video,
            session_id: sid,
            epoch: 2,
            total_len: small_bytes.len() as u32,
            total_chunks: 4,
            sig,
            bytes: small_bytes,
            next_chunk: 4,
            next_send_at_us: 0,
        }));
        assert!(sched.is_empty());

        // 2. Two concurrent large inits alternate fairly in strict ascending chunk order.
        let large_a = Arc::new(vec![0xAAu8; 10 * STREAM_BLOCK_PAYLOAD_BYTES]);
        let large_b = Arc::new(vec![0xBBu8; 10 * STREAM_BLOCK_PAYLOAD_BYTES]);
        assert!(sched.schedule(PendingInitTransfer {
            target: InitTransferTarget::Direct("alice".into()),
            kind: InitTransferKind::Video,
            session_id: sid,
            epoch: 2,
            total_len: large_a.len() as u32,
            total_chunks: 10,
            sig,
            bytes: large_a,
            next_chunk: 8,
            next_send_at_us: 1_000,
        }));
        assert!(sched.schedule(PendingInitTransfer {
            target: InitTransferTarget::Direct("bob".into()),
            kind: InitTransferKind::Audio,
            session_id: sid,
            epoch: 2,
            total_len: large_b.len() as u32,
            total_chunks: 10,
            sig,
            bytes: large_b,
            next_chunk: 8,
            next_send_at_us: 1_000,
        }));
        // Before due timestamp, nothing blocks or pops.
        assert!(sched.pop_next_due(500, &sid, 2, 250).is_none());

        let c1 = sched.pop_next_due(1_000, &sid, 2, 250).unwrap();
        let c2 = sched.pop_next_due(1_000, &sid, 2, 250).unwrap();
        assert_eq!(c1.target, InitTransferTarget::Direct("alice".into()));
        assert_eq!(c1.chunk_idx, 8);
        assert!(!c1.is_final);
        assert_eq!(c2.target, InitTransferTarget::Direct("bob".into()));
        assert_eq!(c2.chunk_idx, 8);
        assert!(!c2.is_final);

        // 3. Epoch change drops stale Video AND Audio init without emitting final chunk.
        assert!(sched.pop_next_due(100_000, &sid, 3, 250).is_none());
        assert!(sched.is_empty());

        // 4. Session mismatch and peer disconnect cancel pending transfers cleanly.
        let bytes_c = Arc::new(vec![0xCCu8; 10 * STREAM_BLOCK_PAYLOAD_BYTES]);
        assert!(sched.schedule(PendingInitTransfer {
            target: InitTransferTarget::Direct("charlie".into()),
            kind: InitTransferKind::Video,
            session_id: other_sid,
            epoch: 3,
            total_len: bytes_c.len() as u32,
            total_chunks: 10,
            sig,
            bytes: Arc::clone(&bytes_c),
            next_chunk: 8,
            next_send_at_us: 0,
        }));
        assert!(sched.pop_next_due(0, &sid, 3, 250).is_none());
        assert!(sched.is_empty());

        assert!(sched.schedule(PendingInitTransfer {
            target: InitTransferTarget::Direct("dave".into()),
            kind: InitTransferKind::Video,
            session_id: sid,
            epoch: 3,
            total_len: bytes_c.len() as u32,
            total_chunks: 10,
            sig,
            bytes: Arc::clone(&bytes_c),
            next_chunk: 8,
            next_send_at_us: 0,
        }));
        sched.remove_peer("dave");
        assert!(sched.is_empty());

        // 5. Queue capacity remains strictly bounded at MAX_PENDING_INIT_TRANSFERS.
        for i in 0..MAX_PENDING_INIT_TRANSFERS {
            assert!(sched.schedule(PendingInitTransfer {
                target: InitTransferTarget::Direct(format!("p{i}")),
                kind: InitTransferKind::Video,
                session_id: sid,
                epoch: 3,
                total_len: bytes_c.len() as u32,
                total_chunks: 10,
                sig,
                bytes: Arc::clone(&bytes_c),
                next_chunk: 8,
                next_send_at_us: 0,
            }));
        }
        assert_eq!(sched.len(), MAX_PENDING_INIT_TRANSFERS);
        assert!(!sched.schedule(PendingInitTransfer {
            target: InitTransferTarget::Direct("overflow".into()),
            kind: InitTransferKind::Video,
            session_id: sid,
            epoch: 3,
            total_len: bytes_c.len() as u32,
            total_chunks: 10,
            sig,
            bytes: bytes_c,
            next_chunk: 8,
            next_send_at_us: 0,
        }));
        assert_eq!(sched.len(), MAX_PENDING_INIT_TRANSFERS);
    }

    #[test]
    fn pending_init_transfers_prevents_restart_and_recovers_after_full_queue() {
        use epilod_core::p2p_stream::STREAM_BLOCK_PAYLOAD_BYTES;
        let sid_a = [0x11u8; 16];
        let sid_b = [0x22u8; 16];
        let sig_a = [0xA1u8; 64];
        let sig_b = [0xB2u8; 64];
        let payload_a = Arc::new(vec![0xAAu8; 11 * STREAM_BLOCK_PAYLOAD_BYTES]);
        let payload_b = Arc::new(vec![0xBBu8; 11 * STREAM_BLOCK_PAYLOAD_BYTES]);
        let target = InitTransferTarget::Direct("alice".into());
        let mut sched = PendingInitTransfers::default();

        // 1. Enqueue large transfer and advance partial progress (chunk 8 sent, chunk 9 next).
        assert!(sched.schedule(PendingInitTransfer {
            target: target.clone(),
            kind: InitTransferKind::Video,
            session_id: sid_a,
            epoch: 2,
            total_len: payload_a.len() as u32,
            total_chunks: 11,
            sig: sig_a,
            bytes: Arc::clone(&payload_a),
            next_chunk: 8,
            next_send_at_us: 0,
        }));
        assert!(sched.has_active(
            &target,
            InitTransferKind::Video,
            &sid_a,
            2,
            payload_a.len() as u32,
            &sig_a,
        ));
        let c8 = sched.pop_next_due(0, &sid_a, 2, 250).unwrap();
        assert_eq!(c8.chunk_idx, 8);
        assert!(!c8.is_final);

        // 2. Repeated enqueue of identical fresh payload must NOT reset next_chunk back to 8.
        assert!(sched.schedule(PendingInitTransfer {
            target: target.clone(),
            kind: InitTransferKind::Video,
            session_id: sid_a,
            epoch: 2,
            total_len: payload_a.len() as u32,
            total_chunks: 11,
            sig: sig_a,
            bytes: Arc::clone(&payload_a),
            next_chunk: 8,
            next_send_at_us: 0,
        }));
        let c9 = sched.pop_next_due(100_000, &sid_a, 2, 250).unwrap();
        assert_eq!(c9.chunk_idx, 9);
        assert!(!c9.is_final);

        // 3. Stale epoch / changed payload replaces immediately and restarts at chunk 8.
        assert!(!sched.has_active(
            &target,
            InitTransferKind::Video,
            &sid_a,
            3,
            payload_b.len() as u32,
            &sig_b,
        ));
        assert!(sched.schedule(PendingInitTransfer {
            target: target.clone(),
            kind: InitTransferKind::Video,
            session_id: sid_a,
            epoch: 3,
            total_len: payload_b.len() as u32,
            total_chunks: 11,
            sig: sig_b,
            bytes: Arc::clone(&payload_b),
            next_chunk: 8,
            next_send_at_us: 0,
        }));
        let r8 = sched.pop_next_due(200_000, &sid_a, 3, 250).unwrap();
        assert_eq!(r8.epoch, 3);
        assert_eq!(r8.chunk_idx, 8);

        // 4. Changed session replaces cleanly.
        assert!(sched.schedule(PendingInitTransfer {
            target: target.clone(),
            kind: InitTransferKind::Video,
            session_id: sid_b,
            epoch: 3,
            total_len: payload_b.len() as u32,
            total_chunks: 11,
            sig: sig_b,
            bytes: Arc::clone(&payload_b),
            next_chunk: 8,
            next_send_at_us: 0,
        }));
        assert!(sched.pop_next_due(300_000, &sid_b, 3, 250).is_some());
        assert!(sched.pop_next_due(400_000, &sid_b, 3, 250).is_some());
        let done = sched.pop_next_due(500_000, &sid_b, 3, 250).unwrap();
        assert!(done.is_final);
        assert!(sched.is_empty());

        // 5. Full queue rejects new target; freeing one slot allows retry to succeed.
        for i in 0..MAX_PENDING_INIT_TRANSFERS {
            assert!(sched.schedule(PendingInitTransfer {
                target: InitTransferTarget::Direct(format!("peer-{i}")),
                kind: InitTransferKind::Video,
                session_id: sid_b,
                epoch: 3,
                total_len: payload_b.len() as u32,
                total_chunks: 11,
                sig: sig_b,
                bytes: Arc::clone(&payload_b),
                next_chunk: 8,
                next_send_at_us: 0,
            }));
        }
        let late_target = InitTransferTarget::Direct("late".into());
        assert!(!sched.schedule(PendingInitTransfer {
            target: late_target.clone(),
            kind: InitTransferKind::Video,
            session_id: sid_b,
            epoch: 3,
            total_len: payload_b.len() as u32,
            total_chunks: 11,
            sig: sig_b,
            bytes: Arc::clone(&payload_b),
            next_chunk: 8,
            next_send_at_us: 0,
        }));
        sched.remove_peer("peer-0");
        assert!(sched.schedule(PendingInitTransfer {
            target: late_target,
            kind: InitTransferKind::Video,
            session_id: sid_b,
            epoch: 3,
            total_len: payload_b.len() as u32,
            total_chunks: 11,
            sig: sig_b,
            bytes: payload_b,
            next_chunk: 8,
            next_send_at_us: 0,
        }));
        assert_eq!(sched.len(), MAX_PENDING_INIT_TRANSFERS);
    }
}
