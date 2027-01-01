export interface ActiveVoiceNotePlayback {
  audio: HTMLAudioElement;
  onStop: () => void;
}

let activeVoiceNotePlayback: ActiveVoiceNotePlayback | null = null;

/**
 * Ensures only one voice note plays at a time across DM and Room chat.
 */
export function registerActiveVoiceNoteAudio(
  audio: HTMLAudioElement,
  onStop: () => void,
): void {
  if (activeVoiceNotePlayback && activeVoiceNotePlayback.audio !== audio) {
    try {
      activeVoiceNotePlayback.audio.pause();
    } catch {
      // Ignore pause errors on detached audio
    }
    try {
      activeVoiceNotePlayback.onStop();
    } catch {
      // Ignore callback errors
    }
  }
  activeVoiceNotePlayback = { audio, onStop };
}

export function unregisterActiveVoiceNoteAudio(audio: HTMLAudioElement): void {
  if (activeVoiceNotePlayback?.audio === audio) {
    activeVoiceNotePlayback = null;
  }
}

/**
 * Resolves the user's selected microphone from Settings into a MediaTrackConstraints object.
 */
export async function resolveSelectedMicConstraint(
  selectedInput?: string | null,
): Promise<MediaTrackConstraints | boolean> {
  const want = selectedInput?.trim().toLowerCase() ?? "";
  if (!want || want === "default" || !navigator.mediaDevices?.enumerateDevices) {
    return true;
  }
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const match = devs.find(
      (d) =>
        d.kind === "audioinput" &&
        d.deviceId &&
        (d.label.toLowerCase().includes(want) || want.includes(d.label.toLowerCase())),
    );
    if (match) {
      return { deviceId: { ideal: match.deviceId } };
    }
  } catch {
    // Fallback to default mic
  }
  return true;
}

export interface VoiceLevelSampler {
  getPeakRms: () => number;
  getSampleCount: () => number;
  buildWaveform: (bars: number, fallbackLevel?: number) => number[];
  stop: () => void;
}

/**
 * Samples live microphone RMS energy for accurate voice note waveforms and silent-mic detection.
 */
export function createVoiceLevelSampler(stream: MediaStream): VoiceLevelSampler {
  const rmsSamples: number[] = [];
  let peakRms = 0;
  let audioCtx: AudioContext | null = null;
  let timerId: number | null = null;

  try {
    audioCtx = new AudioContext();
    if (audioCtx.state === "suspended") {
      void audioCtx.resume().catch(() => undefined);
    }
    const src = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    src.connect(analyser);
    const pcmBuf = new Float32Array(analyser.fftSize);
    timerId = window.setInterval(() => {
      if (!audioCtx || audioCtx.state !== "running") return;
      analyser.getFloatTimeDomainData(pcmBuf);
      let sum = 0;
      for (let i = 0; i < pcmBuf.length; i += 1) {
        sum += pcmBuf[i] * pcmBuf[i];
      }
      const rms = Math.sqrt(sum / pcmBuf.length);
      if (rms > peakRms) peakRms = rms;
      rmsSamples.push(rms);
    }, 120);
  } catch {
    // Fallback if WebAudio analyser is unavailable; still allow recording.
    peakRms = 0.05;
  }

  return {
    getPeakRms: () => peakRms,
    getSampleCount: () => rmsSamples.length,
    buildWaveform: (bars: number, fallbackLevel = 42) =>
      Array.from({ length: bars }, (_, idx) => {
        if (rmsSamples.length === 0) return fallbackLevel;
        const bucket = Math.min(
          rmsSamples.length - 1,
          Math.floor((idx / bars) * rmsSamples.length),
        );
        const norm = Math.min(1, rmsSamples[bucket] / Math.max(0.02, peakRms));
        return Math.round(22 + norm * 74);
      }),
    stop: () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
      if (audioCtx) {
        void audioCtx.close().catch(() => undefined);
        audioCtx = null;
      }
    },
  };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < buf.length; i += 1) {
    binary += String.fromCharCode(buf[i]);
  }
  return btoa(binary);
}
