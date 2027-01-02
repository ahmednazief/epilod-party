import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { joinRecentRoomSafely } from "../../lib/roomJoinHelper";
import { useAppStore } from "../../store/useAppStore";
import { switchLocaleWithTransition, useI18n } from "../../i18n";
import { compareFriendNames, useFriendsStore } from "../../store/useFriendsStore";
import { usePlaylistStore } from "../../store/usePlaylistStore";
import { useRecentRoomsStore, type RecentRoomEntry } from "../../store/useRecentRoomsStore";
import {
  AppSearchIcon,
  AppSparkleIcon,
  AppWatchInviteTicketIcon,
  AppWatchlistFilmIcon,
} from "./AppIcons";
import { PresenceAvatar } from "./PresenceAvatar";
import { resolvePeerAvatarId } from "./ProfileAvatar";
import { VerifiedBadge } from "./VerifiedBadge";

type SpotlightItem =
  | {
      kind: "friend";
      id: string;
      title: string;
      subtitle: string;
      unreadCount: number;
      friend: ReturnType<typeof useFriendsStore.getState>["friends"][number];
    }
  | {
      kind: "room";
      id: string;
      title: string;
      subtitle: string;
      room: RecentRoomEntry;
    }
  | {
      kind: "media";
      id: string;
      title: string;
      subtitle: string;
      index: number;
      path: string;
      fileName: string;
    }
  | {
      kind: "action";
      id: string;
      title: string;
      subtitle: string;
      run: () => void;
    };

