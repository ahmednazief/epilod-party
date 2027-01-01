import { memo, useEffect, useMemo } from "react";
import {
  mpvSetAspectMode,
  mpvSetAudioDelay,
  mpvSetPause,
  mpvSetSpeed,
  mpvSetStreamShaders,
  mpvSetVolume,
  safeMpvCall,
  streamViewerSetAudioOnly,
  type AspectMode,
} from "../lib/mpv";
import {
  AUDIO_DELAY_MAX_SECS,
  AUDIO_DELAY_MIN_SECS,
  AUDIO_DELAY_STEP_SECS,
  clampAudioDelaySecs,
  formatAudioDelayMs,
  saveAudioDelayForFile,
} from "../lib/audioDelay";
import {
  selectAudioTrackOption,
  setMutePlayback,
  toggleDialogueBoost,
  toggleLoopPlayback,
  toggleMutePlayback,
} from "../lib/playerActions";
import { canChangePlaybackSpeed } from "../lib/syncSpeedGuard";
import { resolveEffectiveUsername } from "../lib/syncController";
import { syncSendPartyBrb, syncSetPartySpeed, syncUserPause } from "../lib/syncplay";
import { createLeadingTrailingThrottle } from "../lib/throttle";
import { buildAudioTrackOptions } from "../lib/tracks";
import { useAppStore } from "../store/useAppStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useStreamStore } from "../store/useStreamStore";
import { useSyncStore } from "../store/useSyncStore";
import { useI18n } from "../i18n";
import {
  AppCheckIcon,
  AppLockIcon,
  AppRepeatIcon,
  AppStreamAnimeIcon,
  AppStreamAudioSubIcon,
  AppStreamSharpenIcon,
  AppVoiceWaveIcon,
} from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { GlassSwitchTrack } from "./ui/GlassSwitch";
import { PlayerVolumeIcon } from "./ui/PlayerIcons";
import { Scrubber } from "./ui/Scrubber";
import { SegmentedTabs } from "./ui/SegmentedTabs";

const SPEED_PRESETS = [0.75, 1.0, 1.25, 1.5, 2.0] as const;

const FRAME_PILLS: ReadonlyArray<{ value: AspectMode; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "16:9", label: "16:9" },
  { value: "21:9", label: "21:9" },
  { value: "4:3", label: "4:3" },
  { value: "fill", label: "Fill" },
];

