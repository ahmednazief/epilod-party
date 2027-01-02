import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { createSerialQueue } from "./asyncGuard";
import { isAutoSyncStage, type AutoSyncStage } from "./autoSyncSummary";
import { isDesktop, safeInvoke } from "./bridge";
import { confirmClientSeekSeq, nextClientSeekSeq } from "./seekCoalesce";
import {
  getCachedCleanFreezeFrame,
  setCachedCleanFreezeFrame,
} from "./freezeFrameLifecycle";
import { parseMpvPausedForCachePayload } from "./mpvPayload";

export { parseMpvPausedForCachePayload, type MpvPausedForCachePayload } from "./mpvPayload";

export const enqueueMpvLifecycle = createSerialQueue();

export interface MpvSurfaceState {
  running: boolean;
  hasMedia: boolean;
  uiVisible: boolean;
  surfaceVisible: boolean;
}

type RuntimeLostListener = (message: string) => void;
const runtimeLostListeners = new Set<RuntimeLostListener>();

export function subscribeMpvRuntimeLost(listener: RuntimeLostListener): () => void {
  runtimeLostListeners.add(listener);
  return () => {
    runtimeLostListeners.delete(listener);
  };
}

export function isMpvNotRunningError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  return msg.includes("video player is not running") || msg.includes("command queue is unavailable");
}

export function safeMpvCall(promise: Promise<unknown>, _context?: string): Promise<void> {
  return promise.then(
    () => undefined,
    (err) => {
      if (isMpvNotRunningError(err)) {
        const msg =
          err instanceof Error ? err.message : String(err ?? "Video player is not running.");
        for (const listener of runtimeLostListeners) {
          listener(msg);
        }
      }
    },
  );
}

export interface PhysicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MpvTrack {
  id: number;
  type: "audio" | "sub" | "video" | string;
  title?: string | null;
  lang?: string | null;
  codec?: string | null;
  external?: boolean;
  "external-filename"?: string | null;
  default?: boolean;
  forced?: boolean;
  "ff-index"?: number;
  "demux-index"?: number;
  "demux-w"?: number;
  "demux-h"?: number;
  selected?: boolean;
}

export type RawMpvTrack = Omit<MpvTrack, "type"> & {
  type?: MpvTrack["type"];
  kind?: MpvTrack["type"];
};

export function normalizeMpvTrack(raw: RawMpvTrack): MpvTrack {
  const normalizedType =
    typeof raw.type === "string" && raw.type
      ? raw.type
      : typeof raw.kind === "string"
        ? raw.kind
        : "";
  return {
    id: raw.id,
    type: normalizedType,
    title: raw.title ?? null,
    lang: raw.lang ?? null,
    codec: raw.codec ?? null,
    external: Boolean(raw.external),
    ...(raw["external-filename"] !== undefined
      ? { "external-filename": raw["external-filename"] }
      : {}),
    default: Boolean(raw.default),
    forced: Boolean(raw.forced),
    ...(raw["ff-index"] !== undefined ? { "ff-index": raw["ff-index"] } : {}),
    ...(raw["demux-index"] !== undefined ? { "demux-index": raw["demux-index"] } : {}),
    ...(raw["demux-w"] !== undefined ? { "demux-w": raw["demux-w"] } : {}),
    ...(raw["demux-h"] !== undefined ? { "demux-h": raw["demux-h"] } : {}),
    selected: Boolean(raw.selected),
  };
}

export function normalizeMpvTracks(rawTracks: readonly RawMpvTrack[]): MpvTrack[] {
  return Array.isArray(rawTracks) ? rawTracks.map(normalizeMpvTrack) : [];
}

export type AspectMode = "auto" | "16:9" | "4:3" | "21:9" | "fill";
export type SubtitleEncodingHint = "auto" | "utf8" | "windows1256" | "windows1252" | "windows1251";

export interface AutoSyncSegment {
  startSecs: number;
  offsetSecs: number;
  scale: number;
}

export interface AutoSyncResult {
  offsetSecs: number;
  scale: number;
  confidenceZ: number;
  correlation: number;
  driftApplied: boolean;
  segmentsApplied?: number;
  segments?: AutoSyncSegment[];
  bitmapInPlace?: boolean;
  syncedSubtitlePath: string;
  sourceSubtitlePath: string;
  audioDurationSecs: number;
  elapsedMs: number;
}

export async function mpvStart(rect: PhysicalRect): Promise<void> {
  await safeInvoke("mpv_start", { ...rect });
}

export async function mpvResize(rect: PhysicalRect, force = false): Promise<void> {
  await safeInvoke("mpv_resize", { ...rect, force });
}

export async function mpvSetVisible(visible: boolean): Promise<void> {
  await safeInvoke("mpv_set_visible", { visible });
}

