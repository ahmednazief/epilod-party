import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AppChevronIcon,
  AppDownloadIcon,
  AppFolderIcon,
  AppKeyboardIcon,
  AppMicIcon,
  AppPlusIcon,
  AppRepeatIcon,
  AppSeasonFolderIcon,
  AppSparkleIcon,
  AppStreamBroadcastIcon,
} from "./ui/AppIcons";
import { OpenMediaIcon, WatchPartyIcon } from "./ui/LobbyIcons";
import {
  MenuAddFileIcon,
  MenuAspectFrameIcon,
  MenuAutoNextIcon,
  MenuCloseVideoIcon,
  MenuPlayBarLayoutIcon,
  MenuScreenIcon,
  MenuSpeedIcon,
  MenuSubtitlesOffIcon,
} from "./ui/MenuIcons";
import {
  PartyCopyIcon,
  PartyCreateIcon,
  PartyLeaveIcon,
  PlayerAudioIcon,
  PlayerCaptionsIcon,
  PlayerEpisodesIcon,
  PlayerFollowIcon,
  PlayerFullscreenIcon,
  PlayerHighlightIcon,
  PlayerPauseIcon,
  PlayerPlayIcon,
  PlayerRatingHeartIcon,
  PlayerRatingStarIcon,
  PlayerReactionsIcon,
  PlayerReadyIcon,
  PlayerSkipIntroIcon,
  PlayerResyncIcon,
  PlayerSeekCueIcon,
  PlayerSettingsIcon,
  PlayerSkipEpisodeIcon,
  PlayerVolumeIcon,
} from "./ui/PlayerIcons";
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AvatarId } from "./ui/ProfileAvatar";
import { useShallow } from "zustand/react/shallow";
import { usePartyFileMismatch } from "../hooks/usePartyFileMismatch";
import { checkLocalFilesExist, type LocalMatchCandidate } from "../lib/localLibrary";
import { usePlayerShortcuts } from "../hooks/usePlayerShortcuts";
import {
  canTriggerAutoNextOnEof,
  resolveEpisodeLoadSyncPlan,
  resolveFollowPartyEpisode,
  type EpisodeLoadTrigger,
  type RecentEpisodeSwitch,
} from "../lib/autoNext";
import { isDesktop, safeInvoke } from "../lib/bridge";
import { reportSessionNetworkUsage, resetSessionNetworkUsage } from "../lib/networkUsage";
import { formatUserError } from "../lib/errors";
import { getFileDisplayName, splitDroppedFiles } from "../lib/fileDrop";
import { OPEN_FILE_EVENT } from "../lib/openFile";
import { base64ToObjectUrl } from "../lib/chatImages";
import { clearAllChatDeliveryTimers } from "../lib/chat";
import { resetReactionsWireQueue } from "../lib/reactions";
import { generateRandomRoomName } from "../lib/roomNames";
import {
  buildEpisodeRatingId,
  buildRatingKey,
  isSavedRatingDurationCompatible,
  onSyncOutroHint,
  onSyncRatingVote,
  resolveEffectiveRatingMedia,
  syncSendRatingVote,
} from "../lib/ratings";
import { resolveRatingWindow } from "../lib/ratingWindow";
import { resolveFullscreenChromeState } from "../lib/fullscreenUi";
import { logFrontendEvent } from "../lib/logger";
import {
  captureCleanFrozenFrame,
  enqueueMpvLifecycle,
  getLastCleanFreezeFrame,
  isMpvNotRunningError,
  mpvAddSubtitle,
  mpvGetSurfaceState,
  mpvLoad,
  mpvLoadStreamUrl,
  mpvResize,
  mpvSeek,
  mpvSetAudioDelay,
  mpvSetAudioTrack,
  mpvSetDialogueBoost,
  mpvSetPause,
  mpvSetSecondarySubTrack,
  mpvSetSpeed,
  mpvSetSubDelay,
  mpvSetSubStyle,
  mpvSetVisible,
  mpvShowOsdText,
  mpvStart,
  mpvStop,
  onMpvCommandWarning,
  onMpvDuration,
  onMpvEnded,
  onMpvError,
  onMpvFileLoaded,
  onMpvPaused,
  onMpvSurfaceClick,
  onMpvSurfaceDblClick,
  onMpvSurfaceState,
  detectEmbeddedSubtitleLanguages,
  detectVideoIntro,
  introCancelDetect,
  type DetectedSubtitleLang,
  onMpvChapters,
  onMpvSeekSettled,
  onMpvTime,
  onMpvTracks,
  onAutoSyncProgress,
  onWindowFullscreen,
  onWindowRestored,
  safeMpvCall,
  setAllowNetworkShares,
  subscribeMpvRuntimeLost,
  mpvSetLoop,
  mpvSetAspectMode,
  mpvSetVideoMarginLeft,
  mpvSetVideoMarginRight,
  mpvSetMute,
  mpvSetSubTrack,
  mpvSetVolume,
  subtitleAutoFetchOnline,
  subtitleCancelAutoSync,
  type AspectMode,
  windowIsFullscreen,
  windowSetFullscreen,
  mpvLoadP2pStream,
  onMpvPausedForCache,
  onStreamBigSeekStart,
  onStreamBigSeekReady,
  onStreamRequested,
  onStreamStarted,
  onStreamStopped,
  streamHostStop,
  streamHostStart,
  streamHostSetQuality,
  streamProbeEncoders,
  streamGetSwarmStats,
  streamSetDataMode,
  streamSetAllowViewerQuality,
  streamRequestFromHost,
  streamViewerJoin,
  streamViewerLeave,
  onStreamFailoverPromote,
  onStreamNatBlocked,
  onStreamEpochReload,
  onStreamBitrateAdapted,
  onStreamQualityRequest,
  mpvSetStreamCinemaRestore,
  onStreamViewerBufferingHold,
  onMpvDecoderFrameDrops,
  mpvSetHwdec,
  mpvSetStreamShaders,
  streamExtractEmbeddedSubtitles,
  streamPrewarmNext,
  captureStreamSeekFrame,
} from "../lib/mpv";
import { isNetworkMetered } from "../lib/updater";
import { STREAM_QUALITY_PROFILES, useStreamStore } from "../store/useStreamStore";
import { classifyMpvEnd } from "../lib/playbackEnd";
import {
  formatReadableMediaName,
  resolveAutoOpenPartyMedia,
  resolveRecentRoomAutoRestoreAction,
  updatePeerFileObservations,
  type PeerFileObservation,
} from "../lib/fileMismatch";
import {
  autoEnableEmbeddedSubtitle,
  detectAndSyncLoopWrap,
  ensureSubtitlesOn,
  handleLoopPlaybackAtEof,
  handlePeerDisconnected,
  isPeerLiveOnDirectMedia,
  PEER_RECONNECT_GRACE_MS,
  PEER_RECONNECT_LIVE_MEDIA_GRACE_MS,
  resetAutoSubtitleState,
  runWithHiddenMpvSurface,
  seekPlaybackRelative,
  seekPlaybackTo,
  selectAudioTrackOption,
  setSharedOrSoloPlaybackSpeed,
  SyncDisconnectTracker,
  toggleLoopPlayback,
  toggleMutePlayback,
  togglePartyBrb,
  togglePlayback,
  toggleReadyStatus,
  toggleStreamAudioOnlyEmergency,
  toggleSubtitlesVisibility,
} from "../lib/playerActions";
import { checkDropDuringDialog, handlePlayerCrashSync } from "../lib/playerLifecycle";
import { resetMpvPlaybackDefaults } from "../lib/playbackReset";
import { resetTransientStorePlaybackDefaults } from "../lib/playbackResetStore";
import { loadSavedAudioDelayForFile } from "../lib/audioDelay";
import { captureResumeThumbnail, releaseSeekbarThumbnailMemory } from "../lib/thumbnails";
import {
  formatCleanMediaLabel,
  formatDisplayMediaTitle,
  formatEpisodeBadge,
  matchPeerEpisodeInPlaylist,
  naturalCompare,
  parseEpisodeCode,
  hasEpisodesDrawerAccess,
  scanMediaPaths,
  type PlaylistItem,
} from "../lib/playlist";
import { isTextEntryElement } from "../lib/shortcuts";
import {
  createMpvLoadLifecycleGuard,
  nextClientSeekSeq,
  resetSharedRelativeSeek,
  shouldAcceptMpvTimeEvent,
} from "../lib/seekCoalesce";
import {
  executeSkipIntro,
  findActiveIntroAt,
  findSkippableIntroAt,
} from "../lib/introActions";
import {
  EMPTY_ROOM_CONTROL,
  formatControlNoticeMessage,
  formatControllerLockReason,
  formatControllerOverrideNotice,
  getControllerLockState,
  maskPeerDisplayName,
  resolveEffectiveUsername,
} from "../lib/syncController";
import { createRoomEventFilter, roomTransitionGuard } from "../lib/roomSessionLogic";
import {
  createNetworkWakeRecovery,
  createRoomRetryController,
  registerActiveRoomRetryHandler,
  shouldTriggerRoomWakeRecovery,
} from "../lib/networkRecovery";
import { shouldAnnounceFile } from "../lib/syncFileAnnounce";
import {
  formatPeerNotReadyNotice,
  formatPlayBlockedByNotReadyMessage,
  getNotReadyPeers,
  getPlayBlockState,
  isPeerStillPresentInRoom,
  normalizePeerBaseKey,
  NOT_READY_TAG_PREFIX,
  PLAY_BLOCKED_TAG,
  peerDisconnectedTag,
  peerNotReadyTag,
  shouldAutoReadyOnFileLoad,
  computeStreamStartBufferMs,
  isStreamReadyToPlay,
} from "../lib/syncReady";
import { shouldResetSpeedForSync } from "../lib/syncSpeedGuard";
import { sanitizeSyncStatusMessage } from "../lib/syncStatusDisplay";
import {
  buildAudioTrackOptions,
  buildSubTrackOptions,
  buildUntaggedSubtitleProbeList,
  formatSubtitleTrackDisplay,
  normalizeSubtitleLang,
  selectSubTrack,
} from "../lib/tracks";
import {
  buildAlignmentPairKey,
  formatSignedOffset,
  isIdentityTransform,
  loadSavedSourceAlignment,
} from "../lib/sourceAlignment";
import { playSoundCue, RoomSoundTracker } from "../lib/soundEffects";
import {
  shareExtractedStreamSubtitles,
  startOrUpdateHostStream,
} from "../lib/streamActions";
import {
  resolveFolderSeriesTitle,
  resolveRoomBackdropContext,
  shouldShowPrePlayLounge,
} from "../lib/roomBackdrop";
import {
  fetchStreamBackdrop,
  getCachedStreamBackdrop,
  preloadStreamBackdropImage,
} from "../lib/streamBackdrop";
import { resolvePeerVoiceOverride } from "../lib/voicePeerOverrides";
import { shouldShowRoomNotification } from "../lib/notificationPrefs";
import { useNotificationPrefsStore } from "../store/useNotificationPrefsStore";
import {
  enqueueSyncLifecycle,
  onSyncControlNotice,
  onSyncError,
  onSyncParticipants,
  onSyncAutoAligned,
  onSyncP2pStatus,
  onSyncPeerLeft,
  onSyncPeerNotReady,
  onSyncPeerSeek,
  onSyncPlayBlocked,
  onSyncReaction,
  onSyncChat,
  onSyncChatDelete,
  onSyncChatEdit,
  onSyncChatImageData,
  onSyncChatImageMeta,
  onSyncChatReact,
  onChatDelivery,
  onSyncChatSeen,
  onSyncChatTyping,
  onSyncHealth,
  onSyncIntroSkipVote,
  onSyncPeerAvatar,
  onSyncPollAddOption,
  onSyncPollCreate,
  onSyncPollVote,
  onSyncPartyBrb,
  onSyncPartySpeed,
  onSyncRoomVoiceNote,
  onSyncSpotPing,
  onSyncTimelineHighlight,
  onSyncRoomName,
  onSyncSubtitleShared,
  onSyncRoomControl,
  onSyncRoomLock,
  onSyncPeerKicked,
  onSyncHostMuted,
  onSyncSubDelaySync,
  onSyncRoomRerolled,
  onSyncRoomState,
  onSyncServerOverride,
  onSyncStatus,
  onSyncTimelineSegments,
  onSyncTimelineTransform,
  syncConnect,
  syncDisconnect,
  syncForceResync,
  syncReconnect,
  syncSendAvatarPresence,
  syncSendRoomName,
  syncSendTimelineHighlight,
  syncSetFile,
  syncSetChatImageMode,
  syncSetReady,
  syncSetTimelineTransform,
  syncUserPause,
  syncUserPlay,
  syncUserSeek,
} from "../lib/syncplay";
import {
  applyTimelineTransform,
  findAlignmentTargetPeer,
  setSceneAlignMode,
} from "../lib/timelineActions";
import { measurePhysicalRect, useViewportRect } from "../lib/useViewportRect";
import {
  getOrCreateWatcherIdentity,
  onSyncPeerWatcher,
  presenceIssueRoomToken,
  presenceRevokeRoomTokens,
  syncSendWatcherCard,
} from "../lib/presence";
import { ViewportSyncTracker } from "../lib/viewportSync";
import { useAppStore } from "../store/useAppStore";
import { isVerifiedWatcherId } from "../lib/verifiedUsers";
import { useNotificationStore } from "../store/useNotificationStore";
import {
  useAnimatedPresence,
  usePresencePayload,
} from "../lib/useAnimatedPresence";
import {
  buildMediaFileKey,
  formatResumeClock,
  resolveSavedResumeSecsForFile,
  RESUME_COMPLETE_RATIO,
  RESUME_MIN_SECS,
} from "../lib/resume";
import {
  deriveSeriesKeyForFile,
  getSeriesTrackPref,
  pickMatchingAudioTrack,
  pickMatchingSubTrack,
  saveSeriesTrackPref,
} from "../lib/seriesTrackPrefs";
import {
  applyRoomSubtitleDelay,
  applySharedRoomSubtitle,
  formatSubDelayTag,
  planSharedSubtitleToast,
  type SharedSubtitleBurstState,
} from "../lib/sharedSubtitleActions";
import { getPerFileSubtitlePref } from "../lib/subtitlePrefs";
import {
  buildEpisodeKey,
  buildSeriesKey,
  extractParentFolderPath,
  isGenericMediaBucketFolder,
  isLikelySeriesPlaylist,
  pickInitialSeriesIndex,
} from "../lib/seriesProgress";
import {
  loadChatHistoryPage,
  persistChatDelete,
  persistChatEdit,
  persistChatMessage,
  persistChatReaction,
  updateChatHistoryRoomNickname,
} from "../lib/chatHistory";
import { usePlayerStore } from "../store/usePlayerStore";
import {
  buildRecentRoomId,
  normalizeRecentServerHost,
  useRecentRoomsStore,
} from "../store/useRecentRoomsStore";
import { useResumeStore } from "../store/useResumeStore";
import { useSeriesProgressStore } from "../store/useSeriesProgressStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import { useRatingStore } from "../store/useRatingStore";
import { archivePollToChat } from "../lib/pollArchive";
import { usePollStore } from "../store/usePollStore";
import { useHasActiveModalTrap } from "../lib/useModalFocusTrap";
import { requestConfirm, useConfirmStore } from "../store/useConfirmStore";
import { useFriendsStore } from "../store/useFriendsStore";
import { TopFriendsPill } from "./ui/TopFriendsPill";
import { useWatchTogetherStore } from "../store/useWatchTogetherStore";
import { clampWatchDeltaSeconds } from "../lib/watchTogether";
import { useRecentWatchersStore } from "../store/useRecentWatchersStore";
import {
  buildIntroSegmentKey,
  getEffectiveIntroSegments,
  normalizeIntroVideoKey,
  useIntroStore,
} from "../store/useIntroStore";
import {
  buildSubStyleParams,
  hasMatchingSubtitleTrack,
  useSubtitleStore,
} from "../store/useSubtitleStore";
import { enqueueReactionBurst } from "../store/useReactionStore";
import { useChatStore } from "../store/useChatStore";
import { useSyncStore } from "../store/useSyncStore";
import { getLocale, t as tr, useI18n } from "../i18n";
import { formatPlural } from "../i18n/plural";
import { useVoiceStore } from "../store/useVoiceStore";
import {
  onVoiceDevicesChanged,
  onVoiceLevel,
  onVoiceLocalState,
  onVoiceRoster,
  onVoiceSpeaking,
  onVoiceStatus,
  voiceGetDiagnostics,
  voiceListDevices,
  voiceSetConfig,
  voiceSetMoviePlaying,
} from "../lib/voice";
import { shouldAcceptDiagnosticsRoster } from "../lib/voiceConnectivity";
import {
  diffVoiceRosterPeers,
  joinVoiceSession,
  VOICE_HEALTH_NOTE_TAG,
  VOICE_PEER_BLOCKED_NOTE_TAG,
} from "../lib/voiceActions";
import { StageSpeakerOverlay } from "./ui/StageSpeakerOverlay";
import {
  StagePresencePopups,
  type StagePresencePopupItem,
} from "./ui/StagePresencePopups";
import {
  EpisodeTitleCard,
  type EpisodeTitleCardState,
} from "./ui/EpisodeTitleCard";
import { computeMpvMarginRatios, resolveDualSidebarLayout } from "../lib/partyLayout";
import { getActiveShowcaseConfig } from "../lib/showcaseMode";
import { ChatSidebar } from "./ChatSidebar";
import { EpisodesPanel } from "./EpisodesPanel";
import { FloatingChatPeeks } from "./FloatingChatPeeks";
import { FloatingReactionsOverlay } from "./FloatingReactionsOverlay";
import { FloatingPollPill } from "./ui/FloatingPollPill";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { SpotPingOverlay } from "./SpotPingOverlay";
import { toggleVoiceMute } from "../lib/voiceActions";
import { SkipIntroOverlay } from "./SkipIntroOverlay";
import { NextEpisodeOverlay } from "./NextEpisodeOverlay";
import { RatingOverlay } from "./RatingOverlay";
import { FileMismatchBanner } from "./FileMismatchBanner";
import { formatRoomCodeDisplay } from "./HomeScreen";
import { FrozenVideoFrame } from "./FrozenVideoFrame";
import { StreamLoadingCurtain } from "./StreamLoadingCurtain";
import { clearAvatarHopSpots } from "./PartyLoungeShared";
import { PartyVoiceStage } from "./PartyVoiceStage";
import { PlaybackPanel } from "./PlaybackPanel";
import { StreamPanel } from "./StreamPanel";
import { ReactionPopover } from "./ReactionPopover";
import { RoomPanel } from "./RoomPanel";
import { SubtitlePanel } from "./SubtitlePanel";

const SettingsModal = lazy(() =>
  import("./SettingsModal").then((m) => ({ default: m.SettingsModal })),
);
import { ShortcutsModal } from "./ShortcutsModal";
import { TitleBar } from "./TitleBar";
import { formatClock, TransportBar } from "./TransportBar";
import { VideoGlassBackdrop } from "./VideoGlassBackdrop";
import { AlignModePill } from "./AlignModePill";
import {
  computeCapsulePopoverLayout,
  type CapsulePopoverLayout,
  type SideTab,
} from "../lib/watchRoomLayout";
import { ViewportPlaceholder } from "./ViewportPlaceholder";
import { ContextMenu, type ContextMenuEntry } from "./ui/ContextMenu";
import { NotificationStrip } from "./ui/NotificationStrip";
import { StatusDot } from "./ui/StatusDot";

const WatchRoomStageSpeakers = memo(function WatchRoomStageSpeakers({
  offsetBelowTitleCard,
  enabled,
  localUsername,
  localAvatarId,
  peerAvatars,
}: {
  offsetBelowTitleCard: boolean;
  enabled: boolean;
  localUsername: string;
  localAvatarId: AvatarId;
  peerAvatars: Record<string, AvatarId>;
}) {
  const voiceJoined = useVoiceStore((s) => s.joined);
  const voiceMuted = useVoiceStore((s) => s.muted);
  const voiceDeafened = useVoiceStore((s) => s.deafened);
  const voiceGateOpen = useVoiceStore((s) => s.localGateOpen);
  const voiceLocalSpeaking = useVoiceStore((s) => s.localSpeaking);
  const voiceStreamStatus = useVoiceStore((s) => s.streamStatus);
  const voiceSpeakingPeers = useVoiceStore((s) => s.speakingPeers);
  const voicePeerOverrides = useVoiceStore((s) => s.peerOverrides);
  const voiceCaptureHealthy =
    voiceStreamStatus !== "micBusy" &&
    voiceStreamStatus !== "reconnecting" &&
    voiceStreamStatus !== "permissionDenied";
  const localVoiceSpeaking =
    voiceJoined &&
    !voiceMuted &&
    !voiceDeafened &&
    (voiceLocalSpeaking ?? voiceGateOpen) &&
    voiceCaptureHealthy;

  return (
    <StageSpeakerOverlay
      offsetBelowTitleCard={offsetBelowTitleCard}
      enabled={enabled}
      speakers={voiceSpeakingPeers.filter((name) => {
        const key = name.trim().toLowerCase();
        if (
          resolvePeerVoiceOverride(
            voicePeerOverrides,
            name,
            useAppStore.getState().peerWatcherIds,
          ).muted
        ) {
          return false;
        }
        const entry = useVoiceStore
          .getState()
          .roster.find((r) => r.username.trim().toLowerCase() === key);
        if (entry && (entry.transport === "blocked" || entry.transport === "unavailable")) {
          return false;
        }
        return true;
      })}
      localUsername={localUsername}
      localAvatarId={localAvatarId}
      peerAvatars={peerAvatars}
      localSpeaking={localVoiceSpeaking}
      localMuted={voiceMuted}
      localDeafened={voiceDeafened}
      localCaptureHealthy={voiceCaptureHealthy}
    />
  );
});

const ChatEdgeVoiceDot = memo(function ChatEdgeVoiceDot({
  chatEdgeTabShape,
}: {
  chatEdgeTabShape: "pill" | "circle";
}) {
  const voiceJoined = useVoiceStore((s) => s.joined);
  const voiceMuted = useVoiceStore((s) => s.muted);
  const voiceDeafened = useVoiceStore((s) => s.deafened);
  const voiceGateOpen = useVoiceStore((s) => s.localGateOpen);
  const voiceLocalSpeaking = useVoiceStore((s) => s.localSpeaking);
  const voiceStreamStatus = useVoiceStore((s) => s.streamStatus);
  const voiceSpeakingPeers = useVoiceStore((s) => s.speakingPeers);
  if (!voiceJoined) return null;
  const voiceCaptureHealthy =
    voiceStreamStatus !== "micBusy" &&
    voiceStreamStatus !== "reconnecting" &&
    voiceStreamStatus !== "permissionDenied";
  const localVoiceSpeaking =
    !voiceMuted &&
    !voiceDeafened &&
    (voiceLocalSpeaking ?? voiceGateOpen) &&
    voiceCaptureHealthy;
  return (
    <span
      aria-hidden="true"
      className={`${
        chatEdgeTabShape === "circle"
          ? "absolute bottom-1 right-1"
          : "absolute bottom-1.5 left-1/2 -translate-x-1/2"
      } h-1.5 w-1.5 rounded-full ${
        voiceSpeakingPeers.length > 0 || localVoiceSpeaking ? "bg-ok" : "bg-accent-soft"
      }`}
    />
  );
});

export function WatchRoom() {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const {
    username,
    roomCode,
    literalRoom,
    serverEndpoint,
    serverPassword,
    allowNetworkShares,
    hashFilenames,
    fullWidthPlayBar,
    settingsOpen,
    shortcutsOpen,
    myRatingsOpen,
    overlayModalCount,
    discordRpcEnabled,
    discordRpcPrivacy,
    discordRpcAllowJoin,
    selectedFilePath,
    selectedFileName,
  } = useAppStore(
    useShallow((s) => ({
      username: s.username,
      roomCode: s.roomCode,
      literalRoom: s.literalRoom,
      serverEndpoint: s.serverEndpoint,
      serverPassword: s.serverPassword,
      allowNetworkShares: s.allowNetworkShares,
      hashFilenames: s.hashFilenames,
      fullWidthPlayBar: s.fullWidthPlayBar,
      settingsOpen: s.settingsOpen,
      shortcutsOpen: s.shortcutsOpen,
      myRatingsOpen: s.myRatingsOpen,
      overlayModalCount: s.overlayModalCount,
      discordRpcEnabled: s.discordRpcEnabled,
      discordRpcPrivacy: s.discordRpcPrivacy,
      discordRpcAllowJoin: s.discordRpcAllowJoin,
      selectedFilePath: s.selectedFilePath,
      selectedFileName: s.selectedFileName,
    })),
  );

  const closeSettings = useAppStore((s) => s.closeSettings);
  const openSettings = useAppStore((s) => s.openSettings);
  const miniMode = useAppStore((s) => s.miniMode);
  const partyAutoOpenMedia = useAppStore((s) => s.partyAutoOpenMedia);
  const setPartyAutoOpenMedia = useAppStore((s) => s.setPartyAutoOpenMedia);
  const startWhenAllReady = useAppStore((s) => s.startWhenAllReady);
  const lowPowerMode = useAppStore((s) => s.lowPowerMode);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const rememberPlaybackPosition = useAppStore((s) => s.rememberPlaybackPosition);
  const roomEntryPrePlayEligible = useAppStore((s) => s.roomEntryPrePlayEligible);
  const setRoomEntryPrePlayEligible = useAppStore((s) => s.setRoomEntryPrePlayEligible);
  const [sessionHasPlayed, setSessionHasPlayed] = useState(false);
  const [prePlayDismissed, setPrePlayDismissed] = useState(false);
  const pendingPrePlayStartRef = useRef(false);
  const prePlayLoungeActiveRef = useRef(false);
  const skipIntroEnabled = useAppStore((s) => s.skipIntroMode !== "off");
  const outroNextEnabled = useAppStore((s) => s.outroNextMode !== "off");
  const outroRatingEnabled = useAppStore((s) => s.outroRatingEnabled);
  const segmentDetectEnabled = skipIntroEnabled || outroNextEnabled || outroRatingEnabled;
  const autoFetchSubtitles = useAppStore((s) => s.autoFetchSubtitles);
  const preferredSubtitleLangs = useAppStore((s) => s.preferredSubtitleLangs);
  const openSubtitlesApiKey = useAppStore((s) => s.openSubtitlesApiKey);
  const reactionsEnabled = useAppStore((s) => s.reactionsEnabled);
  const closeShortcuts = useAppStore((s) => s.closeShortcuts);
  const openShortcuts = useAppStore((s) => s.openShortcuts);
  const [settingsEverOpened, setSettingsEverOpened] = useState(settingsOpen);
  const [shortcutsEverOpened, setShortcutsEverOpened] = useState(shortcutsOpen);

  useEffect(() => {
    if (settingsOpen) setSettingsEverOpened(true);
  }, [settingsOpen]);

  useEffect(() => {
    if (shortcutsOpen) setShortcutsEverOpened(true);
  }, [shortcutsOpen]);
  const setFullWidthPlayBar = useAppStore((s) => s.setFullWidthPlayBar);
  const leaveRoom = useAppStore((s) => s.leaveRoom);
  const setSelectedFile = useAppStore((s) => s.setSelectedFile);

  const loaded = usePlayerStore((s) => s.loaded);
  const engineSurfaceVisible = usePlayerStore((s) => s.engineSurfaceVisible);
  const frozenFrame = usePlayerStore((s) => s.frozenFrame);
  const paused = usePlayerStore((s) => s.paused);
  const muted = usePlayerStore((s) => s.muted);
  const pausedPosHalf = usePlayerStore((s) => (s.paused ? Math.round(s.positionSecs * 2) : 0));
  const discordPosBucket = usePlayerStore((s) => (s.loaded && !s.paused ? Math.floor(s.positionSecs / 15) : -1));
  const durationSecs = usePlayerStore((s) => s.durationSecs);
  const speed = usePlayerStore((s) => s.speed);
  const looping = usePlayerStore((s) => s.looping);
  const aspectMode = usePlayerStore((s) => s.aspectMode);
  const isFullscreen = usePlayerStore((s) => s.isFullscreen);
  const setAspectMode = usePlayerStore((s) => s.setAspectMode);
  const playerError = usePlayerStore((s) => s.playerError);
  const feedback = usePlayerStore((s) => s.feedback);
  const seekCue = usePlayerStore((s) => s.seekCue);

  const syncStatus = useSyncStore((s) => s.status);
  const participants = useSyncStore((s) => s.participants);
  const roomControl = useSyncStore((s) => s.roomControl);
  const localReady = useSyncStore((s) => s.localReady);
  const timelineOffsetSecs = useSyncStore((s) => s.timelineOffsetSecs);
  const timelineScale = useSyncStore((s) => s.timelineScale);
  const partySpeed = useSyncStore((s) => s.partySpeed);
  const alignMode = useSyncStore((s) => s.alignMode);
  const subVisible = useSubtitleStore((s) => s.visible);
  const setSubVisible = useSubtitleStore((s) => s.setVisible);
  const setSubDelaySecs = useSubtitleStore((s) => s.setDelaySecs);
  const clearSubLoadedTrack = useSubtitleStore((s) => s.clearLoadedTrack);
  const loadedSubPath = useSubtitleStore((s) => s.originalFilePath ?? s.loadedFilePath);
  const tracks = usePlayerStore((s) => s.tracks);
  const detectedSubLangs = usePlayerStore((s) => s.detectedSubLangs);
  const introVideoKey = useIntroStore((s) => s.videoKey);
  const introChapters = useIntroStore((s) => s.chapters);
  const introSegments = useIntroStore((s) => s.segments);
  const manualIntro = useIntroStore((s) => s.manualIntro);
  const detectedOutro = useIntroStore((s) => s.outro);
  const introDismissedKeys = useIntroStore((s) => s.dismissedKeys);
  const pushNote = useNotificationStore((s) => s.push);
  const notificationCount = useNotificationStore((s) => s.items.length);

  const playlistItems = usePlaylistStore((s) => s.items);
  const playlistIndex = usePlaylistStore((s) => s.currentIndex);
  const folderName = usePlaylistStore((s) => s.folderName);
  const playlistQueueCount = usePlaylistStore((s) => s.queue.length);
  const hasFolderEpisodes = hasEpisodesDrawerAccess(
    playlistItems,
    folderName,
    playlistQueueCount,
  );
  const autoPlayNext = usePlaylistStore((s) => s.autoPlayNext);
  const followPartyEpisode = usePlaylistStore((s) => s.followPartyEpisode);
  const setAutoPlayNext = usePlaylistStore((s) => s.setAutoPlayNext);
  const setFollowPartyEpisode = usePlaylistStore((s) => s.setFollowPartyEpisode);
  const activePlaylistItem =
    playlistIndex >= 0 && playlistIndex < playlistItems.length
      ? playlistItems[playlistIndex]
      : null;
  const currentRoomNickname = useRecentRoomsStore((s) => {
    const cleanCode = roomCode.trim();
    if (!cleanCode) return "";
    const id = buildRecentRoomId(
      cleanCode,
      normalizeRecentServerHost(serverEndpoint),
      literalRoom,
    );
    return s.rooms.find((r) => r.id === id)?.nickname?.trim() ?? "";
  });
  const streamRole = useStreamStore((s) => s.role);
  const activeStream = useStreamStore((s) => s.activeStream);
  const effectiveHeaderFileName =
    streamRole === "viewer" ? (activeStream?.mediaName || selectedFileName) : selectedFileName;
  const displayMedia = formatDisplayMediaTitle(effectiveHeaderFileName || "");
  const cleanHeaderTitle = effectiveHeaderFileName
    ? displayMedia.subtitle
      ? `${displayMedia.subtitle} — ${displayMedia.title}`
      : displayMedia.title || effectiveHeaderFileName
    : roomCode
      ? currentRoomNickname || (getLocale() === "ar" ? "غرفة المشاهدة" : "Watch Theater")
      : (getLocale() === "ar" ? "مشغل الفيديو" : "Media Player");
  const headerEpisodeBadge =
    activePlaylistItem?.episodeBadge ||
    (streamRole === "viewer" && activeStream?.mediaName
      ? (() => {
          const ep = parseEpisodeCode(activeStream.mediaName);
          return ep ? formatEpisodeBadge(ep) : null;
        })()
      : null);

  const showcaseCfg = import.meta.env.DEV ? getActiveShowcaseConfig() : null;
  const [sideTab, setSideTab] = useState<SideTab>(showcaseCfg?.initialTab ?? "room");
  const [panelOpen, setPanelOpen] = useState(Boolean(showcaseCfg?.initialTab));
  const [chromeIdle, setChromeIdle] = useState(false);
  const [isDragActive, setIsDragActive] = useState(false);
  const [viewportTick, setViewportTick] = useState(0);
  const [seekSettledTick, setSeekSettledTick] = useState(0);
  const [recoveryTick, setRecoveryTick] = useState(0);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [popoverPos, setPopoverPos] = useState<CapsulePopoverLayout | null>(null);
  const [windowWidth, setWindowWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  const [chatResizing, setChatResizing] = useState(false);
  const [chatLayoutTransitioning, setChatLayoutTransitioning] = useState(false);
  const [surfaceHoldPending, setSurfaceHoldPending] = useState(false);
  const chatTransitionTimerRef = useRef<number | null>(null);
  const chatTransitionSeqRef = useRef(0);
  const surfaceHoldTimerRef = useRef<number | null>(null);
  const surfaceRestoreSeqRef = useRef(0);

  const chatSidebarOpen = useChatStore((s) => s.chatOpen);
  const chatSidebarWidth = useChatStore((s) => s.sidebarWidth);
  const unreadChatCount = useChatStore((s) => s.unreadCount);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const reducedMotion = useAppStore((s) => s.reducedMotion);
  const chatTriggerPlacement = useAppStore((s) => s.chatTriggerPlacement);
  const chatEdgeTabMode = useAppStore((s) => s.chatEdgeTabMode);
  const chatEdgeTabShape = useAppStore((s) => s.chatEdgeTabShape);
  const [edgeTabHovered, setEdgeTabHovered] = useState(false);
  const [mutedSpeechHint, setMutedSpeechHint] = useState(false);
  const [brbResumeCount, setBrbResumeCount] = useState<number | null>(null);
  const partyBrb = useSyncStore((s) => s.partyBrb);
  const [brbNowMs, setBrbNowMs] = useState(() => Date.now());
  const wasBrbActiveRef = useRef(false);
  const brbResumedBySelfRef = useRef(false);
  const brbCountdownTimersRef = useRef<number[]>([]);
  const stageClickTimerRef = useRef<number | null>(null);
  const voiceEnabled = useVoiceStore((s) => s.voiceEnabled);
  const voiceJoined = useVoiceStore((s) => s.joined);
  const voiceMuted = useVoiceStore((s) => s.muted);
  const micCue = useVoiceStore((s) => s.micCue);
  const brbCountdownPresence = usePresencePayload(
    brbResumeCount !== null && brbResumeCount > 0 ? brbResumeCount : null,
    180,
  );
  const mutedSpeechHintPresence = useAnimatedPresence(mutedSpeechHint && voiceMuted, 170);
  const avatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const syncPhase = useSyncStore((s) => s.status.state);
  const participantCount = useSyncStore((s) => s.participants.length);
  const participantKey = useSyncStore((s) =>
    s.participants
      .map((p) => p.username.trim().toLowerCase())
      .sort()
      .join(","),
  );
  const lastAvatarIdRef = useRef(avatarId);

  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    let hideTimer: number | null = null;
    const unlistenPromise = listen("voice://muted-speech", () => {
      if (!active) return;
      setMutedSpeechHint(true);
      if (hideTimer !== null) window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        if (active) setMutedSpeechHint(false);
      }, 4500);
    });
    return () => {
      active = false;
      if (hideTimer !== null) window.clearTimeout(hideTimer);
      void unlistenPromise.then((u) => u()).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (!roomCode) {
      wasBrbActiveRef.current = false;
      brbResumedBySelfRef.current = false;
      setBrbResumeCount(null);
      return;
    }
    if (partyBrb?.active) {
      wasBrbActiveRef.current = true;
      brbResumedBySelfRef.current = false;
      setBrbResumeCount(null);
      setBrbNowMs(Date.now());
      const id = window.setInterval(() => {
        const now = Date.now();
        setBrbNowMs(now);
        if (now >= partyBrb.endsAtMs) {
          const syncNow = useSyncStore.getState();
          const effUser = resolveEffectiveUsername(syncNow.status, useAppStore.getState().username);
          const lock = getControllerLockState(
            syncNow.status.state === "connected",
            syncNow.participants,
            effUser,
            syncNow.roomControl,
          );
          const isInitiator =
            partyBrb.by.trim().length > 0 &&
            partyBrb.by.trim().toLowerCase() === effUser.trim().toLowerCase();
          if (isInitiator || (!lock.lockedForLocalUser && (lock.localIsHost || lock.localIsController))) {
            brbResumedBySelfRef.current = true;
          }
          syncNow.setPartyBrb(null);
        }
      }, 500);
      return () => {
        window.clearInterval(id);
        setBrbResumeCount(null);
      };
    }
    if (wasBrbActiveRef.current) {
      wasBrbActiveRef.current = false;
      for (const id of brbCountdownTimersRef.current) window.clearTimeout(id);
      brbCountdownTimersRef.current = [];
      setBrbResumeCount(3);
      const t1 = window.setTimeout(() => setBrbResumeCount(2), 1000);
      const t2 = window.setTimeout(() => setBrbResumeCount(1), 2000);
      const t3 = window.setTimeout(() => {
        brbCountdownTimersRef.current = [];
        setBrbResumeCount(null);
        const shouldPlay = brbResumedBySelfRef.current;
        brbResumedBySelfRef.current = false;
        const p = usePlayerStore.getState();
        if (shouldPlay && p.loaded && p.paused) {
          togglePlayback({ showFeedback: true });
        }
      }, 3000);
      brbCountdownTimersRef.current = [t1, t2, t3];
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
        window.clearTimeout(t3);
        brbCountdownTimersRef.current = [];
      };
    }
  }, [partyBrb, roomCode]);

  useEffect(() => {
    const onSelfResume = () => {
      brbResumedBySelfRef.current = true;
    };
    window.addEventListener("epilod:brb-resume-self", onSelfResume);
    return () => window.removeEventListener("epilod:brb-resume-self", onSelfResume);
  }, []);

  useEffect(() => {
    if (!roomCode || syncPhase !== "connected") {
      lastAvatarIdRef.current = avatarId;
      if (!roomCode) {
        void presenceRevokeRoomTokens();
      }
      return;
    }
    let cancelled = false;
    const avatarChanged = lastAvatarIdRef.current !== avatarId;
    lastAvatarIdRef.current = avatarId;
    const delayMs = avatarChanged ? 1500 : 500;
    const timer = window.setTimeout(() => {
      void syncSendAvatarPresence(avatarId).catch(() => undefined);
      const identity = getOrCreateWatcherIdentity();
      void (async () => {
        let roomHash = "";
        try {
          if (typeof crypto !== "undefined" && crypto.subtle) {
            const digest = await crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(roomCode),
            );
            roomHash = Array.from(new Uint8Array(digest), (b) =>
              b.toString(16).padStart(2, "0"),
            ).join("");
          }
        } catch {
          roomHash = "";
        }
        if (!roomHash || cancelled) return;
        const roomToken = await presenceIssueRoomToken(roomHash);
        if (cancelled || !roomToken) return;
        void syncSendWatcherCard(identity.watcherId, roomToken, avatarId).catch(() => undefined);
      })();
    }, delayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [roomCode, syncPhase, participantKey, avatarId]);

  const prevRoomParticipantCountRef = useRef(0);
  const pendingCreatedRoomNameRef = useRef<string | null>(null);
  const diagnosticsReqSeqRef = useRef(0);
  useEffect(() => {
    if (!roomCode || syncPhase !== "connected") {
      prevRoomParticipantCountRef.current = 0;
      if (!roomCode) {
        pendingCreatedRoomNameRef.current = null;
      }
      return;
    }
    const prevCount = prevRoomParticipantCountRef.current;
    prevRoomParticipantCountRef.current = participantCount;
    if (participantCount <= 1 || participantCount <= prevCount) return;

    const ctrlNow = useSyncStore.getState().roomControl;
    if (prevCount === 0 && !ctrlNow.localIsHost) return;
    if (!(ctrlNow.localIsHost || !ctrlNow.hostUsername)) return;

    const appNow = useAppStore.getState();
    const roomId = buildRecentRoomId(
      roomCode.trim(),
      normalizeRecentServerHost(appNow.serverEndpoint),
      literalRoom,
    );
    const savedNickname =
      useRecentRoomsStore.getState().rooms.find((r) => r.id === roomId)?.nickname?.trim() || "";
    if (!savedNickname) return;

    const timer = window.setTimeout(() => {
      void syncSendRoomName(savedNickname).catch(() => undefined);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [roomCode, syncPhase, participantCount, literalRoom]);

  useEffect(() => {
    void voiceSetMoviePlaying(loaded && !paused).catch(() => undefined);
  }, [loaded, paused]);

  const soloLoungeOpen = useFriendsStore((s) => s.soloLoungeOpen);
  const friendsDrawerOpen = useFriendsStore((s) => s.drawerOpen);
  const confirmDialogOpen = useConfirmStore((s) => s.pending !== null);
  const anyModalTrapActive = useHasActiveModalTrap();
  const elevateNotificationStrip =
    settingsOpen ||
    shortcutsOpen ||
    myRatingsOpen ||
    friendsDrawerOpen ||
    confirmDialogOpen ||
    anyModalTrapActive;
  const friendsSidebarMode = useFriendsStore((s) => s.sidebarMode);
  const setSoloLoungeOpen = useFriendsStore((s) => s.setSoloLoungeOpen);
  useEffect(() => {
    useChatStore.getState().setPartyTabActive(friendsSidebarMode !== "friends");
  }, [friendsSidebarMode]);
  const presencePrivacy = useFriendsStore((s) => s.presencePrivacy);

  useEffect(() => {
    voicePeerMapRef.current = null;
    voiceLeftAtRef.current.clear();
    lastVoiceInviteToastAtRef.current = 0;
  }, [roomCode]);

  useEffect(() => {
    const cleanRoom = roomCode.trim();
    if (!cleanRoom) return;
    const serverHost = normalizeRecentServerHost(serverEndpoint);
    if (!serverHost) return;
    const roomId = buildRecentRoomId(cleanRoom, serverHost, literalRoom);
    let cancelled = false;
    useChatStore.getState().setLoadingHistory(true);
    void loadChatHistoryPage(roomId, undefined, 80)
      .then((page) => {
        if (cancelled) return;
        const appNow = useAppStore.getState();
        if (appNow.roomCode.trim() !== cleanRoom) return;
        useChatStore.getState().hydrateRoomHistory(roomId, page.messages, page.hasMore);
      })
      .catch(() => {
        if (!cancelled) {
          useChatStore.getState().setLoadingHistory(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [roomCode, serverEndpoint, literalRoom]);

  const activePollForArchive = usePollStore((s) => s.activePoll);
  const activePollArchiveId = activePollForArchive?.id ?? null;
  const activePollArchiveClosed = activePollForArchive?.closed ?? false;
  const activePollArchiveExpiresAt = activePollForArchive?.expiresAtMs ?? 0;
  useEffect(() => {
    if (!activePollArchiveId) return;
    const finalizePoll = (pollId: string) => {
      const cur = usePollStore.getState().activePoll;
      if (!cur || cur.id !== pollId) return;
      if (!cur.closed && Date.now() < cur.expiresAtMs) return;
      const effUser = resolveEffectiveUsername(
        useSyncStore.getState().status,
        useAppStore.getState().username,
      );
      archivePollToChat(cur, effUser);
      usePollStore.getState().dismissPoll();
    };
    if (activePollArchiveClosed || Date.now() >= activePollArchiveExpiresAt) {
      finalizePoll(activePollArchiveId);
      return;
    }
    const timer = window.setTimeout(
      () => finalizePoll(activePollArchiveId),
      Math.max(0, activePollArchiveExpiresAt - Date.now()) + 250,
    );
    return () => window.clearTimeout(timer);
  }, [activePollArchiveId, activePollArchiveClosed, activePollArchiveExpiresAt]);
  const effectiveChatSidebarOpen = (Boolean(roomCode) ? chatSidebarOpen : soloLoungeOpen) && !miniMode;
  const chatSidebarPresence = useAnimatedPresence(effectiveChatSidebarOpen, 280);
  const {
    chatDocked,
    effectiveChatWidth,
  } = resolveDualSidebarLayout({
    windowWidth,
    partyOpen: false,
    partyPreferredWidth: 0,
    chatOpen: effectiveChatSidebarOpen || chatSidebarPresence.mounted,
    chatPreferredWidth: chatSidebarWidth,
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const lastLeftMarginRatioRef = useRef(-1);
  const lastMarginRatioRef = useRef(-1);
  const viewportTrackerRef = useRef(new ViewportSyncTracker());
  const soundTrackerRef = useRef(new RoomSoundTracker());
  const syncDisconnectTrackerRef = useRef(new SyncDisconnectTracker());
  const voicePeerMapRef = useRef<Record<string, boolean> | null>(null);
  const voiceLeftAtRef = useRef<Map<string, number>>(new Map());
  const lastVoiceInviteToastAtRef = useRef<number>(0);
  const [presencePopups, setPresencePopups] = useState<StagePresencePopupItem[]>([]);
  const presencePopupTimersRef = useRef<Map<string, number>>(new Map());
  const knownPresencePeersRef = useRef<Set<string> | null>(null);
  const recentPresenceLeftAtRef = useRef<Map<string, number>>(new Map());
  const recentPresenceJoinedAtRef = useRef<Map<string, number>>(new Map());
  const roomConnectInFlightRef = useRef(0);
  const presencePopupLastShownRef = useRef<Map<string, number>>(new Map());
  const roomEnteredAtRef = useRef(0);
  const episodeSwitchSettlingUntilRef = useRef<number>(0);
  const syncErrorGraceTimerRef = useRef<number | null>(null);
  const seamlessSeriesSwitchRef = useRef<boolean>(false);
  const [episodeTitleCard, setEpisodeTitleCard] = useState<EpisodeTitleCardState | null>(null);
  const episodeTitleCardTimersRef = useRef<{ hide?: number; rm?: number }>({});
  const pendingDeferredTitleCardRef = useRef<string | null>(null);
  const showEpisodeTitleCard = useCallback((rawFileName: string) => {
    const cleanName = rawFileName.trim();
    if (!cleanName) return;
    if (episodeTitleCardTimersRef.current.hide) {
      window.clearTimeout(episodeTitleCardTimersRef.current.hide);
    }
    if (episodeTitleCardTimersRef.current.rm) {
      window.clearTimeout(episodeTitleCardTimersRef.current.rm);
    }
    const code = parseEpisodeCode(cleanName);
    const badge = code ? formatEpisodeBadge(code) : null;
    const parsed = formatDisplayMediaTitle(cleanName);
    let eyebrow = getLocale() === "ar" ? "يُعرض الآن" : "Now Playing";
    let title = formatCleanMediaLabel(cleanName) || cleanName;
    if (badge) {
      const showName =
        parsed.subtitle ||
        parsed.title
          .replace(/(?:^|\s)(s\d{1,2}[\s._-]*e\d{1,3}|\d{1,2}x\d{1,3}|(?:episode|ep)\s*\d{1,3})(?=\s|$|-)/i, " ")
          .replace(/[\s-]+$/, "")
          .trim();
      const epTitle = parsed.subtitle ? parsed.title.trim() : "";
      if (showName) {
        eyebrow = showName;
        title = epTitle && epTitle.toLowerCase() !== showName.toLowerCase() ? `${badge} · ${epTitle}` : badge;
      }
    }
    const cardId = Date.now() + Math.random();
    setEpisodeTitleCard({ id: cardId, eyebrow, title, exiting: false });
    episodeTitleCardTimersRef.current.hide = window.setTimeout(() => {
      setEpisodeTitleCard((prev) => (prev && prev.id === cardId ? { ...prev, exiting: true } : prev));
      episodeTitleCardTimersRef.current.rm = window.setTimeout(() => {
        setEpisodeTitleCard((prev) => (prev && prev.id === cardId ? null : prev));
      }, 360);
    }, 2600);
  }, []);
  const pushPresencePopup = useCallback(
    (peerName: string, kind: "joined" | "left", didPause?: boolean) => {
      if (!shouldShowRoomNotification(useNotificationPrefsStore.getState().prefs)) return;
      const clean = peerName.trim();
      if (!clean || clean.startsWith("__ep_peek_")) return;
      const lower = clean.toLowerCase();
      const dupKey = `${kind}:${lower}`;
      const nowTs = Date.now();
      const lastShown = presencePopupLastShownRef.current.get(dupKey);
      if (lastShown !== undefined && nowTs - lastShown < 2800) return;
      presencePopupLastShownRef.current.set(dupKey, nowTs);
      const id = `${kind}:${lower}:${nowTs}:${Math.random().toString(36).slice(2, 6)}`;
      setPresencePopups([{ id, username: clean, kind, didPause, exiting: false }]);
      const hideTimer = window.setTimeout(() => {
        presencePopupTimersRef.current.delete(id);
        setPresencePopups((prev) =>
          prev.map((p) => (p.id === id ? { ...p, exiting: true } : p)),
        );
        const removeTimer = window.setTimeout(() => {
          presencePopupTimersRef.current.delete(`${id}:rm`);
          setPresencePopups((prev) => prev.filter((p) => p.id !== id));
        }, 290);
        presencePopupTimersRef.current.set(`${id}:rm`, removeTimer);
      }, 2800);
      presencePopupTimersRef.current.set(id, hideTimer);
    },
    [],
  );
  const dismissPresencePopup = useCallback((id: string) => {
    const t1 = presencePopupTimersRef.current.get(id);
    if (t1 !== undefined) {
      window.clearTimeout(t1);
      presencePopupTimersRef.current.delete(id);
    }
    setPresencePopups((prev) =>
      prev.map((p) => (p.id === id ? { ...p, exiting: true } : p)),
    );
    const removeTimer = window.setTimeout(() => {
      presencePopupTimersRef.current.delete(`${id}:rm`);
      setPresencePopups((prev) => prev.filter((p) => p.id !== id));
    }, 290);
    presencePopupTimersRef.current.set(`${id}:rm`, removeTimer);
  }, []);
  const mountedRef = useRef(true);
  const mpvLifecycleActiveRef = useRef(false);
  const mpvStartedRef = useRef(false);
  const mpvStartPromiseRef = useRef<Promise<void> | null>(null);
  const listenersReadyPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const loadInFlightRef = useRef(false);
  const activeBackendLoadGenRef = useRef(0);
  const loadLifecycleGuardRef = useRef(createMpvLoadLifecycleGuard());
  const roomSessionStartedRef = useRef(false);
  const netUsageReportedRef = useRef(false);
  const activeBackendRoomRef = useRef<string | null>(null);
  const roomEventFilterRef = useRef(createRoomEventFilter());
  const manualDisconnectRef = useRef(false);
  const pendingClaimEmptyRoomRef = useRef<string | null>(null);
  const panelOpenRef = useRef(false);
  const sideTabRef = useRef<SideTab>(sideTab);
  const contextMenuOpenRef = useRef(false);
  const barHoveredRef = useRef(false);
  const barLeaveCooldownUntilRef = useRef(0);
  const idleTimerRef = useRef<number | null>(null);
  const chromeIdleRef = useRef(false);
  chromeIdleRef.current = chromeIdle;
  const lastWakeTimerResetRef = useRef(0);
  const announcedFileKeyRef = useRef<string | null>(null);
  const autoReadyMarkedRef = useRef(false);
  const dialogOpenRef = useRef(false);
  const [nativeDialogOpen, setNativeDialogOpen] = useState(false);
  const leavingRef = useRef(false);
  const loadGenRef = useRef(0);
  const eofHandledLoadGenRef = useRef(-1);
  const lastTimePosRef = useRef(0);
  const lastLoopSyncAtRef = useRef(0);
  const introDetectGenRef = useRef(0);
  const introCheckedSigRef = useRef("");
  const autoSubFetchedKeyRef = useRef("");
  const autoLoadedPathRef = useRef<string | null>(null);
  const justAdvancedFromPathRef = useRef<string | null>(null);
  const recentLocalSwitchesRef = useRef<RecentEpisodeSwitch[]>([]);
  const lastManualMediaOpenAtRef = useRef<number | null>(null);
  const lastLocalCloseAtRef = useRef<number | null>(null);
  const closedFileKeysRef = useRef<Set<string>>(new Set());
  const hadLoadedFileInRoomRef = useRef<boolean>(false);
  const peerFileObservationsRef = useRef<Map<string, PeerFileObservation>>(new Map());
  const handledAutoOpenKeysRef = useRef<Set<string>>(new Set());
  const recentFollowTimestampsRef = useRef<number[]>([]);
  const pendingPairedSubRef = useRef<{ videoPath: string; subPath: string } | null>(null);
  const loadSubtitlePathRef = useRef<((path: string) => Promise<void>) | null>(null);
  const selectEpisodeAtIndexRef = useRef<
    ((index: number, trigger?: EpisodeLoadTrigger) => Promise<void>) | null
  >(null);
  const lastPeerFileRef = useRef<string | null>(null);
  const restoredAlignmentPairRef = useRef<string | null>(null);
  const resumeAppliedKeyRef = useRef<string | null>(null);
  const subPrefAppliedKeyRef = useRef<string | null>(null);
  const seriesTrackAppliedKeyRef = useRef<string | null>(null);
  const lastResumeSaveAtRef = useRef<number>(0);
  const watchedMarkedPathRef = useRef<string | null>(null);
  const jumpedFromEarlyToEndRef = useRef<boolean>(false);

  const markCurrentEpisodeWatchedIfEligible = useCallback((isEof = false) => {
    const appNow = useAppStore.getState();
    if (!appNow.trackWatchedEpisodes) return;
    const pNow = usePlayerStore.getState();
    if (!pNow.loaded || pNow.durationSecs <= 0 || !appNow.selectedFilePath) return;
    if (!isEof && pNow.positionSecs < pNow.durationSecs * 0.9) return;
    if (jumpedFromEarlyToEndRef.current) return;
    if (watchedMarkedPathRef.current === appNow.selectedFilePath) return;

    const plNow = usePlaylistStore.getState();
    if (!isLikelySeriesPlaylist(plNow.items, plNow.folderName)) return;
    const folderPath = extractParentFolderPath(plNow.items[0].path);
    if (!folderPath) return;
    const epItem = plNow.items[plNow.currentIndex] ?? appNow.selectedFileName ?? appNow.selectedFilePath;
    const epKey = buildEpisodeKey(epItem);
    const seriesKey = useSeriesProgressStore.getState().upsertSeries({
      folderPath,
      folderName: plNow.folderName || "Series",
      lastEpisodeKey: epKey,
      totalEpisodes: plNow.items.length,
    });
    if (seriesKey) {
      useSeriesProgressStore.getState().markWatched(seriesKey, epKey, true);
      watchedMarkedPathRef.current = appNow.selectedFilePath;
    }
  }, []);

  const streamDataMode = useStreamStore((s) => s.dataMode);
  const [joiningStream, setJoiningStream] = useState(false);
  const [streamFirstFrameRevealed, setStreamFirstFrameRevealed] = useState(false);
  const [streamBackdropUrls, setStreamBackdropUrls] = useState<string[]>([]);
  const lastRevealedMediaNameRef = useRef<string | null>(null);
  const lastCurtainStreamRef = useRef<{ mediaName: string; hostUsername: string } | null>(null);
  if (activeStream) {
    lastCurtainStreamRef.current = {
      mediaName: activeStream.mediaName,
      hostUsername: activeStream.hostUsername,
    };
  }
  const streamBufferingOverlay = useStreamStore((s) => s.isBufferingOverlay);
  const streamBigSeekSecs = useStreamStore((s) => s.bigSeekPendingSecs);
  const [bigSeekGraceReady, setBigSeekGraceReady] = useState(
    () => showcaseCfg?.scene === "buffering" && streamBigSeekSecs !== null,
  );
  useEffect(() => {
    if (streamBigSeekSecs === null) {
      setBigSeekGraceReady(false);
      return;
    }
    if (showcaseCfg?.scene === "buffering") {
      setBigSeekGraceReady(true);
      return;
    }
    const timer = window.setTimeout(() => setBigSeekGraceReady(true), 320);
    return () => window.clearTimeout(timer);
  }, [streamBigSeekSecs, showcaseCfg?.scene]);
  const streamWavePayload =
    streamRole === "viewer" && (streamBufferingOverlay || (streamBigSeekSecs !== null && bigSeekGraceReady))
      ? streamBigSeekSecs !== null
        ? { mode: "seek" as const, timeLabel: formatClock(streamBigSeekSecs) }
        : { mode: "buffering" as const, timeLabel: null }
      : null;
  const streamPillPresence = usePresencePayload(streamWavePayload, 240);
  const alignPillPresence = useAnimatedPresence(
    syncStatus.state === "connected" && alignMode && !panelOpen,
    170,
  );
  const loadP2pStreamIntoMpvRef = useRef<
    ((params: {
      sessionId: string;
      epoch: number;
      startSecs: number;
      isEpochReload: boolean;
    }) => Promise<void>) | null
  >(null);
  const handleLeaveActiveStreamRef = useRef<
    ((options?: boolean | { force?: boolean; clearActiveStream?: boolean }) => Promise<void>) | null
  >(null);
  const handleWatchActiveStreamRef = useRef<(() => Promise<void>) | null>(null);
  const streamActionInFlightRef = useRef(false);
  const streamJoinAbortRef = useRef(false);
  const streamReadyChimePlayedForRef = useRef<string | null>(null);
  const roomParticipants = useSyncStore((s) => s.participants);
  const effectiveLocalUserForStream = resolveEffectiveUsername(syncStatus, username)
    .trim()
    .toLowerCase();
  const peerHasMedia = roomParticipants.some(
    (p) =>
      p.username.trim().toLowerCase() !== effectiveLocalUserForStream &&
      Boolean(p.fileName),
  );
  const cacheDebounceTimerRef = useRef<number | null>(null);
  const audioSuggestTimerRef = useRef<number | null>(null);
  const audioSuggestedSessionRef = useRef<string | null>(null);
  const bigSeekClearTimerRef = useRef<number | null>(null);
  const bufferVisibleSinceRef = useRef<number | null>(null);
  const bufferHideTimerRef = useRef<number | null>(null);
  const epochReloadTimerRef = useRef<number | null>(null);
  const pendingEpochReloadRef = useRef<{ sessionId: string; epoch: number; startSecs: number } | null>(null);
  const lastLoadedStreamEpochRef = useRef<{ sessionId: string; epoch: number; startSecs: number } | null>(null);
  const streamEpochReloadAtRef = useRef<number>(0);
  const streamErrorRecoveryRef = useRef<{ count: number; windowStartMs: number }>({
    count: 0,
    windowStartMs: 0,
  });
  const prewarmedNextPathRef = useRef<string | null>(null);
  const encoderPreprobedRef = useRef(false);
  const hwdecWatchStartRef = useRef<{ startedAtMs: number; initialDrops: number | null }>({
    startedAtMs: 0,
    initialDrops: null,
  });

  useEffect(() => {
    let active = true;
    void isNetworkMetered()
      .then((metered) => {
        if (active && metered) {
          useStreamStore.getState().setDataMode("saver");
          void streamSetDataMode("saver").catch(() => undefined);
        }
      })
      .catch(() => undefined);
    const cleanups: Array<() => void> = [];
    void Promise.all([
      onStreamStarted((info) => {
        if (!active) return;
        const prev = useStreamStore.getState();
        const effectiveLocalUser = resolveEffectiveUsername(
          useSyncStore.getState().status,
          useAppStore.getState().username,
        )
          .trim()
          .toLowerCase();
        const incomingHost = info.hostUsername.trim().toLowerCase();
        const isSelfHost =
          prev.role === "host" ||
          (Boolean(effectiveLocalUser) && incomingHost === effectiveLocalUser);
        const isSameHostMediaUpdate =
          prev.activeStream !== null &&
          prev.activeStream.hostUsername.trim().toLowerCase() === incomingHost &&
          prev.activeStream.mediaName === info.mediaName;
        const isSeamlessReplace =
          prev.role === "viewer" &&
          prev.activeStream !== null &&
          prev.activeStream.sessionId !== info.sessionId;
        prev.setActiveStream(info);
        prev.expireStreamRequest();
        if (isSeamlessReplace) {
          if (!isSameHostMediaUpdate) {
            useIntroStore.getState().resetForVideo(null);
            usePlayerStore.getState().setEndedAtEof(false);
          }
          const replaceStartSecs = isSameHostMediaUpdate
            ? usePlayerStore.getState().positionSecs || 0
            : 0;
          void streamViewerJoin({
            sessionId: info.sessionId,
            hostUsername: info.hostUsername,
            mediaName: info.mediaName,
            durationSecs: info.durationSecs ?? null,
            segDurationMs: info.segDurationMs ?? null,
            startSecs: replaceStartSecs,
            startSegIdx: info.startSegIdx ?? null,
            alignedStartSecs: info.alignedStartSecs ?? null,
          })
            .then(async (joined) => {
              await loadP2pStreamIntoMpvRef.current?.({
                sessionId: joined.sessionId,
                epoch: joined.epoch ?? 1,
                startSecs: joined.startSecs ?? replaceStartSecs,
                isEpochReload: true,
              });
            })
            .catch(() => undefined);
          return;
        }
        if (isSelfHost || isSameHostMediaUpdate) {
          return;
        }
        const playing = usePlayerStore.getState().loaded && !usePlayerStore.getState().paused;
        const requestedAt = prev.autoJoinRequestedAtMs;
        const shouldAutoJoinRequested =
          requestedAt !== null &&
          Date.now() - requestedAt <= 90_000 &&
          prev.role === "idle" &&
          incomingHost !== effectiveLocalUser;
        if (shouldAutoJoinRequested) {
          prev.clearStreamRequestPending();
          void handleWatchActiveStreamRef.current?.();
          return;
        }
        playSoundCue("streamStarted", { moviePlaying: playing });
        // Skip duplicate toast when user is already looking at the lobby hero switching to Live Stream Ready.
        if (!usePlayerStore.getState().loaded && Boolean(useAppStore.getState().roomCode)) {
          return;
        }
        const cleanMedia = formatReadableMediaName(info.mediaName).label || info.mediaName;
        pushNote(
          "info",
          tr("stream.startedToast", { name: info.hostUsername, media: cleanMedia }),
          undefined,
          "stream:started",
        );
      }),
      onStreamStopped(({ sessionId }) => {
        if (!active) return;
        const st = useStreamStore.getState();
        const matchedActive =
          st.activeStream !== null && st.activeStream.sessionId === sessionId;
        if (st.role === "viewer" && matchedActive) {
          void handleLeaveActiveStreamRef.current?.({ force: true, clearActiveStream: true });
        } else if (!st.activeStream || matchedActive) {
          st.reset();
          setJoiningStream(false);
          setStreamFirstFrameRevealed(false);
          lastRevealedMediaNameRef.current = null;
          usePlayerStore.getState().setFrozenFrame(null);
        }
        if (matchedActive) {
          playSoundCue("streamStopped", {
            moviePlaying: usePlayerStore.getState().loaded && !usePlayerStore.getState().paused,
          });
        }
      }),
      onStreamRequested(({ username: requester }) => {
        if (!active) return;
        const st = useStreamStore.getState();
        const hasLocal = Boolean(useAppStore.getState().selectedFilePath);
        if (!hasLocal || st.role !== "idle" || st.activeStream !== null) {
          return;
        }
        const { accepted, playChime } = st.recordIncomingStreamRequest(requester);
        if (accepted && playChime) {
          playSoundCue("streamRequestNudge", {
            moviePlaying: usePlayerStore.getState().loaded && !usePlayerStore.getState().paused,
          });
        }
      }),
      onStreamBigSeekStart(({ targetSecs }) => {
        if (!active) return;
        streamEpochReloadAtRef.current = Date.now();
        lastTimePosRef.current = targetSecs;
        usePlayerStore.getState().setPositionSecs(targetSecs);
        useStreamStore.getState().setBigSeekPendingSecs(targetSecs);
        void captureStreamSeekFrame()
          .then((snap) => {
            if (!active || !snap) return;
            usePlayerStore.getState().setFrozenFrame(snap);
          })
          .catch(() => undefined);
      }),
      onStreamBigSeekReady(({ targetSecs, sessionId, epoch, gapSkipped }) => {
        if (!active) return;
        const st = useStreamStore.getState();
        if (st.role !== "viewer") return;
        lastTimePosRef.current = targetSecs;
        usePlayerStore.getState().setPositionSecs(targetSecs);
        if (
          gapSkipped &&
          sessionId &&
          typeof epoch === "number" &&
          st.activeStream?.sessionId === sessionId
        ) {
          const liveRoomPos = useSyncStore.getState().liveRoomPositionSecs;
          const settledTargetSecs =
            Number.isFinite(liveRoomPos) &&
            liveRoomPos >= targetSecs &&
            liveRoomPos <= targetSecs + 6.0
              ? Math.max(targetSecs, liveRoomPos)
              : targetSecs;
          lastTimePosRef.current = settledTargetSecs;
          usePlayerStore.getState().setPositionSecs(settledTargetSecs);
          void loadP2pStreamIntoMpvRef.current?.({
            sessionId,
            epoch,
            startSecs: settledTargetSecs,
            isEpochReload: true,
          })?.catch(() => undefined);
        } else {
          safeMpvCall(
            mpvSeek(targetSecs, { preview: false, clientSeekSeq: nextClientSeekSeq() }),
            "streamBigSeekReady:mpvSeek",
          );
        }
        if (!useSyncStore.getState().localReady) {
          window.setTimeout(() => {
            if (!active) return;
            const nowSt = useStreamStore.getState();
            if (nowSt.role !== "viewer" || !nowSt.activeStream) return;
            void streamGetSwarmStats()
              .then((stats) => {
                if (!active || !stats) return;
                const sNow = useStreamStore.getState();
                sNow.setSwarmStats(stats);
                sNow.setBufferedAheadMs(stats.bufferedAheadMs ?? 0);
                if (!sNow.activeStream) return;
                const durMs = (usePlayerStore.getState().durationSecs || 0) * 1000;
                const posMs = (usePlayerStore.getState().positionSecs || 0) * 1000;
                const remainingMs = durMs > 0 ? Math.max(0, durMs - posMs) : 60_000;
                const minBufMs = computeStreamStartBufferMs(
                  sNow.bitrateKbps || sNow.activeStream.bitrateKbps,
                  remainingMs,
                  sNow.dataMode === "saver",
                );
                if (
                  isStreamReadyToPlay("viewer", stats.bufferedAheadMs ?? 0, minBufMs) &&
                  !useSyncStore.getState().localReady
                ) {
                  useSyncStore.getState().setLocalReady(true);
                  void syncSetReady(true, true).catch(() => undefined);
                }
              })
              .catch(() => undefined);
          }, 250);
        }
        if (bigSeekClearTimerRef.current !== null) {
          window.clearTimeout(bigSeekClearTimerRef.current);
        }
        bigSeekClearTimerRef.current = window.setTimeout(() => {
          bigSeekClearTimerRef.current = null;
          if (!active) return;
          const nowSt = useStreamStore.getState();
          if (nowSt.role === "viewer" && nowSt.bigSeekPendingSecs !== null) {
            nowSt.setBigSeekPendingSecs(null);
            usePlayerStore.getState().setFrozenFrame(null);
          }
        }, 1_500);
      }),
      onStreamFailoverPromote(() => {
        if (!active) return;
        const filePath = useAppStore.getState().selectedFilePath;
        if (!filePath) return;
        const st = useStreamStore.getState();
        void streamHostStart({
          filePath,
          targetKbps: st.bitrateKbps || 750,
          maxHeight: 720,
          replace: true,
          startSecs: usePlayerStore.getState().positionSecs || 0,
        })
          .then((res) => {
            if (!active) return;
            const promotedMsg = tr("stream.failoverPromoted");
            const hostUsername = resolveEffectiveUsername(
              useSyncStore.getState().status,
              useAppStore.getState().username,
            );
            const sessionId = res.sessionId;
            useStreamStore.getState().setRole("host");
            useStreamStore.getState().setFailoverNotice(promotedMsg);
            useStreamStore.getState().setActiveStream({
              sessionId,
              hostUsername,
              mode: res.mode,
              mediaName: useAppStore.getState().selectedFileName || "Stream",
              durationSecs: res.durationSecs,
              segDurationMs: res.segDurationMs,
              bitrateKbps: st.bitrateKbps || 750,
              hasHdr: res.hasHdr,
            });
            playSoundCue("streamReadyLock", { moviePlaying: true });
            pushNote("info", promotedMsg);
            void streamExtractEmbeddedSubtitles(filePath)
              .then(async (subs) => {
                const isStillActive = () => {
                  const cur = useStreamStore.getState();
                  return (
                    active &&
                    cur.role === "host" &&
                    cur.activeStream?.sessionId === sessionId &&
                    useAppStore.getState().selectedFilePath === filePath
                  );
                };
                if (!isStillActive()) return;
                await shareExtractedStreamSubtitles(subs, isStillActive);
              })
              .catch(() => undefined);
          })
          .catch(() => {
            if (active) {
              pushNote("error", tr("stream.errorStart"));
              playSoundCue("errorTone");
            }
          });
      }),
      onStreamNatBlocked(() => {
        if (!active) return;
        streamJoinAbortRef.current = true;
        useStreamStore.getState().setNatBlocked(true);
        setLoadingMedia(false);
        pushNote("error", tr("stream.natBlockedToast"));
        void handleLeaveActiveStreamRef.current?.(true);
      }),
      onStreamEpochReload(({ sessionId, epoch, startSecs }) => {
        if (!active) return;
        const st = useStreamStore.getState();
        if (st.role !== "viewer" || st.activeStream?.sessionId !== sessionId) return;
        pendingEpochReloadRef.current = { sessionId, epoch, startSecs };
        if (epochReloadTimerRef.current !== null) {
          window.clearTimeout(epochReloadTimerRef.current);
        }
        epochReloadTimerRef.current = window.setTimeout(() => {
          epochReloadTimerRef.current = null;
          const pending = pendingEpochReloadRef.current;
          pendingEpochReloadRef.current = null;
          if (!active || !pending) return;
          const cur = useStreamStore.getState();
          if (cur.role !== "viewer" || cur.activeStream?.sessionId !== pending.sessionId) return;
          const last = lastLoadedStreamEpochRef.current;
          if (
            last &&
            last.sessionId === pending.sessionId &&
            last.epoch === pending.epoch &&
            Math.abs(last.startSecs - pending.startSecs) < 4.5
          ) {
            return;
          }
          const liveRoomPos = useSyncStore.getState().liveRoomPositionSecs;
          const settledStartSecs =
            Number.isFinite(liveRoomPos) &&
            liveRoomPos >= pending.startSecs &&
            liveRoomPos <= pending.startSecs + 6.0
              ? Math.max(pending.startSecs, liveRoomPos)
              : pending.startSecs;
          streamEpochReloadAtRef.current = Date.now();
          lastTimePosRef.current = settledStartSecs;
          usePlayerStore.getState().setPositionSecs(settledStartSecs);
          void loadP2pStreamIntoMpvRef.current?.({
            sessionId: pending.sessionId,
            epoch: pending.epoch,
            startSecs: settledStartSecs,
            isEpochReload: true,
          });
        }, 45);
      }),
      onStreamBitrateAdapted(({ bitrateKbps, maxHeight, requestedBy }) => {
        if (!active) return;
        const st = useStreamStore.getState();
        if (st.role !== "host" && st.role !== "viewer") return;
        st.setBitrateKbps(bitrateKbps);
        if (st.activeStream) {
          st.setActiveStream({
            ...st.activeStream,
            bitrateKbps,
          });
        }
        if (st.qualityPreset !== "audio" && !st.audioOnlyEmergency && maxHeight > 0) {
          const candidates = (["low", "medium", "high"] as const).map((k) => ({
            k,
            d: Math.abs(STREAM_QUALITY_PROFILES[k].maxHeight - maxHeight),
          }));
          candidates.sort((a, b) => a.d - b.d);
          const matched = candidates[0].k;
          if (st.qualityPreset !== matched) st.setQualityPreset(matched);
        }
        if (st.role !== "host") {
          if (maxHeight > 0) {
            void mpvSetStreamCinemaRestore(maxHeight <= 480);
          }
          return;
        }
        const isArNow = getLocale() === "ar";
        const msg = requestedBy
          ? isArNow
            ? `عدّل ${requestedBy} جودة البث إلى ${maxHeight}p`
            : `${requestedBy} adjusted stream quality to ${maxHeight}p`
          : tr("stream.bitrateAdapted", { kbps: String(bitrateKbps), height: String(maxHeight) });
        pushNote("info", msg, 3500, "stream:abr");
      }),
      onStreamQualityRequest(({ requestedBy, targetKbps, maxHeight }) => {
        if (!active) return;
        const st = useStreamStore.getState();
        if (st.role !== "host") return;
        const isArNow = getLocale() === "ar";
        const displayPeer = maskPeerDisplayName(
          requestedBy,
          useAppStore.getState().hideParticipants,
          isArNow,
        );
        const isAutoReq = targetKbps <= 0 || maxHeight <= 0;
        const matchedPreset = isAutoReq
          ? ("auto" as const)
          : (["low", "medium", "high"] as const)
              .map((k) => ({
                k,
                d: Math.abs(STREAM_QUALITY_PROFILES[k].maxHeight - maxHeight),
              }))
              .sort((a, b) => a.d - b.d)[0].k;
        const msg = isAutoReq
          ? isArNow
            ? `طلب ${displayPeer} ضبط جودة البث تلقائياً`
            : `${displayPeer} requested Auto stream quality`
          : isArNow
            ? `طلب ${displayPeer} تغيير جودة البث إلى ${maxHeight}p`
            : `${displayPeer} requested ${maxHeight}p stream quality`;
        playSoundCue("streamRequestNudge", {
          moviePlaying: usePlayerStore.getState().loaded && !usePlayerStore.getState().paused,
        });
        useNotificationStore.getState().push(
          "info",
          msg,
          16000,
          "stream:quality-req",
          {
            label: isArNow ? "موافقة" : "Approve",
            onClick: () => {
              const cur = useStreamStore.getState();
              if (cur.role !== "host") return;
              if (isAutoReq) {
                cur.setQualityPreset("auto");
                void startOrUpdateHostStream(
                  "auto",
                  true,
                  tr("stream.subtitlesExtractedToast"),
                ).catch(() => {
                  pushNote("error", tr("stream.errorStart"));
                  playSoundCue("errorTone");
                });
                return;
              }
              void streamHostSetQuality(targetKbps, maxHeight)
                .then((adapted) => {
                  if (adapted) {
                    const sNow = useStreamStore.getState();
                    sNow.setQualityPreset(matchedPreset);
                    sNow.setBitrateKbps(targetKbps);
                    return;
                  }
                  useStreamStore.getState().setQualityPreset(matchedPreset);
                  return startOrUpdateHostStream(
                    matchedPreset,
                    true,
                    tr("stream.subtitlesExtractedToast"),
                  );
                })
                .catch(() => {
                  pushNote("error", tr("stream.errorStart"));
                  playSoundCue("errorTone");
                });
            },
          },
          requestedBy,
        );
      }),
      onStreamViewerBufferingHold(({ holding }) => {
        if (!active) return;
        if (!holding) {
          useNotificationStore.getState().dismissByTag("stream:viewer-hold");
          return;
        }
        const st = useStreamStore.getState();
        if (st.role !== "host") return;
        const isArNow = getLocale() === "ar";
        useNotificationStore.getState().push(
          "warn",
          tr("stream.waitingViewerBuffer"),
          18000,
          "stream:viewer-hold",
          {
            label: isArNow ? "تشغيل الآن" : "Play now",
            onClick: () => {
              void syncUserPlay(usePlayerStore.getState().positionSecs).catch(() => undefined);
            },
          },
        );
      }),
      onMpvDecoderFrameDrops((count) => {
        if (!active) return;
        const st = useStreamStore.getState();
        if (st.role !== "viewer" || st.hwdecFallbackActive) return;
        const now = Date.now();
        if (hwdecWatchStartRef.current.startedAtMs === 0) {
          hwdecWatchStartRef.current = { startedAtMs: now, initialDrops: count };
          return;
        }
        const elapsedMs = now - hwdecWatchStartRef.current.startedAtMs;
        if (elapsedMs > 10_000) return;
        const base = hwdecWatchStartRef.current.initialDrops ?? count;
        if (count - base > 36) {
          st.setHwdecFallbackActive(true);
          safeMpvCall(mpvSetHwdec("no"), "hwdecFallback");
          pushNote("info", tr("stream.hwdecFallbackToast"));
        }
      }),
      onMpvPausedForCache((pausedForCache, loadGen, frontendGen) => {
        if (
          !active ||
          !loadLifecycleGuardRef.current.acceptEvent("other", loadGen, undefined, frontendGen)
        ) {
          return;
        }
        if (cacheDebounceTimerRef.current !== null) {
          window.clearTimeout(cacheDebounceTimerRef.current);
          cacheDebounceTimerRef.current = null;
        }
        if (bufferHideTimerRef.current !== null) {
          window.clearTimeout(bufferHideTimerRef.current);
          bufferHideTimerRef.current = null;
        }
        if (audioSuggestTimerRef.current !== null) {
          window.clearTimeout(audioSuggestTimerRef.current);
          audioSuggestTimerRef.current = null;
        }
        if (!pausedForCache) {
          const shownAt = bufferVisibleSinceRef.current;
          const elapsed = shownAt !== null ? Date.now() - shownAt : 400;
          if (shownAt !== null && elapsed < 400) {
            bufferHideTimerRef.current = window.setTimeout(() => {
              bufferHideTimerRef.current = null;
              bufferVisibleSinceRef.current = null;
              if (active) {
                useStreamStore.getState().setIsBufferingOverlay(false);
              }
            }, 400 - elapsed);
          } else {
            bufferVisibleSinceRef.current = null;
            useStreamStore.getState().setIsBufferingOverlay(false);
          }
          return;
        }
        if (useStreamStore.getState().role !== "viewer") return;
        if (useStreamStore.getState().isBufferingOverlay) return;
        cacheDebounceTimerRef.current = window.setTimeout(() => {
          cacheDebounceTimerRef.current = null;
          if (active && useStreamStore.getState().role === "viewer") {
            bufferVisibleSinceRef.current = Date.now();
            useStreamStore.getState().setIsBufferingOverlay(true);
            if (audioSuggestTimerRef.current !== null) {
              window.clearTimeout(audioSuggestTimerRef.current);
            }
            audioSuggestTimerRef.current = window.setTimeout(() => {
              audioSuggestTimerRef.current = null;
              if (!active) return;
              const sNow = useStreamStore.getState();
              const sid = sNow.activeStream?.sessionId ?? null;
              if (
                sNow.role !== "viewer" ||
                !sNow.isBufferingOverlay ||
                sNow.audioOnlyEmergency ||
                !sid ||
                audioSuggestedSessionRef.current === sid
              ) {
                return;
              }
              if (sNow.bitrateKbps > 0 && sNow.bitrateKbps <= 140) {
                audioSuggestedSessionRef.current = sid;
                const isArNow = getLocale() === "ar";
                useNotificationStore.getState().push(
                  "warn",
                  isArNow
                    ? "اتصالك بطيء جداً — يمكنك التبديل لصوت وترجمة فقط لمتابعة بدون تقطيع."
                    : "Connection is very slow — switch to Audio + Subtitles for smooth playback.",
                  12000,
                  "stream:audio-suggest",
                  {
                    label: isArNow ? "صوت فقط" : "Audio Only",
                    onClick: () => {
                      toggleStreamAudioOnlyEmergency(true);
                    },
                  },
                );
              }
            }, 7_500);
          }
        }, 900);
      }),
    ]).then((fns) => {
      if (!active) {
        fns.forEach((fn) => fn());
        return;
      }
      cleanups.push(...fns);
    });
    return () => {
      active = false;
      if (cacheDebounceTimerRef.current !== null) {
        window.clearTimeout(cacheDebounceTimerRef.current);
        cacheDebounceTimerRef.current = null;
      }
      if (bufferHideTimerRef.current !== null) {
        window.clearTimeout(bufferHideTimerRef.current);
        bufferHideTimerRef.current = null;
      }
      if (audioSuggestTimerRef.current !== null) {
        window.clearTimeout(audioSuggestTimerRef.current);
        audioSuggestTimerRef.current = null;
      }
      if (epochReloadTimerRef.current !== null) {
        window.clearTimeout(epochReloadTimerRef.current);
        epochReloadTimerRef.current = null;
      }
      if (bigSeekClearTimerRef.current !== null) {
        window.clearTimeout(bigSeekClearTimerRef.current);
        bigSeekClearTimerRef.current = null;
      }
      pendingEpochReloadRef.current = null;
      bufferVisibleSinceRef.current = null;
      cleanups.forEach((fn) => fn());
    };
  }, [pushNote]);

  useEffect(() => {
    if (streamRole === "viewer") {
      hwdecWatchStartRef.current = { startedAtMs: Date.now(), initialDrops: null };
    } else {
      hwdecWatchStartRef.current = { startedAtMs: 0, initialDrops: null };
      streamReadyChimePlayedForRef.current = null;
    }
    if (streamRole === "host") {
      void streamSetAllowViewerQuality(useStreamStore.getState().allowViewerQualityControl).catch(
        () => undefined,
      );
    }
    if (streamRole === "idle") return;
    let active = true;
    const poll = () => {
      void streamGetSwarmStats()
        .then((stats) => {
          if (!active || !stats) return;
          const st = useStreamStore.getState();
          st.setSwarmStats(stats);
          st.setBufferedAheadMs(stats.bufferedAheadMs ?? 0);
          if (streamRole === "viewer" && st.activeStream) {
            const durMs = (usePlayerStore.getState().durationSecs || 0) * 1000;
            const posMs = (usePlayerStore.getState().positionSecs || 0) * 1000;
            const remainingMs = durMs > 0 ? Math.max(0, durMs - posMs) : 60_000;
            const minBufMs = computeStreamStartBufferMs(
              st.bitrateKbps || st.activeStream.bitrateKbps,
              remainingMs,
              st.dataMode === "saver",
            );
            const readyNow = isStreamReadyToPlay("viewer", stats.bufferedAheadMs ?? 0, minBufMs);
            if (readyNow && !useSyncStore.getState().localReady) {
              useSyncStore.getState().setLocalReady(true);
              void syncSetReady(true, true).catch(() => undefined);
              if (streamReadyChimePlayedForRef.current !== st.activeStream.sessionId) {
                streamReadyChimePlayedForRef.current = st.activeStream.sessionId;
                playSoundCue("streamReadyLock", { moviePlaying: false });
              }
            }
          }
        })
        .catch(() => undefined);
    };
    poll();
    const timer = window.setInterval(poll, streamRole === "viewer" ? 650 : 2_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [streamRole]);

  useEffect(() => {
    if (
      encoderPreprobedRef.current ||
      syncStatus.state !== "connected" ||
      !loaded ||
      !selectedFilePath ||
      streamRole !== "idle"
    ) {
      return;
    }
    encoderPreprobedRef.current = true;
    void streamProbeEncoders().catch(() => undefined);
  }, [syncStatus.state, loaded, selectedFilePath, streamRole]);

  useEffect(() => {
    if (streamRole !== "host" || durationSecs <= 60) return;
    const nextItem = playlistItems[playlistIndex + 1];
    if (!nextItem?.path) return;
    const timer = window.setInterval(() => {
      const pos = usePlayerStore.getState().positionSecs;
      const dur = usePlayerStore.getState().durationSecs;
      if (dur > 60 && dur - pos <= 45 && prewarmedNextPathRef.current !== nextItem.path) {
        prewarmedNextPathRef.current = nextItem.path;
        const kbps = useStreamStore.getState().bitrateKbps || 750;
        void streamPrewarmNext(nextItem.path, kbps).catch(() => undefined);
      }
    }, 3_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [streamRole, durationSecs, playlistIndex, playlistItems]);

  useEffect(() => {
    setSessionHasPlayed(false);
    setPrePlayDismissed(false);
    pendingPrePlayStartRef.current = false;
    pendingDeferredTitleCardRef.current = null;
  }, [roomCode]);

  useEffect(() => {
    if (playerError) {
      pendingPrePlayStartRef.current = false;
      return;
    }
    if (loaded && pendingPrePlayStartRef.current) {
      pendingPrePlayStartRef.current = false;
      if (usePlayerStore.getState().paused) {
        togglePlayback({ showFeedback: true });
      }
    }
  }, [loaded, playerError]);

  useEffect(() => {
    if (loaded && !paused) {
      setSessionHasPlayed(true);
    }
  }, [loaded, paused]);

  useEffect(() => {
    if (panelOpen || alignMode) {
      setPrePlayDismissed(true);
    }
  }, [panelOpen, alignMode]);

  useEffect(() => {
    if (!activeStream || streamRole === "idle") {
      if (!joiningStream) {
        setStreamFirstFrameRevealed(false);
        lastRevealedMediaNameRef.current = null;
      }
      return;
    }
    if (streamRole === "viewer") {
      if (lastRevealedMediaNameRef.current === activeStream.mediaName) {
        // Seamless replace (bitrate change / failover) on the same media: do not flash curtain.
        return;
      }
      setStreamFirstFrameRevealed(false);
    }
  }, [activeStream?.sessionId, activeStream?.mediaName, streamRole, joiningStream]);

  const handleWatchActiveStream = useCallback(async () => {
    const info = useStreamStore.getState().activeStream;
    if (!info || streamActionInFlightRef.current) return;
    streamActionInFlightRef.current = true;
    streamJoinAbortRef.current = false;
    setJoiningStream(true);
    setStreamFirstFrameRevealed(false);
    lastRevealedMediaNameRef.current = null;
    let viewerJoined = false;
    try {
      const appBeforeJoin = useAppStore.getState();
      useIntroStore.getState().resetForVideo(null);
      usePlayerStore.getState().setEndedAtEof(false);
      if (appBeforeJoin.selectedFilePath || appBeforeJoin.selectedFileName) {
        autoLoadedPathRef.current = null;
        appBeforeJoin.setSelectedFile(null, null);
        appBeforeJoin.setRoomEntryPrePlayEligible(false);
      }
      const roomPos = useSyncStore.getState().liveRoomPositionSecs;
      const startSecs = Number.isFinite(roomPos) && roomPos > 0.5 ? roomPos : 0;
      const joined = await streamViewerJoin({
        sessionId: info.sessionId,
        hostUsername: info.hostUsername,
        mediaName: info.mediaName,
        durationSecs: info.durationSecs ?? null,
        segDurationMs: info.segDurationMs ?? null,
        startSecs,
        startSegIdx: info.startSegIdx ?? null,
        alignedStartSecs: info.alignedStartSecs ?? null,
      });
      viewerJoined = true;
      if (streamJoinAbortRef.current || !mountedRef.current) {
        await streamViewerLeave().catch(() => undefined);
        viewerJoined = false;
        useStreamStore.getState().setRole("idle");
        return;
      }
      useStreamStore.getState().setRole("viewer");
      useStreamStore.getState().setBigSeekPendingSecs(null);
      useStreamStore.getState().setBufferedAheadMs(0);
      const appAfterJoin = useAppStore.getState();
      if (appAfterJoin.roomCode) {
        useRecentRoomsStore
          .getState()
          .clearLastFilePath(
            buildRecentRoomId(
              appAfterJoin.roomCode,
              appAfterJoin.serverEndpoint,
              appAfterJoin.literalRoom,
            ),
          );
      }
      lastLoadedStreamEpochRef.current = null;
      const settledEpoch = joined.epoch && joined.epoch >= 1 ? joined.epoch : 1;
      const settledStartSecs =
        typeof joined.startSecs === "number" && Number.isFinite(joined.startSecs) && joined.startSecs > 0
          ? joined.startSecs
          : startSecs;
      await loadP2pStreamIntoMpvRef.current?.({
        sessionId: joined.sessionId,
        epoch: settledEpoch,
        startSecs: settledStartSecs,
        isEpochReload: false,
      });
      if (streamJoinAbortRef.current || !mountedRef.current) {
        await streamViewerLeave().catch(() => undefined);
        viewerJoined = false;
        useStreamStore.getState().setRole("idle");
        return;
      }
      playSoundCue("streamStarted");
    } catch {
      if (viewerJoined) {
        await streamViewerLeave().catch(() => undefined);
      }
      useStreamStore.getState().setRole("idle");
      setStreamFirstFrameRevealed(false);
      lastRevealedMediaNameRef.current = null;
      pushNote(
        "error",
        getLocale() === "ar" ? "تعذر الانضمام إلى البث المباشر." : "Could not join the live stream.",
      );
      playSoundCue("errorTone");
    } finally {
      setJoiningStream(false);
      streamActionInFlightRef.current = false;
    }
  }, [pushNote]);
  handleWatchActiveStreamRef.current = handleWatchActiveStream;

  const handleLeaveActiveStream = useCallback(
    async (options?: boolean | { force?: boolean; clearActiveStream?: boolean }) => {
      const force = typeof options === "boolean" ? options : Boolean(options?.force);
      const clearActiveStream =
        typeof options === "object" && options !== null
          ? Boolean(options.clearActiveStream)
          : false;
      if (force) {
        streamJoinAbortRef.current = true;
      } else if (streamActionInFlightRef.current) {
        return;
      }
      streamActionInFlightRef.current = true;
      const playerBeforeLeave = usePlayerStore.getState();
      const streamBeforeLeave = useStreamStore.getState();
      const syncBeforeLeave = useSyncStore.getState();
      const ratingBeforeLeave = useRatingStore.getState();
      const leaveMedia = resolveEffectiveRatingMedia({
        streamRole: streamBeforeLeave.role,
        activeStream: streamBeforeLeave.activeStream,
        selectedFileName: useAppStore.getState().selectedFileName,
        durationSecs: playerBeforeLeave.durationSecs,
        participants: syncBeforeLeave.participants,
      });
      const leaveKey =
        clearActiveStream &&
        playerBeforeLeave.loaded &&
        leaveMedia.fileName &&
        leaveMedia.durationSecs >= 60
          ? buildRatingKey(leaveMedia.fileName, leaveMedia.durationSecs)
          : null;
      const leaveHint = leaveKey
        ? (ratingBeforeLeave.peerOutroByKey[leaveKey] ?? ratingBeforeLeave.latestRoomOutro)
        : null;
      const leaveWin =
        leaveKey && leaveMedia.durationSecs >= 60
          ? resolveRatingWindow({
              detectedOutro: null,
              chapters: [],
              durationSecs: leaveMedia.durationSecs,
              peerOutroStartSecs: leaveHint?.startSecs ?? null,
              peerOutroConfirmed: leaveHint?.confirmed,
            })
          : null;
      const shouldKeepOrOpenPostStreamRating =
        Boolean(leaveKey) &&
        useAppStore.getState().outroRatingEnabled &&
        (playerBeforeLeave.endedAtEof ||
          (leaveWin !== null && playerBeforeLeave.positionSecs >= leaveWin.startSecs) ||
          playerBeforeLeave.positionSecs >= leaveMedia.durationSecs * 0.88 ||
          (ratingBeforeLeave.open && ratingBeforeLeave.activeKey === leaveKey));
      setJoiningStream(false);
      setStreamFirstFrameRevealed(false);
      lastRevealedMediaNameRef.current = null;
      try {
        loadGenRef.current += 1;
        loadLifecycleGuardRef.current.closeMedia();
        loadInFlightRef.current = false;
        setLoadingMedia(false);
        if (epochReloadTimerRef.current !== null) {
          window.clearTimeout(epochReloadTimerRef.current);
          epochReloadTimerRef.current = null;
        }
        if (bigSeekClearTimerRef.current !== null) {
          window.clearTimeout(bigSeekClearTimerRef.current);
          bigSeekClearTimerRef.current = null;
        }
        pendingEpochReloadRef.current = null;
        lastLoadedStreamEpochRef.current = null;
        await streamViewerLeave().catch(() => undefined);
        safeMpvCall(mpvSetStreamShaders(false, false), "streamLeave:resetShaders");
        safeMpvCall(mpvSetStreamCinemaRestore(false), "streamLeave:resetCinemaRestore");
        usePlayerStore.getState().setEngineSurfaceVisible(false);
        mpvLifecycleActiveRef.current = false;
        mpvStartedRef.current = false;
        mpvStartPromiseRef.current = null;
        viewportTrackerRef.current.markInvalidated();
        await enqueueMpvLifecycle(async () => {
          await mpvStop().catch(() => undefined);
        });
        usePlayerStore.getState().resetForNewFile();
        useSyncStore.getState().setLocalReady(false);
        if (!clearActiveStream) {
          useRatingStore.getState().close(false);
        } else if (shouldKeepOrOpenPostStreamRating && leaveKey && leaveMedia.fileName) {
          const displayTitle =
            formatCleanMediaLabel(leaveMedia.fileName) ||
            leaveMedia.fileName.replace(/\.[^.]+$/, "");
          useRatingStore
            .getState()
            .openForKey(leaveKey, displayTitle, leaveMedia.fileName, leaveMedia.durationSecs, true);
        }
        if (clearActiveStream) {
          useStreamStore.getState().reset();
        } else {
          useStreamStore.getState().leaveViewer();
        }
      } finally {
        streamActionInFlightRef.current = false;
      }
    },
    [],
  );
  handleLeaveActiveStreamRef.current = handleLeaveActiveStream;

  const handleRequestStream = useCallback(async () => {
    const st = useStreamStore.getState();
    if (st.role !== "idle" || st.activeStream !== null) return;
    if (
      st.streamRequestCooldownUntilMs !== null &&
      Date.now() < st.streamRequestCooldownUntilMs
    ) {
      return;
    }
    try {
      await streamRequestFromHost();
      useStreamStore.getState().markStreamRequestPending();
      pushNote(
        "info",
        getLocale() === "ar" ? "تم إرسال طلب البث للغرفة." : "Stream request sent to the room.",
      );
      playSoundCue("streamRequestNudge");
    } catch {
      pushNote(
        "error",
        getLocale() === "ar"
          ? "محاولات كثيرة. انتظر لحظة ثم حاول مجدداً."
          : "Too many attempts. Please wait a moment and try again.",
      );
    }
  }, [pushNote]);

  const saveCurrentResumePosition = useCallback((captureThumb = true) => {
    const appNow = useAppStore.getState();
    if (!appNow.rememberPlaybackPosition) return;
    const pNow = usePlayerStore.getState();
    if (!pNow.loaded || pNow.durationSecs <= 0 || !appNow.selectedFileName) return;
    const key = buildMediaFileKey(appNow.selectedFileName, pNow.durationSecs);
    if (!key) return;
    const linkedRoomId = appNow.roomCode
      ? buildRecentRoomId(appNow.roomCode, appNow.serverEndpoint, appNow.literalRoom)
      : undefined;
    useResumeStore.getState().savePosition(key, pNow.positionSecs, pNow.durationSecs, {
      filePath: appNow.selectedFilePath,
      fileName: appNow.selectedFileName,
      linkedRoomId,
      isStreamViewer: useStreamStore.getState().role === "viewer",
    });
    if (captureThumb && appNow.selectedFilePath && !useVoiceStore.getState().joined) {
      void captureResumeThumbnail(appNow.selectedFilePath, pNow.positionSecs, key);
    }
    lastResumeSaveAtRef.current = Date.now();
  }, []);

  panelOpenRef.current = panelOpen;
  sideTabRef.current = sideTab;
  contextMenuOpenRef.current = contextMenu !== null;

  const canAutoHideChromeNow = useCallback(() => {
    if (import.meta.env.DEV && getActiveShowcaseConfig() !== null) return false;
    const p = usePlayerStore.getState();
    const app = useAppStore.getState();
    const sync = useSyncStore.getState();
    const shouldAutoHidePlaying = !p.paused;
    const shouldAutoHidePausedFullscreen = p.paused && (p.isFullscreen || app.miniMode);
    return (
      p.loaded &&
      (shouldAutoHidePlaying || shouldAutoHidePausedFullscreen) &&
      !sync.alignMode &&
      !panelOpenRef.current &&
      !contextMenuOpenRef.current &&
      !app.settingsOpen &&
      !app.shortcutsOpen &&
      !app.myRatingsOpen &&
      !p.playerError
    );
  }, []);

  const wakeChrome = useCallback(() => {
    barLeaveCooldownUntilRef.current = 0;
    const now = Date.now();
    if (
      !chromeIdleRef.current &&
      !barHoveredRef.current &&
      canAutoHideChromeNow() &&
      idleTimerRef.current !== null &&
      now - lastWakeTimerResetRef.current < 120
    ) {
      return;
    }
    lastWakeTimerResetRef.current = now;
    if (chromeIdleRef.current) {
      chromeIdleRef.current = false;
      setChromeIdle(false);
    }
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (canAutoHideChromeNow() && !barHoveredRef.current) {
      const p = usePlayerStore.getState();
      const delayMs = p.isFullscreen ? 2200 : 2600;
      idleTimerRef.current = window.setTimeout(() => {
        chromeIdleRef.current = true;
        setChromeIdle(true);
      }, delayMs);
    }
  }, [canAutoHideChromeNow]);

  const handleBarHoverChange = useCallback(
    (hovered: boolean) => {
      const wasHovered = barHoveredRef.current;
      barHoveredRef.current = hovered;
      if (hovered) {
        wakeChrome();
        return;
      }
      if (wasHovered) {
        barLeaveCooldownUntilRef.current = Date.now() + 650;
        if (idleTimerRef.current !== null) {
          window.clearTimeout(idleTimerRef.current);
          idleTimerRef.current = null;
        }
        if (canAutoHideChromeNow()) {
          idleTimerRef.current = window.setTimeout(() => {
            setChromeIdle(true);
          }, 180);
        }
      }
    },
    [canAutoHideChromeNow, wakeChrome],
  );

  const onPassivePointerMove = useCallback(() => {
    if (!barHoveredRef.current && Date.now() < barLeaveCooldownUntilRef.current) {
      return;
    }
    wakeChrome();
  }, [wakeChrome]);

  const stageRect = useViewportRect(stageRef, viewportTick);

  const toggleFullscreen = useCallback(() => {
    const prev = usePlayerStore.getState().isFullscreen;
    const next = !prev;
    usePlayerStore.getState().setIsFullscreen(next);
    void windowSetFullscreen(next).catch((err) => {
      usePlayerStore.getState().setIsFullscreen(prev);
      pushNote(
        "error",
        formatUserError(err, getLocale() === "ar" ? "تعذّر تغيير وضع ملء الشاشة." : "Fullscreen toggle failed."),
      );
    });
  }, [pushNote]);

  const exitFullscreen = useCallback(() => {
    if (!usePlayerStore.getState().isFullscreen) return;
    usePlayerStore.getState().setIsFullscreen(false);
    void windowSetFullscreen(false).catch(() => {
      usePlayerStore.getState().setIsFullscreen(true);
    });
  }, []);

  const hideChrome = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    chromeIdleRef.current = true;
    setChromeIdle(true);
  }, []);

  const toggleReactionsPopover = useCallback(() => {
    wakeChrome();
    if (panelOpenRef.current && sideTabRef.current === "reactions") {
      setPanelOpen(false);
    } else {
      setSideTab("reactions");
      setPanelOpen(true);
    }
  }, [wakeChrome]);

  const syncMpvRightMarginNow = useCallback((force = false) => {
    const stageEl = stageRef.current;
    const vpEl = viewportRef.current;
    if (!stageEl || !vpEl || !isDesktop() || !mpvStartedRef.current) return;
    const sRect = stageEl.getBoundingClientRect();
    const vRect = vpEl.getBoundingClientRect();
    const { leftRatio, rightRatio } = computeMpvMarginRatios(sRect, vRect);
    if (force || Math.abs(leftRatio - lastLeftMarginRatioRef.current) >= 0.0004) {
      lastLeftMarginRatioRef.current = leftRatio;
      safeMpvCall(mpvSetVideoMarginLeft(leftRatio), "mpvSetVideoMarginLeft");
    }
    if (force || Math.abs(rightRatio - lastMarginRatioRef.current) >= 0.0004) {
      lastMarginRatioRef.current = rightRatio;
      safeMpvCall(mpvSetVideoMarginRight(rightRatio), "mpvSetVideoMarginRight");
    }
  }, []);

  const restoreLiveMpvSurfaceAfterPause = useCallback(async () => {
    const restoreSeq = ++surfaceRestoreSeqRef.current;
    if (surfaceHoldTimerRef.current !== null) {
      window.clearTimeout(surfaceHoldTimerRef.current);
      surfaceHoldTimerRef.current = null;
    }

    setSurfaceHoldPending(true);
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
    if (!mountedRef.current || surfaceRestoreSeqRef.current !== restoreSeq) return;

    const settled = measurePhysicalRect(stageRef.current ?? viewportRef.current);
    if (settled.width > 0 && settled.height > 0) {
      const plan = viewportTrackerRef.current.planResize(settled);
      if (plan.send || plan.forceFlag) {
        await safeMpvCall(mpvResize(settled, true), "restore:mpvResize");
      }
    }
    syncMpvRightMarginNow(true);
    if (!mountedRef.current || surfaceRestoreSeqRef.current !== restoreSeq) return;

    const pNow = usePlayerStore.getState();
    const aNow = useAppStore.getState();
    if (
      aNow.settingsOpen ||
      aNow.shortcutsOpen ||
      aNow.myRatingsOpen ||
      Boolean(pNow.playerError) ||
      dialogOpenRef.current
    ) {
      setSurfaceHoldPending(false);
      return;
    }

    await safeMpvCall(mpvSetVisible(true), "restore:mpvSetVisible");
    if (!mountedRef.current || surfaceRestoreSeqRef.current !== restoreSeq) return;

    surfaceHoldTimerRef.current = window.setTimeout(() => {
      surfaceHoldTimerRef.current = null;
      if (mountedRef.current && surfaceRestoreSeqRef.current === restoreSeq) {
        setSurfaceHoldPending(false);
      }
    }, 72);
  }, [syncMpvRightMarginNow]);

  const finishChatLayoutTransition = useCallback(
    (expectedSeq?: number) => {
      if (expectedSeq !== undefined && chatTransitionSeqRef.current !== expectedSeq) return;
      if (chatTransitionTimerRef.current !== null) {
        window.clearTimeout(chatTransitionTimerRef.current);
        chatTransitionTimerRef.current = null;
      }
      requestAnimationFrame(() => {
        syncMpvRightMarginNow(true);
      });
      setChatLayoutTransitioning(false);
    },
    [syncMpvRightMarginNow],
  );

  const setChatSidebarOpenSmooth = useCallback(
    (nextOpen: boolean) => {
      if (useChatStore.getState().chatOpen === nextOpen) return;
      const seq = ++chatTransitionSeqRef.current;
      if (chatTransitionTimerRef.current !== null) {
        window.clearTimeout(chatTransitionTimerRef.current);
        chatTransitionTimerRef.current = null;
      }

      const playerNow = usePlayerStore.getState();
      const chatDockedNow = chatDocked || windowWidth >= 860;
      const liveMarginAnimate =
        !reducedMotion &&
        isDesktop() &&
        mpvStartedRef.current &&
        chatDockedNow &&
        playerNow.loaded &&
        !playerNow.playerError;

      setChatOpen(nextOpen);
      playSoundCue(nextOpen ? "loungeOpen" : "loungeClose", {
        moviePlaying: playerNow.loaded && !playerNow.paused,
      });
      if (!liveMarginAnimate) return;

      setChatLayoutTransitioning(true);
      chatTransitionTimerRef.current = window.setTimeout(() => {
        chatTransitionTimerRef.current = null;
        finishChatLayoutTransition(seq);
      }, nextOpen ? 400 : 310);
    },
    [
      chatDocked,
      finishChatLayoutTransition,
      reducedMotion,
      setChatOpen,
      windowWidth,
    ],
  );

  const toggleOrFocusPartyLounge = useCallback(() => {
    wakeChrome();
    if (useAppStore.getState().roomCode) {
      setChatSidebarOpenSmooth(!useChatStore.getState().chatOpen);
      return;
    }
    if (panelOpenRef.current && sideTabRef.current === "room") {
      setPanelOpen(false);
    } else {
      setSideTab("room");
      setPanelOpen(true);
    }
  }, [setChatSidebarOpenSmooth, wakeChrome]);

  // Pump live video-margin-ratio-right updates on every frame during dock springs / handle drags
  useEffect(() => {
    if (!isDesktop() || !mpvStartedRef.current) return;
    if (!chatLayoutTransitioning && !chatResizing) {
      return;
    }

    let rafId = 0;
    const step = () => {
      syncMpvRightMarginNow();
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [
    chatLayoutTransitioning,
    chatResizing,
    syncMpvRightMarginNow,
  ]);

  // Keep settled GPU right margin synced immediately on drag, open/close, breakpoint, or media load
  useLayoutEffect(() => {
    syncMpvRightMarginNow();
  }, [
    effectiveChatSidebarOpen,
    chatDocked,
    effectiveChatWidth,
    roomCode,
    windowWidth,
    loaded,
    syncMpvRightMarginNow,
  ]);

  const setChatSidebarOpenSmoothRef = useRef(setChatSidebarOpenSmooth);
  setChatSidebarOpenSmoothRef.current = setChatSidebarOpenSmooth;

  const openSubtitlesPanelRef = useRef<() => void>(() => undefined);
  openSubtitlesPanelRef.current = () => {
    wakeChrome();
    setSideTab("subtitles");
    setPanelOpen(true);
  };

  const prevRoomCodeRef = useRef<string>(roomCode);
  useEffect(() => {
    const prev = prevRoomCodeRef.current;
    prevRoomCodeRef.current = roomCode;
    if (!prev && roomCode) {
      if (panelOpenRef.current && sideTabRef.current === "room") {
        setPanelOpen(false);
      }
      setChatSidebarOpenSmoothRef.current(true);
    }
  }, [roomCode]);

  const toggleChatSidebar = useCallback(() => {
    wakeChrome();
    setChatSidebarOpenSmooth(!useChatStore.getState().chatOpen);
  }, [setChatSidebarOpenSmooth, wakeChrome]);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (chatTransitionTimerRef.current !== null) {
        window.clearTimeout(chatTransitionTimerRef.current);
        chatTransitionTimerRef.current = null;
      }
      if (surfaceHoldTimerRef.current !== null) {
        window.clearTimeout(surfaceHoldTimerRef.current);
        surfaceHoldTimerRef.current = null;
      }
      if (stageClickTimerRef.current !== null) {
        window.clearTimeout(stageClickTimerRef.current);
        stageClickTimerRef.current = null;
      }
    };
  }, []);

  const prevDualDockedRef = useRef(
    `${Boolean(roomCode)}:${effectiveChatSidebarOpen && chatDocked}`,
  );
  useEffect(() => {
    const sig = `${Boolean(roomCode)}:${effectiveChatSidebarOpen && chatDocked}`;
    if (sig === prevDualDockedRef.current) return;
    prevDualDockedRef.current = sig;
    syncMpvRightMarginNow(true);
  }, [
    effectiveChatSidebarOpen,
    chatDocked,
    roomCode,
    syncMpvRightMarginNow,
  ]);

  const handleSeekToChatTimestamp = useCallback(
    (secs: number) => {
      const p = usePlayerStore.getState();
      if (!p.loaded) {
        pushNote(
          "info",
          getLocale() === "ar"
            ? "افتح ملف الفيديو أولاً للانتقال إلى التوقيت."
            : "Load the video file first to jump to timestamps.",
        );
        return;
      }
      const sync = useSyncStore.getState();
      const appState = useAppStore.getState();
      const syncConnected = sync.status.state === "connected";
      const effUser = resolveEffectiveUsername(sync.status, appState.username);
      const ctrlLock = getControllerLockState(
        syncConnected,
        sync.participants,
        effUser,
        sync.roomControl,
      );
      if (ctrlLock.lockedForLocalUser && !(syncConnected && sync.alignMode)) {
        pushNote("warn", formatControllerLockReason(ctrlLock));
        return;
      }
      const clamped = p.durationSecs > 0 ? Math.max(0, Math.min(secs, p.durationSecs)) : Math.max(0, secs);
      const clientSeekSeq = nextClientSeekSeq();
      p.setEndedAtEof(false);
      p.setPositionSecs(clamped);
      p.flashFeedback(
        getLocale() === "ar"
          ? `الانتقال إلى ${formatClock(clamped)}`
          : `Jumped to ${formatClock(clamped)}`,
      );
      safeMpvCall(mpvSeek(clamped, { clientSeekSeq }), "chat:mpvSeek");
      if (syncConnected && !sync.alignMode) {
        void syncUserSeek(clamped);
      }
    },
    [pushNote],
  );

  usePlayerShortcuts({
    onToggleFullscreen: toggleFullscreen,
    onExitFullscreen: exitFullscreen,
    hasOpenOverlay: useCallback(
      () =>
        panelOpenRef.current ||
        contextMenuOpenRef.current ||
        useChatStore.getState().chatOpen,
      [],
    ),
    onToggleReactions: toggleReactionsPopover,
    onToggleChat: toggleChatSidebar,
    onToggleParty: toggleOrFocusPartyLounge,
    onWakeChrome: wakeChrome,
    onDismissPrePlayLounge: useCallback(() => setPrePlayDismissed(true), []),
    onStartPrePlayLounge: useCallback(() => {
      if (!prePlayLoungeActiveRef.current) return false;
      setPrePlayDismissed(true);
      if (usePlayerStore.getState().loaded) {
        togglePlayback({ showFeedback: true });
      } else {
        pendingPrePlayStartRef.current = true;
      }
      return true;
    }, []),
  });

  const ensureMpvStarted = useCallback(async () => {
    if (!isDesktop() || !mountedRef.current || mpvStartedRef.current) return;
    if (mpvStartPromiseRef.current) {
      await mpvStartPromiseRef.current;
      return;
    }

    const startPromise = enqueueMpvLifecycle(async () => {
      await listenersReadyPromiseRef.current;
      if (!mountedRef.current || mpvStartedRef.current) return;

      const rawRect = measurePhysicalRect(stageRef.current ?? viewportRef.current);
      const initialRect = {
        x: rawRect.x,
        y: rawRect.y,
        width: Math.max(1, rawRect.width),
        height: Math.max(1, rawRect.height),
      };

      mpvLifecycleActiveRef.current = true;
      lastMarginRatioRef.current = -1;
      lastLeftMarginRatioRef.current = -1;
      try {
        await mpvStart(initialRect);
      } catch (err) {
        mpvLifecycleActiveRef.current = false;
        throw err;
      }

      if (!mountedRef.current) {
        return;
      }

      mpvStartedRef.current = true;
      viewportTrackerRef.current.markInvalidated();
      setViewportTick((t) => t + 1);
      const appState = useAppStore.getState();
      const playerNow = usePlayerStore.getState();
      syncMpvRightMarginNow(true);
      safeMpvCall(mpvSetVolume(playerNow.volume), "mpvSetVolume:start");
      safeMpvCall(mpvSetMute(playerNow.muted), "mpvSetMute:start");
      if (playerNow.aspectMode !== "auto") {
        safeMpvCall(mpvSetAspectMode(playerNow.aspectMode), "mpvSetAspectMode:start");
      }
      if (playerNow.dialogueBoost) {
        safeMpvCall(mpvSetDialogueBoost(true), "mpvSetDialogueBoost:start");
      }
      safeMpvCall(
        mpvSetVisible(
          !appState.settingsOpen &&
            !appState.shortcutsOpen &&
            !appState.myRatingsOpen &&
            !playerNow.playerError,
        ),
        "mpvSetVisible:start",
      );
    }).finally(() => {
      mpvStartPromiseRef.current = null;
    });

    mpvStartPromiseRef.current = startPromise;
    await startPromise;
  }, [syncMpvRightMarginNow]);

  const loadP2pStreamIntoMpv = useCallback(
    async (params: {
      sessionId: string;
      epoch: number;
      startSecs: number;
      isEpochReload: boolean;
    }) => {
      streamEpochReloadAtRef.current = Date.now();
      lastLoadedStreamEpochRef.current = {
        sessionId: params.sessionId,
        epoch: params.epoch,
        startSecs: params.startSecs,
      };
      if (!params.isEpochReload) {
        setLoadingMedia(true);
        usePlayerStore.getState().setPlayerError(null);
        usePlayerStore.getState().setEndedAtEof(false);
      }
      let lifecycleGen: number | null = null;
      let backendLoadDispatched = false;
      try {
        await ensureMpvStarted();
        lifecycleGen = loadLifecycleGuardRef.current.beginLoad();
        const activeLifecycleGen = lifecycleGen;
        let backendLoadGen = 0;
        await enqueueMpvLifecycle(async () => {
          backendLoadGen = await mpvLoadP2pStream({
            sessionId: params.sessionId,
            epoch: params.epoch,
            startSecs: params.startSecs,
            isEpochReload: params.isEpochReload,
            frontendGen: activeLifecycleGen,
          });
          backendLoadDispatched = true;
        });
        loadLifecycleGuardRef.current.noteBackendLoadGen(activeLifecycleGen, backendLoadGen);
        if (backendLoadGen > activeBackendLoadGenRef.current) {
          activeBackendLoadGenRef.current = backendLoadGen;
        }
        {
          const s = useStreamStore.getState();
          const kbps = s.activeStream?.bitrateKbps ?? s.bitrateKbps ?? 0;
          let nextCas = s.shaderCasFsr;
          if (!s.shaderCasUserOverride && kbps > 0 && kbps <= 450 && !s.shaderCasFsr) {
            s.setShaderCasFsr(true, false);
            nextCas = true;
          }
          if (nextCas || s.shaderAnime4k) {
            safeMpvCall(
              mpvSetStreamShaders(nextCas, s.shaderAnime4k),
              params.isEpochReload ? "streamEpochReload:shaders" : "streamJoin:shaders",
            );
          }
          if (kbps > 0) {
            safeMpvCall(
              mpvSetStreamCinemaRestore(kbps <= 500),
              params.isEpochReload ? "streamEpochReload:cinemaRestore" : "streamJoin:cinemaRestore",
            );
          }
        }
      } catch (err) {
        if (lifecycleGen !== null && !backendLoadDispatched) {
          const msg = formatUserError(
            err,
            getLocale() === "ar" ? "تعذّر تشغيل البث." : "Failed starting stream.",
          );
          loadLifecycleGuardRef.current.failPreDispatchLoad(lifecycleGen, msg);
        }
        if (!params.isEpochReload) {
          setLoadingMedia(false);
        }
        throw err;
      }
    },
    [ensureMpvStarted],
  );
  loadP2pStreamIntoMpvRef.current = loadP2pStreamIntoMpv;

  // Load media + subtitle files safely
  const loadSubtitlePath = useCallback(
    async (path: string) => {
      if (!usePlayerStore.getState().loaded) {
        pushNote(
          "info",
          getLocale() === "ar"
            ? "افتح ملف فيديو قبل تحميل الترجمة."
            : "Open a video file before loading a subtitle.",
        );
        return;
      }
      const subState = useSubtitleStore.getState();
      try {
        await mpvAddSubtitle(path, subState.encodingHint);
        await mpvSetSubDelay(0);
        subState.setDelaySecs(0);
        subState.setLoadedTrack(path, path);
        await mpvSetSubStyle(buildSubStyleParams(useSubtitleStore.getState(), { visible: true }));
        pushNote("success", getLocale() === "ar" ? "تم تطبيق الترجمة" : "Subtitle applied");
      } catch (err) {
        pushNote(
          "error",
          formatUserError(err, getLocale() === "ar" ? "تعذّر تحميل ملف الترجمة." : "Could not load subtitle file."),
        );
      }
    },
    [pushNote],
  );
  loadSubtitlePathRef.current = loadSubtitlePath;

  const loadVideoPath = useCallback(
    async (
      path: string,
      pairedSubPath?: string | null,
      options?: { trigger?: EpisodeLoadTrigger },
    ) => {
      const trigger: EpisodeLoadTrigger = options?.trigger ?? "manual";
      useStreamStore.getState().clearStreamRequestPending();
      if (trigger !== "autoNext" && useStreamStore.getState().role === "host") {
        void streamHostStop().catch(() => undefined);
        useStreamStore.getState().reset();
      }
      const gen = ++loadGenRef.current;
      const lifecycleGen = loadLifecycleGuardRef.current.beginLoad();
      loadInFlightRef.current = true;
      setLoadingMedia(true);
      lastLocalCloseAtRef.current = null;
      const displayName = getFileDisplayName(path);
      if (trigger === "manual") {
        closedFileKeysRef.current.clear();
      } else {
        closedFileKeysRef.current.delete(displayName.toLowerCase());
      }
      const prevSelectedPath = useAppStore.getState().selectedFilePath;
      const hadLoadedInRoomBefore = hadLoadedFileInRoomRef.current;
      seamlessSeriesSwitchRef.current =
        Boolean(prevSelectedPath || hadLoadedInRoomBefore) &&
        (trigger === "autoNext" ||
          trigger === "follow" ||
          usePlaylistStore.getState().items.length > 1);
      saveCurrentResumePosition();
      resumeAppliedKeyRef.current = null;
      subPrefAppliedKeyRef.current = null;
      seriesTrackAppliedKeyRef.current = null;
      watchedMarkedPathRef.current = null;
      jumpedFromEarlyToEndRef.current = false;
      const switchNowMs = Date.now();
      const prunedSwitches = recentLocalSwitchesRef.current.filter(
        (sw) => switchNowMs - sw.atMs < 20_000,
      );
      if (prevSelectedPath && prevSelectedPath.toLowerCase() !== path.toLowerCase()) {
        justAdvancedFromPathRef.current = prevSelectedPath;
        prunedSwitches.push({ path: prevSelectedPath, atMs: switchNowMs, trigger });
      }
      prunedSwitches.push({ path, atMs: switchNowMs, trigger });
      recentLocalSwitchesRef.current = prunedSwitches.slice(-12);
      const wasPlayingBeforeLoad = trigger === "autoNext" || !usePlayerStore.getState().paused;
      autoLoadedPathRef.current = path;
      episodeSwitchSettlingUntilRef.current = Date.now() + 4500;
      void subtitleCancelAutoSync().catch(() => undefined);
      setSelectedFile(path, displayName);
      hadLoadedFileInRoomRef.current = true;
      const playerNow = usePlayerStore.getState();
      playerNow.setLoaded(false);
      playerNow.setPlayerError(null);
      playerNow.setPositionSecs(0);
      playerNow.setDurationSecs(0);
      playerNow.setEndedAtEof(false);
      playerNow.setPaused(true);
      resetTransientStorePlaybackDefaults({
        setSpeed: playerNow.setSpeed,
        setLooping: playerNow.setLooping,
        setAudioDelaySecs: playerNow.setAudioDelaySecs,
        setSubDelaySecs: useSubtitleStore.getState().setDelaySecs,
      });
      if (prevSelectedPath && prevSelectedPath.toLowerCase() !== path.toLowerCase()) {
        useSyncStore.getState().resetTimelineAlignment();
        useSyncStore.getState().clearTimelineHighlights();
      }
      usePlaylistStore.getState().selectByPath(path);
      useSubtitleStore.getState().clearLoadedTrack();
      useSubtitleStore.getState().clearSecondaryTrack();
      if (useIntroStore.getState().videoKey !== normalizeIntroVideoKey(path)) {
        useIntroStore.getState().resetForVideo(path);
      }
      introCheckedSigRef.current = "";
      autoSubFetchedKeyRef.current = "";
      resetAutoSubtitleState();
      pendingPairedSubRef.current = pairedSubPath
        ? { videoPath: path, subPath: pairedSubPath }
        : null;
      autoReadyMarkedRef.current = false;
      announcedFileKeyRef.current = null;
      restoredAlignmentPairRef.current = null;
      lastTimePosRef.current = 0;
      lastLoopSyncAtRef.current = 0;
      resetSharedRelativeSeek();
      try {
        await ensureMpvStarted();
        if (loadGenRef.current !== gen || !mountedRef.current) return;
        let dispatchedLoad = false;
        let backendLoadGen = 0;
        await enqueueMpvLifecycle(async () => {
          if (loadGenRef.current !== gen || !mountedRef.current) return;
          dispatchedLoad = true;
          backendLoadGen = /^https?:\/\//i.test(path)
            ? await mpvLoadStreamUrl(path, lifecycleGen)
            : await mpvLoad(path, lifecycleGen);
        });
        const loadStatus = dispatchedLoad
          ? loadLifecycleGuardRef.current.noteBackendLoadGen(lifecycleGen, backendLoadGen)
          : { active: false, alreadyErrored: false };
        if (backendLoadGen > activeBackendLoadGenRef.current) {
          activeBackendLoadGenRef.current = backendLoadGen;
        }
        if (!loadStatus.active || loadGenRef.current !== gen || !mountedRef.current) return;
        if (loadStatus.alreadyErrored) return;
        if (isDesktop()) {
          window.setTimeout(() => {
            if (!mountedRef.current || loadGenRef.current !== gen) return;
            const pState = usePlayerStore.getState();
            if (pState.playerError) return;
            if (!pState.engineSurfaceVisible || !pState.loaded) {
              void (async () => {
                try {
                  const st = await mpvGetSurfaceState();
                  if (!mountedRef.current || loadGenRef.current !== gen) return;
                  usePlayerStore.getState().setEngineSurfaceVisible(st.surfaceVisible);
                  if (st.surfaceVisible && !usePlayerStore.getState().loaded) {
                    usePlayerStore.getState().setLoaded(true);
                  }
                  if (st.surfaceVisible) {
                    const el = stageRef.current;
                    if (el) {
                      const r = measurePhysicalRect(el);
                      if (r.width > 1 && r.height > 1) {
                        viewportTrackerRef.current.planResize(r);
                        await safeMpvCall(mpvResize(r, true), "reconcile:mpvResize");
                      }
                    }
                  }
                } catch {
                  // best-effort surface reconciliation
                }
              })();
            }
          }, 450);
        }
        if (!isDesktop()) {
          loadInFlightRef.current = false;
          setLoadingMedia(false);
          usePlayerStore.getState().setLoaded(true);
        }
        const appNow = useAppStore.getState();
        if (!appNow.roomCode) {
          const shouldAutoPlaySolo = trigger === "autoNext";
          usePlayerStore.getState().setPaused(!shouldAutoPlaySolo);
          await mpvSetPause(!shouldAutoPlaySolo);
          if (loadGenRef.current !== gen || !mountedRef.current) return;
        } else {
          const syncNow = useSyncStore.getState();
          const syncConnNow = syncNow.status.state === "connected";
          const effUserNow = resolveEffectiveUsername(syncNow.status, appNow.username);
          const lockNow = getControllerLockState(
            syncConnNow,
            syncNow.participants,
            effUserNow,
            syncNow.roomControl,
          );
          const otherPeersWithFile = syncNow.participants.filter(
            (p) =>
              p.username.trim().toLowerCase() !== effUserNow.trim().toLowerCase() &&
              Boolean(p.fileName),
          );
          const syncDisconnectedNow =
            syncNow.status.state === "reconnecting" || syncNow.status.state === "error";
          if (syncDisconnectedNow) {
            usePlayerStore.getState().setPaused(true);
            await mpvSetPause(true);
            if (loadGenRef.current !== gen || !mountedRef.current) return;
          } else if (!lockNow.lockedForLocalUser && otherPeersWithFile.length === 0) {
            if (trigger === "autoNext") {
              usePlayerStore.getState().setPaused(false);
              await mpvSetPause(false);
              if (loadGenRef.current !== gen || !mountedRef.current) return;
              if (syncConnNow) {
                useSyncStore.getState().setLocalReady(true);
                autoReadyMarkedRef.current = true;
                void syncSetReady(true, true);
                void syncUserSeek(0);
                void syncUserPlay(0);
              }
            } else {
              usePlayerStore.getState().setPaused(true);
              await mpvSetPause(true);
              if (loadGenRef.current !== gen || !mountedRef.current) return;
              if (syncConnNow) {
                const resumeStartSecs = resolveSavedResumeSecsForFile({
                  entries: useResumeStore.getState().entries,
                  filePath: path,
                  fileName: displayName,
                  durationSecs: usePlayerStore.getState().durationSecs,
                  rememberPlaybackPosition: appNow.rememberPlaybackPosition,
                });
                useSyncStore.getState().setLocalReady(true);
                autoReadyMarkedRef.current = true;
                void syncSetReady(true, true);
                void syncUserSeek(resumeStartSecs);
                void syncUserPause(resumeStartSecs);
              }
            }
          } else {
            const pQueue = usePlaylistStore.getState();
            const manuallyNotReadyBlocked =
              syncConnNow &&
              getPlayBlockState({
                syncConnected: true,
                participants: syncNow.participants,
                localUsername: effUserNow,
              }).blocked;
            const loadPlan = resolveEpisodeLoadSyncPlan({
              roomCode: appNow.roomCode,
              syncConnected: syncConnNow,
              syncReconnectingOrError: syncDisconnectedNow,
              lockedForLocalUser: lockNow.lockedForLocalUser,
              participants: syncNow.participants,
              localUsername: effUserNow,
              targetFileName: displayName,
              targetPath: path,
              targetDurationSecs: usePlayerStore.getState().durationSecs,
              hadPreviousFile: Boolean(prevSelectedPath) || hadLoadedInRoomBefore,
              playlistItems: pQueue.items,
              trigger,
              wasPlayingBeforeLoad,
              manuallyNotReadyBlocked,
            });
            if (loadPlan.shouldAutoPlay) {
              usePlayerStore.getState().setPaused(false);
              await mpvSetPause(false);
              if (loadGenRef.current !== gen || !mountedRef.current) return;
              if (syncConnNow) {
                useSyncStore.getState().setLocalReady(true);
                autoReadyMarkedRef.current = true;
                void syncSetReady(true, true);
                if (loadPlan.shouldResetRoomToZero) {
                  void syncUserSeek(0);
                }
                void syncUserPlay(0);
              }
            } else if (loadPlan.shouldResetRoomToZero) {
              usePlayerStore.getState().setPaused(true);
              await mpvSetPause(true);
              if (loadGenRef.current !== gen || !mountedRef.current) return;
              void syncUserSeek(0);
              if (loadPlan.shouldSendPauseToRoom) {
                void syncUserPause(0);
              }
            }
          }
          if (
            trigger === "autoNext" &&
            useStreamStore.getState().role === "host" &&
            !syncDisconnectedNow &&
            !lockNow.lockedForLocalUser
          ) {
            const stNow = useStreamStore.getState();
            const targetKbps = stNow.bitrateKbps || 750;
            void streamHostStart({
              filePath: path,
              targetKbps,
              maxHeight: targetKbps <= 450 ? 480 : targetKbps <= 950 ? 720 : 1080,
              replace: true,
            })
              .then((res) => {
                if (!mountedRef.current) return;
                useStreamStore.getState().setActiveStream({
                  sessionId: res.sessionId,
                  hostUsername: useAppStore.getState().username,
                  mode: res.mode,
                  mediaName: displayName,
                  durationSecs: res.durationSecs,
                  segDurationMs: res.segDurationMs,
                  bitrateKbps: targetKbps,
                  hasHdr: res.hasHdr,
                });
                pushNote("info", tr("stream.autoNextSeamlessToast"));
                void streamExtractEmbeddedSubtitles(path)
                  .then(async (subs) => {
                    await shareExtractedStreamSubtitles(subs);
                  })
                  .catch(() => undefined);
              })
              .catch(() => undefined);
          }
        }
        await resetMpvPlaybackDefaults(useSyncStore.getState().status.state === "connected");
        if (loadGenRef.current !== gen || !mountedRef.current) return;
        await mpvSetSubStyle(buildSubStyleParams(useSubtitleStore.getState()));
        if (loadGenRef.current !== gen || !mountedRef.current) return;
        if (!isDesktop()) {
          const pendingSub = pendingPairedSubRef.current;
          if (pendingSub && pendingSub.videoPath.toLowerCase() === path.toLowerCase()) {
            pendingPairedSubRef.current = null;
            await loadSubtitlePath(pendingSub.subPath);
          }
        }
        if (prePlayLoungeActiveRef.current) {
          pendingDeferredTitleCardRef.current = displayName;
        } else {
          pendingDeferredTitleCardRef.current = null;
          showEpisodeTitleCard(displayName);
        }
      } catch (err) {
        if (loadGenRef.current !== gen || !mountedRef.current) return;
        loadInFlightRef.current = false;
        setLoadingMedia(false);
        pendingPairedSubRef.current = null;
        if (isMpvNotRunningError(err)) {
          mpvStartedRef.current = false;
          mpvStartPromiseRef.current = null;
          mpvLifecycleActiveRef.current = false;
        }
        usePlayerStore.getState().setEngineSurfaceVisible(false);
        const msg = formatUserError(
          err,
          getLocale() === "ar" ? "تعذّر فتح ملف الفيديو." : "Failed opening video file.",
        );
        loadLifecycleGuardRef.current.failPreDispatchLoad(lifecycleGen, msg);
        usePlayerStore.getState().setPlayerError(msg);
        pushNote("error", msg);
        void logFrontendEvent("error", "player.load", msg, "ERR_LOAD");
      }
    },
    [ensureMpvStarted, loadSubtitlePath, pushNote, setSelectedFile, showEpisodeTitleCard],
  );

  const selectEpisodeAtIndex = useCallback(
    async (index: number, trigger: EpisodeLoadTrigger = "manual") => {
      if (trigger === "manual") {
        setRoomEntryPrePlayEligible?.(false);
      }
      const pState = usePlaylistStore.getState();
      if (index < 0 || index >= pState.items.length) return;
      const s = useSyncStore.getState();
      const connected = s.status.state === "connected";
      const ctrlLock = getControllerLockState(
        connected,
        s.participants,
        resolveEffectiveUsername(s.status, useAppStore.getState().username),
        s.roomControl,
      );
      if (ctrlLock.lockedForLocalUser) {
        pushNote("warn", formatControllerLockReason(ctrlLock));
        return;
      }
      const target = pState.items[index];
      pState.setCurrentIndex(index);
      await loadVideoPath(target.path, target.subtitlePath, { trigger });
    },
    [loadVideoPath, pushNote],
  );
  selectEpisodeAtIndexRef.current = selectEpisodeAtIndex;

  useEffect(() => {
    const onSelectEpisode = (ev: Event) => {
      const detail = (ev as CustomEvent<{ index?: number; path?: string }>).detail;
      if (typeof detail?.index === "number" && selectEpisodeAtIndexRef.current) {
        void selectEpisodeAtIndexRef.current(detail.index, "manual");
      } else if (detail?.path) {
        void loadVideoPath(detail.path);
      }
    };
    window.addEventListener("epilod:select-episode-index", onSelectEpisode);
    return () => window.removeEventListener("epilod:select-episode-index", onSelectEpisode);
  }, [loadVideoPath]);

  const switchToPartyEpisode = useCallback(
    async (index: number, trigger: EpisodeLoadTrigger = "manual") => {
      const pState = usePlaylistStore.getState();
      if (index < 0 || index >= pState.items.length) return;
      const target = pState.items[index];
      pState.setCurrentIndex(index);
      await loadVideoPath(target.path, target.subtitlePath, { trigger });
    },
    [loadVideoPath],
  );

  const handlePrevEpisode = useCallback(() => {
    const { currentIndex } = usePlaylistStore.getState();
    if (currentIndex > 0) {
      void selectEpisodeAtIndex(currentIndex - 1);
    }
  }, [selectEpisodeAtIndex]);

  const handleNextEpisode = useCallback(() => {
    const { currentIndex, items } = usePlaylistStore.getState();
    if (currentIndex >= 0 && currentIndex < items.length - 1) {
      void selectEpisodeAtIndex(currentIndex + 1);
    }
  }, [selectEpisodeAtIndex]);

  const handleOutroNextEpisode = useCallback(() => {
    const { currentIndex, items } = usePlaylistStore.getState();
    if (currentIndex >= 0 && currentIndex < items.length - 1) {
      void selectEpisodeAtIndex(currentIndex + 1, "autoNext");
    }
  }, [selectEpisodeAtIndex]);

  const loadMediaInputs = useCallback(
    async (paths: string[], options?: { append?: boolean; autoOpened?: boolean }) => {
      const clean = paths.map((p) => p.trim()).filter(Boolean);
      if (clean.length === 0) return;
      if (!options?.append) {
        setRoomEntryPrePlayEligible?.(false);
      }
      const loadTrigger: EpisodeLoadTrigger = options?.autoOpened ? "follow" : "manual";
      if (!options?.autoOpened) {
        lastManualMediaOpenAtRef.current = Date.now();
      }
      let scan: Awaited<ReturnType<typeof scanMediaPaths>>;
      try {
        scan = await scanMediaPaths(clean);
      } catch {
        await loadVideoPath(clean[0], undefined, { trigger: loadTrigger });
        return;
      }

      if (scan.items.length > 0) {
        const pStore = usePlaylistStore.getState();
        if (options?.append && pStore.items.length > 0) {
          const mergedMap = new Map<string, PlaylistItem>();
          for (const it of pStore.items) mergedMap.set(it.path.toLowerCase(), it);
          let addedCount = 0;
          for (const it of scan.items) {
            const key = it.path.toLowerCase();
            if (!mergedMap.has(key)) {
              mergedMap.set(key, it);
              addedCount += 1;
            }
          }
          const merged = Array.from(mergedMap.values()).sort((a, b) => {
            const sa = a.season ?? Number.MAX_SAFE_INTEGER;
            const sb = b.season ?? Number.MAX_SAFE_INTEGER;
            if (sa !== sb) return sa - sb;
            const ea = a.episode ?? Number.MAX_SAFE_INTEGER;
            const eb = b.episode ?? Number.MAX_SAFE_INTEGER;
            if (ea !== eb) return ea - eb;
            return naturalCompare(a.fileName, b.fileName);
          });
          const curPath = useAppStore.getState().selectedFilePath?.toLowerCase() ?? "";
          const keepIdx = merged.findIndex((it) => it.path.toLowerCase() === curPath);
          const nextIdx = keepIdx !== -1 ? keepIdx : 0;
          pStore.setPlaylist(merged, nextIdx, scan.folderName ?? pStore.folderName);
          if (addedCount > 0) {
            const loc = getLocale();
            pushNote(
              "success",
              loc === "ar"
                ? `تمت إضافة ${formatPlural(loc, addedCount, {
                    one: "حلقة واحدة",
                    two: "حلقتين",
                    few: "{count} حلقات",
                    many: "{count} حلقة",
                    other: "{count} حلقة",
                  })} إلى قائمة الانتظار.`
                : `Added ${addedCount} episode${addedCount === 1 ? "" : "s"} to queue.`,
            );
          }
          if (!usePlayerStore.getState().loaded && merged.length > 0) {
            await loadVideoPath(merged[nextIdx].path, merged[nextIdx].subtitlePath, {
              trigger: loadTrigger,
            });
          }
          return;
        }

        let targetIndex = Math.max(0, Math.min(scan.items.length - 1, scan.activeIndex));
        let matchedPeer = false;
        const sState = useSyncStore.getState();
        if (sState.status.state === "connected" && pStore.followPartyEpisode) {
          const myName = resolveEffectiveUsername(sState.status, useAppStore.getState().username).toLowerCase();
          const leader =
            sState.participants.find((p) => p.isController && p.fileName) ??
            sState.participants.find((p) => p.username.toLowerCase() !== myName && p.fileName);
          if (leader?.fileName) {
            const peerMatch = matchPeerEpisodeInPlaylist(leader.fileName, scan.items);
            if (peerMatch !== -1) {
              targetIndex = peerMatch;
              matchedPeer = true;
              lastPeerFileRef.current = leader.fileName.trim();
            }
          }
        }
        if (
          !matchedPeer &&
          useAppStore.getState().trackWatchedEpisodes &&
          splitDroppedFiles(clean).directorySuspected
        ) {
          const folderPath = extractParentFolderPath(scan.items[0].path);
          const saved = folderPath
            ? useSeriesProgressStore.getState().getSeries(buildSeriesKey(folderPath))
            : null;
          if (saved) {
            targetIndex = pickInitialSeriesIndex(scan.items, saved);
          }
        }

        pStore.setPlaylist(scan.items, targetIndex, scan.folderName);
        const target = scan.items[targetIndex];
        const explicitMultiOrFolder = clean.length > 1 || splitDroppedFiles(clean).directorySuspected;
        if (scan.items.length > 1 && explicitMultiOrFolder) {
          const loc = getLocale();
          pushNote(
            "success",
            loc === "ar"
              ? `تمت إضافة ${formatPlural(loc, scan.items.length, {
                  one: "حلقة واحدة",
                  two: "حلقتين",
                  few: "{count} حلقات",
                  many: "{count} حلقة",
                  other: "{count} حلقة",
                })}${scan.folderName ? ` من ${scan.folderName}` : ""}`
              : `Queued ${scan.items.length} episodes${scan.folderName ? ` from ${scan.folderName}` : ""}`,
          );
        }
        await loadVideoPath(target.path, target.subtitlePath, { trigger: loadTrigger });
        if (scan.looseSubtitlePath && !target.subtitlePath) {
          pendingPairedSubRef.current = { videoPath: target.path, subPath: scan.looseSubtitlePath };
        }
        return;
      }

      if (scan.looseSubtitlePath) {
        await loadSubtitlePath(scan.looseSubtitlePath);
        return;
      }

      const split = splitDroppedFiles(clean);
      if (split.unsupportedFiles.length > 0) {
        pushNote(
          "warn",
          getLocale() === "ar"
            ? `نوع ملف غير مدعوم: ${split.unsupportedFiles.join(", ")}`
            : `Unsupported file type: ${split.unsupportedFiles.join(", ")}`,
        );
      } else {
        pushNote(
          "warn",
          getLocale() === "ar"
            ? "لم يتم العثور على ملفات فيديو أو ترجمة قابلة للتشغيل."
            : "No playable video or subtitle files found.",
        );
      }
    },
    [loadSubtitlePath, loadVideoPath, pushNote],
  );

  const handleCloseMedia = useCallback(async () => {
    loadGenRef.current += 1;
    loadLifecycleGuardRef.current.closeMedia();
    loadInFlightRef.current = false;
    pendingPrePlayStartRef.current = false;
    setPrePlayDismissed(false);
    useAppStore.getState().setRoomEntryPrePlayEligible(false);
    setLoadingMedia(false);
    usePlayerStore.getState().setLoaded(false);
    usePlayerStore.getState().setPlayerError(null);
    autoLoadedPathRef.current = null;
    const closedName = useAppStore.getState().selectedFileName;
    if (closedName?.trim()) {
      closedFileKeysRef.current.add(getFileDisplayName(closedName).toLowerCase());
    }
    lastLocalCloseAtRef.current = Date.now();
    handledAutoOpenKeysRef.current.clear();
    lastManualMediaOpenAtRef.current = null;
    recentLocalSwitchesRef.current = [];
    lastPeerFileRef.current = null;
    usePlayerStore.getState().setEngineSurfaceVisible(false);
    releaseSeekbarThumbnailMemory();
    mpvLifecycleActiveRef.current = false;
    mpvStartedRef.current = false;
    mpvStartPromiseRef.current = null;
    viewportTrackerRef.current.markInvalidated();

    const activeStreamState = useStreamStore.getState();
    const activeStreamRole = activeStreamState.role;
    if (!netUsageReportedRef.current) {
      netUsageReportedRef.current = true;
      const netRole = activeStreamRole === "host"
        ? "host"
        : activeStreamRole === "viewer"
          ? "viewer"
          : "voice_only";
      const roomPeers = Math.max(1, useSyncStore.getState().participants.length);
      void reportSessionNetworkUsage(
        {
          role: netRole,
          roomPeers,
          streamMode: activeStreamState.activeStream?.mode || activeStreamState.dataMode || "",
        },
        false,
      );
    }
    if (activeStreamRole === "host") {
      void streamHostStop().catch(() => undefined);
      useStreamStore.getState().reset();
    } else if (activeStreamRole === "viewer") {
      void streamViewerLeave().catch(() => undefined);
      useStreamStore.getState().leaveViewer();
    }

    if (isDesktop()) {
      await enqueueMpvLifecycle(async () => {
        await mpvStop().catch(() => undefined);
      });
    }

    useAppStore.getState().setSelectedFile(null, null);
    usePlaylistStore.getState().clearPlaylist();
    usePlaylistStore.getState().clearQueue();
    usePlayerStore.getState().reset();
    useIntroStore.getState().resetForVideo(null);
    useSubtitleStore.getState().clearLoadedTrack();
    useSubtitleStore.getState().clearSecondaryTrack();
    useRatingStore.getState().close(false);
    useSyncStore.getState().setLocalReady(false);
    useSyncStore.getState().resetTimelineAlignment();
    useSyncStore.getState().clearTimelineHighlights();

    const appAfterClose = useAppStore.getState();
    if (appAfterClose.roomCode) {
      useRecentRoomsStore
        .getState()
        .clearLastFilePath(
          buildRecentRoomId(
            appAfterClose.roomCode,
            appAfterClose.serverEndpoint,
            appAfterClose.literalRoom,
          ),
        );
      void syncSetReady(false, false).catch(() => undefined);
      void syncSetFile({ name: "", durationSecs: 0 }).catch(() => undefined);
    }
  }, [enqueueMpvLifecycle]);

  const handleChooseFile = useCallback(
    async (append = false) => {
      if (!isDesktop()) {
        pushNote(
          "warn",
          getLocale() === "ar"
            ? "اختيار الملفات يتطلب تطبيق Windows."
            : "File dialog requires the Windows desktop app.",
        );
        return;
      }
      if (dialogOpenRef.current) {
        return;
      }
      dialogOpenRef.current = true;
      setNativeDialogOpen(true);
      let picked: string[] = [];
      try {
        picked = await runWithHiddenMpvSurface(
          mpvStartedRef.current,
          async () => {
            const ar = getLocale() === "ar";
            const chosen = await open({
              multiple: true,
              title: append
                ? ar
                  ? "إضافة ملفات حلقات"
                  : "Add Episode Files"
                : ar
                  ? "اختيار ملف فيديو"
                  : "Choose Video File(s)",
              filters: [
                {
                  name: ar ? "ملفات الفيديو" : "Video Files",
                  extensions: ["mkv", "mp4", "ts", "m2ts", "avi", "webm", "flv", "wmv", "ogv", "3gp", "*"],
                },
              ],
            });
            return Array.isArray(chosen)
              ? chosen
              : typeof chosen === "string" && chosen
                ? [chosen]
                : [];
          },
          !append ? { skipRestoreIf: (files) => files.length > 0 } : undefined,
        );
      } finally {
        dialogOpenRef.current = false;
        setNativeDialogOpen(false);
      }
      if (picked.length > 0) {
        await loadMediaInputs(picked, append ? { append: true } : undefined);
      }
    },
    [loadMediaInputs, pushNote],
  );

  const playQueuedEntry = useCallback(
    async (entryId?: string) => {
      setRoomEntryPrePlayEligible?.(false);
      const pStore = usePlaylistStore.getState();
      let target = null;
      if (entryId) {
        target = pStore.queue.find((q) => q.id === entryId) ?? null;
        if (target) pStore.removeFromQueue(entryId);
      } else {
        target = pStore.shiftQueue();
      }
      if (!target) return;
      await loadVideoPath(target.path);
    },
    [loadVideoPath],
  );

  const handleAddToQueue = useCallback(async () => {
    if (!isDesktop()) {
      pushNote(
        "warn",
        getLocale() === "ar"
          ? "اختيار الملفات يتطلب تطبيق Windows."
          : "File dialog requires the Windows desktop app.",
      );
      return;
    }
    if (dialogOpenRef.current) return;
    dialogOpenRef.current = true;
    setNativeDialogOpen(true);
    let picked: string[] = [];
    try {
      picked = await runWithHiddenMpvSurface(mpvStartedRef.current, async () => {
        const ar = getLocale() === "ar";
        const chosen = await open({
          multiple: true,
          title: ar ? "إضافة ملفات فيديو إلى قائمة الانتظار" : "Add Video File(s) to Queue",
          filters: [
            {
              name: ar ? "ملفات الفيديو" : "Video Files",
              extensions: ["mkv", "mp4", "ts", "m2ts", "avi", "webm", "flv", "wmv", "ogv", "3gp", "*"],
            },
          ],
        });
        return Array.isArray(chosen)
          ? chosen
          : typeof chosen === "string" && chosen
            ? [chosen]
            : [];
      });
    } finally {
      dialogOpenRef.current = false;
      setNativeDialogOpen(false);
    }
    if (picked.length > 0) {
      const added = usePlaylistStore.getState().enqueueFiles(
        picked.map((p) => ({ path: p, fileName: getFileDisplayName(p) })),
      );
      if (added > 0) {
        const loc = getLocale();
        pushNote(
          "info",
          loc === "ar"
            ? `تمت إضافة ${formatPlural(loc, added, {
                one: "ملف واحد",
                two: "ملفين",
                few: "{count} ملفات",
                many: "{count} ملفاً",
                other: "{count} ملف",
              })} إلى قائمة الانتظار.`
            : `Added ${added} file${added === 1 ? "" : "s"} to Up Next queue.`,
        );
      }
    }
  }, [pushNote, runWithHiddenMpvSurface]);

  const handleChooseSeasonFolder = useCallback(async () => {
    if (!isDesktop()) {
      pushNote(
        "warn",
        getLocale() === "ar"
          ? "اختيار المجلدات يتطلب تطبيق Windows."
          : "Folder picker requires the Windows desktop app.",
      );
      return;
    }
    if (dialogOpenRef.current) {
      return;
    }
    dialogOpenRef.current = true;
    setNativeDialogOpen(true);
    let chosenFolder: string | null = null;
    try {
      chosenFolder = await runWithHiddenMpvSurface(
        mpvStartedRef.current,
        async () => {
          const chosen = await open({
            directory: true,
            multiple: false,
            title: getLocale() === "ar" ? "اختيار مجلد الموسم" : "Choose Season Folder",
          });
          return typeof chosen === "string" && chosen ? chosen : null;
        },
        { skipRestoreIf: (folder) => Boolean(folder) },
      );
    } finally {
      dialogOpenRef.current = false;
      setNativeDialogOpen(false);
    }
    if (chosenFolder) {
      await loadMediaInputs([chosenFolder]);
    }
  }, [loadMediaInputs, pushNote]);

  const lastSilentRescanAtRef = useRef(0);
  const handleRescanEpisodesFolder = useCallback(async (options?: { silent?: boolean }) => {
    if (!isDesktop()) return;
    const silent = Boolean(options?.silent);
    if (silent) {
      const now = Date.now();
      if (now - lastSilentRescanAtRef.current < 5_000) return;
      lastSilentRescanAtRef.current = now;
    }
    const pStore = usePlaylistStore.getState();
    const curPath = useAppStore.getState().selectedFilePath?.trim() || "";
    const anchorFile = curPath || pStore.items[0]?.path || "";
    if (!anchorFile) return;
    const parentDir = extractParentFolderPath(anchorFile);
    if (!parentDir) return;
    const safeSeriesFolder =
      !pStore.folderName && pStore.items.length === 1
        ? resolveFolderSeriesTitle(null, anchorFile)
        : null;
    const scanSeriesDir =
      (Boolean(pStore.folderName) && !isGenericMediaBucketFolder(pStore.folderName)) ||
      (Boolean(safeSeriesFolder) && !isGenericMediaBucketFolder(safeSeriesFolder));
    const targets = scanSeriesDir ? [parentDir] : [anchorFile];
    try {
      const scan = await scanMediaPaths(targets);
      const loc = getLocale();
      if (scan.items.length === 0) {
        if (!silent) {
          pushNote(
            "info",
            loc === "ar"
              ? "لم يتم العثور على حلقات جديدة في المجلد."
              : "No new episodes found in folder.",
          );
        }
        return;
      }
      const prevPaths = new Set(pStore.items.map((it) => it.path.toLowerCase()));
      let nextItems = scan.items;
      let nextIdx = curPath
        ? nextItems.findIndex((it) => it.path.toLowerCase() === curPath.toLowerCase())
        : 0;
      if (nextIdx === -1 && curPath) {
        const existingCur = pStore.items.find(
          (it) => it.path.toLowerCase() === curPath.toLowerCase(),
        );
        if (existingCur) {
          nextItems = [existingCur, ...scan.items];
        }
        nextIdx = 0;
      }
      if (nextIdx < 0) nextIdx = 0;
      const addedCount = nextItems.filter((it) => !prevPaths.has(it.path.toLowerCase())).length;
      if (!silent || addedCount > 0 || nextItems.length !== pStore.items.length) {
        pStore.setPlaylist(
          nextItems,
          nextIdx,
          scan.folderName ?? pStore.folderName ?? safeSeriesFolder,
        );
      }
      if (addedCount > 0) {
        pushNote(
          "success",
          loc === "ar"
            ? `تمت إضافة ${addedCount} حلقة جديدة من المجلد.`
            : `Found ${addedCount} new episode${addedCount === 1 ? "" : "s"} in folder.`,
        );
      } else if (!silent) {
        pushNote(
          "info",
          loc === "ar"
            ? "قائمة الحلقات محدّثة بالفعل."
            : "Episodes list is already up to date.",
        );
      }
    } catch {
      if (!silent) {
        const loc = getLocale();
        pushNote(
          "warn",
          loc === "ar"
            ? "تعذّر تحديث مجلد الحلقات."
            : "Could not rescan episodes folder.",
        );
      }
    }
  }, [pushNote]);

  useEffect(() => {
    if (panelOpen && sideTab === "episodes" && hasFolderEpisodes) {
      void handleRescanEpisodesFolder({ silent: true });
    }
  }, [panelOpen, sideTab, hasFolderEpisodes, handleRescanEpisodesFolder]);

  // Sync network share policy on mount
  useEffect(() => {
    void setAllowNetworkShares(allowNetworkShares);
  }, [allowNetworkShares]);

  // Connect / tear down Syncplay lifecycle serialized via FIFO queue (Fix 03 / Fix 17)
  const connectRoom = useCallback(
    (endpoint: string, password: string) => {
      if (!isDesktop() || !roomCode) return;
      manualDisconnectRef.current = false;
      roomConnectInFlightRef.current += 1;
      void enqueueSyncLifecycle(async () => {
        try {
          await listenersReadyPromiseRef.current;
          if (!mountedRef.current) return;
          if (useAppStore.getState().roomCode !== roomCode) return;
          knownPresencePeersRef.current = null;
          useSyncStore.getState().reset();
          roomEventFilterRef.current.beginSession(roomCode);
          const appNow = useAppStore.getState();
          const claimEmpty =
            !literalRoom &&
            /^\d{6}$/.test(roomCode) &&
            (appNow.creatingRoom || pendingClaimEmptyRoomRef.current === roomCode);
          if (claimEmpty) {
            pendingClaimEmptyRoomRef.current = roomCode;
            pendingCreatedRoomNameRef.current = generateRandomRoomName(
              useRecentRoomsStore.getState().rooms.map((r) => r.nickname ?? ""),
            );
          } else {
            pendingClaimEmptyRoomRef.current = null;
            pendingCreatedRoomNameRef.current = null;
          }
          try {
            const sessionGen = await syncConnect({
              endpoint,
              username,
              roomCode,
              literalRoom,
              password: password || null,
              hostOnly: appNow.hostOnlyRoom,
              claimEmpty,
            });
            if (claimEmpty) {
              appNow.setCreatingRoom(false);
              if (pendingClaimEmptyRoomRef.current === roomCode) {
                pendingClaimEmptyRoomRef.current = null;
              }
            }
            if (typeof sessionGen === "number" && sessionGen > 0) {
              roomEventFilterRef.current.bindSessionGen(sessionGen);
            }
          } catch (err) {
            roomEventFilterRef.current.beginDisconnect();
            const msg = formatUserError(
              err,
              getLocale() === "ar"
                ? "تعذّر الاتصال بخادم Syncplay."
                : "Could not connect to Syncplay server.",
            );
            useSyncStore.getState().setStatus({
              state: "error",
              endpoint,
              message: msg,
              suggestBackup: false,
              circuitOpen: false,
            });
            pushNote("error", msg);
          }
        } finally {
          roomConnectInFlightRef.current = Math.max(0, roomConnectInFlightRef.current - 1);
        }
      });
    },
    [literalRoom, pushNote, roomCode, username],
  );

  // NET-09 & NET-10: Shared serialized Retry handler + OS network/wake recovery for active room
  useEffect(() => {
    if (!isDesktop() || !roomCode) return;
    const targetRoomCode = roomCode;
    const retryController = createRoomRetryController({
      enqueueSyncLifecycle,
      isRoomTransitionBusy: () => roomTransitionGuard.isBusy(),
      isMounted: () => mountedRef.current,
      getRoomSnapshot: () => {
        const appNow = useAppStore.getState();
        const activeCode = appNow.roomCode;
        const claimEmpty =
          !appNow.literalRoom &&
          /^\d{6}$/.test(activeCode) &&
          (appNow.creatingRoom || pendingClaimEmptyRoomRef.current === activeCode);
        return {
          inRoom: appNow.screen === "room" && Boolean(activeCode),
          roomCode: activeCode,
          endpoint: appNow.serverEndpoint,
          username: appNow.username,
          literalRoom: appNow.literalRoom,
          password: appNow.serverPassword || null,
          hostOnly: appNow.hostOnlyRoom,
          claimEmpty,
        };
      },
      roomEventFilter: roomEventFilterRef.current,
      syncReconnect,
      syncConnect,
      onBeforeFreshConnect: () => {
        useSyncStore.getState().reset();
      },
      onConnectSucceeded: () => {
        const appNow = useAppStore.getState();
        if (appNow.creatingRoom) {
          appNow.setCreatingRoom(false);
        }
        if (pendingClaimEmptyRoomRef.current === targetRoomCode) {
          pendingClaimEmptyRoomRef.current = null;
        }
      },
      onError: (err, endpoint, isFreshConnect) => {
        const msg = formatUserError(
          err,
          isFreshConnect
            ? getLocale() === "ar"
              ? "تعذّر الاتصال بخادم Syncplay."
              : "Could not connect to Syncplay server."
            : getLocale() === "ar"
              ? "تعذّرت إعادة محاولة الاتصال."
              : "Could not retry connection.",
        );
        if (isFreshConnect) {
          useSyncStore.getState().setStatus({
            state: "error",
            endpoint,
            message: msg,
            suggestBackup: false,
            circuitOpen: false,
          });
        }
        pushNote("error", msg);
      },
    });

    const unregisterRetry = registerActiveRoomRetryHandler((expectedCode) => {
      manualDisconnectRef.current = false;
      return retryController.retry(expectedCode ?? targetRoomCode);
    });

    const wakeRecovery = createNetworkWakeRecovery({
      shouldRecoverRoom: () => {
        if (roomConnectInFlightRef.current > 0) return false;
        if (roomEventFilterRef.current.getState().phase === "awaiting_connect") return false;
        const syncState = useSyncStore.getState().status.state;
        if (syncState === "disconnected" && Date.now() - roomEnteredAtRef.current < 4000) {
          return false;
        }
        const appNow = useAppStore.getState();
        return shouldTriggerRoomWakeRecovery({
          inRoom: appNow.screen === "room" && appNow.roomCode === targetRoomCode,
          roomCode: appNow.roomCode,
          manualDisconnect: manualDisconnectRef.current,
          roomTransitionBusy: roomTransitionGuard.isBusy(),
          syncState,
        });
      },
      recoverRoom: () => retryController.retry(targetRoomCode),
    });

    const onOnline = () => {
      void wakeRecovery.onOnline();
    };
    const onOffline = () => {
      wakeRecovery.onOffline();
    };
    const onVisibility = () => {
      void wakeRecovery.onVisibilityChange();
    };
    const onFocus = () => {
      void wakeRecovery.onFocus();
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      unregisterRetry();
      wakeRecovery.dispose();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [pushNote, roomCode]);

  // Auto-play preselected file or season folder when entering WatchRoom
  useEffect(() => {
    if (
      !selectedFilePath ||
      !isDesktop() ||
      usePlayerStore.getState().loaded ||
      autoLoadedPathRef.current === selectedFilePath
    ) {
      return;
    }
    const restoreAction = resolveRecentRoomAutoRestoreAction({
      inPartyRoom: Boolean(roomCode),
      roomEntryPrePlayEligible,
      selectedFileName,
      syncState: syncStatus.state,
      hasActiveStream: Boolean(activeStream),
      activeStreamMediaName: activeStream?.mediaName ?? null,
      participants: roomParticipants,
      localUsername: resolveEffectiveUsername(syncStatus, username),
    });
    if (restoreAction === "wait") {
      return;
    }
    if (restoreAction === "discard") {
      autoLoadedPathRef.current = null;
      usePlaylistStore.getState().clearPlaylist();
      useAppStore.getState().setSelectedFile(null, null);
      useAppStore.getState().setRoomEntryPrePlayEligible(false);
      return;
    }
    const delayMs = roomCode && roomEntryPrePlayEligible ? 120 : 60;
    const timer = window.setTimeout(() => {
      const liveApp = useAppStore.getState();
      const liveSync = useSyncStore.getState();
      const liveStream = useStreamStore.getState();
      const liveAction = resolveRecentRoomAutoRestoreAction({
        inPartyRoom: Boolean(liveApp.roomCode),
        roomEntryPrePlayEligible: liveApp.roomEntryPrePlayEligible,
        selectedFileName: liveApp.selectedFileName,
        syncState: liveSync.status.state,
        hasActiveStream: Boolean(liveStream.activeStream),
        activeStreamMediaName: liveStream.activeStream?.mediaName ?? null,
        participants: liveSync.participants,
        localUsername: resolveEffectiveUsername(liveSync.status, liveApp.username),
      });
      if (liveAction === "wait") {
        return;
      }
      if (liveAction === "discard") {
        autoLoadedPathRef.current = null;
        usePlaylistStore.getState().clearPlaylist();
        liveApp.setSelectedFile(null, null);
        liveApp.setRoomEntryPrePlayEligible(false);
        return;
      }
      autoLoadedPathRef.current = selectedFilePath;
      const pState = usePlaylistStore.getState();
      const activeItem =
        pState.items.find((it) => it.path.toLowerCase() === selectedFilePath.toLowerCase()) ??
        (pState.currentIndex >= 0 ? pState.items[pState.currentIndex] : undefined);
      if (activeItem) {
        void loadVideoPath(selectedFilePath, activeItem.subtitlePath);
      } else {
        setLoadingMedia(true);
        void scanMediaPaths([selectedFilePath])
          .then((scan) => {
            if (scan.items.length > 0) {
              const idx = Math.max(0, Math.min(scan.items.length - 1, scan.activeIndex));
              usePlaylistStore.getState().setPlaylist(scan.items, idx, scan.folderName);
              const matched = scan.items[idx];
              void loadVideoPath(matched.path, matched.subtitlePath);
            } else {
              void loadVideoPath(selectedFilePath);
            }
          })
          .catch(() => {
            void loadVideoPath(selectedFilePath);
          });
      }
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [
    activeStream,
    loadVideoPath,
    recoveryTick,
    roomCode,
    roomEntryPrePlayEligible,
    roomParticipants,
    selectedFileName,
    selectedFilePath,
    syncStatus,
    username,
  ]);

  const introChaptersSig = useMemo(
    () => introChapters.map((c) => `${c.time.toFixed(2)}:${c.title ?? ""}`).join("|"),
    [introChapters]
  );
  const introSiblingsSig = useMemo(
    () => playlistItems.map((it) => it.path).join("\n"),
    [playlistItems]
  );
  const { introAudioIdx, introSubIdx, introSubCodec } = useMemo(() => {
    const audioTracks = tracks.filter((t) => t.type === "audio");
    const selAudio = audioTracks.findIndex((t) => t.selected);
    const subTracks = tracks.filter((t) => t.type === "sub" && !t.external);
    const isBitmap = (c?: string | null) => {
      const l = (c ?? "").toLowerCase();
      return (
        l.includes("pgs") ||
        l.includes("dvd") ||
        l.includes("dvb") ||
        l.includes("xsub") ||
        l.includes("eia_") ||
        l.includes("cea_") ||
        l.includes("arib")
      );
    };
    const pickedSubIdx = subTracks.findIndex((t) => t.selected && !isBitmap(t.codec));
    const fallbackSubIdx =
      pickedSubIdx >= 0
        ? pickedSubIdx
        : subTracks.findIndex((t) => !t.forced && !isBitmap(t.codec));
    return {
      introAudioIdx: selAudio >= 0 ? selAudio : null,
      introSubIdx: fallbackSubIdx >= 0 ? fallbackSubIdx : null,
      introSubCodec:
        fallbackSubIdx >= 0 ? subTracks[fallbackSubIdx]?.codec ?? null : null,
    };
  }, [tracks]);

  useEffect(() => {
    if (!loaded || !segmentDetectEnabled || !selectedFilePath) {
      introDetectGenRef.current += 1;
      useIntroStore.getState().setDetecting(false);
      // Only cancel backend intro detection when detection is disabled or media was cleared;
      // during an episode switch (`!loaded`), `begin_run()` cancels the prior run atomically
      // and an async `introCancelDetect()` IPC could race and abort the next episode's scan.
      if (!segmentDetectEnabled || !selectedFilePath) {
        void introCancelDetect();
      }
      return;
    }

    const durationRounded = durationSecs > 0 ? Math.round(durationSecs) : 0;
    const reqSig = [
      normalizeIntroVideoKey(selectedFilePath),
      durationRounded > 0 ? "dur" : "nodur",
      introChaptersSig,
      introSiblingsSig,
      loadedSubPath ?? "",
      introAudioIdx ?? "",
      introSubIdx ?? "",
    ].join("::");

    if (introCheckedSigRef.current === reqSig) {
      return;
    }

    const curIntroState = useIntroStore.getState();
    // Skip redundant FFmpeg/audio scan if we already have chapter or cached audio match and chapters haven't changed
    if (
      introChapters.length === 0 &&
      curIntroState.segments.some((s) => s.source === "audioMatch") &&
      (!(outroNextEnabled || outroRatingEnabled) || Boolean(curIntroState.outro))
    ) {
      introCheckedSigRef.current = reqSig;
      return;
    }

    let cancelled = false;
    const gen = ++introDetectGenRef.current;
    const delayMs = introChapters.length > 0 ? 120 : 340;
    const timer = window.setTimeout(() => {
      if (cancelled || introDetectGenRef.current !== gen) return;
      useIntroStore.getState().setDetecting(true);
      void detectVideoIntro({
        videoPath: selectedFilePath,
        durationSecs: durationSecs > 0 ? durationSecs : 0,
        chapters: introChapters,
        siblingPaths: playlistItems.map((it) => it.path),
        subtitlePath: loadedSubPath,
        embeddedSubIdx: introSubIdx,
        embeddedSubCodec: introSubCodec,
        audioStreamIdx: introAudioIdx,
        lowPower: lowPowerMode,
      })
        .then((outcome) => {
          if (cancelled || introDetectGenRef.current !== gen) return;
          if (durationRounded > 0 || outcome.segments.length > 0) {
            introCheckedSigRef.current = reqSig;
          }
          useIntroStore.getState().setDetectedOutcome(selectedFilePath, outcome);
        })
        .catch(() => {
          if (cancelled || introDetectGenRef.current !== gen) return;
          useIntroStore.getState().setDetecting(false);
        });
    }, delayMs);

    return () => {
      // The backend cancels the previous run itself when a new one begins; an async cancel IPC
      // here could land after the next run starts and wrongly abort it.
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    loaded,
    segmentDetectEnabled,
    outroNextEnabled,
    outroRatingEnabled,
    selectedFilePath,
    durationSecs,
    introChapters,
    introChaptersSig,
    playlistItems,
    introSiblingsSig,
    loadedSubPath,
    introAudioIdx,
    introSubIdx,
    introSubCodec,
    lowPowerMode,
  ]);

  const subLangProbeCacheRef = useRef<Map<string, DetectedSubtitleLang[]>>(new Map());
  const subLangProbePendingRef = useRef<Set<string>>(new Set());
  const untaggedSubProbeTargets = useMemo(
    () => buildUntaggedSubtitleProbeList(tracks),
    [tracks],
  );
  const untaggedSubProbeSig = untaggedSubProbeTargets
    .map((t) => `${t.trackId}:${t.ffIndex ?? "x"}:${t.subStreamIdx}`)
    .join("|");

  useEffect(() => {
    if (!loaded || !selectedFilePath || untaggedSubProbeTargets.length === 0) return;
    const targetPath = selectedFilePath;
    const probeKey = `${targetPath}::${untaggedSubProbeSig}`;
    const cached = subLangProbeCacheRef.current.get(probeKey);
    if (cached) {
      if (cached.length > 0) {
        usePlayerStore.getState().mergeDetectedSubLangs(cached);
      }
      return;
    }
    if (subLangProbePendingRef.current.has(probeKey)) return;
    subLangProbePendingRef.current.add(probeKey);

    let cancelled = false;
    void detectEmbeddedSubtitleLanguages(targetPath, untaggedSubProbeTargets)
      .then((detected) => {
        subLangProbePendingRef.current.delete(probeKey);
        if (subLangProbeCacheRef.current.size >= 64) {
          const oldest = subLangProbeCacheRef.current.keys().next().value;
          if (oldest !== undefined) subLangProbeCacheRef.current.delete(oldest);
        }
        subLangProbeCacheRef.current.set(probeKey, detected);
        if (cancelled || useAppStore.getState().selectedFilePath !== targetPath) {
          return;
        }
        if (detected.length > 0) {
          usePlayerStore.getState().mergeDetectedSubLangs(detected);
        }
      })
      .catch(() => {
        subLangProbePendingRef.current.delete(probeKey);
      });

    return () => {
      cancelled = true;
    };
  }, [loaded, selectedFilePath, untaggedSubProbeSig, untaggedSubProbeTargets]);

  useEffect(() => {
    if (!loaded || !selectedFilePath || !isDesktop() || autoFetchSubtitles === "off") {
      return;
    }
    const targetPath = selectedFilePath;
    const langs = preferredSubtitleLangs || "eng";
    const mode = autoFetchSubtitles;
    const fetchKey = `${loadGenRef.current}::${targetPath}::${mode}::${langs}`;
    if (autoSubFetchedKeyRef.current === fetchKey) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || useAppStore.getState().selectedFilePath !== targetPath) {
        return;
      }
      const subNow = useSubtitleStore.getState();
      if (subNow.loadedFilePath || pendingPairedSubRef.current?.videoPath.toLowerCase() === targetPath.toLowerCase()) {
        autoSubFetchedKeyRef.current = fetchKey;
        return;
      }
      if (getSeriesTrackPref(deriveSeriesKeyForFile(targetPath))?.subLang === "off") {
        autoSubFetchedKeyRef.current = fetchKey;
        return;
      }
      const playerNow = usePlayerStore.getState();
      const subTracksNow = playerNow.tracks.filter((t) => t.type === "sub");
      if (mode === "missing" && subTracksNow.length > 0) {
        autoSubFetchedKeyRef.current = fetchKey;
        return;
      }
      if (
        mode === "language" &&
        hasMatchingSubtitleTrack(subTracksNow, langs, playerNow.detectedSubLangs)
      ) {
        autoSubFetchedKeyRef.current = fetchKey;
        return;
      }

      autoSubFetchedKeyRef.current = fetchKey;
      subNow.setAutoFetchState("searching", "Finding matching subtitles online…");

      void subtitleAutoFetchOnline({
        videoPath: targetPath,
        languages: langs,
        apiKey: openSubtitlesApiKey || null,
        privateTitles: useAppStore.getState().hashFilenames,
      })
        .then(async (res) => {
          if (cancelled || !mountedRef.current || useAppStore.getState().selectedFilePath !== targetPath) {
            return;
          }
          const latestSub = useSubtitleStore.getState();
          if (latestSub.loadedFilePath) {
            return;
          }
          if (res.found && res.downloaded) {
            await mpvAddSubtitle(res.downloaded.subtitlePath, "utf8");
            await mpvSetSubDelay(0);
            latestSub.setDelaySecs(0);
            latestSub.setLoadedTrack(res.downloaded.subtitlePath, res.downloaded.subtitlePath);
            await mpvSetSubStyle(buildSubStyleParams(useSubtitleStore.getState(), { visible: true }));
            const exactSuffix =
              res.downloaded.matchKind === "hash"
                ? getLocale() === "ar"
                  ? " (تطابق تام)"
                  : " (Exact Match)"
                : "";
            latestSub.setAutoFetchState(
              "loaded",
              getLocale() === "ar"
                ? `تحميل تلقائي: ${res.downloaded.languageLabel}${exactSuffix}`
                : `Auto-loaded ${res.downloaded.languageLabel}${exactSuffix}`,
            );
            if (!seamlessSeriesSwitchRef.current) {
              pushNote(
                "success",
                getLocale() === "ar"
                  ? `تم تحميل ترجمة ${res.downloaded.languageLabel} تلقائياً${exactSuffix}`
                  : `Auto-loaded ${res.downloaded.languageLabel} subtitle${exactSuffix}`,
              );
            }
          } else {
            latestSub.setAutoFetchState(
              "none",
              getLocale() === "ar"
                ? "لم يُعثر على ترجمة مطابقة تلقائياً — جرّب البحث أونلاين"
                : "No automatic subtitle match found — try Search Online",
            );
          }
        })
        .catch(() => {
          if (!cancelled && mountedRef.current && useAppStore.getState().selectedFilePath === targetPath) {
            useSubtitleStore
              .getState()
              .setAutoFetchState(
                "none",
                getLocale() === "ar"
                  ? "التحميل التلقائي غير متاح حالياً — جرّب البحث أونلاين"
                  : "Online auto-fetch unavailable — try Search Online",
              );
          }
        });
    }, 700);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [loaded, selectedFilePath, autoFetchSubtitles, preferredSubtitleLangs, openSubtitlesApiKey, pushNote]);

  useEffect(() => {
    const timer = roomCode && !(roomSessionStartedRef.current && activeBackendRoomRef.current === roomCode)
      ? window.setTimeout(() => {
          roomSessionStartedRef.current = true;
          activeBackendRoomRef.current = roomCode;
          netUsageReportedRef.current = false;
          void resetSessionNetworkUsage();
          connectRoom(serverEndpoint, serverPassword);
        }, 0)
      : null;
    return () => {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      if (!roomSessionStartedRef.current) {
        return;
      }
      if (activeBackendRoomRef.current && activeBackendRoomRef.current !== roomCode) {
        return;
      }
      if (!netUsageReportedRef.current) {
        netUsageReportedRef.current = true;
        const streamState = useStreamStore.getState();
        const role = streamState.role === "host"
          ? "host"
          : streamState.role === "viewer"
            ? "viewer"
            : "voice_only";
        const roomPeers = Math.max(1, useSyncStore.getState().participants.length);
        void reportSessionNetworkUsage(
          {
            role,
            roomPeers,
            streamMode: streamState.activeStream?.mode || streamState.dataMode || "",
          },
          true,
        );
      }
      roomSessionStartedRef.current = false;
      activeBackendRoomRef.current = null;
      manualDisconnectRef.current = true;
      roomEventFilterRef.current.beginDisconnect();
      if (Math.abs(useSyncStore.getState().partySpeed - 1) > 0.01) {
        useSyncStore.getState().setPartySpeed(1.0);
        usePlayerStore.getState().setSpeed(1.0);
        safeMpvCall(mpvSetSpeed(1.0), "leaveRoomResetSpeed");
      }
      void enqueueSyncLifecycle(async () => {
        await syncDisconnect();
      });
    };
    // Initial room mount + room transition lifecycle; server config changes use onApplyServerConfig
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomCode]);

  // Stop embedded mpv child HWND only when leaving WatchRoom completely
  // Tear down any remaining Syncplay/mpv session when leaving WatchRoom entirely (HMR / ErrorBoundary / route switch)
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      resetReactionsWireQueue();
      clearAllChatDeliveryTimers();
      releaseSeekbarThumbnailMemory();
      const hadMpv = mpvLifecycleActiveRef.current || mpvStartedRef.current;
      mpvLifecycleActiveRef.current = false;
      mpvStartedRef.current = false;
      mpvStartPromiseRef.current = null;
      usePlayerStore.getState().setEngineSurfaceVisible(false);
      if (roomSessionStartedRef.current) {
        roomSessionStartedRef.current = false;
        activeBackendRoomRef.current = null;
        manualDisconnectRef.current = true;
        roomEventFilterRef.current.beginDisconnect();
        void enqueueSyncLifecycle(async () => {
          await syncDisconnect();
        });
      }
      if (hadMpv && isDesktop()) {
        void enqueueMpvLifecycle(async () => {
          await mpvStop().catch(() => undefined);
        });
      }
    };
  }, []);

  // Reconcile frontend loaded state with actual backend mpv surface state after mount / HMR / ErrorBoundary recovery
  useEffect(() => {
    if (!isDesktop()) return;
    let cancelled = false;
    const reconcile = async () => {
      await listenersReadyPromiseRef.current;
      if (cancelled || !mountedRef.current) return;
      const genBefore = loadGenRef.current;
      try {
        const st = await mpvGetSurfaceState();
        if (
          cancelled ||
          !mountedRef.current ||
          loadGenRef.current !== genBefore ||
          loadInFlightRef.current
        ) {
          return;
        }
        const p = usePlayerStore.getState();
        p.setEngineSurfaceVisible(st.surfaceVisible);
        if (st.running) {
          mpvStartedRef.current = true;
          mpvLifecycleActiveRef.current = true;
          viewportTrackerRef.current.markInvalidated();
          setViewportTick((t) => t + 1);
          const appState = useAppStore.getState();
          safeMpvCall(
            mpvSetVisible(
              !appState.settingsOpen &&
                !appState.shortcutsOpen &&
                !appState.myRatingsOpen &&
                !p.playerError,
            ),
            "mpvSetVisible:reconcile",
          );
          if (!st.hasMedia && p.loaded && !loadInFlightRef.current) {
            p.resetForNewFile();
            autoLoadedPathRef.current = null;
            setRecoveryTick((n) => n + 1);
          }
        } else {
          mpvStartedRef.current = false;
          mpvStartPromiseRef.current = null;
          mpvLifecycleActiveRef.current = false;
          if (p.loaded && !loadInFlightRef.current) {
            p.resetForNewFile();
            autoLoadedPathRef.current = null;
            setRecoveryTick((n) => n + 1);
          }
        }
      } catch {
        // Ignore outside Tauri runtime or transient unmount.
      }
    };
    void reconcile();
    return () => {
      cancelled = true;
    };
  }, []);

  // Subscribe to mpv, window, and syncplay backend events
  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];
    const peerNotReadyPauseTimers = new Set<number>();
    const pendingPeerLeftTimers = new Map<string, { timerId: number; peerName: string }>();
    let sharedSubBurst: SharedSubtitleBurstState | null = null;
    let blockedVoiceTimer: number | null = null;
    let blockedVoiceNotified = false;
    let reconnectingVoiceTimer: number | null = null;
    let settled = false;
    let resolveReady!: () => void;
    listenersReadyPromiseRef.current = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const markListenersReady = () => {
      if (!settled) {
        settled = true;
        resolveReady();
      }
    };

    const unsubRuntimeLost = subscribeMpvRuntimeLost((reason) => {
      if (!active || leavingRef.current || loadInFlightRef.current) return;
      const p = usePlayerStore.getState();
      if (!p.loaded && !mpvStartedRef.current) return;
      mpvStartedRef.current = false;
      mpvStartPromiseRef.current = null;
      mpvLifecycleActiveRef.current = false;
      p.setEngineSurfaceVisible(false);
      if (p.loaded && !p.playerError) {
        const msg =
          getLocale() === "ar"
            ? "توقّف مشغل الفيديو بشكل غير متوقع."
            : "Playback engine stopped unexpectedly.";
        p.setPlayerError(msg);
        pushNote("error", msg);
        void logFrontendEvent("error", "player.runtime_lost", reason, "ERR_MPV_RUNTIME_LOST");
        const s = useSyncStore.getState();
        void handlePlayerCrashSync({
          syncConnected: s.status.state === "connected",
          wasPaused: p.paused,
          positionSecs: p.positionSecs,
          setLocalReady: s.setLocalReady,
          syncSetReady,
          syncUserPause,
          clearAnnouncementCache: () => {
            announcedFileKeyRef.current = null;
            autoReadyMarkedRef.current = false;
          },
        });
      }
    });
    unlisteners.push(unsubRuntimeLost);

    const setup = async () => {
      try {
        const fns = await Promise.all([
          onMpvTime((position, clientSeekSeq, loadGen, frontendGen) => {
            if (
              !active ||
              loadInFlightRef.current ||
              !loadLifecycleGuardRef.current.acceptEvent("other", loadGen, undefined, frontendGen) ||
              !shouldAcceptMpvTimeEvent(clientSeekSeq)
            ) {
              return;
            }
            const prevPos = lastTimePosRef.current;
            lastTimePosRef.current = position;
            usePlayerStore.getState().setPositionSecs(position);
            const durNow = usePlayerStore.getState().durationSecs;
            if (durNow > 0 && prevPos < durNow * 0.3 && position >= durNow * 0.9 && position - prevPos > durNow * 0.5) {
              jumpedFromEarlyToEndRef.current = true;
            }
            if (Date.now() - lastResumeSaveAtRef.current >= 10_000) {
              saveCurrentResumePosition(false);
            }
            markCurrentEpisodeWatchedIfEligible(false);
            lastLoopSyncAtRef.current = detectAndSyncLoopWrap(
              prevPos,
              position,
              lastLoopSyncAtRef.current,
            );
          }),
          onMpvSeekSettled(() => {
            if (!active) return;
            setSeekSettledTick((t) => t + 1);
            const streamNow = useStreamStore.getState();
            if (streamNow.role === "viewer" && streamNow.bigSeekPendingSecs !== null) {
              if (bigSeekClearTimerRef.current !== null) {
                window.clearTimeout(bigSeekClearTimerRef.current);
                bigSeekClearTimerRef.current = null;
              }
              streamNow.setBigSeekPendingSecs(null);
              usePlayerStore.getState().setFrozenFrame(null);
              playSoundCue("streamSeekLanded", {
                moviePlaying: !usePlayerStore.getState().paused,
              });
            }
          }),
          onMpvDuration((duration, loadGen, frontendGen) => {
            if (
              !active ||
              !loadLifecycleGuardRef.current.acceptEvent("other", loadGen, undefined, frontendGen)
            ) {
              return;
            }
            const p = usePlayerStore.getState();
            p.setDurationSecs(duration);
            if (duration > 0 && Math.abs(p.audioDelaySecs) < 0.001) {
              const saved = loadSavedAudioDelayForFile(
                useAppStore.getState().selectedFileName,
                duration,
              );
              if (Math.abs(saved) >= 0.001) {
                p.setAudioDelaySecs(saved);
                safeMpvCall(mpvSetAudioDelay(saved), "restoreAudioDelay");
              }
            }
          }),
          onMpvPaused((paused, loadGen, frontendGen, source) => {
            if (
              !active ||
              !loadLifecycleGuardRef.current.acceptEvent(
                "other",
                loadGen,
                undefined,
                frontendGen,
                source,
              )
            ) {
              return;
            }
            usePlayerStore.getState().setPaused(paused);
          }),
          onMpvFileLoaded((loadGen, frontendGen) => {
            if (
              !active ||
              !loadLifecycleGuardRef.current.acceptEvent(
                "file-loaded",
                loadGen,
                undefined,
                frontendGen,
              )
            ) {
              return;
            }
            loadInFlightRef.current = false;
            setLoadingMedia(false);
            usePlayerStore.getState().setLoaded(true);
            usePlayerStore.getState().setPlayerError(null);
            const streamNow = useStreamStore.getState();
            streamErrorRecoveryRef.current = { count: 0, windowStartMs: 0 };
            if (streamNow.bigSeekPendingSecs !== null) {
              if (bigSeekClearTimerRef.current !== null) {
                window.clearTimeout(bigSeekClearTimerRef.current);
                bigSeekClearTimerRef.current = null;
              }
              streamNow.setBigSeekPendingSecs(null);
              usePlayerStore.getState().setFrozenFrame(null);
              playSoundCue("streamSeekLanded", {
                moviePlaying: !usePlayerStore.getState().paused,
              });
            }
            if (cacheDebounceTimerRef.current !== null) {
              window.clearTimeout(cacheDebounceTimerRef.current);
              cacheDebounceTimerRef.current = null;
            }
            if (bufferHideTimerRef.current !== null) {
              window.clearTimeout(bufferHideTimerRef.current);
              bufferHideTimerRef.current = null;
            }
            bufferVisibleSinceRef.current = null;
            streamNow.setIsBufferingOverlay(false);
            viewportTrackerRef.current.markInvalidated();
            setViewportTick((t) => t + 1);
            if (usePlayerStore.getState().looping) {
              safeMpvCall(mpvSetLoop(true), "fileLoaded:mpvSetLoop");
            }
            const savedAspect = usePlayerStore.getState().aspectMode;
            if (savedAspect && savedAspect !== "auto") {
              safeMpvCall(mpvSetAspectMode(savedAspect), "fileLoaded:mpvSetAspectMode");
            }
            const pendingSub = pendingPairedSubRef.current;
            const activePath = useAppStore.getState().selectedFilePath;
            if (
              pendingSub &&
              activePath &&
              activePath.toLowerCase() === pendingSub.videoPath.toLowerCase()
            ) {
              pendingPairedSubRef.current = null;
              void loadSubtitlePathRef.current?.(pendingSub.subPath);
            }
          }),
          onMpvSurfaceState((st) => {
            if (!active) return;
            const p = usePlayerStore.getState();
            p.setEngineSurfaceVisible(st.surfaceVisible);
            if (!st.running) {
              mpvStartedRef.current = false;
              mpvStartPromiseRef.current = null;
              mpvLifecycleActiveRef.current = false;
            } else {
              mpvStartedRef.current = true;
            }
          }),
          onMpvEnded((payload) => {
            const decision = classifyMpvEnd(payload);
            const eventKind = decision.kind === "error" ? "ended-error" : "other";
            if (
              !active ||
              !loadLifecycleGuardRef.current.acceptEvent(
                eventKind,
                payload.loadGen,
                decision.kind === "error" ? decision.message : undefined,
                payload.frontendGen,
              )
            ) {
              return;
            }
            if (decision.kind === "eof") {
              if (usePlayerStore.getState().looping) {
                lastTimePosRef.current = 0;
                lastLoopSyncAtRef.current = Date.now();
                handleLoopPlaybackAtEof();
                return;
              }
              usePlayerStore.getState().setEndedAtEof(true);
              usePlayerStore.getState().setPaused(true);
              markCurrentEpisodeWatchedIfEligible(true);
              const playlist = usePlaylistStore.getState();
              const seriesFolder = playlist.items[0] ? extractParentFolderPath(playlist.items[0].path) : "";
              const seriesKey = seriesFolder ? buildSeriesKey(seriesFolder) : "";
              const watchedKeys = seriesKey
                ? (useSeriesProgressStore.getState().getSeries(seriesKey)?.watchedKeys ?? [])
                : [];
              const syncNow = useSyncStore.getState();
              const syncConnNow = syncNow.status.state === "connected";
              const effUserNow = resolveEffectiveUsername(
                syncNow.status,
                useAppStore.getState().username,
              );
              const lockNow = getControllerLockState(
                syncConnNow,
                syncNow.participants,
                effUserNow,
                syncNow.roomControl,
              );
              const eofCheck = canTriggerAutoNextOnEof({
                autoPlayNext: playlist.autoPlayNext,
                currentIndex: playlist.currentIndex,
                itemsLength: playlist.items.length,
                items: playlist.items,
                watchedKeys,
                loadInFlight: loadInFlightRef.current,
                eofHandledForGen: eofHandledLoadGenRef.current,
                currentLoadGen: loadGenRef.current,
                lockedForLocalUser: lockNow.lockedForLocalUser,
              });
              if (eofCheck.advance && eofCheck.nextIndex !== null) {
                eofHandledLoadGenRef.current = loadGenRef.current;
                void selectEpisodeAtIndexRef.current?.(eofCheck.nextIndex, "autoNext");
              } else if (
                playlist.autoPlayNext &&
                playlist.queue.length > 0 &&
                !lockNow.lockedForLocalUser &&
                !loadInFlightRef.current &&
                eofHandledLoadGenRef.current !== loadGenRef.current
              ) {
                const nextQ = playlist.shiftQueue();
                if (nextQ) {
                  eofHandledLoadGenRef.current = loadGenRef.current;
                  void loadVideoPath(nextQ.path, undefined, { trigger: "autoNext" });
                }
              }
            } else if (decision.kind === "error") {
              const streamSt = useStreamStore.getState();
              if (streamSt.role === "viewer" && streamSt.activeStream) {
                const now = Date.now();
                if (
                  streamSt.bigSeekPendingSecs !== null ||
                  now - streamEpochReloadAtRef.current < 3_500
                ) {
                  void logFrontendEvent(
                    "warn",
                    "player.ended.stream_transition",
                    decision.message,
                  );
                  return;
                }
                const rec = streamErrorRecoveryRef.current;
                if (now - rec.windowStartMs > 20_000) {
                  rec.count = 0;
                  rec.windowStartMs = now;
                }
                if (rec.count < 2) {
                  rec.count += 1;
                  streamEpochReloadAtRef.current = now;
                  void logFrontendEvent("warn", "player.ended.stream_recover", decision.message);
                  const sid = streamSt.activeStream.sessionId;
                  const fallbackPos = usePlayerStore.getState().positionSecs || 0;
                  void streamGetSwarmStats()
                    .then((stats) => {
                      if (!active) return;
                      const cur = useStreamStore.getState();
                      if (cur.role !== "viewer" || cur.activeStream?.sessionId !== sid) return;
                      const epoch = stats?.epoch && stats.epoch >= 1 ? stats.epoch : 1;
                      const durNow = usePlayerStore.getState().durationSecs || 0;
                      const rawStart = Math.max(
                        fallbackPos,
                        useSyncStore.getState().liveRoomPositionSecs || 0,
                        stats?.epochStartSecs ?? 0,
                      );
                      const startSecs =
                        durNow > 0 ? Math.min(Math.max(0, durNow - 1), rawStart) : rawStart;
                      return loadP2pStreamIntoMpvRef.current?.({
                        sessionId: sid,
                        epoch,
                        startSecs,
                        isEpochReload: true,
                      });
                    })
                    .catch(() => undefined);
                  return;
                }
              }
              loadInFlightRef.current = false;
              setLoadingMedia(false);
              mpvStartedRef.current = false;
              mpvStartPromiseRef.current = null;
              mpvLifecycleActiveRef.current = false;
              void enqueueMpvLifecycle(async () => {
                if (mpvLifecycleActiveRef.current || mpvStartedRef.current) return;
                await mpvStop().catch(() => {});
              });
              const p = usePlayerStore.getState();
              const s = useSyncStore.getState();
              p.setEngineSurfaceVisible(false);
              p.setPlayerError(decision.message);
              pushNote("error", decision.message);
              void logFrontendEvent("error", "player.ended", decision.message, "ERR_MPV_ENDED");
              void handlePlayerCrashSync({
                syncConnected: s.status.state === "connected",
                wasPaused: p.paused,
                positionSecs: p.positionSecs,
                setLocalReady: s.setLocalReady,
                syncSetReady,
                syncUserPause,
                clearAnnouncementCache: () => {
                  announcedFileKeyRef.current = null;
                  autoReadyMarkedRef.current = false;
                },
              });
            }
          }),
          onMpvTracks((tracks, loadGen, frontendGen) => {
            if (
              !active ||
              !loadLifecycleGuardRef.current.acceptEvent("other", loadGen, undefined, frontendGen)
            ) {
              return;
            }
            usePlayerStore.getState().setTracks(tracks);
            autoEnableEmbeddedSubtitle(tracks);
          }),
          onAutoSyncProgress((stage) => {
            if (!active) return;
            useSubtitleStore.getState().setAutoSyncStage(stage);
          }),
          onMpvChapters((chapters, loadGen, frontendGen) => {
            if (
              !active ||
              !loadLifecycleGuardRef.current.acceptEvent("other", loadGen, undefined, frontendGen)
            ) {
              return;
            }
            useIntroStore.getState().setChapters(chapters);
          }),
          onMpvCommandWarning((msg) => {
            if (active) pushNote("warn", msg);
          }),
          onMpvError((msg, loadGen, frontendGen) => {
            if (
              !active ||
              !loadLifecycleGuardRef.current.acceptEvent("error", loadGen, msg, frontendGen)
            ) {
              return;
            }
            loadInFlightRef.current = false;
            setLoadingMedia(false);
            mpvStartedRef.current = false;
            mpvStartPromiseRef.current = null;
            mpvLifecycleActiveRef.current = false;
            const p = usePlayerStore.getState();
            const s = useSyncStore.getState();
            p.setEngineSurfaceVisible(false);
            p.setPlayerError(msg);
            pushNote("error", msg);
            void logFrontendEvent("error", "player.error", msg, "ERR_MPV");
            void handlePlayerCrashSync({
              syncConnected: s.status.state === "connected",
              wasPaused: p.paused,
              positionSecs: p.positionSecs,
              setLocalReady: s.setLocalReady,
              syncSetReady,
              syncUserPause,
              clearAnnouncementCache: () => {
                announcedFileKeyRef.current = null;
                autoReadyMarkedRef.current = false;
              },
            });
          }),
          onMpvSurfaceClick(() => {
            if (active) hideChrome();
          }),
          onMpvSurfaceDblClick(() => {
            if (active) toggleFullscreen();
          }),
          onWindowFullscreen((fs) => {
            if (active) {
              usePlayerStore.getState().setIsFullscreen(fs);
              setViewportTick((t) => t + 1);
            }
          }),
          onWindowRestored(() => {
            if (active) {
              viewportTrackerRef.current.markInvalidated();
              setViewportTick((t) => t + 1);
            }
          }),
          onSyncStatus((status) => {
            if (!active) return;
            if (!roomEventFilterRef.current.acceptStatus(status.state, status.sessionGen)) return;
            useSyncStore.getState().setStatus(status);
            if (status.state === "connected") {
              if (syncErrorGraceTimerRef.current !== null) {
                window.clearTimeout(syncErrorGraceTimerRef.current);
                syncErrorGraceTimerRef.current = null;
              }
              useNotificationStore.getState().dismissByTag("sync-error");
              const appNow = useAppStore.getState();
              if (appNow.roomCode) {
                {
                  const reqSeq = ++diagnosticsReqSeqRef.current;
                  const reqRosterGen = useVoiceStore.getState().rosterGen;
                  const reqRoom = appNow.roomCode;
                  void voiceGetDiagnostics()
                    .then((diag) => {
                      if (
                        diag?.peers &&
                        shouldAcceptDiagnosticsRoster({
                          mounted: active,
                          requestSeq: reqSeq,
                          latestRequestSeq: diagnosticsReqSeqRef.current,
                          requestRosterGen: reqRosterGen,
                          currentRosterGen: useVoiceStore.getState().rosterGen,
                          requestRoomCode: reqRoom,
                          currentRoomCode: useAppStore.getState().roomCode,
                          syncState: useSyncStore.getState().status.state,
                        })
                      ) {
                        useVoiceStore.getState().setRoster(diag.peers);
                        const vNow = useVoiceStore.getState();
                        if (
                          typeof diag.inVoice === "boolean" &&
                          !vNow.joining &&
                          diag.inVoice !== vNow.joined
                        ) {
                          vNow.setJoined(diag.inVoice);
                          if (!diag.inVoice) {
                            useVoiceStore.setState({
                              streamStatus: "idle",
                              localGateOpen: false,
                              localSpeaking: false,
                              speakingPeers: [],
                            });
                          }
                        }
                      }
                    })
                    .catch(() => undefined);
                }
                const createdNickname = pendingCreatedRoomNameRef.current;
                pendingCreatedRoomNameRef.current = null;
                useRecentRoomsStore.getState().recordJoin({
                  roomName: appNow.roomCode,
                  serverHost: appNow.serverEndpoint,
                  literalRoom: appNow.literalRoom,
                  hasPassword: Boolean(appNow.serverPassword),
                  hostOnly: appNow.hostOnlyRoom,
                  lastFilePath: appNow.selectedFilePath || undefined,
                  nickname: createdNickname || undefined,
                });
                if (createdNickname) {
                  const createdRoomId = buildRecentRoomId(
                    appNow.roomCode,
                    normalizeRecentServerHost(appNow.serverEndpoint),
                    appNow.literalRoom,
                  );
                  void updateChatHistoryRoomNickname(createdRoomId, createdNickname);
                }
              }
            } else {
              if (status.state === "disconnected" || status.state === "error") {
                useSyncStore.getState().setParticipants([]);
                useSyncStore.getState().setRoomControl({
                  ...EMPTY_ROOM_CONTROL,
                  adminUsernames: [],
                });
              }
              if (
                status.state === "disconnected" ||
                (status.state === "error" && status.circuitOpen)
              ) {
                knownPresencePeersRef.current = null;
                diagnosticsReqSeqRef.current += 1;
                useVoiceStore.getState().clearRoster();
              }
              useNotificationStore.getState().dismissByTagPrefix(NOT_READY_TAG_PREFIX);
              for (const pending of pendingPeerLeftTimers.values()) {
                window.clearTimeout(pending.timerId);
              }
              pendingPeerLeftTimers.clear();
            }
            syncDisconnectTrackerRef.current.onStatus(
              status,
              Boolean(useAppStore.getState().roomCode),
            );
          }),
          onSyncRoomRerolled(({ roomCode: nextCode, sessionGen }) => {
            if (!active || !nextCode || !roomEventFilterRef.current.acceptReroll(sessionGen)) {
              return;
            }
            if (useAppStore.getState().roomCode === nextCode) return;
            activeBackendRoomRef.current = nextCode;
            roomEventFilterRef.current.onRerolled(nextCode);
            useAppStore.getState().applyRerolledRoomCode(nextCode);
            try {
              void navigator.clipboard?.writeText(nextCode).catch(() => undefined);
            } catch {
              // ignore clipboard restriction
            }
            pushNote(
              "info",
              getLocale() === "ar"
                ? `الكود مستخدم بالفعل — تم التبديل إلى ${formatRoomCodeDisplay(nextCode)} ونسخه.`
                : `Code was already in use — switched to ${formatRoomCodeDisplay(nextCode)} and copied it.`,
              6500,
            );
          }),
          onSyncParticipants((list) => {
            if (!active) return;
            if (!roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const prevParticipants = useSyncStore.getState().participants;
            useSyncStore.getState().setParticipants(list);
            const syncState = useSyncStore.getState();
            const effUser = resolveEffectiveUsername(syncState.status, useAppStore.getState().username);
            const effBase = normalizePeerBaseKey(effUser);
            const nextKeys = new Set<string>();
            for (const p of list) {
              const k = normalizePeerBaseKey(p.username);
              if (k && k !== effBase && !p.username.trim().startsWith("__ep_peek_")) {
                nextKeys.add(k);
              }
            }
            const scheduleSilentPeerLeft = (departedName: string) => {
              const cleanPeer = departedName.trim();
              if (!cleanPeer || cleanPeer.startsWith("__ep_peek_")) return;
              const baseKey = normalizePeerBaseKey(cleanPeer);
              if (!baseKey || baseKey === effBase) return;
              if (pendingPeerLeftTimers.has(baseKey)) return;
              if (isPeerStillPresentInRoom(cleanPeer, list, effUser)) return;
              const baseGraceMs = isPeerLiveOnDirectMedia(cleanPeer)
                ? PEER_RECONNECT_LIVE_MEDIA_GRACE_MS
                : PEER_RECONNECT_GRACE_MS;
              const graceMs =
                Date.now() < episodeSwitchSettlingUntilRef.current
                  ? baseGraceMs + 3500
                  : baseGraceMs;
              const timerId = window.setTimeout(() => {
                pendingPeerLeftTimers.delete(baseKey);
                if (!active || !useAppStore.getState().roomCode) return;
                const sAfter = useSyncStore.getState();
                if (sAfter.status.state !== "connected") return;
                const selfAfter = resolveEffectiveUsername(
                  sAfter.status,
                  useAppStore.getState().username,
                );
                if (isPeerStillPresentInRoom(cleanPeer, sAfter.participants, selfAfter)) {
                  return;
                }
                recentPresenceLeftAtRef.current.set(baseKey, Date.now());
                knownPresencePeersRef.current?.delete(baseKey);
                const didPause = handlePeerDisconnected(cleanPeer);
                pushPresencePopup(cleanPeer, "left", didPause);
              }, graceMs);
              pendingPeerLeftTimers.set(baseKey, { timerId, peerName: cleanPeer });
            };
            for (const prevPeer of prevParticipants) {
              if (!isPeerStillPresentInRoom(prevPeer.username, list, effUser)) {
                scheduleSilentPeerLeft(prevPeer.username);
              }
            }
            if (syncState.status.state === "connected") {
              const nowMs = Date.now();
              if (knownPresencePeersRef.current === null) {
                if (list.length > 0) {
                  knownPresencePeersRef.current = nextKeys;
                  for (const k of nextKeys) {
                    recentPresenceJoinedAtRef.current.set(k, nowMs);
                  }
                }
              } else {
                for (const p of list) {
                  const k = normalizePeerBaseKey(p.username);
                  if (!k || k === effBase || p.username.trim().startsWith("__ep_peek_")) continue;
                  if (!knownPresencePeersRef.current.has(k) && !pendingPeerLeftTimers.has(k)) {
                    const leftAt = recentPresenceLeftAtRef.current.get(k);
                    const joinedAt = recentPresenceJoinedAtRef.current.get(k);
                    if (
                      (leftAt === undefined || nowMs - leftAt >= 25_000) &&
                      (joinedAt === undefined || nowMs - joinedAt >= 25_000)
                    ) {
                      pushPresencePopup(p.username, "joined");
                    }
                    recentPresenceJoinedAtRef.current.set(k, nowMs);
                    recentPresenceLeftAtRef.current.delete(k);
                  }
                }
                const mergedKnown = new Set(nextKeys);
                for (const pendingKey of pendingPeerLeftTimers.keys()) {
                  mergedKnown.add(pendingKey);
                }
                knownPresencePeersRef.current = mergedKnown;
              }
            }
            const notReady = getNotReadyPeers(
              syncState.status.state === "connected",
              list,
              effUser,
            );
            const noteStore = useNotificationStore.getState();
            for (const [baseKey, pending] of pendingPeerLeftTimers.entries()) {
              if (isPeerStillPresentInRoom(pending.peerName, list, effUser)) {
                window.clearTimeout(pending.timerId);
                pendingPeerLeftTimers.delete(baseKey);
              }
            }
            for (const p of list) {
              noteStore.dismissByTag(peerDisconnectedTag(p.username));
            }
            if (notReady.length === 0) {
              noteStore.dismissByTagPrefix(NOT_READY_TAG_PREFIX);
            } else {
              const notReadyKeys = new Set(notReady.map((p) => p.username.trim().toLowerCase()));
              for (const p of list) {
                const key = p.username.trim().toLowerCase();
                if (p.isReady && !notReadyKeys.has(key)) {
                  noteStore.dismissByTag(peerNotReadyTag(p.username));
                }
              }
              const prevReadySig = prevParticipants
                .map((p) => `${p.username.toLowerCase()}:${p.isReady ? 1 : 0}`)
                .join("|");
              const nextReadySig = list
                .map((p) => `${p.username.toLowerCase()}:${p.isReady ? 1 : 0}`)
                .join("|");
              if (prevReadySig !== nextReadySig) {
                noteStore.dismissByTag(PLAY_BLOCKED_TAG);
              }
            }
          }),
          onSyncPeerNotReady(({ username: peerName, manual }) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const notice = formatPeerNotReadyNotice(peerName);
            const pState = usePlayerStore.getState();
            if (Date.now() < episodeSwitchSettlingUntilRef.current) {
              const tid = window.setTimeout(() => {
                if (!active) return;
                const sCheck = useSyncStore.getState();
                if (sCheck.status.state !== "connected") return;
                const stillNotReady = sCheck.participants.some(
                  (p) =>
                    p.username.trim().toLowerCase() === peerName.trim().toLowerCase() &&
                    !p.isReady,
                );
                if (stillNotReady) {
                  pushNote("warn", notice, 4500, peerNotReadyTag(peerName), undefined, peerName);
                }
              }, 3000);
              peerNotReadyPauseTimers.add(tid);
            } else {
              pushNote("warn", notice, 4500, peerNotReadyTag(peerName), undefined, peerName);
            }

            const sState = useSyncStore.getState();
            const effUser = resolveEffectiveUsername(sState.status, useAppStore.getState().username);
            const ctrlLock = getControllerLockState(
              sState.status.state === "connected",
              sState.participants,
              effUser,
              sState.roomControl,
            );

            if (!pState.paused) {
              if (ctrlLock.hasControllers && ctrlLock.localIsController) {
                pState.setPaused(true);
                void safeMpvCall(mpvSetPause(true), "peerNotReady:mpvSetPause");
                void syncUserPause(pState.positionSecs).catch(() => undefined);
              } else if (!ctrlLock.lockedForLocalUser && manual) {
                const timerId = window.setTimeout(() => {
                  peerNotReadyPauseTimers.delete(timerId);
                  if (!active) return;
                  const playerNow = usePlayerStore.getState();
                  const syncNow = useSyncStore.getState();
                  if (playerNow.paused || syncNow.status.state !== "connected") return;
                  const peerStillNotReady = syncNow.participants.some(
                    (p) =>
                      p.username.trim().toLowerCase() === peerName.trim().toLowerCase() &&
                      !p.isReady,
                  );
                  if (peerStillNotReady) {
                    playerNow.setPaused(true);
                    void safeMpvCall(mpvSetPause(true), "peerNotReadyFallback:mpvSetPause");
                    void syncUserPause(playerNow.positionSecs).catch(() => undefined);
                  }
                }, 300);
                peerNotReadyPauseTimers.add(timerId);
              }
            }
          }),
          onSyncPeerLeft(({ username: peerName }) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const cleanPeer = peerName.trim();
            if (!cleanPeer || cleanPeer.startsWith("__ep_peek_")) return;
            const syncNow = useSyncStore.getState();
            const effSelf = resolveEffectiveUsername(
              syncNow.status,
              useAppStore.getState().username,
            );
            const baseKey = normalizePeerBaseKey(cleanPeer);
            if (!baseKey || baseKey === normalizePeerBaseKey(effSelf)) return;
            if (isPeerStillPresentInRoom(cleanPeer, syncNow.participants, effSelf)) {
              return;
            }
            const prevTimer = pendingPeerLeftTimers.get(baseKey);
            if (prevTimer) {
              window.clearTimeout(prevTimer.timerId);
              pendingPeerLeftTimers.delete(baseKey);
            }
            const baseGraceMs = isPeerLiveOnDirectMedia(cleanPeer)
              ? PEER_RECONNECT_LIVE_MEDIA_GRACE_MS
              : PEER_RECONNECT_GRACE_MS;
            const graceMs =
              Date.now() < episodeSwitchSettlingUntilRef.current
                ? baseGraceMs + 3500
                : baseGraceMs;
            const timerId = window.setTimeout(() => {
              pendingPeerLeftTimers.delete(baseKey);
              if (!active || !useAppStore.getState().roomCode) return;
              const sAfter = useSyncStore.getState();
              if (sAfter.status.state !== "connected") return;
              const selfAfter = resolveEffectiveUsername(
                sAfter.status,
                useAppStore.getState().username,
              );
              if (isPeerStillPresentInRoom(cleanPeer, sAfter.participants, selfAfter)) {
                return;
              }
              recentPresenceLeftAtRef.current.set(baseKey, Date.now());
              knownPresencePeersRef.current?.delete(baseKey);
              const didPause = handlePeerDisconnected(cleanPeer);
              pushPresencePopup(cleanPeer, "left", didPause);
            }, graceMs);
            pendingPeerLeftTimers.set(baseKey, { timerId, peerName: cleanPeer });
          }),
          onSyncPlayBlocked(({ usernames }) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const playerNow = usePlayerStore.getState();
            playerNow.setPaused(true);
            const msg = formatPlayBlockedByNotReadyMessage(usernames);
            pushNote("warn", msg, 4500, PLAY_BLOCKED_TAG);
          }),
          onSyncError((msg) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const cleanMsg = sanitizeSyncStatusMessage(msg);
            useSyncStore.getState().setLastError(cleanMsg);
            const immediateAuthOrRoomErr = /password|auth|full|banned|not found/i.test(msg);
            if (/password|auth/i.test(msg)) {
              const appNow = useAppStore.getState();
              if (appNow.roomCode) {
                const roomId = buildRecentRoomId(
                  appNow.roomCode,
                  appNow.serverEndpoint,
                  appNow.literalRoom,
                );
                useRecentRoomsStore.getState().setEncryptedPassword(roomId, undefined);
              }
            }
            if (syncErrorGraceTimerRef.current !== null) {
              window.clearTimeout(syncErrorGraceTimerRef.current);
              syncErrorGraceTimerRef.current = null;
            }
            if (immediateAuthOrRoomErr) {
              pushNote("error", cleanMsg, 6000, "sync-error");
            } else {
              syncErrorGraceTimerRef.current = window.setTimeout(() => {
                syncErrorGraceTimerRef.current = null;
                if (!active) return;
                if (useSyncStore.getState().status.state === "connected") return;
                pushNote("error", cleanMsg, 5500, "sync-error");
              }, 2500);
            }
          }),
          onSyncServerOverride((setBy) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const notice = formatControllerOverrideNotice(setBy);
            useSyncStore.getState().setServerOverrideNotice(notice);
            pushNote("info", notice);
          }),
          onSyncTimelineTransform((tx) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const syncStore = useSyncStore.getState();
            syncStore.setTimelineTransform(tx);
            if (syncStore.status.state === "connected") {
              usePlayerStore.getState().setSpeed(tx.scale);
            }
          }),
          onSyncRoomState(({ position, paused: roomPaused }) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useSyncStore.getState().setLiveRoomState(position, roomPaused);
          }),
          onSyncTimelineSegments((segments) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useSyncStore.getState().setTimelineSegments(segments);
          }),
          onSyncP2pStatus((p2p) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useSyncStore.getState().setP2pStatus(p2p);
          }),
          onSyncAutoAligned((evt) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            if (Date.now() < episodeSwitchSettlingUntilRef.current) return;
            pushNote("info", evt.summary, 3200, "sync-auto-align");
          }),
          onSyncRoomControl((rc) => {
            if (!active) return;
            if (!roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useSyncStore.getState().setRoomControl(rc);
          }),
          onSyncRoomLock((evt) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const prev = useSyncStore.getState().roomControl;
            useSyncStore.getState().setRoomControl({ ...prev, locked: evt.locked });
            playSoundCue(evt.locked ? "roomLocked" : "roomUnlocked");
            const selfName = resolveEffectiveUsername(
              useSyncStore.getState().status,
              useAppStore.getState().username,
            )
              .trim()
              .toLowerCase();
            const actorLabel = evt.by.trim().toLowerCase() === selfName ? "You" : evt.by;
            pushNote(
              "info",
              evt.locked
                ? actorLabel === "You"
                  ? tr("room.youLocked")
                  : tr("room.peerLocked", { actor: actorLabel })
                : actorLabel === "You"
                  ? tr("room.youUnlocked")
                  : tr("room.peerUnlocked", { actor: actorLabel }),
              3800,
              "room-lock-notice",
            );
          }),
          onSyncHostMuted((evt) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const vState = useVoiceStore.getState();
            if (vState.joined && !vState.muted) {
              vState.setMuted(true);
            }
            playSoundCue("micMuted");
            pushNote("info", tr("room.hostMutedYou", { actor: evt.by }), 4200, "host-muted-notice");
          }),
          onSyncPeerKicked((evt) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const selfName = resolveEffectiveUsername(useSyncStore.getState().status, useAppStore.getState().username).trim().toLowerCase();
            if (evt.username.trim().toLowerCase() === selfName) {
              pushNote("error", tr("room.youWereRemoved", { actor: evt.by }), 5200, "kicked-notice");
              void syncDisconnect().catch(() => undefined);
              useAppStore.getState().leaveRoom();
              return;
            }
            pushNote("info", tr("room.peerWasRemoved", { name: evt.username }), 3500, "peer-kicked-notice");
          }),
          onSyncSubDelaySync((evt) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const pNow = usePlayerStore.getState();
            if (!pNow.loaded) return;
            if (!pNow.tracks.some((t) => t.type === "sub" && t.selected)) return;
            const localFileKey = buildMediaFileKey(
              useAppStore.getState().selectedFileName,
              pNow.durationSecs,
            );
            if (evt.fileKey && localFileKey && evt.fileKey !== localFileKey) return;
            const currentDelay = useSubtitleStore.getState().delaySecs;
            if (Math.abs(currentDelay - evt.delaySecs) < 0.04) return;
            playSoundCue("subSyncPushed", { moviePlaying: pNow.loaded && !pNow.paused });
            const tag = formatSubDelayTag(evt.delaySecs);
            pushNote(
              "info",
              tr("sub.peerSyncedSubs", { actor: evt.by, delay: tag }),
              7000,
              "sub-delay-sync",
              {
                label: tr("common.apply"),
                onClick: () => {
                  void applyRoomSubtitleDelay(evt.delaySecs);
                },
              },
            );
          }),
          onSyncControlNotice((notice) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const formatted = formatControlNoticeMessage(
              notice,
              useSyncStore.getState().roomControl,
            );
            if (!formatted) return;
            pushNote(formatted.level, formatted.text, 4500, "room-control-notice");
            if (useAppStore.getState().osdEnabled && usePlayerStore.getState().loaded) {
              safeMpvCall(mpvShowOsdText(formatted.feedback || formatted.text), "osd:controlNotice");
            }
          }),
          onSyncRatingVote((vote) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            if (vote.avatarId) {
              useAppStore.getState().setPeerAvatar(vote.username, vote.avatarId);
            }
            const rStore = useRatingStore.getState();
            const streamNow = useStreamStore.getState();
            const participantsNow = useSyncStore.getState().participants;
            const { fileName: currentFileName, durationSecs: currentDur } =
              resolveEffectiveRatingMedia({
                streamRole: streamNow.role,
                activeStream: streamNow.activeStream,
                selectedFileName: useAppStore.getState().selectedFileName,
                durationSecs: usePlayerStore.getState().durationSecs,
                participants: participantsNow,
              });
            const currentMediaKey = buildRatingKey(currentFileName, currentDur);
            const localKey = currentMediaKey ?? (rStore.open ? rStore.activeKey : null);
            rStore.receivePeerVote(
              vote.key,
              vote.username,
              vote.avatarId,
              vote.score,
              localKey === vote.key ? currentFileName : null,
              Boolean(vote.hearted),
              localKey === vote.key ? currentDur : null,
            );
            const senderLower = vote.username.trim().toLowerCase();
            const isStreamHost =
              streamNow.role === "viewer" &&
              Boolean(streamNow.activeStream?.hostUsername) &&
              streamNow.activeStream!.hostUsername.trim().toLowerCase() === senderLower;
            const peer =
              localKey && localKey !== vote.key
                ? participantsNow.find(
                    (p) => p.username.trim().toLowerCase() === senderLower,
                  )
                : undefined;
            const matchesCurrentMedia =
              Boolean(localKey) &&
              (localKey === vote.key ||
                isStreamHost ||
                !peer ||
                peer.sourceRelation !== "differentMedia");
            if (localKey && localKey !== vote.key && matchesCurrentMedia) {
              rStore.receivePeerVote(
                localKey,
                vote.username,
                vote.avatarId,
                vote.score,
                currentFileName,
                Boolean(vote.hearted),
                currentDur,
              );
            }
            if (
              matchesCurrentMedia &&
              localKey &&
              (vote.score >= 0.75 || Boolean(vote.hearted)) &&
              useAppStore.getState().outroRatingEnabled &&
              usePlayerStore.getState().loaded
            ) {
              const displayTitle =
                (currentFileName ? formatCleanMediaLabel(currentFileName) : "") || "Current video";
              rStore.openForKey(localKey, displayTitle, currentFileName, currentDur);
            }
          }),
          onSyncOutroHint((hint) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const rStore = useRatingStore.getState();
            const confirmed = hint.endSecs > 0;
            rStore.receivePeerOutroHint(
              hint.key,
              hint.startSecs,
              hint.endSecs,
              hint.username,
              confirmed,
            );
            const streamNow = useStreamStore.getState();
            const participantsNow = useSyncStore.getState().participants;
            const { fileName: currentFileName, durationSecs: currentDur } =
              resolveEffectiveRatingMedia({
                streamRole: streamNow.role,
                activeStream: streamNow.activeStream,
                selectedFileName: useAppStore.getState().selectedFileName,
                durationSecs: usePlayerStore.getState().durationSecs,
                participants: participantsNow,
              });
            const currentMediaKey = buildRatingKey(currentFileName, currentDur);
            const localKey = currentMediaKey ?? (rStore.open ? rStore.activeKey : null);
            if (!localKey || localKey === hint.key) return;
            const senderLower = hint.username.trim().toLowerCase();
            const isStreamHost =
              streamNow.role === "viewer" &&
              Boolean(streamNow.activeStream?.hostUsername) &&
              streamNow.activeStream!.hostUsername.trim().toLowerCase() === senderLower;
            const peer = useSyncStore
              .getState()
              .participants.find((p) => p.username.trim().toLowerCase() === senderLower);
            if (isStreamHost || !peer || peer.sourceRelation !== "differentMedia") {
              rStore.receivePeerOutroHint(
                localKey,
                hint.startSecs,
                hint.endSecs,
                hint.username,
                confirmed,
              );
            }
          }),
          onSyncReaction((reaction) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            if (reaction.avatarId) {
              useAppStore.getState().setPeerAvatar(reaction.username, reaction.avatarId);
            }
            if (!useAppStore.getState().reactionsEnabled) return;
            enqueueReactionBurst({
              username: reaction.username,
              avatarId: reaction.avatarId,
              emoji: reaction.emoji,
              count: reaction.count,
              isSelf: false,
              positionSecs: usePlayerStore.getState().positionSecs,
            });
          }),
          onSyncChat((chatMsg) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            if (chatMsg.avatarId) {
              useAppStore.getState().setPeerAvatar(chatMsg.username, chatMsg.avatarId);
            }
            const chatStore = useChatStore.getState();
            const appState = useAppStore.getState();
            const syncState = useSyncStore.getState();
            const allowPeek = appState.chatPeeksEnabled;
            const localUsername = resolveEffectiveUsername(syncState.status, appState.username);
            const added = chatStore.receiveRemoteMessage(
              {
                id: chatMsg.id,
                sender: chatMsg.username,
                avatarId: chatMsg.avatarId,
                text: chatMsg.text,
                replyToId: chatMsg.replyToId ?? null,
                via: chatMsg.via,
              },
              { allowPeek, localUsername },
            );
            if (added) {
              const savedMsg = useChatStore
                .getState()
                .messages.find((m) => m.id === chatMsg.id && !m.isSelf);
              if (savedMsg) {
                persistChatMessage(savedMsg);
              }
            }
            if (added && !(chatStore.chatOpen && chatStore.partyTabActive)) {
              playSoundCue("chatMessage", {
                moviePlaying: !usePlayerStore.getState().paused,
              });
            }
          }),
          onSyncChatEdit((edit) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const editedAtMs = Date.now();
            const ok = useChatStore
              .getState()
              .applyMessageEdit(edit.targetMsgId, edit.username, edit.text, {
                isSelf: false,
                editedAtMs,
              });
            if (ok) {
              persistChatEdit(edit.targetMsgId, edit.text, editedAtMs);
            }
          }),
          onSyncChatDelete((del) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const ok = useChatStore
              .getState()
              .applyMessageDelete(del.targetMsgId, del.username, { isSelf: false });
            if (ok) {
              persistChatDelete(del.targetMsgId);
            }
          }),
          onSyncChatReact((react) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const chatState = useChatStore.getState();
            const actorLower = react.username.trim().toLowerCase();
            const targetMsg = chatState.messages.find(
              (m) => m.kind === "message" && m.id === react.targetMsgId,
            );
            const wasReacted = Boolean(
              targetMsg?.reactions[react.emoji]?.some(
                (u) => u.trim().toLowerCase() === actorLower,
              ),
            );
            const ok = chatState.toggleMessageReaction(
              react.targetMsgId,
              react.username,
              react.emoji,
            );
            if (ok) {
              persistChatReaction(react.targetMsgId, react.emoji, react.username, !wasReacted);
            }
          }),
          onSyncChatTyping((typing) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useChatStore.getState().setPeerTyping(typing.username, typing.isTyping);
          }),
          onSyncChatSeen((seen) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useChatStore.getState().recordPeerSeen(seen.username, seen.lastMsgId);
          }),
          onChatDelivery((delivery) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            import("../lib/chat").then(({ clearChatDeliveryTimer }) => {
              clearChatDeliveryTimer(delivery.id);
            });
            useChatStore.getState().setMessageDeliveryStatus(delivery.id, delivery.status);
          }),
          onSyncIntroSkipVote((vote) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useIntroStore.getState().recordSkipVote(vote.segKey, vote.username);
          }),
          onSyncHealth((health) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useSyncStore.getState().setSyncHealth(health);
          }),
          onSyncPeerAvatar((peerAv) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useAppStore.getState().setPeerAvatar(peerAv.username, peerAv.avatarId);
          }),
          onSyncPeerWatcher((peerWatcher) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const verifiedClaimBlocked =
              Boolean(peerWatcher.watcherId) &&
              isVerifiedWatcherId(peerWatcher.watcherId) &&
              !peerWatcher.pubkeyVerified;
            if (peerWatcher.watcherId && !verifiedClaimBlocked) {
              useAppStore.getState().setPeerWatcherId(peerWatcher.username, peerWatcher.watcherId);
              useVoiceStore.getState().syncPeerIdentity(peerWatcher.username, peerWatcher.watcherId);
            }
            if (peerWatcher.avatarId) {
              useAppStore.getState().setPeerAvatar(peerWatcher.username, peerWatcher.avatarId);
            }
            if (!verifiedClaimBlocked) {
              useRecentWatchersStore.getState().upsertWatcher({
                watcherId: peerWatcher.watcherId,
                inviteCap: peerWatcher.inviteCap,
                username: peerWatcher.username,
                avatarId: peerWatcher.avatarId,
                roomCode: useAppStore.getState().roomCode,
              });
            }
          }),
          onSyncRoomName((payload) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const appNow = useAppStore.getState();
            const syncNow = useSyncStore.getState();
            const effUserNow = resolveEffectiveUsername(syncNow.status, appNow.username);
            const isSelf =
              payload.username.trim().toLowerCase() === effUserNow.trim().toLowerCase();
            if (isSelf && !payload.silent) {
              return;
            }
            const cleanCode = appNow.roomCode?.trim();
            if (!cleanCode) return;
            const normHost = normalizeRecentServerHost(appNow.serverEndpoint);
            const targetRoomId = buildRecentRoomId(cleanCode, normHost, appNow.literalRoom);
            const cleanName = payload.roomName.trim().slice(0, 40);
            const recentStore = useRecentRoomsStore.getState();
            const existing = recentStore.rooms.find((r) => r.id === targetRoomId);
            const currentNickname = existing?.nickname?.trim() || "";
            if (cleanName === currentNickname) return;

            if (existing) {
              recentStore.setNickname(targetRoomId, cleanName);
            } else if (cleanName) {
              recentStore.recordJoin({
                roomName: cleanCode,
                serverHost: normHost,
                literalRoom: appNow.literalRoom,
                hasPassword: Boolean(appNow.serverPassword),
                hostOnly: appNow.hostOnlyRoom,
                nickname: cleanName,
              });
            }
            void updateChatHistoryRoomNickname(targetRoomId, cleanName);
            if (!payload.silent && !isSelf && currentNickname) {
              const ar = getLocale() === "ar";
              pushNote(
                "info",
                cleanName
                  ? ar
                    ? `غيّر ${payload.username} اسم الغرفة إلى "${cleanName}"`
                    : `${payload.username} renamed the room to "${cleanName}"`
                  : ar
                    ? `أعاد ${payload.username} تعيين اسم الغرفة`
                    : `${payload.username} reset the room name`,
                4500,
                "room-name-sync",
              );
            }
          }),
          onSyncPollCreate((poll) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const effUserNow = resolveEffectiveUsername(
              useSyncStore.getState().status,
              useAppStore.getState().username,
            );
            const displaced = usePollStore.getState().createOrReceivePoll(poll);
            if (displaced) {
              archivePollToChat(displaced, effUserNow);
            }
            const chatOpenNow = useChatStore.getState().chatOpen;
            if (!chatOpenNow && poll.creator.trim().toLowerCase() !== effUserNow.trim().toLowerCase()) {
              const ar = getLocale() === "ar";
              pushNote(
                "info",
                ar
                  ? `تصويت من ${poll.creator}: ${poll.question}`
                  : `Poll from ${poll.creator}: ${poll.question}`,
                5000,
                "chat-poll",
                {
                  label: ar ? "فتح الدردشة" : "Open Chat",
                  onClick: () => setChatSidebarOpenSmooth(true),
                },
                poll.creator,
              );
            }
          }),
          onSyncPollVote((pv) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            usePollStore.getState().castOrReceiveVote(pv.pollId, pv.username, pv.optionIdx);
          }),
          onSyncPollAddOption((pa) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            usePollStore.getState().addOptionToPoll(pa.pollId, pa.text, pa.username);
          }),
          onSyncPartySpeed((ps) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useSyncStore.getState().setPartySpeed(ps.speed);
            const eff = ps.speed * useSyncStore.getState().timelineScale;
            usePlayerStore.getState().setSpeed(eff);
            safeMpvCall(mpvSetSpeed(eff), "onSyncPartySpeed:mpvSetSpeed");
          }),
          onSyncSpotPing((sp) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useSyncStore.getState().addSpotPing({
              id: `p-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              sender: sp.username,
              xNorm: Math.min(1, Math.max(0, sp.x)),
              yNorm: Math.min(1, Math.max(0, sp.y)),
            });
          }),
          onSyncPartyBrb((brb) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            if (brb.active) {
              useSyncStore.getState().setPartyBrb({
                active: true,
                by: brb.username,
                durationSecs: brb.durationSecs,
                countdownSecs: brb.countdownSecs,
                endsAtMs: Date.now() + brb.durationSecs * 1000,
              });
            } else {
              useSyncStore.getState().setPartyBrb(null);
            }
          }),
          onSyncTimelineHighlight((hl) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            useSyncStore.getState().addTimelineHighlight({
              id: hl.id,
              positionSecs: hl.positionSecs,
              label: hl.label,
              username: hl.username,
            });
          }),
          onSyncRoomVoiceNote((vn) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const chatStore = useChatStore.getState();
            const appState = useAppStore.getState();
            chatStore.appendVoiceNoteMessage(
              {
                id: vn.id,
                sender: vn.username,
                avatarId: vn.avatarId,
                durationMs: vn.durationMs,
                dataB64: vn.dataB64,
                waveform: vn.waveform,
                isSelf: false,
                via: "p2p",
              },
              { allowPeek: appState.chatPeeksEnabled },
            );
            if (!(chatStore.chatOpen && chatStore.partyTabActive)) {
              playSoundCue("chatMessage", {
                moviePlaying: !usePlayerStore.getState().paused,
              });
            }
          }),
          onSyncChatImageMeta((meta) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const chatStore = useChatStore.getState();
            const appState = useAppStore.getState();
            const syncState = useSyncStore.getState();
            const localUsername = resolveEffectiveUsername(syncState.status, appState.username);
            const added = chatStore.receiveRemoteImageMeta(
              {
                id: meta.id,
                sender: meta.sender,
                avatarId: meta.avatarId,
                caption: meta.caption ?? null,
                spoiler: meta.spoiler,
                width: meta.width,
                height: meta.height,
                byteLen: meta.byteLen,
                replyToId: meta.replyToId ?? null,
                via: meta.via,
              },
              {
                mode: appState.chatImageMode,
                retention: appState.chatImageRetention,
                allowPeek: appState.chatPeeksEnabled,
                localUsername,
              },
            );
            if (added) {
              const savedImgMsg = useChatStore
                .getState()
                .messages.find((m) => m.id === meta.id && !m.isSelf);
              if (savedImgMsg) {
                persistChatMessage(savedImgMsg);
              }
            }
            if (added && !(chatStore.chatOpen && chatStore.partyTabActive)) {
              playSoundCue("chatMessage", {
                moviePlaying: !usePlayerStore.getState().paused,
              });
            }
          }),
          onSyncChatImageData((imgData) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const appState = useAppStore.getState();
            if (appState.chatImageMode === "off") return;
            try {
              const { objectUrl } = base64ToObjectUrl(imgData.dataB64, "image/webp");
              useChatStore
                .getState()
                .receiveRemoteImageData(imgData.id, objectUrl, appState.chatImageRetention);
            } catch {
              useChatStore.getState().markImageFailed(imgData.id);
            }
          }),
          onSyncSubtitleShared((payload) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const added = useSubtitleStore.getState().addSharedSubtitle({
              id: payload.id,
              sender: payload.sender,
              fileName: payload.fileName,
              ext: payload.ext,
              lang: payload.lang ?? null,
              content: payload.content,
              sizeBytes: payload.sizeBytes,
            });
            if (added) {
              const ar = getLocale() === "ar";
              const plan = planSharedSubtitleToast(
                sharedSubBurst,
                {
                  id: payload.id,
                  sender: payload.sender,
                  fileName: payload.fileName,
                },
                Date.now(),
                ar,
              );
              sharedSubBurst = plan.nextState;
              useNotificationStore.getState().push(
                "info",
                plan.message,
                plan.ttlMs,
                plan.tag,
                {
                  label: plan.actionLabel,
                  onClick: () => {
                    if (plan.actionKind === "apply" && plan.subtitleId) {
                      void applySharedRoomSubtitle(plan.subtitleId);
                    } else {
                      openSubtitlesPanelRef.current();
                    }
                  },
                },
              );
            }
          }),
          onSyncPeerSeek(({ username, deltaSecs }) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const rawAbs = Math.abs(deltaSecs);
            if (!Number.isFinite(rawAbs) || rawAbs < 1) return;
            const snapped =
              Math.abs(rawAbs - 10) <= 1.2
                ? 10
                : Math.abs(rawAbs - 5) <= 0.9
                  ? 5
                  : Math.round(rawAbs);
            usePlayerStore.getState().flashSeekCue({
              direction: deltaSecs < 0 ? "back" : "forward",
              deltaSecs: snapped,
              actor: username,
            });
          }),
          onVoiceRoster((roster) => {
            if (!active || !roomEventFilterRef.current.acceptRoomScopedEvent()) return;
            const prevState = useVoiceStore.getState();
            prevState.setRoster(roster);

            const selfUser = resolveEffectiveUsername(
              useSyncStore.getState().status,
              useAppStore.getState().username,
            );
            const diff = diffVoiceRosterPeers(voicePeerMapRef.current, roster, selfUser);
            const isSeed = voicePeerMapRef.current === null;
            voicePeerMapRef.current = diff.nextMap;

            const pNow = usePlayerStore.getState();
            const moviePlayingNow = pNow.loaded && !pNow.paused;
            const nowMs = Date.now();

            if (!isSeed && prevState.voiceEnabled) {
              for (const user of diff.joinedUsers) {
                const key = user.trim().toLowerCase();
                const leftAt = voiceLeftAtRef.current.get(key) ?? 0;
                if (nowMs - leftAt < 4000) continue; // Suppress rapid reconnect flap
                if (prevState.joined) {
                  playSoundCue("peerVoiceJoined", { moviePlaying: moviePlayingNow });
                } else {
                  playSoundCue("peerVoiceJoined", { moviePlaying: moviePlayingNow });
                  if (nowMs - lastVoiceInviteToastAtRef.current > 12000) {
                    lastVoiceInviteToastAtRef.current = nowMs;
                    const ar = getLocale() === "ar";
                    pushNote(
                      "info",
                      ar
                        ? `بدأ ${user} المحادثة الصوتية`
                        : `${user} started voice chat`,
                      8000,
                      "voice-peer-started",
                      {
                        label: ar ? "انضمام" : "Join",
                        onClick: () => {
                          void joinVoiceSession().then((outcome) => {
                            if (outcome === "needsBtConfirm") {
                              useVoiceStore.getState().setBtConfirmPending(true);
                              setChatSidebarOpenSmoothRef.current(true);
                            }
                          });
                        },
                      },
                      user,
                    );
                  }
                }
              }
              if (prevState.joined) {
                for (const user of diff.leftUsers) {
                  voiceLeftAtRef.current.set(user.trim().toLowerCase(), nowMs);
                  playSoundCue("peerVoiceLeft", { moviePlaying: moviePlayingNow });
                }
              }
            }

            // Surface blocked P2P voice peers globally after 4s grace window
            const blockedNames = roster
              .filter((r) => r.inVoice && r.transport === "blocked")
              .map((r) => r.username);
            if (prevState.joined && blockedNames.length > 0) {
              if (blockedVoiceTimer === null && !blockedVoiceNotified) {
                blockedVoiceTimer = window.setTimeout(() => {
                  blockedVoiceTimer = null;
                  if (!active || !useVoiceStore.getState().joined) return;
                  const currentBlocked = useVoiceStore
                    .getState()
                    .roster.filter((r) => r.inVoice && r.transport === "blocked");
                  if (currentBlocked.length === 0) return;
                  blockedVoiceNotified = true;
                  const names = currentBlocked.map((b) => b.username).join(", ");
                  const ar = getLocale() === "ar";
                  pushNote(
                    "warn",
                    ar
                      ? `الصوت المباشر محجوب مع ${names} — تحقق من إعدادات الصوت والميكروفون.`
                      : `Direct voice blocked for ${names} — check Relay settings in Voice & Audio.`,
                    7500,
                    VOICE_PEER_BLOCKED_NOTE_TAG,
                    {
                      label: ar ? "الصوت والميكروفون" : "Voice & Audio",
                      onClick: () => useAppStore.getState().openSettings("voice"),
                    },
                  );
                }, 12000);
              }
            } else {
              if (blockedVoiceTimer !== null) {
                window.clearTimeout(blockedVoiceTimer);
                blockedVoiceTimer = null;
              }
              if (blockedVoiceNotified) {
                blockedVoiceNotified = false;
                useNotificationStore.getState().dismissByTag(VOICE_PEER_BLOCKED_NOTE_TAG);
              }
            }
          }),
          onVoiceSpeaking((speakers) => {
            if (!active) return;
            useVoiceStore.getState().setSpeakingPeers(speakers);
          }),
          onVoiceLevel((lvl) => {
            if (!active) return;
            useVoiceStore
              .getState()
              .setLocalLevel(lvl.db, lvl.speechProb, lvl.gateOpen, lvl.speaking);
          }),
          onVoiceLocalState((st) => {
            if (!active) return;
            const prevVoice = useVoiceStore.getState();
            const deafChanged = prevVoice.deafened !== st.deafened;
            const muteChanged = prevVoice.muted !== st.muted;
            const changed = deafChanged || muteChanged;
            prevVoice.applyLocalState(
              st.muted,
              st.deafened,
              st.pttActive,
              st.preDeafenMuted,
            );
            if (changed && prevVoice.joined) {
              prevVoice.flashMicCue(st.muted || st.deafened);
              const p = usePlayerStore.getState();
              const isAr = getLocale() === "ar";
              p.flashFeedback(
                st.deafened
                  ? (isAr ? "تم كتم السماعات والميكروفون" : "Audio & Mic Deafened")
                  : st.muted
                    ? (isAr ? "تم كتم الميكروفون" : "Mic Muted")
                    : (isAr ? "تم تشغيل الميكروفون" : "Mic Unmuted"),
              );
              const cue = deafChanged
                ? st.deafened
                  ? "voiceDeafened"
                  : "voiceUndeafened"
                : st.muted
                  ? "micMuted"
                  : "micUnmuted";
              playSoundCue(cue, {
                moviePlaying: p.loaded && !p.paused,
              });
            }
          }),
          onVoiceStatus((st) => {
            if (!active) return;
            const vNow = useVoiceStore.getState();
            vNow.applyStatusPayload(st);
            if (!vNow.joined) return;
            const noteStore = useNotificationStore.getState();
            if (
              st.streamStatus === "micBusy" ||
              st.streamStatus === "permissionDenied" ||
              st.streamStatus === "error"
            ) {
              if (reconnectingVoiceTimer !== null) {
                window.clearTimeout(reconnectingVoiceTimer);
                reconnectingVoiceTimer = null;
              }
              const ar = getLocale() === "ar";
              const msg =
                st.streamStatus === "permissionDenied"
                  ? ar
                    ? "تم رفض إذن الميكروفون من خصوصية Windows."
                    : "Microphone permission denied by Windows Privacy."
                  : st.streamError ??
                    (st.streamStatus === "micBusy"
                      ? ar
                        ? "الميكروفون مستخدم حصرياً بواسطة تطبيق آخر."
                        : "Microphone is in exclusive use by another app."
                      : ar
                        ? "حدث خطأ في بث المحادثة الصوتية."
                        : "Voice audio stream encountered an error.");
              pushNote("error", msg, 8000, VOICE_HEALTH_NOTE_TAG, {
                label: ar ? "الصوت والميكروفون" : "Voice & Audio",
                onClick: () => useAppStore.getState().openSettings("voice"),
              });
            } else if (st.streamStatus === "reconnecting") {
              if (reconnectingVoiceTimer === null) {
                reconnectingVoiceTimer = window.setTimeout(() => {
                  reconnectingVoiceTimer = null;
                  if (!active) return;
                  const s = useVoiceStore.getState();
                  if (s.joined && s.streamStatus === "reconnecting") {
                    const ar = getLocale() === "ar";
                    pushNote(
                      "warn",
                      s.streamError ?? (ar ? "فُقد جهاز الصوت — جارٍ إعادة الاتصال…" : "Audio device lost — reconnecting…"),
                      6500,
                      VOICE_HEALTH_NOTE_TAG,
                      {
                        label: ar ? "الصوت والميكروفون" : "Voice & Audio",
                        onClick: () => useAppStore.getState().openSettings("voice"),
                      },
                    );
                  }
                }, 2200);
              }
            } else if (st.bluetoothHfpDropped) {
              const ar = getLocale() === "ar";
              pushNote(
                "warn",
                ar
                  ? "انخفضت جودة ميكروفون البلوتوث — بدّل الميكروفون أو اختر الاستماع فقط."
                  : "Bluetooth mic dropped into low-quality mode — switch mic or Listen Only.",
                7500,
                VOICE_HEALTH_NOTE_TAG,
                {
                  label: ar ? "الصوت والميكروفون" : "Voice & Audio",
                  onClick: () => useAppStore.getState().openSettings("voice"),
                },
              );
            } else if (st.streamStatus === "live") {
              if (reconnectingVoiceTimer !== null) {
                window.clearTimeout(reconnectingVoiceTimer);
                reconnectingVoiceTimer = null;
              }
              noteStore.dismissByTag(VOICE_HEALTH_NOTE_TAG);
            }
          }),
          onVoiceDevicesChanged(() => {
            if (!active) return;
            const s = useVoiceStore.getState();
            void voiceListDevices(s.inputDevice, s.outputDevice)
              .then((d) => {
                if (active) useVoiceStore.getState().setDevices(d);
              })
              .catch(() => undefined);
          }),
        ]);

        if (!active) {
          fns.forEach((fn) => fn());
        } else {
          unlisteners.push(...fns);
        }
      } finally {
        markListenersReady();
      }

      // Sync initial fullscreen state if OS entered fullscreen externally
      const initialFs = await windowIsFullscreen().catch(() => false);
      if (active) usePlayerStore.getState().setIsFullscreen(initialFs);
      void voiceSetConfig(useVoiceStore.getState().toConfigDto()).catch(() => undefined);
      useVoiceStore.getState().syncAllPeerVolumesToBackend();
    };

    void setup();

    return () => {
      active = false;
      markListenersReady();
      if (blockedVoiceTimer !== null) {
        window.clearTimeout(blockedVoiceTimer);
        blockedVoiceTimer = null;
      }
      if (reconnectingVoiceTimer !== null) {
        window.clearTimeout(reconnectingVoiceTimer);
        reconnectingVoiceTimer = null;
      }
      for (const timerId of peerNotReadyPauseTimers) {
        window.clearTimeout(timerId);
      }
      peerNotReadyPauseTimers.clear();
      for (const pending of pendingPeerLeftTimers.values()) {
        window.clearTimeout(pending.timerId);
      }
      pendingPeerLeftTimers.clear();
      unlisteners.forEach((fn) => fn());
    };
  }, [hideChrome, pushNote, toggleFullscreen]);

  // Tauri native drag-and-drop (Fixes 16 & 19)
  useEffect(() => {
    if (!isDesktop()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    const bindDrop = async () => {
      try {
        const win = getCurrentWebviewWindow();
        const fn = await win.onDragDropEvent(async (event) => {
          if (disposed) return;
          const payload = event.payload;
          if (payload.type === "enter" || payload.type === "over") {
            setIsDragActive(true);
            return;
          }
          if (payload.type === "leave") {
            setIsDragActive(false);
            return;
          }
          if (payload.type === "drop") {
            setIsDragActive(false);
            const dropGate = checkDropDuringDialog(dialogOpenRef.current);
            if (!dropGate.allowed) {
              if (dropGate.notice) pushNote("info", dropGate.notice);
              return;
            }
            await loadMediaInputs(payload.paths || []);
          }
        });
        if (disposed) fn();
        else unlisten = fn;
      } catch {
        // Ignore if running outside Tauri webview window
      }
    };

    void bindDrop();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadMediaInputs, pushNote]);

  // Files opened from Windows ("Open with" / double-click) while a room is active.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const path = (e as CustomEvent<string>).detail;
      if (typeof path === "string" && path) void loadMediaInputs([path]);
    };
    window.addEventListener(OPEN_FILE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_FILE_EVENT, onOpen);
  }, [loadMediaInputs]);

  // Keep child mpv HWND spanning the full stage container so live margin shifts never recreate its swapchain (Fix 15)
  useEffect(() => {
    if (!isDesktop() || !mpvStartedRef.current || surfaceHoldPending) {
      return;
    }
    const plan = viewportTrackerRef.current.planResize(stageRect);
    if (plan.send) {
      safeMpvCall(mpvResize(stageRect, plan.forceFlag), "mpvResize");
    }
  }, [stageRect, surfaceHoldPending]);

  const overlayModalOpen = overlayModalCount > 0 || confirmDialogOpen;
  const anyBlockingModalOpen = settingsOpen || shortcutsOpen || myRatingsOpen || overlayModalOpen;
  const modalPresence = useAnimatedPresence(anyBlockingModalOpen, 200);
  const modalBlockingVideo = anyBlockingModalOpen || modalPresence.mounted;
  const videoSurfacePaused = modalBlockingVideo;

  const wasSurfaceHiddenByOverlayRef = useRef(false);

  // Hide child HWND while fullscreen modals, native dialogs, or player failure cover video (Fix 16)
  useEffect(() => {
    if (!isDesktop() || !mpvStartedRef.current) return;
    const shouldShow = !videoSurfacePaused && !playerError && !dialogOpenRef.current && !nativeDialogOpen;
    if (!shouldShow) {
      wasSurfaceHiddenByOverlayRef.current = true;
      ++surfaceRestoreSeqRef.current;
      if (surfaceHoldTimerRef.current !== null) {
        window.clearTimeout(surfaceHoldTimerRef.current);
        surfaceHoldTimerRef.current = null;
      }
      setSurfaceHoldPending(false);

      const cached = getLastCleanFreezeFrame();
      if (cached && !usePlayerStore.getState().frozenFrame) {
        usePlayerStore.getState().setFrozenFrame(cached);
      }
      if (
        !playerError &&
        usePlayerStore.getState().loaded &&
        usePlayerStore.getState().engineSurfaceVisible
      ) {
        let cancelled = false;
        void (async () => {
          const snap = await captureCleanFrozenFrame(1280, 720);
          if (snap && !cancelled) {
            usePlayerStore.getState().setFrozenFrame(snap);
          }
          if (!cancelled) {
            await new Promise<void>((resolve) => {
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            });
          }
          if (!cancelled) {
            safeMpvCall(mpvSetVisible(false), "mpvSetVisible");
          }
        })();
        return () => {
          cancelled = true;
        };
      }
      safeMpvCall(mpvSetVisible(false), "mpvSetVisible");
      return;
    }

    if (wasSurfaceHiddenByOverlayRef.current) {
      wasSurfaceHiddenByOverlayRef.current = false;
      if (!usePlayerStore.getState().engineSurfaceVisible) {
        void restoreLiveMpvSurfaceAfterPause();
      } else {
        safeMpvCall(mpvSetVisible(true), "mpvSetVisible");
      }
    }
  }, [videoSurfacePaused, playerError, loaded, nativeDialogOpen, restoreLiveMpvSurfaceAfterPause]);

  useEffect(() => {
    const q = usePlaylistStore.getState().queue;
    if (q.length === 0 || !isDesktop()) return;
    let active = true;
    const paths = q.map((item) => item.path);
    void checkLocalFilesExist(paths).then((exists) => {
      if (!active || exists.length !== paths.length) return;
      const keep = new Set<string>();
      for (let i = 0; i < paths.length; i += 1) {
        if (exists[i]) keep.add(paths[i].trim().toLowerCase());
      }
      usePlaylistStore.getState().pruneMissingQueuePaths(keep);
    });
    return () => {
      active = false;
    };
  }, []);

  // Wake/auto-hide cinema chrome & allow Escape to close floating popover
  useEffect(() => {
    wakeChrome();
    return () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
  }, [
    loaded,
    paused,
    isFullscreen,
    fullWidthPlayBar,
    panelOpen,
    contextMenu,
    settingsOpen,
    shortcutsOpen,
    myRatingsOpen,
    overlayModalCount,
    playerError,
    alignMode,
    wakeChrome,
  ]);

  useEffect(() => {
    const onPointerActivity = (e: MouseEvent) => {
      if (
        e.target instanceof Element &&
        e.target.closest('[data-docked-sidebar="true"], [data-sidebar-surface="true"]')
      ) {
        return;
      }
      onPassivePointerMove();
    };
    const onDocumentMouseLeave = () => {
      barHoveredRef.current = false;
      if (canAutoHideChromeNow()) {
        hideChrome();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Tab" && !isTextEntryElement(e.target)) {
        wakeChrome();
      }
      if (
        e.code === "Escape" &&
        !e.defaultPrevented &&
        !useAppStore.getState().settingsOpen &&
        !useAppStore.getState().shortcutsOpen &&
        !useAppStore.getState().myRatingsOpen &&
        useAppStore.getState().overlayModalCount === 0 &&
        useConfirmStore.getState().pending === null
      ) {
        if (panelOpenRef.current) {
          setPanelOpen(false);
        } else if (useChatStore.getState().chatOpen) {
          setChatSidebarOpenSmoothRef.current(false);
        }
      }
    };
    window.addEventListener("mousemove", onPointerActivity, { passive: true });
    document.addEventListener("mouseleave", onDocumentMouseLeave);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousemove", onPointerActivity);
      document.removeEventListener("mouseleave", onDocumentMouseLeave);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [canAutoHideChromeNow, hideChrome, onPassivePointerMove, wakeChrome]);

  const syncStatusState = syncStatus.state;
  const syncActiveEndpoint =
    syncStatus.state === "disconnected" ? serverEndpoint : syncStatus.endpoint || serverEndpoint;

  // Fix 02 + Fix 08 + Fix 09: Announce loaded file per session, auto-ready once loaded, and lock speed 1.0x
  useEffect(() => {
    const syncConnected = syncStatusState === "connected";

    const decision = shouldAnnounceFile(announcedFileKeyRef.current, {
      syncConnected,
      endpoint: syncActiveEndpoint,
      username,
      roomCode,
      fileName: selectedFileName,
      loaded,
      durationSecs,
      hashIdentity: hashFilenames,
    });
    announcedFileKeyRef.current = decision.nextKey;

    if (decision.announce && selectedFileName) {
      void syncSetFile({
        name: selectedFileName,
        path: selectedFilePath,
        durationSecs,
        hashIdentity: hashFilenames,
      });
    }

    if (
      shouldAutoReadyOnFileLoad({
        syncConnected,
        loaded,
        alreadyAutoMarked: autoReadyMarkedRef.current,
      })
    ) {
      autoReadyMarkedRef.current = true;
      useSyncStore.getState().setLocalReady(true);
      void syncSetReady(true, false);
    }

    const targetSpeed = partySpeed * timelineScale;
    if (shouldResetSpeedForSync(syncConnected, speed, targetSpeed)) {
      usePlayerStore.getState().setSpeed(targetSpeed);
      safeMpvCall(mpvSetSpeed(targetSpeed), "mpvSetSpeed");
    }
  }, [
    durationSecs,
    hashFilenames,
    loaded,
    partySpeed,
    roomCode,
    selectedFileName,
    selectedFilePath,
    speed,
    syncActiveEndpoint,
    syncStatusState,
    timelineScale,
    username,
  ]);

  // Auto-restore previously saved source offset/FPS calibration when resuming with a differing peer encode
  useEffect(() => {
    if (syncStatus.state !== "connected" || !loaded || !selectedFileName || durationSecs <= 0) {
      if (syncStatus.state !== "connected") {
        restoredAlignmentPairRef.current = null;
      }
      return;
    }
    const effUser = resolveEffectiveUsername(syncStatus, username);
    const peer = findAlignmentTargetPeer(participants, effUser);
    if (!peer || peer.fileMatch === "matched") {
      return;
    }
    const pairKey = buildAlignmentPairKey(
      selectedFileName,
      durationSecs,
      peer.fileName,
      peer.fileDuration,
    );
    if (!pairKey || restoredAlignmentPairRef.current === pairKey) {
      return;
    }
    restoredAlignmentPairRef.current = pairKey;
    const currentIdentity = isIdentityTransform({
      offsetSecs: timelineOffsetSecs,
      scale: timelineScale,
    });
    if (!currentIdentity) return;
    const saved = loadSavedSourceAlignment(pairKey);
    if (!saved) return;
    useSyncStore.getState().setTimelineTransform(saved);
    usePlayerStore.getState().setSpeed(saved.scale);
    safeMpvCall(mpvSetSpeed(saved.scale), "restore:mpvSetSpeed");
    void syncSetTimelineTransform(saved).catch(() => undefined);
    if (!seamlessSeriesSwitchRef.current) {
      pushNote(
        "info",
        getLocale() === "ar"
          ? `تمت استعادة مواءمة المصدر المحفوظة (${formatSignedOffset(saved.offsetSecs)}).`
          : `Restored saved source alignment (${formatSignedOffset(saved.offsetSecs)}).`,
      );
    }
  }, [
    durationSecs,
    loaded,
    participants,
    pushNote,
    selectedFileName,
    syncStatus,
    timelineOffsetSecs,
    timelineScale,
    username,
  ]);

  // Track accurate co-watch time with every peer watching in the same room (even before becoming friends)
  useEffect(() => {
    if (syncStatus.state !== "connected" || !loaded || paused || loadingMedia || !roomCode) {
      return;
    }
    let lastTickMs = Date.now();
    const timer = window.setInterval(() => {
      const nowMs = Date.now();
      const deltaSecs = clampWatchDeltaSeconds(nowMs - lastTickMs);
      lastTickMs = nowMs;
      if (deltaSecs <= 0) return;

      const appNow = useAppStore.getState();
      const syncNow = useSyncStore.getState();
      if (syncNow.status.state !== "connected") return;
      const pNow = usePlayerStore.getState();
      if (!pNow.loaded || pNow.paused) return;

      const localNameLow = resolveEffectiveUsername(syncNow.status, appNow.username)
        .trim()
        .toLowerCase();
      const localWatcherId = getOrCreateWatcherIdentity().watcherId;

      const activePeerIds: string[] = [];
      for (const peer of syncNow.participants) {
        const unameLow = peer.username.trim().toLowerCase();
        if (!unameLow || unameLow === localNameLow) continue;
        if (peer.fileMatch === "noFile" || !peer.fileName?.trim()) continue;
        const wid = appNow.peerWatcherIds[unameLow];
        if (wid) activePeerIds.push(wid);
      }
      if (activePeerIds.length === 0) return;

      const friendIds = new Set(
        useFriendsStore.getState().friends.map((f) => f.watcherId.toLowerCase()),
      );
      const streamNow = useStreamStore.getState();
      const { fileName: effWatchName } = resolveEffectiveRatingMedia({
        streamRole: streamNow.role,
        activeStream: streamNow.activeStream,
        selectedFileName: appNow.selectedFileName,
        durationSecs: pNow.durationSecs,
        participants: syncNow.participants,
      });
      const titleKey =
        formatCleanMediaLabel(effWatchName || "") || effWatchName || "";

      useWatchTogetherStore.getState().recordTick({
        localWatcherId,
        peerWatcherIds: activePeerIds,
        deltaSecs,
        roomCode,
        titleKey,
        nowMs,
        friendIds,
      });
    }, 5000);

    return () => window.clearInterval(timer);
  }, [syncStatus.state, loaded, paused, loadingMedia, roomCode]);

  // Subtle room audio cues when joining, peers entering/leaving, or all viewers ready
  useEffect(() => {
    if (roomCode) {
      roomEnteredAtRef.current = Date.now();
    }
    soundTrackerRef.current.reset();
    syncDisconnectTrackerRef.current.reset();
    peerFileObservationsRef.current.clear();
    handledAutoOpenKeysRef.current.clear();
    closedFileKeysRef.current.clear();
    lastLocalCloseAtRef.current = null;
    hadLoadedFileInRoomRef.current = false;
    knownPresencePeersRef.current = null;
    recentPresenceLeftAtRef.current.clear();
    recentPresenceJoinedAtRef.current.clear();
    for (const timerId of presencePopupTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    presencePopupTimersRef.current.clear();
    setPresencePopups([]);
    return () => {
      soundTrackerRef.current.reset();
      syncDisconnectTrackerRef.current.reset();
      peerFileObservationsRef.current.clear();
      handledAutoOpenKeysRef.current.clear();
      closedFileKeysRef.current.clear();
      lastLocalCloseAtRef.current = null;
      hadLoadedFileInRoomRef.current = false;
      knownPresencePeersRef.current = null;
      recentPresenceLeftAtRef.current.clear();
      recentPresenceJoinedAtRef.current.clear();
      for (const timerId of presencePopupTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      presencePopupTimersRef.current.clear();
    };
  }, [roomCode]);

  useEffect(() => {
    const cues = soundTrackerRef.current.update(syncStatus, participants, username);
    if (cues.length === 0) return;
    const player = usePlayerStore.getState();
    const moviePlaying = player.loaded && !player.paused;
    for (const cue of cues) {
      playSoundCue(cue, { moviePlaying });
    }
  }, [participants, syncStatus, username]);

  // Follow controller / party member when switching episodes within a loaded season queue
  useEffect(() => {
    const syncConnectedNow = syncStatus.state === "connected";
    const effUserNow = resolveEffectiveUsername(syncStatus, username);
    const ctrlLockNow = getControllerLockState(
      syncConnectedNow,
      participants,
      effUserNow,
      roomControl,
    );
    const nowMs = Date.now();
    const decision = resolveFollowPartyEpisode({
      syncConnected: syncConnectedNow,
      followPartyEpisode,
      participants,
      localUsername: effUserNow,
      playlistItems,
      playlistIndex,
      loadInFlight: loadingMedia || loadInFlightRef.current,
      previousPeerFile: lastPeerFileRef.current,
      justAdvancedFromPath: justAdvancedFromPathRef.current,
      hasControllers: ctrlLockNow.hasControllers,
      localIsController: ctrlLockNow.localIsController,
      recentLocalSwitches: recentLocalSwitchesRef.current,
      recentFollowTimestamps: recentFollowTimestampsRef.current,
      nowMs,
    });
    lastPeerFileRef.current = decision.nextPeerFile;
    if (decision.action === "follow") {
      recentFollowTimestampsRef.current = [
        ...recentFollowTimestampsRef.current.filter((t) => nowMs - t < 10_000),
        nowMs,
      ].slice(-10);
      void switchToPartyEpisode(decision.targetIndex, "follow");
    }
  }, [
    followPartyEpisode,
    loadingMedia,
    participants,
    playlistIndex,
    playlistItems,
    pushNote,
    roomControl,
    switchToPartyEpisode,
    syncStatus,
    username,
  ]);

  const chrome = resolveFullscreenChromeState({
    isFullscreen,
    panelOpen,
    modalsOpen: settingsOpen || shortcutsOpen || myRatingsOpen || overlayModalOpen,
  });

  const showFloatingCapsule = chrome.showTransportBar && !chromeIdle;
  const showWindowBar = !isFullscreen && !chromeIdle;
  const desktopRuntime = isDesktop();
  const showVideoBackdrop =
    loaded &&
    !playerError &&
    !videoSurfacePaused &&
    !surfaceHoldPending &&
    (!desktopRuntime || engineSurfaceVisible);
  const isMediaLoadingPlaceholder =
    loadingMedia ||
    (desktopRuntime &&
      Boolean(selectedFilePath) &&
      !loaded &&
      !playerError &&
      autoLoadedPathRef.current !== selectedFilePath);
  const [spinnerGraceReady, setSpinnerGraceReady] = useState(false);
  useEffect(() => {
    if (!isMediaLoadingPlaceholder) {
      setSpinnerGraceReady(false);
      return;
    }
    if (!seamlessSeriesSwitchRef.current) {
      setSpinnerGraceReady(true);
      return;
    }
    const timer = window.setTimeout(() => setSpinnerGraceReady(true), 260);
    return () => window.clearTimeout(timer);
  }, [isMediaLoadingPlaceholder]);
  const loadingSpinnerVisible = isMediaLoadingPlaceholder && spinnerGraceReady;
  useEffect(() => {
    if (
      streamRole === "viewer" &&
      activeStream &&
      loaded &&
      showVideoBackdrop &&
      !streamFirstFrameRevealed
    ) {
      setStreamFirstFrameRevealed(true);
      if (lastRevealedMediaNameRef.current !== activeStream.mediaName) {
        showEpisodeTitleCard(activeStream.mediaName);
      }
      lastRevealedMediaNameRef.current = activeStream.mediaName;
    }
  }, [streamRole, activeStream, loaded, showVideoBackdrop, streamFirstFrameRevealed, showEpisodeTitleCard]);
  const streamCurtainActive =
    Boolean(activeStream) &&
    !playerError &&
    (joiningStream || (streamRole === "viewer" && !streamFirstFrameRevealed));
  const streamCurtainPresence = useAnimatedPresence(streamCurtainActive, 420);
  const prePlayLoungeActive = shouldShowPrePlayLounge({
    roomCode,
    miniMode,
    loaded,
    loadingAutoRestored: Boolean(roomEntryPrePlayEligible && selectedFilePath && !loaded),
    paused,
    playerError,
    streamCurtainActive,
    joiningStream,
    entryPrePlayEligible: roomEntryPrePlayEligible,
    sessionHasPlayed,
    dismissed: prePlayDismissed,
  });
  prePlayLoungeActiveRef.current = prePlayLoungeActive;
  const prePlayResumeEntries = useResumeStore((s) => (prePlayLoungeActive ? s.entries : null));
  const prePlayLivePositionSecs = usePlayerStore((s) => (prePlayLoungeActive ? s.positionSecs : 0));
  const effectiveLocalUserForPrePlay = resolveEffectiveUsername(syncStatus, username)
    .trim()
    .toLowerCase();
  const otherPeerHasLoadedFile = roomParticipants.some(
    (p) => p.username.trim().toLowerCase() !== effectiveLocalUserForPrePlay && Boolean(p.fileName),
  );
  const prePlaySavedResumeSecs =
    prePlayLoungeActive &&
    rememberPlaybackPosition &&
    prePlayResumeEntries &&
    !otherPeerHasLoadedFile
      ? resolveSavedResumeSecsForFile({
          entries: prePlayResumeEntries,
          filePath: selectedFilePath,
          fileName: selectedFileName,
          durationSecs,
          rememberPlaybackPosition,
        })
      : 0;
  const prePlayResumeSecs =
    prePlayLivePositionSecs >= RESUME_MIN_SECS ? prePlayLivePositionSecs : prePlaySavedResumeSecs;
  const lobbyStageActive =
    Boolean(roomCode) &&
    !miniMode &&
    !joiningStream &&
    !streamCurtainActive &&
    !playerError &&
    ((!loaded && (!isMediaLoadingPlaceholder || (roomEntryPrePlayEligible && !prePlayDismissed))) ||
      prePlayLoungeActive);
  const lobbyStagePresence = useAnimatedPresence(lobbyStageActive, 380);
  const liveVideoGlassActive = showVideoBackdrop && !lobbyStageActive;
  useEffect(() => {
    if (!selectedFilePath) {
      pendingDeferredTitleCardRef.current = null;
      return;
    }
    if (!lobbyStageActive && loaded && !paused && pendingDeferredTitleCardRef.current) {
      const deferredName = pendingDeferredTitleCardRef.current;
      pendingDeferredTitleCardRef.current = null;
      showEpisodeTitleCard(deferredName);
    }
  }, [lobbyStageActive, loaded, paused, selectedFilePath, showEpisodeTitleCard]);
  const roomBackdropContext = useMemo(
    () =>
      resolveRoomBackdropContext({
        activeStreamMedia: activeStream && streamRole === "idle" ? activeStream.mediaName : null,
        activeStreamHost: activeStream?.hostUsername ?? null,
        localReadyFileName:
          (prePlayLoungeActive || (roomEntryPrePlayEligible && !loaded && Boolean(selectedFileName))) &&
          selectedFileName
            ? selectedFileName
            : null,
        localReadyEpisodeBadge: activePlaylistItem?.episodeBadge ?? null,
        localReadyFolderName: folderName,
        localReadyFilePath: selectedFilePath,
        participants: roomParticipants,
        localUsername: resolveEffectiveUsername(syncStatus, username),
        hostUsername: roomControl.hostUsername,
        hideParticipants,
      }),
    [
      activeStream,
      streamRole,
      prePlayLoungeActive,
      roomEntryPrePlayEligible,
      loaded,
      selectedFileName,
      activePlaylistItem?.episodeBadge,
      folderName,
      selectedFilePath,
      roomParticipants,
      syncStatus,
      username,
      roomControl.hostUsername,
      hideParticipants,
    ],
  );
  const roomBackdropTargetMedia = activeStream?.mediaName ?? roomBackdropContext?.mediaName ?? null;
  const skipBackdropFetch =
    !roomBackdropTargetMedia ||
    streamDataMode === "saver" ||
    (streamRole === "host" && Boolean(activeStream) && !prePlayLoungeActive);

  useEffect(() => {
    if (skipBackdropFetch) {
      if (lobbyStagePresence.exiting) {
        return;
      }
      setStreamBackdropUrls([]);
      return;
    }
    const mediaName = roomBackdropTargetMedia;
    if (!mediaName) return;
    const shouldPreloadPixels = !usePlayerStore.getState().loaded && streamRole === "idle";
    const cached = getCachedStreamBackdrop(mediaName);
    const cachedUrls = cached ? [cached.url, ...cached.fallbackUrls] : [];
    setStreamBackdropUrls(cachedUrls);
    if (cached !== undefined) {
      if (shouldPreloadPixels && cachedUrls[0]) {
        preloadStreamBackdropImage(cachedUrls[0]);
      }
      return;
    }

    const controller = new AbortController();
    void fetchStreamBackdrop(mediaName, controller.signal).then((art) => {
      if (!controller.signal.aborted) {
        const nextUrls = art ? [art.url, ...art.fallbackUrls] : [];
        setStreamBackdropUrls(nextUrls);
        if (shouldPreloadPixels && nextUrls[0]) {
          preloadStreamBackdropImage(nextUrls[0]);
        }
      }
    });
    return () => {
      controller.abort();
    };
  }, [roomBackdropTargetMedia, skipBackdropFetch, lobbyStagePresence.exiting, streamRole]);

  useEffect(() => {
    if (showcaseCfg) return;
    if (!frozenFrame) return;
    if (
      loaded &&
      !playerError &&
      !videoSurfacePaused &&
      !surfaceHoldPending &&
      (!desktopRuntime || engineSurfaceVisible)
    ) {
      const timer = window.setTimeout(() => {
        usePlayerStore.getState().setFrozenFrame(null);
      }, 48);
      return () => window.clearTimeout(timer);
    }
  }, [
    frozenFrame,
    loaded,
    playerError,
    videoSurfacePaused,
    surfaceHoldPending,
    desktopRuntime,
    engineSurfaceVisible,
  ]);

  useLayoutEffect(() => {
    const rootEl = document.documentElement;
    rootEl.classList.toggle("ep-video-active", liveVideoGlassActive);
    return () => {
      rootEl.classList.remove("ep-video-active");
    };
  }, [liveVideoGlassActive]);

  const streamPanelAvailable =
    streamRole !== "idle" ||
    (syncStatus.state === "connected" && Boolean(selectedFilePath) && !activeStream);

  useEffect(() => {
    if (!hasFolderEpisodes && panelOpen && sideTab === "episodes") {
      setPanelOpen(false);
    }
    if (!streamPanelAvailable && panelOpen && sideTab === "stream") {
      setPanelOpen(false);
    }
  }, [hasFolderEpisodes, streamPanelAvailable, panelOpen, sideTab]);

  useLayoutEffect(() => {
    const reactionsAvailable = Boolean(roomCode) && reactionsEnabled;
    if (
      !panelOpen ||
      (sideTab === "episodes" && !hasFolderEpisodes) ||
      (sideTab === "reactions" && !reactionsAvailable) ||
      (sideTab === "stream" && !streamPanelAvailable)
    ) {
      setPopoverPos(null);
      return;
    }
    let rafId: number | null = null;
    const updatePosition = () => {
      setPopoverPos(computeCapsulePopoverLayout(sideTab));
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        setPopoverPos(computeCapsulePopoverLayout(sideTab));
      });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    const barEl = document.querySelector<HTMLElement>('[data-capsule-bar="true"]');
    const sidebarEl = document.querySelector<HTMLElement>('[data-sidebar-surface="true"]');
    const ro =
      (barEl || sidebarEl) && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(updatePosition)
        : null;
    if (barEl) ro?.observe(barEl);
    if (sidebarEl) ro?.observe(sidebarEl);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", updatePosition);
      ro?.disconnect();
    };
  }, [
    panelOpen,
    sideTab,
    hasFolderEpisodes,
    streamPanelAvailable,
    reactionsEnabled,
    playlistItems.length,
    loaded,
    roomCode,
    syncStatus.state,
    isFullscreen,
    fullWidthPlayBar,
    effectiveChatSidebarOpen,
    effectiveChatWidth,
    chatDocked,
    windowWidth,
  ]);

  const chatPeeksCount = useChatStore((s) => s.peeks.length);
  const hasActiveDmPeek = useFriendsStore((s) => Boolean(s.activeDmPeek));
  const hasIncomingInvite = useRecentWatchersStore((s) => s.incomingInvites.length > 0);
  const hasStreamRequestToast = useStreamStore(
    (s) => Boolean(s.streamRequestFrom) || s.streamRequestRequesters.length > 0,
  );

  useEffect(() => {
    if (!isDesktop()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    if (useAppStore.getState().globalShortcutsEnabled) {
      void safeInvoke("set_global_shortcuts_enabled", { enabled: true }).catch(() => undefined);
    }
    void listen<string>("app://global-shortcut", (event) => {
      if (disposed) return;
      const syncNow = useSyncStore.getState();
      const appNow = useAppStore.getState();
      const ctrlLockNow = getControllerLockState(
        syncNow.status.state === "connected",
        syncNow.participants,
        resolveEffectiveUsername(syncNow.status, appNow.username),
        syncNow.roomControl,
      );
      if (event.payload === "toggle-play") {
        if (prePlayLoungeActiveRef.current) {
          if (ctrlLockNow.lockedForLocalUser) {
            togglePlayback();
            return;
          }
          setPrePlayDismissed(true);
          if (usePlayerStore.getState().loaded) {
            togglePlayback({ showFeedback: true });
          } else {
            pendingPrePlayStartRef.current = true;
          }
          return;
        }
        togglePlayback();
      } else if (event.payload === "seek-back") {
        if (prePlayLoungeActiveRef.current && !ctrlLockNow.lockedForLocalUser) {
          setPrePlayDismissed(true);
        }
        seekPlaybackRelative(-10);
      } else if (event.payload === "seek-forward") {
        if (prePlayLoungeActiveRef.current && !ctrlLockNow.lockedForLocalUser) {
          setPrePlayDismissed(true);
        }
        seekPlaybackRelative(10);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
      void safeInvoke("set_global_shortcuts_enabled", { enabled: false }).catch(() => undefined);
    };
  }, []);

  const chatImageMode = useAppStore((s) => s.chatImageMode);
  const chatImageRetention = useAppStore((s) => s.chatImageRetention);

  useEffect(() => {
    if (!isDesktop()) return;
    void syncSetChatImageMode(chatImageMode).catch(() => undefined);
  }, [chatImageMode, syncStatus.state]);

  useEffect(() => {
    useChatStore.getState().pruneExpiredImages(chatImageRetention);
    if (chatImageRetention !== "30m") return;
    const timer = window.setInterval(() => {
      useChatStore.getState().pruneExpiredImages("30m");
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [chatImageRetention]);

  const prevRatingPeerCountRef = useRef(participants.length);
  useEffect(() => {
    const prev = prevRatingPeerCountRef.current;
    prevRatingPeerCountRef.current = participants.length;
    if (participants.length <= prev || syncStatus.state !== "connected" || !loaded) return;
    const { fileName: effFileName, durationSecs: effDurationSecs } =
      resolveEffectiveRatingMedia({
        streamRole,
        activeStream,
        selectedFileName,
        durationSecs,
        participants,
      });
    const key = buildRatingKey(effFileName, effDurationSecs);
    if (!key) return;
    const rState = useRatingStore.getState();
    const myScore = rState.myScoreByKey[key];
    const myHeart = Boolean(rState.myHeartByKey[key]);
    if (myScore != null || myHeart) {
      void syncSendRatingVote(
        key,
        myScore ?? 0,
        useAppStore.getState().avatarId,
        myHeart,
      ).catch(() => undefined);
    }
  }, [
    activeStream?.durationSecs,
    activeStream?.mediaName,
    durationSecs,
    loaded,
    participants.length,
    selectedFileName,
    streamRole,
    syncStatus.state,
  ]);

  const wasAllReadyRef = useRef<boolean>(false);
  const allReadyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const allReady = participants.length > 1 && participants.every((p) => p.isReady);
    const prevAllReady = wasAllReadyRef.current;
    wasAllReadyRef.current = allReady;
    if (
      !startWhenAllReady ||
      syncStatus.state !== "connected" ||
      !loaded ||
      !paused ||
      !allReady
    ) {
      if (allReadyTimerRef.current !== null) {
        window.clearTimeout(allReadyTimerRef.current);
        allReadyTimerRef.current = null;
      }
      return;
    }
    if (prevAllReady) {
      return;
    }
    const effUser = resolveEffectiveUsername(syncStatus, username);
    const lock = getControllerLockState(true, participants, effUser, roomControl);
    if (lock.lockedForLocalUser) {
      return;
    }
    if (allReadyTimerRef.current !== null) {
      window.clearTimeout(allReadyTimerRef.current);
    }
    allReadyTimerRef.current = window.setTimeout(() => {
      allReadyTimerRef.current = null;
      const sNow = useSyncStore.getState();
      const pNow = usePlayerStore.getState();
      const stillAllReady =
        sNow.participants.length > 1 && sNow.participants.every((p) => p.isReady);
      if (stillAllReady && pNow.loaded && pNow.paused) {
        togglePlayback();
      }
    }, 2000);
  }, [startWhenAllReady, syncStatus, participants, loaded, paused, username, roomControl]);

  useEffect(() => {
    return () => {
      if (allReadyTimerRef.current !== null) {
        window.clearTimeout(allReadyTimerRef.current);
        allReadyTimerRef.current = null;
      }
    };
  }, []);

  const fileMismatch = usePartyFileMismatch();

  const handleOpenLocalMatch = useCallback(
    async (candidate: LocalMatchCandidate, options?: { autoOpened?: boolean }): Promise<boolean> => {
      try {
        if (!options?.autoOpened) {
          const existsList = await checkLocalFilesExist([candidate.path]);
          if (isDesktop() && !existsList[0]) {
            fileMismatch.refreshLocalMatches();
            pushNote(
              "warn",
              getLocale() === "ar"
                ? "تم نقل أو حذف هذا الملف — جارٍ تحديث النتائج المحلية."
                : "That file was moved or deleted — refreshing local matches.",
            );
            return false;
          }
        }
        await loadMediaInputs([candidate.path], { autoOpened: options?.autoOpened });
        return true;
      } catch (err) {
        pushNote(
          "error",
          formatUserError(
            err,
            getLocale() === "ar" ? "تعذّر فتح الفيديو المطابق." : "Could not open matched video.",
          ),
        );
        return false;
      }
    },
    [fileMismatch, loadMediaInputs, pushNote],
  );

  const autoOpenDecision = useMemo(() => {
    const syncConnectedForAuto = syncStatus.state === "connected";
    const effUserForAuto = resolveEffectiveUsername(syncStatus, username);
    if (syncConnectedForAuto) {
      peerFileObservationsRef.current = updatePeerFileObservations(
        peerFileObservationsRef.current,
        participants,
        effUserForAuto,
        Date.now(),
      );
      if (closedFileKeysRef.current.size > 0 && participants.length > 0) {
        const effBase = effUserForAuto.trim().toLowerCase();
        const activeRemoteKeys = new Set<string>();
        for (const p of participants) {
          if (p.username.trim().toLowerCase() === effBase) continue;
          const raw = p.fileName?.trim();
          if (raw) {
            activeRemoteKeys.add(getFileDisplayName(raw).toLowerCase());
          }
        }
        for (const closedKey of Array.from(closedFileKeysRef.current)) {
          if (!activeRemoteKeys.has(closedKey)) {
            closedFileKeysRef.current.delete(closedKey);
          }
        }
      }
    }
    const lockForAuto = getControllerLockState(
      syncConnectedForAuto,
      participants,
      effUserForAuto,
      roomControl,
    );
    const recentSwitches = recentLocalSwitchesRef.current;
    const lastSwitchAt =
      recentSwitches.length > 0
        ? recentSwitches[recentSwitches.length - 1].atMs
        : null;
    const latestManualAt = Math.max(
      lastManualMediaOpenAtRef.current ?? 0,
      lastSwitchAt ?? 0,
    );
    const lastLocalManualOpenAtMs = latestManualAt > 0 ? latestManualAt : null;

    return resolveAutoOpenPartyMedia({
      mode: partyAutoOpenMedia,
      syncConnected: syncConnectedForAuto,
      loadInFlight: loadingMedia || loadInFlightRef.current,
      mismatch: fileMismatch.mismatch,
      localMatches: fileMismatch.localMatches,
      searchingLocalMatches: fileMismatch.searchingLocalMatches,
      participants,
      localUsername: effUserForAuto,
      hostControlActive: lockForAuto.hostControlActive,
      localIsController: lockForAuto.localIsController,
      controllers: lockForAuto.controllers,
      peerFileObservations: peerFileObservationsRef.current,
      handledAutoOpenKeys: handledAutoOpenKeysRef.current,
      lastLocalManualOpenAtMs,
      lastLocalCloseAtMs: lastLocalCloseAtRef.current,
      closedFileKeys: closedFileKeysRef.current,
      streamRole,
    });
  }, [
    fileMismatch.localMatches,
    fileMismatch.mismatch,
    fileMismatch.searchingLocalMatches,
    loadingMedia,
    participants,
    partyAutoOpenMedia,
    roomControl,
    streamRole,
    syncStatus,
    username,
  ]);

  useEffect(() => {
    if (syncStatus.state !== "connected") {
      if (syncStatus.state === "disconnected") {
        peerFileObservationsRef.current.clear();
        closedFileKeysRef.current.clear();
      }
      return;
    }
    if (autoOpenDecision.action === "openPlaylist") {
      const targetPathLower = playlistItems[autoOpenDecision.index]?.path?.toLowerCase() ?? "";
      const nowMs = Date.now();
      const recentlyVisitedTarget =
        Boolean(targetPathLower) &&
        recentLocalSwitchesRef.current.some(
          (sw) => nowMs - sw.atMs < 15_000 && sw.path.toLowerCase() === targetPathLower,
        );
      if (recentlyVisitedTarget) {
        return;
      }
      handledAutoOpenKeysRef.current.add(autoOpenDecision.autoOpenKey);
      void switchToPartyEpisode(autoOpenDecision.index, "follow");
    } else if (autoOpenDecision.action === "openLocalMatch") {
      const { autoOpenKey } = autoOpenDecision;
      handledAutoOpenKeysRef.current.add(autoOpenKey);
      void handleOpenLocalMatch(autoOpenDecision.candidate, { autoOpened: true }).then((opened) => {
        if (!opened) {
          handledAutoOpenKeysRef.current.delete(autoOpenKey);
        }
      });
    }
  }, [autoOpenDecision, handleOpenLocalMatch, pushNote, switchToPartyEpisode, syncStatus.state]);

  useEffect(() => {
    if (miniMode) {
      setPanelOpen(false);
      setChatOpen(false);
      setChromeIdle(true);
    }
  }, [miniMode]);

  // Discord Rich Presence (silent when Discord is closed or disabled)
  useEffect(() => {
    if (!isDesktop()) return;
    let cancelled = false;
    void import("../lib/discordRpc").then(
      ({ buildDiscordPresencePayload, scheduleDiscordRpcUpdate, discordRpcClear }) => {
        if (cancelled) return;
        const appNow = useAppStore.getState();
        const pNow = usePlayerStore.getState();
        const sNow = useSyncStore.getState();
        const stNow = useStreamStore.getState();
        const rpcMedia = resolveEffectiveRatingMedia({
          streamRole: stNow.role,
          activeStream: stNow.activeStream,
          selectedFileName: appNow.selectedFileName,
          durationSecs: pNow.durationSecs,
          participants: sNow.participants,
        });
        const privacyNow = useFriendsStore.getState().presencePrivacy;
        if (!appNow.discordRpcEnabled || privacyNow === "invisible") {
          void discordRpcClear();
          return;
        }
        const effectiveDiscordPrivacy =
          privacyNow === "private" ? "private" : appNow.discordRpcPrivacy;
        const effectiveAllowJoin =
          privacyNow === "private" ? false : appNow.discordRpcAllowJoin;
        const payload = buildDiscordPresencePayload({
          enabled: appNow.discordRpcEnabled,
          privacy: effectiveDiscordPrivacy,
          allowJoin: effectiveAllowJoin,
          roomCode: appNow.roomCode,
          hasPassword: Boolean(appNow.serverPassword),
          roomLocked: Boolean(sNow.roomControl.locked),
          participantCount: Math.max(1, sNow.participants.length),
          fileName: appNow.hashFilenames ? null : rpcMedia.fileName,
          loaded: pNow.loaded,
          paused: pNow.paused,
          positionSecs: pNow.positionSecs,
          durationSecs: rpcMedia.durationSecs > 0 ? rpcMedia.durationSecs : pNow.durationSecs,
        });
        scheduleDiscordRpcUpdate(payload, appNow.serverEndpoint);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [
    discordRpcEnabled,
    discordRpcPrivacy,
    discordRpcAllowJoin,
    presencePrivacy,
    roomCode,
    serverPassword,
    selectedFileName,
    streamRole,
    activeStream?.mediaName,
    activeStream?.durationSecs,
    hashFilenames,
    loaded,
    paused,
    discordPosBucket,
    participants.length,
    roomControl.locked,
  ]);

  useEffect(() => {
    if (!isDesktop()) return;
    return () => {
      void import("../lib/discordRpc").then((m) => m.discordRpcClear());
    };
  }, []);

  // Auto Mini-Mode on app blur/focus (optional, off by default)
  useEffect(() => {
    if (!isDesktop()) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let enteredAutoMini = false;
    let unlisten: (() => void) | null = null;
    void listen<{ focused: boolean }>("window://focus", (e) => {
      if (timer) clearTimeout(timer);
      const focused = Boolean(e.payload?.focused);
      timer = setTimeout(() => {
        const appNow = useAppStore.getState();
        const pNow = usePlayerStore.getState();
        if (!appNow.autoMiniModeOnBlur) return;
        if (
          !focused &&
          pNow.loaded &&
          !pNow.paused &&
          !appNow.miniMode &&
          !pNow.isFullscreen &&
          !appNow.settingsOpen &&
          !appNow.shortcutsOpen &&
          !appNow.myRatingsOpen &&
          !dialogOpenRef.current &&
          !loadInFlightRef.current
        ) {
          enteredAutoMini = true;
          window.dispatchEvent(new CustomEvent("epilod:set-mini-mode", { detail: { enabled: true } }));
        } else if (focused && enteredAutoMini && appNow.miniMode) {
          enteredAutoMini = false;
          window.dispatchEvent(new CustomEvent("epilod:set-mini-mode", { detail: { enabled: false } }));
        }
      }, 260);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (timer) clearTimeout(timer);
      unlisten?.();
    };
  }, []);

  // System Tray menu actions + Windows Media Keys (Play/Pause, Next/Previous, Mute Mic)
  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    const unlisteners: Array<() => void> = [];
    const handlePlayPauseAction = () => {
      if (!usePlayerStore.getState().loaded) return;
      togglePlayback({ showFeedback: true });
    };
    void Promise.all([
      listen<{ action: string }>("app://tray-action", (e) => {
        if (!active) return;
        const action = e.payload?.action;
        if (action === "play-pause") {
          handlePlayPauseAction();
        } else if (action === "toggle-mic") {
          const vNow = useVoiceStore.getState();
          if (vNow.joined) {
            void toggleVoiceMute();
          }
        }
      }),
      listen<{ action: string }>("app://media-key", (e) => {
        if (!active) return;
        const action = e.payload?.action;
        if (action === "play-pause") {
          handlePlayPauseAction();
        } else if (action === "next") {
          handleNextEpisode();
        } else if (action === "previous") {
          handlePrevEpisode();
        }
      }),
    ]).then((fns) => {
      if (!active) {
        for (const fn of fns) fn();
        return;
      }
      unlisteners.push(...fns);
    });
    return () => {
      active = false;
      for (const fn of unlisteners) fn();
    };
  }, [pushNote, handleNextEpisode, handlePrevEpisode]);

  useEffect(() => {
    return () => {
      saveCurrentResumePosition();
    };
  }, [saveCurrentResumePosition]);

  const syncConnectedState = syncStatus.state === "connected";

  useEffect(() => {
    if (!loaded || durationSecs <= 0 || !selectedFileName) return;
    if (!syncConnectedState || !roomCode) return;
    const appNow = useAppStore.getState();
    const roomId = buildRecentRoomId(roomCode, appNow.serverEndpoint, literalRoom);
    if (selectedFilePath) {
      useRecentRoomsStore.getState().setLastFilePath(roomId, selectedFilePath);
    }
    const plNow = usePlaylistStore.getState();
    const effectiveFolderName =
      plNow.folderName ||
      (plNow.items[0]?.path ? resolveFolderSeriesTitle(null, plNow.items[0].path) : null);
    if (!effectiveFolderName || !isLikelySeriesPlaylist(plNow.items, effectiveFolderName)) {
      useRecentRoomsStore.getState().setSeriesKey(roomId, "");
      return;
    }
    if (!appNow.trackWatchedEpisodes) return;
    const folderPath = extractParentFolderPath(plNow.items[0].path);
    if (!folderPath) return;
    const epItem = plNow.items[plNow.currentIndex] ?? selectedFileName;
    const seriesKey = useSeriesProgressStore.getState().upsertSeries({
      folderPath,
      folderName: effectiveFolderName,
      lastEpisodeKey: buildEpisodeKey(epItem),
      totalEpisodes: plNow.items.length,
    });
    if (seriesKey) {
      useRecentRoomsStore.getState().setSeriesKey(roomId, seriesKey);
    }
  }, [loaded, durationSecs, selectedFileName, selectedFilePath, syncConnectedState, roomCode, literalRoom]);

  useEffect(() => {
    if (!loaded || durationSecs <= 0 || !selectedFileName) return;
    const appNow = useAppStore.getState();

    // Upsert local series progress even when watching solo
    if (appNow.trackWatchedEpisodes) {
      const plNow = usePlaylistStore.getState();
      const effectiveFolderName =
        plNow.folderName ||
        (plNow.items[0]?.path ? resolveFolderSeriesTitle(null, plNow.items[0].path) : null);
      if (effectiveFolderName && isLikelySeriesPlaylist(plNow.items, effectiveFolderName)) {
        const folderPath = extractParentFolderPath(plNow.items[0].path);
        if (folderPath) {
          const epItem = plNow.items[plNow.currentIndex] ?? selectedFileName;
          useSeriesProgressStore.getState().upsertSeries({
            folderPath,
            folderName: effectiveFolderName,
            lastEpisodeKey: buildEpisodeKey(epItem),
            totalEpisodes: plNow.items.length,
          });
        }
      }
    }

    const fileKey = buildMediaFileKey(selectedFileName, durationSecs);
    const savedSub = getPerFileSubtitlePref(fileKey);
    if (fileKey && subPrefAppliedKeyRef.current !== fileKey && tracks.some((t) => t.type === "sub")) {
      subPrefAppliedKeyRef.current = fileKey;
      if (savedSub && Math.abs(savedSub.delaySecs) >= 0.05) {
        useSubtitleStore.getState().setDelaySecs(savedSub.delaySecs);
        safeMpvCall(mpvSetSubDelay(savedSub.delaySecs), "restoreSubDelay");
        const sign = savedSub.delaySecs >= 0 ? "+" : "";
        useNotificationStore.getState().push(
          "info",
          getLocale() === "ar"
            ? `تمت استعادة توقيت الترجمة (\u2066${sign}${savedSub.delaySecs.toFixed(1)}s\u2069)`
            : `Subtitle delay restored (${sign}${savedSub.delaySecs.toFixed(1)}s)`,
          4500,
          `sub-delay:${fileKey}`,
        );
      }
      if (savedSub?.secondaryTrackLang) {
        const wantLang = savedSub.secondaryTrackLang.trim().toLowerCase();
        const matchTrack = tracks.find(
          (t) =>
            t.type === "sub" &&
            !t.selected &&
            (t.lang ?? "").trim().toLowerCase() === wantLang,
        );
        if (matchTrack) {
          useSubtitleStore.getState().setSecondarySubId(matchTrack.id);
          safeMpvCall(mpvSetSecondarySubTrack(matchTrack.id, 10), "restoreSecondarySub");
        }
      }
    }

    if (
      fileKey &&
      seriesTrackAppliedKeyRef.current !== fileKey &&
      tracks.some((t) => t.type === "audio" || t.type === "sub")
    ) {
      seriesTrackAppliedKeyRef.current = fileKey;
      const seriesKey = deriveSeriesKeyForFile(appNow.selectedFilePath);
      const seriesPref = getSeriesTrackPref(seriesKey);
      if (seriesPref) {
        const detectedNow = usePlayerStore.getState().detectedSubLangs;
        let nextTracks = tracks;
        let tracksUpdated = false;

        if (seriesPref.audioLang) {
          const wantAudio = normalizeSubtitleLang(seriesPref.audioLang);
          const currentAudio = nextTracks.find((t) => t.type === "audio" && t.selected);
          const currentAudioLang = normalizeSubtitleLang(currentAudio?.lang);
          if (wantAudio && currentAudioLang !== wantAudio) {
            const audioMatch = pickMatchingAudioTrack(nextTracks, wantAudio);
            if (audioMatch) {
              nextTracks = nextTracks.map((t) =>
                t.type === "audio" ? { ...t, selected: t.id === audioMatch.id } : t,
              );
              tracksUpdated = true;
              safeMpvCall(mpvSetAudioTrack(audioMatch.id), "restoreSeriesAudioTrack");
            }
          }
        }

        const hasSelectedExternalSub = nextTracks.some(
          (t) => t.type === "sub" && t.selected && t.external,
        );
        let activePrimarySubId =
          nextTracks.find((t) => t.type === "sub" && t.selected)?.id ?? null;

        if (!savedSub?.subtitleFile && !hasSelectedExternalSub) {
          if (seriesPref.subLang === "off") {
            if (activePrimarySubId !== null) {
              activePrimarySubId = null;
              nextTracks = nextTracks.map((t) =>
                t.type === "sub" ? { ...t, selected: false } : t,
              );
              tracksUpdated = true;
              safeMpvCall(mpvSetSubTrack(null), "restoreSeriesSubOff");
              useSubtitleStore.getState().setVisible(false);
            }
          } else if (seriesPref.subLang) {
            const wantSub = normalizeSubtitleLang(seriesPref.subLang);
            const currentSub = nextTracks.find((t) => t.type === "sub" && t.selected);
            const currentSubLang = currentSub
              ? normalizeSubtitleLang(currentSub.lang) ??
                normalizeSubtitleLang(detectedNow[currentSub.id])
              : null;
            if (wantSub && currentSubLang !== wantSub) {
              const subMatch = pickMatchingSubTrack(nextTracks, wantSub, detectedNow);
              if (subMatch) {
                activePrimarySubId = subMatch.id;
                nextTracks = nextTracks.map((t) =>
                  t.type === "sub" ? { ...t, selected: t.id === subMatch.id } : t,
                );
                tracksUpdated = true;
                safeMpvCall(mpvSetSubTrack(subMatch.id), "restoreSeriesSubTrack");
                useSubtitleStore.getState().setVisible(true);
              }
            }
          }
        }

        if (!savedSub?.secondaryTrackLang && seriesPref.secondarySubLang) {
          const secMatch = pickMatchingSubTrack(
            nextTracks,
            seriesPref.secondarySubLang,
            detectedNow,
            activePrimarySubId,
          );
          if (secMatch) {
            useSubtitleStore.getState().setSecondarySubId(secMatch.id);
            safeMpvCall(mpvSetSecondarySubTrack(secMatch.id, 10), "restoreSeriesSecondarySub");
          }
        }

        if (tracksUpdated) {
          usePlayerStore.getState().setTracks(nextTracks);
        }
      }
    }
    if (!appNow.rememberPlaybackPosition) return;
    if (!fileKey || resumeAppliedKeyRef.current === fileKey) return;

    const saved = useResumeStore.getState().getPosition(fileKey);
    if (!saved || saved.positionSecs < RESUME_MIN_SECS || saved.positionSecs > durationSecs * RESUME_COMPLETE_RATIO) {
      resumeAppliedKeyRef.current = fileKey;
      return;
    }

    const clock = formatResumeClock(saved.positionSecs);
    if (!appNow.roomCode) {
      resumeAppliedKeyRef.current = fileKey;
      seekPlaybackTo(saved.positionSecs);
      useNotificationStore.getState().push(
        "info",
        getLocale() === "ar" ? `تم الاستكمال من ${clock}` : `Resumed from ${clock}`,
        7000,
        `resume:${fileKey}`,
        {
          label: getLocale() === "ar" ? "البدء من الأول" : "Start over",
          onClick: () => seekPlaybackTo(0),
        },
      );
    } else {
      const syncNow = useSyncStore.getState();
      if (syncNow.status.state === "connecting") {
        return;
      }
      resumeAppliedKeyRef.current = fileKey;
      const syncConnNow = syncNow.status.state === "connected";
      const effUserRaw = resolveEffectiveUsername(syncNow.status, appNow.username);
      const effUser = effUserRaw.trim().toLowerCase();
      const otherPeerLoaded = syncNow.participants.some(
        (p) => p.username.trim().toLowerCase() !== effUser && Boolean(p.fileName?.trim()),
      );
      const lockNow = getControllerLockState(
        syncConnNow,
        syncNow.participants,
        effUserRaw,
        syncNow.roomControl,
      );
      if (!otherPeerLoaded && !lockNow.lockedForLocalUser) {
        seekPlaybackTo(saved.positionSecs);
        if (syncConnNow && !usePlayerStore.getState().paused) {
          void syncUserPlay(saved.positionSecs);
        }
        useNotificationStore.getState().push(
          "info",
          getLocale() === "ar" ? `تم الاستكمال من ${clock}` : `Resumed from ${clock}`,
          7000,
          `resume:${fileKey}`,
          {
            label: getLocale() === "ar" ? "البدء من الأول" : "Start over",
            onClick: () => seekPlaybackTo(0),
          },
        );
      }
    }
  }, [loaded, durationSecs, selectedFileName, tracks, syncStatus.state]);
  const visibleFileMismatch =
    !panelOpen &&
    !alignMode &&
    !settingsOpen &&
    !shortcutsOpen &&
    !fileMismatch.dismissed &&
    !autoOpenDecision.suppressBanner &&
    streamRole !== "viewer" &&
    streamRole !== "host" &&
    !(Boolean(activeStream) && streamRole === "idle" && !selectedFilePath)
      ? fileMismatch.mismatch
      : null;

  const activePopover =
    panelOpen &&
    popoverPos &&
    (sideTab === "room" ||
      sideTab === "playback" ||
      sideTab === "subtitles" ||
      (sideTab === "stream" && streamPanelAvailable) ||
      (sideTab === "reactions" && Boolean(roomCode) && reactionsEnabled) ||
      (sideTab === "episodes" && hasFolderEpisodes))
      ? { tab: sideTab, pos: popoverPos }
      : null;

  const popover = usePresencePayload(activePopover, 200);
  const seekCuePresence = usePresencePayload(seekCue, 240);
  const micCuePresence = usePresencePayload(micCue, 220);
  const syncConnectedNow = syncStatus.state === "connected";
  const effectiveUserNow = resolveEffectiveUsername(syncStatus, username);
  const ctrlLockNow = getControllerLockState(
    syncConnectedNow,
    participants,
    effectiveUserNow,
    roomControl,
  );
  const introLockedNow = ctrlLockNow.lockedForLocalUser && !(syncConnectedNow && alignMode);
  const effectiveIntroSegments = useMemo(
    () => getEffectiveIntroSegments(introSegments, manualIntro),
    [introSegments, manualIntro],
  );
  const activeFloatingIntroKey = usePlayerStore((s) => {
    if (!loaded || !skipIntroEnabled || popover.mounted) return "";
    const canVote = introLockedNow && Boolean(roomCode) && syncConnectedNow;
    if (introLockedNow && !canVote) return "";
    const seg = findActiveIntroAt(Math.floor(s.positionSecs * 2) / 2, effectiveIntroSegments);
    if (!seg) return "";
    const segKey = buildIntroSegmentKey(introVideoKey, seg);
    return introDismissedKeys.includes(segKey) ? "" : segKey;
  });
  const activeFloatingIntro = activeFloatingIntroKey !== "";
  const ratingBarActive = useRatingStore(
    (s) => (outroRatingEnabled || s.manualOpen) && s.open && Boolean(s.activeKey),
  );
  const hasNextEpisodeOrQueue =
    (playlistItems.length > 1 &&
      playlistIndex >= 0 &&
      playlistIndex + 1 < playlistItems.length) ||
    playlistQueueCount > 0;
  const activeOutroWindow = usePlayerStore((s) => {
    if (!loaded || !outroNextEnabled || !hasNextEpisodeOrQueue || introLockedNow || popover.mounted) {
      return false;
    }
    if (s.endedAtEof) return true;
    if (detectedOutro && s.positionSecs >= Math.max(0, detectedOutro.startSecs - 2)) {
      return true;
    }
    return s.durationSecs >= 90 && s.durationSecs - s.positionSecs <= 42;
  });
  const effectiveEdgeTabMode =
    chatEdgeTabMode === "off" && chatTriggerPlacement === "edge"
      ? "hover"
      : chatEdgeTabMode;
  useEffect(() => {
    if (!roomCode || effectiveEdgeTabMode !== "hover" || chatResizing) {
      setEdgeTabHovered(false);
    }
  }, [roomCode, effectiveEdgeTabMode, chatResizing]);
  const edgeRailHiddenDuringFloatingExit =
    !chatSidebarOpen && chatSidebarPresence.mounted && !chatDocked;
  const edgeRailVisible =
    Boolean(roomCode) &&
    !chatResizing &&
    !edgeRailHiddenDuringFloatingExit &&
    effectiveEdgeTabMode !== "off" &&
    (effectiveEdgeTabMode === "pinned" ||
      edgeTabHovered ||
      (chatTriggerPlacement === "edge" &&
        (showFloatingCapsule || (!chatSidebarOpen && (unreadChatCount > 0 || voiceJoined)))));
  const edgeRailPinned =
    Boolean(roomCode) &&
    !chatResizing &&
    !edgeRailHiddenDuringFloatingExit &&
    effectiveEdgeTabMode !== "off" &&
    (effectiveEdgeTabMode === "pinned" ||
      (effectiveEdgeTabMode === "hover" && edgeTabHovered) ||
      (chatTriggerPlacement === "edge" && !chatSidebarOpen && unreadChatCount > 0));
  const backdropPresence = useAnimatedPresence(
    Boolean(
      showFloatingCapsule ||
        showWindowBar ||
        popover.mounted ||
        contextMenu ||
        visibleFileMismatch ||
        alignMode ||
        notificationCount > 0 ||
        Boolean(feedback) ||
        seekCuePresence.mounted ||
        micCuePresence.mounted ||
        ratingBarActive ||
        activeOutroWindow ||
        edgeRailPinned ||
        presencePopups.length > 0 ||
        (!miniMode && !lobbyStageActive && Boolean(episodeTitleCard)) ||
        Boolean(activeFloatingIntro) ||
        Boolean(partyBrb?.active) ||
        brbCountdownPresence.mounted ||
        mutedSpeechHintPresence.mounted ||
        hasActiveDmPeek ||
        hasIncomingInvite ||
        hasStreamRequestToast ||
        (Boolean(activePollForArchive) && !chatSidebarOpen && !panelOpen && !miniMode) ||
        (Boolean(roomCode) && voiceEnabled && voiceJoined && !effectiveChatSidebarOpen && (isFullscreen || chromeIdle)) ||
        (chatPeeksCount > 0 && !popover.mounted),
    ),
    320,
  );

  const handleToggleCapsuleTab = (tab: SideTab) => {
    wakeChrome();
    if (panelOpen && sideTab === tab) {
      setPanelOpen(false);
    } else {
      setSideTab(tab);
      setPanelOpen(true);
      // CC button: open the menu AND make sure subtitles are on.
      if (tab === "subtitles") ensureSubtitlesOn();
    }
  };

  const confirmLeaveIfHostingStream = useCallback(async (): Promise<boolean> => {
    if (useStreamStore.getState().role !== "host") return true;
    const ar = getLocale() === "ar";
    return requestConfirm({
      title: ar ? "إيقاف البث ومغادرة الغرفة؟" : "Stop stream and leave?",
      message: ar
        ? "أنت تبث الآن للغرفة. المغادرة ستوقف البث المباشر للجميع."
        : "You are currently streaming to the room. Leaving will stop the live stream for everyone.",
      confirmLabel: ar ? "إيقاف البث والمغادرة" : "Stop Stream & Leave",
      cancelLabel: ar ? "البقاء" : "Stay",
      tone: "danger",
    });
  }, []);

  const performLeaveRoom = () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    saveCurrentResumePosition();
    eofHandledLoadGenRef.current = -1;
    justAdvancedFromPathRef.current = null;
    recentLocalSwitchesRef.current = [];
    recentFollowTimestampsRef.current = [];
    lastManualMediaOpenAtRef.current = null;
    lastLocalCloseAtRef.current = null;
    hadLoadedFileInRoomRef.current = false;
    autoLoadedPathRef.current = null;
    soundTrackerRef.current.reset();
    pendingPairedSubRef.current = null;
    lastPeerFileRef.current = null;
    announcedFileKeyRef.current = null;
    autoReadyMarkedRef.current = false;
    if (usePlayerStore.getState().isFullscreen) {
      void windowSetFullscreen(false).catch(() => undefined);
    }
    usePlaylistStore.getState().clearPlaylist();
    usePlaylistStore.getState().clearQueue();
    clearAvatarHopSpots();
    const activeStreamState = useStreamStore.getState();
    const activeStreamRole = activeStreamState.role;
    if (!netUsageReportedRef.current) {
      netUsageReportedRef.current = true;
      const netRole = activeStreamRole === "host"
        ? "host"
        : activeStreamRole === "viewer"
          ? "viewer"
          : "voice_only";
      const roomPeers = Math.max(1, useSyncStore.getState().participants.length);
      void reportSessionNetworkUsage(
        {
          role: netRole,
          roomPeers,
          streamMode: activeStreamState.activeStream?.mode || activeStreamState.dataMode || "",
        },
        false,
      );
    }
    if (activeStreamRole === "host") {
      void streamHostStop().catch(() => undefined);
    } else if (activeStreamRole === "viewer") {
      void streamViewerLeave().catch(() => undefined);
    }
    useStreamStore.getState().reset();
    leaveRoom();
  };

  const handleLeaveRoom = () => {
    if (leavingRef.current) return;
    if (useStreamStore.getState().role === "host") {
      void confirmLeaveIfHostingStream().then((ok) => {
        if (ok) performLeaveRoom();
      });
      return;
    }
    performLeaveRoom();
  };

  const performLeavePartyFromLounge = useCallback(() => {
    clearAvatarHopSpots();
    const activeStreamState = useStreamStore.getState();
    const activeStreamRole = activeStreamState.role;
    if (!netUsageReportedRef.current) {
      netUsageReportedRef.current = true;
      const netRole = activeStreamRole === "host"
        ? "host"
        : activeStreamRole === "viewer"
          ? "viewer"
          : "voice_only";
      const roomPeers = Math.max(1, useSyncStore.getState().participants.length);
      void reportSessionNetworkUsage(
        {
          role: netRole,
          roomPeers,
          streamMode: activeStreamState.activeStream?.mode || activeStreamState.dataMode || "",
        },
        false,
      );
    }
    if (activeStreamRole === "host") {
      void streamHostStop().catch(() => undefined);
    } else if (activeStreamRole === "viewer") {
      void streamViewerLeave().catch(() => undefined);
    }
    useStreamStore.getState().reset();
    useAppStore.getState().leaveParty();
    pushNote("info", getLocale() === "ar" ? "المتابعة بشكل فردي" : "Continuing solo");
  }, [pushNote]);

  const handleLeavePartyFromLounge = useCallback(() => {
    if (useStreamStore.getState().role === "host") {
      void confirmLeaveIfHostingStream().then((ok) => {
        if (ok) performLeavePartyFromLounge();
      });
      return;
    }
    performLeavePartyFromLounge();
  }, [confirmLeaveIfHostingStream, performLeavePartyFromLounge]);

  const hasPrevEpisodeNow = playlistItems.length > 1 && playlistIndex > 0;
  const hasNextEpisodeNow =
    playlistItems.length > 1 && playlistIndex >= 0 && playlistIndex < playlistItems.length - 1;

  const activeContextIntro =
    contextMenu && loaded && skipIntroEnabled
      ? findSkippableIntroAt(
          usePlayerStore.getState().positionSecs,
          effectiveIntroSegments,
        )
      : null;

  const audioTrackOptions = buildAudioTrackOptions(tracks);
  const selectedAudioTrack = tracks.find((t) => t.type === "audio" && t.selected) ?? null;
  const currentAudioVal = selectedAudioTrack ? String(selectedAudioTrack.id) : "none";
  const audioBadge = !loaded
    ? undefined
    : muted
      ? isAr
        ? "مكتوم"
        : "Muted"
      : selectedAudioTrack?.lang?.trim().toUpperCase() ||
        selectedAudioTrack?.title?.trim() ||
        (selectedAudioTrack ? (isAr ? `مسار ${selectedAudioTrack.id}` : `Track ${selectedAudioTrack.id}`) : isAr ? "إيقاف" : "Off");

  const subTrackOptions = buildSubTrackOptions(tracks);
  const selectedSubTrack = tracks.find((t) => t.type === "sub" && t.selected) ?? null;
  const currentSubVal = selectedSubTrack ? String(selectedSubTrack.id) : "none";
  const subBadge = !loaded ? undefined : subVisible && selectedSubTrack ? (isAr ? "تشغيل" : "On") : isAr ? "إيقاف" : "Off";

  const quickEpisodeWindowStart =
    playlistItems.length > 12
      ? Math.max(0, Math.min(playlistItems.length - 12, playlistIndex - 4))
      : 0;
  const quickEpisodesSlice = playlistItems.slice(
    quickEpisodeWindowStart,
    quickEpisodeWindowStart + 12,
  );

  const speedLabel = Math.abs(speed - 1.0) < 0.01 ? "1×" : `${speed}×`;
  const playbackSubmenuEntries: ContextMenuEntry[] = [
    {
      type: "label",
      id: "sub-lbl-speed",
      text: isAr ? "معدل السرعة" : "Speed Rate",
    },
    ...([0.75, 1.0, 1.25, 1.5, 2.0] as const).map((preset) => {
      const active = Math.abs((syncConnectedNow ? partySpeed : speed) - preset) < 0.01;
      const disabled = !loaded || (syncConnectedNow && ctrlLockNow.lockedForLocalUser);
      return {
        id: `ctx-speed-${preset}`,
        label: preset === 1 ? (isAr ? "1.0× (عادي)" : "1.0× (Normal)") : `${preset}×`,
        icon: <MenuSpeedIcon size={14} />,
        checked: loaded && active,
        disabled,
        onSelect: () => {
          setSharedOrSoloPlaybackSpeed(preset, { source: "contextMenu:mpvSetSpeed" });
        },
      } satisfies ContextMenuEntry;
    }),
    { type: "divider", id: "sub-div-loop" },
    {
      id: "ctx-loop-toggle",
      label: isAr ? "تكرار الفيديو الحالي" : "Loop Current Video",
      icon: <AppRepeatIcon size={14} />,
      checked: loaded && looping,
      disabled: !loaded,
      onSelect: toggleLoopPlayback,
    },
  ];

  const audioSubmenuEntries: ContextMenuEntry[] = [
    {
      id: "mute-toggle",
      label: isAr ? "كتم الصوت" : "Mute Audio",
      shortcut: "M",
      icon: <PlayerVolumeIcon muted={muted} size={14} />,
      checked: muted,
      onSelect: toggleMutePlayback,
    },
    {
      type: "label",
      id: "sub-lbl-audio-tracks",
      text: isAr ? "المسارات المتاحة" : "Available Tracks",
    },
    ...(!loaded
      ? ([
          {
            id: "ctx-audio-unloaded",
            label: isAr ? "افتح فيديو لتبديل المسارات" : "Open a video to switch tracks",
            icon: <PlayerAudioIcon size={14} />,
            disabled: true,
            onSelect: () => undefined,
          },
        ] satisfies ContextMenuEntry[])
      : audioTrackOptions.map((opt) => {
          const active = opt.value === currentAudioVal;
          const t = opt.track;
          const aid = opt.value === "none" ? null : Number(opt.value);
          const label = t
            ? t.title?.trim() ||
              (t.lang
                ? isAr
                  ? `صوت ${t.lang.trim().toUpperCase()}`
                  : `${t.lang.trim().toUpperCase()} Audio`
                : isAr
                  ? `مسار صوت ${t.id}`
                  : `Audio Track ${t.id}`)
            : isAr
              ? "مكتوم / إيقاف"
              : "Mute / Off";
          const badge = t?.lang?.trim().toUpperCase() || t?.codec?.trim().toUpperCase();
          return {
            id: `ctx-audio-${opt.value}`,
            label,
            badge,
            icon: t ? (
              <PlayerAudioIcon size={14} />
            ) : (
              <PlayerVolumeIcon muted size={14} />
            ),
            checked: active,
            onSelect: () => selectAudioTrackOption(aid),
          } satisfies ContextMenuEntry;
        })),
    { type: "divider", id: "sub-div-audio-panel" },
    {
      id: "open-audio",
      label: isAr ? "قائمة الصوت والسرعة…" : "Audio & Speed Menu…",
      icon: <PlayerAudioIcon active size={14} className="text-accent-soft" />,
      onSelect: () => {
        setSideTab("playback");
        setPanelOpen(true);
      },
    },
  ];

  const subtitleSubmenuEntries: ContextMenuEntry[] = [
    {
      id: "toggle-subs",
      label: subVisible
        ? isAr
          ? "إخفاء الترجمة"
          : "Hide Subtitles"
        : isAr
          ? "إظهار الترجمة"
          : "Show Subtitles",
      shortcut: "V",
      checked: loaded && subVisible,
      icon: <PlayerCaptionsIcon size={14} />,
      disabled: !loaded,
      onSelect: toggleSubtitlesVisibility,
    },
    {
      type: "label",
      id: "sub-lbl-sub-tracks",
      text: isAr ? "المسارات المتاحة" : "Available Tracks",
    },
    ...(!loaded
      ? ([
          {
            id: "ctx-sub-unloaded",
            label: isAr ? "افتح فيديو لاختيار الترجمة" : "Open a video to select subtitles",
            icon: <PlayerCaptionsIcon size={14} />,
            disabled: true,
            onSelect: () => undefined,
          },
        ] satisfies ContextMenuEntry[])
      : subTrackOptions.map((opt) => {
          const active = opt.value === currentSubVal;
          const t = opt.track;
          const sid = opt.value === "none" ? null : Number(opt.value);
          const display = t
            ? formatSubtitleTrackDisplay(t, { detectedLang: detectedSubLangs[t.id] })
            : null;
          const label = display ? display.label : isAr ? "إيقاف" : "Off";
          const badge = display && display.metaTags.length > 0 ? display.metaTags.join(" · ") : undefined;
          return {
            id: `ctx-sub-${opt.value}`,
            label,
            badge,
            icon: t ? <PlayerCaptionsIcon size={14} /> : <MenuSubtitlesOffIcon size={14} />,
            checked: active,
            onSelect: () => {
              const seriesKey = deriveSeriesKeyForFile(useAppStore.getState().selectedFilePath);
              if (sid === null) {
                saveSeriesTrackPref(seriesKey, { subLang: "off" });
              } else if (t && !t.external) {
                const subLang =
                  normalizeSubtitleLang(t.lang) ?? normalizeSubtitleLang(detectedSubLangs[t.id]);
                if (subLang) {
                  saveSeriesTrackPref(seriesKey, { subLang });
                }
              }
              void selectSubTrack(sid, tracks, {
                mpvSetSubTrack,
                mpvSetSubDelay,
                setDelaySecs: setSubDelaySecs,
                setSubtitleVisible: setSubVisible,
                clearExternalTrackState: clearSubLoadedTrack,
              });
            },
          } satisfies ContextMenuEntry;
        })),
    { type: "divider", id: "sub-div-sub-panel" },
    {
      id: "open-subtitles",
      label: isAr ? "الترجمة و Magic Sync…" : "Subtitles & Magic Sync…",
      icon: <AppSparkleIcon size={14} className="text-accent-soft" />,
      onSelect: () => {
        setSideTab("subtitles");
        setPanelOpen(true);
      },
    },
  ];

  const mediaOpenSubmenuEntries: ContextMenuEntry[] = [
    {
      id: "open-file",
      label: isAr ? "فتح ملف فيديو…" : "Open Video File(s)…",
      icon: <OpenMediaIcon bare size={14} />,
      onSelect: () => void handleChooseFile(),
    },
    {
      id: "open-folder",
      label: isAr ? "فتح مجلد الموسم…" : "Open Season Folder…",
      icon: <AppSeasonFolderIcon size={14} />,
      onSelect: () => void handleChooseSeasonFolder(),
    },
    {
      id: "add-episodes",
      label: isAr ? "إضافة ملفات حلقات…" : "Add Episode Files…",
      icon: <MenuAddFileIcon size={14} />,
      onSelect: () => void handleChooseFile(true),
    },
    {
      id: "add-to-queue",
      label: isAr ? "إضافة إلى قائمة الانتظار…" : "Add File(s) to Queue…",
      icon: <AppPlusIcon size={14} />,
      onSelect: () => void handleAddToQueue(),
    },
  ];

  const episodesSubmenuEntries: ContextMenuEntry[] = [
    {
      id: "prev-ep",
      label: isAr ? "الحلقة السابقة" : "Previous Episode",
      icon: <PlayerSkipEpisodeIcon direction="prev" size={14} />,
      disabled: !hasPrevEpisodeNow || ctrlLockNow.lockedForLocalUser,
      onSelect: handlePrevEpisode,
    },
    {
      id: "next-ep",
      label: isAr ? "الحلقة التالية" : "Next Episode",
      icon: <PlayerSkipEpisodeIcon direction="next" size={14} />,
      disabled: !hasNextEpisodeNow || ctrlLockNow.lockedForLocalUser,
      onSelect: handleNextEpisode,
    },
    {
      id: "ctx-auto-next",
      label: isAr ? "تشغيل التالية تلقائياً" : "Auto-Next Episode",
      icon: <MenuAutoNextIcon size={14} />,
      checked: autoPlayNext,
      onSelect: () => setAutoPlayNext(!autoPlayNext),
    },
    ...(quickEpisodesSlice.length > 0
      ? ([
          {
            type: "label",
            id: "sub-lbl-ep-queue",
            text: isAr ? "التالي في المجلد" : "Up Next in Folder",
          },
          ...quickEpisodesSlice.map((item, offset) => {
            const idx = quickEpisodeWindowStart + offset;
            const epDisp = formatDisplayMediaTitle(item.fileName);
            return {
              id: `ctx-ep-${idx}`,
              label: epDisp.title || item.cleanTitle,
              badge: item.episodeBadge || `#${idx + 1}`,
              icon: <PlayerEpisodesIcon size={14} />,
              checked: idx === playlistIndex,
              disabled: ctrlLockNow.lockedForLocalUser,
              onSelect: () => void selectEpisodeAtIndex(idx),
            } satisfies ContextMenuEntry;
          }),
          { type: "divider", id: "sub-div-ep-drawer" },
          {
            id: "open-episodes",
            label: isAr ? "فتح قائمة الحلقات…" : "Open Episodes Drawer…",
            icon: <PlayerEpisodesIcon active size={14} className="text-accent-soft" />,
            accent: true,
            onSelect: () => {
              setSideTab("episodes");
              setPanelOpen(true);
            },
          },
        ] satisfies ContextMenuEntry[])
      : []),
  ];

  const pictureWindowSubmenuEntries: ContextMenuEntry[] = [
    {
      type: "label",
      id: "sub-lbl-aspect",
      text: isAr ? "نسبة الأبعاد" : "Aspect Ratio",
    },
    ...(
      [
        { value: "auto", label: isAr ? "تلقائي (أصلي)" : "Auto (Original)" },
        { value: "16:9", label: isAr ? "16:9 عريض" : "16:9 Widescreen" },
        { value: "21:9", label: isAr ? "21:9 سينمائي" : "21:9 Cinema" },
        { value: "4:3", label: isAr ? "4:3 كلاسيكي" : "4:3 Classic" },
        { value: "fill", label: isAr ? "ملء الشاشة" : "Fill Screen" },
      ] as ReadonlyArray<{ value: AspectMode; label: string }>
    ).map((mode) => ({
      id: `ctx-aspect-${mode.value}`,
      label: mode.label,
      icon: <MenuAspectFrameIcon size={14} />,
      checked: loaded && aspectMode === mode.value,
      disabled: !loaded,
      onSelect: () => {
        setAspectMode(mode.value);
        safeMpvCall(mpvSetAspectMode(mode.value), "contextMenu:mpvSetAspectMode");
      },
    })),
    { type: "divider", id: "sub-div-window" },
    {
      type: "label",
      id: "sub-lbl-window",
      text: isAr ? "العرض" : "Display",
    },
    {
      id: "toggle-fullscreen",
      label: isFullscreen
        ? isAr
          ? "الخروج من ملء الشاشة"
          : "Exit Fullscreen"
        : isAr
          ? "ملء الشاشة"
          : "Fullscreen",
      shortcut: "F",
      checked: isFullscreen,
      icon: <PlayerFullscreenIcon isFullscreen={isFullscreen} size={14} />,
      onSelect: toggleFullscreen,
    },
    {
      id: "toggle-playbar-style",
      label: isAr ? "شريط تشغيل بعرض كامل" : "Full-Width Play Bar",
      checked: fullWidthPlayBar,
      icon: <MenuPlayBarLayoutIcon size={14} />,
      onSelect: () => {
        setFullWidthPlayBar(!fullWidthPlayBar);
        wakeChrome();
      },
    },
  ];

  const streamMenuEntry: ContextMenuEntry | null =
    syncConnectedNow && Boolean(selectedFilePath) && streamRole === "idle" && !activeStream
      ? {
          id: "stream-start",
          label: isAr ? "بث للغرفة" : "Stream to Room",
          icon: <AppStreamBroadcastIcon size={14} className="text-emerald-300" />,
          onSelect: () => {
            void startOrUpdateHostStream(
              useStreamStore.getState().qualityPreset,
              false,
              tr("stream.subtitlesExtractedToast"),
            ).catch(() => {
              pushNote("error", tr("stream.errorStart"));
              playSoundCue("errorTone");
            });
          },
        }
      : syncConnectedNow && streamRole !== "idle"
        ? {
            id: "stream-controls",
            label: isAr ? "إعدادات البث المباشر…" : "Live Stream Controls…",
            icon: <AppStreamBroadcastIcon size={14} className="text-emerald-300" />,
            onSelect: () => {
              setSideTab("stream");
              setPanelOpen(true);
            },
          }
        : null;

  const rateCurrentWatchEntry: ContextMenuEntry | null = (() => {
    const { fileName: effFileName, durationSecs: effDurationSecs } =
      resolveEffectiveRatingMedia({
        streamRole,
        activeStream,
        selectedFileName,
        durationSecs,
        participants,
      });
    if (!loaded || !effFileName) return null;
    const ratingKey = buildRatingKey(effFileName, effDurationSecs);
    if (!ratingKey) return null;
    const mediaId = buildEpisodeRatingId(effFileName, effDurationSecs);
    const rState = useRatingStore.getState();
    const savedPersonal = mediaId ? rState.personalByMediaId[mediaId] : undefined;
    const personalCompatible =
      savedPersonal &&
      isSavedRatingDurationCompatible(savedPersonal.durationSecs, effDurationSecs);
    const rawScore =
      rState.myScoreByKey[ratingKey] ??
      (personalCompatible ? savedPersonal.score ?? null : null);
    const currentScore = rawScore !== null && rawScore > 0 ? rawScore : null;
    const currentHearted =
      rState.myHeartByKey[ratingKey] ??
      (personalCompatible ? Boolean(savedPersonal.hearted) : false);
    return {
      id: "rate-current-watch",
      label: hasFolderEpisodes
        ? isAr
          ? "تقييم الحلقة…"
          : "Rate Episode…"
        : isAr
          ? "تقييم هذا الفيديو…"
          : "Rate This Video…",
      badge:
        currentScore !== null
          ? `${currentHearted ? "♥" : "★"} ${currentScore}`
          : currentHearted
            ? "♥"
            : undefined,
      icon: currentHearted ? (
        <PlayerRatingHeartIcon size={14} active />
      ) : (
        <PlayerRatingStarIcon
          size={14}
          active={currentScore !== null}
          tone={currentScore !== null ? "personal" : "gold"}
        />
      ),
      onSelect: () => {
        const displayTitle =
          formatCleanMediaLabel(effFileName) ||
          effFileName.replace(/\.[^.]+$/, "");
        const syncState = useSyncStore.getState();
        const appState = useAppStore.getState();
        useRatingStore.getState().reopenForKey(
          ratingKey,
          displayTitle,
          effFileName,
          {
            username: resolveEffectiveUsername(syncState.status, appState.username),
            avatarId: appState.avatarId,
          },
          effDurationSecs,
        );
      },
    };
  })();

  const highlightMenuEntry: ContextMenuEntry | null =
    roomCode && syncStatus.state === "connected" && loaded
      ? {
          id: "ctx-highlight",
          label: isAr ? "تمييز هذه اللحظة" : "Mark Scene Highlight",
          icon: <PlayerHighlightIcon size={14} />,
          onSelect: () => {
            const pos = usePlayerStore.getState().positionSecs;
            const id = `hl-${Date.now()}`;
            const m = Math.floor(pos / 60);
            const s = Math.floor(pos % 60);
            const ar = getLocale() === "ar";
            const label = ar
              ? `لحظة مميزة @ ${m}:${String(s).padStart(2, "0")}`
              : `Highlight @ ${m}:${String(s).padStart(2, "0")}`;
            useSyncStore.getState().addTimelineHighlight({
              id,
              positionSecs: pos,
              label,
              username: resolveEffectiveUsername(
                useSyncStore.getState().status,
                useAppStore.getState().username,
              ),
            });
            void syncSendTimelineHighlight({ positionSecs: pos, label, id }).catch(() => {});
            pushNote(
              "success",
              ar
                ? `تم تمييز ★ ${m}:${String(s).padStart(2, "0")} للغرفة`
                : `Marked ★ ${m}:${String(s).padStart(2, "0")} for the party`,
            );
          },
        }
      : null;

  const brbMenuEntry: ContextMenuEntry | null =
    roomCode && syncStatus.state === "connected"
      ? {
          id: "ctx-brb",
          label: partyBrb?.active
            ? isAr
              ? "إنهاء الاستراحة (عدت)"
              : "End Intermission (I'm Back)"
            : isAr
              ? "استراحة 5 دقائق"
              : "Take 5m Intermission (BRB)",
          icon: <PlayerPauseIcon size={14} />,
          disabled:
            ctrlLockNow.lockedForLocalUser &&
            !(
              Boolean(partyBrb?.active) &&
              partyBrb!.by.trim().toLowerCase() === effectiveUserNow.trim().toLowerCase()
            ),
          onSelect: () => {
            void togglePartyBrb();
          },
        }
      : null;

  const partySubmenuTools: ContextMenuEntry[] = [
    ...(highlightMenuEntry ? [highlightMenuEntry] : []),
    ...(brbMenuEntry ? [brbMenuEntry] : []),
  ];

  const contextMenuEntries: ContextMenuEntry[] = [
    ...(loaded
      ? ([
          {
            id: "play-pause",
            label: paused ? (isAr ? "تشغيل" : "Play") : isAr ? "إيقاف مؤقت" : "Pause",
            shortcut: "Space",
            icon: paused ? <PlayerPlayIcon size={14} /> : <PlayerPauseIcon size={14} />,
            disabled: !loaded || ctrlLockNow.lockedForLocalUser,
            onSelect: () => togglePlayback(),
          },
          ...(activeContextIntro
            ? ([
                {
                  id: "skip-intro",
                  label: isAr
                    ? activeContextIntro.kind === "recap"
                      ? "تخطي الملخص"
                      : "تخطي المقدمة"
                    : activeContextIntro.label,
                  shortcut: "I",
                  icon: <PlayerSkipIntroIcon size={14} />,
                  accent: true,
                  disabled:
                    !loaded ||
                    (ctrlLockNow.lockedForLocalUser && !(syncConnectedNow && alignMode)),
                  onSelect: () => {
                    void executeSkipIntro(activeContextIntro);
                  },
                },
              ] satisfies ContextMenuEntry[])
            : []),
          ...(partyBrb?.active && brbMenuEntry
            ? ([
                {
                  ...brbMenuEntry,
                  id: "ctx-brb-active",
                  accent: true,
                },
              ] satisfies ContextMenuEntry[])
            : []),
          {
            type: "submenu",
            id: "sub-playback-opts",
            label: isAr ? "التحكم والسرعة" : "Controls & Speed",
            badge: looping
              ? isAr
                ? `تكرار · ${speedLabel}`
                : `Loop · ${speedLabel}`
              : speedLabel,
            icon: <MenuSpeedIcon size={14} />,
            children: playbackSubmenuEntries,
          },
          {
            type: "submenu",
            id: "sub-audio",
            label: isAr ? "الصوت" : "Audio",
            badge: audioBadge,
            icon: <PlayerAudioIcon size={14} />,
            children: audioSubmenuEntries,
          },
          {
            type: "submenu",
            id: "sub-subtitles",
            label: isAr ? "الترجمة" : "Subtitles",
            badge: subBadge,
            icon: <PlayerCaptionsIcon size={14} />,
            children: subtitleSubmenuEntries,
          },
          ...(rateCurrentWatchEntry ? [rateCurrentWatchEntry] : []),
          { type: "divider", id: "div-media-party" },
        ] satisfies ContextMenuEntry[])
      : []),

    ...(hasFolderEpisodes
      ? ([
          {
            type: "submenu",
            id: "sub-episodes",
            label: isAr ? "الحلقات" : "Episodes",
            badge:
              playlistItems.length > 0
                ? `${Math.max(1, playlistIndex + 1)}/${playlistItems.length}`
                : undefined,
            icon: <PlayerEpisodesIcon active size={14} />,
            children: episodesSubmenuEntries,
          },
        ] satisfies ContextMenuEntry[])
      : []),
    {
      type: "submenu",
      id: "sub-open-media",
      label: isAr ? "الملفات والمكتبة" : "Files & Library",
      icon: <AppFolderIcon size={14} />,
      children: mediaOpenSubmenuEntries,
    },
    ...(loaded || isFullscreen
      ? ([
          {
            type: "submenu",
            id: "sub-picture-window",
            label: isAr ? "الصورة والنافذة" : "Picture & Window",
            badge: isFullscreen
              ? isAr
                ? "ملء"
                : "Full"
              : aspectMode === "auto"
                ? isAr
                  ? "تلقائي"
                  : "Auto"
                : aspectMode,
            icon: <MenuScreenIcon size={14} />,
            children: pictureWindowSubmenuEntries,
          },
        ] satisfies ContextMenuEntry[])
      : []),
    ...(roomCode
      ? ([
          {
            type: "submenu",
            id: "sub-party-controls",
            label: isAr ? "غرفة المشاهدة" : "Watch Party Room",
            badge:
              streamRole !== "idle"
                ? isAr
                  ? "بث"
                  : "Streaming"
                : partyBrb?.active
                  ? isAr
                    ? "استراحة"
                    : "BRB"
                  : syncConnectedNow
                    ? isAr
                      ? "مباشر"
                      : "Live"
                    : undefined,
            icon: <WatchPartyIcon bare size={14} />,
            children: [
              ...(loaded
                ? ([
                    {
                      id: "toggle-ready",
                      label:
                        localReady && loaded
                          ? isAr
                            ? "تعيين كغير جاهز"
                            : "Mark Not Ready"
                          : isAr
                            ? "تعيين كجاهز"
                            : "Mark Ready",
                      shortcut: "R",
                      checked: localReady && loaded,
                      icon: <PlayerReadyIcon ready={localReady && loaded} size={14} />,
                      disabled: !loaded,
                      onSelect: toggleReadyStatus,
                    },
                  ] satisfies ContextMenuEntry[])
                : []),
              ...(streamMenuEntry ? [streamMenuEntry] : []),
              {
                id: "force-resync",
                label: isAr ? "إعادة المزامنة مع الغرفة" : "Resync With Party",
                icon: <PlayerResyncIcon tone="ok" size={14} />,
                disabled: !syncConnectedNow,
                onSelect: () => {
                  void syncForceResync().then(() => {
                    usePlayerStore
                      .getState()
                      .flashFeedback(getLocale() === "ar" ? "تمت المزامنة" : "Synced");
                  });
                },
              },
              {
                id: "copy-room-code",
                label: isAr ? "نسخ كود الغرفة" : "Copy Room Code",
                badge: formatRoomCodeDisplay(roomCode),
                icon: <PartyCopyIcon size={14} />,
                onSelect: () => {
                  void navigator.clipboard
                    ?.writeText(roomCode)
                    .then(() => {
                      usePlayerStore
                        .getState()
                        .flashFeedback(
                          getLocale() === "ar" ? "تم نسخ كود الغرفة" : "Room code copied",
                        );
                    })
                    .catch(() => undefined);
                },
              },
              {
                id: "follow-party-ep",
                label: isAr ? "متابعة حلقة الغرفة" : "Follow Party Episode",
                checked: followPartyEpisode,
                icon: <PlayerFollowIcon active={followPartyEpisode} size={14} />,
                onSelect: () => setFollowPartyEpisode(!followPartyEpisode),
              },
              ...(partySubmenuTools.length > 0
                ? ([
                    { type: "divider", id: "sub-div-party-tools" },
                    ...partySubmenuTools,
                  ] satisfies ContextMenuEntry[])
                : []),
              { type: "divider", id: "sub-div-party-lounge" },
              {
                id: "party-lounge",
                label: isAr ? "ساحة الغرفة" : "Party Lounge",
                shortcut: "C",
                icon: <WatchPartyIcon bare size={14} />,
                onSelect: toggleChatSidebar,
              },
              ...(reactionsEnabled
                ? ([
                    {
                      id: "open-reactions",
                      label: isAr ? "التفاعلات المباشرة…" : "Live Party Reactions…",
                      shortcut: "E",
                      icon: <PlayerReactionsIcon size={14} />,
                      onSelect: () => {
                        setSideTab("reactions");
                        setPanelOpen(true);
                      },
                    },
                  ] satisfies ContextMenuEntry[])
                : []),
            ],
          },
        ] satisfies ContextMenuEntry[])
      : ([
          {
            id: "party-lounge",
            label: isAr ? "بدء غرفة مشاهدة…" : "Start Watch Party…",
            icon: <PartyCreateIcon size={14} />,
            onSelect: () => {
              setSideTab("room");
              setPanelOpen(true);
            },
          },
        ] satisfies ContextMenuEntry[])),

    { type: "divider", id: "div-app" },
    {
      type: "submenu",
      id: "sub-prefs-help",
      label: isAr ? "الإعدادات والمساعدة" : "Settings & Help",
      icon: <PlayerSettingsIcon size={14} />,
      children: [
        {
          id: "preferences",
          label: isAr ? "التفضيلات…" : "Preferences…",
          icon: <AppSparkleIcon size={14} className="text-accent-soft" />,
          onSelect: () => openSettings("prefs"),
        },
        {
          id: "updates",
          label: isAr ? "البحث عن تحديثات…" : "Check for Updates…",
          icon: <AppDownloadIcon size={14} />,
          onSelect: () => openSettings("updates"),
        },
        {
          id: "shortcuts",
          label: isAr ? "اختصارات لوحة المفاتيح…" : "Keyboard Shortcuts…",
          shortcut: "?",
          icon: <AppKeyboardIcon size={14} />,
          onSelect: openShortcuts,
        },
      ],
    },
    { type: "divider", id: "div-exit" },
    ...(loaded || Boolean(selectedFilePath) || Boolean(selectedFileName) || hasFolderEpisodes
      ? ([
          {
            id: "close-media",
            label: hasFolderEpisodes
              ? isAr
                ? "إغلاق المسلسل"
                : "Close Series"
              : isAr
                ? "إغلاق الفيديو"
                : "Close Video",
            icon: <MenuCloseVideoIcon size={14} />,
            onSelect: () => void handleCloseMedia(),
          },
        ] satisfies ContextMenuEntry[])
      : []),
    {
      id: "leave-room",
      label: roomCode
        ? isAr
          ? "مغادرة غرفة المشاهدة"
          : "Leave Watch Party"
        : isAr
          ? "العودة إلى الرئيسية"
          : "Back to Lobby",
      icon: <PartyLeaveIcon size={14} />,
      onSelect: handleLeaveRoom,
    },
  ];

  return (
    <div
      ref={stageRef}
      onMouseEnter={wakeChrome}
      onPointerDown={(e) => {
        if (
          e.target instanceof Element &&
          e.target.closest('[data-docked-sidebar="true"], [data-sidebar-surface="true"]')
        ) {
          return;
        }
        wakeChrome();
      }}
      onContextMenu={(e) => {
        if (isTextEntryElement(e.target)) return;
        if (
          e.target instanceof Element &&
          e.target.closest('[data-docked-sidebar="true"], [data-sidebar-surface="true"]')
        ) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        wakeChrome();
        setContextMenu({ x: e.clientX, y: e.clientY });
      }}
      className={`relative h-full w-full text-primary overflow-hidden flex ${
        showVideoBackdrop ? "bg-transparent" : "bg-canvas"
      }`}
    >
      <div
        aria-hidden={!showWindowBar}
        className={`ep-top-scrim absolute top-0 left-0 right-0 z-[46] ep-chrome-transition origin-top transition-[opacity,transform] ${
          showWindowBar
            ? "opacity-100 translate-y-0 scale-100"
            : "opacity-0 -translate-y-3 scale-[0.988] pointer-events-none"
        }`}
      >
        <TitleBar
          leftSlot={
            <div
              className="flex items-center gap-2 min-w-0 max-w-full pl-1"
              style={
                roomCode && effectiveChatSidebarOpen && chatDocked
                  ? {
                      maxWidth: `${Math.max(
                        180,
                        windowWidth - effectiveChatWidth - 28,
                      )}px`,
                    }
                  : undefined
              }
            >
              <GlassHoverTip
                label={
                  roomCode
                    ? isAr
                      ? "مغادرة الغرفة"
                      : "Leave room"
                    : isAr
                      ? "العودة إلى الرئيسية"
                      : "Back to lobby"
                }
              >
                <button
                  type="button"
                  onClick={handleLeaveRoom}
                  aria-label={
                    roomCode
                      ? isAr
                        ? "مغادرة الغرفة"
                        : "Leave room"
                      : isAr
                        ? "العودة إلى الرئيسية"
                        : "Back to lobby"
                  }
                  className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-white/80 hover:text-white cursor-pointer shrink-0"
                >
                  <AppChevronIcon direction="left" size={16} />
                </button>
              </GlassHoverTip>
              <span dir="auto" className="text-[13px] font-medium text-white/90 truncate min-w-0">
                {cleanHeaderTitle}
              </span>
              {headerEpisodeBadge && (
                <span className="hidden min-[360px]:inline shrink-0 num text-[11px] font-medium text-white/60">
                  {headerEpisodeBadge}
                </span>
              )}
            </div>
          }
          rightActions={
            <>
              {roomCode && !miniMode && (
                <GlassHoverTip
                  label={isAr ? "غرفة المشاهدة" : "Watch Party room"}
                  detail={isAr ? "اضغط لعرض الدعوة والمشاهدين" : "Click to view invite & viewers"}
                >
                  <button
                    type="button"
                    onClick={toggleOrFocusPartyLounge}
                    aria-label={isAr ? "فتح لوحة غرفة المشاهدة" : "Open Watch Party panel"}
                    className="ep-press shrink-0 inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[11.5px] font-medium text-white/85 hover:text-white hover:bg-white/[0.10] num cursor-pointer"
                  >
                    <StatusDot
                      tone={
                        syncStatus.state === "connected"
                          ? "ok"
                          : syncStatus.state === "error"
                            ? "bad"
                            : "warn"
                      }
                      pulse={
                        syncStatus.state === "connecting" || syncStatus.state === "reconnecting"
                      }
                    />
                    <span
                      dir="ltr"
                      className={literalRoom ? "truncate max-w-[140px]" : "whitespace-nowrap"}
                    >
                      {literalRoom ? roomCode : formatRoomCodeDisplay(roomCode)}
                    </span>
                  </button>
                </GlassHoverTip>
              )}
              <TopFriendsPill
                variant="room"
                isOpen={Boolean(roomCode) ? (chatSidebarOpen && friendsSidebarMode === "friends") : soloLoungeOpen}
                glassControls={liveVideoGlassActive}
              />
            </>
          }
          glassControls={liveVideoGlassActive}
        />
      </div>
      {!showWindowBar && !isFullscreen && (
        <div
          data-tauri-drag-region
          onMouseEnter={wakeChrome}
          onMouseMove={wakeChrome}
          onClick={wakeChrome}
          className="absolute top-0 left-0 right-0 h-2.5 z-[46] cursor-pointer"
        />
      )}

      {/* Main video stage: shrinks smoothly when Right Party Lounge is docked */}
      <div
        data-stage-container="true"
        className="relative flex-1 min-w-0 h-full overflow-hidden"
      >
        {/* WebGL2 Cinema Liquid Glass backdrop renderer over mpv */}
        <VideoGlassBackdrop
          active={liveVideoGlassActive && !lowPowerMode}
          visible={backdropPresence.mounted}
          playing={!paused}
          viewportRef={stageRef}
          layoutKey={`${showFloatingCapsule}:${showWindowBar}:${fullWidthPlayBar}:${popover.mounted}:${popover.exiting}:${popover.value?.tab ?? sideTab}:${popover.value?.pos.left ?? 0}:${popover.value?.pos.bottom ?? 0}:${popover.value?.pos.width ?? 0}:${Boolean(contextMenu)}:${contextMenu?.x ?? 0}:${contextMenu?.y ?? 0}:${Boolean(visibleFileMismatch)}:${visibleFileMismatch?.signature ?? ""}:${alignMode}:${notificationCount}:${feedback?.id ?? 0}:${seekCuePresence.mounted}:${seekCuePresence.exiting}:${seekCuePresence.value?.id ?? 0}:${micCuePresence.mounted}:${micCuePresence.exiting}:${micCuePresence.value?.id ?? 0}:${ratingBarActive}:${activeOutroWindow}:${unreadChatCount}:${Boolean(activeContextIntro)}:${Boolean(activeFloatingIntro)}:${chatPeeksCount}:${presencePopups.length}:${hasActiveDmPeek}:${hasIncomingInvite}:${hasStreamRequestToast}:${episodeTitleCard?.id ?? 0}:${Boolean(episodeTitleCard?.exiting)}:${edgeRailVisible}:${effectiveChatSidebarOpen}:${effectiveChatWidth}:${chatDocked}:${viewportTick}`}
          pausedRefreshKey={`${pausedPosHalf}:${seekSettledTick}:${viewportTick}`}
        />
        {seekCuePresence.mounted && seekCuePresence.value && (
          <div
            key={`${seekCuePresence.value.direction}:${seekCuePresence.value.actor ?? ""}`}
            role="status"
            aria-live="polite"
            className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-[45] select-none ${
              seekCuePresence.value.direction === "back"
                ? "left-[12%] sm:left-[18%]"
                : "right-[12%] sm:right-[18%]"
            }`}
          >
            <div
              className={
                seekCuePresence.exiting
                  ? seekCuePresence.value.direction === "back"
                    ? "ep-seek-cue-back-out"
                    : "ep-seek-cue-forward-out"
                  : seekCuePresence.value.direction === "back"
                    ? "ep-seek-cue-back-in"
                    : "ep-seek-cue-forward-in"
              }
            >
              <div
                data-glass-region="true"
                className={`ep-glass-seek-bubble rounded-full px-4 py-2 inline-flex items-center gap-2 ${
                  seekCuePresence.value.step > 1
                    ? seekCuePresence.value.step % 2 === 0
                      ? "ep-seek-bubble-bounce-a"
                      : "ep-seek-bubble-bounce-b"
                    : ""
                }`}
              >
                {seekCuePresence.value.direction === "back" && (
                  <PlayerSeekCueIcon direction="back" size={17} className="relative z-10 shrink-0" />
                )}
                <div className="relative z-10 flex items-center gap-1.5 whitespace-nowrap">
                  {seekCuePresence.value.actor && (
                    <span className="text-[11.5px] font-medium text-accent-soft max-w-[110px] truncate">
                      {maskPeerDisplayName(
                        seekCuePresence.value.actor,
                        hideParticipants,
                        isAr,
                        effectiveUserNow,
                      )}
                    </span>
                  )}
                  <span className="text-[13.5px] font-semibold tracking-tight text-white/95 num">
                    {seekCuePresence.value.direction === "back" ? "-" : "+"}
                    {Math.round(seekCuePresence.value.deltaSecs) >= 60
                      ? isAr
                        ? `${Math.floor(Math.round(seekCuePresence.value.deltaSecs) / 60)}د ${Math.round(seekCuePresence.value.deltaSecs) % 60}ث`
                        : `${Math.floor(Math.round(seekCuePresence.value.deltaSecs) / 60)}m ${Math.round(seekCuePresence.value.deltaSecs) % 60}s`
                      : isAr
                        ? `${Math.round(seekCuePresence.value.deltaSecs)}ث`
                        : `${Math.round(seekCuePresence.value.deltaSecs)}s`}
                  </span>
                </div>
                {seekCuePresence.value.direction === "forward" && (
                  <PlayerSeekCueIcon direction="forward" size={17} className="relative z-10 shrink-0" />
                )}
              </div>
            </div>
          </div>
        )}
        {micCuePresence.mounted && micCuePresence.value && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute top-[44%] left-1/2 -translate-x-1/2 -translate-y-1/2 z-[46] select-none"
          >
            <div
              data-glass-region="true"
              className={`ep-glass-mic-cue relative rounded-full px-4 py-2.5 inline-flex items-center gap-2.5 ${
                micCuePresence.value.muted
                  ? "ep-glass-mic-cue-muted"
                  : "ep-glass-mic-cue-live"
              } ${
                micCuePresence.exiting
                  ? "ep-mic-cue-out"
                  : micCuePresence.value.step > 1
                    ? micCuePresence.value.step % 2 === 0
                      ? "ep-seek-bubble-bounce-a"
                      : "ep-seek-bubble-bounce-b"
                    : "ep-mic-cue-in"
              }`}
            >
              <span className="relative inline-flex items-center justify-center w-7 h-7 rounded-full bg-white/[0.10] shrink-0">
                <span
                  key={`halo-${micCuePresence.value.id}`}
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-0 rounded-full ${
                    micCuePresence.value.muted
                      ? "ep-mic-halo-muted"
                      : "ep-mic-halo-live"
                  }`}
                />
                <AppMicIcon
                  muted={micCuePresence.value.muted}
                  speaking={!micCuePresence.value.muted}
                  size={16}
                  className={`relative z-10 ${
                    micCuePresence.value.muted ? "text-bad" : "text-ok"
                  }`}
                />
              </span>
              <div className="relative z-10 flex items-center gap-2 whitespace-nowrap">
                <span className="text-[13px] font-semibold tracking-tight text-white">
                  {micCuePresence.value.muted
                    ? isAr
                      ? "الميكروفون مكتوم"
                      : "Mic Muted"
                    : isAr
                      ? "الميكروفون مفعّل"
                      : "Mic Live"}
                </span>
                <span className="px-1.5 py-0.5 rounded-md bg-white/[0.10] text-[10px] font-semibold text-white/80 tracking-wide">
                  M
                </span>
              </div>
            </div>
          </div>
        )}
        <div
          className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-[45] flex flex-col items-center gap-2 max-w-[min(92vw,960px)] w-[calc(100%-2rem)] transition-[top] duration-300 ${
            showWindowBar ? "top-14" : "top-4"
          }`}
        >
        <FileMismatchBanner
          inline
          mismatch={visibleFileMismatch}
          localMatches={fileMismatch.localMatches}
          searchingLocalMatches={fileMismatch.searchingLocalMatches}
          partyAutoOpenMedia={partyAutoOpenMedia}
          showWindowBar={showWindowBar}
          onChooseFile={() => void handleChooseFile()}
          onChooseFolder={() => void handleChooseSeasonFolder()}
          onSwitchEpisode={(idx) => void switchToPartyEpisode(idx)}
          onOpenLocalMatch={(cand) => void handleOpenLocalMatch(cand)}
          onRescanLocalMatches={fileMismatch.refreshLocalMatches}
          onEnableAutoOpen={() => setPartyAutoOpenMedia("auto")}
          onMatchFps={(scale, label) => {
            void applyTimelineTransform(
              { offsetSecs: timelineOffsetSecs, scale },
              isAr
                ? `تمت مطابقة FPS (${label ?? "معاير"})`
                : `FPS matched (${label ?? "calibrated"})`,
            );
          }}
          onAlignScene={() => void setSceneAlignMode(true)}
          onWatchStream={activeStream && streamRole === "idle" ? () => void handleWatchActiveStream() : undefined}
          onRequestStream={!lobbyStageActive && !activeStream && streamRole === "idle" && peerHasMedia ? () => void handleRequestStream() : undefined}
          activeStreamHost={activeStream?.hostUsername ?? null}
          onDismiss={fileMismatch.dismiss}
        />
        {!elevateNotificationStrip && <NotificationStrip inline />}
        {feedback && (
          <span
            key={feedback.id}
            dir={dir}
            data-glass-region="true"
            data-tone="info"
            className="ep-glass-liquid-pill ep-fluid-overlay-in h-8 px-3.5 inline-flex items-center text-[12px] font-medium text-white/95 rounded-full whitespace-nowrap"
          >
            {feedback.text}
          </span>
        )}
        <RatingOverlay
          inline
          popoverOpen={popover.mounted}
          contextMenuOpen={Boolean(contextMenu)}
          belowTitleBar={showWindowBar}
        />
        {mutedSpeechHintPresence.mounted && (
          <button
            type="button"
            dir={isAr ? "rtl" : "ltr"}
            data-glass-region="true"
            data-tone="warn"
            onClick={() => {
              setMutedSpeechHint(false);
              if (useVoiceStore.getState().muted) {
                toggleVoiceMute();
              }
            }}
            className={`ep-glass-liquid-pill flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium text-amber-100 cursor-pointer whitespace-nowrap ${
              mutedSpeechHintPresence.exiting
                ? "anim-pop-out pointer-events-none"
                : "anim-pop-in pointer-events-auto"
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-amber-400 ep-glass-breath-dot shadow-[0_0_8px_rgba(251,191,36,0.75)]" />
            <span>
              {isAr
                ? "الميكروفون مكتوم — اضغط لإلغاء الكتم"
                : "You're muted — click to unmute"}
            </span>
          </button>
        )}
      </div>

      {/* Full-window video viewport: title bar and glass play bar float directly over the film */}
      <div
        data-showcase-stage="true"
        ref={viewportRef}
        className={`absolute inset-0 z-0 ${
          showVideoBackdrop ? "bg-transparent" : "bg-canvas"
        } ${
          chromeIdle && loaded && !paused && !popover.mounted && !contextMenu && !settingsOpen && !shortcutsOpen
            ? "cursor-none"
            : ""
        }`}
      >
        <FrozenVideoFrame
          frame={
            loaded &&
            !playerError &&
            (!engineSurfaceVisible ||
              videoSurfacePaused ||
              surfaceHoldPending ||
              streamBufferingOverlay ||
              streamBigSeekSecs !== null)
              ? frozenFrame
              : null
          }
        />
        {streamCurtainPresence.mounted && lastCurtainStreamRef.current && (
          <StreamLoadingCurtain
            mediaName={activeStream?.mediaName ?? lastCurtainStreamRef.current.mediaName}
            hostUsername={activeStream?.hostUsername ?? lastCurtainStreamRef.current.hostUsername}
            artworkUrls={streamBackdropUrls}
            exiting={streamCurtainPresence.exiting}
            clearanceBottom={showFloatingCapsule ? "bar" : "none"}
          />
        )}
        {!streamCurtainActive && streamPillPresence.mounted && streamPillPresence.value && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <div
              role="status"
              aria-live="polite"
              aria-label={
                streamPillPresence.value.mode === "seek"
                  ? tr("stream.bigSeekLabel", { time: streamPillPresence.value.timeLabel ?? "" })
                  : tr("stream.bufferingLabel")
              }
              className={`flex flex-col items-center gap-2 ${
                streamPillPresence.exiting ? "ep-stream-pill-out" : "ep-stream-pill-in"
              }`}
            >
              <div className="ep-stream-wave-group flex items-center gap-[10px]">
                <span aria-hidden="true" className="ep-stream-wave-orb" />
                <span aria-hidden="true" className="ep-stream-wave-orb" />
                <span aria-hidden="true" className="ep-stream-wave-orb" />
              </div>
              {streamPillPresence.value.timeLabel && (
                <span
                  dir="ltr"
                  className="ep-stream-seek-time text-[11.5px] font-medium num text-white/80 tracking-[0.04em]"
                >
                  {streamPillPresence.value.timeLabel}
                </span>
              )}
            </div>
          </div>
        )}
        {!lobbyStageActive && !lobbyStagePresence.mounted && (
          <ViewportPlaceholder
            loaded={loaded}
            isLoading={loadingSpinnerVisible}
            isDragActive={isDragActive}
            playerError={playerError}
            activeStreamMedia={activeStream && streamRole === "idle" ? activeStream.mediaName : null}
            activeStreamHost={activeStream?.hostUsername ?? null}
            peerHasMedia={peerHasMedia}
            onWatchStream={activeStream && streamRole === "idle" ? () => void handleWatchActiveStream() : undefined}
            onRequestStream={!activeStream && peerHasMedia ? () => void handleRequestStream() : undefined}
            clearanceBottom={showFloatingCapsule ? "bar" : "none"}
            onChooseFile={() => void handleChooseFile()}
            onChooseFolder={() => void handleChooseSeasonFolder()}
            onRetryPlayer={() => {
              void (async () => {
                usePlayerStore.getState().setPlayerError(null);
                usePlayerStore.getState().setEngineSurfaceVisible(false);
                await enqueueMpvLifecycle(async () => {
                  await mpvStop().catch(() => undefined);
                });
                viewportTrackerRef.current.markInvalidated();
                mpvStartedRef.current = false;
                mpvStartPromiseRef.current = null;
                mpvLifecycleActiveRef.current = false;
                const currentFile = useAppStore.getState().selectedFilePath;
                const stNow = useStreamStore.getState();
                if (stNow.role === "viewer" && stNow.activeStream) {
                  await streamViewerJoin({
                    sessionId: stNow.activeStream.sessionId,
                    hostUsername: stNow.activeStream.hostUsername,
                    mediaName: stNow.activeStream.mediaName,
                    durationSecs: stNow.activeStream.durationSecs ?? null,
                    segDurationMs: stNow.activeStream.segDurationMs ?? null,
                    startSegIdx: stNow.activeStream.startSegIdx ?? null,
                    alignedStartSecs: stNow.activeStream.alignedStartSecs ?? null,
                  }).catch(() => undefined);
                  await loadP2pStreamIntoMpvRef.current?.({
                    sessionId: stNow.activeStream.sessionId,
                    epoch: 1,
                    startSecs: usePlayerStore.getState().positionSecs || 0,
                    isEpochReload: false,
                  });
                } else if (currentFile) {
                  const matchItem = usePlaylistStore
                    .getState()
                    .items.find((it) => it.path.toLowerCase() === currentFile.toLowerCase());
                  await loadVideoPath(currentFile, matchItem?.subtitlePath);
                }
              })();
            }}
          />
        )}
        {roomCode && lobbyStagePresence.mounted && (
          <PartyVoiceStage
            roomCode={roomCode}
            exiting={lobbyStagePresence.exiting}
            isDragActive={isDragActive}
            hasTopBanner={Boolean(visibleFileMismatch)}
            chatOpen={chatSidebarOpen}
            unreadChatCount={unreadChatCount}
            onChooseFile={() => void handleChooseFile()}
            onChooseFolder={() => void handleChooseSeasonFolder()}
            onCloseMedia={() => void handleCloseMedia()}
            onToggleChat={toggleChatSidebar}
            onOpenSettings={() => openSettings()}
            activeStreamMedia={activeStream && streamRole === "idle" ? activeStream.mediaName : null}
            activeStreamHost={activeStream?.hostUsername ?? null}
            peerHasMedia={peerHasMedia}
            onWatchStream={activeStream && streamRole === "idle" ? () => void handleWatchActiveStream() : undefined}
            onRequestStream={!activeStream && peerHasMedia ? () => void handleRequestStream() : undefined}
            backdropContext={roomBackdropContext}
            backdropUrls={streamBackdropUrls}
            lowPowerMode={lowPowerMode}
            prePlayReady={prePlayLoungeActive}
            resumePositionSecs={prePlayResumeSecs}
            onStartPrePlay={() => {
              setPrePlayDismissed(true);
              if (usePlayerStore.getState().loaded) {
                togglePlayback({ showFeedback: true });
              } else {
                pendingPrePlayStartRef.current = true;
              }
            }}
            onDismissPrePlay={() => setPrePlayDismissed(true)}
          />
        )}
        <FloatingReactionsOverlay
          enabled={Boolean(roomCode) && reactionsEnabled}
          chromeVisible={showFloatingCapsule}
          localUsername={effectiveUserNow}
          dockOpen={popover.mounted && popover.value?.tab === "reactions"}
        />
        <SpotPingOverlay
          enabled={Boolean(roomCode) && syncPhase === "connected" && !lobbyStageActive}
          videoWidth={
            tracks.find((t) => t.type === "video" && t.selected)?.["demux-w"] ??
            tracks.find((t) => t.type === "video")?.["demux-w"] ??
            null
          }
          videoHeight={
            tracks.find((t) => t.type === "video" && t.selected)?.["demux-h"] ??
            tracks.find((t) => t.type === "video")?.["demux-h"] ??
            null
          }
          aspectMode={aspectMode}
        />
        {showVideoBackdrop && !panelOpen && !lobbyStageActive && !lobbyStagePresence.mounted && (
          <div
            className={`absolute inset-0 z-10 ${
              chromeIdle ? "cursor-none" : "cursor-default"
            }`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              if (e.altKey) return;
              if (stageClickTimerRef.current !== null) {
                window.clearTimeout(stageClickTimerRef.current);
              }
              stageClickTimerRef.current = window.setTimeout(() => {
                stageClickTimerRef.current = null;
                if (chromeIdleRef.current) wakeChrome();
                else hideChrome();
              }, 210);
            }}
            onDoubleClick={(e) => {
              if (e.altKey) return;
              if (stageClickTimerRef.current !== null) {
                window.clearTimeout(stageClickTimerRef.current);
                stageClickTimerRef.current = null;
              }
              toggleFullscreen();
            }}
            aria-hidden="true"
          />
        )}
        {panelOpen && (
          <div
            className="absolute inset-0 z-20"
            onClick={() => setPanelOpen(false)}
            aria-hidden="true"
          />
        )}
      </div>

      {brbCountdownPresence.mounted && brbCountdownPresence.value !== null && (
        <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center gap-3">
          <div
            data-glass-region="true"
            className={`ep-glass-pill flex h-24 w-24 items-center justify-center rounded-full border border-white/25 text-4xl font-bold text-white shadow-[0_0_40px_rgba(139,92,246,0.45)] ${
              brbCountdownPresence.exiting ? "anim-pop-out" : "anim-pop-in"
            }`}
          >
            <span
              key={brbCountdownPresence.value}
              className="ep-brb-tick-pop inline-block num"
            >
              {brbCountdownPresence.value}
            </span>
          </div>
          <button
            type="button"
            data-glass-region="true"
            onClick={() => {
              for (const id of brbCountdownTimersRef.current) window.clearTimeout(id);
              brbCountdownTimersRef.current = [];
              brbResumedBySelfRef.current = false;
              setBrbResumeCount(null);
            }}
            className="ep-glass-pill ep-press pointer-events-auto h-7 px-3.5 rounded-full text-[11.5px] font-medium text-white/85 hover:text-white cursor-pointer"
          >
            {isAr ? "إلغاء الاستئناف" : "Cancel"}
          </button>
        </div>
      )}

      {popover.mounted && popover.value && (
        <aside
          key="capsule-popover"
          aria-label={
            popover.value.tab === "room"
              ? isAr
                ? "غرفة المشاهدة"
                : "Watch Party"
              : popover.value.tab === "episodes"
                ? isAr
                  ? "حلقات الموسم"
                  : "Season episodes"
                : popover.value.tab === "playback"
                  ? isAr
                    ? "قائمة الصوت والتشغيل"
                    : "Audio and playback menu"
                  : popover.value.tab === "reactions"
                    ? isAr
                      ? "التفاعلات المباشرة"
                      : "Live party reactions"
                    : popover.value.tab === "stream"
                      ? isAr
                        ? "خيارات البث المباشر"
                        : "Live stream controls"
                      : isAr
                        ? "قائمة الترجمة"
                        : "Subtitles menu"
          }
          data-glass-region={popover.value.tab === "reactions" ? undefined : "true"}
          style={{
            left: popover.value.pos.left,
            bottom: popover.value.pos.bottom,
            width: popover.value.pos.width,
            maxHeight: `max(110px, min(540px, calc(100vh - ${
              popover.value.pos.bottom + (showWindowBar ? 56 : 14)
            }px)))`,
          }}
          className={`${
            popover.value.tab === "reactions"
              ? "pointer-events-none fixed z-[44] flex flex-col justify-end select-none overflow-visible"
              : `ep-glass-capsule ep-capsule-morph fixed z-[44] select-none${
                  popover.value.tab === "stream"
                    ? " ep-glass-stream-popover"
                    : popover.value.tab === "episodes"
                      ? " ep-glass-episodes-popover"
                      : ""
                }`
          } ${
            popover.exiting
              ? "ep-popover-bloom-out pointer-events-none"
              : "ep-popover-bloom"
          } ${
            popover.value.tab === "room" || popover.value.tab === "episodes"
              ? "flex flex-col overflow-hidden rounded-[22px] p-3"
              : popover.value.tab === "reactions"
                ? ""
                : "flex flex-col overflow-hidden rounded-[22px] p-3.5"
          }`}
        >
          {popover.value.tab === "playback" ||
          popover.value.tab === "subtitles" ||
          popover.value.tab === "stream" ? (
            <div
              key={popover.value.tab}
              className="ep-menu-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden -me-2.5 pe-2.5 -ms-1 ps-1"
            >
              <div className="anim-tab-in">
                {popover.value.tab === "playback" ? (
                  <PlaybackPanel />
                ) : popover.value.tab === "subtitles" ? (
                  <SubtitlePanel />
                ) : (
                  <StreamPanel
                    onClose={() => setPanelOpen(false)}
                    onLeaveStream={() => handleLeaveActiveStream()}
                  />
                )}
              </div>
            </div>
          ) : (
            <div
              key={popover.value.tab}
              className={
                popover.value.tab === "room" || popover.value.tab === "episodes"
                  ? "flex flex-col flex-1 min-h-0 anim-tab-in"
                  : "anim-tab-in"
              }
            >
              {popover.value.tab === "room" && !roomCode && (
                <RoomPanel
                  onClose={() => setPanelOpen(false)}
                  onChooseFile={() => void handleChooseFile()}
                  onChooseFolder={() => void handleChooseSeasonFolder()}
                  onSwitchEpisode={(idx) => void switchToPartyEpisode(idx)}
                  onOpenLocalMatch={(cand) => void handleOpenLocalMatch(cand)}
                  onWatchStream={() => handleWatchActiveStream()}
                  onLeaveStream={() => handleLeaveActiveStream()}
                />
              )}
              {popover.value.tab === "episodes" && (
                <EpisodesPanel
                  onSelectEpisode={(idx) => void selectEpisodeAtIndex(idx)}
                  onOpenSeasonFolder={() => void handleChooseSeasonFolder()}
                  onAddEpisodes={() => void handleChooseFile(true)}
                  onRescanFolder={() => void handleRescanEpisodesFolder()}
                  onPlayQueueItem={(id) => void playQueuedEntry(id)}
                  onAddToQueue={() => void handleAddToQueue()}
                  onClose={() => setPanelOpen(false)}
                />
              )}
              {popover.value.tab === "reactions" && <ReactionPopover />}
            </div>
          )}
        </aside>
      )}

      <FloatingChatPeeks
        chromeVisible={showFloatingCapsule}
        popoverOpen={popover.mounted}
        localUsername={effectiveUserNow}
        onOpenChat={() => {
          wakeChrome();
          useFriendsStore.getState().setSidebarMode("party");
          setChatSidebarOpenSmooth(true);
        }}
      />

      {!miniMode && !lobbyStageActive && (
        <EpisodeTitleCard card={episodeTitleCard} belowTitleBar={showWindowBar} />
      )}

      {(partyBrb?.active || alignPillPresence.mounted || (!miniMode && presencePopups.length > 0)) && (
        <div
          style={
            showFloatingCapsule
              ? { bottom: "var(--ep-playbar-clearance, 126px)" }
              : undefined
          }
          className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-[39] flex flex-col items-center gap-2 transition-[bottom] duration-300 ${
            showFloatingCapsule ? "" : "bottom-6"
          }`}
        >
          {partyBrb?.active && (() => {
            const canEndBrb =
              !ctrlLockNow.lockedForLocalUser ||
              partyBrb.by.trim().toLowerCase() === effectiveUserNow.trim().toLowerCase();
            return (
              <div
                dir={dir}
                data-glass-region="true"
                data-tone="warn"
                className="ep-notif-card pointer-events-auto flex items-center p-[5px] pe-3 gap-2.5 text-amber-50"
              >
                {canEndBrb && (
                  <button
                    type="button"
                    onClick={() => void togglePartyBrb()}
                    className="ep-notif-action ep-press cursor-pointer"
                  >
                    {isAr ? "عدت" : "I'm Back"}
                  </button>
                )}
                <span
                  aria-hidden="true"
                  className="h-5 w-5 rounded-full bg-amber-400/15 text-amber-200 inline-flex items-center justify-center shrink-0"
                >
                  <PlayerPauseIcon size={11} />
                </span>
                <span className="text-[12.5px] font-medium leading-none whitespace-nowrap">
                  {isAr ? "استراحة" : "Intermission"} ·{" "}
                  {maskPeerDisplayName(partyBrb.by, hideParticipants, isAr, effectiveUserNow)} (
                  {formatClock(Math.max(0, Math.ceil((partyBrb.endsAtMs - brbNowMs) / 1000)))})
                </span>
              </div>
            );
          })()}
          {alignPillPresence.mounted && (
            <AlignModePill timelineScale={timelineScale} exiting={alignPillPresence.exiting} />
          )}
          <StagePresencePopups
            inline
            items={miniMode ? [] : presencePopups}
            chromeVisible={showFloatingCapsule}
            localUsername={effectiveUserNow}
            localAvatarId={avatarId}
            peerAvatars={peerAvatars}
            onOpenChat={() => {
              wakeChrome();
              useFriendsStore.getState().setSidebarMode("party");
              setChatSidebarOpenSmooth(true);
            }}
            onDismiss={dismissPresencePopup}
          />
        </div>
      )}

      <div
        style={{
          bottom: showFloatingCapsule
            ? `var(--ep-playbar-clearance, ${fullWidthPlayBar ? "124px" : "140px"})`
            : "24px",
        }}
        className={`pointer-events-none absolute ${
          edgeRailVisible && effectiveEdgeTabMode === "pinned" ? "end-14" : "end-6"
        } z-40 flex flex-col items-end gap-2 transition-[bottom,inset-inline-end] duration-300`}
      >
        <FloatingPollPill
          inline
          chatOpen={chatSidebarOpen}
          popoverOpen={panelOpen}
          miniMode={miniMode}
          chromeVisible={showFloatingCapsule}
          onOpenChat={() => {
            useFriendsStore.getState().setSidebarMode("party");
            setChatSidebarOpenSmooth(true);
          }}
        />
        <SkipIntroOverlay
          inline
          popoverOpen={popover.mounted}
          lockedForLocalUser={introLockedNow}
          chromeVisible={showFloatingCapsule}
        />
        <NextEpisodeOverlay
          inline
          popoverOpen={popover.mounted}
          lockedForLocalUser={introLockedNow}
          chromeVisible={showFloatingCapsule}
          onNextEpisode={handleOutroNextEpisode}
        />
      </div>

      <WatchRoomStageSpeakers
        offsetBelowTitleCard={!miniMode && !lobbyStageActive && Boolean(episodeTitleCard)}
        enabled={
          Boolean(roomCode) &&
          voiceEnabled &&
          voiceJoined &&
          !effectiveChatSidebarOpen &&
          !(panelOpen && sideTab === "room") &&
          (isFullscreen || chromeIdle)
        }
        localUsername={effectiveUserNow}
        localAvatarId={avatarId}
        peerAvatars={peerAvatars}
      />

      {/* Liquid Glass right-edge Chat tab (hover-reveal, always-visible, or off via Settings) */}
      {roomCode &&
        effectiveEdgeTabMode !== "off" &&
        !edgeRailHiddenDuringFloatingExit && (
          <div
            onMouseEnter={() => {
              if (effectiveEdgeTabMode === "hover") setEdgeTabHovered(true);
            }}
            onMouseLeave={() => {
              if (effectiveEdgeTabMode === "hover") setEdgeTabHovered(false);
            }}
            style={
              chatSidebarOpen && !chatDocked
                ? { right: `${effectiveChatWidth}px` }
                : undefined
            }
            className={`absolute top-1/2 -translate-y-1/2 h-44 flex items-center justify-end ${
              chatSidebarOpen && !chatDocked ? "z-[41]" : "right-0 z-[36]"
            } ${
              effectiveEdgeTabMode === "hover" && !chatResizing ? "w-14" : "pointer-events-none"
            }`}
          >
            <GlassHoverTip
              label={
                chatSidebarOpen
                  ? isAr
                    ? "إغلاق دردشة الغرفة"
                    : "Close Party Chat"
                  : isAr
                    ? "فتح دردشة الغرفة"
                    : "Open Party Chat"
              }
              detail="C"
              placement="top"
            >
              <button
                type="button"
                data-glass-region="true"
                data-open={chatSidebarOpen ? "true" : "false"}
                aria-expanded={chatSidebarOpen}
                onClick={() => {
                  setEdgeTabHovered(false);
                  wakeChrome();
                  setChatSidebarOpenSmooth(!chatSidebarOpen);
                }}
                aria-label={
                  chatSidebarOpen
                    ? isAr
                      ? "إغلاق دردشة الغرفة"
                      : "Close Party Chat"
                    : isAr
                      ? "فتح دردشة الغرفة"
                      : "Open Party Chat"
                }
                className={`ep-chat-edge-rail pointer-events-auto relative flex flex-col items-center justify-center cursor-pointer ${
                  chatEdgeTabShape === "circle"
                    ? "ep-chat-edge-rail--circle w-10 h-10 rounded-full mr-3"
                    : "w-[26px] min-h-[54px] rounded-l-[14px] py-3 px-1"
                } ${
                  edgeRailVisible
                    ? "translate-x-0 scale-100 opacity-100"
                    : "translate-x-[calc(100%+16px)] scale-95 opacity-0 pointer-events-none"
                }`}
              >
                <AppChevronIcon direction="left" size={16} className="text-white/90 shrink-0" />
                {!chatSidebarOpen && unreadChatCount > 0 ? (
                  <span
                    className={
                      chatEdgeTabShape === "circle"
                        ? "absolute -top-1 -left-1 min-w-[17px] h-[17px] px-1 rounded-full bg-accent text-[9.5px] font-semibold text-white flex items-center justify-center num leading-none shadow-sm"
                        : "absolute -top-1.5 -left-1.5 min-w-[16px] h-4 px-1 rounded-full bg-accent text-[9.5px] font-semibold text-white flex items-center justify-center num leading-none shadow-sm"
                    }
                  >
                    {unreadChatCount > 9 ? "9+" : unreadChatCount}
                  </span>
                ) : !chatSidebarOpen ? (
                  <ChatEdgeVoiceDot chatEdgeTabShape={chatEdgeTabShape} />
                ) : null}
              </button>
            </GlassHoverTip>
          </div>
        )}

      <div className="absolute bottom-0 inset-x-0 z-30 pointer-events-none">
        <TransportBar
          visible={showFloatingCapsule && !lobbyStageActive && !lobbyStagePresence.mounted}
          activeTab={panelOpen ? sideTab : null}
          chatOpen={chatSidebarOpen}
          onToggleTab={handleToggleCapsuleTab}
          onToggleChat={toggleChatSidebar}
          onCloseDrawer={() => setPanelOpen(false)}
          onChooseFile={() => void handleChooseFile()}
          onLeaveRoom={handleLeaveRoom}
          onWatchStream={() => void handleWatchActiveStream()}
          onRequestStream={
            !activeStream && streamRole === "idle" && !selectedFilePath && peerHasMedia
              ? () => void handleRequestStream()
              : undefined
          }
          onToggleFullscreen={toggleFullscreen}
          onPrevEpisode={handlePrevEpisode}
          onNextEpisode={handleNextEpisode}
          onBarHoverChange={handleBarHoverChange}
          drawerTabs={null}
          expandedDrawer={null}
        />
      </div>
      {!showFloatingCapsule && (
        <div
          onMouseEnter={wakeChrome}
          onMouseMove={wakeChrome}
          onClick={wakeChrome}
          className={`absolute bottom-0 inset-x-0 z-20 cursor-pointer ${
            fullWidthPlayBar || isFullscreen ? "h-5" : "h-3"
          }`}
        />
      )}
      </div>

      {chatSidebarPresence.mounted && (
        <ChatSidebar
          docked={chatDocked}
          exiting={chatSidebarPresence.exiting}
          width={effectiveChatWidth}
          topChromeOffset={!isFullscreen}
          suppressVoiceLounge={lobbyStageActive}
          suppressStreamInvite={Boolean(lobbyStageActive || (!loaded && !playerError))}
          soloFriendsOnly={!roomCode}
          onClose={() => {
            if (roomCode) {
              setChatSidebarOpenSmooth(false);
            } else {
              setSoloLoungeOpen(false);
            }
          }}
          onLeaveRoom={handleLeavePartyFromLounge}
          onSeekToTimestamp={handleSeekToChatTimestamp}
          onResizingChange={setChatResizing}
          onDockTransitionEnd={() => finishChatLayoutTransition()}
          onWatchStream={() => handleWatchActiveStream()}
          onLeaveStream={() => handleLeaveActiveStream()}
        />
      )}

      <ContextMenu
        position={contextMenu}
        entries={contextMenuEntries}
        onClose={() => setContextMenu(null)}
      />

      {elevateNotificationStrip && <NotificationStrip belowTitleBar />}
      {(settingsOpen || settingsEverOpened) && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            onClose={closeSettings}
            onApplyServerConfig={(endpoint, password) => connectRoom(endpoint, password)}
          />
        </Suspense>
      )}
      {(shortcutsOpen || shortcutsEverOpened) && (
        <ShortcutsModal open={shortcutsOpen} onClose={closeShortcuts} />
      )}
    </div>
  );
}
