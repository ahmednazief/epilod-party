import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { isDesktop } from "../../lib/bridge";
import { readLinkedAccount, runOAuthAccountAction } from "../../lib/oauthRecovery";
import { playSoundCue } from "../../lib/soundEffects";
import { formatUserError } from "../../lib/errors";
import { useAppStore } from "../../store/useAppStore";
import { useNotificationStore } from "../../store/useNotificationStore";
import { useUpdaterStore } from "../../store/useUpdaterStore";
import { useI18n } from "../../i18n";
import { AppCloseIcon, AppDiscordBrandIcon } from "./AppIcons";

const PROMPT_SEEN_STORAGE_KEY = "ep.discordLinkPromptSeen.v1";
const SHOW_DELAY_MS = 2500;
const AUTO_DISMISS_MS = 18_000;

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
  const pushNote = useNotificationStore((s) => s.push);

  const [visible, setVisible] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const dismissTimerRef = useRef<number | null>(null);

  const dismiss = useCallback(() => {
    markPromptSeen();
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

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current !== null) {
        window.clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isDesktop()) return;
    if (readLinkedAccount() || hasSeenPrompt()) return;

    const timer = window.setTimeout(() => {
      if (!readLinkedAccount() && !hasSeenPrompt()) {
        setVisible(true);
      }
    }, SHOW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!visible || exiting || hovered || connecting) return;
    const timer = window.setTimeout(() => {
      dismiss();
    }, AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [visible, exiting, hovered, connecting, dismiss]);

  const handleConnect = async () => {
    if (connecting) return;
    if (passphrase.trim().length < 6) {
      pushNote(
        "warn",
        isAr
          ? "أدخل كلمة سر استعادة (6 أحرف على الأقل) لتشفير النسخة السحابية."
          : "Enter a recovery passphrase (min 6 chars) to encrypt your cloud backup.",
      );
      return;
    }
    setConnecting(true);
    try {
      const res = await runOAuthAccountAction({
        provider: "discord",
        mode: "link",
        serverEndpoint,
        appVersion: currentVersion || "0.4.3",
        passphrase,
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
            ? "حساب Discord هذا مرتبط مسبقاً. يمكنك استعادته من الإعدادات ← الحساب."
            : "This Discord account is already linked. You can restore it from Settings → Account.",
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

  if (!visible) return null;

  return (
    <div
      dir={dir}
      style={{ "--peek-accent-rgb": "88, 101, 242" } as CSSProperties}
      data-glass-region="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`group ep-social-toast-glass relative overflow-hidden w-full rounded-[18px] p-3 ${
        exiting ? "ep-invite-card-out pointer-events-none" : "ep-invite-card-in pointer-events-auto"
      }`}
    >
      <div className="relative z-[1] flex items-start gap-2.5">
        <div className="h-9 w-9 rounded-xl bg-[#5865F2]/20 border border-[#5865F2]/35 text-[#9aa7ff] flex items-center justify-center shrink-0 mt-0.5">
          <AppDiscordBrandIcon size={18} />
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[12.5px] font-semibold text-white leading-tight">
              {isAr ? "احفظ ملفك الشخصي" : "Save your profile"}
            </p>
            <button
              type="button"
              onClick={dismiss}
              aria-label={isAr ? "إغلاق تذكير نسخ Discord" : "Dismiss Discord backup reminder"}
              className="ep-bar-icon-btn -mt-0.5 -me-0.5 h-5 w-5 rounded-full flex items-center justify-center text-white/45 hover:text-white cursor-pointer shrink-0"
            >
              <AppCloseIcon size={12} />
            </button>
          </div>

          <p className="mt-1 text-[11.5px] leading-snug text-white/68">
            {isAr
              ? "تم إنشاء ملفك الشخصي الجديد. اربط Discord لحفظ أصدقائك ومحادثاتك وتقييماتك — أو لاستعادة حسابك السابق في أي وقت من الإعدادات."
              : "Your new profile is ready. Connect Discord to keep your friends, chats, and ratings safe — or restore an existing account anytime in Settings."}
          </p>

          <input
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder={isAr ? "كلمة سر الاستعادة (6 أحرف على الأقل)" : "Recovery passphrase (min 6 chars)"}
            disabled={connecting}
            className="mt-2 w-full h-7 px-2.5 rounded-lg bg-black/30 border border-white/15 text-[11px] text-white placeholder:text-white/40 focus:outline-none focus:border-[#5865F2]/70"
          />

          <div className="mt-2.5 flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={connecting}
              onClick={dismiss}
              className="ep-glass-pill ep-press h-7 px-2.5 rounded-full text-[11px] font-medium text-white/75 hover:text-white cursor-pointer disabled:opacity-50"
            >
              {isAr ? "لاحقاً" : "Later"}
            </button>
            <button
              type="button"
              disabled={connecting}
              onClick={() => void handleConnect()}
              className="ep-press h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold bg-[#5865F2] hover:bg-[#6975f5] text-white cursor-pointer disabled:opacity-60"
            >
              <AppDiscordBrandIcon size={12} />
              <span>
                {connecting
                  ? (isAr ? "جارٍ الربط…" : "Connecting…")
                  : (isAr ? "ربط Discord" : "Connect Discord")}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
