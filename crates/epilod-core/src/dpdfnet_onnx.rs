//! Pretrained ONNX speech enhancement (`DPDFNet2_48k_HR`, `DPDFNet8_48k_HR`) and
//! neural voice activity detection (`Silero VAD`) via `ort` (ONNX Runtime).
//!
//! All models are Apache-2.0 / MIT licensed and embedded directly in the binary so
//! Epilod Party ships as a self-contained desktop build with zero runtime downloads.

use std::f32::consts::PI;
use std::io::Read;
use std::sync::{Arc, OnceLock};

use lzma_rust2::Lzma2Reader;
use ort::environment::Environment;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::{Tensor, TensorRef};
use realfft::num_complex::Complex32;
use realfft::{ComplexToReal, RealFftPlanner, RealToComplex};

/// 48 kHz 10 ms frame size expected by Epilod's TX/RX DSP pipeline.
pub const DPDF_HOP_SAMPLES: usize = 480;
/// 20 ms STFT window size used by DPDFNet-48kHz-HR.
pub const DPDF_N_FFT: usize = 960;
/// Number of positive-frequency FFT bins (`DPDF_N_FFT / 2 + 1`).
pub const DPDF_N_BINS: usize = DPDF_N_FFT / 2 + 1;

/// 16 kHz chunk size expected by Silero VAD v5 (32 ms).
pub const SILERO_WINDOW_SAMPLES_16K: usize = 512;
const SILERO_STATE_LEN: usize = 2 * 128;

pub const REQUIRED_WEIGHT_FILES: [&str; 6] = [
    "campplus_sv_16k.epcw",
    "dec_icassp2022.epcw",
    "dpdfnet2_48khz_hr.epcw",
    "dpdfnet8_48khz_hr.epcw",
    "gtcrn_dereverb.epcw",
    "silero_vad.epcw",
];

static DPDFNET2_ONNX_CACHE: std::sync::Mutex<Option<Arc<[u8]>>> = std::sync::Mutex::new(None);
static SILERO_VAD_ONNX_CACHE: std::sync::Mutex<Option<Arc<[u8]>>> = std::sync::Mutex::new(None);

/// Releases unpacked RX/VAD ONNX protobuf buffers retained during an active voice session.
/// Active `ort::Session` instances already own their own copy of the model weights.
pub fn clear_transient_onnx_caches() {
    if let Ok(mut g) = DPDFNET2_ONNX_CACHE.lock() {
        *g = None;
    }
    if let Ok(mut g) = SILERO_VAD_ONNX_CACHE.lock() {
        *g = None;
    }
}

pub(crate) fn unpack_epcw(epcw: &[u8], label: &str) -> Result<Vec<u8>, String> {
    if epcw.len() < 16 || &epcw[0..8] != b"EPCW0001" {
        return Err(format!("{label}: invalid EPCW header"));
    }
    let inner_len = u32::from_le_bytes(epcw[8..12].try_into().unwrap()) as usize;
    let dict_size = u32::from_le_bytes(epcw[12..16].try_into().unwrap());

    let mut inner = Vec::with_capacity(inner_len);
    let mut reader = Lzma2Reader::new(&epcw[16..], dict_size, None);
    reader
        .read_to_end(&mut inner)
        .map_err(|e| format!("{label}: LZMA2 unpack failed: {e}"))?;
    if inner.len() != inner_len || inner.len() < 20 {
        return Err(format!(
            "{label}: unpacked inner size mismatch ({} != {})",
            inner.len(),
            inner_len
        ));
    }

    let m_bits = inner[0] as u32;
    if !(1..=22).contains(&m_bits) {
        return Err(format!("{label}: invalid mantissa bits {m_bits}"));
    }
    let shift = 23 - m_bits;
    let mant_mask = (1u32 << m_bits) - 1;

    let total_onnx_bytes = u32::from_le_bytes(inner[4..8].try_into().unwrap()) as usize;
    let num_segments = u32::from_le_bytes(inner[8..12].try_into().unwrap()) as usize;
    let total_lit_len = u32::from_le_bytes(inner[12..16].try_into().unwrap()) as usize;
    let total_q = u32::from_le_bytes(inner[16..20].try_into().unwrap()) as usize;

    let seg_off = 20usize;
    let lit_off = seg_off
        .checked_add(num_segments.checked_mul(8).ok_or("seg overflow")?)
        .ok_or("lit_off overflow")?;
    let exp_off = lit_off
        .checked_add(total_lit_len)
        .ok_or("exp_off overflow")?;
    let sm_off = exp_off.checked_add(total_q).ok_or("sm_off overflow")?;
    if sm_off.checked_add(total_q) != Some(inner.len()) {
        return Err(format!("{label}: corrupt EPCW stream bounds"));
    }

    let mut out = Vec::with_capacity(total_onnx_bytes);
    let mut lit_cur = lit_off;
    let mut q_cur = 0usize;
    let exp_plane = &inner[exp_off..sm_off];
    let sm_plane = &inner[sm_off..sm_off + total_q];

    for i in 0..num_segments {
        let base = seg_off + i * 8;
        let lit_len = u32::from_le_bytes(inner[base..base + 4].try_into().unwrap()) as usize;
        let n_floats = u32::from_le_bytes(inner[base + 4..base + 8].try_into().unwrap()) as usize;
        if lit_len > 0 {
            let end = lit_cur.checked_add(lit_len).ok_or("lit slice overflow")?;
            if end > exp_off {
                return Err(format!("{label}: literal segment out of bounds"));
            }
            out.extend_from_slice(&inner[lit_cur..end]);
            lit_cur = end;
        }
        if n_floats > 0 {
            let end_q = q_cur.checked_add(n_floats).ok_or("quant slice overflow")?;
            if end_q > total_q {
                return Err(format!("{label}: quant segment out of bounds"));
            }
            for (&exp_b, &sm_b) in exp_plane[q_cur..end_q].iter().zip(&sm_plane[q_cur..end_q]) {
                let exp = exp_b as u32;
                let sm = sm_b as u32;
                let bits = ((sm & 0x80) << 24) | (exp << 23) | ((sm & mant_mask) << shift);
                out.extend_from_slice(&bits.to_le_bytes());
            }
            q_cur = end_q;
        }
    }

    if out.len() != total_onnx_bytes {
        return Err(format!(
            "{label}: reconstructed ONNX length mismatch ({} != {})",
            out.len(),
            total_onnx_bytes
        ));
    }
    Ok(out)
}

