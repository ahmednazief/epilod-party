import { memo, useMemo, useState } from "react";
import {
  EMOJI_CATEGORY_TABS,
  filterEmojiCatalog,
  isValidReactionEmoji,
  type EmojiCategory,
} from "../../lib/reactions";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { AppCloseIcon, AppSearchIcon } from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";
import { SegmentedTabs } from "./SegmentedTabs";

export interface EmojiPickerTrayProps {
  /** Called when the user picks an emoji from the catalog or pastes a custom one. */
  onSelectEmoji: (emoji: string) => void;
  /** Accessible label for the category segmented tabs. */
  categoryAriaLabel?: string;
  /** Optional id for the search input element. */
  searchInputId?: string;
  /** Optional name for the search input element. */
  searchInputName?: string;
  /** Max height Tailwind class for the scrollable emoji grid (default: `max-h-48`). */
  gridMaxHeightClass?: string;
}

/**
 * Shared searchable, categorized emoji catalog picker used by both Party Chat
 * and Friends Direct Messaging composers.
 */
export const EmojiPickerTray = memo(function EmojiPickerTray({
  onSelectEmoji,
  categoryAriaLabel,
  searchInputId,
  searchInputName,
  gridMaxHeightClass = "max-h-48",
}: EmojiPickerTrayProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const resolvedCategoryAriaLabel = categoryAriaLabel ?? (isAr ? "فئة الإيموجي" : "Emoji category");
  const recentEmojis = useAppStore((s) => s.recentEmojis);
  const reactionPresets = useAppStore((s) => s.reactionPresets);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"all" | EmojiCategory>("all");

  const localizedCategoryTabs = useMemo(() => {
    const arLabels: Record<string, string> = {
      all: "الكل",
      faces: "وجوه",
      hype: "حماس",
      cinema: "سينما",
      hands: "إشارات",
    };
    return EMOJI_CATEGORY_TABS.map((tab) => ({
      ...tab,
      label: isAr ? (arLabels[tab.value] ?? tab.label) : tab.label,
    }));
  }, [isAr]);

  const filteredItems = useMemo(() => {
    const q = query.trim();
    const catalogHits = filterEmojiCatalog(q, category);
    if (!q && category === "all") {
      const seen = new Set<string>();
      const merged: Array<{ emoji: string; name: string }> = [];
      for (const e of recentEmojis) {
        if (!seen.has(e)) {
          seen.add(e);
          merged.push({ emoji: e, name: isAr ? "الأخيرة" : "Recent" });
        }
      }
      for (const emoji of reactionPresets) {
        if (!seen.has(emoji)) {
          seen.add(emoji);
          merged.push({ emoji, name: emoji });
        }
      }
      for (const item of catalogHits) {
        if (!seen.has(item.emoji)) {
          seen.add(item.emoji);
          merged.push({ emoji: item.emoji, name: item.name });
        }
      }
      return merged;
    }
    return catalogHits.map((item) => ({ emoji: item.emoji, name: item.name }));
  }, [category, query, recentEmojis, reactionPresets, isAr]);

  const customEmoji = useMemo(() => {
    const trimmed = query.trim();
    if (!isValidReactionEmoji(trimmed)) return null;
    return filteredItems.some((item) => item.emoji === trimmed) ? null : trimmed;
  }, [query, filteredItems]);

  return (
    <div dir={dir} className="space-y-2">
      <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/25">
        <AppSearchIcon size={12} className="text-muted shrink-0" />
        <input
          id={searchInputId}
          name={searchInputName}
          type="text"
          dir="auto"
          value={query}
          aria-label={isAr ? "ابحث عن إيموجي" : "Search emoji"}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query.trim().length > 0) {
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
            }
          }}
          placeholder={isAr ? "ابحث عن إيموجي…" : "Search emoji…"}
          className="w-full bg-transparent text-[11.5px] text-white placeholder:text-muted focus:outline-none"
        />
        {query && (
          <GlassHoverTip label={isAr ? "مسح البحث" : "Clear search"}>
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label={isAr ? "مسح البحث" : "Clear emoji search"}
              className="text-muted hover:text-white cursor-pointer"
            >
              <AppCloseIcon size={11} />
            </button>
          </GlassHoverTip>
        )}
      </div>
      <SegmentedTabs
        ariaLabel={resolvedCategoryAriaLabel}
        size="xs"
        fullWidth
        value={category}
        items={localizedCategoryTabs}
        onChange={setCategory}
      />
      {customEmoji && (
        <button
          type="button"
          onClick={() => onSelectEmoji(customEmoji)}
          className="ep-glass-primary-pill ep-press w-full h-8 px-3 rounded-full flex items-center justify-between text-[11.5px] font-medium text-white cursor-pointer"
        >
          <span>{isAr ? "إدراج إيموجي مخصص" : "Insert custom emoji"}</span>
          <span className="text-base leading-none">{customEmoji}</span>
        </button>
      )}
      <div className={`ep-menu-scroll ep-chat-feed-mask ${gridMaxHeightClass} overflow-y-auto overflow-x-hidden pe-0.5 py-0.5`}>
        {filteredItems.length > 0 ? (
          <div className="grid grid-cols-8 gap-1">
            {filteredItems.map((item) => (
              <GlassHoverTip key={item.emoji} label={item.name} className="inline-flex w-full">
                <button
                  type="button"
                  aria-label={item.name}
                  onClick={() => onSelectEmoji(item.emoji)}
                  className="ep-reaction-tile h-8 w-full rounded-lg flex items-center justify-center text-[17px] leading-none cursor-pointer"
                >
                  {item.emoji}
                </button>
              </GlassHoverTip>
            ))}
          </div>
        ) : (
          <div className="py-4 text-center text-[11px] text-muted">
            {isAr
              ? <>لا توجد نتائج — الصق أي إيموجي مباشرة (<span dir="ltr" className="inline-block">Win + .</span>)</>
              : "No matching emojis — paste any emoji above (Win + .)"}
          </div>
        )}
      </div>
    </div>
  );
});
