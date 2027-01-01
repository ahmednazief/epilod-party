import { memo, useEffect, useMemo, useRef, useState } from "react";
import { findActiveIntroAt, resolveActiveOutroPrompt } from "../lib/introActions";
import { usePresencePayload } from "../lib/useAnimatedPresence";
import { useAppStore } from "../store/useAppStore";
import {
  buildIntroSegmentKey,
  getEffectiveIntroSegments,
  useIntroStore,
} from "../store/useIntroStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import { useRatingStore } from "../store/useRatingStore";
import { useSyncStore } from "../store/useSyncStore";
import { useI18n } from "../i18n";
import { AppCloseIcon } from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { PlayerSkipEpisodeIcon } from "./ui/PlayerIcons";

const AUTO_NEXT_OUTRO_DELAY_MS = 4500;
const AUTO_NEXT_POST_RATING_SOLO_MS = 1500;
const AUTO_NEXT_POST_RATING_PARTY_MS = 5000;

interface NextEpisodeOverlayProps {
  popoverOpen: boolean;
  lockedForLocalUser: boolean;
  chromeVisible?: boolean;
  inline?: boolean;
  onNextEpisode: () => void;
}

interface ActiveOutroPayload {
  outroKey: string;
  nextLabel: string;
  nextBadge: string | null;
  isDetectedOutro: boolean;
}

