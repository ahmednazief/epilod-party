import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  computeMessageGroupPosition,
  formatChatClock,
  formatChatDateTime,
  formatChatDayLabel,
  formatChatFullDate,
  formatChatFullDateTime,
  formatMediaTimestamp,
  groupMessagesByDay,
  isPureEmojiMessage,
  MAX_CHAT_MESSAGE_CHARS,
  notifyPartyChatSeen,
  notifyPartyChatTyping,
  parseChatTokens,
  requestPartyChatImage,
  resetTypingThrottle,
  resolvePeerNameTint,
  sendPartyChatDelete,
  sendPartyChatEdit,
  sendPartyChatImage,
  retryPartyChatMessage,
  sendPartyChatMessage,
  shouldShowTimeDivider,
  textMentionsUsername,
  togglePartyChatReaction,
} from "../lib/chat";
import { loadChatHistoryPage, updateChatHistoryRoomNickname } from "../lib/chatHistory";
import { compressImageToWebP, formatBytesCompact, saveChatImageToDisk } from "../lib/chatImages";
import { captureCleanFrozenFrame, mpvSetPause, mpvSetVisible, safeMpvCall, streamRequestFromHost } from "../lib/mpv";
import { getCachedSeekbarThumbnails, getThumbnailFrameStyle } from "../lib/thumbnails";
import {
  EMOJI_CATEGORY_TABS,
  filterEmojiCatalog,
  isValidReactionEmoji,
  type EmojiCategory,
} from "../lib/reactions";
import { formatInviteLink, formatRoomCodeClipboardText } from "../lib/inviteLinks";
import {
  findMatchingFpsPreset,
  formatSignedOffset,
  FPS_PRESETS,
  isIdentityTransform,
} from "../lib/sourceAlignment";
import { archivePollToChat } from "../lib/pollArchive";
import { triggerActiveRoomRetry } from "../lib/networkRecovery";
import { syncSendPollAddOption, syncSendPollCreate, syncSendPollVote, syncSendRoomName, syncSendRoomVoiceNote } from "../lib/syncplay";
import { syncSendPartyBrb, syncSendTimelineHighlight, syncUserPause } from "../lib/syncplay";
import { RoomVoiceNoteBubble } from "./ui/RoomVoiceNoteBubble";
import {
  applyTimelineTransform,
  nudgeTimelineOffset,
  resetTimelineAlignment,
  runP2pAutoAlign,
  setSceneAlignMode,
} from "../lib/timelineActions";
import { playSoundCue } from "../lib/soundEffects";
import { startOrUpdateHostStream } from "../lib/streamActions";
import { isTextEntryElement } from "../lib/shortcuts";
import { resolveEffectiveUsername } from "../lib/syncController";
import { toggleVoiceSession } from "../lib/voiceActions";
import {
  blobToBase64,
  createVoiceLevelSampler,
  resolveSelectedMicConstraint,
  type VoiceLevelSampler,
} from "../lib/voiceNoteUtils";
import { useAnimatedPresence, usePresencePayload } from "../lib/useAnimatedPresence";
import { useStreamRequestState } from "../lib/useStreamRequestState";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import {
  canEditChatMessage,
  MAX_CHAT_SIDEBAR_WIDTH,
  MIN_CHAT_SIDEBAR_WIDTH,
  useChatStore,
  type ChatMessage,
} from "../store/useChatStore";
import { usePlayerStore } from "../store/usePlayerStore";
import {
  buildRecentRoomId,
  normalizeRecentServerHost,
  useRecentRoomsStore,
} from "../store/useRecentRoomsStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePollStore } from "../store/usePollStore";
import { useRecentWatchersStore } from "../store/useRecentWatchersStore";
import { useStreamStore } from "../store/useStreamStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVoiceStore } from "../store/useVoiceStore";
import { ChatStreamStrip } from "./ChatStreamStrip";
import { ChatVoiceStrip } from "./ChatVoiceStrip";
import {
  resolveSelfPingInfo,
  RoomAlignReadout,
  SecondAnchorButton,
} from "./PartyLoungeShared";
import { PartyViewersStrip } from "./PartyViewersStrip";
import { formatRoomCodeDisplay } from "./HomeScreen";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import {
  AppCheckIcon,
  AppChevronIcon,
  AppCloseIcon,
  AppDownloadIcon,
  AppInviteFriendsIcon,
  AppPinIcon,
  AppPlusIcon,
  AppResetIcon,
  AppSearchIcon,
  AppFriendsHubIcon,
  AppSlidersIcon,
  AppStreamBroadcastIcon,
  AppVoiceIcon,
  AppVoiceNoteMicIcon,
} from "./ui/AppIcons";
import { FriendsLoungePanel } from "./FriendsDrawer";
import { useFriendsStore } from "../store/useFriendsStore";
import { ContextMenu, type ContextMenuEntry } from "./ui/ContextMenu";
import { EmojiPickerTray } from "./ui/EmojiPickerTray";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { GlassSwitch, GlassSwitchTrack } from "./ui/GlassSwitch";
import { InviteFriendsPopover } from "./ui/InviteFriendsPopover";
import { VerifiedBadge } from "./ui/VerifiedBadge";
import { WatchPartyIcon } from "./ui/LobbyIcons";
import { hasRoomNameEmoji, RoomNameEmoji } from "./ui/RoomNameEmoji";
import {
  MenuChatPhotosIcon,
  MenuChatTriggerIcon,
  MenuCornerPeekIcon,
  MenuPhotoRetentionIcon,
} from "./ui/MenuIcons";
import { SegmentedTabs } from "./ui/SegmentedTabs";
import {
  EphemeralTimerRing,
  PartyAlignSceneIcon,
  PartyCopyIcon,
  PartyFpsMatchIcon,
  PartyLeaveIcon,
  PartyLinkIcon,
  PartySignalIcon,
  PlayerCameraSnapIcon,
  PlayerChatIcon,
  PlayerClockIcon,
  PlayerCollapseRightIcon,
  PlayerEditIcon,
  PlayerHighlightIcon,
  PlayerImageIcon,
  PlayerMessageReceiptIcon,
  PlayerMoreIcon,
  PlayerPauseIcon,
  PlayerPlayIcon,
  PlayerReplyIcon,
  PlayerResyncIcon,
  PlayerTrashIcon,
  PlayerSendIcon,
  PlayerSmileIcon,
} from "./ui/PlayerIcons";
import { PollCardSurface } from "./ui/PollCardSurface";
import { ProfileAvatar, resolvePeerAvatarId } from "./ui/ProfileAvatar";

interface ChatSidebarProps {
  docked: boolean;
  exiting: boolean;
  width?: number;
  topChromeOffset: boolean;
  suppressVoiceLounge?: boolean;
  suppressStreamInvite?: boolean;
  soloFriendsOnly?: boolean;
  onClose: () => void;
  onLeaveRoom?: () => void;
  onSeekToTimestamp: (secs: number) => void;
  onResizingChange?: (resizing: boolean) => void;
  onDockTransitionEnd?: () => void;
  onWatchStream?: () => void | Promise<void>;
  onLeaveStream?: () => void | Promise<void>;
}

function getQuickChips(isAr: boolean): readonly string[] {
  return isAr
    ? ["جاهزين؟ 🍿", "لحظة، سأعود", "فحص الصوت 🔊"]
    : ["Ready? 🍿", "Hold on, brb", "Audio check 🔊"];
}

function getBubbleRadiusClass(
  isSelf: boolean,
  pos: ReturnType<typeof computeMessageGroupPosition>,
): string {
  if (isSelf) {
    switch (pos) {
      case "solo":
        return "rounded-[18px] rounded-ee-[6px]";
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
      return "rounded-[18px] rounded-es-[6px]";
    case "first":
      return "rounded-[18px] rounded-es-[6px]";
    case "middle":
      return "rounded-[18px] rounded-s-[7px]";
    case "last":
      return "rounded-[18px] rounded-ss-[6px]";
  }
}

function MessageReactionBadge({
  entries,
  isSelf,
  isJumboEmoji,
  hideParticipants,
  onToggle,
}: {
  entries: Array<[string, string[]]>;
  isSelf: boolean;
  isJumboEmoji: boolean;
  hideParticipants: boolean;
  onToggle: (emoji: string) => void;
}) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const presence = usePresencePayload(entries.length > 0 ? entries : null, 160);
  if (!presence.mounted || !presence.value) return null;

  const activeEntries = presence.value;
  const totalReactions = activeEntries.reduce((sum, [, users]) => sum + users.length, 0);

  return (
    <div
      className={`relative z-10 flex items-center ${
        isJumboEmoji ? "mt-0.5 px-1" : "-mt-2.5 mx-2.5"
      } ${isSelf ? "justify-end" : "justify-start"}`}
    >
      <div
        data-self={isSelf ? "true" : "false"}
        className={`ep-chat-reaction-badge inline-flex items-center gap-0.5 h-[22px] min-w-[22px] px-1.5 rounded-full num ${
          presence.exiting ? "ep-chat-react-out pointer-events-none" : "ep-chat-react-pop"
        } ${isSelf ? "origin-top-right" : "origin-top-left"}`}
      >
        {activeEntries.map(([emoji, users]) => (
          <GlassHoverTip
            key={emoji}
            label={
              hideParticipants
                ? isAr
                  ? `${users.length} تفاعل`
                  : `${users.length} reacted`
                : users.join(", ")
            }
            placement="top"
          >
            <button
              type="button"
              onClick={() => onToggle(emoji)}
              aria-label={
                hideParticipants
                  ? isAr
                    ? `تفاعل ${emoji} (${users.length})`
                    : `${emoji} reaction (${users.length})`
                  : isAr
                    ? `تفاعل ${emoji} من ${users.join(", ")}`
                    : `${emoji} reacted by ${users.join(", ")}`
              }
              className="ep-chat-react-emoji-in inline-flex items-center justify-center h-[18px] min-w-[18px] rounded-full text-[12px] leading-none cursor-pointer"
            >
              {emoji}
            </button>
          </GlassHoverTip>
        ))}
        {totalReactions > 1 && (
          <span className="ep-chat-react-count-in text-[11px] font-medium text-white/85 leading-none px-0.5">
            {totalReactions}
          </span>
        )}
      </div>
    </div>
  );
}

