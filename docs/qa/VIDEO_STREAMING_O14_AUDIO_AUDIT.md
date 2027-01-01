# O14: Audio Pass-Through & 32k Audio Bitrate — Strict Read-Only Audit

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **STRICT READ-ONLY** (no production source, test, protocol, or bundled resource edits)
**Verdict:** **`CONDITIONAL GO`** *(one real **P2** parsing bug silently disables existing `SmartRemux` audio pass-through on default audio streams; `libopus` CPU cost and bitrate ladder changes are low priority)*

---

## 1. Complete Audio Pipeline Map (`src-tauri/src/stream_host.rs`)

| Stage | Location | Actual Behavior |
| --- | --- | --- |
| **Probe** | `L1776–1805` | Parses FFmpeg stderr `Stream #... Audio:` line for codec, channels, and `kb/s` |
| **`AudioOnly` mode** | `L1138–1155` | `libopus`, `-ar 48000`, `-b:a 96k`, `-ac 2`, `-frag_duration 3000000` (`empty_moov+default_base_moof`) |
| **`SmartRemux` mode** | `L1202–1210` | `-c:a copy` **only if** `matches!(a_codec, "aac" \| "opus") && a_kbps <= 128` (`a_kbps = audio_bitrate_kbps.unwrap_or(256)`); otherwise `append_opus_audio_args` |
| **`Transcode` mode** | `L1544–1546` | Always calls `append_opus_audio_args` (never passes through audio) |
| **`append_opus_audio_args`** | `L1585–1635` | `libopus`, `-ar 48000`, `-ac 2`, `-application audio`, `-vbr on`, `-compression_level 10`, ITU-R BS.775 5.1→stereo downmix if `channels >= 6` |
| **Bitrate ladder** | `L1591–1599` | `<= 150k` → **`24k`**, `<= 220k` → **`36k`**, `<= 450k` → **`48k`**, `> 450k` → **`64k`** |

---

## 2. Key Discovery #1: **NO `32k` Exists in Production**

Searching `src-tauri/src/stream_host.rs` confirms **zero** occurrences of `"32k"`. Production uses the 4-tier ladder **`24k / 36k / 48k / 64k`** (`libopus -vbr on -compression_level 10`) for video+audio and **`96k`** for `AudioOnly`.

### Measured Actual `libopus` fMP4 Output Bitrates (`6s` 48kHz audio, bundled `ffmpeg.exe`)

| Nominal `-b:a` | Measured fMP4 Total (`kbps`) | File Size (`B`) | Process CPU (`ms`) |
| --- | ---: | ---: | ---: |
| `24k` | **`46.8 kbps`** | `35,101` | `46.9 ms` (`~0.8%` of 1 core) |
| `36k` | **`58.0 kbps`** | `43,491` | `78.1 ms` (`~1.3%` of 1 core) |
| `48k` | **`72.0 kbps`** | `54,004` | `46.9 ms` (`~0.8%` of 1 core) |
| `64k` | **`85.7 kbps`** | `64,262` | `93.8 ms` (`~1.6%` of 1 core) |

- **Overhead note:** `libopus` `-vbr on` + fMP4 framing (`moof`/`traf`/`trun`) adds **`~22 kbps`** above the nominal target on short fragments.
- **CPU note:** Even at `-compression_level 10`, encoding 6s of audio consumes only **`47–94 ms`** of CPU (`< 2%` of 1 core). Lowering `compression_level` yields negligible real-world CPU savings.

---

## 3. Key Discovery #2: **Real P2 Bug Disabling Existing `SmartRemux` Audio Pass-Through**

In `src-tauri/src/stream_host.rs:1794–1802`:
```rust
for f in &fields {
    let fl = f.to_ascii_lowercase();
    if let Some(kb) = fl.strip_suffix(" kb/s") {
        if let Ok(v) = kb.split_whitespace().last().unwrap_or("").parse::<u32>() {
            info.audio_bitrate_kbps = Some(v);
        }
    }
}
```
Actual bundled FFmpeg stderr line for `in_1080p_sdr.mp4`:
```text
Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, mono, fltp, 95 kb/s (default)
```
Because of the trailing **` (default)`** disposition tag:
1. `fl.strip_suffix(" kb/s")` returns **`None`** on every default audio stream!
2. `info.audio_bitrate_kbps` remains **`None`**.
3. `SmartRemux` (`L1204`) defaults `a_kbps = audio_bitrate_kbps.unwrap_or(256)` (`> 128`).
4. Therefore **every default `aac` / `opus` track `<= 128 kbps` is unnecessarily transcoded to `libopus`** — directly explaining why O8-C Phase 1.4B's `64k` AAC fixture emitted `Opus=true` instead of `-c:a copy`!

---

## 4. Pass-Through Eligibility Matrix

| Input Audio | `SmartRemux` Safe to Copy? | Notes |
| --- | --- | --- |
| `aac` (`<= 128k`, mono/stereo) | **Yes** (intended today, broken by `(default)` bug) | Compatible with fMP4 `mp4a` + `mpv` |
| `opus` (`<= 128k`, mono/stereo) | **Yes** (intended today, broken by `(default)` bug) | Compatible with fMP4 `Opus` + `mpv` |
| `ac3` / `eac3` / `dts` / `truehd` / `flac` | **No** | Transcode to `libopus` stereo (ITU-R BS.775 downmix if `>= 6ch`) |
| `aac` / `opus` `> 128k` or `>= 6ch` | **No** | Transcode to stay within weak-uplink budgets & stereo downmix |
| `Transcode` mode (weak uplinks `<= 450k`) | **No** | Transcode to `24k / 36k / 48k` `libopus` to protect video bitrate |

---

## 5. Recommendation & Narrowly Scoped Next Step

**Verdict: `CONDITIONAL GO`**

1. **DO (small, high-signal fix):** Fix `stream_host.rs:1796` to parse `kb/s` even when followed by disposition suffixes like `(default)` or `(forced)` (e.g., trim/strip trailing ` (...)` or split on `" kb/s"` before parsing the preceding integer), plus add a deterministic unit test verifying `Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, mono, fltp, 95 kb/s (default)` parses `audio_bitrate_kbps == Some(95)`.
   - Unlocks the **already-designed** `SmartRemux` `-c:a copy` path for default `aac`/`opus` `<= 128k` streams (including O8-C AV1 SmartRemux).
   - Zero wire-protocol change, zero quality loss (avoids unnecessary lossy AAC→Opus re-encode).
2. **DO NOT (low ROI / unnecessary risk):** Do not modify `libopus` `compression_level 10` (`< 2%` CPU), do not replace the `24k / 36k / 48k / 64k` ladder with `32k`, and do not pass through audio on weak-uplink `Transcode` tiers.

---

## 6. Constraints Confirmation
- Strict read-only audit: zero production source, test, protocol, configuration, or bundled resource edits.
- Only this new QA report was created.
- No staging, commits, push, deploy, release, reset, clean, checkout, or stash performed.
- All dirty and untracked files preserved untouched; O15/O16b/O8-C remain untouched; AV1 remains opt-in and dormant.
