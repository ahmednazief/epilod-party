import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { syncSendPollAddOption, syncSendPollVote } from "../../lib/syncplay";
import { resolveEffectiveUsername } from "../../lib/syncController";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useAppStore } from "../../store/useAppStore";
import { usePollStore } from "../../store/usePollStore";
import { useSyncStore } from "../../store/useSyncStore";
import { PollCardSurface } from "./PollCardSurface";

interface FloatingPollPillProps {
  chatOpen: boolean;
  onOpenChat: () => void;
}

export function FloatingPollPill({ chatOpen, onOpenChat }: FloatingPollPillProps) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const activePoll = usePollStore((s) => s.activePoll);
  const addOptionToPoll = usePollStore((s) => s.addOptionToPoll);
  const castOrReceiveVote = usePollStore((s) => s.castOrReceiveVote);
  const dismissPoll = usePollStore((s) => s.dismissPoll);
  const syncStatus = useSyncStore((s) => s.status);
  const appUsername = useAppStore((s) => s.username);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const expired = !activePoll || activePoll.closed || nowMs >= activePoll.expiresAtMs;
  const visible = Boolean(activePoll && !chatOpen && !expired);
  const { mounted, exiting } = useAnimatedPresence(visible, 180);

  useEffect(() => {
    if (!activePoll || activePoll.closed || chatOpen) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [activePoll, chatOpen]);

  if (!mounted || !activePoll) return null;

  const effectiveUser = resolveEffectiveUsername(syncStatus, appUsername);

  const handleVote = (idx: number) => {
    castOrReceiveVote(activePoll.id, effectiveUser, idx);
    void syncSendPollVote(activePoll.id, idx).catch(() => {});
  };

  const handleAddOption = (text: string) => {
    if (syncStatus.state !== "connected") return;
    if (!addOptionToPoll(activePoll.id, text, effectiveUser)) return;
    void syncSendPollAddOption(activePoll.id, text).catch(() => {});
  };

  return (
    <aside
      aria-label={isAr ? "تصويت مباشر" : "Live party poll"}
      style={{ bottom: "calc(var(--ep-playbar-clearance, 124px) + 62px)" }}
      className={`pointer-events-auto absolute end-6 z-30 origin-bottom-right rtl:origin-bottom-left transition-[bottom] duration-300 ${
        exiting ? "ep-popover-bloom-out pointer-events-none" : "ep-popover-bloom"
      }`}
    >
      <PollCardSurface
        poll={activePoll}
        variant="stage"
        nowMs={nowMs}
        effectiveUsername={effectiveUser}
        onVote={handleVote}
        onAddOption={handleAddOption}
        onDismiss={dismissPoll}
        onOpenChat={onOpenChat}
      />
    </aside>
  );
}
