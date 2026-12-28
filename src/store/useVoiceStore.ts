import { create } from "zustand";
import {
  voiceLeave,
  voiceSetConfig,
  voiceSetDeafen,
  voiceSetMute,
  voiceSetPeerVolume,
  type DiagnosticCaptureResultDto,
  type VoiceCalibrationPayload,
  type VoiceConfigDto,
  type VoiceDeviceListDto,
  type VoiceDuckingMode,
  type VoiceEngineMode,
  type VoiceHotkeyScope,
  type VoiceInputMode,
  type VoiceNoiseMode,
  type VoicePeerRosterDto,
  type VoiceStatusPayload,
} from "../lib/voice";
import {
  clampPeerVoiceVolume,
  migrateLegacyPeerOverride,
  resolveBackendPeerSyncEntries,
  resolvePeerVoiceOverride,
  sanitizePeerOverridesMap,
  setPeerVoiceOverrideEntry,
  type PeerVoiceOverride,
} from "../lib/voicePeerOverrides";
import { useAppStore } from "./useAppStore";

export type { PeerVoiceOverride };

export interface MicCueBadge {
  id: number;
  muted: boolean;
  step: number;
}

let micCueSeq = 0;
let micCueTimer: ReturnType<typeof setTimeout> | null = null;

function readStorage(key: string, fallback: string): string {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(key) ?? fallback;
    }
  } catch {
    // Ignore storage read restrictions
  }
  return fallback;
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage write restrictions
  }
}

function readNum(key: string, fallback: number, min: number, max: number): number {
  const parsed = Number(readStorage(key, String(fallback)));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function hasStorageKey(key: string): boolean {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(key) !== null;
    }
  } catch {
    // Ignore storage read restrictions
  }
  return false;
}

