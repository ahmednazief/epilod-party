import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { parseInviteMediaDisplay } from "../../lib/inviteDisplay";
import { fetchMediaPoster, getCachedMediaPoster } from "../../lib/mediaPoster";
import { prefersReducedMotion } from "../../lib/useAnimatedPresence";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import {
  useRecentWatchersStore,
  type IncomingPartyInvite,
} from "../../store/useRecentWatchersStore";
import { AppCloseIcon, AppWatchInviteTicketIcon } from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";
import { ProfileAvatar, resolveAvatarAccentRgb, resolvePeerAvatarId } from "./ProfileAvatar";
import { VerifiedBadge } from "./VerifiedBadge";

interface RenderedInvite {
  invite: IncomingPartyInvite;
  exiting: boolean;
}

const InviteCard = memo(function InviteCard({
  invite,
  exiting,
  inAnotherRoom,
  hideParticipants,
  onAccept,
  onDismiss,
  onPause,
  onResume,
}: {
  invite: IncomingPartyInvite;
  exiting: boolean;
  inAnotherRoom: boolean;
  hideParticipants: boolean;
  onAccept: (inviteId: string) => void;
  onDismiss: (inviteId: string) => void;
  onPause: (inviteId: string) => void;
  onResume: (inviteId: string) => void;
}) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const { roomDisplay, mediaTitleClean, episodeTag, posterQuery, posterKind } =
    parseInviteMediaDisplay({
      mediaTitle: invite.mediaTitle,
      roomNickname: invite.roomNickname,
      roomName: invite.roomName,
      literalRoom: invite.literalRoom,
    });

  const [posterUrl, setPosterUrl] = useState<string | null>(() => {
    if (!posterQuery) return null;
    return getCachedMediaPoster(posterQuery, posterKind) ?? null;
  });
  const [posterFailed, setPosterFailed] = useState(false);

  useEffect(() => {
    setPosterFailed(false);
    if (!posterQuery) {
      setPosterUrl(null);
      return;
    }
    const cached = getCachedMediaPoster(posterQuery, posterKind);
    if (cached !== undefined) {
      setPosterUrl(cached);
    }
    let active = true;
    void fetchMediaPoster(posterQuery, posterKind).then((url) => {
      if (active) setPosterUrl(url);
    });
    return () => {
      active = false;
    };
  }, [posterQuery, posterKind]);

  const avatarId = resolvePeerAvatarId(
    invite.fromUsername,
    undefined,
    undefined,
    undefined,
    invite.fromAvatarId,
  );
  const accentRgb = resolveAvatarAccentRgb(avatarId);
  const displaySender = hideParticipants ? (isAr ? "صديق" : "Friend") : invite.fromUsername;
  const activePoster = posterUrl && !posterFailed ? posterUrl : null;

  return (
    <div
      role="alertdialog"
      dir={dir}
      aria-label={isAr ? `دعوة مشاهدة من ${displaySender}` : `Watch Party invite from ${displaySender}`}
      data-glass-region="true"
      onMouseEnter={() => onPause(invite.inviteId)}
      onMouseLeave={() => onResume(invite.inviteId)}
      style={{ "--peek-accent-rgb": accentRgb } as CSSProperties}
      className={`group ep-social-toast-glass relative overflow-hidden w-full rounded-[18px] p-3 ${
        exiting
          ? "ep-invite-card-out pointer-events-none"
          : "ep-invite-card-in pointer-events-auto"
      }`}
    >
      {activePoster && (
        <div
          className="ep-row-poster-ambient pointer-events-none absolute inset-0 overflow-hidden"
          aria-hidden="true"
        >
          <img
            src={activePoster}
            alt=""
            className="w-full h-full object-cover scale-150 blur-2xl saturate-150"
          />
        </div>
      )}

      <div className="relative z-[1] flex items-center gap-3">
        {activePoster ? (
          <div className="relative shrink-0">
            <img
              src={activePoster}
              alt=""
              onError={() => setPosterFailed(true)}
              className="w-[32px] h-[45px] rounded-[6px] object-cover bg-white/[0.06] ring-1 ring-white/[0.12] shadow-[0_4px_12px_-3px_rgba(0,0,0,0.55)]"
            />
            <span className="absolute -bottom-1 -end-1 rounded-full ring-2 ring-[#12111c] inline-flex">
              {hideParticipants ? (
                <span className="h-[18px] w-[18px] rounded-full bg-white/15 inline-flex" aria-hidden="true" />
              ) : (
                <ProfileAvatar avatarId={avatarId} size={18} />
              )}
            </span>
          </div>
        ) : (
          <div className="relative shrink-0">
            {hideParticipants ? (
              <span className="h-9 w-9 rounded-full bg-white/12 inline-flex" aria-hidden="true" />
            ) : (
              <ProfileAvatar avatarId={avatarId} size={36} />
            )}
            <span
              aria-hidden="true"
              className="absolute -bottom-0.5 -end-0.5 h-4 w-4 rounded-full bg-[#151422] ring-2 ring-[#12111c] inline-flex items-center justify-center text-accent-bright"
            >
              <AppWatchInviteTicketIcon size={9} />
            </span>
          </div>
        )}

        <div className="min-w-0 flex-1 flex flex-col items-start text-start gap-0.5">
          <div className="flex items-center gap-1 text-[12.5px] leading-snug min-w-0 max-w-full">
            <span className="inline-flex items-center gap-[3px] min-w-0">
              <span dir="auto" className="font-semibold text-white truncate">
                {displaySender}
              </span>
              {!hideParticipants && (
                <VerifiedBadge watcherId={invite.fromWatcherId} username={invite.fromUsername} size="xs" />
              )}
            </span>
            <span className="font-normal text-white/52 shrink-0">{isAr ? "دعاك للمشاهدة" : "invited you"}</span>
          </div>
          <div dir="auto" className="flex items-center gap-1 min-w-0 max-w-full text-[12px] leading-snug rtl:text-right">
            {mediaTitleClean ? (
              <>
                <span className="font-medium text-white/82 truncate">{mediaTitleClean}</span>
                {episodeTag && (
                  <span className="text-white/46 font-medium num shrink-0">
                    {` · ${episodeTag}`}
                  </span>
                )}
              </>
            ) : (
              <span dir="auto" className="text-white/58 truncate">{roomDisplay}</span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onAccept(invite.inviteId)}
            className="ep-glass-primary-pill ep-press h-7 px-3.5 rounded-full inline-flex items-center justify-center text-[11.5px] font-semibold text-white cursor-pointer"
          >
            {inAnotherRoom ? (isAr ? "انتقال" : "Switch") : (isAr ? "انضمام" : "Join")}
          </button>
          <GlassHoverTip label={isAr ? "تجاهل" : "Dismiss"}>
            <button
              type="button"
              aria-label={isAr ? "تجاهل الدعوة" : "Dismiss invite"}
              onClick={() => onDismiss(invite.inviteId)}
              className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-white/42 hover:text-white cursor-pointer"
            >
              <AppCloseIcon size={10.5} />
            </button>
          </GlassHoverTip>
        </div>
      </div>
    </div>
  );
});

