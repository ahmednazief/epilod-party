import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../i18n";
import { usePresencePayload } from "../../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { useConfirmStore } from "../../store/useConfirmStore";
import { AppCloseIcon } from "./AppIcons";
import { Button } from "./Button";
import { GlassHoverTip } from "./GlassHoverTip";

export function ConfirmDialogModal() {
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const pending = useConfirmStore((s) => s.pending);
  const accept = useConfirmStore((s) => s.accept);
  const cancel = useConfirmStore((s) => s.cancel);

  const presence = usePresencePayload(pending, 180);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const isOpen = Boolean(pending);

  useModalFocusTrap(isOpen && !presence.exiting, dialogRef);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, cancel]);

  if (!presence.mounted || !presence.value || typeof document === "undefined") {
    return null;
  }

  const req = presence.value;
  const confirmLabel = req.confirmLabel ?? (isAr ? "تأكيد" : "Confirm");
  const cancelLabel = req.cancelLabel ?? (isAr ? "إلغاء" : "Cancel");
  const tone = req.tone ?? "default";

  return createPortal(
    <div
      dir={dir}
      role="dialog"
      aria-modal="true"
      aria-labelledby="ep-confirm-dialog-title"
      className={`fixed inset-0 z-[141] flex items-center justify-center p-4 ${
        presence.exiting ? "pointer-events-none" : ""
      }`}
    >
      <div
        aria-hidden="true"
        onPointerDown={() => {
          if (!presence.exiting) cancel();
        }}
        className={`ep-modal-backdrop fixed inset-0 ${
          presence.exiting ? "anim-backdrop-out" : "anim-backdrop-in"
        }`}
      />

      <div
        ref={dialogRef}
        tabIndex={-1}
        onPointerDown={(e) => e.stopPropagation()}
        className={`ep-glass-sheet relative z-10 w-full max-w-[400px] rounded-[24px] p-6 shadow-2xl space-y-5 focus:outline-none ${
          presence.exiting ? "anim-modal-out" : "anim-modal-in"
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <h2
            id="ep-confirm-dialog-title"
            dir="auto"
            className="text-[16px] font-semibold tracking-tight text-white leading-snug rtl:text-right"
          >
            {req.title}
          </h2>
          <GlassHoverTip label={isAr ? "إغلاق" : "Close"}>
            <button
              type="button"
              onClick={cancel}
              aria-label={isAr ? "إغلاق" : "Close"}
              className="ep-bar-icon-btn h-7 w-7 rounded-full inline-flex items-center justify-center text-white/55 hover:text-white cursor-pointer shrink-0 -me-1 -mt-1"
            >
              <AppCloseIcon size={13} />
            </button>
          </GlassHoverTip>
        </div>

        <p dir="auto" className="text-[13px] leading-[1.6] text-white/75 whitespace-pre-line rtl:text-right">
          {req.message}
        </p>

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="ghost" size="md" onClick={cancel}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === "danger" ? "danger" : "primary"}
            size="md"
            onClick={accept}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
