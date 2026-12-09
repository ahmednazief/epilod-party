import { cleanPosterQuery, type PosterMediaKind } from "./mediaPoster";
import { formatDisplayMediaTitle, parseEpisodeCode } from "./playlist";

export interface InviteMediaDisplay {
  roomDisplay: string;
  mediaTitleClean: string | null;
  episodeTag: string | null;
  posterQuery: string | null;
  posterKind: PosterMediaKind;
}

export function formatInviteRoomCode(roomName: string, literalRoom: boolean): string {
  const trimmed = roomName.trim();
  if (!literalRoom) {
    const compact = trimmed.replace(/[\s-]+/g, "");
    if (/^\d{6}$/.test(compact)) {
      return `${compact.slice(0, 3)} ${compact.slice(3, 6)}`;
    }
  }
  return trimmed;
}

/**
 * Formats an incoming party invite's room label, clean media title, Apple-style
 * episode tag ("S2 E18"), and poster lookup query uniformly across all toast and DM surfaces.
 */
export function parseInviteMediaDisplay(input: {
  mediaTitle?: string | null;
  roomNickname?: string | null;
  roomName: string;
  literalRoom?: boolean;
}): InviteMediaDisplay {
  const roomDisplay =
    input.roomNickname?.trim() || formatInviteRoomCode(input.roomName, Boolean(input.literalRoom));

  const rawMedia = input.mediaTitle?.trim() || "";
  if (!rawMedia) {
    return {
      roomDisplay,
      mediaTitleClean: null,
      episodeTag: null,
      posterQuery: null,
      posterKind: "movie",
    };
  }

  // Handle already-formatted labels like "S02E18 · Severance" or "Severance · S02E18"
  const ep = parseEpisodeCode(rawMedia);
  const episodeTag = ep
    ? ep.season !== null
      ? `S${ep.season} E${ep.episode}`
      : `Ep ${ep.episode}`
    : null;

  let mediaTitleClean: string | null = null;
  if (rawMedia.includes("·")) {
    const parts = rawMedia
      .split("·")
      .map((p) => p.trim())
      .filter(Boolean);
    const nonEpPart = parts.find((p) => !/^S\d{1,2}\s*E\d{1,3}$/i.test(p) && !/^E\d{1,3}$/i.test(p));
    mediaTitleClean = nonEpPart ? cleanPosterQuery(nonEpPart) || nonEpPart : null;
  }

  if (!mediaTitleClean) {
    const parsed = formatDisplayMediaTitle(rawMedia);
    const candidate = parsed.subtitle || parsed.title || rawMedia;
    mediaTitleClean = cleanPosterQuery(candidate) || candidate;
  }

  const posterKind: PosterMediaKind = ep ? "series" : "movie";
  const posterQuery = mediaTitleClean ? cleanPosterQuery(mediaTitleClean) || mediaTitleClean : null;

  return {
    roomDisplay,
    mediaTitleClean: mediaTitleClean || null,
    episodeTag,
    posterQuery,
    posterKind,
  };
}
