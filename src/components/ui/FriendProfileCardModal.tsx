import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { computeSafetyNumber } from "../../lib/dmCrypto";
import { buildFriendDeepLink } from "../../lib/inviteLinks";
import { parseEpisodeCode } from "../../lib/playlist";
import { initWatcherIdentity } from "../../lib/presence";
import { encodeQrMatrix } from "../../lib/qrEncoder";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { getTicketsWithFriend } from "../../lib/cinemaTickets";
import {
  formatWatchTogetherDuration,
  getWatchTogetherMilestone,
} from "../../lib/watchTogether";
import { CinemaTicketCard } from "./CinemaTicketCard";
import { useAppStore } from "../../store/useAppStore";
import { requestConfirm } from "../../store/useConfirmStore";
import { useNotificationStore } from "../../store/useNotificationStore";
import { useWatchTogetherStore } from "../../store/useWatchTogetherStore";
import { useI18n } from "../../i18n";
import {
  useFriendsStore,
  type FriendItem,
} from "../../store/useFriendsStore";
import { AnimatedCollapse } from "./AnimatedCollapse";
import {
  AppCheckIcon,
  AppChevronIcon,
  AppCloseFriendStarIcon,
  AppCloseIcon,
  AppE2eeShieldLockIcon,
  AppEditIcon,
  AppFriendLinkIcon,
  AppHandWaveKnockIcon,
  AppMoreHorizontalIcon,
  AppMuteFriendIcon,
  AppPinIcon,
  AppQrCodeCrystalIcon,
  AppQrMatrixSvg,
  AppSafetyFingerprintIcon,
  AppShieldBlockIcon,
  AppTrashIcon,
  AppUserRemoveIcon,
  AppWatchInviteTicketIcon,
  AppWatchlistFilmIcon,
} from "./AppIcons";
import { GlassSwitchTrack } from "./GlassSwitch";
import { PlayerChatIcon, PlayerSendIcon } from "./PlayerIcons";
import {
  avatarPosterCssVars,
  ProfileAvatar,
  ProfilePosterArt,
  resolveAvatarPosterPalette,
  resolvePeerAvatarId,
} from "./ProfileAvatar";
import { GlassHoverTip } from "./GlassHoverTip";
import { VerifiedBadge } from "./VerifiedBadge";

