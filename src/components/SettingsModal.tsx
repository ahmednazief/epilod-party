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
  AppSearchIcon,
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
  OAUTH_NEEDS_PASSPHRASE_CODE,
  completePassphraseRestore,
  readLinkedAccount,
  runOAuthAccountAction,
  syncLinkedAccountBackup,
  unlinkLinkedAccount,
  type LinkedAccountInfo,
  type OAuthProvider,
  type PendingPassphraseRestore,
} from "../lib/oauthRecovery";
import { DiscordRecoveryGuideModal } from "./ui/DiscordRecoveryGuide";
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
import { getLocale, useI18n, switchLocaleWithTransition, type TranslationKey } from "../i18n";
import { formatPlural } from "../i18n/plural";
import { useModalFocusTrap } from "../lib/useModalFocusTrap";
import { searchSettings, type SettingsSearchItem } from "../lib/settingsSearchIndex";
import { FALLBACK_APP_VERSION } from "../lib/appVersion";
import { maskPeerDisplayName } from "../lib/syncController";
import { requestConfirm } from "../store/useConfirmStore";
import {
  clearGrantedWebviewPermissions,
  getGrantedWebviewPermissionsCount,
} from "./ui/WebviewPermissionModal";
import { useNotificationStore } from "../store/useNotificationStore";
import { useConfirmStore } from "../store/useConfirmStore";
import { useNotificationPrefsStore } from "../store/useNotificationPrefsStore";
import { formatUserError } from "../lib/errors";
import { buildRatingsExportJson } from "../lib/ratingsExport";
import { useRatingStore } from "../store/useRatingStore";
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
import { AvatarPicker, preloadAvatarStudio, ProfileAvatar } from "./ui/ProfileAvatar";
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
  settingId,
  title,
  description,
  tip,
  checked,
  onChange,
  flush = false,
}: {
  settingId?: string;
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
      data-setting-id={settingId}
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`ep-menu-row ep-press w-full flex items-center justify-between gap-4 text-start cursor-pointer ${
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
      <div dir="ltr" className="relative h-2 rounded-full bg-white/10 overflow-hidden">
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
            ? (getLocale() === "ar" ? "ضبط تلقائي حسب هدوء الغرفة" : "Auto-adjusting to your room")
            : (getLocale() === "ar" ? `حساسية يدوية: ${sensitivityDb} dB` : `Manual threshold: ${sensitivityDb} dB`)}
        </span>
        <span className={voiceGateOpen ? "text-ok font-medium" : "text-muted"}>
          {voiceGateOpen
            ? (getLocale() === "ar" ? "يتحدث" : "Speaking")
            : (getLocale() === "ar" ? "هادئ" : "Quiet")}
          {!autoSensitivity && ` (${Math.round(voiceLevelDb)} dB)`}
        </span>
      </div>
    </div>
  );
});

export function SettingsModal({ open, onClose, onApplyServerConfig }: SettingsModalProps) {
  const { mounted, exiting } = useAnimatedPresence(open, 200);
  if (!mounted) return null;
  return (
    <SettingsModalContent
      open={open}
      exiting={exiting}
      onClose={onClose}
      onApplyServerConfig={onApplyServerConfig}
    />
  );
}

function SettingsModalContent({
  open,
  exiting,
  onClose,
  onApplyServerConfig,
}: SettingsModalProps & { exiting: boolean }) {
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
  const autoMiniModeOnBlur = useAppStore((s) => s.autoMiniModeOnBlur);
  const minimizeToTrayOnClose = useAppStore((s) => s.minimizeToTrayOnClose);
  const discordRpcEnabled = useAppStore((s) => s.discordRpcEnabled);
  const discordRpcPrivacy = useAppStore((s) => s.discordRpcPrivacy);
  const discordRpcAllowJoin = useAppStore((s) => s.discordRpcAllowJoin);
  const { locale, dir, t } = useI18n();
  const isAr = locale === "ar";
  const [discordRpcStatus, setDiscordRpcStatus] = useState<{
    connected: boolean;
    configured: boolean;
  } | null>(null);

  useEffect(() => {
    if (!open || !discordRpcEnabled || !isDesktop()) return;
    let cancelled = false;
    void import("../lib/discordRpc")
      .then(async (m) => {
        await m.ensureDiscordRpcAppId(serverEndpoint);
        return m.getDiscordRpcStatus();
      })
      .then((st) => {
        if (!cancelled) setDiscordRpcStatus(st);
      })
      .catch(() => {
        if (!cancelled) setDiscordRpcStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, discordRpcEnabled, serverEndpoint]);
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
  const [openStudioSeq, setOpenStudioSeq] = useState(0);
  const [telemetryEnabled, setTelemetryEnabledState] = useState<boolean>(() => isTelemetryEnabled());
  const setServerEndpoint = useAppStore((s) => s.setServerEndpoint);
  const setServerPassword = useAppStore((s) => s.setServerPassword);
  const setStoreAllowShares = useAppStore((s) => s.setAllowNetworkShares);
  const setHideParticipants = useAppStore((s) => s.setHideParticipants);
  const setHashFilenames = useAppStore((s) => s.setHashFilenames);
  const setAutoMiniModeOnBlur = useAppStore((s) => s.setAutoMiniModeOnBlur);
  const setMinimizeToTrayOnClose = useAppStore((s) => s.setMinimizeToTrayOnClose);
  const setDiscordRpcEnabled = useAppStore((s) => s.setDiscordRpcEnabled);
  const setDiscordRpcPrivacy = useAppStore((s) => s.setDiscordRpcPrivacy);
  const setDiscordRpcAllowJoin = useAppStore((s) => s.setDiscordRpcAllowJoin);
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
  const voiceAecEnabled = useVoiceStore((s) => s.aecEnabled);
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
  const [voiceDevicesRefreshing, setVoiceDevicesRefreshing] = useState(false);
  const voiceRefreshTimerRef = useRef<number | null>(null);
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [chatHistoryRooms, setChatHistoryRooms] = useState<ChatRoomStorageInfo[]>([]);
  const [confirmClearAllChats, setConfirmClearAllChats] = useState(false);
  const [chatRoomsExpanded, setChatRoomsExpanded] = useState(false);
  const [cacheDetailsExpanded, setCacheDetailsExpanded] = useState(false);
  const [snapshotsExpanded, setSnapshotsExpanded] = useState(false);
  const [storageLoading, setStorageLoading] = useState(false);
  const [storageBusyAction, setStorageBusyAction] = useState<string | null>(null);
  const ratedCount = useRatingStore((s) => Object.keys(s.personalByMediaId).length);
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
  const [discordGuideOpen, setDiscordGuideOpen] = useState(false);
  const [legacyPassPrompt, setLegacyPassPrompt] = useState<{
    mode: "restore" | "sync";
    pendingRestore?: PendingPassphraseRestore;
  } | null>(null);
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
      setGrantedWebviewPermCount(getGrantedWebviewPermissionsCount());
      void refreshStorageStats();
    } else if (!open) {
      setPendingRestore(null);
      setConfirmClearAllChats(false);
      setDiscordGuideOpen(false);
      setLegacyPassPrompt(null);
      setOauthPassphrase("");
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
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSearchIdx, setActiveSearchIdx] = useState(0);
  const [grantedWebviewPermCount, setGrantedWebviewPermCount] = useState(() =>
    getGrantedWebviewPermissionsCount(),
  );
  const [pendingHighlightId, setPendingHighlightId] = useState<string | null>(null);
  const searchResults = useMemo(() => searchSettings(searchQuery), [searchQuery]);
  const isSearching = searchQuery.trim().length > 0;
  const selectSearchResult = useCallback(
    (item: SettingsSearchItem) => {
      if (item.tab === "server" || item.tab === "logs") {
        setAdvancedOpen(true);
      }
      if (
        item.id === "voice-echo" ||
        item.id === "voice-hw-aec" ||
        item.id === "voice-p2p-relay" ||
        item.id === "voice-data-saver"
      ) {
        setVoiceAdvancedOpen(true);
      }
      if (item.id === "opensubtitles-key") {
        setPlaybackAdvancedOpen(true);
      }
      if (avatarStudioOpen) {
        setAvatarStudioOpen(false);
      }
      setTab(item.tab);
      setSearchQuery("");
      setActiveSearchIdx(0);
      setPendingHighlightId(item.id);
    },
    [avatarStudioOpen],
  );
  useEffect(() => {
    setActiveSearchIdx(0);
  }, [searchQuery]);
  const [navIndicator, setNavIndicator] = useState<{ top: number; height: number; visible: boolean }>({
    top: 0,
    height: 0,
    visible: false,
  });
  const [navMorphing, setNavMorphing] = useState(false);
  useModalFocusTrap(open && !exiting && !discordGuideOpen && !avatarStudioOpen, modalSheetRef);

  useEffect(() => {
    if (!open) {
      setSearchQuery("");
      setPendingHighlightId(null);
      setAvatarStudioOpen(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (avatarStudioOpen || discordGuideOpen || useConfirmStore.getState().pending !== null) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyF") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === "Escape" && searchQuery.trim().length > 0) {
        e.preventDefault();
        e.stopPropagation();
        setSearchQuery("");
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, searchQuery, avatarStudioOpen, discordGuideOpen]);

  useEffect(() => {
    if (!pendingHighlightId) return;
    const targetId = pendingHighlightId;
    let cancelled = false;
    let retryTimer: number | null = null;
    let clearTimer: number | null = null;
    const highlightTarget = (isRetry: boolean) => {
      if (cancelled) return;
      const container = contentScrollRef.current;
      const target = container?.querySelector<HTMLElement>(`[data-setting-id="${targetId}"]`);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.remove("ep-setting-highlight");
        void target.offsetWidth;
        target.classList.add("ep-setting-highlight");
        clearTimer = window.setTimeout(() => target.classList.remove("ep-setting-highlight"), 1400);
        setPendingHighlightId(null);
      } else if (!isRetry) {
        retryTimer = window.setTimeout(() => highlightTarget(true), 220);
      } else {
        setPendingHighlightId(null);
      }
    };
    const timer = window.setTimeout(() => highlightTarget(false), 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (clearTimer !== null) window.clearTimeout(clearTimer);
    };
  }, [pendingHighlightId, tab]);

  useLayoutEffect(() => {
    const wrap = navTrackRef.current;
    if (!wrap) return;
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
  }, [tab, advancedOpen]);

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
            getLocale() === "ar"
              ? `تم ضبط حساسية الميكروفون تلقائياً على ${Math.round(cal.recommendedDb)} dB.`
              : `Mic calibrated: threshold set to ${Math.round(cal.recommendedDb)} dB.`,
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
      if (voiceRefreshTimerRef.current !== null) {
        window.clearTimeout(voiceRefreshTimerRef.current);
      }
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
        setHotkeyMessage({
          kind: "error",
          text:
            check.reason ??
            (getLocale() === "ar" ? "اختصار غير صالح." : "Invalid hotkey."),
        });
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
    if (!open || exiting || capturingBind || discordGuideOpen || avatarStudioOpen) return;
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
  }, [open, exiting, capturingBind, discordGuideOpen, avatarStudioOpen, onClose]);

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

  const handleSaveServer = () => {
    setServerEndpoint(CLOUD_ENDPOINT);
    setServerPassword(passwordDraft);
    onApplyServerConfig?.(CLOUD_ENDPOINT, passwordDraft);
    pushNote("success", isAr ? "تم تحديث كلمة سر الغرفة." : "Room password updated.");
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
      className="fixed inset-0 z-[95] flex items-center justify-center p-4"
      role="dialog"
      dir={dir}
      aria-modal="true"
      aria-label={t("settings.title")}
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
        } ${
          !exiting && (avatarStudioOpen || discordGuideOpen)
            ? "scale-[0.985] opacity-75"
            : ""
        } transition-[transform,opacity] duration-250 ease-out relative z-10 w-full max-w-[696px] h-[548px] max-h-[86vh] rounded-[28px] overflow-hidden grid grid-cols-12 focus:outline-none`}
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
            {navIndicator.height > 0 && !isSearching && (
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
                <h2 className="text-sm font-semibold tracking-tight text-white">{t("settings.title")}</h2>
              </div>

              <div className="px-1">
                <div className="flex items-center gap-2 h-8 px-2.5 rounded-xl bg-white/[0.06] border border-white/[0.08] focus-within:border-accent/50 transition-colors">
                  <AppSearchIcon size={13} className="text-muted shrink-0" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (!isSearching || searchResults.length === 0) return;
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setActiveSearchIdx((idx) => (idx + 1) % searchResults.length);
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setActiveSearchIdx((idx) => (idx - 1 + searchResults.length) % searchResults.length);
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        const chosen = searchResults[activeSearchIdx] ?? searchResults[0];
                        if (chosen) selectSearchResult(chosen);
                      }
                    }}
                    placeholder={isAr ? "بحث في الإعدادات…" : "Search settings…"}
                    aria-label={isAr ? "بحث في الإعدادات" : "Search settings"}
                    className="w-full min-w-0 bg-transparent text-[11.5px] text-white placeholder:text-muted/80 focus:outline-none"
                  />
                  {isSearching && (
                    <GlassHoverTip label={isAr ? "مسح البحث" : "Clear search"}>
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery("");
                          searchInputRef.current?.focus();
                        }}
                        aria-label={isAr ? "مسح البحث" : "Clear search"}
                        className="h-4 w-4 rounded-full inline-flex items-center justify-center text-muted hover:text-white cursor-pointer shrink-0"
                      >
                        <AppCloseIcon size={10} />
                      </button>
                    </GlassHoverTip>
                  )}
                </div>
              </div>

              {isSearching ? (
                <div className="space-y-1" role="listbox" aria-label={isAr ? "نتائج البحث" : "Search results"}>
                  {searchResults.length === 0 ? (
                    <div className="px-3 py-6 text-center text-[11.5px] text-muted">
                      {isAr ? "لا توجد إعدادات مطابقة" : "No matching settings"}
                    </div>
                  ) : (
                    searchResults.map((item, idx) => {
                      const activeOpt = idx === activeSearchIdx;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={activeOpt}
                          onMouseEnter={() => setActiveSearchIdx(idx)}
                          onClick={() => selectSearchResult(item)}
                          className={`ep-menu-row ep-press w-full px-3 py-2 flex items-center gap-2.5 text-start cursor-pointer ${
                            activeOpt ? "bg-white/[0.09] text-white" : ""
                          }`}
                        >
                          {renderCategoryIcon(item.tab, false)}
                          <div className="min-w-0 flex-1">
                            <div className="text-[11.5px] font-medium text-white truncate">
                              {isAr ? item.titleAr : item.titleEn}
                            </div>
                            <div className="text-[10px] text-muted truncate">
                              {t(`settings.tab.${item.tab}` as TranslationKey)}
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              ) : (
              <nav className="space-y-1" aria-label={t("settings.title")}>
                {PRIMARY_NAV.map((item) => {
                  const active = tab === item.value;
                  const navLabel = t(`settings.tab.${item.value}` as TranslationKey);
                  return (
                    <button
                      key={item.value}
                      ref={(el) => {
                        navButtonRefs.current[item.value] = el;
                      }}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => setTab(item.value)}
                      className={`ep-menu-row ep-press relative z-10 w-full px-3 py-2 flex items-center gap-2.5 text-start text-xs cursor-pointer ${
                        active ? "text-white font-semibold" : "text-secondary hover:text-white"
                      }`}
                    >
                      {renderCategoryIcon(item.value, active)}
                      <span className="truncate">{navLabel}</span>
                    </button>
                  );
                })}
              </nav>
              )}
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
                  {t("settings.advanced")}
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
                  const navLabel = t(`settings.tab.${item.value}` as TranslationKey);
                  return (
                    <button
                      key={item.value}
                      ref={(el) => {
                        navButtonRefs.current[item.value] = el;
                      }}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => setTab(item.value)}
                      className={`ep-menu-row ep-press relative z-10 w-full px-3 py-2 flex items-center gap-2.5 text-start text-xs cursor-pointer ${
                        active ? "text-white font-semibold" : "text-muted hover:text-white"
                      }`}
                    >
                      {renderCategoryIcon(item.value, active)}
                      <span className="truncate">{navLabel}</span>
                    </button>
                  );
                })}
              </AnimatedCollapse>

              <button
                type="button"
                onClick={() => useAppStore.getState().openShortcuts()}
                className="ep-menu-row ep-press w-full px-3 py-1.5 flex items-center justify-between gap-2 text-start text-[11px] font-medium text-muted hover:text-secondary cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <AppKeyboardIcon size={13} className="shrink-0" />
                  <span className="truncate">{t("settings.shortcuts")}</span>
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
              {t(`settings.heading.${tab}` as TranslationKey)}
            </span>
            <GlassHoverTip label={isAr ? "إغلاق" : "Close"}>
              <button
                type="button"
                onClick={onClose}
                aria-label={t("settings.close")}
                className="ep-bar-icon-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer"
              >
                <AppCloseIcon size={16} />
              </button>
            </GlassHoverTip>
          </div>

          <div
            ref={contentScrollRef}
            className="ep-settings-scroll flex-1 min-h-0 min-w-0 ps-6 pe-[18px] me-1.5 mt-1 mb-4 pb-2 pt-2 overflow-y-auto overflow-x-hidden"
          >
            {tab === "profile" && (
              <div className="anim-tab-in px-3 py-1 space-y-4">
                <div>
                  <div>
                    <div data-setting-id="display-name" className="flex items-end gap-3">
                      <GlassHoverTip label={isAr ? "فتح استوديو الشخصية" : "Open Character Studio"} className="flex shrink-0">
                        <button
                          type="button"
                          onPointerEnter={preloadAvatarStudio}
                          onFocus={preloadAvatarStudio}
                          onClick={() => setOpenStudioSeq((n) => n + 1)}
                          aria-label={isAr ? "فتح استوديو الشخصية" : "Open Character Studio"}
                          className="group/avbtn ep-profile-avatar-trigger flex items-center justify-center shrink-0 rounded-full cursor-pointer"
                        >
                          <ProfileAvatar
                            avatarId={avatarId}
                            size={40}
                            className="ring-1 ring-white/15 shadow-[0_6px_18px_rgba(0,0,0,0.42)] transition-[box-shadow,transform] duration-180 group-hover/avbtn:ring-white/35"
                          />
                        </button>
                      </GlassHoverTip>
                      <div className="flex-1 min-w-0">
                        <TextField
                          label={t("home.displayName")}
                          value={username}
                          maxLength={48}
                          dir="auto"
                          className="rtl:text-right"
                          placeholder={t("profile.placeholder")}
                          labelSlot={<InfoTipDot tip={t("profile.tagHelper")} />}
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
                  </div>
                </div>

                <div data-setting-id="avatar">
                  <AvatarPicker
                    value={avatarId}
                    onChange={setAvatarId}
                    compact
                    parentOpen={open}
                    openStudioSeq={openStudioSeq}
                    onStudioModeChange={setAvatarStudioOpen}
                  />
                </div>
              </div>
            )}

            {tab === "appearance" && (
              <div className="anim-tab-in space-y-1">
                <div data-setting-id="language" className="px-3 py-3 space-y-2.5">
                  <div className="flex items-center gap-1.5">
                    <div className="text-xs font-medium text-white">
                      {t("lang.label")}
                    </div>
                    <InfoTipDot tip={t("lang.tip")} />
                  </div>
                  <SegmentedTabs<"en" | "ar">
                    ariaLabel={t("lang.label")}
                    size="sm"
                    fullWidth
                    value={locale}
                    items={[
                      { value: "en", label: "English" },
                      { value: "ar", label: "العربية" },
                    ]}
                    onChange={(next) => {
                      switchLocaleWithTransition(next);
                      playSoundCue("tabSlide");
                    }}
                  />
                </div>
                <div data-setting-id="play-bar-style" className="px-3 py-3 space-y-2.5">
                  <div className="flex items-center gap-1.5">
                    <div className="text-xs font-medium text-white">
                      {t("settings.playBarStyle")}
                    </div>
                    <InfoTipDot
                      tip={
                        isAr
                          ? "يُخفي الشريط كامل العرض تلقائياً أثناء التشغيل وملء الشاشة"
                          : "Full-width bar auto-hides during playback and fullscreen"
                      }
                    />
                  </div>
                  <SegmentedTabs
                    ariaLabel={t("settings.playBarStyle")}
                    size="sm"
                    fullWidth
                    value={fullWidthPlayBar ? "full-width" : "floating"}
                    items={[
                      { value: "full-width", label: t("settings.playBarFullWidth") },
                      { value: "floating", label: t("settings.playBarFloating") },
                    ]}
                    onChange={(mode) => setFullWidthPlayBar(mode === "full-width")}
                  />
                </div>

                <div data-setting-id="play-bar-opacity" className="px-3 py-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-white">
                      {t("settings.playBarOpacity")}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {playBarOpacity !== DEFAULT_PLAY_BAR_OPACITY && (
                        <button
                          type="button"
                          onClick={() => setPlayBarOpacity(DEFAULT_PLAY_BAR_OPACITY)}
                          className="ep-press text-[11px] font-medium text-accent-soft hover:text-white cursor-pointer"
                        >
                          {t("settings.reset")}
                        </button>
                      )}
                      <span dir="ltr" className="text-xs num text-secondary min-w-[34px] text-end">
                        {playBarOpacity}%
                      </span>
                    </div>
                  </div>
                  <Scrubber
                    ariaLabel={t("settings.playBarOpacity")}
                    value={playBarOpacity}
                    min={0}
                    max={100}
                    step={1}
                    alwaysShowThumb
                    formatTooltip={(v) => `${Math.round(v)}%`}
                    onChange={setPlayBarOpacity}
                  />
                  <div dir="ltr" className="flex items-center justify-between text-[10px] text-muted select-none">
                    <span>{t("settings.translucent")}</span>
                    <span>{t("settings.solid")}</span>
                  </div>
                </div>

                <ComfortSwitchRow
                  settingId="calm-motion"
                  title={t("settings.calmMotion")}
                  tip={t("settings.calmMotionTip")}
                  checked={reducedMotion}
                  onChange={setReducedMotion}
                />

                <ComfortSwitchRow
                  settingId="low-power"
                  title={t("settings.lowPower")}
                  tip={t("settings.lowPowerTip")}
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
                    {isAr ? "التشغيل والحلقات" : "Playback & Episodes"}
                  </div>
                  <div data-setting-id="skip-intro-mode" className="px-3 py-2.5 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <div className="text-[13px] font-medium text-white">{isAr ? "تخطي المقدمة" : "Skip Intro"}</div>
                      <InfoTipDot tip={isAr ? "يتعرف على شارة البداية ويعرض زر تخطي أو يتخطاها تلقائياً" : "Detects opening credits to show a skip pill or skip automatically"} />
                    </div>
                    <SegmentedTabs<SkipIntroMode>
                      ariaLabel={isAr ? "وضع تخطي المقدمة" : "Skip Intro mode"}
                      size="sm"
                      fullWidth
                      value={skipIntroMode}
                      onChange={setSkipIntroMode}
                      items={[
                        { value: "off", label: isAr ? "إيقاف" : "Off" },
                        { value: "manual", label: isAr ? "يدوي" : "Manual" },
                        { value: "auto", label: isAr ? "تخطي تلقائي" : "Auto-Skip" },
                      ]}
                    />
                  </div>

                  <div data-setting-id="outro-next-mode" className="px-3 py-2.5 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <div className="text-[13px] font-medium text-white">{isAr ? "الحلقة التالية في النهاية" : "Next Episode on Outro"}</div>
                      <InfoTipDot tip={isAr ? "يتعرف على تتر النهاية ويعرض زر الحلقة التالية أو ينتقل تلقائياً" : "Detects end credits to offer Next Episode or advance automatically"} />
                    </div>
                    <SegmentedTabs<OutroNextMode>
                      ariaLabel={isAr ? "وضع الحلقة التالية" : "Next Episode on Outro mode"}
                      size="sm"
                      fullWidth
                      value={outroNextMode}
                      onChange={setOutroNextMode}
                      items={[
                        { value: "off", label: isAr ? "إيقاف" : "Off" },
                        { value: "manual", label: isAr ? "يدوي" : "Manual" },
                        { value: "auto", label: isAr ? "انتقال تلقائي" : "Auto-Next" },
                      ]}
                    />
                  </div>

                  <ComfortSwitchRow
                    settingId="remember-position"
                    title={isAr ? "تذكّر موضع المشاهدة" : "Remember playback position"}
                    tip={isAr ? "يستكمل الفيديوهات الفردية من حيث توقفت" : "Resumes solo videos from where you left off"}
                    checked={rememberPlaybackPosition}
                    onChange={setRememberPlaybackPosition}
                  />

                  <ComfortSwitchRow
                    settingId="track-watched"
                    title={isAr ? "تتبع الحلقات المُشاهدة" : "Track watched episodes"}
                    tip={isAr ? "يحدد الحلقات كمُشاهدة محلياً بعد تجاوز 90%" : "Marks episodes watched after 90% locally"}
                    checked={trackWatchedEpisodes}
                    onChange={setTrackWatchedEpisodes}
                  />

                  <ComfortSwitchRow
                    settingId="outro-rating"
                    title={isAr ? "تقييم نهاية الحلقة (1–10)" : "Outro rating vote (1–10)"}
                    tip={isAr ? "يعرض بطاقة تقييم الغرفة عند نهاية الأفلام والحلقات" : "Shows a room rating card at the end of movies and episodes"}
                    checked={outroRatingEnabled}
                    onChange={setOutroRatingEnabled}
                  />

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <ComfortSwitchRow
                        settingId="seekbar-thumbs"
                        title={isAr ? "معاينة مصغرة على شريط التقديم" : "Seekbar thumbnail previews"}
                        tip={isAr ? "يعرض معاينة الإطارات عند مرور الماوس على شريط التقديم" : "Shows video frame previews when hovering the seekbar"}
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
                              .push(
                                "info",
                                isAr
                                  ? bytes > 0
                                    ? `تم مسح ${mb} MB من الصور المصغرة المؤقتة.`
                                    : "الملفات المؤقتة للصور فارغة بالفعل."
                                  : bytes > 0
                                    ? `Cleared ${mb} MB of thumbnail cache.`
                                    : "Thumbnail cache is already empty.",
                              );
                          });
                        }}
                        className="shrink-0 whitespace-nowrap text-[11px] font-medium px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-secondary hover:text-white transition-colors cursor-pointer"
                      >
                        {isAr ? "مسح المؤقتة" : "Clear cache"}
                      </button>
                    )}
                  </div>
                </div>

                {/* 2. Subtitles */}
                <div className="pt-2 space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted px-3 pb-0.5">
                    {isAr ? "الترجمة" : "Subtitles"}
                  </div>
                  <div data-setting-id="auto-fetch-subs" className="px-3 py-2.5 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <div className="text-[13px] font-medium text-white">
                        {isAr ? "جلب الترجمة تلقائياً" : "Auto-Fetch Online Subtitles"}
                      </div>
                      <InfoTipDot tip={isAr ? "يبحث تلقائياً عن ترجمة مطابقة عند فتح أي فيديو" : "Automatically finds matching subtitles when opening a video"} />
                    </div>
                    <SegmentedTabs<AutoFetchSubtitleMode>
                      ariaLabel={isAr ? "وضع جلب الترجمة تلقائياً" : "Auto-Fetch Subtitles mode"}
                      size="sm"
                      fullWidth
                      value={autoFetchSubtitles}
                      onChange={setAutoFetchSubtitles}
                      items={[
                        { value: "off", label: isAr ? "إيقاف" : "Off" },
                        { value: "missing", label: isAr ? "عند عدم وجودها" : "Missing Subs" },
                        { value: "language", label: isAr ? "اللغة المفضلة" : "Preferred Lang" },
                      ]}
                    />
                  </div>

                  <div data-setting-id="preferred-sub-langs" className="px-3 py-2.5 space-y-2">
                    <div className="text-[13px] font-medium text-white">
                      {isAr ? "لغة الترجمة المفضلة" : "Preferred Subtitle Language"}
                    </div>
                    <SelectMenu
                      ariaLabel={isAr ? "لغة الترجمة المفضلة" : "Preferred Subtitle Language"}
                      placement="top"
                      triggerIcon={<MenuEncodingIcon size={13} />}
                      value={preferredSubtitleLangs}
                      options={PREFERRED_SUBTITLE_LANG_OPTIONS.map((opt) => ({
                        value: opt.value,
                        label: isAr ? opt.labelAr : opt.label,
                      }))}
                      onChange={setPreferredSubtitleLangs}
                    />
                  </div>

                  <div data-setting-id="subtitle-font" className="px-3 py-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[13px] font-medium text-white">
                        {isAr ? "الارتفاع الرأسي للترجمة" : "Subtitle Vertical Position"}
                      </div>
                      <span dir="ltr" className="text-xs num text-secondary">{subPos}%</span>
                    </div>
                    <Scrubber
                      ariaLabel={isAr ? "الارتفاع الرأسي للترجمة" : "Subtitle Vertical Position"}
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
                    settingId="bold-subtitles"
                    title={isAr ? "خط ترجمة عريض (Bold)" : "Bold Subtitle Font"}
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
                    settingId="override-fansubs"
                    title={isAr ? "توحيد تنسيق الترجمات الملوّنة" : "Override Styled Fansubs"}
                    tip={isAr ? "يطبق خط وحجم ولون Epilod فوق تنسيقات ASS/SSA المخصصة" : "Applies Epilod's font, size, and color over custom anime ASS/SSA styles"}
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
                    settingId="arabic-punctuation"
                    title={isAr ? "ضبط علامات الترقيم العربية" : "Fix Arabic punctuation"}
                    tip={isAr ? "يحافظ على ترتيب علامات الترقيم والأرقام المختلطة في الترجمة العربية" : "Keeps punctuation and mixed numbers ordered in Arabic subtitles"}
                    checked={fixArabicPunctuation}
                    onChange={setFixArabicPunctuation}
                  />

                  <div className="pt-0.5">
                    <button
                      type="button"
                      aria-expanded={playbackAdvancedOpen}
                      onClick={() => setPlaybackAdvancedOpen((o) => !o)}
                      className="ep-menu-row ep-press w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-start cursor-pointer"
                    >
                      <span className="text-[12.5px] font-medium text-secondary">
                        {isAr ? "متقدم" : "Advanced"}
                      </span>
                      <AppChevronIcon
                        direction={isAr ? "left" : "right"}
                        size={14}
                        className={`text-muted shrink-0 transition-transform duration-200 ${
                          playbackAdvancedOpen ? (isAr ? "-rotate-90" : "rotate-90") : ""
                        }`}
                      />
                    </button>
                    <AnimatedCollapse open={playbackAdvancedOpen} innerClassName="px-3 pt-2 pb-1">
                      <div data-setting-id="opensubtitles-key">
                        <TextField
                          label={isAr ? "مفتاح OpenSubtitles API (اختياري)" : "OpenSubtitles API Key (Optional)"}
                          type="password"
                          value={openSubtitlesApiKey}
                          onChange={(e) => setOpenSubtitlesApiKey(e.target.value)}
                          placeholder={isAr ? "غير مطلوب — البحث المدمج يعمل تلقائياً" : "Not required — built-in search works automatically"}
                          hint={isAr ? "مفتاح REST شخصي من opensubtitles.com لنتائج إضافية." : "Personal opensubtitles.com REST key for extra results."}
                        />
                      </div>
                    </AnimatedCollapse>
                  </div>
                </div>

                {/* 3. Controls & History */}
                <div className="pt-2 space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted px-3 pb-0.5">
                    {isAr ? "التحكم والسجل" : "Controls & History"}
                  </div>
                  <ComfortSwitchRow
                    settingId="global-shortcuts"
                    title={isAr ? "اختصارات عامة (Ctrl+Alt+Space / ← / →)" : "Global shortcuts (Ctrl+Alt+Space / ← / →)"}
                    tip={isAr ? "تشغيل/إيقاف وتقديم/تأخير 10ث حتى لو التطبيق في الخلفية" : "Play/pause and seek 10s even when Epilod Party is in the background"}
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
                    settingId="video-osd"
                    title={isAr ? "تنبيهات داخل الفيديو (OSD)" : "On-screen video notices (OSD)"}
                    tip={isAr ? "يعرض نصاً مختصراً فوق الفيديو عند دخول أو خروج أو إيقاف صديق" : "Shows brief text on video when friends join, leave, or pause"}
                    checked={osdEnabled}
                    onChange={setOsdEnabled}
                  />

                  <div data-setting-id="watch-history" className="px-3 py-2 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <div className="text-[13px] font-medium text-white">
                        {isAr ? "سجل المشاهدة" : "Watch history"}
                      </div>
                      <InfoTipDot tip={isAr ? "يمسح مواضع الاستكمال وعلامات الحلقات المُشاهدة" : "Clears saved resume positions and watched episode marks"} />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        void requestConfirm({
                          title: isAr ? "مسح سجل المشاهدة؟" : "Clear watch history?",
                          message: isAr
                            ? "سيتم مسح جميع مواضع الاستكمال وعلامات الحلقات المُشاهدة وربط المسلسلات بالغرف. لا يمكن التراجع عن ذلك."
                            : "This will clear all saved resume positions, watched episode marks, and room series links. This cannot be undone.",
                          confirmLabel: isAr ? "مسح الكل" : "Clear all",
                          cancelLabel: isAr ? "إلغاء" : "Cancel",
                          tone: "danger",
                        }).then((ok) => {
                          if (!ok) return;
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
                          pushNote("success", isAr ? "تم مسح سجل المشاهدة." : "Watch history cleared.");
                        });
                      }}
                      className={`ep-press px-3 h-8 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium shrink-0 cursor-pointer ${
                        historyCleared
                          ? "bg-ok/15 border border-ok/35 text-ok"
                          : "bg-white/[0.08] hover:bg-white/[0.14] border border-transparent text-secondary hover:text-white"
                      }`}
                    >
                      {historyCleared ? (
                        <>
                          <AppCheckIcon size={13} className="anim-pop-in" />
                          <span>{isAr ? "تم المسح" : "Cleared"}</span>
                        </>
                      ) : (
                        isAr ? "مسح سجل المشاهدة" : "Clear watch history"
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
                      {t("settings.whenPartyOpens")}
                    </div>
                    <div className="text-[11px] text-muted">
                      {t("settings.whenPartyOpensDesc")}
                    </div>
                  </div>
                  <SegmentedTabs<PartyAutoOpenMode>
                    ariaLabel={t("settings.whenPartyOpens")}
                    size="sm"
                    fullWidth
                    value={partyAutoOpenMedia}
                    onChange={setPartyAutoOpenMedia}
                    items={[
                      { value: "auto", label: t("settings.openAuto") },
                      { value: "ask", label: t("settings.askFirst") },
                    ]}
                  />
                </div>

                <ComfortSwitchRow
                  settingId="floating-reactions"
                  title={t("settings.floatingReactions")}
                  tip={t("settings.floatingReactionsTip")}
                  checked={reactionsEnabled}
                  onChange={setReactionsEnabled}
                />

                <ComfortSwitchRow
                  settingId="ambient-chat-peeks"
                  title={t("settings.ambientChatPeeks")}
                  tip={t("settings.ambientChatPeeksTip")}
                  checked={chatPeeksEnabled}
                  onChange={setChatPeeksEnabled}
                />

                <div className="px-3 py-3 space-y-2.5">
                  <div className="text-[13px] font-medium text-white">{t("settings.chatButtonPlacement")}</div>
                  <SegmentedTabs<ChatTriggerPlacement>
                    ariaLabel={t("settings.chatButtonPlacement")}
                    size="sm"
                    fullWidth
                    value={chatTriggerPlacement}
                    onChange={setChatTriggerPlacement}
                    items={[
                      { value: "playbar", label: t("settings.playBar") },
                      { value: "edge", label: t("settings.rightEdge") },
                    ]}
                  />
                </div>

                <div className="px-3 py-3 space-y-2.5">
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-medium text-white">{t("settings.rightEdgeTab")}</div>
                    <div className="text-[11px] text-muted">
                      {t("settings.rightEdgeTabDesc")}
                    </div>
                  </div>
                  <SegmentedTabs<ChatEdgeTabMode>
                    ariaLabel={t("settings.rightEdgeTab")}
                    size="sm"
                    fullWidth
                    value={chatEdgeTabMode}
                    onChange={setChatEdgeTabMode}
                    items={[
                      { value: "hover", label: t("settings.onHover") },
                      { value: "pinned", label: t("settings.always") },
                      { value: "off", label: t("common.off") },
                    ]}
                  />
                  {chatEdgeTabMode !== "off" && (
                    <div className="pt-1 space-y-1.5">
                      <div className="text-[11.5px] font-medium text-secondary">{t("settings.edgeTabShape")}</div>
                      <SegmentedTabs<ChatEdgeTabShape>
                        ariaLabel={t("settings.edgeTabShape")}
                        size="sm"
                        fullWidth
                        value={chatEdgeTabShape}
                        onChange={setChatEdgeTabShape}
                        items={[
                          { value: "pill", label: t("settings.roundedTab") },
                          { value: "circle", label: t("settings.circle") },
                        ]}
                      />
                    </div>
                  )}
                </div>

                <div className="px-3 py-3 space-y-2.5">
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-medium text-white">{t("settings.ephemeralPhotos")}</div>
                    <div className="text-[11px] text-muted">
                      {t("settings.ephemeralPhotosDesc")}
                    </div>
                  </div>
                  <SegmentedTabs<ChatImageMode>
                    ariaLabel={t("settings.ephemeralPhotos")}
                    size="sm"
                    fullWidth
                    value={chatImageMode}
                    onChange={setChatImageMode}
                    items={[
                      { value: "auto", label: t("common.auto") },
                      { value: "tap", label: t("settings.tapToLoad") },
                      { value: "off", label: t("common.off") },
                    ]}
                  />
                </div>

                {chatImageMode !== "off" && (
                  <div className="px-3 py-3 space-y-2.5">
                    <div className="space-y-0.5">
                      <div className="text-[13px] font-medium text-white">{t("settings.photoRetention")}</div>
                      <div className="text-[11px] text-muted">
                        {t("settings.photoRetentionDesc")}
                      </div>
                    </div>
                    <SegmentedTabs<ChatImageRetention>
                      ariaLabel={t("settings.photoRetention")}
                      size="sm"
                      fullWidth
                      value={chatImageRetention}
                      onChange={setChatImageRetention}
                      items={[
                        { value: "30m", label: t("settings.thirtyMins") },
                        { value: "session", label: t("settings.entireSession") },
                      ]}
                    />
                  </div>
                )}

                <ComfortSwitchRow
                  settingId="save-chat-history"
                  title={t("settings.saveChatHistory")}
                  tip={t("settings.saveChatHistoryTip")}
                  checked={saveChatHistory}
                  onChange={setSaveChatHistory}
                />

                <ComfortSwitchRow
                  settingId="party-sound-cues"
                  title={t("settings.partySoundCues")}
                  tip={t("settings.partySoundCuesTip")}
                  checked={soundEffectsEnabled}
                  onChange={(enabled) => {
                    setSoundEffectsEnabled(enabled);
                    if (enabled) {
                      playSoundCue("peerJoined", { forcePreview: true });
                    }
                  }}
                />

                <ComfortSwitchRow
                  settingId="streamer-mode"
                  title={t("settings.streamerMode")}
                  tip={t("settings.streamerModeTip")}
                  checked={hideParticipants}
                  onChange={setHideParticipants}
                />

                <ComfortSwitchRow
                  settingId="private-file-titles"
                  title={t("settings.privateFileTitles")}
                  tip={t("settings.privateFileTitlesTip")}
                  checked={hashFilenames}
                  onChange={setHashFilenames}
                />

                <ComfortSwitchRow
                  settingId="auto-fix-fps"
                  title={t("settings.autoFixFps")}
                  tip={t("settings.autoFixFpsTip")}
                  checked={autoFixFileMismatch}
                  onChange={setAutoFixFileMismatch}
                />

                <ComfortSwitchRow
                  settingId="start-when-ready"
                  title={t("settings.startWhenAllReady")}
                  tip={t("settings.startWhenAllReadyTip")}
                  checked={startWhenAllReady}
                  onChange={setStartWhenAllReady}
                />

                <ComfortSwitchRow
                  settingId="pause-on-leave"
                  title={t("settings.pauseOnLeave")}
                  tip={t("settings.pauseOnLeaveTip")}
                  checked={pauseOnPeerDisconnect}
                  onChange={setPauseOnPeerDisconnect}
                />

                <ComfortSwitchRow
                  settingId="auto-mini-mode"
                  title={t("settings.autoMiniMode")}
                  tip={t("settings.autoMiniModeTip")}
                  checked={autoMiniModeOnBlur}
                  onChange={setAutoMiniModeOnBlur}
                />

                <ComfortSwitchRow
                  settingId="minimize-to-tray"
                  title={t("settings.minimizeToTray")}
                  tip={t("settings.minimizeToTrayTip")}
                  checked={minimizeToTrayOnClose}
                  onChange={setMinimizeToTrayOnClose}
                />

                <div data-setting-id="media-library-folders" className="pt-2 space-y-2.5">
                  <ComfortSwitchRow
                    settingId="discord-rpc"
                    title={t("settings.discordRpc")}
                    tip={t("settings.discordRpcTip")}
                    checked={discordRpcEnabled}
                    onChange={(next) => {
                      setDiscordRpcEnabled(next);
                      if (next && isDesktop()) {
                        void import("../lib/discordRpc")
                          .then(async (m) => {
                            await m.ensureDiscordRpcAppId(serverEndpoint);
                            return m.getDiscordRpcStatus();
                          })
                          .then(setDiscordRpcStatus)
                          .catch(() => setDiscordRpcStatus(null));
                      }
                    }}
                  />
                  <AnimatedCollapse open={discordRpcEnabled}>
                    <div className="space-y-2.5 ps-1">
                      {discordRpcStatus && (
                        <div className="inline-flex items-center gap-1.5 px-1 py-0.5 text-[11px]">
                          <span
                            aria-hidden="true"
                            className={`w-1.5 h-1.5 rounded-full ${
                              !discordRpcStatus.configured
                                ? "bg-amber-300/80"
                                : discordRpcStatus.connected
                                  ? "bg-emerald-400"
                                  : "bg-white/40"
                            }`}
                          />
                          <span className="text-white/75">
                            {!discordRpcStatus.configured
                              ? t("settings.discordNotConfigured")
                              : discordRpcStatus.connected
                                ? t("settings.discordConnected")
                                : t("settings.discordNotDetected")}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-white/75">{t("settings.discordPrivacy")}</span>
                        <SegmentedTabs<"full" | "private">
                          size="sm"
                          ariaLabel={t("settings.discordPrivacy")}
                          value={discordRpcPrivacy}
                          onChange={setDiscordRpcPrivacy}
                          items={[
                            { value: "full", label: t("settings.discordFull") },
                            { value: "private", label: t("settings.discordPrivate") },
                          ]}
                        />
                      </div>
                      <ComfortSwitchRow
                        settingId="discord-allow-join"
                        title={t("settings.discordAllowJoin")}
                        tip={t("settings.discordAllowJoinTip")}
                        checked={discordRpcAllowJoin}
                        onChange={setDiscordRpcAllowJoin}
                      />
                    </div>
                  </AnimatedCollapse>
                </div>

                <ComfortSwitchRow
                  settingId="analytics"
                  title={t("settings.analytics")}
                  tip={t("settings.analyticsTip")}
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
                  settingId="notif-enable"
                  title={isAr ? "تفعيل الإشعارات" : "Enable Notifications"}
                  description={isAr ? "المفتاح الرئيسي لكل التنبيهات والأصوات غير الأساسية" : "Master switch for all non-essential alerts, popups, and notification sounds"}
                  checked={notifPrefs.enabled}
                  onChange={(v) => setNotifPref("enabled", v)}
                />

                {!notifPrefs.enabled && (
                  <div className="rounded-xl bg-white/[0.04] px-3.5 py-2 text-[11.5px] text-secondary">
                    {isAr
                      ? "تم إيقاف كل الإشعارات غير الأساسية. الأخطاء المهمة والرسائل وطلبات الصداقة ستصلك بصمت."
                      : "All non-essential notifications are paused. Critical errors, direct action feedback, messages, and friend requests still arrive silently."}
                  </div>
                )}

                <div
                  className={`space-y-3 transition-opacity duration-200 ${
                    notifPrefs.enabled ? "" : "opacity-50 pointer-events-none"
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="px-3 pb-0.5 text-[11px] font-medium text-muted">
                      {isAr ? "الأصدقاء والغرف" : "Social & Party"}
                    </div>
                    <ComfortSwitchRow
                      settingId="notif-friend-requests"
                      title={isAr ? "طلبات الصداقة" : "Friend Requests"}
                      description={isAr ? "تنبيه عند وصول طلب صداقة جديد" : "Alerts when someone sends you a friend request"}
                      checked={notifPrefs.friendRequests}
                      onChange={(v) => setNotifPref("friendRequests", v)}
                    />
                    <ComfortSwitchRow
                      settingId="notif-friend-updates"
                      title={isAr ? "قبول الصداقة والتحديثات" : "Friend Accepted & Updates"}
                      description={isAr ? "تنبيه عند قبول طلب صداقتك" : "Alerts when a friend request is accepted"}
                      checked={notifPrefs.friendUpdates}
                      onChange={(v) => setNotifPref("friendUpdates", v)}
                    />
                    <ComfortSwitchRow
                      settingId="notif-dm"
                      title={isAr ? "الرسائل الخاصة" : "Direct Messages"}
                      description={isAr ? "إشعارات سريعة عند وصول رسالة خاصة" : "Peek popups and knocks for incoming private messages"}
                      checked={notifPrefs.directMessages}
                      onChange={(v) => setNotifPref("directMessages", v)}
                    />
                    <ComfortSwitchRow
                      settingId="notif-invites"
                      title={isAr ? "دعوات المشاهدة" : "Party Invitations"}
                      description={isAr ? "بطاقات دعوة عائمة من أصدقائك" : "Floating invitation cards from friends"}
                      checked={notifPrefs.partyInvitations}
                      onChange={(v) => setNotifPref("partyInvitations", v)}
                    />
                  </div>

                  <div className="space-y-0.5">
                    <div className="px-3 pb-0.5 text-[11px] font-medium text-muted">
                      {isAr ? "غرفة المشاهدة والتشغيل" : "Watch Room & Playback"}
                    </div>
                    <ComfortSwitchRow
                      settingId="notif-room-events"
                      title={isAr ? "نشاط وأحداث الغرفة" : "Room Activity & Events"}
                      description={isAr ? "تنبيهات الدخول والخروج وإشعارات الدردشة السريعة وحالة الجاهزية" : "Join/leave pills, chat peeks, and ready status chimes"}
                      checked={notifPrefs.roomEvents}
                      onChange={(v) => setNotifPref("roomEvents", v)}
                    />
                    <ComfortSwitchRow
                      settingId="notif-playback"
                      title={isAr ? "تحديثات التشغيل والحلقات" : "Playback & Episode Updates"}
                      description={isAr ? "تنبيهات الحلقة التالية وتحديثات الترجمة" : "Auto-next episode notices and subtitle fetch updates"}
                      checked={notifPrefs.playbackEvents}
                      onChange={(v) => setNotifPref("playbackEvents", v)}
                    />
                  </div>

                  <div className="space-y-0.5">
                    <div className="px-3 pb-0.5 text-[11px] font-medium text-muted">
                      {isAr ? "طرق الوصول" : "Delivery Channels"}
                    </div>
                    <ComfortSwitchRow
                      settingId="notif-desktop"
                      title={isAr ? "إشعارات ويندوز" : "Windows Desktop Notifications"}
                      description={isAr ? "إشعارات ويندوز العائمة عندما يكون التطبيق في الخلفية" : "Floating Windows notifications when the app is minimized or unfocused"}
                      checked={notifPrefs.windowsDesktop}
                      onChange={(v) => setNotifPref("windowsDesktop", v)}
                    />
                    <ComfortSwitchRow
                      settingId="notif-sounds"
                      title={isAr ? "أصوات الإشعارات" : "Notification Sounds"}
                      description={isAr ? "نغمات للرسائل والدعوات وأحداث الغرفة (منفصلة عن أصوات الواجهة)" : "Audio chimes for messages, invites, and room alerts (independent of UI sound effects)"}
                      checked={notifPrefs.notificationSounds}
                      onChange={(v) => setNotifPref("notificationSounds", v)}
                    />
                    <ComfortSwitchRow
                      settingId="notif-streamer-privacy"
                      title={isAr ? "وضع البث (إخفاء نص الرسائل)" : "Streamer Privacy (Hide DM Previews)"}
                      description={isAr ? "إخفاء نص الرسائل الخاصة داخل الإشعارات العائمة وإشعارات ويندوز" : "Mask direct message text inside floating and Windows desktop notifications"}
                      checked={notifPrefs.hideMessagePreview}
                      onChange={(v) => setNotifPref("hideMessagePreview", v)}
                    />
                  </div>

                  <div className="px-3 pt-1">
                    <button
                      type="button"
                      onClick={resetNotifPrefs}
                      className="ep-bar-pill ep-press h-7.5 px-3 rounded-full text-[11px] font-medium text-secondary hover:text-white cursor-pointer"
                    >
                      {isAr ? "استعادة الإعدادات الافتراضية" : "Reset Notification Defaults"}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tab === "voice" && (() => {
              const firstWiredInput = (voiceDevices?.inputs ?? []).find((d) => !d.isBluetooth);
              const bluetoothNoticeText = voiceBtHfpDropped
                ? isAr
                  ? "تحوّلت سماعتك إلى وضع المكالمات (HFP)، مما يقلّل جودة صوت الفيديو."
                  : "Your headset switched to call quality (HFP), which lowers movie audio."
                : voiceDevices?.activeInputIsBluetooth
                  ? isAr
                    ? "ميكروفونات البلوتوث تحوّل السماعات لوضع المكالمات المنخفض على ويندوز وتؤثر على جودة صوت الفيديو."
                    : "Bluetooth mics switch headsets into low-quality call mode on Windows and degrade movie sound."
                  : voiceDevices?.bluetoothSplitNotice ?? null;

              return (
              <div className="anim-tab-in space-y-1">
                <ComfortSwitchRow
                  settingId="voice-enable"
                  title={isAr ? "تفعيل المحادثة الصوتية" : "Enable Voice Chat"}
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
                        {isAr ? "إذن الميكروفون محظور من إعدادات خصوصية ويندوز." : "Microphone permission blocked by Windows Privacy Settings."}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void safeInvoke("open_windows_mic_privacy_settings").catch((err) => {
                            pushNote(
                              "error",
                              formatUserError(
                                err,
                                isAr
                                  ? "تعذّر فتح إعدادات خصوصية الميكروفون في ويندوز."
                                  : "Could not open Windows Microphone Privacy Settings.",
                              ),
                              5000,
                              "voice-privacy",
                            );
                          });
                        }}
                        className="ep-bar-pill ep-press px-2.5 py-1 rounded-full text-[11px] font-medium text-white shrink-0 cursor-pointer"
                      >
                        {isAr ? "فتح الخصوصية" : "Open Privacy"}
                      </button>
                    </div>
                  )}

                  {(voiceStreamStatus === "micBusy" ||
                    voiceStreamStatus === "reconnecting" ||
                    voiceSpeakerLeak ||
                    Boolean(bluetoothNoticeText)) && (
                    <div className="rounded-xl bg-white/[0.04] px-3 py-2.5 space-y-1.5 text-xs">
                      {voiceStreamStatus === "micBusy" && (
                        <div className="text-bad font-medium">
                          {voiceStreamError ?? (isAr ? "الميكروفون مستخدم من تطبيق آخر." : "Mic in use by another app.")}
                        </div>
                      )}
                      {voiceStreamStatus === "reconnecting" && (
                        <div className="text-warn font-medium">
                          {voiceStreamError ?? (isAr ? "انقطع الميكروفون، جارٍ إعادة الاتصال…" : "Mic lost, reconnecting…")}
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
                              {isAr ? "تغيير الميكروفون" : "Switch Mic"}
                            </Button>
                          )}
                        </div>
                      )}
                      {voiceSpeakerLeak && (
                        <div className="text-warn">
                          {isAr
                            ? "يبدو أنك تستخدم مكبرات الصوت. استخدم سماعات أو بدّل إلى اضغط للتحدث."
                            : "It looks like you're on speakers. Use headphones or switch to push-to-talk."}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 1. Audio Devices & Master Volume */}
                  <div className="pt-2 px-3 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        {isAr ? "أجهزة الصوت" : "Audio Devices"}
                      </span>
                      <button
                        type="button"
                        disabled={voiceDevicesRefreshing}
                        onClick={() => {
                          if (voiceDevicesRefreshing) return;
                          setVoiceDevicesRefreshing(true);
                          void voiceListDevices(voiceInputDevice, voiceOutputDevice)
                            .then((d) => setVoiceDevices(d))
                            .catch(() => undefined)
                            .finally(() => {
                              if (voiceRefreshTimerRef.current !== null) {
                                window.clearTimeout(voiceRefreshTimerRef.current);
                              }
                              voiceRefreshTimerRef.current = window.setTimeout(() => {
                                voiceRefreshTimerRef.current = null;
                                setVoiceDevicesRefreshing(false);
                              }, 300);
                            });
                        }}
                        className="ep-press inline-flex items-center gap-1 text-[11px] font-medium text-secondary hover:text-white cursor-pointer disabled:opacity-60"
                      >
                        <AppResetIcon size={12} className={voiceDevicesRefreshing ? "animate-spin" : ""} />
                        <span>{isAr ? "تحديث" : "Refresh"}</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5 min-w-0">
                        <div className="text-xs text-secondary">{isAr ? "الميكروفون" : "Microphone"}</div>
                        <SelectMenu
                          ariaLabel={isAr ? "جهاز الميكروفون" : "Voice Input Device"}
                          triggerIcon={<AppMicIcon size={13} />}
                          value={voiceInputDevice}
                          options={[
                            {
                              value: "default",
                              label: voiceDevices?.defaultCommInput
                                ? isAr
                                  ? `الافتراضي (\u2066${voiceDevices.defaultCommInput}\u2069)`
                                  : `Default (${voiceDevices.defaultCommInput})`
                                : isAr
                                  ? "الافتراضي (الاتصالات)"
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
                        <div className="text-xs text-secondary">{isAr ? "السماعات" : "Output"}</div>
                        <SelectMenu
                          ariaLabel={isAr ? "السماعة / جهاز الصوت" : "Voice Output Device"}
                          triggerIcon={<AppHeadphonesIcon size={13} />}
                          value={voiceOutputDevice}
                          options={[
                            {
                              value: "default",
                              label: voiceDevices?.defaultCommOutput
                                ? isAr
                                  ? `الافتراضي (\u2066${voiceDevices.defaultCommOutput}\u2069)`
                                  : `Default (${voiceDevices.defaultCommOutput})`
                                : isAr
                                  ? "الافتراضي (الاتصالات)"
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
                          <span>{isAr ? "مستوى المحادثة الصوتية" : "Master Voice Volume"}</span>
                        </span>
                        <span dir="ltr" className="num font-medium text-secondary">
                          {Math.round(voiceMasterVolume * 100)}%
                        </span>
                      </div>
                      <Scrubber
                        ariaLabel={isAr ? "مستوى المحادثة الصوتية" : "Master Voice Volume"}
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
                        {isAr ? "وضع التحدث واختبار الميكروفون" : "Input Mode & Mic Check"}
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
                        {voiceMicTestActive
                          ? (isAr ? "إيقاف الاختبار" : "Stop Test")
                          : (isAr ? "اختبار الميكروفون" : "Let's Check")}
                      </Button>
                    </div>

                    <SegmentedTabs<VoiceInputMode>
                      ariaLabel={isAr ? "وضع إدخال الصوت" : "Voice Input Mode"}
                      size="sm"
                      fullWidth
                      value={voiceInputMode}
                      onChange={(m) => updateVoiceConfig({ inputMode: m })}
                      items={[
                        { value: "vad", label: isAr ? "التقاط تلقائي" : "Voice Activity" },
                        { value: "ptt", label: isAr ? "اضغط للتحدث (PTT)" : "Push-to-Talk" },
                      ]}
                    />

                    {voiceJoined && voiceMicTestActive && (
                      <div className="text-[11px] text-warn leading-snug">
                        {isAr
                          ? "اختبار الميكروفون المحلي نشط — لن يسمعك أصدقاؤك حتى توقف الاختبار."
                          : "Local mic test active — friends won't hear you until you stop testing."}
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
                          settingId="voice-auto-sens"
                            title={isAr ? "حساسية تلقائية" : "Auto-Sensitivity"}
                          tip={isAr ? "يضبط حساسية الميكروفون تلقائياً حسب ضوضاء الغرفة" : "Automatically adapts mic threshold to your room"}
                          checked={voiceAutoSensitivity}
                          onChange={(v) => updateVoiceConfig({ autoSensitivity: v })}
                        />
                        <AnimatedCollapse open={!voiceAutoSensitivity} innerClassName="pt-2 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-secondary">
                              {isAr ? "حساسية يدوية" : "Manual Sensitivity"}
                            </span>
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
                                  ? isAr
                                    ? "التزم الهدوء…"
                                    : "Stay quiet…"
                                  : isAr
                                    ? "تحدّث الآن…"
                                    : "Speak now…"
                                : isAr
                                  ? "ضبط تلقائي (3 ث)"
                                  : "Calibrate (3s)"}
                            </Button>
                          </div>
                          <Scrubber
                            ariaLabel={isAr ? "حساسية إدخال الصوت" : "Voice Input Sensitivity"}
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
                        <span className="text-secondary">
                          {isAr ? "اضغط مع الاستمرار للتحدث" : "Hold key to transmit voice"}
                        </span>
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
                            ? isAr
                              ? "اضغط مفتاحاً…"
                              : "Press key…"
                            : formatVoiceHotkey(voicePttVk, voicePttMod)}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* 3. Sound Processing */}
                  <div className="pt-2 px-3 space-y-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                      {isAr ? "معالجة الصوت" : "Sound Processing"}
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <div className="text-[13px] font-medium text-white">
                          {isAr ? "عزل الضوضاء بالذكاء الاصطناعي" : "AI Noise Cancellation"}
                        </div>
                        <InfoTipDot tip={isAr ? "إيقاف يبقي الصوت طبيعياً بدون عزل؛ متوازن يزيل صوت المراوح؛ قوي يعزل الضوضاء العالية" : "Off preserves raw audio; Balanced removes fans; Strong filters heavy noise"} />
                      </div>
                      <SegmentedTabs<VoiceNoiseMode>
                        ariaLabel={isAr ? "وضع عزل الضوضاء" : "Noise Cancellation Mode"}
                        size="sm"
                        fullWidth
                        value={voiceNoiseMode}
                        onChange={(m) => updateVoiceConfig({ noiseMode: m })}
                        items={[
                          { value: "off", label: isAr ? "إيقاف" : "Off" },
                          { value: "balanced", label: isAr ? "متوازن" : "Balanced" },
                          { value: "strong", label: isAr ? "قوي" : "Strong" },
                        ]}
                      />
                    </div>

                    <ComfortSwitchRow
                      flush
                      settingId="voice-isolate"
                        title={isAr ? "عزل صوتي (للغرف المزدحمة)" : "Isolate My Voice (Noisy Room)"}
                      tip={isAr ? "يركز على صوتك ويمنع الأصوات الجانبية في الغرف المزدحمة." : "For shared or noisy rooms: automatically locks onto your voice and blocks people talking nearby. Keep off in quiet rooms."}
                      checked={voiceNoisyRoomMode}
                      onChange={(v) => updateVoiceConfig({ noisyRoomMode: v })}
                    />

                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <div className="text-[13px] font-medium text-white">
                          {isAr ? "خفض صوت الفيلم تلقائياً" : "Movie Auto-Ducking"}
                        </div>
                        <InfoTipDot tip={isAr ? "يخفض صوت الفيلم بلطف أثناء كلام أصدقائك" : "Gently lowers movie volume while friends speak"} />
                      </div>
                      <SegmentedTabs<VoiceDuckingMode>
                        ariaLabel={isAr ? "خفض صوت الفيلم تلقائياً" : "Movie Auto-Ducking"}
                        size="sm"
                        fullWidth
                        value={voiceDuckingMode}
                        onChange={(m) => updateVoiceConfig({ duckingMode: m })}
                        items={[
                          { value: "off", label: isAr ? "إيقاف" : "Off" },
                          { value: "subtle", label: isAr ? "خفيف (\u2066-25%\u2069)" : "Subtle (-25%)" },
                          { value: "strong", label: isAr ? "قوي (\u2066-40%\u2069)" : "Strong (-40%)" },
                        ]}
                      />
                    </div>
                  </div>

                  {/* 4. Voice Shortcuts */}
                  <div className="pt-2 px-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        {isAr ? "الاختصارات" : "Shortcuts"}
                      </span>
                      <span className="text-[10.5px] text-muted">
                        {isAr ? "مفاتيح مركبة أو F أو Mouse 4/5" : "Combos, F-keys, or Mouse 4/5"}
                      </span>
                    </div>
                    <div className="divide-y divide-white/[0.05]">
                      {([
                        {
                          key: "ptt" as const,
                          label: isAr ? "مفتاح اضغط للتحدث (PTT)" : "Push-to-Talk Key",
                          vk: voicePttVk,
                          mod: voicePttMod,
                          clear: () => updateVoiceConfig({ pttVk: 0, pttMod: 0 }),
                        },
                        {
                          key: "mute" as const,
                          label: isAr ? "كتم / إلغاء كتم الميكروفون" : "Toggle Mute",
                          vk: voiceMuteVk,
                          mod: voiceMuteMod,
                          clear: () => updateVoiceConfig({ muteVk: 0, muteMod: 0 }),
                        },
                        {
                          key: "deafen" as const,
                          label: isAr ? "كتم / إلغاء كتم السماعات" : "Toggle Deafen",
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
                                {activeCap
                                  ? isAr
                                    ? "اضغط مفتاحاً…"
                                    : "Press key…"
                                  : formatVoiceHotkey(slot.vk, slot.mod)}
                              </button>
                              {slot.vk > 0 && !activeCap && (
                                <GlassHoverTip label={isAr ? "إلغاء ربط الاختصار" : "Unbind hotkey"}>
                                  <button
                                    type="button"
                                    aria-label={isAr ? `مسح ${slot.label}` : `Clear ${slot.label}`}
                                    onClick={() => {
                                      setHotkeyMessage(null);
                                      slot.clear();
                                    }}
                                    className="ep-bar-icon-btn h-6 w-6 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer shrink-0"
                                  >
                                    <AppCloseIcon size={10} />
                                  </button>
                                </GlassHoverTip>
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
                      settingId="voice-ptt-focus"
                        title={isAr ? "فقط عندما يكون Epilod نشطاً" : "Only When Epilod Is Focused"}
                      tip={isAr ? "يقصر اختصارات التحدث والكتم على وقت فتح التطبيق" : "Limits push-to-talk, mute, and deafen hotkeys to when Epilod is active"}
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
                      className="ep-menu-row ep-press w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-start cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-white">
                          {isAr ? "إعدادات الصوت والشبكة المتقدمة" : "Advanced Audio & Network"}
                        </div>
                        <div className="text-[11px] text-muted">
                          {isAr ? "حماية الصدى، التمرير المباشر (P2P)، وحالة الصوت" : "Echo protection, P2P relay & Voice Health"}
                        </div>
                      </div>
                      <AppChevronIcon
                        direction={isAr ? "left" : "right"}
                        size={14}
                        className={`text-muted shrink-0 transition-transform duration-200 ${
                          voiceAdvancedOpen ? (isAr ? "-rotate-90" : "rotate-90") : ""
                        }`}
                      />
                    </button>

                    <AnimatedCollapse open={voiceAdvancedOpen} innerClassName="px-3 pt-2 space-y-2.5">
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-1.5">
                          <div className="text-[12.5px] font-medium text-white">
                            {isAr ? "محرك الصوت" : "Voice Engine"}
                          </div>
                          <InfoTipDot
                            tip={
                              isAr
                                ? "يستخدم Epilod Aura تقنية عزل الضوضاء وإزالة الصدى الحديثة. الوضع الكلاسيكي يعيد نظام الصوت السابق."
                                : "Epilod Aura uses our custom neural denoiser, neural dereverberation (GTCRN), and acoustic echo cancellation (AEC3). Classic restores legacy behavior."
                            }
                          />
                        </div>
                        <SegmentedTabs<VoiceEngineMode>
                          ariaLabel={isAr ? "محرك الصوت" : "Voice Engine"}
                          size="sm"
                          fullWidth
                          value={voiceEngineMode}
                          onChange={(m) => updateVoiceConfig({ engineMode: m })}
                          items={[
                            { value: "aura", label: isAr ? "Epilod Aura (موصى به)" : "Epilod Aura (Recommended)" },
                            { value: "classic", label: isAr ? "كلاسيكي" : "Classic" },
                          ]}
                        />
                      </div>

                      <ComfortSwitchRow
                        flush
                        settingId="voice-echo"
                          title={isAr ? "حماية من الصدى" : "Echo Protection"}
                        tip={
                          isAr
                            ? "يكتشف تسرب صوت السماعات إلى الميكروفون ويطبّق إلغاء الصدى تلقائياً"
                            : "Detects speaker-to-mic leak and applies echo cancellation when speakers are active"
                        }
                        checked={voiceEchoGuard && voiceAecEnabled}
                        onChange={(v) => updateVoiceConfig({ echoGuardEnabled: v, aecEnabled: v })}
                      />

                      <ComfortSwitchRow
                        flush
                        settingId="voice-hw-aec"
                          title={isAr ? "إلغاء الصدى عبر ويندوز (الاتصالات)" : "Windows Hardware AEC (Communications)"}
                        tip={
                          isAr
                            ? "يستخدم وضع الاتصالات في ويندوز (قد يفعّل معالجة صوتية مدمجة في بعض الحواسيب)"
                            : "Uses Windows Communications capture mode (may trigger OEM mic processing on some laptops)"
                        }
                        checked={voiceUseWindowsCommAec}
                        onChange={(v) => updateVoiceConfig({ useWindowsCommAec: v })}
                      />

                      <ComfortSwitchRow
                        flush
                        settingId="voice-p2p-relay"
                          title={isAr ? "السماح بتمرير الصوت P2P" : "Allow P2P Voice Relay"}
                        tip={
                          isAr
                            ? "يمرّر الصوت المشفّر عبر أعضاء الغرفة إذا منعت الشبكة الاتصال المباشر"
                            : "Relays encrypted voice through room peers if strict routers block direct connections"
                        }
                        checked={voiceAllowRelayForOthers && voiceAllowRelayedVoice}
                        onChange={(v) =>
                          updateVoiceConfig({ allowRelayForOthers: v, allowRelayedVoice: v })
                        }
                      />

                      <ComfortSwitchRow
                        flush
                        settingId="voice-data-saver"
                          title={isAr ? "توفير بيانات الصوت (\u206628 kbps\u2069)" : "Voice Data Saver (28 kbps)"}
                        tip={
                          isAr
                            ? "يحدّ معدل الصوت عند \u206628 kbps\u2069 ويتجنب تمرير صوت الأعضاء (يتفعّل تلقائياً على الشبكات المحدودة)"
                            : "Caps speech bitrate at 28 kbps and avoids relaying other peers' voice (auto-enabled on metered connections)"
                        }
                        checked={voiceDataSaverMode}
                        onChange={(v) => updateVoiceConfig({ dataSaverMode: v })}
                      />

                      <div className="rounded-xl bg-white/[0.03] p-3 space-y-2 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-white text-xs">
                            {isAr ? "حالة الصوت" : "Voice Health"}
                          </span>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              void voiceGetReport()
                                .then((rep) => navigator.clipboard?.writeText(rep))
                                .then(() => pushNote("success", isAr ? "تم نسخ تقرير حالة الصوت." : "Copied local voice health report.", 3400, "diag-copy"))
                                .catch(() => pushNote("error", isAr ? "تعذّر نسخ تقرير الصوت." : "Could not copy voice report.", 5000, "diag-copy"));
                            }}
                          >
                            {isAr ? "نسخ تقرير الصوت" : "Copy Voice Report"}
                          </Button>
                        </div>
                        {voiceDiag ? (
                          <div className="space-y-1.5">
                            <div className="text-secondary num">
                              {isAr ? (
                                <>
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">NAT: {voiceDiag.natMode}</span> · البث:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.streamStatus}</span> · الالتقاط:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.captureBackend}</span> · إلغاء الصدى:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.aecBackend}</span> · معدل البت:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.bitrateKbps} kbps</span> · التحويل:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.activeRelayStreams}/{voiceDiag.relayCapacityStreams}</span>
                                </>
                              ) : (
                                <>
                                  NAT: {voiceDiag.natMode} · Stream: {voiceDiag.streamStatus} · Capture:{" "}
                                  {voiceDiag.captureBackend} · AEC: {voiceDiag.aecBackend} · Bitrate:{" "}
                                  {voiceDiag.bitrateKbps} kbps · Relays:{" "}
                                  {voiceDiag.activeRelayStreams}/{voiceDiag.relayCapacityStreams}
                                </>
                              )}
                            </div>
                            <div className="text-secondary num">
                              {isAr ? (
                                <>
                                  الوجهات: <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.txTargetCount}</span> · متوسط الفقد:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.avgLossPct.toFixed(1)}%</span> · التذبذب:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.avgJitterMs} ms</span> · خفض الصوت:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{Math.round(voiceDiag.duckFactor * 100)}%</span>
                                </>
                              ) : (
                                <>
                                  Targets: {voiceDiag.txTargetCount} · Avg Loss: {voiceDiag.avgLossPct.toFixed(1)}% ·
                                  Jitter: {voiceDiag.avgJitterMs} ms · Duck: {Math.round(voiceDiag.duckFactor * 100)}%
                                </>
                              )}
                            </div>
                            <div className="text-secondary num">
                              {isAr ? (
                                <>
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">DSP: {voiceDiag.dspAvgFrameUs} µs</span> متوسط /{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.dspMaxFrameUs} µs</span> أقصى (
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.dspOverrunFrames}</span> تجاوزات) · فقد إرسال:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.txFifoDroppedFrames}</span> · تبديل البوابة:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.gateTransitions}</span> · نقص استقبال:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.rxJitterUnderruns}</span> · تقييد المعدل:{" "}
                                  <span dir="ltr" className="num [unicode-bidi:isolate]">{voiceDiag.rxRateLimitedDrops}</span>
                                </>
                              ) : (
                                <>
                                  DSP: {voiceDiag.dspAvgFrameUs} µs avg / {voiceDiag.dspMaxFrameUs} µs max (
                                  {voiceDiag.dspOverrunFrames} overruns) · TX drops:{" "}
                                  {voiceDiag.txFifoDroppedFrames} · Gate toggles:{" "}
                                  {voiceDiag.gateTransitions} · RX underruns: {voiceDiag.rxJitterUnderruns} ·
                                  Rate drops: {voiceDiag.rxRateLimitedDrops}
                                </>
                              )}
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
                                        {maskPeerDisplayName(peer.username, hideParticipants, isAr)}
                                      </span>
                                      <span className="text-secondary num">
                                        {peer.transport === "relayed" && peer.relayVia ? (
                                          isAr ? (
                                            <>
                                              عبر <span dir="ltr" className="[unicode-bidi:isolate]">{peer.relayVia}</span>
                                            </>
                                          ) : (
                                            `Relayed via ${peer.relayVia}`
                                          )
                                        ) : (
                                          <span dir="ltr" className="[unicode-bidi:isolate]">{peer.transport}</span>
                                        )}{" "}
                                        · <span dir="ltr" className="num [unicode-bidi:isolate]">{peer.rttMs ?? "—"} ms</span> ·{" "}
                                        <span dir="ltr" className="num [unicode-bidi:isolate]">{peer.lossPct.toFixed(1)}%</span>{" "}
                                        {isAr ? "فقد" : "loss"} ·{" "}
                                        <span dir="ltr" className="num [unicode-bidi:isolate]">{peer.jitterMs} ms</span>{" "}
                                        {isAr ? "تذبذب" : "jitter"} ·{" "}
                                        <span dir="ltr" className="num [unicode-bidi:isolate]">{peer.bitrateKbps} kbps</span> ·{" "}
                                        <span dir="ltr" className="num [unicode-bidi:isolate]">{peer.qualityBars}/4</span>{" "}
                                        {isAr ? "أشرطة" : "bars"}
                                      </span>
                                    </div>
                                    {peer.healthReason && (
                                      <div className="text-warn">{peer.healthReason}</div>
                                    )}
                                    {peer.healthFix && (
                                      <div className="text-muted">
                                        {isAr ? "الحل المقترح: " : "Fix: "}
                                        {peer.healthFix}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="text-muted">
                            {isAr
                              ? "تشخيص الصوت جاهز عند الاتصال أو بدء اختبار الميكروفون."
                              : "Voice diagnostics ready once connected or mic monitor starts."}
                          </div>
                        )}
                        <div className="pt-1.5 space-y-1.5">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-muted">
                              {isAr
                                ? "محلي فقط — لا يُرفع أبداً. يسجّل حتى 60 ثانية قبل المعالجة وبعدها."
                                : "Local only — never uploaded. Records up to 60s before & after DSP."}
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
                                          isAr
                                            ? `تم حفظ تسجيل تشخيص صوت محلي (${res.durationSec.toFixed(1)} ث).`
                                            : `Saved ${res.durationSec.toFixed(1)}s local voice diagnostic.`,
                                          3400,
                                          "voice-diag",
                                        );
                                      }
                                    })
                                    .catch((err) => {
                                      setVoiceDiagRecording(false);
                                      pushNote(
                                        "error",
                                        formatUserError(
                                          err,
                                          isAr
                                            ? "تعذّر حفظ تسجيل تشخيص الصوت."
                                            : "Could not save voice diagnostic.",
                                        ),
                                        5000,
                                        "voice-diag",
                                      );
                                    })
                                    .finally(() => setDiagBusy(false));
                                }}
                              >
                                {isAr ? "إيقاف وحفظ التسجيل" : "Stop & Save Recording"}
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
                                    .catch((err) =>
                                      pushNote(
                                        "error",
                                        formatUserError(
                                          err,
                                          isAr
                                            ? "تعذّر بدء تسجيل تشخيص الصوت."
                                            : "Could not start voice diagnostic.",
                                        ),
                                        5000,
                                        "voice-diag",
                                      ),
                                    )
                                    .finally(() => setDiagBusy(false));
                                }}
                              >
                                {isAr
                                  ? "تسجيل فحص صوتي (قبل / بعد المعالجة)"
                                  : "Record Local Voice Diagnostic (Raw vs Processed)"}
                              </Button>
                            )}
                          </div>
                          {voiceDiagResult && (
                            <div className="rounded-lg bg-white/[0.04] px-2.5 py-1.5 space-y-0.5 text-[10.5px] text-secondary break-words num">
                              <div className="text-white font-medium">
                                {isAr
                                  ? `تم الحفظ ${voiceDiagResult.durationSec.toFixed(1)} ث @ ${voiceDiagResult.sampleRate} Hz:`
                                  : `Saved ${voiceDiagResult.durationSec.toFixed(1)}s @ ${voiceDiagResult.sampleRate} Hz:`}
                              </div>
                              <div>{isAr ? "قبل المعالجة:" : "Raw:"} <span dir="ltr" className="[unicode-bidi:isolate]">{voiceDiagResult.rawPath}</span></div>
                              <div>{isAr ? "معالج:" : "Processed:"} <span dir="ltr" className="[unicode-bidi:isolate]">{voiceDiagResult.processedPath}</span></div>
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
              <div data-setting-id="storage-backup" className="anim-tab-in px-3 space-y-5">
                <div data-setting-id="discord-recovery" className="rounded-2xl bg-[#5865F2]/[0.11] p-3.5 space-y-2.5">
                  {/* Top header row */}
                  <div className="flex items-center justify-between gap-2 px-0.5">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-[#b4bdfb]">
                      {isAr ? "استعادة الحساب" : "Account Recovery"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setDiscordGuideOpen(true)}
                      className="text-[11px] font-medium text-[#b4bdfb] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <span>{isAr ? "كيف يعمل؟" : "How it works"}</span>
                    </button>
                  </div>

                  {/* Identity / description row */}
                  <div
                    key={linkedAccount ? "oauth-linked" : "oauth-unlinked"}
                    className="group anim-tab-in flex items-start gap-2.5 px-0.5"
                  >
                    <div
                      aria-hidden="true"
                      className="h-9 w-9 rounded-xl bg-[#5865F2]/25 text-[#c5cdfc] flex items-center justify-center shrink-0 transition-all duration-200 group-hover:bg-[#5865F2]/35 group-hover:text-white"
                    >
                      <AppDiscordBrandIcon size={18} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5 pt-0.5 text-start">
                      {linkedAccount ? (
                        <>
                          <div className="flex items-center gap-1.5 text-xs font-medium text-white">
                            <span className="h-1.5 w-1.5 rounded-full bg-ok shrink-0" />
                            <span className="truncate">
                              {linkedAccount.displayHint || (isAr ? "متصل بـ Discord" : "Discord connected")}
                            </span>
                          </div>
                          <div className="text-[11px] text-secondary leading-relaxed">
                            {isAr
                              ? "الأصدقاء والرسائل والتقييمات وسجل المشاهدة محفوظة تلقائيًا"
                              : "Friends, chats, ratings & progress synced automatically"}
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium text-white">
                            <span>Discord</span>
                            <span className="text-white/30" aria-hidden="true">·</span>
                            <span className="text-[11px] font-normal text-[#c5cdfc]/85">
                              {isAr ? "بضغطة واحدة · بدون كلمة سر" : "One-click · No password"}
                            </span>
                          </div>
                          <div className="text-[11px] text-secondary leading-relaxed">
                            {isAr
                              ? "احفظ أصدقاءك ورسائلك وتقييماتك وسجل المشاهدة حتى لو أعدت تثبيت ويندوز."
                              : "Back up friends, chats, ratings & watch progress across reinstalls."}
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Honest disclosure: automatic OAuth-escrowed recovery vs zero-knowledge passphrase */}
                  <div className="ps-[46px] text-[10.5px] leading-relaxed text-white/55 text-start">
                    {isAr
                      ? "تحفظ الاستعادة التلقائية خزنتك المشفّرة ومفتاح الاستعادة على خادم Epilod، وتحميهما بحساب Google/Discord المرتبط وفحوصات الصلاحية. هذا الوضع ليس عديم المعرفة (zero-knowledge): إذ يمكن للبنية التحتية للخادم التي تصل إلى القيمتين فك التشفير. أما الاستعادة بعبارة المرور فتبقي مفتاح فك التشفير على جهازك ولا ترسله إلى الخادم أبداً."
                      : "Automatic recovery stores your encrypted vault and recovery key on Epilod's server, protected by your linked Google/Discord sign-in and server authorization checks. It is not zero-knowledge: server infrastructure with access to both values could decrypt it. Passphrase recovery keeps your decryption key on your device and never sends it to the server."}
                  </div>

                  {/* Clean aligned action row */}
                  <div className="flex flex-wrap items-center gap-2 ps-[46px]">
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
                                updateStatus?.currentVersion ?? FALLBACK_APP_VERSION,
                              );
                              setLinkedAccount(next);
                              setLegacyPassPrompt(null);
                              playSoundCue("codeCopied");
                              pushNote("success", isAr ? "تمت مزامنة النسخة السحابية." : "Cloud recovery synced.", 3200, "settings-backup");
                            } catch (err) {
                              if (err instanceof Error && err.message === OAUTH_NEEDS_PASSPHRASE_CODE) {
                                setLegacyPassPrompt({ mode: "sync" });
                                return;
                              }
                              pushNote(
                                "error",
                                formatUserError(
                                  err,
                                  isAr ? "تعذّرت مزامنة النسخة السحابية." : "Could not sync cloud backup.",
                                ),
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
                              <span>{isAr ? "جارٍ المزامنة" : "Syncing"}</span>
                            </span>
                          ) : (
                            isAr ? "مزامنة الآن" : "Sync now"
                          )}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={oauthBusy !== null}
                          onClick={async () => {
                            const providerLabel =
                              linkedAccount?.provider === "google" ? "Google" : "Discord";
                            const ok = await requestConfirm({
                              title: isAr ? `فك ربط ${providerLabel}؟` : `Unlink ${providerLabel}?`,
                              message: isAr
                                ? "سيتوقف النسخ الاحتياطي السحابي التلقائي على هذا الجهاز حتى تعيد الربط لاحقاً."
                                : "Automatic cloud backups on this device will pause until you reconnect.",
                              confirmLabel: isAr ? "فك الربط" : "Unlink",
                              cancelLabel: isAr ? "إلغاء" : "Cancel",
                              tone: "danger",
                            });
                            if (!ok) return;
                            setOauthBusy("unlink");
                            try {
                              await unlinkLinkedAccount(serverEndpoint);
                              setLinkedAccount(null);
                              setLegacyPassPrompt(null);
                              setOauthUnlinkForceAvailable(false);
                              pushNote(
                                "info",
                                isAr ? `تم فك ربط ${providerLabel}.` : `${providerLabel} unlinked.`,
                                3200,
                                "settings-backup",
                              );
                            } catch (err) {
                              setOauthUnlinkForceAvailable(true);
                              pushNote(
                                "error",
                                formatUserError(
                                  err,
                                  isAr
                                    ? "تعذّر فك ربط الحساب على الخادم."
                                    : "Could not unlink account on server.",
                                ),
                                5000,
                                "settings-backup",
                              );
                            } finally {
                              setOauthBusy(null);
                            }
                          }}
                        >
                          {isAr ? "فك الربط" : "Unlink"}
                        </Button>
                        {oauthUnlinkForceAvailable && (
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={oauthBusy !== null}
                            onClick={async () => {
                              const ok = await requestConfirm({
                                title: isAr ? "فصل الحساب محلياً؟" : "Disconnect locally?",
                                message: isAr
                                  ? "سيُزال ربط الحساب من هذا الجهاز فقط دون حذف النسخة المحفوظة على الخادم."
                                  : "This only clears the link on this device without deleting your server backup.",
                                confirmLabel: isAr ? "فصل محلياً" : "Disconnect locally",
                                cancelLabel: isAr ? "إلغاء" : "Cancel",
                                tone: "danger",
                              });
                              if (!ok) return;
                              setOauthBusy("force-unlink");
                              try {
                                await unlinkLinkedAccount(serverEndpoint, { forceLocal: true });
                                setLinkedAccount(null);
                                setLegacyPassPrompt(null);
                                setOauthUnlinkForceAvailable(false);
                                pushNote(
                                  "info",
                                  isAr ? "تمت إزالة ربط الحساب محلياً." : "Local account link cleared.",
                                  3200,
                                  "settings-backup",
                                );
                              } finally {
                                setOauthBusy(null);
                              }
                            }}
                          >
                            {isAr ? "فصل محلياً" : "Disconnect locally"}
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
                            setLegacyPassPrompt(null);
                            setOauthBusy("link-discord");
                            try {
                              const res = await runOAuthAccountAction({
                                provider: "discord",
                                mode: "link",
                                serverEndpoint,
                                appVersion: updateStatus?.currentVersion ?? FALLBACK_APP_VERSION,
                              });
                              if (res.ok) {
                                setLinkedAccount(res.linked);
                                playSoundCue("codeCopied");
                                pushNote(
                                  "success",
                                  isAr ? "تم الربط مع Discord." : "Linked with Discord.",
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
                                formatUserError(
                                  err,
                                  isAr ? "فشل تسجيل الدخول عبر Discord." : "Discord sign-in failed.",
                                ),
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
                              <span>{isAr ? "جارٍ الربط" : "Connecting"}</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5">
                              <AppDiscordBrandIcon size={13} />
                              <span>{isAr ? "ربط Discord" : "Connect Discord"}</span>
                            </span>
                          )}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={oauthBusy !== null}
                          onClick={async () => {
                            setOauthConflict(null);
                            setLegacyPassPrompt(null);
                            setOauthBusy("restore-discord");
                            try {
                              const res = await runOAuthAccountAction({
                                provider: "discord",
                                mode: "restore",
                                serverEndpoint,
                                appVersion: updateStatus?.currentVersion ?? FALLBACK_APP_VERSION,
                              });
                              if (res.ok) {
                                setLinkedAccount(res.linked);
                                playSoundCue("codeCopied");
                                pushNote(
                                  "success",
                                  isAr
                                    ? "تمت استعادة الحساب والأصدقاء وسجل المشاهدة."
                                    : "Account, friends, and progress restored.",
                                  4000,
                                  "settings-backup",
                                );
                              } else if (res.needsPassphrase && res.pendingRestore) {
                                setOauthPassphrase("");
                                setLegacyPassPrompt({
                                  mode: "restore",
                                  pendingRestore: res.pendingRestore,
                                });
                              } else {
                                pushNote("warn", res.error, 4500, "settings-backup");
                              }
                            } catch (err) {
                              pushNote(
                                "error",
                                formatUserError(
                                  err,
                                  isAr ? "تعذّرت استعادة الحساب." : "Could not restore account.",
                                ),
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
                              <span>{isAr ? "جارٍ الاستعادة" : "Restoring"}</span>
                            </span>
                          ) : (
                            isAr ? "استعادة حساب سابق" : "Restore existing"
                          )}
                        </Button>
                      </>
                    )}
                  </div>

                  {(oauthBusy === "link-discord" || oauthBusy === "restore-discord") && (
                    <div className="rounded-xl bg-[#5865F2]/15 px-3 py-2 text-[11px] text-[#c5cdfc] flex items-center gap-2 ep-fluid-overlay-in">
                      <EpilodSpinner size={13} />
                      <span>
                        {isAr
                          ? "بانتظار موافقة Discord في المتصفح…"
                          : "Waiting for Discord authorization in your browser…"}
                      </span>
                    </div>
                  )}

                  {oauthConflict && (
                    <div className="rounded-xl bg-warn/10 px-3 py-2 text-[11px] text-warn flex flex-wrap items-center justify-between gap-2 ep-fluid-overlay-in">
                      <span>
                        {isAr
                          ? `لدى ${oauthConflict.displayHint} حساب Epilod محفوظ بالفعل.`
                          : `${oauthConflict.displayHint} already has a saved Epilod account.`}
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
                              appVersion: updateStatus?.currentVersion ?? FALLBACK_APP_VERSION,
                            });
                            if (res.ok) {
                              setLinkedAccount(res.linked);
                              setOauthConflict(null);
                              playSoundCue("codeCopied");
                              pushNote(
                                "success",
                                isAr ? "تمت استعادة الحساب السابق." : "Previous account restored.",
                                4000,
                                "settings-backup",
                              );
                            } else if (res.needsPassphrase && res.pendingRestore) {
                              setOauthConflict(null);
                              setOauthPassphrase("");
                              setLegacyPassPrompt({
                                mode: "restore",
                                pendingRestore: res.pendingRestore,
                              });
                            } else {
                              pushNote("warn", res.error, 4500, "settings-backup");
                            }
                          } finally {
                            setOauthBusy(null);
                          }
                        }}
                      >
                        {isAr ? "استعادة الحساب السابق" : "Restore Old Account"}
                      </Button>
                    </div>
                  )}

                  {/* Legacy recovery code unlock (ONLY shown for older pre-update backups) */}
                  <AnimatedCollapse open={legacyPassPrompt !== null} durationMs={200}>
                    <div className="pt-2 space-y-2">
                      <div className="text-[11px] text-white/80 leading-relaxed text-start">
                        {isAr
                          ? "هذه النسخة القديمة محمية بكود استعادة شخصي (ليس كلمة سر Discord)."
                          : "This older backup uses a personal recovery code (not your Discord password)."}
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="password"
                          value={oauthPassphrase}
                          onChange={(e) => setOauthPassphrase(e.target.value)}
                          placeholder={
                            isAr ? "أدخل كود الاستعادة…" : "Enter recovery code…"
                          }
                          aria-label={isAr ? "كود استعادة النسخة القديمة" : "Legacy backup recovery code"}
                          className="ep-glass-input flex-1 h-8 px-3 rounded-xl text-xs text-white placeholder:text-muted focus:outline-none"
                        />
                        <Button
                          variant="discord"
                          size="sm"
                          disabled={oauthBusy !== null || oauthPassphrase.trim().length < 6}
                          onClick={async () => {
                            if (!legacyPassPrompt) return;
                            setOauthBusy("legacy-unlock");
                            try {
                              if (legacyPassPrompt.mode === "restore" && legacyPassPrompt.pendingRestore) {
                                const restored = await completePassphraseRestore(
                                  legacyPassPrompt.pendingRestore,
                                  oauthPassphrase,
                                  serverEndpoint,
                                  updateStatus?.currentVersion ?? FALLBACK_APP_VERSION,
                                );
                                setLinkedAccount(restored);
                                setLegacyPassPrompt(null);
                                setOauthPassphrase("");
                                playSoundCue("codeCopied");
                                pushNote(
                                  "success",
                                  isAr ? "تمت استعادة الحساب السابق." : "Previous account restored.",
                                  4000,
                                  "settings-backup",
                                );
                              } else {
                                const next = await syncLinkedAccountBackup(
                                  serverEndpoint,
                                  updateStatus?.currentVersion ?? FALLBACK_APP_VERSION,
                                  oauthPassphrase,
                                );
                                setLinkedAccount(next);
                                setLegacyPassPrompt(null);
                                setOauthPassphrase("");
                                playSoundCue("codeCopied");
                                pushNote(
                                  "success",
                                  isAr ? "تمت مزامنة النسخة السحابية." : "Cloud recovery synced.",
                                  3200,
                                  "settings-backup",
                                );
                              }
                            } catch (err) {
                              pushNote(
                                "error",
                                formatUserError(
                                  err,
                                  isAr ? "كود الاستعادة غير صحيح." : "Incorrect recovery code.",
                                ),
                                4500,
                                "settings-backup",
                              );
                            } finally {
                              setOauthBusy(null);
                            }
                          }}
                        >
                          {oauthBusy === "legacy-unlock" ? (
                            <EpilodSpinner size={12} />
                          ) : isAr ? (
                            "فتح"
                          ) : (
                            "Unlock"
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={oauthBusy !== null}
                          onClick={() => {
                            setLegacyPassPrompt(null);
                            setOauthPassphrase("");
                          }}
                        >
                          {isAr ? "إلغاء" : "Cancel"}
                        </Button>
                      </div>
                    </div>
                  </AnimatedCollapse>
                </div>

                <div data-setting-id="active-sessions">
                  <ActiveSessionsSection />
                </div>

                <div
                  data-setting-id="webview-permissions"
                  className="rounded-2xl bg-white/[0.03] px-4 py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-white">
                      {isAr ? "أذونات المتصفح المضمّن" : "Embedded WebView Permissions"}
                    </div>
                    <div className="text-[11px] text-secondary">
                      {grantedWebviewPermCount > 0
                        ? isAr
                          ? formatPlural("ar", grantedWebviewPermCount, {
                              one: "تم منح إذن واحد محفوظ",
                              two: "تم منح إذنين محفوظين",
                              few: "تم منح {count} أذونات محفوظة",
                              many: "تم منح {count} إذناً محفوظاً",
                              other: "تم منح {count} إذن محفوظ",
                            })
                          : `${grantedWebviewPermCount} saved ${grantedWebviewPermCount === 1 ? "permission" : "permissions"} granted`
                        : isAr
                          ? "لا توجد أذونات محفوظة"
                          : "No saved permissions"}
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={grantedWebviewPermCount === 0}
                    onClick={async () => {
                      const ok = await requestConfirm({
                        title: isAr ? "إعادة ضبط الأذونات؟" : "Reset permissions?",
                        message: isAr
                          ? "سيتم سحب جميع أذونات المتصفح المضمّن المحفوظة، وسيُطلب منك الإذن مجدداً عند الحاجة."
                          : "All saved WebView permissions will be cleared and you will be prompted again when needed.",
                        confirmLabel: isAr ? "إعادة ضبط" : "Reset",
                        cancelLabel: isAr ? "إلغاء" : "Cancel",
                        tone: "danger",
                      });
                      if (!ok) return;
                      clearGrantedWebviewPermissions();
                      setGrantedWebviewPermCount(0);
                      pushNote(
                        "info",
                        isAr ? "تمت إعادة ضبط أذونات المتصفح المضمّن." : "WebView permissions reset.",
                        3200,
                        "settings-permissions",
                      );
                    }}
                  >
                    {isAr ? "إعادة ضبط" : "Reset"}
                  </Button>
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
                            {isAr ? "النسخ الاحتياطي والاستعادة" : "Backup & Restore"}
                          </span>
                          <button
                            type="button"
                            disabled={storageBusyAction !== null}
                            onClick={async () => {
                              setStorageBusyAction("snapshot");
                              try {
                                const payload = buildBackupEnvelopeJson(
                                  updateStatus?.currentVersion ?? FALLBACK_APP_VERSION,
                                );
                                await storageCreateSnapshot("manual", payload);
                                await refreshStorageStats();
                                pushNote("success", isAr ? "تم حفظ نسخة محلية." : "Saved local snapshot.", 3400, "settings-backup");
                              } catch (err) {
                                pushNote(
                                  "error",
                                  formatUserError(
                                    err,
                                    isAr ? "تعذّر حفظ النسخة المحلية." : "Could not save local snapshot.",
                                  ),
                                  5000,
                                  "settings-backup",
                                );
                              } finally {
                                setStorageBusyAction(null);
                              }
                            }}
                            className="text-[11px] text-accent-soft hover:text-white cursor-pointer disabled:opacity-50"
                          >
                            {isAr ? "نسخة الآن" : "Snapshot now"}
                          </button>
                        </div>

                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-white">
                              {isAr ? "ملف نسخة احتياطية محلي" : "Local Backup File"}
                            </div>
                            <div className="text-[11px] text-secondary">
                              {isAr
                                ? <>ملف <bdi dir="ltr">.epilodbackup</bdi> محلي</>
                                : "Save or restore a .epilodbackup file"}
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
                                    updateStatus?.currentVersion ?? FALLBACK_APP_VERSION,
                                  );
                                  const dateTag = new Date().toISOString().slice(0, 10);
                                  const defaultName = `epilod-party-backup-${dateTag}.epilodbackup`;
                                  if (isDesktop()) {
                                    const path = await saveDialog({
                                      title: isAr
                                        ? "حفظ نسخة احتياطية من Epilod Party"
                                        : "Export Epilod Party Backup",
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
                                  pushNote("success", isAr ? "تم حفظ النسخة الاحتياطية بنجاح." : "Backup exported cleanly.", 3400, "settings-backup");
                                } catch (err) {
                                  pushNote(
                                    "error",
                                    formatUserError(
                                      err,
                                      isAr
                                        ? "تعذّر حفظ النسخة الاحتياطية."
                                        : "Could not export backup.",
                                    ),
                                    5000,
                                    "settings-backup",
                                  );
                                } finally {
                                  setStorageBusyAction(null);
                                }
                              }}
                            >
                              {isAr ? "حفظ نسخة" : "Export"}
                            </Button>

                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={storageBusyAction !== null}
                              onClick={async () => {
                                if (isDesktop()) {
                                  try {
                                    const selected = await openDialog({
                                      title: isAr
                                        ? "استعادة نسخة احتياطية لـ Epilod Party"
                                        : "Restore Epilod Party Backup",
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
                                      formatUserError(
                                        err,
                                        isAr
                                          ? "تعذّرت قراءة ملف النسخة الاحتياطية."
                                          : "Could not import backup.",
                                      ),
                                      5000,
                                      "settings-backup",
                                    );
                                  }
                                } else {
                                  browserBackupInputRef.current?.click();
                                }
                              }}
                            >
                              {isAr ? "استعادة نسخة" : "Import"}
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
                                      formatUserError(
                                        err,
                                        isAr
                                          ? "تعذّرت قراءة ملف النسخة الاحتياطية."
                                          : "Could not import backup.",
                                      ),
                                      5000,
                                      "settings-backup",
                                    );
                                  }
                                });
                              }}
                            />
                          </div>
                        </div>

                        <div className="pt-2 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-white">
                              {isAr ? "حفظ التقييمات فقط" : "Export Ratings Only"}
                            </div>
                            <div className="text-[11px] text-secondary">
                              {ratedCount > 0
                                ? isAr
                                  ? (
                                    <>
                                      {formatPlural("ar", ratedCount, {
                                        one: "تقييم واحد",
                                        two: "تقييمان",
                                        few: "{count} تقييمات",
                                        many: "{count} تقييماً",
                                        other: "{count} تقييم",
                                      })}{" "}
                                      · ملف <bdi dir="ltr">.json</bdi> لنقله لموقع Epilod مستقبلاً
                                    </>
                                  )
                                  : `${ratedCount} ${ratedCount === 1 ? "rating" : "ratings"} · Portable .json for Epilod web`
                                : isAr
                                  ? "لا توجد تقييمات محفوظة بعد"
                                  : "No ratings saved yet"}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={storageBusyAction !== null || ratedCount === 0}
                              onClick={async () => {
                                setStorageBusyAction("export-ratings");
                                try {
                                  const payload = buildRatingsExportJson(
                                    updateStatus?.currentVersion ?? FALLBACK_APP_VERSION,
                                  );
                                  const dateTag = new Date().toISOString().slice(0, 10);
                                  const defaultName = `epilod-ratings-${dateTag}.json`;
                                  if (isDesktop()) {
                                    const path = await saveDialog({
                                      title: isAr
                                        ? "حفظ تقييمات Epilod"
                                        : "Export Epilod Ratings",
                                      defaultPath: defaultName,
                                      filters: [{ name: "JSON", extensions: ["json"] }],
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
                                  pushNote(
                                    "success",
                                    isAr
                                      ? "تم حفظ التقييمات بنجاح."
                                      : "Ratings exported cleanly.",
                                    3400,
                                    "settings-backup",
                                  );
                                } catch (err) {
                                  pushNote(
                                    "error",
                                    formatUserError(
                                      err,
                                      isAr
                                        ? "تعذّر حفظ التقييمات."
                                        : "Could not export ratings.",
                                    ),
                                    5000,
                                    "settings-backup",
                                  );
                                } finally {
                                  setStorageBusyAction(null);
                                }
                              }}
                            >
                              {isAr ? "حفظ" : "Export"}
                            </Button>
                          </div>
                        </div>

                        {pendingRestore && (
                          <div className="rounded-xl bg-white/[0.05] p-3 space-y-2.5 anim-pop-in">
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white truncate">
                                  {isAr
                                    ? `استعادة: ${pendingRestore.sourceLabel}`
                                    : `Restore: ${pendingRestore.sourceLabel}`}
                                </div>
                                <div className="text-[11px] text-secondary truncate">
                                  {new Date(pendingRestore.summary.envelope.createdAt).toLocaleDateString(isAr ? "ar-EG-u-nu-latn" : undefined)} ·{" "}
                                  {isAr
                                    ? `${formatPlural("ar", pendingRestore.summary.ratingsCount, {
                                        one: "تقييم واحد",
                                        two: "تقييمان",
                                        few: "{count} تقييمات",
                                        many: "{count} تقييماً",
                                        other: "{count} تقييم",
                                      })} · ${formatPlural("ar", pendingRestore.summary.seriesCount, {
                                        one: "مسلسل واحد",
                                        two: "مسلسلان",
                                        few: "{count} مسلسلات",
                                        many: "{count} مسلسلاً",
                                        other: "{count} مسلسل",
                                      })} · ${formatPlural("ar", pendingRestore.summary.resumeCount, {
                                        one: "استكمال واحد",
                                        two: "استكمالين",
                                        few: "{count} استكمالات",
                                        many: "{count} استكمالاً",
                                        other: "{count} استكمال",
                                      })}`
                                    : `${pendingRestore.summary.ratingsCount} ratings · ${pendingRestore.summary.seriesCount} shows · ${pendingRestore.summary.resumeCount} resume`}
                                </div>
                              </div>
                              <SegmentedTabs<"merge" | "replace">
                                ariaLabel={isAr ? "وضع استعادة النسخة" : "Backup restore mode"}
                                size="sm"
                                value={restoreMode}
                                onChange={setRestoreMode}
                                items={[
                                  { value: "merge", label: isAr ? "دمج" : "Merge" },
                                  { value: "replace", label: isAr ? "استبدال" : "Replace" },
                                ]}
                              />
                            </div>
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => setPendingRestore(null)}
                              >
                                {isAr ? "إلغاء" : "Cancel"}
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
                                      isAr
                                        ? `تمت استعادة النسخة (${restoreMode === "merge" ? "دمج" : "استبدال"}).`
                                        : `Restored backup (${restoreMode === "merge" ? "merged" : "replaced"}).`,
                                      3400,
                                      "settings-backup",
                                    );
                                  } catch (err) {
                                    pushNote(
                                      "error",
                                      formatUserError(
                                        err,
                                        isAr
                                          ? "تعذّرت استعادة النسخة."
                                          : "Could not restore backup.",
                                      ),
                                      5000,
                                      "settings-backup",
                                    );
                                  } finally {
                                    setStorageBusyAction(null);
                                  }
                                }}
                              >
                                {isAr
                                  ? restoreMode === "merge"
                                    ? "تأكيد الدمج"
                                    : "تأكيد الاستبدال"
                                  : `Confirm ${restoreMode === "merge" ? "Merge" : "Replace"}`}
                              </Button>
                            </div>
                          </div>
                        )}

                        {snapshots.length > 0 && (
                          <div className="pt-2.5 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] text-muted">
                                {snapshotsExpanded
                                  ? (isAr ? `النسخ التلقائية (${snapshots.length})` : `Automatic snapshots (${snapshots.length})`)
                                  : (isAr ? "أحدث نسخة تلقائية" : "Latest automatic snapshot")}
                              </span>
                              {snapshots.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => setSnapshotsExpanded((v) => !v)}
                                  className="text-[11px] text-secondary hover:text-white cursor-pointer"
                                >
                                  {snapshotsExpanded
                                    ? isAr
                                      ? "إخفاء"
                                      : "Show less"
                                    : isAr
                                      ? `عرض الكل (${snapshots.length})`
                                      : `View all (${snapshots.length})`}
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
                                    <span dir={isAr ? "rtl" : "ltr"} className="text-xs text-white/90 truncate [unicode-bidi:isolate]">
                                      {new Date(snap.createdAtSecs * 1000).toLocaleString(isAr ? "ar-EG-u-nu-latn" : undefined)}
                                    </span>
                                    <span className="px-1.5 py-0.5 rounded-full bg-white/[0.08] text-[10px] font-medium text-secondary shrink-0">
                                      {isAr
                                        ? snap.reason === "weekly"
                                          ? "أسبوعي"
                                          : snap.reason === "manual"
                                            ? "يدوي"
                                            : snap.reason === "daily"
                                              ? "يومي"
                                              : snap.reason === "pre-update"
                                                ? "قبل التحديث"
                                                : snap.reason === "pre-oauth-restore"
                                                  ? "قبل استعادة الحساب"
                                                  : snap.reason
                                        : snap.reason}
                                    </span>
                                    <span dir="ltr" className="text-[10.5px] text-muted num shrink-0 [unicode-bidi:isolate]">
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
                                          formatUserError(
                                            err,
                                            isAr
                                              ? "تعذّرت قراءة ملف النسخة الاحتياطية."
                                              : "Could not import backup.",
                                          ),
                                          5000,
                                          "settings-backup",
                                        );
                                      }
                                    }}
                                  >
                                    {isAr ? "استعادة" : "Restore"}
                                  </Button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Storage & Cache Card */}
                      <div className="rounded-2xl bg-white/[0.035] p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[11px] font-medium uppercase tracking-wider text-muted whitespace-nowrap">
                              {isAr ? "التخزين والملفات المؤقتة" : "Storage & Cache"}
                            </span>
                            {storageStats && (
                              <span className="inline-flex items-center gap-1.5 text-[11px] text-secondary num whitespace-nowrap shrink-0">
                                <span aria-hidden="true">·</span>
                                <span dir="ltr" className="[unicode-bidi:isolate]">{formatBytesCompact(totalUsedBytes)}</span>
                                <span>{isAr ? "مستخدم" : "used"}</span>
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            {isDesktop() && (
                              <button
                                type="button"
                                onClick={() =>
                                  void storageOpenUserdataFolder().catch((err) =>
                                    pushNote(
                                      "error",
                                      formatUserError(
                                        err,
                                        isAr
                                          ? "تعذّر فتح مجلد البيانات."
                                          : "Could not open data folder.",
                                      ),
                                      5000,
                                      "settings-cache",
                                    ),
                                  )
                                }
                                className="text-[11px] text-secondary hover:text-white cursor-pointer whitespace-nowrap"
                              >
                                {isAr ? "فتح المجلد" : "Open folder"}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void refreshStorageStats()}
                              disabled={storageLoading}
                              className="text-[11px] text-secondary hover:text-white cursor-pointer disabled:opacity-50 whitespace-nowrap"
                            >
                              {storageLoading ? (isAr ? "جارٍ التحديث…" : "Refreshing…") : (isAr ? "تحديث" : "Refresh")}
                            </button>
                          </div>
                        </div>

                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-white">{isAr ? "سجل الدردشة" : "Chat History"}</div>
                              <div className="text-[11px] text-secondary">
                                {chatHistoryRooms.length > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => setChatRoomsExpanded((v) => !v)}
                                    className="hover:text-white transition-colors cursor-pointer"
                                  >
                                    {isAr
                                      ? formatPlural("ar", chatHistoryRooms.length, {
                                          one: "غرفة واحدة",
                                          two: "غرفتان",
                                          few: "{count} غرف",
                                          many: "{count} غرفة",
                                          other: "{count} غرفة",
                                        })
                                      : `${chatHistoryRooms.length} ${chatHistoryRooms.length === 1 ? "room" : "rooms"}`}{" "}
                                    ·{" "}
                                    <span dir="ltr" className="inline-block">
                                      {formatBytesCompact(
                                        storageStats?.chatHistoryBytes ??
                                          chatHistoryRooms.reduce((sum, r) => sum + r.sizeBytes, 0),
                                      )}
                                    </span>{" "}
                                    <span className="text-accent-soft inline-flex items-center gap-1">
                                      <AppChevronIcon
                                        size={10}
                                        direction={chatRoomsExpanded ? "down" : isAr ? "left" : "right"}
                                      />
                                      <span>{chatRoomsExpanded ? (isAr ? "إخفاء" : "Hide") : (isAr ? "إدارة" : "Manage")}</span>
                                    </span>
                                  </button>
                                ) : (
                                  isAr ? "لا توجد محادثات محفوظة" : "No saved chats"
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-2.5 shrink-0">
                              <div className="inline-flex items-center gap-1.5 text-[11px] text-secondary select-none">
                                <span>{isAr ? "حفظ" : "Save"}</span>
                                <GlassSwitch
                                  checked={saveChatHistory}
                                  onChange={() => setSaveChatHistory(!saveChatHistory)}
                                  ariaLabel={isAr ? "حفظ سجل الدردشة" : "Save chat history"}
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
                                        isAr
                                          ? "تم مسح سجل الدردشة المحفوظ بالكامل."
                                          : "Cleared all saved chat history.",
                                        3400,
                                        "settings-cache",
                                      );
                                    } catch (err) {
                                      pushNote(
                                        "error",
                                        formatUserError(
                                          err,
                                          isAr
                                            ? "تعذّر مسح سجل الدردشة."
                                            : "Could not clear chat history.",
                                        ),
                                        5000,
                                        "settings-cache",
                                      );
                                    } finally {
                                      setStorageBusyAction(null);
                                    }
                                  }}
                                >
                                  {confirmClearAllChats
                                    ? isAr
                                      ? "تأكيد؟"
                                      : "Confirm?"
                                    : isAr
                                      ? "مسح"
                                      : "Clear"}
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
                                    ? isAr
                                      ? "غرفة غير معروفة"
                                      : "Unknown room"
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
                                      <GlassHoverTip label={isAr ? `حذف سجل دردشة ${label}` : `Delete chat history for ${label}`}>
                                        <button
                                          type="button"
                                          disabled={storageBusyAction !== null}
                                          aria-label={isAr ? `حذف سجل دردشة ${label}` : `Delete chat history for ${label}`}
                                          onClick={async () => {
                                            const ok = await requestConfirm({
                                              title: isAr ? "حذف سجل الغرفة؟" : "Delete room chat history?",
                                              message: isAr
                                                ? `سيتم حذف سجل الدردشة المحفوظ للغرفة "${label}" نهائياً.`
                                                : `This will permanently delete the saved chat history for "${label}".`,
                                              confirmLabel: isAr ? "حذف" : "Delete",
                                              cancelLabel: isAr ? "إلغاء" : "Cancel",
                                              tone: "danger",
                                            });
                                            if (!ok) return;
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
                                                  isAr
                                                    ? "تعذّر حذف سجل دردشة الغرفة."
                                                    : "Could not delete room chat history.",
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
                                      </GlassHoverTip>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-white">{isAr ? "الملفات المؤقتة" : "Temporary Cache"}</div>
                              <div className="text-[11px] text-secondary">
                                {storageStats
                                  ? (isAr
                                    ? <><span dir="ltr" className="inline-block">{formatBytesCompact(totalCacheBytes)}</span> · صور مصغرة، ترجمات، وملفات التحديث</>
                                    : `${formatBytesCompact(totalCacheBytes)} · thumbnails, subtitles & updates`)
                                  : (isAr
                                    ? "صور مصغرة، ترجمات، وملفات التحديث"
                                    : "Thumbnails, subtitles & update packages")}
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
                                    isAr ? "تم مسح جميع الملفات المؤقتة." : "Cleared all regenerable caches.",
                                    3400,
                                    "settings-cache",
                                  );
                                } catch (err) {
                                  pushNote(
                                    "error",
                                    formatUserError(
                                      err,
                                      isAr
                                        ? "تعذّر مسح بعض الملفات المؤقتة."
                                        : "Could not clear temporary caches.",
                                    ),
                                    5000,
                                    "settings-cache",
                                  );
                                } finally {
                                  setStorageBusyAction(null);
                                }
                              }}
                            >
                              {isAr ? "مسح" : "Clear"}
                            </Button>
                          </div>

                          <div className="pt-1">
                            <button
                              type="button"
                              onClick={() => setCacheDetailsExpanded((v) => !v)}
                              className="inline-flex items-center gap-1 text-[11px] text-secondary hover:text-white transition-colors cursor-pointer"
                            >
                              <AppChevronIcon
                                size={10}
                                direction={cacheDetailsExpanded ? "down" : isAr ? "left" : "right"}
                              />
                              <span>
                                {cacheDetailsExpanded
                                  ? (isAr ? "إخفاء التفاصيل وحد الصور المصغرة" : "Hide breakdown & thumbnail limit")
                                  : (isAr ? "التفاصيل وحد الصور المصغرة" : "Breakdown & thumbnail cache limit")}
                              </span>
                            </button>

                            {cacheDetailsExpanded && (
                              <div className="mt-2.5 rounded-xl bg-white/[0.03] p-3 space-y-2.5 text-[11px]">
                                <div className="flex items-center justify-between text-secondary">
                                  <span>
                                    {isAr
                                      ? "بياناتك (التقييمات، سجل المشاهدة، الإعدادات)"
                                      : "Your data (ratings, progress, settings)"}
                                  </span>
                                  <span dir="ltr" className="text-white num">
                                    {storageStats
                                      ? formatBytesCompact(storageStats.userdataBytes)
                                      : "—"}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between text-secondary">
                                  <span>
                                    {isAr
                                      ? `مصغرات شريط التقديم (${storageStats ? storageStats.thumbsFiles : "—"})`
                                      : `Seekbar thumbnails (${storageStats ? `${storageStats.thumbsFiles} sprites` : "—"})`}
                                  </span>
                                  <span dir="ltr" className="text-white num">
                                    {storageStats
                                      ? formatBytesCompact(storageStats.thumbsBytes)
                                      : "—"}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between text-secondary">
                                  <span>
                                    {isAr
                                      ? `ترجمات مؤقتة (${storageStats ? formatPlural("ar", storageStats.subtitlesFiles, {
                                          zero: "لا توجد ملفات",
                                          one: "ملف واحد",
                                          two: "ملفان",
                                          few: "{count} ملفات",
                                          many: "{count} ملفاً",
                                          other: "{count} ملف",
                                        }) : "—"})`
                                      : `Subtitle cache (${storageStats ? `${storageStats.subtitlesFiles} files` : "—"})`}
                                  </span>
                                  <span dir="ltr" className="text-white num">
                                    {storageStats
                                      ? formatBytesCompact(storageStats.subtitlesBytes)
                                      : "—"}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between text-secondary">
                                  <span>
                                    {isAr ? "ملفات مؤقتة وتحديثات أخرى" : "Other cache & updates"}
                                  </span>
                                  <span dir="ltr" className="text-white num">
                                    {storageStats
                                      ? formatBytesCompact(storageStats.otherCacheBytes)
                                      : "—"}
                                  </span>
                                </div>
                                <div className="pt-2 space-y-1.5">
                                  <span className="text-muted block">
                                    {isAr ? "حد الصور المصغرة" : "Thumbnail limit"}
                                  </span>
                                  <SegmentedTabs<"12" | "24" | "50" | "100">
                                    ariaLabel={isAr ? "حد الملفات المؤقتة للصور" : "Thumbnail cache limit"}
                                    size="sm"
                                    fullWidth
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
                                      { value: "12", label: "\u206612 MB\u2069" },
                                      { value: "24", label: "\u206624 MB\u2069" },
                                      { value: "50", label: "\u206650 MB\u2069" },
                                      { value: "100", label: "\u2066100 MB\u2069" },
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
              <div data-setting-id="updates-section" className="anim-tab-in space-y-5 px-3">
                {/* 1. Version Status & Primary Action Header */}
                <div className="flex flex-wrap items-start justify-between gap-3">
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
                        Epilod Party v{updateStatus?.currentVersion ?? FALLBACK_APP_VERSION}
                      </span>
                    </div>
                    <p className="text-xs text-secondary leading-relaxed">
                      {availability === "downloadedReady" && availableRelease
                        ? isAr
                          ? `الإصدار ${availableRelease.version} جاهز للتثبيت`
                          : `Version ${availableRelease.version} is ready to install`
                        : availability === "updateAvailable" && availableRelease
                          ? isAr
                            ? `يتوفر الإصدار ${availableRelease.version} · ${formatBytesCompact(
                                updateStatus?.effectiveSizeBytes &&
                                  updateStatus.effectiveSizeBytes > 0
                                  ? updateStatus.effectiveSizeBytes
                                  : availableRelease.sizeBytes,
                              )}${updateStatus?.isPatchUpdate ? " (تحديث سريع)" : ""}`
                            : `Version ${availableRelease.version} is available · ${formatBytesCompact(
                                updateStatus?.effectiveSizeBytes &&
                                  updateStatus.effectiveSizeBytes > 0
                                  ? updateStatus.effectiveSizeBytes
                                  : availableRelease.sizeBytes,
                              )}${updateStatus?.isPatchUpdate ? " (Quick Patch)" : ""}`
                          : availability === "unsupportedUpgrade"
                            ? isAr
                              ? "هذا الإصدار قديم ويتطلب تثبيت النسخة الجديدة يدوياً"
                              : updateStatus?.message ?? "Manual upgrade required"
                            : isAr
                              ? "لديك أحدث إصدار"
                              : updateStatus?.message ?? "You’re on the latest version"}
                      {!availableRelease && lastCheckedLabel && (
                        <span className="text-muted">
                          {isAr
                            ? ` · آخر فحص ${lastCheckedLabel}`
                            : ` · Checked at ${lastCheckedLabel}`}
                        </span>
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
                          ? isAr
                            ? "جارٍ تشغيل المثبّت…"
                            : "Launching Updater..."
                          : isAr
                            ? `إعادة التشغيل والتحديث إلى v${availableRelease.version}`
                            : `Restart & Update to v${availableRelease.version}`}
                      </Button>
                    ) : isDownloadingUpdate ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void cancelUpdateDownload()}
                      >
                        <PlayerPauseIcon size={14} />
                        {isAr ? "إيقاف مؤقت" : "Pause"}
                      </Button>
                    ) : availability === "updateAvailable" && availableRelease ? (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => void startUpdateDownload()}
                      >
                        <AppDownloadIcon size={14} />
                        {isUpdatePaused
                          ? isAr
                            ? "استكمال"
                            : "Resume"
                          : isAr
                            ? `تحميل v${availableRelease.version}`
                            : `Download v${availableRelease.version}`}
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
                        {isCheckingUpdates
                          ? (isAr ? "جارٍ التحقق…" : "Checking...")
                          : (isAr ? "التحقق من التحديثات" : "Check for Updates")}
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
                          className={`ep-scrubber-fill h-full w-full ${isAr ? "origin-right" : "origin-left"} transition-transform duration-150 ease-out`}
                          style={{ transform: `scaleX(${progressFraction})` }}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-secondary truncate num">
                          {updateProgress.totalBytes > 0
                            ? isAr
                              ? `${formatBytesCompact(updateProgress.downloadedBytes)} من ${formatBytesCompact(updateProgress.totalBytes)}`
                              : `${formatBytesCompact(updateProgress.downloadedBytes)} of ${formatBytesCompact(updateProgress.totalBytes)}`
                            : isAr
                              ? updateProgress.stage === "verifying"
                                ? "جارٍ التحقق من سلامة الملف…"
                                : updateProgress.stage === "paused"
                                  ? "التحميل متوقف مؤقتاً"
                                  : updateProgress.stage === "ready"
                                    ? "التحديث جاهز للتثبيت"
                                    : updateProgress.stage === "downloading"
                                      ? "جارٍ تحميل التحديث…"
                                      : "جارٍ التحضير…"
                              : updateProgress.message}
                          {updateProgress.speedBps > 0 && (
                            <span dir="ltr" className="text-muted"> · {formatTransferSpeed(updateProgress.speedBps)}</span>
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
                        {isAr
                          ? `الجديد في v${availableRelease.version}`
                          : `What’s New in v${availableRelease.version}`}
                      </span>
                      <button
                        type="button"
                        disabled={isCheckingUpdates || isDownloadingUpdate || isApplyingUpdate}
                        onClick={() => void checkForUpdates(false)}
                        className="ep-press text-[11px] font-medium text-secondary hover:text-white cursor-pointer disabled:opacity-45"
                      >
                        {isCheckingUpdates
                          ? isAr
                            ? "جارٍ الفحص…"
                            : "Checking…"
                          : isAr
                            ? "فحص مجدداً"
                            : "Check again"}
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
                <div data-setting-id="media-library-folders" className="pt-2 space-y-2.5">
                  <div className="flex items-center gap-1.5">
                    <div className="text-[13px] font-medium text-white">{isAr ? "التحديثات التلقائية" : "Automatic Updates"}</div>
                    <InfoTipDot tip={isAr ? "التلقائي يثبت التحديثات في الخلفية؛ إشعار يبلغك وتقوم بالتنزيل يدوياً" : "Auto installs updates in the background; Notify checks and lets you download manually"} />
                  </div>
                  <SegmentedTabs<"auto" | "notify" | "manual">
                    ariaLabel={isAr ? "سلوك تحديث التطبيق" : "App update behavior"}
                    size="sm"
                    fullWidth
                    value={autoDownloadUpdates ? "auto" : autoCheckUpdates ? "notify" : "manual"}
                    items={[
                      { value: "auto", label: isAr ? "تلقائي" : "Auto" },
                      { value: "notify", label: isAr ? "إشعار" : "Notify" },
                      { value: "manual", label: isAr ? "يدوي" : "Manual" },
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
              <div data-setting-id="server-endpoint" className="anim-tab-in space-y-4">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <div className="text-xs font-medium text-white">{isAr ? "خادم المزامنة" : "Sync Server"}</div>
                    <InfoTipDot tip={isAr ? "الجميع يستخدم Epilod Cloud لضمان تطابق أكواد الغرف المكونة من 6 أرقام." : "Everyone uses Epilod Cloud so 6-digit room codes always match."} />
                  </div>
                  <div className="ep-glass-input rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <span dir="ltr" className="text-xs font-medium text-white">Epilod Cloud</span>
                    <span dir="ltr" className="text-[11px] text-secondary">Cloudflare Edge · TLS</span>
                  </div>
                </div>

                <TextField
                  label={isAr ? "كلمة سر الغرفة (اختياري)" : "Room Password (Optional)"}
                  type="password"
                  value={passwordDraft}
                  maxLength={128}
                  placeholder={isAr ? "تُحفظ في الذاكرة لهذه الجلسة فقط" : "Kept in memory for this session only"}
                  onChange={(e) => setPasswordDraft(e.target.value)}
                  hint={isAr ? "لا تُحفظ على القرص أبداً." : "Never saved to disk."}
                />

                <div className="flex items-center justify-end pt-1">
                  <Button variant="primary" size="sm" onClick={handleSaveServer}>
                    <AppCheckIcon size={13} />
                    {isAr ? "حفظ كلمة السر" : "Save Password"}
                  </Button>
                </div>

                <div className="pt-1">
                  <ComfortSwitchRow
                    flush
                    settingId="server-lan-smb"
                      title={isAr ? "السماح بمجلدات الشبكة المحلية (UNC / SMB)" : "Allow Shared LAN Folders (UNC / SMB)"}
                    description={isAr ? "السماح بفتح الأفلام من مسارات الشبكة المشتركة على شبكة الواي فاي المنزلية." : "Permit opening movies from mapped network paths on your home Wi-Fi."}
                    checked={allowNetworkShares}
                    onChange={(allow) => {
                      setStoreAllowShares(allow);
                      void setAllowNetworkShares(allow);
                    }}
                  />
                </div>

                <div data-setting-id="media-library-folders" className="pt-2 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white">{isAr ? "مجلدات مكتبة الوسائط" : "Media Library Folders"}</div>
                      <div className="text-[11px] text-secondary leading-snug">
                        {isAr
                          ? "يتم البحث فيها تلقائياً مع مجلدات الفيديوهات والتنزيلات عند فتح مسلسل أو فيلم."
                          : "Automatically searched alongside Videos & Downloads when friends load a show or movie."}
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
                          title: isAr ? "إضافة مجلد لمكتبة الوسائط" : "Add Media Library Folder",
                        }).then((chosen) => {
                          if (typeof chosen === "string" && chosen) {
                            addCustomLibraryFolder(chosen);
                            clearLocalMatchCache();
                          }
                        });
                      }}
                    >
                      {isAr ? "إضافة مجلد…" : "Add Folder…"}
                    </Button>
                  </div>

                  {customLibraryFolders.length > 0 ? (
                    <div className="space-y-1">
                      {customLibraryFolders.map((folder) => (
                        <div
                          key={folder}
                          className="ep-menu-row rounded-xl px-3 py-1.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <GlassHoverTip label={folder} className="min-w-0 flex-1">
                            <span dir="ltr" className="block truncate text-primary [unicode-bidi:isolate]">
                              {folder}
                            </span>
                          </GlassHoverTip>
                          <button
                            type="button"
                            aria-label={isAr ? `إزالة ${folder}` : `Remove ${folder}`}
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
                      {isAr
                        ? "لم تُضف مجلدات إضافية بعد (الفيديوهات والتنزيلات وسطح المكتب ومجلدات المسلسلات المحفوظة مشمولة تلقائياً)."
                        : "No extra folders added yet (Videos, Downloads, Desktop, and saved series folders are already included)."}
                    </p>
                  )}
                </div>
              </div>
            )}

            {tab === "logs" && (
              <div data-setting-id="diagnostics-logs" className="anim-tab-in space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p dir={logsPath ? "ltr" : dir} className="text-[11px] text-muted truncate">
                    {logsPath || (isAr ? "سجل الجلسة" : "Session log")}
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
                            pushNote("success", isAr ? "تم نسخ تقرير التشخيص (بعد إخفاء المسارات وكلمات السر)." : "Diagnostic report copied (paths & passwords redacted).", 3400, "diag-copy");
                          })
                          .catch(() =>
                            pushNote(
                              "error",
                              isAr ? "تعذّر نسخ تقرير التشخيص." : "Could not copy diagnostic report.",
                              5000,
                              "diag-copy",
                            ),
                          );
                      }}
                    >
                      {reportCopied ? (
                        <>
                          <AppCheckIcon size={13} className="text-ok anim-pop-in" />
                          <span className="text-ok">{isAr ? "تم النسخ" : "Copied"}</span>
                        </>
                      ) : (
                        isAr ? "نسخ تقرير التشخيص" : "Copy diagnostic report"
                      )}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => void loadLogs()}>
                      <AppResetIcon clockwise size={14} className={logsLoading ? "animate-spin" : ""} />
                      {isAr ? "تحديث" : "Refresh"}
                    </Button>
                  </div>
                </div>

                <div className="ep-glass-tray h-64 overflow-hidden rounded-2xl py-2 flex flex-col">
                  <div dir="ltr" className="ep-settings-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 py-1 ep-mono-log text-[11px] space-y-1">
                    {logs.length === 0 ? (
                      <p dir={dir} className="font-sans text-muted p-2 text-start">{isAr ? "لا توجد أحداث تشخيص مسجلة بعد." : "No diagnostic events recorded yet."}</p>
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
      <DiscordRecoveryGuideModal
        open={open && discordGuideOpen}
        dir={dir}
        isAr={isAr}
        onClose={() => setDiscordGuideOpen(false)}
      />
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
  const { locale } = useI18n();
  const isAr = locale === "ar";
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
      setStatusMsg(isAr ? "قناة الاتصال غير متصلة حالياً." : "Presence channel offline.");
    } finally {
      setLoading(false);
    }
  }, [isAr]);

  const handleRevokeOthers = async () => {
    const otherCount = sessions?.filter((s) => !s.isCurrent).length ?? 0;
    const ok = await requestConfirm({
      title: isAr ? "تسجيل خروج الأجهزة الأخرى؟" : "Sign out other devices?",
      message: isAr
        ? formatPlural("ar", otherCount, {
            one: "سيتم تسجيل خروج جهاز آخر مرتبط بحسابك فوراً.",
            two: "سيتم تسجيل خروج جهازين آخرين مرتبطين بحسابك فوراً.",
            few: "سيتم تسجيل خروج {count} أجهزة أخرى مرتبطة بحسابك فوراً.",
            many: "سيتم تسجيل خروج {count} جهازاً آخراً مرتبطاً بحسابك فوراً.",
            other: "سيتم تسجيل خروج {count} جهاز آخر مرتبط بحسابك فوراً.",
          })
        : `This will immediately sign out ${otherCount} other linked ${otherCount === 1 ? "device" : "devices"}.`,
      confirmLabel: isAr ? "تسجيل الخروج" : "Sign out",
      cancelLabel: isAr ? "إلغاء" : "Cancel",
      tone: "danger",
    });
    if (!ok) return;
    setRevoking(true);
    try {
      const res = await presenceRpc<{ ok?: boolean; revokedCount?: number }>({
        type: "revokeOtherSessions",
      });
      if (res?.ok) {
        const revoked = res.revokedCount ?? 0;
        setStatusMsg(
          isAr
            ? formatPlural("ar", revoked, {
                zero: "لم يتم تسجيل خروج أي جهاز.",
                one: "تم تسجيل خروج جهاز واحد آخر.",
                two: "تم تسجيل خروج جهازين آخرين.",
                few: "تم تسجيل خروج {count} أجهزة أخرى.",
                many: "تم تسجيل خروج {count} جهازاً آخراً.",
                other: "تم تسجيل خروج {count} جهاز آخر.",
              })
            : `Signed out ${revoked} other session(s).`,
        );
        void loadSessions();
      }
    } catch {
      setStatusMsg(isAr ? "تعذّر تسجيل خروج الجلسات الأخرى." : "Failed to revoke sessions.");
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="pt-1">
      <div className="rounded-2xl bg-white/[0.03] p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AppLinkedDevicesIcon size={14} className="text-accent-bright shrink-0" />
            <span className="text-xs font-medium text-white truncate">
              {isAr ? "الأجهزة المرتبطة" : "Linked Presence Sessions"}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadSessions()}
              className="ep-bar-pill ep-press h-6.5 px-2.5 rounded-full text-[11px] text-secondary hover:text-white cursor-pointer whitespace-nowrap shrink-0"
            >
              {loading
                ? (isAr ? "جارٍ الفحص…" : "Checking...")
                : sessions
                  ? (isAr ? "تحديث" : "Refresh")
                  : (isAr ? "فحص الأجهزة" : "Check Devices")}
            </button>
            {sessions && sessions.filter((s) => !s.isCurrent).length > 0 && (
              <button
                type="button"
                disabled={revoking}
                onClick={() => void handleRevokeOthers()}
                className="ep-press h-6.5 px-2.5 rounded-full bg-bad/15 hover:bg-bad/25 border border-bad/25 text-[11px] font-medium text-bad cursor-pointer whitespace-nowrap shrink-0"
              >
                {revoking
                  ? (isAr ? "جارٍ الخروج…" : "Signing out...")
                  : (isAr ? "تسجيل خروج الأجهزة الأخرى" : "Sign out others")}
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
                  {s.username || (isAr ? "جهاز" : "Device")} · <span className="font-mono text-muted">{s.deviceId.slice(0, 12)}</span>
                </span>
                <span className={s.isCurrent ? "text-ok font-medium" : "text-muted"}>
                  {s.isCurrent ? (isAr ? "هذا الجهاز" : "This device") : (isAr ? "نشط" : "Active")}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
