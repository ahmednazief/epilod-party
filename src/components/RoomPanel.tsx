import {
  AppAlertIcon,
  AppChevronIcon,
  AppCloseIcon,
  AppFolderIcon,
  AppHeadphonesIcon,
  AppLockIcon,
  AppMemberMenuArrowIcon,
  AppMicIcon,
  AppResetIcon,
  AppSeasonFolderIcon,
  AppSignalBarsIcon,
  AppSlidersIcon,
  AppSpeakerVolumeIcon,
  AppStreamBroadcastIcon,
  AppVoiceIcon,
  AppVoiceTuneIcon,
} from "./ui/AppIcons";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { usePartyFileMismatch } from "../hooks/usePartyFileMismatch";
import { readClipboardText } from "../lib/bridge";
import { formatUserError } from "../lib/errors";
import {
  formatInviteClipboardText,
  formatInviteLink,
  formatRoomCodeClipboardText,
  parseInviteLink,
} from "../lib/inviteLinks";
import type { LocalMatchCandidate } from "../lib/localLibrary";
import {
  formatParticipantMatchBadge,
  formatReadableMediaName,
} from "../lib/fileMismatch";
import { formatDisplayMediaTitle } from "../lib/playlist";
import { countActiveRoomVoicePeers } from "../lib/voiceConnectivity";
import { applyDeepLinkInvite, verifyRoomExistsBeforeJoin } from "../lib/roomJoinHelper";
import { roomTransitionGuard } from "../lib/roomSessionLogic";
import {
  findMatchingFpsPreset,
  formatSignedOffset,
  FPS_PRESETS,
  isIdentityTransform,
} from "../lib/sourceAlignment";
import { isTextEntryElement } from "../lib/shortcuts";
import { playSoundCue } from "../lib/soundEffects";
import {
  getControllerLockState,
  maskPeerDisplayName,
  resolveEffectiveUsername,
} from "../lib/syncController";
import { computeParticipantDrift } from "../lib/syncHealth";
import { triggerActiveRoomRetry } from "../lib/networkRecovery";
import {
  syncHostMutePeer,
  syncKickPeer,
  syncSetRoomAdmin,
  syncSetRoomLock,
} from "../lib/syncplay";
import {
  DEFAULT_ENDPOINT,
  describeSyncEndpoint,
} from "../lib/syncStatusDisplay";
import {
  applyTimelineTransform,
  captureSceneAnchor,
  captureSecondDriftAnchor,
  nudgeTimelineOffset,
  resetTimelineAlignment,
  runP2pAutoAlign,
  setSceneAlignMode,
} from "../lib/timelineActions";
import { useAnimatedPresence, usePresencePayload } from "../lib/useAnimatedPresence";
import { sanitizeRoomCodeInput } from "../lib/webviewHardening";
import { resolvePeerVoiceOverride } from "../lib/voicePeerOverrides";
import { useAppStore } from "../store/useAppStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import {
  buildRecentRoomId,
  normalizeRecentServerHost,
  useRecentRoomsStore,
} from "../store/useRecentRoomsStore";
import { formatRoomDuration, useSyncStore } from "../store/useSyncStore";
import { useI18n } from "../i18n";
import { normalizeAsciiDigits } from "../i18n/digits";
import { formatRoomCodeDisplay, generateRoomCode } from "./HomeScreen";
import { formatClock } from "./TransportBar";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { Button } from "./ui/Button";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { GlassSwitchTrack } from "./ui/GlassSwitch";
import { WatchPartyIcon } from "./ui/LobbyIcons";
import { OtpCodeInput } from "./ui/OtpCodeInput";
import {
  PartyAdminIcon,
  PartyAlignSceneIcon,
  PartyCopyIcon,
  PartyLinkIcon,
  PartyCreateIcon,
  PartyFpsMatchIcon,
  PartyHostIcon,
  PartyLeaveIcon,
                          PartyPasteIcon,
  PartyViewersIcon,
  PlayerEyeIcon,
  PlayerPlayIcon,
  PlayerReadyIcon,
  PlayerResyncIcon,
} from "./ui/PlayerIcons";
import { useDebouncedUnavailablePeers, voiceTransportLabel } from "./PartyLoungeShared";
import { PresenceAvatar, type PresenceConnectionTone } from "./ui/PresenceAvatar";
import { resolvePeerAvatarId } from "./ui/ProfileAvatar";
import { VerifiedBadge } from "./ui/VerifiedBadge";
import { Scrubber } from "./ui/Scrubber";
import { SegmentedTabs } from "./ui/SegmentedTabs";
import { StatusDot } from "./ui/StatusDot";
import { VoiceQuickSettingsTray } from "./ui/VoiceQuickSettingsTray";
import { VoiceMicDeafenPills } from "./ui/VoiceQuickControls";
import { formatVoiceHotkey, type VoicePeerRosterDto } from "../lib/voice";
import {
  getActiveVoiceSpeakerNames,
  isCaptureHealthy,
  isLocalVoiceSpeaking,
  toggleVoiceSession,
} from "../lib/voiceActions";
import { useVoiceStore } from "../store/useVoiceStore";
import {
  useStreamStore,
  STREAM_QUALITY_PROFILES,
  type StreamDataMode,
  type StreamQualityPreset,
} from "../store/useStreamStore";
import {
  streamExtractEmbeddedSubtitles,
  streamHostStart,
  streamHostStop,
  streamProbeUpload,
  streamRequestFromHost,
  streamSetDataMode,
  streamViewerLeave,
} from "../lib/mpv";
import { syncShareSubtitle } from "../lib/syncplay";

interface RoomPanelProps {
  onClose?: () => void;
  onChooseFile?: () => void;
  onChooseFolder?: () => void;
  onSwitchEpisode?: (index: number) => void;
  onOpenLocalMatch?: (candidate: LocalMatchCandidate) => void;
  onWatchStream?: () => void | Promise<void>;
  onLeaveStream?: () => void | Promise<void>;
}

