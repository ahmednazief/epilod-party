import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { parseInviteMediaDisplay } from "../../lib/inviteDisplay";
import { fetchMediaPoster, getCachedMediaPoster } from "../../lib/mediaPoster";
import { usePresencePayload } from "../../lib/useAnimatedPresence";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { useFriendsStore } from "../../store/useFriendsStore";
import { useNotificationPrefsStore } from "../../store/useNotificationPrefsStore";
import { useNotificationStore } from "../../store/useNotificationStore";
import { AnimatedCollapse } from "./AnimatedCollapse";
import {
  AppCheckIcon,
  AppCloseIcon,
  AppHandWaveKnockIcon,
  AppQuickReplyIcon,
  AppUserAddIcon,
  AppWatchInviteTicketIcon,
} from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";
import { PlayerSendIcon } from "./PlayerIcons";
import { ProfileAvatar, resolveAvatarAccentRgb, resolvePeerAvatarId } from "./ProfileAvatar";
import { VerifiedBadge } from "./VerifiedBadge";

const PEEK_TTL_MS = 6000;
const PARTY_INVITE_PEEK_TTL_MS = 18000;

/**
 * Compact smoked-amethyst Liquid Glass notification pill for incoming DMs,
 * DM party invites, room knocks, and friend requests inside SocialToastStack.
 * Hover or open quick-reply freezes auto-dismiss; clicking opens chat or joins.
 */