export async function mpvGetSurfaceState(): Promise<MpvSurfaceState> {
  if (!isDesktop()) {
    return {
      running: true,
      hasMedia: true,
      uiVisible: true,
      surfaceVisible: true,
    };
  }
  return safeInvoke<MpvSurfaceState>("mpv_get_surface_state");
}

export interface MpvBackdropFrame {
  width: number;
  height: number;
  rgba?: Uint8ClampedArray;
  bitmap?: ImageBitmap;
}

let lastCapturedBackdropFrame: MpvBackdropFrame | null = null;

export function getLastCapturedBackdropFrame(): MpvBackdropFrame | null {
  return lastCapturedBackdropFrame;
}

function setLastCleanFreezeFrame(next: MpvBackdropFrame | null): void {
  setCachedCleanFreezeFrame(next);
}

export function getLastCleanFreezeFrame(): MpvBackdropFrame | null {
  return getCachedCleanFreezeFrame<MpvBackdropFrame>();
}

export function clearLastCleanFreezeFrame(): void {
  setLastCleanFreezeFrame(null);
}

function decodePackedRgbaResponse(raw: unknown): MpvBackdropFrame | null {
  const bytes =
    raw instanceof ArrayBuffer
      ? new Uint8Array(raw)
      : raw instanceof Uint8Array
        ? raw
        : Array.isArray(raw)
          ? Uint8Array.from(raw)
          : null;
  if (!bytes || bytes.byteLength < 8) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(0, true);
  const height = view.getUint16(2, true);
  const expected = 4 + width * height * 4;
  if (width <= 0 || height <= 0 || bytes.byteLength < expected) {
    return null;
  }
  return {
    width,
    height,
    rgba: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset + 4, width * height * 4),
  };
}

export async function mpvBackdropFrame(
  maxWidth = 240,
  maxHeight = 135,
): Promise<MpvBackdropFrame | null> {
  const raw = await safeInvoke<ArrayBuffer | Uint8Array | number[]>("mpv_backdrop_frame", {
    maxWidth,
    maxHeight,
  });
  const frame = decodePackedRgbaResponse(raw);
  if (!frame) return null;
  lastCapturedBackdropFrame = frame;
  return frame;
}

export async function mpvCaptureFreezeFrame(
  maxWidth = 1280,
  maxHeight = 720,
): Promise<MpvBackdropFrame | null> {
  const raw = await safeInvoke<ArrayBuffer | Uint8Array | number[]>("mpv_capture_freeze_frame");
  const bytes =
    raw instanceof ArrayBuffer
      ? new Uint8Array(raw)
      : raw instanceof Uint8Array
        ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        : Array.isArray(raw)
          ? Uint8Array.from(raw)
          : null;
  if (!bytes || bytes.byteLength < 16 || typeof createImageBitmap !== "function") {
    return null;
  }
  // Copy into a standalone ArrayBuffer slice for Blob/createImageBitmap safety
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: "image/jpeg" });
  const bitmap = await createImageBitmap(blob);
  if (!bitmap || bitmap.width <= 0 || bitmap.height <= 0) {
    bitmap?.close?.();
    return null;
  }
  const scale = Math.min(1, maxWidth / bitmap.width, maxHeight / bitmap.height);
  const frame: MpvBackdropFrame = {
    width: Math.max(1, Math.round(bitmap.width * scale)),
    height: Math.max(1, Math.round(bitmap.height * scale)),
    bitmap,
  };
  setLastCleanFreezeFrame(frame);
  return frame;
}

export async function captureCleanFrozenFrame(
  maxWidth = 1280,
  maxHeight = 720,
): Promise<MpvBackdropFrame | null> {
  if (!isDesktop()) return getLastCleanFreezeFrame();
  try {
    const snap = await mpvCaptureFreezeFrame(maxWidth, maxHeight);
    if (snap) return snap;
  } catch {
    // Fall back only to the latest clean freeze cache (never PrintWindow chrome snapshots).
  }
  return getLastCleanFreezeFrame();
}

export const captureFrozenBackdropFrame = captureCleanFrozenFrame;

export async function mpvLoad(path: string, frontendGen?: number): Promise<number> {
  lastCapturedBackdropFrame = null;
  setLastCleanFreezeFrame(null);
  if (!isDesktop()) return 1;
  return safeInvoke<number>("mpv_load", { path, frontendGen });
}

export async function mpvLoadStreamUrl(url: string, frontendGen?: number): Promise<number> {
  lastCapturedBackdropFrame = null;
  setLastCleanFreezeFrame(null);
  if (!isDesktop()) return 1;
  return safeInvoke<number>("mpv_load_stream_url", { url, frontendGen });
}

export function deriveStreamDisplayName(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    const seg = parsed.pathname.split("/").filter(Boolean).pop();
    if (seg) return decodeURIComponent(seg);
    return parsed.hostname || "Stream";
  } catch {
    return "Stream";
  }
}

