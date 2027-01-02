import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { formatInviteLink } from "../../lib/inviteLinks";
import { usePresencePayload } from "../../lib/useAnimatedPresence";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { compareFriendNames, useFriendsStore } from "../../store/useFriendsStore";
import { useRecentWatchersStore } from "../../store/useRecentWatchersStore";
import { useSyncStore } from "../../store/useSyncStore";
import {
  AppCheckIcon,
  AppCloseIcon,
  AppFriendsHubIcon,
  AppInviteFriendsIcon,
  AppPaperPlaneInviteIcon,
  AppSearchIcon,
  AppUserAddIcon,
} from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";
import { GlassSwitchTrack } from "./GlassSwitch";
import { PartyLinkIcon } from "./PlayerIcons";
import { PresenceAvatar } from "./PresenceAvatar";
import { resolvePeerAvatarId } from "./ProfileAvatar";

interface InviteFriendsPopoverProps {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  placement?: "bottom-end" | "top-start" | "top-end";
  onClose: () => void;
}

interface PopoverCoords {
  left: number;
  top?: number;
  bottom?: number;
  transformOrigin: string;
  openUpward: boolean;
}

function formatLastSeen(ts: number, isAr: boolean): string {
  if (!ts) return isAr ? "شاهدتما سابقاً" : "Previously watched";
  const mins = Math.floor((Date.now() - ts) / 60_000);
  if (mins < 1) return isAr ? "الآن" : "Just now";
  if (mins < 60) return isAr ? `منذ ${mins} د` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return isAr ? `منذ ${hrs} س` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return isAr ? `منذ ${days} ي` : `${days}d ago`;
}

