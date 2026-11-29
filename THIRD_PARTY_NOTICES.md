# Third-Party Notices & Model Provenance (Epilod Party)

## Epilod Aura Neural Voice Pipeline (`crates/epilod-core/weights/*.epcw`)

Epilod Party embeds five permissively licensed ONNX speech models (compressed into `.epcw` exponent-separated LZMA2 containers via `scripts/pack_onnx_weights.py` and executed locally via `ort` / ONNX Runtime):

1. **DPDFNet-48kHz-HR (`dpdfnet2_48khz_hr.epcw`, `dpdfnet8_48khz_hr.epcw`)**
   - Upstream: **Ceva-IP / DPDFNet** — Dual-Pattern Deep Filter Network for 48 kHz real-time speech enhancement.
   - License: **Apache-2.0**.
2. **Microsoft ICASSP 2022 Deep Echo Cancellation Baseline (`dec_icassp2022.epcw`)**
   - Upstream: **Microsoft AEC-Challenge (`ICASSP 2022` DEC baseline)** / ONNX packaging (`PINTO0309/onnx-aec`).
   - License: **MIT** / **Apache-2.0**.
3. **GTCRN Streaming Room Dereverberator (`gtcrn_dereverb.epcw`)**
   - Upstream: **Xiaobin-Rong / gtcrn** (Grouped Temporal Convolutional Recurrent Network, fine-tuned for room dereverberation).
   - License: **MIT**.
4. **Silero VAD v5 (`silero_vad.epcw`)**
   - Upstream: **snakers4 / silero-vad**.
   - License: **MIT**.

### Fine-Tuning Datasets & Attributions
- **Google FLEURS (`ar_eg`)** — Licensed under **CC BY 4.0** (Google LLC).
- **OpenSLR 28 (`RIRS_NOISES`)** — Licensed under **Apache-2.0** (Ko et al., "A Study on Data Augmentation of Reverberant Speech for Robust Speech Recognition").
- **Microsoft DNS-Challenge / AEC-Challenge Corpora** — Permissive Creative Commons / MIT evaluation & training corpora.
