import { getLocale } from "../i18n";
import type {
  ControlNoticePayload,
  Participant,
  RoomControlState,
  SyncStatusPayload,
} from "./syncplay";

export interface ControllerLockState {
  hasControllers: boolean;
  localIsController: boolean;
  lockedForLocalUser: boolean;
  controllers: string[];
  hostControlActive: boolean;
  localIsHost: boolean;
  localIsAdmin: boolean;
  hostUsername: string | null;
  adminUsernames: string[];
}

export const EMPTY_ROOM_CONTROL: RoomControlState = {
  hostControlActive: false,
  localIsHost: false,
  localIsAdmin: false,
  hostUsername: null,
  adminUsernames: [],
};

export function resolveEffectiveUsername(
  syncStatus: SyncStatusPayload,
  configuredUsername: string,
): string {
  if (syncStatus.state === "connected" && syncStatus.username.trim()) {
    return syncStatus.username;
  }
  return configuredUsername;
}

/**
 * Masks remote peer usernames when Streamer / Hide Participants mode is enabled.
 */
export function maskPeerDisplayName(
  name: string,
  hideParticipants: boolean,
  isAr: boolean,
  selfUsername?: string | null,
): string {
  if (!hideParticipants) return name;
  if (selfUsername && sameUser(name, selfUsername)) {
    return isAr ? "أنت" : "You";
  }
  return isAr ? "صديق" : "Friend";
}

function sameUser(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = a?.trim().toLowerCase() ?? "";
  const right = b?.trim().toLowerCase() ?? "";
  return Boolean(left && right && left === right);
}

/**
 * Resolves room controller lock status across both Syncplay server controller flags
 * and Epilod's host-only + admin room authority.
 */
export function getControllerLockState(
  syncConnected: boolean,
  participants: readonly Participant[],
  localUsername: string,
  roomControl?: RoomControlState | null,
): ControllerLockState {
  if (!syncConnected) {
    return {
      hasControllers: false,
      localIsController: false,
      lockedForLocalUser: false,
      controllers: [],
      hostControlActive: Boolean(roomControl?.hostControlActive),
      localIsHost: Boolean(roomControl?.localIsHost),
      localIsAdmin: Boolean(roomControl?.localIsAdmin),
      hostUsername: roomControl?.hostUsername ?? null,
      adminUsernames: roomControl?.adminUsernames ? [...roomControl.adminUsernames] : [],
    };
  }

  const normalizedLocal = localUsername.trim().toLowerCase();
  const hostActive = Boolean(roomControl?.hostControlActive);

  if (hostActive && roomControl) {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const pushUnique = (name: string | null | undefined) => {
      const clean = name?.trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      ordered.push(clean);
    };

    pushUnique(roomControl.hostUsername);
    for (const admin of roomControl.adminUsernames) {
      pushUnique(admin);
    }
    for (const p of participants) {
      if (p.isController) pushUnique(p.username);
    }

    const localIsHost =
      roomControl.localIsHost ||
      (Boolean(roomControl.hostUsername) && sameUser(roomControl.hostUsername, localUsername));
    const localIsAdmin =
      !localIsHost &&
      (roomControl.localIsAdmin ||
        roomControl.adminUsernames.some((a) => a.trim().toLowerCase() === normalizedLocal));
    const localIsController =
      localIsHost ||
      localIsAdmin ||
      participants.some(
        (p) => p.isController && p.username.trim().toLowerCase() === normalizedLocal,
      );

    return {
      hasControllers: ordered.length > 0 || hostActive,
      localIsController,
      lockedForLocalUser: !localIsController,
      controllers: ordered,
      hostControlActive: true,
      localIsHost,
      localIsAdmin,
      hostUsername: roomControl.hostUsername,
      adminUsernames: [...roomControl.adminUsernames],
    };
  }

  if (participants.length === 0) {
    return {
      hasControllers: false,
      localIsController: false,
      lockedForLocalUser: false,
      controllers: [],
      hostControlActive: false,
      localIsHost: false,
      localIsAdmin: false,
      hostUsername: null,
      adminUsernames: [],
    };
  }

  const controllers = participants
    .filter((p) => p.isController)
    .map((p) => p.username);

  if (controllers.length === 0) {
    return {
      hasControllers: false,
      localIsController: false,
      lockedForLocalUser: false,
      controllers: [],
      hostControlActive: false,
      localIsHost: false,
      localIsAdmin: false,
      hostUsername: null,
      adminUsernames: [],
    };
  }

  const localIsController = controllers.some(
    (name) => name.trim().toLowerCase() === normalizedLocal,
  );
  const hostEntry = participants.find((p) => p.isHost) ?? participants.find((p) => p.isController);

  return {
    hasControllers: true,
    localIsController,
    lockedForLocalUser: !localIsController,
    controllers,
    hostControlActive: false,
    localIsHost: Boolean(hostEntry && sameUser(hostEntry.username, localUsername)),
    localIsAdmin: participants.some(
      (p) => Boolean(p.isAdmin) && p.username.trim().toLowerCase() === normalizedLocal,
    ),
    hostUsername: hostEntry?.username ?? null,
    adminUsernames: participants.filter((p) => Boolean(p.isAdmin)).map((p) => p.username),
  };
}

