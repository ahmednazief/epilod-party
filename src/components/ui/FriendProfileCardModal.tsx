import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { computeSafetyNumber } from "../../lib/dmCrypto";
import { buildFriendDeepLink } from "../../lib/inviteLinks";
import { initWatcherIdentity } from "../../lib/presence";
import { useAppStore } from "../../store/useAppStore";
import {
  useFriendsStore,
  type FriendItem,
} from "../../store/useFriendsStore";
import {
  AppCheckIcon,
  AppCloseFriendStarIcon,
  AppCloseIcon,
  AppDeterministicQrMatrix,
  AppE2eeShieldLockIcon,
  AppFriendLinkIcon,
  AppMuteFriendIcon,
  AppQrCodeCrystalIcon,
  AppSafetyFingerprintIcon,
  AppWatchInviteTicketIcon,
  AppWatchlistFilmIcon,
} from "./AppIcons";
import { ProfileAvatar, resolvePeerAvatarId } from "./ProfileAvatar";
import { VerifiedBadge } from "./VerifiedBadge";

/** Lightweight deterministic SVG QR-style visual matrix for friend handle sharing (0 npm deps). */
function DeterministicQrMatrix({ seed }: { seed: string }) {
  return <AppDeterministicQrMatrix seed={seed} />;
}

