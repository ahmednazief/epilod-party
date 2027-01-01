import { create } from "zustand";
import { getLocale } from "../i18n";
import { FALLBACK_APP_VERSION } from "../lib/appVersion";
import { isDesktop } from "../lib/bridge";
import { buildBackupEnvelopeJson, flushUserdataSync } from "../lib/dataBackup";
import { storageCreateSnapshot } from "../lib/storageBridge";
import {
  applyAndRestartUpdate,
  cancelUpdateDownload,
  checkForUpdates,
  downloadUpdate,
  getPreviewDownloadingProgress,
  getUpdatePreviewMode,
  getUpdateStatus,
  onUpdateProgress,
  type AppUpdateStatus,
  type UpdateProgressEvent,
} from "../lib/updater";

interface UpdaterStoreState {
  status: AppUpdateStatus | null;
  progress: UpdateProgressEvent | null;
  isChecking: boolean;
  isDownloading: boolean;
  isPaused: boolean;
  isApplying: boolean;
  hasCheckedStartup: boolean;
  userPausedVersion: string | null;
  sessionPaused: boolean;
  autoDownloadedVersion: string | null;
  error: string | null;
  init: () => Promise<void>;
  checkForUpdates: (quiet?: boolean) => Promise<void>;
  startDownload: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  pauseForSession: () => Promise<void>;
  applyAndRestart: () => Promise<void>;
  markAutoDownloadAttempted: (version: string) => void;
}

let unlistenProgressPromise: Promise<() => void> | null = null;
let initStatusPromise: Promise<void> | null = null;
let statusRevision = 0;

function toErrorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

export const useUpdaterStore = create<UpdaterStoreState>((set, get) => ({
  status: null,
  progress: null,
  isChecking: false,
  isDownloading: false,
  isPaused: false,
  isApplying: false,
  hasCheckedStartup: false,
  userPausedVersion: null,
  sessionPaused: false,
  autoDownloadedVersion: null,
  error: null,

  init: async () => {
    if (!unlistenProgressPromise) {
      unlistenProgressPromise = onUpdateProgress((evt) => {
        if (evt.stage === "paused") {
          const isSessionPause = get().sessionPaused;
          set({
            progress: evt,
            isDownloading: false,
            isPaused: true,
            userPausedVersion: isSessionPause
              ? get().userPausedVersion
              : (get().status?.availableRelease?.version ?? null),
            error: null,
          });
          return;
        }
        if (evt.stage === "ready") {
          set({ progress: evt, isDownloading: false, isPaused: false, userPausedVersion: null });
          return;
        }
        set({ progress: evt, isPaused: false });
      }).catch(() => () => {});
    }

    if (get().status) return;
    if (initStatusPromise) {
      await initStatusPromise;
      return;
    }

    const revBefore = statusRevision;
    initStatusPromise = (async () => {
      try {
        const status = await getUpdateStatus();
        // Never overwrite a newer status fetched concurrently by checkForUpdates / downloadUpdate
        if (statusRevision === revBefore && !get().status) {
          statusRevision += 1;
          const previewDownloading = !isDesktop() && getUpdatePreviewMode() === "downloading";
          set({
            status,
            ...(previewDownloading
              ? { isDownloading: true, progress: getPreviewDownloadingProgress() }
              : {}),
          });
        }
      } catch {
        // Ignore initialization errors when offline/preview
      } finally {
        initStatusPromise = null;
      }
    })();

    await initStatusPromise;
  },

  checkForUpdates: async (quiet = false) => {
    if (get().isChecking || get().isDownloading || get().isApplying) return;
    set({
      isChecking: true,
      hasCheckedStartup: true,
      ...(get().isPaused ? {} : { progress: null }),
      ...(quiet ? {} : { error: null }),
    });
    try {
      const next = await checkForUpdates();
      statusRevision += 1;
      set({ status: next, ...(quiet ? {} : { error: null }) });
    } catch (err) {
      if (!quiet) {
        set({ error: toErrorMessage(err) });
      }
    } finally {
      set({ isChecking: false });
    }
  },

  startDownload: async () => {
    const current = get();
    if (current.isDownloading || current.isApplying) return;
    const manifest = current.status?.availableRelease ?? null;
    if (!manifest) return;

    await get().init();
    set({
      isDownloading: true,
      isPaused: false,
      userPausedVersion: null,
      sessionPaused: false,
      autoDownloadedVersion: manifest.version,
      error: null,
      progress: {
        stage: "downloading",
        downloadedBytes: current.progress?.downloadedBytes ?? 0,
        totalBytes: current.status?.effectiveSizeBytes || manifest.sizeBytes,
        percent: current.progress?.percent ?? 0,
        speedBps: 0,
        message:
          getLocale() === "ar"
            ? `بدء التحميل الآمن للإصدار v${manifest.version}…`
            : `Starting verified download for v${manifest.version}...`,
      },
    });

    try {
      const updated = await downloadUpdate(manifest);
      statusRevision += 1;
      set({
        status: updated,
        isDownloading: false,
        isPaused: false,
        userPausedVersion: null,
        error: null,
      });
    } catch (err) {
      const msg = toErrorMessage(err);
      if (msg.toLowerCase().includes("paused")) {
        const isSessionPause = get().sessionPaused;
        set({
          isDownloading: false,
          isPaused: true,
          userPausedVersion: isSessionPause ? get().userPausedVersion : manifest.version,
          error: null,
        });
      } else {
        set({
          isDownloading: false,
          isPaused: false,
          progress: null,
          error: msg,
        });
      }
    }
  },

  cancelDownload: async () => {
    if (!get().isDownloading) return;
    const ver = get().status?.availableRelease?.version ?? null;
    set({ userPausedVersion: ver, sessionPaused: false });
    if (!isDesktop()) {
      set({ isDownloading: false, isPaused: true, error: null });
      return;
    }
    try {
      await cancelUpdateDownload();
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  pauseForSession: async () => {
    if (!get().isDownloading) return;
    set({ sessionPaused: true });
    if (!isDesktop()) {
      set({ isDownloading: false, isPaused: true, error: null });
      return;
    }
    try {
      await cancelUpdateDownload();
    } catch {
      // Best-effort pause during active room/voice
    }
  },

  applyAndRestart: async () => {
    if (get().isApplying || get().isDownloading) return;
    set({ isApplying: true, error: null });
    try {
      try {
        const ver = get().status?.currentVersion ?? FALLBACK_APP_VERSION;
        const json = buildBackupEnvelopeJson(ver);
        await storageCreateSnapshot("pre-update", json);
      } catch {
        // Pre-update snapshot is best-effort and must not block applying an update
      }
      await flushUserdataSync().catch(() => undefined);
      await applyAndRestartUpdate();
    } catch (err) {
      const message = toErrorMessage(err);
      try {
        const refreshed = await getUpdateStatus();
        statusRevision += 1;
        set({ status: refreshed, isApplying: false, error: message });
      } catch {
        set({ isApplying: false, error: message });
      }
    } finally {
      if (get().isApplying) {
        set({ isApplying: false });
      }
    }
  },

  markAutoDownloadAttempted: (version) => set({ autoDownloadedVersion: version }),
}));
