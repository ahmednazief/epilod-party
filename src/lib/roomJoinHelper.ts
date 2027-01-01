import { getLocale } from "../i18n";
import {
  consumePendingDeepLink,
  onDeepLinkInvite,
  parseFriendDeepLink,
  type DeepLinkInvite,
} from "./inviteLinks";
import { dpapiUnprotectSecret, probePinnedRooms } from "./localLibrary";
import { mpvStop, streamHostStop, streamViewerLeave } from "./mpv";
import { scanMediaPaths } from "./playlist";
import { roomTransitionGuard } from "./roomSessionLogic";
import {
  extractParentFolderPath,
  isValidSeriesProgressEntry,
  pickInitialSeriesIndex,
  type SeriesProgressEntry,
} from "./seriesProgress";
import { syncDisconnect } from "./syncplay";
import {
  CLOUD_ENDPOINT,
  formatServerDisplayName,
} from "./syncStatusDisplay";
import { requestConfirm } from "../store/useConfirmStore";
import { useAppStore } from "../store/useAppStore";
import { useFriendsStore } from "../store/useFriendsStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import {
  buildRecentRoomId,
  normalizeRecentServerHost,
  useRecentRoomsStore,
  type RecentRoomEntry,
} from "../store/useRecentRoomsStore";
import { useSeriesProgressStore } from "../store/useSeriesProgressStore";
import { useStreamStore } from "../store/useStreamStore";
import { resolveBackdropPrewarmTarget, resolveFolderSeriesTitle } from "./roomBackdrop";
import { fetchStreamBackdrop, preloadStreamBackdropImage } from "./streamBackdrop";

function prewarmRoomBackdrop(fileName: string): void {
  try {
    if (!fileName || useStreamStore.getState().dataMode === "saver") return;
    void fetchStreamBackdrop(fileName)
      .then((art) => {
        if (art?.url) {
          preloadStreamBackdropImage(art.url);
        }
      })
      .catch(() => undefined);
  } catch {
    // Best-effort backdrop pre-warm must never interrupt room entry
  }
}

export async function loadMediaForRecentRoom(
  room: RecentRoomEntry,
  seriesMap: Record<string, SeriesProgressEntry> = useSeriesProgressStore.getState().series,
): Promise<boolean> {
  const { setSelectedFile } = useAppStore.getState();
  const linkedSeries = room.seriesKey ? seriesMap[room.seriesKey] : undefined;
  if (linkedSeries?.folderPath && isValidSeriesProgressEntry(linkedSeries)) {
    try {
      const scan = await scanMediaPaths([linkedSeries.folderPath]);
      if (scan.items.length > 0) {
        const idx = pickInitialSeriesIndex(scan.items, linkedSeries);
        usePlaylistStore
          .getState()
          .setPlaylist(scan.items, idx, scan.folderName || linkedSeries.folderName);
        const target = scan.items[idx];
        setSelectedFile(target.path, target.fileName);
        useAppStore.getState().setRoomEntryPrePlayEligible?.(true);
        prewarmRoomBackdrop(
          resolveBackdropPrewarmTarget(
            target.fileName,
            target.episodeBadge,
            scan.folderName || linkedSeries.folderName,
            target.path,
          ),
        );
        return true;
      }
    } catch {
      // Folder may have been moved; fall back to lastFilePath
    }
  }
  if (room.lastFilePath) {
    let fileScanFound = false;
    try {
      const scan = await scanMediaPaths([room.lastFilePath]);
      if (scan.items.length > 0) {
        fileScanFound = true;
        const idx = Math.max(0, Math.min(scan.items.length - 1, scan.activeIndex));
        usePlaylistStore.getState().setPlaylist(scan.items, idx, scan.folderName);
        const target = scan.items[idx];
        setSelectedFile(target.path, target.fileName);
        useAppStore.getState().setRoomEntryPrePlayEligible?.(true);
        prewarmRoomBackdrop(
          resolveBackdropPrewarmTarget(
            target.fileName,
            target.episodeBadge,
            scan.folderName,
            target.path,
          ),
        );
        return true;
      }
    } catch {
      // File may have been moved or deleted after watching; try its series folder below
    }
    if (!fileScanFound) {
      const parentDir = extractParentFolderPath(room.lastFilePath);
      const safeSeriesFolder = resolveFolderSeriesTitle(null, room.lastFilePath);
      if (parentDir && safeSeriesFolder) {
        try {
          const folderScan = await scanMediaPaths([parentDir]);
          if (folderScan.items.length > 0) {
            const idx = linkedSeries
              ? pickInitialSeriesIndex(folderScan.items, linkedSeries)
              : folderScan.items.length - 1;
            usePlaylistStore
              .getState()
              .setPlaylist(folderScan.items, idx, folderScan.folderName || safeSeriesFolder);
            const target = folderScan.items[idx];
            setSelectedFile(target.path, target.fileName);
            useAppStore.getState().setRoomEntryPrePlayEligible?.(true);
            prewarmRoomBackdrop(
              resolveBackdropPrewarmTarget(
                target.fileName,
                target.episodeBadge,
                folderScan.folderName || safeSeriesFolder,
                target.path,
              ),
            );
            return true;
          }
        } catch {
          // Folder may have been moved or removed; still enter the room cleanly
        }
      }
    }
  }
  useAppStore.getState().setRoomEntryPrePlayEligible?.(false);
  return false;
}

