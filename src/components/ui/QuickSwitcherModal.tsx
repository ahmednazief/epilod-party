import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { useFriendsStore } from "../../store/useFriendsStore";
import { AppSearchIcon } from "./AppIcons";
import { ProfileAvatar, resolvePeerAvatarId } from "./ProfileAvatar";
import { VerifiedBadge } from "./VerifiedBadge";

export function QuickSwitcherModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const friends = useFriendsStore((s) => s.friends);
  const friendPrefsByPeer = useFriendsStore((s) => s.friendPrefsByPeer);
  const openDrawer = useFriendsStore((s) => s.openDrawer);
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, sheetRef);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...friends]
      .filter((f) => {
        if (!q) return true;
        const nick = (friendPrefsByPeer[f.watcherId]?.nickname || "").toLowerCase();
        return (
          f.username.toLowerCase().includes(q) ||
          nick.includes(q) ||
          (f.mediaLabel || "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.unreadCount !== b.unreadCount) return b.unreadCount - a.unreadCount;
        if (a.online !== b.online) return a.online ? -1 : 1;
        return (b.lastMessageAt || b.lastSeenAt) - (a.lastMessageAt || a.lastSeenAt);
      })
      .slice(0, 8);
  }, [friends, friendPrefsByPeer, query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setSelectedIdx(0);
      return;
    }
    const id = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (selectedIdx >= results.length) setSelectedIdx(0);
  }, [results.length, selectedIdx]);

  if (!open || typeof document === "undefined") return null;

  const jumpTo = (watcherId: string) => {
    openDrawer(watcherId);
    onClose();
  };

  return createPortal(
    <div
      onPointerDown={onClose}
      className="fixed inset-0 z-[105] bg-black/60 flex items-start justify-center pt-[16vh] px-4"
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="Quick Switcher"
        onPointerDown={(e) => e.stopPropagation()}
        className="ep-glass-submenu anim-pop-in w-full max-w-md rounded-2xl p-2.5 shadow-2xl border border-white/[0.14]"
      >
        <div className="flex items-center gap-2 px-2.5 h-10 rounded-xl bg-white/[0.06] border border-white/[0.08]">
          <AppSearchIcon size={14} className="text-muted shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIdx((i) => (results.length > 0 ? (i + 1) % results.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIdx((i) =>
                  results.length > 0 ? (i - 1 + results.length) % results.length : 0,
                );
              } else if (e.key === "Enter" && results[selectedIdx]) {
                e.preventDefault();
                jumpTo(results[selectedIdx].watcherId);
              }
            }}
            placeholder="Jump to friend chat… (Ctrl+K)"
            className="flex-1 bg-transparent text-xs text-white placeholder:text-muted focus:outline-none"
          />
          <span className="text-[10px] font-mono text-muted px-1.5 py-0.5 rounded bg-white/[0.06]">
            ESC
          </span>
        </div>

        <div className="mt-2 max-h-64 overflow-y-auto ep-menu-scroll space-y-0.5">
          {results.length === 0 ? (
            <p className="py-5 text-center text-xs text-muted">No matching friends</p>
          ) : (
            results.map((f, idx) => {
              const displayName = friendPrefsByPeer[f.watcherId]?.nickname?.trim() || f.username;
              const active = idx === selectedIdx;
              return (
                <button
                  key={f.watcherId}
                  type="button"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => jumpTo(f.watcherId)}
                  className={`w-full px-2.5 py-2 rounded-xl flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer ${
                    active ? "bg-white/[0.12] text-white" : "text-secondary hover:bg-white/[0.06]"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="relative inline-flex shrink-0">
                      <ProfileAvatar
                        avatarId={resolvePeerAvatarId(f.watcherId, f.avatarId)}
                        size={28}
                      />
                      {f.online && (
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-[#100c1e] ${
                            f.inRoom ? "bg-accent-bright" : "bg-ok"
                          }`}
                        />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-[3px] min-w-0">
                        <span className="text-xs font-medium text-white truncate">{displayName}</span>
                        <VerifiedBadge watcherId={f.watcherId} username={f.username} size="xs" />
                      </div>
                      <div className="text-[10.5px] text-muted truncate">
                        {f.online && f.inRoom && f.mediaLabel
                          ? `Watching ${f.mediaLabel}`
                          : f.lastMessagePreview || (f.online ? "Online" : "Offline")}
                      </div>
                    </div>
                  </div>
                  {f.unreadCount > 0 && (
                    <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-rose-500 text-white text-[10px] font-semibold inline-flex items-center justify-center shrink-0">
                      {f.unreadCount}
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
