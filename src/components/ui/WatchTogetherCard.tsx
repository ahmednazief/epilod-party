import { memo, useState, type CSSProperties } from "react";
import { playSoundCue } from "../../lib/soundEffects";
import {
  formatWatchTogetherDuration,
  getWatchTogetherMilestone,
  type WatchTogetherCardPayload,
  type WatchTogetherRecord,
} from "../../lib/watchTogether";
import {
  AppDuoHandIcon,
  AppDuoSparkIcon,
} from "./AppIcons";
import {
  ProfileAvatar,
  resolveAvatarAccentRgb,
  type AvatarId,
} from "./ProfileAvatar";

function DuoGreetingStage({
  leftAvatarId,
  rightAvatarId,
  leftName,
  rightName,
  replayKey,
  compact = false,
}: {
  leftAvatarId: AvatarId;
  rightAvatarId: AvatarId;
  leftName: string;
  rightName: string;
  replayKey: number;
  compact?: boolean;
}) {
  const avatarSize = compact ? 34 : 40;
  return (
    <div
      key={replayKey}
      className="relative flex items-center justify-center gap-3 py-1 select-none"
      aria-hidden="true"
    >
      {/* Left Character + High-Five Hand */}
      <div className="relative flex items-center ep-duo-greet-left">
        <div
          className="rounded-full p-[2px] shadow-md"
          style={{
            backgroundColor: "rgba(var(--duo-left-rgb, 139, 92, 246), 0.45)",
            boxShadow: "0 0 0 1px rgba(255,255,255,0.16)",
          }}
        >
          <ProfileAvatar avatarId={leftAvatarId} size={avatarSize} />
        </div>
        <AppDuoHandIcon
          size={18}
          className="ep-duo-hand-left -ml-2 -mt-4 drop-shadow-[0_2px_6px_rgba(0,0,0,0.65)]"
        />
        <span className="sr-only">{leftName}</span>
      </div>

      {/* Center High-Five Spark */}
      <AppDuoSparkIcon
        size={22}
        className="ep-duo-spark -mx-1.5 -mt-5 shrink-0"
      />

      {/* Right Character + High-Five Hand */}
      <div className="relative flex items-center ep-duo-greet-right">
        <AppDuoHandIcon
          size={18}
          className="ep-duo-hand-right -mr-2 -mt-4 drop-shadow-[0_2px_6px_rgba(0,0,0,0.65)] scale-x-[-1]"
        />
        <div
          className="rounded-full p-[2px] shadow-md"
          style={{
            backgroundColor: "rgba(var(--duo-right-rgb, 56, 189, 248), 0.45)",
            boxShadow: "0 0 0 1px rgba(255,255,255,0.16)",
          }}
        >
          <ProfileAvatar avatarId={rightAvatarId} size={avatarSize} />
        </div>
        <span className="sr-only">{rightName}</span>
      </div>
    </div>
  );
}

export const WatchTogetherCard = memo(function WatchTogetherCard({
  card,
  myName,
  myAvatarId,
  peerName,
  peerAvatarId,
}: {
  card: WatchTogetherCardPayload;
  myName: string;
  myAvatarId: AvatarId;
  peerName: string;
  peerAvatarId: AvatarId;
}) {
  const [replayKey, setReplayKey] = useState(0);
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
        <div className="text-[11px] text-secondary mt-0.5 truncate" dir="auto">
          {myName} &amp; {peerName}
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

export const WatchTogetherStatsPopover = memo(function WatchTogetherStatsPopover({
  record,
  myName,
  myAvatarId,
  peerName,
  peerAvatarId,
  onShare,
  sharingDisabled,
  sharedJustNow,
}: {
  record: WatchTogetherRecord;
  myName: string;
  myAvatarId: AvatarId;
  peerName: string;
  peerAvatarId: AvatarId;
  onShare: () => void;
  sharingDisabled: boolean;
  sharedJustNow: boolean;
}) {
  const [replayKey, setReplayKey] = useState(0);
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
      className="ep-glass-submenu anim-pop-in absolute right-0 top-9 z-40 w-64 rounded-2xl p-3 shadow-2xl"
    >
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-white/55">
          Watch Together
        </span>
        <span className="rounded-full bg-accent/20 border border-accent/35 px-2 py-0.5 text-[10px] font-medium text-accent-bright">
          {milestone.label}
        </span>
      </div>

      <button
        type="button"
        onClick={() => {
          setReplayKey((k) => k + 1);
          playSoundCue("duoHighFive");
        }}
        className="w-full rounded-xl py-1 hover:bg-white/[0.04] transition-colors cursor-pointer"
        title="Tap to high-five"
      >
        <DuoGreetingStage
          leftAvatarId={myAvatarId}
          rightAvatarId={peerAvatarId}
          leftName={myName}
          rightName={peerName}
          replayKey={replayKey}
          compact
        />
      </button>

      <div className="text-center mt-0.5">
        <div className="text-[18px] font-bold text-white leading-tight">
          {formatWatchTogetherDuration(record.totalSeconds)}
        </div>
        <div className="text-[11px] text-secondary truncate mt-0.5" dir="auto">
          Watched with {peerName}
        </div>
      </div>

      <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-center">
        <div className="rounded-xl bg-white/[0.04] border border-white/[0.06] py-1.5 px-1">
          <div className="text-[12px] font-semibold text-white">{record.sessionsCount}</div>
          <div className="text-[9.5px] text-secondary">Sessions</div>
        </div>
        <div className="rounded-xl bg-white/[0.04] border border-white/[0.06] py-1.5 px-1">
          <div className="text-[12px] font-semibold text-white">
            {record.recentTitleKeys.length}
          </div>
          <div className="text-[9.5px] text-secondary">Titles</div>
        </div>
        <div className="rounded-xl bg-white/[0.04] border border-white/[0.06] py-1.5 px-1">
          <div className="text-[12px] font-semibold text-white">
            {record.longestSessionSeconds >= 60
              ? formatWatchTogetherDuration(record.longestSessionSeconds)
              : "<1m"}
          </div>
          <div className="text-[9.5px] text-secondary">Best</div>
        </div>
      </div>

      <button
        type="button"
        disabled={sharingDisabled}
        onClick={onShare}
        className="mt-2.5 w-full ep-glass-primary-pill ep-press h-8 rounded-xl text-[11.5px] font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-55"
      >
        <span>{sharedJustNow ? "Shared in Chat ✓" : "Share in Chat"}</span>
      </button>
    </div>
  );
});
