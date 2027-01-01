import { create } from "zustand";
import type { AutoSyncStage } from "../lib/autoSyncSummary";
import type { AutoSyncResult, MpvTrack, SubStyleParams, SubtitleEncodingHint } from "../lib/mpv";
import {
  DEFAULT_SUBTITLE_STYLE_PREFS,
  SUBTITLE_STYLE_STORAGE_KEY,
  sanitizeSubtitleStylePrefs,
  type SubtitleStylePreferences,
} from "../lib/subtitleStylePrefs";

function readSubtitleStyleStorage(): SubtitleStylePreferences {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(SUBTITLE_STYLE_STORAGE_KEY);
      if (raw) {
        return sanitizeSubtitleStylePrefs(JSON.parse(raw));
      }
    }
  } catch {
    // Ignore storage read restrictions
  }
  return { ...DEFAULT_SUBTITLE_STYLE_PREFS };
}

function writeSubtitleStyleStorage(style: SubtitleStylePreferences): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(SUBTITLE_STYLE_STORAGE_KEY, JSON.stringify(style));
    }
  } catch {
    // Ignore storage write restrictions
  }
}

export interface PreSyncTarget {
  wasEmbedded: boolean;
  trackId: number | null;
  originalFilePath: string | null;
}

function readBoldStorage(): boolean {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem("ep.subBold") === "true";
    }
  } catch {
    // Ignore storage read restrictions
  }
  return false;
}

function writeBoldStorage(enabled: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("ep.subBold", enabled ? "true" : "false");
    }
  } catch {
    // Ignore storage write restrictions
  }
}

export const SUBTITLE_FONTS = [
  "Noto Sans Arabic",
  "Inter",
  "Segoe UI",
  "Arial",
  "Tahoma",
] as const;

export const SUBTITLE_COLORS = [
  { label: "White", labelAr: "أبيض", hex: "#FFFFFF" },
  { label: "Warm Gold", labelAr: "ذهبي دافئ", hex: "#FDE047" },
  { label: "Cyan", labelAr: "سماوي", hex: "#67E8F9" },
  { label: "Mint", labelAr: "أخضر هادئ", hex: "#86EFAC" },
] as const;

export const SUBTITLE_ENCODING_OPTIONS: ReadonlyArray<{
  value: SubtitleEncodingHint;
  label: string;
  labelAr: string;
}> = [
  { value: "auto", label: "Auto-detect", labelAr: "كشف تلقائي" },
  { value: "utf8", label: "UTF-8", labelAr: "UTF-8" },
  { value: "windows1256", label: "Arabic (Windows-1256)", labelAr: "عربي (Windows-1256)" },
  { value: "windows1252", label: "Western (Windows-1252)", labelAr: "غربي (Windows-1252)" },
  { value: "windows1251", label: "Cyrillic (Windows-1251)", labelAr: "سيريلي (Windows-1251)" },
];

export const PREFERRED_SUBTITLE_LANG_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
  labelAr: string;
}> = [
  { value: "eng", label: "English", labelAr: "الإنجليزية" },
  { value: "ara", label: "Arabic", labelAr: "العربية" },
  { value: "ara,eng", label: "Arabic, fallback English", labelAr: "العربية، ثم الإنجليزية" },
  { value: "eng,ara", label: "English, fallback Arabic", labelAr: "الإنجليزية، ثم العربية" },
  { value: "fre", label: "French", labelAr: "الفرنسية" },
  { value: "spa", label: "Spanish", labelAr: "الإسبانية" },
  { value: "ger", label: "German", labelAr: "الألمانية" },
  { value: "tur", label: "Turkish", labelAr: "التركية" },
  { value: "pob", label: "Portuguese (Brazil)", labelAr: "البرتغالية (البرازيل)" },
  { value: "por", label: "Portuguese", labelAr: "البرتغالية" },
  { value: "ita", label: "Italian", labelAr: "الإيطالية" },
  { value: "rus", label: "Russian", labelAr: "الروسية" },
  { value: "jpn", label: "Japanese", labelAr: "اليابانية" },
  { value: "kor", label: "Korean", labelAr: "الكورية" },
  { value: "per", label: "Persian", labelAr: "الفارسية" },
];

