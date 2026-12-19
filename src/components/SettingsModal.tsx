import {
  AppAppearanceCategoryIcon,
  AppBellStatusIcon,
  AppCheckIcon,
  AppChevronIcon,
  AppCloseIcon,
  AppDiscordBrandIcon,
  AppDownloadIcon,
  AppHeadphonesIcon,
  AppKeyboardIcon,
  AppLinkedDevicesIcon,
  AppLogsIcon,
  AppMicIcon,
  AppPartyPrivacyCategoryIcon,
  AppPlaybackCategoryIcon,
  AppProfileCategoryIcon,
  AppResetIcon,
  AppSlidersIcon,
  AppSpeakerVolumeIcon,
  AppStorageCategoryIcon,
  AppVoiceCategoryIcon,
  AppVoiceWaveIcon,
  AppWrenchIcon,
} from "./ui/AppIcons";
import { PlayerPauseIcon, PlayerTrashIcon } from "./ui/PlayerIcons";
import { MenuEncodingIcon } from "./ui/MenuIcons";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clearLocalMatchCache } from "../hooks/usePartyFileMismatch";
import { isDesktop, safeInvoke } from "../lib/bridge";
import { isTelemetryEnabled, setTelemetryEnabled } from "../lib/telemetry";
import { presenceRpc } from "../lib/presence";
import {
  clearAllChatHistory,
  deleteChatHistoryRoom,
  listChatHistoryRooms,
  type ChatRoomStorageInfo,
} from "../lib/chatHistory";
import {
  applyBackupEnvelope,
  buildBackupEnvelopeJson,
  parseAndValidateBackup,
  type BackupPreviewSummary,
} from "../lib/dataBackup";
import { getLogsSnapshot, type LogEntry } from "../lib/logger";
import { mpvSetSubStyle, safeMpvCall, setAllowNetworkShares } from "../lib/mpv";
import {
  storageClearCache,
  storageCreateSnapshot,
  storageExportBackup,
  storageGetStats,
  storageImportBackup,
  storageOpenUserdataFolder,
  storageReadSnapshot,
  storageSetThumbCapMb,
  type StorageStats,
} from "../lib/storageBridge";
import {
  readLinkedAccount,
  runOAuthAccountAction,
  syncLinkedAccountBackup,
  unlinkLinkedAccount,
  type LinkedAccountInfo,
  type OAuthProvider,
} from "../lib/oauthRecovery";
import { clearThumbnailCache } from "../lib/thumbnails";
import { CLOUD_ENDPOINT } from "../lib/syncStatusDisplay";
import { playSoundCue } from "../lib/soundEffects";
import { createLeadingTrailingThrottle } from "../lib/throttle";
import {
  formatBytesCompact,
  formatTransferSpeed,
  parseReleaseNotes,
} from "../lib/updater";
import {
  DEFAULT_PLAY_BAR_OPACITY,
  useAppStore,
  type AutoFetchSubtitleMode,
  type ChatEdgeTabMode,
  type ChatEdgeTabShape,
  type ChatImageMode,
  type ChatImageRetention,
  type ChatTriggerPlacement,
  type OutroNextMode,
  type PartyAutoOpenMode,
  type SettingsTab,
  type SkipIntroMode,
} from "../store/useAppStore";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../lib/useModalFocusTrap";
import { useNotificationStore } from "../store/useNotificationStore";
import { useNotificationPrefsStore } from "../store/useNotificationPrefsStore";
import { formatUserError } from "../lib/errors";
import { usePlayerStore } from "../store/usePlayerStore";
import { useRecentRoomsStore } from "../store/useRecentRoomsStore";
import { useResumeStore } from "../store/useResumeStore";
import { useSeriesProgressStore } from "../store/useSeriesProgressStore";
import {
  buildSubStyleParams,
  PREFERRED_SUBTITLE_LANG_OPTIONS,
  useSubtitleStore,
} from "../store/useSubtitleStore";
import { useUpdaterStore } from "../store/useUpdaterStore";
import {
  acquireMicMonitorSurface,
  domEventModifiersMask,
  domEventToWindowsVk,
  formatVoiceHotkey,
  onVoiceCalibration,
  onVoiceDevicesChanged,
  onVoiceDiagnosticCaptureFinished,
  onVoiceLevel,
  releaseMicMonitorSurface,
  validateVoiceHotkey,
  voiceGetDiagnostics,
  voiceGetReport,
  voiceListDevices,
  voiceStartCalibration,
  voiceStartDiagnosticCapture,
  voiceStartMicMonitor,
  voiceStopDiagnosticCapture,
  voiceStopMicMonitor,
  type VoiceDiagnosticsDto,
  type VoiceDuckingMode,
  type VoiceEngineMode,
  type VoiceInputMode,
  type VoiceNoiseMode,
} from "../lib/voice";
import { useVoiceStore } from "../store/useVoiceStore";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { formatRoomCodeDisplay } from "./HomeScreen";
import { Button } from "./ui/Button";
import { EpilodSpinner } from "./ui/EpilodSpinner";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { GlassSwitch, GlassSwitchTrack } from "./ui/GlassSwitch";
import { AvatarPicker, ProfileAvatar } from "./ui/ProfileAvatar";
import { Scrubber } from "./ui/Scrubber";
import { SegmentedTabs } from "./ui/SegmentedTabs";
import { SelectMenu } from "./ui/SelectMenu";
import { TextField } from "./ui/TextField";

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onApplyServerConfig?: (endpoint: string, password: string) => void;
}

const PRIMARY_NAV: ReadonlyArray<{ value: SettingsTab; label: string }> = [
  { value: "profile", label: "Profile" },
  { value: "appearance", label: "Appearance" },
  { value: "playback", label: "Playback" },
  { value: "party", label: "Party & Privacy" },
  { value: "notifications", label: "Notifications" },
  { value: "voice", label: "Voice & Audio" },
  { value: "storage", label: "Storage & Backup" },
  { value: "updates", label: "Updates" },
];

const ADVANCED_NAV: ReadonlyArray<{ value: SettingsTab; label: string }> = [
  { value: "server", label: "Connection & Server" },
  { value: "logs", label: "Diagnostics" },
];

const NAV_HEADINGS: Record<SettingsTab, string> = {
  profile: "Profile & Avatar",
  appearance: "Appearance & Motion",
  playback: "Playback & Subtitles",
  party: "Watch Party & Privacy",
  notifications: "Notifications",
  voice: "Voice & Audio",
  storage: "Storage & Backup",
  updates: "App Updates",
  server: "Connection & Shared Folders",
  logs: "Session Diagnostics",
};

function renderCategoryIcon(tabValue: SettingsTab, active: boolean) {
  switch (tabValue) {
    case "profile":
      return <AppProfileCategoryIcon size={16} active={active} className="shrink-0" />;
    case "appearance":
      return <AppAppearanceCategoryIcon size={16} active={active} className="shrink-0" />;
    case "playback":
      return <AppPlaybackCategoryIcon size={16} active={active} className="shrink-0" />;
    case "party":
      return <AppPartyPrivacyCategoryIcon size={16} active={active} className="shrink-0" />;
    case "notifications":
      return <AppBellStatusIcon size={16} className="shrink-0" />;
    case "voice":
      return <AppVoiceCategoryIcon size={16} active={active} className="shrink-0" />;
    case "storage":
      return <AppStorageCategoryIcon size={16} active={active} className="shrink-0" />;
    case "updates":
      return <AppDownloadIcon size={16} active={active} className="shrink-0" />;
    case "server":
      return <AppSlidersIcon size={16} active={active} className="shrink-0" />;
    case "logs":
      return <AppLogsIcon size={16} active={active} className="shrink-0" />;
  }
}

function InfoTipDot({ tip }: { tip: string }) {
  return (
    <GlassHoverTip label={tip}>
      <span
        aria-label={tip}
        onClick={(e) => e.stopPropagation()}
        className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-white/[0.08] text-[10px] font-semibold text-muted hover:bg-white/[0.15] hover:text-white transition-colors shrink-0 cursor-default"
      >
        ?
      </span>
    </GlassHoverTip>
  );
}

function ComfortSwitchRow({
  title,
  description,
  tip,
  checked,
  onChange,
  flush = false,
}: {
  title: string;
  description?: string;
  tip?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  flush?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`ep-menu-row ep-press w-full flex items-center justify-between gap-4 text-left cursor-pointer ${
        flush ? "px-2 py-1.5 -mx-2 rounded-xl" : "px-3 py-2.5"
      }`}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="text-[13px] font-medium text-white">{title}</span>
          {tip && <InfoTipDot tip={tip} />}
        </div>
        {description && (
          <div className="text-xs text-secondary leading-relaxed mt-0.5">{description}</div>
        )}
      </div>
      <GlassSwitchTrack checked={checked} size="md" />
    </button>
  );
}

const VoiceLevelMeter = memo(function VoiceLevelMeter({
  sensitivityDb,
  autoSensitivity = false,
}: {
  sensitivityDb: number;
  autoSensitivity?: boolean;
}) {
  const voiceLevelDb = useVoiceStore((s) => s.localLevelDb);
  const voiceGateOpen = useVoiceStore((s) => s.localGateOpen);
  return (
    <div className="space-y-1.5">
      {/* Live dBFS meter */}
      <div className="relative h-2 rounded-full bg-white/10 overflow-hidden">
        <div
          className={`h-full transition-[width] duration-75 ${
            voiceGateOpen ? "bg-ok" : "bg-white/35"
          }`}
          style={{
            width: `${Math.max(0, Math.min(100, ((voiceLevelDb + 75) / 75) * 100))}%`,
          }}
        />
        {!autoSensitivity && (
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-accent-soft"
            style={{
              left: `${Math.max(0, Math.min(100, ((sensitivityDb + 75) / 75) * 100))}%`,
            }}
          />
        )}
      </div>

      <div className="flex items-center justify-between text-[11px] text-secondary">
        <span>
          {autoSensitivity
            ? "Auto-adjusting to your room"
            : `Manual threshold: ${sensitivityDb} dB`}
        </span>
        <span className={voiceGateOpen ? "text-ok font-medium" : "text-muted"}>
          {voiceGateOpen ? "Speaking" : "Quiet"}
          {!autoSensitivity && ` (${Math.round(voiceLevelDb)} dB)`}
        </span>
      </div>
    </div>
  );
});

