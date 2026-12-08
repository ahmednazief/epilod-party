import { getCurrentWindow } from "@tauri-apps/api/window";
import { lazy, Suspense, useEffect, useState, type ComponentType } from "react";
import { HomeScreen } from "./components/HomeScreen";
import { FriendsHomeDock } from "./components/FriendsDrawer";
import { DirectMessagePeekToast } from "./components/ui/DirectMessagePeekToast";
import { NotificationStrip } from "./components/ui/NotificationStrip";
import { PartyInviteToast } from "./components/ui/PartyInviteToast";
import { AppLiquidGlassDefs } from "./components/ui/AppIcons";

function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      return await loader();
    } catch {
      await new Promise((r) => window.setTimeout(r, 250));
      return loader();
    }
  });
}

const loadWatchRoom = () =>
  import("./components/WatchRoom").then((m) => ({ default: m.WatchRoom }));

const WatchRoom = lazyWithRetry(loadWatchRoom);
const SettingsModal = lazyWithRetry(() =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal })),
);
import { ShortcutsModal } from "./components/ShortcutsModal";
import { isDesktop } from "./lib/bridge";
import { bootstrapUserdataStorage, scheduleUserdataSync } from "./lib/dataBackup";
import { enqueueMpvLifecycle, mpvStop, setAllowNetworkShares } from "./lib/mpv";
import { subscribeOpenFile } from "./lib/openFile";
import { subscribeAppDeepLinks } from "./lib/roomJoinHelper";
import {
  hasPresenceBootstrapCredentials,
  initWatcherIdentity,
  onPresenceEvent,
  onPresenceInvite,
  onPresenceReady,
  onPresenceStatus,
  onPresenceToastClicked,
  presenceConfigure,
  presenceReconnect,
  resolvePresenceEndpoint,
} from "./lib/presence";
import { createNetworkWakeRecovery } from "./lib/networkRecovery";
import { isTextEntryElement } from "./lib/shortcuts";
import { applyFriendsShowcaseIfRequested } from "./lib/showcaseMode";
import { useAppStore } from "./store/useAppStore";
import { useFriendsStore } from "./store/useFriendsStore";
import { usePlayerStore } from "./store/usePlayerStore";
import { useRatingStore } from "./store/useRatingStore";
import { useRecentRoomsStore } from "./store/useRecentRoomsStore";
import { useRecentWatchersStore } from "./store/useRecentWatchersStore";
import { useResumeStore } from "./store/useResumeStore";
import { useSeriesProgressStore } from "./store/useSeriesProgressStore";
import { useUpdaterStore } from "./store/useUpdaterStore";

const PERIODIC_UPDATE_CHECK_MS = 4 * 60 * 60 * 1000;

