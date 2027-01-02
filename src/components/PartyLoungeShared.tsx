import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { formatParticipantMatchBadge } from "../lib/fileMismatch";
import { formatDisplayMediaTitle, formatEpisodeBadge, parseEpisodeCode } from "../lib/playlist";
import type { P2pStatusPayload, Participant, SyncHealthPayload } from "../lib/syncplay";
import { computeParticipantDrift } from "../lib/syncHealth";
import type { ControllerLockState } from "../lib/syncController";
import { formatSignedOffset, isIdentityTransform } from "../lib/sourceAlignment";
import { captureSceneAnchor, captureSecondDriftAnchor, setSceneAlignMode } from "../lib/timelineActions";
import { prefersReducedMotion } from "../lib/useAnimatedPresence";
import type { VoicePeerRosterDto } from "../lib/voice";
import {
  mergeParticipantVoiceEntry,
  resolveVoiceConnectivity,
} from "../lib/voiceConnectivity";
import { resolvePeerVoiceOverride } from "../lib/voicePeerOverrides";
import { toggleVoiceDeafen, toggleVoiceMute } from "../lib/voiceActions";
import { useAppStore } from "../store/useAppStore";
import { getLocale, useI18n } from "../i18n";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVoiceStore, type PeerVoiceOverride } from "../store/useVoiceStore";
import { formatClock } from "./TransportBar";
import { AppCloseIcon, AppHeadphonesIcon, AppMicIcon, AppVoiceWaveIcon } from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { GlassSwitch } from "./ui/GlassSwitch";
import {
  PartyAdminIcon,
  PartyAlignSceneIcon,
  PartyFpsMatchIcon,
  PartyMismatchIcon,
  PartySignalIcon,
  PlayerReadyIcon,
  PlayerVolumeIcon,
  type PartySignalTier,
} from "./ui/PlayerIcons";
import { PresenceAvatar, type PresenceStatus } from "./ui/PresenceAvatar";
import {
  avatarPosterCssVars,
  ProfilePosterArt,
  resolveAvatarAccentRgb,
  resolveAvatarPosterPalette,
  resolvePeerAvatarId,
  type AvatarId,
} from "./ui/ProfileAvatar";
import { Scrubber } from "./ui/Scrubber";
import { VerifiedBadge } from "./ui/VerifiedBadge";

export function voiceTransportLabel(transport: string | undefined): string {
  const isAr = getLocale() === "ar";
  switch (transport) {
    case "directLan":
      return isAr ? "شبكة محلية" : "Direct LAN";
    case "directIpv6":
      return isAr ? "IPv6 مباشر" : "Direct IPv6";
    case "directWan":
      return isAr ? "P2P مباشر" : "Direct P2P";
    case "relayed":
      return isAr ? "اتصال وسيط (Relay)" : "Relayed P2P";
    case "turnRelayed":
      return isAr ? "ترحيل عبر TURN" : "TURN Relay";
    case "blocked":
      return isAr ? "الصوت محجوب" : "Voice blocked";
    case "unavailable":
      return isAr ? "إعادة اتصال" : "Reconnecting";
    default:
      return isAr ? "P2P مباشر" : "Direct P2P";
  }
}

/**
 * Suppresses brief (< delayMs) "unavailable" voice-route blips so the "Reconnecting" badge
 * only appears when a peer is genuinely stuck without a direct or relay route.
 * Peers leave the confirmed set immediately once they recover or exit voice.
 */
