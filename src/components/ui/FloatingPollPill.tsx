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
  popoverOpen?: boolean;
  miniMode?: boolean;
  chromeVisible?: boolean;
  edgeTabClearance?: boolean;
  inline?: boolean;
  onOpenChat: () => void;
}

export function FloatingPollPill({
  chatOpen,
  popoverOpen = false,
  miniMode = false,
  chromeVisible = true,
  edgeTabClearance = false,
  inline = false,
  onOpenChat,
}: FloatingPollPillProps) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const activePoll = usePollStore((s) => s.activePoll);
  const addOptionToPoll = usePollStore((s) => s.addOptionToPoll);
  const castOrReceiveVote = usePollStore((s) => s.castOrReceiveVote);
  const dismissPoll = usePollStore((s) => s.dismissPoll);
  const syncStatus = useSyncStore((s) => s.status);
  const hostUsername = useSyncStore((s) => s.roomControl.hostUsername ?? "");
  const appUsername = useAppStore((s) => s.username);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const expired = !activePoll || activePoll.closed || nowMs >= activePoll.expiresAtMs;
  const visible = Boolean(activePoll && !chatOpen && !popoverOpen && !miniMode && !expired);
  const { mounted, exiting } = useAnimatedPresence(visible, 180);

  useEffect(() => {
    if (!activePoll || activePoll.closed || chatOpen || popoverOpen || miniMode) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [activePoll, chatOpen, popoverOpen, miniMode]);

  if (!mounted || !activePoll) return null;

  const effectiveUser = resolveEffectiveUsername(syncStatus, appUsername);
  const userKey = effectiveUser.trim().toLowerCase();
  const canClose =
    !expired &&
    (activePoll.creator.trim().toLowerCase() === userKey ||
      (Boolean(hostUsername.trim()) && hostUsername.trim().toLowerCase() === userKey));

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
      style={
        inline
          ? undefined
          : {
              bottom: chromeVisible
                ? "calc(var(--ep-playbar-clearance, 124px) + 62px)"
                : "24px",
            }
      }
      className={
        inline
          ? `pointer-events-auto relative origin-bottom-right rtl:origin-bottom-left ${
              exiting ? "ep-popover-bloom-out pointer-events-none" : "ep-popover-bloom"
            }`
          : `pointer-events-auto absolute ${
              edgeTabClearance ? "end-14" : "end-6"
            } z-[38] origin-bottom-right rtl:origin-bottom-left transition-[bottom,inset-inline-end] duration-300 ${
              exiting ? "ep-popover-bloom-out pointer-events-none" : "ep-popover-bloom"
            }`
      }
    >
      <PollCardSurface
        poll={activePoll}
        variant="stage"
        nowMs={nowMs}
        effectiveUsername={effectiveUser}
        canClose={canClose}
        onVote={handleVote}
        onAddOption={handleAddOption}
        onClosePoll={() => handleVote(255)}
        onDismiss={dismissPoll}
        onOpenChat={onOpenChat}
      />
    </aside>
  );
}
