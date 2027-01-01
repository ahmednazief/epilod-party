# Epilod Party Video Streaming Optimization Roadmap Review (Post-O14 Closure)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **STRICT READ-ONLY** (no source, test, protocol, config, bundled-resource, or existing report edits)

---

## 1. Executive Summary

Epilod Party's video streaming pipeline has reached **high technical maturity**: every major bandwidth, codec, hardware-acceleration, and reliability initiative through **O14**, **O15**, **O16a**, **O16b**, and **O8-C** is implemented and verified on single-PC tests, while low-ROI / high-risk ideas (**O6-B**, **O9**, **O11**, **O12**) have been rigorously measured and deferred or rejected.

**Unambiguous #1 Recommendation:**
**Do NOT start another speculative micro-optimization.** The highest-value, lowest-risk next action is:
1. **Immediate #1 (`GO`):** Review and selectively commit/checkpoint the **7 accepted uncommitted initiatives** currently piled into `+5,376 / -167` lines across 4 shared streaming files (leaving all unrelated dirty/untracked files untouched).
2. **Immediate #2 (`CONDITIONAL GO`, tiny ~5-line bugfix):** Close the rare **O8-C `fallback_av1_to_hevc` sub-ms `cached_init` transition race** observed once during O14 Phase 1 (`charlie_av1_init_chunks=1`).
3. **Follow-up #3 (`CONDITIONAL GO`, validation-only):** Real **multi-device / WAN / non-NVIDIA validation** — the single largest remaining evidence gap across O8-C, O14, and O15.

---

## 2. Exact Git & Workspace State (Read-Only Preflight)

- **Branch:** `ai-bridge/setup`
- **HEAD:** `2aa17d1433532b0db676e9337678034c6467f515` (`perf(stream): throttle steady-state host swarm adverts`)
- **Staged files:** **`0`** (empty staging area)
- **Unstaged tracked files:** **`39`**
- **Untracked files:** **`67`** (includes `63` `docs/qa/VIDEO_STREAMING_*.md` reports)
- **Cumulative diff across the 4 active streaming source files:**
  - `crates/epilod-core/src/p2p_stream.rs`: `+240`
  - `src-tauri/src/stream_host.rs`: `+3,824 / -...`
  - `src-tauri/src/stream_viewer.rs`: `+292 / -...`
  - `src-tauri/src/stream_e2e.rs`: `+1,187`
  - Total: **`5,376 insertions(+), 167 deletions(-)`** across these 4 files (plus unrelated pre-existing dirty/untracked files preserved untouched).

---

## 3. Complete Initiative Reconciliation & Evidence Matrix

| Initiative | State | Unit Tests | Integration / E2E | Performance / Key Evidence | Remaining Limitations | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| **PR1 (O1–O4)** | Committed (`d6b0f9d`) | Pass | Live UDP E2E | Upload accounting, `PeerCaps`, LEDBAT, FEC, per-block NACK, ABR handoff | Single-PC only | **ACCEPTED** |
| **O6-A v3** | Committed (`d0f87d9`) | Pass | 30/30 E2E | Selective HEVC spatial AQ, tiered VBV, probe-gated NVENC B-frames | Single-PC only | **ACCEPTED** |
| **O6-B** | Closed | — | — | Adaptive scenecut GOP unfavorable vs fixed-grid | Unfavorable quality/rate tradeoff | **NO-GO (deferred)** |
| **O7-A / O7-B** | Committed (`c015964`, `b87501a`) | Pass | Live `mpv` E2E | Authenticated variable segment durations + var-GOP SmartRemux | Single-PC only | **ACCEPTED** |
| **O8-A / O8-B** | Committed (`b82063c`, `75bd117`) | Pass | 30/30 E2E | MKV Cues tail scan, 10-bit SDR & HDR10/HLG SmartRemux, `hevc_metadata` | Single-PC only | **ACCEPTED** |
| **O8-C** | Uncommitted (local) | 8/8 `o8c_phase1_` | Live AV1+AAC `mpv` seek+EOF & Phase C UDP E2E | Capability-gated 8-bit SDR AV1 SmartRemux, `PrepareSession`, `current_viewer_cap_bits()`, direct+relay isolation | No live multi-hop relay E2E; rare 1-chunk `cached_init` fallback race; dormant opt-in | **ACCEPTED WITH LIMITATIONS** |
| **O9** | Uncommitted diag (closed) | Pass | 30-trial live meas. | Spawn `4–6ms`, NVENC cold-start `244–293ms` (hidden by `1.76–4.51s` cushion) | Warm-overlap unnecessary | **NO-GO** |
| **O10** | Committed (`97d984c`) | Pass | 30/30 E2E | Removed 4 redundant immediate `InitChunk` dup sends | Single-PC only | **ACCEPTED** |
| **O11** | Read-only audited | — | — | Option A (`13 B`): `NO-GO`; Option A-Prime (`17 B`): `-1.18%` IPv4 (`2.9–8.3 kbps` weak UL) | Low ROI | **DEFERRED (CONDITIONAL GO)** |
| **O12** | Read-only audited | — | — | `1,350 B` exceeds `1,280 B` IPv6 min MTU for only `1.28%` gain; zero PMTUD stack | High complexity/risk | **NO-GO** |
| **O13 (Host-only)** | Committed (`2aa17d1`) | A–K deterministic | Full E2E pass | `2,000ms` steady-state single-peer `SwarmAdvert` throttle | Single-PC only | **ACCEPTED** |
| **O14** | Uncommitted (local) | `o14_phase1_` + `60/60` `stream_host` | **Live UDP E2E** (AAC `64k`); **Isolated fixtures** (Opus, AC-3, over-cap AAC, no-audio) | Fixed `(default)` suffix bug; unlocked live `SmartRemux` `-c:a copy` (`-13.2 KB` / `-2.7%` over 6s); no `32k` tier exists | Opus/AC-3/no-audio not over encrypted UDP; MKV lacks per-stream `kb/s` (fail-closed) | **ACCEPTED WITH LIMITATIONS (CLOSED)** |
| **O15** | Uncommitted (local) | `o15_phase3_` | **Live `ff_wrap.exe` failure injection** (4 modes + reset) + A–I E2E | **`-82.9%` CPU** (`1080p→720p`), **`-54.0%` CPU** (`valorant_real` `720p→480p`), **`-19% to -20%` wall**, `near_end` crash-as-EOF fix | RTX 5060 Ti only; 10-bit `p010le` CUDA kept gated off | **ACCEPTED (PASS P3.1)** |
| **O16a** | Uncommitted (local) | Pass | Affinity-constrained bench | Guarded `libx265` SW fallback + watchdog | Single-PC only | **ACCEPTED** |
| **O16b** | Uncommitted (local) | 5/5 `o16b` | Bundled `mpv` AV1 probe (`~404ms`) | Dormant opt-in `av1_nvenc` + `CAP_VIEWER_AV1` | Dormant by default | **ACCEPTED (DORMANT)** |
| **Weak-Link ABR B3/B3.2 + Dual-Tier Hysteresis** | Uncommitted (local) | Pass | 30/30 E2E (hysteresis) | Loss-aware throughput, starvation protection, `3,000ms` per-peer exit dwell | Single-PC only | **ACCEPTED** |

