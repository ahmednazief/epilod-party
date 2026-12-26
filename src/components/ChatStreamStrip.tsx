import { memo, useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { formatReadableMediaName } from "../lib/fileMismatch";
import { playSoundCue } from "../lib/soundEffects";
import { startOrUpdateHostStream } from "../lib/streamActions";
import { useAppStore } from "../store/useAppStore";
import { useNotificationStore } from "../store/useNotificationStore";
import {
  STREAM_REQUEST_AUTO_DISMISS_MS,
  useStreamStore,
} from "../store/useStreamStore";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { AppCloseIcon, AppStreamBroadcastIcon } from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { LtrToken } from "./ui/LtrToken";

interface ChatStreamStripProps {
  suppressInvite?: boolean;
  onWatchStream?: () => void | Promise<void>;
}

/**
 * Ephemeral action prompt inside ChatSidebar.
 * Collapses to 0px during normal watching and active streaming (controls live in
 * TransportBar's StreamPanel popover); appears only for temporary 1-click
 * incoming stream requests or live stream invites when no local file is open.
 */
export const ChatStreamStrip = memo(function ChatStreamStrip({
  suppressInvite = false,
  onWatchStream,
}: ChatStreamStripProps) {
  const { dir, t, locale } = useI18n();
  const isAr = locale === "ar";
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const pushNote = useNotificationStore((s) => s.push);

  const streamRole = useStreamStore((s) => s.role);
  const activeStream = useStreamStore((s) => s.activeStream);
  const streamQuality = useStreamStore((s) => s.qualityPreset);
  const streamRequestFrom = useStreamStore((s) => s.streamRequestFrom);
  const streamRequestRequesters = useStreamStore((s) => s.streamRequestRequesters);
  const streamRequestReceivedAtMs = useStreamStore((s) => s.streamRequestReceivedAtMs);
  const dismissStreamRequest = useStreamStore((s) => s.dismissStreamRequest);
  const expireStreamRequest = useStreamStore((s) => s.expireStreamRequest);

  const [streamBusy, setStreamBusy] = useState(false);

  const requesters =
    streamRequestRequesters.length > 0
      ? streamRequestRequesters
      : streamRequestFrom
        ? [streamRequestFrom]
        : [];
  const primaryRequester = requesters[0] ?? null;

  const showLiveInvite =
    !suppressInvite && streamRole === "idle" && Boolean(activeStream) && !selectedFilePath;
  const showRequestPrompt =
    streamRole === "idle" &&
    !activeStream &&
    Boolean(selectedFilePath) &&
    Boolean(primaryRequester);
  const showStrip = showLiveInvite || showRequestPrompt;

  useEffect(() => {
    if (!showRequestPrompt || streamRequestReceivedAtMs === null) return;
    const remaining =
      STREAM_REQUEST_AUTO_DISMISS_MS - (Date.now() - streamRequestReceivedAtMs);
    if (remaining <= 0) {
      expireStreamRequest();
      return;
    }
    const timer = window.setTimeout(() => expireStreamRequest(), remaining);
    return () => window.clearTimeout(timer);
  }, [showRequestPrompt, streamRequestReceivedAtMs, expireStreamRequest]);

  const extraCount = Math.max(0, requesters.length - 1);
  const dismissLabel = isAr
    ? "تجاهل وإسكات الطلبات ٣ دقائق"
    : "Dismiss & snooze requests for 3m";

  return (
    <AnimatedCollapse open={showStrip} variant="liquid">
      <div dir={dir} className="px-4 pb-1.5 shrink-0">
        <div
          data-live={showLiveInvite ? "true" : "false"}
          className="ep-chat-stream-strip rounded-full px-2.5 py-1"
        >
          {showLiveInvite && activeStream && (
            <div className="flex items-center justify-between gap-2 min-h-[28px]">
              <div className="flex items-center gap-2 min-w-0">
                <AppStreamBroadcastIcon size={14} className="shrink-0 text-emerald-300/90 ms-0.5" />
                <GlassHoverTip
                  placement="top"
                  label={formatReadableMediaName(activeStream.mediaName).label || activeStream.mediaName}
                >
                  <span className="text-[11.5px] font-medium text-white/90 truncate">
                    {isAr ? (
                      <>
                        يبث <LtrToken>{activeStream.hostUsername}</LtrToken>
                      </>
                    ) : (
                      <>
                        <LtrToken>{activeStream.hostUsername}</LtrToken> is live
                      </>
                    )}
                  </span>
                </GlassHoverTip>
              </div>
              <button
                type="button"
                disabled={streamBusy}
                onClick={() => {
                  if (streamBusy || !onWatchStream) return;
                  setStreamBusy(true);
                  void Promise.resolve(onWatchStream()).finally(() => {
                    setStreamBusy(false);
                  });
                }}
                className="ep-glass-stream-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap"
              >
                <span>{t("stream.watchShort")}</span>
              </button>
            </div>
          )}

          {showRequestPrompt && primaryRequester && (
            <div className="flex items-center justify-between gap-2 min-h-[28px]">
              <div className="flex items-center gap-2 min-w-0">
                <AppStreamBroadcastIcon size={14} className="shrink-0 text-emerald-300/90 ms-0.5" />
                <span className="text-[11.5px] font-medium text-white/90 truncate">
                  {requesters.length >= 3 ? (
                    isAr ? (
                      <>
                        طلب <LtrToken>{primaryRequester}</LtrToken> و{extraCount} آخرون البث
                      </>
                    ) : (
                      <>
                        <LtrToken>{primaryRequester}</LtrToken> &amp; {extraCount} others asked
                      </>
                    )
                  ) : requesters.length === 2 ? (
                    isAr ? (
                      <>
                        طلب <LtrToken>{requesters[0]}</LtrToken> و<LtrToken>{requesters[1]}</LtrToken> البث
                      </>
                    ) : (
                      <>
                        <LtrToken>{requesters[0]}</LtrToken> &amp; <LtrToken>{requesters[1]}</LtrToken> asked
                      </>
                    )
                  ) : isAr ? (
                    <>
                      طلب <LtrToken>{primaryRequester}</LtrToken> البث
                    </>
                  ) : (
                    <>
                      <LtrToken>{primaryRequester}</LtrToken> asked to stream
                    </>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={streamBusy}
                  onClick={() => {
                    if (streamBusy) return;
                    setStreamBusy(true);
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
                        setStreamBusy(false);
                      });
                  }}
                  className="ep-glass-stream-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium text-white cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap"
                >
                  <span>{isAr ? "بث" : "Stream"}</span>
                </button>
                <button
                  type="button"
                  aria-label={dismissLabel}
                  title={dismissLabel}
                  onClick={() => dismissStreamRequest()}
                  className="ep-bar-icon-btn ep-press h-6 w-6 rounded-full inline-flex items-center justify-center text-muted hover:text-white cursor-pointer"
                >
                  <AppCloseIcon size={11} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </AnimatedCollapse>
  );
});
