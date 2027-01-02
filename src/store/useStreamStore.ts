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
  betterHostPeer?: string | null;
  betterHostUploadKbps?: number | null;
  dualTierActive?: boolean;
  qualityPriority?: boolean;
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
  startSegIdx?: number | null;
  alignedStartSecs?: number | null;
}

export const STREAM_QUALITY_PROFILES: Record<
  Exclude<StreamQualityPreset, "auto">,
  { targetKbps: number; maxHeight: number; labelKey: string }
> = {
  low: { targetKbps: 380, maxHeight: 480, labelKey: "stream.qualityLow" },
  medium: { targetKbps: 750, maxHeight: 720, labelKey: "stream.qualityMedium" },
  high: { targetKbps: 1450, maxHeight: 1080, labelKey: "stream.qualityHigh" },
  audio: { targetKbps: 64, maxHeight: 240, labelKey: "stream.qualityAudio" },
};

export const STREAM_REQUEST_AUTO_JOIN_MS = 90_000;
export const STREAM_REQUEST_COOLDOWN_MS = 30_000;
export const STREAM_REQUEST_AUTO_DISMISS_MS = 20_000;
export const STREAM_REQUEST_SNOOZE_MS = 180_000;
export const STREAM_REQUEST_CHIME_THROTTLE_MS = 45_000;
export const ALLOW_VIEWER_QUALITY_KEY = "ep.stream.allowViewerQuality.v1";

function loadAllowViewerQualityPref(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(ALLOW_VIEWER_QUALITY_KEY) === "1";
  } catch {
    return false;
  }
}

function saveAllowViewerQualityPref(enabled: boolean): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(ALLOW_VIEWER_QUALITY_KEY, enabled ? "1" : "0");
  } catch {
    // ignore storage failures
  }
}

interface StreamState {
  role: StreamRole;
  activeStream: ActiveStreamInfo | null;
  qualityPreset: StreamQualityPreset;
  dataMode: StreamDataMode;
  dataSaver: boolean;
  qualityPriority: boolean;
  allowViewerQualityControl: boolean;
  swarmStats: StreamSwarmStats | null;
  natBlocked: boolean;
  failoverNotice: string | null;
  bufferedAheadMs: number;
  bitrateKbps: number;
  bigSeekPendingSecs: number | null;
  streamRequestFrom: string | null;
  streamRequestRequesters: string[];
  streamRequestReceivedAtMs: number | null;
  streamRequestSnoozedUntilMs: number | null;
  streamRequestLastChimeAtMs: number | null;
  autoJoinRequestedAtMs: number | null;
  streamRequestCooldownUntilMs: number | null;
  isBufferingOverlay: boolean;
  shaderCasFsr: boolean;
  shaderCasUserOverride: boolean;
  shaderAnime4k: boolean;
  audioOnlyEmergency: boolean;
  hwdecFallbackActive: boolean;
  setRole: (role: StreamRole) => void;
  setActiveStream: (info: ActiveStreamInfo | null) => void;
  setQualityPreset: (preset: StreamQualityPreset) => void;
  setDataMode: (mode: StreamDataMode) => void;
  setDataSaver: (enabled: boolean) => void;
  setQualityPriority: (enabled: boolean) => void;
  setAllowViewerQualityControl: (enabled: boolean) => void;
  setSwarmStats: (stats: StreamSwarmStats | null) => void;
  setNatBlocked: (blocked: boolean) => void;
  setFailoverNotice: (notice: string | null) => void;
  setBufferedAheadMs: (ms: number) => void;
  setBitrateKbps: (kbps: number) => void;
  setBigSeekPendingSecs: (secs: number | null) => void;
  setStreamRequestFrom: (username: string | null) => void;
  recordIncomingStreamRequest: (
    username: string,
    nowMs?: number,
  ) => { accepted: boolean; playChime: boolean };
  dismissStreamRequest: (snoozeMs?: number) => void;
  expireStreamRequest: () => void;
  markStreamRequestPending: () => void;
  clearStreamRequestPending: () => void;
  setIsBufferingOverlay: (visible: boolean) => void;
  setShaderCasFsr: (enabled: boolean, isUserAction?: boolean) => void;
  setShaderAnime4k: (enabled: boolean) => void;
  setAudioOnlyEmergency: (enabled: boolean) => void;
  setHwdecFallbackActive: (active: boolean) => void;
  leaveViewer: () => void;
  reset: () => void;
}

