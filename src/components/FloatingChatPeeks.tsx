import { memo, useEffect, useRef, useState } from "react";
import { shouldShowRoomNotification } from "../lib/notificationPrefs";
import { useI18n } from "../i18n";
import { useAppStore } from "../store/useAppStore";
import { useChatStore, type ChatPeekItem } from "../store/useChatStore";
import { useNotificationPrefsStore } from "../store/useNotificationPrefsStore";
import { AppCloseIcon } from "./ui/AppIcons";
import { ProfileAvatar, resolvePeerAvatarId } from "./ui/ProfileAvatar";

interface FloatingChatPeeksProps {
  chromeVisible: boolean;
  popoverOpen: boolean;
  localUsername: string;
  onOpenChat: () => void;
}

interface AnimatedPeekEntry {
  item: ChatPeekItem;
  exiting: boolean;
}

export const FloatingChatPeeks = memo(function FloatingChatPeeks({
  chromeVisible,
  popoverOpen,
  localUsername,
  onOpenChat,
}: FloatingChatPeeksProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const peeks = useChatStore((s) => s.peeks);
  const chatOpen = useChatStore((s) => s.chatOpen);
  const dismissPeek = useChatStore((s) => s.dismissPeek);
  const pruneExpiredPeeks = useChatStore((s) => s.pruneExpiredPeeks);

  const roomCode = useAppStore((s) => s.roomCode);
  const miniMode = useAppStore((s) => s.miniMode);
  const localAvatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const chatPeeksEnabled = useAppStore((s) => s.chatPeeksEnabled);
  const notifPrefs = useNotificationPrefsStore((s) => s.prefs);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const fullWidthPlayBar = useAppStore((s) => s.fullWidthPlayBar);

  const [rendered, setRendered] = useState<AnimatedPeekEntry[]>([]);
  const [hoveredPeek, setHoveredPeek] = useState(false);
  const exitTimersRef = useRef<Map<string, number>>(new Map());
  const hidden =
    !roomCode || miniMode || chatOpen || popoverOpen || !shouldShowRoomNotification(notifPrefs);

  useEffect(() => {
    return () => {
      for (const timer of exitTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      exitTimersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (peeks.length === 0 || hoveredPeek) return;
    const timer = window.setInterval(() => {
      pruneExpiredPeeks();
    }, 300);
    return () => window.clearInterval(timer);
  }, [peeks.length, pruneExpiredPeeks, hoveredPeek]);

  // Keep exiting items mounted briefly for smooth liquid fade/slide out
  useEffect(() => {
    if (hidden) {
      setHoveredPeek(false);
      setRendered((prev) =>
        prev.length === 0 ? prev : prev.map((e) => (e.exiting ? e : { ...e, exiting: true })),
      );
      return;
    }

    const activeIds = new Set(peeks.map((p) => p.id));
    for (const id of activeIds) {
      const existingTimer = exitTimersRef.current.get(id);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        exitTimersRef.current.delete(id);
      }
    }

    setRendered((prev) => {
      const next: AnimatedPeekEntry[] = [];
      for (const entry of prev) {
        if (activeIds.has(entry.item.id)) {
          const fresh = peeks.find((p) => p.id === entry.item.id)!;
          next.push({ item: fresh, exiting: false });
        } else if (!entry.exiting) {
          next.push({ item: entry.item, exiting: true });
        } else {
          next.push(entry);
        }
      }
      for (const p of peeks) {
        if (!prev.some((e) => e.item.id === p.id)) {
          next.push({ item: p, exiting: false });
        }
      }
      return next.slice(-4);
    });
  }, [peeks, hidden]);

  useEffect(() => {
    if (rendered.length === 0) {
      setHoveredPeek(false);
    }
  }, [rendered.length]);

  useEffect(() => {
    for (const entry of rendered) {
      if (!entry.exiting || exitTimersRef.current.has(entry.item.id)) continue;
      const id = entry.item.id;
      const timer = window.setTimeout(() => {
        exitTimersRef.current.delete(id);
        setRendered((prev) => prev.filter((e) => e.item.id !== id || !e.exiting));
      }, 210);
      exitTimersRef.current.set(id, timer);
    }
  }, [rendered]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const dispatchLayout = () => window.dispatchEvent(new CustomEvent("ep:glass-layout"));
    dispatchLayout();
    const settled = window.setTimeout(dispatchLayout, 280);
    return () => window.clearTimeout(settled);
  }, [rendered.length, chromeVisible, fullWidthPlayBar, chatOpen, popoverOpen]);

  if (rendered.length === 0) {
    return null;
  }

  const visibleEntries = rendered.filter((e) => chatPeeksEnabled || e.item.isMention);
  if (visibleEntries.length === 0) {
    return null;
  }

  return (
    <div
      style={
        chromeVisible
          ? { bottom: "var(--ep-playbar-clearance, 126px)" }
          : undefined
      }
      className={`pointer-events-none absolute left-4 sm:left-6 z-[38] flex flex-col items-start gap-2 max-w-[320px] transition-[bottom] duration-300 ${
        chromeVisible ? "" : "bottom-5"
      }`}
      aria-live="polite"
    >
      {visibleEntries.map(({ item, exiting }) => {
        const avatarId = resolvePeerAvatarId(
          item.sender,
          localUsername,
          localAvatarId,
          peerAvatars,
          item.avatarId,
        );

        const safePeekText = item.text.replace(
          /\|\|[^\n]+?\|\|/g,
          isAr ? "••• (حرق)" : "••• (spoiler)",
        );

        return (
          <div
            key={item.id}
            dir={dir}
            data-glass-region="true"
            onMouseEnter={() => setHoveredPeek(true)}
            onMouseLeave={() => setHoveredPeek(false)}
            className={`group relative pointer-events-auto ep-glass-peek-bubble rounded-[18px] max-w-full ${
              exiting ? "ep-peek-bubble-out pointer-events-none" : "ep-peek-bubble-in"
            } ${item.isMention ? "ring-1 ring-accent-soft/50" : ""}`}
          >
            <button
              type="button"
              onClick={() => {
                setHoveredPeek(false);
                dismissPeek(item.id);
                onOpenChat();
              }}
              title={isAr ? "فتح دردشة الغرفة" : "Open Party Chat"}
              className="w-full text-start ps-2.5 pe-7 py-2 flex items-center gap-2.5 cursor-pointer"
            >
              {!hideParticipants && (
                <ProfileAvatar
                  avatarId={avatarId}
                  size={26}
                  className="ring-1 ring-white/25 shrink-0"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-white/95 truncate leading-tight">
                    {hideParticipants ? (isAr ? "صديق" : "Friend") : item.sender}
                  </span>
                  {item.isMention && (
                    <span className="text-[9.5px] font-medium px-1.5 py-0.5 rounded-full bg-accent/65 text-white leading-tight">
                      {isAr ? "@أنت" : "@you"}
                    </span>
                  )}
                </div>
                <div
                  dir="auto"
                  className="text-[12.5px] text-white/88 leading-[1.35] line-clamp-2 break-words mt-0.5"
                >
                  {safePeekText}
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setHoveredPeek(false);
                dismissPeek(item.id);
              }}
              aria-label={isAr ? "إغلاق معاينة الرسالة" : "Dismiss message peek"}
              className="absolute top-1.5 end-1.5 h-5 w-5 rounded-full flex items-center justify-center text-white/55 hover:text-white hover:bg-white/[0.12] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
            >
              <AppCloseIcon size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
});
