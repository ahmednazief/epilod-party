//! Zero-enrollment primary-speaker isolation ("Krisp-style") using
//! 3D-Speaker CAM++ (`Apache-2.0`) embedded via `.epcw` and ONNX Runtime.
//!
//! Operates on 16 kHz mono side-chain speech frames to extract 192-D speaker
//! embeddings without altering the 48 kHz voice stream. Automatically locks onto
//! the close-up primary speaker in the session and gates out competing speakers.

use std::f32::consts::PI;
use std::sync::{Arc, OnceLock};

use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::TensorRef;
use realfft::num_complex::Complex32;
use realfft::{RealFftPlanner, RealToComplex};

use crate::dpdfnet_onnx::{shared_ort_environment, unpack_epcw};

pub const SPEAKER_SAMPLE_RATE: usize = 16_000;
pub const SPEAKER_EMBEDDING_DIM: usize = 192;

const FBANK_NUM_BINS: usize = 80;
const FBANK_WIN_LEN: usize = 400; // 25 ms @ 16 kHz
const FBANK_HOP_LEN: usize = 160; // 10 ms @ 16 kHz
const FBANK_N_FFT: usize = 512;
const FBANK_SPEC_BINS: usize = FBANK_N_FFT / 2 + 1;
const FBANK_LOW_HZ: f32 = 20.0;
const FBANK_HIGH_HZ: f32 = 7600.0;

static CAMPPLUS_EPCW: &[u8] = include_bytes!("../weights/campplus_sv_16k.epcw");
static CAMPPLUS_ONNX_CACHE: OnceLock<Result<Vec<u8>, String>> = OnceLock::new();

fn campplus_onnx_bytes() -> Result<&'static [u8], String> {
    CAMPPLUS_ONNX_CACHE
        .get_or_init(|| unpack_epcw(CAMPPLUS_EPCW, "campplus_sv_16k"))
        .as_deref()
        .map_err(|e| e.clone())
}

#[inline]
fn hz_to_mel(hz: f32) -> f32 {
    1127.0 * (1.0 + hz / 700.0).ln()
}

#[inline]
fn mel_to_hz(mel: f32) -> f32 {
    700.0 * ((mel / 1127.0).exp() - 1.0)
}

/// Computes cosine similarity between two L2-normalized 192-D embeddings.
#[inline]
pub fn speaker_cosine_similarity(
    a: &[f32; SPEAKER_EMBEDDING_DIM],
    b: &[f32; SPEAKER_EMBEDDING_DIM],
) -> f32 {
    let mut dot = 0.0f32;
    for i in 0..SPEAKER_EMBEDDING_DIM {
        dot += a[i] * b[i];
    }
    dot.clamp(-1.0, 1.0)
}

fn l2_normalize(v: &mut [f32; SPEAKER_EMBEDDING_DIM]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-8 && norm.is_finite() {
        let inv = 1.0 / norm;
        for x in v.iter_mut() {
            *x *= inv;
        }
    }
}

/// Streaming-friendly Kaldi 80-bin Fbank + CAM++ 192-D speaker embedding extractor.
pub struct CampPlusSpeakerEmbedder {
    session: Session,
    r2c: Arc<dyn RealToComplex<f32>>,
    povey_win: [f32; FBANK_WIN_LEN],
    mel_fb: Vec<[f32; FBANK_SPEC_BINS]>,
    fft_in: Vec<f32>,
    fft_out: Vec<Complex32>,
    fft_scratch: Vec<Complex32>,
}