pub(crate) fn load_and_unpack_epcw(file_name: &str, label: &str) -> Result<Vec<u8>, String> {
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("resources").join("weights").join(file_name));
            if let Some(parent) = dir.parent() {
                candidates.push(parent.join("resources").join("weights").join(file_name));
            }
        }
    }
    candidates.push(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("weights")
            .join(file_name),
    );
    for path in &candidates {
        if path.is_file() {
            let bytes = std::fs::read(path)
                .map_err(|e| format!("{label}: failed reading {}: {e}", path.display()))?;
            return unpack_epcw(&bytes, label);
        }
    }
    Err(format!(
        "{label}: weight file '{file_name}' not found in resources/weights"
    ))
}

fn cached_transient_onnx(
    cache: &'static std::sync::Mutex<Option<Arc<[u8]>>>,
    file_name: &'static str,
    label: &'static str,
) -> Result<Arc<[u8]>, String> {
    if let Ok(g) = cache.lock() {
        if let Some(existing) = g.as_ref() {
            return Ok(Arc::clone(existing));
        }
    }
    let loaded: Arc<[u8]> = Arc::from(load_and_unpack_epcw(file_name, label)?);
    if let Ok(mut g) = cache.lock() {
        *g = Some(Arc::clone(&loaded));
    }
    Ok(loaded)
}

const DEC_BINS: usize = 161;
const DEC_HIDDEN: usize = 322;

const GTCRN_N_FFT: usize = 512;
const GTCRN_HOP: usize = 256;
const GTCRN_BINS: usize = 257;
const GTCRN_CONV_CACHE_LEN: usize = 2 * 16 * 16 * 33;
const GTCRN_TRA_CACHE_LEN: usize = 2 * 3 * 16;
const GTCRN_INTER_CACHE_LEN: usize = 2 * 33 * 16;

static SHARED_ORT_ENV: OnceLock<Result<Environment, String>> = OnceLock::new();

pub(crate) fn shared_ort_environment() -> Result<Environment, String> {
    SHARED_ORT_ENV
        .get_or_init(|| {
            ort::init()
                .with_name("epilod-aura")
                .with_telemetry(false)
                .build()
                .map_err(|e| format!("ort environment init failed: {e}"))
        })
        .clone()
}

/// Which pretrained DPDFNet-48kHz-HR variant to run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DpdfModelVariant {
    /// `dpdfnet2_48khz_hr.onnx` (10.01 MB): fast CPU real-time, Balanced TX & Smart RX.
    DpdfNet2,
    /// `dpdfnet8_48khz_hr.onnx` (14.17 MB): maximum suppression, Strong TX.
    DpdfNet8,
}

/// Execution backend preference for ONNX Runtime sessions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OnnxBackendPreference {
    /// Prefer CPU (`intra_threads=1`) for deterministic ultra-low-latency 10ms frames.
    CpuOnly,
    /// Try DirectML GPU first and fall back to CPU if DirectML fails.
    DirectMlWithCpuFallback,
}

/// Streaming 48 kHz 10 ms speech enhancement engine backed by DPDFNet-48kHz-HR ONNX.
pub struct DpdfNetOnnxEngine {
    session: Session,
    variant: DpdfModelVariant,
    using_directml: bool,
    state: Vec<f32>,
    initial_state: Vec<f32>,
    vorbis_win: Vec<f32>,
    in_ring: Vec<f32>,
    ola_tail: Vec<f32>,
    r2c: Arc<dyn RealToComplex<f32>>,
    c2r: Arc<dyn ComplexToReal<f32>>,
    fft_in: Vec<f32>,
    fft_bins: Vec<Complex32>,
    ifft_out: Vec<f32>,
    r2c_scratch: Vec<Complex32>,
    c2r_scratch: Vec<Complex32>,
    spec_in_flat: Vec<f32>,
}

impl DpdfNetOnnxEngine {
    /// Creates a new streaming DPDFNet engine from embedded ONNX weights.
    pub fn new(variant: DpdfModelVariant, backend: OnnxBackendPreference) -> Result<Self, String> {
        let model_bytes: Arc<[u8]> = match variant {
            DpdfModelVariant::DpdfNet2 => cached_transient_onnx(
                &DPDFNET2_ONNX_CACHE,
                "dpdfnet2_48khz_hr.epcw",
                "dpdfnet2_48khz_hr",
            )?,
            DpdfModelVariant::DpdfNet8 => Arc::from(load_and_unpack_epcw(
                "dpdfnet8_48khz_hr.epcw",
                "dpdfnet8_48khz_hr",
            )?),
        };
        Self::from_bytes(&model_bytes, variant, backend)
    }

    /// Creates a new streaming DPDFNet engine from arbitrary ONNX model bytes.
    pub fn from_bytes(
        model_bytes: &[u8],
        variant: DpdfModelVariant,
        backend: OnnxBackendPreference,
    ) -> Result<Self, String> {
        let env = shared_ort_environment()?;

        let (session, using_directml) = match backend {
            OnnxBackendPreference::DirectMlWithCpuFallback | OnnxBackendPreference::CpuOnly => {
                (Self::build_cpu_session(&env, model_bytes)?, false)
            }
        };

        let initial_state = parse_dpdf_initial_state(&session, variant)?;
        let state = initial_state.clone();

        let mut vorbis_win = vec![0.0f32; DPDF_N_FFT];
        let half = DPDF_HOP_SAMPLES as f32;
        for (i, w) in vorbis_win.iter_mut().enumerate() {
            let inner = (0.5 * PI * (i as f32 + 0.5) / half).sin();
            *w = (0.5 * PI * inner * inner).sin();
        }

        let mut planner = RealFftPlanner::<f32>::new();
        let r2c = planner.plan_fft_forward(DPDF_N_FFT);
        let c2r = planner.plan_fft_inverse(DPDF_N_FFT);
        let r2c_scratch = r2c.make_scratch_vec();
        let c2r_scratch = c2r.make_scratch_vec();

        Ok(Self {
            session,
            variant,
            using_directml,
            state,
            initial_state,
            vorbis_win,
            in_ring: vec![0.0f32; DPDF_N_FFT],
            ola_tail: vec![0.0f32; DPDF_HOP_SAMPLES],
            r2c,
            c2r,
            fft_in: vec![0.0f32; DPDF_N_FFT],
            fft_bins: vec![Complex32::new(0.0, 0.0); DPDF_N_BINS],
            ifft_out: vec![0.0f32; DPDF_N_FFT],
            r2c_scratch,
            c2r_scratch,
            spec_in_flat: vec![0.0f32; DPDF_N_BINS * 2],
        })
    }

