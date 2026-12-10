import { memo, useState, type CSSProperties } from "react";
import { getOrCreateWatcherIdentity } from "../../lib/presence";
import { playSoundCue } from "../../lib/soundEffects";
import {
  formatWatchTogetherDuration,
  getWatchTogetherMilestone,
  type WatchTogetherCardPayload,
  type WatchTogetherRecord,
} from "../../lib/watchTogether";
import {
  AppChevronIcon,
  AppDuoHandIcon,
  AppDuoSparkIcon,
  AppWatchTogetherIcon,
} from "./AppIcons";
import { AnimatedCollapse } from "./AnimatedCollapse";
import {
  ProfileAvatar,
  resolveAvatarAccentRgb,
  type AvatarId,
} from "./ProfileAvatar";
import { VerifiedBadge } from "./VerifiedBadge";

function DuoGreetingStage({
  leftAvatarId,
  rightAvatarId,
  leftName,
  rightName,
  replayKey,
  compact = false,
  bare = false,
}: {
  leftAvatarId: AvatarId;
  rightAvatarId: AvatarId;
  leftName: string;
  rightName: string;
  replayKey: number;
  compact?: boolean;
  bare?: boolean;
}) {
  const avatarSize = bare ? 40 : compact ? 36 : 40;
  const ringDim = avatarSize + 4;
  return (
    <div
      key={replayKey}
      className="relative flex items-center justify-center gap-8 pt-2 pb-1 select-none"
      aria-hidden="true"
    >
      {/* Left Character + High-Five Hand */}
      <div className="relative shrink-0 ep-duo-greet-left">
        {bare ? (
          <span className="ep-duo-bare-avatar inline-flex shrink-0 drop-shadow-[0_4px_10px_rgba(0,0,0,0.45)]">
            <ProfileAvatar avatarId={leftAvatarId} size={avatarSize} className="shrink-0" />
          </span>
        ) : (
          <div
            className="rounded-full aspect-square shrink-0 flex items-center justify-center shadow-md"
            style={{
              width: ringDim,
              height: ringDim,
              backgroundColor: "rgba(var(--duo-left-rgb, 139, 92, 246), 0.45)",
              boxShadow: "0 0 0 1px rgba(255,255,255,0.16)",
            }}
          >
            <ProfileAvatar avatarId={leftAvatarId} size={avatarSize} className="shrink-0" />
          </div>
        )}
        <span className="ep-duo-hand-left pointer-events-none absolute -right-3 -top-1.5 drop-shadow-[0_2px_6px_rgba(0,0,0,0.65)]">
          <AppDuoHandIcon size={17} />
        </span>
        <span className="sr-only">{leftName}</span>
      </div>

      {/* Center High-Five Spark */}
      <span className="ep-duo-spark pointer-events-none absolute left-1/2 top-0 -translate-x-1/2">
        <AppDuoSparkIcon size={20} />
      </span>

      {/* Right Character + High-Five Hand */}
      <div className="relative shrink-0 ep-duo-greet-right">
        <span className="ep-duo-hand-right pointer-events-none absolute -left-3 -top-1.5 drop-shadow-[0_2px_6px_rgba(0,0,0,0.65)]">
          <span className="inline-block -scale-x-100">
            <AppDuoHandIcon size={17} />
          </span>
        </span>
        {bare ? (
          <span className="ep-duo-bare-avatar inline-flex shrink-0 drop-shadow-[0_4px_10px_rgba(0,0,0,0.45)]">
            <ProfileAvatar avatarId={rightAvatarId} size={avatarSize} className="shrink-0" />
          </span>
        ) : (
          <div
            className="rounded-full aspect-square shrink-0 flex items-center justify-center shadow-md"
            style={{
              width: ringDim,
              height: ringDim,
              backgroundColor: "rgba(var(--duo-right-rgb, 56, 189, 248), 0.45)",
              boxShadow: "0 0 0 1px rgba(255,255,255,0.16)",
            }}
          >
            <ProfileAvatar avatarId={rightAvatarId} size={avatarSize} className="shrink-0" />
          </div>
        )}
        <span className="sr-only">{rightName}</span>
      </div>
    </div>
  );
}