export async function mpvSetPause(paused: boolean): Promise<void> {
  await safeInvoke("mpv_set_pause", { paused });
}

export interface MpvSeekOptions {
  preview?: boolean;
  clientSeekSeq?: number;
}

export async function mpvSeek(seconds: number, options?: MpvSeekOptions): Promise<void> {
  setLastCleanFreezeFrame(null);
  const clientSeekSeq = options?.clientSeekSeq ?? nextClientSeekSeq();
  await safeInvoke("mpv_seek", {
    seconds,
    preview: options?.preview ?? false,
    clientSeekSeq,
  });
  confirmClientSeekSeq(clientSeekSeq);
}

export async function mpvStop(): Promise<void> {
  lastCapturedBackdropFrame = null;
  setLastCleanFreezeFrame(null);
  await safeInvoke("mpv_stop");
}

export async function mpvSetVolume(volume: number): Promise<void> {
  await safeInvoke("mpv_set_volume", { volume });
}

export async function mpvSetMute(muted: boolean): Promise<void> {
  await safeInvoke("mpv_set_mute", { muted });
}

export async function mpvSetSpeed(speed: number): Promise<void> {
  await safeInvoke("mpv_set_speed", { speed });
}

export async function mpvSetLoop(looping: boolean): Promise<void> {
  await safeInvoke("mpv_set_loop", { looping });
}

export async function mpvSetAspectMode(aspect: AspectMode): Promise<void> {
  await safeInvoke("mpv_set_aspect_mode", { aspect });
}

export async function mpvSetDialogueBoost(enabled: boolean): Promise<void> {
  await safeInvoke("mpv_set_dialogue_boost", { enabled });
}

export async function mpvSetVideoMarginLeft(ratio: number): Promise<void> {
  await safeInvoke("mpv_set_video_margin_left", { ratio });
}

export async function mpvSetVideoMarginRight(ratio: number): Promise<void> {
  await safeInvoke("mpv_set_video_margin_right", { ratio });
}

export async function mpvAddSubtitle(
  path: string,
  encodingHint: SubtitleEncodingHint = "auto",
  displayTitle?: string | null,
  fixRtl?: boolean,
): Promise<void> {
  const resolvedFixRtl =
    fixRtl ??
    (typeof localStorage !== "undefined"
      ? localStorage.getItem("ep.fixArabicPunctuation") !== "false"
      : true);
  await safeInvoke("mpv_add_subtitle", {
    path,
    encodingHint,
    displayTitle: displayTitle ?? null,
    fixRtl: resolvedFixRtl,
  });
}

export async function mpvRemoveSubtitle(sid: number): Promise<void> {
  await safeInvoke("mpv_remove_subtitle", { sid });
}

export interface SubStyleParams {
  font: string;
  bold?: boolean;
  fontSize: number;
  color: string;
  borderSize: number;
  pos: number;
  visible: boolean;
  overrideAss: boolean;
}

export async function mpvSetSubStyle(params: SubStyleParams): Promise<void> {
  await safeInvoke("mpv_set_sub_style", { ...params });
}

export async function mpvSetSubDelay(delaySecs: number): Promise<void> {
  await safeInvoke("mpv_set_sub_delay", { delaySecs });
}

export async function mpvSetAudioDelay(delaySecs: number): Promise<void> {
  await safeInvoke("mpv_set_audio_delay", { delaySecs });
}

export async function mpvSetAudioTrack(aid: number | null): Promise<void> {
  await safeInvoke("mpv_set_audio_track", { aid });
}

export async function mpvSetSubTrack(sid: number | null): Promise<void> {
  await safeInvoke("mpv_set_sub_track", { sid });
}

export async function mpvSetSecondarySubTrack(
  sid: number | null,
  pos = 10,
): Promise<void> {
  await safeInvoke("mpv_set_secondary_sub_track", { sid, pos });
}

export async function mpvSetSecondarySubDelay(delaySecs: number): Promise<void> {
  await safeInvoke("mpv_set_secondary_sub_delay", { delaySecs });
}

export async function mpvShowOsdText(text: string, durationMs = 2400): Promise<void> {
  await safeInvoke("mpv_show_osd_text", { text, durationMs });
}

export interface SubtitleAutoSyncParams {
  videoPath: string;
  subtitlePath?: string | null;
  audioTrackId?: number | null;
  embeddedSubIdx?: number | null;
  embeddedSubFfIdx?: number | null;
  embeddedSubCodec?: string | null;
  encodingHint?: SubtitleEncodingHint;
  lowPower?: boolean;
}

export async function subtitleAutoSync(params: SubtitleAutoSyncParams): Promise<AutoSyncResult> {
  return safeInvoke<AutoSyncResult>("subtitle_auto_sync", {
    videoPath: params.videoPath,
    subtitlePath: params.subtitlePath ?? null,
    audioTrackId: params.audioTrackId ?? null,
    embeddedSubIdx: params.embeddedSubIdx ?? null,
    embeddedSubFfIdx: params.embeddedSubFfIdx ?? null,
    embeddedSubCodec: params.embeddedSubCodec ?? null,
    encodingHint: params.encodingHint ?? "auto",
    lowPower: params.lowPower ?? false,
  });
}

