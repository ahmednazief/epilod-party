import { memo, useEffect, useState } from "react";
import { parseInviteMediaDisplay } from "../../lib/inviteDisplay";
import { fetchMediaPoster, getCachedMediaPoster } from "../../lib/mediaPoster";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import type { DmPartyInviteTicket } from "../../store/useFriendsStore";
import { AppCheckIcon, AppWatchInviteTicketIcon } from "./AppIcons";

interface DmPartyInviteCardProps {
  invite: DmPartyInviteTicket;
  joined: boolean;
  onJoin: () => void;
}

/**
 * Rich media Watch Party invite card rendered inside DM chat threads.
 * Matches the Home lobby room card aesthetic with poster thumbnail,
 * poster-driven ambient tint, room nickname priority, and 1-click Join/Switch.
 */
export const DmPartyInviteCard = memo(function DmPartyInviteCard({
  invite,
  joined,
  onJoin,
}: DmPartyInviteCardProps) {
  const screen = useAppStore((s) => s.screen);
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const roomCode = useAppStore((s) => s.roomCode);
  const inAnotherRoom = screen === "room" && Boolean(roomCode) && !joined;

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

  const activePoster = posterUrl && !posterFailed ? posterUrl : null;

  return (
    <div dir={dir} className="group ep-dm-party-ticket relative overflow-hidden rounded-[18px] p-3 min-w-[248px] max-w-[292px]">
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
          <img
            src={activePoster}
            alt=""
            onError={() => setPosterFailed(true)}
            className="w-[34px] h-[48px] rounded-[6px] object-cover bg-white/[0.06] ring-1 ring-white/[0.12] shadow-[0_4px_12px_-3px_rgba(0,0,0,0.55)] shrink-0"
          />
        ) : (
          <div className="ep-room-poster-fallback w-[34px] h-[48px] rounded-[6px] flex items-center justify-center shrink-0">
            <AppWatchInviteTicketIcon size={15} className="text-accent-soft" />
          </div>
        )}

        <div className="flex-1 min-w-0 flex flex-col items-start text-start gap-0.5">
          <bdi
            dir="auto"
            className="text-[13px] font-semibold text-white leading-snug truncate max-w-full rtl:text-right"
          >
            {roomDisplay}
          </bdi>
          <div dir="auto" className="flex items-center gap-1 min-w-0 max-w-full text-[11.5px] leading-snug">
            {mediaTitleClean ? (
              <>
                <span className="text-white/70 truncate">{mediaTitleClean}</span>
                {episodeTag && (
                  <span className="text-white/44 font-medium num shrink-0">
                    {` · ${episodeTag}`}
                  </span>
                )}
              </>
            ) : (
              <span className="text-white/52 truncate">{isAr ? "جلسة مشاهدة" : "Watch Party"}</span>
            )}
          </div>
        </div>

        <div className="shrink-0">
          {joined ? (
            <span className="h-7 px-3 rounded-full bg-ok/14 text-ok text-[11px] font-medium inline-flex items-center gap-1">
              <AppCheckIcon size={10.5} />
              <span>{isAr ? "منضم" : "Joined"}</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={onJoin}
              className="ep-glass-primary-pill ep-press h-7 px-3.5 rounded-full inline-flex items-center justify-center text-[11.5px] font-semibold text-white cursor-pointer"
            >
              {inAnotherRoom ? (isAr ? "انتقال" : "Switch") : (isAr ? "انضمام" : "Join")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