export const SUBTITLE_SEARCH_LANGUAGES: ReadonlyArray<{
  value: string;
  label: string;
  labelAr: string;
}> = [
  { value: "all", label: "All Languages", labelAr: "كل اللغات" },
  ...PREFERRED_SUBTITLE_LANG_OPTIONS,
];

const LANG_EQUIV: Record<string, string[]> = {
  eng: ["en", "eng", "english"],
  ara: ["ar", "ara", "arb", "arabic"],
  fre: ["fr", "fre", "fra", "french"],
  spa: ["es", "spa", "spanish"],
  ger: ["de", "ger", "deu", "german"],
  tur: ["tr", "tur", "turkish"],
  por: ["pt", "por", "portuguese"],
  pob: ["pt", "pob", "pt-br", "portuguese"],
  ita: ["it", "ita", "italian"],
  rus: ["ru", "rus", "russian"],
  jpn: ["ja", "jpn", "japanese"],
  kor: ["ko", "kor", "korean"],
  chi: ["zh", "chi", "zho", "zhs", "zht", "chinese"],
  per: ["fa", "per", "fas", "persian", "farsi"],
};

export function hasMatchingSubtitleTrack(
  tracks: readonly MpvTrack[],
  preferredLangsCsv: string,
  detectedLangs?: Record<number, string>,
): boolean {
  const subs = tracks.filter((t) => t.type === "sub");
  if (subs.length === 0) return false;
  const targets = preferredLangsCsv
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0 && s !== "all");
  if (targets.length === 0) return subs.length > 0;

  return subs.some((t) => {
    const tagged = (t.lang ?? "").trim().toLowerCase();
    const detected = (detectedLangs?.[t.id] ?? "").trim().toLowerCase();
    const raw = tagged && tagged !== "und" && tagged !== "unknown" ? tagged : detected;
    const title = (t.title ?? "").trim().toLowerCase();
    return targets.some((target) => {
      const aliases = LANG_EQUIV[target] ?? [target];
      return aliases.includes(raw) || aliases.some((a) => a.length >= 3 && title.includes(a));
    });
  });
}

