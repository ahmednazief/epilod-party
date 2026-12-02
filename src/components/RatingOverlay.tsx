import { type CSSProperties, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppCloseIcon } from "./ui/AppIcons";
import { PlayerRatingHeartIcon, PlayerRatingStarIcon } from "./ui/PlayerIcons";
import { ProfileAvatar, resolvePeerAvatarId } from "./ui/ProfileAvatar";
import {
  buildRatingKey,
  computeRatingSummary,
  formatRatingScore,
  getRatingLabel,
  getRatingScorePalette,
  syncSendRatingVote,
} from "../lib/ratings";
import { resolveRatingWindowStart } from "../lib/ratingWindow";
import { resolveEffectiveUsername } from "../lib/syncController";
import { playSoundCue } from "../lib/soundEffects";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import { useAppStore } from "../store/useAppStore";
import { useIntroStore } from "../store/useIntroStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useRatingStore } from "../store/useRatingStore";
import { useSyncStore } from "../store/useSyncStore";

const SCORES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

export const RatingOverlay = memo(function RatingOverlay({
  popoverOpen = false,
  contextMenuOpen = false,
}: {
  popoverOpen?: boolean;
  contextMenuOpen?: boolean;
}) {
  const enabled = useAppStore((s) => s.outroRatingEnabled);
  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const localUsernameRaw = useAppStore((s) => s.username);
  const localAvatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const shortcutsOpen = useAppStore((s) => s.shortcutsOpen);
  const miniMode = useAppStore((s) => s.miniMode);

  const loaded = usePlayerStore((s) => s.loaded);
  const positionSecs = usePlayerStore((s) => Math.floor(s.positionSecs));
  const durationSecs = usePlayerStore((s) => s.durationSecs);
  const endedAtEof = usePlayerStore((s) => s.endedAtEof);

  const detectedOutro = useIntroStore((s) => s.outro);
  const chapters = useIntroStore((s) => s.chapters);
  const syncStatus = useSyncStore((s) => s.status);
  const participantCount = useSyncStore((s) => s.participants.length);

  const open = useRatingStore((s) => s.open);
  const manualOpen = useRatingStore((s) => s.manualOpen);
  const activeKey = useRatingStore((s) => s.activeKey);
  const activeTitle = useRatingStore((s) => s.activeTitle);
  const activeFileName = useRatingStore((s) => s.activeFileName);
  const votesByKey = useRatingStore((s) => s.votesByKey);
  const myScoreByKey = useRatingStore((s) => s.myScoreByKey);
  const myHeartByKey = useRatingStore((s) => s.myHeartByKey);
  const openForKey = useRatingStore((s) => s.openForKey);
  const close = useRatingStore((s) => s.close);
  const castLocalVote = useRatingStore((s) => s.castLocalVote);
  const [hoverScore, setHoverScore] = useState<number | null>(null);

  const effectiveUsername = useMemo(
    () => resolveEffectiveUsername(syncStatus, localUsernameRaw),
    [localUsernameRaw, syncStatus],
  );

  const currentKey = useMemo(
    () => buildRatingKey(selectedFileName, durationSecs),
    [durationSecs, selectedFileName],
  );

  const inOutroWindow = useMemo(() => {
    if (!enabled || !loaded || !currentKey || durationSecs < 60) return false;
    if (endedAtEof) return true;
    const windowStart = resolveRatingWindowStart({
      detectedOutro,
      chapters,
      durationSecs,
    });
    return windowStart !== null && positionSecs >= windowStart;
  }, [chapters, currentKey, detectedOutro, durationSecs, enabled, endedAtEof, loaded, positionSecs]);

  useEffect(() => {
    if (inOutroWindow && currentKey) {
      const displayTitle = (selectedFileName ?? "Current video").replace(/\.[^.]+$/, "");
      openForKey(currentKey, displayTitle, selectedFileName);
    }
  }, [currentKey, inOutroWindow, openForKey, selectedFileName]);

  const votes = useMemo(
    () => (activeKey ? votesByKey[activeKey] ?? {} : {}),
    [activeKey, votesByKey],
  );
  const myScore = activeKey ? myScoreByKey[activeKey] ?? null : null;
  const myHearted = activeKey ? Boolean(myHeartByKey[activeKey]) : false;
  const summary = useMemo(() => computeRatingSummary(votes), [votes]);

  useEffect(() => {
    if (!open || !activeKey || manualOpen) return;
    if (currentKey && currentKey !== activeKey) {
      close(false);
      return;
    }
    // If the user seeks back out of the outro before voting, hide without permanently dismissing.
    if (!inOutroWindow && myScore === null && !myHearted) {
      close(false);
    }
  }, [activeKey, close, currentKey, inOutroWindow, manualOpen, myHearted, myScore, open]);

  const submitScore = (score: number, heartedOverride?: boolean) => {
    if (!activeKey) return;
    const nextHearted = heartedOverride !== undefined ? heartedOverride : myHearted;
    castLocalVote(
      activeKey,
      effectiveUsername,
      localAvatarId,
      score,
      activeFileName ?? selectedFileName,
      nextHearted,
    );
    if (syncStatus.state === "connected" && activeKey === currentKey) {
      void syncSendRatingVote(activeKey, score, localAvatarId, nextHearted).catch(() => undefined);
    }
  };
  const submitScoreRef = useRef(submitScore);
  submitScoreRef.current = submitScore;

  const modalOrMiniBlocked =
    popoverOpen || contextMenuOpen || settingsOpen || shortcutsOpen || miniMode;

  useEffect(() => {
    if (!open || !activeKey || modalOrMiniBlocked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      if (e.key >= "1" && e.key <= "9") {
        e.preventDefault();
        e.stopPropagation();
        submitScoreRef.current(Number(e.key));
      } else if (e.key === "0") {
        e.preventDefault();
        e.stopPropagation();
        submitScoreRef.current(10);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, activeKey, modalOrMiniBlocked, close]);

  // Sliding iOS 27 liquid-glass droplet state for 1..10
  const trayRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const prevScoreRef = useRef<number | null>(myScore);
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });
  const [hoverIndicator, setHoverIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });
  const [morphing, setMorphing] = useState(false);

  // Re-broadcast local vote once when new peers join/reconnect while the rating bar is open.
  const prevPeerCountRef = useRef(participantCount);
  useEffect(() => {
    const prev = prevPeerCountRef.current;
    prevPeerCountRef.current = participantCount;
    if (
      participantCount > prev &&
      open &&
      activeKey &&
      myScore !== null &&
      syncStatus.state === "connected"
    ) {
      void syncSendRatingVote(activeKey, myScore, localAvatarId, myHearted).catch(() => undefined);
    }
  }, [activeKey, localAvatarId, myHearted, myScore, open, participantCount, syncStatus.state]);

  const visible = open && Boolean(activeKey) && !modalOrMiniBlocked;
  const presence = useAnimatedPresence(visible, 220);

  useLayoutEffect(() => {
    if (!presence.mounted || myScore === null) {
      setIndicator({ left: 0, width: 0 });
      return;
    }
    const slot = Math.floor(myScore);
    const btn = btnRefs.current[slot];
    if (!btn) {
      setIndicator({ left: 0, width: 0 });
      return;
    }
    setIndicator({ left: btn.offsetLeft, width: btn.offsetWidth });
  }, [myScore, presence.mounted]);

  useLayoutEffect(() => {
    if (!presence.mounted || hoverScore === null) {
      setHoverIndicator({ left: 0, width: 0 });
      return;
    }
    const slot = Math.floor(hoverScore);
    const btn = btnRefs.current[slot];
    if (!btn) {
      setHoverIndicator({ left: 0, width: 0 });
      return;
    }
    setHoverIndicator({ left: btn.offsetLeft, width: btn.offsetWidth });
  }, [hoverScore, presence.mounted]);

  useEffect(() => {
    if (prevScoreRef.current !== null && myScore !== null && prevScoreRef.current !== myScore) {
      setMorphing(true);
      const timer = window.setTimeout(() => setMorphing(false), 185);
      prevScoreRef.current = myScore;
      return () => window.clearTimeout(timer);
    }
    prevScoreRef.current = myScore;
  }, [myScore]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent("ep:glass-layout"));
  }, [presence.mounted, presence.exiting, summary.totalVotes]);

  if (!presence.mounted || !activeKey) return null;

  const displayScore = hoverScore ?? myScore;
  const activePalette = myScore !== null ? getRatingScorePalette(myScore) : null;
  const hoverPalette = hoverScore !== null ? getRatingScorePalette(hoverScore) : null;
  const displayPalette = displayScore !== null ? getRatingScorePalette(displayScore) : null;
  const dropletStyle = activePalette
    ? ({
        "--rate-top": activePalette.top,
        "--rate-bot": activePalette.bottom,
        "--rate-glow": activePalette.glow,
      } as CSSProperties)
    : undefined;
  const hoverLensStyle = hoverPalette
    ? ({
        "--hover-top": hoverPalette.top,
        "--hover-bot": hoverPalette.bottom,
        "--hover-glow": hoverPalette.glow,
      } as CSSProperties)
    : undefined;

  const triggerRatingSound = () => {
    const player = usePlayerStore.getState();
    playSoundCue("ratingSubmitted", {
      moviePlaying: player.loaded && !player.paused,
    });
  };

  return (
    <div className="absolute top-14 inset-x-0 z-40 pointer-events-none flex flex-col items-center gap-1.5 px-4">
      <div
        data-glass-region="true"
        className={`pointer-events-auto ep-glass-rating-bar rounded-2xl px-3 py-1.5 flex items-center gap-2 ${
          presence.exiting ? "anim-pop-out" : "anim-pop-in"
        }`}
      >
        {/* Fixed-width average readout so the pill never stretches on vote */}
        <div
          className="w-[54px] shrink-0 flex items-center justify-center gap-1.5"
          title={
            summary.totalVotes > 0
              ? `Room average: ${summary.average.toFixed(1)}/10 (${summary.totalVotes} vote${
                  summary.totalVotes === 1 ? "" : "s"
                })`
              : "Rate this watch"
          }
        >
          {myHearted ? (
            <PlayerRatingHeartIcon
              size={15}
              active
              className="drop-shadow-[0_0_8px_rgba(244,63,94,0.78)] shrink-0"
            />
          ) : (
            <PlayerRatingStarIcon
              size={15}
              active={summary.totalVotes > 0}
              tone={myScore !== null ? "personal" : "gold"}
              className={
                myScore !== null
                  ? "drop-shadow-[0_0_8px_rgba(167,139,250,0.78)] shrink-0"
                  : summary.totalVotes > 0
                    ? "drop-shadow-[0_0_8px_rgba(251,191,36,0.72)] shrink-0"
                    : "shrink-0"
              }
            />
          )}
          <span
            className={`text-[13px] font-bold num leading-none ${
              summary.totalVotes > 0 ? "text-white" : "text-white/55"
            }`}
          >
            {summary.totalVotes > 0 ? summary.average.toFixed(1) : "—"}
          </span>
        </div>

        {/* Seamless 1..10 square track with sliding hover lens + liquid-glass vote droplet */}
        <div
          ref={trayRef}
          onMouseLeave={() => setHoverScore(null)}
          className="ep-glass-rating-tray relative inline-flex items-center gap-1 p-1 rounded-xl"
        >
          {hoverIndicator.width > 0 &&
            hoverScore !== null &&
            (myScore === null || Math.floor(hoverScore) !== Math.floor(myScore)) && (
              <span
                aria-hidden="true"
                className="ep-rating-hover-lens pointer-events-none absolute top-1 bottom-1 left-0 rounded-lg transition-[transform,width] duration-150 ease-out"
                style={{
                  width: `${hoverIndicator.width}px`,
                  transform: `translateX(${hoverIndicator.left}px)`,
                  ...hoverLensStyle,
                }}
              />
            )}
          {indicator.width > 0 && myScore !== null && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1 bottom-1 left-0 transition-[transform,width] duration-[420ms] ease-[cubic-bezier(0.22,1.30,0.36,1)]"
              style={{
                width: `${indicator.width}px`,
                transform: `translateX(${indicator.left}px)`,
              }}
            >
              <span
                data-morphing={morphing ? "true" : undefined}
                style={dropletStyle}
                className="ep-rating-droplet-active ep-droplet-core block h-full w-full rounded-lg"
              />
            </span>
          )}
          {SCORES.map((n) => {
            const active = myScore !== null && Math.floor(myScore) === n;
            const isMajority =
              summary.totalVotes > 1 &&
              summary.majorityScore !== null &&
              Math.floor(summary.majorityScore) === n;
            return (
              <button
                key={n}
                ref={(el) => {
                  btnRefs.current[n] = el;
                }}
                type="button"
                aria-label={`Rate ${n} out of 10 (${getRatingLabel(n)})`}
                aria-pressed={active}
                title={`Rate ${n}/10 · ${getRatingLabel(n)}`}
                onMouseEnter={() =>
                  setHoverScore(active ? myScore : n)
                }
                onFocus={() => setHoverScore(active ? myScore : n)}
                onBlur={() =>
                  setHoverScore((cur) =>
                    cur !== null && Math.floor(cur) === n ? null : cur,
                  )
                }
                onClick={() => {
                  triggerRatingSound();
                  submitScore(n);
                }}
                className={`ep-press relative z-10 w-7.5 h-7 rounded-lg num text-[11.5px] flex items-center justify-center transition-colors duration-150 cursor-pointer ${
                  active
                    ? "text-white font-bold"
                    : isMajority
                      ? "text-amber-300 font-semibold hover:text-white"
                      : "text-white/75 font-medium hover:text-white"
                }`}
              >
                {n}
              </button>
            );
          })}
        </div>

        {/* Heart toggle next to rating */}
        <button
          type="button"
          data-active={myHearted ? "true" : undefined}
          style={
            myHearted
              ? ({
                  "--rate-top": "rgba(251, 113, 133, 0.58)",
                  "--rate-bot": "rgba(225, 29, 72, 0.48)",
                  "--rate-glow": "rgba(244, 63, 94, 0.65)",
                } as CSSProperties)
              : undefined
          }
          aria-pressed={myHearted}
          aria-label={myHearted ? "Remove heart" : "Heart this episode"}
          title={
            myHearted
              ? "Remove heart"
              : myScore !== null
                ? "Add a heart next to your rating"
                : "Heart this episode"
          }
          onClick={() => {
            triggerRatingSound();
            submitScore(myScore ?? 0, !myHearted);
          }}
          className={`ep-press ep-rating-half-pill h-7 w-7 rounded-lg flex items-center justify-center transition-all duration-150 shrink-0 cursor-pointer ${
            myHearted ? "text-white" : "text-white/75 hover:text-white"
          }`}
        >
          <PlayerRatingHeartIcon size={13} active={myHearted} />
        </button>

        {/* Exact-width label slot sized to longest rating word: zero horizontal jitter and no dead gap */}
        <div className="hidden sm:grid items-center shrink-0 pl-0.5">
          <span
            aria-hidden="true"
            className="col-start-1 row-start-1 text-[11px] font-medium num invisible pointer-events-none select-none whitespace-nowrap"
          >
            10 · Masterpiece
          </span>
          <span
            className="col-start-1 row-start-1 text-[11px] font-medium truncate num transition-colors duration-150 text-white/45"
            style={displayPalette ? { color: displayPalette.text } : undefined}
          >
            {displayScore !== null
              ? `${formatRatingScore(displayScore)} · ${getRatingLabel(displayScore)}`
              : manualOpen && activeTitle && currentKey !== activeKey
                ? activeTitle
                : "Rate 1–10"}
          </span>
        </div>

        <button
          type="button"
          onClick={() => close(true)}
          aria-label="Close rating"
          className="w-6.5 h-6.5 rounded-lg hover:bg-white/15 flex items-center justify-center text-white/60 hover:text-white transition-colors duration-150 cursor-pointer shrink-0"
        >
          <AppCloseIcon size={11} />
        </button>
      </div>

      {/* Bouncing named voter pills */}
      {(summary.voters.length > 0 ||
        Object.values(votes).some((v) => v.hearted && (v.score < 0.75 || v.score > 10.25))) && (
        <div
          className={`pointer-events-auto flex flex-wrap items-center justify-center gap-1 ${
            presence.exiting ? "anim-pop-out" : ""
          }`}
        >
          {summary.voters.map((v) => {
            const resolvedAvatar = resolvePeerAvatarId(
              v.username,
              effectiveUsername,
              localAvatarId,
              peerAvatars,
              v.avatarId,
            );
            const voterPalette = getRatingScorePalette(v.score);
            return (
              <span
                key={`${v.username.toLowerCase()}-${v.score}`}
                className="ep-voter-pop ep-glass-rating-voter inline-flex items-center gap-1.5 pl-1 pr-2 py-0.5 rounded-xl text-[10.5px] text-white/95"
              >
                <ProfileAvatar avatarId={resolvedAvatar} size={13} />
                <span className="max-w-[76px] truncate font-medium">{v.username}</span>
                <span className="font-bold num" style={{ color: voterPalette.text }}>
                  {formatRatingScore(v.score)}
                </span>
                {v.hearted && <PlayerRatingHeartIcon size={10} active className="shrink-0" />}
              </span>
            );
          })}
          {Object.values(votes)
            .filter((v) => v.hearted && (v.score < 0.75 || v.score > 10.25))
            .map((v) => {
              const resolvedAvatar = resolvePeerAvatarId(
                v.username,
                effectiveUsername,
                localAvatarId,
                peerAvatars,
                v.avatarId,
              );
              return (
                <span
                  key={`${v.username.toLowerCase()}-heart`}
                  className="ep-voter-pop ep-glass-rating-voter inline-flex items-center gap-1.5 pl-1 pr-2 py-0.5 rounded-xl text-[10.5px] text-white/95"
                >
                  <ProfileAvatar avatarId={resolvedAvatar} size={13} />
                  <span className="max-w-[76px] truncate font-medium">{v.username}</span>
                  <PlayerRatingHeartIcon size={10} active className="shrink-0" />
                </span>
              );
            })}
        </div>
      )}
    </div>
  );
});
