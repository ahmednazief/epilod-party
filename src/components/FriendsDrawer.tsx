import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  computeMessageGroupPosition,
  formatChatClock,
  formatChatDateTime,
  formatChatDayLabel,
  formatChatFullDate,
  formatChatFullDateTime,
  groupMessagesByDay,
  isPureEmojiMessage,
  parseChatTokens,
} from "../lib/chat";
import {
  searchDmHistory,
  type DirectMessageEntry,
} from "../lib/dmHistory";
import { decodeFriendCode, normalizeFriendHandle } from "../lib/presence";
import { readClipboardText } from "../lib/bridge";
import { presenceReconnect } from "../lib/presence";
import { playSoundCue } from "../lib/soundEffects";
import {
  blobToBase64,
  createVoiceLevelSampler,
  resolveSelectedMicConstraint,
  type VoiceLevelSampler,
} from "../lib/voiceNoteUtils";
import { CLOUD_ENDPOINT } from "../lib/syncStatusDisplay";
import { resolveEffectiveUsername } from "../lib/syncController";
import {
  prefersReducedMotion,
  useAnimatedPresence,
  usePresencePayload,
} from "../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../lib/useModalFocusTrap";
import { filterWatchedTogetherSuggestions, formatWatchTogetherDuration } from "../lib/watchTogether";
import { useAppStore } from "../store/useAppStore";
import { requestConfirm } from "../store/useConfirmStore";
import { getLocale, useI18n } from "../i18n";
import {
  formatMessagePreview,
  sortFriendsForDisplay,
  useFriendsStore,
  type FriendItem,
  type PresencePrivacyMode,
} from "../store/useFriendsStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { buildRecentRoomId } from "../store/useRecentRoomsStore";
import { useRecentWatchersStore } from "../store/useRecentWatchersStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVoiceStore } from "../store/useVoiceStore";
import { useWatchTogetherStore } from "../store/useWatchTogetherStore";
import { WatchTogetherCard, WatchTogetherStatsPopover } from "./ui/WatchTogetherCard";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { EmojiPickerTray } from "./ui/EmojiPickerTray";
import { GlassSwitchTrack } from "./ui/GlassSwitch";
import {
  compressImageToWebP,
  DM_IMAGE_MAX_BYTES,
  DM_IMAGE_MAX_DIM,
  saveChatImageToDisk,
} from "../lib/chatImages";
import { DM_MOVIE_STICKERS } from "../lib/dmStickers";
import {
  DmImageBubble,
  DmLinkPreviewCard,
  DmStickerBubble,
  DmVoiceNoteBubble,
} from "./ui/DmMediaBubbles";
import { FriendProfileCardModal, MyQrShareModal } from "./ui/FriendProfileCardModal";
import { WatchSquadsModal } from "./ui/WatchSquadsModal";
import {
  AppBellStatusIcon,
  AppBookmarkStarIcon,
  AppCheckIcon,
  AppChevronIcon,
  AppCloseFriendStarIcon,
  AppCloseIcon,
  AppDownloadIcon,
  AppEditIcon,
  AppExternalLinkSafeIcon,
  AppEyePrivacyIcon,
  AppHandWaveKnockIcon,
  AppAlertIcon,
  AppMarkUnreadIcon,
  AppMoreHorizontalIcon,
  AppMuteFriendIcon,
  AppOfflineSignalIcon,
  AppPinIcon,
  AppPlusIcon,
  AppProfileCategoryIcon,
  AppQrCodeCrystalIcon,
  AppQueuedClockIcon,
  AppRetryCircularIcon,
  AppSearchIcon,
  AppShieldBlockIcon,
  AppSpoilerBlurIcon,
  AppSquadGroupIcon,
  AppStatusCircleIcon,
  AppStickerSparkIcon,
  AppTrashIcon,
  AppUndoArrowIcon,
  AppUserAddIcon,
  AppUserRemoveIcon,
  AppVoiceNoteMicIcon,
  AppWatchInviteTicketIcon,
  AppWatchTogetherIcon,
} from "./ui/AppIcons";
import { SegmentedTabs } from "./ui/SegmentedTabs";
import { DmPartyInviteCard } from "./ui/DmPartyInviteCard";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { VerifiedBadge } from "./ui/VerifiedBadge";
import {
  PartyCopyIcon,
  PlayerMessageReceiptIcon,
  PlayerReplyIcon,
  PlayerSendIcon,
  PlayerSmileIcon,
} from "./ui/PlayerIcons";
import { ProfileAvatar, resolveAvatarAccentRgb, resolvePeerAvatarId, type AvatarId } from "./ui/ProfileAvatar";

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
          className={`absolute -bottom-0.5 -end-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#0c0916] ${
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
  const isAr = getLocale() === "ar";
  if (!ts) return isAr ? "غير متصل" : "Offline";
  const mins = Math.max(1, Math.floor((Date.now() - ts) / 60_000));
  if (mins < 60) return isAr ? `نشط قبل ${mins} د` : `Active ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return isAr ? `نشط قبل ${hrs} س` : `Active ${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return isAr ? `نشط قبل ${days} ي` : `Active ${days}d ago`;
}

function formatCompactTime(ts: number): string {
  const isAr = getLocale() === "ar";
  if (!ts) return "";
  const mins = Math.floor((Date.now() - ts) / 60_000);
  if (mins < 1) return isAr ? "الآن" : "now";
  if (mins < 60) return isAr ? `${mins}د` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return isAr ? `${hrs}س` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return isAr ? `${days}ي` : `${days}d`;
}

function getBubbleRadiusClass(
  isSelf: boolean,
  pos: "solo" | "first" | "middle" | "last",
): string {
  if (isSelf) {
    switch (pos) {
      case "solo":
      case "first":
        return "rounded-[18px] rounded-ee-[6px]";
      case "middle":
        return "rounded-[18px] rounded-e-[7px]";
      case "last":
        return "rounded-[18px] rounded-se-[6px]";
    }
  }
  switch (pos) {
    case "solo":
    case "first":
      return "rounded-[18px] rounded-es-[6px]";
    case "middle":
      return "rounded-[18px] rounded-s-[7px]";
    case "last":
      return "rounded-[18px] rounded-ss-[6px]";
  }
}

function mapFriendErrorReason(reason: string | null | undefined): string {
  const isAr = getLocale() === "ar";
  switch (reason) {
    case "invalidCode":
      return isAr ? "يرجى إدخال معرّف صديق صحيح مثل Name#1234." : "Enter a valid tag like Name#1234.";
    case "cannotAddSelf":
      return isAr ? "لا يمكنك إضافة نفسك." : "You cannot add yourself.";
    case "rateLimited":
      return isAr ? "طلبات كثيرة — انتظر لحظة." : "Too many requests — wait a moment.";
    case "blocked":
      return isAr ? "ألغِ حظر هذا المستخدم أولاً قبل إضافته." : "Unblock this user before adding.";
    case "notFound":
      return isAr ? "لا يوجد مستخدم بهذا المعرّف." : "No Epilod user found with that tag.";
    case "friendsFull":
      return isAr ? "وصلت للحد الأقصى لقائمة الأصدقاء (60)." : "Friend list limit (60) reached.";
    case "alreadyFriends":
      return isAr ? "أنتما أصدقاء بالفعل." : "You are already friends.";
    case "alreadyPending":
      return isAr ? "طلب الصداقة مُرسل بالفعل وبانتظار القبول." : "Friend request already pending.";
    case "declinedCooldown":
      return isAr ? "تم رفض الطلب مؤخراً — حاول لاحقاً." : "Request was recently declined — try again later.";
    case "unavailable":
      return isAr ? "تعذّر إرسال الطلب لهذا المستخدم." : "Could not send request to that user.";
    case "offline":
      return isAr ? "غير متصل — تحقق من اتصالك بالإنترنت." : "Offline — check your connection.";
    default:
      return reason || (isAr ? "تعذّر إرسال طلب الصداقة." : "Could not send friend request.");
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
  onOpenExternalLink,
}: {
  text: string;
  revealedSpoilers: Record<string, boolean>;
  onRevealSpoiler: (key: string) => void;
  onOpenExternalLink: (url: string) => void;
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
          const tip = open
            ? getLocale() === "ar"
              ? "إخفاء المحتوى المحجوب"
              : "Hide spoiler"
            : getLocale() === "ar"
              ? "كشف المحتوى المحجوب"
              : "Reveal spoiler";
          return (
            <GlassHoverTip key={i} label={tip} className="inline-flex">
              <button
                type="button"
                aria-label={tip}
                onClick={() => onRevealSpoiler(spoilerKey)}
                className={`px-1.5 py-0.5 rounded-md text-[12px] cursor-pointer ${
                  open ? "bg-white/[0.08] text-white" : "bg-white/20 text-transparent select-none"
                }`}
              >
                {tok.value}
              </button>
            </GlassHoverTip>
          );
        }
        return (
          <button
            key={i}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenExternalLink(tok.href);
            }}
            className="inline underline decoration-white/40 hover:decoration-accent-bright underline-offset-2 text-white hover:text-accent-bright cursor-pointer text-start transition-colors"
          >
            {tok.label}
          </button>
        );
      })}
    </>
  );
}

function DmReactionBadge({
  entries,
  isSelf,
  isJumboEmoji,
  selfName,
  onToggle,
}: {
  entries: [string, string[]][];
  isSelf: boolean;
  isJumboEmoji: boolean;
  selfName: string;
  onToggle: (emoji: string) => void;
}) {
  if (entries.length === 0) return null;
  const normSelf = selfName.trim().toLowerCase();
  return (
    <div
      className={`relative z-10 flex flex-wrap items-center gap-1 ${
        isJumboEmoji ? "mt-0.5" : "-mt-2.5"
      } ${isSelf ? "me-1.5 justify-end" : "ms-1.5 justify-start"}`}
    >
      {entries.map(([emoji, users]) => {
        const selfReacted = users.some((u) => {
          const low = u.trim().toLowerCase();
          return low === "self" || (normSelf !== "" && low === normSelf);
        });
        return (
          <button
            key={emoji}
            type="button"
            data-self={selfReacted ? "true" : "false"}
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
  { label: string; labelAr: string; desc: string; descAr: string; dot: string; dotText: string }
> = {
  public: {
    label: "Online",
    labelAr: "متصل",
    desc: "Friends see when you're online & what you're watching",
    descAr: "يرى أصدقاؤك أنك متصل وما تشاهده",
    dot: "bg-ok",
    dotText: "text-ok",
  },
  private: {
    label: "Hide Activity",
    labelAr: "إخفاء النشاط",
    desc: "Online, but hides your room & movie title",
    descAr: "متصل، لكن مع إخفاء الغرفة واسم الفيلم",
    dot: "bg-warn",
    dotText: "text-warn",
  },
  invisible: {
    label: "Invisible",
    labelAr: "مخفي",
    desc: "Appear offline while still receiving DMs",
    descAr: "تظهر كغير متصل مع استمرار استقبال الرسائل",
    dot: "bg-muted/70",
    dotText: "text-muted/70",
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
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const activeChatPeerId = useFriendsStore((s) => s.activeChatPeerId);
  const pendingSquadsOpen = useFriendsStore((s) => s.pendingSquadsOpen);
  const clearPendingSquadsOpen = useFriendsStore((s) => s.clearPendingSquadsOpen);
  const friends = useFriendsStore((s) => s.friends);
  const incomingRequests = useFriendsStore((s) => s.incomingRequests);
  const outgoingRequests = useFriendsStore((s) => s.outgoingRequests);
  const blockedUsers = useFriendsStore((s) => s.blockedUsers);
  const threadsByPeer = useFriendsStore((s) => s.threadsByPeer);
  const firstUnreadMsgIdByPeer = useFriendsStore((s) => s.firstUnreadMsgIdByPeer);
  const knockSentAtByPeer = useFriendsStore((s) => s.knockSentAtByPeer);
  const myHandle = useFriendsStore((s) => s.myHandle);
  const presenceConnectionState = useFriendsStore((s) => s.presenceConnectionState);
  const hasSyncedReadyOnce = useFriendsStore((s) => s.hasSyncedReadyOnce);
  const dmMuted = useFriendsStore((s) => s.dmMuted);
  const dmSoundsMuted = useFriendsStore((s) => s.dmSoundsMuted);
  const quietWhilePlaying = useFriendsStore((s) => s.quietWhilePlaying);
  const presencePrivacy = useFriendsStore((s) => s.presencePrivacy);

  const openChat = useFriendsStore((s) => s.openChat);
  const sendFriendRequest = useFriendsStore((s) => s.sendFriendRequest);
  const rotateMyHandle = useFriendsStore((s) => s.rotateMyHandle);
  const respondFriendRequest = useFriendsStore((s) => s.respondFriendRequest);
  const cancelOutgoingRequest = useFriendsStore((s) => s.cancelOutgoingRequest);
  const removeOrBlockFriend = useFriendsStore((s) => s.removeOrBlockFriend);
  const unblockUser = useFriendsStore((s) => s.unblockUser);
  const sendDirectMessage = useFriendsStore((s) => s.sendDirectMessage);
  const sendDirectMedia = useFriendsStore((s) => s.sendDirectMedia);
  const sendMovieSticker = useFriendsStore((s) => s.sendMovieSticker);
  const retryDirectMessage = useFriendsStore((s) => s.retryDirectMessage);
  const discardFailedMessage = useFriendsStore((s) => s.discardFailedMessage);
  const editDirectMessage = useFriendsStore((s) => s.editDirectMessage);
  const deleteDirectMessage = useFriendsStore((s) => s.deleteDirectMessage);
  const sendPartyInviteInDm = useFriendsStore((s) => s.sendPartyInviteInDm);
  const sendWatchTogetherCardInDm = useFriendsStore((s) => s.sendWatchTogetherCardInDm);
  const sendKnock = useFriendsStore((s) => s.sendKnock);
  const acceptDmPartyInvite = useFriendsStore((s) => s.acceptDmPartyInvite);
  const toggleDmReaction = useFriendsStore((s) => s.toggleDmReaction);
  const setDmMuted = useFriendsStore((s) => s.setDmMuted);
  const setDmSoundsMuted = useFriendsStore((s) => s.setDmSoundsMuted);
  const setQuietWhilePlaying = useFriendsStore((s) => s.setQuietWhilePlaying);
  const availabilityMode = useFriendsStore((s) => s.availabilityMode);
  const customStatus = useFriendsStore((s) => s.customStatus);
  const setAvailabilityMode = useFriendsStore((s) => s.setAvailabilityMode);
  const setCustomStatus = useFriendsStore((s) => s.setCustomStatus);
  const setPresencePrivacy = useFriendsStore((s) => s.setPresencePrivacy);
  const draftsByPeer = useFriendsStore((s) => s.draftsByPeer);
  const friendPrefsByPeer = useFriendsStore((s) => s.friendPrefsByPeer);
  const bookmarkedMsgIdsByPeer = useFriendsStore((s) => s.bookmarkedMsgIdsByPeer);
  const removedPeerIds = useFriendsStore((s) => s.removedPeerIds);
  const setDraft = useFriendsStore((s) => s.setDraft);
  const setFriendPref = useFriendsStore((s) => s.setFriendPref);
  const toggleBookmark = useFriendsStore((s) => s.toggleBookmark);
  const markThreadUnread = useFriendsStore((s) => s.markThreadUnread);
  const clearFriendChat = useFriendsStore((s) => s.clearFriendChat);
  const trimThreadToRecent = useFriendsStore((s) => s.trimThreadToRecent);
  const notifyTyping = useFriendsStore((s) => s.notifyTyping);
  const markThreadRead = useFriendsStore((s) => s.markThreadRead);
  const loadOlderMessages = useFriendsStore((s) => s.loadOlderMessages);

  const recentWatchers = useRecentWatchersStore((s) => s.watchers);
  const watchStats = useWatchTogetherStore((s) =>
    activeChatPeerId ? s.byWatcherId[activeChatPeerId] : undefined,
  );
  const myUsername = useAppStore((s) => s.username);
  const syncStatus = useSyncStore((s) => s.status);
  const selfName = useMemo(
    () => resolveEffectiveUsername(syncStatus, myUsername),
    [syncStatus, myUsername],
  );
  const outgoingPendingIds = useFriendsStore((s) => s.outgoingPendingIds);
  const myAvatarId = useAppStore((s) => s.avatarId);
  const roomCode = useAppStore((s) => s.roomCode);
  const screen = useAppStore((s) => s.screen);
  const serverEndpoint = useAppStore((s) => s.serverEndpoint);
  const literalRoom = useAppStore((s) => s.literalRoom);
  const pushRecentEmoji = useAppStore((s) => s.pushRecentEmoji);
  const chatQuickReactions = useAppStore((s) => s.chatQuickReactions);
  const pushNote = useNotificationStore((s) => s.push);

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
  const [confirmPeerAction, setConfirmPeerAction] = useState<null | "remove" | "block">(null);
  const [watchStatsOpen, setWatchStatsOpen] = useState(false);
  const [watchSharedPeerId, setWatchSharedPeerId] = useState<string | null>(null);
  const [quickInvitedIds, setQuickInvitedIds] = useState<Record<string, boolean>>({});
  const [externalLinkConfirm, setExternalLinkConfirm] = useState<{ url: string; host: string } | null>(null);

  const [replyingToMsg, setReplyingToMsg] = useState<DirectMessageEntry | null>(null);
  const [editingMsg, setEditingMsg] = useState<DirectMessageEntry | null>(null);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [reactingToMsgId, setReactingToMsgId] = useState<string | null>(null);
  const [revealedSpoilers, setRevealedSpoilers] = useState<Record<string, boolean>>({});
  const [pulsingMsgId, setPulsingMsgId] = useState<string | null>(null);
  const [inviteSentPeerId, setInviteSentPeerId] = useState<string | null>(null);
  const [knockNowMs, setKnockNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!pendingSquadsOpen) return;
    setSquadsModalOpen(true);
    clearPendingSquadsOpen();
  }, [pendingSquadsOpen, clearPendingSquadsOpen]);
  useEffect(() => {
    const onOpenSquads = () => setSquadsModalOpen(true);
    window.addEventListener("epilod:open-squads", onOpenSquads);
    return () => window.removeEventListener("epilod:open-squads", onOpenSquads);
  }, []);
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const [unseenWhileScrolledUp, setUnseenWhileScrolledUp] = useState(0);
  const [hubFilter, setHubFilter] = useState<"all" | "online" | "party" | "unread">("all");
  const [hubSearch, setHubSearch] = useState("");
  const [blockedExpanded, setBlockedExpanded] = useState(false);
  const [clipboardSuggestion, setClipboardSuggestion] = useState<{ raw: string; label: string } | null>(null);
  const [threadSearchOpen, setThreadSearchOpen] = useState(false);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const [threadSearchResults, setThreadSearchResults] = useState<DirectMessageEntry[] | null>(null);
  const [bookmarksOnly, setBookmarksOnly] = useState(false);
  const [confirmClearChat, setConfirmClearChat] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{
    peerId: string;
    msg: DirectMessageEntry;
    timer: number;
  } | null>(null);
  const [timeTick, setTimeTick] = useState(0);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    msg: DirectMessageEntry;
  } | null>(null);
  const [friendContextMenu, setFriendContextMenu] = useState<{
    x: number;
    y: number;
    friend: FriendItem;
  } | null>(null);

  const emojiPresence = useAnimatedPresence(emojiPickerOpen || Boolean(reactingToMsgId), 180);
  const attachMenuPresence = useAnimatedPresence(attachMenuOpen, 170);
  const contextMenuPresence = usePresencePayload(contextMenu, 170);
  const friendContextMenuPresence = usePresencePayload(friendContextMenu, 170);
  const externalLinkPresence = usePresencePayload(externalLinkConfirm, 200);
  const quietPresence = useAnimatedPresence(quietMenuOpen, 160);
  const privacyPresence = useAnimatedPresence(privacyMenuOpen, 220);
  const peerMenuPresence = useAnimatedPresence(peerMenuOpen, 160);
  const clipboardPayload = usePresencePayload(clipboardSuggestion, 240);

  const peerMenuRef = useRef<HTMLDivElement | null>(null);
  const quietMenuRef = useRef<HTMLDivElement | null>(null);
  const privacyMenuRef = useRef<HTMLDivElement | null>(null);
  const privacyCloseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (privacyMenuOpen && privacyCloseTimerRef.current !== null) {
      window.clearTimeout(privacyCloseTimerRef.current);
      privacyCloseTimerRef.current = null;
    }
  }, [privacyMenuOpen]);

  useEffect(() => {
    return () => {
      if (privacyCloseTimerRef.current !== null) {
        window.clearTimeout(privacyCloseTimerRef.current);
        privacyCloseTimerRef.current = null;
      }
    };
  }, []);
  const emojiMenuRef = useRef<HTMLDivElement | null>(null);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);
  const watchStatsBtnRef = useRef<HTMLButtonElement | null>(null);
  const watchStatsPopoverRef = useRef<HTMLDivElement | null>(null);

  // Dismiss any open popover on outside pointerdown or Escape
  useEffect(() => {
    setWatchStatsOpen(false);
    setAttachMenuOpen(false);
  }, [activeChatPeerId]);

  const [stickerPickerOpen, setStickerPickerOpen] = useState(false);
  useEffect(() => {
    if (
      !peerMenuOpen &&
      !quietMenuOpen &&
      !privacyMenuOpen &&
      !emojiPickerOpen &&
      !stickerPickerOpen &&
      !reactingToMsgId &&
      !watchStatsOpen &&
      !attachMenuOpen
    ) {
      return;
    }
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
      if (
        (stickerPickerOpen || reactingToMsgId) &&
        !(target instanceof Element && target.closest(".ep-glass-submenu"))
      ) {
        setStickerPickerOpen(false);
        setReactingToMsgId(null);
      }
      if (
        watchStatsOpen &&
        watchStatsPopoverRef.current &&
        !watchStatsPopoverRef.current.contains(target) &&
        (!watchStatsBtnRef.current || !watchStatsBtnRef.current.contains(target))
      ) {
        setWatchStatsOpen(false);
      }
      if (attachMenuOpen && attachMenuRef.current && !attachMenuRef.current.contains(target)) {
        setAttachMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [
    peerMenuOpen,
    watchStatsOpen,
    quietMenuOpen,
    privacyMenuOpen,
    emojiPickerOpen,
    stickerPickerOpen,
    reactingToMsgId,
    attachMenuOpen,
  ]);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const friendsListRef = useRef<HTMLDivElement | null>(null);
  const friendsListScrollTopRef = useRef(0);
  const scrollAnchorRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  const prevMsgLenRef = useRef(0);
  const prevPeerRef = useRef<string | null>(null);
  const initialUnreadScrolledPeerRef = useRef<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const addInputRef = useRef<HTMLInputElement | null>(null);
  const threadSearchInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceSamplerRef = useRef<VoiceLevelSampler | null>(null);
  const voiceStartingRef = useRef(false);
  const voiceUnmountedRef = useRef(false);
  const recordChunksRef = useRef<BlobPart[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const stickerPresence = useAnimatedPresence(stickerPickerOpen, 180);
  const [pendingImage, setPendingImage] = useState<{
    dataB64: string;
    objectUrl: string;
    width: number;
    height: number;
    byteLen: number;
    spoiler: boolean;
  } | null>(null);
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const lightboxPresence = usePresencePayload(lightboxUrl, 200);
  const lightboxRef = useRef<HTMLDivElement | null>(null);
  const externalLinkRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(Boolean(lightboxUrl && !lightboxPresence.exiting), lightboxRef);
  useModalFocusTrap(Boolean(externalLinkConfirm && !externalLinkPresence.exiting), externalLinkRef);
  useEffect(() => {
    if (!lightboxUrl && !externalLinkConfirm) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (lightboxUrl) setLightboxUrl(null);
        else if (externalLinkConfirm) setExternalLinkConfirm(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [lightboxUrl, externalLinkConfirm]);
  const [mediaErr, setMediaErr] = useState<string | null>(null);
  const mediaErrPayload = usePresencePayload(mediaErr, 240);
  const [editDraft, setEditDraft] = useState("");
  const [customStatusDraft, setCustomStatusDraft] = useState(customStatus);
  const customStatusTimerRef = useRef<number | null>(null);
  const [profileCardOpen, setProfileCardOpen] = useState(false);
  const [hubProfileFriendId, setHubProfileFriendId] = useState<string | null>(null);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [squadsModalOpen, setSquadsModalOpen] = useState(false);
  const hubProfileFriend = useMemo(
    () => (hubProfileFriendId ? friends.find((f) => f.watcherId === hubProfileFriendId) ?? null : null),
    [hubProfileFriendId, friends],
  );

  useEffect(() => {
    setCustomStatusDraft(customStatus);
  }, [customStatus]);

  useEffect(() => {
    return () => {
      if (customStatusTimerRef.current !== null) {
        window.clearTimeout(customStatusTimerRef.current);
      }
    };
  }, []);

  const prevPendingImgUrlRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevPendingImgUrlRef.current;
    const next = pendingImage?.objectUrl ?? null;
    if (prev && prev !== next) {
      URL.revokeObjectURL(prev);
    }
    prevPendingImgUrlRef.current = next;
  }, [pendingImage?.objectUrl]);

  useEffect(() => {
    return () => {
      if (prevPendingImgUrlRef.current) {
        URL.revokeObjectURL(prevPendingImgUrlRef.current);
        prevPendingImgUrlRef.current = null;
      }
    };
  }, []);

  const handleAttachImageBlob = async (blob: Blob) => {
    setMediaErr(null);
    try {
      const compressed = await compressImageToWebP(blob, DM_IMAGE_MAX_DIM, DM_IMAGE_MAX_BYTES);
      setPendingImage({
        dataB64: compressed.dataB64,
        objectUrl: compressed.objectUrl,
        width: compressed.width,
        height: compressed.height,
        byteLen: compressed.byteLen,
        spoiler: false,
      });
    } catch (err) {
      setMediaErr(
        err instanceof Error
          ? err.message
          : isAr
            ? "تعذّر ضغط الصورة."
            : "Could not compress image.",
      );
    }
  };

  const cancelVoiceRecord = () => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    voiceSamplerRef.current?.stop();
    voiceSamplerRef.current = null;
    const rec = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (rec && rec.state !== "inactive") {
      recordChunksRef.current = [];
      rec.onstop = null;
      try {
        rec.stop();
      } catch {
        // Ignore stop errors
      }
    }
    if (voiceStreamRef.current) {
      voiceStreamRef.current.getTracks().forEach((t) => t.stop());
      voiceStreamRef.current = null;
    }
    setRecordingVoice(false);
    setRecordSeconds(0);
  };

  useEffect(() => {
    voiceUnmountedRef.current = false;
    return () => {
      voiceUnmountedRef.current = true;
      cancelVoiceRecord();
    };
  }, []);

  const drawerOpen = useFriendsStore((s) => s.drawerOpen);
  useEffect(() => {
    if (standalone && !drawerOpen) {
      cancelVoiceRecord();
    }
  }, [drawerOpen, standalone]);

  const handleToggleVoiceRecord = async () => {
    if (recordingVoice) {
      mediaRecorderRef.current?.stop();
      return;
    }
    if (
      !activeFriend ||
      isPeerRemoved ||
      voiceStartingRef.current ||
      typeof MediaRecorder === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      return;
    }
    voiceStartingRef.current = true;
    setMediaErr(null);
    let stream: MediaStream | null = null;
    let sampler: VoiceLevelSampler | null = null;
    const targetPeerId = activeFriend.watcherId;
    try {
      const audioConstraint = await resolveSelectedMicConstraint(
        useVoiceStore.getState().inputDevice,
      );
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
      if (
        voiceUnmountedRef.current ||
        (standalone && !useFriendsStore.getState().drawerOpen) ||
        useFriendsStore.getState().activeChatPeerId !== targetPeerId
      ) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      voiceStreamRef.current = stream;
      const candidates = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus",
      ];
      const preferredMime = candidates.find((c) => MediaRecorder.isTypeSupported(c));
      const rec = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime, audioBitsPerSecond: 20_000 })
        : new MediaRecorder(stream);
      const actualMime = (rec.mimeType || preferredMime || "audio/webm").split(";")[0];

      sampler = createVoiceLevelSampler(stream);
      voiceSamplerRef.current = sampler;

      recordChunksRef.current = [];
      const startedAt = Date.now();
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordChunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        sampler?.stop();
        if (voiceSamplerRef.current === sampler) {
          voiceSamplerRef.current = null;
        }
        stream?.getTracks().forEach((t) => t.stop());
        if (voiceStreamRef.current === stream) {
          voiceStreamRef.current = null;
        }
        if (recordTimerRef.current !== null) {
          window.clearInterval(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        setRecordingVoice(false);
        setRecordSeconds(0);
        const durationMs = Math.max(500, Math.min(30_000, Date.now() - startedAt));
        const blob = new Blob(recordChunksRef.current, { type: actualMime });
        recordChunksRef.current = [];
        if (blob.size < 256) {
          setMediaErr(isAr ? "الرسالة الصوتية قصيرة جداً." : "Voice note too short.");
          return;
        }
        if (sampler && sampler.getSampleCount() >= 2 && sampler.getPeakRms() < 0.0005) {
          setMediaErr(
            isAr
              ? "لم يُلتقط صوت من الميكروفون — تحقّق من مدخل الميكروفون."
              : "No audio detected from microphone — check your mic input.",
          );
          return;
        }
        if (blob.size > 125 * 1024) {
          setMediaErr(
            isAr ? "حجم الرسالة الصوتية يتجاوز الحد المسموح." : "Voice note exceeds size cap.",
          );
          return;
        }
        const dataB64 = await blobToBase64(blob);
        const waveform = sampler ? sampler.buildWaveform(16, 42) : Array(16).fill(42);
        void sendDirectMedia(targetPeerId, {
          kind: "voice",
          mime: actualMime,
          dataB64,
          meta: { durationMs, waveform },
        });
      };
      mediaRecorderRef.current = rec;
      rec.start(250);
      setRecordingVoice(true);
      setRecordSeconds(0);
      playSoundCue("dmVoiceRecStart");
      recordTimerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAt) / 1000);
        setRecordSeconds(secs);
        if (secs >= 30) rec.stop();
      }, 400);
    } catch {
      sampler?.stop();
      if (voiceSamplerRef.current === sampler) voiceSamplerRef.current = null;
      stream?.getTracks().forEach((t) => t.stop());
      if (voiceStreamRef.current === stream) voiceStreamRef.current = null;
      setMediaErr(
        isAr
          ? "تم رفض إذن الميكروفون أو أنه غير متاح."
          : "Microphone permission denied or unavailable.",
      );
      setRecordingVoice(false);
      setRecordSeconds(0);
    } finally {
      voiceStartingRef.current = false;
    }
  };
  const msgRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastTypingPingRef = useRef(0);
  const wasAtBottomRef = useRef(true);

  const isPeerRemoved = Boolean(activeChatPeerId && removedPeerIds[activeChatPeerId]);
  const activeFriend: FriendItem | null = useMemo(() => {
    if (!activeChatPeerId) return null;
    const found = friends.find((f) => f.watcherId === activeChatPeerId);
    if (found) return found;
    if (removedPeerIds[activeChatPeerId]) {
      const peerMsg = threadsByPeer[activeChatPeerId]?.messages.find((m) => !m.isSelf);
      return {
        watcherId: activeChatPeerId,
        username: peerMsg?.sender || (isAr ? "صديق سابق" : "Former Friend"),
        avatarId: peerMsg?.avatarId || "",
        online: false,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: 0,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: 0,
        peerReadUpToTs: 0,
        typingAt: null,
      };
    }
    return null;
  }, [friends, activeChatPeerId, removedPeerIds, threadsByPeer]);

  const activeThread = activeFriend ? threadsByPeer[activeFriend.watcherId] : undefined;
  const rawActiveMessages = activeThread?.messages ?? [];
  const activeMessages = useMemo(() => {
    let list = rawActiveMessages;
    if (pendingDelete && activeFriend && pendingDelete.peerId === activeFriend.watcherId) {
      list = list.filter((m) => m.id !== pendingDelete.msg.id);
    }
    if (bookmarksOnly && activeFriend) {
      const bookmarked = new Set(bookmarkedMsgIdsByPeer[activeFriend.watcherId] ?? []);
      list = list.filter((m) => bookmarked.has(m.id));
    }
    return list;
  }, [rawActiveMessages, pendingDelete, activeFriend, bookmarksOnly, bookmarkedMsgIdsByPeer]);

  const activeDraft = editingMsg
    ? editDraft
    : activeFriend
      ? draftsByPeer[activeFriend.watcherId] ?? ""
      : "";
  const isPeerTyping = Boolean(activeFriend?.typingAt);

  const sortedFriends = useMemo(() => {
    const q = hubSearch.trim().toLowerCase();
    const filtered = friends.filter((f) => {
      if (hubFilter === "online" && !f.online) return false;
      if (hubFilter === "party" && !(f.online && f.inRoom)) return false;
      if (hubFilter === "unread" && f.unreadCount === 0) return false;
      if (q) {
        const nick = (friendPrefsByPeer[f.watcherId]?.nickname || "").toLowerCase();
        return (
          f.username.toLowerCase().includes(q) ||
          nick.includes(q) ||
          (f.mediaLabel || "").toLowerCase().includes(q)
        );
      }
      return true;
    });
    return sortFriendsForDisplay(filtered, friendPrefsByPeer, locale);
  }, [friends, hubFilter, hubSearch, friendPrefsByPeer, locale]);

  // GPU-composited FLIP reflow so friend rows glide smoothly on online/pin/unread reorder
  const friendRowNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const friendRowAnimsRef = useRef<Map<string, Animation>>(new Map());
  const prevFriendOffsetsRef = useRef<Map<string, number>>(new Map());
  const prevFlipContextRef = useRef<string>("");

  const friendsOrderSig = useMemo(
    () => sortedFriends.map((f) => f.watcherId).join(","),
    [sortedFriends],
  );
  const flipContextSig = `${activeChatPeerId ? "chat" : "hub"}|${hubFilter}|${hubSearch.trim().toLowerCase()}`;

  useLayoutEffect(() => {
    if (activeChatPeerId) {
      friendRowAnimsRef.current.forEach((anim) => anim.cancel());
      friendRowAnimsRef.current.clear();
      prevFriendOffsetsRef.current.clear();
      prevFlipContextRef.current = flipContextSig;
      return;
    }

    const nextOffsets = new Map<string, number>();
    for (const f of sortedFriends) {
      const el = friendRowNodesRef.current.get(f.watcherId);
      if (el) nextOffsets.set(f.watcherId, el.offsetTop);
    }

    if (
      prevFlipContextRef.current === flipContextSig &&
      prevFriendOffsetsRef.current.size > 0 &&
      !prefersReducedMotion()
    ) {
      for (const f of sortedFriends) {
        const prevTop = prevFriendOffsetsRef.current.get(f.watcherId);
        const nextTop = nextOffsets.get(f.watcherId);
        const el = friendRowNodesRef.current.get(f.watcherId);
        if (prevTop === undefined || nextTop === undefined || !el) continue;
        const deltaY = prevTop - nextTop;
        if (Math.abs(deltaY) >= 1 && Math.abs(deltaY) <= 480 && typeof el.animate === "function") {
          const existing = friendRowAnimsRef.current.get(f.watcherId);
          if (existing) existing.cancel();
          const anim = el.animate(
            [
              { transform: `translate3d(0, ${deltaY}px, 0)` },
              { transform: "translate3d(0, 0, 0)" },
            ],
            {
              duration: 320,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            },
          );
          friendRowAnimsRef.current.set(f.watcherId, anim);
          const cleanup = () => {
            if (friendRowAnimsRef.current.get(f.watcherId) === anim) {
              friendRowAnimsRef.current.delete(f.watcherId);
            }
          };
          anim.onfinish = cleanup;
          anim.oncancel = cleanup;
        }
      }
    }

    prevFriendOffsetsRef.current = nextOffsets;
    prevFlipContextRef.current = flipContextSig;
  }, [friendsOrderSig, flipContextSig]);

  useEffect(() => {
    const anims = friendRowAnimsRef.current;
    return () => {
      anims.forEach((anim) => anim.cancel());
      anims.clear();
    };
  }, []);

  const onlineCount = useMemo(() => friends.filter((f) => f.online).length, [friends]);
  const inPartyCount = useMemo(
    () => friends.filter((f) => f.online && f.inRoom).length,
    [friends],
  );
  const unreadFriendsCount = useMemo(
    () => friends.filter((f) => f.unreadCount > 0).length,
    [friends],
  );
  const showFilterTabs =
    onlineCount > 0 || inPartyCount > 0 || unreadFriendsCount > 0 || hubFilter !== "all";

  const currentRoomId = useMemo(() => {
    const clean = roomCode.trim();
    if (screen !== "room" || !clean) return null;
    return buildRecentRoomId(clean, serverEndpoint || CLOUD_ENDPOINT, literalRoom);
  }, [roomCode, screen, serverEndpoint, literalRoom]);

  const inActiveRoom = Boolean(screen === "room" && roomCode.trim());
  const parsedMyHandle = useMemo(() => splitHandleParts(myHandle), [myHandle]);

  const recentSuggestions = useMemo(
    () =>
      filterWatchedTogetherSuggestions({
        recentWatchers,
        friends,
        blockedUsers,
        incomingRequests,
        limit: 4,
      }),
    [recentWatchers, friends, blockedUsers, incomingRequests],
  );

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

  // Tick 60s when Friends Hub is open so relative timestamps stay fresh
  useEffect(() => {
    if (activeFriend) return;
    const id = setInterval(() => setTimeTick((t) => (t + 1) % 10000), 60_000);
    return () => clearInterval(id);
  }, [activeFriend]);

  // Focus + Bottom aware Read Receipts
  useEffect(() => {
    if (!activeFriend) return;
    const maybeMarkRead = () => {
      if (
        wasAtBottomRef.current &&
        (typeof document === "undefined" || document.hasFocus())
      ) {
        markThreadRead(activeFriend.watcherId);
      }
    };
    maybeMarkRead();
    window.addEventListener("focus", maybeMarkRead);
    return () => window.removeEventListener("focus", maybeMarkRead);
  }, [activeFriend?.watcherId, activeFriend?.online, activeMessages.length, markThreadRead]);

  // Commit any pending delete when switching peers or unmounting
  const commitPendingDelete = (item: { peerId: string; msg: DirectMessageEntry; timer: number } | null) => {
    if (!item) return;
    window.clearTimeout(item.timer);
    deleteDirectMessage(item.peerId, item.msg.id);
    setPendingDelete((cur) => (cur?.msg.id === item.msg.id ? null : cur));
  };

  // Reset transient per-chat states, trim previous thread, & restore list scroll
  useEffect(() => {
    const prevPeer = prevPeerRef.current;
    if (prevPeer && prevPeer !== (activeFriend?.watcherId ?? null)) {
      trimThreadToRecent(prevPeer);
    }
    prevPeerRef.current = activeFriend?.watcherId ?? null;

    if (pendingDelete) {
      commitPendingDelete(pendingDelete);
    }
    msgRefs.current = {};
    setRevealedSpoilers({});
    setReplyingToMsg(null);
    setEditingMsg(null);
    setEditDraft("");
    setEmojiPickerOpen(false);
    setReactingToMsgId(null);
    setPeerMenuOpen(false);
    setConfirmClearChat(false);
    setThreadSearchOpen(false);
    setThreadSearchQuery("");
    setThreadSearchResults(null);
    setBookmarksOnly(false);
    setContextMenu(null);
    setFriendContextMenu(null);
    setIsScrolledUp(false);
    setUnseenWhileScrolledUp(0);
    setStickerPickerOpen(false);
    setPendingImage(null);
    setProfileCardOpen(false);
    setMediaErr(null);
    cancelVoiceRecord();
    scrollAnchorRef.current = null;
    prevMsgLenRef.current = 0;
    wasAtBottomRef.current = true;

    if (activeFriend) {
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
    } else if (friendsListRef.current && friendsListScrollTopRef.current > 0) {
      const savedTop = friendsListScrollTopRef.current;
      requestAnimationFrame(() => {
        if (friendsListRef.current) {
          friendsListRef.current.scrollTop = savedTop;
        }
      });
    }
  }, [activeFriend?.watcherId]);

  // Ctrl+F inside active DM thread opens in-thread search
  useEffect(() => {
    if (!activeFriend || profileCardOpen || qrModalOpen || squadsModalOpen || Boolean(lightboxUrl) || Boolean(externalLinkConfirm)) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        e.stopPropagation();
        setThreadSearchOpen(true);
        requestAnimationFrame(() => threadSearchInputRef.current?.focus());
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [activeFriend?.watcherId, profileCardOpen, qrModalOpen, squadsModalOpen, lightboxUrl, externalLinkConfirm]);

  // Debounced in-thread search via Rust chat_history_search
  useEffect(() => {
    if (!activeFriend || !threadSearchOpen) {
      setThreadSearchResults(null);
      return;
    }
    const q = threadSearchQuery.trim();
    if (!q) {
      setThreadSearchResults(null);
      return;
    }
    let cancelled = false;
    const id = window.setTimeout(() => {
      void searchDmHistory(activeFriend.watcherId, q, 40).then((rows) => {
        if (!cancelled) setThreadSearchResults(rows);
      });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [activeFriend?.watcherId, threadSearchOpen, threadSearchQuery]);

  // LIFO Escape priority inside Friends & DMs before bubbling to close the drawer
  useEffect(() => {
    const hasInnerLayer =
      Boolean(lightboxUrl) ||
      Boolean(externalLinkConfirm) ||
      Boolean(contextMenu) ||
      Boolean(friendContextMenu) ||
      Boolean(reactingToMsgId) ||
      threadSearchOpen ||
      stickerPickerOpen ||
      emojiPickerOpen ||
      peerMenuOpen ||
      watchStatsOpen ||
      quietMenuOpen ||
      privacyMenuOpen ||
      attachMenuOpen ||
      Boolean(replyingToMsg || editingMsg) ||
      recordingVoice ||
      Boolean(pendingImage) ||
      confirmRotate ||
      bookmarksOnly ||
      Boolean(hubSearch) ||
      addExpanded ||
      Boolean(activeChatPeerId);
    if (!hasInnerLayer || profileCardOpen || qrModalOpen || squadsModalOpen || Boolean(hubProfileFriendId)) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (lightboxUrl) {
        setLightboxUrl(null);
        return;
      }
      if (externalLinkConfirm) {
        setExternalLinkConfirm(null);
        return;
      }
      if (contextMenu || friendContextMenu) {
        setContextMenu(null);
        setFriendContextMenu(null);
        return;
      }
      if (reactingToMsgId) {
        setReactingToMsgId(null);
        return;
      }
      if (threadSearchOpen) {
        setThreadSearchOpen(false);
        setThreadSearchQuery("");
        setThreadSearchResults(null);
        return;
      }
      if (stickerPickerOpen) {
        setStickerPickerOpen(false);
        return;
      }
      if (emojiPickerOpen || peerMenuOpen || watchStatsOpen || quietMenuOpen || privacyMenuOpen || attachMenuOpen) {
        setEmojiPickerOpen(false);
        setPeerMenuOpen(false);
        setWatchStatsOpen(false);
        setQuietMenuOpen(false);
        setPrivacyMenuOpen(false);
        setAttachMenuOpen(false);
        return;
      }
      if (recordingVoice) {
        cancelVoiceRecord();
        return;
      }
      if (pendingImage) {
        setPendingImage(null);
        return;
      }
      if (replyingToMsg || editingMsg) {
        if (editingMsg) {
          setEditDraft("");
        }
        setEditingMsg(null);
        setReplyingToMsg(null);
        return;
      }
      if (confirmRotate) {
        setConfirmRotate(false);
        return;
      }
      if (bookmarksOnly) {
        setBookmarksOnly(false);
        return;
      }
      if (hubSearch) {
        setHubSearch("");
        return;
      }
      if (addExpanded) {
        setAddExpanded(false);
        return;
      }
      if (activeChatPeerId) {
        openChat(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    profileCardOpen,
    qrModalOpen,
    squadsModalOpen,
    lightboxUrl,
    externalLinkConfirm,
    contextMenu,
    friendContextMenu,
    reactingToMsgId,
    threadSearchOpen,
    stickerPickerOpen,
    emojiPickerOpen,
    peerMenuOpen,
    watchStatsOpen,
    quietMenuOpen,
    privacyMenuOpen,
    attachMenuOpen,
    recordingVoice,
    pendingImage,
    confirmRotate,
    bookmarksOnly,
    hubSearch,
    replyingToMsg,
    editingMsg,
    addExpanded,
    activeChatPeerId,
    openChat,
  ]);

  // Dismiss context menus on outside click
  useEffect(() => {
    if (!contextMenu && !friendContextMenu) return;
    const close = () => {
      setContextMenu(null);
      setFriendContextMenu(null);
    };
    window.addEventListener("pointerdown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
    };
  }, [contextMenu, friendContextMenu]);

  // Smart Scroll: Scroll Anchoring on prepend, Smart Unread Jump on open, Pin-to-bottom on new msg
  useLayoutEffect(() => {
    const el = feedRef.current;
    if (!el || !activeFriend) return;

    if (scrollAnchorRef.current) {
      const { prevHeight, prevTop } = scrollAnchorRef.current;
      scrollAnchorRef.current = null;
      el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
      prevMsgLenRef.current = activeMessages.length;
      return;
    }

    if (
      activeFirstUnreadId &&
      initialUnreadScrolledPeerRef.current !== activeFriend.watcherId &&
      msgRefs.current[activeFirstUnreadId]
    ) {
      initialUnreadScrolledPeerRef.current = activeFriend.watcherId;
      msgRefs.current[activeFirstUnreadId]?.scrollIntoView({ block: "center" });
      wasAtBottomRef.current = false;
      setIsScrolledUp(el.scrollHeight - el.scrollTop - el.clientHeight > 120);
      prevMsgLenRef.current = activeMessages.length;
      return;
    }

    if (wasAtBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setUnseenWhileScrolledUp(0);
    } else if (activeMessages.length > prevMsgLenRef.current && prevMsgLenRef.current > 0) {
      const added = activeMessages.length - prevMsgLenRef.current;
      const newest = activeMessages[activeMessages.length - 1];
      if (newest && !newest.isSelf) {
        setUnseenWhileScrolledUp((c) => Math.min(99, c + added));
      }
    }
    prevMsgLenRef.current = activeMessages.length;
  }, [activeMessages.length, activeFriend?.watcherId, isPeerTyping, activeFirstUnreadId]);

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
      const updated = useFriendsStore.getState().myHandle;
      if (updated) {
        void navigator.clipboard?.writeText(updated);
        pushNote(
          "success",
          isAr
            ? `تم تغيير معرّف الصديق إلى ${updated} (تم النسخ)`
            : `Tag reset to ${updated} (copied)`,
        );
      }
    } else {
      setAddFeedback({
        ok: false,
        text: isAr
          ? "تعذّر تغيير معرّف الصديق — تحقّق من اتصالك."
          : "Could not reset tag — check your connection.",
      });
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
            ? isAr
              ? "تعذّر قبول طلب الصداقة — تحقّق من الاتصال أو حد الأصدقاء."
              : "Could not accept friend request — check your connection or friend limit."
            : isAr
              ? "تعذّر تحديث طلب الصداقة — تحقّق من اتصالك."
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
      setAddFeedback({
        ok: true,
        text: isAr ? "تم إرسال طلب الصداقة!" : "Friend request sent!",
      });
    } else {
      setAddFeedback({ ok: false, text: mapFriendErrorReason(res.reason) });
    }
  };

  const handleSendPendingImage = () => {
    if (!activeFriend || !pendingImage) return;
    const img = pendingImage;
    const replyId = replyingToMsg?.id ?? null;
    setPendingImage(null);
    if (replyingToMsg) setReplyingToMsg(null);
    wasAtBottomRef.current = true;
    void sendDirectMedia(activeFriend.watcherId, {
      kind: "image",
      mime: "image/webp",
      dataB64: img.dataB64,
      meta: {
        width: img.width,
        height: img.height,
        spoiler: img.spoiler,
        replyToId: replyId,
      },
    });
    requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
  };

  const handleSendComposer = () => {
    if (!activeFriend) return;
    if (pendingImage && !editingMsg) {
      const text = activeDraft.trim();
      handleSendPendingImage();
      if (text) {
        setDraft(activeFriend.watcherId, "");
        notifyTyping(activeFriend.watcherId, false);
        setEmojiPickerOpen(false);
        void sendDirectMessage(activeFriend.watcherId, text);
      }
      return;
    }
    const text = activeDraft.trim();
    if (!text) return;

    if (editingMsg) {
      if (text === editingMsg.text.trim()) {
        setEditingMsg(null);
        setEditDraft("");
        return;
      }
      const ok = editDirectMessage(activeFriend.watcherId, editingMsg.id, text);
      if (ok) {
        setEditingMsg(null);
        setEditDraft("");
      }
      return;
    }

    const replyId = replyingToMsg?.id;
    setDraft(activeFriend.watcherId, "");
    notifyTyping(activeFriend.watcherId, false);
    setReplyingToMsg(null);
    setEmojiPickerOpen(false);
    wasAtBottomRef.current = true;
    void sendDirectMessage(activeFriend.watcherId, text, replyId);
  };

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    if (!activeDraft) {
      el.style.height = "";
      setComposerExpanded(false);
      return;
    }
    el.style.height = "auto";
    const nextHeight = Math.min(el.scrollHeight, 112);
    el.style.height = `${nextHeight}px`;
    setComposerExpanded(nextHeight > 28 || activeDraft.includes("\n"));
  }, [activeDraft, activeChatPeerId]);

  const handleComposerChange = (value: string) => {
    if (!activeFriend) return;
    if (editingMsg) {
      setEditDraft(value);
      return;
    }
    setDraft(activeFriend.watcherId, value);
    const now = Date.now();
    if (!value.trim()) {
      lastTypingPingRef.current = 0;
      notifyTyping(activeFriend.watcherId, false);
    } else if (now - lastTypingPingRef.current > 2400) {
      lastTypingPingRef.current = now;
      notifyTyping(activeFriend.watcherId, true);
    }
  };

  const handleInsertEmoji = (emoji: string) => {
    if (!activeFriend) return;
    pushRecentEmoji(emoji);
    const input = composerRef.current;
    const current = editingMsg ? editDraft : draftsByPeer[activeFriend.watcherId] ?? "";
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

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (recordingVoice) {
        mediaRecorderRef.current?.stop();
        return;
      }
      handleSendComposer();
    } else if (e.key === "ArrowUp" && !activeDraft.trim() && !editingMsg && activeFriend) {
      const fifteenMinsAgo = Date.now() - 15 * 60_000;
      for (let i = activeMessages.length - 1; i >= 0; i--) {
        const m = activeMessages[i];
        if (m.isSelf && m.kind === "text" && m.delivery !== "failed" && m.timestampMs >= fifteenMinsAgo) {
          e.preventDefault();
          handleStartEdit(m);
          break;
        }
      }
    } else if (e.key === "Escape") {
      if (recordingVoice) {
        e.stopPropagation();
        cancelVoiceRecord();
      } else if (pendingImage) {
        e.stopPropagation();
        setPendingImage(null);
      } else if (editingMsg) {
        e.stopPropagation();
        setEditingMsg(null);
        setEditDraft("");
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
    setEditDraft(msg.text);
    setContextMenu(null);
    setTimeout(() => composerRef.current?.focus(), 20);
  };

  const handleScheduleUndoDelete = (peerId: string, msg: DirectMessageEntry) => {
    if (pendingDelete) {
      commitPendingDelete(pendingDelete);
    }
    playSoundCue("dmDeleteUndo");
    const timer = window.setTimeout(() => {
      deleteDirectMessage(peerId, msg.id);
      setPendingDelete((cur) => (cur?.msg.id === msg.id ? null : cur));
    }, 4000);
    setPendingDelete({ peerId, msg, timer });
  };

  const handleOpenExternalLink = (url: string) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
      setExternalLinkConfirm({ url: parsed.toString(), host: parsed.host });
    } catch {
      // Ignore malformed URLs
    }
  };

  useEffect(() => {
    if (!peerMenuOpen) setConfirmPeerAction(null);
  }, [peerMenuOpen]);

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
          ? isAr
            ? `يشاهد ${activeFriend.mediaLabel}`
            : `Watching ${activeFriend.mediaLabel}`
          : isAr
            ? "في جلسة مشاهدة"
            : "In a party"
        : isAr
          ? "متصل"
          : "Online"
      : formatLastSeenShort(activeFriend.lastSeenAt);

    return (
      <div
        key={`chat-${activeFriend.watcherId}`}
        className="ep-dm-thread flex-1 min-h-0 flex flex-col relative ep-pane-push-in"
      >
        {/* Chat Header */}
        <header
          data-watch-stats-open={watchStatsOpen && Boolean(watchStats && watchStats.totalSeconds >= 60) ? "true" : "false"}
          style={
            {
              "--duo-left-rgb": resolveAvatarAccentRgb(myAvatarId),
              "--duo-right-rgb": resolveAvatarAccentRgb(peerAvatar),
            } as CSSProperties
          }
          className={`ep-dm-header-zone border-b border-white/[0.06] px-4 pb-2.5 flex flex-col shrink-0 ${
            standalone ? "pt-[52px]" : "pt-2.5"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-1 items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => openChat(null)}
              aria-label={isAr ? "العودة للأصدقاء" : "Back to friends"}
              className="ep-bar-icon-btn h-7 w-7 rounded-full bg-white/[0.05] hover:bg-white/[0.1] flex items-center justify-center text-secondary hover:text-white cursor-pointer shrink-0"
            >
              <AppChevronIcon size={13} direction="left" className="rtl:-scale-x-100" />
            </button>
            <button
              type="button"
              onClick={() => setProfileCardOpen(true)}
              className="flex items-center gap-2.5 min-w-0 text-start rounded-xl px-1 py-0.5 -ms-1 hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <FriendAvatar
                avatarId={peerAvatar}
                size={30}
                online={activeFriend.online}
                inRoom={activeFriend.inRoom}
              />
              <div className="min-w-0">
                <div className="flex items-center gap-[3px] min-w-0">
                  <span dir="auto" className="[unicode-bidi:isolate] text-[13px] font-semibold text-white truncate">
                    {friendPrefsByPeer[activeFriend.watcherId]?.nickname?.trim() || activeFriend.username}
                  </span>
                  <VerifiedBadge watcherId={activeFriend.watcherId} username={activeFriend.username} size="xs" />
                  {(activeFriend.peerMarkedCloseFriend || activeFriend.isCloseFriend || friendPrefsByPeer[activeFriend.watcherId]?.closeFriend) && (() => {
                    const isSelfCf = Boolean(
                      activeFriend.isCloseFriend || friendPrefsByPeer[activeFriend.watcherId]?.closeFriend,
                    );
                    const isPeerCf = Boolean(activeFriend.peerMarkedCloseFriend);
                    const cfTone = isPeerCf && isSelfCf ? "mutual" : isPeerCf ? "peer" : "self";
                    return (
                      <GlassHoverTip
                        label={
                          isPeerCf && isSelfCf
                            ? isAr
                              ? "أصدقاء مقربون متبادلون"
                              : "Mutual Close Friends"
                            : isPeerCf
                              ? isAr
                                ? "أضافك للأصدقاء المقربين"
                                : "Added you to Close Friends"
                              : isAr
                                ? "في أصدقائك المقربين"
                                : "In your Close Friends"
                        }
                      >
                        <span className="group/cf relative inline-flex shrink-0 items-center justify-center align-middle select-none">
                          <AppCloseFriendStarIcon
                            size={13}
                            tone={cfTone}
                            className={`transition-transform duration-150 group-hover/cf:scale-110 ${
                              isPeerCf
                                ? "drop-shadow-[0_0_6px_rgba(16,185,129,0.45)]"
                                : "drop-shadow-[0_0_6px_rgba(245,158,11,0.42)]"
                            }`}
                          />
                        </span>
                      </GlassHoverTip>
                    );
                  })()}
                </div>
                <div dir="auto" className="text-[11px] text-secondary truncate leading-tight rtl:text-right">
                  {activeFriend.customStatus || subtitle}
                </div>
              </div>
            </button>
          </div>

          <div ref={peerMenuRef} className="flex items-center gap-0.5 shrink-0 relative">
            {(bookmarkedMsgIdsByPeer[activeFriend.watcherId]?.length ?? 0) > 0 && (
              <GlassHoverTip
                label={
                  bookmarksOnly
                    ? isAr
                      ? "عرض كل الرسائل"
                      : "Show all messages"
                    : isAr
                      ? "الرسائل المحفوظة"
                      : "Saved bookmarks"
                }
              >
                <button
                  type="button"
                  onClick={() => setBookmarksOnly((v) => !v)}
                  aria-label={isAr ? "تصفية الرسائل المحفوظة" : "Filter bookmarked messages"}
                  className={`ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center cursor-pointer ${
                    bookmarksOnly ? "text-warn bg-warn/15" : "text-secondary hover:text-white"
                  }`}
                >
                  <AppBookmarkStarIcon size={13} active={bookmarksOnly} />
                </button>
              </GlassHoverTip>
            )}
            {watchStats && watchStats.totalSeconds >= 60 && (
              <GlassHoverTip
                label={isAr ? "شاهدتما معاً" : "Watched together"}
                detail={formatWatchTogetherDuration(watchStats.totalSeconds)}
              >
                <button
                  ref={watchStatsBtnRef}
                  type="button"
                  onClick={() => {
                    setPeerMenuOpen(false);
                    setWatchStatsOpen((v) => !v);
                  }}
                  aria-label={isAr ? "شاهدتما معاً" : "Watched together"}
                  className={`ep-bar-icon-btn h-7 w-7 rounded-full inline-flex items-center justify-center cursor-pointer transition-colors ${
                    watchStatsOpen ? "text-accent-bright" : "text-secondary hover:text-white"
                  }`}
                >
                  <AppWatchTogetherIcon size={15} />
                </button>
              </GlassHoverTip>
            )}

            {/* Contextual Action: Ask to join 👋 if peer is in room, else Invite if we are in room */}
            {activeFriend.online && activeFriend.inRoom && (
              <GlassHoverTip
                label={
                  activeKnockCooldownMs > 0
                    ? isAr
                      ? `انتظر ${Math.ceil(activeKnockCooldownMs / 1000)} ث`
                      : `Wait ${Math.ceil(activeKnockCooldownMs / 1000)}s`
                    : isAr
                      ? `اطلب من ${activeFriend.username} دعوتك`
                      : `Ask ${activeFriend.username} to invite you`
                }
              >
                <button
                  type="button"
                  disabled={activeKnockCooldownMs > 0}
                  onClick={() => {
                    if (sendKnock(activeFriend.watcherId)) {
                      setKnockNowMs(Date.now());
                    }
                  }}
                  className="ep-glass-pill ep-press h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium text-white cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  <AppHandWaveKnockIcon size={12} className="text-accent-bright" />
                  <span>
                    {activeKnockCooldownMs > 0
                      ? isAr
                        ? `تم الطلب (${Math.ceil(activeKnockCooldownMs / 1000)}ث)`
                        : `Knocked (${Math.ceil(activeKnockCooldownMs / 1000)}s)`
                      : isAr
                        ? "انضمام"
                        : "Join"}
                  </span>
                </button>
              </GlassHoverTip>
            )}

            {(!activeFriend.inRoom || !activeFriend.online) && (
              <GlassHoverTip
                label={
                  inActiveRoom
                    ? isAr
                      ? `دعوة ${activeFriend.username} لهذه الجلسة`
                      : `Invite ${activeFriend.username} to this party`
                    : isAr
                      ? `ابدأ جلسة مشاهدة وادعُ ${activeFriend.username}`
                      : `Start a watch party and invite ${activeFriend.username}`
                }
              >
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
                  className="ep-glass-pill ep-press h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium text-white cursor-pointer whitespace-nowrap"
                >
                  {inviteSentPeerId === activeFriend.watcherId ? (
                    <>
                      <AppCheckIcon size={11} className="text-ok" />
                      <span>{isAr ? "أُرسلت" : "Sent"}</span>
                    </>
                  ) : (
                    <>
                      <AppWatchInviteTicketIcon size={12} className="text-accent-bright" />
                      {!(activeFriend.online && activeFriend.inRoom) && (
                        <span>
                          {inActiveRoom
                            ? isAr
                              ? "دعوة"
                              : "Invite"
                            : isAr
                              ? "جلسة"
                              : "Party"}
                        </span>
                      )}
                    </>
                  )}
                </button>
              </GlassHoverTip>
            )}

            <button
              type="button"
              onClick={() => {
                setWatchStatsOpen(false);
                setPeerMenuOpen((v) => !v);
              }}
              aria-label={isAr ? "خيارات الصديق" : "Friend actions"}
              className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer"
            >
              <AppMoreHorizontalIcon size={14} />
            </button>

            {peerMenuPresence.mounted && (
              <div
                className={`ep-glass-submenu ${
                  peerMenuPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
                } absolute end-0 top-9 z-40 w-48 rounded-2xl p-1.5 shadow-xl`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setPeerMenuOpen(false);
                    setThreadSearchOpen((v) => !v);
                    requestAnimationFrame(() => threadSearchInputRef.current?.focus());
                  }}
                  className="w-full px-2.5 py-2 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                >
                  <AppSearchIcon size={13} className="text-secondary" />
                  <span>
                    {threadSearchOpen
                      ? isAr
                        ? "إخفاء البحث"
                        : "Hide search"
                      : isAr
                        ? "بحث في الرسائل"
                        : "Search messages"}
                  </span>
                </button>
                {inActiveRoom && activeFriend.online && activeFriend.inRoom && (
                  <button
                    type="button"
                    onClick={() => {
                      setPeerMenuOpen(false);
                      void sendPartyInviteInDm(activeFriend.watcherId);
                    }}
                    className="w-full px-2.5 py-2 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                  >
                    <AppWatchInviteTicketIcon size={13} className="text-accent-bright" />
                    <span>{isAr ? "دعوة إلى غرفتي" : "Invite to my room"}</span>
                  </button>
                )}
                {(() => {
                  const isCf = Boolean(
                    friendPrefsByPeer[activeFriend.watcherId]?.closeFriend ?? activeFriend.isCloseFriend,
                  );
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        setFriendPref(activeFriend.watcherId, { closeFriend: !isCf });
                        setPeerMenuOpen(false);
                      }}
                      className="w-full px-2.5 py-2 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                    >
                      <AppCloseFriendStarIcon size={13} tone={isCf ? "self" : "outline"} className="shrink-0" />
                      <span className="truncate">
                        {isCf
                          ? isAr
                            ? "إزالة من المقربين"
                            : "Remove Close Friend"
                          : isAr
                            ? "إضافة للمقربين"
                            : "Add to Close Friends"}
                      </span>
                    </button>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => {
                    const curMuted = Boolean(friendPrefsByPeer[activeFriend.watcherId]?.muted);
                    setFriendPref(activeFriend.watcherId, { muted: !curMuted });
                    setPeerMenuOpen(false);
                  }}
                  className="w-full px-2.5 py-2 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                >
                  <AppMuteFriendIcon size={13} muted={!friendPrefsByPeer[activeFriend.watcherId]?.muted} className="text-muted" />
                  <span>
                    {friendPrefsByPeer[activeFriend.watcherId]?.muted
                      ? isAr
                        ? "إلغاء الكتم"
                        : "Unmute notifications"
                      : isAr
                        ? "كتم الإشعارات"
                        : "Mute notifications"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPeerMenuOpen(false);
                    markThreadUnread(activeFriend.watcherId);
                  }}
                  className="w-full px-2.5 py-2 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                >
                  <AppMarkUnreadIcon size={13} className="text-muted" />
                  <span>{isAr ? "تحديد كغير مقروء" : "Mark as unread"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!confirmClearChat) {
                      setConfirmClearChat(true);
                      return;
                    }
                    setPeerMenuOpen(false);
                    setConfirmClearChat(false);
                    clearFriendChat(activeFriend.watcherId);
                    pushNote("info", isAr ? "تم مسح سجل الدردشة" : "Chat history cleared");
                  }}
                  className={`w-full px-2.5 py-2 rounded-xl text-start text-[12px] flex items-center gap-2 cursor-pointer transition-colors ${
                    confirmClearChat
                      ? "bg-warn/15 text-warn font-medium"
                      : "text-white/90 hover:bg-white/[0.08]"
                  }`}
                >
                  <AppTrashIcon size={13} className={confirmClearChat ? "text-warn" : "text-muted"} />
                  <span>
                    {confirmClearChat
                      ? isAr
                        ? "تأكيد المسح؟"
                        : "Confirm clear?"
                      : isAr
                        ? "مسح الدردشة"
                        : "Clear chat"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (confirmPeerAction !== "remove") {
                      setConfirmPeerAction("remove");
                      return;
                    }
                    setPeerMenuOpen(false);
                    setConfirmPeerAction(null);
                    void removeOrBlockFriend(activeFriend.watcherId, false);
                  }}
                  className={`w-full px-2.5 py-2 rounded-xl text-start text-[12px] flex items-center gap-2 cursor-pointer transition-colors ${
                    confirmPeerAction === "remove"
                      ? "bg-warn/15 text-warn font-medium"
                      : "text-white/90 hover:bg-white/[0.08]"
                  }`}
                >
                  <AppUserRemoveIcon size={13} className={confirmPeerAction === "remove" ? "text-warn" : "text-muted"} />
                  <span>
                    {confirmPeerAction === "remove"
                      ? isAr
                        ? "تأكيد الحذف؟"
                        : "Confirm remove?"
                      : isAr
                        ? "إزالة الصديق"
                        : "Remove friend"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (confirmPeerAction !== "block") {
                      setConfirmPeerAction("block");
                      return;
                    }
                    setPeerMenuOpen(false);
                    setConfirmPeerAction(null);
                    void removeOrBlockFriend(activeFriend.watcherId, true);
                  }}
                  className={`w-full px-2.5 py-2 rounded-xl text-start text-[12px] flex items-center gap-2 cursor-pointer transition-colors ${
                    confirmPeerAction === "block"
                      ? "bg-bad/20 text-bad font-semibold"
                      : "text-bad hover:bg-bad/10"
                  }`}
                >
                  <AppShieldBlockIcon size={13} />
                  <span>
                    {confirmPeerAction === "block"
                      ? isAr
                        ? "تأكيد الحظر؟"
                        : "Confirm block?"
                      : isAr
                        ? "حظر المستخدم"
                        : "Block user"}
                  </span>
                </button>
              </div>
            )}
          </div>
          </div>

          {watchStats && watchStats.totalSeconds >= 60 && (
            <AnimatedCollapse open={watchStatsOpen} variant="liquid" durationMs={260}>
              <div ref={watchStatsPopoverRef}>
                <WatchTogetherStatsPopover
                record={watchStats}
                myName={myUsername || (isAr ? "أنت" : "You")}
                myAvatarId={myAvatarId}
                peerName={activeFriend.username}
                peerAvatarId={peerAvatar}
                peerWatcherId={activeFriend.watcherId}
                sharingDisabled={watchSharedPeerId === activeFriend.watcherId}
                sharedJustNow={watchSharedPeerId === activeFriend.watcherId}
                onShare={() => {
                  void sendWatchTogetherCardInDm(activeFriend.watcherId).then((ok) => {
                    if (ok) {
                      setWatchSharedPeerId(activeFriend.watcherId);
                      setTimeout(
                        () =>
                          setWatchSharedPeerId((prev) =>
                            prev === activeFriend.watcherId ? null : prev,
                          ),
                        3000,
                      );
                      setWatchStatsOpen(false);
                    }
                  });
                }}
                />
              </div>
            </AnimatedCollapse>
          )}
        </header>

        {/* In-thread Offline Banner & Search Bar */}
        <AnimatedCollapse
          open={presenceConnectionState === "offline"}
          variant="liquid"
          durationMs={260}
          className="shrink-0"
          innerClassName="px-3.5 pt-2"
        >
          <div
            role="status"
            className="ep-offline-status-strip px-3 py-2 flex items-center justify-between gap-2.5 text-[11.5px]"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <AppOfflineSignalIcon size={15} className="shrink-0" />
              <span className="truncate">
                <span className="font-medium text-white/90">
                  {isAr ? "غير متصل" : "Offline"}
                </span>
                <span className="text-white/50">
                  {isAr
                    ? " · ستُرسل الرسائل عند عودة الاتصال"
                    : " · messages will queue and send once reconnected"}
                </span>
              </span>
            </span>
            <button
              type="button"
              onClick={() => void presenceReconnect().catch(() => undefined)}
              className="ep-press px-2.5 py-0.5 rounded-full text-[10.5px] font-medium bg-white/[0.06] text-white/80 hover:text-white hover:bg-white/[0.12] cursor-pointer shrink-0 whitespace-nowrap"
            >
              {isAr ? "إعادة" : "Retry"}
            </button>
          </div>
        </AnimatedCollapse>

        <AnimatedCollapse open={threadSearchOpen} variant="liquid" durationMs={190}>
          <div className="px-4 pt-2 pb-1 shrink-0 space-y-1.5">
            <div className="ep-add-capsule h-8 rounded-full px-3 flex items-center gap-2">
              <AppSearchIcon size={12} className="text-muted shrink-0" />
              <input
                ref={threadSearchInputRef}
                type="text"
                value={threadSearchQuery}
                onChange={(e) => setThreadSearchQuery(e.target.value)}
                placeholder={isAr ? "بحث في المحادثة…" : "Search in conversation…"}
                aria-label={isAr ? "بحث في المحادثة" : "Search in conversation"}
                className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12px] text-white placeholder:text-muted/70"
              />
              {threadSearchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setThreadSearchQuery("");
                    setThreadSearchResults(null);
                  }}
                  aria-label={isAr ? "مسح البحث" : "Clear search"}
                  className="text-muted hover:text-white cursor-pointer"
                >
                  <AppCloseIcon size={10} />
                </button>
              )}
            </div>
            {threadSearchResults !== null && (
              <div className="ep-menu-scroll max-h-36 overflow-y-auto rounded-xl bg-white/[0.04] p-1 space-y-0.5">
                {threadSearchResults.length === 0 ? (
                  <div className="px-2.5 py-2 text-[11px] text-muted text-center">
                    {isAr ? "لا توجد رسائل مطابقة" : "No matching messages"}
                  </div>
                ) : (
                  threadSearchResults.map((res) => (
                    <button
                      key={res.id}
                      type="button"
                      onClick={() => {
                        if (msgRefs.current[res.id]) {
                          scrollToMsg(res.id);
                          setThreadSearchOpen(false);
                        } else if (activeThread?.hasMore) {
                          void loadOlderMessages(activeFriend.watcherId);
                          pushNote(
                            "info",
                            isAr ? "جارٍ تحميل الرسائل الأقدم…" : "Loading older messages…",
                          );
                        } else {
                          pushNote("info", `${res.sender}: ${res.text.slice(0, 80)}`);
                        }
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-start cursor-pointer space-y-0.5"
                    >
                      <div className="flex items-center justify-between text-[10px] text-muted">
                        <span className="font-medium text-white/80">
                          {res.isSelf ? (isAr ? "أنت" : "You") : res.sender}
                        </span>
                        <span
                          title={formatChatFullDateTime(res.timestampMs)}
                          className="num"
                        >
                          {formatChatDateTime(res.timestampMs)}
                        </span>
                      </div>
                      <div dir="auto" className="[unicode-bidi:isolate] text-[11.5px] text-secondary truncate">
                        {formatMessagePreview(res) || res.text}
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </AnimatedCollapse>

        {/* Messages Feed */}
        <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={feedRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            const atBottom = distFromBottom < 48;
            wasAtBottomRef.current = atBottom;
            setIsScrolledUp(distFromBottom > 120);
            if (atBottom) {
              setUnseenWhileScrolledUp(0);
              if (typeof document === "undefined" || document.hasFocus()) {
                markThreadRead(activeFriend.watcherId);
              }
            }
            if (el.scrollTop < 60 && activeThread?.hasMore && !activeThread.loadingMore) {
              scrollAnchorRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
              void loadOlderMessages(activeFriend.watcherId);
            }
          }}
          className="ep-menu-scroll flex-1 min-h-0 overflow-y-auto px-4 pt-3 pb-4"
        >
          {activeThread?.hasMore && (
            <div className="text-center pb-2">
              <button
                type="button"
                disabled={activeThread.loadingMore}
                onClick={() => {
                  const el = feedRef.current;
                  if (el) scrollAnchorRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
                  void loadOlderMessages(activeFriend.watcherId);
                }}
                className="ep-bar-pill h-6.5 px-3 rounded-full text-[11px] text-secondary hover:text-white cursor-pointer disabled:opacity-50"
              >
                {activeThread.loadingMore
                  ? isAr
                    ? "جارٍ التحميل…"
                    : "Loading…"
                  : isAr
                    ? "تحميل الرسائل الأقدم"
                    : "Load earlier messages"}
              </button>
            </div>
          )}

          {!activeThread?.loaded && activeMessages.length === 0 ? (
            <div className="space-y-3 py-4 px-1">
              <div className="ep-glass-shimmer h-9 w-2/3 rounded-2xl bg-white/[0.055]" />
              <div className="ep-glass-shimmer h-9 w-1/2 rounded-2xl bg-white/[0.07] ms-auto" />
              <div className="ep-glass-shimmer h-12 w-3/4 rounded-2xl bg-white/[0.055]" />
            </div>
          ) : activeMessages.length === 0 ? (
            <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center px-6 py-8">
              <FriendAvatar
                avatarId={peerAvatar}
                size={46}
                online={activeFriend.online}
                inRoom={activeFriend.inRoom}
              />
              <p className="text-[13px] font-medium text-white/90 mt-3">
                {bookmarksOnly
                  ? isAr
                    ? "لا توجد رسائل محفوظة"
                    : "No bookmarked messages"
                  : isAr
                    ? `سلّم على ${activeFriend.username}`
                    : `Say hi to ${activeFriend.username}`}
              </p>
              <p className="text-[11.5px] text-muted mt-1 max-w-[220px]">
                {bookmarksOnly
                  ? isAr
                    ? "احفظ الرسائل المهمة للوصول إليها بسرعة هنا."
                    : "Bookmark important messages to find them quickly here."
                  : isAr
                    ? "الرسائل الخاصة سريعة وآمنة."
                    : "Direct messages are private and fast."}
              </p>
              {!bookmarksOnly && (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void sendDirectMessage(activeFriend.watcherId, isAr ? "أهلاً! 👋" : "Hey! 👋")}
                    className="ep-bar-pill ep-press h-7.5 px-3 rounded-full text-[11.5px] font-medium text-white/90 hover:text-white cursor-pointer"
                  >
                    {isAr ? "👋 أهلاً" : "👋 Say hi"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendPartyInviteInDm(activeFriend.watcherId)}
                    className="ep-glass-pill ep-press h-7.5 px-3 rounded-full inline-flex items-center gap-1.5 text-[11.5px] font-medium text-white cursor-pointer"
                  >
                    <AppWatchInviteTicketIcon size={12} className="text-accent-bright" />
                    <span>{isAr ? "بدء جلسة مشاهدة" : "Start Watch Party"}</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            groupMessagesByDay(activeMessages).map((dayGroup) => (
              <div key={dayGroup.dayKey} className="relative">
                <div className="my-2 flex items-center justify-center select-none">
                  <span
                    title={formatChatFullDate(dayGroup.dayTimestampMs)}
                    className="ep-chat-day-pill px-3 py-0.5 rounded-full text-[10.5px] font-medium text-white/85 shadow-sm"
                  >
                    {formatChatDayLabel(dayGroup.dayTimestampMs)}
                  </span>
                </div>
                {dayGroup.items.map(({ msg, index: idx }, itemIdx) => {
                  const prev = idx > 0 ? activeMessages[idx - 1] : null;

                  const showTimeDivider =
                    itemIdx > 0 && (!prev || msg.timestampMs - prev.timestampMs > 5 * 60_000);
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
                        {isAr ? "جديد" : "New"}
                      </span>
                      <span className="h-px flex-1 bg-accent/35" />
                    </div>
                  )}

                  {showTimeDivider && !showUnreadDivider && (
                    <div className="my-2 text-center select-none">
                      <span
                        title={formatChatFullDateTime(msg.timestampMs)}
                        className="px-2 py-0.5 text-[10.5px] font-medium text-muted/75 num"
                      >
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
                    {msg.replyToId && (
                      replyParent ? (
                        <button
                          type="button"
                          onClick={() => scrollToMsg(replyParent.id)}
                          className={`mb-1 max-w-[82%] px-2.5 py-1 rounded-xl bg-white/[0.05] hover:bg-white/[0.09] text-start text-[11px] text-secondary truncate cursor-pointer flex items-center gap-1.5 ${
                            msg.isSelf ? "self-end" : "self-start"
                          }`}
                        >
                          <PlayerReplyIcon size={10} className="text-accent-bright shrink-0" />
                          <span className="font-medium text-white/80 shrink-0">
                            {replyParent.isSelf ? (isAr ? "أنت" : "You") : activeFriend.username}:
                          </span>
                          <span dir="auto" className="truncate">
                            {formatMessagePreview(replyParent) || replyParent.text}
                          </span>
                        </button>
                      ) : activeThread?.hasMore ? (
                        <button
                          type="button"
                          onClick={() => void loadOlderMessages(activeFriend.watcherId)}
                          className={`mb-1 max-w-[82%] px-2.5 py-1 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-start text-[10.5px] text-muted italic truncate cursor-pointer flex items-center gap-1.5 ${
                            msg.isSelf ? "self-end" : "self-start"
                          }`}
                        >
                          <PlayerReplyIcon size={10} className="text-muted shrink-0" />
                          <span>
                            {isAr ? "رسالة أقدم · تحميل السابق" : "Older message · Load earlier"}
                          </span>
                        </button>
                      ) : (
                        <div
                          className={`mb-1 max-w-[82%] px-2.5 py-1 rounded-xl bg-white/[0.035] text-start text-[10.5px] text-muted/80 italic truncate flex items-center gap-1.5 select-none ${
                            msg.isSelf ? "self-end" : "self-start"
                          }`}
                        >
                          <PlayerReplyIcon size={10} className="text-muted/70 shrink-0" />
                          <span>{isAr ? "تم حذف الرسالة الأصلية" : "Original message deleted"}</span>
                        </div>
                      )
                    )}

                    <div
                      className={`relative max-w-[84%] ${msg.isSelf ? "self-end" : "self-start"}`}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setContextMenu({ x: e.clientX, y: e.clientY, msg });
                      }}
                    >
                      {/* Hover Quick Actions Pill (edge-safe top/bottom placement with hover-bridge) */}
                      <div
                        className={`opacity-0 group-hover/msg:opacity-100 pointer-events-none group-hover/msg:pointer-events-auto transition-opacity duration-150 delay-100 group-hover/msg:delay-0 absolute ${
                          idx === 0 ? "top-full pt-1.5" : "-top-8 pb-2"
                        } ${msg.isSelf ? "end-0" : "start-0"} z-20`}
                      >
                      <div className="ep-chat-hover-pill h-7 px-1.5 rounded-full flex items-center gap-0.5">
                        {chatQuickReactions.slice(0, 3).map((em) => (
                          <button
                            key={em}
                            type="button"
                            onClick={() => toggleDmReaction(activeFriend.watcherId, msg.id, em)}
                            className="h-5 w-5 rounded-full hover:bg-white/[0.12] text-[11.5px] flex items-center justify-center cursor-pointer transition-transform duration-150 hover:scale-115"
                          >
                            {em}
                          </button>
                        ))}
                        <button
                          type="button"
                          aria-label={isAr ? "المزيد من التفاعلات" : "More reactions"}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => {
                            setEmojiPickerOpen(false);
                            setStickerPickerOpen(false);
                            setReactingToMsgId((cur) => (cur === msg.id ? null : msg.id));
                          }}
                          className="h-5 w-5 rounded-full hover:bg-white/[0.12] text-secondary hover:text-white flex items-center justify-center cursor-pointer"
                        >
                          <AppPlusIcon size={10} />
                        </button>
                        <button
                          type="button"
                          aria-label={isAr ? "رد" : "Reply"}
                          onClick={() => {
                            setEditingMsg(null);
                            setEditDraft("");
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
                            aria-label={isAr ? "تعديل" : "Edit"}
                            onClick={() => handleStartEdit(msg)}
                            className="h-5 w-5 rounded-full hover:bg-white/[0.12] text-secondary hover:text-white flex items-center justify-center cursor-pointer"
                          >
                            <AppEditIcon size={11} />
                          </button>
                        )}
                        {msg.isSelf && (
                          <button
                            type="button"
                            aria-label={isAr ? "حذف" : "Delete"}
                            onClick={() => handleScheduleUndoDelete(activeFriend.watcherId, msg)}
                            className="h-5 w-5 rounded-full hover:bg-bad/20 text-secondary hover:text-bad flex items-center justify-center cursor-pointer"
                          >
                            <AppTrashIcon size={11} />
                          </button>
                        )}
                      </div>
                      </div>

                      {msg.kind === "watchTogetherCard" && msg.watchCard ? (
                        <WatchTogetherCard
                          card={msg.watchCard}
                          myName={myUsername || (isAr ? "أنت" : "You")}
                          myAvatarId={myAvatarId}
                          peerName={activeFriend.username}
                          peerAvatarId={peerAvatar}
                          peerWatcherId={activeFriend.watcherId}
                        />
                      ) : msg.kind === "partyInvite" && msg.invite ? (
                        <DmPartyInviteCard
                          invite={msg.invite}
                          joined={isTicketCurrentRoom}
                          onJoin={() => void acceptDmPartyInvite(msg.invite!, msg.id)}
                        />
                      ) : msg.kind === "image" && msg.mediaMeta ? (
                        <DmImageBubble
                          mediaMeta={msg.mediaMeta}
                          onOpenLightbox={(url) => setLightboxUrl(url)}
                        />
                      ) : msg.kind === "voice" && msg.mediaMeta ? (
                        <div
                          className={`px-3 py-2 ${getBubbleRadiusClass(msg.isSelf, groupPos)} ${
                            msg.isSelf ? "ep-chat-bubble-out text-white" : "ep-chat-bubble-in text-primary"
                          }`}
                        >
                          <DmVoiceNoteBubble mediaMeta={msg.mediaMeta} timestampMs={msg.timestampMs} />
                        </div>
                      ) : msg.kind === "sticker" && msg.stickerId ? (
                        <DmStickerBubble stickerId={msg.stickerId} />
                      ) : (
                        <div
                          title={
                            isAr
                              ? `${formatChatFullDateTime(msg.timestampMs)} · نقر مزدوج لـ ❤️`
                              : `${formatChatFullDateTime(msg.timestampMs)} · Double-click to ❤️`
                          }
                          onDoubleClick={(e) => {
                            if ((e.target as HTMLElement).closest("button")) return;
                            toggleDmReaction(activeFriend.watcherId, msg.id, "❤️");
                          }}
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
                          <div dir="auto" className="[unicode-bidi:isolate]">
                            <DmMessageTokens
                              text={msg.text}
                              revealedSpoilers={revealedSpoilers}
                              onRevealSpoiler={(k) =>
                                setRevealedSpoilers((prev) => ({ ...prev, [k]: !prev[k] }))
                              }
                              onOpenExternalLink={handleOpenExternalLink}
                            />
                          </div>
                          <DmLinkPreviewCard text={msg.text} onOpenUrl={handleOpenExternalLink} />
                        </div>
                      )}
                    </div>

                    <DmReactionBadge
                      entries={reactionEntries}
                      isSelf={msg.isSelf}
                      isJumboEmoji={isJumboEmoji}
                      selfName={selfName}
                      onToggle={(em) => toggleDmReaction(activeFriend.watcherId, msg.id, em)}
                    />

                    {/* Edited / Delivery / Seen receipt */}
                    {(msg.editedAtMs || isLastSelf || msg.delivery === "failed") && (
                      <div
                        className={`mt-0.5 flex items-center gap-1.5 text-[10px] text-muted select-none ${
                          msg.isSelf ? "justify-end pe-0.5" : "justify-start ps-0.5"
                        }`}
                      >
                        {msg.editedAtMs && (
                          <span title={`${isAr ? "تم التعديل" : "Edited"} ${formatChatFullDateTime(msg.editedAtMs)}`}>
                            {isAr ? "معدّل" : "Edited"}
                          </span>
                        )}
                        {msg.delivery === "failed" && (
                          <span className="inline-flex items-center gap-1.5">
                            <span className="text-bad">
                              {isAr ? "فشل الإرسال" : "Failed to send"}
                            </span>
                            <button
                              type="button"
                              onClick={() => void retryDirectMessage(activeFriend.watcherId, msg.id)}
                              className="inline-flex items-center gap-0.5 text-accent-bright hover:text-white cursor-pointer font-medium"
                            >
                              <AppRetryCircularIcon size={10} />
                              <span>{isAr ? "إعادة" : "Retry"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => discardFailedMessage(activeFriend.watcherId, msg.id)}
                              className="text-muted hover:text-bad cursor-pointer"
                            >
                              {isAr ? "تجاهل" : "Discard"}
                            </button>
                          </span>
                        )}
                        {isLastSelf && msg.delivery !== "failed" && (
                          <>
                            {msg.delivery === "sending" && (
                              <span>{isAr ? "جارٍ الإرسال…" : "Sending…"}</span>
                            )}
                            {msg.delivery !== "sending" &&
                              (isPeerSeen ? (
                                <span className="text-accent-bright/90">
                                  {isAr ? `قرأها ${activeFriend.username}` : `Seen by ${activeFriend.username}`}
                                </span>
                              ) : msg.delivery === "queued" ? (
                                <span className="inline-flex items-center gap-1 text-secondary">
                                  <AppQueuedClockIcon size={10} />
                                  <span>{isAr ? "معلّقة (غير متصل)" : "Sent (Offline)"}</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1">
                                  <PlayerMessageReceiptIcon size={10} />
                                  <span>{isAr ? "وصلت" : "Delivered"}</span>
                                </span>
                              ))}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
                })}
              </div>
            ))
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
        {isScrolledUp && (
          <GlassHoverTip
            label={isAr ? "الانتقال لآخر الرسائل" : "Jump to latest"}
            className="absolute bottom-3 end-3.5 z-10 inline-flex"
          >
            <button
              type="button"
              aria-label={isAr ? "الانتقال لآخر الرسائل" : "Jump to latest messages"}
              onClick={() => {
                const el = feedRef.current;
                if (!el) return;
                wasAtBottomRef.current = true;
                setIsScrolledUp(false);
                setUnseenWhileScrolledUp(0);
                el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                if (activeFriend) {
                  trimThreadToRecent(activeFriend.watcherId);
                  markThreadRead(activeFriend.watcherId);
                }
              }}
              className={`ep-glass-liquid-pill ep-press anim-pop-in h-8 rounded-full flex items-center justify-center gap-1.5 text-white/90 hover:text-white cursor-pointer ${
                unseenWhileScrolledUp > 0 ? "px-3" : "w-8"
              }`}
            >
              {unseenWhileScrolledUp > 0 && (
                <span className="text-[11px] font-semibold text-accent-bright num whitespace-nowrap">
                  {isAr ? `${unseenWhileScrolledUp} جديد` : `${unseenWhileScrolledUp} new`}
                </span>
              )}
              <AppChevronIcon size={14} direction="down" />
            </button>
          </GlassHoverTip>
        )}
        {pendingDelete && activeFriend && pendingDelete.peerId === activeFriend.watcherId && (
          <div className="absolute bottom-3 start-3.5 z-10 ep-glass-submenu anim-pop-in h-8 px-3 rounded-full inline-flex items-center gap-2 text-[11.5px] shadow-xl">
            <span className="text-secondary">{isAr ? "تم حذف الرسالة" : "Message deleted"}</span>
            <button
              type="button"
              onClick={() => {
                window.clearTimeout(pendingDelete.timer);
                setPendingDelete(null);
                playSoundCue("dmDeleteUndo");
              }}
              className="inline-flex items-center gap-1 font-semibold text-accent-bright hover:text-white cursor-pointer whitespace-nowrap"
            >
              <AppUndoArrowIcon size={12} />
              <span>{isAr ? "تراجع" : "Undo"}</span>
            </button>
          </div>
        )}
        </div>

        {/* Composer — or Read-Only notice if no longer friends */}
        {isPeerRemoved ? (
          <div className="px-4 pb-5 pt-2.5 shrink-0">
            <div className="rounded-2xl bg-white/[0.04] border border-white/[0.06] px-3.5 py-2.5 text-center text-[11.5px] text-muted">
              {isAr
                ? "لم تعودا صديقين — المحادثة للقراءة فقط."
                : "You are no longer friends — conversation is read-only."}
            </div>
          </div>
        ) : (
        <div ref={emojiMenuRef} className="ep-chat-composer-zone px-4 pb-5 pt-2.5 shrink-0 relative">
          <AnimatedCollapse open={Boolean(replyingToMsg || editingMsg)} variant="liquid" durationMs={240}>
            <div className="mb-2 px-3 py-1.5 rounded-xl bg-white/[0.06] flex items-center justify-between gap-2 text-[11.5px]">
              <div className="min-w-0 flex items-center gap-1.5">
                {editingMsg ? (
                  <>
                    <AppEditIcon size={11} className="text-accent-bright shrink-0" />
                    <span className="text-accent-bright font-medium shrink-0">
                      {isAr ? "تعديل:" : "Editing:"}
                    </span>
                    <span dir="auto" className="text-secondary truncate">{editingMsg.text}</span>
                  </>
                ) : replyingToMsg ? (
                  <>
                    <PlayerReplyIcon size={11} className="text-accent-bright shrink-0" />
                    <span className="text-accent-bright font-medium shrink-0">
                      {replyingToMsg.isSelf ? (isAr ? "أنت" : "You") : activeFriend.username}:
                    </span>
                    <span dir="auto" className="text-secondary truncate">
                      {formatMessagePreview(replyingToMsg) || replyingToMsg.text}
                    </span>
                  </>
                ) : null}
              </div>
              <button
                type="button"
                aria-label={isAr ? "إلغاء" : "Cancel"}
                onClick={() => {
                  if (editingMsg) {
                    setEditingMsg(null);
                    setEditDraft("");
                  }
                  setReplyingToMsg(null);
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
              } absolute bottom-full mb-2 left-4 right-4 z-30 p-2.5 rounded-2xl shadow-xl`}
            >
              <EmojiPickerTray
                onSelectEmoji={(em) => {
                  if (reactingToMsgId && activeFriend) {
                    toggleDmReaction(activeFriend.watcherId, reactingToMsgId, em);
                    setReactingToMsgId(null);
                  } else {
                    handleInsertEmoji(em);
                  }
                }}
                categoryAriaLabel={isAr ? "فئة رموز الدردشة" : "Friend chat emoji category"}
                searchInputId="dm-emoji-search"
                searchInputName="dmEmojiSearch"
              />
            </div>
          )}

          {stickerPresence.mounted && (
            <div
              className={`ep-glass-submenu ${
                stickerPresence.exiting ? "ep-popover-bloom-out pointer-events-none" : "ep-popover-bloom"
              } absolute bottom-full mb-2 left-4 right-4 z-30 p-2.5 rounded-2xl shadow-xl`}
            >
              <div className="grid grid-cols-4 gap-1.5">
                {DM_MOVIE_STICKERS.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => {
                      setStickerPickerOpen(false);
                      void sendMovieSticker(activeFriend.watcherId, st.id, replyingToMsg?.id ?? null);
                      if (replyingToMsg) setReplyingToMsg(null);
                    }}
                    className="ep-press rounded-xl border border-white/[0.08] bg-white/[0.04] hover:bg-white/[0.1] p-2 flex flex-col items-center gap-1 cursor-pointer"
                  >
                    <span className="text-2xl leading-none">{st.emoji}</span>
                    <span className="text-[10px] text-secondary truncate w-full text-center">
                      {isAr ? (st.labelAr ?? st.label) : st.label}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <AnimatedCollapse open={Boolean(pendingImage)} variant="liquid" durationMs={220}>
            {pendingImage && (
              <div className="mb-2 flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl bg-white/[0.05] border border-white/[0.1]">
                <div className="flex flex-1 items-center gap-2 min-w-0">
                  <img
                    src={pendingImage.objectUrl}
                    alt={isAr ? "صورة معلّقة للرفع" : "Pending upload"}
                    className={`h-10 w-10 rounded-lg object-cover ${pendingImage.spoiler ? "blur-sm" : ""}`}
                  />
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-white truncate">
                      {isAr
                        ? `صورة مؤقتة · ${Math.round(pendingImage.byteLen / 1024)} KB`
                        : `Ephemeral Photo · ${Math.round(pendingImage.byteLen / 1024)} KB`}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingImage((p) => (p ? { ...p, spoiler: !p.spoiler } : null))
                      }
                      className={`inline-flex items-center gap-1 text-[10px] cursor-pointer ${
                        pendingImage.spoiler ? "text-amber-300" : "text-muted hover:text-white"
                      }`}
                    >
                      <AppSpoilerBlurIcon size={10} />
                      <span>
                        {pendingImage.spoiler
                          ? isAr
                            ? "تحذير حرق مفعّل"
                            : "Spoiler ON"
                          : isAr
                            ? "تحديد كحرق"
                            : "Mark as Spoiler"}
                      </span>
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleSendPendingImage}
                    className="ep-glass-primary-pill ep-press h-7 px-3 rounded-full text-[11px] font-semibold text-white cursor-pointer whitespace-nowrap"
                  >
                    {isAr ? "إرسال الصورة" : "Send Photo"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingImage(null)}
                    aria-label={isAr ? "إلغاء الصورة" : "Cancel photo"}
                    className="h-7 w-7 rounded-full hover:bg-white/[0.08] flex items-center justify-center text-muted hover:text-white cursor-pointer"
                  >
                    <AppCloseIcon size={10} />
                  </button>
                </div>
              </div>
            )}
          </AnimatedCollapse>

          <AnimatedCollapse open={Boolean(mediaErr)} variant="liquid" durationMs={240} innerClassName="pb-1.5">
            {mediaErrPayload.value && (
              <div className="ep-glass-error-inline px-2.5 py-1.5 rounded-xl text-[11px] text-rose-100/95 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <AppAlertIcon variant="error" size={13.5} className="text-rose-300 shrink-0" />
                  <span className="truncate">{mediaErrPayload.value}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setMediaErr(null)}
                  aria-label={isAr ? "إغلاق الخطأ" : "Dismiss media error"}
                  className="text-rose-200/75 hover:text-white cursor-pointer shrink-0"
                >
                  <AppCloseIcon size={10} />
                </button>
              </div>
            )}
          </AnimatedCollapse>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleAttachImageBlob(f);
            }}
          />

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer?.files?.[0];
              if (f && f.type.startsWith("image/")) void handleAttachImageBlob(f);
            }}
            className="flex items-end gap-2"
          >
            <div
              data-expanded={composerExpanded || Boolean(replyingToMsg || editingMsg) ? "true" : "false"}
              className="ep-chat-composer-surface flex-1 min-w-0 flex items-end gap-1 p-1.5"
            >
              <GlassHoverTip label={isAr ? "رموز تعبيرية" : "Emoji"}>
                <button
                  type="button"
                  aria-label={isAr ? "رموز تعبيرية" : "Emojis"}
                  aria-pressed={emojiPickerOpen}
                  onClick={() => {
                    setStickerPickerOpen(false);
                    setEmojiPickerOpen((v) => !v);
                  }}
                  className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-colors duration-150 ${
                    emojiPickerOpen
                      ? "text-accent-soft bg-white/[0.09]"
                      : "text-muted hover:text-white hover:bg-white/[0.06]"
                  }`}
                >
                  <PlayerSmileIcon size={15} />
                </button>
              </GlassHoverTip>
              <div ref={attachMenuRef} className="relative shrink-0">
                <GlassHoverTip label={isAr ? "إرسال صورة أو ملصقات أفلام" : "Send photo or Movie Stickers"}>
                  <button
                    type="button"
                    aria-label={isAr ? "مرفقات إضافية" : "More attachments"}
                    aria-expanded={attachMenuOpen}
                    onClick={() => {
                      setEmojiPickerOpen(false);
                      setAttachMenuOpen((v) => !v);
                    }}
                    className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-colors duration-150 ${
                      attachMenuOpen || stickerPickerOpen
                        ? "text-accent-soft bg-white/[0.09]"
                        : "text-muted hover:text-white hover:bg-white/[0.06]"
                    }`}
                  >
                    <AppPlusIcon size={14} />
                  </button>
                </GlassHoverTip>
                {attachMenuPresence.mounted && (
                  <div
                    className={`ep-glass-submenu ${
                      attachMenuPresence.exiting ? "ep-popover-bloom-out pointer-events-none" : "ep-popover-bloom"
                    } absolute start-0 bottom-9 z-40 w-44 rounded-2xl p-1.5 shadow-xl space-y-0.5`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl text-start text-[12px] text-white/90 hover:text-white flex items-center gap-2 cursor-pointer"
                    >
                      <AppPlusIcon size={13} className="text-accent-soft shrink-0" />
                      <span>{isAr ? "إرسال صورة" : "Send photo"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        setEmojiPickerOpen(false);
                        setStickerPickerOpen((v) => !v);
                      }}
                      className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl text-start text-[12px] text-white/90 hover:text-white flex items-center gap-2 cursor-pointer"
                    >
                      <AppStickerSparkIcon size={13} className="text-accent-soft shrink-0" />
                      <span>{isAr ? "ملصقات أفلام" : "Movie Stickers"}</span>
                    </button>
                  </div>
                )}
              </div>
              {recordingVoice ? (
                <div className="flex-1 min-w-0 h-7 px-1.5 flex items-center gap-2 text-[12px]">
                  <span className="h-2 w-2 rounded-full bg-bad animate-pulse shrink-0" />
                  <span dir="ltr" className="num font-medium text-white/95 shrink-0">
                    {`0:${String(Math.min(30, recordSeconds)).padStart(2, "0")} / 0:30`}
                  </span>
                  <span className="text-[11px] text-muted truncate">
                    {isAr ? "Enter للإرسال · Esc للإلغاء" : "Enter to send · Esc to cancel"}
                  </span>
                </div>
              ) : (
                <textarea
                  ref={composerRef}
                  rows={1}
                  dir="auto"
                  value={activeDraft}
                  maxLength={1000}
                  onChange={(e) => handleComposerChange(e.target.value)}
                  onBlur={() => {
                    if (activeFriend && !editingMsg) {
                      lastTypingPingRef.current = 0;
                      notifyTyping(activeFriend.watcherId, false);
                    }
                  }}
                  onKeyDown={handleComposerKeyDown}
                  onPaste={(e) => {
                    const items = e.clipboardData?.items;
                    if (!items) return;
                    for (const it of Array.from(items)) {
                      if (it.type.startsWith("image/")) {
                        const file = it.getAsFile();
                        if (file) {
                          e.preventDefault();
                          void handleAttachImageBlob(file);
                          break;
                        }
                      }
                    }
                  }}
                  placeholder={
                    pendingImage && !editingMsg
                      ? (isAr ? "أضف تعليقاً أو اضغط إرسال…" : "Add a message or send photo…")
                      : (isAr ? `راسل ${activeFriend.username}` : `Message ${activeFriend.username}`)
                  }
                  aria-label={isAr ? `راسل ${activeFriend.username}` : `Message ${activeFriend.username}`}
                  className={`flex-1 min-w-0 bg-transparent resize-none text-[13.5px] leading-[1.45] py-1 px-0.5 text-primary placeholder:text-muted/65 focus:outline-none max-h-[112px] ep-menu-scroll select-text ${
                    !activeDraft ? "whitespace-nowrap overflow-hidden text-ellipsis" : ""
                  }`}
                />
              )}
              {activeDraft.length >= 800 && (
                <span
                  className={`text-[10px] num pe-1.5 pb-1.5 shrink-0 ${
                    activeDraft.length >= 960 ? "text-warn" : "text-muted"
                  }`}
                >
                  {activeDraft.length}/1000
                </span>
              )}
              {recordingVoice && (
                <GlassHoverTip label={isAr ? "إلغاء التسجيل" : "Cancel recording"}>
                  <button
                    type="button"
                    aria-label={isAr ? "إلغاء الرسالة الصوتية" : "Cancel voice note"}
                    onClick={cancelVoiceRecord}
                    className="h-7 w-7 rounded-full flex items-center justify-center shrink-0 cursor-pointer text-muted hover:text-white hover:bg-white/[0.08] transition-colors duration-150"
                  >
                    <AppCloseIcon size={12} />
                  </button>
                </GlassHoverTip>
              )}
              <GlassHoverTip
                label={
                  recordingVoice
                    ? isAr
                      ? "إيقاف وإرسال (بحد أقصى 30 ثانية)"
                      : "Stop & send (max 30s)"
                    : isAr
                      ? "رسالة صوتية (بحد أقصى 30 ثانية)"
                      : "Voice note (max 30s)"
                }
              >
                <button
                  type="button"
                  aria-label={
                    recordingVoice
                      ? isAr
                        ? "إيقاف وإرسال الرسالة الصوتية"
                        : "Stop & send voice note"
                      : isAr
                        ? "تسجيل رسالة صوتية"
                        : "Record voice note"
                  }
                  onClick={() => void handleToggleVoiceRecord()}
                  className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-colors duration-150 ${
                    recordingVoice
                      ? "text-bad bg-bad/20 ep-rec-halo"
                      : "text-muted hover:text-white hover:bg-white/[0.06]"
                  }`}
                >
                  <AppVoiceNoteMicIcon size={15} />
                </button>
              </GlassHoverTip>
            </div>

            <GlassHoverTip
              label={
                editingMsg
                  ? isAr
                    ? "حفظ"
                    : "Save"
                  : isAr
                    ? "إرسال"
                    : "Send"
              }
              disabled={!(activeDraft.trim() || (pendingImage && !editingMsg))}
            >
              <button
                type="button"
                disabled={!(activeDraft.trim() || (pendingImage && !editingMsg))}
                onClick={handleSendComposer}
                data-ready={activeDraft.trim().length > 0 || (pendingImage && !editingMsg) ? "true" : "false"}
                aria-label={
                  editingMsg
                    ? isAr
                      ? "حفظ التعديل"
                      : "Save edit"
                    : isAr
                      ? "إرسال الرسالة"
                      : "Send message"
                }
                className={`ep-chat-send-btn h-11 w-11 rounded-full flex items-center justify-center shrink-0 ${
                  activeDraft.trim().length > 0 || (pendingImage && !editingMsg)
                    ? "text-white cursor-pointer"
                    : "text-muted/55 cursor-default"
                }`}
              >
                <PlayerSendIcon size={18} className="rtl:-scale-x-100" />
              </button>
            </GlassHoverTip>
          </div>
        </div>
        )}

        {/* Right-click context menu */}
        {contextMenuPresence.mounted &&
          contextMenuPresence.value &&
          createPortal(
            <div
              dir={dir}
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                left: Math.max(8, Math.min(contextMenuPresence.value.x, window.innerWidth - 190)),
                top: Math.max(8, Math.min(contextMenuPresence.value.y, window.innerHeight - 210)),
              }}
              className={`ep-glass-submenu fixed z-[100] w-44 rounded-2xl p-1.5 shadow-2xl ${
                contextMenuPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
              }`}
            >
              <div className="flex items-center justify-between px-1.5 py-1">
                {chatQuickReactions.slice(0, 5).map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => {
                      if (!contextMenuPresence.value) return;
                      toggleDmReaction(activeFriend.watcherId, contextMenuPresence.value.msg.id, em);
                      setContextMenu(null);
                    }}
                    className="h-6 w-6 rounded-full hover:bg-white/[0.12] text-[13px] flex items-center justify-center cursor-pointer"
                  >
                    {em}
                  </button>
                ))}
                <button
                  type="button"
                  aria-label={isAr ? "المزيد من التفاعلات" : "More reactions"}
                  onClick={() => {
                    if (!contextMenuPresence.value) return;
                    setReactingToMsgId(contextMenuPresence.value.msg.id);
                    setContextMenu(null);
                  }}
                  className="h-6 w-6 rounded-full hover:bg-white/[0.12] text-secondary hover:text-white flex items-center justify-center cursor-pointer"
                >
                  <AppPlusIcon size={11} />
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!contextMenuPresence.value) return;
                  toggleBookmark(activeFriend.watcherId, contextMenuPresence.value.msg.id);
                  setContextMenu(null);
                }}
                className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
              >
                <AppBookmarkStarIcon
                  size={12}
                  active={(bookmarkedMsgIdsByPeer[activeFriend.watcherId] ?? []).includes(contextMenuPresence.value.msg.id)}
                  className={(bookmarkedMsgIdsByPeer[activeFriend.watcherId] ?? []).includes(contextMenuPresence.value.msg.id) ? "text-warn" : ""}
                />
                <span>
                  {(bookmarkedMsgIdsByPeer[activeFriend.watcherId] ?? []).includes(contextMenuPresence.value.msg.id)
                    ? isAr
                      ? "إزالة من المحفوظات"
                      : "Remove bookmark"
                    : isAr
                      ? "حفظ الرسالة"
                      : "Bookmark"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!contextMenuPresence.value) return;
                  setEditingMsg(null);
                  setEditDraft("");
                  setReplyingToMsg(contextMenuPresence.value.msg);
                  setContextMenu(null);
                  composerRef.current?.focus();
                }}
                className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
              >
                <PlayerReplyIcon size={12} />
                <span>{isAr ? "رد" : "Reply"}</span>
              </button>
              {Boolean(contextMenuPresence.value.msg.text?.trim()) && (
                <button
                  type="button"
                  onClick={() => {
                    if (!contextMenuPresence.value) return;
                    void navigator.clipboard?.writeText(contextMenuPresence.value.msg.text);
                    setContextMenu(null);
                    pushNote("info", isAr ? "تم نسخ الرسالة" : "Message copied");
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                >
                  <PartyCopyIcon size={12} />
                  <span>{isAr ? "نسخ النص" : "Copy text"}</span>
                </button>
              )}
              {contextMenuPresence.value.msg.isSelf && contextMenuPresence.value.msg.kind === "text" && (
                <button
                  type="button"
                  onClick={() => {
                    if (contextMenuPresence.value) handleStartEdit(contextMenuPresence.value.msg);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                >
                  <AppEditIcon size={12} />
                  <span>{isAr ? "تعديل الرسالة" : "Edit message"}</span>
                </button>
              )}
              {contextMenuPresence.value.msg.isSelf && (
                <button
                  type="button"
                  onClick={() => {
                    if (!contextMenuPresence.value) return;
                    handleScheduleUndoDelete(activeFriend.watcherId, contextMenuPresence.value.msg);
                    setContextMenu(null);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-bad hover:bg-bad/10 flex items-center gap-2 cursor-pointer"
                >
                  <AppTrashIcon size={12} />
                  <span>{isAr ? "حذف الرسالة" : "Delete message"}</span>
                </button>
              )}
            </div>,
            document.body,
          )}
        {/* External Link Safety Confirmation */}
        <FriendProfileCardModal
          friend={activeFriend}
          open={profileCardOpen}
          onClose={() => setProfileCardOpen(false)}
        />

        {lightboxPresence.mounted &&
          lightboxPresence.value &&
          createPortal(
            <div
              ref={lightboxRef}
              tabIndex={-1}
              dir={dir}
              role="dialog"
              aria-modal="true"
              aria-label={isAr ? "معاينة الصورة" : "Expanded photo"}
              onPointerDown={() => {
                if (!lightboxPresence.exiting) setLightboxUrl(null);
              }}
              className="fixed inset-0 z-[115] flex items-center justify-center p-6 focus:outline-none"
            >
              <div
                aria-hidden="true"
                className={`fixed inset-0 bg-black/85 ${
                  lightboxPresence.exiting ? "anim-backdrop-out pointer-events-none" : "anim-backdrop-in"
                }`}
              />
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="fixed top-4 end-4 z-20 flex items-center gap-2"
              >
                <GlassHoverTip label={isAr ? "حفظ الصورة" : "Save photo"}>
                  <button
                    type="button"
                    aria-label={isAr ? "حفظ الصورة" : "Save photo"}
                    onClick={() => {
                      if (!lightboxPresence.value) return;
                      void saveChatImageToDisk(lightboxPresence.value, "image/webp")
                        .then((saved) => {
                          if (saved) {
                            pushNote("success", isAr ? "تم حفظ الصورة بنجاح" : "Photo saved to disk");
                          }
                        })
                        .catch(() => {
                          pushNote("warn", isAr ? "تعذّر حفظ الصورة." : "Could not save photo.");
                        });
                    }}
                    className="ep-bar-icon-btn h-8 w-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] flex items-center justify-center text-white cursor-pointer"
                  >
                    <AppDownloadIcon size={14} />
                  </button>
                </GlassHoverTip>
                <GlassHoverTip label={isAr ? "إغلاق" : "Close"} detail="Esc">
                  <button
                    type="button"
                    aria-label={isAr ? "إغلاق المعاينة" : "Close preview"}
                    onClick={() => setLightboxUrl(null)}
                    className="ep-bar-icon-btn h-8 w-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] flex items-center justify-center text-white cursor-pointer"
                  >
                    <AppCloseIcon size={13} />
                  </button>
                </GlassHoverTip>
              </div>
              <img
                src={lightboxPresence.value}
                alt={isAr ? "صورة مكبّرة" : "Expanded photo"}
                onPointerDown={(e) => e.stopPropagation()}
                className={`relative z-10 max-w-full max-h-full rounded-2xl border border-white/15 shadow-2xl object-contain ${
                  lightboxPresence.exiting ? "anim-modal-out pointer-events-none" : "anim-modal-in"
                }`}
              />
            </div>,
            document.body,
          )}

        {externalLinkPresence.mounted &&
          externalLinkPresence.value &&
          createPortal(
            <div
              dir={dir}
              role="dialog"
              aria-modal="true"
              aria-label={isAr ? "فتح رابط خارجي؟" : "Open external link?"}
              onPointerDown={() => {
                if (!externalLinkPresence.exiting) setExternalLinkConfirm(null);
              }}
              className="fixed inset-0 z-[110] flex items-center justify-center p-4"
            >
              <div
                aria-hidden="true"
                className={`fixed inset-0 bg-black/60 ${
                  externalLinkPresence.exiting ? "anim-backdrop-out pointer-events-none" : "anim-backdrop-in"
                }`}
              />
              <div
                ref={externalLinkRef}
                tabIndex={-1}
                onPointerDown={(e) => e.stopPropagation()}
                className={`ep-glass-submenu relative z-10 w-full max-w-[340px] rounded-2xl p-4 shadow-2xl space-y-3 focus:outline-none ${
                  externalLinkPresence.exiting ? "anim-modal-out pointer-events-none" : "anim-modal-in"
                }`}
              >
                <div className="flex items-center gap-2 text-[13px] font-semibold text-white">
                  <AppExternalLinkSafeIcon size={15} className="text-accent-bright shrink-0" />
                  <span>{isAr ? "فتح رابط خارجي؟" : "Open external link?"}</span>
                </div>
                <div className="rounded-xl bg-white/[0.05] px-3 py-2 space-y-0.5">
                  <div className="text-[11.5px] font-semibold text-accent-soft truncate">
                    {externalLinkPresence.value.host}
                  </div>
                  <div className="text-[11px] text-secondary break-all line-clamp-2">
                    {externalLinkPresence.value.url}
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setExternalLinkConfirm(null)}
                    className="ep-bar-pill ep-press h-8 px-3 rounded-full text-[11.5px] font-medium text-secondary hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    {isAr ? "إلغاء" : "Cancel"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!externalLinkPresence.value) return;
                      void navigator.clipboard?.writeText(externalLinkPresence.value.url);
                      setExternalLinkConfirm(null);
                      pushNote("info", isAr ? "تم نسخ الرابط" : "Link copied");
                    }}
                    className="ep-bar-pill ep-press h-8 px-3 rounded-full text-[11.5px] font-medium text-white/90 hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    {isAr ? "نسخ الرابط" : "Copy Link"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!externalLinkPresence.value) return;
                      const targetUrl = externalLinkPresence.value.url;
                      setExternalLinkConfirm(null);
                      window.open(targetUrl, "_blank", "noopener,noreferrer");
                    }}
                    className="ep-glass-primary-pill ep-press h-8 px-3.5 rounded-full text-[11.5px] font-semibold text-white cursor-pointer whitespace-nowrap"
                  >
                    {isAr ? "فتح" : "Open"}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )}
      </div>
    );
  }

  // ── FRIENDS HUB VIEW ───────────────────────────────────────────────────
  const addFriendButton = (
    <GlassHoverTip
      label={
        addExpanded
          ? isAr
            ? "إغلاق إضافة صديق"
            : "Close add friend"
          : isAr
            ? "إضافة صديق"
            : "Add friend"
      }
    >
      <button
        type="button"
        onClick={() => {
          const next = !addExpanded;
          setAddExpanded(next);
          setAddFeedback(null);
          setConfirmRotate(false);
          setClipboardSuggestion(null);
          if (next) {
            requestAnimationFrame(() => addInputRef.current?.focus({ preventScroll: true }));
            void readClipboardText()
              .then((clip) => {
                const trimmedClip = (clip || "").trim();
                if (!trimmedClip) return;
                const norm = normalizeFriendHandle(trimmedClip);
                if (norm) {
                  const myNorm = normalizeFriendHandle(myHandle);
                  if (!myNorm || myNorm !== norm) {
                    setClipboardSuggestion({ raw: trimmedClip, label: norm });
                  }
                  return;
                }
                const dec = decodeFriendCode(trimmedClip);
                if (dec) {
                  setClipboardSuggestion({
                    raw: trimmedClip,
                    label: isAr ? "معرّف صديق Epilod" : "Epilod Friend Code",
                  });
                }
              })
              .catch(() => undefined);
          }
        }}
        aria-label={isAr ? "إضافة صديق" : "Add friend"}
        className={`ep-press h-7 ${standalone ? "px-2" : "px-2.5"} rounded-full inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer whitespace-nowrap ${
          addExpanded
            ? "ep-glass-primary-pill text-white"
            : "ep-bar-pill text-secondary hover:text-white"
        }`}
      >
        <AppUserAddIcon size={12} />
        <span>{isAr ? "إضافة" : "Add"}</span>
      </button>
    </GlassHoverTip>
  );

  return (
    <div key="friends-hub" className="@container flex-1 min-h-0 flex flex-col relative ep-pane-pop-in">
      {/* Header (shown in standalone HomeScreen dock; in WatchRoom, ChatSidebar hosts the top switcher) */}
      <header
        className={`px-3.5 pb-2 flex items-center justify-between gap-1.5 shrink-0 ${
          standalone ? "pt-[52px]" : "pt-2.5"
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
          {standalone ? (
            <>
              <h2 className="text-[14px] font-semibold text-white tracking-tight whitespace-nowrap shrink-0">
                {isAr ? "الأصدقاء" : "Friends"}
              </h2>
              {onlineCount > 0 && (
                <GlassHoverTip
                  label={isAr ? `${onlineCount} متصل الآن` : `${onlineCount} friends online`}
                  accent="ok"
                  className="inline-flex items-center shrink-0"
                >
                  <span
                    aria-label={isAr ? `${onlineCount} متصل` : `${onlineCount} online`}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-secondary num whitespace-nowrap shrink-0"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-ok shrink-0" />
                    <span>{onlineCount > 999 ? "999+" : onlineCount}</span>
                    <span className="hidden @[365px]:inline">
                      {isAr ? "متصل" : "online"}
                    </span>
                  </span>
                </GlassHoverTip>
              )}
            </>
          ) : (
            addFriendButton
          )}
        </div>

        <div ref={quietMenuRef} className="flex items-center gap-0.5 shrink-0 relative">
          <GlassHoverTip label={isAr ? "مجموعات المشاهدة" : "Watch Squads"}>
            <button
              type="button"
              onClick={() => setSquadsModalOpen(true)}
              aria-label={isAr ? "مجموعات المشاهدة" : "Watch Squads"}
              className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer"
            >
              <AppSquadGroupIcon size={14} />
            </button>
          </GlassHoverTip>
          {myHandle && (
            <GlassHoverTip label={isAr ? "مشاركة QR ورابط الصديق" : "Share QR & Friend Link"}>
              <button
                type="button"
                onClick={() => setQrModalOpen(true)}
                aria-label={isAr ? "مشاركة QR ورابط الصديق" : "Share QR & Friend Link"}
                className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer"
              >
                <AppQrCodeCrystalIcon size={13} />
              </button>
            </GlassHoverTip>
          )}
          {standalone && addFriendButton}

          <GlassHoverTip
            label={
              dmMuted
                ? isAr
                  ? "إشعارات الرسائل متوقفة"
                  : "DM popups paused"
                : dmSoundsMuted
                  ? isAr
                    ? "أصوات الرسائل مكتومة"
                    : "DM sounds muted"
                  : isAr
                    ? "خيارات الصوت والهدوء"
                    : "Sound & quiet options"
            }
          >
            <button
              type="button"
              onClick={() => setQuietMenuOpen((v) => !v)}
              aria-label={isAr ? "تفضيلات الإشعارات" : "Notification preferences"}
              className={`ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center cursor-pointer ${
                dmMuted || dmSoundsMuted || quietWhilePlaying ? "text-warn" : "text-secondary hover:text-white"
              }`}
            >
              <AppBellStatusIcon size={13} muted={dmMuted || dmSoundsMuted} />
            </button>
          </GlassHoverTip>

          {standalone && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={isAr ? "إغلاق لوحة الأصدقاء" : "Close friends panel"}
              className="ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer"
            >
              <AppCloseIcon size={11} />
            </button>
          )}

          {quietPresence.mounted && (
            <div
              className={`ep-glass-submenu ${
                quietPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
              } absolute end-0 top-9 z-40 w-60 rounded-2xl p-2 shadow-xl space-y-1`}
            >
              <button
                type="button"
                onClick={() => setQuietWhilePlaying(!quietWhilePlaying)}
                className="w-full px-2.5 py-2 rounded-xl text-start hover:bg-white/[0.06] flex items-center justify-between gap-2 cursor-pointer"
              >
                <div>
                  <div className="text-[12px] font-medium text-white">
                    {isAr ? "هدوء أثناء المشاهدة" : "Quiet while playing"}
                  </div>
                  <div className="text-[10.5px] text-muted">
                    {isAr ? "إبقاء صوت الفيلم صافياً" : "Keep movie audio clean"}
                  </div>
                </div>
                <GlassSwitchTrack checked={quietWhilePlaying} size="sm" />
              </button>
              <button
                type="button"
                onClick={() => setDmSoundsMuted(!dmSoundsMuted)}
                className="w-full px-2.5 py-2 rounded-xl text-start hover:bg-white/[0.06] flex items-center justify-between gap-2 cursor-pointer"
              >
                <div>
                  <div className="text-[12px] font-medium text-white">
                    {isAr ? "كتم أصوات الرسائل" : "Mute DM sounds"}
                  </div>
                  <div className="text-[10.5px] text-muted">
                    {isAr ? "كتم النغمات وإبقاء الإشعارات" : "Silence chimes, keep popups"}
                  </div>
                </div>
                <GlassSwitchTrack checked={dmSoundsMuted} size="sm" />
              </button>
              <button
                type="button"
                onClick={() => setDmMuted(!dmMuted)}
                className="w-full px-2.5 py-2 rounded-xl text-start hover:bg-white/[0.06] flex items-center justify-between gap-2 cursor-pointer"
              >
                <div>
                  <div className="text-[12px] font-medium text-white">
                    {isAr ? "إيقاف نوافذ الرسائل" : "Pause DM popups"}
                  </div>
                  <div className="text-[10.5px] text-muted">
                    {isAr ? "إخفاء المعاينات وإشعارات سطح المكتب" : "Hide peeks & desktop toasts"}
                  </div>
                </div>
                <GlassSwitchTrack checked={dmMuted} size="sm" />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Scrollable Body (zero dividing lines, zero collapse-unmount margin snap) */}
      <div
        ref={friendsListRef}
        className="ep-menu-scroll ep-chat-feed-mask flex-1 min-h-0 overflow-y-auto px-4 py-2 flex flex-col"
      >
        {void timeTick}
        <AnimatedCollapse
          open={presenceConnectionState === "offline"}
          variant="liquid"
          durationMs={260}
          className="shrink-0"
          innerClassName="pb-2.5"
        >
          <div
            role="status"
            className="ep-offline-status-strip px-3 py-2 flex items-center justify-between gap-2.5 text-[11.5px]"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <AppOfflineSignalIcon size={15} className="shrink-0" />
              <span className="truncate">
                <span className="font-medium text-white/90">
                  {isAr ? "غير متصل" : "Offline"}
                </span>
                <span className="text-white/45">
                  {isAr ? " · جارٍ إعادة الاتصال…" : " · Reconnecting…"}
                </span>
              </span>
            </span>
            <button
              type="button"
              onClick={() => void presenceReconnect().catch(() => undefined)}
              className="ep-press px-2.5 py-0.5 rounded-full text-[10.5px] font-medium bg-white/[0.06] text-white/80 hover:text-white hover:bg-white/[0.12] cursor-pointer shrink-0 whitespace-nowrap"
            >
              {isAr ? "إعادة" : "Retry"}
            </button>
          </div>
        </AnimatedCollapse>
        {/* Inline Collapsible Add Friend Capsule */}
        <AnimatedCollapse
          open={addExpanded}
          variant="liquid"
          durationMs={240}
          className="shrink-0"
          innerClassName="pb-3 space-y-1.5"
        >
            <div className="ep-add-capsule h-10 rounded-full ps-3.5 pe-1.5 flex items-center gap-2">
              <AppUserAddIcon size={13} className="text-secondary shrink-0" />
              <input
                ref={addInputRef}
                type="text"
                spellCheck={false}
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
                placeholder={
                  isAr
                    ? "معرّف الصديق مثل Mina#4821"
                    : "Friend's Name#1234 (e.g. Mina#4821)"
                }
                aria-label={isAr ? "معرّف الصديق" : "Friend tag"}
                className="flex-1 min-w-0 bg-transparent border-0 outline-none focus:outline-none focus:ring-0 text-[12.5px] text-white placeholder:text-muted/70"
              />
              <button
                type="button"
                disabled={addBusy || !addInput.trim()}
                onClick={() => void handleSubmitAddCode()}
                className={`ep-press h-7 px-3.5 rounded-full text-[11px] font-semibold shrink-0 whitespace-nowrap ${
                  addInput.trim()
                    ? "ep-glass-primary-pill text-white cursor-pointer"
                    : "bg-white/[0.08] text-muted cursor-default"
                }`}
              >
                {addBusy ? "…" : isAr ? "إرسال" : "Send"}
              </button>
            </div>

            <div className="px-2 flex items-center justify-between gap-2 text-[11px]">
              {addFeedback ? (
                <span className={addFeedback.ok ? "text-ok font-medium" : "text-bad"}>
                  {addFeedback.text}
                </span>
              ) : (
                <span className="text-muted">
                  {isAr ? "غير حساس لحالة الأحرف · Name#1234" : "Case-insensitive · Name#1234"}
                </span>
              )}
            </div>
            <AnimatedCollapse open={Boolean(clipboardSuggestion)} variant="liquid" durationMs={240}>
              {clipboardPayload.value && (() => {
                const clip = clipboardPayload.value;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      setAddInput(clip.raw);
                      setClipboardSuggestion(null);
                      void sendFriendRequest({ code: clip.raw }).then((res) => {
                        if (res.ok) {
                          setAddInput("");
                          setAddFeedback({
                            ok: true,
                            text: isAr ? "تم إرسال طلب الصداقة!" : "Friend request sent!",
                          });
                        } else {
                          setAddFeedback({ ok: false, text: mapFriendErrorReason(res.reason) });
                        }
                      });
                    }}
                    className="w-full px-3 py-1.5 rounded-xl bg-accent/15 hover:bg-accent/25 border border-accent/25 flex items-center justify-between gap-2 text-[11.5px] text-white cursor-pointer transition-colors"
                  >
                    <span className="truncate">
                      {isAr ? "منسوخ: " : "From clipboard: "}
                      <strong className="text-accent-bright">{clip.label}</strong>
                    </span>
                    <span className="text-[10.5px] font-semibold text-accent-bright shrink-0 whitespace-nowrap">
                      {isAr ? "إضافة؟" : "Add?"}
                    </span>
                  </button>
                );
              })()}
            </AnimatedCollapse>
        </AnimatedCollapse>

        {/* Incoming Requests (distinct soft glass group, pixel-aligned with Friends & Watched together) */}
        <AnimatedCollapse
          open={incomingRequests.length > 0}
          variant="liquid"
          durationMs={260}
          className="shrink-0"
          innerClassName="pb-3"
        >
          <section className="rounded-2xl bg-white/[0.035] p-1.5 space-y-1">
            <div className="px-1.5 pt-1 flex items-center justify-between text-[11px] font-medium text-muted">
              <span>{isAr ? "طلبات الصداقة" : "Requests"}</span>
              <span className="num text-accent-bright">{incomingRequests.length}</span>
            </div>
            {incomingRequests.map((req) => (
              <div
                key={req.fromWatcherId}
                className="group ep-friend-row ep-friend-row-in rounded-xl px-1 py-1.5 flex items-center justify-between gap-2"
              >
                <div className="flex flex-1 items-center gap-2 min-w-0">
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
                  <span className="inline-flex items-center gap-[3px] min-w-0">
                    <span dir="auto" className="text-[12.5px] font-medium text-white truncate">
                      {req.fromUsername}
                    </span>
                    <VerifiedBadge watcherId={req.fromWatcherId} username={req.fromUsername} size="xs" />
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <GlassHoverTip label={isAr ? "حظر المستخدم" : "Block user"}>
                    <button
                      type="button"
                      disabled={reqBusyId === req.fromWatcherId}
                      aria-label={isAr ? `حظر ${req.fromUsername}` : `Block ${req.fromUsername}`}
                      onClick={() => {
                        void requestConfirm({
                          title: isAr ? "حظر المستخدم" : "Block user",
                          message: isAr
                            ? `هل تريد حظر ${req.fromUsername} ورفض طلب الصداقة؟`
                            : `Block ${req.fromUsername} and decline this friend request?`,
                          confirmLabel: isAr ? "حظر" : "Block",
                          cancelLabel: isAr ? "إلغاء" : "Cancel",
                          tone: "danger",
                        }).then((ok) => {
                          if (ok) void handleRespondRequest(req.fromWatcherId, "block");
                        });
                      }}
                      className="hidden group-hover:inline-flex group-focus-within:inline-flex focus-visible:inline-flex ep-bar-icon-btn ep-press h-7 w-7 rounded-full items-center justify-center text-muted hover:text-bad cursor-pointer disabled:opacity-50"
                    >
                      <AppShieldBlockIcon size={11} />
                    </button>
                  </GlassHoverTip>
                  <GlassHoverTip label={isAr ? "رفض" : "Decline"}>
                    <button
                      type="button"
                      disabled={reqBusyId === req.fromWatcherId}
                      aria-label={isAr ? `رفض ${req.fromUsername}` : `Decline ${req.fromUsername}`}
                      onClick={() => void handleRespondRequest(req.fromWatcherId, "decline")}
                      className="ep-bar-icon-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer disabled:opacity-50"
                    >
                      <AppCloseIcon size={10} />
                    </button>
                  </GlassHoverTip>
                  <button
                    type="button"
                    disabled={reqBusyId === req.fromWatcherId}
                    onClick={() => void handleRespondRequest(req.fromWatcherId, "accept")}
                    className="ep-glass-pill ep-press h-7 px-3 rounded-full text-[11px] font-medium text-white cursor-pointer disabled:opacity-50"
                  >
                    {reqBusyId === req.fromWatcherId ? "…" : (isAr ? "قبول" : "Accept")}
                  </button>
                </div>
              </div>
            ))}
          </section>
        </AnimatedCollapse>

        {/* Outgoing Sent Requests (persisted across restarts, cancellable) */}
        <AnimatedCollapse
          open={outgoingRequests.length > 0}
          variant="liquid"
          durationMs={250}
          className="shrink-0"
          innerClassName="pb-2.5"
        >
          <section className="space-y-1">
            <div className="px-2.5 pb-0.5 text-[11px] font-medium text-muted">
              {isAr
                ? `الطلبات المُرسلة (${outgoingRequests.length})`
                : `Sent Requests (${outgoingRequests.length})`}
            </div>
            {outgoingRequests.map((req) => (
              <div
                key={req.targetWatcherId}
                className="rounded-2xl bg-white/[0.03] px-2.5 py-2 flex items-center justify-between gap-2"
              >
                <div className="flex flex-1 items-center gap-2 min-w-0">
                  <FriendAvatar
                    avatarId={resolvePeerAvatarId(
                      req.targetUsername,
                      undefined,
                      undefined,
                      undefined,
                      req.targetAvatarId,
                    )}
                    size={32}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-[3px] min-w-0">
                      <span dir="auto" className="text-[12.5px] font-medium text-white truncate">
                        {req.targetUsername}
                      </span>
                      <VerifiedBadge
                        watcherId={req.targetWatcherId}
                        username={req.targetUsername}
                        size="xs"
                      />
                    </div>
                    <div className="text-[10.5px] text-muted">
                      {isAr ? "بانتظار القبول" : "Pending"}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={reqBusyId === req.targetWatcherId}
                  onClick={async () => {
                    setReqBusyId(req.targetWatcherId);
                    try {
                      const ok = await cancelOutgoingRequest(req.targetWatcherId);
                      if (!ok) {
                        pushNote(
                          "warn",
                          isAr
                            ? "تعذّر إلغاء الطلب — تحقّق من اتصالك."
                            : "Could not cancel request — check your connection.",
                        );
                      }
                    } finally {
                      setReqBusyId(null);
                    }
                  }}
                  className="ep-bar-pill ep-press h-7 px-3 rounded-full text-[11px] font-medium text-white/80 hover:text-bad cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap"
                >
                  {reqBusyId === req.targetWatcherId ? "…" : isAr ? "إلغاء" : "Cancel"}
                </button>
              </div>
            ))}
          </section>
        </AnimatedCollapse>

        {/* Search & Filter Tabs */}
        <AnimatedCollapse
          open={friends.length >= 5}
          variant="liquid"
          durationMs={240}
          className="shrink-0"
          innerClassName="pb-2"
        >
          <div className="ep-add-capsule h-8.5 rounded-full px-3 flex items-center gap-2">
            <AppSearchIcon size={12} className="text-muted shrink-0" />
            <input
              type="text"
              value={hubSearch}
              onChange={(e) => setHubSearch(e.target.value)}
              placeholder={isAr ? "تصفية الأصدقاء…" : "Filter friends…"}
              aria-label={isAr ? "تصفية الأصدقاء" : "Filter friends"}
              className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12px] text-white placeholder:text-muted/70"
            />
            {hubSearch && (
              <button
                type="button"
                onClick={() => setHubSearch("")}
                aria-label={isAr ? "مسح التصفية" : "Clear filter"}
                className="text-muted hover:text-white cursor-pointer"
              >
                <AppCloseIcon size={10} />
              </button>
            )}
          </div>
        </AnimatedCollapse>
        <AnimatedCollapse
          open={friends.length > 0 && showFilterTabs}
          variant="liquid"
          durationMs={240}
          className="shrink-0"
          innerClassName="pb-2.5"
        >
          <SegmentedTabs<"all" | "online" | "party" | "unread">
            ariaLabel={isAr ? "تصفية قائمة الأصدقاء" : "Filter friends list"}
            size="sm"
            fullWidth
            proportional
            className="ep-glass-tray-borderless"
            value={hubFilter}
            onChange={(next) => {
              setHubFilter(next);
              playSoundCue("tabSlide");
            }}
            items={[
              { value: "all", label: isAr ? "الكل" : "All" },
              {
                value: "online",
                label: isAr ? "متصل" : "Online",
                badge: onlineCount > 0 ? (onlineCount > 99 ? "99+" : onlineCount) : undefined,
                muted: onlineCount === 0,
                tipLabel: onlineCount === 0
                  ? (isAr ? "لا يوجد أصدقاء متصلون" : "No friends online")
                  : (isAr ? `${onlineCount} متصل` : `${onlineCount} online`),
              },
              {
                value: "party",
                label: isAr ? "في غرفة" : "In Party",
                badge: inPartyCount > 0 ? (inPartyCount > 99 ? "99+" : inPartyCount) : undefined,
                muted: inPartyCount === 0,
                tipLabel:
                  inPartyCount === 0
                    ? (isAr ? "لا يوجد أصدقاء في غرفة" : "No friends in a party")
                    : (isAr ? `${inPartyCount} في غرفة` : `${inPartyCount} in a party`),
              },
              {
                value: "unread",
                label: isAr ? "غير مقروء" : "Unread",
                badge: unreadFriendsCount > 0 ? (unreadFriendsCount > 99 ? "99+" : unreadFriendsCount) : undefined,
                muted: unreadFriendsCount === 0,
                tipLabel:
                  unreadFriendsCount === 0
                    ? (isAr ? "لا توجد رسائل غير مقروءة" : "No unread messages")
                    : (isAr ? `${unreadFriendsCount} غير مقروء` : `${unreadFriendsCount} unread`),
              },
            ]}
          />
        </AnimatedCollapse>

        {/* Friends List */}
        {friends.length === 0 && !hasSyncedReadyOnce && presenceConnectionState !== "connected" ? (
          <div className="py-10 px-4 text-center space-y-3">
            <div className="inline-flex items-center gap-2 text-[13px] font-medium text-white/90">
              <span
                className={`h-2 w-2 rounded-full ${
                  presenceConnectionState === "connecting"
                    ? "bg-accent-bright animate-pulse"
                    : "bg-warn"
                }`}
              />
              <span>
                {presenceConnectionState === "connecting"
                  ? isAr
                    ? "جارٍ مزامنة قائمة الأصدقاء…"
                    : "Syncing your friends list…"
                  : isAr
                    ? "غير متصل — بانتظار المزامنة"
                    : "Offline — waiting to sync friends"}
              </span>
            </div>
            <p className="text-[11.5px] text-muted">
              {presenceConnectionState === "connecting"
                ? isAr
                  ? "جارٍ الاتصال بالأصدقاء والرسائل…"
                  : "Connecting to Epilod Friends & DMs."
                : isAr
                  ? "ستظهر قائمة أصدقائك تلقائياً عند عودة الاتصال."
                  : "Your friends list will appear automatically once reconnected."}
            </p>
            {presenceConnectionState === "offline" && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => void presenceReconnect().catch(() => undefined)}
                  className="ep-glass-pill ep-press h-8 px-4 rounded-full inline-flex items-center gap-1.5 text-[11.5px] font-medium text-white cursor-pointer whitespace-nowrap"
                >
                  {isAr ? "إعادة" : "Retry"}
                </button>
              </div>
            )}
          </div>
        ) : friends.length === 0 ? (
          <div className="py-10 px-4 text-center space-y-3">
            <p className="text-[13px] font-medium text-white/90">
              {isAr ? "لا يوجد أصدقاء بعد" : "No friends added yet"}
            </p>
            <p className="text-[11.5px] text-muted">
              {isAr ? (
                <>
                  شارك معرّف الصديق{" "}
                  <span dir="ltr" className="font-mono text-white/80">
                    {myHandle || "Name#1234"}
                  </span>{" "}
                  أو اضغط إضافة أعلاه.
                </>
              ) : (
                <>
                  Share your{" "}
                  <span className="font-mono text-white/80">{myHandle || "Name#1234"}</span> tag or
                  click Add above.
                </>
              )}
            </p>
            {parsedMyHandle && (
              <div className="flex flex-col items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCopyMyHandle}
                  className="ep-glass-pill ep-press h-8 px-3.5 rounded-full inline-flex items-center gap-1.5 text-[11.5px] font-medium text-white cursor-pointer whitespace-nowrap"
                >
                  {copiedHandle ? <AppCheckIcon size={12} className="text-ok" /> : <PartyCopyIcon size={12} />}
                  <span>
                    {copiedHandle
                      ? isAr
                        ? "تم نسخ المعرّف!"
                        : "Copied tag!"
                      : isAr
                        ? "نسخ معرّف الصديق"
                        : "Copy my tag"}
                  </span>
                </button>
                {(!myUsername.trim() || myUsername.trim().toLowerCase() === "watcher") && (
                  <span className="text-[10.5px] text-warn/85">
                    {isAr
                      ? "نصيحة: اختر اسمك من الرئيسية ليتعرّف عليك أصدقاؤك بسهولة."
                      : "Tip: Set your display name on Home so friends recognize you!"}
                  </span>
                )}
              </div>
            )}
          </div>
        ) : sortedFriends.length === 0 ? (
          <div className="py-8 px-4 text-center text-[12px] text-muted">
            {isAr ? "لا يوجد أصدقاء مطابقون للتصفية." : "No friends match this filter."}
          </div>
        ) : (
          <section className="relative space-y-1">
            <AnimatedCollapse
              open={incomingRequests.length > 0 || outgoingRequests.length > 0}
              variant="liquid"
              durationMs={220}
              innerClassName="pb-0.5"
            >
              <div className="px-2.5 text-[11px] font-medium text-muted">
                {isAr ? "الأصدقاء" : "Friends"}
              </div>
            </AnimatedCollapse>
            {sortedFriends.map((f) => {
              const av = resolvePeerAvatarId(
                f.username,
                undefined,
                undefined,
                undefined,
                f.avatarId,
              );
              const prefs = friendPrefsByPeer[f.watcherId];
              const displayName = prefs?.nickname?.trim() || f.username;
              const draftText = draftsByPeer[f.watcherId]?.trim() || "";
              const isWatchingLive = f.online && f.inRoom;
              const watchingText = f.mediaLabel
                ? isAr
                  ? `يشاهد ${f.mediaLabel}`
                  : `Watching ${f.mediaLabel}`
                : isAr
                  ? "في جلسة مشاهدة"
                  : "In a party";
              const subLine = f.typingAt
                ? isAr
                  ? "يكتب…"
                  : "Typing…"
                : draftText
                  ? isAr
                    ? `مسودة: ${draftText}`
                    : `Draft: ${draftText}`
                  : isWatchingLive
                    ? watchingText
                    : f.lastMessagePreview
                      ? f.lastMessagePreview
                      : f.online
                        ? isAr
                          ? "متصل"
                          : "Online"
                        : formatLastSeenShort(f.lastSeenAt);

              return (
                <div
                  key={f.watcherId}
                  ref={(node) => {
                    if (node) friendRowNodesRef.current.set(f.watcherId, node);
                    else friendRowNodesRef.current.delete(f.watcherId);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setFriendContextMenu({ x: e.clientX, y: e.clientY, friend: f });
                  }}
                  className="group ep-friend-row ep-friend-row-in rounded-2xl px-2.5 py-2 flex items-center justify-between gap-2.5"
                >
                  <div className="flex-1 flex items-center gap-2.5 min-w-0">
                    <GlassHoverTip label={isAr ? "عرض الملف الشخصي" : "View profile"} className="shrink-0 inline-flex">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setHubProfileFriendId(f.watcherId);
                        }}
                        aria-label={isAr ? `ملف ${displayName}` : `View ${displayName}'s profile`}
                        className="ep-press rounded-full cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-soft/60 shrink-0"
                      >
                        <FriendAvatar
                          avatarId={av}
                          size={34}
                          online={f.online}
                          inRoom={f.inRoom}
                        />
                      </button>
                    </GlassHoverTip>
                    <button
                      type="button"
                      onClick={() => {
                        friendsListScrollTopRef.current = friendsListRef.current?.scrollTop ?? 0;
                        openChat(f.watcherId);
                      }}
                      className="flex-1 min-w-0 text-start cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-soft/60 rounded-xl"
                    >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="inline-flex items-center gap-[3px] min-w-0">
                          <span dir="auto" className="[unicode-bidi:isolate] text-[13px] font-medium text-white truncate">
                            {displayName}
                          </span>
                          <VerifiedBadge watcherId={f.watcherId} username={f.username} size="xs" />
                          {(f.peerMarkedCloseFriend || f.isCloseFriend || prefs?.closeFriend) && (() => {
                            const isSelfCf = Boolean(f.isCloseFriend || prefs?.closeFriend);
                            const isPeerCf = Boolean(f.peerMarkedCloseFriend);
                            const cfTone = isPeerCf && isSelfCf ? "mutual" : isPeerCf ? "peer" : "self";
                            return (
                              <GlassHoverTip
                                label={
                                  isPeerCf && isSelfCf
                                    ? isAr
                                      ? "أصدقاء مقربون متبادلون"
                                      : "Mutual Close Friends"
                                    : isPeerCf
                                      ? isAr
                                        ? "أضافك للأصدقاء المقربين"
                                        : "Added you to Close Friends"
                                      : isAr
                                        ? "في أصدقائك المقربين"
                                        : "In your Close Friends"
                                }
                              >
                                <span className="group/cf relative inline-flex shrink-0 items-center justify-center align-middle select-none">
                                  <AppCloseFriendStarIcon
                                    size={13}
                                    tone={cfTone}
                                    className={`transition-transform duration-150 group-hover/cf:scale-110 ${
                                      isPeerCf
                                        ? "drop-shadow-[0_0_6px_rgba(16,185,129,0.45)]"
                                        : "drop-shadow-[0_0_6px_rgba(245,158,11,0.42)]"
                                    }`}
                                  />
                                </span>
                              </GlassHoverTip>
                            );
                          })()}
                        </span>
                        {prefs?.pinned && (
                          <AppPinIcon size={10} pinned className="text-accent-soft shrink-0" />
                        )}
                        {prefs?.muted && (
                          <AppMuteFriendIcon size={10} muted className="text-muted shrink-0" />
                        )}
                        {isWatchingLive && (
                          <span className="h-1.5 w-1.5 rounded-full bg-accent-bright shrink-0" />
                        )}
                      </div>
                      <div
                        dir="auto"
                        className={`[unicode-bidi:isolate] text-[11.5px] truncate ${isAr ? "text-right" : "text-left"} ${
                          f.typingAt
                            ? "text-accent-bright font-medium"
                            : draftText
                              ? "text-warn/90"
                              : isWatchingLive
                                ? "text-accent-soft font-medium"
                                : f.unreadCount > 0
                                  ? "text-white/90 font-medium"
                                  : "text-secondary"
                        }`}
                      >
                        {subLine}
                      </div>
                      <AnimatedCollapse
                        open={Boolean(isWatchingLive && f.lastMessagePreview && !f.typingAt && !draftText)}
                        variant="liquid"
                        durationMs={220}
                      >
                        <div dir="auto" className={`[unicode-bidi:isolate] text-[10.5px] text-muted truncate ${isAr ? "text-right" : "text-left"}`}>
                          {f.lastMessagePreview}
                        </div>
                      </AnimatedCollapse>
                    </div>
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {f.online && f.inRoom && (
                      <GlassHoverTip label={isAr ? "طلب الانضمام" : "Ask to join"}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (sendKnock(f.watcherId)) setKnockNowMs(Date.now());
                          }}
                          aria-label={isAr ? `طلب الانضمام إلى ${f.username}` : `Ask ${f.username} to join`}
                          className="hidden group-hover:inline-flex group-focus-within:inline-flex focus-visible:inline-flex ep-bar-icon-btn h-7 w-7 rounded-full items-center justify-center text-accent-bright hover:bg-white/[0.1] cursor-pointer"
                        >
                          <AppHandWaveKnockIcon size={13} />
                        </button>
                      </GlassHoverTip>
                    )}

                    {inActiveRoom && (!f.inRoom || !f.online) && (
                      <GlassHoverTip
                        label={
                          quickInvitedIds[f.watcherId]
                            ? isAr
                              ? "تمت الدعوة"
                              : "Invite sent"
                            : isAr
                              ? "دعوة للغرفة"
                              : "Invite to room"
                        }
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void sendPartyInviteInDm(f.watcherId).then((ok) => {
                              if (ok) {
                                setQuickInvitedIds((prev) => ({ ...prev, [f.watcherId]: true }));
                                pushNote(
                                  "success",
                                  isAr
                                    ? `تمت دعوة ${f.username} للغرفة`
                                    : `Invited ${f.username} to room`,
                                );
                                setTimeout(() => {
                                  setQuickInvitedIds((prev) => {
                                    const next = { ...prev };
                                    delete next[f.watcherId];
                                    return next;
                                  });
                                }, 2000);
                              }
                            });
                          }}
                          aria-label={isAr ? `دعوة ${f.username}` : `Invite ${f.username}`}
                          className={`${
                            quickInvitedIds[f.watcherId]
                              ? "inline-flex text-ok"
                              : "hidden group-hover:inline-flex group-focus-within:inline-flex focus-visible:inline-flex text-accent-bright"
                          } ep-bar-icon-btn h-7 w-7 rounded-full items-center justify-center hover:bg-white/[0.1] cursor-pointer`}
                        >
                          {quickInvitedIds[f.watcherId] ? (
                            <AppCheckIcon size={12} />
                          ) : (
                            <AppWatchInviteTicketIcon size={13} />
                          )}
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
        <AnimatedCollapse
          open={recentSuggestions.length > 0}
          variant="liquid"
          durationMs={250}
          className="shrink-0"
          innerClassName="pt-3"
        >
          <section className="space-y-1">
            <div className="px-2.5 pb-0.5 text-[11px] font-medium text-muted">
              {isAr ? "شاهدتما معاً" : "Watched together"}
            </div>
            {recentSuggestions.map((w) => (
              <div
                key={w.watcherId}
                className="rounded-2xl px-2.5 py-2 flex items-center justify-between gap-2.5 hover:bg-white/[0.04] transition-colors duration-150"
              >
                <div className="flex flex-1 items-center gap-2 min-w-0">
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
                <button
                  type="button"
                  disabled={Boolean(outgoingPendingIds[w.watcherId])}
                  onClick={() => {
                    void sendFriendRequest({
                      watcherId: w.watcherId,
                      inviteCap: w.inviteCap,
                    }).then((res) => {
                      if (res.ok) {
                        pushNote(
                          "success",
                          isAr
                            ? `تم إرسال طلب صداقة إلى ${w.username}`
                            : `Friend request sent to ${w.username}`,
                        );
                      } else {
                        pushNote("warn", mapFriendErrorReason(res.reason));
                      }
                    });
                  }}
                  className="ep-bar-pill ep-press h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-white/85 hover:text-white cursor-pointer disabled:opacity-60 shrink-0 whitespace-nowrap"
                >
                  {outgoingPendingIds[w.watcherId] ? (
                    <>
                      <AppCheckIcon size={11} className="text-ok" />
                      <span>{isAr ? "أُرسل" : "Sent"}</span>
                    </>
                  ) : (
                    <>
                      <AppUserAddIcon size={11} className="text-accent-bright" />
                      <span>{isAr ? "إضافة" : "Add"}</span>
                    </>
                  )}
                </button>
              </div>
            ))}
          </section>
        </AnimatedCollapse>

        {/* Blocked Users (Collapsible) */}
        <AnimatedCollapse
          open={blockedUsers.length > 0}
          variant="liquid"
          durationMs={240}
          className="shrink-0"
          innerClassName="pt-2"
        >
          <section className="space-y-1">
            <button
              type="button"
              onClick={() => setBlockedExpanded((v) => !v)}
              className="w-full px-2 py-1 rounded-xl flex items-center justify-between text-[11px] font-medium text-muted hover:text-white cursor-pointer"
            >
              <span>
                {isAr
                  ? `المحظورون (${blockedUsers.length})`
                  : `Blocked (${blockedUsers.length})`}
              </span>
              <AppChevronIcon size={11} direction={blockedExpanded ? "up" : "down"} />
            </button>
            <AnimatedCollapse open={blockedExpanded} variant="liquid" durationMs={200}>
              <div className="space-y-1 pt-0.5">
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
                      className="ep-bar-pill ep-press h-6.5 px-2.5 rounded-full text-[10.5px] font-medium text-white/85 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {isAr ? "إلغاء الحظر" : "Unblock"}
                    </button>
                  </div>
                ))}
              </div>
            </AnimatedCollapse>
          </section>
        </AnimatedCollapse>

        {/* Friend Row Right-Click Context Menu */}
        {friendContextMenuPresence.mounted &&
          friendContextMenuPresence.value &&
          createPortal(
            <div
              dir={dir}
              data-glass-region="true"
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                left: Math.max(8, Math.min(friendContextMenuPresence.value.x, window.innerWidth - 204)),
                top: Math.max(8, Math.min(friendContextMenuPresence.value.y, window.innerHeight - 220)),
              }}
              className={`ep-glass-submenu fixed z-[100] w-48 rounded-2xl p-1.5 shadow-2xl ${
                friendContextMenuPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  if (!friendContextMenuPresence.value) return;
                  setHubProfileFriendId(friendContextMenuPresence.value.friend.watcherId);
                  setFriendContextMenu(null);
                }}
                className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
              >
                <AppProfileCategoryIcon size={12} />
                <span>{isAr ? "عرض الملف الشخصي" : "View profile"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!friendContextMenuPresence.value) return;
                  const wid = friendContextMenuPresence.value.friend.watcherId;
                  setFriendPref(wid, { pinned: !friendPrefsByPeer[wid]?.pinned });
                  setFriendContextMenu(null);
                }}
                className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
              >
                <AppPinIcon size={12} pinned={Boolean(friendPrefsByPeer[friendContextMenuPresence.value.friend.watcherId]?.pinned)} />
                <span>
                  {friendPrefsByPeer[friendContextMenuPresence.value.friend.watcherId]?.pinned
                    ? isAr
                      ? "إلغاء التثبيت"
                      : "Unpin friend"
                    : isAr
                      ? "تثبيت في الأعلى"
                      : "Pin to top"}
                </span>
              </button>
              {(() => {
                const wid = friendContextMenuPresence.value.friend.watcherId;
                const isCf = Boolean(
                  friendPrefsByPeer[wid]?.closeFriend ?? friendContextMenuPresence.value.friend.isCloseFriend,
                );
                return (
                  <button
                    type="button"
                    onClick={() => {
                      setFriendPref(wid, { closeFriend: !isCf });
                      setFriendContextMenu(null);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
                  >
                    <AppCloseFriendStarIcon size={13} tone={isCf ? "self" : "outline"} className="shrink-0" />
                    <span className="truncate">
                      {isCf
                        ? isAr
                          ? "إزالة من المقربين"
                          : "Remove Close Friend"
                        : isAr
                          ? "إضافة للمقربين"
                          : "Add to Close Friends"}
                    </span>
                  </button>
                );
              })()}
              <button
                type="button"
                onClick={() => {
                  if (!friendContextMenuPresence.value) return;
                  const wid = friendContextMenuPresence.value.friend.watcherId;
                  setFriendPref(wid, { muted: !friendPrefsByPeer[wid]?.muted });
                  setFriendContextMenu(null);
                }}
                className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
              >
                <AppMuteFriendIcon size={12} muted={!friendPrefsByPeer[friendContextMenuPresence.value.friend.watcherId]?.muted} />
                <span>
                  {friendPrefsByPeer[friendContextMenuPresence.value.friend.watcherId]?.muted
                    ? isAr
                      ? "إلغاء الكتم"
                      : "Unmute"
                    : isAr
                      ? "كتم الإشعارات"
                      : "Mute notifications"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!friendContextMenuPresence.value) return;
                  markThreadUnread(friendContextMenuPresence.value.friend.watcherId);
                  setFriendContextMenu(null);
                }}
                className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-white/90 hover:bg-white/[0.08] flex items-center gap-2 cursor-pointer"
              >
                <AppMarkUnreadIcon size={12} />
                <span>{isAr ? "تحديد كغير مقروء" : "Mark as unread"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!friendContextMenuPresence.value) return;
                  const target = friendContextMenuPresence.value.friend;
                  setFriendContextMenu(null);
                  void requestConfirm({
                    title: isAr ? "مسح الدردشة" : "Clear chat",
                    message: isAr
                      ? `هل تريد مسح سجل الدردشة مع ${target.username}؟ لا يمكن التراجع عن هذا الإجراء.`
                      : `Clear your chat history with ${target.username}? This cannot be undone.`,
                    confirmLabel: isAr ? "مسح" : "Clear",
                    cancelLabel: isAr ? "إلغاء" : "Cancel",
                    tone: "danger",
                  }).then((ok) => {
                    if (!ok) return;
                    clearFriendChat(target.watcherId);
                    pushNote("info", isAr ? "تم مسح سجل الدردشة" : "Chat history cleared");
                  });
                }}
                className="w-full px-2.5 py-1.5 rounded-xl text-start text-[12px] text-bad hover:bg-bad/10 flex items-center gap-2 cursor-pointer"
              >
                <AppTrashIcon size={12} />
                <span>{isAr ? "مسح الدردشة" : "Clear chat"}</span>
              </button>
            </div>,
            document.body,
          )}
      </div>

      {/* Zero-border Footer: My Handle + Reset + Presence Privacy */}
      <footer ref={privacyMenuRef} className="px-4 pb-3 pt-1 flex items-center justify-between gap-2 shrink-0 relative">
        {parsedMyHandle ? (
          <div className="flex items-center gap-1.5 min-w-0">
            <GlassHoverTip label={isAr ? "نسخ معرّف الصديق" : "Copy your Epilod tag"} className="inline-flex min-w-0">
              <button
                type="button"
                onClick={handleCopyMyHandle}
                className="ep-bar-pill ep-press h-7.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11.5px] cursor-pointer min-w-0"
              >
                <span dir="ltr" className="inline-flex items-center min-w-0 [unicode-bidi:isolate]">
                  <span className="font-medium text-white/90 truncate">{parsedMyHandle.name}</span>
                  <span className="font-mono text-accent-bright shrink-0">#{parsedMyHandle.tag}</span>
                </span>
                {copiedHandle ? (
                  <AppCheckIcon size={11} className="text-ok shrink-0" />
                ) : (
                  <PartyCopyIcon size={11} className="text-muted shrink-0" />
                )}
              </button>
            </GlassHoverTip>
            {confirmRotate ? (
              <div className="inline-flex items-center gap-1 shrink-0">
                <GlassHoverTip
                  label={
                    isAr
                      ? "يغيّر معرّف الصديق Name#1234 (يبقى الأصدقاء الحاليون متصلين)"
                      : "Changes your shareable Name#1234 tag (existing friends stay connected)"
                  }
                >
                  <button
                    type="button"
                    disabled={rotateBusy}
                    onClick={() => void handleRotateTag()}
                    className="ep-bar-pill ep-press h-7 px-2 rounded-full text-[10.5px] font-medium text-warn hover:text-white cursor-pointer"
                  >
                    {rotateBusy ? "…" : (isAr ? "تأكيد؟" : "Reset?")}
                  </button>
                </GlassHoverTip>
                <button
                  type="button"
                  disabled={rotateBusy}
                  onClick={() => setConfirmRotate(false)}
                  aria-label={isAr ? "إلغاء إعادة التعيين" : "Cancel tag reset"}
                  className="ep-bar-icon-btn h-6 w-6 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer"
                >
                  <AppCloseIcon size={9} />
                </button>
              </div>
            ) : (
              <GlassHoverTip
                label={
                  isAr
                    ? "تغيير معرّف الصديق #1234 (الروابط القديمة تتوقف، والأصدقاء الحاليون يبقون)"
                    : "Reset your shareable #1234 tag (old links stop working; existing friends stay connected)"
                }
              >
                <button
                  type="button"
                  onClick={() => setConfirmRotate(true)}
                  className="ep-bar-pill ep-press h-7 px-2 rounded-full text-[10.5px] font-medium text-muted hover:text-white cursor-pointer shrink-0"
                >
                  {isAr ? "تغيير" : "Reset"}
                </button>
              </GlassHoverTip>
            )}
          </div>
        ) : (
          <span className="text-[11px] text-muted">{isAr ? "جارٍ الاتصال…" : "Connecting…"}</span>
        )}

        <button
          type="button"
          onClick={() => setPrivacyMenuOpen((v) => !v)}
          className="ep-bar-pill ep-press h-7.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-white/90 cursor-pointer shrink-0 whitespace-nowrap"
        >
          <AppStatusCircleIcon size={7} className={privacyMeta.dotText} />
          <AppEyePrivacyIcon size={12} mode={presencePrivacy} className="text-secondary shrink-0" />
          <span>{isAr ? privacyMeta.labelAr : privacyMeta.label}</span>
        </button>

        {privacyPresence.mounted && (
          <div
            style={{ transformOrigin: isAr ? "bottom left" : "bottom right" }}
            className={`${
              privacyPresence.exiting ? "ep-popover-bloom-out pointer-events-none" : "ep-popover-bloom"
            } ep-glass-submenu absolute end-3.5 bottom-11 z-40 w-[276px] rounded-2xl p-2.5 space-y-1`}
          >
            <div className="space-y-0.5">
              {(["public", "private", "invisible"] as PresencePrivacyMode[]).map((mode) => {
                const info = PRIVACY_LABELS[mode];
                const active = presencePrivacy === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setPresencePrivacy(mode);
                      if (privacyCloseTimerRef.current !== null) {
                        window.clearTimeout(privacyCloseTimerRef.current);
                      }
                      privacyCloseTimerRef.current = window.setTimeout(() => {
                        privacyCloseTimerRef.current = null;
                        setPrivacyMenuOpen(false);
                      }, 85);
                    }}
                    className={`w-full px-3 py-2 rounded-xl text-start flex items-center justify-between gap-3 cursor-pointer transition-colors duration-150 ${
                      privacyPresence.exiting && active
                        ? "bg-white/[0.06]"
                        : "hover:bg-white/[0.06] active:bg-white/[0.09]"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-[12px] font-medium text-white">
                        <AppStatusCircleIcon size={8} className={info.dotText} />
                        <span>{isAr ? info.labelAr : info.label}</span>
                      </div>
                      <div className="mt-0.5 ps-4 text-[11px] text-white/45 leading-snug">
                        {isAr ? info.descAr : info.desc}
                      </div>
                    </div>
                    {active && <AppCheckIcon size={13} className="text-white/90 shrink-0" />}
                  </button>
                );
              })}
            </div>

            <div className="pt-2 space-y-2">
              <div className="bg-black/35 p-[3px] rounded-xl flex items-center gap-0.5">
                {(["online", "dnd", "idle"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setAvailabilityMode(m)}
                    className={`flex-1 h-7 rounded-lg text-[11px] font-medium cursor-pointer transition-colors duration-150 ${
                      availabilityMode === m
                        ? "bg-white/[0.11] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                        : "text-white/50 hover:text-white/85"
                    }`}
                  >
                    {m === "dnd"
                      ? (isAr ? "عدم الإزعاج" : "DND")
                      : m === "idle"
                        ? (isAr ? "خامل" : "Idle")
                        : (isAr ? "نشط" : "Active")}
                  </button>
                ))}
              </div>
              <input
                type="text"
                maxLength={48}
                value={customStatusDraft}
                onChange={(e) => {
                  const next = e.target.value;
                  setCustomStatusDraft(next);
                  if (customStatusTimerRef.current !== null) {
                    window.clearTimeout(customStatusTimerRef.current);
                  }
                  customStatusTimerRef.current = window.setTimeout(() => {
                    customStatusTimerRef.current = null;
                    setCustomStatus(next);
                  }, 500);
                }}
                onBlur={() => {
                  if (customStatusTimerRef.current !== null) {
                    window.clearTimeout(customStatusTimerRef.current);
                    customStatusTimerRef.current = null;
                  }
                  if (customStatusDraft.trim() !== customStatus) {
                    setCustomStatus(customStatusDraft);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (customStatusTimerRef.current !== null) {
                      window.clearTimeout(customStatusTimerRef.current);
                      customStatusTimerRef.current = null;
                    }
                    setCustomStatus(customStatusDraft);
                    e.currentTarget.blur();
                  }
                }}
                placeholder={isAr ? "اكتب حالة مخصصة (حتى 48 حرفاً)…" : "Set custom status (max 48)…"}
                className="w-full h-8.5 px-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.09] focus:bg-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.10),inset_0_-1px_0_rgba(255,255,255,0.03)] focus:shadow-[inset_0_1px_0_rgba(255,255,255,0.20),inset_0_-1px_0_rgba(255,255,255,0.05)] transition-[background-color,box-shadow] duration-150 text-[11.5px] text-white placeholder:text-white/38 focus:outline-none"
              />
            </div>
          </div>
        )}
      </footer>

      <FriendProfileCardModal
        friend={hubProfileFriend}
        open={Boolean(hubProfileFriend)}
        onClose={() => setHubProfileFriendId(null)}
      />
      <MyQrShareModal
        handle={myHandle}
        open={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
      />
      <WatchSquadsModal
        open={squadsModalOpen}
        onClose={() => setSquadsModalOpen(false)}
      />
    </div>
  );
});

