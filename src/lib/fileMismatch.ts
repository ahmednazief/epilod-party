import { getFileDisplayName } from "./fileDrop";
import { getLocale } from "../i18n";
import type { LocalMatchCandidate } from "./localLibrary";
import {
  formatDisplayMediaTitle,
  formatEpisodeBadge,
  matchPeerEpisodeInPlaylist,
  parseEpisodeCode,
  type PlaylistItem,
} from "./playlist";
import { formatSignedOffset } from "./sourceAlignment";
import { normalizePeerBaseKey } from "./syncReady";
import type { Participant, SourceRelation } from "./syncplay";

export type PartyFileMismatchKind =
  | "notOpenOnPc"
  | "differentFile"
  | "durationMismatch"
  | "fpsMismatch";

export interface MatchedPlaylistTarget {
  index: number;
  label: string;
  title: string;
}

export interface PartyFileMismatch {
  kind: PartyFileMismatchKind;
  signature: string;
  title: string;
  message: string;
  deltaBadge: string | null;
  localChip: string | null;
  localChipTitle: string | null;
  peerChip: string | null;
  peerChipOwner: string | null;
  peerChipTitle: string | null;
  mismatchedUsernames: string[];
  matchedPlaylistItem: MatchedPlaylistTarget | null;
  targetPeerFileName?: string | null;
  targetPeerDurationSecs?: number | null;
  sourceRelation: SourceRelation | null;
  suggestedFpsScale: number | null;
  suggestedFpsLabel: string | null;
  autoFixable: boolean;
  confidence: "high" | "low";
}

const KNOWN_FPS_VALUES = [23.976, 24, 25, 29.97] as const;

export function isKnownFpsRatio(scale: number | null | undefined): boolean {
  if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) {
    return false;
  }
  if (Math.abs(scale - 1) < 0.001) {
    return false;
  }
  for (const a of KNOWN_FPS_VALUES) {
    for (const b of KNOWN_FPS_VALUES) {
      if (a === b) continue;
      const ratio = a / b;
      if (Math.abs(scale - ratio) / ratio < 0.001) {
        return true;
      }
    }
  }
  return false;
}

export interface PartyFileMismatchInput {
  syncConnected: boolean;
  participants: readonly Participant[];
  localUsername: string;
  localLoaded: boolean;
  localFileName: string | null;
  localLoading?: boolean;
  hasPlayerError?: boolean;
  aligned?: boolean;
  scaleCalibrated?: boolean;
  hideParticipants?: boolean;
  playlistItems?: readonly PlaylistItem[];
  currentPlaylistIndex?: number;
}

export interface ReadableMediaName {
  label: string;
  isPrivate: boolean;
  badge: string | null;
}

export interface ParticipantMatchBadge {
  text: string;
  className: string;
  isMismatch: boolean;
}

export function isHashedFileName(rawName: string | null | undefined): boolean {
  const clean = rawName?.trim();
  if (!clean) return false;
  const base = getFileDisplayName(clean);
  return /^[a-f0-9]{12}$/i.test(base);
}

export function formatReadableMediaName(rawName: string | null | undefined): ReadableMediaName {
  const clean = rawName?.trim();
  if (!clean) {
    return { label: "", isPrivate: false, badge: null };
  }
  const baseName = getFileDisplayName(clean);
  if (isHashedFileName(baseName)) {
    return {
      label: getLocale() === "ar" ? "فيديو خاص" : "Private video",
      isPrivate: true,
      badge: null,
    };
  }
  const code = parseEpisodeCode(baseName);
  const badge = code ? formatEpisodeBadge(code) : null;
  const disp = formatDisplayMediaTitle(baseName);

  let label: string;
  if (disp.subtitle && badge && disp.title) {
    label = `${disp.subtitle} · ${badge} — ${disp.title}`;
  } else if (disp.subtitle && disp.title) {
    label = `${disp.subtitle} — ${disp.title}`;
  } else if (disp.title && badge && !disp.title.toLowerCase().includes(badge.toLowerCase())) {
    label = `${disp.title} · ${badge}`;
  } else {
    label = disp.title || baseName;
  }

  return { label, isPrivate: false, badge };
}