export interface SubtitleTwoAnchorParams {
  subtitlePath?: string | null;
  videoPath?: string | null;
  embeddedSubIdx?: number | null;
  embeddedSubFfIdx?: number | null;
  embeddedSubCodec?: string | null;
  srcASecs: number;
  dstASecs: number;
  srcBSecs: number;
  dstBSecs: number;
  encodingHint?: SubtitleEncodingHint;
}

export async function subtitleTwoAnchorSync(
  params: SubtitleTwoAnchorParams,
): Promise<AutoSyncResult> {
  return safeInvoke<AutoSyncResult>("subtitle_two_anchor_sync", {
    subtitlePath: params.subtitlePath ?? null,
    videoPath: params.videoPath ?? null,
    embeddedSubIdx: params.embeddedSubIdx ?? null,
    embeddedSubFfIdx: params.embeddedSubFfIdx ?? null,
    embeddedSubCodec: params.embeddedSubCodec ?? null,
    srcASecs: params.srcASecs,
    dstASecs: params.dstASecs,
    srcBSecs: params.srcBSecs,
    dstBSecs: params.dstBSecs,
    encodingHint: params.encodingHint ?? "auto",
  });
}

export async function subtitleCancelAutoSync(): Promise<void> {
  await safeInvoke("subtitle_cancel_auto_sync");
}

export async function onAutoSyncProgress(
  cb: (stage: AutoSyncStage) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ stage?: unknown }>("autosync:progress", (e) => {
    const raw = e.payload?.stage;
    if (isAutoSyncStage(raw)) {
      cb(raw);
    }
  });
}

export interface SubtitleLangProbeTrack {
  trackId: number;
  ffIndex: number | null;
  subStreamIdx: number;
  codec: string | null;
}

export interface DetectedSubtitleLang {
  trackId: number;
  lang: string;
}

export async function detectEmbeddedSubtitleLanguages(
  videoPath: string,
  tracks: readonly SubtitleLangProbeTrack[],
): Promise<DetectedSubtitleLang[]> {
  if (!isDesktop() || !videoPath || tracks.length === 0) {
    return [];
  }
  return safeInvoke<DetectedSubtitleLang[]>("detect_embedded_subtitle_languages", {
    videoPath,
    tracks,
  });
}

export interface OnlineSubtitleCandidate {
  id: string;
  provider: string;
  language: string;
  languageLabel: string;
  releaseName: string;
  fileName: string;
  downloadUrl: string | null;
  fileId: number | null;
  matchKind: string;
  fps: number | null;
  encoding: string | null;
  downloadCount: number | null;
  hearingImpaired: boolean;
  score: number;
}

export interface OnlineSubtitleSearchResult {
  resolvedTitle: string | null;
  resolvedImdbId: string | null;
  resolvedYear: number | null;
  resolvedType: string | null;
  parsedQuery: string;
  parsedSeason: number | null;
  parsedEpisode: number | null;
  movieHash: string | null;
  items: OnlineSubtitleCandidate[];
}

export interface DownloadedOnlineSubtitle {
  subtitlePath: string;
  fileName: string;
  language: string;
  languageLabel: string;
  matchKind: string;
}

export interface AutoFetchSubtitleResult {
  found: boolean;
  downloaded: DownloadedOnlineSubtitle | null;
  resolvedTitle: string | null;
  totalFound: number;
}

export interface OnlineSubtitleSearchParams {
  query?: string | null;
  videoPath?: string | null;
  languages?: string | null;
  mediaType?: "auto" | "movie" | "series";
  season?: number | null;
  episode?: number | null;
  apiKey?: string | null;
  privateTitles?: boolean;
}

export async function subtitleSearchOnline(
  params: OnlineSubtitleSearchParams,
): Promise<OnlineSubtitleSearchResult> {
  return safeInvoke<OnlineSubtitleSearchResult>("subtitle_search_online", {
    req: {
      query: params.query ?? null,
      videoPath: params.videoPath ?? null,
      languages: params.languages ?? "all",
      mediaType: params.mediaType ?? "auto",
      season: params.season ?? null,
      episode: params.episode ?? null,
      apiKey: params.apiKey ?? null,
      privateTitles: params.privateTitles ?? false,
    },
  });
}

export interface OnlineSubtitleDownloadParams {
  downloadUrl?: string | null;
  fileId?: number | null;
  fileName?: string | null;
  language?: string | null;
  matchKind?: string | null;
  videoPath?: string | null;
  apiKey?: string | null;
}