export function FriendProfileCardModal({
  friend,
  open,
  onClose,
}: {
  friend: FriendItem | null;
  open: boolean;
  onClose: () => void;
}) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const friendPrefsByPeer = useFriendsStore((s) => s.friendPrefsByPeer);
  const setFriendPref = useFriendsStore((s) => s.setFriendPref);
  const sharedWatchlistByPeer = useFriendsStore((s) => s.sharedWatchlistByPeer);
  const addSharedWatchlistItem = useFriendsStore((s) => s.addSharedWatchlistItem);
  const removeSharedWatchlistItem = useFriendsStore((s) => s.removeSharedWatchlistItem);
  const sendPartyInviteInDm = useFriendsStore((s) => s.sendPartyInviteInDm);
  const sendWatchTogetherCardInDm = useFriendsStore((s) => s.sendWatchTogetherCardInDm);
  const sendKnock = useFriendsStore((s) => s.sendKnock);
  const openChat = useFriendsStore((s) => s.openChat);
  const activeChatPeerId = useFriendsStore((s) => s.activeChatPeerId);
  const clearFriendChat = useFriendsStore((s) => s.clearFriendChat);
  const removeOrBlockFriend = useFriendsStore((s) => s.removeOrBlockFriend);
  const pushNote = useNotificationStore((s) => s.push);

  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const screen = useAppStore((s) => s.screen);
  const roomCode = useAppStore((s) => s.roomCode);
  const watchStats = useWatchTogetherStore((s) =>
    friend ? s.byWatcherId[friend.watcherId] ?? null : null,
  );

  const { mounted, exiting } = useAnimatedPresence(open && Boolean(friend), 200);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(Boolean(open && friend && !exiting), dialogRef);
  const [nickInput, setNickInput] = useState(
    friend ? friendPrefsByPeer[friend.watcherId]?.nickname || "" : "",
  );
  const [editingNick, setEditingNick] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [safetyNumber, setSafetyNumber] = useState("");
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [knockSent, setKnockSent] = useState(false);
  const [sharedStats, setSharedStats] = useState(false);
  const [watchlistInput, setWatchlistInput] = useState("");
  const [savedNick, setSavedNick] = useState(false);
  const nickTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (nickTimerRef.current !== null) {
        window.clearTimeout(nickTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open || !friend?.watcherId) return;
    setNickInput(useFriendsStore.getState().friendPrefsByPeer[friend.watcherId]?.nickname || "");
    setManageOpen(false);
    setSafetyOpen(false);
    setSafetyNumber("");
    setKnockSent(false);
    setSharedStats(false);
    setEditingNick(false);
    setSavedNick(false);
  }, [open, friend?.watcherId]);

  useEffect(() => {
    if (!open || !manageOpen || !friend?.watcherId || safetyNumber) return;
    let active = true;
    void initWatcherIdentity().then((id) => {
      if (!active || !id?.pubkeyHex) return;
      return computeSafetyNumber(id.pubkeyHex, friend.pubkey || friend.watcherId).then((fp) => {
        if (active) setSafetyNumber(fp);
      });
    });
    return () => {
      active = false;
    };
  }, [open, manageOpen, friend?.watcherId, friend?.pubkey, safetyNumber]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!mounted || !friend || typeof document === "undefined") return null;

  const prefs = friendPrefsByPeer[friend.watcherId] ?? {};
  const watchlist = sharedWatchlistByPeer[friend.watcherId] ?? [];
  const avatarId = resolvePeerAvatarId(friend.username, undefined, undefined, undefined, friend.avatarId);
  const posterStyle = avatarPosterCssVars(resolveAvatarPosterPalette(avatarId)) as CSSProperties;
  const currentSavedNick = prefs.nickname || "";
  const hasMatchingFile = (() => {
    if (!friend.mediaLabel || !selectedFileName) return false;
    const norm = (s: string) =>
      s
        .replace(/\.[^.]+$/, "")
        .toLowerCase()
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
        .trim();
    const localNorm = norm(selectedFileName);
    const peerNorm = norm(friend.mediaLabel);
    if (!localNorm || !peerNorm) return false;
    const localEp = parseEpisodeCode(selectedFileName);
    const peerEp = parseEpisodeCode(friend.mediaLabel);
    if (localEp || peerEp) {
      if (!localEp || !peerEp) return false;
      if (localEp.season !== peerEp.season || localEp.episode !== peerEp.episode) return false;
    }
    if (localNorm === peerNorm) return true;
    const peerTokens = peerNorm.split(" ").filter((t) => t.length >= 2);
    const localTokens = new Set(localNorm.split(" ").filter((t) => t.length >= 2));
    if (peerTokens.length === 0) return false;
    const overlap = peerTokens.filter((t) => localTokens.has(t)).length;
    return overlap >= Math.min(2, peerTokens.length);
  })();

  return createPortal(
    <div
      dir={dir}
      role="dialog"
      aria-modal="true"
      aria-label={
        isAr
          ? `ملف ${prefs.nickname?.trim() || friend.username}`
          : `${prefs.nickname?.trim() || friend.username} profile`
      }
      className="fixed inset-0 z-[108] flex items-center justify-center p-4"
    >
      {/* Sibling backdrop scrim keeps .ep-glass-sheet outside parent backdrop-filter root. */}
      <div
        onPointerDown={onClose}
        className={`ep-modal-backdrop fixed inset-0 ${
          exiting ? "anim-backdrop-out pointer-events-none" : "anim-backdrop-in"
        }`}
      />

      <div
        ref={dialogRef}
        data-glass-region="true"
        onPointerDown={(e) => e.stopPropagation()}
        style={posterStyle}
        className={`ep-glass-sheet ep-profile-sheet-aura ${
          exiting ? "ep-popover-bloom-out pointer-events-none" : "ep-popover-bloom"
        } relative z-10 w-full max-w-[376px] max-h-[calc(100vh-2rem)] flex flex-col rounded-[28px] shadow-2xl overflow-hidden`}
      >
        {/* Clean floating top controls bar */}
        <div className="absolute inset-x-3.5 top-3.5 z-20 flex items-center justify-between pointer-events-none">
          {!manageOpen ? (
            <GlassHoverTip label={isAr ? "خيارات الصديق" : "Friend options"} className="inline-flex pointer-events-auto">
              <button
                type="button"
                onClick={() => setManageOpen(true)}
                aria-label={isAr ? "خيارات الصديق" : "Friend options"}
                className="ep-profile-close-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-white/85 hover:text-white cursor-pointer"
              >
                <AppMoreHorizontalIcon size={13} />
              </button>
            </GlassHoverTip>
          ) : (
            <button
              type="button"
              onClick={() => setManageOpen(false)}
              className="ep-profile-close-btn ep-press pointer-events-auto h-7 ps-2 pe-2.5 rounded-full inline-flex items-center gap-1 text-[11.5px] font-medium text-white/90 hover:text-white cursor-pointer"
            >
              <AppChevronIcon size={12} className="rotate-180 rtl:rotate-0 shrink-0" />
              <span>{isAr ? "رجوع" : "Back"}</span>
            </button>
          )}

          <GlassHoverTip label={isAr ? "إغلاق" : "Close"} detail="Esc" className="inline-flex pointer-events-auto">
            <button
              type="button"
              onClick={onClose}
              aria-label={isAr ? "إغلاق البطاقة" : "Close profile card"}
              className="ep-profile-close-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-white/85 hover:text-white cursor-pointer"
            >
              <AppCloseIcon size={12} />
            </button>
          </GlassHoverTip>
        </div>

        <div className="relative z-10 flex-1 min-h-0 overflow-y-auto overflow-x-hidden ep-menu-scroll ep-profile-scroll">
        <div className="relative px-5 pt-[54px] pb-5 overflow-hidden">
        {/* Seamless illustrated character poster scrolls cleanly with the hero */}
        <div aria-hidden="true" className="ep-profile-poster ep-profile-poster-backdrop h-[214px]">
          <ProfilePosterArt avatarId={avatarId} />
        </div>
        <div className="relative z-10">
        {(() => {
          const inActiveRoom = Boolean(screen === "room" && roomCode.trim());
          const canMessage = activeChatPeerId !== friend.watcherId;
          const canKnock = Boolean(friend.online && friend.inRoom);
          const tickets = getTicketsWithFriend(friend.username).slice(0, 2);
          const hasWatchStats = Boolean(watchStats && watchStats.totalSeconds >= 60);
          const titlesCount = Math.max(watchStats?.recentTitleKeys.length ?? 0, tickets.length);
          const displayName = prefs.nickname?.trim() || friend.username;
          const statusLabel = friend.customStatus
            ? friend.customStatus
            : friend.online
              ? friend.inRoom && friend.mediaLabel
                ? isAr
                  ? `يشاهد ${friend.mediaLabel}`
                  : `Watching ${friend.mediaLabel}`
                : friend.availability === "dnd"
                  ? isAr
                    ? "عدم الإزعاج"
                    : "Do Not Disturb"
                  : isAr
                    ? "متصل"
                    : "Online"
              : isAr
                ? "غير متصل"
                : "Offline";
          const statusDotClass = friend.online
            ? friend.inRoom
              ? "bg-accent-bright"
              : friend.availability === "dnd"
                ? "bg-warn"
                : "bg-ok"
            : "bg-white/30";

          const handleSaveNick = () => {
            setFriendPref(friend.watcherId, { nickname: nickInput.trim() });
            setSavedNick(true);
            setEditingNick(false);
            if (nickTimerRef.current !== null) window.clearTimeout(nickTimerRef.current);
            nickTimerRef.current = window.setTimeout(() => {
              nickTimerRef.current = null;
              setSavedNick(false);
            }, 1400);
          };

          if (manageOpen) {
            return (
              <div key="friend-manage" className="ep-profile-content-swap pt-2 space-y-3.5">
                {/* Compact friend identity header */}
                <div className="flex items-center gap-2.5 pb-1">
                  <div className="ep-profile-avatar-halo shrink-0">
                    <ProfileAvatar avatarId={avatarId} size={36} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div dir="auto" className="text-[14px] font-semibold text-white truncate rtl:text-right">
                      {displayName}
                    </div>
                    <div className="text-[11px] text-white/45 truncate">
                      {isAr ? "خيارات الصديق" : "Friend options"}
                    </div>
                  </div>
                </div>

                {/* Custom Nickname */}
                <div className="space-y-1.5">
                  <div className="px-0.5 text-[11px] font-medium text-white/50">
                    {isAr ? "اللقب المخصص" : "Custom Nickname"}
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSaveNick();
                    }}
                    className="ep-profile-inline-field rounded-xl px-3 h-9.5 flex items-center gap-2"
                  >
                    <input
                      dir={dir}
                      type="text"
                      value={nickInput}
                      maxLength={32}
                      onChange={(e) => setNickInput(e.target.value)}
                      placeholder={friend.username}
                      aria-label={isAr ? "اللقب المخصص" : "Custom Nickname"}
                      className="flex-1 min-w-0 bg-transparent text-[12.5px] text-white text-start placeholder:text-white/35 focus:outline-none"
                    />
                    {currentSavedNick.trim().length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setNickInput("");
                          setFriendPref(friend.watcherId, { nickname: "" });
                        }}
                        className="ep-press px-2 py-0.5 rounded-full text-[11px] text-white/50 hover:text-white hover:bg-white/[0.08] cursor-pointer shrink-0"
                      >
                        {isAr ? "مسح" : "Clear"}
                      </button>
                    )}
                    {nickInput.trim() !== currentSavedNick.trim() && (
                      <button
                        type="submit"
                        className="ep-press px-2.5 py-0.5 rounded-full bg-white/[0.12] hover:bg-white/[0.18] text-[11px] font-medium text-white cursor-pointer shrink-0"
                      >
                        {isAr ? "حفظ" : "Save"}
                      </button>
                    )}
                  </form>
                </div>

                {/* Preferences Switches */}
                <div className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => setFriendPref(friend.watcherId, { closeFriend: !prefs.closeFriend })}
                    className="ep-menu-row ep-press w-full px-2.5 py-1.5 flex items-center justify-between gap-3 text-start cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <AppCloseFriendStarIcon
                        size={15}
                        tone={prefs.closeFriend ? "self" : "outline"}
                        className="shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-white/95 truncate">
                          {isAr ? "صديق مقرّب" : "Close Friend"}
                        </div>
                        <div className="text-[10.5px] text-white/45 truncate">
                          {isAr ? "أولوية الإشعارات والغرف" : "Priority alerts & rooms"}
                        </div>
                      </div>
                    </div>
                    <GlassSwitchTrack checked={Boolean(prefs.closeFriend)} />
                  </button>

                  <button
                    type="button"
                    onClick={() => setFriendPref(friend.watcherId, { pinned: !prefs.pinned })}
                    className="ep-menu-row ep-press w-full px-2.5 py-1.5 flex items-center justify-between gap-3 text-start cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <AppPinIcon size={14} pinned={Boolean(prefs.pinned)} className="text-white/70 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-white/95 truncate">
                          {isAr ? "تثبيت في الأعلى" : "Pin to top"}
                        </div>
                        <div className="text-[10.5px] text-white/45 truncate">
                          {isAr ? "يبقى في أعلى قائمة الأصدقاء" : "Keep at top of Friends list"}
                        </div>
                      </div>
                    </div>
                    <GlassSwitchTrack checked={Boolean(prefs.pinned)} />
                  </button>

                  <button
                    type="button"
                    onClick={() => setFriendPref(friend.watcherId, { muted: !prefs.muted })}
                    className="ep-menu-row ep-press w-full px-2.5 py-1.5 flex items-center justify-between gap-3 text-start cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <AppMuteFriendIcon size={14} muted={Boolean(prefs.muted)} className="text-white/70 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-white/95 truncate">
                          {isAr ? "كتم الإشعارات" : "Mute notifications"}
                        </div>
                        <div className="text-[10.5px] text-white/45 truncate">
                          {isAr ? "إخفاء تنبيهات الرسائل" : "Silence message popups"}
                        </div>
                      </div>
                    </div>
                    <GlassSwitchTrack checked={Boolean(prefs.muted)} />
                  </button>
                </div>

                {/* Collapsible E2EE Safety Number verification */}
                <div>
                  <button
                    type="button"
                    onClick={() => setSafetyOpen((v) => !v)}
                    className="ep-menu-row ep-press w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-start text-[12px] font-medium text-white/75 hover:text-white cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2.5 min-w-0">
                      <AppSafetyFingerprintIcon size={14} className="text-white/55 shrink-0" />
                      <span className="truncate">
                        {isAr ? "التحقق من رمز الأمان" : "Verify safety number"}
                      </span>
                    </span>
                    <AppChevronIcon
                      size={11}
                      className={`text-white/45 shrink-0 transition-transform duration-150 ${
                        safetyOpen ? "rotate-90" : "rtl:rotate-180"
                      }`}
                    />
                  </button>
                  <AnimatedCollapse open={safetyOpen}>
                    <div className="mt-1.5 px-3 py-2.5 rounded-xl bg-white/[0.04] text-center">
                      <div
                        dir="ltr"
                        className="font-mono text-[11px] tracking-[0.14em] text-white/80 leading-relaxed select-all"
                      >
                        {safetyNumber || (isAr ? "جارٍ الحساب…" : "Computing…")}
                      </div>
                    </div>
                  </AnimatedCollapse>
                </div>

                {/* Chat & Friendship Actions */}
                <div className="pt-0.5 space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      void requestConfirm({
                        title: isAr ? "مسح سجل الدردشة" : "Clear chat history",
                        message: isAr
                          ? `هل تريد مسح سجل الدردشة مع ${friend.username}؟ لا يمكن التراجع عن هذا الإجراء.`
                          : `Clear your chat history with ${friend.username}? This cannot be undone.`,
                        confirmLabel: isAr ? "مسح" : "Clear",
                        cancelLabel: isAr ? "إلغاء" : "Cancel",
                        tone: "danger",
                      }).then((ok) => {
                        if (!ok) return;
                        clearFriendChat(friend.watcherId);
                        pushNote("info", isAr ? "تم مسح سجل الدردشة" : "Chat history cleared");
                      });
                    }}
                    className="ep-menu-row ep-press w-full px-2.5 py-2 flex items-center gap-2.5 text-start text-[12.5px] font-medium text-white/80 hover:text-white cursor-pointer"
                  >
                    <AppTrashIcon size={14} className="text-white/55 shrink-0" />
                    <span>{isAr ? "مسح سجل الدردشة" : "Clear chat history"}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      void requestConfirm({
                        title: isAr ? "إزالة من الأصدقاء" : "Remove friend",
                        message: isAr
                          ? `هل تريد إزالة ${friend.username} من قائمة الأصدقاء؟`
                          : `Remove ${friend.username} from your friends list?`,
                        confirmLabel: isAr ? "إزالة" : "Remove",
                        cancelLabel: isAr ? "إلغاء" : "Cancel",
                        tone: "danger",
                      }).then((ok) => {
                        if (!ok) return;
                        void removeOrBlockFriend(friend.watcherId, false);
                        onClose();
                      });
                    }}
                    className="ep-menu-row ep-press w-full px-2.5 py-2 flex items-center gap-2.5 text-start text-[12.5px] font-medium text-warn/90 hover:text-warn cursor-pointer"
                  >
                    <AppUserRemoveIcon size={14} className="shrink-0" />
                    <span>{isAr ? "إزالة من الأصدقاء" : "Remove friend"}</span>
                  </button>

                  <button
                    type="button"
                    data-danger="true"
                    onClick={() => {
                      void requestConfirm({
                        title: isAr ? "حظر المستخدم" : "Block user",
                        message: isAr
                          ? `هل تريد حظر ${friend.username} وإزالته من الأصدقاء؟`
                          : `Block ${friend.username} and remove them from your friends?`,
                        confirmLabel: isAr ? "حظر" : "Block",
                        cancelLabel: isAr ? "إلغاء" : "Cancel",
                        tone: "danger",
                      }).then((ok) => {
                        if (!ok) return;
                        void removeOrBlockFriend(friend.watcherId, true);
                        onClose();
                      });
                    }}
                    className="ep-menu-row ep-press w-full px-2.5 py-2 flex items-center gap-2.5 text-start text-[12.5px] font-medium text-bad/90 hover:text-bad cursor-pointer"
                  >
                    <AppShieldBlockIcon size={14} className="shrink-0" />
                    <span>{isAr ? "حظر المستخدم" : "Block user"}</span>
                  </button>
                </div>
              </div>
            );
          }

          return (
            <div key="friend-main" className="ep-profile-content-swap">
              {/* Serene Centered Profile Hero */}
              <div className="pt-0 flex flex-col items-center text-center">
                <div className="relative">
                  <div className="ep-profile-avatar-halo">
                    <ProfileAvatar avatarId={avatarId} size={82} />
                  </div>
                  {friend.online && (
                    <span
                      aria-hidden="true"
                      className={`absolute bottom-1 end-1 h-4 w-4 rounded-full ring-[3px] ring-[#0f0d18] ${statusDotClass}`}
                    />
                  )}
                </div>

                {/* Display Name + Inline Rename */}
                <div className="mt-3 w-full flex flex-col items-center gap-1">
                  {editingNick ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleSaveNick();
                      }}
                      className="ep-profile-inline-field w-full rounded-xl px-3 h-9 flex items-center gap-2"
                    >
                      <input
                        dir="auto"
                        autoFocus
                        type="text"
                        value={nickInput}
                        maxLength={32}
                        onChange={(e) => setNickInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            setNickInput(currentSavedNick);
                            setEditingNick(false);
                          }
                        }}
                        placeholder={friend.username}
                        aria-label={isAr ? "اللقب" : "Nickname"}
                        className="flex-1 min-w-0 bg-transparent text-[13px] font-medium text-white placeholder:text-white/35 focus:outline-none rtl:text-right"
                      />
                      <button
                        type="submit"
                        className="ep-press px-2.5 py-0.5 rounded-full bg-white/[0.12] hover:bg-white/[0.18] text-[11px] font-medium text-white cursor-pointer shrink-0"
                      >
                        {isAr ? "حفظ" : "Save"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setNickInput(currentSavedNick);
                          setEditingNick(false);
                        }}
                        aria-label={isAr ? "إلغاء" : "Cancel"}
                        className="ep-bar-icon-btn h-6 w-6 rounded-full inline-flex items-center justify-center text-white/55 hover:text-white cursor-pointer shrink-0"
                      >
                        <AppCloseIcon size={10} />
                      </button>
                    </form>
                  ) : (
                    <div className="w-full flex items-center justify-center min-w-0 px-4">
                      <button
                        type="button"
                        dir={/[\u0600-\u06FF]/.test(displayName) ? "rtl" : "ltr"}
                        onClick={() => {
                          setNickInput(currentSavedNick);
                          setEditingNick(true);
                        }}
                        className="group/fnick ep-press relative inline-flex items-center justify-center gap-1 min-w-0 max-w-[260px] px-2 py-0.5 rounded-xl hover:bg-white/[0.05] cursor-pointer"
                      >
                        <h3
                          dir="auto"
                          className="font-display text-[20px] font-bold tracking-[-0.02em] text-white truncate"
                        >
                          {displayName}
                        </h3>
                        <VerifiedBadge watcherId={friend.watcherId} username={friend.username} size="sm" />
                        <AppEditIcon size={12} className="absolute -end-4 top-1/2 -translate-y-1/2 text-white/40 opacity-40 group-hover/fnick:opacity-100 shrink-0 pointer-events-none" />
                      </button>
                      {savedNick && (
                        <span className="ms-6 text-[11px] font-medium text-ok shrink-0">
                          {isAr ? "تم" : "Saved"}
                        </span>
                      )}
                    </div>
                  )}

                  {prefs.nickname?.trim() && !editingNick && (
                    <div dir="auto" className="text-[11.5px] text-white/45 truncate max-w-full">
                      {friend.username}
                    </div>
                  )}

                  <div className="flex items-center justify-center gap-1.5 min-w-0 max-w-full text-[12px]">
                    <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full shrink-0 ${statusDotClass}`} />
                    <p
                      dir="auto"
                      className={`truncate max-w-full ${
                        friend.online && friend.inRoom && friend.mediaLabel && !friend.customStatus
                          ? "text-accent-soft/95 font-medium"
                          : "text-white/60"
                      }`}
                    >
                      {statusLabel}
                    </p>
                  </div>

                  {friend.peerMarkedCloseFriend && (
                    <div className="pt-0.5 inline-flex items-center gap-1.5 text-[11.5px] font-medium text-emerald-300">
                      <AppCloseFriendStarIcon
                        size={13}
                        tone={friend.isCloseFriend || prefs.closeFriend ? "mutual" : "peer"}
                        className="shrink-0 drop-shadow-[0_0_6px_rgba(16,185,129,0.45)]"
                      />
                      <span>
                        {friend.isCloseFriend || prefs.closeFriend
                          ? isAr
                            ? "مقرّبون متبادلون"
                            : "Mutual Close Friends"
                          : isAr
                            ? "أضافك إلى المقربين"
                            : "Added you to Close Friends"}
                      </span>
                    </div>
                  )}

                  {hasMatchingFile && (
                    <div className="pt-0.5 inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ok/90">
                      <AppCheckIcon size={12} className="shrink-0" />
                      <span>{isAr ? "هذا الفيديو جاهز على جهازك" : "You have this file ready locally"}</span>
                    </div>
                  )}

                  {friend.formerlyKnownAs && (
                    <p className="text-[11px] text-white/40 truncate max-w-full">
                      {isAr ? `سابقاً ${friend.formerlyKnownAs}` : `Formerly ${friend.formerlyKnownAs}`}
                    </p>
                  )}
                </div>
              </div>

              {/* Symmetrical iOS 26 / Telegram Vertical Icon-Above-Label Glass Action Tiles */}
              {(() => {
                const hasPrimary = canKnock || inActiveRoom || canMessage;
                const hasSecondaryChat = canMessage && (canKnock || inActiveRoom);
                const includePin = !hasPrimary || !hasSecondaryChat;
                const tileCount =
                  (hasPrimary ? 1 : 0) +
                  (hasSecondaryChat ? 1 : 0) +
                  1 + // Close
                  (includePin ? 1 : 0) +
                  1; // Mute
                const gridColsClass =
                  tileCount >= 4 ? "grid-cols-4" : "grid-cols-3";

                return (
                  <div className={`mt-4 grid ${gridColsClass} gap-2`}>
                    {canKnock ? (
                      <GlassHoverTip
                        label={
                          knockSent
                            ? isAr ? "تم إرسال طلب الانضمام" : "Join request sent"
                            : isAr ? "طلب الانضمام للغرفة" : "Ask to join room"
                        }
                        className="flex w-full"
                      >
                        <button
                          type="button"
                          disabled={knockSent}
                          onClick={() => {
                            if (sendKnock(friend.watcherId)) {
                              setKnockSent(true);
                              pushNote(
                                "success",
                                isAr ? `تم إرسال طلب انضمام إلى ${displayName}` : `Sent join request to ${displayName}`,
                              );
                            }
                          }}
                          className="ep-profile-tile-primary ep-press w-full h-[56px] rounded-[16px] flex flex-col items-center justify-center gap-1.5 px-1.5 text-white cursor-pointer disabled:opacity-65"
                        >
                          <AppHandWaveKnockIcon size={19} className="shrink-0" />
                          <span className="text-[11px] font-medium leading-none whitespace-nowrap">
                            {knockSent ? (isAr ? "تم الطلب" : "Sent") : (isAr ? "انضمام" : "Join")}
                          </span>
                        </button>
                      </GlassHoverTip>
                    ) : inActiveRoom ? (
                      <button
                        type="button"
                        onClick={() => {
                          void sendPartyInviteInDm(friend.watcherId);
                          onClose();
                        }}
                        className="ep-profile-tile-primary ep-press w-full h-[56px] rounded-[16px] flex flex-col items-center justify-center gap-1.5 px-1.5 text-white cursor-pointer"
                      >
                        <AppWatchInviteTicketIcon size={19} className="shrink-0" />
                        <span className="text-[11px] font-medium leading-none whitespace-nowrap">
                          {isAr ? "دعوة" : "Invite"}
                        </span>
                      </button>
                    ) : canMessage ? (
                      <button
                        type="button"
                        onClick={() => {
                          openChat(friend.watcherId);
                          onClose();
                        }}
                        className="ep-profile-tile-primary ep-press w-full h-[56px] rounded-[16px] flex flex-col items-center justify-center gap-1.5 px-1.5 text-white cursor-pointer"
                      >
                        <PlayerChatIcon size={18} className="shrink-0" />
                        <span className="text-[11px] font-medium leading-none whitespace-nowrap">
                          {isAr ? "مراسلة" : "Message"}
                        </span>
                      </button>
                    ) : null}

                    {hasSecondaryChat && (
                      <button
                        type="button"
                        onClick={() => {
                          openChat(friend.watcherId);
                          onClose();
                        }}
                        className="ep-profile-tile ep-press w-full h-[56px] rounded-[16px] flex flex-col items-center justify-center gap-1.5 px-1.5 text-white/85 hover:text-white cursor-pointer"
                      >
                        <PlayerChatIcon size={18} className="shrink-0" />
                        <span className="text-[11px] font-medium leading-none whitespace-nowrap">
                          {isAr ? "مراسلة" : "Message"}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      data-tone="amber"
                      data-active={prefs.closeFriend ? "true" : undefined}
                      aria-pressed={Boolean(prefs.closeFriend)}
                      onClick={() => setFriendPref(friend.watcherId, { closeFriend: !prefs.closeFriend })}
                      className={`ep-profile-tile ep-press w-full h-[56px] rounded-[16px] flex flex-col items-center justify-center gap-1.5 px-1.5 cursor-pointer ${
                        prefs.closeFriend ? "text-amber-200" : "text-white/80 hover:text-white"
                      }`}
                    >
                      <AppCloseFriendStarIcon
                        size={19}
                        tone={prefs.closeFriend ? "self" : "outline"}
                        className="shrink-0"
                      />
                      <span className="text-[11px] font-medium leading-none whitespace-nowrap">
                        {isAr ? "مقرّب" : "Close"}
                      </span>
                    </button>

                    {includePin && (
                      <button
                        type="button"
                        data-active={prefs.pinned ? "true" : undefined}
                        aria-pressed={Boolean(prefs.pinned)}
                        onClick={() => setFriendPref(friend.watcherId, { pinned: !prefs.pinned })}
                        className={`ep-profile-tile ep-press w-full h-[56px] rounded-[16px] flex flex-col items-center justify-center gap-1.5 px-1.5 cursor-pointer ${
                          prefs.pinned ? "text-white" : "text-white/80 hover:text-white"
                        }`}
                      >
                        <AppPinIcon size={18} pinned={Boolean(prefs.pinned)} className="shrink-0" />
                        <span className="text-[11px] font-medium leading-none whitespace-nowrap">
                          {prefs.pinned ? (isAr ? "مثبّت" : "Pinned") : (isAr ? "تثبيت" : "Pin")}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      data-active={prefs.muted ? "true" : undefined}
                      aria-pressed={Boolean(prefs.muted)}
                      onClick={() => setFriendPref(friend.watcherId, { muted: !prefs.muted })}
                      className={`ep-profile-tile ep-press w-full h-[56px] rounded-[16px] flex flex-col items-center justify-center gap-1.5 px-1.5 cursor-pointer ${
                        prefs.muted ? "text-white" : "text-white/80 hover:text-white"
                      }`}
                    >
                      <AppMuteFriendIcon size={19} muted={Boolean(prefs.muted)} className="shrink-0" />
                      <span className="text-[11px] font-medium leading-none whitespace-nowrap">
                        {prefs.muted ? (isAr ? "مكتوم" : "Muted") : (isAr ? "كتم" : "Mute")}
                      </span>
                    </button>
                  </div>
                );
              })()}

              {/* ONE Unified Grouped Liquid Glass Details Sheet */}
              <div className="mt-4 ep-profile-ledger overflow-hidden">
                {hasWatchStats && watchStats && (
                  <>
                    <div className="px-3.5 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-semibold text-white/95 truncate">
                          {getWatchTogetherMilestone(watchStats.totalSeconds).label}
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-white/50 truncate">
                          <span dir="ltr" className="num font-medium text-white/80">
                            {formatWatchTogetherDuration(watchStats.totalSeconds)}
                          </span>
                          {" · "}
                          {isAr ? `${watchStats.sessionsCount} جلسات` : `${watchStats.sessionsCount} sessions`}
                          {titlesCount > 0
                            ? ` · ${isAr ? `${titlesCount} أعمال` : `${titlesCount} titles`}`
                            : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={sharedStats}
                        onClick={() => {
                          void sendWatchTogetherCardInDm(friend.watcherId).then((ok) => {
                            if (ok) {
                              setSharedStats(true);
                              pushNote(
                                "success",
                                isAr ? "تمت مشاركة بطاقة المشاهدة في الدردشة" : "Shared watch stats card in chat",
                              );
                            }
                          });
                        }}
                        className="ep-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium text-white/65 hover:text-white hover:bg-white/[0.07] cursor-pointer disabled:opacity-60 shrink-0"
                      >
                        {sharedStats ? (
                          <AppCheckIcon size={11} className="text-ok shrink-0" />
                        ) : (
                          <PlayerSendIcon size={11} className="shrink-0 rtl:-scale-x-100" />
                        )}
                        <span>{sharedStats ? (isAr ? "تم" : "Sent") : (isAr ? "مشاركة" : "Share")}</span>
                      </button>
                    </div>
                    <div aria-hidden="true" className="h-px bg-white/[0.06] mx-3.5" />
                  </>
                )}

                <div className="px-3.5 py-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-white/45">
                      {isAr ? "قائمة المشاهدة المشتركة" : "Shared Watchlist"}
                    </span>
                    {watchlist.length > 0 && (
                      <span className="text-[11px] text-white/35 num">{watchlist.length}</span>
                    )}
                  </div>

                  {watchlist.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {watchlist.map((title) => (
                        <span
                          key={title}
                          className="ep-profile-chip inline-flex items-center gap-1.5 ps-2.5 pe-1.5 py-1 rounded-full text-[11.5px] text-white/90"
                        >
                          <span dir="auto" className="truncate max-w-[200px]">{title}</span>
                          <button
                            type="button"
                            onClick={() => removeSharedWatchlistItem(friend.watcherId, title)}
                            className="h-4 w-4 rounded-full inline-flex items-center justify-center text-white/45 hover:text-bad hover:bg-white/[0.08] cursor-pointer transition-colors"
                            aria-label={isAr ? `إزالة ${title}` : `Remove ${title}`}
                          >
                            <AppCloseIcon size={8} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!watchlistInput.trim()) return;
                      addSharedWatchlistItem(friend.watcherId, watchlistInput.trim());
                      setWatchlistInput("");
                    }}
                    className="flex items-center gap-2.5 h-7"
                  >
                    <AppWatchlistFilmIcon size={14} className="text-white/40 shrink-0" />
                    <input
                      dir={dir}
                      type="text"
                      value={watchlistInput}
                      maxLength={48}
                      onChange={(e) => setWatchlistInput(e.target.value)}
                      placeholder={isAr ? "أضف عملاً للقائمة المشتركة…" : "Add to shared watchlist…"}
                      className="flex-1 min-w-0 bg-transparent text-[12.5px] text-white text-start placeholder:text-white/35 focus:outline-none"
                    />
                    {watchlistInput.trim().length > 0 && (
                      <button
                        type="submit"
                        className="ep-press px-2.5 py-0.5 rounded-full bg-white/[0.12] hover:bg-white/[0.18] text-white text-[11px] font-medium cursor-pointer shrink-0"
                      >
                        {isAr ? "إضافة" : "Add"}
                      </button>
                    )}
                  </form>
                </div>
              </div>

              {/* Shared Cinema Ticket Memories */}
              {tickets.length > 0 && (
                <div className="mt-4 space-y-2">
                  <div className="px-0.5 flex items-center justify-between">
                    <span className="text-[11px] font-medium text-white/50">
                      {isAr ? "ذكريات المشاهدة معاً" : "Cinema Tickets Together"}
                    </span>
                    <span className="text-[11px] text-white/35 num">{tickets.length}</span>
                  </div>
                  <div className="space-y-2">
                    {tickets.map((t) => (
                      <CinemaTicketCard key={t.id} ticket={t} />
                    ))}
                  </div>
                </div>
              )}

              {/* Whisper-quiet E2EE notice */}
              <div className="mt-4 pt-1 flex items-center justify-center gap-1.5 text-[11px] text-white/35">
                <AppE2eeShieldLockIcon size={12} className="text-white/35 shrink-0" />
                <span>
                  {isAr ? "المحادثات مشفّرة بالكامل" : "Messages are end-to-end encrypted"}
                </span>
              </div>
            </div>
          );
        })()}
        </div>
        </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function RealScannableQrSvg({ value }: { value: string }) {
  const matrix = useMemo(() => encodeQrMatrix(value), [value]);
  return (
    <div className="rounded-2xl bg-white p-3 shadow-[0_8px_28px_rgba(0,0,0,0.45)]">
      <AppQrMatrixSvg matrix={matrix} sizePx={152} />
    </div>
  );
}

export function MyQrShareModal({
  handle,
  open,
  onClose,
}: {
  handle: string;
  open: boolean;
  onClose: () => void;
}) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const { mounted, exiting } = useAnimatedPresence(open && Boolean(handle), 200);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(mounted, dialogRef);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCard, setCopiedCard] = useState(false);
  const linkTimerRef = useRef<number | null>(null);
  const cardTimerRef = useRef<number | null>(null);
  const pushNote = useNotificationStore((s) => s.push);
  const myAvatarId = useAppStore((s) => s.avatarId);

  useEffect(() => {
    return () => {
      if (linkTimerRef.current !== null) window.clearTimeout(linkTimerRef.current);
      if (cardTimerRef.current !== null) window.clearTimeout(cardTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!mounted || !handle || typeof document === "undefined") return null;
  const deepLink = buildFriendDeepLink(handle);
  const qrPosterStyle = avatarPosterCssVars(resolveAvatarPosterPalette(myAvatarId)) as CSSProperties;

  const handleCopyVipPng = async () => {
    try {
      const matrix = encodeQrMatrix(deepLink || handle);
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 600;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const grad = ctx.createLinearGradient(0, 0, 480, 600);
      grad.addColorStop(0, "#120e22");
      grad.addColorStop(0.55, "#1d1438");
      grad.addColorStop(1, "#0d0b18");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 480, 600);

      ctx.strokeStyle = "rgba(167, 139, 250, 0.45)";
      ctx.lineWidth = 3;
      ctx.strokeRect(18, 18, 444, 564);

      ctx.fillStyle = "#c4b5fd";
      ctx.font = "bold 16px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("EPILOD PARTY · VIP CINEMA PASS", 240, 64);

      const qrBox = 240;
      const qrX = (480 - qrBox) / 2;
      const qrY = 104;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(qrX - 16, qrY - 16, qrBox + 32, qrBox + 32);

      const cell = qrBox / matrix.length;
      ctx.fillStyle = "#0c0a14";
      for (let r = 0; r < matrix.length; r += 1) {
        for (let c = 0; c < matrix.length; c += 1) {
          if (matrix[r][c]) {
            ctx.fillRect(qrX + c * cell, qrY + r * cell, Math.ceil(cell), Math.ceil(cell));
          }
        }
      }

      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 26px sans-serif";
      ctx.fillText(handle, 240, 424);
      ctx.fillStyle = "rgba(255,255,255,0.65)";
      ctx.font = "14px monospace";
      ctx.fillText(deepLink, 240, 460);

      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (blob && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        setCopiedCard(true);
        if (cardTimerRef.current !== null) window.clearTimeout(cardTimerRef.current);
        cardTimerRef.current = window.setTimeout(() => {
          cardTimerRef.current = null;
          setCopiedCard(false);
        }, 1800);
      } else {
        pushNote(
          "warn",
          isAr
            ? "تعذّر نسخ صورة البطاقة — جرّب نسخ الرابط."
            : "Could not copy PNG card — try Copy Link instead.",
        );
      }
    } catch {
      pushNote(
        "warn",
        isAr
          ? "تعذّر نسخ صورة البطاقة — جرّب نسخ الرابط."
          : "Could not copy PNG card — try Copy Link instead.",
      );
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[109] flex items-center justify-center p-4">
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
        aria-label={isAr ? "بطاقة الصديق VIP" : "Holographic VIP Friend Pass"}
        onPointerDown={(e) => e.stopPropagation()}
        style={qrPosterStyle}
        className={`ep-glass-sheet ep-profile-sheet-aura relative z-10 w-full max-w-[348px] rounded-[28px] flex flex-col items-center text-center shadow-2xl border border-white/[0.16] overflow-hidden ${
          exiting ? "ep-popover-bloom-out pointer-events-none" : "ep-popover-bloom"
        }`}
      >
        <div aria-hidden="true" className="ep-profile-poster ep-profile-poster-backdrop ep-profile-poster-compact h-[88px]">
          <ProfilePosterArt avatarId={myAvatarId} compact />
        </div>
        <GlassHoverTip label={isAr ? "إغلاق" : "Close"} detail="Esc" className="absolute end-3.5 top-3.5 z-20 inline-flex">
          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? "إغلاق البطاقة" : "Close QR pass"}
            className="ep-profile-close-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-white/85 hover:text-white cursor-pointer"
          >
            <AppCloseIcon size={11} />
          </button>
        </GlassHoverTip>
        <div className="relative mt-9 z-10">
          <div className="ep-profile-avatar-halo">
            <ProfileAvatar avatarId={myAvatarId} size={52} />
          </div>
        </div>
        <div className="px-5 pt-2.5 pb-5 w-full flex flex-col items-center gap-3.5">
        <div className="relative flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-accent-bright">
          <AppQrCodeCrystalIcon size={14} className="text-accent-bright" />
          <span>{isAr ? "بطاقة الصديق VIP" : "VIP Cinema Pass"}</span>
        </div>
        <RealScannableQrSvg value={deepLink || handle} />
        <div className="relative">
          <div dir="ltr" className="text-base font-bold text-white tracking-tight">{handle}</div>
          <div dir="ltr" className="text-[10.5px] text-white/55 mt-0.5 break-all">{deepLink}</div>
        </div>
        <div className="relative flex items-center gap-2 w-full">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(deepLink)
                .then(() => {
                  setCopiedLink(true);
                  if (linkTimerRef.current !== null) window.clearTimeout(linkTimerRef.current);
                  linkTimerRef.current = window.setTimeout(() => {
                    linkTimerRef.current = null;
                    setCopiedLink(false);
                  }, 1600);
                })
                .catch(() => {
                  pushNote("warn", isAr ? "تعذّر نسخ الرابط." : "Could not copy link.");
                });
            }}
            className="ep-glass-primary-pill ep-press flex-1 h-8 rounded-full text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <AppFriendLinkIcon size={12} />
            <span>
              {copiedLink
                ? isAr
                  ? "تم النسخ!"
                  : "Copied!"
                : isAr
                  ? "نسخ الرابط"
                  : "Copy Link"}
            </span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopyVipPng()}
            className="ep-bar-pill ep-press h-8 px-3 rounded-full text-[11px] font-medium text-white/85 hover:text-white cursor-pointer whitespace-nowrap"
          >
            {copiedCard
              ? isAr
                ? "تم النسخ!"
                : "Copied PNG!"
              : isAr
                ? "نسخ البطاقة"
                : "Copy Card"}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="ep-bar-pill ep-press h-8 px-3 rounded-full text-[11px] text-secondary hover:text-white cursor-pointer whitespace-nowrap"
          >
            {isAr ? "إغلاق" : "Close"}
          </button>
        </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
