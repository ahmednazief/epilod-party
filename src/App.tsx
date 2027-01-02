import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from "react";
import { HomeScreen } from "./components/HomeScreen";
import { FriendsHomeDock } from "./components/FriendsDrawer";
import { ConfirmDialogModal } from "./components/ui/ConfirmDialogModal";
import { NotificationStrip } from "./components/ui/NotificationStrip";
import { SocialToastStack } from "./components/ui/SocialToastStack";
import { WebviewPermissionModal } from "./components/ui/WebviewPermissionModal";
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
const loadSettingsModal = () =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal }));

const WatchRoom = lazyWithRetry(loadWatchRoom);
const SettingsModal = lazyWithRetry(loadSettingsModal);
const ShortcutsModal = lazyWithRetry(() =>
  import("./components/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal })),
);
const QuickSwitcherModal = lazyWithRetry(() =>
  import("./components/ui/QuickSwitcherModal").then((m) => ({ default: m.QuickSwitcherModal })),
);
const MyRatingsModal = lazyWithRetry(() =>
  import("./components/ui/MyRatingsModal").then((m) => ({ default: m.MyRatingsModal })),
);
const DevRatingOverlay = import.meta.env.DEV
  ? lazyWithRetry(() =>
      import("./components/RatingOverlay").then((m) => ({ default: m.RatingOverlay })),
    )
  : null;
import { isDesktop, safeInvoke } from "./lib/bridge";
import {
  bootstrapUserdataStorage,
  flushUserdataSync,
  hasPendingUserdataSyncState,
  scheduleUserdataSync,
} from "./lib/dataBackup";
import { createWindowCloseFlushController } from "./lib/userdataSyncCoordinator";
import { enqueueMpvLifecycle, mpvStop, setAllowNetworkShares } from "./lib/mpv";
import { subscribeOpenFile } from "./lib/openFile";
import { formatCleanMediaLabel } from "./lib/playlist";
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
  presenceSetNotificationPrefs,
  resolvePresenceEndpoint,
} from "./lib/presence";
import { createNetworkWakeRecovery } from "./lib/networkRecovery";
import { isBlockingModalOpen } from "./lib/modalGuard";
import { isTextEntryElement } from "./lib/shortcuts";
import { CLOUD_ENDPOINT } from "./lib/syncStatusDisplay";
import { useAppStore } from "./store/useAppStore";
import { useConfirmStore } from "./store/useConfirmStore";
import { getLocale, syncDocumentLocale } from "./i18n";
import { useFriendsStore } from "./store/useFriendsStore";
import { useNotificationPrefsStore } from "./store/useNotificationPrefsStore";
import { useNotificationStore } from "./store/useNotificationStore";
import { usePlayerStore } from "./store/usePlayerStore";
import { useRatingStore } from "./store/useRatingStore";
import { useRecentRoomsStore } from "./store/useRecentRoomsStore";
import { useRecentWatchersStore } from "./store/useRecentWatchersStore";
import { useResumeStore } from "./store/useResumeStore";
import { useSeriesProgressStore } from "./store/useSeriesProgressStore";
import { useStreamStore } from "./store/useStreamStore";
import { useSubtitleStore } from "./store/useSubtitleStore";
import { useVoiceStore } from "./store/useVoiceStore";
import { useWatchTogetherStore } from "./store/useWatchTogetherStore";
import { useUpdaterStore } from "./store/useUpdaterStore";
import { isNetworkMetered, isUpdateMandatory } from "./lib/updater";
import { startTelemetry } from "./lib/telemetry";
import { startErrorCapture } from "./lib/errorCapture";
import { BugReportOverlay } from "./components/BugReportOverlay";
import { OgBetaWelcomeModal } from "./components/ui/OgBetaWelcomeModal";
import { MandatoryUpdateModal } from "./components/ui/MandatoryUpdateModal";
import { voiceListDevices } from "./lib/voice";

