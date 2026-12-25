import { memo, useState } from "react";
import { useI18n } from "../i18n";
import {
  mpvSetStreamShaders,
  safeMpvCall,
  streamHostStop,
  streamSetDataMode,
  streamViewerLeave,
  streamViewerSetAudioOnly,
} from "../lib/mpv";
import { playSoundCue } from "../lib/soundEffects";
import { startOrUpdateHostStream } from "../lib/streamActions";
import { useAppStore } from "../store/useAppStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import {
  STREAM_QUALITY_PROFILES,
  useStreamStore,
  type StreamDataMode,
  type StreamQualityPreset,
} from "../store/useStreamStore";
import {
  AppStreamAnimeIcon,
  AppStreamAudioSubIcon,
  AppStreamBitrateIcon,
  AppStreamBroadcastIcon,
  AppStreamModeBalancedIcon,
  AppStreamModeFullIcon,
  AppStreamModeSaverIcon,
  AppStreamQualityIcon,
  AppStreamSharpenIcon,
  AppStreamStopIcon,
  AppStreamSwarmIcon,
} from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { GlassSwitchTrack } from "./ui/GlassSwitch";
import { SegmentedTabs, type SegmentedTabItem } from "./ui/SegmentedTabs";

interface StreamPanelProps {
  onClose?: () => void;
  onLeaveStream?: () => void | Promise<void>;
}

/**
 * Compact Liquid Glass popover anchored to the active Live pill in TransportBar.
 * Holds all active host/viewer controls in one calm place with zero overlapping tooltips.
 */
