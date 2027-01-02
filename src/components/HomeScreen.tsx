import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open } from "@tauri-apps/plugin-dialog";
import { readClipboardText } from "../lib/bridge";
import { LocalLibraryShelf } from "./ui/LocalLibraryShelf";
import {
  AppAlertIcon,
  AppArrowIcon,
  AppCheckIcon,
  AppRatingsStarIcon,
  AppChevronIcon,
  AppCloseIcon,
  AppCopiedBadgeIcon,
  AppDownloadIcon,
  AppEditIcon,
  AppKeyboardIcon,
  AppKeyIcon,
  AppLockIcon,
  AppMagicWandIcon,
  AppMoreHorizontalIcon,
  AppQuestionIcon,
  AppSparkleIcon,
  AppStudioIcon,
  AppGlobeIcon,
  ContinueSoloBadgeIcon,
  RoomCodeCopyIcon,
  RoomDeleteIcon,
  RoomLiveWaveIcon,
  RoomPinIcon,
} from "./ui/AppIcons";
import { MenuMediaDiscIcon } from "./ui/MenuIcons";
import {
  PartyHostIcon,
  PartyPasteIcon,
  PlayerEpisodesIcon,
  PlayerEyeIcon,
  PlayerSettingsIcon,
} from "./ui/PlayerIcons";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { isDesktop } from "../lib/bridge";
import { formatUserError } from "../lib/errors";
import { getFileDisplayName } from "../lib/fileDrop";
import {
  buildContinueWatchingItems,
  type ContinueWatchingItem,
} from "../lib/continueWatching";
import { fetchMediaPoster, getCachedMediaPoster } from "../lib/mediaPoster";
import { deleteResumeThumbnail } from "../lib/thumbnails";
import {
  resolveJoinPasswordForHomeJoin,
  roomTransitionGuard,
} from "../lib/roomSessionLogic";
import {
  formatInviteClipboardText,
  parseInviteLink,
} from "../lib/inviteLinks";
import {
  checkLocalFilesExist,
  dpapiProtectSecret,
  probePinnedRooms,
  type RoomOccupancyDto,
} from "../lib/localLibrary";
import {
  applyDeepLinkInvite,
  loadMediaForRecentRoom as loadMediaForRecentRoomShared,
  resolveSavedRoomPassword,
  verifyRoomExistsBeforeJoin,
} from "../lib/roomJoinHelper";
import { parseEpisodeCode, scanMediaPaths } from "../lib/playlist";
import {
  buildSeriesKey,
  extractParentFolderPath,
  pickInitialSeriesIndex,
  type SeriesProgressEntry,
} from "../lib/seriesProgress";
import { isTextEntryElement } from "../lib/shortcuts";
import { playSoundCue } from "../lib/soundEffects";
import {
  DEFAULT_ENDPOINT,
  formatServerDisplayName,
} from "../lib/syncStatusDisplay";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import {
  resolveDisplayNameLabel,
  sanitizeRoomCodeInput,
  sanitizeUsername,
} from "../lib/webviewHardening";
import { useAppStore } from "../store/useAppStore";
import { useConfirmStore } from "../store/useConfirmStore";
import { getLocale, useI18n, switchLocaleWithTransition } from "../i18n";
import { normalizeAsciiDigits } from "../i18n/digits";
import { formatPlural } from "../i18n/plural";
import { requestConfirm } from "../store/useConfirmStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { useFriendsStore } from "../store/useFriendsStore";
import { TopFriendsPill } from "./ui/TopFriendsPill";
import { usePlayerStore } from "../store/usePlayerStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import {
  getRecentRoomMediaLabel,
  normalizeRecentServerHost,
  sortRecentRooms,
  useRecentRoomsStore,
  type RecentRoomEntry,
} from "../store/useRecentRoomsStore";
import { useRatingStore } from "../store/useRatingStore";
import { useResumeStore } from "../store/useResumeStore";
import { useSeriesProgressStore } from "../store/useSeriesProgressStore";
import { TitleBar } from "./TitleBar";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { ContextMenu, type ContextMenuEntry } from "./ui/ContextMenu";
import { GlassSwitchTrack } from "./ui/GlassSwitch";
import { OpenMediaIcon, WatchPartyIcon } from "./ui/LobbyIcons";
import { hasRoomNameEmoji, RoomNameEmoji } from "./ui/RoomNameEmoji";
import { LogoMark } from "./ui/LogoMark";
import { OtpCodeInput } from "./ui/OtpCodeInput";
import {
  AvatarPicker,
  avatarPosterCssVars,
  AvatarStudioHost,
  preloadAvatarStudio,
  ProfileAvatar,
  ProfilePosterArt,
  resolveAvatarAccentRgb,
  resolveAvatarPosterPalette,
  resolvePeerAvatarId,
  type AvatarId,
} from "./ui/ProfileAvatar";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { VerifiedBadge } from "./ui/VerifiedBadge";

export function generateRoomCode(): string {
  const digits: string[] = [];
  const randomBytes = new Uint8Array(16);
  while (digits.length < 6) {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      crypto.getRandomValues(randomBytes);
    } else {
      for (let i = 0; i < randomBytes.length; i++) {
        randomBytes[i] = Math.floor(Math.random() * 256);
      }
    }
    for (const b of randomBytes) {
      if (b < 250) {
        digits.push(String(b % 10));
        if (digits.length === 6) break;
      }
    }
  }
  return digits.join("");
}

function randomUnbiasedIndex(max: number): number {
  if (max <= 1) return 0;
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const limit = Math.floor(256 / max) * max;
    const buf = new Uint8Array(8);
    while (true) {
      crypto.getRandomValues(buf);
      for (const byte of buf) {
        if (byte < limit) return byte % max;
      }
    }
  }
  return Math.floor(Math.random() * max);
}