impl CampPlusSpeakerEmbedder {
    /// Loads the embedded Apache-2.0 `campplus_sv_16k` ONNX model via shared ORT env.
    pub fn new() -> Result<Self, String> {
        let env = shared_ort_environment()?;
        let model_bytes = campplus_onnx_bytes()?;
        let mut builder = Session::builder(&env)
            .map_err(|e| format!("CAM++ Session::builder failed: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("CAM++ opt level failed: {e}"))?
            .with_intra_threads(1)
            .map_err(|e| format!("CAM++ intra_threads failed: {e}"))?
            .with_inter_threads(1)
            .map_err(|e| format!("CAM++ inter_threads failed: {e}"))?;
        let session = builder
            .commit_from_memory(model_bytes)
            .map_err(|e| format!("CAM++ session creation failed: {e}"))?;

        let mut povey_win = [0.0f32; FBANK_WIN_LEN];
        for (i, w) in povey_win.iter_mut().enumerate() {
            let hann = 0.5 - 0.5 * (2.0 * PI * i as f32 / (FBANK_WIN_LEN - 1) as f32).cos();
            *w = hann.max(0.0).powf(0.85);
        }

        let m_lo = hz_to_mel(FBANK_LOW_HZ);
        let m_hi = hz_to_mel(FBANK_HIGH_HZ);
        let mut hz_pts = [0.0f32; FBANK_NUM_BINS + 2];
        for (i, pt) in hz_pts.iter_mut().enumerate() {
            let m = m_lo + (m_hi - m_lo) * (i as f32) / ((FBANK_NUM_BINS + 1) as f32);
            *pt = mel_to_hz(m);
        }

        let nyquist = (SPEAKER_SAMPLE_RATE as f32) * 0.5;
        let mut mel_fb = vec![[0.0f32; FBANK_SPEC_BINS]; FBANK_NUM_BINS];
        for (m, row) in mel_fb.iter_mut().enumerate() {
            let left = hz_pts[m];
            let center = hz_pts[m + 1];
            let right = hz_pts[m + 2];
            let denom_l = (center - left).max(1e-6);
            let denom_r = (right - center).max(1e-6);
            for (b, weight) in row.iter_mut().enumerate() {
                let freq = nyquist * (b as f32) / ((FBANK_SPEC_BINS - 1) as f32);
                let up = (freq - left) / denom_l;
                let down = (right - freq) / denom_r;
                *weight = up.min(down).max(0.0);
            }
        }

        let mut planner = RealFftPlanner::<f32>::new();
        let r2c = planner.plan_fft_forward(FBANK_N_FFT);
        let fft_in = r2c.make_input_vec();
        let fft_out = r2c.make_output_vec();
        let fft_scratch = r2c.make_scratch_vec();

        Ok(Self {
            session,
            r2c,
            povey_win,
            mel_fb,
            fft_in,
            fft_out,
            fft_scratch,
        })
    }

    /// Extracts an L2-normalized 192-D speaker embedding from 16 kHz mono audio (`>= 400` samples).
    pub fn extract_embedding_16k(
        &mut self,
        samples: &[f32],
    ) -> Result<[f32; SPEAKER_EMBEDDING_DIM], String> {
        if samples.len() < FBANK_WIN_LEN {
            return Err("Need at least 25 ms (400 samples @ 16 kHz) for embedding".to_string());
        }
        let num_frames = 1 + (samples.len() - FBANK_WIN_LEN) / FBANK_HOP_LEN;
        let mut feats = vec![0.0f32; num_frames * FBANK_NUM_BINS];
        let mut mean = [0.0f32; FBANK_NUM_BINS];
        let mut seg = [0.0f32; FBANK_WIN_LEN];

        for t in 0..num_frames {
            let start = t * FBANK_HOP_LEN;
            let frame = &samples[start..start + FBANK_WIN_LEN];
            let dc = frame.iter().copied().sum::<f32>() / (FBANK_WIN_LEN as f32);
            for i in 0..FBANK_WIN_LEN {
                seg[i] = frame[i] - dc;
            }
            self.fft_in.fill(0.0);
            self.fft_in[0] = (seg[0] * 0.03) * self.povey_win[0];
            for i in 1..FBANK_WIN_LEN {
                let pre = seg[i] - 0.97 * seg[i - 1];
                self.fft_in[i] = pre * self.povey_win[i];
            }
            self.r2c
                .process_with_scratch(&mut self.fft_in, &mut self.fft_out, &mut self.fft_scratch)
                .map_err(|e| format!("CAM++ FFT failed: {e}"))?;

            let row_off = t * FBANK_NUM_BINS;
            for (m, fb_row) in self.mel_fb.iter().enumerate() {
                let mut e = 0.0f32;
                for (b, c) in self.fft_out.iter().enumerate() {
                    let p = c.re * c.re + c.im * c.im;
                    e += fb_row[b] * p;
                }
                let log_e = e.max(1e-6).ln();
                feats[row_off + m] = log_e;
                mean[m] += log_e;
            }
        }

        let inv_t = 1.0 / (num_frames as f32);
        for m in &mut mean {
            *m *= inv_t;
        }
        for t in 0..num_frames {
            let row_off = t * FBANK_NUM_BINS;
            for m in 0..FBANK_NUM_BINS {
                feats[row_off + m] -= mean[m];
            }
        }

        let input_tensor =
            TensorRef::from_array_view(([1usize, num_frames, FBANK_NUM_BINS], feats.as_slice()))
                .map_err(|e| format!("CAM++ input tensor failed: {e}"))?;
        let outputs = self
            .session
            .run(ort::inputs!["x" => input_tensor])
            .map_err(|e| format!("CAM++ inference failed: {e}"))?;
        let (_shape, out_slice) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("CAM++ output extract failed: {e}"))?;
        if out_slice.len() < SPEAKER_EMBEDDING_DIM {
            return Err(format!("CAM++ output dim mismatch: {}", out_slice.len()));
        }
        let mut emb = [0.0f32; SPEAKER_EMBEDDING_DIM];
        emb.copy_from_slice(&out_slice[..SPEAKER_EMBEDDING_DIM]);
        l2_normalize(&mut emb);
        Ok(emb)
    }
}

/// Zero-enrollment primary-speaker state machine.
/// Locks onto the closest/loudest primary speaker automatically and gates out
/// competing background speakers in noisy rooms.
#[derive(Debug, Clone)]
pub struct PrimarySpeakerLock {
    primary: Option<[f32; SPEAKER_EMBEDDING_DIM]>,
    primary_ref_db: f32,
    best_candidate: Option<([f32; SPEAKER_EMBEDDING_DIM], f32)>,
    candidate_count: u8,
    allowed: bool,
    last_similarity: f32,
}

impl Default for PrimarySpeakerLock {
    fn default() -> Self {
        Self::new()
    }
}

impl PrimarySpeakerLock {
    pub const LOCK_MATCH_MIN: f32 = 0.44;
    pub const LOCK_ADAPT_MIN: f32 = 0.56;
    pub const REJECT_MAX: f32 = 0.35;

