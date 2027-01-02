function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.replace("#", "").trim();
  if (clean.length !== 6) return null;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if ([r, g, b].some((n) => Number.isNaN(n))) return null;
  return [r, g, b];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

export const ACHROMATIC_AVATAR_ACCENT_RGB = "148, 163, 240";

export function isChromaticHex(hex: string): boolean {
  const parsed = parseHexRgb(hex);
  if (!parsed) return false;
  const [r, g, b] = parsed;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 36) return false;
  const [, s] = rgbToHsl(r, g, b);
  return s >= 0.16;
}

export interface AvatarPosterPalette {
  deepRgb: string;
  primaryRgb: string;
  secondaryRgb: string;
  highlightRgb: string;
}

export function rawHexToRgbTriplet(hex: string, fallback = "28, 22, 52"): string {
  const parsed = parseHexRgb(hex);
  if (!parsed) return fallback;
  const [r, g, b] = parsed;
  const [h, s, l] = rgbToHsl(r, g, b);
  if (l > 0.34) {
    const [dr, dg, db] = hslToRgb(h, Math.min(0.85, s), 0.24);
    return `${dr}, ${dg}, ${db}`;
  }
  return `${r}, ${g}, ${b}`;
}

export function shiftHexHueToRgbTriplet(
  hex: string,
  degShift: number,
  satFloor = 0.58,
  lightTarget = 0.68,
): string {
  const baseHex = isChromaticHex(hex) ? hex : "#8B5CF6";
  const parsed = parseHexRgb(baseHex) ?? [139, 92, 246];
  const [h, s] = rgbToHsl(parsed[0], parsed[1], parsed[2]);
  const shiftedH = (((h + degShift / 360) % 1) + 1) % 1;
  const normS = Math.min(0.9, Math.max(satFloor, s));
  const [nr, ng, nb] = hslToRgb(shiftedH, normS, lightTarget);
  return `${nr}, ${ng}, ${nb}`;
}

function rgbDistance(hexA: string, hexB: string): number {
  const a = parseHexRgb(hexA);
  const b = parseHexRgb(hexB);
  if (!a || !b) return 999;
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function buildPosterPaletteFromHexes(
  deepHex: string,
  primaryHex: string,
  secondaryHex?: string,
  highlightHex?: string,
): AvatarPosterPalette {
  const deepRgb = rawHexToRgbTriplet(deepHex, "26, 20, 48");
  const primaryRgb = hexToRgbTriplet(primaryHex);
  const useSecondary =
    Boolean(secondaryHex) &&
    isChromaticHex(secondaryHex!) &&
    rgbDistance(primaryHex, secondaryHex!) > 42;
  const secondaryRgb = useSecondary
    ? hexToRgbTriplet(secondaryHex!)
    : shiftHexHueToRgbTriplet(primaryHex, 42, 0.62, 0.62);
  const useHighlight = Boolean(highlightHex) && isChromaticHex(highlightHex!);
  const highlightRgb = useHighlight
    ? hexToRgbTriplet(highlightHex!)
    : shiftHexHueToRgbTriplet(
        secondaryHex && isChromaticHex(secondaryHex) ? secondaryHex : primaryHex,
        26,
        0.72,
        0.76,
      );
  return {
    deepRgb,
    primaryRgb,
    secondaryRgb,
    highlightRgb,
  };
}

export function avatarPosterCssVars(palette: AvatarPosterPalette): Record<string, string> {
  return {
    "--poster-deep-rgb": palette.deepRgb,
    "--poster-primary-rgb": palette.primaryRgb,
    "--poster-secondary-rgb": palette.secondaryRgb,
    "--poster-highlight-rgb": palette.highlightRgb,
    "--profile-accent-rgb": palette.primaryRgb,
  };
}

/**
 * Normalizes any hex color (black, dark, gray, white, cream, pastel, neon) into a
 * luminous, high-contrast "r, g, b" accent triplet suitable for dark glass cards.
 */
export function hexToRgbTriplet(hex: string): string {
  const parsed = parseHexRgb(hex);
  if (!parsed) return "167, 139, 250";
  const [r, g, b] = parsed;
  if (!isChromaticHex(hex)) return ACHROMATIC_AVATAR_ACCENT_RGB;
  const [h, s, l] = rgbToHsl(r, g, b);
  const normS = Math.min(0.88, Math.max(0.55, s));
  const normL = Math.min(0.72, Math.max(0.58, l));
  const [nr, ng, nb] = hslToRgb(h, normS, normL);
  return `${nr}, ${ng}, ${nb}`;
}
