import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  computeMessageGroupPosition,
  formatChatClock,
  isPureEmojiMessage,
  parseChatTokens,
} from "../lib/chat";
import type { DirectMessageEntry } from "../lib/dmHistory";
import { playSoundCue } from "../lib/soundEffects";
import { CLOUD_ENDPOINT } from "../lib/syncStatusDisplay";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import { useAppStore } from "../store/useAppStore";
import {
  useFriendsStore,
  type FriendItem,
  type PresencePrivacyMode,
} from "../store/useFriendsStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { buildRecentRoomId } from "../store/useRecentRoomsStore";
import { useRecentWatchersStore } from "../store/useRecentWatchersStore";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { EmojiPickerTray } from "./ui/EmojiPickerTray";
import {
  AppBellStatusIcon,
  AppCheckIcon,
  AppChevronIcon,
  AppCloseIcon,
  AppEditIcon,
  AppEyePrivacyIcon,
  AppHandWaveKnockIcon,
  AppMoreHorizontalIcon,
  AppShieldBlockIcon,
  AppTrashIcon,
  AppUserAddIcon,
  AppWatchInviteTicketIcon,
} from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import {
  PartyCopyIcon,
  PlayerMessageReceiptIcon,
  PlayerReplyIcon,
  PlayerSendIcon,
  PlayerSmileIcon,
} from "./ui/PlayerIcons";
import { ProfileAvatar, resolvePeerAvatarId, type AvatarId } from "./ui/ProfileAvatar";

