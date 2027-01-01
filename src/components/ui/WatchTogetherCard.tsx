import { memo, useState, type CSSProperties } from "react";
import { getOrCreateWatcherIdentity } from "../../lib/presence";
import { useI18n } from "../../i18n";
import { formatPlural } from "../../i18n/plural";
import { GlassHoverTip } from "./GlassHoverTip";
import { playSoundCue } from "../../lib/soundEffects";
import {
  formatWatchTogetherDuration,
  getWatchTogetherMilestone,
  type WatchTogetherCardPayload,
  type WatchTogetherRecord,
} from "../../lib/watchTogether";
import {
  AppCelebrationStarIcon,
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
  const avatarSize = compact ? 32 : 40;
  const ringDim = avatarSize + 4;
  return (
    <div
      key={replayKey}
      dir="ltr"
      className={`relative flex items-center justify-center select-none ${
        compact ? "gap-3.5 pt-1.5 pb-0.5" : "gap-8 pt-2 pb-1"
      }`}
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
        <span
          className={`ep-duo-hand-left pointer-events-none absolute drop-shadow-[0_2px_6px_rgba(0,0,0,0.65)] ${
            compact ? "-right-2 -top-1" : "-right-3 -top-1.5"
          }`}
        >
          <AppDuoHandIcon size={compact ? 13 : 17} />
        </span>
        <span className="sr-only">{leftName}</span>
      </div>

      {/* Center High-Five Spark */}
      <span
        className={`ep-duo-spark pointer-events-none absolute left-1/2 -translate-x-1/2 ${
          compact ? "-top-0.5" : "top-0"
        }`}
      >
        <AppDuoSparkIcon size={compact ? 15 : 20} />
      </span>

      {/* Right Character + High-Five Hand */}
      <div className="relative shrink-0 ep-duo-greet-right">
        <span
          className={`ep-duo-hand-right pointer-events-none absolute drop-shadow-[0_2px_6px_rgba(0,0,0,0.65)] ${
            compact ? "-left-2 -top-1" : "-left-3 -top-1.5"
          }`}
        >
          <span className="inline-block -scale-x-100">
            <AppDuoHandIcon size={compact ? 13 : 17} />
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

function CelebrationConfetti({ replayKey }: { replayKey: number }) {
  return (
    <div
      key={replayKey}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      {/* Top-left 4-point star */}
      <span
        className="ep-wt-confetti absolute -left-1.5 -top-1.5 text-amber-200/90 inline-flex"
        style={{ "--cx": "-3px", "--cy": "-4px", "--cr": "-16deg", animationDelay: "30ms" } as CSSProperties}
      >
        <AppCelebrationStarIcon size={12} />
      </span>
      {/* Top-right confetti pill */}
      <span
        className="ep-wt-confetti absolute right-3 -top-1.5 h-1.5 w-3 rounded-full bg-violet-300/90"
        style={{ "--cx": "4px", "--cy": "-4px", "--cr": "26deg", animationDelay: "70ms" } as CSSProperties}
      />
      {/* Right-edge star */}
      <span
        className="ep-wt-confetti absolute -right-1.5 top-4 text-sky-300/85 inline-flex"
        style={{ "--cx": "4px", "--cy": "-2px", "--cr": "22deg", animationDelay: "110ms" } as CSSProperties}
      >
        <AppCelebrationStarIcon size={11} />
      </span>
      {/* Bottom-right rose streamer */}
      <span
        className="ep-wt-confetti absolute -right-1 bottom-2 h-1.5 w-2.5 rounded-full bg-rose-300/85"
        style={{ "--cx": "3px", "--cy": "3px", "--cr": "-28deg", animationDelay: "90ms" } as CSSProperties}
      />
      {/* Bottom-left gold dot */}
      <span
        className="ep-wt-confetti absolute left-4 -bottom-1 h-1.5 w-1.5 rounded-full bg-amber-200/85"
        style={{ "--cx": "-3px", "--cy": "3px", "--cr": "12deg", animationDelay: "60ms" } as CSSProperties}
      />
    </div>
  );
}

function formatSessionsLabel(locale: "en" | "ar", n: number): string {
  return formatPlural(
    locale,
    n,
    locale === "ar"
      ? {
          one: "سهرة واحدة",
          two: "سهرتان",
          few: "{count} سهرات",
          many: "{count} سهرة",
          other: "{count} سهرة",
        }
      : {
          one: "{count} night",
          other: "{count} nights",
        },
  );
}

function formatTitlesLabel(locale: "en" | "ar", n: number): string {
  return formatPlural(
    locale,
    n,
    locale === "ar"
      ? {
          one: "عمل واحد",
          two: "عملان",
          few: "{count} أعمال",
          many: "{count} عملاً",
          other: "{count} عمل",
        }
      : {
          one: "{count} title",
          other: "{count} titles",
        },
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
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const [replayKey, setReplayKey] = useState(0);
  const resolvedMyWatcherId = myWatcherId ?? getOrCreateWatcherIdentity().watcherId;
  const milestone = getWatchTogetherMilestone(card.totalSeconds);
  const durationLabel = formatWatchTogetherDuration(card.totalSeconds);

  return (
    <div className="relative inline-block max-w-full py-1 px-1">
      <CelebrationConfetti replayKey={replayKey} />
      <button
        type="button"
        onClick={() => {
          setReplayKey((k) => k + 1);
          playSoundCue("duoHighFive");
        }}
        className="ep-watch-together-card relative w-[252px] max-w-full rounded-[20px] px-3 py-2.5 text-start cursor-pointer block"
        dir={dir}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="shrink-0">
            <DuoGreetingStage
              leftAvatarId={myAvatarId}
              rightAvatarId={peerAvatarId}
              leftName={myName}
              rightName={peerName}
              replayKey={replayKey}
              compact
              bare
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-1.5 flex-wrap">
              <span dir="ltr" className="font-display text-[19px] font-bold tracking-[-0.025em] leading-none text-white num">
                {durationLabel}
              </span>
              <span className="text-[10px] font-medium text-accent-soft/90 truncate">
                {milestone.label}
              </span>
            </div>

            <div className="mt-1 flex items-center gap-1 text-[11px] font-medium text-white/85 min-w-0">
              <span className="inline-flex items-center gap-[2px] min-w-0">
                <span dir="auto" className="truncate">{myName}</span>
                <VerifiedBadge watcherId={resolvedMyWatcherId} username={myName} size="xs" />
              </span>
              <span className="text-white/35 shrink-0">{isAr ? "و" : "&"}</span>
              <span className="inline-flex items-center gap-[2px] min-w-0">
                <span dir="auto" className="truncate">{peerName}</span>
                <VerifiedBadge watcherId={peerWatcherId} username={peerName} size="xs" />
              </span>
            </div>

            <div className="mt-0.5 text-[10px] text-white/45 num truncate">
              {`${formatSessionsLabel(locale, card.sessionsCount)} · ${formatTitlesLabel(locale, card.titlesCount)}`}
            </div>
          </div>
        </div>
      </button>
    </div>
  );
});

function DurationDisplay({ totalSeconds }: { totalSeconds: number }) {
  const formatted = formatWatchTogetherDuration(totalSeconds);
  const parts = formatted.split(" ");

  return (
    <div
      dir="ltr"
      className="inline-flex items-baseline justify-center gap-2 font-display num select-none"
      aria-label={formatted}
    >
      {parts.map((part, idx) => {
        const match = /^(\d+)([a-z]+)$/i.exec(part);
        if (!match) {
          return (
            <span
              key={idx}
              className="text-[34px] font-bold tracking-[-0.03em] leading-none ep-stat-gradient-text"
            >
              {part}
            </span>
          );
        }
        const [, value, unit] = match;
        return (
          <span key={idx} className="inline-flex items-baseline">
            <span className="text-[34px] font-bold tracking-[-0.03em] leading-none ep-stat-gradient-text">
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
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const [replayKey, setReplayKey] = useState(0);
  const [statsOpen, setStatsOpen] = useState(false);
  const leftRgb = resolveAvatarAccentRgb(myAvatarId);
  const rightRgb = resolveAvatarAccentRgb(peerAvatarId);
  const milestone = getWatchTogetherMilestone(record.totalSeconds);

  return (
    <div
      dir={dir}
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
        <div className="mt-1 flex items-center justify-center gap-1 text-[12px] font-medium text-white/80 min-w-0">
          <span className="truncate">
            {isAr ? (
              <>
                أنت و <bdi dir="auto">{peerName}</bdi>
              </>
            ) : (
              <>
                You &amp; <bdi dir="auto">{peerName}</bdi>
              </>
            )}
          </span>
          <VerifiedBadge watcherId={peerWatcherId} username={peerName} size="xs" />
          <span className="text-white/30">·</span>
          <span className="text-accent-soft/90 shrink-0">{milestone.label}</span>
        </div>
      </div>

      {/* Middle: Bare High-Five Characters */}
      <GlassHoverTip label={isAr ? "اضغط للتحية!" : "Tap to high-five!"} className="block w-full mt-2">
        <button
          type="button"
          onClick={() => {
            setReplayKey((k) => k + 1);
            playSoundCue("duoHighFive");
          }}
          className="w-full rounded-xl py-1 hover:bg-white/[0.03] transition-colors cursor-pointer"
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
      </GlassHoverTip>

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
              direction={isAr ? "left" : "right"}
              className={`transition-transform duration-250 ease-[var(--spring-fluid)] ${
                statsOpen ? (isAr ? "-rotate-90" : "rotate-90") : ""
              }`}
            />
            <span>{isAr ? "الإحصائيات" : "Stats"}</span>
          </button>

          <span className="h-3 w-px bg-white/[0.12]" aria-hidden="true" />

          <button
            type="button"
            disabled={sharingDisabled}
            onClick={onShare}
            className="ep-glass-accent-pill ep-press h-7 px-3.5 rounded-full text-[11.5px] font-medium text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <AppWatchTogetherIcon size={12} className="text-accent-soft shrink-0" />
            <span>
              {sharedJustNow
                ? isAr
                  ? "تمت المشاركة!"
                  : "Shared!"
                : isAr
                  ? "مشاركة اللحظة"
                  : "Share moment"}
            </span>
          </button>
        </div>

        <AnimatedCollapse open={statsOpen} variant="liquid" durationMs={260} innerClassName="pt-2.5">
          <div className="flex items-center justify-center gap-6 px-2">
            <div className="flex flex-col items-center">
              <span className="font-display text-[15px] font-semibold text-white/95 leading-tight num">
                {record.sessionsCount}
              </span>
              <span className="text-[10.5px] text-white/45 mt-0.5">
                {formatPlural(
                  locale,
                  record.sessionsCount,
                  isAr
                    ? {
                        one: "سهرة",
                        two: "سهرتان",
                        few: "سهرات",
                        many: "سهرة",
                        other: "سهرة",
                      }
                    : { one: "night", other: "nights" },
                )}
              </span>
            </div>
            <div className="flex flex-col items-center">
              <span className="font-display text-[15px] font-semibold text-white/95 leading-tight num">
                {record.recentTitleKeys.length}
              </span>
              <span className="text-[10.5px] text-white/45 mt-0.5">
                {formatPlural(
                  locale,
                  record.recentTitleKeys.length,
                  isAr
                    ? {
                        one: "عمل",
                        two: "عملان",
                        few: "أعمال",
                        many: "عملاً",
                        other: "عمل",
                      }
                    : { one: "title", other: "titles" },
                )}
              </span>
            </div>
            <div className="flex flex-col items-center">
              <span
                dir={record.longestSessionSeconds >= 60 ? "ltr" : dir}
                className="font-display text-[15px] font-semibold text-white/95 leading-tight num"
              >
                {record.longestSessionSeconds >= 60
                  ? formatWatchTogetherDuration(record.longestSessionSeconds)
                  : isAr
                    ? "<1د"
                    : "<1m"}
              </span>
              <span className="text-[10.5px] text-white/45 mt-0.5">
                {isAr ? "الأطول" : "longest"}
              </span>
            </div>
          </div>
        </AnimatedCollapse>
      </div>
    </div>
  );
});
