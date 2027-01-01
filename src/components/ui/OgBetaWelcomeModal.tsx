import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getOrCreateWatcherIdentity } from "../../lib/presence";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { isOgBetaWatcherId } from "../../lib/verifiedUsers";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { AppBugReportIcon, AppCloseIcon, AppVerifiedSealIcon } from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";

const OG_BETA_WELCOME_STORAGE_KEY = "epilod_og_beta_welcome_seen_v1";

function isDevPreview(): boolean {
  if (!import.meta.env.DEV || typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("previewOgBeta") === "1";
}

function hasSeenWelcome(): boolean {
  try {
    return localStorage.getItem(OG_BETA_WELCOME_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function OgBetaWelcomeModal() {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const gradId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const username = useAppStore((s) => s.username);
  const [open, setOpen] = useState(false);
  const { mounted, exiting } = useAnimatedPresence(open, 200);

  const previewMode = isDevPreview();

  useEffect(() => {
    if (previewMode) {
      setOpen(true);
      return;
    }

    const { watcherId } = getOrCreateWatcherIdentity();
    if (!isOgBetaWatcherId(watcherId) || hasSeenWelcome()) return;

    const timer = window.setTimeout(() => {
      setOpen(true);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [previewMode]);

  const handleDismiss = useCallback(() => {
    if (!previewMode) {
      try {
        localStorage.setItem(OG_BETA_WELCOME_STORAGE_KEY, "1");
      } catch {
        // Ignore storage write failures in restricted environments.
      }
    }
    setOpen(false);
  }, [previewMode]);

  useModalFocusTrap(open && !exiting, dialogRef);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        handleDismiss();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, handleDismiss]);

  if (!mounted) return null;

  const trimmedName = username?.trim() ?? "";
  const isDefaultName = !trimmedName || trimmedName.toLowerCase() === "viewer";
  const heading = !isDefaultName
    ? (isAr ? `أهلاً، ${trimmedName}` : `Welcome, ${trimmedName}`)
    : previewMode
      ? (isAr ? "أهلاً، Haneen" : "Welcome, Haneen")
      : (isAr ? "أهلاً بك في النسخة التجريبية المبكرة" : "Welcome to the OG Beta");

  return createPortal(
    <div
      dir={dir}
      className={`fixed inset-0 z-[115] flex items-center justify-center p-4 ${
        exiting ? "pointer-events-none" : ""
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="ep-og-beta-title"
    >
      <div
        aria-hidden="true"
        onPointerDown={handleDismiss}
        className={`ep-modal-backdrop fixed inset-0 ${
          exiting ? "anim-backdrop-out" : "anim-backdrop-in"
        }`}
      />

      <div
        ref={dialogRef}
        dir={dir}
        onPointerDown={(e) => e.stopPropagation()}
        className={`ep-glass-sheet relative z-10 w-full max-w-[420px] rounded-[24px] p-6 border border-white/[0.10] shadow-2xl space-y-5 ${
          exiting ? "anim-modal-out" : "anim-modal-in"
        }`}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="h-11 w-11 rounded-2xl bg-amber-500/[0.11] flex items-center justify-center shrink-0">
              <AppVerifiedSealIcon
                size={24}
                gradId={gradId}
                variant="og_beta"
                className="drop-shadow-[0_0_8px_rgba(245,158,11,0.45)]"
              />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-semibold tracking-wide text-amber-300/90">
                {isAr ? "مُجرّب مبكر (OG)" : "OG Beta Tester"}
              </div>
              <h2
                id="ep-og-beta-title"
                dir="auto"
                className="text-[17px] font-semibold tracking-tight text-white truncate rtl:text-right"
              >
                {heading}
              </h2>
            </div>
          </div>

          <GlassHoverTip label={isAr ? "إغلاق" : "Close"}>
            <button
              type="button"
              onClick={handleDismiss}
              aria-label={isAr ? "إغلاق" : "Close"}
              className="ep-bar-icon-btn h-7 w-7 rounded-full inline-flex items-center justify-center text-white/55 hover:text-white cursor-pointer shrink-0 -me-1 -mt-1"
            >
              <AppCloseIcon size={13} />
            </button>
          </GlassHoverTip>
        </div>

        {/* Body */}
        <div className="space-y-3 text-[13px] leading-[1.6] text-white/75">
          {isAr ? (
            <>
              <p>حصلت على شارة التجربة المبكرة (OG) 💛 شكراً لانضمامك وتجربتك لـ Epilod Party.</p>
              <p>لو لاحظت أي مشكلة أو خلل أثناء المشاهدة، اضغط أيقونة الإبلاغ بالأعلى أو استخدم الاختصار التالي لإرسال بلاغ سريع مع لقطة شاشة.</p>
            </>
          ) : (
            <>
              <p>
                You&apos;ve got the OG Beta Tester badge now 💛 Thanks for
                jumping in early and testing Epilod Party.
              </p>
              <p>
                Spot anything weird, buggy, or off while watching? Hit the bug icon up top
                or use the shortcut below to send a quick report with a screenshot straight
                to us.
              </p>
            </>
          )}
        </div>

        {/* Shortcut Hint */}
        <div className="rounded-2xl bg-white/[0.045] px-3.5 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <AppBugReportIcon size={15} className="text-amber-300/90 shrink-0" />
            <span className="text-[12.5px] font-medium text-white/85 truncate">
              {isAr ? "يمكنك الإبلاغ عن أي مشكلة في أي وقت" : "Report an issue anytime"}
            </span>
          </div>
          <kbd dir="ltr" className="rounded-lg bg-white/[0.08] px-2.5 py-1 text-[11px] font-mono font-medium text-white/80 shrink-0">
            Ctrl + Shift + B
          </kbd>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end pt-1">
          <button
            type="button"
            onClick={handleDismiss}
            className="ep-glass-primary-pill ep-press h-9 px-5 rounded-full text-[12.5px] font-semibold text-white cursor-pointer"
          >
            {isAr ? "فهمت" : "Got it"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