export async function resolveSavedRoomPassword(room: RecentRoomEntry): Promise<string | null> {
  if (!room.encryptedPassword) return null;
  try {
    const plain = await dpapiUnprotectSecret(room.encryptedPassword);
    return plain || null;
  } catch {
    return null;
  }
}

export async function verifyRoomExistsBeforeJoin(
  roomName: string,
  serverHost: string,
  literalRoom: boolean,
): Promise<{ exists: boolean; errorMessage?: string }> {
  const cleanRoom = roomName.trim();
  if (literalRoom || !/^\d{6}$/.test(cleanRoom)) {
    return { exists: true };
  }
  const cleanHost = normalizeRecentServerHost(serverHost || CLOUD_ENDPOINT);
  const id = buildRecentRoomId(cleanRoom, cleanHost, false);
  try {
    const results = await probePinnedRooms([
      {
        id,
        serverHost: cleanHost,
        roomName: cleanRoom,
        literalRoom: false,
      },
    ]);
    const hit = results.find((r) => r.id === id) ?? results[0];
    if (hit && hit.ok && hit.onlineCount === 0) {
      const formatted = `${cleanRoom.slice(0, 3)} ${cleanRoom.slice(3, 6)}`;
      return {
        exists: false,
        errorMessage:
          getLocale() === "ar"
            ? `لا توجد غرفة نشطة بالرمز ${formatted}. اطلب من صديقك إنشاءها أولاً، أو أنشئ غرفة جديدة.`
            : `No active room found for ${formatted}. Ask your friend to create it first, or create a new room.`,
      };
    }
  } catch {
    // If probe fails (offline/rate limit), let normal connection surface network errors
  }
  return { exists: true };
}