export function useDebouncedUnavailablePeers(
  unavailableKeys: readonly string[],
  delayMs = 1500,
): ReadonlySet<string> {
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(() => new Set());
  const timersRef = useRef<Map<string, number>>(new Map());
  const keysSignature = unavailableKeys.join("|");

  useEffect(() => {
    const activeSet = new Set(unavailableKeys);
    const timers = timersRef.current;

    // Cancel timers for recovered peers immediately.
    for (const [key, timerId] of timers.entries()) {
      if (!activeSet.has(key)) {
        window.clearTimeout(timerId);
        timers.delete(key);
      }
    }

    // Immediately drop recovered peers from confirmed set.
    setConfirmed((prev) => {
      let changed = false;
      for (const k of prev) {
        if (!activeSet.has(k)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set<string>();
      for (const k of prev) {
        if (activeSet.has(k)) next.add(k);
      }
      return next;
    });

    // Schedule confirmation timers for newly unavailable peers.
    for (const key of activeSet) {
      if (timers.has(key)) continue;
      const timerId = window.setTimeout(() => {
        timers.delete(key);
        setConfirmed((prev) => {
          if (prev.has(key)) return prev;
          const next = new Set(prev);
          next.add(key);
          return next;
        });
      }, delayMs);
      timers.set(key, timerId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keysSignature, delayMs]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  return confirmed;
}

export interface PeerPingInfo {
  rttMs: number | null;
  lossPct: number;
  tier: PartySignalTier;
  isPoor: boolean;
  label: string;
  detail: string;
}

export function resolvePeerPingInfo(
  participant: { rttMs?: number | null } | null,
  voiceEntry?: VoicePeerRosterDto | null,
): PeerPingInfo {
  const rawRtt = participant?.rttMs ?? voiceEntry?.rttMs ?? null;
  const rttMs =
    typeof rawRtt === "number" && Number.isFinite(rawRtt) && rawRtt >= 0
      ? Math.round(rawRtt)
      : null;
  const lossPct =
    typeof voiceEntry?.lossPct === "number" && Number.isFinite(voiceEntry.lossPct)
      ? Math.max(0, voiceEntry.lossPct)
      : 0;

  let tier: PartySignalTier = "unknown";
  if (rttMs !== null) {
    if (rttMs >= 180 || lossPct >= 5) {
      tier = "poor";
    } else if (rttMs >= 90 || lossPct >= 2) {
      tier = "fair";
    } else {
      tier = "good";
    }
  }

  const isAr = getLocale() === "ar";
  const isPoor = tier === "poor";
  const label = rttMs !== null ? `${rttMs} ms` : isAr ? "لا توجد إشارة" : "No signal";
  let detail = isAr ? "جارٍ قياس الاتصال…" : "Measuring connection...";
  if (rttMs !== null) {
    if (tier === "poor") {
      detail =
        lossPct >= 1
          ? isAr
            ? `استجابة مرتفعة · فقدان ${lossPct.toFixed(0)}%`
            : `High ping · ${lossPct.toFixed(0)}% loss`
          : isAr
            ? "استجابة مرتفعة"
            : "High ping";
    } else if (tier === "fair") {
      detail =
        lossPct >= 1
          ? isAr
            ? `متوسط · فقدان ${lossPct.toFixed(0)}%`
            : `Fair · ${lossPct.toFixed(0)}% loss`
          : isAr
            ? "اتصال متوسط"
            : "Fair connection";
    } else {
      detail =
        lossPct >= 1
          ? isAr
            ? `جيد · فقدان ${lossPct.toFixed(0)}%`
            : `Good · ${lossPct.toFixed(0)}% loss`
          : isAr
            ? "اتصال سريع"
            : "Low latency";
    }
  }

  return { rttMs, lossPct, tier, isPoor, label, detail };
}

export function resolveSelfPingInfo(
  syncHealth: SyncHealthPayload | null,
  _voiceRoster?: readonly VoicePeerRosterDto[],
  _p2pStatus?: P2pStatusPayload | null,
): PeerPingInfo {
  const rttMs =
    typeof syncHealth?.rttMs === "number" &&
    Number.isFinite(syncHealth.rttMs) &&
    syncHealth.rttMs >= 0
      ? Math.round(syncHealth.rttMs)
      : null;
  return resolvePeerPingInfo(rttMs !== null ? { rttMs } : null, null);
}

export function resolveSelfRttMs(
  syncHealth: SyncHealthPayload | null,
  voiceRoster: readonly VoicePeerRosterDto[],
  p2pStatus: P2pStatusPayload | null,
): number | null {
  if (
    typeof syncHealth?.rttMs === "number" &&
    Number.isFinite(syncHealth.rttMs) &&
    syncHealth.rttMs >= 0
  ) {
    return Math.round(syncHealth.rttMs);
  }
  const samples: number[] = [];
  for (const v of voiceRoster) {
    if (typeof v.rttMs === "number" && Number.isFinite(v.rttMs) && v.rttMs >= 0) {
      samples.push(v.rttMs);
    }
  }
  for (const p of p2pStatus?.peers ?? []) {
    if (typeof p.rttMs === "number" && Number.isFinite(p.rttMs) && p.rttMs >= 0) {
      samples.push(p.rttMs);
    }
  }
  if (samples.length > 0) {
    return Math.round(Math.min(...samples));
  }
  return null;
}

export const ParticipantDriftBadge = memo(function ParticipantDriftBadge({
  participant,
  hostPeerPos,
  hideWhenOk = false,
}: {
  participant: Parameters<typeof computeParticipantDrift>[0];
  hostPeerPos: number | null;
  hideWhenOk?: boolean;
}) {
  const liveRoomPositionSecs = useSyncStore((s) =>
    hostPeerPos !== null && hostPeerPos > 0 ? 0 : s.liveRoomPositionSecs,
  );
  const refPos = hostPeerPos !== null && hostPeerPos > 0 ? hostPeerPos : liveRoomPositionSecs;
  const driftInfo = computeParticipantDrift(participant, refPos);
  if (!driftInfo || (hideWhenOk && driftInfo.level === "ok")) return null;
  const dotClass =
    driftInfo.level === "ok"
      ? "bg-ok"
      : driftInfo.level === "warn"
        ? "bg-warn"
        : "bg-bad";
  return (
    <GlassHoverTip
      label={driftInfo.label}
      detail={driftInfo.detail}
      accent={driftInfo.level}
    >
      <span
        aria-label={`${driftInfo.label}: ${driftInfo.detail}`}
        className="inline-flex items-center justify-center h-4 w-4 rounded-full bg-white/[0.06] cursor-default shrink-0"
      >
        <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
      </span>
    </GlassHoverTip>
  );
});

export const RoomAlignReadout = memo(function RoomAlignReadout({
  timelineScale,
}: {
  timelineScale: number;
}) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const liveRoomPositionSecs = useSyncStore((s) => s.liveRoomPositionSecs);
  const localPositionSecs = usePlayerStore((s) => s.positionSecs);
  const liveAlignDelta = localPositionSecs - timelineScale * liveRoomPositionSecs;

  return (
    <div className="p-2 rounded-xl bg-white/[0.05] space-y-2">
      <div className="text-[11px] text-secondary leading-snug">
        {isAr ? (
          <>
            انتقل بالفيديو إلى نفس اللحظة الظاهرة لدى صديقك، ثم اضغط{" "}
            <span className="text-white font-medium">مطابقة هنا</span>.
          </>
        ) : (
          <>
            Scrub your video to the same moment your friend is on, then click{" "}
            <span className="text-white font-medium">Match Here</span>.
          </>
        )}
      </div>
      <div className="flex items-center justify-between text-[11px] num">
        <span className="text-muted">
          {isAr ? "صديقك: " : "Friend: "}
          <span className="text-white font-medium">
            {formatClock(liveRoomPositionSecs)}
          </span>
        </span>
        <span className="text-muted">
          {isAr ? "عندك: " : "Yours: "}
          <span className="text-accent-soft font-medium">
            {formatClock(localPositionSecs)}
          </span>
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => void captureSceneAnchor()}
          className="ep-glass-primary-pill ep-press flex-1 h-7.5 rounded-xl inline-flex items-center justify-center gap-1.5 text-[11px] font-medium text-white cursor-pointer"
        >
          <PartyAlignSceneIcon size={12} />
          <span>
            {isAr ? "مطابقة هنا " : "Match Here "}(
            <span dir="ltr" className="inline-block">
              {formatSignedOffset(liveAlignDelta)}
            </span>
            )
          </span>
        </button>
        <button
          type="button"
          onClick={() => void setSceneAlignMode(false)}
          className="ep-bar-icon-btn ep-press h-7.5 px-2.5 rounded-xl text-[11px] font-medium text-secondary hover:text-white cursor-pointer"
        >
          {isAr ? "إلغاء" : "Cancel"}
        </button>
      </div>
    </div>
  );
});

export const SecondAnchorButton = memo(function SecondAnchorButton({
  anchorRoomSecs,
}: {
  anchorRoomSecs: number;
}) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const localPositionSecs = usePlayerStore((s) => Math.floor(s.positionSecs));
  if (Math.abs(localPositionSecs - anchorRoomSecs) < 30) {
    return null;
  }
  return (
    <button
      type="button"
      onClick={() => void captureSecondDriftAnchor()}
      className="ep-menu-row ep-press w-full px-2 py-1 rounded-lg text-[10.5px] text-accent-soft hover:text-white text-start cursor-pointer"
    >
      {isAr
        ? "ما زال هناك فرق في التوقيت؟ حدّد نقطة ثانية هنا لضبط فرق الإطارات (FPS)"
        : "Still drifting? Set 2nd anchor point here to calibrate FPS"}
    </button>
  );
});

export interface MemberMetaInput {
  participant: Participant;
  effectiveUsername: string;
  ctrlLock: ControllerLockState;
  syncConnected: boolean;
  localLoaded: boolean;
  scaleCalibrated: boolean;
  hasTimelineAlignment: boolean;
  voiceEnabled: boolean;
  voiceJoined: boolean;
  voiceMuted: boolean;
  voiceDeafened: boolean;
  voiceCaptureHealthy: boolean;
  localSpeaking: boolean;
  voiceRoster: VoicePeerRosterDto[];
  voiceSpeakingPeers: string[];
  voicePeerOverrides: Record<string, PeerVoiceOverride>;
}

export interface MemberMetaResult {
  peerKey: string;
  isSelf: boolean;
  canQuickFixFps: boolean;
  canQuickAlign: boolean;
  isRowHost: boolean;
  isRowAdmin: boolean;
  canManageAdmin: boolean;
  voiceEntry: VoicePeerRosterDto | null;
  peerInVoice: boolean;
  peerVoiceBlocked: boolean;
  peerVoiceUsable: boolean;
  peerSpeaking: boolean;
  peerVolOv: PeerVoiceOverride;
  peerLocallyMuted: boolean;
  hasMemberActions: boolean;
}

export function buildMemberMeta({
  participant: p,
  effectiveUsername,
  ctrlLock,
  syncConnected,
  localLoaded,
  scaleCalibrated,
  hasTimelineAlignment,
  voiceEnabled,
  voiceJoined,
  voiceMuted,
  voiceDeafened,
  voiceCaptureHealthy,
  localSpeaking,
  voiceRoster,
  voiceSpeakingPeers,
  voicePeerOverrides,
}: MemberMetaInput): MemberMetaResult {
  const normName = (n: string | null | undefined) => (n ?? "").trim().toLowerCase();
  const peerKey = normName(p.username);
  const isSelf = peerKey === normName(effectiveUsername);
  const canQuickFixFps =
    !isSelf &&
    !scaleCalibrated &&
    p.sourceRelation === "fpsMismatch" &&
    typeof p.suggestedFpsScale === "number";
  const canQuickAlign =
    !isSelf &&
    !hasTimelineAlignment &&
    p.sourceRelation === "differentCut" &&
    localLoaded;
  const isRowHost =
    Boolean(p.isHost) ||
    (ctrlLock.hostControlActive
      ? peerKey !== "" && peerKey === normName(ctrlLock.hostUsername)
      : p.isController && !p.isAdmin);
  const isRowAdmin =
    Boolean(p.isAdmin) ||
    (ctrlLock.hostControlActive &&
      !isRowHost &&
      ctrlLock.adminUsernames.some((a) => normName(a) === peerKey));
  const canManageAdmin = ctrlLock.localIsHost && !isSelf && syncConnected && !isRowHost;
  const voiceEntry: VoicePeerRosterDto | null = isSelf
    ? voiceJoined
      ? {
          username: p.username,
          voiceId: 0,
          epoch: 0,
          inVoice: true,
          muted: voiceMuted,
          deafened: voiceDeafened,
          transport: "directLan",
          relayVia: null,
          rttMs: null,
          lossPct: 0,
          jitterMs: 0,
          bitrateKbps: 0,
          qualityBars: voiceCaptureHealthy ? 4 : 1,
          healthReason: null,
          healthFix: null,
        }
      : null
    : mergeParticipantVoiceEntry(
        p,
        voiceRoster.find((r) => normName(r.username) === peerKey) ?? null,
      );
  const { peerInVoice, peerVoiceBlocked, peerVoiceUsable } =
    resolveVoiceConnectivity(voiceEntry, { localJoined: voiceJoined });
  const peerSpeaking = isSelf
    ? localSpeaking
    : peerVoiceUsable &&
      !voiceEntry?.muted &&
      !voiceEntry?.deafened &&
      voiceSpeakingPeers.some((s) => normName(s) === peerKey);
  const peerVolOv = resolvePeerVoiceOverride(
    voicePeerOverrides,
    p.username,
    useAppStore.getState().peerWatcherIds,
  );
  const peerLocallyMuted = !isSelf && peerVolOv.muted;
  const hasMemberActions =
    isSelf ||
    canManageAdmin ||
    voiceEnabled ||
    peerInVoice ||
    (canQuickFixFps && Boolean(p.suggestedFpsScale)) ||
    canQuickAlign;

  return {
    peerKey,
    isSelf,
    canQuickFixFps,
    canQuickAlign,
    isRowHost,
    isRowAdmin,
    canManageAdmin,
    voiceEntry,
    peerInVoice,
    peerVoiceBlocked,
    peerVoiceUsable,
    peerSpeaking,
    peerVolOv,
    peerLocallyMuted,
    hasMemberActions,
  };
}

export const MEMBER_PROFILE_CARD_WIDTH = 252;

export interface MemberMenuCoords {
  peerKey: string;
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  origin?: string;
  placement: "top" | "bottom";
}

function formatPeerMismatchFileLabel(rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return "";
  const code = parseEpisodeCode(trimmed);
  const badge = code ? formatEpisodeBadge(code) : null;
  const parsed = formatDisplayMediaTitle(trimmed);
  if (badge) {
    const show = parsed.subtitle || parsed.title;
    return show ? `${badge} · ${show}` : badge;
  }
  return parsed.title || trimmed;
}

function formatQuietSessionDuration(joinedAtMs: number, nowMs: number): string {
  const isAr = getLocale() === "ar";
  if (!Number.isFinite(joinedAtMs) || joinedAtMs <= 0) return isAr ? "دخل للتو" : "Just joined";
  const secs = Math.max(0, Math.floor((nowMs - joinedAtMs) / 1000));
  if (secs < 60) return isAr ? "دخل للتو" : "Just joined";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return isAr ? `منذ ${mins} د` : `${mins}m in room`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (isAr) {
    return remMins > 0 ? `منذ ${hours} س ${remMins} د` : `منذ ${hours} س`;
  }
  return remMins > 0 ? `${hours}h ${remMins}m in room` : `${hours}h in room`;
}

export function computeMemberCardCoords(
  peerKey: string,
  anchor: HTMLElement,
  fallbackStripEl?: HTMLElement | null,
): MemberMenuCoords {
  const rect = anchor.getBoundingClientRect();
  const sidebarEl = anchor.closest(".ep-chat-sidebar") as HTMLElement | null;
  const boundsRect = sidebarEl?.getBoundingClientRect() ?? fallbackStripEl?.getBoundingClientRect() ?? null;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const menuW = MEMBER_PROFILE_CARD_WIDTH;
  const estMenuH = 248;

  let minLeft = boundsRect ? Math.max(10, Math.round(boundsRect.left + 10)) : 10;
  let maxLeft = boundsRect
    ? Math.min(vw - menuW - 10, Math.round(boundsRect.right - menuW - 10))
    : vw - menuW - 10;
  if (maxLeft < minLeft) {
    minLeft = 10;
    maxLeft = Math.max(10, vw - menuW - 10);
  }

  const anchorCenterX = rect.left + rect.width / 2;
  const boundsCenterX = boundsRect ? boundsRect.left + boundsRect.width / 2 : vw / 2;
  const isWideCard = rect.width >= 80;

  let left: number;
  let originX: number;
  if (isWideCard) {
    const preferredLeft =
      anchorCenterX > boundsCenterX ? Math.round(rect.right - menuW) : Math.round(rect.left);
    left = Math.max(10, Math.min(preferredLeft, Math.max(10, vw - menuW - 10)));
    originX = anchorCenterX > boundsCenterX ? menuW - 20 : 20;
  } else {
    const preferredLeft = Math.round(anchorCenterX - menuW / 2);
    left = Math.max(minLeft, Math.min(preferredLeft, maxLeft));
    originX = Math.max(20, Math.min(menuW - 20, Math.round(anchorCenterX - left)));
  }

  const spaceBelow = vh - rect.bottom - 14;
  const spaceAbove = rect.top - 12;
  const openUpward =
    spaceBelow < estMenuH + 8 && (spaceAbove >= estMenuH + 8 || spaceAbove > spaceBelow);
  if (openUpward) {
    const bottom = Math.max(12, Math.round(vh - rect.top + 8));
    return { peerKey, left, width: menuW, bottom, origin: `${originX}px bottom`, placement: "top" };
  }
  const top = Math.max(12, Math.min(Math.round(rect.bottom + 8), Math.max(12, vh - estMenuH - 12)));
  return { peerKey, left, width: menuW, top, origin: `${originX}px top`, placement: "bottom" };
}

export function MemberActionMenuPortal({
  menuBoxRef,
  menuPeer,
  menuMeta,
  coords,
  exiting,
  effectiveUsername,
  avatarId,
  peerAvatars,
  voiceEnabled: _voiceEnabled,
  busyAdminUser,
  onTogglePeerAdmin,
  onHostMutePeer,
  onKickPeer,
  onFixFps,
  onAlignScene,
  onToggleReady,
  onCloseMenu,
}: {
  menuBoxRef: React.RefObject<HTMLDivElement | null>;
  menuPeer: Participant;
  menuMeta: MemberMetaResult;
  coords: MemberMenuCoords;
  exiting: boolean;
  effectiveUsername: string;
  avatarId: string;
  peerAvatars?: Record<string, AvatarId>;
  voiceEnabled: boolean;
  busyAdminUser: string | null;
  onTogglePeerAdmin: (username: string, grant: boolean) => void;
  onHostMutePeer?: (username: string) => void;
  onKickPeer?: (username: string) => void;
  onFixFps: (scale: number, label?: string | null) => void;
  onAlignScene: () => void;
  onToggleReady?: () => void;
  onCloseMenu: () => void;
}) {
  const setVoicePeerVolume = useVoiceStore((s) => s.setPeerVolume);
  const voiceMuted = useVoiceStore((s) => s.muted);
  const voiceDeafened = useVoiceStore((s) => s.deafened);
  const voiceCaptureHealthy = (menuMeta.voiceEntry?.qualityBars ?? 4) > 1;
  const participantJoinedAt = useSyncStore((s) => s.participantJoinedAt);
  const sessionStartedAt = useSyncStore((s) => s.sessionStartedAt);
  const liveRoomPositionSecs = useSyncStore((s) => s.liveRoomPositionSecs);
  const timelineOffsetSecs = useSyncStore((s) => s.timelineOffsetSecs);
  const timelineScale = useSyncStore((s) => s.timelineScale);
  const timelineSegments = useSyncStore((s) => s.timelineSegments);
  const syncHealth = useSyncStore((s) => s.syncHealth);
  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const localLoaded = usePlayerStore((s) => s.loaded);
  const playerError = usePlayerStore((s) => s.playerError);

  const [confirmKick, setConfirmKick] = useState(false);
  useEffect(() => {
    setConfirmKick(false);
  }, [menuPeer.username]);

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const prevCardRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const prevCardPeerRef = useRef<string>(menuPeer.username.trim().toLowerCase());
  const [contentSwapTick, setContentSwapTick] = useState(0);

  useLayoutEffect(() => {
    const el = menuBoxRef.current;
    if (!el || exiting) return;
    const nextRect = el.getBoundingClientRect();
    const curPeerKey = menuPeer.username.trim().toLowerCase();
    const prevRect = prevCardRectRef.current;
    const prevPeerKey = prevCardPeerRef.current;
    prevCardRectRef.current = {
      left: nextRect.left,
      top: nextRect.top,
      width: nextRect.width,
      height: nextRect.height,
    };
    prevCardPeerRef.current = curPeerKey;

    if (!prevRect || prevPeerKey === curPeerKey || prefersReducedMotion()) return;

    setContentSwapTick((t) => t + 1);
    const dx = prevRect.left - nextRect.left;
    const dy = prevRect.top - nextRect.top;
    const sx = nextRect.width > 0 ? Math.max(0.82, Math.min(1.22, prevRect.width / nextRect.width)) : 1;
    const sy = nextRect.height > 0 ? Math.max(0.82, Math.min(1.22, prevRect.height / nextRect.height)) : 1;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) {
      return;
    }

    el.style.transition = "none";
    el.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
    void el.offsetWidth;
    el.style.transition =
      "transform 420ms var(--spring-fluid), box-shadow 260ms var(--ease-glass), background-image 260ms var(--ease-glass)";
    el.style.transform = "translate3d(0, 0, 0) scale(1, 1)";
    const cleanup = window.setTimeout(() => {
      if (menuBoxRef.current) {
        menuBoxRef.current.style.transition = "";
        menuBoxRef.current.style.transform = "";
      }
    }, 440);
    return () => window.clearTimeout(cleanup);
  }, [menuPeer.username, coords.left, coords.top, coords.bottom, exiting, menuBoxRef]);

  const resolvedAvatarId = resolvePeerAvatarId(
    menuPeer.username,
    effectiveUsername,
    avatarId,
    peerAvatars,
  );
  const accentRgb = resolveAvatarAccentRgb(resolvedAvatarId);
  const posterVars = avatarPosterCssVars(resolveAvatarPosterPalette(resolvedAvatarId));
  const adminBusy = busyAdminUser === menuPeer.username;
  const { t, dir, locale } = useI18n();
  const isAr = locale === "ar";
  const roleBadgeLabel = menuMeta.isRowHost
    ? (isAr ? "المضيف" : "Host")
    : menuMeta.isRowAdmin
      ? (isAr ? "مشرف" : "Admin")
      : menuMeta.peerInVoice
        ? (isAr ? "في الصوت" : "In Voice")
        : menuMeta.isSelf
          ? (isAr ? "أنت" : "You")
          : (isAr ? "مشاهد" : "Viewer");
  const joinedAtMs = participantJoinedAt[menuMeta.peerKey] ?? sessionStartedAt;
  const sessionElapsed = formatQuietSessionDuration(joinedAtMs, nowMs);
  const localHasFile = localLoaded && !playerError && Boolean(selectedFileName?.trim());
  const hasTimelineAlignment =
    !isIdentityTransform({ offsetSecs: timelineOffsetSecs, scale: timelineScale }) ||
    timelineSegments.length > 1;
  const scaleCalibrated = Math.abs(timelineScale - 1.0) > 0.001;
  const matchBadge = formatParticipantMatchBadge(menuPeer, {
    localHasFile,
    isSelf: menuMeta.isSelf,
    aligned: hasTimelineAlignment,
    scaleCalibrated,
  });

  const peerHasFile = menuMeta.isSelf ? localHasFile : Boolean(menuPeer.fileName?.trim());
  const selfReadyActive = peerHasFile && menuPeer.isReady;
  const hasSelfReadyAction = Boolean(menuMeta.isSelf && onToggleReady);
  const hasQuickFpsAction = Boolean(menuMeta.canQuickFixFps && menuPeer.suggestedFpsScale);
  const roomControl = useSyncStore((s) => s.roomControl);
  const canModeratePeer =
    (roomControl.localIsHost || roomControl.localIsAdmin) &&
    !menuMeta.isSelf &&
    !menuMeta.isRowHost &&
    !(roomControl.localIsAdmin && !roomControl.localIsHost && menuMeta.isRowAdmin);
  const canHostMuteThisPeer =
    canModeratePeer && Boolean(onHostMutePeer) && menuMeta.peerInVoice && !Boolean(menuMeta.voiceEntry?.muted);
  const canKickThisPeer = canModeratePeer && Boolean(onKickPeer);
  const hasFooterActions = Boolean(menuMeta.canManageAdmin || canHostMuteThisPeer || canKickThisPeer);
  const pingInfo = menuMeta.isSelf
    ? resolveSelfPingInfo(syncHealth)
    : resolvePeerPingInfo(menuPeer, menuMeta.voiceEntry);
  const driftInfo = !menuMeta.isSelf
    ? computeParticipantDrift(menuPeer, liveRoomPositionSecs)
    : null;
  const animClass =
    coords.placement === "top"
      ? exiting
        ? "ep-profile-card-out-up pointer-events-none"
        : "ep-profile-card-in-up"
      : exiting
        ? "ep-profile-card-out pointer-events-none"
        : "ep-profile-card-in";

  if (typeof document === "undefined") return null;

  const validJoinedAtMs =
    typeof joinedAtMs === "number" && Number.isFinite(joinedAtMs) && joinedAtMs > 0
      ? joinedAtMs
      : null;

  const readyLabel = selfReadyActive
    ? isAr
      ? "جاهز"
      : "Ready"
    : !peerHasFile
      ? isAr
        ? "غير جاهز"
        : "Not ready"
      : isAr
        ? "بانتظار التشغيل"
        : "Waiting";

  const showRoleInHeader =
    menuMeta.isRowHost ||
    menuMeta.isRowAdmin ||
    (!menuMeta.isSelf && !menuMeta.peerInVoice);
  const identityElapsed =
    validJoinedAtMs !== null
      ? sessionElapsed
      : showRoleInHeader
        ? null
        : isAr
          ? "دخل للتو"
          : "Just joined";
  const peerRemoteVoiceLabel =
    !menuMeta.isSelf && menuMeta.peerInVoice
      ? menuMeta.voiceEntry?.deafened
        ? isAr
          ? "صامت"
          : "Deafened"
        : menuMeta.voiceEntry?.muted
          ? isAr
            ? "مكتوم"
            : "Mic muted"
          : null
      : null;

  const isRemoteMismatch =
    !hasSelfReadyAction && matchBadge.isMismatch && Boolean(matchBadge.text);

  return createPortal(
    <div
      ref={menuBoxRef}
      dir={dir}
      role="dialog"
      aria-label={isAr ? `ملف ${menuPeer.username}` : `Profile for ${menuPeer.username}`}
      style={
        {
          ...posterVars,
          "--ep-profile-accent": accentRgb,
          left: `${coords.left}px`,
          width: `${coords.width ?? MEMBER_PROFILE_CARD_WIDTH}px`,
          ...(coords.origin ? { transformOrigin: coords.origin } : {}),
          ...(coords.top !== undefined ? { top: `${coords.top}px` } : {}),
          ...(coords.bottom !== undefined ? { bottom: `${coords.bottom}px` } : {}),
        } as CSSProperties
      }
      className={`${animClass} ep-member-profile-card fixed z-[80] max-h-[calc(100vh-24px)] overflow-x-hidden overflow-y-auto rounded-[20px] p-0 flex flex-col`}
    >
      <div
        key={contentSwapTick}
        className={contentSwapTick > 0 ? "ep-profile-content-swap flex flex-col" : "flex flex-col"}
      >
        <div className="relative ep-profile-poster ep-profile-poster-compact h-[52px] w-full">
          <ProfilePosterArt avatarId={resolvedAvatarId} compact className="absolute inset-0" />
          {pingInfo.rttMs !== null && (
            <GlassHoverTip
              label={`${pingInfo.label} · ${pingInfo.detail}`}
              placement="top"
              className="absolute top-2.5 end-3 z-10 inline-flex"
            >
              <span
                dir="ltr"
                className={`inline-flex items-center gap-1 shrink-0 num text-[11px] font-semibold leading-none [unicode-bidi:isolate] cursor-default ${
                  pingInfo.isPoor ? "text-bad" : "text-ok"
                }`}
              >
                <PartySignalIcon
                  tier={pingInfo.isPoor ? "poor" : "good"}
                  size={12}
                  className="shrink-0"
                />
                <span>{pingInfo.rttMs}</span>
              </span>
            </GlassHoverTip>
          )}
        </div>
        <div className={`px-3.5 flex flex-col ${hasFooterActions ? "pb-2" : "pb-2.5"}`}>
        {/* Header: overlapping avatar + person & session context */}
        <div className="flex items-end gap-2.5 -mt-6 relative z-10">
          <span className="ep-profile-avatar-halo shrink-0">
            <PresenceAvatar
              avatarId={resolvedAvatarId}
              size={42}
              speaking={false}
            />
          </span>

          <div className="min-w-0 flex-1 flex flex-col justify-center gap-0.5 pb-0.5">
            <div className="flex items-center gap-1 min-w-0">
              <span
                title={menuPeer.username}
                className="text-[14px] font-semibold tracking-[-0.015em] text-white leading-tight truncate"
              >
                {menuPeer.username}
              </span>
              <VerifiedBadge username={menuPeer.username} size="xs" />
            </div>

            <div
              title={showRoleInHeader && peerRemoteVoiceLabel && identityElapsed ? identityElapsed : undefined}
              className="text-[11.5px] font-medium leading-tight text-white/45 truncate"
            >
              {showRoleInHeader ? (
                <>
                  <span className="text-white/60">{roleBadgeLabel}</span>
                  {peerRemoteVoiceLabel ? (
                    <>
                      <span className="text-white/25" aria-hidden="true">
                        {" · "}
                      </span>
                      <span className="text-bad/85">{peerRemoteVoiceLabel}</span>
                    </>
                  ) : identityElapsed ? (
                    <>
                      <span className="text-white/25" aria-hidden="true">
                        {" · "}
                      </span>
                      <span className="text-white/40">{identityElapsed}</span>
                    </>
                  ) : null}
                </>
              ) : peerRemoteVoiceLabel ? (
                <>
                  <span className="text-bad/85">{peerRemoteVoiceLabel}</span>
                  {identityElapsed && (
                    <>
                      <span className="text-white/25" aria-hidden="true">
                        {" · "}
                      </span>
                      <span className="text-white/40">{identityElapsed}</span>
                    </>
                  )}
                </>
              ) : (
                identityElapsed
              )}
            </div>
          </div>
        </div>

        {/* Body Grid: uniform w-4 (16px) icon column, gap-2.5 (10px), h-7 (28px) rows */}
        <div className="mt-3 flex flex-col gap-1">
          {/* Ready / Mismatch Status row */}
          <div className="h-7 flex items-center justify-between gap-2 min-w-0">
            <span className="inline-flex items-center gap-2.5 min-w-0">
              <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                {isRemoteMismatch ? (
                  <PartyMismatchIcon size={15} className="text-warn" />
                ) : (
                  <PlayerReadyIcon ready={selfReadyActive} size={13} />
                )}
              </span>
              <span
                className={`text-[12px] font-medium leading-none truncate ${
                  isRemoteMismatch
                    ? "text-warn"
                    : selfReadyActive
                      ? "text-white/85"
                      : !peerHasFile
                        ? "text-white/50"
                        : "text-warn"
                }`}
              >
                {isRemoteMismatch ? matchBadge.text : readyLabel}
              </span>
            </span>

            {hasSelfReadyAction && onToggleReady ? (
              <span
                title={
                  !localHasFile
                    ? isAr
                      ? "افتح فيديو أولاً لتحديد أنك جاهز"
                      : "Open a video first to mark yourself ready"
                    : undefined
                }
                className="inline-flex items-center shrink-0"
              >
                <GlassSwitch
                  checked={selfReadyActive}
                  disabled={!localHasFile}
                  ariaLabel={
                    selfReadyActive
                      ? isAr
                        ? "تحديد كغير جاهز"
                        : "Mark Not Ready"
                      : isAr
                        ? "تحديد كجاهز"
                        : "Mark Ready"
                  }
                  onChange={onToggleReady}
                />
              </span>
            ) : hasQuickFpsAction && menuPeer.suggestedFpsScale ? (
              <button
                type="button"
                onClick={() => {
                  onFixFps(menuPeer.suggestedFpsScale!, menuPeer.suggestedFpsLabel);
                }}
                className="ep-press shrink-0 h-6 px-2.5 rounded-full bg-white/[0.08] hover:bg-white/[0.15] text-[11px] font-medium text-white inline-flex items-center gap-1 cursor-pointer"
              >
                <PartyFpsMatchIcon size={11} />
                <span>{isAr ? "ضبط FPS" : "Fix FPS"}</span>
              </button>
            ) : menuMeta.canQuickAlign ? (
              <button
                type="button"
                onClick={() => {
                  onCloseMenu();
                  onAlignScene();
                }}
                className="ep-press shrink-0 h-6 px-2.5 rounded-full bg-warn/15 hover:bg-warn/25 text-[11px] font-medium text-warn inline-flex items-center gap-1 cursor-pointer"
              >
                <PartyAlignSceneIcon size={11} />
                <span>{isAr ? "مزامنة" : "Align"}</span>
              </button>
            ) : driftInfo && driftInfo.level !== "ok" ? (
              <span
                dir="ltr"
                title={driftInfo.detail}
                className={`num text-[11.5px] font-medium shrink-0 ${
                  driftInfo.level === "bad" ? "text-bad" : "text-warn"
                }`}
              >
                {driftInfo.deltaSecs >= 0 ? "+" : "-"}
                {driftInfo.absSecs.toFixed(1)}s
              </span>
            ) : !isRemoteMismatch && !peerHasFile ? (
              <span className="truncate text-[11.5px] font-medium text-white/40">
                {isAr ? "بلا فيديو" : "No video"}
              </span>
            ) : !isRemoteMismatch &&
              !matchBadge.isMismatch &&
              Boolean(matchBadge.text) &&
              (((menuPeer.fileMatch === "sameLengthDifferentEncode" ||
                menuPeer.sourceRelation === "differentCut") &&
                hasTimelineAlignment) ||
                (menuPeer.sourceRelation === "fpsMismatch" && scaleCalibrated)) ? (
              <span className="truncate text-[11.5px] font-medium text-white/45">
                {matchBadge.text}
              </span>
            ) : null}
          </div>

          {isRemoteMismatch && localHasFile && Boolean(menuPeer.fileName?.trim()) && (
            <div className="ps-[26px] -mt-1.5 pb-1 min-w-0">
              <GlassHoverTip label={menuPeer.fileName!} placement="top" className="block max-w-full">
                <div
                  dir="auto"
                  className="truncate rtl:text-right text-[11px] font-medium text-white/45 leading-snug cursor-default"
                >
                  {formatPeerMismatchFileLabel(menuPeer.fileName!)}
                </div>
              </GlassHoverTip>
            </div>
          )}

          {/* Voice Control row */}
          {menuMeta.peerInVoice && (
            menuMeta.isSelf ? (
              !voiceCaptureHealthy ? (
                <div className="h-7 flex items-center gap-2.5 min-w-0">
                  <span className="w-4 h-4 inline-flex items-center justify-center shrink-0 text-bad">
                    <AppMicIcon muted size={15} />
                  </span>
                  <span className="text-[12px] font-medium text-bad truncate">
                    {isAr ? "مشكلة في الميكروفون — تحقق من الصوت" : "Mic input issue — check audio"}
                  </span>
                </div>
              ) : (
                <div className="h-7 flex items-center justify-between gap-2 min-w-0">
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-4 h-4 inline-flex items-center justify-center shrink-0 ${
                        voiceMuted || voiceDeafened ? "text-bad/80" : "text-white/75"
                      }`}
                    >
                      <AppVoiceWaveIcon
                        active={!voiceMuted && !voiceDeafened}
                        speaking={menuMeta.peerSpeaking && !voiceMuted && !voiceDeafened}
                        size={15}
                      />
                    </span>
                    <span className="text-[12px] font-medium text-white/75 truncate">
                      {voiceDeafened
                        ? (isAr ? "صامت" : "Deafened")
                        : voiceMuted
                          ? (isAr ? "الميكروفون مكتوم" : "Mic muted")
                          : (isAr ? "الميكروفون نشط" : "Mic active")}
                    </span>
                  </span>
                  <div className="flex items-center gap-0.5 -me-1 shrink-0">
                    <GlassHoverTip
                      label={
                        voiceMuted || voiceDeafened
                          ? isAr
                            ? "إلغاء كتم الميكروفون"
                            : "Unmute mic"
                          : isAr
                            ? "كتم الميكروفون"
                            : "Mute mic"
                      }
                    >
                      <button
                        type="button"
                        aria-label={
                          voiceMuted || voiceDeafened
                            ? isAr
                              ? "إلغاء كتم الميكروفون"
                              : "Unmute mic"
                            : isAr
                              ? "كتم الميكروفون"
                              : "Mute mic"
                        }
                        onClick={() => {
                          toggleVoiceMute();
                        }}
                        className={`ep-press w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer ${
                          voiceMuted || voiceDeafened
                            ? "bg-bad/15 text-bad hover:bg-bad/25"
                            : "text-white/65 hover:bg-white/[0.08] hover:text-white"
                        }`}
                      >
                        <AppMicIcon muted={voiceMuted || voiceDeafened} size={14} />
                      </button>
                    </GlassHoverTip>
                    <GlassHoverTip
                      label={
                        voiceDeafened
                          ? isAr
                            ? "تشغيل السماعات"
                            : "Undeafen"
                          : isAr
                            ? "كتم السماعات"
                            : "Deafen"
                      }
                    >
                      <button
                        type="button"
                        aria-label={
                          voiceDeafened
                            ? isAr
                              ? "تشغيل السماعات"
                              : "Undeafen"
                            : isAr
                              ? "كتم السماعات"
                              : "Deafen"
                        }
                        onClick={() => {
                          toggleVoiceDeafen();
                        }}
                        className={`ep-press w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer ${
                          voiceDeafened
                            ? "bg-bad/15 text-bad hover:bg-bad/25"
                            : "text-white/65 hover:bg-white/[0.08] hover:text-white"
                        }`}
                      >
                        <AppHeadphonesIcon deafened={voiceDeafened} size={14} />
                      </button>
                    </GlassHoverTip>
                  </div>
                </div>
              )
            ) : menuMeta.peerVoiceBlocked ? (
              <div className="h-7 flex items-center gap-2.5 min-w-0">
                <span className="w-4 h-4 inline-flex items-center justify-center shrink-0 text-warn">
                  <AppMicIcon muted size={15} />
                </span>
                <span className="text-[12px] font-medium text-warn truncate">
                  {isAr ? "الصوت محجوب · تحقق من الشبكة" : "Voice blocked · Check network"}
                </span>
              </div>
            ) : (
              <div className="h-7 flex items-center gap-2.5 min-w-0">
                  <GlassHoverTip
                    label={
                      menuMeta.peerLocallyMuted
                        ? isAr ? "إلغاء كتم الصوت" : "Unmute in Voice"
                        : isAr ? "كتم الصوت عندي" : "Mute in Voice"
                    }
                  >
                    <button
                      type="button"
                      aria-label={
                        menuMeta.peerLocallyMuted
                          ? isAr ? "إلغاء كتم الصوت" : "Unmute in Voice"
                          : isAr ? "كتم الصوت عندي" : "Mute in Voice"
                      }
                      onClick={() =>
                        setVoicePeerVolume(
                          menuPeer.username,
                          menuMeta.peerVolOv.volume,
                          !menuMeta.peerVolOv.muted,
                        )
                      }
                      className={`ep-press w-6 h-6 -mx-1 rounded-full inline-flex items-center justify-center shrink-0 cursor-pointer ${
                        menuMeta.peerLocallyMuted
                          ? "bg-bad/15 text-bad hover:bg-bad/25"
                          : "text-white/75 hover:bg-white/[0.08] hover:text-white"
                      }`}
                    >
                      <PlayerVolumeIcon
                        muted={
                          menuMeta.peerLocallyMuted ||
                          Math.round(menuMeta.peerVolOv.volume * 100) === 0
                        }
                        size={15}
                      />
                    </button>
                  </GlassHoverTip>

                  <div
                    className={`flex-1 min-w-0 transition-opacity ${
                      menuMeta.peerLocallyMuted ? "opacity-45" : "opacity-100"
                    }`}
                  >
                    <Scrubber
                      ariaLabel={
                        isAr
                          ? `مستوى صوت ${menuPeer.username}`
                          : `${menuPeer.username} voice volume`
                      }
                      min={0}
                      max={200}
                      step={5}
                      value={Math.round(menuMeta.peerVolOv.volume * 100)}
                      alwaysShowThumb
                      formatTooltip={(v) => `${Math.round(v)}%`}
                      onChange={(v) =>
                        setVoicePeerVolume(
                          menuPeer.username,
                          v / 100,
                          v > 0 ? false : menuMeta.peerVolOv.muted,
                        )
                      }
                    />
                  </div>

                  <span
                    title={
                      Math.round(menuMeta.peerVolOv.volume * 100) !== 100
                        ? isAr
                          ? "انقر مرتين للإعادة إلى 100%"
                          : "Double-click to reset to 100%"
                        : undefined
                    }
                    onDoubleClick={() => {
                      if (Math.round(menuMeta.peerVolOv.volume * 100) !== 100) {
                        setVoicePeerVolume(menuPeer.username, 1, menuMeta.peerVolOv.muted);
                      }
                    }}
                    className={`num text-[11.5px] font-medium w-8 text-end shrink-0 select-none transition-colors ${
                      menuMeta.peerLocallyMuted
                        ? "text-white/35"
                        : Math.round(menuMeta.peerVolOv.volume * 100) !== 100
                          ? "text-white/85 hover:text-white cursor-pointer"
                          : "text-white/50"
                    }`}
                  >
                    {Math.round(menuMeta.peerVolOv.volume * 100)}%
                  </span>
                </div>
            )
          )}

          {/* Moderation actions (quiet whitespace separation, exact same w-4 icon column) */}
          {hasFooterActions && (
            <div className="mt-1.5 flex flex-col gap-1">
              {menuMeta.canManageAdmin && (
                <button
                  type="button"
                  disabled={Boolean(busyAdminUser)}
                  onClick={() => {
                    onTogglePeerAdmin(menuPeer.username, !menuMeta.isRowAdmin);
                    onCloseMenu();
                  }}
                  className={`ep-press w-[calc(100%+16px)] -mx-2 px-2 h-7 rounded-lg hover:bg-white/[0.06] flex items-center gap-2.5 text-start text-[12px] font-medium cursor-pointer disabled:opacity-50 ${
                    menuMeta.isRowAdmin
                      ? "text-white/55 hover:text-bad"
                      : "text-white/60 hover:text-white"
                  }`}
                >
                  <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                    <PartyAdminIcon size={15} revoke={menuMeta.isRowAdmin} />
                  </span>
                  <span className="truncate">
                    {adminBusy
                      ? t("common.updating")
                      : menuMeta.isRowAdmin
                        ? t("room.removeAdmin")
                        : t("room.makeAdmin")}
                  </span>
                </button>
              )}

              {canHostMuteThisPeer && onHostMutePeer && (
                <button
                  type="button"
                  onClick={() => {
                    onHostMutePeer(menuPeer.username);
                    onCloseMenu();
                  }}
                  className="ep-press w-[calc(100%+16px)] -mx-2 px-2 h-7 rounded-lg hover:bg-white/[0.06] flex items-center gap-2.5 text-start text-[12px] font-medium text-white/55 hover:text-white cursor-pointer"
                >
                  <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                    <AppMicIcon muted size={15} />
                  </span>
                  <span className="truncate">{t("room.muteMicForRoom")}</span>
                </button>
              )}

              {canKickThisPeer && onKickPeer && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirmKick) {
                      onKickPeer(menuPeer.username);
                      setConfirmKick(false);
                      onCloseMenu();
                    } else {
                      setConfirmKick(true);
                    }
                  }}
                  className={`ep-press w-[calc(100%+16px)] -mx-2 px-2 h-7 rounded-lg flex items-center gap-2.5 text-start text-[12px] font-medium cursor-pointer ${
                    confirmKick
                      ? "bg-bad/15 text-bad"
                      : "text-white/55 hover:text-bad hover:bg-white/[0.06]"
                  }`}
                >
                  <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                    <AppCloseIcon size={13.5} />
                  </span>
                  <span className="truncate">
                    {confirmKick ? t("common.confirmRemove") : t("room.removeFromRoom")}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function resolveMemberAvatarStatus(opts: {
  isSelf: boolean;
  voiceCaptureHealthy: boolean;
  inVoice: boolean;
  voiceMutedOrDeafened: boolean;
  locallyMuted: boolean;
  isMismatch: boolean;
  isReady: boolean;
  showReadyCheck?: boolean;
}): PresenceStatus {
  if (opts.isSelf && opts.inVoice && !opts.voiceCaptureHealthy) return "alert";
  if (opts.inVoice && (opts.voiceMutedOrDeafened || opts.locallyMuted)) return "muted";
  if (opts.isMismatch) return "mismatch";
  if (!opts.isReady) return "notReady";
  if (opts.showReadyCheck) return "ready";
  return "none";
}

export function clearAvatarHopSpots(): void {
  avatarZoneSpots.clear();
  liveAvatarRefs.clear();
}

export type AvatarHopZone = "voice" | "watching" | "stage";

interface RecordedAvatarSpot {
  zone: AvatarHopZone;
  left: number;
  top: number;
  width: number;
  height: number;
  ts: number;
}

const avatarZoneSpots = new Map<string, RecordedAvatarSpot>();
const liveAvatarRefs = new Map<string, { zone: AvatarHopZone; els: Set<HTMLSpanElement> }>();

function getUntransformedRect(node: HTMLElement): { left: number; top: number; width: number; height: number } {
  let left = 0;
  let top = 0;
  let cur: HTMLElement | null = node;
  while (cur) {
    left += cur.offsetLeft;
    top += cur.offsetTop;
    cur = cur.offsetParent as HTMLElement | null;
  }
  let scrollParent: HTMLElement | null = node.parentElement;
  while (scrollParent && scrollParent !== document.body && scrollParent !== document.documentElement) {
    left -= scrollParent.scrollLeft;
    top -= scrollParent.scrollTop;
    scrollParent = scrollParent.parentElement;
  }
  return {
    left: left - (typeof window !== "undefined" ? window.scrollX : 0),
    top: top - (typeof window !== "undefined" ? window.scrollY : 0),
    width: node.offsetWidth,
    height: node.offsetHeight,
  };
}

/**
 * Tracks an avatar's last screen position per zone ("voice" vs "watching" vs "stage") and plays
 * a smooth 60fps GPU-composited Liquid Glass FLIP hop via Web Animations API (`clone.animate`).
 */
export function useAvatarHopRef(peerKey: string, zone: AvatarHopZone, enabled = true) {
  const elRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const el = elRef.current;
    if (!enabled || !el || !peerKey || typeof document === "undefined") return;

    const toRect = el.getBoundingClientRect();
    if (toRect.width <= 0 || toRect.height <= 0) return;
    const baseW = el.offsetWidth || toRect.width;
    const baseH = el.offsetHeight || toRect.height;

    const now = performance.now();
    let prev: RecordedAvatarSpot | undefined;
    let matchedSourceEl: HTMLSpanElement | null = null;
    let fallbackSourceEl: HTMLSpanElement | null = null;
    let fallbackPrev: RecordedAvatarSpot | undefined;
    for (const live of liveAvatarRefs.values()) {
      if (live.zone === zone) continue;
      for (const candidate of live.els) {
        if (!candidate.isConnected) continue;
        // Match same peerKey stored under `<zone>:<peerKey>`
        if (candidate.dataset.hopPeer !== peerKey) continue;
        const lr = candidate.getBoundingClientRect();
        if (lr.width > 0 && lr.height > 0) {
          const spot: RecordedAvatarSpot = {
            zone: live.zone,
            left: lr.left,
            top: lr.top,
            width: lr.width,
            height: lr.height,
            ts: now,
          };
          if (!candidate.closest('[aria-hidden="true"]')) {
            matchedSourceEl = candidate;
            prev = spot;
            break;
          }
          if (!fallbackSourceEl) {
            fallbackSourceEl = candidate;
            fallbackPrev = spot;
          }
        }
      }
      if (matchedSourceEl) break;
    }
    if (!prev && fallbackPrev) {
      prev = fallbackPrev;
      matchedSourceEl = fallbackSourceEl;
    }
    if (!prev) {
      prev = avatarZoneSpots.get(peerKey);
    }

    el.dataset.hopPeer = peerKey;
    const regKey = `${zone}:${peerKey}`;
    let entry = liveAvatarRefs.get(regKey);
    if (!entry) {
      entry = { zone, els: new Set() };
      liveAvatarRefs.set(regKey, entry);
    }
    entry.els.add(el);

    avatarZoneSpots.set(peerKey, {
      zone,
      left: toRect.left,
      top: toRect.top,
      width: toRect.width,
      height: toRect.height,
      ts: now,
    });

    let activeAnim: Animation | null = null;
    let landTimer = 0;
    let landCleanupTimer = 0;
    let activeClone: HTMLElement | null = null;
    let cleaned = false;
    const prevOpacity = el.style.opacity;
    const prevSourceVis = matchedSourceEl ? matchedSourceEl.style.visibility : "";

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (landTimer) {
        window.clearTimeout(landTimer);
        landTimer = 0;
      }
      if (landCleanupTimer) {
        window.clearTimeout(landCleanupTimer);
        landCleanupTimer = 0;
      }
      if (activeAnim) {
        activeAnim.onfinish = null;
        activeAnim.oncancel = null;
        activeAnim.cancel();
        activeAnim = null;
      }
      el.style.opacity = prevOpacity;
      if (matchedSourceEl?.isConnected) {
        matchedSourceEl.style.visibility = prevSourceVis;
      }
      if (activeClone?.parentNode) {
        activeClone.parentNode.removeChild(activeClone);
      }
      activeClone = null;
    };

    if (
      prev &&
      prev.zone !== zone &&
      now - prev.ts < 700 &&
      !prefersReducedMotion()
    ) {
      const fromCx = prev.left + prev.width / 2;
      const fromCy = prev.top + prev.height / 2;
      const rawRect = getUntransformedRect(el);
      const useRaw =
        rawRect.width > 0 &&
        rawRect.height > 0 &&
        Math.abs(rawRect.left - toRect.left) <= 48 &&
        Math.abs(rawRect.top - toRect.top) <= 48;
      const restRect = useRaw ? rawRect : toRect;
      const toCx = restRect.left + restRect.width / 2;
      const toCy = restRect.top + restRect.height / 2;
      const isStageHop = prev.zone === "stage" || zone === "stage";

      if (Math.abs(fromCx - toCx) > 4 || Math.abs(fromCy - toCy) > 4) {
        const fromScale = Math.max(0.32, Math.min(2.4, prev.width / baseW));
        const clone = el.cloneNode(true) as HTMLElement;
        clone.querySelectorAll<HTMLElement>("*").forEach((node) => {
          node.style.animation = "none";
        });
        clone.style.animation = "none";
        clone.style.opacity = "1";
        clone.style.position = "fixed";
        clone.style.left = "0px";
        clone.style.top = "0px";
        clone.style.width = `${baseW}px`;
        clone.style.height = `${baseH}px`;
        clone.style.margin = "0";
        clone.style.pointerEvents = "none";
        clone.style.zIndex = isStageHop ? "95" : "85";
        clone.style.transformOrigin = "center center";
        clone.style.willChange = "transform";

        const dist = Math.hypot(toCx - fromCx, toCy - fromCy);
        const durationMs = isStageHop
          ? Math.round(Math.min(430, Math.max(340, 310 + dist * 0.16)))
          : 320;
        const arcLift = isStageHop
          ? Math.min(38, Math.max(14, dist * 0.09))
          : Math.min(20, Math.max(8, dist * 0.10));
        const dxAbs = Math.abs(toCx - fromCx);
        const dyAbs = Math.abs(toCy - fromCy);
        const axisBias = (dyAbs - dxAbs) / Math.max(1, dyAbs + dxAbs);

        const STEPS = 16;
        const keyframes: Keyframe[] = [];
        for (let i = 0; i <= STEPS; i++) {
          const t = i / STEPS;
          const ease = 1 - Math.pow(1 - t, 3.2);
          const scale = fromScale + (1 - fromScale) * ease;
          const arc = Math.sin(t * Math.PI);
          const cx = fromCx + (toCx - fromCx) * ease;
          const cy = fromCy + (toCy - fromCy) * ease - arc * arcLift;
          const stretch = arc * (isStageHop ? 0.05 : 0.04);
          const sx = scale * (1 - axisBias * stretch * 0.55);
          const sy = scale * (1 + axisBias * stretch * 0.55);
          const tx = cx - baseW / 2;
          const ty = cy - baseH / 2;
          keyframes.push({
            offset: t,
            transform: `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
          });
        }

        clone.style.transform = String(keyframes[0].transform);
        document.body.appendChild(clone);
        activeClone = clone;

        el.style.opacity = "0";
        if (matchedSourceEl) {
          matchedSourceEl.style.visibility = "hidden";
        }

        if (typeof clone.animate === "function") {
          activeAnim = clone.animate(keyframes, {
            duration: durationMs,
            easing: "linear",
            fill: "forwards",
          });
          activeAnim.onfinish = cleanup;
          activeAnim.oncancel = cleanup;
          landTimer = window.setTimeout(() => {
            landTimer = 0;
            const tile = el.closest<HTMLElement>(".ep-voice-tile");
            if (tile && tile.isConnected) {
              tile.classList.remove("ep-voice-tile-land");
              void tile.offsetWidth;
              tile.classList.add("ep-voice-tile-land");
              landCleanupTimer = window.setTimeout(() => {
                landCleanupTimer = 0;
                if (tile.isConnected) {
                  tile.classList.remove("ep-voice-tile-land");
                }
              }, 260);
            }
          }, Math.round(durationMs * 0.86));
        } else {
          cleanup();
        }
      }
    }

    return () => {
      cleanup();
      const liveEntry = liveAvatarRefs.get(regKey);
      if (liveEntry) {
        liveEntry.els.delete(el);
        if (liveEntry.els.size === 0) {
          liveAvatarRefs.delete(regKey);
        }
      }
      const latest = el.getBoundingClientRect();
      const existingSpot = avatarZoneSpots.get(peerKey);
      if (
        latest.width > 0 &&
        latest.height > 0 &&
        (!existingSpot || existingSpot.zone === zone || performance.now() - existingSpot.ts > 40)
      ) {
        avatarZoneSpots.set(peerKey, {
          zone,
          left: latest.left,
          top: latest.top,
          width: latest.width,
          height: latest.height,
          ts: performance.now(),
        });
      }
    };
  }, [peerKey, zone, enabled]);

  return elRef;
}
