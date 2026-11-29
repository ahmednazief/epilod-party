import type { DetectedIntro, MpvChapter } from "./mpv";

/** Fixed lead time (seconds) before the outro or credits start to prompt the rating bar. */
export const RATING_LEAD_SECS = 3;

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
 *  3. Proportional tail window (6% of duration, clamped 35s..480s) minus 3s,
 *     so feature-length movies without chapters prompt when credits typically start
 *     rather than waiting until the final 35 seconds.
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
    if (
      lastCh &&
      Number.isFinite(lastCh.time) &&
      lastCh.time >= durationSecs * 0.82 &&
      durationSecs - lastCh.time >= 45 &&
      durationSecs - lastCh.time <= durationSecs * 0.14
    ) {
      return Math.max(0, lastCh.time - RATING_LEAD_SECS);
    }
  }

  const proportionalTail = Math.min(480, Math.max(35, Math.round(durationSecs * 0.06)));
  return Math.max(0, durationSecs - proportionalTail - RATING_LEAD_SECS);
}