export function formatDurationDelta(deltaSecs: number): string {
  const isAr = getLocale() === "ar";
  const abs = Math.max(1, Math.round(Math.abs(deltaSecs)));
  if (abs < 60) {
    return isAr ? `${abs} ث` : `${abs}s`;
  }
  if (abs < 3600) {
    const mins = Math.floor(abs / 60);
    const secs = abs % 60;
    if (isAr) {
      return secs > 0 ? `${mins} د ${secs} ث` : `${mins} د`;
    }
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  const hours = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  if (isAr) {
    return mins > 0 ? `${hours} س ${mins} د` : `${hours} س`;
  }
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function isolateBidi(text: string): string {
  return `\u2068${text}\u2069`;
}

function formatNameList(usernames: readonly string[]): string {
  const isAr = getLocale() === "ar";
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const raw of usernames) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(trimmed);
  }
  if (clean.length === 0) return isAr ? "صديق" : "A friend";
  if (clean.length === 1) return isAr ? isolateBidi(clean[0]) : clean[0];
  if (clean.length === 2) {
    return isAr
      ? `${isolateBidi(clean[0])} و${isolateBidi(clean[1])}`
      : `${clean[0]} and ${clean[1]}`;
  }
  if (clean.length === 3) {
    return isAr
      ? `${isolateBidi(clean[0])} و${isolateBidi(clean[1])} و${isolateBidi(clean[2])}`
      : `${clean[0]}, ${clean[1]}, and ${clean[2]}`;
  }
  const remaining = clean.length - 2;
  return isAr
    ? `${isolateBidi(clean[0])} و${isolateBidi(clean[1])} و${remaining === 1 ? "آخر" : remaining === 2 ? "آخران" : `${remaining} آخرين`}`
    : `${clean[0]}, ${clean[1]}, and ${remaining} ${remaining === 1 ? "other" : "others"}`;
}

function findPlaylistMatch(
  peerFileName: string | null | undefined,
  playlistItems: readonly PlaylistItem[] | undefined,
  localFileName: string | null,
  currentPlaylistIndex?: number,
): MatchedPlaylistTarget | null {
  if (!peerFileName || !playlistItems || playlistItems.length === 0) {
    return null;
  }
  const idx = matchPeerEpisodeInPlaylist(peerFileName, playlistItems);
  if (idx < 0 || idx >= playlistItems.length) {
    return null;
  }
  if (typeof currentPlaylistIndex === "number" && idx === currentPlaylistIndex) {
    return null;
  }
  const target = playlistItems[idx];
  const localBase = localFileName ? getFileDisplayName(localFileName).toLowerCase() : null;
  if (localBase && target.fileName.toLowerCase() === localBase) {
    return null;
  }
  return {
    index: idx,
    label: target.episodeBadge || target.cleanTitle,
    title: target.cleanTitle,
  };
}

function isPeerUnresolvedMismatch(
  peer: Participant,
  aligned: boolean,
  scaleCalibrated: boolean,
): boolean {
  if (peer.fileMatch === "differentFile") {
    return true;
  }
  if (peer.fileMatch !== "durationMismatch") {
    return false;
  }
  if (peer.sourceRelation === "fpsMismatch") {
    return !scaleCalibrated;
  }
  if (peer.sourceRelation === "differentCut") {
    return !aligned;
  }
  return true;
}

function pickPrimaryMismatchPeer(peers: readonly Participant[]): Participant {
  return (
    peers.find((p) => p.isHost && p.fileMatch === "differentFile") ??
    peers.find((p) => p.isAdmin && p.fileMatch === "differentFile") ??
    peers.find((p) => p.isController && p.fileMatch === "differentFile") ??
    peers.find((p) => p.isHost) ??
    peers.find((p) => p.isAdmin) ??
    peers.find((p) => p.isController) ??
    peers.find((p) => p.fileMatch === "differentFile") ??
    peers[0]
  );
}

/**
 * Classifies whether Watch Party peers have a video open that is not open on the local PC,
 * or whether the local PC has a different video / cut / frame rate open than peers.
 */
