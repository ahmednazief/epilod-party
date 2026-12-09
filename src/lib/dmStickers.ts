export interface DmStickerDef {
  id: string;
  label: string;
  emoji: string;
  caption: string;
  accent: string;
}

export const DM_MOVIE_STICKERS: readonly DmStickerDef[] = [
  { id: "popcorn", label: "Popcorn Ready", emoji: "🍿", caption: "Popcorn's ready!", accent: "rgba(251, 191, 36, 0.22)" },
  { id: "cinema", label: "Absolute Cinema", emoji: "🎬", caption: "Absolute cinema", accent: "rgba(139, 92, 246, 0.24)" },
  { id: "shocked", label: "Plot Twist", emoji: "🤯", caption: "WHAT A TWIST!", accent: "rgba(244, 63, 94, 0.24)" },
  { id: "crying", label: "Emotional", emoji: "🥹", caption: "I'm not crying...", accent: "rgba(56, 189, 248, 0.22)" },
  { id: "laughing", label: "Dying", emoji: "😂", caption: "Peak comedy", accent: "rgba(250, 204, 21, 0.22)" },
  { id: "spooky", label: "Too Scary", emoji: "👻", caption: "Nope nope nope", accent: "rgba(168, 85, 247, 0.24)" },
  { id: "binge", label: "One More", emoji: "📺", caption: "Just one more ep", accent: "rgba(34, 197, 94, 0.22)" },
  { id: "masterpiece", label: "10/10", emoji: "🌟", caption: "Certified 10/10", accent: "rgba(245, 158, 11, 0.24)" },
];

export function findDmSticker(id: string | null | undefined): DmStickerDef | null {
  if (!id) return null;
  return DM_MOVIE_STICKERS.find((s) => s.id === id) ?? null;
}
