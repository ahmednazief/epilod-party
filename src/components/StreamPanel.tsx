import { memo, useState } from "react";
import { useI18n } from "../i18n";
import {
  streamHostStop,
  streamSetDataMode,
  streamViewerLeave,
  streamViewerSetAudioOnly,
} from "../lib/mpv";
import { playSoundCue } from "../lib/soundEffects";
import { startOrUpdateHostStream } from "../lib/streamActions";
import { useAppStore } from "../store/useAppStore";
import { useNotificationStore } from "../store/useNotificationStore";
import {
  STREAM_QUALITY_PROFILES,
  useStreamStore,
  type StreamDataMode,
  type StreamQualityPreset,
} from "../store/useStreamStore";
import {
  AppStreamAudioSubIcon,
  AppStreamBitrateIcon,
  AppStreamBroadcastIcon,
  AppStreamQualityIcon,
  AppStreamStopIcon,
  AppStreamSwarmIcon,
} from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { GlassSwitchTrack } from "./ui/GlassSwitch";
import { SegmentedTabs } from "./ui/SegmentedTabs";

interface StreamPanelProps {
  onClose?: () => void;
  onLeaveStream?: () => void | Promise<void>;
}

/**
 * Compact Liquid Glass popover anchored to the active stream icon in TransportBar.
 * Holds all active host/viewer controls so the right chat sidebar stays uncluttered.
 */
