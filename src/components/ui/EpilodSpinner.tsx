import { memo } from "react";
import { AppSpinnerGlyph } from "./AppIcons";

interface EpilodSpinnerProps {
  size?: number;
  className?: string;
}

/**
 * Epilod-branded luminous amethyst arc spinner matching the Liquid Glass material system.
 */
export const EpilodSpinner = memo(function EpilodSpinner({
  size = 13,
  className = "",
}: EpilodSpinnerProps) {
  return <AppSpinnerGlyph size={size} className={className} />;
});