export const DirectMessagePeekToast = memo(function DirectMessagePeekToast() {
  const activeDmPeek = useFriendsStore((s) => s.activeDmPeek);
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const dismissPeek = useFriendsStore((s) => s.dismissPeek);
  const openDrawer = useFriendsStore((s) => s.openDrawer);
  const respondFriendRequest = useFriendsStore((s) => s.respondFriendRequest);
  const sendDirectMessage = useFriendsStore((s) => s.sendDirectMessage);
  const sendPartyInviteInDm = useFriendsStore((s) => s.sendPartyInviteInDm);
  const acceptDmPartyInvite = useFriendsStore((s) => s.acceptDmPartyInvite);
  const toggleDmReaction = useFriendsStore((s) => s.toggleDmReaction);
  const setDraft = useFriendsStore((s) => s.setDraft);
  const hideMessagePreview = useNotificationPrefsStore((s) => s.prefs.hideMessagePreview);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const pushNote = useNotificationStore((s) => s.push);
  const screen = useAppStore((s) => s.screen);
  const roomCode = useAppStore((s) => s.roomCode);

  const [hovered, setHovered] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [sentAck, setSentAck] = useState(false);
  const [inviteAck, setInviteAck] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const prevPeekDraftRef = useRef<{ watcherId: string; text: string }>({ watcherId: "", text: "" });
  prevPeekDraftRef.current = {
    watcherId: activeDmPeek?.fromWatcherId || "",
    text: replyText,
  };

  const presence = usePresencePayload(activeDmPeek, 240);
  const peek = presence.value;

  const inviteDisplay =
    peek?.kind === "partyInvite" && peek.invite
      ? parseInviteMediaDisplay({
          mediaTitle: peek.invite.mediaTitle,
          roomNickname: peek.invite.roomNickname,
          roomName: peek.invite.roomName,
          literalRoom: peek.invite.literalRoom,
        })
      : null;

  const [posterUrl, setPosterUrl] = useState<string | null>(() => {
    if (!inviteDisplay?.posterQuery) return null;
    return getCachedMediaPoster(inviteDisplay.posterQuery, inviteDisplay.posterKind) ?? null;
  });
  const [posterFailed, setPosterFailed] = useState(false);

  useEffect(() => {
    setPosterFailed(false);
    const query = inviteDisplay?.posterQuery;
    const kind = inviteDisplay?.posterKind ?? "movie";
    if (!query) {
      setPosterUrl(null);
      return;
    }
    const cached = getCachedMediaPoster(query, kind);
    if (cached !== undefined) {
      setPosterUrl(cached);
    }
    let active = true;
    void fetchMediaPoster(query, kind).then((url) => {
      if (active) setPosterUrl(url);
    });
    return () => {
      active = false;
    };
  }, [inviteDisplay?.posterQuery, inviteDisplay?.posterKind]);

  useEffect(() => {
    const prev = prevPeekDraftRef.current;
    if (prev.watcherId && prev.watcherId !== activeDmPeek?.fromWatcherId && prev.text.trim()) {
      setDraft(prev.watcherId, prev.text);
    }
    setReplyOpen(false);
    setReplyText("");
    setSentAck(false);
    setInviteAck(false);
  }, [activeDmPeek?.id, activeDmPeek?.createdAt, activeDmPeek?.fromWatcherId, setDraft]);

  const ackTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (ackTimerRef.current !== null) {
        window.clearTimeout(ackTimerRef.current);
        ackTimerRef.current = null;
      }
    };
  }, [activeDmPeek?.id, activeDmPeek?.createdAt]);

  const scheduleAckDismiss = (delayMs: number) => {
    if (ackTimerRef.current !== null) {
      window.clearTimeout(ackTimerRef.current);
    }
    ackTimerRef.current = window.setTimeout(() => {
      ackTimerRef.current = null;
      dismissPeek();
    }, delayMs);
  };

  useEffect(() => {
    if (!activeDmPeek) return;
    if (hovered || replyOpen || sentAck || inviteAck) return;
    const ttl = activeDmPeek.kind === "partyInvite" ? PARTY_INVITE_PEEK_TTL_MS : PEEK_TTL_MS;
    const id = window.setTimeout(() => {
      dismissPeek();
    }, ttl);
    return () => window.clearTimeout(id);
  }, [activeDmPeek, hovered, replyOpen, sentAck, inviteAck, dismissPeek]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const dispatchLayout = () => window.dispatchEvent(new CustomEvent("ep:glass-layout"));
    dispatchLayout();
    const settled = window.setTimeout(dispatchLayout, 300);
    return () => window.clearTimeout(settled);
  }, [presence.mounted, presence.exiting, activeDmPeek?.id, replyOpen]);

  if (!presence.mounted || !peek) return null;

  const avatarId = resolvePeerAvatarId(
    peek.fromUsername,
    undefined,
    undefined,
    undefined,
    peek.fromAvatarId,
  );
  const accentRgb = resolveAvatarAccentRgb(avatarId);
  const displaySender = hideParticipants ? (isAr ? "صديق" : "Friend") : peek.fromUsername;
  const activePoster = peek.kind === "partyInvite" && posterUrl && !posterFailed ? posterUrl : null;
  const inAnotherRoom = screen === "room" && Boolean(roomCode);

  const handleOpenChat = () => {
    if (peek.kind === "friendRequest") {
      openDrawer();
    } else {
      if (replyText.trim()) {
        setDraft(peek.fromWatcherId, replyText);
      }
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
        scheduleAckDismiss(750);
      } else {
        pushNote(
          "warn",
          isAr ? "تعذّر الإرسال — تحقّق من اتصالك." : "Could not send — check your connection.",
        );
      }
    });
  };

  const handleSendKnockInvite = () => {
    void sendPartyInviteInDm(peek.fromWatcherId).then((ok) => {
      if (ok) {
        setInviteAck(true);
        scheduleAckDismiss(800);
      } else {
        pushNote(
          "warn",
          isAr ? "تعذّر إرسال الدعوة — تحقّق من اتصالك." : "Could not send invite — check your connection.",
        );
      }
    });
  };

  const handleQuickReact = (emoji: string) => {
    if (peek.kind !== "dm" || !peek.msgId) return;
    toggleDmReaction(peek.fromWatcherId, peek.msgId, emoji);
    setSentAck(true);
    scheduleAckDismiss(550);
  };

  return (
    <div
      dir={dir}
      style={{ "--peek-accent-rgb": accentRgb } as CSSProperties}
      data-glass-region="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`group ep-social-toast-glass relative overflow-hidden w-full rounded-[18px] p-3 ${
        presence.exiting
          ? "ep-invite-card-out pointer-events-none"
          : "ep-invite-card-in pointer-events-auto"
      }`}
    >
      {activePoster && (
        <div
          className="ep-row-poster-ambient pointer-events-none absolute inset-0 overflow-hidden"
          aria-hidden="true"
        >
          <img
            src={activePoster}
            alt=""
            className="w-full h-full object-cover scale-150 blur-2xl saturate-150"
          />
        </div>
      )}

      <div className="relative z-[1] flex items-center gap-3">
        {/* Left Visual: Poster + Sender Badge for DM Party Invites, Avatar otherwise */}
        {activePoster ? (
          <button
            type="button"
            onClick={handleOpenChat}
            className="relative shrink-0 cursor-pointer"
            aria-label={
              isAr
                ? `فتح الدردشة مع ${peek.fromUsername}`
                : `Open chat with ${peek.fromUsername}`
            }
          >
            <img
              src={activePoster}
              alt=""
              onError={() => setPosterFailed(true)}
              className="w-[32px] h-[45px] rounded-[6px] object-cover bg-white/[0.06] ring-1 ring-white/[0.12] shadow-[0_4px_12px_-3px_rgba(0,0,0,0.55)]"
            />
              <span className="absolute -bottom-1 -end-1 rounded-full ring-2 ring-[#12111c] inline-flex">
                {hideParticipants ? (
                  <span className="h-[18px] w-[18px] rounded-full bg-white/15 inline-flex" aria-hidden="true" />
                ) : (
                  <ProfileAvatar avatarId={avatarId} size={18} />
                )}
              </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handleOpenChat}
            className="relative shrink-0 cursor-pointer"
            aria-label={
              isAr
                ? `فتح الدردشة مع ${displaySender}`
                : `Open chat with ${displaySender}`
            }
          >
            {hideParticipants ? (
              <span className="h-9 w-9 rounded-full bg-white/12 inline-flex" aria-hidden="true" />
            ) : (
              <ProfileAvatar avatarId={avatarId} size={36} />
            )}
            {peek.kind === "partyInvite" ? (
              <span
                aria-hidden="true"
                className="absolute -bottom-0.5 -end-0.5 h-4 w-4 rounded-full bg-[#151422] ring-2 ring-[#12111c] inline-flex items-center justify-center text-accent-bright"
              >
                <AppWatchInviteTicketIcon size={9} />
              </span>
            ) : (
              <span
                className={`absolute -bottom-0.5 -end-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#12111c] ${
                  peek.kind === "knock" ? "bg-accent-bright" : "bg-ok"
                }`}
              />
            )}
          </button>
        )}

        {/* Center 2-Line Hierarchy */}
        <button
          type="button"
          onClick={handleOpenChat}
          className="flex-1 min-w-0 flex flex-col items-start text-start cursor-pointer"
        >
          <div className="flex items-center gap-1.5 min-w-0 max-w-full">
            <span className="inline-flex items-center gap-[3px] min-w-0">
              <span dir="auto" className="text-[12.5px] font-semibold text-white truncate">
                {displaySender}
              </span>
              {!hideParticipants && (
                <VerifiedBadge watcherId={peek.fromWatcherId} username={peek.fromUsername} size="xs" />
              )}
            </span>
            {peek.kind === "partyInvite" && (
              <span className="text-[12.5px] font-normal text-white/52 shrink-0">
                {isAr ? "دعاك للمشاهدة" : "invited you"}
              </span>
            )}
            {peek.kind === "knock" && (
              <AppHandWaveKnockIcon size={12} className="text-accent-bright shrink-0" />
            )}
            {peek.kind === "friendRequest" && (
              <AppUserAddIcon size={12} className="text-accent-bright shrink-0" />
            )}
          </div>
          {peek.kind === "partyInvite" && inviteDisplay ? (
            <div dir="auto" className="flex items-center gap-1 min-w-0 max-w-full text-[12px] leading-snug mt-0.5">
              {inviteDisplay.mediaTitleClean ? (
                <>
                  <span className="font-medium text-white/82 truncate">
                    {inviteDisplay.mediaTitleClean}
                  </span>
                  {inviteDisplay.episodeTag && (
                    <span className="text-white/46 font-medium num shrink-0">
                      {` · ${inviteDisplay.episodeTag}`}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-white/58 truncate">{inviteDisplay.roomDisplay}</span>
              )}
            </div>
          ) : (
            <p dir="auto" className="text-[12px] text-white/62 truncate leading-snug mt-0.5 max-w-full rtl:text-right">
              {peek.kind === "friendRequest"
                ? isAr
                  ? "أرسل لك طلب صداقة"
                  : "Sent a friend request"
                : peek.kind === "knock"
                  ? isAr
                    ? "يريد الانضمام إلى جلستك"
                    : "Wants to join your Watch Party"
                  : hideParticipants
                    ? isAr
                      ? "رسالة جديدة (وضع الخصوصية)"
                      : "New message (Privacy Mode)"
                    : hideMessagePreview
                      ? isAr
                        ? "رسالة جديدة (المعاينة مخفية)"
                        : "New message (preview hidden)"
                      : peek.preview || (isAr ? "رسالة جديدة" : "New message")}
            </p>
          )}
        </button>

        {/* Right Actions */}
        <div className="flex items-center gap-1 shrink-0">
          {peek.kind === "partyInvite" && peek.invite && (
            <button
              type="button"
              onClick={() => {
                void acceptDmPartyInvite(peek.invite!, peek.msgId);
                dismissPeek();
              }}
              className="ep-glass-primary-pill ep-press h-7 px-3.5 rounded-full inline-flex items-center justify-center text-[11.5px] font-semibold text-white cursor-pointer"
            >
              {inAnotherRoom ? (isAr ? "انتقال" : "Switch") : (isAr ? "انضمام" : "Join")}
            </button>
          )}

          {peek.kind === "dm" && (
            sentAck ? (
              <span className="h-7 px-2.5 rounded-full bg-ok/15 text-ok text-[11px] font-medium inline-flex items-center gap-1">
                <AppCheckIcon size={11} />
                <span>{isAr ? "أُرسلت" : "Sent"}</span>
              </span>
            ) : (
              <GlassHoverTip label={isAr ? "رد سريع" : "Quick reply"}>
                <button
                  type="button"
                  onClick={() => {
                    if (replyOpen && replyText.trim()) {
                      setDraft(peek.fromWatcherId, replyText);
                    }
                    setReplyOpen((v) => !v);
                    setTimeout(() => inputRef.current?.focus(), 40);
                  }}
                  aria-label={isAr ? "رد سريع" : "Quick reply"}
                  className={`ep-glass-pill ep-press h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer ${
                    replyOpen ? "text-white" : "text-secondary hover:text-white"
                  }`}
                >
                  <AppQuickReplyIcon size={11} className="text-accent-bright" />
                  <span>{isAr ? "رد" : "Reply"}</span>
                </button>
              </GlassHoverTip>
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
                  <span>{isAr ? "تمت الدعوة" : "Invited"}</span>
                </>
              ) : (
                <>
                  <AppWatchInviteTicketIcon size={11} />
                  <span>{isAr ? "دعوة" : "Invite"}</span>
                </>
              )}
            </button>
          )}

          {peek.kind === "friendRequest" && (
            <>
              <GlassHoverTip label={isAr ? "رفض الطلب" : "Decline request"} accent="bad">
                <button
                  type="button"
                  onClick={() => {
                    void respondFriendRequest(peek.fromWatcherId, "decline");
                    dismissPeek();
                  }}
                  className="ep-bar-pill ep-press h-7 px-2.5 rounded-full text-[11px] font-medium text-white/75 hover:text-bad cursor-pointer whitespace-nowrap"
                >
                  {isAr ? "رفض" : "Decline"}
                </button>
              </GlassHoverTip>
              <button
                type="button"
                onClick={() => {
                  void respondFriendRequest(peek.fromWatcherId, "accept");
                  dismissPeek();
                }}
                className="ep-glass-primary-pill ep-press h-7 px-3 rounded-full text-[11.5px] font-semibold text-white cursor-pointer whitespace-nowrap"
              >
                {isAr ? "قبول" : "Accept"}
              </button>
            </>
          )}

          <GlassHoverTip label={isAr ? "إغلاق الإشعار" : "Dismiss"}>
            <button
              type="button"
              onClick={dismissPeek}
              aria-label={isAr ? "إغلاق الإشعار" : "Dismiss notification"}
              className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-white/55 hover:text-white cursor-pointer opacity-75 group-hover:opacity-100 group-focus-within:opacity-100"
            >
              <AppCloseIcon size={10.5} />
            </button>
          </GlassHoverTip>
        </div>
      </div>

      {/* Inline Quick-Reply Composer */}
      {peek.kind === "dm" && (
        <AnimatedCollapse open={replyOpen} variant="liquid" durationMs={240}>
          <div className="relative z-[1] pt-2.5 space-y-2">
            {peek.msgId && (
              <div className="flex items-center gap-1">
                <span className="text-[10.5px] text-white/45 me-1">
                  {isAr ? "تفاعل سريع" : "Quick react"}
                </span>
                {(["👍", "😂", "🍿", "❤️"] as const).map((em) => (
                  <GlassHoverTip key={em} label={isAr ? `تفاعل ${em}` : `React ${em}`}>
                    <button
                      type="button"
                      onClick={() => handleQuickReact(em)}
                      aria-label={isAr ? `تفاعل ${em}` : `React ${em}`}
                      className="ep-press h-6.5 px-2 rounded-full bg-white/[0.06] hover:bg-white/[0.14] flex items-center justify-center text-[12px] cursor-pointer"
                    >
                      {em}
                    </button>
                  </GlassHoverTip>
                ))}
              </div>
            )}
            <div className="flex items-center gap-1.5">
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
                placeholder={
                  isAr
                    ? `الرد على ${peek.fromUsername}…`
                    : `Reply to ${peek.fromUsername}…`
                }
                aria-label={
                  isAr
                    ? `رد سريع على ${peek.fromUsername}`
                    : `Quick reply to ${peek.fromUsername}`
                }
                className="ep-quick-reply-input flex-1 min-w-0 h-8 px-3 rounded-full text-[12px] text-white placeholder:text-muted/75 focus:outline-none"
              />
              <button
                type="button"
                disabled={!replyText.trim()}
                onClick={handleSendQuickReply}
                aria-label={isAr ? "إرسال رد سريع" : "Send quick reply"}
                className="ep-glass-primary-pill ep-press h-8 w-8 rounded-full flex items-center justify-center text-white disabled:opacity-40 cursor-pointer shrink-0"
              >
                <PlayerSendIcon size={11} className="rtl:-scale-x-100" />
              </button>
            </div>
          </div>
        </AnimatedCollapse>
      )}
    </div>
  );
});
