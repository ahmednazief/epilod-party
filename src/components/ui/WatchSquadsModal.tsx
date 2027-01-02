import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { initWatcherIdentity } from "../../lib/presence";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { requestConfirm } from "../../store/useConfirmStore";
import { compareFriendNames, useFriendsStore } from "../../store/useFriendsStore";
import { useNotificationStore } from "../../store/useNotificationStore";
import { useSquadsStore } from "../../store/useSquadsStore";
import {
  AppCloseIcon,
  AppQueuedClockIcon,
  AppTrashIcon,
  AppWatchlistFilmIcon,
} from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";
import { PresenceAvatar } from "./PresenceAvatar";
import { resolveValidAvatarId } from "./ProfileAvatar";
import { SegmentedTabs } from "./SegmentedTabs";

interface WatchSquadsModalProps {
  open: boolean;
  onClose: () => void;
}

type SquadTab = "lounge" | "watchlist";

interface SquadWatchlistItem {
  id: string;
  title: string;
  addedBy: string;
}

export function WatchSquadsModal({ open, onClose }: WatchSquadsModalProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const { mounted, exiting } = useAnimatedPresence(open, 200);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(mounted, dialogRef);

  const squadIds = useSquadsStore((s) => s.squadIds);
  const squads = useSquadsStore((s) => s.squadsById);
  const error = useSquadsStore((s) => s.lastError);
  const clearError = useSquadsStore((s) => s.clearError);
  const fetchSquad = useSquadsStore((s) => s.fetchSquad);
  const createSquad = useSquadsStore((s) => s.createSquad);
  const joinSquad = useSquadsStore((s) => s.joinSquad);
  const leaveSquad = useSquadsStore((s) => s.leaveSquad);
  const sendSquadMessage = useSquadsStore((s) => s.sendSquadMessage);

  const username = useAppStore((s) => s.username);
  const avatarId = useAppStore((s) => s.avatarId);
  const friends = useFriendsStore((s) => s.friends);
  const friendPrefsByPeer = useFriendsStore((s) => s.friendPrefsByPeer);
  const sendDirectMessage = useFriendsStore((s) => s.sendDirectMessage);
  const pushNote = useNotificationStore((s) => s.push);

  const [activeSquadId, setActiveSquadId] = useState<string | null>(squadIds[0] ?? null);
  const [busyAction, setBusyAction] = useState<null | "create" | "join" | "leave" | "send" | "watchlist" | "schedule">(null);
  const loading = busyAction !== null;
  const [tab, setTab] = useState<SquadTab>("lounge");
  const [newName, setNewName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [msgText, setMsgText] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [watchlistTitle, setWatchlistTitle] = useState("");
  const [nextNightDraft, setNextNightDraft] = useState("");
  const [localWatchlist, setLocalWatchlist] = useState<Record<string, SquadWatchlistItem[]>>(() => {
    try {
      const raw = localStorage.getItem("ep.squad.watchlist.v1");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const [dismissedWatchlist, setDismissedWatchlist] = useState<Record<string, string[]>>(() => {
    try {
      const raw = localStorage.getItem("ep.squad.watchlistDismissed.v1");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  const inviteMenuRef = useRef<HTMLDivElement | null>(null);
  const loungeFeedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (inviteOpen) {
          setInviteOpen(false);
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose, inviteOpen]);

  useEffect(() => {
    if (!inviteOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (inviteMenuRef.current && !inviteMenuRef.current.contains(e.target as Node)) {
        setInviteOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [inviteOpen]);

  useEffect(() => {
    if (!open) return;
    if (!activeSquadId && squadIds.length > 0) {
      setActiveSquadId(squadIds[0]);
    }
    for (const id of squadIds) {
      void fetchSquad(id);
    }
  }, [open, squadIds, activeSquadId, fetchSquad]);

  const watchlistMountedRef = useRef(false);
  useEffect(() => {
    if (!watchlistMountedRef.current) {
      watchlistMountedRef.current = true;
      return;
    }
    try {
      const capped: Record<string, SquadWatchlistItem[]> = {};
      for (const [sid, items] of Object.entries(localWatchlist)) {
        capped[sid] = Array.isArray(items) ? items.slice(0, 100) : [];
      }
      localStorage.setItem("ep.squad.watchlist.v1", JSON.stringify(capped));
    } catch {
      // Ignore storage quota errors
    }
  }, [localWatchlist]);

  const dismissedMountedRef = useRef(false);
  useEffect(() => {
    if (!dismissedMountedRef.current) {
      dismissedMountedRef.current = true;
      return;
    }
    try {
      localStorage.setItem("ep.squad.watchlistDismissed.v1", JSON.stringify(dismissedWatchlist));
    } catch {
      // Ignore storage quota errors
    }
  }, [dismissedWatchlist]);

  const activeSquad = activeSquadId ? squads[activeSquadId] ?? null : null;
  const selfName = username.trim() || "Viewer";

  useEffect(() => {
    if (!open || tab !== "lounge" || !loungeFeedRef.current) return;
    loungeFeedRef.current.scrollTop = loungeFeedRef.current.scrollHeight;
  }, [open, tab, activeSquadId, activeSquad?.messages.length]);

  const activeWatchlist = useMemo(() => {
    if (!activeSquad) return [];
    const dismissed = new Set(
      (dismissedWatchlist[activeSquad.id] ?? []).map((t) => t.trim().toLowerCase()),
    );
    const fromMessages: SquadWatchlistItem[] = activeSquad.messages
      .filter((m) => m.text.startsWith("🎬 Watchlist: "))
      .map((m) => ({
        id: m.id,
        title: m.text.replace("🎬 Watchlist: ", ""),
        addedBy: m.senderName,
      }))
      .filter((item) => !dismissed.has(item.title.trim().toLowerCase()));
    const localItems = (localWatchlist[activeSquad.id] ?? []).filter(
      (item) => !dismissed.has(item.title.trim().toLowerCase()),
    );
    const merged = [...fromMessages];
    for (const item of localItems) {
      if (!merged.some((x) => x.title.toLowerCase() === item.title.toLowerCase())) {
        merged.push(item);
      }
    }
    return merged;
  }, [activeSquad, localWatchlist, dismissedWatchlist]);

  const invitableFriends = useMemo(() => {
    const base = activeSquad
      ? friends.filter((f) => !new Set(activeSquad.members.map((m) => m.watcherId)).has(f.watcherId))
      : [...friends];
    return [...base].sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      const aName = friendPrefsByPeer[a.watcherId]?.nickname?.trim() || a.username;
      const bName = friendPrefsByPeer[b.watcherId]?.nickname?.trim() || b.username;
      const nameCmp = compareFriendNames(aName, bName, locale);
      if (nameCmp !== 0) return nameCmp;
      return a.watcherId.localeCompare(b.watcherId);
    });
  }, [activeSquad, friends, friendPrefsByPeer, locale]);

  const nextNightLabel = useMemo(() => {
    if (!activeSquad) return null;
    const latest = [...activeSquad.messages]
      .reverse()
      .find((m) => m.text.startsWith("📅 Next Night: "));
    return latest ? latest.text.replace("📅 Next Night: ", "") : null;
  }, [activeSquad]);

  if (!mounted || typeof document === "undefined") return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || busyAction) return;
    setBusyAction("create");
    try {
      const identity = await initWatcherIdentity().catch(() => null);
      if (!identity?.watcherId) return;
      const createdId = await createSquad(newName.trim(), {
        watcherId: identity.watcherId,
        username: selfName,
        avatarId,
      });
      if (createdId) {
        setNewName("");
        setActiveSquadId(createdId);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCode.trim() || busyAction) return;
    setBusyAction("join");
    try {
      const identity = await initWatcherIdentity().catch(() => null);
      if (!identity?.watcherId) return;
      const joinedId = await joinSquad(joinCode.trim(), {
        watcherId: identity.watcherId,
        username: selfName,
        avatarId,
      });
      if (joinedId) {
        setActiveSquadId(joinedId);
        setJoinCode("");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleLeave = async () => {
    if (!activeSquad || busyAction) return;
    const ok = await requestConfirm({
      title: isAr ? "مغادرة المجموعة" : "Leave Watch Squad",
      message: isAr
        ? `هل تريد مغادرة مجموعة «${activeSquad.name}»؟`
        : `Leave Watch Squad "${activeSquad.name}"?`,
      confirmLabel: isAr ? "مغادرة" : "Leave",
      cancelLabel: isAr ? "إلغاء" : "Cancel",
      tone: "danger",
    });
    if (!ok) return;
    setBusyAction("leave");
    try {
      const identity = await initWatcherIdentity().catch(() => null);
      await leaveSquad(activeSquad.id, identity?.watcherId ?? "");
      const nextIds = useSquadsStore.getState().squadIds;
      setActiveSquadId(nextIds[0] ?? null);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSquad || !msgText.trim() || busyAction) return;
    setBusyAction("send");
    try {
      const identity = await initWatcherIdentity().catch(() => null);
      if (!identity?.watcherId) return;
      const ok = await sendSquadMessage(
        activeSquad.id,
        { watcherId: identity.watcherId, username: selfName },
        msgText.trim(),
      );
      if (ok) setMsgText("");
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddWatchlist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSquad || !watchlistTitle.trim() || busyAction) return;
    const title = watchlistTitle.trim();
    const titleLow = title.toLowerCase();
    setBusyAction("watchlist");
    try {
      setWatchlistTitle("");
      setDismissedWatchlist((prev) => {
        const cur = prev[activeSquad.id] ?? [];
        if (!cur.some((t) => t.trim().toLowerCase() === titleLow)) return prev;
        return {
          ...prev,
          [activeSquad.id]: cur.filter((t) => t.trim().toLowerCase() !== titleLow),
        };
      });
      setLocalWatchlist((prev) => ({
        ...prev,
        [activeSquad.id]: [
          ...(prev[activeSquad.id] ?? []),
          { id: `wl-${Date.now()}`, title, addedBy: selfName },
        ],
      }));
      const identity = await initWatcherIdentity().catch(() => null);
      if (identity?.watcherId) {
        await sendSquadMessage(
          activeSquad.id,
          { watcherId: identity.watcherId, username: selfName },
          `🎬 Watchlist: ${title}`,
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveWatchlistItem = (squadId: string, item: SquadWatchlistItem) => {
    const titleLow = item.title.trim().toLowerCase();
    setLocalWatchlist((prev) => ({
      ...prev,
      [squadId]: (prev[squadId] ?? []).filter(
        (x) => x.id !== item.id && x.title.trim().toLowerCase() !== titleLow,
      ),
    }));
    setDismissedWatchlist((prev) => {
      const cur = prev[squadId] ?? [];
      if (cur.some((t) => t.trim().toLowerCase() === titleLow)) return prev;
      return { ...prev, [squadId]: [...cur, item.title.trim()] };
    });
  };

  const handleSetNextNight = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSquad || !nextNightDraft.trim() || busyAction) return;
    setBusyAction("schedule");
    try {
      const text = nextNightDraft.trim();
      setNextNightDraft("");
      const identity = await initWatcherIdentity().catch(() => null);
      if (identity?.watcherId) {
        await sendSquadMessage(
          activeSquad.id,
          { watcherId: identity.watcherId, username: selfName },
          `📅 Next Night: ${text}`,
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleInviteFriend = async (watcherId: string, friendName: string) => {
    if (!activeSquad) return;
    setInviteOpen(false);
    const combinedInvite = activeSquad.inviteCode
      ? `${activeSquad.id}:${activeSquad.inviteCode}`
      : activeSquad.id;
    const ok = await sendDirectMessage(
      watcherId,
      isAr
        ? `انضم لمجموعة المشاهدة "${activeSquad.name}"! رمز الدعوة: ${combinedInvite}`
        : `Join my Watch Squad "${activeSquad.name}"! Invite: ${combinedInvite}`,
    );
    if (ok) {
      pushNote(
        "success",
        isAr ? `تم إرسال دعوة المجموعة إلى ${friendName}` : `Sent squad invite to ${friendName}`,
      );
    } else {
      pushNote(
        "warn",
        isAr ? "تعذّر إرسال دعوة المجموعة." : "Could not send squad invite.",
      );
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[130] flex items-center justify-center p-4">
      <div
        className={`ep-modal-backdrop fixed inset-0 ${
          exiting ? "anim-backdrop-out" : "anim-backdrop-in"
        }`}
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        dir={dir}
        role="dialog"
        aria-modal="true"
        aria-label={isAr ? "مجموعات المشاهدة" : "Squad Lounge"}
        onClick={(e) => e.stopPropagation()}
        className={`ep-glass-sheet relative z-10 flex h-[560px] max-h-[86vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[26px] ${
          exiting ? "anim-modal-out" : "anim-modal-in"
        }`}
      >
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-white">
              {isAr ? "مجموعات المشاهدة" : "Squad Lounge"}
            </h2>
            <p className="text-[11px] text-white/55">
              {isAr
                ? "مجموعات مشاهدة دائمة · حتى 6 أصدقاء لكل مجموعة"
                : "Persistent cinema circles · max 6 friends per squad"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? "إغلاق" : "Close"}
            className="ep-press flex h-7 w-7 items-center justify-center rounded-full text-white/60 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <AppCloseIcon size={13} />
          </button>
        </div>

        {error && (
          <div className="mx-5 mt-3 flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200">
            <span>{error}</span>
            <button type="button" onClick={clearError} className="text-[11px] underline cursor-pointer">
              {isAr ? "إغلاق" : "Dismiss"}
            </button>
          </div>
        )}

        <div className="grid flex-1 min-h-0 grid-cols-1 sm:grid-cols-[256px_1fr]">
          <div className="ep-menu-scroll flex flex-col gap-3 border-b sm:border-b-0 sm:border-e border-white/10 p-3.5 overflow-y-auto overflow-x-hidden">
            <form onSubmit={handleCreate} className="space-y-1.5">
              <label className="text-[10px] font-semibold uppercase tracking-wider text-white/45">
                {isAr ? "مجموعة جديدة" : "New Squad"}
              </label>
              <div className="flex gap-1.5 min-w-0">
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={isAr ? "سهرة الجمعة" : "Friday Cinema"}
                  maxLength={36}
                  dir="auto"
                  className="ep-glass-input h-8 flex-1 min-w-0 rounded-xl px-2.5 text-xs text-white placeholder:text-white/35"
                />
                <button
                  type="submit"
                  disabled={loading || !newName.trim()}
                  className="ep-glass-primary-pill ep-press h-8 px-3 shrink-0 rounded-xl text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
                >
                  {isAr ? "إنشاء" : "Create"}
                </button>
              </div>
            </form>

            <form onSubmit={handleJoin} className="space-y-1.5">
              <label className="text-[10px] font-semibold uppercase tracking-wider text-white/45">
                {isAr ? "انضمام برمز" : "Join by Code"}
              </label>
              <div className="flex gap-1.5 min-w-0">
                <input
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  placeholder={isAr ? "معرّف:رمز_الدعوة" : "squadId:inviteCode"}
                  dir="ltr"
                  maxLength={80}
                  className="ep-glass-input h-8 flex-1 min-w-0 rounded-xl px-2.5 text-xs text-white placeholder:text-white/35"
                />
                <button
                  type="submit"
                  disabled={loading || !joinCode.trim()}
                  className="ep-bar-pill ep-press h-8 px-3 shrink-0 rounded-xl text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
                >
                  {isAr ? "انضمام" : "Join"}
                </button>
              </div>
            </form>

            <div className="mt-1 space-y-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-white/45">
                {isAr ? `مجموعاتك (${squadIds.length})` : `Your Squads (${squadIds.length})`}
              </div>
              {squadIds.length === 0 ? (
                <p className="text-xs text-white/45 py-2">
                  {isAr ? "لا توجد مجموعات بعد. أنشئ مجموعة أو انضم برمز!" : "No squads yet. Create or join one!"}
                </p>
              ) : (
                squadIds.map((id) => {
                  const sq = squads[id];
                  const active = id === activeSquadId;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setActiveSquadId(id)}
                      className={`ep-press w-full rounded-xl px-2.5 py-2 text-start text-xs cursor-pointer ${
                        active
                          ? "bg-accent/25 text-white border border-accent-soft/45"
                          : "bg-white/[0.04] text-white/75 hover:bg-white/[0.08]"
                      }`}
                    >
                      <div dir="auto" className="font-medium truncate rtl:text-right">
                        {sq?.name || id}
                      </div>
                      <div className="text-[10px] text-white/45">
                        {sq
                          ? (isAr ? `${sq.members.length}/6 أعضاء` : `${sq.members.length}/6 members`)
                          : (isAr ? "جارٍ التحميل…" : "Loading…")}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="flex flex-col min-h-0 p-4">
            {!activeSquad ? (
              <div className="flex flex-1 items-center justify-center text-xs text-white/45">
                {isAr ? "اختر مجموعة أو أنشئ واحدة جديدة." : "Select or create a Squad to open its lounge."}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <div className="min-w-0">
                    <h3 dir="auto" className="text-sm font-semibold text-white truncate rtl:text-right">
                      {activeSquad.name}
                    </h3>
                    <div className="mt-1 flex items-center gap-2 flex-wrap">
                      <div className="flex -space-x-1.5 rtl:space-x-reverse">
                        {activeSquad.members.slice(0, 6).map((m) => (
                          <GlassHoverTip key={m.watcherId} label={m.username}>
                            <span className="inline-flex ring-2 ring-[#0c0a14] rounded-full">
                              <PresenceAvatar avatarId={resolveValidAvatarId(m.avatarId)} size={22} />
                            </span>
                          </GlassHoverTip>
                        ))}
                      </div>
                      <span className="text-[11px] text-white/55">
                        {isAr ? `${activeSquad.members.length}/6 أعضاء` : `${activeSquad.members.length}/6 members`}
                      </span>
                      {nextNightLabel && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-accent-soft">
                          <AppQueuedClockIcon size={11} className="shrink-0" />
                          <span>{nextNightLabel}</span>
                        </span>
                      )}
                    </div>
                  </div>
                  <div ref={inviteMenuRef} className="flex items-center gap-1.5 relative">
                    <button
                      type="button"
                      onClick={() => setInviteOpen((v) => !v)}
                      className="ep-glass-primary-pill ep-press rounded-full px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
                    >
                      {isAr ? "+ دعوة صديق" : "+ Invite Friend"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const code = activeSquad.inviteCode
                          ? `${activeSquad.id}:${activeSquad.inviteCode}`
                          : activeSquad.id;
                        void navigator.clipboard
                          .writeText(code)
                          .then(() => pushNote("success", isAr ? "تم نسخ رمز دعوة المجموعة" : "Copied squad invite code"))
                          .catch(() => undefined);
                      }}
                      className="ep-bar-pill ep-press rounded-full px-2.5 py-1 text-[11px] font-medium text-white/85 cursor-pointer"
                    >
                      {isAr ? "نسخ الرمز" : "Copy Invite"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleLeave()}
                      className="ep-press rounded-full bg-rose-500/15 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/25 cursor-pointer"
                    >
                      {isAr ? "مغادرة" : "Leave"}
                    </button>
                    {inviteOpen && (
                      <div className="ep-glass-submenu ep-menu-scroll absolute end-0 top-9 z-20 w-56 max-h-[210px] overflow-y-auto rounded-2xl p-2 space-y-1">
                        <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-white/45">
                          {isAr ? "إرسال دعوة برسالة خاصة" : "Send Invite via DM"}
                        </div>
                        {friends.length === 0 ? (
                          <div className="px-2 py-2 text-[11px] text-white/50">
                            {isAr ? "لا يوجد أصدقاء مضافون بعد." : "No friends added yet."}
                          </div>
                        ) : invitableFriends.length === 0 ? (
                          <div className="px-2 py-2 text-[11px] text-white/50">
                            {isAr
                              ? "جميع أصدقائك في هذه المجموعة بالفعل."
                              : "All your friends are already in this squad."}
                          </div>
                        ) : (
                          invitableFriends.map((f) => (
                            <button
                              key={f.watcherId}
                              type="button"
                              onClick={() => void handleInviteFriend(f.watcherId, f.username)}
                              className="ep-menu-row ep-press w-full px-2 py-1.5 rounded-xl flex items-center gap-2 text-start text-xs text-white/85 hover:text-white cursor-pointer"
                            >
                              <PresenceAvatar avatarId={resolveValidAvatarId(f.avatarId)} size={22} status={f.online ? "ready" : "none"} />
                              <span dir="auto" className="truncate">{f.username}</span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="pt-2.5 pb-1">
                  <SegmentedTabs<SquadTab>
                    ariaLabel={isAr ? "عرض المجموعة" : "Squad view"}
                    size="sm"
                    fullWidth
                    value={tab}
                    onChange={setTab}
                    items={[
                      { value: "lounge", label: isAr ? "دردشة المجموعة" : "Lounge Chat" },
                      {
                        value: "watchlist",
                        label: isAr
                          ? `قائمة المشاهدة (${activeWatchlist.length})`
                          : `Watchlist & Next Night (${activeWatchlist.length})`,
                      },
                    ]}
                  />
                </div>

                {tab === "lounge" ? (
                  <>
                    <div ref={loungeFeedRef} className="ep-menu-scroll flex-1 min-h-0 overflow-y-auto space-y-2 py-2.5 pe-1">
                      {activeSquad.messages.filter(
                        (m) => !m.text.startsWith("🎬 Watchlist: ") && !m.text.startsWith("📅 Next Night: "),
                      ).length === 0 ? (
                        <p className="text-xs text-white/45 text-center py-8">
                          {isAr ? "لا توجد رسائل بعد. ابدأ الحديث مع مجموعتك!" : "No messages yet. Say hello to your squad!"}
                        </p>
                      ) : (
                        activeSquad.messages
                          .filter(
                            (m) =>
                              !m.text.startsWith("🎬 Watchlist: ") &&
                              !m.text.startsWith("📅 Next Night: "),
                          )
                          .map((m) => (
                            <div
                              key={m.id}
                              className="rounded-xl bg-white/[0.04] border border-white/[0.06] px-3 py-2 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2 text-[10px] text-white/45">
                                <span className="font-semibold text-accent-soft">{m.senderName}</span>
                                <span dir="ltr">{new Date(m.sentAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                              </div>
                              <p dir="auto" className="mt-1 text-white/90 break-words">
                                {m.text}
                              </p>
                            </div>
                          ))
                      )}
                    </div>

                    <form onSubmit={handleSend} className="mt-2 flex gap-2">
                      <input
                        value={msgText}
                        onChange={(e) => setMsgText(e.target.value)}
                        placeholder={isAr ? `اكتب رسالة في ${activeSquad.name}…` : `Message ${activeSquad.name}…`}
                        maxLength={400}
                        dir="auto"
                        className="ep-glass-input h-9 flex-1 rounded-xl px-3 text-xs text-white placeholder:text-white/35"
                      />
                      <button
                        type="submit"
                        disabled={!msgText.trim()}
                        className="ep-glass-primary-pill ep-press h-9 px-4 rounded-xl text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
                      >
                        {isAr ? "إرسال" : "Send"}
                      </button>
                    </form>
                  </>
                ) : (
                  <div className="ep-menu-scroll flex-1 min-h-0 flex flex-col gap-3 py-2.5 overflow-y-auto">
                    <form onSubmit={handleSetNextNight} className="space-y-1.5">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-white/45">
                        {isAr ? "تحديد موعد السهرة القادمة" : "Schedule Next Movie Night"}
                      </label>
                      <div className="flex gap-2">
                        <input
                          value={nextNightDraft}
                          onChange={(e) => setNextNightDraft(e.target.value)}
                          placeholder={isAr ? "الجمعة 9:00 م · Interstellar" : "Friday 9:00 PM · Interstellar"}
                          maxLength={80}
                          dir="auto"
                          className="ep-glass-input h-8 flex-1 rounded-xl px-3 text-xs text-white placeholder:text-white/35"
                        />
                        <button
                          type="submit"
                          disabled={!nextNightDraft.trim()}
                          className="ep-bar-pill ep-press h-8 px-3 rounded-xl text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
                        >
                          {isAr ? "تحديد" : "Schedule"}
                        </button>
                      </div>
                    </form>

                    <form onSubmit={handleAddWatchlist} className="space-y-1.5">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-white/45">
                        {isAr ? "إضافة إلى قائمة المشاهدة" : "Add to Squad Watchlist"}
                      </label>
                      <div className="flex gap-2">
                        <input
                          value={watchlistTitle}
                          onChange={(e) => setWatchlistTitle(e.target.value)}
                          placeholder={isAr ? "اسم الفيلم أو المسلسل…" : "Movie or series title…"}
                          maxLength={80}
                          dir="auto"
                          className="ep-glass-input h-8 flex-1 rounded-xl px-3 text-xs text-white placeholder:text-white/35"
                        />
                        <button
                          type="submit"
                          disabled={!watchlistTitle.trim()}
                          className="ep-glass-primary-pill ep-press h-8 px-3 rounded-xl text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
                        >
                          {isAr ? "إضافة" : "Add"}
                        </button>
                      </div>
                    </form>

                    <div className="space-y-1.5">
                      {activeWatchlist.length === 0 ? (
                        <p className="text-xs text-white/45 py-4 text-center">
                          {isAr ? "لا توجد عناوين في قائمة المجموعة بعد." : "No titles on the squad watchlist yet."}
                        </p>
                      ) : (
                        activeWatchlist.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-2 text-xs"
                          >
                            <span dir="auto" className="inline-flex items-center gap-1.5 font-medium text-white truncate min-w-0">
                              <AppWatchlistFilmIcon size={12} className="text-accent-soft shrink-0" />
                              <span className="truncate">{item.title}</span>
                            </span>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-[10px] text-white/45">
                                {isAr ? `أضافه ${item.addedBy}` : `by ${item.addedBy}`}
                              </span>
                              <GlassHoverTip label={isAr ? "إزالة من القائمة" : "Remove from watchlist"}>
                                <button
                                  type="button"
                                  aria-label={isAr ? `إزالة ${item.title}` : `Remove ${item.title}`}
                                  onClick={() => handleRemoveWatchlistItem(activeSquad.id, item)}
                                  className="ep-bar-icon-btn h-6 w-6 rounded-full inline-flex items-center justify-center text-white/45 hover:text-bad cursor-pointer"
                                >
                                  <AppTrashIcon size={11} />
                                </button>
                              </GlassHoverTip>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
