import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AppArrowIcon,
  AppChevronIcon,
  AppCloseIcon,
  AppCopiedBadgeIcon,
  AppDownloadIcon,
  AppEditIcon,
  AppFriendsHubIcon,
  AppKeyboardIcon,
  AppKeyIcon,
  AppLockIcon,
  AppMagicWandIcon,
  AppPinIcon,
  AppResetIcon,
  AppSparkleIcon,
  ContinuePosterPlaceholderIcon,
  ContinueSoloBadgeIcon,
  RoomCodeCopyIcon,
  RoomDeleteIcon,
  RoomLiveWaveIcon,
  RoomPinIcon,
} from "./ui/AppIcons";
import { MenuMediaDiscIcon } from "./ui/MenuIcons";
import {
  PartyCopyIcon,
  PartyHostIcon,
  PartyPasteIcon,
  PlayerEpisodesIcon,
  PlayerEyeIcon,
  PlayerSettingsIcon,
} from "./ui/PlayerIcons";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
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
import { createTargetSocketManager } from "../lib/networkRecovery";
import {
  formatInviteClipboardText,
  parseInviteLink,
} from "../lib/inviteLinks";
import {
  checkLocalFilesExist,
  dpapiProtectSecret,
  getRoomWatchTargets,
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
  isEpisodeCodeKey,
  pickInitialSeriesIndex,
  type SeriesProgressEntry,
} from "../lib/seriesProgress";
import { isTextEntryElement } from "../lib/shortcuts";
import { playSoundCue } from "../lib/soundEffects";
import {
  DEFAULT_ENDPOINT,
  formatServerDisplayName,
} from "../lib/syncStatusDisplay";
import { syncPrewarm } from "../lib/syncplay";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import {
  resolveDisplayNameLabel,
  sanitizeRoomCodeInput,
  sanitizeUsername,
} from "../lib/webviewHardening";
import { useAppStore } from "../store/useAppStore";
import { useFriendsStore } from "../store/useFriendsStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import {
  getRecentRoomMediaLabel,
  normalizeRecentServerHost,
  sortRecentRooms,
  useRecentRoomsStore,
  type RecentRoomEntry,
} from "../store/useRecentRoomsStore";
import { useResumeStore } from "../store/useResumeStore";
import { useSeriesProgressStore } from "../store/useSeriesProgressStore";
import { useUpdaterStore } from "../store/useUpdaterStore";
import { TitleBar } from "./TitleBar";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { ContextMenu, type ContextMenuEntry } from "./ui/ContextMenu";
import { GlassSwitchTrack } from "./ui/GlassSwitch";
import { OpenMediaIcon, WatchPartyIcon } from "./ui/LobbyIcons";
import { LogoMark } from "./ui/LogoMark";
import { OtpCodeInput } from "./ui/OtpCodeInput";
import {
  AvatarPicker,
  ProfileAvatar,
  resolveAvatarAccentRgb,
  resolvePeerAvatarId,
  type AvatarId,
} from "./ui/ProfileAvatar";
import { GlassHoverTip } from "./ui/GlassHoverTip";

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

  const showTitle =
    (mediaLabel || "")
      .replace(/\s*·\s*(?:S\d{1,3}E\d{1,4}|E\d{1,4})\s*$/i, "")
      .replace(/\s+(?:S\d{1,3}E\d{1,4}|E\d{1,4})\s*$/i, "")
      .trim() ||
    seriesEntry?.folderName?.trim() ||
    candidateText;

  const seasonPrefix = season !== null ? `S${season} · ` : "";
  const counterText =
    currentEp !== null
      ? totalEpisodes !== null
        ? `${seasonPrefix}Ep ${currentEp} / ${totalEpisodes}`
        : `${seasonPrefix}Ep ${currentEp}`
      : totalEpisodes !== null
        ? `${totalEpisodes} eps`
        : "";

  const compactCounterText =
    currentEp !== null
      ? totalEpisodes !== null
        ? `${seasonPrefix}${currentEp}/${totalEpisodes}`
        : season !== null
          ? `S${String(season).padStart(2, "0")}E${String(currentEp).padStart(2, "0")}`
          : `Ep ${currentEp}`
      : totalEpisodes !== null
        ? `${totalEpisodes} eps`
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
}: {
  occupancy: RoomOccupancyDto | undefined;
  localUsername: string;
  localAvatarId: AvatarId;
  peerAvatars: Record<string, AvatarId>;
  friendUsernames?: ReadonlySet<string>;
  compact?: boolean;
  variant?: "pill" | "strip";
  showHoverRoster?: boolean;
}) {
  const peers = resolveOccupancyPeers(occupancy);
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

  const visibleAvatars = peers.slice(0, 2);
  const overflowCount = Math.max(0, totalCount - visibleAvatars.length);
  const tooltip =
    peers.length > 0
      ? `${peers
          .slice(0, 6)
          .map((p) => p.username)
          .join(", ")}${totalCount > 6 ? ` +${totalCount - 6}` : ""}${
          occupancy.activeMediaHint ? ` · ${occupancy.activeMediaHint}` : ""
        }`
      : `${totalCount} ${totalCount === 1 ? "person" : "people"} live`;

  const canHoverRoster = showHoverRoster && peers.length > 0;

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
        ...(vh - waveRect.bottom >= 44
          ? { top: waveRect.bottom + 14 }
          : { bottom: vh - waveRect.top + 14 }),
        zIndex: 70,
      }
    : undefined;

  const rosterPortal = rosterOpen && popoverStyle && typeof document !== "undefined"
    ? createPortal(
        <div
          ref={rosterPopoverRef}
          role={variant === "strip" ? "dialog" : "tooltip"}
          aria-label="People in room"
          style={popoverStyle}
          onClick={(e) => e.stopPropagation()}
          className={`ep-live-roster-popover ${
            variant === "strip" ? "ep-live-roster-menu" : ""
          } anim-pop-in rounded-2xl p-3 space-y-2.5`}
        >
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-white/48 shrink-0">
              In room · {totalCount}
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
                    <span className="px-1.5 py-[1px] rounded-full bg-accent/18 border border-accent-soft/25 text-[9.5px] font-medium text-accent-soft shrink-0">
                      Friend
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {totalCount > peers.length && (
            <div className="px-1 pt-0.5 text-[10.5px] text-white/46">
              +{totalCount - peers.length} more watching
            </div>
          )}
        </div>,
        document.body,
      )
    : null;

  const waveTipPortal = waveHover && waveTipStyle && typeof document !== "undefined"
    ? createPortal(
        <div
          role="tooltip"
          style={waveTipStyle}
          className="ep-live-roster-popover rounded-full px-2.5 py-1 inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          <RoomLiveWaveIcon size={12} />
          <span className="text-[11px] font-semibold text-emerald-300 num">
            {totalCount} live
          </span>
          <span className="text-[11px] text-white/80">in room</span>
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
              <span className="flex items-center gap-1.5 pl-0.5 py-0.5 shrink-0">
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
                            Friend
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
                  aria-label={`Show all ${totalCount} people in room`}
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
            <span className="ep-presence-chip ep-presence-chip-in h-[22px] px-2.5 rounded-full inline-flex items-center text-[11px] font-medium text-white/85 num">
              <span key={totalCount} className="ep-presence-count-pop">
                {totalCount} watching
              </span>
            </span>
          )}
        </span>
        <span
          ref={waveRef}
          aria-label={`${totalCount} live in room`}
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
      title={canHoverRoster ? undefined : tooltip}
      aria-label={tooltip}
      onMouseEnter={canHoverRoster ? openRoster : undefined}
      onMouseLeave={canHoverRoster ? closeRoster : undefined}
      className="inline-flex items-center gap-1.5 shrink-0 cursor-default"
    >
      {visibleAvatars.length > 0 ? (
        <span className="flex items-center gap-1 pl-0.5 py-0.5 shrink-0">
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
                    size={compact ? 18 : 20}
                    className={isFriend ? "ep-presence-friend-ring" : "ep-presence-stack-ring"}
                  />
                </span>
              );
            })}
          </span>
          {overflowCount > 0 && (
            <span
              className={`ep-presence-bubble ep-presence-chip-in ep-presence-stack-ring rounded-full inline-flex items-center justify-center font-semibold text-white/85 num shrink-0 ${
                compact ? "h-[18px] min-w-[18px] px-1 text-[9.5px]" : "h-5 min-w-5 px-1 text-[10px]"
              }`}
            >
              <span key={overflowCount} className="ep-presence-count-pop">
                +{overflowCount}
              </span>
            </span>
          )}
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
      <span className="ep-live-wave-in inline-flex shrink-0">
        <RoomLiveWaveIcon size={compact ? 14 : 15} />
      </span>
      {rosterPortal}
    </span>
  );
}

