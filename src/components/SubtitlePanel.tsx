import { open } from "@tauri-apps/plugin-dialog";
import {
  AppAlertIcon,
  AppCheckIcon,
  AppChevronIcon,
  AppResetIcon,
  AppSlidersIcon,
  AppSparkleIcon,
  AppStopIcon,
} from "./ui/AppIcons";
import {
  MenuAddFileIcon,
  MenuBoldIcon,
  MenuDownloadIcon,
  MenuEncodingIcon,
  MenuFontIcon,
  MenuOverrideFansubIcon,
  MenuSearchIcon,
  MenuSubtitlesOffIcon,
} from "./ui/MenuIcons";
import { PlayerCaptionsIcon, PlayerSendIcon } from "./ui/PlayerIcons";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { GlassSwitchTrack } from "./ui/GlassSwitch";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  formatAutoSyncStage,
  summarizeAutoSyncOutcome,
} from "../lib/autoSyncSummary";
import { isDesktop } from "../lib/bridge";
import { formatUserError } from "../lib/errors";
import { getFileDisplayName } from "../lib/fileDrop";
import {
  mpvAddSubtitle,
  mpvRemoveSubtitle,
  mpvSetSecondarySubDelay,
  mpvSetSecondarySubTrack,
  mpvSetSubDelay,
  mpvSetSubStyle,
  mpvSetSubTrack,
  safeMpvCall,
  subtitleAutoSync,
  subtitleCancelAutoSync,
  subtitleDownloadOnline,
  subtitleSearchOnline,
  type OnlineSubtitleCandidate,
  type OnlineSubtitleSearchResult,
  type SubtitleEncodingHint,
} from "../lib/mpv";
import { runWithHiddenMpvSurface } from "../lib/playerActions";
import { buildMediaFileKey } from "../lib/resume";
import { deriveSeriesKeyForFile, saveSeriesTrackPref } from "../lib/seriesTrackPrefs";
import {
  applySharedRoomSubtitle,
  formatSubDelayTag,
  pushSubtitleDelayToRoom,
} from "../lib/sharedSubtitleActions";
import {
  clearPerFileSubtitlePref,
  savePerFileSubtitlePref,
} from "../lib/subtitlePrefs";
import { maskPeerDisplayName, resolveEffectiveUsername } from "../lib/syncController";
import { syncShareSubtitle } from "../lib/syncplay";
import { createLeadingTrailingThrottle } from "../lib/throttle";
import {
  buildSubTrackOptions,
  formatDelayLabel,
  formatSubtitleTrackDisplay,
  normalizeSubtitleLang,
  resolveEmbeddedSyncTarget,
  selectSubTrack,
} from "../lib/tracks";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { LtrToken } from "./ui/LtrToken";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import {
  buildSubStyleParams,
  deriveCleanSearchQuery,
  SUBTITLE_COLORS,
  SUBTITLE_ENCODING_OPTIONS,
  SUBTITLE_FONTS,
  SUBTITLE_SEARCH_LANGUAGES,
  useSubtitleStore,
} from "../store/useSubtitleStore";
import { Scrubber } from "./ui/Scrubber";
import { SegmentedTabs } from "./ui/SegmentedTabs";
import { SelectMenu } from "./ui/SelectMenu";

const QUICK_SIZES = [
  { label: "Small", px: 36 },
  { label: "Medium", px: 44 },
  { label: "Large", px: 58 },
] as const;

const SHAREABLE_SUB_EXT_RE = /\.(srt|vtt|ass|ssa)$/i;

function applyStyleNow(
  overrides?: Parameters<typeof buildSubStyleParams>[1],
): void {
  const s = useSubtitleStore.getState();
  safeMpvCall(mpvSetSubStyle(buildSubStyleParams(s, overrides)), "mpvSetSubStyle");
}

