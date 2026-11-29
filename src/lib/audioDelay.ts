import { buildMediaFileKey } from "./resume";

const STORAGE_KEY = "ep.audioDelayByFile";
const MAX_STORED_AUDIO_DELAY_ENTRIES = 100;

export const AUDIO_DELAY_MIN_SECS = -2.0;
export const AUDIO_DELAY_MAX_SECS = 2.0;
export const AUDIO_DELAY_STEP_SECS = 0.05;

export function clampAudioDelaySecs(delaySecs: number): number {
  if (!Number.isFinite(delaySecs)) return 0;
  const clamped = Math.max(AUDIO_DELAY_MIN_SECS, Math.min(AUDIO_DELAY_MAX_SECS, delaySecs));
  return Math.round(clamped * 1000) / 1000;
}

export function formatAudioDelayMs(delaySecs: number): string {
  const ms = Math.round((Number.isFinite(delaySecs) ? delaySecs : 0) * 1000);
  if (ms === 0) return "0 ms";
  return `${ms > 0 ? "+" : ""}${ms} ms`;
}

interface StoredAudioDelayMap {
  [mediaKey: string]: {
    delaySecs: number;
    updatedAt: number;
  };
}

function readStoredMap(): StoredAudioDelayMap {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as StoredAudioDelayMap;
  } catch {
    return {};
  }
}

function writeStoredMap(map: StoredAudioDelayMap): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / privacy restrictions
  }
}

export function loadSavedAudioDelayForFile(
  fileName: string | null | undefined,
  durationSecs: number,
): number {
  const key = buildMediaFileKey(fileName, durationSecs);
  if (!key) return 0;
  const map = readStoredMap();
  const entry = map[key];
  if (!entry || typeof entry.delaySecs !== "number") return 0;
  return clampAudioDelaySecs(entry.delaySecs);
}

export function saveAudioDelayForFile(
  fileName: string | null | undefined,
  durationSecs: number,
  delaySecs: number,
): void {
  const key = buildMediaFileKey(fileName, durationSecs);
  if (!key) return;
  const map = readStoredMap();
  const clean = clampAudioDelaySecs(delaySecs);
  if (Math.abs(clean) < 0.001) {
    if (key in map) {
      delete map[key];
      writeStoredMap(map);
    }
    return;
  }
  map[key] = { delaySecs: clean, updatedAt: Date.now() };
  const entries = Object.entries(map);
  if (entries.length > MAX_STORED_AUDIO_DELAY_ENTRIES) {
    entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
    const trimmed: StoredAudioDelayMap = {};
    for (const [k, v] of entries.slice(0, MAX_STORED_AUDIO_DELAY_ENTRIES)) {
      trimmed[k] = v;
    }
    writeStoredMap(trimmed);
    return;
  }
  writeStoredMap(map);
}
