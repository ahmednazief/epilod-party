import { memo, useEffect, useMemo, useRef, useState } from "react";
import { formatUserError } from "../lib/errors";
import { executeSkipIntro, findActiveIntroAt } from "../lib/introActions";
import type { DetectedIntro } from "../lib/mpv";
import { resolveEffectiveUsername } from "../lib/syncController";
import { syncSendIntroSkipVote } from "../lib/syncplay";
import { usePresencePayload } from "../lib/useAnimatedPresence";
import { useAppStore } from "../store/useAppStore";
import {
  buildIntroSegmentKey,
  buildIntroVoteKey,
  getEffectiveIntroSegments,
  useIntroStore,
} from "../store/useIntroStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import { useI18n } from "../i18n";
import { formatPlural } from "../i18n/plural";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { AppCloseIcon } from "./ui/AppIcons";
import { PlayerSkipIntroIcon } from "./ui/PlayerIcons";

const AUTO_SKIP_DELAY_MS = 1600;

interface SkipIntroOverlayProps {
  popoverOpen: boolean;
  lockedForLocalUser: boolean;
  chromeVisible?: boolean;
  inline?: boolean;
}

interface ActiveIntroPayload {
  segment: DetectedIntro;
  segKey: string;
}

export const SkipIntroOverlay = memo(function SkipIntroOverlay({
  popoverOpen,
  lockedForLocalUser,
  chromeVisible = true,
  inline = false,
}: SkipIntroOverlayProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const loaded = usePlayerStore((s) => s.loaded);
  const paused = usePlayerStore((s) => s.paused);
  const posHalfSec = usePlayerStore((s) => Math.floor(s.positionSecs * 2) / 2);

  const skipIntroMode = useAppStore((s) => s.skipIntroMode);
  const fullWidthPlayBar = useAppStore((s) => s.fullWidthPlayBar);
  const roomCode = useAppStore((s) => s.roomCode);
  const username = useAppStore((s) => s.username);
  const syncStatus = useSyncStore((s) => s.status);
  const participantCount = useSyncStore((s) => s.participants.length);
  const effectiveUsername = resolveEffectiveUsername(syncStatus, username);
  const introEnabled = skipIntroMode !== "off";
  const autoSkipIntro = skipIntroMode === "auto";

  const videoKey = useIntroStore((s) => s.videoKey);
  const segments = useIntroStore((s) => s.segments);
  const manualIntro = useIntroStore((s) => s.manualIntro);
  const dismissedKeys = useIntroStore((s) => s.dismissedKeys);
  const autoSkippedKeys = useIntroStore((s) => s.autoSkippedKeys);
  const skipVotesBySegKey = useIntroStore((s) => s.skipVotesBySegKey);
  const recordSkipVote = useIntroStore((s) => s.recordSkipVote);
  const removeSkipVote = useIntroStore((s) => s.removeSkipVote);
  const markAutoSkipped = useIntroStore((s) => s.markAutoSkipped);
  const dismissIntro = useIntroStore((s) => s.dismissIntro);
  const pushNote = useNotificationStore((s) => s.push);

  const effectiveSegments = useMemo(
    () => getEffectiveIntroSegments(segments, manualIntro),
    [segments, manualIntro],
  );

  const canVoteOnly = lockedForLocalUser && Boolean(roomCode) && syncStatus.state === "connected";

  const activeSegIndex = useMemo(() => {
    if (!loaded || !introEnabled || (lockedForLocalUser && !canVoteOnly) || popoverOpen) {
      return -1;
    }
    const found = findActiveIntroAt(posHalfSec, effectiveSegments);
    return found ? effectiveSegments.indexOf(found) : -1;
  }, [
    loaded,
    introEnabled,
    lockedForLocalUser,
    canVoteOnly,
    popoverOpen,
    posHalfSec,
    effectiveSegments,
  ]);

  const activePayload = useMemo<ActiveIntroPayload | null>(() => {
    if (activeSegIndex < 0) return null;
    const segment = effectiveSegments[activeSegIndex];
    if (!segment) return null;
    const segKey = buildIntroSegmentKey(videoKey, segment);
    if (dismissedKeys.includes(segKey)) return null;
    return { segment, segKey };
  }, [activeSegIndex, effectiveSegments, videoKey, dismissedKeys]);

  const presence = usePresencePayload(activePayload, 170);
  const current = presence.value;
  const currentRef = useRef(current);
  currentRef.current = current;
  const currentKey = current?.segKey ?? "";

  const shouldAutoSkip =
    Boolean(activePayload) &&
    !presence.exiting &&
    autoSkipIntro &&
    !canVoteOnly &&
    !paused &&
    Boolean(currentKey) &&
    !autoSkippedKeys.includes(currentKey);

  const [autoProgress, setAutoProgress] = useState(0);

  useEffect(() => {
    if (!shouldAutoSkip || !currentKey) {
      setAutoProgress(0);
      return;
    }
    const startMs = performance.now();
    let fired = false;
    const timer = window.setInterval(() => {
      const elapsed = performance.now() - startMs;
      const ratio = Math.min(1, elapsed / AUTO_SKIP_DELAY_MS);
      setAutoProgress(ratio);
      if (ratio >= 1 && !fired) {
        fired = true;
        window.clearInterval(timer);
        const target = currentRef.current;
        if (!target) return;
        markAutoSkipped(target.segKey);
        void executeSkipIntro(target.segment);
      }
    }, 45);
    return () => {
      window.clearInterval(timer);
    };
  }, [shouldAutoSkip, currentKey, markAutoSkipped]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const dispatchLayout = () => window.dispatchEvent(new CustomEvent("ep:glass-layout"));
    dispatchLayout();
    const settled = window.setTimeout(dispatchLayout, 320);
    return () => window.clearTimeout(settled);
  }, [presence.mounted, presence.exiting, fullWidthPlayBar]);

  if (!presence.mounted || !current) return null;

  const { segment, segKey } = current;
  const voteKey = buildIntroVoteKey(segment);
  const voters = skipVotesBySegKey[voteKey] ?? [];
  const iVoted = voters.some(
    (u) => u.trim().toLowerCase() === effectiveUsername.trim().toLowerCase(),
  );
  const spanSecs = Math.max(1, Math.round(segment.skipTargetSecs - segment.startSecs));
  const totalVoters = Math.max(1, participantCount, voters.length);
  const titleText = canVoteOnly
    ? iVoted
      ? isAr
        ? `صوّتّ للتخطي (${voters.length}/${totalVoters}) · بانتظار المضيف`
        : `Voted to skip (${voters.length}/${totalVoters}) · Waiting for host`
      : isAr
        ? "صوّت لطلب التخطي من المضيف"
        : "Vote to ask the host to skip"
    : segment.source === "audioMatch" && segment.matchedEpisodes >= 2
      ? isAr
        ? `مقدمة مطابقة عبر ${formatPlural(locale, segment.matchedEpisodes, {
            one: "حلقة واحدة",
            two: "حلقتين",
            few: "{count} حلقات",
            many: "{count} حلقة",
            other: "{count} حلقة",
          })} (${spanSecs}ث) · اضغط I للتخطي`
        : `Matched opening across ${segment.matchedEpisodes} episodes (${spanSecs}s) · Press I to skip`
      : isAr
        ? `مقدمة مكتشفة (${spanSecs}ث) · اضغط I للتخطي`
        : `Detected opening (${spanSecs}s) · Press I to skip`;

  const handleManualSkip = () => {
    if (canVoteOnly) {
      if (!iVoted) {
        recordSkipVote(voteKey, effectiveUsername);
        void syncSendIntroSkipVote(voteKey).catch((err) => {
          removeSkipVote(voteKey, effectiveUsername);
          pushNote(
            "error",
            formatUserError(
              err,
              isAr ? "تعذّر إرسال تصويت التخطي." : "Failed to send skip vote.",
            ),
          );
        });
      }
      return;
    }
    void executeSkipIntro(segment);
  };

  const localizedSegLabel = isAr
    ? segment.kind === "recap"
      ? "تخطي الملخص"
      : segment.label === "Opening Theme" || segment.label === "Skip Intro" || segment.kind === "intro"
        ? "تخطي المقدمة"
        : segment.label
    : segment.label;

  const pillLabel = canVoteOnly
    ? iVoted
      ? isAr
        ? `تم التصويت (${voters.length}/${totalVoters})`
        : `Voted to Skip (${voters.length}/${totalVoters})`
      : voters.length > 0
        ? isAr
          ? `تصويت التخطي (${voters.length}/${totalVoters})`
          : `Vote to Skip (${voters.length}/${totalVoters})`
        : isAr
          ? "تصويت للتخطي"
          : "Vote to Skip"
    : voters.length > 0
      ? isAr
        ? `${localizedSegLabel} · ${formatPlural(locale, voters.length, {
            one: "شخص طلب",
            two: "شخصان طلبا",
            few: "{count} طلبوا",
            many: "{count} طلبوا",
            other: "{count} طلبوا",
          })}`
        : `${segment.label} · ${voters.length} asked`
      : localizedSegLabel;

  const buttonNode = (
    <div
      dir={dir}
      className={`inline-flex items-center gap-1.5 ${
        presence.exiting ? "pointer-events-none ep-fluid-overlay-out" : "pointer-events-auto ep-fluid-overlay-in"
      }`}
    >
      <GlassHoverTip label={titleText}>
        <button
          type="button"
          dir={dir}
          data-glass-region="true"
          disabled={canVoteOnly && iVoted}
          aria-pressed={canVoteOnly ? iVoted : undefined}
          onClick={handleManualSkip}
          aria-label={
            canVoteOnly
              ? pillLabel
              : isAr
                ? `${localizedSegLabel} (اختصار I)`
                : `${segment.label} (shortcut I)`
          }
          className={`ep-glass-liquid-pill ep-press relative overflow-hidden h-9.5 px-4 rounded-full inline-flex items-center gap-2 text-[13px] font-semibold tracking-tight text-white/95 hover:text-white select-none ${
            canVoteOnly && iVoted ? "cursor-default opacity-90" : "cursor-pointer"
          }`}
        >
          {shouldAutoSkip && (
            <span
              aria-hidden="true"
              className={`ep-intro-countdown-fill absolute inset-0 pointer-events-none ${
                isAr ? "origin-right" : "origin-left"
              }`}
              style={{ transform: `scaleX(${autoProgress})` }}
            />
          )}
          <span className="relative z-[1] flex items-center gap-2">
            <PlayerSkipIntroIcon size={15} className="rtl:-scale-x-100" />
            <span>{pillLabel}</span>
          </span>
        </button>
      </GlassHoverTip>
      <GlassHoverTip
        label={
          shouldAutoSkip
            ? isAr
              ? "إلغاء التخطي التلقائي"
              : "Cancel auto-skip"
            : isAr
              ? "إغلاق"
              : "Dismiss"
        }
      >
        <button
          type="button"
          data-glass-region="true"
          onClick={() => dismissIntro(segKey)}
          aria-label={
            shouldAutoSkip
              ? isAr
                ? "إلغاء التخطي التلقائي"
                : "Cancel auto-skip"
              : isAr
                ? "إغلاق زر تخطي المقدمة"
                : "Dismiss skip intro"
          }
          className="ep-glass-liquid-pill ep-press h-8 w-8 rounded-full inline-flex items-center justify-center text-white/75 hover:text-white cursor-pointer shrink-0"
        >
          <AppCloseIcon size={11} />
        </button>
      </GlassHoverTip>
    </div>
  );

  if (inline) {
    return buttonNode;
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
        {buttonNode}
      </div>
    </div>
  );
});