export function App() {
  const screen = useAppStore((s) => s.screen);
  const roomCode = useAppStore((s) => s.roomCode);
  const serverEndpoint = useAppStore((s) => s.serverEndpoint);
  const username = useAppStore((s) => s.username);
  const avatarId = useAppStore((s) => s.avatarId);
  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const invitesMuted = useRecentWatchersStore((s) => s.invitesMuted);
  const dmMuted = useFriendsStore((s) => s.dmMuted);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const closeSettings = useAppStore((s) => s.closeSettings);
  const shortcutsOpen = useAppStore((s) => s.shortcutsOpen);
  const closeShortcuts = useAppStore((s) => s.closeShortcuts);
  const autoCheckUpdates = useAppStore((s) => s.autoCheckUpdates);
  const autoDownloadUpdates = useAppStore((s) => s.autoDownloadUpdates);
  const allowNetworkShares = useAppStore((s) => s.allowNetworkShares);

  const [settingsEverOpened, setSettingsEverOpened] = useState(settingsOpen);
  const [shortcutsEverOpened, setShortcutsEverOpened] = useState(shortcutsOpen);

  useEffect(() => {
    if (settingsOpen) setSettingsEverOpened(true);
  }, [settingsOpen]);

  useEffect(() => {
    if (shortcutsOpen) setShortcutsEverOpened(true);
  }, [shortcutsOpen]);

  useEffect(() => {
    if (!isDesktop()) return;
    let raf1 = 0;
    let raf2 = 0;
    let cancelled = false;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        if (cancelled) return;
        try {
          const win = getCurrentWindow();
          void win
            .show()
            .then(() => win.setFocus())
            .catch(() => undefined);
        } catch {
          // Ignore outside Tauri runtime
        }
      });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, []);

  useEffect(() => {
    const syncVisibility = () => {
      if (typeof document !== "undefined") {
        document.documentElement.dataset.appHidden = document.hidden ? "true" : "false";
      }
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, []);

  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(() => {
        void loadWatchRoom().catch(() => undefined);
      }, { timeout: 2500 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => {
      void loadWatchRoom().catch(() => undefined);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  const updateStatus = useUpdaterStore((s) => s.status);
  const isCheckingUpdate = useUpdaterStore((s) => s.isChecking);
  const isDownloadingUpdate = useUpdaterStore((s) => s.isDownloading);
  const isApplyingUpdate = useUpdaterStore((s) => s.isApplying);
  const userPausedVersion = useUpdaterStore((s) => s.userPausedVersion);
  const autoDownloadedVersion = useUpdaterStore((s) => s.autoDownloadedVersion);
  const updateError = useUpdaterStore((s) => s.error);
  const initUpdater = useUpdaterStore((s) => s.init);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const startUpdateDownload = useUpdaterStore((s) => s.startDownload);
  const markAutoDownloadAttempted = useUpdaterStore((s) => s.markAutoDownloadAttempted);

  useEffect(() => {
    if (import.meta.env.DEV) {
      applyFriendsShowcaseIfRequested();
    }
  }, []);

  useEffect(() => {
    void bootstrapUserdataStorage(useUpdaterStore.getState().status?.currentVersion ?? "0.1.5");
    const unsubs = [
      useAppStore.subscribe(() => scheduleUserdataSync()),
      useRatingStore.subscribe(() => scheduleUserdataSync()),
      useSeriesProgressStore.subscribe(() => scheduleUserdataSync()),
      useResumeStore.subscribe(() => scheduleUserdataSync()),
      useRecentRoomsStore.subscribe(() => scheduleUserdataSync()),
    ];
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, []);

  useEffect(() => {
    if (!isDesktop()) return;
    if (useAppStore.getState().screen === "home") {
      usePlayerStore.getState().setEngineSurfaceVisible(false);
      void enqueueMpvLifecycle(() => mpvStop().catch(() => undefined));
    }
    const stopDeepLinks = subscribeAppDeepLinks();
    const stopOpenFile = subscribeOpenFile();
    return () => {
      stopDeepLinks();
      stopOpenFile();
    };
  }, []);

  useEffect(() => {
    if (!isDesktop()) return;
    void setAllowNetworkShares(allowNetworkShares).catch(() => undefined);
  }, [allowNetworkShares]);

  useEffect(() => {
    let active = true;
    void (async () => {
      await initUpdater();
      if (active && useAppStore.getState().autoCheckUpdates) {
        await checkForUpdates(true);
      }
    })();

    const timer = window.setInterval(() => {
      if (useAppStore.getState().autoCheckUpdates) {
        void checkForUpdates(true);
      }
    }, PERIODIC_UPDATE_CHECK_MS);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [initUpdater, checkForUpdates, autoCheckUpdates]);

  useEffect(() => {
    if (!autoDownloadUpdates) return;
    if (updateStatus?.availability !== "updateAvailable") return;
    const version = updateStatus.availableRelease?.version;
    if (!version) return;
    if (isCheckingUpdate || isDownloadingUpdate || isApplyingUpdate || updateError) return;
    if (userPausedVersion === version || autoDownloadedVersion === version) return;

    const previewAutoDownload =
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("autoDownload") === "1";
    if (!isDesktop() && !previewAutoDownload) return;

    markAutoDownloadAttempted(version);
    void startUpdateDownload();
  }, [
    autoDownloadUpdates,
    autoDownloadedVersion,
    isApplyingUpdate,
    isCheckingUpdate,
    isDownloadingUpdate,
    markAutoDownloadAttempted,
    startUpdateDownload,
    updateError,
    updateStatus,
    userPausedVersion,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (isTextEntryElement(e.target)) return;

      const appState = useAppStore.getState();
      if (e.key === "?" || (e.code === "Slash" && e.shiftKey)) {
        e.preventDefault();
        if (appState.shortcutsOpen) {
          appState.closeShortcuts();
        } else {
          appState.openShortcuts();
        }
        return;
      }

      if (appState.screen === "home" && e.code === "Escape") {
        if (appState.settingsOpen) {
          e.preventDefault();
          appState.closeSettings();
        } else if (appState.shortcutsOpen) {
          e.preventDefault();
          appState.closeShortcuts();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const [presenceListenersReady, setPresenceListenersReady] = useState(false);

  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    let unsubInvite: (() => void) | null = null;
    let unsubToastClick: (() => void) | null = null;
    let unsubReady: (() => void) | null = null;
    let unsubEvent: (() => void) | null = null;
    let unsubStatus: (() => void) | null = null;
    void Promise.all([
      onPresenceInvite((inv) => {
        if (active) {
          useRecentWatchersStore.getState().enqueueIncomingInvite(inv);
        }
      }),
      onPresenceToastClicked((toastId) => {
        if (!active) return;
        if (toastId.startsWith("dm:")) {
          useFriendsStore.getState().openDrawer(toastId.slice(3));
        } else if (toastId.startsWith("freq:")) {
          useFriendsStore.getState().openDrawer(null);
        } else {
          void useRecentWatchersStore.getState().acceptInvite(toastId);
        }
      }),
      onPresenceReady((payload) => {
        if (active) {
          useFriendsStore.getState().handlePresenceReady(payload);
        }
      }),
      onPresenceEvent((evt) => {
        if (active) {
          useFriendsStore.getState().handlePresenceEvent(evt);
        }
      }),
      onPresenceStatus((st) => {
        if (active) {
          useFriendsStore.getState().setPresenceConnectionState(st);
        }
      }),
    ]).then(([u1, u2, u3, u4, u5]) => {
      if (!active) {
        u1();
        u2();
        u3();
        u4();
        u5();
        return;
      }
      unsubInvite = u1;
      unsubToastClick = u2;
      unsubReady = u3;
      unsubEvent = u4;
      unsubStatus = u5;
      setPresenceListenersReady(true);
    });
    return () => {
      active = false;
      setPresenceListenersReady(false);
      unsubInvite?.();
      unsubToastClick?.();
      unsubReady?.();
      unsubEvent?.();
      unsubStatus?.();
    };
  }, []);

  useEffect(() => {
    if (!isDesktop() || !presenceListenersReady) return;
    const wakeRecovery = createNetworkWakeRecovery({
      shouldRecoverPresence: () => useFriendsStore.getState().presenceConnectionState === "offline",
      recoverPresence: () => presenceReconnect(),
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
      wakeRecovery.dispose();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [presenceListenersReady]);

  const mediaLabel =
    screen === "room" && selectedFileName
      ? selectedFileName.replace(/\.[^.]+$/, "").trim().slice(0, 80)
      : "";
  const presenceEndpoint = resolvePresenceEndpoint(serverEndpoint);

  const [debouncedProfile, setDebouncedProfile] = useState(() => ({
    username,
    avatarId,
    mediaLabel,
  }));

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedProfile({ username, avatarId, mediaLabel });
    }, 900);
    return () => window.clearTimeout(timer);
  }, [username, avatarId, mediaLabel]);

  const presencePrivacy = useFriendsStore((s) => s.presencePrivacy);
  const toggleFriendsDrawer = useFriendsStore((s) => s.toggleDrawer);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyF") {
        e.preventDefault();
        toggleFriendsDrawer();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleFriendsDrawer]);

  useEffect(() => {
    if (!isDesktop() || !presenceListenersReady) return;
    let active = true;
    void initWatcherIdentity()
      .then((identity) => {
        if (!active || !hasPresenceBootstrapCredentials(identity)) return;
        return presenceConfigure({
          endpoint: presenceEndpoint,
          watcherId: identity.watcherId,
          secret: identity.secret,
          cap: identity.inviteCap,
          friendTag: identity.friendTag,
          username: debouncedProfile.username,
          avatarId: debouncedProfile.avatarId,
          inRoom: presencePrivacy === "public" && screen === "room" && Boolean(roomCode),
          invisible: presencePrivacy === "invisible",
          mediaLabel: presencePrivacy === "public" ? debouncedProfile.mediaLabel : "",
          muted: invitesMuted,
          dmMuted,
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [
    presenceListenersReady,
    presenceEndpoint,
    screen,
    roomCode,
    debouncedProfile,
    invitesMuted,
    dmMuted,
    presencePrivacy,
  ]);

  if (screen === "room") {
    return (
      <div
        className="h-full w-full"
        onContextMenu={(e) => {
          if (!isTextEntryElement(e.target)) e.preventDefault();
        }}
      >
        <AppLiquidGlassDefs />
        <Suspense fallback={<div className="h-full w-full bg-canvas" />}>
          <WatchRoom />
        </Suspense>
        <PartyInviteToast />
        <DirectMessagePeekToast />
      </div>
    );
  }

  return (
    <div
      className="h-full w-full flex overflow-hidden"
      onContextMenu={(e) => {
        if (!isTextEntryElement(e.target)) e.preventDefault();
      }}
    >
      <AppLiquidGlassDefs />
      <div className="flex-1 min-w-0 h-full relative">
        <HomeScreen />
        <NotificationStrip belowTitleBar />
      </div>
      <FriendsHomeDock />
      <PartyInviteToast />
      <DirectMessagePeekToast />
      {(settingsOpen || settingsEverOpened) && (
        <Suspense fallback={null}>
          <SettingsModal open={settingsOpen} onClose={closeSettings} />
        </Suspense>
      )}
      {(shortcutsOpen || shortcutsEverOpened) && (
        <ShortcutsModal open={shortcutsOpen} onClose={closeShortcuts} />
      )}
    </div>
  );
}

export default App;
