import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  cleanPosterQuery,
  fetchMediaPoster,
  getCachedMediaPoster,
  type PosterMediaKind,
} from "../../lib/mediaPoster";
import { formatRatingScore, getRatingLabel, getRatingScorePalette } from "../../lib/ratings";
import { playSoundCue } from "../../lib/soundEffects";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { useNotificationStore } from "../../store/useNotificationStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import {
  humanizeRatingMediaId,
  useRatingStore,
  type PersonalEpisodeRating,
} from "../../store/useRatingStore";
import { AnimatedCollapse } from "./AnimatedCollapse";
import { useI18n, formatLocaleDate, type TranslationKey } from "../../i18n";
import { LtrToken } from "./LtrToken";
import {
  AppCelebrationStarIcon,
  AppChevronIcon,
  AppCloseIcon,
  AppHeartIcon as HeartIcon,
  AppSearchIcon,
} from "./AppIcons";
import { Scrubber } from "./Scrubber";
import { SegmentedTabs } from "./SegmentedTabs";

type RatingFilter = "all" | "loved" | "series" | "movies";
type RatingSort = "recent" | "highest" | "lowest";

interface ResolvedRatingItem {
  mediaId: string;
  entry: PersonalEpisodeRating;
  displayTitle: string;
  seriesTitle?: string;
  season?: number;
  episode?: number;
  mediaKind: "movie" | "episode";
  partyAverage?: number;
  partyVotes?: number;
}

interface SeriesGroup {
  kind: "series";
  key: string;
  seriesTitle: string;
  items: ResolvedRatingItem[];
  average: number;
  lovedCount: number;
  latestUpdatedAt: number;
}

interface MovieCard {
  kind: "movie";
  key: string;
  item: ResolvedRatingItem;
  latestUpdatedAt: number;
}

type DisplayEntry = SeriesGroup | MovieCard;