---

## 4. Confirmed Bottlenecks vs. Hypotheses

- **Confirmed by code & measurement:**
  1. **Uncommitted accumulation risk** (`5,376+` lines across 4 shared files mixing 7 accepted initiatives with zero checkpoint commits).
  2. **O8-C sub-ms `cached_init` fallback race** (confirmed live once in O14 Phase 1 run: `charlie_av1_init_chunks=1` because `is_av1_active` flips before epoch-2 `Init` overwrites `cached_init`).
  3. **Lack of real multi-device / WAN / non-NVIDIA validation** (every remaining limitation in O8-C, O14, O15 is a single-PC validation gap).
- **Hypotheses requiring measurement (not proven bottlenecks):**
  - 10-bit SDR CUDA `p010le` CPU savings on 4K 10-bit HDR-free anime/film transcodes (already proven `RC=0` in O15 Phase 2.1, not benchmarked for CPU delta yet).
  - MKV `SmartRemux` audio pass-through when container lacks per-stream `kb/s` (requires safe bounded bitrate estimate before changing fail-closed `unwrap_or(256)`).

---

## 5. Ranked Optimization Candidates

| Rank | Candidate | Expected Benefit | Confidence | Complexity | Verdict |
| --- | --- | --- | --- | --- | --- |
| **1** | **Selective commit checkpoint of accepted local work** (O14, O15, O8-C, O16a/b, B3.x/Dual-Tier) | Eliminates regression/loss risk across `+5,376` uncommitted lines | Very High | Low (review + stage) | **`GO`** |
| **2** | **Fix O8-C `fallback_av1_to_hevc` `cached_init` race** (invalidate AV1 `cached_init` before flipping `is_av1_active=false`) | Closes the last observed intermittent packet leak in Phase C | High | Very Low (~5 lines) | **`CONDITIONAL GO`** |
| **3** | **Real multi-device / WAN / non-NVIDIA QA campaign** | Closes remaining evidence gaps in O8-C, O14, O15 | High | Low code / requires 2nd device | **`CONDITIONAL GO`** |
| **4** | **O15 10-bit SDR CUDA `p010le` preservation** (opt-in behind `should_use_cuda_scale` extension) | Avoids CPU download/scale on 10-bit SDR anime/film transcodes | Medium | Low | **`CONDITIONAL GO`** |

**Explicitly deferred / rejected:** **O6-B** (`NO-GO`), **O9** (`NO-GO`), **O11** (`CONDITIONAL GO` low priority, deferred — `1.18%`), **O12** (`NO-GO` — `1.28%` + `1,280 B` IPv6 wall), O14 `32k` / `compression_level` changes (`NO-GO` — `< 2%` CPU).

---

## 6. Recommended Next Task Specification

> **Task:** Prepare a clean selective staging & commit-review plan (NO automatic commit) grouping the accepted uncommitted streaming work in `crates/epilod-core/src/p2p_stream.rs`, `src-tauri/src/stream_host.rs`, `src-tauri/src/stream_viewer.rs`, and `src-tauri/src/stream_e2e.rs` — verifying every hunk belongs solely to accepted initiatives (B3.x/Dual-Tier hysteresis, O9 Phase 1 diag, O16a, O16b dormant, O8-C, O15 + `near_end` fix, O14 parser fix) while leaving all unrelated dirty/untracked files untouched. Run `git -c core.whitespace=cr-at-eol diff --cached --check` and stop for explicit approval before committing.

---

## 7. Constraints Confirmation
- Strict read-only review: zero source, test, protocol, config, bundled-resource, or existing report edits.
- Only this new QA report was created.
- No staging, commits, push, deploy, release, reset, clean, checkout, or stash performed.
- All dirty and untracked files preserved untouched; AV1 remains opt-in and dormant.
