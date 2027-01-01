import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ContinueWatchingItem } from "../../lib/continueWatching";
import type { SeriesProgressEntry } from "../../lib/seriesProgress";
import { useI18n } from "../../i18n";
import { formatPlural } from "../../i18n/plural";
import { AppCloseIcon, ContinuePosterPlaceholderIcon } from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";

export interface LocalLibraryShelfProps {
  items: readonly ContinueWatchingItem[];
  posterByItemId: Record<string, string | null>;
  failedPosters: Record<string, boolean>;
  onPosterError: (itemId: string) => void;
  onOpenSeries: (entry: SeriesProgressEntry) => void;
  onOpenMovie: (item: ContinueWatchingItem) => void;
  onRemoveItem?: (item: ContinueWatchingItem) => void;
  onLocateSeriesFolder?: (entry: SeriesProgressEntry) => void;
  missingSeriesKey?: string | null;
}

export function LocalLibraryShelf({
  items,
  posterByItemId,
  failedPosters,
  onPosterError,
  onOpenSeries,
  onOpenMovie,
  onRemoveItem,
  onLocateSeriesFolder,
  missingSeriesKey = null,
}: LocalLibraryShelfProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollMask, setScrollMask] = useState<{ top: boolean; bottom: boolean }>({
    top: false,
    bottom: false,
  });

  const syncScrollMask = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop > 4;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setScrollMask((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { top, bottom },
    );
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    syncScrollMask();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncScrollMask);
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncScrollMask, items.length, missingSeriesKey]);

  if (items.length === 0) return null;

  const countLabel = formatPlural(
    locale,
    items.length,
    isAr
      ? {
          one: "عنصر واحد",
          two: "عنصران",
          few: "{count} عناصر",
          many: "{count} عنصراً",
          other: "{count} عنصر",
        }
      : {
          one: "{count} item",
          other: "{count} items",
        },
  );

  return (
    <div
      ref={scrollRef}
      onScroll={syncScrollMask}
      data-mask-top={scrollMask.top ? "true" : undefined}
      data-mask-bottom={scrollMask.bottom ? "true" : undefined}
      dir={dir}
      aria-label={isAr ? `مكتبتك المحلية — ${countLabel}` : `Local library — ${countLabel}`}
      className="ep-menu-scroll ep-recents-scroll max-h-[308px] overflow-y-auto px-3 pt-2.5 pb-3 space-y-0.5"
    >
      {items.map((item, idx) => {
        const isSeries = item.kind === "series" && Boolean(item.seriesEntry);
        const isMissing = isSeries && Boolean(missingSeriesKey) && missingSeriesKey === item.seriesEntry?.seriesKey;
        const episodeOrKindLabel =
          item.kind === "series"
            ? item.badgeText?.replace(/^(?:Resume|متابعة)\s+/i, "") || null
            : null;
        const seriesMetaLabel =
          item.kind === "series"
            ? item.seasonLabel && (!episodeOrKindLabel || !/\bS\d+/i.test(episodeOrKindLabel))
              ? episodeOrKindLabel
                ? `${item.seasonLabel} · ${episodeOrKindLabel}`
                : item.seasonLabel
              : episodeOrKindLabel
            : !item.timeLeftLabel
              ? isAr
                ? "فيلم"
                : "Movie"
              : null;
        const posterUrl = !failedPosters[item.id] ? posterByItemId[item.id] : null;
        const progressPct =
          item.progressRatio !== null && item.progressRatio > 0.02
            ? Math.min(100, Math.round(item.progressRatio * 100))
            : null;

        return (
          <div
            key={item.id}
            style={{ animationDelay: `${40 + Math.min(idx, 5) * 45}ms` }}
            className="ep-room-row ep-recent-card-in group relative rounded-[12px] px-3 py-2 min-h-[61px] flex flex-col gap-1.5 text-start"
          >
            <div className="flex items-center gap-2 min-w-0">
              <GlassHoverTip
                label={isAr ? "متابعة بدون إنترنت" : "Resume offline"}
                className="flex-1 flex min-w-0"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (item.kind === "series" && item.seriesEntry) {
                      onOpenSeries(item.seriesEntry);
                    } else {
                      onOpenMovie(item);
                    }
                  }}
                  className="flex-1 flex items-center gap-3 min-w-0 text-start cursor-pointer focus-visible:outline-none"
                >
                  <div className="w-[34px] h-[50px] rounded-[7px] overflow-hidden shrink-0">
                    {posterUrl ? (
                      <img
                        src={posterUrl}
                        alt=""
                        onError={() => onPosterError(item.id)}
                        className="w-full h-full object-cover bg-white/[0.06] ring-1 ring-white/[0.10] shadow-[0_4px_12px_-3px_rgba(0,0,0,0.55)]"
                      />
                    ) : (
                      <div className="ep-room-poster-fallback w-full h-full flex items-center justify-center">
                        <ContinuePosterPlaceholderIcon size={16} className="text-white/35" />
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 flex flex-col justify-center gap-0.5 pe-5">
                    <div
                      dir="auto"
                      className="truncate font-semibold text-[13px] leading-snug text-white rtl:text-right"
                    >
                      {item.title}
                    </div>
                    {(seriesMetaLabel || item.timeLeftLabel) && (
                      <div className="flex items-center gap-1.5 text-[11px] leading-tight text-white/48 min-w-0 overflow-hidden">
                        {seriesMetaLabel && (
                          <span className="text-secondary num shrink-0">{seriesMetaLabel}</span>
                        )}
                        {seriesMetaLabel && item.timeLeftLabel && (
                          <span aria-hidden="true" className="shrink-0">
                            ·
                          </span>
                        )}
                        {item.timeLeftLabel && (
                          <span className="num shrink-0">{item.timeLeftLabel}</span>
                        )}
                      </div>
                    )}
                    {progressPct !== null && (
                      <div
                        aria-hidden="true"
                        className="mt-1.5 h-[2.5px] w-full rounded-full bg-white/[0.08] overflow-hidden pointer-events-none"
                      >
                        <div
                          className="ep-episode-progress-fill block"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    )}
                  </div>
                </button>
              </GlassHoverTip>

              {onRemoveItem && !isMissing && (
                <div className="absolute top-2 end-2 z-10 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-150">
                  <GlassHoverTip label={isAr ? "إزالة" : "Remove"}>
                    <button
                      type="button"
                      aria-label={
                        isAr
                          ? `إزالة ${item.title} من متابعة المشاهدة`
                          : `Remove ${item.title} from continue watching`
                      }
                      onClick={() => onRemoveItem(item)}
                      className="ep-press p-1 rounded-lg text-white/45 hover:text-bad hover:bg-white/[0.08] shrink-0 cursor-pointer"
                    >
                      <AppCloseIcon size={12} />
                    </button>
                  </GlassHoverTip>
                </div>
              )}
            </div>

            {isMissing && item.seriesEntry && onLocateSeriesFolder && (
              <div className="flex items-center justify-between gap-2 ps-[46px] pt-0.5">
                <span className="text-[11px] text-warn truncate">
                  {isAr ? "المجلد غير موجود" : "Folder not found"}
                </span>
                <button
                  type="button"
                  onClick={() => onLocateSeriesFolder(item.seriesEntry!)}
                  className="ep-press px-2.5 py-1 rounded-lg bg-white/[0.1] hover:bg-white/[0.16] text-[11px] font-medium text-white cursor-pointer shrink-0 whitespace-nowrap"
                >
                  {isAr ? "تحديد المجلد" : "Locate folder"}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