export function SettingsModal({ open, onClose, onApplyServerConfig }: SettingsModalProps) {
  const rawTab = useAppStore((s) => s.settingsTab);
  const tab: SettingsTab = (rawTab as string) === "prefs" ? "profile" : rawTab;
  const setTab = useAppStore((s) => s.setSettingsTab);

  const username = useAppStore((s) => s.username);
  const avatarId = useAppStore((s) => s.avatarId);
  const serverEndpoint = useAppStore((s) => s.serverEndpoint);
  const serverPassword = useAppStore((s) => s.serverPassword);
  const allowNetworkShares = useAppStore((s) => s.allowNetworkShares);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const hashFilenames = useAppStore((s) => s.hashFilenames);
  const partyAutoOpenMedia = useAppStore((s) => s.partyAutoOpenMedia);
  const autoFixFileMismatch = useAppStore((s) => s.autoFixFileMismatch);
  const rememberPlaybackPosition = useAppStore((s) => s.rememberPlaybackPosition);
  const seekbarThumbnails = useAppStore((s) => s.seekbarThumbnails);
  const thumbCacheCapMb = useAppStore((s) => s.thumbCacheCapMb);
  const outroRatingEnabled = useAppStore((s) => s.outroRatingEnabled);
  const trackWatchedEpisodes = useAppStore((s) => s.trackWatchedEpisodes);
  const fixArabicPunctuation = useAppStore((s) => s.fixArabicPunctuation);
  const globalShortcutsEnabled = useAppStore((s) => s.globalShortcutsEnabled);
  const osdEnabled = useAppStore((s) => s.osdEnabled);
  const startWhenAllReady = useAppStore((s) => s.startWhenAllReady);
  const pauseOnPeerDisconnect = useAppStore((s) => s.pauseOnPeerDisconnect);
  const reducedMotion = useAppStore((s) => s.reducedMotion);
  const lowPowerMode = useAppStore((s) => s.lowPowerMode);
  const soundEffectsEnabled = useAppStore((s) => s.soundEffectsEnabled);
  const skipIntroMode = useAppStore((s) => s.skipIntroMode);
  const outroNextMode = useAppStore((s) => s.outroNextMode);
  const autoFetchSubtitles = useAppStore((s) => s.autoFetchSubtitles);
  const preferredSubtitleLangs = useAppStore((s) => s.preferredSubtitleLangs);
  const openSubtitlesApiKey = useAppStore((s) => s.openSubtitlesApiKey);
  const reactionsEnabled = useAppStore((s) => s.reactionsEnabled);
  const chatPeeksEnabled = useAppStore((s) => s.chatPeeksEnabled);
  const chatTriggerPlacement = useAppStore((s) => s.chatTriggerPlacement);
  const chatEdgeTabMode = useAppStore((s) => s.chatEdgeTabMode);
  const chatEdgeTabShape = useAppStore((s) => s.chatEdgeTabShape);
  const chatImageMode = useAppStore((s) => s.chatImageMode);
  const chatImageRetention = useAppStore((s) => s.chatImageRetention);
  const saveChatHistory = useAppStore((s) => s.saveChatHistory);
  const fullWidthPlayBar = useAppStore((s) => s.fullWidthPlayBar);
  const playBarOpacity = useAppStore((s) => s.playBarOpacity);
  const autoCheckUpdates = useAppStore((s) => s.autoCheckUpdates);
  const autoDownloadUpdates = useAppStore((s) => s.autoDownloadUpdates);
  const notifPrefs = useNotificationPrefsStore((s) => s.prefs);
  const setNotifPref = useNotificationPrefsStore((s) => s.setPref);
  const resetNotifPrefs = useNotificationPrefsStore((s) => s.resetDefaults);

  const setUsernameDraft = useAppStore((s) => s.setUsernameDraft);
  const commitUsername = useAppStore((s) => s.commitUsername);
  const setAvatarId = useAppStore((s) => s.setAvatarId);
  const [avatarStudioOpen, setAvatarStudioOpen] = useState(false);
  const [telemetryEnabled, setTelemetryEnabledState] = useState<boolean>(() => isTelemetryEnabled());
  const setServerEndpoint = useAppStore((s) => s.setServerEndpoint);
  const setServerPassword = useAppStore((s) => s.setServerPassword);
  const setStoreAllowShares = useAppStore((s) => s.setAllowNetworkShares);
  const setHideParticipants = useAppStore((s) => s.setHideParticipants);
  const setHashFilenames = useAppStore((s) => s.setHashFilenames);
  const setPartyAutoOpenMedia = useAppStore((s) => s.setPartyAutoOpenMedia);
  const setAutoFixFileMismatch = useAppStore((s) => s.setAutoFixFileMismatch);
  const setRememberPlaybackPosition = useAppStore((s) => s.setRememberPlaybackPosition);
  const setSeekbarThumbnails = useAppStore((s) => s.setSeekbarThumbnails);
  const setThumbCacheCapMb = useAppStore((s) => s.setThumbCacheCapMb);
  const setOutroRatingEnabled = useAppStore((s) => s.setOutroRatingEnabled);
  const setTrackWatchedEpisodes = useAppStore((s) => s.setTrackWatchedEpisodes);
  const setFixArabicPunctuation = useAppStore((s) => s.setFixArabicPunctuation);
  const setGlobalShortcutsEnabled = useAppStore((s) => s.setGlobalShortcutsEnabled);
  const setOsdEnabled = useAppStore((s) => s.setOsdEnabled);
  const setStartWhenAllReady = useAppStore((s) => s.setStartWhenAllReady);
  const setPauseOnPeerDisconnect = useAppStore((s) => s.setPauseOnPeerDisconnect);
  const setReducedMotion = useAppStore((s) => s.setReducedMotion);
  const setLowPowerMode = useAppStore((s) => s.setLowPowerMode);
  const setSoundEffectsEnabled = useAppStore((s) => s.setSoundEffectsEnabled);
  const setSkipIntroMode = useAppStore((s) => s.setSkipIntroMode);
  const setOutroNextMode = useAppStore((s) => s.setOutroNextMode);
  const setAutoFetchSubtitles = useAppStore((s) => s.setAutoFetchSubtitles);
  const setPreferredSubtitleLangs = useAppStore((s) => s.setPreferredSubtitleLangs);
  const setOpenSubtitlesApiKey = useAppStore((s) => s.setOpenSubtitlesApiKey);
  const setReactionsEnabled = useAppStore((s) => s.setReactionsEnabled);
  const setChatPeeksEnabled = useAppStore((s) => s.setChatPeeksEnabled);
  const setChatTriggerPlacement = useAppStore((s) => s.setChatTriggerPlacement);
  const setChatEdgeTabMode = useAppStore((s) => s.setChatEdgeTabMode);
  const setChatEdgeTabShape = useAppStore((s) => s.setChatEdgeTabShape);
  const setChatImageMode = useAppStore((s) => s.setChatImageMode);
  const setChatImageRetention = useAppStore((s) => s.setChatImageRetention);
  const setSaveChatHistory = useAppStore((s) => s.setSaveChatHistory);
  const recentRooms = useRecentRoomsStore((s) => s.rooms);
  const setFullWidthPlayBar = useAppStore((s) => s.setFullWidthPlayBar);
  const setPlayBarOpacity = useAppStore((s) => s.setPlayBarOpacity);
  const setAutoCheckUpdates = useAppStore((s) => s.setAutoCheckUpdates);
  const setAutoDownloadUpdates = useAppStore((s) => s.setAutoDownloadUpdates);
  const customLibraryFolders = useAppStore((s) => s.customLibraryFolders);
  const addCustomLibraryFolder = useAppStore((s) => s.addCustomLibraryFolder);
  const removeCustomLibraryFolder = useAppStore((s) => s.removeCustomLibraryFolder);
  const boldSubtitles = useSubtitleStore((s) => s.bold);
  const setBoldSubtitles = useSubtitleStore((s) => s.setBold);
  const overrideAssStyle = useSubtitleStore((s) => s.overrideAssStyle);
  const setOverrideAssStyle = useSubtitleStore((s) => s.setOverrideAssStyle);
  const subPos = useSubtitleStore((s) => s.pos);
  const setSubPos = useSubtitleStore((s) => s.setPos);
  const throttledApplySubStyle = useMemo(
    () =>
      createLeadingTrailingThrottle(() => {
        if (usePlayerStore.getState().loaded) {
          safeMpvCall(
            mpvSetSubStyle(buildSubStyleParams(useSubtitleStore.getState())),
            "settings:mpvSetSubStyle",
          );
        }
      }, 60),
    [],
  );
  useEffect(() => () => throttledApplySubStyle.cancel(), [throttledApplySubStyle]);
  const pushNote = useNotificationStore((s) => s.push);

  const updateStatus = useUpdaterStore((s) => s.status);
  const updateProgress = useUpdaterStore((s) => s.progress);
  const isCheckingUpdates = useUpdaterStore((s) => s.isChecking);
  const isDownloadingUpdate = useUpdaterStore((s) => s.isDownloading);
  const isUpdatePaused = useUpdaterStore((s) => s.isPaused);
  const isApplyingUpdate = useUpdaterStore((s) => s.isApplying);
  const updateError = useUpdaterStore((s) => s.error);
  const initUpdater = useUpdaterStore((s) => s.init);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const startUpdateDownload = useUpdaterStore((s) => s.startDownload);
  const cancelUpdateDownload = useUpdaterStore((s) => s.cancelDownload);
  const applyAndRestartUpdate = useUpdaterStore((s) => s.applyAndRestart);

  const [passwordDraft, setPasswordDraft] = useState(serverPassword);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [playbackAdvancedOpen, setPlaybackAdvancedOpen] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logsPath, setLogsPath] = useState<string | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [historyCleared, setHistoryCleared] = useState(false);
  const [reportCopied, setReportCopied] = useState(false);
  const historyTimerRef = useRef<number | null>(null);
  const reportCopyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
      if (reportCopyTimerRef.current !== null) window.clearTimeout(reportCopyTimerRef.current);
    };
  }, []);

  const voiceEnabled = useVoiceStore((s) => s.voiceEnabled);
  const voiceInputDevice = useVoiceStore((s) => s.inputDevice);
  const voiceOutputDevice = useVoiceStore((s) => s.outputDevice);
  const voiceInputMode = useVoiceStore((s) => s.inputMode);
  const voicePttVk = useVoiceStore((s) => s.pttVk);
  const voicePttMod = useVoiceStore((s) => s.pttMod);
  const voiceMuteVk = useVoiceStore((s) => s.muteVk);
  const voiceMuteMod = useVoiceStore((s) => s.muteMod);
  const voiceDeafenVk = useVoiceStore((s) => s.deafenVk);
  const voiceDeafenMod = useVoiceStore((s) => s.deafenMod);
  const voiceHotkeyScope = useVoiceStore((s) => s.hotkeyScope);
  const voiceSensitivityDb = useVoiceStore((s) => s.sensitivityDb);
  const voiceAutoSensitivity = useVoiceStore((s) => s.autoSensitivity);
  const voiceNoiseMode = useVoiceStore((s) => s.noiseMode);
  const voiceNoisyRoomMode = useVoiceStore((s) => s.noisyRoomMode);
  const voiceDuckingMode = useVoiceStore((s) => s.duckingMode);
  const voiceEchoGuard = useVoiceStore((s) => s.echoGuardEnabled);
  const voiceEngineMode = useVoiceStore((s) => s.engineMode);
  const voiceUseWindowsCommAec = useVoiceStore((s) => s.useWindowsCommAec);
  const voiceAllowRelayForOthers = useVoiceStore((s) => s.allowRelayForOthers);
  const voiceAllowRelayedVoice = useVoiceStore((s) => s.allowRelayedVoice);
  const voiceDataSaverMode = useVoiceStore((s) => s.dataSaverMode);
  const voiceMasterVolume = useVoiceStore((s) => s.masterVolume);
  const voiceDevices = useVoiceStore((s) => s.devices);
  const voiceJoined = useVoiceStore((s) => s.joined);
  const voiceMicTestActive = useVoiceStore((s) => s.micTestActive);
  const voiceCalibration = useVoiceStore((s) => s.calibration);
  const setVoiceCalibration = useVoiceStore((s) => s.setCalibration);
  const voiceSpeakerLeak = useVoiceStore((s) => s.speakerLeakDetected);
  const voiceBtHfpDropped = useVoiceStore((s) => s.bluetoothHfpDropped);
  const voiceStreamStatus = useVoiceStore((s) => s.streamStatus);
  const voiceStreamError = useVoiceStore((s) => s.streamError);
  const updateVoiceConfig = useVoiceStore((s) => s.updateConfig);
  const setVoiceDevices = useVoiceStore((s) => s.setDevices);
  const setVoiceMicTestActive = useVoiceStore((s) => s.setMicTestActive);
  const voiceDiagRecording = useVoiceStore((s) => s.diagCaptureRecording);
  const voiceDiagResult = useVoiceStore((s) => s.diagCaptureResult);
  const setVoiceDiagRecording = useVoiceStore((s) => s.setDiagCaptureRecording);
  const setVoiceDiagResult = useVoiceStore((s) => s.setDiagCaptureResult);
  const [diagBusy, setDiagBusy] = useState(false);
  const [capturingBind, setCapturingBind] = useState<"ptt" | "mute" | "deafen" | null>(null);
  const [hotkeyMessage, setHotkeyMessage] = useState<{ kind: "error" | "warn"; text: string } | null>(
    null,
  );
  const [voiceDiag, setVoiceDiag] = useState<VoiceDiagnosticsDto | null>(null);
  const [voiceAdvancedOpen, setVoiceAdvancedOpen] = useState(false);
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [chatHistoryRooms, setChatHistoryRooms] = useState<ChatRoomStorageInfo[]>([]);
  const [confirmClearAllChats, setConfirmClearAllChats] = useState(false);
  const [chatRoomsExpanded, setChatRoomsExpanded] = useState(false);
  const [cacheDetailsExpanded, setCacheDetailsExpanded] = useState(false);
  const [snapshotsExpanded, setSnapshotsExpanded] = useState(false);
  const [storageLoading, setStorageLoading] = useState(false);
  const [storageBusyAction, setStorageBusyAction] = useState<string | null>(null);
  const [restoreMode, setRestoreMode] = useState<"merge" | "replace">("merge");
  const [pendingRestore, setPendingRestore] = useState<{
    summary: BackupPreviewSummary;
    sourceLabel: string;
  } | null>(null);
  const [linkedAccount, setLinkedAccount] = useState<LinkedAccountInfo | null>(() =>
    readLinkedAccount(),
  );
  const [oauthBusy, setOauthBusy] = useState<string | null>(null);
  const [oauthPassphrase, setOauthPassphrase] = useState("");
  const [oauthUnlinkForceAvailable, setOauthUnlinkForceAvailable] = useState(false);
  const [oauthConflict, setOauthConflict] = useState<{
    provider: OAuthProvider;
    displayHint: string;
  } | null>(null);
  const browserBackupInputRef = useRef<HTMLInputElement | null>(null);

  const refreshStorageStats = useCallback(async () => {
    setStorageLoading(true);
    try {
      const [stats, chatRooms] = await Promise.all([
        storageGetStats(thumbCacheCapMb),
        listChatHistoryRooms(),
      ]);
      setStorageStats(stats);
      setChatHistoryRooms(chatRooms);
    } catch {
      // Keep previous stats on transient failure
    } finally {
      setStorageLoading(false);
    }
  }, [thumbCacheCapMb]);

  useEffect(() => {
    if (open && tab === "storage") {
      void refreshStorageStats();
    } else if (!open) {
      setPendingRestore(null);
      setConfirmClearAllChats(false);
    }
  }, [open, tab, refreshStorageStats]);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const modalSheetRef = useRef<HTMLDivElement | null>(null);
  const navTrackRef = useRef<HTMLDivElement | null>(null);
  const navButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (contentScrollRef.current) {
      contentScrollRef.current.scrollTop = 0;
    }
  }, [tab]);
  const prevNavTabRef = useRef<SettingsTab>(tab);
  const [navIndicator, setNavIndicator] = useState<{ top: number; height: number; visible: boolean }>({
    top: 0,
    height: 0,
    visible: false,
  });
  const [navMorphing, setNavMorphing] = useState(false);
  const { mounted, exiting } = useAnimatedPresence(open, 200);
  useModalFocusTrap(open && !exiting, modalSheetRef);

  useLayoutEffect(() => {
    const wrap = navTrackRef.current;
    if (!wrap || !mounted) return;
    const isCollapsedTab = !advancedOpen && (tab === "server" || tab === "logs");
    const measure = () => {
      if (isCollapsedTab) {
        setNavIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const btn = navButtonRefs.current[tab];
      if (!btn || !wrap) return;
      if (btn.offsetHeight < 8) {
        setNavIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      let nextTop = 0;
      let el: HTMLElement | null = btn;
      while (el && el !== wrap) {
        nextTop += el.offsetTop;
        el = el.offsetParent as HTMLElement | null;
      }
      const nextHeight = Math.round(btn.offsetHeight);
      nextTop = Math.round(nextTop);
      setNavIndicator((prev) =>
        prev.top === nextTop && prev.height === nextHeight && prev.visible
          ? prev
          : { top: nextTop, height: nextHeight, visible: true },
      );
    };

    measure();
    const onResize = () => {
      window.requestAnimationFrame(measure);
    };
    window.addEventListener("resize", onResize);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    ro?.observe(wrap);
    if (modalSheetRef.current) ro?.observe(modalSheetRef.current);
    const activeBtn = navButtonRefs.current[tab];
    if (activeBtn) ro?.observe(activeBtn);
    const timer = window.setTimeout(measure, 320);
    return () => {
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
      window.clearTimeout(timer);
    };
  }, [tab, advancedOpen, mounted]);

  useEffect(() => {
    if (prevNavTabRef.current !== tab) {
      setNavMorphing(true);
      const timer = window.setTimeout(() => setNavMorphing(false), 210);
      prevNavTabRef.current = tab;
      return () => window.clearTimeout(timer);
    }
  }, [tab]);

  useEffect(() => {
    if (open) {
      setPasswordDraft(serverPassword);
      if (tab === "server" || tab === "logs") {
        setAdvancedOpen(true);
      }
      void initUpdater();
    }
  }, [open, serverEndpoint, serverPassword, initUpdater, tab]);

  const wasVoiceTabOpenRef = useRef(false);

  useEffect(() => {
    if (open && tab === "voice") {
      if (!wasVoiceTabOpenRef.current) {
        wasVoiceTabOpenRef.current = true;
        acquireMicMonitorSurface();
      }
      let active = true;
      let unlistenLevel: (() => void) | null = null;
      let unlistenCal: (() => void) | null = null;
      let unlistenDev: (() => void) | null = null;
      let unlistenDiagCap: (() => void) | null = null;
      void onVoiceLevel((lvl) => {
        if (active) {
          useVoiceStore
            .getState()
            .setLocalLevel(lvl.db, lvl.speechProb, lvl.gateOpen, lvl.speaking);
        }
      }).then((fn) => {
        if (active) unlistenLevel = fn;
        else fn();
      });
      void onVoiceDevicesChanged(() => {
        if (!active) return;
        const s = useVoiceStore.getState();
        void voiceListDevices(s.inputDevice, s.outputDevice)
          .then((d) => {
            if (active) setVoiceDevices(d);
          })
          .catch(() => undefined);
      }).then((fn) => {
        if (active) unlistenDev = fn;
        else fn();
      });
      void onVoiceCalibration((cal) => {
        if (!active) return;
        setVoiceCalibration(cal);
        if (cal.phase === "done" && typeof cal.recommendedDb === "number") {
          updateVoiceConfig({ sensitivityDb: Math.round(cal.recommendedDb), autoSensitivity: false });
          pushNote(
            "success",
            `Mic calibrated: threshold set to ${Math.round(cal.recommendedDb)} dB.`,
          );
        }
      }).then((fn) => {
        if (active) unlistenCal = fn;
        else fn();
      });
      void onVoiceDiagnosticCaptureFinished((res) => {
        if (!active) return;
        setVoiceDiagRecording(false);
        setVoiceDiagResult(res);
      }).then((fn) => {
        if (active) unlistenDiagCap = fn;
        else fn();
      });
      void voiceListDevices(voiceInputDevice, voiceOutputDevice)
        .then((d) => {
          if (active) setVoiceDevices(d);
        })
        .catch(() => undefined);
      if (voiceEnabled) {
        void voiceStartMicMonitor(useVoiceStore.getState().micTestActive).catch(() => undefined);
      }
      return () => {
        active = false;
        unlistenLevel?.();
        unlistenCal?.();
        unlistenDev?.();
        unlistenDiagCap?.();
      };
    } else if (wasVoiceTabOpenRef.current) {
      wasVoiceTabOpenRef.current = false;
      setCapturingBind(null);
      setHotkeyMessage(null);
      setVoiceCalibration(null);
      if (releaseMicMonitorSurface() === 0) {
        if (useVoiceStore.getState().micTestActive) {
          setVoiceMicTestActive(false);
        }
        void voiceStopMicMonitor().catch(() => undefined);
      }
    }
  }, [
    open,
    tab,
    voiceEnabled,
    voiceInputDevice,
    voiceOutputDevice,
    setVoiceDevices,
    setVoiceMicTestActive,
    setVoiceDiagRecording,
    setVoiceDiagResult,
    setVoiceCalibration,
    updateVoiceConfig,
    pushNote,
  ]);

  useEffect(() => {
    if (!open || tab !== "voice" || !voiceAdvancedOpen) return;
    let active = true;
    const pollDiag = () => {
      void voiceGetDiagnostics()
        .then((diag) => {
          if (active) setVoiceDiag(diag);
        })
        .catch(() => undefined);
    };
    pollDiag();
    const iv = window.setInterval(pollDiag, 1000);
    return () => {
      active = false;
      window.clearInterval(iv);
    };
  }, [open, tab, voiceAdvancedOpen]);

  useEffect(() => {
    return () => {
      if (wasVoiceTabOpenRef.current) {
        wasVoiceTabOpenRef.current = false;
        if (releaseMicMonitorSurface() === 0) {
          if (useVoiceStore.getState().micTestActive) {
            setVoiceMicTestActive(false);
          }
          void voiceStopMicMonitor().catch(() => undefined);
        }
      }
    };
  }, [setVoiceMicTestActive]);

  useEffect(() => {
    if (!capturingBind) return;
    const applyBind = (vk: number, mod: number) => {
      const check = validateVoiceHotkey(vk, mod, voiceHotkeyScope);
      if (!check.valid) {
        setHotkeyMessage({ kind: "error", text: check.reason ?? "Invalid hotkey." });
        return;
      }
      setHotkeyMessage(
        check.warning ? { kind: "warn", text: check.warning } : null,
      );
      if (capturingBind === "ptt") updateVoiceConfig({ pttVk: vk, pttMod: mod });
      else if (capturingBind === "mute") updateVoiceConfig({ muteVk: vk, muteMod: mod });
      else updateVoiceConfig({ deafenVk: vk, deafenMod: mod });
      setCapturingBind(null);
    };
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setCapturingBind(null);
        setHotkeyMessage(null);
        return;
      }
      if (e.key === "Control" || e.key === "Alt" || e.key === "Shift" || e.key === "Meta") {
        return; // Wait for primary key after modifier press
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        setHotkeyMessage(null);
        if (capturingBind === "ptt") updateVoiceConfig({ pttVk: 0, pttMod: 0 });
        else if (capturingBind === "mute") updateVoiceConfig({ muteVk: 0, muteMod: 0 });
        else updateVoiceConfig({ deafenVk: 0, deafenMod: 0 });
        setCapturingBind(null);
        return;
      }
      const vk = domEventToWindowsVk(e);
      if (vk) {
        applyBind(vk, domEventModifiersMask(e));
      }
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
        const vk = e.button === 3 ? 0x05 : 0x06;
        applyBind(vk, domEventModifiersMask(e));
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onMouse, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onMouse, true);
    };
  }, [capturingBind, voiceHotkeyScope, updateVoiceConfig]);

  useEffect(() => {
    if (!open || exiting || capturingBind) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (useAppStore.getState().shortcutsOpen) return;
      if (document.querySelector('[role="listbox"], [role="menu"]')) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, exiting, capturingBind, onClose]);

  const loadLogs = async () => {
    setLogsLoading(true);
    try {
      const snap = await getLogsSnapshot(150);
      setLogs(snap.entries);
      setLogsPath(snap.logFilePath ?? null);
    } finally {
      setLogsLoading(false);
    }
  };

  useEffect(() => {
    if (open && tab === "logs") {
      void loadLogs();
    }
  }, [open, tab]);

  const availableRelease = updateStatus?.availableRelease ?? null;
  const releaseNoteItems = useMemo(
    () => parseReleaseNotes(availableRelease?.notes),
    [availableRelease?.notes],
  );

  if (!mounted) return null;

  const handleSaveServer = () => {
    setServerEndpoint(CLOUD_ENDPOINT);
    setServerPassword(passwordDraft);
    onApplyServerConfig?.(CLOUD_ENDPOINT, passwordDraft);
    pushNote("success", "Room password updated.");
    onClose();
  };

  const availability = updateStatus?.availability ?? "upToDate";
  const progressFraction = Math.min(1, Math.max(0, (updateProgress?.percent ?? 0) / 100));
  const lastCheckedLabel = updateStatus?.checkedAtUnix
    ? new Date(updateStatus.checkedAtUnix * 1000).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Preferences"
    >
      {/* Sibling backdrop scrim so Blink/WebView2 composites .ep-glass-sheet backdrop-filter without nesting into a parent backdrop root. */}
      <div
        aria-hidden="true"
        onClick={() => {
          if (!exiting) onClose();
        }}
        className={`ep-modal-backdrop ${
          exiting ? "anim-backdrop-out pointer-events-none" : "anim-backdrop-in"
        } fixed inset-0`}
      />
      <div
        ref={modalSheetRef}
        tabIndex={-1}
        className={`ep-glass-sheet ep-settings-sheet ${
          exiting ? "anim-modal-out" : "anim-modal-in"
        } relative z-10 w-full max-w-[696px] h-[548px] max-h-[86vh] rounded-[28px] overflow-hidden grid grid-cols-12 focus:outline-none`}
      >
        {/* Left Navigation Rail — clean smoked-obsidian frosted glass pane */}
        <aside className="col-span-4 ep-settings-sidebar flex flex-col min-h-0 min-w-0 overflow-hidden">
          <div
            ref={navTrackRef}
            onTransitionEnd={(e) => {
              if (e.target === e.currentTarget) return;
              const btn = navButtonRefs.current[tab];
              const wrap = navTrackRef.current;
              const isCollapsedTab = !advancedOpen && (tab === "server" || tab === "logs");
              if (!btn || !wrap || isCollapsedTab) return;
              if (btn.offsetHeight >= 8) {
                let nextTop = 0;
                let el: HTMLElement | null = btn;
                while (el && el !== wrap) {
                  nextTop += el.offsetTop;
                  el = el.offsetParent as HTMLElement | null;
                }
                nextTop = Math.round(nextTop);
                const nextHeight = Math.round(btn.offsetHeight);
                setNavIndicator((prev) =>
                  prev.top === nextTop && prev.height === nextHeight && prev.visible
                    ? prev
                    : { top: nextTop, height: nextHeight, visible: true },
                );
              }
            }}
            className="ep-settings-scroll relative z-10 flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 py-3 my-1 flex flex-col justify-between gap-3"
          >
            {navIndicator.height > 0 && (
              <span
                aria-hidden="true"
                data-morphing={navMorphing ? "true" : undefined}
                className={`ep-droplet-indicator ep-droplet-nav pointer-events-none absolute left-4 right-4 top-0 rounded-[13px] ${
                  navIndicator.visible ? "opacity-100" : "opacity-0"
                }`}
                style={{
                  height: `${navIndicator.height}px`,
                  transform: `translateY(${navIndicator.top}px)${
                    navMorphing ? " scaleY(1.06) scaleX(0.97)" : ""
                  }`,
                }}
              />
            )}
            <div className="relative z-10 space-y-3">
              <div className="px-3 pt-1 flex items-center justify-between">
                <h2 className="text-sm font-semibold tracking-tight text-white">Preferences</h2>
              </div>

              <nav className="space-y-1" aria-label="Preference sections">
                {PRIMARY_NAV.map((item) => {
                  const active = tab === item.value;
                  return (
                    <button
                      key={item.value}
                      ref={(el) => {
                        navButtonRefs.current[item.value] = el;
                      }}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => setTab(item.value)}
                      className={`ep-menu-row ep-press relative z-10 w-full px-3 py-2 flex items-center gap-2.5 text-left text-xs cursor-pointer ${
                        active ? "text-white font-semibold" : "text-secondary hover:text-white"
                      }`}
                    >
                      {renderCategoryIcon(item.value, active)}
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Tucked-away Advanced section */}
            <div className="relative z-10 space-y-1">
              <button
                type="button"
                onClick={() => setAdvancedOpen((o) => !o)}
                className="ep-press w-full px-3 py-1.5 flex items-center justify-between text-[11px] font-medium text-muted hover:text-secondary cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AppWrenchIcon size={13} active={advancedOpen} />
                  Advanced
                </span>
                <AppChevronIcon
                  direction="down"
                  size={12}
                  className={`transition-transform duration-200 ${
                    advancedOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              <AnimatedCollapse open={advancedOpen} durationMs={200} innerClassName="space-y-1 pt-1">
                {ADVANCED_NAV.map((item) => {
                  const active = tab === item.value;
                  return (
                    <button
                      key={item.value}
                      ref={(el) => {
                        navButtonRefs.current[item.value] = el;
                      }}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => setTab(item.value)}
                      className={`ep-menu-row ep-press relative z-10 w-full px-3 py-2 flex items-center gap-2.5 text-left text-xs cursor-pointer ${
                        active ? "text-white font-semibold" : "text-muted hover:text-white"
                      }`}
                    >
                      {renderCategoryIcon(item.value, active)}
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </AnimatedCollapse>

              <button
                type="button"
                onClick={() => useAppStore.getState().openShortcuts()}
                className="ep-menu-row ep-press w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-[11px] font-medium text-muted hover:text-secondary cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <AppKeyboardIcon size={13} className="shrink-0" />
                  <span className="truncate">Shortcuts</span>
                </span>
                <kbd className="px-1.5 py-0.5 rounded bg-white/[0.08] text-[10px] font-medium text-secondary">
                  ?
                </kbd>
              </button>
            </div>
          </div>
        </aside>

        {/* Right Content Pane — Zero boxed cards per row and zero partial lines */}
        <div className="col-span-8 ep-settings-content flex flex-col min-h-0 min-w-0">
          <div className="px-6 pt-4 pb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-muted">
              {NAV_HEADINGS[tab] ?? "Preferences"}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              className="ep-bar-icon-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer"
            >
              <AppCloseIcon size={16} />
            </button>
          </div>

          <div
            ref={contentScrollRef}
            className={`ep-settings-scroll flex-1 min-h-0 min-w-0 pl-6 pr-[18px] mr-1.5 mt-1 mb-4 pb-2 ${
              tab === "profile" && avatarStudioOpen
                ? "pt-0 overflow-hidden flex flex-col"
                : "pt-2 overflow-y-auto overflow-x-hidden"
            }`}
          >
            {tab === "profile" && (
              <div
                className={`anim-tab-in px-3 ${
                  avatarStudioOpen ? "flex-1 min-h-0 flex flex-col" : "py-1 space-y-4"
                }`}
              >
                <AnimatedCollapse open={!avatarStudioOpen} durationMs={220} className="-mx-2" innerClassName="px-2 pt-0.5 pb-1">
                  <div>
                    <div className="flex items-end gap-3">
                      <ProfileAvatar
                        avatarId={avatarId}
                        size={40}
                        className="ring-2 ring-accent/55 shadow-[0_6px_18px_rgba(124,58,237,0.3)]"
                      />
                      <div className="flex-1 min-w-0">
                        <TextField
                          label="Display Name"
                          value={username}
                          maxLength={48}
                          placeholder="Enter your name..."
                          onChange={(e) => setUsernameDraft(e.target.value)}
                          onBlur={() => commitUsername()}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              commitUsername();
                            }
                          }}
                        />
                      </div>
                    </div>
                    <p className="mt-1.5 pl-[52px] text-[10.5px] text-muted leading-snug">
                      Friends stay connected; changing your name updates your shareable Name#1234 tag.
                    </p>
                  </div>
                </AnimatedCollapse>

                <AvatarPicker
                  value={avatarId}
                  onChange={setAvatarId}
                  compact
                  onStudioModeChange={setAvatarStudioOpen}
                />
              </div>
            )}

            {tab === "appearance" && (
              <div className="anim-tab-in space-y-1">
                <div className="px-3 py-3 space-y-2.5">
                  <div className="flex items-center gap-1.5">
                    <div className="text-xs font-medium text-white">
                      Play Bar Layout
                    </div>
                    <InfoTipDot tip="Full-width bar auto-hides during playback and fullscreen" />
                  </div>
                  <SegmentedTabs
                    ariaLabel="Full-Width Bottom Play Bar style"
                    size="sm"
                    fullWidth
                    value={fullWidthPlayBar ? "full-width" : "floating"}
                    items={[
                      { value: "full-width", label: "Full-Width Bar" },
                      { value: "floating", label: "Floating Capsule" },
                    ]}
                    onChange={(mode) => setFullWidthPlayBar(mode === "full-width")}
                  />
                </div>

                <div className="px-3 py-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-white">
                      Play Bar Opacity
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {playBarOpacity !== DEFAULT_PLAY_BAR_OPACITY && (
                        <button
                          type="button"
                          onClick={() => setPlayBarOpacity(DEFAULT_PLAY_BAR_OPACITY)}
                          className="ep-press text-[11px] font-medium text-accent-soft hover:text-white cursor-pointer"
                        >
                          Reset
                        </button>
                      )}
                      <span className="text-xs num text-secondary min-w-[34px] text-right">
                        {playBarOpacity}%
                      </span>
                    </div>
                  </div>
                  <Scrubber
                    ariaLabel="Play Bar Opacity"
                    value={playBarOpacity}
                    min={0}
                    max={100}
                    step={1}
                    alwaysShowThumb
                    formatTooltip={(v) => `${Math.round(v)}%`}
                    onChange={setPlayBarOpacity}
                  />
                  <div className="flex items-center justify-between text-[10px] text-muted select-none">
                    <span>Translucent</span>
                    <span>Solid</span>
                  </div>
                </div>

                <ComfortSwitchRow
                  title="Calm Motion"
                  tip="Replaces bouncy spring animations with gentle fades"
                  checked={reducedMotion}
                  onChange={setReducedMotion}
                />

                <ComfortSwitchRow
                  title="Low Power Mode"
                  tip="Disables live video glass effects and reduces background CPU/GPU work"
                  checked={lowPowerMode}
                  onChange={setLowPowerMode}
                />
              </div>
            )}

            {tab === "playback" && (
              <div className="anim-tab-in space-y-4">
                {/* 1. Playback & Episodes */}
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted px-3 pb-0.5">
                    Playback &amp; Episodes
                  </div>
                  <div className="px-3 py-2.5 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <div className="text-[13px] font-medium text-white">Skip Intro</div>
                      <InfoTipDot tip="Detects opening credits to show a skip pill or skip automatically" />
                    </div>
                    <SegmentedTabs<SkipIntroMode>
                      ariaLabel="Skip Intro mode"
                      size="sm"
                      fullWidth
                      value={skipIntroMode}
                      onChange={setSkipIntroMode}
                      items={[
                        { value: "off", label: "Off" },
                        { value: "manual", label: "Manual" },
                        { value: "auto", label: "Auto-Skip" },
                      ]}
                    />
                  </div>

                  <div className="px-3 py-2.5 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <div className="text-[13px] font-medium text-white">Next Episode on Outro</div>
                      <InfoTipDot tip="Detects end credits to offer Next Episode or advance automatically" />
                    </div>
                    <SegmentedTabs<OutroNextMode>
                      ariaLabel="Next Episode on Outro mode"
                      size="sm"
                      fullWidth
                      value={outroNextMode}
                      onChange={setOutroNextMode}
                      items={[
                        { value: "off", label: "Off" },
                        { value: "manual", label: "Manual" },
                        { value: "auto", label: "Auto-Next" },
                      ]}
                    />
                  </div>

                  <ComfortSwitchRow
                    title="Remember playback position"
                    tip="Resumes solo videos from where you left off"
                    checked={rememberPlaybackPosition}
                    onChange={setRememberPlaybackPosition}
                  />

                  <ComfortSwitchRow
                    title="Track watched episodes"
                    tip="Marks episodes watched after 90% locally"
                    checked={trackWatchedEpisodes}
                    onChange={setTrackWatchedEpisodes}
                  />

                  <ComfortSwitchRow
                    title="Outro rating vote (1–10)"
                    tip="Shows a room rating card at the end of movies and episodes"
                    checked={outroRatingEnabled}
                    onChange={setOutroRatingEnabled}
                  />

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <ComfortSwitchRow
                        title="Seekbar thumbnail previews"
                        tip="Shows video frame previews when hovering the seekbar"
                        checked={seekbarThumbnails}
                        onChange={setSeekbarThumbnails}
                      />
                    </div>
                    {isDesktop() && (
                      <button
                        type="button"
                        onClick={() => {
                          void clearThumbnailCache().then((bytes) => {
                            const mb = (bytes / (1024 * 1024)).toFixed(1);
                            useNotificationStore
                              .getState()
                              .push("info", bytes > 0 ? `Cleared ${mb} MB of thumbnail cache.` : "Thumbnail cache is already empty.");
                          });
                        }}
                        className="shrink-0 text-[11px] font-medium px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-secondary hover:text-white transition-colors cursor-pointer"
                      >
                        Clear cache
                      </button>
                    )}
                  </div>
                </div>

                {/* 2. Subtitles */}
                <div className="pt-2 space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted px-3 pb-0.5">
                    Subtitles
                  </div>
                  <div className="px-3 py-2.5 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <div className="text-[13px] font-medium text-white">
                        Auto-Fetch Online Subtitles
                      </div>
                      <InfoTipDot tip="Automatically finds matching subtitles when opening a video" />
                    </div>
                    <SegmentedTabs<AutoFetchSubtitleMode>
                      ariaLabel="Auto-Fetch Subtitles mode"
                      size="sm"
                      fullWidth
                      value={autoFetchSubtitles}
                      onChange={setAutoFetchSubtitles}
                      items={[
                        { value: "off", label: "Off" },
                        { value: "missing", label: "Missing Subs" },
                        { value: "language", label: "Preferred Lang" },
                      ]}
                    />
                  </div>

                  <div className="px-3 py-2.5 space-y-2">
                    <div className="text-[13px] font-medium text-white">
                      Preferred Subtitle Language
                    </div>
                    <SelectMenu
                      ariaLabel="Preferred Subtitle Language"
                      placement="top"
                      triggerIcon={<MenuEncodingIcon size={13} />}
                      value={preferredSubtitleLangs}
                      options={PREFERRED_SUBTITLE_LANG_OPTIONS}
                      onChange={setPreferredSubtitleLangs}
                    />
                  </div>

                  <div className="px-3 py-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[13px] font-medium text-white">Subtitle Vertical Position</div>
                      <span className="text-xs num text-secondary">{subPos}%</span>
                    </div>
                    <Scrubber
                      ariaLabel="Subtitle Vertical Position"
                      value={subPos}
                      min={20}
                      max={100}
                      step={1}
                      alwaysShowThumb
                      onChange={(val) => {
                        setSubPos(val);
                        throttledApplySubStyle.call();
                      }}
                      onCommit={() => throttledApplySubStyle.flush()}
                    />
                  </div>

                  <ComfortSwitchRow
                    title="Bold Subtitle Font"
                    checked={boldSubtitles}
                    onChange={(enabled) => {
                      setBoldSubtitles(enabled);
                      if (usePlayerStore.getState().loaded) {
                        safeMpvCall(
                          mpvSetSubStyle(
                            buildSubStyleParams(useSubtitleStore.getState(), { bold: enabled }),
                          ),
                          "settings:mpvSetSubStyle",
                        );
                      }
                    }}
                  />

                  <ComfortSwitchRow
                    title="Override Styled Fansubs"
                    tip="Applies Epilod's font, size, and color over custom anime ASS/SSA styles"
                    checked={overrideAssStyle}
                    onChange={(enabled) => {
                      setOverrideAssStyle(enabled);
                      if (usePlayerStore.getState().loaded) {
                        safeMpvCall(
                          mpvSetSubStyle(
                            buildSubStyleParams(useSubtitleStore.getState(), { overrideAss: enabled }),
                          ),
                          "settings:mpvSetSubStyle",
                        );
                      }
                    }}
                  />

                  <ComfortSwitchRow
                    title="Fix Arabic punctuation"
                    tip="Keeps punctuation and mixed numbers ordered in Arabic subtitles"
                    checked={fixArabicPunctuation}
                    onChange={setFixArabicPunctuation}
                  />

                  <div className="pt-0.5">
                    <button
                      type="button"
                      aria-expanded={playbackAdvancedOpen}
                      onClick={() => setPlaybackAdvancedOpen((o) => !o)}
                      className="ep-menu-row ep-press w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-left cursor-pointer"
                    >
                      <span className="text-[12.5px] font-medium text-secondary">
                        Advanced
                      </span>
                      <AppChevronIcon
                        direction="right"
                        size={14}
                        className={`text-muted shrink-0 transition-transform duration-200 ${
                          playbackAdvancedOpen ? "rotate-90" : ""
                        }`}
                      />
                    </button>
                    <AnimatedCollapse open={playbackAdvancedOpen} innerClassName="px-3 pt-2 pb-1">
                      <TextField
                        label="OpenSubtitles API Key (Optional)"
                        type="password"
                        value={openSubtitlesApiKey}
                        onChange={(e) => setOpenSubtitlesApiKey(e.target.value)}
                        placeholder="Not required — built-in search works automatically"
                        hint="Personal opensubtitles.com REST key for extra results."
                      />
                    </AnimatedCollapse>
                  </div>
                </div>

                {/* 3. Controls & History */}
                <div className="pt-2 space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted px-3 pb-0.5">
                    Controls &amp; History
                  </div>
                  <ComfortSwitchRow
                    title="Global shortcuts (Ctrl+Alt+Space / ← / →)"
                    tip="Play/pause and seek 10s even when Epilod Party is in the background"
                    checked={globalShortcutsEnabled}
                    onChange={(enabled) => {
                      setGlobalShortcutsEnabled(enabled);
                      if (!isDesktop()) return;
                      void safeInvoke("set_global_shortcuts_enabled", { enabled }).catch((err) => {
                        setGlobalShortcutsEnabled(!enabled);
                        pushNote("error", err instanceof Error ? err.message : String(err));
                      });
                    }}
                  />

                  <ComfortSwitchRow
                    title="On-screen video notices (OSD)"
                    tip="Shows brief text on video when friends join, leave, or pause"
                    checked={osdEnabled}
                    onChange={setOsdEnabled}
                  />

                  <div className="px-3 py-2 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <div className="text-[13px] font-medium text-white">Watch history</div>
                      <InfoTipDot tip="Clears saved resume positions and watched episode marks" />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        useResumeStore.getState().clearAll();
                        useSeriesProgressStore.getState().clearAll();
                        useRecentRoomsStore.getState().clearSeriesLinks();
                        setHistoryCleared(true);
                        if (historyTimerRef.current !== null) {
                          window.clearTimeout(historyTimerRef.current);
                        }
                        historyTimerRef.current = window.setTimeout(() => {
                          setHistoryCleared(false);
                          historyTimerRef.current = null;
                        }, 2200);
                        pushNote("success", "Watch history cleared.");
                      }}
                      className={`ep-press px-3 h-8 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium shrink-0 cursor-pointer transition-colors duration-200 ${
                        historyCleared
                          ? "bg-ok/15 border border-ok/35 text-ok"
                          : "bg-white/[0.08] hover:bg-white/[0.14] border border-transparent text-secondary hover:text-white"
                      }`}
                    >
                      {historyCleared ? (
                        <>
                          <AppCheckIcon size={13} className="anim-pop-in" />
                          <span>Cleared</span>
                        </>
                      ) : (
                        "Clear watch history"
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tab === "party" && (
              <div className="anim-tab-in space-y-1">
                <div className="px-3 py-3 space-y-2.5">
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-medium text-white">
                      When Party Opens a Video
                    </div>
                    <div className="text-[11px] text-muted">
                      Open matching videos on your PC automatically, or show an Open &amp; Sync button first
                    </div>
                  </div>
                  <SegmentedTabs<PartyAutoOpenMode>
                    ariaLabel="When Party Opens a Video"
                    size="sm"
                    fullWidth
                    value={partyAutoOpenMedia}
                    onChange={setPartyAutoOpenMedia}
                    items={[
                      { value: "auto", label: "Open Automatically" },
                      { value: "ask", label: "Ask First" },
                    ]}
                  />
                </div>

                <ComfortSwitchRow
                  title="Floating Party Reactions"
                  tip="Shows live emoji reactions over the video (keys 1–7 or E)"
                  checked={reactionsEnabled}
                  onChange={setReactionsEnabled}
                />

                <ComfortSwitchRow
                  title="Ambient Chat Peeks"
                  tip="Briefly shows incoming chat messages in the corner when chat is closed"
                  checked={chatPeeksEnabled}
                  onChange={setChatPeeksEnabled}
                />

                <div className="px-3 py-3 space-y-2.5">
                  <div className="text-[13px] font-medium text-white">Chat Button Placement</div>
                  <SegmentedTabs<ChatTriggerPlacement>
                    ariaLabel="Chat Button Placement"
                    size="sm"
                    fullWidth
                    value={chatTriggerPlacement}
                    onChange={setChatTriggerPlacement}
                    items={[
                      { value: "playbar", label: "Play Bar" },
                      { value: "edge", label: "Right Edge" },
                    ]}
                  />
                </div>

                <div className="px-3 py-3 space-y-2.5">
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-medium text-white">Right-Edge Chat Tab</div>
                    <div className="text-[11px] text-muted">
                      Liquid Glass tab on the right edge to open Chat directly
                    </div>
                  </div>
                  <SegmentedTabs<ChatEdgeTabMode>
                    ariaLabel="Right-Edge Chat Tab"
                    size="sm"
                    fullWidth
                    value={chatEdgeTabMode}
                    onChange={setChatEdgeTabMode}
                    items={[
                      { value: "hover", label: "On Hover" },
                      { value: "pinned", label: "Always" },
                      { value: "off", label: "Off" },
                    ]}
                  />
                  {chatEdgeTabMode !== "off" && (
                    <div className="pt-1 space-y-1.5">
                      <div className="text-[11.5px] font-medium text-secondary">Edge Tab Shape</div>
                      <SegmentedTabs<ChatEdgeTabShape>
                        ariaLabel="Edge Tab Shape"
                        size="sm"
                        fullWidth
                        value={chatEdgeTabShape}
                        onChange={setChatEdgeTabShape}
                        items={[
                          { value: "pill", label: "Rounded Tab" },
                          { value: "circle", label: "Circle" },
                        ]}
                      />
                    </div>
                  )}
                </div>

                <div className="px-3 py-3 space-y-2.5">
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-medium text-white">Ephemeral Chat Photos</div>
                    <div className="text-[11px] text-muted">
                      Tap to Load saves bandwidth &amp; RAM; Off disables receiving photos
                    </div>
                  </div>
                  <SegmentedTabs<ChatImageMode>
                    ariaLabel="Ephemeral Chat Photos"
                    size="sm"
                    fullWidth
                    value={chatImageMode}
                    onChange={setChatImageMode}
                    items={[
                      { value: "auto", label: "Auto" },
                      { value: "tap", label: "Tap to Load" },
                      { value: "off", label: "Off" },
                    ]}
                  />
                </div>

                {chatImageMode !== "off" && (
                  <div className="px-3 py-3 space-y-2.5">
                    <div className="space-y-0.5">
                      <div className="text-[13px] font-medium text-white">Photo Retention</div>
                      <div className="text-[11px] text-muted">
                        Auto-clears after 30 minutes with a countdown ring, or stays until you leave
                      </div>
                    </div>
                    <SegmentedTabs<ChatImageRetention>
                      ariaLabel="Photo Retention"
                      size="sm"
                      fullWidth
                      value={chatImageRetention}
                      onChange={setChatImageRetention}
                      items={[
                        { value: "30m", label: "30 Minutes" },
                        { value: "session", label: "Entire Session" },
                      ]}
                    />
                  </div>
                )}

                <ComfortSwitchRow
                  title="Save Chat History"
                  tip="Keep room messages locally on this device"
                  checked={saveChatHistory}
                  onChange={setSaveChatHistory}
                />

                <ComfortSwitchRow
                  title="Subtle Party Sound Cues"
                  tip="Soft chimes when friends join, leave, or ready up"
                  checked={soundEffectsEnabled}
                  onChange={(enabled) => {
                    setSoundEffectsEnabled(enabled);
                    if (enabled) {
                      playSoundCue("peerJoined", { forcePreview: true });
                    }
                  }}
                />

                <ComfortSwitchRow
                  title="Streamer Mode (Hide Profile Icons)"
                  tip="Hides friend names and avatars when sharing your screen"
                  checked={hideParticipants}
                  onChange={setHideParticipants}
                />

                <ComfortSwitchRow
                  title="Private File Titles"
                  tip="Hides your local movie filename from party servers"
                  checked={hashFilenames}
                  onChange={setHashFilenames}
                />

                <ComfortSwitchRow
                  title="Auto-fix file differences"
                  tip="Matches common frame-rate differences (like 23.976 vs 25 fps) with one-click Undo"
                  checked={autoFixFileMismatch}
                  onChange={setAutoFixFileMismatch}
                />

                <ComfortSwitchRow
                  title="Start when all ready"
                  tip="Starts playback 2 seconds after everyone marks Ready"
                  checked={startWhenAllReady}
                  onChange={setStartWhenAllReady}
                />

                <ComfortSwitchRow
                  title="Pause when someone leaves"
                  tip="Automatically pauses playback if a friend disconnects or leaves the party"
                  checked={pauseOnPeerDisconnect}
                  onChange={setPauseOnPeerDisconnect}
                />

                <ComfortSwitchRow
                  title="Anonymous Usage Analytics"
                  tip="Shares anonymous session counts and app version to improve Epilod Party (never collects names, files, or IPs)"
                  checked={telemetryEnabled}
                  onChange={(enabled) => {
                    setTelemetryEnabled(enabled);
                    setTelemetryEnabledState(enabled);
                  }}
                />
              </div>
            )}

            {tab === "notifications" && (
              <div className="anim-tab-in space-y-3">
                <ComfortSwitchRow
                  title="Enable Notifications"
                  description="Master switch for all non-essential alerts, popups, and notification sounds"
                  checked={notifPrefs.enabled}
                  onChange={(v) => setNotifPref("enabled", v)}
                />

                {!notifPrefs.enabled && (
                  <div className="rounded-xl bg-white/[0.04] px-3.5 py-2 text-[11.5px] text-secondary">
                    All non-essential notifications are paused. Critical errors, direct action feedback, messages, and friend requests still arrive silently.
                  </div>
                )}

                <div
                  className={`space-y-3 transition-opacity duration-200 ${
                    notifPrefs.enabled ? "" : "opacity-50 pointer-events-none"
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="px-3 pb-0.5 text-[11px] font-medium text-muted">
                      Social &amp; Party
                    </div>
                    <ComfortSwitchRow
                      title="Friend Requests"
                      description="Alerts when someone sends you a friend request"
                      checked={notifPrefs.friendRequests}
                      onChange={(v) => setNotifPref("friendRequests", v)}
                    />
                    <ComfortSwitchRow
                      title="Friend Accepted & Updates"
                      description="Alerts when a friend request is accepted"
                      checked={notifPrefs.friendUpdates}
                      onChange={(v) => setNotifPref("friendUpdates", v)}
                    />
                    <ComfortSwitchRow
                      title="Direct Messages"
                      description="Peek popups and knocks for incoming private messages"
                      checked={notifPrefs.directMessages}
                      onChange={(v) => setNotifPref("directMessages", v)}
                    />
                    <ComfortSwitchRow
                      title="Party Invitations"
                      description="Floating invitation cards from friends"
                      checked={notifPrefs.partyInvitations}
                      onChange={(v) => setNotifPref("partyInvitations", v)}
                    />
                  </div>

                  <div className="space-y-0.5">
                    <div className="px-3 pb-0.5 text-[11px] font-medium text-muted">
                      Watch Room &amp; Playback
                    </div>
                    <ComfortSwitchRow
                      title="Room Activity & Events"
                      description="Join/leave pills, chat peeks, and ready status chimes"
                      checked={notifPrefs.roomEvents}
                      onChange={(v) => setNotifPref("roomEvents", v)}
                    />
                    <ComfortSwitchRow
                      title="Playback & Episode Updates"
                      description="Auto-next episode notices and subtitle fetch updates"
                      checked={notifPrefs.playbackEvents}
                      onChange={(v) => setNotifPref("playbackEvents", v)}
                    />
                  </div>

                  <div className="space-y-0.5">
                    <div className="px-3 pb-0.5 text-[11px] font-medium text-muted">
                      Delivery Channels
                    </div>
                    <ComfortSwitchRow
                      title="Windows Desktop Notifications"
                      description="Floating Windows notifications when the app is minimized or unfocused"
                      checked={notifPrefs.windowsDesktop}
                      onChange={(v) => setNotifPref("windowsDesktop", v)}
                    />
                    <ComfortSwitchRow
                      title="Notification Sounds"
                      description="Audio chimes for messages, invites, and room alerts (independent of UI sound effects)"
                      checked={notifPrefs.notificationSounds}
                      onChange={(v) => setNotifPref("notificationSounds", v)}
                    />
                    <ComfortSwitchRow
                      title="Streamer Privacy (Hide DM Previews)"
                      description="Mask direct message text inside floating and Windows desktop notifications"
                      checked={notifPrefs.hideMessagePreview}
                      onChange={(v) => setNotifPref("hideMessagePreview", v)}
                    />
                  </div>

                  <ActiveSessionsSection />

                  <div className="px-3 pt-1">
                    <button
                      type="button"
                      onClick={resetNotifPrefs}
                      className="ep-bar-pill ep-press h-7.5 px-3 rounded-full text-[11px] font-medium text-secondary hover:text-white cursor-pointer"
                    >
                      Reset Notification Defaults
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tab === "voice" && (() => {
              const firstWiredInput = (voiceDevices?.inputs ?? []).find((d) => !d.isBluetooth);
              const bluetoothNoticeText = voiceBtHfpDropped
                ? "Your headset switched to call quality (HFP), which lowers movie audio."
                : voiceDevices?.activeInputIsBluetooth
                  ? "Bluetooth mics switch headsets into low-quality call mode on Windows and degrade movie sound."
                  : voiceDevices?.bluetoothSplitNotice ?? null;

              return (
              <div className="anim-tab-in space-y-1">
                <ComfortSwitchRow
                  title="Enable Voice Chat"
                  checked={voiceEnabled}
                  onChange={(v) => updateVoiceConfig({ voiceEnabled: v })}
                />

                <div
                  className={`space-y-4 transition-opacity duration-200 ${
                    voiceEnabled ? "" : "opacity-50 pointer-events-none"
                  }`}
                >
                  {voiceDevices?.permissionDenied && (
                    <div className="rounded-xl bg-bad/10 px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <span className="text-bad font-medium">
                        Microphone permission blocked by Windows Privacy Settings.
                      </span>
                      <a
                        href="ms-settings:privacy-microphone"
                        className="ep-bar-pill px-2.5 py-1 rounded-full text-[11px] font-medium text-white shrink-0"
                      >
                        Open Privacy
                      </a>
                    </div>
                  )}

                  {(voiceStreamStatus === "micBusy" ||
                    voiceStreamStatus === "reconnecting" ||
                    voiceSpeakerLeak ||
                    Boolean(bluetoothNoticeText)) && (
                    <div className="rounded-xl bg-white/[0.04] px-3 py-2.5 space-y-1.5 text-xs">
                      {voiceStreamStatus === "micBusy" && (
                        <div className="text-bad font-medium">
                          {voiceStreamError ?? "Mic in use by another app."}
                        </div>
                      )}
                      {voiceStreamStatus === "reconnecting" && (
                        <div className="text-warn font-medium">
                          {voiceStreamError ?? "Mic lost, reconnecting…"}
                        </div>
                      )}
                      {bluetoothNoticeText && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-warn leading-snug">{bluetoothNoticeText}</span>
                          {firstWiredInput && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => updateVoiceConfig({ inputDevice: firstWiredInput.id })}
                            >
                              Switch Mic
                            </Button>
                          )}
                        </div>
                      )}
                      {voiceSpeakerLeak && (
                        <div className="text-warn">
                          It looks like you&apos;re on speakers. Use headphones or switch to push-to-talk.
                        </div>
                      )}
                    </div>
                  )}

                  {/* 1. Audio Devices & Master Volume */}
                  <div className="pt-2 px-3 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        Audio Devices
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void voiceListDevices(voiceInputDevice, voiceOutputDevice)
                            .then((d) => setVoiceDevices(d))
                            .catch(() => undefined)
                        }
                        className="ep-press inline-flex items-center gap-1 text-[11px] font-medium text-secondary hover:text-white cursor-pointer"
                      >
                        <AppResetIcon size={12} />
                        <span>Refresh</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5 min-w-0">
                        <div className="text-xs text-secondary">Microphone</div>
                        <SelectMenu
                          ariaLabel="Voice Input Device"
                          triggerIcon={<AppMicIcon size={13} />}
                          value={voiceInputDevice}
                          options={[
                            {
                              value: "default",
                              label: voiceDevices?.defaultCommInput
                                ? `Default (${voiceDevices.defaultCommInput})`
                                : "Default (Communications)",
                            },
                            ...(voiceDevices?.inputs ?? []).map((d) => ({
                              value: d.id,
                              label: d.isBluetooth ? `${d.label} (Bluetooth)` : d.label,
                            })),
                          ]}
                          onChange={(val) => updateVoiceConfig({ inputDevice: val })}
                        />
                      </div>
                      <div className="space-y-1.5 min-w-0">
                        <div className="text-xs text-secondary">Output</div>
                        <SelectMenu
                          ariaLabel="Voice Output Device"
                          triggerIcon={<AppHeadphonesIcon size={13} />}
                          value={voiceOutputDevice}
                          options={[
                            {
                              value: "default",
                              label: voiceDevices?.defaultCommOutput
                                ? `Default (${voiceDevices.defaultCommOutput})`
                                : "Default (Communications)",
                            },
                            ...(voiceDevices?.outputs ?? []).map((d) => ({
                              value: d.id,
                              label: d.isBluetooth ? `${d.label} (Bluetooth)` : d.label,
                            })),
                          ]}
                          onChange={(val) => updateVoiceConfig({ outputDevice: val })}
                        />
                      </div>
                    </div>
                    <div className="space-y-1.5 pt-0.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-1.5 font-medium text-white">
                          <AppSpeakerVolumeIcon muted={voiceMasterVolume === 0} size={13} />
                          <span>Master Voice Volume</span>
                        </span>
                        <span className="num font-medium text-secondary">
                          {Math.round(voiceMasterVolume * 100)}%
                        </span>
                      </div>
                      <Scrubber
                        ariaLabel="Master Voice Volume"
                        min={0}
                        max={200}
                        step={5}
                        value={Math.round(voiceMasterVolume * 100)}
                        alwaysShowThumb
                        formatTooltip={(v) => `${Math.round(v)}%`}
                        onChange={(v) => updateVoiceConfig({ masterVolume: v / 100 })}
                      />
                    </div>
                  </div>

                  {/* 2. Input Mode, Sensitivity & Mic Check */}
                  <div className="pt-2 px-3 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        Input Mode &amp; Mic Check
                      </span>
                      <Button
                        variant={voiceMicTestActive ? "primary" : "secondary"}
                        size="sm"
                        disabled={!voiceEnabled}
                        onClick={() => {
                          const next = !voiceMicTestActive;
                          setVoiceMicTestActive(next);
                          void voiceStartMicMonitor(next).catch(() => undefined);
                        }}
                      >
                        <AppVoiceWaveIcon active={voiceMicTestActive} size={13} />
                        {voiceMicTestActive ? "Stop Test" : "Let's Check"}
                      </Button>
                    </div>

                    <SegmentedTabs<VoiceInputMode>
                      ariaLabel="Voice Input Mode"
                      size="sm"
                      fullWidth
                      value={voiceInputMode}
                      onChange={(m) => updateVoiceConfig({ inputMode: m })}
                      items={[
                        { value: "vad", label: "Voice Activity" },
                        { value: "ptt", label: "Push-to-Talk" },
                      ]}
                    />

                    {voiceJoined && voiceMicTestActive && (
                      <div className="text-[11px] text-warn leading-snug">
                        Local mic test active — friends won&apos;t hear you until you stop testing.
                      </div>
                    )}

                    <VoiceLevelMeter
                      sensitivityDb={voiceSensitivityDb}
                      autoSensitivity={voiceAutoSensitivity && voiceInputMode === "vad"}
                    />

                    {voiceInputMode === "vad" ? (
                      <div className="space-y-1">
                        <ComfortSwitchRow
                          flush
                          title="Auto-Sensitivity"
                          tip="Automatically adapts mic threshold to your room"
                          checked={voiceAutoSensitivity}
                          onChange={(v) => updateVoiceConfig({ autoSensitivity: v })}
                        />
                        <AnimatedCollapse open={!voiceAutoSensitivity} innerClassName="pt-2 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-secondary">Manual Sensitivity</span>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={!voiceEnabled || (voiceCalibration !== null && voiceCalibration.phase !== "done" && voiceCalibration.phase !== "error")}
                              onClick={() => {
                                setVoiceCalibration({ phase: "quiet", progress: 0 });
                                void voiceStartCalibration().catch(() => undefined);
                              }}
                            >
                              {voiceCalibration && voiceCalibration.phase !== "done" && voiceCalibration.phase !== "error"
                                ? voiceCalibration.phase === "quiet"
                                  ? "Stay quiet…"
                                  : "Speak now…"
                                : "Calibrate (3s)"}
                            </Button>
                          </div>
                          <Scrubber
                            ariaLabel="Voice Input Sensitivity"
                            min={-75}
                            max={0}
                            step={1}
                            value={voiceSensitivityDb}
                            alwaysShowThumb
                            formatTooltip={(v) => `${Math.round(v)} dB`}
                            onChange={(val) =>
                              updateVoiceConfig({ sensitivityDb: Math.round(val), autoSensitivity: false })
                            }
                          />
                        </AnimatedCollapse>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2 py-1 text-xs">
                        <span className="text-secondary">Hold key to transmit voice</span>
                        <button
                          type="button"
                          onClick={() => {
                            setHotkeyMessage(null);
                            setCapturingBind(capturingBind === "ptt" ? null : "ptt");
                          }}
                          className={`ep-press px-2.5 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white font-medium num cursor-pointer ${
                            capturingBind === "ptt" ? "ring-1 ring-accent-soft" : ""
                          }`}
                        >
                          {capturingBind === "ptt"
                            ? "Press key…"
                            : formatVoiceHotkey(voicePttVk, voicePttMod)}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* 3. Sound Processing */}
                  <div className="pt-2 px-3 space-y-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                      Sound Processing
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <div className="text-[13px] font-medium text-white">AI Noise Cancellation</div>
                        <InfoTipDot tip="Off preserves raw audio; Balanced removes fans; Strong filters heavy noise" />
                      </div>
                      <SegmentedTabs<VoiceNoiseMode>
                        ariaLabel="Noise Cancellation Mode"
                        size="sm"
                        fullWidth
                        value={voiceNoiseMode}
                        onChange={(m) => updateVoiceConfig({ noiseMode: m })}
                        items={[
                          { value: "off", label: "Off" },
                          { value: "balanced", label: "Balanced" },
                          { value: "strong", label: "Strong" },
                        ]}
                      />
                    </div>

                    <ComfortSwitchRow
                      flush
                      title="Isolate My Voice (Noisy Room)"
                      tip="For shared or noisy rooms: automatically locks onto your voice and blocks people talking nearby. Keep off in quiet rooms."
                      checked={voiceNoisyRoomMode}
                      onChange={(v) => updateVoiceConfig({ noisyRoomMode: v })}
                    />

                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <div className="text-[13px] font-medium text-white">Movie Auto-Ducking</div>
                        <InfoTipDot tip="Gently lowers movie volume while friends speak" />
                      </div>
                      <SegmentedTabs<VoiceDuckingMode>
                        ariaLabel="Movie Auto-Ducking"
                        size="sm"
                        fullWidth
                        value={voiceDuckingMode}
                        onChange={(m) => updateVoiceConfig({ duckingMode: m })}
                        items={[
                          { value: "off", label: "Off" },
                          { value: "subtle", label: "Subtle (-25%)" },
                          { value: "strong", label: "Strong (-40%)" },
                        ]}
                      />
                    </div>
                  </div>

                  {/* 4. Voice Shortcuts */}
                  <div className="pt-2 px-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        Shortcuts
                      </span>
                      <span className="text-[10.5px] text-muted">
                        Combos, F-keys, or Mouse 4/5
                      </span>
                    </div>
                    <div className="divide-y divide-white/[0.05]">
                      {([
                        {
                          key: "ptt" as const,
                          label: "Push-to-Talk Key",
                          vk: voicePttVk,
                          mod: voicePttMod,
                          clear: () => updateVoiceConfig({ pttVk: 0, pttMod: 0 }),
                        },
                        {
                          key: "mute" as const,
                          label: "Toggle Mute",
                          vk: voiceMuteVk,
                          mod: voiceMuteMod,
                          clear: () => updateVoiceConfig({ muteVk: 0, muteMod: 0 }),
                        },
                        {
                          key: "deafen" as const,
                          label: "Toggle Deafen",
                          vk: voiceDeafenVk,
                          mod: voiceDeafenMod,
                          clear: () => updateVoiceConfig({ deafenVk: 0, deafenMod: 0 }),
                        },
                      ] as const).map((slot) => {
                        const activeCap = capturingBind === slot.key;
                        return (
                          <div
                            key={slot.key}
                            className="py-2 flex items-center justify-between gap-3"
                          >
                            <span className="text-[13px] font-medium text-white truncate">
                              {slot.label}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setHotkeyMessage(null);
                                  setCapturingBind(activeCap ? null : slot.key);
                                }}
                                className={`ep-press px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-xs font-medium text-white num cursor-pointer ${
                                  activeCap ? "ring-1 ring-accent-soft" : ""
                                }`}
                              >
                                {activeCap ? "Press key…" : formatVoiceHotkey(slot.vk, slot.mod)}
                              </button>
                              {slot.vk > 0 && !activeCap && (
                                <button
                                  type="button"
                                  aria-label={`Clear ${slot.label}`}
                                  title="Unbind hotkey"
                                  onClick={() => {
                                    setHotkeyMessage(null);
                                    slot.clear();
                                  }}
                                  className="ep-bar-icon-btn h-6 w-6 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer shrink-0"
                                >
                                  <AppCloseIcon size={10} />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {hotkeyMessage && (
                      <div
                        className={`text-[11px] leading-snug ${
                          hotkeyMessage.kind === "error" ? "text-bad" : "text-warn"
                        }`}
                      >
                        {hotkeyMessage.text}
                      </div>
                    )}
                    <ComfortSwitchRow
                      flush
                      title="Only When Epilod Is Focused"
                      tip="Limits push-to-talk, mute, and deafen hotkeys to when Epilod is active"
                      checked={voiceHotkeyScope === "focused"}
                      onChange={(v) => updateVoiceConfig({ hotkeyScope: v ? "focused" : "global" })}
                    />
                  </div>

                  {/* 5. Collapsible Advanced Audio & Network */}
                  <div className="pt-1">
                    <button
                      type="button"
                      aria-expanded={voiceAdvancedOpen}
                      onClick={() => setVoiceAdvancedOpen((o) => !o)}
                      className="ep-menu-row ep-press w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-left cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-white">
                          Advanced Audio &amp; Network
                        </div>
                        <div className="text-[11px] text-muted">
                          Echo protection, P2P relay &amp; Voice Health
                        </div>
                      </div>
                      <AppChevronIcon
                        direction="right"
                        size={14}
                        className={`text-muted shrink-0 transition-transform duration-200 ${
                          voiceAdvancedOpen ? "rotate-90" : ""
                        }`}
                      />
                    </button>

                    <AnimatedCollapse open={voiceAdvancedOpen} innerClassName="px-3 pt-2 space-y-2.5">
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-1.5">
                          <div className="text-[12.5px] font-medium text-white">Voice Engine</div>
                          <InfoTipDot tip="Epilod Aura uses our custom neural denoiser, WPE dereverberation, and Discord-like VAD. Classic restores legacy behavior." />
                        </div>
                        <SegmentedTabs<VoiceEngineMode>
                          ariaLabel="Voice Engine"
                          size="sm"
                          fullWidth
                          value={voiceEngineMode}
                          onChange={(m) => updateVoiceConfig({ engineMode: m })}
                          items={[
                            { value: "aura", label: "Epilod Aura (Recommended)" },
                            { value: "classic", label: "Classic" },
                          ]}
                        />
                      </div>

                      <ComfortSwitchRow
                        flush
                        title="Echo Protection"
                        tip="Detects speaker-to-mic leak and applies echo cancellation when speakers are active"
                        checked={voiceEchoGuard}
                        onChange={(v) => updateVoiceConfig({ echoGuardEnabled: v })}
                      />

                      <ComfortSwitchRow
                        flush
                        title="Windows Hardware AEC (Communications)"
                        tip="Uses Windows Communications capture mode (may trigger OEM mic processing on some laptops)"
                        checked={voiceUseWindowsCommAec}
                        onChange={(v) => updateVoiceConfig({ useWindowsCommAec: v })}
                      />

                      <ComfortSwitchRow
                        flush
                        title="Allow P2P Voice Relay"
                        tip="Relays encrypted voice through room peers if strict routers block direct connections"
                        checked={voiceAllowRelayForOthers && voiceAllowRelayedVoice}
                        onChange={(v) =>
                          updateVoiceConfig({ allowRelayForOthers: v, allowRelayedVoice: v })
                        }
                      />

                      <ComfortSwitchRow
                        flush
                        title="Voice Data Saver (28 kbps)"
                        tip="Caps speech bitrate at 28 kbps and avoids relaying other peers' voice (auto-enabled on metered connections)"
                        checked={voiceDataSaverMode}
                        onChange={(v) => updateVoiceConfig({ dataSaverMode: v })}
                      />

                      <div className="rounded-xl bg-white/[0.03] p-3 space-y-2 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-white text-xs">Voice Health</span>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              void voiceGetReport()
                                .then((rep) => navigator.clipboard?.writeText(rep))
                                .then(() => pushNote("success", "Copied local voice health report.", 3400, "diag-copy"))
                                .catch(() => pushNote("error", "Could not copy voice report.", 5000, "diag-copy"));
                            }}
                          >
                            Copy Voice Report
                          </Button>
                        </div>
                        {voiceDiag ? (
                          <div className="space-y-1.5">
                            <div className="text-secondary num">
                              NAT: {voiceDiag.natMode} · Stream: {voiceDiag.streamStatus} · Capture:{" "}
                              {voiceDiag.captureBackend} · AEC: {voiceDiag.aecBackend} · Bitrate:{" "}
                              {voiceDiag.bitrateKbps} kbps · Relays:{" "}
                              {voiceDiag.activeRelayStreams}/{voiceDiag.relayCapacityStreams}
                            </div>
                            <div className="text-secondary num">
                              Targets: {voiceDiag.txTargetCount} · Avg Loss: {voiceDiag.avgLossPct.toFixed(1)}% ·
                              Jitter: {voiceDiag.avgJitterMs} ms · Duck: {Math.round(voiceDiag.duckFactor * 100)}%
                            </div>
                            <div className="text-secondary num">
                              DSP: {voiceDiag.dspAvgFrameUs} µs avg / {voiceDiag.dspMaxFrameUs} µs max (
                              {voiceDiag.dspOverrunFrames} overruns) · TX drops:{" "}
                              {voiceDiag.txFifoDroppedFrames} · Gate toggles:{" "}
                              {voiceDiag.gateTransitions} · RX underruns: {voiceDiag.rxJitterUnderruns} ·
                              Rate drops: {voiceDiag.rxRateLimitedDrops}
                            </div>
                            {voiceDiag.streamError && (
                              <div className="text-bad">{voiceDiag.streamError}</div>
                            )}
                            {voiceDiag.peers.length > 0 && (
                              <div className="space-y-1 pt-1">
                                {voiceDiag.peers.map((peer) => (
                                  <div
                                    key={peer.username}
                                    className="rounded-lg bg-white/[0.04] px-2.5 py-1.5 space-y-0.5"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-medium text-white truncate">
                                        {peer.username}
                                      </span>
                                      <span className="text-secondary num">
                                        {peer.transport === "relayed" && peer.relayVia
                                          ? `Relayed via ${peer.relayVia}`
                                          : peer.transport}{" "}
                                        · {peer.rttMs ?? "—"} ms · {peer.lossPct.toFixed(1)}% loss ·{" "}
                                        {peer.jitterMs} ms jitter · {peer.bitrateKbps} kbps ·{" "}
                                        {peer.qualityBars}/4 bars
                                      </span>
                                    </div>
                                    {peer.healthReason && (
                                      <div className="text-warn">{peer.healthReason}</div>
                                    )}
                                    {peer.healthFix && (
                                      <div className="text-muted">Fix: {peer.healthFix}</div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="text-muted">
                            Voice diagnostics ready once connected or mic monitor starts.
                          </div>
                        )}
                        <div className="pt-1.5 space-y-1.5">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-muted">
                              Local only — never uploaded. Records up to 60s before &amp; after DSP.
                            </span>
                            {voiceDiagRecording ? (
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={diagBusy}
                                onClick={() => {
                                  setDiagBusy(true);
                                  void voiceStopDiagnosticCapture()
                                    .then((res) => {
                                      setVoiceDiagRecording(false);
                                      if (res) {
                                        setVoiceDiagResult(res);
                                        pushNote(
                                          "success",
                                          `Saved ${res.durationSec.toFixed(1)}s local voice diagnostic.`,
                                          3400,
                                          "voice-diag",
                                        );
                                      }
                                    })
                                    .catch((err) => {
                                      setVoiceDiagRecording(false);
                                      pushNote("error", formatUserError(err, "Could not save voice diagnostic."), 5000, "voice-diag");
                                    })
                                    .finally(() => setDiagBusy(false));
                                }}
                              >
                                Stop &amp; Save Recording
                              </Button>
                            ) : (
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={diagBusy || !isDesktop() || !voiceEnabled}
                                onClick={() => {
                                  setDiagBusy(true);
                                  void voiceStartDiagnosticCapture(60)
                                    .then(() => {
                                      setVoiceDiagRecording(true);
                                      setVoiceDiagResult(null);
                                    })
                                    .catch((err) => pushNote("error", formatUserError(err, "Could not start voice diagnostic."), 5000, "voice-diag"))
                                    .finally(() => setDiagBusy(false));
                                }}
                              >
                                Record Local Voice Diagnostic (Raw vs Processed)
                              </Button>
                            )}
                          </div>
                          {voiceDiagResult && (
                            <div className="rounded-lg bg-white/[0.04] px-2.5 py-1.5 space-y-0.5 text-[10.5px] text-secondary break-words num">
                              <div className="text-white font-medium">
                                Saved {voiceDiagResult.durationSec.toFixed(1)}s @{" "}
                                {voiceDiagResult.sampleRate} Hz:
                              </div>
                              <div>Raw: {voiceDiagResult.rawPath}</div>
                              <div>Processed: {voiceDiagResult.processedPath}</div>
                            </div>
                          )}
                        </div>
                      </div>
                    </AnimatedCollapse>
                  </div>
                </div>
              </div>
              );
            })()}

            {tab === "storage" && (
              <div className="anim-tab-in px-3 space-y-5">
                <div className="rounded-2xl bg-[#5865F2]/[0.11] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 px-0.5">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-[#b4bdfb]">
                      Account Recovery
                    </span>
                    <span className="text-[11px] text-[#b4bdfb]/75">
                      {linkedAccount ? "Synced via Discord" : "Optional · No password"}
                    </span>
                  </div>

                  <div
                    key={linkedAccount ? "oauth-linked" : "oauth-unlinked"}
                    className="group anim-tab-in px-1 py-1 rounded-xl flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        aria-hidden="true"
                        className="h-9 w-9 rounded-xl bg-[#5865F2]/25 text-[#c5cdfc] flex items-center justify-center shrink-0 transition-all duration-200 group-hover:bg-[#5865F2]/35 group-hover:scale-105 group-hover:text-white"
                      >
                        <AppDiscordBrandIcon size={18} />
                      </div>
                      <div className="min-w-0">
                        {linkedAccount ? (
                          <>
                            <div className="flex items-center gap-1.5 text-xs font-medium text-white truncate">
                              <span className="h-1.5 w-1.5 rounded-full bg-ok shrink-0" />
                              <span className="truncate">
                                {linkedAccount.displayHint || "Discord connected"}
                              </span>
                            </div>
                            <div className="text-[11px] text-secondary truncate">
                              Friends, DMs, ratings &amp; progress backed up
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="text-xs font-medium text-white">Discord</div>
                            <div className="text-[11px] text-secondary truncate">
                              Keep friends &amp; progress across Windows reinstalls
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {linkedAccount ? (
                        <>
                          <Button
                            variant="discord"
                            size="sm"
                            disabled={oauthBusy !== null}
                            onClick={async () => {
                              setOauthBusy("sync");
                              try {
                                const next = await syncLinkedAccountBackup(
                                  serverEndpoint,
                                  updateStatus?.currentVersion ?? "0.4.3",
                                  oauthPassphrase,
                                );
                                setLinkedAccount(next);
                                playSoundCue("codeCopied");
                                pushNote("success", "Cloud recovery synced.", 3200, "settings-backup");
                              } catch (err) {
                                pushNote(
                                  "error",
                                  formatUserError(err, "Could not sync cloud backup."),
                                  5000,
                                  "settings-backup",
                                );
                              } finally {
                                setOauthBusy(null);
                              }
                            }}
                          >
                            {oauthBusy === "sync" ? (
                              <span className="inline-flex items-center gap-1.5">
                                <EpilodSpinner size={12} />
                                <span>Syncing</span>
                              </span>
                            ) : (
                              "Sync"
                            )}
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={oauthBusy !== null}
                            onClick={async () => {
                              setOauthBusy("unlink");
                              const providerLabel =
                                linkedAccount?.provider === "google" ? "Google" : "Discord";
                              try {
                                await unlinkLinkedAccount(serverEndpoint);
                                setLinkedAccount(null);
                                setOauthUnlinkForceAvailable(false);
                                pushNote("info", `${providerLabel} unlinked.`, 3200, "settings-backup");
                              } catch (err) {
                                setOauthUnlinkForceAvailable(true);
                                pushNote(
                                  "error",
                                  formatUserError(err, "Could not unlink account on server."),
                                  5000,
                                  "settings-backup",
                                );
                              } finally {
                                setOauthBusy(null);
                              }
                            }}
                          >
                            Unlink
                          </Button>
                          {oauthUnlinkForceAvailable && (
                            <Button
                              variant="danger"
                              size="sm"
                              disabled={oauthBusy !== null}
                              onClick={async () => {
                                setOauthBusy("force-unlink");
                                try {
                                  await unlinkLinkedAccount(serverEndpoint, { forceLocal: true });
                                  setLinkedAccount(null);
                                  setOauthUnlinkForceAvailable(false);
                                  pushNote("info", "Local account link cleared.", 3200, "settings-backup");
                                } finally {
                                  setOauthBusy(null);
                                }
                              }}
                            >
                              Disconnect locally
                            </Button>
                          )}
                        </>
                      ) : (
                        <>
                          <Button
                            variant="discord"
                            size="sm"
                            disabled={oauthBusy !== null}
                            onClick={async () => {
                              setOauthConflict(null);
                              setOauthBusy("link-discord");
                              try {
                                const res = await runOAuthAccountAction({
                                  provider: "discord",
                                  mode: "link",
                                  serverEndpoint,
                                  appVersion: updateStatus?.currentVersion ?? "0.4.3",
                                  passphrase: oauthPassphrase,
                                });
                                if (res.ok) {
                                  setLinkedAccount(res.linked);
                                  playSoundCue("codeCopied");
                                  pushNote(
                                    "success",
                                    "Linked with Discord.",
                                    3400,
                                    "settings-backup",
                                  );
                                } else if (res.conflict) {
                                  setOauthConflict({
                                    provider: "discord",
                                    displayHint: res.displayHint || "Discord",
                                  });
                                } else {
                                  pushNote("warn", res.error, 4500, "settings-backup");
                                }
                              } catch (err) {
                                pushNote(
                                  "error",
                                  formatUserError(err, "Discord sign-in failed."),
                                  5000,
                                  "settings-backup",
                                );
                              } finally {
                                setOauthBusy(null);
                              }
                            }}
                          >
                            {oauthBusy === "link-discord" ? (
                              <span className="inline-flex items-center gap-1.5">
                                <EpilodSpinner size={12} />
                                <span>Connecting</span>
                              </span>
                            ) : (
                              "Link"
                            )}
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={oauthBusy !== null}
                            onClick={async () => {
                              setOauthConflict(null);
                              setOauthBusy("restore-discord");
                              try {
                                const res = await runOAuthAccountAction({
                                  provider: "discord",
                                  mode: "restore",
                                  serverEndpoint,
                                  appVersion: updateStatus?.currentVersion ?? "0.4.3",
                                  passphrase: oauthPassphrase,
                                });
                                if (res.ok) {
                                  setLinkedAccount(res.linked);
                                  playSoundCue("codeCopied");
                                  pushNote(
                                    "success",
                                    "Account, friends, and progress restored.",
                                    4000,
                                    "settings-backup",
                                  );
                                } else {
                                  pushNote("warn", res.error, 4500, "settings-backup");
                                }
                              } catch (err) {
                                pushNote(
                                  "error",
                                  formatUserError(err, "Could not restore account."),
                                  5000,
                                  "settings-backup",
                                );
                              } finally {
                                setOauthBusy(null);
                              }
                            }}
                          >
                            {oauthBusy === "restore-discord" ? (
                              <span className="inline-flex items-center gap-1.5">
                                <EpilodSpinner size={12} />
                                <span>Restoring</span>
                              </span>
                            ) : (
                              "Restore"
                            )}
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="px-1 pt-1">
                    <input
                      type="password"
                      value={oauthPassphrase}
                      onChange={(e) => setOauthPassphrase(e.target.value)}
                      placeholder="Recovery passphrase (min 6 chars, encrypts cloud vault)…"
                      aria-label="Cloud recovery passphrase"
                      className="ep-glass-input w-full h-8 px-3 rounded-xl text-xs text-white placeholder:text-muted focus:outline-none"
                    />
                  </div>

                  {(oauthBusy === "link-discord" || oauthBusy === "restore-discord") && (
                    <div className="rounded-xl bg-[#5865F2]/15 px-3 py-2 text-[11px] text-[#c5cdfc] flex items-center gap-2 ep-fluid-overlay-in">
                      <EpilodSpinner size={13} />
                      <span>Waiting for Discord authorization in your browser…</span>
                    </div>
                  )}

                  {oauthConflict && (
                    <div className="rounded-xl bg-warn/10 px-3 py-2 text-[11px] text-warn flex flex-wrap items-center justify-between gap-2 ep-fluid-overlay-in">
                      <span>
                        {oauthConflict.displayHint} already has a saved Epilod account.
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={oauthBusy !== null}
                        onClick={async () => {
                          setOauthBusy("restore-discord");
                          try {
                            const res = await runOAuthAccountAction({
                              provider: "discord",
                              mode: "restore",
                              serverEndpoint,
                              appVersion: updateStatus?.currentVersion ?? "0.4.3",
                              passphrase: oauthPassphrase,
                            });
                            if (res.ok) {
                              setLinkedAccount(res.linked);
                              setOauthConflict(null);
                              playSoundCue("codeCopied");
                              pushNote("success", "Previous account restored.", 4000, "settings-backup");
                            } else {
                              pushNote("warn", res.error, 4500, "settings-backup");
                            }
                          } finally {
                            setOauthBusy(null);
                          }
                        }}
                      >
                        Restore Old Account
                      </Button>
                    </div>
                  )}
                </div>

                {(() => {
                  const totalCacheBytes = storageStats
                    ? storageStats.thumbsBytes +
                      storageStats.subtitlesBytes +
                      storageStats.otherCacheBytes
                    : 0;
                  const totalUsedBytes = storageStats
                    ? storageStats.userdataBytes +
                      totalCacheBytes +
                      storageStats.chatHistoryBytes
                    : 0;
                  const snapshots = storageStats?.snapshots ?? [];
                  const visibleSnapshots = snapshotsExpanded ? snapshots : snapshots.slice(0, 1);

                  return (
                    <>
                      {/* Backup & Restore Card */}
                      <div className="rounded-2xl bg-white/[0.035] p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium uppercase tracking-wider text-muted">
                            Backup &amp; Restore
                          </span>
                          <button
                            type="button"
                            disabled={storageBusyAction !== null}
                            onClick={async () => {
                              setStorageBusyAction("snapshot");
                              try {
                                const payload = buildBackupEnvelopeJson(
                                  updateStatus?.currentVersion ?? "0.1.5",
                                );
                                await storageCreateSnapshot("manual", payload);
                                await refreshStorageStats();
                                pushNote("success", "Saved local snapshot.", 3400, "settings-backup");
                              } catch (err) {
                                pushNote(
                                  "error",
                                  formatUserError(err, "Could not save local snapshot."),
                                  5000,
                                  "settings-backup",
                                );
                              } finally {
                                setStorageBusyAction(null);
                              }
                            }}
                            className="text-[11px] text-accent-soft hover:text-white cursor-pointer disabled:opacity-50"
                          >
                            Snapshot now
                          </button>
                        </div>

                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-white">Local Backup File</div>
                            <div className="text-[11px] text-secondary truncate">
                              Save or restore a .epilodbackup file
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={storageBusyAction !== null}
                              onClick={async () => {
                                setStorageBusyAction("export");
                                try {
                                  const payload = buildBackupEnvelopeJson(
                                    updateStatus?.currentVersion ?? "0.1.5",
                                  );
                                  const dateTag = new Date().toISOString().slice(0, 10);
                                  const defaultName = `epilod-party-backup-${dateTag}.epilodbackup`;
                                  if (isDesktop()) {
                                    const path = await saveDialog({
                                      title: "Export Epilod Party Backup",
                                      defaultPath: defaultName,
                                      filters: [
                                        { name: "Epilod Backup", extensions: ["epilodbackup"] },
                                      ],
                                    });
                                    if (!path) return;
                                    await storageExportBackup(path, payload);
                                  } else {
                                    const blob = new Blob([payload], {
                                      type: "application/json",
                                    });
                                    const url = URL.createObjectURL(blob);
                                    const a = document.createElement("a");
                                    a.href = url;
                                    a.download = defaultName;
                                    document.body.appendChild(a);
                                    a.click();
                                    a.remove();
                                    URL.revokeObjectURL(url);
                                  }
                                  pushNote("success", "Backup exported cleanly.", 3400, "settings-backup");
                                } catch (err) {
                                  pushNote(
                                    "error",
                                    formatUserError(err, "Could not export backup."),
                                    5000,
                                    "settings-backup",
                                  );
                                } finally {
                                  setStorageBusyAction(null);
                                }
                              }}
                            >
                              Export
                            </Button>

                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={storageBusyAction !== null}
                              onClick={async () => {
                                if (isDesktop()) {
                                  try {
                                    const selected = await openDialog({
                                      title: "Restore Epilod Party Backup",
                                      multiple: false,
                                      filters: [
                                        { name: "Epilod Backup", extensions: ["epilodbackup"] },
                                      ],
                                    });
                                    if (typeof selected !== "string" || !selected) return;
                                    const raw = await storageImportBackup(selected);
                                    const summary = parseAndValidateBackup(raw);
                                    setPendingRestore({
                                      summary,
                                      sourceLabel: selected.split(/[\\/]/).pop() || selected,
                                    });
                                  } catch (err) {
                                    pushNote(
                                      "error",
                                      formatUserError(err, "Could not import backup."),
                                      5000,
                                      "settings-backup",
                                    );
                                  }
                                } else {
                                  browserBackupInputRef.current?.click();
                                }
                              }}
                            >
                              Import
                            </Button>

                            <input
                              ref={browserBackupInputRef}
                              id="ep-restore-backup-file"
                              name="restoreBackupFile"
                              type="file"
                              accept=".epilodbackup"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                e.target.value = "";
                                if (!file) return;
                                void file.text().then((raw) => {
                                  try {
                                    const summary = parseAndValidateBackup(raw);
                                    setPendingRestore({ summary, sourceLabel: file.name });
                                  } catch (err) {
                                    pushNote(
                                      "error",
                                      formatUserError(err, "Could not import backup."),
                                      5000,
                                      "settings-backup",
                                    );
                                  }
                                });
                              }}
                            />
                          </div>
                        </div>

                        {pendingRestore && (
                          <div className="rounded-xl bg-white/[0.05] p-3 space-y-2.5 anim-pop-in">
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white truncate">
                                  Restore: {pendingRestore.sourceLabel}
                                </div>
                                <div className="text-[11px] text-secondary truncate">
                                  {new Date(pendingRestore.summary.envelope.createdAt).toLocaleDateString()} ·{" "}
                                  {pendingRestore.summary.ratingsCount} ratings ·{" "}
                                  {pendingRestore.summary.seriesCount} shows ·{" "}
                                  {pendingRestore.summary.resumeCount} resume
                                </div>
                              </div>
                              <SegmentedTabs<"merge" | "replace">
                                ariaLabel="Backup restore mode"
                                size="sm"
                                value={restoreMode}
                                onChange={setRestoreMode}
                                items={[
                                  { value: "merge", label: "Merge" },
                                  { value: "replace", label: "Replace" },
                                ]}
                              />
                            </div>
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => setPendingRestore(null)}
                              >
                                Cancel
                              </Button>
                              <Button
                                variant="primary"
                                size="sm"
                                disabled={storageBusyAction !== null}
                                onClick={async () => {
                                  setStorageBusyAction("restore");
                                  try {
                                    await applyBackupEnvelope(
                                      pendingRestore.summary.envelope,
                                      restoreMode,
                                    );
                                    setPendingRestore(null);
                                    await refreshStorageStats();
                                    pushNote(
                                      "success",
                                      `Restored backup (${restoreMode === "merge" ? "merged" : "replaced"}).`,
                                      3400,
                                      "settings-backup",
                                    );
                                  } catch (err) {
                                    pushNote(
                                      "error",
                                      formatUserError(err, "Could not restore backup."),
                                      5000,
                                      "settings-backup",
                                    );
                                  } finally {
                                    setStorageBusyAction(null);
                                  }
                                }}
                              >
                                Confirm {restoreMode === "merge" ? "Merge" : "Replace"}
                              </Button>
                            </div>
                          </div>
                        )}

                        {snapshots.length > 0 && (
                          <div className="pt-2.5 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] text-muted">
                                {snapshotsExpanded
                                  ? `Automatic snapshots (${snapshots.length})`
                                  : "Latest automatic snapshot"}
                              </span>
                              {snapshots.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => setSnapshotsExpanded((v) => !v)}
                                  className="text-[11px] text-secondary hover:text-white cursor-pointer"
                                >
                                  {snapshotsExpanded ? "Show less" : `View all (${snapshots.length})`}
                                </button>
                              )}
                            </div>
                            <div className="space-y-1">
                              {visibleSnapshots.map((snap) => (
                                <div
                                  key={snap.fileName}
                                  className="py-1 flex items-center justify-between gap-3"
                                >
                                  <div className="min-w-0 flex items-center gap-2">
                                    <span className="text-xs text-white/90 truncate">
                                      {new Date(snap.createdAtSecs * 1000).toLocaleString()}
                                    </span>
                                    <span className="px-1.5 py-0.5 rounded-full bg-white/[0.08] text-[10px] font-medium text-secondary shrink-0">
                                      {snap.reason}
                                    </span>
                                    <span className="text-[10.5px] text-muted num shrink-0">
                                      {formatBytesCompact(snap.sizeBytes)}
                                    </span>
                                  </div>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={storageBusyAction !== null}
                                    onClick={async () => {
                                      try {
                                        const raw = await storageReadSnapshot(snap.fileName);
                                        const summary = parseAndValidateBackup(raw);
                                        setPendingRestore({ summary, sourceLabel: snap.fileName });
                                      } catch (err) {
                                        pushNote(
                                          "error",
                                          formatUserError(err, "Could not import backup."),
                                          5000,
                                          "settings-backup",
                                        );
                                      }
                                    }}
                                  >
                                    Restore
                                  </Button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Storage & Cache Card */}
                      <div className="rounded-2xl bg-white/[0.035] p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] font-medium uppercase tracking-wider text-muted">
                              Storage &amp; Cache
                            </span>
                            {storageStats && (
                              <span className="text-[11px] text-secondary num">
                                · {formatBytesCompact(totalUsedBytes)} used
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-3">
                            {isDesktop() && (
                              <button
                                type="button"
                                onClick={() =>
                                  void storageOpenUserdataFolder().catch((err) =>
                                    pushNote(
                                      "error",
                                      formatUserError(err, "Could not open data folder."),
                                      5000,
                                      "settings-cache",
                                    ),
                                  )
                                }
                                className="text-[11px] text-secondary hover:text-white cursor-pointer"
                              >
                                Open folder
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void refreshStorageStats()}
                              disabled={storageLoading}
                              className="text-[11px] text-secondary hover:text-white cursor-pointer disabled:opacity-50"
                            >
                              {storageLoading ? "Refreshing…" : "Refresh"}
                            </button>
                          </div>
                        </div>

                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-white">Chat History</div>
                              <div className="text-[11px] text-secondary">
                                {chatHistoryRooms.length > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => setChatRoomsExpanded((v) => !v)}
                                    className="hover:text-white transition-colors cursor-pointer"
                                  >
                                    {chatHistoryRooms.length}{" "}
                                    {chatHistoryRooms.length === 1 ? "room" : "rooms"} ·{" "}
                                    {formatBytesCompact(
                                      storageStats?.chatHistoryBytes ??
                                        chatHistoryRooms.reduce((sum, r) => sum + r.sizeBytes, 0),
                                    )}{" "}
                                    <span className="text-accent-soft">
                                      {chatRoomsExpanded ? "▾ Hide" : "▸ Manage"}
                                    </span>
                                  </button>
                                ) : (
                                  "No saved chats"
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-2.5 shrink-0">
                              <div className="inline-flex items-center gap-1.5 text-[11px] text-secondary select-none">
                                <span>Save</span>
                                <GlassSwitch
                                  checked={saveChatHistory}
                                  onChange={() => setSaveChatHistory(!saveChatHistory)}
                                  ariaLabel="Save chat history"
                                />
                              </div>
                              {chatHistoryRooms.length > 0 && (
                                <Button
                                  variant={confirmClearAllChats ? "danger" : "secondary"}
                                  size="sm"
                                  disabled={storageBusyAction !== null}
                                  onClick={async () => {
                                    if (!confirmClearAllChats) {
                                      setConfirmClearAllChats(true);
                                      return;
                                    }
                                    setStorageBusyAction("chats-all");
                                    setConfirmClearAllChats(false);
                                    try {
                                      await clearAllChatHistory();
                                      await refreshStorageStats();
                                      pushNote(
                                        "info",
                                        "Cleared all saved chat history.",
                                        3400,
                                        "settings-cache",
                                      );
                                    } catch (err) {
                                      pushNote(
                                        "error",
                                        formatUserError(err, "Could not clear chat history."),
                                        5000,
                                        "settings-cache",
                                      );
                                    } finally {
                                      setStorageBusyAction(null);
                                    }
                                  }}
                                >
                                  {confirmClearAllChats ? "Confirm?" : "Clear"}
                                </Button>
                              )}
                            </div>
                          </div>

                          {chatHistoryRooms.length > 0 && chatRoomsExpanded && (
                            <div className="ep-menu-scroll max-h-[160px] overflow-y-auto rounded-xl bg-white/[0.03] px-3 py-1 divide-y divide-white/[0.05]">
                              {chatHistoryRooms.map((room) => {
                                const matchedRecent = room.roomId
                                  ? recentRooms.find((r) => r.id === room.roomId)
                                  : undefined;
                                const nick = matchedRecent?.nickname || room.nickname;
                                const formattedCode =
                                  room.roomName === "Unknown room"
                                    ? "Unknown room"
                                    : room.literalRoom
                                      ? room.roomName
                                      : formatRoomCodeDisplay(room.roomName);
                                const label = nick || formattedCode;
                                return (
                                  <div
                                    key={room.roomHash}
                                    className="py-1.5 flex items-center justify-between gap-2.5 text-xs"
                                  >
                                    <div className="min-w-0 flex items-center gap-1.5">
                                      <span className="truncate font-medium text-white">
                                        {label}
                                      </span>
                                      {nick && room.roomName !== "Unknown room" && (
                                        <span className="text-[10.5px] text-muted num shrink-0">
                                          {formattedCode}
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                      <span className="text-[11px] font-medium text-secondary num">
                                        {formatBytesCompact(room.sizeBytes)}
                                      </span>
                                      <button
                                        type="button"
                                        disabled={storageBusyAction !== null}
                                        title={`Delete chat history for ${label}`}
                                        aria-label={`Delete chat history for ${label}`}
                                        onClick={async () => {
                                          setStorageBusyAction(`chat:${room.roomHash}`);
                                          setConfirmClearAllChats(false);
                                          try {
                                            await deleteChatHistoryRoom(
                                              room.roomHash,
                                              room.roomId || undefined,
                                            );
                                            await refreshStorageStats();
                                          } catch (err) {
                                            pushNote(
                                              "error",
                                              formatUserError(
                                                err,
                                                "Could not delete room chat history.",
                                              ),
                                              5000,
                                              "settings-cache",
                                            );
                                          } finally {
                                            setStorageBusyAction(null);
                                          }
                                        }}
                                        className="ep-press p-1 rounded-lg text-muted hover:text-bad hover:bg-white/[0.08] cursor-pointer disabled:opacity-40"
                                      >
                                        <PlayerTrashIcon size={12} />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-white">Temporary Cache</div>
                              <div className="text-[11px] text-secondary">
                                {storageStats
                                  ? `${formatBytesCompact(totalCacheBytes)} · thumbnails, subtitles & updates`
                                  : "Thumbnails, subtitles & update packages"}
                              </div>
                            </div>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={storageBusyAction !== null}
                              onClick={async () => {
                                setStorageBusyAction("all");
                                try {
                                  await storageClearCache("all");
                                  clearThumbnailCache();
                                  clearLocalMatchCache();
                                  await refreshStorageStats();
                                  pushNote(
                                    "success",
                                    "Cleared all regenerable caches.",
                                    3400,
                                    "settings-cache",
                                  );
                                } finally {
                                  setStorageBusyAction(null);
                                }
                              }}
                            >
                              Clear
                            </Button>
                          </div>

                          <div className="pt-1">
                            <button
                              type="button"
                              onClick={() => setCacheDetailsExpanded((v) => !v)}
                              className="text-[11px] text-secondary hover:text-white transition-colors cursor-pointer"
                            >
                              {cacheDetailsExpanded
                                ? "▾ Hide breakdown & thumbnail limit"
                                : "▸ Breakdown & thumbnail cache limit"}
                            </button>

                            {cacheDetailsExpanded && (
                              <div className="mt-2.5 rounded-xl bg-white/[0.03] p-3 space-y-2.5 text-[11px]">
                                <div className="flex items-center justify-between text-secondary">
                                  <span>Your data (ratings, progress, settings)</span>
                                  <span className="text-white num">
                                    {storageStats
                                      ? formatBytesCompact(storageStats.userdataBytes)
                                      : "—"}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between text-secondary">
                                  <span>
                                    Seekbar thumbnails (
                                    {storageStats ? `${storageStats.thumbsFiles} sprites` : "—"})
                                  </span>
                                  <span className="text-white num">
                                    {storageStats
                                      ? formatBytesCompact(storageStats.thumbsBytes)
                                      : "—"}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between text-secondary">
                                  <span>
                                    Subtitle cache (
                                    {storageStats ? `${storageStats.subtitlesFiles} files` : "—"})
                                  </span>
                                  <span className="text-white num">
                                    {storageStats
                                      ? formatBytesCompact(storageStats.subtitlesBytes)
                                      : "—"}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between text-secondary">
                                  <span>Other cache &amp; updates</span>
                                  <span className="text-white num">
                                    {storageStats
                                      ? formatBytesCompact(storageStats.otherCacheBytes)
                                      : "—"}
                                  </span>
                                </div>
                                <div className="pt-2 flex items-center justify-between gap-3">
                                  <span className="text-muted">Thumbnail limit</span>
                                  <SegmentedTabs<"12" | "24" | "50" | "100">
                                    ariaLabel="Thumbnail cache limit"
                                    size="sm"
                                    value={
                                      ([12, 24, 50, 100].includes(thumbCacheCapMb)
                                        ? String(thumbCacheCapMb)
                                        : "24") as "12" | "24" | "50" | "100"
                                    }
                                    onChange={(mbStr) => {
                                      const mb = Number(mbStr);
                                      setThumbCacheCapMb(mb);
                                      void storageSetThumbCapMb(mb)
                                        .then(() => refreshStorageStats())
                                        .catch(() => undefined);
                                    }}
                                    items={[
                                      { value: "12", label: "12 MB" },
                                      { value: "24", label: "24 MB" },
                                      { value: "50", label: "50 MB" },
                                      { value: "100", label: "100 MB" },
                                    ]}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </>
                  );
                })()}

              </div>
            )}

            {tab === "updates" && (
              <div className="anim-tab-in space-y-5 px-3">
                {/* 1. Version Status & Primary Action Header */}
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-block h-2 w-2 rounded-full shrink-0 ${
                          availability === "downloadedReady"
                            ? "bg-ok"
                            : availability === "updateAvailable"
                              ? "bg-accent"
                              : availability === "unsupportedUpgrade"
                                ? "bg-bad"
                                : "bg-ok/75"
                        }`}
                      />
                      <span className="text-[14px] font-semibold text-white">
                        Epilod Party v{updateStatus?.currentVersion ?? "0.1.0"}
                      </span>
                    </div>
                    <p className="text-xs text-secondary leading-relaxed">
                      {availability === "downloadedReady" && availableRelease
                        ? `Version ${availableRelease.version} is ready to install`
                        : availability === "updateAvailable" && availableRelease
                          ? `Version ${availableRelease.version} is available · ${formatBytesCompact(
                              updateStatus?.effectiveSizeBytes &&
                                updateStatus.effectiveSizeBytes > 0
                                ? updateStatus.effectiveSizeBytes
                                : availableRelease.sizeBytes,
                            )}${updateStatus?.isPatchUpdate ? " (Quick Patch)" : ""}`
                          : updateStatus?.message ?? "You’re on the latest version"}
                      {!availableRelease && lastCheckedLabel && (
                        <span className="text-muted"> · Checked at {lastCheckedLabel}</span>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {availability === "downloadedReady" && availableRelease ? (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={isApplyingUpdate}
                        onClick={() => void applyAndRestartUpdate()}
                      >
                        <AppResetIcon
                          clockwise
                          size={14}
                          className={isApplyingUpdate ? "animate-spin" : ""}
                        />
                        {isApplyingUpdate
                          ? "Launching Updater..."
                          : `Restart & Update to v${availableRelease.version}`}
                      </Button>
                    ) : isDownloadingUpdate ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void cancelUpdateDownload()}
                      >
                        <PlayerPauseIcon size={14} />
                        Pause
                      </Button>
                    ) : availability === "updateAvailable" && availableRelease ? (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => void startUpdateDownload()}
                      >
                        <AppDownloadIcon size={14} />
                        {isUpdatePaused ? "Resume" : `Download v${availableRelease.version}`}
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={isCheckingUpdates || isApplyingUpdate}
                        onClick={() => void checkForUpdates(false)}
                      >
                        <AppResetIcon
                          clockwise
                          size={14}
                          className={isCheckingUpdates ? "animate-spin" : ""}
                        />
                        {isCheckingUpdates ? "Checking..." : "Check for Updates"}
                      </Button>
                    )}
                  </div>
                </div>

                {/* 2. Sleek Unboxed Download Progress */}
                {(isDownloadingUpdate || isUpdatePaused || updateProgress?.stage === "verifying") &&
                  updateProgress && (
                    <div className="space-y-1.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="ep-scrubber-fill h-full w-full origin-left transition-transform duration-150 ease-out"
                          style={{ transform: `scaleX(${progressFraction})` }}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-secondary truncate num">
                          {updateProgress.totalBytes > 0
                            ? `${formatBytesCompact(updateProgress.downloadedBytes)} of ${formatBytesCompact(updateProgress.totalBytes)}`
                            : updateProgress.message}
                          {updateProgress.speedBps > 0 && (
                            <span className="text-muted"> · {formatTransferSpeed(updateProgress.speedBps)}</span>
                          )}
                        </span>
                        <span className="num font-semibold text-accent-soft shrink-0">
                          {Math.round(updateProgress.percent)}%
                        </span>
                      </div>
                    </div>
                  )}

                {updateError && (
                  <p className="text-xs text-bad bg-bad/10 rounded-xl px-3 py-2">
                    {updateError}
                  </p>
                )}

                {/* 3. Open, Readable Release Notes */}
                {availableRelease && releaseNoteItems.length > 0 && (
                  <div className="pt-2 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        What’s New in v{availableRelease.version}
                      </span>
                      <button
                        type="button"
                        disabled={isCheckingUpdates || isDownloadingUpdate || isApplyingUpdate}
                        onClick={() => void checkForUpdates(false)}
                        className="ep-press text-[11px] font-medium text-secondary hover:text-white cursor-pointer disabled:opacity-45"
                      >
                        {isCheckingUpdates ? "Checking…" : "Check again"}
                      </button>
                    </div>
                    <ul className="space-y-2.5">
                      {releaseNoteItems.map((item, idx) => (
                        <li
                          key={`${idx}-${item.title ?? item.body.slice(0, 16)}`}
                          className="flex items-start gap-2.5"
                        >
                          <span
                            className="mt-[7px] h-1.5 w-1.5 rounded-full bg-accent-soft shrink-0"
                            aria-hidden="true"
                          />
                          <div className="min-w-0 space-y-0.5">
                            {item.title && (
                              <div className="text-[13px] font-medium text-white leading-snug">
                                {item.title}
                              </div>
                            )}
                            <div className="text-xs text-secondary leading-relaxed">
                              {item.segments.map((seg, segIdx) =>
                                seg.bold ? (
                                  <strong key={segIdx} className="font-semibold text-white">
                                    {seg.text}
                                  </strong>
                                ) : (
                                  <span key={segIdx}>{seg.text}</span>
                                ),
                              )}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* 4. Automatic Updates */}
                <div className="pt-2 space-y-2.5">
                  <div className="flex items-center gap-1.5">
                    <div className="text-[13px] font-medium text-white">Automatic Updates</div>
                    <InfoTipDot tip="Auto installs updates in the background; Notify checks and lets you download manually" />
                  </div>
                  <SegmentedTabs<"auto" | "notify" | "manual">
                    ariaLabel="App update behavior"
                    size="sm"
                    fullWidth
                    value={autoDownloadUpdates ? "auto" : autoCheckUpdates ? "notify" : "manual"}
                    items={[
                      { value: "auto", label: "Auto" },
                      { value: "notify", label: "Notify" },
                      { value: "manual", label: "Manual" },
                    ]}
                    onChange={(mode) => {
                      if (mode === "auto") {
                        setAutoCheckUpdates(true);
                        setAutoDownloadUpdates(true);
                      } else if (mode === "notify") {
                        setAutoCheckUpdates(true);
                        setAutoDownloadUpdates(false);
                      } else {
                        setAutoCheckUpdates(false);
                        setAutoDownloadUpdates(false);
                      }
                    }}
                  />
                </div>
              </div>
            )}

            {tab === "server" && (
              <div className="anim-tab-in space-y-4">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <div className="text-xs font-medium text-white">Sync Server</div>
                    <InfoTipDot tip="Everyone uses Epilod Cloud so 6-digit room codes always match." />
                  </div>
                  <div className="ep-glass-input rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-white">Epilod Cloud</span>
                    <span className="text-[11px] text-secondary">Cloudflare Edge · TLS</span>
                  </div>
                </div>

                <TextField
                  label="Room Password (Optional)"
                  type="password"
                  value={passwordDraft}
                  maxLength={128}
                  placeholder="Kept in memory for this session only"
                  onChange={(e) => setPasswordDraft(e.target.value)}
                  hint="Never saved to disk."
                />

                <div className="flex items-center justify-end pt-1">
                  <Button variant="primary" size="sm" onClick={handleSaveServer}>
                    <AppCheckIcon size={13} />
                    Save Password
                  </Button>
                </div>

                <div className="pt-1">
                  <ComfortSwitchRow
                    flush
                    title="Allow Shared LAN Folders (UNC / SMB)"
                    description="Permit opening movies from mapped network paths on your home Wi-Fi."
                    checked={allowNetworkShares}
                    onChange={(allow) => {
                      setStoreAllowShares(allow);
                      void setAllowNetworkShares(allow);
                    }}
                  />
                </div>

                <div className="pt-2 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white">Media Library Folders</div>
                      <div className="text-[11px] text-secondary leading-snug">
                        Automatically searched alongside Videos &amp; Downloads when friends load a show or movie.
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        if (!isDesktop()) return;
                        void openDialog({
                          directory: true,
                          multiple: false,
                          title: "Add Media Library Folder",
                        }).then((chosen) => {
                          if (typeof chosen === "string" && chosen) {
                            addCustomLibraryFolder(chosen);
                            clearLocalMatchCache();
                          }
                        });
                      }}
                    >
                      Add Folder…
                    </Button>
                  </div>

                  {customLibraryFolders.length > 0 ? (
                    <div className="space-y-1">
                      {customLibraryFolders.map((folder) => (
                        <div
                          key={folder}
                          className="ep-menu-row rounded-xl px-3 py-1.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="truncate text-primary" title={folder}>
                            {folder}
                          </span>
                          <button
                            type="button"
                            aria-label={`Remove ${folder}`}
                            onClick={() => {
                              removeCustomLibraryFolder(folder);
                              clearLocalMatchCache();
                            }}
                            className="ep-press p-1 rounded-lg text-muted hover:text-bad hover:bg-white/[0.08] shrink-0 cursor-pointer"
                          >
                            <AppCloseIcon size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted">
                      No extra folders added yet (Videos, Downloads, Desktop, and saved series folders are already included).
                    </p>
                  )}
                </div>
              </div>
            )}

            {tab === "logs" && (
              <div className="anim-tab-in space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] text-muted truncate">
                    {logsPath || "Session log"}
                  </p>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        const redact = (s: string) =>
                          s
                            .replace(/[A-Za-z]:\\Users\\[^\\/\s]+/gi, "C:\\Users\\<redacted>")
                            .replace(/\/(Users|home)\/[^/\s]+/g, "/$1/<redacted>")
                            .replace(/(password\s*[:=]\s*)\S+/gi, "$1<redacted>");
                        const lines = logs
                          .slice(-200)
                          .map(
                            (e) =>
                              `[${new Date(e.tsMs).toISOString()}] [${e.level.toUpperCase()}] [${e.target}] ${redact(e.message)}`,
                          );
                        const report = [
                          `Epilod Party Diagnostic Report`,
                          `App Version: ${updateStatus?.currentVersion ?? "unknown"}`,
                          `Platform: ${typeof navigator !== "undefined" ? navigator.userAgent : "unknown"}`,
                          `--- Recent Logs (${lines.length}) ---`,
                          ...lines,
                        ].join("\n");
                        void navigator.clipboard
                          ?.writeText(report)
                          .then(() => {
                            setReportCopied(true);
                            if (reportCopyTimerRef.current !== null) {
                              window.clearTimeout(reportCopyTimerRef.current);
                            }
                            reportCopyTimerRef.current = window.setTimeout(() => {
                              setReportCopied(false);
                              reportCopyTimerRef.current = null;
                            }, 2000);
                            pushNote("success", "Diagnostic report copied (paths & passwords redacted).", 3400, "diag-copy");
                          })
                          .catch(() => pushNote("error", "Could not copy diagnostic report.", 5000, "diag-copy"));
                      }}
                    >
                      {reportCopied ? (
                        <>
                          <AppCheckIcon size={13} className="text-ok anim-pop-in" />
                          <span className="text-ok">Copied</span>
                        </>
                      ) : (
                        "Copy diagnostic report"
                      )}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => void loadLogs()}>
                      <AppResetIcon clockwise size={14} className={logsLoading ? "animate-spin" : ""} />
                      Refresh
                    </Button>
                  </div>
                </div>

                <div className="ep-glass-tray h-64 overflow-hidden rounded-2xl py-2 flex flex-col">
                  <div className="ep-settings-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 py-1 ep-mono-log text-[11px] space-y-1">
                    {logs.length === 0 ? (
                      <p className="text-muted p-2">No diagnostic events recorded yet.</p>
                    ) : (
                      logs.map((entry, idx) => (
                        <div key={`${entry.tsMs}-${idx}`} className="flex items-start gap-2 leading-snug">
                          <span
                            className={`uppercase shrink-0 w-10 ${
                              entry.level === "error"
                                ? "text-bad"
                                : entry.level === "warn"
                                  ? "text-warn"
                                  : "text-muted"
                            }`}
                          >
                            {entry.level}
                          </span>
                          <span className="text-secondary shrink-0">[{entry.target}]</span>
                          <span className="text-primary break-words min-w-0">{entry.message}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

interface ActiveSessionInfo {
  deviceId: string;
  username: string;
  connectedAt: number;
  isCurrent: boolean;
}

function ActiveSessionsSection() {
  const [sessions, setSessions] = useState<ActiveSessionInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setStatusMsg(null);
    try {
      const res = await presenceRpc<{ ok?: boolean; sessions?: ActiveSessionInfo[] }>({
        type: "listSessions",
      });
      if (res?.ok && Array.isArray(res.sessions)) {
        setSessions(res.sessions);
      }
    } catch {
      setStatusMsg("Presence channel offline.");
    } finally {
      setLoading(false);
    }
  }, []);

  const handleRevokeOthers = async () => {
    setRevoking(true);
    try {
      const res = await presenceRpc<{ ok?: boolean; revokedCount?: number }>({
        type: "revokeOtherSessions",
      });
      if (res?.ok) {
        setStatusMsg(`Signed out ${res.revokedCount ?? 0} other session(s).`);
        void loadSessions();
      }
    } catch {
      setStatusMsg("Failed to revoke sessions.");
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="px-3 pt-2">
      <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AppLinkedDevicesIcon size={14} className="text-accent-bright shrink-0" />
            <span className="text-xs font-medium text-white">Linked Presence Sessions</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadSessions()}
              className="ep-bar-pill ep-press h-6.5 px-2.5 rounded-full text-[11px] text-secondary hover:text-white cursor-pointer"
            >
              {loading ? "Checking..." : sessions ? "Refresh" : "Check Devices"}
            </button>
            {sessions && sessions.filter((s) => !s.isCurrent).length > 0 && (
              <button
                type="button"
                disabled={revoking}
                onClick={() => void handleRevokeOthers()}
                className="ep-press h-6.5 px-2.5 rounded-full bg-bad/15 hover:bg-bad/25 border border-bad/25 text-[11px] font-medium text-bad cursor-pointer"
              >
                {revoking ? "Signing out..." : "Sign out others"}
              </button>
            )}
          </div>
        </div>
        {statusMsg && <p className="text-[11px] text-secondary">{statusMsg}</p>}
        {sessions && (
          <div className="space-y-1">
            {sessions.map((s) => (
              <div
                key={s.deviceId}
                className="flex items-center justify-between text-[11px] px-2 py-1 rounded-lg bg-white/[0.03]"
              >
                <span className="text-primary truncate">
                  {s.username || "Device"} · <span className="font-mono text-muted">{s.deviceId.slice(0, 12)}</span>
                </span>
                <span className={s.isCurrent ? "text-ok font-medium" : "text-muted"}>
                  {s.isCurrent ? "This device" : "Active"}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
