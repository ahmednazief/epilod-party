import { useEffect, useState, type ReactNode } from "react";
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
  const { mounted } = useAnimatedPresence(open, durationMs);
  const [revealed, setRevealed] = useState(open);

  useEffect(() => {
    if (!open) {
      setRevealed(false);
      return;
    }
    if (prefersReducedMotion()) {
      setRevealed(true);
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

  if (!mounted) return null;

  return (
    <div
      className={`ep-collapse ${variant === "liquid" ? "ep-collapse-liquid" : ""} ${className}`}
      data-open={revealed ? "true" : "false"}
      aria-hidden={!open}
      inert={!open}
      style={variant === "default" ? { transitionDuration: `${durationMs}ms` } : undefined}
    >
      <div className="ep-collapse-inner">
        {innerClassName ? <div className={innerClassName}>{children}</div> : children}
      </div>
    </div>
  );
}