export const ChatSidebar = memo(function ChatSidebar({
  docked,
  exiting,
  width,
  topChromeOffset,
  suppressVoiceLounge = false,
  suppressStreamInvite = false,
  soloFriendsOnly = false,
  onClose,
  onLeaveRoom,
  onSeekToTimestamp,
  onResizingChange,
  onDockTransitionEnd,
  onWatchStream,
}: ChatSidebarProps) {
  const { dir, t, locale } = useI18n();
  const isAr = locale === "ar";
  const sidebarMode = useFriendsStore((s) => s.sidebarMode);
  const setSidebarMode = useFriendsStore((s) => s.setSidebarMode);
  const friendsList = useFriendsStore((s) => s.friends);
  const incomingRequestsCount = useFriendsStore((s) => s.incomingRequests.length);
  const friendsBadgeCount = useMemo(
    () =>
      incomingRequestsCount +
      friendsList.reduce((acc, f) => acc + f.unreadCount, 0),
    [friendsList, incomingRequestsCount],
  );
  const showingFriends = soloFriendsOnly || sidebarMode === "friends";
  const messages = useChatStore((s) => s.messages);
  const unreadSinceId = useChatStore((s) => s.unreadSinceId);
  const replyToId = useChatStore((s) => s.replyToId);
  const editingMsgId = useChatStore((s) => s.editingMsgId);
  const setReplyToId = useChatStore((s) => s.setReplyToId);
  const setEditingMsgId = useChatStore((s) => s.setEditingMsgId);
  const typingPeers = useChatStore((s) => s.typingPeers);
  const seenByPeer = useChatStore((s) => s.seenByPeer);
  const chatOpen = useChatStore((s) => s.chatOpen);
  const revealImageSpoiler = useChatStore((s) => s.revealImageSpoiler);
  const pruneExpiredTyping = useChatStore((s) => s.pruneExpiredTyping);
  const sidebarWidth = useChatStore((s) => s.sidebarWidth);
  const resolvedSidebarWidth = width ?? sidebarWidth;
  const setSidebarWidth = useChatStore((s) => s.setSidebarWidth);
  const historyRoomId = useChatStore((s) => s.historyRoomId);
  const hasMoreHistory = useChatStore((s) => s.hasMoreHistory);
  const loadingHistory = useChatStore((s) => s.loadingHistory);
  const sessionDividerBeforeId = useChatStore((s) => s.sessionDividerBeforeId);
  const setLoadingHistory = useChatStore((s) => s.setLoadingHistory);
  const prependOlderHistory = useChatStore((s) => s.prependOlderHistory);

  const username = useAppStore((s) => s.username);
  const localAvatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const chatQuickReactions = useAppStore((s) => s.chatQuickReactions);
  const setChatQuickReactionAt = useAppStore((s) => s.setChatQuickReactionAt);
  const resetChatQuickReactions = useAppStore((s) => s.resetChatQuickReactions);
  const pushRecentEmoji = useAppStore((s) => s.pushRecentEmoji);
  const chatPeeksEnabled = useAppStore((s) => s.chatPeeksEnabled);
  const setChatPeeksEnabled = useAppStore((s) => s.setChatPeeksEnabled);
  const pauseOnPeerDisconnect = useAppStore((s) => s.pauseOnPeerDisconnect);
  const setPauseOnPeerDisconnect = useAppStore((s) => s.setPauseOnPeerDisconnect);
  const chatTriggerPlacement = useAppStore((s) => s.chatTriggerPlacement);
  const setChatTriggerPlacement = useAppStore((s) => s.setChatTriggerPlacement);
  const chatImageMode = useAppStore((s) => s.chatImageMode);
  const setChatImageMode = useAppStore((s) => s.setChatImageMode);
  const chatImageRetention = useAppStore((s) => s.chatImageRetention);
  const setChatImageRetention = useAppStore((s) => s.setChatImageRetention);
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const seekbarThumbnails = useAppStore((s) => s.seekbarThumbnails);
  const roomCode = useAppStore((s) => s.roomCode);
  const literalRoom = useAppStore((s) => s.literalRoom);
  const serverEndpoint = useAppStore((s) => s.serverEndpoint);

  const syncStatus = useSyncStore((s) => s.status);
  const participants = useSyncStore((s) => s.participants);
  const roomControl = useSyncStore((s) => s.roomControl);
  const partyBrb = useSyncStore((s) => s.partyBrb);
  const timelineOffsetSecs = useSyncStore((s) => s.timelineOffsetSecs);
  const timelineScale = useSyncStore((s) => s.timelineScale);
  const alignMode = useSyncStore((s) => s.alignMode);
  const timelineSegments = useSyncStore((s) => s.timelineSegments);
  const alignAnchor1 = useSyncStore((s) => s.alignAnchor1);
  const p2pStatus = useSyncStore((s) => s.p2pStatus);
  const syncHealth = useSyncStore((s) => s.syncHealth);
  const voiceEnabled = useVoiceStore((s) => s.voiceEnabled);
  const voiceJoined = useVoiceStore((s) => s.joined);
  const voiceRoster = useVoiceStore((s) => s.roster);
  const selfPing = resolveSelfPingInfo(syncHealth, voiceRoster, p2pStatus);

  const mediaLoaded = usePlayerStore((s) => s.loaded);
  const durationSecs = usePlayerStore((s) => s.durationSecs);
  const effectiveUsername = resolveEffectiveUsername(syncStatus, username);
  const streamRole = useStreamStore((s) => s.role);
  const activeStream = useStreamStore((s) => s.activeStream);
  const streamQuality = useStreamStore((s) => s.qualityPreset);
  const reqState = useStreamRequestState();
  const peerHasMedia = participants.some(
    (p) =>
      p.username.trim().toLowerCase() !== effectiveUsername.trim().toLowerCase() &&
      Boolean(p.fileName),
  );

  const [draft, setDraft] = useState("");
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [msgContextMenu, setMsgContextMenu] = useState<{
    msgId: string;
    x: number;
    y: number;
  } | null>(null);
  const [reactionPopover, setReactionPopover] = useState<{
    msgId: string;
    left: number;
    top: number;
    alignRight: boolean;
    expanded: boolean;
  } | null>(null);
  const [reactionQuery, setReactionQuery] = useState("");
  const [reactionCategory, setReactionCategory] = useState<"all" | EmojiCategory>("all");
  const reactionPopoverRef = useRef<HTMLDivElement | null>(null);
  const reactionPopoverPresence = usePresencePayload(reactionPopover, 170);
  const [revealedSpoilers, setRevealedSpoilers] = useState<Record<string, boolean>>({});
  const [pollDraftOpen, setPollDraftOpen] = useState(false);
  const [pollAllowAddOptions, setPollAllowAddOptions] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptions, setPollOptions] = useState<string[]>(["", ""]);
  const [pollNowTick, setPollNowTick] = useState(() => Date.now());
  const activePoll = usePollStore((s) => s.activePoll);
  const createOrReceivePoll = usePollStore((s) => s.createOrReceivePoll);
  const addOptionToPoll = usePollStore((s) => s.addOptionToPoll);
  const castOrReceiveVote = usePollStore((s) => s.castOrReceiveVote);
  const dismissPoll = usePollStore((s) => s.dismissPoll);
  const [editingQuickSlot, setEditingQuickSlot] = useState<number | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [timingMenuOpen, setTimingMenuOpen] = useState(false);
  const [leaveRoomConfirm, setLeaveRoomConfirm] = useState(false);
  const [voiceExpanded, setVoiceExpanded] = useState(false);
  const prevVoiceJoinedRef = useRef(voiceJoined);

  const handleVoiceExpandedChange = useCallback((next: boolean) => {
    setVoiceExpanded(next);
    try {
      localStorage.setItem("ep.voiceStripExpanded", next ? "true" : "false");
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    const wasJoined = prevVoiceJoinedRef.current;
    prevVoiceJoinedRef.current = voiceJoined;
    if (!voiceJoined) {
      setVoiceExpanded(false);
      return;
    }
    if (!wasJoined && voiceJoined) {
      let prefersCollapsed = false;
      try {
        prefersCollapsed = localStorage.getItem("ep.voiceStripExpanded") === "false";
      } catch {
        prefersCollapsed = false;
      }
      if (!prefersCollapsed) {
        let raf1 = 0;
        let raf2 = 0;
        raf1 = window.requestAnimationFrame(() => {
          raf2 = window.requestAnimationFrame(() => {
            setVoiceExpanded(true);
          });
        });
        return () => {
          window.cancelAnimationFrame(raf1);
          window.cancelAnimationFrame(raf2);
        };
      }
    }
  }, [voiceJoined]);
  const [roomCodeCopied, setRoomCodeCopied] = useState(false);
  const [roomLinkCopied, setRoomLinkCopied] = useState(false);
  const [editingRoomName, setEditingRoomName] = useState(false);
  const [roomNameDraft, setRoomNameDraft] = useState("");
  const inviteBtnRef = useRef<HTMLButtonElement | null>(null);
  const emojiTrayRef = useRef<HTMLDivElement | null>(null);
  const emojiBtnRef = useRef<HTMLButtonElement | null>(null);
  const roomNameInputRef = useRef<HTMLInputElement | null>(null);
  const roomCopyTimerRef = useRef<number | null>(null);
  const roomLinkCopyTimerRef = useRef<number | null>(null);

  const recentRooms = useRecentRoomsStore((s) => s.rooms);
  const setRecentRoomNickname = useRecentRoomsStore((s) => s.setNickname);
  const togglePinRecentRoom = useRecentRoomsStore((s) => s.togglePin);
  const recentWatchers = useRecentWatchersStore((s) => s.watchers);
  const watcherOnlineMap = useRecentWatchersStore((s) => s.onlineMap);
  const hasOnlineInviteTarget = useMemo(() => {
    const activeNames = new Set(participants.map((p) => p.username.trim().toLowerCase()));
    return recentWatchers.some(
      (w) =>
        watcherOnlineMap[w.watcherId]?.online &&
        !activeNames.has(w.username.trim().toLowerCase()),
    );
  }, [participants, recentWatchers, watcherOnlineMap]);
  const currentRoomId = useMemo(() => {
    const clean = roomCode.trim();
    if (!clean) return null;
    return buildRecentRoomId(clean, normalizeRecentServerHost(serverEndpoint), literalRoom);
  }, [roomCode, serverEndpoint, literalRoom]);
  const currentRoomEntry = currentRoomId
    ? recentRooms.find((r) => r.id === currentRoomId)
    : undefined;
  const isCurrentRoomPinned = Boolean(currentRoomEntry?.pinned);
  const roomNickname = currentRoomEntry?.nickname?.trim() || "";

  useEffect(() => {
    if (!editingRoomName) return;
    const raf = window.requestAnimationFrame(() => {
      roomNameInputRef.current?.focus();
      roomNameInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editingRoomName]);

  const startEditingRoomName = useCallback(() => {
    if (!roomCode.trim()) return;
    setRoomNameDraft(roomNickname);
    setEditingRoomName(true);
  }, [roomCode, roomNickname]);

  const cancelEditingRoomName = useCallback(() => {
    setEditingRoomName(false);
  }, []);

  const commitRoomName = useCallback(() => {
    setEditingRoomName(false);
    if (!currentRoomId || !roomCode.trim()) return;
    const trimmed = roomNameDraft.trim().slice(0, 40);
    if (trimmed === roomNickname) return;
    if (currentRoomEntry) {
      setRecentRoomNickname(currentRoomId, trimmed);
    } else if (trimmed) {
      const appNow = useAppStore.getState();
      useRecentRoomsStore.getState().recordJoin({
        roomName: roomCode.trim(),
        serverHost: normalizeRecentServerHost(serverEndpoint),
        literalRoom,
        hasPassword: Boolean(appNow.serverPassword),
        hostOnly: appNow.hostOnlyRoom,
        nickname: trimmed,
      });
    }
    void updateChatHistoryRoomNickname(currentRoomId, trimmed);
    void syncSendRoomName(trimmed).catch(() => undefined);
  }, [
    currentRoomId,
    roomCode,
    roomNameDraft,
    roomNickname,
    currentRoomEntry,
    setRecentRoomNickname,
    serverEndpoint,
    literalRoom,
  ]);

  const handleTogglePinCurrentRoom = useCallback(() => {
    if (!currentRoomId || !roomCode.trim()) return;
    if (!currentRoomEntry) {
      const appNow = useAppStore.getState();
      useRecentRoomsStore.getState().recordJoin({
        roomName: roomCode.trim(),
        serverHost: normalizeRecentServerHost(serverEndpoint),
        literalRoom,
        hasPassword: Boolean(appNow.serverPassword),
        hostOnly: appNow.hostOnlyRoom,
      });
    }
    togglePinRecentRoom(currentRoomId);
  }, [
    currentRoomId,
    roomCode,
    currentRoomEntry,
    serverEndpoint,
    literalRoom,
    togglePinRecentRoom,
  ]);
  const [atBottom, setAtBottom] = useState(true);
  const [unseenBelow, setUnseenBelow] = useState(0);
  const [pulsingMsgId, setPulsingMsgId] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [resizing, setResizing] = useState(false);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [sendRecoil, setSendRecoil] = useState(false);
  const [pendingImage, setPendingImage] = useState<{
    width: number;
    height: number;
    byteLen: number;
    dataB64: string;
    objectUrl: string;
    spoiler: boolean;
  } | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const pendingImagePresence = usePresencePayload(pendingImage, 190);
  const imageErrorPresence = usePresencePayload(imageError, 190);
  const [dragOverImage, setDragOverImage] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{
    msgId: string;
    objectUrl: string;
    caption?: string;
  } | null>(null);
  const lightboxPresence = usePresencePayload(lightboxImage, 200);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const reducedMotion = useAppStore((s) => s.reducedMotion);
  const [dockExpanded, setDockExpanded] = useState(() => !docked || (reducedMotion && !exiting));
  const sendRecoilTimerRef = useRef<number | null>(null);
  const [vnRecording, setVnRecording] = useState(false);
  const [vnElapsedMs, setVnElapsedMs] = useState(0);
  const vnRecorderRef = useRef<MediaRecorder | null>(null);
  const vnStreamRef = useRef<MediaStream | null>(null);
  const vnChunksRef = useRef<BlobPart[]>([]);
  const vnStartMsRef = useRef(0);
  const vnTimerRef = useRef<number | null>(null);
  const vnSamplerRef = useRef<VoiceLevelSampler | null>(null);
  const vnStartingRef = useRef(false);
  const vnUnmountedRef = useRef(false);

  const stopVoiceNoteRecording = useCallback((send: boolean) => {
    if (vnTimerRef.current !== null) {
      window.clearInterval(vnTimerRef.current);
      vnTimerRef.current = null;
    }
    if (!send) {
      vnSamplerRef.current?.stop();
      vnSamplerRef.current = null;
    }
    const rec = vnRecorderRef.current;
    vnRecorderRef.current = null;
    if (rec && rec.state !== "inactive") {
      if (!send) {
        vnChunksRef.current = [];
        rec.onstop = null;
      }
      try {
        rec.stop();
      } catch {
        // Ignore stop errors
      }
    }
    if (!send && vnStreamRef.current) {
      vnStreamRef.current.getTracks().forEach((t) => t.stop());
      vnStreamRef.current = null;
    }
    setVnRecording(false);
    setVnElapsedMs(0);
  }, []);

  useEffect(() => {
    vnUnmountedRef.current = false;
    return () => {
      vnUnmountedRef.current = true;
      stopVoiceNoteRecording(false);
    };
  }, [stopVoiceNoteRecording]);

  const startVoiceNoteRecording = useCallback(async () => {
    if (
      vnRecording ||
      vnStartingRef.current ||
      typeof MediaRecorder === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      return;
    }
    vnStartingRef.current = true;
    try {
      const audioConstraint = await resolveSelectedMicConstraint(
        useVoiceStore.getState().inputDevice,
      );
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
      if (vnUnmountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      vnStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";
      const rec = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 12_000 });
      const sampler = createVoiceLevelSampler(stream);
      vnSamplerRef.current = sampler;
      vnChunksRef.current = [];
      vnStartMsRef.current = Date.now();
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          vnChunksRef.current.push(ev.data);
        }
      };
      rec.onstop = async () => {
        sampler.stop();
        if (vnSamplerRef.current === sampler) {
          vnSamplerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        if (vnStreamRef.current === stream) {
          vnStreamRef.current = null;
        }
        const durationMs = Math.max(400, Math.min(20_000, Date.now() - vnStartMsRef.current));
        const blob = new Blob(vnChunksRef.current, { type: mimeType });
        vnChunksRef.current = [];
        if (blob.size < 256) {
          setImageError(isAr ? "الرسالة الصوتية قصيرة جداً." : "Voice note was too short.");
          return;
        }
        if (sampler.getSampleCount() >= 2 && sampler.getPeakRms() < 0.0005) {
          setImageError(
            isAr
              ? "لم يُلتقط أي صوت من الميكروفون — تحقق من إعدادات الميكروفون."
              : "No audio detected from microphone — check your mic input.",
          );
          return;
        }
        if (blob.size > 48_000) {
          setImageError(
            isAr
              ? "تجاوزت الرسالة الصوتية حد 48 كيلوبايت — جرّب مقطعاً أقصر."
              : "Voice note exceeds 48 KB size limit — try a shorter clip.",
          );
          return;
        }
        const b64 = await blobToBase64(blob).catch(() => "");
        if (!b64 || vnUnmountedRef.current) return;
        const id = `vn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const waveform = sampler.buildWaveform(24, 40);
        const appNow = useAppStore.getState();
        const syncNow = useSyncStore.getState();
        const senderName = resolveEffectiveUsername(syncNow.status, appNow.username);
        useChatStore.getState().appendVoiceNoteMessage({
          id,
          sender: senderName,
          avatarId: appNow.avatarId || "popcorn",
          durationMs,
          dataB64: b64,
          waveform,
          isSelf: true,
          via: syncNow.status.state === "connected" ? "p2p" : "local",
        });
        void syncSendRoomVoiceNote({
          id,
          avatarId: appNow.avatarId || "popcorn",
          durationMs,
          dataB64: b64,
          waveform,
        }).catch(() => {});
      };
      vnRecorderRef.current = rec;
      rec.start(250);
      setVnRecording(true);
      setVnElapsedMs(0);
      vnTimerRef.current = window.setInterval(() => {
        const elapsed = Date.now() - vnStartMsRef.current;
        setVnElapsedMs(elapsed);
        if (elapsed >= 20_000) {
          stopVoiceNoteRecording(true);
        }
      }, 200);
    } catch {
      stopVoiceNoteRecording(false);
      setImageError(
        isAr
          ? "تم رفض إذن الميكروفون أو أنه غير متاح."
          : "Microphone permission denied or unavailable.",
      );
    } finally {
      vnStartingRef.current = false;
    }
  }, [isAr, vnRecording, stopVoiceNoteRecording]);

  useEffect(() => {
    if (!docked) {
      setDockExpanded(true);
      return;
    }
    if (reducedMotion) {
      setDockExpanded(!exiting);
      return;
    }
    if (exiting) {
      setDockExpanded(false);
      return;
    }
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        setDockExpanded(true);
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [docked, exiting, reducedMotion]);

  useEffect(() => {
    const offset = docked && dockExpanded ? `${resolvedSidebarWidth}px` : "0px";
    document.documentElement.style.setProperty("--ep-right-dock-offset", offset);
    return () => {
      document.documentElement.style.setProperty("--ep-right-dock-offset", "0px");
    };
  }, [docked, dockExpanded, resolvedSidebarWidth]);

  const optionsPresence = useAnimatedPresence(optionsOpen, 170);
  const optionsMenuRef = useRef<HTMLDivElement | null>(null);
  const attachMenuPresence = useAnimatedPresence(attachMenuOpen, 160);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const msgRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const prevMsgCountRef = useRef(messages.length);
  const lastLatestMsgIdRef = useRef<string | null>(messages[messages.length - 1]?.id ?? null);
  const prevMsgIdsRef = useRef<Set<string>>(new Set(messages.map((m) => m.id)));
  const pendingPrependScrollRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const atBottomRef = useRef(true);
  atBottomRef.current = atBottom;

  const messageById = useMemo(() => {
    const map = new Map<string, ChatMessage>();
    for (const m of messages) {
      map.set(m.id, m);
    }
    return map;
  }, [messages]);

  const hoverCloseTimerRef = useRef<number | null>(null);

  const cancelHoverReactionClose = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  const scheduleHoverReactionClose = useCallback(() => {
    cancelHoverReactionClose();
    hoverCloseTimerRef.current = window.setTimeout(() => {
      hoverCloseTimerRef.current = null;
      setReactionPopover((cur) => (cur && !cur.expanded ? null : cur));
    }, 125);
  }, [cancelHoverReactionClose]);

  const openReactionPopoverAt = useCallback(
    (msgId: string, rect: DOMRect, isSelf: boolean, expanded: boolean) => {
      cancelHoverReactionClose();
      if (expanded) {
        setEditingQuickSlot(null);
        setReactionQuery("");
      }
      const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
      const vh = typeof window !== "undefined" ? window.innerHeight : 720;
      const approxWidth = expanded ? 280 : 176;
      const approxHeight = expanded ? 360 : 34;
      const visualRight = dir === "rtl" ? !isSelf : isSelf;
      const preferredLeft = expanded
        ? visualRight
          ? rect.right - approxWidth
          : rect.left
        : visualRight
          ? rect.right - approxWidth - 4
          : rect.left + 4;
      const left = Math.max(12, Math.min(Math.round(preferredLeft), vw - approxWidth - 12));
      const preferredTop = expanded
        ? rect.top - approxHeight - 8 >= 12
          ? rect.top - approxHeight - 6
          : rect.bottom + 6
        : rect.top - 22 >= 12
          ? rect.top - 22
          : rect.bottom - 8;
      const top = Math.max(12, Math.min(Math.round(preferredTop), vh - approxHeight - 12));
      setReactionPopover((cur) => {
        if (
          cur &&
          cur.msgId === msgId &&
          cur.left === left &&
          cur.top === top &&
          cur.alignRight === isSelf &&
          cur.expanded === expanded
        ) {
          return cur;
        }
        return { msgId, left, top, alignRight: isSelf, expanded };
      });
    },
    [cancelHoverReactionClose, dir],
  );

  const handleSaveChatImage = useCallback(
    (imgUrl: string | null | undefined) => {
      if (!imgUrl) return;
      void saveChatImageToDisk(imgUrl)
        .then((saved) => {
          if (saved) {
            useNotificationStore.getState().push("success", isAr ? "تم حفظ الصورة." : "Image saved.");
          }
        })
        .catch((err) => {
          useNotificationStore
            .getState()
            .push(
              "error",
              err instanceof Error ? err.message : isAr ? "تعذّر حفظ الصورة." : "Could not save image.",
            );
        });
    },
    [isAr],
  );

  const replyTarget = replyToId ? (messageById.get(replyToId) ?? null) : null;
  const editTarget = editingMsgId ? (messageById.get(editingMsgId) ?? null) : null;
  const msgContextTarget = msgContextMenu ? (messageById.get(msgContextMenu.msgId) ?? null) : null;
  const msgContextEntries = useMemo<ContextMenuEntry[]>(() => {
    if (!msgContextTarget || msgContextTarget.kind !== "message") return [];
    const target = msgContextTarget;
    const localLower = effectiveUsername.trim().toLowerCase();
    const activeEmojis = new Set<string>();
    for (const [em, users] of Object.entries(target.reactions)) {
      if (localLower && users.some((u) => u.trim().toLowerCase() === localLower)) {
        activeEmojis.add(em);
      }
    }
    const items: ContextMenuEntry[] = [
      {
        type: "reactions",
        id: "quick-reacts",
        emojis: chatQuickReactions,
        activeEmojis,
        onSelectEmoji: (em) => togglePartyChatReaction(target.id, em),
        onMore: (r) => openReactionPopoverAt(target.id, r, target.isSelf, true),
      },
      { id: "div-reacts", type: "divider" },
      {
        id: "reply",
        label: isAr ? "رد" : "Reply",
        icon: <PlayerReplyIcon size={13} />,
        onSelect: () => {
          setReplyToId(target.id);
          textareaRef.current?.focus({ preventScroll: true });
        },
      },
    ];
    if (target.text.trim()) {
      items.push({
        id: "copy",
        label: isAr ? "نسخ النص" : "Copy Text",
        icon: <PartyCopyIcon size={13} />,
        onSelect: () => {
          void navigator.clipboard?.writeText(target.text).catch(() => undefined);
        },
      });
    }
    if (
      target.image?.status === "ready" &&
      target.image.objectUrl &&
      (!target.image.spoiler || target.image.revealed)
    ) {
      items.push({
        id: "save-image",
        label: isAr ? "حفظ الصورة…" : "Save Image…",
        icon: <AppDownloadIcon size={13} />,
        onSelect: () => {
          handleSaveChatImage(target.image?.objectUrl);
        },
      });
    }
    if (target.isSelf) {
      items.push({ id: "div-self", type: "divider" });
      if (canEditChatMessage(target)) {
        items.push({
          id: "edit",
          label: isAr ? "تعديل الرسالة" : "Edit Message",
          icon: <PlayerEditIcon size={13} />,
          onSelect: () => {
            setEditingMsgId(target.id);
            window.setTimeout(() => textareaRef.current?.focus({ preventScroll: true }), 0);
          },
        });
      }
      items.push({
        id: "delete",
        label: isAr ? "حذف الرسالة" : "Delete Message",
        icon: <PlayerTrashIcon size={13} className="text-bad" />,
        onSelect: () => {
          sendPartyChatDelete(target.id);
        },
      });
    }
    return items;
  }, [
    chatQuickReactions,
    effectiveUsername,
    handleSaveChatImage,
    isAr,
    msgContextTarget,
    openReactionPopoverAt,
    setEditingMsgId,
    setReplyToId,
  ]);
  const composerBannerPayload = useMemo(
    () =>
      editTarget
        ? { mode: "edit" as const, msg: editTarget }
        : replyTarget
          ? { mode: "reply" as const, msg: replyTarget }
          : null,
    [editTarget, replyTarget],
  );
  const activePollId = activePoll?.id ?? null;
  const activePollClosed = activePoll?.closed ?? true;
  const activePollExpiresAtMs = activePoll?.expiresAtMs ?? 0;
  useEffect(() => {
    if (!activePollId || activePollClosed) return;
    const now = Date.now();
    setPollNowTick(now);
    if (now >= activePollExpiresAtMs) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setPollNowTick(t);
      if (t >= activePollExpiresAtMs) {
        window.clearInterval(id);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [activePollId, activePollClosed, activePollExpiresAtMs]);

  const handleCreatePoll = async () => {
    if (syncStatus.state !== "connected") return;
    const q = pollQuestion.trim().slice(0, 80);
    const opts = pollOptions.map((o) => o.trim().slice(0, 32)).filter(Boolean).slice(0, 4);
    if (!q || opts.length < 2) return;
    const pollId = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const ttlSecs = pollAllowAddOptions ? 60 : 30;
    const allowAdd = pollAllowAddOptions;
    const displaced = createOrReceivePoll({
      id: pollId,
      question: q,
      options: opts,
      ttlSecs,
      allowAddOptions: allowAdd,
      creator: effectiveUsername,
    });
    if (displaced) {
      archivePollToChat(displaced, effectiveUsername);
    }
    setPollDraftOpen(false);
    setPollQuestion("");
    setPollOptions(["", ""]);
    setPollAllowAddOptions(false);
    await syncSendPollCreate({
      id: pollId,
      question: q,
      options: opts,
      ttlSecs,
      allowAddOptions: allowAdd,
    }).catch(() => undefined);
  };

  const handleAddPollOption = async (pollId: string, text: string) => {
    if (syncStatus.state !== "connected") return;
    if (!addOptionToPoll(pollId, text, effectiveUsername)) return;
    await syncSendPollAddOption(pollId, text).catch(() => undefined);
  };

  const handleVotePoll = async (pollId: string, optionIdx: number) => {
    if (syncStatus.state !== "connected") return;
    castOrReceiveVote(pollId, effectiveUsername, optionIdx);
    await syncSendPollVote(pollId, optionIdx).catch(() => undefined);
  };

  const composerBanner = usePresencePayload(composerBannerPayload, 250);

  useEffect(() => {
    if (editTarget && editTarget.isSelf) {
      setDraft(editTarget.text);
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus({ preventScroll: true });
          ta.setSelectionRange(editTarget.text.length, editTarget.text.length);
        }
      });
    }
  }, [editTarget]);

  // Close options, attach, emoji & reaction popovers on outside click
  useEffect(() => {
    if (!optionsOpen && !attachMenuOpen && !emojiOpen && !reactionPopover) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (target instanceof Element && target.closest('[role="listbox"]')) {
        return;
      }
      if (optionsOpen && optionsMenuRef.current && !optionsMenuRef.current.contains(target)) {
        setOptionsOpen(false);
      }
      if (attachMenuOpen && attachMenuRef.current && !attachMenuRef.current.contains(target)) {
        setAttachMenuOpen(false);
      }
      if (
        emojiOpen &&
        emojiTrayRef.current &&
        !emojiTrayRef.current.contains(target) &&
        (!emojiBtnRef.current || !emojiBtnRef.current.contains(target))
      ) {
        setEmojiOpen(false);
      }
      if (
        reactionPopover &&
        reactionPopoverRef.current &&
        !reactionPopoverRef.current.contains(target)
      ) {
        setReactionPopover(null);
        setEditingQuickSlot(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [attachMenuOpen, emojiOpen, optionsOpen, reactionPopover]);

  useEffect(() => {
    if (!attachMenuOpen && !optionsOpen && !emojiOpen && !reactionPopover && !pollDraftOpen) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (attachMenuOpen) {
          setAttachMenuOpen(false);
        } else if (optionsOpen) {
          setOptionsOpen(false);
        } else if (reactionPopover) {
          setReactionPopover(null);
          setEditingQuickSlot(null);
        } else if (emojiOpen) {
          setEmojiOpen(false);
        } else if (pollDraftOpen) {
          setPollDraftOpen(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [attachMenuOpen, optionsOpen, emojiOpen, reactionPopover, pollDraftOpen]);

  useEffect(() => {
    if (!reactionPopover) return;
    const onResize = () => {
      setReactionPopover(null);
      setEditingQuickSlot(null);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [reactionPopover]);

  const activeTypingNames = useMemo(() => {
    const now = Date.now();
    return Object.entries(typingPeers)
      .filter(([, exp]) => exp > now)
      .map(([name]) => name);
  }, [typingPeers]);
  const typingPresence = usePresencePayload(
    activeTypingNames.length > 0 ? activeTypingNames : null,
    170,
  );
  const jumpLatestPresence = usePresencePayload(
    unseenBelow > 0 && !atBottom ? unseenBelow : null,
    170,
  );

  useEffect(() => {
    if (Object.keys(typingPeers).length === 0) return;
    const timer = window.setInterval(() => {
      pruneExpiredTyping();
    }, 800);
    return () => window.clearInterval(timer);
  }, [typingPeers, pruneExpiredTyping]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      textareaRef.current?.focus({ preventScroll: true });
    }, 75);
    return () => {
      window.clearTimeout(id);
      notifyPartyChatTyping(false);
      resetTypingThrottle();
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    setAtBottom(true);
    setUnseenBelow(0);
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  useLayoutEffect(() => {
    const pending = pendingPrependScrollRef.current;
    if (!pending) return;
    pendingPrependScrollRef.current = null;
    const el = scrollRef.current;
    if (!el) return;
    const delta = el.scrollHeight - pending.scrollHeight;
    if (delta > 0) {
      el.scrollTop = pending.scrollTop + delta;
    }
  }, [messages]);

  useEffect(() => {
    const prev = prevMsgCountRef.current;
    const prevLastId = lastLatestMsgIdRef.current;
    const prevIds = prevMsgIdsRef.current;
    const latest = messages[messages.length - 1] ?? null;

    prevMsgCountRef.current = messages.length;
    lastLatestMsgIdRef.current = latest?.id ?? null;
    prevMsgIdsRef.current = new Set(messages.map((m) => m.id));

    if (!latest || latest.id === prevLastId) {
      return;
    }

    if (prev === 0 && prevLastId === null) {
      requestAnimationFrame(() => scrollToBottom("auto"));
      return;
    }

    let addedCount = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (prevIds.has(messages[i].id)) break;
      addedCount += 1;
    }
    if (addedCount <= 0) {
      return;
    }

    if (latest.isSelf || atBottomRef.current) {
      requestAnimationFrame(() => scrollToBottom("smooth"));
    } else {
      setUnseenBelow((c) => c + addedCount);
    }
  }, [messages, scrollToBottom]);

  const handleLoadEarlierHistory = useCallback(async () => {
    if (!historyRoomId || loadingHistory || !hasMoreHistory) return;
    const oldest = messages.find((m) => m.kind === "message");
    if (!oldest) return;
    const el = scrollRef.current;
    setLoadingHistory(true);
    try {
      const page = await loadChatHistoryPage(historyRoomId, oldest.timestampMs, 80);
      if (el) {
        pendingPrependScrollRef.current = {
          scrollHeight: el.scrollHeight,
          scrollTop: el.scrollTop,
        };
      }
      prependOlderHistory(historyRoomId, page.messages, page.hasMore);
    } catch {
      setLoadingHistory(false);
    }
  }, [
    historyRoomId,
    loadingHistory,
    hasMoreHistory,
    messages,
    setLoadingHistory,
    prependOlderHistory,
  ]);

  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    const nextHeight = Math.min(112, Math.max(24, ta.scrollHeight));
    ta.style.height = `${nextHeight}px`;
    setComposerExpanded(nextHeight > 28 || draft.includes("\n"));
  }, [draft]);

  useEffect(() => {
    return () => {
      if (sendRecoilTimerRef.current !== null) {
        window.clearTimeout(sendRecoilTimerRef.current);
      }
    };
  }, []);

  const mentionQuery = useMemo(() => {
    const m = /(?:^|\s)@([A-Za-z0-9_.-]{0,20})$/.exec(draft);
    return m ? m[1] : null;
  }, [draft]);

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null || hideParticipants) return [];
    const q = mentionQuery.toLowerCase();
    return participants
      .filter((p) => p.username.trim().toLowerCase() !== effectiveUsername.trim().toLowerCase())
      .map((p) => p.username)
      .filter((name) => name.toLowerCase().includes(q))
      .slice(0, 5);
  }, [mentionQuery, participants, effectiveUsername, hideParticipants]);

  useEffect(() => {
    setMentionIdx(0);
  }, [mentionQuery]);

  const applyMention = useCallback(
    (name: string) => {
      const next = draft.replace(/(?:^|\s)@[A-Za-z0-9_.-]{0,20}$/, (full) => {
        const leading = full.startsWith(" ") ? " " : "";
        return `${leading}@${name} `;
      });
      setDraft(next);
      requestAnimationFrame(() => {
        textareaRef.current?.focus({ preventScroll: true });
      });
    },
    [draft],
  );

  const handleScroll = () => {
    setReactionPopover(null);
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance <= 32;
    setAtBottom(nearBottom);
    if (nearBottom) {
      setUnseenBelow(0);
    }
  };

  const clearPendingImage = useCallback((revoke = true) => {
    setPendingImage((prev) => {
      if (prev && revoke) {
        const urlToRevoke = prev.objectUrl;
        window.setTimeout(() => {
          try {
            URL.revokeObjectURL(urlToRevoke);
          } catch {
            // Ignore revoke errors
          }
        }, 220);
      }
      return null;
    });
    setImageError(null);
  }, []);

  useEffect(() => {
    if (!lightboxImage) return;
    const stillValid = messages.some(
      (m) =>
        m.id === lightboxImage.msgId &&
        m.image?.status === "ready" &&
        m.image.objectUrl === lightboxImage.objectUrl,
    );
    if (!stillValid) {
      setLightboxImage(null);
    }
  }, [lightboxImage, messages]);

  useEffect(() => {
    if (!lightboxImage) return;
    if (mediaLoaded) {
      safeMpvCall(mpvSetVisible(false), "chatLightbox:hideMpv");
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setLightboxImage(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (
        mediaLoaded &&
        !useAppStore.getState().settingsOpen &&
        !useAppStore.getState().shortcutsOpen
      ) {
        safeMpvCall(mpvSetVisible(true), "chatLightbox:showMpv");
      }
    };
  }, [lightboxImage, mediaLoaded]);

  useEffect(() => {
    return () => {
      clearPendingImage(true);
    };
  }, [clearPendingImage]);

  const stageImageSource = useCallback(
    async (source: Blob | string) => {
      if (imageBusy) return;
      setImageBusy(true);
      setImageError(null);
      try {
        const compressed = await compressImageToWebP(source);
        setPendingImage((prev) => {
          if (prev) {
            try {
              URL.revokeObjectURL(prev.objectUrl);
            } catch {
              // Ignore
            }
          }
          return { ...compressed, spoiler: false };
        });
      } catch (err) {
        setImageError(
          err instanceof Error
            ? err.message
            : isAr
              ? "تعذّرت معالجة الصورة."
              : "Could not process image.",
        );
      } finally {
        setImageBusy(false);
      }
    },
    [imageBusy, isAr],
  );

  const handleSnapVideoFrame = useCallback(async () => {
    if (!mediaLoaded || imageBusy) return;
    setImageBusy(true);
    setImageError(null);
    try {
      const dataUrl = await captureCleanFrozenFrame();
      if (!dataUrl) {
        setImageError(isAr ? "تعذّر التقاط إطار الفيديو الحالي." : "Could not capture current video frame.");
        return;
      }
      const compressed = await compressImageToWebP(dataUrl);
      setPendingImage((prev) => {
        if (prev) {
          try {
            URL.revokeObjectURL(prev.objectUrl);
          } catch {
            // Ignore
          }
        }
        return { ...compressed, spoiler: false };
      });
    } catch (err) {
      setImageError(
        err instanceof Error
          ? err.message
          : isAr
            ? "تعذّر التقاط الإطار."
            : "Could not capture frame.",
      );
    } finally {
      setImageBusy(false);
    }
  }, [imageBusy, isAr, mediaLoaded]);

  const handleComposerPaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void stageImageSource(file);
            return;
          }
        }
      }
    },
    [stageImageSource],
  );

  const handleAsideDragOver = useCallback((e: DragEvent<HTMLElement>) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      setDragOverImage(true);
    }
  }, []);

  const handleAsideDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      setDragOverImage(false);
      const file = e.dataTransfer?.files?.[0];
      if (file && file.type.startsWith("image/")) {
        e.preventDefault();
        e.stopPropagation();
        void stageImageSource(file);
      }
    },
    [stageImageSource],
  );

  useEffect(() => {
    if (!chatOpen || showingFriends || !atBottom || messages.length === 0) return;
    const sendSeenIfVisible = () => {
      if (
        typeof document !== "undefined" &&
        (document.visibilityState !== "visible" || !document.hasFocus())
      ) {
        return;
      }
      const latestFromPeer = [...messages]
        .reverse()
        .find((m) => m.kind === "message" && !m.isSelf);
      if (latestFromPeer) {
        notifyPartyChatSeen(latestFromPeer.id);
      }
    };
    sendSeenIfVisible();
    if (typeof document === "undefined") return;
    document.addEventListener("visibilitychange", sendSeenIfVisible);
    window.addEventListener("focus", sendSeenIfVisible);
    return () => {
      document.removeEventListener("visibilitychange", sendSeenIfVisible);
      window.removeEventListener("focus", sendSeenIfVisible);
    };
  }, [atBottom, chatOpen, messages, showingFriends]);

  const latestSelfMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.kind === "message" && m.isSelf) return m.id;
    }
    return null;
  }, [messages]);

  const seenPeersByMsgId = useMemo(() => {
    const map: Record<string, string[]> = {};
    const myLower = effectiveUsername.trim().toLowerCase();
    const senderById = new Map<string, string>();
    for (const m of messages) {
      if (m.kind === "message") {
        senderById.set(m.id, m.sender.trim().toLowerCase());
      }
    }
    for (const entry of Object.values(seenByPeer)) {
      if (!entry || typeof entry.username !== "string" || !entry.lastMsgId) continue;
      const peerLower = entry.username.trim().toLowerCase();
      if (!peerLower || peerLower === myLower) continue;
      if (senderById.get(entry.lastMsgId) === peerLower) continue;
      if (!map[entry.lastMsgId]) map[entry.lastMsgId] = [];
      map[entry.lastMsgId].push(entry.username);
    }
    return map;
  }, [effectiveUsername, messages, seenByPeer]);

  const handleSend = useCallback(
    (overrideText?: string) => {
      if (editingMsgId && overrideText === undefined) {
        const saved = sendPartyChatEdit(editingMsgId, draft);
        if (!saved) return;
        setDraft("");
        setEmojiOpen(false);
        notifyPartyChatTyping(false);
        requestAnimationFrame(() => {
          textareaRef.current?.focus({ preventScroll: true });
        });
        return;
      }

      if (pendingImage && overrideText === undefined) {
        const staged = pendingImage;
        clearPendingImage(false);
        setDraft("");
        setEmojiOpen(false);
        void sendPartyChatImage({
          caption: draft,
          spoiler: staged.spoiler,
          width: staged.width,
          height: staged.height,
          byteLen: staged.byteLen,
          dataB64: staged.dataB64,
          objectUrl: staged.objectUrl,
          replyToId,
        }).catch((err) => {
          setImageError(
            err instanceof Error
              ? err.message
              : isAr
                ? "تعذّر إرسال الصورة."
                : "Could not send photo.",
          );
        });
        setSendRecoil(true);
        if (sendRecoilTimerRef.current !== null) {
          window.clearTimeout(sendRecoilTimerRef.current);
        }
        sendRecoilTimerRef.current = window.setTimeout(() => {
          sendRecoilTimerRef.current = null;
          setSendRecoil(false);
        }, 240);
        requestAnimationFrame(() => {
          textareaRef.current?.focus({ preventScroll: true });
        });
        return;
      }

      const textToSend = overrideText ?? draft;
      const sent = sendPartyChatMessage(textToSend, replyToId);
      if (!sent) return;
      if (overrideText === undefined) {
        setDraft("");
      }
      setSendRecoil(true);
      if (sendRecoilTimerRef.current !== null) {
        window.clearTimeout(sendRecoilTimerRef.current);
      }
      sendRecoilTimerRef.current = window.setTimeout(() => {
        sendRecoilTimerRef.current = null;
        setSendRecoil(false);
      }, 240);
      setEmojiOpen(false);
      notifyPartyChatTyping(false);
      requestAnimationFrame(() => {
        textareaRef.current?.focus({ preventScroll: true });
      });
    },
    [clearPendingImage, draft, editingMsgId, isAr, pendingImage, replyToId],
  );

  const insertAtCursor = useCallback(
    (snippet: string, wrapWith?: [string, string]) => {
      const ta = textareaRef.current;
      if (!ta) {
        const next = wrapWith ? `${draft}${wrapWith[0]}${wrapWith[1]}` : `${draft}${snippet}`;
        setDraft(next);
        return;
      }
      const start = ta.selectionStart ?? draft.length;
      const end = ta.selectionEnd ?? draft.length;
      const spoilerWord = isAr ? "حرق" : "spoiler";
      let next: string;
      let nextCaret: number;
      if (wrapWith) {
        const selected = draft.slice(start, end) || spoilerWord;
        const inserted = `${wrapWith[0]}${selected}${wrapWith[1]}`;
        next = `${draft.slice(0, start)}${inserted}${draft.slice(end)}`;
        nextCaret =
          draft.slice(start, end).length > 0
            ? start + inserted.length
            : start + wrapWith[0].length;
      } else {
        next = `${draft.slice(0, start)}${snippet}${draft.slice(end)}`;
        nextCaret = start + snippet.length;
      }
      setDraft(next);
      notifyPartyChatTyping(next.trim().length > 0);
      requestAnimationFrame(() => {
        ta.focus({ preventScroll: true });
        if (wrapWith && draft.slice(start, end).length === 0) {
          ta.setSelectionRange(nextCaret, nextCaret + spoilerWord.length);
        } else {
          ta.setSelectionRange(nextCaret, nextCaret);
        }
      });
    },
    [draft, isAr],
  );

  const handleInsertEmoji = useCallback(
    (emoji: string) => {
      pushRecentEmoji(emoji);
      insertAtCursor(emoji);
    },
    [insertAtCursor, pushRecentEmoji],
  );

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (mentionCandidates.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionCandidates.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIdx((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        applyMention(mentionCandidates[mentionIdx] ?? mentionCandidates[0]);
        return;
      }
    }

    if (e.key === "ArrowUp" && !draft.trim() && !editingMsgId) {
      const lastSelf = [...messages].reverse().find((m) => canEditChatMessage(m));
      if (lastSelf) {
        e.preventDefault();
        setEditingMsgId(lastSelf.id);
        return;
      }
    }

    if (e.key === "Escape") {
      if (attachMenuOpen) {
        e.preventDefault();
        e.stopPropagation();
        setAttachMenuOpen(false);
        return;
      }
      if (optionsOpen) {
        e.preventDefault();
        e.stopPropagation();
        setOptionsOpen(false);
        return;
      }
      if (emojiOpen) {
        e.preventDefault();
        e.stopPropagation();
        setEmojiOpen(false);
        return;
      }
      if (editingMsgId) {
        e.preventDefault();
        e.stopPropagation();
        setEditingMsgId(null);
        setDraft("");
        return;
      }
      if (replyToId) {
        e.preventDefault();
        e.stopPropagation();
        setReplyToId(null);
        return;
      }
      return;
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const jumpToMessage = (targetId: string) => {
    const el = msgRefs.current[targetId];
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setPulsingMsgId(targetId);
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    pulseTimerRef.current = window.setTimeout(() => {
      setPulsingMsgId((cur) => (cur === targetId ? null : cur));
    }, 950);
  };

  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      if (roomCopyTimerRef.current !== null) {
        window.clearTimeout(roomCopyTimerRef.current);
      }
      if (roomLinkCopyTimerRef.current !== null) {
        window.clearTimeout(roomLinkCopyTimerRef.current);
      }
      if (hoverCloseTimerRef.current !== null) {
        window.clearTimeout(hoverCloseTimerRef.current);
      }
    };
  }, []);

  const handleCopyRoomCode = async () => {
    if (!roomCode) return;
    try {
      const text = formatRoomCodeClipboardText(roomCode, literalRoom);
      await navigator.clipboard.writeText(text);
      setRoomCodeCopied(true);
      const p = usePlayerStore.getState();
      playSoundCue("codeCopied", { moviePlaying: p.loaded && !p.paused });
      if (roomCopyTimerRef.current !== null) window.clearTimeout(roomCopyTimerRef.current);
      roomCopyTimerRef.current = window.setTimeout(() => {
        roomCopyTimerRef.current = null;
        setRoomCodeCopied(false);
      }, 1600);
    } catch {
      // Clipboard restricted
    }
  };

  const handleCopyRoomLink = async () => {
    if (!roomCode) return;
    try {
      const link = formatInviteLink(roomCode, literalRoom, serverEndpoint);
      if (!link) return;
      await navigator.clipboard.writeText(link);
      setRoomLinkCopied(true);
      const p = usePlayerStore.getState();
      playSoundCue("codeCopied", { moviePlaying: p.loaded && !p.paused });
      if (roomLinkCopyTimerRef.current !== null) window.clearTimeout(roomLinkCopyTimerRef.current);
      roomLinkCopyTimerRef.current = window.setTimeout(() => {
        roomLinkCopyTimerRef.current = null;
        setRoomLinkCopied(false);
      }, 1600);
    } catch {
      // Clipboard restricted
    }
  };

  const handleResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    resizeCleanupRef.current?.();
    const startX = e.clientX;
    const startW = sidebarWidth;
    setResizing(true);
    onResizingChange?.(true);

    const onMove = (ev: PointerEvent) => {
      const delta = startX - ev.clientX;
      setSidebarWidth(
        Math.max(MIN_CHAT_SIDEBAR_WIDTH, Math.min(MAX_CHAT_SIDEBAR_WIDTH, startW + delta)),
      );
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (resizeCleanupRef.current === cleanup) {
        resizeCleanupRef.current = null;
      }
    };
    const onUp = () => {
      setResizing(false);
      onResizingChange?.(false);
      cleanup();
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const trimmedDraftLen = Array.from(draft).length;
  const canSend =
    (draft.trim().length > 0 || Boolean(pendingImage)) &&
    syncStatus.state === "connected";

  const localSprite = useMemo(
    () =>
      seekbarThumbnails && selectedFilePath
        ? getCachedSeekbarThumbnails(selectedFilePath, durationSecs)
        : null,
    [durationSecs, seekbarThumbnails, selectedFilePath],
  );

  const renderMessageContent = (
    msg: ChatMessage,
    tokens: ReturnType<typeof parseChatTokens> = parseChatTokens(msg.text),
  ) => {
    return tokens.map((tok, i) => {
      switch (tok.type) {
        case "timestamp":
          return (
            <button
              key={i}
              type="button"
              onClick={() => onSeekToTimestamp(tok.secs)}
              title={isAr ? `الانتقال إلى ${tok.label}` : `Jump to ${tok.label}`}
              className="inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded-md bg-white/[0.14] hover:bg-white/[0.22] text-[12px] font-medium text-white num align-baseline cursor-pointer"
            >
              {tok.label}
            </button>
          );
        case "mention": {
          const isMe = tok.username.toLowerCase() === effectiveUsername.trim().toLowerCase();
          return (
            <span
              key={i}
              className={`font-medium ${
                isMe
                  ? "text-white bg-accent/40 px-1 rounded"
                  : "text-accent-soft"
              }`}
            >
              @{tok.username}
            </span>
          );
        }
        case "spoiler": {
          const sKey = `${msg.id}:${i}`;
          const revealed = Boolean(revealedSpoilers[sKey]);
          return (
            <button
              key={i}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setRevealedSpoilers((prev) => ({ ...prev, [sKey]: !prev[sKey] }));
              }}
              title={revealed ? t("chat.hideSpoiler") : t("chat.revealSpoiler")}
              className={`inline rounded px-1 py-0.5 mx-0.5 align-baseline cursor-pointer transition-[filter,background-color] duration-150 ${
                revealed
                  ? "bg-white/[0.10] text-inherit"
                  : "bg-white/[0.16] text-transparent blur-[4px] select-none hover:bg-white/[0.22]"
              }`}
            >
              {tok.value}
            </button>
          );
        }
        case "url": {
          return (
            <button
              key={i}
              type="button"
              title={isAr ? "اضغط لنسخ الرابط" : "Click to copy link"}
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(tok.href)
                  .then(() => {
                    usePlayerStore.getState().flashFeedback(isAr ? "تم نسخ الرابط" : "Link copied");
                  })
                  .catch(() => undefined);
              }}
              className="underline decoration-white/40 hover:decoration-white text-accent-soft hover:text-white break-all cursor-pointer text-start"
            >
              {tok.label}
            </button>
          );
        }
        case "text":
        default:
          return <span key={i}>{tok.value}</span>;
      }
    });
  };

  const asideEl = (
    <aside
      aria-label={isAr ? "قاعة الغرفة" : "Party Lounge"}
      data-docked-sidebar={docked ? "true" : undefined}
      dir={dir}
      data-sidebar-surface="true"
      onContextMenu={(e) => {
        if (isTextEntryElement(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        setMsgContextMenu(null);
      }}
      onDragOver={handleAsideDragOver}
      onDragLeave={() => setDragOverImage(false)}
      onDrop={handleAsideDrop}
      style={{ width: `${resolvedSidebarWidth}px` }}
      className={`ep-chat-sidebar relative h-full flex flex-col shrink-0 select-none ${
        dragOverImage ? "ring-2 ring-inset ring-accent-soft/60" : ""
      } ${
        docked
          ? `ep-chat-dock-panel ${exiting ? "pointer-events-none" : ""}`
          : `fixed top-0 right-0 bottom-0 z-[42] ${
              exiting ? "ep-chat-sidebar-out pointer-events-none" : "ep-chat-sidebar-in"
            }`
      }`}
    >
      {/* Left drag-to-resize grip */}
      <div
        role="separator"
        aria-orientation="vertical"
        dir="ltr"
        aria-label={isAr ? "تغيير حجم لوحة الدردشة" : "Resize chat panel"}
        onPointerDown={handleResizePointerDown}
        className="absolute top-0 bottom-0 left-0 w-2.5 -translate-x-1/2 z-20 cursor-col-resize group flex justify-center"
      >
        <span
          className={`w-[2px] h-full transition-opacity ${
            resizing
              ? "bg-accent-soft/80 opacity-100"
              : "bg-accent-soft/50 opacity-0 group-hover:opacity-100"
          }`}
        />
      </div>

      {/* Minimal, Clean Header (zero tech jargon, zero separating strokes) */}
      <div
        className={`ep-chat-header-zone relative z-[35] px-4 pb-2 flex flex-col gap-2 shrink-0 transition-[padding-top] duration-200 ease-out ${
          topChromeOffset ? "pt-[48px]" : "pt-3.5"
        }`}
      >
        <div className={`flex justify-between gap-2 ${roomNickname && !soloFriendsOnly ? "items-start" : "items-center"}`}>
        <div className="flex-1 min-w-0 flex flex-col">
          {soloFriendsOnly ? (
            <div className="inline-flex items-center gap-1.5 min-w-0 h-7">
              <AppFriendsHubIcon size={15} className="text-accent-bright shrink-0" />
              <h2 className="text-[14px] font-semibold tracking-tight text-white leading-none whitespace-nowrap">
                {isAr ? "الأصدقاء" : "Friends"}
              </h2>
            </div>
          ) : (
            <div className={`flex min-w-0 gap-2 ${editingRoomName || roomNickname ? "items-start flex-1" : "items-center"}`}>
              <span
                className="w-[18px] h-8 shrink-0 flex items-center justify-center"
              >
                {!editingRoomName && hasRoomNameEmoji(roomNickname) ? (
                  <span
                    key="room-custom-emoji"
                    className="anim-inline-label-in inline-flex items-center justify-center"
                    style={{ transformOrigin: "center center" }}
                  >
                    <RoomNameEmoji name={roomNickname} size={18} />
                  </span>
                ) : (
                  <span
                    key="room-default-icon"
                    className="anim-inline-label-in inline-flex items-center justify-center"
                    style={{ transformOrigin: "center center" }}
                  >
                    <WatchPartyIcon bare size={15} />
                  </span>
                )}
              </span>
              <div className="flex-1 min-w-0 flex flex-col gap-0">
                {editingRoomName ? (
                  <div className="ep-room-name-editor anim-inline-edit-in w-full min-w-0 h-8 ps-2.5 pe-1 rounded-lg flex items-center gap-1">
                    <input
                      ref={roomNameInputRef}
                      type="text"
                      dir="auto"
                      value={roomNameDraft}
                      maxLength={40}
                      placeholder={isAr ? "سمّ الغرفة…" : "Name this room…"}
                      aria-label={isAr ? "اسم الغرفة" : "Room name"}
                      onChange={(e) => setRoomNameDraft(e.target.value)}
                      onBlur={commitRoomName}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitRoomName();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          cancelEditingRoomName();
                        }
                      }}
                      className="flex-1 min-w-0 bg-transparent text-[13.5px] font-medium text-white placeholder:text-white/35 focus:outline-none leading-none"
                    />
                    <button
                      type="button"
                      aria-label={isAr ? "إلغاء تغيير الاسم" : "Cancel rename"}
                      title={isAr ? "إلغاء (Esc)" : "Cancel (Esc)"}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={cancelEditingRoomName}
                      className="h-6 w-6 rounded-md inline-flex items-center justify-center text-white/50 hover:text-white hover:bg-white/[0.08] transition-colors duration-150 cursor-pointer shrink-0"
                    >
                      <AppCloseIcon size={11} />
                    </button>
                    <button
                      type="button"
                      aria-label={isAr ? "حفظ اسم الغرفة" : "Save room name"}
                      title={isAr ? "حفظ (Enter)" : "Save (Enter)"}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={commitRoomName}
                      className="h-6 w-6 rounded-md inline-flex items-center justify-center bg-accent/20 text-accent-soft hover:bg-accent/35 hover:text-white transition-colors duration-150 cursor-pointer shrink-0"
                    >
                      <AppCheckIcon size={12} />
                    </button>
                  </div>
                ) : (
                  <div className={`flex min-w-0 ${roomNickname ? "items-center h-8" : "flex-wrap items-center gap-x-2 gap-y-1 min-h-[32px]"}`}>
                    {roomCode ? (
                      <button
                        key={roomNickname || "party"}
                        type="button"
                        onClick={startEditingRoomName}
                        title={isAr ? "اضغط لتغيير اسم الغرفة" : "Click to rename room"}
                        aria-label={isAr ? "تغيير اسم الغرفة" : "Rename room"}
                        className={`group/rname anim-inline-label-in -ms-1.5 px-1.5 h-6 rounded-lg hover:bg-white/[0.07] transition-colors duration-150 inline-flex items-center gap-1 cursor-pointer text-start ${
                          roomNickname ? "min-w-0 max-w-full" : "shrink-0"
                        }`}
                      >
                        <h2
                          dir="auto"
                          className={`text-[14px] font-semibold tracking-tight text-white leading-none ${
                            roomNickname ? "truncate" : "whitespace-nowrap"
                          }`}
                        >
                          {roomNickname || (isAr ? "الغرفة" : "Party")}
                        </h2>
                        <PlayerEditIcon
                          size={11}
                          className="hidden group-hover/rname:inline-flex text-muted shrink-0"
                        />
                      </button>
                    ) : (
                      <h2 className="text-[14px] font-semibold tracking-tight text-white leading-none whitespace-nowrap">
                        {isAr ? "الغرفة" : "Party"}
                      </h2>
                    )}
                    {roomCode && !roomNickname && (
                      <div className="flex min-w-0 max-w-full">
                        <GlassHoverTip
                          placement="top"
                          allowFlip={false}
                          label={
                            roomCodeCopied
                              ? isAr
                                ? "تم نسخ رمز الغرفة!"
                                : "Room code copied!"
                              : roomLinkCopied
                                ? isAr
                                  ? "تم نسخ رابط الدعوة!"
                                  : "Invite link copied!"
                                : isAr
                                  ? "نسخ رمز الغرفة"
                                  : "Copy room code"
                          }
                          detail={
                            roomCodeCopied || roomLinkCopied
                              ? undefined
                              : isAr
                                ? "نقر يمين: رابط الدعوة"
                                : "Right-click: invite link"
                          }
                          accent={roomCodeCopied || roomLinkCopied ? "ok" : undefined}
                        >
                          <button
                            type="button"
                            dir="ltr"
                            data-copied={roomCodeCopied || roomLinkCopied ? "true" : "false"}
                            onClick={() => void handleCopyRoomCode()}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              void handleCopyRoomLink();
                            }}
                            aria-label={isAr ? "نسخ رمز الغرفة" : "Copy room code"}
                            className={`group ep-bar-pill ep-room-code-pill ep-press rounded-full inline-flex items-center gap-1.5 font-medium leading-none tracking-[0.07em] num cursor-pointer h-6 px-2 text-[11.5px] shrink-0 ${
                              roomCodeCopied || roomLinkCopied
                                ? "text-ok"
                                : "text-secondary hover:text-white"
                            }`}
                          >
                            <span className={literalRoom ? "leading-none truncate max-w-[180px]" : "leading-none whitespace-nowrap"}>
                              {literalRoom ? roomCode : formatRoomCodeDisplay(roomCode)}
                            </span>
                            <PartyCopyIcon
                              copied={roomCodeCopied || roomLinkCopied}
                              size={11}
                              className={
                                roomCodeCopied || roomLinkCopied
                                  ? "opacity-100 shrink-0"
                                  : "opacity-75 group-hover:opacity-100 transition-opacity shrink-0"
                              }
                            />
                          </button>
                        </GlassHoverTip>
                      </div>
                    )}
                  </div>
                )}
                {roomCode && Boolean(roomNickname) && (
                  <div className="flex items-center -ms-2.5 -mt-1 min-w-0">
                    <GlassHoverTip
                      placement="top"
                      allowFlip={false}
                      label={
                        roomCodeCopied
                          ? isAr
                            ? "تم نسخ رمز الغرفة!"
                            : "Room code copied!"
                          : roomLinkCopied
                            ? isAr
                              ? "تم نسخ رابط الدعوة!"
                              : "Invite link copied!"
                            : isAr
                              ? "نسخ رمز الغرفة"
                              : "Copy room code"
                      }
                      detail={
                        roomCodeCopied || roomLinkCopied
                          ? undefined
                          : isAr
                            ? "نقر يمين: رابط الدعوة"
                            : "Right-click: invite link"
                      }
                      accent={roomCodeCopied || roomLinkCopied ? "ok" : undefined}
                    >
                      <button
                        type="button"
                        dir="ltr"
                        data-copied={roomCodeCopied || roomLinkCopied ? "true" : "false"}
                        onClick={() => void handleCopyRoomCode()}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleCopyRoomLink();
                        }}
                        aria-label={isAr ? "نسخ رمز الغرفة" : "Copy room code"}
                        className={`group ep-bar-pill ep-room-code-pill ep-press rounded-full inline-flex items-center gap-1.5 font-medium leading-none tracking-[0.08em] num cursor-pointer h-5 px-2.5 text-[11px] shrink-0 ${
                          roomCodeCopied || roomLinkCopied
                            ? "text-ok"
                            : "text-secondary hover:text-white"
                        }`}
                      >
                        <span className={literalRoom ? "leading-none truncate max-w-[180px]" : "leading-none whitespace-nowrap"}>
                          {literalRoom ? roomCode : formatRoomCodeDisplay(roomCode)}
                        </span>
                        <PartyCopyIcon
                          copied={roomCodeCopied || roomLinkCopied}
                          size={11}
                          className={
                            roomCodeCopied || roomLinkCopied
                              ? "opacity-100 shrink-0"
                              : "opacity-75 group-hover:opacity-100 transition-opacity shrink-0"
                          }
                        />
                      </button>
                    </GlassHoverTip>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {!editingRoomName && (
        <div ref={optionsMenuRef} className="relative flex items-center gap-1.5 shrink-0 min-h-[32px]">
          {(syncStatus.state !== "connected" ? (
            <GlassHoverTip
              label={
                syncStatus.state === "error"
                  ? isAr
                    ? "إعادة الاتصال"
                    : "Retry connection"
                  : isAr
                    ? "جارٍ الاتصال…"
                    : "Connecting…"
              }
              accent={syncStatus.state === "error" ? "bad" : "warn"}
            >
              <button
                type="button"
                onClick={() => {
                  if (syncStatus.state === "error") {
                    void triggerActiveRoomRetry(roomCode).catch(() => undefined);
                  }
                }}
                aria-label={
                  syncStatus.state === "error"
                    ? isAr
                      ? "اضغط لإعادة الاتصال"
                      : "Click to retry connection"
                    : isAr
                      ? "جارٍ الاتصال…"
                      : "Connecting…"
                }
                className={`transition-opacity duration-150 inline-flex items-center gap-1.5 h-6 px-2 rounded-full bg-white/[0.04] text-[10.5px] font-medium ${
                  syncStatus.state === "error"
                    ? "text-bad hover:bg-white/[0.08] cursor-pointer"
                    : "text-warn cursor-default"
                }`}
              >
                {syncStatus.state === "error" ? (
                  <PlayerResyncIcon tone="warn" size={11} />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-warn shrink-0" />
                )}
                <span>
                  {syncStatus.state === "error"
                    ? (isAr ? "إعادة المحاولة" : "Retry")
                    : (isAr ? "مزامنة…" : "Sync…")}
                </span>
              </button>
            </GlassHoverTip>
          ) : voiceEnabled && voiceJoined && voiceExpanded ? (
            <GlassHoverTip label={isAr ? "طي الصوت" : "Collapse Voice Lounge"}>
              <button
                type="button"
                onClick={() => handleVoiceExpandedChange(false)}
                aria-label={isAr ? "طي الصوت" : "Collapse Voice Lounge"}
                className="ep-press h-6 px-2 rounded-full bg-white/[0.055] hover:bg-white/[0.10] inline-flex items-center gap-1 text-[11px] font-medium text-white/90 cursor-pointer shrink-0"
              >
                <AppVoiceIcon active size={12} className="text-ok shrink-0" />
                <span className="num">
                  {Math.max(
                    1,
                    participants.filter((p) => {
                      const key = p.username.trim().toLowerCase();
                      return (
                        key === effectiveUsername.trim().toLowerCase() ||
                        Boolean(p.inVoice) ||
                        voiceRoster.some(
                          (r) => r.inVoice && r.username.trim().toLowerCase() === key,
                        )
                      );
                    }).length,
                  )}
                </span>
                <AppChevronIcon direction="up" size={10} className="text-muted/80 shrink-0" />
              </button>
            </GlassHoverTip>
          ) : null)}

          {selfPing.isPoor && selfPing.rttMs !== null && (
            <span
              title={
                isAr
                  ? `اتصالك: ${selfPing.label} · ${selfPing.detail}`
                  : `Your connection: ${selfPing.label} · ${selfPing.detail}`
              }
              className="anim-pop-in h-6 px-2 rounded-full bg-bad/15 border border-bad/30 inline-flex items-center gap-1 text-[10.5px] font-medium text-bad num shrink-0"
            >
              <PartySignalIcon tier="poor" size={11} className="shrink-0" />
              <span>{selfPing.rttMs} ms</span>
            </span>
          )}

          {roomCode.trim() && (
          <GlassHoverTip label={isAr ? "دعوة من شاهدت معهم مؤخراً" : "Invite recent watchers"}>
            <button
              ref={inviteBtnRef}
              type="button"
              onClick={() => {
                setLeaveRoomConfirm(false);
                setOptionsOpen(false);
                setInviteOpen((v) => !v);
              }}
              aria-label={isAr ? "دعوة من شاهدت معهم مؤخراً" : "Invite recent watchers"}
              aria-expanded={inviteOpen}
              className={`ep-bar-icon-btn ep-press relative h-7 w-7 rounded-full flex items-center justify-center cursor-pointer ${
                inviteOpen ? "text-white bg-white/[0.12]" : "text-muted hover:text-white"
              }`}
            >
              <AppInviteFriendsIcon size={15} />
              {hasOnlineInviteTarget && (
                <span className="animate-pulse absolute top-1 end-1 h-1.5 w-1.5 rounded-full bg-ok ring-1 ring-[#13111c]" />
              )}
            </button>
          </GlassHoverTip>
          )}

          <GlassHoverTip label={isAr ? "خيارات الغرفة والدردشة" : "Room & chat options"}>
            <button
              type="button"
              onClick={() => {
                setLeaveRoomConfirm(false);
                setInviteOpen(false);
                setOptionsOpen((v) => !v);
              }}
              aria-label={isAr ? "خيارات الغرفة والدردشة" : "Party Lounge options"}
              aria-expanded={optionsOpen}
              className={`ep-bar-icon-btn h-7 w-7 rounded-full flex items-center justify-center cursor-pointer ${
                optionsOpen ? "text-white bg-white/[0.12]" : "text-muted hover:text-white"
              }`}
            >
              <PlayerMoreIcon size={16} />
            </button>
          </GlassHoverTip>

          {!docked && (
            <GlassHoverTip label={isAr ? "إغلاق الدردشة" : "Close chat"} detail="C">
              <button
                type="button"
                onClick={onClose}
                aria-label={isAr ? "إغلاق الدردشة" : "Close Party Chat"}
                className="ep-bar-icon-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer"
              >
                <AppCloseIcon size={13} />
              </button>
            </GlassHoverTip>
          )}

          {roomCode.trim() && (
            <InviteFriendsPopover
              open={inviteOpen}
              anchorRef={inviteBtnRef}
              placement="bottom-end"
              onClose={() => setInviteOpen(false)}
            />
          )}

          {optionsPresence.mounted && (
            <div
              className={`ep-glass-submenu ep-menu-scroll origin-top-right rtl:origin-top-left absolute end-0 top-9 z-30 w-[292px] max-h-[75vh] overflow-y-auto rounded-2xl p-2.5 space-y-2 ${
                optionsPresence.exiting
                  ? "anim-pop-out pointer-events-none"
                  : "anim-pop-in"
              }`}
            >
              {/* Section 1: Room */}
              <div className="space-y-0.5">
                {roomCode && (
                  <div className="px-2 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted/70">
                    {isAr ? "الغرفة" : "Room"}
                  </div>
                )}
                {roomCode && (
                  <button
                    type="button"
                    onClick={() => {
                      setOptionsOpen(false);
                      startEditingRoomName();
                    }}
                    className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-white/90 hover:text-white cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <PlayerEditIcon size={14} className="shrink-0 text-secondary" />
                      <span>
                        {roomNickname
                          ? (isAr ? "تغيير اسم الغرفة" : "Rename room")
                          : (isAr ? "تسمية الغرفة" : "Name this room")}
                      </span>
                    </span>
                  </button>
                )}

                {roomCode && (
                  <button
                    type="button"
                    onClick={handleTogglePinCurrentRoom}
                    className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-white/90 hover:text-white cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <AppPinIcon
                        size={14}
                        pinned={isCurrentRoomPinned}
                        className={isCurrentRoomPinned ? "shrink-0 text-accent-soft" : "shrink-0 text-secondary"}
                      />
                      <span>
                        {isCurrentRoomPinned
                          ? (isAr ? "إلغاء تثبيت الغرفة" : "Unpin room")
                          : (isAr ? "تثبيت الغرفة" : "Pin room")}
                      </span>
                    </span>
                  </button>
                )}

                {roomCode && (
                  <button
                    type="button"
                    onClick={() => void handleCopyRoomLink()}
                    className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-white/90 hover:text-white cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <PartyLinkIcon copied={roomLinkCopied} size={14} className="shrink-0 text-accent-soft" />
                      <span>
                        {roomLinkCopied
                          ? (isAr ? "تم نسخ رابط الدعوة!" : "Invite link copied!")
                          : (isAr ? "نسخ رابط الدعوة" : "Copy invite link")}
                      </span>
                    </span>
                  </button>
                )}

                {roomCode && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={pauseOnPeerDisconnect}
                    onClick={() => setPauseOnPeerDisconnect(!pauseOnPeerDisconnect)}
                    title={
                      isAr
                        ? "إيقاف التشغيل تلقائياً عند انقطاع صديق أو مغادرته"
                        : "Automatically pause playback if a friend disconnects or leaves the party"
                    }
                    className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-white/90 hover:text-white cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <PlayerPauseIcon size={14} className="shrink-0 text-secondary" />
                      <span>{isAr ? "إيقاف عند انقطاع صديق" : "Pause on disconnect"}</span>
                    </span>
                    <GlassSwitchTrack checked={pauseOnPeerDisconnect} size="sm" />
                  </button>
                )}

                {roomCode && syncStatus.state === "connected" && (
                  <button
                    type="button"
                    onClick={() => {
                      setOptionsOpen(false);
                      const cur = useSyncStore.getState().partyBrb;
                      const nextActive = !cur?.active;
                      useSyncStore.getState().setPartyBrb(
                        nextActive
                          ? {
                              active: true,
                              by: resolveEffectiveUsername(useSyncStore.getState().status, useAppStore.getState().username),
                              durationSecs: 300,
                              countdownSecs: 3,
                              endsAtMs: Date.now() + 300_000,
                            }
                          : null,
                      );
                      if (nextActive) {
                        const p = usePlayerStore.getState();
                        if (p.loaded && !p.paused) {
                          p.setPaused(true);
                          safeMpvCall(mpvSetPause(true), "brb:pause");
                          void syncUserPause(p.positionSecs).catch(() => {});
                        }
                      } else {
                        window.dispatchEvent(new CustomEvent("epilod:brb-resume-self"));
                      }
                      void syncSendPartyBrb({
                        active: nextActive,
                        durationSecs: nextActive ? 300 : 0,
                        countdownSecs: 3,
                      }).catch(() => {});
                    }}
                    className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-white/90 hover:text-white cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <PlayerPauseIcon size={14} className="shrink-0 text-secondary" />
                      <span>{isAr ? "استراحة (5 دقائق)" : "Intermission (BRB 5m)"}</span>
                    </span>
                    <GlassSwitchTrack checked={Boolean(partyBrb?.active)} size="sm" />
                  </button>
                )}

                {roomCode && syncStatus.state === "connected" && streamRole === "idle" && (
                  <>
                    {!activeStream && Boolean(selectedFilePath) && (
                      <button
                        type="button"
                        onClick={() => {
                          setOptionsOpen(false);
                          void startOrUpdateHostStream(
                            streamQuality,
                            false,
                            t("stream.subtitlesExtractedToast"),
                          ).catch(() => {
                            useNotificationStore.getState().push("error", t("stream.errorStart"));
                            playSoundCue("errorTone");
                          });
                        }}
                        className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-white/90 hover:text-white cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <AppStreamBroadcastIcon size={14} className="shrink-0 text-emerald-300/90" />
                          <span>{t("stream.start")}</span>
                        </span>
                      </button>
                    )}
                    {!activeStream && !selectedFilePath && peerHasMedia && (
                      <button
                        type="button"
                        disabled={reqState.disabled}
                        onClick={() => {
                          if (reqState.disabled) return;
                          setOptionsOpen(false);
                          void streamRequestFromHost()
                            .then(() => {
                              useStreamStore.getState().markStreamRequestPending();
                              useNotificationStore.getState().push("info", t("stream.requestSent"));
                              playSoundCue("streamRequestNudge");
                            })
                            .catch(() => {
                              useNotificationStore.getState().push("error", t("err.rateLimited"));
                            });
                        }}
                        className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-white/90 hover:text-white cursor-pointer disabled:opacity-55 disabled:cursor-default"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <AppStreamBroadcastIcon size={14} className="shrink-0 text-secondary" />
                          <span>
                            {reqState.requestPending
                              ? isAr
                                ? "بانتظار البث…"
                                : "Waiting for stream…"
                              : reqState.cooldownSecs > 0
                                ? isAr
                                  ? `طلب بث (${reqState.cooldownSecs}ث)`
                                  : `Request (${reqState.cooldownSecs}s)`
                                : t("stream.request")}
                          </span>
                        </span>
                      </button>
                    )}
                    {Boolean(activeStream) && Boolean(selectedFilePath) && Boolean(onWatchStream) && (
                      <button
                        type="button"
                        onClick={() => {
                          setOptionsOpen(false);
                          void Promise.resolve(onWatchStream?.());
                        }}
                        className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-white/90 hover:text-white cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <AppStreamBroadcastIcon size={14} className="shrink-0 text-emerald-300/90" />
                          <span>{isAr ? "مشاهدة البث" : "Watch Stream"}</span>
                        </span>
                      </button>
                    )}
                  </>
                )}

              {syncStatus.state === "connected" && mediaLoaded && participants.length > 1 && (() => {
                const hasTimelineAlignment =
                  !isIdentityTransform({ offsetSecs: timelineOffsetSecs, scale: timelineScale }) ||
                  timelineSegments.length > 1;
                const scaleCalibrated = Math.abs(timelineScale - 1.0) > 0.001;
                const matchedPreset = findMatchingFpsPreset(timelineScale);
                const directP2pPeers =
                  p2pStatus?.peers.filter(
                    (p) => p.transport === "directLan" || p.transport === "directWan",
                  ) ?? [];
                const hasDirectP2p = directP2pPeers.length > 0;
                const probingAudio = p2pStatus?.peers.some((p) => p.autoAlignState === "probing") ?? false;
                const otherPeers = participants.filter(
                  (p) => p.username.trim().toLowerCase() !== effectiveUsername.trim().toLowerCase(),
                );
                const suggestedFpsPeer = otherPeers.find(
                  (p) => p.sourceRelation === "fpsMismatch" && typeof p.suggestedFpsScale === "number",
                );
                const timingSummaryText =
                  timelineSegments.length > 1
                    ? isAr
                      ? `${timelineSegments.length} مقاطع`
                      : `${timelineSegments.length} cuts`
                    : hasTimelineAlignment
                      ? `${formatSignedOffset(timelineOffsetSecs)}${matchedPreset && matchedPreset.id !== "normal" ? ` · ${matchedPreset.label}` : scaleCalibrated ? ` · ${timelineScale.toFixed(3)}×` : ""}`
                      : probingAudio
                        ? isAr
                          ? "جارٍ المطابقة…"
                          : "Matching…"
                        : "0.0s";

                return (
                  <div className="space-y-1.5">
                    <button
                      type="button"
                      aria-expanded={timingMenuOpen || alignMode}
                      onClick={() => setTimingMenuOpen((v) => !v)}
                      className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-start text-[12px] font-medium text-white/90 hover:text-white cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <AppSlidersIcon size={14} className="shrink-0 text-secondary" />
                        <span>{isAr ? "التوقيت والمزامنة" : "Timing & Sync"}</span>
                      </span>
                      <span className="inline-flex items-center gap-1 shrink-0">
                        <span className={`text-[10.5px] num ${hasTimelineAlignment ? "text-ok" : "text-muted"}`}>
                          {timingSummaryText}
                        </span>
                        <AppChevronIcon
                          direction={isAr ? "left" : "right"}
                          size={11}
                          className={`text-muted transition-transform duration-150 ${
                            timingMenuOpen || alignMode ? (isAr ? "-rotate-90" : "rotate-90") : ""
                          }`}
                        />
                      </span>
                    </button>

                    <AnimatedCollapse open={timingMenuOpen || alignMode}>
                      <div className="ep-glass-well rounded-xl p-2 space-y-2">
                        {suggestedFpsPeer && !scaleCalibrated && suggestedFpsPeer.suggestedFpsScale && (
                          <button
                            type="button"
                            onClick={() =>
                              void applyTimelineTransform(
                                { offsetSecs: timelineOffsetSecs, scale: suggestedFpsPeer.suggestedFpsScale! },
                                isAr
                                  ? `تمت مطابقة FPS (${suggestedFpsPeer.suggestedFpsLabel ?? "معاير"})`
                                  : `FPS matched (${suggestedFpsPeer.suggestedFpsLabel ?? "calibrated"})`,
                              )
                            }
                            className="ep-glass-primary-pill ep-press w-full h-7 rounded-lg px-2 flex items-center justify-between gap-2 text-[11px] font-medium text-white cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <PartyFpsMatchIcon size={12} />
                              <span>
                                {isAr
                                  ? `مطابقة ${suggestedFpsPeer.suggestedFpsLabel}`
                                  : `Match ${suggestedFpsPeer.suggestedFpsLabel}`}
                              </span>
                            </span>
                            <span className="text-[10px] text-white/75">
                              {isAr ? "ضبط" : "Fix"}
                            </span>
                          </button>
                        )}

                        {hasDirectP2p && !alignMode && (
                          <button
                            type="button"
                            onClick={() => void runP2pAutoAlign(true)}
                            disabled={probingAudio}
                            className="ep-bar-pill ep-press w-full h-7 rounded-lg px-2 flex items-center justify-center gap-1.5 text-[11px] font-medium text-accent-soft hover:text-white disabled:opacity-50 cursor-pointer"
                          >
                            <PartyAlignSceneIcon size={11} />
                            <span>
                              {probingAudio
                                ? isAr
                                  ? "جارٍ مطابقة الصوت…"
                                  : "Matching audio…"
                                : hasTimelineAlignment
                                  ? isAr
                                    ? "إعادة محاذاة الصوت"
                                    : "Re-align Audio"
                                  : isAr
                                    ? "محاذاة تلقائية للصوت"
                                    : "Auto-Align Audio"}
                            </span>
                          </button>
                        )}

                        {alignMode ? (
                          <RoomAlignReadout timelineScale={timelineScale} />
                        ) : (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setOptionsOpen(false);
                                void setSceneAlignMode(true);
                              }}
                              className="ep-bar-icon-btn ep-press flex-1 h-7 px-2 rounded-lg inline-flex items-center justify-center gap-1.5 text-[11px] font-medium text-primary hover:text-white cursor-pointer"
                            >
                              <PartyAlignSceneIcon size={11} />
                              <span>{isAr ? "مزامنة المشهد…" : "Align Scene…"}</span>
                            </button>
                            {hasTimelineAlignment && (
                              <button
                                type="button"
                                onClick={() => void resetTimelineAlignment()}
                                title={isAr ? "إعادة ضبط الإزاحة والسرعة" : "Reset offset & speed"}
                                className="ep-bar-icon-btn ep-press h-7 px-2 rounded-lg inline-flex items-center gap-1 text-[10.5px] text-muted hover:text-white cursor-pointer"
                              >
                                <AppResetIcon size={11} />
                                <span>{isAr ? "إعادة ضبط" : "Reset"}</span>
                              </button>
                            )}
                          </div>
                        )}

                        {alignAnchor1 && !alignMode && (
                          <SecondAnchorButton anchorRoomSecs={alignAnchor1.roomSecs} />
                        )}

                        <div dir="ltr" className="ep-glass-tray p-0.5 rounded-lg grid grid-cols-6 gap-0.5 text-[10px]">
                          {[-5, -0.5, -0.1, 0.1, 0.5, 5].map((delta) => (
                            <button
                              key={delta}
                              type="button"
                              onClick={() => void nudgeTimelineOffset(delta)}
                              className="ep-press ep-tray-option h-6 rounded-md num text-secondary hover:text-white cursor-pointer"
                            >
                              {delta > 0 ? `+${delta}s` : `${delta}s`}
                            </button>
                          ))}
                        </div>

                        <SegmentedTabs
                          ariaLabel={isAr ? "نسبة معدل الإطارات" : "Framerate ratio"}
                          size="xs"
                          fullWidth
                          value={
                            FPS_PRESETS.find((p) => Math.abs(timelineScale - p.scale) <= 0.0002)?.id ??
                            null
                          }
                          items={FPS_PRESETS.map((preset) => ({
                            value: preset.id,
                            label: preset.label,
                            title: preset.shortLabel,
                          }))}
                          onChange={(presetId) => {
                            const preset = FPS_PRESETS.find((p) => p.id === presetId);
                            if (!preset) return;
                            void applyTimelineTransform(
                              { offsetSecs: timelineOffsetSecs, scale: preset.scale },
                              preset.id === "normal"
                                ? isAr
                                  ? "تم ضبط سرعة التشغيل على 1.0×"
                                  : "Playback speed set to 1.0×"
                                : isAr
                                  ? `نسبة FPS: ${preset.shortLabel}`
                                  : `FPS ratio: ${preset.shortLabel}`,
                            );
                          }}
                        />
                      </div>
                    </AnimatedCollapse>
                  </div>
                );
              })()}

              </div>

              <div className="h-px bg-white/[0.06] mx-1" />

              {/* Section 2: Lounge & Chat */}
              <div className="space-y-2.5">
                <div className="px-2 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted/70">
                  {isAr ? "الدردشة" : "Lounge"}
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={chatPeeksEnabled}
                  onClick={() => setChatPeeksEnabled(!chatPeeksEnabled)}
                  className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-white/90 hover:text-white cursor-pointer"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <MenuCornerPeekIcon size={14} className="shrink-0 text-secondary" />
                    <span>{isAr ? "إشعارات الدردشة السريعة" : "Corner peeks"}</span>
                  </span>
                  <GlassSwitchTrack checked={chatPeeksEnabled} size="sm" />
                </button>

                <div className="px-2 space-y-1.5">
                  <div className="flex items-center gap-2 text-[11.5px] font-medium text-white/85 leading-none">
                    <MenuChatTriggerIcon size={13.5} className="shrink-0 text-secondary" />
                    <span>{isAr ? "زر الدردشة" : "Lounge button"}</span>
                  </div>
                  <SegmentedTabs<"playbar" | "edge">
                    ariaLabel={isAr ? "مكان زر الدردشة" : "Lounge button placement"}
                    size="sm"
                    fullWidth
                    value={chatTriggerPlacement}
                    onChange={setChatTriggerPlacement}
                    items={[
                      { value: "playbar", label: isAr ? "شريط التشغيل" : "Play Bar" },
                      { value: "edge", label: isAr ? "الحافة اليمنى" : "Right Edge" },
                    ]}
                  />
                </div>

                <div className="px-2 space-y-1.5">
                  <div className="flex items-center gap-2 text-[11.5px] font-medium text-white/85 leading-none">
                    <MenuChatPhotosIcon size={13.5} className="shrink-0 text-secondary" />
                    <span>{isAr ? "صور الدردشة" : "Chat photos"}</span>
                  </div>
                  <SegmentedTabs<"auto" | "tap" | "off">
                    ariaLabel={isAr ? "وضع صور الدردشة" : "Chat photos mode"}
                    size="sm"
                    fullWidth
                    value={chatImageMode}
                    onChange={setChatImageMode}
                    items={[
                      { value: "auto", label: isAr ? "تلقائي" : "Auto" },
                      { value: "tap", label: isAr ? "بالضغط" : "Tap" },
                      { value: "off", label: isAr ? "إيقاف" : "Off" },
                    ]}
                  />
                </div>

                {chatImageMode !== "off" && (
                  <div className="px-2 space-y-1.5">
                    <div className="flex items-center gap-2 text-[11.5px] font-medium text-white/85 leading-none">
                      <MenuPhotoRetentionIcon size={13.5} className="shrink-0 text-secondary" />
                      <span>{isAr ? "الاحتفاظ بالصور" : "Keep photos"}</span>
                    </div>
                    <SegmentedTabs<"30m" | "session">
                      ariaLabel={isAr ? "مدة الاحتفاظ بصور الدردشة" : "Chat photo retention"}
                      size="sm"
                      fullWidth
                      value={chatImageRetention}
                      onChange={setChatImageRetention}
                      items={[
                        { value: "30m", label: isAr ? "30 د" : "30m" },
                        { value: "session", label: isAr ? "الجلسة" : "Session" },
                      ]}
                    />
                  </div>
                )}
              </div>

              <div className="h-px bg-white/[0.06] mx-1" />

              {/* Section 3: Actions */}
              <div className="space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setOptionsOpen(false);
                    onClose();
                  }}
                  aria-label={isAr ? "إخفاء الدردشة" : "Hide Party Lounge"}
                  className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-white/90 hover:text-white cursor-pointer"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <PlayerCollapseRightIcon size={14} className="shrink-0 text-secondary" />
                    <span>{isAr ? "إخفاء الدردشة" : "Hide lounge"}</span>
                  </span>
                  <span className="px-1.5 py-0.5 rounded-md bg-white/[0.06] text-[10px] font-medium text-secondary/80 leading-none">
                    C
                  </span>
                </button>

                {roomCode && onLeaveRoom && (
                  <div className="space-y-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (voiceJoined) {
                          setLeaveRoomConfirm((prev) => !prev);
                        } else {
                          setOptionsOpen(false);
                          onLeaveRoom();
                        }
                      }}
                      className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[12px] font-medium text-bad/90 hover:text-bad hover:bg-bad/10 cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <PartyLeaveIcon size={14} className="shrink-0" />
                        <span>{isAr ? "مغادرة الغرفة" : "Leave Watch Party"}</span>
                      </span>
                    </button>

                    <AnimatedCollapse open={leaveRoomConfirm && voiceJoined}>
                      <div className="rounded-xl bg-bad/[0.09] px-2.5 py-2 space-y-1.5">
                        <p className="text-[10.5px] text-white/85 leading-snug">
                          {isAr
                            ? "هل تريد مغادرة الغرفة أم قطع الاتصال الصوتي فقط؟"
                            : "Leave the Watch Party room or just disconnect from voice?"}
                        </p>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setLeaveRoomConfirm(false);
                              setOptionsOpen(false);
                              onLeaveRoom();
                            }}
                            className="ep-press h-6 px-2.5 rounded-full bg-bad/20 hover:bg-bad/30 text-[10.5px] font-semibold text-bad cursor-pointer"
                          >
                            {isAr ? "مغادرة الغرفة" : "Leave Room"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setLeaveRoomConfirm(false);
                              setOptionsOpen(false);
                              void toggleVoiceSession({ listenOnly: false });
                            }}
                            className="ep-bar-pill ep-press h-6 px-2.5 rounded-full text-[10.5px] font-medium text-white cursor-pointer"
                          >
                            {isAr ? "الصوت فقط" : "Voice Only"}
                          </button>
                        </div>
                      </div>
                    </AnimatedCollapse>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
        )}
        </div>

        {/* Unified Party ↔ Friends Switcher (in-room only, sliding liquid droplet) */}
        {!soloFriendsOnly && (
          <div className="relative p-0.5 rounded-full bg-white/[0.045] grid grid-cols-2 items-center">
            <span
              aria-hidden="true"
              style={{
                transform:
                  sidebarMode === "friends"
                    ? "translateX(calc(var(--dir-sign, 1) * 100%))"
                    : "translateX(0%)",
                transition: "transform 280ms var(--spring-fluid)",
              }}
              className="pointer-events-none absolute inset-y-0.5 start-0.5 w-[calc(50%-2px)] rounded-full bg-white/[0.11] shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.16),0_2px_8px_rgba(0,0,0,0.35)]"
            />
            <button
              type="button"
              onClick={() => setSidebarMode("party")}
              className={`relative z-10 h-7 rounded-full text-[11.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors duration-200 ${
                sidebarMode === "party" ? "text-white" : "text-secondary hover:text-white"
              }`}
            >
              <WatchPartyIcon bare size={12} />
              <span>{t("chat.party")}</span>
            </button>
            <button
              type="button"
              onClick={() => setSidebarMode("friends")}
              className={`relative z-10 h-7 rounded-full text-[11.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors duration-200 ${
                sidebarMode === "friends" ? "text-white" : "text-secondary hover:text-white"
              }`}
            >
              <AppFriendsHubIcon size={12} active={friendsBadgeCount > 0} />
              <span>{t("chat.friends")}</span>
              {friendsBadgeCount > 0 && sidebarMode !== "friends" && (
                <span className="min-w-[16px] h-4 px-1 rounded-full bg-accent text-[9.5px] font-bold text-white inline-flex items-center justify-center num leading-none">
                  {friendsBadgeCount > 9 ? "9+" : friendsBadgeCount}
                </span>
              )}
            </button>
          </div>
        )}
      </div>

      <div className={showingFriends ? "hidden" : "flex-1 min-h-0 flex flex-col"}>
      {/* Expandable Voice Lounge Strip + Watching-Only Viewers Row below (hidden when Voice Stage is active) */}
      <AnimatedCollapse open={!suppressVoiceLounge} variant="liquid">
        <div>
          <ChatVoiceStrip expanded={voiceExpanded} onExpandedChange={handleVoiceExpandedChange} />
          <ChatStreamStrip
            suppressInvite={suppressStreamInvite}
            onWatchStream={onWatchStream}
          />
          <PartyViewersStrip />
        </div>
      </AnimatedCollapse>

      {/* Messages Feed */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="ep-menu-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 pt-7 pb-4 space-y-1"
        >
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8">
              <div className="h-10 w-10 rounded-full bg-white/[0.05] flex items-center justify-center text-accent-soft mb-3">
                <PlayerChatIcon active size={18} />
              </div>
              <p className="text-[13px] font-medium text-white/90">
                {isAr ? "ابدأ الدردشة مع الغرفة" : "Say hello to the party"}
              </p>
              <p className="text-[11.5px] text-muted mt-1 max-w-[240px] leading-relaxed">
                {isAr ? (
                  <>
                    أرسل رسالة أو اكتب توقيت مشهد مثل{" "}
                    <span dir="ltr" className="text-secondary num [unicode-bidi:isolate]">
                      14:32
                    </span>{" "}
                    لينتقل إليه الجميع.
                  </>
                ) : (
                  <>
                    Drop a message or tag a scene timestamp like{" "}
                    <span className="text-secondary num">14:32</span> for everyone to jump to.
                  </>
                )}
              </p>
              {syncStatus.state === "connected" && (
                <div className="flex flex-wrap items-center justify-center gap-1.5 mt-4">
                  {getQuickChips(isAr).map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => handleSend(chip)}
                      className="ep-press px-3 py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.11] text-[11.5px] text-secondary hover:text-white cursor-pointer"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              {hasMoreHistory && (
                <div className="flex justify-center pb-2">
                  <button
                    type="button"
                    disabled={loadingHistory}
                    onClick={() => void handleLoadEarlierHistory()}
                    className="ep-bar-pill ep-press px-3 py-1 rounded-full text-[11px] font-medium text-secondary hover:text-white cursor-pointer disabled:opacity-50"
                  >
                    {loadingHistory
                      ? isAr
                        ? "جارٍ التحميل…"
                        : "Loading…"
                      : isAr
                        ? "تحميل رسائل أقدم"
                        : "Load earlier messages"}
                  </button>
                </div>
              )}
              {groupMessagesByDay(messages).map((dayGroup) => {
                const hasVisibleMsg = dayGroup.items.some(({ msg }) => msg.kind !== "system");
                return (
                  <div key={dayGroup.dayKey} className="relative space-y-1">
                    {hasVisibleMsg && (
                      <div className="my-2 flex items-center justify-center select-none">
                        <span
                          title={formatChatFullDate(dayGroup.dayTimestampMs)}
                          className="ep-chat-day-pill px-3 py-0.5 rounded-full text-[10.5px] font-medium text-white/85 shadow-sm"
                        >
                          {formatChatDayLabel(dayGroup.dayTimestampMs)}
                        </span>
                      </div>
                    )}
                    {dayGroup.items.map(({ msg, index: idx }, itemIdx) => {
                      const showUnreadDivider = unreadSinceId === msg.id;
                      const showSessionDivider = sessionDividerBeforeId === msg.id;

                      if (msg.kind === "system") {
                        return (
                          <div key={msg.id} className="py-2 text-center">
                            <span className="text-[11px] text-muted/75">{msg.text}</span>
                          </div>
                        );
                      }

                      if (msg.pollResult) {
                        const pr = msg.pollResult;
                        return (
                          <div key={msg.id} className="py-1">
                            {showSessionDivider && (
                              <div className="my-3 flex items-center gap-2.5 select-none">
                                <div className="h-px flex-1 bg-white/[0.08]" />
                                <span className="text-[10px] font-medium uppercase tracking-wider text-muted/75">
                                  {isAr ? "جلسة جديدة" : "New session"}
                                </span>
                                <div className="h-px flex-1 bg-white/[0.08]" />
                              </div>
                            )}
                            {showUnreadDivider && (
                              <div className="my-2.5 text-center">
                                <span className="px-2.5 py-0.5 rounded-full bg-accent/20 text-[10px] font-medium uppercase tracking-wider text-accent-soft">
                                  {isAr ? "جديد" : "New"}
                                </span>
                              </div>
                            )}
                            <PollCardSurface
                              poll={{
                                id: pr.id,
                                question: pr.question,
                                options: pr.options,
                                allowAddOptions: false,
                                addedBy: pr.addedBy,
                                creator: pr.creator,
                                createdAtMs: pr.endedAtMs,
                                expiresAtMs: pr.endedAtMs,
                                closed: true,
                                votes: pr.votes,
                              }}
                              variant="archived"
                              nowMs={pr.endedAtMs}
                              effectiveUsername={effectiveUsername}
                            />
                          </div>
                        );
                      }

                      const showTimeDivider = itemIdx > 0 && shouldShowTimeDivider(messages, idx);
                const groupPos = computeMessageGroupPosition(messages, idx);
                const showSenderHeader =
                  !msg.isSelf && (groupPos === "solo" || groupPos === "first");
                const prevMsg = idx > 0 ? messages[idx - 1] : null;
                const prevHasBottomChips = Boolean(
                  prevMsg &&
                    ((prevMsg.kind === "message" &&
                      !prevMsg.pollResult &&
                      Object.values(prevMsg.reactions).some((u) => u.length > 0)) ||
                      (seenPeersByMsgId[prevMsg.id]?.length ?? 0) > 0),
                );
                const spacerTop =
                  idx === 0
                    ? ""
                    : groupPos === "solo" || groupPos === "first"
                      ? "mt-4"
                      : prevHasBottomChips
                        ? "mt-3.5"
                        : "mt-1.5";

                const quotedMsg = msg.replyToId ? messageById.get(msg.replyToId) : null;
                const senderIsHost =
                  roomControl.hostUsername?.trim().toLowerCase() ===
                  msg.sender.trim().toLowerCase();
                const resolvedAvatar = resolvePeerAvatarId(
                  msg.sender,
                  effectiveUsername,
                  localAvatarId,
                  peerAvatars,
                  msg.avatarId,
                );
                const peerTint = hideParticipants
                  ? "text-secondary"
                  : resolvePeerNameTint(msg.sender);
                const mentionsMe =
                  !msg.isSelf && textMentionsUsername(msg.text, effectiveUsername);
                const isJumboEmoji =
                  !msg.image && !quotedMsg && !msg.editedAtMs && isPureEmojiMessage(msg.text);
                const parsedTokens = msg.text ? parseChatTokens(msg.text) : [];
                const reactionEntries = Object.entries(msg.reactions).filter(
                  ([, users]) => users.length > 0,
                );

                return (
                  <div key={msg.id}>
                    {showSessionDivider && (
                      <div className="my-3 flex items-center gap-2.5 select-none">
                        <div className="h-px flex-1 bg-white/[0.08]" />
                        <span className="text-[10px] font-medium uppercase tracking-wider text-muted/75">
                          {isAr ? "جلسة جديدة" : "New session"}
                        </span>
                        <div className="h-px flex-1 bg-white/[0.08]" />
                      </div>
                    )}

                    {showTimeDivider && (
                    <div className="my-2.5 text-center select-none">
                      <span
                        title={formatChatFullDateTime(msg.timestampMs)}
                        className="px-2 py-0.5 text-[10.5px] font-medium text-muted/75 num"
                      >
                        {formatChatClock(msg.timestampMs)}
                      </span>
                    </div>
                  )}

                  {showUnreadDivider && (
                    <div className="my-2.5 text-center">
                      <span className="px-2.5 py-0.5 rounded-full bg-accent/20 text-[10px] font-medium uppercase tracking-wider text-accent-soft">
                        {isAr ? "جديد" : "New"}
                      </span>
                    </div>
                  )}

                  <div
                    ref={(el) => {
                      msgRefs.current[msg.id] = el;
                    }}
                    className={`group/msg relative flex flex-col ${spacerTop} ${
                      msg.isSelf ? "items-end" : "items-start"
                    }`}
                  >
                    {showSenderHeader && (
                      <div className="flex items-center gap-1.5 mb-1.5 px-0.5 max-w-full min-w-0">
                        {!hideParticipants && (
                          <ProfileAvatar
                            avatarId={resolvedAvatar}
                            size={18}
                            className="shrink-0"
                          />
                        )}
                        <span className="inline-flex items-center gap-[3px] min-w-0">
                          <span className={`text-[11.5px] font-medium max-w-[170px] truncate ${peerTint}`}>
                            {hideParticipants ? (isAr ? "صديق" : "Friend") : msg.sender}
                          </span>
                          {!hideParticipants && <VerifiedBadge username={msg.sender} size="xs" />}
                        </span>
                        {!hideParticipants && senderIsHost && (
                          <span className="text-[10px] font-medium text-accent-soft/85 whitespace-nowrap shrink-0">
                            {isAr ? "· المضيف" : "· Host"}
                          </span>
                        )}
                        <span
                          title={formatChatFullDateTime(msg.timestampMs)}
                          className="text-[10px] text-muted/70 num opacity-0 group-hover/msg:opacity-100 transition-opacity whitespace-nowrap shrink-0"
                        >
                          {formatChatDateTime(msg.timestampMs)}
                        </span>
                      </div>
                    )}

                    {/* Clean whisper reply quote (zero card/box) */}
                    {quotedMsg && (
                      <button
                        type="button"
                        onClick={() => jumpToMessage(quotedMsg.id)}
                        className={`mb-1 flex items-center gap-1.5 max-w-[85%] text-start cursor-pointer opacity-75 hover:opacity-100 transition-opacity ${
                          msg.isSelf
                            ? "pe-2 border-e-2 border-accent-soft/55"
                            : "ps-2 border-s-2 border-accent-soft/55"
                        }`}
                      >
                        <span
                          className={`text-[11px] font-medium shrink-0 ${
                            quotedMsg.isSelf
                              ? "text-accent-soft"
                              : hideParticipants
                                ? "text-secondary"
                                : resolvePeerNameTint(quotedMsg.sender)
                          }`}
                        >
                          {quotedMsg.isSelf
                            ? isAr
                              ? "أنت"
                              : "You"
                            : hideParticipants
                              ? isAr
                                ? "صديق"
                                : "Friend"
                              : quotedMsg.sender}
                        </span>
                        <span
                          dir="auto"
                          className="text-[11px] text-secondary/90 truncate min-w-0"
                        >
                          {quotedMsg.text}
                        </span>
                      </button>
                    )}

                    <div
                      onMouseEnter={(e) => {
                        if (msgContextMenu) return;
                        cancelHoverReactionClose();
                        if (reactionPopover?.expanded) return;
                        const bubbleEl = e.currentTarget.firstElementChild as HTMLElement | null;
                        const rect = (bubbleEl ?? e.currentTarget).getBoundingClientRect();
                        openReactionPopoverAt(msg.id, rect, msg.isSelf, false);
                      }}
                      onMouseLeave={scheduleHoverReactionClose}
                      className={`relative ${msg.image ? "max-w-[92%]" : "max-w-[86%]"} flex flex-col ${
                        msg.isSelf ? "items-end" : "items-start"
                      }`}
                    >
                      <div
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          cancelHoverReactionClose();
                          setReactionPopover(null);
                          setMsgContextMenu({
                            msgId: msg.id,
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }}
                        onDoubleClick={(e) => {
                          if ((e.target as HTMLElement).closest("button")) return;
                          togglePartyChatReaction(msg.id, "❤️");
                        }}
                        className={`relative max-w-full min-w-0 break-words whitespace-pre-wrap select-text ${
                          msg.image
                            ? `flex flex-col ${msg.isSelf ? "items-end ep-chat-msg-in-right" : "items-start ep-chat-msg-in-left"} ${
                                pulsingMsgId === msg.id ? "ep-chat-target-pulse rounded-2xl" : ""
                              }`
                            : isJumboEmoji
                              ? `px-1 py-0.5 text-[30px] leading-[1.15] ep-chat-jumbo-in cursor-default ${
                                  pulsingMsgId === msg.id ? "ep-chat-target-pulse rounded-xl" : ""
                                }`
                              : `px-3.5 pt-2 ${reactionEntries.length > 0 ? "pb-3" : "pb-2"} text-[13px] leading-[1.46] ${getBubbleRadiusClass(
                                  msg.isSelf,
                                  groupPos,
                                )} ${
                                  msg.isSelf
                                    ? "ep-chat-bubble-out ep-chat-msg-in-right text-white"
                                    : "ep-chat-bubble-in ep-chat-msg-in-left text-primary"
                                } ${mentionsMe ? "ring-1 ring-accent-soft/45" : ""} ${
                                  pulsingMsgId === msg.id ? "ep-chat-target-pulse" : ""
                                }`
                        }`}
                      >
                        <div dir="auto" className={msg.image ? "flex flex-col gap-1.5" : "space-y-1.5"}>
                          {msg.image && (
                            <div
                              className={`relative overflow-hidden ${getBubbleRadiusClass(
                                msg.isSelf,
                                groupPos,
                              )} ${mentionsMe ? "ring-1 ring-accent-soft/45" : ""}`}
                            >
                              {msg.image.status === "ready" && msg.image.objectUrl ? (
                                <div
                                  className={`relative inline-block max-w-full overflow-hidden shadow-lg ${getBubbleRadiusClass(
                                    msg.isSelf,
                                    groupPos,
                                  )}`}
                                >
                                  <img
                                    src={msg.image.objectUrl}
                                    alt={msg.text || (isAr ? "صورة مشتركة" : "Shared photo")}
                                    onClick={() => {
                                      if (msg.image?.spoiler && !msg.image.revealed) {
                                        revealImageSpoiler(msg.image.id);
                                      } else if (msg.image?.objectUrl) {
                                        setLightboxImage({
                                          msgId: msg.id,
                                          objectUrl: msg.image.objectUrl,
                                          caption: msg.text || undefined,
                                        });
                                      }
                                    }}
                                    className={`block max-h-80 w-auto max-w-full object-contain cursor-pointer transition-[filter,transform] duration-200 ${
                                      msg.image.spoiler && !msg.image.revealed
                                        ? "blur-xl scale-105 brightness-75"
                                        : ""
                                    }`}
                                  />
                                  {msg.image.spoiler && !msg.image.revealed && (
                                    <button
                                      type="button"
                                      onClick={() => revealImageSpoiler(msg.image!.id)}
                                      className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/30 text-white cursor-pointer"
                                    >
                                        <span className="px-2.5 py-1 rounded-full bg-black/60 border border-white/20 text-[11px] font-semibold tracking-wide">
                                          {isAr ? "حرق · اضغط للإظهار" : "Spoiler · Tap to reveal"}
                                        </span>
                                      </button>
                                    )}
                                    {msg.image.expiresAtMs !== null && (
                                      <div
                                        title={
                                          isAr
                                            ? `صورة مؤقتة · تنتهي خلال ${Math.max(
                                                1,
                                                Math.ceil((msg.image.expiresAtMs - Date.now()) / 60000),
                                              )} د`
                                            : `Ephemeral photo · expires in ${Math.max(
                                                1,
                                                Math.ceil((msg.image.expiresAtMs - Date.now()) / 60000),
                                              )}m`
                                        }
                                        className="absolute top-1.5 right-1.5 h-6 w-6 rounded-full bg-black/55 border border-white/15 flex items-center justify-center pointer-events-auto"
                                      >
                                        <EphemeralTimerRing
                                          size={16}
                                          receivedAtMs={msg.image.receivedAtMs}
                                          expiresAtMs={msg.image.expiresAtMs}
                                          paused={!chatOpen}
                                        />
                                      </div>
                                    )}
                                  </div>
                                ) : msg.image.status === "pending-tap" ? (
                                  <button
                                    type="button"
                                    onClick={() => requestPartyChatImage(msg.image!.id, msg.sender)}
                                    className="ep-press px-2.5 py-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/12 flex items-center gap-2 text-[11.5px] text-white/90 cursor-pointer"
                                  >
                                    <PlayerImageIcon size={15} active />
                                    <span>
                                      {isAr
                                        ? `صورة (${formatBytesCompact(msg.image.byteLen)}) · اضغط للتحميل`
                                        : `Photo (${formatBytesCompact(msg.image.byteLen)}) · Tap to load`}
                                    </span>
                                  </button>
                                ) : msg.image.status === "loading" ? (
                                  <div className="px-2.5 py-1.5 rounded-xl bg-white/[0.06] inline-flex items-center gap-2 text-[11.5px] text-secondary">
                                    <PlayerImageIcon size={14} />
                                    <span>{isAr ? "جارٍ تحميل الصورة…" : "Loading photo…"}</span>
                                  </div>
                                ) : msg.image.status === "disabled" ? (
                                  <div className="px-2.5 py-1.5 rounded-xl bg-white/[0.05] inline-flex items-center gap-1.5 text-[11px] text-muted">
                                    <PlayerImageIcon size={13} />
                                    <span>
                                      {isAr
                                        ? "أرسل صورة (معطّلة في إعداداتك)"
                                        : "Sent a photo (disabled in your settings)"}
                                    </span>
                                  </div>
                                ) : msg.image.status === "expired" ? (
                                  <div className="px-2.5 py-1.5 rounded-xl bg-white/[0.04] border border-white/[0.07] inline-flex items-center gap-1.5 text-[11px] text-muted">
                                    <PlayerImageIcon size={13} />
                                    <span>
                                      {isAr ? "انتهت صلاحية الصورة المؤقتة" : "Ephemeral photo expired"}
                                    </span>
                                  </div>
                                ) : (
                                  <div className="px-2.5 py-1.5 rounded-xl bg-bad/15 inline-flex items-center gap-1.5 text-[11px] text-bad">
                                    <PlayerImageIcon size={13} />
                                    <span>{isAr ? "الصورة غير متوفرة" : "Photo unavailable"}</span>
                                  </div>
                                )}
                            </div>
                          )}

                          {msg.voiceNote && (
                            <RoomVoiceNoteBubble
                              durationMs={msg.voiceNote.durationMs}
                              dataB64={msg.voiceNote.dataB64}
                              waveform={msg.voiceNote.waveform}
                              isSelf={msg.isSelf}
                            />
                          )}

                          {msg.text && (
                            <div
                              className={
                                msg.image
                                  ? `px-3.5 pt-2 ${reactionEntries.length > 0 ? "pb-3" : "pb-2"} text-[13px] leading-[1.46] ${getBubbleRadiusClass(
                                      msg.isSelf,
                                      groupPos,
                                    )} ${
                                      msg.isSelf
                                        ? "ep-chat-bubble-out text-white"
                                        : "ep-chat-bubble-in text-primary"
                                    }`
                                  : undefined
                              }
                            >
                              {renderMessageContent(msg, parsedTokens)}
                            </div>
                          )}

                          {!msg.image &&
                            localSprite &&
                            (() => {
                              const tsTok = parsedTokens.find(
                                (t): t is Extract<ReturnType<typeof parseChatTokens>[number], { type: "timestamp" }> =>
                                  t.type === "timestamp",
                              );
                              if (!tsTok) return null;
                              const frameStyle = getThumbnailFrameStyle(localSprite, tsTok.secs);
                              return (
                                <button
                                  type="button"
                                  onClick={() => onSeekToTimestamp(tsTok.secs)}
                                  title={isAr ? `الانتقال إلى ${tsTok.label}` : `Jump to ${tsTok.label}`}
                                  className="ep-press mt-1 group/scene relative overflow-hidden rounded-xl border border-white/15 bg-black/40 flex items-center gap-2 pe-2.5 hover:border-white/30 cursor-pointer"
                                >
                                  <span
                                    aria-hidden="true"
                                    className="block shrink-0"
                                    style={{
                                      ...frameStyle,
                                      transform: "scale(0.56)",
                                      transformOrigin: "top left",
                                      marginRight: `${Math.round(localSprite.frameW * 0.56 - localSprite.frameW)}px`,
                                      marginBottom: `${Math.round(localSprite.frameH * 0.56 - localSprite.frameH)}px`,
                                    }}
                                  />
                                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-white/90 num">
                                    <PlayerPlayIcon size={10} />
                                    <span>{tsTok.label}</span>
                                  </span>
                                </button>
                              );
                            })()}
                        </div>
                      </div>

                      <MessageReactionBadge
                        entries={reactionEntries}
                        isSelf={msg.isSelf}
                        isJumboEmoji={isJumboEmoji}
                        hideParticipants={hideParticipants}
                        onToggle={(emoji) => togglePartyChatReaction(msg.id, emoji)}
                      />

                      {msg.editedAtMs && (
                        <div
                          title={
                            isAr
                              ? `معدّلة ${formatChatFullDateTime(msg.editedAtMs)}`
                              : `Edited ${formatChatFullDateTime(msg.editedAtMs)}`
                          }
                          className={`mt-1 flex items-center gap-1 px-1 text-[10px] font-medium text-muted/70 leading-none select-none ${
                            msg.isSelf ? "justify-end" : "justify-start"
                          }`}
                        >
                          <span>{isAr ? "معدّلة" : "Edited"}</span>
                        </div>
                      )}

                      {msg.isSelf && msg.deliveryStatus === "sending" && (
                        <div className="ep-chat-receipt-pop mt-1 flex items-center justify-end gap-1 px-1 text-[10px] text-muted/80 leading-none">
                          <PlayerMessageReceiptIcon size={12} status="sending" />
                          <span>{isAr ? "جارٍ الإرسال…" : "Sending…"}</span>
                        </div>
                      )}
                      {msg.isSelf &&
                        msg.id === latestSelfMsgId &&
                        (msg.deliveryStatus === "delivered" || !msg.deliveryStatus) &&
                        !(seenPeersByMsgId[msg.id]?.length) && (
                          <div className="ep-chat-receipt-pop mt-1 flex items-center justify-end gap-1 px-1 text-[10px] text-secondary/75 leading-none">
                            <PlayerMessageReceiptIcon size={13} status="delivered" />
                            <span>{isAr ? "تم التسليم" : "Delivered"}</span>
                          </div>
                        )}
                      {msg.isSelf && msg.deliveryStatus === "failed" && (
                        <div className="ep-chat-receipt-pop mt-1 flex items-center justify-end px-1">
                          <button
                            type="button"
                            onClick={() => retryPartyChatMessage(msg.id)}
                            title={
                              msg.deliveryError ||
                              (syncStatus.state !== "connected"
                                ? isAr
                                  ? "غير متصل بالغرفة — اضغط لإعادة المحاولة."
                                  : "Not connected to room — click to retry."
                                : isAr
                                  ? "تعذّر تسليم الرسالة — اضغط لإعادة المحاولة."
                                  : "Message failed to deliver — click to retry.")
                            }
                            className="inline-flex items-center gap-1 text-[10.5px] font-medium text-bad hover:text-white transition-colors cursor-pointer leading-none"
                          >
                            <span>
                              {isAr ? "لم تُسلّم · إعادة المحاولة" : "Not delivered · Retry"}
                            </span>
                          </button>
                        </div>
                      )}

                      {/* Compact "Seen by" avatars under the latest message each peer read */}
                      {seenPeersByMsgId[msg.id]?.length ? (
                        <div
                          className={`ep-chat-receipt-pop mt-1.5 flex items-center gap-1 px-1 ${
                            msg.isSelf ? "justify-end" : "justify-start"
                          }`}
                        >
                          {msg.isSelf && (
                            <PlayerMessageReceiptIcon
                              size={13}
                              status="seen"
                              className="text-accent-soft mr-0.5 shrink-0"
                            />
                          )}
                          {seenPeersByMsgId[msg.id].slice(0, 4).map((peerName) => (
                            <GlassHoverTip
                              key={peerName}
                              label={
                                hideParticipants
                                  ? isAr
                                    ? "تمت المشاهدة"
                                    : "Seen"
                                  : isAr
                                    ? `شوهدت من ${peerName}`
                                    : `Seen by ${peerName}`
                              }
                              placement="top"
                              className="inline-flex items-center cursor-default"
                            >
                              <span
                                aria-label={
                                  hideParticipants
                                    ? isAr
                                      ? "تمت المشاهدة"
                                      : "Seen"
                                    : isAr
                                      ? `شوهدت من ${peerName}`
                                      : `Seen by ${peerName}`
                                }
                                className="inline-flex items-center"
                              >
                                <ProfileAvatar
                                  avatarId={resolvePeerAvatarId(
                                    peerName,
                                    effectiveUsername,
                                    localAvatarId,
                                    peerAvatars,
                                  )}
                                  size={14}
                                  className="ring-1 ring-white/15 rounded-full transition-transform hover:scale-110"
                                />
                              </span>
                            </GlassHoverTip>
                          ))}
                          {seenPeersByMsgId[msg.id].length > 4 && (
                            <GlassHoverTip
                              label={
                                hideParticipants
                                  ? isAr
                                    ? `شوهدت من ${seenPeersByMsgId[msg.id].length - 4} آخرين`
                                    : `Seen by ${seenPeersByMsgId[msg.id].length - 4} more`
                                  : isAr
                                    ? `شوهدت من ${seenPeersByMsgId[msg.id].slice(4).join(", ")}`
                                    : `Seen by ${seenPeersByMsgId[msg.id].slice(4).join(", ")}`
                              }
                              placement="top"
                              className="inline-flex items-center cursor-default"
                            >
                              <span
                                aria-label={
                                  hideParticipants
                                    ? isAr
                                      ? `شوهدت من ${seenPeersByMsgId[msg.id].length - 4} آخرين`
                                      : `Seen by ${seenPeersByMsgId[msg.id].length - 4} more`
                                    : isAr
                                      ? `شوهدت من ${seenPeersByMsgId[msg.id].slice(4).join(", ")}`
                                      : `Seen by ${seenPeersByMsgId[msg.id].slice(4).join(", ")}`
                                }
                                className="pl-0.5 text-[10px] font-medium text-muted num leading-none"
                              >
                                +{seenPeersByMsgId[msg.id].length - 4}
                              </span>
                            </GlassHoverTip>
                          )}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
                    })}
                  </div>
                );
              })}
            </>
          )}

          {/* Live Typing Indicator */}
          {typingPresence.mounted && typingPresence.value && (
            <div
              className={`flex items-center gap-2 pt-2.5 ${
                typingPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
              }`}
            >
              <div className="ep-chat-bubble-in rounded-full px-3 py-1.5 inline-flex items-center gap-2">
                <span className="inline-flex items-center gap-1">
                  <span className="ep-chat-typing-dot h-1.5 w-1.5 rounded-full bg-accent-soft" />
                  <span
                    className="ep-chat-typing-dot h-1.5 w-1.5 rounded-full bg-accent-soft"
                    style={{ animationDelay: "160ms" }}
                  />
                  <span
                    className="ep-chat-typing-dot h-1.5 w-1.5 rounded-full bg-accent-soft"
                    style={{ animationDelay: "320ms" }}
                  />
                </span>
                <span className="text-[11px] text-secondary max-w-[180px] truncate">
                  {hideParticipants
                    ? (isAr ? "شخص ما يكتب…" : "Someone is typing")
                    : typingPresence.value.length === 1
                      ? (isAr ? `${typingPresence.value[0]} يكتب…` : `${typingPresence.value[0]} is typing`)
                      : (isAr ? `${typingPresence.value.length} أصدقاء يكتبون…` : `${typingPresence.value.length} friends typing`)}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Jump to latest pill when scrolled up */}
        {jumpLatestPresence.mounted && jumpLatestPresence.value !== null && (
          <div className="pointer-events-none absolute bottom-2 inset-x-0 flex justify-center z-10">
            <button
              type="button"
              onClick={() => scrollToBottom("smooth")}
              className={`ep-glass-pill ep-press px-3 py-1 rounded-full text-[11px] font-medium text-white cursor-pointer ${
                jumpLatestPresence.exiting
                  ? "anim-pop-out pointer-events-none"
                  : "anim-pop-in pointer-events-auto"
              }`}
            >
              {jumpLatestPresence.value === 1
                ? (isAr ? "رسالة جديدة ↓" : "New message ↓")
                : (isAr ? `${jumpLatestPresence.value} رسائل جديدة ↓` : `${jumpLatestPresence.value} new messages ↓`)}
            </button>
          </div>
        )}
      </div>

      {/* Collapsible Inline Emoji Tray */}
      <div
        ref={emojiTrayRef}
        className="ep-collapse shrink-0"
        data-open={emojiOpen ? "true" : "false"}
        aria-hidden={!emojiOpen}
        inert={!emojiOpen}
      >
        <div className="ep-collapse-inner">
          <div className="mx-4 mb-2 p-2.5 rounded-2xl bg-white/[0.05]">
            <EmojiPickerTray
              onSelectEmoji={handleInsertEmoji}
              categoryAriaLabel={isAr ? "فئة إيموجي الدردشة" : "Chat emoji category"}
              searchInputId="chat-emoji-search"
              searchInputName="chatEmojiSearch"
            />
          </div>
        </div>
      </div>

      {/* @Mention Autocomplete */}
      <AnimatedCollapse
        open={mentionCandidates.length > 0}
        className="shrink-0"
        innerClassName="px-4 pb-1.5 flex items-center gap-1.5 flex-wrap"
      >
        {mentionCandidates.map((name, i) => (
          <button
            key={name}
            type="button"
            onClick={() => applyMention(name)}
            className={`ep-press px-2.5 py-1 rounded-full text-[11.5px] font-medium cursor-pointer ${
              i === mentionIdx
                ? "bg-accent/45 text-white"
                : "bg-white/[0.06] text-secondary hover:text-white hover:bg-white/[0.10]"
            }`}
          >
            @{name}
          </button>
        ))}
      </AnimatedCollapse>

      {/* Comfortable, Cushioned Single-Surface Composer + Separate Send Button */}
      <div className="ep-chat-composer-zone relative z-30 px-4 pb-5 pt-2 shrink-0">
        {activePoll && (() => {
          const pollNow = Math.max(pollNowTick, activePoll.createdAtMs);
          const canClose =
            !activePoll.closed &&
            pollNow < activePoll.expiresAtMs &&
            (activePoll.creator.trim().toLowerCase() === effectiveUsername.trim().toLowerCase() ||
              (roomControl.hostUsername ?? "").trim().toLowerCase() ===
                effectiveUsername.trim().toLowerCase());
          return (
            <PollCardSurface
              poll={activePoll}
              variant="chat"
              nowMs={pollNow}
              effectiveUsername={effectiveUsername}
              canClose={canClose}
              onVote={(idx) => void handleVotePoll(activePoll.id, idx)}
              onAddOption={(text) => void handleAddPollOption(activePoll.id, text)}
              onClosePoll={() => void handleVotePoll(activePoll.id, 255)}
              onDismiss={() => {
                if (activePoll.closed || Date.now() >= activePoll.expiresAtMs) {
                  archivePollToChat(activePoll, effectiveUsername);
                }
                dismissPoll();
              }}
            />
          );
        })()}

        {pollDraftOpen && (
          <div className="mb-2.5 rounded-2xl border border-white/15 bg-gradient-to-b from-white/[0.08] to-white/[0.03] p-3 space-y-2.5 shadow-[0_10px_30px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.14)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-accent-soft">
                {pollAllowAddOptions
                  ? isAr
                    ? "تصويت سريع جديد (60 ث)"
                    : "New Quick Poll (60s)"
                  : isAr
                    ? "تصويت سريع جديد (30 ث)"
                    : "New Quick Poll (30s)"}
              </span>
              <button
                type="button"
                onClick={() => setPollDraftOpen(false)}
                aria-label={isAr ? "إلغاء التصويت" : "Cancel poll"}
                className="ep-press h-5 w-5 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer"
              >
                <AppCloseIcon size={10} />
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {(isAr
                ? [
                    { q: "نشاهد الحلقة التالية؟", opts: ["نعم، أضفها!", "نأخذ استراحة"] },
                    { q: "تخطي المقدمة؟", opts: ["تخطي", "مشاهدة"] },
                    { q: "استراحة خفيفة (5 د)؟", opts: ["نعم بالتأكيد", "نكمل"] },
                  ]
                : [
                    { q: "Watch next episode?", opts: ["Yes, queue it!", "Take a break"] },
                    { q: "Skip intro?", opts: ["Skip", "Watch it"] },
                    { q: "Snack break (5m)?", opts: ["Yes please", "Keep rolling"] },
                  ]
              ).map((preset) => (
                <button
                  key={preset.q}
                  type="button"
                  onClick={() => {
                    setPollQuestion(preset.q);
                    setPollOptions(preset.opts);
                  }}
                  className="ep-bar-pill ep-press rounded-full px-2 py-0.5 text-[10px] text-secondary hover:text-white cursor-pointer"
                >
                  {preset.q}
                </button>
              ))}
            </div>
            <input
              type="text"
              dir="auto"
              value={pollQuestion}
              maxLength={80}
              onChange={(e) => setPollQuestion(e.target.value)}
              placeholder={isAr ? "اكتب سؤال التصويت…" : "Ask a question…"}
              className="ep-glass-input w-full h-8 px-2.5 rounded-xl text-xs text-white placeholder:text-muted focus:outline-none"
            />
            <div className="space-y-1.5">
              {pollOptions.map((opt, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    dir="auto"
                    value={opt}
                    maxLength={32}
                    onChange={(e) =>
                      setPollOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                    }
                    placeholder={isAr ? `خيار ${idx + 1}` : `Option ${idx + 1}`}
                    className="ep-glass-input flex-1 h-7 px-2.5 rounded-lg text-[11.5px] text-white placeholder:text-muted focus:outline-none"
                  />
                  {pollOptions.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setPollOptions((prev) => prev.filter((_, i) => i !== idx))}
                      className="ep-press h-6 w-6 rounded-full flex items-center justify-center text-muted hover:text-bad cursor-pointer"
                    >
                      <AppCloseIcon size={10} />
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between gap-2 px-1 py-0.5">
              <span
                onClick={() => setPollAllowAddOptions((v) => !v)}
                className="text-[11px] text-secondary hover:text-white transition-colors cursor-pointer select-none"
              >
                {isAr ? "السماح للأعضاء بإضافة خيارات" : "Let members add options"}
              </span>
              <GlassSwitch
                size="sm"
                checked={pollAllowAddOptions}
                onChange={() => setPollAllowAddOptions((v) => !v)}
                ariaLabel={isAr ? "السماح للأعضاء بإضافة خيارات" : "Let members add options"}
              />
            </div>
            <div className="flex items-center justify-between gap-2 pt-0.5">
              {pollOptions.length < 4 ? (
                <button
                  type="button"
                  onClick={() => setPollOptions((prev) => [...prev, ""])}
                  className="ep-bar-pill ep-press px-2.5 py-1 rounded-full text-[11px] text-secondary hover:text-white cursor-pointer"
                >
                  {isAr ? "+ خيار" : "+ Option"}
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                disabled={
                  !pollQuestion.trim() ||
                  pollOptions.filter((o) => o.trim().length > 0).length < 2
                }
                onClick={() => void handleCreatePoll()}
                className="ep-glass-primary-pill ep-press px-3 py-1 rounded-full text-[11px] font-medium text-white disabled:opacity-40 cursor-pointer"
              >
                {isAr ? "إرسال التصويت" : "Send Poll"}
              </button>
            </div>
          </div>
        )}

        <AnimatedCollapse open={Boolean(composerBannerPayload)} innerClassName="pb-1.5">
          {composerBanner.value && (
            <div className="px-2.5 py-1 rounded-xl bg-white/[0.04] flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="w-[2px] h-3 rounded-full bg-accent-soft shrink-0" />
                <span className="text-accent-soft font-medium shrink-0">
                  {composerBanner.value.mode === "edit"
                    ? isAr
                      ? "تعديل"
                      : "Editing"
                    : isAr
                      ? `رد على ${
                          composerBanner.value.msg.isSelf
                            ? "نفسك"
                            : hideParticipants
                              ? "صديق"
                              : composerBanner.value.msg.sender
                        }`
                      : `Replying to ${
                          composerBanner.value.msg.isSelf
                            ? "yourself"
                            : hideParticipants
                              ? "Friend"
                              : composerBanner.value.msg.sender
                        }`}
                </span>
                <span dir="auto" className="text-secondary/80 truncate">
                  {composerBanner.value.msg.text}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (composerBanner.value?.mode === "edit") {
                    setEditingMsgId(null);
                    setDraft("");
                  } else {
                    setReplyToId(null);
                  }
                }}
                aria-label={
                  composerBanner.value.mode === "edit"
                    ? isAr
                      ? "إلغاء التعديل"
                      : "Cancel edit"
                    : isAr
                      ? "إلغاء الرد"
                      : "Cancel reply"
                }
                className="ep-press h-5 w-5 rounded-full flex items-center justify-center text-muted hover:text-white hover:bg-white/[0.08] shrink-0 cursor-pointer"
              >
                <AppCloseIcon size={11} />
              </button>
            </div>
          )}
        </AnimatedCollapse>

        <AnimatedCollapse open={Boolean(pendingImage || imageError)} innerClassName="pb-1.5">
          {imageErrorPresence.mounted && imageErrorPresence.value && (
            <div className="mb-1 px-2.5 py-1 rounded-xl bg-bad/15 text-[11px] text-bad flex items-center justify-between gap-2">
              <span className="truncate">{imageErrorPresence.value}</span>
              <button
                type="button"
                onClick={() => setImageError(null)}
                aria-label={isAr ? "إغلاق الخطأ" : "Dismiss image error"}
                className="text-bad/80 hover:text-white cursor-pointer shrink-0"
              >
                <AppCloseIcon size={11} />
              </button>
            </div>
          )}
          {pendingImagePresence.mounted && pendingImagePresence.value && (
            <div className="px-2.5 py-1.5 rounded-xl bg-white/[0.05] border border-white/10 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <img
                  src={pendingImagePresence.value.objectUrl}
                  alt={isAr ? "صورة قيد الإرسال" : "Pending upload"}
                  className={`h-10 w-14 rounded-lg object-cover bg-black/30 shrink-0 ${
                    pendingImagePresence.value.spoiler ? "blur-sm" : ""
                  }`}
                />
                <div className="min-w-0 text-[11px]">
                  <div className="text-white/90 font-medium truncate">
                    {pendingImagePresence.value.width}×{pendingImagePresence.value.height} · {formatBytesCompact(pendingImagePresence.value.byteLen)}
                  </div>
                  <div className="text-muted text-[10px]">
                    {chatImageRetention === "30m"
                      ? (isAr ? "تُحذف تلقائياً بعد 30 د" : "Auto-deletes in 30m")
                      : (isAr ? "تبقى طوال الجلسة" : "Stays for this session")}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setPendingImage((prev) => (prev ? { ...prev, spoiler: !prev.spoiler } : null))
                  }
                  className={`ep-press px-2 py-1 rounded-full text-[10.5px] font-medium cursor-pointer ${
                    pendingImagePresence.value.spoiler
                      ? "bg-accent/40 text-white"
                      : "bg-white/[0.06] text-secondary hover:text-white"
                  }`}
                >
                  {isAr ? "حرق" : "Spoiler"}
                </button>
                <button
                  type="button"
                  onClick={() => clearPendingImage(true)}
                  aria-label={isAr ? "إزالة الصورة" : "Remove staged photo"}
                  className="ep-press h-6 w-6 rounded-full flex items-center justify-center text-muted hover:text-white hover:bg-white/[0.08] cursor-pointer"
                >
                  <AppCloseIcon size={11} />
                </button>
              </div>
            </div>
          )}
        </AnimatedCollapse>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void stageImageSource(file);
          }}
        />

        <div className="flex items-end gap-2">
          <div
            data-expanded={composerExpanded || Boolean(replyTarget) || Boolean(editTarget) || Boolean(pendingImage) ? "true" : "false"}
            className="ep-chat-composer-surface flex-1 min-w-0 flex items-end gap-1 p-1.5"
          >
            <GlassHoverTip label={isAr ? "إيموجي" : "Emoji"}>
              <button
                ref={emojiBtnRef}
                type="button"
                disabled={syncStatus.state !== "connected"}
                onClick={() => {
                  setAttachMenuOpen(false);
                  setEmojiOpen((v) => !v);
                }}
                aria-label={isAr ? "إدراج إيموجي" : "Insert emoji"}
                aria-pressed={emojiOpen}
                className={`h-8 w-8 rounded-full flex items-center justify-center shrink-0 disabled:opacity-30 disabled:pointer-events-none cursor-pointer ${
                  emojiOpen
                    ? "text-accent-soft bg-white/[0.09]"
                    : "text-muted hover:text-white hover:bg-white/[0.06]"
                }`}
              >
                <PlayerSmileIcon size={16} />
              </button>
            </GlassHoverTip>

            <textarea
              ref={textareaRef}
              rows={1}
              dir={draft ? "auto" : dir}
              value={draft}
              disabled={syncStatus.state !== "connected"}
              maxLength={MAX_CHAT_MESSAGE_CHARS + 40}
              placeholder={
                vnRecording
                  ? (isAr ? `جارٍ التسجيل… ${Math.ceil(vnElapsedMs / 1000)}ث / 20ث` : `Recording… ${Math.ceil(vnElapsedMs / 1000)}s / 20s`)
                  : syncStatus.state !== "connected"
                    ? (isAr ? "جارٍ الاتصال…" : "Connecting…")
                    : pendingImage
                      ? (isAr ? "أضف تعليقاً…" : "Add a caption…")
                      : (isAr ? "اكتب رسالة للغرفة…" : "Message party…")
              }
              onChange={(e) => {
                const val = e.target.value;
                setDraft(val);
                notifyPartyChatTyping(val.trim().length > 0);
              }}
              onPaste={handleComposerPaste}
              onBlur={() => notifyPartyChatTyping(false)}
              onKeyDown={handleComposerKeyDown}
              className={`flex-1 min-w-0 bg-transparent resize-none text-[13.5px] leading-[1.45] py-1 px-0.5 text-start text-primary placeholder:text-muted/65 focus:outline-none max-h-[112px] ep-menu-scroll select-text disabled:opacity-50 ${
                !draft ? "whitespace-nowrap overflow-hidden text-ellipsis" : ""
              }`}
            />

            <div className="relative flex items-center gap-0.5 shrink-0" ref={attachMenuRef}>
              {trimmedDraftLen >= 380 && (
                <span
                  className={`text-[10px] num me-1 ${
                    trimmedDraftLen > MAX_CHAT_MESSAGE_CHARS ? "text-bad" : "text-muted"
                  }`}
                >
                  {MAX_CHAT_MESSAGE_CHARS - trimmedDraftLen}
                </span>
              )}

              <GlassHoverTip label={isAr ? "إرفاق صورة أو لقطة أو توقيت" : "Attach photo, snap frame, or tag time"}>
                <button
                  type="button"
                  disabled={syncStatus.state !== "connected"}
                  onClick={() => {
                    setEmojiOpen(false);
                    setAttachMenuOpen((v) => !v);
                  }}
                  aria-label={isAr ? "إجراءات إضافية" : "More message actions"}
                  aria-expanded={attachMenuOpen}
                  className={`h-8 w-8 rounded-full flex items-center justify-center focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-soft/60 disabled:opacity-30 disabled:pointer-events-none cursor-pointer ${
                    attachMenuOpen || pendingImage
                      ? "text-accent-soft bg-white/[0.09]"
                      : "text-muted hover:text-white hover:bg-white/[0.06]"
                  }`}
                >
                  <AppPlusIcon
                    size={15}
                    className={`transition-transform duration-200 ${attachMenuOpen ? "rotate-45" : ""}`}
                  />
                </button>
              </GlassHoverTip>

              {attachMenuPresence.mounted && (
                <div
                  role="menu"
                  aria-label={isAr ? "مرفقات الرسالة" : "Message attachments"}
                  className={`ep-glass-submenu absolute end-0 bottom-10 z-30 w-48 rounded-2xl p-1.5 space-y-0.5 ${
                    attachMenuPresence.exiting
                      ? "anim-pop-out pointer-events-none"
                      : "anim-pop-in"
                  }`}
                >
                  {!editingMsgId && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={syncStatus.state !== "connected" || imageBusy}
                      onClick={() => {
                        setAttachMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-start text-[12px] text-secondary hover:text-white disabled:opacity-40 cursor-pointer"
                    >
                      <PlayerImageIcon size={15} active={Boolean(pendingImage)} />
                      <span>{isAr ? "إرسال صورة…" : "Send Photo…"}</span>
                    </button>
                  )}
                  {mediaLoaded && !editingMsgId && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={syncStatus.state !== "connected" || imageBusy}
                      onClick={() => {
                        setAttachMenuOpen(false);
                        void handleSnapVideoFrame();
                      }}
                      className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-start text-[12px] text-secondary hover:text-white disabled:opacity-40 cursor-pointer"
                    >
                      <PlayerCameraSnapIcon size={15} />
                      <span>{isAr ? "التقاط الإطار الحالي" : "Snap Current Frame"}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!mediaLoaded}
                    onClick={() => {
                      setAttachMenuOpen(false);
                      const pos = usePlayerStore.getState().positionSecs;
                      insertAtCursor(`${formatMediaTimestamp(pos)} `);
                    }}
                    className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-start text-[12px] text-secondary hover:text-white disabled:opacity-40 cursor-pointer"
                  >
                    <PlayerClockIcon size={15} />
                    <span>{isAr ? "إدراج وقت المشهد" : "Insert Scene Time"}</span>
                  </button>
                  {mediaLoaded && syncStatus.state === "connected" && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        const pos = usePlayerStore.getState().positionSecs;
                        const id = `hl-${Date.now()}`;
                        const label = isAr
                          ? `لقطة مميزة @ ${formatMediaTimestamp(pos)}`
                          : `Highlight @ ${formatMediaTimestamp(pos)}`;
                        useSyncStore.getState().addTimelineHighlight({
                          id,
                          positionSecs: pos,
                          label,
                          username: resolveEffectiveUsername(useSyncStore.getState().status, useAppStore.getState().username),
                        });
                        void syncSendTimelineHighlight({ positionSecs: pos, label, id }).catch(() => {});
                        useNotificationStore.getState().push(
                          "success",
                          isAr
                            ? `تم تمييز ★ ${formatMediaTimestamp(pos)} للغرفة`
                            : `Marked ★ ${formatMediaTimestamp(pos)} for the party`,
                        );
                      }}
                      className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-start text-[12px] text-secondary hover:text-white cursor-pointer"
                    >
                      <PlayerHighlightIcon size={15} />
                      <span>{isAr ? "تمييز مشهد مهم" : "Mark Scene Highlight"}</span>
                    </button>
                  )}
                  {!editingMsgId && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={syncStatus.state !== "connected"}
                      onClick={() => {
                        setAttachMenuOpen(false);
                        setPollDraftOpen((v) => !v);
                      }}
                      className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-start text-[12px] text-secondary hover:text-white disabled:opacity-40 cursor-pointer"
                    >
                      <AppPlusIcon size={14} />
                      <span>{isAr ? "إنشاء تصويت سريع…" : "Create Quick Poll…"}</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {!editingMsgId && syncStatus.state === "connected" && vnRecording && (
              <GlassHoverTip label={isAr ? "إلغاء التسجيل" : "Cancel voice note"}>
                <button
                  type="button"
                  onClick={() => stopVoiceNoteRecording(false)}
                  aria-label={isAr ? "إلغاء التسجيل" : "Cancel voice note"}
                  className="h-8 w-8 rounded-full flex items-center justify-center shrink-0 text-muted hover:text-white hover:bg-white/[0.08] cursor-pointer transition-colors"
                >
                  <AppCloseIcon size={12} />
                </button>
              </GlassHoverTip>
            )}
          </div>

          {!editingMsgId && syncStatus.state === "connected" && !canSend && !vnRecording ? (
            <GlassHoverTip label={isAr ? "رسالة صوتية (حتى 20ث)" : "Voice note (up to 20s)"}>
              <button
                type="button"
                onClick={() => void startVoiceNoteRecording()}
                aria-label={isAr ? "تسجيل رسالة صوتية" : "Record voice note"}
                className="ep-chat-send-btn h-11 w-11 rounded-full flex items-center justify-center shrink-0 text-white/80 hover:text-white cursor-pointer transition-colors"
              >
                <span key="composer-mic" className="anim-inline-label-in inline-flex items-center justify-center">
                  <AppVoiceNoteMicIcon size={18} />
                </span>
              </button>
            </GlassHoverTip>
          ) : vnRecording ? (
            <GlassHoverTip
              label={
                isAr
                  ? `جارٍ التسجيل ${Math.ceil(vnElapsedMs / 1000)}ث — اضغط للإرسال`
                  : `Recording ${Math.ceil(vnElapsedMs / 1000)}s — click to send`
              }
            >
              <button
                type="button"
                onClick={() => stopVoiceNoteRecording(true)}
                aria-label={isAr ? "إيقاف وإرسال الرسالة الصوتية" : "Stop and send voice note"}
                className="ep-chat-send-btn h-11 w-11 rounded-full flex items-center justify-center shrink-0 text-bad bg-bad/20 ep-rec-halo cursor-pointer"
              >
                <span key="composer-rec" className="anim-inline-label-in inline-flex items-center justify-center">
                  <AppVoiceNoteMicIcon size={18} />
                </span>
              </button>
            </GlassHoverTip>
          ) : (
            <GlassHoverTip label={editTarget ? (isAr ? "حفظ" : "Save") : (isAr ? "إرسال" : "Send")} disabled={!canSend || trimmedDraftLen > MAX_CHAT_MESSAGE_CHARS}>
              <button
                type="button"
                disabled={!canSend || trimmedDraftLen > MAX_CHAT_MESSAGE_CHARS}
                onClick={() => handleSend()}
                data-ready={canSend && trimmedDraftLen <= MAX_CHAT_MESSAGE_CHARS ? "true" : "false"}
                aria-label={editTarget ? (isAr ? "حفظ التعديل" : "Save edit") : (isAr ? "إرسال رسالة" : "Send message")}
                className={`ep-chat-send-btn h-11 w-11 rounded-full flex items-center justify-center shrink-0 ${
                  sendRecoil ? "ep-chat-send-recoil" : ""
                } ${
                  canSend && trimmedDraftLen <= MAX_CHAT_MESSAGE_CHARS
                    ? "text-white cursor-pointer"
                    : "text-muted/55 cursor-default"
                }`}
              >
                <span key="composer-send" className="anim-inline-label-in inline-flex items-center justify-center">
                  <PlayerSendIcon size={18} className="rtl:-scale-x-100" />
                </span>
              </button>
            </GlassHoverTip>
          )}
        </div>
      </div>
      </div>
      {showingFriends && <FriendsLoungePanel />}
    </aside>
  );

  const lightboxPortal =
    lightboxPresence.mounted && lightboxPresence.value && typeof document !== "undefined"
      ? createPortal(
          <div
            role="dialog"
            aria-label={isAr ? "معاينة الصورة" : "Photo preview"}
            onClick={() => {
              if (!lightboxPresence.exiting) setLightboxImage(null);
            }}
            className="fixed inset-0 z-[90] flex flex-col items-center justify-center p-6"
          >
            <div
              aria-hidden="true"
              className={`fixed inset-0 bg-black/82 ${
                lightboxPresence.exiting ? "anim-backdrop-out pointer-events-none" : "anim-backdrop-in"
              }`}
            />
            <div
              className={`relative z-10 flex flex-col items-center justify-center gap-3 w-full h-full ${
                lightboxPresence.exiting ? "anim-modal-out pointer-events-none" : "anim-modal-in"
              }`}
            >
              <div className="absolute top-0 right-0 flex items-center gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (lightboxPresence.value) {
                      handleSaveChatImage(lightboxPresence.value.objectUrl);
                    }
                  }}
                  aria-label={isAr ? "تنزيل الصورة" : "Download image"}
                  title={isAr ? "حفظ الصورة…" : "Save Image…"}
                  className="h-9 px-3.5 rounded-full bg-white/[0.12] hover:bg-white/[0.22] flex items-center gap-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  <AppDownloadIcon size={15} />
                  <span>{isAr ? "حفظ" : "Save"}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!lightboxPresence.exiting) setLightboxImage(null);
                  }}
                  aria-label={isAr ? "إغلاق المعاينة" : "Close photo preview"}
                  className="h-9 w-9 rounded-full bg-white/[0.12] hover:bg-white/[0.22] flex items-center justify-center text-white cursor-pointer"
                >
                  <AppCloseIcon size={16} />
                </button>
              </div>
              <img
                src={lightboxPresence.value.objectUrl}
                alt={lightboxPresence.value.caption || (isAr ? "صورة مشتركة" : "Shared photo")}
                onClick={(e) => e.stopPropagation()}
                className="max-h-[82vh] max-w-[88vw] rounded-2xl object-contain shadow-[0_24px_60px_rgba(0,0,0,0.75)]"
              />
              {lightboxPresence.value.caption && (
                <p className="text-xs text-white/85 max-w-lg text-center">{lightboxPresence.value.caption}</p>
              )}
            </div>
          </div>,
          document.body,
        )
      : null;

  const reactionPopoverTarget = reactionPopoverPresence.value
    ? (messageById.get(reactionPopoverPresence.value.msgId) ?? null)
    : null;
  const filteredReactionItems = useMemo(
    () => filterEmojiCatalog(reactionQuery, reactionCategory),
    [reactionQuery, reactionCategory],
  );
  const trimmedReactionQuery = reactionQuery.trim();
  const customReactionEmoji =
    trimmedReactionQuery.length > 0 &&
    filteredReactionItems.length === 0 &&
    isValidReactionEmoji(trimmedReactionQuery)
      ? trimmedReactionQuery
      : null;

  const reactionPopoverPortal =
    reactionPopoverPresence.mounted &&
    reactionPopoverPresence.value &&
    reactionPopoverTarget &&
    typeof document !== "undefined"
      ? createPortal(
          <div
            ref={reactionPopoverRef}
            dir={dir}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseEnter={cancelHoverReactionClose}
            onMouseLeave={scheduleHoverReactionClose}
            style={{
              left: `${reactionPopoverPresence.value.left}px`,
              top: `${reactionPopoverPresence.value.top}px`,
              transformOrigin: (
                dir === "rtl"
                  ? !reactionPopoverPresence.value.alignRight
                  : reactionPopoverPresence.value.alignRight
              )
                ? "bottom right"
                : "bottom left",
            }}
            className={`ep-chat-hover-pill fixed z-[65] ${
              reactionPopoverPresence.value.expanded
                ? "w-[280px] max-h-[calc(100vh-24px)] overflow-y-auto rounded-2xl p-2.5 space-y-2"
                : "rounded-full px-1 py-0.5 flex items-center gap-0.5"
            } ${
              reactionPopoverPresence.exiting
                ? "ep-popover-bloom-out pointer-events-none"
                : "ep-popover-bloom"
            }`}
          >
            {!reactionPopoverPresence.value.expanded ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const el = reactionPopoverRef.current;
                    const rect = el?.getBoundingClientRect();
                    if (rect) {
                      openReactionPopoverAt(
                        reactionPopoverTarget.id,
                        rect,
                        reactionPopoverPresence.value!.alignRight,
                        true,
                      );
                    } else {
                      setReactionPopover((cur) => (cur ? { ...cur, expanded: true } : cur));
                    }
                  }}
                  aria-label={isAr ? "المزيد من التفاعلات أو التخصيص" : "More reactions or customize"}
                  className="h-6.5 w-6.5 rounded-full flex items-center justify-center text-secondary hover:text-white hover:bg-white/[0.12] transition-colors cursor-pointer"
                >
                  <AppPlusIcon size={12} />
                </button>
                {chatQuickReactions.map((em) => {
                  const localLower = effectiveUsername.trim().toLowerCase();
                  const active =
                    localLower.length > 0 &&
                    (reactionPopoverTarget.reactions[em]?.some(
                      (u) => u.trim().toLowerCase() === localLower,
                    ) ??
                      false);
                  return (
                    <button
                      key={em}
                      type="button"
                      onClick={() => {
                        togglePartyChatReaction(reactionPopoverTarget.id, em);
                        setReactionPopover(null);
                      }}
                      aria-label={isAr ? `تفاعل ${em}` : `React ${em}`}
                      className={`h-6.5 w-6.5 rounded-full flex items-center justify-center text-[14px] leading-none hover:scale-115 active:scale-90 transition-[transform,background-color] duration-150 ease-out cursor-pointer ${
                        active ? "bg-accent/30" : "hover:bg-white/[0.12]"
                      }`}
                    >
                      {em}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setReplyToId(reactionPopoverTarget.id);
                    setReactionPopover(null);
                    textareaRef.current?.focus({ preventScroll: true });
                  }}
                  aria-label={isAr ? "رد على الرسالة" : "Reply to message"}
                  className="h-6.5 w-6.5 rounded-full flex items-center justify-center text-secondary hover:text-white hover:bg-white/[0.12] transition-colors cursor-pointer"
                >
                  <PlayerReplyIcon size={12} />
                </button>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 text-[11px] text-white">
                  <span className="font-medium truncate">
                    {editingQuickSlot !== null
                      ? isAr
                        ? `اختر إيموجي للخانة #${editingQuickSlot + 1}`
                        : `Pick emoji for slot #${editingQuickSlot + 1}`
                      : isAr
                        ? "تفاعل · اضغط خانة للتخصيص"
                        : "React · tap a slot to customize"}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {editingQuickSlot !== null && (
                      <button
                        type="button"
                        onClick={() => {
                          resetChatQuickReactions();
                          setEditingQuickSlot(null);
                        }}
                        className="text-[10px] font-medium text-secondary hover:text-white cursor-pointer"
                      >
                        {isAr ? "إعادة ضبط" : "Reset"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingQuickSlot(null);
                        setReactionPopover(null);
                      }}
                      aria-label={isAr ? "إغلاق التفاعلات" : "Close reactions"}
                      className="h-5 w-5 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer"
                    >
                      <AppCloseIcon size={11} />
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  {chatQuickReactions.map((em, idx) => {
                    const isEditingSlot = editingQuickSlot === idx;
                    return (
                      <button
                        key={`${idx}-${em}`}
                        type="button"
                        onClick={() => setEditingQuickSlot(isEditingSlot ? null : idx)}
                        title={
                          isAr
                            ? "اضغط لاستبدال هذا التفاعل السريع"
                            : "Click to replace this quick reaction"
                        }
                        aria-label={
                          isAr
                            ? `تخصيص التفاعل السريع ${idx + 1}: ${em}`
                            : `Customize quick reaction ${idx + 1}: ${em}`
                        }
                        className={`h-7 flex-1 rounded-full flex items-center justify-center text-[14px] leading-none cursor-pointer transition-colors ${
                          isEditingSlot
                            ? "bg-accent text-white ring-1 ring-white/50"
                            : "bg-white/[0.08] hover:bg-white/[0.16]"
                        }`}
                      >
                        {em}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/25">
                  <AppSearchIcon size={12} className="text-muted shrink-0" />
                  <input
                    type="text"
                    dir="auto"
                    value={reactionQuery}
                    onChange={(e) => setReactionQuery(e.target.value)}
                    placeholder={isAr ? "ابحث عن إيموجي أو الصق…" : "Search or paste emoji…"}
                    className="w-full bg-transparent text-[11.5px] text-white placeholder:text-muted focus:outline-none"
                  />
                  {reactionQuery && (
                    <button
                      type="button"
                      onClick={() => setReactionQuery("")}
                      aria-label={isAr ? "مسح البحث" : "Clear reaction search"}
                      className="text-muted hover:text-white cursor-pointer"
                    >
                      <AppCloseIcon size={11} />
                    </button>
                  )}
                </div>
                <SegmentedTabs
                  ariaLabel={isAr ? "فئة إيموجي التفاعل" : "Reaction emoji category"}
                  size="xs"
                  fullWidth
                  value={reactionCategory}
                  items={EMOJI_CATEGORY_TABS.map((tab) => ({
                    ...tab,
                    label: isAr
                      ? tab.value === "all"
                        ? "الكل"
                        : tab.value === "faces"
                          ? "وجوه"
                          : tab.value === "hype"
                            ? "حماس"
                            : tab.value === "cinema"
                              ? "سينما"
                              : "أيدي"
                      : tab.label,
                  }))}
                  onChange={setReactionCategory}
                />
                {customReactionEmoji && (
                  <button
                    type="button"
                    onClick={() => {
                      if (editingQuickSlot !== null) {
                        setChatQuickReactionAt(editingQuickSlot, customReactionEmoji);
                        setEditingQuickSlot(null);
                        setReactionQuery("");
                      } else {
                        togglePartyChatReaction(reactionPopoverTarget.id, customReactionEmoji);
                        setReactionPopover(null);
                      }
                    }}
                    className="ep-glass-primary-pill ep-press w-full h-8 px-3 rounded-full flex items-center justify-between text-[11.5px] font-medium text-white cursor-pointer"
                  >
                    <span>
                      {editingQuickSlot !== null
                        ? isAr
                          ? "تعيين الخانة السريعة"
                          : "Set quick slot"
                        : isAr
                          ? "تفاعل بإيموجي مخصص"
                          : "React with custom emoji"}
                    </span>
                    <span className="text-base leading-none">{customReactionEmoji}</span>
                  </button>
                )}
                <div className="ep-menu-scroll ep-chat-feed-mask max-h-40 overflow-y-auto overflow-x-hidden pr-0.5 py-0.5">
                  {filteredReactionItems.length > 0 ? (
                    <div className="grid grid-cols-7 gap-1">
                      {filteredReactionItems.map((item) => (
                        <button
                          key={item.emoji}
                          type="button"
                          title={item.name}
                          aria-label={item.name}
                          onClick={() => {
                            pushRecentEmoji(item.emoji);
                            if (editingQuickSlot !== null) {
                              setChatQuickReactionAt(editingQuickSlot, item.emoji);
                              setEditingQuickSlot(null);
                              setReactionQuery("");
                            } else {
                              togglePartyChatReaction(reactionPopoverTarget.id, item.emoji);
                              setReactionPopover(null);
                            }
                          }}
                          className="ep-reaction-tile h-7.5 w-full rounded-lg flex items-center justify-center text-[16px] leading-none cursor-pointer"
                        >
                          {item.emoji}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="py-3 text-center text-[11px] text-muted">
                      {isAr
                        ? <>الصق أي إيموجي أعلاه (<span dir="ltr" className="inline-block">Win + .</span>)</>
                        : "Paste any emoji above (Win + .)"}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>,
          document.body,
        )
      : null;

  const msgContextPortal = (
    <ContextMenu
      compact
      position={
        msgContextMenu && msgContextTarget && msgContextEntries.length > 0
          ? { x: msgContextMenu.x, y: msgContextMenu.y }
          : null
      }
      entries={msgContextEntries}
      onClose={() => setMsgContextMenu(null)}
    />
  );

  if (!docked) {
    return (
      <>
        {asideEl}
        {lightboxPortal}
        {reactionPopoverPortal}
        {msgContextPortal}
      </>
    );
  }

  return (
    <>
      <div
        data-open={dockExpanded ? "true" : "false"}
        data-resizing={resizing ? "true" : undefined}
        style={{ width: dockExpanded ? `${resolvedSidebarWidth}px` : "0px" }}
        onTransitionEnd={(e) => {
          if (!resizing && e.target === e.currentTarget && e.propertyName === "width") {
            onDockTransitionEnd?.();
          }
        }}
        className={`ep-chat-dock-slot ${exiting ? "pointer-events-none" : ""}`}
      >
        {asideEl}
      </div>
      {lightboxPortal}
      {reactionPopoverPortal}
      {msgContextPortal}
    </>
  );
});
