import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { usePresencePayload } from "../../lib/useAnimatedPresence";
import { useI18n } from "../../i18n";

interface GlassHoverTipProps {
  label: string;
  detail?: string;
  badge?: ReactNode;
  tintRgb?: string;
  accent?: "default" | "speaking" | "host" | "admin" | "ok" | "warn" | "bad";
  showDot?: boolean;
  labelClassName?: string;
  placement?: "top" | "bottom";
  allowFlip?: boolean;
  delayMs?: number;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

export interface TipCoords {
  anchorX: number;
  top?: number;
  bottom?: number;
  resolvedPlacement: "top" | "bottom";
}

export function computeGlassHoverTipCoords(
  rect: { left: number; width: number; top: number; bottom: number },
  vh: number,
  placement: "top" | "bottom" = "top",
  allowFlip = true,
  minSpace = 44,
): TipCoords {
  const resolvedPlacement = !allowFlip
    ? placement
    : placement === "top"
      ? rect.top < minSpace && vh - rect.bottom > rect.top
        ? "bottom"
        : "top"
      : vh - rect.bottom < minSpace && rect.top > vh - rect.bottom
        ? "top"
        : "bottom";

  return {
    anchorX: rect.left + rect.width / 2,
    resolvedPlacement,
    ...(resolvedPlacement === "top"
      ? { bottom: Math.min(vh - 32, Math.max(12, vh - rect.top + 9)) }
      : { top: Math.min(vh - 12, rect.bottom + 9) }),
  };
}

export function computeGlassHoverTipNudgeX(
  anchorX: number,
  tipWidth: number,
  vw: number,
  margin = 12,
  resolvedPlacement: "top" | "bottom" = "top",
): number {
  const halfW = tipWidth / 2;
  const desiredCenter =
    resolvedPlacement === "bottom" ? anchorX + halfW + 6 : anchorX;
  const minCenter = margin + halfW;
  const maxCenter = Math.max(minCenter, vw - margin - halfW);
  const clampedCenter = Math.min(maxCenter, Math.max(minCenter, desiredCenter));
  return Math.round(clampedCenter - anchorX);
}

const ACCENT_DOT_CLASS: Record<NonNullable<GlassHoverTipProps["accent"]>, string> = {
  default: "",
  speaking: "bg-[#4ADE80]",
  host: "bg-[#FDE68A] shadow-[0_0_8px_rgba(253,230,138,0.65)]",
  admin: "bg-[#C4B5FD] shadow-[0_0_8px_rgba(196,181,253,0.65)]",
  ok: "bg-ok shadow-[0_0_8px_rgba(74,222,128,0.65)]",
  warn: "bg-warn shadow-[0_0_8px_rgba(251,191,36,0.65)]",
  bad: "bg-bad shadow-[0_0_8px_rgba(248,113,113,0.65)]",
};

/**
 * Floating iOS liquid-glass pill explanation shown on hover, matching the emoji reaction hint style.
 */
export function GlassHoverTip({
  label,
  detail,
  badge,
  tintRgb,
  accent = "default",
  showDot = true,
  labelClassName = "text-white/95",
  placement = "top",
  allowFlip = true,
  delayMs = 115,
  disabled = false,
  className = "inline-flex items-center",
  children,
}: GlassHoverTipProps) {
  const { dir } = useI18n();
  const isMultiline = Boolean((detail && detail.length > 24) || label.length > 36);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<TipCoords | null>(null);
  const [nudgeX, setNudgeX] = useState(0);
  const [overVideoStage, setOverVideoStage] = useState(false);

  const clearTimer = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);

  const showSoon = useCallback(() => {
    if (disabled) return;
    clearTimer();
    openTimerRef.current = window.setTimeout(() => {
      setOpen(true);
    }, delayMs);
  }, [clearTimer, delayMs, disabled]);