export const PartyInviteToast = memo(function PartyInviteToast() {
  const incomingInvites = useRecentWatchersStore((s) => s.incomingInvites);
  const dismissInvite = useRecentWatchersStore((s) => s.dismissInvite);
  const acceptInvite = useRecentWatchersStore((s) => s.acceptInvite);
  const pauseInviteExpiry = useRecentWatchersStore((s) => s.pauseInviteExpiry);
  const resumeInviteExpiry = useRecentWatchersStore((s) => s.resumeInviteExpiry);
  const screen = useAppStore((s) => s.screen);
  const roomCode = useAppStore((s) => s.roomCode);
  const hideParticipants = useAppStore((s) => s.hideParticipants);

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

  useEffect(() => {
    if (typeof window === "undefined") return;
    const dispatchLayout = () => window.dispatchEvent(new CustomEvent("ep:glass-layout"));
    dispatchLayout();
    const settled = window.setTimeout(dispatchLayout, 300);
    return () => window.clearTimeout(settled);
  }, [entries.length]);

  if (entries.length === 0) return null;

  const inAnotherRoom = screen === "room" && Boolean(roomCode);

  return (
    <>
      {entries.map(({ invite, exiting }) => (
        <InviteCard
          key={invite.inviteId}
          invite={invite}
          exiting={exiting}
          inAnotherRoom={inAnotherRoom}
          hideParticipants={hideParticipants}
          onAccept={(id) => void acceptInvite(id)}
          onDismiss={dismissInvite}
          onPause={pauseInviteExpiry}
          onResume={resumeInviteExpiry}
        />
      ))}
    </>
  );
});
