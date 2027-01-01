import { AppAlertIcon, AppFolderIcon, AppResetIcon, AppStreamBroadcastIcon } from "./ui/AppIcons";
import { OpenMediaIcon } from "./ui/LobbyIcons";
import { Button } from "./ui/Button";
import { LogoMark } from "./ui/LogoMark";
import { formatReadableMediaName } from "../lib/fileMismatch";
import { maskPeerDisplayName } from "../lib/syncController";
import { useAppStore } from "../store/useAppStore";
import { useStreamRequestState } from "../lib/useStreamRequestState";
import { useI18n } from "../i18n";

interface ViewportPlaceholderProps {
  loaded: boolean;
  isLoading?: boolean;
  isDragActive: boolean;
  playerError: string | null;
  clearanceBottom?: "none" | "bar" | "extended";
  onChooseFile: () => void;
  onChooseFolder?: () => void;
  onRetryPlayer?: () => void;
  onWatchStream?: () => void;
  onRequestStream?: () => void;
  activeStreamMedia?: string | null;
  activeStreamHost?: string | null;
  peerHasMedia?: boolean;
}

export function ViewportPlaceholder({
  loaded,
  isLoading = false,
  isDragActive,
  playerError,
  clearanceBottom = "bar",
  onChooseFile,
  onChooseFolder,
  onRetryPlayer,
  onWatchStream,
  onRequestStream,
  activeStreamMedia = null,
  activeStreamHost = null,
  peerHasMedia = false,
}: ViewportPlaceholderProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const displayStreamHost = activeStreamHost
    ? maskPeerDisplayName(activeStreamHost, hideParticipants, isAr)
    : null;
  const reqState = useStreamRequestState();
  if (loaded && !playerError) return null;
  if (isLoading && !playerError && !isDragActive) return null;

  const offsetClass =
    clearanceBottom === "extended"
      ? "-translate-y-[min(6rem,18vh)]"
      : clearanceBottom === "bar"
        ? "-translate-y-6"
        : "translate-y-0";

  return (
    <div className="ep-amethyst-canvas absolute inset-0 h-full w-full flex flex-col items-center justify-center p-6 select-none">
      <div className="pointer-events-none absolute inset-0 overflow-hidden z-0" aria-hidden="true">
        <div className="ep-ambient-orb-purple absolute left-[28%] top-[26%] h-64 w-64 rounded-full" />
        <div className="ep-ambient-orb-silver absolute right-[26%] top-[34%] h-64 w-64 rounded-full" />
      </div>
      {playerError ? (
        <div
          dir={dir}
          data-glass-region="true"
          className={`ep-glass-error anim-fade-slide-up relative z-10 max-w-md w-full rounded-[24px] p-7 text-center flex flex-col items-center gap-3.5 transition-[translate,scale,transform] duration-200 ${offsetClass}`}
        >
          <div className="ep-error-badge h-12 w-12 rounded-2xl text-rose-200 flex items-center justify-center">
            <AppAlertIcon variant="error" size={24} />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-[15px] font-semibold tracking-tight text-white">
              {isAr ? "تعذّر تشغيل الفيديو" : "Couldn't play this video"}
            </h3>
            <p className="text-xs text-secondary leading-relaxed">{playerError}</p>
          </div>
          <div
            className={
              onRetryPlayer
                ? "grid grid-cols-2 gap-2.5 w-full pt-1"
                : "flex items-center justify-center pt-1"
            }
          >
            {onRetryPlayer && (
              <Button
                variant="primary"
                size="sm"
                className="w-full justify-center"
                onClick={onRetryPlayer}
              >
                <AppResetIcon clockwise size={13.5} />
                <span>{isAr ? "إعادة المحاولة" : "Try Again"}</span>
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              className={onRetryPlayer ? "w-full justify-center" : ""}
              onClick={onChooseFile}
            >
              <OpenMediaIcon bare size={14} />
              <span>{isAr ? "اختيار ملف آخر" : "Choose Another File"}</span>
            </Button>
          </div>
        </div>
      ) : (
        <div
          dir={dir}
          className={`relative z-10 max-w-md w-full rounded-[26px] p-8 text-center flex flex-col items-center gap-4 transition-[translate,scale,transform,background-color] duration-200 ${offsetClass} ${
            isDragActive ? "ep-glass-sheet scale-[1.02]" : ""
          }`}
        >
          <div className={isDragActive ? "anim-drop-float" : ""}>
            <LogoMark
              variant="party"
              size={56}
              className={`transition-transform duration-200 ${
                isDragActive ? "scale-105 opacity-100" : "opacity-95"
              }`}
            />
          </div>
          <div className="space-y-1.5">
            <p className="text-base font-medium tracking-tight text-white">
              {isDragActive
                ? isAr
                  ? "أفلت الفيديو أو الترجمة أو مجلد الموسم هنا"
                  : "Drop video, subtitle, or season folder"
                : activeStreamMedia && activeStreamHost
                  ? formatReadableMediaName(activeStreamMedia).label || activeStreamMedia
                  : isAr
                    ? "اسحب فيلماً أو مجلد موسم هنا"
                    : "Drop a movie or season folder"}
            </p>
            <p
              className={`text-xs text-secondary leading-relaxed max-w-xs mx-auto ${
                activeStreamMedia && activeStreamHost && !isDragActive ? "truncate" : ""
              }`}
            >
              {activeStreamMedia && displayStreamHost && !isDragActive
                ? isAr ? (
                    <>
                      بث من{" "}
                      <span dir="ltr" className="inline-block [unicode-bidi:isolate] text-white/85">
                        {displayStreamHost}
                      </span>
                    </>
                  ) : (
                    <>
                      Shared by{" "}
                      <span dir="ltr" className="inline-block [unicode-bidi:isolate] text-white/85">
                        {displayStreamHost}
                      </span>
                    </>
                  )
                : isAr
                  ? <>يعمل مباشرة من جهازك — اسحب مجلد موسم كامل أو ملف ترجمة (<span dir="ltr" className="inline-block">.srt / .ass / .vtt</span>) في أي وقت.</>
                  : "Plays directly from your device — drag an entire season folder or an .srt, .ass, or .vtt file anytime."}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {onWatchStream && activeStreamMedia ? (
              <>
                <button
                  type="button"
                  onClick={onWatchStream}
                  className="ep-glass-stream-pill ep-press h-10 px-5 rounded-full inline-flex items-center justify-center gap-2 text-[13px] font-semibold text-white cursor-pointer whitespace-nowrap"
                >
                  <AppStreamBroadcastIcon size={15} className="shrink-0 text-emerald-100" />
                  <span>{isAr ? "مشاهدة البث" : "Watch Stream"}</span>
                </button>
                <Button variant="secondary" size="md" onClick={onChooseFile}>
                  <OpenMediaIcon bare size={15} />
                  {isAr ? "اختيار ملف فيديو" : "Choose Video File"}
                </Button>
              </>
            ) : (
              <>
                <Button variant="primary" size="md" onClick={onChooseFile}>
                  <OpenMediaIcon bare size={16} />
                  {isAr ? "اختيار ملف فيديو" : "Choose Video File"}
                </Button>
                {onChooseFolder && (
                  <Button variant="secondary" size="md" onClick={onChooseFolder}>
                    <AppFolderIcon size={16} />
                    {isAr ? "مجلد موسم" : "Season Folder"}
                  </Button>
                )}
                {peerHasMedia && onRequestStream && (
                  <button
                    type="button"
                    disabled={reqState.disabled}
                    onClick={onRequestStream}
                    className="ep-glass-stream-soft ep-press h-10 px-4 rounded-full inline-flex items-center justify-center gap-2 text-xs font-medium text-emerald-100 hover:text-white cursor-pointer whitespace-nowrap disabled:opacity-65 disabled:cursor-default"
                  >
                    <AppStreamBroadcastIcon size={14} className="shrink-0 text-emerald-300" />
                    <span>
                      {reqState.requestPending
                        ? isAr
                          ? "بانتظار البث…"
                          : "Waiting for stream…"
                        : reqState.cooldownSecs > 0
                          ? isAr
                            ? `طلب بث (${reqState.cooldownSecs}ث)`
                            : `Request (${reqState.cooldownSecs}s)`
                          : isAr
                            ? "طلب بث"
                            : "Request Stream"}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
