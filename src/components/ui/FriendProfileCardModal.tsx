import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { computeSafetyNumber } from "../../lib/dmCrypto";
import { buildFriendDeepLink } from "../../lib/inviteLinks";
import { initWatcherIdentity } from "../../lib/presence";
import { parseEpisodeCode } from "../../lib/playlist";
import { encodeQrMatrix } from "../../lib/qrEncoder";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { getTicketsWithFriend } from "../../lib/cinemaTickets";
import { CinemaTicketCard } from "./CinemaTicketCard";
import { useAppStore } from "../../store/useAppStore";
import { useNotificationStore } from "../../store/useNotificationStore";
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
  AppFriendLinkIcon,
  AppMuteFriendIcon,
  AppQrCodeCrystalIcon,
  AppQrMatrixSvg,
  AppSafetyFingerprintIcon,
  AppWatchInviteTicketIcon,
  AppWatchlistFilmIcon,
} from "./AppIcons";
import {
  ProfileAvatar,
  resolveAvatarAccentRgb,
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

  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const screen = useAppStore((s) => s.screen);
  const roomCode = useAppStore((s) => s.roomCode);

  const { mounted, exiting } = useAnimatedPresence(open && Boolean(friend), 200);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(Boolean(open && friend && !exiting), dialogRef);
  const [nickInput, setNickInput] = useState(
    friend ? friendPrefsByPeer[friend.watcherId]?.nickname || "" : "",
  );
  const [watchlistInput, setWatchlistInput] = useState("");
  const [savedNick, setSavedNick] = useState(false);
  const [safetyNumber, setSafetyNumber] = useState("");
  const [safetyOpen, setSafetyOpen] = useState(false);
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
    setSafetyOpen(false);
    setSavedNick(false);
  }, [open, friend?.watcherId]);

  useEffect(() => {
    if (!open || !friend?.watcherId) return;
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
  }, [open, friend?.watcherId, friend?.pubkey]);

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
  const accentRgb = resolveAvatarAccentRgb(avatarId);
  const currentSavedNick = prefs.nickname || "";
  const nickDirty = nickInput.trim() !== currentSavedNick.trim();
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
        onPointerDown={(e) => e.stopPropagation()}
        style={
          {
            "--profile-accent-rgb": accentRgb,
          } as CSSProperties
        }
        className={`ep-glass-sheet ${
          exiting ? "ep-popover-bloom-out pointer-events-none" : "ep-popover-bloom"
        } relative z-10 w-full max-w-[360px] max-h-[calc(100vh-2rem)] flex flex-col rounded-[28px] shadow-2xl overflow-hidden`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-12 -top-10 h-20 rounded-full opacity-25 blur-2xl"
          style={{ backgroundColor: "rgb(var(--profile-accent-rgb))" }}
        />
        <GlassHoverTip label={isAr ? "إغلاق" : "Close"} detail="Esc" className="absolute end-4 top-4 z-10 inline-flex">
          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? "إغلاق البطاقة" : "Close profile card"}
            className="ep-bar-icon-btn h-7 w-7 rounded-full bg-white/[0.05] hover:bg-white/[0.11] flex items-center justify-center text-secondary hover:text-white cursor-pointer"
          >
            <AppCloseIcon size={11} />
          </button>
        </GlassHoverTip>

        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden ep-menu-scroll p-5">
        {/* Centered Profile Hero */}
        <div className="flex flex-col items-center text-center pt-1">
          <div className="relative">
            <div
              aria-hidden="true"
              className="absolute -inset-2 rounded-full opacity-45 blur-md pointer-events-none"
              style={{
                backgroundColor: "rgba(var(--profile-accent-rgb), 0.55)",
              }}
            />
            <ProfileAvatar
              avatarId={avatarId}
              size={60}
              className="relative shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
            />
          </div>

          <div className="mt-3 flex items-center justify-center gap-1.5 min-w-0 max-w-full px-4">
            <h3
              dir="auto"
              className="font-display text-[17px] font-semibold tracking-tight text-white truncate"
            >
              {prefs.nickname?.trim() || friend.username}
            </h3>
            <VerifiedBadge watcherId={friend.watcherId} username={friend.username} size="sm" />
            {!friend.peerMarkedCloseFriend && (friend.isCloseFriend || prefs.closeFriend) && (
              <GlassHoverTip label={isAr ? "ضمن الأصدقاء المقربين" : "In your Close Friends"}>
                <AppCloseFriendStarIcon size={13} className="text-amber-300 shrink-0" />
              </GlassHoverTip>
            )}
          </div>
          {friend.peerMarkedCloseFriend && (
            <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
              <AppCloseFriendStarIcon size={10} className="text-emerald-300" />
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

          {friend.formerlyKnownAs && (
            <p className="text-[11px] text-white/45 truncate mt-0.5 max-w-full">
              {isAr ? `سابقاً ${friend.formerlyKnownAs}` : `Formerly ${friend.formerlyKnownAs}`}
            </p>
          )}

          <p dir="auto" className="text-[12px] text-secondary truncate mt-0.5 max-w-full">
            {friend.customStatus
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
                  : "Offline"}
          </p>

          {hasMatchingFile && (
            <div className="mt-2.5 rounded-full bg-ok/12 px-3 py-1 text-[11px] text-ok inline-flex items-center gap-1.5">
              <AppCheckIcon size={12} />
              <span>{isAr ? "هذا الفيديو جاهز على جهازك" : "You have this file ready locally"}</span>
            </div>
          )}

          {/* Sleek Quick Action Pills */}
          <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setFriendPref(friend.watcherId, { closeFriend: !prefs.closeFriend })}
              className={`ep-press h-8 px-3.5 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                prefs.closeFriend
                  ? "bg-amber-400/18 text-amber-200 shadow-[inset_0_1px_0_rgba(253,224,71,0.22)]"
                  : "ep-glass-liquid-pill text-white/85 hover:text-white"
              }`}
            >
              <AppCloseFriendStarIcon size={12} />
              <span>
                {prefs.closeFriend
                  ? (isAr ? "من المقربين" : "In Close Friends")
                  : (isAr ? "صديق مقرّب" : "Close Friend")}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setFriendPref(friend.watcherId, { muted: !prefs.muted })}
              className={`ep-press h-8 px-3.5 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                prefs.muted
                  ? "bg-white/[0.14] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.24)]"
                  : "ep-glass-liquid-pill text-white/85 hover:text-white"
              }`}
            >
              <AppMuteFriendIcon size={12} muted={Boolean(prefs.muted)} />
              <span>{prefs.muted ? (isAr ? "مكتوم" : "Muted") : (isAr ? "كتم" : "Mute")}</span>
            </button>

            {screen === "room" && roomCode.trim() && (
              <button
                type="button"
                onClick={() => {
                  void sendPartyInviteInDm(friend.watcherId);
                  onClose();
                }}
                className="ep-glass-accent-pill ep-press h-8 px-3.5 rounded-full text-[11.5px] font-medium text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <AppWatchInviteTicketIcon size={12} className="text-accent-soft" />
                <span>{isAr ? "دعوة" : "Invite"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Unboxed Borderless Controls */}
        <div className="mt-5 space-y-3">
          {/* Nickname inline capsule */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setFriendPref(friend.watcherId, { nickname: nickInput.trim() });
              setSavedNick(true);
              if (nickTimerRef.current !== null) window.clearTimeout(nickTimerRef.current);
              nickTimerRef.current = window.setTimeout(() => {
                nickTimerRef.current = null;
                setSavedNick(false);
              }, 1200);
            }}
            className="rounded-2xl bg-white/[0.045] focus-within:bg-white/[0.07] transition-colors px-3.5 h-9.5 flex items-center gap-2.5"
          >
            <span className="text-[11px] font-medium text-white/45 shrink-0">
              {isAr ? "اللقب" : "Nickname"}
            </span>
            <input
              type="text"
              value={nickInput}
              maxLength={32}
              onChange={(e) => setNickInput(e.target.value)}
              placeholder={friend.username}
              className="flex-1 min-w-0 bg-transparent text-[12.5px] text-white placeholder:text-white/30 focus:outline-none"
            />
            {(nickDirty || savedNick) && (
              <button
                type="submit"
                className={`ep-press px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer shrink-0 ${
                  savedNick
                    ? "bg-ok/15 text-ok"
                    : "bg-accent/25 hover:bg-accent/40 text-accent-soft hover:text-white"
                }`}
              >
                {savedNick ? (isAr ? "تم الحفظ" : "Saved") : (isAr ? "حفظ" : "Save")}
              </button>
            )}
          </form>

          {/* Shared Watchlist */}
          <div className="space-y-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!watchlistInput.trim()) return;
                addSharedWatchlistItem(friend.watcherId, watchlistInput.trim());
                setWatchlistInput("");
              }}
              className="rounded-2xl bg-white/[0.045] focus-within:bg-white/[0.07] transition-colors px-3.5 h-9.5 flex items-center gap-2.5"
            >
              <AppWatchlistFilmIcon size={13} className="text-accent-bright shrink-0" />
              <input
                type="text"
                value={watchlistInput}
                maxLength={48}
                onChange={(e) => setWatchlistInput(e.target.value)}
                placeholder={isAr ? "أضف إلى قائمة المشاهدة المشتركة…" : "Add to shared watchlist…"}
                className="flex-1 min-w-0 bg-transparent text-[12px] text-white placeholder:text-white/35 focus:outline-none"
              />
              {watchlistInput.trim().length > 0 && (
                <button
                  type="submit"
                  className="ep-press px-2.5 py-1 rounded-full bg-accent/25 hover:bg-accent/40 text-accent-soft hover:text-white text-[11px] font-medium cursor-pointer shrink-0"
                >
                  {isAr ? "إضافة" : "Add"}
                </button>
              )}
            </form>

            {watchlist.length > 0 && (
              <div className="flex flex-wrap gap-1.5 px-0.5">
                {watchlist.map((title) => (
                  <span
                    key={title}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.055] hover:bg-white/[0.08] transition-colors text-[11px] text-primary"
                  >
                    <span dir="auto" className="truncate max-w-[175px]">{title}</span>
                    <button
                      type="button"
                      onClick={() => removeSharedWatchlistItem(friend.watcherId, title)}
                      className="text-white/40 hover:text-bad cursor-pointer leading-none"
                      aria-label={isAr ? `إزالة ${title}` : `Remove ${title}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Shared Cinema Ticket Memories */}
          {(() => {
            const tickets = getTicketsWithFriend(friend.username).slice(0, 2);
            if (tickets.length === 0) return null;
            return (
              <div className="space-y-1.5 pt-1">
                <div className="px-1 text-[10px] font-semibold uppercase tracking-[0.09em] text-white/45">
                  {isAr ? "ذكريات المشاهدة معاً" : "Cinema Tickets Together"}
                </div>
                {tickets.map((t) => (
                  <CinemaTicketCard key={t.id} ticket={t} />
                ))}
              </div>
            );
          })()}

          {/* Quiet Collapsible Safety Number */}
          {safetyNumber && (
            <div className="pt-0.5">
              <button
                type="button"
                onClick={() => setSafetyOpen((v) => !v)}
                aria-expanded={safetyOpen}
                className="w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[11.5px] text-white/55 hover:text-white/90 hover:bg-white/[0.035] transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AppE2eeShieldLockIcon
                    size={12}
                    className={prefs.verifiedSafetyKey ? "text-ok" : "text-white/50"}
                  />
                  <span>{isAr ? "رمز الأمان" : "Safety Number"}</span>
                  {prefs.verifiedSafetyKey && (
                    <span className="text-[10px] text-ok font-medium">
                      {isAr ? "· موثّق" : "· Verified"}
                    </span>
                  )}
                </span>
                <AppChevronIcon
                  size={10}
                  direction={isAr ? "left" : "right"}
                  className={`transition-transform duration-200 ${
                    safetyOpen ? (isAr ? "-rotate-90" : "rotate-90") : ""
                  }`}
                />
              </button>

              <AnimatedCollapse open={safetyOpen} variant="liquid" durationMs={240} innerClassName="pt-1.5">
                <div className="rounded-2xl bg-white/[0.035] px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0 text-[10.5px] font-mono text-white/75 tracking-wider">
                    <AppSafetyFingerprintIcon size={12} className="text-white/40 shrink-0" />
                    <span dir="ltr" className="truncate [unicode-bidi:isolate]">{safetyNumber}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setFriendPref(friend.watcherId, { verifiedSafetyKey: !prefs.verifiedSafetyKey })
                    }
                    className={`shrink-0 text-[10.5px] font-medium px-2.5 py-1 rounded-full cursor-pointer transition-colors ${
                      prefs.verifiedSafetyKey
                        ? "bg-ok/15 text-ok"
                        : "bg-white/[0.07] text-white/70 hover:text-white"
                    }`}
                  >
                    {prefs.verifiedSafetyKey
                      ? isAr
                        ? "موثّق ✓"
                        : "Verified ✓"
                      : isAr
                        ? "تأكيد التوثيق"
                        : "Mark Verified"}
                  </button>
                </div>
              </AnimatedCollapse>
            </div>
          )}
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
        className={`ep-glass-sheet relative z-10 w-full max-w-[340px] rounded-[28px] p-5 flex flex-col items-center gap-3.5 text-center shadow-2xl border border-white/[0.16] overflow-hidden ${
          exiting ? "ep-popover-bloom-out pointer-events-none" : "ep-popover-bloom"
        }`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-16 inset-x-8 h-32 rounded-full ep-profile-card-glow blur-2xl"
        />
        <GlassHoverTip label={isAr ? "إغلاق" : "Close"} detail="Esc" className="absolute end-3.5 top-3.5 z-10 inline-flex">
          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? "إغلاق البطاقة" : "Close QR pass"}
            className="ep-bar-icon-btn h-7 w-7 rounded-full bg-white/[0.05] hover:bg-white/[0.11] flex items-center justify-center text-secondary hover:text-white cursor-pointer"
          >
            <AppCloseIcon size={11} />
          </button>
        </GlassHoverTip>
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
    </div>,
    document.body,
  );
}