export const PlaybackPanel = memo(function PlaybackPanel() {
  const { dir, locale, t } = useI18n();
  const isAr = locale === "ar";
  const loaded = usePlayerStore((s) => s.loaded);
  const streamRole = useStreamStore((s) => s.role);
  const shaderCasFsr = useStreamStore((s) => s.shaderCasFsr);
  const shaderAnime4k = useStreamStore((s) => s.shaderAnime4k);
  const audioOnlyEmergency = useStreamStore((s) => s.audioOnlyEmergency);
  const setShaderCasFsr = useStreamStore((s) => s.setShaderCasFsr);
  const setShaderAnime4k = useStreamStore((s) => s.setShaderAnime4k);
  const setAudioOnlyEmergency = useStreamStore((s) => s.setAudioOnlyEmergency);
  const muted = usePlayerStore((s) => s.muted);
  const volume = usePlayerStore((s) => s.volume);
  const dialogueBoost = usePlayerStore((s) => s.dialogueBoost);
  const audioDelaySecs = usePlayerStore((s) => s.audioDelaySecs);
  const durationSecs = usePlayerStore((s) => s.durationSecs);
  const speed = usePlayerStore((s) => s.speed);
  const looping = usePlayerStore((s) => s.looping);
  const aspectMode = usePlayerStore((s) => s.aspectMode);
  const tracks = usePlayerStore((s) => s.tracks);

  const selectedFileName = useAppStore((s) => s.selectedFileName);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const setAudioDelaySecs = usePlayerStore((s) => s.setAudioDelaySecs);
  const setSpeed = usePlayerStore((s) => s.setSpeed);
  const setAspectMode = usePlayerStore((s) => s.setAspectMode);
  const syncStatus = useSyncStore((s) => s.status);
  const syncConnected = syncStatus.state === "connected";
  const timelineScale = useSyncStore((s) => s.timelineScale);
  const pushNote = useNotificationStore((s) => s.push);

  const throttledVol = useMemo(
    () =>
      createLeadingTrailingThrottle((v: number) => {
        safeMpvCall(mpvSetVolume(v), "mpvSetVolume");
      }, 60),
    [],
  );

  const throttledAudioDelay = useMemo(
    () =>
      createLeadingTrailingThrottle((delaySecs: number) => {
        safeMpvCall(mpvSetAudioDelay(delaySecs), "mpvSetAudioDelay");
      }, 60),
    [],
  );

  useEffect(
    () => () => {
      throttledVol.cancel();
      throttledAudioDelay.cancel();
    },
    [throttledVol, throttledAudioDelay],
  );

  const applyAudioDelay = (nextRaw: number) => {
    const next = clampAudioDelaySecs(nextRaw);
    setAudioDelaySecs(next);
    throttledAudioDelay.call(next);
    if (durationSecs > 0) {
      saveAudioDelayForFile(selectedFileName, durationSecs, next);
    }
  };

  const audioOptions = buildAudioTrackOptions(tracks);
  const audioCount = audioOptions.filter((o) => o.track !== null).length;
  const selectedAudio = tracks.find((t) => t.type === "audio" && t.selected);
  const currentAudioVal = selectedAudio ? String(selectedAudio.id) : "none";
  const syncedSpeedLabel =
    Math.abs(timelineScale - 1.0) > 0.001 ? `${timelineScale.toFixed(3)}×` : "1.0×";
  const partySpeed = useSyncStore((s) => s.partySpeed);
  const partyBrb = useSyncStore((s) => s.partyBrb);
  const roomControl = useSyncStore((s) => s.roomControl);
  const canControlPartySpeed =
    !syncConnected ||
    !roomControl.hostControlActive ||
    roomControl.localIsHost ||
    roomControl.localIsAdmin;

  const handleSpeedClick = (nextSpeed: number) => {
    if (syncConnected) {
      if (!canControlPartySpeed) {
        pushNote(
          "info",
          isAr
            ? `المضيف أو المشرف فقط يمكنه تغيير سرعة الغرفة (${partySpeed.toFixed(2)}×).`
            : `Only the host or an admin can change Party Speed (${partySpeed.toFixed(2)}×).`,
        );
        return;
      }
      useSyncStore.getState().setPartySpeed(nextSpeed);
      setSpeed(nextSpeed);
      safeMpvCall(mpvSetSpeed(nextSpeed * timelineScale), "mpvSetSpeed");
      void syncSetPartySpeed(nextSpeed).catch(() => {});
      return;
    }
    if (!canChangePlaybackSpeed(syncConnected, nextSpeed, timelineScale)) {
      pushNote(
        "info",
        isAr
          ? `تبقى سرعة التشغيل متزامنة على ${syncedSpeedLabel} أثناء المشاهدة مع الآخرين.`
          : `Playback speed stays synced at ${syncedSpeedLabel} while watching with peers.`,
      );
      return;
    }
    setSpeed(nextSpeed);
    safeMpvCall(mpvSetSpeed(nextSpeed), "mpvSetSpeed");
  };

  return (
    <div dir={dir} role="menu" aria-label={isAr ? "خيارات الصوت والتشغيل" : "Audio and playback options"} className="flex flex-col gap-4">
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={muted}
        onClick={() => toggleMutePlayback()}
        className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-2 text-start text-xs text-primary/95 hover:text-white cursor-pointer"
      >
        <span className="flex items-center gap-3 min-w-0">
          <span className="w-4 h-4 flex items-center justify-center shrink-0 text-secondary">
            <PlayerVolumeIcon muted={muted} size={14} />
          </span>
          <span className="truncate">{isAr ? "كتم الصوت" : "Mute Audio"}</span>
        </span>
        <GlassSwitchTrack checked={muted} size="sm" />
      </button>

      <div className="px-3 flex items-center gap-2.5">
        <span className="text-[11px] font-medium text-secondary shrink-0">
          {isAr ? "الصوت" : "Volume"}
        </span>
        <Scrubber
          className="flex-1"
          ariaLabel={isAr ? "مستوى الصوت" : "Playback volume"}
          value={muted ? 0 : volume}
          min={0}
          max={130}
          step={1}
          tooltipPlacement="top"
          tooltipVariant="plain"
          formatTooltip={(v) => `${Math.round(v)}%`}
          onChange={(v) => {
            const rounded = Math.round(v);
            if (muted && rounded > 0) {
              setMutePlayback(false, { flash: false });
            }
            setVolume(rounded);
            throttledVol.call(rounded);
          }}
          onCommit={(v) => {
            throttledVol.cancel();
            const rounded = Math.round(v);
            setVolume(rounded);
            safeMpvCall(mpvSetVolume(rounded), "mpvSetVolume");
          }}
        />
        <span className="num text-[11px] font-medium text-white/60 w-9 text-end shrink-0">
          {muted ? "0%" : `${Math.round(volume)}%`}
        </span>
      </div>

      <GlassHoverTip
        label={isAr ? "تعزيز الحوار · الوضع الليلي" : "Dialogue Boost · Night Mode"}
        detail={
          isAr
            ? "يوازن بين الحوار الهادئ ومشاهد الحركة العالية (dynaudnorm)"
            : "Balances quiet speech and loud action (dynaudnorm)"
        }
      >
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={dialogueBoost}
          onClick={() => toggleDialogueBoost()}
          className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-2 text-start text-xs text-primary/95 hover:text-white cursor-pointer"
        >
          <span className="flex items-center gap-3 min-w-0">
            <span className="w-4 h-4 flex items-center justify-center shrink-0 text-secondary">
              <AppVoiceWaveIcon active={dialogueBoost} size={14} />
            </span>
            <span className="truncate">{isAr ? "تعزيز الحوار" : "Dialogue Boost"}</span>
          </span>
          <GlassSwitchTrack checked={dialogueBoost} size="sm" />
        </button>
      </GlassHoverTip>

      <div className="space-y-2">
        <div className="px-3 flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
          <span>{isAr ? "مسار الصوت" : "Audio Track"}</span>
          {loaded && (
            <span className="num text-white/40">
              {muted ? (isAr ? "مكتوم" : "Muted") : audioCount}
            </span>
          )}
        </div>

        {!loaded ? (
          <div className="px-3 py-1.5 text-xs text-muted">
            {isAr ? "افتح فيديو لتبديل مسار الصوت" : "Open a video to switch audio tracks"}
          </div>
        ) : (
          <div className="ep-menu-scroll max-h-40 overflow-y-auto overflow-x-hidden pr-1 space-y-1.5">
            {audioOptions.map((opt) => {
              const active = opt.value === currentAudioVal;
              const t = opt.track;
              const primaryLabel = t
                ? t.title?.trim() ||
                  (t.lang
                    ? isAr
                      ? `صوت ${t.lang.trim().toUpperCase()}`
                      : `${t.lang.trim().toUpperCase()} Audio`
                    : isAr
                      ? `مسار صوت ${t.id}`
                      : `Audio Track ${t.id}`)
                : (isAr ? "مكتوم / إيقاف" : "Mute / Off");
              const metaTags: string[] = [];
              if (t?.title?.trim() && t.lang?.trim()) {
                metaTags.push(t.lang.trim().toUpperCase());
              }
              if (t?.codec?.trim()) {
                metaTags.push(t.codec.trim().toUpperCase());
              }
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  data-active={active}
                  onClick={() => {
                    const aid = opt.value === "none" ? null : Number(opt.value);
                    selectAudioTrackOption(aid);
                  }}
                  className={`ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-2 text-start text-xs cursor-pointer ${
                    active ? "text-white font-medium" : "text-primary/90 hover:text-white"
                  }`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <span className="w-4 h-4 flex items-center justify-center shrink-0 text-secondary">
                      {active ? (
                        <AppCheckIcon size={14} className="text-ok" />
                      ) : t ? (
                        <span className="h-1.5 w-1.5 rounded-full bg-white/25" aria-hidden="true" />
                      ) : (
                        <PlayerVolumeIcon muted size={13} className="opacity-70" />
                      )}
                    </span>
                    <span className="truncate">{primaryLabel}</span>
                  </span>
                  {metaTags.length > 0 && (
                    <span className="text-[10px] num font-medium text-white/55 shrink-0">
                      {metaTags.join(" · ")}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <div className="px-3 flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
          <span>
            {syncConnected
              ? (isAr ? "سرعة الغرفة" : "Party Speed")
              : (isAr ? "سرعة التشغيل" : "Playback Speed")}
          </span>
          {syncConnected && (
            <GlassHoverTip
              label={
                canControlPartySpeed
                  ? isAr
                    ? "سرعة غرفة متزامنة"
                    : "Synced Party Speed"
                  : isAr
                    ? "السرعة مقفلة على المضيف"
                    : "Speed locked to host"
              }
              detail={
                canControlPartySpeed
                  ? isAr
                    ? "يغيّر سرعة التشغيل لجميع أعضاء الغرفة"
                    : "Changes playback speed for everyone in the room"
                  : isAr
                    ? "المضيف أو المشرف فقط يمكنه تغيير سرعة الغرفة"
                    : "Only the host or an admin can change Party Speed"
              }
            >
              <span className="inline-flex items-center gap-1 text-accent-soft normal-case tracking-normal font-medium cursor-default">
                {!canControlPartySpeed && <AppLockIcon size={11} />}
                {isAr
                  ? partySpeed === 1
                    ? "1× متزامنة"
                    : `${partySpeed}× متزامنة`
                  : partySpeed === 1
                    ? "1× Synced"
                    : `${partySpeed}× Synced`}
              </span>
            </GlassHoverTip>
          )}
        </div>
        <SegmentedTabs
          ariaLabel={isAr ? "سرعة التشغيل" : "Playback speed"}
          size="sm"
          fullWidth
          value={loaded ? String(SPEED_PRESETS.find((p) => Math.abs((syncConnected ? partySpeed : speed) - p) < 0.01) ?? 1) : null}
          items={SPEED_PRESETS.map((preset) => ({
            value: String(preset),
            label: preset === 1 ? "1×" : `${preset}×`,
            disabled: !loaded || (syncConnected && !canControlPartySpeed),
          }))}
          onChange={(val) => handleSpeedClick(Number(val))}
        />
        {syncConnected && loaded && (
          <button
            type="button"
            onClick={() => {
              const cur = useSyncStore.getState().partyBrb;
              const nextActive = !cur?.active;
              useSyncStore.getState().setPartyBrb(
                nextActive
                  ? {
                      active: true,
                      by: resolveEffectiveUsername(useSyncStore.getState().status, useAppStore.getState().username),
                      durationSecs: 300,
                      countdownSecs: 3,
                      endsAtMs: Date.now() + 300_000,
                    }
                  : null,
              );
              if (nextActive) {
                const p = usePlayerStore.getState();
                if (p.loaded && !p.paused) {
                  p.setPaused(true);
                  safeMpvCall(mpvSetPause(true), "brb:pause");
                  void syncUserPause(p.positionSecs).catch(() => {});
                }
              } else {
                window.dispatchEvent(new CustomEvent("epilod:brb-resume-self"));
              }
              void syncSendPartyBrb({
                active: nextActive,
                durationSecs: nextActive ? 300 : 0,
                countdownSecs: 3,
              }).catch(() => {});
            }}
            className="ep-menu-row ep-press w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-xs text-primary/90 hover:text-white cursor-pointer"
          >
            <span>{isAr ? "استراحة الغرفة (5 دقائق)" : "Party Intermission (BRB 5m)"}</span>
            <GlassSwitchTrack checked={Boolean(partyBrb?.active)} size="sm" />
          </button>
        )}
      </div>

      <div className="space-y-2 px-3">
        <div className="flex items-center justify-between gap-2">
          <GlassHoverTip
            label={isAr ? "إزاحة الصوت المحلية" : "Local audio offset"}
            detail={
              isAr
                ? "يؤثر على صوتك أنت فقط (Ctrl+[ / Ctrl+])"
                : "Only affects your audio (Ctrl+[ / Ctrl+])"
            }
          >
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45 cursor-default">
              {isAr ? "تأخير الصوت" : "Audio Delay"}
            </span>
          </GlassHoverTip>
          <span
            dir="ltr"
            className={`text-[11px] num ${
              Math.abs(audioDelaySecs) >= 0.001 ? "text-accent-soft font-medium" : "text-muted"
            }`}
          >
            {formatAudioDelayMs(audioDelaySecs)}
          </span>
        </div>
        <div dir="ltr" className="flex items-center gap-2">
          <button
            type="button"
            disabled={!loaded || audioDelaySecs <= AUDIO_DELAY_MIN_SECS}
            onClick={() => applyAudioDelay(audioDelaySecs - AUDIO_DELAY_STEP_SECS)}
            aria-label={isAr ? "تقديم الصوت بمقدار 50 مللي ثانية" : "Audio earlier by 50ms"}
            className="ep-bar-pill ep-press h-6 px-2 rounded-full text-[10px] font-medium num text-secondary hover:text-white cursor-pointer disabled:opacity-35 disabled:pointer-events-none shrink-0"
          >
            -50ms
          </button>
          <Scrubber
            className="flex-1"
            ariaLabel={isAr ? "تأخير الصوت" : "Audio delay"}
            value={audioDelaySecs}
            min={AUDIO_DELAY_MIN_SECS}
            max={AUDIO_DELAY_MAX_SECS}
            step={AUDIO_DELAY_STEP_SECS}
            disabled={!loaded}
            tooltipPlacement="top"
            tooltipVariant="plain"
            formatTooltip={(v) => formatAudioDelayMs(v)}
            onChange={(v) => applyAudioDelay(v)}
          />
          <button
            type="button"
            disabled={!loaded || audioDelaySecs >= AUDIO_DELAY_MAX_SECS}
            onClick={() => applyAudioDelay(audioDelaySecs + AUDIO_DELAY_STEP_SECS)}
            aria-label={isAr ? "تأخير الصوت بمقدار 50 مللي ثانية" : "Audio later by 50ms"}
            className="ep-bar-pill ep-press h-6 px-2 rounded-full text-[10px] font-medium num text-secondary hover:text-white cursor-pointer disabled:opacity-35 disabled:pointer-events-none shrink-0"
          >
            +50ms
          </button>
          {Math.abs(audioDelaySecs) >= 0.001 && (
            <button
              type="button"
              disabled={!loaded}
              onClick={() => applyAudioDelay(0)}
              aria-label={isAr ? "تصفير تأخير الصوت" : "Reset audio delay"}
              className="ep-bar-pill ep-press h-6 px-2 rounded-full text-[10px] font-medium text-muted hover:text-white cursor-pointer shrink-0"
            >
              {isAr ? "تصفير" : "Reset"}
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <div className="px-3 flex items-center text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
          <span>{isAr ? "إطار الصورة" : "Picture Frame"}</span>
        </div>
        <SegmentedTabs
          ariaLabel={isAr ? "نسبة أبعاد الصورة" : "Picture frame aspect mode"}
          size="sm"
          fullWidth
          value={loaded ? aspectMode : null}
          items={FRAME_PILLS.map((item) => ({
            value: item.value,
            label: isAr
              ? item.value === "auto"
                ? "تلقائي"
                : item.value === "fill"
                  ? "ملء"
                  : item.label
              : item.label,
            disabled: !loaded,
          }))}
          onChange={(val) => {
            setAspectMode(val);
            safeMpvCall(mpvSetAspectMode(val), "mpvSetAspectMode");
          }}
        />
      </div>

      {streamRole === "viewer" && (
        <div className="space-y-1.5">
          <div className="px-3 flex items-center text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
            <span>{t("stream.enhancementsTitle")}</span>
          </div>

          <GlassHoverTip
            className="block w-full"
            label={t("stream.shaderCasFsr")}
            detail={t("stream.shaderCasFsrTip")}
          >
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={shaderCasFsr}
              disabled={!loaded}
              onClick={() => {
                const next = !shaderCasFsr;
                setShaderCasFsr(next);
                safeMpvCall(mpvSetStreamShaders(next, shaderAnime4k), "mpvSetStreamShaders");
              }}
              className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-2 text-start text-xs text-primary/95 hover:text-white cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-4 h-4 flex items-center justify-center shrink-0">
                  <AppStreamSharpenIcon
                    size={14}
                    className={shaderCasFsr ? "text-accent-soft" : "text-secondary"}
                  />
                </span>
                <span className="truncate">{t("stream.shaderCasFsr")}</span>
              </span>
              <GlassSwitchTrack checked={shaderCasFsr} size="sm" />
            </button>
          </GlassHoverTip>

          <GlassHoverTip
            className="block w-full"
            label={t("stream.shaderAnime4k")}
            detail={t("stream.shaderAnime4kTip")}
          >
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={shaderAnime4k}
              disabled={!loaded}
              onClick={() => {
                const next = !shaderAnime4k;
                setShaderAnime4k(next);
                safeMpvCall(mpvSetStreamShaders(shaderCasFsr, next), "mpvSetStreamShaders");
              }}
              className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-2 text-start text-xs text-primary/95 hover:text-white cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-4 h-4 flex items-center justify-center shrink-0">
                  <AppStreamAnimeIcon
                    size={14}
                    className={shaderAnime4k ? "text-accent-soft" : "text-secondary"}
                  />
                </span>
                <span className="truncate">{t("stream.shaderAnime4k")}</span>
              </span>
              <GlassSwitchTrack checked={shaderAnime4k} size="sm" />
            </button>
          </GlassHoverTip>

          <GlassHoverTip
            className="block w-full"
            label={t("stream.audioOnlyEmergency")}
            detail={t("stream.audioOnlyEmergencyTip")}
          >
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={audioOnlyEmergency}
              disabled={!loaded}
              onClick={() => {
                const next = !audioOnlyEmergency;
                setAudioOnlyEmergency(next);
                void streamViewerSetAudioOnly(next).catch(() => undefined);
              }}
              className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-2 text-start text-xs text-primary/95 hover:text-white cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-4 h-4 flex items-center justify-center shrink-0">
                  <AppStreamAudioSubIcon
                    size={14}
                    className={audioOnlyEmergency ? "text-ok" : "text-secondary"}
                  />
                </span>
                <span className="truncate">{t("stream.audioOnlyEmergency")}</span>
              </span>
              <GlassSwitchTrack checked={audioOnlyEmergency} size="sm" />
            </button>
          </GlassHoverTip>
        </div>
      )}

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={looping}
        disabled={!loaded}
        onClick={() => toggleLoopPlayback()}
        className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-3 py-2 text-start text-xs text-primary/95 hover:text-white cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
      >
        <span className="flex items-center gap-3 min-w-0">
          <span className="w-4 h-4 flex items-center justify-center shrink-0 text-secondary">
            {looping ? <AppCheckIcon size={14} className="text-ok" /> : <AppRepeatIcon size={14} />}
          </span>
          <span className="truncate">{isAr ? "تكرار الفيديو الحالي" : "Loop Current Video"}</span>
        </span>
        <GlassSwitchTrack checked={looping} size="sm" />
      </button>
    </div>
  );
});
