import { useId } from "react";
import { useI18n } from "../../i18n";
import { getOrCreateWatcherIdentity, type WatcherBadgeTier } from "../../lib/presence";
import { getUserVerificationTier } from "../../lib/verifiedUsers";
import { useAppStore } from "../../store/useAppStore";
import { useFriendsStore } from "../../store/useFriendsStore";
import { AppDynamicBadgeIcon, AppVerifiedSealIcon } from "./AppIcons";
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

const DYNAMIC_BADGE_LABELS: Record<Exclude<WatcherBadgeTier, "none">, string> = {
  verified: "Verified",
  founder: "Founder",
  vip: "VIP",
  early_supporter: "Early Supporter",
  staff: "Staff",
};

const DYNAMIC_BADGE_LABELS_AR: Record<Exclude<WatcherBadgeTier, "none">, string> = {
  verified: "موثّق",
  founder: "مؤسّس",
  vip: "VIP",
  early_supporter: "داعم مبكر",
  staff: "فريق العمل",
};

function DynamicBadgeSvg({ tier, size }: { tier: Exclude<WatcherBadgeTier, "none">; size: number }) {
  return <AppDynamicBadgeIcon tier={tier} size={size} />;
}

/**
 * Epilod-harmonized verification seal.
 * Resolves live admin-assigned badges first (via PresenceDO), then falls back to the
 * immutable registry of official & OG Beta Tester accounts.
 */
export function VerifiedBadge({
  username,
  watcherId,
  size = "sm",
  disableTooltip = false,
  className = "",
}: VerifiedBadgeProps) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const gradId = useId();
  const peerWatcherIds = useAppStore((s) => s.peerWatcherIds);
  const localUsername = useAppStore((s) => s.username);
  const localWatcherId = getOrCreateWatcherIdentity().watcherId;
  const selfBadge = useFriendsStore((s) => s.selfBadge);
  const friends = useFriendsStore((s) => s.friends);

  const cleanWid = watcherId?.trim().toLowerCase() ?? "";
  const cleanUser = username?.trim().toLowerCase() ?? "";
  const resolvedWid =
    cleanWid ||
    (cleanUser && localUsername && cleanUser === localUsername.trim().toLowerCase()
      ? localWatcherId.toLowerCase()
      : cleanUser
        ? (peerWatcherIds?.[cleanUser] ?? "").trim().toLowerCase()
        : "");

  let dynamicTier: Exclude<WatcherBadgeTier, "none"> | null = null;
  let dynamicLabel = "";
  if (resolvedWid && resolvedWid === localWatcherId.toLowerCase() && selfBadge?.tier && selfBadge.tier !== "none") {
    dynamicTier = selfBadge.tier;
    dynamicLabel =
      selfBadge.label?.trim() ||
      (isAr ? DYNAMIC_BADGE_LABELS_AR[selfBadge.tier] : DYNAMIC_BADGE_LABELS[selfBadge.tier]);
  } else if (resolvedWid) {
    const matchedFriend = friends.find((f) => f.watcherId === resolvedWid);
    if (matchedFriend?.badgeTier && matchedFriend.badgeTier !== "none") {
      dynamicTier = matchedFriend.badgeTier;
      dynamicLabel =
        matchedFriend.badgeLabel?.trim() ||
        (isAr
          ? DYNAMIC_BADGE_LABELS_AR[matchedFriend.badgeTier]
          : DYNAMIC_BADGE_LABELS[matchedFriend.badgeTier]);
    }
  }

  const px = SIZE_PX[size];

  if (dynamicTier) {
    const dynamicEl = (
      <span
        className={`group/verified relative inline-flex shrink-0 items-center justify-center align-middle select-none ${className}`}
        aria-label={dynamicLabel}
        tabIndex={-1}
      >
        <span className="inline-flex transition-transform duration-150 group-hover/verified:scale-110">
          <DynamicBadgeSvg tier={dynamicTier} size={px} />
        </span>
      </span>
    );
    if (disableTooltip) return dynamicEl;
    return (
      <GlassHoverTip label={dynamicLabel} placement="top" delayMs={80}>
        {dynamicEl}
      </GlassHoverTip>
    );
  }

  const tier = getUserVerificationTier({
    watcherId,
    username,
    peerWatcherIds,
    localUsername,
    localWatcherId,
  });

  if (!tier) return null;

  const label =
    tier === "og_beta"
      ? isAr
        ? "مُجرّب مبكر موثّق (OG)"
        : "Verified OG Beta Tester"
      : isAr
        ? "موثّق"
        : "Verified";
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