export async function subtitleDownloadOnline(
  params: OnlineSubtitleDownloadParams,
): Promise<DownloadedOnlineSubtitle> {
  return safeInvoke<DownloadedOnlineSubtitle>("subtitle_download_online", {
    req: {
      downloadUrl: params.downloadUrl ?? null,
      fileId: params.fileId ?? null,
      fileName: params.fileName ?? null,
      language: params.language ?? null,
      matchKind: params.matchKind ?? null,
      videoPath: params.videoPath ?? null,
      apiKey: params.apiKey ?? null,
    },
  });
}

export async function subtitleAutoFetchOnline(params: {
  videoPath: string;
  languages: string;
  apiKey?: string | null;
  privateTitles?: boolean;
}): Promise<AutoFetchSubtitleResult> {
  return safeInvoke<AutoFetchSubtitleResult>("subtitle_auto_fetch_online", {
    req: {
      videoPath: params.videoPath,
      languages: params.languages,
      apiKey: params.apiKey ?? null,
      privateTitles: params.privateTitles ?? false,
    },
  });
}

export async function windowSetFullscreen(fullscreen: boolean): Promise<void> {
  await safeInvoke("window_set_fullscreen", { fullscreen });
}

export async function windowIsFullscreen(): Promise<boolean> {
  if (!isDesktop()) {
    return false;
  }
  return safeInvoke<boolean>("window_is_fullscreen");
}

export async function windowDragFromMaximized(): Promise<void> {
  if (!isDesktop()) {
    return;
  }
  await safeInvoke("window_drag_from_maximized");
}

export async function setAllowNetworkShares(allow: boolean): Promise<void> {
  if (!isDesktop()) {
    return;
  }
  await safeInvoke("set_allow_network_shares", { allow });
}

function noopUnlisten(): UnlistenFn {
  return () => undefined;
}

export async function onMpvTime(
  cb: (position: number, clientSeekSeq?: number, loadGen?: number, frontendGen?: number) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{
    position: number;
    clientSeekSeq?: number;
    loadGen?: number;
    frontendGen?: number;
  }>("mpv://time", (e) =>
    cb(e.payload.position, e.payload.clientSeekSeq, e.payload.loadGen, e.payload.frontendGen),
  );
}

export async function onMpvSeekSettled(cb: () => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen("mpv://seek-settled", () => cb());
}

export async function onMpvDuration(
  cb: (duration: number, loadGen?: number, frontendGen?: number) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ duration: number; loadGen?: number; frontendGen?: number }>(
    "mpv://duration",
    (e) => cb(e.payload.duration, e.payload.loadGen, e.payload.frontendGen),
  );
}

export async function onMpvPaused(
  cb: (paused: boolean, loadGen?: number, frontendGen?: number, source?: string) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{
    paused: boolean;
    loadGen?: number;
    frontendGen?: number;
    source?: string;
  }>("mpv://paused", (e) =>
    cb(e.payload.paused, e.payload.loadGen, e.payload.frontendGen, e.payload.source),
  );
}

export async function onMpvFileLoaded(
  cb: (loadGen?: number, frontendGen?: number) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ loadGen?: number; frontendGen?: number } | null>("mpv://file-loaded", (e) =>
    cb(e.payload?.loadGen, e.payload?.frontendGen),
  );
}

export async function onMpvEnded(
  cb: (payload: {
    reason: string;
    error?: string | null;
    loadGen?: number;
    frontendGen?: number;
  }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{
    reason: string;
    error?: string | null;
    loadGen?: number;
    frontendGen?: number;
  }>("mpv://ended", (e) => cb(e.payload));
}

export async function onMpvTracks(
  cb: (tracks: MpvTrack[], loadGen?: number, frontendGen?: number) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ tracks?: RawMpvTrack[]; loadGen?: number; frontendGen?: number } | RawMpvTrack[]>(
    "mpv://tracks",
    (e) => {
      if (Array.isArray(e.payload)) {
        cb(normalizeMpvTracks(e.payload), undefined, undefined);
      } else {
        cb(
          normalizeMpvTracks(e.payload?.tracks ?? []),
          e.payload?.loadGen,
          e.payload?.frontendGen,
        );
      }
    },
  );
}

export async function onMpvError(
  cb: (message: string, loadGen?: number, frontendGen?: number) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ message: string; loadGen?: number; frontendGen?: number }>("mpv://error", (e) =>
    cb(e.payload.message, e.payload.loadGen, e.payload.frontendGen),
  );
}

export async function onMpvSurfaceState(cb: (state: MpvSurfaceState) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<MpvSurfaceState>("mpv://surface-state", (e) => cb(e.payload));
}

export async function onMpvCommandWarning(cb: (message: string) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ message: string }>("mpv://command-warning", (e) => cb(e.payload.message));
}

export async function onMpvSurfaceClick(cb: () => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen("mpv://surface-click", () => cb());
}

