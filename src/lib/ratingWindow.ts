import type { DetectedIntro, MpvChapter } from "./mpv";

/** Lead time (seconds) matching NextEpisodeOverlay's outro entry offset. */
export const RATING_LEAD_SECS = 1;

const CREDITS_TITLE_PATTERN =
  /\b(?:credits?|end\s*credits?|end\s*titles?|closing|outro|ending|epilogue|after\s*credits?|post[-\s]?credits?|the\s+end|end|fin|finale|cast|staff)\b|النهاية|تتر/i;

export type RatingWindowSource =
  | "detected-outro"
  | "peer-outro"
  | "credits-chapter"
  | "final-chapter"
  | "fallback";

export interface RatingWindowResolution {
  startSecs: number;
  source: RatingWindowSource;
  confirmed: boolean;
}

export interface RatingWindowInput {
  detectedOutro: DetectedIntro | null;
  chapters: readonly MpvChapter[];
  durationSecs: number;
  peerOutroStartSecs?: number | null;
}

/**
 * Resolves the playback position (seconds) and confidence source at which the RatingOverlay should open.
 * Priority:
 *  1. Detected outro start minus lead time (`confirmed: true`).
 *  2. Peer/host synced outro hint minus lead time (`confirmed: true`).
 *  3. Explicit credits/outro chapter in the tail 25% of the video minus lead time (`confirmed: true`).
 *  4. Unnamed final chapter (movies >75m: tail 15%, 25s..720s; episodes: tail 10%, 20s..360s) (`confirmed: true`).
 *  5. Tightened adaptive tail fallback (`confirmed: false`):
 *     - standard episodes: 15s..40s (3%)
 *     - long episodes (>48m): 40s..75s (2%)
 *     - movies (>75m): 60s..150s (2%)
 */
export function resolveRatingWindow({
  detectedOutro,
  chapters,
  durationSecs,
  peerOutroStartSecs,
}: RatingWindowInput): RatingWindowResolution | null {
  if (!Number.isFinite(durationSecs) || durationSecs < 60) {
    return null;
  }

  const isMovie = durationSecs > 4500;
  const isLongEpisode = !isMovie && durationSecs > 2900;

  if (detectedOutro && Number.isFinite(detectedOutro.startSecs) && detectedOutro.startSecs >= 0) {
    return {
      startSecs: Math.max(0, detectedOutro.startSecs - RATING_LEAD_SECS),
      source: "detected-outro",
      confirmed: true,
    };
  }

  if (
    typeof peerOutroStartSecs === "number" &&
    Number.isFinite(peerOutroStartSecs) &&
    peerOutroStartSecs >= 0 &&
    peerOutroStartSecs < durationSecs
  ) {
    return {
      startSecs: Math.max(0, peerOutroStartSecs - RATING_LEAD_SECS),
      source: "peer-outro",
      confirmed: true,
    };
  }

  if (chapters.length > 0) {
    const minCreditsStart = durationSecs * 0.75;
    for (const ch of chapters) {
      if (!Number.isFinite(ch.time) || ch.time < minCreditsStart || ch.time >= durationSecs) {
        continue;
      }
      const title = (ch.title ?? "").trim();
      if (title && CREDITS_TITLE_PATTERN.test(title)) {
        return {
          startSecs: Math.max(0, ch.time - RATING_LEAD_SECS),
          source: "credits-chapter",
          confirmed: true,
        };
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
      return {
        startSecs: Math.max(0, lastCh.time - RATING_LEAD_SECS),
        source: "final-chapter",
        confirmed: true,
      };
    }
  }

  const fallbackWindowSecs = isMovie
    ? Math.min(150, Math.max(60, Math.round(durationSecs * 0.02)))
    : isLongEpisode
      ? Math.min(75, Math.max(40, Math.round(durationSecs * 0.02)))
      : Math.min(40, Math.max(15, Math.round(durationSecs * 0.03)));
  return {
    startSecs: Math.max(5, durationSecs - fallbackWindowSecs),
    source: "fallback",
    confirmed: false,
  };
}

/**
 * Convenience wrapper returning only the start position (seconds) for the rating window.
 */
export function resolveRatingWindowStart(input: RatingWindowInput): number | null {
  return resolveRatingWindow(input)?.startSecs ?? null;
}