export const WatchTogetherCard = memo(function WatchTogetherCard({
  card,
  myName,
  myAvatarId,
  myWatcherId,
  peerName,
  peerAvatarId,
  peerWatcherId,
}: {
  card: WatchTogetherCardPayload;
  myName: string;
  myAvatarId: AvatarId;
  myWatcherId?: string | null;
  peerName: string;
  peerAvatarId: AvatarId;
  peerWatcherId?: string | null;
}) {
  const [replayKey, setReplayKey] = useState(0);
  const resolvedMyWatcherId = myWatcherId ?? getOrCreateWatcherIdentity().watcherId;
  const leftRgb = resolveAvatarAccentRgb(myAvatarId);
  const rightRgb = resolveAvatarAccentRgb(peerAvatarId);
  const milestone = getWatchTogetherMilestone(card.totalSeconds);
  const durationLabel = formatWatchTogetherDuration(card.totalSeconds);

  const cardStyle = {
    "--duo-left-rgb": leftRgb,
    "--duo-right-rgb": rightRgb,
  } as CSSProperties;

  return (
    <button
      type="button"
      style={cardStyle}
      onClick={() => {
        setReplayKey((k) => k + 1);
        playSoundCue("duoHighFive");
      }}
      title="Tap to high-five again"
      className="ep-watch-together-card w-[238px] max-w-full rounded-2xl p-3 text-center cursor-pointer block"
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="inline-flex items-center gap-1 rounded-full bg-white/[0.08] border border-white/[0.1] px-2 py-0.5 text-[10px] font-medium text-white/90">
          {milestone.label}
        </span>
        <span className="text-[10px] text-white/45">Tap to high-five</span>
      </div>

      <DuoGreetingStage
        leftAvatarId={myAvatarId}
        rightAvatarId={peerAvatarId}
        leftName={myName}
        rightName={peerName}
        replayKey={replayKey}
      />

      <div className="mt-1">
        <div className="text-[19px] font-bold tracking-tight text-white leading-tight">
          {durationLabel}
        </div>
        <div className="mt-0.5 flex items-center justify-center gap-1 text-[11px] text-secondary min-w-0" dir="auto">
          <span className="inline-flex items-center gap-[3px] min-w-0">
            <span className="truncate">{myName}</span>
            <VerifiedBadge watcherId={resolvedMyWatcherId} username={myName} size="xs" />
          </span>
          <span className="text-white/35 shrink-0">&amp;</span>
          <span className="inline-flex items-center gap-[3px] min-w-0">
            <span className="truncate">{peerName}</span>
            <VerifiedBadge watcherId={peerWatcherId} username={peerName} size="xs" />
          </span>
        </div>
      </div>

      <div className="mt-2 pt-2 border-t border-white/[0.07] flex items-center justify-center flex-wrap gap-x-1.5 gap-y-0.5 text-[10.5px] text-white/65">
        <span>
          {card.sessionsCount} {card.sessionsCount === 1 ? "session" : "sessions"}
        </span>
        <span className="text-white/30">·</span>
        <span>
          {card.titlesCount} {card.titlesCount === 1 ? "title" : "titles"}
        </span>
        {card.longestSessionSeconds >= 60 && (
          <>
            <span className="text-white/30">·</span>
            <span>Best {formatWatchTogetherDuration(card.longestSessionSeconds)}</span>
          </>
        )}
      </div>
    </button>
  );
});

function DurationDisplay({ totalSeconds }: { totalSeconds: number }) {
  const formatted = formatWatchTogetherDuration(totalSeconds);
  const parts = formatted.split(" ");

  return (
    <div
      className="inline-flex items-baseline justify-center gap-2 font-display num select-none"
      aria-label={formatted}
    >
      {parts.map((part, idx) => {
        const match = /^(\d+)([a-z]+)$/i.exec(part);
        if (!match) {
          return (
            <span
              key={idx}
              className="text-[34px] font-bold tracking-[-0.03em] leading-none bg-gradient-to-b from-white via-white to-accent-soft bg-clip-text text-transparent"
            >
              {part}
            </span>
          );
        }
        const [, value, unit] = match;
        return (
          <span key={idx} className="inline-flex items-baseline">
            <span className="text-[34px] font-bold tracking-[-0.03em] leading-none bg-gradient-to-b from-white via-white to-accent-soft bg-clip-text text-transparent">
              {value}
            </span>
            <span className="text-[17px] font-semibold tracking-normal text-accent-soft/80 ml-[2px]">
              {unit}
            </span>
          </span>
        );
      })}
    </div>
  );
}