export const InviteFriendsPopover = memo(function InviteFriendsPopover({
  open,
  anchorRef,
  placement = "bottom-end",
  onClose,
}: InviteFriendsPopoverProps) {
  const roomCode = useAppStore((s) => s.roomCode);
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const literalRoom = useAppStore((s) => s.literalRoom);
  const serverEndpoint = useAppStore((s) => s.serverEndpoint);
  const participants = useSyncStore((s) => s.participants);

  const watchers = useRecentWatchersStore((s) => s.watchers);
  const onlineMap = useRecentWatchersStore((s) => s.onlineMap);
  const peeking = useRecentWatchersStore((s) => s.peeking);
  const sendStateByWatcher = useRecentWatchersStore((s) => s.sendStateByWatcher);
  const invitesMuted = useRecentWatchersStore((s) => s.invitesMuted);
  const setInvitesMuted = useRecentWatchersStore((s) => s.setInvitesMuted);
  const refreshOnlineStatuses = useRecentWatchersStore((s) => s.refreshOnlineStatuses);
  const sendInviteToWatcher = useRecentWatchersStore((s) => s.sendInviteToWatcher);
  const removeWatcher = useRecentWatchersStore((s) => s.removeWatcher);

  const confirmedFriends = useFriendsStore((s) => s.friends);
  const friendPrefsByPeer = useFriendsStore((s) => s.friendPrefsByPeer);
  const outgoingPendingIds = useFriendsStore((s) => s.outgoingPendingIds);
  const sendFriendRequest = useFriendsStore((s) => s.sendFriendRequest);

  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const boxRef = useRef<HTMLDivElement | null>(null);
  const linkTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) setSearchQuery("");
  }, [open]);

  useEffect(() => {
    return () => {
      if (linkTimerRef.current !== null) {
        window.clearTimeout(linkTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    if (document.visibilityState === "visible") {
      void refreshOnlineStatuses(serverEndpoint);
    }
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refreshOnlineStatuses(serverEndpoint);
    }, 30_000);
    return () => window.clearInterval(id);
  }, [open, refreshOnlineStatuses, serverEndpoint]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }

    const update = () => {
      const anchor = anchorRef.current;
      if (!anchor) {
        setCoords(null);
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const width = 316;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 12;

      const isEnd = placement === "bottom-end" || placement === "top-end";
      const preferRightAlign = isAr ? !isEnd : isEnd;
      let left = preferRightAlign ? rect.right - width : rect.left;
      left = Math.max(margin, Math.min(vw - width - margin, left));

      const openUpward = placement.startsWith("top") || (rect.bottom + 320 > vh && rect.top > 240);
      if (openUpward) {
        setCoords({
          left,
          bottom: Math.max(margin, vh - rect.top + 8),
          transformOrigin: preferRightAlign ? "bottom right" : "bottom left",
          openUpward: true,
        });
      } else {
        setCoords({
          left,
          top: Math.max(margin, rect.bottom + 8),
          transformOrigin: preferRightAlign ? "top right" : "top left",
          openUpward: false,
        });
      }
    };

    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, anchorRef, placement, isAr]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        boxRef.current &&
        !boxRef.current.contains(target) &&
        (!anchorRef.current || !anchorRef.current.contains(target))
      ) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, anchorRef, onClose]);

  const presence = usePresencePayload(open && coords ? coords : null, 185);

  const presentNames = useMemo(
    () => new Set(participants.map((p) => p.username.trim().toLowerCase())),
    [participants],
  );

  const sortedWatchers = useMemo(() => {
    const merged = new Map<
      string,
      {
        watcherId: string;
        username: string;
        avatarId: string;
        inviteCap: string;
        lastSeenAt: number;
        isFriend: boolean;
        online: boolean;
        inRoom: boolean;
      }
    >();

    for (const f of confirmedFriends) {
      merged.set(f.watcherId, {
        watcherId: f.watcherId,
        username: f.username,
        avatarId: f.avatarId,
        inviteCap: "",
        lastSeenAt: f.lastSeenAt,
        isFriend: true,
        online: f.online,
        inRoom: f.inRoom,
      });
    }

    for (const w of watchers) {
      const existing = merged.get(w.watcherId);
      const peekInfo = onlineMap[w.watcherId];
      if (existing) {
        existing.inviteCap = w.inviteCap;
        if (!existing.online && peekInfo?.online) {
          existing.online = true;
          existing.inRoom = Boolean(peekInfo.inRoom);
        }
      } else {
        merged.set(w.watcherId, {
          watcherId: w.watcherId,
          username: w.username,
          avatarId: w.avatarId,
          inviteCap: w.inviteCap,
          lastSeenAt: w.lastSeenAt,
          isFriend: false,
          online: Boolean(peekInfo?.online),
          inRoom: Boolean(peekInfo?.inRoom),
        });
      }
    }

    return Array.from(merged.values()).sort((a, b) => {
      const aHere = presentNames.has(a.username.trim().toLowerCase());
      const bHere = presentNames.has(b.username.trim().toLowerCase());
      if (aHere !== bHere) return aHere ? 1 : -1;
      if (a.isFriend !== b.isFriend) return a.isFriend ? -1 : 1;
      const aOnline = a.online ? 1 : 0;
      const bOnline = b.online ? 1 : 0;
      if (aOnline !== bOnline) return bOnline - aOnline;
      const aName = friendPrefsByPeer[a.watcherId]?.nickname?.trim() || a.username;
      const bName = friendPrefsByPeer[b.watcherId]?.nickname?.trim() || b.username;
      const nameCmp = compareFriendNames(aName, bName, locale);
      if (nameCmp !== 0) return nameCmp;
      return a.watcherId.localeCompare(b.watcherId);
    });
  }, [confirmedFriends, friendPrefsByPeer, locale, watchers, onlineMap, presentNames]);

  const filteredWatchers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sortedWatchers;
    return sortedWatchers.filter((w) => w.username.toLowerCase().includes(q));
  }, [sortedWatchers, searchQuery]);

  const handleCopyInviteLink = async () => {
    const link = formatInviteLink(roomCode, literalRoom, serverEndpoint);
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setLinkCopied(true);
      if (linkTimerRef.current !== null) window.clearTimeout(linkTimerRef.current);
      linkTimerRef.current = window.setTimeout(() => {
        linkTimerRef.current = null;
        setLinkCopied(false);
      }, 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  if (!presence.mounted || !presence.value || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      ref={boxRef}
      dir={dir}
      role="dialog"
      aria-label={isAr ? "دعوة الأصدقاء" : "Invite recent watchers"}
      data-glass-region="true"
      style={{
        left: `${presence.value.left}px`,
        transformOrigin: presence.value.transformOrigin,
        ...(presence.value.top !== undefined ? { top: `${presence.value.top}px` } : {}),
        ...(presence.value.bottom !== undefined ? { bottom: `${presence.value.bottom}px` } : {}),
      }}
      className={`ep-glass-submenu fixed z-[82] w-[316px] rounded-[20px] p-3 space-y-2.5 ${
        presence.exiting
          ? presence.value.openUpward
            ? "ep-popover-bloom-out pointer-events-none"
            : "ep-popover-drop-out pointer-events-none"
          : presence.value.openUpward
            ? "ep-popover-bloom"
            : "ep-popover-drop"
      }`}
    >
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <AppInviteFriendsIcon size={14} active className="text-accent-soft shrink-0" />
          <span className="text-[12.5px] font-semibold text-white truncate">
            {isAr ? "دعوة للغرفة" : "Invite to Party"}
          </span>
        </div>
        {peeking && (
          <span className="text-[10px] text-muted shrink-0">
            {isAr ? "جارٍ الفحص…" : "Checking…"}
          </span>
        )}
      </div>

      {roomCode && (
        <button
          type="button"
          onClick={() => void handleCopyInviteLink()}
          className="ep-menu-row ep-press w-full px-3 py-2 rounded-[12px] flex items-center justify-between gap-2 text-[11.5px] font-medium text-white/90 hover:text-white cursor-pointer bg-white/[0.04]"
        >
          <span className="flex items-center gap-2 min-w-0">
            <PartyLinkIcon
              copied={linkCopied}
              size={13}
              className={`${linkCopied ? "text-ok" : "text-accent-soft"} shrink-0`}
            />
            <span className={`truncate ${linkCopied ? "text-ok" : ""}`}>
              {linkCopied
                ? (isAr ? "تم نسخ الرابط" : "Link Copied")
                : (isAr ? "نسخ رابط الدعوة" : "Copy Invite Link")}
            </span>
          </span>
        </button>
      )}

      {sortedWatchers.length === 0 ? (
        <div className="rounded-xl bg-white/[0.03] px-3 py-4 text-center space-y-1">
          <p className="text-[12px] font-medium text-white/85">
            {isAr ? "لا يوجد أصدقاء مؤخراً" : "No recent watchers yet"}
          </p>
          <p className="text-[11px] text-muted leading-snug">
            {isAr
              ? "أي شخص يشاهد معك في غرفة سيظهر هنا تلقائياً لدعوته بضغطة واحدة."
              : "Anyone who watches with you in a party appears here automatically for one-click invites."}
          </p>
        </div>
      ) : (
        <>
          {sortedWatchers.length > 6 && (
            <div className="flex items-center gap-2 h-8 px-2.5 rounded-xl bg-white/[0.05]">
              <AppSearchIcon size={12} className="text-muted shrink-0" />
              <input
                type="text"
                dir="auto"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isAr ? "بحث…" : "Search…"}
                aria-label={isAr ? "بحث عن صديق" : "Search watchers"}
                className="flex-1 min-w-0 bg-transparent text-[11.5px] text-white placeholder:text-muted/70 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label={isAr ? "مسح البحث" : "Clear search"}
                  className="text-muted hover:text-white cursor-pointer"
                >
                  <AppCloseIcon size={10} />
                </button>
              )}
            </div>
          )}
          <div className="ep-menu-scroll max-h-[240px] overflow-y-auto overflow-x-hidden space-y-1 pe-0.5">
          {filteredWatchers.length === 0 ? (
            <p className="py-4 text-center text-[11px] text-muted">
              {isAr ? "لا توجد نتائج مطابقة" : "No matching watchers"}
            </p>
          ) : filteredWatchers.map((watcher) => {
            const isOnline = watcher.online;
            const sendState = sendStateByWatcher[watcher.watcherId] ?? "idle";
            const alreadyHere = presentNames.has(watcher.username.trim().toLowerCase());
            const friendRequested = Boolean(outgoingPendingIds[watcher.watcherId]);

            const subLabel = alreadyHere
              ? isAr
                ? "في هذه الغرفة"
                : "In this room"
              : isOnline
                ? watcher.inRoom
                  ? isAr
                    ? "متصل · في غرفة"
                    : "Online · In a room"
                  : isAr
                    ? "متصل الآن"
                    : "Online now"
                : formatLastSeen(watcher.lastSeenAt, isAr);

            return (
              <div
                key={watcher.watcherId}
                className="group rounded-[12px] px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-white/[0.05]"
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <div className="relative shrink-0">
                    <PresenceAvatar
                      avatarId={resolvePeerAvatarId(
                        watcher.username,
                        undefined,
                        undefined,
                        undefined,
                        watcher.avatarId,
                      )}
                      size={28}
                    />
                    <span
                      aria-hidden="true"
                      className={`absolute -bottom-0.5 -end-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#0e0e18] ${
                        isOnline ? "bg-ok" : "bg-white/25"
                      }`}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 min-w-0">
                      <span dir="auto" className="text-[12px] font-medium text-white/95 truncate leading-tight">
                        {watcher.username}
                      </span>
                      {watcher.isFriend && (
                        <AppFriendsHubIcon size={11} active className="text-accent-soft shrink-0" />
                      )}
                    </div>
                    <div
                      className={`text-[10.5px] truncate leading-tight ${
                        isOnline && !alreadyHere ? "text-ok/90" : "text-muted"
                      }`}
                    >
                      {subLabel}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {alreadyHere ? (
                    <span className="h-6.5 px-2.5 rounded-full bg-white/[0.05] text-[10.5px] font-medium text-muted inline-flex items-center whitespace-nowrap">
                      {isAr ? "هنا" : "Here"}
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={sendState === "sending" || !roomCode}
                      onClick={() => void sendInviteToWatcher(watcher.watcherId, watcher.inviteCap)}
                      className={`ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1 text-[10.5px] font-medium cursor-pointer disabled:opacity-60 whitespace-nowrap ${
                        sendState === "sent"
                          ? "bg-ok/18 text-ok"
                          : sendState === "offline" || sendState === "error"
                            ? "bg-warn/18 text-warn"
                            : isOnline
                              ? "ep-glass-primary-pill text-white"
                              : "bg-white/[0.07] text-secondary hover:text-white hover:bg-white/[0.12]"
                      }`}
                    >
                      {sendState === "sent" ? (
                        <>
                          <AppCheckIcon size={11} />
                          <span>{isAr ? "أُرسلت" : "Sent"}</span>
                        </>
                      ) : sendState === "sending" ? (
                        <span>{isAr ? "جارٍ الإرسال…" : "Sending…"}</span>
                      ) : sendState === "offline" ? (
                        <span>{isAr ? "غير متصل" : "Offline"}</span>
                      ) : sendState === "error" ? (
                        <span>{isAr ? "إعادة" : "Retry"}</span>
                      ) : (
                        <>
                          <AppPaperPlaneInviteIcon size={11} />
                          <span>{isAr ? "دعوة" : "Invite"}</span>
                        </>
                      )}
                    </button>
                  )}

                  {!watcher.isFriend && watcher.inviteCap && (
                    <GlassHoverTip
                      label={
                        friendRequested
                          ? isAr
                            ? "تم إرسال الطلب"
                            : "Request sent"
                          : isAr
                            ? "إضافة كصديق"
                            : "Add as Friend"
                      }
                    >
                      <button
                        type="button"
                        disabled={friendRequested}
                        aria-label={
                          friendRequested
                            ? isAr
                              ? `تم إرسال طلب صداقة إلى ${watcher.username}`
                              : `Friend request sent to ${watcher.username}`
                            : isAr
                              ? `إضافة ${watcher.username} كصديق`
                              : `Add ${watcher.username} as Friend`
                        }
                        onClick={() =>
                          void sendFriendRequest({
                            watcherId: watcher.watcherId,
                            inviteCap: watcher.inviteCap,
                          })
                        }
                        className={`ep-bar-icon-btn h-5.5 w-5.5 rounded-full flex items-center justify-center cursor-pointer ${
                          friendRequested
                            ? "text-ok opacity-75"
                            : "text-accent-soft hover:text-white"
                        }`}
                      >
                        {friendRequested ? <AppCheckIcon size={10} /> : <AppUserAddIcon size={11} />}
                      </button>
                    </GlassHoverTip>
                  )}

                  {!watcher.isFriend && (
                    <span className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <GlassHoverTip
                        label={
                          isAr
                            ? `إزالة ${watcher.username} من القائمة`
                            : `Remove ${watcher.username} from recent watchers`
                        }
                      >
                        <button
                          type="button"
                          aria-label={isAr ? `إزالة ${watcher.username}` : `Remove ${watcher.username}`}
                          onClick={() => removeWatcher(watcher.watcherId)}
                          className="ep-bar-icon-btn h-5.5 w-5.5 rounded-full flex items-center justify-center text-muted hover:text-bad cursor-pointer"
                        >
                          <AppCloseIcon size={10} />
                        </button>
                      </GlassHoverTip>
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        </>
      )}

      <div className="pt-1 flex items-center justify-between gap-2 px-0.5">
        <button
          type="button"
          role="switch"
          aria-checked={!invitesMuted}
          onClick={() => setInvitesMuted(!invitesMuted)}
          className="w-full py-1 rounded-lg flex items-center justify-between gap-2 text-[11px] text-secondary hover:text-white cursor-pointer"
        >
          <span>{isAr ? "استقبال دعوات الغرف" : "Receive room invites"}</span>
          <GlassSwitchTrack checked={!invitesMuted} size="sm" />
        </button>
      </div>
    </div>,
    document.body,
  );
});
