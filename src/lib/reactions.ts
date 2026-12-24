import { getLocale } from "../i18n";
import {
  EMOJI_CATALOG,
  type EmojiCatalogItem,
  type EmojiCategory,
} from "./emojiCatalog";
import {
  DEFAULT_REACTION_EMOJIS,
  isValidReactionEmoji,
  PRESET_REACTIONS,
  REACTION_PRESET_COUNT,
  reorderReactionPresets,
  replaceReactionPresetAt,
  sanitizeReactionPresets,
  type PresetReaction,
} from "./reactionPresets";
import { playReactionSoundCue } from "./soundEffects";
import { resolveEffectiveUsername } from "./syncController";
import { syncSendReaction } from "./syncplay";
import { useAppStore } from "../store/useAppStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { enqueueReactionBurst } from "../store/useReactionStore";
import { useSyncStore } from "../store/useSyncStore";

export {
  DEFAULT_REACTION_EMOJIS,
  EMOJI_CATALOG,
  isValidReactionEmoji,
  PRESET_REACTIONS,
  REACTION_PRESET_COUNT,
  reorderReactionPresets,
  replaceReactionPresetAt,
  sanitizeReactionPresets,
  type EmojiCatalogItem,
  type EmojiCategory,
  type PresetReaction,
};

export const EMOJI_CATEGORY_TABS: ReadonlyArray<{
  value: "all" | EmojiCategory;
  label: string;
}> = [
  { value: "all", label: "All" },
  { value: "faces", label: "Faces" },
  { value: "hype", label: "Hype" },
  { value: "cinema", label: "Cinema" },
  { value: "hands", label: "Hands" },
] as const;

const LABEL_BY_EMOJI: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const preset of PRESET_REACTIONS) {
    map.set(preset.emoji, preset.label);
  }
  for (const item of EMOJI_CATALOG) {
    if (!map.has(item.emoji)) {
      map.set(item.emoji, item.name);
    }
  }
  return map;
})();

export function resolvePresetReactions(emojis: readonly string[]): PresetReaction[] {
  const isAr = getLocale() === "ar";
  return sanitizeReactionPresets(emojis).map((emoji, idx) => {
    const preset = PRESET_REACTIONS.find((p) => p.emoji === emoji);
    const label = isAr
      ? (preset?.labelAr ?? LABEL_BY_EMOJI.get(emoji) ?? "تفاعل")
      : (LABEL_BY_EMOJI.get(emoji) ?? "Reaction");
    return {
      emoji,
      label,
      shortcut: String(idx + 1),
    };
  });
}

const pendingWireCounts = new Map<string, number>();
let wireFlushTimer: number | null = null;
let lastImmediateSentAt = 0;

export function resetReactionsWireQueue(): void {
  pendingWireCounts.clear();
  if (wireFlushTimer !== null) {
    globalThis.clearTimeout(wireFlushTimer);
    wireFlushTimer = null;
  }
}

function flushWireReactions(): void {
  wireFlushTimer = null;
  if (pendingWireCounts.size === 0) return;

  const sync = useSyncStore.getState();
  const app = useAppStore.getState();
  if (sync.status.state !== "connected") {
    pendingWireCounts.clear();
    return;
  }

  for (const [emoji, total] of pendingWireCounts.entries()) {
    let rem = total;
    while (rem > 0) {
      const batch = Math.min(25, rem);
      rem -= batch;
      void syncSendReaction(emoji, app.avatarId, batch).catch(() => undefined);
    }
  }
  pendingWireCounts.clear();
}

export function triggerPartyReaction(
  emoji: string,
  options?: { recordRecent?: boolean; soundMode?: "tap" | "repeat" | "none" },
): void {
  const clean = emoji.trim();
  if (!clean) return;

  const app = useAppStore.getState();
  if (!app.reactionsEnabled) return;

  const sync = useSyncStore.getState();
  const effectiveUser = resolveEffectiveUsername(sync.status, app.username);

  // Instant zero-latency local spawn
  enqueueReactionBurst({
    username: effectiveUser,
    avatarId: app.avatarId,
    emoji: clean,
    count: 1,
    isSelf: true,
    positionSecs: usePlayerStore.getState().positionSecs,
  });

  if (options?.soundMode !== "none") {
    const player = usePlayerStore.getState();
    playReactionSoundCue(clean, {
      moviePlaying: player.loaded && !player.paused,
      repeat: options?.soundMode === "repeat",
    });
  }

  if (options?.recordRecent && !app.reactionPresets.includes(clean)) {
    app.pushRecentEmoji(clean);
  }

  if (sync.status.state !== "connected") {
    return;
  }

  const now = performance.now();
  if (pendingWireCounts.size === 0 && now - lastImmediateSentAt >= 36) {
    lastImmediateSentAt = now;
    void syncSendReaction(clean, app.avatarId, 1).catch(() => undefined);
    return;
  }

  pendingWireCounts.set(clean, Math.min(200, (pendingWireCounts.get(clean) ?? 0) + 1));
  if (wireFlushTimer === null) {
    wireFlushTimer = globalThis.setTimeout(flushWireReactions, 42) as unknown as number;
  }
}

export function filterEmojiCatalog(
  query: string,
  category: "all" | EmojiCategory,
): EmojiCatalogItem[] {
  const q = query.trim().toLowerCase();
  return EMOJI_CATALOG.filter((item) => {
    if (category !== "all" && item.category !== category) {
      return false;
    }
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.keywords.toLowerCase().includes(q) ||
      item.emoji === q
    );
  });
}
