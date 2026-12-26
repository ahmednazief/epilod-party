import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { formatUserError } from "../lib/errors";
import { formatParticipantMatchBadge, formatReadableMediaName } from "../lib/fileMismatch";
import { formatRoomCodeClipboardText } from "../lib/inviteLinks";
import { toggleReadyStatus } from "../lib/playerActions";
import { isIdentityTransform } from "../lib/sourceAlignment";
import { getControllerLockState, resolveEffectiveUsername } from "../lib/syncController";
import {
  syncHostMutePeer,
  syncKickPeer,
  syncSetRoomAdmin,
  syncSetRoomLock,
  type Participant,
} from "../lib/syncplay";
import { applyTimelineTransform, setSceneAlignMode } from "../lib/timelineActions";
import {
  prefersReducedMotion,
  useAnimatedPresence,
  usePresencePayload,
} from "../lib/useAnimatedPresence";
import { useStreamRequestState } from "../lib/useStreamRequestState";
import { isLocalVoiceSpeaking, toggleVoiceSession } from "../lib/voiceActions";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVoiceStore } from "../store/useVoiceStore";
import { formatRoomCodeDisplay } from "./HomeScreen";
import {
  buildMemberMeta,
  computeMemberCardCoords,
  MemberActionMenuPortal,
  type MemberMenuCoords,
  type MemberMetaResult,
  resolveMemberAvatarStatus,
  resolvePeerPingInfo,
  resolveSelfPingInfo,
  useAvatarHopRef,
} from "./PartyLoungeShared";
import {
  AppAlertIcon,
  AppCheckIcon,
  AppChevronIcon,
  AppCloseIcon,
  AppHeadphonesIcon,
  AppInviteFriendsIcon,
  AppLockIcon,
  AppMicIcon,
  AppSeasonFolderIcon,
  AppStreamBroadcastIcon,
  AppVoiceTuneIcon,
} from "./ui/AppIcons";
import { Button } from "./ui/Button";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { InviteFriendsPopover } from "./ui/InviteFriendsPopover";
import { OpenMediaIcon } from "./ui/LobbyIcons";
import { LogoMark } from "./ui/LogoMark";
import {
  PartyAdminIcon,
  PartyCopyIcon,
  PartyHostIcon,
  PartyLeaveIcon,
  PartySignalIcon,
  PlayerChatIcon,
  PlayerEyeIcon,
  PlayerMoreIcon,
  PlayerSettingsIcon,
} from "./ui/PlayerIcons";
import { PresenceAvatar } from "./ui/PresenceAvatar";
import { resolveAvatarAccentRgb, resolvePeerAvatarId } from "./ui/ProfileAvatar";
import { VerifiedBadge } from "./ui/VerifiedBadge";
import { VoiceMicDeafenPills } from "./ui/VoiceQuickControls";
import { VoiceQuickSettingsTray } from "./ui/VoiceQuickSettingsTray";

export interface PartyVoiceStageProps {
  roomCode: string;
  exiting: boolean;
  isDragActive: boolean;
  hasTopBanner: boolean;
  chatOpen: boolean;
  unreadChatCount: number;
  onChooseFile: () => void;
  onChooseFolder: () => void;
  onToggleChat: () => void;
  onOpenSettings: () => void;
  activeStreamMedia?: string | null;
  activeStreamHost?: string | null;
  peerHasMedia?: boolean;
  onWatchStream?: () => void;
  onRequestStream?: () => void;
}

interface StageMemberEntry {
  participant: Participant;
  meta: MemberMetaResult;
}

function resolveStageCardSizeClass(count: number): string {
  if (count <= 1) return "w-[min(340px,100%)] h-[200px]";
  if (count === 2) return "w-[min(350px,calc(50%-8px))] min-w-[168px] h-[210px]";
  if (count <= 4) return "w-[min(320px,calc(50%-8px))] min-w-[160px] h-[185px]";
  if (count <= 6) return "w-[260px] max-w-full min-w-[160px] h-[165px]";
  if (count <= 10) return "w-[204px] max-w-full min-w-[156px] h-[145px]";
  return "w-[174px] max-w-full min-w-[148px] h-[126px]";
}

function resolveStageAvatarSize(count: number): number {
  if (count <= 2) return 84;
  if (count <= 4) return 76;
  if (count <= 6) return 64;
  if (count <= 10) return 54;
  return 46;
}

