import {
  AppChevronIcon,
  AppCloseIcon,
  AppFolderIcon,
  AppPlusIcon,
} from "./ui/AppIcons";
import { ContextMenu, type ContextMenuEntry } from "./ui/ContextMenu";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import {
  PlayerAutoNextIcon,
  PlayerCaptionsIcon,
  PlayerFollowIcon,
  PlayerRatingHeartIcon,
  PlayerRatingStarIcon,
  PlayerWatchedCheckIcon,
} from "./ui/PlayerIcons";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  buildEpisodeBadgeKey,
  deriveShowTitleForRatings,
  fetchShowOfficialRatings,
  getCachedShowRatings,
  type ShowOfficialRatings,
} from "../lib/officialRatings";
import {
  buildEpisodeRatingId,
  buildRatingKey,
  computeConsensusBadge,
  formatRatingScore,
  getRatingScorePalette,
  type PartyEpisodeRatingSummary,
} from "../lib/ratings";
import { playSoundCue } from "../lib/soundEffects";
import { useRatingStore } from "../store/useRatingStore";
import { useI18n } from "../i18n";
import { formatPlural } from "../i18n/plural";
import {
  formatDisplayMediaTitle,
  formatSeasonFolderTitle,
  matchPeerEpisodeInPlaylist,
} from "../lib/playlist";
import {
  buildEpisodeKey,
  buildSeriesKey,
  extractParentFolderPath,
  isLikelySeriesPlaylist,
} from "../lib/seriesProgress";
import { resolveEffectiveUsername } from "../lib/syncController";
import { usePresencePayload } from "../lib/useAnimatedPresence";
import { useAppStore } from "../store/useAppStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import { useResumeStore } from "../store/useResumeStore";
import { useSeriesProgressStore } from "../store/useSeriesProgressStore";
import { useSyncStore } from "../store/useSyncStore";
import { ProfileAvatar, resolvePeerAvatarId } from "./ui/ProfileAvatar";

interface EpisodesPanelProps {
  onSelectEpisode: (index: number) => void;
  onOpenSeasonFolder: () => void;
  onAddEpisodes: () => void;
  onPlayQueueItem?: (id: string) => void;
  onAddToQueue?: () => void;
  onClose?: () => void;
}