export async function onMpvSurfaceDblClick(cb: () => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen("mpv://surface-dblclick", () => cb());
}

export async function onWindowFullscreen(cb: (fullscreen: boolean) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ fullscreen: boolean }>("window://fullscreen", (e) => cb(e.payload.fullscreen));
}

export async function onWindowRestored(cb: () => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen("window://restored", () => cb());
}

export interface MpvChapter {
  title: string | null;
  time: number;
}

export type IntroSegmentKind = "intro" | "recap" | "outro";
export type IntroSource =
  | "chapter"
  | "audioMatch"
  | "subtitleCue"
  | "chapterStructure"
  | "manual";
export type IntroConfidence = "high" | "medium";

export interface DetectedIntro {
  startSecs: number;
  endSecs: number;
  skipTargetSecs: number;
  kind: IntroSegmentKind;
  source: IntroSource;
  confidence: IntroConfidence;
  label: string;
  similarity: number | null;
  matchedEpisodes: number;
}

export interface IntroDetectionOutcome {
  segments: DetectedIntro[];
  primaryIntro: DetectedIntro | null;
  outro?: DetectedIntro | null;
}

export interface DetectVideoIntroParams {
  videoPath: string;
  durationSecs: number;
  chapters: MpvChapter[];
  siblingPaths: string[];
  subtitlePath?: string | null;
  embeddedSubIdx?: number | null;
  embeddedSubCodec?: string | null;
  audioStreamIdx?: number | null;
  lowPower?: boolean;
}

export async function detectVideoIntro(
  params: DetectVideoIntroParams
): Promise<IntroDetectionOutcome> {
  if (!isDesktop()) {
    return { segments: [], primaryIntro: null };
  }
  return safeInvoke<IntroDetectionOutcome>("detect_video_intro", {
    videoPath: params.videoPath,
    durationSecs: params.durationSecs,
    chapters: params.chapters,
    siblingPaths: params.siblingPaths,
    subtitlePath: params.subtitlePath ?? null,
    embeddedSubIdx: params.embeddedSubIdx ?? null,
    embeddedSubCodec: params.embeddedSubCodec ?? null,
    audioStreamIdx: params.audioStreamIdx ?? null,
    lowPower: params.lowPower ?? false,
  });
}

export async function introCancelDetect(): Promise<void> {
  if (!isDesktop()) return;
  try {
    await safeInvoke<void>("intro_cancel_detect");
  } catch {
    // non-fatal cancellation failure
  }
}

export async function onMpvChapters(
  cb: (chapters: MpvChapter[], loadGen?: number, frontendGen?: number) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ chapters?: MpvChapter[]; loadGen?: number; frontendGen?: number } | MpvChapter[]>(
    "mpv://chapters",
    (e) => {
      const payload = e.payload;
      const raw = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.chapters)
          ? payload.chapters
          : [];
      const loadGen = Array.isArray(payload) ? undefined : payload?.loadGen;
      const frontendGen = Array.isArray(payload) ? undefined : payload?.frontendGen;
      cb(
        raw.filter(
          (c): c is MpvChapter =>
            typeof c === "object" &&
            c !== null &&
            typeof c.time === "number" &&
            Number.isFinite(c.time) &&
            c.time >= 0,
        ),
        loadGen,
        frontendGen,
      );
    },
  );
}

export interface StreamHostStartResult {
  sessionId: string;
  mode: "remux" | "transcode" | "audio_only";
  durationSecs: number | null;
  segDurationMs: number;
  hasHdr: boolean;
  epoch: number;
  port: number;
  url: string;
}

export interface StreamViewerJoinResult {
  sessionId: string;
  port: number;
  url: string;
  epoch?: number;
  startSecs?: number;
}

export interface StreamEventPayload {
  sessionId: string;
  hostUsername: string;
  mode: "remux" | "transcode" | "audio_only";
  mediaName: string;
  durationSecs?: number | null;
  segDurationMs?: number | null;
  sizeHash?: string | null;
  bitrateKbps?: number | null;
  hasHdr?: boolean;
  startSegIdx?: number | null;
  alignedStartSecs?: number | null;
}

export async function mpvLoadP2pStream(params: {
  sessionId: string;
  epoch: number;
  startSecs: number;
  isEpochReload: boolean;
  frontendGen: number;
}): Promise<number> {
  if (!isDesktop()) return 0;
  return safeInvoke<number>("mpv_load_p2p_stream", params);
}

export async function streamHostStart(params: {
  filePath: string;
  targetKbps?: number;
  maxHeight?: number;
  audioFfIndex?: number | null;
  replace?: boolean;
  startSecs?: number | null;
}): Promise<StreamHostStartResult> {
  return safeInvoke<StreamHostStartResult>("stream_host_start", {
    filePath: params.filePath,
    targetKbps: params.targetKbps ?? null,
    maxHeight: params.maxHeight ?? null,
    audioFfIndex: params.audioFfIndex ?? null,
    replace: params.replace ?? false,
    startSecs: params.startSecs ?? null,
  });
}

