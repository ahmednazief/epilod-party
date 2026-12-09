import type { DetectedIntro, MpvChapter } from "./mpv";

/** Lead time (seconds) matching NextEpisodeOverlay's outro entry offset. */
export const RATING_LEAD_SECS = 1;

const CREDITS_TITLE_PATTERN =
  /\b(?:credits?|end\s*credits?|closing|outro|ending|epilogue|after\s*credits?|post[-\s]?credits?)\b/i;

export interface RatingWindowInput {
  detectedOutro: DetectedIntro | null;
  chapters: readonly MpvChapter[];
  durationSecs: number;
}

/**
 * Resolves the playback position (seconds) at which the RatingOverlay should open.
 * Priority:
 *  1. Detected outro start minus 3s.
 *  2. Explicit credits/outro chapter in the tail 25% of the video minus 3s.
 *  3. Unnamed final chapter only if it starts in the final 10% (20s..360s before end).
 *  4. Adaptive tail window (~1.8% of duration, clamped 18s..150s) minus 3s,
 *     adapting cleanly from 20m episodes (~24s) to 45m episodes (~49s) and 2h+ movies (~2m10s)
 *     without interrupting the climax minutes before credits begin.
 */
export function resolveRatingWindowStart({
  detectedOutro,
  chapters,
  durationSecs,
}: RatingWindowInput): number | null {
  if (!Number.isFinite(durationSecs) || durationSecs < 60) {
    return null;
  }

  if (detectedOutro && Number.isFinite(detectedOutro.startSecs) && detectedOutro.startSecs >= 0) {
    return Math.max(0, detectedOutro.startSecs - RATING_LEAD_SECS);
  }

  if (chapters.length > 0) {
    const minCreditsStart = durationSecs * 0.75;
    for (const ch of chapters) {
      if (!Number.isFinite(ch.time) || ch.time < minCreditsStart || ch.time >= durationSecs) {
        continue;
      }
      const title = (ch.title ?? "").trim();
      if (title && CREDITS_TITLE_PATTERN.test(title)) {
        return Math.max(0, ch.time - RATING_LEAD_SECS);
      }
    }
    const lastCh = chapters[chapters.length - 1];
    const maxUnnamedTail = Math.min(360, durationSecs * 0.08);
    if (
      lastCh &&
      Number.isFinite(lastCh.time) &&
      lastCh.time >= durationSecs * 0.9 &&
      durationSecs - lastCh.time >= 20 &&
      durationSecs - lastCh.time <= maxUnnamedTail
    ) {
      return Math.max(0, lastCh.time - RATING_LEAD_SECS);
    }
  }

  const fallbackWindowSecs =
    durationSecs <= 4500
      ? Math.min(40, Math.max(15, Math.round(durationSecs * 0.035)))
      : Math.min(150, Math.max(40, Math.round(durationSecs * 0.018)));
  return Math.max(5, durationSecs - fallbackWindowSecs);
}