export const StreamPanel = memo(function StreamPanel({
  onClose,
  onLeaveStream,
}: StreamPanelProps) {
  const { dir, t, locale } = useI18n();
  const isAr = locale === "ar";
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const loaded = usePlayerStore((s) => s.loaded);
  const pushNote = useNotificationStore((s) => s.push);

  const streamRole = useStreamStore((s) => s.role);
  const activeStream = useStreamStore((s) => s.activeStream);
  const streamQuality = useStreamStore((s) => s.qualityPreset);
  const streamDataMode = useStreamStore((s) => s.dataMode);
  const streamDataSaver = useStreamStore((s) => s.dataSaver);
  const streamSwarmStats = useStreamStore((s) => s.swarmStats);
  const streamBitrateKbps = useStreamStore((s) => s.bitrateKbps);
  const shaderCasFsr = useStreamStore((s) => s.shaderCasFsr);
  const shaderAnime4k = useStreamStore((s) => s.shaderAnime4k);
  const audioOnlyEmergency = useStreamStore((s) => s.audioOnlyEmergency);
  const setStreamQuality = useStreamStore((s) => s.setQualityPreset);
  const setStreamDataMode = useStreamStore((s) => s.setDataMode);
  const setStreamBitrateKbps = useStreamStore((s) => s.setBitrateKbps);
  const setShaderCasFsr = useStreamStore((s) => s.setShaderCasFsr);
  const setShaderAnime4k = useStreamStore((s) => s.setShaderAnime4k);
  const setAudioOnlyEmergency = useStreamStore((s) => s.setAudioOnlyEmergency);
  const resetStreamStore = useStreamStore((s) => s.reset);

  const [switchingQuality, setSwitchingQuality] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [hoveredQuality, setHoveredQuality] = useState<StreamQualityPreset | null>(null);
  const [hoveredDataMode, setHoveredDataMode] = useState<StreamDataMode | null>(null);

  if (streamRole === "idle") return null;

  const bitrateLabel = `${Math.round(streamBitrateKbps || activeStream?.bitrateKbps || 0)} kbps`;

  const headerTitle =
    streamRole === "host"
      ? t("stream.hostingBadge")
      : activeStream?.hostUsername
        ? `${t("stream.watchingBadge")} · ${activeStream.hostUsername}`
        : t("stream.watchingBadge");

  const previewQuality = hoveredQuality ?? streamQuality;
  const qualityDetailLabel = switchingQuality
    ? isAr
      ? "جارٍ التبديل…"
      : "Switching…"
    : previewQuality === "auto"
      ? isAr
        ? "تكيّف تلقائي"
        : "Adaptive"
      : previewQuality === "audio"
        ? t("stream.modeAudio")
        : `${STREAM_QUALITY_PROFILES[previewQuality].targetKbps} kbps`;

  const qualityCaption =
    previewQuality === "auto"
      ? isAr
        ? "يضبط الدقة تلقائياً حسب سرعة اتصالك"
        : "Adjusts resolution automatically to your connection"
      : previewQuality === "low"
        ? isAr
          ? `خفيف ومناسب للإنترنت الضعيف · ${STREAM_QUALITY_PROFILES.low.targetKbps} kbps`
          : `Light quality for slower connections · ${STREAM_QUALITY_PROFILES.low.targetKbps} kbps`
        : previewQuality === "medium"
          ? isAr
            ? `جودة HD متوازنة لمعظم الغرف · ${STREAM_QUALITY_PROFILES.medium.targetKbps} kbps`
            : `Balanced HD quality for most rooms · ${STREAM_QUALITY_PROFILES.medium.targetKbps} kbps`
          : previewQuality === "high"
            ? isAr
              ? `أعلى وضوح للاتصالات السريعة · ${STREAM_QUALITY_PROFILES.high.targetKbps} kbps`
              : `Crisp Full HD for fast upload links · ${STREAM_QUALITY_PROFILES.high.targetKbps} kbps`
            : isAr
              ? `صوت وترجمة فقط بأقل استهلاك · ${STREAM_QUALITY_PROFILES.audio.targetKbps} kbps`
              : `Audio & subtitles only with minimal data · ${STREAM_QUALITY_PROFILES.audio.targetKbps} kbps`;

  const previewDataMode = hoveredDataMode ?? streamDataMode;
  const dataModeLabel =
    previewDataMode === "balanced"
      ? isAr
        ? "متوازن"
        : "Balanced"
      : previewDataMode === "saver"
        ? isAr
          ? "توفير البيانات"
          : "Data Saver"
        : isAr
          ? "مشاركة كاملة"
          : "Full Relay";

  const dataModeCaption =
    previewDataMode === "balanced"
      ? isAr
        ? "توازن بين الجودة ومشاركة البث مع الغرفة"
        : "Balanced quality and peer sharing for smooth playback"
      : previewDataMode === "saver"
        ? isAr
          ? "يقلل الرفع واستهلاك الباقة على الإنترنت المحدود"
          : "Reduces upload and data use on limited connections"
        : isAr
          ? "أقصى سرعة مشاركة مع الأصدقاء لتخفيف الحمل عن المضيف"
          : "Maximum peer relay speed to take load off the host";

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
            <span
              className={`num font-medium normal-case tracking-normal ${
                switchingQuality ? "text-emerald-200/80" : "text-white/40"
              }`}
            >
              {qualityDetailLabel}
            </span>
          </div>
          <div className={switchingQuality ? "opacity-65 pointer-events-none" : undefined}>
            <SegmentedTabs
              ariaLabel={isAr ? "جودة البث" : "Stream quality"}
              size="sm"
              variant="tray"
              fullWidth
              value={streamQuality}
              onHoverItem={setHoveredQuality}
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
                if (switchingQuality || stopping || preset === streamQuality) return;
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
                setSwitchingQuality(true);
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
                    setSwitchingQuality(false);
                  });
              }}
            />
          </div>
          <p className="px-1.5 text-[11px] text-white/45 leading-snug">
            {qualityCaption}
          </p>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="px-1.5 flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
          <span className="inline-flex items-center gap-1.5">
            <AppStreamSwarmIcon size={13} className="shrink-0 text-white/60" />
            <span>{isAr ? "وضع الشبكة" : "Network"}</span>
          </span>
          <span className="font-medium normal-case tracking-normal text-white/40">
            {dataModeLabel}
          </span>
        </div>
        <SegmentedTabs
          ariaLabel={isAr ? "وضع الشبكة ومشاركة البيانات" : "Network sharing mode"}
          size="sm"
          variant="tray"
          shape="rounded"
          fullWidth
          value={streamDataMode}
          onHoverItem={setHoveredDataMode}
          items={(
            [
              {
                value: "balanced",
                label: t("stream.dataModeBalanced"),
                icon: (
                  <AppStreamModeBalancedIcon
                    size={13}
                    className={streamDataMode === "balanced" ? "text-emerald-300" : "text-white/55"}
                  />
                ),
              },
              {
                value: "saver",
                label: t("stream.dataModeSaver"),
                icon: (
                  <AppStreamModeSaverIcon
                    size={13}
                    className={streamDataMode === "saver" ? "text-emerald-300" : "text-white/55"}
                  />
                ),
              },
              {
                value: "full",
                label: t("stream.dataModeFull"),
                icon: (
                  <AppStreamModeFullIcon
                    size={13}
                    className={streamDataMode === "full" ? "text-emerald-300" : "text-white/55"}
                  />
                ),
              },
            ] satisfies SegmentedTabItem<StreamDataMode>[]
          )}
          onChange={(mode) => {
            setStreamDataMode(mode);
            void streamSetDataMode(mode).catch(() => undefined);
          }}
        />
        <p className="px-1.5 text-[11px] text-white/45 leading-snug">
          {dataModeCaption}
        </p>
      </div>

      {streamRole === "viewer" && (
        <div className="space-y-1">
          <div className="px-1.5 pb-0.5 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
            {isAr ? "تحسينات المشاهدة" : "Picture & Audio"}
          </div>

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
            className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-xl text-start text-xs text-primary/95 hover:text-white cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <AppStreamSharpenIcon
                size={14}
                className={`w-3.5 h-3.5 shrink-0 ${shaderCasFsr ? "text-emerald-300" : "text-secondary"}`}
              />
              <span className="truncate">{t("stream.shaderCasFsr")}</span>
            </span>
            <GlassSwitchTrack checked={shaderCasFsr} size="sm" />
          </button>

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
            className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-xl text-start text-xs text-primary/95 hover:text-white cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <AppStreamAnimeIcon
                size={14}
                className={`w-3.5 h-3.5 shrink-0 ${shaderAnime4k ? "text-emerald-300" : "text-secondary"}`}
              />
              <span className="truncate">{t("stream.shaderAnime4k")}</span>
            </span>
            <GlassSwitchTrack checked={shaderAnime4k} size="sm" />
          </button>

          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={audioOnlyEmergency}
            onClick={() => {
              const next = !audioOnlyEmergency;
              setAudioOnlyEmergency(next);
              void streamViewerSetAudioOnly(next).catch(() => undefined);
            }}
            className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-xl text-start text-xs text-primary/95 hover:text-white cursor-pointer"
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
        </div>
      )}

      {streamRole === "host" ? (
        <button
          type="button"
          role="menuitem"
          disabled={stopping}
          onClick={() => {
            if (stopping) return;
            setStopping(true);
            void streamHostStop()
              .then(() => {
                resetStreamStore();
                playSoundCue("streamStopped");
                onClose?.();
              })
              .finally(() => {
                setStopping(false);
              });
          }}
          className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl flex items-center justify-center gap-2 text-xs font-medium text-bad hover:text-red-200 hover:bg-bad/[0.12] cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          <AppStreamStopIcon size={14} className="shrink-0" />
          <span>{stopping ? (isAr ? "جارٍ الإيقاف…" : "Stopping…") : t("stream.stop")}</span>
        </button>
      ) : (
        <button
          type="button"
          role="menuitem"
          disabled={stopping}
          onClick={() => {
            if (stopping) return;
            setStopping(true);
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
                setStopping(false);
              });
          }}
          className="ep-menu-row ep-press w-full px-2.5 py-2 rounded-xl flex items-center justify-center gap-2 text-xs font-medium text-bad hover:text-red-200 hover:bg-bad/[0.12] cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          <AppStreamStopIcon size={14} className="shrink-0" />
          <span>{stopping ? (isAr ? "جارٍ المغادرة…" : "Leaving…") : t("stream.leave")}</span>
        </button>
      )}
    </div>
  );
});