    pub fn new() -> Self {
        Self {
            primary: None,
            primary_ref_db: -40.0,
            best_candidate: None,
            candidate_count: 0,
            allowed: true,
            last_similarity: 1.0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    #[inline]
    pub fn is_allowed(&self) -> bool {
        self.allowed
    }

    #[inline]
    pub fn is_locked(&self) -> bool {
        self.primary.is_some()
    }

    #[inline]
    pub fn last_similarity(&self) -> f32 {
        self.last_similarity
    }

    /// Updates lock state with a newly extracted embedding, its average frame dBFS, and speech prob.
    /// Returns whether speech from this window should be allowed through.
    pub fn update(
        &mut self,
        emb: &[f32; SPEAKER_EMBEDDING_DIM],
        avg_db: f32,
        avg_speech_prob: f32,
    ) -> bool {
        if let Some(ref mut pri) = self.primary {
            let sim = speaker_cosine_similarity(pri, emb);
            self.last_similarity = sim;
            if sim >= Self::LOCK_MATCH_MIN {
                self.allowed = true;
                if sim >= Self::LOCK_ADAPT_MIN && avg_db >= self.primary_ref_db - 6.0 {
                    for i in 0..SPEAKER_EMBEDDING_DIM {
                        pri[i] = pri[i] * 0.90 + emb[i] * 0.10;
                    }
                    l2_normalize(pri);
                    self.primary_ref_db = self.primary_ref_db * 0.90 + avg_db * 0.10;
                }
            } else if sim <= Self::REJECT_MAX {
                self.allowed = false;
            }
            return self.allowed;
        }

        // Enrollment-free auto-lock: lock immediately on strong close-up speech,
        // or pick the loudest candidate after 3 voiced windows.
        if avg_db >= -36.0 && avg_speech_prob >= 0.65 {
            self.primary = Some(*emb);
            self.primary_ref_db = avg_db;
            self.allowed = true;
            self.last_similarity = 1.0;
            return true;
        }

        let replace = self
            .best_candidate
            .as_ref()
            .is_none_or(|(_, best_db)| avg_db > *best_db);
        if replace {
            self.best_candidate = Some((*emb, avg_db));
        }
        self.candidate_count = self.candidate_count.saturating_add(1);
        if self.candidate_count >= 3 {
            if let Some((best_emb, best_db)) = self.best_candidate.take() {
                self.primary = Some(best_emb);
                self.primary_ref_db = best_db;
            }
        }
        self.allowed = true;
        true
    }
}

/// Downsamples a 48 kHz 10 ms frame (`480` samples) 3:1 to 16 kHz (`160` samples).
#[inline]
pub fn downsample_48k_to_16k(frame_48k: &[f32; 480], out_16k: &mut [f32; 160]) {
    for (i, dst) in out_16k.iter_mut().enumerate() {
        let base = i * 3;
        *dst = (frame_48k[base] + frame_48k[base + 1] + frame_48k[base + 2]) * (1.0 / 3.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn campplus_loads_and_extracts_unit_embedding() {
        let mut embedder = CampPlusSpeakerEmbedder::new().expect("load campplus_sv_16k.epcw");
        let mut pcm = vec![0.0f32; 8000];
        for (i, s) in pcm.iter_mut().enumerate() {
            let t = i as f32 / 16_000.0;
            *s = 0.2 * (2.0 * PI * 180.0 * t).sin() + 0.1 * (2.0 * PI * 540.0 * t).sin();
        }
        let emb = embedder.extract_embedding_16k(&pcm).expect("extract emb");
        let norm_sq: f32 = emb.iter().map(|x| x * x).sum();
        assert!(
            (norm_sq - 1.0).abs() < 1e-3,
            "expected unit norm, got {norm_sq}"
        );
    }

    #[test]
    fn primary_speaker_lock_distinguishes_and_rejects_other_speaker() {
        let mut lock = PrimarySpeakerLock::new();
        let mut primary = [0.0f32; SPEAKER_EMBEDDING_DIM];
        primary[0] = 1.0;
        let mut other = [0.0f32; SPEAKER_EMBEDDING_DIM];
        other[1] = 1.0;

        assert!(lock.update(&primary, -26.0, 0.85));
        assert!(lock.is_locked());
        assert!(lock.update(&primary, -28.0, 0.8));
        assert!(!lock.update(&other, -28.0, 0.85));
        assert!(lock.update(&primary, -27.0, 0.85));
    }
}
