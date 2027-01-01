import {
  AppChevronIcon,
  AppCloseIcon,
  AppFolderIcon,
  AppHeartIcon,
  AppPlusIcon,
  AppQueueAddIcon,
  AppRatingsStarIcon,
  AppResetIcon,
} from "./ui/AppIcons";
import { ContextMenu, type ContextMenuEntry } from "./ui/ContextMenu";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import {
  PlayerAutoNextIcon,
  PlayerCaptionsIcon,
  PlayerFollowIcon,
  PlayerPauseIcon,
  PlayerPlayIcon,
  PlayerWatchedCheckIcon,
} from "./ui/PlayerIcons";
import { SegmentedTabs } from "./ui/SegmentedTabs";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  buildEpisodeBadgeKey,
  deriveShowTitleForRatings,
  fetchShowOfficialRatings,
  getCachedShowRatings,
  getSeasonCatalogEpisodes,
  type SeasonCatalogEpisode,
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
  type PlaylistItem,
} from "../lib/playlist";
import {
  buildEpisodeKey,
  buildSeriesKey,
  extractParentFolderPath,
  isGenericMediaBucketFolder,
  isLikelySeriesPlaylist,
} from "../lib/seriesProgress";
import { resolveEffectiveUsername } from "../lib/syncController";
import { usePresencePayload } from "../lib/useAnimatedPresence";
import { getOpenChatSidebarLeftEdge, POPOVER_SIDEBAR_GAP } from "../lib/watchRoomLayout";
import { useAppStore } from "../store/useAppStore";
import { requestConfirm } from "../store/useConfirmStore";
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
  onRescanFolder?: () => void;
  onPlayQueueItem?: (id: string) => void;
  onAddToQueue?: () => void;
  onClose?: () => void;
}

function normalizeTitleForCompare(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^the\s+/i, "")
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .trim();
}

function resolveEpisodeTitle(
  item: PlaylistItem,
  idx: number,
  officialRatings: ShowOfficialRatings | null,
  showTitleNorm: string,
  isAr: boolean,
): string {
  const parsed = formatDisplayMediaTitle(item.fileName);
  if (parsed.subtitle && parsed.title.trim()) {
    return parsed.title.trim();
  }
  const badgeKey = item.episodeBadge || buildEpisodeBadgeKey(item.season, item.episode);
  const officialTitle = badgeKey ? officialRatings?.episodeTitles?.[badgeKey]?.trim() : undefined;
  if (officialTitle) {
    return officialTitle;
  }
  const candidate = (parsed.title || item.cleanTitle || "").trim();
  if (
    item.episode !== null &&
    showTitleNorm &&
    normalizeTitleForCompare(candidate) === showTitleNorm
  ) {
    return isAr ? `الحلقة ${item.episode}` : `Episode ${item.episode}`;
  }
  return candidate || (isAr ? `الحلقة ${idx + 1}` : `Episode ${idx + 1}`);
}

