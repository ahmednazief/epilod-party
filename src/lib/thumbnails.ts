import type { CSSProperties } from "react";
import { isDesktop, safeInvoke } from "./bridge";

export interface ThumbnailSprite {
  dataUrl: string;
  cols: number;
  rows: number;
  frameW: number;
  frameH: number;
  intervalSecs: number;
  frameCount: number;
}

let cachedSpriteKey = "";
let cachedSprite: ThumbnailSprite | null = null;
let pinnedSpriteImage: HTMLImageElement | null = null;
let inFlightKey = "";
let inFlightPromise: Promise<ThumbnailSprite | null> | null = null;

function buildSpriteSessionKey(path: string, durationSecs: number): string {
  return `${path.trim().toLowerCase()}::${Math.max(15, Math.round(durationSecs / 5) * 5)}`;
}

async function decodeAndPinSpriteImage(dataUrl: string): Promise<void> {
  if (typeof Image === "undefined" || !dataUrl) return;
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = dataUrl;
    if (typeof img.decode === "function") {
      await img.decode();
    }
    pinnedSpriteImage = img;
  } catch {
    // Ignore decode errors on non-standard environments.
  }
}

export function getCachedSeekbarThumbnails(
  path: string | null | undefined,
  durationSecs: number,
): ThumbnailSprite | null {
  if (!path || !Number.isFinite(durationSecs) || durationSecs < 15) return null;
  const key = buildSpriteSessionKey(path, durationSecs);
  return cachedSpriteKey === key ? cachedSprite : null;
}

export async function generateSeekbarThumbnails(
  path: string,
  durationSecs: number,
): Promise<ThumbnailSprite | null> {
  if (!isDesktop() || !path || !Number.isFinite(durationSecs) || durationSecs < 15) {
    return null;
  }
  const key = buildSpriteSessionKey(path, durationSecs);
  if (cachedSpriteKey === key && cachedSprite) {
    return cachedSprite;
  }
  if (inFlightKey === key && inFlightPromise) {
    return inFlightPromise;
  }

  inFlightKey = key;
  const promise = (async () => {
    try {
      const sprite = await safeInvoke<ThumbnailSprite | null>("generate_seekbar_thumbnails", {
        path,
        durationSecs,
      });
      if (sprite && sprite.dataUrl) {
        await decodeAndPinSpriteImage(sprite.dataUrl);
        cachedSpriteKey = key;
        cachedSprite = sprite;
      }
      return sprite;
    } finally {
      if (inFlightKey === key) {
        inFlightKey = "";
        inFlightPromise = null;
      }
    }
  })();
  inFlightPromise = promise;
  return promise;
}

export async function cancelSeekbarThumbnails(): Promise<void> {
  inFlightKey = "";
  inFlightPromise = null;
  if (!isDesktop()) return;
  await safeInvoke<void>("cancel_seekbar_thumbnails").catch(() => undefined);
}

export function releaseSeekbarThumbnailMemory(): void {
  cachedSpriteKey = "";
  cachedSprite = null;
  if (pinnedSpriteImage) {
    pinnedSpriteImage.src = "";
    pinnedSpriteImage = null;
  }
}

export async function clearThumbnailCache(): Promise<number> {
  releaseSeekbarThumbnailMemory();
  lastResumeThumbCaptureAt.clear();
  if (!isDesktop()) return 0;
  return safeInvoke<number>("clear_thumbnail_cache");
}

const lastResumeThumbCaptureAt = new Map<string, number>();

export async function captureResumeThumbnail(
  path: string | null | undefined,
  positionSecs: number,
  key: string | null | undefined,
  force = false,
): Promise<string | null> {
  if (!isDesktop() || !path || !key || !Number.isFinite(positionSecs) || positionSecs < 30) {
    return null;
  }
  const now = Date.now();
  const prev = lastResumeThumbCaptureAt.get(key) ?? 0;
  if (!force && now - prev < 60_000) {
    return null;
  }
  try {
    const result = await safeInvoke<string | null>("capture_resume_thumbnail", {
      path,
      positionSecs,
      key,
    });
    if (result) {
      lastResumeThumbCaptureAt.set(key, now);
    } else {
      lastResumeThumbCaptureAt.delete(key);
    }
    return result;
  } catch {
    lastResumeThumbCaptureAt.delete(key);
    return null;
  }
}

export async function deleteResumeThumbnail(key: string | null | undefined): Promise<void> {
  if (!isDesktop() || !key) return;
  lastResumeThumbCaptureAt.delete(key);
  await safeInvoke<void>("delete_resume_thumbnail", { key }).catch(() => undefined);
}

export function getThumbnailFrameStyle(
  sprite: ThumbnailSprite,
  timeSecs: number,
): CSSProperties {
  const rawIndex = Math.floor(Math.max(0, timeSecs) / Math.max(1, sprite.intervalSecs));
  const index = Math.max(0, Math.min(sprite.frameCount - 1, rawIndex));
  const col = index % sprite.cols;
  const row = Math.floor(index / sprite.cols);
  return {
    width: sprite.frameW,
    height: sprite.frameH,
    backgroundImage: `url("${sprite.dataUrl}")`,
    backgroundRepeat: "no-repeat",
    backgroundSize: `${sprite.cols * sprite.frameW}px ${sprite.rows * sprite.frameH}px`,
    backgroundPosition: `-${col * sprite.frameW}px -${row * sprite.frameH}px`,
  };
}