export function analyzePartyFileMismatch(
  input: PartyFileMismatchInput,
): PartyFileMismatch | null {
  if (!input.syncConnected || input.participants.length === 0) {
    return null;
  }

  const localHasFile =
    input.localLoaded && !input.hasPlayerError && Boolean(input.localFileName?.trim());

  // Suppress false "not open on your PC" warnings while a local file is actively loading.
  if (
    !localHasFile &&
    input.localLoading &&
    Boolean(input.localFileName?.trim()) &&
    !input.hasPlayerError
  ) {
    return null;
  }

  const localKey = input.localUsername.trim().toLowerCase();
  const remotePeersWithFile = input.participants.filter(
    (p) => p.username.trim().toLowerCase() !== localKey && Boolean(p.fileName?.trim()),
  );
  if (remotePeersWithFile.length === 0) {
    return null;
  }

  const isAr = getLocale() === "ar";
  const hideParticipants = Boolean(input.hideParticipants);
  const maskedPeerLabel = (name: string) =>
    hideParticipants ? (isAr ? "صديق" : "Friend") : name;
  const maskedListLabel = (names: readonly string[]) =>
    hideParticipants
      ? names.length === 1
        ? isAr
          ? "صديق"
          : "A friend"
        : isAr
          ? "الأصدقاء"
          : "Friends"
      : formatNameList(names);

  if (!localHasFile) {
    const primary =
      remotePeersWithFile.find((p) => p.isHost) ??
      remotePeersWithFile.find((p) => p.isAdmin) ??
      remotePeersWithFile.find((p) => p.isController) ??
      remotePeersWithFile[0];
    const primaryInfo = formatReadableMediaName(primary.fileName);
    const peerNames = remotePeersWithFile.map((p) => p.username);
    const namesLabel = maskedListLabel(peerNames);
    const allShareSameTitle =
      !primaryInfo.isPrivate &&
      remotePeersWithFile.every(
        (p) =>
          formatReadableMediaName(p.fileName).label.toLowerCase() ===
          primaryInfo.label.toLowerCase(),
      );

    let message: string;
    if (remotePeersWithFile.length === 1) {
      const ownerText = hideParticipants ? (isAr ? "صديق" : "A friend") : isolateBidi(primary.username);
      message = primaryInfo.isPrivate
        ? (isAr
          ? `لدى ${ownerText} فيديو مفتوح ليس مفتوحاً على جهازك.`
          : `${hideParticipants ? "A friend" : primary.username} has a video open that isn't open on your PC.`)
        : (isAr
          ? `فتح ${ownerText} «${isolateBidi(primaryInfo.label)}»، وهو غير مفتوح على جهازك.`
          : `${hideParticipants ? "A friend" : primary.username} opened “${primaryInfo.label}”, which isn't open on your PC.`);
    } else if (allShareSameTitle) {
      message = isAr
        ? `لدى ${namesLabel} «${isolateBidi(primaryInfo.label)}» مفتوح، وهو غير مفتوح على جهازك.`
        : `${namesLabel} have “${primaryInfo.label}” open, which isn't open on your PC.`;
    } else {
      message = isAr
        ? `لدى ${namesLabel} فيديوهات مفتوحة ليست مفتوحة على جهازك.`
        : `${namesLabel} have videos open that aren't open on your PC.`;
    }

    const peerSig = remotePeersWithFile
      .map((p) => `${p.username.trim().toLowerCase()}:${(p.fileName ?? "").trim().toLowerCase()}`)
      .sort()
      .join(",");

    return {
      kind: "notOpenOnPc",
      signature: `notOpen|${peerSig}`,
      title: isAr ? "الفيديو غير مفتوح على جهازك" : "Video not open on your PC",
      message,
      deltaBadge: null,
      localChip: null,
      localChipTitle: null,
      peerChip: null,
      peerChipOwner: null,
      peerChipTitle: null,
      mismatchedUsernames: peerNames,
      matchedPlaylistItem: findPlaylistMatch(primary.fileName, input.playlistItems, null),
      targetPeerFileName: primaryInfo.isPrivate ? null : (primary.fileName ?? null),
      targetPeerDurationSecs: primary.fileDuration ?? null,
      sourceRelation: primary.sourceRelation ?? null,
      suggestedFpsScale: null,
      suggestedFpsLabel: null,
      autoFixable: false,
      confidence: "low",
    };
  }

  const aligned = Boolean(input.aligned);
  const scaleCalibrated = Boolean(input.scaleCalibrated);
  const mismatched = remotePeersWithFile.filter((p) =>
    isPeerUnresolvedMismatch(p, aligned, scaleCalibrated),
  );
  if (mismatched.length === 0) {
    return null;
  }

  const primary = pickPrimaryMismatchPeer(mismatched);
  const localInfo = formatReadableMediaName(input.localFileName);
  const primaryInfo = formatReadableMediaName(primary.fileName);
  const mismatchedNames = mismatched.map((p) => p.username);

  const isDifferentMedia =
    primary.fileMatch === "differentFile" || primary.sourceRelation === "differentMedia";

  let kind: PartyFileMismatchKind;
  let title: string;
  let message: string;
  let deltaBadge: string | null = null;

  const primaryOwnerAr = hideParticipants ? "صديق" : isolateBidi(primary.username);
  const primaryOwnerEn = hideParticipants ? "a friend" : primary.username;

  if (isDifferentMedia) {
    kind = "differentFile";
    title = isAr ? "ملف فيديو مختلف" : "Different video open";
    if (mismatched.length === 1) {
      message = primaryInfo.isPrivate
        ? (isAr
          ? `لديك «${isolateBidi(localInfo.label)}» مفتوح على جهازك، وهو لا يطابق فيديو ${primaryOwnerAr}.`
          : `You have “${localInfo.label}” open on your PC, which doesn't match ${primaryOwnerEn}'s video.`)
        : (isAr
          ? `لديك «${isolateBidi(localInfo.label)}» مفتوح على جهازك، بينما فتح ${primaryOwnerAr} «${isolateBidi(primaryInfo.label)}».`
          : `You have “${localInfo.label}” open on your PC, while ${primaryOwnerEn} opened “${primaryInfo.label}”.`);
    } else {
      message = isAr
        ? `${maskedListLabel(mismatchedNames)} فتحوا فيديو مختلفاً عن «${isolateBidi(localInfo.label)}».`
        : `${maskedListLabel(mismatchedNames)} opened a different video than your “${localInfo.label}”.`;
    }
  } else {
    const rawDelta = primary.durationDeltaSecs;
    const hasDelta =
      typeof rawDelta === "number" && Number.isFinite(rawDelta) && Math.abs(rawDelta) >= 1;
    const deltaText = hasDelta ? formatDurationDelta(rawDelta) : null;
    if (hasDelta) {
      deltaBadge = `${rawDelta >= 0 ? "+" : "−"}${formatDurationDelta(rawDelta)}`;
    }

    if (primary.sourceRelation === "fpsMismatch") {
      kind = "fpsMismatch";
      title = isAr ? "معدل إطارات (FPS) أو سرعة مختلفة" : "Different frame rate or speed";
      const fpsHint = primary.suggestedFpsLabel
        ? isAr
          ? ` (${isolateBidi(primary.suggestedFpsLabel)})`
          : ` (${primary.suggestedFpsLabel})`
        : "";
      message = deltaText
        ? (isAr
          ? `نسختك «${isolateBidi(localInfo.label)}» تختلف بمقدار ${deltaText} عن نسخة ${primaryOwnerAr}${fpsHint} — قد يختلف التوقيت تدريجياً أثناء المشاهدة.`
          : `Your “${localInfo.label}” differs by ${deltaText} from ${primaryOwnerEn}'s copy${fpsHint} — playback may drift.`)
        : (isAr
          ? `نسختك «${isolateBidi(localInfo.label)}» بمعدل إطارات مختلف${fpsHint} عن نسخة ${primaryOwnerAr}.`
          : `Your “${localInfo.label}” uses a different frame rate${fpsHint} than ${primaryOwnerEn}'s copy.`);
    } else {
      kind = "durationMismatch";
      title = isAr ? "نسخة مختلفة أو فرق في مدة الفيديو" : "Different cut or video length";
      message = deltaText
        ? (isAr
          ? `نسختك «${isolateBidi(localInfo.label)}» تختلف بمقدار ${deltaText} عن نسخة ${primaryOwnerAr} — قد لا تتطابق المشاهد.`
          : `Your “${localInfo.label}” differs by ${deltaText} from ${primaryOwnerEn}'s copy — scenes may not line up.`)
        : (isAr
          ? `نسختك «${isolateBidi(localInfo.label)}» مدتها مختلفة عن نسخة ${primaryOwnerAr}.`
          : `Your “${localInfo.label}” has a different length than ${primaryOwnerEn}'s copy.`);
    }
  }

  const peerSig = mismatched
    .map(
      (p) =>
        `${p.username.trim().toLowerCase()}:${(p.fileName ?? "").trim().toLowerCase()}:${p.fileMatch}:${p.sourceRelation ?? ""}`,
    )
    .sort()
    .join(",");

  const localBase = input.localFileName ? getFileDisplayName(input.localFileName) : null;

  const suggestedFpsScale =
    kind === "fpsMismatch" && typeof primary.suggestedFpsScale === "number"
      ? primary.suggestedFpsScale
      : null;
  const highConfidenceFps = kind === "fpsMismatch" && isKnownFpsRatio(suggestedFpsScale);

  return {
    kind,
    signature: `${kind}|${(localBase ?? "").toLowerCase()}|${peerSig}`,
    title,
    message,
    deltaBadge,
    localChip: localInfo.label || localBase,
    localChipTitle: localBase,
    peerChip: primaryInfo.isPrivate ? (isAr ? "فيديو خاص" : "Private video") : primaryInfo.label,
    peerChipOwner: maskedPeerLabel(primary.username),
    peerChipTitle: primaryInfo.isPrivate
      ? (isAr ? "العنوان مخفي حسب إعدادات الخصوصية" : "Title hidden by privacy setting")
      : primary.fileName
        ? getFileDisplayName(primary.fileName)
        : null,
    mismatchedUsernames: mismatchedNames,
    matchedPlaylistItem: findPlaylistMatch(
      primary.fileName,
      input.playlistItems,
      input.localFileName,
      input.currentPlaylistIndex,
    ),
    targetPeerFileName:
      kind === "differentFile" && !primaryInfo.isPrivate ? (primary.fileName ?? null) : null,
    targetPeerDurationSecs: kind === "differentFile" ? (primary.fileDuration ?? null) : null,
    sourceRelation: primary.sourceRelation ?? null,
    suggestedFpsScale,
    suggestedFpsLabel: kind === "fpsMismatch" ? (primary.suggestedFpsLabel ?? null) : null,
    autoFixable: highConfidenceFps,
    confidence: highConfidenceFps ? "high" : "low",
  };
}

