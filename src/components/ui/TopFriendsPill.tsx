import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePresencePayload } from "../../lib/useAnimatedPresence";
import { useFriendsStore } from "../../store/useFriendsStore";
import { useI18n } from "../../i18n";
import { AppFriendsHubIcon } from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";
import { ProfileAvatar, resolvePeerAvatarId } from "./ProfileAvatar";

interface TopFriendsPillProps {
  variant: "home" | "room";
  isOpen: boolean;
  glassControls?: boolean;
  onBeforeToggle?: () => void;
}

export const TopFriendsPill = memo(function TopFriendsPill({
  variant,
  isOpen,
  glassControls = false,
  onBeforeToggle,
}: TopFriendsPillProps) {
  const { dir, locale, t } = useI18n();
  const isAr = locale === "ar";
  const friends = useFriendsStore((s) => s.friends);
  const incomingRequestsCount = useFriendsStore((s) => s.incomingRequests.length);
  const presenceState = useFriendsStore((s) => s.presenceConnectionState);
  const toggleDrawer = useFriendsStore((s) => s.toggleDrawer);
  const openDrawer = useFriendsStore((s) => s.openDrawer);

  const unreadDmCount = useMemo(
    () => friends.reduce((acc, f) => acc + f.unreadCount, 0),
    [friends],
  );
  const badgeCount = unreadDmCount + incomingRequestsCount;

  const onlineFriends = useMemo(() => {
    return friends
      .filter((f) => f.online)
      .sort((a, b) => {
        if (a.inRoom !== b.inRoom) return a.inRoom ? -1 : 1;
        return b.lastMessageAt - a.lastMessageAt;
      });
  }, [friends]);

  const onlineCount = onlineFriends.length;
  const previewFriends = useMemo(() => onlineFriends.slice(0, 4), [onlineFriends]);
  const stackFriends = useMemo(() => onlineFriends.slice(0, 3), [onlineFriends]);

  const btnRef = useRef<HTMLButtonElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [hoverPreviewOpen, setHoverPreviewOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; right: number } | null>(null);

  const canShowHoverCard =
    variant === "home" && !isOpen && onlineCount > 0 && typeof document !== "undefined";

  useEffect(() => {
    if (!canShowHoverCard && hoverPreviewOpen) {
      setHoverPreviewOpen(false);
    }
  }, [canShowHoverCard, hoverPreviewOpen]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  const clearTimers = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const openPreviewSoon = () => {
    if (!canShowHoverCard) return;
    clearTimers();
    hoverTimerRef.current = window.setTimeout(() => {
      const rect = btnRef.current?.getBoundingClientRect();
      if (!rect) return;
      setCoords({
        top: Math.round(rect.bottom + 8),
        right: Math.max(12, Math.round(window.innerWidth - rect.right)),
      });
      setHoverPreviewOpen(true);
    }, 220);
  };

  const closePreviewSoon = () => {
    clearTimers();
    closeTimerRef.current = window.setTimeout(() => {
      setHoverPreviewOpen(false);
    }, 150);
  };

  const previewPresence = usePresencePayload(
    hoverPreviewOpen && coords ? coords : null,
    180,
  );

  const isOffline = presenceState === "offline";
  const hasUnread = badgeCount > 0;
  const unreadTone = unreadDmCount > 0 ? "dm" : incomingRequestsCount > 0 ? "request" : "none";

  const showHomeTextIdle = variant === "home" && !hasUnread && onlineCount === 0;
  const showHomeAvatarStack = variant === "home" && !hasUnread && onlineCount > 0;

  return (
    <>
      <GlassHoverTip
        label={t("friends.title")}
        detail={
          isOffline
            ? t("friends.offlineTip")
            : onlineCount > 0
              ? isAr
                ? `${onlineCount} متصل الآن · Alt+F`
                : `${onlineCount} online · Alt+F`
              : "Alt+F"
        }
        placement="bottom"
        accent={isOffline ? "warn" : hasUnread ? "admin" : onlineCount > 0 ? "ok" : "default"}
        disabled={isOpen || canShowHoverCard}
      >
        <button
          ref={btnRef}
          type="button"
          data-active={isOpen ? "true" : "false"}
          data-unread={hasUnread ? "true" : "false"}
          data-unread-tone={unreadTone}
          data-offline={isOffline ? "true" : "false"}
          onMouseEnter={openPreviewSoon}
          onMouseLeave={closePreviewSoon}
          onClick={() => {
            clearTimers();
            setHoverPreviewOpen(false);
            onBeforeToggle?.();
            toggleDrawer();
          }}
          dir={dir}
          aria-label={t("friends.tooltip")}
          className={`ep-vt-topbar-friends ep-glass-pill ep-friends-orb-btn ep-press relative h-7 rounded-full inline-flex items-center justify-center cursor-pointer ${
          hasUnread
            ? "px-2.5 gap-1.5 text-white"
            : showHomeAvatarStack
              ? "pl-2 pr-2.5 gap-1.5 text-white/90 hover:text-white"
              : showHomeTextIdle
                ? "px-2.5 gap-1.5 text-secondary hover:text-white"
                : variant === "room"
                  ? glassControls
                    ? "w-7 text-white/90 hover:text-white"
                    : "w-7 text-white/80 hover:text-white"
                  : "w-7 text-secondary hover:text-white"
        }`}
      >
        <AppFriendsHubIcon
          size={14}
          active={hasUnread || isOpen}
          className="shrink-0 text-violet-200/85"
        />

        {hasUnread ? (
          <span className="inline-flex items-center gap-1">
            <span
              className={`h-1.5 w-1.5 rounded-full ep-friends-pulse-dot ${
                unreadTone === "dm" ? "bg-rose-400" : "bg-accent-bright"
              }`}
            />
            <span className="text-[11px] font-semibold text-white num leading-none">
              {badgeCount > 9 ? "9+" : badgeCount}
            </span>
          </span>
        ) : showHomeAvatarStack ? (
          <span className="inline-flex items-center gap-1.5">
            <span className="ep-friends-avatar-stack inline-flex items-center">
              {stackFriends.map((f) => {
                const av = resolvePeerAvatarId(
                  f.username,
                  undefined,
                  undefined,
                  undefined,
                  f.avatarId,
                );
                return (
                  <span
                    key={f.watcherId}
                    className="ep-friends-stack-item relative inline-flex rounded-full ring-2 ring-[#0c0916]"
                  >
                    <ProfileAvatar avatarId={av} size={16} />
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-[#0c0916] ${
                        f.inRoom ? "bg-accent-bright" : "bg-ok"
                      }`}
                    />
                  </span>
                );
              })}
            </span>
            <span className="text-[11px] font-medium text-white/90 num leading-none">
              {onlineCount}
            </span>
          </span>
        ) : showHomeTextIdle ? (
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium leading-none">
            <span>{t("friends.title")}</span>
            {isOffline && (
              <span className="h-1.5 w-1.5 rounded-full bg-warn shrink-0" />
            )}
          </span>
        ) : isOffline ? (
          <span className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-warn" />
        ) : onlineCount > 0 ? (
          <span className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-ok" />
        ) : null}
        </button>
      </GlassHoverTip>

      {previewPresence.mounted && previewPresence.value && (
        createPortal(
          <div
            dir={dir}
            onMouseEnter={() => {
              if (closeTimerRef.current !== null) {
                window.clearTimeout(closeTimerRef.current);
                closeTimerRef.current = null;
              }
            }}
            onMouseLeave={closePreviewSoon}
            style={{
              top: `${previewPresence.value.top}px`,
              right: `${previewPresence.value.right}px`,
            }}
            className={`ep-glass-submenu fixed z-[75] w-[240px] rounded-2xl p-2 shadow-2xl space-y-1 ${
              previewPresence.exiting
                ? "ep-popover-bloom-out pointer-events-none"
                : "ep-popover-bloom"
            }`}
          >
            <div className="px-2 pt-0.5 pb-1 flex items-center justify-between text-[10.5px] font-medium text-muted">
              <span>{isAr ? "الأصدقاء المتصلون" : "Online Friends"}</span>
              <span className="num text-ok">{onlineCount}</span>
            </div>
            {previewFriends.map((f) => {
              const av = resolvePeerAvatarId(
                f.username,
                undefined,
                undefined,
                undefined,
                f.avatarId,
              );
              const activity = f.inRoom
                ? f.mediaLabel
                  ? isAr
                    ? `يشاهد ${f.mediaLabel}`
                    : `Watching ${f.mediaLabel}`
                  : isAr
                    ? "في جلسة مشاهدة"
                    : "In a Watch Party"
                : isAr
                  ? "متصل"
                  : "Online";
              return (
                <button
                  key={f.watcherId}
                  type="button"
                  onClick={() => {
                    clearTimers();
                    setHoverPreviewOpen(false);
                    onBeforeToggle?.();
                    openDrawer(f.watcherId);
                  }}
                  className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center gap-2 text-start cursor-pointer"
                >
                  <span className="relative shrink-0">
                    <ProfileAvatar avatarId={av} size={24} />
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-[#100d1c] ${
                        f.inRoom ? "bg-accent-bright" : "bg-ok"
                      }`}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span dir="auto" className="block text-[12px] font-medium text-white truncate">
                      {f.username}
                    </span>
                    <span
                      dir="auto"
                      className={`block text-[10.5px] truncate ${
                        f.inRoom ? "text-accent-soft" : "text-muted"
                      }`}
                    >
                      {activity}
                    </span>
                  </span>
                </button>
              );
            })}
            {onlineCount > previewFriends.length && (
              <button
                type="button"
                onClick={() => {
                  clearTimers();
                  setHoverPreviewOpen(false);
                  onBeforeToggle?.();
                  openDrawer();
                }}
                className="w-full py-1 text-center text-[10.5px] font-medium text-secondary hover:text-white cursor-pointer"
              >
                {isAr
                  ? `+${onlineCount - previewFriends.length} متصلون آخرون`
                  : `+${onlineCount - previewFriends.length} more online`}
              </button>
            )}
          </div>,
          document.body,
        )
      )}
    </>
  );
});
