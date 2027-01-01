# Epilod Party — PR1 Targeted ADSL Retry & Dual-Tier LEDBAT Corrections Report

## Verdict: **FAIL** (Both candidate changes regressed the 3× unfiltered `stream_e2e` gate from `19/21` to `14/21` and were cleanly **reverted**)

> **Key Outcome:**
> - **Unit tests passed** (`epilod-core 314/314`, `stream_viewer 10/10`, `stream_host 37/37`, `p2p 83/83`).
> - **However, the 3× consecutive unfiltered `stream_e2e` acceptance gate immediately exposed a congestion-response regression (`14/21`: `6/7`, `4/7`, `4/7` vs `19/21` baseline):**
>   - `mixed_speed` regressed from **`3/3 PASS`** to **`1/3 PASS`** (`fwd_sent` jumped **`+30%`** from `923–1,015` → `1,226–1,255`, `drop` rose to `7.0–7.1%`).
>   - `dual_tier` regressed from **`2/3 PASS`** (`dual_tier_active=true` 3/3) to **`0/3 PASS`** (`dual_tier_active=false` in Runs 1 & 3).
>   - `egyptian_adsl` regressed from **`2/3 PASS`** to **`1/3 PASS`** (`0, 4,181, 869 ms`).
>   - `quarter_mbps_250k` remained **`3/3 PASS (0 ms)`**.
> - **Action taken:** Both changes (`LEDBAT_SAME_BURST_COOLDOWN_MS = 250` in `crates/epilod-core/src/p2p_stream.rs` and `adaptive_nack_interval_ms` in `src-tauri/src/stream_viewer.rs`) were **cleanly reverted**, restoring the verified **`19/21`** baseline (`quarter_mbps_250k: 3/3 0ms`, `mixed_speed: 3/3`).

---

## 1. Exact Source Files Tested & Reverted

- **`crates/epilod-core/src/p2p_stream.rs`**: Tested and reverted `LEDBAT_SAME_BURST_COOLDOWN_MS = 250` shared across `on_packet_loss` and `on_rtt_sample` (+ `ledbat_same_burst_cooldown_prevents_double_decrease_and_preserves_new_loss`).
- **`src-tauri/src/stream_viewer.rs`**: Tested and reverted `adaptive_nack_interval_ms` + `nacked_segs_this_epoch` (+ `adaptive_nack_interval_respects_repeat_rtt_floor_and_high_rtt`).
- **Net diff from this turn:** **Zero** (reverted to the exact pre-turn baseline preserving `quarter_mbps_250k` `<= 300 kbps` gentle backoff, `nack_tick = 100 ms`, `tail_ms = 100 ms`, and `SegmentMeta` scoping).

---

## 2. Root Cause & Why the Combined Fix Regressed Under Congestion

1. **`LEDBAT_SAME_BURST_COOLDOWN_MS = 250` masked real queue buildup:** Suppressing `on_rtt_sample`'s delay decrease for `250 ms` after `on_packet_loss` kept the Host sending into the `16 KB` tail-drop queue during multi-viewer congestion (`mixed_speed` `fwd_sent` surged `+30%`, `1,226–1,255` packets vs `923–1,015`, causing `1,120–1,530 ms` rebuffers and pushing `viewer_b` into early ABR drop before Dual-Tier activated).
2. **`adaptive_nack_interval_ms` (`320 ms → 180 ms` on repeat) added load to already-congested segments:** Without a per-block delivery-state check on the Viewer, repeating the NACK for an entire segment every `180 ms` amplified Host recovery traffic when packets were still queued on the slow link.

---

## 3. Why Reverting Preserves Congestion Safety

Restoring immediate `on_rtt_sample` delay response (`0.85` at `> 300 kbps`, `0.92` at `<= 300 kbps`) and keeping the baseline `320 ms` (`ahead >= 2.0`) / `180 ms` (`ahead < 2.0`) NACK interval eliminates the `+30%` packet-send surge and preserves `dual_tier_active=true` and `mixed_speed` `3/3`.

---

## 4. Tests Added (Reverted with Candidate Changes)

- `p2p_stream::tests::ledbat_same_burst_cooldown_prevents_double_decrease_and_preserves_new_loss` (PASS when present, reverted with code)
- `stream_viewer::tests::adaptive_nack_interval_respects_repeat_rtt_floor_and_high_rtt` (PASS when present, reverted with code)