function FriendAvatar({
  avatarId,
  size,
  online = false,
  inRoom = false,
}: {
  avatarId: AvatarId;
  size: number;
  online?: boolean;
  inRoom?: boolean;
}) {
  return (
    <span className="relative inline-flex shrink-0">
      <ProfileAvatar avatarId={avatarId} size={size} />
      {online && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#0c0916] ${
            inRoom ? "bg-accent-bright" : "bg-ok"
          }`}
        />
      )}
    </span>
  );
}

const HOME_DOCK_WIDTH_KEY = "ep.friendsDockWidth.v1";

function loadHomeDockWidth(): number {
  try {
    const raw = Number(localStorage.getItem(HOME_DOCK_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 320 && raw <= 440) return raw;
  } catch {
    // ignore
  }
  return 352;
}

function formatLastSeenShort(ts: number): string {
  if (!ts) return "Offline";
  const mins = Math.max(1, Math.floor((Date.now() - ts) / 60_000));
  if (mins < 60) return `Active ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Active ${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `Active ${days}d ago`;
}

function formatCompactTime(ts: number): string {
  if (!ts) return "";
  const mins = Math.floor((Date.now() - ts) / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}

function getBubbleRadiusClass(
  isSelf: boolean,
  pos: "solo" | "first" | "middle" | "last",
): string {
  if (isSelf) {
    switch (pos) {
      case "solo":
      case "first":
        return "rounded-[18px] rounded-br-[6px]";
      case "middle":
        return "rounded-[18px] rounded-r-[7px]";
      case "last":
        return "rounded-[18px] rounded-tr-[6px]";
    }
  }
  switch (pos) {
    case "solo":
    case "first":
      return "rounded-[18px] rounded-bl-[6px]";
    case "middle":
      return "rounded-[18px] rounded-l-[7px]";
    case "last":
      return "rounded-[18px] rounded-tl-[6px]";
  }
}

function mapFriendErrorReason(reason: string | null | undefined): string {
  switch (reason) {
    case "invalidCode":
      return "Enter a valid tag like Name#1234.";
    case "cannotAddSelf":
      return "You cannot add yourself.";
    case "rateLimited":
      return "Too many requests — wait a moment.";
    case "blocked":
      return "Unblock this user before adding.";
    case "notFound":
      return "No Epilod user found with that tag.";
    case "friendsFull":
      return "Friend list limit (60) reached.";
    case "unavailable":
      return "Could not send request to that user.";
    case "offline":
      return "Offline — check your connection.";
    default:
      return reason || "Could not send friend request.";
  }
}

function splitHandleParts(handle: string): { name: string; tag: string } | null {
  const clean = handle.trim();
  const idx = clean.lastIndexOf("#");
  if (idx <= 0 || idx >= clean.length - 1) return null;
  return {
    name: clean.slice(0, idx),
    tag: clean.slice(idx + 1),
  };
}

function DmMessageTokens({
  text,
  revealedSpoilers,
  onRevealSpoiler,
}: {
  text: string;
  revealedSpoilers: Record<string, boolean>;
  onRevealSpoiler: (key: string) => void;
}) {
  const tokens = useMemo(() => parseChatTokens(text), [text]);
  return (
    <>
      {tokens.map((tok, i) => {
        if (tok.type === "text") return <span key={i}>{tok.value}</span>;
        if (tok.type === "timestamp") {
          return (
            <span key={i} className="font-mono text-accent-bright">
              {tok.label}
            </span>
          );
        }
        if (tok.type === "mention") {
          return (
            <span key={i} className="font-medium text-accent-bright">
              @{tok.username}
            </span>
          );
        }
        if (tok.type === "spoiler") {
          const spoilerKey = `${i}:${tok.value}`;
          const open = Boolean(revealedSpoilers[spoilerKey]);
          return (
            <button
              key={i}
              type="button"
              onClick={() => onRevealSpoiler(spoilerKey)}
              className={`px-1.5 py-0.5 rounded-md text-[12px] cursor-pointer ${
                open ? "bg-white/[0.08] text-white" : "bg-white/20 text-transparent select-none"
              }`}
              title={open ? "Hide spoiler" : "Reveal spoiler"}
            >
              {tok.value}
            </button>
          );
        }
        return (
          <span key={i} className="underline decoration-white/35 underline-offset-2 text-white">
            {tok.label}
          </span>
        );
      })}
    </>
  );
}

function DmReactionBadge({
  entries,
  isSelf,
  isJumboEmoji,
  onToggle,
}: {
  entries: [string, string[]][];
  isSelf: boolean;
  isJumboEmoji: boolean;
  onToggle: (emoji: string) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <div
      className={`relative z-10 flex flex-wrap items-center gap-1 ${
        isJumboEmoji ? "mt-0.5" : "-mt-2.5"
      } ${isSelf ? "mr-1.5 justify-end" : "ml-1.5 justify-start"}`}
    >
      {entries.map(([emoji, users]) => {
        const selfReacted = users.includes("self");
        return (
          <button
            key={emoji}
            type="button"
            onClick={() => onToggle(emoji)}
            className={`ep-chat-reaction-badge ep-press h-5 px-1.5 rounded-full inline-flex items-center gap-1 text-[11px] leading-none cursor-pointer ${
              selfReacted ? "ep-chat-reaction-badge-self text-white" : "text-white/90"
            }`}
          >
            <span>{emoji}</span>
            {users.length > 1 && <span className="num text-[10px] font-semibold">{users.length}</span>}
          </button>
        );
      })}
    </div>
  );
}

const PRIVACY_LABELS: Record<
  PresencePrivacyMode,
  { label: string; desc: string; dot: string }
> = {
  public: {
    label: "Online",
    desc: "Friends see when you're online & what you're watching",
    dot: "bg-ok",
  },
  private: {
    label: "Hide Activity",
    desc: "Online, but hides your room & movie title",
    dot: "bg-warn",
  },
  invisible: {
    label: "Invisible",
    desc: "Appear offline while still receiving DMs",
    dot: "bg-muted/70",
  },
};

export interface FriendsLoungePanelProps {
  /** True when rendered inside HomeScreen's standalone right dock (shows its own header). */
  standalone?: boolean;
  /** Optional close handler (used in standalone dock). */
  onClose?: () => void;
}

export const FriendsLoungePanel = memo(function FriendsLoungePanel({
  standalone = false,
  onClose,
}: FriendsLoungePanelProps) {
  const activeChatPeerId = useFriendsStore((s) => s.activeChatPeerId);
  const friends = useFriendsStore((s) => s.friends);
  const incomingRequests = useFriendsStore((s) => s.incomingRequests);
  const blockedUsers = useFriendsStore((s) => s.blockedUsers);
  const threadsByPeer = useFriendsStore((s) => s.threadsByPeer);
  const firstUnreadMsgIdByPeer = useFriendsStore((s) => s.firstUnreadMsgIdByPeer);
  const knockSentAtByPeer = useFriendsStore((s) => s.knockSentAtByPeer);
  const myHandle = useFriendsStore((s) => s.myHandle);
  const presenceConnectionState = useFriendsStore((s) => s.presenceConnectionState);
  const dmMuted = useFriendsStore((s) => s.dmMuted);
  const quietWhilePlaying = useFriendsStore((s) => s.quietWhilePlaying);
  const presencePrivacy = useFriendsStore((s) => s.presencePrivacy);

  const openChat = useFriendsStore((s) => s.openChat);
  const sendFriendRequest = useFriendsStore((s) => s.sendFriendRequest);
  const rotateMyHandle = useFriendsStore((s) => s.rotateMyHandle);
  const respondFriendRequest = useFriendsStore((s) => s.respondFriendRequest);
  const removeOrBlockFriend = useFriendsStore((s) => s.removeOrBlockFriend);
  const unblockUser = useFriendsStore((s) => s.unblockUser);
  const sendDirectMessage = useFriendsStore((s) => s.sendDirectMessage);
  const editDirectMessage = useFriendsStore((s) => s.editDirectMessage);
  const deleteDirectMessage = useFriendsStore((s) => s.deleteDirectMessage);
  const sendPartyInviteInDm = useFriendsStore((s) => s.sendPartyInviteInDm);
  const sendKnock = useFriendsStore((s) => s.sendKnock);
  const acceptDmPartyInvite = useFriendsStore((s) => s.acceptDmPartyInvite);
  const toggleDmReaction = useFriendsStore((s) => s.toggleDmReaction);
  const setDmMuted = useFriendsStore((s) => s.setDmMuted);
  const setQuietWhilePlaying = useFriendsStore((s) => s.setQuietWhilePlaying);
  const setPresencePrivacy = useFriendsStore((s) => s.setPresencePrivacy);
  const notifyTyping = useFriendsStore((s) => s.notifyTyping);
  const markThreadRead = useFriendsStore((s) => s.markThreadRead);
  const loadOlderMessages = useFriendsStore((s) => s.loadOlderMessages);

  const recentWatchers = useRecentWatchersStore((s) => s.watchers);
  const roomCode = useAppStore((s) => s.roomCode);
  const screen = useAppStore((s) => s.screen);
  const serverEndpoint = useAppStore((s) => s.serverEndpoint);
  const literalRoom = useAppStore((s) => s.literalRoom);
  const pushRecentEmoji = useAppStore((s) => s.pushRecentEmoji);
  const chatQuickReactions = useAppStore((s) => s.chatQuickReactions);

  const [addExpanded, setAddExpanded] = useState(false);
  const [addInput, setAddInput] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addFeedback, setAddFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedHandle, setCopiedHandle] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [rotateBusy, setRotateBusy] = useState(false);
  const [reqBusyId, setReqBusyId] = useState<string | null>(null);

  const [quietMenuOpen, setQuietMenuOpen] = useState(false);
  const [privacyMenuOpen, setPrivacyMenuOpen] = useState(false);
  const [peerMenuOpen, setPeerMenuOpen] = useState(false);

  const [draftsByPeer, setDraftsByPeer] = useState<Record<string, string>>({});
  const [replyingToMsg, setReplyingToMsg] = useState<DirectMessageEntry | null>(null);
  const [editingMsg, setEditingMsg] = useState<DirectMessageEntry | null>(null);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [revealedSpoilers, setRevealedSpoilers] = useState<Record<string, boolean>>({});
  const [pulsingMsgId, setPulsingMsgId] = useState<string | null>(null);
  const [inviteSentPeerId, setInviteSentPeerId] = useState<string | null>(null);
  const [knockNowMs, setKnockNowMs] = useState(() => Date.now());
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    msg: DirectMessageEntry;
  } | null>(null);

  const emojiPresence = useAnimatedPresence(emojiPickerOpen, 180);
  const quietPresence = useAnimatedPresence(quietMenuOpen, 160);
  const privacyPresence = useAnimatedPresence(privacyMenuOpen, 160);
  const peerMenuPresence = useAnimatedPresence(peerMenuOpen, 160);

  const peerMenuRef = useRef<HTMLDivElement | null>(null);
  const quietMenuRef = useRef<HTMLDivElement | null>(null);
  const privacyMenuRef = useRef<HTMLDivElement | null>(null);
  const emojiMenuRef = useRef<HTMLDivElement | null>(null);

  // Dismiss any open popover on outside pointerdown or Escape
  useEffect(() => {
    if (!peerMenuOpen && !quietMenuOpen && !privacyMenuOpen && !emojiPickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (peerMenuOpen && peerMenuRef.current && !peerMenuRef.current.contains(target)) {
        setPeerMenuOpen(false);
      }
      if (quietMenuOpen && quietMenuRef.current && !quietMenuRef.current.contains(target)) {
        setQuietMenuOpen(false);
      }
      if (privacyMenuOpen && privacyMenuRef.current && !privacyMenuRef.current.contains(target)) {
        setPrivacyMenuOpen(false);
      }
      if (emojiPickerOpen && emojiMenuRef.current && !emojiMenuRef.current.contains(target)) {
        setEmojiPickerOpen(false);
      }
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        setPeerMenuOpen(false);
        setQuietMenuOpen(false);
        setPrivacyMenuOpen(false);
        setEmojiPickerOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [peerMenuOpen, quietMenuOpen, privacyMenuOpen, emojiPickerOpen]);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLInputElement | null>(null);
  const addInputRef = useRef<HTMLInputElement | null>(null);
  const msgRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastTypingPingRef = useRef(0);
  const wasAtBottomRef = useRef(true);

  const activeFriend: FriendItem | null = useMemo(
    () => (activeChatPeerId ? friends.find((f) => f.watcherId === activeChatPeerId) ?? null : null),
    [friends, activeChatPeerId],
  );

  const activeThread = activeFriend ? threadsByPeer[activeFriend.watcherId] : undefined;
  const activeMessages = activeThread?.messages ?? [];
  const activeDraft = activeFriend ? draftsByPeer[activeFriend.watcherId] ?? "" : "";
  const isPeerTyping = Boolean(activeFriend?.typingAt);

  const sortedFriends = useMemo(() => {
    return [...friends].sort((a, b) => {
      if (a.unreadCount !== b.unreadCount) return b.unreadCount - a.unreadCount;
      if (a.online !== b.online) return a.online ? -1 : 1;
      return (b.lastMessageAt || b.lastSeenAt) - (a.lastMessageAt || a.lastSeenAt);
    });
  }, [friends]);

  const onlineCount = useMemo(() => friends.filter((f) => f.online).length, [friends]);

  const currentRoomId = useMemo(() => {
    const clean = roomCode.trim();
    if (screen !== "room" || !clean) return null;
    return buildRecentRoomId(clean, serverEndpoint || CLOUD_ENDPOINT, literalRoom);
  }, [roomCode, screen, serverEndpoint, literalRoom]);

  const inActiveRoom = Boolean(screen === "room" && roomCode.trim());
  const parsedMyHandle = useMemo(() => splitHandleParts(myHandle), [myHandle]);

  const recentSuggestions = useMemo(() => {
    const friendIds = new Set(friends.map((f) => f.watcherId));
    const blockedIds = new Set(blockedUsers.map((b) => b.watcherId));
    const reqIds = new Set(incomingRequests.map((r) => r.fromWatcherId));
    return recentWatchers
      .filter(
        (w) =>
          Boolean(w.watcherId) &&
          Boolean(w.inviteCap) &&
          !friendIds.has(w.watcherId) &&
          !blockedIds.has(w.watcherId) &&
          !reqIds.has(w.watcherId),
      )
      .slice(0, 4);
  }, [recentWatchers, friends, blockedUsers, incomingRequests]);

  const latestSelfMsgId = useMemo(() => {
    for (let i = activeMessages.length - 1; i >= 0; i--) {
      if (activeMessages[i].isSelf) return activeMessages[i].id;
    }
    return null;
  }, [activeMessages]);

  const activeFirstUnreadId = activeFriend
    ? firstUnreadMsgIdByPeer[activeFriend.watcherId] ?? null
    : null;

  const activeKnockCooldownMs = activeFriend
    ? Math.max(0, 20_000 - (knockNowMs - (knockSentAtByPeer[activeFriend.watcherId] ?? 0)))
    : 0;

  // Tick 1s while a knock cooldown is active so button recovers smoothly
  useEffect(() => {
    if (activeKnockCooldownMs <= 0) return;
    const id = setInterval(() => setKnockNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeKnockCooldownMs]);

  // Mark active thread as read when switching peers or receiving new messages
  useEffect(() => {
    if (!activeFriend) return;
    markThreadRead(activeFriend.watcherId);
  }, [activeFriend?.watcherId, activeMessages.length, markThreadRead]);

  // Reset transient per-chat states when switching peer
  useEffect(() => {
    setReplyingToMsg(null);
    setEditingMsg(null);
    setEmojiPickerOpen(false);
    setPeerMenuOpen(false);
    setContextMenu(null);
    wasAtBottomRef.current = true;
  }, [activeFriend?.watcherId]);

  // Dismiss context menu on outside click / Escape
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  // Smart auto-scroll to bottom on new messages when pinned
  useLayoutEffect(() => {
    const el = feedRef.current;
    if (!el) return;
    if (wasAtBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeMessages.length, activeFriend?.watcherId, isPeerTyping]);

  const handleCopyMyHandle = () => {
    if (!myHandle) return;
    void navigator.clipboard?.writeText(myHandle);
    playSoundCue("dmSent");
    setCopiedHandle(true);
    setTimeout(() => setCopiedHandle(false), 1800);
  };

  const handleRotateTag = async () => {
    if (rotateBusy) return;
    setRotateBusy(true);
    const ok = await rotateMyHandle();
    setRotateBusy(false);
    setConfirmRotate(false);
    if (ok) {
      playSoundCue("dmSent");
    } else {
      setAddFeedback({ ok: false, text: "Could not reset tag — check your connection." });
    }
  };

  const handleRespondRequest = async (
    fromWatcherId: string,
    action: "accept" | "decline" | "block",
  ) => {
    if (reqBusyId) return;
    setReqBusyId(fromWatcherId);
    const ok = await respondFriendRequest(fromWatcherId, action);
    setReqBusyId(null);
    if (!ok) {
      useNotificationStore
        .getState()
        .push(
          "warn",
          action === "accept"
            ? "Could not accept friend request — check your connection or friend limit."
            : "Could not update friend request — check your connection.",
        );
    }
  };

  const handleSubmitAddCode = async () => {
    if (addBusy) return;
    const trimmed = addInput.trim();
    if (!trimmed) return;
    setAddBusy(true);
    setAddFeedback(null);
    const res = await sendFriendRequest({ code: trimmed });
    setAddBusy(false);
    if (res.ok) {
      setAddInput("");
      setAddFeedback({ ok: true, text: "Friend request sent!" });
    } else {
      setAddFeedback({ ok: false, text: mapFriendErrorReason(res.reason) });
    }
  };

  const handleSendComposer = () => {
    if (!activeFriend) return;
    const text = activeDraft.trim();
    if (!text) return;

    if (editingMsg) {
      const ok = editDirectMessage(activeFriend.watcherId, editingMsg.id, text);
      if (ok) {
        setEditingMsg(null);
        setDraftsByPeer((prev) => ({ ...prev, [activeFriend.watcherId]: "" }));
      }
      return;
    }

    void sendDirectMessage(activeFriend.watcherId, text, replyingToMsg?.id).then((ok) => {
      if (ok) {
        setDraftsByPeer((prev) => ({ ...prev, [activeFriend.watcherId]: "" }));
        setReplyingToMsg(null);
        setEmojiPickerOpen(false);
        wasAtBottomRef.current = true;
      }
    });
  };

  const handleComposerChange = (value: string) => {
    if (!activeFriend) return;
    setDraftsByPeer((prev) => ({ ...prev, [activeFriend.watcherId]: value }));
    const now = Date.now();
    if (value.trim() && !editingMsg && now - lastTypingPingRef.current > 2400) {
      lastTypingPingRef.current = now;
      notifyTyping(activeFriend.watcherId);
    }
  };

  const handleInsertEmoji = (emoji: string) => {
    if (!activeFriend) return;
    pushRecentEmoji(emoji);
    const input = composerRef.current;
    const current = draftsByPeer[activeFriend.watcherId] ?? "";
    const start = input?.selectionStart ?? current.length;
    const end = input?.selectionEnd ?? current.length;
    const next = `${current.slice(0, start)}${emoji}${current.slice(end)}`;
    const nextCaret = start + emoji.length;
    handleComposerChange(next);
    requestAnimationFrame(() => {
      if (!composerRef.current) return;
      composerRef.current.focus({ preventScroll: true });
      composerRef.current.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendComposer();
    } else if (e.key === "Escape") {
      if (editingMsg) {
        e.stopPropagation();
        setEditingMsg(null);
        if (activeFriend) {
          setDraftsByPeer((prev) => ({ ...prev, [activeFriend.watcherId]: "" }));
        }
      } else if (replyingToMsg) {
        e.stopPropagation();
        setReplyingToMsg(null);
      }
    }
  };

  const scrollToMsg = (id: string) => {
    const el = msgRefs.current[id];
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setPulsingMsgId(id);
    setTimeout(() => setPulsingMsgId((prev) => (prev === id ? null : prev)), 1300);
  };

  const handleStartEdit = (msg: DirectMessageEntry) => {
    if (!activeFriend || !msg.isSelf || msg.kind !== "text") return;
    setReplyingToMsg(null);
    setEditingMsg(msg);
    setDraftsByPeer((prev) => ({ ...prev, [activeFriend.watcherId]: msg.text }));
    setContextMenu(null);
    setTimeout(() => composerRef.current?.focus(), 20);
  };

  const privacyMeta = PRIVACY_LABELS[presencePrivacy];

  // ── CHAT VIEW (activeFriend selected) ──────────────────────────────────
  if (activeFriend) {
    const peerAvatar = resolvePeerAvatarId(
      activeFriend.username,
      undefined,
      undefined,
      undefined,
      activeFriend.avatarId,
    );
    const subtitle = activeFriend.online
      ? activeFriend.inRoom
        ? activeFriend.mediaLabel
          ? `Watching ${activeFriend.mediaLabel}`
          : "In a party"
        : "Online"
      : formatLastSeenShort(activeFriend.lastSeenAt);

    return (
      <div
        key={`chat-${activeFriend.watcherId}`}
        className="flex-1 min-h-0 flex flex-col relative ep-pane-push-in"
      >
        {/* Chat Header (zero dividing line) */}
        <header className="px-3.5 pt-2.5 pb-2 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => openChat(null)}
              aria-label="Back to friends"
              className="ep-bar-icon-btn h-7 w-7 rounded-full bg-white/[0.05] hover:bg-white/[0.1] flex items-center justify-center text-secondary hover:text-white cursor-pointer shrink-0"
            >
              <AppChevronIcon size={13} direction="left" />
            </button>
            <FriendAvatar
              avatarId={peerAvatar}
              size={30}
              online={activeFriend.online}
              inRoom={activeFriend.inRoom}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span dir="auto" className="text-[13px] font-semibold text-white truncate">
                  {activeFriend.username}
                </span>
              </div>
              <div className="text-[11px] text-secondary truncate leading-tight">{subtitle}</div>
            </div>
          </div>

          <div ref={peerMenuRef} className="flex items-center gap-1 shrink-0 relative">
            {/* Contextual Action: Ask to join 👋 if peer is in room, else Invite if we are in room */}
            {activeFriend.online && activeFriend.inRoom && (
              <button
                type="button"
                disabled={activeKnockCooldownMs > 0}
                onClick={() => {
                  if (sendKnock(activeFriend.watcherId)) {
                    setKnockNowMs(Date.now());
                  }
                }}
                className="ep-glass-pill ep-press h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium text-white cursor-pointer disabled:opacity-60"
                title={
                  activeKnockCooldownMs > 0
                    ? `Wait ${Math.ceil(activeKnockCooldownMs / 1000)}s`
                    : `Ask ${activeFriend.username} to invite you`
                }
              >
                <AppHandWaveKnockIcon size={12} className="text-accent-bright" />
                <span>
                  {activeKnockCooldownMs > 0
                    ? `Knocked (${Math.ceil(activeKnockCooldownMs / 1000)}s)`
                    : "Ask to join"}
                </span>
              </button>
            )}

            {inActiveRoom && (!activeFriend.inRoom || !activeFriend.online) && (
              <button
                type="button"
                onClick={() => {
                  void sendPartyInviteInDm(activeFriend.watcherId).then((ok) => {
                    if (ok) {
                      setInviteSentPeerId(activeFriend.watcherId);
                      setTimeout(
                        () =>
                          setInviteSentPeerId((prev) =>
                            prev === activeFriend.watcherId ? null : prev,
                          ),
                        2000,
                      );
                    }
                  });
                }}
                className="ep-glass-pill ep-press h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium text-white cursor-pointer"
              >
                <AppWatchInviteTicketIcon size={12} className="text-accent-bright" />
                <span>{inviteSentPeerId === activeFriend.watcherId ? "Sent ✓" : "Invite"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setPeerMenuOpen((v) => !v)}
              aria-label="Friend actions"
              className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer"
            >
              <AppMoreHorizontalIcon size={14} />
            </button>

            {peerMenuPresence.mounted && (
              <div
                className={`ep-glass-submenu ${
                  peerMenuPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
                } absolute right-0 top-9 z-40 w-44 rounded-2xl p-1.5 shadow-xl`}
              >
                {inActiveRoom && activeFriend.online && activeFriend.inRoom && (
                  <button
                    type="button"
                    onClick={() => {
                      setPeerMenuOpen(false);
                      void sendPartyInviteInDm(activeFriend.watcherId);
                    }}
                    className="w-full px-2.5 py-2 rounded-xl text-left text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                  >
                    <AppWatchInviteTicketIcon size={13} className="text-accent-bright" />
                    <span>Invite to my room</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPeerMenuOpen(false);
                    void removeOrBlockFriend(activeFriend.watcherId, false);
                  }}
                  className="w-full px-2.5 py-2 rounded-xl text-left text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                >
                  <AppTrashIcon size={13} className="text-muted" />
                  <span>Remove friend</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPeerMenuOpen(false);
                    void removeOrBlockFriend(activeFriend.watcherId, true);
                  }}
                  className="w-full px-2.5 py-2 rounded-xl text-left text-[12px] text-bad hover:bg-bad/10 flex items-center gap-2 cursor-pointer"
                >
                  <AppShieldBlockIcon size={13} />
                  <span>Block user</span>
                </button>
              </div>
            )}
          </div>
        </header>

        {/* Messages Feed */}
        <div
          ref={feedRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            wasAtBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
          className="ep-chat-feed-mask flex-1 min-h-0 overflow-y-auto px-3.5 pt-2 pb-2"
        >
          {activeThread?.hasMore && (
            <div className="text-center pb-2">
              <button
                type="button"
                disabled={activeThread.loadingMore}
                onClick={() => void loadOlderMessages(activeFriend.watcherId)}
                className="ep-bar-pill h-6.5 px-3 rounded-full text-[11px] text-secondary hover:text-white cursor-pointer disabled:opacity-50"
              >
                {activeThread.loadingMore ? "Loading…" : "Load earlier messages"}
              </button>
            </div>
          )}

          {activeMessages.length === 0 ? (
            <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center px-6 py-8">
              <FriendAvatar
                avatarId={peerAvatar}
                size={46}
                online={activeFriend.online}
                inRoom={activeFriend.inRoom}
              />
              <p className="text-[13px] font-medium text-white/90 mt-3">
                Say hi to {activeFriend.username}
              </p>
              <p className="text-[11.5px] text-muted mt-1 max-w-[220px]">
                Direct messages are private and synced across your sessions.
              </p>
            </div>
          ) : (
            activeMessages.map((msg, idx) => {
              const prev = idx > 0 ? activeMessages[idx - 1] : null;

              const showTimeDivider = !prev || msg.timestampMs - prev.timestampMs > 5 * 60_000;
              const showUnreadDivider = activeFirstUnreadId === msg.id;

              const groupPos = computeMessageGroupPosition(activeMessages as never, idx);

              const prevHasBottom =
                prev &&
                (Object.values(prev.reactions || {}).some((u) => u.length > 0) ||
                  prev.id === latestSelfMsgId);
              const spacerTop =
                idx === 0
                  ? ""
                  : groupPos === "solo" || groupPos === "first"
                    ? "mt-3"
                    : prevHasBottom
                      ? "mt-2.5"
                      : "mt-0.5";

              const replyParent = msg.replyToId
                ? activeMessages.find((m) => m.id === msg.replyToId) ?? null
                : null;
              const reactionEntries = Object.entries(msg.reactions || {}).filter(
                ([, users]) => users.length > 0,
              );
              const isJumboEmoji =
                msg.kind === "text" &&
                !replyParent &&
                !msg.editedAtMs &&
                isPureEmojiMessage(msg.text);
              const isTicketCurrentRoom =
                Boolean(currentRoomId && msg.invite) &&
                buildRecentRoomId(
                  msg.invite!.roomName,
                  msg.invite!.serverHost || CLOUD_ENDPOINT,
                  Boolean(msg.invite!.literalRoom),
                ) === currentRoomId;

              const isLastSelf = msg.isSelf && msg.id === latestSelfMsgId;
              const isPeerSeen =
                msg.delivery === "read" ||
                (Boolean(activeFriend.peerReadUpToTs) &&
                  activeFriend.peerReadUpToTs >= msg.timestampMs &&
                  msg.delivery !== "sending" &&
                  msg.delivery !== "failed");

              return (
                <div key={msg.id}>
                  {showUnreadDivider && (
                    <div className="my-2.5 flex items-center gap-2 select-none">
                      <span className="h-px flex-1 bg-accent/35" />
                      <span className="px-2 py-0.5 rounded-full bg-accent/20 text-[10px] font-semibold uppercase tracking-wider text-accent-bright">
                        New
                      </span>
                      <span className="h-px flex-1 bg-accent/35" />
                    </div>
                  )}

                  {showTimeDivider && !showUnreadDivider && (
                    <div className="my-2 text-center select-none">
                      <span className="px-2 py-0.5 text-[10.5px] font-medium text-muted/75 num">
                        {formatChatClock(msg.timestampMs)}
                      </span>
                    </div>
                  )}

                  <div
                    ref={(el) => {
                      msgRefs.current[msg.id] = el;
                    }}
                    className={`group/msg relative flex flex-col ${spacerTop} ${
                      msg.isSelf ? "items-end ep-chat-msg-in-right" : "items-start ep-chat-msg-in-left"
                    }`}
                  >
                    {/* Reply quote */}
                    {replyParent && (
                      <button
                        type="button"
                        onClick={() => scrollToMsg(replyParent.id)}
                        className={`mb-1 max-w-[82%] px-2.5 py-1 rounded-xl bg-white/[0.05] hover:bg-white/[0.09] text-left text-[11px] text-secondary truncate cursor-pointer flex items-center gap-1.5 ${
                          msg.isSelf ? "self-end" : "self-start"
                        }`}
                      >
                        <PlayerReplyIcon size={10} className="text-accent-bright shrink-0" />
                        <span className="font-medium text-white/80 shrink-0">
                          {replyParent.isSelf ? "You" : activeFriend.username}:
                        </span>
                        <span className="truncate">{replyParent.text}</span>
                      </button>
                    )}

                    <div
                      className={`relative max-w-[84%] ${msg.isSelf ? "self-end" : "self-start"}`}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setContextMenu({ x: e.clientX, y: e.clientY, msg });
                      }}
                    >
                      {/* Hover Quick Actions Pill (with pb-2 hover-bridge so cursor never drops hover) */}
                      <div
                        className={`opacity-0 group-hover/msg:opacity-100 pointer-events-none group-hover/msg:pointer-events-auto transition-opacity duration-150 delay-100 group-hover/msg:delay-0 absolute -top-8 pb-2 ${
                          msg.isSelf ? "right-0" : "left-0"
                        } z-20`}
                      >
                      <div className="ep-chat-hover-pill h-7 px-1.5 rounded-full flex items-center gap-0.5">
                        {chatQuickReactions.slice(0, 3).map((em) => (
                          <button
                            key={em}
                            type="button"
                            onClick={() => toggleDmReaction(activeFriend.watcherId, msg.id, em)}
                            className="h-5 w-5 rounded-full hover:bg-white/[0.12] text-[11.5px] flex items-center justify-center cursor-pointer"
                          >
                            {em}
                          </button>
                        ))}
                        <button
                          type="button"
                          aria-label="Reply"
                          onClick={() => {
                            setEditingMsg(null);
                            setReplyingToMsg(msg);
                            composerRef.current?.focus();
                          }}
                          className="h-5 w-5 rounded-full hover:bg-white/[0.12] text-secondary hover:text-white flex items-center justify-center cursor-pointer"
                        >
                          <PlayerReplyIcon size={11} />
                        </button>
                        {msg.isSelf && msg.kind === "text" && (
                          <button
                            type="button"
                            aria-label="Edit"
                            onClick={() => handleStartEdit(msg)}
                            className="h-5 w-5 rounded-full hover:bg-white/[0.12] text-secondary hover:text-white flex items-center justify-center cursor-pointer"
                          >
                            <AppEditIcon size={11} />
                          </button>
                        )}
                        {msg.isSelf && (
                          <button
                            type="button"
                            aria-label="Delete"
                            onClick={() => deleteDirectMessage(activeFriend.watcherId, msg.id)}
                            className="h-5 w-5 rounded-full hover:bg-bad/20 text-secondary hover:text-bad flex items-center justify-center cursor-pointer"
                          >
                            <AppTrashIcon size={11} />
                          </button>
                        )}
                      </div>
                      </div>

                      {msg.kind === "partyInvite" && msg.invite ? (
                        <div className="ep-dm-party-ticket rounded-2xl p-3 min-w-[216px]">
                          <div className="flex items-center gap-2 text-[11px] font-medium text-accent-bright">
                            <AppWatchInviteTicketIcon size={13} />
                            <span>Watch Party Invite</span>
                          </div>
                          {msg.invite.mediaTitle && (
                            <p dir="auto" className="text-[12.5px] font-semibold text-white mt-1.5 truncate">
                              {msg.invite.mediaTitle}
                            </p>
                          )}
                          <div className="mt-2.5 flex items-center justify-between gap-2">
                            <span className="text-[11px] font-mono text-secondary truncate">
                              #{msg.invite.roomName}
                            </span>
                            {isTicketCurrentRoom ? (
                              <span className="h-7 px-3 rounded-full bg-white/[0.06] text-[11px] text-muted inline-flex items-center">
                                Joined
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void acceptDmPartyInvite(msg.invite!, msg.id)}
                                className="ep-glass-primary-pill ep-press h-7 px-3.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer"
                              >
                                <AppCheckIcon size={11} />
                                <span>Join Room</span>
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div
                          title={`${formatChatClock(msg.timestampMs)} · Double-click to ❤️`}
                          onDoubleClick={(e) => {
                            if ((e.target as HTMLElement).closest("button")) return;
                            toggleDmReaction(activeFriend.watcherId, msg.id, "❤️");
                          }}
                          dir="auto"
                          className={`max-w-full min-w-0 break-words whitespace-pre-wrap select-text ${
                            isJumboEmoji
                              ? `px-1 py-0.5 text-[32px] leading-[1.15] ep-chat-jumbo-in cursor-default ${
                                  pulsingMsgId === msg.id ? "ep-chat-target-pulse rounded-xl" : ""
                                }`
                              : `px-3.5 pt-2 ${
                                  reactionEntries.length > 0 ? "pb-3" : "pb-2"
                                } text-[13px] leading-[1.46] ${getBubbleRadiusClass(
                                  msg.isSelf,
                                  groupPos,
                                )} ${
                                  msg.isSelf
                                    ? "ep-chat-bubble-out text-white"
                                    : "ep-chat-bubble-in text-primary"
                                } ${pulsingMsgId === msg.id ? "ep-chat-target-pulse" : ""}`
                          }`}
                        >
                          <DmMessageTokens
                            text={msg.text}
                            revealedSpoilers={revealedSpoilers}
                            onRevealSpoiler={(k) =>
                              setRevealedSpoilers((prev) => ({ ...prev, [k]: !prev[k] }))
                            }
                          />
                        </div>
                      )}
                    </div>

                    <DmReactionBadge
                      entries={reactionEntries}
                      isSelf={msg.isSelf}
                      isJumboEmoji={isJumboEmoji}
                      onToggle={(em) => toggleDmReaction(activeFriend.watcherId, msg.id, em)}
                    />

                    {/* Edited / Delivery / Seen receipt */}
                    {(msg.editedAtMs || isLastSelf) && (
                      <div
                        className={`mt-0.5 flex items-center gap-1.5 text-[10px] text-muted select-none ${
                          msg.isSelf ? "justify-end pr-0.5" : "justify-start pl-0.5"
                        }`}
                      >
                        {msg.editedAtMs && <span>Edited</span>}
                        {isLastSelf && (
                          <>
                            {msg.delivery === "sending" && <span>Sending…</span>}
                            {msg.delivery === "failed" && (
                              <span className="text-bad">Failed to send</span>
                            )}
                            {msg.delivery !== "sending" &&
                              msg.delivery !== "failed" &&
                              (isPeerSeen ? (
                                <span className="inline-flex items-center gap-1 text-accent-bright/90">
                                  <ProfileAvatar avatarId={peerAvatar} size={13} />
                                  <span>Seen by {activeFriend.username}</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1">
                                  <PlayerMessageReceiptIcon size={10} />
                                  <span>Delivered</span>
                                </span>
                              ))}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {isPeerTyping && (
            <div className="mt-2.5 flex items-center gap-2 text-[11px] text-secondary">
              <div className="ep-chat-bubble-in rounded-full px-3 py-1.5 inline-flex items-center gap-1">
                <span className="ep-typing-dot h-1.5 w-1.5 rounded-full bg-white/70" />
                <span
                  className="ep-typing-dot h-1.5 w-1.5 rounded-full bg-white/70"
                  style={{ animationDelay: "150ms" }}
                />
                <span
                  className="ep-typing-dot h-1.5 w-1.5 rounded-full bg-white/70"
                  style={{ animationDelay: "300ms" }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Composer */}
        <div ref={emojiMenuRef} className="px-3.5 pb-3 pt-1 shrink-0 relative">
          <AnimatedCollapse open={Boolean(replyingToMsg || editingMsg)} variant="liquid" durationMs={240}>
            <div className="mb-1.5 px-3 py-1.5 rounded-xl bg-white/[0.06] flex items-center justify-between gap-2 text-[11.5px]">
              <div className="min-w-0 flex items-center gap-1.5">
                {editingMsg ? (
                  <>
                    <AppEditIcon size={11} className="text-accent-bright shrink-0" />
                    <span className="text-accent-bright font-medium shrink-0">Editing:</span>
                    <span className="text-secondary truncate">{editingMsg.text}</span>
                  </>
                ) : replyingToMsg ? (
                  <>
                    <PlayerReplyIcon size={11} className="text-accent-bright shrink-0" />
                    <span className="text-accent-bright font-medium shrink-0">
                      {replyingToMsg.isSelf ? "You" : activeFriend.username}:
                    </span>
                    <span className="text-secondary truncate">{replyingToMsg.text}</span>
                  </>
                ) : null}
              </div>
              <button
                type="button"
                aria-label="Cancel"
                onClick={() => {
                  setEditingMsg(null);
                  setReplyingToMsg(null);
                  if (editingMsg && activeFriend) {
                    setDraftsByPeer((prev) => ({ ...prev, [activeFriend.watcherId]: "" }));
                  }
                }}
                className="text-muted hover:text-white cursor-pointer shrink-0"
              >
                <AppCloseIcon size={10} />
              </button>
            </div>
          </AnimatedCollapse>

          {emojiPresence.mounted && (
            <div
              className={`ep-glass-submenu ${
                emojiPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
              } absolute bottom-14 left-3.5 right-3.5 z-30 p-2.5 rounded-2xl shadow-xl`}
            >
              <EmojiPickerTray
                onSelectEmoji={handleInsertEmoji}
                categoryAriaLabel="Friend chat emoji category"
                searchInputId="dm-emoji-search"
                searchInputName="dmEmojiSearch"
              />
            </div>
          )}

          <div className="ep-chat-composer-surface h-10 rounded-full px-2 flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Emojis"
              onClick={() => setEmojiPickerOpen((v) => !v)}
              className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer shrink-0"
            >
              <PlayerSmileIcon size={15} />
            </button>
            <input
              ref={composerRef}
              type="text"
              dir="auto"
              value={activeDraft}
              onChange={(e) => handleComposerChange(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder={`Message ${activeFriend.username}…`}
              aria-label={`Message ${activeFriend.username}`}
              className="flex-1 min-w-0 bg-transparent text-[12.5px] text-white placeholder:text-muted/75 focus:outline-none"
            />
            <button
              type="button"
              disabled={!activeDraft.trim()}
              onClick={handleSendComposer}
              aria-label="Send message"
              className="ep-glass-primary-pill ep-press h-7 w-7 rounded-full flex items-center justify-center text-white disabled:opacity-40 cursor-pointer shrink-0"
            >
              <PlayerSendIcon size={12} />
            </button>
          </div>
        </div>

        {/* Right-click context menu */}
        {contextMenu &&
          createPortal(
            <div
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                left: Math.min(contextMenu.x, window.innerWidth - 190),
                top: Math.min(contextMenu.y, window.innerHeight - 210),
              }}
              className="ep-glass-submenu anim-pop-in fixed z-[100] w-44 rounded-2xl p-1.5 shadow-2xl"
            >
              <div className="flex items-center justify-between px-1.5 py-1">
                {chatQuickReactions.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => {
                      toggleDmReaction(activeFriend.watcherId, contextMenu.msg.id, em);
                      setContextMenu(null);
                    }}
                    className="h-6 w-6 rounded-full hover:bg-white/[0.12] text-[13px] flex items-center justify-center cursor-pointer"
                  >
                    {em}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingMsg(null);
                  setReplyingToMsg(contextMenu.msg);
                  setContextMenu(null);
                  composerRef.current?.focus();
                }}
                className="w-full px-2.5 py-1.5 rounded-xl text-left text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
              >
                <PlayerReplyIcon size={12} />
                <span>Reply</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(contextMenu.msg.text);
                  setContextMenu(null);
                }}
                className="w-full px-2.5 py-1.5 rounded-xl text-left text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
              >
                <PartyCopyIcon size={12} />
                <span>Copy text</span>
              </button>
              {contextMenu.msg.isSelf && contextMenu.msg.kind === "text" && (
                <button
                  type="button"
                  onClick={() => handleStartEdit(contextMenu.msg)}
                  className="w-full px-2.5 py-1.5 rounded-xl text-left text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                >
                  <AppEditIcon size={12} />
                  <span>Edit message</span>
                </button>
              )}
              {contextMenu.msg.isSelf && (
                <button
                  type="button"
                  onClick={() => {
                    deleteDirectMessage(activeFriend.watcherId, contextMenu.msg.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl text-left text-[12px] text-bad hover:bg-bad/10 flex items-center gap-2 cursor-pointer"
                >
                  <AppTrashIcon size={12} />
                  <span>Delete message</span>
                </button>
              )}
            </div>,
            document.body,
          )}
      </div>
    );
  }

  // ── FRIENDS HUB VIEW ───────────────────────────────────────────────────
  return (
    <div key="friends-hub" className="flex-1 min-h-0 flex flex-col relative ep-pane-pop-in">
      {/* Header (shown in standalone HomeScreen dock; in WatchRoom, ChatSidebar hosts the top switcher) */}
      <header className="px-4 pt-2.5 pb-2 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {standalone && (
            <h2 className="text-[14px] font-semibold text-white tracking-tight">Friends</h2>
          )}
          {onlineCount > 0 && (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-secondary num">
              <span className="h-1.5 w-1.5 rounded-full bg-ok shrink-0" />
              <span>{onlineCount} online</span>
            </span>
          )}
        </div>

        <div ref={quietMenuRef} className="flex items-center gap-1 shrink-0 relative">
          <GlassHoverTip label={addExpanded ? "Close add friend" : "Add friend"}>
            <button
              type="button"
              onClick={() => {
                const next = !addExpanded;
                setAddExpanded(next);
                setAddFeedback(null);
                setConfirmRotate(false);
                if (next) {
                  requestAnimationFrame(() => addInputRef.current?.focus({ preventScroll: true }));
                }
              }}
              aria-label="Add friend"
              className={`ep-press h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium transition-all cursor-pointer ${
                addExpanded
                  ? "ep-glass-primary-pill text-white"
                  : "ep-bar-pill text-secondary hover:text-white"
              }`}
            >
              <AppUserAddIcon size={12} />
              <span>Add</span>
            </button>
          </GlassHoverTip>

          <GlassHoverTip label={dmMuted ? "Sound muted" : "Sound & quiet options"}>
            <button
              type="button"
              onClick={() => setQuietMenuOpen((v) => !v)}
              aria-label="Notification preferences"
              className={`ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center cursor-pointer ${
                dmMuted || quietWhilePlaying ? "text-warn" : "text-secondary hover:text-white"
              }`}
            >
              <AppBellStatusIcon size={13} muted={dmMuted} />
            </button>
          </GlassHoverTip>

          {standalone && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close friends panel"
              className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer"
            >
              <AppCloseIcon size={11} />
            </button>
          )}

          {quietPresence.mounted && (
            <div
              className={`ep-glass-submenu ${
                quietPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
              } absolute right-0 top-9 z-40 w-56 rounded-2xl p-2 shadow-xl space-y-1`}
            >
              <button
                type="button"
                onClick={() => setQuietWhilePlaying(!quietWhilePlaying)}
                className="w-full px-2.5 py-2 rounded-xl text-left hover:bg-white/[0.06] flex items-center justify-between gap-2 cursor-pointer"
              >
                <div>
                  <div className="text-[12px] font-medium text-white">Quiet while playing</div>
                  <div className="text-[10.5px] text-muted">Keep movie audio clean</div>
                </div>
                <span
                  className={`h-4 w-7 rounded-full p-0.5 flex items-center ${
                    quietWhilePlaying ? "bg-accent justify-end" : "bg-white/15 justify-start"
                  }`}
                >
                  <span className="h-3 w-3 rounded-full bg-white" />
                </span>
              </button>
              <button
                type="button"
                onClick={() => setDmMuted(!dmMuted)}
                className="w-full px-2.5 py-2 rounded-xl text-left hover:bg-white/[0.06] flex items-center justify-between gap-2 cursor-pointer"
              >
                <div>
                  <div className="text-[12px] font-medium text-white">Mute DM chimes</div>
                  <div className="text-[10.5px] text-muted">Silence all DM sounds</div>
                </div>
                <span
                  className={`h-4 w-7 rounded-full p-0.5 flex items-center ${
                    dmMuted ? "bg-warn justify-end" : "bg-white/15 justify-start"
                  }`}
                >
                  <span className="h-3 w-3 rounded-full bg-white" />
                </span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Scrollable Body (zero dividing lines, zero collapse-unmount margin snap) */}
      <div className="ep-chat-feed-mask flex-1 min-h-0 overflow-y-auto px-3.5 py-2 flex flex-col">
        {presenceConnectionState === "offline" && (
          <div className="mb-2.5 rounded-xl bg-warn/10 border border-warn/20 px-3 py-2 flex items-center gap-2 text-[11.5px] text-warn">
            <span className="h-2 w-2 rounded-full bg-warn shrink-0 animate-pulse" />
            <span>Offline — reconnecting to Friends &amp; DMs…</span>
          </div>
        )}
        {/* Inline Collapsible Add Friend Capsule */}
        <AnimatedCollapse open={addExpanded} durationMs={190}>
          <div className="pb-3 space-y-1.5">
            <div className="ep-add-capsule h-10 rounded-full pl-3.5 pr-1.5 flex items-center gap-2">
              <AppUserAddIcon size={13} className="text-secondary shrink-0" />
              <input
                ref={addInputRef}
                type="text"
                value={addInput}
                onChange={(e) => setAddInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSubmitAddCode();
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    setAddExpanded(false);
                  }
                }}
                placeholder="Friend's Name#1234 (e.g. Mina#4821)"
                aria-label="Friend tag"
                className="flex-1 min-w-0 bg-transparent border-0 outline-none focus:outline-none focus:ring-0 text-[12.5px] text-white placeholder:text-muted/70"
              />
              <button
                type="button"
                disabled={addBusy || !addInput.trim()}
                onClick={() => void handleSubmitAddCode()}
                className={`ep-press h-7 px-3.5 rounded-full text-[11px] font-semibold shrink-0 ${
                  addInput.trim()
                    ? "ep-glass-primary-pill text-white cursor-pointer"
                    : "bg-white/[0.08] text-muted cursor-default"
                }`}
              >
                {addBusy ? "…" : "Send"}
              </button>
            </div>

            <div className="px-2 flex items-center justify-between gap-2 text-[11px]">
              {addFeedback ? (
                <span className={addFeedback.ok ? "text-ok font-medium" : "text-bad"}>
                  {addFeedback.text}
                </span>
              ) : (
                <span className="text-muted">Case-insensitive · Name#1234</span>
              )}

              {parsedMyHandle && (
                confirmRotate ? (
                  <button
                    type="button"
                    disabled={rotateBusy}
                    onClick={() => void handleRotateTag()}
                    className="text-warn hover:text-white font-medium cursor-pointer shrink-0"
                  >
                    {rotateBusy ? "Resetting…" : "Confirm reset?"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmRotate(true)}
                    className="text-muted hover:text-white cursor-pointer shrink-0"
                  >
                    Reset #{parsedMyHandle.tag}
                  </button>
                )
              )}
            </div>
          </div>
        </AnimatedCollapse>

        {/* Incoming Requests (distinct soft glass group, pixel-aligned with Friends & Watched together) */}
        <AnimatedCollapse
          open={incomingRequests.length > 0}
          variant="liquid"
          durationMs={260}
          innerClassName="pb-3"
        >
          <section className="rounded-2xl bg-white/[0.035] p-1.5 space-y-1">
            <div className="px-1.5 pt-1 flex items-center justify-between text-[11px] font-medium text-muted">
              <span>Requests</span>
              <span className="num text-accent-bright">{incomingRequests.length}</span>
            </div>
            {incomingRequests.map((req) => (
              <div
                key={req.fromWatcherId}
                className="group ep-friend-row ep-friend-row-in rounded-xl px-1 py-1.5 flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <FriendAvatar
                    avatarId={resolvePeerAvatarId(
                      req.fromUsername,
                      undefined,
                      undefined,
                      undefined,
                      req.fromAvatarId,
                    )}
                    size={34}
                  />
                  <span dir="auto" className="text-[12.5px] font-medium text-white truncate">
                    {req.fromUsername}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={reqBusyId === req.fromWatcherId}
                    aria-label={`Block ${req.fromUsername}`}
                    title="Block user"
                    onClick={() => void handleRespondRequest(req.fromWatcherId, "block")}
                    className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 flex ep-bar-icon-btn ep-press h-7 w-7 rounded-full items-center justify-center text-muted hover:text-bad cursor-pointer disabled:opacity-50"
                  >
                    <AppShieldBlockIcon size={11} />
                  </button>
                  <button
                    type="button"
                    disabled={reqBusyId === req.fromWatcherId}
                    aria-label={`Decline ${req.fromUsername}`}
                    title="Decline"
                    onClick={() => void handleRespondRequest(req.fromWatcherId, "decline")}
                    className="ep-bar-icon-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer disabled:opacity-50"
                  >
                    <AppCloseIcon size={10} />
                  </button>
                  <button
                    type="button"
                    disabled={reqBusyId === req.fromWatcherId}
                    onClick={() => void handleRespondRequest(req.fromWatcherId, "accept")}
                    className="ep-glass-pill ep-press h-7 px-3 rounded-full text-[11px] font-medium text-white cursor-pointer disabled:opacity-50"
                  >
                    {reqBusyId === req.fromWatcherId ? "…" : "Accept"}
                  </button>
                </div>
              </div>
            ))}
          </section>
        </AnimatedCollapse>

        {/* Friends List */}
        {sortedFriends.length === 0 ? (
          <div className="py-10 px-4 text-center space-y-2">
            <p className="text-[13px] font-medium text-white/90">No friends added yet</p>
            <p className="text-[11.5px] text-muted">
              Share your{" "}
              <span className="font-mono text-white/80">{myHandle || "Name#1234"}</span> tag or click
              Add above.
            </p>
          </div>
        ) : (
          <section className="space-y-1">
            {incomingRequests.length > 0 && (
              <div className="px-2.5 pb-0.5 text-[11px] font-medium text-muted">Friends</div>
            )}
            {sortedFriends.map((f) => {
              const av = resolvePeerAvatarId(
                f.username,
                undefined,
                undefined,
                undefined,
                f.avatarId,
              );
              const subLine = f.lastMessagePreview
                ? f.lastMessagePreview
                : f.online
                  ? f.inRoom
                    ? f.mediaLabel
                      ? `Watching ${f.mediaLabel}`
                      : "In a party"
                    : "Online"
                  : formatLastSeenShort(f.lastSeenAt);

              return (
                <div
                  key={f.watcherId}
                  className="group ep-friend-row ep-friend-row-in rounded-2xl px-2.5 py-2 flex items-center justify-between gap-2.5"
                >
                  <button
                    type="button"
                    onClick={() => openChat(f.watcherId)}
                    className="flex-1 flex items-center gap-2.5 min-w-0 text-left cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-soft/60 rounded-xl"
                  >
                    <FriendAvatar
                      avatarId={av}
                      size={34}
                      online={f.online}
                      inRoom={f.inRoom}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span dir="auto" className="text-[13px] font-medium text-white truncate">
                          {f.username}
                        </span>
                        {f.inRoom && f.online && (
                          <span className="h-1.5 w-1.5 rounded-full bg-accent-bright shrink-0" />
                        )}
                      </div>
                      <div
                        dir="auto"
                        className={`text-[11.5px] truncate ${
                          f.unreadCount > 0 ? "text-white/90 font-medium" : "text-secondary"
                        }`}
                      >
                        {subLine}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {f.online && f.inRoom && (
                      <GlassHoverTip label="Ask to join">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (sendKnock(f.watcherId)) setKnockNowMs(Date.now());
                          }}
                          aria-label={`Ask ${f.username} to join`}
                          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-accent-bright hover:bg-white/[0.1] cursor-pointer"
                        >
                          <AppHandWaveKnockIcon size={13} />
                        </button>
                      </GlassHoverTip>
                    )}

                    {inActiveRoom && (!f.inRoom || !f.online) && (
                      <GlassHoverTip label="Invite to room">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void sendPartyInviteInDm(f.watcherId);
                          }}
                          aria-label={`Invite ${f.username}`}
                          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-accent-bright hover:bg-white/[0.1] cursor-pointer"
                        >
                          <AppWatchInviteTicketIcon size={13} />
                        </button>
                      </GlassHoverTip>
                    )}

                    {f.unreadCount > 0 ? (
                      <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-accent text-[10.5px] font-bold text-white inline-flex items-center justify-center num">
                        {f.unreadCount > 99 ? "99+" : f.unreadCount}
                      </span>
                    ) : (
                      f.lastMessageAt > 0 && (
                        <span className="text-[10.5px] text-muted num">
                          {formatCompactTime(f.lastMessageAt)}
                        </span>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        )}

        {/* Watched Together Suggestions */}
        {recentSuggestions.length > 0 && (
          <section className="space-y-1 pt-3">
            <div className="px-2.5 pb-0.5 text-[11px] font-medium text-muted">Watched together</div>
            {recentSuggestions.map((w) => (
              <div
                key={w.watcherId}
                className="rounded-2xl px-2.5 py-2 flex items-center justify-between gap-2.5 hover:bg-white/[0.04] transition-colors duration-150"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <FriendAvatar
                    avatarId={resolvePeerAvatarId(
                      w.username,
                      undefined,
                      undefined,
                      undefined,
                      w.avatarId,
                    )}
                    size={34}
                  />
                  <span dir="auto" className="text-[13px] font-medium text-white/90 truncate">
                    {w.username}
                  </span>
                </div>
                <span
                  className="ep-bar-pill h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-white/55 shrink-0"
                  title="Ask them for their Friend Tag (Name#1234) to add as a friend"
                >
                  <span>In Room</span>
                </span>
              </div>
            ))}
          </section>
        )}

        {/* Blocked Users */}
        {blockedUsers.length > 0 && (
          <section className="space-y-1 pt-1">
            <div className="px-1 text-[11px] font-medium text-muted">Blocked</div>
            {blockedUsers.map((b) => (
              <div
                key={b.watcherId}
                className="rounded-xl px-2 py-1 flex items-center justify-between gap-2"
              >
                <span dir="auto" className="text-[12px] text-secondary truncate">
                  {b.username}
                </span>
                <button
                  type="button"
                  onClick={() => void unblockUser(b.watcherId)}
                  className="ep-bar-pill ep-press h-6.5 px-2.5 rounded-full text-[10.5px] font-medium text-white/85 cursor-pointer shrink-0"
                >
                  Unblock
                </button>
              </div>
            ))}
          </section>
        )}
      </div>

      {/* Zero-border Footer: My Handle + Presence Privacy */}
      <footer ref={privacyMenuRef} className="px-4 pb-3 pt-1 flex items-center justify-between gap-2 shrink-0 relative">
        {parsedMyHandle ? (
          <button
            type="button"
            onClick={handleCopyMyHandle}
            title="Copy your Epilod tag"
            className="ep-bar-pill ep-press h-7.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11.5px] cursor-pointer min-w-0"
          >
            <span className="inline-flex items-center min-w-0">
              <span className="font-medium text-white/90 truncate">{parsedMyHandle.name}</span>
              <span className="font-mono text-accent-bright shrink-0">#{parsedMyHandle.tag}</span>
            </span>
            {copiedHandle ? (
              <AppCheckIcon size={11} className="text-ok shrink-0" />
            ) : (
              <PartyCopyIcon size={11} className="text-muted shrink-0" />
            )}
          </button>
        ) : (
          <span className="text-[11px] text-muted">Connecting…</span>
        )}

        <button
          type="button"
          onClick={() => setPrivacyMenuOpen((v) => !v)}
          className="ep-bar-pill ep-press h-7.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-white/90 cursor-pointer shrink-0"
        >
          <span className={`h-1.5 w-1.5 rounded-full ${privacyMeta.dot}`} />
          <AppEyePrivacyIcon size={12} mode={presencePrivacy} className="text-secondary" />
          <span>{privacyMeta.label}</span>
        </button>

        {privacyPresence.mounted && (
          <div
            className={`ep-glass-submenu ${
              privacyPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
            } absolute right-3.5 bottom-11 z-40 w-60 rounded-2xl p-1.5 shadow-xl space-y-0.5`}
          >
            {(["public", "private", "invisible"] as PresencePrivacyMode[]).map((mode) => {
              const info = PRIVACY_LABELS[mode];
              const active = presencePrivacy === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setPresencePrivacy(mode);
                    setPrivacyMenuOpen(false);
                  }}
                  className={`w-full px-2.5 py-2 rounded-xl text-left flex items-start gap-2.5 cursor-pointer ${
                    active ? "bg-white/[0.09]" : "hover:bg-white/[0.05]"
                  }`}
                >
                  <span className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${info.dot}`} />
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-white flex items-center gap-1.5">
                      <span>{info.label}</span>
                      {active && <AppCheckIcon size={11} className="text-accent-bright" />}
                    </div>
                    <div className="text-[10.5px] text-muted leading-snug">{info.desc}</div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </footer>
    </div>
  );
});

/**
 * HomeScreen's zero-backdrop docked right lounge (pushes main content smoothly).
 */
export const FriendsHomeDock = memo(function FriendsHomeDock() {
  const drawerOpen = useFriendsStore((s) => s.drawerOpen);
  const closeDrawer = useFriendsStore((s) => s.closeDrawer);

  const [width, setWidth] = useState(loadHomeDockWidth);
  const [resizing, setResizing] = useState(false);
  const [entered, setEntered] = useState(false);

  const presence = useAnimatedPresence(drawerOpen, 280);
  const renderOpen = drawerOpen || presence.mounted;

  // Frame-1 width expansion so .ep-chat-dock-slot CSS width/transform transition runs fluidly on open
  useEffect(() => {
    if (!drawerOpen) {
      setEntered(false);
      return;
    }
    const raf = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(raf);
  }, [drawerOpen]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") closeDrawer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen, closeDrawer]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setResizing(true);
    const startX = e.clientX;
    const startW = width;
    let latestW = width;

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(320, Math.min(440, Math.round(startW + (startX - ev.clientX))));
      latestW = next;
      setWidth(next);
    };
    const onUp = () => {
      setResizing(false);
      try {
        localStorage.setItem(HOME_DOCK_WIDTH_KEY, String(latestW));
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  if (!presence.mounted && !drawerOpen) return null;

  const isOpenSlot = drawerOpen && entered && !presence.exiting;

  return (
    <div
      className="ep-chat-dock-slot h-full"
      data-open={isOpenSlot ? "true" : "false"}
      data-resizing={resizing ? "true" : undefined}
      style={{ width: isOpenSlot ? width : 0 }}
    >
      <aside
        aria-label="Friends lounge"
        className={`ep-chat-sidebar ep-chat-dock-panel h-full relative flex flex-col ${
          resizing ? "ep-chat-sidebar-resizing" : ""
        }`}
        style={{
          width,
          paddingTop: "46px",
        }}
      >
        {/* Left-edge drag resize grip */}
        <div
          onPointerDown={startResize}
          className="absolute inset-y-0 left-0 w-2 -ml-1 z-30 cursor-ew-resize group flex items-center justify-center"
          title="Drag to resize"
        >
          <div className="h-10 w-1 rounded-full bg-white/0 group-hover:bg-white/25" />
        </div>

        {renderOpen && <FriendsLoungePanel standalone onClose={closeDrawer} />}
      </aside>
    </div>
  );
});

export const FriendsDrawer = FriendsHomeDock;
