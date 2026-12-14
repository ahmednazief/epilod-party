import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { initWatcherIdentity } from "../../lib/presence";
import { resolveEffectiveUsername } from "../../lib/syncController";
import { useAppStore } from "../../store/useAppStore";
import { useFriendsStore } from "../../store/useFriendsStore";
import { useSquadsStore } from "../../store/useSquadsStore";
import { useSyncStore } from "../../store/useSyncStore";
import {
  AppCheckIcon,
  AppCloseIcon,
  AppSquadGroupIcon,
  AppWatchInviteTicketIcon,
} from "./AppIcons";
import { PlayerSendIcon } from "./PlayerIcons";

export function WatchSquadsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const squadIds = useSquadsStore((s) => s.squadIds);
  const squadsById = useSquadsStore((s) => s.squadsById);
  const lastError = useSquadsStore((s) => s.lastError);
  const clearError = useSquadsStore((s) => s.clearError);
  const createSquad = useSquadsStore((s) => s.createSquad);
  const joinSquad = useSquadsStore((s) => s.joinSquad);
  const leaveSquad = useSquadsStore((s) => s.leaveSquad);
  const fetchSquad = useSquadsStore((s) => s.fetchSquad);
  const sendSquadMessage = useSquadsStore((s) => s.sendSquadMessage);

  const friends = useFriendsStore((s) => s.friends);
  const sendDirectMessage = useFriendsStore((s) => s.sendDirectMessage);

  const username = useAppStore((s) => s.username);
  const avatarId = useAppStore((s) => s.avatarId);
  const enterRoom = useAppStore((s) => s.enterRoom);
  const syncStatus = useSyncStore((s) => s.status);
  const selfName = resolveEffectiveUsername(syncStatus, username);

  const [activeSquadId, setActiveSquadId] = useState<string | null>(squadIds[0] ?? null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, sheetRef);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);
  const [newName, setNewName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [msgText, setMsgText] = useState("");
  const [copiedId, setCopiedId] = useState(false);

  useEffect(() => {
    if (!open) return;
    for (const id of squadIds) {
      void fetchSquad(id);
    }
    if (!activeSquadId && squadIds[0]) {
      setActiveSquadId(squadIds[0]);
    }
  }, [open, squadIds, activeSquadId, fetchSquad]);

  if (!open || typeof document === "undefined") return null;

  const activeSquad = activeSquadId ? squadsById[activeSquadId] : undefined;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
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
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCode.trim()) return;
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
  };

  const handleLeave = async () => {
    if (!activeSquad) return;
    const identity = await initWatcherIdentity().catch(() => null);
    await leaveSquad(activeSquad.id, identity?.watcherId ?? "");
    const nextIds = useSquadsStore.getState().squadIds;
    setActiveSquadId(nextIds[0] ?? null);
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSquadId || !msgText.trim()) return;
    const identity = await initWatcherIdentity().catch(() => null);
    if (!identity?.watcherId) return;
    const ok = await sendSquadMessage(
      activeSquadId,
      { watcherId: identity.watcherId, username: selfName },
      msgText.trim(),
    );
    if (ok) setMsgText("");
  };

  const handleStartSquadParty = async () => {
    if (!activeSquad) return;
    const identity = await initWatcherIdentity().catch(() => null);
    if (!identity?.watcherId) return;
    const rand = new Uint32Array(1);
    crypto.getRandomValues(rand);
    const room = String(100000 + (rand[0] % 900000));
    enterRoom(room, false, false, true);
    await sendSquadMessage(
      activeSquad.id,
      { watcherId: identity.watcherId, username: selfName },
      `Started a Watch Party in room #${room}`,
      room,
    );
    for (const m of activeSquad.members) {
      if (m.watcherId !== identity.watcherId && friends.some((f) => f.watcherId === m.watcherId)) {
        void sendDirectMessage(m.watcherId, `Watch Squad "${activeSquad.name}" started! Join #${room}`);
      }
    }
    onClose();
  };

  return createPortal(
    <div
      onPointerDown={onClose}
      className="fixed inset-0 z-[108] bg-black/60 flex items-center justify-center p-4"
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="Watch Squads"
        onPointerDown={(e) => e.stopPropagation()}
        className="ep-glass-submenu anim-pop-in w-full max-w-md rounded-3xl p-4 space-y-3 shadow-2xl border border-white/[0.14]"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <AppSquadGroupIcon size={15} className="text-accent-bright" />
            <span>Watch Squads (Max 6 / 5 squads)</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Watch Squads"
            className="h-7 w-7 rounded-full hover:bg-white/[0.08] flex items-center justify-center text-muted hover:text-white cursor-pointer"
          >
            <AppCloseIcon size={11} />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <form onSubmit={handleCreate} className="flex gap-1">
            <input
              type="text"
              value={newName}
              maxLength={32}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="New squad name…"
              className="ep-glass-input flex-1 min-w-0 h-7.5 px-2.5 rounded-xl text-[11px] text-white placeholder:text-muted focus:outline-none"
            />
            <button type="submit" className="ep-bar-pill ep-press h-7.5 px-2.5 rounded-xl text-[11px] text-white cursor-pointer">
              Create
            </button>
          </form>
          <form onSubmit={handleJoin} className="flex gap-1">
            <input
              type="text"
              value={joinCode}
              maxLength={96}
              onChange={(e) => {
                clearError();
                setJoinCode(e.target.value);
              }}
              placeholder="Paste squadId:inviteCode…"
              className="ep-glass-input flex-1 min-w-0 h-7.5 px-2.5 rounded-xl text-[11px] text-white placeholder:text-muted focus:outline-none"
            />
            <button type="submit" className="ep-bar-pill ep-press h-7.5 px-2.5 rounded-xl text-[11px] text-white cursor-pointer">
              Join
            </button>
          </form>
        </div>

        {lastError && (
          <div className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-1.5 text-[11px] text-danger">
            {lastError}
          </div>
        )}

        {squadIds.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {squadIds.map((id) => {
              const sq = squadsById[id];
              const active = id === activeSquadId;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveSquadId(id)}
                  className={`ep-press h-7 px-3 rounded-full text-[11px] font-medium shrink-0 cursor-pointer ${
                    active ? "bg-white/[0.16] text-white" : "bg-white/[0.05] text-secondary hover:text-white"
                  }`}
                >
                  {sq?.name || id.slice(0, 10)}
                </button>
              );
            })}
          </div>
        )}

        {activeSquad ? (
          <div className="rounded-2xl border border-white/[0.08] bg-black/25 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white truncate">{activeSquad.name}</div>
                <div className="text-[10.5px] text-muted">{activeSquad.members.length}/6 members</div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const shareStr = activeSquad.inviteCode
                      ? `${activeSquad.id}:${activeSquad.inviteCode}`
                      : activeSquad.id;
                    void navigator.clipboard.writeText(shareStr);
                    setCopiedId(true);
                    setTimeout(() => setCopiedId(false), 1500);
                  }}
                  className="ep-bar-pill ep-press h-7 px-2.5 rounded-full text-[10.5px] text-secondary hover:text-white cursor-pointer inline-flex items-center gap-1"
                >
                  {copiedId ? <AppCheckIcon size={10} /> : null}
                  <span>{copiedId ? "Copied Invite" : "Copy Invite"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleLeave()}
                  className="ep-bar-pill ep-press h-7 px-2.5 rounded-full text-[10.5px] text-danger/90 hover:text-danger cursor-pointer"
                >
                  Leave
                </button>
                <button
                  type="button"
                  onClick={() => void handleStartSquadParty()}
                  className="ep-glass-primary-pill ep-press h-7 px-2.5 rounded-full text-[10.5px] font-semibold text-white cursor-pointer inline-flex items-center gap-1"
                >
                  <AppWatchInviteTicketIcon size={11} />
                  <span>Start Party</span>
                </button>
              </div>
            </div>

            <div className="max-h-44 overflow-y-auto ep-menu-scroll space-y-1.5 pr-1">
              {activeSquad.messages.length === 0 ? (
                <p className="text-[11px] text-muted text-center py-4">No squad messages yet</p>
              ) : (
                activeSquad.messages.map((m) => (
                  <div key={m.id} className="rounded-xl bg-white/[0.04] px-2.5 py-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-accent-soft text-[11px]">{m.senderName}</span>
                      {m.roomCode && (
                        <button
                          type="button"
                          onClick={() => {
                            enterRoom(m.roomCode!, false, false, false);
                            onClose();
                          }}
                          className="text-[10px] text-ok hover:underline cursor-pointer"
                        >
                          Join #{m.roomCode}
                        </button>
                      )}
                    </div>
                    <p dir="auto" className="text-primary text-[11.5px] mt-0.5 break-words">{m.text}</p>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleSend} className="flex items-center gap-1.5">
              <input
                type="text"
                value={msgText}
                maxLength={800}
                onChange={(e) => setMsgText(e.target.value)}
                placeholder="Message squad…"
                className="ep-glass-input flex-1 h-8 px-3 rounded-full text-xs text-white placeholder:text-muted focus:outline-none"
              />
              <button
                type="submit"
                disabled={!msgText.trim()}
                className="ep-glass-primary-pill ep-press h-8 w-8 rounded-full flex items-center justify-center text-white cursor-pointer disabled:opacity-50"
              >
                <PlayerSendIcon size={13} />
              </button>
            </form>
          </div>
        ) : (
          <p className="text-xs text-muted text-center py-4">Create or join a Watch Squad above.</p>
        )}
      </div>
    </div>,
    document.body,
  );
}
