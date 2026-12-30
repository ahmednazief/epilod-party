//! Pure-Rust fragmented MP4 (fMP4) stream parsing, `tfdt` timestamp shifting,
//! CFR GOP grid math, and local keyframe indexing (`stss` / MKV `Cues`).
//!
//! Zero external dependencies or subprocesses required.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

pub const MAX_INIT_SEGMENT_BYTES: usize = 256 * 1024;
pub const MAX_MEDIA_SEGMENT_BYTES: usize = 4 * 1024 * 1024;
const MAX_KEYFRAME_INDEX_READ_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fmp4BoxHeader {
    pub total_size: u64,
    pub header_len: usize,
    pub fourcc: [u8; 4],
}

/// Parses an ISO BMFF box header from `buf`.
///
/// Returns `Ok(None)` when more bytes are needed, `Ok(Some(hdr))` on success,
/// or `Err` when the box header is malformed or exceeds `MAX_MEDIA_SEGMENT_BYTES`.
pub fn parse_box_header(buf: &[u8]) -> Result<Option<Fmp4BoxHeader>, String> {
    if buf.len() < 8 {
        return Ok(None);
    }
    let size32 = u32::from_be_bytes([buf[0], buf[1], buf[2], buf[3]]) as u64;
    let fourcc = [buf[4], buf[5], buf[6], buf[7]];
    if size32 == 1 {
        if buf.len() < 16 {
            return Ok(None);
        }
        let size64 = u64::from_be_bytes([
            buf[8], buf[9], buf[10], buf[11], buf[12], buf[13], buf[14], buf[15],
        ]);
        if size64 < 16 {
            return Err(format!(
                "Invalid 64-bit fMP4 box size {size64} for {:?}",
                String::from_utf8_lossy(&fourcc)
            ));
        }
        if size64 > MAX_MEDIA_SEGMENT_BYTES as u64 {
            return Err(format!(
                "fMP4 box {:?} exceeds {} byte cap ({size64})",
                String::from_utf8_lossy(&fourcc),
                MAX_MEDIA_SEGMENT_BYTES
            ));
        }
        Ok(Some(Fmp4BoxHeader {
            total_size: size64,
            header_len: 16,
            fourcc,
        }))
    } else if size32 == 0 {
        Err(format!(
            "Unbounded fMP4 box (size=0) unsupported in streaming mode for {:?}",
            String::from_utf8_lossy(&fourcc)
        ))
    } else {
        if size32 < 8 {
            return Err(format!(
                "Invalid fMP4 box size {size32} for {:?}",
                String::from_utf8_lossy(&fourcc)
            ));
        }
        if size32 > MAX_MEDIA_SEGMENT_BYTES as u64 {
            return Err(format!(
                "fMP4 box {:?} exceeds {} byte cap ({size32})",
                String::from_utf8_lossy(&fourcc),
                MAX_MEDIA_SEGMENT_BYTES
            ));
        }
        Ok(Some(Fmp4BoxHeader {
            total_size: size32,
            header_len: 8,
            fourcc,
        }))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fmp4Chunk {
    Init(Vec<u8>),
    Segment(Vec<u8>),
}

/// Incremental byte-stream splitter turning an `ffmpeg -f mp4 -movflags frag_keyframe+empty_moov+default_base_moof pipe:1`
/// stream into one `Init(init.mp4)` chunk followed by ordered `Segment(seg.m4s)` chunks.
#[derive(Debug, Default)]
pub struct Fmp4StreamSplitter {
    buf: Vec<u8>,
    init_done: bool,
    init_acc: Vec<u8>,
    pending_prefix: Vec<u8>,
    pending_moof: Option<Vec<u8>>,
}

impl Fmp4StreamSplitter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Fmp4Chunk>, String> {
        self.buf.extend_from_slice(bytes);
        let mut out = Vec::new();
        while let Some(hdr) = parse_box_header(&self.buf)? {
            let box_len = usize::try_from(hdr.total_size)
                .map_err(|_| "fMP4 box size overflow".to_string())?;
            if self.buf.len() < box_len {
                break;
            }
            let box_bytes: Vec<u8> = self.buf.drain(..box_len).collect();
            if !self.init_done {
                if self.init_acc.len() + box_bytes.len() > MAX_INIT_SEGMENT_BYTES {
                    return Err(format!(
                        "fMP4 init segment exceeds {} bytes",
                        MAX_INIT_SEGMENT_BYTES
                    ));
                }
                self.init_acc.extend_from_slice(&box_bytes);
                if &hdr.fourcc == b"moov" {
                    self.init_done = true;
                    out.push(Fmp4Chunk::Init(std::mem::take(&mut self.init_acc)));
                }
                continue;
            }

            match &hdr.fourcc {
                b"styp" | b"sidx" => {
                    if self.pending_prefix.len() + box_bytes.len() > MAX_MEDIA_SEGMENT_BYTES {
                        return Err("fMP4 segment prefix exceeds cap".to_string());
                    }
                    self.pending_prefix.extend_from_slice(&box_bytes);
                }
                b"moof" => {
                    if self.pending_moof.is_some() {
                        return Err("Unexpected consecutive moof boxes without mdat".to_string());
                    }
                    self.pending_moof = Some(box_bytes);
                }
                b"mdat" => {
                    let Some(moof) = self.pending_moof.take() else {
                        return Err("Unexpected mdat box without preceding moof".to_string());
                    };
                    let total = self.pending_prefix.len() + moof.len() + box_bytes.len();
                    if total > MAX_MEDIA_SEGMENT_BYTES {
                        return Err(format!(
                            "fMP4 media segment exceeds {} byte cap ({total})",
                            MAX_MEDIA_SEGMENT_BYTES
                        ));
                    }
                    let mut seg = Vec::with_capacity(total);
                    seg.append(&mut self.pending_prefix);
                    seg.extend_from_slice(&moof);
                    seg.extend_from_slice(&box_bytes);
                    out.push(Fmp4Chunk::Segment(seg));
                }
                // Trailing/padding boxes cleanly ignored at EOF or between fragments
                b"mfra" | b"free" | b"skip" | b"wide" | b"uuid" => {}
                _ => {
                    // Ignore unknown optional boxes cleanly without wedging
                }
            }
        }
        Ok(out)
    }

    pub fn is_init_done(&self) -> bool {
        self.init_done
    }
}

fn iter_child_boxes(payload: &[u8]) -> Result<Vec<(Fmp4BoxHeader, usize, usize)>, String> {
    let mut out = Vec::new();
    let mut off = 0usize;
    while off < payload.len() {
        let Some(hdr) = parse_box_header(&payload[off..])? else {
            break;
        };
        let total = usize::try_from(hdr.total_size).map_err(|_| "Box size overflow".to_string())?;
        if off + total > payload.len() {
            return Err("Truncated child box in fMP4".to_string());
        }
        out.push((hdr, off, off + total));
        off += total;
    }
    Ok(out)
}

/// Parses `moov -> trak -> (tkhd.track_id, mdia -> mdhd.timescale)` from `init.mp4`.
/// Supports 1 or more tracks (video-only, audio-only, or video+audio) and both v0/v1 headers.
pub fn parse_init_track_timescales(init_mp4: &[u8]) -> Result<Vec<(u32, u32)>, String> {
    let mut tracks = Vec::new();
    for (hdr, start, end) in iter_child_boxes(init_mp4)? {
        if &hdr.fourcc != b"moov" {
            continue;
        }
        let moov_payload = &init_mp4[start + hdr.header_len..end];
        for (ch, cs, ce) in iter_child_boxes(moov_payload)? {
            if &ch.fourcc != b"trak" {
                continue;
            }
            let trak_payload = &moov_payload[cs + ch.header_len..ce];
            let mut track_id: Option<u32> = None;
            let mut timescale: Option<u32> = None;
            for (th, ts, te) in iter_child_boxes(trak_payload)? {
                let tp = &trak_payload[ts + th.header_len..te];
                if &th.fourcc == b"tkhd" && tp.len() >= 16 {
                    let ver = tp[0];
                    let id_off = if ver == 1 { 20 } else { 12 };
                    if tp.len() >= id_off + 4 {
                        track_id = Some(u32::from_be_bytes([
                            tp[id_off],
                            tp[id_off + 1],
                            tp[id_off + 2],
                            tp[id_off + 3],
                        ]));
                    }
                } else if &th.fourcc == b"mdia" {
                    for (mh, ms, me) in iter_child_boxes(tp)? {
                        if &mh.fourcc == b"mdhd" {
                            let mp = &tp[ms + mh.header_len..me];
                            if mp.len() >= 16 {
                                let ver = mp[0];
                                let ts_off = if ver == 1 { 20 } else { 12 };
                                if mp.len() >= ts_off + 4 {
                                    let val = u32::from_be_bytes([
                                        mp[ts_off],
                                        mp[ts_off + 1],
                                        mp[ts_off + 2],
                                        mp[ts_off + 3],
                                    ]);
                                    if val > 0 {
                                        timescale = Some(val);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if let (Some(id), Some(ts)) = (track_id, timescale) {
                tracks.push((id, ts));
            }
        }
    }
    if tracks.is_empty() {
        return Err("No valid tracks with timescales found in init.mp4".to_string());
    }
    Ok(tracks)
}

/// Shifts `tfdt.baseMediaDecodeTime` in-place inside every `traf` of `segment`'s `moof` box,
/// using each track's own `mdhd.timescale`. Preserves exact box byte lengths so `trun.data_offset`
/// remains valid.
///
/// Returns the first shifted track PTS in seconds (typically video, or audio for audio-only files).
pub fn shift_moof_tfdt_in_place(
    segment: &mut [u8],
    track_timescales: &[(u32, u32)],
    offset_secs: f64,
) -> Result<Option<f64>, String> {
    if !offset_secs.is_finite() || offset_secs < 0.0 {
        return Err("Invalid tfdt offset seconds".to_string());
    }
    let mut off = 0usize;
    let mut moof_range: Option<(usize, usize)> = None;
    while off < segment.len() {
        let Some(hdr) = parse_box_header(&segment[off..])? else {
            return Err("Incomplete box header inside segment".to_string());
        };
        let total = usize::try_from(hdr.total_size).map_err(|_| "Box size overflow".to_string())?;
        if off + total > segment.len() {
            return Err("Truncated box inside segment".to_string());
        }
        if &hdr.fourcc == b"moof" {
            moof_range = Some((off + hdr.header_len, off + total));
            break;
        }
        off += total;
    }
    let Some((moof_start, moof_end)) = moof_range else {
        return Err("No moof box found in fMP4 segment".to_string());
    };

    let mut first_pts_secs: Option<f64> = None;
    let mut cur = moof_start;
    while cur < moof_end {
        let Some(hdr) = parse_box_header(&segment[cur..moof_end])? else {
            return Err("Incomplete child box inside moof".to_string());
        };
        let total = usize::try_from(hdr.total_size).map_err(|_| "Box size overflow".to_string())?;
        let box_end = cur + total;
        if box_end > moof_end {
            return Err("Truncated child box inside moof".to_string());
        }
        if &hdr.fourcc == b"traf" {
            let traf_start = cur + hdr.header_len;
            let mut track_id: Option<u32> = None;
            let mut tfdt_loc: Option<(usize, usize)> = None;
            let mut tc = traf_start;
            while tc < box_end {
                let Some(th) = parse_box_header(&segment[tc..box_end])? else {
                    return Err("Incomplete box inside traf".to_string());
                };
                let tlen =
                    usize::try_from(th.total_size).map_err(|_| "Box size overflow".to_string())?;
                let te = tc + tlen;
                if te > box_end {
                    return Err("Truncated box inside traf".to_string());
                }
                let tp = tc + th.header_len;
                if &th.fourcc == b"tfhd" && te - tp >= 8 {
                    track_id = Some(u32::from_be_bytes([
                        segment[tp + 4],
                        segment[tp + 5],
                        segment[tp + 6],
                        segment[tp + 7],
                    ]));
                } else if &th.fourcc == b"tfdt" {
                    tfdt_loc = Some((tp, te));
                }
                tc = te;
            }
            if let (Some(tid), Some((tp, te))) = (track_id, tfdt_loc) {
                let Some(&(_, timescale)) = track_timescales.iter().find(|&&(id, _)| id == tid)
                else {
                    return Err(format!("Missing timescale for track_id {tid}"));
                };
                if timescale == 0 {
                    return Err(format!("Zero timescale for track_id {tid}"));
                }
                let ver = segment[tp];
                let delta_ticks = (offset_secs * timescale as f64).round().max(0.0) as u64;
                let new_val = if ver == 1 {
                    if te - tp < 12 {
                        return Err("Truncated v1 tfdt box".to_string());
                    }
                    let old_val = u64::from_be_bytes([
                        segment[tp + 4],
                        segment[tp + 5],
                        segment[tp + 6],
                        segment[tp + 7],
                        segment[tp + 8],
                        segment[tp + 9],
                        segment[tp + 10],
                        segment[tp + 11],
                    ]);
                    let shifted = old_val
                        .checked_add(delta_ticks)
                        .ok_or_else(|| "v1 tfdt timestamp overflow".to_string())?;
                    segment[tp + 4..tp + 12].copy_from_slice(&shifted.to_be_bytes());
                    shifted
                } else {
                    if te - tp < 8 {
                        return Err("Truncated v0 tfdt box".to_string());
                    }
                    let old_val = u32::from_be_bytes([
                        segment[tp + 4],
                        segment[tp + 5],
                        segment[tp + 6],
                        segment[tp + 7],
                    ]) as u64;
                    let shifted = old_val
                        .checked_add(delta_ticks)
                        .ok_or_else(|| "v0 tfdt timestamp overflow".to_string())?;
                    let shifted32 = u32::try_from(shifted).map_err(|_| {
                        format!("v0 tfdt overflow for track {tid} (timescale {timescale})")
                    })?;
                    segment[tp + 4..tp + 8].copy_from_slice(&shifted32.to_be_bytes());
                    shifted
                };
                if first_pts_secs.is_none() {
                    first_pts_secs = Some(new_val as f64 / timescale as f64);
                }
            }
        }
        cur = box_end;
    }
    Ok(first_pts_secs)
}

/// Reads the first track's `tfdt` presentation timestamp (in seconds) from an fMP4 segment
/// (`moof -> traf -> tfhd/tfdt`) without mutating the bytes.
pub fn parse_moof_first_tfdt_secs(segment: &[u8], track_timescales: &[(u32, u32)]) -> Option<f64> {
    let mut cur = 0usize;
    while cur < segment.len() {
        let hdr = parse_box_header(&segment[cur..]).ok()??;
        let box_len = usize::try_from(hdr.total_size).ok()?;
        let box_end = cur.checked_add(box_len)?;
        if box_end > segment.len() {
            return None;
        }
        if &hdr.fourcc != b"moof" {
            cur = box_end;
            continue;
        }
        let mut mc = cur + hdr.header_len;
        while mc < box_end {
            let mh = parse_box_header(&segment[mc..box_end]).ok()??;
            let mlen = usize::try_from(mh.total_size).ok()?;
            let mend = mc.checked_add(mlen)?;
            if mend > box_end {
                return None;
            }
            if &mh.fourcc != b"traf" {
                mc = mend;
                continue;
            }
            let mut tc = mc + mh.header_len;
            let mut track_id: Option<u32> = None;
            let mut tfdt_loc: Option<(usize, usize)> = None;
            while tc < mend {
                let th = parse_box_header(&segment[tc..mend]).ok()??;
                let tlen = usize::try_from(th.total_size).ok()?;
                let te = tc.checked_add(tlen)?;
                if te > mend {
                    return None;
                }
                let tp = tc + th.header_len;
                if &th.fourcc == b"tfhd" && te - tp >= 8 {
                    track_id = Some(u32::from_be_bytes([
                        segment[tp + 4],
                        segment[tp + 5],
                        segment[tp + 6],
                        segment[tp + 7],
                    ]));
                } else if &th.fourcc == b"tfdt" {
                    tfdt_loc = Some((tp, te));
                }
                tc = te;
            }
            if let (Some(tid), Some((tp, te))) = (track_id, tfdt_loc) {
                let Some(&(_, timescale)) = track_timescales.iter().find(|&&(id, _)| id == tid)
                else {
                    mc = mend;
                    continue;
                };
                if timescale == 0 || te <= tp {
                    mc = mend;
                    continue;
                }
                let ver = segment[tp];
                let raw = if ver == 1 {
                    if te - tp < 12 {
                        return None;
                    }
                    u64::from_be_bytes([
                        segment[tp + 4],
                        segment[tp + 5],
                        segment[tp + 6],
                        segment[tp + 7],
                        segment[tp + 8],
                        segment[tp + 9],
                        segment[tp + 10],
                        segment[tp + 11],
                    ])
                } else {
                    if te - tp < 8 {
                        return None;
                    }
                    u32::from_be_bytes([
                        segment[tp + 4],
                        segment[tp + 5],
                        segment[tp + 6],
                        segment[tp + 7],
                    ]) as u64
                };
                return Some(raw as f64 / timescale as f64);
            }
            mc = mend;
        }
        cur = box_end;
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TranscodeGrid {
    pub fps_num: u32,
    pub fps_den: u32,
    pub gop_frames: u32,
    pub seg_duration_secs: f64,
}

impl TranscodeGrid {
    pub fn target_duration_int(&self) -> u32 {
        self.seg_duration_secs.ceil().max(1.0) as u32
    }
}

/// Computes an exact CFR frame-rate, GOP frame count, and segment duration (~3.0s)
/// clamped to `<= 30 fps`, eliminating `23.976 fps` drift across long movies.
pub fn compute_transcode_grid(src_fps_num: u32, src_fps_den: u32) -> TranscodeGrid {
    let fps = if src_fps_num > 0 && src_fps_den > 0 {
        src_fps_num as f64 / src_fps_den as f64
    } else {
        24.0
    };
    let (fps_num, fps_den, gop_frames) = if (fps - 23.976).abs() < 0.05 {
        (24_000, 1_001, 72)
    } else if (fps - 24.0).abs() < 0.1 {
        (24, 1, 72)
    } else if (fps - 25.0).abs() < 0.1 {
        (25, 1, 75)
    } else if (fps - 29.97).abs() < 0.04 || (fps - 59.94).abs() < 0.04 {
        (30_000, 1_001, 90)
    } else if fps > 30.05 || (fps - 30.0).abs() < 0.1 {
        (30, 1, 90)
    } else if fps < 12.0 {
        (24, 1, 72)
    } else {
        let rounded = fps.round().clamp(12.0, 30.0) as u32;
        (rounded, 1, rounded * 3)
    };
    let seg_duration_secs = (gop_frames as f64 * fps_den as f64) / fps_num as f64;
    TranscodeGrid {
        fps_num,
        fps_den,
        gop_frames,
        seg_duration_secs,
    }
}

/// Snaps `target_secs` down to the exact segment grid boundary.
pub fn align_seek_to_grid(target_secs: f64, seg_duration_secs: f64) -> (u32, f64) {
    if !target_secs.is_finite() || target_secs <= 0.0 || seg_duration_secs <= 0.0 {
        return (0, 0.0);
    }
    let idx = (target_secs / seg_duration_secs).floor().max(0.0) as u32;
    (idx, idx as f64 * seg_duration_secs)
}

/// Computes the `mpv` `start` property value with a +20ms nudge when sitting right on an
/// epoch start boundary so floating-point rounding never requests `seg_{idx-1}` (`410 Gone`).
pub fn safe_mpv_epoch_start_secs(target_secs: f64, epoch_start_secs: f64) -> f64 {
    let t = if target_secs.is_finite() {
        target_secs.max(0.0)
    } else {
        0.0
    };
    let e = if epoch_start_secs.is_finite() {
        epoch_start_secs.max(0.0)
    } else {
        0.0
    };
    t.max(e + 0.020)
}

// ---------------------------------------------------------------------------
// Pure-Rust MP4 `stss` + `stts` keyframe indexer (Smart Remux, < 5ms)
// ---------------------------------------------------------------------------

/// Extracts video keyframe presentation timestamps (seconds) from a local MP4/MOV/M4V file
/// using `moov -> trak(vide) -> mdia -> (mdhd, minf -> stbl -> stts/stss)`.
pub fn extract_mp4_keyframe_times(path: &Path) -> Result<Vec<f64>, String> {
    let mut file = File::open(path).map_err(|e| format!("Failed opening MP4: {e}"))?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("Failed stat MP4: {e}"))?
        .len();
    let mut pos = 0u64;
    let mut hdr_buf = [0u8; 16];
    let mut moov_bytes: Option<Vec<u8>> = None;

    while pos + 8 <= file_len {
        file.seek(SeekFrom::Start(pos))
            .map_err(|e| format!("MP4 seek failed: {e}"))?;
        let avail = (file_len - pos).min(16) as usize;
        file.read_exact(&mut hdr_buf[..avail])
            .map_err(|e| format!("MP4 read failed: {e}"))?;
        let size32 = u32::from_be_bytes([hdr_buf[0], hdr_buf[1], hdr_buf[2], hdr_buf[3]]) as u64;
        let fourcc = [hdr_buf[4], hdr_buf[5], hdr_buf[6], hdr_buf[7]];
        let (total_size, header_len) = if size32 == 1 {
            if avail < 16 {
                break;
            }
            let s64 = u64::from_be_bytes([
                hdr_buf[8],
                hdr_buf[9],
                hdr_buf[10],
                hdr_buf[11],
                hdr_buf[12],
                hdr_buf[13],
                hdr_buf[14],
                hdr_buf[15],
            ]);
            (s64, 16usize)
        } else if size32 == 0 {
            (file_len - pos, 8usize)
        } else {
            (size32, 8usize)
        };
        if total_size < header_len as u64 || pos + total_size > file_len {
            break;
        }
        if &fourcc == b"moov" {
            let payload_len = total_size - header_len as u64;
            if payload_len > MAX_KEYFRAME_INDEX_READ_BYTES {
                return Err("MP4 moov box exceeds indexing limit".to_string());
            }
            let mut data = vec![0u8; payload_len as usize];
            file.seek(SeekFrom::Start(pos + header_len as u64))
                .map_err(|e| format!("MP4 moov seek failed: {e}"))?;
            file.read_exact(&mut data)
                .map_err(|e| format!("MP4 moov read failed: {e}"))?;
            moov_bytes = Some(data);
            break;
        }
        pos += total_size;
    }

    let moov = moov_bytes.ok_or_else(|| "No moov box found in MP4".to_string())?;
    parse_mp4_moov_keyframes(&moov)
}

fn parse_mp4_moov_keyframes(moov_payload: &[u8]) -> Result<Vec<f64>, String> {
    for (hdr, start, end) in iter_child_boxes_unbounded(moov_payload)? {
        if &hdr.fourcc != b"trak" {
            continue;
        }
        let trak = &moov_payload[start + hdr.header_len..end];
        let mut is_video = false;
        let mut timescale = 0u32;
        let mut stts: Vec<(u32, u32)> = Vec::new();
        let mut stss: Option<Vec<u32>> = None;

        for (th, ts, te) in iter_child_boxes_unbounded(trak)? {
            if &th.fourcc != b"mdia" {
                continue;
            }
            let mdia = &trak[ts + th.header_len..te];
            for (mh, ms, me) in iter_child_boxes_unbounded(mdia)? {
                let mp = &mdia[ms + mh.header_len..me];
                match &mh.fourcc {
                    b"hdlr" => {
                        if mp.len() >= 12 && &mp[8..12] == b"vide" {
                            is_video = true;
                        }
                    }
                    b"mdhd" => {
                        if mp.len() >= 16 {
                            let ver = mp[0];
                            let off = if ver == 1 { 20 } else { 12 };
                            if mp.len() >= off + 4 {
                                timescale = u32::from_be_bytes([
                                    mp[off],
                                    mp[off + 1],
                                    mp[off + 2],
                                    mp[off + 3],
                                ]);
                            }
                        }
                    }
                    b"minf" => {
                        for (ih, is, ie) in iter_child_boxes_unbounded(mp)? {
                            if &ih.fourcc != b"stbl" {
                                continue;
                            }
                            let stbl = &mp[is + ih.header_len..ie];
                            for (sh, ss, se) in iter_child_boxes_unbounded(stbl)? {
                                let sp = &stbl[ss + sh.header_len..se];
                                if &sh.fourcc == b"stts" && sp.len() >= 8 {
                                    let count =
                                        u32::from_be_bytes([sp[4], sp[5], sp[6], sp[7]]) as usize;
                                    let mut o = 8usize;
                                    for _ in 0..count {
                                        if o + 8 > sp.len() {
                                            break;
                                        }
                                        let sc = u32::from_be_bytes([
                                            sp[o],
                                            sp[o + 1],
                                            sp[o + 2],
                                            sp[o + 3],
                                        ]);
                                        let sd = u32::from_be_bytes([
                                            sp[o + 4],
                                            sp[o + 5],
                                            sp[o + 6],
                                            sp[o + 7],
                                        ]);
                                        stts.push((sc, sd));
                                        o += 8;
                                    }
                                } else if &sh.fourcc == b"stss" && sp.len() >= 8 {
                                    let count =
                                        u32::from_be_bytes([sp[4], sp[5], sp[6], sp[7]]) as usize;
                                    let mut samples = Vec::with_capacity(count.min(100_000));
                                    let mut o = 8usize;
                                    for _ in 0..count {
                                        if o + 4 > sp.len() {
                                            break;
                                        }
                                        samples.push(u32::from_be_bytes([
                                            sp[o],
                                            sp[o + 1],
                                            sp[o + 2],
                                            sp[o + 3],
                                        ]));
                                        o += 4;
                                    }
                                    stss = Some(samples);
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        if is_video && timescale > 0 {
            let sync_samples = stss.ok_or_else(|| "MP4 video track has no stss box".to_string())?;
            if sync_samples.is_empty() || stts.is_empty() {
                return Err("MP4 stss/stts table is empty".to_string());
            }
            let mut result = Vec::with_capacity(sync_samples.len());
            let mut stts_idx = 0usize;
            let mut stts_rem = stts[0].0;
            let mut sample_num = 1u64;
            let mut dts_ticks = 0u64;
            for target in sync_samples {
                let target_u64 = target as u64;
                if target_u64 < sample_num {
                    continue;
                }
                while sample_num < target_u64 && stts_idx < stts.len() {
                    let step = (target_u64 - sample_num).min(stts_rem as u64);
                    dts_ticks = dts_ticks.saturating_add(step * stts[stts_idx].1 as u64);
                    sample_num += step;
                    stts_rem = stts_rem.saturating_sub(step as u32);
                    if stts_rem == 0 {
                        stts_idx += 1;
                        if stts_idx < stts.len() {
                            stts_rem = stts[stts_idx].0;
                        }
                    }
                }
                if sample_num == target_u64 {
                    result.push(dts_ticks as f64 / timescale as f64);
                }
            }
            if result.is_empty() {
                return Err("MP4 yielded zero keyframe timestamps".to_string());
            }
            return Ok(result);
        }
    }
    Err("No video track with keyframe index found in MP4".to_string())
}

fn iter_child_boxes_unbounded(
    payload: &[u8],
) -> Result<Vec<(Fmp4BoxHeader, usize, usize)>, String> {
    let mut out = Vec::new();
    let mut off = 0usize;
    while off + 8 <= payload.len() {
        let size32 = u32::from_be_bytes([
            payload[off],
            payload[off + 1],
            payload[off + 2],
            payload[off + 3],
        ]) as u64;
        let fourcc = [
            payload[off + 4],
            payload[off + 5],
            payload[off + 6],
            payload[off + 7],
        ];
        let (total_size, header_len) = if size32 == 1 {
            if off + 16 > payload.len() {
                break;
            }
            let s64 = u64::from_be_bytes([
                payload[off + 8],
                payload[off + 9],
                payload[off + 10],
                payload[off + 11],
                payload[off + 12],
                payload[off + 13],
                payload[off + 14],
                payload[off + 15],
            ]);
            (s64, 16usize)
        } else if size32 == 0 {
            ((payload.len() - off) as u64, 8usize)
        } else {
            (size32, 8usize)
        };
        if total_size < header_len as u64 {
            return Err("Invalid box size in MP4 metadata".to_string());
        }
        let end = off
            .checked_add(total_size as usize)
            .ok_or_else(|| "MP4 box offset overflow".to_string())?;
        if end > payload.len() {
            return Err("Truncated box in MP4 metadata".to_string());
        }
        out.push((
            Fmp4BoxHeader {
                total_size,
                header_len,
                fourcc,
            },
            off,
            end,
        ));
        off = end;
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Pure-Rust MKV/EBML `Cues` keyframe indexer (Smart Remux, < 5ms)
// ---------------------------------------------------------------------------

fn read_ebml_vint(data: &[u8], off: usize, keep_marker: bool) -> Option<(u64, usize)> {
    let first = *data.get(off)?;
    if first == 0 {
        return None;
    }
    let len = first.leading_zeros() as usize + 1;
    if len > 8 || off + len > data.len() {
        return None;
    }
    let mut val = if keep_marker {
        first as u64
    } else if len >= 8 {
        0u64
    } else {
        (first & (0xFFu8 >> len)) as u64
    };
    for i in 1..len {
        val = (val << 8) | data[off + i] as u64;
    }
    Some((val, off + len))
}

fn read_ebml_uint(data: &[u8]) -> u64 {
    let mut v = 0u64;
    for &b in data.iter().take(8) {
        v = (v << 8) | b as u64;
    }
    v
}

const MKV_CUES_ID_BYTES: [u8; 4] = [0x1C, 0x53, 0xBB, 0x6B];
/// Bounded tail-scan window used when an MKV omits `Cues` from its head `SeekHead`.
const MKV_CUES_TAIL_SCAN_BYTES: u64 = 1024 * 1024;

/// Extracts keyframe timestamps (seconds) from an MKV file's `SeekHead -> Cues` element,
/// falling back to a bounded EOF tail scan when `Cues` is absent from the first 256 KiB.
/// Returns `Err` cleanly if `Cues` is missing, malformed, truncated, or oversized so caller
/// falls back to Transcode.
pub fn extract_mkv_cues_times(path: &Path) -> Result<Vec<f64>, String> {
    let mut file = File::open(path).map_err(|e| format!("Failed opening MKV: {e}"))?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("Failed stat MKV: {e}"))?
        .len();
    let head_len = file_len.min(256 * 1024) as usize;
    let mut head = vec![0u8; head_len];
    file.read_exact(&mut head)
        .map_err(|e| format!("MKV header read failed: {e}"))?;

    parse_mkv_cues_from_file(&mut file, file_len, &head)
}

fn parse_mkv_cues_from_file(
    file: &mut File,
    file_len: u64,
    head: &[u8],
) -> Result<Vec<f64>, String> {
    let mut pos = 0usize;
    // Skip EBML header (0x1A45DFA3)
    let (id, after_id) = read_ebml_vint(head, pos, true).ok_or("Invalid MKV EBML header")?;
    if id != 0x1A45_DFA3 {
        return Err("Not a valid MKV/EBML file".to_string());
    }
    let (hdr_size, hdr_data) = read_ebml_vint(head, after_id, false).ok_or("Bad EBML size")?;
    pos = hdr_data
        .checked_add(usize::try_from(hdr_size).map_err(|_| "Bad EBML size")?)
        .ok_or("EBML header size overflow")?;
    if pos >= head.len() {
        return Err("MKV EBML header exceeds initial window".to_string());
    }

    // Segment (0x18538067)
    let (seg_id, after_seg) = read_ebml_vint(head, pos, true).ok_or("Missing MKV Segment")?;
    if seg_id != 0x1853_8067 {
        return Err("Missing MKV Segment element".to_string());
    }
    let (_seg_size, seg_data_start) =
        read_ebml_vint(head, after_seg, false).ok_or("Bad MKV Segment size")?;

    let mut timestamp_scale_ns = 1_000_000u64; // EBML default = 1ms
    let mut cues_rel_offset: Option<u64> = None;

    let mut scan = seg_data_start;
    while scan < head.len() {
        let Some((eid, after_eid)) = read_ebml_vint(head, scan, true) else {
            break;
        };
        let Some((esize, data_off)) = read_ebml_vint(head, after_eid, false) else {
            break;
        };
        let end = data_off.saturating_add(esize as usize);
        if eid == 0x114D_9B74 && end <= head.len() {
            // SeekHead -> locate Cues (ID 0x1C53BB6B)
            let sh = &head[data_off..end];
            let mut sp = 0usize;
            while sp < sh.len() {
                let Some((sid, s_after)) = read_ebml_vint(sh, sp, true) else {
                    break;
                };
                let Some((ssize, s_data)) = read_ebml_vint(sh, s_after, false) else {
                    break;
                };
                let send = s_data.saturating_add(ssize as usize);
                if sid == 0x4DBB && send <= sh.len() {
                    let entry = &sh[s_data..send];
                    let mut ep = 0usize;
                    let mut target_id = 0u64;
                    let mut target_pos: Option<u64> = None;
                    while ep < entry.len() {
                        let Some((fid, f_after)) = read_ebml_vint(entry, ep, true) else {
                            break;
                        };
                        let Some((fsize, f_data)) = read_ebml_vint(entry, f_after, false) else {
                            break;
                        };
                        let fend = f_data.saturating_add(fsize as usize);
                        if fend > entry.len() {
                            break;
                        }
                        if fid == 0x53AB {
                            target_id = read_ebml_uint(&entry[f_data..fend]);
                        } else if fid == 0x53AC {
                            target_pos = Some(read_ebml_uint(&entry[f_data..fend]));
                        }
                        ep = fend;
                    }
                    if target_id == 0x1C53_BB6B {
                        cues_rel_offset = target_pos;
                    }
                }
                sp = send;
            }
        } else if eid == 0x1549_A966 && end <= head.len() {
            // Info -> TimestampScale (0x2AD7B1)
            let info = &head[data_off..end];
            let mut ip = 0usize;
            while ip < info.len() {
                let Some((fid, f_after)) = read_ebml_vint(info, ip, true) else {
                    break;
                };
                let Some((fsize, f_data)) = read_ebml_vint(info, f_after, false) else {
                    break;
                };
                let fend = f_data.saturating_add(fsize as usize);
                if fend > info.len() {
                    break;
                }
                if fid == 0x2AD7B1 {
                    let s = read_ebml_uint(&info[f_data..fend]);
                    if s > 0 {
                        timestamp_scale_ns = s;
                    }
                }
                ip = fend;
            }
        } else if eid == 0x1F43_B675 {
            // Reached first Cluster
            break;
        }
        if end <= scan {
            break;
        }
        scan = end;
    }

    if let Some(rel_off) = cues_rel_offset {
        let cues_abs = (seg_data_start as u64)
            .checked_add(rel_off)
            .ok_or_else(|| "MKV Cues offset overflow".to_string())?;
        return read_and_parse_mkv_cues_at(file, file_len, cues_abs, timestamp_scale_ns);
    }

    // Bounded EOF tail-scan fallback for large MKVs whose `Cues` lives near EOF without a
    // head `SeekHead` entry inside the first 256 KiB.
    scan_mkv_cues_tail(file, file_len, seg_data_start as u64, timestamp_scale_ns)
}

fn read_and_parse_mkv_cues_at(
    file: &mut File,
    file_len: u64,
    cues_abs: u64,
    timestamp_scale_ns: u64,
) -> Result<Vec<f64>, String> {
    if cues_abs + 4 >= file_len {
        return Err("MKV Cues offset outside file bounds".to_string());
    }
    file.seek(SeekFrom::Start(cues_abs))
        .map_err(|e| format!("MKV Cues seek failed: {e}"))?;
    let mut chdr = [0u8; 16];
    let avail = (file_len - cues_abs).min(16) as usize;
    file.read_exact(&mut chdr[..avail])
        .map_err(|e| format!("MKV Cues header read failed: {e}"))?;
    let (cid, c_after) = read_ebml_vint(&chdr[..avail], 0, true).ok_or("Bad MKV Cues ID")?;
    if cid != 0x1C53_BB6B {
        return Err("MKV SeekHead Cues offset did not point to Cues element".to_string());
    }
    let (csize, c_data) = read_ebml_vint(&chdr[..avail], c_after, false).ok_or("Bad Cues size")?;
    if csize == 0 || csize > MAX_KEYFRAME_INDEX_READ_BYTES {
        return Err("MKV Cues exceeds indexing limit".to_string());
    }
    let payload_start = cues_abs
        .checked_add(c_data as u64)
        .ok_or_else(|| "MKV Cues payload offset overflow".to_string())?;
    let payload_end = payload_start
        .checked_add(csize)
        .ok_or_else(|| "MKV Cues payload end overflow".to_string())?;
    if payload_end > file_len {
        return Err("MKV Cues payload truncated".to_string());
    }
    let mut cues_buf = vec![0u8; csize as usize];
    file.seek(SeekFrom::Start(payload_start))
        .map_err(|e| format!("MKV Cues payload seek failed: {e}"))?;
    file.read_exact(&mut cues_buf)
        .map_err(|e| format!("MKV Cues payload read failed: {e}"))?;

    parse_cues_payload(&cues_buf, timestamp_scale_ns)
}

fn scan_mkv_cues_tail(
    file: &mut File,
    file_len: u64,
    seg_data_start: u64,
    timestamp_scale_ns: u64,
) -> Result<Vec<f64>, String> {
    if file_len <= seg_data_start.saturating_add(4) {
        return Err("MKV has no Cues entry in SeekHead".to_string());
    }
    let tail_start = file_len
        .saturating_sub(MKV_CUES_TAIL_SCAN_BYTES)
        .max(seg_data_start);
    let tail_len = (file_len - tail_start) as usize;
    let mut tail = vec![0u8; tail_len];
    file.seek(SeekFrom::Start(tail_start))
        .map_err(|e| format!("MKV tail seek failed: {e}"))?;
    file.read_exact(&mut tail)
        .map_err(|e| format!("MKV tail read failed: {e}"))?;

    // Scan in reverse so real EOF Cues are validated before any earlier misleading bytes.
    let mut idx = tail.len().saturating_sub(4);
    loop {
        if tail[idx..idx + 4] == MKV_CUES_ID_BYTES {
            if let Some((csize, c_data_rel)) = read_ebml_vint(&tail, idx + 4, false) {
                if csize > 0 && csize <= MAX_KEYFRAME_INDEX_READ_BYTES {
                    let payload_start_abs = tail_start
                        .checked_add(c_data_rel as u64)
                        .unwrap_or(u64::MAX);
                    let payload_end_abs = payload_start_abs.checked_add(csize).unwrap_or(u64::MAX);
                    if payload_end_abs <= file_len && payload_end_abs > payload_start_abs {
                        let p_start = c_data_rel;
                        if let Some(p_end) = usize::try_from(csize)
                            .ok()
                            .and_then(|n| p_start.checked_add(n))
                            .filter(|&e| e <= tail.len())
                        {
                            let payload = &tail[p_start..p_end];
                            // Strict structural validation against false-positive signatures:
                            // first child must be CuePoint (0xBB), entire payload must parse
                            // cleanly, and timestamps must be finite, non-negative, and monotonic.
                            if payload.first() == Some(&0xBB) {
                                if let Ok(times) = parse_cues_payload(payload, timestamp_scale_ns) {
                                    let monotonic = !times.is_empty()
                                        && times.iter().all(|t| t.is_finite() && *t >= 0.0)
                                        && times.windows(2).all(|w| w[1] >= w[0]);
                                    if monotonic {
                                        return Ok(times);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if idx == 0 {
            break;
        }
        idx -= 1;
    }
    Err("MKV has no valid Cues in SeekHead or tail window".to_string())
}

fn parse_cues_payload(cues: &[u8], timestamp_scale_ns: u64) -> Result<Vec<f64>, String> {
    let mut times = Vec::new();
    let mut pos = 0usize;
    while pos < cues.len() {
        let Some((id, after_id)) = read_ebml_vint(cues, pos, true) else {
            break;
        };
        let Some((size, data_off)) = read_ebml_vint(cues, after_id, false) else {
            break;
        };
        let end = data_off.saturating_add(size as usize);
        if end > cues.len() {
            break;
        }
        if id == 0xBB {
            // CuePoint -> CueTime (0xB3)
            let cp = &cues[data_off..end];
            let mut p = 0usize;
            while p < cp.len() {
                let Some((fid, f_after)) = read_ebml_vint(cp, p, true) else {
                    break;
                };
                let Some((fsize, f_data)) = read_ebml_vint(cp, f_after, false) else {
                    break;
                };
                let fend = f_data.saturating_add(fsize as usize);
                if fend > cp.len() {
                    break;
                }
                if fid == 0xB3 {
                    let ticks = read_ebml_uint(&cp[f_data..fend]);
                    let secs = (ticks as f64 * timestamp_scale_ns as f64) / 1_000_000_000.0;
                    times.push(secs);
                    break;
                }
                p = fend;
            }
        }
        if end <= pos {
            break;
        }
        pos = end;
    }
    if times.is_empty() {
        return Err("MKV Cues contained zero CuePoints".to_string());
    }
    Ok(times)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_box(fourcc: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(8 + payload.len());
        out.extend_from_slice(&((8 + payload.len()) as u32).to_be_bytes());
        out.extend_from_slice(fourcc);
        out.extend_from_slice(payload);
        out
    }

    fn mk_tkhd_v0(track_id: u32) -> Vec<u8> {
        let mut p = vec![0u8; 84];
        p[12..16].copy_from_slice(&track_id.to_be_bytes());
        mk_box(b"tkhd", &p)
    }

    fn mk_mdhd_v0(timescale: u32) -> Vec<u8> {
        let mut p = vec![0u8; 20];
        p[12..16].copy_from_slice(&timescale.to_be_bytes());
        mk_box(b"mdhd", &p)
    }

    fn mk_mdhd_v1(timescale: u32) -> Vec<u8> {
        let mut p = vec![0u8; 32];
        p[0] = 1;
        p[20..24].copy_from_slice(&timescale.to_be_bytes());
        mk_box(b"mdhd", &p)
    }

    fn mk_init(tracks: &[(u32, u32, bool)]) -> Vec<u8> {
        let mut moov_body = Vec::new();
        for &(tid, ts, v1) in tracks {
            let mdhd = if v1 { mk_mdhd_v1(ts) } else { mk_mdhd_v0(ts) };
            let mdia = mk_box(b"mdia", &mdhd);
            let mut trak_body = mk_tkhd_v0(tid);
            trak_body.extend_from_slice(&mdia);
            moov_body.extend_from_slice(&mk_box(b"trak", &trak_body));
        }
        let mut init = mk_box(b"ftyp", b"isom\0\0\x02\0isom");
        init.extend_from_slice(&mk_box(b"free", &[0u8; 8]));
        init.extend_from_slice(&mk_box(b"moov", &moov_body));
        init
    }

    fn mk_traf(track_id: u32, tfdt_v1: bool, base_time: u64) -> Vec<u8> {
        let mut tfhd_p = vec![0u8; 8];
        tfhd_p[4..8].copy_from_slice(&track_id.to_be_bytes());
        let mut tfdt_p = if tfdt_v1 {
            let mut v = vec![0u8; 12];
            v[0] = 1;
            v[4..12].copy_from_slice(&base_time.to_be_bytes());
            v
        } else {
            let mut v = vec![0u8; 8];
            v[4..8].copy_from_slice(&(base_time as u32).to_be_bytes());
            v
        };
        let mut body = mk_box(b"tfhd", &tfhd_p);
        body.extend_from_slice(&mk_box(b"tfdt", &tfdt_p));
        tfdt_p.clear();
        mk_box(b"traf", &body)
    }

    fn mk_segment(trafs: Vec<Vec<u8>>, include_styp: bool) -> Vec<u8> {
        let mut moof_body = Vec::new();
        for t in trafs {
            moof_body.extend_from_slice(&t);
        }
        let mut seg = Vec::new();
        if include_styp {
            seg.extend_from_slice(&mk_box(b"styp", b"msdh\0\0\0\0"));
            seg.extend_from_slice(&mk_box(b"sidx", &[0u8; 16]));
        }
        seg.extend_from_slice(&mk_box(b"moof", &moof_body));
        seg.extend_from_slice(&mk_box(b"mdat", &[1, 2, 3, 4, 5, 6, 7, 8]));
        seg
    }

    #[test]
    fn splitter_handles_partial_reads_styp_sidx_free_and_mfra() {
        let init = mk_init(&[(1, 24_000, false), (2, 48_000, true)]);
        let seg1 = mk_segment(vec![mk_traf(1, false, 0), mk_traf(2, true, 0)], true);
        let seg2 = mk_segment(
            vec![mk_traf(1, false, 72_000), mk_traf(2, true, 144_000)],
            false,
        );
        let mfra = mk_box(b"mfra", &[0u8; 12]);

        let mut stream = Vec::new();
        stream.extend_from_slice(&init);
        stream.extend_from_slice(&seg1);
        stream.extend_from_slice(&seg2);
        stream.extend_from_slice(&mfra);

        let mut splitter = Fmp4StreamSplitter::new();
        let mut got = Vec::new();
        // Feed in awkward 17-byte slices
        for chunk in stream.chunks(17) {
            got.extend(splitter.push(chunk).unwrap());
        }
        assert_eq!(got.len(), 3);
        assert!(matches!(got[0], Fmp4Chunk::Init(ref b) if b == &init));
        assert!(matches!(got[1], Fmp4Chunk::Segment(ref b) if b == &seg1));
        assert!(matches!(got[2], Fmp4Chunk::Segment(ref b) if b == &seg2));
    }

    #[test]
    fn splitter_handles_64bit_largesize_and_rejects_oversized_box() {
        let mut huge_hdr = vec![0u8; 16];
        huge_hdr[0..4].copy_from_slice(&1u32.to_be_bytes());
        huge_hdr[4..8].copy_from_slice(b"mdat");
        huge_hdr[8..16].copy_from_slice(&((MAX_MEDIA_SEGMENT_BYTES as u64) + 1).to_be_bytes());
        assert!(parse_box_header(&huge_hdr).is_err());

        let mut valid_64 = vec![0u8; 24];
        valid_64[0..4].copy_from_slice(&1u32.to_be_bytes());
        valid_64[4..8].copy_from_slice(b"free");
        valid_64[8..16].copy_from_slice(&24u64.to_be_bytes());
        let hdr = parse_box_header(&valid_64).unwrap().unwrap();
        assert_eq!(hdr.total_size, 24);
        assert_eq!(hdr.header_len, 16);
    }

    #[test]
    fn shift_moof_tfdt_updates_dual_traf_with_distinct_timescales_and_preserves_size() {
        let init = mk_init(&[(1, 24_000, false), (2, 48_000, true)]);
        let timescales = parse_init_track_timescales(&init).unwrap();
        assert_eq!(timescales, vec![(1, 24_000), (2, 48_000)]);

        let mut seg = mk_segment(vec![mk_traf(1, false, 1200), mk_traf(2, true, 2400)], true);
        let orig_len = seg.len();
        let pts = shift_moof_tfdt_in_place(&mut seg, &timescales, 2700.0)
            .unwrap()
            .unwrap();
        assert_eq!(seg.len(), orig_len);
        assert!((pts - 2700.05).abs() < 0.001);

        // Shift by 0.0 again and verify exact preserved values in both tracks
        let _ = shift_moof_tfdt_in_place(&mut seg, &timescales, 0.0).unwrap();
        let expected_v = 1200u32 + 2700u32 * 24_000u32;
        let expected_a = 2400u64 + 2700u64 * 48_000u64;
        assert!(seg.windows(4).any(|w| w == expected_v.to_be_bytes()));
        assert!(seg.windows(8).any(|w| w == expected_a.to_be_bytes()));
    }

    #[test]
    fn shift_moof_tfdt_works_for_single_track_silent_video() {
        let init = mk_init(&[(1, 24_000, false)]);
        let ts = parse_init_track_timescales(&init).unwrap();
        assert_eq!(ts, vec![(1, 24_000)]);
        let mut seg = mk_segment(vec![mk_traf(1, false, 0)], false);
        let pts = shift_moof_tfdt_in_place(&mut seg, &ts, 30.0)
            .unwrap()
            .unwrap();
        assert!((pts - 30.0).abs() < 0.0001);
    }

    #[test]
    fn parse_moof_first_tfdt_secs_reads_shifted_timestamp_without_mutation() {
        let init = mk_init(&[(1, 24_000, false), (2, 48_000, true)]);
        let ts = parse_init_track_timescales(&init).unwrap();
        let mut seg = mk_segment(vec![mk_traf(1, false, 1200), mk_traf(2, true, 2400)], true);
        let orig = parse_moof_first_tfdt_secs(&seg, &ts).unwrap();
        assert!((orig - 0.05).abs() < 1e-6);
        let shifted_pts = shift_moof_tfdt_in_place(&mut seg, &ts, 712.0)
            .unwrap()
            .unwrap();
        let parsed = parse_moof_first_tfdt_secs(&seg, &ts).unwrap();
        assert!((parsed - shifted_pts).abs() < 1e-6);
        assert!((parsed - 712.05).abs() < 0.001);
    }

    #[test]
    fn transcode_grid_eliminates_23976_drift_and_aligns_seeks() {
        let g = compute_transcode_grid(24_000, 1_001);
        assert_eq!(g.fps_num, 24_000);
        assert_eq!(g.fps_den, 1_001);
        assert_eq!(g.gop_frames, 72);
        assert!((g.seg_duration_secs - 3.003).abs() < 1e-6);
        assert_eq!(g.target_duration_int(), 4);

        let (idx, aligned) = align_seek_to_grid(2701.4, g.seg_duration_secs);
        assert_eq!(idx, 899);
        assert!((aligned - 2699.697).abs() < 1e-3);

        let clamped = compute_transcode_grid(60, 1);
        assert_eq!(clamped.fps_num, 30);
        assert_eq!(clamped.gop_frames, 90);
        assert!((clamped.seg_duration_secs - 3.0).abs() < 1e-6);
        assert_eq!(clamped.target_duration_int(), 3);

        assert!((safe_mpv_epoch_start_secs(2699.697, 2699.697) - 2699.717).abs() < 1e-6);
    }

    #[test]
    fn parses_synthetic_mp4_stss_and_stts_keyframes() {
        let mut hdlr = vec![0u8; 24];
        hdlr[8..12].copy_from_slice(b"vide");
        let mut mdhd = vec![0u8; 20];
        mdhd[12..16].copy_from_slice(&24_000u32.to_be_bytes());
        // 100 samples of duration 1000 ticks (1/24s each)
        let mut stts = vec![0u8; 16];
        stts[4..8].copy_from_slice(&1u32.to_be_bytes());
        stts[8..12].copy_from_slice(&100u32.to_be_bytes());
        stts[12..16].copy_from_slice(&1000u32.to_be_bytes());
        // Keyframes at samples 1, 25, 49, 73
        let mut stss = vec![0u8; 8 + 16];
        stss[4..8].copy_from_slice(&4u32.to_be_bytes());
        for (i, s) in [1u32, 25, 49, 73].iter().enumerate() {
            stss[8 + i * 4..12 + i * 4].copy_from_slice(&s.to_be_bytes());
        }
        let mut stbl_body = mk_box(b"stts", &stts);
        stbl_body.extend_from_slice(&mk_box(b"stss", &stss));
        let minf = mk_box(b"minf", &mk_box(b"stbl", &stbl_body));
        let mut mdia_body = mk_box(b"hdlr", &hdlr);
        mdia_body.extend_from_slice(&mk_box(b"mdhd", &mdhd));
        mdia_body.extend_from_slice(&minf);
        let moov = mk_box(b"trak", &mk_box(b"mdia", &mdia_body));

        let kfs = parse_mp4_moov_keyframes(&moov).unwrap();
        assert_eq!(kfs.len(), 4);
        assert!((kfs[0] - 0.0).abs() < 1e-6);
        assert!((kfs[1] - 1.0).abs() < 1e-6);
        assert!((kfs[2] - 2.0).abs() < 1e-6);
        assert!((kfs[3] - 3.0).abs() < 1e-6);
    }

    #[test]
    fn parses_synthetic_mkv_cues_payload() {
        // Build two CuePoint (0xBB) elements with CueTime (0xB3): 0 and 3000 ms
        let mut cues = Vec::new();
        for ms in [0u16, 3000u16] {
            let mut cp = Vec::new();
            cp.push(0xB3); // CueTime ID
            cp.push(0x82); // size 2
            cp.extend_from_slice(&ms.to_be_bytes());
            cues.push(0xBB); // CuePoint ID
            cues.push(0x80 | cp.len() as u8);
            cues.extend_from_slice(&cp);
        }
        let times = parse_cues_payload(&cues, 1_000_000).unwrap();
        assert_eq!(times, vec![0.0, 3.0]);
    }

    fn ebml_vint_size(n: usize) -> Vec<u8> {
        if n < 0x7F {
            vec![0x80 | n as u8]
        } else if n < 0x3FFF {
            vec![0x40 | ((n >> 8) as u8), (n & 0xFF) as u8]
        } else {
            let v = n as u32;
            vec![
                0x10 | ((v >> 24) as u8),
                ((v >> 16) & 0xFF) as u8,
                ((v >> 8) & 0xFF) as u8,
                (v & 0xFF) as u8,
            ]
        }
    }

    fn mk_cues_element(times_ms: &[u16]) -> Vec<u8> {
        let mut payload = Vec::new();
        for &ms in times_ms {
            let mut cp = Vec::new();
            cp.push(0xB3);
            cp.push(0x82);
            cp.extend_from_slice(&ms.to_be_bytes());
            payload.push(0xBB);
            payload.push(0x80 | cp.len() as u8);
            payload.extend_from_slice(&cp);
        }
        let mut out = MKV_CUES_ID_BYTES.to_vec();
        out.extend_from_slice(&ebml_vint_size(payload.len()));
        out.extend_from_slice(&payload);
        out
    }

    fn mk_minimal_mkv(seek_head_cues_pos: Option<u64>, body: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        // EBML header (minimal valid ID + size 0x81 + DocType/pad byte)
        out.extend_from_slice(&[0x1A, 0x45, 0xDF, 0xA3, 0x81, 0x00]);
        // Segment header with unknown size
        out.extend_from_slice(&[
            0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
        ]);
        if let Some(pos) = seek_head_cues_pos {
            let pos_bytes = pos.to_be_bytes();
            let mut entry = Vec::new();
            entry.extend_from_slice(&[0x53, 0xAB, 0x84, 0x1C, 0x53, 0xBB, 0x6B]);
            entry.extend_from_slice(&[0x53, 0xAC, 0x88]);
            entry.extend_from_slice(&pos_bytes);
            let mut sh = vec![0x4D, 0xBB];
            sh.push(0x80 | entry.len() as u8);
            sh.extend_from_slice(&entry);
            out.extend_from_slice(&[0x11, 0x4D, 0x9B, 0x74]);
            out.push(0x80 | sh.len() as u8);
            out.extend_from_slice(&sh);
        }
        out.extend_from_slice(body);
        out
    }

    fn write_temp_mkv(tag: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "epilod_o8a_{}_{}_{}.mkv",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn mkv_cues_tail_scan_early_eof_beyond_256k_and_malformed_guards() {
        // 1. Early Cues inside SeekHead fast path.
        let early_cues = mk_cues_element(&[0, 2000, 5000]);
        let seek_head_len = 4 + 1 + 2 + 1 + 7 + 11; // exact SeekHead element size (26 bytes)
        let early_bytes = mk_minimal_mkv(Some(seek_head_len as u64), &early_cues);
        let p_early = write_temp_mkv("early", &early_bytes);
        assert_eq!(
            extract_mkv_cues_times(&p_early).unwrap(),
            vec![0.0, 2.0, 5.0]
        );
        let _ = std::fs::remove_file(&p_early);

        // 2. Cues near EOF without SeekHead entry, strictly beyond the 256 KiB head window.
        let mut big_body = vec![0xAAu8; 320 * 1024];
        // Insert a misleading Cues ID signature followed by garbage inside media payload.
        big_body[100..108].copy_from_slice(&[0x1C, 0x53, 0xBB, 0x6B, 0x84, 0xDE, 0xAD, 0xBE]);
        // Append another misleading Cues ID claiming an oversized length (> file_len).
        big_body[200..209].copy_from_slice(&[0x1C, 0x53, 0xBB, 0x6B, 0x1F, 0xFF, 0xFF, 0xFF, 0xFF]);
        let eof_cues = mk_cues_element(&[0, 3000, 6500]);
        big_body.extend_from_slice(&eof_cues);
        let eof_bytes = mk_minimal_mkv(None, &big_body);
        assert!(eof_bytes.len() > 256 * 1024);
        let p_eof = write_temp_mkv("eof", &eof_bytes);
        assert_eq!(extract_mkv_cues_times(&p_eof).unwrap(), vec![0.0, 3.0, 6.5]);
        let _ = std::fs::remove_file(&p_eof);

        // 3. Missing Cues cleanly returns Err.
        let missing_bytes = mk_minimal_mkv(None, &vec![0x55u8; 4096]);
        let p_missing = write_temp_mkv("missing", &missing_bytes);
        assert!(extract_mkv_cues_times(&p_missing).is_err());
        let _ = std::fs::remove_file(&p_missing);

        // 4. Truncated Cues element declaration cleanly returns Err.
        let mut trunc = mk_cues_element(&[0, 3000]);
        trunc.truncate(trunc.len() - 3);
        let trunc_bytes = mk_minimal_mkv(None, &trunc);
        let p_trunc = write_temp_mkv("trunc", &trunc_bytes);
        assert!(extract_mkv_cues_times(&p_trunc).is_err());
        let _ = std::fs::remove_file(&p_trunc);

        // 5. Oversized Cues element declaration (> MAX_KEYFRAME_INDEX_READ_BYTES) cleanly returns Err.
        let oversized_bytes = mk_minimal_mkv(
            None,
            &[0x1C, 0x53, 0xBB, 0x6B, 0x0F, 0xFF, 0xFF, 0xFF, 0xFF],
        );
        let p_over = write_temp_mkv("over", &oversized_bytes);
        assert!(extract_mkv_cues_times(&p_over).is_err());
        let _ = std::fs::remove_file(&p_over);

        // 6. Malformed header / non-EBML bytes cleanly return Err.
        let p_bad = write_temp_mkv("bad", b"not an mkv file");
        assert!(extract_mkv_cues_times(&p_bad).is_err());
        let _ = std::fs::remove_file(&p_bad);
    }
}
