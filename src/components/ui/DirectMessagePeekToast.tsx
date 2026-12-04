import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { usePresencePayload } from "../../lib/useAnimatedPresence";
import { useFriendsStore } from "../../store/useFriendsStore";
import { AnimatedCollapse } from "./AnimatedCollapse";
import {
  AppCheckIcon,
  AppCloseIcon,
  AppHandWaveKnockIcon,
  AppQuickReplyIcon,
  AppUserAddIcon,
  AppWatchInviteTicketIcon,
} from "./AppIcons";
import { PlayerSendIcon } from "./PlayerIcons";
import { ProfileAvatar, resolveAvatarAccentRgb, resolvePeerAvatarId } from "./ProfileAvatar";

const PEEK_TTL_MS = 6000;

/**
 * Compact smoked-amethyst Liquid Glass notification pill for incoming DMs,
 * room knocks, and friend requests. Hover freezes auto-dismiss; clicking opens chat.
 */
export const DirectMessagePeekToast = memo(function DirectMessagePeekToast() {
  const activeDmPeek = useFriendsStore((s) => s.activeDmPeek);
  const dismissPeek = useFriendsStore((s) => s.dismissPeek);
  const openDrawer = useFriendsStore((s) => s.openDrawer);
  const respondFriendRequest = useFriendsStore((s) => s.respondFriendRequest);
  const sendDirectMessage = useFriendsStore((s) => s.sendDirectMessage);
  const sendPartyInviteInDm = useFriendsStore((s) => s.sendPartyInviteInDm);

  const [hovered, setHovered] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [sentAck, setSentAck] = useState(false);
  const [inviteAck, setInviteAck] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);

  const presence = usePresencePayload(activeDmPeek, 240);
  const peek = presence.value;

  useEffect(() => {
    setReplyOpen(false);
    setReplyText("");
    setSentAck(false);
    setInviteAck(false);
  }, [activeDmPeek?.id, activeDmPeek?.createdAt]);

  useEffect(() => {
    if (!activeDmPeek) return;
    if (hovered || replyOpen || sentAck || inviteAck) return;
    const id = setTimeout(() => {
      dismissPeek();
    }, PEEK_TTL_MS);
    return () => clearTimeout(id);
  }, [activeDmPeek, hovered, replyOpen, sentAck, inviteAck, dismissPeek]);

  if (!presence.mounted || !peek) return null;

  const avatarId = resolvePeerAvatarId(
    peek.fromUsername,
    undefined,
    undefined,
    undefined,
    peek.fromAvatarId,
  );
  const accentRgb = resolveAvatarAccentRgb(avatarId);

  const handleOpenChat = () => {
    if (peek.kind === "friendRequest") {
      openDrawer();
    } else {
      openDrawer(peek.fromWatcherId);
    }
    dismissPeek();
  };

  const handleSendQuickReply = () => {
    const clean = replyText.trim();
    if (!clean || peek.kind !== "dm") return;
    void sendDirectMessage(peek.fromWatcherId, clean).then((ok) => {
      if (ok) {
        setReplyText("");
        setReplyOpen(false);
        setSentAck(true);
        setTimeout(() => {
          dismissPeek();
        }, 750);
      }
    });
  };

  const handleSendKnockInvite = () => {
    void sendPartyInviteInDm(peek.fromWatcherId).then((ok) => {
      if (ok) {
        setInviteAck(true);
        setTimeout(() => {
          dismissPeek();
        }, 800);
      }
    });
  };

  return (
    <div
      className="fixed top-[54px] right-4 z-50 pointer-events-auto"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div
        style={{ "--peek-accent-rgb": accentRgb } as CSSProperties}
        className={`group ep-dm-peek-glass ${
          presence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
        } w-[342px] max-w-[calc(100vw-2rem)] rounded-2xl px-3 py-2.5`}
      >
        <div className="flex items-center gap-2.5">
          {/* Avatar + click-to-open */}
          <button
            type="button"
            onClick={handleOpenChat}
            className="relative shrink-0 cursor-pointer"
            aria-label={`Open chat with ${peek.fromUsername}`}
          >
            <ProfileAvatar avatarId={avatarId} size={34} />
            <span
              className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#100d1c] ${
                peek.kind === "knock" ? "bg-accent-bright" : "bg-ok"
              }`}
            />
          </button>

          {/* Name + Preview */}
          <button
            type="button"
            onClick={handleOpenChat}
            className="flex-1 min-w-0 text-left cursor-pointer"
          >
            <div className="flex items-center gap-1.5">
              <span dir="auto" className="text-[12.5px] font-semibold text-white truncate">
                {peek.fromUsername}
              </span>
              {peek.kind === "knock" && (
                <AppHandWaveKnockIcon size={12} className="text-accent-bright shrink-0" />
              )}
              {peek.kind === "friendRequest" && (
                <AppUserAddIcon size={12} className="text-accent-bright shrink-0" />
              )}
            </div>
            <p dir="auto" className="text-[11.5px] text-secondary truncate leading-snug mt-0.5">
              {peek.kind === "friendRequest"
                ? "Sent a friend request"
                : peek.kind === "knock"
                  ? "Wants to join your party"
                  : peek.preview || "New message"}
            </p>
          </button>

          {/* Compact Single-Row Inline Actions */}
          <div className="flex items-center gap-1 shrink-0">
            {peek.kind === "dm" && (
              sentAck ? (
                <span className="h-7 px-2.5 rounded-full bg-ok/15 text-ok text-[11px] font-medium inline-flex items-center gap-1">
                  <AppCheckIcon size={11} />
                  <span>Sent</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setReplyOpen((v) => !v);
                    setTimeout(() => inputRef.current?.focus(), 40);
                  }}
                  aria-label="Quick reply"
                  title="Quick reply"
                  className={`ep-glass-pill ep-press h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer ${
                    replyOpen ? "text-white" : "text-secondary hover:text-white"
                  }`}
                >
                  <AppQuickReplyIcon size={11} className="text-accent-bright" />
                  <span>Reply</span>
                </button>
              )
            )}

            {peek.kind === "knock" && (
              <button
                type="button"
                disabled={inviteAck}
                onClick={handleSendKnockInvite}
                className="ep-glass-primary-pill ep-press h-7 px-3 rounded-full inline-flex items-center gap-1 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-75"
              >
                {inviteAck ? (
                  <>
                    <AppCheckIcon size={11} />
                    <span>Invited</span>
                  </>
                ) : (
                  <>
                    <AppWatchInviteTicketIcon size={11} />
                    <span>Invite</span>
                  </>
                )}
              </button>
            )}

            {peek.kind === "friendRequest" && (
              <>
                <button
                  type="button"
                  aria-label="Decline"
                  onClick={() => {
                    void respondFriendRequest(peek.fromWatcherId, "decline");
                    dismissPeek();
                  }}
                  className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer"
                >
                  <AppCloseIcon size={10} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void respondFriendRequest(peek.fromWatcherId, "accept");
                    dismissPeek();
                  }}
                  className="ep-glass-primary-pill ep-press h-7 px-3 rounded-full text-[11px] font-semibold text-white cursor-pointer"
                >
                  Accept
                </button>
              </>
            )}

            {peek.kind !== "friendRequest" && (
              <button
                type="button"
                onClick={dismissPeek}
                aria-label="Dismiss notification"
                className="opacity-0 group-hover:opacity-100 ep-bar-icon-btn h-6 w-6 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer transition-opacity duration-150"
              >
                <AppCloseIcon size={10} />
              </button>
            )}
          </div>
        </div>

        {/* Inline Quick-Reply Composer */}
        {peek.kind === "dm" && (
          <AnimatedCollapse open={replyOpen} variant="liquid" durationMs={240}>
            <div className="pt-2.5 flex items-center gap-1.5">
              <input
                ref={inputRef}
                type="text"
                dir="auto"
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSendQuickReply();
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    setReplyOpen(false);
                  }
                }}
                placeholder={`Reply to ${peek.fromUsername}…`}
                aria-label={`Quick reply to ${peek.fromUsername}`}
                className="ep-quick-reply-input flex-1 min-w-0 h-8 px-3 rounded-full text-[12px] text-white placeholder:text-muted/75 focus:outline-none"
              />
              <button
                type="button"
                disabled={!replyText.trim()}
                onClick={handleSendQuickReply}
                aria-label="Send quick reply"
                className="ep-glass-primary-pill ep-press h-8 w-8 rounded-full flex items-center justify-center text-white disabled:opacity-40 cursor-pointer shrink-0"
              >
                <PlayerSendIcon size={11} />
              </button>
            </div>
          </AnimatedCollapse>
        )}
      </div>
    </div>
  );
});
