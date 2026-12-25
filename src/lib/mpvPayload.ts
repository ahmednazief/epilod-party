export interface MpvPausedForCachePayload {
  buffering: boolean;
  loadGen?: number;
  frontendGen?: number;
}

export function parseMpvPausedForCachePayload(payload: unknown): MpvPausedForCachePayload {
  if (typeof payload === "boolean") {
    return { buffering: payload };
  }
  if (payload && typeof payload === "object") {
    const obj = payload as { buffering?: unknown; loadGen?: unknown; frontendGen?: unknown };
    return {
      buffering: Boolean(obj.buffering),
      loadGen: typeof obj.loadGen === "number" ? obj.loadGen : undefined,
      frontendGen: typeof obj.frontendGen === "number" ? obj.frontendGen : undefined,
    };
  }
  return { buffering: false };
}