function PinnedPresenceRow({
  hasPeople,
  occupancy,
  localUsername,
  localAvatarId,
  peerAvatars,
  friendUsernames,
}: {
  hasPeople: boolean;
  occupancy: RoomOccupancyDto | undefined;
  localUsername: string;
  localAvatarId: AvatarId;
  peerAvatars: Record<string, AvatarId>;
  friendUsernames?: ReadonlySet<string>;
}) {
  const lastLiveOccupancyRef = useRef<RoomOccupancyDto | undefined>(undefined);
  if (hasPeople && occupancy) {
    lastLiveOccupancyRef.current = occupancy;
  }
  const displayOccupancy = hasPeople ? occupancy : lastLiveOccupancyRef.current;

  return (
    <AnimatedCollapse
      open={hasPeople}
      variant="liquid"
      durationMs={260}
      innerClassName="pt-3"
    >
      <LivePresencePill
        variant="strip"
        occupancy={displayOccupancy}
        localUsername={localUsername}
        localAvatarId={localAvatarId}
        peerAvatars={peerAvatars}
        friendUsernames={friendUsernames}
        showHoverRoster={hasPeople}
      />
    </AnimatedCollapse>
  );
}

function HomeCardNav({
  value,
  onChange,
  homeLabel,
  roomsLiveDot = false,
}: {
  value: "home" | "rooms";
  onChange: (next: "home" | "rooms") => void;
  homeLabel: string;
  roomsLiveDot?: boolean;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Partial<Record<"home" | "rooms", HTMLButtonElement | null>>>({});
  const [thumb, setThumb] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    const measure = () => {
      const track = trackRef.current;
      const active = btnRefs.current[value];
      if (!track || !active) return;
      setThumb({
        left: active.offsetLeft,
        width: active.offsetWidth,
        ready: true,
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    if (trackRef.current) ro.observe(trackRef.current);
    if (btnRefs.current.home) ro.observe(btnRefs.current.home);
    if (btnRefs.current.rooms) ro.observe(btnRefs.current.rooms);
    return () => ro.disconnect();
  }, [value, homeLabel]);

  const tabs: Array<{ key: "home" | "rooms"; label: string }> = [
    { key: "home", label: homeLabel },
    { key: "rooms", label: "Rooms" },
  ];

  return (
    <div
      ref={trackRef}
      role="tablist"
      aria-label="Home card view"
      className="ep-mini-nav relative inline-flex items-center gap-0.5 h-[30px] p-[3px] rounded-full shrink-0"
    >
      <span
        aria-hidden="true"
        className="ep-mini-nav-thumb pointer-events-none absolute top-[3px] bottom-[3px] left-0 rounded-full"
        style={{
          width: thumb.width,
          transform: `translate3d(${thumb.left}px, 0, 0)`,
          opacity: thumb.ready ? 1 : 0,
        }}
      />
      {tabs.map((tab) => {
        const active = tab.key === value;
        const showDot = tab.key === "rooms" && roomsLiveDot && value === "home";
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
            className={`relative z-10 h-6 px-3.5 rounded-full inline-flex items-center gap-1.5 text-[11.5px] font-medium tracking-[-0.005em] transition-colors duration-150 cursor-pointer select-none ${
              active ? "text-white/95" : "text-white/48 hover:text-white/78"
            }`}
          >
            <span>{tab.label}</span>
            {showDot && <RoomLiveWaveIcon size={11} className="shrink-0" />}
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
  const autoCheckUpdates = useAppStore((s) => s.autoCheckUpdates);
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

  const initUpdater = useUpdaterStore((s) => s.init);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);

  const toggleFriendsDrawer = useFriendsStore((s) => s.toggleDrawer);
  const friendsDrawerOpen = useFriendsStore((s) => s.drawerOpen);
  const friendsList = useFriendsStore((s) => s.friends);
  const friendNameSet = useMemo(() => {
    const set = new Set<string>();
    for (const f of friendsList) {
      const clean = f.username.trim().toLowerCase();
      if (clean) set.add(clean);
    }
    return set;
  }, [friendsList]);
  const incomingFriendRequests = useFriendsStore((s) => s.incomingRequests.length);
  const onlineFriendsCount = useMemo(
    () => friendsList.filter((f) => f.online).length,
    [friendsList],
  );
  const friendsBadgeCount = useMemo(
    () =>
      incomingFriendRequests +
      friendsList.reduce((acc, f) => acc + f.unreadCount, 0),
    [friendsList, incomingFriendRequests],
  );

  const [lobbyView, setLobbyView] = useState<"entry" | "party">("entry");
  const [draftRoomCode, setDraftRoomCode] = useState(() => generateRoomCode());
  const [joinInput, setJoinInput] = useState("");
  const [verifyingJoin, setVerifyingJoin] = useState(false);
  const [standardRoomName, setStandardRoomName] = useState(false);
  const [hostOnlyCreate, setHostOnlyCreate] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [avatarStudioOpen, setAvatarStudioOpen] = useState(false);
  const [homeCardView, setHomeCardView] = useState<"home" | "rooms">("home");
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
  const [probingPinned, setProbingPinned] = useState(false);
  const [missingFilePaths, setMissingFilePaths] = useState<Record<string, boolean>>({});
  const lastProbeAtRef = useRef(0);
  const liveWatchCountRef = useRef(0);
  const probingPinnedRef = useRef(false);
  const probeTargetRoomsRef = useRef<RecentRoomEntry[]>([]);
  const watchTargetRoomsRef = useRef<RecentRoomEntry[]>([]);
  const verifyTimerRef = useRef<number | null>(null);
  const verifyCancelRef = useRef<(() => void) | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const roomCopyTimerRef = useRef<number | null>(null);
  const passwordCopyTimerRef = useRef<number | null>(null);
  const joiningMediaRef = useRef(false);
  const profileRef = useRef<HTMLDivElement | null>(null);
  const homePaneRef = useRef<HTMLDivElement | null>(null);
  const roomsPaneRef = useRef<HTMLDivElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const prewarmedEndpointRef = useRef<string | null>(null);
  const prewarmedJoinRef = useRef<string | null>(null);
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

  const pinnedRooms = recentRooms.filter((r) => r.pinned);
  const featuredPinnedRoom = pinnedRooms[0] ?? null;
  const unpinnedRooms = recentRooms.filter((r) => !r.pinned);
  const quickRecentRooms = sortRecentRooms(recentRooms).slice(0, 5);
  const continueItems = buildContinueWatchingItems(seriesMap, resumeEntries, recentRooms, 1);
  const effectiveCardView: "home" | "rooms" =
    homeCardView === "rooms" || (!featuredPinnedRoom && continueItems.length === 0)
      ? "rooms"
      : "home";
  const hasOtherLiveRoom = quickRecentRooms.some(
    (r) =>
      r.id !== featuredPinnedRoom?.id &&
      Boolean(occupancyById[r.id]?.ok && occupancyById[r.id].onlineCount > 0),
  );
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
  const watchTargetRooms = useMemo(
    () =>
      effectiveCardView === "rooms"
        ? quickRecentRooms
        : featuredPinnedRoom
          ? [featuredPinnedRoom]
          : [],
    [effectiveCardView, quickRecentRooms, featuredPinnedRoom],
  );
  watchTargetRoomsRef.current = watchTargetRooms;
  const watchTargetsKey = watchTargetRooms.map((r) => r.id).join("|");
  const profilePopover = useAnimatedPresence(editingName, 170);
  const dragBanner = useAnimatedPresence(isDragActive, 170);

  useEffect(() => {
    if (lobbyView !== "party" || !isDesktop()) return;
    const ep = (serverEndpoint || DEFAULT_ENDPOINT).trim();
    const key = `${ep}|${draftRoomCode}`;
    if (!ep || prewarmedEndpointRef.current === key) return;
    prewarmedEndpointRef.current = key;
    void syncPrewarm(ep, draftRoomCode);
  }, [lobbyView, serverEndpoint, draftRoomCode]);

  useEffect(() => {
    if (lobbyView !== "party" || !isDesktop() || standardRoomName) return;
    const code = joinInput.trim();
    if (!/^\d{6}$/.test(code)) return;
    const ep = (serverEndpoint || DEFAULT_ENDPOINT).trim();
    const key = `${ep}|${code}`;
    if (!ep || prewarmedJoinRef.current === key) return;
    const timer = window.setTimeout(() => {
      prewarmedJoinRef.current = key;
      void syncPrewarm(ep, code);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [lobbyView, standardRoomName, joinInput, serverEndpoint]);

  const probeRoomListOccupancy = async (
    targetRooms: readonly RecentRoomEntry[],
    force = false,
  ) => {
    if (!isDesktop() || targetRooms.length === 0 || probingPinnedRef.current) return;
    const now = Date.now();
    if (!force && now - lastProbeAtRef.current < 2_500) return;
    lastProbeAtRef.current = now;
    probingPinnedRef.current = true;
    setProbingPinned(true);
    try {
      const results = await probePinnedRooms(
        targetRooms.slice(0, 8).map((r) => ({
          id: r.id,
          serverHost: r.serverHost,
          roomName: r.roomName,
          literalRoom: r.literalRoom,
        })),
      );
      setOccupancyById((prev) => {
        const next = { ...prev };
        for (const item of results) {
          next[item.id] = item;
        }
        return next;
      });
    } catch {
      // Probe failures are non-fatal (rate limit or offline)
    } finally {
      probingPinnedRef.current = false;
      setProbingPinned(false);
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
      if (document.visibilityState !== "visible") return;
      if (probeTargetRoomsRef.current.length === 0) return;
      if (liveWatchCountRef.current > 0 && Date.now() - lastProbeAtRef.current < 25_000) {
        return;
      }
      void refreshAllOccupancy(false);
    }, 4_000);
    const onWake = () => {
      if (document.visibilityState === "visible" && probeTargetRoomsRef.current.length > 0) {
        void refreshAllOccupancy(true);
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
    if (!isDesktop() || lobbyView !== "entry" || !watchTargetsKey) {
      liveWatchCountRef.current = 0;
      return;
    }

    let disposed = false;
    const socketManager = createTargetSocketManager({
      createSocket: (wsUrl) => new WebSocket(wsUrl),
      isVisible: () => !disposed && document.visibilityState === "visible",
      onOpenCountChange: (openCount) => {
        liveWatchCountRef.current = openCount;
      },
      onMessage: (id, data) => {
        if (disposed || typeof data !== "string" || data === "pong") return;
        try {
          const msg = JSON.parse(data) as {
            t?: string;
            onlineCount?: number;
            usernamesPreview?: unknown;
            peersPreview?: unknown;
            activeMediaHint?: unknown;
          };
          if (msg?.t !== "occupancy" || typeof msg.onlineCount !== "number") return;
          const usernamesPreview = Array.isArray(msg.usernamesPreview)
            ? msg.usernamesPreview.filter((u): u is string => typeof u === "string")
            : [];
          const peersPreview = Array.isArray(msg.peersPreview)
            ? msg.peersPreview
                .filter(
                  (p): p is { username: string; avatarId?: string | null } =>
                    Boolean(p && typeof p === "object" && typeof (p as { username?: unknown }).username === "string"),
                )
                .map((p) => ({
                  username: p.username,
                  avatarId: typeof p.avatarId === "string" ? p.avatarId : null,
                }))
            : [];
          const nextOcc: RoomOccupancyDto = {
            id,
            ok: true,
            onlineCount: msg.onlineCount,
            usernamesPreview,
            peersPreview,
            activeMediaHint: typeof msg.activeMediaHint === "string" ? msg.activeMediaHint : null,
            checkedAt: Date.now(),
          };
          setOccupancyById((prev) => ({ ...prev, [id]: nextOcc }));
        } catch {
          // Ignore malformed watcher payload
        }
      },
    });

    const connectAll = async () => {
      if (disposed || document.visibilityState !== "visible") return;
      try {
        const targets = await getRoomWatchTargets(
          watchTargetRoomsRef.current.map((r) => ({
            id: r.id,
            serverHost: r.serverHost,
            roomName: r.roomName,
            literalRoom: r.literalRoom,
          })),
        );
        if (disposed || document.visibilityState !== "visible") return;
        for (const t of targets) {
          socketManager.openTargetSocket(t.id, t.wsUrl);
        }
      } catch {
        // Non-fatal fallback: 4s HTTP /peek interval keeps polling
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void connectAll();
      } else {
        socketManager.closeAllSockets();
      }
    };

    const onOnline = () => {
      if (document.visibilityState === "visible") {
        void connectAll();
      }
    };

    if (document.visibilityState === "visible") {
      void connectAll();
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      socketManager.dispose();
    };
  }, [lobbyView, effectiveCardView, watchTargetsKey]);

  useEffect(() => {
    if (!isDesktop() || homeCardView !== "rooms" || quickRecentRooms.length === 0) return;
    void refreshAllOccupancy(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeCardView]);

  useEffect(() => {
    if (quickRecentRooms.length === 0 && homeCardView === "rooms") {
      setHomeCardView("home");
    }
  }, [quickRecentRooms.length, homeCardView]);

  useLayoutEffect(() => {
    const el = effectiveCardView === "rooms" ? roomsPaneRef.current : homePaneRef.current;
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
    setError("Enter the room password to join.");
    const timer = window.setTimeout(() => {
      passwordInputRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [pendingDeepLinkPasswordRoomId, recentRooms, setPendingDeepLinkPasswordRoomId, setServerEndpoint]);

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
  }, [lobbyView]);

  useEffect(() => {
    if (homeCardView !== "rooms") return;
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
    if (!editingName) return;
    const onPointerDown = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setEditingName(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setEditingName(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [editingName]);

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
    void (async () => {
      await initUpdater();
      if (autoCheckUpdates) {
        await checkForUpdates(true);
      }
    })();
  }, [initUpdater, checkForUpdates, autoCheckUpdates]);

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
              setError("No playable video or season folder found in dropped items.");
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
      setError("Enter a display name first so friends recognize you.");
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
  const roomPosterSpecs = quickRecentRooms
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
      setError("Enter the room password to join.");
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
        setError("That movie file was moved or deleted.");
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
      setError("Could not open movie file.");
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
        title: `Locate "${entry.folderName}"`,
      });
      const dir = typeof picked === "string" ? picked : null;
      if (!dir) return;
      const scan = await scanMediaPaths([dir]);
      if (scan.items.length === 0) {
        setError("No video files found in that folder.");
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
        title: "Open Media File(s)",
        filters: [
          {
            name: "Video Files",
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
      setError(formatUserError(err, "Could not open media file."));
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
            setError(check.errorMessage ?? "Room not found.");
            return;
          }
          setServerPassword("");
          enterRoom(cleaned, false, false);
        } catch (err) {
          if (!cancelled) {
            setError(formatUserError(err, "Could not verify room."));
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
      const clip = await navigator.clipboard.readText();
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
      const digits = clip.replace(/\D/g, "").slice(0, 6);
      if (!digits) {
        setError("Clipboard does not contain a 6-digit room code or invite link.");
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

  const handleCreateRoom = () => {
    roomTransitionGuard.runSync(() => {
      if (!ensureValidName()) return;
      try {
        const text = formatInviteClipboardText(draftRoomCode, false, serverEndpoint);
        void navigator.clipboard?.writeText(text).catch(() => undefined);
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
          ? "Enter the exact Syncplay room name to join."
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
            setError(check.errorMessage ?? "Room not found.");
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

      if (!room.hasPassword) {
        setServerPassword("");
        setPasswordRoomId(null);
        setPendingRecentHostOnly(false);
        const loaded = await loadMediaForRecentRoom(room);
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
        const loaded = await loadMediaForRecentRoom(room);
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
        setError("Enter the room password to join.");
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
        const loaded = await loadMediaForRecentRoom(room);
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
        title: "Choose Season Folder",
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
        setError("No playable video files found inside the selected folder.");
      }
    } catch (err) {
      setError(formatUserError(err, "Could not open season folder."));
    } finally {
      setOpeningMedia(false);
    }
  };

  const hasJoinCode = joinInput.trim().length > 0;

  const lobbyContextEntries: ContextMenuEntry[] = [
    {
      type: "label",
      id: "lobby-lbl-watch",
      text: "Quick Start",
    },
    {
      id: "open-media",
      label: "Open Media File(s)…",
      icon: <MenuMediaDiscIcon size={14} className="text-accent-soft" />,
      accent: true,
      onSelect: () => void handleOpenMediaSolo(),
    },
    {
      id: "open-folder",
      label: "Choose Season Folder…",
      icon: <PlayerEpisodesIcon size={14} />,
      onSelect: () => void handleOpenFolderSolo(),
    },
    {
      id: "party-view",
      label: lobbyView === "party" ? "Back to Main Lobby" : "Start or Join Watch Party",
      icon: <WatchPartyIcon bare size={14} />,
      onSelect: () => setLobbyView(lobbyView === "party" ? "entry" : "party"),
    },
    { type: "divider", id: "lobby-div" },
    {
      type: "label",
      id: "lobby-lbl-app",
      text: "System",
    },
    {
      id: "edit-profile",
      label: "Edit Profile & Avatar",
      icon: <AppEditIcon size={14} />,
      onSelect: () => setEditingName(true),
    },
    {
      type: "submenu",
      id: "lobby-sub-prefs",
      label: "Settings & Help",
      icon: <PlayerSettingsIcon size={14} />,
      children: [
        {
          id: "preferences",
          label: "Preferences…",
          icon: <AppSparkleIcon size={14} className="text-accent-soft" />,
          onSelect: () => openSettings("prefs"),
        },
        {
          id: "check-updates",
          label: "Check for Updates…",
          icon: <AppDownloadIcon size={14} />,
          onSelect: () => openSettings("updates"),
        },
        {
          id: "shortcuts",
          label: "Keyboard Shortcuts…",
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
            label: "Join Room",
            accent: true,
            icon: <WatchPartyIcon bare size={14} />,
            onSelect: () => void handleJoinRecentRoom(targetRoom),
          },
          {
            id: "room-copy",
            label: "Copy Room Code",
            icon: <RoomCodeCopyIcon size={14} />,
            onSelect: () => void handleCopyRoomInvite(targetRoom),
          },
          {
            id: "room-pin",
            label: targetRoom.pinned ? "Unpin Room" : "Pin Room",
            icon: <RoomPinIcon size={14} pinned={Boolean(targetRoom.pinned)} />,
            onSelect: () => togglePinRecentRoom(targetRoom.id),
          },
          { type: "divider", id: "room-ctx-div" },
          {
            id: "room-remove",
            label: "Remove from Home",
            danger: true,
            icon: <RoomDeleteIcon size={14} />,
            onSelect: () => removeRecentRoom(targetRoom.id),
          },
        ];
        if (recentRooms.length > 1) {
          entries.push({
            id: "room-clear-all",
            label: "Clear All Rooms",
            danger: true,
            icon: <RoomDeleteIcon size={14} />,
            onSelect: () => clearAllRecentRooms(),
          });
        }
        return entries;
      })()
    : [];

  const getRoomDisplayFields = (room: RecentRoomEntry) => {
    const occ = occupancyById[room.id];
    const hasPeople = Boolean(occ?.ok && occ.onlineCount > 0);
    const occTooltip = hasPeople
      ? `${occ.usernamesPreview.join(", ")}${occ.activeMediaHint ? ` · ${occ.activeMediaHint}` : ""}`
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
        ? `Open ${getFileDisplayName(room.lastFilePath)}`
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
      clickTitle,
    } = getRoomDisplayFields(room);

    const isCopied = copiedRoomId === room.id;
    const activePosterUrl =
      room.id === featuredPinnedRoom?.id &&
      pinnedPosterUrl &&
      pinnedPosterFailedKey !== pinnedPosterKey
        ? pinnedPosterUrl
        : null;

    return (
      <div key={room.id} className="relative px-4 py-3.5">
        {activePosterUrl && (
          <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
            <img
              src={activePosterUrl}
              alt=""
              className="w-full h-full object-cover scale-125 blur-2xl opacity-[0.11] saturate-140"
            />
            <div className="ep-pinned-poster-scrim absolute inset-0" />
          </div>
        )}

        <div className="relative z-[1] flex items-start gap-3.5">
          {activePosterUrl && (
            <img
              src={activePosterUrl}
              alt=""
              onError={() => {
                if (pinnedPosterKey) setPinnedPosterFailedKey(pinnedPosterKey);
              }}
              className="w-[46px] h-[68px] rounded-[11px] object-cover bg-white/[0.06] ring-1 ring-white/[0.16] shadow-[0_8px_20px_-4px_rgba(0,0,0,0.65)] shrink-0 mt-0.5"
            />
          )}

          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex-1 min-w-0 flex items-center gap-1.5">
                <button
                  type="button"
                  title={clickTitle}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleJoinRecentRoom(room);
                  }}
                  className="min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
                >
                  <bdi
                    dir="auto"
                    className={`truncate text-[15.5px] font-semibold tracking-[-0.015em] text-white leading-snug ${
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
                          ? "Password saved on this PC"
                          : "Password protected"
                      }
                    />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={isCopied ? "Room code copied" : `Copy room code (${codeLabel})`}
                  title={isCopied ? "Room code copied" : `Copy code · ${codeLabel}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCopyRoomInvite(room);
                  }}
                  className={`ep-press h-5 w-5 rounded-full inline-flex items-center justify-center cursor-pointer shrink-0 ${
                    isCopied
                      ? "text-emerald-300 bg-emerald-400/12 opacity-100"
                      : "text-white/42 opacity-60 group-hover:opacity-100 hover:text-white hover:bg-white/[0.08]"
                  }`}
                >
                  <RoomCodeCopyIcon size={12.5} copied={isCopied} />
                </button>
              </div>

              <button
                type="button"
                aria-label="Unpin room"
                title="Unpin room"
                onClick={(e) => {
                  e.stopPropagation();
                  togglePinRecentRoom(room.id);
                }}
                className="ep-press ep-pinned-pill h-6 w-6 rounded-full inline-flex items-center justify-center text-amber-300 hover:text-amber-200 cursor-pointer shrink-0"
              >
                <span key={room.pinned ? "pinned" : "unpinned"} className="ep-pin-pop inline-flex items-center justify-center">
                  <RoomPinIcon size={12.5} pinned />
                </span>
              </button>
            </div>

            {seriesProgress ? (
              <div className="mt-1.5">
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[12.5px] font-medium text-white/88 truncate">
                      {seriesHostLabel
                        ? `${seriesProgress.showTitle} · ${seriesHostLabel}`
                        : seriesProgress.showTitle}
                    </span>
                    {seriesProgress.season !== null && (
                      <span className="inline-flex items-center h-[18px] px-1.5 rounded-[5px] bg-white/[0.07] ring-1 ring-white/[0.08] text-[10.5px] font-medium leading-none text-white/68 num shrink-0">
                        {`S${seriesProgress.season}`}
                      </span>
                    )}
                  </div>
                  {seriesProgress.counterText && (
                    <span className="pr-1 text-[11px] font-medium num shrink-0">
                      {seriesProgress.currentEp !== null ? (
                        <span className="text-white/90 font-semibold">{`EP${seriesProgress.currentEp}`}</span>
                      ) : (
                        <span className="text-white/75">{seriesProgress.counterText}</span>
                      )}
                    </span>
                  )}
                </div>
              </div>
            ) : subLabel ? (
              <div className="mt-1 text-[12.5px] text-white/68 truncate">
                {subLabel}
              </div>
            ) : (
              <div className="mt-1 text-[12px] text-white/44 truncate">
                {room.nickname ? (
                  <span className="font-mono num tracking-[0.04em]">{codeLabel}</span>
                ) : (
                  "Pinned room · Ready to join"
                )}
              </div>
            )}
          </div>
        </div>

        <div className="relative z-[1]">
          <PinnedPresenceRow
            hasPeople={hasPeople}
            occupancy={occ}
            localUsername={username}
            localAvatarId={avatarId}
            peerAvatars={peerAvatars}
            friendUsernames={friendNameSet}
          />
        </div>
      </div>
    );
  };

  const renderCompactRoomRow = (room: RecentRoomEntry) => {
    const {
      occ,
      codeLabel,
      mediaLabel,
      roomLabel,
      seriesProgress,
      subLabel,
      seriesHostLabel,
      clickTitle,
    } = getRoomDisplayFields(room);

    const isCopied = copiedRoomId === room.id;
    const posterTitle = seriesProgress?.showTitle || mediaLabel || null;
    const posterKind: "series" | "movie" = seriesProgress ? "series" : "movie";
    const posterKey = posterTitle ? `${room.id}::${posterKind}::${posterTitle}` : "";
    const posterUrl =
      posterKey && roomPosterByKey[posterKey] && !failedRoomPosterKeys[posterKey]
        ? roomPosterByKey[posterKey]
        : null;

    return (
      <div
        key={room.id}
        role="button"
        tabIndex={0}
        title={clickTitle}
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
        className="ep-room-row group relative rounded-[14px] flex items-center gap-3 px-3 py-2.5 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30"
      >
        {posterUrl && (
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
            className="w-[28px] h-[40px] rounded-[7px] object-cover bg-white/[0.06] ring-1 ring-white/[0.14] shadow-[0_4px_12px_-3px_rgba(0,0,0,0.55)] shrink-0"
          />
        )}
        <div className="flex-1 min-w-0 flex flex-col gap-0.5">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <bdi
                dir="auto"
                className={`truncate text-[13.5px] font-semibold text-white/95 group-hover:text-white transition-colors ${
                  !room.nickname ? "font-mono num tracking-[0.04em]" : ""
                }`}
              >
                {roomLabel}
              </bdi>
              {room.hasPassword && (
                <AppLockIcon
                  size={10}
                  className="text-white/32 shrink-0"
                  aria-label={
                    room.encryptedPassword
                      ? "Password saved on this PC"
                      : "Password protected"
                  }
                />
              )}
              <button
                type="button"
                aria-label={isCopied ? "Room code copied" : `Copy room code (${codeLabel})`}
                title={isCopied ? "Room code copied" : `Copy code · ${codeLabel}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleCopyRoomInvite(room);
                }}
                className={`ep-press h-5 w-5 rounded-full inline-flex items-center justify-center cursor-pointer shrink-0 ${
                  isCopied
                    ? "text-emerald-300 bg-emerald-400/12 opacity-100"
                    : "text-white/40 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-white hover:bg-white/[0.08]"
                }`}
              >
                <RoomCodeCopyIcon size={12} copied={isCopied} />
              </button>
            </div>
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex items-center gap-1 shrink-0"
            >
              <LivePresencePill
                compact
                occupancy={occ}
                localUsername={username}
                localAvatarId={avatarId}
                peerAvatars={peerAvatars}
                friendUsernames={friendNameSet}
                showHoverRoster
              />
              <button
                type="button"
                aria-label="Remove room"
                title="Remove from Home"
                onClick={(e) => {
                  e.stopPropagation();
                  removeRecentRoom(room.id);
                }}
                className="ep-press h-6 w-6 rounded-full inline-flex items-center justify-center text-white/34 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-rose-300 hover:bg-rose-500/12 cursor-pointer shrink-0"
              >
                <RoomDeleteIcon size={12.5} />
              </button>
              <button
                type="button"
                aria-label={room.pinned ? "Unpin room" : "Pin room"}
                title={room.pinned ? "Unpin room" : "Pin room"}
                onClick={(e) => {
                  e.stopPropagation();
                  togglePinRecentRoom(room.id);
                }}
                className={`ep-press h-6 w-6 rounded-full inline-flex items-center justify-center cursor-pointer shrink-0 ${
                  room.pinned
                    ? "ep-pinned-pill text-amber-300 hover:text-amber-200"
                    : "text-white/32 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-white hover:bg-white/[0.08]"
                }`}
              >
                <span key={room.pinned ? "pinned" : "unpinned"} className="ep-pin-pop inline-flex items-center justify-center">
                  <RoomPinIcon size={12.5} pinned={Boolean(room.pinned)} />
                </span>
              </button>
            </div>
          </div>
          {seriesProgress ? (
            <div className="flex items-center justify-between gap-2 min-w-0">
              <span className="text-[12px] font-medium text-white/75 truncate">
                {seriesHostLabel
                  ? `${seriesProgress.showTitle} · ${seriesHostLabel}`
                  : seriesProgress.showTitle}
              </span>
              {seriesProgress.currentEp !== null ? (
                <span className="text-[11px] font-medium text-white/62 num shrink-0">
                  {`EP${seriesProgress.currentEp}`}
                </span>
              ) : (
                seriesProgress.compactCounterText && (
                  <span className="text-[11px] font-medium text-white/62 num shrink-0">
                    {seriesProgress.compactCounterText}
                  </span>
                )
              )}
            </div>
          ) : (
            subLabel && (
              <div className="text-[12px] text-white/58 truncate">
                {subLabel}
              </div>
            )
          )}
        </div>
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
            <button
              type="button"
              onClick={() => {
                if (editingName) {
                  commitUsername();
                }
                setEditingName((v) => !v);
              }}
              title="Edit your display name and profile avatar"
              aria-expanded={editingName}
              className={`ep-glass-pill ep-press h-8 inline-flex items-center gap-2.5 pl-1 pr-3 rounded-full cursor-pointer ${
                editingName ? "ring-1 ring-accent/65" : ""
              }`}
            >
              <ProfileAvatar avatarId={avatarId} size={24} />
              <span
                className={`text-xs font-medium max-w-[140px] truncate ${
                  sanitizeUsername(username) ? "text-primary" : "text-warn"
                }`}
              >
                {resolveDisplayNameLabel(username, "Set name")}
              </span>
              <AppEditIcon size={12} className="text-accent-soft opacity-85" />
            </button>
          }
          rightActions={
            <>
              <button
                type="button"
                data-active={friendsDrawerOpen ? "true" : "false"}
                data-unread={friendsBadgeCount > 0 ? "true" : "false"}
                onClick={() => {
                  setEditingName(false);
                  setAvatarStudioOpen(false);
                  toggleFriendsDrawer();
                }}
                aria-label="Friends & Direct Messages"
                title="Friends (Alt+F)"
                className={`ep-glass-pill ep-friends-orb-btn ep-press relative h-[26px] rounded-full inline-flex items-center justify-center cursor-pointer ${
                  friendsBadgeCount > 0
                    ? "px-2.5 gap-1.5 text-white"
                    : "w-[26px] text-secondary hover:text-white"
                }`}
              >
                <AppFriendsHubIcon size={14} active={friendsBadgeCount > 0 || friendsDrawerOpen} />
                {friendsBadgeCount > 0 ? (
                  <span className="inline-flex items-center gap-1">
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                    <span className="text-[11px] font-semibold text-white num leading-none">
                      {friendsBadgeCount > 9 ? "9+" : friendsBadgeCount}
                    </span>
                  </span>
                ) : onlineFriendsCount > 0 ? (
                  <span className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-ok" />
                ) : null}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingName(false);
                  setAvatarStudioOpen(false);
                  openSettings("prefs");
                }}
                aria-label="Preferences"
                className="ep-glass-pill ep-press h-[26px] inline-flex items-center gap-2 px-3 rounded-full text-xs font-medium text-secondary hover:text-white cursor-pointer"
              >
                <PlayerSettingsIcon size={14} />
                <span>Preferences</span>
              </button>
            </>
          }
        />

        {profilePopover.mounted && (
          <div
            role="dialog"
            aria-label="Edit profile and avatar"
            className={`ep-glass-sheet ${
              profilePopover.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
            } absolute left-4 top-12 z-50 ${
              avatarStudioOpen ? "w-[416px]" : "w-[368px]"
            } transition-[width] duration-250 max-w-[calc(100vw-2rem)] max-h-[calc(100vh-4rem)] overflow-hidden rounded-[24px] py-4 flex flex-col`}
          >
            <div
              className={`ep-menu-scroll flex-1 min-h-0 px-4 ${
                avatarStudioOpen
                  ? "overflow-hidden flex flex-col"
                  : "overflow-y-auto overflow-x-hidden space-y-3.5"
              }`}
            >
              <AnimatedCollapse
                open={!avatarStudioOpen}
                durationMs={220}
                className="-mx-2"
                innerClassName="px-2 pt-0.5 pb-1 space-y-3.5"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <ProfileAvatar
                      avatarId={avatarId}
                      size={38}
                      className="shrink-0 ring-2 ring-accent/60 shadow-[0_6px_18px_rgba(124,58,237,0.35)]"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">
                        {resolveDisplayNameLabel(username, "Set display name")}
                      </div>
                      <div className="text-[11px] text-secondary truncate">
                        Customize how friends see you
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      commitUsername();
                      setAvatarStudioOpen(false);
                      setEditingName(false);
                    }}
                    className="ep-glass-pill-active ep-press shrink-0 h-7 px-3 rounded-full text-[11px] font-semibold text-white cursor-pointer"
                  >
                    Done
                  </button>
                </div>

                <label className="block space-y-1.5">
                  <span className="text-[11px] font-medium text-secondary">
                    Display Name
                  </span>
                  <input
                    id="profile-display-name"
                    name="displayName"
                    type="text"
                    autoFocus
                    value={username}
                    maxLength={32}
                    placeholder="Enter your name..."
                    aria-label="Your display name"
                    onChange={(e) => {
                      setUsernameDraft(e.target.value);
                      if (error) setError(null);
                    }}
                    onBlur={() => commitUsername()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === "Escape") {
                        e.preventDefault();
                        commitUsername();
                        setAvatarStudioOpen(false);
                        setEditingName(false);
                      }
                    }}
                    className="ep-glass-input w-full h-9 px-3 rounded-xl text-xs text-primary placeholder:text-muted focus:outline-none"
                  />
                </label>
              </AnimatedCollapse>

              <AvatarPicker
                value={avatarId}
                onChange={setAvatarId}
                compact
                onStudioModeChange={setAvatarStudioOpen}
              />
            </div>
          </div>
        )}
      </div>

      {/* Main Centered Lobby */}
      <main className="relative z-10 flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col items-center px-5 py-6">
        {lobbyView === "entry" ? (
          <div key="entry" className="my-auto anim-fade-slide-up flex flex-col items-center gap-6">
            <div className="flex flex-col items-center text-center gap-2.5">
              <LogoMark size={46} />
              <div className="space-y-1">
                <h1 className="text-xl font-semibold tracking-tight text-white">
                  Epilod Party
                </h1>
                <p className="text-xs text-secondary">
                  Watch a movie solo or in sync with friends
                </p>
              </div>
            </div>

            {/* Strictly 2 sleek differentiated Liquid Glass pill buttons + aligned card */}
            <div className="inline-flex flex-col items-stretch gap-6 max-w-full">
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setDraftRoomCode(generateRoomCode());
                    setStandardRoomName(false);
                    setShowRoomPassword(false);
                    setError(null);
                    setLobbyView("party");
                  }}
                  className="ep-glass-btn-party ep-press h-11 pl-3 pr-5 rounded-full inline-flex items-center gap-2.5 text-[13px] font-medium text-white cursor-pointer"
                >
                  <WatchPartyIcon size={24} className="shrink-0" />
                  <span>Watch Party</span>
                </button>

                <button
                  type="button"
                  disabled={openingMedia}
                  onClick={() => void handleOpenMediaSolo()}
                  className="ep-glass-btn-media ep-press h-11 pl-3 pr-5 rounded-full inline-flex items-center gap-2.5 text-[13px] font-medium text-primary hover:text-white cursor-pointer disabled:opacity-60"
                >
                  <OpenMediaIcon size={24} className="shrink-0" />
                  <span>{openingMedia ? "Opening..." : "Open Media"}</span>
                </button>
              </div>

              {(featuredPinnedRoom || continueItems.length > 0 || quickRecentRooms.length > 0) && (() => {
                const showSwitcher =
                  quickRecentRooms.length > 0 &&
                  (Boolean(featuredPinnedRoom) || continueItems.length > 0);
                const isPinnedCard = effectiveCardView === "home" && Boolean(featuredPinnedRoom);
                const pinnedLive = Boolean(
                  isPinnedCard &&
                    featuredPinnedRoom &&
                    occupancyById[featuredPinnedRoom.id]?.ok &&
                    occupancyById[featuredPinnedRoom.id].onlineCount > 0,
                );
                return (
                  <div className="relative z-20 w-full flex flex-col gap-2.5">
                  <div
                    className={`relative flex items-center gap-3 ${
                      showSwitcher ? "justify-center" : "justify-between px-0.5"
                    }`}
                  >
                    {showSwitcher ? (
                      <HomeCardNav
                        value={effectiveCardView}
                        onChange={setHomeCardView}
                        homeLabel={featuredPinnedRoom ? "Pinned" : "Continue"}
                        roomsLiveDot={hasOtherLiveRoom}
                      />
                    ) : effectiveCardView === "rooms" ? (
                      <span
                        key="rooms-only"
                        className="anim-inline-label-in text-[11px] font-medium text-white/44"
                      >
                        Last 5 rooms
                      </span>
                    ) : featuredPinnedRoom ? (
                      <span
                        key="pinned-only"
                        className="anim-inline-label-in inline-flex items-center gap-1.5 text-[11px] font-medium text-white/44"
                      >
                        <AppPinIcon size={10.5} pinned className="text-accent-soft/75 shrink-0" />
                        <span>Pinned room</span>
                      </span>
                    ) : (
                      <span
                        key="continue-only"
                        className="anim-inline-label-in text-[11px] font-medium text-white/44"
                      >
                        Continue watching
                      </span>
                    )}
                    {showSwitcher && effectiveCardView === "rooms" ? (
                      <span
                        key="rooms-cap"
                        className="anim-inline-label-in absolute right-1 text-[11px] font-medium text-white/36"
                      >
                        Last 5 rooms
                      </span>
                    ) : effectiveCardView === "home" && !featuredPinnedRoom ? (
                      <span
                        key="offline-cap"
                        className={`anim-inline-label-in text-[11px] font-medium text-white/36 ${
                          showSwitcher ? "absolute right-1" : ""
                        }`}
                      >
                        Offline
                      </span>
                    ) : null}
                  </div>
                  <div
                    data-live={pinnedLive ? "true" : undefined}
                    onClick={
                      isPinnedCard && featuredPinnedRoom
                        ? () => void handleJoinRecentRoom(featuredPinnedRoom)
                        : undefined
                    }
                    onContextMenu={
                      isPinnedCard && featuredPinnedRoom
                        ? (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setContextMenu(null);
                            setRoomContextMenu({
                              x: e.clientX,
                              y: e.clientY,
                              room: featuredPinnedRoom,
                            });
                          }
                        : undefined
                    }
                    className={`relative w-full ep-liquid-card-soft rounded-[20px] overflow-hidden ${
                      isPinnedCard ? "ep-pinned-card group cursor-pointer" : ""
                    }`}
                  >
                    <div
                      className="ep-card-height-morph"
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
                            <div className="p-2 space-y-1.5">
                              {continueItems.map((item) => {
                      const isSeries = item.kind === "series" && Boolean(item.seriesEntry);
                      const isMissing = isSeries && missingSeriesKey === item.seriesEntry?.seriesKey;
                      const episodeOrKindLabel =
                        item.kind === "series"
                          ? item.badgeText?.replace(/^Resume\s+/i, "") || null
                          : null;
                      const seriesMetaLabel =
                        item.kind === "series"
                          ? item.seasonLabel && (!episodeOrKindLabel || !/^S\d+/i.test(episodeOrKindLabel))
                            ? episodeOrKindLabel
                              ? `${item.seasonLabel} · ${episodeOrKindLabel}`
                              : item.seasonLabel
                            : episodeOrKindLabel
                          : !item.timeLeftLabel
                            ? "Movie"
                            : null;
                      const posterUrl = !failedPosters[item.id] ? posterByItemId[item.id] : null;
                      return (
                        <div
                          key={item.id}
                          className="ep-menu-row relative rounded-xl px-3 py-2.5 flex flex-col gap-2 text-xs group"
                        >
                          <div className="flex items-center justify-between gap-2.5">
                            <button
                              type="button"
                              title="Resume offline"
                              onClick={() => {
                                if (item.kind === "series" && item.seriesEntry) {
                                  void handleContinueSeries(item.seriesEntry, { solo: true });
                                } else {
                                  void handleContinueMovie(item, { solo: true });
                                }
                              }}
                              className="flex-1 flex items-center gap-3 min-w-0 overflow-hidden text-left cursor-pointer"
                            >
                              {posterUrl ? (
                                <img
                                  src={posterUrl}
                                  alt=""
                                  onError={() => {
                                    setFailedPosters((prev) =>
                                      prev[item.id] ? prev : { ...prev, [item.id]: true },
                                    );
                                  }}
                                  className="w-10 h-[56px] rounded-lg object-cover bg-white/[0.06] ring-1 ring-white/[0.08] shrink-0"
                                />
                              ) : (
                                <div className="w-10 h-[56px] rounded-lg bg-white/[0.06] ring-1 ring-white/[0.08] flex items-center justify-center shrink-0">
                                  <ContinuePosterPlaceholderIcon
                                    size={18}
                                    className="text-accent-soft/80"
                                  />
                                </div>
                              )}
                              <div className="flex-1 min-w-0 flex flex-col justify-center gap-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    dir="auto"
                                    className="truncate font-semibold text-[13px] leading-snug text-white min-w-0 flex-1"
                                    title={item.title}
                                  >
                                    {item.title}
                                  </span>
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-white/[0.07] text-secondary ring-1 ring-white/[0.1] text-[10px] font-medium shrink-0">
                                    <ContinueSoloBadgeIcon size={10} />
                                    <span>Offline</span>
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 text-[11px] leading-tight text-muted min-w-0 overflow-hidden">
                                  {seriesMetaLabel && (
                                    <span className="text-secondary num shrink-0">
                                      {seriesMetaLabel}
                                    </span>
                                  )}
                                  {seriesMetaLabel && item.timeLeftLabel && (
                                    <span aria-hidden="true" className="shrink-0">·</span>
                                  )}
                                  {item.timeLeftLabel && (
                                    <span className="num shrink-0">{item.timeLeftLabel}</span>
                                  )}
                                </div>
                              </div>
                            </button>
                            <div className="flex items-center gap-1 shrink-0">
                              {isMissing && item.seriesEntry && (
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="text-[11px] text-warn">Folder not found</span>
                                  <button
                                    type="button"
                                    onClick={() => void handleLocateSeriesFolder(item.seriesEntry!)}
                                    className="ep-press px-2 py-1 rounded-lg bg-white/[0.1] hover:bg-white/[0.16] text-[11px] text-white cursor-pointer"
                                  >
                                    Locate folder
                                  </button>
                                </div>
                              )}
                              {!isMissing && (
                                <button
                                  type="button"
                                  aria-label={`Remove ${item.title} from continue watching`}
                                  title="Remove"
                                  onClick={() => {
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
                                  }}
                                  className="ep-press p-1 rounded-lg text-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-bad hover:bg-white/[0.08] shrink-0 cursor-pointer"
                                >
                                  <AppCloseIcon size={12} />
                                </button>
                              )}
                            </div>
                          </div>
                          {item.progressRatio !== null && (
                            <div
                              aria-hidden="true"
                              className="ep-episode-progress-track pointer-events-none w-full"
                            >
                              <div
                                className="ep-episode-progress-fill block"
                                style={{ width: `${Math.round(item.progressRatio * 100)}%` }}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                            </div>
                          )}
                        </div>
                      )}
                      {quickRecentRooms.length > 0 && (
                        <div
                          ref={roomsPaneRef}
                          className="ep-card-pane p-1.5 space-y-0.5"
                          data-side="rooms"
                          data-active={effectiveCardView === "rooms" ? "true" : "false"}
                          aria-hidden={effectiveCardView !== "rooms"}
                          inert={effectiveCardView !== "rooms" || undefined}
                        >
                          {quickRecentRooms.map((room) => renderCompactRoomRow(room))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}
            </div>
          </div>
        ) : (
          <div key="party" className="my-auto anim-fade-slide-up w-full max-w-[440px] flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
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
                  setLobbyView("entry");
                  setError(null);
                }}
                className="ep-glass-pill ep-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium text-secondary hover:text-white cursor-pointer"
              >
                <AppArrowIcon direction="left" size={14} />
                <span>Back</span>
              </button>

              <div className="inline-flex items-center gap-2 text-xs text-secondary">
                <WatchPartyIcon size={18} className="shrink-0" />
                <span className="font-medium text-white">Watch Party</span>
              </div>
            </div>

            <div className="ep-glass-sheet w-full rounded-[24px] p-5 space-y-5">
              {/* Create a new Watch Party room */}
              <button
                type="button"
                onClick={handleCreateRoom}
                className="ep-glass-primary-pill ep-press w-full h-11 rounded-full text-[13px] font-medium text-white inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>Create Room</span>
                <AppArrowIcon direction="right" size={14} />
              </button>

              {/* Join Friend's Room */}
              <section
                aria-label={standardRoomName ? "Join Syncplay room" : "Join with code"}
                className="space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`text-xs font-medium ${
                      verifyingJoin ? "text-ok" : "text-secondary"
                    }`}
                  >
                    {verifyingJoin
                      ? "Joining…"
                      : standardRoomName
                        ? "Join Syncplay room"
                        : "Join with code"}
                  </span>
                  {!standardRoomName && (
                    <button
                      type="button"
                      onClick={() => void handlePasteJoin()}
                      className="ep-press inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-medium text-secondary hover:text-white hover:bg-white/[0.08] cursor-pointer shrink-0"
                    >
                      <PartyPasteIcon size={12} />
                      <span>Paste</span>
                    </button>
                  )}
                </div>

                {standardRoomName ? (
                  <form onSubmit={handleJoinRoom} className="flex items-center gap-2">
                    <input
                      id="join-syncplay-room"
                      name="syncplayRoomName"
                      type="text"
                      value={joinInput}
                      aria-label="Syncplay Room Name"
                      placeholder="Room name…"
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
                      className={`ep-press h-10 px-4 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer ${
                        hasJoinCode
                          ? "ep-glass-primary-pill text-white"
                          : "bg-white/[0.08] text-secondary hover:text-white hover:bg-white/[0.14]"
                      }`}
                    >
                      <span>Join</span>
                      <AppArrowIcon direction="right" size={14} />
                    </button>
                  </form>
                ) : (
                  <OtpCodeInput
                    value={joinInput}
                    verifying={verifyingJoin}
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
                    <span>Room options</span>
                  </span>
                  <span className="inline-flex items-center gap-2">
                    {!showOptions && (hostOnlyCreate || serverPassword) && (
                      <span className="text-[11px] text-accent-soft font-medium">
                        {[hostOnlyCreate && "Host-only", serverPassword && "Password"]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                    <AppChevronIcon
                      direction="right"
                      size={12}
                      className={`transition-transform duration-200 ease-out ${
                        showOptions ? "rotate-90 text-secondary" : ""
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
                    className="ep-menu-row ep-press w-full h-9 rounded-xl flex items-center justify-between gap-3 px-3 text-left text-xs text-secondary hover:text-white cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <PartyHostIcon size={13} className="shrink-0" />
                      <span>Only host can control</span>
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
                        placeholder="Room password (optional)"
                        aria-label="Room password"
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
                        className={`ep-glass-input w-full h-9 pl-3 ${
                          copiedGeneratedPassword ? "pr-28" : "pr-16"
                        } rounded-xl text-xs text-primary placeholder:text-muted focus:outline-none`}
                      />
                      <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => setShowRoomPassword((v) => !v)}
                          aria-label={showRoomPassword ? "Hide password" : "Show password"}
                          title={showRoomPassword ? "Hide password" : "Show password"}
                          className="ep-press h-6.5 w-6.5 rounded-lg inline-flex items-center justify-center text-secondary hover:text-white hover:bg-white/[0.08] cursor-pointer"
                        >
                          <PlayerEyeIcon hidden={!showRoomPassword} size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleGenerateRoomPassword()}
                          aria-label="Generate secure password and copy"
                          title="Generate secure password & copy"
                          className={`ep-press h-6.5 rounded-lg inline-flex items-center justify-center gap-1 text-[11px] font-medium cursor-pointer ${
                            copiedGeneratedPassword
                              ? "px-2 text-ok bg-ok/15"
                              : "w-6.5 text-secondary hover:text-white hover:bg-white/[0.08]"
                          }`}
                        >
                          {copiedGeneratedPassword ? (
                            <span className="anim-pop-in inline-flex items-center gap-1">
                              <AppCopiedBadgeIcon size={13} />
                              <span>Copied</span>
                            </span>
                          ) : (
                            <AppMagicWandIcon size={14} />
                          )}
                        </button>
                      </div>
                    </div>
                    {(standardRoomName ? hasJoinCode : /^\d{6}$/.test(joinInput)) && (
                      <button
                        type="submit"
                        className="ep-glass-primary-pill ep-press h-9 px-3.5 rounded-xl text-xs font-medium text-white inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        <span>Join</span>
                        <AppArrowIcon direction="right" size={13} />
                      </button>
                    )}
                  </form>
                  {passwordRoomId && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rememberRoomPassword}
                      onClick={() => setRememberRoomPassword((v) => !v)}
                      className="ep-menu-row ep-press w-full h-9 rounded-xl flex items-center justify-between gap-3 px-3 text-left text-xs text-secondary hover:text-white cursor-pointer"
                    >
                      <span>Remember password</span>
                      <GlassSwitchTrack checked={rememberRoomPassword} size="sm" />
                    </button>
                  )}
                </AnimatedCollapse>
              </div>

              {recentRooms.length > 0 && (
                <div className="-mx-5 px-5 pt-4 border-t border-white/[0.08] space-y-2">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-muted">
                      {pinnedRooms.length > 0 && unpinnedRooms.length > 0
                        ? "Pinned & recent rooms"
                        : pinnedRooms.length > 0
                          ? "Pinned rooms"
                          : "Recent rooms"}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={probingPinned}
                        onClick={() => void refreshAllOccupancy(true)}
                        title="Check who is inside recent & pinned rooms"
                        className="ep-press inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] text-muted hover:text-white hover:bg-white/[0.08] cursor-pointer disabled:opacity-50"
                      >
                        <AppResetIcon
                          clockwise
                          size={10}
                          className={probingPinned ? "animate-spin" : ""}
                        />
                        <span>{probingPinned ? "Checking" : "Check"}</span>
                      </button>
                      {recentRoomsStorageError && (
                        <span className="text-[10px] text-warn">
                          Could not save changes to disk
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="space-y-1 max-h-44 overflow-y-auto pr-0.5">
                    {recentRooms.map((room: RecentRoomEntry, index: number) => {
                      const isEditing = editingRoomId === room.id;
                      const isCustomHost =
                        normalizeRecentServerHost(room.serverHost).toLowerCase() !==
                        normalizeRecentServerHost(DEFAULT_ENDPOINT).toLowerCase();
                      const lastEpKey = room.seriesKey
                        ? seriesMap[room.seriesKey]?.lastEpisodeKey
                        : undefined;
                      const episodeBadge =
                        lastEpKey && isEpisodeCodeKey(lastEpKey) ? lastEpKey : null;
                      const occ = occupancyById[room.id];
                      const hasPeople = Boolean(occ?.ok && occ.onlineCount > 0);
                      const fileMissing = Boolean(room.lastFilePath && missingFilePaths[room.lastFilePath]);
                      const mediaTooltip = room.lastFilePath
                        ? fileMissing
                          ? `File moved: ${getFileDisplayName(room.lastFilePath)}`
                          : `Will open: ${getFileDisplayName(room.lastFilePath)}`
                        : `Server: ${formatServerDisplayName(room.serverHost)}`;
                      const codeLabel = room.literalRoom
                        ? room.roomName
                        : formatRoomCodeDisplay(room.roomName);
                      const mediaLabel = getRecentRoomMediaLabel(
                        room,
                        seriesMap,
                        occ?.activeMediaHint,
                      );
                      const roomLabel = room.nickname || codeLabel;
                      const metaParts: string[] = [];
                      if (mediaLabel) metaParts.push(mediaLabel);
                      if (isCustomHost) metaParts.push(formatServerDisplayName(room.serverHost));
                      const subLabel = metaParts.join(" · ") || null;
                      const showRecentDivider =
                        pinnedRooms.length > 0 &&
                        unpinnedRooms.length > 0 &&
                        index === pinnedRooms.length;
                      return (
                        <div key={room.id}>
                          {showRecentDivider && (
                            <div className="pt-1 pb-0.5 px-1 text-[10px] uppercase tracking-wider text-muted/80">
                              Recent
                            </div>
                          )}
                          <div className="ep-menu-row rounded-xl px-2.5 py-2 min-h-[42px] flex items-center justify-between gap-2 text-xs group">
                            {isEditing ? (
                              <form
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
                                  value={editingRoomNickname}
                                  placeholder="Room nickname…"
                                  maxLength={40}
                                  onChange={(e) => setEditingRoomNickname(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Escape") setEditingRoomId(null);
                                  }}
                                  className="ep-glass-input flex-1 h-7 px-2 rounded-lg text-xs text-primary min-w-0 focus:outline-none"
                                />
                                <button
                                  type="submit"
                                  className="ep-press px-2 h-7 rounded-lg bg-white/[0.1] text-[11px] text-white cursor-pointer"
                                >
                                  Save
                                </button>
                              </form>
                            ) : (
                              <button
                                type="button"
                                title={
                                  hasPeople
                                    ? `${occ?.usernamesPreview.join(", ")}${occ?.activeMediaHint ? ` · ${occ.activeMediaHint}` : ""}`
                                    : mediaTooltip
                                }
                                onClick={() => void handleJoinRecentRoom(room)}
                                className="flex-1 min-w-0 text-left cursor-pointer space-y-0.5"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  {room.pinned && (
                                    <AppPinIcon size={11} pinned className="text-accent-soft shrink-0" />
                                  )}
                                  <span dir="auto" className="truncate font-medium text-primary group-hover:text-white">
                                    {roomLabel}
                                  </span>
                                  {room.nickname && (
                                    <span className="px-1.5 py-[1px] rounded-md bg-white/[0.05] text-[10.5px] font-medium text-white/45 num shrink-0 leading-tight">
                                      {codeLabel}
                                    </span>
                                  )}
                                  <LivePresencePill
                                    occupancy={occ}
                                    localUsername={username}
                                    localAvatarId={avatarId}
                                    peerAvatars={peerAvatars}
                                    compact
                                  />
                                  {episodeBadge && (
                                    <span
                                      title={`Last watched: ${episodeBadge}`}
                                      className="px-1.5 py-0.5 rounded-full bg-white/[0.06] text-[10px] text-accent-soft num shrink-0"
                                    >
                                      {episodeBadge}
                                    </span>
                                  )}
                                  {fileMissing && (
                                    <span className="text-[10px] text-warn shrink-0">
                                      Moved
                                    </span>
                                  )}
                                  {room.hasPassword && (
                                    <AppLockIcon
                                      size={11}
                                      className="text-muted shrink-0"
                                      aria-label={
                                        room.encryptedPassword
                                          ? "Password saved on this PC"
                                          : "Password protected"
                                      }
                                    />
                                  )}
                                </div>
                                {subLabel && (
                                  <div className="text-[11px] text-secondary/75 truncate num">
                                    {subLabel}
                                  </div>
                                )}
                              </button>
                            )}

                            {!isEditing && (
                              <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  aria-label="Copy room invite"
                                  title="Copy invite link & code"
                                  onClick={() => void handleCopyRoomInvite(room)}
                                  className="ep-press p-1 rounded-lg text-muted hover:text-white hover:bg-white/[0.08] cursor-pointer"
                                >
                                  <PartyCopyIcon copied={copiedRoomId === room.id} size={12} />
                                </button>
                                <button
                                  type="button"
                                  aria-label={room.pinned ? "Unpin room" : "Pin room"}
                                  title={room.pinned ? "Unpin" : "Pin"}
                                  onClick={() => togglePinRecentRoom(room.id)}
                                  className={`ep-press p-1 rounded-lg cursor-pointer ${
                                    room.pinned
                                      ? "text-accent-soft bg-white/[0.08]"
                                      : "text-muted hover:text-white hover:bg-white/[0.08]"
                                  }`}
                                >
                                  <span key={room.pinned ? "pinned" : "unpinned"} className="ep-pin-pop inline-flex items-center justify-center">
                                    <AppPinIcon size={12} pinned={Boolean(room.pinned)} />
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  aria-label="Rename room"
                                  title="Nickname"
                                  onClick={() => {
                                    setEditingRoomId(room.id);
                                    setEditingRoomNickname(room.nickname ?? "");
                                  }}
                                  className="ep-press p-1 rounded-lg text-muted hover:text-white hover:bg-white/[0.08] cursor-pointer"
                                >
                                  <AppEditIcon size={12} />
                                </button>
                                <button
                                  type="button"
                                  aria-label="Remove recent room"
                                  title="Remove"
                                  onClick={() => removeRecentRoom(room.id)}
                                  className="ep-press p-1 rounded-lg text-muted hover:text-bad hover:bg-white/[0.08] cursor-pointer"
                                >
                                  <AppCloseIcon size={12} />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {error && (
              <p role="alert" className="anim-pop-in text-xs text-bad text-center">
                {error}
              </p>
            )}
          </div>
        )}
      </main>

      <div className="h-4 relative z-10" aria-hidden="true" />

      {dragBanner.mounted && (
        <div
          role="status"
          className={`ep-glass-sheet ${
            dragBanner.exiting ? "anim-pop-out" : "anim-pop-in"
          } pointer-events-none fixed bottom-7 left-1/2 -translate-x-1/2 z-40 rounded-full px-5 py-2.5 flex items-center gap-2.5 border border-accent/55`}
        >
          <OpenMediaIcon size={20} className="shrink-0" />
          <span className="text-xs font-medium text-white">
            Drop a video or full season folder to open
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
    </div>
  );
}
