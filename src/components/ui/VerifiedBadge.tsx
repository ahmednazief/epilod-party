import { useId } from "react";
import { getOrCreateWatcherIdentity } from "../../lib/presence";
import { getUserVerificationTier } from "../../lib/verifiedUsers";
import { useAppStore } from "../../store/useAppStore";
import { AppVerifiedSealIcon } from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";

export type VerifiedBadgeSize = "xs" | "sm" | "md";

const SIZE_PX: Record<VerifiedBadgeSize, number> = {
  xs: 13,
  sm: 15,
  md: 17,
};

interface VerifiedBadgeProps {
  username?: string | null;
  watcherId?: string | null;
  size?: VerifiedBadgeSize;
  disableTooltip?: boolean;
  className?: string;
}

/**
 * Epilod-harmonized verification seal.
 * Official accounts render a violet scalloped rosette; OG Beta Testers render
 * a warm champagne-gold rounded-hexagon crest with a tailored tooltip.
 */
export function VerifiedBadge({
  username,
  watcherId,
  size = "sm",
  disableTooltip = false,
  className = "",
}: VerifiedBadgeProps) {
  const gradId = useId();
  const peerWatcherIds = useAppStore((s) => s.peerWatcherIds);
  const localUsername = useAppStore((s) => s.username);
  const localWatcherId = getOrCreateWatcherIdentity().watcherId;

  const tier = getUserVerificationTier({
    watcherId,
    username,
    peerWatcherIds,
    localUsername,
    localWatcherId,
  });

  if (!tier) return null;

  const px = SIZE_PX[size];
  const label = tier === "og_beta" ? "Verified OG Beta Tester" : "Verified";
  const glowClass =
    tier === "og_beta"
      ? "drop-shadow-[0_0_6px_rgba(245,158,11,0.42)]"
      : "drop-shadow-[0_0_6px_rgba(139,92,246,0.45)]";

  const badgeEl = (
    <span
      className={`group/verified relative inline-flex shrink-0 items-center justify-center align-middle select-none ${className}`}
      aria-label={label}
      tabIndex={-1}
    >
      <AppVerifiedSealIcon
        size={px}
        gradId={gradId}
        variant={tier}
        className={`${glowClass} transition-transform duration-150 group-hover/verified:scale-110`}
      />
    </span>
  );

  if (disableTooltip) {
    return badgeEl;
  }

  return (
    <GlassHoverTip label={label} placement="top" delayMs={80}>
      {badgeEl}
    </GlassHoverTip>
  );
}
