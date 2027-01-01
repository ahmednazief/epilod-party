/** @jsxRuntime classic */
/** @jsx svgEl */
/** @jsxFrag svgFrag */

const SVG_ATTR_MAP: Record<string, string> = {
  className: "class",
  fillOpacity: "fill-opacity",
  stopColor: "stop-color",
  stopOpacity: "stop-opacity",
  strokeLinecap: "stroke-linecap",
  strokeLinejoin: "stroke-linejoin",
  strokeOpacity: "stroke-opacity",
  strokeWidth: "stroke-width",
  clipPath: "clip-path",
};

function escXml(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function flattenChildren(children: unknown[], out: string[] = []): string[] {
  for (const child of children) {
    if (child == null || child === false || child === true) continue;
    if (Array.isArray(child)) {
      flattenChildren(child, out);
    } else {
      out.push(String(child));
    }
  }
  return out;
}

function svgFrag({ children }: { children?: unknown[] }): string {
  return flattenChildren(children || []).join("");
}

function svgEl(tag: unknown, props: Record<string, unknown> | null, ...children: unknown[]): string {
  if (typeof tag === "function") {
    return String(tag({ ...(props || {}), children }) ?? "");
  }
  const tagName = String(tag);
  let attrs = "";
  if (props) {
    for (const [rawKey, val] of Object.entries(props)) {
      if (rawKey === "children" || rawKey === "key" || val == null || val === false) continue;
      const key = SVG_ATTR_MAP[rawKey] || rawKey;
      attrs += " " + key + '="' + escXml(val === true ? "" : val) + '"';
    }
  }
  const inner = flattenChildren(children).join("");
  if (!inner) return "<" + tagName + attrs + " />";
  return "<" + tagName + attrs + ">" + inner + "</" + tagName + ">";
}

type AvatarId = string;
type AvatarCategory = "girls" | "boys" | "characters";
type PresetAvatarId = string;
interface AvatarPreset {
  id: PresetAvatarId;
  label: string;
  category: AvatarCategory;
}


type CustomAvatarId = `c1-${string}`;

type AvatarBase = "girl" | "boy";

interface SkinToneOption {
  id: string;
  label: string;
  base: string;
  shadow: string;
  mouthStroke: string;
}

type HairCategory = "short" | "long" | "hijab";

interface HairStyleOption {
  id: string;
  label: string;
  gender: AvatarBase;
  category: HairCategory;
  /** Covers ears naturally (e.g. hijab or full bob), so side ears are hidden */
  hidesEars?: boolean;
}

interface ColorOption {
  id: string;
  label: string;
  hex: string;
  accent?: string;
}

interface BgThemeOption {
  id: string;
  label: string;
  base: string;
  glow: string;
}

interface LabeledOption {
  id: string;
  label: string;
}

interface EyewearOption {
  id: string;
  label: string;
  kind: "none" | "optical" | "sun" | "party";
}

interface HeadwearOption {
  id: string;
  label: string;
  hijabCompatible: boolean;
}

interface CustomAvatarRecipe {
  base: number; // 0: girl, 1: boy
  skinTone: number; // 0..9
  hairStyle: number; // 0..19
  hairOrHijabColor: number; // 0..15
  eyeStyle: number; // 0..9
  eyeColor: number; // 0..11
  browStyle: number; // 0..5
  mouthAndBlush: number; // 0..11
  facialHair: number; // 0..5
  outfitStyle: number; // 0..11
  outfitColor: number; // 0..15
  eyewear: number; // 0..11
  headwear: number; // 0..9
  accColor: number; // 0..11
  bgTheme: number; // 0..15
}

const CUSTOM_AVATAR_PREFIX = "c1-";
const CUSTOM_AVATAR_SLOT_COUNT = 15;
const CUSTOM_AVATARS_STORAGE_KEY = "ep.customAvatars";
const MAX_SAVED_CUSTOM_AVATARS = 4;

const SKIN_TONES: readonly SkinToneOption[] = [
  { id: "porcelain", label: "Porcelain", base: "#FFE7DA", shadow: "#F4CBB6", mouthStroke: "#9D4E59" },
  { id: "ivory", label: "Warm Ivory", base: "#FDE2CE", shadow: "#F0C3A4", mouthStroke: "#9F584A" },
  { id: "peach", label: "Soft Peach", base: "#FCDAC2", shadow: "#EAB896", mouthStroke: "#8D5144" },
  { id: "tan", label: "Light Tan", base: "#F7CFAF", shadow: "#E3B28B", mouthStroke: "#854E3E" },
  { id: "honey", label: "Golden Honey", base: "#F3C19D", shadow: "#DDA37B", mouthStroke: "#85453A" },
  { id: "olive", label: "Warm Olive", base: "#E5B48A", shadow: "#CE976B", mouthStroke: "#7A4236" },
  { id: "caramel", label: "Caramel", base: "#D99E78", shadow: "#C0815A", mouthStroke: "#6B3A2E" },
  { id: "bronze", label: "Warm Bronze", base: "#B87A56", shadow: "#9D6140", mouthStroke: "#5C2E23" },
  { id: "espresso", label: "Rich Espresso", base: "#8D563B", shadow: "#724129", mouthStroke: "#462018" },
  { id: "umber", label: "Deep Umber", base: "#673B28", shadow: "#502B1B", mouthStroke: "#361812" },
] as const;

const HAIR_STYLES: readonly HairStyleOption[] = [
  // ── BOY SHORT (0..7) ─────────────────────────────────────────────────────
  { id: "boy-fade", label: "Clean Fade", gender: "boy", category: "short" },
  { id: "boy-textured", label: "Textured Crop", gender: "boy", category: "short" },
  { id: "boy-curly", label: "Curly Crown", gender: "boy", category: "short" },
  { id: "boy-side-part", label: "Side Part", gender: "boy", category: "short" },
  { id: "boy-curtains", label: "Curtain Flow", gender: "boy", category: "short", hidesEars: true },
  { id: "boy-buzz", label: "Sharp Buzz", gender: "boy", category: "short" },
  { id: "boy-wavy", label: "Wavy Fringe", gender: "boy", category: "short" },
  { id: "boy-undercut", label: "Slick Undercut", gender: "boy", category: "short" },
  // ── BOY LONG (8..13) — strictly masculine medium/long cuts ───────────────
  { id: "boy-wolf", label: "Modern Mullet", gender: "boy", category: "long" },
  { id: "boy-shoulder", label: "Slick Back Flow", gender: "boy", category: "long" },
  { id: "boy-manbun", label: "Samurai Knot", gender: "boy", category: "long" },
  { id: "boy-long-curl", label: "Surfer Flow", gender: "boy", category: "long" },
  { id: "boy-dreads", label: "Locs Flow", gender: "boy", category: "long" },
  { id: "boy-curtain-long", label: "Long Curtains", gender: "boy", category: "long" },
  // ── GIRL SHORT (12..17) — strictly feminine short cuts ───────────────────
  { id: "girl-pixie", label: "Sleek Pixie", gender: "girl", category: "short" },
  { id: "girl-french-bob", label: "French Bob", gender: "girl", category: "short", hidesEars: true },
  { id: "girl-chin-bob", label: "Chin Bob", gender: "girl", category: "short", hidesEars: true },
  { id: "girl-wavy-lob", label: "Wavy Lob", gender: "girl", category: "short", hidesEars: true },
  { id: "girl-curly-bob", label: "Fluffy Curls", gender: "girl", category: "short", hidesEars: true },
  { id: "girl-wolf", label: "Soft Wolf Cut", gender: "girl", category: "short", hidesEars: true },
  // ── GIRL LONG (18..27) — strictly feminine long cuts ─────────────────────
  { id: "girl-sleek", label: "Sleek Long", gender: "girl", category: "long" },
  { id: "girl-waves", label: "Long Waves", gender: "girl", category: "long", hidesEars: true },
  { id: "girl-curls", label: "Long Curls", gender: "girl", category: "long", hidesEars: true },
  { id: "girl-ponytail", label: "High Ponytail", gender: "girl", category: "long" },
  { id: "girl-twintails", label: "Twin Tails", gender: "girl", category: "long" },
  { id: "girl-buns", label: "Space Buns", gender: "girl", category: "long" },
  { id: "girl-braids", label: "Twin Braids", gender: "girl", category: "long", hidesEars: true },
  { id: "girl-halfup", label: "Half-Up", gender: "girl", category: "long" },
  { id: "girl-hime", label: "Hime Cut", gender: "girl", category: "long", hidesEars: true },
  { id: "girl-side-sweep", label: "Glam Sweep", gender: "girl", category: "long", hidesEars: true },
  // ── GIRL HIJAB (28..31) ──────────────────────────────────────────────────
  { id: "hijab-classic", label: "Classic Hijab", gender: "girl", category: "hijab", hidesEars: true },
  { id: "hijab-modern", label: "Modern Wrap", gender: "girl", category: "hijab", hidesEars: true },
  { id: "hijab-sport", label: "Sport Hijab", gender: "girl", category: "hijab", hidesEars: true },
  { id: "hijab-pleated", label: "Pleated Hijab", gender: "girl", category: "hijab", hidesEars: true },
] as const;

const HAIR_COLORS: readonly ColorOption[] = [
  { id: "midnight", label: "Midnight Black", hex: "#18121E", accent: "#31263D" },
  { id: "espresso", label: "Dark Espresso", hex: "#2A1815", accent: "#452924" },
  { id: "chestnut", label: "Warm Chestnut", hex: "#68331B", accent: "#8A4626" },
  { id: "caramel", label: "Caramel", hex: "#9A541C", accent: "#BA6B2B" },
  { id: "amber", label: "Golden Amber", hex: "#D97706", accent: "#F59E0B" },
  { id: "honey-blonde", label: "Honey Blonde", hex: "#EAB308", accent: "#FDE047" },
  { id: "platinum", label: "Silver Platinum", hex: "#CBD5E1", accent: "#E2E8F0" },
  { id: "auburn", label: "Rich Auburn", hex: "#881337", accent: "#BE123C" },
  { id: "plum", label: "Deep Plum", hex: "#3B1A2B", accent: "#582841" },
  { id: "violet", label: "Amethyst Violet", hex: "#5B21B6", accent: "#7C3AED" },
  { id: "lavender", label: "Pastel Lavender", hex: "#A78BFA", accent: "#C4B5FD" },
  { id: "sakura", label: "Sakura Rose", hex: "#F472B6", accent: "#F9A8D4" },
  { id: "crimson", label: "Crimson Red", hex: "#DC2626", accent: "#F87171" },
  { id: "teal", label: "Ocean Teal", hex: "#0F766E", accent: "#2DD4BF" },
  { id: "cobalt", label: "Cobalt Blue", hex: "#1D4ED8", accent: "#60A5FA" },
  { id: "slate", label: "Charcoal Slate", hex: "#334155", accent: "#64748B" },
] as const;

const HIJAB_COLORS: readonly ColorOption[] = [
  { id: "pearl-cream", label: "Pearl Cream", hex: "#F5EFE6", accent: "#D9CEBE" },
  { id: "warm-sand", label: "Warm Sand", hex: "#D9C3A9", accent: "#B89E82" },
  { id: "mocha-taupe", label: "Mocha Taupe", hex: "#9B7B69", accent: "#7A5D4D" },
  { id: "dusty-rose", label: "Dusty Rose", hex: "#D48494", accent: "#B06171" },
  { id: "berry-mauve", label: "Berry Mauve", hex: "#8D4A67", accent: "#69314A" },
  { id: "burgundy", label: "Burgundy", hex: "#7F1D3A", accent: "#5E1228" },
  { id: "sage-olive", label: "Sage Olive", hex: "#7A937E", accent: "#59705D" },
  { id: "deep-emerald", label: "Deep Emerald", hex: "#0F5E4D", accent: "#094235" },
  { id: "slate-blue", label: "Slate Blue", hex: "#56708E", accent: "#3E546E" },
  { id: "midnight-navy", label: "Midnight Navy", hex: "#1E294A", accent: "#121A33" },
  { id: "lavender-mist", label: "Lavender Mist", hex: "#A898D6", accent: "#8372B5" },
  { id: "terracotta", label: "Terracotta", hex: "#B95C42", accent: "#91412B" },
  { id: "soft-blush", label: "Soft Blush", hex: "#F3C5CE", accent: "#D49BA6" },
  { id: "ivory", label: "Pure Ivory", hex: "#FAF8F5", accent: "#DCD6CC" },
  { id: "charcoal", label: "Charcoal", hex: "#374151", accent: "#1F2937" },
  { id: "obsidian", label: "Obsidian Black", hex: "#181822", accent: "#0E0E14" },
] as const;

const EYE_STYLES: readonly LabeledOption[] = [
  { id: "sparkle", label: "Cute Sparkle" },
  { id: "wink", label: "Playful Wink" },
  { id: "lashes", label: "Soft Lashes" },
  { id: "calm", label: "Calm Half-Lid" },
  { id: "happy-arcs", label: "Happy Arcs" },
  { id: "starry", label: "Starry Eyes" },
  { id: "confident", label: "Cool Confident" },
  { id: "cat", label: "Cat Cute" },
  { id: "focused", label: "Focused" },
  { id: "cozy", label: "Cozy Smile" },
] as const;

const EYE_COLORS: readonly ColorOption[] = [
  { id: "obsidian", label: "Obsidian", hex: "#1D1632" },
  { id: "espresso", label: "Espresso", hex: "#3B1D0E" },
  { id: "hazel", label: "Warm Hazel", hex: "#784421" },
  { id: "amber", label: "Honey Amber", hex: "#B45309" },
  { id: "emerald", label: "Emerald", hex: "#047857" },
  { id: "teal", label: "Teal", hex: "#0F766E" },
  { id: "sky", label: "Sky Blue", hex: "#0284C7" },
  { id: "sapphire", label: "Sapphire", hex: "#1E40AF" },
  { id: "amethyst", label: "Amethyst", hex: "#6D28D9" },
  { id: "rose", label: "Rose", hex: "#BE185D" },
  { id: "silver", label: "Silver", hex: "#475569" },
  { id: "crimson", label: "Crimson", hex: "#991B1B" },
] as const;

const BROW_STYLES: readonly LabeledOption[] = [
  { id: "soft", label: "Soft Natural" },
  { id: "arched", label: "Clean Arched" },
  { id: "straight", label: "Straight Cool" },
  { id: "thick", label: "Expressive" },
  { id: "gentle", label: "Cute Gentle" },
  { id: "none", label: "None" },
] as const;

const MOUTH_STYLES: readonly LabeledOption[] = [
  { id: "smile-blush", label: "Warm + Blush" },
  { id: "smile", label: "Warm Smile" },
  { id: "grin-blush", label: "Happy + Blush" },
  { id: "grin", label: "Happy Grin" },
  { id: "cat-blush", label: "Cute :3" },
  { id: "smirk", label: "Smirk" },
  { id: "o-blush", label: "Surprised o" },
  { id: "calm", label: "Calm Subtle" },
  { id: "playful", label: "Playful" },
  { id: "pout-blush", label: "Soft Pout" },
  { id: "cheerful", label: "Cheerful" },
  { id: "neutral", label: "Cool Neutral" },
] as const;

const FACIAL_HAIR_STYLES: readonly LabeledOption[] = [
  { id: "none", label: "Clean Shaven" },
  { id: "stubble", label: "Soft Stubble" },
  { id: "mustache", label: "Cute Mustache" },
  { id: "goatee", label: "Clean Goatee" },
  { id: "boxed-beard", label: "Neat Beard" },
  { id: "chin-tuft", label: "Chin Tuft" },
] as const;

const OUTFIT_STYLES: readonly LabeledOption[] = [
  { id: "hoodie", label: "Cozy Hoodie" },
  { id: "varsity", label: "Varsity Jacket" },
  { id: "sweater", label: "Crewneck" },
  { id: "scarf", label: "Sweater + Scarf" },
  { id: "preppy", label: "Preppy Collar" },
  { id: "tech-zip", label: "Zip Jacket" },
  { id: "tee", label: "Graphic Tee" },
  { id: "cardigan", label: "Cardigan" },
  { id: "streetwear", label: "Streetwear" },
  { id: "vest", label: "Cinema Vest" },
  { id: "astro", label: "Space Suit" },
  { id: "turtleneck", label: "Turtleneck" },
] as const;

const OUTFIT_COLORS: readonly ColorOption[] = [
  { id: "amethyst", label: "Amethyst", hex: "#8B5CF6", accent: "#EDE9FE" },
  { id: "indigo", label: "Indigo", hex: "#6366F1", accent: "#E0E7FF" },
  { id: "cobalt", label: "Cobalt", hex: "#3B82F6", accent: "#DBEAFE" },
  { id: "teal", label: "Teal", hex: "#14B8A6", accent: "#CCFBF1" },
  { id: "emerald", label: "Emerald", hex: "#10B981", accent: "#ECFDF5" },
  { id: "rose", label: "Rose Pink", hex: "#F472B6", accent: "#FDF2F8" },
  { id: "crimson", label: "Crimson", hex: "#E11D48", accent: "#FFE4E6" },
  { id: "amber", label: "Amber", hex: "#F59E0B", accent: "#FEF3C7" },
  { id: "slate", label: "Charcoal", hex: "#334155", accent: "#CBD5E1" },
  { id: "cream", label: "Pearl Cream", hex: "#F3EFEA", accent: "#475569" },
  { id: "lavender", label: "Lavender", hex: "#A855F7", accent: "#F5F3FF" },
  { id: "coral", label: "Coral", hex: "#FB7185", accent: "#FFF1F2" },
  { id: "forest", label: "Forest", hex: "#047857", accent: "#D1FAE5" },
  { id: "mint", label: "Mint", hex: "#2DD4BF", accent: "#F0FDFA" },
  { id: "mocha", label: "Mocha", hex: "#78350F", accent: "#FEF3C7" },
  { id: "obsidian", label: "Obsidian", hex: "#18181B", accent: "#A1A1AA" },
] as const;

const EYEWEAR_OPTIONS: readonly EyewearOption[] = [
  { id: "none", label: "No Glasses", kind: "none" },
  { id: "rx-round", label: "Round Optical", kind: "optical" },
  { id: "rx-rect", label: "Square Optical", kind: "optical" },
  { id: "rx-browline", label: "Browline Optical", kind: "optical" },
  { id: "rx-cat-eye", label: "Cat-Eye Optical", kind: "optical" },
  { id: "rx-oversized", label: "Oversized Optical", kind: "optical" },
  { id: "sun-wayfarer", label: "Wayfarer Shades", kind: "sun" },
  { id: "sun-aviator", label: "Aviator Shades", kind: "sun" },
  { id: "sun-round", label: "Round Shades", kind: "sun" },
  { id: "sun-rose-gradient", label: "Tinted Shades", kind: "sun" },
  { id: "sun-cyber-visor", label: "Cyber Visor", kind: "sun" },
  { id: "cinema-3d", label: "3D Cinema", kind: "party" },
] as const;

const HEADWEAR_OPTIONS: readonly HeadwearOption[] = [
  { id: "none", label: "None", hijabCompatible: true },
  { id: "headphones", label: "Headphones", hijabCompatible: true },
  { id: "cat-headset", label: "Cat Headset", hijabCompatible: true },
  { id: "beanie", label: "Knit Beanie", hijabCompatible: false },
  { id: "cap-forward", label: "Baseball Cap", hijabCompatible: false },
  { id: "cap-back", label: "Backwards Cap", hijabCompatible: false },
  { id: "beret", label: "Velvet Beret", hijabCompatible: false },
  { id: "clip-star", label: "Star Clip", hijabCompatible: true },
  { id: "clip-flower", label: "Flower Clip", hijabCompatible: true },
  { id: "crown-mini", label: "Mini Crown", hijabCompatible: true },
] as const;

const ACC_COLORS: readonly ColorOption[] = [
  { id: "obsidian", label: "Obsidian", hex: "#1E293B", accent: "#475569" },
  { id: "gold", label: "Gold", hex: "#F59E0B", accent: "#FDE047" },
  { id: "silver", label: "Silver", hex: "#CBD5E1", accent: "#F8FAFC" },
  { id: "rose-gold", label: "Rose Gold", hex: "#F472B6", accent: "#FBCFE8" },
  { id: "amethyst", label: "Amethyst", hex: "#8B5CF6", accent: "#C4B5FD" },
  { id: "amber", label: "Amber", hex: "#EA580C", accent: "#FDBA74" },
  { id: "cyan", label: "Cyan", hex: "#06B6D4", accent: "#67E8F9" },
  { id: "pearl", label: "Pearl White", hex: "#F1F5F9", accent: "#FFFFFF" },
  { id: "tortoise", label: "Tortoiseshell", hex: "#78350F", accent: "#D97706" },
  { id: "crimson", label: "Crimson", hex: "#E11D48", accent: "#FDA4AF" },
  { id: "mint", label: "Mint", hex: "#10B981", accent: "#6EE7B7" },
  { id: "cobalt", label: "Cobalt", hex: "#2563EB", accent: "#93C5FD" },
] as const;

const BG_THEMES: readonly BgThemeOption[] = [
  { id: "violet-night", label: "Violet Night", base: "#3B1D6E", glow: "#6D28D9" },
  { id: "indigo-dusk", label: "Indigo Dusk", base: "#1E1B4B", glow: "#4338CA" },
  { id: "sakura-velvet", label: "Sakura Velvet", base: "#50183D", glow: "#BE185D" },
  { id: "royal-plum", label: "Royal Plum", base: "#2E1065", glow: "#7C3AED" },
  { id: "midnight-blue", label: "Midnight Blue", base: "#172554", glow: "#2563EB" },
  { id: "deep-teal", label: "Deep Teal", base: "#0F3A42", glow: "#0D9488" },
  { id: "emerald-dark", label: "Emerald", base: "#132F28", glow: "#059669" },
  { id: "amber-cinema", label: "Warm Amber", base: "#2B190E", glow: "#EA580C" },
  { id: "crimson-noir", label: "Crimson Noir", base: "#31101C", glow: "#E11D48" },
  { id: "obsidian-slate", label: "Obsidian", base: "#0F172A", glow: "#475569" },
  { id: "rose-berry", label: "Rose Berry", base: "#3B1228", glow: "#EC4899" },
  { id: "mint-lagoon", label: "Mint Lagoon", base: "#0B2E33", glow: "#2DD4BF" },
  { id: "aurora-sky", label: "Aurora Sky", base: "#0F2933", glow: "#0EA5E9" },
  { id: "espresso-gold", label: "Espresso Gold", base: "#261A12", glow: "#D97706" },
  { id: "amethyst-haze", label: "Amethyst Haze", base: "#321A4A", glow: "#9333EA" },
  { id: "starlight", label: "Starlight", base: "#18122B", glow: "#6366F1" },
] as const;

function isHijabStyle(hairStyleIdx: number): boolean {
  const style = HAIR_STYLES[clampIndex(hairStyleIdx, HAIR_STYLES.length)];
  return style.category === "hijab";
}

function getHairStyleLabel(hairStyleIdx: number, _isGirl?: boolean): string {
  const style = HAIR_STYLES[clampIndex(hairStyleIdx, HAIR_STYLES.length)];
  return style.label;
}

function getDefaultHairForBase(base: AvatarBase, category?: HairCategory): number {
  const idx = HAIR_STYLES.findIndex(
    (h) => h.gender === base && (category ? h.category === category : true),
  );
  if (idx >= 0) return idx;
  return base === "girl" ? 18 : 0;
}

function coerceHairForBase(hairStyleIdx: number, base: AvatarBase): number {
  const clamped = clampIndex(hairStyleIdx, HAIR_STYLES.length);
  const current = HAIR_STYLES[clamped];
  if (current && current.gender === base) return clamped;
  return getDefaultHairForBase(base, current?.category === "hijab" && base === "boy" ? "short" : current?.category);
}

function isHeadwearCompatibleWithHijab(headwearIdx: number): boolean {
  const hw = HEADWEAR_OPTIONS[clampIndex(headwearIdx, HEADWEAR_OPTIONS.length)];
  return hw.hijabCompatible;
}

function clampIndex(value: number, length: number): number {
  if (!Number.isFinite(value) || length <= 0) return 0;
  return Math.abs(Math.floor(value)) % length;
}

function isValidCustomAvatarId(raw: string): raw is CustomAvatarId {
  return /^c1-[0-9a-z]{14,18}$/.test(raw);
}

const SLOT_LIMITS: readonly number[] = [
  2, // 0: base
  SKIN_TONES.length, // 1: skinTone
  HAIR_STYLES.length, // 2: hairStyle
  HAIR_COLORS.length, // 3: hairOrHijabColor (16 for both hair & hijab)
  EYE_STYLES.length, // 4: eyeStyle
  EYE_COLORS.length, // 5: eyeColor
  BROW_STYLES.length, // 6: browStyle
  MOUTH_STYLES.length, // 7: mouthAndBlush
  FACIAL_HAIR_STYLES.length, // 8: facialHair
  OUTFIT_STYLES.length, // 9: outfitStyle
  OUTFIT_COLORS.length, // 10: outfitColor
  EYEWEAR_OPTIONS.length, // 11: eyewear
  HEADWEAR_OPTIONS.length, // 12: headwear
  ACC_COLORS.length, // 13: accColor
  BG_THEMES.length, // 14: bgTheme
];

function encodeCustomAvatar(recipe: CustomAvatarRecipe): CustomAvatarId {
  const slots = [
    recipe.base,
    recipe.skinTone,
    recipe.hairStyle,
    recipe.hairOrHijabColor,
    recipe.eyeStyle,
    recipe.eyeColor,
    recipe.browStyle,
    recipe.mouthAndBlush,
    recipe.facialHair,
    recipe.outfitStyle,
    recipe.outfitColor,
    recipe.eyewear,
    recipe.headwear,
    recipe.accColor,
    recipe.bgTheme,
  ];
  const encoded = slots
    .map((val, idx) => clampIndex(val, SLOT_LIMITS[idx]).toString(36))
    .join("");
  return `${CUSTOM_AVATAR_PREFIX}${encoded}` as CustomAvatarId;
}

function decodeCustomAvatar(raw: string): CustomAvatarRecipe {
  const body = raw.startsWith(CUSTOM_AVATAR_PREFIX)
    ? raw.slice(CUSTOM_AVATAR_PREFIX.length)
    : "";
  const slot = (idx: number, fallback = 0): number => {
    const ch = body[idx];
    if (!ch) return fallback;
    const parsed = Number.parseInt(ch, 36);
    if (!Number.isFinite(parsed) || parsed < 0) return fallback;
    return clampIndex(parsed, SLOT_LIMITS[idx]);
  };
  const base = slot(0, 0);
  return {
    base,
    skinTone: slot(1, 1),
    hairStyle: coerceHairForBase(slot(2, base === 1 ? 0 : 18), base === 1 ? "boy" : "girl"),
    hairOrHijabColor: slot(3, 0),
    eyeStyle: slot(4, 0),
    eyeColor: slot(5, 0),
    browStyle: slot(6, 0),
    mouthAndBlush: slot(7, 0),
    facialHair: slot(8, 0),
    outfitStyle: slot(9, 0),
    outfitColor: slot(10, 0),
    eyewear: slot(11, 0),
    headwear: slot(12, 0),
    accColor: slot(13, 0),
    bgTheme: slot(14, 0),
  };
}



function BackHairLayer({
  styleId,
  color,
  accent,
}: {
  styleId: string;
  color: string;
  accent: string;
  isGirl?: boolean;
}): any {
  switch (styleId) {
    // ── BOY SHORT (0..7) — match crown cleanly with zero double-shell halo ────
    case "boy-fade":
      return (
        <path
          d="M16.4 30.5 C16.6 16.2 23.6 13.0 32 13.0 C40.4 13.0 47.4 16.2 47.6 30.5 L45 33 L19 33 Z"
          fill={color}
        />
      );
    case "boy-textured":
      return (
        <path
          d="M16.0 30.8 C16.2 16.0 23.2 12.6 32 12.6 C40.8 12.6 47.8 16.0 48.0 30.8 L45.5 33 L18.5 33 Z"
          fill={color}
        />
      );
    case "boy-curly":
      return (
        <g>
          <path
            d="M15.4 30.2 C14.6 25.8 15.2 21.0 17.6 18.2 C18.6 14.4 22.0 12.2 26.2 12.4 C29.0 10.8 35.0 10.8 37.8 12.4 C42.0 12.2 45.4 14.4 46.4 18.2 C48.8 21.0 49.4 25.8 48.6 30.2 L45.5 33.5 L18.5 33.5 Z"
            fill={color}
          />
        </g>
      );
    case "boy-side-part":
      return (
        <path
          d="M16.2 31 C16.4 16.0 23.6 12.8 32.4 12.8 C41.0 12.8 47.6 16.2 47.8 31 L45.5 33.5 L18.5 33.5 Z"
          fill={color}
        />
      );
    case "boy-curtains":
      return (
        <g>
          <path
            d="M15.2 32.5 C15.4 16.0 22.8 12.8 32 12.8 C41.2 12.8 48.6 16.0 48.8 32.5 C48.6 37.5 46.4 40.8 43.2 42 L20.8 42 C17.6 40.8 15.4 37.5 15.2 32.5 Z"
            fill={color}
          />
          <path
            d="M15.4 33 C16 38 18 41 21 42 L43 42 C46 41 48 38 48.6 33 Z"
            fill="#000000"
            fillOpacity="0.22"
          />
        </g>
      );
    case "boy-buzz":
      return (
        <path
          d="M16.8 29.0 C17.0 16.8 23.8 13.8 32 13.8 C40.2 13.8 47.0 16.8 47.2 29.0 Z"
          fill={color}
        />
      );
    case "boy-wavy":
      return (
        <path
          d="M15.8 31 C16.0 16.0 23.2 12.6 32 12.6 C40.8 12.6 48.0 16.0 48.2 31 L45.5 33.5 L18.5 33.5 Z"
          fill={color}
        />
      );
    case "boy-undercut":
      return (
        <path
          d="M16.2 29.8 C16.6 15.6 23.8 11.8 32.4 11.8 C41.0 11.8 47.4 15.6 47.8 29.8 L45.5 32.5 L18.5 32.5 Z"
          fill={color}
        />
      );

    // ── BOY LONG (8..13) — seamless tapered nape flow (no detached boxes) ───
    case "boy-wolf":
      return (
        <g>
          <path
            d="M15.6 30.5 C15.8 16.0 22.8 12.6 32 12.6 C41.2 12.6 48.2 16.0 48.4 30.5 C49.2 35.8 48.2 40.5 46.5 44.5 C43.8 43.2 41.2 44.8 38.2 45.8 C35.5 44.5 28.5 44.5 25.8 45.8 C22.8 44.8 20.2 43.2 17.5 44.5 C15.8 40.5 14.8 35.8 15.6 30.5 Z"
            fill={color}
          />
          <path
            d="M16.5 33 C16.5 38 17.8 42.2 19 44.5 L45 44.5 C46.2 42.2 47.5 38 47.5 33 Z"
            fill="#000000"
            fillOpacity="0.24"
          />
        </g>
      );
    case "boy-shoulder":
      return (
        <g>
          <path
            d="M15.6 31 C15.8 15.2 23.0 11.6 32 11.6 C41.0 11.6 48.2 15.2 48.4 31 C49.4 36.8 48.2 41.8 45.6 45 C41.5 43.8 22.5 43.8 18.4 45 C15.8 41.8 14.6 36.8 15.6 31 Z"
            fill={color}
          />
          <path
            d="M16 33 C16 38.5 17.5 42.5 19.5 44.5 L44.5 44.5 C46.5 42.5 48 38.5 48 33 Z"
            fill="#000000"
            fillOpacity="0.24"
          />
        </g>
      );
    case "boy-manbun":
      return (
        <g>
          {/* Centered top-back bun anchored behind crown */}
          <circle cx="32" cy="10.4" r="4.4" fill={color} />
          <path
            d="M28.4 12.2 Q32 13.6 35.6 12.2"
            fill="none"
            stroke={accent}
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <path
            d="M16.6 29.5 C17.0 16.2 23.6 12.8 32 12.8 C40.4 12.8 47.0 16.2 47.4 29.5 L45.5 34 L18.5 34 Z"
            fill={color}
          />
        </g>
      );
    case "boy-long-curl":
      return (
        <g>
          <path
            d="M15.0 30.8 C14.4 25.5 15.4 20.5 17.8 17.5 C19.5 13.8 25.0 12.0 32 12.0 C39.0 12.0 44.5 13.8 46.2 17.5 C48.6 20.5 49.6 25.5 49.0 30.8 C50.4 35.2 49.6 40.5 46.2 43.8 C43.2 45.2 39.2 44.2 36.0 45.2 C33.5 46.0 30.5 46.0 28.0 45.2 C24.8 44.2 20.8 45.2 17.8 43.8 C14.4 40.5 13.6 35.2 15.0 30.8 Z"
            fill={color}
          />
          <path
            d="M15.8 33.5 C16.2 39 18 42.8 20.5 44.8 L43.5 44.8 C46 42.8 47.8 39 48.2 33.5 Z"
            fill="#000000"
            fillOpacity="0.24"
          />
        </g>
      );
    case "boy-dreads":
      return (
        <g>
          <path
            d="M15.2 30.5 C15.4 15.8 22.8 12.4 32 12.4 C41.2 12.4 48.6 15.8 48.8 30.5 C49.4 36.5 48.5 42.0 45.8 45.6 C44.2 45.6 43.0 44.6 42.0 43.2 C41.0 44.8 39.5 45.8 37.8 45.6 C36.6 45.4 35.2 44.4 32 44.4 C28.8 44.4 27.4 45.4 26.2 45.6 C24.5 45.8 23.0 44.8 22.0 43.2 C21.0 44.6 19.8 45.6 18.2 45.6 C15.5 42.0 14.6 36.5 15.2 30.5 Z"
            fill={color}
          />
          <path
            d="M16 33.5 L48 33.5 L45.5 44.8 L18.5 44.8 Z"
            fill="#000000"
            fillOpacity="0.24"
          />
        </g>
      );
    case "boy-curtain-long":
      return (
        <g>
          <path
            d="M14.8 32 C15.0 15.8 22.6 12.6 32 12.6 C41.4 12.6 49.0 15.8 49.2 32 C49.6 38.2 48.0 43.5 44.2 46.2 C40.2 44.8 23.8 44.8 19.8 46.2 C16.0 43.5 14.4 38.2 14.8 32 Z"
            fill={color}
          />
          <path
            d="M15.5 33.5 C16 39.2 17.8 43.5 20.5 45.8 L43.5 45.8 C46.2 43.5 48 39.2 48.5 33.5 Z"
            fill="#000000"
            fillOpacity="0.24"
          />
        </g>
      );

    // ── GIRL SHORT (14..19) ──────────────────────────────────────────────────
    case "girl-pixie":
      return (
        <g>
          <path
            d="M15.4 31.5 C15.6 16.0 22.8 12.8 32 12.8 C41.2 12.8 48.4 16.0 48.6 31.5 C47.8 37.2 44.8 40.5 41.0 41.2 L23.0 41.2 C19.2 40.5 16.2 37.2 15.4 31.5 Z"
            fill={color}
          />
          <path d="M16 34 C17.5 39 20.5 40.8 23 41.2 L41 41.2 C43.5 40.8 46.5 39 48 34 Z" fill="#000000" fillOpacity="0.2" />
        </g>
      );
    case "girl-french-bob":
      return (
        <g>
          <path
            d="M14.0 33 C14.2 16.0 22.2 12.8 32 12.8 C41.8 12.8 49.8 16.0 50.0 33 C50.4 40.2 48.6 45.4 45.6 46.8 C42.8 46.0 40.5 46.8 32 46.8 C23.5 46.8 21.2 46.0 18.4 46.8 C15.4 45.4 13.6 40.2 14.0 33 Z"
            fill={color}
          />
          <path d="M15 35 L49 35 L46 46.5 L18 46.5 Z" fill="#000000" fillOpacity="0.22" />
        </g>
      );
    case "girl-chin-bob":
      return (
        <g>
          <path
            d="M13.8 33.5 C13.8 16.0 22.0 12.8 32 12.8 C42.0 12.8 50.2 16.0 50.2 33.5 C50.4 41.8 46.8 47.4 41.8 48.6 C37.8 47.8 26.2 47.8 22.2 48.6 C17.2 47.4 13.6 41.8 13.8 33.5 Z"
            fill={color}
          />
          <path d="M14.5 35.5 L49.5 35.5 L44 48.2 L20 48.2 Z" fill="#000000" fillOpacity="0.22" />
        </g>
      );
    case "girl-wavy-lob":
      return (
        <g>
          <path
            d="M13.6 32 C13.6 15.8 21.8 12.8 32 12.8 C42.2 12.8 50.4 15.8 50.4 32 C52.0 37.5 50.0 42 51.0 47 C51.6 50.5 49.4 53.5 47.0 54.0 L17.0 54.0 C14.6 53.5 12.4 50.5 13.0 47 C14.0 42 12.0 37.5 13.6 32 Z"
            fill={color}
          />
          <path d="M14 35.5 L50 35.5 L47.5 53.8 L16.5 53.8 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M16 39 Q14 45 16.5 51 M48 39 Q50 45 47.5 51" fill="none" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "girl-curly-bob":
      return (
        <g>
          <path
            d="M14.2 30.8 C12.8 26.5 13.6 20.8 16.8 17.8 C18.2 14.0 22.0 12.2 26.4 12.4 C29.0 10.8 35.0 10.8 37.6 12.4 C42.0 12.2 45.8 14.0 47.2 17.8 C50.4 20.8 51.2 26.5 49.8 30.8 C52.0 34.8 51.4 40.8 48.2 43.8 C48.8 47.2 46.0 49.5 42.2 49.0 L21.8 49.0 C18.0 49.5 15.2 47.2 15.8 43.8 C12.6 40.8 12.0 34.8 14.2 30.8 Z"
            fill={color}
          />
          <path d="M15 35 L49 35 L44.5 48.8 L19.5 48.8 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M16.5 37 Q14.5 41 17 44.5 M47.5 37 Q49.5 41 47 44.5" fill="none" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "girl-wolf":
      return (
        <g>
          <path
            d="M14.0 31.5 C14.2 15.8 22.0 12.8 32 12.8 C42.0 12.8 49.8 15.8 50.0 31.5 C51.4 38.2 53.0 43.5 51.0 47.5 C48.5 46.2 46.5 47.0 44.8 52.0 C41.2 50.2 37.0 51.5 32 51.5 C27.0 51.5 22.8 50.2 19.2 52.0 C17.5 47.0 15.5 46.2 13.0 47.5 C11.0 43.5 12.6 38.2 14.0 31.5 Z"
            fill={color}
          />
          <path d="M14.5 35 L49.5 35 L45.5 51.2 L18.5 51.2 Z" fill="#000000" fillOpacity="0.22" />
        </g>
      );

    // ── GIRL LONG (20..29) ───────────────────────────────────────────────────
    case "girl-sleek":
      return (
        <g>
          <path
            d="M13.4 30 C13.4 15.2 22.0 12.8 32 12.8 C42.0 12.8 50.6 15.2 50.6 30 L51.6 64 L12.4 64 Z"
            fill={color}
          />
          <path d="M13.8 34 L50.2 34 L51.2 64 L12.8 64 Z" fill="#000000" fillOpacity="0.22" />
          <line x1="16" y1="36" x2="15.4" y2="60" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.36" />
          <line x1="48" y1="36" x2="48.6" y2="60" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.36" />
        </g>
      );
    case "girl-waves":
      return (
        <g>
          <path
            d="M12.6 30.5 C12.6 15.2 21.6 12.6 32 12.6 C42.4 12.6 51.4 15.2 51.4 30.5 C53.4 38 50.8 44.5 52.4 51.5 C53.6 56 51.8 60 51.2 64 L12.8 64 C12.2 60 10.4 56 11.6 51.5 C13.2 44.5 10.6 38 12.6 30.5 Z"
            fill={color}
          />
          <path d="M13 34 L51 34 L51 64 L13 64 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M15.8 39 Q13.5 47 16.5 56 M48.2 39 Q50.5 47 47.5 56" fill="none" stroke={accent} strokeWidth="1.4" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "girl-curls":
      return (
        <g>
          <path
            d="M13.6 29.5 C11.8 25 12.8 19.8 16.2 17.0 C17.8 13.6 21.8 12.0 26.4 12.2 C29.0 10.6 35.0 10.6 37.6 12.2 C42.2 12.0 46.2 13.6 47.8 17.0 C51.2 19.8 52.2 25 50.4 29.5 C53.0 33.8 52.6 39.8 49.8 43.2 C52.4 47 52.0 53 49.4 56.5 C50.8 59.5 49.6 62.5 48.0 64 L16.0 64 C14.4 62.5 13.2 59.5 14.6 56.5 C12.0 53 11.6 47 14.2 43.2 C11.4 39.8 11.0 33.8 13.6 29.5 Z"
            fill={color}
          />
          <path d="M14 34 L50 34 L48 64 L16 64 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M15.5 38 Q13.5 42 16 45.5 M48.5 38 Q50.5 42 48 45.5 M16 50 Q14 54 16.5 58 M48 50 Q50 54 47.5 58" fill="none" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "girl-ponytail":
      return (
        <g>
          <path d="M15.8 30.5 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 30.5 Z" fill={color} />
          <path d="M36 13.8 C48.2 9.2 57.0 18.4 53.2 38.5 C51.5 43.5 48.2 46.5 46.0 48 C48.0 40 48.2 31.5 44.2 26 C42.0 22.8 39.0 22 36.5 22 Z" fill={color} />
          <path d="M41.5 15.5 Q49.2 21.5 50.2 33" fill="none" stroke={accent} strokeWidth="1.45" strokeLinecap="round" opacity="0.48" />
          <ellipse cx="38.2" cy="16.2" rx="3.4" ry="2.6" fill={accent} />
        </g>
      );
    case "girl-twintails":
      return (
        <g>
          <path d="M15.8 30.5 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 30.5 Z" fill={color} />
          <path d="M16.2 21.2 C8.4 21.0 5.8 36.8 10.0 56 C13.2 50 15.6 41 16.8 32.5 Z" fill={color} />
          <path d="M47.8 21.2 C55.6 21.0 58.2 36.8 54.0 56 C50.8 50 48.4 41 47.2 32.5 Z" fill={color} />
          <path d="M12.5 27.5 Q10 38 11.2 49 M51.5 27.5 Q54 38 52.8 49" fill="none" stroke={accent} strokeWidth="1.2" strokeLinecap="round" opacity="0.4" />
          <circle cx="15.4" cy="23.5" r="2.6" fill={accent} />
          <circle cx="48.6" cy="23.5" r="2.6" fill={accent} />
        </g>
      );
    case "girl-buns":
      return (
        <g>
          <path d="M9.4 19.2 C9.4 13.8 13.2 11.0 17.2 12.0 C20.5 13.0 21.8 16.2 21.0 20.5 C19.5 24.5 14.2 25.5 11.2 23.5 C9.8 22.2 9.4 20.5 9.4 19.2 Z" fill={color} />
          <path d="M54.6 19.2 C54.6 13.8 50.8 11.0 46.8 12.0 C43.5 13.0 42.2 16.2 43.0 20.5 C44.5 24.5 49.8 25.5 52.8 23.5 C54.2 22.2 54.6 20.5 54.6 19.2 Z" fill={color} />
          <path d="M12.8 15.2 Q16 13.6 18.5 16.8 M51.2 15.2 Q48 13.6 45.5 16.8" fill="none" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.52" />
          <path d="M15.8 30.5 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 30.5 Z" fill={color} />
        </g>
      );
    case "girl-braids":
      return (
        <g>
          <path d="M15.8 31.5 C16.2 16.2 23.0 12.8 32 12.8 C41.0 12.8 47.8 16.2 48.2 31.5 Z" fill={color} />
          <path d="M14.5 37 C11.5 38.5 11.5 42.5 14.8 43.8 C18 42.5 18 38.5 14.5 37 Z" fill={color} />
          <path d="M14.2 43 C11.2 44.5 11.2 48.5 14.4 49.8 C17.5 48.5 17.5 44.5 14.2 43 Z" fill={color} />
          <path d="M14 49 C11.4 50.5 11.4 54.2 14.2 55.4 C17 54.2 17 50.5 14 49 Z" fill={color} />
          <path d="M12.5 55.2 L15.8 55.2 L14.2 60.5 Z" fill={color} />
          <rect x="12.2" y="54.2" width="4" height="1.8" rx="0.9" fill={accent} />
          <path d="M49.5 37 C52.5 38.5 52.5 42.5 49.2 43.8 C46 42.5 46 38.5 49.5 37 Z" fill={color} />
          <path d="M49.8 43 C52.8 44.5 52.8 48.5 49.6 49.8 C46.5 48.5 46.5 44.5 49.8 43 Z" fill={color} />
          <path d="M50 49 C52.6 50.5 52.6 54.2 49.8 55.4 C47 54.2 47 50.5 50 49 Z" fill={color} />
          <path d="M48.2 55.2 L51.5 55.2 L49.8 60.5 Z" fill={color} />
          <rect x="47.8" y="54.2" width="4" height="1.8" rx="0.9" fill={accent} />
        </g>
      );
    case "girl-halfup":
      return (
        <g>
          <path d="M13.4 32 C13.4 15.2 22.0 12.8 32 12.8 C42.0 12.8 50.6 15.2 50.6 32 L51.8 60 L12.2 60 Z" fill={color} />
          <path d="M13.8 35 L50.2 35 L51.2 60 L12.8 60 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M26.8 12.8 C26.8 8.2 29.2 7.0 32 7.0 C34.8 7.0 37.2 8.2 37.2 12.8 C35.8 15.0 28.2 15.0 26.8 12.8 Z" fill={color} />
          <rect x="28.2" y="12.4" width="7.6" height="2" rx="1" fill={accent} />
        </g>
      );
    case "girl-hime":
      return (
        <g>
          <path d="M13.2 31 C13.2 15.2 22.0 12.8 32 12.8 C42.0 12.8 50.8 15.2 50.8 31 L51.6 64 L12.4 64 Z" fill={color} />
          <path d="M13.8 34 L50.2 34 L51.2 64 L12.8 64 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M14.4 28.5 L18.6 28.5 L18.2 45.5 C16.8 46.5 15.2 46.2 14.4 44.5 Z" fill={color} />
          <path d="M45.4 28.5 L49.6 28.5 L49.6 44.5 C48.8 46.2 47.2 46.5 45.8 45.5 Z" fill={color} />
        </g>
      );
    case "girl-side-sweep":
      return (
        <g>
          <path d="M13.8 31 C14.2 15.2 22.4 12.8 32 12.8 C41.8 12.8 50.4 15.6 50.4 32 C51.6 43.5 49.2 54.5 45.8 63 L17.6 57.5 C14.8 49 13.4 39.5 13.8 31 Z" fill={color} />
          <path d="M14.5 35 L50.2 35 L45.8 63 L17.6 57.5 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M46.5 34 Q49.5 45 45.5 57" fill="none" stroke={accent} strokeWidth="1.4" strokeLinecap="round" opacity="0.45" />
        </g>
      );

    // ── GIRL HIJAB (28..31) ──────────────────────────────────────────────────
    case "hijab-classic":
    case "hijab-modern":
    case "hijab-sport":
    case "hijab-pleated":
      return (
        <path
          d="M12.5 34 C12.5 14.5 21 11 32 11 C43 11 51.5 14.5 51.5 34 C51.5 44 48 51 44 54 L20 54 C16 51 12.5 44 12.5 34 Z"
          fill={accent}
        />
      );
    default:
      return (
        <path
          d="M16.2 30.5 C16.4 16.0 23.2 12.8 32 12.8 C40.8 12.8 47.6 16.0 47.8 30.5 Z"
          fill={color}
        />
      );
  }
}

function OutfitLayer({
  styleId,
  color,
  accent,
}: {
  styleId: string;
  color: string;
  accent: string;
}): any {
  const baseBody = (
    <path d="M11.5 64 C12.5 49 21.5 45 32 45 C42.5 45 51.5 49 52.5 64 Z" fill={color} />
  );
  const neckShadow = (
    <ellipse cx="32" cy="46.2" rx="7.6" ry="2.6" fill="#000000" opacity="0.18" />
  );

  switch (styleId) {
    case "hoodie":
      return (
        <g>
          {baseBody}
          {/* Hood collar rim */}
          <path
            d="M19.5 47.5 Q32 54.5 44.5 47.5 Q42.5 44.5 32 45.2 Q21.5 44.5 19.5 47.5 Z"
            fill={accent}
            opacity="0.22"
          />
          <path d="M21 47 Q32 53.5 43 47" fill="none" stroke={accent} strokeWidth="2.1" strokeLinecap="round" />
          <line x1="27.2" y1="50" x2="27.2" y2="58.5" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
          <line x1="36.8" y1="50" x2="36.8" y2="58.5" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="27.2" cy="59" r="1.1" fill={accent} />
          <circle cx="36.8" cy="59" r="1.1" fill={accent} />
          {neckShadow}
        </g>
      );
    case "varsity":
      return (
        <g>
          {/* Contrast sleeves */}
          <path d="M11.5 64 C12.5 50 18 46.5 23 45.8 L21.5 64 Z" fill={accent} opacity="0.88" />
          <path d="M52.5 64 C51.5 50 46 46.5 41 45.8 L42.5 64 Z" fill={accent} opacity="0.88" />
          <path d="M21 64 L22.5 45.5 Q32 44.5 41.5 45.5 L43 64 Z" fill={color} />
          {/* Striped ribbed collar & snaps */}
          <path d="M24 45.5 Q32 51.5 40 45.5" fill="none" stroke={accent} strokeWidth="2.4" strokeLinecap="round" />
          <line x1="32" y1="49.5" x2="32" y2="64" stroke={accent} strokeWidth="1.5" opacity="0.85" />
          <circle cx="32" cy="53.5" r="1.1" fill={accent} />
          <circle cx="32" cy="58.5" r="1.1" fill={accent} />
          {neckShadow}
        </g>
      );
    case "sweater":
      return (
        <g>
          {baseBody}
          <path d="M22.5 46 Q32 52 41.5 46" fill="none" stroke={accent} strokeWidth="2.8" strokeLinecap="round" opacity="0.88" />
          <path d="M24.5 46.5 Q32 51 39.5 46.5" fill="none" stroke={color} strokeWidth="1" strokeLinecap="round" opacity="0.55" />
          <path d="M16 56 Q32 59.5 48 56" fill="none" stroke={accent} strokeWidth="1.3" strokeLinecap="round" opacity="0.28" />
          {neckShadow}
        </g>
      );
    case "scarf":
      return (
        <g>
          {baseBody}
          {/* Cozy wrapped scarf */}
          <path d="M18.5 47.5 Q32 54.5 45.5 47.5 L44.5 53 Q32 59 19.5 53 Z" fill={accent} />
          <rect x="34.5" y="50.5" width="7.2" height="12.5" rx="2.6" fill={accent} />
          <path d="M22 49.5 Q32 54 42 49.5" fill="none" stroke={color} strokeWidth="1.2" strokeLinecap="round" opacity="0.35" />
          {neckShadow}
        </g>
      );
    case "preppy":
      return (
        <g>
          {baseBody}
          <path d="M24.5 45.5 L32 56 L39.5 45.5 Z" fill={accent} />
          <path d="M24.5 45.5 L29 51.8 L32 49.5 L35 51.8 L39.5 45.5" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round" opacity="0.82" />
          <path d="M30.6 50.8 L33.4 50.8 L32.6 57.5 L32 58.6 L31.4 57.5 Z" fill={color} opacity="0.85" />
          {neckShadow}
        </g>
      );
    case "tech-zip":
      return (
        <g>
          {baseBody}
          {/* High stand collar + angled tech seams */}
          <path d="M22.5 45 L32 48.5 L41.5 45 L40 50 L24 50 Z" fill={accent} opacity="0.25" />
          <path d="M19 49 L25 64 M45 49 L39 64" stroke={accent} strokeWidth="1.9" opacity="0.72" />
          <line x1="32" y1="47.5" x2="32" y2="64" stroke={accent} strokeWidth="1.8" />
          <rect x="30.8" y="51" width="2.4" height="3.2" rx="0.9" fill={accent} />
          {neckShadow}
        </g>
      );
    case "tee":
      return (
        <g>
          {baseBody}
          <path d="M24.5 45.5 Q32 51.2 39.5 45.5" fill="none" stroke={accent} strokeWidth="2.1" strokeLinecap="round" />
          <circle cx="32" cy="56.5" r="3.4" fill={accent} opacity="0.9" />
          <circle cx="32" cy="56.5" r="1.4" fill={color} />
          {neckShadow}
        </g>
      );
    case "cardigan":
      return (
        <g>
          {baseBody}
          <path d="M24.5 45.5 L32 64 L39.5 45.5 Z" fill={accent} />
          <path d="M24.5 45.5 L32 64 L39.5 45.5" fill="none" stroke={color} strokeWidth="1.4" opacity="0.45" />
          <circle cx="32" cy="55.5" r="1.2" fill={color} />
          <circle cx="32" cy="60.5" r="1.2" fill={color} />
          {neckShadow}
        </g>
      );
    case "streetwear":
      return (
        <g>
          <path d="M10 64 C11 48.5 21 44.5 32 44.5 C43 44.5 53 48.5 54 64 Z" fill={color} />
          <path d="M23 45.5 Q32 52.5 41 45.5" fill="none" stroke={accent} strokeWidth="2.3" strokeLinecap="round" />
          <rect x="25.5" y="54" width="13" height="4.8" rx="2.4" fill={accent} opacity="0.9" />
          <line x1="28" y1="56.4" x2="36" y2="56.4" stroke={color} strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
          {neckShadow}
        </g>
      );
    case "vest":
      return (
        <g>
          {baseBody}
          <path d="M25.5 45.5 L32 64 L38.5 45.5 Z" fill="#F8FAFC" opacity="0.94" />
          <path d="M22.5 46.5 L26.5 64 M41.5 46.5 L37.5 64" stroke={accent} strokeWidth="2" opacity="0.78" />
          <rect x="39.5" y="56.5" width="4.8" height="2.2" rx="1" fill={accent} opacity="0.88" />
          {neckShadow}
        </g>
      );
    case "astro":
      return (
        <g>
          <path d="M12.5 64 C13.5 49.5 22 45.5 32 45.5 C42 45.5 50.5 49.5 51.5 64 Z" fill={color} />
          {/* Metallic space collar ring & chest telemetry module */}
          <path d="M21 46.5 Q32 52.5 43 46.5" fill="none" stroke="#E2E8F0" strokeWidth="2.8" strokeLinecap="round" />
          <rect x="25.5" y="52.5" width="13" height="6.2" rx="2.6" fill="#E2E8F0" />
          <circle cx="29" cy="55.6" r="1.3" fill={accent} />
          <rect x="32" y="54.6" width="4.5" height="2" rx="1" fill={color} />
          {neckShadow}
        </g>
      );
    case "turtleneck":
    default:
      return (
        <g>
          {baseBody}
          <rect x="23.5" y="43.5" width="17" height="7" rx="3.2" fill={color} />
          <path d="M24 47.2 Q32 49.2 40 47.2" fill="none" stroke={accent} strokeWidth="1.5" strokeLinecap="round" opacity="0.65" />
          {neckShadow}
        </g>
      );
  }
}

function HijabChestDrape({
  styleId,
  color,
  accent,
}: {
  styleId: string;
  color: string;
  accent: string;
}): any {
  if (styleId === "hijab-sport") {
    return (
      <g>
        <path
          d="M17.5 39 C17.5 47 23.5 52 32 52 C40.5 52 46.5 47 46.5 39 L44.5 49 C40 53 24 53 19.5 49 Z"
          fill={color}
        />
        <path d="M21 47 Q32 52.5 43 47" fill="none" stroke={accent} strokeWidth="1.4" opacity="0.65" />
      </g>
    );
  }

  return (
    <g>
      <path
        d="M15.5 38 C15 49 22 55.5 32 55.5 C42 55.5 49 49 48.5 38 L47 47 C43.5 53.5 20.5 53.5 17 47 Z"
        fill={color}
      />
      <path
        d="M19.5 46.5 Q32 53.5 44.5 46.5"
        fill="none"
        stroke={accent}
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.7"
      />
    </g>
  );
}

function FacialHairLayer({
  styleId,
  hairColor,
}: {
  styleId: string;
  hairColor: string;
}): any {
  if (styleId === "none") return null;

  switch (styleId) {
    case "stubble":
      return (
        <path
          d="M22.5 39.5 C23.5 45.8 27.5 47.6 32 47.6 C36.5 47.6 40.5 45.8 41.5 39.5 C39.5 44 36 45.6 32 45.6 C28 45.6 24.5 44 22.5 39.5 Z"
          fill={hairColor}
          opacity="0.22"
        />
      );
    case "mustache":
      return (
        <path
          d="M27.2 39.2 Q29.6 37.5 32 39 Q34.4 37.5 36.8 39.2"
          fill="none"
          stroke={hairColor}
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      );
    case "goatee":
      return (
        <g>
          <path
            d="M28 39 Q30 37.8 32 38.8 Q34 37.8 36 39"
            fill="none"
            stroke={hairColor}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <path
            d="M28.2 44.4 Q32 47.6 35.8 44.4 Q32 45.8 28.2 44.4 Z"
            fill={hairColor}
            opacity="0.88"
          />
        </g>
      );
    case "boxed-beard":
      return (
        <path
          d="M19.8 36.2 C20.4 44.2 25.6 47.4 32 47.4 C38.4 47.4 43.6 44.2 44.2 36.2 C42.4 41.6 37.8 44.2 32 44.2 C26.2 44.2 21.6 41.6 19.8 36.2 Z"
          fill={hairColor}
          opacity="0.86"
        />
      );
    case "chin-tuft":
      return (
        <path
          d="M29.8 44.8 Q32 47.2 34.2 44.8 Q32 45.6 29.8 44.8 Z"
          fill={hairColor}
          opacity="0.85"
        />
      );
    default:
      return null;
  }
}

function MouthAndBlushLayer({
  styleId,
  mouthStroke,
}: {
  styleId: string;
  mouthStroke: string;
}): any {
  const hasBlush = styleId.endsWith("-blush");
  const baseMouth = styleId.replace("-blush", "");

  return (
    <g>
      {hasBlush && (
        <g opacity="0.45">
          <ellipse cx="21.5" cy="37.8" rx="3.1" ry="1.8" fill="#FB7185" />
          <ellipse cx="42.5" cy="37.8" rx="3.1" ry="1.8" fill="#FB7185" />
        </g>
      )}
      {baseMouth === "smile" && (
        <path
          d="M29 40.5 Q32 43.1 35 40.5"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "grin" && (
        <g>
          <path d="M27.6 39.8 Q32 44.3 36.4 39.8 Z" fill="#FFFFFF" />
          <path
            d="M27.6 39.8 Q32 44.3 36.4 39.8"
            fill="none"
            stroke={mouthStroke}
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </g>
      )}
      {baseMouth === "cat" && (
        <path
          d="M28.2 40.4 Q30.1 42.6 32 40.4 Q33.9 42.6 35.8 40.4"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "smirk" && (
        <path
          d="M29.2 41 Q32.8 42.6 36.2 39.6"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "o" && (
        <ellipse
          cx="32"
          cy="41.2"
          rx="1.9"
          ry="2.2"
          fill="#F43F5E"
          fillOpacity="0.35"
          stroke={mouthStroke}
          strokeWidth="1.6"
        />
      )}
      {baseMouth === "calm" && (
        <path
          d="M29.6 40.8 Q32 42 34.4 40.8"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "playful" && (
        <g>
          <path
            d="M28.5 40.2 Q32 43.4 35.5 40.2"
            fill="none"
            stroke={mouthStroke}
            strokeWidth="1.85"
            strokeLinecap="round"
          />
          <path d="M30.5 41.7 Q32 44.2 33.5 41.7 Z" fill="#FB7185" />
        </g>
      )}
      {baseMouth === "pout" && (
        <path
          d="M30 41.6 Q32 40.4 34 41.6"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="1.85"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "cheerful" && (
        <path
          d="M28 39.8 Q32 43.8 36 39.8"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="2"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "neutral" && (
        <line
          x1="29.5"
          y1="41"
          x2="34.5"
          y2="41"
          stroke={mouthStroke}
          strokeWidth="1.85"
          strokeLinecap="round"
        />
      )}
    </g>
  );
}

function EyesAndBrowsLayer({
  eyeStyleId,
  eyeColor,
  browStyleId,
  browColor,
  isGirl,
}: {
  eyeStyleId: string;
  eyeColor: string;
  browStyleId: string;
  browColor: string;
  isGirl: boolean;
}): any {
  const y = 33.8;

  const renderStandardEye = (cx: number, r = 3.25) => (
    <g>
      <circle cx={cx} cy={y} r={r} fill={eyeColor} />
      <circle cx={cx + 1.05} cy={y - 1.05} r={1.15} fill="#FFFFFF" />
      <circle cx={cx - 0.95} cy={y + 1.05} r={0.58} fill="#FFFFFF" opacity="0.72" />
    </g>
  );

  const renderEyes = () => {
    switch (eyeStyleId) {
      case "wink":
        return (
          <g>
            {renderStandardEye(25.2)}
            <path
              d={`M35.5 ${y + 0.5} Q38.8 ${y - 2.6} 42 ${y + 0.5}`}
              fill="none"
              stroke={eyeColor}
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </g>
        );
      case "lashes":
        return (
          <g>
            {renderStandardEye(25.2)}
            {renderStandardEye(38.8)}
            <path d={`M21.8 ${y - 2} L20.2 ${y - 3.3}`} stroke={eyeColor} strokeWidth="1.5" strokeLinecap="round" />
            <path d={`M42.2 ${y - 2} L43.8 ${y - 3.3}`} stroke={eyeColor} strokeWidth="1.5" strokeLinecap="round" />
          </g>
        );
      case "calm":
        return (
          <g>
            {renderStandardEye(25.2, 3.0)}
            {renderStandardEye(38.8, 3.0)}
            <path d={`M21.5 ${y - 1.4} Q25.2 ${y - 2.8} 28.9 ${y - 1.4}`} fill="none" stroke={eyeColor} strokeWidth="1.7" strokeLinecap="round" />
            <path d={`M35.1 ${y - 1.4} Q38.8 ${y - 2.8} 42.5 ${y - 1.4}`} fill="none" stroke={eyeColor} strokeWidth="1.7" strokeLinecap="round" />
          </g>
        );
      case "happy-arcs":
        return (
          <g>
            <path d={`M22 ${y + 0.8} Q25.2 ${y - 2.8} 28.4 ${y + 0.8}`} fill="none" stroke={eyeColor} strokeWidth="2.2" strokeLinecap="round" />
            <path d={`M35.6 ${y + 0.8} Q38.8 ${y - 2.8} 42 ${y + 0.8}`} fill="none" stroke={eyeColor} strokeWidth="2.2" strokeLinecap="round" />
          </g>
        );
      case "starry":
        return (
          <g>
            <circle cx={25.2} cy={y} r={3.45} fill={eyeColor} />
            <circle cx={38.8} cy={y} r={3.45} fill={eyeColor} />
            <circle cx={26.3} cy={y - 1.1} r={1.25} fill="#FFFFFF" />
            <circle cx={39.9} cy={y - 1.1} r={1.25} fill="#FFFFFF" />
            <circle cx={24.4} cy={y + 1.2} r={0.8} fill="#FDE047" />
            <circle cx={38.0} cy={y + 1.2} r={0.8} fill="#FDE047" />
          </g>
        );
      case "confident":
        return (
          <g>
            <ellipse cx={25.2} cy={y + 0.3} rx={3.1} ry={2.6} fill={eyeColor} />
            <ellipse cx={38.8} cy={y + 0.3} rx={3.1} ry={2.6} fill={eyeColor} />
            <circle cx={26.2} cy={y - 0.6} r={1.0} fill="#FFFFFF" />
            <circle cx={39.8} cy={y - 0.6} r={1.0} fill="#FFFFFF" />
          </g>
        );
      case "cat":
        return (
          <g>
            <ellipse cx={25.2} cy={y} rx={3.2} ry={3.35} fill={eyeColor} />
            <ellipse cx={38.8} cy={y} rx={3.2} ry={3.35} fill={eyeColor} />
            <circle cx={26.1} cy={y - 1.1} r={1.15} fill="#FFFFFF" />
            <circle cx={39.7} cy={y - 1.1} r={1.15} fill="#FFFFFF" />
            <path d={`M21.8 ${y - 1.2} L20.5 ${y - 2.6}`} stroke={eyeColor} strokeWidth="1.4" strokeLinecap="round" />
            <path d={`M42.2 ${y - 1.2} L43.5 ${y - 2.6}`} stroke={eyeColor} strokeWidth="1.4" strokeLinecap="round" />
          </g>
        );
      case "focused":
        return (
          <g>
            {renderStandardEye(25.2, 2.95)}
            {renderStandardEye(38.8, 2.95)}
          </g>
        );
      case "cozy":
        return (
          <g>
            <path d={`M22 ${y - 0.4} Q25.2 ${y + 2.4} 28.4 ${y - 0.4}`} fill="none" stroke={eyeColor} strokeWidth="2.1" strokeLinecap="round" />
            <path d={`M35.6 ${y - 0.4} Q38.8 ${y + 2.4} 42 ${y - 0.4}`} fill="none" stroke={eyeColor} strokeWidth="2.1" strokeLinecap="round" />
          </g>
        );
      case "sparkle":
      default:
        return (
          <g>
            {renderStandardEye(25.2, isGirl ? 3.35 : 3.2)}
            {renderStandardEye(38.8, isGirl ? 3.35 : 3.2)}
            {isGirl && (
              <>
                <path d={`M22.1 ${y - 1.9} L20.9 ${y - 2.8}`} stroke={eyeColor} strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
                <path d={`M41.9 ${y - 1.9} L43.1 ${y - 2.8}`} stroke={eyeColor} strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
              </>
            )}
          </g>
        );
    }
  };

  const renderBrows = () => {
    if (browStyleId === "none") return null;
    const by = 28.4;
    switch (browStyleId) {
      case "arched":
        return (
          <g fill="none" stroke={browColor} strokeWidth="1.45" strokeLinecap="round">
            <path d={`M22.2 ${by + 0.4} Q25.2 ${by - 1.3} 28.2 ${by + 0.2}`} />
            <path d={`M35.8 ${by + 0.2} Q38.8 ${by - 1.3} 41.8 ${by + 0.4}`} />
          </g>
        );
      case "straight":
        return (
          <g fill="none" stroke={browColor} strokeWidth="1.6" strokeLinecap="round">
            <line x1="22.2" y1={by} x2="28.2" y2={by + 0.3} />
            <line x1="35.8" y1={by + 0.3} x2="41.8" y2={by} />
          </g>
        );
      case "thick":
        return (
          <g fill="none" stroke={browColor} strokeWidth="2.1" strokeLinecap="round">
            <path d={`M22 ${by + 0.3} Q25.2 ${by - 0.8} 28.3 ${by + 0.2}`} />
            <path d={`M35.7 ${by + 0.2} Q38.8 ${by - 0.8} 42 ${by + 0.3}`} />
          </g>
        );
      case "gentle":
        return (
          <g fill="none" stroke={browColor} strokeWidth="1.35" strokeLinecap="round" opacity="0.88">
            <path d={`M22.5 ${by + 0.5} Q25.2 ${by - 0.6} 28 ${by - 0.2}`} />
            <path d={`M36 ${by - 0.2} Q38.8 ${by - 0.6} 41.5 ${by + 0.5}`} />
          </g>
        );
      case "soft":
      default:
        return (
          <g fill="none" stroke={browColor} strokeWidth="1.5" strokeLinecap="round">
            <path d={`M22.3 ${by + 0.2} Q25.2 ${by - 0.9} 28.1 ${by + 0.2}`} />
            <path d={`M35.9 ${by + 0.2} Q38.8 ${by - 0.9} 41.7 ${by + 0.2}`} />
          </g>
        );
    }
  };

  return (
    <g>
      {renderEyes()}
      {renderBrows()}
    </g>
  );
}

function HairGlossSheen(_props: {
  accent?: string;
  glossId?: string;
  y?: number;
  split?: boolean;
}): any {
  return null;
}

function FrontHairOrHijabLayer({
  styleId,
  color,
  accent,
  glossId,
}: {
  styleId: string;
  color: string;
  accent: string;
  glossId?: string;
  isGirl?: boolean;
}): any {
  switch (styleId) {
    // ── HIJAB FACE FRAMES ────────────────────────────────────────────────────
    case "hijab-classic":
      return (
        <g>
          <path
            d="M15.5 34 C15.5 16.5 23 13 32 13 C41 13 48.5 16.5 48.5 34 C47 24.5 41 20.5 32 20.5 C23 20.5 17 24.5 15.5 34 Z"
            fill={color}
          />
          {/* Smooth cheek wrap */}
          <path
            d="M15.5 32 C15.5 42 20.5 48.5 27.5 50 L23 47 C18.5 43.5 17.5 38 17.5 32 Z"
            fill={color}
          />
          <path
            d="M48.5 32 C48.5 42 43.5 48.5 36.5 50 L41 47 C45.5 43.5 46.5 38 46.5 32 Z"
            fill={color}
          />
          <path
            d="M18 28 C21 21 26.5 19.5 32 19.5 C37.5 19.5 43 21 46 28"
            fill="none"
            stroke={accent}
            strokeWidth="1.2"
            opacity="0.55"
          />
        </g>
      );
    case "hijab-modern":
      return (
        <g>
          {/* Undercap peek */}
          <path
            d="M17 31 C18 19 24.5 16 32 16 C39.5 16 46 19 47 31 C43 24 38 22 32 22 C26 22 21 24 17 31 Z"
            fill={accent}
          />
          {/* Layered asymmetric drape */}
          <path
            d="M15 34 C15.5 16 23.5 12.5 33 12.5 C42 12.5 49 16.5 49 34 C46.5 24 39 20.5 30 22.5 C22 24.2 17.5 27 15 34 Z"
            fill={color}
          />
          <path
            d="M15.5 32 C15.5 42.5 21 48.5 28 50.5 L23 47 C18.8 43.5 17.5 38 17.5 32 Z"
            fill={color}
          />
          <path
            d="M48.5 32 C48.5 42.5 43 48.5 36 50.5 L41 47 C45.2 43.5 46.5 38 46.5 32 Z"
            fill={color}
          />
          <path d="M23 19.5 Q34 17 44 23" fill="none" stroke={accent} strokeWidth="1.25" opacity="0.55" />
        </g>
      );
    case "hijab-sport":
      return (
        <g>
          <path
            d="M16 34 C16 17 23 13.5 32 13.5 C41 13.5 48 17 48 34 C46.5 24 41 20 32 20 C23 20 17.5 24 16 34 Z"
            fill={color}
          />
          <path
            d="M16 31 C16 41 20 46.5 27 49 L23.5 45.5 C19.5 42 18 37 18 31 Z"
            fill={color}
          />
          <path
            d="M48 31 C48 41 44 46.5 37 49 L40.5 45.5 C44.5 42 46 37 46 31 Z"
            fill={color}
          />
          <path
            d="M21 20.5 Q32 18.5 43 20.5"
            fill="none"
            stroke={accent}
            strokeWidth="1.35"
            strokeLinecap="round"
            opacity="0.7"
          />
        </g>
      );
    case "hijab-pleated":
      return (
        <g>
          <path
            d="M15.5 34 C15.5 16.5 23 13 32 13 C41 13 48.5 16.5 48.5 34 C47 24.5 41 20.5 32 20.5 C23 20.5 17 24.5 15.5 34 Z"
            fill={color}
          />
          <path
            d="M15.5 32 C15.5 42 20.5 48.5 27.5 50 L23 47 C18.5 43.5 17.5 38 17.5 32 Z"
            fill={color}
          />
          <path
            d="M48.5 32 C48.5 42 43.5 48.5 36.5 50 L41 47 C45.5 43.5 46.5 38 46.5 32 Z"
            fill={color}
          />
          {/* Pleat lines & pearl pin */}
          <path d="M18.5 24 Q24 18.5 32 18.5" fill="none" stroke={accent} strokeWidth="1.15" opacity="0.6" />
          <path d="M45.5 24 Q40 18.5 32 18.5" fill="none" stroke={accent} strokeWidth="1.15" opacity="0.6" />
          <circle cx="44" cy="39" r="1.45" fill="#FDE68A" />
        </g>
      );

    // ── BOY SHORT (0..7) ─────────────────────────────────────────────────────
    case "boy-fade":
      return (
        <g>
          <path
            d="M16.4 30.2 C16.6 16.2 23.6 13.0 32 13.0 C40.4 13.0 47.4 16.2 47.6 30.2 C43.8 23.6 38.0 21.6 32 21.6 C26.0 21.6 20.2 23.6 16.4 30.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.2} />
        </g>
      );
    case "boy-textured":
      return (
        <g>
          {/* Soft rounded layered fringe */}
          <path
            d="M16.0 30.2 C16.2 16.0 23.2 12.6 32 12.6 C40.8 12.6 47.8 16.0 48.0 30.2 C44.6 25.0 40.6 23.4 36.2 24.8 C34.0 22.8 30.0 22.8 27.8 24.8 C23.4 23.4 19.4 25.0 16.0 30.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.2} />
        </g>
      );
    case "boy-curly":
      return (
        <g>
          <path
            d="M15.8 29.4 C16.2 15.0 23.0 11.4 32 11.4 C41.0 11.4 47.8 15.0 48.2 29.4 C44.8 24.4 41.2 22.6 38.0 24.8 C35.6 22.4 33.4 22.4 32 24.4 C30.6 22.4 28.4 22.4 26.0 24.8 C22.8 22.6 19.2 24.4 15.8 29.4 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.2} />
        </g>
      );
    case "boy-side-part":
      return (
        <g>
          <path
            d="M16.2 30.8 C16.4 16.0 23.6 12.8 32.4 12.8 C41.0 12.8 47.6 16.2 47.8 30.2 C44.0 23.8 38.5 21.0 31.2 23.2 C24.8 25.2 20.0 27.0 16.2 30.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.2} />
        </g>
      );
    case "boy-curtains":
      return (
        <g>
          <path
            d="M15.4 32.2 C15.6 16.0 23.0 12.8 32 12.8 C41.0 12.8 48.4 16.0 48.6 32.2 C45.8 28.2 44.2 25.2 42.4 24.0 C39.2 22.2 35.4 22.8 32 26.8 C28.6 22.8 24.8 22.2 21.6 24.0 C19.8 25.2 18.2 28.2 15.4 32.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} split />
        </g>
      );
    case "boy-buzz":
      return (
        <g>
          <path
            d="M16.8 28.2 C17.2 16.8 23.8 13.8 32 13.8 C40.2 13.8 46.8 16.8 47.2 28.2 C42.4 22.0 37.0 20.6 32 20.6 C27.0 20.6 21.6 22.0 16.8 28.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18} />
        </g>
      );
    case "boy-wavy":
      return (
        <g>
          <path
            d="M15.8 30.8 C16.2 16.0 23.2 12.6 32 12.6 C40.8 12.6 47.8 16.0 48.2 30.8 C44.2 24.8 39.2 23.4 35.5 25.6 C31.6 22.2 26.2 25.6 22.4 24.0 C19.5 25.4 17.6 27.6 15.8 30.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.4} />
        </g>
      );
    case "boy-undercut":
      return (
        <g>
          <path
            d="M16.2 29.6 C16.6 15.6 23.8 11.8 32.4 11.8 C41.0 11.8 47.4 15.6 47.8 29.6 C42.2 21.4 34.6 20.2 27.6 23.6 C22.5 22.8 18.8 25.4 16.2 29.6 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={17.5} />
        </g>
      );

    // ── BOY LONG (8..13) ────────────────────────────────────────────────────
    case "boy-wolf":
      return (
        <g>
          <path
            d="M15.8 30.2 C16.2 16.0 23.0 12.6 32 12.6 C41.0 12.6 47.8 16.0 48.2 30.2 C45.0 25.0 41.6 23.4 38.4 25.2 C36.0 23.0 33.8 23.0 32 25.0 C30.2 23.0 28.0 23.0 25.6 25.2 C22.4 23.4 19.0 25.0 15.8 30.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18} />
        </g>
      );
    case "boy-shoulder":
      return (
        <g>
          <path
            d="M15.8 30.2 C16.2 15.2 23.2 11.6 32 11.6 C40.8 11.6 47.8 15.2 48.2 30.2 C44.2 21.8 38.6 19.6 32 20.0 C25.4 19.6 19.8 21.8 15.8 30.2 Z"
            fill={color}
          />
          <path d="M22.5 16.2 Q32 12.8 41.5 16.2" fill="none" stroke={accent} strokeWidth="1.35" strokeLinecap="round" opacity="0.48" />
          <HairGlossSheen glossId={glossId} y={16.5} />
        </g>
      );
    case "boy-manbun":
      return (
        <g>
          <path
            d="M16.6 29.2 C17.2 16.2 23.8 12.8 32 12.8 C40.2 12.8 46.8 16.2 47.4 29.2 C43.4 22.0 37.8 20.4 32 20.4 C26.2 20.4 20.6 22.0 16.6 29.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={17.6} />
        </g>
      );
    case "boy-long-curl":
      return (
        <g>
          <path
            d="M15.6 30.5 C16.0 15.4 23.0 12.0 32 12.0 C41.0 12.0 48.0 15.4 48.4 30.5 C44.2 24.2 39.0 22.0 32.4 24.8 C26.4 22.4 20.4 24.6 15.6 30.5 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18} />
        </g>
      );
    case "boy-dreads":
      return (
        <g>
          <path
            d="M15.4 30.2 C15.8 15.8 23.0 12.4 32 12.4 C41.0 12.4 48.2 15.8 48.6 30.2 C45.4 25.2 42.4 23.8 39.6 25.2 C37.2 23.2 34.8 23.2 32 25.2 C29.2 23.2 26.8 23.2 24.4 25.2 C21.6 23.8 18.6 25.2 15.4 30.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18} />
        </g>
      );
    case "boy-curtain-long":
      return (
        <g>
          <path
            d="M15.2 31.8 C15.4 15.8 22.8 12.6 32 12.6 C41.2 12.6 48.6 15.8 48.8 31.8 C45.2 25.6 39.0 22.4 32 26.6 C25.0 22.4 18.8 25.6 15.2 31.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.2} split />
        </g>
      );

    // ── GIRL SHORT (14..19) ──────────────────────────────────────────────────
    case "girl-pixie":
      return (
        <g>
          <path
            d="M15.6 32.0 C16.0 16.0 23.0 12.8 32 12.8 C41.0 12.8 48.0 16.2 48.4 31.2 C45.0 24.2 39.2 21.6 31.6 23.0 C24.0 24.0 18.8 26.8 15.6 32.0 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-french-bob":
      return (
        <g>
          <path
            d="M15.0 33.5 C15.2 16.0 22.6 12.8 32 12.8 C41.4 12.8 48.8 16.0 49.0 33.5 C46.4 29.8 44.8 26.4 43.2 24.4 Q37.6 25.4 32 24.6 Q26.4 25.4 20.8 24.4 C19.2 26.4 17.6 29.8 15.0 33.5 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} />
        </g>
      );
    case "girl-chin-bob":
      return (
        <g>
          <path
            d="M14.8 34.0 C15.2 16.0 22.4 12.8 32 12.8 C41.6 12.8 48.8 16.0 49.2 34.0 C46.2 30.2 44.4 26.4 42.6 24.4 C39.2 22.8 35.6 22.8 32 26.2 C28.4 22.8 24.8 22.8 21.4 24.4 C19.6 26.4 17.8 30.2 14.8 34.0 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} split />
        </g>
      );
    case "girl-wavy-lob":
      return (
        <g>
          <path
            d="M14.8 33.8 C15.2 15.8 22.4 12.8 32 12.8 C41.6 12.8 48.8 15.8 49.2 33.8 C46.0 29.8 44.4 26.4 42.4 24.6 C39.0 23.0 35.4 23.4 32 26.6 C28.6 23.4 25.0 23.0 21.6 24.6 C19.6 26.4 18.0 29.8 14.8 33.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} split />
        </g>
      );
    case "girl-curly-bob":
      return (
        <g>
          <path
            d="M15.4 30.4 C15.8 15.2 22.8 11.4 32 11.4 C41.2 11.4 48.2 15.2 48.6 30.4 C45.0 24.4 41.2 22.4 37.6 24.8 C34.8 22.2 29.2 22.2 26.4 24.8 C22.8 22.4 19.0 24.4 15.4 30.4 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} />
        </g>
      );
    case "girl-wolf":
      return (
        <g>
          <path
            d="M14.8 34.0 C15.2 15.8 22.4 12.8 32 12.8 C41.6 12.8 48.8 15.8 49.2 34.0 C46.4 30.2 44.6 26.6 42.8 24.6 C40.0 24.2 37.8 26.2 35.6 24.2 C33.8 22.8 30.2 22.8 28.4 24.2 C26.2 26.2 24.0 24.2 21.2 24.6 C19.4 26.6 17.6 30.2 14.8 34.0 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );

    // ── GIRL LONG (20..29) ───────────────────────────────────────────────────
    case "girl-sleek":
      return (
        <g>
          <path
            d="M14.6 33.8 C15.0 15.4 22.4 12.8 32 12.8 C41.6 12.8 49.0 15.4 49.4 33.8 C46.4 29.8 44.6 25.8 42.8 23.8 C39.6 22.4 35.8 22.2 32 22.2 C28.2 22.2 24.4 22.4 21.2 23.8 C19.4 25.8 17.6 29.8 14.6 33.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-waves":
    case "girl-halfup":
      return (
        <g>
          <path
            d="M14.6 33.8 C15.0 15.4 22.4 12.8 32 12.8 C41.6 12.8 49.0 15.4 49.4 33.8 C46.2 29.8 44.2 26.0 42.4 24.2 C39.0 22.6 35.4 22.8 32 26.0 C28.6 22.8 25.0 22.6 21.6 24.2 C19.8 26.0 17.8 29.8 14.6 33.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} split />
        </g>
      );
    case "girl-curls":
      return (
        <g>
          <path
            d="M15.2 31.2 C15.8 15.4 22.8 11.4 32 11.4 C41.2 11.4 48.2 15.4 48.8 31.2 C44.8 24.8 41.2 22.8 37.8 25.2 C34.8 22.6 29.2 22.6 26.2 25.2 C22.8 22.8 19.2 24.8 15.2 31.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-ponytail":
      return (
        <g>
          <path
            d="M15.8 32.4 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 32.4 C45.0 27.2 43.0 24.0 41.2 22.8 C38.0 22.0 34.4 22.6 31.2 25.2 C26.2 22.2 21.2 24.2 15.8 32.4 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-twintails":
      return (
        <g>
          <path
            d="M15.8 32.4 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 32.4 C45.2 27.6 43.6 24.8 42.0 24.2 C39.2 23.8 37.0 25.8 35.4 24.0 C33.4 22.4 30.6 22.4 28.6 24.0 C27.0 25.8 24.8 23.8 22.0 24.2 C20.4 24.8 18.8 27.6 15.8 32.4 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-buns":
      return (
        <g>
          <path
            d="M15.8 32.0 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 32.0 C44.6 25.6 39.2 22.4 33.0 26.0 C28.4 22.2 20.6 23.8 15.8 32.0 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-braids":
      return (
        <g>
          <path
            d="M15.6 32.8 C16.2 16.2 23.0 12.8 32 12.8 C41.0 12.8 47.8 16.2 48.4 32.8 C44.8 26.4 39.0 22.4 32 25.8 C25.0 22.4 19.2 26.4 15.6 32.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} split />
        </g>
      );
    case "girl-hime":
      return (
        <g>
          <path
            d="M14.8 32.0 C15.2 15.4 22.4 12.8 32 12.8 C41.6 12.8 48.8 15.4 49.2 32.0 C46.4 28.2 44.8 25.6 43.8 24.2 Q38 24.8 32 24.4 Q26 24.8 20.2 24.2 C19.2 25.6 17.6 28.2 14.8 32.0 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-side-sweep":
      return (
        <g>
          <path
            d="M14.8 33.5 C15.2 15.4 22.4 12.8 32.2 12.8 C41.2 12.8 48.2 16.0 48.8 32.5 C45.4 25.6 39.2 21.6 31.8 24.0 C24.6 26.2 19.0 28.8 14.8 33.5 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} />
        </g>
      );

    default:
      return (
        <g>
          <path
            d="M16.4 30.8 C17.0 16.2 23.6 13.0 32 13.0 C40.4 13.0 47.0 16.2 47.6 30.8 C42.5 23.5 37 22 32 22 C27 22 21.5 23.5 16.4 30.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={19} />
        </g>
      );
  }
}

function EyewearLayer({
  eyewearId,
  frameColor,
  gradId,
}: {
  eyewearId: string;
  frameColor: string;
  gradId: string;
}): any {
  if (eyewearId === "none") return null;

  const y = 33.8;

  switch (eyewearId) {
    // ── PRESCRIPTION / OPTICAL ───────────────────────────────────────────────
    case "rx-round":
      return (
        <g>
          <circle cx="25.2" cy={y} r="5.3" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.7" />
          <circle cx="38.8" cy={y} r="5.3" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.7" />
          <line x1="30.5" y1={y} x2="33.5" y2={y} stroke={frameColor} strokeWidth="1.6" />
          <line x1="22.4" y1={y - 2.6} x2="24.4" y2={y - 0.6} stroke="#FFFFFF" strokeWidth="1.1" strokeLinecap="round" opacity="0.28" />
          <line x1="36.0" y1={y - 2.6} x2="38.0" y2={y - 0.6} stroke="#FFFFFF" strokeWidth="1.1" strokeLinecap="round" opacity="0.28" />
        </g>
      );
    case "rx-rect":
      return (
        <g>
          <rect x="19.6" y={y - 4.1} width="10.6" height="8.0" rx="2.4" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.75" />
          <rect x="33.8" y={y - 4.1} width="10.6" height="8.0" rx="2.4" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.75" />
          <line x1="30.2" y1={y - 0.4} x2="33.8" y2={y - 0.4} stroke={frameColor} strokeWidth="1.7" />
          <line x1="21.5" y1={y - 2.4} x2="23.4" y2={y - 0.5} stroke="#FFFFFF" strokeWidth="1.1" strokeLinecap="round" opacity="0.26" />
          <line x1="35.7" y1={y - 2.4} x2="37.6" y2={y - 0.5} stroke="#FFFFFF" strokeWidth="1.1" strokeLinecap="round" opacity="0.26" />
        </g>
      );
    case "rx-browline":
      return (
        <g>
          <path d={`M19.8 ${y - 1.5} C19.8 ${y + 3.6} 22.2 ${y + 4.3} 25.2 ${y + 4.3} C28.2 ${y + 4.3} 30.2 ${y + 3.2} 30.2 ${y - 1.5}`} fill="#FFFFFF" fillOpacity="0.07" stroke={frameColor} strokeWidth="1.1" />
          <path d={`M33.8 ${y - 1.5} C33.8 ${y + 3.2} 35.8 ${y + 4.3} 38.8 ${y + 4.3} C41.8 ${y + 4.3} 44.2 ${y + 3.6} 44.2 ${y - 1.5}`} fill="#FFFFFF" fillOpacity="0.07" stroke={frameColor} strokeWidth="1.1" />
          <path d={`M19.2 ${y - 2.3} Q25 ${y - 4.3} 30.4 ${y - 2.1}`} fill="none" stroke={frameColor} strokeWidth="2.3" strokeLinecap="round" />
          <path d={`M33.6 ${y - 2.1} Q39 ${y - 4.3} 44.8 ${y - 2.3}`} fill="none" stroke={frameColor} strokeWidth="2.3" strokeLinecap="round" />
          <line x1="30.2" y1={y - 1.5} x2="33.8" y2={y - 1.5} stroke={frameColor} strokeWidth="1.5" />
        </g>
      );
    case "rx-cat-eye":
      return (
        <g>
          <path
            d={`M18.6 ${y - 3.6} L29.8 ${y - 2.2} C30.4 ${y + 2.4} 28 ${y + 4.2} 24.8 ${y + 4.2} C21.2 ${y + 4.2} 19.2 ${y + 1.8} 18.6 ${y - 3.6} Z`}
            fill="#FFFFFF"
            fillOpacity="0.08"
            stroke={frameColor}
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d={`M45.4 ${y - 3.6} L34.2 ${y - 2.2} C33.6 ${y + 2.4} 36 ${y + 4.2} 39.2 ${y + 4.2} C42.8 ${y + 4.2} 44.8 ${y + 1.8} 45.4 ${y - 3.6} Z`}
            fill="#FFFFFF"
            fillOpacity="0.08"
            stroke={frameColor}
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <line x1="29.9" y1={y - 1.2} x2="34.1" y2={y - 1.2} stroke={frameColor} strokeWidth="1.6" />
        </g>
      );
    case "rx-oversized":
      return (
        <g>
          <circle cx="24.8" cy={y + 0.3} r="6.1" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.45" />
          <circle cx="39.2" cy={y + 0.3} r="6.1" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.45" />
          <line x1="30.9" y1={y - 0.5} x2="33.1" y2={y - 0.5} stroke={frameColor} strokeWidth="1.45" />
          <line x1="21.5" y1={y - 2.7} x2="23.6" y2={y - 0.6} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.28" />
          <line x1="35.9" y1={y - 2.7} x2="38.0" y2={y - 0.6} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.28" />
        </g>
      );

    // ── SUNGLASSES ───────────────────────────────────────────────────────────
    case "sun-wayfarer":
      return (
        <g>
          <rect x="19" y={y - 4.0} width="11.4" height="8.2" rx="2.3" fill="#0F172A" fillOpacity="0.9" stroke={frameColor} strokeWidth="1.6" />
          <rect x="33.6" y={y - 4.0} width="11.4" height="8.2" rx="2.3" fill="#0F172A" fillOpacity="0.9" stroke={frameColor} strokeWidth="1.6" />
          <line x1="30.4" y1={y - 1.5} x2="33.6" y2={y - 1.5} stroke={frameColor} strokeWidth="2.0" />
          <line x1="21.2" y1={y - 2.2} x2="24.0" y2={y + 0.8} stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" opacity="0.4" />
          <line x1="35.8" y1={y - 2.2} x2="38.6" y2={y + 0.8} stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" opacity="0.4" />
        </g>
      );
    case "sun-aviator":
      return (
        <g>
          <path
            d={`M19.2 ${y - 3.6} L30.2 ${y - 2.8} C30.4 ${y + 2.6} 28.2 ${y + 4.8} 24.4 ${y + 4.8} C20.4 ${y + 4.8} 19 ${y + 1.5} 19.2 ${y - 3.6} Z`}
            fill="#18181B"
            fillOpacity="0.86"
            stroke={frameColor}
            strokeWidth="1.35"
          />
          <path
            d={`M44.8 ${y - 3.6} L33.8 ${y - 2.8} C33.6 ${y + 2.6} 35.8 ${y + 4.8} 39.6 ${y + 4.8} C43.6 ${y + 4.8} 45 ${y + 1.5} 44.8 ${y - 3.6} Z`}
            fill="#18181B"
            fillOpacity="0.86"
            stroke={frameColor}
            strokeWidth="1.35"
          />
          <line x1="29.4" y1={y - 3.3} x2="34.6" y2={y - 3.3} stroke={frameColor} strokeWidth="1.35" />
          <line x1="30.2" y1={y - 1.4} x2="33.8" y2={y - 1.4} stroke={frameColor} strokeWidth="1.2" />
          <line x1="21.4" y1={y - 1.8} x2="23.8" y2={y + 0.8} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.38" />
          <line x1="36.2" y1={y - 1.8} x2="38.6" y2={y + 0.8} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "sun-round":
      return (
        <g>
          <circle cx="25.2" cy={y} r="5.3" fill="#18181B" fillOpacity="0.9" stroke={frameColor} strokeWidth="1.65" />
          <circle cx="38.8" cy={y} r="5.3" fill="#18181B" fillOpacity="0.9" stroke={frameColor} strokeWidth="1.65" />
          <line x1="30.5" y1={y - 0.3} x2="33.5" y2={y - 0.3} stroke={frameColor} strokeWidth="1.65" />
          <line x1="22.3" y1={y - 2.4} x2="24.7" y2={y} stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" opacity="0.38" />
          <line x1="35.9" y1={y - 2.4} x2="38.3" y2={y} stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "sun-rose-gradient": {
      const gid = `ep-av-sg-${gradId}`;
      return (
        <g>
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.88" />
              <stop offset="100%" stopColor="#EC4899" stopOpacity="0.78" />
            </linearGradient>
          </defs>
          <rect x="19.3" y={y - 3.9} width="11.0" height="8.0" rx="3.2" fill={`url(#${gid})`} stroke={frameColor} strokeWidth="1.5" />
          <rect x="33.7" y={y - 3.9} width="11.0" height="8.0" rx="3.2" fill={`url(#${gid})`} stroke={frameColor} strokeWidth="1.5" />
          <line x1="30.3" y1={y - 1.2} x2="33.7" y2={y - 1.2} stroke={frameColor} strokeWidth="1.5" />
          <line x1="21.4" y1={y - 2.0} x2="23.9" y2={y + 0.5} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.4" />
          <line x1="35.8" y1={y - 2.0} x2="38.3" y2={y + 0.5} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.4" />
        </g>
      );
    }
    case "sun-cyber-visor":
      return (
        <g>
          <rect x="18.5" y={y - 3.8} width="27" height="7.6" rx="3.0" fill="#0F172A" stroke={frameColor} strokeWidth="1.4" />
          <rect x="22.8" y={y - 1.3} width="5.2" height="2.6" rx="1.1" fill="#34D399" />
          <rect x="36.0" y={y - 1.3} width="5.2" height="2.6" rx="1.1" fill="#34D399" />
        </g>
      );
    case "cinema-3d":
      return (
        <g>
          <rect x="18" y={y - 4.3} width="28" height="9.2" rx="2.4" fill="#E2E8F0" />
          <rect x="19.8" y={y - 2.7} width="10.4" height="5.9" rx="1.2" fill="#22D3EE" />
          <rect x="33.8" y={y - 2.7} width="10.4" height="5.9" rx="1.2" fill="#F43F5E" />
        </g>
      );
    default:
      return null;
  }
}

function HeadwearLayer({
  headwearId,
  color,
  accent,
  isHijab,
}: {
  headwearId: string;
  color: string;
  accent: string;
  isHijab: boolean;
}): any {
  if (headwearId === "none") return null;

  switch (headwearId) {
    case "headphones":
      return (
        <g>
          <path d="M12.2 33 C12.2 10.4 51.8 10.4 51.8 33" fill="none" stroke={color} strokeWidth="3.6" strokeLinecap="round" />
          <path d="M14.2 33 C14.2 13.0 49.8 13.0 49.8 33" fill="none" stroke="#000000" strokeOpacity="0.18" strokeWidth="1.2" />
          <rect x="9.8" y="27.2" width="6.8" height="13" rx="3.4" fill={accent} />
          <rect x="47.4" y="27.2" width="6.8" height="13" rx="3.4" fill={accent} />
          <rect x="11.4" y="29" width="2" height="9.4" rx="1" fill="#FFFFFF" opacity="0.22" />
          <rect x="50.6" y="29" width="2" height="9.4" rx="1" fill="#FFFFFF" opacity="0.22" />
        </g>
      );
    case "cat-headset":
      return (
        <g>
          <path d="M13.0 29 C14.8 12.2 49.2 12.2 51.0 29" fill="none" stroke={color} strokeWidth="2.8" strokeLinecap="round" />
          <path d="M14.5 23 L18.2 10.2 L25.6 17.8 Z" fill={color} stroke={color} strokeWidth="0.8" strokeLinejoin="round" />
          <path d="M49.5 23 L45.8 10.2 L38.4 17.8 Z" fill={color} stroke={color} strokeWidth="0.8" strokeLinejoin="round" />
          <path d="M16.8 20.8 L19.2 13.2 L23.6 18.2 Z" fill={accent} />
          <path d="M47.2 20.8 L44.8 13.2 L40.4 18.2 Z" fill={accent} />
          <rect x="10.4" y="27.5" width="6.0" height="11.5" rx="3.0" fill={color} />
          <rect x="47.6" y="27.5" width="6.0" height="11.5" rx="3.0" fill={color} />
          <circle cx="13.4" cy="33.2" r="1.4" fill={accent} opacity="0.85" />
          <circle cx="50.6" cy="33.2" r="1.4" fill={accent} opacity="0.85" />
        </g>
      );
    case "beanie":
      if (isHijab) return null;
      return (
        <g>
          <path d="M15.8 24.2 C16.2 11.8 23.5 9.4 32 9.4 C40.5 9.4 47.8 11.8 48.2 24.2 Z" fill={color} />
          {/* Soft knit ribs */}
          <path d="M23.5 11.2 Q22.0 16.5 22.0 21.5 M32 9.8 L32 21.5 M40.5 11.2 Q42.0 16.5 42.0 21.5" fill="none" stroke="#000000" strokeOpacity="0.16" strokeWidth="1.2" strokeLinecap="round" />
          {/* Underside shadow against hair/forehead */}
          <path d="M15.6 25.5 Q32 27.6 48.4 25.5" fill="none" stroke="#000000" strokeOpacity="0.22" strokeWidth="1.6" strokeLinecap="round" />
          <rect x="14.6" y="20.6" width="34.8" height="5.6" rx="2.8" fill={accent} />
          <line x1="20" y1="21.4" x2="20" y2="25.4" stroke="#000000" strokeOpacity="0.12" strokeWidth="1" />
          <line x1="26" y1="21.4" x2="26" y2="25.4" stroke="#000000" strokeOpacity="0.12" strokeWidth="1" />
          <line x1="32" y1="21.4" x2="32" y2="25.4" stroke="#000000" strokeOpacity="0.12" strokeWidth="1" />
          <line x1="38" y1="21.4" x2="38" y2="25.4" stroke="#000000" strokeOpacity="0.12" strokeWidth="1" />
          <line x1="44" y1="21.4" x2="44" y2="25.4" stroke="#000000" strokeOpacity="0.12" strokeWidth="1" />
        </g>
      );
    case "cap-forward":
      if (isHijab) return null;
      return (
        <g>
          <path d="M16.0 23.8 C16.6 11.8 23.8 10.0 32 10.0 C40.2 10.0 47.4 11.8 48.0 23.8 Z" fill={color} />
          <circle cx="32" cy="9.9" r="1.4" fill={accent} />
          <path d="M24.2 12.2 Q26.5 16.5 26.8 21.5 M39.8 12.2 Q37.5 16.5 37.2 21.5" fill="none" stroke="#000000" strokeOpacity="0.15" strokeWidth="1.1" strokeLinecap="round" />
          {/* Curved visor shadow & arched bill */}
          <path d="M15.2 24.4 Q32 28.4 48.8 24.4" fill="none" stroke="#000000" strokeOpacity="0.22" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M14.2 23.4 Q32 19.6 49.8 23.4 Q32 28.0 14.2 23.4 Z" fill={accent} />
        </g>
      );
    case "cap-back":
      if (isHijab) return null;
      return (
        <g>
          <path d="M16.0 23.8 C16.6 11.8 23.8 10.0 32 10.0 C40.2 10.0 47.4 11.8 48.0 23.8 Z" fill={color} />
          <circle cx="32" cy="9.9" r="1.4" fill={accent} />
          {/* Front forehead cuff trim + snapback arch */}
          <path d="M16.2 23.8 Q32 21.2 47.8 23.8" fill="none" stroke="#000000" strokeOpacity="0.18" strokeWidth="1.5" />
          <path d="M26.5 22.6 Q32 20.2 37.5 22.6" fill="none" stroke={accent} strokeWidth="2.0" strokeLinecap="round" />
          {/* Curved rear visor */}
          <path d="M42.8 20.8 Q49.5 21.8 52.0 24.0 Q49.2 26.2 42.8 25.0 Z" fill={accent} />
        </g>
      );
    case "beret":
      if (isHijab) return null;
      return (
        <g>
          <path
            d="M14.5 21.2 C14.5 11.8 27.5 9.4 40.5 12.2 C48.2 13.8 50.2 18.2 47.2 21.4 C40.0 23.4 22.0 23.4 14.5 21.2 Z"
            fill={color}
          />
          <path d="M16.5 20.8 Q32 23.0 46.8 20.8" fill="none" stroke="#000000" strokeOpacity="0.24" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M16.5 20.4 Q32 22.4 46.8 20.4" fill="none" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
          <line x1="33.5" y1="10.4" x2="35.2" y2="7.8" stroke={color} strokeWidth="2.2" strokeLinecap="round" />
        </g>
      );
    case "clip-star":
      return (
        <polygon
          points="41.8,20.2 42.9,22.4 45.3,22.7 43.5,24.4 44.0,26.8 41.8,25.6 39.6,26.8 40.1,24.4 38.3,22.7 40.7,22.4"
          fill={accent}
          stroke={color}
          strokeWidth="0.6"
        />
      );
    case "clip-flower":
      return (
        <g>
          <circle cx="42.2" cy="23.4" r="3.2" fill={accent} />
          <circle cx="42.2" cy="23.4" r="1.35" fill={color} />
        </g>
      );
    case "crown-mini":
      return (
        <g>
          <path
            d="M25.6 14.2 L26.8 8.6 L30.2 11.6 L32 7.6 L33.8 11.6 L37.2 8.6 L38.4 14.2 Z"
            fill={accent}
            stroke={color}
            strokeWidth="0.9"
            strokeLinejoin="round"
          />
          <circle cx="32" cy="12.0" r="0.9" fill="#FFFFFF" opacity="0.7" />
        </g>
      );
    default:
      return null;
  }
}



function CustomAvatarSvgContent({ avatarId }: { avatarId?: string }) {
  const gradId = "epav";
  const recipe = decodeCustomAvatar(avatarId ?? "");

  const isGirl = recipe.base === 0;
  const skin = SKIN_TONES[recipe.skinTone] ?? SKIN_TONES[1];
  const hairOpt = HAIR_STYLES[recipe.hairStyle] ?? HAIR_STYLES[8];
  const isHijab = hairOpt.category === "hijab";

  const hairPalette = isHijab ? HIJAB_COLORS : HAIR_COLORS;
  const hairColorObj = hairPalette[recipe.hairOrHijabColor] ?? hairPalette[0];
  const hairColor = hairColorObj.hex;
  const hairAccent = hairColorObj.accent ?? hairColor;

  const eyeStyle = EYE_STYLES[recipe.eyeStyle] ?? EYE_STYLES[0];
  const eyeColor = (EYE_COLORS[recipe.eyeColor] ?? EYE_COLORS[0]).hex;
  const browStyle = BROW_STYLES[recipe.browStyle] ?? BROW_STYLES[0];
  const mouthStyle = MOUTH_STYLES[recipe.mouthAndBlush] ?? MOUTH_STYLES[0];
  const facialHair = FACIAL_HAIR_STYLES[recipe.facialHair] ?? FACIAL_HAIR_STYLES[0];

  const outfitStyle = OUTFIT_STYLES[recipe.outfitStyle] ?? OUTFIT_STYLES[0];
  const outfitColorObj = OUTFIT_COLORS[recipe.outfitColor] ?? OUTFIT_COLORS[0];
  const eyewear = EYEWEAR_OPTIONS[recipe.eyewear] ?? EYEWEAR_OPTIONS[0];
  const headwear = HEADWEAR_OPTIONS[recipe.headwear] ?? HEADWEAR_OPTIONS[0];
  const accColorObj = ACC_COLORS[recipe.accColor] ?? ACC_COLORS[0];
  const bg = BG_THEMES[recipe.bgTheme] ?? BG_THEMES[0];

  const browColor = isHijab ? "#2A1815" : hairColor;
  const hidesEars = Boolean(hairOpt.hidesEars);
  const hatClipY = !isHijab
    ? headwear.id === "beanie"
      ? 21.8
      : headwear.id === "cap-forward" || headwear.id === "cap-back"
        ? 21.4
        : headwear.id === "beret"
          ? 19.2
          : null
    : null;
  const hatClipId = hatClipY !== null ? `${gradId}-hc` : null;

  const hairGradId = `${gradId}-hg`;
  const glossGradId = `${gradId}-gloss`;
  const hairFill = isHijab ? hairColor : `url(#${hairGradId})`;
  const hatHairClipAttr = hatClipId ? { clipPath: `url(#${hatClipId})` } : {};

  return (
    <>
      <defs>
        <linearGradient id={hairGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={hairAccent} />
          <stop offset="55%" stopColor={hairColor} />
          <stop offset="100%" stopColor={hairColor} />
        </linearGradient>
        <linearGradient id={glossGradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.30" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.04" />
        </linearGradient>
        {hatClipId && hatClipY !== null && (
          <clipPath id={hatClipId}>
            <rect x="0" y={hatClipY} width="64" height={64 - hatClipY} />
          </clipPath>
        )}
      </defs>

      {/* 1. Background */}
      <rect width="64" height="64" fill={bg.base} />
      <circle cx="48" cy="16" r="17" fill={bg.glow} opacity="0.38" />

      {/* 2. Back Hair / Back Hijab Silhouette (tucked cleanly under hats/caps) */}
      <g {...hatHairClipAttr}>
        <BackHairLayer styleId={hairOpt.id} color={hairFill} accent={hairAccent} isGirl={isGirl} />
      </g>

      {/* 3. Outfit Shoulders */}
      <OutfitLayer
        styleId={outfitStyle.id}
        color={outfitColorObj.hex}
        accent={outfitColorObj.accent ?? "#EDE9FE"}
      />

      {/* 4. Hijab Chest / Shoulder Drape */}
      {isHijab && (
        <HijabChestDrape styleId={hairOpt.id} color={hairColor} accent={hairAccent} />
      )}

      {/* 5. Ears (hidden under Hijab / ear-covering styles) */}
      {!hidesEars && (
        <g>
          <circle cx="16.5" cy="34" r="3.9" fill={skin.shadow} />
          <circle cx="47.5" cy="34" r="3.9" fill={skin.shadow} />
        </g>
      )}

      {/* 6. Face Base */}
      <circle cx="32" cy="33" r="14.6" fill={skin.base} />

      {/* 7. Optional Cute Facial Hair (Boys, non-Hijab) */}
      {!isHijab && facialHair.id !== "none" && (
        <FacialHairLayer styleId={facialHair.id} hairColor={hairColor} />
      )}

      {/* 8. Cheeks & Mouth */}
      <MouthAndBlushLayer styleId={mouthStyle.id} mouthStroke={skin.mouthStroke} />

      {/* 9. Eyes & Eyebrows */}
      <EyesAndBrowsLayer
        eyeStyleId={eyeStyle.id}
        eyeColor={eyeColor}
        browStyleId={browStyle.id}
        browColor={browColor}
        isGirl={isGirl}
      />

      {/* 10. Front Hair / Hijab Face-Frame (crown tucked cleanly under hats/caps) */}
      <g {...hatHairClipAttr}>
        <FrontHairOrHijabLayer
          styleId={hairOpt.id}
          color={hairFill}
          accent={hairAccent}
          glossId={glossGradId}
          isGirl={isGirl}
        />
      </g>

      {/* 11. Eyewear (always above front hair & hijab edges) */}
      <EyewearLayer
        eyewearId={eyewear.id}
        frameColor={accColorObj.hex}
        gradId={gradId}
      />

      {/* 12. Headwear & Audio */}
      <HeadwearLayer
        headwearId={headwear.id}
        color={accColorObj.hex}
        accent={accColorObj.accent ?? "#FDE047"}
        isHijab={isHijab}
      />
    </>
  );
}


const AVATAR_PRESETS: readonly AvatarPreset[] = [
  { id: "nova", label: "Nova", category: "girls" },
  { id: "nova-star", label: "Nova Star", category: "girls" },
  { id: "luna", label: "Luna", category: "girls" },
  { id: "luna-mint", label: "Luna Mint", category: "girls" },
  { id: "sakura", label: "Sakura", category: "girls" },
  { id: "sakura-gold", label: "Sakura Gold", category: "girls" },
  { id: "maya", label: "Maya", category: "girls" },
  { id: "aria-beret", label: "Aria", category: "girls" },
  { id: "leo", label: "Leo", category: "boys" },
  { id: "leo-amber", label: "Leo Amber", category: "boys" },
  { id: "kai", label: "Kai", category: "boys" },
  { id: "kai-crimson", label: "Kai Crimson", category: "boys" },
  { id: "omar", label: "Omar", category: "boys" },
  { id: "omar-cobalt", label: "Omar Cobalt", category: "boys" },
  { id: "zayd", label: "Zayd", category: "boys" },
  { id: "milo-gamer", label: "Milo", category: "boys" },
  { id: "snoo-violet", label: "PopBot", category: "characters" },
  { id: "snoo-cinema", label: "Cinema", category: "characters" },
  { id: "snoo-gold", label: "StarBot", category: "characters" },
  { id: "snoo-mint", label: "MintBot", category: "characters" },
  { id: "mochi-cat", label: "Mochi", category: "characters" },
  { id: "kuro-cat", label: "Kuro", category: "characters" },
  { id: "astro-pip", label: "Astro", category: "characters" },
  { id: "astro-rose", label: "Astro Rose", category: "characters" },
] as const;

const DEFAULT_AVATAR_ID: AvatarId = "snoo-violet";

const VALID_PRESET_AVATAR_IDS = new Set<string>(AVATAR_PRESETS.map((p) => p.id));



interface CuteEyesProps {
  y?: number;
  eyeColor?: string;
  winkRight?: boolean;
}

function CuteEyes({ y = 33.5, eyeColor = "#1D1632", winkRight = false }: CuteEyesProps) {
  return (
    <g>
      <circle cx="25.2" cy={y} r="3.3" fill={eyeColor} />
      <circle cx="26.3" cy={y - 1.1} r="1.2" fill="#FFFFFF" />
      <circle cx="24.2" cy={y + 1.1} r="0.6" fill="#FFFFFF" opacity="0.7" />
      {winkRight ? (
        <path
          d={`M35.5 ${y + 0.5} Q38.8 ${y - 2.6} 42 ${y + 0.5}`}
          fill="none"
          stroke={eyeColor}
          strokeWidth="2.3"
          strokeLinecap="round"
        />
      ) : (
        <>
          <circle cx="38.8" cy={y} r="3.3" fill={eyeColor} />
          <circle cx="39.9" cy={y - 1.1} r="1.2" fill="#FFFFFF" />
          <circle cx="37.8" cy={y + 1.1} r="0.6" fill="#FFFFFF" opacity="0.7" />
        </>
      )}
    </g>
  );
}

function Cheeks({ y = 37.8, color = "#FB7185" }: { y?: number; color?: string }) {
  return (
    <g opacity="0.48">
      <ellipse cx="21.5" cy={y} rx="3.1" ry="1.8" fill={color} />
      <ellipse cx="42.5" cy={y} rx="3.1" ry="1.8" fill={color} />
    </g>
  );
}

function AvatarIllustration({ id }: { id: string }): any {
  const resolvedId = resolveValidAvatarId(id);
  if (isValidCustomAvatarId(resolvedId)) {
    return <CustomAvatarSvgContent avatarId={resolvedId} />;
  }

  switch (resolvedId) {
    // ── GIRLS ────────────────────────────────────────────────────────────────
    case "nova":
      return (
        <>
          <rect width="64" height="64" fill="#3B1D6E" />
          <circle cx="50" cy="14" r="16" fill="#6D28D9" opacity="0.45" />
          {/* Space buns */}
          <circle cx="15" cy="20" r="8" fill="#1F1235" />
          <circle cx="49" cy="20" r="8" fill="#1F1235" />
          <circle cx="15" cy="20" r="3" fill="#C4B5FD" />
          <circle cx="49" cy="20" r="3" fill="#C4B5FD" />
          {/* Hoodie shoulders */}
          <path d="M12 64 C13 49 22 45 32 45 C42 45 51 49 52 64 Z" fill="#8B5CF6" />
          <path d="M24 46 Q32 52 40 46" fill="none" stroke="#EDE9FE" strokeWidth="2.2" strokeLinecap="round" />
          {/* Ears & face */}
          <circle cx="16.5" cy="34" r="4" fill="#FCD3B8" />
          <circle cx="47.5" cy="34" r="4" fill="#FCD3B8" />
          <circle cx="32" cy="32" r="15.5" fill="#FDE2CE" />
          {/* Bangs */}
          <path
            d="M16 30 C17 17 24 14 32 14 C40 14 47 17 48 30 C44 23 39 22 33 26 C29 22 21 23 16 30 Z"
            fill="#1F1235"
          />
          <CuteEyes />
          <Cheeks />
          <path d="M29 40 Q32 42.8 35 40" fill="none" stroke="#9F584A" strokeWidth="1.9" strokeLinecap="round" />
        </>
      );

    case "luna":
      return (
        <>
          <rect width="64" height="64" fill="#1E1B4B" />
          <circle cx="16" cy="14" r="18" fill="#4338CA" opacity="0.45" />
          {/* Long flowing lavender-dark back hair */}
          <path d="M13 30 C13 14 22 12 32 12 C42 12 51 14 51 30 L52 62 L12 62 Z" fill="#2A1C4E" />
          {/* Cat-ear headset band & glowing ears */}
          <path d="M15 24 L19 11 L26 19 Z" fill="#A78BFA" />
          <path d="M49 24 L45 11 L38 19 Z" fill="#A78BFA" />
          <path d="M17 22 L19.8 14 L24 19.5 Z" fill="#F472B6" />
          <path d="M47 22 L44.2 14 L40 19.5 Z" fill="#F472B6" />
          {/* Sweater */}
          <path d="M14 64 C15 50 23 46 32 46 C41 46 49 50 50 64 Z" fill="#6366F1" />
          {/* Face */}
          <circle cx="32" cy="33" r="14.5" fill="#FFE6D5" />
          <path
            d="M17 31 C18 19 25 16 32 16 C39 16 46 19 47 31 C42 25 36 23 32 27 C27 23 22 25 17 31 Z"
            fill="#3B236E"
          />
          <CuteEyes y={34.5} eyeColor="#1E1B4B" />
          <Cheeks y={38.5} />
          <path d="M29.2 41 Q32 43.2 34.8 41" fill="none" stroke="#9F584A" strokeWidth="1.9" strokeLinecap="round" />
        </>
      );

    case "sakura":
      return (
        <>
          <rect width="64" height="64" fill="#50183D" />
          <circle cx="48" cy="18" r="16" fill="#BE185D" opacity="0.38" />
          {/* Bob hair */}
          <path d="M14 35 C13 17 21 12 32 12 C43 12 51 17 50 35 C51 43 47 49 43 50 L21 50 C17 49 13 43 14 35 Z" fill="#3B1A2B" />
          <path d="M14 64 C15 50 23 46 32 46 C41 46 49 50 50 64 Z" fill="#F472B6" />
          <path d="M26 46 L32 54 L38 46 Z" fill="#FDF2F8" />
          {/* Face */}
          <circle cx="32" cy="33" r="14.5" fill="#FFE4D6" />
          <path d="M18 30 C19 18 26 16 32 16 C38 16 45 18 46 30 C41 25 35 23 32 25 C28 22 22 24 18 30 Z" fill="#4A2136" />
          {/* Flower clip */}
          <circle cx="43" cy="23" r="3.4" fill="#FBCFE8" />
          <circle cx="43" cy="23" r="1.4" fill="#F59E0B" />
          {/* Cute round glasses */}
          <circle cx="25.2" cy="34" r="5.3" fill="none" stroke="#F9A8D4" strokeWidth="1.6" />
          <circle cx="38.8" cy="34" r="5.3" fill="none" stroke="#F9A8D4" strokeWidth="1.6" />
          <line x1="30.5" y1="34" x2="33.5" y2="34" stroke="#F9A8D4" strokeWidth="1.6" />
          <CuteEyes y={34} />
          <Cheeks y={38.8} color="#FB7185" />
          <path d="M29.5 41.2 Q32 43.3 34.5 41.2" fill="none" stroke="#9D4E59" strokeWidth="1.8" strokeLinecap="round" />
        </>
      );

    case "maya":
      return (
        <>
          <rect width="64" height="64" fill="#2E1065" />
          <circle cx="18" cy="48" r="18" fill="#7C3AED" opacity="0.35" />
          {/* High ponytail back */}
          <path d="M35 14 C46 11 54 18 52 32 C49 27 44 25 40 24 Z" fill="#1E142E" />
          <circle cx="38" cy="16" r="3.4" fill="#F43F5E" />
          {/* Top */}
          <path d="M13 64 C14 49 22 45 32 45 C42 45 50 49 51 64 Z" fill="#A855F7" />
          <line x1="27" y1="47" x2="27" y2="57" stroke="#F5F3FF" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="37" y1="47" x2="37" y2="57" stroke="#F5F3FF" strokeWidth="1.8" strokeLinecap="round" />
          {/* Face */}
          <circle cx="16.5" cy="34" r="3.8" fill="#EBB48F" />
          <circle cx="47.5" cy="34" r="3.8" fill="#EBB48F" />
          <circle cx="32" cy="32.5" r="15" fill="#F3C19D" />
          <path d="M17 31 C17 18 24 14 32 14 C40 14 47 18 47 31 C42 22 36 21 31 24 C25 21 20 24 17 31 Z" fill="#1E142E" />
          <CuteEyes y={33.5} winkRight />
          <Cheeks color="#F43F5E" />
          <path d="M27.5 39.5 Q32 44.2 36.5 39.5 Z" fill="#FFFFFF" />
          <path d="M27.5 39.5 Q32 44.2 36.5 39.5" fill="none" stroke="#85453A" strokeWidth="1.6" strokeLinecap="round" />
        </>
      );

    // ── BOYS ─────────────────────────────────────────────────────────────────
    case "leo":
      return (
        <>
          <rect width="64" height="64" fill="#172554" />
          <circle cx="48" cy="16" r="16" fill="#2563EB" opacity="0.38" />
          {/* Hoodie */}
          <path d="M12 64 C13 49 22 45 32 45 C42 45 51 49 52 64 Z" fill="#3B82F6" />
          <path d="M23 46 L32 54 L41 46" fill="none" stroke="#DBEAFE" strokeWidth="2" strokeLinecap="round" />
          {/* Headphone headband */}
          <path d="M14 33 C14 14 50 14 50 33" fill="none" stroke="#7C3AED" strokeWidth="4" />
          <rect x="11" y="27" width="6.5" height="13" rx="3.2" fill="#8B5CF6" />
          <rect x="46.5" y="27" width="6.5" height="13" rx="3.2" fill="#8B5CF6" />
          {/* Face */}
          <circle cx="32" cy="33" r="15" fill="#FCDAC2" />
          {/* Tousled spiky hair */}
          <path
            d="M17 29 C17 17 25 14 33 14 C41 14 47 18 47 29 L43 24 L37 26 L32 21 L26 26 L21 23 Z"
            fill="#1F2937"
          />
          <CuteEyes y={34} />
          <Cheeks y={38} color="#F97316" />
          <path d="M28.5 40.5 Q32 43.5 35.8 40.2" fill="none" stroke="#8D5144" strokeWidth="2" strokeLinecap="round" />
        </>
      );

    case "kai":
      return (
        <>
          <rect width="64" height="64" fill="#0F3A42" />
          <circle cx="16" cy="18" r="18" fill="#0D9488" opacity="0.35" />
          {/* Jacket */}
          <path d="M12 64 C13 49 22 45 32 45 C42 45 51 49 52 64 Z" fill="#14B8A6" />
          <path d="M22 47 L28 64 M42 47 L36 64" stroke="#0F766E" strokeWidth="2.5" />
          {/* Face */}
          <circle cx="16.5" cy="34.5" r="3.8" fill="#E8B998" />
          <circle cx="47.5" cy="34.5" r="3.8" fill="#E8B998" />
          <circle cx="32" cy="33.5" r="14.5" fill="#F3CBB0" />
          {/* Knit Beanie */}
          <path d="M16.5 27 C17 14 25 11 32 11 C39 11 47 14 47.5 27 Z" fill="#7C3AED" />
          <rect x="15.5" y="23" width="33" height="6.5" rx="3.2" fill="#8B5CF6" />
          {/* Glasses */}
          <rect x="20" y="29.8" width="10" height="7.5" rx="2.5" fill="none" stroke="#1E293B" strokeWidth="1.8" />
          <rect x="34" y="29.8" width="10" height="7.5" rx="2.5" fill="none" stroke="#1E293B" strokeWidth="1.8" />
          <line x1="30" y1="33.5" x2="34" y2="33.5" stroke="#1E293B" strokeWidth="1.8" />
          <CuteEyes y={33.6} />
          <path d="M29 41 Q32 43.2 35 41" fill="none" stroke="#854E3E" strokeWidth="1.9" strokeLinecap="round" />
        </>
      );

    case "omar":
      return (
        <>
          <rect width="64" height="64" fill="#132F28" />
          <circle cx="48" cy="48" r="16" fill="#059669" opacity="0.3" />
          {/* Varsity jacket */}
          <path d="M12 64 C13 49 22 45 32 45 C42 45 51 49 52 64 Z" fill="#10B981" />
          <path d="M25 46 L32 58 L39 46 Z" fill="#ECFDF5" />
          {/* Curly crown */}
          <circle cx="22" cy="18" r="6" fill="#18121E" />
          <circle cx="32" cy="15" r="6.8" fill="#18121E" />
          <circle cx="42" cy="18" r="6" fill="#18121E" />
          <circle cx="17" cy="24" r="5" fill="#18121E" />
          <circle cx="47" cy="24" r="5" fill="#18121E" />
          {/* Face */}
          <circle cx="16.5" cy="34.5" r="3.8" fill="#C98D68" />
          <circle cx="47.5" cy="34.5" r="3.8" fill="#C98D68" />
          <circle cx="32" cy="33.5" r="14.5" fill="#D99E78" />
          {/* Curly fringe */}
          <path d="M19 25 Q24 21 28 24 Q33 20 38 24 Q42 21 45 25 C43 18 21 18 19 25 Z" fill="#18121E" />
          <CuteEyes y={34} eyeColor="#120F1A" />
          <Cheeks y={38} color="#E11D48" />
          <path d="M28 40 Q32 44 36 40 Z" fill="#FFFFFF" />
        </>
      );

    case "zayd":
      return (
        <>
          <rect width="64" height="64" fill="#321A4A" />
          <circle cx="46" cy="18" r="16" fill="#9333EA" opacity="0.38" />
          {/* Jacket */}
          <path d="M12 64 C13 49 22 45 32 45 C42 45 51 49 52 64 Z" fill="#6D28D9" />
          <circle cx="32" cy="54" r="3.5" fill="#FBBF24" />
          {/* Face */}
          <circle cx="16.5" cy="34.5" r="3.8" fill="#F1C39E" />
          <circle cx="47.5" cy="34.5" r="3.8" fill="#F1C39E" />
          <circle cx="32" cy="33.5" r="14.5" fill="#F7CFAF" />
          {/* Swept hair under cap */}
          <path d="M18 30 L24 23 L31 27 L38 22 L46 29 C45 19 19 19 18 30 Z" fill="#272038" />
          {/* Backwards baseball cap */}
          <path d="M16 25 C17 13 25 11 32 11 C39 11 47 13 48 25 Z" fill="#F59E0B" />
          <path d="M42 21.5 L50 23 L49.5 26.5 L42 25 Z" fill="#D97706" />
          <CuteEyes y={34.5} />
          <path d="M29 41 Q33 43.2 36.5 39.8" fill="none" stroke="#854E3E" strokeWidth="2" strokeLinecap="round" />
        </>
      );

    // ── MASCOTS (Reddit Snoo & Cinema Characters) ────────────────────────────
    case "snoo-violet":
    default:
      return (
        <>
          <rect width="64" height="64" fill="#4C1D95" />
          <circle cx="32" cy="16" r="20" fill="#7C3AED" opacity="0.55" />
          {/* Antenna */}
          <path d="M32 21 L35 12 L43 13.5" fill="none" stroke="#F5F3FF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="44.5" cy="14" r="3.6" fill="#C4B5FD" />
          {/* Snoo shoulders */}
          <path d="M15 64 C16 50 23 47 32 47 C41 47 48 50 49 64 Z" fill="#EDE9FE" />
          {/* Ears */}
          <circle cx="15" cy="33" r="4.5" fill="#FFFFFF" />
          <circle cx="49" cy="33" r="4.5" fill="#FFFFFF" />
          <circle cx="15" cy="33" r="2.2" fill="#DDD6FE" />
          <circle cx="49" cy="33" r="2.2" fill="#DDD6FE" />
          {/* Wide Snoo oval head */}
          <ellipse cx="32" cy="35" rx="16.5" ry="13.5" fill="#FFFFFF" />
          {/* Luminous amethyst Snoo eyes */}
          <circle cx="25.2" cy="34.5" r="3.4" fill="#7C3AED" />
          <circle cx="38.8" cy="34.5" r="3.4" fill="#7C3AED" />
          <circle cx="26.2" cy="33.4" r="1.1" fill="#FFFFFF" />
          <circle cx="39.8" cy="33.4" r="1.1" fill="#FFFFFF" />
          <Cheeks y={38.8} color="#A78BFA" />
          <path d="M27.5 41.2 Q32 44.5 36.5 41.2" fill="none" stroke="#2E1065" strokeWidth="2" strokeLinecap="round" />
        </>
      );

    case "snoo-cinema":
      return (
        <>
          <rect width="64" height="64" fill="#1E1B4B" />
          <circle cx="48" cy="14" r="16" fill="#8B5CF6" opacity="0.45" />
          {/* Antenna */}
          <path d="M32 21 L34 11 L42 12.5" fill="none" stroke="#EDE9FE" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="43.5" cy="13" r="3.4" fill="#F472B6" />
          {/* Popcorn-striped collar */}
          <path d="M15 64 C16 50 23 47 32 47 C41 47 48 50 49 64 Z" fill="#7C3AED" />
          {/* Ears & head */}
          <circle cx="15" cy="33.5" r="4.3" fill="#F8FAFC" />
          <circle cx="49" cy="33.5" r="4.3" fill="#F8FAFC" />
          <ellipse cx="32" cy="35" rx="16.5" ry="13.5" fill="#FFFFFF" />
          {/* 3D Cinema glasses */}
          <rect x="18" y="29.5" width="28" height="9.5" rx="2.5" fill="#E2E8F0" />
          <rect x="20" y="31.2" width="10" height="6" rx="1.2" fill="#22D3EE" />
          <rect x="34" y="31.2" width="10" height="6" rx="1.2" fill="#F43F5E" />
          {/* Cheerful smile */}
          <path d="M27.8 42 Q32 45 36.2 42" fill="none" stroke="#1E1B4B" strokeWidth="2" strokeLinecap="round" />
        </>
      );

    case "mochi-cat":
      return (
        <>
          <rect width="64" height="64" fill="#4A1D4E" />
          <circle cx="18" cy="16" r="16" fill="#EC4899" opacity="0.32" />
          {/* Hoodie */}
          <path d="M15 64 C16 50 23 46 32 46 C41 46 48 50 49 64 Z" fill="#F472B6" />
          {/* Cat ears */}
          <path d="M15 30 L17 13 L28 23 Z" fill="#FFFDF9" />
          <path d="M49 30 L47 13 L36 23 Z" fill="#FFFDF9" />
          <path d="M18 26 L19 16.5 L25.5 22.5 Z" fill="#F9A8D4" />
          <path d="M46 26 L45 16.5 L38.5 22.5 Z" fill="#F9A8D4" />
          {/* Cat head */}
          <ellipse cx="32" cy="35.5" rx="16.5" ry="14" fill="#FFFDF9" />
          <CuteEyes y={34.5} eyeColor="#3B0764" />
          <Cheeks y={38.5} color="#F472B6" />
          {/* Whiskers & ":3" mouth */}
          <line x1="17" y1="36" x2="12" y2="35" stroke="#CBD5E1" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="17" y1="39" x2="12" y2="40" stroke="#CBD5E1" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="47" y1="36" x2="52" y2="35" stroke="#CBD5E1" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="47" y1="39" x2="52" y2="40" stroke="#CBD5E1" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M28 40.5 Q30 43 32 40.5 Q34 43 36 40.5" fill="none" stroke="#831843" strokeWidth="1.7" strokeLinecap="round" />
        </>
      );

    case "astro-pip":
      return (
        <>
          <rect width="64" height="64" fill="#0F172A" />
          <circle cx="48" cy="14" r="14" fill="#6366F1" opacity="0.45" />
          <circle cx="14" cy="20" r="1.5" fill="#FDE047" />
          <circle cx="52" cy="46" r="1.5" fill="#C4B5FD" />
          {/* Suit */}
          <path d="M14 64 C15 50 22 46 32 46 C42 46 50 50 50 64 Z" fill="#E2E8F0" />
          <rect x="26" y="51" width="12" height="6" rx="3" fill="#7C3AED" />
          {/* Helmet outer & visor */}
          <circle cx="32" cy="33" r="16.5" fill="#F8FAFC" />
          <ellipse cx="32" cy="33.5" rx="12.5" ry="10.5" fill="#1E1B4B" />
          {/* Glowing visor eyes */}
          <circle cx="26.8" cy="33" r="2.6" fill="#38BDF8" />
          <circle cx="37.2" cy="33" r="2.6" fill="#38BDF8" />
          <circle cx="27.6" cy="32.1" r="0.9" fill="#FFFFFF" />
          <circle cx="38" cy="32.1" r="0.9" fill="#FFFFFF" />
          <path d="M29 38.2 Q32 40.2 35 38.2" fill="none" stroke="#C4B5FD" strokeWidth="1.7" strokeLinecap="round" />
        </>
      );

    case "nova-star":
      return (
        <>
          <rect width="64" height="64" fill="#1E1B4B" />
          <circle cx="16" cy="16" r="16" fill="#0EA5E9" opacity="0.32" />
          {/* Lavender space buns + star ties */}
          <circle cx="15" cy="20" r="8" fill="#4C1D95" />
          <circle cx="49" cy="20" r="8" fill="#4C1D95" />
          <circle cx="15" cy="20" r="3" fill="#38BDF8" />
          <circle cx="49" cy="20" r="3" fill="#38BDF8" />
          {/* Hoodie */}
          <path d="M12 64 C13 49 22 45 32 45 C42 45 51 49 52 64 Z" fill="#0284C7" />
          <path d="M24 46 Q32 52 40 46" fill="none" stroke="#E0F2FE" strokeWidth="2.2" strokeLinecap="round" />
          {/* Face */}
          <circle cx="16.5" cy="34" r="4" fill="#FCD3B8" />
          <circle cx="47.5" cy="34" r="4" fill="#FCD3B8" />
          <circle cx="32" cy="32" r="15.5" fill="#FFE7D6" />
          <path
            d="M16 30 C17 17 24 14 32 14 C40 14 47 17 48 30 C44 23 39 22 33 26 C29 22 21 23 16 30 Z"
            fill="#5B21B6"
          />
          <polygon points="41,19 42.2,21.5 44.8,21.8 42.9,23.6 43.4,26.2 41,24.9 38.6,26.2 39.1,23.6 37.2,21.8 39.8,21.5" fill="#FDE047" />
          <CuteEyes eyeColor="#1E1B4B" winkRight />
          <Cheeks color="#FB7185" />
          <path d="M28.5 39.8 Q32 43.2 35.5 39.8" fill="none" stroke="#9F584A" strokeWidth="1.9" strokeLinecap="round" />
        </>
      );

    case "luna-mint":
      return (
        <>
          <rect width="64" height="64" fill="#0F2933" />
          <circle cx="48" cy="18" r="18" fill="#14B8A6" opacity="0.32" />
          {/* Flowing silver hair */}
          <path d="M13 30 C13 14 22 12 32 12 C42 12 51 14 51 30 L52 62 L12 62 Z" fill="#94A3B8" />
          {/* Teal cat-ear headset */}
          <path d="M15 24 L19 11 L26 19 Z" fill="#2DD4BF" />
          <path d="M49 24 L45 11 L38 19 Z" fill="#2DD4BF" />
          <path d="M17 22 L19.8 14 L24 19.5 Z" fill="#FDE047" />
          <path d="M47 22 L44.2 14 L40 19.5 Z" fill="#FDE047" />
          <path d="M14 64 C15 50 23 46 32 46 C41 46 49 50 50 64 Z" fill="#0D9488" />
          <circle cx="32" cy="33" r="14.5" fill="#FFE6D5" />
          <path
            d="M17 31 C18 19 25 16 32 16 C39 16 46 19 47 31 C42 25 36 23 32 27 C27 23 22 25 17 31 Z"
            fill="#CBD5E1"
          />
          <CuteEyes y={34.5} eyeColor="#0F766E" />
          <Cheeks y={38.5} color="#FDA4AF" />
          <path d="M29.2 41 Q32 43.2 34.8 41" fill="none" stroke="#9F584A" strokeWidth="1.9" strokeLinecap="round" />
        </>
      );

    case "sakura-gold":
      return (
        <>
          <rect width="64" height="64" fill="#451A2B" />
          <circle cx="16" cy="16" r="18" fill="#F59E0B" opacity="0.28" />
          {/* Warm chestnut bob */}
          <path d="M14 35 C13 17 21 12 32 12 C43 12 51 17 50 35 C51 43 47 49 43 50 L21 50 C17 49 13 43 14 35 Z" fill="#78350F" />
          <path d="M14 64 C15 50 23 46 32 46 C41 46 49 50 50 64 Z" fill="#FB7185" />
          <path d="M26 46 L32 54 L38 46 Z" fill="#FFFBEB" />
          <circle cx="32" cy="33" r="14.5" fill="#FFE4D6" />
          <path d="M18 30 C19 18 26 16 32 16 C38 16 45 18 46 30 C41 25 35 23 32 25 C28 22 22 24 18 30 Z" fill="#92400E" />
          {/* Gold clip */}
          <circle cx="21" cy="23" r="3" fill="#FDE047" />
          <circle cx="21" cy="23" r="1.3" fill="#F97316" />
          <CuteEyes y={34} eyeColor="#451A03" winkRight />
          <Cheeks y={38.8} color="#FB7185" />
          <path d="M29 41 Q32 43.8 35 41" fill="none" stroke="#9D4E59" strokeWidth="1.8" strokeLinecap="round" />
        </>
      );

    case "aria-beret":
      return (
        <>
          <rect width="64" height="64" fill="#3B1228" />
          <circle cx="48" cy="48" r="18" fill="#BE185D" opacity="0.28" />
          {/* Caramel braids */}
          <circle cx="15" cy="44" r="5" fill="#92400E" />
          <circle cx="14" cy="52" r="4.5" fill="#92400E" />
          <circle cx="49" cy="44" r="5" fill="#92400E" />
          <circle cx="50" cy="52" r="4.5" fill="#92400E" />
          {/* Cream sweater & scarf */}
          <path d="M13 64 C14 49 22 45 32 45 C42 45 50 49 51 64 Z" fill="#F5F3FF" />
          <rect x="20" y="46" width="24" height="6.5" rx="3.2" fill="#E11D48" />
          <circle cx="32" cy="33" r="14.5" fill="#F7CFAF" />
          <path d="M17 31 C18 19 25 16 32 16 C39 16 46 19 47 31 C42 23 36 22 32 25 C27 22 22 24 17 31 Z" fill="#B45309" />
          {/* Tilted velvet beret */}
          <ellipse cx="34" cy="17" rx="16" ry="6.5" transform="rotate(-10 34 17)" fill="#9F1239" />
          <line x1="33" y1="10.5" x2="34.5" y2="8" stroke="#9F1239" strokeWidth="2.2" strokeLinecap="round" />
          <CuteEyes y={34} eyeColor="#3B1D0E" />
          <Cheeks y={38.5} color="#F43F5E" />
          <path d="M29.2 41 Q32 43.2 34.8 41" fill="none" stroke="#85453A" strokeWidth="1.9" strokeLinecap="round" />
        </>
      );

    case "leo-amber":
      return (
        <>
          <rect width="64" height="64" fill="#2B190E" />
          <circle cx="18" cy="16" r="16" fill="#EA580C" opacity="0.34" />
          <path d="M12 64 C13 49 22 45 32 45 C42 45 51 49 52 64 Z" fill="#334155" />
          <path d="M23 46 L32 54 L41 46" fill="none" stroke="#FDBA74" strokeWidth="2" strokeLinecap="round" />
          {/* Amber headphones */}
          <path d="M14 33 C14 14 50 14 50 33" fill="none" stroke="#F59E0B" strokeWidth="4" />
          <rect x="11" y="27" width="6.5" height="13" rx="3.2" fill="#FB923C" />
          <rect x="46.5" y="27" width="6.5" height="13" rx="3.2" fill="#FB923C" />
          <circle cx="32" cy="33" r="15" fill="#FCDAC2" />
          {/* Golden spiky hair */}
          <path
            d="M17 29 C17 17 25 14 33 14 C41 14 47 18 47 29 L43 24 L37 26 L32 21 L26 26 L21 23 Z"
            fill="#D97706"
          />
          <CuteEyes y={34} eyeColor="#1E293B" winkRight />
          <Cheeks y={38} color="#F97316" />
          <path d="M28.5 40.5 Q32 43.5 35.8 40.2" fill="none" stroke="#8D5144" strokeWidth="2" strokeLinecap="round" />
        </>
      );

    case "kai-crimson":
      return (
        <>
          <rect width="64" height="64" fill="#31101C" />
          <circle cx="48" cy="18" r="16" fill="#E11D48" opacity="0.32" />
          <path d="M12 64 C13 49 22 45 32 45 C42 45 51 49 52 64 Z" fill="#BE123C" />
          <path d="M22 47 L28 64 M42 47 L36 64" stroke="#881337" strokeWidth="2.5" />
          <circle cx="16.5" cy="34.5" r="3.8" fill="#E8B998" />
          <circle cx="47.5" cy="34.5" r="3.8" fill="#E8B998" />
          <circle cx="32" cy="33.5" r="14.5" fill="#F3CBB0" />
          {/* Charcoal knit beanie */}
          <path d="M16.5 27 C17 14 25 11 32 11 C39 11 47 14 47.5 27 Z" fill="#1E293B" />
          <rect x="15.5" y="23" width="33" height="6.5" rx="3.2" fill="#334155" />
          {/* Round tinted shades */}
          <circle cx="25.2" cy="33.5" r="5" fill="#18181B" stroke="#E2E8F0" strokeWidth="1.6" />
          <circle cx="38.8" cy="33.5" r="5" fill="#18181B" stroke="#E2E8F0" strokeWidth="1.6" />
          <line x1="30.2" y1="33.5" x2="33.8" y2="33.5" stroke="#E2E8F0" strokeWidth="1.6" />
          <path d="M29 41 Q32 43.2 35 41" fill="none" stroke="#854E3E" strokeWidth="1.9" strokeLinecap="round" />
        </>
      );

    case "omar-cobalt":
      return (
        <>
          <rect width="64" height="64" fill="#0F172A" />
          <circle cx="16" cy="48" r="16" fill="#2563EB" opacity="0.34" />
          <path d="M12 64 C13 49 22 45 32 45 C42 45 51 49 52 64 Z" fill="#2563EB" />
          <path d="M25 46 L32 58 L39 46 Z" fill="#EFF6FF" />
          {/* Clean cropped fade */}
          <path d="M17 31 C17 16 24 13 32 13 C40 13 47 16 47 31 Z" fill="#18121E" />
          <circle cx="16.5" cy="34.5" r="3.8" fill="#C98D68" />
          <circle cx="47.5" cy="34.5" r="3.8" fill="#C98D68" />
          <circle cx="32" cy="33.5" r="14.5" fill="#D99E78" />
          <path d="M17.5 28 C18 18 25 15 32 15 C39 15 46 18 46.5 28 C41 23 36 22 32 22 C28 22 23 23 17.5 28 Z" fill="#18121E" />
          <CuteEyes y={34} eyeColor="#120F1A" />
          <Cheeks y={38} color="#E11D48" />
          <path d="M28.5 40.5 Q32 43.2 36 39.8" fill="none" stroke="#6B3A2E" strokeWidth="2" strokeLinecap="round" />
        </>
      );

    case "milo-gamer":
      return (
        <>
          <rect width="64" height="64" fill="#112A2C" />
          <circle cx="48" cy="18" r="16" fill="#10B981" opacity="0.34" />
          <path d="M12 64 C13 49 22 45 32 45 C42 45 51 49 52 64 Z" fill="#10B981" />
          <circle cx="32" cy="55" r="3.2" fill="#A7F3D0" />
          <circle cx="16.5" cy="34.5" r="3.8" fill="#F1C39E" />
          <circle cx="47.5" cy="34.5" r="3.8" fill="#F1C39E" />
          <circle cx="32" cy="33.5" r="14.5" fill="#FDE2CE" />
          {/* Violet cap */}
          <path d="M16 26 C17 14 25 11 32 11 C39 11 47 14 48 26 Z" fill="#7C3AED" />
          <path d="M15 24.5 L49 24.5 L47 27.5 L17 27.5 Z" fill="#5B21B6" />
          {/* Retro pixel visor */}
          <rect x="19.5" y="30" width="25" height="7" rx="2.5" fill="#0F172A" />
          <rect x="23" y="32.2" width="5" height="2.6" rx="1" fill="#34D399" />
          <rect x="36" y="32.2" width="5" height="2.6" rx="1" fill="#34D399" />
          <path d="M28.5 40.5 Q32 43.2 35.5 40.5" fill="none" stroke="#854E3E" strokeWidth="1.9" strokeLinecap="round" />
        </>
      );

    case "snoo-gold":
      return (
        <>
          <rect width="64" height="64" fill="#18122B" />
          <circle cx="32" cy="18" r="18" fill="#F59E0B" opacity="0.32" />
          {/* Antenna with gold star tip */}
          <path d="M32 21 L35 11 L43 12.5" fill="none" stroke="#FDE68A" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="44.5" cy="13" r="3.6" fill="#FBBF24" />
          <path d="M15 64 C16 50 23 47 32 47 C41 47 48 50 49 64 Z" fill="#F59E0B" />
          <circle cx="15" cy="33" r="4.5" fill="#272042" />
          <circle cx="49" cy="33" r="4.5" fill="#272042" />
          <circle cx="15" cy="33" r="2.2" fill="#FBBF24" />
          <circle cx="49" cy="33" r="2.2" fill="#FBBF24" />
          <ellipse cx="32" cy="35" rx="16.5" ry="13.5" fill="#1E1B38" stroke="#FBBF24" strokeWidth="1.6" />
          <circle cx="25.2" cy="34.5" r="3.3" fill="#FBBF24" />
          <circle cx="38.8" cy="34.5" r="3.3" fill="#FBBF24" />
          <circle cx="26.2" cy="33.4" r="1.1" fill="#FFFFFF" />
          <circle cx="39.8" cy="33.4" r="1.1" fill="#FFFFFF" />
          <path d="M27.5 41.2 Q32 44.5 36.5 41.2" fill="none" stroke="#FDE68A" strokeWidth="2" strokeLinecap="round" />
        </>
      );

    case "snoo-mint":
      return (
        <>
          <rect width="64" height="64" fill="#0B2E33" />
          <circle cx="18" cy="18" r="18" fill="#2DD4BF" opacity="0.35" />
          <path d="M32 21 L34 11 L42 12.5" fill="none" stroke="#CCFBF1" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="43.5" cy="13" r="3.6" fill="#5EEAD4" />
          <path d="M15 64 C16 50 23 47 32 47 C41 47 48 50 49 64 Z" fill="#14B8A6" />
          <circle cx="15" cy="33" r="4.5" fill="#ECFDF5" />
          <circle cx="49" cy="33" r="4.5" fill="#ECFDF5" />
          <circle cx="15" cy="33" r="2.2" fill="#5EEAD4" />
          <circle cx="49" cy="33" r="2.2" fill="#5EEAD4" />
          <ellipse cx="32" cy="35" rx="16.5" ry="13.5" fill="#F0FDFA" />
          <CuteEyes y={34.5} eyeColor="#0F766E" winkRight />
          <Cheeks y={38.8} color="#2DD4BF" />
          <path d="M27.5 41.2 Q32 44.5 36.5 41.2" fill="none" stroke="#0F766E" strokeWidth="2" strokeLinecap="round" />
        </>
      );

    case "kuro-cat":
      return (
        <>
          <rect width="64" height="64" fill="#1A102C" />
          <circle cx="48" cy="16" r="16" fill="#8B5CF6" opacity="0.32" />
          <path d="M15 64 C16 50 23 46 32 46 C41 46 48 50 49 64 Z" fill="#7C3AED" />
          <circle cx="32" cy="52.5" r="3.3" fill="#FDE047" />
          {/* Black cat ears */}
          <path d="M15 30 L17 13 L28 23 Z" fill="#1F1B2E" />
          <path d="M49 30 L47 13 L36 23 Z" fill="#1F1B2E" />
          <path d="M18 26 L19 16.5 L25.5 22.5 Z" fill="#A78BFA" />
          <path d="M46 26 L45 16.5 L38.5 22.5 Z" fill="#A78BFA" />
          <ellipse cx="32" cy="35.5" rx="16.5" ry="14" fill="#1F1B2E" />
          {/* Golden cat eyes */}
          <circle cx="25.2" cy="34.5" r="3.4" fill="#FACC15" />
          <circle cx="38.8" cy="34.5" r="3.4" fill="#FACC15" />
          <circle cx="26.2" cy="33.4" r="1.1" fill="#FFFFFF" />
          <circle cx="39.8" cy="33.4" r="1.1" fill="#FFFFFF" />
          <line x1="17" y1="36" x2="12" y2="35" stroke="#64748B" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="17" y1="39" x2="12" y2="40" stroke="#64748B" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="47" y1="36" x2="52" y2="35" stroke="#64748B" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="47" y1="39" x2="52" y2="40" stroke="#64748B" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M28 40.5 Q30 43 32 40.5 Q34 43 36 40.5" fill="none" stroke="#F472B6" strokeWidth="1.7" strokeLinecap="round" />
        </>
      );

    case "astro-rose":
      return (
        <>
          <rect width="64" height="64" fill="#2A0F24" />
          <circle cx="16" cy="14" r="14" fill="#EC4899" opacity="0.38" />
          <circle cx="50" cy="20" r="1.5" fill="#FDE047" />
          <circle cx="14" cy="48" r="1.5" fill="#F9A8D4" />
          <path d="M14 64 C15 50 22 46 32 46 C42 46 49 50 50 64 Z" fill="#FDF2F8" />
          <rect x="26" y="51" width="12" height="6" rx="3" fill="#EC4899" />
          <circle cx="32" cy="33" r="16.5" fill="#FCE7F3" />
          <ellipse cx="32" cy="33.5" rx="12.5" ry="10.5" fill="#3B0764" />
          <circle cx="26.8" cy="33" r="2.6" fill="#F472B6" />
          <circle cx="27.6" cy="32.1" r="0.9" fill="#FFFFFF" />
          <path d="M34.2 33.4 Q37.2 30.6 40.2 33.4" fill="none" stroke="#F472B6" strokeWidth="2.1" strokeLinecap="round" />
          <path d="M29 38.2 Q32 40.2 35 38.2" fill="none" stroke="#FDE68A" strokeWidth="1.7" strokeLinecap="round" />
        </>
      );
  }
}




const VALID_PRESET_SET = new Set<string>(AVATAR_PRESETS.map((p) => p.id));

export function isValidAvatarId(raw: unknown): boolean {
  return typeof raw === "string" && (VALID_PRESET_SET.has(raw) || isValidCustomAvatarId(raw));
}

export function resolveValidAvatarId(raw: unknown): string {
  return typeof raw === "string" && isValidAvatarId(raw) ? raw : "snoo-violet";
}

export function resolveEffectiveAvatarId(rawAvatarId: unknown, username = ""): string {
  const cleanRaw = typeof rawAvatarId === "string" ? rawAvatarId.trim() : "";
  if (cleanRaw && isValidAvatarId(cleanRaw)) return cleanRaw;

  const cleanPeer = String(username || "").trim().toLowerCase();
  if (cleanPeer === "maya") return "maya";
  if (cleanPeer === "noor") return "luna";
  if (cleanPeer === "tariq") return "kai";
  if (cleanPeer === "omar") return "omar";
  if (cleanPeer === "sakura") return "sakura";
  if (cleanPeer === "leo") return "leo";

  if (!cleanPeer) return "snoo-violet";
  let hash = 0;
  for (let i = 0; i < cleanPeer.length; i++) {
    hash = (hash * 31 + cleanPeer.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PRESETS[hash % AVATAR_PRESETS.length].id;
}

export function describeAvatarLabel(avatarId: string): string {
  if (isValidCustomAvatarId(avatarId)) return "Studio Avatar";
  const match = AVATAR_PRESETS.find((p) => p.id === avatarId);
  return match ? match.label : "PopBot";
}

export function renderEpilodAvatarSvg(rawAvatarId: unknown, username = ""): string {
  const resolved = resolveEffectiveAvatarId(rawAvatarId, username);
  const inner = AvatarIllustration({ id: resolved });
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" preserveAspectRatio="xMidYMid meet">' +
    String(inner || "") +
    "</svg>"
  );
}
