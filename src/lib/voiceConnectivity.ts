import { getLocale } from "./localeSafe.ts";
import type { VoicePeerRosterDto } from "./voice";

export interface VoiceConnectivityState {
  peerInVoice: boolean;
  peerVoiceBlocked: boolean;
  peerVoiceUsable: boolean;
}

export function mergeParticipantVoiceEntry(
  participant: {
    username: string;
    inVoice?: boolean;
    voiceMuted?: boolean;
    voiceDeafened?: boolean;
  },
  voiceEntry: VoicePeerRosterDto | null,
): VoicePeerRosterDto | null {
  if (participant.inVoice === false) return null;
  if (participant.inVoice === undefined) return voiceEntry;
  if (voiceEntry) {
    if (voiceEntry.inVoice) return voiceEntry;
    return {
      ...voiceEntry,
      inVoice: true,
      muted: Boolean(participant.voiceMuted ?? voiceEntry.muted),
      deafened: Boolean(participant.voiceDeafened ?? voiceEntry.deafened),
    };
  }
  return {
    username: participant.username,
    voiceId: 0,
    epoch: 0,
    inVoice: true,
    muted: Boolean(participant.voiceMuted),
    deafened: Boolean(participant.voiceDeafened),
    transport: "unavailable",
    relayVia: null,
    rttMs: null,
    lossPct: 0,
    jitterMs: 0,
    bitrateKbps: 0,
    qualityBars: 0,
    healthReason:
      getLocale() === "ar"
        ? "جارٍ توصيل المسار الصوتي…"
        : "Connecting voice audio path…",
    healthFix: null,
  };
}

export function resolveVoiceConnectivity(
  voiceEntry: Pick<VoicePeerRosterDto, "inVoice" | "transport"> | null,
  options?: { localJoined?: boolean },
): VoiceConnectivityState {
  const peerInVoice = Boolean(voiceEntry?.inVoice);
  const localJoined = options?.localJoined ?? true;
  const isBlockedOrUnavailable =
    voiceEntry?.transport === "blocked" || voiceEntry?.transport === "unavailable";
  const peerVoiceBlocked = peerInVoice && localJoined && isBlockedOrUnavailable;
  return {
    peerInVoice,
    peerVoiceBlocked,
    peerVoiceUsable: peerInVoice && !isBlockedOrUnavailable,
  };
}

export function countActiveRoomVoicePeers(
  voiceRoster: ReadonlyArray<Pick<VoicePeerRosterDto, "username" | "inVoice">>,
  participants: ReadonlyArray<{ username: string }>,
  effectiveUsername: string,
  voiceJoined: boolean,
): number {
  const selfKey = effectiveUsername.trim().toLowerCase();
  const activeParticipantKeys = new Set(
    participants.map((p) => p.username.trim().toLowerCase()).filter(Boolean),
  );
  const remoteInVoice = voiceRoster.filter((r) => {
    if (!r.inVoice) return false;
    const rk = r.username.trim().toLowerCase();
    return rk !== selfKey && activeParticipantKeys.has(rk);
  }).length;
  return voiceJoined ? 1 + remoteInVoice : remoteInVoice;
}

export interface DiagnosticsRosterGuardInput {
  mounted: boolean;
  requestSeq: number;
  latestRequestSeq: number;
  requestRosterGen: number;
  currentRosterGen: number;
  requestRoomCode: string | null;
  currentRoomCode: string | null;
  syncState: string;
}

export function shouldAcceptDiagnosticsRoster(input: DiagnosticsRosterGuardInput): boolean {
  if (!input.mounted) return false;
  if (input.requestSeq !== input.latestRequestSeq) return false;
  if (input.syncState !== "connected") return false;
  if (!input.requestRoomCode || input.requestRoomCode !== input.currentRoomCode) return false;
  if (input.requestRosterGen !== input.currentRosterGen) return false;
  return true;
}