async function applyDeepLinkInviteInternal(
  invite: DeepLinkInvite,
  options?: { requireConfirm?: boolean },
): Promise<void> {
  const friendCode = parseFriendDeepLink(invite.uri || "");
  if (friendCode) {
    // External links (browser / OS) must never silently send a friend request on the user's behalf.
    if (options?.requireConfirm) {
      const isAr = getLocale() === "ar";
      const ok = await requestConfirm({
        title: isAr ? "إرسال طلب صداقة" : "Send Friend Request",
        message: isAr
          ? `هل تريد إرسال طلب صداقة إلى «${friendCode}»؟`
          : `Send a friend request to "${friendCode}"?`,
        confirmLabel: isAr ? "إرسال" : "Send",
        cancelLabel: isAr ? "إلغاء" : "Cancel",
      });
      if (!ok) {
        return;
      }
    }
    const friendsStore = useFriendsStore.getState();
    friendsStore.openDrawer(null);
    const res = await friendsStore.sendFriendRequest({ code: friendCode });
    if (res.ok) {
      useNotificationStore
        .getState()
        .push(
          "info",
          getLocale() === "ar"
            ? `تم إرسال طلب صداقة إلى ${friendCode}.`
            : `Friend request sent to ${friendCode}.`,
        );
    }
    return;
  }

  const app = useAppStore.getState();
  const targetEndpoint = invite.serverHost?.trim() || CLOUD_ENDPOINT;
  const targetId = buildRecentRoomId(invite.roomName, targetEndpoint, invite.literalRoom);
  const currentId =
    app.screen === "room" && app.roomCode
      ? buildRecentRoomId(app.roomCode, app.serverEndpoint, app.literalRoom)
      : null;

  if (currentId && currentId === targetId) {
    useNotificationStore
      .getState()
      .push(
        "info",
        getLocale() === "ar" ? "أنت موجود في هذه الغرفة بالفعل." : "Already in this Watch Party room.",
      );
    return;
  }

  if (options?.requireConfirm) {
    const isAr = getLocale() === "ar";
    const serverLabel = formatServerDisplayName(targetEndpoint);
    const leaveNotice =
      app.screen === "room"
        ? (isAr ? "\nستغادر غرفتك الحالية." : "\nYou will leave your current Watch Party room.")
        : "";
    const ok = await requestConfirm({
      title: isAr ? "الانضمام إلى الغرفة" : "Join Watch Party Room",
      message: isAr
        ? `الانضمام إلى غرفة «${invite.roomName}»؟\nالخادم: ${serverLabel}${leaveNotice}`
        : `Join Watch Party room "${invite.roomName}"?\nServer: ${serverLabel}${leaveNotice}`,
      confirmLabel: isAr ? "انضمام" : "Join",
      cancelLabel: isAr ? "إلغاء" : "Cancel",
    });
    if (!ok) {
      return;
    }
  }

  if (app.screen === "room") {
    const streamState = useStreamStore.getState();
    if (streamState.role === "host") {
      await streamHostStop().catch(() => undefined);
    } else if (streamState.role === "viewer") {
      await streamViewerLeave().catch(() => undefined);
    }
    streamState.reset();
    await syncDisconnect().catch(() => undefined);
    app.leaveRoom();
    await mpvStop().catch(() => undefined);
    // Let WatchRoom cleanly unmount before mounting the new room session.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }

  const recent = useRecentRoomsStore.getState().rooms.find((r) => r.id === targetId);
  const hostOnly = Boolean(recent?.hostOnly);
  useAppStore.getState().setServerEndpoint(normalizeRecentServerHost(targetEndpoint));

  if (recent?.hasPassword) {
    const savedPass = await resolveSavedRoomPassword(recent);
    if (savedPass) {
      useAppStore.getState().setServerPassword(savedPass);
    } else {
      useAppStore.getState().setServerPassword("");
      useAppStore.getState().setPendingDeepLinkPasswordRoomId(recent.id);
      useNotificationStore
        .getState()
        .push(
          "info",
          getLocale() === "ar"
            ? "أدخل كلمة سر الغرفة للانضمام."
            : "Enter the room password to join this Watch Party.",
        );
      return;
    }
  } else {
    useAppStore.getState().setServerPassword("");
  }

  if (recent) {
    const loaded = await loadMediaForRecentRoom(recent);
    if (!loaded) {
      usePlaylistStore.getState().clearPlaylist();
      useAppStore.getState().setSelectedFile(null, null);
    }
  }

  useAppStore
    .getState()
    .enterRoom(invite.roomName, invite.literalRoom, hostOnly, false);
}

export async function joinRecentRoomSafely(room: RecentRoomEntry): Promise<void> {
  await roomTransitionGuard.run(async () => {
    const app = useAppStore.getState();
    const targetEndpoint = normalizeRecentServerHost(room.serverHost || CLOUD_ENDPOINT);
    const targetId = buildRecentRoomId(room.roomName, targetEndpoint, room.literalRoom);
    const currentId =
      app.screen === "room" && app.roomCode
        ? buildRecentRoomId(app.roomCode, app.serverEndpoint, app.literalRoom)
        : null;

    if (currentId && currentId === targetId) {
      useNotificationStore
        .getState()
        .push(
          "info",
          getLocale() === "ar"
            ? "أنت موجود في هذه الغرفة بالفعل."
            : "Already in this Watch Party room.",
        );
      return;
    }

    if (app.screen === "room") {
      const streamState = useStreamStore.getState();
      if (streamState.role === "host") {
        await streamHostStop().catch(() => undefined);
      } else if (streamState.role === "viewer") {
        await streamViewerLeave().catch(() => undefined);
      }
      streamState.reset();
      await syncDisconnect().catch(() => undefined);
      app.leaveRoom();
      await mpvStop().catch(() => undefined);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }

    useAppStore.getState().setServerEndpoint(targetEndpoint);

    if (room.hasPassword) {
      const savedPass = await resolveSavedRoomPassword(room);
      if (savedPass) {
        useAppStore.getState().setServerPassword(savedPass);
      } else {
        useAppStore.getState().setServerPassword("");
        useAppStore.getState().setPendingDeepLinkPasswordRoomId(room.id);
        useNotificationStore
          .getState()
          .push(
            "info",
            getLocale() === "ar"
              ? "أدخل كلمة سر الغرفة للانضمام."
              : "Enter the room password to join this Watch Party.",
          );
        return;
      }
    } else {
      useAppStore.getState().setServerPassword("");
    }

    const loaded = await loadMediaForRecentRoom(room);
    if (!loaded) {
      usePlaylistStore.getState().clearPlaylist();
      useAppStore.getState().setSelectedFile(null, null);
    }

    useAppStore
      .getState()
      .enterRoom(room.roomName, room.literalRoom, Boolean(room.hostOnly), false);
  });
}

export async function applyDeepLinkInvite(
  invite: DeepLinkInvite,
  options?: { requireConfirm?: boolean; guardHeld?: boolean },
): Promise<void> {
  if (options?.guardHeld) {
    await applyDeepLinkInviteInternal(invite, options);
    return;
  }
  await roomTransitionGuard.run(() => applyDeepLinkInviteInternal(invite, options));
}

let lastAppliedInviteUri = "";
let lastAppliedInviteAt = 0;

export function subscribeAppDeepLinks(): () => void {
  let active = true;
  let unlisten: (() => void) | null = null;

  const dispatchInviteOnce = async (invite: DeepLinkInvite) => {
    const now = Date.now();
    if (invite.uri === lastAppliedInviteUri && now - lastAppliedInviteAt < 1500) {
      return;
    }
    lastAppliedInviteUri = invite.uri;
    lastAppliedInviteAt = now;
    await consumePendingDeepLink().catch(() => null);
    await applyDeepLinkInvite(invite, { requireConfirm: true });
  };

  void (async () => {
    try {
      const fn = await onDeepLinkInvite((invite) => {
        if (active) {
          void dispatchInviteOnce(invite).catch(() => undefined);
        }
      });
      if (!active) {
        fn();
        return;
      }
      unlisten = fn;

      const initial = await consumePendingDeepLink();
      if (active && initial) {
        await dispatchInviteOnce(initial);
      }
    } catch {
      // Ignore outside Tauri runtime
    }
  })();

  return () => {
    active = false;
    unlisten?.();
  };
}
