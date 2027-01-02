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
import { PlayerRatingHeartIcon, PlayerRatingStarIcon, PlayerTinyHeartIcon } from "./ui/PlayerIcons";
import { ProfileAvatar, resolvePeerAvatarId } from "./ui/ProfileAvatar";
import { formatCleanMediaLabel } from "../lib/playlist";
import {
  buildRatingKey,
  computeRatingSummary,
  formatRatingScore,
  getRatingLabel,
  getRatingScorePalette,
  resolveEffectiveRatingMedia,
  syncSendOutroHint,
  syncSendRatingVote,
} from "../lib/ratings";
import { RATING_LEAD_SECS, resolveRatingWindow } from "../lib/ratingWindow";
import { localToRoomSecs, roomToLocalSecs } from "../lib/sourceAlignment";
import { removeCinemaTicketBySessionKey, saveCinemaTicket } from "../lib/cinemaTickets";
import { maskPeerDisplayName, resolveEffectiveUsername } from "../lib/syncController";
import { playRatingScoreSound, playRatingScrubTick } from "../lib/soundEffects";
import { prefersReducedMotion, useAnimatedPresence } from "../lib/useAnimatedPresence";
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
const VOTER_HEART_PARTICLES = [
  { size: 7, delay: -600, dur: 2800, xa: -3, xb: 3, xc: -2, xEnd: -2, yEnd: -22, rot: -10, peak: 0.72, color: "text-rose-400" },
  { size: 5.5, delay: -1750, dur: 3250, xa: 3, xb: -2, xc: 2, xEnd: 2, yEnd: -19, rot: 9, peak: 0.62, color: "text-pink-300" },
  { size: 6.5, delay: -2800, dur: 3650, xa: -2, xb: 3, xc: -2, xEnd: 0, yEnd: -25, rot: -8, peak: 0.66, color: "text-rose-300" },
] as const;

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
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const reactionsEnabled = useAppStore((s) => s.reactionsEnabled);
  const roomCode = useAppStore((s) => s.roomCode);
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
  const participants = useSyncStore((s) => s.participants);
  const participantCount = participants.length;
  const timelineOffsetSecs = useSyncStore((s) => s.timelineOffsetSecs);
  const timelineScale = useSyncStore((s) => s.timelineScale);
  const timelineSegments = useSyncStore((s) => s.timelineSegments);

  const open = useRatingStore((s) => s.open);
  const manualOpen = useRatingStore((s) => s.manualOpen);
  const activeKey = useRatingStore((s) => s.activeKey);
  const activeTitle = useRatingStore((s) => s.activeTitle);
  const activeFileName = useRatingStore((s) => s.activeFileName);
  const dismissedKeys = useRatingStore((s) => s.dismissedKeys);
  const votesByKey = useRatingStore((s) => s.votesByKey);
  const myScoreByKey = useRatingStore((s) => s.myScoreByKey);
  const myHeartByKey = useRatingStore((s) => s.myHeartByKey);
  const peerOutroByKey = useRatingStore((s) => s.peerOutroByKey);
  const latestRoomOutro = useRatingStore((s) => s.latestRoomOutro);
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
    confirmed: boolean;
    peerSig: string;
    streamSessionId: string;
    txSig: string;
    inOutroWindow: boolean;
  } | null>(null);
  const devPreviewSeededRef = useRef(false);

  // Dev-only visual QA seed (dead-code eliminated in production builds).
  useEffect(() => {
    if (!import.meta.env.DEV || devPreviewSeededRef.current || typeof window === "undefined") {
      return;
    }
    if (new URLSearchParams(window.location.search).get("previewRatingBar") !== "1") return;
    devPreviewSeededRef.current = true;
    const sampleFile = "Severance.S02E03.1080p.WEB-DL.mkv";
    const sampleKey = buildRatingKey(sampleFile, 3120);
    if (!sampleKey) return;
    const rStore = useRatingStore.getState();
    const selfName = resolveEffectiveUsername(useSyncStore.getState().status, useAppStore.getState().username);
    const selfAvatar = useAppStore.getState().avatarId;
    rStore.reopenForKey(sampleKey, "Severance · S02E03", sampleFile, { username: selfName, avatarId: selfAvatar }, 3120);
    rStore.castLocalVote(sampleKey, selfName, selfAvatar, 9, sampleFile, true, "Severance · S02E03", 3120);
    rStore.receivePeerVote(sampleKey, "Sara", "luna", 8, sampleFile, false, 3120);
  }, []);

  const effectiveUsername = useMemo(
    () => resolveEffectiveUsername(syncStatus, localUsernameRaw),
    [localUsernameRaw, syncStatus],
  );

  const { fileName: effectiveFileName, durationSecs: effectiveDurationSecs } = useMemo(
    () =>
      resolveEffectiveRatingMedia({
        streamRole,
        activeStream,
        selectedFileName,
        durationSecs,
        participants,
      }),
    [activeStream, durationSecs, participants, selectedFileName, streamRole],
  );

  const currentKey = useMemo(
    () => buildRatingKey(effectiveFileName, effectiveDurationSecs),
    [effectiveDurationSecs, effectiveFileName],
  );

  const participantsMediaSig = useMemo(() => {
    const selfLower = effectiveUsername.trim().toLowerCase();
    return participants
      .filter((p) => p.username && p.username.trim().toLowerCase() !== selfLower)
      .map(
        (p) =>
          `${p.username.trim().toLowerCase()}:${p.fileName ?? ""}:${Math.round(p.fileDuration ?? 0)}`,
      )
      .sort()
      .join("|");
  }, [effectiveUsername, participants]);

  const effectivePeerHint = useMemo(() => {
    if (!currentKey) return null;
    const direct = peerOutroByKey[currentKey];
    if (direct) return direct;
    if (!latestRoomOutro || effectiveDurationSecs < 60) return null;
    if (dismissedKeys[latestRoomOutro.key] || myScoreByKey[latestRoomOutro.key] != null) {
      return null;
    }
    const senderLower = latestRoomOutro.from.trim().toLowerCase();
    const isStreamHost =
      streamRole === "viewer" &&
      Boolean(activeStream?.hostUsername) &&
      activeStream!.hostUsername.trim().toLowerCase() === senderLower;
    const maxHintAgeMs = isStreamHost ? 4 * 60 * 60_000 : 10 * 60_000;
    if (Date.now() - latestRoomOutro.updatedAt > maxHintAgeMs) return null;
    const isMatchingPeer = participants.some(
      (p) =>
        p.username.trim().toLowerCase() === senderLower &&
        p.sourceRelation !== "differentMedia",
    );
    if (!isStreamHost && !isMatchingPeer) return null;
    const candidateLocal = roomToLocalSecs(
      latestRoomOutro.startSecs,
      timelineOffsetSecs,
      timelineScale,
      timelineSegments,
    );
    if (candidateLocal < effectiveDurationSecs * 0.5 || candidateLocal >= effectiveDurationSecs) {
      return null;
    }
    return latestRoomOutro;
  }, [
    activeStream?.hostUsername,
    currentKey,
    dismissedKeys,
    effectiveDurationSecs,
    latestRoomOutro,
    myScoreByKey,
    participants,
    peerOutroByKey,
    streamRole,
    timelineOffsetSecs,
    timelineScale,
    timelineSegments,
  ]);

  const peerOutroStartSecs = useMemo(
    () =>
      effectivePeerHint
        ? roomToLocalSecs(
            effectivePeerHint.startSecs,
            timelineOffsetSecs,
            timelineScale,
            timelineSegments,
          )
        : null,
    [effectivePeerHint, timelineOffsetSecs, timelineScale, timelineSegments],
  );
  const peerOutroConfirmed = effectivePeerHint?.confirmed;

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
            peerOutroConfirmed,
          })
        : null,
    [
      chapters,
      currentKey,
      detectedOutro,
      effectiveDurationSecs,
      loaded,
      peerOutroConfirmed,
      peerOutroStartSecs,
    ],
  );

  const inOutroWindow = useMemo(() => {
    if (!enabled || !loaded || !currentKey || effectiveDurationSecs < 60) return false;
    if (endedAtEof) return true;
    return ratingWindow !== null && positionSecs >= ratingWindow.startSecs;
  }, [currentKey, effectiveDurationSecs, enabled, endedAtEof, loaded, positionSecs, ratingWindow]);

  // Share local outro timing in room time with peers (covers different cuts, late file loads,
  // live-stream viewers, and fallback windows once entered)
  useEffect(() => {
    if (syncStatus.state !== "connected") {
      lastBroadcastOutroRef.current = null;
      return;
    }
    if (
      participantCount <= 1 ||
      streamRole === "viewer" ||
      !currentKey ||
      !localWindow ||
      (!localWindow.confirmed && !inOutroWindow)
    ) {
      return;
    }
    const localOutroStart = Math.min(
      effectiveDurationSecs,
      localWindow.startSecs + RATING_LEAD_SECS,
    );
    const roomOutroStart = localToRoomSecs(
      localOutroStart,
      timelineOffsetSecs,
      timelineScale,
      timelineSegments,
    );
    const roomOutroEnd = localWindow.confirmed
      ? (() => {
          const rawLocalEnd =
            detectedOutro?.endSecs && detectedOutro.endSecs > localOutroStart
              ? detectedOutro.endSecs
              : effectiveDurationSecs;
          return Math.max(
            roomOutroStart + 1,
            localToRoomSecs(
              rawLocalEnd,
              timelineOffsetSecs,
              timelineScale,
              timelineSegments,
            ),
          );
        })()
      : 0;
    const roundedStart = Math.round(roomOutroStart);
    const streamSessionId = streamRole === "host" ? (activeStream?.sessionId ?? "") : "";
    const txSig = `${Math.round(timelineOffsetSecs * 10)}:${timelineScale.toFixed(4)}:${timelineSegments.length}`;
    const prev = lastBroadcastOutroRef.current;
    if (
      prev &&
      prev.key === currentKey &&
      prev.startSecs === roundedStart &&
      prev.confirmed === localWindow.confirmed &&
      prev.peerSig === participantsMediaSig &&
      prev.streamSessionId === streamSessionId &&
      prev.txSig === txSig &&
      prev.inOutroWindow === inOutroWindow
    ) {
      return;
    }
    lastBroadcastOutroRef.current = {
      key: currentKey,
      startSecs: roundedStart,
      confirmed: localWindow.confirmed,
      peerSig: participantsMediaSig,
      streamSessionId,
      txSig,
      inOutroWindow,
    };
    void syncSendOutroHint(currentKey, roomOutroStart, roomOutroEnd).catch(() => undefined);
  }, [
    activeStream?.sessionId,
    currentKey,
    detectedOutro?.endSecs,
    effectiveDurationSecs,
    inOutroWindow,
    localWindow,
    participantCount,
    participantsMediaSig,
    streamRole,
    syncStatus.state,
    timelineOffsetSecs,
    timelineScale,
    timelineSegments,
  ]);

  useEffect(() => {
    if (inOutroWindow && currentKey) {
      const displayTitle =
        (effectiveFileName ? formatCleanMediaLabel(effectiveFileName) : "") ||
        (isAr ? "الفيديو الحالي" : "Current video");
      openForKey(currentKey, displayTitle, effectiveFileName, effectiveDurationSecs);
    }
  }, [currentKey, effectiveDurationSecs, effectiveFileName, inOutroWindow, isAr, openForKey]);

  const votes = useMemo(
    () => (activeKey ? votesByKey[activeKey] ?? {} : {}),
    [activeKey, votesByKey],
  );
  const myScore = activeKey ? myScoreByKey[activeKey] ?? null : null;
  const myHearted = activeKey ? Boolean(myHeartByKey[activeKey]) : false;
  const summary = useMemo(() => computeRatingSummary(votes), [votes]);
  const hasAnyVotes = Object.keys(votes).length > 0;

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
    if (!inOutroWindow && myScore === null && !myHearted && !hasAnyVotes) {
      close(false);
    }
  }, [activeKey, close, currentKey, hasAnyVotes, inOutroWindow, manualOpen, myHearted, myScore, open]);

  const [heartPopSeq, setHeartPopSeq] = useState(0);

  const triggerRatingSound = useCallback((score: number, kind: "score" | "heart" | "cancel" = "score") => {
    const player = usePlayerStore.getState();
    if (kind === "heart") {
      setHeartPopSeq((n) => n + 1);
    }
    playRatingScoreSound(score, {
      moviePlaying: player.loaded && !player.paused,
      kind,
    });
  }, []);

  const triggerCancelSound = useCallback(() => {
    const player = usePlayerStore.getState();
    playRatingScoreSound(0, {
      moviePlaying: player.loaded && !player.paused,
      kind: "cancel",
    });
  }, []);

  const triggerScrubTick = useCallback((score: number) => {
    const player = usePlayerStore.getState();
    playRatingScrubTick(score, {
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
        effectiveDurationSecs,
      );
      if (syncStatus.state === "connected" && (!currentKey || activeKey === currentKey)) {
        void syncSendRatingVote(activeKey, score, localAvatarId, nextHearted).catch(
          () => undefined,
        );
      }
      const sessionKey = `${activeKey}:${useAppStore.getState().roomCode || "solo"}`;
      if (score <= 0 && !nextHearted) {
        removeCinemaTicketBySessionKey(sessionKey);
        return;
      }
      const companions = useSyncStore
        .getState()
        .participants.map((p) => p.username)
        .filter((u) => u && u.toLowerCase() !== effectiveUsername.trim().toLowerCase());
      const title = displayTitle;
      saveCinemaTicket({
        sessionKey,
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
      effectiveDurationSecs,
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
    !hasAnyVotes;

  useEffect(() => {
    if (!open || !activeKey || modalOrMiniBlocked || barCollapsed || compactFallbackMode) return;
    const allowBareNumberShortcuts =
      manualOpen || barHovered || endedAtEof || !roomCode || !reactionsEnabled;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
        return;
      }
      if (!allowBareNumberShortcuts) {
        return;
      }
      if (e.key >= "1" && e.key <= "9") {
        e.preventDefault();
        e.stopPropagation();
        const targetScore = Number(e.key);
        const curScore = useRatingStore.getState().myScoreByKey[activeKey] ?? null;
        if (curScore !== null && Math.floor(curScore) === targetScore) {
          triggerCancelSound();
          submitScoreRef.current(0);
        } else {
          triggerRatingSound(targetScore, "score");
          submitScoreRef.current(targetScore);
        }
      } else if (
        e.key === "0" ||
        e.code === "Digit0" ||
        e.code === "Numpad0" ||
        e.code === "KeyX" ||
        e.key.toLowerCase() === "x"
      ) {
        e.preventDefault();
        e.stopPropagation();
        const curScore = useRatingStore.getState().myScoreByKey[activeKey] ?? null;
        if (curScore !== null && Math.floor(curScore) === 10) {
          triggerCancelSound();
          submitScoreRef.current(0);
        } else {
          triggerRatingSound(10, "score");
          submitScoreRef.current(10);
        }
      } else if (e.code === "KeyH" || e.key.toLowerCase() === "h") {
        e.preventDefault();
        e.stopPropagation();
        const curScore = useRatingStore.getState().myScoreByKey[activeKey] ?? 0;
        const curHeart = Boolean(useRatingStore.getState().myHeartByKey[activeKey]);
        if (curHeart) triggerCancelSound();
        else triggerRatingSound(curScore, "heart");
        submitScoreRef.current(curScore, !curHeart);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [
    open,
    activeKey,
    modalOrMiniBlocked,
    barCollapsed,
    compactFallbackMode,
    manualOpen,
    barHovered,
    endedAtEof,
    roomCode,
    reactionsEnabled,
    close,
    triggerCancelSound,
    triggerRatingSound,
  ]);

  // Auto-collapse the rating bar shortly after voting while letting voter bubbles linger.
  // Heart-only gets a longer linger so users can still pick a 1..10 score.
  useEffect(() => {
    if (
      import.meta.env.DEV &&
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("previewRatingBar") === "1" &&
      new URLSearchParams(window.location.search).get("autoCollapse") !== "1"
    ) {
      return;
    }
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
  const barSlotRef = useRef<HTMLDivElement | null>(null);
  const barSlotInnerRef = useRef<HTMLDivElement | null>(null);
  const prevBarStateRef = useRef<{ containerVisible: boolean; barVisible: boolean }>({
    containerVisible: false,
    barVisible: false,
  });
  const barSlotTimerRef = useRef<number | null>(null);
  const trayRef = useRef<HTMLDivElement | null>(null);
  const heartBtnRef = useRef<HTMLButtonElement | null>(null);
  const btnRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const scrubbingRef = useRef(false);
  const scrubScoreRef = useRef<number | null>(null);
  const scrubStartScoreRef = useRef<number | null>(null);
  const scrubMovedRef = useRef(false);
  const prevScoreRef = useRef<number | null>(myScore);
  const lastIndicatorRef = useRef<{ left: number; width: number }>({ left: 0, width: 0 });
  const lastActivePaletteRef = useRef<ReturnType<typeof getRatingScorePalette> | null>(null);
  const lastHoverIndicatorRef = useRef<{ left: number; width: number }>({ left: 0, width: 0 });
  const lastHoverPaletteRef = useRef<ReturnType<typeof getRatingScorePalette> | null>(null);
  const [dropletSlideEnabled, setDropletSlideEnabled] = useState(false);
  const [hoverSlideEnabled, setHoverSlideEnabled] = useState(false);
  const [hintSlideEnabled, setHintSlideEnabled] = useState(false);
  const prevHoverScoreRef = useRef<number | null>(null);
  const prevShowHintRef = useRef(false);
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

  const barPresence = useAnimatedPresence(barVisible, containerVisible ? 400 : 240);

  useEffect(() => {
    return () => {
      if (barSlotTimerRef.current !== null) {
        window.clearTimeout(barSlotTimerRef.current);
        barSlotTimerRef.current = null;
      }
    };
  }, []);

  useLayoutEffect(() => {
    const prev = prevBarStateRef.current;
    prevBarStateRef.current = { containerVisible, barVisible };

    if (barSlotTimerRef.current !== null) {
      window.clearTimeout(barSlotTimerRef.current);
      barSlotTimerRef.current = null;
    }

    const slot = barSlotRef.current;
    const inner = barSlotInnerRef.current;
    if (!slot || !inner) return;

    if (prefersReducedMotion()) {
      slot.style.transition = "";
      slot.style.height = "";
      return;
    }

    if (prev.containerVisible && containerVisible && prev.barVisible && !barVisible) {
      const currentH = slot.getBoundingClientRect().height || inner.offsetHeight;
      slot.style.transition = "none";
      slot.style.height = `${currentH}px`;
      void slot.offsetHeight;
      slot.style.transition = "height 340ms cubic-bezier(0.32, 0.72, 0, 1) 40ms";
      slot.style.height = "0px";
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("ep:glass-layout"));
      }
    } else if (prev.containerVisible && containerVisible && !prev.barVisible && barVisible) {
      const startH = slot.style.height !== "" ? slot.getBoundingClientRect().height : 0;
      const targetH = inner.offsetHeight;
      slot.style.transition = "none";
      slot.style.height = `${startH}px`;
      void slot.offsetHeight;
      slot.style.transition = "height 360ms cubic-bezier(0.22, 1.04, 0.36, 1)";
      slot.style.height = `${targetH}px`;
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("ep:glass-layout"));
      }
      barSlotTimerRef.current = window.setTimeout(() => {
        barSlotTimerRef.current = null;
        if (barSlotRef.current) {
          barSlotRef.current.style.transition = "";
          barSlotRef.current.style.height = "";
        }
      }, 380);
    } else if (!prev.containerVisible && containerVisible && barVisible) {
      slot.style.transition = "";
      slot.style.height = "";
    } else if (!containerVisible && slot.style.height !== "") {
      const frozenH = slot.getBoundingClientRect().height;
      slot.style.transition = "none";
      slot.style.height = `${frozenH}px`;
    }
  }, [barVisible, containerVisible, barPresence.mounted]);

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
      setDropletSlideEnabled(false);
      return;
    }
    const slot = Math.floor(myScore);
    const btn = btnRefs.current[slot];
    if (!btn) return;
    const next = { left: btn.offsetLeft, width: btn.offsetWidth };
    setDropletSlideEnabled(prevScoreRef.current !== null && prevScoreRef.current !== myScore);
    lastIndicatorRef.current = next;
    setIndicator(next);
  }, [myScore, barPresence.mounted, compactFallbackMode]);

  useLayoutEffect(() => {
    if (!barPresence.mounted || compactFallbackMode || hoverScore === null) {
      setHoverSlideEnabled(false);
      prevHoverScoreRef.current = null;
    } else {
      const slot = Math.floor(hoverScore);
      const btn = btnRefs.current[slot];
      if (btn) {
        const next = { left: btn.offsetLeft, width: btn.offsetWidth };
        setHoverSlideEnabled(prevHoverScoreRef.current !== null);
        lastHoverIndicatorRef.current = next;
        setHoverIndicator(next);
      }
      prevHoverScoreRef.current = hoverScore;
    }

    const barEl = barRef.current;
    if (!barPresence.mounted || compactFallbackMode || !barEl) {
      setHintCenterX(null);
      setHintSlideEnabled(false);
      prevShowHintRef.current = false;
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
      setHintSlideEnabled(false);
      prevShowHintRef.current = false;
      return;
    }
    const barRect = barEl.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    if (barRect.width > 0 && targetRect.width > 0) {
      const nextX = targetRect.left - barRect.left + targetRect.width / 2;
      setHintSlideEnabled(prevShowHintRef.current);
      prevShowHintRef.current = true;
      lastHintCenterXRef.current = nextX;
      setHintCenterX(nextX);
    }
  }, [hoverScore, hoverHeart, barPresence.mounted, compactFallbackMode]);

  useEffect(() => {
    if (prevScoreRef.current !== null && myScore !== null && prevScoreRef.current !== myScore) {
      setMorphing(true);
      const timer = window.setTimeout(() => setMorphing(false), 190);
      prevScoreRef.current = myScore;
      return () => window.clearTimeout(timer);
    }
    setMorphing(false);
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
    barCollapsed,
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
  if (activePalette) lastActivePaletteRef.current = activePalette;
  const dropletPalette = activePalette ?? lastActivePaletteRef.current;
  const hoverPalette = hoverScore !== null ? getRatingScorePalette(hoverScore) : null;
  if (hoverPalette) lastHoverPaletteRef.current = hoverPalette;
  const renderedHoverPalette = hoverPalette ?? lastHoverPaletteRef.current;
  const displayPalette = displayScore !== null ? getRatingScorePalette(displayScore) : null;
  const dropletRect = indicator.width > 0 ? indicator : lastIndicatorRef.current;
  const hoverRect = hoverIndicator.width > 0 ? hoverIndicator : lastHoverIndicatorRef.current;
  const dropletVisible = myScore !== null && dropletRect.width > 0;
  const hoverLensVisible =
    hoverScore !== null &&
    hoverRect.width > 0 &&
    (myScore === null || Math.floor(hoverScore) !== Math.floor(myScore));
  const dropletStyle = dropletPalette
    ? ({
        "--rate-top": dropletPalette.top,
        "--rate-bot": dropletPalette.bottom,
        "--rate-rgb": dropletPalette.rgb,
        "--rate-glow": dropletPalette.glow,
      } as CSSProperties)
    : undefined;
  const hoverLensStyle = renderedHoverPalette
    ? ({
        "--hover-top": renderedHoverPalette.top,
        "--hover-bot": renderedHoverPalette.bottom,
        "--hover-rgb": renderedHoverPalette.rgb,
        "--hover-glow": renderedHoverPalette.glow,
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
      ? myScore !== null && Math.floor(hoverScore) === Math.floor(myScore)
        ? isAr
          ? "إلغاء التقييم"
          : "Remove rating"
        : showSideLabel
          ? ""
          : getRatingLabel(hoverScore)
      : "";
  const hintKey = hoverHeart
    ? "H"
    : hoverScore !== null
      ? Math.floor(hoverScore) === 10
        ? "0"
        : String(Math.floor(hoverScore))
      : "";
  if (showHintPill && (hintLabel || hintKey)) {
    lastHintContentRef.current = { label: hintLabel, key: hintKey };
  }
  const displayHintLabel = showHintPill ? hintLabel : lastHintContentRef.current.label;
  const displayHintKey = showHintPill ? hintKey : lastHintContentRef.current.key;
  const hintPillVisible =
    showHintPill && hintCenterX !== null && Boolean(displayHintLabel || displayHintKey);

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
          ? "relative z-10 pointer-events-none flex flex-col items-center w-full"
          : `absolute inset-x-0 z-40 pointer-events-none flex flex-col items-center px-4 transition-[top] duration-300 ${
              belowTitleBar ? "top-14" : "top-10"
            }`
      }
    >
      {barPresence.mounted && (
        <div
          ref={barSlotRef}
          className={`ep-rating-bar-slot w-full flex flex-col items-center shrink-0 ${
            barPresence.exiting ? "pointer-events-none" : ""
          }`}
        >
          <div
            ref={barSlotInnerRef}
            className={`w-full flex flex-col items-center gap-1.5 ${hasVoters ? "pb-1.5" : ""}`}
          >
      {isManualDifferentEpisode && (
        <div
          aria-hidden="true"
          className={`pointer-events-none ${
            barPresence.exiting ? "ep-rating-overlay-out" : "ep-rating-overlay-in"
          }`}
        >
          <div
            dir="auto"
            data-yielded={hintPillVisible && hasVoters ? "true" : "false"}
            className="ep-rating-episode-badge text-[10.5px] font-medium text-white/65 whitespace-nowrap max-w-[320px] truncate px-2.5 py-0.5 rounded-full bg-black/45"
          >
            {activeTitle}
          </div>
        </div>
      )}
      {compactFallbackMode && (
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
            barPresence.exiting ? "ep-rating-overlay-out pointer-events-none" : "ep-rating-overlay-in"
          }`}
        >
          <PlayerRatingStarIcon size={13} tone="gold" className="shrink-0" />
          <span className="text-[11.5px] font-medium text-white/85 whitespace-nowrap">
            {isAr ? "قيّم الآن" : "Rate"}
          </span>
          <GlassHoverTip label={isAr ? "إغلاق" : "Close"}>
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
          </GlassHoverTip>
        </div>
      )}
      {!compactFallbackMode && (
        <div
          ref={barRef}
          dir={dir}
          data-glass-region="true"
          onMouseEnter={() => setBarHovered(true)}
          onMouseLeave={() => {
            setBarHovered(false);
            setHoverScore(null);
            setHoverHeart(false);
          }}
          className={`relative max-w-[calc(100%-1.5rem)] pointer-events-auto ep-glass-rating-bar rounded-2xl px-3 py-1.5 flex items-center gap-2 ${
            barPresence.exiting ? "ep-rating-overlay-out pointer-events-none" : "ep-rating-overlay-in"
          }`}
        >
          {/* Floating shortcut hint: always mounted so first hover transitions smoothly from hidden -> visible */}
          {barPresence.mounted && (
            <div
              aria-hidden="true"
              style={{
                transform: `translate3d(${hintCenterX ?? lastHintCenterXRef.current}px, 0, 0)`,
              }}
              className={`pointer-events-none absolute left-0 z-30 ${
                hasVoters ? "bottom-full mb-1.5" : "top-full mt-1.5"
              } ${hintSlideEnabled ? "transition-transform duration-[280ms] ease-[cubic-bezier(0.22,1.18,0.36,1)]" : ""}`}
            >
              <div className="-translate-x-1/2">
                <div
                  dir={dir}
                  data-glass-region={hintPillVisible ? "true" : undefined}
                  data-placement={hasVoters ? "top" : "bottom"}
                  data-visible={hintPillVisible ? "true" : "false"}
                  className="ep-glass-reaction-hint ep-rating-hint-pill h-7 px-2.5 rounded-full flex items-center gap-1.5 whitespace-nowrap"
                >
                  {Boolean(displayHintLabel || displayHintKey) && (
                    <>
                      {displayHintLabel && (
                        <>
                          <span className="text-[11px] font-medium tracking-tight text-white/95">
                            {displayHintLabel}
                          </span>
                          <span className="text-[10px] text-white/30">·</span>
                        </>
                      )}
                      <span className="text-[10px] font-medium text-white/55">
                        {isAr ? "اضغط" : "Press"}
                      </span>
                      <kbd className="ep-reaction-kbd">{displayHintKey}</kbd>
                    </>
                  )}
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
                  className="shrink-0"
                />
              ) : (
                <PlayerRatingStarIcon
                  size={15}
                  active={summary.totalVotes > 0}
                  tone={myScore !== null ? "personal" : "gold"}
                  className="shrink-0"
                />
              )}
              <span
                key={summary.totalVotes > 0 ? summary.average : "none"}
                className={`text-[13px] font-bold num leading-none ${
                  summary.totalVotes > 0 ? "text-white ep-score-bump" : "text-white/55"
                }`}
              >
                {summary.totalVotes > 0 ? summary.average.toFixed(1) : "—"}
              </span>
            </div>
          </GlassHoverTip>

          {/* Seamless 1..10 square track (always LTR ascending) with liquid drag/scrub + sliding hover lens + vote droplet */}
          <div
            ref={trayRef}
            dir="ltr"
            onMouseLeave={() => {
              if (!scrubbingRef.current) setHoverScore(null);
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              scrubbingRef.current = true;
              scrubMovedRef.current = false;
              const hit = resolveScoreFromClientX(e.clientX);
              scrubStartScoreRef.current = hit;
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
                if (scrubScoreRef.current !== hit) {
                  triggerScrubTick(hit);
                }
                if (scrubStartScoreRef.current !== null && hit !== scrubStartScoreRef.current) {
                  scrubMovedRef.current = true;
                }
                scrubScoreRef.current = hit;
                setHoverHeart(false);
                setHoverScore(hit);
              }
            }}
            onPointerUp={(e) => {
              if (!scrubbingRef.current) return;
              scrubbingRef.current = false;
              const hit = resolveScoreFromClientX(e.clientX) ?? scrubScoreRef.current;
              const wasMoved = scrubMovedRef.current;
              scrubScoreRef.current = null;
              scrubStartScoreRef.current = null;
              scrubMovedRef.current = false;
              try {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              } catch {
                // ignore
              }
              if (hit !== null) {
                const isSameActive = !wasMoved && myScore !== null && Math.floor(myScore) === hit;
                if (isSameActive) {
                  triggerCancelSound();
                  submitScore(0);
                } else {
                  triggerRatingSound(hit, "score");
                  submitScore(hit);
                }
              }
            }}
            onPointerCancel={() => {
              scrubbingRef.current = false;
              scrubScoreRef.current = null;
              scrubStartScoreRef.current = null;
              scrubMovedRef.current = false;
            }}
            className="ep-glass-rating-tray relative inline-flex items-center gap-1 p-1 rounded-xl select-none touch-none"
          >
            {hoverRect.width > 0 && (
              <span
                aria-hidden="true"
                className={`ep-rating-hover-lens pointer-events-none absolute top-1 bottom-1 left-0 rounded-lg ${
                  hoverSlideEnabled
                    ? "transition-[transform,scale,width,opacity] duration-[260ms] ease-[cubic-bezier(0.22,1.18,0.36,1)]"
                    : "transition-[opacity,scale] duration-200 ease-out"
                } ${hoverLensVisible ? "opacity-100 scale-100" : "opacity-0 scale-95"}`}
                style={{
                  width: `${hoverRect.width}px`,
                  transform: `translateX(${hoverRect.left}px)`,
                  ...hoverLensStyle,
                }}
              />
            )}
            {dropletRect.width > 0 && (
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute top-1 bottom-1 left-0 ${
                  dropletSlideEnabled
                    ? "transition-[transform,width] duration-[460ms] ease-[cubic-bezier(0.22,1.26,0.36,1)]"
                    : ""
                }`}
                style={{
                  width: `${dropletRect.width}px`,
                  transform: `translateX(${dropletRect.left}px)`,
                }}
              >
                <span
                  data-visible={dropletVisible ? "true" : "false"}
                  data-morphing={dropletVisible && morphing ? "true" : undefined}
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
                    active
                      ? isAr
                        ? `إلغاء تقييم ${n} من 10 (اختصار ${n === 10 ? "0" : n})`
                        : `Remove ${n} out of 10 rating (shortcut ${n === 10 ? "0" : n})`
                      : isAr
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
                    if (active) {
                      triggerCancelSound();
                      submitScore(0);
                    } else {
                      triggerRatingSound(n, "score");
                      submitScore(n);
                    }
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
              if (myHearted) triggerCancelSound();
              else triggerRatingSound(myScore ?? 0, "heart");
              submitScore(myScore ?? 0, !myHearted);
            }}
            className={`ep-rating-half-pill h-7 w-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer ${
              myHearted ? "text-white" : "text-white/75 hover:text-white hover:bg-white/[0.14]"
            }`}
          >
            <span className="ep-rating-heart-icon">
              <span
                key={heartPopSeq}
                className={`inline-flex items-center justify-center ${
                  heartPopSeq > 0 && myHearted ? "ep-heart-pop" : ""
                }`}
              >
                <PlayerRatingHeartIcon
                  size={14}
                  active={myHearted}
                  className="block shrink-0"
                />
              </span>
            </span>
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

          <GlassHoverTip label={isAr ? "إغلاق (Esc)" : "Close (Esc)"}>
            <button
              type="button"
              onClick={() => close(true)}
              aria-label={isAr ? "إغلاق التقييم" : "Close rating"}
              className="w-6.5 h-6.5 rounded-lg hover:bg-white/15 flex items-center justify-center text-white/60 hover:text-white transition-colors duration-150 cursor-pointer shrink-0"
            >
              <AppCloseIcon size={11} />
            </button>
          </GlassHoverTip>
        </div>
      )}
          </div>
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
            role={barCollapsed ? "button" : undefined}
            tabIndex={barCollapsed ? 0 : undefined}
            onMouseEnter={() => setVotersHovered(true)}
            onMouseLeave={() => setVotersHovered(false)}
            onClick={() => {
              if (barCollapsed) setBarCollapsed(false);
            }}
            onKeyDown={(e) => {
              if (barCollapsed && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                setBarCollapsed(false);
              }
            }}
            className={`flex flex-wrap items-center justify-center gap-1 transition-[transform,filter] duration-200 ease-out ${
              containerPresence.exiting ? "ep-rating-overlay-out pointer-events-none" : ""
            } ${barCollapsed ? "cursor-pointer hover:brightness-115 hover:scale-[1.02]" : ""}`}
          >
          {summary.voters.map((v) => {
            const isSelfVoter =
              v.username.trim().toLowerCase() === effectiveUsername.trim().toLowerCase();
            const displayVoterName = maskPeerDisplayName(
              v.username,
              hideParticipants,
              isAr,
              effectiveUsername,
            );
            const resolvedAvatar = resolvePeerAvatarId(
              v.username,
              effectiveUsername,
              localAvatarId,
              peerAvatars,
              v.avatarId,
            );
            const hidePeerAvatar = hideParticipants && !isSelfVoter;
            const voterPalette = getRatingScorePalette(v.score);
            const voterKey = v.username.toLowerCase();
            return (
              <span
                key={voterKey}
                dir={dir}
                data-glass-region="true"
                data-hearted={v.hearted ? "true" : undefined}
                className="relative ep-voter-pop ep-glass-rating-voter h-[24px] inline-flex items-center ps-1.5 pe-2.5 rounded-full text-[11px] text-white/95"
              >
                <span className="relative z-10 inline-flex items-center gap-1.5">
                  <span className="inline-flex items-center justify-center shrink-0">
                    {hidePeerAvatar ? (
                      <span
                        aria-hidden="true"
                        className="h-[15px] w-[15px] rounded-full bg-white/15 shrink-0"
                      />
                    ) : (
                      <ProfileAvatar avatarId={resolvedAvatar} size={15} />
                    )}
                  </span>
                  <span className="max-w-[76px] truncate font-medium leading-none translate-y-[0.5px]">{displayVoterName}</span>
                  <span
                    key={v.score}
                    className="font-bold num leading-none translate-y-[0.5px] ep-score-bump"
                    style={{ color: voterPalette.text }}
                  >
                    {formatRatingScore(v.score)}
                  </span>
                </span>
                <span
                  data-open={v.hearted ? "true" : "false"}
                  aria-hidden={!v.hearted}
                  className="ep-voter-heart-slot relative z-10 shrink-0"
                >
                  <PlayerRatingHeartIcon
                    size={11}
                    active
                    className="shrink-0 block translate-y-[0.5px]"
                  />
                </span>
                {v.hearted && !prefersReducedMotion() && (
                  <span
                    aria-hidden="true"
                    className="ep-voter-hearts-layer pointer-events-none absolute -top-1 end-2.5 flex justify-center overflow-visible z-40"
                  >
                    {VOTER_HEART_PARTICLES.map((p, idx) => (
                      <PlayerTinyHeartIcon
                        key={idx}
                        size={p.size}
                        className={`ep-heart-float absolute ${p.color}`}
                        style={{
                          "--hx-a": `${p.xa}px`,
                          "--hx-b": `${p.xb}px`,
                          "--hx-c": `${p.xc}px`,
                          "--hx-end": `${p.xEnd}px`,
                          "--hy-end": `${p.yEnd}px`,
                          "--hrot": `${p.rot}deg`,
                          "--hdur": `${p.dur}ms`,
                          "--hdelay": `${p.delay}ms`,
                          "--hpeak": `${p.peak}`,
                        } as CSSProperties}
                      />
                    ))}
                  </span>
                )}
              </span>
            );
          })}
          {Object.values(votes)
            .filter((v) => v.hearted && (v.score < 0.75 || v.score > 10.25))
            .map((v) => {
              const isSelfVoter =
                v.username.trim().toLowerCase() === effectiveUsername.trim().toLowerCase();
              const displayVoterName = maskPeerDisplayName(
                v.username,
                hideParticipants,
                isAr,
                effectiveUsername,
              );
              const resolvedAvatar = resolvePeerAvatarId(
                v.username,
                effectiveUsername,
                localAvatarId,
                peerAvatars,
                v.avatarId,
              );
              const hidePeerAvatar = hideParticipants && !isSelfVoter;
              const voterKey = v.username.toLowerCase();
              return (
                <span
                  key={`${voterKey}-heart`}
                  dir={dir}
                  data-glass-region="true"
                  data-hearted="true"
                  className="relative ep-voter-pop ep-glass-rating-voter h-[24px] inline-flex items-center gap-1.5 ps-1.5 pe-2.5 rounded-full text-[11px] text-white/95"
                >
                  <span className="relative z-10 inline-flex items-center gap-1.5">
                    <span className="inline-flex items-center justify-center shrink-0">
                      {hidePeerAvatar ? (
                        <span
                          aria-hidden="true"
                          className="h-[15px] w-[15px] rounded-full bg-white/15 shrink-0"
                        />
                      ) : (
                        <ProfileAvatar avatarId={resolvedAvatar} size={15} />
                      )}
                    </span>
                    <span className="max-w-[76px] truncate font-medium leading-none translate-y-[0.5px]">{displayVoterName}</span>
                    <PlayerRatingHeartIcon
                      size={11}
                      active
                      className="shrink-0 block translate-y-[0.5px]"
                    />
                  </span>
                  {!prefersReducedMotion() && (
                    <span
                      aria-hidden="true"
                      className="ep-voter-hearts-layer pointer-events-none absolute -top-1 end-2.5 flex justify-center overflow-visible z-40"
                    >
                      {VOTER_HEART_PARTICLES.map((p, idx) => (
                        <PlayerTinyHeartIcon
                          key={idx}
                          size={p.size}
                          className={`ep-heart-float absolute ${p.color}`}
                          style={{
                            "--hx-a": `${p.xa}px`,
                            "--hx-b": `${p.xb}px`,
                            "--hx-c": `${p.xc}px`,
                            "--hx-end": `${p.xEnd}px`,
                            "--hy-end": `${p.yEnd}px`,
                            "--hrot": `${p.rot}deg`,
                            "--hdur": `${p.dur}ms`,
                            "--hdelay": `${p.delay}ms`,
                            "--hpeak": `${p.peak}`,
                          } as CSSProperties}
                        />
                      ))}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        </GlassHoverTip>
      )}
    </div>
  );
});