export async function streamHostStop(): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke<void>("stream_host_stop");
}

export async function streamViewerJoin(params: {
  sessionId: string;
  hostUsername: string;
  mediaName: string;
  durationSecs?: number | null;
  segDurationMs?: number | null;
  startSecs?: number | null;
  startSegIdx?: number | null;
  alignedStartSecs?: number | null;
}): Promise<StreamViewerJoinResult> {
  return safeInvoke<StreamViewerJoinResult>("stream_viewer_join", {
    sessionId: params.sessionId,
    hostUsername: params.hostUsername,
    mediaName: params.mediaName,
    durationSecs: params.durationSecs ?? null,
    segDurationMs: params.segDurationMs ?? null,
    startSecs: params.startSecs ?? null,
    startSegIdx: params.startSegIdx ?? null,
    alignedStartSecs: params.alignedStartSecs ?? null,
  });
}

export async function streamViewerLeave(): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke<void>("stream_viewer_leave");
}

export async function streamRequestFromHost(): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke<void>("stream_request_from_host");
}

export async function onStreamStarted(cb: (info: StreamEventPayload) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<StreamEventPayload>("stream://started", (e) => {
    if (e.payload && typeof e.payload.sessionId === "string") {
      cb(e.payload);
    }
  });
}

export async function onStreamStopped(
  cb: (payload: { sessionId: string; by: string }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ sessionId: string; by: string }>("stream://stopped", (e) => {
    if (e.payload && typeof e.payload.sessionId === "string") {
      cb(e.payload);
    }
  });
}

export async function onStreamRequested(
  cb: (payload: { username: string }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ username: string }>("stream://requested", (e) => {
    if (e.payload && typeof e.payload.username === "string") {
      cb(e.payload);
    }
  });
}

export async function onStreamBigSeekStart(
  cb: (payload: { targetSecs: number }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ targetSecs: number }>("stream://big-seek-start", (e) => {
    if (e.payload && typeof e.payload.targetSecs === "number") {
      cb(e.payload);
    }
  });
}

export async function onStreamBigSeekReady(
  cb: (payload: {
    targetSecs: number;
    sessionId?: string;
    epoch?: number;
    gapSkipped?: boolean;
  }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{
    targetSecs: number;
    sessionId?: string;
    epoch?: number;
    gapSkipped?: boolean;
  }>("stream://big-seek-ready", (e) => {
    if (e.payload && typeof e.payload.targetSecs === "number") {
      cb(e.payload);
    }
  });
}

export async function onMpvPausedForCache(
  cb: (paused: boolean, loadGen?: number, frontendGen?: number) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<unknown>("mpv://paused-for-cache", (e) => {
    const parsed = parseMpvPausedForCachePayload(e.payload);
    cb(parsed.buffering, parsed.loadGen, parsed.frontendGen);
  });
}

export async function captureStreamSeekFrame() {
  const snap = await captureFrozenBackdropFrame();
  if (snap) {
    setCachedCleanFreezeFrame(snap);
  }
  return snap;
}

export interface StreamSwarmStatsDto {
  role: string;
  activeMirrors: number;
  relayedPeers: number;
  directPeers: number;
  uploadMultiplier: number;
  estUploadKbps: number;
  dataMode: string;
  bufferedAheadMs: number;
  epoch: number;
  epochStartSecs: number;
  dualTierActive?: boolean;
  qualityPriority?: boolean;
}

export interface StreamUploadProbeDto {
  measuredKbps: number;
  recommendedKbps: number;
  recommendedHeight: number;
  directPeerUsed: boolean;
}

export async function streamSetDataMode(mode: "balanced" | "saver" | "full"): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke<void>("stream_set_data_mode", { mode });
}

export async function streamSetQualityPriority(enabled: boolean): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke<void>("stream_set_quality_priority", { enabled });
}

export async function streamGetSwarmStats(): Promise<StreamSwarmStatsDto | null> {
  if (!isDesktop()) return null;
  return safeInvoke<StreamSwarmStatsDto>("stream_get_swarm_stats");
}

export async function streamProbeEncoders(): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke<void>("stream_probe_encoders");
}

export async function streamProbeUpload(dataSaver = false): Promise<StreamUploadProbeDto> {
  if (!isDesktop()) {
    return {
      measuredKbps: 1000,
      recommendedKbps: dataSaver ? 380 : 750,
      recommendedHeight: dataSaver ? 480 : 720,
      directPeerUsed: false,
    };
  }
  return safeInvoke<StreamUploadProbeDto>("stream_probe_upload", { dataSaver });
}