export function deriveCleanSearchQuery(filenameOrPath: string | null | undefined): string {
  if (!filenameOrPath) return "";
  const base = filenameOrPath.split(/[/\\]/).pop() ?? filenameOrPath;
  const stem = base.replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|m4v|ts|mpg|mpeg)$/i, "");
  const stripped = stem
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\((?!\d{4}\))[^)]*\)/g, " ")
    .replace(/[._|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const epMatch = /\b(S\d{1,2}E\d{1,3}|\d{1,2}x\d{1,3})\b/i.exec(stripped);
  if (epMatch && epMatch.index > 0) {
    return `${stripped.slice(0, epMatch.index).trim()} ${epMatch[1].toUpperCase()}`.trim();
  }
  const noiseMatch = /\b(2160p|1080p|720p|480p|4k|uhd|bluray|bdrip|brrip|web-dl|webdl|webrip|hdrip|dvdrip|hdtv|x264|x265|h264|h265|hevc|10bit|hdr|yify|yts|rarbg)\b/i.exec(
    stripped,
  );
  if (noiseMatch && noiseMatch.index > 1) {
    return stripped.slice(0, noiseMatch.index).trim();
  }
  return stripped.replace(/[()]/g, "").trim();
}

export type AutoFetchStatus = "idle" | "searching" | "loaded" | "none" | "error";

export interface SharedRoomSubtitle {
  id: string;
  sender: string;
  fileName: string;
  ext: string;
  lang: string | null;
  content: string;
  sizeBytes: number;
  receivedAt: number;
  applied: boolean;
}

const MAX_SHARED_SUBTITLES = 10;

function roundToCentisecond(value: number): number {
  return Math.round(value * 100) / 100;
}

interface SubtitleState {
  loadedFilePath: string | null;
  originalFilePath: string | null;
  font: string;
  bold: boolean;
  fontSize: number;
  color: string;
  borderSize: number;
  pos: number;
  visible: boolean;
  overrideAssStyle: boolean;
  encodingHint: SubtitleEncodingHint;
  delaySecs: number;
  secondarySubId: number | null;
  secondaryDelaySecs: number;
  sessionGen: number;
  autoSyncBusy: boolean;
  autoSyncStage: AutoSyncStage;
  autoSyncOutcome: AutoSyncResult | null;
  autoSyncError: string | null;
  preSyncTarget: PreSyncTarget | null;
  autoFetchStatus: AutoFetchStatus;
  autoFetchMessage: string | null;
  sharedSubtitles: SharedRoomSubtitle[];
  setFont: (font: string) => void;
  setBold: (bold: boolean) => void;
  setFontSize: (fontSize: number) => void;
  setColor: (color: string) => void;
  setBorderSize: (borderSize: number) => void;
  setPos: (pos: number) => void;
  setVisible: (visible: boolean) => void;
  setOverrideAssStyle: (overrideAssStyle: boolean) => void;
  setEncodingHint: (hint: SubtitleEncodingHint) => void;
  setDelaySecs: (delaySecs: number) => void;
  setSecondarySubId: (sid: number | null) => void;
  nudgeDelay: (deltaSecs: number) => number;
  setLoadedTrack: (loadedFilePath: string, originalFilePath?: string) => void;
  clearLoadedTrack: () => void;
  clearSecondaryTrack: () => void;
  setAutoSyncBusy: (busy: boolean) => void;
  setAutoSyncStage: (stage: AutoSyncStage) => void;
  setPreSyncTarget: (target: PreSyncTarget | null) => void;
  setAutoSyncResult: (result: AutoSyncResult | null) => void;
  setAutoSyncError: (err: string | null) => void;
  setAutoFetchState: (status: AutoFetchStatus, message?: string | null) => void;
  addSharedSubtitle: (item: Omit<SharedRoomSubtitle, "receivedAt" | "applied">) => boolean;
  markSharedSubtitleApplied: (id: string) => void;
  clearSharedSubtitles: () => void;
  resetDefaults: () => void;
}

export function buildSubStyleParams(
  s: Pick<
    SubtitleState,
    "font" | "bold" | "fontSize" | "color" | "borderSize" | "pos" | "visible" | "overrideAssStyle"
  >,
  overrides?: Partial<Pick<SubStyleParams, "visible" | "overrideAss" | "bold">>,
): SubStyleParams {
  return {
    font: s.font,
    bold: overrides?.bold ?? s.bold,
    fontSize: s.fontSize,
    color: s.color,
    borderSize: s.borderSize,
    pos: s.pos,
    visible: overrides?.visible ?? s.visible,
    overrideAss: overrides?.overrideAss ?? s.overrideAssStyle,
  };
}

export const useSubtitleStore = create<SubtitleState>((set, get) => {
  const initialStyle = readSubtitleStyleStorage();
  const persistStyle = (nextState: SubtitleState) => {
    writeSubtitleStyleStorage({
      font: nextState.font,
      fontSize: nextState.fontSize,
      color: nextState.color,
      borderSize: nextState.borderSize,
      pos: nextState.pos,
      overrideAssStyle: nextState.overrideAssStyle,
      encodingHint: nextState.encodingHint,
    });
  };

  return {
  loadedFilePath: null,
  originalFilePath: null,
  font: initialStyle.font,
  bold: readBoldStorage(),
  fontSize: initialStyle.fontSize,
  color: initialStyle.color,
  borderSize: initialStyle.borderSize,
  pos: initialStyle.pos,
  visible: true,
  overrideAssStyle: initialStyle.overrideAssStyle,
  encodingHint: initialStyle.encodingHint,
  delaySecs: 0,
  secondarySubId: null,
  secondaryDelaySecs: 0,
  sessionGen: 0,
  autoSyncBusy: false,
  autoSyncStage: null,
  autoSyncOutcome: null,
  autoSyncError: null,
  preSyncTarget: null,
  autoFetchStatus: "idle",
  autoFetchMessage: null,
  sharedSubtitles: [],

  setFont: (font) =>
    set((s) => {
      const next = { ...s, font: font.trim() || DEFAULT_SUBTITLE_STYLE_PREFS.font };
      persistStyle(next);
      return { font: next.font };
    }),
  setBold: (bold) => {
    writeBoldStorage(bold);
    set({ bold });
  },
  setFontSize: (fontSize) =>
    set((s) => {
      const clean = Math.max(16, Math.min(96, Math.round(fontSize)));
      persistStyle({ ...s, fontSize: clean });
      return { fontSize: clean };
    }),
  setColor: (color) =>
    set((s) => {
      persistStyle({ ...s, color });
      return { color };
    }),
  setBorderSize: (borderSize) =>
    set((s) => {
      const clean = Math.max(0, Math.min(8, Math.round(borderSize * 2) / 2));
      persistStyle({ ...s, borderSize: clean });
      return { borderSize: clean };
    }),
  setPos: (pos) =>
    set((s) => {
      const clean = Math.max(5, Math.min(100, Math.round(pos)));
      persistStyle({ ...s, pos: clean });
      return { pos: clean };
    }),
  setVisible: (visible) => set({ visible }),
  setOverrideAssStyle: (overrideAssStyle) =>
    set((s) => {
      persistStyle({ ...s, overrideAssStyle });
      return { overrideAssStyle };
    }),
  setEncodingHint: (encodingHint) =>
    set((s) => {
      persistStyle({ ...s, encodingHint });
      return { encodingHint };
    }),

  setDelaySecs: (delaySecs) =>
    set({
      delaySecs: Math.max(-600, Math.min(600, roundToCentisecond(delaySecs))),
    }),

  setSecondarySubId: (secondarySubId) => set({ secondarySubId }),

  nudgeDelay: (deltaSecs) => {
    const next = Math.max(-600, Math.min(600, roundToCentisecond(get().delaySecs + deltaSecs)));
    set({ delaySecs: next });
    return next;
  },

  setLoadedTrack: (loadedFilePath, originalFilePath) =>
    set((s) => ({
      loadedFilePath,
      originalFilePath: originalFilePath ?? s.originalFilePath ?? loadedFilePath,
      visible: true,
      autoSyncOutcome: null,
      autoSyncError: null,
      preSyncTarget: null,
    })),

  clearLoadedTrack: () =>
    set((s) => ({
      loadedFilePath: null,
      originalFilePath: null,
      delaySecs: 0,
      sessionGen: s.sessionGen + 1,
      autoSyncBusy: false,
      autoSyncStage: null,
      autoSyncOutcome: null,
      autoSyncError: null,
      preSyncTarget: null,
      autoFetchStatus: "idle",
      autoFetchMessage: null,
    })),

  clearSecondaryTrack: () =>
    set({
      secondarySubId: null,
      secondaryDelaySecs: 0,
    }),

  setAutoSyncBusy: (autoSyncBusy) =>
    set((s) => ({
      autoSyncBusy,
      autoSyncStage: autoSyncBusy ? s.autoSyncStage : null,
    })),
  setAutoSyncStage: (autoSyncStage) => set({ autoSyncStage }),
  setPreSyncTarget: (preSyncTarget) => set({ preSyncTarget }),
  setAutoSyncResult: (autoSyncOutcome) =>
    set({
      autoSyncOutcome,
      autoSyncBusy: false,
      autoSyncStage: null,
      autoSyncError: null,
    }),
  setAutoSyncError: (autoSyncError) =>
    set({ autoSyncError, autoSyncBusy: false, autoSyncStage: null }),
  setAutoFetchState: (autoFetchStatus, autoFetchMessage = null) =>
    set({ autoFetchStatus, autoFetchMessage }),
  addSharedSubtitle: (item) => {
    const existing = get().sharedSubtitles;
    if (existing.some((x) => x.id === item.id)) {
      return false;
    }
    const entry: SharedRoomSubtitle = {
      ...item,
      lang: item.lang ?? null,
      receivedAt: Date.now(),
      applied: false,
    };
    set({
      sharedSubtitles: [entry, ...existing].slice(0, MAX_SHARED_SUBTITLES),
    });
    return true;
  },
  markSharedSubtitleApplied: (id) =>
    set((s) => ({
      sharedSubtitles: s.sharedSubtitles.map((item) =>
        item.id === id ? { ...item, applied: true } : item,
      ),
    })),
  clearSharedSubtitles: () => set({ sharedSubtitles: [] }),

  resetDefaults: () => {
    writeBoldStorage(false);
    writeSubtitleStyleStorage({ ...DEFAULT_SUBTITLE_STYLE_PREFS });
    set({
      ...DEFAULT_SUBTITLE_STYLE_PREFS,
      bold: false,
      visible: true,
      delaySecs: 0,
    });
  },
  };
});
