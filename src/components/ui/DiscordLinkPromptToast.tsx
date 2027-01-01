import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { isDesktop } from "../../lib/bridge";
import { FALLBACK_APP_VERSION } from "../../lib/appVersion";
import { readLinkedAccount, runOAuthAccountAction } from "../../lib/oauthRecovery";
import { playSoundCue } from "../../lib/soundEffects";
import { formatUserError } from "../../lib/errors";
import { useAppStore } from "../../store/useAppStore";
import { useNotificationStore } from "../../store/useNotificationStore";
import { useUpdaterStore } from "../../store/useUpdaterStore";
import { useI18n } from "../../i18n";
import { AppCloseIcon, AppDiscordBrandIcon } from "./AppIcons";
import { DiscordRecoveryGuideModal } from "./DiscordRecoveryGuide";
import { GlassHoverTip } from "./GlassHoverTip";

const PROMPT_SEEN_STORAGE_KEY = "ep.discordLinkPromptSeen.v1";
const SHOW_DELAY_MS = 2500;
const AUTO_DISMISS_MS = 18_000;

function isDevPreviewEnabled(): boolean {
  return (
    import.meta.env.DEV &&
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("previewDiscordToast") === "1"
  );
}

function hasSeenPrompt(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(PROMPT_SEEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function markPromptSeen(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PROMPT_SEEN_STORAGE_KEY, "1");
  } catch {
    // ignore storage errors
  }
}

export const DiscordLinkPromptToast = memo(function DiscordLinkPromptToast() {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const currentVersion = useUpdaterStore((s) => s.status?.currentVersion ?? "");
  const serverEndpoint = useAppStore((s) => s.serverEndpoint);
  const screen = useAppStore((s) => s.screen);
  const pushNote = useNotificationStore((s) => s.push);

  const [visible, setVisible] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const dismissTimerRef = useRef<number | null>(null);

  const hideToast = useCallback(() => {
    setExiting(true);
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
    }
    dismissTimerRef.current = window.setTimeout(() => {
      dismissTimerRef.current = null;
      setVisible(false);
      setExiting(false);
    }, 220);
  }, []);

  const dismiss = useCallback(() => {
    markPromptSeen();
    hideToast();
  }, [hideToast]);

  const autoDismiss = useCallback(() => {
    hideToast();
  }, [hideToast]);

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current !== null) {
        window.clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (isDevPreviewEnabled()) {
      setVisible(true);
      return;
    }
    if (!isDesktop()) return;
    if (screen === "room") return;
    if (readLinkedAccount() || hasSeenPrompt()) return;

    const timer = window.setTimeout(() => {
      if (useAppStore.getState().screen !== "room" && !readLinkedAccount() && !hasSeenPrompt()) {
        setVisible(true);
      }
    }, SHOW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [screen]);

  useEffect(() => {
    if (isDevPreviewEnabled()) return;
    if (!visible || exiting || hovered || connecting || guideOpen) return;
    const timer = window.setTimeout(() => {
      autoDismiss();
    }, AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [visible, exiting, hovered, connecting, guideOpen, autoDismiss]);

  const handleConnect = async () => {
    if (connecting) return;
    setConnecting(true);
    try {
      const res = await runOAuthAccountAction({
        provider: "discord",
        mode: "link",
        serverEndpoint,
        appVersion: currentVersion || FALLBACK_APP_VERSION,
      });
      if (res.ok) {
        playSoundCue("codeCopied");
        pushNote(
          "success",
          isAr
            ? "تم ربط Discord — بياناتك محفوظة الآن."
            : "Connected with Discord — your data is backed up.",
          4000,
          "discord-link-prompt",
        );
        dismiss();
      } else if (res.conflict) {
        pushNote(
          "info",
          isAr
            ? "حساب Discord هذا مرتبط مسبقًا. يمكنك استعادته من الإعدادات ← التخزين."
            : "This Discord account is already linked. You can restore it from Settings → Storage.",
          5500,
          "discord-link-prompt",
        );
        dismiss();
      } else {
        pushNote(
          "warn",
          res.error || (isAr ? "تعذر ربط حساب Discord." : "Could not link Discord."),
          4500,
          "discord-link-prompt",
        );
      }
    } catch (err) {
      pushNote(
        "error",
        formatUserError(err, isAr ? "فشل تسجيل الدخول عبر Discord." : "Discord sign-in failed."),
        5000,
        "discord-link-prompt",
      );
    } finally {
      setConnecting(false);
    }
  };

  if (!visible && !guideOpen) return null;

  return (
    <>
      {visible && (
        <div
          dir={dir}
          style={{ "--peek-accent-rgb": "88, 101, 242" } as CSSProperties}
          data-glass-region="true"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          className={`group ep-social-toast-glass relative overflow-hidden w-full rounded-[18px] p-3.5 ${
            exiting ? "ep-invite-card-out pointer-events-none" : "ep-invite-card-in pointer-events-auto"
          }`}
        >
          <div className="relative z-[1] flex items-start gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#5865F2]/22 text-[#a5b4fc] flex items-center justify-center shrink-0 mt-0.5">
              <AppDiscordBrandIcon size={18} />
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-start justify-between gap-2">
                <p className="text-[12.5px] font-semibold text-white leading-tight">
                  {isAr ? "احفظ بياناتك على Discord" : "Back up with Discord"}
                </p>
                <GlassHoverTip label={isAr ? "إغلاق" : "Close"}>
                  <button
                    type="button"
                    onClick={dismiss}
                    aria-label={isAr ? "إغلاق تذكير نسخ Discord" : "Dismiss Discord backup reminder"}
                    className="ep-bar-icon-btn -mt-0.5 -me-0.5 h-5 w-5 rounded-full flex items-center justify-center text-white/45 hover:text-white cursor-pointer shrink-0"
                  >
                    <AppCloseIcon size={12} />
                  </button>
                </GlassHoverTip>
              </div>

              <p className="mt-1 text-[11.5px] leading-snug text-white/65">
                {isAr
                  ? "خلي أصدقاءك وتقييماتك وسجل مشاهدتك محفوظين لو غيّرت جهازك أو نزّلت ويندوز."
                  : "Keep your friends, ratings, and history safe if you switch PCs or reinstall Windows."}
              </p>

              <div className="mt-3 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setGuideOpen(true)}
                  className="text-[11px] font-medium text-[#b4bdfb] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                >
                  {isAr ? "كيف يعمل؟" : "How it works"}
                </button>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={dismiss}
                    className="text-[11px] font-medium text-white/55 hover:text-white/90 px-1 py-1 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {isAr ? "لاحقاً" : "Later"}
                  </button>
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={() => void handleConnect()}
                    className="ep-glass-discord-pill ep-press h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-60 whitespace-nowrap"
                  >
                    <AppDiscordBrandIcon size={12} />
                    <span>
                      {connecting
                        ? (isAr ? "جارٍ الربط…" : "Connecting…")
                        : (isAr ? "ربط Discord" : "Connect")}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <DiscordRecoveryGuideModal
        open={guideOpen}
        dir={dir}
        isAr={isAr}
        onClose={() => setGuideOpen(false)}
      />
    </>
  );
});