export const SubtitlePanel = memo(function SubtitlePanel() {
  const videoPath = useAppStore((s) => s.selectedFilePath);
  const username = useAppStore((s) => s.username);
  const lowPowerMode = useAppStore((s) => s.lowPowerMode);
  const preferredSubtitleLangs = useAppStore((s) => s.preferredSubtitleLangs);
  const setPreferredSubtitleLangs = useAppStore((s) => s.setPreferredSubtitleLangs);
  const openSubtitlesApiKey = useAppStore((s) => s.openSubtitlesApiKey);

  const loaded = usePlayerStore((s) => s.loaded);
  const tracks = usePlayerStore((s) => s.tracks);
  const { dir, t, locale } = useI18n();
  const isAr = locale === "ar";
  const detectedSubLangs = usePlayerStore((s) => s.detectedSubLangs);
  const roomCode = useAppStore((s) => s.roomCode);
  const hideParticipants = useAppStore((s) => s.hideParticipants);

  const loadedFilePath = useSubtitleStore((s) => s.loadedFilePath);
  const originalFilePath = useSubtitleStore((s) => s.originalFilePath);
  const font = useSubtitleStore((s) => s.font);
  const bold = useSubtitleStore((s) => s.bold);
  const fontSize = useSubtitleStore((s) => s.fontSize);
  const color = useSubtitleStore((s) => s.color);
  const borderSize = useSubtitleStore((s) => s.borderSize);
  const pos = useSubtitleStore((s) => s.pos);
  const visible = useSubtitleStore((s) => s.visible);
  const overrideAssStyle = useSubtitleStore((s) => s.overrideAssStyle);
  const encodingHint = useSubtitleStore((s) => s.encodingHint);
  const delaySecs = useSubtitleStore((s) => s.delaySecs);
  const secondarySubId = useSubtitleStore((s) => s.secondarySubId);
  const setSecondarySubId = useSubtitleStore((s) => s.setSecondarySubId);
  const autoSyncBusy = useSubtitleStore((s) => s.autoSyncBusy);
  const autoSyncStage = useSubtitleStore((s) => s.autoSyncStage);
  const autoSyncOutcome = useSubtitleStore((s) => s.autoSyncOutcome);
  const autoSyncError = useSubtitleStore((s) => s.autoSyncError);
  const preSyncTarget = useSubtitleStore((s) => s.preSyncTarget);
  const autoFetchStatus = useSubtitleStore((s) => s.autoFetchStatus);
  const autoFetchMessage = useSubtitleStore((s) => s.autoFetchMessage);
  const sharedSubtitles = useSubtitleStore((s) => s.sharedSubtitles);
  const syncStatus = useSyncStore((s) => s.status);
  const participants = useSyncStore((s) => s.participants);
  const syncConnected = syncStatus.state === "connected";

  const setFont = useSubtitleStore((s) => s.setFont);
  const setBold = useSubtitleStore((s) => s.setBold);
  const setFontSize = useSubtitleStore((s) => s.setFontSize);
  const setColor = useSubtitleStore((s) => s.setColor);
  const setBorderSize = useSubtitleStore((s) => s.setBorderSize);
  const setPos = useSubtitleStore((s) => s.setPos);
  const setVisible = useSubtitleStore((s) => s.setVisible);
  const setOverrideAssStyle = useSubtitleStore((s) => s.setOverrideAssStyle);
  const setEncodingHint = useSubtitleStore((s) => s.setEncodingHint);
  const setDelaySecs = useSubtitleStore((s) => s.setDelaySecs);
  const nudgeDelay = useSubtitleStore((s) => s.nudgeDelay);
  const setLoadedTrack = useSubtitleStore((s) => s.setLoadedTrack);
  const clearLoadedTrack = useSubtitleStore((s) => s.clearLoadedTrack);
  const setAutoSyncBusy = useSubtitleStore((s) => s.setAutoSyncBusy);
  const setPreSyncTarget = useSubtitleStore((s) => s.setPreSyncTarget);
  const setAutoSyncResult = useSubtitleStore((s) => s.setAutoSyncResult);
  const setAutoSyncError = useSubtitleStore((s) => s.setAutoSyncError);
  const setAutoFetchState = useSubtitleStore((s) => s.setAutoFetchState);

  const pushNote = useNotificationStore((s) => s.push);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showOnlineSearch, setShowOnlineSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState(() => deriveCleanSearchQuery(videoPath));
  const [searchLang, setSearchLang] = useState<string>(() => preferredSubtitleLangs || "all");
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResult, setSearchResult] = useState<OnlineSubtitleSearchResult | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [sharingSub, setSharingSub] = useState(false);
  const [applyingSharedId, setApplyingSharedId] = useState<string | null>(null);
  const searchGenRef = useRef(0);
  const lastVideoQueryPathRef = useRef<string | null>(videoPath);

  useEffect(() => {
    if (lastVideoQueryPathRef.current !== videoPath) {
      lastVideoQueryPathRef.current = videoPath;
      setSearchQuery(deriveCleanSearchQuery(videoPath));
      setSearchResult(null);
      setSearchError(null);
    }
  }, [videoPath]);

  const throttledApplyStyle = useMemo(
    () => createLeadingTrailingThrottle(() => applyStyleNow(), 60),
    [],
  );

  useEffect(() => () => throttledApplyStyle.cancel(), [throttledApplyStyle]);

  const subOptions = buildSubTrackOptions(tracks).filter((opt) => opt.track !== null);
  const selectedAudio = tracks.find((t) => t.type === "audio" && t.selected) ?? null;

  const {
    selectedSub,
    subIsBitmap,
    fallbackEmbeddedSub,
    syncTargetEmbedded,
    isClosedCaption: subIsClosedCaption,
    ffIndex: embeddedSubFfIdx,
    embeddedSubIdx: resolvedEmbeddedSubIdx,
  } = resolveEmbeddedSyncTarget(tracks, detectedSubLangs);
  const currentSubVal = selectedSub ? String(selectedSub.id) : "none";
  const isEmbeddedSelected = Boolean(selectedSub && !selectedSub.external);
  const effectiveExternalSubPath = isEmbeddedSelected
    ? null
    : originalFilePath || loadedFilePath || selectedSub?.["external-filename"] || null;
  const hasExternalFile = Boolean(effectiveExternalSubPath);

  const prevSelectedSubRef = useRef<{ id: number; external?: boolean } | null>(
    selectedSub ? { id: selectedSub.id, external: selectedSub.external } : null,
  );
  useEffect(() => {
    const prev = prevSelectedSubRef.current;
    prevSelectedSubRef.current = selectedSub
      ? { id: selectedSub.id, external: selectedSub.external }
      : null;
    const switchedToEmbedded =
      Boolean(selectedSub && !selectedSub.external) &&
      prev !== null &&
      (prev.id !== selectedSub?.id || prev.external !== selectedSub?.external);
    if (switchedToEmbedded && (originalFilePath || loadedFilePath)) {
      clearLoadedTrack();
    }
  }, [selectedSub, originalFilePath, loadedFilePath, clearLoadedTrack]);

  const embeddedSubIdx = syncTargetEmbedded
    ? subIsClosedCaption
      ? 0
      : resolvedEmbeddedSubIdx
    : null;

  const canAutoSync = loaded && Boolean(videoPath) && (hasExternalFile || syncTargetEmbedded !== null);

  const handleLoadExternalSubtitle = async () => {
    if (!loaded) {
      pushNote("info", isAr ? "افتح فيديو قبل تحميل ملف ترجمة." : "Open a movie before loading a subtitle.");
      return;
    }
    if (!isDesktop()) {
      pushNote(
        "warn",
        isAr
          ? "اختيار الملفات متاح فقط في تطبيق Windows."
          : "File dialog is only available in the Windows desktop app.",
      );
      return;
    }
    let chosen: string | null = null;
    await runWithHiddenMpvSurface(true, async () => {
      const picked = await open({
        multiple: false,
        title: isAr ? "اختيار ملف ترجمة" : "Choose Subtitle File",
        filters: [
          {
            name: isAr ? "ملفات الترجمة" : "Subtitles",
            extensions: ["srt", "ass", "ssa", "vtt", "sub", "idx", "*"],
          },
        ],
      });
      if (typeof picked === "string" && picked) {
        chosen = picked;
      }
    });
    if (!chosen) return;
    try {
      await mpvAddSubtitle(chosen, encodingHint);
      await mpvSetSubDelay(0);
      setDelaySecs(0);
      setLoadedTrack(chosen, chosen);
      applyStyleNow();
      pushNote(
        "success",
        isAr
          ? `تم تحميل الترجمة: ${getFileDisplayName(chosen)}`
          : `Loaded subtitle: ${getFileDisplayName(chosen)}`,
      );
    } catch (err) {
      pushNote(
        "error",
        formatUserError(err, isAr ? "تعذّر تحميل ملف الترجمة." : "Failed loading subtitle file."),
      );
    }
  };

  const handleEncodingChange = async (hint: SubtitleEncodingHint) => {
    const prevHint = encodingHint;
    const oldExternalSubId = selectedSub?.external ? selectedSub.id : null;
    setEncodingHint(hint);
    const targetPath = originalFilePath || loadedFilePath;
    if (loaded && targetPath) {
      try {
        await mpvAddSubtitle(targetPath, hint, getFileDisplayName(targetPath));
        if (oldExternalSubId !== null) {
          await mpvRemoveSubtitle(oldExternalSubId).catch(() => undefined);
        }
        applyStyleNow();
        pushNote("info", isAr ? "أُعيد تحميل ترميز الترجمة." : "Reloaded subtitle encoding.");
      } catch (err) {
        setEncodingHint(prevHint);
        pushNote(
          "error",
          formatUserError(err, isAr ? "تعذّرت إعادة قراءة ترميز الترجمة." : "Failed re-decoding subtitle."),
        );
      }
    }
  };

  const handleAutoSync = async () => {
    if (!videoPath || autoSyncBusy) return;
    const startGen = useSubtitleStore.getState().sessionGen;
    const startVideoPath = videoPath;
    const existingOutcome = useSubtitleStore.getState().autoSyncOutcome;
    const existingPreSync = useSubtitleStore.getState().preSyncTarget;
    const capturedPreSyncTarget =
      existingOutcome && existingPreSync
        ? existingPreSync
        : {
            wasEmbedded: isEmbeddedSelected,
            trackId: selectedSub?.id ?? null,
            originalFilePath: effectiveExternalSubPath,
          };
    setAutoSyncBusy(true);
    setAutoSyncError(null);
    try {
      const useExternalSub = Boolean(!isEmbeddedSelected && effectiveExternalSubPath);
      const result = await subtitleAutoSync({
        videoPath,
        subtitlePath: useExternalSub ? effectiveExternalSubPath : null,
        audioTrackId: selectedAudio?.id ?? null,
        embeddedSubIdx:
          !originalFilePath && !loadedFilePath && embeddedSubIdx !== null && embeddedSubIdx >= 0
            ? embeddedSubIdx
            : isEmbeddedSelected && embeddedSubIdx !== null && embeddedSubIdx >= 0
              ? embeddedSubIdx
              : null,
        embeddedSubFfIdx: !useExternalSub ? embeddedSubFfIdx : null,
        embeddedSubCodec: !useExternalSub ? (syncTargetEmbedded?.codec ?? null) : null,
        encodingHint,
        lowPower: lowPowerMode,
      });
      if (
        useSubtitleStore.getState().sessionGen !== startGen ||
        useAppStore.getState().selectedFilePath !== startVideoPath
      ) {
        return;
      }
      const summary = summarizeAutoSyncOutcome(result);
      if (result.bitmapInPlace || !result.syncedSubtitlePath) {
        await mpvSetSubDelay(result.offsetSecs);
        setDelaySecs(result.offsetSecs);
        setPreSyncTarget(capturedPreSyncTarget);
        setAutoSyncResult(result);
        const appNow = useAppStore.getState();
        const durNow = usePlayerStore.getState().durationSecs;
        savePerFileSubtitlePref(buildMediaFileKey(appNow.selectedFileName, durNow), {
          delaySecs: result.offsetSecs,
        });
        pushNote("success", summary.toastText);
      } else {
        const activeSub = usePlayerStore
          .getState()
          .tracks.find((t) => t.type === "sub" && t.selected);
        const syncedDisplaySource =
          originalFilePath ||
          effectiveExternalSubPath ||
          result.sourceSubtitlePath ||
          "";
        const embeddedTrackLabel = syncTargetEmbedded
          ? formatSubtitleTrackDisplay(syncTargetEmbedded, {
              detectedLang: detectedSubLangs[syncTargetEmbedded.id],
            }).label
          : null;
        const syncedTitle = !useExternalSub
          ? embeddedTrackLabel
            ? isAr
              ? `${embeddedTrackLabel} (مزامنة)`
              : `${embeddedTrackLabel} (Synced)`
            : isAr
              ? "ترجمة متزامنة"
              : "Synced Subtitles"
          : capturedPreSyncTarget.wasEmbedded && selectedSub?.title?.trim()
            ? selectedSub.title.trim()
            : syncedDisplaySource
              ? getFileDisplayName(syncedDisplaySource)
              : null;
        await mpvAddSubtitle(result.syncedSubtitlePath, "utf8", syncedTitle);
        if (activeSub?.external) {
          await mpvRemoveSubtitle(activeSub.id).catch(() => undefined);
        }
        await mpvSetSubDelay(0);
        setDelaySecs(0);
        setLoadedTrack(result.syncedSubtitlePath, result.sourceSubtitlePath);
        setPreSyncTarget(capturedPreSyncTarget);
        setAutoSyncResult(result);
        applyStyleNow();
        const appNow = useAppStore.getState();
        const durNow = usePlayerStore.getState().durationSecs;
        savePerFileSubtitlePref(buildMediaFileKey(appNow.selectedFileName, durNow), {
          delaySecs: 0,
        });
        pushNote("success", summary.toastText);
      }
    } catch (err) {
      if (
        useSubtitleStore.getState().sessionGen !== startGen ||
        useAppStore.getState().selectedFilePath !== startVideoPath
      ) {
        return;
      }
      const msg = formatUserError(
        err,
        isAr ? "تعذّرت مطابقة الترجمة تلقائياً." : "Could not match subtitles automatically.",
      );
      setAutoSyncError(msg);
      pushNote("error", msg);
    }
  };

  const handleUndoAutoSync = async () => {
    if (!autoSyncOutcome || autoSyncBusy) return;
    try {
      if (autoSyncOutcome.bitmapInPlace) {
        await mpvSetSubDelay(0);
        setDelaySecs(0);
        setAutoSyncResult(null);
        setPreSyncTarget(null);
        const appNow = useAppStore.getState();
        const durNow = usePlayerStore.getState().durationSecs;
        clearPerFileSubtitlePref(buildMediaFileKey(appNow.selectedFileName, durNow));
        pushNote("info", isAr ? "تم التراجع عن توقيت Magic Sync." : "Reverted Magic Sync timing.");
        return;
      }
      const activeSub = usePlayerStore
        .getState()
        .tracks.find((t) => t.type === "sub" && t.selected);
      if (preSyncTarget?.wasEmbedded && preSyncTarget.trackId !== null) {
        await mpvSetSubTrack(preSyncTarget.trackId);
        if (activeSub?.external) {
          await mpvRemoveSubtitle(activeSub.id).catch(() => undefined);
        }
        clearLoadedTrack();
        pushNote("info", isAr ? "تم التراجع عن توقيت Magic Sync." : "Reverted Magic Sync timing.");
        return;
      }
      const origPath = preSyncTarget?.originalFilePath || originalFilePath;
      if (origPath) {
        await mpvAddSubtitle(origPath, encodingHint, getFileDisplayName(origPath));
        if (activeSub?.external) {
          await mpvRemoveSubtitle(activeSub.id).catch(() => undefined);
        }
        await mpvSetSubDelay(0);
        setDelaySecs(0);
        setLoadedTrack(origPath, origPath);
        setAutoSyncResult(null);
        setPreSyncTarget(null);
        applyStyleNow();
        const appNow = useAppStore.getState();
        const durNow = usePlayerStore.getState().durationSecs;
        clearPerFileSubtitlePref(buildMediaFileKey(appNow.selectedFileName, durNow));
        pushNote("info", isAr ? "تم التراجع عن توقيت Magic Sync." : "Reverted Magic Sync timing.");
      }
    } catch (err) {
      pushNote(
        "error",
        formatUserError(err, isAr ? "تعذّر التراجع عن توقيت Magic Sync." : "Could not revert Magic Sync timing."),
      );
    }
  };

  const handleCancelAutoSync = async () => {
    try {
      await subtitleCancelAutoSync();
      pushNote("info", isAr ? "تم إلغاء Magic Sync." : "Magic Sync cancelled.");
    } catch (err) {
      pushNote(
        "error",
        formatUserError(err, isAr ? "تعذّر إلغاء Magic Sync." : "Could not cancel Magic Sync."),
      );
    } finally {
      setAutoSyncBusy(false);
    }
  };

  const handleNudge = (delta: number) => {
    const next = nudgeDelay(delta);
    safeMpvCall(mpvSetSubDelay(next), "mpvSetSubDelay");
    const appNow = useAppStore.getState();
    const durNow = usePlayerStore.getState().durationSecs;
    savePerFileSubtitlePref(buildMediaFileKey(appNow.selectedFileName, durNow), {
      delaySecs: next,
      trackLang: selectedSub?.lang ?? null,
      subtitleFile: loadedFilePath,
    });
  };

  const handleRunOnlineSearch = async (
    overrideQuery?: string,
    overrideLang?: string,
  ) => {
    if (!isDesktop()) {
      setSearchError(
        isAr
          ? "البحث عن الترجمة أونلاين يتطلب تطبيق Windows."
          : "Online subtitle search requires the Windows desktop app.",
      );
      return;
    }
    const q = (overrideQuery ?? searchQuery).trim();
    const lang = overrideLang ?? searchLang;
    if (!q && !videoPath) {
      setSearchError(
        isAr
          ? "اكتب اسم الفيلم أو المسلسل للبحث."
          : "Type a movie or show title to search.",
      );
      return;
    }
    const gen = ++searchGenRef.current;
    setSearchBusy(true);
    setSearchError(null);
    try {
      const res = await subtitleSearchOnline({
        query: q || null,
        videoPath: videoPath ?? null,
        languages: lang,
        apiKey: openSubtitlesApiKey || null,
        privateTitles: useAppStore.getState().hashFilenames,
      });
      if (searchGenRef.current !== gen) return;
      setSearchResult(res);
      if (res.items.length === 0) {
        setSearchError(
          isAr
            ? "لم يتم العثور على ترجمات مطابقة. جرّب عنواناً أو لغة أخرى."
            : "No subtitles matched. Try another title or language.",
        );
      }
    } catch (err) {
      if (searchGenRef.current !== gen) return;
      setSearchError(
        formatUserError(
          err,
          isAr ? "تعذّر البحث عن الترجمات أونلاين." : "Could not search online subtitles.",
        ),
      );
    } finally {
      if (searchGenRef.current === gen) {
        setSearchBusy(false);
      }
    }
  };

  const handleToggleOnlineSearch = () => {
    const next = !showOnlineSearch;
    setShowOnlineSearch(next);
    if (next) {
      setShowAdvanced(false);
    }
    if (next && !searchResult && !searchBusy && (searchQuery.trim() || videoPath)) {
      void handleRunOnlineSearch();
    }
  };

  const handleDownloadOnlineCandidate = async (item: OnlineSubtitleCandidate) => {
    if (downloadingId) return;
    if (!loaded) {
      pushNote(
        "info",
        isAr ? "افتح فيلماً أو حلقة قبل تحميل الترجمة." : "Open a movie or episode before loading a subtitle.",
      );
      return;
    }
    const startGen = useSubtitleStore.getState().sessionGen;
    const startVideoPath = videoPath;
    setDownloadingId(item.id);
    setSearchError(null);
    try {
      const dl = await subtitleDownloadOnline({
        downloadUrl: item.downloadUrl,
        fileId: item.fileId,
        fileName: item.fileName,
        language: item.language,
        matchKind: item.matchKind,
        videoPath: videoPath ?? null,
        apiKey: openSubtitlesApiKey || null,
      });
      if (
        useSubtitleStore.getState().sessionGen !== startGen ||
        useAppStore.getState().selectedFilePath !== startVideoPath
      ) {
        return;
      }
      const activeSub = usePlayerStore
        .getState()
        .tracks.find((t) => t.type === "sub" && t.selected);
      if (activeSub?.external) {
        await mpvRemoveSubtitle(activeSub.id).catch(() => undefined);
      }
      await mpvAddSubtitle(dl.subtitlePath, "utf8");
      await mpvSetSubDelay(0);
      setDelaySecs(0);
      setLoadedTrack(dl.subtitlePath, dl.subtitlePath);
      setAutoFetchState(
        "loaded",
        isAr ? `تم تحميل ${dl.languageLabel}` : `Loaded ${dl.languageLabel}`,
      );
      applyStyleNow({ visible: true });
      pushNote(
        "success",
        isAr
          ? `تم تحميل ترجمة ${dl.languageLabel}: ${item.releaseName}`
          : `Loaded ${dl.languageLabel} subtitle: ${item.releaseName}`,
      );
    } catch (err) {
      const msg = formatUserError(err, isAr ? "تعذّر تنزيل الترجمة." : "Failed downloading subtitle.");
      setSearchError(msg);
      pushNote("error", msg);
    } finally {
      setDownloadingId(null);
    }
  };

  const nearestSizeLabel = QUICK_SIZES.reduce((best, cur) =>
    Math.abs(cur.px - fontSize) < Math.abs(best.px - fontSize) ? cur : best,
  ).label;

  const subTracks = tracks.filter((t) => t.type === "sub");
  const subsActive = visible && selectedSub !== null;
  const shareSubCandidate = isEmbeddedSelected
    ? null
    : loadedFilePath || originalFilePath || selectedSub?.["external-filename"] || null;
  const shareSubPath =
    shareSubCandidate && SHAREABLE_SUB_EXT_RE.test(shareSubCandidate)
      ? shareSubCandidate
      : null;

  const handleShareSubtitle = async () => {
    if (!shareSubPath || sharingSub || !syncConnected || !loaded) return;
    const selfLower = resolveEffectiveUsername(syncStatus, username).trim().toLowerCase();
    const hasOtherPeer = participants.some(
      (p) => p.username.trim().toLowerCase() !== selfLower,
    );
    if (!hasOtherPeer) {
      pushNote(
        "info",
        isAr
          ? "انتظر انضمام صديق آخر قبل مشاركة الترجمة."
          : "Wait for another peer to join before sharing subtitles.",
      );
      return;
    }
    setSharingSub(true);
    try {
      const displayName = originalFilePath
        ? getFileDisplayName(originalFilePath)
        : selectedSub?.title?.trim() || getFileDisplayName(shareSubPath);
      const lang =
        normalizeSubtitleLang(selectedSub?.lang) ??
        (selectedSub ? normalizeSubtitleLang(detectedSubLangs[selectedSub.id]) : null);
      const shareEncoding: SubtitleEncodingHint =
        loadedFilePath && loadedFilePath !== originalFilePath ? "utf8" : encodingHint;
      const res = await syncShareSubtitle({
        path: shareSubPath,
        encodingHint: shareEncoding,
        displayName,
        lang,
      });
      pushNote(
        "success",
        isAr
          ? `تمت مشاركة "${res.fileName}" مع الغرفة`
          : `Shared "${res.fileName}" with room`,
      );
    } catch (err) {
      pushNote(
        "error",
        formatUserError(err, isAr ? "تعذّرت مشاركة الترجمة مع الغرفة." : "Failed sharing subtitle with room."),
      );
    } finally {
      setSharingSub(false);
    }
  };
  const autoSyncSummary = useMemo(
    () => (autoSyncOutcome ? summarizeAutoSyncOutcome(autoSyncOutcome) : null),
    [autoSyncOutcome],
  );
  const canUndoAutoSync = Boolean(
    autoSyncOutcome &&
      !autoSyncBusy &&
      (autoSyncOutcome.bitmapInPlace ||
        (preSyncTarget?.wasEmbedded && preSyncTarget.trackId !== null) ||
        preSyncTarget?.originalFilePath ||
        originalFilePath),
  );

  return (
    <div dir={dir} role="region" aria-label={isAr ? "خيارات الترجمة" : "Subtitle options"} className="flex flex-col gap-4">
      {/* Top Quick Actions */}
      <div className="space-y-1">
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={subsActive}
          disabled={!loaded}
          onClick={() => {
            const seriesKey = deriveSeriesKeyForFile(useAppStore.getState().selectedFilePath);
            if (subsActive) {
              setVisible(false);
              applyStyleNow({ visible: false });
              saveSeriesTrackPref(seriesKey, { subLang: "off" });
            } else if (selectedSub !== null) {
              setVisible(true);
              applyStyleNow({ visible: true });
              if (!selectedSub.external) {
                const subLang =
                  normalizeSubtitleLang(selectedSub.lang) ??
                  normalizeSubtitleLang(detectedSubLangs[selectedSub.id]);
                if (subLang) {
                  saveSeriesTrackPref(seriesKey, { subLang });
                }
              }
            } else if (subTracks.length > 0) {
              const firstSub = subTracks[0];
              if (!firstSub.external) {
                const subLang =
                  normalizeSubtitleLang(firstSub.lang) ??
                  normalizeSubtitleLang(detectedSubLangs[firstSub.id]);
                if (subLang) {
                  saveSeriesTrackPref(seriesKey, { subLang });
                }
              }
              safeMpvCall(
                selectSubTrack(firstSub.id, tracks, {
                  mpvSetSubTrack,
                  mpvSetSubDelay,
                  setDelaySecs,
                  setSubtitleVisible: setVisible,
                  clearExternalTrackState: clearLoadedTrack,
                }).then(() => applyStyleNow()),
                "selectSubTrack",
              );
            } else {
              setShowOnlineSearch(true);
              if (!searchResult && !searchBusy && (searchQuery.trim() || videoPath)) {
                void handleRunOnlineSearch();
              }
            }
          }}
          className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-1.5 text-start text-xs text-primary/95 hover:text-white cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
        >
          <span className="flex items-center gap-3 min-w-0">
            <span className="w-4 h-4 flex items-center justify-center shrink-0 text-secondary">
              {subsActive ? (
                <PlayerCaptionsIcon size={14} />
              ) : (
                <MenuSubtitlesOffIcon size={14} className="opacity-75" />
              )}
            </span>
            <span className="truncate">{isAr ? "إظهار الترجمة" : "Show Subtitles"}</span>
          </span>
          <GlassSwitchTrack checked={subsActive} size="sm" />
        </button>

        <button
          type="button"
          role="menuitem"
          aria-expanded={showOnlineSearch}
          onClick={handleToggleOnlineSearch}
          className={`ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-1.5 text-start text-xs cursor-pointer ${
            showOnlineSearch ? "text-white font-medium" : "text-accent-soft hover:text-white"
          }`}
          data-active={showOnlineSearch}
        >
          <span className="flex items-center gap-3 min-w-0">
            <span className="w-4 h-4 flex items-center justify-center shrink-0">
              <MenuSearchIcon size={14} />
            </span>
            <span className="truncate">
              {autoFetchStatus === "searching"
                ? (isAr ? "جارٍ البحث أونلاين…" : "Searching Online…")
                : (isAr ? "البحث عن ترجمة أونلاين" : "Search Subtitles Online")}
            </span>
          </span>
          <AppChevronIcon
            direction={isAr ? "left" : "right"}
            size={14}
            className={`text-white/60 shrink-0 transition-transform duration-200 ${
              showOnlineSearch ? (isAr ? "-rotate-90" : "rotate-90") : ""
            }`}
          />
        </button>

        <AnimatedCollapse open={showOnlineSearch} innerClassName="pt-2 space-y-2">
          <div>
            <SelectMenu
              ariaLabel={isAr ? "لغة البحث عن الترجمة" : "Subtitle Search Language"}
              placement="bottom"
              triggerIcon={<MenuEncodingIcon size={13} />}
              value={searchLang}
              options={SUBTITLE_SEARCH_LANGUAGES.map((opt) => ({
                value: opt.value,
                label: isAr ? opt.labelAr : opt.label,
              }))}
              onChange={(val) => {
                setSearchLang(val);
                if (val !== "all") {
                  setPreferredSubtitleLangs(val);
                }
                if (searchQuery.trim() || videoPath) {
                  void handleRunOnlineSearch(searchQuery, val);
                }
              }}
            />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRunOnlineSearch();
            }}
            className="flex items-center gap-2"
          >
            <input
              id="subtitle-online-search"
              name="subtitleOnlineSearch"
              type="text"
              dir="auto"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={isAr ? "اسم فيلم أو مسلسل (مثال: Inception)" : "Movie or show (e.g. Inception)"}
              aria-label={isAr ? "عبارة البحث عن الترجمة" : "Search subtitles query"}
              className="ep-glass-input flex-1 min-w-0 h-9 px-3 rounded-xl text-xs text-primary placeholder:text-white/40 focus:outline-none"
            />
            <button
              type="submit"
              disabled={searchBusy}
              className="ep-glass-pill ep-press h-9 px-3.5 rounded-xl text-xs font-medium text-white shrink-0 cursor-pointer disabled:opacity-45"
            >
              {searchBusy ? "…" : isAr ? "بحث" : "Search"}
            </button>
          </form>

          {searchBusy && (
            <div className="px-3 py-1.5 text-[11px] text-secondary">
              {isAr
                ? "جارٍ البحث في OpenSubtitles ومطابقة بصمة الملف…"
                : "Searching OpenSubtitles & matching file hash…"}
            </div>
          )}

          {!searchBusy && searchResult?.resolvedTitle && (
            <div className="px-3 flex items-center justify-between gap-2 text-[10.5px] text-white/60">
              <span dir="auto" className="truncate rtl:text-right">
                {searchResult.resolvedTitle}
                {searchResult.resolvedYear ? ` (${searchResult.resolvedYear})` : ""}
                {searchResult.parsedSeason && searchResult.parsedEpisode
                  ? ` · S${String(searchResult.parsedSeason).padStart(2, "0")}E${String(
                      searchResult.parsedEpisode,
                    ).padStart(2, "0")}`
                  : ""}
              </span>
              {searchResult.items.some((i) => i.matchKind === "hash") && (
                <span className="text-ok font-medium shrink-0">
                  {isAr ? "تطابق تام" : "Exact hash"}
                </span>
              )}
            </div>
          )}

          {searchError && (
            <div className="px-3 text-[11px] text-warn leading-relaxed">{searchError}</div>
          )}

          {searchResult && searchResult.items.length > 0 && (
            <div className="ep-menu-scroll max-h-48 overflow-y-auto overflow-x-hidden overscroll-y-contain pe-1 space-y-1.5">
              {searchResult.items.slice(0, 40).map((item) => {
                const isDownloading = downloadingId === item.id;
                const isExact = item.matchKind === "hash";
                const isRelease = item.matchKind === "release";
                return (
                  <GlassHoverTip
                    key={item.id}
                    className="block w-full"
                    label={
                      !loaded
                        ? isAr
                          ? "افتح فيديو لتحميل الترجمة"
                          : "Open a video to load subtitles"
                        : item.releaseName
                    }
                  >
                    <button
                      type="button"
                      disabled={Boolean(downloadingId) || !loaded}
                      onClick={() => void handleDownloadOnlineCandidate(item)}
                      className="ep-menu-row ep-press w-full flex items-center justify-between gap-2.5 px-2.5 py-2 text-start cursor-pointer disabled:opacity-45 disabled:pointer-events-none"
                    >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div dir="auto" className="text-[11.5px] font-medium text-primary/95 truncate rtl:text-right">
                        {item.releaseName}
                      </div>
                      <div className="flex items-center gap-2 text-[10px] text-white/50">
                        <span className="uppercase font-semibold text-white/75">
                          {item.languageLabel}
                        </span>
                        {isExact && (
                          <span className="text-ok font-medium">
                            {isAr ? "تطابق تام" : "Exact Match"}
                          </span>
                        )}
                        {!isExact && isRelease && (
                          <span className="text-accent-soft font-medium">
                            {isAr ? "تطابق الإصدار" : "Release Match"}
                          </span>
                        )}
                        {item.fps && <span className="num">{item.fps.toFixed(2)} fps</span>}
                        {item.hearingImpaired && <span>{isAr ? "ترجمة وصفية" : "HI"}</span>}
                      </div>
                    </div>
                    <span className="w-5 h-5 flex items-center justify-center shrink-0 text-accent-soft">
                      {isDownloading ? (
                        <span className="text-[10px] font-semibold">…</span>
                      ) : (
                        <MenuDownloadIcon size={13} />
                      )}
                    </span>
                  </button>
                  </GlassHoverTip>
                );
              })}
            </div>
          )}
        </AnimatedCollapse>

        <button
          type="button"
          role="menuitem"
          disabled={!loaded}
          onClick={() => void handleLoadExternalSubtitle()}
          className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-1.5 text-start text-xs text-primary/95 hover:text-white cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
        >
          <span className="flex items-center gap-3 min-w-0">
            <span className="w-4 h-4 flex items-center justify-center shrink-0 text-secondary">
              <MenuAddFileIcon size={14} />
            </span>
            <span className="truncate">{isAr ? "إضافة ملف ترجمة…" : "Add Subtitle File…"}</span>
          </span>
        </button>

        {syncConnected && loaded && shareSubPath && (
          <button
            type="button"
            role="menuitem"
            disabled={sharingSub}
            onClick={() => void handleShareSubtitle()}
            className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-1.5 text-start text-xs text-accent-soft hover:text-white cursor-pointer disabled:opacity-45 disabled:pointer-events-none"
          >
            <span className="flex items-center gap-3 min-w-0">
              <span className="w-4 h-4 flex items-center justify-center shrink-0">
                <PlayerSendIcon size={14} className="rtl:-scale-x-100" />
              </span>
              <span className="truncate">
                {sharingSub
                  ? isAr
                    ? "جارٍ مشاركة الترجمة…"
                    : "Sharing Subtitle…"
                  : isAr
                    ? "مشاركة الترجمة مع الغرفة"
                    : "Share Subtitle with Room"}
              </span>
            </span>
          </button>
        )}
      </div>

      {/* Subtitle Track List */}
      <div className="space-y-1.5">
        <div className="px-3 flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
          <span>{isAr ? "مسار الترجمة" : "Subtitle Track"}</span>
          {loaded && subOptions.length > 0 && (
            <span className="num text-white/40">{subOptions.length}</span>
          )}
        </div>

        {!loaded ? (
          <div className="px-3 py-1.5 text-xs text-muted">
            {isAr ? "افتح فيديو لاختيار الترجمة" : "Open a video to select subtitles"}
          </div>
        ) : subOptions.length === 0 ? (
          <div className="px-3 py-1.5 text-xs text-muted">
            {autoFetchStatus === "searching"
              ? autoFetchMessage ??
                (isAr
                  ? "جارٍ البحث عن ترجمة أونلاين تلقائياً…"
                  : "Searching online subtitles automatically…")
              : isAr
                ? "لا توجد مسارات بعد — ابحث أونلاين أو أضف ملفاً"
                : "No tracks yet — search online or add a file"}
          </div>
        ) : (
          <div className="ep-menu-scroll max-h-44 overflow-y-auto overflow-x-hidden overscroll-y-contain pe-1 space-y-1">
            {subOptions.map((opt) => {
              const active = opt.value === currentSubVal;
              const t = opt.track!;
              const externalDisplaySource = t.external
                ? t["external-filename"] || originalFilePath || loadedFilePath
                : null;
              const { label: primaryLabel, metaTags } = formatSubtitleTrackDisplay(t, {
                detectedLang: detectedSubLangs[t.id],
                externalFileName: externalDisplaySource
                  ? getFileDisplayName(externalDisplaySource)
                  : null,
              });
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  data-active={active}
                  onClick={() => {
                    if (secondarySubId === t.id) {
                      setSecondarySubId(null);
                      safeMpvCall(mpvSetSecondarySubTrack(null), "mpvSetSecondarySubTrack");
                    }
                    if (!t.external) {
                      const subLang =
                        normalizeSubtitleLang(t.lang) ??
                        normalizeSubtitleLang(detectedSubLangs[t.id]);
                      if (subLang) {
                        const seriesKey = deriveSeriesKeyForFile(
                          useAppStore.getState().selectedFilePath,
                        );
                        saveSeriesTrackPref(seriesKey, { subLang });
                      }
                    }
                    void safeMpvCall(
                      selectSubTrack(t.id, tracks, {
                        mpvSetSubTrack,
                        mpvSetSubDelay,
                        setDelaySecs,
                        setSubtitleVisible: setVisible,
                        clearExternalTrackState: clearLoadedTrack,
                      }).then(() => applyStyleNow({ visible: true })),
                      "selectSubTrack",
                    );
                  }}
                  className={`ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-1.5 text-start text-xs cursor-pointer ${
                    active ? "text-white font-medium" : "text-primary/90 hover:text-white"
                  }`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <span className="w-4 h-4 flex items-center justify-center shrink-0">
                      {active ? (
                        <AppCheckIcon size={14} className="text-ok" />
                      ) : (
                        <span className="h-1.5 w-1.5 rounded-full bg-white/25" aria-hidden="true" />
                      )}
                    </span>
                    <span className="truncate">{primaryLabel}</span>
                  </span>
                  {metaTags.length > 0 && (
                    <span className="text-[10px] num font-medium text-white/55 shrink-0">
                      {metaTags.join(" · ")}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {loaded && subOptions.length > 1 && (
          <SelectMenu
            variant="row"
            label={isAr ? "ثانوية (أعلى)" : "Secondary (top)"}
            ariaLabel={isAr ? "مسار الترجمة الثانوي" : "Secondary subtitle track"}
            placement="top"
            value={secondarySubId !== null ? String(secondarySubId) : ""}
            options={[
              { value: "", label: isAr ? "إيقاف" : "Off" },
              ...subOptions
                .filter((o) => o.value !== currentSubVal && o.track)
                .map((opt) => {
                  const t = opt.track!;
                  const { label } = formatSubtitleTrackDisplay(t, {
                    detectedLang: detectedSubLangs[t.id],
                  });
                  return { value: String(t.id), label };
                }),
            ]}
            onChange={(rawVal) => {
              const val = rawVal ? Number(rawVal) : null;
              setSecondarySubId(val);
              safeMpvCall(mpvSetSecondarySubTrack(val, 10), "mpvSetSecondarySubTrack");
              if (val === null) {
                safeMpvCall(mpvSetSecondarySubDelay(0), "mpvSetSecondarySubDelay");
              }
              const appNow = useAppStore.getState();
              const durNow = usePlayerStore.getState().durationSecs;
              const chosen = val !== null ? subOptions.find((o) => o.track?.id === val) : null;
              savePerFileSubtitlePref(buildMediaFileKey(appNow.selectedFileName, durNow), {
                secondaryTrackLang: chosen?.track?.lang ?? null,
              });
              const secLang = chosen?.track
                ? normalizeSubtitleLang(chosen.track.lang) ??
                  normalizeSubtitleLang(detectedSubLangs[chosen.track.id])
                : null;
              saveSeriesTrackPref(deriveSeriesKeyForFile(appNow.selectedFilePath), {
                secondarySubLang: secLang ?? null,
              });
            }}
          />
        )}

        {sharedSubtitles.length > 0 && (
          <div className="pt-1 space-y-1.5">
            <div className="px-3 flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
              <span>{isAr ? "مُشارك في الغرفة" : "Shared in Room"}</span>
              <span className="num text-white/40">{sharedSubtitles.length}</span>
            </div>
            <div
              className={`ep-menu-scroll ${
                subOptions.length === 0 ? "max-h-60" : "max-h-48"
              } overflow-y-auto overflow-x-hidden overscroll-y-contain pe-1 space-y-1.5`}
            >
              {sharedSubtitles.map((item) => {
                const isBusy = applyingSharedId === item.id;
                const langCode = item.lang?.trim().toUpperCase();
                const fromLabel = isAr
                  ? `من ${maskPeerDisplayName(item.sender, hideParticipants, true)}`
                  : `from ${maskPeerDisplayName(item.sender, hideParticipants, false)}`;
                return (
                  <div
                    key={item.id}
                    className="rounded-xl px-2.5 py-2 transition-colors hover:bg-white/[0.055] flex items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div dir="auto" className="text-[11.5px] font-medium text-primary/95 truncate rtl:text-right">
                        {item.fileName}
                      </div>
                      <div className="text-[10px] text-white/50 truncate">
                        {langCode ? `${langCode} · ${fromLabel}` : fromLabel}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!loaded || isBusy}
                      onClick={() => {
                        setApplyingSharedId(item.id);
                        void applySharedRoomSubtitle(item.id).finally(() => {
                          setApplyingSharedId((cur) => (cur === item.id ? null : cur));
                        });
                      }}
                      className={`ep-glass-pill ep-press h-7 px-2.5 rounded-lg text-[11px] font-medium shrink-0 cursor-pointer disabled:opacity-40 disabled:pointer-events-none ${
                        item.applied ? "text-ok" : "text-accent-soft hover:text-white"
                      }`}
                    >
                      {isBusy ? "…" : item.applied ? (isAr ? "مُطبّق" : "Applied") : isAr ? "تطبيق" : "Apply"}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {subIsBitmap && fallbackEmbeddedSub && (
          <div className="px-3 pt-1 text-[10.5px] space-y-1">
            <GlassHoverTip
              label={
                isAr
                  ? `مسار صوري (${selectedSub?.codec ?? "bitmap"})`
                  : `Image-based track (${selectedSub?.codec ?? "bitmap"})`
              }
              detail={
                isAr
                  ? `تتم المزامنة عبر ${
                      formatSubtitleTrackDisplay(fallbackEmbeddedSub, {
                        detectedLang: detectedSubLangs[fallbackEmbeddedSub.id],
                      }).label
                    }`
                  : `Magic Sync aligns via ${
                      formatSubtitleTrackDisplay(fallbackEmbeddedSub, {
                        detectedLang: detectedSubLangs[fallbackEmbeddedSub.id],
                      }).label
                    }`
              }
              accent="warn"
            >
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-warn/12 text-warn font-medium cursor-default">
                <AppAlertIcon variant="info" size={11} />
                <span>{isAr ? "ترجمة صورية" : "Image sub"}</span>
              </span>
            </GlassHoverTip>
          </div>
        )}
      </div>

      {/* Timing & Magic Sync */}
      <div dir={dir} className="space-y-1.5">
        <div className="px-3 flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
          <span>{t("sub.timingAndSync")}</span>
          <span
            className={`normal-case tracking-normal font-medium num ${
              Math.abs(delaySecs) >= 0.005 || (autoSyncSummary && !autoSyncSummary.alreadyInSync)
                ? "text-accent-soft"
                : autoSyncSummary?.alreadyInSync
                  ? "text-ok"
                  : "text-white/55"
            }`}
          >
            {Math.abs(delaySecs) >= 0.005
              ? <LtrToken>{formatDelayLabel(delaySecs)}</LtrToken>
              : autoSyncSummary
                ? autoSyncSummary.alreadyInSync
                  ? t("sub.inSync")
                  : t("sub.magicSynced")
                : t("sub.inSync")}
          </span>
        </div>

        <div className="space-y-1.5">
          {autoSyncBusy ? (
            <div className="rounded-xl bg-white/[0.04] border border-white/10 px-3 py-1.5 flex items-center justify-between gap-2.5">
              <span className="flex items-center gap-2.5 min-w-0">
                <span className="w-4 h-4 flex items-center justify-center shrink-0 animate-pulse">
                  <AppSparkleIcon size={14} active />
                </span>
                <span className="text-xs font-medium text-accent-soft truncate">
                  {formatAutoSyncStage(autoSyncStage)}
                </span>
              </span>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleCancelAutoSync()}
                className="ep-press inline-flex items-center gap-1 px-2 py-1 rounded-full bg-bad/15 text-bad hover:bg-bad/25 text-[11px] font-medium shrink-0 cursor-pointer"
              >
                <AppStopIcon size={10} />
                <span>{isAr ? "إلغاء" : "Cancel"}</span>
              </button>
            </div>
          ) : (
            <GlassHoverTip
              className="block w-full"
              label={
                !canAutoSync
                  ? isAr
                    ? "اختر مسار ترجمة بالأعلى أو أضف ملف ترجمة أولاً"
                    : "Select a subtitle track above or add a subtitle file first"
                  : isAr
                    ? "مزامنة الترجمة تلقائياً مع الحوار"
                    : "Automatically align subtitles to speech"
              }
            >
              <button
                type="button"
                role="menuitem"
                disabled={!canAutoSync}
                onClick={() => void handleAutoSync()}
                className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-1.5 text-start text-xs font-medium text-accent-soft hover:text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <span className="flex items-center gap-3 min-w-0">
                  <span className="w-4 h-4 flex items-center justify-center shrink-0">
                    <AppSparkleIcon size={14} active={Boolean(autoSyncOutcome)} />
                  </span>
                  <span className="truncate">
                    {autoSyncOutcome
                      ? (isAr ? "إعادة Magic Sync" : "Re-run Magic Sync")
                      : "Magic Sync"}
                  </span>
                </span>
                <span className="text-[10px] font-normal text-muted shrink-0">
                  {autoSyncOutcome
                    ? (isAr ? "تمت المزامنة" : "Auto-aligned")
                    : (isAr ? "مزامنة تلقائية" : "Auto-align")}
                </span>
              </button>
            </GlassHoverTip>
          )}

          <AnimatedCollapse open={Boolean(roomCode && syncConnected && loaded && Math.abs(delaySecs) >= 0.05)}>
            <div className="px-1 pt-0.5">
              <button
                type="button"
                role="menuitem"
                onClick={() => void pushSubtitleDelayToRoom(delaySecs, Boolean(autoSyncOutcome))}
                className="ep-glass-pill ep-press w-full h-7 px-3 rounded-full inline-flex items-center justify-between gap-2 text-[11px] font-medium text-accent-soft hover:text-white cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <AppSparkleIcon size={12} active />
                  <span>{t("sub.syncTimingToRoom")}</span>
                </span>
                <LtrToken className="text-[10.5px] opacity-80 shrink-0">
                  {formatSubDelayTag(delaySecs)}
                </LtrToken>
              </button>
            </div>
          </AnimatedCollapse>

          {autoSyncError && !autoSyncBusy && (
            <div
              role="alert"
              className="rounded-xl bg-bad/10 border border-bad/25 px-3 py-2 text-[11px] text-bad leading-snug"
            >
              {autoSyncError}
            </div>
          )}

          {autoSyncSummary && !autoSyncBusy && (
            <GlassHoverTip
              className="block w-full"
              label={[
                ...autoSyncSummary.fixes.map((f) => f.label),
                ...autoSyncSummary.segmentDetails,
                `${autoSyncSummary.confidenceLabel} · ${autoSyncSummary.elapsedLabel}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              <div
                data-testid="autosync-summary-card"
                className="rounded-xl bg-white/[0.04] border border-white/10 px-2.5 py-2 flex items-center justify-between gap-2"
              >
                <span className="flex items-center gap-1.5 min-w-0 text-[11.5px] font-medium text-primary">
                  <AppCheckIcon size={13} className="text-ok shrink-0" />
                  <span className="truncate">{autoSyncSummary.headline}</span>
                </span>
                {canUndoAutoSync && (
                  <button
                    type="button"
                    onClick={() => void handleUndoAutoSync()}
                    className="ep-press px-2 py-0.5 rounded-full bg-white/8 hover:bg-white/14 text-[10.5px] font-medium text-secondary hover:text-white shrink-0 cursor-pointer"
                  >
                    {isAr ? "تراجع" : "Undo"}
                  </button>
                )}
              </div>
            </GlassHoverTip>
          )}

          <div dir="ltr" className="grid grid-cols-5 gap-1.5 text-[11px]">
            <button
              type="button"
              disabled={!loaded}
              onClick={() => handleNudge(-0.5)}
              className="ep-glass-pill ep-press h-8 rounded-full num text-secondary hover:text-white disabled:opacity-35 cursor-pointer"
            >
              -0.5s
            </button>
            <button
              type="button"
              disabled={!loaded}
              onClick={() => handleNudge(-0.1)}
              className="ep-glass-pill ep-press h-8 rounded-full num text-secondary hover:text-white disabled:opacity-35 cursor-pointer"
            >
              -0.1s
            </button>
            <button
              type="button"
              disabled={!loaded || delaySecs === 0}
              onClick={() => {
                setDelaySecs(0);
                safeMpvCall(mpvSetSubDelay(0), "mpvSetSubDelay");
                const appNow = useAppStore.getState();
                const durNow = usePlayerStore.getState().durationSecs;
                savePerFileSubtitlePref(buildMediaFileKey(appNow.selectedFileName, durNow), {
                  delaySecs: 0,
                });
              }}
              className="ep-glass-pill ep-press h-8 rounded-full text-muted hover:text-white disabled:opacity-30 cursor-pointer"
            >
              {isAr ? "تصفير" : "Reset"}
            </button>
            <button
              type="button"
              disabled={!loaded}
              onClick={() => handleNudge(0.1)}
              className="ep-glass-pill ep-press h-8 rounded-full num text-secondary hover:text-white disabled:opacity-35 cursor-pointer"
            >
              +0.1s
            </button>
            <button
              type="button"
              disabled={!loaded}
              onClick={() => handleNudge(0.5)}
              className="ep-glass-pill ep-press h-8 rounded-full num text-secondary hover:text-white disabled:opacity-35 cursor-pointer"
            >
              +0.5s
            </button>
          </div>
          <div dir="ltr" className="grid grid-cols-4 gap-1.5 text-[11px]">
            <button
              type="button"
              disabled={!loaded}
              onClick={() => handleNudge(-5)}
              className="ep-glass-pill ep-press h-7 rounded-full num text-secondary hover:text-white disabled:opacity-35 cursor-pointer"
            >
              -5s
            </button>
            <button
              type="button"
              disabled={!loaded}
              onClick={() => handleNudge(-1)}
              className="ep-glass-pill ep-press h-7 rounded-full num text-secondary hover:text-white disabled:opacity-35 cursor-pointer"
            >
              -1s
            </button>
            <button
              type="button"
              disabled={!loaded}
              onClick={() => handleNudge(1)}
              className="ep-glass-pill ep-press h-7 rounded-full num text-secondary hover:text-white disabled:opacity-35 cursor-pointer"
            >
              +1s
            </button>
            <button
              type="button"
              disabled={!loaded}
              onClick={() => handleNudge(5)}
              className="ep-glass-pill ep-press h-7 rounded-full num text-secondary hover:text-white disabled:opacity-35 cursor-pointer"
            >
              +5s
            </button>
          </div>
        </div>
      </div>

      {/* Quick Size & Colors */}
      <div className="space-y-2.5">
        <div className="px-3 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
          {isAr ? "المظهر" : "Appearance"}
        </div>
        <div className="px-3 flex items-center gap-2.5">
          {SUBTITLE_COLORS.map((c) => {
            const active = color.toUpperCase() === c.hex.toUpperCase();
            const colorLabel = isAr ? c.labelAr : c.label;
            return (
              <GlassHoverTip key={c.hex} label={colorLabel}>
                <button
                  type="button"
                  aria-label={isAr ? `لون ${colorLabel}` : `Color ${colorLabel}`}
                  onClick={() => {
                    setColor(c.hex);
                    applyStyleNow();
                  }}
                  className={`ep-press h-4.5 w-4.5 rounded-full border border-white/25 cursor-pointer ${
                    active
                      ? "ring-2 ring-accent-soft shadow-[0_0_8px_rgba(167,139,250,0.45)] scale-110"
                      : "opacity-80 hover:opacity-100"
                  }`}
                  style={{ backgroundColor: c.hex }}
                />
              </GlassHoverTip>
            );
          })}
        </div>

        <SegmentedTabs
          ariaLabel={isAr ? "حجم الترجمة" : "Subtitle size"}
          size="sm"
          fullWidth
          value={nearestSizeLabel}
          items={QUICK_SIZES.map((preset) => {
            const labelAr: Record<string, string> = {
              Small: "صغير",
              Medium: "متوسط",
              Large: "كبير",
            };
            return {
              value: preset.label,
              label: isAr ? (labelAr[preset.label] ?? preset.label) : preset.label,
            };
          })}
          onChange={(label) => {
            const found = QUICK_SIZES.find((p) => p.label === label);
            if (found) {
              setFontSize(found.px);
              applyStyleNow();
            }
          }}
        />
      </div>

      {/* Encoding & Advanced Options */}
      <div className="space-y-1">
        {hasExternalFile && (
          <SelectMenu
            variant="row"
            label={isAr ? "ترميز النص" : "Text Encoding"}
            ariaLabel={isAr ? "ترميز الترجمة" : "Subtitle Encoding"}
            placement="top"
            triggerIcon={<MenuEncodingIcon size={14} />}
            value={encodingHint}
            options={SUBTITLE_ENCODING_OPTIONS.map((opt) => ({
              value: opt.value,
              label: isAr ? opt.labelAr : opt.label,
            }))}
            onChange={(val) => void handleEncodingChange(val)}
          />
        )}

        <button
          type="button"
          role="menuitem"
          aria-expanded={showAdvanced}
          onClick={() =>
            setShowAdvanced((open) => {
              const next = !open;
              if (next) setShowOnlineSearch(false);
              return next;
            })
          }
          className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-1.5 text-start text-xs text-secondary hover:text-white cursor-pointer"
        >
          <span className="flex items-center gap-3 min-w-0">
            <span className="w-4 h-4 flex items-center justify-center shrink-0">
              <AppSlidersIcon size={14} />
            </span>
            <span className="truncate">{isAr ? "خيارات متقدمة" : "Advanced Options"}</span>
          </span>
          <AppChevronIcon
            direction={isAr ? "left" : "right"}
            size={14}
            className={`text-white/60 shrink-0 transition-transform duration-200 ${
              showAdvanced ? (isAr ? "-rotate-90" : "rotate-90") : ""
            }`}
          />
        </button>

        <AnimatedCollapse open={showAdvanced} innerClassName="pt-1.5 space-y-2.5">
          <SelectMenu
            variant="row"
            label={isAr ? "نوع الخط" : "Font Family"}
            ariaLabel={isAr ? "خط الترجمة" : "Subtitle Font Family"}
            placement="top"
            triggerIcon={<MenuFontIcon size={14} />}
            value={font}
            options={SUBTITLE_FONTS.map((f) => ({ value: f, label: f }))}
            onChange={(val) => {
              setFont(val);
              applyStyleNow();
            }}
          />

          <div className="space-y-1.5">
            <button
              type="button"
              role="switch"
              aria-checked={bold}
              onClick={() => {
                const next = !bold;
                setBold(next);
                applyStyleNow({ bold: next });
              }}
              className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-2 text-start text-xs text-secondary hover:text-white cursor-pointer"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-4 h-4 flex items-center justify-center shrink-0">
                  <MenuBoldIcon size={14} />
                </span>
                <span className="truncate">{isAr ? "خط عريض" : "Bold font"}</span>
              </span>
              <GlassSwitchTrack checked={bold} size="sm" />
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={overrideAssStyle}
              onClick={() => {
                const next = !overrideAssStyle;
                setOverrideAssStyle(next);
                applyStyleNow({ overrideAss: next });
              }}
              className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-2 text-start text-xs text-secondary hover:text-white cursor-pointer"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-4 h-4 flex items-center justify-center shrink-0">
                  <MenuOverrideFansubIcon size={14} />
                </span>
                <span className="truncate">
                  {isAr ? "تجاهل تنسيق الترجمة الأصلي" : "Override styled fansubs"}
                </span>
              </span>
              <GlassSwitchTrack checked={overrideAssStyle} size="sm" />
            </button>
          </div>

          <div className="space-y-2.5 pt-0.5">
            <div className="px-3">
              <div className="flex justify-between text-[11px] text-secondary">
                <span>{isAr ? "الحجم الدقيق" : "Exact Size"}</span>
                <span className="num">{fontSize}px</span>
              </div>
              <Scrubber
                ariaLabel={isAr ? "حجم خط الترجمة" : "Subtitle Font Size"}
                value={fontSize}
                min={20}
                max={80}
                step={2}
                alwaysShowThumb
                onChange={(val) => {
                  setFontSize(val);
                  throttledApplyStyle.call();
                }}
                onCommit={() => throttledApplyStyle.flush()}
              />
            </div>

            <div className="px-3">
              <div className="flex justify-between text-[11px] text-secondary">
                <span>{isAr ? "الموضع العمودي" : "Vertical Position"}</span>
                <span className="num">{pos}%</span>
              </div>
              <Scrubber
                ariaLabel={isAr ? "موضع الترجمة" : "Subtitle Position"}
                value={pos}
                min={20}
                max={100}
                step={1}
                alwaysShowThumb
                onChange={(val) => {
                  setPos(val);
                  throttledApplyStyle.call();
                }}
                onCommit={() => throttledApplyStyle.flush()}
              />
            </div>

            <div className="px-3">
              <div className="flex justify-between text-[11px] text-secondary">
                <span>{isAr ? "سُمك الإطار" : "Outline Weight"}</span>
                <span className="num">{borderSize.toFixed(1)}</span>
              </div>
              <Scrubber
                ariaLabel={isAr ? "سُمك إطار الترجمة" : "Subtitle Border Size"}
                value={borderSize}
                min={0}
                max={6}
                step={0.5}
                alwaysShowThumb
                onChange={(val) => {
                  setBorderSize(val);
                  throttledApplyStyle.call();
                }}
                onCommit={() => throttledApplyStyle.flush()}
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              throttledApplyStyle.cancel();
              setFont("Noto Sans Arabic");
              setBold(false);
              setFontSize(44);
              setColor("#FFFFFF");
              setBorderSize(2.5);
              setPos(95);
              setOverrideAssStyle(false);
              applyStyleNow({ bold: false, overrideAss: false });
            }}
            className="ep-menu-row ep-press w-full flex items-center justify-center gap-2 px-3 py-2 text-xs text-muted hover:text-white cursor-pointer"
          >
            <AppResetIcon size={13} />
            <span>{isAr ? "استعادة التنسيق الافتراضي" : "Reset Style Defaults"}</span>
          </button>
        </AnimatedCollapse>
      </div>
    </div>
  );
});