export function formatParticipantMatchBadge(
  participant: Participant,
  options: {
    localHasFile: boolean;
    isSelf: boolean;
    aligned?: boolean;
    scaleCalibrated?: boolean;
  },
): ParticipantMatchBadge {
  const isAr = getLocale() === "ar";
  const peerHasFile = Boolean(participant.fileName?.trim());
  const aligned = Boolean(options.aligned);
  const scaleCalibrated = Boolean(options.scaleCalibrated);

  if (options.isSelf) {
    if (!options.localHasFile) {
      return { text: isAr ? "لا يوجد فيديو مفتوح" : "No video open", className: "text-muted", isMismatch: false };
    }
    return { text: isAr ? "الفيديو مفتوح" : "Video loaded", className: "text-secondary", isMismatch: false };
  }

  if (!peerHasFile) {
    return { text: isAr ? "يختار فيديو…" : "Picking a video…", className: "text-muted", isMismatch: false };
  }

  if (!options.localHasFile) {
    return { text: isAr ? "غير مفتوح على جهازك" : "Not open on your PC", className: "text-warn", isMismatch: true };
  }

  switch (participant.fileMatch) {
    case "matched":
      return { text: isAr ? "نفس الفيديو" : "Same video", className: "text-secondary", isMismatch: false };
    case "sameLengthDifferentEncode":
      if (aligned) {
        return { text: isAr ? "متزامن" : "Aligned", className: "text-ok", isMismatch: false };
      }
      return { text: isAr ? "صيغة مختلفة" : "Different format", className: "text-secondary", isMismatch: false };
    case "durationMismatch":
      if (participant.sourceRelation === "fpsMismatch") {
        if (scaleCalibrated) {
          return { text: isAr ? "تمت مطابقة FPS" : "FPS matched", className: "text-ok", isMismatch: false };
        }
        return {
          text: participant.suggestedFpsLabel || (isAr ? "فرق في الإطارات (FPS)" : "FPS differs"),
          className: "text-warn",
          isMismatch: true,
        };
      }
      if (participant.sourceRelation === "differentCut") {
        if (aligned) {
          return { text: isAr ? "متزامن" : "Aligned", className: "text-ok", isMismatch: false };
        }
        const delta = participant.durationDeltaSecs;
        const deltaStr =
          typeof delta === "number" && Number.isFinite(delta)
            ? ` (${formatSignedOffset(delta)})`
            : "";
        return {
          text: isAr ? `نسخة مختلفة${deltaStr}` : `Source differs${deltaStr}`,
          className: "text-warn",
          isMismatch: true,
        };
      }
      if (participant.sourceRelation === "differentMedia") {
        return { text: isAr ? "فيديو مختلف" : "Different video", className: "text-bad", isMismatch: true };
      }
      return { text: isAr ? "فرق في المدة" : "Length differs", className: "text-bad", isMismatch: true };
    case "differentFile":
      return { text: isAr ? "فيديو مختلف" : "Different video", className: "text-warn", isMismatch: true };
    default:
      return { text: isAr ? "جارٍ فحص الفيديو…" : "Checking video…", className: "text-muted", isMismatch: false };
  }
}

