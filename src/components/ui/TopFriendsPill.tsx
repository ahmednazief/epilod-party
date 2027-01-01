import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { playSoundCue } from "../../lib/soundEffects";
import { usePresencePayload } from "../../lib/useAnimatedPresence";
import { useAppStore } from "../../store/useAppStore";
import { useFriendsStore } from "../../store/useFriendsStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useI18n } from "../../i18n";
import { formatPlural } from "../../i18n/plural";
import { AppFriendsHubIcon } from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";
import { ProfileAvatar, resolvePeerAvatarId } from "./ProfileAvatar";

const PREVIEW_WIDTH = 256;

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
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const friends = useFriendsStore((s) => s.friends);
  const incomingRequests = useFriendsStore((s) => s.incomingRequests);
  const incomingRequestsCount = incomingRequests.length;
  const presenceState = useFriendsStore((s) => s.presenceConnectionState);
  const toggleDrawer = useFriendsStore((s) => s.toggleDrawer);
  const openDrawer = useFriendsStore((s) => s.openDrawer);

  const unreadDmCount = useMemo(
    () => friends.reduce((acc, f) => acc + f.unreadCount, 0),
    [friends],
  );
  const badgeCount = unreadDmCount + incomingRequestsCount;

  const unreadFriends = useMemo(() => {
    return friends
      .filter((f) => f.unreadCount > 0)
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt);
  }, [friends]);

  const onlineFriends = useMemo(() => {
    return friends
      .filter((f) => f.online)
      .sort((a, b) => {
        if (a.inRoom !== b.inRoom) return a.inRoom ? -1 : 1;
        return b.lastMessageAt - a.lastMessageAt;
      });
  }, [friends]);

  const onlineCount = onlineFriends.length;

  // Unread senders take top priority in the avatar stack even if offline, so users see who messaged them
  const stackFriends = useMemo(() => {
    const picked = unreadFriends.slice(0, 3);
    if (picked.length >= 3) return picked;
    const seen = new Set(picked.map((f) => f.watcherId));
    for (const f of onlineFriends) {
      if (seen.has(f.watcherId)) continue;
      picked.push(f);
      seen.add(f.watcherId);
      if (picked.length >= 3) break;
    }
    return picked;
  }, [onlineFriends, unreadFriends]);

  const onlineOnlyPreviewFriends = useMemo(
    () => onlineFriends.filter((f) => f.unreadCount === 0),
    [onlineFriends],
  );
  const unreadPreviewFriends = useMemo(() => unreadFriends.slice(0, 3), [unreadFriends]);
  const onlinePreviewLimit = unreadPreviewFriends.length > 0 ? 3 : 4;
  const shownOnlineFriends = useMemo(
    () => onlineOnlyPreviewFriends.slice(0, onlinePreviewLimit),
    [onlineOnlyPreviewFriends, onlinePreviewLimit],
  );

  const btnRef = useRef<HTMLButtonElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const prevBadgeRef = useRef(badgeCount);
  const [hoverPreviewOpen, setHoverPreviewOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; right: number } | null>(null);
  const [unreadPulse, setUnreadPulse] = useState(false);

  const isOffline = presenceState === "offline";
  const hasUnread = badgeCount > 0;
  const unreadTone = unreadDmCount > 0 ? "dm" : incomingRequestsCount > 0 ? "request" : "none";

  const canShowHoverCard =
    variant === "home" &&
    !hideParticipants &&
    !isOpen &&
    (onlineCount > 0 || hasUnread) &&
    typeof document !== "undefined";

  useEffect(() => {
    const prev = prevBadgeRef.current;
    prevBadgeRef.current = badgeCount;
    if (isOpen) {
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
        pulseTimerRef.current = null;
      }
      setUnreadPulse(false);
      return;
    }
    if (badgeCount > prev) {
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
      setUnreadPulse(true);
      pulseTimerRef.current = window.setTimeout(() => {
        pulseTimerRef.current = null;
        setUnreadPulse(false);
      }, 600);
    }
  }, [badgeCount, isOpen]);

  useEffect(() => {
    if (!canShowHoverCard && hoverPreviewOpen) {
      setHoverPreviewOpen(false);
    }
  }, [canShowHoverCard, hoverPreviewOpen]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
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
    if (hoverPreviewOpen) return;
    hoverTimerRef.current = window.setTimeout(() => {
      const rect = btnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const right = Math.max(
        12,
        Math.min(
          window.innerWidth - PREVIEW_WIDTH - 12,
          Math.round(window.innerWidth - rect.right),
        ),
      );
      setCoords({
        top: Math.round(rect.bottom + 8),
        right,
      });
      setHoverPreviewOpen(true);
      const p = usePlayerStore.getState();
      playSoundCue("pillHoverTick", { moviePlaying: p.loaded && !p.paused });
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

  const isHome = variant === "home";
  const showHomeAvatarStack = isHome && !hideParticipants && stackFriends.length > 0;
  const showHomeRequestsOnly =
    isHome && ((hideParticipants && hasUnread) || (stackFriends.length === 0 && hasUnread));
  const showHomeTextIdle =
    isHome && ((hideParticipants && !hasUnread) || (stackFriends.length === 0 && !hasUnread));
  const useGlassPill = isHome || glassControls || isOpen;
  const badgeText = badgeCount > 9 ? "9+" : String(badgeCount);

  const tipDetail = useMemo(() => {
    if (isOffline) return t("friends.offlineTip");
    const parts: string[] = [];
    if (unreadDmCount > 0) {
      parts.push(
        isAr
          ? formatPlural(locale, unreadDmCount, {
              one: "رسالة جديدة",
              two: "رسالتان جديدتان",
              few: "{count} رسائل جديدة",
              many: "{count} رسالة جديدة",
              other: "{count} رسالة جديدة",
            })
          : unreadDmCount === 1
            ? "1 unread"
            : `${unreadDmCount} unread`,
      );
    }
    if (incomingRequestsCount > 0) {
      parts.push(
        isAr
          ? formatPlural(locale, incomingRequestsCount, {
              one: "طلب صداقة",
              two: "طلبا صداقة",
              few: "{count} طلبات صداقة",
              many: "{count} طلب صداقة",
              other: "{count} طلب صداقة",
            })
          : incomingRequestsCount === 1
            ? "1 request"
            : `${incomingRequestsCount} requests`,
      );
    }
    if (onlineCount > 0) {
      parts.push(isAr ? `${onlineCount} متصل` : `${onlineCount} online`);
    }
    parts.push("Alt+F");
    return parts.join(" · ");
  }, [incomingRequestsCount, isAr, isOffline, locale, onlineCount, t, unreadDmCount]);

  const firstRequest = incomingRequests[0];

  return (
    <>
      <GlassHoverTip
        label={t("friends.title")}
        detail={tipDetail}
        accent={
          isOffline
            ? "warn"
            : unreadTone === "dm"
              ? "bad"
              : unreadTone === "request"
                ? "admin"
                : onlineCount > 0
                  ? "ok"
                  : "default"
        }
        disabled={isOpen || canShowHoverCard}
      >
        <button
          ref={btnRef}
          type="button"
          data-variant={variant}
          data-glass={glassControls ? "true" : "false"}
          data-glass-region={variant === "room" && glassControls ? "true" : undefined}
          data-active={isOpen ? "true" : "false"}
          data-unread={hasUnread ? "true" : "false"}
          data-unread-tone={unreadTone}
          data-unread-pulse={unreadPulse ? "true" : "false"}
          data-offline={isOffline ? "true" : "false"}
          onMouseEnter={openPreviewSoon}
          onMouseLeave={closePreviewSoon}
          onClick={() => {
            clearTimers();
            setHoverPreviewOpen(false);
            if (variant === "room") {
              const p = usePlayerStore.getState();
              playSoundCue("pillHoverTick", { moviePlaying: p.loaded && !p.paused });
            }
            onBeforeToggle?.();
            toggleDrawer();
          }}
          dir={dir}
          aria-label={t("friends.tooltip")}
          className={`ep-vt-topbar-friends ep-friends-orb-btn ep-press relative h-7 rounded-full inline-flex items-center justify-center cursor-pointer ${
            useGlassPill ? "ep-glass-pill" : ""
          } ${
            showHomeAvatarStack
              ? "ps-1.5 pe-2.5 gap-1.5 text-white/90 hover:text-white"
              : showHomeRequestsOnly
                ? "px-2.5 gap-1.5 text-white"
                : showHomeTextIdle
                  ? "px-2.5 gap-1.5 text-secondary hover:text-white"
                  : hasUnread || isOpen
                    ? "w-7 text-white"
                    : "w-7 text-white/80 hover:text-white"
          }`}
        >
          {showHomeAvatarStack ? (
            <>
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
                      className={`ep-friends-stack-item relative inline-flex rounded-full ring-1 ${
                        f.unreadCount > 0 ? "ring-rose-400/75" : "ring-black/45"
                      }`}
                    >
                      <ProfileAvatar avatarId={av} size={18} />
                    </span>
                  );
                })}
              </span>
              {hasUnread ? (
                <span className="inline-flex items-center gap-1">
                  <span
                    className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                      unreadTone === "dm" ? "ep-friends-dot-dm" : "ep-friends-dot-request"
                    }`}
                  />
                  <span
                    className={`text-[11px] font-semibold num leading-none ${
                      unreadTone === "dm" ? "text-rose-200" : "text-accent-soft"
                    }`}
                  >
                    {badgeText}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-ok shrink-0" />
                  <span className="text-[11px] font-medium text-white/80 num leading-none">
                    {onlineCount}
                  </span>
                </span>
              )}
            </>
          ) : showHomeRequestsOnly ? (
            <>
              <AppFriendsHubIcon size={14} active className="shrink-0" />
              <span className="inline-flex items-center gap-1">
                <span className="ep-friends-dot-request h-1.5 w-1.5 rounded-full shrink-0" />
                <span className="text-[11px] font-semibold text-accent-soft num leading-none">
                  {badgeText}
                </span>
              </span>
            </>
          ) : showHomeTextIdle ? (
            <>
              <AppFriendsHubIcon size={14} active={isOpen} className="shrink-0" />
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium leading-none">
                <span>{t("friends.title")}</span>
                {isOffline && <span className="h-1.5 w-1.5 rounded-full bg-warn shrink-0" />}
              </span>
            </>
          ) : (
            <>
              <AppFriendsHubIcon
                size={15}
                active={hasUnread || isOpen}
                className="shrink-0"
              />
              {hasUnread ? (
                <span
                  data-tone={unreadTone}
                  className="ep-friends-room-badge absolute -top-0.5 -end-0.5 min-w-[14px] h-[14px] px-[3px] rounded-full inline-flex items-center justify-center text-[8.5px] font-bold num leading-none text-white ring-[1.5px] ring-[#0c0a16]/90"
                >
                  {badgeText}
                </span>
              ) : isOffline ? (
                <span className="absolute bottom-1 end-1 h-1.5 w-1.5 rounded-full bg-warn ring-[1.5px] ring-[#0c0a16]/85" />
              ) : onlineCount > 0 ? (
                <span className="absolute bottom-1 end-1 h-1.5 w-1.5 rounded-full bg-ok ring-[1.5px] ring-[#0c0a16]/85" />
              ) : null}
            </>
          )}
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
            className={`ep-glass-submenu fixed z-[88] w-[256px] rounded-2xl p-2 shadow-2xl space-y-1 ${
              previewPresence.exiting
                ? "ep-popover-bloom-out pointer-events-none"
                : "ep-popover-bloom"
            }`}
          >
            {unreadPreviewFriends.length > 0 && (
              <div className="space-y-0.5">
                <div className="px-2 pt-0.5 pb-1 flex items-center justify-between text-[10.5px] font-medium text-muted">
                  <span>{isAr ? "رسائل جديدة" : "Unread"}</span>
                  <span className="num text-rose-300/90">{unreadDmCount}</span>
                </div>
                {unreadPreviewFriends.map((f) => {
                  const av = resolvePeerAvatarId(
                    f.username,
                    undefined,
                    undefined,
                    undefined,
                    f.avatarId,
                  );
                  return (
                    <button
                      key={`unread-${f.watcherId}`}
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
                          className={`absolute -bottom-0.5 -end-0.5 h-2 w-2 rounded-full ring-1 ring-[#100d1c]/85 ${
                            f.inRoom ? "bg-accent-bright" : f.online ? "bg-ok" : "bg-white/25"
                          }`}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span
                          dir="auto"
                          className="block text-[12px] font-medium text-white truncate rtl:text-right"
                        >
                          {f.username}
                        </span>
                        <span
                          dir="auto"
                          className="block text-[10.5px] text-white/65 truncate rtl:text-right"
                        >
                          {f.lastMessagePreview || (isAr ? "رسالة جديدة" : "New message")}
                        </span>
                      </span>
                      <span className="text-[10.5px] font-semibold num text-rose-300 shrink-0">
                        {f.unreadCount > 9 ? "9+" : f.unreadCount}
                      </span>
                    </button>
                  );
                })}
                {unreadFriends.length > unreadPreviewFriends.length && (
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
                    {formatPlural(
                      locale,
                      unreadFriends.length - unreadPreviewFriends.length,
                      isAr
                        ? {
                            one: "+1 محادثة غير مقروءة أخرى",
                            two: "+2 محادثتان غير مقروءتين",
                            few: "+{count} محادثات غير مقروءة أخرى",
                            many: "+{count} محادثة غير مقروءة أخرى",
                            other: "+{count} محادثة غير مقروءة أخرى",
                          }
                        : {
                            one: "+{count} more unread",
                            other: "+{count} more unread",
                          },
                    )}
                  </button>
                )}
              </div>
            )}

            {incomingRequestsCount > 0 && firstRequest && (
              <div className={unreadPreviewFriends.length > 0 ? "pt-1" : ""}>
                <button
                  type="button"
                  onClick={() => {
                    clearTimers();
                    setHoverPreviewOpen(false);
                    onBeforeToggle?.();
                    openDrawer(null);
                  }}
                  className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center gap-2 text-start cursor-pointer"
                >
                  <span className="relative shrink-0">
                    <ProfileAvatar
                      avatarId={resolvePeerAvatarId(
                        firstRequest.fromUsername,
                        undefined,
                        undefined,
                        undefined,
                        firstRequest.fromAvatarId,
                      )}
                      size={24}
                    />
                    <span className="ep-friends-dot-request absolute -bottom-0.5 -end-0.5 h-2 w-2 rounded-full ring-1 ring-[#100d1c]/85" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      dir="auto"
                      className="block text-[12px] font-medium text-white truncate rtl:text-right"
                    >
                      {incomingRequestsCount === 1
                        ? isAr
                          ? `طلب صداقة من ${firstRequest.fromUsername}`
                          : `Request from ${firstRequest.fromUsername}`
                        : isAr
                          ? formatPlural(locale, incomingRequestsCount, {
                              one: "طلب صداقة",
                              two: "طلبا صداقة",
                              few: "{count} طلبات صداقة",
                              many: "{count} طلب صداقة",
                              other: "{count} طلب صداقة",
                            })
                          : `${incomingRequestsCount} friend requests`}
                    </span>
                    <span className="block text-[10.5px] text-accent-soft/85 truncate">
                      {isAr ? "اضغط للعرض والقبول" : "Click to review"}
                    </span>
                  </span>
                  <span className="text-[10.5px] font-semibold num text-accent-soft shrink-0">
                    {incomingRequestsCount > 9 ? "9+" : incomingRequestsCount}
                  </span>
                </button>
              </div>
            )}

            {shownOnlineFriends.length > 0 && (
              <div
                className={`space-y-0.5 ${
                  unreadPreviewFriends.length > 0 || incomingRequestsCount > 0 ? "pt-1" : ""
                }`}
              >
                <div className="px-2 pt-0.5 pb-1 flex items-center justify-between text-[10.5px] font-medium text-muted">
                  <span>{isAr ? "الأصدقاء المتصلون" : "Online Friends"}</span>
                  <span className="num text-ok">{onlineCount}</span>
                </div>
                {shownOnlineFriends.map((f) => {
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
                          className={`absolute -bottom-0.5 -end-0.5 h-2 w-2 rounded-full ring-1 ring-[#100d1c]/85 ${
                            f.inRoom ? "bg-accent-bright" : "bg-ok"
                          }`}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span
                          dir="auto"
                          className="block text-[12px] font-medium text-white truncate rtl:text-right"
                        >
                          {f.username}
                        </span>
                        <span
                          dir="auto"
                          className={`block text-[10.5px] truncate rtl:text-right ${
                            f.inRoom ? "text-accent-soft" : "text-muted"
                          }`}
                        >
                          {activity}
                        </span>
                      </span>
                    </button>
                  );
                })}
                {onlineOnlyPreviewFriends.length > shownOnlineFriends.length && (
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
                    {formatPlural(
                      locale,
                      onlineOnlyPreviewFriends.length - shownOnlineFriends.length,
                      isAr
                        ? {
                            one: "+1 متصل آخر",
                            two: "+2 متصلان آخران",
                            few: "+{count} متصلين آخرين",
                            many: "+{count} متصلاً آخر",
                            other: "+{count} متصل آخر",
                          }
                        : {
                            one: "+{count} more online",
                            other: "+{count} more online",
                          },
                    )}
                  </button>
                )}
              </div>
            )}
          </div>,
          document.body,
        )
      )}
    </>
  );
});