export function QuickSwitcherModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { mounted, exiting } = useAnimatedPresence(open, 200);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  useModalFocusTrap(open && !exiting, dialogRef);

  const { dir, locale, t } = useI18n();
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const friends = useFriendsStore((s) => s.friends);
  const friendPrefsByPeer = useFriendsStore((s) => s.friendPrefsByPeer);
  const openDrawer = useFriendsStore((s) => s.openDrawer);
  const requestOpenSquads = useFriendsStore((s) => s.requestOpenSquads);
  const recentRooms = useRecentRoomsStore((s) => s.rooms);
  const pinnedRooms = useMemo(() => recentRooms.filter((r) => r.pinned), [recentRooms]);
  const playlistItems = usePlaylistStore((s) => s.items);

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIdx(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(t);
  }, [open]);

  const results = useMemo<SpotlightItem[]>(() => {
    const q = query.trim().toLowerCase();
    const out: SpotlightItem[] = [];

    if (!hideParticipants) {
      const sortedFriends = [...friends].sort((a, b) => {
        const aUnread = a.unreadCount > 0;
        const bUnread = b.unreadCount > 0;
        if (aUnread !== bUnread) return aUnread ? -1 : 1;
        if (a.online !== b.online) return a.online ? -1 : 1;
        const aName = friendPrefsByPeer[a.watcherId]?.nickname?.trim() || a.username;
        const bName = friendPrefsByPeer[b.watcherId]?.nickname?.trim() || b.username;
        const nameCmp = compareFriendNames(aName, bName, locale);
        if (nameCmp !== 0) return nameCmp;
        return a.watcherId.localeCompare(b.watcherId);
      });
      for (const f of sortedFriends) {
        if (q && !f.username.toLowerCase().includes(q)) continue;
        out.push({
          kind: "friend",
          id: `fr-${f.watcherId}`,
          title: f.username,
          subtitle:
            f.online && f.inRoom && f.mediaLabel
              ? locale === "ar"
                ? `يشاهد ${f.mediaLabel}`
                : `Watching ${f.mediaLabel}`
              : f.lastMessagePreview ||
                (f.online
                  ? locale === "ar"
                    ? "متصل"
                    : "Online"
                  : locale === "ar"
                    ? "غير متصل"
                    : "Offline"),
          unreadCount: f.unreadCount,
          friend: f,
        });
      }
    }

    const seenRooms = new Set<string>();
    for (const r of [...pinnedRooms, ...recentRooms]) {
      const code = r.roomName;
      if (!code || seenRooms.has(code)) continue;
      seenRooms.add(code);
      const label = r.nickname || r.roomName;
      if (q && !label.toLowerCase().includes(q) && !code.toLowerCase().includes(q)) continue;
      out.push({
        kind: "room",
        id: `rm-${r.id}`,
        title: label,
        subtitle: locale === "ar" ? `غرفة ${code}` : `Room ${code}`,
        room: r,
      });
    }

    for (let i = 0; i < playlistItems.length; i += 1) {
      const item = playlistItems[i];
      const title = item.cleanTitle || item.fileName;
      if (q && !title.toLowerCase().includes(q)) continue;
      out.push({
        kind: "media",
        id: `md-${item.path}`,
        title,
        subtitle: item.episodeBadge
          ? locale === "ar"
            ? `المكتبة المحلية · ${item.episodeBadge}`
            : `Local Library · ${item.episodeBadge}`
          : locale === "ar"
            ? "المكتبة المحلية"
            : "Local Library",
        index: i,
        path: item.path,
        fileName: item.fileName,
      });
    }

    const quickActions: SpotlightItem[] = [
      {
        kind: "action",
        id: "act-lang",
        title: t("quick.switchLanguage"),
        subtitle: t("quick.switchLanguageSub"),
        run: () => switchLocaleWithTransition(locale === "ar" ? "en" : "ar"),
      },
      {
        kind: "action",
        id: "act-prefs",
        title: t("quick.openPrefs"),
        subtitle: t("quick.openPrefsSub"),
        run: () => window.dispatchEvent(new CustomEvent("epilod:open-settings")),
      },
      {
        kind: "action",
        id: "act-ratings",
        title: t("quick.openRatings"),
        subtitle: t("quick.openRatingsSub"),
        run: () => window.dispatchEvent(new CustomEvent("epilod:open-ratings")),
      },
      {
        kind: "action",
        id: "act-squads",
        title: t("quick.openSquads"),
        subtitle: t("quick.openSquadsSub"),
        run: () => requestOpenSquads(),
      },
    ];
    for (const act of quickActions) {
      if (q && !act.title.toLowerCase().includes(q) && !act.subtitle.toLowerCase().includes(q)) continue;
      out.push(act);
    }

    return out.slice(0, 14);
  }, [hideParticipants, friends, pinnedRooms, recentRooms, playlistItems, query, locale, t, requestOpenSquads]);

  useEffect(() => {
    setSelectedIdx((i) => Math.min(i, Math.max(0, results.length - 1)));
  }, [results.length]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[selectedIdx]?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIdx]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIdx((i) => Math.min(Math.max(0, results.length - 1), i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && results[selectedIdx]) {
        e.preventDefault();
        e.stopPropagation();
        activateItem(results[selectedIdx]);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose, results, selectedIdx]);

  const activateItem = (item: SpotlightItem | undefined) => {
    if (!item) return;
    if (item.kind === "friend") {
      openDrawer(item.friend.watcherId);
    } else if (item.kind === "room") {
      void joinRecentRoomSafely(item.room);
    } else if (item.kind === "media") {
      const app = useAppStore.getState();
      if (app.screen === "room") {
        window.dispatchEvent(
          new CustomEvent("epilod:select-episode-index", {
            detail: { index: item.index, path: item.path },
          }),
        );
      } else {
        usePlaylistStore.getState().setCurrentIndex(item.index);
        app.setSelectedFile(item.path, item.fileName);
        app.enterRoom("", false, false);
      }
    } else if (item.kind === "action") {
      item.run();
    }
    onClose();
  };

  if (!mounted || typeof document === "undefined") return null;

  return createPortal(
    <div className="fixed inset-0 z-[115] flex items-start justify-center pt-[min(6rem,12vh)] px-4">
      <div
        onPointerDown={onClose}
        className={`ep-modal-backdrop fixed inset-0 ${
          exiting ? "anim-backdrop-out pointer-events-none" : "anim-backdrop-in"
        }`}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        dir={dir}
        role="dialog"
        aria-modal="true"
        aria-label={locale === "ar" ? "البحث السريع" : "Spotlight command switcher"}
        onPointerDown={(e) => e.stopPropagation()}
        className={`ep-glass-sheet relative z-10 w-full max-w-[460px] rounded-[24px] p-3.5 shadow-2xl border border-white/[0.15] ${
          exiting ? "anim-modal-out pointer-events-none" : "anim-modal-in"
        }`}
      >
        <div className="flex items-center gap-2.5 px-3 h-10 rounded-xl bg-white/[0.05] border border-white/[0.08]">
          <AppSearchIcon size={14} className="text-muted shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("quick.placeholder")}
            dir={query ? "auto" : dir}
            className="flex-1 bg-transparent text-xs text-white text-start placeholder:text-muted focus:outline-none"
          />
          <kbd className="text-[10px] text-muted border border-white/10 rounded px-1.5 py-0.5 shrink-0">
            Ctrl+K
          </kbd>
        </div>

        <div className="ep-menu-scroll mt-2.5 max-h-[min(18rem,55vh)] overflow-y-auto space-y-1">
          {results.length === 0 ? (
            <div className="py-7 text-center text-xs text-muted">
              {locale === "ar" ? "لا توجد نتائج مطابقة" : "No matching friends, rooms, or actions"}
            </div>
          ) : (
            results.map((item, idx) => {
              const active = idx === selectedIdx;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => activateItem(item)}
                  className={`w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-start transition-colors cursor-pointer ${
                    active ? "bg-accent/25 text-white" : "hover:bg-white/[0.06] text-secondary"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {item.kind === "friend" ? (
                      <PresenceAvatar
                        avatarId={resolvePeerAvatarId(
                          item.friend.username,
                          undefined,
                          undefined,
                          undefined,
                          item.friend.avatarId,
                        )}
                        size={26}
                        status={item.friend.online ? "ready" : "none"}
                      />
                    ) : (
                      <span className="h-7 w-7 rounded-full bg-white/[0.07] text-accent-soft flex items-center justify-center shrink-0">
                        {item.kind === "room" ? (
                          <AppWatchInviteTicketIcon size={13} />
                        ) : item.kind === "media" ? (
                          <AppWatchlistFilmIcon size={13} />
                        ) : (
                          <AppSparkleIcon size={13} />
                        )}
                      </span>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span dir="auto" className="text-xs font-medium text-white truncate">
                          {item.title}
                        </span>
                        {item.kind === "friend" && (
                          <VerifiedBadge
                            watcherId={item.friend.watcherId}
                            username={item.friend.username}
                            size="xs"
                          />
                        )}
                      </div>
                      <div dir="auto" className="text-[10.5px] text-muted truncate rtl:text-right">
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  {item.kind === "friend" && item.unreadCount > 0 ? (
                    <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-rose-500 text-white text-[10px] font-semibold inline-flex items-center justify-center shrink-0">
                      {item.unreadCount}
                    </span>
                  ) : (
                    <span className="text-[10px] uppercase tracking-wider text-white/35 shrink-0">
                      {locale === "ar"
                        ? item.kind === "friend"
                          ? "صديق"
                          : item.kind === "room"
                            ? "غرفة"
                            : item.kind === "media"
                              ? "فيديو"
                              : "إجراء"
                        : item.kind}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
