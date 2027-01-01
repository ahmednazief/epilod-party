import { getLocale } from "../i18n";
import { persistChatMessage } from "./chatHistory";
import { useChatStore, type ChatPollSnapshot } from "../store/useChatStore";
import type { ActivePoll } from "../store/usePollStore";

export function formatPollResultText(poll: ActivePoll): string {
  const isAr = getLocale() === "ar";
  const allVotes = Object.values(poll.votes);
  const totalVotes = allVotes.length;
  const header = isAr
    ? `نتيجة التصويت: ${poll.question} (${totalVotes === 0 ? "لا أصوات" : `${totalVotes} ${totalVotes === 1 ? "صوت" : "أصوات"}`})`
    : `Poll result: ${poll.question} (${totalVotes === 0 ? "No votes" : `${totalVotes} ${totalVotes === 1 ? "vote" : "votes"}`})`;
  const lines = poll.options.map((opt, idx) => {
    const count = allVotes.filter((v) => v === idx).length;
    const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
    return `• ${opt} — ${pct}% (${count})`;
  });
  return [header, ...lines].join("\n");
}

export function archivePollToChat(poll: ActivePoll, effectiveUsername?: string): boolean {
  const totalVotes = Object.keys(poll.votes).length;
  const endedAtMs = Date.now();
  const snapshot: ChatPollSnapshot = {
    id: poll.id,
    question: poll.question,
    options: [...poll.options],
    addedBy: { ...poll.addedBy },
    creator: poll.creator,
    votes: { ...poll.votes },
    totalVotes,
    endedAtMs,
  };
  const isSelf = Boolean(
    effectiveUsername &&
      poll.creator.trim().toLowerCase() === effectiveUsername.trim().toLowerCase(),
  );
  const msg = useChatStore.getState().appendPollResultMessage(snapshot, {
    text: formatPollResultText(poll),
    isSelf,
  });
  if (!msg) return false;
  persistChatMessage(msg);
  return true;
}
