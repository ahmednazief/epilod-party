# Epilod Party — O10 Implementation & Verification Report

**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Baseline HEAD:** `75bd1178bad64b782a5f2ad78bf9460c6bf87e96` (unchanged; nothing staged or committed)
**Verdict:** **PASS** (`+0 / -4` lines; all unit tests and complete unfiltered `stream_e2e` `10/10` passed)

---

## 1. Complete Audit of All `InitChunk` / `AudioInitChunk` Send Sites (`src-tauri/src/stream_host.rs`)

### Removed Redundant Immediate Back-to-Back Duplicates (4 Sites)
| Line | Path | Before | After |
| --- | --- | --- | --- |
| `2467` | Direct segment-send path | `2×` back-to-back `InitChunk` per chunk | `1×` |
| `2887` | Swarm segment-send path | `2×` back-to-back `InitChunk` per chunk | `1×` |
| `3333` | Periodic advert loop (`!init_sent_to`) | `2×` back-to-back `InitChunk` per chunk | `1×` |
| `3957` | `HostP2pEvent::InitReady` broadcast | `2×` back-to-back `InitChunk` per chunk | `1×` |

### Intentionally Preserved Single-Send Sites (6 Sites)
| Line | Variant | Purpose |
| --- | --- | --- |
| `3410` | `InitChunk` | 1-hop `RelayForward` path (already `1×`) |
| `4603` | `InitChunk` | `!has_init` retry/recovery path when viewer advertises `SWARM_FLAG_HAS_INIT == 0` (already `1×`) |
| `4748` | `InitChunk` | On-demand hint/recovery send path (already `1×`) |
| `4135` | `AudioInitChunk` | `AudioInitReady` broadcast (already `1×`) |
| `4339` | `AudioInitChunk` | Audio segment send path (already `1×`) |
| `4578` | `AudioInitChunk` | `!has_init` audio retry path (already `1×`) |

Also preserved untouched:
- `SegmentMeta` first-send-per-peer-per-epoch (`epoch_first_meta_sent_to`, `relay_first_meta_sent`).
- All **O13** behavior (`SwarmAdvert`, `PeerCaps`, `DelayPing`).
- Wire formats and protocol versions.

---

## 2. Retry / Recovery & Before/After Transmission Behavior

- **Before:** Every initial video `InitChunk` (`1,235–1,336 B`, `2` chunks) was sent `2×` back-to-back (`4` datagrams instead of `2`) across direct, swarm, advert, and `InitReady` paths — suffering correlated burst loss while wasting `~1.2–2.5 KB/epoch/peer`.
- **After:** Sent **`1×`** initially (`2` datagrams instead of `4`). Any lost chunk is recovered cleanly via the preserved `!has_init` retry path (`line 4603`) triggered by `SWARM_FLAG_HAS_INIT == 0` in viewer `SwarmAdvert`, and on-demand recovery (`line 4748`).

---

## 3. Test & Verification Results

| Suite | Result | Exit Code |
| --- | --- | ---: |
| `epilod-core::fmp4` | **9/9 PASS** (`0.01s`) | `0` |
| `stream_host::tests` | **41/41 PASS** (`1.28s`) | `0` |
| `stream_viewer::tests` | **14/14 PASS** (`1.39s`) | `0` |
| Complete unfiltered `stream_e2e` (`scratch/o10_e2e_run_1.log`) | **10/10 PASS** (`169.12s`) | `0` |
| `git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs` | Clean | `0` |

Verified `init.mp4` receipt under all live E2E scenarios:
- `WIDE-VARGOP`: `1,235 B` in **`33ms`**, `eof_seen=true`.
- `ADSL-700k` (`5.2%` burst loss): `1,336 B` in **`274ms`**, `segs=8`.
- `HOST-250k-UL` (`8.9%` drop): `1,336 B` in **`321ms`**, `segs=7`.
- `DUAL-TIER-A / B`: `1,336 B` in **`229ms` / `2,719ms`**.
- `MIXED-A / B`: `1,336 B` in **`1,413ms` / `4,360ms`**.
- `O7B-F3`: `settled_start=8.500s, rem_ahead_ms=5500`.

---

## 4. Risks & Git State

- **Remaining risk:** If a single `InitChunk` is dropped at startup, recovery waits one `SwarmAdvert` cycle for `!has_init` retry (`~250–500ms`), which already passed cleanly under `5.2%` burst loss (`ADSL-700k`: `274ms`) and `8.9%` drop (`HOST-250k-UL`: `321ms`).
- **Exact modified file (unstaged):** `src-tauri/src/stream_host.rs` (`+0 / -4 lines`).
- **`HEAD`:** `75bd1178bad64b782a5f2ad78bf9460c6bf87e96` (unchanged).
- **Staging area:** empty.
- **No commit, push, deployment, release, amend, reset, clean, checkout, stash, or discard performed.**
