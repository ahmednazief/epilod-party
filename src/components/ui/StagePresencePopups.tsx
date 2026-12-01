import { memo } from "react";
import { useAppStore } from "../../store/useAppStore";
import { ProfileAvatar, resolvePeerAvatarId, type AvatarId } from "./ProfileAvatar";

export interface StagePresencePopupItem {
  id: string;
  username: string;
  kind: "joined" | "left";
  didPause?: boolean;
  exiting: boolean;
}

interface StagePresencePopupsProps {
  items: readonly StagePresencePopupItem[];
  chromeVisible: boolean;
  localUsername: string;
  localAvatarId: AvatarId;
  peerAvatars: Record<string, AvatarId>;
  onOpenChat: () => void;
  onDismiss: (id: string) => void;
}

/**
 * Fluid Liquid Glass bottom-center avatar pill announcing peers joining or disconnecting,
 * hugging the bottom edge when the Play Bar is hidden and clearing it when visible.
 */
export const StagePresencePopups = memo(function StagePresencePopups({
  items,
  chromeVisible,
  localUsername,
  localAvatarId,
  peerAvatars,
  onOpenChat,
  onDismiss,
}: StagePresencePopupsProps) {
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  if (items.length === 0) return null;

  return (
    <div
      style={
        chromeVisible
          ? { bottom: "var(--ep-playbar-clearance, 126px)" }
          : undefined
      }
      className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-[38] flex flex-col items-center gap-2 transition-[bottom] duration-300 ${
        chromeVisible ? "" : "bottom-6"
      }`}
      aria-live="polite"
    >
      {items.map((item) => {
        const avatarId = resolvePeerAvatarId(
          item.username,
          localUsername,
          localAvatarId,
          peerAvatars,
        );
        const displayName = hideParticipants ? "Friend" : item.username;
        const isJoin = item.kind === "joined";
        const subtitle = isJoin
          ? "joined"
          : item.didPause
            ? "disconnected · Paused"
            : "disconnected";

        return (
          <button
            key={item.id}
            type="button"
            data-glass-region="true"
            onClick={() => {
              onDismiss(item.id);
              onOpenChat();
            }}
            title={isJoin ? `${displayName} joined · Open Party` : `${displayName} ${subtitle}`}
            className={`pointer-events-auto ep-glass-liquid-pill h-10 pl-1.5 pr-3.5 rounded-full flex items-center gap-2.5 cursor-pointer ${
              item.exiting ? "ep-presence-popup-out pointer-events-none" : "ep-presence-popup-in"
            }`}
          >
            <span className="relative shrink-0 inline-flex items-center justify-center">
              {!hideParticipants ? (
                <ProfileAvatar
                  avatarId={avatarId}
                  size={28}
                  className={`ring-1 ${isJoin ? "ring-ok/55" : "ring-bad/45"}`}
                />
              ) : (
                <span
                  className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-semibold bg-white/10 text-white ring-1 ${
                    isJoin ? "ring-ok/55" : "ring-bad/45"
                  }`}
                >
                  ?
                </span>
              )}
              <span
                aria-hidden="true"
                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-[1.5px] border-[#0c0c14] ${
                  isJoin ? "bg-ok" : "bg-bad"
                }`}
              />
            </span>
            <span className="flex items-center gap-1.5 text-[12.5px] leading-none whitespace-nowrap">
              <span className="font-semibold text-white max-w-[160px] truncate">
                {displayName}
              </span>
              <span className={isJoin ? "text-ok/90 font-medium" : "text-white/65"}>
                {subtitle}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
});