  const hideNow = useCallback(() => {
    clearTimer();
    setOpen(false);
  }, [clearTimer]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
    return () => clearTimer();
  }, [clearTimer, disabled, open]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }

    const update = () => {
      const el = anchorRef.current;
      if (!el) return;
      const inOpaqueHost = Boolean(
        el.closest('[data-docked-sidebar="true"], [role="dialog"], .ep-ratings-sidebar'),
      );
      setOverVideoStage(!inOpaqueHost);
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight || 720;
      setCoords(
        computeGlassHoverTipCoords(r, vh, placement, allowFlip, isMultiline ? 88 : 44),
      );
    };

    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open, placement, allowFlip, isMultiline]);

  const payload = usePresencePayload(open && !disabled && coords ? coords : null, 140);

  useEffect(() => {
    if (!payload.mounted) {
      setNudgeX(0);
    }
  }, [payload.mounted]);

  useLayoutEffect(() => {
    if (!payload.mounted || !tipRef.current || !payload.value) return;
    const vw = window.innerWidth || 1280;
    setNudgeX(
      computeGlassHoverTipNudgeX(
        payload.value.anchorX,
        tipRef.current.offsetWidth,
        vw,
        12,
        payload.value.resolvedPlacement,
      ),
    );
  }, [payload.mounted, payload.value, label, detail, badge]);

  useEffect(() => {
    if (typeof window === "undefined" || !overVideoStage) return;
    const dispatchLayout = () => window.dispatchEvent(new CustomEvent("ep:glass-layout"));
    dispatchLayout();
    const settled = window.setTimeout(dispatchLayout, 210);
    return () => window.clearTimeout(settled);
  }, [payload.mounted, payload.exiting, overVideoStage, nudgeX]);

  const dotClass = ACCENT_DOT_CLASS[accent];

  const handleFocusCapture = useCallback(
    (e: React.FocusEvent<HTMLSpanElement>) => {
      if (disabled) return;
      const target = e.target;
      if (target instanceof HTMLElement) {
        try {
          if (!target.matches(":focus-visible")) {
            return;
          }
        } catch {
          // Fallback if :focus-visible is unsupported
        }
      }
      showSoon();
    },
    [disabled, showSoon],
  );

  return (
    <span
      ref={anchorRef}
      onMouseEnter={showSoon}
      onMouseLeave={hideNow}
      onFocusCapture={handleFocusCapture}
      onBlurCapture={hideNow}
      className={className}
    >
      {children}
      {payload.mounted &&
        payload.value &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="tooltip"
            aria-hidden={payload.exiting ? "true" : undefined}
            style={{
              left: `${payload.value.anchorX + nudgeX}px`,
              ...(payload.value.top !== undefined ? { top: `${payload.value.top}px` } : {}),
              ...(payload.value.bottom !== undefined
                ? { bottom: `${payload.value.bottom}px` }
                : {}),
            }}
            className="pointer-events-none fixed z-[150] -translate-x-1/2"
          >
            <div
              ref={tipRef}
              dir={dir}
              data-tinted={tintRgb ? "true" : "false"}
              data-glass-region={overVideoStage ? "true" : undefined}
              style={
                {
                  ...(tintRgb ? { "--ep-tip-accent": tintRgb } : {}),
                  "--ep-tip-slide-x": nudgeX > 12 ? "-4px" : nudgeX < -12 ? "4px" : "0px",
                  transformOrigin: `calc(50% - ${nudgeX}px) ${
                    payload.value.resolvedPlacement === "top" ? "100%" : "0%"
                  }`,
                } as CSSProperties
              }
              className={`ep-glass-hover-tip overflow-hidden ${
                isMultiline
                  ? "max-w-[min(272px,calc(100vw-24px))] rounded-[14px] px-3 py-2 flex flex-col gap-0.5 text-start"
                  : "max-w-[min(280px,calc(100vw-24px))] h-7 px-2.5 rounded-full flex items-center gap-1.5 whitespace-nowrap"
              } ${
                payload.exiting
                  ? payload.value.resolvedPlacement === "top"
                    ? "ep-hover-tip-out-top"
                    : "ep-hover-tip-out-bottom"
                  : payload.value.resolvedPlacement === "top"
                    ? "ep-hover-tip-in-top"
                    : "ep-hover-tip-in-bottom"
              }`}
            >
              {Boolean((detail && detail.length > 24) || label.length > 36) ? (
                <>
                  <div className="flex items-center gap-1.5 min-w-0">
                    {showDot && dotClass && (
                      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${dotClass}`} />
                    )}
                    <span className={`text-[11.5px] font-medium tracking-tight leading-snug text-white ${labelClassName}`}>
                      {label}
                    </span>
                    {badge && <span className="inline-flex items-center gap-1 shrink-0 empty:hidden">{badge}</span>}
                  </div>
                  {detail && (
                    <span className="text-[10.5px] font-normal text-white/65 leading-snug whitespace-normal break-words">
                      {detail}
                    </span>
                  )}
                </>
              ) : (
                <>
                  {showDot && dotClass && (
                    <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${dotClass}`} />
                  )}
                  <span className={`text-[11.5px] font-medium tracking-tight leading-none truncate min-w-0 ${labelClassName}`}>
                    {label}
                  </span>
                  {badge && <span className="inline-flex items-center gap-1 shrink-0 empty:hidden">{badge}</span>}
                  {detail && (
                    <>
                      <span className="text-[10px] text-white/30 shrink-0">·</span>
                      <span className="text-[10px] font-medium text-white/60 truncate min-w-0">{detail}</span>
                    </>
                  )}
                </>
              )}
            </div>
          </div>,
          document.body,
        )}
    </span>
  );
}
