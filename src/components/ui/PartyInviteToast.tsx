import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { prefersReducedMotion } from "../../lib/useAnimatedPresence";
import {
  INCOMING_INVITE_TTL_MS,
  useRecentWatchersStore,
  type IncomingPartyInvite,
} from "../../store/useRecentWatchersStore";
import { AppCheckIcon, AppCloseIcon } from "./AppIcons";
import { EphemeralTimerRing } from "./PlayerIcons";
import { ProfileAvatar, resolveAvatarAccentRgb, resolvePeerAvatarId } from "./ProfileAvatar";

interface RenderedInvite {
  invite: IncomingPartyInvite;
  exiting: boolean;
}

function formatCodeLabel(roomName: string, literalRoom: boolean): string {
  if (!literalRoom) {
    const clean = roomName.replace(/[\s-]+/g, "");
    if (/^\d{6}$/.test(clean)) {
      return `${clean.slice(0, 3)} ${clean.slice(3, 6)}`;
    }
  }
  return roomName;
}

export const PartyInviteToast = memo(function PartyInviteToast() {
  const incomingInvites = useRecentWatchersStore((s) => s.incomingInvites);
  const dismissInvite = useRecentWatchersStore((s) => s.dismissInvite);
  const acceptInvite = useRecentWatchersStore((s) => s.acceptInvite);

  const [entries, setEntries] = useState<RenderedInvite[]>(() =>
    incomingInvites.map((invite) => ({ invite, exiting: false })),
  );
  const exitTimersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const activeIds = new Set(incomingInvites.map((i) => i.inviteId));
    for (const id of activeIds) {
      const t = exitTimersRef.current.get(id);
      if (t !== undefined) {
        window.clearTimeout(t);
        exitTimersRef.current.delete(id);
      }
    }
    setEntries((prev) => {
      const next: RenderedInvite[] = [];
      const seen = new Set<string>();
      for (const entry of prev) {
        seen.add(entry.invite.inviteId);
        const fresh = incomingInvites.find((i) => i.inviteId === entry.invite.inviteId);
        if (fresh) {
          next.push({ invite: fresh, exiting: false });
        } else if (!prefersReducedMotion()) {
          next.push({ invite: entry.invite, exiting: true });
        }
      }
      for (const invite of incomingInvites) {
        if (!seen.has(invite.inviteId)) {
          next.push({ invite, exiting: false });
        }
      }
      return next;
    });
  }, [incomingInvites]);

  const exitingKey = entries
    .filter((e) => e.exiting)
    .map((e) => e.invite.inviteId)
    .join(",");

  useEffect(() => {
    if (!exitingKey) return;
    for (const id of exitingKey.split(",").filter(Boolean)) {
      if (exitTimersRef.current.has(id)) continue;
      const timer = window.setTimeout(() => {
        exitTimersRef.current.delete(id);
        const activeIdsNow = new Set(
          useRecentWatchersStore.getState().incomingInvites.map((i) => i.inviteId),
        );
        setEntries((prev) =>
          prev.filter((e) => e.invite.inviteId !== id || activeIdsNow.has(e.invite.inviteId)),
        );
      }, 190);
      exitTimersRef.current.set(id, timer);
    }
  }, [exitingKey]);

  useEffect(() => {
    return () => {
      for (const t of exitTimersRef.current.values()) {
        window.clearTimeout(t);
      }
      exitTimersRef.current.clear();
    };
  }, []);

  if (entries.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed top-14 right-4 z-[85] flex flex-col items-end gap-2 w-[332px] max-w-[calc(100vw-24px)]"
    >
      {entries.map(({ invite, exiting }) => {
        const roomDisplay =
          invite.roomNickname?.trim() || formatCodeLabel(invite.roomName, invite.literalRoom);
        const ttlMs = Math.max(3000, invite.expiresAt - invite.receivedAt || INCOMING_INVITE_TTL_MS);
        const avatarId = resolvePeerAvatarId(
          invite.fromUsername,
          undefined,
          undefined,
          undefined,
          invite.fromAvatarId,
        );
        const accentRgb = resolveAvatarAccentRgb(avatarId);
        const subtitle = invite.mediaTitle
          ? `${roomDisplay} · ${invite.mediaTitle}`
          : `Room: ${roomDisplay}`;

        return (
          <div
            key={invite.inviteId}
            role="alertdialog"
            aria-label={`Watch Party invite from ${invite.fromUsername}`}
            data-glass-region="true"
            style={
              {
                "--ep-invite-ttl": `${ttlMs}ms`,
                "--peek-accent-rgb": accentRgb,
              } as CSSProperties
            }
            className={`ep-dm-peek-glass relative overflow-hidden w-full rounded-2xl px-3 py-2.5 ${
              exiting
                ? "ep-invite-card-out pointer-events-none"
                : "ep-invite-card-in pointer-events-auto"
            }`}
          >
            <div className="flex items-center gap-2.5">
              <ProfileAvatar avatarId={avatarId} size={34} className="shrink-0" />

              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-semibold text-white truncate">
                  {invite.fromUsername}{" "}
                  <span className="font-normal text-secondary">invited you</span>
                </div>
                <div dir="auto" className="text-[11.5px] text-secondary truncate mt-0.5">
                  {subtitle}
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => void acceptInvite(invite.inviteId)}
                  className="ep-glass-primary-pill ep-press h-7 px-3 rounded-full inline-flex items-center gap-1 text-[11px] font-semibold text-white cursor-pointer"
                >
                  <AppCheckIcon size={11} />
                  <span>Accept</span>
                </button>
                <button
                  type="button"
                  aria-label="Dismiss invite"
                  title="Dismiss"
                  onClick={() => dismissInvite(invite.inviteId)}
                  className="ep-bar-icon-btn relative h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer"
                >
                  <EphemeralTimerRing
                    size={26}
                    receivedAtMs={invite.receivedAt}
                    expiresAtMs={invite.receivedAt + ttlMs}
                    className="pointer-events-none absolute inset-0.5 text-accent-bright/80"
                  />
                  <AppCloseIcon size={10} />
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
});
