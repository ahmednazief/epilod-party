export interface DmStickerDef {
  id: string;
  label: string;
  labelAr?: string;
  emoji: string;
  caption: string;
  captionAr?: string;
  accent: string;
}

export const DM_MOVIE_STICKERS: readonly DmStickerDef[] = [
  { id: "popcorn", label: "Popcorn Ready", labelAr: "الفشار جاهز", emoji: "🍿", caption: "Popcorn's ready!", captionAr: "الفشار جاهز!", accent: "rgba(251, 191, 36, 0.22)" },
  { id: "cinema", label: "Absolute Cinema", labelAr: "سينما مطلقة", emoji: "🎬", caption: "Absolute cinema", captionAr: "تحفة سينمائية", accent: "rgba(139, 92, 246, 0.24)" },
  { id: "shocked", label: "Plot Twist", labelAr: "مفاجأة!", emoji: "🤯", caption: "WHAT A TWIST!", captionAr: "يا لها من مفاجأة!", accent: "rgba(244, 63, 94, 0.24)" },
  { id: "crying", label: "Emotional", labelAr: "مؤثّر", emoji: "🥹", caption: "I'm not crying...", captionAr: "لست أبكي…", accent: "rgba(56, 189, 248, 0.22)" },
  { id: "laughing", label: "Dying", labelAr: "يموت ضحكاً", emoji: "😂", caption: "Peak comedy", captionAr: "قمة الكوميديا", accent: "rgba(250, 204, 21, 0.22)" },
  { id: "spooky", label: "Too Scary", labelAr: "مخيف جداً", emoji: "👻", caption: "Nope nope nope", captionAr: "مستحيل مستحيل", accent: "rgba(168, 85, 247, 0.24)" },
  { id: "binge", label: "One More", labelAr: "حلقة أخيرة", emoji: "📺", caption: "Just one more ep", captionAr: "حلقة واحدة فقط", accent: "rgba(34, 197, 94, 0.22)" },
  { id: "masterpiece", label: "10/10", labelAr: "10/10", emoji: "🌟", caption: "Certified 10/10", captionAr: "عمل لا يُفوّت", accent: "rgba(245, 158, 11, 0.24)" },
];

export function findDmSticker(id: string | null | undefined): DmStickerDef | null {
  if (!id) return null;
  return DM_MOVIE_STICKERS.find((s) => s.id === id) ?? null;
}