const PERIODIC_UPDATE_CHECK_MS = 4 * 60 * 60 * 1000;

export function App() {
  const screen = useAppStore((s) => s.screen);
  const roomCode = useAppStore((s) => s.roomCode);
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
    const stopTelemetry = startTelemetry();
    const stopErrorCapture = startErrorCapture();
    return () => {
      stopTelemetry();
      stopErrorCapture();
    };
  }, []);

  useEffect(() => {
    if (!isDesktop()) return;
    let unlisten: (() => void) | null = null;
    void listen("app://power-resume", () => {
      void voiceListDevices()
        .then((d) => useVoiceStore.getState().setDevices(d))
        .catch(() => undefined);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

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
        void safeInvoke("reveal_main_window").catch(() => {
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
        void loadSettingsModal().catch(() => undefined);
      }, { timeout: 2500 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => {
      void loadWatchRoom().catch(() => undefined);
      void loadSettingsModal().catch(() => undefined);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  const updateStatus = useUpdaterStore((s) => s.status);
  const isCheckingUpdate = useUpdaterStore((s) => s.isChecking);
  const isDownloadingUpdate = useUpdaterStore((s) => s.isDownloading);
  const isPausedUpdate = useUpdaterStore((s) => s.isPaused);
  const sessionPausedUpdate = useUpdaterStore((s) => s.sessionPaused);
  const isApplyingUpdate = useUpdaterStore((s) => s.isApplying);
  const userPausedVersion = useUpdaterStore((s) => s.userPausedVersion);
  const autoDownloadedVersion = useUpdaterStore((s) => s.autoDownloadedVersion);
  const updateError = useUpdaterStore((s) => s.error);
  const initUpdater = useUpdaterStore((s) => s.init);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const startUpdateDownload = useUpdaterStore((s) => s.startDownload);
  const pauseUpdateForSession = useUpdaterStore((s) => s.pauseForSession);
  const markAutoDownloadAttempted = useUpdaterStore((s) => s.markAutoDownloadAttempted);
  const voiceJoined = useVoiceStore((s) => s.joined);

  useEffect(() => {
    if (import.meta.env.DEV) {
      void import("./lib/showcaseMode").then((m) => m.applyFriendsShowcaseIfRequested());
      if (!isDesktop() && typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        const devToasts = params.get("devToasts");
        if (devToasts === "invite-dm" || devToasts === "dm-invite-req") {
          const now = Date.now();
          if (devToasts === "invite-dm") {
            useRecentWatchersStore.setState({
              incomingInvites: [
                {
                  inviteId: "preview-inv-1",
                  fromWatcherId: "a".repeat(32),
                  fromUsername: "Sara",
                  fromAvatarId: "maya",
                  roomName: "445566",
                  roomNickname: "سهرة الجمعة",
                  literalRoom: false,
                  serverHost: CLOUD_ENDPOINT,
                  mediaTitle: "Severance.S02E18.1080p.mkv",
                  sentAt: now,
                  receivedAt: now,
                  expiresAt: now + 60_000,
                },
              ],
            });
            useFriendsStore.setState({
              activeDmPeek: {
                id: "preview-dm-1",
                kind: "dm",
                fromWatcherId: "b".repeat(32),
                fromUsername: "Omar",
                fromAvatarId: "omar",
                preview: "Ready when you are! Starting in 2 mins",
                createdAt: now,
              },
            });
            useNotificationStore
              .getState()
              .push("success", "Tarek is ready to watch", 60_000, "preview-ready", undefined, "Tarek");
          } else {
            useRecentWatchersStore.setState({
              incomingInvites: [
                {
                  inviteId: "preview-inv-2",
                  fromWatcherId: "c".repeat(32),
                  fromUsername: "Nour",
                  fromAvatarId: "nova",
                  roomName: "112233",
                  roomNickname: "Friday Cinema",
                  literalRoom: false,
                  serverHost: CLOUD_ENDPOINT,
                  mediaTitle: "Inception (2010)",
                  sentAt: now,
                  receivedAt: now,
                  expiresAt: now + 60_000,
                },
              ],
            });
            useFriendsStore.setState({
              activeDmPeek: {
                id: "preview-freq-1",
                kind: "friendRequest",
                fromWatcherId: "d".repeat(32),
                fromUsername: "Ziad",
                fromAvatarId: "leo",
                preview: "Sent a friend request",
                createdAt: now,
              },
            });
          }
        }
      }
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
      useSubtitleStore.subscribe(() => scheduleUserdataSync()),
      useNotificationPrefsStore.subscribe(() => scheduleUserdataSync()),
      useVoiceStore.subscribe((state, prev) => {
        if (
          state.voiceEnabled !== prev.voiceEnabled ||
          state.inputDevice !== prev.inputDevice ||
          state.outputDevice !== prev.outputDevice ||
          state.inputMode !== prev.inputMode ||
          state.pttVk !== prev.pttVk ||
          state.pttMod !== prev.pttMod ||
          state.muteVk !== prev.muteVk ||
          state.muteMod !== prev.muteMod ||
          state.deafenVk !== prev.deafenVk ||
          state.deafenMod !== prev.deafenMod ||
          state.hotkeyScope !== prev.hotkeyScope ||
          state.sensitivityDb !== prev.sensitivityDb ||
          state.autoSensitivity !== prev.autoSensitivity ||
          state.noiseMode !== prev.noiseMode ||
          state.compressionEnabled !== prev.compressionEnabled ||
          state.duckingMode !== prev.duckingMode ||
          state.cinemaTightGate !== prev.cinemaTightGate ||
          state.noisyRoomMode !== prev.noisyRoomMode ||
          state.spatialPan !== prev.spatialPan ||
          state.echoGuardEnabled !== prev.echoGuardEnabled ||
          state.aecEnabled !== prev.aecEnabled ||
          state.engineMode !== prev.engineMode ||
          state.useWindowsCommAec !== prev.useWindowsCommAec ||
          state.allowRelayForOthers !== prev.allowRelayForOthers ||
          state.allowRelayedVoice !== prev.allowRelayedVoice ||
          state.dataSaverMode !== prev.dataSaverMode ||
          state.masterVolume !== prev.masterVolume ||
          state.peerOverrides !== prev.peerOverrides
        ) {
          scheduleUserdataSync();
        }
      }),
      usePlayerStore.subscribe((state, prev) => {
        if (
          state.volume !== prev.volume ||
          state.muted !== prev.muted ||
          state.dialogueBoost !== prev.dialogueBoost ||
          state.aspectMode !== prev.aspectMode
        ) {
          scheduleUserdataSync();
        }
      }),
      useWatchTogetherStore.subscribe(() => scheduleUserdataSync()),
      useFriendsStore.subscribe((state, prev) => {
        if (
          state.friends !== prev.friends ||
          state.myHandle !== prev.myHandle ||
          state.friendPrefsByPeer !== prev.friendPrefsByPeer ||
          state.sharedWatchlistByPeer !== prev.sharedWatchlistByPeer ||
          state.presencePrivacy !== prev.presencePrivacy
        ) {
          scheduleUserdataSync();
        }
      }),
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
    const closeController = createWindowCloseFlushController({
      hasPendingSync: hasPendingUserdataSyncState,
      flushSync: flushUserdataSync,
      closeWindow: () => getCurrentWindow().destroy(),
    });
    let unlistenClose: (() => void) | null = null;
    let mounted = true;
    void getCurrentWindow()
      .onCloseRequested((event) => closeController.handleCloseRequested(event))
      .then((unlisten) => {
        if (mounted) {
          unlistenClose = unlisten;
        } else {
          unlisten();
        }
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
      unlistenClose?.();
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
    const inActiveSession = screen === "room" || voiceJoined;
    if (inActiveSession) {
      if (isDownloadingUpdate && !isUpdateMandatory(updateStatus)) {
        void pauseUpdateForSession();
      }
      return;
    }

    if (!autoDownloadUpdates) return;
    if (updateStatus?.availability !== "updateAvailable") return;
    const version = updateStatus.availableRelease?.version;
    if (!version) return;
    if (isCheckingUpdate || isDownloadingUpdate || isApplyingUpdate || updateError) return;
    if (userPausedVersion === version) return;
    if (autoDownloadedVersion === version && !(isPausedUpdate && sessionPausedUpdate)) return;

    const previewAutoDownload =
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("autoDownload") === "1";
    if (!isDesktop() && !previewAutoDownload) return;

    // Only auto-download compact CoreUpdate patches silently; full ~95MB installers wait for user action.
    if (!updateStatus.isPatchUpdate && !previewAutoDownload) return;

    let cancelled = false;
    void (async () => {
      const metered = await isNetworkMetered();
      if (cancelled || metered) return;
      markAutoDownloadAttempted(version);
      void startUpdateDownload();
    })();
    return () => {
      cancelled = true;
    };
  }, [
    autoDownloadUpdates,
    autoDownloadedVersion,
    isApplyingUpdate,
    isCheckingUpdate,
    isDownloadingUpdate,
    isPausedUpdate,
    markAutoDownloadAttempted,
    pauseUpdateForSession,
    screen,
    sessionPausedUpdate,
    startUpdateDownload,
    updateError,
    updateStatus,
    userPausedVersion,
    voiceJoined,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (isTextEntryElement(e.target)) return;

      const appState = useAppStore.getState();
      if (e.key === "?" || (e.code === "Slash" && e.shiftKey)) {
        if (!appState.shortcutsOpen && isBlockingModalOpen()) {
          return;
        }
        e.preventDefault();
        if (appState.shortcutsOpen) {
          appState.closeShortcuts();
        } else {
          appState.openShortcuts();
        }
        return;
      }

      if (appState.screen === "home" && e.code === "Escape") {
        if (e.defaultPrevented || useConfirmStore.getState().pending !== null) {
          return;
        }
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
        closeSettings();
        closeShortcuts();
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

  const streamRole = useStreamStore((s) => s.role);
  const activeStreamMediaName = useStreamStore((s) => s.activeStream?.mediaName ?? null);
  const effectivePresenceFileName =
    streamRole === "viewer" ? (activeStreamMediaName || selectedFileName) : selectedFileName;
  const mediaLabel =
    screen === "room" && effectivePresenceFileName
      ? formatCleanMediaLabel(effectivePresenceFileName).trim().slice(0, 80)
      : "";
  const presenceEndpoint = resolvePresenceEndpoint(CLOUD_ENDPOINT);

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
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const quickSwitcherOpenRef = useRef(false);
  quickSwitcherOpenRef.current = quickSwitcherOpen;
  const [quickSwitcherEverOpened, setQuickSwitcherEverOpened] = useState(false);
  useEffect(() => {
    if (quickSwitcherOpen) setQuickSwitcherEverOpened(true);
  }, [quickSwitcherOpen]);
  useEffect(() => {
    if (!quickSwitcherOpen) return;
    useAppStore.getState().incrementOverlayModal();
    return () => {
      useAppStore.getState().decrementOverlayModal();
    };
  }, [quickSwitcherOpen]);
  const myRatingsOpen = useAppStore((s) => s.myRatingsOpen);
  const closeMyRatings = useAppStore((s) => s.closeMyRatings);
  const [myRatingsEverOpened, setMyRatingsEverOpened] = useState(myRatingsOpen);
  useEffect(() => {
    if (myRatingsOpen) setMyRatingsEverOpened(true);
  }, [myRatingsOpen]);
  const minimizeToTrayOnClose = useAppStore((s) => s.minimizeToTrayOnClose);
  const locale = useAppStore((s) => s.locale);

  useEffect(() => {
    syncDocumentLocale(locale);
  }, [locale]);

  useEffect(() => {
    if (!isDesktop()) return;
    void safeInvoke("set_minimize_to_tray", { enabled: minimizeToTrayOnClose }).catch(() => undefined);
  }, [minimizeToTrayOnClose]);

  useEffect(() => {
    if (!isDesktop()) return;
    void safeInvoke("set_media_keys_enabled", { enabled: true }).catch(() => undefined);
    return () => {
      void safeInvoke("set_media_keys_enabled", { enabled: false }).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (!isDesktop()) return;
    if (!useAppStore.getState().discordRpcEnabled) return;
    void import("./lib/discordRpc").then((m) =>
      m.ensureDiscordRpcAppId(useAppStore.getState().serverEndpoint),
    );
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyF") {
        if (!useFriendsStore.getState().drawerOpen && isBlockingModalOpen()) return;
        e.preventDefault();
        toggleFriendsDrawer();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyK") {
        if (!quickSwitcherOpenRef.current && isBlockingModalOpen()) return;
        e.preventDefault();
        setQuickSwitcherOpen((v) => !v);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        const st = useFriendsStore.getState();
        if (st.friends.length === 0 || !st.drawerOpen) return;
        e.preventDefault();
        const curIdx = st.friends.findIndex((f) => f.watcherId === st.activeChatPeerId);
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const nextIdx = curIdx === -1 ? 0 : (curIdx + delta + st.friends.length) % st.friends.length;
        st.openChat(st.friends[nextIdx].watcherId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    const onOpenSettings = () => useAppStore.getState().openSettings();
    const onOpenSquads = () => {
      useFriendsStore.getState().requestOpenSquads();
    };
    const onOpenRatings = () => useAppStore.getState().openMyRatings();
    window.addEventListener("epilod:open-settings", onOpenSettings);
    window.addEventListener("epilod:open-squads", onOpenSquads);
    window.addEventListener("epilod:open-ratings", onOpenRatings);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("epilod:open-settings", onOpenSettings);
      window.removeEventListener("epilod:open-squads", onOpenSquads);
      window.removeEventListener("epilod:open-ratings", onOpenRatings);
    };
  }, [toggleFriendsDrawer]);

  const notifPrefs = useNotificationPrefsStore((s) => s.prefs);
  const lastNotifPrefsJsonRef = useRef<string>("");
  const lastPresenceCfgMetaRef = useRef<{
    configured: boolean;
    endpoint: string;
    privacy: string;
    inRoom: boolean;
    invitesMuted: boolean;
    dmMuted: boolean;
  } | null>(null);

  useEffect(() => {
    if (!isDesktop() || !presenceListenersReady) return;
    const serialized = JSON.stringify(notifPrefs);
    if (serialized === lastNotifPrefsJsonRef.current) return;
    lastNotifPrefsJsonRef.current = serialized;
    void presenceSetNotificationPrefs(notifPrefs).catch(() => undefined);
  }, [presenceListenersReady, notifPrefs]);

  useEffect(() => {
    if (!isDesktop() || !presenceListenersReady) return;
    let active = true;
    const nextInRoom = presencePrivacy === "public" && screen === "room" && Boolean(roomCode);
    const prevMeta = lastPresenceCfgMetaRef.current;
    const needsImmediate =
      !prevMeta ||
      !prevMeta.configured ||
      prevMeta.endpoint !== presenceEndpoint ||
      prevMeta.privacy !== presencePrivacy ||
      prevMeta.invitesMuted !== invitesMuted ||
      prevMeta.dmMuted !== dmMuted ||
      (prevMeta.inRoom && !nextInRoom);

    lastPresenceCfgMetaRef.current = {
      configured: true,
      endpoint: presenceEndpoint,
      privacy: presencePrivacy,
      inRoom: nextInRoom,
      invitesMuted,
      dmMuted,
    };

    const runConfigure = () => {
      void initWatcherIdentity()
        .then(async (identity) => {
          if (!active) return;
          if (!hasPresenceBootstrapCredentials(identity)) return;
          if (!active) return;
          const serializedNotif = JSON.stringify(notifPrefs);
          if (serializedNotif !== lastNotifPrefsJsonRef.current) {
            lastNotifPrefsJsonRef.current = serializedNotif;
            await presenceSetNotificationPrefs(notifPrefs).catch(() => undefined);
          }
          if (!active) return;
          return presenceConfigure({
            endpoint: presenceEndpoint,
            watcherId: identity.watcherId,
            secret: identity.secret,
            cap: identity.inviteCap,
            friendTag: identity.friendTag,
            username: debouncedProfile.username,
            avatarId: debouncedProfile.avatarId,
            inRoom: nextInRoom,
            invisible: presencePrivacy === "invisible",
            mediaLabel: presencePrivacy === "public" ? debouncedProfile.mediaLabel : "",
            availability: useFriendsStore.getState().availabilityMode,
            customStatus: useFriendsStore.getState().customStatus,
            muted: invitesMuted,
            dmMuted,
          });
        })
        .catch(() => {
          if (!active) return;
          useNotificationStore
            .getState()
            .push(
              "warn",
              getLocale() === "ar"
                ? "تعذّر فتح خزنة ملفك الشخصي المحفوظ — اربط Discord أو استعِد نسخة احتياطية من الإعدادات."
                : "Could not unlock your saved profile vault — link Discord or restore a backup in Settings.",
              8000,
              "identity:vault-error",
            );
        });
    };

    if (needsImmediate) {
      runConfigure();
      return () => {
        active = false;
      };
    }

    const coalesceTimer = window.setTimeout(runConfigure, 1_500);
    return () => {
      active = false;
      window.clearTimeout(coalesceTimer);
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
        <SocialToastStack />
        {(quickSwitcherOpen || quickSwitcherEverOpened) && (
          <Suspense fallback={null}>
            <QuickSwitcherModal open={quickSwitcherOpen} onClose={() => setQuickSwitcherOpen(false)} />
          </Suspense>
        )}
        {(myRatingsOpen || myRatingsEverOpened) && (
          <Suspense fallback={null}>
            <MyRatingsModal open={myRatingsOpen} onClose={closeMyRatings} />
          </Suspense>
        )}
        <WebviewPermissionModal />
        <BugReportOverlay />
        <ConfirmDialogModal />
        <MandatoryUpdateModal />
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
      </div>
      <FriendsHomeDock />
      <NotificationStrip belowTitleBar />
      {DevRatingOverlay &&
        typeof window !== "undefined" &&
        new URLSearchParams(window.location.search).get("previewRatingBar") === "1" && (
          <Suspense fallback={null}>
            <DevRatingOverlay belowTitleBar />
          </Suspense>
        )}
      <SocialToastStack />
      {(quickSwitcherOpen || quickSwitcherEverOpened) && (
        <Suspense fallback={null}>
          <QuickSwitcherModal open={quickSwitcherOpen} onClose={() => setQuickSwitcherOpen(false)} />
        </Suspense>
      )}
      {(myRatingsOpen || myRatingsEverOpened) && (
        <Suspense fallback={null}>
          <MyRatingsModal open={myRatingsOpen} onClose={closeMyRatings} />
        </Suspense>
      )}
      <WebviewPermissionModal />
      <BugReportOverlay />
      <OgBetaWelcomeModal />
      <ConfirmDialogModal />
      <MandatoryUpdateModal />
      {(settingsOpen || settingsEverOpened) && (
        <Suspense fallback={null}>
          <SettingsModal open={settingsOpen} onClose={closeSettings} />
        </Suspense>
      )}
      {(shortcutsOpen || shortcutsEverOpened) && (
        <Suspense fallback={null}>
          <ShortcutsModal open={shortcutsOpen} onClose={closeShortcuts} />
        </Suspense>
      )}
    </div>
  );
}

export default App;
