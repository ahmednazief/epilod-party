import { memo, useEffect, useRef, useState } from "react";
import { sendPartyChatMessage, togglePartyChatReaction } from "../lib/chat";
import { shouldShowRoomNotification } from "../lib/notificationPrefs";
import { useI18n } from "../i18n";
import { useAppStore } from "../store/useAppStore";
import { useChatStore, type ChatPeekItem } from "../store/useChatStore";
import { useNotificationPrefsStore } from "../store/useNotificationPrefsStore";
import { useSyncStore } from "../store/useSyncStore";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { AppCloseIcon, AppQuickReplyIcon } from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { PlayerSendIcon } from "./ui/PlayerIcons";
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
  const partyTabActive = useChatStore((s) => s.partyTabActive);
  const dismissPeek = useChatStore((s) => s.dismissPeek);
  const pruneExpiredPeeks = useChatStore((s) => s.pruneExpiredPeeks);
  const extendAllPeeksExpiry = useChatStore((s) => s.extendAllPeeksExpiry);

  const roomCode = useAppStore((s) => s.roomCode);
  const miniMode = useAppStore((s) => s.miniMode);
  const localAvatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const chatPeeksEnabled = useAppStore((s) => s.chatPeeksEnabled);
  const chatQuickReactions = useAppStore((s) => s.chatQuickReactions);
  const notifPrefs = useNotificationPrefsStore((s) => s.prefs);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const fullWidthPlayBar = useAppStore((s) => s.fullWidthPlayBar);
  const syncStatus = useSyncStore((s) => s.status);

  const [rendered, setRendered] = useState<AnimatedPeekEntry[]>([]);
  const [hoveredPeek, setHoveredPeek] = useState(false);
  const [replyPeekId, setReplyPeekId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const replyInputRef = useRef<HTMLInputElement | null>(null);
  const exitTimersRef = useRef<Map<string, number>>(new Map());
  const hidden =
    !roomCode ||
    miniMode ||
    (chatOpen && partyTabActive) ||
    popoverOpen ||
    !shouldShowRoomNotification(notifPrefs);

  useEffect(() => {
    return () => {
      for (const timer of exitTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      exitTimersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (peeks.length === 0 || hoveredPeek || replyPeekId) return;
    const timer = window.setInterval(() => {
      pruneExpiredPeeks();
    }, 300);
    return () => window.clearInterval(timer);
  }, [peeks.length, pruneExpiredPeeks, hoveredPeek, replyPeekId]);

  // Keep exiting items mounted briefly for smooth liquid fade/slide out
  useEffect(() => {
    if (hidden) {
      setHoveredPeek(false);
      setReplyPeekId(null);
      setReplyText("");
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
      setReplyPeekId(null);
      setReplyText("");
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

        const isReplyOpen = replyPeekId === item.id;
        const canQuickAct = syncStatus.state === "connected";

        const handleSendReply = () => {
          const clean = replyText.trim();
          if (!clean) return;
          if (sendPartyChatMessage(clean, item.id)) {
            setReplyText("");
            setReplyPeekId(null);
            setHoveredPeek(false);
            dismissPeek(item.id);
          }
        };

        return (
          <div
            key={item.id}
            dir={dir}
            data-glass-region="true"
            onMouseEnter={() => setHoveredPeek(true)}
            onMouseLeave={() => {
              setHoveredPeek(false);
              if (!replyPeekId) {
                extendAllPeeksExpiry(2200);
              }
            }}
            className={`group relative pointer-events-auto ep-glass-peek-bubble rounded-[18px] max-w-full ${
              exiting ? "ep-peek-bubble-out pointer-events-none" : "ep-peek-bubble-in"
            } ${item.isMention ? "ring-1 ring-accent-soft/50" : ""}`}
          >
            <button
              type="button"
              onClick={() => {
                setHoveredPeek(false);
                setReplyPeekId(null);
                setReplyText("");
                dismissPeek(item.id);
                onOpenChat();
              }}
              aria-label={isAr ? "فتح دردشة الغرفة" : "Open Party Chat"}
              className="w-full text-start ps-2.5 pe-14 py-2 flex items-center gap-2.5 cursor-pointer"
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
                  className="text-[12.5px] text-white/88 leading-[1.35] line-clamp-2 break-words mt-0.5 rtl:text-right"
                >
                  {safePeekText}
                </div>
              </div>
            </button>

            <div className="absolute top-1.5 end-1.5 flex items-center gap-0.5">
              {canQuickAct && (
                <GlassHoverTip label={isAr ? "رد سريع" : "Quick reply"}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const opening = replyPeekId !== item.id;
                      setReplyPeekId(opening ? item.id : null);
                      if (opening) {
                        setReplyText("");
                        window.setTimeout(() => replyInputRef.current?.focus(), 40);
                      }
                    }}
                    aria-label={isAr ? "رد سريع" : "Quick reply"}
                    className={`h-5 w-5 rounded-full flex items-center justify-center hover:text-white hover:bg-white/[0.12] transition-opacity cursor-pointer ${
                      isReplyOpen
                        ? "opacity-100 text-accent-soft bg-white/[0.12]"
                        : "opacity-0 group-hover:opacity-100 focus:opacity-100 text-white/55"
                    }`}
                  >
                    <AppQuickReplyIcon size={11} />
                  </button>
                </GlassHoverTip>
              )}
              <GlassHoverTip label={isAr ? "إغلاق المعاينة" : "Dismiss"}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setHoveredPeek(false);
                    if (replyPeekId === item.id) {
                      setReplyPeekId(null);
                      setReplyText("");
                    }
                    dismissPeek(item.id);
                  }}
                  aria-label={isAr ? "إغلاق معاينة الرسالة" : "Dismiss message peek"}
                  className="h-5 w-5 rounded-full flex items-center justify-center text-white/55 hover:text-white hover:bg-white/[0.12] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                >
                  <AppCloseIcon size={11} />
                </button>
              </GlassHoverTip>
            </div>

            {canQuickAct && (
              <AnimatedCollapse open={isReplyOpen} variant="liquid" durationMs={220}>
                <div className="px-2.5 pb-2.5 pt-1 space-y-1.5">
                  <div className="flex items-center gap-1">
                    {chatQuickReactions.slice(0, 4).map((em) => (
                      <GlassHoverTip key={em} label={isAr ? `تفاعل ${em}` : `React ${em}`}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            togglePartyChatReaction(item.id, em);
                            setReplyPeekId(null);
                            setHoveredPeek(false);
                            dismissPeek(item.id);
                          }}
                          aria-label={isAr ? `تفاعل ${em}` : `React ${em}`}
                          className="ep-press h-6 px-2 rounded-full bg-white/[0.06] hover:bg-white/[0.14] flex items-center justify-center text-[12px] cursor-pointer"
                        >
                          {em}
                        </button>
                      </GlassHoverTip>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={isReplyOpen ? replyInputRef : undefined}
                      type="text"
                      dir="auto"
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleSendReply();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setReplyPeekId(null);
                          setReplyText("");
                        }
                      }}
                      placeholder={
                        hideParticipants
                          ? isAr
                            ? "رد سريع…"
                            : "Quick reply…"
                          : isAr
                            ? `رد على ${item.sender}…`
                            : `Reply to ${item.sender}…`
                      }
                      aria-label={isAr ? "رد سريع على الرسالة" : "Quick reply to message"}
                      className="ep-quick-reply-input flex-1 min-w-0 h-7 px-2.5 rounded-full text-[11.5px] text-white placeholder:text-muted/75 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={!replyText.trim()}
                      onClick={handleSendReply}
                      aria-label={isAr ? "إرسال رد سريع" : "Send quick reply"}
                      className="ep-glass-primary-pill ep-press h-7 w-7 rounded-full flex items-center justify-center text-white disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      <PlayerSendIcon size={11} className="rtl:-scale-x-100" />
                    </button>
                  </div>
                </div>
              </AnimatedCollapse>
            )}
          </div>
        );
      })}
    </div>
  );
});
