import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { formatParticipantMatchBadge } from "../lib/fileMismatch";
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
import { useFriendsStore } from "../store/useFriendsStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useRecentWatchersStore } from "../store/useRecentWatchersStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVoiceStore, type PeerVoiceOverride } from "../store/useVoiceStore";
import { formatClock } from "./TransportBar";
import { AppAlertIcon, AppCloseIcon, AppHeadphonesIcon, AppMicIcon, AppUserAddIcon } from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { GlassSwitch } from "./ui/GlassSwitch";
import { MenuScreenIcon } from "./ui/MenuIcons";
import {
  PartyAdminIcon,
  PartyAlignSceneIcon,
  PartyFpsMatchIcon,
  PartyHostIcon,
  PartyMismatchIcon,
  PartySignalIcon,
  PartyViewersIcon,
  PlayerReadyIcon,
  type PartySignalTier,
} from "./ui/PlayerIcons";
import { PresenceAvatar, type PresenceStatus } from "./ui/PresenceAvatar";
import { resolveAvatarAccentRgb, resolvePeerAvatarId, type AvatarId } from "./ui/ProfileAvatar";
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
  const rawRtt = participant?.rttMs ?? null;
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
  top?: number;
  bottom?: number;
  origin?: string;
  placement: "top" | "bottom";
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

  let preferredLeft: number;
  if (isWideCard) {
    preferredLeft =
      anchorCenterX > boundsCenterX ? Math.round(rect.right - menuW) : Math.round(rect.left);
  } else {
    preferredLeft = Math.round(anchorCenterX - menuW / 2);
  }

  const left = Math.max(minLeft, Math.min(preferredLeft, maxLeft));
  const originX = isWideCard
    ? anchorCenterX > boundsCenterX
      ? menuW - 20
      : 20
    : Math.max(20, Math.min(menuW - 20, Math.round(anchorCenterX - left)));

  const spaceBelow = vh - rect.bottom - 14;
  const spaceAbove = rect.top - 12;
  const openUpward =
    spaceBelow < estMenuH + 8 && (spaceAbove >= estMenuH + 8 || spaceAbove > spaceBelow);
  if (openUpward) {
    const bottom = Math.max(12, Math.round(vh - rect.top + 8));
    return { peerKey, left, bottom, origin: `${originX}px bottom`, placement: "top" };
  }
  const top = Math.max(12, Math.min(Math.round(rect.bottom + 8), Math.max(12, vh - estMenuH - 12)));
  return { peerKey, left, top, origin: `${originX}px top`, placement: "bottom" };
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

  const friendsList = useFriendsStore((s) => s.friends);
  const blockedUsers = useFriendsStore((s) => s.blockedUsers);
  const outgoingPendingIds = useFriendsStore((s) => s.outgoingPendingIds);
  const recentWatchers = useRecentWatchersStore((s) => s.watchers);
  const [friendReqSent, setFriendReqSent] = useState(false);
  const [confirmKick, setConfirmKick] = useState(false);
  useEffect(() => {
    setConfirmKick(false);
  }, [menuPeer.username]);

  const matchedWatcher = !menuMeta.isSelf
    ? recentWatchers.find(
        (w) =>
          w.username.trim().toLowerCase() === menuMeta.peerKey &&
          Boolean(w.watcherId) &&
          Boolean(w.inviteCap),
      ) ?? null
    : null;
  const isAlreadyFriend = Boolean(
    matchedWatcher
      ? friendsList.some((f) => f.watcherId === matchedWatcher.watcherId)
      : friendsList.some((f) => f.username.trim().toLowerCase() === menuMeta.peerKey),
  );
  const isBlockedPeer = Boolean(
    matchedWatcher && blockedUsers.some((b) => b.watcherId === matchedWatcher.watcherId),
  );
  const isFriendReqPending = Boolean(
    friendReqSent ||
      (matchedWatcher && outgoingPendingIds[matchedWatcher.watcherId]),
  );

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

  return createPortal(
    <div
      ref={menuBoxRef}
      dir={dir}
      role="dialog"
      data-glass-region="true"
      aria-label={isAr ? `ملف ${menuPeer.username}` : `Profile for ${menuPeer.username}`}
      style={
        {
          "--ep-profile-accent": accentRgb,
          left: `${coords.left}px`,
          ...(coords.origin ? { transformOrigin: coords.origin } : {}),
          ...(coords.top !== undefined ? { top: `${coords.top}px` } : {}),
          ...(coords.bottom !== undefined ? { bottom: `${coords.bottom}px` } : {}),
        } as CSSProperties
      }
      className={`${animClass} ep-member-profile-card fixed z-[80] w-[252px] max-h-[calc(100vh-24px)] overflow-y-auto rounded-[18px] p-2.5 flex flex-col`}
    >
      <div
        key={contentSwapTick}
        className={contentSwapTick > 0 ? "ep-profile-content-swap flex flex-col" : "flex flex-col"}
      >
        {/* Zone 1: Identity Header */}
        <div className="px-0.5 pt-0.5 flex items-center gap-2.5">
          <span
            className="inline-flex rounded-full shrink-0"
            style={{
              boxShadow: `0 6px 16px -4px rgba(${accentRgb}, 0.28)`,
            }}
          >
            <PresenceAvatar
              avatarId={resolvedAvatarId}
              size={36}
              speaking={menuMeta.peerSpeaking && !menuMeta.peerLocallyMuted}
            />
          </span>

          <div className="min-w-0 flex-1 flex flex-col justify-center gap-1">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <span className="inline-flex items-center gap-1 min-w-0">
                <span
                  title={menuPeer.username}
                  className="text-[13.5px] font-semibold tracking-[-0.01em] text-white leading-none truncate"
                >
                  {menuPeer.username}
                </span>
                <VerifiedBadge username={menuPeer.username} size="xs" />
              </span>
              <span
                style={{
                  backgroundColor:
                    menuMeta.isRowHost || menuMeta.isRowAdmin
                      ? `rgba(${accentRgb}, 0.16)`
                      : "rgba(255, 255, 255, 0.065)",
                }}
                className="h-[19px] px-2 rounded-full inline-flex items-center gap-1 text-[10px] font-medium text-white/85 leading-none shrink-0"
              >
                {menuMeta.isRowHost ? (
                  <PartyHostIcon size={10} className="shrink-0" />
                ) : menuMeta.isRowAdmin ? (
                  <PartyAdminIcon size={10} className="shrink-0" />
                ) : !menuMeta.isSelf && !menuMeta.peerInVoice ? (
                  <PartyViewersIcon size={10} className="shrink-0 opacity-75" />
                ) : null}
                <span>{roleBadgeLabel}</span>
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] font-medium text-white/45 leading-none min-w-0">
              <span className="truncate">{sessionElapsed}</span>
              {pingInfo.rttMs !== null && (
                <>
                  <span className="text-white/25" aria-hidden="true">
                    ·
                  </span>
                  <span
                    title={pingInfo.detail}
                    className="inline-flex items-center gap-1 shrink-0 num"
                  >
                    <PartySignalIcon tier={pingInfo.tier} size={11} />
                    <span
                      dir="ltr"
                      className={`[unicode-bidi:isolate] ${
                        pingInfo.tier === "poor"
                          ? "text-bad"
                          : pingInfo.tier === "fair"
                            ? "text-warn"
                            : "text-white/65"
                      }`}
                    >
                      {pingInfo.label}
                    </span>
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Zone 2: Playback & Sync Status Block */}
        <div className="mt-2.5 rounded-[10px] bg-white/[0.045] px-2.5 py-2 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium leading-none">
            <span className="inline-flex items-center gap-2 min-w-0">
              <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                <PlayerReadyIcon ready={selfReadyActive} size={13} />
              </span>
              <span
                className={
                  selfReadyActive
                    ? "text-ok"
                    : !peerHasFile
                      ? "text-white/55"
                      : "text-warn"
                }
              >
                {selfReadyActive
                  ? (isAr ? "جاهز" : "Ready")
                  : !peerHasFile
                    ? (isAr ? "غير جاهز" : "Not ready")
                    : (isAr ? "بانتظار التشغيل" : "Waiting")}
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
            ) : (
              driftInfo &&
              driftInfo.level !== "ok" && (
                <span
                  dir="ltr"
                  title={driftInfo.detail}
                  className={`num text-[10.5px] font-medium px-1.5 py-0.5 rounded-md shrink-0 ${
                    driftInfo.level === "bad"
                      ? "bg-bad/15 text-bad"
                      : "bg-warn/15 text-warn"
                  }`}
                >
                  {driftInfo.deltaSecs >= 0 ? "+" : "-"}
                  {driftInfo.absSecs.toFixed(1)}s
                </span>
              )
            )}
          </div>

          {matchBadge.text && (
            <div className="flex items-center justify-between gap-2 text-[11px] leading-tight min-w-0">
              <span className="inline-flex items-center gap-2 min-w-0">
                <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                  {matchBadge.isMismatch ? (
                    <PartyMismatchIcon size={12} className="text-warn" />
                  ) : (
                    <MenuScreenIcon size={12} className="text-white/55" />
                  )}
                </span>
                <span
                  className={`truncate ${
                    matchBadge.isMismatch ? "text-warn" : "text-white/75"
                  }`}
                >
                  {matchBadge.text}
                </span>
              </span>

              {hasQuickFpsAction && menuPeer.suggestedFpsScale ? (
                <button
                  type="button"
                  onClick={() => {
                    onFixFps(menuPeer.suggestedFpsScale!, menuPeer.suggestedFpsLabel);
                  }}
                  className="ep-press shrink-0 h-5.5 px-2 rounded-md bg-white/[0.09] hover:bg-white/[0.16] text-[10.5px] font-medium text-white inline-flex items-center gap-1 cursor-pointer"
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
                  className="ep-press shrink-0 h-5.5 px-2 rounded-md bg-warn/18 hover:bg-warn/28 text-[10.5px] font-medium text-warn inline-flex items-center gap-1 cursor-pointer"
                >
                  <PartyAlignSceneIcon size={11} />
                  <span>{isAr ? "مزامنة" : "Align"}</span>
                </button>
              ) : null}
            </div>
          )}
        </div>

        {/* Zone 3: Voice Controls / Status */}
        {menuMeta.peerInVoice && (
          menuMeta.isSelf ? (
            !voiceCaptureHealthy ? (
              <div className="mt-1.5 rounded-[10px] bg-bad/12 px-2.5 py-2 flex items-center gap-2 text-[11px] font-medium text-bad">
                <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                  <AppAlertIcon size={12} />
                </span>
                <span className="truncate">
                  {isAr ? "مشكلة في الميكروفون — تحقق من الصوت" : "Mic input issue — check audio"}
                </span>
              </div>
            ) : (
              <div className="mt-1.5 rounded-[10px] bg-white/[0.045] px-2.5 py-1.5 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 min-w-0 text-[11px] font-medium text-white/75">
                  <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                    <AppMicIcon
                      muted={voiceMuted || voiceDeafened}
                      speaking={menuMeta.peerSpeaking}
                      size={12}
                    />
                  </span>
                  <span className="truncate">
                    {voiceDeafened
                      ? (isAr ? "صامت" : "Deafened")
                      : voiceMuted
                        ? (isAr ? "الميكروفون مكتوم" : "Mic muted")
                        : (isAr ? "الميكروفون نشط" : "Mic active")}
                  </span>
                </span>
                <div className="flex items-center gap-1 shrink-0">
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
                    title={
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
                    className={`ep-press w-7 h-7 rounded-lg inline-flex items-center justify-center cursor-pointer ${
                      voiceMuted || voiceDeafened
                        ? "bg-bad/20 text-bad hover:bg-bad/30"
                        : "bg-white/[0.06] text-white/85 hover:bg-white/[0.12] hover:text-white"
                    }`}
                  >
                    <AppMicIcon muted={voiceMuted || voiceDeafened} size={13} />
                  </button>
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
                    title={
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
                    className={`ep-press w-7 h-7 rounded-lg inline-flex items-center justify-center cursor-pointer ${
                      voiceDeafened
                        ? "bg-bad/20 text-bad hover:bg-bad/30"
                        : "bg-white/[0.06] text-white/85 hover:bg-white/[0.12] hover:text-white"
                    }`}
                  >
                    <AppHeadphonesIcon deafened={voiceDeafened} size={13} />
                  </button>
                </div>
              </div>
            )
          ) : menuMeta.peerVoiceBlocked ? (
            <div className="mt-1.5 rounded-[10px] bg-warn/10 px-2.5 py-2 flex items-center gap-2 text-[11px] font-medium text-warn">
              <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                <AppAlertIcon size={12} />
              </span>
              <span className="truncate">
                {isAr ? "الصوت محجوب · تحقق من الشبكة" : "Voice blocked · Check network"}
              </span>
            </div>
          ) : (
            <div className="mt-1.5 rounded-[10px] bg-white/[0.045] px-2.5 py-2 space-y-1.5">
              {(menuMeta.voiceEntry?.deafened || menuMeta.voiceEntry?.muted) && (
                <div className="flex items-center gap-2 text-[10.5px] font-medium text-white/50 leading-none">
                  <span className="w-4 h-3 inline-flex items-center justify-center shrink-0">
                    {menuMeta.voiceEntry.deafened ? (
                      <AppHeadphonesIcon deafened size={11} />
                    ) : (
                      <AppMicIcon muted size={11} />
                    )}
                  </span>
                  <span>
                    {menuMeta.voiceEntry.deafened
                      ? isAr
                        ? "صامت"
                        : "Deafened"
                      : isAr
                        ? "الميكروفون مكتوم"
                        : "Muted their mic"}
                  </span>
                </div>
              )}
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  aria-label={
                    menuMeta.peerLocallyMuted
                      ? isAr ? "إلغاء كتم الصوت" : "Unmute in Voice"
                      : isAr ? "كتم الصوت عندي" : "Mute in Voice"
                  }
                  title={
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
                  className={`ep-press w-7 h-7 rounded-lg inline-flex items-center justify-center shrink-0 cursor-pointer ${
                    menuMeta.peerLocallyMuted
                      ? "bg-bad/20 text-bad hover:bg-bad/30"
                      : "bg-white/[0.06] text-white/85 hover:bg-white/[0.12] hover:text-white"
                  }`}
                >
                  <AppMicIcon
                    muted={menuMeta.peerLocallyMuted}
                    speaking={menuMeta.peerSpeaking}
                    size={13}
                  />
                </button>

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
                  className={`num text-[11px] font-medium w-9 text-end shrink-0 select-none transition-colors ${
                    menuMeta.peerLocallyMuted
                      ? "text-white/40"
                      : Math.round(menuMeta.peerVolOv.volume * 100) !== 100
                        ? "text-white/85 hover:text-white cursor-pointer"
                        : "text-white/75"
                  }`}
                >
                  {Math.round(menuMeta.peerVolOv.volume * 100)}%
                </span>
              </div>
            </div>
          )
        )}

        {/* Zone 4: Member Actions Footer (only rendered when actions exist) */}
        {hasFooterActions && (
          <div className="mt-2 pt-1.5 border-t border-white/[0.07] flex flex-col gap-0.5">
            {menuMeta.canManageAdmin && (
              <button
                type="button"
                disabled={Boolean(busyAdminUser)}
                onClick={() => {
                  onTogglePeerAdmin(menuPeer.username, !menuMeta.isRowAdmin);
                  onCloseMenu();
                }}
                className={`ep-press w-full h-[30px] px-2.5 rounded-[10px] hover:bg-white/[0.06] flex items-center gap-2 text-start text-[12px] font-medium cursor-pointer disabled:opacity-50 ${
                  menuMeta.isRowAdmin
                    ? "text-white/85 hover:text-bad"
                    : "text-accent-soft hover:text-white"
                }`}
              >
                <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                  <PartyAdminIcon size={13.5} revoke={menuMeta.isRowAdmin} />
                </span>
                <span>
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
                className="ep-press w-full h-[30px] px-2.5 rounded-[10px] hover:bg-white/[0.06] flex items-center gap-2 text-start text-[12px] font-medium text-white/80 hover:text-white cursor-pointer"
              >
                <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                  <AppMicIcon muted size={13.5} />
                </span>
                <span>{t("room.muteMicForRoom")}</span>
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
                className={`ep-press w-full h-[30px] px-2.5 rounded-[10px] flex items-center gap-2 text-start text-[12px] font-medium cursor-pointer ${
                  confirmKick
                    ? "bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/35"
                    : "text-bad/85 hover:text-bad hover:bg-white/[0.06]"
                }`}
              >
                <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                  <AppCloseIcon size={12.5} />
                </span>
                <span>{confirmKick ? t("common.confirmRemove") : t("room.removeFromRoom")}</span>
              </button>
            )}

            {false && !menuMeta.isSelf && matchedWatcher && !isAlreadyFriend && !isBlockedPeer && (
              <button
                type="button"
                disabled={isFriendReqPending}
                onClick={() => {
                  setFriendReqSent(true);
                }}
                className="ep-press w-full h-[30px] px-2.5 rounded-[10px] hover:bg-white/[0.06] flex items-center gap-2 text-start text-[12px] font-medium text-accent-bright cursor-pointer disabled:opacity-65"
              >
                <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">
                  <AppUserAddIcon size={13.5} />
                </span>
                <span>
                  {isFriendReqPending
                    ? isAr
                      ? "تم إرسال الطلب"
                      : "Friend Request Sent"
                    : isAr
                      ? "إضافة صديق"
                      : "Add Friend"}
                </span>
              </button>
            )}
          </div>
        )}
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
const liveAvatarRefs = new Map<string, { zone: AvatarHopZone; el: HTMLSpanElement }>();

/**
 * Tracks an avatar's last screen position per zone ("voice" vs "watching" vs "stage") and plays
 * a 60fps parabolic FLIP hop via a fixed portal clone whenever a member moves between zones.
 */
export function useAvatarHopRef(peerKey: string, zone: AvatarHopZone) {
  const elRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const el = elRef.current;
    if (!el || !peerKey || typeof document === "undefined") return;

    const toRect = el.getBoundingClientRect();
    if (toRect.width <= 0 || toRect.height <= 0) return;

    const now = performance.now();
    let prev: RecordedAvatarSpot | undefined;
    let matchedSourceEl: HTMLSpanElement | null = null;
    for (const live of liveAvatarRefs.values()) {
      if (live.zone === zone || !live.el.isConnected) continue;
      // Match same peerKey prefix stored under `<zone>:<peerKey>`
      if (live.el.dataset.hopPeer !== peerKey) continue;
      const lr = live.el.getBoundingClientRect();
      if (lr.width > 0 && lr.height > 0) {
        matchedSourceEl = live.el;
        prev = {
          zone: live.zone,
          left: lr.left,
          top: lr.top,
          width: lr.width,
          height: lr.height,
          ts: now,
        };
        break;
      }
    }
    if (!prev) {
      prev = avatarZoneSpots.get(peerKey);
    }

    el.dataset.hopPeer = peerKey;
    const regKey = `${zone}:${peerKey}`;
    liveAvatarRefs.set(regKey, { zone, el });

    avatarZoneSpots.set(peerKey, {
      zone,
      left: toRect.left,
      top: toRect.top,
      width: toRect.width,
      height: toRect.height,
      ts: now,
    });

    let rafId = 0;
    let activeClone: HTMLElement | null = null;
    const prevOpacity = el.style.opacity;
    const prevSourceVis = matchedSourceEl ? matchedSourceEl.style.visibility : "";

    const cleanup = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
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
      const initToCx = toRect.left + toRect.width / 2;
      const initToCy = toRect.top + toRect.height / 2;
      const isStageHop = prev.zone === "stage" || zone === "stage";

      if (Math.abs(fromCx - initToCx) > 4 || Math.abs(fromCy - initToCy) > 4) {
        const fromScale = Math.max(0.4, Math.min(2.2, prev.width / toRect.width));
        const clone = el.cloneNode(true) as HTMLElement;
        clone.querySelectorAll<HTMLElement>("*").forEach((node) => {
          node.style.animation = "none";
        });
        clone.style.animation = "none";
        clone.style.opacity = "1";
        clone.style.position = "fixed";
        clone.style.left = "0px";
        clone.style.top = "0px";
        clone.style.width = `${toRect.width}px`;
        clone.style.height = `${toRect.height}px`;
        clone.style.margin = "0";
        clone.style.pointerEvents = "none";
        clone.style.zIndex = isStageHop ? "95" : "85";
        clone.style.transformOrigin = "center center";
        clone.style.willChange = "transform";
        document.body.appendChild(clone);
        activeClone = clone;

        el.style.opacity = "0";
        if (matchedSourceEl) {
          matchedSourceEl.style.visibility = "hidden";
        }

        const durationMs = isStageHop ? 460 : 360;
        const startMs = performance.now();
        const dist = Math.hypot(initToCx - fromCx, initToCy - fromCy);
        const arcLift = isStageHop
          ? Math.min(72, Math.max(28, dist * 0.14))
          : zone === "voice"
            ? 13
            : 10;

        const tick = (frameNow: number) => {
          const curRect = el.getBoundingClientRect();
          if (curRect.width <= 0 || curRect.height <= 0 || !el.isConnected) {
            cleanup();
            return;
          }
          const t = Math.min(1, (frameNow - startMs) / durationMs);
          const cubicOut = 1 - Math.pow(1 - t, 3);
          const ease = isStageHop
            ? cubicOut + Math.sin(t * Math.PI * 1.15) * (1 - t) * 0.06
            : cubicOut;
          const toCx = curRect.left + curRect.width / 2;
          const toCy = curRect.top + curRect.height / 2;
          const mid = Math.sin(t * Math.PI);
          const cx = fromCx + (toCx - fromCx) * ease;
          const cy = fromCy + (toCy - fromCy) * ease - mid * arcLift;
          const scale = fromScale + (1 - fromScale) * ease;
          const stretch = isStageHop ? mid * 0.11 : 0;
          const scaleX = scale * (1 + stretch);
          const scaleY = scale * (1 - stretch * 0.72);
          const tiltDeg = isStageHop ? Math.sign(toCx - fromCx || 1) * mid * 7.5 : 0;
          const tx = cx - curRect.width / 2;
          const ty = cy - curRect.height / 2;

          clone.style.transform = isStageHop
            ? `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) rotate(${tiltDeg.toFixed(2)}deg) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`
            : `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;

          if (t < 1) {
            rafId = window.requestAnimationFrame(tick);
          } else {
            cleanup();
          }
        };

        rafId = window.requestAnimationFrame(tick);
      }
    }

    return () => {
      cleanup();
      if (liveAvatarRefs.get(regKey)?.el === el) {
        liveAvatarRefs.delete(regKey);
      }
      const latest = el.getBoundingClientRect();
      if (latest.width > 0 && latest.height > 0) {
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
  }, [peerKey, zone]);

  return elRef;
}