function formatEpisodeBadge(season?: number, episode?: number): string | null {
  if (season == null || episode == null) return null;
  return `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
}

const PosterThumb = memo(function PosterThumb({
  title,
  kind,
  size = "md",
}: {
  title: string;
  kind: PosterMediaKind;
  size?: "sm" | "md";
}) {
  const [url, setUrl] = useState<string | null>(() => {
    const cached = getCachedMediaPoster(title, kind);
    return typeof cached === "string" ? cached : null;
  });

  useEffect(() => {
    const query = cleanPosterQuery(title);
    if (!query) return;
    const cached = getCachedMediaPoster(query, kind);
    if (cached !== undefined) {
      setUrl(cached);
      return;
    }
    let cancelled = false;
    void fetchMediaPoster(query, kind).then((fetched) => {
      if (!cancelled) setUrl(fetched);
    });
    return () => {
      cancelled = true;
    };
  }, [title, kind]);

  const dims = size === "sm" ? "w-9 h-[52px] rounded-lg" : "w-11 h-[64px] rounded-[10px]";
  const initial = (title.trim()[0] || "E").toUpperCase();

  if (url) {
    return (
      <img
        src={url}
        alt=""
        loading="lazy"
        className={`${dims} object-cover shrink-0 bg-white/5 ring-1 ring-white/10`}
      />
    );
  }

  return (
    <div
      className={`${dims} shrink-0 bg-white/[0.08] ring-1 ring-white/10 flex items-center justify-center text-white/55 font-semibold ${
        size === "sm" ? "text-xs" : "text-sm"
      }`}
      aria-hidden="true"
    >
      {initial}
    </div>
  );
});

const ScoreBadge = memo(function ScoreBadge({
  score,
  compact = false,
}: {
  score: number;
  compact?: boolean;
}) {
  if (!score || score < 0.75) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-white/8 text-white/50 ring-1 ring-white/10">
        —
      </span>
    );
  }
  const palette = getRatingScorePalette(score);
  return (
    <span
      dir="ltr"
      className={`inline-flex items-center gap-1 rounded-full font-semibold tabular-nums ring-1 ring-white/15 shrink-0 [unicode-bidi:isolate] ${
        compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs"
      }`}
      style={{
        backgroundColor: palette.tintBg,
        color: palette.text,
        boxShadow: `0 0 12px -4px ${palette.glow}`,
      }}
    >
      <span>{formatRatingScore(score)}</span>
      <span className="text-[10px] opacity-60 font-normal">/10</span>
    </span>
  );
});

function InlineRatingEditor({
  item,
  onDone,
}: {
  item: ResolvedRatingItem;
  onDone: () => void;
}) {
  const updatePersonalRating = useRatingStore((s) => s.updatePersonalRating);
  const deletePersonalRating = useRatingStore((s) => s.deletePersonalRating);
  const restorePersonalRating = useRatingStore((s) => s.restorePersonalRating);
  const pushNote = useNotificationStore((s) => s.push);

  const [draftScore, setDraftScore] = useState<number>(
    item.entry.score >= 1 ? item.entry.score : 8,
  );
  const [confirmDelete, setConfirmDelete] = useState(false);

  const palette = getRatingScorePalette(draftScore);
  const { t } = useI18n();
  const ratingLabelKey = `rating.${Math.max(1, Math.min(10, Math.floor(draftScore)))}` as TranslationKey;

  const handleSave = () => {
    updatePersonalRating(item.mediaId, { score: draftScore });
    const p = usePlayerStore.getState();
    playSoundCue("ratingSubmitted", { moviePlaying: p.loaded && !p.paused });
    pushNote("success", `Updated ${item.displayTitle} to ${formatRatingScore(draftScore)}/10`);
    onDone();
  };

  const handleToggleHeart = () => {
    const next = !item.entry.hearted;
    updatePersonalRating(item.mediaId, { hearted: next });
    const p = usePlayerStore.getState();
    playSoundCue("pillHoverTick", { moviePlaying: p.loaded && !p.paused });
  };

  const handleDelete = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    const removed = deletePersonalRating(item.mediaId);
    if (removed) {
      pushNote("info", `Removed rating for ${item.displayTitle}`, 5000, "rating-removed", {
        label: "Undo",
        onClick: () => {
          restorePersonalRating(item.mediaId, removed);
        },
      });
    }
    onDone();
  };

  return (
    <div className="mt-2.5 pt-2.5 border-t border-white/8 flex flex-col gap-2.5">
      <div className="flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <Scrubber
            value={draftScore}
            min={1}
            max={10}
            step={0.5}
            alwaysShowThumb
            ariaLabel={`Edit rating for ${item.displayTitle}`}
            formatTooltip={(v) => `${formatRatingScore(v)}/10 · ${getRatingLabel(v)}`}
            onChange={(v) => setDraftScore(v)}
          />
        </div>
        <span
          className="text-xs font-semibold tabular-nums min-w-[92px] text-end shrink-0"
          style={{ color: palette.text }}
        >
          <LtrToken>{formatRatingScore(draftScore)}</LtrToken> · {t(ratingLabelKey)}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleToggleHeart}
            className={`ep-press h-7 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              item.entry.hearted
                ? "bg-rose-500/20 text-rose-300 ring-1 ring-rose-400/35"
                : "bg-white/6 text-white/70 hover:text-white hover:bg-white/10 ring-1 ring-white/10"
            }`}
          >
            <HeartIcon filled={Boolean(item.entry.hearted)} size={12} />
            <span>{item.entry.hearted ? t("ratings.loved") : t("ratings.love")}</span>
          </button>

          <button
            type="button"
            onClick={handleDelete}
            className={`ep-press h-7 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center cursor-pointer transition-colors ${
              confirmDelete
                ? "bg-rose-500/25 text-rose-200 ring-1 ring-rose-400/45"
                : "bg-white/5 text-white/55 hover:text-rose-300 hover:bg-rose-500/12 ring-1 ring-white/8"
            }`}
          >
            {confirmDelete ? t("common.confirmRemove") : t("common.remove")}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onDone}
            className="ep-press h-7 px-2.5 rounded-full text-[11px] font-medium text-white/65 hover:text-white hover:bg-white/8 cursor-pointer"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="ep-glass-primary-pill ep-press h-7 px-3 rounded-full text-[11px] font-semibold text-white cursor-pointer"
          >
            {t("common.save")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function MyRatingsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { mounted, exiting } = useAnimatedPresence(open, 200);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open && !exiting, dialogRef);

  const { dir, locale, t, tPlural } = useI18n();
  const personalByMediaId = useRatingStore((s) => s.personalByMediaId);
  const partyByMediaId = useRatingStore((s) => s.partyByMediaId);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<RatingFilter>("all");
  const [sort, setSort] = useState<RatingSort>("recent");
  const [expandedSeries, setExpandedSeries] = useState<Record<string, boolean>>({});
  const [editingMediaId, setEditingMediaId] = useState<string | null>(null);

  const prevOpenRef = useRef(false);
  useEffect(() => {
    const p = usePlayerStore.getState();
    const moviePlaying = p.loaded && !p.paused;
    if (open && !prevOpenRef.current) {
      playSoundCue("loungeOpen", { moviePlaying });
      setEditingMediaId(null);
    } else if (!open && prevOpenRef.current) {
      playSoundCue("loungeClose", { moviePlaying });
    }
    prevOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (editingMediaId) {
          setEditingMediaId(null);
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, editingMediaId, onClose]);

  const resolvedItems = useMemo<ResolvedRatingItem[]>(() => {
    return Object.entries(personalByMediaId).map(([mediaId, entry]) => {
      const fallback = humanizeRatingMediaId(mediaId);
      const mediaKind = entry.mediaKind ?? fallback.mediaKind;
      const seriesTitle = entry.seriesTitle ?? fallback.seriesTitle;
      const season = entry.season ?? fallback.season;
      const episode = entry.episode ?? fallback.episode;
      const badge = formatEpisodeBadge(season, episode);
      const displayTitle =
        entry.title ||
        (mediaKind === "episode" && seriesTitle && badge
          ? `${seriesTitle} · ${badge}`
          : fallback.title);
      const party = partyByMediaId[mediaId];
      return {
        mediaId,
        entry,
        displayTitle,
        seriesTitle,
        season,
        episode,
        mediaKind,
        partyAverage: party && party.totalVotes > 1 ? party.average : undefined,
        partyVotes: party && party.totalVotes > 1 ? party.totalVotes : undefined,
      };
    });
  }, [personalByMediaId, partyByMediaId]);

  const stats = useMemo(() => {
    const scored = resolvedItems.filter((it) => it.entry.score >= 0.75);
    const avg =
      scored.length > 0
        ? scored.reduce((acc, it) => acc + it.entry.score, 0) / scored.length
        : 0;
    const loved = resolvedItems.filter((it) => it.entry.hearted).length;
    return {
      total: resolvedItems.length,
      average: avg,
      loved,
    };
  }, [resolvedItems]);

  const displayEntries = useMemo<DisplayEntry[]>(() => {
    const q = query.trim().toLowerCase();
    const filtered = resolvedItems.filter((it) => {
      if (filter === "loved" && !it.entry.hearted) return false;
      if (filter === "series" && it.mediaKind !== "episode") return false;
      if (filter === "movies" && it.mediaKind !== "movie") return false;
      if (q) {
        const hay = `${it.displayTitle} ${it.seriesTitle ?? ""} ${it.entry.fileName ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const seriesBuckets = new Map<string, ResolvedRatingItem[]>();
    const out: DisplayEntry[] = [];

    for (const item of filtered) {
      if (item.mediaKind === "episode" && item.seriesTitle) {
        const key = item.seriesTitle.toLowerCase();
        const bucket = seriesBuckets.get(key) ?? [];
        bucket.push(item);
        seriesBuckets.set(key, bucket);
      } else {
        out.push({
          kind: "movie",
          key: `m:${item.mediaId}`,
          item,
          latestUpdatedAt: item.entry.updatedAt || 0,
        });
      }
    }

    for (const [key, items] of seriesBuckets.entries()) {
      items.sort(
        (a, b) =>
          (a.season ?? 0) - (b.season ?? 0) ||
          (a.episode ?? 0) - (b.episode ?? 0) ||
          (b.entry.updatedAt || 0) - (a.entry.updatedAt || 0),
      );
      const scored = items.filter((i) => i.entry.score >= 0.75);
      const avg =
        scored.length > 0
          ? scored.reduce((acc, i) => acc + i.entry.score, 0) / scored.length
          : 0;
      const latestUpdatedAt = items.reduce(
        (max, i) => Math.max(max, i.entry.updatedAt || 0),
        0,
      );
      out.push({
        kind: "series",
        key: `s:${key}`,
        seriesTitle: items[0].seriesTitle || items[0].displayTitle,
        items,
        average: avg,
        lovedCount: items.filter((i) => i.entry.hearted).length,
        latestUpdatedAt,
      });
    }

    const scoreOf = (d: DisplayEntry) => (d.kind === "series" ? d.average : d.item.entry.score);
    out.sort((a, b) => {
      if (sort === "highest") return scoreOf(b) - scoreOf(a) || b.latestUpdatedAt - a.latestUpdatedAt;
      if (sort === "lowest") return scoreOf(a) - scoreOf(b) || b.latestUpdatedAt - a.latestUpdatedAt;
      return b.latestUpdatedAt - a.latestUpdatedAt;
    });

    return out;
  }, [resolvedItems, query, filter, sort]);

  const handleToggleSeries = useCallback((key: string) => {
    setExpandedSeries((prev) => ({ ...prev, [key]: !prev[key] }));
    const p = usePlayerStore.getState();
    playSoundCue("tabSlide", { moviePlaying: p.loaded && !p.paused });
  }, []);

  if (!mounted || typeof document === "undefined") return null;

  const avgPalette = stats.average >= 1 ? getRatingScorePalette(stats.average) : null;

  return createPortal(
    <div
      className={`fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/55 transition-opacity duration-200 ${
        exiting ? "opacity-0 pointer-events-none" : "opacity-100"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        dir={dir}
        aria-modal="true"
        aria-label={t("ratings.title")}
        className={`ep-glass-sheet w-full max-w-[660px] max-h-[82vh] rounded-[24px] flex flex-col overflow-hidden ${
          exiting ? "anim-pop-out" : "anim-pop-in"
        }`}
      >
        {/* Header */}
        <div className="px-5 pt-4 pb-3 border-b border-white/8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-full bg-white/8 ring-1 ring-white/12 flex items-center justify-center text-amber-300 shrink-0">
              <AppCelebrationStarIcon size={15} />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-white tracking-tight truncate">
                {t("ratings.title")}
              </h2>
              <p className="text-[11px] text-white/55 truncate">
                {t("ratings.subtitle")}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            className="ep-press w-8 h-8 rounded-full bg-white/6 hover:bg-white/12 ring-1 ring-white/10 flex items-center justify-center text-white/75 hover:text-white cursor-pointer shrink-0"
          >
            <AppCloseIcon size={14} />
          </button>
        </div>

        {/* Summary pills + controls */}
        <div className="px-5 pt-3.5 pb-3 space-y-3 border-b border-white/6">
          <div className="flex flex-wrap items-center gap-2">
            <div className="ep-glass-well h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[11px]">
              <span className="text-white/55">{t("ratings.rated")}</span>
              <LtrToken className="font-semibold text-white">{stats.total}</LtrToken>
            </div>
            {stats.average >= 1 && avgPalette && (
              <div className="ep-glass-well h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[11px]">
                <span className="text-white/55">{t("ratings.average")}</span>
                <span className="font-semibold tabular-nums" style={{ color: avgPalette.text }}>
                  <LtrToken>{formatRatingScore(stats.average)}</LtrToken>
                </span>
              </div>
            )}
            <div className="ep-glass-well h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[11px]">
              <span className="text-rose-300/90 inline-flex">
                <HeartIcon filled={stats.loved > 0} size={11} />
              </span>
              <span className="text-white/55">{t("ratings.loved")}</span>
              <LtrToken className="font-semibold text-white">{stats.loved}</LtrToken>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[230px]">
              <AppSearchIcon
                size={13}
                className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-white/45"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("ratings.searchPlaceholder")}
                aria-label={t("ratings.searchPlaceholder")}
                className="w-full h-8 ps-8 pe-3 rounded-full bg-white/[0.06] ring-1 ring-white/10 focus:ring-accent/55 focus:outline-none text-xs text-white placeholder:text-white/40 transition"
              />
            </div>

            <SegmentedTabs<RatingFilter>
              size="sm"
              ariaLabel={t("ratings.title")}
              value={filter}
              onChange={(next) => {
                setFilter(next);
                const p = usePlayerStore.getState();
                playSoundCue("tabSlide", { moviePlaying: p.loaded && !p.paused });
              }}
              items={[
                { value: "all", label: t("ratings.filter.all") },
                { value: "loved", label: t("ratings.filter.loved") },
                { value: "series", label: t("ratings.filter.series") },
                { value: "movies", label: t("ratings.filter.movies") },
              ]}
            />

            <SegmentedTabs<RatingSort>
              size="sm"
              ariaLabel={t("ratings.sort.recent")}
              value={sort}
              onChange={(next) => {
                setSort(next);
                const p = usePlayerStore.getState();
                playSoundCue("tabSlide", { moviePlaying: p.loaded && !p.paused });
              }}
              items={[
                { value: "recent", label: t("ratings.sort.recent") },
                { value: "highest", label: t("ratings.sort.highest") },
                { value: "lowest", label: t("ratings.sort.lowest") },
              ]}
            />
          </div>
        </div>

        {/* Content List */}
        <div className="ep-menu-scroll flex-1 min-h-0 overflow-y-auto px-5 py-3.5 space-y-2.5">
          {displayEntries.length === 0 ? (
            <div className="py-12 flex flex-col items-center text-center gap-2">
              <div className="w-11 h-11 rounded-full bg-white/[0.05] ring-1 ring-white/10 flex items-center justify-center text-white/40">
                <AppCelebrationStarIcon size={18} />
              </div>
              <p className="text-[13px] font-medium text-white/80">
                {stats.total === 0 ? t("ratings.emptyTitle") : t("ratings.noMatchesTitle")}
              </p>
              <p className="text-xs text-white/45 max-w-[260px]">
                {stats.total === 0
                  ? t("ratings.emptyHint")
                  : t("ratings.noMatchesHint")}
              </p>
            </div>
          ) : (
            displayEntries.map((entry) => {
              if (entry.kind === "movie") {
                const { item } = entry;
                const isEditing = editingMediaId === item.mediaId;
                return (
                  <div
                    key={entry.key}
                    className="ep-glass-well rounded-2xl p-3 transition-colors hover:bg-white/[0.055]"
                  >
                    <button
                      type="button"
                      onClick={() => setEditingMediaId(isEditing ? null : item.mediaId)}
                      className="w-full flex items-center gap-3 text-start cursor-pointer"
                    >
                      <PosterThumb title={item.displayTitle} kind="movie" />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[13px] font-semibold text-white truncate">
                            {item.displayTitle}
                          </span>
                          {item.entry.hearted && (
                            <span className="text-rose-400 shrink-0" title={t("ratings.love")}>
                              <HeartIcon filled size={12} />
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-white/50">
                          <span>
                            {item.mediaKind === "episode"
                              ? formatEpisodeBadge(item.season, item.episode) || t("ratings.episode")
                              : t("ratings.movie")}
                          </span>
                          {item.entry.updatedAt > 0 && (
                            <>
                              <span>·</span>
                              <span>{formatLocaleDate(item.entry.updatedAt, locale, { month: "short", day: "numeric" })}</span>
                            </>
                          )}
                          {item.partyAverage != null && item.partyVotes != null && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-white/6 text-white/70 ring-1 ring-white/10">
                              Party {formatRatingScore(item.partyAverage)} ({item.partyVotes})
                            </span>
                          )}
                        </div>
                      </div>
                      <ScoreBadge score={item.entry.score} />
                    </button>

                    <AnimatedCollapse open={isEditing}>
                      {isEditing && (
                        <InlineRatingEditor item={item} onDone={() => setEditingMediaId(null)} />
                      )}
                    </AnimatedCollapse>
                  </div>
                );
              }

              const isExpanded = Boolean(expandedSeries[entry.key]);
              return (
                <div
                  key={entry.key}
                  className="ep-glass-well rounded-2xl p-3 transition-colors hover:bg-white/[0.05]"
                >
                  <button
                    type="button"
                    onClick={() => handleToggleSeries(entry.key)}
                    className="w-full flex items-center gap-3 text-start cursor-pointer"
                    aria-expanded={isExpanded}
                  >
                    <PosterThumb title={entry.seriesTitle} kind="series" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[13px] font-semibold text-white truncate">
                          {entry.seriesTitle}
                        </span>
                        {entry.lovedCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-[11px] text-rose-400 shrink-0">
                            <HeartIcon filled size={11} />
                            {entry.lovedCount > 1 && <span>{entry.lovedCount}</span>}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-white/50">
                        <span>
                          {tPlural(entry.items.length, {
                            en: {
                              one: "{count} episode rated",
                              other: "{count} episodes rated",
                            },
                            ar: {
                              zero: "لا توجد حلقات مقيّمة",
                              one: "حلقة واحدة مقيّمة",
                              two: "حلقتان مقيّمتان",
                              few: "{count} حلقات مقيّمة",
                              many: "{count} حلقة مقيّمة",
                              other: "{count} حلقة مقيّمة",
                            },
                          })}
                        </span>
                        {entry.latestUpdatedAt > 0 && (
                          <>
                            <span>·</span>
                            <span>{formatLocaleDate(entry.latestUpdatedAt, locale, { month: "short", day: "numeric" })}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <ScoreBadge score={entry.average} />
                      <AppChevronIcon
                        size={14}
                        direction={isExpanded ? "up" : "down"}
                        className="text-white/50 transition-transform"
                      />
                    </div>
                  </button>

                  <AnimatedCollapse open={isExpanded}>
                    <div className="mt-2.5 pt-2 border-t border-white/8 space-y-1.5">
                      {entry.items.map((item) => {
                        const isEditing = editingMediaId === item.mediaId;
                        const badge = formatEpisodeBadge(item.season, item.episode);
                        return (
                          <div
                            key={item.mediaId}
                            className="rounded-xl px-2.5 py-2 bg-white/[0.03] hover:bg-white/[0.06] transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() => setEditingMediaId(isEditing ? null : item.mediaId)}
                              className="w-full flex items-center justify-between gap-2 text-start cursor-pointer"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {badge && (
                                  <span className="text-[11px] font-semibold text-white/75 tabular-nums px-1.5 py-0.5 rounded-md bg-white/8 shrink-0">
                                    {badge}
                                  </span>
                                )}
                                <span className="text-xs text-white/85 truncate">
                                  {item.entry.title || item.displayTitle}
                                </span>
                                {item.entry.hearted && (
                                  <span className="text-rose-400 shrink-0">
                                    <HeartIcon filled size={11} />
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                {item.partyAverage != null && item.partyVotes != null && (
                                  <span className="text-[10px] text-white/45 tabular-nums">
                                    Party {formatRatingScore(item.partyAverage)}
                                  </span>
                                )}
                                <ScoreBadge score={item.entry.score} compact />
                              </div>
                            </button>

                            <AnimatedCollapse open={isEditing}>
                              {isEditing && (
                                <InlineRatingEditor
                                  item={item}
                                  onDone={() => setEditingMediaId(null)}
                                />
                              )}
                            </AnimatedCollapse>
                          </div>
                        );
                      })}
                    </div>
                  </AnimatedCollapse>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
