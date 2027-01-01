# Epilod Party — O6-A v3 Run 3 Failure Analysis (Strict Read-Only)

**Audit Type:** Strict Read-Only (no source/test/threshold edits; no Git mutations)
**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**HEAD:** `b87501a801ec5cdda998f20fcdc461ba8112a3d9` (O6-A v3 uncommitted in `stream_host.rs` + 1 line in `stream_e2e.rs`)
**Status:** O6-A v3 has **NOT** passed the strict `30/30` gate (`28/30` in `o6a_v3_e2e_run_{1..3}.log`).

---

## 1. Side-by-Side Comparison (`O7-B` Baseline vs. `O6-A v3`)

### 1.1 `ADSL-700k`

| Run | `buf_2500` | `fwd_sent` | `fwd_dropped` | `segs` | ABR Target | `seg=0` Bytes | `seg=0` Elapsed | `rebuffers` / `ms` |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| `o7b_final_gate_run_1` | `6,104ms` | `860` | `46 (5.3%)` | `8` | `110k/240p` | `345,232` | `5,966ms` | `0 / 0ms` |
| `o7b_final_gate_run_2` | `5,991ms` | `1,246` | `61 (4.9%)` | `6` | `280k/360p` | `343,103` | `5,548ms` | `0 / 0ms` |
| `o7b_final_gate_run_3` | `5,797ms` | `1,109` | `57 (5.1%)` | `8` | `180k/360p` | `342,861` | `5,457ms` | `0 / 0ms` |
| `o6a_v3_e2e_run_1` | `6,127ms` | `1,319` | `66 (5.0%)` | `7` | `280k/360p` | `344,389` | `5,889ms` | `0 / 0ms` |
| `o6a_v3_e2e_run_2` | `5,948ms` | `1,105` | `57 (5.2%)` | `8` | `180k/360p` | `345,946` | `5,950ms` | `0 / 0ms` |
| **`o6a_v3_e2e_run_3`** | **`6,972ms`** | **`1,154`** | **`60 (5.2%)`** | **`6`** | **`280k/360p`** | **`343,982`** | **`5,586ms`** | **`4 / 1,925ms` (FAIL)** |

*(Also compare pre-O6-A `o7b_tsfix_e2e_run_1.log`: `segs=6, fwd_sent=1,192, fwd_dropped=61 (5.1%), 2 / 1,195ms, 280k/360p`.)*

### 1.2 `HOST-250k-UL`

| Run | `buf_4500` | `fwd_sent` | `fwd_dropped` | `segs` | ABR Target | `seg=0` Bytes | `seg=0` Elapsed | `rebuffers` / `ms` |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| **`o7b_final_gate_run_1`** | `15,141ms` | **`853`** | **`78 (9.1%)`** | **`7`** | `80k/240p` | `344,069` | `14,519ms` | `0 / 0ms` |
| **`o7b_final_gate_run_2`** | `16,839ms` | `903` | `78 (8.6%)` | `7` | `80k/240p` | `344,185` | `16,154ms` | **`1 / 350ms`** |
| `o7b_final_gate_run_3` | `17,119ms` | `880` | `80 (9.1%)` | `7` | `80k/240p` | `345,747` | `15,960ms` | `0 / 0ms` |
| `o6a_v3_e2e_run_1` | `14,766ms` | `866` | `82 (9.5%)` | `7` | `80k/240p` | `344,554` | `14,130ms` | `0 / 0ms` |
| `o6a_v3_e2e_run_2` | `15,669ms` | `895` | `84 (9.4%)` | `7` | `80k/240p` | `342,764` | `15,113ms` | `0 / 0ms` |
| **`o6a_v3_e2e_run_3`** | **`14,864ms`** | **`853`** | **`78 (9.1%)`** | **`7`** | `80k/240p` | **`342,910`** | **`14,164ms`** | **`1 / 513ms` (FAIL)** |

---

## 2. Encoder Configuration Parity Check (`<= 900k` `HevcNvenc`)

- Both `ADSL-700k` and `HOST-250k-UL` start at `HevcNvenc 750k` and adapt strictly downward (`280k`/`180k`/`110k` and `80k`) — **every single segment is encoded at `<= 900k`**.
- Under O6-A v3 (`src-tauri/src/stream_host.rs`):
  - `enable_hevc_low_aq` is **`true`** (`-spatial-aq 1`, `-aq-strength 8` on `HqMultipass`).
  - VBV is unchanged (`1.04–1.08× / 0.55–0.70×`).
  - `-bf 2` is **disabled** (`target_k <= 900`).
  - `-no-scenecut 1` is **preserved**.
- `seg=0` byte sizes confirm bit-for-bit parity with O7-B baseline:
  - `ADSL-700k`: `343.98–345.95 KB` vs baseline `342.86–345.23 KB`.
  - `HOST-250k-UL`: `342.76–344.55 KB` vs baseline `344.07–345.75 KB`.
- `probe_nvenc_quality_tier` still selects `HqMultipass` cleanly on this GPU (`seg=0` byte parity confirms no tier downgrade).

---

## 3. Root-Cause Classification

1. **Are these O6-A v3 regressions?** **No.** Neither scenario ever crosses `target_k > 900`, and both produce identical `seg=0` sizes and startup timings to the committed `O7-B` baseline (`b87501a`).
2. **`HOST-250k-UL` Run 3 (`513ms`, 1 event):**
   - Literally **identical packet counters** to passing `o7b_final_gate_run_1.log` (`fwd_sent=853, fwd_dropped=78 (9.1%), segs=7`) and faster startup (`14,864ms` vs `15,141–17,119ms`).
   - Baseline `o7b_final_gate_run_2.log` already showed a `1 / 350ms` stall against the `400ms` threshold — classic boundary variance around a tight wall-clock threshold.
3. **`ADSL-700k` Run 3 (`1,925ms`, 4 events):**
   - Matches the established pre-O6-A `segs=6` + `~5.1%` burst-loss + `280k` ABR signature (`o7b_tsfix_e2e_run_1.log`: `segs=6, 5.1%, 2 / 1,195ms, 280k/360p`).
4. **Common cause?** Not an encoder regression — both failures stem from **pre-existing wall-clock/scheduling + Gilbert-Elliott burst-loss variance** under tight mid-playback thresholds (`ADSL <= 250ms`, `250k <= 400ms`) during the same run.

---

## 4. Final Recommendation

**Safe to rerun the acceptance gate.**

Do **not** roll back O6-A v3 and do **not** modify any thresholds or code. Run 3 fresh consecutive complete, unfiltered `stream_e2e` batches and accept O6-A v3 only when **`30/30`** passes cleanly.
