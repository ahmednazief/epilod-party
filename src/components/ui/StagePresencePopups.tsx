import { memo, useEffect } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { GlassHoverTip } from "./GlassHoverTip";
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
  inline?: boolean;
}

/**
 * Minimal Liquid Glass bottom-center pill announcing peers joining or disconnecting,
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
  inline = false,
}: StagePresencePopupsProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const hideParticipants = useAppStore((s) => s.hideParticipants);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const dispatchLayout = () => window.dispatchEvent(new CustomEvent("ep:glass-layout"));
    dispatchLayout();
    const settled = window.setTimeout(dispatchLayout, 300);
    return () => window.clearTimeout(settled);
  }, [items.length, chromeVisible]);

  if (items.length === 0) return null;

  return (
    <div
      dir={dir}
      style={
        !inline && chromeVisible
          ? { bottom: "var(--ep-playbar-clearance, 126px)" }
          : undefined
      }
      className={
        inline
          ? "pointer-events-none flex flex-row items-center justify-center gap-2"
          : `pointer-events-none absolute left-1/2 -translate-x-1/2 z-[38] flex flex-row items-center justify-center gap-2 transition-[bottom] duration-300 ${
              chromeVisible ? "" : "bottom-6"
            }`
      }
      aria-live="polite"
    >
      {items.map((item) => {
        const displayName = hideParticipants ? (isAr ? "صديق" : "Friend") : item.username;
        const isJoin = item.kind === "joined";
        const avatarId = resolvePeerAvatarId(
          item.username,
          localUsername,
          localAvatarId,
          peerAvatars,
        );
        const subtitle = isJoin
          ? (isAr ? "انضم للغرفة" : "joined")
          : item.didPause
            ? (isAr ? "انقطع اتصاله · تم الإيقاف" : "disconnected · Paused")
            : (isAr ? "غادر الغرفة" : "disconnected");
        const tipLabel = isAr
          ? `${displayName} ${subtitle}${isJoin ? " · افتح الغرفة" : ""}`
          : isJoin
            ? `${displayName} joined · Open Party`
            : `${displayName} ${subtitle}`;

        return (
          <GlassHoverTip key={item.id} label={tipLabel}>
            <button
              type="button"
              data-glass-region="true"
              data-tone={isJoin ? "success" : "error"}
              onClick={() => {
                onDismiss(item.id);
                onOpenChat();
              }}
              aria-label={tipLabel}
              className={`pointer-events-auto ep-notif-card min-h-[38px] px-2.5 py-1.5 rounded-[14px] flex items-center gap-2 cursor-pointer ${
                item.exiting ? "ep-presence-popup-out pointer-events-none" : "ep-presence-popup-in"
              }`}
            >
              <span className="h-5 w-5 rounded-[6px] overflow-hidden shrink-0 inline-flex items-center justify-center ring-1 ring-white/15">
                {hideParticipants ? (
                  <span aria-hidden="true" className="h-full w-full bg-white/15" />
                ) : (
                  <ProfileAvatar avatarId={avatarId} size={20} />
                )}
              </span>
              <span className="flex items-center gap-1.5 text-[12px] leading-none whitespace-nowrap">
                <span className="font-semibold text-white max-w-[160px] truncate">
                  {displayName}
                </span>
                <span className={isJoin ? "text-emerald-100/80 font-normal" : "text-rose-100/80 font-normal"}>
                  {subtitle}
                </span>
              </span>
            </button>
          </GlassHoverTip>
        );
      })}
    </div>
  );
});
