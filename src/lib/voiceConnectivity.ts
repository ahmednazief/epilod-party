import type { VoicePeerRosterDto } from "./voice";

export interface VoiceConnectivityState {
  peerInVoice: boolean;
  peerVoiceBlocked: boolean;
  peerVoiceUsable: boolean;
}

export function resolveVoiceConnectivity(
  voiceEntry: Pick<VoicePeerRosterDto, "inVoice" | "transport"> | null,
): VoiceConnectivityState {
  const peerInVoice = Boolean(voiceEntry?.inVoice);
  const peerVoiceBlocked =
    peerInVoice &&
    (voiceEntry?.transport === "blocked" || voiceEntry?.transport === "unavailable");
  return {
    peerInVoice,
    peerVoiceBlocked,
    peerVoiceUsable: peerInVoice && !peerVoiceBlocked,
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
