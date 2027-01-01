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
  peerOutroConfirmed?: boolean;
}

/**
 * Continuous, cliff-free tail fallback window (seconds) so peers with slightly
 * different encode lengths never jump abruptly across a duration tier boundary.
 */
function computeFallbackWindowSecs(durationSecs: number): number {
  if (durationSecs <= 2000) {
    return Math.min(40, Math.max(15, Math.round(durationSecs * 0.03)));
  }
  if (durationSecs <= 2700) {
    return 40;
  }
  if (durationSecs <= 3600) {
    return Math.round(40 + ((durationSecs - 2700) / 900) * 32);
  }
  return Math.min(150, Math.max(72, Math.round(durationSecs * 0.02)));
}

/**
 * Resolves the playback position (seconds) and confidence source at which the RatingOverlay should open.
 * Priority:
 *  1. Confirmed local outro (`detectedOutro` → explicit credits chapter → unnamed final chapter).
 *  2. Confirmed peer/host synced outro hint (`peerOutroConfirmed !== false`).
 *     When both local and peer have confirmed outros, converge to the earlier sane one
 *     (within 240s) so synced peers open the bar together.
 *  3. Continuous adaptive tail fallback (`confirmed: false`), synced to an unconfirmed peer
 *     fallback hint when it falls in the tail 25% and is up to 120s earlier.
 */
export function resolveRatingWindow({
  detectedOutro,
  chapters,
  durationSecs,
  peerOutroStartSecs,
  peerOutroConfirmed = true,
}: RatingWindowInput): RatingWindowResolution | null {
  if (!Number.isFinite(durationSecs) || durationSecs < 60) {
    return null;
  }

  const isMovie = durationSecs > 4500;
  const isLongEpisode = !isMovie && durationSecs > 2900;

  let localConfirmed: RatingWindowResolution | null = null;
  if (detectedOutro && Number.isFinite(detectedOutro.startSecs) && detectedOutro.startSecs >= 0) {
    localConfirmed = {
      startSecs: Math.max(0, detectedOutro.startSecs - RATING_LEAD_SECS),
      source: "detected-outro",
      confirmed: true,
    };
  } else if (chapters.length > 0) {
    const minCreditsStart = durationSecs * 0.75;
    for (const ch of chapters) {
      if (!Number.isFinite(ch.time) || ch.time < minCreditsStart || ch.time >= durationSecs) {
        continue;
      }
      const title = (ch.title ?? "").trim();
      if (title && CREDITS_TITLE_PATTERN.test(title)) {
        localConfirmed = {
          startSecs: Math.max(0, ch.time - RATING_LEAD_SECS),
          source: "credits-chapter",
          confirmed: true,
        };
        break;
      }
    }
    if (!localConfirmed) {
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
        localConfirmed = {
          startSecs: Math.max(0, lastCh.time - RATING_LEAD_SECS),
          source: "final-chapter",
          confirmed: true,
        };
      }
    }
  }

  const peerStartRaw =
    typeof peerOutroStartSecs === "number" &&
    Number.isFinite(peerOutroStartSecs) &&
    peerOutroStartSecs >= 0 &&
    peerOutroStartSecs < durationSecs
      ? peerOutroStartSecs
      : null;
  const peerStartSecs =
    peerStartRaw !== null ? Math.max(0, peerStartRaw - RATING_LEAD_SECS) : null;
  const peerConfirmed = peerOutroConfirmed !== false;
  const minSanePeerTail = durationSecs * (durationSecs < 300 ? 0.5 : 0.65);

  if (localConfirmed && peerConfirmed && peerStartRaw !== null && peerStartSecs !== null) {
    if (
      peerStartRaw >= minSanePeerTail &&
      peerStartSecs < localConfirmed.startSecs &&
      localConfirmed.startSecs - peerStartSecs <= 240
    ) {
      return {
        startSecs: peerStartSecs,
        source: "peer-outro",
        confirmed: true,
      };
    }
    return localConfirmed;
  }

  if (localConfirmed) {
    return localConfirmed;
  }

  if (peerConfirmed && peerStartSecs !== null) {
    return {
      startSecs: peerStartSecs,
      source: "peer-outro",
      confirmed: true,
    };
  }

  const fallbackWindowSecs = computeFallbackWindowSecs(durationSecs);
  const fallbackStartSecs = Math.max(5, durationSecs - fallbackWindowSecs);

  if (
    !peerConfirmed &&
    peerStartRaw !== null &&
    peerStartSecs !== null &&
    peerStartRaw >= durationSecs * 0.75 &&
    peerStartSecs < fallbackStartSecs &&
    fallbackStartSecs - peerStartSecs <= 120
  ) {
    return {
      startSecs: peerStartSecs,
      source: "fallback",
      confirmed: false,
    };
  }

  return {
    startSecs: fallbackStartSecs,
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
