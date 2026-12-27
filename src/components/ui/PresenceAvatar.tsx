import { memo, type CSSProperties } from "react";
import { PresenceStatusBadgeIcon } from "./PlayerIcons";
import { ProfileAvatar, type AvatarId } from "./ProfileAvatar";

/**
 * Corner badge states. "none" renders nothing; all active states render a concentric
 * sculpted crystal jewel with an integrated obsidian cutout (zero misaligned borders).
 */
export type PresenceStatus = "none" | "ready" | "notReady" | "mismatch" | "muted" | "alert";
export type PresenceConnectionTone = "none" | "reconnecting" | "blocked";

interface PresenceAvatarProps {
  avatarId: AvatarId;
  size?: number;
  /** Person is audibly talking right now. Draws the single calm green speaking ring. */
  speaking?: boolean;
  status?: PresenceStatus;
  /** Subtle warm-amber glow halo when a peer's voice route is reconnecting or unavailable. */
  connectionTone?: PresenceConnectionTone;
  title?: string;
  /** Applied to the outer wrapper (spacing, margins). */
  className?: string;
  /** Applied to the avatar itself (e.g. keyline rings between overlapped avatars). */
  avatarClassName?: string;
}

/**
 * One avatar, one job per channel:
 *  - Ring  = voice activity only (green, compositor-only fade, no glow, no pulse).
 *  - Halo  = calm warm-amber glow when voice route is reconnecting / unavailable.
 *  - Badge = concentric sculpted crystal jewel (ready / notReady / mismatch / muted / alert).
 */
export const PresenceAvatar = memo(function PresenceAvatar({
  avatarId,
  size = 24,
  speaking = false,
  status = "none",
  connectionTone = "none",
  title,
  className = "",
  avatarClassName = "",
}: PresenceAvatarProps) {
  const small = size <= 22;
  const badgePx = small
    ? Math.max(8, Math.round(size * 0.42))
    : Math.min(16, Math.max(12, Math.round(size * 0.40)));
  const style = {
    width: size,
    height: size,
    "--ep-ring-w": `${small ? 1.5 : 2}px`,
    "--ep-ring-gap": `${small ? 0 : 1.5}px`,
    "--ep-badge": `${badgePx}px`,
  } as CSSProperties;

  return (
    <span
      className={`ep-presence-avatar ${className}`}
      data-small={small ? "true" : "false"}
      data-speaking={speaking ? "true" : "false"}
      data-flagged={status !== "none" ? "true" : "false"}
      data-conn={connectionTone !== "none" ? connectionTone : undefined}
      style={style}
    >
      <ProfileAvatar avatarId={avatarId} size={size} title={title} className={avatarClassName} />
      <span aria-hidden="true" className="ep-presence-ring" />
      {connectionTone !== "none" && (
        <span aria-hidden="true" className="ep-presence-conn-halo" />
      )}
      {status !== "none" && (
        <span aria-hidden="true" className="ep-presence-badge" data-status={status}>
          <PresenceStatusBadgeIcon status={status} size={badgePx} />
        </span>
      )}
    </span>
  );
});
