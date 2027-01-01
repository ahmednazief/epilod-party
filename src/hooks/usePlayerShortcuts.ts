import { useEffect } from "react";
import { getLocale } from "../i18n";
import {
  mpvSeek,
  mpvSetAudioDelay,
  mpvSetSubDelay,
  mpvSetSubStyle,
  mpvSetSubTrack,
  mpvSetVolume,
  safeMpvCall,
} from "../lib/mpv";
import {
  AUDIO_DELAY_STEP_SECS,
  clampAudioDelaySecs,
  formatAudioDelayMs,
  saveAudioDelayForFile,
} from "../lib/audioDelay";
import { skipActiveOrUpcomingIntro } from "../lib/introActions";
import { toggleMutePlayback, togglePlayback, toggleReadyStatus, PARTY_SPEED_PRESETS, setSharedOrSoloPlaybackSpeed } from "../lib/playerActions";
import { captureSceneAnchor, setSceneAlignMode } from "../lib/timelineActions";
import { toggleVoiceMute } from "../lib/voiceActions";
import { resolvePresetReactions, triggerPartyReaction } from "../lib/reactions";
import { nextClientSeekSeq, stepSharedRelativeSeek } from "../lib/seekCoalesce";
import { isBlockingModalOpen } from "../lib/modalGuard";
import { isTextEntryElement, shouldEnterToggleFullscreen } from "../lib/shortcuts";
import {
  formatControllerLockReason,
  getControllerLockState,
  resolveEffectiveUsername,
} from "../lib/syncController";
import { syncUserSeek } from "../lib/syncplay";
import { createLeadingTrailingThrottle } from "../lib/throttle";
import { buildMediaFileKey } from "../lib/resume";
import { savePerFileSubtitlePref } from "../lib/subtitlePrefs";
import {
  formatDelaySigned,
  formatTrackAnnouncement,
  selectSubTrack,
} from "../lib/tracks";
import { useAppStore } from "../store/useAppStore";
import { useConfirmStore } from "../store/useConfirmStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { buildSubStyleParams, useSubtitleStore } from "../store/useSubtitleStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVoiceStore } from "../store/useVoiceStore";

interface UsePlayerShortcutsOptions {
  onToggleFullscreen: () => void;
  onExitFullscreen: () => void;
  hasOpenOverlay?: () => boolean;
  onToggleReactions?: () => void;
  onToggleChat?: () => void;
  onToggleParty?: () => void;
  onWakeChrome?: () => void;
  onDismissPrePlayLounge?: () => void;
  onStartPrePlayLounge?: () => boolean;
}