function formatShortAirdate(isoDate: string | null, isAr: boolean): string {
  if (!isoDate) return "";
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return isoDate;
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const diffDays = Math.round((ms - todayUtc) / 86_400_000);
  if (diffDays === 0) return isAr ? "اليوم" : "Today";
  if (diffDays === 1) return isAr ? "غداً" : "Tomorrow";
  if (diffDays > 1 && diffDays <= 10) {
    return isAr
      ? formatPlural("ar", diffDays, {
          one: "غداً",
          two: "بعد يومين",
          few: "بعد {count} أيام",
          many: "بعد {count} يوماً",
          other: "بعد {count} يوم",
        })
      : `In ${diffDays} days`;
  }
  try {
    return new Intl.DateTimeFormat(isAr ? "ar-EG" : "en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(ms));
  } catch {
    return isoDate;
  }
}

export const EpisodesPanel = memo(function EpisodesPanel({
  onSelectEpisode,
  onOpenSeasonFolder,
  onAddEpisodes,
  onRescanFolder,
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
  const durationSecs = usePlayerStore((s) => s.durationSecs);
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

  const [activeView, setActiveView] = useState<"episodes" | "queue">("episodes");
  const [failedStills, setFailedStills] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (queue.length === 0 && activeView === "queue") {
      setActiveView("episodes");
    }
  }, [queue.length, activeView]);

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
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setBreakdownPopover(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [breakdownPopover]);

  const ratingShowTitle = useMemo(
    () => deriveShowTitleForRatings(folderName, items[0]?.fileName),
    [folderName, items],
  );
  const showTitleNorm = useMemo(
    () => normalizeTitleForCompare(ratingShowTitle),
    [ratingShowTitle],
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
    }
    if (cached && cached.episodeStills && cached.episodeAirdates) {
      return;
    }
    const ac = new AbortController();
    void fetchShowOfficialRatings(ratingShowTitle, ac.signal, { requireStills: true }).then((res) => {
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
  const watchedSet = useMemo(
    () => new Set(seriesKey && seriesMap[seriesKey] ? seriesMap[seriesKey].watchedKeys : []),
    [seriesKey, seriesMap],
  );
  const watchedCount = useMemo(() => {
    if (!trackWatchedEpisodes || !seriesKey) return 0;
    let count = 0;
    for (const it of items) {
      if (watchedSet.has(buildEpisodeKey(it))) count += 1;
    }
    return count;
  }, [trackWatchedEpisodes, seriesKey, items, watchedSet]);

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
  const seasonSplit = /^(.+?)\s*·\s*Season\s*(\d+)$/i.exec(cleanFolderTitle);
  const preferShowTitle =
    Boolean(ratingShowTitle) &&
    (!folderName ||
      isGenericMediaBucketFolder(folderName) ||
      cleanFolderTitle === "Season Queue" ||
      items.length === 1);
  const headerTitle = preferShowTitle
    ? ratingShowTitle
    : seasonSplit
      ? seasonSplit[1].trim()
      : cleanFolderTitle;
  const derivedSeason =
    seasonSplit?.[2] ?? (typeof items[0]?.season === "number" ? String(items[0].season) : null);
  const seasonMeta = derivedSeason
    ? isAr
      ? `الموسم ${derivedSeason}`
      : `Season ${derivedSeason}`
    : null;

  const activeSeasonNum =
    items[currentIndex]?.season ??
    items[0]?.season ??
    (derivedSeason ? Number(derivedSeason) : null);
  const catalogMissingEpisodes = useMemo<SeasonCatalogEpisode[]>(() => {
    if (!activeSeasonNum || activeSeasonNum <= 0) return [];
    const catalog = getSeasonCatalogEpisodes(officialRatings, activeSeasonNum);
    if (catalog.length === 0) return [];
    const localBadges = new Set<string>();
    for (const it of items) {
      const bk = it.episodeBadge || buildEpisodeBadgeKey(it.season, it.episode);
      if (bk) localBadges.add(bk);
    }
    return catalog.filter((ep) => !localBadges.has(ep.badgeKey));
  }, [activeSeasonNum, officialRatings, items]);

  const mergedRows = useMemo(() => {
    type Row =
      | { kind: "local"; item: PlaylistItem; idx: number; season: number; episode: number }
      | { kind: "catalog"; ep: SeasonCatalogEpisode; season: number; episode: number };
    const rows: Row[] = items.map((item, idx) => ({
      kind: "local",
      item,
      idx,
      season: item.season ?? activeSeasonNum ?? 999,
      episode: item.episode ?? idx + 1,
    }));
    const allMatchSeason =
      Boolean(activeSeasonNum) &&
      items.every((it) => it.season === null || it.season === activeSeasonNum);
    for (const ep of catalogMissingEpisodes) {
      rows.push({ kind: "catalog", ep, season: ep.season, episode: ep.episode });
    }
    if (allMatchSeason) {
      rows.sort((a, b) => {
        if (a.season !== b.season) return a.season - b.season;
        if (a.episode !== b.episode) return a.episode - b.episode;
        return a.kind === "local" ? -1 : 1;
      });
    }
    return rows;
  }, [items, catalogMissingEpisodes, activeSeasonNum]);

  useLayoutEffect(() => {
    if (activeView !== "episodes") return;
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
  }, [currentIndex, items, activeView]);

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
    if (activeView === "episodes") {
      activeItemRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [currentIndex, activeView]);

  const progressLabel =
    currentIndex >= 0 && items.length > 0
      ? `${currentIndex + 1} / ${items.length}`
      : isAr
        ? formatPlural(locale, items.length, {
            zero: "لا توجد حلقات",
            one: "حلقة واحدة",
            two: "حلقتان",
            few: "{count} حلقات",
            many: "{count} حلقة",
            other: "{count} حلقة",
          })
        : `${items.length} ${items.length === 1 ? "Episode" : "Episodes"}`;

  return (
    <div dir={dir} className="flex flex-col flex-1 min-h-0 gap-3">
      {/* Editorial Cinema Header */}
      <div className="flex items-start justify-between gap-2.5 shrink-0 px-1 pt-0.5">
        <div className="min-w-0 flex-1">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.09em] text-violet-200/70 flex flex-wrap items-center gap-1.5 num">
            {seasonMeta && (
              <>
                <span>{seasonMeta}</span>
                <span aria-hidden="true" className="text-white/20">·</span>
              </>
            )}
            <span className="text-white/55">{progressLabel}</span>
            {isSeriesPlaylist && trackWatchedEpisodes && watchedCount > 0 && (
              <>
                <span aria-hidden="true" className="text-white/20">·</span>
                <span className="text-white/45 normal-case tracking-normal font-medium">
                  {isAr
                    ? formatPlural("ar", watchedCount, {
                        one: "حلقة مُشاهدة",
                        two: "حلقتان مُشاهدتان",
                        few: "{count} حلقات مُشاهدة",
                        many: "{count} حلقة مُشاهدة",
                        other: "{count} حلقة مُشاهدة",
                      })
                    : `${watchedCount} watched`}
                </span>
              </>
            )}
            {officialRatings?.showRating && (
              <>
                <span aria-hidden="true" className="text-white/20">·</span>
                <span
                  dir="ltr"
                  className="inline-flex items-center gap-1 text-amber-200/90 font-semibold"
                  style={{ filter: "drop-shadow(0 0 6px rgba(251, 191, 36, 0.25))" }}
                >
                  <AppRatingsStarIcon size={12} className="text-amber-300 shrink-0 -translate-y-[1px]" />
                  <span>{officialRatings.showRating.toFixed(1)}</span>
                </span>
              </>
            )}
          </div>
          <div dir="auto" className="text-[15px] font-semibold tracking-[-0.018em] text-white truncate leading-tight mt-0.5 rtl:text-right">
            {headerTitle}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onRescanFolder && items.length > 0 && (
            <GlassHoverTip
              label={
                isAr ? "تحديث حلقات المجلد" : "Rescan folder for new episodes"
              }
            >
              <button
                type="button"
                onClick={onRescanFolder}
                aria-label={
                  isAr ? "تحديث حلقات المجلد" : "Rescan folder for new episodes"
                }
                className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-white/60 hover:text-white cursor-pointer"
              >
                <AppResetIcon size={13.5} />
              </button>
            </GlassHoverTip>
          )}
          <GlassHoverTip label={isAr ? "تغيير مجلد الموسم" : "Change season folder"}>
            <button
              type="button"
              onClick={onOpenSeasonFolder}
              aria-label={isAr ? "تغيير مجلد الموسم" : "Change season folder"}
              className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-white/60 hover:text-white cursor-pointer"
            >
              <AppFolderIcon size={14} />
            </button>
          </GlassHoverTip>
          <GlassHoverTip label={isAr ? "إضافة ملفات حلقات" : "Add episode files"}>
            <button
              type="button"
              onClick={onAddEpisodes}
              aria-label={isAr ? "إضافة ملفات حلقات" : "Add episode files"}
              className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-white/60 hover:text-white cursor-pointer"
            >
              <AppPlusIcon size={14} />
            </button>
          </GlassHoverTip>
          {onClose && (
            <GlassHoverTip label={isAr ? "إغلاق الحلقات" : "Close episodes"} detail="Esc">
              <button
                type="button"
                onClick={onClose}
                aria-label={isAr ? "إغلاق قائمة الحلقات" : "Close episodes list"}
                className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-white/50 hover:text-white cursor-pointer"
              >
                <AppCloseIcon size={13.5} />
              </button>
            </GlassHoverTip>
          )}
        </div>
      </div>

      {/* Liquid Glass Queue Switcher (only when queue has items) */}
      {queue.length > 0 && (
        <div className="shrink-0 px-0.5">
          <SegmentedTabs<"episodes" | "queue">
            ariaLabel={isAr ? "عرض الحلقات أو قائمة الانتظار" : "Switch between episodes and queue"}
            variant="tray"
            size="xs"
            fullWidth
            value={activeView}
            onChange={setActiveView}
            items={[
              {
                value: "episodes",
                label: isAr ? "الحلقات" : "Episodes",
                badge: items.length,
              },
              {
                value: "queue",
                label: isAr ? "الانتظار" : "Up Next",
                badge: queue.length,
              },
            ]}
          />
        </div>
      )}

      {/* Cinema Stills Episode Cards */}
      <div className="ep-menu-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden -mx-1.5 px-1.5 py-0.5">
        {activeView === "episodes" ? (
          <div ref={trackRef} className="relative space-y-1.5 pb-1">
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
                    morphing ? " scaleY(1.03) scaleX(0.99)" : ""
                  }`,
                }}
              />
            )}
            {mergedRows.map((row) => {
              if (row.kind === "catalog") {
                const ep = row.ep;
                const epNum = String(ep.episode).padStart(2, "0");
                const epTitle =
                  ep.title || (isAr ? `الحلقة ${ep.episode}` : `Episode ${ep.episode}`);
                const isUpcoming = ep.status === "upcoming";
                const airLabel = formatShortAirdate(ep.airdate, isAr);
                const hasCatalogStill = Boolean(ep.stillUrl && !failedStills[ep.stillUrl]);
                const isWatchedMissing =
                  !isUpcoming && trackWatchedEpisodes && watchedSet.has(ep.badgeKey);

                if (isUpcoming) {
                  return (
                    <div
                      key={`cat:${ep.badgeKey}`}
                      className="relative z-10 w-full rounded-[14px] p-1.5 text-start flex items-center gap-3 opacity-75 select-none"
                    >
                      <div className="ep-episode-still ep-episode-still--upcoming relative w-[96px] h-[54px] rounded-[10px] overflow-hidden shrink-0 flex flex-col items-center justify-center gap-0.5">
                        <span className="text-[16px] font-semibold leading-none tracking-tight text-white/40 num">
                          {epNum}
                        </span>
                        {airLabel && (
                          <span className="max-w-full px-1.5 truncate text-[9.5px] font-medium leading-none text-violet-200/75">
                            {airLabel}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1 flex flex-col justify-center gap-1 overflow-hidden">
                        <div dir="auto" className="text-[13px] leading-snug truncate text-white/70 font-medium rtl:text-right">
                          {epTitle}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] leading-none text-white/45 num truncate">
                          <span className="shrink-0">{ep.badgeKey}</span>
                          {airLabel && (
                            <>
                              <span aria-hidden="true" className="text-white/20">·</span>
                              <span className="truncate">
                                {isAr ? `تُعرض ${airLabel}` : `Airs ${airLabel}`}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }

                return (
                  <GlassHoverTip
                    key={`cat:${ep.badgeKey}`}
                    placement="top"
                    label={isAr ? "غير محمّلة على جهازك" : "Not downloaded on your PC"}
                    detail={
                      isAr
                        ? "اضغط لاختيار الملف أو ضعه في نفس المجلد"
                        : "Click to choose the file or drop it in the same folder"
                    }
                    className="block w-full"
                  >
                    <button
                      type="button"
                      onClick={onAddEpisodes}
                      className="group ep-press relative z-10 w-full rounded-[14px] p-1.5 text-start flex items-center gap-3 ep-menu-row hover:bg-white/[0.05] cursor-pointer overflow-hidden"
                    >
                      <div className="ep-episode-still ep-episode-still--missing relative w-[96px] h-[54px] rounded-[10px] overflow-hidden shrink-0 flex items-center justify-center">
                        {hasCatalogStill && ep.stillUrl ? (
                          <img
                            src={ep.stillUrl}
                            alt=""
                            width={96}
                            height={54}
                            loading="lazy"
                            onError={() =>
                              setFailedStills((prev) =>
                                prev[ep.stillUrl!] ? prev : { ...prev, [ep.stillUrl!]: true },
                              )
                            }
                            className="w-full h-full object-cover grayscale opacity-35 group-hover:opacity-55 transition-opacity duration-200"
                          />
                        ) : (
                          <span className="text-[16px] font-semibold leading-none tracking-tight text-white/30 num">
                            {epNum}
                          </span>
                        )}
                        {hasCatalogStill && (
                          <span className="absolute top-1.5 start-1.5 px-1.5 py-0.5 rounded-[5px] bg-black/55 text-[10px] font-semibold leading-none num text-white/75">
                            {epNum}
                          </span>
                        )}
                        <span
                          aria-hidden="true"
                          className="absolute bottom-1.5 end-1.5 h-4.5 w-4.5 rounded-full bg-black/65 flex items-center justify-center text-white/75 opacity-0 group-hover:opacity-100 transition-opacity duration-200"
                        >
                          <AppPlusIcon size={10} />
                        </span>
                      </div>
                      <div className="min-w-0 flex-1 flex flex-col justify-center gap-1 overflow-hidden">
                        <div dir="auto" className="text-[13px] leading-snug truncate text-white/62 group-hover:text-white/90 font-medium rtl:text-right">
                          {epTitle}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] leading-none text-white/40 num truncate">
                          <span className="shrink-0">{ep.badgeKey}</span>
                          <span aria-hidden="true" className="text-white/20">·</span>
                          <span className="truncate">
                            {isAr ? "غير محمّلة" : "Not on PC"}
                          </span>
                          {ep.rating !== null && (
                            <>
                              <span aria-hidden="true" className="text-white/20">·</span>
                              <span
                                dir="ltr"
                                className="inline-flex items-center gap-0.5 text-amber-200/70 shrink-0"
                              >
                                <AppRatingsStarIcon size={10} className="text-amber-300/70" />
                                <span>{ep.rating.toFixed(1)}</span>
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                      {isWatchedMissing && (
                        <span className="text-violet-200/70 shrink-0 pe-1">
                          <PlayerWatchedCheckIcon watched size={14} />
                        </span>
                      )}
                    </button>
                  </GlassHoverTip>
                );
              }

              const { item, idx } = row;
              const active = idx === currentIndex;
              const badgeKey =
                item.episodeBadge || buildEpisodeBadgeKey(item.season, item.episode);
              const epTitle = resolveEpisodeTitle(item, idx, officialRatings, showTitleNorm, isAr);
              const epNum = String(item.episode ?? idx + 1).padStart(2, "0");
              const stillUrl =
                badgeKey && officialRatings?.episodeStills?.[badgeKey]
                  ? officialRatings.episodeStills[badgeKey]
                  : null;
              const hasStill = Boolean(stillUrl && !failedStills[stillUrl]);
              const officialRuntime =
                badgeKey && officialRatings?.episodeRuntimes?.[badgeKey]
                  ? officialRatings.episodeRuntimes[badgeKey]
                  : null;
              const runtimeMins =
                officialRuntime ??
                (active && durationSecs >= 60 ? Math.round(durationSecs / 60) : null);

              const epKey = buildEpisodeKey(item);
              const isWatched = trackWatchedEpisodes && watchedSet.has(epKey);
              const namePrefix = `${item.fileName.trim().toLowerCase()}::`;
              const resumeMatch = Object.entries(resumeEntries).find(([k]) =>
                k.startsWith(namePrefix),
              )?.[1];
              const savedPct =
                !isWatched && resumeMatch && resumeMatch.durationSecs > 0
                  ? Math.min(
                      95,
                      Math.max(4, Math.round((resumeMatch.positionSecs / resumeMatch.durationSecs) * 100)),
                    )
                  : 0;
              const progressPct = active && liveProgressPct > 0 ? liveProgressPct : savedPct;
              const showProgressBar = progressPct > 0 && (!isWatched || active);
              const peersHere = roomCode
                ? participants.filter(
                    (p) => matchPeerEpisodeInPlaylist(p.fileName, [item]) === 0,
                  )
                : [];
              const metaCode = item.episodeBadge || `E${epNum}`;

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
                  className={`group relative z-10 w-full rounded-[14px] p-1.5 text-start flex items-center gap-3 ep-menu-row overflow-hidden ${
                    active
                      ? "ep-episode-active text-white"
                      : isWatched
                        ? "hover:bg-white/[0.055] border border-transparent text-white/55 hover:text-white"
                        : "hover:bg-white/[0.055] border border-transparent text-white/85 hover:text-white"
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
                    className="ep-press min-w-0 flex-1 flex items-center gap-3 text-start cursor-pointer rounded-[10px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/35"
                  >
                    {/* Start: 16:9 Cinema Still Frame */}
                    <div
                      className="ep-episode-still relative w-[96px] h-[54px] rounded-[10px] overflow-hidden shrink-0"
                      data-active={active ? "true" : undefined}
                    >
                      {hasStill && stillUrl ? (
                        <img
                          src={stillUrl}
                          alt=""
                          width={96}
                          height={54}
                          loading="lazy"
                          onError={() =>
                            setFailedStills((prev) =>
                              prev[stillUrl] ? prev : { ...prev, [stillUrl]: true },
                            )
                          }
                          className={`w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04] ${
                            isWatched && !active ? "opacity-65 group-hover:opacity-100" : "opacity-95"
                          }`}
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <span className="text-[18px] font-bold tracking-tight text-white/25 num select-none">
                            {epNum}
                          </span>
                        </div>
                      )}
                      <span aria-hidden="true" className="ep-episode-still-scrim" />

                      {active ? (
                        <span className="ep-episode-index-active absolute top-1.5 start-1.5 inline-flex items-center px-1.5 py-[3px] rounded-[6px] text-[10px] font-semibold leading-none num text-white">
                          <span dir="ltr" className="inline-flex items-center gap-1">
                            {loaded && !paused ? (
                              <PlayerPlayIcon size={9} className="text-white shrink-0" />
                            ) : (
                              <PlayerPauseIcon size={9} className="text-white/85 shrink-0" />
                            )}
                            <span>{epNum}</span>
                          </span>
                        </span>
                      ) : (
                        hasStill && (
                          <span className="absolute top-1.5 start-1.5 px-1.5 py-0.5 rounded-[5px] bg-black/60 text-[10px] font-semibold leading-none num text-white/85">
                            {epNum}
                          </span>
                        )
                      )}

                      {showProgressBar && (
                        <span aria-hidden="true" className="ep-episode-still-progress-track">
                          <span
                            className="ep-episode-still-progress-fill relative block"
                            style={{ width: `${progressPct}%` }}
                          >
                            <span
                              aria-hidden="true"
                              className="absolute end-0 top-0 bottom-0 w-1 rounded-full bg-white/90"
                            />
                          </span>
                        </span>
                      )}
                    </div>

                    {/* Middle: Editorial Episode Title + Metadata */}
                    <div className="min-w-0 flex-1 flex flex-col justify-center gap-1 overflow-hidden">
                      <div
                        dir="auto"
                        className={`text-[13px] leading-snug truncate rtl:text-right ${
                          active
                            ? "text-white font-semibold"
                            : isWatched
                              ? "text-white/55 group-hover:text-white/90 font-medium"
                              : "text-white/92 group-hover:text-white font-medium"
                        }`}
                      >
                        {epTitle}
                      </div>

                      <div className="flex items-center gap-1.5 text-[11px] leading-none text-white/45 num truncate">
                        <span className="shrink-0">{metaCode}</span>
                        {runtimeMins !== null && (
                          <>
                            <span aria-hidden="true" className="text-white/20">·</span>
                            <span className="shrink-0">
                              {isAr ? `${runtimeMins} د` : `${runtimeMins}m`}
                            </span>
                          </>
                        )}
                        {showProgressBar && (
                          <>
                            <span aria-hidden="true" className="text-white/20">·</span>
                            <span className="text-violet-300/85 font-medium shrink-0">
                              {progressPct}%
                            </span>
                          </>
                        )}
                        {item.subtitlePath && (
                          <>
                            <span aria-hidden="true" className="text-white/20">·</span>
                            <PlayerCaptionsIcon
                              size={11}
                              className="shrink-0 opacity-55 group-hover:opacity-85 transition-opacity"
                            />
                          </>
                        )}
                      </div>
                    </div>
                  </button>

                  {/* End: Sculpted Rating Readout + Peer Avatars / Watched Check */}
                  <div className="shrink-0 flex flex-col items-end justify-center gap-1.5 pe-1">
                    {(() => {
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

                      const baseRatingBtn =
                        "inline-flex items-center justify-start gap-1 h-5 px-1 -mx-1 rounded-md text-[12px] leading-none num cursor-pointer transition-colors hover:bg-white/[0.08]";

                      const hasUserOrPartyRating =
                        hasPartyVotes || personalScore !== null || personalHearted;

                      const renderStrikethroughOfficial = () =>
                        officialScore !== null && hasUserOrPartyRating ? (
                          <GlassHoverTip
                            label={
                              isAr
                                ? `رسمي ${officialScore.toFixed(1)}/10`
                                : `Official ${officialScore.toFixed(1)}/10`
                            }
                            detail={
                              isAr
                                ? "تم استبداله بتقييمك"
                                : "Overridden by your rating"
                            }
                            accent="host"
                            className="inline-flex items-center shrink-0"
                          >
                            <button
                              type="button"
                              dir="ltr"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEpisodeRating();
                              }}
                              className="text-[10.5px] font-medium leading-none num text-white/30 line-through decoration-white/35 hover:text-white/60 transition-colors cursor-pointer"
                            >
                              {officialScore.toFixed(1)}
                            </button>
                          </GlassHoverTip>
                        ) : null;

                      // 1. Party consensus rating (with crossed-out official score when overridden)
                      if (hasPartyVotes && partySummary) {
                        const detailParts = [
                          personalScore !== null
                            ? isAr
                              ? `تقييمك: ${formatRatingScore(personalScore)}`
                              : `Your vote: ${formatRatingScore(personalScore)}`
                            : isAr
                              ? "اضغط لعرض الأصوات أو التقييم"
                              : "Click to view votes or rate",
                        ];
                        if (officialScore !== null) {
                          detailParts.push(
                            isAr
                              ? `رسمي: ${officialScore.toFixed(1)}`
                              : `Official: ${officialScore.toFixed(1)}`,
                          );
                        }
                        detailParts.push(
                          isAr
                            ? formatPlural(locale, partySummary.totalVotes, {
                                one: "تصويت واحد",
                                two: "تصويتان",
                                few: "{count} تصويتات",
                                many: "{count} تصويتاً",
                                other: "{count} تصويت",
                              })
                            : `${partySummary.totalVotes} ${partySummary.totalVotes === 1 ? "vote" : "votes"}`,
                        );
                        const partyTip = (
                          <GlassHoverTip
                            label={
                              isAr
                                ? `متوسط الغرفة ${partySummary.average.toFixed(1)}/10`
                                : `Room avg ${partySummary.average.toFixed(1)}/10`
                            }
                            detail={detailParts.join(" · ")}
                            accent="host"
                            className="inline-flex items-center shrink-0"
                          >
                            <button
                              type="button"
                              dir="ltr"
                              onClick={(e) => {
                                e.stopPropagation();
                                openBreakdown(e.currentTarget as HTMLElement);
                              }}
                              style={{ filter: "drop-shadow(0 0 6px rgba(251, 191, 36, 0.28))" }}
                              className={`${baseRatingBtn} text-amber-200 hover:text-amber-100 font-semibold`}
                            >
                              {anyPartyHearted ? (
                                <AppHeartIcon filled size={12.5} className="text-rose-400 shrink-0 -translate-y-[0.5px]" />
                              ) : (
                                <AppRatingsStarIcon size={13} className="text-amber-300 shrink-0 -translate-y-[1px]" />
                              )}
                              <span>{partySummary.average.toFixed(1)}</span>
                            </button>
                          </GlassHoverTip>
                        );
                        return (
                          <div dir="ltr" className="flex items-center gap-1.5">
                            {dir === "rtl" ? (
                              <>
                                {partyTip}
                                {renderStrikethroughOfficial()}
                              </>
                            ) : (
                              <>
                                {renderStrikethroughOfficial()}
                                {partyTip}
                              </>
                            )}
                          </div>
                        );
                      }

                      // 2. Personal rating (with crossed-out official score when overridden)
                      if (personalScore !== null || personalHearted) {
                        const detailParts = [
                          isAr ? "اضغط لتعديل التقييم" : "Click to edit rating",
                        ];
                        if (officialScore !== null) {
                          detailParts.push(
                            isAr
                              ? `رسمي: ${officialScore.toFixed(1)}`
                              : `Official: ${officialScore.toFixed(1)}`,
                          );
                        }
                        const palette = getRatingScorePalette(personalScore ?? 10);
                        const personalTip = (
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
                            detail={detailParts.join(" · ")}
                            accent="admin"
                            className="inline-flex items-center shrink-0"
                          >
                            <button
                              type="button"
                              dir="ltr"
                              style={{
                                color: palette.text,
                                filter: `drop-shadow(0 0 6px ${palette.glow.replace(/,\s*0\.62\)$/, ", 0.34)")})`,
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                openEpisodeRating();
                              }}
                              className={`${baseRatingBtn} font-semibold`}
                            >
                              {personalHearted ? (
                                <AppHeartIcon filled size={12.5} className="shrink-0 -translate-y-[0.5px]" />
                              ) : (
                                <AppRatingsStarIcon size={13} className="shrink-0 -translate-y-[1px]" />
                              )}
                              {personalScore !== null && <span>{formatRatingScore(personalScore)}</span>}
                            </button>
                          </GlassHoverTip>
                        );
                        return (
                          <div dir="ltr" className="flex items-center gap-1.5">
                            {dir === "rtl" ? (
                              <>
                                {personalTip}
                                {renderStrikethroughOfficial()}
                              </>
                            ) : (
                              <>
                                {renderStrikethroughOfficial()}
                                {personalTip}
                              </>
                            )}
                          </div>
                        );
                      }

                      // 3. Official rating
                      if (officialScore !== null) {
                        const isStandout = officialScore >= 8.5;
                        return (
                          <GlassHoverTip
                            label={
                              isAr
                                ? `رسمي ${officialScore.toFixed(1)}/10`
                                : `Official ${officialScore.toFixed(1)}/10`
                            }
                            detail={isAr ? "اضغط لإضافة تقييمك" : "Click to add your rating"}
                            accent="host"
                            className="inline-flex items-center shrink-0"
                          >
                            <button
                              type="button"
                              dir="ltr"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEpisodeRating();
                              }}
                              className={`${baseRatingBtn} text-white/55 group-hover:text-white/85 hover:text-white font-medium`}
                            >
                              <AppRatingsStarIcon
                                size={13}
                                className={`${isStandout ? "text-amber-300/80" : "text-white/35"} shrink-0 -translate-y-[1px]`}
                              />
                              <span>{officialScore.toFixed(1)}</span>
                            </button>
                          </GlassHoverTip>
                        );
                      }

                      // 4. Unrated hover-reveal star
                      return (
                        <GlassHoverTip
                          label={isAr ? "تقييم الحلقة" : "Rate episode"}
                          className="inline-flex items-center shrink-0"
                        >
                          <button
                            type="button"
                            dir="ltr"
                            aria-label={isAr ? `تقييم ${epTitle}` : `Rate ${epTitle}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              openEpisodeRating();
                            }}
                            className={`${baseRatingBtn} text-white/35 hover:text-white/85 opacity-0 group-hover:opacity-100 focus-visible:opacity-100`}
                          >
                            <AppRatingsStarIcon filled={false} size={13} className="shrink-0 -translate-y-[1px]" />
                          </button>
                        </GlassHoverTip>
                      );
                    })()}

                    {(peersHere.length > 0 || (trackWatchedEpisodes && seriesKey)) && (
                      <div className="flex items-center gap-1.5">
                        {peersHere.length > 0 && (() => {
                          const formatPeerLabel = (peerUsername: string, peerIdx: number) => {
                            const isSelf =
                              peerUsername.trim().toLowerCase() ===
                              effectiveUsername.trim().toLowerCase();
                            const base = hideParticipants
                              ? isAr
                                ? `عضو ${peerIdx + 1}`
                                : `Member ${peerIdx + 1}`
                              : peerUsername;
                            return isSelf
                              ? isAr
                                ? `${base} (أنت)`
                                : `${base} (You)`
                              : base;
                          };
                          const visiblePeers = peersHere.slice(0, 3);
                          const overflowPeers = peersHere.slice(3);
                          const overflowNames = overflowPeers.map((p, i) =>
                            formatPeerLabel(p.username, i + 3),
                          );
                          return (
                            <div className="flex items-center gap-1">
                              {visiblePeers.map((peer, peerIdx) => {
                                const peerLabel = formatPeerLabel(peer.username, peerIdx);
                                return (
                                  <GlassHoverTip
                                    key={peer.username}
                                    placement="top"
                                    label={peerLabel}
                                    detail={isAr ? "يشاهد هذه الحلقة" : "Watching this episode"}
                                    className="inline-flex items-center shrink-0"
                                  >
                                    <span
                                      role="img"
                                      aria-label={peerLabel}
                                      className="inline-flex items-center"
                                    >
                                      <ProfileAvatar
                                        avatarId={resolvePeerAvatarId(
                                          peer.username,
                                          effectiveUsername,
                                          avatarId,
                                          peerAvatars,
                                        )}
                                        size={18}
                                        className="ring-1 ring-white/18 hover:ring-white/45 cursor-default transition-shadow"
                                      />
                                    </span>
                                  </GlassHoverTip>
                                );
                              })}
                              {overflowPeers.length > 0 && (
                                <GlassHoverTip
                                  placement="top"
                                  label={
                                    isAr
                                      ? `\u2066+${overflowPeers.length}\u2069 آخرون`
                                      : `+${overflowPeers.length} more`
                                  }
                                  detail={overflowNames.join(" · ")}
                                  className="inline-flex items-center shrink-0"
                                >
                                  <span
                                    dir="ltr"
                                    className="h-[18px] min-w-[18px] px-1 rounded-full bg-white/[0.08] ring-1 ring-white/15 hover:bg-white/[0.15] hover:ring-white/35 text-[9.5px] font-semibold num text-white/75 hover:text-white inline-flex items-center justify-center cursor-default transition-colors"
                                  >
                                    +{overflowPeers.length}
                                  </span>
                                </GlassHoverTip>
                              )}
                            </div>
                          );
                        })()}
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
                            detail={
                              isWatched
                                ? isAr
                                  ? "اضغط لإلغاء التحديد"
                                  : "Click to unmark"
                                : undefined
                            }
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
                              className={`w-4.5 h-4.5 flex items-center justify-center transition-opacity cursor-pointer ${
                                isWatched
                                  ? "text-violet-200/90 opacity-90 hover:opacity-100"
                                  : "text-white/45 hover:text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                              }`}
                            >
                              <PlayerWatchedCheckIcon watched={isWatched} size={15} />
                            </button>
                          </GlassHoverTip>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {items.length === 1 &&
              catalogMissingEpisodes.length === 0 &&
              (Boolean(items[0]?.episodeBadge) || items[0]?.episode !== null) && (
                <button
                  type="button"
                  onClick={onAddEpisodes}
                  className="ep-menu-row ep-press w-full px-2.5 py-2 mt-1 rounded-xl flex items-center gap-2 text-[11.5px] text-white/60 hover:text-white cursor-pointer text-start"
                >
                  <AppPlusIcon size={13} className="shrink-0 text-white/55" />
                  <span className="truncate">
                    {isAr
                      ? "إضافة الحلقة التالية عند نزولها…"
                      : "Add next episode when it airs…"}
                  </span>
                </button>
              )}
          </div>
        ) : (
          <div className="space-y-1.5 pb-1">
            <div className="px-1 flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-white/45 num">
                {isAr
                  ? formatPlural(locale, queue.length, {
                      zero: "لا توجد عناصر",
                      one: "عنصر واحد",
                      two: "عنصران",
                      few: "{count} عناصر",
                      many: "{count} عنصراً",
                      other: "{count} عنصر",
                    })
                  : `${queue.length} ${queue.length === 1 ? "item" : "items"}`}
              </span>
              <div className="flex items-center gap-1">
                {onAddToQueue && (
                  <button
                    type="button"
                    onClick={onAddToQueue}
                    className="h-6 px-2 rounded-md inline-flex items-center gap-1 text-[11px] font-medium text-white/60 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    <AppPlusIcon size={10.5} />
                    <span>{isAr ? "إضافة" : "Add"}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    void requestConfirm({
                      title: isAr ? "مسح قائمة الانتظار؟" : "Clear Up Next queue?",
                      message: isAr
                        ? "سيتم إزالة جميع العناصر من قائمة الانتظار."
                        : "This will remove all items from your Up Next queue.",
                      confirmLabel: isAr ? "مسح القائمة" : "Clear queue",
                      cancelLabel: isAr ? "إلغاء" : "Cancel",
                      tone: "danger",
                    }).then((ok) => {
                      if (ok) clearQueue();
                    });
                  }}
                  className="h-6 px-2 rounded-md text-[11px] font-medium text-white/45 hover:text-bad hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  {isAr ? "مسح" : "Clear"}
                </button>
              </div>
            </div>
            <div className="space-y-1">
              {queue.map((qItem, qIdx) => {
                const qTitle = formatDisplayMediaTitle(qItem.fileName).title || qItem.fileName;
                const qNum = String(qIdx + 1).padStart(2, "0");
                return (
                  <div
                    key={qItem.id}
                    className="ep-menu-row rounded-[12px] px-2.5 py-2 flex items-center gap-2.5 group hover:bg-white/[0.055] border border-transparent"
                  >
                    <span className="w-6 h-6 shrink-0 flex items-center justify-center text-[11.5px] font-medium num text-white/45 group-hover:text-white/80">
                      {qNum}
                    </span>
                    <GlassHoverTip
                      label={isAr ? `تشغيل ${qItem.fileName}` : `Play ${qItem.fileName}`}
                      className="min-w-0 flex-1 flex"
                    >
                      <button
                        type="button"
                        dir="auto"
                        onClick={() => onPlayQueueItem?.(qItem.id)}
                        className="flex-1 min-w-0 text-start rtl:text-right truncate text-[13px] font-medium text-white/85 hover:text-white cursor-pointer"
                      >
                        {qTitle}
                      </button>
                    </GlassHoverTip>
                    <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <GlassHoverTip label={isAr ? "تحريك للأعلى" : "Move up"} disabled={qIdx === 0}>
                        <button
                          type="button"
                          disabled={qIdx === 0}
                          onClick={() => moveQueueItem(qItem.id, -1)}
                          aria-label={isAr ? `تحريك ${qTitle} للأعلى` : `Move ${qTitle} up`}
                          className="ep-press p-1 rounded-md text-white/45 hover:text-white hover:bg-white/[0.08] disabled:opacity-25 cursor-pointer"
                        >
                          <AppChevronIcon direction="up" size={12} />
                        </button>
                      </GlassHoverTip>
                      <GlassHoverTip label={isAr ? "تحريك للأسفل" : "Move down"} disabled={qIdx === queue.length - 1}>
                        <button
                          type="button"
                          disabled={qIdx === queue.length - 1}
                          onClick={() => moveQueueItem(qItem.id, 1)}
                          aria-label={isAr ? `تحريك ${qTitle} للأسفل` : `Move ${qTitle} down`}
                          className="ep-press p-1 rounded-md text-white/45 hover:text-white hover:bg-white/[0.08] disabled:opacity-25 cursor-pointer"
                        >
                          <AppChevronIcon direction="down" size={12} />
                        </button>
                      </GlassHoverTip>
                      <GlassHoverTip label={isAr ? "إزالة من قائمة الانتظار" : "Remove from queue"}>
                        <button
                          type="button"
                          onClick={() => removeFromQueue(qItem.id)}
                          aria-label={isAr ? `إزالة ${qTitle} من قائمة الانتظار` : `Remove ${qTitle} from queue`}
                          className="ep-press p-1 rounded-md text-white/45 hover:text-bad hover:bg-white/[0.08] cursor-pointer"
                        >
                          <AppCloseIcon size={11} />
                        </button>
                      </GlassHoverTip>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Open Liquid Glass Footer Capsules (Zero Backing Card) */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 shrink-0 px-0.5 pt-0.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <GlassHoverTip
            label={
              isAr
                ? "الانتقال تلقائياً إلى الحلقة التالية عند انتهاء الحلقة الحالية"
                : "Automatically advance to the next episode when the current one finishes"
            }
          >
            <button
              type="button"
              onClick={() => setAutoPlayNext(!autoPlayNext)}
              aria-pressed={autoPlayNext}
              data-active={autoPlayNext ? "true" : "false"}
              className={`ep-toggle-pill ep-press h-7 ps-2.5 pe-3 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium cursor-pointer shrink-0 ${
                autoPlayNext ? "text-white font-semibold" : "text-white/55 hover:text-white"
              }`}
            >
              <span
                className="inline-flex items-center shrink-0"
                style={
                  autoPlayNext
                    ? { filter: "drop-shadow(0 0 6px rgba(167, 139, 250, 0.42))" }
                    : undefined
                }
              >
                <PlayerAutoNextIcon active={autoPlayNext} size={14.5} />
              </span>
              <span>{isAr ? "التالي تلقائياً" : "Auto-Next"}</span>
            </button>
          </GlassHoverTip>

          {roomCode && (
            <GlassHoverTip
              label={
                isAr
                  ? "متابعة الحلقة تلقائياً عند تغييرها في غرفة المشاهدة"
                  : "Automatically follow when the Watch Party switches episodes"
              }
            >
              <button
                type="button"
                onClick={() => setFollowPartyEpisode(!followPartyEpisode)}
                aria-pressed={followPartyEpisode}
                data-active={followPartyEpisode ? "true" : "false"}
                data-tone="follow"
                className={`ep-toggle-pill ep-press h-7 ps-2.5 pe-3 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium cursor-pointer shrink-0 ${
                  followPartyEpisode ? "text-white font-semibold" : "text-white/55 hover:text-white"
                }`}
              >
                <span
                  className="inline-flex items-center shrink-0"
                  style={
                    followPartyEpisode
                      ? { filter: "drop-shadow(0 0 6px rgba(56, 189, 248, 0.38))" }
                      : undefined
                  }
                >
                  <PlayerFollowIcon active={followPartyEpisode} size={14.5} />
                </span>
                <span>{isAr ? "متابعة الغرفة" : "Follow"}</span>
              </button>
            </GlassHoverTip>
          )}
        </div>

        {onAddToQueue && queue.length === 0 && (
          <GlassHoverTip label={isAr ? "إضافة ملف إلى قائمة الانتظار" : "Add a file to Up Next queue"}>
            <button
              type="button"
              onClick={onAddToQueue}
              className="ep-bar-pill ep-press h-7 ps-2.5 pe-3 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-white/65 hover:text-white cursor-pointer shrink-0"
            >
              <AppQueueAddIcon size={13.5} />
              <span>{isAr ? "انتظار" : "Queue"}</span>
            </button>
          </GlassHoverTip>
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
            const targetDisplayTitle = resolveEpisodeTitle(
              targetItem,
              targetIdx,
              officialRatings,
              showTitleNorm,
              isAr,
            );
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
                  <AppHeartIcon filled size={13} className="text-rose-400" />
                ) : (
                  <AppRatingsStarIcon
                    size={13}
                    filled={targetPersonalScore !== null}
                    className={targetPersonalScore !== null ? "text-purple-300" : "text-white/70"}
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
            const sidebarLeft = getOpenChatSidebarLeftEdge(vw);
            const maxX =
              sidebarLeft !== null && sidebarLeft - POPOVER_SIDEBAR_GAP - popW >= 12
                ? Math.min(vw - popW - 12, sidebarLeft - POPOVER_SIDEBAR_GAP - popW)
                : vw - popW - 12;
            const left = Math.max(12, Math.min(maxX, activeBreakdown.x));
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
                dir={dir}
                data-glass-region="true"
                role="dialog"
                aria-label={isAr ? "تفاصيل تقييم الغرفة" : "Party rating breakdown"}
                style={{
                  left: `${left}px`,
                  top: `${top}px`,
                  width: `${popW}px`,
                }}
                className={`ep-glass-submenu fixed z-[80] rounded-2xl p-3 space-y-2.5 text-xs ${
                  breakdownPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div dir="auto" className="text-[12px] font-semibold text-white truncate rtl:text-right">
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
                  <GlassHoverTip label={isAr ? "إغلاق" : "Close"}>
                    <button
                      type="button"
                      onClick={() => setBreakdownPopover(null)}
                      aria-label={isAr ? "إغلاق تفاصيل التقييم" : "Close rating breakdown"}
                      className="h-5.5 w-5.5 rounded-full flex items-center justify-center text-muted hover:text-white hover:bg-white/[0.08] shrink-0 cursor-pointer"
                    >
                      <AppCloseIcon size={11} />
                    </button>
                  </GlassHoverTip>
                </div>

                <div className="ep-menu-scroll max-h-48 overflow-y-auto space-y-1 pe-0.5">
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
                          {voter.hearted && <AppHeartIcon filled size={10} className="text-rose-400" />}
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
                    <span
                      className={
                        activeBreakdown.personalScore !== null
                          ? "line-through text-white/35"
                          : "text-white/45"
                      }
                    >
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