export async function onStreamFailoverPromote(
  cb: (payload: { sessionId: string }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ sessionId: string }>("stream://failover-promote", (e) => {
    if (e.payload && typeof e.payload.sessionId === "string") {
      cb(e.payload);
    }
  });
}

export async function onStreamNatBlocked(
  cb: (payload: { sessionId: string }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ sessionId: string }>("stream://nat-blocked", (e) => {
    if (e.payload && typeof e.payload.sessionId === "string") {
      cb(e.payload);
    }
  });
}

export interface ExtractedSubtitleDto {
  path: string;
  fileName: string;
  ext: string;
  lang?: string | null;
  title?: string | null;
  sizeBytes: number;
}

export interface StreamPrewarmDto {
  filePath: string;
  mode: string;
  durationSecs?: number | null;
  hasHdr: boolean;
}

export async function mpvSetStreamShaders(
  casFsr: boolean,
  anime4k: boolean,
): Promise<string[]> {
  if (!isDesktop()) return [];
  return safeInvoke<string[]>("mpv_set_stream_shaders", { casFsr, anime4k });
}

export async function mpvSetHwdec(
  mode: "auto" | "auto-safe" | "d3d11va" | "no",
): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke<void>("mpv_set_hwdec", { mode });
}

export async function streamViewerSetAudioOnly(enabled: boolean): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke<void>("stream_viewer_set_audio_only", { enabled });
}

export async function streamViewerRequestQuality(
  targetKbps: number,
  maxHeight: number,
): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke<void>("stream_viewer_request_quality", { targetKbps, maxHeight });
}

export async function streamSetAllowViewerQuality(enabled: boolean): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke<void>("stream_set_allow_viewer_quality", { enabled });
}

export async function onStreamQualityRequest(
  cb: (payload: { requestedBy: string; targetKbps: number; maxHeight: number }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ requestedBy: string; targetKbps: number; maxHeight: number }>(
    "stream://quality-request",
    (e) => {
      if (
        e.payload &&
        typeof e.payload.requestedBy === "string" &&
        typeof e.payload.targetKbps === "number" &&
        typeof e.payload.maxHeight === "number"
      ) {
        cb(e.payload);
      }
    },
  );
}

export async function streamHostSetQuality(
  targetKbps: number,
  maxHeight: number,
): Promise<boolean> {
  if (!isDesktop()) return false;
  return safeInvoke<boolean>("stream_host_set_quality", { targetKbps, maxHeight });
}

export async function streamHostSetAudioOnlyBranch(enabled: boolean): Promise<boolean> {
  if (!isDesktop()) return false;
  return safeInvoke<boolean>("stream_host_set_audio_only_branch", { enabled });
}

export async function streamExtractEmbeddedSubtitles(
  filePath: string,
): Promise<ExtractedSubtitleDto[]> {
  if (!isDesktop()) return [];
  return safeInvoke<ExtractedSubtitleDto[]>("stream_extract_embedded_subtitles", {
    filePath,
  });
}

export async function streamPrewarmNext(
  filePath: string,
  targetKbps?: number,
): Promise<StreamPrewarmDto | null> {
  if (!isDesktop()) return null;
  return safeInvoke<StreamPrewarmDto>("stream_prewarm_next", {
    filePath,
    targetKbps: targetKbps ?? null,
  });
}

export async function onMpvDecoderFrameDrops(
  cb: (count: number) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ count: number }>("mpv://decoder-frame-drops", (e) => {
    if (e.payload && typeof e.payload.count === "number" && Number.isFinite(e.payload.count)) {
      cb(e.payload.count);
    }
  });
}

export async function onStreamEpochReload(
  cb: (payload: { sessionId: string; epoch: number; startSecs: number }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ sessionId: string; epoch: number; startSecs: number }>(
    "stream://epoch-reload",
    (e) => {
      if (
        e.payload &&
        typeof e.payload.sessionId === "string" &&
        typeof e.payload.epoch === "number"
      ) {
        cb(e.payload);
      }
    },
  );
}

export async function mpvSetStreamCinemaRestore(enabled: boolean): Promise<void> {
  if (!isDesktop()) return;
  return safeInvoke<void>("mpv_set_stream_cinema_restore", { enabled });
}

export async function onStreamBitrateAdapted(
  cb: (payload: { bitrateKbps: number; maxHeight: number; requestedBy?: string | null }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ bitrateKbps: number; maxHeight: number; requestedBy?: string | null }>(
    "stream://bitrate-adapted",
    (e) => {
      if (
        e.payload &&
        typeof e.payload.bitrateKbps === "number" &&
        typeof e.payload.maxHeight === "number"
      ) {
        cb(e.payload);
      }
    },
  );
}

export async function onStreamViewerBufferingHold(
  cb: (payload: { holding: boolean }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ holding: boolean }>("stream://viewer-buffering-hold", (e) => {
    if (e.payload && typeof e.payload.holding === "boolean") {
      cb(e.payload);
    }
  });
}
