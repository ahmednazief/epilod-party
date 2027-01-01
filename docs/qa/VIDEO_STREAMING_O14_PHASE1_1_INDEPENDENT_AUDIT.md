# O14 Phase 1.1: Independent Read-Only Audit of Audio Bitrate Parser Fix

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **STRICT READ-ONLY** (no source, test, protocol, config, or existing report edits)
**Final Verdict:** **`PASS`** *(keep current implementation unchanged; no P0/P1/P2 defects found; two minor pre-existing/edge-case P3 notes documented below)*

---

## 1. Exact Parser Contract & Edge-Case Matrix (`src-tauri/src/stream_host.rs:1692–1718`)

| Input | Result | Notes |
| --- | --- | --- |
| `"95 kb/s"` | `Some(95)` | Standard format |
| `"95 kb/s (default)"` | `Some(95)` | Single trailing disposition suffix |
| `"95 kb/s (forced)"` | `Some(95)` | Single trailing disposition suffix |
| `"95 kb/s (default) (forced)"` | `Some(95)` | Multiple trailing disposition suffixes |
| `"  128 kb/s (default) (comment)  "` | `Some(128)` | Leading/trailing whitespace + multiple suffixes |
| `"64 KB/S (Default)"` | `Some(64)` | Case-insensitive unit via `to_ascii_lowercase()` |
| `"95 kb/s (a(b))"` | `None` | Nested parens fail closed cleanly (`rfind('(')` leaves `"95 kb/s (a"`) |
| `"95 kb/s (unclosed"` | `None` | Unclosed paren rejected |
| `"95 kb/s ()"` | `None` | Empty parens rejected |
| `"95 kb/s trailing"` | `None` | Non-parenthesized trailing text rejected |
| `"95.5 kb/s"` | `None` | Decimal rejected (integer `u32` contract preserved) |
| `"0 kb/s"` | `None` | Zero rejected via `.filter(\|&v\| v > 0)` |
| `"9999999999999 kb/s"` | `None` | Overflow rejected by `u32::parse` |
| `"48000 Hz"` / `"stereo"` / `"95"` / `""` | `None` | Missing unit / unrelated metadata rejected |
| `"٩٥ kb/s"` (Unicode digits) | `None` | Strictly requires `b.is_ascii_digit()` |

- **UTF-8 safety verified (`L1707–1711`):** `to_ascii_lowercase()` preserves byte length and `" kb/s"` is 5 pure ASCII bytes, so `trimmed[..trimmed.len() - 5]` is always on a valid UTF-8 char boundary.
- **Fail-closed on parse failure:** Every error path returns `None`; the sole production consumer (`L1204`) defaults `None` to `unwrap_or(256)` (`> 128`), so a parse failure can never accidentally select `-c:a copy`.

---

## 2. Production Caller & Decision-Path Verification

All references to `audio_bitrate_kbps` across `crates/epilod-core/src` and `src-tauri/src` were enumerated:
- **Sole producer:** `parse_ffmpeg_probe_stderr` (`stream_host.rs:1825–1826`), reading only comma-separated fields of `Stream #... Audio:`.
- **Sole production consumer:** `build_ffmpeg_args_with_cuda` (`HostEncodeMode::SmartRemux`, `stream_host.rs:1204`):
  ```rust
  let a_kbps = spec.media.audio_bitrate_kbps.unwrap_or(256);
  if matches!(a_codec, "aac" | "opus") && a_kbps <= 128 {
      args.extend(["-c:a".to_string(), "copy".to_string()]);
  } else {
      append_opus_audio_args(&mut args, &spec.media, spec.audio_ff_index, target_k);
  }
  ```
- **Test quality:** `o14_phase1_audio_bitrate_parser_and_smart_remux_copy_decision` (`L10773–10835`) genuinely exercises the real `parse_ffmpeg_probe_stderr` → `build_ffmpeg_args(SmartRemux)` production path and asserts both `["-c:a", "copy"]` present and `"libopus"` absent.
- **Live AAC pass-through evidence:** Directly attributable to the parser fix — identical `64k` AAC `(default)` AV1 fixture shifted from `mp4a=false Opus=true` / `audio_codec=Some("opus")` (`1228 B` init) to `mp4a=true Opus=false` / `audio_codec=Some("aac")` (`1263 B` init), saving `13.2 KB` (`-2.7%`) over 6s with `decode_errs=0`.
- **Unchanged subsystems confirmed:** `AudioOnly` (`96k`), `Transcode` (`24k / 36k / 48k / 64k`, `compression_level 10`), seek/epoch logic, O8-C AV1 SmartRemux gating, and O15 CUDA fallback.

---

## 3. Defects / Notes (P0–P3)

- **P0 / P1 / P2:** **None.**
- **P3 (Minor — no fix required now):**
  1. `stream_host.rs:1815–1829` *(pre-existing, unchanged by Phase 1)*: `audio_codec`, `audio_channels`, and `audio_bitrate_kbps` are populated from the first `Stream #... Audio:` line only. If a viewer selects a second audio stream with a different codec/bitrate, `SmartRemux` checks stream 0's metadata.
  2. `stream_host.rs:1713`: If a single malformed field ever contained multiple `" kb/s"` tokens outside parentheses (e.g. `"95 kb/s 64 kb/s"`), `split_whitespace().last()` takes the integer immediately before the final `" kb/s"`. Does not occur in standard FFmpeg comma-separated `Audio:` fields.

---

## 4. Constraints Confirmation
- Strict read-only audit: zero source, test, protocol, config, bundled-resource, or existing report edits.
- Only this new QA report was created.
- No staging, commits, push, deploy, release, reset, clean, checkout, or stash performed.
- All unrelated dirty/untracked files preserved untouched; O8-C, O15, and O14 Phase 1 report remain untouched.