export const PartyVoiceStage = memo(function PartyVoiceStage({
  roomCode,
  exiting,
  isDragActive,
  hasTopBanner,
  chatOpen,
  unreadChatCount,
  onChooseFile,
  onChooseFolder,
  onToggleChat,
  onOpenSettings,
  activeStreamMedia = null,
  activeStreamHost = null,
  peerHasMedia = false,
  onWatchStream,
  onRequestStream,
}: PartyVoiceStageProps) {
  const username = useAppStore((s) => s.username);
  const literalRoom = useAppStore((s) => s.literalRoom);
  const avatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const openSettings = useAppStore((s) => s.openSettings);

  const status = useSyncStore((s) => s.status);
  const participants = useSyncStore((s) => s.participants);
  const localReady = useSyncStore((s) => s.localReady);
  const { t, dir, locale } = useI18n();
  const isAr = locale === "ar";
  const roomControl = useSyncStore((s) => s.roomControl);
  const timelineOffsetSecs = useSyncStore((s) => s.timelineOffsetSecs);
  const timelineScale = useSyncStore((s) => s.timelineScale);
  const timelineSegments = useSyncStore((s) => s.timelineSegments);
  const p2pStatus = useSyncStore((s) => s.p2pStatus);
  const syncHealth = useSyncStore((s) => s.syncHealth);

  const localLoaded = usePlayerStore((s) => s.loaded);
  const playerError = usePlayerStore((s) => s.playerError);
  const reqState = useStreamRequestState();
  const pushNote = useNotificationStore((s) => s.push);

  const voiceEnabled = useVoiceStore((s) => s.voiceEnabled);
  const voiceJoined = useVoiceStore((s) => s.joined);
  const voiceJoining = useVoiceStore((s) => s.joining);
  const voiceMuted = useVoiceStore((s) => s.muted);
  const voiceDeafened = useVoiceStore((s) => s.deafened);
  const voiceGateOpen = useVoiceStore((s) => s.localGateOpen);
  const voiceLocalSpeaking = useVoiceStore((s) => s.localSpeaking);
  const voiceSpeakingPeers = useVoiceStore((s) => s.speakingPeers);
  const voiceRoster = useVoiceStore((s) => s.roster);
  const voiceStreamStatus = useVoiceStore((s) => s.streamStatus);
  const voiceStreamError = useVoiceStore((s) => s.streamError);
  const voiceSpeakerLeak = useVoiceStore((s) => s.speakerLeakDetected);
  const voiceBtHfpDropped = useVoiceStore((s) => s.bluetoothHfpDropped);
  const voiceLowBandwidth = useVoiceStore((s) => s.lowBandwidthWarning);
  const voicePeerOverrides = useVoiceStore((s) => s.peerOverrides);
  const btConfirmPending = useVoiceStore((s) => s.btConfirmPending);
  const setBtConfirmPending = useVoiceStore((s) => s.setBtConfirmPending);

  const [busyAdminUser, setBusyAdminUser] = useState<string | null>(null);
  const [openMemberUser, setOpenMemberUser] = useState<string | null>(null);
  const [memberMenuCoords, setMemberMenuCoords] = useState<MemberMenuCoords | null>(null);
  const [voiceSetupOpen, setVoiceSetupOpen] = useState(false);
  const [voiceSetupCoords, setVoiceSetupCoords] = useState<{
    left: number;
    bottom: number;
    width: number;
  } | null>(null);
  const [btConfirmOpen, setBtConfirmOpen] = useState(false);
  const [btConfirmCoords, setBtConfirmCoords] = useState<{
    left: number;
    bottom: number;
    width: number;
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [mediaMenuOpen, setMediaMenuOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const mediaMenuRef = useRef<HTMLDivElement | null>(null);
  const modeAInviteBtnRef = useRef<HTMLButtonElement | null>(null);
  const modeBInviteBtnRef = useRef<HTMLButtonElement | null>(null);
  const cardNodeRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const prevRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const lastVoiceEntriesRef = useRef<StageMemberEntry[]>([]);
  const memberAnchorRefs = useRef<Record<string, HTMLElement | null>>({});
  const memberMenuBoxRef = useRef<HTMLDivElement | null>(null);
  const voiceSetupBtnRef = useRef<HTMLButtonElement | null>(null);
  const voiceSetupBoxRef = useRef<HTMLDivElement | null>(null);
  const joinVoiceBtnRef = useRef<HTMLButtonElement | null>(null);
  const btConfirmBoxRef = useRef<HTMLDivElement | null>(null);
  const copyCodeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyCodeTimerRef.current !== null) {
        window.clearTimeout(copyCodeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (btConfirmPending && !voiceJoined) {
      setBtConfirmOpen(true);
      setBtConfirmPending(false);
    }
  }, [btConfirmPending, setBtConfirmPending, voiceJoined]);

  useEffect(() => {
    if (voiceJoined) {
      setBtConfirmOpen(false);
    } else {
      setVoiceSetupOpen(false);
    }
    setInviteOpen(false);
  }, [voiceJoined]);

  const syncConnected = status.state === "connected";
  const selfPing = resolveSelfPingInfo(syncHealth, voiceRoster, p2pStatus);
  const effectiveUsername = resolveEffectiveUsername(status, username);
  const ctrlLock = useMemo(
    () => getControllerLockState(syncConnected, participants, effectiveUsername, roomControl),
    [effectiveUsername, participants, roomControl, syncConnected],
  );

  const hasTimelineAlignment =
    !isIdentityTransform({ offsetSecs: timelineOffsetSecs, scale: timelineScale }) ||
    timelineSegments.length > 1;
  const scaleCalibrated = Math.abs(timelineScale - 1.0) > 0.001;
  const localHasFile = localLoaded && !playerError && Boolean(selectedFileName?.trim());

  const voiceCaptureHealthy =
    voiceStreamStatus !== "micBusy" &&
    voiceStreamStatus !== "permissionDenied" &&
    voiceStreamStatus !== "reconnecting" &&
    !voiceStreamError &&
    !voiceBtHfpDropped;

  const localSpeaking = isLocalVoiceSpeaking({
    joined: voiceJoined,
    muted: voiceMuted,
    deafened: voiceDeafened,
    localGateOpen: voiceGateOpen,
    localSpeaking: voiceLocalSpeaking,
    streamStatus: voiceStreamStatus,
  });

  const blockedVoicePeers = useMemo(
    () =>
      voiceRoster.filter(
        (r) => r.inVoice && (r.transport === "blocked" || r.transport === "unavailable"),
      ),
    [voiceRoster],
  );
  const hasVoiceWarning =
    voiceJoined &&
    (!voiceCaptureHealthy || voiceSpeakerLeak || voiceLowBandwidth || blockedVoicePeers.length > 0);

  const voiceWarningText = useMemo(() => {
    if (!hasVoiceWarning) return null;
    if (voiceStreamStatus === "micBusy") {
      return isAr ? "الميكروفون قيد الاستخدام في تطبيق آخر" : "Mic in use by another app";
    }
    if (voiceStreamStatus === "permissionDenied") {
      return isAr ? "تم رفض إذن الميكروفون" : "Microphone permission denied";
    }
    if (voiceStreamStatus === "reconnecting") {
      return isAr ? "جارٍ إعادة توصيل جهاز الصوت…" : "Reconnecting audio device…";
    }
    if (voiceBtHfpDropped) {
      return isAr
        ? "انقطع ميكروفون بلوتوث — بدّل الميكروفون أو اختر استماع فقط"
        : "Bluetooth mic dropped — switch mic or Listen Only";
    }
    if (voiceStreamError) return voiceStreamError;
    if (voiceSpeakerLeak) {
      return isAr
        ? "حماية الصدى مفعّلة (يُنصح باستخدام سماعات)"
        : "Speaker echo guard active (headphones recommended)";
    }
    if (voiceLowBandwidth) {
      return isAr
        ? "سرعة الرفع منخفضة — تم تكييف الصوت"
        : "Low upload bandwidth — voice adapted";
    }
    if (blockedVoicePeers.length > 0) {
      const names = blockedVoicePeers.map((b) => b.username).join(", ");
      return isAr ? `الصوت محجوب لـ ${names}` : `Voice blocked for ${names}`;
    }
    return null;
  }, [
    blockedVoicePeers,
    hasVoiceWarning,
    isAr,
    voiceBtHfpDropped,
    voiceLowBandwidth,
    voiceSpeakerLeak,
    voiceStreamError,
    voiceStreamStatus,
  ]);

  const getMemberMeta = useCallback(
    (p: Participant) =>
      buildMemberMeta({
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
      }),
    [
      ctrlLock,
      effectiveUsername,
      hasTimelineAlignment,
      localLoaded,
      localSpeaking,
      scaleCalibrated,
      syncConnected,
      voiceCaptureHealthy,
      voiceDeafened,
      voiceEnabled,
      voiceJoined,
      voiceMuted,
      voicePeerOverrides,
      voiceRoster,
      voiceSpeakingPeers,
    ],
  );

  const { memberEntries, voiceEntries, watcherEntries } = useMemo(() => {
    const baseParticipants: Participant[] =
      participants.length > 0
        ? participants
        : [
            {
              username: effectiveUsername,
              room: roomCode,
              position: 0,
              fileName: selectedFileName ?? null,
              fileDuration: null,
              isReady: localReady,
              isController: true,
              isHost: ctrlLock.localIsHost,
              isAdmin: false,
              fileMatch: "noFile",
            },
          ];

    const entries: StageMemberEntry[] = baseParticipants.map((p) => ({
      participant: p,
      meta: getMemberMeta(p),
    }));

    const inVoice: StageMemberEntry[] = [];
    const watchingOnly: StageMemberEntry[] = [];
    for (const entry of entries) {
      if (entry.meta.peerInVoice) {
        inVoice.push(entry);
      } else {
        watchingOnly.push(entry);
      }
    }

    return {
      memberEntries: entries,
      voiceEntries: inVoice,
      watcherEntries: watchingOnly,
    };
  }, [ctrlLock.localIsHost, effectiveUsername, getMemberMeta, localReady, participants, roomCode, selectedFileName]);

  const inVoiceStage = voiceJoined || voiceEntries.length > 0;
  if (voiceEntries.length > 0) {
    lastVoiceEntriesRef.current = voiceEntries;
  }

  const stageMembers = useMemo(
    () => (voiceEntries.length > 0 ? voiceEntries : exiting ? lastVoiceEntriesRef.current : []),
    [exiting, voiceEntries],
  );
  const extraWatchers = watcherEntries;

  const idlePresence = useAnimatedPresence(!inVoiceStage && !exiting, 220);
  const idleChatBtnPresence = useAnimatedPresence(!inVoiceStage && !exiting, 220);
  const voicePresence = useAnimatedPresence(inVoiceStage && !exiting, 220);
  const dockPresence = useAnimatedPresence(inVoiceStage && !exiting, 220);
  const mediaMenuPresence = useAnimatedPresence(mediaMenuOpen && !inVoiceStage && !exiting, 180);
  const dragOverlayPresence = useAnimatedPresence(isDragActive, 170);

  useEffect(() => {
    if (inVoiceStage || exiting || isDragActive) {
      setMediaMenuOpen(false);
    }
  }, [exiting, inVoiceStage, isDragActive]);

  useEffect(() => {
    if (!mediaMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (mediaMenuRef.current && !mediaMenuRef.current.contains(e.target as Node)) {
        setMediaMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [mediaMenuOpen]);

  const stageOrderSignature = useMemo(
    () => stageMembers.map((m) => m.meta.peerKey).join("|"),
    [stageMembers],
  );
  const stageMembersRef = useRef(stageMembers);
  stageMembersRef.current = stageMembers;

  useLayoutEffect(() => {
    const membersNow = stageMembersRef.current;
    const curRects = new Map<string, DOMRect>();
    for (const { meta } of membersNow) {
      const el = cardNodeRefs.current[meta.peerKey];
      if (el) {
        curRects.set(meta.peerKey, el.getBoundingClientRect());
      }
    }

    const cleanupTimers: number[] = [];
    if (!prefersReducedMotion() && !exiting && inVoiceStage) {
      for (const { meta } of membersNow) {
        const el = cardNodeRefs.current[meta.peerKey];
        const prev = prevRectsRef.current.get(meta.peerKey);
        const cur = curRects.get(meta.peerKey);
        if (!el || !prev || !cur) continue;
        const dx = prev.left - cur.left;
        const dy = prev.top - cur.top;
        const sx = prev.width / Math.max(1, cur.width);
        const sy = prev.height / Math.max(1, cur.height);
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(sx - 1) > 0.015) {
          el.style.transition = "none";
          el.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
          void el.getBoundingClientRect();
          window.requestAnimationFrame(() => {
            if (!el.isConnected) return;
            el.style.transition = "transform 300ms cubic-bezier(0.22, 1.12, 0.36, 1)";
            el.style.transform = "";
            const t = window.setTimeout(() => {
              if (el.isConnected) {
                el.style.transition = "";
              }
            }, 320);
            cleanupTimers.push(t);
          });
        }
      }
    }

    prevRectsRef.current = curRects;
    return () => {
      for (const t of cleanupTimers) window.clearTimeout(t);
    };
  }, [stageOrderSignature, exiting, inVoiceStage]);

  const toggleMemberMenu = useCallback((peerKey: string) => {
    setVoiceSetupOpen(false);
    setBtConfirmOpen(false);
    setOpenMemberUser((cur) => (cur === peerKey ? null : peerKey));
  }, []);

  useLayoutEffect(() => {
    if (!openMemberUser) {
      setMemberMenuCoords(null);
      return;
    }

    const updatePosition = () => {
      const anchor = memberAnchorRefs.current[openMemberUser];
      if (!anchor) {
        setOpenMemberUser(null);
        return;
      }
      setMemberMenuCoords(computeMemberCardCoords(openMemberUser, anchor, stageRef.current));
    };

    const onScroll = (e: Event) => {
      if (
        memberMenuBoxRef.current &&
        e.target instanceof Node &&
        memberMenuBoxRef.current.contains(e.target)
      ) {
        return;
      }
      setOpenMemberUser(null);
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [openMemberUser]);

  useEffect(() => {
    if (!openMemberUser) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const clickedAnyAnchor = Object.values(memberAnchorRefs.current).some(
        (el) => Boolean(el && el.contains(target)),
      );
      if (
        memberMenuBoxRef.current &&
        !memberMenuBoxRef.current.contains(target) &&
        !clickedAnyAnchor
      ) {
        setOpenMemberUser(null);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [openMemberUser]);

  useLayoutEffect(() => {
    if (!voiceSetupOpen) {
      setVoiceSetupCoords(null);
      return;
    }

    const updatePosition = () => {
      const btn = voiceSetupBtnRef.current;
      if (!btn) {
        setVoiceSetupOpen(false);
        return;
      }
      const rect = btn.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      const width = Math.min(288, vw - 24);
      const centerX = rect.left + rect.width / 2;
      const left = Math.max(12, Math.min(vw - width - 12, Math.round(centerX - width / 2)));
      const bottom = Math.max(12, Math.round(vh - rect.top + 10));
      setVoiceSetupCoords({ left, bottom, width });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [voiceSetupOpen]);

  useEffect(() => {
    if (!voiceSetupOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        voiceSetupBoxRef.current &&
        !voiceSetupBoxRef.current.contains(target) &&
        voiceSetupBtnRef.current &&
        !voiceSetupBtnRef.current.contains(target)
      ) {
        setVoiceSetupOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [voiceSetupOpen]);

  useLayoutEffect(() => {
    if (!btConfirmOpen) {
      setBtConfirmCoords(null);
      return;
    }

    const updatePosition = () => {
      const btn = joinVoiceBtnRef.current;
      if (!btn) {
        setBtConfirmOpen(false);
        return;
      }
      const rect = btn.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      const width = Math.min(280, vw - 24);
      const centerX = rect.left + rect.width / 2;
      const left = Math.max(12, Math.min(vw - width - 12, Math.round(centerX - width / 2)));
      const bottom = Math.max(12, Math.round(vh - rect.top + 10));
      setBtConfirmCoords({ left, bottom, width });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [btConfirmOpen]);

  useEffect(() => {
    if (!btConfirmOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        btConfirmBoxRef.current &&
        !btConfirmBoxRef.current.contains(target) &&
        joinVoiceBtnRef.current &&
        !joinVoiceBtnRef.current.contains(target)
      ) {
        setBtConfirmOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [btConfirmOpen]);

  useEffect(() => {
    if (!openMemberUser && !voiceSetupOpen && !btConfirmOpen && !mediaMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (mediaMenuOpen) {
        setMediaMenuOpen(false);
      } else if (openMemberUser) {
        setOpenMemberUser(null);
      } else if (voiceSetupOpen) {
        setVoiceSetupOpen(false);
      } else if (btConfirmOpen) {
        setBtConfirmOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [btConfirmOpen, mediaMenuOpen, openMemberUser, voiceSetupOpen]);

  const handleJoinOrLeaveVoice = useCallback(
    async (listenOnly = false, skipBtCheck = false) => {
      const res = await toggleVoiceSession({
        listenOnly,
        skipBtCheck: skipBtCheck || btConfirmOpen,
      });
      if (res === "needsBtConfirm") {
        setBtConfirmOpen(true);
      } else if (res === "joined" || res === "left") {
        setBtConfirmOpen(false);
      }
    },
    [btConfirmOpen],
  );

  const handleTogglePeerAdmin = useCallback(
    async (targetUsername: string, grant: boolean) => {
      if (busyAdminUser) return;
      setBusyAdminUser(targetUsername);
      try {
        await syncSetRoomAdmin(targetUsername, grant);
      } catch (err) {
        pushNote(
          "error",
          formatUserError(
            err,
            grant
              ? isAr
                ? `تعذّرت ترقية ${targetUsername}.`
                : `Could not promote ${targetUsername}.`
              : isAr
                ? `تعذّر خفض رتبة ${targetUsername}.`
                : `Could not demote ${targetUsername}.`,
          ),
        );
      } finally {
        setBusyAdminUser(null);
      }
    },
    [busyAdminUser, isAr, pushNote],
  );

  const handleToggleRoomLock = useCallback(async () => {
    const nextLocked = !Boolean(roomControl.locked);
    try {
      await syncSetRoomLock(nextLocked);
      useSyncStore.getState().setRoomControl({ ...roomControl, locked: nextLocked });
    } catch (err) {
      pushNote("error", formatUserError(err, isAr ? "تعذّر تحديث قفل الغرفة." : "Could not update room lock."));
    }
  }, [isAr, roomControl, pushNote]);

  const handleHostMutePeer = useCallback(
    async (targetUsername: string) => {
      try {
        await syncHostMutePeer(targetUsername);
        pushNote(
          "info",
          isAr ? `تم كتم ميكروفون ${targetUsername}.` : `Muted ${targetUsername}'s mic.`,
        );
      } catch (err) {
        pushNote("error", formatUserError(err, isAr ? "تعذّر كتم المشارك." : "Could not mute participant."));
      }
    },
    [isAr, pushNote],
  );

  const handleKickPeer = useCallback(
    async (targetUsername: string) => {
      try {
        await syncKickPeer(targetUsername);
        pushNote(
          "info",
          isAr
            ? `تمت إزالة ${targetUsername} من الغرفة.`
            : `Removed ${targetUsername} from the room.`,
        );
      } catch (err) {
        pushNote("error", formatUserError(err, isAr ? "تعذّرت إزالة المشارك." : "Could not remove participant."));
      }
    },
    [isAr, pushNote],
  );

  const handleCopyRoomCode = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(formatRoomCodeClipboardText(roomCode, literalRoom));
      setCopiedCode(true);
      if (copyCodeTimerRef.current !== null) {
        window.clearTimeout(copyCodeTimerRef.current);
      }
      copyCodeTimerRef.current = window.setTimeout(() => {
        copyCodeTimerRef.current = null;
        setCopiedCode(false);
      }, 1800);
    } catch {
      pushNote("warn", isAr ? "تعذّر نسخ رمز الغرفة." : "Could not copy room code.");
    }
  }, [isAr, literalRoom, pushNote, roomCode]);

  const activeMenuEntry = openMemberUser
    ? memberEntries.find((m) => m.meta.peerKey === openMemberUser) ?? null
    : null;
  const activeMenuPayload = usePresencePayload(
    activeMenuEntry && memberMenuCoords
      ? { participant: activeMenuEntry.participant, coords: memberMenuCoords }
      : null,
    180,
  );
  const voiceSetupPresence = usePresencePayload(
    voiceSetupOpen && voiceSetupCoords ? voiceSetupCoords : null,
    180,
  );
  const btConfirmPresence = usePresencePayload(
    btConfirmOpen && btConfirmCoords ? btConfirmCoords : null,
    180,
  );

  const count = stageMembers.length;
  const cardSizeClass = resolveStageCardSizeClass(count);
  const avatarSize = resolveStageAvatarSize(count);

  const renderParticipantChip = (
    { participant: p, meta }: StageMemberEntry,
    hopRole: "watching" | "stage",
    isExitingChip = false,
  ) => {
    const chipAvatarId = resolvePeerAvatarId(
      p.username,
      effectiveUsername,
      avatarId,
      peerAvatars,
    );
    const chipAccentRgb = resolveAvatarAccentRgb(chipAvatarId);
    const badge = formatParticipantMatchBadge(p, {
      localHasFile,
      isSelf: meta.isSelf,
      aligned: hasTimelineAlignment,
      scaleCalibrated,
    });
    const chipStatus = resolveMemberAvatarStatus({
      isSelf: meta.isSelf,
      voiceCaptureHealthy,
      inVoice: false,
      voiceMutedOrDeafened: false,
      locallyMuted: false,
      isMismatch: badge.isMismatch,
      isReady: p.isReady,
      showReadyCheck: hopRole === "stage",
    });
    const avatarNode = (
      <PresenceAvatar
        avatarId={chipAvatarId}
        size={38}
        status={chipStatus}
        speaking={false}
        avatarClassName="ring-1 ring-white/[0.12] transition-transform duration-150 group-hover:scale-105"
      />
    );

    return (
      <button
        key={meta.peerKey}
        type="button"
        ref={(el) => {
          if (!isExitingChip && meta.hasMemberActions) {
            memberAnchorRefs.current[meta.peerKey] = el;
          }
        }}
        onClick={() => {
          if (!meta.hasMemberActions) return;
          toggleMemberMenu(meta.peerKey);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!meta.hasMemberActions) return;
          toggleMemberMenu(meta.peerKey);
        }}
        className={`group ep-press flex flex-col items-center gap-1.5 ${
          meta.hasMemberActions ? "cursor-pointer" : "cursor-default"
        }`}
      >
        {hopRole === "watching" ? (
          <PresenceHopAvatarSpan peerKey={meta.peerKey}>{avatarNode}</PresenceHopAvatarSpan>
        ) : (
          <StageHopAvatarSpan peerKey={meta.peerKey} exiting={exiting}>
            {avatarNode}
          </StageHopAvatarSpan>
        )}
        <span
          title={p.username}
          style={{ "--ep-chip-accent": chipAccentRgb } as CSSProperties}
          className="ep-participant-chip-pill h-5 px-2.5 rounded-full inline-flex items-center gap-[3px] max-w-[110px] text-[10.5px] font-medium text-white/95 leading-none transition-transform duration-150 group-hover:-translate-y-0.5"
        >
          <span className="truncate">{p.username}</span>
          <VerifiedBadge username={p.username} size="xs" />
        </span>
      </button>
    );
  };

  return (
    <div
      ref={stageRef}
      className={`ep-amethyst-canvas absolute inset-0 z-10 h-full w-full flex flex-col items-center justify-center select-none overflow-hidden ${
        exiting ? "ep-stage-handoff-out pointer-events-none" : "ep-stage-handoff-in"
      }`}
    >
      {/* Ambient backdrop glow matching Epilod Amethyst canvas */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden z-0" aria-hidden="true">
        <div className="ep-ambient-orb-purple absolute left-[24%] top-[22%] h-72 w-72 rounded-full" />
        <div className="ep-ambient-orb-silver absolute right-[24%] top-[34%] h-72 w-72 rounded-full" />
      </div>

      {/* Mode A: Clean Idle Stage (nobody in voice yet, no movie open) */}
      {idlePresence.mounted && (
        <>
          <div
            className={`absolute inset-0 z-10 flex flex-col items-center justify-center px-6 pb-24 pointer-events-none ${
              hasTopBanner ? "pt-24" : "pt-10"
            }`}
          >
            <div
              dir={dir}
              className={`max-w-2xl w-full text-center flex flex-col items-center gap-4 ${
                idlePresence.exiting ? "ep-idle-hero-out pointer-events-none" : "ep-idle-hero-in"
              } ${
                isDragActive
                  ? "scale-[0.96] opacity-35 blur-[2px] pointer-events-none transition-[transform,opacity,filter] duration-200"
                  : "pointer-events-auto"
              }`}
            >
              <LogoMark variant="party" size={56} className="opacity-95" />
              {onWatchStream && activeStreamMedia && activeStreamHost ? (() => {
                const cleanStreamTitle =
                  formatReadableMediaName(activeStreamMedia).label || activeStreamMedia;
                return (
                  <div className="space-y-1.5 max-w-md flex flex-col items-center">
                    <p
                      dir="auto"
                      className="text-[18px] font-semibold tracking-tight text-white max-w-md mx-auto truncate"
                    >
                      {cleanStreamTitle}
                    </p>
                    <p className="text-[12px] font-medium text-secondary">
                      {isAr ? (
                        <>
                          بث من{" "}
                          <span dir="ltr" className="inline-block [unicode-bidi:isolate] text-white/85">
                            {activeStreamHost}
                          </span>
                        </>
                      ) : (
                        <>
                          Shared by{" "}
                          <span dir="ltr" className="inline-block [unicode-bidi:isolate] text-white/85">
                            {activeStreamHost}
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                );
              })() : (
                <div className="space-y-1">
                  <p className="text-[16px] font-semibold tracking-tight text-white">
                    {isAr
                      ? "اسحب فيلماً أو مجلد موسم هنا"
                      : "Drop a movie or season folder"}
                  </p>
                </div>
              )}
              {onWatchStream && activeStreamMedia ? (
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={onWatchStream}
                    className="ep-glass-stream-pill ep-press h-10 px-4.5 rounded-full inline-flex items-center justify-center gap-2 text-[13px] font-semibold text-white cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <AppStreamBroadcastIcon size={15} className="shrink-0 text-emerald-100" />
                    <span>{t("stream.watchHost")}</span>
                  </button>
                  <div ref={mediaMenuRef} className="relative inline-flex shrink-0">
                    <div className="ep-glass-btn-media h-10 rounded-full inline-flex items-center overflow-hidden">
                      <button
                        type="button"
                        onClick={() => {
                          setMediaMenuOpen(false);
                          onChooseFile();
                        }}
                        className="h-full ps-4 pe-3 inline-flex items-center gap-2 text-[13px] font-medium text-white/90 hover:text-white hover:bg-white/[0.08] transition-colors duration-150 cursor-pointer whitespace-nowrap"
                      >
                        <OpenMediaIcon bare size={15} />
                        <span>{isAr ? "اختيار فيلم" : "Choose Movie"}</span>
                      </button>
                      <span className="h-4.5 w-px bg-white/15 shrink-0" aria-hidden="true" />
                      <button
                        type="button"
                        onClick={() => setMediaMenuOpen((v) => !v)}
                        aria-label={isAr ? "خيارات الوسائط" : "More media options"}
                        aria-expanded={mediaMenuOpen}
                        aria-haspopup="menu"
                        className="h-full ps-2 pe-3 inline-flex items-center justify-center text-white/75 hover:text-white hover:bg-white/[0.08] transition-colors duration-150 cursor-pointer"
                      >
                        <AppChevronIcon
                          direction="down"
                          size={12}
                          className={`transition-transform duration-200 ease-out ${
                            mediaMenuOpen ? "rotate-180" : ""
                          }`}
                        />
                      </button>
                    </div>

                    {mediaMenuPresence.mounted && (
                      <div
                        role="menu"
                        style={{ transformOrigin: isAr ? "top right" : "top left" }}
                        className={`ep-glass-submenu absolute start-0 top-full mt-2 z-40 w-52 rounded-2xl p-1.5 space-y-0.5 text-start ${
                          mediaMenuPresence.exiting
                            ? "ep-popover-drop-out pointer-events-none"
                            : "ep-popover-drop"
                        }`}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMediaMenuOpen(false);
                            onChooseFile();
                          }}
                          className="ep-menu-row ep-press w-full h-8.5 px-2.5 rounded-xl flex items-center gap-2.5 text-xs font-medium text-primary hover:text-white cursor-pointer text-start"
                        >
                          <OpenMediaIcon bare size={14} className="shrink-0" />
                          <span>{isAr ? "اختيار فيلم" : "Choose Movie"}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMediaMenuOpen(false);
                            onChooseFolder();
                          }}
                          className="ep-menu-row ep-press w-full h-8.5 px-2.5 rounded-xl flex items-center gap-2.5 text-xs font-medium text-primary hover:text-white cursor-pointer text-start"
                        >
                          <AppSeasonFolderIcon size={14} className="shrink-0 text-accent-soft" />
                          <span>{isAr ? "اختيار مجلد مسلسل" : "Choose Series Folder"}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <GlassHoverTip
                    disabled={voiceEnabled}
                    label={isAr ? "المحادثة الصوتية معطّلة من الإعدادات" : "Voice is disabled in Settings"}
                    placement="top"
                  >
                    <button
                      ref={!inVoiceStage ? joinVoiceBtnRef : undefined}
                      type="button"
                      disabled={!voiceEnabled || voiceJoining}
                      onClick={() => {
                        setMediaMenuOpen(false);
                        setInviteOpen(false);
                        void handleJoinOrLeaveVoice(false, false);
                      }}
                      className="ep-glass-btn-white ep-press h-10 px-4 rounded-full inline-flex items-center justify-center gap-1.5 text-[13px] font-medium text-white disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <AppMicIcon size={14} />
                      <span>
                        {voiceJoining
                          ? (isAr ? "جارٍ الدخول…" : "Joining…")
                          : (isAr ? "الصوت" : "Voice")}
                      </span>
                    </button>
                  </GlassHoverTip>

                  {roomCode.trim() && (
                    <GlassHoverTip
                      label={isAr ? "دعوة من شاهدت معهم مؤخراً" : "Invite people you watched with before"}
                      placement="top"
                    >
                      <button
                        ref={modeAInviteBtnRef}
                        type="button"
                        onClick={() => {
                          setMediaMenuOpen(false);
                          setInviteOpen((cur) => !cur);
                        }}
                        aria-label={isAr ? "دعوة الأصدقاء" : "Invite recent watchers"}
                        aria-expanded={inviteOpen}
                        className={`ep-glass-btn-media ep-press h-10 px-4 rounded-full inline-flex items-center justify-center gap-1.5 text-[13px] font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                          inviteOpen ? "bg-white/15 text-white" : "text-primary hover:text-white"
                        }`}
                      >
                        <AppInviteFriendsIcon size={14} />
                        <span>{isAr ? "دعوة" : "Invite"}</span>
                      </button>
                    </GlassHoverTip>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <div ref={mediaMenuRef} className="relative inline-flex shrink-0">
                    <div className="ep-glass-primary-pill h-10 rounded-full inline-flex items-center overflow-hidden">
                      <button
                        type="button"
                        onClick={() => {
                          setMediaMenuOpen(false);
                          onChooseFile();
                        }}
                        className="h-full ps-4 pe-3 inline-flex items-center gap-2 text-[13px] font-medium text-white hover:bg-white/[0.12] transition-colors duration-150 cursor-pointer whitespace-nowrap"
                      >
                        <OpenMediaIcon bare size={15} />
                        <span>{isAr ? "اختيار فيلم" : "Choose Movie"}</span>
                      </button>
                      <span className="h-4.5 w-px bg-white/20 shrink-0" aria-hidden="true" />
                      <button
                        type="button"
                        onClick={() => setMediaMenuOpen((v) => !v)}
                        aria-label={isAr ? "خيارات الوسائط" : "More media options"}
                        aria-expanded={mediaMenuOpen}
                        aria-haspopup="menu"
                        className="h-full ps-2 pe-3 inline-flex items-center justify-center text-white/85 hover:text-white hover:bg-white/[0.12] transition-colors duration-150 cursor-pointer"
                      >
                        <AppChevronIcon
                          direction="down"
                          size={12}
                          className={`transition-transform duration-200 ease-out ${
                            mediaMenuOpen ? "rotate-180" : ""
                          }`}
                        />
                      </button>
                    </div>

                    {mediaMenuPresence.mounted && (
                      <div
                        role="menu"
                        style={{ transformOrigin: isAr ? "top right" : "top left" }}
                        className={`ep-glass-submenu absolute start-0 top-full mt-2 z-40 w-52 rounded-2xl p-1.5 space-y-0.5 text-start ${
                          mediaMenuPresence.exiting
                            ? "ep-popover-drop-out pointer-events-none"
                            : "ep-popover-drop"
                        }`}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMediaMenuOpen(false);
                            onChooseFile();
                          }}
                          className="ep-menu-row ep-press w-full h-8.5 px-2.5 rounded-xl flex items-center gap-2.5 text-xs font-medium text-primary hover:text-white cursor-pointer text-start"
                        >
                          <OpenMediaIcon bare size={14} className="shrink-0" />
                          <span>{isAr ? "اختيار فيلم" : "Choose Movie"}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMediaMenuOpen(false);
                            onChooseFolder();
                          }}
                          className="ep-menu-row ep-press w-full h-8.5 px-2.5 rounded-xl flex items-center gap-2.5 text-xs font-medium text-primary hover:text-white cursor-pointer text-start"
                        >
                          <AppSeasonFolderIcon size={14} className="shrink-0 text-accent-soft" />
                          <span>{isAr ? "اختيار مجلد مسلسل" : "Choose Series Folder"}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {peerHasMedia && !selectedFileName && onRequestStream && (
                    <div className="inline-flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={reqState.disabled}
                        onClick={onRequestStream}
                        className="ep-glass-stream-soft ep-press h-10 px-4 rounded-full inline-flex items-center justify-center gap-1.5 text-[13px] font-medium text-emerald-100 hover:text-white cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-65 disabled:cursor-default"
                      >
                        <AppStreamBroadcastIcon size={15} className="shrink-0 text-emerald-300" />
                        <span>
                          {reqState.requestPending
                            ? isAr
                              ? "بانتظار البث…"
                              : "Waiting for stream…"
                            : reqState.cooldownSecs > 0
                              ? isAr
                                ? `طلب بث (${reqState.cooldownSecs}ث)`
                                : `Request (${reqState.cooldownSecs}s)`
                              : t("stream.request")}
                        </span>
                      </button>
                      {reqState.requestPending && (
                        <button
                          type="button"
                          onClick={reqState.cancelPending}
                          aria-label={isAr ? "إلغاء انتظار البث" : "Cancel waiting for stream"}
                          title={isAr ? "إلغاء انتظار البث" : "Cancel waiting for stream"}
                          className="ep-bar-icon-btn ep-press h-8 w-8 rounded-full inline-flex items-center justify-center text-white/55 hover:text-white cursor-pointer shrink-0"
                        >
                          <AppCloseIcon size={12} />
                        </button>
                      )}
                    </div>
                  )}

                  <GlassHoverTip
                    disabled={voiceEnabled}
                    label={isAr ? "المحادثة الصوتية معطّلة من الإعدادات" : "Voice is disabled in Settings"}
                    placement="top"
                  >
                    <button
                      ref={!inVoiceStage ? joinVoiceBtnRef : undefined}
                      type="button"
                      disabled={!voiceEnabled || voiceJoining}
                      onClick={() => {
                        setMediaMenuOpen(false);
                        setInviteOpen(false);
                        void handleJoinOrLeaveVoice(false, false);
                      }}
                      className="ep-glass-btn-white ep-press h-10 px-4 rounded-full inline-flex items-center justify-center gap-1.5 text-[13px] font-medium text-white disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <AppMicIcon size={14} />
                      <span>
                        {voiceJoining
                          ? (isAr ? "جارٍ الدخول…" : "Joining…")
                          : (isAr ? "الصوت" : "Voice")}
                      </span>
                    </button>
                  </GlassHoverTip>

                  {roomCode.trim() && (
                    <GlassHoverTip
                      label={isAr ? "دعوة من شاهدت معهم مؤخراً" : "Invite people you watched with before"}
                      placement="top"
                    >
                      <button
                        ref={modeAInviteBtnRef}
                        type="button"
                        onClick={() => {
                          setMediaMenuOpen(false);
                          setInviteOpen((cur) => !cur);
                        }}
                        aria-label={isAr ? "دعوة الأصدقاء" : "Invite recent watchers"}
                        aria-expanded={inviteOpen}
                        className={`ep-glass-btn-media ep-press h-10 px-4 rounded-full inline-flex items-center justify-center gap-1.5 text-[13px] font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                          inviteOpen ? "bg-white/15 text-white" : "text-primary hover:text-white"
                        }`}
                      >
                        <AppInviteFriendsIcon size={14} />
                        <span>{isAr ? "دعوة" : "Invite"}</span>
                      </button>
                    </GlassHoverTip>
                  )}
                </div>
              )}
            </div>
          </div>

          <div
            className={`pointer-events-none absolute bottom-0 inset-x-0 z-20 flex flex-col items-center justify-end pb-7 px-16 ${
              idlePresence.exiting ? "ep-lobby-dock-out" : "ep-lobby-dock-in"
            }`}
          >
            {hideParticipants ? (
              <div className="ep-glass-pill pointer-events-auto h-8.5 px-3.5 rounded-full inline-flex items-center gap-1.5 text-[11.5px] text-secondary">
                <PlayerEyeIcon hidden size={13} className="text-accent-soft shrink-0" />
                <span>
                  {isAr
                    ? `${memberEntries.length} في الغرفة · وضع الخصوصية`
                    : `${memberEntries.length} in room · Privacy mode`}
                </span>
              </div>
            ) : (
              <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-4">
                {memberEntries.map((entry) =>
                  renderParticipantChip(entry, "watching", idlePresence.exiting),
                )}
              </div>
            )}
          </div>
        </>
      )}

      {idleChatBtnPresence.mounted && (
        <div
          className={`absolute bottom-6 right-6 z-20 ${
            idleChatBtnPresence.exiting
              ? "ep-lobby-dock-out pointer-events-none"
              : "ep-lobby-dock-in"
          }`}
        >
          <GlassHoverTip
            label={
              chatOpen
                ? isAr
                  ? "إغلاق الدردشة"
                  : "Close Chat"
                : unreadChatCount > 0
                  ? isAr
                    ? `فتح الدردشة (${unreadChatCount} غير مقروءة)`
                    : `Open Chat (${unreadChatCount} unread)`
                  : isAr
                    ? "فتح الدردشة"
                    : "Open Chat"
            }
            placement="top"
          >
            <button
              type="button"
              onClick={onToggleChat}
              aria-label={
                chatOpen
                  ? isAr
                    ? "إغلاق الدردشة"
                    : "Close Chat"
                  : isAr
                    ? "فتح الدردشة"
                    : "Open Chat"
              }
              aria-pressed={chatOpen}
              className={`ep-glass-pill ep-press relative h-9 w-9 rounded-full flex items-center justify-center cursor-pointer ${
                chatOpen ? "text-white" : "text-white/85 hover:text-white"
              }`}
            >
              <span className="relative flex items-center justify-center w-4 h-4">
                <span
                  className={`absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-200 ease-out ${
                    chatOpen ? "opacity-0 scale-75 -rotate-45" : "opacity-100 scale-100 rotate-0"
                  }`}
                >
                  <PlayerChatIcon size={15} />
                </span>
                <span
                  className={`absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-200 ease-out ${
                    chatOpen ? "opacity-100 scale-100 rotate-0" : "opacity-0 scale-75 rotate-45"
                  }`}
                >
                  <AppCloseIcon size={14} />
                </span>
              </span>
              {!chatOpen && unreadChatCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-accent text-[9.5px] font-semibold text-white flex items-center justify-center num leading-none shadow-sm">
                  {unreadChatCount > 9 ? "9+" : unreadChatCount}
                </span>
              )}
            </button>
          </GlassHoverTip>
        </div>
      )}

      {/* Mode B: Active Voice Stage */}
      {voicePresence.mounted && (
        <div
          className={`relative z-10 w-full h-full overflow-y-auto no-scrollbar flex flex-col items-center transition-[transform,opacity,filter] duration-200 ${
            isDragActive ? "scale-[0.96] opacity-35 blur-[2px] pointer-events-none" : ""
          } ${voicePresence.exiting ? "ep-idle-hero-out pointer-events-none" : ""}`}
        >
          <div
            className={`my-auto w-full max-w-[980px] px-6 flex flex-col items-center gap-4 pb-24 ${
              hasTopBanner ? "pt-32" : "pt-16"
            }`}
          >
            {hideParticipants ? (
              /* Mode B (Privacy): Hide Participants enabled during Voice Stage */
              <div className="ep-glass-pill anim-fade-slide-up rounded-full h-10 px-4 inline-flex items-center gap-2 text-xs text-secondary">
                <PlayerEyeIcon hidden size={14} className="text-accent-soft shrink-0" />
                <span>
                  {isAr ? "المشاركون مخفيون · وضع الخصوصية" : "Participants hidden · Privacy mode"}
                </span>
              </div>
            ) : (
              /* Mode B: Active Voice Stage Cards */
              <>
                <div className="flex flex-wrap items-center justify-center gap-3 w-full">
                  {stageMembers.map(({ participant: p, meta }, idx) => {
                    const isTileSpeaking = meta.peerSpeaking && !meta.peerLocallyMuted;
                    const isTileMuted = Boolean(
                      meta.voiceEntry?.deafened || meta.voiceEntry?.muted || meta.peerLocallyMuted,
                    );
                    const tileAvatarId = resolvePeerAvatarId(
                      p.username,
                      effectiveUsername,
                      avatarId,
                      peerAvatars,
                    );
                    const tileAccentRgb = resolveAvatarAccentRgb(tileAvatarId);
                    const badge = formatParticipantMatchBadge(p, {
                      localHasFile,
                      isSelf: meta.isSelf,
                      aligned: hasTimelineAlignment,
                      scaleCalibrated,
                    });
                    const tileAvatarStatus = resolveMemberAvatarStatus({
                      isSelf: meta.isSelf,
                      voiceCaptureHealthy,
                      inVoice: meta.peerVoiceUsable,
                      voiceMutedOrDeafened: false,
                      locallyMuted: false,
                      isMismatch: badge.isMismatch,
                      isReady: p.isReady,
                      showReadyCheck: false,
                    });
                    const ping = meta.isSelf
                      ? selfPing
                      : resolvePeerPingInfo(p, meta.voiceEntry);

                    return (
                      <div
                        key={meta.peerKey}
                        ref={(el) => {
                          cardNodeRefs.current[meta.peerKey] = el;
                          if (!voicePresence.exiting && meta.hasMemberActions) {
                            memberAnchorRefs.current[meta.peerKey] = el;
                          }
                        }}
                        style={
                          {
                            animationDelay: `${Math.min(idx, 9) * 35}ms`,
                            "--ep-tile-accent": tileAccentRgb,
                          } as CSSProperties
                        }
                        data-speaking={isTileSpeaking ? "true" : "false"}
                        onClick={() => {
                          if (!meta.hasMemberActions) return;
                          toggleMemberMenu(meta.peerKey);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (!meta.hasMemberActions) return;
                          toggleMemberMenu(meta.peerKey);
                        }}
                        className={`ep-voice-tile ep-stage-card-in group relative rounded-[22px] overflow-hidden flex flex-col items-center justify-center gap-2.5 px-3 py-3 ${cardSizeClass} ${
                          meta.hasMemberActions ? "cursor-pointer" : "cursor-default"
                        } ${isTileSpeaking ? "-translate-y-0.5" : ""}`}
                      >
                        {/* Ambient radial aura matching user's avatar color */}
                        <div
                          aria-hidden="true"
                          className={`ep-voice-tile-aura pointer-events-none absolute inset-0 transition-opacity duration-200 ${
                            isTileSpeaking ? "opacity-100" : "opacity-55 group-hover:opacity-80"
                          }`}
                        />

                        {/* Top-left role badge (Host / Admin) */}
                        <div className="absolute top-2.5 left-2.5 z-10 flex items-center gap-1">
                          {meta.isRowHost && (
                            <span
                              title={isAr ? "المضيف" : "Host"}
                              className={`inline-flex items-center rounded-full bg-white/[0.08] text-[10.5px] font-medium text-[#FDE68A] ${
                                count > 10 ? "h-6 w-6 justify-center" : "gap-1 px-2 py-0.5"
                              }`}
                            >
                              <PartyHostIcon size={11} />
                              {count <= 10 && <span>{isAr ? "المضيف" : "Host"}</span>}
                            </span>
                          )}
                          {!meta.isRowHost && meta.isRowAdmin && (
                            <span
                              title={isAr ? "مشرف" : "Admin"}
                              className={`inline-flex items-center rounded-full bg-white/[0.08] text-[10.5px] font-medium text-[#C4B5FD] ${
                                count > 10 ? "h-6 w-6 justify-center" : "gap-1 px-2 py-0.5"
                              }`}
                            >
                              <PartyAdminIcon size={11} />
                              {count <= 10 && <span>{isAr ? "مشرف" : "Admin"}</span>}
                            </span>
                          )}
                        </div>

                        {/* Top-right indicators: high-ping warning + muted/deafened pill + 3-dots profile/controls */}
                        <div className="absolute top-2.5 right-2.5 z-10 flex items-center gap-1">
                          {ping && ping.isPoor && (
                            <GlassHoverTip
                              placement="top"
                              accent="bad"
                              tintRgb="248, 113, 113"
                              showDot={false}
                              labelClassName="text-bad font-semibold tabular-nums"
                              label={
                                ping.rttMs !== null
                                  ? `${Math.round(ping.rttMs)} ms`
                                  : isAr
                                    ? "ضعيف"
                                    : "Poor"
                              }
                              delayMs={65}
                            >
                              <span
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center justify-center h-6 w-6 rounded-full bg-bad/15"
                              >
                                <PartySignalIcon tier="poor" size={13} />
                              </span>
                            </GlassHoverTip>
                          )}

                          {meta.peerVoiceBlocked && (
                            <GlassHoverTip
                              placement="top"
                              accent="warn"
                              tintRgb="251, 191, 36"
                              showDot={false}
                              label={
                                meta.voiceEntry?.transport === "unavailable"
                                  ? isAr
                                    ? "إعادة اتصال مسار الصوت"
                                    : "Reconnecting voice route"
                                  : isAr
                                    ? "مسار الصوت محجوب (تعذّر الاتصال المباشر أو عبر الخادم الوسيط)"
                                    : "Voice route blocked (no direct/relay path)"
                              }
                              delayMs={65}
                            >
                              <span
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center justify-center h-6 px-2 rounded-full bg-warn/15 text-warn text-[10px] font-medium"
                              >
                                {meta.voiceEntry?.transport === "unavailable"
                                  ? isAr
                                    ? "إعادة اتصال"
                                    : "Reconnecting"
                                  : isAr
                                    ? "محجوب"
                                    : "Blocked"}
                              </span>
                            </GlassHoverTip>
                          )}

                          {meta.peerInVoice && isTileMuted && (
                            <span className="inline-flex items-center justify-center h-6 w-6 rounded-full bg-bad/15 text-bad">
                              {meta.voiceEntry?.deafened ? (
                                <AppHeadphonesIcon deafened size={13} />
                              ) : (
                                <AppMicIcon muted size={13} />
                              )}
                            </span>
                          )}

                          {meta.hasMemberActions && (
                            <button
                              type="button"
                              aria-label={
                                isAr
                                  ? `ملف وتحكم ${p.username}`
                                  : `Open ${p.username} profile & controls`
                              }
                              aria-expanded={openMemberUser === meta.peerKey}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleMemberMenu(meta.peerKey);
                              }}
                              className={`ep-bar-icon-btn ep-press h-6 w-6 rounded-full inline-flex items-center justify-center cursor-pointer ${
                                openMemberUser === meta.peerKey
                                  ? "opacity-100 bg-white/[0.14] text-white"
                                  : "opacity-55 group-hover:opacity-100 text-white/80 hover:text-white hover:bg-white/[0.10]"
                              }`}
                            >
                              <PlayerMoreIcon size={14} />
                            </button>
                          )}
                        </div>

                        {/* Center Avatar */}
                        <div
                          className={`relative z-10 transition-[transform,opacity] duration-200 ${
                            isTileSpeaking ? "scale-[1.03]" : "group-hover:scale-[1.02]"
                          } ${isTileMuted ? "opacity-65" : ""}`}
                        >
                          <StageHopAvatarSpan peerKey={meta.peerKey} exiting={exiting}>
                            <PresenceAvatar
                              avatarId={tileAvatarId}
                              size={avatarSize}
                              status={tileAvatarStatus}
                              speaking={false}
                            />
                          </StageHopAvatarSpan>
                        </div>

                        {/* Centered Nameplate directly below Avatar */}
                        <div className="relative z-10 w-full min-w-0 flex items-center justify-center gap-1.5 px-2">
                          <span className="inline-flex items-center gap-[3px] min-w-0">
                            <span
                              title={p.username}
                              className={`min-w-0 font-medium text-white/95 truncate ${
                                count <= 4 ? "text-[13.5px]" : "text-[12.5px]"
                              }`}
                            >
                              {p.username}
                            </span>
                            <VerifiedBadge username={p.username} size="xs" />
                          </span>
                          {meta.isSelf && (
                            <span className="text-[10.5px] font-medium text-secondary shrink-0">
                              {isAr ? "(أنت)" : "(You)"}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Solo-in-room helper */}
                {memberEntries.length <= 1 && (
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1 text-xs text-secondary">
                    <span>{isAr ? "بانتظار انضمام الأصدقاء" : "Waiting for friends to join"}</span>
                    <button
                      type="button"
                      dir={dir}
                      onClick={() => void handleCopyRoomCode()}
                      className="ep-glass-pill ep-press inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-[11.5px] font-medium text-white/90 hover:text-white cursor-pointer"
                    >
                      {copiedCode ? (
                        <>
                          <AppCheckIcon size={12} className="text-ok" />
                          <span className="text-ok">
                            {isAr ? "تم نسخ" : "Copied"}{" "}
                            <span dir="ltr" className="num [unicode-bidi:isolate]">
                              {formatRoomCodeDisplay(roomCode)}
                            </span>
                          </span>
                        </>
                      ) : (
                        <>
                          <PartyCopyIcon size={12} />
                          <span>
                            {isAr ? "نسخ" : "Copy"}{" "}
                            <span dir="ltr" className="num [unicode-bidi:isolate]">
                              {formatRoomCodeDisplay(roomCode)}
                            </span>
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                {/* Watchers in room who are not currently in voice */}
                {extraWatchers.length > 0 && (
                  <div className="flex flex-col items-center gap-3 pt-4">
                    <span className="text-[11.5px] font-medium tracking-tight text-secondary/75">
                      {isAr ? "موجودون أيضاً في الغرفة" : "Also in room"}
                    </span>
                    <div className="flex flex-wrap items-center justify-center gap-3.5">
                      {extraWatchers.map((entry) =>
                        renderParticipantChip(entry, "stage", voicePresence.exiting),
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Drag & Drop Overlay inside Stage */}
      {dragOverlayPresence.mounted && (
        <div className="pointer-events-none fixed inset-0 z-20 flex items-center justify-center p-6">
          <div
            className={`ep-glass-sheet ${
              dragOverlayPresence.exiting ? "anim-pop-out" : "anim-pop-in"
            } max-w-md w-full rounded-[26px] p-7 text-center flex flex-col items-center gap-3`}
          >
            <OpenMediaIcon bare size={34} className="text-accent-soft anim-drop-float" />
            <div className="space-y-1">
              <p className="text-base font-medium tracking-tight text-white">
                {isAr ? "أفلت فيديو أو ترجمة أو مجلد موسم هنا" : "Drop video, subtitle, or season folder"}
              </p>
              <p className="text-xs text-secondary">
                {isAr
                  ? "يبدأ التشغيل وينقل بطاقات الصوت إلى اللوحة الجانبية."
                  : "Starts playback and moves voice cards neatly to the side panel."}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Unified Floating Lobby Dock (+ Voice Health Warning Pill above it when needed) */}
      {dockPresence.mounted && (
        <div
          className={`pointer-events-none absolute bottom-0 inset-x-0 z-30 flex flex-col items-center justify-end gap-2 pb-5 px-4 ${
            dockPresence.exiting ? "ep-lobby-dock-out" : "ep-lobby-dock-in"
          }`}
        >
          {voiceWarningText && (
            <div
              data-glass-region="true"
              className="ep-glass-warning pointer-events-auto rounded-full px-3.5 py-1.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-warn"
            >
              <AppAlertIcon variant="warn" size={12} className="shrink-0" />
              <span>{voiceWarningText}</span>
            </div>
          )}

          <div
            dir={dir}
            data-glass-region="true"
            className="ep-glass-capsule pointer-events-auto rounded-full px-3 py-2 flex flex-wrap items-center justify-center gap-2 max-w-full"
          >
            {/* Voice Controls */}
            {!voiceJoined ? (
              <button
                ref={inVoiceStage ? joinVoiceBtnRef : undefined}
                type="button"
                disabled={!voiceEnabled || voiceJoining}
                onClick={() => void handleJoinOrLeaveVoice(false, false)}
                className="ep-bar-pill ep-press h-8 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium text-white hover:bg-white/[0.10] disabled:opacity-45 cursor-pointer"
              >
                <AppMicIcon size={14} />
                <span>
                  {voiceJoining
                    ? (isAr ? "جارٍ الدخول…" : "Joining…")
                    : voiceEntries.length > 0
                      ? (isAr ? `انضمام للصوت · ${voiceEntries.length}` : `Join Voice · ${voiceEntries.length} live`)
                      : (isAr ? "انضمام للصوت" : "Join Voice")}
                </span>
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                <VoiceMicDeafenPills
                  muted={voiceMuted}
                  deafened={voiceDeafened}
                  speaking={localSpeaking}
                  captureHealthy={voiceCaptureHealthy}
                  size="lg"
                />
                <GlassHoverTip
                  label={isAr ? "إعدادات الصوت" : "Voice Settings"}
                  placement="top"
                  disabled={voiceSetupOpen}
                >
                  <button
                    ref={voiceSetupBtnRef}
                    type="button"
                    onClick={() => {
                      setInviteOpen(false);
                      setOpenMemberUser(null);
                      setBtConfirmOpen(false);
                      setVoiceSetupOpen((cur) => !cur);
                    }}
                    aria-label={isAr ? "إعدادات الصوت" : "Voice Settings"}
                    aria-expanded={voiceSetupOpen}
                    className={`ep-bar-icon-btn ep-press h-7.5 w-7.5 rounded-full flex items-center justify-center cursor-pointer ${
                      voiceSetupOpen
                        ? "bg-white/[0.14] text-white"
                        : "text-white/80 hover:text-white"
                    }`}
                  >
                    <AppVoiceTuneIcon size={14} />
                  </button>
                </GlassHoverTip>
                <GlassHoverTip label={isAr ? "مغادرة الصوت" : "Leave Voice"} placement="top" accent="bad">
                  <button
                    type="button"
                    onClick={() => void handleJoinOrLeaveVoice(false, false)}
                    aria-label={isAr ? "مغادرة الصوت" : "Leave Voice"}
                    className="ep-bar-icon-btn ep-press h-7.5 w-7.5 rounded-full flex items-center justify-center text-bad/90 hover:text-bad hover:bg-bad/15 cursor-pointer"
                  >
                    <PartyLeaveIcon size={14} className="rtl:-scale-x-100" />
                  </button>
                </GlassHoverTip>
              </div>
            )}

            {/* Media Launcher */}
            <div className="flex items-center gap-1.5">
              {onWatchStream && activeStreamMedia ? (
                <>
                  <button
                    type="button"
                    onClick={onWatchStream}
                    className="ep-glass-stream-pill ep-press h-8 px-3.5 rounded-full inline-flex items-center gap-1.5 text-xs font-semibold text-white cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <AppStreamBroadcastIcon size={15} className="shrink-0 text-emerald-100" />
                    <span>{t("stream.watchHost")}</span>
                  </button>
                  <Button variant="secondary" size="sm" onClick={onChooseFile} className="h-8 px-3">
                    <OpenMediaIcon bare size={13} />
                    <span className="hidden sm:inline">{isAr ? "اختيار فيلم" : "Choose Movie"}</span>
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="primary" size="sm" onClick={onChooseFile} className="h-8 px-3.5">
                    <OpenMediaIcon bare size={14} />
                    <span>{isAr ? "اختيار فيلم" : "Choose Movie"}</span>
                  </Button>
                  <Button variant="secondary" size="sm" onClick={onChooseFolder} className="h-8 px-3">
                    <AppSeasonFolderIcon size={14} />
                    <span className="hidden sm:inline">{isAr ? "مجلد موسم" : "Season Folder"}</span>
                  </Button>
                </>
              )}
            </div>

            {/* Unread Chat Toggle & Settings */}
            <div className="flex items-center gap-1.5">
              {roomCode.trim() && (roomControl.localIsHost || roomControl.localIsAdmin || !roomControl.hostControlActive) && (
                <GlassHoverTip
                  label={roomControl.locked ? t("room.unlockRoom") : t("room.lockRoom")}
                  detail={roomControl.locked ? t("room.unlockDetail") : t("room.lockDetail")}
                  placement="top"
                  accent={roomControl.locked ? "warn" : undefined}
                >
                  <button
                    type="button"
                    aria-label={roomControl.locked ? t("room.unlockRoom") : t("room.lockRoom")}
                    aria-pressed={Boolean(roomControl.locked)}
                    onClick={() => void handleToggleRoomLock()}
                    className={`ep-bar-icon-btn ep-press h-8 w-8 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
                      roomControl.locked
                        ? "bg-amber-400/20 text-amber-200 ring-1 ring-amber-300/35"
                        : "text-white/80 hover:text-white"
                    }`}
                  >
                    <AppLockIcon size={13.5} />
                  </button>
                </GlassHoverTip>
              )}
              {roomCode.trim() && (
                <GlassHoverTip label={isAr ? "دعوة الأصدقاء" : "Invite Friends"} placement="top">
                  <button
                    ref={modeBInviteBtnRef}
                    type="button"
                    onClick={() => {
                      setVoiceSetupOpen(false);
                      setOpenMemberUser(null);
                      setBtConfirmOpen(false);
                      setInviteOpen((cur) => !cur);
                    }}
                    aria-label={isAr ? "دعوة من شاهدت معهم مؤخراً" : "Invite recent watchers"}
                    aria-expanded={inviteOpen}
                    className={`ep-bar-icon-btn ep-press h-8 w-8 rounded-full flex items-center justify-center cursor-pointer ${
                      inviteOpen ? "bg-white/[0.12] text-white" : "text-white/85 hover:text-white"
                    }`}
                  >
                    <AppInviteFriendsIcon size={15} />
                  </button>
                </GlassHoverTip>
              )}
              <GlassHoverTip
                label={
                  chatOpen
                    ? isAr
                      ? "إغلاق الدردشة"
                      : "Close Chat"
                    : unreadChatCount > 0
                      ? isAr
                        ? `فتح الدردشة (${unreadChatCount} غير مقروءة)`
                        : `Open Chat (${unreadChatCount} unread)`
                      : isAr
                        ? "فتح الدردشة"
                        : "Open Chat"
                }
                placement="top"
              >
                <button
                  type="button"
                  onClick={onToggleChat}
                  aria-label={
                    chatOpen
                      ? isAr
                        ? "إغلاق الدردشة"
                        : "Close Chat"
                      : isAr
                        ? "فتح الدردشة"
                        : "Open Chat"
                  }
                  aria-pressed={chatOpen}
                  className={`ep-bar-icon-btn ep-press relative h-8 w-8 rounded-full flex items-center justify-center cursor-pointer ${
                    chatOpen ? "bg-white/[0.12] text-white" : "text-white/85 hover:text-white"
                  }`}
                >
                  <span className="relative flex items-center justify-center w-4 h-4">
                    <span
                      className={`absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-200 ease-out ${
                        chatOpen ? "opacity-0 scale-75 -rotate-45" : "opacity-100 scale-100 rotate-0"
                      }`}
                    >
                      <PlayerChatIcon size={14} />
                    </span>
                    <span
                      className={`absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-200 ease-out ${
                        chatOpen ? "opacity-100 scale-100 rotate-0" : "opacity-0 scale-75 rotate-45"
                      }`}
                    >
                      <AppCloseIcon size={13} />
                    </span>
                  </span>
                  {!chatOpen && unreadChatCount > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-accent text-[9.5px] font-semibold text-white flex items-center justify-center num leading-none shadow-sm">
                      {unreadChatCount > 9 ? "9+" : unreadChatCount}
                    </span>
                  )}
                </button>
              </GlassHoverTip>

              <GlassHoverTip label={isAr ? "الإعدادات" : "Settings"} placement="top">
                <button
                  type="button"
                  onClick={onOpenSettings}
                  aria-label={isAr ? "الإعدادات" : "Settings"}
                  className="ep-bar-icon-btn ep-press h-8 w-8 rounded-full flex items-center justify-center text-white/80 hover:text-white cursor-pointer"
                >
                  <PlayerSettingsIcon size={15} />
                </button>
              </GlassHoverTip>
            </div>
          </div>
        </div>
      )}

      {roomCode.trim() && (
        <InviteFriendsPopover
          open={inviteOpen && !exiting}
          anchorRef={inVoiceStage ? modeBInviteBtnRef : modeAInviteBtnRef}
          placement="top-end"
          onClose={() => setInviteOpen(false)}
        />
      )}

      {/* Member Action Profile Card Portal */}
      {activeMenuPayload.mounted && activeMenuPayload.value && (
        <MemberActionMenuPortal
          menuBoxRef={memberMenuBoxRef}
          menuPeer={activeMenuPayload.value.participant}
          menuMeta={getMemberMeta(activeMenuPayload.value.participant)}
          coords={activeMenuPayload.value.coords}
          exiting={activeMenuPayload.exiting}
          effectiveUsername={effectiveUsername}
          avatarId={avatarId}
          peerAvatars={peerAvatars}
          voiceEnabled={voiceEnabled}
          busyAdminUser={busyAdminUser}
          onTogglePeerAdmin={(u, grant) => void handleTogglePeerAdmin(u, grant)}
          onHostMutePeer={(u) => void handleHostMutePeer(u)}
          onKickPeer={(u) => void handleKickPeer(u)}
          onFixFps={(scale, label) => {
            void applyTimelineTransform(
              { offsetSecs: timelineOffsetSecs, scale },
              isAr
                ? `تمت مطابقة FPS (${label ?? "معاير"})`
                : `FPS matched (${label ?? "calibrated"})`,
            );
          }}
          onAlignScene={() => {
            void setSceneAlignMode(true);
          }}
          onToggleReady={toggleReadyStatus}
          onCloseMenu={() => setOpenMemberUser(null)}
        />
      )}

      {/* Quick Voice Settings Portal above Dock */}
      {voiceSetupPresence.mounted &&
        voiceSetupPresence.value &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={voiceSetupBoxRef}
            style={{
              left: `${voiceSetupPresence.value.left}px`,
              bottom: `${voiceSetupPresence.value.bottom}px`,
              width: `${voiceSetupPresence.value.width}px`,
              transformOrigin: "bottom center",
              backgroundColor: "rgba(10, 10, 16, 0.96)",
            }}
            className={`ep-glass-submenu fixed z-[80] rounded-2xl p-2 ${
              voiceSetupPresence.exiting
                ? "ep-popover-bloom-out pointer-events-none"
                : "ep-popover-bloom"
            }`}
          >
            <VoiceQuickSettingsTray
              open={voiceSetupOpen}
              onOpenFullSettings={() => {
                setVoiceSetupOpen(false);
                openSettings("voice");
              }}
            />
          </div>,
          document.body,
        )}

      {/* Bluetooth Headset Confirmation Portal above Join Voice */}
      {btConfirmPresence.mounted &&
        btConfirmPresence.value &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={btConfirmBoxRef}
            style={{
              left: `${btConfirmPresence.value.left}px`,
              bottom: `${btConfirmPresence.value.bottom}px`,
              width: `${btConfirmPresence.value.width}px`,
              transformOrigin: "bottom center",
              backgroundColor: "rgba(10, 10, 16, 0.96)",
            }}
            className={`ep-glass-submenu fixed z-[80] rounded-2xl p-3 space-y-2.5 ${
              btConfirmPresence.exiting
                ? "ep-popover-bloom-out pointer-events-none"
                : "ep-popover-bloom"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <p className="text-[12px] font-semibold text-white">
                  {isAr ? "تم اكتشاف سماعة بلوتوث" : "Bluetooth Headset Detected"}
                </p>
                <p className="text-[11px] text-secondary leading-snug">
                  {isAr
                    ? "قد يؤدي استخدام ميكروفون بلوتوث إلى خفض جودة صوت السماعة أثناء المحادثة الصوتية."
                    : "Using the Bluetooth mic may lower headphone audio quality while in voice."}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBtConfirmOpen(false)}
                aria-label={isAr ? "إغلاق" : "Close"}
                className="ep-bar-icon-btn ep-press h-6 w-6 rounded-full flex items-center justify-center text-muted hover:text-white shrink-0 cursor-pointer"
              >
                <AppCloseIcon size={12} />
              </button>
            </div>
            <div className="flex items-center gap-1.5 pt-0.5">
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleJoinOrLeaveVoice(false, true)}
                className="flex-1 justify-center h-7.5"
              >
                {isAr ? "انضمام بالميكروفون" : "Join with Mic"}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleJoinOrLeaveVoice(true, true)}
                className="flex-1 justify-center h-7.5"
              >
                {isAr ? "استماع فقط" : "Listen Only"}
              </Button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
});

const PresenceHopAvatarSpan = memo(function PresenceHopAvatarSpan({
  peerKey,
  children,
}: {
  peerKey: string;
  children: ReactNode;
}) {
  const hopRef = useAvatarHopRef(peerKey, "watching");
  return (
    <span ref={hopRef} className="inline-flex overflow-visible">
      {children}
    </span>
  );
});

const StageHopAvatarSpan = memo(function StageHopAvatarSpan({
  peerKey,
  exiting,
  children,
}: {
  peerKey: string;
  exiting: boolean;
  children: ReactNode;
}) {
  const hopRef = useAvatarHopRef(peerKey, "stage");
  return (
    <span
      ref={hopRef}
      className={`inline-flex overflow-visible transition-opacity duration-100 ${
        exiting ? "opacity-0" : "opacity-100"
      }`}
    >
      {children}
    </span>
  );
});