/**
 * HomeScreen's zero-backdrop docked right lounge (pushes main content smoothly).
 */
export const FriendsHomeDock = memo(function FriendsHomeDock() {
  const { dir } = useI18n();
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

  const resizeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
    setResizing(true);
    const startX = e.clientX;
    const startW = width;
    let latestW = width;

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(320, Math.min(440, Math.round(startW + (startX - ev.clientX))));
      latestW = next;
      setWidth(next);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      resizeCleanupRef.current = null;
    };
    const onUp = () => {
      setResizing(false);
      try {
        localStorage.setItem(HOME_DOCK_WIDTH_KEY, String(latestW));
      } catch {
        // ignore
      }
      cleanup();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    resizeCleanupRef.current = cleanup;
  };

  const isOpenSlot = drawerOpen && entered && !presence.exiting;

  useEffect(() => {
    const offset = isOpenSlot ? `${width}px` : "0px";
    document.documentElement.style.setProperty("--ep-right-dock-offset", offset);
    return () => {
      document.documentElement.style.setProperty("--ep-right-dock-offset", "0px");
    };
  }, [isOpenSlot, width]);

  if (!presence.mounted && !drawerOpen) return null;

  return (
    <div
      className="ep-chat-dock-slot h-full"
      data-open={isOpenSlot ? "true" : "false"}
      data-resizing={resizing ? "true" : undefined}
      style={{ width: isOpenSlot ? width : 0 }}
    >
      <aside
        aria-label={dir === "rtl" ? "قائمة الأصدقاء" : "Friends lounge"}
        dir={dir}
        className={`ep-chat-sidebar ep-chat-dock-panel h-full relative flex flex-col ${
          resizing ? "ep-chat-sidebar-resizing" : ""
        }`}
        style={{ width }}
      >
        {/* Left-edge drag resize grip */}
        <div
          onPointerDown={startResize}
          aria-label={dir === "rtl" ? "اسحب لتغيير العرض" : "Drag to resize"}
          className="absolute inset-y-0 left-0 w-2 -ml-1 z-30 cursor-ew-resize group flex items-center justify-center"
        >
          <div className="h-10 w-1 rounded-full bg-white/0 group-hover:bg-white/25" />
        </div>

        {renderOpen && <FriendsLoungePanel standalone onClose={closeDrawer} />}
      </aside>
    </div>
  );
});

export const FriendsDrawer = FriendsHomeDock;
