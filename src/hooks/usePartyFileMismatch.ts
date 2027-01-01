import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLocale } from "../lib/localeSafe";
import { isDesktop } from "../lib/bridge";
import {
  analyzePartyFileMismatch,
  type PartyFileMismatch,
} from "../lib/fileMismatch";
import {
  findLocalMediaMatches,
  type LocalMatchCandidate,
} from "../lib/localLibrary";
import { extractParentFolderPath } from "../lib/seriesProgress";
import { isIdentityTransform } from "../lib/sourceAlignment";
import { resolveEffectiveUsername } from "../lib/syncController";
import { applyTimelineTransform } from "../lib/timelineActions";
import { useAppStore } from "../store/useAppStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import { useRecentRoomsStore } from "../store/useRecentRoomsStore";
import { useSeriesProgressStore } from "../store/useSeriesProgressStore";
import { useStreamStore } from "../store/useStreamStore";
import { useSyncStore } from "../store/useSyncStore";

const localMatchCache = new Map<string, LocalMatchCandidate[]>();
const localMatchInFlight = new Map<string, Promise<LocalMatchCandidate[]>>();
const lastForceRefreshAt = new Map<string, number>();
const localMatchSubscribers = new Set<() => void>();
const FORCE_REFRESH_COALESCE_MS = 1500;
const MISSING_MEDIA_RESCAN_INTERVAL_MS = 8000;

function notifyLocalMatchSubscribers(): void {
  for (const cb of localMatchSubscribers) {
    cb();
  }
}

export function clearLocalMatchCache(): void {
  localMatchCache.clear();
  lastForceRefreshAt.clear();
  notifyLocalMatchSubscribers();
}

async function fetchDeduplicatedLocalMatches(
  cacheKey: string,
  peerFileName: string,
  peerDurationSecs: number | null,
  savedSeriesFolders: string[],
  recentFolders: string[],
  customLibraryFolders: string[],
  forceRefresh: boolean,
): Promise<LocalMatchCandidate[]> {
  if (!forceRefresh && localMatchCache.has(cacheKey)) {
    return localMatchCache.get(cacheKey)!;
  }
  const existing = localMatchInFlight.get(cacheKey);
  if (existing) {
    const lastForced = lastForceRefreshAt.get(cacheKey) ?? 0;
    if (!forceRefresh || Date.now() - lastForced < FORCE_REFRESH_COALESCE_MS) {
      return existing;
    }
  }
  if (forceRefresh) {
    lastForceRefreshAt.set(cacheKey, Date.now());
  }
  const promise = findLocalMediaMatches({
    peerFileName,
    peerDurationSecs,
    savedSeriesFolders,
    recentFolders,
    customLibraryFolders,
    forceRefresh,
  })
    .then((res) => {
      // Never cache empty results permanently: a peer's movie may be downloaded mid-session.
      if (res.length > 0) {
        if (localMatchCache.size > 40) {
          localMatchCache.clear();
        }
        localMatchCache.set(cacheKey, res);
      } else {
        localMatchCache.delete(cacheKey);
      }
      notifyLocalMatchSubscribers();
      return res;
    })
    .finally(() => {
      localMatchInFlight.delete(cacheKey);
    });
  localMatchInFlight.set(cacheKey, promise);
  return promise;
}

/**
 * Computes and debounces Watch Party file mismatch state so brief mpv load/duration
 * probing windows never flash transient warnings.
 */
