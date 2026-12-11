import { create } from "zustand";
import { onFreezeFrameInvalidated } from "../lib/freezeFrameLifecycle";
import {
  clearLastCleanFreezeFrame,
  type AspectMode,
  type MpvBackdropFrame,
  type MpvTrack,
} from "../lib/mpv";

export interface FeedbackBadge {
  id: number;
  text: string;
}

export interface SeekCueBadge {
  id: number;
  direction: "back" | "forward";
  deltaSecs: number;
  actor: string | null;
  step: number;
}

interface PlayerState {
  paused: boolean;
  positionSecs: number;
  durationSecs: number;
  volume: number;
  muted: boolean;
  dialogueBoost: boolean;
  audioDelaySecs: number;
  speed: number;
  looping: boolean;
  aspectMode: AspectMode;
  loaded: boolean;
  engineSurfaceVisible: boolean;
  frozenFrame: MpvBackdropFrame | null;
  endedAtEof: boolean;
  isFullscreen: boolean;
  playerError: string | null;
  tracks: MpvTrack[];
  detectedSubLangs: Record<number, string>;
  feedback: FeedbackBadge | null;
  seekCue: SeekCueBadge | null;
  setPaused: (paused: boolean) => void;
  setPositionSecs: (pos: number) => void;
  setDurationSecs: (dur: number) => void;
  setVolume: (vol: number) => void;
  setMuted: (muted: boolean) => void;
  setDialogueBoost: (enabled: boolean) => void;
  setAudioDelaySecs: (delaySecs: number) => void;
  setSpeed: (speed: number) => void;
  setLooping: (looping: boolean) => void;
  setAspectMode: (aspect: AspectMode) => void;
  setLoaded: (loaded: boolean) => void;
  setEngineSurfaceVisible: (visible: boolean) => void;
  setFrozenFrame: (frame: MpvBackdropFrame | null) => void;
  setEndedAtEof: (ended: boolean) => void;
  setIsFullscreen: (fs: boolean) => void;
  setPlayerError: (err: string | null) => void;
  setTracks: (tracks: MpvTrack[]) => void;
  mergeDetectedSubLangs: (entries: ReadonlyArray<{ trackId: number; lang: string }>) => void;
  flashFeedback: (text: string) => void;
  clearFeedback: () => void;
  flashSeekCue: (payload: { direction: "back" | "forward"; deltaSecs: number; actor?: string | null }) => void;
  clearSeekCue: () => void;
  hydrateFromStorage: () => void;
  resetForNewFile: () => void;
  reset: () => void;
}

let feedbackSeq = 1;
let feedbackTimer: ReturnType<typeof setTimeout> | null = null;
let seekCueSeq = 1;
let seekCueTimer: ReturnType<typeof setTimeout> | null = null;

function readPlayerStorage(key: string): string | null {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(key);
    }
  } catch {
    // Ignore storage read restrictions
  }
  return null;
}

function writePlayerStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage write restrictions
  }
}

function readPlayerVolumeStorage(): number {
  const raw = readPlayerStorage("ep.player.volume");
  if (raw === null) return 100;
  const num = Number(raw);
  if (!Number.isFinite(num)) return 100;
  return Math.max(0, Math.min(130, Math.round(num)));
}

function readPlayerMutedStorage(): boolean {
  return readPlayerStorage("ep.player.muted") === "true";
}

function readPlayerAspectStorage(): AspectMode {
  const raw = readPlayerStorage("ep.player.aspectMode");
  if (raw === "auto" || raw === "16:9" || raw === "4:3" || raw === "fill") {
    return raw;
  }
  return "auto";
}

function readDialogueBoostStorage(): boolean {
  return readPlayerStorage("ep.dialogueBoost") === "true";
}

function writeDialogueBoostStorage(enabled: boolean): void {
  writePlayerStorage("ep.dialogueBoost", enabled ? "true" : "false");
}

