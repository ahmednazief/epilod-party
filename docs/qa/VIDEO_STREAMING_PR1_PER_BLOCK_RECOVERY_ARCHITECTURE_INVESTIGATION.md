# Epilod Party — PR1 Per-Block Recovery Architecture Investigation

## Verdict: **FAIL** (STRICT READ-ONLY architecture decision — no code modified; PR1 requires 3× consecutive unfiltered `7/7` runs)

---

## 1. Revert Verification & Exact Source State

Verified directly via `git status --short`, `git diff --stat`, `Select-String`, and `Get-FileHash -Algorithm SHA256`:

- **Both candidate changes from the prior turn are absent:**
  - `LEDBAT_SAME_BURST_COOLDOWN_MS` and `ledbat_same_burst_cooldown_prevents_double_decrease_and_preserves_new_loss` — **absent** from `crates/epilod-core/src/p2p_stream.rs`.
  - `adaptive_nack_interval_ms`, `nacked_segs_this_epoch`, and `adaptive_nack_interval_respects_repeat_rtt_floor_and_high_rtt` — **absent** from `src-tauri/src/stream_viewer.rs`.
- **Intact reverted behaviors:**
  - `stream_viewer.rs:1277`: `let nack_interval_ms = if ahead_secs >= 2.0 { 320 } else { 180 };`
  - `p2p_stream.rs:2621,2640`: `<= 300 kbps` gentle backoff (`0.92` delay / `0.90` loss) and `> 300 kbps` baseline (`0.85` delay / `0.80` loss).
- **Unrelated dirty files untouched:** All 9 `src/` frontend files and 15 prior `docs/qa/` reports remain unmodified.

| File | Diff Stat vs HEAD | SHA-256 Prefix (16 hex) |
|---|---|---|
| `crates/epilod-core/src/p2p_stream.rs` | `+1563 / -113` (combined PR1 total) | `6D87E436DF68DE4A` |
| `src-tauri/src/p2p.rs` | `206` lines changed | `6DA46A95A3BE8111` |
| `src-tauri/src/stream_host.rs` | `704` lines changed | `4DF855F2ABEB0A09` |
| `src-tauri/src/stream_viewer.rs` | `722` lines changed | `9A2689BADFD0BF5B` |
| `src-tauri/src/stream_e2e.rs` | `33` lines changed | `BE580A25A41EF6F6` |

### Fresh Post-Revert Baseline Verification Run (`scratch/post_revert_baseline_e2e.log`)
> Baseline check only — **not** an acceptance run.

- Command: `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e -- --nocapture` (env forensics flags unset).
- Result: **exit `101` — `6 passed; 1 failed` (`136.24s`)**
  - `quarter_mbps_250k`: **PASS** (`0 ms`, `segs=8`, `buf_4500=15,612 ms`)
  - `mixed_speed`: **PASS** (`0 ms`, `VB segs=3`, `buf_2500=5,153 ms`)
  - `egyptian_adsl`: **PASS** (`0 ms`, `segs=8`, `buf_2500=5,986 ms`)
  - `dual_tier`: **FAIL** (`1,428 ms` across 1 event, `dual_tier_active=true`, `avg=235,534 B`, `VB segs=4`)

---

## 2. Egyptian ADSL — Per-Block Event-State Reconstruction

### Current Viewer Lifecycle (`StreamSegmentAssembler` + `stream_viewer.rs`)
1. Host sends `StreamPacket::Block { session_id, epoch, seg_idx, block_idx, total_blocks, data }`.
2. `StreamSegmentAssembler` stores only:
   - `received: Vec<bool>` (boolean presence — **no** per-block timestamps, retry count, or in-flight state).
   - `highest_received_block: Option<u16>` (single frontier scalar).
3. `missing_blocks_below_frontier` / `missing_nack_bitmap_below_frontier` (`p2p_stream.rs:2404-2460`) returns missing indices below `highest.saturating_sub(2)` (or all remaining when `tail_stalled = true`).
4. `stream_viewer.rs:1277-1322` gates NACKs using a **segment-level** map `last_seg_nack_ms: HashMap<u32, u64>` (`320 ms` if `ahead_secs >= 2.0`, `180 ms` otherwise).
5. Host (`stream_host.rs:5053-5072`) checks a **per-block** cooldown `block_cooldown_ms = (peer_rtt_ms * 1.4).clamp(240.0, 900.0)` and `recovery_queue.contains_block(...)` before enqueueing into `recovery_queue`.

### What the Viewer Currently Can vs Cannot Distinguish (Without Wire Changes)

