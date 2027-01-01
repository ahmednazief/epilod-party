import { useEffect, useState, type ReactNode, type TransitionEvent } from "react";
import {
  prefersReducedMotion,
  useAnimatedPresence,
} from "../../lib/useAnimatedPresence";

interface AnimatedCollapseProps {
  open: boolean;
  children: ReactNode;
  className?: string;
  innerClassName?: string;
  durationMs?: number;
  variant?: "default" | "liquid";
}

/**
 * Fluid accordion/drawer wrapper animating grid track height (0fr <-> 1fr), opacity, and Y offset
 * on both expand and collapse before unmounting hidden controls.
 */
export function AnimatedCollapse({
  open,
  children,
  className = "",
  innerClassName = "",
  durationMs = 250,
  variant = "default",
}: AnimatedCollapseProps) {
  const effectiveDurationMs = variant === "liquid" ? Math.max(durationMs, 240) : durationMs;
  const { mounted } = useAnimatedPresence(open, effectiveDurationMs);
  const [revealed, setRevealed] = useState(open);
  const [settled, setSettled] = useState(open);

  useEffect(() => {
    if (!open) {
      setRevealed(false);
      setSettled(false);
      return;
    }
    if (prefersReducedMotion()) {
      setRevealed(true);
      setSettled(true);
      return;
    }
    let frame1 = 0;
    let frame2 = 0;
    frame1 = window.requestAnimationFrame(() => {
      frame2 = window.requestAnimationFrame(() => setRevealed(true));
    });
    return () => {
      window.cancelAnimationFrame(frame1);
      window.cancelAnimationFrame(frame2);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !revealed || settled || prefersReducedMotion()) {
      if (!open) setSettled(false);
      return;
    }
    // Fallback in case transitionend doesn't fire (e.g., hidden tab or identical layout)
    const id = window.setTimeout(() => setSettled(true), effectiveDurationMs + 80);
    return () => window.clearTimeout(id);
  }, [open, revealed, settled, effectiveDurationMs]);

  const handleTransitionEnd = (e: TransitionEvent<HTMLDivElement>) => {
    if (
      e.target === e.currentTarget &&
      e.propertyName === "grid-template-rows" &&
      open &&
      revealed
    ) {
      setSettled(true);
    }
  };

  if (!mounted) return null;

  return (
    <div
      className={`ep-collapse ${variant === "liquid" ? "ep-collapse-liquid" : ""} ${className}`}
      data-open={revealed ? "true" : "false"}
      data-settled={settled ? "true" : "false"}
      aria-hidden={!open}
      inert={!open}
      onTransitionEnd={handleTransitionEnd}
      style={variant === "default" ? { transitionDuration: `${effectiveDurationMs}ms` } : undefined}
    >
      <div className="ep-collapse-inner">
        {innerClassName ? <div className={innerClassName}>{children}</div> : children}
      </div>
    </div>
  );
}