export interface PeerFileObservation {
  fileKey: string;
  seenAtMs: number;
}

export interface AutoOpenPartyMediaInput {
  mode: "auto" | "ask";
  syncConnected: boolean;
  loadInFlight: boolean;
  mismatch: PartyFileMismatch | null;
  localMatches: readonly LocalMatchCandidate[];
  searchingLocalMatches: boolean;
  participants: readonly Participant[];
  localUsername: string;
  hostControlActive: boolean;
  localIsController: boolean;
  controllers: readonly string[];
  peerFileObservations: ReadonlyMap<string, PeerFileObservation>;
  handledAutoOpenKeys: ReadonlySet<string>;
  lastLocalManualOpenAtMs: number | null;
  lastLocalCloseAtMs?: number | null;
  closedFileKeys?: ReadonlySet<string>;
  streamRole?: "idle" | "host" | "viewer";
}

export type AutoOpenPartyMediaDecision =
  | {
      action: "none";
      suppressBanner: false;
    }
  | {
      action: "waiting";
      suppressBanner: true;
    }
  | {
      action: "openPlaylist";
      index: number;
      title: string;
      leaderUsername: string;
      autoOpenKey: string;
      suppressBanner: true;
    }
  | {
      action: "openLocalMatch";
      candidate: LocalMatchCandidate;
      title: string;
      leaderUsername: string;
      autoOpenKey: string;
      suppressBanner: true;
    };