| State | Currently Distinguishable? | Why |
|---|---|---|
| 1. Block never arrived | Yes | `received[i] == false` |
| 2. Original packet delayed / in flight | Partially | Inferred only from 2-packet reorder margin (`highest - 2`) and `tail_ms` |
| 3. Block explicitly dropped | No | UDP has no drop feedback (proxy drop knowledge is unavailable in production) |
| 4. Retransmission already pending / in flight | **No** | No per-block `last_nack_ms` or `retry_count` on Viewer |
| 5. Retransmission timed out | **No** | `last_seg_nack_ms` is per-segment, not per-block; treats newly discovered gaps identically to 2nd/3rd timeouts |

**Key implication:** Zero wire-protocol changes are needed to distinguish states (4) and (5) locally! Adding a compact per-block `nack_state: HashMap<(u32, u16), (u64, u8)>` (`last_nack_ms`, `attempts`) on the Viewer lets it track *exactly* which blocks are on their 1st attempt vs timed-out retries — without lowering the interval for the entire segment (which caused the `+30%` send surge in the reverted candidate fix).

---

## 3. Dual-Tier — Scheduling & Congestion Timeline

From `scratch/trace_dual_run_1.log` (`1,059 ms` rebuffer; reproduced post-revert at `1,428 ms` in `scratch/post_revert_baseline_e2e.log`):

1. `seg=0` (`342,948 B`, `312 blks`) completes in `2,711 ms` at `966–1,146 kbps` (`< 3.0s`).
2. `seg=1` (`322,906 B`, `294 blks`) completes in `2,694 ms` at `1,035–1,146 kbps` (`< 3.0s`).
3. `seg=2` (`328,146 B`, `299 blks`) enqueues at `1798565174413ms` (`rate=1,035 kbps`).
4. `201 ms` later (`1798565174614ms`), while recovering `seg=1 b=290/294`, `viewer_a`'s LEDBAT rate drops **`1,035 kbps → 673 kbps` (`-35%`)**.
5. Because `seg=2` is `328 KB` HD (`750 kbps` video + wire/FEC overhead ≈ `945 kbps`), `seg=2` takes **`3,488 ms`** (`> 3,000 ms` segment duration).
6. `mpv` stalls at `1798565177106ms` (`744 ms` *before* `seg=2 b=298/299` even sends).
7. A tail burst drop on `b=297/299` & `b=298/299` adds `+266 ms` (`+48 ms` assembly + `1 ms` resume) → **`1,059 ms` total**.

### Structural Findings
- **Queue discipline:** `normal_queue` is FIFO per peer; `recovery_queue` is prioritized 4:1 (`rec_burst = 4`) over `normal_queue`. Recovery did **not** starve `seg=2` (`rq=0` during most of `seg=2`).
- **Missing input:** Neither `HostUplinkCoordinator` nor `normal_queue` knows a segment's playback deadline (`duration_ms`, `buffered_ahead_ms`).
- **Congestion double-hit:** `on_packet_loss` (`× 0.80`) and `on_rtt_sample` (`× 0.85`) both mutate `self.rate_kbps` without coordinating whether they reflect the same queue event, **yet** blindly suppressing `on_rtt_sample` for `250 ms` caused `+30%` more sends and broke `mixed_speed` (`1/3`) and `dual_tier` (`0/3`).

---

## 4. Current Ownership of the Three Control Loops

| Loop | Owned By | Key State | Coupling / Leak |
|---|---|---|---|
| **A. Congestion Control** | `HostUplinkCoordinator` / `PerPeerLedbatPacer` (`p2p_stream.rs`) | `rate_kbps`, `base_rtt_ms`, `smoothed_rtt_ms`, `last_congest_ms`, `last_rtt_congest_ms`, `global_cap_kbps` | Called directly from both `DelayPong` (`on_rtt_sample`) and `NackBitmap` (`on_peer_loss`) with no unified queue-vs-loss attribution. |
| **B. Loss Recovery** | Viewer `nack_tick` (`stream_viewer.rs`) + Host `recovery_queue` (`stream_host.rs`) | Viewer: `last_seg_nack_ms`, `in_flight_segs`, `received: Vec<bool>`. Host: `last_block_recovery_ms`, `recovery_queue`, `highest_sent_block` | Viewer tracks cooldown **per-segment**, Host tracks cooldown **per-block**. Viewer cannot tell a new gap from a timed-out retry. |
| **C. Playback Deadline** | `mpv` + `stream_viewer.rs` (`buffered_ahead_ms`) + `stream_host.rs` (`SwarmStatus`) | `ahead_secs`, `duration_ms`, `paused-for-cache` | Host scheduler never uses remaining playback deadline to prioritize urgent `seg` recovery over future segment pre-fetch; `dual_tier` `viewer_a` downloads `328 KB` HD segments with only `~3.2s` startup buffer. |

---

## 5. Root Causes vs Hypotheses

