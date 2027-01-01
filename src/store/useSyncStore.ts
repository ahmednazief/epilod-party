import { create } from "zustand";
import {
  sanitizeTimelineTransform,
  type SceneAnchor,
  type TimelineSegment,
  type TimelineTransform,
} from "../lib/sourceAlignment";
import { EMPTY_ROOM_CONTROL } from "../lib/syncController";
import type {
  P2pStatusPayload,
  Participant,
  RoomControlState,
  SyncHealthPayload,
  SyncStatusPayload,
} from "../lib/syncplay";

export function formatRoomDuration(
  sessionStartedAtMs: number | null | undefined,
  nowMs = Date.now(),
): string {
  if (!sessionStartedAtMs || !Number.isFinite(sessionStartedAtMs)) return "00:00";
  const totalSecs = Math.max(0, Math.floor((nowMs - sessionStartedAtMs) / 1000));
  const hours = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

interface SyncState {
  status: SyncStatusPayload;
  participants: Participant[];
  sessionStartedAt: number | null;
  participantJoinedAt: Record<string, number>;
  roomControl: RoomControlState;
  localReady: boolean;
  lastError: string | null;
  serverOverrideNotice: string | null;
  dismissedMismatchSig: string | null;
  undoneMismatchSigs: string[];
  autoFixedMismatchSigs: string[];
  timelineOffsetSecs: number;
  timelineScale: number;
  timelineSegments: TimelineSegment[];
  p2pStatus: P2pStatusPayload | null;
  syncHealth: SyncHealthPayload | null;
  alignMode: boolean;
  alignAnchor1: SceneAnchor | null;
  liveRoomPositionSecs: number;
  liveRoomPaused: boolean;
  partySpeed: number;
  partyBrb: {
    active: boolean;
    by: string;
    durationSecs: number;
    countdownSecs: number;
    endsAtMs: number;
  } | null;
  timelineHighlights: Array<{
    id: string;
    positionSecs: number;
    label: string;
    username: string;
  }>;
  spotPings: Array<{
    id: string;
    sender: string;
    xNorm: number;
    yNorm: number;
    createdAtMs: number;
  }>;
  setStatus: (status: SyncStatusPayload) => void;
  setParticipants: (participants: Participant[]) => void;
  setRoomControl: (roomControl: RoomControlState) => void;
  setLocalReady: (ready: boolean) => void;
  setLastError: (err: string | null) => void;
  setServerOverrideNotice: (notice: string | null) => void;
  setDismissedMismatchSig: (sig: string | null) => void;
  markMismatchSigUndone: (sig: string) => void;
  markMismatchSigAutoFixed: (sig: string) => void;
  setTimelineTransform: (tx: Partial<TimelineTransform>) => void;
  setTimelineSegments: (segments: TimelineSegment[]) => void;
  setP2pStatus: (p2p: P2pStatusPayload | null) => void;
  setSyncHealth: (syncHealth: SyncHealthPayload | null) => void;
  setAlignMode: (enabled: boolean) => void;
  setAlignAnchor1: (anchor: SceneAnchor | null) => void;
  setLiveRoomState: (position: number, paused: boolean) => void;
  setPartySpeed: (speed: number) => void;
  setPartyBrb: (
    brb: {
      active: boolean;
      by: string;
      durationSecs: number;
      countdownSecs: number;
      endsAtMs: number;
    } | null,
  ) => void;
  addTimelineHighlight: (hl: {
    id: string;
    positionSecs: number;
    label: string;
    username: string;
  }) => void;
  clearTimelineHighlights: () => void;
  addSpotPing: (ping: {
    id: string;
    sender: string;
    xNorm: number;
    yNorm: number;
  }) => void;
  pruneSpotPings: (nowMs?: number) => void;
  resetTimelineAlignment: () => void;
  reset: () => void;
}

export const useSyncStore = create<SyncState>((set) => ({
  status: { state: "disconnected" },
  participants: [],
  sessionStartedAt: null,
  participantJoinedAt: {},
  roomControl: { ...EMPTY_ROOM_CONTROL, adminUsernames: [] },
  // Fix 08: never claim Ready before media is loaded
  localReady: false,
  lastError: null,
  serverOverrideNotice: null,
  dismissedMismatchSig: null,
  undoneMismatchSigs: [],
  autoFixedMismatchSigs: [],
  timelineOffsetSecs: 0,
  timelineScale: 1.0,
  timelineSegments: [],
  p2pStatus: null,
  syncHealth: null,
  alignMode: false,
  alignAnchor1: null,
  liveRoomPositionSecs: 0,
  liveRoomPaused: true,
  partySpeed: 1.0,
  partyBrb: null,
  timelineHighlights: [],
  spotPings: [],

  setStatus: (status) => set({ status }),
  setParticipants: (participants) =>
    set((s) => {
      const now = Date.now();
      const nextSessionStartedAt =
        participants.length === 0 ? null : (s.sessionStartedAt ?? now);
      const nextJoinedAt: Record<string, number> = {};
      for (const p of participants) {
        const key = p.username.trim().toLowerCase();
        if (!key) continue;
        nextJoinedAt[key] = s.participantJoinedAt[key] ?? (s.participants.length === 0 ? (nextSessionStartedAt ?? now) : now);
      }
      return {
        participants,
        sessionStartedAt: nextSessionStartedAt,
        participantJoinedAt: nextJoinedAt,
      };
    }),
  setRoomControl: (roomControl) =>
    set((s) => {
      let nextSessionStartedAt = s.sessionStartedAt;
      if (
        typeof roomControl.sessionElapsedMs === "number" &&
        Number.isFinite(roomControl.sessionElapsedMs)
      ) {
        const computed = Date.now() - Math.max(0, roomControl.sessionElapsedMs);
        if (
          nextSessionStartedAt === null ||
          Math.abs(computed - nextSessionStartedAt) > 2500
        ) {
          nextSessionStartedAt = computed;
        }
      }
      return { roomControl, sessionStartedAt: nextSessionStartedAt };
    }),
  setLocalReady: (localReady) => set({ localReady }),
  setLastError: (lastError) => set({ lastError }),
  setServerOverrideNotice: (serverOverrideNotice) => set({ serverOverrideNotice }),
  setDismissedMismatchSig: (dismissedMismatchSig) => set({ dismissedMismatchSig }),
  markMismatchSigUndone: (sig) =>
    set((s) => ({
      undoneMismatchSigs: s.undoneMismatchSigs.includes(sig)
        ? s.undoneMismatchSigs
        : [...s.undoneMismatchSigs, sig],
    })),
  markMismatchSigAutoFixed: (sig) =>
    set((s) => ({
      autoFixedMismatchSigs: s.autoFixedMismatchSigs.includes(sig)
        ? s.autoFixedMismatchSigs
        : [...s.autoFixedMismatchSigs, sig],
    })),
  setTimelineTransform: (tx) =>
    set((s) => {
      const clean = sanitizeTimelineTransform({
        offsetSecs: tx.offsetSecs ?? s.timelineOffsetSecs,
        scale: tx.scale ?? s.timelineScale,
      });
      return {
        timelineOffsetSecs: clean.offsetSecs,
        timelineScale: clean.scale,
      };
    }),
  setTimelineSegments: (timelineSegments) => set({ timelineSegments }),
  setP2pStatus: (p2pStatus) =>
    set((s) => {
      const prev = s.p2pStatus;
      if (prev === p2pStatus) return s;
      if (
        prev &&
        p2pStatus &&
        prev.natMode === p2pStatus.natMode &&
        prev.peers.length === p2pStatus.peers.length &&
        prev.peers.every((a, i) => {
          const b = p2pStatus.peers[i];
          return (
            a.username === b.username &&
            a.transport === b.transport &&
            a.rttMs === b.rttMs &&
            a.autoAlignState === b.autoAlignState &&
            a.summary === b.summary
          );
        })
      ) {
        return s;
      }
      return { p2pStatus };
    }),
  setSyncHealth: (syncHealth) => set({ syncHealth }),
  setAlignMode: (alignMode) => set({ alignMode }),
  setAlignAnchor1: (alignAnchor1) => set({ alignAnchor1 }),
  setLiveRoomState: (liveRoomPositionSecs, liveRoomPaused) =>
    set({
      liveRoomPositionSecs:
        Number.isFinite(liveRoomPositionSecs) && liveRoomPositionSecs >= 0
          ? liveRoomPositionSecs
          : 0,
      liveRoomPaused,
    }),
  setPartySpeed: (speed) =>
    set({
      partySpeed: Number.isFinite(speed) ? Math.min(2.0, Math.max(0.5, speed)) : 1.0,
    }),
  setPartyBrb: (partyBrb) => set({ partyBrb }),
  addTimelineHighlight: (hl) =>
    set((s) => {
      if (s.timelineHighlights.some((h) => h.id === hl.id)) return s;
      const next = [...s.timelineHighlights, hl].slice(-40);
      return { timelineHighlights: next };
    }),
  clearTimelineHighlights: () => set({ timelineHighlights: [] }),
  addSpotPing: (ping) =>
    set((s) => {
      const now = Date.now();
      const kept = s.spotPings.filter((p) => now - p.createdAtMs < 2400).slice(-7);
      return { spotPings: [...kept, { ...ping, createdAtMs: now }] };
    }),
  pruneSpotPings: (nowMs = Date.now()) =>
    set((s) => {
      const kept = s.spotPings.filter((p) => nowMs - p.createdAtMs < 2400);
      return kept.length === s.spotPings.length ? s : { spotPings: kept };
    }),
  resetTimelineAlignment: () =>
    set({
      timelineOffsetSecs: 0,
      timelineScale: 1.0,
      timelineSegments: [],
      alignMode: false,
      alignAnchor1: null,
    }),

  reset: () =>
    set({
      status: { state: "disconnected" },
      participants: [],
      sessionStartedAt: null,
      participantJoinedAt: {},
      roomControl: { ...EMPTY_ROOM_CONTROL, adminUsernames: [] },
      localReady: false,
      lastError: null,
      serverOverrideNotice: null,
      dismissedMismatchSig: null,
      undoneMismatchSigs: [],
      autoFixedMismatchSigs: [],
      timelineOffsetSecs: 0,
      timelineScale: 1.0,
      timelineSegments: [],
      p2pStatus: null,
      syncHealth: null,
      alignMode: false,
      alignAnchor1: null,
      liveRoomPositionSecs: 0,
      liveRoomPaused: true,
      partySpeed: 1.0,
      partyBrb: null,
      timelineHighlights: [],
      spotPings: [],
    }),
}));