export const EpisodesPanel = memo(function EpisodesPanel({
  onSelectEpisode,
  onOpenSeasonFolder,
  onAddEpisodes,
  onPlayQueueItem,
  onAddToQueue,
  onClose,
}: EpisodesPanelProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const items = usePlaylistStore((s) => s.items);
  const currentIndex = usePlaylistStore((s) => s.currentIndex);
  const folderName = usePlaylistStore((s) => s.folderName);
  const autoPlayNext = usePlaylistStore((s) => s.autoPlayNext);
  const followPartyEpisode = usePlaylistStore((s) => s.followPartyEpisode);
  const queue = usePlaylistStore((s) => s.queue);
  const removeFromQueue = usePlaylistStore((s) => s.removeFromQueue);
  const moveQueueItem = usePlaylistStore((s) => s.moveQueueItem);
  const clearQueue = usePlaylistStore((s) => s.clearQueue);
  const setAutoPlayNext = usePlaylistStore((s) => s.setAutoPlayNext);
  const setFollowPartyEpisode = usePlaylistStore((s) => s.setFollowPartyEpisode);

  const paused = usePlayerStore((s) => s.paused);
  const loaded = usePlayerStore((s) => s.loaded);
  const liveProgressPct = usePlayerStore((s) =>
    s.loaded && s.durationSecs > 0
      ? Math.min(98, Math.max(4, Math.round((s.positionSecs / s.durationSecs) * 100)))
      : 0,
  );

  const roomCode = useAppStore((s) => s.roomCode);
  const username = useAppStore((s) => s.username);
  const avatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const trackWatchedEpisodes = useAppStore((s) => s.trackWatchedEpisodes);
  const durationSecs = usePlayerStore((s) => s.durationSecs);
  const syncStatus = useSyncStore((s) => s.status);
  const participants = useSyncStore((s) => s.participants);
  const effectiveUsername = resolveEffectiveUsername(syncStatus, username);

  const seriesMap = useSeriesProgressStore((s) => s.series);
  const markWatched = useSeriesProgressStore((s) => s.markWatched);
  const markAllAboveWatched = useSeriesProgressStore((s) => s.markAllAboveWatched);
  const upsertSeries = useSeriesProgressStore((s) => s.upsertSeries);
  const resumeEntries = useResumeStore((s) => s.entries);
  const personalByMediaId = useRatingStore((s) => s.personalByMediaId);
  const partyByMediaId = useRatingStore((s) => s.partyByMediaId);

  const [breakdownPopover, setBreakdownPopover] = useState<{
    x: number;
    y: number;
    title: string;
    fileName: string;
    summary: PartyEpisodeRatingSummary;
    officialScore: number | null;
    personalScore: number | null;
  } | null>(null);
  const breakdownRef = useRef<HTMLDivElement | null>(null);
  const breakdownPresence = usePresencePayload(breakdownPopover, 170);

  useEffect(() => {
    if (!breakdownPopover) return;
    const onPointerDown = (e: PointerEvent) => {
      if (breakdownRef.current && !breakdownRef.current.contains(e.target as Node)) {
        setBreakdownPopover(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setBreakdownPopover(null);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [breakdownPopover]);

  const ratingShowTitle = useMemo(
    () => deriveShowTitleForRatings(folderName, items[0]?.fileName),
    [folderName, items],
  );
  const [officialRatings, setOfficialRatings] = useState<ShowOfficialRatings | null>(() =>
    ratingShowTitle ? (getCachedShowRatings(ratingShowTitle) ?? null) : null,
  );

  useEffect(() => {
    if (!ratingShowTitle) {
      setOfficialRatings(null);
      return;
    }
    const cached = getCachedShowRatings(ratingShowTitle);
    if (cached) {
      setOfficialRatings(cached);
      return;
    }
    const ac = new AbortController();
    void fetchShowOfficialRatings(ratingShowTitle, ac.signal).then((res) => {
      if (!ac.signal.aborted && res) {
        setOfficialRatings(res);
      }
    });
    return () => ac.abort();
  }, [ratingShowTitle]);

  const seriesFolderPath = items.length > 0 ? extractParentFolderPath(items[0].path) : "";
  const isSeriesPlaylist = isLikelySeriesPlaylist(items, folderName);
  const seriesKey =
    isSeriesPlaylist && seriesFolderPath ? buildSeriesKey(seriesFolderPath) : "";
  const watchedSet = new Set(seriesKey && seriesMap[seriesKey] ? seriesMap[seriesKey].watchedKeys : []);

  const [epContextMenu, setEpContextMenu] = useState<{
    x: number;
    y: number;
    index: number;
  } | null>(null);

  const activeItemRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const prevIndexRef = useRef<number>(currentIndex);
  const [indicator, setIndicator] = useState<{ top: number; height: number; visible: boolean }>({
    top: 0,
    height: 0,
    visible: false,
  });
  const [morphing, setMorphing] = useState(false);
  const cleanFolderTitle = formatSeasonFolderTitle(folderName);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const measure = () => {
      const btn = activeItemRef.current;
      if (!btn || currentIndex < 0) {
        setIndicator((prev) => ({ ...prev, visible: false }));
        return;
      }
      setIndicator({
        top: btn.offsetTop,
        height: btn.offsetHeight,
        visible: true,
      });
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(track);
    return () => {
      ro?.disconnect();
    };
  }, [currentIndex, items]);

  useEffect(() => {
    if (prevIndexRef.current !== currentIndex && prevIndexRef.current >= 0 && currentIndex >= 0) {
      setMorphing(true);
      const timer = window.setTimeout(() => setMorphing(false), 210);
      prevIndexRef.current = currentIndex;
      return () => window.clearTimeout(timer);
    }
    prevIndexRef.current = currentIndex;
  }, [currentIndex]);

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [currentIndex]);

  return (
    <div dir={dir} className="flex flex-col flex-1 min-h-0 gap-2.5">
      {/* Minimal Header */}
      <div className="flex items-start justify-between gap-2 shrink-0 px-0.5">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-white truncate">
            {cleanFolderTitle}
          </div>
          <div className="text-[11px] text-secondary num">
            {currentIndex >= 0 && items.length > 0
              ? (isAr ? `الحلقة ${currentIndex + 1} من ${items.length}` : `Episode ${currentIndex + 1} of ${items.length}`)
              : isAr
                ? formatPlural(locale, items.length, {
                    zero: "لا توجد حلقات",
                    one: "حلقة واحدة",
                    two: "حلقتان",
                    few: "{count} حلقات",
                    many: "{count} حلقة",
                    other: "{count} حلقة",
                  })
                : `${items.length} ${items.length === 1 ? "Episode" : "Episodes"}`}
          </div>
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? "إغلاق قائمة الحلقات" : "Close episodes list"}
            title={isAr ? "إغلاق الحلقات (Esc)" : "Close episodes (Esc)"}
            className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer shrink-0"
          >
            <AppCloseIcon size={14} />
          </button>
        )}
      </div>

      {/* Compact Controls */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => setAutoPlayNext(!autoPlayNext)}
          aria-pressed={autoPlayNext}
          data-active={autoPlayNext ? "true" : "false"}
          title={
            isAr
              ? "الانتقال تلقائياً إلى الحلقة التالية عند انتهاء الحلقة الحالية"
              : "Automatically advance to the next episode when the current one finishes"
          }
          className={`ep-toggle-pill ep-press h-6.5 pl-2 pr-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium cursor-pointer ${
            autoPlayNext ? "text-white" : "text-secondary hover:text-white"
          }`}
        >
          <PlayerAutoNextIcon
            active={autoPlayNext}
            size={16}
            className="shrink-0"
          />
          <span>{isAr ? "التالي تلقائياً" : "Auto-Next"}</span>
        </button>

        {roomCode && (
          <button
            type="button"
            onClick={() => setFollowPartyEpisode(!followPartyEpisode)}
            aria-pressed={followPartyEpisode}
            data-active={followPartyEpisode ? "true" : "false"}
            title={
              isAr
                ? "متابعة الحلقة تلقائياً عند تغييرها في غرفة المشاهدة"
                : "Automatically follow when the Watch Party switches episodes"
            }
            className={`ep-toggle-pill ep-press h-6.5 pl-2 pr-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium cursor-pointer ${
              followPartyEpisode ? "text-white" : "text-secondary hover:text-white"
            }`}
          >
            <PlayerFollowIcon
              active={followPartyEpisode}
              size={16}
              className="shrink-0"
            />
            <span>{isAr ? "متابعة الغرفة" : "Follow"}</span>
          </button>
        )}

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenSeasonFolder}
            title={isAr ? "تغيير مجلد الموسم" : "Change season folder"}
            aria-label={isAr ? "تغيير مجلد الموسم" : "Change season folder"}
            className="ep-bar-icon-btn h-6.5 w-6.5 rounded-full text-secondary hover:text-white flex items-center justify-center cursor-pointer"
          >
            <AppFolderIcon size={14} />
          </button>
          <button
            type="button"
            onClick={onAddEpisodes}
            title={isAr ? "إضافة ملفات حلقات" : "Add episode files"}
            aria-label={isAr ? "إضافة ملفات حلقات" : "Add episode files"}
            className="ep-bar-icon-btn h-6.5 w-6.5 rounded-full text-secondary hover:text-white flex items-center justify-center cursor-pointer"
          >
            <AppPlusIcon size={14} />
          </button>
        </div>
      </div>

      {/* Clean Minimal Vertical Episode List */}
      <div className="ep-menu-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden -mx-2 px-2 pt-0.5 pb-3 pr-2.5">
        <div ref={trackRef} className="relative space-y-1 pb-1">
          {indicator.height > 0 && (
            <span
              aria-hidden="true"
              data-morphing={morphing ? "true" : undefined}
              className={`ep-episode-droplet pointer-events-none absolute inset-x-0 top-0 rounded-[14px] ${
                indicator.visible ? "opacity-100" : "opacity-0"
              }`}
              style={{
                height: `${indicator.height}px`,
                transform: `translateY(${indicator.top}px)${
                  morphing ? " scaleY(1.045) scaleX(0.985)" : ""
                }`,
              }}
            />
          )}
          {items.map((item, idx) => {
            const active = idx === currentIndex;
            const display = formatDisplayMediaTitle(item.fileName);
            const epTitle = display.title || item.cleanTitle;
            const epNum = String(item.episode ?? idx + 1).padStart(2, "0");
            const epKey = buildEpisodeKey(item);
            const isWatched = trackWatchedEpisodes && watchedSet.has(epKey);
            const namePrefix = `${item.fileName.trim().toLowerCase()}::`;
            const resumeMatch = Object.entries(resumeEntries).find(([k]) =>
              k.startsWith(namePrefix),
            )?.[1];
            const savedPct =
              !isWatched && resumeMatch && resumeMatch.durationSecs > 0
                ? Math.min(95, Math.max(4, Math.round((resumeMatch.positionSecs / resumeMatch.durationSecs) * 100)))
                : 0;
            const progressPct = active && liveProgressPct > 0 ? liveProgressPct : savedPct;
            const peersHere = roomCode
              ? participants.filter(
                  (p) => matchPeerEpisodeInPlaylist(p.fileName, [item]) === 0,
                )
              : [];

            return (
              <div
                key={item.path}
                ref={active ? activeItemRef : undefined}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setEpContextMenu({ x: e.clientX, y: e.clientY, index: idx });
                }}
                data-droplet={active && indicator.visible ? "true" : undefined}
                title={`${item.cleanTitle}${
                  item.subtitlePath
                    ? isAr
                      ? " (ترجمة مرفقة جاهزة)"
                      : " (Paired subtitle ready)"
                    : ""
                }`}
                className={`group relative z-10 w-full rounded-[14px] px-2.5 py-2 text-start flex items-center gap-3 ep-menu-row overflow-hidden ${
                  active
                    ? "ep-episode-active text-white"
                    : isWatched
                      ? "hover:bg-white/[0.055] border border-transparent text-muted opacity-65 hover:opacity-100 hover:text-white"
                      : "hover:bg-white/[0.055] border border-transparent text-secondary hover:text-white"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (idx !== currentIndex) {
                      playSoundCue("episodeChanged", { moviePlaying: loaded && !paused });
                    }
                    onSelectEpisode(idx);
                  }}
                  aria-current={active ? "true" : undefined}
                  className="ep-press min-w-0 flex-1 flex items-center gap-3 text-start cursor-pointer rounded-[10px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
                >
                  {/* Crystal episode number jewel or live equalizer */}
                  <div
                    className={`w-7 h-7 rounded-[10px] shrink-0 flex items-center justify-center text-[11px] num transition-colors duration-200 ${
                      active
                        ? "ep-episode-index-active font-semibold text-white"
                        : "font-semibold text-white/85 group-hover:text-white group-hover:bg-white/[0.06]"
                    }`}
                  >
                    {active && loaded && !paused ? (
                      <span className="flex items-end gap-0.5 h-3" aria-hidden="true">
                        <span className="ep-eq-bar w-0.5 h-3 rounded-full bg-white/90" />
                        <span
                          className="ep-eq-bar w-0.5 h-2 rounded-full bg-white/90"
                          style={{ animationDelay: "180ms" }}
                        />
                        <span
                          className="ep-eq-bar w-0.5 h-2.5 rounded-full bg-white/90"
                          style={{ animationDelay: "340ms" }}
                        />
                      </span>
                    ) : (
                      <span>{epNum}</span>
                    )}
                  </div>

                  {/* Clean episode title + subtitle & watch progress */}
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <div
                      className={`text-[12.5px] leading-snug truncate ${
                        active ? "text-white font-semibold" : "font-medium text-primary/90 group-hover:text-white"
                      }`}
                    >
                      {epTitle}
                    </div>

                    {(item.subtitlePath || progressPct > 0) && (
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 mt-0.5 min-w-0 text-[10.5px] leading-none">
                        {item.subtitlePath && (
                          <span className="inline-flex items-center gap-1 text-white/50 shrink-0">
                            <PlayerCaptionsIcon size={11} />
                            <span>{isAr ? "ترجمة" : "Sub"}</span>
                          </span>
                        )}
                        {item.subtitlePath && progressPct > 0 && (
                          <span aria-hidden="true" className="text-white/25">·</span>
                        )}
                        {progressPct > 0 && (
                          <span
                            title={isAr ? `تمت مشاهدة ${progressPct}%` : `${progressPct}% watched`}
                            className="inline-flex items-center w-8 shrink-0"
                          >
                            <span
                              aria-hidden="true"
                              className="ep-episode-progress-track w-full"
                            >
                              <span
                                className="ep-episode-progress-fill block"
                                style={{ width: `${progressPct}%` }}
                              />
                            </span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </button>

                {/* Right-aligned square Liquid Glass ratings + peer avatars + badge */}
                <div className="shrink-0 flex items-center gap-1.5">
                  {(() => {
                    const badgeKey =
                      item.episodeBadge || buildEpisodeBadgeKey(item.season, item.episode);
                    const officialScore =
                      badgeKey && officialRatings?.episodes[badgeKey]
                        ? officialRatings.episodes[badgeKey]
                        : null;
                    const mediaId = buildEpisodeRatingId(item.fileName);
                    const rawPersonalScore = mediaId ? personalByMediaId[mediaId]?.score ?? null : null;
                    const personalScore =
                      rawPersonalScore !== null && rawPersonalScore > 0 ? rawPersonalScore : null;
                    const personalHearted = mediaId ? Boolean(personalByMediaId[mediaId]?.hearted) : false;
                    const partySummary = mediaId ? partyByMediaId[mediaId] ?? null : null;
                    const anyPartyHearted = Boolean(
                      personalHearted || partySummary?.voters.some((v) => Boolean(v.hearted)),
                    );
                    const isSoloSelfVote = Boolean(
                      partySummary &&
                        partySummary.totalVotes === 1 &&
                        partySummary.voters[0]?.username.trim().toLowerCase() ===
                          effectiveUsername.trim().toLowerCase(),
                    );
                    const hasPartyVotes = Boolean(
                      partySummary && partySummary.totalVotes > 0 && !isSoloSelfVote,
                    );
                    const hasUserOrPartyRating = hasPartyVotes || personalScore !== null;

                    const openEpisodeRating = () => {
                      const key =
                        (active && durationSecs >= 30
                          ? buildRatingKey(item.fileName, durationSecs)
                          : null) ??
                        buildRatingKey(item.fileName, 1800) ??
                        mediaId ??
                        item.fileName;
                      useRatingStore.getState().reopenForKey(key, epTitle, item.fileName, {
                        username: effectiveUsername,
                        avatarId,
                      });
                      onClose?.();
                    };

                    const openBreakdown = (target: HTMLElement) => {
                      if (!partySummary) return;
                      const rect = target.getBoundingClientRect();
                      const panelRect = trackRef.current
                        ?.closest('[data-glass-region="true"]')
                        ?.getBoundingClientRect();
                      const popW = 244;
                      const preferredX =
                        panelRect && panelRect.left - popW - 10 >= 12
                          ? panelRect.left - popW - 10
                          : rect.left;
                      setBreakdownPopover({
                        x: preferredX,
                        y: panelRect ? Math.max(panelRect.top, rect.top - 18) : rect.bottom + 6,
                        title: epTitle,
                        fileName: item.fileName,
                        summary: partySummary,
                        officialScore,
                        personalScore,
                      });
                    };

                    return (
                      <>
                        {hasPartyVotes && partySummary && (
                          <GlassHoverTip
                            label={
                              isAr
                                ? `متوسط الغرفة ${partySummary.average.toFixed(1)}/10`
                                : `Room avg ${partySummary.average.toFixed(1)}/10`
                            }
                            detail={[
                              personalScore !== null
                                ? isAr
                                  ? `تقييمك: ${formatRatingScore(personalScore)}`
                                  : `Your vote: ${formatRatingScore(personalScore)}`
                                : isAr
                                  ? "اضغط للتقييم أو عرض الأصوات"
                                  : "Click to rate or view votes",
                              isAr
                                ? formatPlural(locale, partySummary.totalVotes, {
                                    one: "تصويت واحد",
                                    two: "تصويتان",
                                    few: "{count} تصويتات",
                                    many: "{count} تصويتاً",
                                    other: "{count} تصويت",
                                  })
                                : `${partySummary.totalVotes} ${partySummary.totalVotes === 1 ? "vote" : "votes"}`,
                            ].join(" · ")}
                            accent="host"
                            className="inline-flex items-center shrink-0"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openBreakdown(e.currentTarget as HTMLElement);
                              }}
                              className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-amber-300 hover:text-amber-200 num cursor-pointer transition-colors"
                            >
                              {anyPartyHearted ? (
                                <PlayerRatingHeartIcon size={9.5} active />
                              ) : (
                                <PlayerRatingStarIcon size={9.5} active tone="gold" />
                              )}
                              <span>{partySummary.average.toFixed(1)}</span>
                            </button>
                          </GlassHoverTip>
                        )}
                        {(personalScore !== null || personalHearted) && (
                          <GlassHoverTip
                            label={
                              personalScore !== null
                                ? isAr
                                  ? `تقييمك: ${formatRatingScore(personalScore)}/10`
                                  : `Your rating: ${formatRatingScore(personalScore)}/10`
                                : isAr
                                  ? "أعجبتك بالقلب"
                                  : "Hearted by you"
                            }
                            detail={isAr ? "اضغط لتعديل التقييم" : "Click to edit rating"}
                            accent="admin"
                            className="inline-flex items-center shrink-0"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEpisodeRating();
                              }}
                              className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-purple-300 hover:text-purple-200 num cursor-pointer transition-colors"
                            >
                              {personalHearted ? (
                                <PlayerRatingHeartIcon size={9.5} active />
                              ) : (
                                <PlayerRatingStarIcon size={9.5} active tone="personal" />
                              )}
                              {personalScore !== null && <span>{formatRatingScore(personalScore)}</span>}
                            </button>
                          </GlassHoverTip>
                        )}
                        {officialScore !== null && (
                          <GlassHoverTip
                            label={
                              isAr
                                ? `رسمي ${officialScore.toFixed(1)}/10`
                                : `Official ${officialScore.toFixed(1)}/10`
                            }
                            detail={
                              hasUserOrPartyRating
                                ? isAr
                                  ? "تم استبداله بتقييمك"
                                  : "Overridden by your rating"
                                : isAr
                                  ? "اضغط لإضافة تقييمك"
                                  : "Click to add your rating"
                            }
                            accent="host"
                            className="inline-flex items-center shrink-0"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEpisodeRating();
                              }}
                              className={`inline-flex items-center gap-0.5 text-[10.5px] font-medium num cursor-pointer transition-colors ${
                                hasUserOrPartyRating
                                  ? "text-white/35 line-through hover:text-white/60"
                                  : "text-white/55 hover:text-white/85"
                              }`}
                            >
                              {!hasUserOrPartyRating && (
                                <PlayerRatingStarIcon size={9} active tone="gold" />
                              )}
                              <span>{officialScore.toFixed(1)}</span>
                            </button>
                          </GlassHoverTip>
                        )}
                      </>
                    );
                  })()}
                  {peersHere.length > 0 && (
                    <span className="flex items-center -space-x-1">
                      {peersHere.slice(0, 3).map((peer) => (
                        <ProfileAvatar
                          key={peer.username}
                          avatarId={resolvePeerAvatarId(
                            peer.username,
                            effectiveUsername,
                            avatarId,
                            peerAvatars,
                          )}
                          size={16}
                          className="ring-1 ring-white/25"
                        />
                      ))}
                    </span>
                  )}
                  {item.episodeBadge && (
                    <span
                      className={`num ${
                        active
                          ? "ep-episode-badge-active px-2 py-0.5 rounded-full text-[10px] font-semibold tracking-wide text-white/95"
                          : "px-1 text-[10.5px] font-medium text-white/45 group-hover:text-white/75"
                      }`}
                    >
                      {item.episodeBadge}
                    </span>
                  )}
                  {trackWatchedEpisodes && seriesKey && (
                    <GlassHoverTip
                      label={
                        isWatched
                          ? isAr
                            ? "تمت المشاهدة"
                            : "Watched"
                          : isAr
                            ? "تعيين كمُشاهد"
                            : "Mark as watched"
                      }
                      detail={isWatched ? (isAr ? "اضغط لإلغاء التحديد" : "Click to unmark") : undefined}
                    >
                      <button
                        type="button"
                        aria-label={
                          isWatched
                            ? isAr
                              ? "تعيين كغير مُشاهد"
                              : "Mark unwatched"
                            : isAr
                              ? "تعيين كمُشاهد"
                              : "Mark watched"
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          upsertSeries({
                            folderPath: seriesFolderPath,
                            folderName: cleanFolderTitle,
                            totalEpisodes: items.length,
                          });
                          markWatched(seriesKey, epKey, !isWatched);
                        }}
                        className={`w-5 h-5 rounded-full flex items-center justify-center transition-opacity cursor-pointer ${
                          isWatched
                            ? "opacity-100"
                            : "text-white/55 hover:text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        }`}
                      >
                        <PlayerWatchedCheckIcon watched={isWatched} size={16} />
                      </button>
                    </GlassHoverTip>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {(queue.length > 0 || onAddToQueue) && (
          <div className="pt-2 space-y-1.5">
            <div className="px-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-white/45">
                {isAr ? "قائمة الانتظار" : "Up Next Queue"} {queue.length > 0 ? `(${queue.length})` : ""}
              </span>
              <div className="flex items-center gap-1">
                {onAddToQueue && (
                  <button
                    type="button"
                    onClick={onAddToQueue}
                    className="ep-bar-pill ep-press px-2 py-0.5 rounded-full text-[10px] font-medium text-secondary hover:text-white cursor-pointer"
                  >
                    {isAr ? "+ إضافة" : "+ Add"}
                  </button>
                )}
                {queue.length > 0 && (
                  <button
                    type="button"
                    onClick={clearQueue}
                    className="ep-bar-pill ep-press px-2 py-0.5 rounded-full text-[10px] font-medium text-muted hover:text-bad cursor-pointer"
                  >
                    {isAr ? "مسح" : "Clear"}
                  </button>
                )}
              </div>
            </div>
            {queue.length > 0 && (
              <div className="space-y-1">
                {queue.map((qItem, qIdx) => {
                  const qTitle = formatDisplayMediaTitle(qItem.fileName).title || qItem.fileName;
                  return (
                    <div
                      key={qItem.id}
                      className="ep-menu-row rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs group"
                    >
                      <button
                        type="button"
                        onClick={() => onPlayQueueItem?.(qItem.id)}
                        title={isAr ? `تشغيل ${qItem.fileName}` : `Play ${qItem.fileName}`}
                        className="flex-1 min-w-0 text-start truncate text-[11.5px] font-medium text-primary/90 hover:text-white cursor-pointer"
                      >
                        {qTitle}
                      </button>
                      <div className="flex items-center gap-0.5 shrink-0 opacity-75 group-hover:opacity-100">
                        <button
                          type="button"
                          disabled={qIdx === 0}
                          onClick={() => moveQueueItem(qItem.id, -1)}
                          aria-label={isAr ? `تحريك ${qTitle} للأعلى` : `Move ${qTitle} up`}
                          title={isAr ? "تحريك للأعلى" : "Move up"}
                          className="ep-press p-1 rounded-md text-muted hover:text-white hover:bg-white/[0.08] disabled:opacity-30 cursor-pointer"
                        >
                          <AppChevronIcon direction="up" size={12} />
                        </button>
                        <button
                          type="button"
                          disabled={qIdx === queue.length - 1}
                          onClick={() => moveQueueItem(qItem.id, 1)}
                          aria-label={isAr ? `تحريك ${qTitle} للأسفل` : `Move ${qTitle} down`}
                          title={isAr ? "تحريك للأسفل" : "Move down"}
                          className="ep-press p-1 rounded-md text-muted hover:text-white hover:bg-white/[0.08] disabled:opacity-30 cursor-pointer"
                        >
                          <AppChevronIcon direction="down" size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeFromQueue(qItem.id)}
                          aria-label={isAr ? `إزالة ${qTitle} من قائمة الانتظار` : `Remove ${qTitle} from queue`}
                          title={isAr ? "إزالة من قائمة الانتظار" : "Remove from queue"}
                          className="ep-press p-1 rounded-md text-muted hover:text-bad hover:bg-white/[0.08] cursor-pointer"
                        >
                          <AppCloseIcon size={11} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {epContextMenu && items[epContextMenu.index] && (
        <ContextMenu
          position={{ x: epContextMenu.x, y: epContextMenu.y }}
          entries={((): ContextMenuEntry[] => {
            const targetIdx = epContextMenu.index;
            const targetItem = items[targetIdx];
            const targetKey = buildEpisodeKey(targetItem);
            const targetWatched = watchedSet.has(targetKey);
            const targetMediaId = buildEpisodeRatingId(targetItem.fileName);
            const rawTargetPersonalScore = targetMediaId
              ? personalByMediaId[targetMediaId]?.score ?? null
              : null;
            const targetPersonalScore =
              rawTargetPersonalScore !== null && rawTargetPersonalScore > 0
                ? rawTargetPersonalScore
                : null;
            const targetPersonalHearted = targetMediaId
              ? Boolean(personalByMediaId[targetMediaId]?.hearted)
              : false;
            const targetDisplayTitle =
              formatDisplayMediaTitle(targetItem.fileName).title || targetItem.cleanTitle;
            return [
              {
                id: "rate-episode",
                label:
                  targetPersonalScore !== null || targetPersonalHearted
                    ? isAr
                      ? "تعديل تقييم الحلقة…"
                      : "Edit Episode Rating…"
                    : isAr
                      ? "تقييم الحلقة…"
                      : "Rate Episode…",
                badge:
                  targetPersonalScore !== null
                    ? `${targetPersonalHearted ? "♥" : "★"} ${targetPersonalScore}`
                    : targetPersonalHearted
                      ? "♥"
                      : undefined,
                icon: targetPersonalHearted ? (
                  <PlayerRatingHeartIcon size={14} active />
                ) : (
                  <PlayerRatingStarIcon
                    size={14}
                    active={targetPersonalScore !== null}
                    tone={targetPersonalScore !== null ? "personal" : "gold"}
                  />
                ),
                onSelect: () => {
                  const key =
                    (targetIdx === currentIndex && durationSecs >= 30
                      ? buildRatingKey(targetItem.fileName, durationSecs)
                      : null) ??
                    buildRatingKey(targetItem.fileName, 1800) ??
                    targetMediaId ??
                    targetItem.fileName;
                  useRatingStore.getState().reopenForKey(key, targetDisplayTitle, targetItem.fileName, {
                    username: effectiveUsername,
                    avatarId,
                  });
                  onClose?.();
                },
              },
              ...(trackWatchedEpisodes && seriesKey
                ? [
                    {
                      id: "toggle-watched",
                      label: targetWatched
                        ? isAr
                          ? "تعيين كغير مُشاهدة"
                          : "Mark as unwatched"
                        : isAr
                          ? "تعيين كمُشاهدة"
                          : "Mark as watched",
                      icon: <PlayerWatchedCheckIcon watched={!targetWatched} size={14} />,
                      onSelect: () => {
                        const key = upsertSeries({
                          folderPath: seriesFolderPath,
                          folderName: cleanFolderTitle,
                          totalEpisodes: items.length,
                        });
                        if (key) markWatched(key, targetKey, !targetWatched);
                      },
                    },
                    ...(targetIdx > 0
                      ? [
                          {
                            id: "mark-above-watched",
                            label: isAr
                              ? "تعيين كل ما سبق كمُشاهد"
                              : "Mark all above as watched",
                            icon: <PlayerWatchedCheckIcon watched size={14} />,
                            onSelect: () => {
                              const key = upsertSeries({
                                folderPath: seriesFolderPath,
                                folderName: cleanFolderTitle,
                                totalEpisodes: items.length,
                              });
                              if (key) {
                                const aboveKeys = items
                                  .slice(0, targetIdx + 1)
                                  .map((it) => buildEpisodeKey(it));
                                markAllAboveWatched(key, aboveKeys);
                              }
                            },
                          },
                        ]
                      : []),
                  ]
                : []),
            ];
          })()}
          onClose={() => setEpContextMenu(null)}
        />
      )}

      {breakdownPresence.mounted &&
        breakdownPresence.value &&
        typeof document !== "undefined" &&
        createPortal(
          (() => {
            const activeBreakdown = breakdownPresence.value;
            const consensus = computeConsensusBadge(activeBreakdown.summary.voters);
            const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
            const vh = typeof window !== "undefined" ? window.innerHeight : 768;
            const popW = 244;
            const estH = Math.min(300, 110 + activeBreakdown.summary.voters.length * 32);
            const left = Math.max(12, Math.min(vw - popW - 12, activeBreakdown.x));
            const top = Math.max(12, Math.min(vh - estH - 116, activeBreakdown.y));
            const openBreakdownRating = () => {
              const targetMediaId = buildEpisodeRatingId(activeBreakdown.fileName);
              const key =
                buildRatingKey(activeBreakdown.fileName, 1800) ??
                targetMediaId ??
                activeBreakdown.fileName;
              useRatingStore
                .getState()
                .reopenForKey(key, activeBreakdown.title, activeBreakdown.fileName, {
                  username: effectiveUsername,
                  avatarId,
                });
              setBreakdownPopover(null);
              onClose?.();
            };
            return (
              <div
                ref={breakdownRef}
                role="dialog"
                aria-label={isAr ? "تفاصيل تقييم الغرفة" : "Party rating breakdown"}
                style={{
                  left: `${left}px`,
                  top: `${top}px`,
                  width: `${popW}px`,
                  backgroundColor: "rgba(10, 10, 16, 0.97)",
                }}
                className={`ep-glass-submenu fixed z-[80] rounded-2xl p-3 space-y-2.5 text-xs ${
                  breakdownPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[12px] font-semibold text-white truncate">
                      {activeBreakdown.title}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] num">
                      <span className="text-amber-300 font-semibold">
                        {activeBreakdown.summary.average.toFixed(1)}/10
                      </span>
                      <span aria-hidden="true" className="text-white/25">·</span>
                      <span
                        className={
                          consensus.tone === "consensus"
                            ? "text-ok/90 font-medium"
                            : consensus.tone === "split"
                              ? "text-warn/90 font-medium"
                              : "text-secondary"
                        }
                      >
                        {consensus.label}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBreakdownPopover(null)}
                    aria-label={isAr ? "إغلاق تفاصيل التقييم" : "Close rating breakdown"}
                    className="h-5.5 w-5.5 rounded-full flex items-center justify-center text-muted hover:text-white hover:bg-white/[0.08] shrink-0 cursor-pointer"
                  >
                    <AppCloseIcon size={11} />
                  </button>
                </div>

                <div className="ep-menu-scroll max-h-48 overflow-y-auto space-y-1 pr-0.5">
                  {activeBreakdown.summary.voters.map((voter, vIdx) => {
                    const displayName = hideParticipants
                      ? isAr
                        ? `عضو ${vIdx + 1}`
                        : `Member ${vIdx + 1}`
                      : voter.username;
                    const resolvedAvatar = resolvePeerAvatarId(
                      hideParticipants ? `Member ${vIdx + 1}` : voter.username,
                      effectiveUsername,
                      avatarId,
                      hideParticipants ? undefined : peerAvatars,
                      voter.avatarId,
                    );
                    const scorePalette = getRatingScorePalette(voter.score);
                    return (
                      <div
                        key={`${voter.username.toLowerCase()}-${vIdx}`}
                        className="flex items-center gap-2 py-0.5"
                      >
                        <ProfileAvatar avatarId={resolvedAvatar} size={18} className="shrink-0" />
                        <span className="text-[11px] font-medium text-white/90 truncate flex-1 min-w-0">
                          {displayName}
                        </span>
                        <span
                          className="inline-flex items-center gap-1 text-[11.5px] font-semibold num shrink-0"
                          style={{ color: scorePalette.text }}
                        >
                          {formatRatingScore(voter.score)}
                          {voter.hearted && <PlayerRatingHeartIcon size={10} active />}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="pt-0.5 flex items-center justify-between text-[10.5px] text-muted num">
                  <button
                    type="button"
                    onClick={openBreakdownRating}
                    className="text-accent-soft hover:text-white font-medium transition-colors cursor-pointer"
                  >
                    {activeBreakdown.personalScore !== null
                      ? isAr
                        ? `تعديل تقييمك (★ ${activeBreakdown.personalScore})`
                        : `Edit yours (★ ${activeBreakdown.personalScore})`
                      : isAr
                        ? "أضف تقييمك"
                        : "Add your rating"}
                  </button>
                  {activeBreakdown.officialScore !== null && (
                    <span className={activeBreakdown.personalScore !== null ? "line-through text-white/35" : undefined}>
                      {isAr
                        ? `رسمي ${activeBreakdown.officialScore.toFixed(1)}`
                        : `Official ${activeBreakdown.officialScore.toFixed(1)}`}
                    </span>
                  )}
                </div>
              </div>
            );
          })(),
          document.body,
        )}
    </div>
  );
});