function readPeerOverrides(): Record<string, PeerVoiceOverride> {
  try {
    const raw = readStorage("ep.voice.peerVolumes", "{}");
    return sanitizePeerOverridesMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function clampPeerVolume(volume: number): number {
  return clampPeerVoiceVolume(volume);
}

export function clampMasterVolume(volume: number): number {
  return clampPeerVolume(volume);
}

export function clampSensitivityDb(db: number): number {
  if (!Number.isFinite(db)) return -42;
  return Math.max(-75, Math.min(0, Math.round(db)));
}

export function computeEffectiveMpvVolume(userVolume: number, duckFactor: number): number {
  const safeUser = Number.isFinite(userVolume) ? Math.max(0, Math.min(130, userVolume)) : 100;
  const safeDuck = Number.isFinite(duckFactor) ? Math.max(0, Math.min(1, duckFactor)) : 1;
  return Math.max(0, Math.min(130, safeUser * safeDuck));
}

const initialInputMode = ((): VoiceInputMode => {
  const raw = readStorage("ep.voice.inputMode", "vad");
  return raw === "ptt" ? "ptt" : "vad";
})();

const initialNoiseMode = ((): VoiceNoiseMode => {
  const raw = readStorage("ep.voice.noiseMode", "balanced");
  return raw === "off" || raw === "strong" ? raw : "balanced";
})();

const initialDuckingMode = ((): VoiceDuckingMode => {
  const raw = readStorage("ep.voice.duckingMode", "subtle");
  return raw === "off" || raw === "strong" ? raw : "subtle";
})();

const initialHotkeyScope = ((): VoiceHotkeyScope => {
  const raw = readStorage("ep.voice.hotkeyScope", "global");
  return raw === "focused" ? "focused" : "global";
})();

const initialEngineMode = ((): VoiceEngineMode => {
  const raw = readStorage("ep.voice.engineMode", "aura");
  return raw === "classic" ? "classic" : "aura";
})();

interface VoiceState {
  // Persisted audio config
  voiceEnabled: boolean;
  inputDevice: string;
  outputDevice: string;
  inputMode: VoiceInputMode;
  pttVk: number;
  pttMod: number;
  muteVk: number;
  muteMod: number;
  deafenVk: number;
  deafenMod: number;
  hotkeyScope: VoiceHotkeyScope;
  sensitivityDb: number;
  autoSensitivity: boolean;
  noiseMode: VoiceNoiseMode;
  compressionEnabled: boolean;
  duckingMode: VoiceDuckingMode;
  cinemaTightGate: boolean;
  noisyRoomMode: boolean;
  spatialPan: boolean;
  echoGuardEnabled: boolean;
  aecEnabled: boolean;
  engineMode: VoiceEngineMode;
  useWindowsCommAec: boolean;
  allowRelayForOthers: boolean;
  allowRelayedVoice: boolean;
  dataSaverMode: boolean;
  masterVolume: number;
  peerOverrides: Record<string, PeerVoiceOverride>;

  // Live session state
  joined: boolean;
  joining: boolean;
  muted: boolean;
  deafened: boolean;
  preDeafenMuted: boolean;
  pttActive: boolean;
  micTestActive: boolean;
  calibration: VoiceCalibrationPayload | null;
  streamStatus: string;
  streamError: string | null;
  speakerLeakDetected: boolean;
  bluetoothHfpDropped: boolean;
  lowBandwidthWarning: boolean;
  windowsCommAecActive: boolean;
  aecBackend: string;
  localLevelDb: number;
  localSpeechProb: number;
  localGateOpen: boolean;
  localSpeaking: boolean;
  speakingPeers: string[];
  roster: VoicePeerRosterDto[];
  rosterGen: number;
  devices: VoiceDeviceListDto | null;
  micCue: MicCueBadge | null;
  diagCaptureRecording: boolean;
  diagCaptureResult: DiagnosticCaptureResultDto | null;
  btConfirmPending: boolean;

  // Actions
  setJoined: (joined: boolean) => void;
  setJoining: (joining: boolean) => void;
  setBtConfirmPending: (pending: boolean) => void;
  setMuted: (muted: boolean) => void;
  setDeafened: (deafened: boolean) => void;
  applyLocalState: (
    muted: boolean,
    deafened: boolean,
    pttActive?: boolean,
    preDeafenMuted?: boolean,
  ) => void;
  flashMicCue: (muted: boolean) => void;
  clearMicCue: () => void;
  setMicTestActive: (active: boolean) => void;
  setCalibration: (cal: VoiceCalibrationPayload | null) => void;
  applyStatusPayload: (status: VoiceStatusPayload) => void;
  setLocalLevel: (db: number, speechProb: number, gateOpen: boolean, speaking?: boolean) => void;
  setSpeakingPeers: (speakers: string[]) => void;
  setRoster: (roster: VoicePeerRosterDto[]) => void;
  clearRoster: () => void;
  setDevices: (devices: VoiceDeviceListDto | null) => void;
  setDiagCaptureRecording: (recording: boolean) => void;
  setDiagCaptureResult: (result: DiagnosticCaptureResultDto | null) => void;
  updateConfig: (patch: Partial<VoiceConfigDto>) => void;
  setPeerVolume: (username: string, volume: number, muted: boolean) => void;
  syncPeerIdentity: (username: string, watcherId: string) => void;
  toConfigDto: () => VoiceConfigDto;
  syncAllPeerVolumesToBackend: () => void;
  hydrateFromStorage: () => void;
  resetSession: () => void;
}

function buildConfigDto(s: VoiceState): VoiceConfigDto {
  return {
    voiceEnabled: s.voiceEnabled,
    inputDevice: s.inputDevice,
    outputDevice: s.outputDevice,
    inputMode: s.inputMode,
    pttVk: s.pttVk,
    pttMod: s.pttMod,
    muteVk: s.muteVk,
    muteMod: s.muteMod,
    deafenVk: s.deafenVk,
    deafenMod: s.deafenMod,
    hotkeyScope: s.hotkeyScope,
    sensitivityDb: s.sensitivityDb,
    autoSensitivity: s.autoSensitivity,
    noiseMode: s.noiseMode,
    compressionEnabled: s.compressionEnabled,
    duckingMode: s.duckingMode,
    cinemaTightGate: s.cinemaTightGate,
    noisyRoomMode: s.noisyRoomMode,
    spatialPan: s.spatialPan,
    echoGuardEnabled: s.echoGuardEnabled,
    aecEnabled: s.aecEnabled,
    engineMode: s.engineMode,
    useWindowsCommAec: s.useWindowsCommAec,
    allowRelayForOthers: s.allowRelayForOthers,
    allowRelayedVoice: s.allowRelayedVoice,
    dataSaverMode: s.dataSaverMode,
    masterVolume: s.masterVolume,
  };
}

export const useVoiceStore = create<VoiceState>((set, get) => ({
  voiceEnabled: readStorage("ep.voice.enabled", "true") !== "false",
  inputDevice: readStorage("ep.voice.inputDevice", "default"),
  outputDevice: readStorage("ep.voice.outputDevice", "default"),
  inputMode: initialInputMode,
  pttVk: readNum("ep.voice.pttVk", 0x77, 0, 255),
  pttMod: readNum("ep.voice.pttMod", 0, 0, 7),
  muteVk: hasStorageKey("ep.voice.muteVk") ? readNum("ep.voice.muteVk", 0, 0, 255) : 0x4d,
  muteMod: hasStorageKey("ep.voice.muteMod") ? readNum("ep.voice.muteMod", 0, 0, 7) : 5,
  deafenVk: hasStorageKey("ep.voice.deafenVk") ? readNum("ep.voice.deafenVk", 0, 0, 255) : 0x44,
  deafenMod: hasStorageKey("ep.voice.deafenMod") ? readNum("ep.voice.deafenMod", 0, 0, 7) : 5,
  hotkeyScope: initialHotkeyScope,
  sensitivityDb: clampSensitivityDb(readNum("ep.voice.sensitivityDb", -50, -75, 0)),
  autoSensitivity: readStorage("ep.voice.autoSensitivity", "true") !== "false",
  noiseMode: initialNoiseMode,
  compressionEnabled: readStorage("ep.voice.compression", "true") !== "false",
  duckingMode: initialDuckingMode,
  cinemaTightGate: readStorage("ep.voice.cinemaTightGate", "true") !== "false",
  noisyRoomMode: readStorage("ep.voice.noisyRoomMode", "false") === "true",
  spatialPan: readStorage("ep.voice.spatialPan", "false") === "true",
  echoGuardEnabled: readStorage("ep.voice.echoGuard", "true") !== "false",
  aecEnabled: readStorage("ep.voice.aecEnabled", "true") !== "false",
  engineMode: initialEngineMode,
  useWindowsCommAec: readStorage("ep.voice.useWindowsCommAec.v2", "true") !== "false",
  allowRelayForOthers: readStorage("ep.voice.allowRelayForOthers", "true") !== "false",
  allowRelayedVoice: readStorage("ep.voice.allowRelayedVoice", "true") !== "false",
  dataSaverMode: readStorage("ep.voice.dataSaverMode", "false") === "true",
  masterVolume: clampMasterVolume(readNum("ep.voice.masterVolume", 1.0, 0.0, 2.0)),
  peerOverrides: readPeerOverrides(),

  joined: false,
  joining: false,
  muted: false,
  deafened: false,
  preDeafenMuted: false,
  pttActive: false,
  micTestActive: false,
  calibration: null,
  streamStatus: "idle",
  streamError: null,
  speakerLeakDetected: false,
  bluetoothHfpDropped: false,
  lowBandwidthWarning: false,
  windowsCommAecActive: false,
  aecBackend: "none",
  localLevelDb: -90,
  localSpeechProb: 0,
  localGateOpen: false,
  localSpeaking: false,
  speakingPeers: [],
  roster: [],
  rosterGen: 0,
  devices: null,
  micCue: null,
  diagCaptureRecording: false,
  diagCaptureResult: null,
  btConfirmPending: false,

  setJoined: (joined) => set({ joined, joining: false, btConfirmPending: false }),
  setJoining: (joining) => set({ joining }),
  setBtConfirmPending: (btConfirmPending) => set({ btConfirmPending }),
  setMuted: (muted) => {
    const prev = get();
    const prevMuted = prev.muted;
    const prevDeafened = prev.deafened;
    const prevPreDeafenMuted = prev.preDeafenMuted;
    set((s) => {
      const clearingDeafen = !muted && s.deafened;
      return {
        muted,
        deafened: clearingDeafen ? false : s.deafened,
        preDeafenMuted: clearingDeafen ? false : !s.deafened ? muted : s.preDeafenMuted,
      };
    });
    void voiceSetMute(muted).catch(() => {
      set({ muted: prevMuted, deafened: prevDeafened, preDeafenMuted: prevPreDeafenMuted });
    });
  },
  setDeafened: (deafened) => {
    const prev = get();
    const prevMuted = prev.muted;
    const prevDeafened = prev.deafened;
    const prevPreDeafenMuted = prev.preDeafenMuted;
    set((s) => {
      if (deafened === s.deafened) return s;
      if (deafened) {
        return {
          deafened: true,
          preDeafenMuted: s.muted,
          muted: true,
        };
      }
      return {
        deafened: false,
        muted: s.preDeafenMuted,
      };
    });
    void voiceSetDeafen(deafened).catch(() => {
      set({ muted: prevMuted, deafened: prevDeafened, preDeafenMuted: prevPreDeafenMuted });
    });
  },
  applyLocalState: (muted, deafened, pttActive, preDeafenMuted) =>
    set((s) => ({
      muted,
      deafened,
      pttActive: typeof pttActive === "boolean" ? pttActive : s.pttActive,
      preDeafenMuted:
        typeof preDeafenMuted === "boolean"
          ? preDeafenMuted
          : !deafened
            ? muted
            : s.preDeafenMuted,
    })),
  flashMicCue: (muted) => {
    micCueSeq += 1;
    const seq = micCueSeq;
    if (micCueTimer) {
      clearTimeout(micCueTimer);
      micCueTimer = null;
    }
    set((s) => ({
      micCue: {
        id: seq,
        muted,
        step: s.micCue ? s.micCue.step + 1 : 1,
      },
    }));
    micCueTimer = setTimeout(() => {
      micCueTimer = null;
      set((s) => (s.micCue?.id === seq ? { micCue: null } : s));
    }, 1250);
  },
  clearMicCue: () => {
    if (micCueTimer) {
      clearTimeout(micCueTimer);
      micCueTimer = null;
    }
    set({ micCue: null });
  },
  setMicTestActive: (micTestActive) => set({ micTestActive }),
  setCalibration: (calibration) => set({ calibration }),
  applyStatusPayload: (status) =>
    set({
      streamStatus: status.streamStatus,
      streamError: status.streamError,
      speakerLeakDetected: status.speakerLeakDetected,
      bluetoothHfpDropped: status.bluetoothHfpDropped,
      lowBandwidthWarning: status.lowBandwidthWarning,
      windowsCommAecActive: status.windowsCommAecActive,
      aecBackend: status.aecBackend,
    }),
  setLocalLevel: (localLevelDb, localSpeechProb, localGateOpen, localSpeaking) =>
    set({
      localLevelDb,
      localSpeechProb,
      localGateOpen,
      localSpeaking: localSpeaking ?? localGateOpen,
    }),
  setSpeakingPeers: (speakingPeers) =>
    set((s) => {
      if (
        s.speakingPeers.length === speakingPeers.length &&
        s.speakingPeers.every((p, i) => p === speakingPeers[i])
      ) {
        return s;
      }
      return { speakingPeers };
    }),
  setRoster: (roster) =>
    set((s) => {
      if (
        s.roster.length === roster.length &&
        s.roster.every((a, i) => {
          const b = roster[i];
          return (
            a.username === b.username &&
            a.voiceId === b.voiceId &&
            a.epoch === b.epoch &&
            a.inVoice === b.inVoice &&
            a.muted === b.muted &&
            a.deafened === b.deafened &&
            a.transport === b.transport &&
            a.relayVia === b.relayVia &&
            a.rttMs === b.rttMs &&
            a.lossPct === b.lossPct &&
            a.jitterMs === b.jitterMs &&
            a.bitrateKbps === b.bitrateKbps &&
            a.qualityBars === b.qualityBars &&
            a.healthReason === b.healthReason &&
            a.healthFix === b.healthFix
          );
        })
      ) {
        return { rosterGen: s.rosterGen + 1 };
      }
      return { roster, rosterGen: s.rosterGen + 1 };
    }),
  clearRoster: () => set((s) => ({ roster: [], speakingPeers: [], rosterGen: s.rosterGen + 1 })),
  setDevices: (devices) => set({ devices }),
  setDiagCaptureRecording: (diagCaptureRecording) => set({ diagCaptureRecording }),
  setDiagCaptureResult: (diagCaptureResult) => set({ diagCaptureResult }),

  updateConfig: (patch) => {
    const wasEnabled = get().voiceEnabled;
    set((s) => {
      const next: VoiceState = { ...s, ...patch };
      if (patch.sensitivityDb !== undefined) {
        next.sensitivityDb = clampSensitivityDb(patch.sensitivityDb);
      }
      if (patch.masterVolume !== undefined) {
        next.masterVolume = clampMasterVolume(patch.masterVolume);
      }
      if (patch.voiceEnabled !== undefined) writeStorage("ep.voice.enabled", next.voiceEnabled ? "true" : "false");
      if (patch.inputDevice !== undefined) writeStorage("ep.voice.inputDevice", next.inputDevice);
      if (patch.outputDevice !== undefined) writeStorage("ep.voice.outputDevice", next.outputDevice);
      if (patch.inputMode !== undefined) writeStorage("ep.voice.inputMode", next.inputMode);
      if (patch.pttVk !== undefined) writeStorage("ep.voice.pttVk", String(next.pttVk));
      if (patch.pttMod !== undefined) writeStorage("ep.voice.pttMod", String(next.pttMod));
      if (patch.muteVk !== undefined) writeStorage("ep.voice.muteVk", String(next.muteVk));
      if (patch.muteMod !== undefined) writeStorage("ep.voice.muteMod", String(next.muteMod));
      if (patch.deafenVk !== undefined) writeStorage("ep.voice.deafenVk", String(next.deafenVk));
      if (patch.deafenMod !== undefined) writeStorage("ep.voice.deafenMod", String(next.deafenMod));
      if (patch.hotkeyScope !== undefined) writeStorage("ep.voice.hotkeyScope", next.hotkeyScope);
      if (patch.sensitivityDb !== undefined) writeStorage("ep.voice.sensitivityDb", String(next.sensitivityDb));
      if (patch.autoSensitivity !== undefined) writeStorage("ep.voice.autoSensitivity", next.autoSensitivity ? "true" : "false");
      if (patch.noiseMode !== undefined) writeStorage("ep.voice.noiseMode", next.noiseMode);
      if (patch.compressionEnabled !== undefined) writeStorage("ep.voice.compression", next.compressionEnabled ? "true" : "false");
      if (patch.duckingMode !== undefined) writeStorage("ep.voice.duckingMode", next.duckingMode);
      if (patch.cinemaTightGate !== undefined) writeStorage("ep.voice.cinemaTightGate", next.cinemaTightGate ? "true" : "false");
      if (patch.noisyRoomMode !== undefined) writeStorage("ep.voice.noisyRoomMode", next.noisyRoomMode ? "true" : "false");
      if (patch.spatialPan !== undefined) writeStorage("ep.voice.spatialPan", next.spatialPan ? "true" : "false");
      if (patch.echoGuardEnabled !== undefined) writeStorage("ep.voice.echoGuard", next.echoGuardEnabled ? "true" : "false");
      if (patch.aecEnabled !== undefined) writeStorage("ep.voice.aecEnabled", next.aecEnabled ? "true" : "false");
      if (patch.engineMode !== undefined) writeStorage("ep.voice.engineMode", next.engineMode);
      if (patch.useWindowsCommAec !== undefined) writeStorage("ep.voice.useWindowsCommAec.v2", next.useWindowsCommAec ? "true" : "false");
      if (patch.allowRelayForOthers !== undefined) writeStorage("ep.voice.allowRelayForOthers", next.allowRelayForOthers ? "true" : "false");
      if (patch.allowRelayedVoice !== undefined) writeStorage("ep.voice.allowRelayedVoice", next.allowRelayedVoice ? "true" : "false");
      if (patch.dataSaverMode !== undefined) writeStorage("ep.voice.dataSaverMode", next.dataSaverMode ? "true" : "false");
      if (patch.masterVolume !== undefined) writeStorage("ep.voice.masterVolume", String(next.masterVolume));
      return next;
    });
    if (wasEnabled && patch.voiceEnabled === false) {
      if (get().joined) {
        void voiceLeave().catch(() => undefined);
      }
      get().resetSession();
    }
    void voiceSetConfig(buildConfigDto(get())).catch(() => undefined);
  },

  setPeerVolume: (username, volume, muted) => {
    const cleanUser = username.trim();
    if (!cleanUser) return;
    const cleanVol = clampPeerVolume(volume);
    const peerWatcherIds = useAppStore.getState().peerWatcherIds;
    set((s) => {
      const next = setPeerVoiceOverrideEntry(
        s.peerOverrides,
        cleanUser,
        cleanVol,
        muted,
        peerWatcherIds,
      );
      writeStorage("ep.voice.peerVolumes", JSON.stringify(next));
      return { peerOverrides: next };
    });
    void voiceSetPeerVolume(cleanUser, cleanVol, muted).catch(() => undefined);
  },

  syncPeerIdentity: (username, watcherId) => {
    const cleanUser = username.trim();
    const cleanId = watcherId.trim().toLowerCase();
    if (!cleanUser || !cleanId) return;
    let migratedOv: PeerVoiceOverride | undefined;
    set((s) => {
      const res = migrateLegacyPeerOverride(s.peerOverrides, cleanUser, cleanId);
      if (res.changed) {
        migratedOv = res.promoted;
        writeStorage("ep.voice.peerVolumes", JSON.stringify(res.next));
        return { peerOverrides: res.next };
      }
      migratedOv = resolvePeerVoiceOverride(s.peerOverrides, cleanUser, {
        [cleanUser.toLowerCase()]: cleanId,
      });
      return s;
    });
    const ov =
      migratedOv ??
      resolvePeerVoiceOverride(get().peerOverrides, cleanUser, {
        [cleanUser.toLowerCase()]: cleanId,
      });
    if (ov.muted || ov.volume !== 1.0) {
      void voiceSetPeerVolume(cleanUser, ov.volume, ov.muted).catch(() => undefined);
    }
  },

  toConfigDto: () => buildConfigDto(get()),

  syncAllPeerVolumesToBackend: () => {
    const entries = resolveBackendPeerSyncEntries(
      get().peerOverrides,
      useAppStore.getState().peerWatcherIds,
    );
    for (const { username, volume, muted } of entries) {
      void voiceSetPeerVolume(username, volume, muted).catch(() => undefined);
    }
  },

  hydrateFromStorage: () => {
    const rawInputMode = readStorage("ep.voice.inputMode", "vad");
    const rawNoiseMode = readStorage("ep.voice.noiseMode", "balanced");
    const rawDuckingMode = readStorage("ep.voice.duckingMode", "subtle");
    const rawHotkeyScope = readStorage("ep.voice.hotkeyScope", "global");
    const rawEngineMode = readStorage("ep.voice.engineMode", "aura");

    set({
      voiceEnabled: readStorage("ep.voice.enabled", "true") !== "false",
      inputDevice: readStorage("ep.voice.inputDevice", "default"),
      outputDevice: readStorage("ep.voice.outputDevice", "default"),
      inputMode: rawInputMode === "ptt" ? "ptt" : "vad",
      pttVk: readNum("ep.voice.pttVk", 0x77, 0, 255),
      pttMod: readNum("ep.voice.pttMod", 0, 0, 7),
      muteVk: hasStorageKey("ep.voice.muteVk") ? readNum("ep.voice.muteVk", 0, 0, 255) : 0x4d,
      muteMod: hasStorageKey("ep.voice.muteMod") ? readNum("ep.voice.muteMod", 0, 0, 7) : 5,
      deafenVk: hasStorageKey("ep.voice.deafenVk") ? readNum("ep.voice.deafenVk", 0, 0, 255) : 0x44,
      deafenMod: hasStorageKey("ep.voice.deafenMod") ? readNum("ep.voice.deafenMod", 0, 0, 7) : 5,
      hotkeyScope: rawHotkeyScope === "focused" ? "focused" : "global",
      sensitivityDb: clampSensitivityDb(readNum("ep.voice.sensitivityDb", -50, -75, 0)),
      autoSensitivity: readStorage("ep.voice.autoSensitivity", "true") !== "false",
      noiseMode: rawNoiseMode === "off" || rawNoiseMode === "strong" ? rawNoiseMode : "balanced",
      compressionEnabled: readStorage("ep.voice.compression", "true") !== "false",
      duckingMode: rawDuckingMode === "off" || rawDuckingMode === "strong" ? rawDuckingMode : "subtle",
      cinemaTightGate: readStorage("ep.voice.cinemaTightGate", "true") !== "false",
      noisyRoomMode: readStorage("ep.voice.noisyRoomMode", "false") === "true",
      spatialPan: readStorage("ep.voice.spatialPan", "false") === "true",
      echoGuardEnabled: readStorage("ep.voice.echoGuard", "true") !== "false",
      aecEnabled: readStorage("ep.voice.aecEnabled", "true") !== "false",
      engineMode: rawEngineMode === "classic" ? "classic" : "aura",
      useWindowsCommAec: readStorage("ep.voice.useWindowsCommAec.v2", "true") !== "false",
      allowRelayForOthers: readStorage("ep.voice.allowRelayForOthers", "true") !== "false",
      allowRelayedVoice: readStorage("ep.voice.allowRelayedVoice", "true") !== "false",
      dataSaverMode: readStorage("ep.voice.dataSaverMode", "false") === "true",
      masterVolume: clampMasterVolume(readNum("ep.voice.masterVolume", 1.0, 0.0, 2.0)),
      peerOverrides: readPeerOverrides(),
    });
    if (get().joined) {
      get().syncAllPeerVolumesToBackend();
      void voiceSetConfig(buildConfigDto(get())).catch(() => undefined);
    }
  },

  resetSession: () => {
    if (micCueTimer) {
      clearTimeout(micCueTimer);
      micCueTimer = null;
    }
    set({
      joined: false,
      joining: false,
      btConfirmPending: false,
      muted: false,
      deafened: false,
      preDeafenMuted: false,
      pttActive: false,
      micTestActive: false,
      streamStatus: "idle",
      streamError: null,
      speakerLeakDetected: false,
      bluetoothHfpDropped: false,
      lowBandwidthWarning: false,
      windowsCommAecActive: false,
      aecBackend: "none",
      localLevelDb: -90,
      localSpeechProb: 0,
      localGateOpen: false,
      localSpeaking: false,
      speakingPeers: [],
      roster: [],
      micCue: null,
      calibration: null,
      diagCaptureRecording: false,
    });
  },
}));
