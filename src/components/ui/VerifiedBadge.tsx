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
  og_beta: "Verified OG Beta Tester",
  founder: "Founder",
  vip: "VIP",
  early_supporter: "Early Supporter",
  staff: "Staff",
};

const DYNAMIC_BADGE_LABELS_AR: Record<Exclude<WatcherBadgeTier, "none">, string> = {
  verified: "موثّق",
  og_beta: "مُجرّب مبكر موثّق (OG)",
  founder: "مؤسّس",
  vip: "VIP",
  early_supporter: "داعم مبكر",
  staff: "فريق العمل",
};

const DYNAMIC_BADGE_GLOW: Record<Exclude<WatcherBadgeTier, "none">, string> = {
  verified: "drop-shadow-[0_0_6px_rgba(139,92,246,0.45)]",
  og_beta: "drop-shadow-[0_0_6px_rgba(245,158,11,0.42)]",
  founder: "drop-shadow-[0_0_6px_rgba(249,115,22,0.44)]",
  vip: "drop-shadow-[0_0_6px_rgba(232,121,249,0.44)]",
  early_supporter: "drop-shadow-[0_0_6px_rgba(16,185,129,0.42)]",
  staff: "drop-shadow-[0_0_6px_rgba(14,165,233,0.44)]",
};

export type SupportedDynamicBadgeTier = Exclude<WatcherBadgeTier, "none">;

export interface DynamicBadgeResolution {
  dynamicTier: SupportedDynamicBadgeTier | null;
  dynamicLabel: string;
  explicitlyRemoved: boolean;
}

export function isSupportedDynamicBadgeTier(tier: unknown): tier is SupportedDynamicBadgeTier {
  return typeof tier === "string" && Object.hasOwn(DYNAMIC_BADGE_LABELS, tier);
}

/**
 * Pure badge resolver shared by VerifiedBadge and unit tests.
 * - Explicit `tier: "none"` with `explicit`/`badgeExplicit: true` suppresses legacy static fallback.
 * - Only tiers present in the static allow-list (`DYNAMIC_BADGE_LABELS`) are accepted as dynamic badges.
 * - Unknown / unsupported tier strings safely return null so they never render arbitrary icons or empty wrappers.
 */
export function resolveDynamicBadge(params: {
  resolvedWid: string;
  localWatcherId: string;
  selfBadge?: { tier?: string | null; label?: string | null; explicit?: boolean } | null;
  friends?: ReadonlyArray<{
    watcherId: string;
    badgeTier?: string | null;
    badgeLabel?: string | null;
    badgeExplicit?: boolean;
  }>;
  isAr: boolean;
}): DynamicBadgeResolution {
  const { resolvedWid, localWatcherId, selfBadge, friends = [], isAr } = params;
  if (!resolvedWid) {
    return { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: false };
  }

  const labelMap = isAr ? DYNAMIC_BADGE_LABELS_AR : DYNAMIC_BADGE_LABELS;

  if (resolvedWid === localWatcherId.toLowerCase()) {
    if (selfBadge?.tier === "none" && selfBadge.explicit) {
      return { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: true };
    }
    if (isSupportedDynamicBadgeTier(selfBadge?.tier)) {
      return {
        dynamicTier: selfBadge.tier,
        dynamicLabel: selfBadge.label?.trim() || labelMap[selfBadge.tier],
        explicitlyRemoved: false,
      };
    }
    return { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: false };
  }

  const matchedFriend = friends.find((f) => f.watcherId === resolvedWid);
  if (matchedFriend?.badgeTier === "none" && matchedFriend.badgeExplicit) {
    return { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: true };
  }
  if (isSupportedDynamicBadgeTier(matchedFriend?.badgeTier)) {
    return {
      dynamicTier: matchedFriend.badgeTier,
      dynamicLabel: matchedFriend.badgeLabel?.trim() || labelMap[matchedFriend.badgeTier],
      explicitlyRemoved: false,
    };
  }
  return { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: false };
}

function DynamicBadgeSvg({
  tier,
  size,
  gradId,
}: {
  tier: SupportedDynamicBadgeTier;
  size: number;
  gradId: string;
}) {
  return <AppDynamicBadgeIcon tier={tier} size={size} gradId={gradId} className={DYNAMIC_BADGE_GLOW[tier]} />;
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

  const { dynamicTier, dynamicLabel, explicitlyRemoved } = resolveDynamicBadge({
    resolvedWid,
    localWatcherId,
    selfBadge,
    friends,
    isAr,
  });

  if (explicitlyRemoved) return null;

  const px = SIZE_PX[size];

  if (dynamicTier) {
    const dynamicEl = (
      <span
        className={`group/verified relative inline-flex shrink-0 items-center justify-center align-middle select-none ${className}`}
        aria-label={dynamicLabel}
        tabIndex={-1}
      >
        <span className="inline-flex transition-transform duration-150 group-hover/verified:scale-110">
          <DynamicBadgeSvg tier={dynamicTier} size={px} gradId={gradId} />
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