- **Confirmed (measured):**
  1. `quarter_mbps_250k` stall was caused by `<= 300 kbps` LEDBAT over-backoff (`125–135 kbps` < `~143 kbps` real-time wire floor); fixed with `0.90`/`0.92`, verified `3/3 PASS` + post-revert baseline `0 ms`.
  2. `egyptian_adsl` `330 ms` stall was caused by 3 consecutive Gilbert-Elliott drops of `seg=2 b=110/118` with `407 ms` segment-wide retry cadence.
  3. `dual_tier` `1,059 ms` stall was caused by `viewer_a`'s `-35%` LEDBAT drop (`1,035k → 673k`) pushing `328 KB` HD `seg=2` past `3.0 s` (`3,488 ms`), plus a `266 ms` tail burst drop.
  4. Suppressing `on_rtt_sample` inside a `250 ms` loss cooldown **regresses** congestion control (`mixed_speed` `fwd_sent` `+30%`).
- **Hypothesis (unverified, do not implement without test):**
  - Separating `viewer_a`'s Dual-Tier startup buffer / ABR margin (e.g. requiring higher `buf_4500` or avoiding `750k` HD when `rate` is transiently below `1.0x`) may eliminate the `1,059–1,428 ms` `dual_tier` stall without touching LEDBAT congestion response at all.

---

## 6. Architecture Options & Tradeoffs

| Option | Expected Benefit | Failure Modes / Risks | Mem/CPU | Wire Change | Single-PC Testable |
|---|---|---|---|---|---|
| **A. Viewer per-block NACK state (`last_nack_ms`, `attempts`)** | Retries *only* timed-out blocks promptly; zero extra NACKs for newly discovered gaps or healthy links | Slight state growth if unpruned (bounded by `in_flight_segs` × `total_blocks`) | Negligible (`~16 B`/missing block) | **None** | Yes |
| **B. RTT/deadline-aware per-block retry** | Aligns urgent retries (`ahead_secs < 1.5s`) with actual playback deadline while leaving cushioned segments conservative | Requires Viewer RTT estimate (currently Host-only) | Low | Optional (Piggyback RTT on `DelayPing` or reuse existing pong) | Yes |
| **C. Bounded recovery-queue priority by remaining deadline** | Prevents late `seg=2` retries from waiting behind `seg=3` | Can delay `seg=3` start on multi-viewer links if uncapped | Low | **None** | Yes |
| **D. Separate burst-loss vs delay congestion accounting** | Prevents double-counting *only* confirmed same-burst NACKs without muting `on_rtt_sample` | High risk of regressions (as seen in `14/21` revert!) if delay backoff is muted | Low | **None** | Yes |

---

## 7. Recommended Next Design

1. **Do NOT modify `on_rtt_sample` delay backoff or add loss cooldown suppression.** The `14/21` regression proved immediate delay response is essential for the `16 KB` tail-drop queue.
2. **Adopt Option A (per-block Viewer NACK state)** as the smallest, zero-wire-change improvement for `egyptian_adsl` multi-drop recovery:
   - Track `HashMap<(u32, u16), BlockNackState { last_sent_ms: u64, attempts: u8 }>` inside the Viewer loop, pruned on segment completion and epoch reset.
   - Only send a repeat NACK for a *specific* block once its own per-block RTT-bounded retry timer expires — **never** shorten the segment-wide interval.
3. **Keep `StreamPacket` wire format unchanged** (no protocol break with old peers).
4. **For `dual_tier`:** Address the root mismatch honestly rather than forcing LEDBAT faster — investigate why `viewer_a`'s `buf_4500` exits at `3,202 ms` (`< 4,500 ms`?) or whether `seg=2` (`328 KB` HD) starts with insufficient real-time cushion relative to the `750 kbps` initial target.

---

## 8. Focused Deterministic Tests Required Before Implementation

1. Per-block NACK tracker: new missing block waits full baseline (`320 ms` / `180 ms`); only *that* block retries sooner after timeout, never sibling blocks in the same segment.
2. Per-block tracker pruning on `SegmentComplete` and `reset_epoch`.
3. Multi-drop single block (3 consecutive drops) recovers promptly without duplicating healthy/in-flight blocks.
4. High-RTT (`260–400 ms`) clamps repeat retry cleanly above 1 RTT.
5. `quarter_mbps_250k` (`<= 300 kbps` gentle backoff) and `mixed_speed` congestion isolation remain unchanged.

---

## 9. Risks & Regression Strategy

- Keep every change strictly isolated and validate against the **exact** same 3× consecutive unfiltered `stream_e2e` acceptance gate (`7/7` × 3, no retries, no filters, no altered thresholds).
- Treat any increase in `fwd_sent` or drop in `dual_tier_active` as an immediate stop/revert signal (matching our discipline on the `14/21` revert).
- **No PR2 work started.** All existing dirty files preserved. No commits, pushes, deployments, or releases made.
