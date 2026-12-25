import { create } from "zustand";

export type StreamRole = "idle" | "host" | "viewer";
export type StreamMode = "remux" | "transcode" | "audio_only";
export type StreamQualityPreset = "auto" | "low" | "medium" | "high" | "audio";
export type StreamDataMode = "balanced" | "saver" | "full";

export interface StreamSwarmStats {
  role: string;
  activeMirrors: number;
  relayedPeers: number;
  directPeers: number;
  uploadMultiplier: number;
  estUploadKbps: number;
  dataMode: string;
  bufferedAheadMs: number;
  epoch: number;
  epochStartSecs: number;
}

export interface ActiveStreamInfo {
  sessionId: string;
  hostUsername: string;
  mode: StreamMode;
  mediaName: string;
  durationSecs?: number | null;
  segDurationMs?: number | null;
  sizeHash?: string | null;
  bitrateKbps?: number | null;
  hasHdr?: boolean;
}

export const STREAM_QUALITY_PROFILES: Record<
  Exclude<StreamQualityPreset, "auto">,
  { targetKbps: number; maxHeight: number; labelKey: string }
> = {
  low: { targetKbps: 380, maxHeight: 480, labelKey: "stream.qualityLow" },
  medium: { targetKbps: 750, maxHeight: 720, labelKey: "stream.qualityMedium" },
  high: { targetKbps: 1450, maxHeight: 1080, labelKey: "stream.qualityHigh" },
  audio: { targetKbps: 96, maxHeight: 360, labelKey: "stream.qualityAudio" },
};

interface StreamState {
  role: StreamRole;
  activeStream: ActiveStreamInfo | null;
  qualityPreset: StreamQualityPreset;
  dataMode: StreamDataMode;
  dataSaver: boolean;
  swarmStats: StreamSwarmStats | null;
  natBlocked: boolean;
  failoverNotice: string | null;
  bufferedAheadMs: number;
  bitrateKbps: number;
  bigSeekPendingSecs: number | null;
  streamRequestFrom: string | null;
  autoJoinRequestedAtMs: number | null;
  isBufferingOverlay: boolean;
  shaderCasFsr: boolean;
  shaderAnime4k: boolean;
  audioOnlyEmergency: boolean;
  hwdecFallbackActive: boolean;
  setRole: (role: StreamRole) => void;
  setActiveStream: (info: ActiveStreamInfo | null) => void;
  setQualityPreset: (preset: StreamQualityPreset) => void;
  setDataMode: (mode: StreamDataMode) => void;
  setDataSaver: (enabled: boolean) => void;
  setSwarmStats: (stats: StreamSwarmStats | null) => void;
  setNatBlocked: (blocked: boolean) => void;
  setFailoverNotice: (notice: string | null) => void;
  setBufferedAheadMs: (ms: number) => void;
  setBitrateKbps: (kbps: number) => void;
  setBigSeekPendingSecs: (secs: number | null) => void;
  setStreamRequestFrom: (username: string | null) => void;
  markStreamRequestPending: () => void;
  clearStreamRequestPending: () => void;
  setIsBufferingOverlay: (visible: boolean) => void;
  setShaderCasFsr: (enabled: boolean) => void;
  setShaderAnime4k: (enabled: boolean) => void;
  setAudioOnlyEmergency: (enabled: boolean) => void;
  setHwdecFallbackActive: (active: boolean) => void;
  reset: () => void;
}

export const useStreamStore = create<StreamState>((set) => ({
  role: "idle",
  activeStream: null,
  qualityPreset: "auto",
  dataMode: "balanced",
  dataSaver: false,
  swarmStats: null,
  natBlocked: false,
  failoverNotice: null,
  bufferedAheadMs: 0,
  bitrateKbps: 0,
  bigSeekPendingSecs: null,
  streamRequestFrom: null,
  autoJoinRequestedAtMs: null,
  isBufferingOverlay: false,
  shaderCasFsr: false,
  shaderAnime4k: false,
  audioOnlyEmergency: false,
  hwdecFallbackActive: false,

  setRole: (role) => set({ role }),
  setActiveStream: (activeStream) => set({ activeStream }),
  setQualityPreset: (qualityPreset) => set({ qualityPreset }),
  setDataMode: (dataMode) => set({ dataMode, dataSaver: dataMode === "saver" }),
  setDataSaver: (dataSaver) =>
    set((s) => ({
      dataSaver,
      dataMode: dataSaver ? "saver" : s.dataMode === "saver" ? "balanced" : s.dataMode,
    })),
  setSwarmStats: (swarmStats) => set({ swarmStats }),
  setNatBlocked: (natBlocked) => set({ natBlocked }),
  setFailoverNotice: (failoverNotice) => set({ failoverNotice }),
  setBufferedAheadMs: (bufferedAheadMs) =>
    set({ bufferedAheadMs: Number.isFinite(bufferedAheadMs) ? Math.max(0, bufferedAheadMs) : 0 }),
  setBitrateKbps: (bitrateKbps) =>
    set({ bitrateKbps: Number.isFinite(bitrateKbps) ? Math.max(0, bitrateKbps) : 0 }),
  setBigSeekPendingSecs: (bigSeekPendingSecs) => set({ bigSeekPendingSecs }),
  setStreamRequestFrom: (streamRequestFrom) => set({ streamRequestFrom }),
  markStreamRequestPending: () => set({ autoJoinRequestedAtMs: Date.now() }),
  clearStreamRequestPending: () => set({ autoJoinRequestedAtMs: null }),
  setIsBufferingOverlay: (isBufferingOverlay) => set({ isBufferingOverlay }),
  setShaderCasFsr: (shaderCasFsr) => set({ shaderCasFsr }),
  setShaderAnime4k: (shaderAnime4k) => set({ shaderAnime4k }),
  setAudioOnlyEmergency: (audioOnlyEmergency) => set({ audioOnlyEmergency }),
  setHwdecFallbackActive: (hwdecFallbackActive) => set({ hwdecFallbackActive }),
  reset: () =>
    set({
      role: "idle",
      activeStream: null,
      swarmStats: null,
      natBlocked: false,
      failoverNotice: null,
      bufferedAheadMs: 0,
      bitrateKbps: 0,
      bigSeekPendingSecs: null,
      streamRequestFrom: null,
      autoJoinRequestedAtMs: null,
      isBufferingOverlay: false,
      audioOnlyEmergency: false,
      hwdecFallbackActive: false,
    }),
}));