export function formatControllerLockReason(lock: ControllerLockState): string {
  const isAr = getLocale() === "ar";
  const host = lock.hostUsername?.trim();
  if (isAr) {
    return host
      ? `التحكم في التشغيل متاح فقط لـ ${host} والمشرفين.`
      : "التحكم في التشغيل للمضيف فقط.";
  }
  return host
    ? `Only ${host} (and admins) can control playback.`
    : "Playback is restricted to the room host.";
}

export function formatControlNoticeMessage(
  notice: ControlNoticePayload,
  roomControl?: Pick<RoomControlState, "hostControlActive" | "localIsHost" | "localIsAdmin">,
): { level: "info" | "warn" | "success"; text: string; feedback?: string } | null {
  const isAr = getLocale() === "ar";
  const actor = notice.actor?.trim() || (isAr ? "المضيف" : "The host");
  switch (notice.kind) {
    case "hostEnabled":
      return {
        level: "info",
        text: isAr
          ? `فعّل ${actor} وضع التحكم للمضيف فقط.`
          : `Host-only playback control enabled by ${actor}.`,
      };
    case "hostReleased":
      return {
        level: "info",
        text: isAr
          ? `أتاح ${actor} التحكم في التشغيل للجميع.`
          : `${actor} opened playback control to everyone.`,
        feedback: isAr ? "تم فتح التحكم للجميع" : "Controls unlocked",
      };
    case "adminGranted":
      return {
        level: "success",
        text: isAr
          ? `منحك ${actor} صلاحية المشرف — يمكنك الآن التشغيل والإيقاف والتقديم.`
          : `${actor} gave you admin control — you can play, pause, and seek.`,
        feedback: isAr ? "أصبحت مشرفاً" : "Admin control granted",
      };
    case "adminRevoked":
      return {
        level: "warn",
        text: isAr
          ? `أزال ${actor} صلاحية المشرف منك.`
          : `${actor} removed your admin control.`,
        feedback: isAr ? "تمت إزالة الإشراف" : "Admin removed",
      };
    case "hostAbsentUnlocked":
      return {
        level: "info",
        text: isAr
          ? "غادر المضيف — تم فتح التحكم في التشغيل للجميع."
          : "Room host left — playback controls unlocked.",
        feedback: isAr ? "تم فتح التحكم للجميع" : "Controls unlocked",
      };
    case "hostReconnected":
      return {
        level: "info",
        text: isAr
          ? `عاد ${actor} للاتصال كمضيف للغرفة.`
          : `${actor} reconnected as room host.`,
      };
    case "guestBlocked":
      if (roomControl?.hostControlActive && !roomControl.localIsHost && !roomControl.localIsAdmin) {
        return {
          level: "warn",
          text: isAr
            ? `التحكم في التشغيل متاح فقط للمضيف (${actor}).`
            : `Only ${actor} (room host) can control playback.`,
        };
      }
      return {
        level: "warn",
        text: isAr
          ? `تم منع تعديل التشغيل من ${actor} (الغرفة للمضيف فقط).`
          : `Blocked playback change from ${actor} (host-only room).`,
      };
  }
}

export function formatControllerOverrideNotice(setBy: string): string {
  const isAr = getLocale() === "ar";
  const actor = setBy.trim();
  if (isAr) {
    return actor
      ? `غيّر المضيف (${actor}) توقيت التشغيل.`
      : "حدّث المضيف توقيت التشغيل.";
  }
  return actor
    ? `Room controller (${actor}) updated playback position.`
    : "Playback updated by room controller.";
}
