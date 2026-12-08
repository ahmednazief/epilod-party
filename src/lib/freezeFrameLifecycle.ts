export interface FreezeFrameLike {
  width: number;
  height: number;
  rgba?: Uint8ClampedArray;
  bitmap?: ImageBitmap;
}

let cachedCleanFreezeFrame: FreezeFrameLike | null = null;
const closedBitmaps = new WeakSet<ImageBitmap>();
const invalidationListeners = new Set<(closedFrame: FreezeFrameLike) => void>();

export function onFreezeFrameInvalidated(
  cb: (closedFrame: FreezeFrameLike) => void,
): () => void {
  invalidationListeners.add(cb);
  return () => {
    invalidationListeners.delete(cb);
  };
}

export function isFreezeFrameBitmapValid(frame: FreezeFrameLike | null | undefined): boolean {
  if (!frame) return false;
  if (!frame.bitmap) return Boolean(frame.rgba && frame.width > 0 && frame.height > 0);
  if (closedBitmaps.has(frame.bitmap)) return false;
  try {
    return frame.bitmap.width > 0 && frame.bitmap.height > 0;
  } catch {
    return false;
  }
}

export function closeFreezeFrameBitmap(frame: FreezeFrameLike | null | undefined): void {
  const bmp = frame?.bitmap;
  if (!bmp || closedBitmaps.has(bmp)) return;
  closedBitmaps.add(bmp);
  try {
    bmp.close?.();
  } catch {
    // ignore already-closed or detached bitmap
  }
}

export function getCachedCleanFreezeFrame<T extends FreezeFrameLike>(): T | null {
  if (cachedCleanFreezeFrame && !isFreezeFrameBitmapValid(cachedCleanFreezeFrame)) {
    cachedCleanFreezeFrame = null;
  }
  return cachedCleanFreezeFrame as T | null;
}

export function setCachedCleanFreezeFrame(next: FreezeFrameLike | null): void {
  const prev = cachedCleanFreezeFrame;
  cachedCleanFreezeFrame = next;
  if (prev && prev !== next) {
    for (const listener of invalidationListeners) {
      try {
        listener(prev);
      } catch {
        // never abort cleanup on listener error
      }
    }
    closeFreezeFrameBitmap(prev);
  }
}
