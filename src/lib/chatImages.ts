import { invoke } from "@tauri-apps/api/core";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { getLocale } from "./localeSafe.ts";
import { isDesktop } from "./bridge.ts";
import { isFreezeFrameBitmapValid } from "./freezeFrameLifecycle.ts";
import type { MpvBackdropFrame } from "./mpv";

export const CHAT_IMAGE_MAX_DIM = 1280;
export const CHAT_IMAGE_MAX_BYTES = 185 * 1024;
export const DM_IMAGE_MAX_DIM = 1024;
export const DM_IMAGE_MAX_BYTES = 120 * 1024;
export const CHAT_IMAGE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHED_CHAT_IMAGES = 64;

const chatImageBytesCache = new Map<string, { bytes: Uint8Array; mime: string }>();

function registerChatImageBytes(objectUrl: string, bytes: Uint8Array, mime: string): void {
  if (!objectUrl) return;
  if (chatImageBytesCache.has(objectUrl)) {
    chatImageBytesCache.delete(objectUrl);
  }
  chatImageBytesCache.set(objectUrl, { bytes, mime });
  while (chatImageBytesCache.size > MAX_CACHED_CHAT_IMAGES) {
    const oldest = chatImageBytesCache.keys().next().value;
    if (!oldest) break;
    chatImageBytesCache.delete(oldest);
  }
}

export function unregisterChatImageObjectUrl(objectUrl: string | null | undefined): void {
  if (!objectUrl) return;
  chatImageBytesCache.delete(objectUrl);
}

export function getCachedChatImageBytes(
  objectUrl: string,
): { bytes: Uint8Array; mime: string } | undefined {
  return chatImageBytesCache.get(objectUrl);
}

function decodeDataUrlBytes(dataUrl: string): { bytes: Uint8Array; mime: string } | null {
  const match = dataUrl.match(/^data:([^;,]+)?;base64,(.+)$/i);
  if (!match) return null;
  const mime = (match[1] || "image/webp").trim();
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { bytes, mime };
  } catch {
    return null;
  }
}

export interface CompressedChatImage {
  width: number;
  height: number;
  byteLen: number;
  dataB64: string;
  objectUrl: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToObjectUrl(
  dataB64: string,
  mime = "image/webp",
): { objectUrl: string; byteLen: number } {
  let binary = "";
  try {
    binary = atob(dataB64);
  } catch {
    throw new Error(
      getLocale() === "ar"
        ? "بيانات الصورة بصيغة Base64 غير صالحة."
        : "Invalid base64 image payload.",
    );
  }
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mime });
  const objectUrl = URL.createObjectURL(blob);
  registerChatImageBytes(objectUrl, bytes, mime);
  return { objectUrl, byteLen: len };
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  const kb = Math.round(bytes / 1024);
  return `${kb} KB`;
}

