import {
  type CSSProperties,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppCloseIcon } from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { PlayerRatingHeartIcon, PlayerRatingStarIcon } from "./ui/PlayerIcons";
import { ProfileAvatar, resolvePeerAvatarId } from "./ui/ProfileAvatar";
import { formatCleanMediaLabel } from "../lib/playlist";
import {
  buildRatingKey,
  computeRatingSummary,
  formatRatingScore,
  getRatingLabel,
  getRatingScorePalette,
  syncSendOutroHint,
  syncSendRatingVote,
} from "../lib/ratings";
import { RATING_LEAD_SECS, resolveRatingWindow } from "../lib/ratingWindow";
import { saveCinemaTicket } from "../lib/cinemaTickets";
import { resolveEffectiveUsername } from "../lib/syncController";
import { playSoundCue } from "../lib/soundEffects";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import { useAppStore } from "../store/useAppStore";
import { useIntroStore } from "../store/useIntroStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useI18n } from "../i18n";
import { formatPlural } from "../i18n/plural";
import { useRatingStore } from "../store/useRatingStore";
import { useStreamStore } from "../store/useStreamStore";
import { useSyncStore } from "../store/useSyncStore";

const SCORES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
const BAR_LINGER_AFTER_VOTE_MS = 3600;
const BAR_LINGER_AFTER_HEART_ONLY_MS = 9000;
const VOTERS_LINGER_AFTER_BAR_MS = 7000;
const SIDE_LABEL_MIN_WIDTH = 680;

