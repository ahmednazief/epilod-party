import type { SubtitleEncodingHint } from "./mpv";

export const SUBTITLE_STYLE_STORAGE_KEY = "ep.subStyle.v1";

export interface SubtitleStylePreferences {
  font: string;
  fontSize: number;
  color: string;
  borderSize: number;
  pos: number;
  overrideAssStyle: boolean;
  encodingHint: SubtitleEncodingHint;
}

export const DEFAULT_SUBTITLE_STYLE_PREFS: SubtitleStylePreferences = {
  font: "Noto Sans Arabic",
  fontSize: 44,
  color: "#FFFFFF",
  borderSize: 2.5,
  pos: 95,
  overrideAssStyle: false,
  encodingHint: "auto",
};

const VALID_ENCODINGS: ReadonlySet<string> = new Set([
  "auto",
  "utf8",
  "windows1256",
  "windows1252",
  "windows1251",
]);

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export function sanitizeSubtitleStylePrefs(raw: unknown): SubtitleStylePreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_SUBTITLE_STYLE_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  const font =
    typeof obj.font === "string" && obj.font.trim().length > 0 && obj.font.trim().length <= 64
      ? obj.font.trim()
      : DEFAULT_SUBTITLE_STYLE_PREFS.font;
  const fontSize =
    typeof obj.fontSize === "number" && Number.isFinite(obj.fontSize)
      ? Math.max(16, Math.min(96, Math.round(obj.fontSize)))
      : DEFAULT_SUBTITLE_STYLE_PREFS.fontSize;
  const color =
    typeof obj.color === "string" && HEX_COLOR_RE.test(obj.color.trim())
      ? obj.color.trim().toUpperCase()
      : DEFAULT_SUBTITLE_STYLE_PREFS.color;
  const borderSize =
    typeof obj.borderSize === "number" && Number.isFinite(obj.borderSize)
      ? Math.max(0, Math.min(8, Math.round(obj.borderSize * 2) / 2))
      : DEFAULT_SUBTITLE_STYLE_PREFS.borderSize;
  const pos =
    typeof obj.pos === "number" && Number.isFinite(obj.pos)
      ? Math.max(5, Math.min(100, Math.round(obj.pos)))
      : DEFAULT_SUBTITLE_STYLE_PREFS.pos;
  const overrideAssStyle =
    typeof obj.overrideAssStyle === "boolean"
      ? obj.overrideAssStyle
      : DEFAULT_SUBTITLE_STYLE_PREFS.overrideAssStyle;
  const encodingHint =
    typeof obj.encodingHint === "string" && VALID_ENCODINGS.has(obj.encodingHint)
      ? (obj.encodingHint as SubtitleEncodingHint)
      : DEFAULT_SUBTITLE_STYLE_PREFS.encodingHint;

  return {
    font,
    fontSize,
    color,
    borderSize,
    pos,
    overrideAssStyle,
    encodingHint,
  };
}