export async function compressImageToWebP(
  source: Blob | string | MpvBackdropFrame,
  maxDim = CHAT_IMAGE_MAX_DIM,
  maxBytes = CHAT_IMAGE_MAX_BYTES,
): Promise<CompressedChatImage> {
  let bitmap: ImageBitmap | null = null;
  let syncSnapshotCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  let shouldCloseBitmap = false;
  const canvasUnavailableMsg = () =>
    getLocale() === "ar"
      ? "واجهة الرسم ثنائي الأبعاد غير متاحة."
      : "Canvas 2D context unavailable.";
  if (typeof source === "object" && !(source instanceof Blob)) {
    if (source.bitmap) {
      if (!isFreezeFrameBitmapValid(source)) {
        throw new Error(
          getLocale() === "ar"
            ? "إطار الفيديو لم يعد متاحاً."
            : "Video frame is no longer available.",
        );
      }
      // Snapshot the bitmap synchronously before any async yield so concurrent
      // seeks/loads closing the cached bitmap cannot cause InvalidStateError.
      const snapW = Math.max(1, source.bitmap.width);
      const snapH = Math.max(1, source.bitmap.height);
      const snapScale = Math.min(1, maxDim / Math.max(snapW, snapH));
      const drawW = Math.max(1, Math.round(snapW * snapScale));
      const drawH = Math.max(1, Math.round(snapH * snapScale));
      const ctxErr = canvasUnavailableMsg();
      try {
        if (typeof OffscreenCanvas !== "undefined") {
          const c = new OffscreenCanvas(drawW, drawH);
          const ctx = c.getContext("2d");
          if (!ctx) throw new Error(ctxErr);
          ctx.drawImage(source.bitmap, 0, 0, drawW, drawH);
          syncSnapshotCanvas = c;
        } else {
          const c = document.createElement("canvas");
          c.width = drawW;
          c.height = drawH;
          const ctx = c.getContext("2d");
          if (!ctx) throw new Error(ctxErr);
          ctx.drawImage(source.bitmap, 0, 0, drawW, drawH);
          syncSnapshotCanvas = c;
        }
      } catch (err) {
        if (err instanceof Error && err.message === ctxErr) {
          throw err;
        }
        throw new Error(
          getLocale() === "ar"
            ? "تغيّر إطار الفيديو قبل اكتمال الالتقاط."
            : "Video frame was invalidated before capture completed.",
        );
      }
    } else if (source.rgba) {
      const imgData = new ImageData(
        new Uint8ClampedArray(source.rgba),
        source.width,
        source.height,
      );
      bitmap = await createImageBitmap(imgData);
      shouldCloseBitmap = true;
    } else {
      throw new Error(getLocale() === "ar" ? "إطار الفيديو فارغ." : "Empty video frame.");
    }
  } else {
    let inputBlob: Blob;
    if (typeof source === "string") {
      const res = await fetch(source);
      if (!res.ok) {
        throw new Error(
          getLocale() === "ar"
            ? `تعذّر تحميل الصورة (${res.status}).`
            : `Failed loading image (${res.status}).`,
        );
      }
      inputBlob = await res.blob();
    } else {
      inputBlob = source;
    }
    bitmap = await createImageBitmap(inputBlob);
    shouldCloseBitmap = true;
  }

  try {
    const drawSource = syncSnapshotCanvas ?? bitmap!;
    const origW = Math.max(1, drawSource.width);
    const origH = Math.max(1, drawSource.height);
    let scale = Math.min(1, maxDim / Math.max(origW, origH));

    const qualities = [0.78, 0.66, 0.54, 0.42];
    for (let attempt = 0; attempt < qualities.length; attempt += 1) {
      const targetW = Math.max(1, Math.round(origW * scale));
      const targetH = Math.max(1, Math.round(origH * scale));
      const quality = qualities[attempt];

      let outBlob: Blob | null = null;
      if (typeof OffscreenCanvas !== "undefined") {
        const canvas = new OffscreenCanvas(targetW, targetH);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error(canvasUnavailableMsg());
        ctx.drawImage(drawSource, 0, 0, targetW, targetH);
        outBlob = await canvas.convertToBlob({ type: "image/webp", quality });
      } else {
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error(canvasUnavailableMsg());
        ctx.drawImage(drawSource, 0, 0, targetW, targetH);
        outBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/webp", quality),
        );
      }

      if (!outBlob) {
        throw new Error(
          getLocale() === "ar"
            ? "تعذّر ترميز الصورة بصيغة WebP."
            : "Failed to encode WebP image.",
        );
      }
      if (outBlob.size <= maxBytes || attempt === qualities.length - 1) {
        if (outBlob.size > 148 * 1024) {
          throw new Error(
            getLocale() === "ar"
              ? "تفاصيل الصورة كبيرة جداً لتتناسب مع حد الإرسال المباشر (200 KB)."
              : "Image is too complex to fit within the 200 KB P2P limit.",
          );
        }
        const buf = await outBlob.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const objectUrl = URL.createObjectURL(outBlob);
        registerChatImageBytes(objectUrl, bytes, outBlob.type || "image/webp");
        return {
          width: targetW,
          height: targetH,
          byteLen: bytes.length,
          dataB64: bytesToBase64(bytes),
          objectUrl,
        };
      }
      // Step down dimensions slightly if still over budget
      scale *= 0.82;
    }
    throw new Error(getLocale() === "ar" ? "تعذّر ضغط الصورة." : "Unable to compress image.");
  } finally {
    if (shouldCloseBitmap && bitmap) {
      bitmap.close();
    }
  }
}

function resolveImageExtension(mime?: string): "png" | "jpg" | "webp" | "gif" {
  const normalized = (mime ?? "").trim().toLowerCase();
  if (normalized.includes("png")) return "png";
  if (normalized.includes("jpeg") || normalized.includes("jpg")) return "jpg";
  if (normalized.includes("gif")) return "gif";
  return "webp";
}

/**
 * Saves an active chat image (`blob:` or data URL) to the user's device via the
 * native Save dialog on desktop or browser download fallback on web.
 */
