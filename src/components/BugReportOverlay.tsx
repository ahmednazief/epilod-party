import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { isDesktop } from "../lib/bridge";
import {
  captureDomElementTargets,
  findElementTargetsAtPoint,
  padNormalizedRect,
  type CapturedElementTarget,
} from "../lib/domElementSnapshot";
import {
  getAppDiagnosticContext,
  getFrontendBreadcrumbs,
  OPEN_BUG_REPORT_EVENT,
  submitBetaReport,
  type BetaBreadcrumb,
  type BetaIssueCategory,
} from "../lib/errorCapture";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../lib/useModalFocusTrap";
import { useI18n } from "../i18n";
import { requestConfirm, useConfirmStore } from "../store/useConfirmStore";
import { useAppStore } from "../store/useAppStore";
import { AppCheckIcon, AppCloseIcon } from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { SegmentedTabs, type SegmentedTabItem } from "./ui/SegmentedTabs";

interface CaptureResult {
  dataUrl: string;
  width: number;
  height: number;
}

interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface NormalizedCrop {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}

const CATEGORIES: ReadonlyArray<SegmentedTabItem<BetaIssueCategory>> = [
  { value: "visual", label: "UI" },
  { value: "sync", label: "Playback" },
  { value: "voice", label: "Voice" },
  { value: "chat", label: "Chat" },
  { value: "other", label: "Other" },
];

const MAX_OUTPUT_BYTES = 350 * 1024;
const MAX_OUTPUT_DIM = 1600;

async function encodeCroppedImage(
  dataUrl: string,
  normCrop: NormalizedCrop | null,
): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Failed to decode screenshot"));
    el.src = dataUrl;
  });

  const srcX = normCrop ? Math.max(0, Math.round(normCrop.nx * img.naturalWidth)) : 0;
  const srcY = normCrop ? Math.max(0, Math.round(normCrop.ny * img.naturalHeight)) : 0;
  const srcW = normCrop
    ? Math.max(1, Math.min(img.naturalWidth - srcX, Math.round(normCrop.nw * img.naturalWidth)))
    : img.naturalWidth;
  const srcH = normCrop
    ? Math.max(1, Math.min(img.naturalHeight - srcY, Math.round(normCrop.nh * img.naturalHeight)))
    : img.naturalHeight;

  const scale = Math.min(1, MAX_OUTPUT_DIM / Math.max(srcW, srcH));
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");
  ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, outW, outH);

  const webp = canvas.toDataURL("image/webp", 0.82);
  if (webp.length * 0.75 <= MAX_OUTPUT_BYTES) return webp;

  const jpeg = canvas.toDataURL("image/jpeg", 0.74);
  if (jpeg.length * 0.75 <= MAX_OUTPUT_BYTES) return jpeg;

  return canvas.toDataURL("image/jpeg", 0.56);
}

const CATEGORIES_AR: Record<BetaIssueCategory, string> = {
  visual: "الواجهة",
  sync: "التشغيل",
  voice: "الصوت",
  chat: "الدردشة",
  server: "الخادم",
  functional: "الأداء",
  other: "أخرى",
};