const ParticipantDriftBadge = memo(function ParticipantDriftBadge({
  participant,
  hostPeerPos,
}: {
  participant: Parameters<typeof computeParticipantDrift>[0];
  hostPeerPos: number | null;
}) {
  const liveRoomPositionSecs = useSyncStore((s) =>
    hostPeerPos !== null && hostPeerPos > 0 ? 0 : s.liveRoomPositionSecs,
  );
  const refPos = hostPeerPos !== null && hostPeerPos > 0 ? hostPeerPos : liveRoomPositionSecs;
  const driftInfo = computeParticipantDrift(participant, refPos);
  if (!driftInfo) return null;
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

const RoomAlignReadout = memo(function RoomAlignReadout({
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
    <div className="p-2 rounded-xl bg-white/[0.05] border border-white/[0.08] space-y-2">
      <div className="text-[11px] text-secondary leading-snug">
        {isAr ? (
          <>
            قدّم الفيديو لنفس اللحظة عند صديقك، ثم اضغط{" "}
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
          {isAr ? "الصديق:" : "Friend:"}{" "}
          <span className="text-white font-medium">
            {formatClock(liveRoomPositionSecs)}
          </span>
        </span>
        <span className="text-muted">
          {isAr ? "عندك:" : "Yours:"}{" "}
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
            {isAr
              ? `مطابقة هنا (${formatSignedOffset(liveAlignDelta)})`
              : `Match Here (${formatSignedOffset(liveAlignDelta)})`}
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

const SecondAnchorButton = memo(function SecondAnchorButton({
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

export const RoomPanel = memo(function RoomPanel({
  onClose,
  onChooseFile,
  onChooseFolder,
  onSwitchEpisode,
  onOpenLocalMatch,
  onWatchStream,
  onLeaveStream,
}: RoomPanelProps) {
  const roomCode = useAppStore((s) => s.roomCode);
  const literalRoom = useAppStore((s) => s.literalRoom);
  const username = useAppStore((s) => s.username);
  const avatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const serverEndpoint = useAppStore((s) => s.serverEndpoint);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const streamRole = useStreamStore((s) => s.role);
  const activeStream = useStreamStore((s) => s.activeStream);
  const streamQuality = useStreamStore((s) => s.qualityPreset);
  const streamDataMode = useStreamStore((s) => s.dataMode);
  const streamDataSaver = useStreamStore((s) => s.dataSaver);
  const streamSwarmStats = useStreamStore((s) => s.swarmStats);
  const streamBitrateKbps = useStreamStore((s) => s.bitrateKbps);
  const setStreamRole = useStreamStore((s) => s.setRole);
  const setActiveStream = useStreamStore((s) => s.setActiveStream);
  const setStreamQuality = useStreamStore((s) => s.setQualityPreset);
  const setStreamDataMode = useStreamStore((s) => s.setDataMode);
  const setStreamBitrateKbps = useStreamStore((s) => s.setBitrateKbps);
  const resetStreamStore = useStreamStore((s) => s.reset);
  const [streamBusy, setStreamBusy] = useState(false);
  const [streamTuneOpen, setStreamTuneOpen] = useState(false);
  useEffect(() => {
    if (streamRole === "idle") {
      setStreamTuneOpen(false);
    }
  }, [streamRole]);
  const setRoomCode = useAppStore((s) => s.setRoomCode);
  const setHostOnlyRoom = useAppStore((s) => s.setHostOnlyRoom);
  const setHideParticipants = useAppStore((s) => s.setHideParticipants);

  const status = useSyncStore((s) => s.status);
  const participants = useSyncStore((s) => s.participants);
  const currentRoomNickname = useRecentRoomsStore((s) => {
    const cleanCode = roomCode.trim();
    if (!cleanCode) return null;
    const roomId = buildRecentRoomId(
      cleanCode,
      normalizeRecentServerHost(serverEndpoint),
      literalRoom,
    );
    return s.rooms.find((r) => r.id === roomId)?.nickname?.trim() || null;
  });
  const sessionStartedAt = useSyncStore((s) => s.sessionStartedAt);
  const [roomClockMs, setRoomClockMs] = useState(() => Date.now());
  useEffect(() => {
    if (sessionStartedAt === null) return;
    setRoomClockMs(Date.now());
    const timer = window.setInterval(() => setRoomClockMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [sessionStartedAt]);
  const roomControl = useSyncStore((s) => s.roomControl);
  const serverOverrideNotice = useSyncStore((s) => s.serverOverrideNotice);
  const timelineOffsetSecs = useSyncStore((s) => s.timelineOffsetSecs);
  const timelineScale = useSyncStore((s) => s.timelineScale);
  const alignMode = useSyncStore((s) => s.alignMode);
  const alignAnchor1 = useSyncStore((s) => s.alignAnchor1);
  const timelineSegments = useSyncStore((s) => s.timelineSegments);
  const p2pStatus = useSyncStore((s) => s.p2pStatus);
  const localLoaded = usePlayerStore((s) => s.loaded);
  const playerError = usePlayerStore((s) => s.playerError);
  const pushNote = useNotificationStore((s) => s.push);
  const { mismatch, localMatches } = usePartyFileMismatch();

  const [copied, setCopied] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [hostOnlyMidMovie, setHostOnlyMidMovie] = useState(false);
  const { locale, dir, t } = useI18n();
  const isAr = locale === "ar";
  const [busyAdminUser, setBusyAdminUser] = useState<string | null>(null);
  const [confirmKickUser, setConfirmKickUser] = useState<string | null>(null);
  const [busyLock, setBusyLock] = useState(false);
  const [verifyingJoin, setVerifyingJoin] = useState(false);
  const [timingOpen, setTimingOpen] = useState(false);
  const [openMemberUser, setOpenMemberUser] = useState<string | null>(null);
  useEffect(() => {
    setConfirmKickUser(null);
  }, [openMemberUser]);
  const [memberMenuCoords, setMemberMenuCoords] = useState<{
    peerKey: string;
    left: number;
    top?: number;
    bottom?: number;
  } | null>(null);
  const memberAnchorRefs = useRef<Record<string, HTMLElement | null>>({});
  const memberMenuBoxRef = useRef<HTMLDivElement | null>(null);
  const voiceSetupBtnRef = useRef<HTMLButtonElement | null>(null);
  const voiceSetupBoxRef = useRef<HTMLDivElement | null>(null);
  const [voiceSetupCoords, setVoiceSetupCoords] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    origin: string;
  } | null>(null);
  const verifyTimerRef = useRef<number | null>(null);
  const verifyCancelRef = useRef<(() => void) | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const copyLinkTimerRef = useRef<number | null>(null);
  const healthCopyTimerRef = useRef<number | null>(null);

  const openSettings = useAppStore((s) => s.openSettings);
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
  const voiceInputMode = useVoiceStore((s) => s.inputMode);
  const voicePttVk = useVoiceStore((s) => s.pttVk);
  const voicePttMod = useVoiceStore((s) => s.pttMod);
  const setVoicePeerVolume = useVoiceStore((s) => s.setPeerVolume);
  const [btPreJoinConfirm, setBtPreJoinConfirm] = useState(false);
  const [leaveRoomConfirm, setLeaveRoomConfirm] = useState(false);

  useEffect(() => {
    if (!voiceJoined) setLeaveRoomConfirm(false);
  }, [voiceJoined]);
  const [voiceSetupOpen, setVoiceSetupOpen] = useState(false);
  const syncHealth = useSyncStore((s) => s.syncHealth);
  const [healthCopied, setHealthCopied] = useState(false);
  const [draftMidMovieCode, setDraftMidMovieCode] = useState(() => generateRoomCode());
  const voiceCaptureHealthy = isCaptureHealthy(
    voiceStreamStatus,
    voiceStreamError,
    voiceBtHfpDropped,
  );
  const localSpeaking = isLocalVoiceSpeaking({
    joined: voiceJoined,
    muted: voiceMuted,
    deafened: voiceDeafened,
    localGateOpen: voiceGateOpen,
    localSpeaking: voiceLocalSpeaking,
    streamStatus: voiceStreamStatus,
    streamError: voiceStreamError,
    bluetoothHfpDropped: voiceBtHfpDropped,
  });
  const voiceControlsPresence = useAnimatedPresence(voiceEnabled && voiceJoined, 180);

  const voicePeersInCall = voiceRoster.filter((r) => r.inVoice);
  const relayedVoicePeers = voicePeersInCall.filter((r) => r.transport === "relayed");

  const toggleMemberMenu = useCallback((peerKey: string) => {
    setOpenMemberUser((prev) => (prev === peerKey ? null : peerKey));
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
      const r = anchor.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      const menuWidth = 216;
      const left = Math.max(
        12,
        Math.min(dir === "rtl" ? r.left : r.right - menuWidth, vw - menuWidth - 12),
      );
      const spaceBelow = vh - r.bottom - 14;
      const spaceAbove = r.top - 14;
      if (spaceBelow < 280 && spaceAbove > spaceBelow) {
        setMemberMenuCoords({
          peerKey: openMemberUser,
          left,
          bottom: Math.max(12, vh - r.top + 6),
        });
      } else {
        setMemberMenuCoords({
          peerKey: openMemberUser,
          left,
          top: Math.min(vh - 12, r.bottom + 6),
        });
      }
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
  }, [openMemberUser, dir]);

  useEffect(() => {
    if (!openMemberUser) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const anchor = memberAnchorRefs.current[openMemberUser];
      if (
        memberMenuBoxRef.current &&
        !memberMenuBoxRef.current.contains(target) &&
        (!anchor || !anchor.contains(target))
      ) {
        setOpenMemberUser(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpenMemberUser(null);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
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
      const r = btn.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      const stageEl = document.querySelector<HTMLElement>('[data-showcase-stage="true"]');
      const stageRight = stageEl ? stageEl.getBoundingClientRect().right : vw;
      const menuWidth = 244;
      const sheet = btn.closest('.ep-glass-sheet, [data-glass-region="true"]');
      const sheetRect = sheet ? sheet.getBoundingClientRect() : null;

      // Prefer opening cleanly beside the Watch Party sheet (right side if space allows, else left)
      if (sheetRect) {
        const clampedTop = Math.max(12, Math.min(Math.round(r.top - 10), vh - 290));
        if (sheetRect.left >= menuWidth + 22 && sheetRect.left > stageRight - sheetRect.right) {
          setVoiceSetupCoords({
            left: Math.round(sheetRect.left - menuWidth - 10),
            top: clampedTop,
            origin: "right center",
          });
          return;
        }
        if (stageRight - sheetRect.right >= menuWidth + 22) {
          setVoiceSetupCoords({
            left: Math.round(sheetRect.right + 10),
            top: clampedTop,
            origin: "left center",
          });
          return;
        }
        if (sheetRect.left >= menuWidth + 22) {
          setVoiceSetupCoords({
            left: Math.round(sheetRect.left - menuWidth - 10),
            top: clampedTop,
            origin: "right center",
          });
          return;
        }
      }

      const left = Math.max(12, Math.min(r.right - menuWidth, stageRight - menuWidth - 12));
      const spaceBelow = vh - r.bottom - 14;
      const spaceAbove = r.top - 14;
      if (spaceBelow < 240 && spaceAbove > spaceBelow) {
        setVoiceSetupCoords({
          left,
          bottom: Math.max(12, vh - r.top + 6),
          origin: "bottom right",
        });
      } else {
        setVoiceSetupCoords({
          left,
          top: Math.min(vh - 12, r.bottom + 6),
          origin: "top right",
        });
      }
    };

    const onScroll = (e: Event) => {
      if (
        voiceSetupBoxRef.current &&
        e.target instanceof Node &&
        voiceSetupBoxRef.current.contains(e.target)
      ) {
        return;
      }
      setVoiceSetupOpen(false);
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [voiceSetupOpen]);

  useEffect(() => {
    if (!voiceSetupOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        voiceSetupBoxRef.current &&
        !voiceSetupBoxRef.current.contains(target) &&
        (!voiceSetupBtnRef.current || !voiceSetupBtnRef.current.contains(target))
      ) {
        setVoiceSetupOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setVoiceSetupOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [voiceSetupOpen]);

  const handleToggleVoice = async (listenOnly = false, skipBtCheck = false) => {
    const res = await toggleVoiceSession({
      listenOnly,
      skipBtCheck: skipBtCheck || btPreJoinConfirm,
    });
    if (res === "needsBtConfirm") {
      setBtPreJoinConfirm(true);
    } else if (res === "joined" || res === "left") {
      setBtPreJoinConfirm(false);
    }
  };

  useEffect(() => {
    return () => {
      verifyCancelRef.current?.();
      verifyCancelRef.current = null;
      if (verifyTimerRef.current !== null) {
        window.clearTimeout(verifyTimerRef.current);
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (copyLinkTimerRef.current !== null) {
        window.clearTimeout(copyLinkTimerRef.current);
      }
      if (healthCopyTimerRef.current !== null) {
        window.clearTimeout(healthCopyTimerRef.current);
      }
    };
  }, []);

  const endpointSummary = describeSyncEndpoint(status, serverEndpoint);
  const syncConnected = status.state === "connected";
  const effectiveUsername = resolveEffectiveUsername(status, username);
  const unavailablePeerKeys = useMemo(() => {
    const norm = (n: string | null | undefined) => (n ?? "").trim().toLowerCase();
    const selfKey = norm(effectiveUsername);
    const keys: string[] = [];
    for (const p of participants) {
      const key = norm(p.username);
      if (!key || key === selfKey) continue;
      const r = voiceRoster.find((e) => norm(e.username) === key);
      const inVoice = Boolean(p.inVoice) || Boolean(r?.inVoice);
      if (!inVoice) continue;
      const transport = r?.transport ?? "unavailable";
      if (transport === "unavailable") keys.push(key);
    }
    return keys.sort();
  }, [participants, voiceRoster, effectiveUsername]);
  const confirmedUnavailablePeers = useDebouncedUnavailablePeers(unavailablePeerKeys, 1500);
  const ctrlLock = getControllerLockState(
    syncConnected,
    participants,
    effectiveUsername,
    roomControl,
  );

  const writeClipboardWithFallback = async (value: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        return ok;
      } catch {
        return false;
      }
    }
  };

  const handleCopyRoom = async () => {
    const text = formatRoomCodeClipboardText(roomCode, literalRoom);
    if (await writeClipboardWithFallback(text)) {
      if (copyLinkTimerRef.current !== null) {
        window.clearTimeout(copyLinkTimerRef.current);
        copyLinkTimerRef.current = null;
      }
      setCopiedLink(false);
      setCopied(true);
      const p = usePlayerStore.getState();
      playSoundCue("codeCopied", { moviePlaying: p.loaded && !p.paused });
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } else {
      pushNote("info", isAr ? `رمز الغرفة: ${roomCode}` : `Room code: ${roomCode}`);
    }
  };

  const handleCopyLink = async () => {
    const link = formatInviteLink(roomCode, literalRoom, serverEndpoint);
    if (!link) return;
    if (await writeClipboardWithFallback(link)) {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      setCopied(false);
      setCopiedLink(true);
      const p = usePlayerStore.getState();
      playSoundCue("codeCopied", { moviePlaying: p.loaded && !p.paused });
      if (copyLinkTimerRef.current !== null) {
        window.clearTimeout(copyLinkTimerRef.current);
      }
      copyLinkTimerRef.current = window.setTimeout(() => {
        copyLinkTimerRef.current = null;
        setCopiedLink(false);
      }, 1800);
    } else {
      pushNote("info", isAr ? `رمز الغرفة: ${roomCode}` : `Room code: ${roomCode}`);
    }
  };

  const handleRetryConnect = () => {
    void triggerActiveRoomRetry(roomCode).catch((err) => {
      pushNote("error", formatUserError(err, isAr ? "تعذّرت إعادة الاتصال." : "Could not retry connection."));
    });
  };

  const handleLeaveParty = () => {
    useAppStore.getState().leaveParty();
    pushNote(
      "info",
      isAr ? "غادرت جلسة المشاهدة — ستستمر المشاهدة بمفردك." : "Left Watch Party — continuing solo playback.",
    );
  };

  const startAutoVerifyOtp = (sixDigits: string, release: () => void) => {
    const cleaned = sixDigits.replace(/\D/g, "").slice(0, 6);
    if (cleaned.length !== 6) {
      release();
      return;
    }
    setVerifyingJoin(true);
    const p = usePlayerStore.getState();
    playSoundCue("codeCopied", { moviePlaying: p.loaded && !p.paused });
    if (verifyTimerRef.current !== null) {
      window.clearTimeout(verifyTimerRef.current);
      verifyTimerRef.current = null;
    }
    let cancelled = false;
    verifyCancelRef.current = () => {
      cancelled = true;
      if (verifyTimerRef.current !== null) {
        window.clearTimeout(verifyTimerRef.current);
        verifyTimerRef.current = null;
      }
      setVerifyingJoin(false);
      release();
    };
    verifyTimerRef.current = window.setTimeout(() => {
      verifyTimerRef.current = null;
      void (async () => {
        try {
          const check = await verifyRoomExistsBeforeJoin(
            cleaned,
            serverEndpoint || DEFAULT_ENDPOINT,
            false,
          );
          if (cancelled) return;
          if (!check.exists) {
            pushNote("warn", check.errorMessage ?? (isAr ? "الغرفة غير موجودة." : "Room not found."));
            return;
          }
          useAppStore.getState().setServerPassword("");
          useAppStore.getState().setCreatingRoom(false);
          setHostOnlyRoom(false);
          setRoomCode(cleaned);
        } catch (err) {
          if (!cancelled) {
            pushNote("warn", formatUserError(err, isAr ? "تعذّر التحقق من الغرفة." : "Could not verify room."));
          }
        } finally {
          verifyCancelRef.current = null;
          setVerifyingJoin(false);
          release();
        }
      })();
    }, 220);
  };

  const handleAutoVerifyOtp = (sixDigits: string) => {
    const cleaned = sixDigits.replace(/\D/g, "").slice(0, 6);
    if (cleaned.length !== 6) return;
    const release = roomTransitionGuard.tryAcquire();
    if (!release) return;
    startAutoVerifyOtp(cleaned, release);
  };

  const handlePasteMidMovie = async () => {
    const release = roomTransitionGuard.tryAcquire();
    if (!release) return;
    let transferred = false;
    try {
      const clip = await readClipboardText();
      if (!clip) return;
      const invite = parseInviteLink(clip);
      if (invite) {
        await applyDeepLinkInvite(invite, { guardHeld: true });
        return;
      }
      if (literalRoom) {
        setJoinCode(sanitizeRoomCodeInput(clip, true));
        return;
      }
      const digits = normalizeAsciiDigits(clip).replace(/\D/g, "").slice(0, 6);
      if (!digits) {
        pushNote(
          "info",
          isAr
            ? "النص المنسوخ لا يحتوي على كود من 6 أرقام أو رابط دعوة."
            : "Clipboard does not contain a 6-digit code or invite link.",
        );
        return;
      }
      setJoinCode(digits);
      if (digits.length === 6) {
        transferred = true;
        startAutoVerifyOtp(digits, release);
      }
    } catch {
      // Clipboard may be unavailable outside user focus
    } finally {
      if (!transferred) {
        release();
      }
    }
  };

  const handleStartPartyMidMovie = () => {
    roomTransitionGuard.runSync(() => {
      const code = draftMidMovieCode;
      setDraftMidMovieCode(generateRoomCode());
      try {
        const inviteText = formatInviteClipboardText(code, literalRoom, serverEndpoint);
        void navigator.clipboard?.writeText(inviteText).catch(() => undefined);
      } catch {
        // ignore
      }
      useAppStore.getState().setServerPassword("");
      setHostOnlyRoom(hostOnlyMidMovie);
      useAppStore.getState().setCreatingRoom(!literalRoom);
      setRoomCode(code);
      pushNote(
        "success",
        hostOnlyMidMovie
          ? isAr
            ? `بدأت جلسة بتحكم المضيف — تم نسخ رابط الدعوة (${formatRoomCodeDisplay(code)})`
            : `Host-only Watch Party started — invite link copied (${formatRoomCodeDisplay(code)})`
          : isAr
            ? `بدأت جلسة المشاهدة — تم نسخ رابط الدعوة (${formatRoomCodeDisplay(code)})`
            : `Watch Party started — invite link copied (${formatRoomCodeDisplay(code)})`,
      );
    });
  };

  const handleJoinPartyMidMovie = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = sanitizeRoomCodeInput(joinCode, literalRoom);
    if (cleaned.length < (literalRoom ? 1 : 6)) {
      pushNote("info", isAr ? "أدخل رمز غرفة صحيحاً للانضمام." : "Enter a valid room code to join.");
      return;
    }
    await roomTransitionGuard.run(async () => {
      if (!literalRoom) {
        setVerifyingJoin(true);
        try {
          const check = await verifyRoomExistsBeforeJoin(
            cleaned,
            serverEndpoint || DEFAULT_ENDPOINT,
            false,
          );
          if (!check.exists) {
            pushNote("warn", check.errorMessage ?? (isAr ? "الغرفة غير موجودة." : "Room not found."));
            return;
          }
        } finally {
          setVerifyingJoin(false);
        }
      }
      useAppStore.getState().setServerPassword("");
      useAppStore.getState().setCreatingRoom(false);
      setHostOnlyRoom(false);
      setRoomCode(cleaned);
    });
  };

  const handleTogglePeerAdmin = async (peerUsername: string, grant: boolean) => {
    if (busyAdminUser) return;
    setBusyAdminUser(peerUsername);
    try {
      await syncSetRoomAdmin(peerUsername, grant);
      pushNote(
        grant ? "success" : "info",
        grant
          ? isAr
            ? `يمكن لـ ${peerUsername} الآن التحكم في التشغيل.`
            : `${peerUsername} can now control room playback.`
          : isAr
            ? `تمت إزالة صلاحية الإشراف من ${peerUsername}.`
            : `Removed admin control from ${peerUsername}.`,
      );
    } catch (err) {
      pushNote(
        "error",
        formatUserError(err, isAr ? "تعذّر تحديث صلاحية المشرف." : "Could not update admin permission."),
      );
    } finally {
      setBusyAdminUser((prev) => (prev === peerUsername ? null : prev));
    }
  };

  const handleToggleRoomLock = async () => {
    if (busyLock) return;
    const nextLocked = !Boolean(roomControl.locked);
    setBusyLock(true);
    try {
      await syncSetRoomLock(nextLocked);
      useSyncStore.getState().setRoomControl({ ...roomControl, locked: nextLocked });
    } catch (err) {
      pushNote(
        "error",
        formatUserError(err, isAr ? "تعذّر تحديث قفل الغرفة." : "Could not update room lock."),
      );
    } finally {
      setBusyLock(false);
    }
  };

  const handleHostMutePeer = async (peerUsername: string) => {
    try {
      await syncHostMutePeer(peerUsername);
      playSoundCue("micMuted");
      pushNote(
        "info",
        isAr ? `تم كتم ميكروفون ${peerUsername}.` : `Muted ${peerUsername}'s mic.`,
      );
    } catch (err) {
      pushNote(
        "error",
        formatUserError(err, isAr ? "تعذّر كتم المشارك." : "Could not mute participant."),
      );
    }
  };

  const handleKickPeer = async (peerUsername: string) => {
    try {
      await syncKickPeer(peerUsername);
      pushNote(
        "info",
        isAr ? `تم إخراج ${peerUsername} من الغرفة.` : `Removed ${peerUsername} from the room.`,
      );
    } catch (err) {
      pushNote(
        "error",
        formatUserError(err, isAr ? "تعذّر إخراج المشارك." : "Could not remove participant."),
      );
    } finally {
      setConfirmKickUser(null);
    }
  };

  const readyCount = participants.filter((p) => p.isReady).length;
  const allReady = participants.length > 0 && readyCount === participants.length;
  const hasConnectionIssue = status.state === "reconnecting" || status.state === "error";
  const hasTimelineAlignment =
    !isIdentityTransform({
      offsetSecs: timelineOffsetSecs,
      scale: timelineScale,
    }) || timelineSegments.length > 1;
  const scaleCalibrated = Math.abs(timelineScale - 1.0) > 0.001;
  const matchedPreset = findMatchingFpsPreset(timelineScale);
  const directP2pPeers =
    p2pStatus?.peers.filter(
      (p) => p.transport === "directLan" || p.transport === "directWan",
    ) ?? [];
  const hasDirectP2p = directP2pPeers.length > 0;
  const probingAudio = p2pStatus?.peers.some((p) => p.autoAlignState === "probing") ?? false;
  const activeAutoSummary =
    p2pStatus?.peers.find((p) => Boolean(p.summary))?.summary ?? null;
  const p2pLinkLabel = hasDirectP2p
    ? directP2pPeers.some((p) => p.transport === "directLan")
      ? isAr
        ? "شبكة محلية مباشرة"
        : "Direct LAN"
      : isAr
        ? `P2P مباشر${directP2pPeers[0]?.rttMs != null ? ` · ${directP2pPeers[0].rttMs}ms` : ""}`
        : `Direct P2P${directP2pPeers[0]?.rttMs != null ? ` · ${directP2pPeers[0].rttMs}ms` : ""}`
    : p2pStatus?.peers.some((p) => p.transport === "punching")
      ? isAr
        ? "جارٍ ربط P2P…"
        : "Linking P2P…"
      : isAr
        ? "اتصال وسيط"
        : "Relay mode";
  const otherPeers = participants.filter(
    (p) => p.username.trim().toLowerCase() !== effectiveUsername.trim().toLowerCase(),
  );
  const suggestedFpsPeer = otherPeers.find(
    (p) => p.sourceRelation === "fpsMismatch" && typeof p.suggestedFpsScale === "number",
  );
  const hasSourceDifference = otherPeers.some(
    (p) =>
      p.sourceRelation === "differentCut" ||
      p.sourceRelation === "fpsMismatch" ||
      p.sourceRelation === "differentEncode" ||
      p.fileMatch === "durationMismatch" ||
      p.fileMatch === "sameLengthDifferentEncode",
  );
  const showTimingControls = syncConnected && localLoaded && otherPeers.length > 0;
  const timingSummaryText =
    timelineSegments.length > 1
      ? isAr
        ? `تمت مزامنة ${timelineSegments.length} مقاطع`
        : `${timelineSegments.length} cuts synced`
      : hasTimelineAlignment
        ? `${formatSignedOffset(timelineOffsetSecs)}${matchedPreset && matchedPreset.id !== "normal" ? ` · ${matchedPreset.label}` : scaleCalibrated ? ` · ${timelineScale.toFixed(3)}×` : ""}`
        : probingAudio
          ? isAr
            ? "جارٍ مطابقة الصوت…"
            : "Matching audio…"
          : hasSourceDifference
            ? isAr
              ? "اضبط للمصدر"
              : "Adjust for source"
            : "0.0s";
  const hostPeer = useMemo(
    () =>
      roomControl.hostUsername
        ? participants.find(
            (hp) =>
              hp.username.trim().toLowerCase() ===
              roomControl.hostUsername?.trim().toLowerCase(),
          )
        : undefined,
    [participants, roomControl.hostUsername],
  );
  const hostPeerPos = hostPeer && hostPeer.position > 0 ? hostPeer.position : null;
  const roomActiveSpeakers = getActiveVoiceSpeakerNames(effectiveUsername, {
    joined: voiceJoined,
    muted: voiceMuted,
    deafened: voiceDeafened,
    localGateOpen: voiceGateOpen,
    localSpeaking: voiceLocalSpeaking,
    streamStatus: voiceStreamStatus,
    speakingPeers: voiceSpeakingPeers,
    roster: voiceRoster,
    peerOverrides: voicePeerOverrides,
  });
  const roomVoiceCount = countActiveRoomVoicePeers(
    voicePeersInCall,
    participants,
    effectiveUsername,
    voiceJoined,
  );

  const getMemberMeta = (p: (typeof participants)[number]) => {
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
    const canModeratePeer =
      (roomControl.localIsHost || roomControl.localIsAdmin) &&
      !isSelf &&
      !isRowHost &&
      !(roomControl.localIsAdmin && !roomControl.localIsHost && isRowAdmin) &&
      syncConnected;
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
      : p.inVoice
        ? {
            ...(voiceRoster.find((r) => normName(r.username) === peerKey) ?? {
              username: p.username,
              voiceId: 0,
              epoch: 0,
              inVoice: true,
              muted: Boolean(p.voiceMuted),
              deafened: Boolean(p.voiceDeafened),
              transport: "unavailable",
              relayVia: null,
              rttMs: null,
              lossPct: 0,
              jitterMs: 0,
              bitrateKbps: 0,
              qualityBars: 0,
              healthReason: isAr ? "جارٍ توصيل مسار الصوت…" : "Connecting voice audio path…",
              healthFix: null,
            }),
            inVoice: true,
            muted: Boolean(p.voiceMuted),
            deafened: Boolean(p.voiceDeafened),
          }
        : voiceRoster.find((r) => normName(r.username) === peerKey) ?? null;
    const peerInVoice = Boolean(voiceEntry?.inVoice);
    const peerVoiceBlocked =
      peerInVoice &&
      (voiceEntry?.transport === "blocked" || voiceEntry?.transport === "unavailable");
    const peerVoiceUsable = peerInVoice && !peerVoiceBlocked;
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
      !isSelf &&
      (canManageAdmin ||
        canModeratePeer ||
        voiceEnabled ||
        peerInVoice ||
        (canQuickFixFps && Boolean(p.suggestedFpsScale)) ||
        canQuickAlign);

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
      peerSpeaking,
      peerVolOv,
      peerLocallyMuted,
      hasMemberActions,
    };
  };

  const activeMenuParticipant = openMemberUser
    ? participants.find((p) => p.username.trim().toLowerCase() === openMemberUser) ?? null
    : null;
  const activeMenuPayload = usePresencePayload(
    activeMenuParticipant && memberMenuCoords && memberMenuCoords.peerKey === openMemberUser
      ? { participant: activeMenuParticipant, coords: memberMenuCoords }
      : null,
    160,
  );
  const voiceSetupPresence = usePresencePayload(
    voiceSetupOpen && voiceSetupCoords ? voiceSetupCoords : null,
    190,
  );

  useEffect(() => {
    window.dispatchEvent(new Event("ep:glass-layout"));
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new Event("ep:glass-layout"));
    }, 65);
    return () => window.clearTimeout(timer);
  }, [voiceSetupOpen, voiceSetupPresence.mounted]);

  return (
    <div
      dir={dir}
      className="flex flex-col flex-1 min-h-0 gap-2.5"
      onContextMenu={(e) => {
        if (isTextEntryElement(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {/* Unified Minimal Header */}
      <div className="flex items-center justify-between gap-2 shrink-0 px-2 pt-0.5">
        <div className="flex items-center gap-2 min-w-0">
          <WatchPartyIcon bare size={16} className="shrink-0" />
          <span className="text-[13px] font-semibold text-white whitespace-nowrap shrink-0">
            {isAr ? "جلسة مشاهدة" : "Watch Party"}
          </span>
          {roomCode && (
            <GlassHoverTip
              disabled={!syncConnected || !syncHealth}
              label={
                healthCopied
                  ? isAr
                    ? "تم نسخ التشخيص"
                    : "Copied diagnostics"
                  : syncHealth
                    ? isAr
                      ? `RTT ${syncHealth.rttMs !== null ? `${Math.round(syncHealth.rttMs)}ms` : "—"} · انحراف ${syncHealth.driftSecs.toFixed(2)}s`
                      : `RTT ${syncHealth.rttMs !== null ? `${Math.round(syncHealth.rttMs)}ms` : "—"} · Drift ${syncHealth.driftSecs.toFixed(2)}s`
                    : isAr
                      ? "متصل"
                      : "Connected"
              }
              detail={
                healthCopied
                  ? undefined
                  : syncHealth
                    ? isAr
                      ? `تذبذب ${Math.round(syncHealth.jitterMs)}ms · انقر للنسخ`
                      : `Jitter ${Math.round(syncHealth.jitterMs)}ms · Click to copy`
                    : undefined
              }
              accent={syncConnected ? "ok" : "warn"}
            >
              <button
                type="button"
                disabled={!syncConnected || !syncHealth}
                onClick={() => {
                  if (!syncHealth) return;
                  void navigator.clipboard
                    ?.writeText(JSON.stringify(syncHealth, null, 2))
                    .catch(() => undefined);
                  setHealthCopied(true);
                  if (healthCopyTimerRef.current !== null) {
                    window.clearTimeout(healthCopyTimerRef.current);
                  }
                  healthCopyTimerRef.current = window.setTimeout(() => {
                    healthCopyTimerRef.current = null;
                    setHealthCopied(false);
                  }, 1500);
                }}
                className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                  syncConnected && syncHealth ? "cursor-pointer hover:text-white" : "cursor-default"
                } ${
                  status.state === "error"
                    ? "text-bad"
                    : status.state === "reconnecting"
                      ? "text-warn"
                      : syncConnected
                        ? "text-secondary"
                        : "text-muted"
                }`}
              >
                <StatusDot
                  tone={
                    status.state === "error"
                      ? "bad"
                      : syncConnected
                        ? "ok"
                        : "warn"
                  }
                  pulse={!syncConnected}
                />
                {(!syncConnected || healthCopied) && (
                  <span className="min-w-0 truncate whitespace-nowrap">
                    {status.state === "error"
                      ? isAr
                        ? "متوقف"
                        : "Paused"
                      : status.state === "reconnecting"
                        ? isAr
                          ? "إعادة الاتصال"
                          : "Reconnecting"
                        : healthCopied
                          ? isAr
                            ? "تم النسخ"
                            : "Copied"
                          : isAr
                            ? "جارٍ الاتصال…"
                            : "Connecting…"}
                  </span>
                )}
              </button>
            </GlassHoverTip>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {roomCode && (roomControl.localIsHost || roomControl.localIsAdmin || !roomControl.hostControlActive) && (
            <GlassHoverTip
              label={roomControl.locked ? t("room.unlockRoom") : t("room.lockRoom")}
              detail={roomControl.locked ? t("room.unlockDetail") : t("room.lockDetail")}
              accent={roomControl.locked ? "warn" : undefined}
            >
              <button
                type="button"
                disabled={busyLock}
                aria-pressed={Boolean(roomControl.locked)}
                aria-label={roomControl.locked ? t("room.unlockRoom") : t("room.lockRoom")}
                onClick={() => void handleToggleRoomLock()}
                className={`ep-bar-icon-btn h-7 px-2 rounded-full inline-flex items-center gap-1 text-[11.5px] font-medium cursor-pointer disabled:opacity-50 ${
                  roomControl.locked
                    ? "bg-warn/[0.12] text-warn hover:bg-warn/[0.2]"
                    : "text-secondary hover:text-white"
                }`}
              >
                <AppLockIcon size={12} className="shrink-0" />
                <span className="hidden sm:inline">{roomControl.locked ? t("room.locked") : t("room.lock")}</span>
              </button>
            </GlassHoverTip>
          )}
          {roomCode && (
            <GlassHoverTip
              label={isAr ? "مغادرة غرفة المشاهدة" : "Leave Watch Party Room"}
              detail={isAr ? "متابعة المشاهدة بمفردك" : "Keep watching solo"}
              accent="bad"
              disabled={leaveRoomConfirm && voiceJoined}
            >
              <button
                type="button"
                aria-label={isAr ? "مغادرة غرفة المشاهدة" : "Leave Watch Party Room"}
                onClick={() => {
                  if (voiceJoined) {
                    setLeaveRoomConfirm((prev) => !prev);
                  } else {
                    handleLeaveParty();
                  }
                }}
                className="ep-bar-icon-btn h-7 px-2 rounded-full inline-flex items-center gap-1 text-[11.5px] font-medium text-secondary hover:text-bad cursor-pointer whitespace-nowrap"
              >
                <PartyLeaveIcon size={14} className="shrink-0" />
                <span>{isAr ? "مغادرة" : "Leave"}</span>
              </button>
            </GlassHoverTip>
          )}
          {onClose && (
            <GlassHoverTip label={isAr ? "إغلاق" : "Close"} detail="Esc">
              <button
                type="button"
                onClick={onClose}
                aria-label={isAr ? "إغلاق قائمة جلسة المشاهدة" : "Close Watch Party menu"}
                className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer"
              >
                <AppCloseIcon size={14} />
              </button>
            </GlassHoverTip>
          )}
        </div>
      </div>

      {roomCode && (
        <AnimatedCollapse open={leaveRoomConfirm && voiceJoined} innerClassName="pb-2">
          <div className="rounded-xl bg-bad/[0.09] ring-1 ring-inset ring-bad/20 px-3 py-2 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <p className="text-[11px] font-medium text-white/90 leading-snug">
                {isAr
                  ? "هل تريد مغادرة غرفة المشاهدة بالكامل، أم فصل المحادثة الصوتية فقط؟"
                  : "Leave the entire Watch Party room, or just disconnect from voice chat?"}
              </p>
              <button
                type="button"
                aria-label={isAr ? "إلغاء" : "Cancel"}
                onClick={(e) => {
                  e.currentTarget.blur();
                  setLeaveRoomConfirm(false);
                }}
                className="h-5 w-5 rounded-full inline-flex items-center justify-center text-white/70 hover:text-white hover:bg-white/[0.1] shrink-0 cursor-pointer"
              >
                <AppCloseIcon size={11} />
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setLeaveRoomConfirm(false);
                  handleLeaveParty();
                }}
                className="ep-press h-6.5 px-2.5 rounded-full bg-bad/20 hover:bg-bad/30 text-[10.5px] font-semibold text-bad cursor-pointer whitespace-nowrap"
              >
                {isAr ? "مغادرة الغرفة" : "Leave Room"}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setLeaveRoomConfirm(false);
                  void handleToggleVoice(false);
                }}
                className="ep-bar-pill ep-press h-6.5 px-2.5 rounded-full text-[10.5px] font-medium text-white cursor-pointer whitespace-nowrap"
              >
                {isAr ? "مغادرة الصوت فقط" : "Leave Voice Only"}
              </button>
            </div>
          </div>
        </AnimatedCollapse>
      )}

      {!roomCode ? (
        <div className="anim-tab-in flex flex-col gap-3.5 px-1 pb-0.5">
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={handleStartPartyMidMovie}
              className="ep-glass-primary-pill ep-press w-full h-9.5 rounded-full inline-flex items-center justify-center gap-2 text-xs font-medium text-white cursor-pointer"
            >
              <PartyCreateIcon size={15} className="shrink-0" />
              <span>{isAr ? "إنشاء غرفة" : "Create Room"}</span>
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={hostOnlyMidMovie}
              onClick={() => setHostOnlyMidMovie((prev) => !prev)}
              className="ep-menu-row ep-press w-full flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-xl text-start cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <PartyHostIcon size={12} className="shrink-0 text-secondary" />
                <span className="text-[11.5px] text-secondary truncate">
                  {isAr ? "التحكم للمضيف فقط" : "Only host can control"}
                </span>
              </span>
              <GlassSwitchTrack checked={hostOnlyMidMovie} size="sm" />
            </button>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span
                className={`text-[11.5px] font-medium ${
                  verifyingJoin ? "text-ok" : "text-secondary"
                }`}
              >
                {verifyingJoin
                  ? isAr
                    ? "جارٍ الانضمام…"
                    : "Joining…"
                  : literalRoom
                    ? isAr
                      ? "انضم لغرفة Syncplay"
                      : "Join Syncplay room"
                    : isAr
                      ? "انضم بالرمز"
                      : "Join with code"}
              </span>
              {!literalRoom && (
                <div className="flex items-center gap-1 shrink-0">
                  {/^\d{6}$/.test(joinCode) && !verifyingJoin && (
                    <button
                      type="button"
                      onClick={() => handleAutoVerifyOtp(joinCode)}
                      className="ep-glass-primary-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center text-[11px] font-medium text-white cursor-pointer whitespace-nowrap"
                    >
                      <span>{isAr ? "انضمام" : "Join"}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handlePasteMidMovie()}
                    className="ep-bar-icon-btn h-6.5 px-2 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-secondary hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    <PartyPasteIcon size={12} className="shrink-0" />
                    <span>{isAr ? "لصق" : "Paste"}</span>
                  </button>
                </div>
              )}
            </div>

            {literalRoom ? (
              <form onSubmit={handleJoinPartyMidMovie} className="flex items-center gap-2">
                <input
                  id="room-panel-join-name"
                  name="roomPanelJoinName"
                  type="text"
                  value={joinCode}
                  placeholder={isAr ? "اسم الغرفة…" : "Room name…"}
                  aria-label={isAr ? "اسم الغرفة" : "Room Name"}
                  onChange={(e) => setJoinCode(sanitizeRoomCodeInput(e.target.value, true))}
                  className="ep-glass-input flex-1 h-8.5 px-3 rounded-xl text-xs num tracking-wide text-primary placeholder:tracking-normal placeholder:text-muted focus:outline-none min-w-0"
                />
                <Button type="submit" variant="secondary" size="sm">
                  {isAr ? "انضمام" : "Join"}
                </Button>
              </form>
            ) : (
              <OtpCodeInput
                compact
                value={joinCode}
                verifying={verifyingJoin}
                onPasteInviteLink={(rawText) => {
                  const invite = parseInviteLink(rawText);
                  if (!invite) return false;
                  void applyDeepLinkInvite(invite);
                  return true;
                }}
                onChange={setJoinCode}
                onComplete={handleAutoVerifyOtp}
              />
            )}
          </div>
        </div>
      ) : (
        <div className="ep-menu-scroll anim-tab-in flex flex-col flex-1 min-h-0 overflow-y-auto overflow-x-hidden gap-2 -me-2 pe-2 -ms-1 ps-1">
          {hasConnectionIssue && (
            <div className="px-2 py-1 flex items-center justify-between gap-2 text-[11px] text-bad">
              <span className="truncate">
                {endpointSummary.detailText || (isAr ? "انقطع الاتصال" : "Connection interrupted")}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleRetryConnect}
                  className="ep-bar-icon-btn h-6 px-2 rounded-full inline-flex items-center gap-1 font-medium text-white cursor-pointer whitespace-nowrap"
                >
                  <PlayerResyncIcon tone="warn" size={12} />
                  <span>{isAr ? "إعادة" : "Retry"}</span>
                </button>
              </div>
            </div>
          )}

          {/* Direct Click-to-Copy Passcode & Invite Link Row */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => void handleCopyRoom()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                void handleCopyRoom();
              }
            }}
            className="group/share ep-menu-row ep-press has-[button:active]:!scale-100 w-full px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 text-start cursor-pointer"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[11px] text-secondary">
                <span>
                  {literalRoom
                    ? isAr
                      ? "غرفة Syncplay"
                      : "Syncplay Room"
                    : isAr
                      ? "رمز المشاركة"
                      : "Share Code"}
                </span>
                {ctrlLock.hasControllers && (
                  <GlassHoverTip
                    label={
                      ctrlLock.hostControlActive
                        ? ctrlLock.localIsHost
                          ? isAr
                            ? "تحكم المضيف فقط"
                            : "Host-only control"
                          : ctrlLock.localIsAdmin
                            ? isAr
                              ? "تحكم المشرف"
                              : "Admin control"
                            : isAr
                              ? "غرفة بتحكم المضيف"
                              : "Host-only room"
                        : isAr
                          ? "مضيف الغرفة"
                          : "Room Host"
                    }
                    detail={
                      ctrlLock.hostControlActive
                        ? ctrlLock.localIsHost
                          ? isAr
                            ? "عيّن مشرفين من سهم العضو"
                            : "Assign Admins via member arrow"
                          : ctrlLock.localIsAdmin
                            ? isAr
                              ? "يمكنك التحكم في التشغيل"
                              : "You can control playback"
                            : isAr
                              ? `يتحكم بها ${
                                  hideParticipants
                                    ? "المضيف"
                                    : (ctrlLock.hostUsername ?? "المضيف")
                                }${
                                  ctrlLock.adminUsernames.length > 0 ? " والمشرفون" : ""
                                }`
                              : `Controlled by ${
                                  hideParticipants
                                    ? "the host"
                                    : (ctrlLock.hostUsername ?? "the host")
                                }${
                                  ctrlLock.adminUsernames.length > 0 ? " & admins" : ""
                                }`
                        : serverOverrideNotice || (isAr ? "أنشأ هذه الغرفة" : "Created this room")
                    }
                    accent={ctrlLock.localIsAdmin && !ctrlLock.localIsHost ? "admin" : "host"}
                  >
                    <span className="inline-flex items-center gap-1 text-accent-soft font-medium">
                      <span>·</span>
                      <PartyHostIcon size={12} />
                      <span>
                        {ctrlLock.localIsHost
                          ? isAr
                            ? "أنت المضيف"
                            : "You host"
                          : ctrlLock.localIsAdmin
                            ? isAr
                              ? "مشرف"
                              : "Admin"
                            : hideParticipants
                              ? isAr
                                ? "المضيف"
                                : "Host"
                              : ctrlLock.hostUsername ?? ctrlLock.controllers[0]}
                      </span>
                    </span>
                  </GlassHoverTip>
                )}
              </div>
              {currentRoomNickname ? (
                <div className="space-y-0.5 min-w-0">
                  <div
                    dir="auto"
                    className="text-[17px] leading-tight font-semibold text-white truncate"
                    title={currentRoomNickname}
                  >
                    {currentRoomNickname}
                  </div>
                  <div dir="ltr" className="text-[11px] leading-tight tracking-[0.14em] text-muted num truncate">
                    {literalRoom ? roomCode : formatRoomCodeDisplay(roomCode)}
                  </div>
                </div>
              ) : (
                <div dir="ltr" className="text-[19px] leading-tight font-semibold tracking-[0.16em] text-white num truncate">
                  {literalRoom ? roomCode : formatRoomCodeDisplay(roomCode)}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <GlassHoverTip label={isAr ? "نسخ رمز الغرفة" : "Copy room code"}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCopyRoom();
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                  aria-label={isAr ? "نسخ رمز الغرفة" : "Copy room code"}
                  className={`ep-bar-pill ep-press h-7.5 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium shrink-0 cursor-pointer whitespace-nowrap ${
                    copied
                      ? "text-ok"
                      : "text-secondary group-hover/share:text-white hover:text-white"
                  }`}
                >
                  <PartyCopyIcon copied={copied} size={13} />
                  <span>{copied ? (isAr ? "نُسخ" : "Copied") : isAr ? "رمز" : "Code"}</span>
                </button>
              </GlassHoverTip>

              <GlassHoverTip label={isAr ? "نسخ رابط الدعوة" : "Copy invite link"}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCopyLink();
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                  aria-label={isAr ? "نسخ رابط الدعوة" : "Copy invite link"}
                  className={`ep-bar-pill ep-press h-7.5 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium shrink-0 cursor-pointer whitespace-nowrap ${
                    copiedLink ? "text-ok" : "text-secondary hover:text-white"
                  }`}
                >
                  <PartyLinkIcon copied={copiedLink} size={13} />
                  <span>{copiedLink ? (isAr ? "نُسخ" : "Copied") : isAr ? "رابط" : "Link"}</span>
                </button>
              </GlassHoverTip>
            </div>
          </div>

          {mismatch && (
            <div
              role="alert"
              className="ep-glass-warning-inline rounded-[14px] px-2.5 py-2 flex items-start gap-2 text-start"
            >
              <AppAlertIcon variant="warn" size={14} className="text-warn shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11.5px] font-semibold text-white truncate">
                    {mismatch.title}
                  </span>
                  {mismatch.deltaBadge && (
                    <span className="num text-[10px] font-semibold text-warn shrink-0">
                      {mismatch.deltaBadge}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-secondary leading-snug">{mismatch.message}</p>
                {(mismatch.matchedPlaylistItem ||
                  (!mismatch.matchedPlaylistItem && localMatches.length > 0 && onOpenLocalMatch) ||
                  onChooseFile ||
                  (mismatch.kind === "notOpenOnPc" && onChooseFolder)) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {mismatch.matchedPlaylistItem && onSwitchEpisode && (
                      <button
                        type="button"
                        onClick={() => onSwitchEpisode(mismatch.matchedPlaylistItem!.index)}
                        className="ep-warning-action ep-press h-6 px-2.5 rounded-full inline-flex items-center gap-1 text-[10.5px] font-semibold text-white cursor-pointer"
                      >
                        <PlayerPlayIcon size={10} />
                        <span>
                          {isAr
                            ? `فتح ${mismatch.matchedPlaylistItem.label}`
                            : `Open ${mismatch.matchedPlaylistItem.label}`}
                        </span>
                      </button>
                    )}
                    {!mismatch.matchedPlaylistItem && localMatches.length > 0 && onOpenLocalMatch && (
                      <GlassHoverTip
                        label={localMatches[0].fileName}
                        detail={localMatches[0].reason}
                      >
                        <button
                          type="button"
                          onClick={() => onOpenLocalMatch(localMatches[0])}
                          className="ep-warning-action ep-press h-6 px-2.5 rounded-full inline-flex items-center gap-1 text-[10.5px] font-semibold text-white cursor-pointer max-w-[210px]"
                        >
                          <PlayerPlayIcon size={10} className="shrink-0" />
                          <span className="truncate">
                            {isAr
                              ? `فتح ومزامنة: ${localMatches[0].fileName}`
                              : `Open & Sync: ${localMatches[0].fileName}`}
                          </span>
                        </button>
                      </GlassHoverTip>
                    )}
                    {onChooseFile && (
                      <button
                        type="button"
                        onClick={onChooseFile}
                        className={`${
                          mismatch.matchedPlaylistItem || localMatches.length > 0
                            ? "ep-bar-pill text-secondary hover:text-white"
                            : "ep-warning-action ep-press text-white font-semibold"
                        } h-6 px-2.5 rounded-full inline-flex items-center gap-1 text-[10.5px] font-medium cursor-pointer whitespace-nowrap`}
                      >
                        <AppFolderIcon size={11} />
                        <span>
                          {mismatch.kind === "notOpenOnPc"
                            ? isAr
                              ? "فتح فيديو…"
                              : "Open Video…"
                            : isAr
                              ? "تغيير الفيديو…"
                              : "Change Video…"}
                        </span>
                      </button>
                    )}
                    {mismatch.kind === "notOpenOnPc" &&
                      !mismatch.matchedPlaylistItem &&
                      localMatches.length === 0 &&
                      onChooseFolder && (
                        <button
                          type="button"
                          onClick={onChooseFolder}
                          className="ep-bar-pill h-6 px-2.5 rounded-full inline-flex items-center gap-1 text-[10.5px] font-medium text-secondary hover:text-white cursor-pointer whitespace-nowrap"
                        >
                          <AppSeasonFolderIcon size={11} />
                          <span>{isAr ? "مجلد الموسم…" : "Season Folder…"}</span>
                        </button>
                      )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Opt-in Room Voice Bar */}
          {syncConnected && (
            <div className="px-2 py-1 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                {!voiceEnabled ? (
                  <button
                    type="button"
                    onClick={() => openSettings("voice")}
                    className="ep-bar-pill ep-press h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-muted hover:text-white cursor-pointer"
                  >
                    <AppVoiceIcon active={false} size={13} />
                    <span>{isAr ? "الصوت معطّل" : "Voice Disabled"}</span>
                  </button>
                ) : voiceJoined ? (
                  <GlassHoverTip
                    label={
                      voiceDeafened
                        ? isAr
                          ? "صوت مكتوم كلياً"
                          : "Voice deafened"
                        : voiceMuted
                          ? isAr
                            ? "الميكروفون مكتوم"
                            : "Mic muted"
                          : voiceInputMode === "ptt"
                            ? isAr
                              ? `اضغط للتحدث · ${formatVoiceHotkey(voicePttVk, voicePttMod)}`
                              : `PTT · Hold ${formatVoiceHotkey(voicePttVk, voicePttMod)}`
                            : isAr
                              ? "الصوت متصل"
                              : "Voice connected"
                    }
                    detail={
                      roomVoiceCount > 1
                        ? isAr
                          ? `${roomVoiceCount} في المحادثة الصوتية · يُنصح بسماعة رأس أو PTT`
                          : `${roomVoiceCount} in voice · Headphones or PTT recommended`
                        : isAr
                          ? "يُنصح بسماعة رأس أو PTT"
                          : "Headphones or PTT recommended"
                    }
                    accent={
                      roomActiveSpeakers.length > 0
                        ? "speaking"
                        : voiceDeafened
                          ? "bad"
                          : "ok"
                    }
                    className="inline-flex items-center min-w-0"
                  >
                    <div className="flex items-center gap-2 min-w-0 cursor-default">
                      <AppVoiceIcon
                        active
                        connected={!voiceDeafened}
                        deafened={voiceDeafened}
                        size={14}
                        className="shrink-0"
                      />
                      <span
                        className={`text-[11.5px] font-medium truncate ${
                          roomActiveSpeakers.length > 0
                            ? "text-white"
                            : voiceDeafened
                              ? "text-bad/90"
                              : voiceMuted
                                ? "text-secondary"
                                : "text-white/90"
                        }`}
                      >
                        {voiceJoining
                          ? isAr
                            ? "جارٍ تشغيل الصوت…"
                            : "Starting Voice…"
                          : roomActiveSpeakers.length > 0
                            ? hideParticipants
                              ? roomActiveSpeakers.length === 1
                                ? isAr
                                  ? "مشارك يتحدث"
                                  : "1 speaking"
                                : isAr
                                  ? `${roomActiveSpeakers.length} يتحدثون`
                                  : `${roomActiveSpeakers.length} speaking`
                              : roomActiveSpeakers.length === 1
                                ? isAr
                                  ? `${roomActiveSpeakers[0]} يتحدث`
                                  : `${roomActiveSpeakers[0]} speaking`
                                : roomActiveSpeakers.length === 2
                                  ? isAr
                                    ? `${roomActiveSpeakers[0]} و${roomActiveSpeakers[1]} يتحدثان`
                                    : `${roomActiveSpeakers[0]}, ${roomActiveSpeakers[1]} speaking`
                                  : isAr
                                    ? `${roomActiveSpeakers[0]} و${roomActiveSpeakers[1]} +${roomActiveSpeakers.length - 2} يتحدثون`
                                    : `${roomActiveSpeakers[0]}, ${roomActiveSpeakers[1]} +${roomActiveSpeakers.length - 2} speaking`
                            : voiceDeafened
                              ? isAr
                                ? "صامت"
                                : "Deafened"
                              : voiceMuted
                                ? isAr
                                  ? "كتم"
                                  : "Mic muted"
                                : voiceInputMode === "ptt"
                                  ? isAr
                                    ? `اضغط للتحدث · \u2066${formatVoiceHotkey(voicePttVk, voicePttMod)}\u2069`
                                    : `PTT · ${formatVoiceHotkey(voicePttVk, voicePttMod)}`
                                  : roomVoiceCount > 1
                                    ? isAr
                                      ? `الصوت · ${roomVoiceCount}`
                                      : `Voice · ${roomVoiceCount}`
                                    : isAr
                                      ? "الصوت متصل"
                                      : "Voice connected"}
                      </span>
                    </div>
                  </GlassHoverTip>
                ) : (
                  <GlassHoverTip
                    label={isAr ? "انضمام للصوت" : "Join voice"}
                    detail={isAr ? "تحدث مع الحاضرين في الغرفة" : "Talk with peers in this room"}
                    className="inline-flex items-center min-w-0"
                  >
                    <button
                      type="button"
                      disabled={voiceJoining}
                      onClick={() => void handleToggleVoice(false)}
                      className="ep-glass-primary-pill ep-press h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-60 whitespace-nowrap"
                    >
                      <AppVoiceIcon active={false} size={13} />
                      <span>
                        {voiceJoining
                          ? isAr
                            ? "جارٍ التشغيل…"
                            : "Starting Voice…"
                          : roomVoiceCount > 0
                            ? isAr
                              ? `انضمام (${roomVoiceCount})`
                              : `Join Voice (${roomVoiceCount})`
                            : isAr
                              ? "انضمام للصوت"
                              : "Join Voice"}
                      </span>
                    </button>
                  </GlassHoverTip>
                )}

                {voiceEnabled && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {!voiceJoined && (
                      <GlassHoverTip
                        label={isAr ? "استماع فقط" : "Listen Only"}
                        detail={
                          isAr
                            ? "الانضمام مكتوماً دون تشغيل الميكروفون"
                            : "Join muted without capturing mic"
                        }
                      >
                        <button
                          type="button"
                          disabled={voiceJoining}
                          onClick={() => void handleToggleVoice(true)}
                          aria-label={isAr ? "استماع فقط" : "Listen Only"}
                          className="ep-bar-pill ep-press h-7 w-7 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer disabled:opacity-60"
                        >
                          <AppHeadphonesIcon size={14} />
                        </button>
                      </GlassHoverTip>
                    )}

                    {voiceControlsPresence.mounted && (
                      <div
                        className={`inline-flex items-center gap-1.5 ${
                          voiceControlsPresence.exiting
                            ? "anim-pop-out pointer-events-none"
                            : "anim-pop-in"
                        }`}
                      >
                        <VoiceMicDeafenPills
                          muted={voiceMuted}
                          deafened={voiceDeafened}
                          speaking={localSpeaking}
                          captureHealthy={voiceCaptureHealthy}
                        />
                      </div>
                    )}

                    <GlassHoverTip
                      label={isAr ? "الصوت والأجهزة" : "Audio & Devices"}
                      detail={
                        !voiceCaptureHealthy ||
                        voiceBtHfpDropped ||
                        voiceSpeakerLeak
                          ? isAr
                            ? "تنبيه صوتي — افحص الأجهزة أو حالة الصوت"
                            : "Voice alert — inspect audio or Voice Health"
                          : isAr
                            ? "الميكروفون والسماعة والوضع وخفض الصوت"
                            : "Mic, output, mode & ducking"
                      }
                      accent={
                        !voiceCaptureHealthy || voiceBtHfpDropped || voiceSpeakerLeak
                          ? "warn"
                          : "default"
                      }
                      disabled={voiceSetupOpen}
                    >
                      <button
                        ref={voiceSetupBtnRef}
                        type="button"
                        aria-label={isAr ? "إعداد سريع للصوت والأجهزة" : "Voice & Audio Quick Setup"}
                        aria-expanded={voiceSetupOpen}
                        data-tone={
                          !voiceCaptureHealthy || voiceBtHfpDropped || voiceSpeakerLeak
                            ? "warn"
                            : undefined
                        }
                        onClick={() => {
                          setOpenMemberUser(null);
                          setVoiceSetupOpen((o) => !o);
                        }}
                        className={`ep-bar-pill ep-press h-7 w-7 rounded-full flex items-center justify-center cursor-pointer ${
                          voiceSetupOpen
                            ? "bg-white/15 text-white border-white/30"
                            : "text-secondary hover:text-white"
                        }`}
                      >
                        <AppVoiceTuneIcon active={voiceSetupOpen} size={14} />
                      </button>
                    </GlassHoverTip>

                    {voiceControlsPresence.mounted && (
                      <div
                        className={`inline-flex items-center ${
                          voiceControlsPresence.exiting
                            ? "anim-pop-out pointer-events-none"
                            : "anim-pop-in"
                        }`}
                      >
                        <GlassHoverTip
                          label={isAr ? "مغادرة الصوت" : "Leave Voice"}
                          detail={isAr ? "فصل المحادثة الصوتية" : "Disconnect voice chat"}
                          accent="bad"
                        >
                          <button
                            type="button"
                            disabled={voiceJoining}
                            aria-label={isAr ? "مغادرة الصوت" : "Leave Voice"}
                            data-tone="leave"
                            onClick={() => void handleToggleVoice(false)}
                            className="ep-bar-pill ep-press h-7 w-7 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-60"
                          >
                            <PartyLeaveIcon size={13} />
                          </button>
                        </GlassHoverTip>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <AnimatedCollapse open={btPreJoinConfirm && !voiceJoined} innerClassName="pt-1">
                <div
                  role="alert"
                  className="ep-glass-warning-inline rounded-[12px] px-2.5 py-2 space-y-1.5 text-[11px]"
                >
                  <div className="flex items-start gap-2">
                    <AppAlertIcon variant="warn" size={14} className="text-warn shrink-0 mt-0.5" />
                    <p className="text-secondary leading-snug">
                      {isAr
                        ? "ميكروفون البلوتوث نشط. وضع الاتصال الحر في ويندوز يخفض جودة صوت الفيلم؛ استخدم ميكروفوناً سلكياً أو استماع فقط لصوت كامل."
                        : "Bluetooth mic is active. Windows hands-free mode lowers movie audio quality; use a wired mic or Listen Only for full stereo."}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleToggleVoice(false, true)}
                      className="ep-warning-action ep-press h-6 px-2.5 rounded-full text-[10.5px] font-semibold text-white cursor-pointer whitespace-nowrap"
                    >
                      {isAr ? "انضمام على أي حال" : "Join Anyway"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleVoice(true, true)}
                      className="ep-bar-pill ep-press h-6 px-2.5 rounded-full text-[10.5px] font-medium text-secondary hover:text-white cursor-pointer whitespace-nowrap"
                    >
                      {isAr ? "استماع فقط" : "Listen Only"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setBtPreJoinConfirm(false)}
                      className="h-6 px-2 text-[10.5px] text-muted hover:text-white cursor-pointer whitespace-nowrap"
                    >
                      {isAr ? "إلغاء" : "Cancel"}
                    </button>
                  </div>
                </div>
              </AnimatedCollapse>

              <AnimatedCollapse
                open={
                  voiceJoined &&
                  (voiceStreamStatus === "micBusy" ||
                    voiceStreamStatus === "reconnecting" ||
                    voiceStreamStatus === "permissionDenied" ||
                    Boolean(voiceStreamError) ||
                    voiceBtHfpDropped ||
                    voiceSpeakerLeak ||
                    voiceLowBandwidth ||
                    relayedVoicePeers.length > 0)
                }
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-secondary px-0.5 pt-0.5">
                  {voiceStreamStatus === "micBusy" && (
                    <span className="text-bad font-medium">
                      {isAr
                        ? "الميكروفون مستخدم حصرياً بواسطة تطبيق آخر"
                        : "Mic in exclusive use by another app"}
                    </span>
                  )}
                  {voiceStreamStatus === "reconnecting" && (
                    <span className="text-warn font-medium">
                      {isAr ? "جارٍ إعادة توصيل جهاز الصوت…" : "Reconnecting audio device…"}
                    </span>
                  )}
                  {voiceStreamStatus === "permissionDenied" && (
                    <span className="text-bad font-medium">
                      {isAr ? "تم رفض إذن الميكروفون" : "Microphone permission denied"}
                    </span>
                  )}
                  {voiceStreamError &&
                    voiceStreamStatus !== "micBusy" &&
                    voiceStreamStatus !== "reconnecting" &&
                    voiceStreamStatus !== "permissionDenied" && (
                      <span className="text-warn">{voiceStreamError}</span>
                    )}
                  {voiceBtHfpDropped && (
                    <span className="text-warn font-medium">
                      {isAr
                        ? "انقطع ميكروفون البلوتوث — بدّل الميكروفون أو اختر استماع فقط"
                        : "Bluetooth mic dropped — switch mic or Listen Only"}
                    </span>
                  )}
                  {voiceSpeakerLeak && (
                    <span className="text-warn font-medium">
                      {isAr
                        ? "حماية الصدى نشطة (يُنصح بسماعة رأس)"
                        : "Speaker echo guard active (headphones recommended)"}
                    </span>
                  )}
                  {voiceLowBandwidth && (
                    <span className="text-warn">
                      {isAr
                        ? "سرعة الرفع منخفضة — تم تكييف جودة الصوت"
                        : "Low upload bandwidth — audio quality adapted"}
                    </span>
                  )}
                  {relayedVoicePeers.length > 0 && (
                    <GlassHoverTip
                      label={isAr ? "صوت عبر وسيط" : "Relayed Voice"}
                      detail={
                        isAr
                          ? "ترحيل مشفّر عبر مشارك واحد"
                          : "1-hop encrypted relay via peer"
                      }
                      accent="admin"
                    >
                      <span className="text-accent-soft cursor-default">
                        {(() => {
                          const relayName = maskPeerDisplayName(
                            relayedVoicePeers[0].relayVia ?? "",
                            hideParticipants,
                            isAr,
                            effectiveUsername,
                          );
                          return isAr
                            ? `عبر وسيط: ${relayName}`
                            : `Relayed via ${relayName}`;
                        })()}
                      </span>
                    </GlassHoverTip>
                  )}
                </div>
              </AnimatedCollapse>
            </div>
          )}

          {/* Viewers Header */}
          <div className="px-2 pt-1 flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5 font-medium text-secondary">
              <PartyViewersIcon size={14} className="shrink-0" />
              <span>{isAr ? "يشاهدون الآن" : "Watching"}</span>
              <span className="num text-muted">{participants.length}</span>
              {sessionStartedAt !== null && (
                <GlassHoverTip
                  label={isAr ? "مدة الجلسة" : "Session time"}
                  detail={
                    isAr
                      ? `الغرفة نشطة منذ ${formatRoomDuration(sessionStartedAt, roomClockMs)}`
                      : `Room active for ${formatRoomDuration(sessionStartedAt, roomClockMs)}`
                  }
                  accent="ok"
                  className="inline-flex items-center shrink-0"
                >
                  <span className="text-[11px] font-medium text-emerald-400/90 num tabular-nums leading-none cursor-default">
                    · {formatRoomDuration(sessionStartedAt, roomClockMs)}
                  </span>
                </GlassHoverTip>
              )}
            </div>
            {!hideParticipants && participants.length > 0 && (
              <span className={`font-medium num whitespace-nowrap ${allReady ? "text-ok" : "text-warn"}`}>
                {allReady
                  ? isAr
                    ? "الجميع جاهز"
                    : "All ready"
                  : isAr
                    ? `${readyCount}/${participants.length} جاهز`
                    : `${readyCount}/${participants.length} ready`}
              </span>
            )}
          </div>

          {hideParticipants ? (
            <button
              type="button"
              onClick={() => setHideParticipants(false)}
              className="ep-menu-row ep-press w-full px-2 py-1.5 flex items-center justify-between gap-2 text-start text-xs text-secondary hover:text-white cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <PlayerEyeIcon hidden size={14} />
                <span>{isAr ? "صور المشاركين مخفية" : "Profile icons hidden"}</span>
              </span>
              <span className="text-[11px] font-medium text-accent-soft">
                {isAr ? "إظهار" : "Show"}
              </span>
            </button>
          ) : participants.length === 0 ? (
            <div className="px-2 py-2 text-xs text-muted">
              {status.state === "error"
                ? isAr
                  ? "غير متصل — قائمة الحضور غير متاحة"
                  : "Disconnected — roster unavailable"
                : syncConnected
                  ? isAr
                    ? "جارٍ مزامنة قائمة المشاركين…"
                    : "Syncing participant list…"
                  : isAr
                    ? "جارٍ الاتصال بالغرفة…"
                    : "Connecting to room…"}
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {status.state === "reconnecting" && (
                <div className="px-2 py-1 text-[11px] text-amber-300/90">
                  {isAr
                    ? "إعادة الاتصال — قد تكون القائمة غير محدّثة"
                    : "Reconnecting — member list may be outdated"}
                </div>
              )}
              {participants.map((p) => {
                const {
                  peerKey,
                  isSelf,
                  isRowHost,
                  isRowAdmin,
                  voiceEntry,
                  peerInVoice,
                  peerSpeaking,
                  peerLocallyMuted,
                  hasMemberActions,
                } = getMemberMeta(p);
                const localHasFile =
                  localLoaded && !playerError && Boolean(selectedFileName?.trim());
                const badge = formatParticipantMatchBadge(p, {
                  localHasFile,
                  isSelf,
                  aligned: hasTimelineAlignment,
                  scaleCalibrated,
                });
                const readablePeer = formatReadableMediaName(p.fileName);
                const cleanMediaTitle = p.fileName
                  ? readablePeer.isPrivate
                    ? isAr
                      ? "عنوان خاص"
                      : "Private title"
                    : formatDisplayMediaTitle(p.fileName).title || readablePeer.label
                  : null;
                const peerVoiceBlocked =
                  peerInVoice &&
                  (voiceEntry?.transport === "blocked" ||
                    (voiceEntry?.transport === "unavailable" &&
                      confirmedUnavailablePeers.has(peerKey)));
                const baseTransport =
                  voiceEntry?.transport === "relayed" && voiceEntry.relayVia
                    ? isAr
                      ? `عبر وسيط: ${voiceEntry.relayVia}`
                      : `Relayed via ${voiceEntry.relayVia}`
                    : voiceTransportLabel(voiceEntry?.transport);
                const voiceHealthSuffix = voiceEntry?.healthReason
                  ? ` · ${voiceEntry.healthReason}${voiceEntry.healthFix ? ` (${voiceEntry.healthFix})` : ""}`
                  : voiceEntry?.bitrateKbps
                    ? ` · ${Math.round(voiceEntry.bitrateKbps)} kbps`
                    : "";
                const voiceTransportDetail = isSelf
                  ? voiceCaptureHealthy
                    ? voiceMuted
                      ? isAr
                        ? "الميكروفون مكتوم"
                        : "Mic muted"
                      : isAr
                        ? "الميكروفون جاهز"
                        : "Mic ready"
                    : voiceStreamStatus === "micBusy"
                      ? isAr
                        ? "الميكروفون مشغول بتطبيق آخر"
                        : "Mic busy in another app"
                      : voiceStreamStatus === "permissionDenied"
                        ? isAr
                          ? "تم رفض إذن الميكروفون"
                          : "Microphone access denied"
                        : isAr
                          ? "إعادة توصيل الصوت…"
                          : "Reconnecting audio…"
                  : `${baseTransport}${voiceHealthSuffix}`;
                const voiceTipLabel = voiceEntry?.deafened
                  ? isAr
                    ? "صامت"
                    : "Deafened"
                  : peerLocallyMuted
                    ? isAr
                      ? "مكتوم من عندك"
                      : "Muted by you"
                    : voiceEntry?.muted
                      ? isAr
                        ? "الميكروفون مكتوم"
                        : "Mic muted"
                      : peerSpeaking && !peerLocallyMuted
                        ? isAr
                          ? "يتحدث"
                          : "Speaking"
                        : isAr
                          ? "في الصوت"
                          : "In voice";
                const voiceTipAccent: "speaking" | "bad" | "warn" | "ok" = voiceEntry?.deafened ||
                  voiceEntry?.muted ||
                  peerLocallyMuted
                  ? "bad"
                  : peerVoiceBlocked || (isSelf && !voiceCaptureHealthy)
                    ? "warn"
                    : peerSpeaking
                      ? "speaking"
                      : "ok";
                const isMenuOpen = memberMenuCoords?.peerKey === peerKey && openMemberUser === peerKey;

                return (
                  <div
                    key={p.username}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!hasMemberActions) return;
                      toggleMemberMenu(peerKey);
                    }}
                    className="px-2 py-1.5 rounded-xl flex items-start gap-2.5 min-w-0 hover:bg-white/[0.045] transition-colors"
                  >
                    <PresenceAvatar
                      avatarId={resolvePeerAvatarId(p.username, effectiveUsername, avatarId, peerAvatars)}
                      size={26}
                      speaking={peerSpeaking && !peerLocallyMuted}
                      status={badge.isMismatch ? "mismatch" : "none"}
                      connectionTone={
                        !peerVoiceBlocked
                          ? "none"
                          : voiceEntry?.transport === "unavailable"
                            ? ("reconnecting" as PresenceConnectionTone)
                            : ("blocked" as PresenceConnectionTone)
                      }
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="inline-flex items-center gap-[3px] min-w-0">
                            <span className="text-[12.5px] font-medium text-white truncate">
                              {p.username}
                            </span>
                            <VerifiedBadge username={p.username} size="xs" />
                          </span>
                          {isSelf && (
                            <span className="text-[11px] text-muted shrink-0">
                              {isAr ? "أنت" : "you"}
                            </span>
                          )}
                          {isRowHost && (
                            <GlassHoverTip
                              label={isAr ? "مضيف الغرفة" : "Room Host"}
                              detail={
                                isAr ? "يتحكم بالغرفة والتشغيل" : "Controls room & playback"
                              }
                              accent="host"
                            >
                              <span
                                aria-label={isAr ? "مضيف الغرفة" : "Room Host"}
                                className="inline-flex items-center justify-center shrink-0 cursor-default"
                              >
                                <PartyHostIcon size={14} />
                              </span>
                            </GlassHoverTip>
                          )}
                          {!isRowHost && isRowAdmin && (
                            <GlassHoverTip
                              label={isAr ? "مشرف الغرفة" : "Room Admin"}
                              detail={isAr ? "يمكنه التحكم في التشغيل" : "Can control playback"}
                              accent="admin"
                            >
                              <span
                                aria-label={isAr ? "مشرف الغرفة" : "Room Admin"}
                                className="inline-flex items-center justify-center shrink-0 cursor-default"
                              >
                                <PartyAdminIcon size={13} />
                              </span>
                            </GlassHoverTip>
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {peerInVoice && (
                            <GlassHoverTip
                              label={voiceTipLabel}
                              detail={voiceTransportDetail}
                              accent={voiceTipAccent}
                              disabled={isMenuOpen}
                            >
                              <button
                                type="button"
                                disabled={isSelf}
                                aria-label={`${p.username} ${voiceTipLabel}`}
                                onClick={() => toggleMemberMenu(peerKey)}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium transition-colors ${
                                  isSelf ? "cursor-default" : "cursor-pointer hover:bg-white/10"
                                } ${
                                  peerVoiceBlocked
                                    ? "text-warn bg-warn/10"
                                    : voiceEntry?.deafened || voiceEntry?.muted || peerLocallyMuted
                                      ? "text-bad bg-bad/10"
                                      : peerSpeaking
                                        ? "text-white"
                                        : "text-secondary"
                                }`}
                              >
                                {voiceEntry?.deafened ? (
                                  <AppHeadphonesIcon deafened size={12} />
                                ) : (
                                  <AppMicIcon
                                    muted={Boolean(voiceEntry?.muted || peerLocallyMuted)}
                                    speaking={peerSpeaking && !peerLocallyMuted}
                                    size={12}
                                  />
                                )}
                                {!isSelf && voiceEntry?.transport === "relayed" && (
                                  <span>{isAr ? "وسيط" : "Relay"}</span>
                                )}
                                {!isSelf && !peerVoiceBlocked && (
                                  <AppSignalBarsIcon
                                    bars={voiceEntry?.qualityBars}
                                    speaking={peerSpeaking && !peerLocallyMuted}
                                    size={11}
                                    className="shrink-0"
                                  />
                                )}
                              </button>
                            </GlassHoverTip>
                          )}
                          <ParticipantDriftBadge participant={p} hostPeerPos={hostPeerPos} />
                          {!isSelf && (p.buffering || (typeof p.lagSecs === "number" && Math.abs(p.lagSecs) >= 1.5)) && (
                            <GlassHoverTip
                              label={
                                p.buffering
                                  ? isAr
                                    ? `${p.username} يقوم بالتحميل`
                                    : `${p.username} is buffering`
                                  : isAr
                                    ? `متأخر بمقدار ${Math.abs(p.lagSecs ?? 0).toFixed(1)}ث`
                                    : `Behind by ${Math.abs(p.lagSecs ?? 0).toFixed(1)}s`
                              }
                              accent="warn"
                            >
                              <span className="text-warn text-[10px] font-medium num shrink-0 whitespace-nowrap cursor-default">
                                {p.buffering
                                  ? isAr
                                    ? "تحميل"
                                    : "Buffering"
                                  : `${(p.lagSecs ?? 0) > 0 ? "-" : "+"}${Math.abs(p.lagSecs ?? 0).toFixed(1)}s`}
                              </span>
                            </GlassHoverTip>
                          )}
                          <GlassHoverTip
                            label={
                              p.isReady
                                ? isAr
                                  ? "جاهز"
                                  : "Ready"
                                : isAr
                                  ? "غير جاهز"
                                  : "Not ready"
                            }
                            detail={
                              p.isReady
                                ? isAr
                                  ? "جاهز للمشاهدة"
                                  : "Ready to watch"
                                : isAr
                                  ? "بانتظار الفيديو"
                                  : "Waiting for video"
                            }
                            accent={p.isReady ? "ok" : "warn"}
                          >
                            <span
                              aria-label={
                                p.isReady
                                  ? isAr
                                    ? "جاهز"
                                    : "Ready"
                                  : isAr
                                    ? "غير جاهز"
                                    : "Not ready"
                              }
                              className="inline-flex items-center shrink-0 cursor-default"
                            >
                              <PlayerReadyIcon ready={p.isReady} size={14} />
                            </span>
                          </GlassHoverTip>
                          {hasMemberActions ? (
                            <GlassHoverTip
                              label={isAr ? "إجراءات العضو" : "Member actions"}
                              detail={isAr ? "الصوت والدور" : "Voice & role"}
                              disabled={isMenuOpen}
                            >
                              <button
                                ref={(el) => {
                                  memberAnchorRefs.current[peerKey] = el;
                                }}
                                type="button"
                                aria-label={
                                  isAr ? `إجراءات ${p.username}` : `Actions for ${p.username}`
                                }
                                aria-expanded={isMenuOpen}
                                aria-haspopup="menu"
                                onClick={() => toggleMemberMenu(peerKey)}
                                className={`ep-press h-5.5 w-5.5 rounded-full flex items-center justify-center cursor-pointer ${
                                  isMenuOpen
                                    ? "text-white bg-white/15"
                                    : "text-secondary hover:text-white hover:bg-white/[0.08]"
                                }`}
                              >
                                <AppMemberMenuArrowIcon open={isMenuOpen} size={14} />
                              </button>
                            </GlassHoverTip>
                          ) : (
                            <span aria-hidden="true" className="w-5.5 shrink-0" />
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] min-w-0">
                        <span className={`font-medium shrink-0 ${badge.className}`}>
                          {badge.text}
                        </span>
                        {cleanMediaTitle && (
                          <>
                            <span className="text-muted/50 shrink-0">·</span>
                            <span className="text-muted truncate" title={p.fileName ?? undefined}>
                              {cleanMediaTitle}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {participants.length === 1 && (
                <div className="px-2 pt-1 pb-0.5 text-[11px] text-muted">
                  {isAr
                    ? "بانتظار الأصدقاء — شارك الرمز أعلاه للمشاهدة معاً"
                    : "Waiting for friends — share the code above to watch together"}
                </div>
              )}
            </div>
          )}

          {showTimingControls &&
            (hasSourceDifference || hasTimelineAlignment || alignMode || probingAudio || timingOpen ? (
              <div className="flex flex-col pt-1">
                <button
                  type="button"
                  aria-expanded={timingOpen || alignMode}
                  onClick={() => setTimingOpen((o) => !o)}
                  className="ep-menu-row ep-press w-full px-2 py-1.5 flex items-center justify-between gap-2 text-start cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <AppSlidersIcon size={13} className="text-accent-soft shrink-0" />
                    <span className="text-[11.5px] font-medium text-secondary truncate">
                      {isAr ? "توقيت المصدر" : "Source Timing"}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    <span
                      className={`text-[11px] font-medium num ${
                        hasTimelineAlignment
                          ? "text-ok"
                          : hasSourceDifference
                            ? "text-warn"
                            : "text-muted"
                      }`}
                    >
                      {timingSummaryText}
                    </span>
                    <AppChevronIcon
                      direction={isAr ? "left" : "right"}
                      size={12}
                      className={`text-muted transition-transform duration-200 ${
                        timingOpen || alignMode ? (isAr ? "-rotate-90" : "rotate-90") : ""
                      }`}
                    />
                  </span>
                </button>

                <AnimatedCollapse open={timingOpen || alignMode}>
                  <div className="pt-1.5 px-0.5">
                    <div className="ep-glass-well rounded-2xl p-2 space-y-2">
                    <div className="flex items-center justify-between gap-2 px-1 text-[10.5px]">
                      <span className="inline-flex items-center gap-1.5 text-muted">
                        <StatusDot
                          tone={hasDirectP2p ? "ok" : probingAudio ? "warn" : "muted"}
                          pulse={probingAudio}
                        />
                        <span className={hasDirectP2p ? "text-secondary font-medium" : "text-muted"}>
                          {p2pLinkLabel}
                        </span>
                      </span>
                      {hasDirectP2p && !alignMode && (
                        <button
                          type="button"
                          onClick={() => void runP2pAutoAlign(true)}
                          disabled={probingAudio}
                          className="ep-bar-pill ep-press h-5.5 px-2 rounded-full inline-flex items-center gap-1 text-[10px] font-medium text-accent-soft hover:text-white disabled:opacity-50 cursor-pointer"
                        >
                          <PartyAlignSceneIcon size={10} />
                          <span>
                            {probingAudio
                              ? isAr
                                ? "جارٍ المطابقة…"
                                : "Matching…"
                              : hasTimelineAlignment
                                ? isAr
                                  ? "إعادة المحاذاة"
                                  : "Re-align Audio"
                                : isAr
                                  ? "محاذاة تلقائية"
                                  : "Auto-Align Audio"}
                          </span>
                        </button>
                      )}
                    </div>

                    {activeAutoSummary && (
                      <div className="px-2 py-1 rounded-lg bg-white/[0.05] border border-white/[0.07] text-[10.5px] text-secondary truncate">
                        {activeAutoSummary}
                      </div>
                    )}

                    {suggestedFpsPeer && !scaleCalibrated && suggestedFpsPeer.suggestedFpsScale && (
                      <button
                        type="button"
                        onClick={() =>
                          void applyTimelineTransform(
                            {
                              offsetSecs: timelineOffsetSecs,
                              scale: suggestedFpsPeer.suggestedFpsScale!,
                            },
                            isAr
                              ? `تمت مطابقة FPS (${suggestedFpsPeer.suggestedFpsLabel ?? "معاير"})`
                              : `FPS matched (${suggestedFpsPeer.suggestedFpsLabel ?? "calibrated"})`,
                          )
                        }
                        className="ep-glass-primary-pill ep-press w-full h-7.5 rounded-xl px-2.5 flex items-center justify-between gap-2 text-[11px] font-medium text-white cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <PartyFpsMatchIcon size={12} />
                          <span>
                            {isAr
                              ? `مطابقة ${suggestedFpsPeer.suggestedFpsLabel}`
                              : `Match ${suggestedFpsPeer.suggestedFpsLabel}`}
                          </span>
                        </span>
                        <span className="text-[10px] text-white/75 whitespace-nowrap">
                          {isAr ? "ضبط سريع" : "1-click fix"}
                        </span>
                      </button>
                    )}

                    {alignMode ? (
                      <RoomAlignReadout timelineScale={timelineScale} />
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void setSceneAlignMode(true)}
                          className="ep-bar-icon-btn ep-press flex-1 h-7.5 px-2.5 rounded-xl inline-flex items-center justify-center gap-1.5 text-[11px] font-medium text-primary hover:text-white cursor-pointer"
                        >
                          <PartyAlignSceneIcon size={12} />
                          <span>
                            {isAr ? "محاذاة لمشهد الصديق…" : "Align to Friend’s Scene…"}
                          </span>
                        </button>
                        {hasTimelineAlignment && (
                          <GlassHoverTip
                            label={isAr ? "إعادة ضبط التوقيت" : "Reset timing"}
                            detail={isAr ? "مسح الإزاحة والسرعة" : "Clear offset & speed"}
                          >
                            <button
                              type="button"
                              onClick={() => void resetTimelineAlignment()}
                              className="ep-bar-icon-btn ep-press h-7.5 px-2 rounded-xl inline-flex items-center gap-1 text-[11px] text-muted hover:text-white cursor-pointer whitespace-nowrap"
                            >
                              <AppResetIcon size={12} />
                              <span>{isAr ? "ضبط" : "Reset"}</span>
                            </button>
                          </GlassHoverTip>
                        )}
                      </div>
                    )}

                    {alignAnchor1 && !alignMode && (
                      <SecondAnchorButton anchorRoomSecs={alignAnchor1.roomSecs} />
                    )}

                    <div className="space-y-1">
                      <div className="flex items-center justify-between px-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
                        <span>{isAr ? "تقديم/تأخير سريع" : "Quick Nudge"}</span>
                        <span dir="ltr" className="normal-case font-medium num text-secondary">
                          {formatSignedOffset(timelineOffsetSecs)}
                        </span>
                      </div>
                      <div dir="ltr" className="ep-glass-tray p-0.5 rounded-xl grid grid-cols-6 gap-0.5 text-[10.5px]">
                        {[-5, -0.5, -0.1, 0.1, 0.5, 5].map((delta) => (
                          <button
                            key={delta}
                            type="button"
                            onClick={() => void nudgeTimelineOffset(delta)}
                            className="ep-press ep-tray-option h-6.5 rounded-[9px] num text-secondary hover:text-white cursor-pointer"
                          >
                            {delta > 0 ? `+${delta}s` : `${delta}s`}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="px-0.5 text-[10px] font-semibold uppercase tracking-wider text-white/70">
                        {isAr ? "نسبة FPS" : "Framerate Ratio"}
                      </div>
                      <SegmentedTabs
                        ariaLabel={isAr ? "نسبة معدل الإطارات" : "Framerate ratio"}
                        size="sm"
                        fullWidth
                        value={
                          FPS_PRESETS.find((p) => Math.abs(timelineScale - p.scale) <= 0.0002)?.id ??
                          null
                        }
                        items={FPS_PRESETS.map((preset) => ({
                          value: preset.id,
                          label: preset.label,
                          title: preset.shortLabel,
                        }))}
                        onChange={(presetId) => {
                          const preset = FPS_PRESETS.find((p) => p.id === presetId);
                          if (!preset) return;
                          void applyTimelineTransform(
                            { offsetSecs: timelineOffsetSecs, scale: preset.scale },
                            preset.id === "normal"
                              ? isAr
                                ? "تم ضبط سرعة التشغيل على 1.0×"
                                : "Playback speed set to 1.0×"
                              : isAr
                                ? `نسبة FPS: ${preset.shortLabel}`
                                : `FPS ratio: ${preset.shortLabel}`,
                          );
                        }}
                      />
                    </div>
                    </div>
                  </div>
                </AnimatedCollapse>
              </div>
            ) : (
              <div className="pt-0.5 flex justify-end px-1">
                <button
                  type="button"
                  onClick={() => setTimingOpen(true)}
                  className="ep-press inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium text-muted hover:text-white hover:bg-white/[0.06] cursor-pointer whitespace-nowrap"
                >
                  <AppSlidersIcon size={11} />
                  <span>{isAr ? "التوقيت والمزامنة" : "Timing & Sync"}</span>
                </button>
              </div>
            ))}

          {/* Live P2P Swarm Streaming (progressive disclosure — quiet when idle) */}
          {(() => {
            const peerHasMediaNow = participants.some(
              (p) =>
                p.username.trim().toLowerCase() !== username.trim().toLowerCase() &&
                Boolean(p.fileName),
            );
            const showStreamBlock =
              streamRole !== "idle" ||
              Boolean(activeStream) ||
              Boolean(selectedFilePath) ||
              peerHasMediaNow;
            if (!showStreamBlock) return null;

            return (
              <div className="pt-1.5 space-y-2 px-1">
                {streamRole === "idle" && activeStream && (
                  <button
                    type="button"
                    disabled={streamBusy}
                    onClick={() => {
                      if (streamBusy || !onWatchStream) return;
                      setStreamBusy(true);
                      void Promise.resolve(onWatchStream()).finally(() => {
                        setStreamBusy(false);
                      });
                    }}
                    className="ep-glass-stream-pill ep-press w-full h-8.5 rounded-full inline-flex items-center justify-center gap-2 text-[11.5px] font-medium text-white cursor-pointer disabled:opacity-50"
                  >
                    <AppStreamBroadcastIcon size={13} className="shrink-0 text-emerald-200/95" />
                    <span>{t("stream.watchHost")}</span>
                  </button>
                )}

                {streamRole === "idle" && !activeStream && selectedFilePath && (
                  <button
                    type="button"
                    disabled={streamBusy}
                    onClick={() => {
                      if (streamBusy || !selectedFilePath) return;
                      setStreamBusy(true);
                      void (async () => {
                        try {
                          let targetKbps = STREAM_QUALITY_PROFILES.medium.targetKbps;
                          let maxHeight = STREAM_QUALITY_PROFILES.medium.maxHeight;
                          if (streamQuality === "auto") {
                            const probe = await streamProbeUpload(streamDataSaver);
                            targetKbps = probe.recommendedKbps;
                            maxHeight = probe.recommendedHeight;
                          } else {
                            const profile = STREAM_QUALITY_PROFILES[streamQuality];
                            targetKbps = profile.targetKbps;
                            maxHeight = profile.maxHeight;
                          }
                          const res = await streamHostStart({
                            filePath: selectedFilePath,
                            targetKbps,
                            maxHeight,
                            replace: false,
                            startSecs: usePlayerStore.getState().positionSecs || 0,
                          });
                          setStreamRole("host");
                          setStreamBitrateKbps(targetKbps);
                          setActiveStream({
                            sessionId: res.sessionId,
                            hostUsername: username,
                            mode: res.mode,
                            mediaName: selectedFileName || "Stream",
                            durationSecs: res.durationSecs,
                            segDurationMs: res.segDurationMs,
                            bitrateKbps: targetKbps,
                            hasHdr: res.hasHdr,
                          });
                          playSoundCue("streamStarted");
                          const hostFilePath = selectedFilePath;
                          void streamExtractEmbeddedSubtitles(hostFilePath)
                            .then(async (subs) => {
                              let sharedCount = 0;
                              for (const sub of subs) {
                                try {
                                  await syncShareSubtitle({
                                    path: sub.path,
                                    displayName: sub.title || sub.fileName,
                                    lang: sub.lang ?? null,
                                  });
                                  sharedCount += 1;
                                } catch {
                                  // Decoupled subtitle sharing never disrupts active stream.
                                }
                              }
                              if (sharedCount > 0) {
                                pushNote("info", t("stream.subtitlesExtractedToast"));
                              }
                            })
                            .catch(() => undefined);
                        } catch {
                          pushNote("error", t("stream.errorStart"));
                          playSoundCue("errorTone");
                        } finally {
                          setStreamBusy(false);
                        }
                      })();
                    }}
                    className="ep-glass-stream-pill ep-press w-full h-8.5 rounded-full inline-flex items-center justify-center gap-1.5 text-[11.5px] font-medium text-white cursor-pointer disabled:opacity-50"
                  >
                    <PlayerPlayIcon size={12} />
                    <span>{t("stream.start")}</span>
                  </button>
                )}

                {streamRole === "idle" &&
                  !activeStream &&
                  !selectedFilePath &&
                  peerHasMediaNow && (
                    <button
                      type="button"
                      disabled={streamBusy}
                      onClick={() => {
                        if (streamBusy) return;
                        setStreamBusy(true);
                        void (async () => {
                          try {
                            await streamRequestFromHost();
                            useStreamStore.getState().markStreamRequestPending();
                            pushNote("info", t("stream.requestSent"));
                            playSoundCue("streamRequestNudge");
                          } catch {
                            pushNote("error", t("err.rateLimited"));
                          } finally {
                            setStreamBusy(false);
                          }
                        })();
                      }}
                      className="ep-bar-pill ep-press w-full h-8 rounded-full inline-flex items-center justify-center gap-1.5 text-[11px] font-medium text-secondary hover:text-white cursor-pointer disabled:opacity-50"
                    >
                      <span>{t("stream.request")}</span>
                    </button>
                  )}

                {streamRole !== "idle" && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <AppStreamBroadcastIcon size={13} className="shrink-0 text-emerald-200/95" />
                        <span className="text-[11px] font-semibold text-white/90 truncate">
                          {t(
                            streamRole === "host"
                              ? "stream.hostingBadge"
                              : "stream.watchingBadge",
                          )}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <GlassHoverTip
                          placement="top"
                          label={
                            streamSwarmStats
                              ? `${t("stream.swarmMirrors")}: ${streamSwarmStats.activeMirrors} · ${t("stream.swarmRelayed")}: ${streamSwarmStats.relayedPeers}`
                              : t("stream.liveBadge")
                          }
                          detail={
                            streamSwarmStats && streamSwarmStats.role === "host"
                              ? `${t("stream.swarmUploadRatio")}: ${streamSwarmStats.uploadMultiplier.toFixed(2)}×`
                              : undefined
                          }
                        >
                          <div className="flex items-center gap-1 text-[10.5px] text-secondary">
                            <AppSignalBarsIcon
                              bars={
                                streamBitrateKbps >= 900
                                  ? 4
                                  : streamBitrateKbps >= 500
                                    ? 3
                                    : 2
                              }
                              size={12}
                            />
                            <span dir="ltr" className="num inline-block">
                              {`${Math.round(streamBitrateKbps || activeStream?.bitrateKbps || 0)} kbps`}
                            </span>
                          </div>
                        </GlassHoverTip>
                        <button
                          type="button"
                          onClick={() => setStreamTuneOpen((v) => !v)}
                          aria-expanded={streamTuneOpen}
                          aria-label={isAr ? "خيارات البث" : "Stream options"}
                          className={`ep-bar-icon-btn ep-press h-6 w-6 rounded-full inline-flex items-center justify-center cursor-pointer ${
                            streamTuneOpen
                              ? "bg-white/[0.12] text-white"
                              : "text-muted hover:text-white"
                          }`}
                        >
                          <AppSlidersIcon size={12} />
                        </button>
                      </div>
                    </div>

                    <AnimatedCollapse open={streamTuneOpen} variant="liquid">
                      <div className="space-y-2 pt-0.5 pb-1">
                        {streamRole === "host" && (
                          <SegmentedTabs
                            ariaLabel={isAr ? "جودة البث" : "Stream quality"}
                            size="xs"
                            variant="subtle"
                            fullWidth
                            value={streamQuality}
                            items={(
                              [
                                { value: "auto", label: t("stream.qualityAuto") },
                                { value: "low", label: t("stream.qualityLow") },
                                { value: "medium", label: t("stream.qualityMedium") },
                                { value: "high", label: t("stream.qualityHigh") },
                                { value: "audio", label: t("stream.qualityAudio") },
                              ] as Array<{ value: StreamQualityPreset; label: string }>
                            )}
                            onChange={(preset) => {
                              if (streamBusy) return;
                              setStreamQuality(preset);
                              if (!selectedFilePath) {
                                const profile =
                                  preset === "auto"
                                    ? streamDataSaver
                                      ? STREAM_QUALITY_PROFILES.low
                                      : STREAM_QUALITY_PROFILES.medium
                                    : STREAM_QUALITY_PROFILES[preset];
                                setStreamBitrateKbps(profile.targetKbps);
                                return;
                              }
                              setStreamBusy(true);
                              void (async () => {
                                try {
                                  let targetKbps = STREAM_QUALITY_PROFILES.medium.targetKbps;
                                  let maxHeight = STREAM_QUALITY_PROFILES.medium.maxHeight;
                                  if (preset === "auto") {
                                    const probe = await streamProbeUpload(streamDataSaver);
                                    targetKbps = probe.recommendedKbps;
                                    maxHeight = probe.recommendedHeight;
                                  } else {
                                    const profile = STREAM_QUALITY_PROFILES[preset];
                                    targetKbps = profile.targetKbps;
                                    maxHeight = profile.maxHeight;
                                  }
                                  const res = await streamHostStart({
                                    filePath: selectedFilePath,
                                    targetKbps,
                                    maxHeight,
                                    replace: true,
                                    startSecs: usePlayerStore.getState().positionSecs || 0,
                                  });
                                  setStreamBitrateKbps(targetKbps);
                                  setActiveStream({
                                    sessionId: res.sessionId,
                                    hostUsername: username,
                                    mode: res.mode,
                                    mediaName: selectedFileName || "Stream",
                                    durationSecs: res.durationSecs,
                                    segDurationMs: res.segDurationMs,
                                    bitrateKbps: targetKbps,
                                    hasHdr: res.hasHdr,
                                  });
                                } catch {
                                  pushNote("error", t("stream.errorStart"));
                                  playSoundCue("errorTone");
                                } finally {
                                  setStreamBusy(false);
                                }
                              })();
                            }}
                          />
                        )}
                        <GlassHoverTip className="block w-full" label={t("stream.dataSaverTip")} placement="top">
                          <div>
                            <SegmentedTabs
                              ariaLabel={
                                isAr ? "وضع مشاركة البيانات" : "Data sharing mode"
                              }
                              size="xs"
                              variant="subtle"
                              fullWidth
                              value={streamDataMode}
                              items={(
                                [
                                  {
                                    value: "balanced",
                                    label: t("stream.dataModeBalanced"),
                                  },
                                  { value: "saver", label: t("stream.dataModeSaver") },
                                  { value: "full", label: t("stream.dataModeFull") },
                                ] as Array<{ value: StreamDataMode; label: string }>
                              )}
                              onChange={(mode) => {
                                setStreamDataMode(mode);
                                void streamSetDataMode(mode).catch(() => undefined);
                              }}
                            />
                          </div>
                        </GlassHoverTip>
                      </div>
                    </AnimatedCollapse>

                    {streamRole === "host" ? (
                      <button
                        type="button"
                        disabled={streamBusy}
                        onClick={() => {
                          if (streamBusy) return;
                          setStreamBusy(true);
                          void (async () => {
                            try {
                              await streamHostStop();
                              resetStreamStore();
                              playSoundCue("streamStopped");
                            } finally {
                              setStreamBusy(false);
                            }
                          })();
                        }}
                        className="ep-bar-pill ep-press w-full h-8 rounded-full inline-flex items-center justify-center gap-1.5 text-[11px] font-medium text-bad hover:text-white hover:bg-bad/15 cursor-pointer disabled:opacity-50"
                      >
                        <span>{t("stream.stop")}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={streamBusy}
                        onClick={() => {
                          if (streamBusy) return;
                          setStreamBusy(true);
                          void Promise.resolve(
                            onLeaveStream
                              ? onLeaveStream()
                              : streamViewerLeave().then(() => {
                                  resetStreamStore();
                                }),
                          )
                            .then(() => {
                              playSoundCue("streamStopped");
                            })
                            .finally(() => {
                              setStreamBusy(false);
                            });
                        }}
                        className="ep-bar-pill ep-press w-full h-8 rounded-full inline-flex items-center justify-center gap-1.5 text-[11px] font-medium text-bad hover:text-white hover:bg-bad/15 cursor-pointer disabled:opacity-50"
                      >
                        <span>{t("stream.leave")}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {activeMenuPayload.mounted &&
        activeMenuPayload.value &&
        typeof document !== "undefined" &&
        (() => {
          const { participant: menuPeer, coords } = activeMenuPayload.value;
          const menuMeta = getMemberMeta(menuPeer);
          const adminBusy = busyAdminUser === menuPeer.username;
          const statusLabel = menuMeta.isRowHost
            ? isAr
              ? "المضيف"
              : "Host"
            : menuMeta.isRowAdmin
              ? isAr
                ? "مشرف"
                : "Admin"
              : menuMeta.peerInVoice
                ? isAr
                  ? "في الصوت"
                  : "In voice"
                : isAr
                  ? "مشاهد"
                  : "Viewer";

          return createPortal(
            <div
              ref={memberMenuBoxRef}
              dir={dir}
              data-glass-region="true"
              role="menu"
              aria-label={isAr ? `إجراءات ${menuPeer.username}` : `Actions for ${menuPeer.username}`}
              style={{
                left: `${coords.left}px`,
                ...(coords.top !== undefined ? { top: `${coords.top}px` } : {}),
                ...(coords.bottom !== undefined ? { bottom: `${coords.bottom}px` } : {}),
              }}
              className={`${
                activeMenuPayload.exiting
                  ? "anim-pop-out pointer-events-none"
                  : "anim-pop-in"
              } ep-glass-submenu ep-menu-scroll fixed z-[80] w-[216px] max-h-[min(320px,calc(100vh-24px))] overflow-y-auto rounded-2xl p-1.5 flex flex-col gap-1`}
            >
              <div className="px-2 py-1 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <PresenceAvatar
                    avatarId={resolvePeerAvatarId(menuPeer.username, effectiveUsername, avatarId, peerAvatars)}
                    size={18}
                    speaking={menuMeta.peerSpeaking && !menuMeta.peerLocallyMuted}
                    avatarClassName="ring-1 ring-white/20"
                  />
                  <span className="inline-flex items-center gap-[3px] min-w-0">
                    <span className="text-[11.5px] font-medium text-white truncate">
                      {menuPeer.username}
                    </span>
                    <VerifiedBadge username={menuPeer.username} size="xs" />
                  </span>
                </div>
                <span className="text-[10px] font-medium text-secondary shrink-0">
                  {statusLabel}
                </span>
              </div>

              {!menuMeta.isSelf && (menuMeta.peerInVoice || voiceEnabled) && (
                <div className="space-y-1 pb-0.5">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      setVoicePeerVolume(
                        menuPeer.username,
                        menuMeta.peerVolOv.volume,
                        !menuMeta.peerVolOv.muted,
                      )
                    }
                    className={`ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-start text-[11.5px] font-medium cursor-pointer ${
                      menuMeta.peerLocallyMuted
                        ? "text-bad"
                        : "text-secondary hover:text-white"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <AppMicIcon
                        muted={menuMeta.peerLocallyMuted}
                        speaking={menuMeta.peerSpeaking}
                        size={14}
                      />
                      <span>
                        {menuMeta.peerLocallyMuted
                          ? isAr
                            ? "إلغاء كتم الصوت"
                            : "Unmute in Voice"
                          : isAr
                            ? "كتم في الصوت"
                            : "Mute in Voice"}
                      </span>
                    </span>
                  </button>

                  <div className="px-2 pt-0.5 pb-1.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="inline-flex items-center gap-1.5 text-secondary">
                        <AppSpeakerVolumeIcon
                          muted={menuMeta.peerLocallyMuted || menuMeta.peerVolOv.volume === 0}
                          size={13}
                        />
                        <span>{isAr ? "مستوى الصوت" : "Voice Volume"}</span>
                      </span>
                      <span className="num font-medium text-white/90">
                        {Math.round(menuMeta.peerVolOv.volume * 100)}%
                      </span>
                    </div>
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
                          menuMeta.peerVolOv.muted,
                        )
                      }
                    />
                  </div>
                </div>
              )}

              {menuMeta.canManageAdmin && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={Boolean(busyAdminUser)}
                  onClick={() => {
                    void handleTogglePeerAdmin(menuPeer.username, !menuMeta.isRowAdmin);
                    setOpenMemberUser(null);
                  }}
                  className={`ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center gap-2 text-start text-[11.5px] font-medium cursor-pointer disabled:opacity-50 ${
                    menuMeta.isRowAdmin
                      ? "text-secondary hover:text-bad"
                      : "text-accent-soft hover:text-white"
                  }`}
                >
                  <PartyAdminIcon size={14} revoke={menuMeta.isRowAdmin} className="shrink-0" />
                  <span>
                    {adminBusy
                      ? isAr
                        ? "جارٍ التحديث…"
                        : "Updating…"
                      : menuMeta.isRowAdmin
                        ? isAr
                          ? "إزالة المشرف"
                          : "Remove Admin"
                        : isAr
                          ? "تعيين مشرف"
                          : "Make Admin"}
                  </span>
                </button>
              )}

              {(roomControl.localIsHost || roomControl.localIsAdmin) && !menuMeta.isSelf && !menuMeta.isRowHost && !(roomControl.localIsAdmin && !roomControl.localIsHost && menuMeta.isRowAdmin) && (
                <div className="mt-1 pt-1 space-y-0.5">
                  {menuMeta.peerInVoice && !Boolean(menuMeta.voiceEntry?.muted) && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        void handleHostMutePeer(menuPeer.username);
                        setOpenMemberUser(null);
                      }}
                      className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center gap-2 text-start text-[11.5px] font-medium text-secondary hover:text-white cursor-pointer"
                    >
                      <AppMicIcon muted size={13} className="shrink-0" />
                      <span>{t("room.muteMicForRoom")}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      if (confirmKickUser === menuPeer.username) {
                        void handleKickPeer(menuPeer.username);
                        setOpenMemberUser(null);
                      } else {
                        setConfirmKickUser(menuPeer.username);
                      }
                    }}
                    className={`ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center gap-2 text-start text-[11.5px] font-medium cursor-pointer ${
                      confirmKickUser === menuPeer.username
                        ? "bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/35"
                        : "text-bad/85 hover:text-bad"
                    }`}
                  >
                    <AppCloseIcon size={12} className="shrink-0" />
                    <span>
                      {confirmKickUser === menuPeer.username
                        ? t("common.confirmRemove")
                        : t("room.removeFromRoom")}
                    </span>
                  </button>
                </div>
              )}

              {menuMeta.canQuickFixFps && menuPeer.suggestedFpsScale && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMemberUser(null);
                    setTimingOpen(true);
                    void applyTimelineTransform(
                      { offsetSecs: timelineOffsetSecs, scale: menuPeer.suggestedFpsScale! },
                      isAr
                        ? `تمت مطابقة FPS (${menuPeer.suggestedFpsLabel ?? "معاير"})`
                        : `FPS matched (${menuPeer.suggestedFpsLabel ?? "calibrated"})`,
                    );
                  }}
                  className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center gap-2 text-start text-[11.5px] font-medium text-white cursor-pointer"
                >
                  <PartyFpsMatchIcon size={14} className="shrink-0" />
                  <span>{isAr ? "تصحيح FPS" : "Fix FPS"}</span>
                </button>
              )}

              {menuMeta.canQuickAlign && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMemberUser(null);
                    setTimingOpen(true);
                    void setSceneAlignMode(true);
                  }}
                  className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center gap-2 text-start text-[11.5px] font-medium text-warn cursor-pointer"
                >
                  <PartyAlignSceneIcon size={14} className="shrink-0" />
                  <span>{isAr ? "محاذاة المشهد" : "Align Scene"}</span>
                </button>
              )}
            </div>,
            document.body,
          );
        })()}

      {voiceSetupPresence.mounted &&
        voiceSetupPresence.value &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={voiceSetupBoxRef}
            dir={dir}
            style={{
              left: `${voiceSetupPresence.value.left}px`,
              transformOrigin: voiceSetupPresence.value.origin,
              ...(voiceSetupPresence.value.top !== undefined
                ? { top: `${voiceSetupPresence.value.top}px` }
                : {}),
              ...(voiceSetupPresence.value.bottom !== undefined
                ? { bottom: `${voiceSetupPresence.value.bottom}px` }
                : {}),
            }}
            className={`ep-glass-submenu fixed z-[80] w-[244px] rounded-2xl p-2 ${
              voiceSetupPresence.exiting
                ? "ep-popover-bloom-out pointer-events-none"
                : "ep-popover-bloom"
            }`}
            data-glass-region="true"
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
    </div>
  );
});
