import { memo, useEffect, useRef, useState } from "react";
import { maskPeerDisplayName } from "../../lib/syncController";
import { useAppStore } from "../../store/useAppStore";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useI18n } from "../../i18n";
import { AppHeadphonesIcon, AppMicIcon, AppVoiceWaveIcon } from "./AppIcons";
import { ProfileAvatar, resolvePeerAvatarId, type AvatarId } from "./ProfileAvatar";

interface StageSpeakerOverlayProps {
  enabled: boolean;
  speakers: readonly string[];
  localUsername: string;
  localAvatarId: AvatarId;
  peerAvatars?: Record<string, AvatarId>;
  localSpeaking?: boolean;
  localMuted?: boolean;
  localDeafened?: boolean;
  localCaptureHealthy?: boolean;
  offsetBelowTitleCard?: boolean;
}

interface AnimatedSpeaker {
  name: string;
  key: string;
  exiting: boolean;
}

const HOLD_MS = 420;
const EXIT_MS = 160;

/**
 * Passive top-left speaker pills shown when panels are hidden (fullscreen or idle chrome),
 * using a short trailing hold and spring pop-out so brief pauses between words do not flicker.
 */
export const StageSpeakerOverlay = memo(function StageSpeakerOverlay({
  enabled,
  speakers,
  localUsername,
  localAvatarId,
  peerAvatars,
  localSpeaking = false,
  localMuted = false,
  localDeafened = false,
  localCaptureHealthy = true,
  offsetBelowTitleCard = false,
}: StageSpeakerOverlayProps) {
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const [rendered, setRendered] = useState<AnimatedSpeaker[]>([]);
  const holdTimersRef = useRef<Record<string, number>>({});
  const exitTimersRef = useRef<Record<string, number>>({});

  useEffect(() => {
    return () => {
      for (const id of Object.values(holdTimersRef.current)) window.clearTimeout(id);
      for (const id of Object.values(exitTimersRef.current)) window.clearTimeout(id);
      holdTimersRef.current = {};
      exitTimersRef.current = {};
    };
  }, []);

  useEffect(() => {
    const selfKey = localUsername.trim().toLowerCase();
    const activeList = enabled
      ? speakers.filter((n) => n.trim().toLowerCase() !== selfKey).slice(0, 4)
      : [];
    const activeKeys = new Set(activeList.map((n) => n.trim().toLowerCase()));

    // Cancel pending hold/exit timers for anyone who resumed speaking
    for (const key of activeKeys) {
      if (holdTimersRef.current[key] !== undefined) {
        window.clearTimeout(holdTimersRef.current[key]);
        delete holdTimersRef.current[key];
      }
      if (exitTimersRef.current[key] !== undefined) {
        window.clearTimeout(exitTimersRef.current[key]);
        delete exitTimersRef.current[key];
      }
    }

    setRendered((prev) => {
      const next: AnimatedSpeaker[] = [];
      for (const entry of prev) {
        if (activeKeys.has(entry.key)) {
          next.push(entry.exiting ? { ...entry, exiting: false } : entry);
        } else {
          next.push(entry);
        }
      }
      for (const name of activeList) {
        const key = name.trim().toLowerCase();
        if (key && !next.some((e) => e.key === key)) {
          const activeCount = next.filter((e) => !e.exiting).length;
          if (activeCount < 4) {
            next.push({ name, key, exiting: false });
          }
        }
      }
      return next;
    });
  }, [enabled, speakers, localUsername]);

  // Schedule trailing hold -> exit -> remove for speakers no longer active
  useEffect(() => {
    const selfKey = localUsername.trim().toLowerCase();
    const activeKeys = new Set(
      (enabled ? speakers.filter((n) => n.trim().toLowerCase() !== selfKey).slice(0, 4) : []).map(
        (n) => n.trim().toLowerCase(),
      ),
    );
    for (const entry of rendered) {
      if (
        !activeKeys.has(entry.key) &&
        !entry.exiting &&
        holdTimersRef.current[entry.key] === undefined
      ) {
        const delay = enabled ? HOLD_MS : 0;
        const entryKey = entry.key;
        holdTimersRef.current[entryKey] = window.setTimeout(() => {
          delete holdTimersRef.current[entryKey];
          setRendered((list) =>
            list.map((item) => (item.key === entryKey ? { ...item, exiting: true } : item)),
          );
          exitTimersRef.current[entryKey] = window.setTimeout(() => {
            delete exitTimersRef.current[entryKey];
            setRendered((list) => list.filter((item) => item.key !== entryKey));
          }, EXIT_MS);
        }, delay);
      }
    }
  }, [rendered, enabled, speakers, localUsername]);

  const showSelfChip =
    enabled && (!localCaptureHealthy || localDeafened || localMuted || localSpeaking);
  const selfPresence = useAnimatedPresence(showSelfChip, EXIT_MS);

  if (rendered.length === 0 && !selfPresence.mounted) return null;

  return (
    <div
      dir={dir}
      aria-live="polite"
      className={`pointer-events-none absolute left-4 z-[38] flex flex-wrap items-center gap-1.5 transition-[top] duration-200 ${
        offsetBelowTitleCard ? "top-[104px]" : "top-4"
      }`}
    >
      {selfPresence.mounted && (
        <div
          data-glass-region="true"
          className={`ep-glass-liquid-pill h-8 ps-[5px] pe-3 rounded-full inline-flex items-center gap-2 text-xs font-medium ${
            selfPresence.exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in"
          } ${
            !localCaptureHealthy
              ? "text-warn"
              : localDeafened || localMuted
                ? "text-bad/95 opacity-85"
                : "text-white"
          }`}
        >
          <ProfileAvatar avatarId={localAvatarId} size={22} className="shrink-0" />
          <span className="truncate max-w-[100px]">
            {!localCaptureHealthy
              ? isAr
                ? "تنبيه الميكروفون"
                : "Mic Alert"
              : localDeafened
                ? isAr
                  ? "مكتوم"
                  : "Deafened"
                : localMuted
                  ? isAr
                    ? "صامت"
                    : "Muted"
                  : isAr
                    ? "أنت"
                    : "You"}
          </span>
          {!localCaptureHealthy ? (
            <AppMicIcon muted={localMuted} speaking={false} size={12} className="shrink-0 text-warn" />
          ) : localDeafened ? (
            <AppHeadphonesIcon deafened size={12} className="shrink-0 text-bad" />
          ) : localMuted ? (
            <AppMicIcon muted size={12} className="shrink-0 text-bad" />
          ) : (
            <AppVoiceWaveIcon active speaking={localSpeaking} size={12} className="shrink-0" />
          )}
        </div>
      )}
      {rendered.map((speaker) => {
        const displayName = maskPeerDisplayName(
          speaker.name,
          hideParticipants,
          isAr,
          localUsername,
        );
        const speakerAvatar = resolvePeerAvatarId(
          speaker.name,
          localUsername,
          localAvatarId,
          peerAvatars,
        );
        return (
          <div
            key={speaker.key}
            data-glass-region="true"
            className={`${
              speaker.exiting ? "anim-pop-out" : "anim-pop-in"
            } ep-glass-liquid-pill h-8 ps-[5px] pe-3 rounded-full inline-flex items-center gap-2 text-xs font-medium text-white`}
          >
            {hideParticipants ? (
              <span
                aria-hidden="true"
                className="h-[22px] w-[22px] rounded-full bg-white/15 shrink-0"
              />
            ) : (
              <ProfileAvatar
                avatarId={speakerAvatar}
                size={22}
                className="shrink-0"
              />
            )}
            <span className="truncate max-w-[120px]">{displayName}</span>
            <AppVoiceWaveIcon active speaking={!speaker.exiting} size={12} className="shrink-0" />
          </div>
        );
      })}
    </div>
  );
});
