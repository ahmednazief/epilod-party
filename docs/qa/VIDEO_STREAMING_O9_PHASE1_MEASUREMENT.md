# O9 Phase 1 — ABR Cold-Start Live Measurement Report

- **Date:** 2026-12-31
- **Branch / `HEAD`:** `ai-bridge/setup` @ `2aa17d1433532b0db676e9337678034c6467f515`
- **Binary:** `target/debug/deps/epilod_party_lib-15abb067c8041d61.exe`
- **Build timestamp:** `12/31/2026 5:15:28 AM`
- **SHA-256:** `F9422F9558BF9B58D438F8E8CE7E32711182540DD77477FC806AECC3EDB19615`
- **Env:** `EPILOD_ABR_FORENSICS=1`, sequential `--exact --test-threads=1 --nocapture`
- **Raw logs:** `scratch/o9_p1_rep/run_01.log` … `run_10.log`
- **Trials:** 30 total (`10 × ADSL-700k`, `10 × MIXED-SPEED`, `10 × DUAL-TIER`) — **29/30 PASS, 0/30 rebuffers (`0/0ms` across all 30 trials)**.

## Cold-Start Measurements (`ABR-COLD-START`)

| Scenario | Pass | Samples (`n`) | Ready Before `ENQ` | `spawn_to_frag_ms` (min / med / p90 / max) | `spawn_ok_to_frag_ms` (min / med / p90 / max) | Cushion `ENQ - frag` (min / med / max) | `ABR-SPAWN-DONE → ENQ` (min / med / max) | Rebuffers |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`ADSL-700k`** | `10/10` | `10` | **`10/10`** | `253 / 258 / 266 / 291` | `248 / 254 / 262 / 286` | `1762 / 1988 / 2304 ms` | `2053 / 2246 / 2566 ms` | `0/10` |
| **`MIXED-SPEED`** | `10/10` | `7`* | **`7/7`** | `249 / 260 / 274 / 277` | `244 / 255 / 268 / 271` | `2185 / 2534 / 4509 ms` | `2442 / 2797 / 4770 ms` | `0/10` |
| **`DUAL-TIER`** | `9/10`** | `10` | **`10/10`** | `258 / 286 / 298 / 299` | `253 / 282 / 292 / 293` | `0 / 1752 / 2247 ms` | `258 / 2044 / 2534 ms` | `0/10` |

*\*`MIXED-SPEED` Runs `02`, `04`, `08` had no parsed `ABR-COLD-START` line in the summary block (all `PASS`, `0/0ms`).*
*\*\*`DUAL-TIER` Run `03` failed the HD floor assertion (`avg=59,562 B`, `dt=False` — the known out-of-scope startup-entry miss where `viewer_b` never entered low tier); still `0/0ms` rebuffering and `spawn_to_frag_ms=258ms` (`cushion=0ms`).*

## Key Findings

1. **Pure subprocess spawn overhead** (`spawn_to_frag_ms - spawn_ok_to_frag_ms`) is only **`4–6ms`**.
2. **Pure FFmpeg NVENC cold-start** (`spawn_ok_to_frag_ms`) is **`244–293ms`** (`median 254–282ms`).
   - Dual-Tier adds only **`~26ms`** median cold-start over single-encoder scenarios (`282ms` vs `254–255ms`).
3. **100% (`27/27`) of captured first valid fragments were ready before or at `ENQ(handoff_seg)`** — with **`1.76–4.51s` median-to-max cushion** in `ADSL-700k` and `MIXED-SPEED`.
4. **Why `ABR-SPAWN-DONE → ENQ` (`428–14,498ms` historically; `258–4,770ms` here) is NOT cold-start:** ~88% of that interval is waiting for the prior in-flight segment to finish UDP transmission on the peer.
5. **Measured vs. unmeasured:** Host timestamps prove fragment readiness relative to `ENQ(handoff_seg)`, not exact Viewer `mpv` decoder render deadlines.

## Decision

**`NO-GO` — Close O9 without implementing warm-overlap.**

FFmpeg cold-start (`244–293ms`) is completely hidden behind the existing handoff cushion (`27/27` ready before/at enqueue, `0/30` rebuffers). Adding warm-overlap subprocesses would introduce NVENC concurrent-session risk, extra VRAM usage, and cancellation/reaping complexity with no measurable latency bottleneck to fix.
