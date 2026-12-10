import { useId } from "react";
import { getOrCreateWatcherIdentity } from "../../lib/presence";
import { isVerifiedUser } from "../../lib/verifiedUsers";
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
 * Epilod-harmonized Anvum-style scalloped rosette verification seal.
 * Renders only when the target resolves to a verified watcherId, with a
 * non-intrusive glass "Verified" tooltip on hover.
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

  const verified = isVerifiedUser({
    watcherId,
    username,
    peerWatcherIds,
    localUsername,
    localWatcherId,
  });

  if (!verified) return null;

  const px = SIZE_PX[size];

  const badgeEl = (
    <span
      className={`group/verified relative inline-flex shrink-0 items-center justify-center align-middle select-none ${className}`}
      aria-label="Verified"
      tabIndex={-1}
    >
      <AppVerifiedSealIcon
        size={px}
        gradId={gradId}
        className="drop-shadow-[0_0_6px_rgba(139,92,246,0.45)] transition-transform duration-150 group-hover/verified:scale-110"
      />
    </span>
  );

  if (disableTooltip) {
    return badgeEl;
  }

  return (
    <GlassHoverTip label="Verified" placement="top" delayMs={80}>
      {badgeEl}
    </GlassHoverTip>
  );
}