export const NextEpisodeOverlay = memo(function NextEpisodeOverlay({
  popoverOpen,
  lockedForLocalUser,
  chromeVisible = true,
  inline = false,
  onNextEpisode,
}: NextEpisodeOverlayProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const loaded = usePlayerStore((s) => s.loaded);
  const paused = usePlayerStore((s) => s.paused);
  const durationSecs = usePlayerStore((s) => s.durationSecs);
  const posHalfSec = usePlayerStore((s) => Math.floor(s.positionSecs * 2) / 2);

  const skipIntroMode = useAppStore((s) => s.skipIntroMode);
  const outroNextMode = useAppStore((s) => s.outroNextMode);
  const fullWidthPlayBar = useAppStore((s) => s.fullWidthPlayBar);

  const items = usePlaylistStore((s) => s.items);
  const currentIndex = usePlaylistStore((s) => s.currentIndex);
  const nextEpisode =
    currentIndex >= 0 && currentIndex < items.length - 1 ? items[currentIndex + 1] : null;

  const videoKey = useIntroStore((s) => s.videoKey);
  const segments = useIntroStore((s) => s.segments);
  const manualIntro = useIntroStore((s) => s.manualIntro);
  const detectedOutro = useIntroStore((s) => s.outro);
  const dismissedKeys = useIntroStore((s) => s.dismissedKeys);
  const dismissedOutroKeys = useIntroStore((s) => s.dismissedOutroKeys);
  const autoAdvancedOutroKeys = useIntroStore((s) => s.autoAdvancedOutroKeys);
  const dismissOutro = useIntroStore((s) => s.dismissOutro);
  const markOutroAutoAdvanced = useIntroStore((s) => s.markOutroAutoAdvanced);
  const waitingForRating = useRatingStore(
    (s) => s.open && s.activeKey !== null && s.myScoreByKey[s.activeKey] == null,
  );
  const hasCompanions = useSyncStore(
    (s) => s.status.state === "connected" && s.participants.length > 1,
  );
  const [ratingWaitExpired, setRatingWaitExpired] = useState(false);
  const [postRatingQuickAdvance, setPostRatingQuickAdvance] = useState(false);
  const wasWaitingForRatingRef = useRef(false);

  useEffect(() => {
    setPostRatingQuickAdvance(false);
    setRatingWaitExpired(false);
    wasWaitingForRatingRef.current = false;
  }, [videoKey]);

  useEffect(() => {
    if (waitingForRating) {
      wasWaitingForRatingRef.current = true;
      setPostRatingQuickAdvance(false);
      const timer = window.setTimeout(() => setRatingWaitExpired(true), 15000);
      return () => window.clearTimeout(timer);
    }
    setRatingWaitExpired(false);
    if (wasWaitingForRatingRef.current) {
      wasWaitingForRatingRef.current = false;
      setPostRatingQuickAdvance(true);
    }
  }, [waitingForRating]);

  const effectiveIntros = useMemo(
    () => getEffectiveIntroSegments(segments, manualIntro),
    [segments, manualIntro],
  );

  const introActive = useMemo(() => {
    if (!loaded || skipIntroMode === "off" || lockedForLocalUser || popoverOpen) {
      return false;
    }
    const found = findActiveIntroAt(posHalfSec, effectiveIntros);
    if (!found) return false;
    return !dismissedKeys.includes(buildIntroSegmentKey(videoKey, found));
  }, [
    loaded,
    skipIntroMode,
    lockedForLocalUser,
    popoverOpen,
    posHalfSec,
    effectiveIntros,
    dismissedKeys,
    videoKey,
  ]);

  const activePayload = useMemo<ActiveOutroPayload | null>(() => {
    if (!nextEpisode) return null;
    const prompt = resolveActiveOutroPrompt({
      loaded,
      hasNextEpisode: true,
      outroNextMode,
      lockedForLocalUser,
      popoverOpen,
      positionSecs: posHalfSec,
      durationSecs,
      videoKey,
      detectedOutro,
      introActive,
      dismissedOutroKeys,
    });
    if (!prompt) return null;
    return {
      outroKey: prompt.outroKey,
      nextLabel: nextEpisode.cleanTitle || nextEpisode.fileName,
      nextBadge: nextEpisode.episodeBadge ?? null,
      isDetectedOutro: prompt.isDetectedOutro,
    };
  }, [
    nextEpisode,
    loaded,
    outroNextMode,
    lockedForLocalUser,
    popoverOpen,
    posHalfSec,
    durationSecs,
    videoKey,
    detectedOutro,
    introActive,
    dismissedOutroKeys,
  ]);

  const presence = usePresencePayload(activePayload, 170);
  const current = presence.value;
  const currentRef = useRef(current);
  currentRef.current = current;
  const onNextRef = useRef(onNextEpisode);
  onNextRef.current = onNextEpisode;
  const currentKey = current?.outroKey ?? "";

  const shouldAutoAdvance =
    Boolean(activePayload) &&
    !presence.exiting &&
    outroNextMode === "auto" &&
    !paused &&
    Boolean(currentKey) &&
    !autoAdvancedOutroKeys.includes(currentKey) &&
    (!waitingForRating || ratingWaitExpired);

  const [autoProgress, setAutoProgress] = useState(0);

  const activeDelayMs = postRatingQuickAdvance
    ? hasCompanions
      ? AUTO_NEXT_POST_RATING_PARTY_MS
      : AUTO_NEXT_POST_RATING_SOLO_MS
    : AUTO_NEXT_OUTRO_DELAY_MS;

  useEffect(() => {
    if (!shouldAutoAdvance || !currentKey) {
      setAutoProgress(0);
      return;
    }
    const startMs = performance.now();
    let fired = false;
    const timer = window.setInterval(() => {
      const elapsed = performance.now() - startMs;
      const ratio = Math.min(1, elapsed / activeDelayMs);
      setAutoProgress(ratio);
      if (ratio >= 1 && !fired) {
        fired = true;
        window.clearInterval(timer);
        const target = currentRef.current;
        if (!target) return;
        markOutroAutoAdvanced(target.outroKey);
        onNextRef.current();
      }
    }, 50);
    return () => {
      window.clearInterval(timer);
    };
  }, [shouldAutoAdvance, currentKey, markOutroAutoAdvanced, activeDelayMs]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const dispatchLayout = () => window.dispatchEvent(new CustomEvent("ep:glass-layout"));
    dispatchLayout();
    const settled = window.setTimeout(dispatchLayout, 320);
    return () => window.clearTimeout(settled);
  }, [presence.mounted, presence.exiting, fullWidthPlayBar]);

  if (!presence.mounted || !current) return null;

  const remainingSecs = Math.max(
    1,
    Math.ceil((activeDelayMs * (1 - autoProgress)) / 1000),
  );
  const titleText = current.isDetectedOutro
    ? isAr
      ? `نهاية مكتشفة · التالي: ${current.nextLabel}`
      : `Detected ending · Up next: ${current.nextLabel}`
    : isAr
      ? `التالي: ${current.nextLabel}`
      : `Up next: ${current.nextLabel}`;

  const handleGoNext = () => {
    markOutroAutoAdvanced(current.outroKey);
    onNextEpisode();
  };

  const handleDismiss = () => {
    dismissOutro(current.outroKey);
  };

  const groupNode = (
    <div
      dir={dir}
      className={`inline-flex items-center gap-1.5 ${
        presence.exiting ? "pointer-events-none ep-fluid-overlay-out" : "pointer-events-auto ep-fluid-overlay-in"
      }`}
    >
      <GlassHoverTip label={titleText}>
        <button
          type="button"
          data-glass-region="true"
          onClick={handleGoNext}
          aria-label={isAr ? `الحلقة التالية: ${current.nextLabel}` : `Next Episode: ${current.nextLabel}`}
          className="ep-glass-liquid-pill ep-press relative overflow-hidden h-9.5 px-4 rounded-full inline-flex items-center gap-2 text-[13px] font-semibold tracking-tight text-white/95 hover:text-white cursor-pointer select-none"
        >
          {shouldAutoAdvance && (
            <span
              aria-hidden="true"
              className={`ep-intro-countdown-fill absolute inset-0 pointer-events-none ${
                isAr ? "origin-right" : "origin-left"
              }`}
              style={{ transform: `scaleX(${autoProgress})` }}
            />
          )}
          <span className="relative z-[1] flex items-center gap-2">
            <PlayerSkipEpisodeIcon direction="next" size={15} className="rtl:-scale-x-100" />
            <span>{isAr ? "الحلقة التالية" : "Next Episode"}</span>
            {current.nextBadge && (
              <span dir="ltr" className="text-[11px] font-medium text-white/75 num">
                {current.nextBadge}
              </span>
            )}
            {shouldAutoAdvance && (
              <span dir={isAr ? "rtl" : "ltr"} className="text-[11px] font-medium text-accent-soft num">
                {remainingSecs}{isAr ? "ث" : "s"}
              </span>
            )}
          </span>
        </button>
      </GlassHoverTip>

      <GlassHoverTip label={isAr ? "إغلاق تنبيه الحلقة التالية" : "Dismiss Next Episode prompt"}>
        <button
          type="button"
          data-glass-region="true"
          onClick={handleDismiss}
          aria-label={isAr ? "البقاء في الحلقة الحالية" : "Stay on current episode"}
          className="ep-glass-liquid-pill ep-press h-9.5 w-9.5 rounded-full inline-flex items-center justify-center text-white/75 hover:text-white cursor-pointer select-none shrink-0"
        >
          <AppCloseIcon size={13} />
        </button>
      </GlassHoverTip>
    </div>
  );

  if (inline) {
    return groupNode;
  }

  return (
    <div
      style={{
        bottom: chromeVisible
          ? `var(--ep-playbar-clearance, ${fullWidthPlayBar ? "124px" : "140px"})`
          : "24px",
      }}
      className={`absolute inset-x-0 z-40 pointer-events-none flex justify-center transition-[bottom] duration-300 ${
        fullWidthPlayBar ? "px-4 sm:px-6" : "px-4"
      }`}
    >
      <div className={`w-full flex justify-end ${fullWidthPlayBar ? "" : "max-w-[1140px]"}`}>
        {groupNode}
      </div>
    </div>
  );
});
