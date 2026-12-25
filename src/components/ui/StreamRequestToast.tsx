import { memo, useState, type CSSProperties } from "react";
import { useI18n } from "../../i18n";
import { playSoundCue } from "../../lib/soundEffects";
import { startOrUpdateHostStream } from "../../lib/streamActions";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useAppStore } from "../../store/useAppStore";
import { useChatStore } from "../../store/useChatStore";
import { useNotificationStore } from "../../store/useNotificationStore";
import { useStreamStore } from "../../store/useStreamStore";
import { AppCloseIcon, AppStreamBroadcastIcon } from "./AppIcons";
import { LtrToken } from "./LtrToken";

/**
 * Actionable 1-click stream request toast shown ONLY when ChatSidebar is closed,
 * avoiding duplication with the temporary prompt inside ChatStreamStrip.
 */
export const StreamRequestToast = memo(function StreamRequestToast() {
  const { dir, t, locale } = useI18n();
  const isAr = locale === "ar";
  const chatOpen = useChatStore((s) => s.chatOpen);
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const streamRole = useStreamStore((s) => s.role);
  const activeStream = useStreamStore((s) => s.activeStream);
  const streamQuality = useStreamStore((s) => s.qualityPreset);
  const streamRequestFrom = useStreamStore((s) => s.streamRequestFrom);
  const setStreamRequestFrom = useStreamStore((s) => s.setStreamRequestFrom);
  const pushNote = useNotificationStore((s) => s.push);

  const [busy, setBusy] = useState(false);

  const show =
    !chatOpen &&
    streamRole === "idle" &&
    !activeStream &&
    Boolean(selectedFilePath) &&
    Boolean(streamRequestFrom);

  const { mounted, exiting } = useAnimatedPresence(show, 200);
  if (!mounted || !streamRequestFrom) return null;

  return (
    <div
      dir={dir}
      style={{ "--peek-accent-rgb": "16, 185, 129" } as CSSProperties}
      data-glass-region="true"
      className={`ep-social-toast-glass relative overflow-hidden w-full rounded-[18px] p-3 ${
        exiting ? "ep-invite-card-out pointer-events-none" : "ep-invite-card-in pointer-events-auto"
      }`}
    >
      <div className="relative z-[1] flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <AppStreamBroadcastIcon size={16} className="shrink-0 text-emerald-300" />
          <div className="min-w-0">
            <p className="text-[12px] font-semibold text-white leading-tight truncate">
              {isAr ? (
                <>
                  طلب <LtrToken>{streamRequestFrom}</LtrToken> البث
                </>
              ) : (
                <>
                  <LtrToken>{streamRequestFrom}</LtrToken> requested stream
                </>
              )}
            </p>
            <p className="text-[11px] text-white/60 leading-tight mt-0.5 truncate">
              {isAr ? "سينضم تلقائياً عند البدء" : "Will join automatically"}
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
                  setStreamRequestFrom(null);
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
          <button
            type="button"
            aria-label={isAr ? "تجاهل طلب البث" : "Dismiss stream request"}
            onClick={() => setStreamRequestFrom(null)}
            className="ep-bar-icon-btn ep-press h-6.5 w-6.5 rounded-full inline-flex items-center justify-center text-white/50 hover:text-white cursor-pointer"
          >
            <AppCloseIcon size={11} />
          </button>
        </div>
      </div>
    </div>
  );
});
