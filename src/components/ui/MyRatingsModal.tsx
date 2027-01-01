import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  cleanPosterQuery,
  fetchMediaPoster,
  getCachedMediaPoster,
  type PosterMediaKind,
} from "../../lib/mediaPoster";
import { fetchShowOfficialRatings, getCachedShowRatings } from "../../lib/officialRatings";
import { formatRatingScore, getRatingScorePalette } from "../../lib/ratings";
import { playRatingScoreSound, playRatingScrubTick, playSoundCue } from "../../lib/soundEffects";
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
import { formatPlural } from "../../i18n/plural";
import { LtrToken } from "./LtrToken";
import {
  AppCheckIcon,
  AppChevronIcon,
  AppCloseIcon,
  AppHeartIcon as HeartIcon,
  AppRatingsStarIcon,
  AppSearchIcon,
  AppSortArrowsIcon as SortArrowsIcon,
  AppTinyFilmIcon as TinyFilmIcon,
  AppTinyLayersIcon as TinyLayersIcon,
  AppTinyStarIcon as TinyStarIcon,
  AppTrashIcon as TrashIcon,
} from "./AppIcons";
import { SegmentedTabs } from "./SegmentedTabs";
import { GlassHoverTip } from "./GlassHoverTip";

type RatingFilter = "all" | "loved" | "series" | "movies";
type RatingSort = "recent" | "highest" | "lowest";

const SORT_CYCLE: RatingSort[] = ["recent", "highest", "lowest"];