export function usePartyFileMismatch(): {
  mismatch: PartyFileMismatch | null;
  dismissed: boolean;
  dismiss: () => void;
  localMatches: LocalMatchCandidate[];
  searchingLocalMatches: boolean;
  refreshLocalMatches: () => void;
} {
  const syncStatus = useSyncStore((s) => s.status);
  const participants = useSyncStore((s) => s.participants);
  const timelineOffsetSecs = useSyncStore((s) => s.timelineOffsetSecs);
  const timelineScale = useSyncStore((s) => s.timelineScale);
  const dismissedMismatchSig = useSyncStore((s) => s.dismissedMismatchSig);
  const setDismissedMismatchSig = useSyncStore((s) => s.setDismissedMismatchSig);
  const undoneMismatchSigs = useSyncStore((s) => s.undoneMismatchSigs);
  const autoFixedMismatchSigs = useSyncStore((s) => s.autoFixedMismatchSigs);
  const markMismatchSigUndone = useSyncStore((s) => s.markMismatchSigUndone);
  const markMismatchSigAutoFixed = useSyncStore((s) => s.markMismatchSigAutoFixed);

  const username = useAppStore((s) => s.username);
  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const partyAutoOpenMedia = useAppStore((s) => s.partyAutoOpenMedia);
  const autoFixFileMismatch = useAppStore((s) => s.autoFixFileMismatch);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const loaded = usePlayerStore((s) => s.loaded);
  const hasDuration = usePlayerStore((s) => s.durationSecs > 0);
  const playerError = usePlayerStore((s) => s.playerError);

  const playlistItems = usePlaylistStore((s) => s.items);
  const playlistIndex = usePlaylistStore((s) => s.currentIndex);
  const streamRole = useStreamStore((s) => s.role);

  const syncConnected = syncStatus.state === "connected";
  const effectiveUsername = resolveEffectiveUsername(syncStatus, username);
  const localLoading = Boolean(selectedFileName?.trim()) && !loaded && !playerError;
  const aligned = !isIdentityTransform({
    offsetSecs: timelineOffsetSecs,
    scale: timelineScale,
  });
  const scaleCalibrated = Math.abs(timelineScale - 1.0) > 0.001;

  const rawMismatch = useMemo(
    () =>
      streamRole === "viewer"
        ? null
        : analyzePartyFileMismatch({
            syncConnected,
            participants,
            localUsername: effectiveUsername,
            localLoaded: loaded,
            localFileName: selectedFileName,
            localLoading,
            hasPlayerError: Boolean(playerError),
            aligned,
            scaleCalibrated,
            hideParticipants,
            playlistItems,
            currentPlaylistIndex: playlistIndex,
          }),
    [
      streamRole,
      syncConnected,
      participants,
      effectiveUsername,
      loaded,
      selectedFileName,
      localLoading,
      playerError,
      aligned,
      scaleCalibrated,
      hideParticipants,
      playlistItems,
      playlistIndex,
    ],
  );

  const [settledMismatch, setSettledMismatch] = useState<PartyFileMismatch | null>(null);
  const latestRawRef = useRef<PartyFileMismatch | null>(rawMismatch);
  latestRawRef.current = rawMismatch;

  const rawSig = rawMismatch?.signature ?? null;

  useEffect(() => {
    if (!rawSig) {
      setSettledMismatch(null);
      return;
    }

    if (settledMismatch?.signature === rawSig) {
      setSettledMismatch(latestRawRef.current);
      return;
    }

    const fastAutoOpen =
      partyAutoOpenMedia === "auto" &&
      (rawMismatch?.kind === "notOpenOnPc" || rawMismatch?.kind === "differentFile");
    const delayMs = fastAutoOpen
      ? 40
      : rawMismatch?.kind === "notOpenOnPc"
        ? 40
        : loaded && !hasDuration
          ? 750
          : 300;
    const timer = window.setTimeout(() => {
      setSettledMismatch(latestRawRef.current);
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [rawSig, loaded, hasDuration, partyAutoOpenMedia, settledMismatch?.signature]);

  useEffect(() => {
    if (!rawSig && dismissedMismatchSig !== null) {
      setDismissedMismatchSig(null);
    }
  }, [rawSig, dismissedMismatchSig, setDismissedMismatchSig]);

  useEffect(() => {
    if (!settledMismatch || !autoFixFileMismatch) {
      return;
    }
    if (!settledMismatch.autoFixable || settledMismatch.confidence !== "high") {
      return;
    }
    const sig = settledMismatch.signature;
    // This hook is mounted in several components (WatchRoom, RoomPanel, TransportBar), so
    // read the live store state: the first instance marks the signature synchronously and
    // every other instance then bails out, guaranteeing a single auto-fix and a single toast.
    const live = useSyncStore.getState();
    if (live.undoneMismatchSigs.includes(sig) || live.autoFixedMismatchSigs.includes(sig)) {
      return;
    }
    if (
      settledMismatch.kind === "fpsMismatch" &&
      typeof settledMismatch.suggestedFpsScale === "number"
    ) {
      const prevTransform = {
        offsetSecs: timelineOffsetSecs,
        scale: timelineScale,
      };
      const isAr = getLocale() === "ar";
      const nextScale = settledMismatch.suggestedFpsScale;
      const label = settledMismatch.suggestedFpsLabel ?? (isAr ? "تلقائي" : "calibrated");
      const autoMatchMsg = isAr
        ? `تمت مطابقة الإطارات تلقائياً (\u2066${label}\u2069)`
        : `Auto-matched FPS (${label})`;
      markMismatchSigAutoFixed(sig);
      void applyTimelineTransform(
        { offsetSecs: prevTransform.offsetSecs, scale: nextScale },
        autoMatchMsg,
      );
      useNotificationStore.getState().push(
        "info",
        autoMatchMsg,
        7500,
        `autofix:${sig}`,
        {
          label: isAr ? "تراجع" : "Undo",
          onClick: () => {
            markMismatchSigUndone(sig);
            void applyTimelineTransform(
              prevTransform,
              isAr ? "تم التراجع عن التصحيح التلقائي" : "Reverted auto-fix",
            );
          },
        },
      );
    }
  }, [
    settledMismatch,
    autoFixFileMismatch,
    undoneMismatchSigs,
    autoFixedMismatchSigs,
    timelineOffsetSecs,
    timelineScale,
    markMismatchSigAutoFixed,
    markMismatchSigUndone,
  ]);

  const customLibraryFolders = useAppStore((s) => s.customLibraryFolders);
  const seriesMap = useSeriesProgressStore((s) => s.series);
  const recentRooms = useRecentRoomsStore((s) => s.rooms);

  const [localMatches, setLocalMatches] = useState<LocalMatchCandidate[]>([]);
  const [resolvedCacheKey, setResolvedCacheKey] = useState<string | null>(null);
  const [searchingLocalMatches, setSearchingLocalMatches] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const consumedRefreshNonceRef = useRef(0);
  const searchGenRef = useRef(0);

  useEffect(() => {
    if (!syncConnected) {
      clearLocalMatchCache();
    }
  }, [syncConnected]);

  const shouldSearchLocal =
    isDesktop() &&
    Boolean(settledMismatch) &&
    (settledMismatch?.kind === "notOpenOnPc" || settledMismatch?.kind === "differentFile") &&
    !settledMismatch?.matchedPlaylistItem &&
    Boolean(settledMismatch?.targetPeerFileName?.trim());

  const isNotOpenOnPc = settledMismatch?.kind === "notOpenOnPc";
  const targetPeerFileName = shouldSearchLocal ? (settledMismatch?.targetPeerFileName ?? null) : null;
  const targetPeerDurationSecs = shouldSearchLocal
    ? (settledMismatch?.targetPeerDurationSecs ?? null)
    : null;

  const searchFolders = useMemo(() => {
    const savedSeriesFolders = Object.values(seriesMap)
      .map((s) => s.folderPath)
      .filter(Boolean);
    const recentFolders = recentRooms
      .map((r) => (r.lastFilePath ? extractParentFolderPath(r.lastFilePath) : ""))
      .filter(Boolean);
    return {
      savedSeriesFolders,
      recentFolders,
      customLibraryFolders,
      rootsSig: `${savedSeriesFolders.join(";")}|${recentFolders.join(";")}|${customLibraryFolders.join(";")}`,
    };
  }, [seriesMap, recentRooms, customLibraryFolders]);

  const activeCacheKey = useMemo(() => {
    if (!targetPeerFileName) return null;
    const durBucket =
      typeof targetPeerDurationSecs === "number" && Number.isFinite(targetPeerDurationSecs)
        ? Math.round(targetPeerDurationSecs)
        : 0;
    return `${targetPeerFileName.toLowerCase()}|${durBucket}|${searchFolders.rootsSig}`;
  }, [targetPeerFileName, targetPeerDurationSecs, searchFolders.rootsSig]);

  useEffect(() => {
    if (!targetPeerFileName || !activeCacheKey) {
      searchGenRef.current += 1;
      setLocalMatches([]);
      setResolvedCacheKey(null);
      setSearchingLocalMatches(false);
      return;
    }

    const gen = ++searchGenRef.current;
    const cacheKey = activeCacheKey;
    const forceRefresh = refreshNonce > consumedRefreshNonceRef.current;
    consumedRefreshNonceRef.current = refreshNonce;

    if (!forceRefresh && localMatchCache.has(cacheKey)) {
      setLocalMatches(localMatchCache.get(cacheKey)!);
      setResolvedCacheKey(cacheKey);
      setSearchingLocalMatches(false);
      return;
    }

    setSearchingLocalMatches(true);
    const searchDebounceMs = isNotOpenOnPc || partyAutoOpenMedia === "auto" ? 0 : 450;
    const timer = window.setTimeout(() => {
      void fetchDeduplicatedLocalMatches(
        cacheKey,
        targetPeerFileName,
        targetPeerDurationSecs,
        searchFolders.savedSeriesFolders,
        searchFolders.recentFolders,
        searchFolders.customLibraryFolders,
        forceRefresh,
      )
        .then((matches) => {
          if (searchGenRef.current !== gen) return;
          setLocalMatches(matches);
          setResolvedCacheKey(cacheKey);
        })
        .catch(() => {
          if (searchGenRef.current !== gen) return;
          setLocalMatches([]);
          setResolvedCacheKey(cacheKey);
        })
        .finally(() => {
          if (searchGenRef.current === gen) {
            setSearchingLocalMatches(false);
          }
        });
    }, searchDebounceMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    targetPeerFileName,
    activeCacheKey,
    targetPeerDurationSecs,
    isNotOpenOnPc,
    partyAutoOpenMedia,
    searchFolders,
    refreshNonce,
  ]);

  const refreshLocalMatches = useCallback(() => {
    clearLocalMatchCache();
    setRefreshNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const onCacheUpdate = () => {
      if (activeCacheKey && localMatchCache.has(activeCacheKey)) {
        setLocalMatches(localMatchCache.get(activeCacheKey)!);
        setResolvedCacheKey(activeCacheKey);
        setSearchingLocalMatches(false);
      }
    };
    localMatchSubscribers.add(onCacheUpdate);
    return () => {
      localMatchSubscribers.delete(onCacheUpdate);
    };
  }, [activeCacheKey]);

  const needsMissingMediaRescan =
    shouldSearchLocal &&
    Boolean(activeCacheKey) &&
    resolvedCacheKey === activeCacheKey &&
    localMatches.length === 0 &&
    !searchingLocalMatches;

  useEffect(() => {
    if (!needsMissingMediaRescan) {
      return;
    }
    const triggerRescan = () => {
      refreshLocalMatches();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        triggerRescan();
      }
    };
    window.addEventListener("focus", triggerRescan);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const interval = window.setInterval(triggerRescan, MISSING_MEDIA_RESCAN_INTERVAL_MS);
    return () => {
      window.removeEventListener("focus", triggerRescan);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.clearInterval(interval);
    };
  }, [needsMissingMediaRescan, refreshLocalMatches]);

  const isAutoFixedActive =
    Boolean(settledMismatch) &&
    autoFixedMismatchSigs.includes(settledMismatch?.signature ?? "") &&
    !undoneMismatchSigs.includes(settledMismatch?.signature ?? "");

  const dismissed =
    isAutoFixedActive ||
    (Boolean(settledMismatch) && dismissedMismatchSig === settledMismatch?.signature);

  const effectiveLocalMatches =
    !isAutoFixedActive && activeCacheKey && resolvedCacheKey === activeCacheKey
      ? localMatches
      : [];
  const effectiveSearchingLocalMatches =
    !isAutoFixedActive &&
    Boolean(activeCacheKey) &&
    (searchingLocalMatches || resolvedCacheKey !== activeCacheKey);

  return {
    mismatch: isAutoFixedActive ? null : settledMismatch,
    dismissed,
    dismiss: () => {
      if (settledMismatch) {
        setDismissedMismatchSig(settledMismatch.signature);
      }
    },
    localMatches: effectiveLocalMatches,
    searchingLocalMatches: effectiveSearchingLocalMatches,
    refreshLocalMatches,
  };
}