/**
 * Updates the per-peer file observation timestamps whenever `participants` changes.
 */
export function updatePeerFileObservations(
  prev: ReadonlyMap<string, PeerFileObservation>,
  participants: readonly Participant[],
  localUsername: string,
  nowMs: number,
): Map<string, PeerFileObservation> {
  const localBaseKey = normalizePeerBaseKey(localUsername);
  const next = new Map<string, PeerFileObservation>();
  for (const p of participants) {
    const key = normalizePeerBaseKey(p.username);
    if (!key || key === localBaseKey) continue;
    const rawFile = (p.fileName ?? "").trim();
    if (!rawFile) continue;
    const fileKey = getFileDisplayName(rawFile).toLowerCase();
    const existing = prev.get(key);
    if (existing && existing.fileKey === fileKey) {
      next.set(key, existing);
    } else {
      next.set(key, { fileKey, seenAtMs: nowMs });
    }
  }
  return next;
}

function getLatestPeerObservationAtMs(
  peers: readonly Participant[],
  observations: ReadonlyMap<string, PeerFileObservation>,
): number {
  return peers.reduce((maxTs, p) => {
    const obs = observations.get(normalizePeerBaseKey(p.username));
    return obs ? Math.max(maxTs, obs.seenAtMs) : maxTs;
  }, 0);
}