export const usePlayerStore = create<PlayerState>((set) => ({
  paused: true,
  positionSecs: 0,
  durationSecs: 0,
  volume: readPlayerVolumeStorage(),
  muted: readPlayerMutedStorage(),
  dialogueBoost: readDialogueBoostStorage(),
  audioDelaySecs: 0,
  speed: 1.0,
  looping: false,
  aspectMode: readPlayerAspectStorage(),
  loaded: false,
  engineSurfaceVisible: false,
  frozenFrame: null,
  endedAtEof: false,
  isFullscreen: false,
  playerError: null,
  tracks: [],
  detectedSubLangs: {},
  feedback: null,
  seekCue: null,

  setPaused: (paused) =>
    set((state) => ({
      paused,
      endedAtEof: paused ? state.endedAtEof : false,
    })),
  setPositionSecs: (positionSecs) => set({ positionSecs }),
  setDurationSecs: (durationSecs) => set({ durationSecs }),
  setVolume: (volume) => {
    const clean = Math.max(0, Math.min(130, Math.round(volume)));
    writePlayerStorage("ep.player.volume", String(clean));
    set({ volume: clean });
  },
  setMuted: (muted) => {
    writePlayerStorage("ep.player.muted", muted ? "true" : "false");
    set({ muted });
  },
  setDialogueBoost: (dialogueBoost) => {
    writeDialogueBoostStorage(dialogueBoost);
    set({ dialogueBoost });
  },
  setAudioDelaySecs: (audioDelaySecs) =>
    set({ audioDelaySecs: Math.max(-10, Math.min(10, Math.round(audioDelaySecs * 1000) / 1000)) }),
  setSpeed: (speed) => set({ speed }),
  setLooping: (looping) => set({ looping }),
  setAspectMode: (aspectMode) => {
    writePlayerStorage("ep.player.aspectMode", aspectMode);
    set({ aspectMode });
  },
  setLoaded: (loaded) => set({ loaded }),
  setEngineSurfaceVisible: (engineSurfaceVisible) => set({ engineSurfaceVisible }),
  setFrozenFrame: (frozenFrame) => set({ frozenFrame }),
  setEndedAtEof: (endedAtEof) => set({ endedAtEof }),
  setIsFullscreen: (isFullscreen) => set({ isFullscreen }),
  setPlayerError: (playerError) => set({ playerError }),
  setTracks: (tracks) => set({ tracks }),
  mergeDetectedSubLangs: (entries) =>
    set((state) => {
      if (entries.length === 0) return state;
      const next = { ...state.detectedSubLangs };
      let changed = false;
      for (const entry of entries) {
        if (entry.lang && next[entry.trackId] !== entry.lang) {
          next[entry.trackId] = entry.lang;
          changed = true;
        }
      }
      return changed ? { detectedSubLangs: next } : state;
    }),

  flashFeedback: (text) => {
    if (feedbackTimer) {
      clearTimeout(feedbackTimer);
    }
    const id = feedbackSeq++;
    set({ feedback: { id, text } });
    feedbackTimer = setTimeout(() => {
      feedbackTimer = null;
      set((s) => (s.feedback?.id === id ? { feedback: null } : {}));
    }, 1500);
  },

  clearFeedback: () => {
    if (feedbackTimer) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
    set({ feedback: null });
  },

  flashSeekCue: ({ direction, deltaSecs, actor = null }) => {
    if (seekCueTimer) {
      clearTimeout(seekCueTimer);
    }
    const id = seekCueSeq++;
    const normalizedActor = actor?.trim() ? actor.trim() : null;
    set((s) => {
      const sameRun =
        s.seekCue &&
        s.seekCue.direction === direction &&
        s.seekCue.actor === normalizedActor;
      const accumulated = sameRun && s.seekCue
        ? s.seekCue.deltaSecs + deltaSecs
        : deltaSecs;
      return {
        seekCue: {
          id,
          direction,
          deltaSecs: accumulated,
          actor: normalizedActor,
          step: sameRun && s.seekCue ? s.seekCue.step + 1 : 1,
        },
      };
    });
    seekCueTimer = setTimeout(() => {
      seekCueTimer = null;
      set((s) => (s.seekCue?.id === id ? { seekCue: null } : {}));
    }, 1250);
  },

  clearSeekCue: () => {
    if (seekCueTimer) {
      clearTimeout(seekCueTimer);
      seekCueTimer = null;
    }
    set({ seekCue: null });
  },

  hydrateFromStorage: () => {
    set({
      volume: readPlayerVolumeStorage(),
      muted: readPlayerMutedStorage(),
      dialogueBoost: readDialogueBoostStorage(),
      aspectMode: readPlayerAspectStorage(),
    });
  },

  resetForNewFile: () => {
    clearLastCleanFreezeFrame();
    if (seekCueTimer) {
      clearTimeout(seekCueTimer);
      seekCueTimer = null;
    }
    set({
      paused: true,
      positionSecs: 0,
      durationSecs: 0,
      audioDelaySecs: 0,
      speed: 1.0,
      looping: false,
      loaded: false,
      engineSurfaceVisible: false,
      frozenFrame: null,
      endedAtEof: false,
      playerError: null,
      tracks: [],
      detectedSubLangs: {},
      seekCue: null,
    });
  },

  reset: () => {
    clearLastCleanFreezeFrame();
    if (seekCueTimer) {
      clearTimeout(seekCueTimer);
      seekCueTimer = null;
    }
    set({
      paused: true,
      positionSecs: 0,
      durationSecs: 0,
      audioDelaySecs: 0,
      speed: 1.0,
      looping: false,
      loaded: false,
      engineSurfaceVisible: false,
      frozenFrame: null,
      endedAtEof: false,
      isFullscreen: false,
      playerError: null,
      tracks: [],
      detectedSubLangs: {},
      feedback: null,
      seekCue: null,
    });
  },
}));

onFreezeFrameInvalidated((closedFrame) => {
  usePlayerStore.setState((state) => {
    const cur = state.frozenFrame;
    if (!cur) return state;
    if (cur === closedFrame || (closedFrame.bitmap && cur.bitmap === closedFrame.bitmap)) {
      return { frozenFrame: null };
    }
    return state;
  });
});
