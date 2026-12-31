use crate::room_control::RoomControlSummary;
use crate::syncplay::{
    map_room_to_local_piecewise, RoomParticipantUpdate, TimelineSegment, TimelineTransform,
    WireFileInfo,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const CLOUD_DEFAULT_ENDPOINT: &str = "wss://epilod-sync.ahmednazief.workers.dev";
pub const CLOUD_PROTOCOL_VERSION: u8 = 1;

pub fn sha256_hex(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    let digest = h.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Room-salted SHA-256 password hash so plaintext passwords never leave the device.
pub fn hash_room_password(wire_room: &str, password: &str) -> String {
    sha256_hex(&format!("epilod-pw-v1:{}:{}", wire_room.trim(), password))
}

/// Derives a `/peek` proof token from knowledge of the room code or password.
pub fn peek_proof_for_room(wire_room: &str, secret: &str) -> String {
    sha256_hex(&format!(
        "epilod-peek-v1:{}:{}",
        wire_room.trim(),
        secret.trim()
    ))
}

/// Resolves the shared secret used for `/peek` proof generation across both join and room probing.
pub fn default_peek_secret<'a>(
    wire_room: &'a str,
    six_digit: Option<&'a str>,
    password: Option<&'a str>,
) -> &'a str {
    password
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .or_else(|| six_digit.map(str::trim).filter(|s| !s.is_empty()))
        .unwrap_or(wire_room)
}