export async function saveChatImageToDisk(objectUrl: string, mime?: string): Promise<boolean> {
  if (!objectUrl) return false;
  let bytes: Uint8Array;
  let detectedMime: string;

  const cached = chatImageBytesCache.get(objectUrl);
  if (cached) {
    bytes = cached.bytes;
    detectedMime = cached.mime;
  } else if (objectUrl.startsWith("data:")) {
    const decoded = decodeDataUrlBytes(objectUrl);
    if (!decoded) {
      throw new Error(
        getLocale() === "ar" ? "تعذّرت قراءة بيانات الصورة." : "Could not decode image data.",
      );
    }
    bytes = decoded.bytes;
    detectedMime = decoded.mime;
  } else {
    const response = await fetch(objectUrl);
    if (!response.ok) {
      throw new Error(
        getLocale() === "ar"
          ? `تعذّرت قراءة الصورة (${response.status}).`
          : `Could not read image (${response.status}).`,
      );
    }
    const blob = await response.blob();
    bytes = new Uint8Array(await blob.arrayBuffer());
    detectedMime = blob.type || "image/webp";
  }

  const ext = resolveImageExtension(mime || detectedMime);
  const dateTag = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const defaultName = `epilod-photo-${dateTag}.${ext}`;

  if (isDesktop()) {
    const filterExts = Array.from(new Set([ext, "webp", "png", "jpg", "jpeg", "gif"]));
    const isAr = getLocale() === "ar";
    const chosenPath = await saveDialog({
      title: isAr ? "حفظ الصورة" : "Save Image",
      defaultPath: defaultName,
      filters: [{ name: isAr ? "صورة" : "Image", extensions: filterExts }],
    });
    if (!chosenPath) return false;
    await invoke("save_chat_image_file", {
      path: chosenPath,
      bytes: Array.from(bytes),
    });
    return true;
  }

  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = defaultName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  return true;
}

export interface DmLinkPreview {
  url: string;
  siteName: string;
  title: string;
  description: string;
  imageUrl: string;
}

const DM_PREVIEW_ALLOWLIST = new Set([
  "imdb.com",
  "www.imdb.com",
  "themoviedb.org",
  "www.themoviedb.org",
  "letterboxd.com",
  "www.letterboxd.com",
  "youtube.com",
  "www.youtube.com",
  "youtu.be",
  "myanimelist.net",
  "www.myanimelist.net",
]);

const dmLinkPreviewCache = new Map<string, DmLinkPreview | null>();
const dmMediaMemoryFallback = new Map<string, { mime: string; dataB64: string; createdAtMs: number }>();

export function extractPreviewableUrl(text: string): string | null {
  const matches = text.match(/https:\/\/[^\s<>()]+/gi);
  if (!matches) return null;
  for (const raw of matches) {
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" && DM_PREVIEW_ALLOWLIST.has(u.hostname.toLowerCase())) {
        return u.toString();
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return null;
}

export async function fetchSafeLinkPreview(url: string): Promise<DmLinkPreview | null> {
  if (dmLinkPreviewCache.has(url)) {
    return dmLinkPreviewCache.get(url) ?? null;
  }
  if (!isDesktop()) return null;
  try {
    const res = await invoke<DmLinkPreview>("dm_fetch_link_preview", { url });
    dmLinkPreviewCache.set(url, res);
    if (dmLinkPreviewCache.size > 60) {
      const first = dmLinkPreviewCache.keys().next().value;
      if (first) dmLinkPreviewCache.delete(first);
    }
    return res;
  } catch {
    dmLinkPreviewCache.set(url, null);
    return null;
  }
}

export async function dmMediaCachePut(
  mediaId: string,
  mime: string,
  dataB64: string,
  createdAtMs: number,
): Promise<void> {
  dmMediaMemoryFallback.set(mediaId, { mime, dataB64, createdAtMs });
  if (dmMediaMemoryFallback.size > 30) {
    const first = dmMediaMemoryFallback.keys().next().value;
    if (first) dmMediaMemoryFallback.delete(first);
  }
  if (!isDesktop()) return;
  await invoke("dm_media_cache_put", {
    mediaId,
    mime,
    dataB64,
    createdAtMs,
  }).catch(() => undefined);
}

export async function dmMediaCacheGet(
  mediaId: string,
): Promise<{ found: boolean; expired: boolean; mime: string; dataUrl: string }> {
  const mem = dmMediaMemoryFallback.get(mediaId);
  if (mem) {
    if (Date.now() - mem.createdAtMs > 24 * 60 * 60 * 1000) {
      dmMediaMemoryFallback.delete(mediaId);
      return { found: false, expired: true, mime: "", dataUrl: "" };
    }
    return {
      found: true,
      expired: false,
      mime: mem.mime,
      dataUrl: `data:${mem.mime};base64,${mem.dataB64}`,
    };
  }
  if (!isDesktop()) {
    return { found: false, expired: true, mime: "", dataUrl: "" };
  }
  try {
    const res = await invoke<{
      found: boolean;
      expired: boolean;
      mime: string;
      dataB64: string;
    }>("dm_media_cache_get", { mediaId });
    if (res.found && res.dataB64) {
      return {
        found: true,
        expired: false,
        mime: res.mime,
        dataUrl: `data:${res.mime};base64,${res.dataB64}`,
      };
    }
    return { found: false, expired: res.expired, mime: "", dataUrl: "" };
  } catch {
    return { found: false, expired: true, mime: "", dataUrl: "" };
  }
}
