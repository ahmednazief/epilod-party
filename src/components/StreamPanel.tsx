import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { toggleStreamAudioOnlyEmergency } from "../lib/playerActions";
import { maskPeerDisplayName } from "../lib/syncController";
import {
  mpvSetStreamShaders,
  safeMpvCall,
  streamHostSetQuality,
  streamHostStop,
  streamSetDataMode,
  streamSetQualityPriority,
  streamViewerLeave,
  streamViewerRequestQuality,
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
import { SegmentedTabs } from "./ui/SegmentedTabs";

const STREAM_MODE_META: Record<
  StreamDataMode,
  { accentText: string; activeIcon: string; iconGlow: string }
> = {
  saver: {
    accentText: "text-amber-200/85",
    activeIcon: "text-amber-200",
    iconGlow: "drop-shadow(0 0 6px rgba(251, 191, 36, 0.34))",
  },
  balanced: {
    accentText: "text-emerald-300/85",
    activeIcon: "text-emerald-300",
    iconGlow: "drop-shadow(0 0 6px rgba(52, 211, 153, 0.34))",
  },
  full: {
    accentText: "text-violet-200/85",
    activeIcon: "text-violet-200",
    iconGlow: "drop-shadow(0 0 6px rgba(167, 139, 250, 0.38))",
  },
};

function StreamModeRail({
  value,
  ariaLabel,
  items,
  onChange,
  onHoverItem,
}: {
  value: StreamDataMode;
  ariaLabel: string;
  items: ReadonlyArray<{ value: StreamDataMode; label: string; icon: ReactNode }>;
  onChange: (mode: StreamDataMode) => void;
  onHoverItem: (mode: StreamDataMode | null) => void;
}) {
  const { locale } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const prevValueRef = useRef<StreamDataMode>(value);
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });
  const [hasMeasured, setHasMeasured] = useState(false);
  const [morphing, setMorphing] = useState(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const btn = buttonRefs.current[value];
      if (!btn || btn.offsetWidth <= 0) return;
      const nextLeft = btn.offsetLeft;
      const nextWidth = btn.offsetWidth;
      setIndicator((prev) =>
        prev.left === nextLeft && prev.width === nextWidth
          ? prev
          : { left: nextLeft, width: nextWidth },
      );
      setHasMeasured(true);
    };
    measure();
    const rafId = window.requestAnimationFrame(measure);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(container);
    for (const btn of Object.values(buttonRefs.current)) {
      if (btn) ro?.observe(btn);
    }
    let cancelled = false;
    if (typeof document !== "undefined" && "fonts" in document) {
      void (document as Document & { fonts?: FontFaceSet }).fonts?.ready.then(() => {
        if (!cancelled) measure();
      });
    }
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [value, items.length, locale]);

  useEffect(() => {
    if (prevValueRef.current !== value) {
      setMorphing(true);
      const timer = window.setTimeout(() => setMorphing(false), 200);
      prevValueRef.current = value;
      return () => window.clearTimeout(timer);
    }
  }, [value]);

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      onMouseLeave={() => onHoverItem(null)}
      className="ep-stream-mode-rail"
    >
      {indicator.width > 0 && (
        <span
          aria-hidden="true"
          data-measured={hasMeasured ? "true" : undefined}
          className="ep-stream-mode-lens-wrap"
          style={{
            width: `${indicator.width}px`,
            transform: `translateX(${indicator.left}px)`,
          }}
        >
          <span
            data-mode={value}
            data-morphing={morphing ? "true" : undefined}
            className="ep-stream-mode-lens"
          />
        </span>
      )}
      {items.map((item) => {
        const active = item.value === value;
        const meta = STREAM_MODE_META[item.value];
        return (
          <button
            key={item.value}
            ref={(el) => {
              buttonRefs.current[item.value] = el;
            }}
            type="button"
            role="tab"
            data-tile-mode={item.value}
            aria-selected={active}
            onMouseEnter={() => onHoverItem(item.value)}
            onFocus={() => onHoverItem(item.value)}
            onBlur={() => onHoverItem(null)}
            onClick={() => onChange(item.value)}
            className={`ep-stream-mode-tile ep-press ${
              active ? "text-white font-semibold" : "text-white/55 hover:text-white/90 font-medium"
            }`}
          >
            <span
              className={`inline-flex items-center justify-center transition-colors duration-300 ${
                active ? meta.activeIcon : "text-white/50"
              }`}
              style={active ? { filter: meta.iconGlow } : undefined}
            >
              {item.icon}
            </span>
            <span className="text-[11.5px] leading-none whitespace-nowrap">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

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
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const loaded = usePlayerStore((s) => s.loaded);
  const pushNote = useNotificationStore((s) => s.push);

  const streamRole = useStreamStore((s) => s.role);
  const activeStream = useStreamStore((s) => s.activeStream);
  const streamQuality = useStreamStore((s) => s.qualityPreset);
  const streamDataMode = useStreamStore((s) => s.dataMode);
  const streamDataSaver = useStreamStore((s) => s.dataSaver);
  const qualityPriority = useStreamStore((s) => s.qualityPriority);
  const streamSwarmStats = useStreamStore((s) => s.swarmStats);
  const streamBitrateKbps = useStreamStore((s) => s.bitrateKbps);
  const shaderCasFsr = useStreamStore((s) => s.shaderCasFsr);
  const shaderAnime4k = useStreamStore((s) => s.shaderAnime4k);
  const audioOnlyEmergency = useStreamStore((s) => s.audioOnlyEmergency);
  const setStreamQuality = useStreamStore((s) => s.setQualityPreset);
  const setStreamDataMode = useStreamStore((s) => s.setDataMode);
  const setQualityPriority = useStreamStore((s) => s.setQualityPriority);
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
        ? `${t("stream.watchingBadge")} · ${maskPeerDisplayName(activeStream.hostUsername, hideParticipants, isAr)}`
        : t("stream.watchingBadge");

  const previewQuality = hoveredQuality ?? streamQuality;
  const qualityDetailLabel = switchingQuality
    ? isAr
      ? "جارٍ التبديل…"
      : "Switching…"
    : previewQuality === "auto"
      ? isAr
        ? "تلقائي"
        : "Adaptive"
      : previewQuality === "audio"
        ? t("stream.modeAudio")
        : `${STREAM_QUALITY_PROFILES[previewQuality].targetKbps} kbps`;

  const qualityCaption =
    previewQuality === "auto"
      ? isAr
        ? "يضبط الجودة تلقائياً حسب سرعة الإنترنت"
        : "Adjusts resolution automatically to your connection"
      : previewQuality === "low"
        ? isAr
          ? `جودة خفيفة للإنترنت الضعيف · ${STREAM_QUALITY_PROFILES.low.targetKbps} kbps`
          : `Light quality for slower connections · ${STREAM_QUALITY_PROFILES.low.targetKbps} kbps`
        : previewQuality === "medium"
          ? isAr
            ? `جودة HD مناسبة لأغلب الاتصالات · ${STREAM_QUALITY_PROFILES.medium.targetKbps} kbps`
            : `Balanced HD quality for most rooms · ${STREAM_QUALITY_PROFILES.medium.targetKbps} kbps`
          : previewQuality === "high"
            ? isAr
              ? `أعلى جودة للإنترنت السريع · ${STREAM_QUALITY_PROFILES.high.targetKbps} kbps`
              : `Crisp Full HD for fast upload links · ${STREAM_QUALITY_PROFILES.high.targetKbps} kbps`
            : isAr
              ? `صوت وترجمة فقط بأقل استهلاك · ${STREAM_QUALITY_PROFILES.audio.targetKbps} kbps`
              : `Audio & subtitles only with minimal data · ${STREAM_QUALITY_PROFILES.audio.targetKbps} kbps`;

  const previewDataMode = hoveredDataMode ?? streamDataMode;
  const dataModeLabel =
    previewDataMode === "balanced"
      ? isAr
        ? "أداء متوازن"
        : "Balanced"
      : previewDataMode === "saver"
        ? isAr
          ? "توفير الباقة"
          : "Data Saver"
        : isAr
          ? "أقصى سرعة"
          : "Full Relay";

  const dataModeCaption =
    previewDataMode === "balanced"
      ? isAr
        ? "توازن مثالي بين الجودة وسلاسة البث"
        : "Balanced quality and peer sharing for smooth playback"
      : previewDataMode === "saver"
        ? isAr
          ? "يقلّل استهلاك الباقة للإنترنت المحدود"
          : "Reduces upload and data use on limited connections"
        : isAr
          ? "أعلى سرعة مشاركة لبث أنعم مع الغرفة"
          : "Maximum peer relay speed to take load off the host";

  const previewModeMeta = STREAM_MODE_META[previewDataMode];

  return (
    <div
      dir={dir}
      role="menu"
      data-stream-mode={previewDataMode}
      aria-label={isAr ? "خيارات البث المباشر" : "Live stream controls"}
      className="flex flex-col gap-3.5"
    >
      <div className="px-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <AppStreamBroadcastIcon
            size={16}
            className={`shrink-0 transition-colors duration-300 ${previewModeMeta.activeIcon}`}
          />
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
            <AppStreamBitrateIcon
              size={12}
              className={`shrink-0 transition-colors duration-300 ${previewModeMeta.accentText}`}
            />
            <span>{bitrateLabel}</span>
          </span>
        </GlassHoverTip>
      </div>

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
              const prevPreset = streamQuality;
              if (streamRole === "viewer") {
                setStreamQuality(preset);
                if (preset === "audio") {
                  const prevAudioOnly = audioOnlyEmergency;
                  setAudioOnlyEmergency(true);
                  void streamViewerSetAudioOnly(true).catch(() => {
                    setAudioOnlyEmergency(prevAudioOnly);
                    setStreamQuality(prevPreset);
                    pushNote(
                      "error",
                      isAr ? "تعذّر التبديل إلى وضع الصوت فقط" : "Could not switch to audio-only mode",
                    );
                    playSoundCue("errorTone");
                  });
                  return;
                }
                if (audioOnlyEmergency) {
                  setAudioOnlyEmergency(false);
                  void streamViewerSetAudioOnly(false).catch(() => {
                    setAudioOnlyEmergency(true);
                    setStreamQuality(prevPreset);
                    pushNote(
                      "error",
                      isAr ? "تعذّر إعادة تفعيل الفيديو" : "Could not re-enable video",
                    );
                    playSoundCue("errorTone");
                  });
                }
                const targetKbps =
                  preset === "auto" ? 0 : STREAM_QUALITY_PROFILES[preset].targetKbps;
                const maxHeight =
                  preset === "auto" ? 0 : STREAM_QUALITY_PROFILES[preset].maxHeight;
                setSwitchingQuality(true);
                void streamViewerRequestQuality(targetKbps, maxHeight)
                  .then(() => {
                    pushNote(
                      "info",
                      isAr
                        ? preset === "auto"
                          ? "تم إرسال طلب جودة تلقائية للمضيف"
                          : `تم إرسال طلب ${maxHeight}p للمضيف`
                        : preset === "auto"
                          ? "Requested Auto quality from host"
                          : `Requested ${maxHeight}p quality from host`,
                    );
                  })
                  .catch(() => {
                    setStreamQuality(prevPreset);
                    pushNote(
                      "error",
                      isAr ? "تعذّر إرسال طلب تغيير الجودة" : "Could not send quality request",
                    );
                  })
                  .finally(() => {
                    setSwitchingQuality(false);
                  });
                return;
              }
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
              const handleSeamlessOrRestart = async () => {
                if (preset !== "auto" && preset !== "audio") {
                  const profile = STREAM_QUALITY_PROFILES[preset];
                  try {
                    const adapted = await streamHostSetQuality(
                      profile.targetKbps,
                      profile.maxHeight,
                    );
                    if (adapted) {
                      setStreamBitrateKbps(profile.targetKbps);
                      return;
                    }
                  } catch {
                    // Fall through to full replace restart.
                  }
                }
                await startOrUpdateHostStream(
                  preset,
                  true,
                  t("stream.subtitlesExtractedToast"),
                );
              };
              void handleSeamlessOrRestart()
                .catch(() => {
                  setStreamQuality(prevPreset);
                  pushNote("error", t("stream.errorStart"));
                  playSoundCue("errorTone");
                })
                .finally(() => {
                  setSwitchingQuality(false);
                });
            }}
          />
        </div>
        <p className="px-1.5 text-[11px] text-white/55 leading-snug">
          {streamRole === "viewer" && previewQuality !== "audio" && previewQuality !== "auto"
            ? isAr
              ? `يطلب من المضيف ضبط جودة البث للغرفة على ${STREAM_QUALITY_PROFILES[previewQuality].maxHeight}p · ${STREAM_QUALITY_PROFILES[previewQuality].targetKbps} kbps`
              : `Requests host to switch room quality to ${STREAM_QUALITY_PROFILES[previewQuality].maxHeight}p · ${STREAM_QUALITY_PROFILES[previewQuality].targetKbps} kbps`
            : qualityCaption}
        </p>
        {streamRole === "host" &&
          streamSwarmStats?.betterHostPeer &&
          (streamSwarmStats.betterHostUploadKbps ?? 0) >= 1200 && (
            <p className="px-1.5 pt-0.5 text-[11px] text-emerald-200/80 leading-snug">
              {isAr
                ? `${maskPeerDisplayName(streamSwarmStats.betterHostPeer, hideParticipants, isAr)} لديه نفس الملف وسرعة رفع أعلى (${(
                    (streamSwarmStats.betterHostUploadKbps ?? 0) / 1000
                  ).toFixed(1)} ميجا) — يمكنه الاستضافة لبث أكثر سلاسة`
                : `${maskPeerDisplayName(streamSwarmStats.betterHostPeer, hideParticipants, isAr)} has the same file with faster upload (${(
                    (streamSwarmStats.betterHostUploadKbps ?? 0) / 1000
                  ).toFixed(1)} Mbps) — can host for smoother playback`}
            </p>
          )}
      </div>

      <div className="space-y-1.5">
        <div className="px-1.5 flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/45">
          <span className="inline-flex items-center gap-1.5">
            <AppStreamSwarmIcon size={13} className="shrink-0 text-white/60" />
            <span>{isAr ? "استهلاك الإنترنت" : "Network"}</span>
          </span>
          <span
            className={`font-medium normal-case tracking-normal transition-colors duration-300 ${previewModeMeta.accentText}`}
          >
            {dataModeLabel}
          </span>
        </div>
        <StreamModeRail
          ariaLabel={isAr ? "وضع الشبكة ومشاركة البيانات" : "Network sharing mode"}
          value={streamDataMode}
          onHoverItem={setHoveredDataMode}
          items={[
            {
              value: "saver",
              label: t("stream.dataModeSaver"),
              icon: <AppStreamModeSaverIcon size={13} />,
            },
            {
              value: "balanced",
              label: t("stream.dataModeBalanced"),
              icon: <AppStreamModeBalancedIcon size={13} />,
            },
            {
              value: "full",
              label: t("stream.dataModeFull"),
              icon: <AppStreamModeFullIcon size={13} />,
            },
          ]}
          onChange={(mode) => {
            const prevMode = streamDataMode;
            setStreamDataMode(mode);
            void streamSetDataMode(mode).catch(() => {
              setStreamDataMode(prevMode);
              pushNote(
                "error",
                isAr ? "تعذّر تغيير وضع الشبكة" : "Could not update network mode",
              );
              playSoundCue("errorTone");
            });
          }}
        />
        <p className="px-1.5 text-[11px] text-white/55 leading-snug">
          {dataModeCaption}
        </p>
      </div>

      {streamRole === "host" && (
        <div className="space-y-1">
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={qualityPriority && streamDataMode !== "saver"}
            disabled={streamDataMode === "saver"}
            onClick={() => {
              const prevPriority = qualityPriority;
              const next = !qualityPriority;
              setQualityPriority(next);
              void streamSetQualityPriority(next).catch(() => {
                setQualityPriority(prevPriority);
                pushNote(
                  "error",
                  isAr ? "تعذّر تحديث أولوية الجودة" : "Could not update quality priority",
                );
                playSoundCue("errorTone");
              });
            }}
            className="ep-menu-row ep-press w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-xl text-start text-xs text-primary/95 hover:text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <AppStreamQualityIcon
                size={14}
                className={`w-3.5 h-3.5 shrink-0 ${
                  qualityPriority && streamDataMode !== "saver" ? "text-ok" : "text-secondary"
                }`}
              />
              <span className="truncate">{t("stream.qualityPriority")}</span>
            </span>
            <GlassSwitchTrack
              checked={qualityPriority && streamDataMode !== "saver"}
              size="sm"
            />
          </button>
          <p className="px-1.5 text-[11px] text-white/55 leading-snug">
            {t("stream.qualityPriorityDesc")}
          </p>
          {streamSwarmStats?.dualTierActive && (
            <div className="px-1.5 pt-0.5 flex items-center gap-1.5 text-[11px] text-white/70 leading-snug">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/80 shrink-0" />
              <span className="truncate">{t("stream.dualTierActive")}</span>
            </div>
          )}
        </div>
      )}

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
            onClick={() => toggleStreamAudioOnlyEmergency(!audioOnlyEmergency)}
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
              .catch(() => {
                pushNote(
                  "error",
                  isAr ? "تعذّر إيقاف البث" : "Could not stop the stream",
                );
                playSoundCue("errorTone");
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
              .catch(() => {
                pushNote(
                  "error",
                  isAr ? "تعذّر مغادرة البث" : "Could not leave the stream",
                );
                playSoundCue("errorTone");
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