fn percent_encode_query_value(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn build_cloud_ws_url(endpoint: &str, wire_room: &str) -> String {
    let base = endpoint.trim().trim_end_matches('/');
    format!(
        "{base}/ws?v={CLOUD_PROTOCOL_VERSION}&room={}",
        percent_encode_query_value(wire_room.trim())
    )
}

pub fn build_cloud_http_base(endpoint: &str) -> String {
    let trimmed = endpoint.trim().trim_end_matches('/');
    if let Some(rest) = trimmed.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("ws://") {
        format!("http://{rest}")
    } else {
        format!("https://{trimmed}")
    }
}

pub fn build_cloud_peek_path_with_proofs(wire_rooms: &[String], proofs: &[String]) -> String {
    let rooms_part = wire_rooms
        .iter()
        .take(8)
        .map(|r| format!("room={}", percent_encode_query_value(r.trim())))
        .collect::<Vec<_>>()
        .join("&");
    if proofs.is_empty() {
        return format!("/peek?{rooms_part}");
    }
    let proofs_part = proofs
        .iter()
        .take(8)
        .map(|p| percent_encode_query_value(p.trim()))
        .collect::<Vec<_>>()
        .join(",");
    format!("/peek?{rooms_part}&proofs={proofs_part}")
}

/// Parses an HTTP/1.x response into `(status_code, decoded_body)`, properly handling
/// both plain responses and `Transfer-Encoding: chunked` multi-chunk responses.
pub fn decode_http_response_body(raw: &[u8]) -> Option<(u16, Vec<u8>)> {
    let header_end = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
    let header_str = std::str::from_utf8(&raw[..header_end]).ok()?;
    let mut lines = header_str.lines();
    let status_line = lines.next()?;
    let status: u16 = status_line.split_whitespace().nth(1)?.parse().ok()?;

    let is_chunked = lines.any(|line| {
        if let Some((k, v)) = line.split_once(':') {
            k.trim().eq_ignore_ascii_case("transfer-encoding")
                && v.to_ascii_lowercase().contains("chunked")
        } else {
            false
        }
    });

    let body_bytes = &raw[header_end + 4..];
    if !is_chunked {
        return Some((status, body_bytes.to_vec()));
    }

    let mut out = Vec::with_capacity(body_bytes.len());
    let mut pos = 0usize;
    while pos < body_bytes.len() {
        let rem = &body_bytes[pos..];
        let crlf = rem.windows(2).position(|w| w == b"\r\n")?;
        let size_line = std::str::from_utf8(&rem[..crlf]).ok()?.trim();
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(size_hex, 16).ok()?;
        pos += crlf + 2;
        if chunk_len == 0 {
            break;
        }
        if pos + chunk_len > body_bytes.len() {
            return None;
        }
        out.extend_from_slice(&body_bytes[pos..pos + chunk_len]);
        pos += chunk_len;
        if pos + 2 <= body_bytes.len() && &body_bytes[pos..pos + 2] == b"\r\n" {
            pos += 2;
        }
    }
    Some((status, out))
}

#[derive(Debug, Clone, Copy)]
struct ClockSample {
    at_ms: f64,
    rtt_ms: f64,
    offset_ms: f64,
}

const CLOCK_WINDOW_MS: f64 = 300_000.0; // 5 minutes
const CLOCK_MAX_SAMPLES: usize = 16;

/// Estimates `server_time_ms - local_time_ms` using a windowed minimum-RTT
/// filter so transient Wi-Fi spikes are ignored while route changes recover.
#[derive(Debug, Clone, Default)]
pub struct ClockSyncEstimator {
    samples: Vec<ClockSample>,
    offset_ms: f64,
    jitter_ms: f64,
    last_rtt_ms: Option<f64>,
    smoothed_rtt_ms: Option<f64>,
    sample_count: u32,
}

impl ClockSyncEstimator {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record_pong(&mut self, client_send_ms: f64, client_recv_ms: f64, server_time_ms: f64) {
        if !client_send_ms.is_finite()
            || !client_recv_ms.is_finite()
            || !server_time_ms.is_finite()
            || client_recv_ms < client_send_ms
        {
            return;
        }
        let rtt = client_recv_ms - client_send_ms;
        let midpoint = client_send_ms + rtt * 0.5;
        let candidate_offset = server_time_ms - midpoint;
        self.push_sample(client_recv_ms, rtt, candidate_offset);
    }

    /// NTP 4-timestamp clock sample (`t1`: client send, `t2`: server recv, `t3`: server send,
    /// `t4`: client recv) that subtracts server processing time `t3 - t2`.
    pub fn record_ntp_sample(
        &mut self,
        t1_client_send_ms: f64,
        t2_server_recv_ms: f64,
        t3_server_send_ms: f64,
        t4_client_recv_ms: f64,
    ) {
        if !t1_client_send_ms.is_finite()
            || !t2_server_recv_ms.is_finite()
            || !t3_server_send_ms.is_finite()
            || !t4_client_recv_ms.is_finite()
            || t4_client_recv_ms < t1_client_send_ms
        {
            return;
        }
        let server_proc = (t3_server_send_ms - t2_server_recv_ms).max(0.0);
        let raw_rtt = t4_client_recv_ms - t1_client_send_ms;
        if server_proc > raw_rtt + 50.0 {
            return;
        }
        let rtt = (raw_rtt - server_proc).max(0.0);
        let candidate_offset = ((t2_server_recv_ms - t1_client_send_ms)
            + (t3_server_send_ms - t4_client_recv_ms))
            * 0.5;
        self.push_sample(t4_client_recv_ms, rtt, candidate_offset);
    }

    fn push_sample(&mut self, client_recv_ms: f64, rtt: f64, candidate_offset: f64) {
        if rtt > 15_000.0 || !candidate_offset.is_finite() {
            return;
        }
        self.sample_count = self.sample_count.saturating_add(1);
        self.record_rtt_only(rtt);

        self.samples
            .retain(|s| (client_recv_ms - s.at_ms) <= CLOCK_WINDOW_MS && client_recv_ms >= s.at_ms);

        let window_best = self.samples.iter().map(|s| s.rtt_ms).reduce(f64::min);

        match window_best {
            None => {
                self.offset_ms = candidate_offset;
            }
            Some(best) if rtt <= best + 15.0 => {
                if best > 250.0 && rtt + 50.0 < best {
                    // Fast recovery when an earlier cold-start sample was captured during bufferbloat.
                    self.offset_ms = self.offset_ms * 0.15 + candidate_offset * 0.85;
                } else if self.sample_count >= 3
                    && rtt > 200.0
                    && (candidate_offset - self.offset_ms).abs() > rtt * 0.6
                {
                    // Guard against asymmetric packet-loss spikes on high-RTT links.
                    self.offset_ms = self.offset_ms * 0.80 + candidate_offset * 0.20;
                } else {
                    self.offset_ms = self.offset_ms * 0.35 + candidate_offset * 0.65;
                }
            }
            Some(_) => {}
        }

        self.samples.push(ClockSample {
            at_ms: client_recv_ms,
            rtt_ms: rtt,
            offset_ms: candidate_offset,
        });
        if self.samples.len() > CLOCK_MAX_SAMPLES {
            // Evict the worst-RTT sample (excluding the newly pushed one) so noisy
            // high-ping/packet-loss probes never push out the cleanest RTT anchor.
            if let Some((worst_idx, _)) = self.samples[..self.samples.len() - 1]
                .iter()
                .enumerate()
                .max_by(|(_, a), (_, b)| a.rtt_ms.total_cmp(&b.rtt_ms))
            {
                self.samples.remove(worst_idx);
            } else {
                self.samples.remove(0);
            }
        }

        // If the minimum RTT in the window shifted up (e.g. VPN/route change),
        // re-anchor offset to the lowest-RTT sample in the current window.
        if let Some(best_sample) = self
            .samples
            .iter()
            .min_by(|a, b| a.rtt_ms.total_cmp(&b.rtt_ms))
        {
            if let Some(prev_best) = window_best {
                if best_sample.rtt_ms > prev_best + 15.0 {
                    if best_sample.rtt_ms <= 250.0 {
                        self.offset_ms = best_sample.offset_ms;
                    } else {
                        self.offset_ms = self.offset_ms * 0.50 + best_sample.offset_ms * 0.50;
                    }
                }
            }
        }
    }

    /// Updates rolling RTT and jitter EWMA from lightweight keepalive `"pong"` frames.
    pub fn record_rtt_only(&mut self, rtt_ms: f64) {
        if !rtt_ms.is_finite() || !(0.0..=15_000.0).contains(&rtt_ms) {
            return;
        }
        if let Some(prev) = self.last_rtt_ms {
            let delta = (rtt_ms - prev).abs().min(2_500.0);
            let alpha = if delta < self.jitter_ms { 0.30 } else { 0.20 };
            self.jitter_ms = (self.jitter_ms * (1.0 - alpha) + delta * alpha).min(1_500.0);
        }
        self.last_rtt_ms = Some(rtt_ms);
        self.smoothed_rtt_ms = Some(match self.smoothed_rtt_ms {
            None => rtt_ms,
            Some(prev) => prev * 0.7 + rtt_ms * 0.3,
        });
    }

    /// Returns true when clock sync has too few samples or only high-RTT bufferbloated samples,
    /// signaling the session loop to run faster background `Ping` calibration until a clean sample arrives.
    pub fn needs_fast_calibration(&self) -> bool {
        self.sample_count < 3
            || (self.sample_count < 8 && self.best_rtt_ms().unwrap_or(f64::INFINITY) > 220.0)
    }

    pub fn estimated_server_ms(&self, local_now_ms: f64) -> f64 {
        local_now_ms + self.offset_ms
    }

    pub fn offset_ms(&self) -> f64 {
        self.offset_ms
    }

    pub fn best_rtt_ms(&self) -> Option<f64> {
        self.samples
            .iter()
            .map(|s| s.rtt_ms)
            .reduce(f64::min)
            .or(self.last_rtt_ms)
    }

    pub fn last_rtt_ms(&self) -> Option<f64> {
        self.last_rtt_ms
    }

    pub fn smoothed_rtt_ms(&self) -> Option<f64> {
        self.smoothed_rtt_ms
    }

    pub fn jitter_ms(&self) -> f64 {
        self.jitter_ms
    }

    pub fn sample_count(&self) -> u32 {
        self.sample_count
    }
}

pub const STREAM_MICRO_STRETCH_SPEED: f64 = 0.96;
pub const STREAM_MICRO_STRETCH_ENTER_MS: u64 = 3_200;
pub const STREAM_MICRO_STRETCH_EXIT_MS: u64 = 5_500;
pub const STREAM_MICRO_STRETCH_MIN_REMAINING_SECS: f64 = 12.0;

/// Hysteresis guard for imperceptible `0.96×` playback speed cushion recovery on P2P viewers.
/// Prevents hard buffer freezes on weak/jittery links while respecting pause and EOF.
pub fn update_stream_micro_stretch(
    currently_active: bool,
    buffered_ahead_ms: u64,
    is_eof: bool,
    remaining_secs: f64,
    paused: bool,
) -> bool {
    if paused
        || is_eof
        || (remaining_secs.is_finite() && remaining_secs < STREAM_MICRO_STRETCH_MIN_REMAINING_SECS)
    {
        return false;
    }
    if currently_active {
        buffered_ahead_ms < STREAM_MICRO_STRETCH_EXIT_MS
    } else {
        buffered_ahead_ms > 400 && buffered_ahead_ms < STREAM_MICRO_STRETCH_ENTER_MS
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum DriftAction {
    None,
    SetSpeed(f64),
    Seek,
    ResetSpeed,
}

#[derive(Debug, Clone, Copy)]
pub struct DriftController {
    pub min_deadband_secs: f64,
    pub max_deadband_secs: f64,
    pub min_seek_threshold_secs: f64,
    pub max_seek_threshold_secs: f64,
    pub speed_gain: f64,
    pub max_speed_delta: f64,
}

impl Default for DriftController {
    fn default() -> Self {
        Self {
            min_deadband_secs: 0.08,
            max_deadband_secs: 0.75,
            min_seek_threshold_secs: 0.80,
            max_seek_threshold_secs: 2.00,
            speed_gain: 0.20,
            max_speed_delta: 0.08,
        }
    }
}

impl DriftController {
    /// Production profile for Epilod Cloud that avoids audible pitch/speed hunting (`±5%` max)
    /// and guarantees `deadband_secs` never exceeds `seek_threshold_secs` during heavy Wi-Fi jitter.
    pub const fn cloud_resilient() -> Self {
        Self {
            min_deadband_secs: 0.18,
            max_deadband_secs: 0.65,
            min_seek_threshold_secs: 2.50,
            max_seek_threshold_secs: 4.00,
            speed_gain: 0.12,
            max_speed_delta: 0.05,
        }
    }

    pub fn deadband_secs(&self, jitter_secs: f64) -> f64 {
        (2.0 * jitter_secs.max(0.0)).clamp(self.min_deadband_secs, self.max_deadband_secs)
    }

    pub fn seek_threshold_secs(&self, jitter_secs: f64) -> f64 {
        (self.min_seek_threshold_secs + 4.0 * jitter_secs.max(0.0))
            .clamp(self.min_seek_threshold_secs, self.max_seek_threshold_secs)
    }

    pub fn decide(
        &self,
        drift_secs: f64,
        jitter_secs: f64,
        soft_active: bool,
        last_speed: f64,
    ) -> DriftAction {
        if !drift_secs.is_finite() {
            return DriftAction::None;
        }
        let abs_drift = drift_secs.abs();
        let deadband = self.deadband_secs(jitter_secs);
        let seek_thr = self.seek_threshold_secs(jitter_secs);

        if abs_drift >= seek_thr {
            return DriftAction::Seek;
        }
        if abs_drift >= deadband || (soft_active && abs_drift >= deadband * 0.5) {
            let lo = (1.0 - self.max_speed_delta).clamp(0.85, 1.0);
            let hi = (1.0 + self.max_speed_delta).clamp(1.0, 1.15);
            let target_speed = (1.0 + drift_secs * self.speed_gain).clamp(lo, hi);
            if !soft_active || (target_speed - last_speed).abs() >= 0.005 {
                return DriftAction::SetSpeed(target_speed);
            }
            return DriftAction::None;
        }
        if soft_active {
            return DriftAction::ResetSpeed;
        }
        DriftAction::None
    }
}

pub fn should_apply_welcome_state(retained: bool, state_seq: u64, participants_len: usize) -> bool {
    retained || participants_len > 1 || state_seq > 0
}

/// Computes an RTT-adaptive echo suppression window in milliseconds so local Play/Pause/Seek
/// actions never rubber-band back to stale server state while packets are still in flight on weak links.
pub fn compute_echo_suppression_ms(rtt_ms: Option<f64>, awaiting_self_echo: bool) -> u64 {
    let safe_rtt = rtt_ms
        .filter(|r| r.is_finite() && *r >= 0.0)
        .unwrap_or(200.0)
        .min(6_000.0);
    if awaiting_self_echo {
        ((safe_rtt * 2.5) as u64 + 2_500).clamp(3_500, 12_000)
    } else {
        ((safe_rtt * 1.2) as u64 + 900).clamp(1_200, 3_500)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlaybackAction {
    pub set_pause: Option<bool>,
    pub seek_to: Option<f64>,
}

pub fn compute_playback_action(
    state: &CloudPlaybackState,
    target_local: f64,
    snap_position: f64,
    snap_paused: bool,
    seek_threshold_secs: f64,
) -> PlaybackAction {
    let set_pause = if snap_paused != state.paused {
        Some(state.paused)
    } else {
        None
    };
    let abs_drift = (target_local - snap_position).abs();
    let should_seek = if state.paused {
        state.do_seek || abs_drift > 0.08
    } else {
        state.do_seek || abs_drift >= seek_threshold_secs
    };
    let seek_to = should_seek.then_some(target_local.max(0.0));
    PlaybackAction { set_pause, seek_to }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CloudHoldEvaluation {
    pub is_hold: bool,
    pub target_local: f64,
    pub scale: f64,
}

/// Evaluates whether local Cloud Sync playback must hold (pause locally) at a cut-hold,
/// preroll, or postroll boundary instead of continuously seeking back while the room plays.
pub fn evaluate_cloud_hold_state(
    room_pos: f64,
    room_paused: bool,
    tx: TimelineTransform,
    segments: &[TimelineSegment],
    local_duration_secs: Option<f64>,
) -> CloudHoldEvaluation {
    let seg = if segments.is_empty() {
        TimelineSegment {
            room_start_secs: 0.0,
            offset_secs: tx.offset_secs,
            scale: tx.scale,
            hold_room_until_secs: None,
        }
    } else {
        let idx = segments
            .partition_point(|s| s.room_start_secs <= room_pos)
            .saturating_sub(1);
        segments[idx]
    };
    let seg_tx = seg.to_transform();
    let cut_hold = !room_paused && seg.hold_room_until_secs.is_some_and(|u| room_pos < u);
    let raw_local = if cut_hold {
        seg.offset_secs.max(0.0)
    } else {
        seg_tx.room_to_local_raw(room_pos)
    };
    let preroll = !room_paused && !cut_hold && raw_local < -0.05;
    let postroll = !room_paused
        && !cut_hold
        && local_duration_secs
            .filter(|d| d.is_finite() && *d > 5.0)
            .is_some_and(|d| raw_local >= d - 0.05);
    let is_hold = cut_hold || preroll || postroll;
    let target_local = if cut_hold {
        raw_local
    } else if segments.is_empty() {
        tx.room_to_local(room_pos, local_duration_secs)
    } else {
        let mapped = map_room_to_local_piecewise(room_pos, tx, segments);
        match local_duration_secs.filter(|d| d.is_finite() && *d > 0.25) {
            Some(d) => mapped.min((d - 0.05).max(0.0)),
            None => mapped,
        }
    };
    CloudHoldEvaluation {
        is_hold,
        target_local: target_local.max(0.0),
        scale: seg_tx.scale,
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HoldAwarePlaybackPlan {
    pub action: PlaybackAction,
    pub is_hold: bool,
    pub effective_paused: bool,
    pub target_local: f64,
    pub base_speed: f64,
}

/// Shared production planner for both `apply_remote_playback_state` and `apply_welcome_playback_state`:
/// evaluates hold/preroll/postroll using `local_duration_secs`, forces local pause while holding,
/// and computes the target seek/pause action consistently.
#[allow(clippy::too_many_arguments)]
pub fn compute_hold_aware_playback_plan(
    state: &CloudPlaybackState,
    room_pos: f64,
    tx: TimelineTransform,
    segments: &[TimelineSegment],
    local_duration_secs: Option<f64>,
    snap_position: f64,
    snap_paused: bool,
    seek_threshold_secs: f64,
    is_welcome: bool,
    is_reconnect: bool,
) -> HoldAwarePlaybackPlan {
    let hold_eval =
        evaluate_cloud_hold_state(room_pos, state.paused, tx, segments, local_duration_secs);
    let mut effective_state = state.clone();
    if hold_eval.is_hold {
        effective_state.paused = true;
    }
    let action = if is_welcome {
        compute_welcome_playback_action(
            &effective_state,
            hold_eval.target_local,
            snap_position,
            snap_paused,
            is_reconnect,
        )
    } else {
        compute_playback_action(
            &effective_state,
            hold_eval.target_local,
            snap_position,
            snap_paused,
            seek_threshold_secs,
        )
    };
    HoldAwarePlaybackPlan {
        action,
        is_hold: hold_eval.is_hold,
        effective_paused: effective_state.paused,
        target_local: hold_eval.target_local,
        base_speed: tx.effective_speed(1.0),
    }
}

/// Returns `true` when an incoming non-self `State` frame is a routine tick/echo that should
/// remain suppressed during an active local-action echo window instead of overwriting local state.
pub fn should_suppress_remote_state_in_cloud_echo(
    is_self: bool,
    in_echo_window: bool,
    do_seek: bool,
    paused: bool,
    prev_paused: Option<bool>,
    forced_snap: bool,
    seq_skipped: bool,
) -> bool {
    if is_self || !in_echo_window || forced_snap || seq_skipped {
        return false;
    }
    let conflicting_transition = do_seek || prev_paused.is_some_and(|prev| prev != paused);
    !conflicting_transition
}

/// Reconciles `Welcome` state without forcing a jarring keyframe hard-seek on reconnect blips
/// when local `mpv` playback is already aligned within tolerance (gentle speed catch-up handles sub-0.85s drift).
pub fn compute_welcome_playback_action(
    state: &CloudPlaybackState,
    target_local: f64,
    snap_position: f64,
    snap_paused: bool,
    is_reconnect: bool,
) -> PlaybackAction {
    let set_pause = if snap_paused != state.paused {
        Some(state.paused)
    } else {
        None
    };
    let abs_drift = (target_local - snap_position).abs();
    let should_seek = if state.paused {
        abs_drift > if is_reconnect { 0.20 } else { 0.08 }
    } else if is_reconnect {
        abs_drift >= 0.65
    } else {
        abs_drift >= 0.30
    };
    let seek_to = should_seek.then_some(target_local.max(0.0));
    PlaybackAction { set_pause, seek_to }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudPlaybackState {
    pub position: f64,
    pub paused: bool,
    pub seq: u64,
    pub server_time_ms: f64,
    pub set_by: Option<String>,
    #[serde(default)]
    pub do_seek: bool,
    #[serde(default)]
    pub speed: Option<f64>,
}

impl CloudPlaybackState {
    pub fn projected_position(&self, server_now_ms: f64) -> f64 {
        if self.paused || !server_now_ms.is_finite() {
            return self.position.max(0.0);
        }
        let spd = self.speed.unwrap_or(1.0).clamp(0.5, 2.0);
        let elapsed_secs = ((server_now_ms - self.server_time_ms) / 1000.0).max(0.0) * spd;
        (self.position + elapsed_secs).max(0.0)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudParticipant {
    pub username: String,
    pub room: String,
    pub position: f64,
    pub paused: bool,
    pub is_ready: bool,
    #[serde(default)]
    pub manual_not_ready: bool,
    pub is_controller: bool,
    pub is_host: bool,
    pub is_admin: bool,
    pub file: Option<WireFileInfo>,
    #[serde(default)]
    pub reported_position: Option<f64>,
    #[serde(default)]
    pub buffering: bool,
    #[serde(default)]
    pub lag_secs: Option<f64>,
    #[serde(default)]
    pub rtt_ms: Option<u32>,
    #[serde(default)]
    pub in_voice: bool,
    #[serde(default)]
    pub voice_muted: bool,
    #[serde(default)]
    pub voice_deafened: bool,
    #[serde(default)]
    pub p2p_sync: bool,
}

impl CloudParticipant {
    pub fn to_room_participant(&self) -> RoomParticipantUpdate {
        RoomParticipantUpdate {
            username: self.username.clone(),
            room: self.room.clone(),
            position: self.position,
            paused: self.paused,
            is_ready: Some(self.is_ready),
            is_controller: self.is_controller,
            file: self.file.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudRoomControl {
    pub host_control_active: bool,
    pub local_is_host: bool,
    pub local_is_admin: bool,
    pub host_username: Option<String>,
    #[serde(default)]
    pub admin_usernames: Vec<String>,
    #[serde(default)]
    pub session_elapsed_ms: Option<u64>,
    #[serde(default)]
    pub coordinator_username: Option<String>,
    #[serde(default)]
    pub coordinator_epoch: Option<u64>,
    #[serde(default)]
    pub locked: bool,
}

impl From<CloudRoomControl> for RoomControlSummary {
    fn from(c: CloudRoomControl) -> Self {
        Self {
            host_control_active: c.host_control_active,
            local_is_host: c.local_is_host,
            local_is_admin: c.local_is_admin,
            host_username: c.host_username,
            admin_usernames: c.admin_usernames,
            session_elapsed_ms: c.session_elapsed_ms,
            locked: c.locked,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudControlNotice {
    pub kind: String,
    pub actor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudResumeHint {
    pub position: f64,
    pub paused: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStreamInfo {
    pub session_id: String,
    pub host_username: String,
    pub mode: String,
    pub media_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seg_duration_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bitrate_kbps: Option<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub has_hdr: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_seg_idx: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aligned_start_secs: Option<f64>,
}

impl CloudStreamInfo {
    /// Validates optional variable-GOP late-join alignment fields.
    /// Either both are absent (`Ok(None)`) or both are present with finite, non-negative
    /// `aligned_start_secs` (`Ok(Some((start_seg_idx, aligned_start_secs)))`).
    /// Partial or invalid values return `Err`.
    pub fn validate_alignment(&self) -> Result<Option<(u32, f64)>, &'static str> {
        match (self.start_seg_idx, self.aligned_start_secs) {
            (None, None) => Ok(None),
            (Some(idx), Some(secs)) if secs.is_finite() && secs >= 0.0 => Ok(Some((idx, secs))),
            (Some(_), Some(_)) => Err("invalid aligned_start_secs"),
            _ => Err("partial stream alignment metadata"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CloudClientMsg {
    Hello {
        username: String,
        #[serde(rename = "claimEmpty")]
        claim_empty: bool,
        #[serde(rename = "hostOnly")]
        host_only: bool,
        #[serde(rename = "passwordHash", skip_serializing_if = "Option::is_none")]
        password_hash: Option<String>,
        #[serde(rename = "hostToken", skip_serializing_if = "Option::is_none")]
        host_token: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        file: Option<WireFileInfo>,
        #[serde(rename = "isReady")]
        is_ready: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        resume: Option<CloudResumeHint>,
        #[serde(skip_serializing_if = "Option::is_none")]
        caps: Option<Vec<String>>,
        #[serde(rename = "clientVersion", skip_serializing_if = "Option::is_none")]
        client_version: Option<String>,
        #[serde(rename = "peekProofHash", skip_serializing_if = "Option::is_none")]
        peek_proof_hash: Option<String>,
        #[serde(rename = "clientMs", skip_serializing_if = "Option::is_none")]
        client_ms: Option<f64>,
        #[serde(rename = "clientId", skip_serializing_if = "Option::is_none")]
        client_id: Option<String>,
        #[serde(
            rename = "inVoice",
            default,
            skip_serializing_if = "std::ops::Not::not"
        )]
        in_voice: bool,
        #[serde(
            rename = "voiceMuted",
            default,
            skip_serializing_if = "std::ops::Not::not"
        )]
        voice_muted: bool,
        #[serde(
            rename = "voiceDeafened",
            default,
            skip_serializing_if = "std::ops::Not::not"
        )]
        voice_deafened: bool,
    },
    Ping {
        #[serde(rename = "clientMs")]
        client_ms: f64,
        #[serde(rename = "rttMs", default, skip_serializing_if = "Option::is_none")]
        rtt_ms: Option<u32>,
    },
    Play {
        position: f64,
        #[serde(rename = "clientServerMs", skip_serializing_if = "Option::is_none")]
        client_server_ms: Option<f64>,
        #[serde(rename = "actionId", skip_serializing_if = "Option::is_none")]
        action_id: Option<String>,
    },
    Pause {
        position: f64,
        #[serde(rename = "clientServerMs", skip_serializing_if = "Option::is_none")]
        client_server_ms: Option<f64>,
        #[serde(rename = "actionId", skip_serializing_if = "Option::is_none")]
        action_id: Option<String>,
    },
    Seek {
        position: f64,
        #[serde(rename = "clientServerMs", skip_serializing_if = "Option::is_none")]
        client_server_ms: Option<f64>,
        #[serde(rename = "actionId", skip_serializing_if = "Option::is_none")]
        action_id: Option<String>,
    },
    #[serde(rename = "syncCheckpoint")]
    SyncCheckpoint {
        position: f64,
        paused: bool,
        seq: u64,
    },
    #[serde(rename = "setSpeed")]
    SetSpeed {
        speed: f64,
        #[serde(rename = "actionId", skip_serializing_if = "Option::is_none")]
        action_id: Option<String>,
    },
    Status {
        position: f64,
        buffering: bool,
        #[serde(rename = "rttMs", default, skip_serializing_if = "Option::is_none")]
        rtt_ms: Option<u32>,
    },
    Resync,
    File {
        file: Option<WireFileInfo>,
    },
    Ready {
        #[serde(rename = "isReady")]
        is_ready: bool,
        manual: bool,
    },
    #[serde(rename = "setAdmin")]
    SetAdmin {
        username: String,
        grant: bool,
    },
    #[serde(rename = "releaseHost")]
    ReleaseHost,
    #[serde(rename = "setRoomLock")]
    SetRoomLock {
        locked: bool,
    },
    #[serde(rename = "kickPeer")]
    KickPeer {
        username: String,
    },
    #[serde(rename = "hostMutePeer")]
    HostMutePeer {
        username: String,
    },
    #[serde(rename = "subDelaySync")]
    SubDelaySync {
        #[serde(rename = "delaySecs")]
        delay_secs: f64,
        #[serde(rename = "fileKey")]
        file_key: String,
        #[serde(rename = "subFileName")]
        sub_file_name: String,
        #[serde(rename = "fromMagicSync")]
        from_magic_sync: bool,
    },
    #[serde(rename = "p2pSignal")]
    P2pSignal {
        payload: String,
    },
    Chat {
        id: String,
        text: String,
        #[serde(rename = "avatarId")]
        avatar_id: String,
        #[serde(rename = "replyToId", skip_serializing_if = "Option::is_none")]
        reply_to_id: Option<String>,
    },
    #[serde(rename = "chatEdit")]
    ChatEdit {
        #[serde(rename = "targetMsgId")]
        target_msg_id: String,
        text: String,
    },
    #[serde(rename = "chatDelete")]
    ChatDelete {
        #[serde(rename = "targetMsgId")]
        target_msg_id: String,
    },
    #[serde(rename = "chatReact")]
    ChatReact {
        #[serde(rename = "targetMsgId")]
        target_msg_id: String,
        emoji: String,
    },
    #[serde(rename = "chatSeen")]
    ChatSeen {
        #[serde(rename = "lastMsgId")]
        last_msg_id: String,
    },
    #[serde(rename = "introSkipVote")]
    IntroSkipVote {
        #[serde(rename = "segKey")]
        seg_key: String,
    },
    Reaction {
        emoji: String,
        #[serde(rename = "avatarId")]
        avatar_id: String,
        count: u8,
    },
    Typing {
        #[serde(rename = "isTyping")]
        is_typing: bool,
    },
    #[serde(rename = "voiceStatus")]
    VoiceStatus {
        #[serde(rename = "inVoice")]
        in_voice: bool,
        muted: bool,
        deafened: bool,
    },
    #[serde(rename = "requestTurnCredentials")]
    RequestTurnCredentials,
    #[serde(rename = "requestDiagToken")]
    RequestDiagToken {
        #[serde(rename = "watcherId", skip_serializing_if = "Option::is_none")]
        watcher_id: Option<String>,
    },
    #[serde(rename = "roomVoiceNote")]
    RoomVoiceNote {
        id: String,
        #[serde(rename = "avatarId")]
        avatar_id: String,
        #[serde(rename = "durationMs")]
        duration_ms: u32,
        #[serde(rename = "dataB64")]
        data_b64: String,
        waveform: Vec<u8>,
    },
    #[serde(rename = "streamStart")]
    StreamStart {
        info: CloudStreamInfo,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        replace: bool,
    },
    #[serde(rename = "streamStop")]
    StreamStop {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
    #[serde(rename = "streamRequest")]
    StreamRequest,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
#[allow(clippy::large_enum_variant)]
pub enum CloudServerMsg {
    Welcome {
        username: String,
        room: String,
        #[serde(rename = "hostToken")]
        host_token: Option<String>,
        #[serde(rename = "serverTimeMs")]
        server_time_ms: f64,
        #[serde(rename = "clientMs", default)]
        client_ms: Option<f64>,
        #[serde(rename = "recvMs", default)]
        recv_ms: Option<f64>,
        #[serde(default)]
        retained: bool,
        #[serde(rename = "serverCaps", default)]
        server_caps: Vec<String>,
        state: CloudPlaybackState,
        participants: Vec<CloudParticipant>,
        #[serde(rename = "roomControl")]
        room_control: CloudRoomControl,
        #[serde(rename = "activeStream", default)]
        active_stream: Option<CloudStreamInfo>,
    },
    Pong {
        #[serde(rename = "clientMs")]
        client_ms: f64,
        #[serde(rename = "serverTimeMs")]
        server_time_ms: f64,
    },
    State {
        position: f64,
        paused: bool,
        seq: u64,
        #[serde(rename = "serverTimeMs")]
        server_time_ms: f64,
        #[serde(rename = "setBy")]
        set_by: Option<String>,
        #[serde(rename = "doSeek", default)]
        do_seek: bool,
        #[serde(default)]
        reason: Option<String>,
        #[serde(rename = "actionId", default)]
        action_id: Option<String>,
        #[serde(rename = "coordEpoch", default)]
        coord_epoch: Option<u64>,
        #[serde(default)]
        speed: Option<f64>,
    },
    #[serde(rename = "playBlocked")]
    PlayBlocked {
        usernames: Vec<String>,
    },
    #[serde(rename = "rateLimited")]
    RateLimited {
        bucket: String,
        #[serde(rename = "retryAfterMs")]
        retry_after_ms: u64,
    },
    Participants {
        participants: Vec<CloudParticipant>,
    },
    #[serde(rename = "roomControl")]
    RoomControl {
        #[serde(rename = "roomControl")]
        room_control: CloudRoomControl,
        notice: Option<CloudControlNotice>,
    },
    #[serde(rename = "roomLockChanged")]
    RoomLockChanged {
        locked: bool,
        by: String,
    },
    #[serde(rename = "peerKicked")]
    PeerKicked {
        username: String,
        by: String,
    },
    #[serde(rename = "hostMuted")]
    HostMuted {
        by: String,
    },
    #[serde(rename = "subDelaySync")]
    SubDelaySync {
        #[serde(rename = "delaySecs")]
        delay_secs: f64,
        #[serde(rename = "fileKey", default)]
        file_key: String,
        #[serde(rename = "subFileName", default)]
        sub_file_name: String,
        #[serde(rename = "fromMagicSync", default)]
        from_magic_sync: bool,
        by: String,
        #[serde(rename = "atMs", default)]
        at_ms: u64,
    },
    #[serde(rename = "p2pSignal")]
    P2pSignal {
        username: String,
        payload: String,
    },
    Chat {
        id: String,
        username: String,
        #[serde(rename = "avatarId")]
        avatar_id: String,
        text: String,
        #[serde(rename = "replyToId")]
        reply_to_id: Option<String>,
    },
    #[serde(rename = "chatAck")]
    ChatAck {
        id: String,
    },
    #[serde(rename = "chatEdit")]
    ChatEdit {
        #[serde(rename = "targetMsgId")]
        target_msg_id: String,
        username: String,
        text: String,
    },
    #[serde(rename = "chatDelete")]
    ChatDelete {
        #[serde(rename = "targetMsgId")]
        target_msg_id: String,
        username: String,
    },
    #[serde(rename = "chatReact")]
    ChatReact {
        #[serde(rename = "targetMsgId")]
        target_msg_id: String,
        username: String,
        emoji: String,
    },
    #[serde(rename = "chatSeen")]
    ChatSeen {
        username: String,
        #[serde(rename = "lastMsgId")]
        last_msg_id: String,
    },
    #[serde(rename = "introSkipVote")]
    IntroSkipVote {
        username: String,
        #[serde(rename = "segKey")]
        seg_key: String,
    },
    Reaction {
        username: String,
        #[serde(rename = "avatarId")]
        avatar_id: String,
        emoji: String,
        count: u8,
    },
    Typing {
        username: String,
        #[serde(rename = "isTyping")]
        is_typing: bool,
    },
    #[serde(rename = "peerLeft")]
    PeerLeft {
        username: String,
    },
    #[serde(rename = "peerNotReady")]
    PeerNotReady {
        username: String,
        manual: bool,
    },
    #[serde(rename = "turnCredentials")]
    TurnCredentials {
        enabled: bool,
        #[serde(default)]
        username: String,
        #[serde(default)]
        credential: String,
        #[serde(default)]
        urls: Vec<String>,
        #[serde(rename = "ttlSecs", default)]
        ttl_secs: u64,
        #[serde(default)]
        reason: Option<String>,
    },
    #[serde(rename = "diagToken")]
    DiagToken {
        enabled: bool,
        #[serde(default)]
        token: Option<String>,
        #[serde(rename = "sessionId", default)]
        session_id: Option<String>,
        #[serde(rename = "expMs", default)]
        exp_ms: Option<u64>,
    },
    #[serde(rename = "streamStart")]
    StreamStart {
        info: CloudStreamInfo,
    },
    #[serde(rename = "streamStop")]
    StreamStop {
        #[serde(rename = "sessionId")]
        session_id: String,
        by: String,
    },
    #[serde(rename = "streamRequest")]
    StreamRequest {
        username: String,
    },
    #[serde(rename = "roomVoiceNote")]
    RoomVoiceNote {
        id: String,
        username: String,
        #[serde(rename = "avatarId", default)]
        avatar_id: String,
        #[serde(rename = "durationMs")]
        duration_ms: u32,
        #[serde(rename = "dataB64")]
        data_b64: String,
        #[serde(default)]
        waveform: Vec<u8>,
    },
    Error {
        code: String,
        message: String,
    },
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudPeekPeer {
    pub username: String,
    #[serde(default)]
    pub avatar_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudPeekRoomInfo {
    pub online_count: usize,
    #[serde(default)]
    pub usernames_preview: Vec<String>,
    #[serde(default)]
    pub peers_preview: Vec<CloudPeekPeer>,
    pub active_media_hint: Option<String>,
    #[serde(default)]
    pub locked: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CloudPeekResponse {
    pub ok: bool,
    #[serde(default)]
    pub rooms: std::collections::HashMap<String, CloudPeekRoomInfo>,
}

#[cfg(test)]
mod tests {
    use super::*;

    // Fixtures below are verbatim messages captured from the live Worker (protocol v1).
    #[test]
    fn parses_real_server_messages_captured_from_live_worker() {
        let welcome = r#"{"type":"welcome","username":"Alice","room":"fix-p7qwpo","hostToken":"4a31d2fa8253a424b4b2b86a15b42d71e9b89a70b44593a21af7c217357299b7","serverTimeMs":1795187544221,"state":{"position":0,"paused":true,"seq":0,"serverTimeMs":1795187544221,"setBy":null,"doSeek":true},"participants":[{"username":"Alice","room":"fix-p7qwpo","position":0,"paused":true,"isReady":true,"manualNotReady":false,"isController":true,"isHost":true,"isAdmin":false,"file":{"name":"movie.mkv","size":123456,"sizeHash":null,"duration":5400.5}}],"roomControl":{"hostControlActive":true,"localIsHost":true,"localIsAdmin":false,"hostUsername":"Alice","adminUsernames":[]}}"#;
        match serde_json::from_str::<CloudServerMsg>(welcome).expect("welcome parses") {
            CloudServerMsg::Welcome {
                username,
                host_token,
                state,
                participants,
                room_control,
                ..
            } => {
                assert_eq!(username, "Alice");
                assert_eq!(host_token.as_deref().map(str::len), Some(64));
                assert!(state.paused && state.set_by.is_none() && state.do_seek);
                assert_eq!(participants.len(), 1);
                assert!(participants[0].is_host && participants[0].is_controller);
                assert_eq!(participants[0].file.as_ref().unwrap().name, "movie.mkv");
                assert!(room_control.host_control_active && room_control.local_is_host);
            }
            other => panic!("wrong variant: {other:?}"),
        }

        type MsgCheck = fn(&CloudServerMsg) -> bool;
        let cases: &[(&str, MsgCheck)] = &[
            (
                r#"{"type":"pong","clientMs":1000,"serverTimeMs":1795187545429}"#,
                |m| matches!(m, CloudServerMsg::Pong { .. }),
            ),
            (
                r#"{"type":"state","position":10.25,"paused":false,"seq":1,"serverTimeMs":1795187545429,"setBy":"Alice","doSeek":false}"#,
                |m| {
                    matches!(
                        m,
                        CloudServerMsg::State {
                            seq: 1,
                            paused: false,
                            ..
                        }
                    )
                },
            ),
            (r#"{"type":"participants","participants":[]}"#, |m| {
                matches!(m, CloudServerMsg::Participants { .. })
            }),
            (
                r#"{"type":"roomControl","roomControl":{"hostControlActive":true,"localIsHost":true,"localIsAdmin":false,"hostUsername":"Alice","adminUsernames":["Bob"]},"notice":{"kind":"adminGranted","actor":"Alice"}}"#,
                |m| {
                    matches!(
                        m,
                        CloudServerMsg::RoomControl {
                            notice: Some(_),
                            ..
                        }
                    )
                },
            ),
            (
                r#"{"type":"roomControl","roomControl":{"hostControlActive":false,"localIsHost":false,"localIsAdmin":false,"hostUsername":null,"adminUsernames":[]},"notice":null}"#,
                |m| matches!(m, CloudServerMsg::RoomControl { notice: None, .. }),
            ),
            (r#"{"type":"peerLeft","username":"Bob"}"#, |m| {
                matches!(m, CloudServerMsg::PeerLeft { .. })
            }),
            (
                r#"{"type":"peerNotReady","username":"Bob","manual":true}"#,
                |m| matches!(m, CloudServerMsg::PeerNotReady { manual: true, .. }),
            ),
            (
                r#"{"type":"chat","id":"m1","username":"Alice","avatarId":"3","text":"hi","replyToId":null}"#,
                |m| matches!(m, CloudServerMsg::Chat { .. }),
            ),
            (
                r#"{"type":"reaction","username":"Alice","avatarId":"3","emoji":"🔥","count":2}"#,
                |m| matches!(m, CloudServerMsg::Reaction { count: 2, .. }),
            ),
            (
                r#"{"type":"typing","username":"Alice","isTyping":true}"#,
                |m| {
                    matches!(
                        m,
                        CloudServerMsg::Typing {
                            is_typing: true,
                            ..
                        }
                    )
                },
            ),
            (
                r#"{"type":"chatEdit","targetMsgId":"m1","username":"Alice","text":"x"}"#,
                |m| matches!(m, CloudServerMsg::ChatEdit { .. }),
            ),
            (
                r#"{"type":"chatDelete","targetMsgId":"m1","username":"Alice"}"#,
                |m| matches!(m, CloudServerMsg::ChatDelete { .. }),
            ),
            (
                r#"{"type":"chatReact","targetMsgId":"m1","username":"Alice","emoji":"👍"}"#,
                |m| matches!(m, CloudServerMsg::ChatReact { .. }),
            ),
            (
                r#"{"type":"p2pSignal","username":"Alice","payload":"~EP2:abc"}"#,
                |m| matches!(m, CloudServerMsg::P2pSignal { .. }),
            ),
            (
                r#"{"type":"error","code":"ROOM_OCCUPIED","message":"x"}"#,
                |m| matches!(m, CloudServerMsg::Error { .. }),
            ),
            (
                r#"{"type":"playBlocked","usernames":["Bob"]}"#,
                |m| matches!(m, CloudServerMsg::PlayBlocked { usernames } if usernames == &["Bob"]),
            ),
            (
                r#"{"type":"rateLimited","bucket":"playback","retryAfterMs":1000}"#,
                |m| {
                    matches!(
                        m,
                        CloudServerMsg::RateLimited {
                            retry_after_ms: 1000,
                            ..
                        }
                    )
                },
            ),
        ];
        for (raw, check) in cases {
            let parsed: CloudServerMsg =
                serde_json::from_str(raw).unwrap_or_else(|e| panic!("{raw} failed: {e}"));
            assert!(check(&parsed), "unexpected variant for {raw}: {parsed:?}");
        }
    }

    #[test]
    fn client_messages_serialize_to_exact_keys_the_worker_reads() {
        let v = |m: &CloudClientMsg| serde_json::to_value(m).unwrap();

        let hello = v(&CloudClientMsg::Hello {
            username: "A".into(),
            claim_empty: true,
            host_only: true,
            password_hash: None,
            host_token: Some("tok".into()),
            file: Some(WireFileInfo {
                name: "m.mkv".into(),
                size: Some(5),
                size_hash: None,
                duration: Some(9.5),
                is_stream_viewer: false,
            }),
            is_ready: true,
            resume: None,
            caps: Some(vec!["readygate".into()]),
            client_version: Some("1.0.0".into()),
            peek_proof_hash: None,
            client_ms: Some(1234.5),
            client_id: Some("abcd1234abcd1234abcd1234abcd1234".into()),
            in_voice: false,
            voice_muted: false,
            voice_deafened: false,
        });
        assert_eq!(hello["type"], "hello");
        assert_eq!(hello["clientMs"], 1234.5);
        assert_eq!(hello["clientId"], "abcd1234abcd1234abcd1234abcd1234");
        assert_eq!(hello["claimEmpty"], true);
        assert_eq!(hello["hostOnly"], true);
        assert_eq!(hello["hostToken"], "tok");
        assert_eq!(hello["isReady"], true);
        assert!(hello.get("passwordHash").is_none());
        assert_eq!(hello["file"]["name"], "m.mkv");

        assert_eq!(
            v(&CloudClientMsg::Ping {
                client_ms: 1.5,
                rtt_ms: Some(42)
            })["clientMs"],
            1.5
        );
        assert_eq!(
            v(&CloudClientMsg::Play {
                position: 2.0,
                client_server_ms: None,
                action_id: None,
            })["type"],
            "play"
        );
        assert_eq!(
            v(&CloudClientMsg::Pause {
                position: 2.0,
                client_server_ms: None,
                action_id: None,
            })["type"],
            "pause"
        );
        assert_eq!(
            v(&CloudClientMsg::Seek {
                position: 2.0,
                client_server_ms: None,
                action_id: None,
            })["type"],
            "seek"
        );
        assert_eq!(
            v(&CloudClientMsg::Status {
                position: 5.0,
                buffering: true,
                rtt_ms: None
            })["type"],
            "status"
        );
        assert_eq!(v(&CloudClientMsg::Resync)["type"], "resync");
        let spd = v(&CloudClientMsg::SetSpeed {
            speed: 1.5,
            action_id: Some("act-sp-1".into()),
        });
        assert_eq!(spd["type"], "setSpeed");
        assert_eq!(spd["speed"], 1.5);
        assert_eq!(spd["actionId"], "act-sp-1");
        let ready = v(&CloudClientMsg::Ready {
            is_ready: false,
            manual: true,
        });
        assert_eq!(
            (
                ready["type"].as_str(),
                ready["isReady"].as_bool(),
                ready["manual"].as_bool()
            ),
            (Some("ready"), Some(false), Some(true))
        );
        let adm = v(&CloudClientMsg::SetAdmin {
            username: "B".into(),
            grant: true,
        });
        assert_eq!(
            (adm["type"].as_str(), adm["grant"].as_bool()),
            (Some("setAdmin"), Some(true))
        );
        assert_eq!(v(&CloudClientMsg::ReleaseHost)["type"], "releaseHost");
        assert_eq!(
            v(&CloudClientMsg::P2pSignal {
                payload: "p".into()
            })["type"],
            "p2pSignal"
        );
        let chat = v(&CloudClientMsg::Chat {
            id: "i".into(),
            text: "t".into(),
            avatar_id: "a".into(),
            reply_to_id: None,
        });
        assert_eq!(
            (chat["avatarId"].as_str(), chat.get("replyToId").is_none()),
            (Some("a"), true)
        );
        assert_eq!(
            v(&CloudClientMsg::ChatEdit {
                target_msg_id: "i".into(),
                text: "t".into()
            })["targetMsgId"],
            "i"
        );
        assert_eq!(
            v(&CloudClientMsg::ChatDelete {
                target_msg_id: "i".into(),
            })["type"],
            "chatDelete"
        );
        assert_eq!(
            v(&CloudClientMsg::ChatReact {
                target_msg_id: "i".into(),
                emoji: "e".into()
            })["type"],
            "chatReact"
        );
        assert_eq!(
            v(&CloudClientMsg::Reaction {
                emoji: "e".into(),
                avatar_id: "a".into(),
                count: 3
            })["count"],
            3
        );
        assert_eq!(
            v(&CloudClientMsg::Typing { is_typing: true })["isTyping"],
            true
        );
    }

    #[test]
    fn password_hash_is_room_salted_and_hex() {
        let a = hash_room_password("ep-123", "secret");
        let b = hash_room_password("ep-456", "secret");
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
    }

    #[test]
    fn build_urls_encode_spaces_and_symbols() {
        assert_eq!(
            build_cloud_ws_url("wss://epilod-sync.ahmednazief.workers.dev/", "Movie Night"),
            "wss://epilod-sync.ahmednazief.workers.dev/ws?v=1&room=Movie%20Night"
        );
        assert_eq!(
            build_cloud_peek_path_with_proofs(&["ep-1".into(), "Movie, Night".into()], &[]),
            "/peek?room=ep-1&room=Movie%2C%20Night"
        );
    }

    #[test]
    fn decode_http_response_handles_plain_and_multi_chunk_bodies() {
        let plain = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"ok\":true}";
        let (st, body) = decode_http_response_body(plain).unwrap();
        assert_eq!(st, 200);
        assert_eq!(body, b"{\"ok\":true}");

        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n6\r\n{\"ok\":\r\n5\r\ntrue}\r\n0\r\n\r\n";
        let (st2, body2) = decode_http_response_body(chunked).unwrap();
        assert_eq!(st2, 200);
        assert_eq!(body2, b"{\"ok\":true}");
    }

    #[test]
    fn clock_sync_prefers_low_rtt_samples() {
        let mut est = ClockSyncEstimator::new();
        // True offset = +500ms. First sample has 40ms RTT.
        est.record_pong(1000.0, 1040.0, 1520.0);
        assert!((est.offset_ms() - 500.0).abs() < 0.01);
        // Huge spike (500ms RTT, skewed) should be ignored.
        est.record_pong(2000.0, 2500.0, 3200.0);
        assert!((est.offset_ms() - 500.0).abs() < 0.01);
    }

    #[test]
    fn playback_projection_advances_only_when_playing() {
        let playing = CloudPlaybackState {
            position: 100.0,
            paused: false,
            seq: 2,
            server_time_ms: 10_000.0,
            set_by: Some("Alex".into()),
            do_seek: false,
            speed: None,
        };
        assert!((playing.projected_position(12_500.0) - 102.5).abs() < 1e-6);

        let double_speed = CloudPlaybackState {
            speed: Some(1.5),
            ..playing.clone()
        };
        assert!((double_speed.projected_position(12_000.0) - 103.0).abs() < 1e-6);

        let paused = CloudPlaybackState {
            paused: true,
            ..playing
        };
        assert!((paused.projected_position(15_000.0) - 100.0).abs() < 1e-6);
    }

    #[test]
    fn clock_sync_recovers_after_window_expires() {
        let mut est = ClockSyncEstimator::new();
        est.record_pong(1000.0, 1020.0, 1510.0); // offset +500, rtt 20
        assert!((est.offset_ms() - 500.0).abs() < 0.01);

        // 6 minutes later, route changed (rtt 80ms, new offset +600ms)
        est.record_pong(361_000.0, 361_080.0, 361_640.0);
        assert!((est.offset_ms() - 600.0).abs() < 0.01);
    }

    #[test]
    fn drift_controller_proportional_and_hysteresis() {
        let ctrl = DriftController::default();
        assert_eq!(ctrl.decide(0.05, 0.01, false, 1.0), DriftAction::None);
        match ctrl.decide(0.30, 0.01, false, 1.0) {
            DriftAction::SetSpeed(s) => assert!((s - 1.06).abs() < 1e-6),
            other => panic!("expected SetSpeed, got {other:?}"),
        }
        assert_eq!(ctrl.decide(0.06, 0.01, true, 1.01), DriftAction::None);
        assert_eq!(ctrl.decide(0.02, 0.01, true, 1.01), DriftAction::ResetSpeed);
        assert_eq!(ctrl.decide(0.95, 0.01, false, 1.0), DriftAction::Seek);
    }

    #[test]
    fn welcome_and_playback_action_helpers() {
        assert!(!should_apply_welcome_state(false, 0, 1));
        assert!(should_apply_welcome_state(true, 0, 1));
        assert!(should_apply_welcome_state(false, 0, 2));
        assert!(should_apply_welcome_state(false, 3, 1));

        let paused_state = CloudPlaybackState {
            position: 100.0,
            paused: true,
            seq: 1,
            server_time_ms: 1000.0,
            set_by: None,
            do_seek: false,
            speed: None,
        };
        let act = compute_playback_action(&paused_state, 100.2, 100.0, false, 0.8);
        assert_eq!(act.set_pause, Some(true));
        assert_eq!(act.seek_to, Some(100.2));
    }

    #[test]
    fn peek_proof_is_deterministic_and_distinct() {
        let p1 = peek_proof_for_room("fix-123456", "123456");
        let p2 = peek_proof_for_room("fix-123456", "123456");
        let p3 = peek_proof_for_room("fix-123456", "other");
        assert_eq!(p1, p2);
        assert_ne!(p1, p3);
        assert_eq!(p1.len(), 64);
    }

    #[test]
    fn clock_sync_ntp_sample_subtracts_server_processing() {
        let mut clock = ClockSyncEstimator::new();
        // True offset = +500ms, network one-way = 20ms, server processing = 10ms.
        // t1 = 1000, t2 = 1520, t3 = 1530, t4 = 1050.
        clock.record_ntp_sample(1000.0, 1520.0, 1530.0, 1050.0);
        assert!((clock.offset_ms() - 500.0).abs() < 0.01);
        assert!((clock.last_rtt_ms().unwrap() - 40.0).abs() < 0.01);
    }

    #[test]
    fn cloud_resilient_drift_controller_prevents_deadband_inversion_and_caps_speed() {
        let ctrl = DriftController::cloud_resilient();
        // Micro-jitter under 180ms never triggers speed hunting.
        assert_eq!(ctrl.decide(0.14, 0.02, false, 1.0), DriftAction::None);

        // Even under extreme 2.0s network jitter, deadband stays <= 0.65s (< seek_thr 4.0s).
        assert!((ctrl.deadband_secs(2.0) - 0.65).abs() < 1e-6);
        assert!((ctrl.seek_threshold_secs(2.0) - 4.0).abs() < 1e-6);
        match ctrl.decide(1.20, 2.0, false, 1.0) {
            DriftAction::SetSpeed(s) => assert!(
                (0.95..=1.05).contains(&s) && s > 1.0,
                "expected gentle capped speed, got {s}"
            ),
            other => panic!("expected SetSpeed, got {other:?}"),
        }
    }

    #[test]
    fn welcome_reconnect_skips_jarring_seek_when_already_aligned() {
        let welcome_state = CloudPlaybackState {
            position: 100.0,
            paused: false,
            seq: 5,
            server_time_ms: 10_000.0,
            set_by: Some("Host".into()),
            do_seek: true, // Server always stamps doSeek=true on Welcome
            speed: None,
        };
        let aligned = compute_welcome_playback_action(&welcome_state, 100.40, 100.0, false, true);
        assert_eq!(aligned.set_pause, None);
        assert_eq!(aligned.seek_to, None);

        let drifted = compute_welcome_playback_action(&welcome_state, 101.20, 100.0, false, true);
        assert_eq!(drifted.seek_to, Some(101.20));
    }

    #[test]
    fn echo_suppression_adapts_to_weak_network_rtt_and_cold_start_calibration() {
        assert_eq!(compute_echo_suppression_ms(Some(1800.0), true), 7_000);
        assert_eq!(compute_echo_suppression_ms(Some(50.0), false), 1_200);

        let mut clock = ClockSyncEstimator::new();
        // Cold start during heavy upload bufferbloat (RTT = 1600ms, skewed offset +1200ms).
        clock.record_pong(1000.0, 2600.0, 3000.0);
        assert!(clock.needs_fast_calibration());

        // Subsequent clean 40ms sample (true offset +500ms) snaps 85% toward true offset.
        clock.record_pong(5000.0, 5040.0, 5520.0);
        assert!((clock.offset_ms() - 605.0).abs() < 1.0);
        clock.record_pong(6000.0, 6040.0, 6520.0);
        assert!(!clock.needs_fast_calibration());
        assert!((clock.offset_ms() - 536.75).abs() < 1.0);
    }

    #[test]
    fn clock_sync_resists_packet_loss_burst_and_preserves_best_anchor() {
        let mut clock = ClockSyncEstimator::new();
        // Clean 40ms baseline (true offset +500ms)
        clock.record_pong(1_000.0, 1_040.0, 1_520.0);
        assert!((clock.offset_ms() - 500.0).abs() < 0.01);

        // 20 noisy high-RTT / asymmetric packet-loss probes within 3 minutes
        for i in 1..=20 {
            let t1 = 10_000.0 * (i as f64);
            let rtt = 350.0 + ((i % 5) as f64) * 180.0;
            // Skewed asymmetric server timestamp
            clock.record_pong(t1, t1 + rtt, t1 + rtt * 0.5 + 950.0);
        }

        // Best anchor (40ms RTT) must not have been evicted by the 20 noisy samples
        assert!((clock.best_rtt_ms().unwrap() - 40.0).abs() < 0.01);
        assert!((clock.offset_ms() - 500.0).abs() < 0.01);
        assert!(!clock.needs_fast_calibration());
    }

    #[test]
    fn smoothed_rtt_damps_single_spike_and_tracks_sustained_change() {
        let mut clock = ClockSyncEstimator::new();
        assert_eq!(clock.smoothed_rtt_ms(), None);

        clock.record_rtt_only(40.0);
        assert!((clock.smoothed_rtt_ms().unwrap() - 40.0).abs() < 0.01);

        // Single 340ms spike moves smoothed RTT by 30%: 40 * 0.7 + 340 * 0.3 = 130ms
        clock.record_rtt_only(340.0);
        assert!((clock.smoothed_rtt_ms().unwrap() - 130.0).abs() < 0.01);

        // Quick return to 40ms pulls smoothed RTT down cleanly
        clock.record_rtt_only(40.0);
        assert!((clock.smoothed_rtt_ms().unwrap() - 103.0).abs() < 0.01);

        // Sustained 250ms connection converges toward ~250ms smoothly
        for _ in 0..10 {
            clock.record_rtt_only(250.0);
        }
        assert!(clock.smoothed_rtt_ms().unwrap() > 240.0);
    }

    #[test]
    fn cloud_echo_suppression_preserves_suppression_across_unrelated_peer_state_and_clears_on_conflict(
    ) {
        // Unrelated non-self routine tick while in echo window must remain suppressed
        assert!(should_suppress_remote_state_in_cloud_echo(
            false,
            true,
            false,
            false,
            Some(false),
            false,
            false,
        ));
        // Matching self echo is never suppressed
        assert!(!should_suppress_remote_state_in_cloud_echo(
            true,
            true,
            true,
            false,
            Some(false),
            false,
            false,
        ));
        // Genuine remote pause/play transition clears suppression
        assert!(!should_suppress_remote_state_in_cloud_echo(
            false,
            true,
            false,
            true,
            Some(false),
            false,
            false,
        ));
        // Genuine remote doSeek clears suppression
        assert!(!should_suppress_remote_state_in_cloud_echo(
            false,
            true,
            true,
            false,
            Some(false),
            false,
            false,
        ));
        // Echo timeout (in_echo_window = false) clears suppression
        assert!(!should_suppress_remote_state_in_cloud_echo(
            false,
            false,
            false,
            false,
            Some(false),
            false,
            false,
        ));
    }

    #[test]
    fn evaluate_cloud_hold_state_handles_cut_hold_preroll_postroll_and_paused_room() {
        let segs = vec![
            TimelineSegment {
                room_start_secs: 0.0,
                offset_secs: 0.0,
                scale: 1.0,
                hold_room_until_secs: None,
            },
            TimelineSegment {
                room_start_secs: 4500.0,
                offset_secs: 4500.0,
                scale: 1.0,
                hold_room_until_secs: Some(4560.0),
            },
            TimelineSegment {
                room_start_secs: 4560.0,
                offset_secs: -60.0,
                scale: 1.0,
                hold_room_until_secs: None,
            },
        ];
        // Cut hold while playing -> holds at 4500.0
        let hold = evaluate_cloud_hold_state(
            4520.0,
            false,
            TimelineTransform::default(),
            &segs,
            Some(5400.0),
        );
        assert!(hold.is_hold);
        assert!((hold.target_local - 4500.0).abs() < 1e-6);

        // Cut hold while room is paused -> not holding
        let paused = evaluate_cloud_hold_state(
            4520.0,
            true,
            TimelineTransform::default(),
            &segs,
            Some(5400.0),
        );
        assert!(!paused.is_hold);

        // Resume after hold (4565.0) -> no longer holding, maps to 4505.0
        let resumed = evaluate_cloud_hold_state(
            4565.0,
            false,
            TimelineTransform::default(),
            &segs,
            Some(5400.0),
        );
        assert!(!resumed.is_hold);
        assert!((resumed.target_local - 4505.0).abs() < 1e-6);

        // Preroll (offset -10s, room_pos 5s -> raw_local -5s) -> holds at 0.0
        let preroll = evaluate_cloud_hold_state(
            5.0,
            false,
            TimelineTransform {
                offset_secs: -10.0,
                scale: 1.0,
            },
            &[],
            Some(1200.0),
        );
        assert!(preroll.is_hold);
        assert_eq!(preroll.target_local, 0.0);

        // Postroll (local_duration 100s, room_pos 105s) -> holds at 99.95s
        let postroll =
            evaluate_cloud_hold_state(105.0, false, TimelineTransform::default(), &[], Some(100.0));
        assert!(postroll.is_hold);
        assert!((postroll.target_local - 99.95).abs() < 1e-6);
    }

    #[test]
    fn clock_sync_estimator_ignores_backward_wall_clock_step() {
        let mut clock = ClockSyncEstimator::new();
        clock.record_pong(1000.0, 1040.0, 1520.0);
        let baseline_offset = clock.offset_ms();
        assert!((baseline_offset - 500.0).abs() < 0.01);

        // Simulated backward step where recv < send is rejected without corrupting offset
        clock.record_pong(2000.0, 1500.0, 2000.0);
        assert!((clock.offset_ms() - baseline_offset).abs() < 0.01);
    }

    #[test]
    fn compute_hold_aware_playback_plan_covers_welcome_state_postroll_and_resume() {
        let segs = vec![
            TimelineSegment {
                room_start_secs: 0.0,
                offset_secs: 0.0,
                scale: 1.0,
                hold_room_until_secs: None,
            },
            TimelineSegment {
                room_start_secs: 4500.0,
                offset_secs: 4500.0,
                scale: 1.0,
                hold_room_until_secs: Some(4560.0),
            },
            TimelineSegment {
                room_start_secs: 4560.0,
                offset_secs: -60.0,
                scale: 1.0,
                hold_room_until_secs: None,
            },
        ];
        let playing_state = CloudPlaybackState {
            position: 4520.0,
            paused: false,
            seq: 5,
            server_time_ms: 1000.0,
            set_by: Some("Host".into()),
            do_seek: false,
            speed: None,
        };
        // Welcome received while inside cut hold -> must pause locally, never unpause
        let welcome_hold = compute_hold_aware_playback_plan(
            &playing_state,
            4520.0,
            TimelineTransform::default(),
            &segs,
            Some(5400.0),
            4500.0,
            false,
            2.5,
            true,
            false,
        );
        assert!(welcome_hold.is_hold);
        assert!(welcome_hold.effective_paused);
        assert_eq!(welcome_hold.action.set_pause, Some(true));

        // State received during postroll with known local duration -> holds at dur - 0.05
        let postroll_state = CloudPlaybackState {
            position: 105.0,
            paused: false,
            seq: 6,
            server_time_ms: 1000.0,
            set_by: Some("Host".into()),
            do_seek: true,
            speed: None,
        };
        let postroll_plan = compute_hold_aware_playback_plan(
            &postroll_state,
            105.0,
            TimelineTransform::default(),
            &[],
            Some(100.0),
            99.95,
            false,
            2.5,
            false,
            false,
        );
        assert!(postroll_plan.is_hold);
        assert!(postroll_plan.effective_paused);
        assert_eq!(postroll_plan.action.set_pause, Some(true));

        // Leaving hold when room is playing -> resumes playback
        let resumed_plan = compute_hold_aware_playback_plan(
            &playing_state,
            4565.0,
            TimelineTransform::default(),
            &segs,
            Some(5400.0),
            4500.0,
            true,
            2.5,
            false,
            false,
        );
        assert!(!resumed_plan.is_hold);
        assert!(!resumed_plan.effective_paused);
        assert_eq!(resumed_plan.action.set_pause, Some(false));
    }

    #[test]
    fn cloud_stream_messages_serde_roundtrip() {
        let info = CloudStreamInfo {
            session_id: "0123456789abcdef0123456789abcdef".into(),
            host_username: "Alice".into(),
            mode: "transcode".into(),
            media_name: "Movie.mkv".into(),
            duration_secs: Some(5400.0),
            seg_duration_ms: Some(3003),
            size_hash: Some("deadbeef".into()),
            bitrate_kbps: Some(750),
            has_hdr: false,
            start_seg_idx: Some(2),
            aligned_start_secs: Some(6.0),
        };
        assert_eq!(info.validate_alignment(), Ok(Some((2, 6.0))));
        let msg = CloudClientMsg::StreamStart {
            info: info.clone(),
            replace: true,
        };
        let raw = serde_json::to_string(&msg).unwrap();
        assert!(
            raw.len() < 500,
            "streamStart payload must stay compact: {}",
            raw.len()
        );
        let parsed: CloudClientMsg = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed, msg);

        let srv = CloudServerMsg::StreamStart { info };
        let srv_raw = serde_json::to_string(&srv).unwrap();
        let srv_parsed: CloudServerMsg = serde_json::from_str(&srv_raw).unwrap();
        assert_eq!(srv_parsed, srv);

        let stop = CloudClientMsg::StreamStop {
            session_id: "0123456789abcdef0123456789abcdef".into(),
        };
        let stop_parsed: CloudClientMsg =
            serde_json::from_str(&serde_json::to_string(&stop).unwrap()).unwrap();
        assert_eq!(stop_parsed, stop);

        let req_raw = r#"{"type":"streamRequest","username":"Bob"}"#;
        let req_parsed: CloudServerMsg = serde_json::from_str(req_raw).unwrap();
        assert_eq!(
            req_parsed,
            CloudServerMsg::StreamRequest {
                username: "Bob".into()
            }
        );

        // Legacy payload without alignment fields must still deserialize cleanly.
        let legacy_raw = r#"{"sessionId":"0123456789abcdef0123456789abcdef","hostUsername":"Alice","mode":"remux","mediaName":"Old.mkv","segDurationMs":3000}"#;
        let legacy: CloudStreamInfo = serde_json::from_str(legacy_raw).unwrap();
        assert_eq!(legacy.start_seg_idx, None);
        assert_eq!(legacy.aligned_start_secs, None);
        assert_eq!(legacy.validate_alignment(), Ok(None));
        let legacy_ser = serde_json::to_string(&legacy).unwrap();
        assert!(!legacy_ser.contains("start_seg_idx"));
        assert!(!legacy_ser.contains("aligned_start_secs"));

        // Partial / non-finite alignment must fail validation.
        let mut partial = legacy.clone();
        partial.start_seg_idx = Some(2);
        assert!(partial.validate_alignment().is_err());
        let mut bad_secs = legacy;
        bad_secs.start_seg_idx = Some(2);
        bad_secs.aligned_start_secs = Some(-1.0);
        assert!(bad_secs.validate_alignment().is_err());
        bad_secs.aligned_start_secs = Some(f64::NAN);
        assert!(bad_secs.validate_alignment().is_err());
    }

    #[test]
    fn stream_micro_stretch_hysteresis_protects_buffer_and_respects_eof_and_pause() {
        // Enter below 3200ms (above 400ms floor so we don't micro-stretch during dead stall).
        assert!(!update_stream_micro_stretch(
            false, 350, false, 120.0, false
        ));
        assert!(update_stream_micro_stretch(
            false, 2_500, false, 120.0, false
        ));
        assert!(!update_stream_micro_stretch(
            false, 3_200, false, 120.0, false
        ));

        // Hold between 3200ms and 5499ms; exit at >= 5500ms.
        assert!(update_stream_micro_stretch(
            true, 4_200, false, 120.0, false
        ));
        assert!(update_stream_micro_stretch(
            true, 5_499, false, 120.0, false
        ));
        assert!(!update_stream_micro_stretch(
            true, 5_500, false, 120.0, false
        ));

        // Respect paused, EOF, and final 12s near EOF.
        assert!(!update_stream_micro_stretch(
            true, 2_000, false, 120.0, true
        ));
        assert!(!update_stream_micro_stretch(
            true, 2_000, true, 120.0, false
        ));
        assert!(!update_stream_micro_stretch(
            false, 2_000, false, 11.9, false
        ));
    }
}