export function FriendProfileCardModal({
  friend,
  open,
  onClose,
}: {
  friend: FriendItem | null;
  open: boolean;
  onClose: () => void;
}) {
  const friendPrefsByPeer = useFriendsStore((s) => s.friendPrefsByPeer);
  const setFriendPref = useFriendsStore((s) => s.setFriendPref);
  const sharedWatchlistByPeer = useFriendsStore((s) => s.sharedWatchlistByPeer);
  const addSharedWatchlistItem = useFriendsStore((s) => s.addSharedWatchlistItem);
  const removeSharedWatchlistItem = useFriendsStore((s) => s.removeSharedWatchlistItem);
  const sendPartyInviteInDm = useFriendsStore((s) => s.sendPartyInviteInDm);

  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const screen = useAppStore((s) => s.screen);
  const roomCode = useAppStore((s) => s.roomCode);

  const [nickInput, setNickInput] = useState(
    friend ? friendPrefsByPeer[friend.watcherId]?.nickname || "" : "",
  );
  const [watchlistInput, setWatchlistInput] = useState("");
  const [savedNick, setSavedNick] = useState(false);
  const [safetyNumber, setSafetyNumber] = useState("");

  useEffect(() => {
    if (!open || !friend) return;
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
  }, [open, friend]);

  if (!open || !friend || typeof document === "undefined") return null;

  const prefs = friendPrefsByPeer[friend.watcherId] ?? {};
  const watchlist = sharedWatchlistByPeer[friend.watcherId] ?? [];
  const avatarId = resolvePeerAvatarId(friend.username, undefined, undefined, undefined, friend.avatarId);
  const hasMatchingFile = Boolean(
    friend.mediaLabel &&
      selectedFileName &&
      selectedFileName.toLowerCase().includes(friend.mediaLabel.toLowerCase().slice(0, 12)),
  );

  return createPortal(
    <div
      onPointerDown={onClose}
      className="fixed inset-0 z-[108] bg-black/60 flex items-center justify-center p-4"
    >
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="ep-glass-submenu anim-pop-in w-full max-w-sm rounded-3xl p-4 space-y-3.5 shadow-2xl border border-white/[0.14]"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <ProfileAvatar avatarId={avatarId} size={46} />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="inline-flex items-center gap-[3px] min-w-0">
                  <h3 dir="auto" className="text-sm font-semibold text-white truncate">
                    {prefs.nickname?.trim() || friend.username}
                  </h3>
                  <VerifiedBadge watcherId={friend.watcherId} username={friend.username} size="sm" />
                </span>
                {prefs.closeFriend && (
                  <AppCloseFriendStarIcon size={13} className="text-amber-300 shrink-0" />
                )}
              </div>
              {friend.formerlyKnownAs && (
                <p className="text-[10.5px] text-muted truncate">
                  Formerly {friend.formerlyKnownAs}
                </p>
              )}
              <p className="text-[11px] text-secondary truncate">
                {friend.customStatus
                  ? friend.customStatus
                  : friend.online
                    ? friend.inRoom && friend.mediaLabel
                      ? `Watching ${friend.mediaLabel}`
                      : friend.availability === "dnd"
                        ? "Do Not Disturb"
                        : "Online"
                    : "Offline"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile card"
            className="h-7 w-7 rounded-full hover:bg-white/[0.08] flex items-center justify-center text-muted hover:text-white cursor-pointer"
          >
            <AppCloseIcon size={11} />
          </button>
        </div>

        {hasMatchingFile && (
          <div className="rounded-xl bg-ok/12 border border-ok/25 px-3 py-1.5 text-[11px] text-ok flex items-center gap-1.5">
            <AppCheckIcon size={12} />
            <span>You have this file ready locally</span>
          </div>
        )}

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setFriendPref(friend.watcherId, { closeFriend: !prefs.closeFriend })}
            className={`ep-press flex-1 h-8 rounded-xl border text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
              prefs.closeFriend
                ? "bg-amber-400/15 border-amber-300/35 text-amber-200"
                : "bg-white/[0.04] border-white/[0.08] text-secondary hover:text-white"
            }`}
          >
            <AppCloseFriendStarIcon size={12} />
            <span>{prefs.closeFriend ? "Close Friend" : "Mark Close Friend"}</span>
          </button>
          <button
            type="button"
            onClick={() => setFriendPref(friend.watcherId, { muted: !prefs.muted })}
            className={`ep-press flex-1 h-8 rounded-xl border text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
              prefs.muted
                ? "bg-white/[0.1] border-white/[0.16] text-white"
                : "bg-white/[0.04] border-white/[0.08] text-secondary hover:text-white"
            }`}
          >
            <AppMuteFriendIcon size={12} muted={Boolean(prefs.muted)} />
            <span>{prefs.muted ? "Muted" : "Mute DM"}</span>
          </button>
        </div>

        {screen === "room" && roomCode.trim() && (
          <button
            type="button"
            onClick={() => {
              void sendPartyInviteInDm(friend.watcherId);
              onClose();
            }}
            className="ep-glass-primary-pill ep-press w-full h-8 rounded-xl text-[11.5px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <AppWatchInviteTicketIcon size={13} />
            <span>Send Party Invite</span>
          </button>
        )}

        <div className="space-y-1">
          <label className="text-[10.5px] text-muted block">Local Nickname</label>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setFriendPref(friend.watcherId, { nickname: nickInput.trim() });
              setSavedNick(true);
              setTimeout(() => setSavedNick(false), 1200);
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={nickInput}
              maxLength={32}
              onChange={(e) => setNickInput(e.target.value)}
              placeholder={friend.username}
              className="ep-glass-input flex-1 h-8 px-2.5 rounded-xl text-xs text-white placeholder:text-muted focus:outline-none"
            />
            <button
              type="submit"
              className="ep-bar-pill ep-press h-8 px-3 rounded-xl text-[11px] text-white cursor-pointer"
            >
              {savedNick ? "Saved" : "Save"}
            </button>
          </form>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-secondary">
            <AppWatchlistFilmIcon size={12} className="text-accent-bright" />
            <span>Shared Watchlist</span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!watchlistInput.trim()) return;
              addSharedWatchlistItem(friend.watcherId, watchlistInput.trim());
              setWatchlistInput("");
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={watchlistInput}
              maxLength={48}
              onChange={(e) => setWatchlistInput(e.target.value)}
              placeholder="Add movie / series to watch…"
              className="ep-glass-input flex-1 h-7.5 px-2.5 rounded-xl text-[11px] text-white placeholder:text-muted focus:outline-none"
            />
            <button
              type="submit"
              className="ep-bar-pill ep-press h-7.5 px-2.5 rounded-xl text-[11px] text-white cursor-pointer"
            >
              Add
            </button>
          </form>
          {watchlist.length > 0 && (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {watchlist.map((title) => (
                <span
                  key={title}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.08] text-[10.5px] text-primary"
                >
                  <span className="truncate max-w-[160px]">{title}</span>
                  <button
                    type="button"
                    onClick={() => removeSharedWatchlistItem(friend.watcherId, title)}
                    className="text-muted hover:text-bad cursor-pointer"
                    aria-label={`Remove ${title}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {safetyNumber && (
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-secondary">
                <AppE2eeShieldLockIcon size={12} className="text-ok" />
                <span>Safety Number</span>
              </span>
              <button
                type="button"
                onClick={() =>
                  setFriendPref(friend.watcherId, { verifiedSafetyKey: !prefs.verifiedSafetyKey })
                }
                className={`text-[10.5px] font-medium px-2 py-0.5 rounded-full cursor-pointer ${
                  prefs.verifiedSafetyKey
                    ? "bg-ok/15 text-ok"
                    : "bg-white/[0.06] text-muted hover:text-white"
                }`}
              >
                {prefs.verifiedSafetyKey ? "Verified ✓" : "Mark Verified"}
              </button>
            </div>
            <div className="flex items-center gap-1.5 text-[10.5px] font-mono text-primary/90 tracking-wider">
              <AppSafetyFingerprintIcon size={12} className="text-muted shrink-0" />
              <span className="truncate">{safetyNumber}</span>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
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
  const [copiedLink, setCopiedLink] = useState(false);
  if (!open || !handle || typeof document === "undefined") return null;
  const deepLink = buildFriendDeepLink(handle);

  return createPortal(
    <div
      onPointerDown={onClose}
      className="fixed inset-0 z-[109] bg-black/65 flex items-center justify-center p-4"
    >
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="ep-glass-submenu anim-pop-in w-full max-w-xs rounded-3xl p-5 flex flex-col items-center gap-3.5 text-center shadow-2xl border border-white/[0.14]"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
          <AppQrCodeCrystalIcon size={14} className="text-accent-bright" />
          <span>Share Friend Card</span>
        </div>
        <DeterministicQrMatrix seed={deepLink || handle} />
        <div>
          <div className="text-sm font-semibold text-white">{handle}</div>
          <div className="text-[10.5px] text-muted mt-0.5 break-all">{deepLink}</div>
        </div>
        <div className="flex items-center gap-2 w-full">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(deepLink);
              setCopiedLink(true);
              setTimeout(() => setCopiedLink(false), 1600);
            }}
            className="ep-glass-primary-pill ep-press flex-1 h-8 rounded-full text-[11.5px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <AppFriendLinkIcon size={12} />
            <span>{copiedLink ? "Link Copied!" : "Copy Friend Link"}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="ep-bar-pill ep-press h-8 px-3.5 rounded-full text-[11.5px] text-secondary hover:text-white cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