export function BugReportOverlay() {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const [open, setOpen] = useState(false);
  const { mounted, exiting } = useAnimatedPresence(open, 200);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const cropImgRef = useRef<HTMLImageElement | null>(null);
  const submitTimerRef = useRef<number | null>(null);
  const dragRectRef = useRef<PixelRect | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  useModalFocusTrap(open && !exiting, dialogRef);

  const [capture, setCapture] = useState<CaptureResult | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<BetaBreadcrumb[]>([]);
  const [category, setCategory] = useState<BetaIssueCategory>("visual");
  const [note, setNote] = useState("");
  const [includeScreenshot, setIncludeScreenshot] = useState(true);
  const [cropMode, setCropMode] = useState(false);
  const [normCrop, setNormCrop] = useState<NormalizedCrop | null>(null);
  const [croppedPreviewUrl, setCroppedPreviewUrl] = useState<string | null>(null);
  const [selectedElementLabel, setSelectedElementLabel] = useState<string | null>(null);
  const [elementTargets, setElementTargets] = useState<CapturedElementTarget[]>([]);
  const [hoveredMatches, setHoveredMatches] = useState<CapturedElementTarget[]>([]);
  const [hoverMatchIdx, setHoverMatchIdx] = useState(0);
  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const lastInnermostRef = useRef<CapturedElementTarget | null>(null);
  const [dragRect, setDragRect] = useState<PixelRect | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    return () => {
      if (submitTimerRef.current !== null) {
        window.clearTimeout(submitTimerRef.current);
        submitTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    useAppStore.getState().incrementOverlayModal();
    return () => {
      useAppStore.getState().decrementOverlayModal();
    };
  }, [open]);

  useEffect(() => {
    if (!open || cropMode) return;
    const t = window.setTimeout(() => textareaRef.current?.focus(), 20);
    return () => window.clearTimeout(t);
  }, [open, cropMode]);

  const closeOverlay = useCallback(() => {
    if (submitTimerRef.current !== null) {
      window.clearTimeout(submitTimerRef.current);
      submitTimerRef.current = null;
    }
    setOpen(false);
    setCropMode(false);
    setNormCrop(null);
    setCroppedPreviewUrl(null);
    setSelectedElementLabel(null);
    setElementTargets([]);
    setHoveredMatches([]);
    setHoverMatchIdx(0);
    lastInnermostRef.current = null;
    setIncludeScreenshot(true);
    dragStartRef.current = null;
    dragRectRef.current = null;
    setDragRect(null);
    setStatus(null);
    setSubmitting(false);
  }, []);

  const triggerCapture = useCallback(async () => {
    const snapshotTargets = captureDomElementTargets();
    setElementTargets(snapshotTargets);
    setHoveredMatches([]);
    setHoverMatchIdx(0);
    lastInnermostRef.current = null;
    setSelectedElementLabel(null);
    setCaptureError(null);
    setStatus(null);
    setCropMode(false);
    setNormCrop(null);
    setCroppedPreviewUrl(null);
    setIncludeScreenshot(true);
    dragStartRef.current = null;
    dragRectRef.current = null;
    setDragRect(null);
    setNote("");

    try {
      const [shot, crumbs] = await Promise.all([
        isDesktop()
          ? invoke<CaptureResult>("capture_app_window_screenshot").catch((err) => {
              setCaptureError(err instanceof Error ? err.message : String(err));
              return null;
            })
          : Promise.resolve(null),
        isDesktop()
          ? invoke<BetaBreadcrumb[]>("get_recent_breadcrumbs").catch(() => [])
          : Promise.resolve([]),
      ]);
      const rustList = Array.isArray(crumbs) ? crumbs : [];
      const feList = getFrontendBreadcrumbs();
      const merged = [...rustList, ...feList]
        .sort((a, b) => (a.tsMs ?? a.ts_ms ?? 0) - (b.tsMs ?? b.ts_ms ?? 0))
        .slice(-40);
      setCapture(shot);
      setBreadcrumbs(merged);
    } finally {
      setOpen(true);
    }
  }, []);

  const handleRequestClose = useCallback(async () => {
    if (submitting) return;
    if (note.trim().length > 0 || normCrop) {
      const ok = await requestConfirm({
        title: isAr ? "تجاهل البلاغ؟" : "Discard bug report?",
        message: isAr
          ? "لديك تفاصيل أو لقطة شاشة مقصوصة لم تُرسل بعد. هل تريد الإغلاق وتجاهلها؟"
          : "You have unsent details or a cropped screenshot. Close and discard them?",
        confirmLabel: isAr ? "تجاهل" : "Discard",
        cancelLabel: isAr ? "العودة" : "Keep editing",
        tone: "danger",
      });
      if (!ok) return;
    }
    closeOverlay();
  }, [submitting, note, normCrop, isAr, closeOverlay]);

  useEffect(() => {
    const onOpen = () => {
      if (!open) void triggerCapture();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        !e.altKey &&
        !e.repeat &&
        (e.code === "KeyB" || e.key.toLowerCase() === "b")
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (!open) void triggerCapture();
        return;
      }
      if (!open) return;
      if (e.key === "Escape") {
        if (useConfirmStore.getState().pending) return;
        e.preventDefault();
        e.stopPropagation();
        if (cropMode) {
          dragStartRef.current = null;
          dragRectRef.current = null;
          setDragRect(null);
          setCropMode(false);
        } else if (!submitting) {
          void handleRequestClose();
        }
        return;
      }
      const target = e.target as HTMLElement | null;
      const isEditable = Boolean(
        target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable),
      );
      if (!isEditable && e.key !== "Tab" && e.key !== "Enter" && e.key !== " ") {
        e.stopPropagation();
      } else if (!isEditable && e.key === " ") {
        const isButton = Boolean(target && target.closest("button, [role='button']"));
        if (!isButton) {
          e.preventDefault();
        }
        e.stopPropagation();
      }
    };
    window.addEventListener(OPEN_BUG_REPORT_EVENT, onOpen);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener(OPEN_BUG_REPORT_EVENT, onOpen);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [handleRequestClose, cropMode, open, submitting, triggerCapture]);

  const handleCropPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const imgEl = cropImgRef.current;
    if (!imgEl) return;
    const bounds = imgEl.getBoundingClientRect();
    const x = Math.max(0, Math.min(bounds.width, e.clientX - bounds.left));
    const y = Math.max(0, Math.min(bounds.height, e.clientY - bounds.top));
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { x, y };
    const next: PixelRect = { x, y, w: 0, h: 0 };
    dragRectRef.current = next;
    setDragRect(next);
  };

  useEffect(() => {
    if (!open || !cropMode) return;
    const syncSize = () => {
      const el = cropImgRef.current;
      if (!el) return;
      const b = el.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) {
        setImgSize({ w: b.width, h: b.height });
      }
    };
    const raf = window.requestAnimationFrame(syncSize);
    window.addEventListener("resize", syncSize);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", syncSize);
    };
  }, [open, cropMode]);

  const handleCropPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const imgEl = cropImgRef.current;
    if (!imgEl) return;
    const bounds = imgEl.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    if (Math.abs(imgSize.w - bounds.width) > 0.5 || Math.abs(imgSize.h - bounds.height) > 0.5) {
      setImgSize({ w: bounds.width, h: bounds.height });
    }
    const curX = Math.max(0, Math.min(bounds.width, e.clientX - bounds.left));
    const curY = Math.max(0, Math.min(bounds.height, e.clientY - bounds.top));

    const start = dragStartRef.current;
    if (!start) {
      const matches = findElementTargetsAtPoint(
        elementTargets,
        curX / bounds.width,
        curY / bounds.height,
      );
      const nextInnermost = matches[0] ?? null;
      if (nextInnermost !== lastInnermostRef.current) {
        lastInnermostRef.current = nextInnermost;
        setHoverMatchIdx(0);
      }
      setHoveredMatches(matches);
      return;
    }

    const next: PixelRect = {
      x: Math.min(start.x, curX),
      y: Math.min(start.y, curY),
      w: Math.abs(curX - start.x),
      h: Math.abs(curY - start.y),
    };
    dragRectRef.current = next;
    setDragRect(next);
  };

  const handleCropPointerLeave = () => {
    if (!dragStartRef.current) {
      lastInnermostRef.current = null;
      setHoveredMatches([]);
      setHoverMatchIdx(0);
    }
  };

  const handleCropWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (dragStartRef.current || hoveredMatches.length <= 1) return;
    e.preventDefault();
    if (e.deltaY < 0) {
      setHoverMatchIdx((i) => Math.min(hoveredMatches.length - 1, i + 1));
    } else if (e.deltaY > 0) {
      setHoverMatchIdx((i) => Math.max(0, i - 1));
    }
  };

  const handleCropPointerUp = () => {
    const rect = dragRectRef.current;
    const imgEl = cropImgRef.current;
    dragStartRef.current = null;
    dragRectRef.current = null;
    setDragRect(null);

    if (!imgEl || !capture?.dataUrl) return;
    const bounds = imgEl.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;

    // Click (not drag): snap directly to hovered detected UI element
    if (!rect || rect.w < 16 || rect.h < 16) {
      const target = hoveredMatches[Math.min(hoverMatchIdx, Math.max(0, hoveredMatches.length - 1))];
      if (!target) return;
      const padded = padNormalizedRect(target, 8);
      setNormCrop(padded);
      setSelectedElementLabel(target.label);
      setIncludeScreenshot(true);
      setHoveredMatches([]);
      setHoverMatchIdx(0);
      lastInnermostRef.current = null;
      setCropMode(false);
      void encodeCroppedImage(capture.dataUrl, padded)
        .then((preview) => setCroppedPreviewUrl(preview))
        .catch(() => setCroppedPreviewUrl(null));
      return;
    }

    const nextNorm: NormalizedCrop = {
      nx: Math.max(0, Math.min(1, rect.x / bounds.width)),
      ny: Math.max(0, Math.min(1, rect.y / bounds.height)),
      nw: Math.max(0, Math.min(1, rect.w / bounds.width)),
      nh: Math.max(0, Math.min(1, rect.h / bounds.height)),
    };
    setNormCrop(nextNorm);
    setSelectedElementLabel(null);
    setIncludeScreenshot(true);
    setHoveredMatches([]);
    setHoverMatchIdx(0);
    lastInnermostRef.current = null;
    setCropMode(false);
    void encodeCroppedImage(capture.dataUrl, nextNorm)
      .then((preview) => setCroppedPreviewUrl(preview))
      .catch(() => setCroppedPreviewUrl(null));
  };

  const handleResetCrop = () => {
    setNormCrop(null);
    setCroppedPreviewUrl(null);
    setSelectedElementLabel(null);
  };

  const handleSubmit = async () => {
    if (submitting || status?.ok) return;
    setSubmitting(true);
    setStatus(null);
    try {
      let screenshotBase64: string | undefined;
      if (includeScreenshot && capture?.dataUrl) {
        screenshotBase64 = await encodeCroppedImage(capture.dataUrl, normCrop);
      }
      const trimmedNote = note.trim();
      const catLabel = CATEGORIES.find((c) => c.value === category)?.label || category;
      const title = trimmedNote
        ? Array.from(trimmedNote).slice(0, 96).join("")
        : `${catLabel} issue report`;

      const res = await submitBetaReport({
        kind: "user_bug",
        category,
        severity: "info",
        title,
        description: trimmedNote,
        screenshotBase64,
        breadcrumbs,
        context: {
          ...getAppDiagnosticContext(),
          cropped: Boolean(includeScreenshot && normCrop),
          ...(includeScreenshot && selectedElementLabel
            ? { targetElement: selectedElementLabel }
            : {}),
        },
      });
      if (!res.ok) {
        setStatus({
          ok: false,
          text: res.error || (isAr ? "تعذّر إرسال البلاغ" : "Failed to send report"),
        });
        return;
      }
      setStatus({ ok: true, text: isAr ? "تم الإرسال! شكراً لملاحظتك." : "Sent! Thanks for reporting." });
      if (submitTimerRef.current !== null) window.clearTimeout(submitTimerRef.current);
      submitTimerRef.current = window.setTimeout(() => {
        submitTimerRef.current = null;
        closeOverlay();
      }, 900);
    } catch (err) {
      setStatus({
        ok: false,
        text:
          err instanceof Error && !isAr
            ? err.message
            : isAr
              ? "تعذّر تجهيز لقطة الشاشة"
              : "Failed to prepare screenshot",
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (!mounted || typeof document === "undefined") return null;

  const hasScreenshot = Boolean(capture?.dataUrl);
  const previewSrc = croppedPreviewUrl || capture?.dataUrl || "";
  const isDraggingCrop = Boolean(dragRect && dragRect.w >= 4 && dragRect.h >= 4);
  const activeHoverTarget =
    cropMode && !isDraggingCrop && hoveredMatches.length > 0
      ? hoveredMatches[Math.min(hoverMatchIdx, hoveredMatches.length - 1)]
      : null;

  return createPortal(
    <div
      data-bug-report-overlay="true"
      className={`fixed inset-0 z-[138] flex items-center justify-center p-4 ${
        exiting ? "pointer-events-none" : ""
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={isAr ? "الإبلاغ عن مشكلة" : "Report an issue"}
    >
      <div
        aria-hidden="true"
        onPointerDown={() => {
          if (cropMode) {
            setCropMode(false);
          } else if (!submitting) {
            void handleRequestClose();
          }
        }}
        className={`ep-modal-backdrop fixed inset-0 ${
          exiting ? "anim-backdrop-out" : "anim-backdrop-in"
        }`}
      />

      {cropMode && hasScreenshot ? (
        <div
          ref={dialogRef}
          className={`relative z-10 w-full h-full flex flex-col items-center justify-center gap-3 select-none ${
            exiting ? "anim-modal-out" : "anim-modal-in"
          }`}
        >
          <div dir={dir} className="ep-glass-capsule rounded-full px-3.5 py-1.5 flex items-center gap-2.5 text-[12px] shrink-0 max-w-[calc(100vw-48px)]">
            {activeHoverTarget ? (
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-medium text-white truncate max-w-[200px]">
                  {activeHoverTarget.label}
                </span>
                <span className="text-white/45 whitespace-nowrap">
                  {isAr ? "اضغط للقص" : "Click to crop"}
                </span>
                {hoveredMatches.length > 1 && (
                  <span className="text-white/35 whitespace-nowrap">
                    {isAr ? "· مرّر للتوسيع" : "· Scroll to expand"}
                  </span>
                )}
              </div>
            ) : (
              <span className="text-white/75 whitespace-nowrap">
                {isAr ? "اضغط على عنصر أو اسحب للقص" : "Click an element or drag to crop"}
              </span>
            )}
            <span className="h-3 w-px bg-white/15 shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={() => {
                dragStartRef.current = null;
                dragRectRef.current = null;
                setDragRect(null);
                setHoveredMatches([]);
                setHoverMatchIdx(0);
                lastInnermostRef.current = null;
                setCropMode(false);
              }}
              className="text-white/60 hover:text-white font-medium cursor-pointer transition-colors shrink-0"
            >
              {isAr ? "إلغاء" : "Cancel"}
            </button>
          </div>

          <div
            className="relative max-w-[calc(100vw-48px)] max-h-[calc(100vh-110px)] rounded-2xl overflow-hidden shadow-[0_24px_64px_rgba(0,0,0,0.72)] cursor-crosshair touch-none"
            onPointerDown={handleCropPointerDown}
            onPointerMove={handleCropPointerMove}
            onPointerLeave={handleCropPointerLeave}
            onWheel={handleCropWheel}
            onPointerUp={handleCropPointerUp}
            onPointerCancel={handleCropPointerUp}
          >
            <img
              ref={cropImgRef}
              src={capture!.dataUrl}
              alt={isAr ? "اختر المنطقة المطلوبة" : "Select area to capture"}
              draggable={false}
              onLoad={(e) => {
                const b = e.currentTarget.getBoundingClientRect();
                if (b.width > 0 && b.height > 0) setImgSize({ w: b.width, h: b.height });
              }}
              className="block max-w-[calc(100vw-48px)] max-h-[calc(100vh-110px)] object-contain pointer-events-none"
            />
            {activeHoverTarget && imgSize.w > 0 && imgSize.h > 0 && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 left-0 bg-white/[0.045] will-change-[transform,width,height]"
                style={{
                  transform: `translate3d(${activeHoverTarget.nx * imgSize.w}px, ${activeHoverTarget.ny * imgSize.h}px, 0)`,
                  width: `${activeHoverTarget.nw * imgSize.w}px`,
                  height: `${activeHoverTarget.nh * imgSize.h}px`,
                  borderRadius: `${Math.max(4, Math.min(18, activeHoverTarget.radiusPx))}px`,
                  border: "1.5px solid rgba(255, 255, 255, 0.88)",
                  boxShadow: "0 0 0 1px rgba(0, 0, 0, 0.48), 0 8px 28px rgba(0, 0, 0, 0.34)",
                  transition:
                    "transform 150ms cubic-bezier(0.22, 1, 0.36, 1), width 150ms cubic-bezier(0.22, 1, 0.36, 1), height 150ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 150ms cubic-bezier(0.22, 1, 0.36, 1)",
                }}
              />
            )}
            {isDraggingCrop && dragRect && (
              <div
                className="pointer-events-none absolute top-0 left-0 rounded-[4px]"
                style={{
                  transform: `translate3d(${dragRect.x}px, ${dragRect.y}px, 0)`,
                  width: `${dragRect.w}px`,
                  height: `${dragRect.h}px`,
                  border: "1px solid rgba(255, 255, 255, 0.9)",
                  boxShadow: "0 0 0 9999px rgba(6, 5, 11, 0.58)",
                }}
              />
            )}
          </div>
        </div>
      ) : (
        <div
          ref={dialogRef}
          onPointerDown={(e) => e.stopPropagation()}
          dir={dir}
          className={`ep-glass-sheet relative z-10 w-full max-w-[448px] rounded-[24px] p-6 shadow-2xl space-y-4 ${
            exiting ? "anim-modal-out" : "anim-modal-in"
          }`}
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[15.5px] font-semibold tracking-tight text-white">
              {isAr ? "الإبلاغ عن مشكلة" : "Report an Issue"}
            </h2>
            <GlassHoverTip label={isAr ? "إغلاق" : "Close"}>
              <button
                type="button"
                onClick={() => void handleRequestClose()}
                disabled={submitting}
                aria-label={isAr ? "إغلاق" : "Close"}
                className="h-7 w-7 rounded-full inline-flex items-center justify-center text-white/45 hover:text-white hover:bg-white/[0.07] transition-colors cursor-pointer shrink-0 disabled:opacity-40"
              >
                <AppCloseIcon size={13} />
              </button>
            </GlassHoverTip>
          </div>

          {/* Category (Underline — zero tray/pill strokes) */}
          <SegmentedTabs<BetaIssueCategory>
            ariaLabel={isAr ? "تصنيف المشكلة" : "Issue category"}
            variant="underline"
            fullWidth
            value={category}
            onChange={setCategory}
            items={CATEGORIES.map((c) => ({
              value: c.value,
              label: isAr ? CATEGORIES_AR[c.value] : c.label,
            }))}
          />

          {/* Description (Soft recessed tonal surface) */}
          <textarea
            ref={textareaRef}
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={isAr ? "ما المشكلة التي واجهتك؟" : "What went wrong?"}
            maxLength={600}
            dir={dir}
            className="w-full min-h-[88px] rounded-2xl bg-white/[0.04] focus:bg-white/[0.06] px-3.5 py-3 text-[13px] text-start leading-relaxed text-white placeholder:text-white/35 resize-none transition-colors focus:outline-none"
          />

          {/* Optional Screenshot Card (Tonal, zero floating pills on image) */}
          {hasScreenshot ? (
            includeScreenshot ? (
              <div className="rounded-2xl bg-white/[0.035] p-2.5">
                <button
                  type="button"
                  onClick={() => setCropMode(true)}
                  aria-label={isAr ? "اضغط لقص لقطة الشاشة" : "Click to crop screenshot"}
                  className="group relative block w-full aspect-[16/9] max-h-[170px] rounded-xl overflow-hidden bg-[#09080f] cursor-pointer"
                >
                  <img
                    src={previewSrc}
                    alt={isAr ? "لقطة الشاشة المرفقة" : "Attached screenshot"}
                    draggable={false}
                    className={`w-full h-full select-none transition-opacity duration-150 group-hover:opacity-80 ${
                      normCrop ? "object-contain" : "object-cover object-top"
                    }`}
                  />
                  <span className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-150 bg-black/30">
                    <span className="rounded-full bg-black/80 px-3 py-1 text-[11.5px] font-medium text-white">
                      {normCrop
                        ? (isAr ? "اضغط لإعادة القص" : "Click to re-crop")
                        : (isAr ? "اضغط لقص الصورة" : "Click to crop")}
                    </span>
                  </span>
                </button>
                <div className="pt-2 px-1 flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="text-white/40 truncate">
                    {selectedElementLabel
                      ? (isAr ? `جزء محدد · ${selectedElementLabel}` : `Cropped · ${selectedElementLabel}`)
                      : normCrop
                        ? (isAr ? "جزء محدد" : "Cropped area")
                        : (isAr ? "النافذة كاملة" : "Full window")}
                  </span>
                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={() => setCropMode(true)}
                      className="text-white/70 hover:text-white font-medium cursor-pointer transition-colors whitespace-nowrap"
                    >
                      {normCrop ? (isAr ? "إعادة القص" : "Re-crop") : (isAr ? "قص" : "Crop")}
                    </button>
                    {normCrop && (
                      <button
                        type="button"
                        onClick={handleResetCrop}
                        className="text-white/50 hover:text-white font-medium cursor-pointer transition-colors whitespace-nowrap"
                      >
                        {isAr ? "إعادة ضبط" : "Reset"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setIncludeScreenshot(false)}
                      className="text-white/45 hover:text-rose-300 font-medium cursor-pointer transition-colors whitespace-nowrap"
                    >
                      {isAr ? "إزالة" : "Remove"}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl px-3.5 py-2.5 bg-white/[0.03] flex items-center justify-between text-[12px]">
                <span className="text-white/40">{isAr ? "تمت إزالة لقطة الشاشة" : "Screenshot removed"}</span>
                <button
                  type="button"
                  onClick={() => setIncludeScreenshot(true)}
                  className="text-accent-soft hover:text-white font-medium cursor-pointer transition-colors"
                >
                  {isAr ? "إرفاق" : "Attach"}
                </button>
              </div>
            )
          ) : captureError ? (
            <p className="text-[11.5px] text-white/40">
              {isAr ? "لقطة الشاشة غير متاحة — ستُرفق السجلات." : "Screenshot unavailable — logs will still be attached."}
            </p>
          ) : null}

          {status && !status.ok && (
            <p className="text-[11.5px] text-rose-300">{status.text}</p>
          )}

          {/* Footer */}
          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[11px] text-white/35 num">
              {isAr ? "السجلات مرفقة" : "Logs attached"}
              {note.length > 0 ? ` · ${note.length}/600` : ""}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleRequestClose()}
                disabled={submitting}
                className="h-8.5 px-3.5 rounded-full text-[12px] font-medium text-white/55 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer disabled:opacity-45"
              >
                {isAr ? "إلغاء" : "Cancel"}
              </button>
              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={submitting || Boolean(status?.ok)}
                className="ep-glass-primary-pill ep-press h-8.5 px-4.5 rounded-full inline-flex items-center gap-1.5 text-[12px] font-semibold text-white cursor-pointer disabled:opacity-65"
              >
                {status?.ok ? <AppCheckIcon size={13} /> : null}
                <span>
                  {submitting
                    ? (isAr ? "جارٍ الإرسال…" : "Sending…")
                    : status?.ok
                      ? (isAr ? "تم الإرسال" : "Sent")
                      : (isAr ? "إرسال البلاغ" : "Send Report")}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
