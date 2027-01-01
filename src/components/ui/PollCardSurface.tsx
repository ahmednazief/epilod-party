import { useEffect, useState } from "react";
import {
  MAX_ADDED_OPTIONS_PER_MEMBER,
  MAX_POLL_OPTIONS,
  type ActivePoll,
} from "../../store/usePollStore";
import { useAppStore } from "../../store/useAppStore";
import { useSyncStore } from "../../store/useSyncStore";
import { useI18n } from "../../i18n";
import { AppCheckIcon, AppCloseIcon, AppCrownIcon, AppPollCountdownRing } from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";
import { PlayerChatIcon } from "./PlayerIcons";
import { ProfileAvatar, resolvePeerAvatarId } from "./ProfileAvatar";

interface PollCardSurfaceProps {
  poll: ActivePoll;
  variant: "stage" | "chat" | "archived";
  nowMs: number;
  effectiveUsername: string;
  canClose?: boolean;
  onVote?: (optionIdx: number) => void;
  onAddOption?: (text: string) => void;
  onClosePoll?: () => void;
  onDismiss?: () => void;
  onOpenChat?: () => void;
}

export function PollCardSurface({
  poll,
  variant,
  nowMs,
  effectiveUsername,
  canClose = false,
  onVote,
  onAddOption,
  onClosePoll,
  onDismiss,
  onOpenChat,
}: PollCardSurfaceProps) {
  const avatarId = useAppStore((s) => s.avatarId);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const hostUsername = useSyncStore((s) => s.roomControl.hostUsername ?? "");
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const displayCreator = hideParticipants ? (isAr ? "عضو" : "Member") : poll.creator;
  const [addingOpen, setAddingOpen] = useState(false);
  const [newOptionText, setNewOptionText] = useState("");

  const isArchived = variant === "archived";
  const expired = isArchived || poll.closed || nowMs >= poll.expiresAtMs;
  useEffect(() => {
    setAddingOpen(false);
    setNewOptionText("");
  }, [poll.id]);
  useEffect(() => {
    if (expired) {
      setAddingOpen(false);
      setNewOptionText("");
    }
  }, [expired]);

  const remSecs = Math.max(0, Math.ceil((poll.expiresAtMs - nowMs) / 1000));
  const totalSecs = Math.max(5, Math.round((poll.expiresAtMs - poll.createdAtMs) / 1000));
  const progress = expired ? 0 : Math.min(1, Math.max(0, remSecs / totalSecs));

  const userKey = effectiveUsername.trim().toLowerCase();
  const creatorKey = poll.creator.trim().toLowerCase();
  const hostKey = hostUsername.trim().toLowerCase();
  const isPrivileged = userKey === creatorKey || (Boolean(hostKey) && userKey === hostKey);
  const addedByMeCount = Object.values(poll.addedBy ?? {}).filter(
    (u) => u.trim().toLowerCase() === userKey,
  ).length;
  const canAddMore =
    !isArchived &&
    Boolean(poll.allowAddOptions && onAddOption) &&
    !expired &&
    poll.options.length < MAX_POLL_OPTIONS &&
    (isPrivileged || addedByMeCount < MAX_ADDED_OPTIONS_PER_MEMBER);

  const trimmedNewOption = newOptionText.trim().slice(0, 32);
  const isDuplicateOption =
    trimmedNewOption.length > 0 &&
    poll.options.some((o) => o.trim().toLowerCase() === trimmedNewOption.toLowerCase());

  const submitNewOption = () => {
    if (!onAddOption || !trimmedNewOption || isDuplicateOption) return;
    onAddOption(trimmedNewOption);
    setNewOptionText("");
    setAddingOpen(false);
  };

  const voteEntries = Object.entries(poll.votes);
  const allVotes = voteEntries.map(([, v]) => v);
  const totalVotes = allVotes.length;
  const myChoice = poll.votes[userKey];
  const maxCount = Math.max(
    0,
    ...poll.options.map((_, i) => allVotes.filter((v) => v === i).length),
  );

  const surfaceClass =
    variant === "stage"
      ? "ep-liquid-popover w-[300px] rounded-[20px] p-3.5 space-y-3"
      : isArchived
        ? "ep-liquid-card-soft my-1.5 rounded-[16px] p-3 space-y-2"
        : "ep-liquid-card-soft mb-2.5 rounded-[18px] p-3.5 space-y-2.5";

  return (
    <div dir={dir} data-glass-region={variant === "stage" ? "true" : undefined} className={surfaceClass}>
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0">
          {!isArchived && (
            <div className="relative mt-0.5 h-7 w-7 shrink-0 flex items-center justify-center">
              <AppPollCountdownRing progress={progress} expired={expired} />
              <span className="absolute text-[8.5px] font-semibold num text-white/85">
                {expired ? "0" : remSecs}
              </span>
            </div>
          )}
          <div className="min-w-0">
            <div dir="auto" className="text-[13px] font-semibold text-white leading-snug line-clamp-2 rtl:text-right">
              {poll.question}
            </div>
            <div className="mt-0.5 text-[10.5px] text-secondary/80 num">
              {isArchived
                ? totalVotes === 0
                  ? (isAr
                    ? `انتهى التصويت · لا أصوات · ${displayCreator}`
                    : `Poll ended · No votes · ${displayCreator}`)
                  : (isAr
                    ? `نتيجة التصويت · ${totalVotes} ${totalVotes === 1 ? "صوت" : "أصوات"} · ${displayCreator}`
                    : `Poll result · ${totalVotes} ${totalVotes === 1 ? "vote" : "votes"} · ${displayCreator}`)
                : (
                  <>
                    {expired
                      ? (isAr ? "انتهى التصويت" : "Poll ended")
                      : (isAr ? `متبقٍ ${remSecs}ث` : `${remSecs}s left`)}
                    {totalVotes > 0
                      ? (isAr ? ` · ${totalVotes} ${totalVotes === 1 ? "صوت" : "أصوات"}` : ` · ${totalVotes} ${totalVotes === 1 ? "vote" : "votes"}`)
                      : ""}
                  </>
                )}
            </div>
          </div>
        </div>

        {!isArchived && (
          <div className="flex items-center gap-1 shrink-0">
            {variant === "stage" && onOpenChat && (
              <GlassHoverTip label={isAr ? "فتح في دردشة الغرفة" : "Open in Party Chat"}>
                <button
                  type="button"
                  onClick={onOpenChat}
                  aria-label={isAr ? "فتح في دردشة الغرفة" : "Open in Party Chat"}
                  className="ep-press h-6 w-6 rounded-full flex items-center justify-center text-secondary hover:text-white hover:bg-white/[0.1] cursor-pointer"
                >
                  <PlayerChatIcon size={13} />
                </button>
              </GlassHoverTip>
            )}
            {canClose && !expired && onClosePoll && (
              <GlassHoverTip label={isAr ? "إنهاء التصويت الآن" : "End poll now"}>
                <button
                  type="button"
                  onClick={onClosePoll}
                  className="ep-bar-pill ep-press px-2 py-0.5 rounded-full text-[10px] text-secondary hover:text-white cursor-pointer"
                >
                  {isAr ? "إنهاء" : "Close"}
                </button>
              </GlassHoverTip>
            )}
            {onDismiss && (
              <GlassHoverTip label={isAr ? "إخفاء التصويت" : "Dismiss poll"}>
                <button
                  type="button"
                  onClick={onDismiss}
                  aria-label={isAr ? "إخفاء التصويت" : "Dismiss poll"}
                  className="ep-press h-6 w-6 rounded-full flex items-center justify-center text-muted hover:text-white hover:bg-white/[0.1] cursor-pointer"
                >
                  <AppCloseIcon size={11} />
                </button>
              </GlassHoverTip>
            )}
          </div>
        )}
      </div>

      <div
        className={`space-y-1.5 ${
          poll.options.length > 4 ? "max-h-[260px] overflow-y-auto pe-0.5" : ""
        }`}
      >
        {poll.options.map((opt, idx) => {
          const voters = voteEntries.filter(([, v]) => v === idx).map(([u]) => u);
          const count = voters.length;
          const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
          const selected = myChoice === idx;
          const isWinner = expired && maxCount > 0 && count === maxCount;
          const addedByName = poll.addedBy?.[idx];

          return (
            <GlassHoverTip
              key={idx}
              disabled={!addedByName}
              label={
                addedByName
                  ? hideParticipants
                    ? isAr
                      ? "أضافه عضو"
                      : "Added by a member"
                    : isAr
                      ? `أضافه ${addedByName}`
                      : `Added by ${addedByName}`
                  : ""
              }
              className="block w-full"
            >
              <button
                type="button"
                disabled={expired}
                onClick={() => onVote?.(idx)}
                className={`relative w-full overflow-hidden rounded-[13px] px-3 py-2 text-start text-[12px] flex items-center justify-between gap-2.5 transition-colors duration-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ${
                  isWinner
                    ? "bg-emerald-500/14 text-white font-semibold"
                    : selected
                      ? "bg-white/[0.08] text-white font-semibold"
                      : "bg-white/[0.045] text-primary/90 hover:bg-white/[0.08]"
                } ${expired ? "cursor-default" : "cursor-pointer"}`}
              >
                <span
                  aria-hidden="true"
                  className={`absolute inset-y-0 start-0 pointer-events-none transition-[width] duration-500 ease-[var(--spring-soft)] ${
                    isWinner ? "ep-poll-bar-winner" : "ep-poll-bar-fill"
                  }`}
                  style={{ width: `${pct}%` }}
                />

              <span className="relative z-10 min-w-0 flex items-center gap-2">
                {selected && (
                  <span className="h-4 w-4 rounded-full bg-accent text-white flex items-center justify-center shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]">
                    <AppCheckIcon size={10} />
                  </span>
                )}
                {isWinner && !selected && (
                  <span className="h-4 w-4 rounded-full bg-amber-400/20 text-amber-300 flex items-center justify-center shrink-0">
                    <AppCrownIcon size={10} />
                  </span>
                )}
                <span dir="auto" className="truncate rtl:text-right">
                  {opt}
                </span>
              </span>

              <span className="relative z-10 flex items-center gap-1.5 shrink-0">
                {(variant === "chat" || isArchived) && !hideParticipants && voters.length > 0 && (
                  <GlassHoverTip label={voters.join(", ")} placement="top">
                    <span className="flex -space-x-1 rtl:space-x-reverse">
                      {voters.slice(0, 3).map((u) => (
                        <ProfileAvatar
                          key={u}
                          avatarId={resolvePeerAvatarId(u, effectiveUsername, avatarId, peerAvatars)}
                          size={16}
                          className="ring-1 ring-black/60"
                        />
                      ))}
                    </span>
                  </GlassHoverTip>
                )}
                <span className="text-[11px] num font-medium text-white/80">{pct}%</span>
              </span>
            </button>
            </GlassHoverTip>
          );
        })}
      </div>

      {canAddMore && (
        <div className="pt-0.5">
          {!addingOpen ? (
            <button
              type="button"
              onClick={() => setAddingOpen(true)}
              className="ep-bar-pill ep-press w-full h-7 px-2.5 rounded-full inline-flex items-center justify-center gap-1.5 text-[11px] font-medium text-secondary hover:text-white cursor-pointer"
            >
              <span>{isAr ? "+ إضافة خيار" : "+ Add option"}</span>
              {poll.options.length >= 4 && (
                <span className="text-[10px] num opacity-70">
                  {poll.options.length}/{MAX_POLL_OPTIONS}
                </span>
              )}
            </button>
          ) : (
            <div className="anim-pop-in flex items-center gap-1.5">
              <input
                type="text"
                dir="auto"
                autoFocus
                value={newOptionText}
                maxLength={32}
                onChange={(e) => setNewOptionText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    submitNewOption();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setAddingOpen(false);
                    setNewOptionText("");
                  }
                }}
                placeholder={isAr ? "اكتب خياراً جديداً…" : "Add an option…"}
                className="ep-glass-input flex-1 min-w-0 h-7 px-2.5 rounded-full text-[11.5px] text-white placeholder:text-muted focus:outline-none"
              />
              <button
                type="button"
                disabled={!trimmedNewOption || isDuplicateOption}
                onClick={submitNewOption}
                aria-label={isAr ? "إضافة" : "Add"}
                className="ep-glass-primary-pill ep-press h-7 px-2.5 rounded-full text-[11px] font-medium text-white disabled:opacity-40 cursor-pointer shrink-0"
              >
                {isAr ? "إضافة" : "Add"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddingOpen(false);
                  setNewOptionText("");
                }}
                aria-label={isAr ? "إلغاء" : "Cancel"}
                className="ep-press h-6 w-6 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer shrink-0"
              >
                <AppCloseIcon size={10} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