export const RatingOverlay = memo(function RatingOverlay({
  popoverOpen = false,
  contextMenuOpen = false,
  belowTitleBar = true,
  inline = false,
}: {
  popoverOpen?: boolean;
  contextMenuOpen?: boolean;
  belowTitleBar?: boolean;
  inline?: boolean;
}) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const enabled = useAppStore((s) => s.outroRatingEnabled);
  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const streamRole = useStreamStore((s) => s.role);
  const activeStream = useStreamStore((s) => s.activeStream);
  const localUsernameRaw = useAppStore((s) => s.username);
  const localAvatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const shortcutsOpen = useAppStore((s) => s.shortcutsOpen);
  const myRatingsOpen = useAppStore((s) => s.myRatingsOpen);
  const miniMode = useAppStore((s) => s.miniMode);

  const loaded = usePlayerStore((s) => s.loaded);
  const positionSecs = usePlayerStore((s) => Math.floor(s.positionSecs * 2) / 2);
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
  const peerOutroByKey = useRatingStore((s) => s.peerOutroByKey);
  const openForKey = useRatingStore((s) => s.openForKey);
  const close = useRatingStore((s) => s.close);
  const castLocalVote = useRatingStore((s) => s.castLocalVote);

  const [hoverScore, setHoverScore] = useState<number | null>(null);
  const [hoverHeart, setHoverHeart] = useState(false);
  const [barHovered, setBarHovered] = useState(false);
  const [votersHovered, setVotersHovered] = useState(false);
  const [barCollapsed, setBarCollapsed] = useState(false);
  const [fallbackExpanded, setFallbackExpanded] = useState(false);
  const [showSideLabel, setShowSideLabel] = useState(true);
  const [lastKey, setLastKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastBroadcastOutroRef = useRef<{
    key: string;
    startSecs: number;
    peerCount: number;
  } | null>(null);

  const effectiveUsername = useMemo(
    () => resolveEffectiveUsername(syncStatus, localUsernameRaw),
    [localUsernameRaw, syncStatus],
  );

  const effectiveFileName =
    streamRole === "viewer"
      ? (activeStream?.mediaName ?? selectedFileName)
      : selectedFileName;
  const effectiveDurationSecs =
    streamRole === "viewer" && (activeStream?.durationSecs ?? 0) > 0
      ? (activeStream?.durationSecs ?? 0)
      : durationSecs;

  const currentKey = useMemo(
    () => buildRatingKey(effectiveFileName, effectiveDurationSecs),
    [effectiveDurationSecs, effectiveFileName],
  );

  const peerOutroStartSecs = currentKey
    ? (peerOutroByKey[currentKey]?.startSecs ?? null)
    : null;

  const localWindow = useMemo(
    () =>
      loaded && currentKey && effectiveDurationSecs >= 60
        ? resolveRatingWindow({
            detectedOutro,
            chapters,
            durationSecs: effectiveDurationSecs,
          })
        : null,
    [chapters, currentKey, detectedOutro, effectiveDurationSecs, loaded],
  );

  const ratingWindow = useMemo(
    () =>
      loaded && currentKey && effectiveDurationSecs >= 60
        ? resolveRatingWindow({
            detectedOutro,
            chapters,
            durationSecs: effectiveDurationSecs,
            peerOutroStartSecs,
          })
        : null,
    [chapters, currentKey, detectedOutro, effectiveDurationSecs, loaded, peerOutroStartSecs],
  );

  // Share confirmed local outro timing with peers (especially live-stream viewers without local files)
  useEffect(() => {
    if (syncStatus.state !== "connected") {
      lastBroadcastOutroRef.current = null;
      return;
    }
    if (
      participantCount <= 1 ||
      streamRole === "viewer" ||
      !currentKey ||
      !localWindow?.confirmed
    ) {
      return;
    }
    const outroStartSecs = Math.min(
      effectiveDurationSecs,
      localWindow.startSecs + RATING_LEAD_SECS,
    );
    const roundedStart = Math.round(outroStartSecs);
    const prev = lastBroadcastOutroRef.current;
    if (
      prev &&
      prev.key === currentKey &&
      prev.startSecs === roundedStart &&
      participantCount <= prev.peerCount
    ) {
      return;
    }
    lastBroadcastOutroRef.current = {
      key: currentKey,
      startSecs: roundedStart,
      peerCount: participantCount,
    };
    const outroEndSecs = detectedOutro?.endSecs ?? 0;
    void syncSendOutroHint(currentKey, outroStartSecs, outroEndSecs).catch(() => undefined);
  }, [
    currentKey,
    detectedOutro?.endSecs,
    effectiveDurationSecs,
    localWindow,
    participantCount,
    streamRole,
    syncStatus.state,
  ]);

  const inOutroWindow = useMemo(() => {
    if (!enabled || !loaded || !currentKey || effectiveDurationSecs < 60) return false;
    if (endedAtEof) return true;
    return ratingWindow !== null && positionSecs >= ratingWindow.startSecs;
  }, [currentKey, effectiveDurationSecs, enabled, endedAtEof, loaded, positionSecs, ratingWindow]);

  useEffect(() => {
    if (inOutroWindow && currentKey) {
      const displayTitle =
        (effectiveFileName ? formatCleanMediaLabel(effectiveFileName) : "") ||
        (isAr ? "الفيديو الحالي" : "Current video");
      openForKey(currentKey, displayTitle, effectiveFileName);
    }
  }, [currentKey, effectiveFileName, inOutroWindow, isAr, openForKey]);

  const votes = useMemo(
    () => (activeKey ? votesByKey[activeKey] ?? {} : {}),
    [activeKey, votesByKey],
  );
  const myScore = activeKey ? myScoreByKey[activeKey] ?? null : null;
  const myHearted = activeKey ? Boolean(myHeartByKey[activeKey]) : false;
  const summary = useMemo(() => computeRatingSummary(votes), [votes]);

  useEffect(() => {
    if (activeKey !== lastKey) {
      setLastKey(activeKey);
      setBarCollapsed(false);
      setFallbackExpanded(false);
    }
  }, [activeKey, lastKey]);

  useEffect(() => {
    if (open && manualOpen) {
      setBarCollapsed(false);
      setFallbackExpanded(true);
    }
  }, [open, manualOpen]);

  useEffect(() => {
    if (!open || !activeKey || manualOpen) return;
    if (currentKey && currentKey !== activeKey) {
      close(false);
      return;
    }
    if (!inOutroWindow && myScore === null && !myHearted) {
      close(false);
    }
  }, [activeKey, close, currentKey, inOutroWindow, manualOpen, myHearted, myScore, open]);

  const triggerRatingSound = useCallback(() => {
    const player = usePlayerStore.getState();
    playSoundCue("ratingSubmitted", {
      moviePlaying: player.loaded && !player.paused,
    });
  }, []);

  const submitScore = useCallback(
    (score: number, heartedOverride?: boolean) => {
      if (!activeKey) return;
      const nextHearted = heartedOverride !== undefined ? heartedOverride : myHearted;
      const displayTitle =
        (effectiveFileName ? formatCleanMediaLabel(effectiveFileName) : "") ||
        activeTitle ||
        activeFileName ||
        (isAr ? "سهرة مشاهدة" : "Movie Night");
      castLocalVote(
        activeKey,
        effectiveUsername,
        localAvatarId,
        score,
        activeFileName ?? effectiveFileName,
        nextHearted,
        displayTitle,
      );
      if (syncStatus.state === "connected" && activeKey === currentKey) {
        void syncSendRatingVote(activeKey, score, localAvatarId, nextHearted).catch(
          () => undefined,
        );
      }
      const companions = useSyncStore
        .getState()
        .participants.map((p) => p.username)
        .filter((u) => u && u.toLowerCase() !== effectiveUsername.trim().toLowerCase());
      const title = displayTitle;
      saveCinemaTicket({
        sessionKey: `${activeKey}:${useAppStore.getState().roomCode || "solo"}`,
        title,
        rating: score,
        hearted: nextHearted,
        companions,
        roomCode: useAppStore.getState().roomCode,
      });
    },
    [
      activeFileName,
      activeKey,
      activeTitle,
      castLocalVote,
      currentKey,
      effectiveUsername,
      isAr,
      localAvatarId,
      myHearted,
      effectiveFileName,
      syncStatus.state,
    ],
  );
  const submitScoreRef = useRef(submitScore);
  submitScoreRef.current = submitScore;

  const modalOrMiniBlocked =
    popoverOpen || contextMenuOpen || settingsOpen || shortcutsOpen || myRatingsOpen || miniMode;

  const containerVisible = open && Boolean(activeKey) && !modalOrMiniBlocked;
  const barVisible = containerVisible && !barCollapsed;
  const isFallbackWindow = ratingWindow?.source === "fallback";
  const compactFallbackMode =
    barVisible &&
    isFallbackWindow &&
    !fallbackExpanded &&
    !endedAtEof &&
    !manualOpen &&
    myScore === null &&
    !myHearted &&
    summary.totalVotes === 0;

  useEffect(() => {
    if (!open || !activeKey || modalOrMiniBlocked || barCollapsed || compactFallbackMode) return;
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
        triggerRatingSound();
        submitScoreRef.current(Number(e.key));
      } else if (
        e.key === "0" ||
        e.code === "Digit0" ||
        e.code === "Numpad0" ||
        e.code === "KeyX" ||
        e.key.toLowerCase() === "x"
      ) {
        e.preventDefault();
        e.stopPropagation();
        triggerRatingSound();
        submitScoreRef.current(10);
      } else if (e.code === "KeyH" || e.key.toLowerCase() === "h") {
        e.preventDefault();
        e.stopPropagation();
        triggerRatingSound();
        const curScore = useRatingStore.getState().myScoreByKey[activeKey] ?? 0;
        const curHeart = Boolean(useRatingStore.getState().myHeartByKey[activeKey]);
        submitScoreRef.current(curScore, !curHeart);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, activeKey, modalOrMiniBlocked, barCollapsed, compactFallbackMode, close, triggerRatingSound]);

  // Auto-collapse the rating bar shortly after voting while letting voter bubbles linger.
  // Heart-only gets a longer linger so users can still pick a 1..10 score.
  useEffect(() => {
    if (!open || !activeKey || modalOrMiniBlocked || barCollapsed || barHovered) return;
    if (myScore === null && !myHearted) return;
    const lingerMs =
      myScore !== null ? BAR_LINGER_AFTER_VOTE_MS : BAR_LINGER_AFTER_HEART_ONLY_MS;
    const timer = window.setTimeout(() => {
      setBarCollapsed(true);
    }, lingerMs);
    return () => window.clearTimeout(timer);
  }, [open, activeKey, modalOrMiniBlocked, barCollapsed, barHovered, myScore, myHearted]);

  // Close the overlay once voter bubbles have lingered after bar collapse (refreshes on new votes)
  const voteSignature = useMemo(
    () => `${summary.totalVotes}:${Object.keys(votes).length}`,
    [summary.totalVotes, votes],
  );
  useEffect(() => {
    if (!open || !activeKey || modalOrMiniBlocked || !barCollapsed || votersHovered) return;
    const timer = window.setTimeout(() => {
      close(false);
    }, VOTERS_LINGER_AFTER_BAR_MS);
    return () => window.clearTimeout(timer);
  }, [open, activeKey, modalOrMiniBlocked, barCollapsed, votersHovered, voteSignature, close]);

  // Sliding liquid-glass droplet & hover hint state
  const barRef = useRef<HTMLDivElement | null>(null);
  const trayRef = useRef<HTMLDivElement | null>(null);
  const heartBtnRef = useRef<HTMLButtonElement | null>(null);
  const btnRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const scrubbingRef = useRef(false);
  const scrubScoreRef = useRef<number | null>(null);
  const prevScoreRef = useRef<number | null>(myScore);
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });
  const [hoverIndicator, setHoverIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });
  const [hintCenterX, setHintCenterX] = useState<number | null>(null);
  const lastHintCenterXRef = useRef<number>(0);
  const lastHintContentRef = useRef<{ label: string; key: string }>({ label: "", key: "" });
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

  const barPresence = useAnimatedPresence(barVisible, 240);

  useEffect(() => {
    if (!barVisible) {
      setBarHovered(false);
      setHoverScore(null);
      setHoverHeart(false);
    }
  }, [barVisible]);

  useEffect(() => {
    if (!containerVisible) {
      setVotersHovered(false);
    }
  }, [containerVisible]);
  const containerPresence = useAnimatedPresence(containerVisible, 240);

  // Observe actual overlay container width (not viewport width) so opening sidebars hides the side label cleanly
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = (width: number) => {
      if (width > 0) {
        setShowSideLabel(width >= SIDE_LABEL_MIN_WIDTH);
      }
    };
    update(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) update(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerPresence.mounted]);

  useLayoutEffect(() => {
    if (!barPresence.mounted || compactFallbackMode || myScore === null) {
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
  }, [myScore, barPresence.mounted, compactFallbackMode]);

  useLayoutEffect(() => {
    if (!barPresence.mounted || compactFallbackMode || hoverScore === null) {
      setHoverIndicator({ left: 0, width: 0 });
    } else {
      const slot = Math.floor(hoverScore);
      const btn = btnRefs.current[slot];
      if (!btn) {
        setHoverIndicator({ left: 0, width: 0 });
      } else {
        setHoverIndicator({ left: btn.offsetLeft, width: btn.offsetWidth });
      }
    }

    const barEl = barRef.current;
    if (!barPresence.mounted || compactFallbackMode || !barEl) {
      setHintCenterX(null);
      return;
    }
    let targetEl: HTMLElement | null = null;
    if (hoverHeart) {
      targetEl = heartBtnRef.current;
    } else if (hoverScore !== null) {
      targetEl = btnRefs.current[Math.floor(hoverScore)] ?? null;
    }
    if (!targetEl) {
      setHintCenterX(null);
      return;
    }
    const barRect = barEl.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    if (barRect.width > 0 && targetRect.width > 0) {
      const nextX = targetRect.left - barRect.left + targetRect.width / 2;
      lastHintCenterXRef.current = nextX;
      setHintCenterX(nextX);
    }
  }, [hoverScore, hoverHeart, barPresence.mounted, compactFallbackMode]);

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
  }, [
    containerPresence.mounted,
    containerPresence.exiting,
    barPresence.mounted,
    barPresence.exiting,
    compactFallbackMode,
    summary.totalVotes,
  ]);

  const resolveScoreFromClientX = useCallback((clientX: number): number | null => {
    let bestScore: number | null = null;
    let bestDist = Infinity;
    for (const n of SCORES) {
      const btn = btnRefs.current[n];
      if (!btn) continue;
      const rect = btn.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const dist = Math.abs(clientX - center);
      if (dist < bestDist) {
        bestDist = dist;
        bestScore = n;
      }
    }
    return bestScore;
  }, []);

  if (!containerPresence.mounted || !activeKey) return null;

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
  const barGlowStyle = (hoverPalette ?? activePalette)
    ? ({
        "--bar-glow": (hoverPalette ?? activePalette)!.glow,
      } as CSSProperties)
    : undefined;

  const hasVoters =
    summary.voters.length > 0 ||
    Object.values(votes).some((v) => v.hearted && (v.score < 0.75 || v.score > 10.25));

  const showHintPill = hoverHeart || hoverScore !== null;
  const hintLabel = hoverHeart
    ? myHearted
      ? isAr
        ? "إزالة القلب"
        : "Unheart"
      : isAr
        ? "إعجاب بالقلب"
        : "Heart"
    : hoverScore !== null
      ? getRatingLabel(hoverScore)
      : "";
  const hintKey = hoverHeart
    ? "H"
    : hoverScore !== null
      ? Math.floor(hoverScore) === 10
        ? "0"
        : String(Math.floor(hoverScore))
      : "";
  if (showHintPill && hintLabel) {
    lastHintContentRef.current = { label: hintLabel, key: hintKey };
  }
  const displayHintLabel = showHintPill ? hintLabel : lastHintContentRef.current.label;
  const displayHintKey = showHintPill ? hintKey : lastHintContentRef.current.key;

  const isManualDifferentEpisode = Boolean(
    manualOpen && activeTitle && currentKey !== activeKey,
  );

  const avgTipLabel =
    summary.totalVotes > 0
      ? isAr
        ? `متوسط الغرفة: ${summary.average.toFixed(1)}/10 (${formatPlural(locale, summary.totalVotes, {
            one: "تصويت واحد",
            two: "تصويتان",
            few: "{count} تصويتات",
            many: "{count} تصويتاً",
            other: "{count} تصويت",
          })})`
        : `Room average: ${summary.average.toFixed(1)}/10 (${summary.totalVotes} vote${
            summary.totalVotes === 1 ? "" : "s"
          })`
      : isAr
        ? "قيّم هذه المشاهدة"
        : "Rate this watch";

  return (
    <div
      ref={rootRef}
      className={
        inline
          ? "relative z-10 pointer-events-none flex flex-col items-center gap-1.5 w-full"
          : `absolute inset-x-0 z-40 pointer-events-none flex flex-col items-center gap-1.5 px-4 transition-[top] duration-300 ${
              belowTitleBar ? "top-14" : "top-10"
            }`
      }
    >
      {barPresence.mounted && isManualDifferentEpisode && (
        <div
          aria-hidden="true"
          className={`pointer-events-none text-[10.5px] font-medium text-white/65 whitespace-nowrap max-w-[320px] truncate px-2.5 py-0.5 rounded-full bg-black/45 border border-white/10 ${
            barPresence.exiting ? "ep-fluid-overlay-out" : "ep-fluid-overlay-in"
          }`}
        >
          {activeTitle}
        </div>
      )}
      {barPresence.mounted && compactFallbackMode && (
        <div
          dir={dir}
          data-glass-region="true"
          role="button"
          tabIndex={0}
          aria-label={isAr ? "افتح شريط التقييم" : "Open rating bar"}
          onClick={() => setFallbackExpanded(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setFallbackExpanded(true);
            }
          }}
          className={`pointer-events-auto ep-glass-rating-bar h-8 ps-3 pe-1.5 rounded-full inline-flex items-center gap-2 cursor-pointer select-none hover:brightness-110 transition-all duration-150 ${
            barPresence.exiting ? "ep-fluid-overlay-out pointer-events-none" : "ep-fluid-overlay-in"
          }`}
        >
          <PlayerRatingStarIcon size={13} tone="gold" className="shrink-0" />
          <span className="text-[11.5px] font-medium text-white/85 whitespace-nowrap">
            {isAr ? "قيّم الآن" : "Rate"}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              close(true);
            }}
            aria-label={isAr ? "إغلاق التقييم" : "Close rating"}
            className="w-5.5 h-5.5 rounded-full hover:bg-white/15 flex items-center justify-center text-white/55 hover:text-white transition-colors duration-150 cursor-pointer shrink-0"
          >
            <AppCloseIcon size={10} />
          </button>
        </div>
      )}
      {barPresence.mounted && !compactFallbackMode && (
        <div
          ref={barRef}
          data-glass-region="true"
          style={barGlowStyle}
          onMouseEnter={() => setBarHovered(true)}
          onMouseLeave={() => {
            setBarHovered(false);
            setHoverScore(null);
            setHoverHeart(false);
          }}
          className={`relative max-w-[calc(100%-1.5rem)] pointer-events-auto ep-glass-rating-bar rounded-2xl px-3 py-1.5 flex items-center gap-2 ${
            barPresence.exiting ? "ep-fluid-overlay-out pointer-events-none" : "ep-fluid-overlay-in"
          }`}
        >
          {/* Floating emoji-style shortcut hint below hovered score or heart */}
          {barPresence.mounted && Boolean(displayHintLabel) && (
            <div
              aria-hidden="true"
              style={{
                transform: `translate3d(${hintCenterX ?? lastHintCenterXRef.current}px, 0, 0)`,
              }}
              className="pointer-events-none absolute top-full mt-1.5 left-0 z-30 transition-[transform,opacity] duration-150 ease-[var(--spring-fluid)]"
            >
              <div className="-translate-x-1/2">
                <div
                  dir={dir}
                  data-glass-region={showHintPill && hintCenterX !== null ? "true" : undefined}
                  className={`ep-glass-reaction-hint h-7 px-2.5 rounded-full flex items-center gap-1.5 whitespace-nowrap transition-[transform,opacity] duration-150 ease-[var(--spring-fluid)] ${
                    showHintPill && hintCenterX !== null
                      ? "opacity-100 scale-100 translate-y-0"
                      : "opacity-0 scale-95 -translate-y-1"
                  }`}
                >
                  <span className="text-[11px] font-medium tracking-tight text-white/95">
                    {displayHintLabel}
                  </span>
                  <span className="text-[10px] text-white/30">·</span>
                  <span className="text-[10px] font-medium text-white/55">
                    {isAr ? "اضغط" : "Press"}
                  </span>
                  <kbd className="ep-reaction-kbd">{displayHintKey}</kbd>
                </div>
              </div>
            </div>
          )}

          {/* Fixed-width average readout so the pill never stretches on vote */}
          <GlassHoverTip label={avgTipLabel}>
            <div className="w-[54px] shrink-0 flex items-center justify-center gap-1.5">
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
          </GlassHoverTip>

          {/* Seamless 1..10 square track with liquid drag/scrub + sliding hover lens + vote droplet */}
          <div
            ref={trayRef}
            onMouseLeave={() => {
              if (!scrubbingRef.current) setHoverScore(null);
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              scrubbingRef.current = true;
              const hit = resolveScoreFromClientX(e.clientX);
              if (hit !== null) {
                scrubScoreRef.current = hit;
                setHoverHeart(false);
                setHoverScore(hit);
              }
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // ignore synthetic pointer capture failure
              }
            }}
            onPointerMove={(e) => {
              if (!scrubbingRef.current) return;
              const hit = resolveScoreFromClientX(e.clientX);
              if (hit !== null) {
                scrubScoreRef.current = hit;
                setHoverHeart(false);
                setHoverScore(hit);
              }
            }}
            onPointerUp={(e) => {
              if (!scrubbingRef.current) return;
              scrubbingRef.current = false;
              const hit = resolveScoreFromClientX(e.clientX) ?? scrubScoreRef.current;
              scrubScoreRef.current = null;
              try {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              } catch {
                // ignore
              }
              if (hit !== null) {
                triggerRatingSound();
                submitScore(hit);
              }
            }}
            onPointerCancel={() => {
              scrubbingRef.current = false;
              scrubScoreRef.current = null;
            }}
            className="ep-glass-rating-tray relative inline-flex items-center gap-1 p-1 rounded-xl select-none touch-none"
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
                  aria-label={
                    isAr
                      ? `تقييم ${n} من 10 (${getRatingLabel(n)}، اختصار ${n === 10 ? "0" : n})`
                      : `Rate ${n} out of 10 (${getRatingLabel(n)}, shortcut ${n === 10 ? "0" : n})`
                  }
                  aria-pressed={active}
                  onMouseEnter={() => {
                    setHoverHeart(false);
                    setHoverScore(active ? myScore : n);
                  }}
                  onFocus={() => {
                    setHoverHeart(false);
                    setHoverScore(active ? myScore : n);
                  }}
                  onBlur={() =>
                    setHoverScore((cur) =>
                      cur !== null && Math.floor(cur) === n ? null : cur,
                    )
                  }
                  onClick={(e) => {
                    if (e.detail !== 0) return; // pointer interactions submit onPointerUp
                    triggerRatingSound();
                    submitScore(n);
                  }}
                  className={`ep-press relative z-10 w-7.5 h-7 rounded-lg num text-[11.5px] flex items-center justify-center cursor-pointer ${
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
            ref={heartBtnRef}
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
            aria-label={
              myHearted
                ? isAr
                  ? "إزالة القلب (H)"
                  : "Remove heart (H)"
                : isAr
                  ? "إعجاب بهذه الحلقة (H)"
                  : "Heart this episode (H)"
            }
            onMouseEnter={() => {
              setHoverScore(null);
              setHoverHeart(true);
            }}
            onMouseLeave={() => setHoverHeart(false)}
            onFocus={() => {
              setHoverScore(null);
              setHoverHeart(true);
            }}
            onBlur={() => setHoverHeart(false)}
            onClick={() => {
              triggerRatingSound();
              submitScore(myScore ?? 0, !myHearted);
            }}
            className={`ep-press ep-rating-half-pill h-7 w-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer ${
              myHearted ? "text-white" : "text-white/75 hover:text-white hover:bg-white/[0.14]"
            }`}
          >
            <PlayerRatingHeartIcon size={13} active={myHearted} />
          </button>

          {/* Exact-width label slot sized to longest rating word: zero horizontal jitter */}
          {showSideLabel && (
            <div dir={dir} className="grid items-center shrink-0 ps-0.5">
              <span
                aria-hidden="true"
                className="col-start-1 row-start-1 text-[11px] font-medium num invisible pointer-events-none select-none whitespace-nowrap"
              >
                {isAr ? "10 · تحفة فنية" : "10 · Masterpiece"}
              </span>
              <span
                className="col-start-1 row-start-1 text-[11px] font-medium truncate num transition-colors duration-150 text-white/45"
                style={displayPalette ? { color: displayPalette.text } : undefined}
              >
                {displayScore !== null
                  ? `${formatRatingScore(displayScore)} · ${getRatingLabel(displayScore)}`
                  : (isAr ? "قيّم 1–10" : "Rate 1–10")}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => close(true)}
            aria-label={isAr ? "إغلاق التقييم" : "Close rating"}
            className="w-6.5 h-6.5 rounded-lg hover:bg-white/15 flex items-center justify-center text-white/60 hover:text-white transition-colors duration-150 cursor-pointer shrink-0"
          >
            <AppCloseIcon size={11} />
          </button>
        </div>
      )}

      {/* Bouncing named voter pills (linger smoothly after the score bar hides) */}
      {hasVoters && (
        <GlassHoverTip
          disabled={!barCollapsed}
          label={isAr ? "اضغط لتغيير تقييمك" : "Click to change your rating"}
          className={
            containerPresence.exiting
              ? "pointer-events-none inline-flex justify-center"
              : "pointer-events-auto inline-flex justify-center"
          }
        >
          <div
            onMouseEnter={() => setVotersHovered(true)}
            onMouseLeave={() => setVotersHovered(false)}
            onClick={() => {
              if (barCollapsed) setBarCollapsed(false);
            }}
            className={`flex flex-wrap items-center justify-center gap-1 transition-all duration-300 ${
              containerPresence.exiting ? "ep-fluid-overlay-out pointer-events-none" : ""
            } ${barCollapsed ? "cursor-pointer hover:brightness-115 hover:scale-[1.02]" : ""}`}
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
                key={v.username.toLowerCase()}
                dir={dir}
                data-glass-region="true"
                className="ep-voter-pop ep-glass-rating-voter inline-flex items-center gap-1.5 ps-1 pe-2 py-0.5 rounded-xl text-[10.5px] text-white/95"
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
                  dir={dir}
                  data-glass-region="true"
                  className="ep-voter-pop ep-glass-rating-voter inline-flex items-center gap-1.5 ps-1 pe-2 py-0.5 rounded-xl text-[10.5px] text-white/95"
                >
                  <ProfileAvatar avatarId={resolvedAvatar} size={13} />
                  <span className="max-w-[76px] truncate font-medium">{v.username}</span>
                  <PlayerRatingHeartIcon size={10} active className="shrink-0" />
                </span>
              );
            })}
          </div>
        </GlassHoverTip>
      )}
    </div>
  );
});