/**
 * Decides whether to automatically open a matching local video or playlist episode
 * when a peer/host in the Watch Party opens a movie (`partyAutoOpenMedia === "auto"`),
 * or fall back cleanly to the `FileMismatchBanner` prompt (`"ask"` or no match found).
 */
export function resolveAutoOpenPartyMedia(
  input: AutoOpenPartyMediaInput,
): AutoOpenPartyMediaDecision {
  if (input.streamRole && input.streamRole !== "idle") {
    return { action: "none", suppressBanner: false };
  }
  const localBaseKey = normalizePeerBaseKey(input.localUsername);

  if (
    input.mode !== "auto" ||
    !input.syncConnected ||
    !input.mismatch ||
    (input.mismatch.kind !== "notOpenOnPc" && input.mismatch.kind !== "differentFile")
  ) {
    return { action: "none", suppressBanner: false };
  }

  const targetPeerFile = input.mismatch.targetPeerFileName?.trim() || "";
  const targetRaw =
    targetPeerFile ||
    input.mismatch.matchedPlaylistItem?.title?.trim() ||
    "";
  const targetFileKey = targetRaw ? getFileDisplayName(targetRaw).toLowerCase() : "";
  if (!targetFileKey && !input.mismatch.matchedPlaylistItem) {
    return { action: "none", suppressBanner: false };
  }

  const remotePeersMatchingTarget = input.participants.filter((p) => {
    const key = normalizePeerBaseKey(p.username);
    if (!key || key === localBaseKey || !p.fileName?.trim()) return false;
    if (!targetPeerFile) return true;
    return (
      getFileDisplayName(p.fileName).toLowerCase() ===
      getFileDisplayName(targetPeerFile).toLowerCase()
    );
  });

  if (remotePeersMatchingTarget.length === 0) {
    return { action: "none", suppressBanner: false };
  }

  const controllerSet = new Set(input.controllers.map((c) => normalizePeerBaseKey(c)));
  if (input.hostControlActive && controllerSet.size > 0) {
    const hasAuthorizedPeer = remotePeersMatchingTarget.some((p) =>
      controllerSet.has(normalizePeerBaseKey(p.username)),
    );
    if (!hasAuthorizedPeer) {
      return { action: "none", suppressBanner: false };
    }
  }

  if (input.mismatch.kind === "notOpenOnPc") {
    if (targetFileKey && input.closedFileKeys?.has(targetFileKey)) {
      return { action: "none", suppressBanner: false };
    }
    if (input.lastLocalCloseAtMs != null) {
      const latestPeerOpenAt = getLatestPeerObservationAtMs(
        remotePeersMatchingTarget,
        input.peerFileObservations,
      );
      if (latestPeerOpenAt <= input.lastLocalCloseAtMs) {
        return { action: "none", suppressBanner: false };
      }
    }
  }

  if (input.mismatch.kind === "differentFile") {
    if (input.hostControlActive && input.localIsController) {
      const otherControllerHasTarget = remotePeersMatchingTarget.some((p) =>
        controllerSet.has(normalizePeerBaseKey(p.username)),
      );
      if (!otherControllerHasTarget) {
        return { action: "none", suppressBanner: false };
      }
    }
    if (input.lastLocalManualOpenAtMs !== null) {
      const latestPeerOpenAt = getLatestPeerObservationAtMs(
        remotePeersMatchingTarget,
        input.peerFileObservations,
      );
      if (latestPeerOpenAt <= input.lastLocalManualOpenAtMs) {
        return { action: "none", suppressBanner: false };
      }
    }
  }

  const latestPeerOpenAt = getLatestPeerObservationAtMs(
    remotePeersMatchingTarget,
    input.peerFileObservations,
  );
  const autoOpenKey = `${input.mismatch.kind}|${targetFileKey || input.mismatch.signature}|${latestPeerOpenAt}`;
  if (input.handledAutoOpenKeys.has(autoOpenKey)) {
    return { action: "none", suppressBanner: false };
  }

  const leaderPeer =
    remotePeersMatchingTarget.find((p) => p.isHost) ??
    remotePeersMatchingTarget.find((p) => p.isAdmin) ??
    remotePeersMatchingTarget.find((p) => p.isController) ??
    remotePeersMatchingTarget[0];
  const leaderUsername =
    leaderPeer?.username ??
    input.mismatch.peerChipOwner ??
    (getLocale() === "ar" ? "الغرفة" : "party");

  if (input.mismatch.matchedPlaylistItem) {
    if (input.loadInFlight) {
      return { action: "waiting", suppressBanner: true };
    }
    return {
      action: "openPlaylist",
      index: input.mismatch.matchedPlaylistItem.index,
      title:
        input.mismatch.matchedPlaylistItem.label || input.mismatch.matchedPlaylistItem.title,
      leaderUsername,
      autoOpenKey,
      suppressBanner: true,
    };
  }

  const usableLocalMatch =
    input.localMatches.find((c) => !c.isCloudPlaceholder && c.confidence === "high") ?? null;
  if (usableLocalMatch) {
    if (input.loadInFlight) {
      return { action: "waiting", suppressBanner: true };
    }
    const readable = formatReadableMediaName(usableLocalMatch.fileName);
    return {
      action: "openLocalMatch",
      candidate: usableLocalMatch,
      title: readable.label || usableLocalMatch.fileName,
      leaderUsername,
      autoOpenKey,
      suppressBanner: true,
    };
  }

  if (input.searchingLocalMatches) {
    return { action: "waiting", suppressBanner: true };
  }

  return { action: "none", suppressBanner: false };
}

