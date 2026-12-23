import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useAppStore } from "../../store/useAppStore";

export interface SegmentedTabItem<T extends string> {
  value: T;
  label: string;
  badge?: number | string;
  muted?: boolean;
  disabled?: boolean;
  title?: string;
}

interface SegmentedTabsProps<T extends string> {
  items: readonly SegmentedTabItem<T>[];
  value: T | null;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: "xs" | "sm" | "md";
  variant?: "tray" | "subtle" | "underline";
  fullWidth?: boolean;
  trailing?: ReactNode;
  className?: string;
}

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  size = "md",
  variant = "tray",
  fullWidth = false,
  trailing,
  className = "",
}: SegmentedTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const prevValueRef = useRef<T | null>(value);
  const locale = useAppStore((s) => s.locale);
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });
  const [hasMeasured, setHasMeasured] = useState(false);
  const [morphing, setMorphing] = useState(false);
  const [pressed, setPressed] = useState(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const measure = () => {
      if (value === null) {
        setIndicator({ left: 0, width: 0 });
        return;
      }
      const activeBtn = buttonRefs.current[value];
      if (!activeBtn) {
        setIndicator({ left: 0, width: 0 });
        return;
      }
      const nextLeft = activeBtn.offsetLeft;
      const nextWidth = activeBtn.offsetWidth;
      if (nextWidth <= 0) return;
      setIndicator((prev) =>
        prev.left === nextLeft && prev.width === nextWidth
          ? prev
          : { left: nextLeft, width: nextWidth },
      );
      setHasMeasured(true);
    };

    measure();
    const rafId = window.requestAnimationFrame(measure);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(container);
    for (const btn of Object.values(buttonRefs.current)) {
      if (btn) ro?.observe(btn);
    }
    let cancelled = false;
    if (typeof document !== "undefined" && "fonts" in document) {
      void (document as Document & { fonts?: FontFaceSet }).fonts?.ready.then(() => {
        if (!cancelled) measure();
      });
    }
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [value, items, locale]);

  useEffect(() => {
    if (prevValueRef.current !== null && value !== null && prevValueRef.current !== value) {
      setMorphing(true);
      const timer = window.setTimeout(() => setMorphing(false), 200);
      prevValueRef.current = value;
      return () => window.clearTimeout(timer);
    }
    prevValueRef.current = value;
  }, [value]);

  const isSubtle = variant === "subtle";
  const isUnderline = variant === "underline";
  const padClass = isUnderline ? "px-0.5" : isSubtle ? "p-[2px]" : size === "xs" ? "p-[3px]" : "p-1";
  const insetClass = isSubtle ? "top-[2px] bottom-[2px]" : size === "xs" ? "top-[3px] bottom-[3px]" : "top-1 bottom-1";
  const btnSizeClass =
    isUnderline
      ? "pb-1.5 text-[11.5px]"
      : size === "xs"
        ? isSubtle
          ? "h-[24px] px-2.5 text-[11px]"
          : "h-[26px] px-2.5 text-[11px]"
        : size === "sm"
          ? "h-8 px-2.5 text-[11px]"
          : "h-8.5 px-3.5 py-1.5 text-xs";

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`${
        isUnderline
          ? "flex w-full items-center gap-4 border-b border-white/[0.08]"
          : `${
              isSubtle
                ? "bg-white/[0.035] border border-white/[0.06] gap-0.5"
                : "ep-glass-tray gap-1"
            } ${fullWidth ? "flex w-full" : "inline-flex"} items-center rounded-full`
      } relative ${padClass} ${className}`}
    >
      {indicator.width > 0 && (
        <span
          aria-hidden="true"
          className={
            isUnderline
              ? `pointer-events-none absolute -bottom-px left-0 h-[2px] rounded-full bg-white/90 ${
                  hasMeasured ? "transition-[transform,width] duration-[320ms] ease-[cubic-bezier(0.22,1.18,0.36,1)]" : ""
                } will-change-[transform,width]`
              : `pointer-events-none absolute ${insetClass} left-0 ${
                  hasMeasured ? "transition-[transform,width] duration-[380ms] ease-[cubic-bezier(0.22,1.18,0.36,1)]" : ""
                } will-change-[transform,width]`
          }
          style={{
            width: `${indicator.width}px`,
            transform: `translateX(${indicator.left}px)`,
          }}
        >
          {!isUnderline && (
            <span
              data-morphing={morphing ? "true" : undefined}
              data-pressed={pressed ? "true" : undefined}
              className={
                isSubtle
                  ? "block h-full w-full rounded-full bg-white/[0.11] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]"
                  : "ep-droplet-indicator ep-droplet-core block h-full w-full rounded-full"
              }
            />
          )}
        </span>
      )}
      {items.map((item) => {
        const active = value !== null && item.value === value;
        return (
          <button
            key={item.value}
            ref={(el) => {
              buttonRefs.current[item.value] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={item.disabled}
            title={item.title}
            onPointerDown={() => {
              if (!item.disabled && active) setPressed(true);
            }}
            onPointerUp={() => setPressed(false)}
            onPointerCancel={() => setPressed(false)}
            onPointerLeave={() => setPressed(false)}
            onClick={() => {
              if (!item.disabled) onChange(item.value);
            }}
            className={`ep-press relative z-10 inline-flex items-center justify-center gap-1 ${isUnderline ? "" : "flex-1 rounded-full"} ${btnSizeClass} font-medium whitespace-nowrap cursor-pointer disabled:opacity-35 disabled:pointer-events-none ${
              active
                ? "text-white font-semibold"
                : item.muted
                  ? "text-secondary/60 opacity-50 hover:opacity-80 hover:text-white transition-opacity"
                  : isUnderline
                    ? "text-white/45 hover:text-white/80 transition-colors"
                    : "ep-tray-option text-secondary hover:text-white"
            }`}
          >
            <span>{item.label}</span>
            {item.badge !== undefined && (
              <span className="num text-[10px] font-semibold opacity-70">{item.badge}</span>
            )}
          </button>
        );
      })}
      {isUnderline && trailing && (
        <div className="ml-auto pl-2 pb-1.5 min-w-0 flex items-center justify-end">
          {trailing}
        </div>
      )}
    </div>
  );
}
