import { useEffect, useMemo, useState } from "react";
import { buildContinueWatchingItems, type ContinueWatchingItem } from "../../lib/continueWatching";
import { fetchMediaPoster, getCachedMediaPoster } from "../../lib/mediaPoster";
import type { SeriesProgressEntry } from "../../lib/seriesProgress";
import { useRecentRoomsStore } from "../../store/useRecentRoomsStore";
import { useResumeStore } from "../../store/useResumeStore";
import { useSeriesProgressStore } from "../../store/useSeriesProgressStore";
import { useI18n } from "../../i18n";
import { AppWatchInviteTicketIcon, AppWatchlistFilmIcon } from "./AppIcons";

interface LibraryCard {
  id: string;
  title: string;
  subtitle: string;
  kind: "series" | "movie";
  progressPct: number;
  seriesEntry?: SeriesProgressEntry;
  movieItem?: ContinueWatchingItem;
}

interface LocalLibraryShelfProps {
  onOpenSeries: (entry: SeriesProgressEntry) => void;
  onOpenMovie: (item: ContinueWatchingItem) => void;
  excludeItemId?: string | null;
}

export function LocalLibraryShelf({
  onOpenSeries,
  onOpenMovie,
  excludeItemId,
}: LocalLibraryShelfProps) {
  const seriesMap = useSeriesProgressStore((s) => s.series);
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const resumeEntries = useResumeStore((s) => s.entries);
  const recentRooms = useRecentRoomsStore((s) => s.rooms);
  const [posterUrls, setPosterUrls] = useState<Record<string, string>>({});

  const cards = useMemo<LibraryCard[]>(() => {
    const out: LibraryCard[] = [];
    const continueItems = buildContinueWatchingItems(seriesMap, resumeEntries, recentRooms, 10);
    for (const item of continueItems) {
      if (excludeItemId && item.id === excludeItemId) continue;
      if (item.kind === "series" && item.seriesEntry) {
        const s = item.seriesEntry;
        const watchedCount = s.watchedKeys?.length ?? 0;
        const total = s.totalEpisodes ?? Math.max(1, watchedCount);
        const pct =
          item.progressRatio !== null
            ? Math.min(100, Math.round(item.progressRatio * 100))
            : Math.min(100, Math.round((watchedCount / total) * 100));
        out.push({
          id: `ser-${s.seriesKey}`,
          title: item.title,
          subtitle:
            item.badgeText ||
            item.timeLeftLabel ||
            (isAr ? `${watchedCount}/${total} حلقة` : `${watchedCount}/${total} eps`),
          kind: "series",
          progressPct: pct,
          seriesEntry: s,
        });
      } else {
        const pct =
          item.progressRatio !== null
            ? Math.min(100, Math.round(item.progressRatio * 100))
            : 0;
        out.push({
          id: `mov-${item.id}`,
          title: item.title,
          subtitle:
            item.timeLeftLabel ||
            item.badgeText ||
            (isAr ? `تمت مشاهدة ${pct}%` : `${pct}% watched`),
          kind: "movie",
          progressPct: pct,
          movieItem: item,
        });
      }
    }
    return out.slice(0, 10);
  }, [seriesMap, resumeEntries, recentRooms, excludeItemId, isAr]);

  useEffect(() => {
    let active = true;
    for (const card of cards) {
      const cached = getCachedMediaPoster(card.title, card.kind);
      if (cached) {
        setPosterUrls((prev) =>
          prev[card.id] === cached ? prev : { ...prev, [card.id]: cached },
        );
        continue;
      }
      void fetchMediaPoster(card.title, card.kind).then((res) => {
        if (!active || !res) return;
        setPosterUrls((prev) =>
          prev[card.id] === res ? prev : { ...prev, [card.id]: res },
        );
      });
    }
    return () => {
      active = false;
    };
  }, [cards]);

  if (cards.length === 0) return null;

  return (
    <section dir={dir} aria-label={isAr ? "مكتبتك المحلية" : "Local cinema library"} className="w-full max-w-[680px] mt-4">
      <div className="mb-2 flex items-center justify-between px-1">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-white/50">
          {isAr ? "مكتبتك المحلية" : "Local Cinema Library"}
        </span>
        <span className="text-[10px] text-white/35 num">
          {isAr
            ? cards.length === 1
              ? "1 عنصر"
              : cards.length === 2
                ? "2 عنصران"
                : cards.length <= 10
                  ? `${cards.length} عناصر`
                  : `${cards.length} عنصر`
            : `${cards.length} ${cards.length === 1 ? "item" : "items"}`}
        </span>
      </div>
      <div className="ep-menu-scroll flex gap-2.5 overflow-x-auto pb-1">
        {cards.map((card) => {
          const poster = posterUrls[card.id];
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => {
                if (card.seriesEntry) onOpenSeries(card.seriesEntry);
                else if (card.movieItem) onOpenMovie(card.movieItem);
              }}
              className="ep-press group relative w-28 shrink-0 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.04] text-start transition hover:border-accent-soft/45 cursor-pointer"
            >
              <div className="relative h-36 w-full bg-gradient-to-br from-violet-950/60 via-[#151128] to-black/80 overflow-hidden">
                {poster ? (
                  <img
                    src={poster}
                    alt={card.title}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-white/40">
                    {card.kind === "series" ? (
                      <AppWatchInviteTicketIcon size={24} />
                    ) : (
                      <AppWatchlistFilmIcon size={24} />
                    )}
                  </div>
                )}
                <div className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/90 via-black/45 to-transparent" />
                <div className="absolute bottom-1.5 inset-x-2">
                  <div className="h-1 w-full rounded-full bg-white/20 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--color-accent)]"
                      style={{ width: `${card.progressPct}%` }}
                    />
                  </div>
                </div>
              </div>
              <div className="p-2">
                <div dir="auto" className="text-[11px] font-semibold text-white truncate rtl:text-right">
                  {card.title}
                </div>
                <div className="text-[9.5px] text-white/50 truncate">{card.subtitle}</div>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
