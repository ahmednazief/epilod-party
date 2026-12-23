import { memo } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { type AvatarId } from "./ProfileAvatar";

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
 * Minimal Liquid Glass bottom-center pill announcing peers joining or disconnecting,
 * hugging the bottom edge when the Play Bar is hidden and clearing it when visible.
 */
export const StagePresencePopups = memo(function StagePresencePopups({
  items,
  chromeVisible,
  onOpenChat,
  onDismiss,
}: StagePresencePopupsProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  if (items.length === 0) return null;

  return (
    <div
      dir={dir}
      style={
        chromeVisible
          ? { bottom: "var(--ep-playbar-clearance, 126px)" }
          : undefined
      }
      className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-[38] flex flex-col items-center gap-1.5 transition-[bottom] duration-300 ${
        chromeVisible ? "" : "bottom-6"
      }`}
      aria-live="polite"
    >
      {items.map((item) => {
        const displayName = hideParticipants ? (isAr ? "صديق" : "Friend") : item.username;
        const isJoin = item.kind === "joined";
        const subtitle = isJoin
          ? (isAr ? "انضم للغرفة" : "joined")
          : item.didPause
            ? (isAr ? "انقطع اتصاله · تم الإيقاف" : "disconnected · Paused")
            : (isAr ? "غادر الغرفة" : "disconnected");

        return (
          <button
            key={item.id}
            type="button"
            data-glass-region="true"
            onClick={() => {
              onDismiss(item.id);
              onOpenChat();
            }}
            title={
              isAr
                ? `${displayName} ${subtitle}${isJoin ? " · افتح الغرفة" : ""}`
                : isJoin ? `${displayName} joined · Open Party` : `${displayName} ${subtitle}`
            }
            className={`pointer-events-auto ep-glass-liquid-pill h-8 px-3.5 rounded-full flex items-center gap-2 cursor-pointer ${
              item.exiting ? "ep-presence-popup-out pointer-events-none" : "ep-presence-popup-in"
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isJoin
                  ? "bg-ok shadow-[0_0_8px_rgba(34,197,94,0.65)]"
                  : "bg-bad/90 shadow-[0_0_8px_rgba(239,68,68,0.55)]"
              }`}
            />
            <span className="flex items-center gap-1.5 text-[12px] leading-none whitespace-nowrap">
              <span className="font-medium text-white/95 max-w-[160px] truncate">
                {displayName}
              </span>
              <span className="text-white/60 font-normal">
                {subtitle}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
});