function RatingsSortMenu({
  value,
  onChange,
  onOpenChange,
  locale,
  t,
}: {
  value: RatingSort;
  onChange: (next: RatingSort) => void;
  onOpenChange?: (open: boolean) => void;
  locale: "en" | "ar";
  t: (k: TranslationKey) => string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const innerRef = useRef<HTMLSpanElement | null>(null);
  const [pillWidth, setPillWidth] = useState<number | null>(null);
  const menuPresence = useAnimatedPresence(open, 200);

  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);

  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (!inner) return;
    const measured = inner.getBoundingClientRect().width;
    if (measured > 0) {
      setPillWidth(Math.ceil(measured + 28));
    }
  }, [value, locale]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={locale === "ar" ? "ترتيب التقييمات" : "Sort ratings"}
        onClick={() => setOpen((o) => !o)}
        style={pillWidth ? { width: `${pillWidth}px` } : undefined}
        className={`ep-press h-9 px-3.5 rounded-xl overflow-hidden inline-flex items-center justify-center text-[12px] font-medium shrink-0 cursor-pointer ${
          open
            ? "bg-white/[0.12] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.20),inset_0_-1px_0_rgba(255,255,255,0.05)]"
            : "bg-white/[0.06] hover:bg-white/[0.09] text-white/75 hover:text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.10),inset_0_-1px_0_rgba(255,255,255,0.03)]"
        }`}
      >
        <span ref={innerRef} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <SortArrowsIcon size={12} />
          <span>{t(`ratings.sort.${value}` as TranslationKey)}</span>
        </span>
      </button>

      {menuPresence.mounted && (
        <div
          role="listbox"
          aria-label={locale === "ar" ? "ترتيب التقييمات" : "Sort ratings"}
          className={`${
            menuPresence.exiting ? "ep-ratings-menu-out pointer-events-none" : "ep-ratings-menu-in"
          } ep-glass-submenu absolute end-0 top-[calc(100%+6px)] z-30 min-w-[152px] overflow-hidden rounded-2xl p-2 flex flex-col gap-0.5`}
        >
          {SORT_CYCLE.map((opt) => {
            const active = opt === value;
            return (
              <button
                key={opt}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(opt);
                  const p = usePlayerStore.getState();
                  playSoundCue("tabSlide", { moviePlaying: p.loaded && !p.paused });
                  setOpen(false);
                }}
                className={`ep-press w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-start text-[12px] cursor-pointer hover:bg-white/[0.06] ${
                  active
                    ? "text-white font-medium"
                    : "text-white/60 hover:text-white"
                }`}
              >
                <span className="truncate">{t(`ratings.sort.${opt}` as TranslationKey)}</span>
                {active && <AppCheckIcon size={13} className="text-amber-300/90 shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function resolveEpisodeDisplayLabel(
  item: ResolvedRatingItem,
  seriesTitle: string,
  locale: string,
  fallbackLabel: string,
  officialTitle?: string,
): { label: string; hasNamedTitle: boolean } {
  const raw = (item.entry.title || "").trim();
  let cleaned = raw;
  const escapedSeries = seriesTitle.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (escapedSeries && cleaned) {
    cleaned = cleaned.replace(new RegExp(`^${escapedSeries}\\s*([·\\-—:]\\s*)?`, "i"), "").trim();
  }
  if (cleaned) {
    cleaned = cleaned.replace(/^S\d{1,2}E\d{1,3}\s*([·\\-—:]\s*)?/i, "").trim();
  }
  if (cleaned) return { label: cleaned, hasNamedTitle: true };
  if (officialTitle?.trim()) return { label: officialTitle.trim(), hasNamedTitle: true };
  if (item.episode != null) {
    return {
      label: locale === "ar" ? `الحلقة ${item.episode}` : `Episode ${item.episode}`,
      hasNamedTitle: false,
    };
  }
  return { label: fallbackLabel, hasNamedTitle: false };
}

function formatRatedCountLabel(count: number, locale: string): string {
  if (locale === "ar") {
    return formatPlural("ar", count, {
      zero: "لا توجد تقييمات",
      one: "تقييم واحد",
      two: "تقييمان",
      few: "{count} تقييمات",
      many: "{count} تقييماً",
      other: "{count} تقييم",
    });
  }
  if (count === 0) return "No ratings yet";
  return count === 1 ? "1 rated" : `${count} rated`;
}

function normalizeSearchText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .trim();
}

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

function useMediaPosterUrl(title: string, kind: PosterMediaKind): string | null {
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

  return url;
}

function useSeriesEpisodeTitles(seriesTitle: string): {
  titles: Record<string, string> | null;
  loading: boolean;
} {
  const query = cleanPosterQuery(seriesTitle);
  const [state, setState] = useState<{
    titles: Record<string, string> | null;
    loading: boolean;
  }>(() => {
    if (!query) return { titles: null, loading: false };
    const cached = getCachedShowRatings(query);
    if (cached !== undefined && (cached === null || cached.episodeTitles !== undefined)) {
      return { titles: cached?.episodeTitles ?? null, loading: false };
    }
    return { titles: null, loading: true };
  });

  useEffect(() => {
    if (!query) {
      setState({ titles: null, loading: false });
      return;
    }
    const cached = getCachedShowRatings(query);
    if (cached !== undefined && (cached === null || cached.episodeTitles !== undefined)) {
      setState({ titles: cached?.episodeTitles ?? null, loading: false });
      return;
    }
    let cancelled = false;
    setState((prev) => (prev.loading ? prev : { titles: prev.titles, loading: true }));
    void fetchShowOfficialRatings(query)
      .then((res) => {
        if (!cancelled) {
          setState({ titles: res?.episodeTitles ?? null, loading: false });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({ titles: null, loading: false });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [query]);

  return state;
}

const PosterThumb = memo(function PosterThumb({
  url,
  title,
  size = "md",
}: {
  url: string | null;
  title: string;
  size?: "sm" | "md";
}) {
  const dims = size === "sm" ? "w-9 h-[52px] rounded-lg" : "w-11 h-[64px] rounded-[10px]";
  const initial = (title.trim()[0] || "E").toUpperCase();

  if (url) {
    return (
      <img
        src={url}
        alt=""
        loading="lazy"
        className={`${dims} object-cover shrink-0 bg-white/[0.04] shadow-[0_6px_18px_rgba(0,0,0,0.48)]`}
      />
    );
  }

  return (
    <div
      className={`${dims} shrink-0 bg-white/[0.06] flex items-center justify-center text-white/50 font-semibold ${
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
      <span className="inline-flex items-center px-1.5 py-0.5 text-[11px] font-medium text-white/35">
        —
      </span>
    );
  }
  const palette = getRatingScorePalette(score);
  return (
    <span
      dir="ltr"
      className={`inline-flex items-center gap-1 font-semibold tabular-nums shrink-0 [unicode-bidi:isolate] ${
        compact ? "text-[12px]" : "text-[13px]"
      }`}
      style={{ color: palette.text }}
    >
      <TinyStarIcon size={compact ? 10 : 11} color={palette.text} />
      <span>{formatRatingScore(score)}</span>
      {!compact && <span className="text-[10.5px] text-white/30 font-normal">/10</span>}
    </span>
  );
});

const MovieRatingRow = memo(function MovieRatingRow({
  item,
  isEditing,
  onToggleEdit,
  onDoneEdit,
  locale,
  t,
}: {
  item: ResolvedRatingItem;
  isEditing: boolean;
  onToggleEdit: () => void;
  onDoneEdit: () => void;
  locale: "en" | "ar";
  t: (k: TranslationKey) => string;
}) {
  const posterUrl = useMediaPosterUrl(item.displayTitle, "movie");
  return (
    <div className={`rounded-2xl transition-colors duration-200 ${isEditing ? "bg-white/[0.035]" : ""}`}>
      <button
        type="button"
        onClick={onToggleEdit}
        className={`group relative overflow-hidden w-full px-3 py-2.5 rounded-2xl flex items-center gap-3 text-start cursor-pointer transition-colors duration-200 ${
          isEditing ? "bg-white/[0.075]" : "hover:bg-white/[0.045]"
        }`}
      >
        {posterUrl && (
          <img
            src={posterUrl}
            alt=""
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 h-full w-full object-cover blur-2xl scale-125 transition-opacity duration-300 ${
              isEditing ? "opacity-[0.18]" : "opacity-0 group-hover:opacity-[0.10]"
            }`}
          />
        )}
        <div className="relative z-[1] flex w-full items-center gap-3">
          <PosterThumb url={posterUrl} title={item.displayTitle} />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span dir="auto" className="text-[13.5px] font-semibold text-white truncate rtl:text-right">
                {item.displayTitle}
              </span>
              {item.entry.hearted && (
                <GlassHoverTip label={t("ratings.love")} className="inline-flex items-center shrink-0">
                  <span className="text-rose-400 shrink-0">
                    <HeartIcon filled size={11} />
                  </span>
                </GlassHoverTip>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-white/45">
              <span className="inline-flex items-center gap-1">
                <TinyFilmIcon size={11} />
                {item.mediaKind === "episode"
                  ? formatEpisodeBadge(item.season, item.episode) || t("ratings.episode")
                  : t("ratings.movie")}
              </span>
              {item.entry.updatedAt > 0 && (
                <>
                  <span className="opacity-40">·</span>
                  <span>{formatLocaleDate(item.entry.updatedAt, locale, { month: "short", day: "numeric" })}</span>
                </>
              )}
              {item.partyAverage != null && item.partyVotes != null && (
                <>
                  <span className="opacity-40">·</span>
                  <span className="tabular-nums text-white/55">
                    {locale === "ar" ? "الغرفة" : "Party"} {formatRatingScore(item.partyAverage)}
                  </span>
                </>
              )}
            </div>
          </div>
          <ScoreBadge score={item.entry.score} />
        </div>
      </button>

      <AnimatedCollapse open={isEditing} variant="liquid" durationMs={380} className="ep-ratings-liquid-collapse">
        <InlineRatingEditor item={item} onDone={onDoneEdit} />
      </AnimatedCollapse>
    </div>
  );
});

const SeriesRatingGroup = memo(function SeriesRatingGroup({
  entry,
  isExpanded,
  editingMediaId,
  onToggleSeries,
  onToggleEdit,
  onDoneEdit,
  locale,
  t,
  tPlural,
}: {
  entry: SeriesGroup;
  isExpanded: boolean;
  editingMediaId: string | null;
  onToggleSeries: () => void;
  onToggleEdit: (mediaId: string) => void;
  onDoneEdit: () => void;
  locale: "en" | "ar";
  t: (k: TranslationKey) => string;
  tPlural: ReturnType<typeof useI18n>["tPlural"];
}) {
  const posterUrl = useMediaPosterUrl(entry.seriesTitle, "series");
  const { titles: episodeTitles, loading: titlesLoading } = useSeriesEpisodeTitles(entry.seriesTitle);
  return (
    <div>
      {/* ONLY the series header receives the active/hovered highlight & subtle poster wash */}
      <button
        type="button"
        onClick={onToggleSeries}
        aria-expanded={isExpanded}
        className={`group relative overflow-hidden w-full px-3 py-2.5 rounded-2xl flex items-center gap-3 text-start cursor-pointer transition-colors duration-200 ${
          isExpanded ? "bg-white/[0.08]" : "hover:bg-white/[0.045]"
        }`}
      >
        {posterUrl && (
          <img
            src={posterUrl}
            alt=""
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 h-full w-full object-cover blur-2xl scale-125 transition-opacity duration-300 ${
              isExpanded ? "opacity-[0.18]" : "opacity-0 group-hover:opacity-[0.10]"
            }`}
          />
        )}
        <div className="relative z-[1] flex w-full items-center gap-3">
          <PosterThumb url={posterUrl} title={entry.seriesTitle} />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span dir="auto" className="text-[14px] font-semibold text-white truncate tracking-[-0.01em] rtl:text-right">
                {entry.seriesTitle}
              </span>
              {entry.lovedCount > 0 && (
                <span className="inline-flex items-center gap-0.5 text-[11px] text-rose-400 shrink-0">
                  <HeartIcon filled size={11} />
                  {entry.lovedCount > 1 && <span>{entry.lovedCount}</span>}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-white/45">
              <span className="inline-flex items-center gap-1">
                <TinyLayersIcon size={11} />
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
                  <span className="opacity-40">·</span>
                  <span>{formatLocaleDate(entry.latestUpdatedAt, locale, { month: "short", day: "numeric" })}</span>
                </>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <ScoreBadge score={entry.average} />
            <AppChevronIcon
              size={13}
              direction="down"
              className={`text-white/40 transition-transform duration-300 ease-[var(--spring-fluid)] ${
                isExpanded ? "rotate-180" : "rotate-0"
              }`}
            />
          </div>
        </div>
      </button>

      {/* Episodes sit cleanly on the bare sidebar canvas — clearly subordinated under the highlighted series header */}
      <AnimatedCollapse open={isExpanded} variant="liquid" durationMs={380} className="ep-ratings-liquid-collapse">
        <div className="pt-1.5 pb-2 space-y-0.5">
          {entry.items.map((item) => {
            const isEditing = editingMediaId === item.mediaId;
            const badge = formatEpisodeBadge(item.season, item.episode);
            const officialTitle = badge ? episodeTitles?.[badge] : undefined;
            const epInfo = resolveEpisodeDisplayLabel(
              item,
              entry.seriesTitle,
              locale,
              t("ratings.episode"),
              officialTitle,
            );
            return (
              <div
                key={item.mediaId}
                className={`rounded-xl transition-colors duration-300 ease-out ${
                  isEditing ? "bg-white/[0.035]" : ""
                }`}
              >
                <button
                  type="button"
                  onClick={() => onToggleEdit(item.mediaId)}
                  className={`w-full flex items-center justify-between gap-2 text-start px-3 py-2 rounded-xl transition-colors duration-150 cursor-pointer ${
                    isEditing ? "" : "hover:bg-white/[0.04]"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {badge && (
                      <span className="font-mono text-[10.5px] font-medium text-white/45 tabular-nums shrink-0 w-[44px]">
                        {badge}
                      </span>
                    )}
                    {!epInfo.hasNamedTitle && titlesLoading ? (
                      <span
                        aria-hidden="true"
                        className="ep-glass-shimmer inline-block w-24 h-3 rounded bg-white/[0.06]"
                      />
                    ) : (
                      <span dir="auto" className="text-[12.5px] text-white/85 truncate rtl:text-right">
                        {epInfo.label}
                      </span>
                    )}
                    {item.entry.hearted && (
                      <span className="text-rose-400 shrink-0">
                        <HeartIcon filled size={10} />
                      </span>
                    )}
                  </div>
                  <ScoreBadge score={item.entry.score} compact />
                </button>

                <AnimatedCollapse open={isEditing} variant="liquid" durationMs={380} className="ep-ratings-liquid-collapse">
                  <InlineRatingEditor item={item} onDone={onDoneEdit} />
                </AnimatedCollapse>
              </div>
            );
          })}
        </div>
      </AnimatedCollapse>
    </div>
  );
});

const RATING_SCORES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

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

  const currentScore = item.entry.score >= 1 ? Math.round(item.entry.score) : null;
  const [hoverScore, setHoverScore] = useState<number | null>(null);
  const [morphing, setMorphing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setConfirmDelete(false);
  }, [item.mediaId]);

  useEffect(() => {
    if (!confirmDelete) return;
    const timer = window.setTimeout(() => setConfirmDelete(false), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmDelete]);
  const btnRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const scrubbingRef = useRef(false);
  const scrubScoreRef = useRef<number | null>(null);
  const scrubStartScoreRef = useRef<number | null>(null);
  const scrubMovedRef = useRef(false);
  const prevScoreRef = useRef<number | null>(currentScore);
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });
  const [hoverIndicator, setHoverIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });

  const { locale, t } = useI18n();
  const isAr = locale === "ar";

  useLayoutEffect(() => {
    if (currentScore === null) {
      setIndicator({ left: 0, width: 0 });
      return;
    }
    const btn = btnRefs.current[currentScore];
    if (!btn) return;
    setIndicator({ left: btn.offsetLeft, width: btn.offsetWidth });
  }, [currentScore]);

  useLayoutEffect(() => {
    if (hoverScore === null) {
      setHoverIndicator({ left: 0, width: 0 });
      return;
    }
    const btn = btnRefs.current[hoverScore];
    if (!btn) return;
    setHoverIndicator({ left: btn.offsetLeft, width: btn.offsetWidth });
  }, [hoverScore]);

  useEffect(() => {
    if (prevScoreRef.current !== null && currentScore !== null && prevScoreRef.current !== currentScore) {
      setMorphing(true);
      const timer = window.setTimeout(() => setMorphing(false), 185);
      prevScoreRef.current = currentScore;
      return () => window.clearTimeout(timer);
    }
    prevScoreRef.current = currentScore;
  }, [currentScore]);

  const resolveScoreFromClientX = useCallback((clientX: number): number | null => {
    let bestScore: number | null = null;
    let bestDist = Infinity;
    for (const n of RATING_SCORES) {
      const btn = btnRefs.current[n];
      if (!btn) continue;
      const rect = btn.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const dist = Math.abs(clientX - center);
      if (dist < bestDist) {
        bestDist = dist;
        bestScore = n;
      }
    }
    return bestScore;
  }, []);

  const commitScore = useCallback(
    (score: number, allowToggleOff = true) => {
      if (allowToggleOff && currentScore !== null && currentScore === score) {
        const p = usePlayerStore.getState();
        playRatingScoreSound(0, { moviePlaying: p.loaded && !p.paused, kind: "cancel" });
        if (item.entry.hearted) {
          updatePersonalRating(item.mediaId, { score: 0 });
        } else {
          const removed = deletePersonalRating(item.mediaId);
          if (removed) {
            pushNote(
              "info",
              isAr
                ? `تم حذف تقييم ${item.displayTitle}`
                : `Removed rating for ${item.displayTitle}`,
              5000,
              "rating-removed",
              {
                label: isAr ? "تراجع" : "Undo",
                onClick: () => {
                  restorePersonalRating(item.mediaId, removed);
                },
              },
            );
          }
          onDone();
        }
        return;
      }
      updatePersonalRating(item.mediaId, { score });
      const p = usePlayerStore.getState();
      playRatingScoreSound(score, { moviePlaying: p.loaded && !p.paused, kind: "score" });
    },
    [
      currentScore,
      deletePersonalRating,
      isAr,
      item.displayTitle,
      item.entry.hearted,
      item.mediaId,
      onDone,
      pushNote,
      restorePersonalRating,
      updatePersonalRating,
    ],
  );

  const handleToggleHeart = () => {
    const next = !item.entry.hearted;
    updatePersonalRating(item.mediaId, { hearted: next });
    const p = usePlayerStore.getState();
    playRatingScoreSound(item.entry.score ?? 0, {
      moviePlaying: p.loaded && !p.paused,
      kind: next ? "heart" : "cancel",
    });
  };

  const handleDelete = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    const removed = deletePersonalRating(item.mediaId);
    if (removed) {
      pushNote(
        "info",
        isAr
          ? `تم حذف تقييم ${item.displayTitle}`
          : `Removed rating for ${item.displayTitle}`,
        5000,
        "rating-removed",
        {
          label: isAr ? "تراجع" : "Undo",
          onClick: () => {
            restorePersonalRating(item.mediaId, removed);
          },
        },
      );
    }
    onDone();
  };

  const displayScore = hoverScore ?? (item.entry.score >= 1 ? item.entry.score : null);
  const activePalette = currentScore !== null ? getRatingScorePalette(currentScore) : null;
  const hoverPalette = hoverScore !== null ? getRatingScorePalette(hoverScore) : null;
  const displayPalette = displayScore !== null ? getRatingScorePalette(displayScore) : null;
  const ratingLabelKey =
    displayScore !== null
      ? (`rating.${Math.max(1, Math.min(10, Math.floor(displayScore)))}` as TranslationKey)
      : null;

  const dropletStyle = activePalette
    ? ({
        "--rate-top": activePalette.top,
        "--rate-bot": activePalette.bottom,
        "--rate-glow": activePalette.glow,
      } as CSSProperties)
    : undefined;
  const hoverLensStyle = hoverPalette
    ? ({
        "--hover-top": hoverPalette.top,
        "--hover-bot": hoverPalette.bottom,
        "--hover-glow": hoverPalette.glow,
      } as CSSProperties)
    : undefined;

  return (
    <div className="px-2.5 pt-1 pb-2.5 flex flex-col gap-1.5">
      {/* Recessed dark 1..10 liquid-droplet track nested inside the active row */}
      <div
        dir="ltr"
        onMouseLeave={() => {
          if (!scrubbingRef.current) setHoverScore(null);
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          scrubbingRef.current = true;
          scrubMovedRef.current = false;
          const hit = resolveScoreFromClientX(e.clientX);
          scrubStartScoreRef.current = hit;
          if (hit !== null) {
            scrubScoreRef.current = hit;
            setHoverScore(hit);
          }
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore synthetic pointer capture failure
          }
        }}
        onPointerMove={(e) => {
          if (!scrubbingRef.current) return;
          const hit = resolveScoreFromClientX(e.clientX);
          if (hit !== null) {
            if (scrubScoreRef.current !== hit) {
              const p = usePlayerStore.getState();
              playRatingScrubTick(hit, { moviePlaying: p.loaded && !p.paused });
            }
            if (scrubStartScoreRef.current !== null && hit !== scrubStartScoreRef.current) {
              scrubMovedRef.current = true;
            }
            scrubScoreRef.current = hit;
            setHoverScore(hit);
          }
        }}
        onPointerUp={(e) => {
          if (!scrubbingRef.current) return;
          scrubbingRef.current = false;
          const hit = resolveScoreFromClientX(e.clientX) ?? scrubScoreRef.current;
          const wasMoved = scrubMovedRef.current;
          scrubScoreRef.current = null;
          scrubStartScoreRef.current = null;
          scrubMovedRef.current = false;
          try {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          } catch {
            // ignore
          }
          if (hit !== null) {
            commitScore(hit, !wasMoved);
          }
        }}
        onPointerCancel={() => {
          scrubbingRef.current = false;
          scrubScoreRef.current = null;
          scrubStartScoreRef.current = null;
          scrubMovedRef.current = false;
        }}
        className="bg-black/35 relative flex w-full items-center gap-0.5 p-[3px] rounded-xl select-none touch-none"
      >
        {hoverIndicator.width > 0 &&
          hoverScore !== null &&
          (currentScore === null || hoverScore !== currentScore) && (
            <span
              aria-hidden="true"
              className="ep-rating-hover-lens pointer-events-none absolute top-[3px] bottom-[3px] left-0 rounded-lg transition-[transform,width] duration-150 ease-out"
              style={{
                width: `${hoverIndicator.width}px`,
                transform: `translateX(${hoverIndicator.left}px)`,
                ...hoverLensStyle,
              }}
            />
          )}
        {indicator.width > 0 && currentScore !== null && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-[3px] bottom-[3px] left-0 transition-[transform,width] duration-[420ms] ease-[cubic-bezier(0.22,1.30,0.36,1)]"
            style={{
              width: `${indicator.width}px`,
              transform: `translateX(${indicator.left}px)`,
            }}
          >
            <span
              data-morphing={morphing ? "true" : undefined}
              style={dropletStyle}
              className="ep-rating-droplet-active ep-droplet-core block h-full w-full rounded-lg"
            />
          </span>
        )}
        {RATING_SCORES.map((n) => {
          const active = currentScore === n;
          return (
            <button
              key={n}
              ref={(el) => {
                btnRefs.current[n] = el;
              }}
              type="button"
              aria-label={isAr ? `تقييم ${n} من 10` : `Rate ${n} out of 10`}
              aria-pressed={active}
              onMouseEnter={() => setHoverScore(n)}
              onFocus={() => setHoverScore(n)}
              onBlur={() => setHoverScore((cur) => (cur === n ? null : cur))}
              onClick={(e) => {
                if (e.detail !== 0) return;
                commitScore(n);
              }}
              className={`ep-press relative z-10 flex-1 h-[26px] rounded-lg num text-[11px] flex items-center justify-center cursor-pointer ${
                active ? "text-white font-bold" : "text-white/55 font-medium hover:text-white"
              }`}
            >
              {n}
            </button>
          );
        })}
      </div>

      {/* Quiet single-line readout + heart/delete */}
      <div className="px-1 flex items-center justify-between gap-2">
        <span
          className="text-[11.5px] font-medium truncate transition-colors duration-150"
          style={displayPalette ? { color: displayPalette.text } : undefined}
        >
          {ratingLabelKey ? t(ratingLabelKey) : "—"}
        </span>

        <div className="flex items-center gap-1 shrink-0">
          <GlassHoverTip label={item.entry.hearted ? t("ratings.loved") : t("ratings.love")}>
            <button
              type="button"
              onClick={handleToggleHeart}
              aria-label={item.entry.hearted ? t("ratings.loved") : t("ratings.love")}
              className={`ep-press w-7 h-7 rounded-full flex items-center justify-center cursor-pointer ${
                item.entry.hearted
                  ? "bg-rose-500/15 text-rose-400"
                  : "text-white/45 hover:text-white/85 hover:bg-white/[0.07]"
              }`}
            >
              <HeartIcon filled={Boolean(item.entry.hearted)} size={13} />
            </button>
          </GlassHoverTip>

          {confirmDelete ? (
            <button
              type="button"
              onClick={handleDelete}
              className="ep-press h-7 px-2.5 rounded-full bg-rose-500/20 text-rose-300 text-[11px] font-medium cursor-pointer"
            >
              {t("common.confirmRemove")}
            </button>
          ) : (
            <GlassHoverTip label={t("common.remove")}>
              <button
                type="button"
                onClick={handleDelete}
                aria-label={t("common.remove")}
                className="ep-press w-7 h-7 rounded-full flex items-center justify-center text-white/40 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
              >
                <TrashIcon size={13} />
              </button>
            </GlassHoverTip>
          )}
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
  const { mounted, exiting } = useAnimatedPresence(open, 310);
  const dialogRef = useRef<HTMLElement | null>(null);
  useModalFocusTrap(open && !exiting, dialogRef);

  const { dir, locale, t, tPlural } = useI18n();
  const personalByMediaId = useRatingStore((s) => s.personalByMediaId);
  const partyByMediaId = useRatingStore((s) => s.partyByMediaId);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<RatingFilter>("all");
  const [sort, setSort] = useState<RatingSort>("recent");
  const [expandedSeries, setExpandedSeries] = useState<Record<string, boolean>>({});
  const [editingMediaId, setEditingMediaId] = useState<string | null>(null);
  const sortMenuOpenRef = useRef(false);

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
        if (sortMenuOpenRef.current) return;
        e.preventDefault();
        e.stopPropagation();
        if (editingMediaId) {
          setEditingMediaId(null);
          return;
        }
        if (query.trim().length > 0) {
          setQuery("");
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, editingMediaId, query, onClose]);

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
    const q = normalizeSearchText(query);
    const filtered = resolvedItems.filter((it) => {
      if (filter === "loved" && !it.entry.hearted) return false;
      if (filter === "series" && it.mediaKind !== "episode") return false;
      if (filter === "movies" && it.mediaKind !== "movie") return false;
      if (q) {
        const hay = normalizeSearchText(`${it.displayTitle} ${it.seriesTitle ?? ""} ${it.entry.fileName ?? ""}`);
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

  const handleToggleSeries = useCallback(
    (key: string, currentExpanded: boolean) => {
      setExpandedSeries((prev) => ({ ...prev, [key]: !currentExpanded }));
      const p = usePlayerStore.getState();
      playSoundCue("tabSlide", { moviePlaying: p.loaded && !p.paused });
    },
    [],
  );

  if (!mounted || typeof document === "undefined") return null;

  const avgPalette = stats.average >= 1 ? getRatingScorePalette(stats.average) : null;

  return createPortal(
    <div
      className={`fixed inset-0 z-[100] flex justify-start bg-black/50 ${
        exiting ? "ep-ratings-backdrop-out pointer-events-none" : "ep-ratings-backdrop-in"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={dialogRef}
        role="dialog"
        dir={dir}
        aria-modal="true"
        aria-label={t("ratings.title")}
        className={`ep-ratings-sidebar h-full w-full max-w-[404px] flex flex-col overflow-hidden border-r border-white/[0.07] shadow-[20px_0_60px_rgba(0,0,0,0.6)] ${
          exiting ? "ep-ratings-sidebar-out" : "ep-ratings-sidebar-in"
        }`}
      >
        {/* Spacious Header */}
        <div className="px-5 pt-7 pb-4 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <AppRatingsStarIcon size={17} className="text-amber-300/95 shrink-0" />
              <h2 className="text-[18px] font-semibold text-white tracking-tight truncate">
                {t("ratings.title")}
              </h2>
            </div>
            <div className="mt-1 text-[12px] text-white/45 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
              <span>{formatRatedCountLabel(stats.total, locale)}</span>
              {stats.average >= 1 && avgPalette && (
                <>
                  <span className="opacity-40">·</span>
                  <span className="inline-flex items-center gap-1">
                    {t("ratings.average")}
                    <span className="font-medium inline-flex items-center gap-0.5" style={{ color: avgPalette.text }}>
                      <LtrToken>{formatRatingScore(stats.average)}</LtrToken>
                    </span>
                  </span>
                </>
              )}
              {stats.loved > 0 && (
                <>
                  <span className="opacity-40">·</span>
                  <span className="inline-flex items-center gap-1">
                    <span className="text-rose-400/90 inline-flex">
                      <HeartIcon filled size={10} />
                    </span>
                    <LtrToken>{stats.loved}</LtrToken>
                  </span>
                </>
              )}
            </div>
          </div>

          <GlassHoverTip label={t("common.close")}>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("common.close")}
              className="ep-press w-8 h-8 rounded-full bg-white/[0.05] hover:bg-white/[0.11] flex items-center justify-center text-white/60 hover:text-white cursor-pointer shrink-0"
            >
              <AppCloseIcon size={13} />
            </button>
          </GlassHoverTip>
        </div>

        {/* Always-Visible Native Epilod Search + Sort Row */}
        <div className="px-5 pb-3 flex items-center gap-2 shrink-0">
          <div className="relative flex-1 min-w-0">
            <AppSearchIcon
              size={14}
              className="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 text-white/40"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("ratings.searchPlaceholder")}
              aria-label={t("ratings.searchPlaceholder")}
              className="w-full h-9 ps-9 pe-8 rounded-xl bg-white/[0.06] hover:bg-white/[0.09] focus:bg-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.10),inset_0_-1px_0_rgba(255,255,255,0.03)] focus:shadow-[inset_0_1px_0_rgba(255,255,255,0.20),inset_0_-1px_0_rgba(255,255,255,0.05)] text-[12.5px] text-white placeholder:text-white/38 focus:outline-none transition-[background-color,box-shadow] duration-150"
            />
            {query && (
              <GlassHoverTip label={locale === "ar" ? "مسح البحث" : "Clear search"} className="absolute end-2 top-1/2 -translate-y-1/2 inline-flex">
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label={locale === "ar" ? "مسح البحث" : "Clear search"}
                  className="w-5 h-5 rounded-full flex items-center justify-center text-white/45 hover:text-white hover:bg-white/10 cursor-pointer transition-colors"
                >
                  <AppCloseIcon size={10} />
                </button>
              </GlassHoverTip>
            )}
          </div>

          <RatingsSortMenu
            value={sort}
            onChange={setSort}
            onOpenChange={(isOpen) => {
              sortMenuOpenRef.current = isOpen;
            }}
            locale={locale}
            t={t}
          />
        </div>

        {/* Editorial Sliding Underline Filter Tabs (distinct from Settings pill tray) */}
        {stats.total > 0 && (
          <div className="px-5 pb-3.5 shrink-0">
            <SegmentedTabs<RatingFilter>
              variant="underline"
              className="gap-5"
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
          </div>
        )}

        {/* Content List — exact 20px rail matching header, tabs & search */}
        <div className="ep-menu-scroll flex-1 min-h-0 overflow-y-auto px-5 pb-5">
          {displayEntries.length === 0 ? (
            <div className="py-16 flex flex-col items-center text-center gap-2.5 px-4">
              <div className="w-11 h-11 rounded-full bg-white/[0.045] flex items-center justify-center text-white/35">
                <AppRatingsStarIcon size={18} />
              </div>
              <p className="text-[13.5px] font-medium text-white/80">
                {stats.total === 0 ? t("ratings.emptyTitle") : t("ratings.noMatchesTitle")}
              </p>
              <p className="text-[12px] text-white/40 max-w-[240px] leading-relaxed">
                {stats.total === 0
                  ? t("ratings.emptyHint")
                  : t("ratings.noMatchesHint")}
              </p>
            </div>
          ) : (
            <div key={filter} className="space-y-1.5 ep-ratings-list-in">
              {displayEntries.map((entry) => {
                if (entry.kind === "movie") {
                  const { item } = entry;
                  const isEditing = editingMediaId === item.mediaId;
                  return (
                    <MovieRatingRow
                      key={entry.key}
                      item={item}
                      isEditing={isEditing}
                      onToggleEdit={() => setEditingMediaId(isEditing ? null : item.mediaId)}
                      onDoneEdit={() => setEditingMediaId(null)}
                      locale={locale}
                      t={t}
                    />
                  );
                }

                const isExpanded =
                  expandedSeries[entry.key] ?? displayEntries.length === 1;
                return (
                  <SeriesRatingGroup
                    key={entry.key}
                    entry={entry}
                    isExpanded={isExpanded}
                    editingMediaId={editingMediaId}
                    onToggleSeries={() => handleToggleSeries(entry.key, isExpanded)}
                    onToggleEdit={(mediaId) =>
                      setEditingMediaId(editingMediaId === mediaId ? null : mediaId)
                    }
                    onDoneEdit={() => setEditingMediaId(null)}
                    locale={locale}
                    t={t}
                    tPlural={tPlural}
                  />
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
