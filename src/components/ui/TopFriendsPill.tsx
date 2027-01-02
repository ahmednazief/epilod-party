import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { playSoundCue } from "../../lib/soundEffects";
import { prefersReducedMotion, usePresencePayload } from "../../lib/useAnimatedPresence";
import { useAppStore } from "../../store/useAppStore";
import { compareFriendNames, useFriendsStore } from "../../store/useFriendsStore";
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
  const friendPrefsByPeer = useFriendsStore((s) => s.friendPrefsByPeer);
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
      .sort((a, b) => {
        if (b.lastMessageAt !== a.lastMessageAt) return b.lastMessageAt - a.lastMessageAt;
        const aName = friendPrefsByPeer[a.watcherId]?.nickname?.trim() || a.username;
        const bName = friendPrefsByPeer[b.watcherId]?.nickname?.trim() || b.username;
        return compareFriendNames(aName, bName, locale);
      });
  }, [friends, friendPrefsByPeer, locale]);

  const onlineFriends = useMemo(() => {
    return friends
      .filter((f) => f.online)
      .sort((a, b) => {
        if (a.inRoom !== b.inRoom) return a.inRoom ? -1 : 1;
        const aName = friendPrefsByPeer[a.watcherId]?.nickname?.trim() || a.username;
        const bName = friendPrefsByPeer[b.watcherId]?.nickname?.trim() || b.username;
        const nameCmp = compareFriendNames(aName, bName, locale);
        if (nameCmp !== 0) return nameCmp;
        return a.watcherId.localeCompare(b.watcherId);
      });
  }, [friends, friendPrefsByPeer, locale]);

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
  const lastBadgeTextRef = useRef("1");
  const hasMountedRef = useRef(false);
  const [hoverPreviewOpen, setHoverPreviewOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; right: number } | null>(null);
  const [unreadPulse, setUnreadPulse] = useState(false);

  const isOffline = presenceState === "offline";
  const hasUnread = badgeCount > 0;
  const unreadTone = unreadDmCount > 0 ? "dm" : incomingRequestsCount > 0 ? "request" : "none";
  const pillHint: "offline" | "unread" | "online" | "none" = isOffline
    ? "offline"
    : hasUnread
      ? "unread"
      : onlineCount > 0
        ? "online"
        : "none";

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
  const useGlassPill = isHome || glassControls || isOpen;
  const badgeText = badgeCount > 9 ? "9+" : String(badgeCount);
  if (hasUnread) {
    lastBadgeTextRef.current = badgeText;
  }

  type StackFriend = (typeof stackFriends)[number];
  const [renderedStack, setRenderedStack] = useState<
    Array<{ friend: StackFriend; leaving: boolean; animateIn: boolean }>
  >(() =>
    showHomeAvatarStack
      ? stackFriends.map((friend) => ({ friend, leaving: false, animateIn: false }))
      : [],
  );

  useEffect(() => {
    const isInitial = !hasMountedRef.current;
    hasMountedRef.current = true;
    const nextList = showHomeAvatarStack ? stackFriends : [];
    const reduce = prefersReducedMotion();

    if (isInitial || reduce) {
      setRenderedStack(
        nextList.map((friend) => ({ friend, leaving: false, animateIn: false })),
      );
      return;
    }

    setRenderedStack((prev) => {
      const prevIds = new Set(prev.filter((p) => !p.leaving).map((p) => p.friend.watcherId));
      const nextById = new Map(nextList.map((f) => [f.watcherId, f]));
      const merged: Array<{ friend: StackFriend; leaving: boolean; animateIn: boolean }> =
        nextList.map((friend) => ({
          friend,
          leaving: false,
          animateIn: !prevIds.has(friend.watcherId),
        }));
      for (const item of prev) {
        if (!nextById.has(item.friend.watcherId)) {
          merged.push({ friend: item.friend, leaving: true, animateIn: false });
        }
      }
      return merged;
    });
  }, [showHomeAvatarStack, stackFriends]);

  const hasLeavingStackItems = renderedStack.some((item) => item.leaving);
  useEffect(() => {
    if (!hasLeavingStackItems) return;
    const timer = window.setTimeout(() => {
      setRenderedStack((prev) => prev.filter((item) => !item.leaving));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [hasLeavingStackItems]);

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
            : hasUnread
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
          data-hint={pillHint}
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
            isHome
              ? `whitespace-nowrap ${
                  showHomeAvatarStack
                    ? `ps-1 ${hasUnread ? "pe-1" : "pe-3"} text-white/90 hover:text-white`
                    : `ps-2.5 ${hasUnread ? "pe-1" : "pe-3"} text-secondary hover:text-white`
                }`
              : hasUnread || isOpen
                ? "w-7 text-white"
                : "w-7 text-white/80 hover:text-white"
          }`}
        >
          {isHome ? (
            <>
              <span
                data-open={!showHomeAvatarStack ? "true" : "false"}
                aria-hidden={showHomeAvatarStack || undefined}
                className="ep-friends-lead-icon-slot shrink-0"
              >
                <span>
                  <AppFriendsHubIcon size={14} active={isOpen} className="shrink-0" />
                </span>
              </span>
              {renderedStack.length > 0 && (
                <span
                  data-open={showHomeAvatarStack ? "true" : "false"}
                  aria-hidden={!showHomeAvatarStack || undefined}
                  className="ep-friends-avatar-stack inline-flex items-center shrink-0"
                >
                  {renderedStack.map((item, idx) => {
                    const av = resolvePeerAvatarId(
                      item.friend.username,
                      undefined,
                      undefined,
                      undefined,
                      item.friend.avatarId,
                    );
                    return (
                      <span
                        key={item.friend.watcherId}
                        data-leaving={item.leaving ? "true" : "false"}
                        data-animate={item.animateIn ? "true" : "false"}
                        style={{ zIndex: renderedStack.length - idx }}
                        className="ep-friends-stack-item relative inline-flex items-center justify-center rounded-full shrink-0"
                      >
                        <ProfileAvatar avatarId={av} size={20} />
                      </span>
                    );
                  })}
                </span>
              )}
              <span className="inline-flex items-center text-xs font-medium leading-none whitespace-nowrap">
                <span>{t("friends.title")}</span>
              </span>
              <span
                data-open={hasUnread ? "true" : "false"}
                aria-hidden={!hasUnread || undefined}
                className="ep-friends-badge-slot shrink-0"
              >
                <span>
                  <span
                    data-tone={unreadTone}
                    data-pulse={unreadPulse ? "true" : "false"}
                    className="ep-friends-inline-badge min-w-[20px] h-[20px] px-[5px] rounded-full inline-flex items-center justify-center text-[10.5px] font-bold num leading-none text-white"
                  >
                    {lastBadgeTextRef.current}
                  </span>
                </span>
              </span>
            </>
          ) : (
            <>
              <AppFriendsHubIcon
                size={15}
                active={hasUnread || isOpen}
                className="shrink-0"
              />
              {!hasUnread && isOffline ? (
                <span className="absolute bottom-1 end-1 h-1.5 w-1.5 rounded-full bg-warn ring-[1.5px] ring-[#0c0a16]/85" />
              ) : !hasUnread && onlineCount > 0 ? (
                <span className="absolute bottom-1 end-1 h-1.5 w-1.5 rounded-full bg-ok ring-[1.5px] ring-[#0c0a16]/85" />
              ) : null}
              {hasUnread && (
                <span
                  data-tone={unreadTone}
                  data-pulse={unreadPulse ? "true" : "false"}
                  className="ep-friends-corner-badge pointer-events-none absolute -top-1 -end-1 min-w-[15px] h-[15px] px-[3.5px] text-[8.5px] rounded-full inline-flex items-center justify-center font-bold num leading-none text-white"
                >
                  {badgeText}
                </span>
              )}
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
              transformOrigin: "top right",
            }}
            className={`ep-glass-submenu fixed z-[88] w-[256px] rounded-2xl p-2 shadow-2xl space-y-1 ${
              previewPresence.exiting
                ? "ep-popover-drop-out pointer-events-none"
                : "ep-popover-drop"
            }`}
          >
            {isOffline && (
              <div className="px-2 py-1 flex items-center gap-1.5 text-[11px] font-medium text-warn">
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-warn shrink-0" />
                <span className="truncate">{t("friends.offlineTip")}</span>
              </div>
            )}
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
                        <ProfileAvatar avatarId={av} size={26} />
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
                      size={26}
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
                        <ProfileAvatar avatarId={av} size={26} />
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