export function generateSecurePassword(length = 16): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%&*-_";
  const pools = [upper, lower, digits, symbols];
  const combined = pools.join("");
  const targetLen = Math.max(pools.length, Math.floor(length));

  const chars = pools.map((pool) => pool[randomUnbiasedIndex(pool.length)]);
  while (chars.length < targetLen) {
    chars.push(combined[randomUnbiasedIndex(combined.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomUnbiasedIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join("");
}

export function formatRoomCodeDisplay(code: string): string {
  const trimmed = code.trim();
  if (/^\d{6}$/.test(trimmed)) {
    return `${trimmed.slice(0, 3)} ${trimmed.slice(3, 6)}`;
  }
  return trimmed;
}

interface ResolvedOccupancyPeer {
  username: string;
  avatarId: string | null;
}

function resolveOccupancyPeers(occupancy: RoomOccupancyDto | undefined): ResolvedOccupancyPeer[] {
  if (!occupancy?.ok || occupancy.onlineCount <= 0) return [];
  if (Array.isArray(occupancy.peersPreview) && occupancy.peersPreview.length > 0) {
    return occupancy.peersPreview.map((p) => ({
      username: p.username,
      avatarId: p.avatarId?.trim() || null,
    }));
  }
  return occupancy.usernamesPreview.map((username) => ({
    username,
    avatarId: null,
  }));
}

interface RoomSeriesProgressInfo {
  showTitle: string;
  season: number | null;
  episode: number | null;
  currentEp: number | null;
  totalEpisodes: number | null;
  ratio: number | null;
  counterText: string;
  compactCounterText: string;
}

function getRoomSeriesProgress(
  room: RecentRoomEntry,
  seriesMap: Record<string, SeriesProgressEntry>,
  mediaLabel: string | null,
  activeMediaHint?: string | null,
): RoomSeriesProgressInfo | null {
  const seriesEntry = room.seriesKey ? seriesMap[room.seriesKey] : undefined;
  const candidateText =
    seriesEntry?.lastEpisodeKey || mediaLabel || activeMediaHint || "";
  const parsed =
    parseEpisodeCode(seriesEntry?.lastEpisodeKey || "") ??
    parseEpisodeCode(mediaLabel || "") ??
    parseEpisodeCode(activeMediaHint || "");

  // Movies must never render episode counters or episode progress bars.
  if (!seriesEntry && !parsed) {
    return null;
  }

  const season = parsed?.season ?? null;
  const episode = parsed?.episode ?? null;
  const watchedCount = seriesEntry?.watchedKeys.length ?? 0;
  const currentEp = episode ?? (watchedCount > 0 ? watchedCount : null);
  const rawTotal = seriesEntry?.totalEpisodes;
  const totalEpisodes =
    typeof rawTotal === "number" &&
    Number.isFinite(rawTotal) &&
    rawTotal >= Math.max(1, currentEp ?? 1)
      ? Math.round(rawTotal)
      : null;

  const ratio =
    currentEp !== null && totalEpisodes !== null && totalEpisodes >= 1
      ? Math.max(0.05, Math.min(1, currentEp / totalEpisodes))
      : null;

  let showTitle =
    (mediaLabel || "")
      .replace(/\s*·\s*(?:S\d{1,3}E\d{1,4}|E\d{1,4})\s*$/i, "")
      .replace(/\s+(?:S\d{1,3}E\d{1,4}|E\d{1,4})\s*$/i, "")
      .trim() ||
    seriesEntry?.folderName?.trim() ||
    candidateText;

  if (season !== null) {
    const withoutSeason = showTitle
      .replace(/\s*(?:·|-|–|—)?\s*(?:Season|S)\s*0*(\d{1,2})\s*$/i, (full, num) =>
        Number(num) === season ? "" : full,
      )
      .trim();
    if (withoutSeason) {
      showTitle = withoutSeason;
    }
  }

  const isAr = getLocale() === "ar";
  const seasonPrefix = season !== null ? (isAr ? `م${season} · ` : `S${season} · `) : "";
  const counterText =
    currentEp !== null
      ? totalEpisodes !== null
        ? isAr
          ? `${seasonPrefix}ح ${currentEp} / ${totalEpisodes}`
          : `${seasonPrefix}Ep ${currentEp} / ${totalEpisodes}`
        : isAr
          ? `${seasonPrefix}ح ${currentEp}`
          : `${seasonPrefix}Ep ${currentEp}`
      : totalEpisodes !== null
        ? isAr
          ? `${totalEpisodes} حلقة`
          : `${totalEpisodes} eps`
        : "";

  const compactCounterText =
    currentEp !== null
      ? totalEpisodes !== null
        ? `${seasonPrefix}${currentEp}/${totalEpisodes}`
        : season !== null
          ? `S${String(season).padStart(2, "0")}E${String(currentEp).padStart(2, "0")}`
          : isAr
            ? `ح ${currentEp}`
            : `Ep ${currentEp}`
      : totalEpisodes !== null
        ? isAr
          ? `${totalEpisodes} حلقة`
          : `${totalEpisodes} eps`
        : "";

  if (!showTitle && !counterText) return null;

  return {
    showTitle,
    season,
    episode,
    currentEp,
    totalEpisodes,
    ratio,
    counterText,
    compactCounterText,
  };
}

function LivePresencePill({
  occupancy,
  localUsername,
  localAvatarId,
  peerAvatars,
  friendUsernames,
  compact = false,
  variant = "pill",
  showHoverRoster = false,
  hideLiveDot = false,
  hideParticipants = false,
}: {
  occupancy: RoomOccupancyDto | undefined;
  localUsername: string;
  localAvatarId: AvatarId;
  peerAvatars: Record<string, AvatarId>;
  friendUsernames?: ReadonlySet<string>;
  compact?: boolean;
  variant?: "pill" | "strip";
  showHoverRoster?: boolean;
  hideLiveDot?: boolean;
  hideParticipants?: boolean;
}) {
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const peers = hideParticipants ? [] : resolveOccupancyPeers(occupancy);
  const totalCount = occupancy?.onlineCount ?? 0;
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const waveRef = useRef<HTMLSpanElement | null>(null);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [waveHover, setWaveHover] = useState(false);
  const rosterPopoverRef = useRef<HTMLDivElement | null>(null);
  const [anchorRect, setAnchorRect] = useState<{
    left: number;
    right: number;
    top: number;
    bottom: number;
  } | null>(null);
  const [waveRect, setWaveRect] = useState<{
    left: number;
    right: number;
    top: number;
    bottom: number;
  } | null>(null);

  useEffect(() => {
    if (!rosterOpen || variant !== "strip") return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (rosterPopoverRef.current?.contains(target)) return;
      if (pillRef.current?.contains(target)) return;
      setRosterOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRosterOpen(false);
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [rosterOpen, variant]);

  if (!occupancy?.ok || totalCount <= 0) return null;

  const isFriendPeer = (name: string) =>
    Boolean(friendUsernames?.has(name.trim().toLowerCase()));

  const visibleAvatars = peers.slice(0, 3);
  const overflowCount = Math.max(0, totalCount - visibleAvatars.length);
  const tooltip =
    !hideParticipants && peers.length > 0
      ? `${peers
          .slice(0, 6)
          .map((p) => p.username)
          .join(", ")}${totalCount > 6 ? ` +${totalCount - 6}` : ""}${
          occupancy.activeMediaHint ? ` · ${occupancy.activeMediaHint}` : ""
        }`
      : isAr
        ? `${totalCount} متصل الآن`
        : `${totalCount} ${totalCount === 1 ? "person" : "people"} live`;

  const canHoverRoster = !hideParticipants && showHoverRoster && peers.length > 0;

  const openRoster = () => {
    if (!canHoverRoster) return;
    const rect = pillRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchorRect({
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      });
    }
    setRosterOpen(true);
  };

  const toggleRoster = (el?: HTMLElement | null) => {
    if (!canHoverRoster) return;
    if (rosterOpen) {
      setRosterOpen(false);
      return;
    }
    const rect = (el ?? pillRef.current)?.getBoundingClientRect();
    if (rect) {
      setAnchorRect({
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      });
    }
    setRosterOpen(true);
  };

  const closeRoster = () => {
    setRosterOpen(false);
  };

  const openWaveTip = () => {
    const rect = waveRef.current?.getBoundingClientRect();
    if (rect) {
      setWaveRect({
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      });
    }
    setWaveHover(true);
  };

  const closeWaveTip = () => {
    setWaveHover(false);
  };

  const popoverWidth = peers.length > 5 ? 284 : 204;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const fitsRight = anchorRect ? vw - anchorRect.right >= popoverWidth + 24 : false;
  const popoverStyle = anchorRect
    ? fitsRight
      ? {
          position: "fixed" as const,
          left: anchorRect.right + 10,
          top: Math.max(12, Math.min(anchorRect.top - 10, vh - 230)),
          width: popoverWidth,
          zIndex: 45,
        }
      : {
          position: "fixed" as const,
          left: Math.max(12, Math.min(anchorRect.left, vw - popoverWidth - 12)),
          ...(anchorRect.bottom + 210 < vh
            ? { top: anchorRect.bottom + 8 }
            : { bottom: vh - anchorRect.top + 8 }),
          width: popoverWidth,
          zIndex: 45,
        }
    : undefined;

  const waveTipStyle = waveRect
    ? {
        position: "fixed" as const,
        right: Math.max(12, vw - waveRect.right),
        ...(waveRect.top >= 32
          ? { bottom: vh - waveRect.top + 8 }
          : { top: waveRect.bottom + 14 }),
        zIndex: 70,
      }
    : undefined;

  const rosterPortal = rosterOpen && popoverStyle && typeof document !== "undefined"
    ? createPortal(
        <div
          ref={rosterPopoverRef}
          dir={dir}
          role={variant === "strip" ? "dialog" : "tooltip"}
          aria-label={isAr ? "المتواجدون في الغرفة" : "People in room"}
          style={popoverStyle}
          onClick={(e) => e.stopPropagation()}
          className={`ep-live-roster-popover ${
            variant === "strip" ? "ep-live-roster-menu" : ""
          } anim-pop-in rounded-2xl p-3 space-y-2.5`}
        >
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-white/48 shrink-0">
              {isAr ? `في الغرفة · ${totalCount}` : `In room · ${totalCount}`}
            </span>
            {occupancy.activeMediaHint && (
              <span className="text-[10px] text-accent-soft/85 truncate">
                {occupancy.activeMediaHint}
              </span>
            )}
          </div>
          <div
            className={
              peers.length > 5
                ? "grid grid-cols-2 gap-x-3 gap-y-1.5"
                : "space-y-1.5"
            }
          >
            {peers.map((peer) => {
              const avId = resolvePeerAvatarId(
                peer.username,
                localUsername,
                localAvatarId,
                peerAvatars,
                peer.avatarId,
              );
              const isFriend = isFriendPeer(peer.username);
              return (
                <div
                  key={peer.username}
                  className="flex items-center justify-between gap-2.5 px-1 py-0.5 min-w-0"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <ProfileAvatar
                      avatarId={avId}
                      size={22}
                      className={`shrink-0 ${isFriend ? "ep-presence-friend-ring" : ""}`}
                    />
                    <span dir="auto" className="text-[12px] font-medium text-white/94 truncate">
                      {peer.username}
                    </span>
                  </div>
                  {isFriend && (
                    <span className="text-[10px] font-medium text-accent-soft shrink-0">
                      {isAr ? "صديق" : "Friend"}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {totalCount > peers.length && (
            <div className="px-1 pt-0.5 text-[10.5px] text-white/46">
              {isAr
                ? `+${totalCount - peers.length} آخرين يشاهدون`
                : `+${totalCount - peers.length} more watching`}
            </div>
          )}
        </div>,
        document.body,
      )
    : null;

  const waveTipPortal = waveHover && waveTipStyle && typeof document !== "undefined"
    ? createPortal(
        <div
          dir={dir}
          role="tooltip"
          style={waveTipStyle}
          className="ep-live-roster-popover rounded-full px-2.5 py-1 inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          <RoomLiveWaveIcon size={12} />
          <span className="text-[11px] font-semibold text-emerald-300 num">
            {isAr ? `${totalCount} مباشر` : `${totalCount} live`}
          </span>
          <span className="text-[11px] text-white/80">
            {isAr ? "في الغرفة" : "in room"}
          </span>
        </div>,
        document.body,
      )
    : null;

  if (variant === "strip") {
    const chipPeers = peers.slice(0, 6);
    const stripOverflow = Math.max(0, totalCount - chipPeers.length);

    return (
      <span className="ep-presence-strip-in w-full flex items-center justify-between gap-2.5">
        <span
          ref={pillRef}
          aria-label={tooltip}
          className="flex items-center gap-1.5 min-w-0"
        >
          {chipPeers.length > 0 ? (
            <>
              <span className="flex items-center gap-1.5 ps-0.5 py-0.5 shrink-0">
                {chipPeers.map((peer) => {
                  const avId = resolvePeerAvatarId(
                    peer.username,
                    localUsername,
                    localAvatarId,
                    peerAvatars,
                    peer.avatarId,
                  );
                  const isFriend = isFriendPeer(peer.username);
                  return (
                    <GlassHoverTip
                      key={peer.username}
                      placement="top"
                      label={peer.username}
                      tintRgb={resolveAvatarAccentRgb(avId)}
                      showDot={false}
                      delayMs={65}
                      badge={
                        isFriend ? (
                          <span className="px-1.5 py-[0.5px] rounded-full bg-white/[0.14] text-[9.5px] font-medium text-white/90">
                            {isAr ? "صديق" : "Friend"}
                          </span>
                        ) : undefined
                      }
                      className="ep-presence-avatar-in relative inline-flex rounded-full transition-transform duration-150 hover:scale-110 hover:z-10 cursor-default shrink-0"
                    >
                      <ProfileAvatar
                        avatarId={avId}
                        size={22}
                        className={isFriend ? "ep-presence-friend-ring" : "ep-presence-stack-ring"}
                      />
                    </GlassHoverTip>
                  );
                })}
              </span>
              {stripOverflow > 0 && (
                <button
                  type="button"
                  aria-label={
                    isAr
                      ? `عرض كل الـ ${totalCount} في الغرفة`
                      : `Show all ${totalCount} people in room`
                  }
                  aria-expanded={rosterOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleRoster(e.currentTarget);
                  }}
                  className={`ep-press ep-presence-bubble ep-presence-chip-in w-[22px] h-[22px] p-0 rounded-full inline-flex items-center justify-center font-semibold text-white/88 num leading-none cursor-pointer shrink-0 ${
                    stripOverflow >= 10 ? "text-[9px]" : "text-[10px]"
                  } ${
                    rosterOpen ? "border-white/30 bg-white/[0.14] text-white" : ""
                  }`}
                >
                  <span key={stripOverflow} className="ep-presence-count-pop leading-none">
                    +{stripOverflow}
                  </span>
                </button>
              )}
            </>
          ) : (
            <span className="ep-presence-chip ep-presence-chip-in h-[22px] px-2.5 rounded-full inline-flex items-center text-[11px] font-medium text-white/85 num whitespace-nowrap">
              <span key={totalCount} className="ep-presence-count-pop">
                {isAr ? `${totalCount} يشاهدون` : `${totalCount} watching`}
              </span>
            </span>
          )}
        </span>
        <span
          ref={waveRef}
          aria-label={isAr ? `${totalCount} مباشر في الغرفة` : `${totalCount} live in room`}
          onMouseEnter={openWaveTip}
          onMouseLeave={closeWaveTip}
          onClick={(e) => e.stopPropagation()}
          className="ep-live-wave-in h-6 w-6 rounded-full inline-flex items-center justify-center hover:bg-white/[0.06] transition-colors cursor-default shrink-0"
        >
          <RoomLiveWaveIcon size={16} />
        </span>
        {rosterPortal}
        {waveTipPortal}
      </span>
    );
  }

  return (
    <span
      ref={pillRef}
      aria-label={tooltip}
      onMouseEnter={canHoverRoster ? openRoster : undefined}
      onMouseLeave={canHoverRoster ? closeRoster : undefined}
      className="inline-flex items-center gap-1.5 shrink-0 cursor-default"
    >
      {visibleAvatars.length > 0 ? (
        <span className="flex items-center gap-1 shrink-0">
          {overflowCount > 0 && (
            <span
              className={`ep-presence-bubble ep-presence-chip-in rounded-full inline-flex items-center justify-center font-semibold text-white/85 tabular-nums leading-none shrink-0 ${
                overflowCount >= 10 ? "h-5 min-w-5 px-1 text-[9px]" : "h-5 w-5 text-[9.5px]"
              }`}
            >
              <span key={overflowCount} className="ep-presence-count-pop leading-none">
                +{overflowCount}
              </span>
            </span>
          )}
          <span className="flex items-center gap-1 shrink-0">
            {visibleAvatars.map((peer) => {
              const avId = resolvePeerAvatarId(
                peer.username,
                localUsername,
                localAvatarId,
                peerAvatars,
                peer.avatarId,
              );
              const isFriend = isFriendPeer(peer.username);
              return (
                <span key={peer.username} className="ep-presence-avatar-in inline-flex shrink-0">
                  <ProfileAvatar
                    avatarId={avId}
                    size={20}
                    className={isFriend ? "ep-presence-friend-ring" : ""}
                  />
                </span>
              );
            })}
          </span>
        </span>
      ) : (
        <span
          className={`ep-presence-bubble ep-presence-chip-in rounded-full inline-flex items-center justify-center font-semibold text-white/85 num shrink-0 ${
            compact ? "h-[18px] min-w-[18px] px-1 text-[9.5px]" : "h-5 min-w-5 px-1 text-[10px]"
          }`}
        >
          <span key={totalCount} className="ep-presence-count-pop">
            {totalCount}
          </span>
        </span>
      )}
      {!hideLiveDot && (
        <span className="ep-live-wave-in inline-flex shrink-0">
          <RoomLiveWaveIcon size={compact ? 14 : 15} />
        </span>
      )}
      {rosterPortal}
    </span>
  );
}

type HomeCardTab = "home" | "rooms" | "local";

function HomeCardNav({
  value,
  onChange,
  tabs,
}: {
  value: HomeCardTab;
  onChange: (next: HomeCardTab) => void;
  tabs: ReadonlyArray<{ key: HomeCardTab; label: string; liveDot?: boolean }>;
}) {
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const trackRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Partial<Record<HomeCardTab, HTMLButtonElement | null>>>({});
  const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const tabsKey = tabs.map((t) => `${t.key}:${t.label}:${t.liveDot ? 1 : 0}`).join("|");

  useLayoutEffect(() => {
    const measure = () => {
      const track = trackRef.current;
      const active = btnRefs.current[value];
      if (!track || !active) return;
      setPill({
        left: active.offsetLeft,
        width: active.offsetWidth,
        ready: true,
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    if (trackRef.current) ro.observe(trackRef.current);
    for (const tab of tabs) {
      const el = btnRefs.current[tab.key];
      if (el) ro.observe(el);
    }
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, tabsKey, isAr]);

  return (
    <div
      ref={trackRef}
      role="tablist"
      aria-label={isAr ? "عرض بطاقة الرئيسية" : "Home card view"}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const idx = tabs.findIndex((t) => t.key === value);
          if (idx === -1 || tabs.length < 2) return;
          const forward = dir === "rtl" ? e.key === "ArrowLeft" : e.key === "ArrowRight";
          const nextIdx = (idx + (forward ? 1 : -1) + tabs.length) % tabs.length;
          const next = tabs[nextIdx].key;
          onChange(next);
          btnRefs.current[next]?.focus();
        }
      }}
      className="ep-home-tabs shrink-0"
    >
      <span
        aria-hidden="true"
        className="ep-home-tab-pill pointer-events-none"
        style={{
          width: pill.width,
          transform: `translate3d(${pill.left}px, 0, 0)`,
          opacity: pill.ready ? 1 : 0,
        }}
      />
      {tabs.map((tab) => {
        const active = tab.key === value;
        const showLiveDot = Boolean(tab.liveDot && value !== "rooms");
        return (
          <button
            key={tab.key}
            ref={(el) => {
              btnRefs.current[tab.key] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.key)}
            className={`relative z-10 h-7 px-3 rounded-[9px] inline-flex items-center gap-1.5 text-[12px] font-medium tracking-[-0.005em] transition-colors duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:text-white ${
              active ? "text-white/95" : "text-white/46 hover:text-white/78"
            }`}
          >
            <span>{tab.label}</span>
            {showLiveDot && (
              <span
                aria-label={isAr ? "نشاط مباشر في الغرف" : "Live activity in rooms"}
                className="w-[5px] h-[5px] rounded-full bg-emerald-400/90 shrink-0"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

export function HomeScreen() {
  const username = useAppStore((s) => s.username);
  const avatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const serverEndpoint = useAppStore((s) => s.serverEndpoint);
  const serverPassword = useAppStore((s) => s.serverPassword);
  const pendingDeepLinkPasswordRoomId = useAppStore((s) => s.pendingDeepLinkPasswordRoomId);
  const setPendingDeepLinkPasswordRoomId = useAppStore((s) => s.setPendingDeepLinkPasswordRoomId);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const setUsernameDraft = useAppStore((s) => s.setUsernameDraft);
  const commitUsername = useAppStore((s) => s.commitUsername);
  const setAvatarId = useAppStore((s) => s.setAvatarId);
  const setServerPassword = useAppStore((s) => s.setServerPassword);
  const setServerEndpoint = useAppStore((s) => s.setServerEndpoint);
  const openSettings = useAppStore((s) => s.openSettings);
  const openShortcuts = useAppStore((s) => s.openShortcuts);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const shortcutsOpen = useAppStore((s) => s.shortcutsOpen);
  const enterRoom = useAppStore((s) => s.enterRoom);
  const setSelectedFile = useAppStore((s) => s.setSelectedFile);

  const friendsDrawerOpen = useFriendsStore((s) => s.drawerOpen);
  const myHandle = useFriendsStore((s) => s.myHandle);
  const ratedCount = useRatingStore((s) => Object.keys(s.personalByMediaId).length);
  const { locale, dir, t } = useI18n();
  const isAr = locale === "ar";
  const arabicHintSeen = useAppStore((s) => s.arabicHintSeen);
  const markArabicHintSeen = useAppStore((s) => s.markArabicHintSeen);
  const friendsList = useFriendsStore((s) => s.friends);
  const friendNameSet = useMemo(() => {
    const set = new Set<string>();
    for (const f of friendsList) {
      const clean = f.username.trim().toLowerCase();
      if (clean) set.add(clean);
    }
    return set;
  }, [friendsList]);

  const [lobbyView, setLobbyView] = useState<"entry" | "party">("entry");
  const [draftRoomCode, setDraftRoomCode] = useState(() => generateRoomCode());
  const [joinInput, setJoinInput] = useState("");
  const [verifyingJoin, setVerifyingJoin] = useState(false);
  const [standardRoomName, setStandardRoomName] = useState(false);
  const [hostOnlyCreate, setHostOnlyCreate] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [showPartyRecents, setShowPartyRecents] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [renamingName, setRenamingName] = useState(false);
  const [copiedMyHandle, setCopiedMyHandle] = useState(false);
  const copyHandleTimerRef = useRef<number | null>(null);
  const [avatarStudioOpen, setAvatarStudioOpen] = useState(false);
  const [openStudioSeq, setOpenStudioSeq] = useState(0);
  const [homeCardView, setHomeCardView] = useState<HomeCardTab>("home");
  const [cardBodyHeight, setCardBodyHeight] = useState<number | null>(null);
  const [cardHeightReady, setCardHeightReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openingMedia, setOpeningMedia] = useState(false);
  const [isDragActive, setIsDragActive] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [roomContextMenu, setRoomContextMenu] = useState<{
    x: number;
    y: number;
    room: RecentRoomEntry;
  } | null>(null);
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null);
  const [editingRoomNickname, setEditingRoomNickname] = useState("");
  const [passwordRoomId, setPasswordRoomId] = useState<string | null>(null);
  const [rememberRoomPassword, setRememberRoomPassword] = useState(false);
  const [pendingRecentHostOnly, setPendingRecentHostOnly] = useState(false);
  const [missingSeriesKey, setMissingSeriesKey] = useState<string | null>(null);
  const [copiedRoomId, setCopiedRoomId] = useState<string | null>(null);
  const [copiedGeneratedPassword, setCopiedGeneratedPassword] = useState(false);
  const [showRoomPassword, setShowRoomPassword] = useState(false);
  const [occupancyById, setOccupancyById] = useState<Record<string, RoomOccupancyDto>>(() => {
    if (import.meta.env.DEV && !isDesktop()) {
      const devOcc = (
        window as unknown as { __EPILOD_DEV_OCCUPANCY__?: Record<string, RoomOccupancyDto> }
      ).__EPILOD_DEV_OCCUPANCY__;
      if (devOcc && typeof devOcc === "object") {
        return devOcc;
      }
    }
    return {};
  });

  useEffect(() => {
    if (!import.meta.env.DEV || isDesktop()) return;
    const syncDevOcc = () => {
      const devOcc = (
        window as unknown as { __EPILOD_DEV_OCCUPANCY__?: Record<string, RoomOccupancyDto> }
      ).__EPILOD_DEV_OCCUPANCY__;
      if (devOcc && typeof devOcc === "object") {
        setOccupancyById({ ...devOcc });
      }
    };
    window.addEventListener("epilod-dev-occupancy", syncDevOcc);
    return () => window.removeEventListener("epilod-dev-occupancy", syncDevOcc);
  }, []);

  useEffect(() => {
    if (!import.meta.env.DEV || isDesktop()) return;
    const preview = new URLSearchParams(window.location.search).get("devPreview");
    if (preview !== "rooms" && preview !== "liveAnim") return;

    const now = Date.now();
    const sevKey = buildSeriesKey("D:\\Shows\\Severance") || "dev-sev";
    const aotKey = buildSeriesKey("D:\\Anime\\Attack on Titan") || "dev-aot";
    const bbKey = buildSeriesKey("D:\\Shows\\Breaking Bad") || "dev-bb";
    const bearKey = buildSeriesKey("D:\\Shows\\The Bear") || "dev-bear";

    useSeriesProgressStore.getState().hydrateSeriesMap({
      [sevKey]: {
        seriesKey: sevKey,
        folderPath: "D:\\Shows\\Severance",
        folderName: "Severance",
        lastEpisodeKey: "S02E18",
        watchedKeys: ["S02E16", "S02E17"],
        totalEpisodes: 24,
        updatedAt: now,
      },
      [aotKey]: {
        seriesKey: aotKey,
        folderPath: "D:\\Anime\\Attack on Titan",
        folderName: "Attack on Titan",
        lastEpisodeKey: "S04E22",
        watchedKeys: [],
        totalEpisodes: 28,
        updatedAt: now - 1_000,
      },
      [bbKey]: {
        seriesKey: bbKey,
        folderPath: "D:\\Shows\\Breaking Bad",
        folderName: "Breaking Bad",
        lastEpisodeKey: "S03E07",
        watchedKeys: [],
        totalEpisodes: 13,
        updatedAt: now - 3_000,
      },
      [bearKey]: {
        seriesKey: bearKey,
        folderPath: "D:\\Shows\\The Bear",
        folderName: "The Bear",
        lastEpisodeKey: "S03E04",
        watchedKeys: ["S03E01", "S03E02", "S03E03"],
        totalEpisodes: 10,
        updatedAt: now - 600_000,
      },
    });

    useResumeStore.setState({
      entries: {
        "dune-part-two.mkv|9000": {
          fileName: "Dune.Part.Two.2024.1080p.BluRay.mkv",
          filePath: "D:\\Movies\\Dune Part Two (2024).mkv",
          positionSecs: 4180,
          durationSecs: 9960,
          updatedAt: now - 120_000,
        },
        "oppenheimer.mkv|10800": {
          fileName: "Oppenheimer.2023.1080p.WEB-DL.mkv",
          filePath: "D:\\Movies\\Oppenheimer (2023).mkv",
          positionSecs: 7620,
          durationSecs: 10800,
          updatedAt: now - 360_000,
        },
      },
    });

    const sevId = `${DEFAULT_ENDPOINT}::445566::0`;
    const aotId = `${DEFAULT_ENDPOINT}::778899::0`;
    const incId = `${DEFAULT_ENDPOINT}::112233::0`;
    const bbId = `${DEFAULT_ENDPOINT}::334556::0`;
    const intId = `${DEFAULT_ENDPOINT}::901234::0`;

    useRecentRoomsStore.setState({
      rooms: [
        {
          id: sevId,
          roomName: "445566",
          serverHost: DEFAULT_ENDPOINT,
          literalRoom: false,
          hasPassword: false,
          nickname: "سهرة الجمعة",
          seriesKey: sevKey,
          lastFilePath: "D:\\Shows\\Severance\\Severance.S02E18.mkv",
          lastJoinedAt: now,
          pinned: true,
        },
        {
          id: aotId,
          roomName: "778899",
          serverHost: DEFAULT_ENDPOINT,
          literalRoom: false,
          hasPassword: false,
          nickname: "Anime Squad",
          seriesKey: aotKey,
          lastFilePath: "D:\\Anime\\Attack on Titan\\Attack.on.Titan.S04E22.mkv",
          lastJoinedAt: now - 1_000,
          pinned: false,
        },
        {
          id: incId,
          roomName: "112233",
          serverHost: DEFAULT_ENDPOINT,
          literalRoom: false,
          hasPassword: false,
          nickname: "Friday Cinema",
          lastFilePath: "D:\\Movies\\Inception (2010).mkv",
          lastJoinedAt: now - 2_000,
          pinned: false,
        },
        {
          id: bbId,
          roomName: "334556",
          serverHost: DEFAULT_ENDPOINT,
          literalRoom: false,
          hasPassword: true,
          nickname: "Weekend Binge",
          seriesKey: bbKey,
          lastFilePath: "D:\\Shows\\Breaking Bad\\Breaking.Bad.S03E07.mkv",
          lastJoinedAt: now - 3_000,
          pinned: false,
        },
        {
          id: intId,
          roomName: "901234",
          serverHost: DEFAULT_ENDPOINT,
          literalRoom: false,
          hasPassword: false,
          nickname: "Late Night",
          lastFilePath: "D:\\Movies\\Interstellar (2014).mkv",
          lastJoinedAt: now - 4_000,
          pinned: false,
        },
      ],
    });

    const sevBase = {
      id: sevId,
      ok: true,
      activeMediaHint: "Severance · S02E18",
      checkedAt: now,
    };

    if (preview === "rooms") {
      setOccupancyById({
        [sevId]: {
          ...sevBase,
          onlineCount: 4,
          usernamesPreview: ["Ahmed", "Sara", "Mona", "Ziad"],
          peersPreview: [
            { username: "Ahmed", avatarId: "omar" },
            { username: "Sara", avatarId: "maya" },
            { username: "Mona", avatarId: "luna" },
            { username: "Ziad", avatarId: "leo" },
          ],
        },
        [aotId]: {
          id: aotId,
          ok: true,
          onlineCount: 2,
          usernamesPreview: ["Tarek", "Nour"],
          peersPreview: [
            { username: "Tarek", avatarId: "zayd" },
            { username: "Nour", avatarId: "nova" },
          ],
          activeMediaHint: "Attack on Titan · S04E22",
          checkedAt: now,
        },
      });
      return;
    }

    setOccupancyById({});
    const timers: number[] = [];
    timers.push(
      window.setTimeout(() => {
        setOccupancyById({
          [sevId]: {
            ...sevBase,
            onlineCount: 1,
            usernamesPreview: ["Ahmed"],
            peersPreview: [{ username: "Ahmed", avatarId: "omar" }],
            checkedAt: Date.now(),
          },
        });
      }, 1_200),
    );
    timers.push(
      window.setTimeout(() => {
        setOccupancyById({
          [sevId]: {
            ...sevBase,
            onlineCount: 2,
            usernamesPreview: ["Ahmed", "Sara"],
            peersPreview: [
              { username: "Ahmed", avatarId: "omar" },
              { username: "Sara", avatarId: "maya" },
            ],
            checkedAt: Date.now(),
          },
        });
      }, 2_800),
    );
    timers.push(
      window.setTimeout(() => {
        setOccupancyById({
          [sevId]: {
            ...sevBase,
            onlineCount: 4,
            usernamesPreview: ["Ahmed", "Sara", "Mona", "Ziad"],
            peersPreview: [
              { username: "Ahmed", avatarId: "omar" },
              { username: "Sara", avatarId: "maya" },
              { username: "Mona", avatarId: "luna" },
              { username: "Ziad", avatarId: "leo" },
            ],
            checkedAt: Date.now(),
          },
        });
      }, 4_400),
    );
    timers.push(
      window.setTimeout(() => {
        setOccupancyById((prev) => ({
          ...prev,
          [aotId]: {
            id: aotId,
            ok: true,
            onlineCount: 2,
            usernamesPreview: ["Tarek", "Nour"],
            peersPreview: [
              { username: "Tarek", avatarId: "zayd" },
              { username: "Nour", avatarId: "nova" },
            ],
            activeMediaHint: "Attack on Titan · S04E22",
            checkedAt: Date.now(),
          },
        }));
      }, 6_000),
    );

    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, []);
  const [missingFilePaths, setMissingFilePaths] = useState<Record<string, boolean>>({});
  const lastProbeAtRef = useRef(0);
  const probeBackoffMsRef = useRef(60_000);
  const nextAllowedProbeAtRef = useRef(0);
  const probingPinnedRef = useRef(false);
  const probeTargetRoomsRef = useRef<RecentRoomEntry[]>([]);
  const verifyTimerRef = useRef<number | null>(null);
  const verifyCancelRef = useRef<(() => void) | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const roomCopyTimerRef = useRef<number | null>(null);
  const passwordCopyTimerRef = useRef<number | null>(null);
  const joiningMediaRef = useRef(false);
  const profileRef = useRef<HTMLDivElement | null>(null);
  const homePaneRef = useRef<HTMLDivElement | null>(null);
  const roomsPaneRef = useRef<HTMLDivElement | null>(null);
  const localPaneRef = useRef<HTMLDivElement | null>(null);
  const recentsScrollRef = useRef<HTMLDivElement | null>(null);
  const [recentsScrollMask, setRecentsScrollMask] = useState<{ top: boolean; bottom: boolean }>({
    top: false,
    bottom: false,
  });
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const recentRooms = useRecentRoomsStore((s) => s.rooms);
  const recentRoomsStorageError = useRecentRoomsStore((s) => s.storageError);
  const togglePinRecentRoom = useRecentRoomsStore((s) => s.togglePin);
  const setRecentRoomNickname = useRecentRoomsStore((s) => s.setNickname);
  const setRecentRoomSeriesKey = useRecentRoomsStore((s) => s.setSeriesKey);
  const setRecentRoomEncryptedPassword = useRecentRoomsStore((s) => s.setEncryptedPassword);
  const removeRecentRoom = useRecentRoomsStore((s) => s.removeRoom);
  const clearAllRecentRooms = useRecentRoomsStore((s) => s.clearAll);
  const seriesMap = useSeriesProgressStore((s) => s.series);
  const relocateSeriesFolder = useSeriesProgressStore((s) => s.relocateSeriesFolder);
  const removeSeries = useSeriesProgressStore((s) => s.removeSeries);
  const resumeEntries = useResumeStore((s) => s.entries);
  const removeResumePosition = useResumeStore((s) => s.removePosition);

  const baseSortedRooms = sortRecentRooms(recentRooms);
  const sortedRecentRooms = useMemo(() => {
    return [...baseSortedRooms].sort((a, b) => {
      if (a.pinned !== b.pinned) {
        return a.pinned ? -1 : 1;
      }
      const aLive = Boolean(occupancyById[a.id]?.ok && occupancyById[a.id].onlineCount > 0);
      const bLive = Boolean(occupancyById[b.id]?.ok && occupancyById[b.id].onlineCount > 0);
      if (aLive !== bLive) {
        return aLive ? -1 : 1;
      }
      return b.lastJoinedAt - a.lastJoinedAt;
    });
  }, [baseSortedRooms, occupancyById]);
  const pinnedRooms = sortedRecentRooms.filter((r) => r.pinned);
  const featuredPinnedRoom = pinnedRooms[0] ?? null;
  const quickRecentRooms = sortedRecentRooms.slice(0, 5);
  const continueItems = buildContinueWatchingItems(seriesMap, resumeEntries, recentRooms, 10);
  const hasLocalTab = Boolean(featuredPinnedRoom) && continueItems.length > 0;
  const effectiveCardView: HomeCardTab =
    homeCardView === "local" && hasLocalTab
      ? "local"
      : homeCardView === "rooms" || (!featuredPinnedRoom && continueItems.length === 0)
        ? "rooms"
        : "home";
  const hasOtherLiveRoom = quickRecentRooms.some(
    (r) =>
      r.id !== featuredPinnedRoom?.id &&
      Boolean(occupancyById[r.id]?.ok && occupancyById[r.id].onlineCount > 0),
  );
  const hasAnyLiveRecentRoom = sortedRecentRooms.some((r) =>
    Boolean(occupancyById[r.id]?.ok && occupancyById[r.id].onlineCount > 0),
  );

  const syncRecentsScrollMask = () => {
    const el = recentsScrollRef.current;
    if (!el) return;
    const top = el.scrollTop > 4;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setRecentsScrollMask((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { top, bottom },
    );
  };

  useLayoutEffect(() => {
    if (!showPartyRecents) {
      setRecentsScrollMask((prev) => (prev.top || prev.bottom ? { top: false, bottom: false } : prev));
      return;
    }
    const el = recentsScrollRef.current;
    if (!el) return;
    syncRecentsScrollMask();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncRecentsScrollMask);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showPartyRecents, sortedRecentRooms.length]);
  const probeTargetRooms = useMemo(() => {
    const seen = new Set<string>();
    const out: RecentRoomEntry[] = [];
    const pushUnique = (room: RecentRoomEntry | undefined) => {
      if (!room || seen.has(room.id) || out.length >= 8) return;
      seen.add(room.id);
      out.push(room);
    };
    for (const r of pinnedRooms) pushUnique(r);
    for (const r of quickRecentRooms) pushUnique(r);
    return out;
  }, [pinnedRooms, quickRecentRooms]);
  probeTargetRoomsRef.current = probeTargetRooms;
  const probeTargetKey = probeTargetRooms.map((r) => r.id).join("|");
  const profilePopover = useAnimatedPresence(editingName, 170);
  const dragBanner = useAnimatedPresence(isDragActive, 170);
  const hasValidUsername = Boolean(sanitizeUsername(username));
  const isEditingDisplayName = renamingName || !hasValidUsername;
  const renameFieldPresence = useAnimatedPresence(isEditingDisplayName, 185);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const closeRenameField = () => {
    commitUsername();
    if (sanitizeUsername(useAppStore.getState().username)) {
      renameInputRef.current?.blur();
      setRenamingName(false);
    }
  };

  useEffect(() => {
    if (!editingName || !isEditingDisplayName) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus();
    const len = input.value.length;
    try {
      input.setSelectionRange(len, len);
    } catch {
      // ignore selection errors on non-selectable states
    }
  }, [editingName, isEditingDisplayName]);

  const probeRoomListOccupancy = async (
    targetRooms: readonly RecentRoomEntry[],
    force = false,
  ) => {
    if (!isDesktop() || targetRooms.length === 0 || probingPinnedRef.current) return;
    const now = Date.now();
    if (!force && (now < nextAllowedProbeAtRef.current || now - lastProbeAtRef.current < 30_000)) {
      return;
    }
    lastProbeAtRef.current = now;
    probingPinnedRef.current = true;
    try {
      const results = await probePinnedRooms(
        targetRooms.slice(0, 8).map((r) => ({
          id: r.id,
          serverHost: r.serverHost,
          roomName: r.roomName,
          literalRoom: r.literalRoom,
        })),
      );
      const anyOk = results.some((item) => item.ok);
      if (anyOk) {
        probeBackoffMsRef.current = 120_000;
        nextAllowedProbeAtRef.current = now + 120_000;
      } else {
        probeBackoffMsRef.current = Math.min(300_000, probeBackoffMsRef.current * 2);
        nextAllowedProbeAtRef.current = now + probeBackoffMsRef.current;
      }
      setOccupancyById((prev) => {
        const next = { ...prev };
        for (const item of results) {
          next[item.id] = item;
        }
        return next;
      });
    } catch {
      // Exponential backoff on probe failures (rate limit, quota, or offline)
      probeBackoffMsRef.current = Math.min(300_000, probeBackoffMsRef.current * 2);
      nextAllowedProbeAtRef.current = now + probeBackoffMsRef.current;
    } finally {
      probingPinnedRef.current = false;
    }
  };

  const refreshAllOccupancy = async (force = false) => {
    await probeRoomListOccupancy(probeTargetRoomsRef.current, force);
  };

  useEffect(() => {
    if (!isDesktop() || !probeTargetKey) return;
    void refreshAllOccupancy(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [probeTargetKey]);

  useEffect(() => {
    if (!isDesktop() || !probeTargetKey) return;
    const pollId = window.setInterval(() => {
      if (document.hidden || document.visibilityState !== "visible" || !document.hasFocus()) return;
      if (probeTargetRoomsRef.current.length === 0) return;
      if (Date.now() < nextAllowedProbeAtRef.current) return;
      void refreshAllOccupancy(false);
    }, 30_000);
    const onWake = () => {
      if (
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        probeTargetRoomsRef.current.length > 0 &&
        Date.now() - lastProbeAtRef.current >= 30_000
      ) {
        void refreshAllOccupancy(false);
      }
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.clearInterval(pollId);
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [probeTargetKey]);

  useEffect(() => {
    if (!isDesktop() || homeCardView !== "rooms" || quickRecentRooms.length === 0) return;
    void refreshAllOccupancy(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeCardView]);

  useEffect(() => {
    if (quickRecentRooms.length === 0 && homeCardView === "rooms") {
      setHomeCardView("home");
    } else if (!hasLocalTab && homeCardView === "local") {
      setHomeCardView("home");
    }
  }, [quickRecentRooms.length, hasLocalTab, homeCardView]);

  useLayoutEffect(() => {
    const el =
      effectiveCardView === "rooms"
        ? roomsPaneRef.current
        : effectiveCardView === "local"
          ? localPaneRef.current
          : homePaneRef.current;
    if (!el) return;
    const syncHeight = () => {
      const h = el.offsetHeight;
      if (h > 0) setCardBodyHeight(h);
    };
    syncHeight();
    let rafId: number | null = null;
    if (!cardHeightReady) {
      rafId = requestAnimationFrame(() => {
        setCardHeightReady(true);
      });
    }
    if (typeof ResizeObserver === "undefined") {
      return () => {
        if (rafId !== null) cancelAnimationFrame(rafId);
      };
    }
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [
    lobbyView,
    effectiveCardView,
    featuredPinnedRoom?.id,
    continueItems.length,
    quickRecentRooms.length,
    missingSeriesKey,
    cardHeightReady,
  ]);

  useEffect(() => {
    if (!isDesktop() || lobbyView !== "party" || recentRooms.length === 0) return;
    void refreshAllOccupancy(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lobbyView]);

  useEffect(() => {
    if (!isDesktop()) return;
    const paths = recentRooms
      .map((r) => r.lastFilePath)
      .filter((p): p is string => Boolean(p));
    if (paths.length === 0) return;
    let active = true;
    void checkLocalFilesExist(paths).then((existsList) => {
      if (!active) return;
      const map: Record<string, boolean> = {};
      paths.forEach((p, idx) => {
        map[p] = !existsList[idx];
      });
      setMissingFilePaths(map);
    });
    return () => {
      active = false;
    };
  }, [recentRooms]);

  useEffect(() => {
    if (!pendingDeepLinkPasswordRoomId) return;
    const targetRoom = recentRooms.find((r) => r.id === pendingDeepLinkPasswordRoomId);
    setPendingDeepLinkPasswordRoomId(null);
    if (!targetRoom) return;
    setServerEndpoint(targetRoom.serverHost);
    setStandardRoomName(targetRoom.literalRoom);
    setJoinInput(targetRoom.roomName);
    setPasswordRoomId(targetRoom.id);
    setRememberRoomPassword(Boolean(targetRoom.encryptedPassword));
    setPendingRecentHostOnly(Boolean(targetRoom.hostOnly));
    setLobbyView("party");
    setShowOptions(true);
    setError(isAr ? "أدخل كلمة مرور الغرفة للانضمام." : "Enter the room password to join.");
    const timer = window.setTimeout(() => {
      passwordInputRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [pendingDeepLinkPasswordRoomId, recentRooms, setPendingDeepLinkPasswordRoomId, setServerEndpoint, isAr]);

  useEffect(() => {
    if (settingsOpen || shortcutsOpen) {
      setEditingName(false);
      setAvatarStudioOpen(false);
      setHomeCardView("home");
    }
  }, [settingsOpen, shortcutsOpen]);

  useEffect(() => {
    if (lobbyView !== "entry") {
      setHomeCardView("home");
      setCardHeightReady(false);
    }
    if (lobbyView !== "party") {
      setShowPartyRecents(false);
    }
  }, [lobbyView]);

  useEffect(() => {
    if (homeCardView !== "rooms" && homeCardView !== "local") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setHomeCardView("home");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [homeCardView]);

  useEffect(() => {
    return () => {
      if (copyHandleTimerRef.current !== null) {
        window.clearTimeout(copyHandleTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!editingName) {
      setRenamingName(false);
      setCopiedMyHandle(false);
      return;
    }
    const onPointerDown = (e: MouseEvent) => {
      if (avatarStudioOpen || useConfirmStore.getState().pending) return;
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setEditingName(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (avatarStudioOpen || useConfirmStore.getState().pending) return;
      if (e.key === "Escape") {
        if (renamingName) {
          setRenamingName(false);
          return;
        }
        setEditingName(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [editingName, avatarStudioOpen, renamingName]);

  const handleCopyProfileHandle = () => {
    if (!myHandle) return;
    void navigator.clipboard?.writeText(myHandle).catch(() => undefined);
    playSoundCue("dmSent");
    setCopiedMyHandle(true);
    if (copyHandleTimerRef.current !== null) {
      window.clearTimeout(copyHandleTimerRef.current);
    }
    copyHandleTimerRef.current = window.setTimeout(() => {
      copyHandleTimerRef.current = null;
      setCopiedMyHandle(false);
    }, 1600);
  };

  useEffect(() => {
    if (lobbyView !== "party" || editingName || editingRoomId || settingsOpen || shortcutsOpen || friendsDrawerOpen || roomContextMenu || contextMenu) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (isTextEntryElement(e.target) && (e.target as HTMLInputElement).value) return;
      e.preventDefault();
      handleBackToEntry();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [lobbyView, editingName, editingRoomId, settingsOpen, shortcutsOpen, friendsDrawerOpen, roomContextMenu, contextMenu]);

  useEffect(() => {
    return () => {
      verifyCancelRef.current?.();
      verifyCancelRef.current = null;
      if (verifyTimerRef.current !== null) {
        window.clearTimeout(verifyTimerRef.current);
      }
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
      }
      if (roomCopyTimerRef.current !== null) {
        window.clearTimeout(roomCopyTimerRef.current);
      }
      if (passwordCopyTimerRef.current !== null) {
        window.clearTimeout(passwordCopyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isDesktop()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    const bindDrop = async () => {
      try {
        const win = getCurrentWebviewWindow();
        const fn = await win.onDragDropEvent(async (event) => {
          if (disposed) return;
          const payload = event.payload;
          if (payload.type === "enter" || payload.type === "over") {
            setIsDragActive(true);
            return;
          }
          if (payload.type === "leave") {
            setIsDragActive(false);
            return;
          }
          if (payload.type === "drop") {
            setIsDragActive(false);
            const dropped = payload.paths || [];
            if (dropped.length === 0) return;
            const scan = await scanMediaPaths(dropped);
            if (scan.items.length > 0) {
              const idx = Math.max(0, Math.min(scan.items.length - 1, scan.activeIndex));
              usePlaylistStore.getState().setPlaylist(scan.items, idx, scan.folderName);
              const target = scan.items[idx];
              setSelectedFile(target.path, target.fileName);
              enterRoom("", false);
            } else {
              setError(
                getLocale() === "ar"
                  ? "لم يُعثر على فيديو أو مجلد موسم قابل للتشغيل في العناصر المُفلتة."
                  : "No playable video or season folder found in dropped items.",
              );
            }
          }
        });
        if (disposed) fn();
        else unlisten = fn;
      } catch {
        // Ignore outside Tauri webview window
      }
    };

    void bindDrop();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enterRoom, setSelectedFile]);

  const ensureValidName = (): boolean => {
    const clean = sanitizeUsername(username);
    if (!clean) {
      setEditingName(true);
      setError(
        isAr
          ? "أدخل اسم العرض أولاً ليتعرّف عليك أصدقاؤك."
          : "Enter a display name first so friends recognize you.",
      );
      return false;
    }
    setError(null);
    return true;
  };

  const loadMediaForRecentRoom = async (room: RecentRoomEntry): Promise<boolean> => {
    return loadMediaForRecentRoomShared(room, seriesMap);
  };

  const [posterByItemId, setPosterByItemId] = useState<Record<string, string | null>>({});
  const [failedPosters, setFailedPosters] = useState<Record<string, boolean>>({});
  const continuePosterSig = continueItems
    .map((it) => `${it.id}::${it.kind}::${it.showTitle}`)
    .join("|");

  useEffect(() => {
    let active = true;
    if (!continuePosterSig) return;
    const seeded: Record<string, string | null> = {};
    for (const item of continueItems) {
      const cached = getCachedMediaPoster(item.showTitle, item.kind);
      if (cached !== undefined) {
        seeded[item.id] = cached;
      }
    }
    if (Object.keys(seeded).length > 0) {
      setPosterByItemId((prev) => ({ ...prev, ...seeded }));
    }

    void Promise.all(
      continueItems.map(async (item) => {
        const url = await fetchMediaPoster(item.showTitle, item.kind);
        return [item.id, url] as const;
      }),
    ).then((pairs) => {
      if (!active) return;
      setPosterByItemId((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [id, url] of pairs) {
          if (next[id] !== url) {
            next[id] = url;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    return () => {
      active = false;
    };
  }, [continuePosterSig]);

  const pinnedMediaLabel = featuredPinnedRoom
    ? getRecentRoomMediaLabel(
        featuredPinnedRoom,
        seriesMap,
        occupancyById[featuredPinnedRoom.id]?.activeMediaHint,
      )
    : null;
  const pinnedSeriesProgress = featuredPinnedRoom
    ? getRoomSeriesProgress(
        featuredPinnedRoom,
        seriesMap,
        pinnedMediaLabel,
        occupancyById[featuredPinnedRoom.id]?.activeMediaHint,
      )
    : null;
  const pinnedPosterTitle = pinnedSeriesProgress?.showTitle || pinnedMediaLabel || null;
  const pinnedPosterKind: "series" | "movie" = pinnedSeriesProgress ? "series" : "movie";
  const pinnedPosterKey =
    featuredPinnedRoom && pinnedPosterTitle
      ? `${featuredPinnedRoom.id}::${pinnedPosterKind}::${pinnedPosterTitle}`
      : "";
  const [pinnedPosterUrl, setPinnedPosterUrl] = useState<string | null>(null);
  const [pinnedPosterFailedKey, setPinnedPosterFailedKey] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!pinnedPosterKey || !pinnedPosterTitle) {
      setPinnedPosterUrl(null);
      return;
    }
    const cached = getCachedMediaPoster(pinnedPosterTitle, pinnedPosterKind);
    if (cached !== undefined) {
      setPinnedPosterUrl(cached);
    } else {
      setPinnedPosterUrl(null);
    }
    void fetchMediaPoster(pinnedPosterTitle, pinnedPosterKind).then((url) => {
      if (!active) return;
      setPinnedPosterUrl(url);
    });
    return () => {
      active = false;
    };
  }, [pinnedPosterKey, pinnedPosterTitle, pinnedPosterKind]);

  const [roomPosterByKey, setRoomPosterByKey] = useState<Record<string, string | null>>({});
  const [failedRoomPosterKeys, setFailedRoomPosterKeys] = useState<Record<string, boolean>>({});
  const roomPosterSpecs = sortedRecentRooms
    .map((room) => {
      const mediaLabel = getRecentRoomMediaLabel(
        room,
        seriesMap,
        occupancyById[room.id]?.activeMediaHint,
      );
      const seriesProgress = getRoomSeriesProgress(
        room,
        seriesMap,
        mediaLabel,
        occupancyById[room.id]?.activeMediaHint,
      );
      const title = seriesProgress?.showTitle || mediaLabel || null;
      if (!title) return null;
      const kind: "series" | "movie" = seriesProgress ? "series" : "movie";
      return {
        key: `${room.id}::${kind}::${title}`,
        title,
        kind,
      };
    })
    .filter((spec): spec is { key: string; title: string; kind: "series" | "movie" } => spec !== null);
  const roomPosterSig = roomPosterSpecs.map((s) => s.key).join("|");

  useEffect(() => {
    let active = true;
    if (!roomPosterSig) return;
    const seeded: Record<string, string | null> = {};
    for (const spec of roomPosterSpecs) {
      const cached = getCachedMediaPoster(spec.title, spec.kind);
      if (cached !== undefined) {
        seeded[spec.key] = cached;
      }
    }
    if (Object.keys(seeded).length > 0) {
      setRoomPosterByKey((prev) => ({ ...prev, ...seeded }));
    }
    void Promise.all(
      roomPosterSpecs.map(async (spec) => {
        const url = await fetchMediaPoster(spec.title, spec.kind);
        return [spec.key, url] as const;
      }),
    ).then((pairs) => {
      if (!active) return;
      setRoomPosterByKey((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [key, url] of pairs) {
          if (next[key] !== url) {
            next[key] = url;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomPosterSig]);

  const enterSeriesOrLinkedParty = async (
    linkedRoom: RecentRoomEntry | undefined,
    solo = false,
  ) => {
    if (solo || !linkedRoom) {
      enterRoom("", false, false);
      return;
    }
    if (!ensureValidName()) return;
    const hostOnly = Boolean(linkedRoom.hostOnly);
    setServerEndpoint(linkedRoom.serverHost);
    setStandardRoomName(linkedRoom.literalRoom);
    setJoinInput(linkedRoom.roomName);

    if (!linkedRoom.hasPassword) {
      setServerPassword("");
      setPasswordRoomId(null);
      setPendingRecentHostOnly(false);
      enterRoom(linkedRoom.roomName, linkedRoom.literalRoom, hostOnly);
      return;
    }

    const savedPass = await resolveSavedRoomPassword(linkedRoom);
    if (savedPass) {
      setServerPassword(savedPass);
      setPasswordRoomId(null);
      setPendingRecentHostOnly(false);
      enterRoom(linkedRoom.roomName, linkedRoom.literalRoom, hostOnly);
      return;
    }

    if (passwordRoomId !== linkedRoom.id || !serverPassword) {
      if (passwordRoomId !== linkedRoom.id) {
        setServerPassword("");
      }
      setPasswordRoomId(linkedRoom.id);
      setRememberRoomPassword(Boolean(linkedRoom.encryptedPassword));
      setPendingRecentHostOnly(hostOnly);
      setLobbyView("party");
      setShowOptions(true);
      setError(isAr ? "أدخل كلمة مرور الغرفة للانضمام." : "Enter the room password to join.");
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
      }
      focusTimerRef.current = window.setTimeout(() => {
        focusTimerRef.current = null;
        passwordInputRef.current?.focus();
      }, 80);
      return;
    }

    setPasswordRoomId(null);
    setPendingRecentHostOnly(false);
    enterRoom(linkedRoom.roomName, linkedRoom.literalRoom, hostOnly);
  };

  const handleContinueMovie = async (
    item: ContinueWatchingItem,
    options?: { solo?: boolean; startNewParty?: boolean },
  ) => {
    const resumeEntry = item.resumeEntry;
    if (!resumeEntry?.filePath || joiningMediaRef.current) return;
    if (options?.startNewParty && !ensureValidName()) return;
    const initiatesRoom = Boolean(options?.startNewParty || (!options?.solo && item.linkedRoom));
    const releaseRoomGuard = initiatesRoom ? roomTransitionGuard.tryAcquire() : null;
    if (initiatesRoom && !releaseRoomGuard) return;
    joiningMediaRef.current = true;
    setError(null);
    try {
      const existsList = await checkLocalFilesExist([resumeEntry.filePath]);
      if (isDesktop() && !existsList[0]) {
        if (item.resumeKey) {
          removeResumePosition(item.resumeKey);
        }
        setError(
          isAr ? "تم نقل ملف الفيلم أو حذفه." : "That movie file was moved or deleted.",
        );
        return;
      }
      const scan = await scanMediaPaths([resumeEntry.filePath]);
      if (scan.items.length > 0) {
        const idx = Math.max(0, Math.min(scan.items.length - 1, scan.activeIndex));
        usePlaylistStore.getState().setPlaylist(scan.items, idx, scan.folderName);
        const target = scan.items[idx];
        setSelectedFile(target.path, target.fileName);
      } else {
        usePlaylistStore.getState().clearPlaylist();
        setSelectedFile(
          resumeEntry.filePath,
          resumeEntry.fileName || getFileDisplayName(resumeEntry.filePath),
        );
      }
      if (options?.startNewParty) {
        const newCode = generateRoomCode();
        setServerPassword("");
        setStandardRoomName(false);
        setPasswordRoomId(null);
        setPendingRecentHostOnly(false);
        enterRoom(newCode, false, false, true);
        return;
      }
      await enterSeriesOrLinkedParty(item.linkedRoom, Boolean(options?.solo));
    } catch {
      setError(isAr ? "تعذّر فتح ملف الفيلم." : "Could not open movie file.");
    } finally {
      joiningMediaRef.current = false;
      releaseRoomGuard?.();
    }
  };

  const handleContinueSeries = async (
    entry: SeriesProgressEntry,
    options?: { solo?: boolean; startNewParty?: boolean; linkedRoom?: RecentRoomEntry },
  ) => {
    if (joiningMediaRef.current) return;
    if (options?.startNewParty && !ensureValidName()) return;
    const linkedRoom =
      options?.linkedRoom ??
      useRecentRoomsStore.getState().rooms.find((r) => r.seriesKey === entry.seriesKey);
    const initiatesRoom = Boolean(options?.startNewParty || (!options?.solo && linkedRoom));
    const releaseRoomGuard = initiatesRoom ? roomTransitionGuard.tryAcquire() : null;
    if (initiatesRoom && !releaseRoomGuard) return;
    joiningMediaRef.current = true;
    setError(null);
    setMissingSeriesKey(null);
    try {
      const scan = await scanMediaPaths([entry.folderPath]);
      if (scan.items.length === 0) {
        setMissingSeriesKey(entry.seriesKey);
        return;
      }
      const idx = pickInitialSeriesIndex(scan.items, entry);
      usePlaylistStore.getState().setPlaylist(scan.items, idx, scan.folderName || entry.folderName);
      const target = scan.items[idx];
      setSelectedFile(target.path, target.fileName);
      if (options?.startNewParty) {
        const newCode = generateRoomCode();
        setServerPassword("");
        setStandardRoomName(false);
        setPasswordRoomId(null);
        setPendingRecentHostOnly(false);
        enterRoom(newCode, false, false, true);
        return;
      }
      await enterSeriesOrLinkedParty(linkedRoom, Boolean(options?.solo));
    } catch {
      setMissingSeriesKey(entry.seriesKey);
    } finally {
      joiningMediaRef.current = false;
      releaseRoomGuard?.();
    }
  };

  const handleLocateSeriesFolder = async (entry: SeriesProgressEntry) => {
    if (!isDesktop() || joiningMediaRef.current) return;
    joiningMediaRef.current = true;
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: isAr ? `تحديد موقع "${entry.folderName}"` : `Locate "${entry.folderName}"`,
      });
      const dir = typeof picked === "string" ? picked : null;
      if (!dir) return;
      const scan = await scanMediaPaths([dir]);
      if (scan.items.length === 0) {
        setError(
          isAr ? "لم يُعثر على ملفات فيديو في هذا المجلد." : "No video files found in that folder.",
        );
        return;
      }
      const prevLinkedRoom = recentRooms.find((r) => r.seriesKey === entry.seriesKey);
      const newKey = relocateSeriesFolder(entry.seriesKey, dir, scan.folderName || entry.folderName);
      if (prevLinkedRoom && newKey) {
        setRecentRoomSeriesKey(prevLinkedRoom.id, newKey);
      }
      const updated = newKey ? useSeriesProgressStore.getState().getSeries(newKey) : entry;
      setMissingSeriesKey(null);
      const idx = pickInitialSeriesIndex(scan.items, updated);
      usePlaylistStore.getState().setPlaylist(scan.items, idx, scan.folderName || entry.folderName);
      const target = scan.items[idx];
      setSelectedFile(target.path, target.fileName);
      const linkedRoom = newKey
        ? useRecentRoomsStore.getState().rooms.find((r) => r.seriesKey === newKey)
        : prevLinkedRoom;
      if (linkedRoom) {
        const releaseRoomGuard = roomTransitionGuard.tryAcquire();
        if (!releaseRoomGuard) return;
        try {
          await enterSeriesOrLinkedParty(linkedRoom, false);
        } finally {
          releaseRoomGuard();
        }
      } else {
        await enterSeriesOrLinkedParty(undefined, false);
      }
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      joiningMediaRef.current = false;
    }
  };

  const handleOpenMediaSolo = async () => {
    if (openingMedia) return;
    setError(null);
    if (!isDesktop()) {
      usePlaylistStore.getState().clearPlaylist();
      setSelectedFile(
        "C:\\Movies\\Cinema.Showcase.2026.2160p.HDR.mkv",
        "Cinema.Showcase.2026.2160p.HDR.mkv",
      );
      usePlayerStore.getState().setLoaded(true);
      usePlayerStore.getState().setPaused(false);
      enterRoom("", false);
      return;
    }
    setOpeningMedia(true);
    try {
      const chosen = await open({
        multiple: true,
        title: isAr ? "فتح ملفات وسائط" : "Open Media File(s)",
        filters: [
          {
            name: isAr ? "ملفات فيديو" : "Video Files",
            extensions: [
              "mkv",
              "mp4",
              "ts",
              "m2ts",
              "avi",
              "webm",
              "flv",
              "wmv",
              "ogv",
              "3gp",
              "mov",
              "m4v",
              "mpg",
              "mpeg",
              "vob",
              "*",
            ],
          },
        ],
      });
      const picked = Array.isArray(chosen)
        ? chosen
        : typeof chosen === "string" && chosen
          ? [chosen]
          : [];
      if (picked.length === 0) {
        return;
      }
      try {
        const scan = await scanMediaPaths(picked);
        if (scan.items.length > 0) {
          const idx = Math.max(0, Math.min(scan.items.length - 1, scan.activeIndex));
          usePlaylistStore.getState().setPlaylist(scan.items, idx, scan.folderName);
          const target = scan.items[idx];
          setSelectedFile(target.path, target.fileName);
        } else {
          usePlaylistStore.getState().clearPlaylist();
          setSelectedFile(picked[0], getFileDisplayName(picked[0]));
        }
      } catch {
        usePlaylistStore.getState().clearPlaylist();
        setSelectedFile(picked[0], getFileDisplayName(picked[0]));
      }
      enterRoom("", false, false);
    } catch (err) {
      setError(formatUserError(err, isAr ? "تعذّر فتح ملف الوسائط." : "Could not open media file."));
    } finally {
      setOpeningMedia(false);
    }
  };

  const handleGenerateRoomPassword = async () => {
    const pw = generateSecurePassword(16);
    setServerPassword(pw);
    if (error) setError(null);
    try {
      await navigator.clipboard.writeText(pw);
      playSoundCue("codeCopied");
      setCopiedGeneratedPassword(true);
      if (passwordCopyTimerRef.current !== null) {
        window.clearTimeout(passwordCopyTimerRef.current);
      }
      passwordCopyTimerRef.current = window.setTimeout(() => {
        passwordCopyTimerRef.current = null;
        setCopiedGeneratedPassword(false);
      }, 1600);
    } catch {
      // Clipboard may be restricted outside secure focus
    }
  };

  const handleCopyRoomInvite = async (room: RecentRoomEntry) => {
    try {
      const text = formatInviteClipboardText(room.roomName, room.literalRoom, room.serverHost);
      await navigator.clipboard.writeText(text);
      setCopiedRoomId(room.id);
      playSoundCue("codeCopied");
      if (roomCopyTimerRef.current !== null) {
        window.clearTimeout(roomCopyTimerRef.current);
      }
      roomCopyTimerRef.current = window.setTimeout(() => {
        roomCopyTimerRef.current = null;
        setCopiedRoomId((prev) => (prev === room.id ? null : prev));
      }, 1600);
    } catch {
      // Clipboard may be restricted outside secure focus
    }
  };

  const startAutoVerifyOtp = (sixDigits: string, release: () => void) => {
    const cleaned = sixDigits.replace(/\D/g, "").slice(0, 6);
    if (cleaned.length !== 6) {
      release();
      return;
    }
    setError(null);
    setVerifyingJoin(true);
    playSoundCue("codeCopied");
    if (verifyTimerRef.current !== null) {
      window.clearTimeout(verifyTimerRef.current);
      verifyTimerRef.current = null;
    }
    let cancelled = false;
    verifyCancelRef.current = () => {
      cancelled = true;
      if (verifyTimerRef.current !== null) {
        window.clearTimeout(verifyTimerRef.current);
        verifyTimerRef.current = null;
      }
      setVerifyingJoin(false);
      release();
    };
    verifyTimerRef.current = window.setTimeout(() => {
      verifyTimerRef.current = null;
      void (async () => {
        try {
          const check = await verifyRoomExistsBeforeJoin(
            cleaned,
            serverEndpoint || DEFAULT_ENDPOINT,
            false,
          );
          if (cancelled) return;
          if (!check.exists) {
            setError(check.errorMessage ?? (isAr ? "الغرفة غير موجودة." : "Room not found."));
            return;
          }
          enterRoom(cleaned, false, false);
        } catch (err) {
          if (!cancelled) {
            setError(
              formatUserError(err, isAr ? "تعذّر التحقق من الغرفة." : "Could not verify room."),
            );
          }
        } finally {
          verifyCancelRef.current = null;
          setVerifyingJoin(false);
          release();
        }
      })();
    }, 220);
  };

  const handleAutoVerifyOtp = (sixDigits: string) => {
    const cleaned = sixDigits.replace(/\D/g, "").slice(0, 6);
    if (cleaned.length !== 6) return;
    if (!ensureValidName()) return;
    const release = roomTransitionGuard.tryAcquire();
    if (!release) return;
    startAutoVerifyOtp(cleaned, release);
  };

  const handlePasteJoin = async () => {
    const release = roomTransitionGuard.tryAcquire();
    if (!release) return;
    let transferred = false;
    try {
      const clip = await readClipboardText();
      if (!clip) return;
      const invite = parseInviteLink(clip);
      if (invite) {
        if (!ensureValidName()) return;
        setError(null);
        playSoundCue("codeCopied");
        await applyDeepLinkInvite(invite, { guardHeld: true });
        return;
      }
      if (standardRoomName) {
        setJoinInput(sanitizeRoomCodeInput(clip, true));
        if (error) setError(null);
        return;
      }
      const digits = normalizeAsciiDigits(clip).replace(/\D/g, "").slice(0, 6);
      if (!digits) {
        setError(
          isAr
            ? "النص المنسوخ لا يحتوي على كود غرفة من 6 أرقام أو رابط دعوة."
            : "Clipboard does not contain a 6-digit room code or invite link.",
        );
        return;
      }
      setJoinInput(digits);
      if (error) setError(null);
      if (digits.length === 6 && ensureValidName()) {
        transferred = true;
        startAutoVerifyOtp(digits, release);
      }
    } catch {
      // Ignore clipboard read error
    } finally {
      if (!transferred) {
        release();
      }
    }
  };

  const handleBackToEntry = () => {
    verifyCancelRef.current?.();
    verifyCancelRef.current = null;
    if (verifyTimerRef.current !== null) {
      window.clearTimeout(verifyTimerRef.current);
      verifyTimerRef.current = null;
    }
    setVerifyingJoin(false);
    if (passwordRoomId) {
      setPasswordRoomId(null);
      setPendingRecentHostOnly(false);
      setServerPassword("");
      usePlaylistStore.getState().clearPlaylist();
      setSelectedFile(null, null);
    }
    setShowRoomPassword(false);
    setEditingRoomId(null);
    setLobbyView("entry");
    setError(null);
  };

  const handleCreateRoom = () => {
    roomTransitionGuard.runSync(() => {
      if (!ensureValidName()) return;
      try {
        const text = formatInviteClipboardText(draftRoomCode, false, serverEndpoint);
        void navigator.clipboard
          ?.writeText(text)
          .then(() => {
            useNotificationStore
              .getState()
              .push(
                "info",
                isAr
                  ? "تم إنشاء الغرفة ونسخ رابط الدعوة"
                  : "Room created — invite link copied",
              );
          })
          .catch(() => undefined);
      } catch {
        // ignore
      }
      usePlaylistStore.getState().clearQueue();
      if (!useAppStore.getState().selectedFilePath) {
        usePlaylistStore.getState().clearPlaylist();
      }
      enterRoom(draftRoomCode, false, hostOnlyCreate, true);
    });
  };

  const handleJoinRoom = async (e: FormEvent) => {
    e.preventDefault();
    if (!ensureValidName()) return;
    const cleaned = sanitizeRoomCodeInput(joinInput, standardRoomName);
    if (cleaned.length < (standardRoomName ? 1 : 6)) {
      setError(
        standardRoomName
          ? isAr
            ? "أدخل اسم غرفة Syncplay بالضبط للانضمام."
            : "Enter the exact Syncplay room name to join."
          : isAr
            ? "أدخل جميع الأرقام الستة لرمز غرفة صديقك."
            : "Enter all 6 digits of your friend's room code.",
      );
      return;
    }
    await roomTransitionGuard.run(async () => {
      const pendingRoom = passwordRoomId
        ? recentRooms.find((r) => r.id === passwordRoomId)
        : undefined;
      const hostOnly = Boolean(passwordRoomId && pendingRecentHostOnly);
      setPasswordRoomId(null);
      setPendingRecentHostOnly(false);
      if (pendingRoom) {
        if (rememberRoomPassword && serverPassword) {
          try {
            const encrypted = await dpapiProtectSecret(serverPassword);
            if (encrypted) {
              setRecentRoomEncryptedPassword(pendingRoom.id, encrypted);
            }
          } catch {
            // Ignore DPAPI failure; password still works for current session
          }
        } else if (!rememberRoomPassword && pendingRoom.encryptedPassword) {
          setRecentRoomEncryptedPassword(pendingRoom.id, undefined);
        }
        if (!useAppStore.getState().selectedFilePath) {
          const loaded = await loadMediaForRecentRoom(pendingRoom);
          if (!loaded) {
            usePlaylistStore.getState().clearPlaylist();
            setSelectedFile(null, null);
          }
        }
      }
      if (!standardRoomName && !pendingRoom) {
        setVerifyingJoin(true);
        setError(null);
        try {
          const check = await verifyRoomExistsBeforeJoin(
            cleaned,
            serverEndpoint || DEFAULT_ENDPOINT,
            false,
          );
          if (!check.exists) {
            setError(check.errorMessage ?? (isAr ? "الغرفة غير موجودة." : "Room not found."));
            return;
          }
        } finally {
          setVerifyingJoin(false);
        }
      }
      const nextPassword = resolveJoinPasswordForHomeJoin({
        hasPendingRoom: Boolean(pendingRoom),
        showOptions,
        serverPassword,
      });
      if (nextPassword !== serverPassword) {
        setServerPassword(nextPassword);
      }
      enterRoom(cleaned, standardRoomName, hostOnly);
    });
  };

  const handleJoinRecentRoom = async (room: RecentRoomEntry) => {
    if (!ensureValidName()) return;
    await roomTransitionGuard.run(async () => {
      setError(null);
      setServerEndpoint(room.serverHost);
      setStandardRoomName(room.literalRoom);
      setJoinInput(room.roomName);
      const hostOnly = Boolean(room.hostOnly);

      const safeLoadMedia = async (): Promise<boolean> => {
        try {
          return await loadMediaForRecentRoom(room);
        } catch {
          return false;
        }
      };

      if (!room.hasPassword) {
        setServerPassword("");
        setPasswordRoomId(null);
        setPendingRecentHostOnly(false);
        const loaded = await safeLoadMedia();
        if (!loaded) {
          usePlaylistStore.getState().clearPlaylist();
          setSelectedFile(null, null);
        }
        enterRoom(room.roomName, room.literalRoom, hostOnly);
        return;
      }

      const savedPass = await resolveSavedRoomPassword(room);
      if (savedPass) {
        setServerPassword(savedPass);
        setPasswordRoomId(null);
        setPendingRecentHostOnly(false);
        const loaded = await safeLoadMedia();
        if (!loaded) {
          usePlaylistStore.getState().clearPlaylist();
          setSelectedFile(null, null);
        }
        enterRoom(room.roomName, room.literalRoom, hostOnly);
        return;
      }

      if (passwordRoomId !== room.id || !serverPassword) {
        if (passwordRoomId !== room.id) {
          setServerPassword("");
        }
        setPasswordRoomId(room.id);
        setRememberRoomPassword(Boolean(room.encryptedPassword));
        setPendingRecentHostOnly(hostOnly);
        setLobbyView("party");
        setShowOptions(true);
        setError(isAr ? "أدخل كلمة مرور الغرفة للانضمام." : "Enter the room password to join.");
        if (focusTimerRef.current !== null) {
          window.clearTimeout(focusTimerRef.current);
        }
        focusTimerRef.current = window.setTimeout(() => {
          focusTimerRef.current = null;
          passwordInputRef.current?.focus();
        }, 80);
        return;
      }

      setPasswordRoomId(null);
      setPendingRecentHostOnly(false);
      if (rememberRoomPassword && serverPassword) {
        try {
          const encrypted = await dpapiProtectSecret(serverPassword);
          if (encrypted) {
            setRecentRoomEncryptedPassword(room.id, encrypted);
          }
        } catch {
          // Ignore DPAPI failure; password still works for current session
        }
      } else if (!rememberRoomPassword && room.encryptedPassword) {
        setRecentRoomEncryptedPassword(room.id, undefined);
      }
      if (!useAppStore.getState().selectedFilePath) {
        const loaded = await safeLoadMedia();
        if (!loaded) {
          usePlaylistStore.getState().clearPlaylist();
          setSelectedFile(null, null);
        }
      }
      enterRoom(room.roomName, room.literalRoom, hostOnly);
    });
  };

  const handleOpenFolderSolo = async () => {
    if (openingMedia) return;
    setError(null);
    if (!isDesktop()) {
      await handleOpenMediaSolo();
      return;
    }
    setOpeningMedia(true);
    try {
      const chosen = await open({
        directory: true,
        multiple: false,
        title: isAr ? "اختر مجلد الموسم" : "Choose Season Folder",
      });
      if (typeof chosen !== "string" || !chosen) return;
      const scan = await scanMediaPaths([chosen]);
      if (scan.items.length > 0) {
        let idx = Math.max(0, Math.min(scan.items.length - 1, scan.activeIndex));
        if (useAppStore.getState().trackWatchedEpisodes) {
          const folderPath = extractParentFolderPath(scan.items[0].path);
          const saved = folderPath
            ? useSeriesProgressStore.getState().getSeries(buildSeriesKey(folderPath))
            : null;
          if (saved) {
            idx = pickInitialSeriesIndex(scan.items, saved);
          }
        }
        usePlaylistStore.getState().setPlaylist(scan.items, idx, scan.folderName);
        const target = scan.items[idx];
        setSelectedFile(target.path, target.fileName);
        enterRoom("", false, false);
      } else {
        setError(
          isAr
            ? "لم يُعثر على ملفات فيديو قابلة للتشغيل داخل المجلد المحدد."
            : "No playable video files found inside the selected folder.",
        );
      }
    } catch (err) {
      setError(
        formatUserError(err, isAr ? "تعذّر فتح مجلد الموسم." : "Could not open season folder."),
      );
    } finally {
      setOpeningMedia(false);
    }
  };

  const hasJoinCode = joinInput.trim().length > 0;

  const lobbyContextEntries: ContextMenuEntry[] = [
    {
      type: "label",
      id: "lobby-lbl-watch",
      text: isAr ? "بدء سريع" : "Quick Start",
    },
    {
      id: "open-media",
      label: isAr ? "فتح ملفات وسائط…" : "Open Media File(s)…",
      icon: <MenuMediaDiscIcon size={14} className="text-accent-soft" />,
      accent: true,
      onSelect: () => void handleOpenMediaSolo(),
    },
    {
      id: "open-folder",
      label: isAr ? "اختر مجلد الموسم…" : "Choose Season Folder…",
      icon: <PlayerEpisodesIcon size={14} />,
      onSelect: () => void handleOpenFolderSolo(),
    },
    {
      id: "party-view",
      label:
        lobbyView === "party"
          ? isAr
            ? "العودة إلى الرئيسية"
            : "Back to Main Lobby"
          : isAr
            ? "بدء أو انضمام لجلسة"
            : "Start or Join Watch Party",
      icon: <WatchPartyIcon bare size={14} />,
      onSelect: () => setLobbyView(lobbyView === "party" ? "entry" : "party"),
    },
    { type: "divider", id: "lobby-div" },
    {
      type: "label",
      id: "lobby-lbl-app",
      text: isAr ? "النظام" : "System",
    },
    {
      id: "edit-profile",
      label: isAr ? "تعديل الملف الشخصي" : "Edit Profile & Avatar",
      icon: <AppEditIcon size={14} />,
      onSelect: () => setEditingName(true),
    },
    {
      type: "submenu",
      id: "lobby-sub-prefs",
      label: isAr ? "الإعدادات والمساعدة" : "Settings & Help",
      icon: <PlayerSettingsIcon size={14} />,
      children: [
        {
          id: "preferences",
          label: isAr ? "التفضيلات…" : "Preferences…",
          icon: <AppSparkleIcon size={14} className="text-accent-soft" />,
          onSelect: () => openSettings("prefs"),
        },
        {
          id: "check-updates",
          label: isAr ? "التحقق من التحديثات…" : "Check for Updates…",
          icon: <AppDownloadIcon size={14} />,
          onSelect: () => openSettings("updates"),
        },
        {
          id: "shortcuts",
          label: isAr ? "اختصارات لوحة المفاتيح…" : "Keyboard Shortcuts…",
          shortcut: "?",
          icon: <AppKeyboardIcon size={14} />,
          onSelect: openShortcuts,
        },
      ],
    },
  ];

  const roomContextEntries: ContextMenuEntry[] = roomContextMenu
    ? (() => {
        const targetRoom = roomContextMenu.room;
        const targetLabel =
          targetRoom.nickname ||
          (targetRoom.literalRoom
            ? targetRoom.roomName
            : formatRoomCodeDisplay(targetRoom.roomName));
        const entries: ContextMenuEntry[] = [
          {
            type: "label",
            id: "room-ctx-title",
            text: targetLabel,
          },
          {
            id: "room-join",
            label: isAr ? "انضمام للغرفة" : "Join Room",
            accent: true,
            icon: <WatchPartyIcon bare size={14} />,
            onSelect: () => void handleJoinRecentRoom(targetRoom),
          },
          {
            id: "room-copy",
            label: isAr ? "نسخ رمز الغرفة" : "Copy Room Code",
            icon: <RoomCodeCopyIcon size={14} />,
            onSelect: () => void handleCopyRoomInvite(targetRoom),
          },
          {
            id: "room-pin",
            label: targetRoom.pinned
              ? isAr
                ? "إلغاء تثبيت الغرفة"
                : "Unpin Room"
              : isAr
                ? "تثبيت الغرفة"
                : "Pin Room",
            icon: <RoomPinIcon size={14} pinned={Boolean(targetRoom.pinned)} />,
            onSelect: () => togglePinRecentRoom(targetRoom.id),
          },
          {
            id: "room-rename",
            label: isAr ? "إعادة تسمية الغرفة…" : "Rename Room…",
            icon: <AppEditIcon size={14} />,
            onSelect: () => {
              setEditingRoomId(targetRoom.id);
              setEditingRoomNickname(targetRoom.nickname ?? "");
              if (lobbyView === "entry" && effectiveCardView !== "rooms") {
                setHomeCardView("rooms");
              }
            },
          },
          { type: "divider", id: "room-ctx-div" },
          {
            id: "room-remove",
            label: isAr ? "إزالة من الرئيسية" : "Remove from Home",
            danger: true,
            icon: <RoomDeleteIcon size={14} />,
            onSelect: () => removeRecentRoom(targetRoom.id),
          },
        ];
        if (recentRooms.length > 1) {
          entries.push({
            id: "room-clear-all",
            label: isAr ? "مسح جميع الغرف" : "Clear All Rooms",
            danger: true,
            icon: <RoomDeleteIcon size={14} />,
            onSelect: () => {
              void requestConfirm({
                title: isAr ? "مسح جميع الغرف" : "Clear All Rooms",
                message: isAr
                  ? "سيتم حذف جميع الغرف الأخيرة والمثبتة والأسماء المستعارة وكلمات المرور المحفوظة من الشاشة الرئيسية."
                  : "This will remove all recent and pinned rooms, nicknames, and saved passwords from Home.",
                confirmLabel: isAr ? "مسح الكل" : "Clear All",
                cancelLabel: isAr ? "إلغاء" : "Cancel",
                tone: "danger",
              }).then((ok) => {
                if (ok) clearAllRecentRooms();
              });
            },
          });
        }
        return entries;
      })()
    : [];

  const getRoomDisplayFields = (room: RecentRoomEntry) => {
    const occ = occupancyById[room.id];
    const hasPeople = Boolean(occ?.ok && occ.onlineCount > 0);
    const occTooltip = hasPeople
      ? hideParticipants
        ? isAr
          ? `${occ.onlineCount} متصل الآن`
          : `${occ.onlineCount} ${occ.onlineCount === 1 ? "person" : "people"} live`
        : `${occ.usernamesPreview.join(", ")}${occ.activeMediaHint ? ` · ${occ.activeMediaHint}` : ""}`
      : undefined;
    const isCustomHost =
      normalizeRecentServerHost(room.serverHost).toLowerCase() !==
      normalizeRecentServerHost(DEFAULT_ENDPOINT).toLowerCase();
    const codeLabel = room.literalRoom
      ? room.roomName
      : formatRoomCodeDisplay(room.roomName);
    const mediaLabel = getRecentRoomMediaLabel(room, seriesMap, occ?.activeMediaHint);
    const roomLabel = room.nickname || codeLabel;
    const seriesProgress = getRoomSeriesProgress(
      room,
      seriesMap,
      mediaLabel,
      occ?.activeMediaHint,
    );
    const metaParts: string[] = [];
    if (mediaLabel) metaParts.push(mediaLabel);
    if (isCustomHost) metaParts.push(formatServerDisplayName(room.serverHost));
    const subLabel = metaParts.join(" · ") || null;
    const seriesHostLabel = isCustomHost ? formatServerDisplayName(room.serverHost) : null;
    const clickTitle =
      occTooltip ??
      (room.lastFilePath
        ? isAr
          ? `فتح ${getFileDisplayName(room.lastFilePath)}`
          : `Open ${getFileDisplayName(room.lastFilePath)}`
        : isAr
          ? `انضمام إلى ${roomLabel}`
          : `Join ${roomLabel}`);
    return {
      occ,
      hasPeople,
      codeLabel,
      mediaLabel,
      roomLabel,
      seriesProgress,
      subLabel,
      seriesHostLabel,
      clickTitle,
    };
  };

  const renderPinnedRoomSpotlight = (room: RecentRoomEntry) => {
    const {
      occ,
      hasPeople,
      codeLabel,
      roomLabel,
      seriesProgress,
      subLabel,
      seriesHostLabel,
    } = getRoomDisplayFields(room);

    const isCopied = copiedRoomId === room.id;
    const activePosterUrl =
      room.id === featuredPinnedRoom?.id &&
      pinnedPosterUrl &&
      pinnedPosterFailedKey !== pinnedPosterKey
        ? pinnedPosterUrl
        : null;

    const episodeInline = seriesProgress
      ? seriesProgress.currentEp !== null
        ? seriesProgress.season !== null
          ? isAr
            ? `م${seriesProgress.season} ح${seriesProgress.currentEp}`
            : `S${seriesProgress.season} E${seriesProgress.currentEp}`
          : isAr
            ? `ح ${seriesProgress.currentEp}`
            : `Ep ${seriesProgress.currentEp}`
        : seriesProgress.compactCounterText || null
      : null;

    const livePeers = resolveOccupancyPeers(occ);
    const totalLive = occ?.onlineCount ?? 0;
    const visiblePeers = livePeers.slice(0, 3);
    const hiddenPeers = livePeers.slice(3);
    const overflowPeers = Math.max(0, totalLive - visiblePeers.length);
    const overflowLabel =
      hiddenPeers.length > 0
        ? `${hiddenPeers.slice(0, 4).map((p) => p.username).join(", ")}${
            overflowPeers > 4 ? ` +${overflowPeers - 4}` : ""
          }`
        : isAr
          ? `${overflowPeers} آخرين يشاهدون`
          : `${overflowPeers} more watching`;

    return (
      <div key={room.id} className="p-3 pt-2.5">
        <div
          role="button"
          tabIndex={0}
          onClick={() => void handleJoinRecentRoom(room)}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              void handleJoinRecentRoom(room);
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setContextMenu(null);
            setRoomContextMenu({ x: e.clientX, y: e.clientY, room });
          }}
          className="ep-pinned-spotlight group relative overflow-hidden rounded-[12px] p-3 text-start cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30"
        >
          {activePosterUrl && (
            <div
              className="pointer-events-none absolute inset-0 overflow-hidden"
              aria-hidden="true"
            >
              <img
                src={activePosterUrl}
                alt=""
                className="w-full h-full object-cover scale-125 blur-2xl opacity-[0.12] saturate-140"
              />
              <div className="ep-pinned-poster-scrim absolute inset-0" />
            </div>
          )}

          <div className="relative z-[1] flex items-center gap-3.5">
            {activePosterUrl ? (
              <img
                src={activePosterUrl}
                alt=""
                onError={() => {
                  if (pinnedPosterKey) setPinnedPosterFailedKey(pinnedPosterKey);
                }}
                className="w-[54px] h-[76px] rounded-[8px] object-cover bg-white/[0.06] ring-1 ring-white/[0.12] shadow-[0_8px_20px_-4px_rgba(0,0,0,0.60)] shrink-0"
              />
            ) : (
              <div className="ep-room-poster-fallback w-[54px] h-[76px] rounded-[8px] flex items-center justify-center shrink-0">
                {hasRoomNameEmoji(room.nickname) ? (
                  <RoomNameEmoji name={room.nickname} size={28} />
                ) : (
                  <WatchPartyIcon bare size={20} className="text-white/40" />
                )}
              </div>
            )}

            <div className="flex-1 min-w-0 min-h-[76px] flex flex-col justify-between">
              {/* Top line: Room Title + fixed Copy & Unpin actions */}
              <div className="flex items-center justify-between gap-2 min-w-0">
                <div className="flex-1 min-w-0 flex items-center gap-1.5">
                  <bdi
                    dir="auto"
                    className={`truncate text-[15px] font-semibold tracking-[-0.015em] text-white leading-snug ${
                      !room.nickname ? "font-mono num tracking-[0.04em]" : ""
                    }`}
                  >
                    {roomLabel}
                  </bdi>
                  {room.hasPassword && (
                    <AppLockIcon
                      size={10.5}
                      className="text-white/40 shrink-0"
                      aria-label={
                        room.encryptedPassword
                          ? isAr
                            ? "كلمة المرور محفوظة على هذا الجهاز"
                            : "Password saved on this PC"
                          : isAr
                            ? "محمية بكلمة مرور"
                            : "Password protected"
                      }
                    />
                  )}
                </div>

                <div
                  onClick={(e) => e.stopPropagation()}
                  className="flex items-center gap-1 shrink-0"
                >
                  <GlassHoverTip
                    label={
                      isCopied
                        ? isAr
                          ? "تم نسخ رمز الغرفة"
                          : "Room code copied"
                        : isAr
                          ? `نسخ الرمز · ${codeLabel}`
                          : `Copy code · ${codeLabel}`
                    }
                  >
                    <button
                      type="button"
                      aria-label={
                        isCopied
                          ? isAr
                            ? "تم نسخ رمز الغرفة"
                            : "Room code copied"
                          : isAr
                            ? `نسخ رمز الغرفة (${codeLabel})`
                            : `Copy room code (${codeLabel})`
                      }
                      onClick={() => void handleCopyRoomInvite(room)}
                      className={`ep-press h-6 w-6 rounded-[7px] inline-flex items-center justify-center cursor-pointer shrink-0 ${
                        isCopied
                          ? "text-emerald-300 bg-emerald-400/12"
                          : "text-white/48 hover:text-white hover:bg-white/[0.08]"
                      }`}
                    >
                      <RoomCodeCopyIcon size={12.5} copied={isCopied} />
                    </button>
                  </GlassHoverTip>
                  <GlassHoverTip label={isAr ? "إلغاء تثبيت الغرفة" : "Unpin room"}>
                    <button
                      type="button"
                      aria-label={isAr ? "إلغاء تثبيت الغرفة" : "Unpin room"}
                      onClick={() => togglePinRecentRoom(room.id)}
                      className="ep-press ep-pinned-pill h-6 w-6 rounded-[7px] inline-flex items-center justify-center text-amber-300/90 hover:text-amber-200 cursor-pointer shrink-0"
                    >
                      <span
                        key={room.pinned ? "pinned" : "unpinned"}
                        className="ep-pin-pop inline-flex items-center justify-center"
                      >
                        <RoomPinIcon size={11.5} pinned />
                      </span>
                    </button>
                  </GlassHoverTip>
                </div>
              </div>

              {/* Middle line: Full-width Apple-style Show · S2 E18 */}
              <div className="min-w-0">
                {seriesProgress ? (
                  <div dir="auto" className="text-[12.5px] leading-snug line-clamp-2 rtl:text-right">
                    <span className="font-medium text-white/84">
                      {seriesHostLabel
                        ? `${seriesProgress.showTitle} · ${seriesHostLabel}`
                        : seriesProgress.showTitle}
                    </span>
                    {episodeInline && (
                      <span className="whitespace-nowrap text-white/46 font-medium num">
                        {` · ${episodeInline}`}
                      </span>
                    )}
                  </div>
                ) : subLabel ? (
                  <div dir="auto" className="text-[12.5px] leading-snug text-white/68 line-clamp-2 rtl:text-right">
                    {subLabel}
                  </div>
                ) : (
                  <div className="text-[12px] text-white/44 truncate">
                    {room.nickname ? (
                      <span className="font-mono num tracking-[0.04em]">{codeLabel}</span>
                    ) : isAr ? (
                      "غرفة مثبّتة"
                    ) : (
                      "Pinned room"
                    )}
                  </div>
                )}
              </div>

              {/* Bottom line: Ringless Avatars (+N on right) ↔ Centered Entry Arrow */}
              <div className="flex items-center justify-between gap-2 min-w-0 min-h-[20px]">
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="flex items-center gap-1 min-w-0"
                >
                  {hasPeople ? (
                    hideParticipants ? (
                      <span className="text-[11.5px] font-medium text-emerald-300/90 num truncate">
                        {isAr ? `${totalLive} متصل الآن` : `${totalLive} live now`}
                      </span>
                    ) : visiblePeers.length > 0 ? (
                      <>
                        <span className="flex items-center gap-1 shrink-0">
                          {visiblePeers.map((peer) => {
                            const avId = resolvePeerAvatarId(
                              peer.username,
                              username,
                              avatarId,
                              peerAvatars,
                              peer.avatarId,
                            );
                            const isFriend = Boolean(
                              friendNameSet.has(peer.username.trim().toLowerCase()),
                            );
                            return (
                              <GlassHoverTip
                                key={peer.username}
                                placement="top"
                                label={peer.username}
                                tintRgb={resolveAvatarAccentRgb(avId)}
                                showDot={false}
                                delayMs={65}
                                badge={
                                  isFriend ? (
                                    <span className="px-1.5 py-[0.5px] rounded-full bg-white/[0.14] text-[9.5px] font-medium text-white/90">
                                      {isAr ? "صديق" : "Friend"}
                                    </span>
                                  ) : undefined
                                }
                                className="ep-presence-avatar-in relative inline-flex rounded-full transition-transform duration-150 hover:scale-110 hover:z-10 cursor-default shrink-0"
                              >
                                <ProfileAvatar
                                  avatarId={avId}
                                  size={20}
                                  className={isFriend ? "ep-presence-friend-ring" : ""}
                                />
                              </GlassHoverTip>
                            );
                          })}
                        </span>
                        {overflowPeers > 0 && (
                          <GlassHoverTip
                            placement="top"
                            label={overflowLabel}
                            showDot={false}
                            delayMs={65}
                            className="inline-flex shrink-0 cursor-default"
                          >
                            <span
                              className={`ep-presence-bubble rounded-full inline-flex items-center justify-center font-semibold text-white/88 tabular-nums leading-none shrink-0 ${
                                overflowPeers >= 10
                                  ? "h-5 min-w-5 px-1 text-[9px]"
                                  : "h-5 w-5 text-[9.5px]"
                              }`}
                            >
                              <span className="leading-none">+{overflowPeers}</span>
                            </span>
                          </GlassHoverTip>
                        )}
                      </>
                    ) : (
                      <span className="ep-presence-chip h-5 px-2 rounded-full inline-flex items-center text-[10.5px] font-medium text-white/85 num">
                        {totalLive}
                      </span>
                    )
                  ) : (
                    <span className="text-[11.5px] text-white/38 truncate">
                      {isAr ? "جاهز للانضمام" : "Ready to join"}
                    </span>
                  )}
                </div>

                <span className="h-5 w-6 inline-flex items-center justify-center shrink-0">
                  <AppArrowIcon
                    direction="right"
                    size={13.5}
                    className="text-white/28 group-hover:text-white/75 group-hover:translate-x-0.5 rtl:-scale-x-100 rtl:group-hover:-translate-x-0.5 transition-all duration-150 shrink-0"
                  />
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderRoomListRow = (
    room: RecentRoomEntry,
    options?: {
      variant?: "row" | "card";
      staggerIndex?: number;
    },
  ) => {
    const isCard = options?.variant === "card";
    const staggerIndex = options?.staggerIndex;
    const isEditing = editingRoomId === room.id;
    const isMenuOpen = roomContextMenu?.room.id === room.id;
    const {
      occ,
      codeLabel,
      mediaLabel,
      roomLabel,
      seriesProgress,
      subLabel,
      seriesHostLabel,
    } = getRoomDisplayFields(room);

    const isCopied = copiedRoomId === room.id;
    const fileMissing = Boolean(room.lastFilePath && missingFilePaths[room.lastFilePath]);
    const posterTitle = seriesProgress?.showTitle || mediaLabel || null;
    const posterKind: "series" | "movie" = seriesProgress ? "series" : "movie";
    const posterKey = posterTitle ? `${room.id}::${posterKind}::${posterTitle}` : "";
    const posterUrl =
      posterKey && roomPosterByKey[posterKey] && !failedRoomPosterKeys[posterKey]
        ? roomPosterByKey[posterKey]
        : null;

    const epTag = seriesProgress
      ? seriesProgress.currentEp !== null
        ? seriesProgress.season !== null
          ? isAr
            ? `م${seriesProgress.season} ح${seriesProgress.currentEp}`
            : `S${seriesProgress.season} E${seriesProgress.currentEp}`
          : isAr
            ? `ح ${seriesProgress.currentEp}`
            : `Ep ${seriesProgress.currentEp}`
        : seriesProgress.compactCounterText || null
      : null;

    const subtitleText = seriesProgress
      ? seriesHostLabel
        ? `${seriesProgress.showTitle} · ${seriesHostLabel}`
        : seriesProgress.showTitle
      : subLabel || null;

    return (
      <div
        key={room.id}
        role={isEditing ? undefined : "button"}
        tabIndex={isEditing ? undefined : 0}
        data-menu-open={isMenuOpen ? "true" : undefined}
        onClick={() => {
          if (!isEditing) void handleJoinRecentRoom(room);
        }}
        onKeyDown={(e) => {
          if (!isEditing && e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            void handleJoinRecentRoom(room);
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setContextMenu(null);
          setRoomContextMenu({ x: e.clientX, y: e.clientY, room });
        }}
        style={
          typeof staggerIndex === "number"
            ? {
                animationDelay: isCard
                  ? `${55 + Math.min(staggerIndex, 5) * 70}ms`
                  : `${40 + Math.min(staggerIndex, 5) * 45}ms`,
              }
            : undefined
        }
        className={`${
          isCard
            ? "ep-recent-room-card ep-recent-card-in rounded-[18px] p-3 min-h-[72px] gap-3.5"
            : "ep-room-row rounded-[12px] px-3 py-2 min-h-[61px] gap-3"
        } group relative overflow-hidden flex items-center text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30 ${
          isEditing ? "cursor-default" : "cursor-pointer"
        }`}
      >
        {posterUrl ? (
          <img
            src={posterUrl}
            alt=""
            onError={() => {
              if (posterKey) {
                setFailedRoomPosterKeys((prev) =>
                  prev[posterKey] ? prev : { ...prev, [posterKey]: true },
                );
              }
            }}
            className={`relative z-[1] ${
              isCard ? "w-[34px] h-[48px]" : "w-[32px] h-[45px]"
            } rounded-[6px] object-cover bg-white/[0.06] ring-1 ring-white/[0.12] shadow-[0_4px_12px_-3px_rgba(0,0,0,0.55)] shrink-0`}
          />
        ) : (
          <div
            className={`relative z-[1] ep-room-poster-fallback ${
              isCard ? "w-[34px] h-[48px]" : "w-[32px] h-[45px]"
            } rounded-[6px] flex items-center justify-center shrink-0`}
          >
            {hasRoomNameEmoji(room.nickname) ? (
              <RoomNameEmoji name={room.nickname} size={isCard ? 22 : 20} />
            ) : (
              <WatchPartyIcon bare size={isCard ? 15 : 14} className="text-white/35" />
            )}
          </div>
        )}

        {isEditing ? (
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              setRecentRoomNickname(room.id, editingRoomNickname);
              setEditingRoomId(null);
            }}
            className="anim-pop-in flex-1 flex items-center gap-1.5 min-w-0"
          >
            <input
              id={`edit-room-nickname-${room.id}`}
              name="recentRoomNickname"
              type="text"
              dir="auto"
              autoFocus
              spellCheck={false}
              value={editingRoomNickname}
              placeholder={isAr ? "اسم الغرفة…" : "Room nickname…"}
              maxLength={40}
              onChange={(e) => setEditingRoomNickname(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setEditingRoomId(null);
                }
              }}
              className="ep-room-name-editor flex-1 h-8 px-2.5 rounded-lg text-xs text-primary min-w-0 focus:outline-none"
            />
            <button
              type="submit"
              className="ep-press ep-glass-pill-active px-2.5 h-8 rounded-lg text-[11px] font-semibold text-white cursor-pointer shrink-0 whitespace-nowrap"
            >
              {isAr ? "حفظ" : "Save"}
            </button>
            <button
              type="button"
              aria-label={isAr ? "إلغاء إعادة التسمية" : "Cancel rename"}
              onClick={() => setEditingRoomId(null)}
              className="ep-press h-8 w-8 rounded-lg inline-flex items-center justify-center text-white/50 hover:text-white hover:bg-white/[0.08] cursor-pointer shrink-0"
            >
              <AppCloseIcon size={12} />
            </button>
          </form>
        ) : (
          <>
            <div className={`relative z-[1] flex-1 min-w-0 flex flex-col ${isCard ? "gap-1" : "gap-0.5"}`}>
              <div className="flex items-center gap-1.5 min-w-0">
                <bdi
                  dir="auto"
                  className={`truncate text-[13.5px] font-semibold leading-snug text-white/95 group-hover:text-white transition-colors ${
                    !room.nickname ? "font-mono num tracking-[0.04em]" : ""
                  }`}
                >
                  {roomLabel}
                </bdi>
                {room.pinned && (
                  <RoomPinIcon
                    size={11}
                    pinned
                    className="text-amber-300/90 shrink-0"
                  />
                )}
                {room.hasPassword && (
                  <AppLockIcon
                    size={10.5}
                    className="text-white/36 shrink-0"
                    aria-label={
                      room.encryptedPassword
                        ? isAr
                          ? "كلمة المرور محفوظة على هذا الجهاز"
                          : "Password saved on this PC"
                        : isAr
                          ? "محمية بكلمة مرور"
                          : "Password protected"
                    }
                  />
                )}
              </div>

              <div className="flex items-center gap-1.5 min-w-0 leading-snug">
                {subtitleText ? (
                  <span dir="auto" className="text-[12px] text-white/58 truncate rtl:text-right">
                    {subtitleText}
                  </span>
                ) : room.nickname ? (
                  <span className="text-[11.5px] font-mono text-white/44 num tracking-[0.04em] truncate">
                    {codeLabel}
                  </span>
                ) : (
                  <span className="text-[12px] text-white/42 truncate">
                    {isAr ? "جاهز للانضمام" : "Ready to join"}
                  </span>
                )}
                {epTag && (
                  <>
                    <span aria-hidden="true" className="text-white/25 shrink-0 text-[11px]">·</span>
                    <span className="text-[11.5px] font-medium text-white/42 num shrink-0">
                      {epTag}
                    </span>
                  </>
                )}
                {fileMissing && (
                  <span className="text-[10px] font-medium text-warn shrink-0 whitespace-nowrap">
                    {isAr ? "نُقل" : "Moved"}
                  </span>
                )}
              </div>
            </div>

            <div
              onClick={(e) => e.stopPropagation()}
              className="relative z-[1] flex items-center gap-2 shrink-0"
            >
              <div className="ep-row-actions-pill flex items-center gap-0.5 shrink-0">
                <GlassHoverTip
                  label={
                    isCopied
                      ? isAr
                        ? "تم نسخ رمز الغرفة"
                        : "Room code copied"
                      : isAr
                        ? `نسخ الرمز · ${codeLabel}`
                        : `Copy code · ${codeLabel}`
                  }
                >
                  <button
                    type="button"
                    aria-label={
                      isCopied
                        ? isAr
                          ? "تم نسخ رمز الغرفة"
                          : "Room code copied"
                        : isAr
                          ? `نسخ رمز الغرفة (${codeLabel})`
                          : `Copy room code (${codeLabel})`
                    }
                    onClick={() => void handleCopyRoomInvite(room)}
                    className={`ep-press h-[26px] w-[26px] rounded-[7px] inline-flex items-center justify-center cursor-pointer shrink-0 ${
                      isCopied
                        ? "text-emerald-300 bg-emerald-400/12"
                        : "text-white/50 hover:text-white hover:bg-white/[0.08]"
                    }`}
                  >
                    <RoomCodeCopyIcon size={12.5} copied={isCopied} />
                  </button>
                </GlassHoverTip>
                <GlassHoverTip label={isAr ? "المزيد من الإجراءات" : "More actions"}>
                  <button
                    type="button"
                    aria-label={isAr ? "المزيد من إجراءات الغرفة" : "More room actions"}
                    aria-haspopup="menu"
                    aria-expanded={isMenuOpen}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      setContextMenu(null);
                      setRoomContextMenu({ x: rect.left, y: rect.bottom + 6, room });
                    }}
                    className={`ep-press h-[26px] w-[26px] rounded-[7px] inline-flex items-center justify-center cursor-pointer shrink-0 ${
                      isMenuOpen
                        ? "text-white bg-white/[0.10]"
                        : "text-white/50 hover:text-white hover:bg-white/[0.08]"
                    }`}
                  >
                    <AppMoreHorizontalIcon size={13} />
                  </button>
                </GlassHoverTip>
              </div>

              <LivePresencePill
            hideParticipants={hideParticipants}
                compact
                hideLiveDot
                occupancy={occ}
                localUsername={username}
                localAvatarId={avatarId}
                peerAvatars={peerAvatars}
                friendUsernames={friendNameSet}
                showHoverRoster
              />
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <div
      onContextMenu={(e) => {
        if (isTextEntryElement(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        setRoomContextMenu(null);
        setContextMenu({ x: e.clientX, y: e.clientY });
      }}
      className="ep-amethyst-canvas relative h-full w-full overflow-hidden flex flex-col text-primary select-none"
    >
      {/* Subtle luminous contours behind glass surfaces so liquid lens distortion melts shapes cleanly */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden z-0" aria-hidden="true">
        <div className="ep-ambient-orb-purple absolute left-[24%] top-[28%] h-72 w-72 rounded-full" />
        <div className="ep-ambient-orb-silver absolute right-[24%] top-[34%] h-72 w-72 rounded-full" />
      </div>

      {/* Borderless frameless titlebar with floating profile & preferences pills */}
      <div ref={profileRef} className="relative z-[52]">
        <TitleBar
          onOpenUpdates={() => openSettings("updates")}
          leftSlot={
            <GlassHoverTip
              disabled={editingName}
              label={isAr ? "تعديل الملف الشخصي" : "Edit Profile"}
              detail={isAr ? "الاسم والصورة" : "Name & avatar"}
              className="inline-flex items-center min-w-0 max-w-full"
            >
              <button
                type="button"
                onClick={() => {
                  if (editingName) {
                    commitUsername();
                  }
                  setEditingName((v) => !v);
                }}
                aria-expanded={editingName}
                className="ep-vt-topbar-profile ep-glass-pill ep-press h-7 min-w-0 max-w-full overflow-hidden inline-flex items-center gap-2 ps-1 pe-3 rounded-full cursor-pointer"
              >
                <ProfileAvatar avatarId={avatarId} size={22} />
                <span className="inline-flex items-center gap-[3px] min-w-0">
                  <span
                    className={`text-xs font-medium max-w-[96px] sm:max-w-[140px] truncate ${
                      sanitizeUsername(username) ? "text-primary" : "text-warn"
                    }`}
                  >
                    {resolveDisplayNameLabel(username, isAr ? "اكتب اسمك" : "Set name")}
                  </span>
                  {sanitizeUsername(username) && <VerifiedBadge username={username} size="xs" />}
                </span>
                <AppEditIcon size={12} className="text-accent-soft opacity-85 shrink-0" />
              </button>
            </GlassHoverTip>
          }
          rightActions={
            <>
              <TopFriendsPill
                variant="home"
                isOpen={friendsDrawerOpen}
                onBeforeToggle={() => {
                  setEditingName(false);
                  setAvatarStudioOpen(false);
                }}
              />
              <GlassHoverTip
                label={isAr ? "تبديل اللغة" : "Switch Language"}
                detail={isAr ? "English" : "العربية"}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    if (!arabicHintSeen) markArabicHintSeen();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const next = locale === "ar" ? "en" : "ar";
                    switchLocaleWithTransition(next, {
                      x: rect.left + rect.width / 2,
                      y: rect.top + rect.height / 2,
                    });
                    playSoundCue("tabSlide");
                  }}
                  aria-label={locale === "ar" ? "Switch to English" : "التبديل إلى العربية"}
                  className="ep-vt-topbar-globe ep-glass-pill ep-press relative w-7 h-7 inline-flex items-center justify-center rounded-full text-secondary hover:text-white cursor-pointer"
                >
                  <AppGlobeIcon size={14} className="shrink-0" />
                  {locale === "en" && !arabicHintSeen && (
                    <span
                      aria-hidden="true"
                      className="absolute top-1 end-1 w-1.5 h-1.5 rounded-full bg-accent-bright pointer-events-none"
                    />
                  )}
                </button>
              </GlassHoverTip>
              <button
                type="button"
                dir={dir}
                onPointerEnter={() => {
                  void import("./SettingsModal").catch(() => undefined);
                }}
                onFocus={() => {
                  void import("./SettingsModal").catch(() => undefined);
                }}
                onClick={() => {
                  setEditingName(false);
                  setAvatarStudioOpen(false);
                  markArabicHintSeen();
                  openSettings("prefs");
                }}
                aria-label={t("home.preferences")}
                className="ep-vt-topbar-prefs ep-glass-pill ep-press h-7 inline-flex items-center gap-2 px-3 rounded-full text-xs font-medium text-secondary hover:text-white cursor-pointer"
              >
                <PlayerSettingsIcon size={14} />
                <span className="hidden min-[900px]:inline">{t("home.preferences")}</span>
              </button>
            </>
          }
        />

        {profilePopover.mounted && (
          <div
            role="dialog"
            dir={dir}
            data-glass-region="true"
            aria-label={t("home.editProfileTip")}
            style={avatarPosterCssVars(resolveAvatarPosterPalette(avatarId)) as CSSProperties}
            className={`ep-glass-sheet ep-profile-sheet-aura ${
              profilePopover.exiting ? "ep-profile-popover-out pointer-events-none" : "ep-profile-popover-in"
            } absolute left-4 top-12 z-50 w-[376px] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-4rem)] overflow-hidden rounded-[26px] flex flex-col`}
          >
            <GlassHoverTip
              label={t("home.myRatings")}
              detail={
                ratedCount > 0
                  ? formatPlural(
                      locale,
                      ratedCount,
                      isAr
                        ? {
                            one: "تقييم واحد",
                            two: "تقييمان",
                            few: "{count} تقييمات",
                            many: "{count} تقييماً",
                            other: "{count} تقييم",
                          }
                        : {
                            one: `{count} ${t("ratings.rated")}`,
                            other: `{count} ${t("ratings.rated")}`,
                          },
                    )
                  : t("home.noRatingsYet")
              }
              className="absolute top-3 start-3 z-20 inline-flex"
            >
              <button
                type="button"
                onClick={() => {
                  commitUsername();
                  setEditingName(false);
                  setAvatarStudioOpen(false);
                  window.dispatchEvent(new CustomEvent("epilod:open-ratings"));
                }}
                aria-label={t("home.myRatings")}
                className="ep-profile-ratings-pill ep-press h-7 ps-2 pe-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium cursor-pointer whitespace-nowrap"
              >
                <AppRatingsStarIcon size={11.5} className="text-amber-300 shrink-0" />
                <span>{isAr ? "تقييماتي" : "Ratings"}</span>
              </button>
            </GlassHoverTip>

            <GlassHoverTip label={t("common.close")} detail="Esc" className="absolute top-3 end-3 z-20 inline-flex">
              <button
                type="button"
                onClick={() => {
                  commitUsername();
                  setAvatarStudioOpen(false);
                  setEditingName(false);
                }}
                aria-label={t("common.close")}
                className="ep-profile-close-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-white/85 hover:text-white cursor-pointer"
              >
                <AppCloseIcon size={11.5} />
              </button>
            </GlassHoverTip>

            <div className="ep-menu-scroll flex-1 min-h-0 relative z-10 overflow-y-auto overflow-x-hidden ep-profile-scroll">
              <div className="relative px-4 pt-[52px] pb-3.5 space-y-3.5">
                {/* Seamless illustrated character poster scrolls cleanly with the hero */}
                <div aria-hidden="true" className="ep-profile-poster ep-profile-poster-backdrop h-[168px]">
                  <ProfilePosterArt avatarId={avatarId} />
                </div>

                <div className="flex flex-col items-center text-center relative z-10">
                  <GlassHoverTip label={isAr ? "فتح استوديو الشخصية" : "Open Character Studio"} className="flex shrink-0">
                    <button
                      type="button"
                      onPointerEnter={preloadAvatarStudio}
                      onFocus={preloadAvatarStudio}
                      onClick={() => setOpenStudioSeq((n) => n + 1)}
                      aria-label={isAr ? "فتح استوديو الشخصية" : "Open Character Studio"}
                      className="group/avbtn ep-profile-avatar-trigger relative flex items-center justify-center shrink-0 rounded-full cursor-pointer"
                    >
                      <span className="ep-profile-avatar-halo">
                        <ProfileAvatar avatarId={avatarId} size={64} />
                      </span>
                      <span
                        aria-hidden="true"
                        className="absolute bottom-1 start-1 h-3.5 w-3.5 rounded-full bg-ok ring-[2.5px] ring-[#151222]"
                      />
                      <span
                        aria-hidden="true"
                        className="ep-profile-avatar-studio-badge absolute bottom-0.5 end-0.5 h-5 w-5 rounded-full bg-[#161324] border border-white/20 text-accent-soft flex items-center justify-center shadow-md"
                      >
                        <AppStudioIcon size={11} />
                      </span>
                    </button>
                  </GlassHoverTip>

                  <div className="relative mt-2.5 w-full h-10 flex items-center justify-center">
                    {hasValidUsername && (
                      <div
                        dir={/[\u0600-\u06FF]/.test(username) ? "rtl" : "ltr"}
                        data-hidden={isEditingDisplayName ? "true" : "false"}
                        aria-hidden={isEditingDisplayName || undefined}
                        className={`ep-profile-name-display absolute inset-0 w-full h-10 flex items-center justify-center gap-0 min-w-0 px-2 ${
                          isEditingDisplayName || renameFieldPresence.mounted ? "pointer-events-none" : ""
                        }`}
                      >
                        <GlassHoverTip
                          disabled={isEditingDisplayName || renameFieldPresence.mounted}
                          label={isAr ? "تعديل الاسم الظاهر" : "Edit display name"}
                          className="inline-flex min-w-0"
                        >
                          <button
                            type="button"
                            tabIndex={isEditingDisplayName ? -1 : undefined}
                            onClick={() => setRenamingName(true)}
                            className="ep-profile-name-btn group/name ep-press inline-flex items-center h-[30px] min-w-0 max-w-[228px] ps-2 pe-1 rounded-lg hover:bg-white/[0.06] cursor-pointer"
                          >
                            <span dir="auto" className="text-[18px] leading-tight font-bold text-white tracking-tight truncate">
                              {resolveDisplayNameLabel(username, isAr ? "اكتب اسمك" : "Set name")}
                            </span>
                            <span aria-hidden="true" className="ep-profile-name-edit-slot shrink-0">
                              <span>
                                <AppEditIcon size={12.5} className="ep-profile-name-edit-icon text-white/65 shrink-0" />
                              </span>
                            </span>
                          </button>
                        </GlassHoverTip>
                        {myHandle ? (() => {
                          const hashIdx = myHandle.lastIndexOf("#");
                          const handleTag = hashIdx >= 0 ? myHandle.slice(hashIdx + 1) : "";
                          const displayTag = handleTag ? `#${handleTag}` : myHandle;
                          return (
                            <GlassHoverTip
                              disabled={isEditingDisplayName || renameFieldPresence.mounted}
                              label={
                                copiedMyHandle
                                  ? isAr ? "تم النسخ!" : "Copied!"
                                  : isAr ? `نسخ ${myHandle}` : `Copy ${myHandle}`
                              }
                              className="inline-flex shrink-0"
                            >
                              <button
                                type="button"
                                dir="ltr"
                                tabIndex={isEditingDisplayName ? -1 : undefined}
                                onClick={handleCopyProfileHandle}
                                aria-label={isAr ? "نسخ معرّف الصديق" : "Copy your handle"}
                                className="group/copy ep-press shrink-0 inline-flex items-center h-6 px-2 pt-[1px] mt-[2px] rounded-[7px] hover:bg-white/[0.08] cursor-pointer"
                              >
                                <span
                                  className={`text-[13px] leading-none font-mono font-medium [unicode-bidi:isolate] transition-colors duration-200 ${
                                    copiedMyHandle
                                      ? "text-ok"
                                      : "text-white/45 group-hover/copy:text-accent-bright"
                                  }`}
                                >
                                  {displayTag}
                                </span>
                                <span
                                  aria-hidden={!copiedMyHandle || undefined}
                                  data-open={copiedMyHandle ? "true" : "false"}
                                  className="ep-profile-copy-check-slot shrink-0"
                                >
                                  <span>
                                    <AppCheckIcon size={12} className="ep-profile-copy-check-icon text-ok shrink-0" />
                                  </span>
                                </span>
                              </button>
                            </GlassHoverTip>
                          );
                        })() : null}
                      </div>
                    )}

                    {renameFieldPresence.mounted && (
                      <div
                        className={`ep-profile-rename-shell w-full h-10 rounded-xl ${
                          renameFieldPresence.exiting
                            ? "ep-profile-rename-out pointer-events-none"
                            : "ep-profile-rename-in"
                        }`}
                      >
                        <div className="ep-profile-rename-content relative z-10 w-full h-full ps-3.5 pe-2 flex items-center gap-2">
                          <AppEditIcon size={14} className="text-white/40 shrink-0 pointer-events-none" />
                          <input
                            ref={renameInputRef}
                            id="profile-display-name"
                            name="displayName"
                            type="text"
                            readOnly={renameFieldPresence.exiting}
                            value={username}
                            spellCheck={false}
                            maxLength={48}
                            dir="auto"
                            placeholder={t("profile.placeholder")}
                            aria-label={t("home.displayName")}
                            onChange={(e) => {
                              setUsernameDraft(e.target.value);
                              if (error) setError(null);
                            }}
                            onBlur={() => {
                              if (!renameFieldPresence.exiting) {
                                commitUsername();
                                if (sanitizeUsername(useAppStore.getState().username)) setRenamingName(false);
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                closeRenameField();
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                e.stopPropagation();
                                closeRenameField();
                              }
                            }}
                            className="flex-1 min-w-0 h-full bg-transparent text-[13px] text-white text-start placeholder:text-white/38 focus:outline-none"
                          />
                          <GlassHoverTip label={t("profile.tagHelper")} className="inline-flex items-center justify-center shrink-0">
                            <span
                              aria-label={t("profile.tagHelper")}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-white/45 hover:bg-white/10 hover:text-white transition-colors shrink-0 cursor-default"
                            >
                              <AppQuestionIcon size={12} />
                            </span>
                          </GlassHoverTip>
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={closeRenameField}
                            aria-label={t("common.save")}
                            className="ep-press h-6 w-6 rounded-full text-white/55 hover:text-white hover:bg-white/10 inline-flex items-center justify-center cursor-pointer shrink-0"
                          >
                            <AppCheckIcon size={12} />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <AvatarPicker
                  value={avatarId}
                  onChange={setAvatarId}
                  compact
                  parentOpen={editingName}
                  onStudioModeChange={setAvatarStudioOpen}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Centered Lobby */}
      <main
        dir={dir}
        className="ep-menu-scroll ep-lobby-scroll relative z-10 flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col items-center px-5 py-4"
      >
        {lobbyView === "entry" ? (
          <div key="entry" className="my-auto py-3 w-full max-w-[392px] anim-fade-slide-up flex flex-col items-center gap-5">
            <div className="flex flex-col items-center text-center gap-2.5">
              <LogoMark size={46} />
              <div className="space-y-1">
                <h1 className="text-xl font-semibold tracking-tight text-white">
                  Epilod Party
                </h1>
                <p className="text-xs text-secondary">
                  {t("home.subtitle")}
                </p>
              </div>
            </div>

            {/* Strictly 2 sleek differentiated Liquid Glass pill buttons + aligned unified card */}
            <div className="w-full flex flex-col items-stretch gap-5">
              <div className="grid grid-cols-2 gap-3 w-full">
                <button
                  type="button"
                  onClick={() => {
                    setDraftRoomCode(generateRoomCode());
                    setStandardRoomName(false);
                    setShowRoomPassword(false);
                    setError(null);
                    setLobbyView("party");
                  }}
                  className="ep-glass-btn-party ep-press h-11 px-4 rounded-full inline-flex items-center justify-center gap-2.5 text-[13px] font-medium text-white cursor-pointer"
                >
                  <WatchPartyIcon size={24} className="shrink-0" />
                  <span>{t("home.watchParty")}</span>
                </button>

                <button
                  type="button"
                  disabled={openingMedia}
                  onClick={() => void handleOpenMediaSolo()}
                  className="ep-glass-btn-media ep-press h-11 px-4 rounded-full inline-flex items-center justify-center gap-2.5 text-[13px] font-medium text-primary hover:text-white cursor-pointer disabled:opacity-60"
                >
                  <OpenMediaIcon size={24} className="shrink-0" />
                  <span>{openingMedia ? t("home.opening") : t("home.openMedia")}</span>
                </button>
              </div>

              {(featuredPinnedRoom || continueItems.length > 0 || quickRecentRooms.length > 0) && (() => {
                const hasNonFeaturedRooms = featuredPinnedRoom
                  ? quickRecentRooms.some((r) => r.id !== featuredPinnedRoom.id)
                  : quickRecentRooms.length > 0;
                const cardTabs: Array<{ key: HomeCardTab; label: string; liveDot?: boolean }> = [];
                if (featuredPinnedRoom) {
                  cardTabs.push({ key: "home", label: isAr ? "المثبّتة" : "Pinned" });
                  if (hasNonFeaturedRooms) {
                    cardTabs.push({
                      key: "rooms",
                      label: isAr ? "الغرف" : "Rooms",
                      liveDot: hasOtherLiveRoom,
                    });
                  }
                  if (hasLocalTab) {
                    cardTabs.push({ key: "local", label: isAr ? "جهازي" : "Local" });
                  }
                } else if (continueItems.length > 0) {
                  cardTabs.push({ key: "home", label: isAr ? "متابعة" : "Continue" });
                  if (hasNonFeaturedRooms) {
                    cardTabs.push({
                      key: "rooms",
                      label: isAr ? "الغرف" : "Rooms",
                      liveDot: hasOtherLiveRoom,
                    });
                  }
                }
                const showSwitcher = cardTabs.length > 1;
                const isPinnedCard = effectiveCardView === "home" && Boolean(featuredPinnedRoom);
                const pinnedLive = Boolean(
                  isPinnedCard &&
                    featuredPinnedRoom &&
                    occupancyById[featuredPinnedRoom.id]?.ok &&
                    occupancyById[featuredPinnedRoom.id].onlineCount > 0,
                );
                const handleRemoveContinueItem = (item: ContinueWatchingItem) => {
                  if (item.kind === "series" && item.seriesEntry) {
                    const keys =
                      item.relatedSeriesKeys && item.relatedSeriesKeys.length > 0
                        ? item.relatedSeriesKeys
                        : [item.seriesEntry.seriesKey];
                    for (const key of keys) {
                      removeSeries(key);
                    }
                  } else if (item.resumeKey) {
                    removeResumePosition(item.resumeKey);
                  }
                  if (item.thumbKey) {
                    void deleteResumeThumbnail(item.thumbKey);
                  }
                };
                return (
                  <div
                    data-live={pinnedLive ? "true" : undefined}
                    className="relative z-20 w-full ep-lobby-card rounded-[24px] overflow-hidden"
                  >
                    <div className="relative z-[2] px-3 pt-3 pb-0 flex items-center justify-between gap-2">
                      {showSwitcher ? (
                        <HomeCardNav
                          value={effectiveCardView}
                          onChange={setHomeCardView}
                          tabs={cardTabs}
                        />
                      ) : (
                        <div className="flex-1 h-7 px-3 flex items-center justify-between gap-2">
                          {effectiveCardView === "rooms" ? (
                            <span
                              key="rooms-only"
                              className="anim-inline-label-in inline-flex items-center gap-1.5 text-[12px] font-medium text-white/58"
                            >
                              <span>{isAr ? "الغرف الأخيرة" : "Recent rooms"}</span>
                            </span>
                          ) : featuredPinnedRoom ? (
                            <span
                              key="pinned-only"
                              className="anim-inline-label-in inline-flex items-center gap-1.5 text-[12px] font-medium text-white/58"
                            >
                              <RoomPinIcon size={11} pinned className="text-amber-300/85 shrink-0" />
                              <span>{isAr ? "غرفة مثبّتة" : "Pinned room"}</span>
                            </span>
                          ) : (
                            <span
                              key="continue-only"
                              className="anim-inline-label-in inline-flex items-center gap-1.5 text-[12px] font-medium text-white/58"
                            >
                              <ContinueSoloBadgeIcon size={11} className="text-accent-soft/80 shrink-0" />
                              <span>{isAr ? "متابعة المشاهدة" : "Continue watching"}</span>
                            </span>
                          )}
                          {effectiveCardView === "home" && !featuredPinnedRoom && (
                            <span
                              key="offline-cap"
                              className="anim-inline-label-in text-[11px] font-medium text-white/38"
                            >
                              {isAr ? "محلي" : "Offline"}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div
                      className="ep-card-height-morph relative z-[1]"
                      data-ready={cardHeightReady ? "true" : undefined}
                      style={cardBodyHeight !== null ? { height: cardBodyHeight } : undefined}
                    >
                      {(featuredPinnedRoom || continueItems.length > 0) && (
                        <div
                          ref={homePaneRef}
                          className="ep-card-pane"
                          data-side="home"
                          data-active={effectiveCardView === "home" ? "true" : "false"}
                          aria-hidden={effectiveCardView !== "home"}
                          inert={effectiveCardView !== "home" || undefined}
                        >
                          {featuredPinnedRoom ? (
                            renderPinnedRoomSpotlight(featuredPinnedRoom)
                          ) : (
                            <LocalLibraryShelf
                              items={continueItems}
                              posterByItemId={posterByItemId}
                              failedPosters={failedPosters}
                              onPosterError={(id) =>
                                setFailedPosters((prev) => (prev[id] ? prev : { ...prev, [id]: true }))
                              }
                              missingSeriesKey={missingSeriesKey}
                              onLocateSeriesFolder={(entry) => void handleLocateSeriesFolder(entry)}
                              onOpenSeries={(entry) => void handleContinueSeries(entry, { solo: true })}
                              onOpenMovie={(item) => void handleContinueMovie(item, { solo: true })}
                              onRemoveItem={handleRemoveContinueItem}
                            />
                          )}
                        </div>
                      )}
                      {quickRecentRooms.length > 0 && (
                        <div
                          ref={roomsPaneRef}
                          className="ep-card-pane px-3 pt-2.5 pb-3 space-y-0.5"
                          data-side="rooms"
                          data-exit={effectiveCardView === "local" ? "left" : undefined}
                          data-active={effectiveCardView === "rooms" ? "true" : "false"}
                          aria-hidden={effectiveCardView !== "rooms"}
                          inert={effectiveCardView !== "rooms" || undefined}
                        >
                          {quickRecentRooms.map((room, idx) =>
                            renderRoomListRow(room, { staggerIndex: idx }),
                          )}
                        </div>
                      )}
                      {hasLocalTab && (
                        <div
                          ref={localPaneRef}
                          className="ep-card-pane"
                          data-side="local"
                          data-active={effectiveCardView === "local" ? "true" : "false"}
                          aria-hidden={effectiveCardView !== "local"}
                          inert={effectiveCardView !== "local" || undefined}
                        >
                          <LocalLibraryShelf
                            items={continueItems}
                            posterByItemId={posterByItemId}
                            failedPosters={failedPosters}
                            onPosterError={(id) =>
                              setFailedPosters((prev) => (prev[id] ? prev : { ...prev, [id]: true }))
                            }
                            missingSeriesKey={missingSeriesKey}
                            onLocateSeriesFolder={(entry) => void handleLocateSeriesFolder(entry)}
                            onOpenSeries={(entry) => void handleContinueSeries(entry, { solo: true })}
                            onOpenMovie={(item) => void handleContinueMovie(item, { solo: true })}
                            onRemoveItem={handleRemoveContinueItem}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        ) : (
          <div key="party" className="min-h-full w-full flex flex-col items-center">
            <div
              aria-hidden="true"
              className="ep-party-spacer"
              style={{ flexGrow: showPartyRecents ? 0.38 : 1 }}
            />
            <div className="anim-fade-slide-up w-full max-w-[440px] flex flex-col gap-3.5 py-2">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={handleBackToEntry}
                className="ep-glass-pill ep-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium text-secondary hover:text-white cursor-pointer"
              >
                <AppArrowIcon direction="left" size={14} className="rtl:-scale-x-100" />
                <span>{t("common.back")}</span>
              </button>

              <div className="inline-flex items-center gap-2 text-xs text-secondary">
                <WatchPartyIcon size={18} className="shrink-0" />
                <span className="font-medium text-white">{t("home.watchParty")}</span>
              </div>
            </div>

            <div className="ep-glass-sheet w-full rounded-[24px] p-5 space-y-4">
              {/* Create a new Watch Party room */}
              <button
                type="button"
                onClick={handleCreateRoom}
                className="ep-glass-primary-pill ep-press w-full h-11 rounded-full text-[13px] font-medium text-white inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>{t("home.createRoom")}</span>
                <AppArrowIcon direction="right" size={14} className="rtl:-scale-x-100" />
              </button>

              {/* Join Friend's Room */}
              <section
                aria-label={standardRoomName ? t("home.joinRoom") : t("lobby.joinWithCode")}
                className="space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`text-xs font-medium ${
                      verifyingJoin ? "text-ok" : "text-secondary"
                    }`}
                  >
                    {verifyingJoin
                      ? t("lobby.joining")
                      : standardRoomName
                        ? t("home.joinRoom")
                        : t("lobby.joinWithCode")}
                  </span>
                  {!standardRoomName && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {/^\d{6}$/.test(joinInput) && !verifyingJoin && (
                        <button
                          type="button"
                          onClick={() => handleAutoVerifyOtp(joinInput)}
                          className="ep-glass-primary-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium text-white cursor-pointer whitespace-nowrap"
                        >
                          <span>{error ? (isAr ? "إعادة المحاولة" : "Retry") : isAr ? "انضمام" : "Join"}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handlePasteJoin()}
                        className="ep-press inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-medium text-secondary hover:text-white hover:bg-white/[0.08] cursor-pointer shrink-0"
                      >
                        <PartyPasteIcon size={12} />
                        <span>{t("lobby.paste")}</span>
                      </button>
                    </div>
                  )}
                </div>

                {standardRoomName ? (
                  <form onSubmit={handleJoinRoom} className="flex items-center gap-2">
                    <input
                      id="join-syncplay-room"
                      name="syncplayRoomName"
                      type="text"
                      value={joinInput}
                      spellCheck={false}
                      aria-label={isAr ? "اسم غرفة Syncplay" : "Syncplay Room Name"}
                      placeholder={isAr ? "اسم الغرفة…" : "Room name…"}
                      onChange={(e) => {
                        setJoinInput(sanitizeRoomCodeInput(e.target.value, true));
                        if (passwordRoomId) {
                          setPasswordRoomId(null);
                          setPendingRecentHostOnly(false);
                          setServerPassword("");
                        } else {
                          setPendingRecentHostOnly(false);
                        }
                        if (error) setError(null);
                      }}
                      className="ep-glass-input flex-1 h-10 px-3.5 rounded-xl text-sm num tracking-wide text-primary placeholder:tracking-normal placeholder:text-muted focus:outline-none min-w-0"
                    />
                    <button
                      type="submit"
                      className={`ep-press h-10 px-4 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap ${
                        hasJoinCode
                          ? "ep-glass-primary-pill text-white"
                          : "bg-white/[0.08] text-secondary hover:text-white hover:bg-white/[0.14]"
                      }`}
                    >
                      <span>{isAr ? "انضمام" : "Join"}</span>
                      <AppArrowIcon direction="right" size={14} className="rtl:-scale-x-100" />
                    </button>
                  </form>
                ) : (
                  <OtpCodeInput
                    value={joinInput}
                    verifying={verifyingJoin}
                    onPasteInviteLink={(rawText) => {
                      const invite = parseInviteLink(rawText);
                      if (!invite) return false;
                      if (!ensureValidName()) return true;
                      setError(null);
                      playSoundCue("codeCopied");
                      void applyDeepLinkInvite(invite);
                      return true;
                    }}
                    onChange={(digits) => {
                      setJoinInput(digits);
                      if (passwordRoomId) {
                        setPasswordRoomId(null);
                        setPendingRecentHostOnly(false);
                        setServerPassword("");
                      } else {
                        setPendingRecentHostOnly(false);
                      }
                      if (error) setError(null);
                    }}
                    onComplete={handleAutoVerifyOtp}
                  />
                )}
              </section>

              {/* Collapsible Room Options */}
              <div>
                <button
                  type="button"
                  aria-expanded={showOptions}
                  onClick={() => setShowOptions((o) => !o)}
                  className="ep-menu-row ep-press w-full h-9 rounded-xl flex items-center justify-between gap-2 px-3 text-xs text-muted hover:text-secondary cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <AppKeyIcon size={12} />
                    <span>{t("lobby.roomOptions")}</span>
                  </span>
                  <span className="inline-flex items-center gap-2">
                    {!showOptions && (hostOnlyCreate || serverPassword) && (
                      <span className="text-[11px] text-accent-soft font-medium">
                        {[hostOnlyCreate && t("lobby.hostOnlyBadge"), serverPassword && t("lobby.passwordBadge")]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                    <AppChevronIcon
                      direction={isAr ? "left" : "right"}
                      size={12}
                      className={`transition-transform duration-200 ease-out ${
                        showOptions ? `${isAr ? "-rotate-90" : "rotate-90"} text-secondary` : ""
                      }`}
                    />
                  </span>
                </button>

                <AnimatedCollapse
                  open={showOptions}
                  variant="liquid"
                  durationMs={260}
                  innerClassName="pt-2 space-y-2"
                >
                  <button
                    type="button"
                    role="switch"
                    aria-checked={hostOnlyCreate}
                    onClick={() => setHostOnlyCreate((prev) => !prev)}
                    className="ep-menu-row ep-press w-full h-9 rounded-xl flex items-center justify-between gap-3 px-3 text-start text-xs text-secondary hover:text-white cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <PartyHostIcon size={13} className="shrink-0" />
                      <span>{t("home.hostOnlyToggle")}</span>
                    </span>
                    <GlassSwitchTrack checked={hostOnlyCreate} size="sm" />
                  </button>
                  <form onSubmit={handleJoinRoom} className="flex items-center gap-2">
                    <div className="relative flex-1 min-w-0">
                      <input
                        ref={passwordInputRef}
                        id="room-server-password"
                        name="roomPassword"
                        type={showRoomPassword ? "text" : "password"}
                        autoComplete="new-password"
                        value={serverPassword}
                        maxLength={128}
                        placeholder={t("lobby.passwordPlaceholder")}
                        aria-label={t("home.roomPassword")}
                        onChange={(e) => {
                          setServerPassword(e.target.value);
                          if (copiedGeneratedPassword) {
                            setCopiedGeneratedPassword(false);
                          }
                          if (passwordCopyTimerRef.current !== null) {
                            window.clearTimeout(passwordCopyTimerRef.current);
                            passwordCopyTimerRef.current = null;
                          }
                          if (error) setError(null);
                        }}
                        className={`ep-glass-input w-full h-9 ps-3 ${
                          copiedGeneratedPassword ? "pe-28" : "pe-16"
                        } rounded-xl text-xs text-primary placeholder:text-muted focus:outline-none`}
                      />
                      <div className="absolute end-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                        <GlassHoverTip label={showRoomPassword ? t("lobby.hidePassword") : t("lobby.showPassword")}>
                          <button
                            type="button"
                            onClick={() => setShowRoomPassword((v) => !v)}
                            aria-label={showRoomPassword ? t("lobby.hidePassword") : t("lobby.showPassword")}
                            className="ep-press h-6.5 w-6.5 rounded-lg inline-flex items-center justify-center text-secondary hover:text-white hover:bg-white/[0.08] cursor-pointer"
                          >
                            <PlayerEyeIcon hidden={!showRoomPassword} size={14} />
                          </button>
                        </GlassHoverTip>
                        <GlassHoverTip label={t("lobby.generatePassword")}>
                          <button
                            type="button"
                            onClick={() => void handleGenerateRoomPassword()}
                            aria-label={t("lobby.generatePassword")}
                            className={`ep-press h-6.5 rounded-lg inline-flex items-center justify-center gap-1 text-[11px] font-medium cursor-pointer ${
                              copiedGeneratedPassword
                                ? "px-2 text-ok bg-ok/15"
                                : "w-6.5 text-secondary hover:text-white hover:bg-white/[0.08]"
                            }`}
                          >
                            {copiedGeneratedPassword ? (
                              <span className="anim-pop-in inline-flex items-center gap-1">
                                <AppCopiedBadgeIcon size={13} />
                                <span>{isAr ? "نُسخ" : "Copied"}</span>
                              </span>
                            ) : (
                              <AppMagicWandIcon size={14} />
                            )}
                          </button>
                        </GlassHoverTip>
                      </div>
                    </div>
                    {(standardRoomName ? hasJoinCode : /^\d{6}$/.test(joinInput)) && (
                      <button
                        type="submit"
                        className="ep-glass-primary-pill ep-press h-9 px-3.5 rounded-xl text-xs font-medium text-white inline-flex items-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap"
                      >
                        <span>{isAr ? "انضمام" : "Join"}</span>
                        <AppArrowIcon direction="right" size={13} className="rtl:-scale-x-100" />
                      </button>
                    )}
                  </form>
                  {passwordRoomId && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rememberRoomPassword}
                      onClick={() => setRememberRoomPassword((v) => !v)}
                      className="ep-menu-row ep-press w-full h-9 rounded-xl flex items-center justify-between gap-3 px-3 text-start text-xs text-secondary hover:text-white cursor-pointer"
                    >
                      <span>{isAr ? "تذكّر كلمة المرور" : "Remember password"}</span>
                      <GlassSwitchTrack checked={rememberRoomPassword} size="sm" />
                    </button>
                  )}
                </AnimatedCollapse>
              </div>
            </div>

            {sortedRecentRooms.length > 0 && (
              <div className="w-full flex flex-col items-center">
                <button
                  type="button"
                  aria-expanded={showPartyRecents}
                  onClick={() => {
                    const next = !showPartyRecents;
                    setShowPartyRecents(next);
                    if (next && isDesktop()) {
                      void refreshAllOccupancy(false);
                    }
                  }}
                  className={`ep-recents-trigger ep-press h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer select-none whitespace-nowrap ${
                    showPartyRecents ? "text-white/75" : "text-white/44 hover:text-white/82"
                  }`}
                >
                  <span>{isAr ? "الأخيرة" : "Recents"}</span>
                  {!showPartyRecents && hasAnyLiveRecentRoom && (
                    <span
                      aria-label={isAr ? "نشاط مباشر في الغرف الأخيرة" : "Live activity in recent rooms"}
                      className="w-[5px] h-[5px] rounded-full bg-emerald-400/90 shrink-0"
                    />
                  )}
                  <AppChevronIcon
                    direction="down"
                    size={11}
                    className={`transition-transform duration-300 ease-out ${
                      showPartyRecents ? "rotate-180 text-white/70" : "text-white/38"
                    }`}
                  />
                </button>

                <AnimatedCollapse
                  open={showPartyRecents}
                  variant="liquid"
                  durationMs={380}
                  className="w-full"
                  innerClassName="pt-2.5 pb-1"
                >
                  {recentRoomsStorageError && (
                    <div className="text-[10.5px] text-warn text-center pb-1.5">
                      {isAr ? "تعذّر حفظ التغييرات على القرص" : "Could not save changes to disk"}
                    </div>
                  )}
                  <div
                    ref={recentsScrollRef}
                    onScroll={syncRecentsScrollMask}
                    data-mask-top={recentsScrollMask.top ? "true" : undefined}
                    data-mask-bottom={recentsScrollMask.bottom ? "true" : undefined}
                    aria-label={isAr ? "الغرف الأخيرة" : "Recent rooms"}
                    className="ep-menu-scroll ep-recents-scroll -me-3 pe-3 ps-1 space-y-2 max-h-[248px] overflow-y-auto py-1"
                  >
                    {sortedRecentRooms.map((room, idx) =>
                      renderRoomListRow(room, {
                        variant: "card",
                        staggerIndex: idx,
                      }),
                    )}
                  </div>
                </AnimatedCollapse>
              </div>
            )}

            </div>
            <div
              aria-hidden="true"
              className="ep-party-spacer"
              style={{ flexGrow: 1 }}
            />
          </div>
        )}
        {error && (
          <div
            role="alert"
            data-tone="error"
            className="ep-notif-card anim-pop-in relative z-20 mt-3 inline-flex items-center gap-2.5 px-3 py-2 text-[12.5px] text-rose-50 text-start max-w-[480px]"
          >
            <span aria-hidden="true" className="ep-notif-badge">
              <AppAlertIcon variant="error" size={15} />
            </span>
            <span className="leading-snug flex-1 min-w-0">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label={isAr ? "إغلاق التنبيه" : "Dismiss error"}
              className="ep-press h-6 w-6 rounded-full inline-flex items-center justify-center text-rose-100/70 hover:text-white hover:bg-white/[0.1] shrink-0 cursor-pointer"
            >
              <AppCloseIcon size={12} />
            </button>
          </div>
        )}
      </main>

      <div className="relative z-10" aria-hidden="true" />

      {dragBanner.mounted && (
        <div
          dir={dir}
          role="status"
          className={`ep-glass-sheet ${
            dragBanner.exiting ? "anim-pop-out" : "anim-pop-in"
          } pointer-events-none fixed bottom-7 left-1/2 -translate-x-1/2 z-40 rounded-full px-5 py-2.5 flex items-center gap-2.5 border border-accent/55`}
        >
          <OpenMediaIcon size={20} className="shrink-0" />
          <span className="text-xs font-medium text-white">
            {isAr
              ? "أفلت فيديو أو مجلد موسم كامل لفتحه"
              : "Drop a video or full season folder to open"}
          </span>
        </div>
      )}

      <ContextMenu
        position={contextMenu}
        entries={lobbyContextEntries}
        onClose={() => setContextMenu(null)}
      />

      <ContextMenu
        position={roomContextMenu ? { x: roomContextMenu.x, y: roomContextMenu.y } : null}
        entries={roomContextEntries}
        onClose={() => setRoomContextMenu(null)}
      />

      <AvatarStudioHost
        value={avatarId}
        onChange={setAvatarId}
        parentOpen={editingName}
        openStudioSeq={openStudioSeq}
        onStudioModeChange={setAvatarStudioOpen}
      />
    </div>
  );
}
