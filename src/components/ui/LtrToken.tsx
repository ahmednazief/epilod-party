import type { ReactNode } from "react";

interface LtrTokenProps {
  children: ReactNode;
  className?: string;
  tabular?: boolean;
  title?: string;
}

/**
 * Isolates LTR fragments (room codes, file names, signed timings, scores,
 * version strings, #tags) inside RTL Arabic prose so punctuation never flips.
 */
export function LtrToken({
  children,
  className = "",
  tabular = true,
  title,
}: LtrTokenProps) {
  return (
    <span
      dir="ltr"
      title={title}
      className={`inline-block ${tabular ? "tabular-nums num" : ""} ${className}`.trim()}
    >
      {children}
    </span>
  );
}