export function doesAutoRestoreMatchPeerMedia(
  localFileName: string,
  remoteFileName: string,
): boolean {
  const localNorm = getFileDisplayName(localFileName).trim().toLowerCase();
  const remoteNorm = getFileDisplayName(remoteFileName).trim().toLowerCase();
  if (localNorm && remoteNorm && localNorm === remoteNorm) {
    return true;
  }
  const localInfo = formatReadableMediaName(localFileName);
  const remoteInfo = formatReadableMediaName(remoteFileName);
  if (
    !localInfo.isPrivate &&
    !remoteInfo.isPrivate &&
    localInfo.label &&
    remoteInfo.label &&
    localInfo.label.toLowerCase() === remoteInfo.label.toLowerCase()
  ) {
    return true;
  }
  return false;
}

export interface RecentRoomAutoRestoreInput {
  inPartyRoom: boolean;
  roomEntryPrePlayEligible: boolean;
  selectedFileName: string | null;
  syncState: "disconnected" | "connecting" | "connected" | "reconnecting" | "error";
  hasActiveStream: boolean;
  activeStreamMediaName?: string | null;
  participants: readonly Participant[];
  localUsername: string;
}

export function resolveRecentRoomAutoRestoreAction(
  input: RecentRoomAutoRestoreInput,
): "wait" | "load" | "discard" {
  if (!input.inPartyRoom || !input.roomEntryPrePlayEligible) {
    return "load";
  }
  if (input.syncState !== "connected") {
    return "wait";
  }
  if (input.hasActiveStream) {
    if (
      input.activeStreamMediaName &&
      input.selectedFileName &&
      doesAutoRestoreMatchPeerMedia(input.selectedFileName, input.activeStreamMediaName)
    ) {
      return "load";
    }
    return "discard";
  }
  const localBaseKey = normalizePeerBaseKey(input.localUsername);
  const remotePeersWithFile = input.participants.filter((p) => {
    const key = normalizePeerBaseKey(p.username);
    return Boolean(key) && key !== localBaseKey && Boolean(p.fileName?.trim());
  });
  if (remotePeersWithFile.length === 0) {
    return "load";
  }
  if (
    input.selectedFileName &&
    remotePeersWithFile.some((p) =>
      doesAutoRestoreMatchPeerMedia(input.selectedFileName!, p.fileName!),
    )
  ) {
    return "load";
  }
  return "discard";
}
