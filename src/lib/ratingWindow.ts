import type { DetectedIntro, MpvChapter } from "./mpv";

/** Lead time (seconds) matching NextEpisodeOverlay's outro entry offset. */
export const RATING_LEAD_SECS = 1;

const CREDITS_TITLE_PATTERN =
  /\b(?:credits?|end\s*credits?|end\s*titles?|closing|outro|ending|epilogue|after\s*credits?|post[-\s]?credits?|the\s+end|end|fin|finale|cast|staff)\b|النهاية|تتر/i;

export interface RatingWindowInput {
  detectedOutro: DetectedIntro | null;
  chapters: readonly MpvChapter[];
  durationSecs: number;
}

/**
 * Resolves the playback position (seconds) at which the RatingOverlay should open.
 * Priority:
 *  1. Detected outro start minus lead time.
 *  2. Explicit credits/outro chapter in the tail 25% of the video minus lead time.
 *  3. Unnamed final chapter (movies >75m: tail 15%, 25s..720s; episodes: tail 10%, 20s..360s).
 *  4. Adaptive tail window (episodes: 15s..45s; movies >75m: 2m..5m30s).
 */
export function resolveRatingWindowStart({
  detectedOutro,
  chapters,
  durationSecs,
}: RatingWindowInput): number | null {
  if (!Number.isFinite(durationSecs) || durationSecs < 60) {
    return null;
  }

  const isMovie = durationSecs > 4500;
  const isLongEpisode = !isMovie && durationSecs > 2900;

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
    const minRatio = isMovie ? 0.85 : isLongEpisode ? 0.87 : 0.9;
    const minTailSecs = isMovie ? 25 : 20;
    const maxUnnamedTail = isMovie
      ? Math.min(720, durationSecs * 0.14)
      : isLongEpisode
        ? Math.min(420, durationSecs * 0.12)
        : Math.min(360, durationSecs * 0.08);
    if (
      lastCh &&
      Number.isFinite(lastCh.time) &&
      lastCh.time >= durationSecs * minRatio &&
      durationSecs - lastCh.time >= minTailSecs &&
      durationSecs - lastCh.time <= maxUnnamedTail
    ) {
      return Math.max(0, lastCh.time - RATING_LEAD_SECS);
    }
  }

  const fallbackWindowSecs = isMovie
    ? Math.min(330, Math.max(120, Math.round(durationSecs * 0.045)))
    : isLongEpisode
      ? Math.min(180, Math.max(90, Math.round(durationSecs * 0.04)))
      : Math.min(45, Math.max(15, Math.round(durationSecs * 0.035)));
  return Math.max(5, durationSecs - fallbackWindowSecs);
}