export const useStreamStore = create<StreamState>((set, get) => ({
  role: "idle",
  activeStream: null,
  qualityPreset: "auto",
  dataMode: "balanced",
  dataSaver: false,
  qualityPriority: false,
  allowViewerQualityControl: loadAllowViewerQualityPref(),
  swarmStats: null,
  natBlocked: false,
  failoverNotice: null,
  bufferedAheadMs: 0,
  bitrateKbps: 0,
  bigSeekPendingSecs: null,
  streamRequestFrom: null,
  streamRequestRequesters: [],
  streamRequestReceivedAtMs: null,
  streamRequestSnoozedUntilMs: null,
  streamRequestLastChimeAtMs: null,
  autoJoinRequestedAtMs: null,
  streamRequestCooldownUntilMs: null,
  isBufferingOverlay: false,
  shaderCasFsr: false,
  shaderCasUserOverride: false,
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
  setQualityPriority: (qualityPriority) => set({ qualityPriority }),
  setAllowViewerQualityControl: (allowViewerQualityControl) => {
    saveAllowViewerQualityPref(allowViewerQualityControl);
    set({ allowViewerQualityControl });
  },
  setSwarmStats: (swarmStats) =>
    set((s) => {
      const prev = s.swarmStats;
      if (prev === swarmStats) return s;
      if (
        prev &&
        swarmStats &&
        prev.role === swarmStats.role &&
        prev.activeMirrors === swarmStats.activeMirrors &&
        prev.relayedPeers === swarmStats.relayedPeers &&
        prev.directPeers === swarmStats.directPeers &&
        prev.uploadMultiplier === swarmStats.uploadMultiplier &&
        prev.estUploadKbps === swarmStats.estUploadKbps &&
        prev.dataMode === swarmStats.dataMode &&
        prev.bufferedAheadMs === swarmStats.bufferedAheadMs &&
        prev.epoch === swarmStats.epoch &&
        prev.epochStartSecs === swarmStats.epochStartSecs &&
        (prev.betterHostPeer ?? null) === (swarmStats.betterHostPeer ?? null) &&
        (prev.betterHostUploadKbps ?? null) === (swarmStats.betterHostUploadKbps ?? null) &&
        (prev.dualTierActive ?? false) === (swarmStats.dualTierActive ?? false) &&
        (prev.qualityPriority ?? false) === (swarmStats.qualityPriority ?? false)
      ) {
        return s;
      }
      return { swarmStats };
    }),
  setNatBlocked: (natBlocked) => set({ natBlocked }),
  setFailoverNotice: (failoverNotice) => set({ failoverNotice }),
  setBufferedAheadMs: (bufferedAheadMs) =>
    set({ bufferedAheadMs: Number.isFinite(bufferedAheadMs) ? Math.max(0, bufferedAheadMs) : 0 }),
  setBitrateKbps: (bitrateKbps) =>
    set({ bitrateKbps: Number.isFinite(bitrateKbps) ? Math.max(0, bitrateKbps) : 0 }),
  setBigSeekPendingSecs: (bigSeekPendingSecs) => set({ bigSeekPendingSecs }),
  setStreamRequestFrom: (streamRequestFrom) => {
    const clean = streamRequestFrom?.trim() || null;
    if (!clean) {
      set({
        streamRequestFrom: null,
        streamRequestRequesters: [],
        streamRequestReceivedAtMs: null,
      });
      return;
    }
    set({
      streamRequestFrom: clean,
      streamRequestRequesters: [clean],
      streamRequestReceivedAtMs: Date.now(),
    });
  },
  recordIncomingStreamRequest: (username, nowMs = Date.now()) => {
    const clean = username.trim();
    if (!clean) return { accepted: false, playChime: false };
    const s = get();
    if (s.streamRequestSnoozedUntilMs !== null && nowMs < s.streamRequestSnoozedUntilMs) {
      return { accepted: false, playChime: false };
    }
    const cleanLower = clean.toLowerCase();
    const exists = s.streamRequestRequesters.some((r) => r.toLowerCase() === cleanLower);
    const nextList = exists
      ? s.streamRequestRequesters
      : [...s.streamRequestRequesters, clean].slice(0, 8);
    const playChime =
      s.streamRequestLastChimeAtMs === null ||
      nowMs - s.streamRequestLastChimeAtMs >= STREAM_REQUEST_CHIME_THROTTLE_MS;
    set({
      streamRequestFrom: nextList[0] ?? clean,
      streamRequestRequesters: nextList,
      streamRequestReceivedAtMs: nowMs,
      ...(playChime ? { streamRequestLastChimeAtMs: nowMs } : {}),
    });
    return { accepted: true, playChime };
  },
  dismissStreamRequest: (snoozeMs = STREAM_REQUEST_SNOOZE_MS) =>
    set({
      streamRequestFrom: null,
      streamRequestRequesters: [],
      streamRequestReceivedAtMs: null,
      streamRequestSnoozedUntilMs: snoozeMs > 0 ? Date.now() + snoozeMs : null,
    }),
  expireStreamRequest: () =>
    set({
      streamRequestFrom: null,
      streamRequestRequesters: [],
      streamRequestReceivedAtMs: null,
    }),
  markStreamRequestPending: () => {
    const now = Date.now();
    set({
      autoJoinRequestedAtMs: now,
      streamRequestCooldownUntilMs: now + STREAM_REQUEST_COOLDOWN_MS,
    });
  },
  clearStreamRequestPending: () => set({ autoJoinRequestedAtMs: null }),
  setIsBufferingOverlay: (isBufferingOverlay) => set({ isBufferingOverlay }),
  setShaderCasFsr: (shaderCasFsr, isUserAction = true) =>
    set((s) => ({
      shaderCasFsr,
      shaderCasUserOverride: isUserAction ? true : s.shaderCasUserOverride,
    })),
  setShaderAnime4k: (shaderAnime4k) => set({ shaderAnime4k }),
  setAudioOnlyEmergency: (audioOnlyEmergency) => set({ audioOnlyEmergency }),
  setHwdecFallbackActive: (hwdecFallbackActive) => set({ hwdecFallbackActive }),
  leaveViewer: () =>
    set({
      role: "idle",
      swarmStats: null,
      failoverNotice: null,
      bufferedAheadMs: 0,
      bigSeekPendingSecs: null,
      autoJoinRequestedAtMs: null,
      isBufferingOverlay: false,
      audioOnlyEmergency: false,
      hwdecFallbackActive: false,
      shaderCasUserOverride: false,
    }),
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
      streamRequestRequesters: [],
      streamRequestReceivedAtMs: null,
      streamRequestSnoozedUntilMs: null,
      streamRequestLastChimeAtMs: null,
      autoJoinRequestedAtMs: null,
      streamRequestCooldownUntilMs: null,
      isBufferingOverlay: false,
      audioOnlyEmergency: false,
      hwdecFallbackActive: false,
      shaderCasUserOverride: false,
      qualityPriority: false,
    }),
}));