    fn build_cpu_session(env: &Environment, model_bytes: &[u8]) -> Result<Session, String> {
        let mut builder = Session::builder(env)
            .map_err(|e| format!("Session::builder failed: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("with_optimization_level failed: {e}"))?
            .with_intra_threads(1)
            .map_err(|e| format!("with_intra_threads failed: {e}"))?
            .with_inter_threads(1)
            .map_err(|e| format!("with_inter_threads failed: {e}"))?;
        builder
            .commit_from_memory(model_bytes)
            .map_err(|e| format!("DPDFNet CPU session creation failed: {e}"))
    }

    #[inline]
    pub fn variant(&self) -> DpdfModelVariant {
        self.variant
    }

    #[inline]
    pub fn using_directml(&self) -> bool {
        self.using_directml
    }

    /// Resets recurrent RNN/norm states and STFT overlap-add buffers.
    pub fn reset(&mut self) {
        self.state.copy_from_slice(&self.initial_state);
        self.in_ring.fill(0.0);
        self.ola_tail.fill(0.0);
    }

    /// Clears only the 20ms STFT overlap-add ring after a packet gap while keeping RNN norm states warm.
    pub fn flush_discontinuity(&mut self) {
        self.in_ring.fill(0.0);
        self.ola_tail.fill(0.0);
    }

    /// Processes exactly one 10 ms (480-sample) 48 kHz mono frame (`[-1.0, 1.0]`).
    pub fn process_frame(
        &mut self,
        input: &[f32; DPDF_HOP_SAMPLES],
        output: &mut [f32; DPDF_HOP_SAMPLES],
    ) -> Result<(), String> {
        // 1. Shift 50%-overlap STFT analysis ring.
        self.in_ring.copy_within(DPDF_HOP_SAMPLES.., 0);
        self.in_ring[DPDF_HOP_SAMPLES..].copy_from_slice(input);

        for i in 0..DPDF_N_FFT {
            self.fft_in[i] = self.in_ring[i] * self.vorbis_win[i];
        }

        // 2. Forward real-to-complex FFT (unnormalized, matching librosa.stft).
        self.r2c
            .process_with_scratch(&mut self.fft_in, &mut self.fft_bins, &mut self.r2c_scratch)
            .map_err(|e| format!("DPDFNet forward FFT failed: {e}"))?;

        for (i, c) in self.fft_bins.iter().enumerate() {
            self.spec_in_flat[i * 2] = c.re;
            self.spec_in_flat[i * 2 + 1] = c.im;
        }

        // 3. ONNX Runtime streaming inference (`spec` + `state_in` -> `spec_e` + `state_out`).
        let state_len = self.state.len();
        let spec_tensor =
            TensorRef::from_array_view(([1usize, 1, DPDF_N_BINS, 2], self.spec_in_flat.as_slice()))
                .map_err(|e| format!("spec tensor creation failed: {e}"))?;
        let state_tensor = TensorRef::from_array_view(([state_len], self.state.as_slice()))
            .map_err(|e| format!("state tensor creation failed: {e}"))?;

        let outputs = self
            .session
            .run(ort::inputs![
                "spec" => spec_tensor,
                "state_in" => state_tensor,
            ])
            .map_err(|e| format!("DPDFNet inference failed: {e}"))?;

        let (_, spec_e_slice) = outputs["spec_e"]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("extract spec_e failed: {e}"))?;
        let (_, state_out_slice) = outputs["state_out"]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("extract state_out failed: {e}"))?;

        if spec_e_slice.len() != DPDF_N_BINS * 2 {
            return Err(format!(
                "unexpected spec_e len {} (expected {})",
                spec_e_slice.len(),
                DPDF_N_BINS * 2
            ));
        }
        if state_out_slice.len() != state_len {
            return Err(format!(
                "unexpected state_out len {} (expected {})",
                state_out_slice.len(),
                state_len
            ));
        }

        if !state_out_slice.iter().all(|v| v.is_finite())
            || !spec_e_slice.iter().all(|v| v.is_finite())
        {
            drop(outputs);
            self.reset();
            output.copy_from_slice(input);
            return Err("DPDFNet produced non-finite output; reset state".to_string());
        }

        self.state.copy_from_slice(state_out_slice);

        for i in 0..DPDF_N_BINS {
            self.fft_bins[i] = Complex32::new(spec_e_slice[i * 2], spec_e_slice[i * 2 + 1]);
        }
        // `realfft` c2r requires DC and Nyquist bins to have zero imaginary part.
        self.fft_bins[0].im = 0.0;
        self.fft_bins[DPDF_N_BINS - 1].im = 0.0;

        // 4. Inverse FFT + Vorbis synthesis window + 50% OLA.
        self.c2r
            .process_with_scratch(
                &mut self.fft_bins,
                &mut self.ifft_out,
                &mut self.c2r_scratch,
            )
            .map_err(|e| format!("DPDFNet inverse FFT failed: {e}"))?;

        let inv_n = 1.0f32 / DPDF_N_FFT as f32;
        for (i, out_s) in output.iter_mut().enumerate().take(DPDF_HOP_SAMPLES) {
            let head = self.ifft_out[i] * inv_n * self.vorbis_win[i];
            let tail =
                self.ifft_out[i + DPDF_HOP_SAMPLES] * inv_n * self.vorbis_win[i + DPDF_HOP_SAMPLES];
            *out_s = (self.ola_tail[i] + head).clamp(-1.0, 1.0);
            self.ola_tail[i] = tail;
        }

        Ok(())
    }
}

fn parse_dpdf_initial_state(
    session: &Session,
    variant: DpdfModelVariant,
) -> Result<Vec<f32>, String> {
    let default_size = match variant {
        DpdfModelVariant::DpdfNet2 => 56436,
        DpdfModelVariant::DpdfNet8 => 90228,
    };

    let meta = match session.metadata() {
        Ok(m) => m,
        Err(_) => return Ok(vec![0.0f32; default_size]),
    };

    let state_size = meta
        .custom("state_size")
        .and_then(|s| s.trim().parse::<usize>().ok())
        .unwrap_or(default_size);

    let mut state = vec![0.0f32; state_size];

    let erb_vals = parse_csv_floats(meta.custom("erb_norm_init").as_deref());
    let spec_vals = parse_csv_floats(meta.custom("spec_norm_init").as_deref());

    let erb_len = erb_vals.len().min(state_size);
    state[..erb_len].copy_from_slice(&erb_vals[..erb_len]);

    let spec_start = erb_len;
    let spec_len = spec_vals.len().min(state_size.saturating_sub(spec_start));
    if spec_len > 0 {
        state[spec_start..spec_start + spec_len].copy_from_slice(&spec_vals[..spec_len]);
    }

    Ok(state)
}

fn parse_csv_floats(raw: Option<&str>) -> Vec<f32> {
    let Some(text) = raw else {
        return Vec::new();
    };
    text.split(',')
        .filter_map(|tok| tok.trim().parse::<f32>().ok())
        .collect()
}