---

## 5. Before / After ADSL Metrics

| Metric | Baseline (`ledbat_fix_e2e_run_{1..3}`) | Candidate (`targeted_fix_e2e_run_{1..3}`) |
|---|---|---|
| Pass rate | `2/3` (`0, 6396, 0 ms`) | `1/3` (`0, 4181, 869 ms`) |
| `fwd_sent` | `1,074–1,187` | `1,100–1,200` |
| `fwd_dropped` | `5.1–5.3%` | `5.1–5.2%` |

---

## 6. Before / After Dual-Tier Metrics

| Metric | Baseline (`ledbat_fix_e2e_run_{1..3}`) | Candidate (`targeted_fix_e2e_run_{1..3}`) |
|---|---|---|
| Pass rate | `2/3` (`340, 246, 1072 ms`) | **`0/3`** (`304*, 1071, 248* ms`) |
| `dual_tier_active` | **`3/3 true`** | **`1/3 true`** (`false` in Runs 1 & 3) |
| `VA post_sizes avg` | `234–235 KB` | `147–148 KB` (Runs 1 & 3 failed HD check) |

---

## 7. `250kbps` & `mixed_speed` Regression Results

| Scenario | Baseline (`ledbat_fix_e2e`) | Candidate (`targeted_fix_e2e`) |
|---|---|---|
| `quarter_mbps_250k` | **`3/3 PASS`** (`0, 0, 0 ms`, `fwd_sent=815–880`) | `3/3 PASS` (`0, 0, 0 ms`, `drop=10.9–12.1%`) |
| `mixed_speed` | **`3/3 PASS`** (`0, 0, 108 ms`, `fwd_sent=923–1,015`) | **`1/3 PASS`** (`208, 1530, 1120 ms`, `fwd_sent=1,226–1,255`) |

---

## 8. Full Suite Results (Measured on Candidate Before Revert)

- `cargo check -p epilod-core --no-default-features`: **PASS** (`0.11s`)
- `cargo test -p epilod-core --quiet`: **PASS** (`314/314`, `3.85s`) + `epilod_voice_lab` (`1/1`, `0.20s`)
- `stream_viewer::tests`: **PASS** (`10/10`, `1.38s`)
- `stream_host::tests`: **PASS** (`37/37`, `1.23s`)
- `p2p::tests::`: **PASS** (`83/83`, `2 ignored`, `38.24s`)

---

## 9. All Three Complete Unfiltered `stream_e2e` Batch Results (Candidate)

Command (forensics env vars unset, no filters, no retries, no assertion changes):
```powershell
cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e -- --nocapture
```

| Run | Exit | Result | Duration | Failures | Log |
|---|---:|---|---:|---|---|
| Run 1 | `101` | `6/7 FAIL` | `177.49s` | `dual_tier` (`dual_tier_active=false`, `avg=148KB`) | `scratch/targeted_fix_e2e_run_1.log` |
| Run 2 | `101` | `4/7 FAIL` | `142.82s` | `dual_tier` (`1071ms`), `adsl` (`4181ms`), `mixed_speed` (`1530ms`) | `scratch/targeted_fix_e2e_run_2.log` |
| Run 3 | `101` | `4/7 FAIL` | `176.00s` | `adsl` (`869ms`), `mixed_speed` (`1120ms`), `dual_tier` (`dual_tier_active=false`, `avg=147KB`) | `scratch/targeted_fix_e2e_run_3.log` |

---

## 10. Remaining Limitations & Final PR1 Verdict

- **PR1 Verdict: `FAIL`** — The reverted baseline stands at **`19/21`** (`7/7, 6/7, 6/7` in `ledbat_fix_e2e_run_{1..3}.log`), with `quarter_mbps_250k` (`3/3`, `0 ms`) and `mixed_speed` (`3/3`) intact.
- **Architectural takeaway:** Do **not** suppress `on_rtt_sample` delay backoff inside `on_packet_loss` cooldown or lower segment-wide repeat NACK intervals blindly. Remaining rare stalls in `egyptian_adsl` and `dual_tier` require either a genuinely **per-block** failure signal (not segment-wide) or separating real-time queue-delay protection from burst-loss recovery — **without** weakening congestion response.
- **No PR2 work started.** No commits, pushes, deployments, dependency changes, or unrelated frontend edits were made.
