import { memo, useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "../../i18n";
import { formatPlural } from "../../i18n/plural";
import { playSoundCue } from "../../lib/soundEffects";
import { startOrUpdateHostStream } from "../../lib/streamActions";
import { maskPeerDisplayName } from "../../lib/syncController";
import { usePresencePayload } from "../../lib/useAnimatedPresence";
import { useAppStore } from "../../store/useAppStore";
import { useChatStore } from "../../store/useChatStore";
import { useNotificationStore } from "../../store/useNotificationStore";
import {
  STREAM_REQUEST_AUTO_DISMISS_MS,
  useStreamStore,
} from "../../store/useStreamStore";
import { AppCloseIcon, AppStreamBroadcastIcon } from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";
import { LtrToken } from "./LtrToken";

/**
 * Actionable 1-click stream request toast shown ONLY when ChatSidebar is closed,
 * avoiding duplication with the temporary prompt inside ChatStreamStrip.
 * Coalesces multiple requesters, auto-dismisses after 20s, and snoozes for 3m on X.
 */
export const StreamRequestToast = memo(function StreamRequestToast() {
  const { dir, t, locale } = useI18n();
  const isAr = locale === "ar";
  const chatOpen = useChatStore((s) => s.chatOpen);
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const streamRole = useStreamStore((s) => s.role);
  const activeStream = useStreamStore((s) => s.activeStream);
  const streamQuality = useStreamStore((s) => s.qualityPreset);
  const streamRequestFrom = useStreamStore((s) => s.streamRequestFrom);
  const streamRequestRequesters = useStreamStore((s) => s.streamRequestRequesters);
  const streamRequestReceivedAtMs = useStreamStore((s) => s.streamRequestReceivedAtMs);
  const dismissStreamRequest = useStreamStore((s) => s.dismissStreamRequest);
  const expireStreamRequest = useStreamStore((s) => s.expireStreamRequest);
  const pushNote = useNotificationStore((s) => s.push);

  const [busy, setBusy] = useState(false);

  const requesters =
    streamRequestRequesters.length > 0
      ? streamRequestRequesters
      : streamRequestFrom
        ? [streamRequestFrom]
        : [];
  const primaryRequester = requesters[0] ?? null;

  const show =
    !chatOpen &&
    streamRole === "idle" &&
    !activeStream &&
    Boolean(selectedFilePath) &&
    Boolean(primaryRequester);

  useEffect(() => {
    if (!show || streamRequestReceivedAtMs === null) return;
    const remaining =
      STREAM_REQUEST_AUTO_DISMISS_MS - (Date.now() - streamRequestReceivedAtMs);
    if (remaining <= 0) {
      expireStreamRequest();
      return;
    }
    const timer = window.setTimeout(() => expireStreamRequest(), remaining);
    return () => window.clearTimeout(timer);
  }, [show, streamRequestReceivedAtMs, expireStreamRequest]);

  const presence = usePresencePayload(show ? requesters : null, 200);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const dispatchLayout = () => window.dispatchEvent(new CustomEvent("ep:glass-layout"));
    dispatchLayout();
    const settled = window.setTimeout(dispatchLayout, 300);
    return () => window.clearTimeout(settled);
  }, [presence.mounted, presence.exiting]);

  if (!presence.mounted || !presence.value || presence.value.length === 0) return null;

  const activeRequesters = presence.value;
  const activePrimary = maskPeerDisplayName(activeRequesters[0], hideParticipants, isAr);
  const extraCount = Math.max(0, activeRequesters.length - 1);
  const isPlural = activeRequesters.length > 1;
  const dismissLabel = isAr
    ? "تجاهل وإسكات الطلبات 3 دقائق"
    : "Dismiss & snooze requests for 3m";

  return (
    <div
      dir={dir}
      style={{ "--peek-accent-rgb": "16, 185, 129" } as CSSProperties}
      data-glass-region="true"
      className={`ep-social-toast-glass relative overflow-hidden w-full rounded-[18px] p-3 ${
        presence.exiting
          ? "ep-invite-card-out pointer-events-none"
          : "ep-invite-card-in pointer-events-auto"
      }`}
    >
      <div className="relative z-[1] flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <AppStreamBroadcastIcon size={16} className="shrink-0 text-emerald-300 ep-stream-toast-icon" />
          <div className="min-w-0">
            <p className="text-[12px] font-semibold text-white leading-tight truncate">
              {hideParticipants ? (
                isAr ? (
                  formatPlural(locale, activeRequesters.length, {
                    one: "طلب مشارك البث",
                    two: "طلب مشاركان البث",
                    few: "طلب {count} مشاركين البث",
                    many: "طلب {count} مشاركاً البث",
                    other: "طلب {count} مشارك البث",
                  })
                ) : (
                  formatPlural(locale, activeRequesters.length, {
                    one: "A viewer requested stream",
                    other: "{count} viewers requested stream",
                  })
                )
              ) : activeRequesters.length >= 3 ? (
                isAr ? (
                  <>
                    طلب <LtrToken>{activePrimary}</LtrToken>{" "}
                    {formatPlural(locale, extraCount, {
                      one: "وآخر",
                      two: "وآخران",
                      few: "و{count} آخرون",
                      many: "و{count} آخرين",
                      other: "و{count} آخرين",
                    })}{" "}
                    البث
                  </>
                ) : (
                  <>
                    <LtrToken>{activePrimary}</LtrToken> &amp; {extraCount} others requested stream
                  </>
                )
              ) : activeRequesters.length === 2 ? (
                isAr ? (
                  <>
                    طلب <LtrToken>{activeRequesters[0]}</LtrToken> و<LtrToken>{activeRequesters[1]}</LtrToken> البث
                  </>
                ) : (
                  <>
                    <LtrToken>{activeRequesters[0]}</LtrToken> &amp; <LtrToken>{activeRequesters[1]}</LtrToken> requested stream
                  </>
                )
              ) : isAr ? (
                <>
                  طلب <LtrToken>{activePrimary}</LtrToken> البث
                </>
              ) : (
                <>
                  <LtrToken>{activePrimary}</LtrToken> requested stream
                </>
              )}
            </p>
            <p className="text-[11px] text-white/60 leading-tight mt-0.5 truncate">
              {isAr
                ? isPlural
                  ? "سينضمون تلقائياً عند البدء"
                  : "سينضم تلقائياً عند البدء"
                : "Will join automatically"}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (busy) return;
              setBusy(true);
              void startOrUpdateHostStream(
                streamQuality,
                false,
                t("stream.subtitlesExtractedToast"),
              )
                .then(() => {
                  expireStreamRequest();
                })
                .catch(() => {
                  pushNote("error", t("stream.errorStart"));
                  playSoundCue("errorTone");
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
            className="ep-glass-stream-pill ep-press h-7 px-3 rounded-full inline-flex items-center text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            {isAr ? "بث" : "Stream"}
          </button>
          <GlassHoverTip label={dismissLabel}>
            <button
              type="button"
              aria-label={dismissLabel}
              onClick={() => dismissStreamRequest()}
              className="ep-bar-icon-btn ep-press h-6.5 w-6.5 rounded-full inline-flex items-center justify-center text-white/50 hover:text-white cursor-pointer"
            >
              <AppCloseIcon size={11} />
            </button>
          </GlassHoverTip>
        </div>
      </div>
    </div>
  );
});