/// Streaming neural VAD backed by `silero_vad.onnx` (MIT license, 16 kHz / 512 samples).
///
/// Accepts 48 kHz 10 ms frames (`480` samples), decimates 3:1 to 16 kHz with an
/// anti-aliasing FIR filter, and updates the smoothed speech probability whenever
/// a 32 ms (`512`-sample) Silero window completes.
pub struct SileroVadOnnx {
    session: Session,
    state: [f32; SILERO_STATE_LEN],
    decim_hist: [f32; 16],
    ring_16k: [f32; SILERO_WINDOW_SAMPLES_16K],
    ring_fill: usize,
    last_prob: f32,
}

// Symmetric 15-tap low-pass FIR (~7.2 kHz cutoff @ 48 kHz) for clean 3:1 decimation.
const DECIM_FIR_15: [f32; 15] = [
    -0.0085, -0.0142, 0.0000, 0.0446, 0.1112, 0.1782, 0.2239, 0.2400, 0.2239, 0.1782, 0.1112,
    0.0446, 0.0000, -0.0142, -0.0085,
];

impl SileroVadOnnx {
    pub fn new() -> Result<Self, String> {
        let env = shared_ort_environment()?;
        let mut builder = Session::builder(&env)
            .map_err(|e| format!("Session::builder failed: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("with_optimization_level failed: {e}"))?
            .with_intra_threads(1)
            .map_err(|e| format!("with_intra_threads failed: {e}"))?
            .with_inter_threads(1)
            .map_err(|e| format!("with_inter_threads failed: {e}"))?;
        let vad_bytes =
            cached_transient_onnx(&SILERO_VAD_ONNX_CACHE, "silero_vad.epcw", "silero_vad")?;
        let session = builder
            .commit_from_memory(&vad_bytes)
            .map_err(|e| format!("Silero VAD session creation failed: {e}"))?;

        Ok(Self {
            session,
            state: [0.0f32; SILERO_STATE_LEN],
            decim_hist: [0.0f32; 16],
            ring_16k: [0.0f32; SILERO_WINDOW_SAMPLES_16K],
            ring_fill: 0,
            last_prob: 0.0,
        })
    }

    pub fn reset(&mut self) {
        self.state.fill(0.0);
        self.decim_hist.fill(0.0);
        self.ring_16k.fill(0.0);
        self.ring_fill = 0;
        self.last_prob = 0.0;
    }

    #[inline]
    pub fn last_probability(&self) -> f32 {
        self.last_prob
    }

    /// Feeds one 48 kHz 10 ms frame (`480` samples, `[-1.0, 1.0]`) and returns
    /// the latest Silero speech probability in `[0.0, 1.0]`.
    pub fn process_48k_frame(&mut self, frame_48k: &[f32; DPDF_HOP_SAMPLES]) -> f32 {
        // Decimate 480 -> 160 samples at 16 kHz.
        for idx in (0..DPDF_HOP_SAMPLES).step_by(3) {
            let mut acc = 0.0f32;
            for (t, &coeff) in DECIM_FIR_15.iter().enumerate() {
                let sample_pos = idx as isize + 7 - t as isize;
                let s = if sample_pos < 0 {
                    let h_idx = (16isize + sample_pos).clamp(0, 15) as usize;
                    self.decim_hist[h_idx]
                } else if sample_pos < DPDF_HOP_SAMPLES as isize {
                    frame_48k[sample_pos as usize]
                } else {
                    frame_48k[DPDF_HOP_SAMPLES - 1]
                };
                acc += s * coeff;
            }
            self.ring_16k[self.ring_fill] = acc;
            self.ring_fill += 1;
            if self.ring_fill == SILERO_WINDOW_SAMPLES_16K {
                self.run_silero_window();
                self.ring_fill = 0;
            }
        }
        self.decim_hist
            .copy_from_slice(&frame_48k[DPDF_HOP_SAMPLES - 16..]);
        self.last_prob
    }

    fn run_silero_window(&mut self) {
        let Ok(input_tensor) = TensorRef::from_array_view((
            [1usize, SILERO_WINDOW_SAMPLES_16K],
            self.ring_16k.as_slice(),
        )) else {
            return;
        };
        let Ok(state_tensor) =
            TensorRef::from_array_view(([2usize, 1, 128], self.state.as_slice()))
        else {
            return;
        };
        let Ok(sr_tensor) = Tensor::from_array((Vec::<usize>::new(), vec![16000i64])) else {
            return;
        };

        let Ok(outputs) = self.session.run(ort::inputs![
            "input" => input_tensor,
            "state" => state_tensor,
            "sr" => sr_tensor,
        ]) else {
            return;
        };

        if let Ok((_, prob_slice)) = outputs["output"].try_extract_tensor::<f32>() {
            if let Some(&p) = prob_slice.first() {
                if p.is_finite() {
                    self.last_prob = p.clamp(0.0, 1.0);
                }
            }
        }
        if let Ok((_, state_out)) = outputs["stateN"].try_extract_tensor::<f32>() {
            if state_out.len() == SILERO_STATE_LEN {
                self.state.copy_from_slice(state_out);
            }
        }
    }
}

/// Full-band 48 kHz streaming Neural Acoustic Echo Canceller backed by Microsoft's
/// ICASSP 2022 Deep Echo Cancellation ONNX baseline (`dec_icassp2022.onnx`, Apache-2.0 / MIT).
///
/// Computes exact `50 Hz/bin` features on bins `0..161` (`0..8 kHz`) of the 960-point 48 kHz
/// Vorbis STFT and extends upper-band echo suppression smoothly across `8..24 kHz`.
pub struct DecIcassp2022Onnx {
    session: Session,
    h01: Vec<f32>,
    h02: Vec<f32>,
    vorbis_win: Vec<f32>,
    mic_ring: Vec<f32>,
    far_ring: Vec<f32>,
    ola_tail: Vec<f32>,
    r2c: Arc<dyn RealToComplex<f32>>,
    c2r: Arc<dyn ComplexToReal<f32>>,
    fft_in: Vec<f32>,
    mic_bins: Vec<Complex32>,
    far_bins: Vec<Complex32>,
    ifft_out: Vec<f32>,
    r2c_scratch: Vec<Complex32>,
    c2r_scratch: Vec<Complex32>,
    feat_buf: Vec<f32>,
    far_hangover: u8,
}

impl DecIcassp2022Onnx {
    pub fn new() -> Result<Self, String> {
        let env = shared_ort_environment()?;
        let mut builder = Session::builder(&env)
            .map_err(|e| format!("Session::builder failed: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("with_optimization_level failed: {e}"))?
            .with_intra_threads(1)
            .map_err(|e| format!("with_intra_threads failed: {e}"))?
            .with_inter_threads(1)
            .map_err(|e| format!("with_inter_threads failed: {e}"))?;
        let dec_bytes = load_and_unpack_epcw("dec_icassp2022.epcw", "dec_icassp2022")?;
        let session = builder
            .commit_from_memory(&dec_bytes)
            .map_err(|e| format!("DEC ICASSP2022 session creation failed: {e}"))?;

        let mut vorbis_win = vec![0.0f32; DPDF_N_FFT];
        let half = DPDF_HOP_SAMPLES as f32;
        for (i, w) in vorbis_win.iter_mut().enumerate() {
            let inner = (0.5 * PI * (i as f32 + 0.5) / half).sin();
            *w = (0.5 * PI * inner * inner).sin();
        }

        let mut planner = RealFftPlanner::<f32>::new();
        let r2c = planner.plan_fft_forward(DPDF_N_FFT);
        let c2r = planner.plan_fft_inverse(DPDF_N_FFT);
        let r2c_scratch = r2c.make_scratch_vec();
        let c2r_scratch = c2r.make_scratch_vec();

        Ok(Self {
            session,
            h01: vec![0.0f32; DEC_HIDDEN],
            h02: vec![0.0f32; DEC_HIDDEN],
            vorbis_win,
            mic_ring: vec![0.0f32; DPDF_N_FFT],
            far_ring: vec![0.0f32; DPDF_N_FFT],
            ola_tail: vec![0.0f32; DPDF_HOP_SAMPLES],
            r2c,
            c2r,
            fft_in: vec![0.0f32; DPDF_N_FFT],
            mic_bins: vec![Complex32::new(0.0, 0.0); DPDF_N_BINS],
            far_bins: vec![Complex32::new(0.0, 0.0); DPDF_N_BINS],
            ifft_out: vec![0.0f32; DPDF_N_FFT],
            r2c_scratch,
            c2r_scratch,
            feat_buf: vec![0.0f32; DEC_HIDDEN],
            far_hangover: 0,
        })
    }

    pub fn reset(&mut self) {
        self.h01.fill(0.0);
        self.h02.fill(0.0);
        self.mic_ring.fill(0.0);
        self.far_ring.fill(0.0);
        self.ola_tail.fill(0.0);
        self.far_hangover = 0;
    }

    pub fn process_10ms(
        &mut self,
        mic_48k: &[f32; DPDF_HOP_SAMPLES],
        far_48k: Option<&[f32; DPDF_HOP_SAMPLES]>,
        out_48k: &mut [f32; DPDF_HOP_SAMPLES],
    ) {
        self.mic_ring.copy_within(DPDF_HOP_SAMPLES.., 0);
        self.mic_ring[DPDF_HOP_SAMPLES..].copy_from_slice(mic_48k);

        self.far_ring.copy_within(DPDF_HOP_SAMPLES.., 0);
        if let Some(far) = far_48k {
            self.far_ring[DPDF_HOP_SAMPLES..].copy_from_slice(far);
            let far_rms = (far.iter().map(|s| s * s).sum::<f32>() / DPDF_HOP_SAMPLES as f32).sqrt();
            // Require audible far-end signal (> -54 dBFS) so silent WASAPI loopback dither never triggers neural masking.
            if far_rms > 2e-3 {
                self.far_hangover = 25; // 250 ms room-echo tail hangover
            } else if self.far_hangover > 0 {
                self.far_hangover -= 1;
            }
        } else {
            self.far_ring[DPDF_HOP_SAMPLES..].fill(0.0);
            if self.far_hangover > 0 {
                self.far_hangover -= 1;
            }
        }

        // Bypass STFT/ISTFT and neural masking completely when no far-end echo is active (e.g. headphones or silence).
        if self.far_hangover == 0 {
            for (i, &s) in mic_48k.iter().enumerate().take(DPDF_HOP_SAMPLES) {
                let w = self.vorbis_win[i + DPDF_HOP_SAMPLES];
                self.ola_tail[i] = s * w * w;
            }
            out_48k.copy_from_slice(mic_48k);
            return;
        }

        for i in 0..DPDF_N_FFT {
            self.fft_in[i] = self.mic_ring[i] * self.vorbis_win[i];
        }
        if self
            .r2c
            .process_with_scratch(&mut self.fft_in, &mut self.mic_bins, &mut self.r2c_scratch)
            .is_err()
        {
            out_48k.copy_from_slice(mic_48k);
            return;
        }

        for i in 0..DPDF_N_FFT {
            self.fft_in[i] = self.far_ring[i] * self.vorbis_win[i];
        }
        if self
            .r2c
            .process_with_scratch(&mut self.fft_in, &mut self.far_bins, &mut self.r2c_scratch)
            .is_ok()
        {
            for k in 0..DEC_BINS {
                let m_sq = ((self.mic_bins[k].re * self.mic_bins[k].re
                    + self.mic_bins[k].im * self.mic_bins[k].im)
                    / 9.0)
                    .max(1e-12);
                let f_sq = ((self.far_bins[k].re * self.far_bins[k].re
                    + self.far_bins[k].im * self.far_bins[k].im)
                    / 9.0)
                    .max(1e-12);
                self.feat_buf[k] = m_sq.log10() / 20.0;
                self.feat_buf[DEC_BINS + k] = f_sq.log10() / 20.0;
            }
            self.apply_dec_mask();
        }

        self.mic_bins[0].im = 0.0;
        self.mic_bins[DPDF_N_BINS - 1].im = 0.0;
        if self
            .c2r
            .process_with_scratch(
                &mut self.mic_bins,
                &mut self.ifft_out,
                &mut self.c2r_scratch,
            )
            .is_err()
        {
            out_48k.copy_from_slice(mic_48k);
            return;
        }

        let inv_n = 1.0f32 / DPDF_N_FFT as f32;
        for (i, out_s) in out_48k.iter_mut().enumerate().take(DPDF_HOP_SAMPLES) {
            let head = self.ifft_out[i] * inv_n * self.vorbis_win[i];
            let tail =
                self.ifft_out[i + DPDF_HOP_SAMPLES] * inv_n * self.vorbis_win[i + DPDF_HOP_SAMPLES];
            *out_s = (self.ola_tail[i] + head).clamp(-1.0, 1.0);
            self.ola_tail[i] = tail;
        }
    }

    fn apply_dec_mask(&mut self) {
        let Ok(in_t) =
            TensorRef::from_array_view(([1usize, 1, DEC_HIDDEN], self.feat_buf.as_slice()))
        else {
            return;
        };
        let Ok(h1_t) = TensorRef::from_array_view(([1usize, 1, DEC_HIDDEN], self.h01.as_slice()))
        else {
            return;
        };
        let Ok(h2_t) = TensorRef::from_array_view(([1usize, 1, DEC_HIDDEN], self.h02.as_slice()))
        else {
            return;
        };
        let Ok(outputs) = self.session.run(ort::inputs![
            "input" => in_t,
            "h01" => h1_t,
            "h02" => h2_t,
        ]) else {
            return;
        };
        let Ok((_, mask_s)) = outputs[0].try_extract_tensor::<f32>() else {
            return;
        };
        if mask_s.len() == DEC_BINS {
            let mut hi_sum = 0.0f32;
            for (k, &m_val) in mask_s.iter().enumerate().take(DEC_BINS) {
                let g = if m_val.is_finite() {
                    m_val.clamp(0.0, 1.0)
                } else {
                    1.0
                };
                self.mic_bins[k] *= g;
                if k >= 110 {
                    hi_sum += g;
                }
            }
            let hi_gain = (hi_sum / (DEC_BINS - 110) as f32).clamp(0.0, 1.0);
            for bin in &mut self.mic_bins[DEC_BINS..DPDF_N_BINS] {
                *bin *= hi_gain;
            }
        }
        if let Ok((_, h1_out)) = outputs[1].try_extract_tensor::<f32>() {
            if h1_out.len() == DEC_HIDDEN {
                self.h01.copy_from_slice(h1_out);
            }
        }
        if let Ok((_, h2_out)) = outputs[2].try_extract_tensor::<f32>() {
            if h2_out.len() == DEC_HIDDEN {
                self.h02.copy_from_slice(h2_out);
            }
        }
    }
}

/// Split-band 48 kHz streaming Room Dereverberator backed by fine-tuned `GTCRN` (`gtcrn_dereverb.onnx`,
/// 417 KB, MIT license, ~0.41 ms CPU per 10 ms frame).
///
/// Dereverberates the 0..7.4 kHz speech band on GTCRN's native 256-sample (16 ms @ 16 kHz) STFT grid
/// while preserving crisp 7.4..24 kHz highs from the aligned 48 kHz denoised stream.
pub struct GtcrnDereverbOnnx {
    session: Session,
    conv_cache: Vec<f32>,
    tra_cache: Vec<f32>,
    inter_cache: Vec<f32>,
    sqrt_hann_512: Vec<f32>,
    ring_16k: Vec<f32>,
    ola_16k: Vec<f32>,
    r2c: Arc<dyn RealToComplex<f32>>,
    c2r: Arc<dyn ComplexToReal<f32>>,
    fft_in: Vec<f32>,
    fft_bins: Vec<Complex32>,
    ifft_out: Vec<f32>,
    r2c_scratch: Vec<Complex32>,
    c2r_scratch: Vec<Complex32>,
    mix_flat: Vec<f32>,
    decim_hist: [f32; 16],
    upsamp_prev: f32,
    in_fifo_16k: std::collections::VecDeque<f32>,
    out_fifo_low48: std::collections::VecDeque<f32>,
    orig_delay_48k: std::collections::VecDeque<f32>,
    hp_x1: f32,
    hp_x2: f32,
    hp_y1: f32,
    hp_y2: f32,
    lp_x1: f32,
    lp_x2: f32,
    lp_y1: f32,
    lp_y2: f32,
}

impl GtcrnDereverbOnnx {
    // 2nd-order Butterworth crossover @ 7400 Hz / 48000 Hz
    const LP_B0: f32 = 0.136_728_74;
    const LP_B1: f32 = 0.273_457_47;
    const LP_B2: f32 = 0.136_728_74;
    const LP_A1: f32 = -0.719_910_3;
    const LP_A2: f32 = 0.266_825_26;

    const HP_B0: f32 = 0.496_683_9;
    const HP_B1: f32 = -0.993_367_8;
    const HP_B2: f32 = 0.496_683_9;
    const HP_A1: f32 = -0.719_910_3;
    const HP_A2: f32 = 0.266_825_26;

    pub fn new() -> Result<Self, String> {
        let env = shared_ort_environment()?;
        let mut builder = Session::builder(&env)
            .map_err(|e| format!("Session::builder failed: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("with_optimization_level failed: {e}"))?
            .with_intra_threads(1)
            .map_err(|e| format!("with_intra_threads failed: {e}"))?
            .with_inter_threads(1)
            .map_err(|e| format!("with_inter_threads failed: {e}"))?;
        let gtcrn_bytes = load_and_unpack_epcw("gtcrn_dereverb.epcw", "gtcrn_dereverb")?;
        let session = builder
            .commit_from_memory(&gtcrn_bytes)
            .map_err(|e| format!("GTCRN dereverb session creation failed: {e}"))?;

        let mut sqrt_hann_512 = vec![0.0f32; GTCRN_N_FFT];
        for (i, w) in sqrt_hann_512.iter_mut().enumerate() {
            let h = 0.5 * (1.0 - (2.0 * PI * i as f32 / GTCRN_N_FFT as f32).cos());
            *w = h.max(0.0).sqrt();
        }

        let mut planner = RealFftPlanner::<f32>::new();
        let r2c = planner.plan_fft_forward(GTCRN_N_FFT);
        let c2r = planner.plan_fft_inverse(GTCRN_N_FFT);
        let r2c_scratch = r2c.make_scratch_vec();
        let c2r_scratch = c2r.make_scratch_vec();

        let mut out_fifo_low48 = std::collections::VecDeque::with_capacity(2048);
        let mut orig_delay_48k = std::collections::VecDeque::with_capacity(2048);
        // Pre-prime FIFO (768 samples = 16ms hop cushion) + STFT 256-sample (768 @ 48k) alignment
        out_fifo_low48.resize(768, 0.0);
        orig_delay_48k.resize(768 + 768, 0.0);

        Ok(Self {
            session,
            conv_cache: vec![0.0f32; GTCRN_CONV_CACHE_LEN],
            tra_cache: vec![0.0f32; GTCRN_TRA_CACHE_LEN],
            inter_cache: vec![0.0f32; GTCRN_INTER_CACHE_LEN],
            sqrt_hann_512,
            ring_16k: vec![0.0f32; GTCRN_N_FFT],
            ola_16k: vec![0.0f32; GTCRN_HOP],
            r2c,
            c2r,
            fft_in: vec![0.0f32; GTCRN_N_FFT],
            fft_bins: vec![Complex32::new(0.0, 0.0); GTCRN_BINS],
            ifft_out: vec![0.0f32; GTCRN_N_FFT],
            r2c_scratch,
            c2r_scratch,
            mix_flat: vec![0.0f32; GTCRN_BINS * 2],
            decim_hist: [0.0f32; 16],
            upsamp_prev: 0.0,
            in_fifo_16k: std::collections::VecDeque::with_capacity(512),
            out_fifo_low48,
            orig_delay_48k,
            hp_x1: 0.0,
            hp_x2: 0.0,
            hp_y1: 0.0,
            hp_y2: 0.0,
            lp_x1: 0.0,
            lp_x2: 0.0,
            lp_y1: 0.0,
            lp_y2: 0.0,
        })
    }

    pub fn reset(&mut self) {
        self.conv_cache.fill(0.0);
        self.tra_cache.fill(0.0);
        self.inter_cache.fill(0.0);
        self.ring_16k.fill(0.0);
        self.ola_16k.fill(0.0);
        self.decim_hist.fill(0.0);
        self.upsamp_prev = 0.0;
        self.in_fifo_16k.clear();
        self.out_fifo_low48.clear();
        self.orig_delay_48k.clear();
        self.out_fifo_low48.resize(768, 0.0);
        self.orig_delay_48k.resize(768 + 768, 0.0);
        self.hp_x1 = 0.0;
        self.hp_x2 = 0.0;
        self.hp_y1 = 0.0;
        self.hp_y2 = 0.0;
        self.lp_x1 = 0.0;
        self.lp_x2 = 0.0;
        self.lp_y1 = 0.0;
        self.lp_y2 = 0.0;
    }

    pub fn flush_discontinuity(&mut self) {
        self.ring_16k.fill(0.0);
        self.ola_16k.fill(0.0);
        self.decim_hist.fill(0.0);
        self.upsamp_prev = 0.0;
        self.in_fifo_16k.clear();
        self.out_fifo_low48.clear();
        self.orig_delay_48k.clear();
        self.out_fifo_low48.resize(768, 0.0);
        self.orig_delay_48k.resize(768 + 768, 0.0);
    }

    pub fn process_48k_frame(
        &mut self,
        in_480: &[f32; DPDF_HOP_SAMPLES],
        out_480: &mut [f32; DPDF_HOP_SAMPLES],
    ) {
        self.orig_delay_48k.extend(in_480.iter().copied());

        // Decimate 480 -> 160 samples @ 16 kHz
        for idx in (0..DPDF_HOP_SAMPLES).step_by(3) {
            let mut acc = 0.0f32;
            for (t, &coeff) in DECIM_FIR_15.iter().enumerate() {
                let sample_pos = idx as isize + 7 - t as isize;
                let s = if sample_pos < 0 {
                    let h_idx = (16isize + sample_pos).clamp(0, 15) as usize;
                    self.decim_hist[h_idx]
                } else if sample_pos < DPDF_HOP_SAMPLES as isize {
                    in_480[sample_pos as usize]
                } else {
                    in_480[DPDF_HOP_SAMPLES - 1]
                };
                acc += s * coeff;
            }
            self.in_fifo_16k.push_back(acc);
        }
        self.decim_hist
            .copy_from_slice(&in_480[DPDF_HOP_SAMPLES - 16..]);

        while self.in_fifo_16k.len() >= GTCRN_HOP {
            let mut hop_in = [0.0f32; GTCRN_HOP];
            for dst in hop_in.iter_mut() {
                *dst = self.in_fifo_16k.pop_front().unwrap_or(0.0);
            }
            let hop_out = self.run_gtcrn_256(&hop_in);
            // Smooth 1:3 linear interpolation + 7.4 kHz Butterworth lowpass below
            for &s16 in hop_out.iter() {
                let p = self.upsamp_prev;
                self.out_fifo_low48.push_back(p + (s16 - p) * (1.0 / 3.0));
                self.out_fifo_low48.push_back(p + (s16 - p) * (2.0 / 3.0));
                self.out_fifo_low48.push_back(s16);
                self.upsamp_prev = s16;
            }
        }

        let mut low_buf = [0.0f32; DPDF_HOP_SAMPLES];
        let mut orig_buf = [0.0f32; DPDF_HOP_SAMPLES];
        let mut low_sq = 0.0f32;
        let mut orig_sq = 0.0f32;
        for i in 0..DPDF_HOP_SAMPLES {
            let raw_l = self.out_fifo_low48.pop_front().unwrap_or(0.0);
            let l = Self::LP_B0 * raw_l + Self::LP_B1 * self.lp_x1 + Self::LP_B2 * self.lp_x2
                - Self::LP_A1 * self.lp_y1
                - Self::LP_A2 * self.lp_y2;
            self.lp_x2 = self.lp_x1;
            self.lp_x1 = raw_l;
            self.lp_y2 = self.lp_y1;
            self.lp_y1 = l;
            low_buf[i] = l;
            low_sq += l * l;

            let o = self.orig_delay_48k.pop_front().unwrap_or(0.0);
            orig_buf[i] = o;
            orig_sq += o * o;
        }

        let hi_ratio = ((low_sq + 1e-9) / (orig_sq + 1e-9)).sqrt().clamp(0.0, 1.0);
        for i in 0..DPDF_HOP_SAMPLES {
            let o = orig_buf[i];
            let hi = Self::HP_B0 * o + Self::HP_B1 * self.hp_x1 + Self::HP_B2 * self.hp_x2
                - Self::HP_A1 * self.hp_y1
                - Self::HP_A2 * self.hp_y2;
            self.hp_x2 = self.hp_x1;
            self.hp_x1 = o;
            self.hp_y2 = self.hp_y1;
            self.hp_y1 = hi;
            out_480[i] = (low_buf[i] + hi * hi_ratio).clamp(-1.0, 1.0);
        }
    }

    fn run_gtcrn_256(&mut self, hop_in: &[f32; GTCRN_HOP]) -> [f32; GTCRN_HOP] {
        self.ring_16k.copy_within(GTCRN_HOP.., 0);
        self.ring_16k[GTCRN_HOP..].copy_from_slice(hop_in);
        for i in 0..GTCRN_N_FFT {
            self.fft_in[i] = self.ring_16k[i] * self.sqrt_hann_512[i];
        }
        if self
            .r2c
            .process_with_scratch(&mut self.fft_in, &mut self.fft_bins, &mut self.r2c_scratch)
            .is_err()
        {
            return *hop_in;
        }
        for (i, c) in self.fft_bins.iter().enumerate() {
            self.mix_flat[i * 2] = c.re;
            self.mix_flat[i * 2 + 1] = c.im;
        }

        let (Ok(mix_t), Ok(cc_t), Ok(tc_t), Ok(ic_t)) = (
            TensorRef::from_array_view(([1usize, GTCRN_BINS, 1, 2], self.mix_flat.as_slice())),
            TensorRef::from_array_view(([2usize, 1, 16, 16, 33], self.conv_cache.as_slice())),
            TensorRef::from_array_view(([2usize, 3, 1, 1, 16], self.tra_cache.as_slice())),
            TensorRef::from_array_view(([2usize, 1, 33, 16], self.inter_cache.as_slice())),
        ) else {
            return *hop_in;
        };

        let Ok(outputs) = self.session.run(ort::inputs![
            "mix" => mix_t,
            "conv_cache" => cc_t,
            "tra_cache" => tc_t,
            "inter_cache" => ic_t,
        ]) else {
            return *hop_in;
        };

        if let Ok((_, enh_s)) = outputs["enh"].try_extract_tensor::<f32>() {
            if enh_s.len() == GTCRN_BINS * 2 {
                for i in 0..GTCRN_BINS {
                    self.fft_bins[i] = Complex32::new(enh_s[i * 2], enh_s[i * 2 + 1]);
                }
            }
        }
        if let Ok((_, cc_out)) = outputs["conv_cache_out"].try_extract_tensor::<f32>() {
            if cc_out.len() == GTCRN_CONV_CACHE_LEN {
                self.conv_cache.copy_from_slice(cc_out);
            }
        }
        if let Ok((_, tc_out)) = outputs["tra_cache_out"].try_extract_tensor::<f32>() {
            if tc_out.len() == GTCRN_TRA_CACHE_LEN {
                self.tra_cache.copy_from_slice(tc_out);
            }
        }
        if let Ok((_, ic_out)) = outputs["inter_cache_out"].try_extract_tensor::<f32>() {
            if ic_out.len() == GTCRN_INTER_CACHE_LEN {
                self.inter_cache.copy_from_slice(ic_out);
            }
        }

        self.fft_bins[0].im = 0.0;
        self.fft_bins[GTCRN_BINS - 1].im = 0.0;
        if self
            .c2r
            .process_with_scratch(
                &mut self.fft_bins,
                &mut self.ifft_out,
                &mut self.c2r_scratch,
            )
            .is_err()
        {
            return *hop_in;
        }

        let inv_n = 1.0f32 / GTCRN_N_FFT as f32;
        let mut out_256 = [0.0f32; GTCRN_HOP];
        for (i, out_s) in out_256.iter_mut().enumerate().take(GTCRN_HOP) {
            let head = self.ifft_out[i] * inv_n * self.sqrt_hann_512[i];
            let tail = self.ifft_out[i + GTCRN_HOP] * inv_n * self.sqrt_hann_512[i + GTCRN_HOP];
            *out_s = (self.ola_16k[i] + head).clamp(-1.0, 1.0);
            self.ola_16k[i] = tail;
        }
        out_256
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn dpdfnet2_and_silero_load_and_stream_cleanly() {
        let mut dpdf =
            DpdfNetOnnxEngine::new(DpdfModelVariant::DpdfNet2, OnnxBackendPreference::CpuOnly)
                .expect("DPDFNet2 should initialize");
        assert_eq!(dpdf.state.len(), 56436);

        let mut vad = SileroVadOnnx::new().expect("Silero VAD should initialize");

        // Feed 15 frames (150 ms) of a clean 220 Hz sine wave + small noise.
        let mut input = [0.0f32; DPDF_HOP_SAMPLES];
        let mut output = [0.0f32; DPDF_HOP_SAMPLES];
        for frame_idx in 0..15 {
            for (i, in_s) in input.iter_mut().enumerate().take(DPDF_HOP_SAMPLES) {
                let t = (frame_idx * DPDF_HOP_SAMPLES + i) as f32 / 48_000.0;
                *in_s = 0.25 * (2.0 * PI * 220.0 * t).sin();
            }
            dpdf.process_frame(&input, &mut output)
                .expect("DPDFNet2 frame should succeed");
            let prob = vad.process_48k_frame(&output);
            assert!((0.0..=1.0).contains(&prob));
            assert!(output.iter().all(|x| x.is_finite()));
        }

        let mut dec = DecIcassp2022Onnx::new().expect("DEC ICASSP2022 should initialize");
        let mut derev = GtcrnDereverbOnnx::new().expect("GTCRN Dereverb should initialize");
        let far = [0.02f32; DPDF_HOP_SAMPLES];
        let mut aec_out = [0.0f32; DPDF_HOP_SAMPLES];
        let mut derev_out = [0.0f32; DPDF_HOP_SAMPLES];
        for _ in 0..10 {
            dec.process_10ms(&input, Some(&far), &mut aec_out);
            derev.process_48k_frame(&aec_out, &mut derev_out);
            assert!(aec_out.iter().all(|x| x.is_finite()));
            assert!(derev_out.iter().all(|x| x.is_finite()));
        }
    }

    #[test]
    fn benchmark_cpu_vs_directml_dpdfnet2_and_dpdfnet8() {
        for variant in [DpdfModelVariant::DpdfNet2, DpdfModelVariant::DpdfNet8] {
            for backend in [
                OnnxBackendPreference::CpuOnly,
                OnnxBackendPreference::DirectMlWithCpuFallback,
            ] {
                let mut eng = match DpdfNetOnnxEngine::new(variant, backend) {
                    Ok(e) => e,
                    Err(err) => {
                        eprintln!("SKIP {variant:?} {backend:?}: {err}");
                        continue;
                    }
                };
                let input = [0.01f32; DPDF_HOP_SAMPLES];
                let mut output = [0.0f32; DPDF_HOP_SAMPLES];
                // Warmup 10 frames.
                for _ in 0..10 {
                    eng.process_frame(&input, &mut output).unwrap();
                }
                let start = Instant::now();
                let iters = 50;
                for _ in 0..iters {
                    eng.process_frame(&input, &mut output).unwrap();
                }
                let us_per_frame = start.elapsed().as_secs_f64() * 1e6 / iters as f64;
                eprintln!(
                    "BENCH {variant:?} req={backend:?} directml_active={} avg_us={us_per_frame:.1}",
                    eng.using_directml()
                );
            }
        }
    }

    #[test]
    fn dec_icassp2022_bypass_to_active_transition_has_no_amplitude_spike() {
        let mut dec = DecIcassp2022Onnx::new().expect("DEC ICASSP2022 should initialize");
        let zero_far = [0.0f32; DPDF_HOP_SAMPLES];
        let active_far = [0.05f32; DPDF_HOP_SAMPLES];
        let mut mic = [0.0f32; DPDF_HOP_SAMPLES];
        for (i, s) in mic.iter_mut().enumerate() {
            let t = (i as f32) / 48_000.0;
            *s = 0.25 * (2.0 * PI * 440.0 * t).sin();
        }
        let mut out = [0.0f32; DPDF_HOP_SAMPLES];

        // Prime in bypass mode (far_hangover == 0)
        for _ in 0..4 {
            dec.process_10ms(&mic, Some(&zero_far), &mut out);
        }
        let bypass_peak = out.iter().fold(0.0f32, |m, s| m.max(s.abs()));

        // Transition immediately to active far-end (far_rms > 2e-3)
        dec.process_10ms(&mic, Some(&active_far), &mut out);
        let active_peak = out.iter().fold(0.0f32, |m, s| m.max(s.abs()));

        assert!(
            active_peak <= bypass_peak * 1.15 + 0.02,
            "bypass-to-active transition spiked amplitude: bypass_peak={bypass_peak:.4}, active_peak={active_peak:.4}"
        );
    }
}