export function usePlayerShortcuts({
  onToggleFullscreen,
  onExitFullscreen,
  hasOpenOverlay,
  onToggleReactions,
  onToggleChat,
  onToggleParty,
  onWakeChrome,
  onDismissPrePlayLounge,
  onStartPrePlayLounge,
}: UsePlayerShortcutsOptions): void {
  useEffect(() => {
    const throttledSeek = createLeadingTrailingThrottle(
      (target: number, synced: boolean, seekSeq: number) => {
        safeMpvCall(mpvSeek(target, { clientSeekSeq: seekSeq }), "shortcut:mpvSeek");
        if (synced) {
          void syncUserSeek(target);
        }
      },
      100,
    );

    const onKeyDown = (e: KeyboardEvent) => {
      const isCtrlAudioDelay =
        e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        (e.code === "BracketLeft" || e.code === "BracketRight");
      if ((e.ctrlKey || e.altKey || e.metaKey) && !isCtrlAudioDelay) {
        return;
      }
      if (isTextEntryElement(e.target)) {
        return;
      }

      const appState = useAppStore.getState();
      const player = usePlayerStore.getState();
      const sync = useSyncStore.getState();
      const sub = useSubtitleStore.getState();
      const pushNote = useNotificationStore.getState().push;

      // Esc closes open modals first, otherwise exits fullscreen
      if (e.code === "Escape") {
        if (e.defaultPrevented || useConfirmStore.getState().pending !== null) {
          return;
        }
        if (appState.settingsOpen) {
          e.preventDefault();
          appState.closeSettings();
          return;
        }
        if (appState.shortcutsOpen) {
          e.preventDefault();
          appState.closeShortcuts();
          return;
        }
        if (isBlockingModalOpen() || hasOpenOverlay?.()) {
          return;
        }
        if (sync.alignMode) {
          e.preventDefault();
          void setSceneAlignMode(false);
          return;
        }
        if (player.isFullscreen) {
          e.preventDefault();
          onExitFullscreen();
          return;
        }
        return;
      }

      // Do not trigger player transport keys while any modal dialog or drawer is open
      if (isBlockingModalOpen()) {
        return;
      }

      const syncConnected = sync.status.state === "connected";
      const effectiveUsername = resolveEffectiveUsername(sync.status, appState.username);
      const ctrlLock = getControllerLockState(
        syncConnected,
        sync.participants,
        effectiveUsername,
        sync.roomControl,
      );

      const focusMode =
        typeof document !== "undefined" ? document.documentElement?.dataset?.focusMode : undefined;
      if (
        (e.code === "Enter" || e.code === "NumpadEnter") &&
        !e.shiftKey &&
        syncConnected &&
        sync.alignMode &&
        shouldEnterToggleFullscreen(e.target, focusMode)
      ) {
        e.preventDefault();
        if (!e.repeat) {
          void captureSceneAnchor();
        }
        return;
      }
      if (
        e.code === "KeyF" ||
        ((e.code === "Enter" || e.code === "NumpadEnter") &&
          !e.shiftKey &&
          shouldEnterToggleFullscreen(e.target, focusMode))
      ) {
        e.preventDefault();
        if (!e.repeat) {
          onToggleFullscreen();
        }
        return;
      }

      if (appState.roomCode && e.code === "KeyR") {
        e.preventDefault();
        onWakeChrome?.();
        toggleReadyStatus();
        return;
      }

      if (appState.roomCode && e.code === "KeyC") {
        e.preventDefault();
        onToggleChat?.();
        return;
      }

      if (appState.roomCode && e.code === "KeyP") {
        const voiceState = useVoiceStore.getState();
        const pttUsesP =
          voiceState.voiceEnabled &&
          voiceState.joined &&
          voiceState.inputMode === "ptt" &&
          voiceState.pttVk === 0x50;
        if (!pttUsesP) {
          e.preventDefault();
          onToggleParty?.();
          return;
        }
      }

      // Mic Mute / Unmute via M when connected to voice chat (works even before media loads, without waking hidden play bar)
      if (e.code === "KeyM" && !e.shiftKey) {
        const voiceState = useVoiceStore.getState();
        if (voiceState.voiceEnabled && voiceState.joined) {
          e.preventDefault();
          if (!e.repeat) {
            toggleVoiceMute();
          }
          return;
        }
      }

      if (appState.roomCode && appState.reactionsEnabled) {
        if (e.code === "KeyE") {
          e.preventDefault();
          onToggleReactions?.();
          return;
        }
        const activePresets = resolvePresetReactions(appState.reactionPresets);
        const presetByKey =
          activePresets.find((p) => p.shortcut === e.key) ??
          (e.code.startsWith("Digit")
            ? activePresets[Number(e.code.slice(5)) - 1]
            : undefined);
        if (presetByKey) {
          e.preventDefault();
          triggerPartyReaction(presetByKey.emoji);
          return;
        }
      }

      if (!player.loaded) {
        if (e.code === "Space" || e.code === "KeyK") {
          if (
            e.code === "Space" &&
            e.target instanceof Element &&
            e.target.closest('[role="menu"], [role="menuitem"]')
          ) {
            return;
          }
          if (ctrlLock.lockedForLocalUser) {
            e.preventDefault();
            pushNote("warn", formatControllerLockReason(ctrlLock));
            return;
          }
          if (onStartPrePlayLounge?.()) {
            e.preventDefault();
            return;
          }
        }
        return;
      }

      // Play / Pause
      if (e.code === "Space" || e.code === "KeyK") {
        if (
          e.code === "Space" &&
          e.target instanceof Element &&
          e.target.closest('[role="menu"], [role="menuitem"]')
        ) {
          return;
        }
        e.preventDefault();
        if (!ctrlLock.lockedForLocalUser) {
          onDismissPrePlayLounge?.();
        }
        onWakeChrome?.();
        togglePlayback({ showFeedback: true });
        return;
      }

      // Coalesced Seek (Fix 21)
      let seekDelta = 0;
      if (e.code === "ArrowLeft") seekDelta = -5;
      else if (e.code === "ArrowRight") seekDelta = 5;
      else if (e.code === "KeyJ") seekDelta = -10;
      else if (e.code === "KeyL") seekDelta = 10;

      if (seekDelta !== 0) {
        e.preventDefault();
        onWakeChrome?.();
        const aligning = syncConnected && sync.alignMode;
        if (ctrlLock.lockedForLocalUser && !aligning) {
          pushNote("warn", formatControllerLockReason(ctrlLock));
          return;
        }
        onDismissPrePlayLounge?.();
        const target = stepSharedRelativeSeek(
          seekDelta,
          player.positionSecs,
          player.durationSecs,
        );
        const seekSeq = nextClientSeekSeq();
        player.setEndedAtEof(false);
        player.setPositionSecs(target);
        player.flashSeekCue({
          direction: seekDelta < 0 ? "back" : "forward",
          deltaSecs: Math.abs(seekDelta),
        });
        throttledSeek.call(target, syncConnected && !aligning, seekSeq);
        return;
      }

      // Volume (adjust without waking hidden play bar)
      if (e.code === "ArrowUp" || e.code === "ArrowDown") {
        e.preventDefault();
        const delta = e.code === "ArrowUp" ? 5 : -5;
        const nextVol = Math.max(0, Math.min(130, player.volume + delta));
        player.setVolume(nextVol);
        player.flashFeedback(getLocale() === "ar" ? `الصوت ${nextVol}%` : `Vol ${nextVol}%`);
        safeMpvCall(mpvSetVolume(nextVol), "shortcut:mpvSetVolume");
        return;
      }

      // Mute (toggle without waking hidden play bar)
      if (e.code === "KeyM") {
        e.preventDefault();
        toggleMutePlayback();
        return;
      }

      // Local Audio Delay nudge (Ctrl+[ / Ctrl+])
      if (
        e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        (e.code === "BracketLeft" || e.code === "BracketRight")
      ) {
        e.preventDefault();
        onDismissPrePlayLounge?.();
        onWakeChrome?.();
        const delta = e.code === "BracketRight" ? AUDIO_DELAY_STEP_SECS : -AUDIO_DELAY_STEP_SECS;
        const nextDelay = clampAudioDelaySecs(player.audioDelaySecs + delta);
        player.setAudioDelaySecs(nextDelay);
        if (player.durationSecs > 0) {
          saveAudioDelayForFile(appState.selectedFileName, player.durationSecs, nextDelay);
        }
        player.flashFeedback(
          getLocale() === "ar"
            ? `الصوت ${formatAudioDelayMs(nextDelay)}`
            : `Audio ${formatAudioDelayMs(nextDelay)}`,
        );
        safeMpvCall(mpvSetAudioDelay(nextDelay), "shortcut:mpvSetAudioDelay");
        return;
      }

      // Speed: step Party Speed presets in a synced room (controller-guarded) or ±0.1× solo
      if (e.code === "BracketLeft" || e.code === "BracketRight") {
        e.preventDefault();
        onDismissPrePlayLounge?.();
        onWakeChrome?.();
        const dirStep = e.code === "BracketRight" ? 1 : -1;
        if (syncConnected) {
          let bestIdx = 0;
          let bestDist = Infinity;
          for (let i = 0; i < PARTY_SPEED_PRESETS.length; i++) {
            const dist = Math.abs(PARTY_SPEED_PRESETS[i] - sync.partySpeed);
            if (dist < bestDist) {
              bestDist = dist;
              bestIdx = i;
            }
          }
          const nextIdx = Math.max(0, Math.min(PARTY_SPEED_PRESETS.length - 1, bestIdx + dirStep));
          setSharedOrSoloPlaybackSpeed(PARTY_SPEED_PRESETS[nextIdx], {
            source: "shortcut:partySpeed",
          });
          return;
        }
        const delta = dirStep * 0.1;
        const nextSpeed = Math.round(Math.max(0.25, Math.min(3.0, player.speed + delta)) * 100) / 100;
        setSharedOrSoloPlaybackSpeed(nextSpeed, { source: "shortcut:mpvSetSpeed" });
        return;
      }

      // Skip detected intro
      if (e.code === "KeyI") {
        e.preventDefault();
        if (useAppStore.getState().skipIntroMode !== "off") {
          onWakeChrome?.();
          void skipActiveOrUpcomingIntro();
        }
        return;
      }

      if (e.code === "KeyV") {
        e.preventDefault();
        onDismissPrePlayLounge?.();
        onWakeChrome?.();
        const nextVis = !sub.visible;
        sub.setVisible(nextVis);
        player.flashFeedback(
          nextVis
            ? (getLocale() === "ar" ? "تم إظهار الترجمة" : "Subtitles On")
            : (getLocale() === "ar" ? "تم إخفاء الترجمة" : "Subtitles Off"),
        );
        safeMpvCall(
          mpvSetSubStyle(buildSubStyleParams(sub, { visible: nextVis })),
          "shortcut:mpvSetSubStyle",
        );
        return;
      }

      // Cycle Subtitle Track (Fix 24 resets delay cleanly)
      if (e.code === "KeyS") {
        e.preventDefault();
        onDismissPrePlayLounge?.();
        onWakeChrome?.();
        const subTracks = player.tracks.filter((t) => t.type === "sub");
        if (subTracks.length === 0) {
          player.flashFeedback(getLocale() === "ar" ? "لا توجد مسارات ترجمة" : "No subtitle tracks");
          return;
        }
        const currentIdx = subTracks.findIndex((t) => t.selected);
        const nextTrack =
          currentIdx === -1
            ? subTracks[0]
            : currentIdx + 1 < subTracks.length
              ? subTracks[currentIdx + 1]
              : null;

        safeMpvCall(
          selectSubTrack(nextTrack ? nextTrack.id : null, player.tracks, {
            mpvSetSubTrack,
            mpvSetSubDelay,
            setDelaySecs: sub.setDelaySecs,
            setSubtitleVisible: sub.setVisible,
            clearExternalTrackState: sub.clearLoadedTrack,
          }),
          "shortcut:selectSubTrack",
        );
        player.flashFeedback(
          formatTrackAnnouncement(
            nextTrack,
            "sub",
            nextTrack ? player.detectedSubLangs[nextTrack.id] : null,
          ),
        );
        return;
      }

      // Subtitle timing nudge (Z = -0.1s, Shift+Z = +0.1s; KeyX reserved for rating 10)
      if (e.code === "KeyZ") {
        e.preventDefault();
        onDismissPrePlayLounge?.();
        onWakeChrome?.();
        const delta = e.shiftKey ? 0.1 : -0.1;
        const nextDelay = sub.nudgeDelay(delta);
        if (appState.selectedFileName) {
          savePerFileSubtitlePref(
            buildMediaFileKey(appState.selectedFileName, player.durationSecs),
            { delaySecs: nextDelay },
          );
        }
        player.flashFeedback(
          getLocale() === "ar"
            ? `الترجمة ${formatDelaySigned(nextDelay)}`
            : `Sub ${formatDelaySigned(nextDelay)}`,
        );
        safeMpvCall(mpvSetSubDelay(nextDelay), "shortcut:mpvSetSubDelay");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      throttledSeek.cancel();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [hasOpenOverlay, onDismissPrePlayLounge, onExitFullscreen, onStartPrePlayLounge, onToggleChat, onToggleFullscreen, onToggleParty, onToggleReactions, onWakeChrome]);
}