export const StreamPanel = memo(function StreamPanel({
  onClose,
  onLeaveStream,
}: StreamPanelProps) {
  const { dir, t, locale } = useI18n();
  const isAr = locale === "ar";
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const pushNote = useNotificationStore((s) => s.push);

  const streamRole = useStreamStore((s) => s.role);
  const activeStream = useStreamStore((s) => s.activeStream);
  const streamQuality = useStreamStore((s) => s.qualityPreset);
  const streamDataMode = useStreamStore((s) => s.dataMode);
  const streamDataSaver = useStreamStore((s) => s.dataSaver);
  const streamSwarmStats = useStreamStore((s) => s.swarmStats);
  const streamBitrateKbps = useStreamStore((s) => s.bitrateKbps);
  const audioOnlyEmergency = useStreamStore((s) => s.audioOnlyEmergency);
  const setStreamQuality = useStreamStore((s) => s.setQualityPreset);
  const setStreamDataMode = useStreamStore((s) => s.setDataMode);
  const setStreamBitrateKbps = useStreamStore((s) => s.setBitrateKbps);
  const setAudioOnlyEmergency = useStreamStore((s) => s.setAudioOnlyEmergency);
  const resetStreamStore = useStreamStore((s) => s.reset);

  const [busy, setBusy] = useState(false);

  if (streamRole === "idle") return null;

  const bitrateLabel = `${Math.round(streamBitrateKbps || activeStream?.bitrateKbps || 0)} kbps`;

  const headerTitle =
    streamRole === "host"
      ? t("stream.hostingBadge")
      : activeStream?.hostUsername
        ? `${t("stream.watchingBadge")} · ${activeStream.hostUsername}`
        : t("stream.watchingBadge");

  const qualityDetailLabel =
    streamQuality === "auto"
      ? isAr
        ? "تكيّف تلقائي"
        : "Adaptive"
      : streamQuality === "audio"
        ? t("stream.modeAudio")
        : `${STREAM_QUALITY_PROFILES[streamQuality].targetKbps} kbps`;

  const dataModeHint =
    streamDataMode === "balanced"
      ? isAr
        ? "متوازن"
        : "Recommended"
      : streamDataMode === "saver"
        ? isAr
          ? "أقل استهلاك"
          : "Low bandwidth"
        : isAr
          ? "أعلى مشاركة"
          : "Max relay";

  return (
    <div
      dir={dir}
      role="menu"
      aria-label={isAr ? "خيارات البث المباشر" : "Live stream controls"}
      className="flex flex-col gap-3.5"
    >
      <div className="px-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <AppStreamBroadcastIcon size={16} className="shrink-0 text-emerald-300" />
          <span className="text-[13px] font-semibold text-white/95 truncate">
            {headerTitle}
          </span>
        </div>
        <GlassHoverTip
          placement="top"
          label={
            streamSwarmStats
              ? `${t("stream.swarmMirrors")}: ${streamSwarmStats.activeMirrors} · ${t("stream.swarmRelayed")}: ${streamSwarmStats.relayedPeers}`
              : t("stream.liveBadge")
          }
          detail={
            streamSwarmStats && streamSwarmStats.role === "host"
              ? `${t("stream.swarmUploadRatio")}: ${streamSwarmStats.uploadMultiplier.toFixed(2)}×`
              : undefined
          }
        >
          <span
            dir="ltr"
            className="inline-flex items-center gap-1.5 num text-[11px] font-medium text-white/50 shrink-0"
          >
            <AppStreamBitrateIcon size={12} className="shrink-0 text-emerald-300/75" />
            <span>{bitrateLabel}</span>
          </span>
        </GlassHoverTip>
      </div>

      {streamRole === "host" && (
        <div className="space-y-1.5">
          <div className="px-1.5 flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
            <span className="inline-flex items-center gap-1.5">
              <AppStreamQualityIcon size={13} className="shrink-0 text-white/60" />
              <span>{isAr ? "الجودة" : "Quality"}</span>
            </span>
            <span className="num font-medium normal-case tracking-normal text-white/40">
              {qualityDetailLabel}
            </span>
          </div>
          <SegmentedTabs
            ariaLabel={isAr ? "جودة البث" : "Stream quality"}
            size="sm"
            variant="tray"
            fullWidth
            value={streamQuality}
            items={(
              [
                { value: "auto", label: t("stream.qualityAuto") },
                { value: "low", label: t("stream.qualityLow") },
                { value: "medium", label: t("stream.qualityMedium") },
                { value: "high", label: t("stream.qualityHigh") },
                { value: "audio", label: t("stream.qualityAudio") },
              ] as Array<{ value: StreamQualityPreset; label: string }>
            )}
            onChange={(preset) => {
              if (busy) return;
              setStreamQuality(preset);
              if (!selectedFilePath) {
                const profile =
                  preset === "auto"
                    ? streamDataSaver
                      ? STREAM_QUALITY_PROFILES.low
                      : STREAM_QUALITY_PROFILES.medium
                    : STREAM_QUALITY_PROFILES[preset];
                setStreamBitrateKbps(profile.targetKbps);
                return;
              }
              setBusy(true);
              void startOrUpdateHostStream(
                preset,
                true,
                t("stream.subtitlesExtractedToast"),
              )
                .catch(() => {
                  pushNote("error", t("stream.errorStart"));
                  playSoundCue("errorTone");
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
          />
        </div>
      )}

      <div className="space-y-1.5">
        <div className="px-1.5 flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
          <span className="inline-flex items-center gap-1.5">
            <AppStreamSwarmIcon size={13} className="shrink-0 text-white/60" />
            <span>{isAr ? "استهلاك البيانات" : "Data Sharing"}</span>
          </span>
          <span className="font-medium normal-case tracking-normal text-white/40">
            {dataModeHint}
          </span>
        </div>
        <GlassHoverTip
          className="block w-full"
          label={t("stream.dataSaverTip")}
          placement="top"
        >
          <SegmentedTabs
            ariaLabel={isAr ? "وضع مشاركة البيانات" : "Data sharing mode"}
            size="sm"
            variant="tray"
            fullWidth
            value={streamDataMode}
            items={(
              [
                { value: "balanced", label: t("stream.dataModeBalanced") },
                { value: "saver", label: t("stream.dataModeSaver") },
                { value: "full", label: t("stream.dataModeFull") },
              ] as Array<{ value: StreamDataMode; label: string }>
            )}
            onChange={(mode) => {
              setStreamDataMode(mode);
              void streamSetDataMode(mode).catch(() => undefined);
            }}
          />
        </GlassHoverTip>
      </div>

      {streamRole === "viewer" && (
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={audioOnlyEmergency}
          onClick={() => {
            const next = !audioOnlyEmergency;
            setAudioOnlyEmergency(next);
            void streamViewerSetAudioOnly(next).catch(() => undefined);
          }}
          className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl text-start text-xs text-primary/95 hover:text-white cursor-pointer"
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <AppStreamAudioSubIcon
              size={14}
              className={`w-3.5 h-3.5 shrink-0 ${audioOnlyEmergency ? "text-ok" : "text-secondary"}`}
            />
            <span className="truncate">{t("stream.audioOnlyEmergency")}</span>
          </span>
          <GlassSwitchTrack checked={audioOnlyEmergency} size="sm" />
        </button>
      )}

      {streamRole === "host" ? (
        <button
          type="button"
          role="menuitem"
          disabled={busy}
          onClick={() => {
            if (busy) return;
            setBusy(true);
            void streamHostStop()
              .then(() => {
                resetStreamStore();
                playSoundCue("streamStopped");
                onClose?.();
              })
              .finally(() => {
                setBusy(false);
              });
          }}
          className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl flex items-center justify-center gap-2 text-xs font-medium text-bad hover:text-red-200 hover:bg-bad/[0.12] cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          <AppStreamStopIcon size={14} className="shrink-0" />
          <span>{t("stream.stop")}</span>
        </button>
      ) : (
        <button
          type="button"
          role="menuitem"
          disabled={busy}
          onClick={() => {
            if (busy) return;
            setBusy(true);
            void Promise.resolve(
              onLeaveStream
                ? onLeaveStream()
                : streamViewerLeave().then(() => {
                    resetStreamStore();
                  }),
            )
              .then(() => {
                playSoundCue("streamStopped");
                onClose?.();
              })
              .finally(() => {
                setBusy(false);
              });
          }}
          className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl flex items-center justify-center gap-2 text-xs font-medium text-bad hover:text-red-200 hover:bg-bad/[0.12] cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          <AppStreamStopIcon size={14} className="shrink-0" />
          <span>{t("stream.leave")}</span>
        </button>
      )}
    </div>
  );
});