export const WatchTogetherStatsPopover = memo(function WatchTogetherStatsPopover({
  record,
  myName,
  myAvatarId,
  peerName,
  peerAvatarId,
  peerWatcherId,
  onShare,
  sharingDisabled,
  sharedJustNow,
}: {
  record: WatchTogetherRecord;
  myName: string;
  myAvatarId: AvatarId;
  peerName: string;
  peerAvatarId: AvatarId;
  peerWatcherId?: string | null;
  exiting?: boolean;
  onShare: () => void;
  sharingDisabled: boolean;
  sharedJustNow: boolean;
}) {
  const [replayKey, setReplayKey] = useState(0);
  const [statsOpen, setStatsOpen] = useState(false);
  const leftRgb = resolveAvatarAccentRgb(myAvatarId);
  const rightRgb = resolveAvatarAccentRgb(peerAvatarId);
  const milestone = getWatchTogetherMilestone(record.totalSeconds);

  return (
    <div
      style={
        {
          "--duo-left-rgb": leftRgb,
          "--duo-right-rgb": rightRgb,
        } as CSSProperties
      }
      className="w-full pt-2.5 pb-1 flex flex-col items-center"
    >
      {/* Top: Time + Milestone */}
      <div className="text-center w-full">
        <DurationDisplay totalSeconds={record.totalSeconds} />
        <div
          className="mt-1 flex items-center justify-center gap-1 text-[12px] font-medium text-white/80 min-w-0"
          dir="auto"
        >
          <span className="truncate">You &amp; {peerName}</span>
          <VerifiedBadge watcherId={peerWatcherId} username={peerName} size="xs" />
          <span className="text-white/30">·</span>
          <span className="text-accent-soft/90 shrink-0">{milestone.label}</span>
        </div>
      </div>

      {/* Middle: Bare High-Five Characters */}
      <button
        type="button"
        onClick={() => {
          setReplayKey((k) => k + 1);
          playSoundCue("duoHighFive");
        }}
        className="w-full mt-2 rounded-xl py-1 hover:bg-white/[0.03] transition-colors cursor-pointer"
        title="Tap to high-five!"
      >
        <DuoGreetingStage
          leftAvatarId={myAvatarId}
          rightAvatarId={peerAvatarId}
          leftName={myName}
          rightName={peerName}
          replayKey={replayKey}
          bare
        />
      </button>

      {/* Bottom: Actions + Liquid Collapsible Stats */}
      <div className="text-center w-full">
        <div className="mt-2 flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => setStatsOpen((v) => !v)}
            aria-expanded={statsOpen}
            className="inline-flex items-center gap-1 px-1.5 py-1 text-[11.5px] font-medium text-white/60 hover:text-white/95 transition-colors cursor-pointer"
          >
            <AppChevronIcon
              size={10}
              direction="right"
              className={`transition-transform duration-250 ease-[var(--spring-fluid)] ${statsOpen ? "rotate-90" : ""}`}
            />
            <span>Stats</span>
          </button>

          <span className="h-3 w-px bg-white/[0.12]" aria-hidden="true" />

          <button
            type="button"
            disabled={sharingDisabled}
            onClick={onShare}
            className="ep-glass-accent-pill ep-press h-7 px-3.5 rounded-full text-[11.5px] font-medium text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <AppWatchTogetherIcon size={12} className="text-accent-soft shrink-0" />
            <span>{sharedJustNow ? "Shared!" : "Share moment"}</span>
          </button>
        </div>

        <AnimatedCollapse open={statsOpen} variant="liquid" durationMs={260} innerClassName="pt-2.5">
          <div className="flex items-center justify-center gap-6 px-2">
            <div className="flex flex-col items-center">
              <span className="font-display text-[15px] font-semibold text-white/95 leading-tight num">
                {record.sessionsCount}
              </span>
              <span className="text-[10.5px] text-white/45 mt-0.5">
                {record.sessionsCount === 1 ? "night" : "nights"}
              </span>
            </div>
            <div className="flex flex-col items-center">
              <span className="font-display text-[15px] font-semibold text-white/95 leading-tight num">
                {record.recentTitleKeys.length}
              </span>
              <span className="text-[10.5px] text-white/45 mt-0.5">
                {record.recentTitleKeys.length === 1 ? "title" : "titles"}
              </span>
            </div>
            <div className="flex flex-col items-center">
              <span className="font-display text-[15px] font-semibold text-white/95 leading-tight num">
                {record.longestSessionSeconds >= 60
                  ? formatWatchTogetherDuration(record.longestSessionSeconds)
                  : "<1m"}
              </span>
              <span className="text-[10.5px] text-white/45 mt-0.5">longest</span>
            </div>
          </div>
        </AnimatedCollapse>
      </div>
    </div>
  );
});
