import { memo, useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { formatReadableMediaName } from "../lib/fileMismatch";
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
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import {
  AppCloseIcon,
  AppSignalBarsIcon,
  AppSlidersIcon,
  AppStreamAudioSubIcon,
  AppStreamBroadcastIcon,
} from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { GlassSwitchTrack } from "./ui/GlassSwitch";
import { LtrToken } from "./ui/LtrToken";
import { PlayerPlayIcon } from "./ui/PlayerIcons";
import { SegmentedTabs } from "./ui/SegmentedTabs";

interface ChatStreamStripProps {
  suppressInvite?: boolean;
  onWatchStream?: () => void | Promise<void>;
  onLeaveStream?: () => void | Promise<void>;
}

/**
 * Context-aware borderless P2P stream strip inside ChatSidebar.
 * Collapses to 0px during normal local Watch Parties; appears only when a stream
 * is active, a live stream invite is relevant (no local file open), or a peer
 * explicitly asks the host to stream.
 */
export const ChatStreamStrip = memo(function ChatStreamStrip({
  suppressInvite = false,
  onWatchStream,
  onLeaveStream,
}: ChatStreamStripProps) {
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
  const streamRequestFrom = useStreamStore((s) => s.streamRequestFrom);
  const audioOnlyEmergency = useStreamStore((s) => s.audioOnlyEmergency);
  const setStreamQuality = useStreamStore((s) => s.setQualityPreset);
  const setStreamDataMode = useStreamStore((s) => s.setDataMode);
  const setStreamBitrateKbps = useStreamStore((s) => s.setBitrateKbps);
  const setStreamRequestFrom = useStreamStore((s) => s.setStreamRequestFrom);
  const setAudioOnlyEmergency = useStreamStore((s) => s.setAudioOnlyEmergency);
  const resetStreamStore = useStreamStore((s) => s.reset);

  const [streamBusy, setStreamBusy] = useState(false);
  const [tuneOpen, setTuneOpen] = useState(false);

  useEffect(() => {
    if (streamRole === "idle") {
      setTuneOpen(false);
    }
  }, [streamRole]);

  const showLiveInvite =
    !suppressInvite && streamRole === "idle" && Boolean(activeStream) && !selectedFilePath;
  const showRequestPrompt =
    streamRole === "idle" &&
    !activeStream &&
    Boolean(selectedFilePath) &&
    Boolean(streamRequestFrom);
  const showStrip = streamRole !== "idle" || showLiveInvite || showRequestPrompt;

  return (
    <AnimatedCollapse open={showStrip} variant="liquid">
      <div dir={dir} className="px-4 pb-1.5 shrink-0">
        <div
          data-live={streamRole !== "idle" || showLiveInvite ? "true" : "false"}
          className="ep-chat-stream-strip rounded-[16px] px-2.5 py-1.5"
        >
          {showLiveInvite && activeStream && (
            <div className="flex items-center justify-between gap-2 min-h-[28px]">
              <div className="flex items-center gap-2 min-w-0">
                <AppStreamBroadcastIcon size={13} className="shrink-0 text-emerald-300/90" />
                <GlassHoverTip
                  placement="top"
                  label={formatReadableMediaName(activeStream.mediaName).label || activeStream.mediaName}
                >
                  <span className="text-[11.5px] font-medium text-white/90 truncate">
                    {isAr ? (
                      <>
                        يبث <LtrToken>{activeStream.hostUsername}</LtrToken>
                      </>
                    ) : (
                      <>
                        <LtrToken>{activeStream.hostUsername}</LtrToken> is live
                      </>
                    )}
                  </span>
                </GlassHoverTip>
              </div>
              <button
                type="button"
                disabled={streamBusy}
                onClick={() => {
                  if (streamBusy || !onWatchStream) return;
                  setStreamBusy(true);
                  void Promise.resolve(onWatchStream()).finally(() => {
                    setStreamBusy(false);
                  });
                }}
                className="ep-glass-stream-pill ep-press h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap"
              >
                <span>{t("stream.watchShort")}</span>
              </button>
            </div>
          )}

          {showRequestPrompt && streamRequestFrom && (
            <div className="flex items-center justify-between gap-2 min-h-[28px]">
              <div className="flex items-center gap-2 min-w-0">
                <AppStreamBroadcastIcon size={13} className="shrink-0 text-emerald-300/90" />
                <span className="text-[11.5px] font-medium text-white/90 truncate">
                  {isAr ? (
                    <>
                      طلب <LtrToken>{streamRequestFrom}</LtrToken> البث
                    </>
                  ) : (
                    <>
                      <LtrToken>{streamRequestFrom}</LtrToken> asked to stream
                    </>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={streamBusy}
                  onClick={() => {
                    if (streamBusy) return;
                    setStreamBusy(true);
                    void startOrUpdateHostStream(
                      streamQuality,
                      false,
                      t("stream.subtitlesExtractedToast"),
                    )
                      .then(() => {
                        setStreamRequestFrom(null);
                      })
                      .catch(() => {
                        pushNote("error", t("stream.errorStart"));
                        playSoundCue("errorTone");
                      })
                      .finally(() => {
                        setStreamBusy(false);
                      });
                  }}
                  className="ep-glass-stream-pill ep-press h-7 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium text-white cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap"
                >
                  <PlayerPlayIcon size={10} />
                  <span>{isAr ? "بث" : "Stream"}</span>
                </button>
                <button
                  type="button"
                  aria-label={isAr ? "تجاهل طلب البث" : "Dismiss stream request"}
                  onClick={() => setStreamRequestFrom(null)}
                  className="ep-bar-icon-btn ep-press h-6 w-6 rounded-full inline-flex items-center justify-center text-muted hover:text-white cursor-pointer"
                >
                  <AppCloseIcon size={11} />
                </button>
              </div>
            </div>
          )}

          {streamRole !== "idle" && (
            <div>
              <div className="flex items-center justify-between gap-2 min-h-[28px]">
                <div className="flex items-center gap-2 min-w-0">
                  <AppStreamBroadcastIcon size={13} className="shrink-0 text-emerald-300/90" />
                  <span className="text-[11.5px] font-medium text-white/90 truncate">
                    {t(
                      streamRole === "host"
                        ? "stream.hostingBadge"
                        : "stream.watchingBadge",
                    )}
                  </span>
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
                    <span className="inline-flex items-center gap-1 text-[10.5px] text-secondary shrink-0">
                      <AppSignalBarsIcon
                        bars={
                          streamBitrateKbps >= 900
                            ? 4
                            : streamBitrateKbps >= 500
                              ? 3
                              : 2
                        }
                        size={11}
                      />
                      <span dir="ltr" className="num inline-block">
                        {`${Math.round(streamBitrateKbps || activeStream?.bitrateKbps || 0)} kbps`}
                      </span>
                    </span>
                  </GlassHoverTip>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setTuneOpen((v) => !v)}
                    aria-expanded={tuneOpen}
                    aria-label={isAr ? "خيارات البث" : "Stream options"}
                    className={`ep-bar-icon-btn ep-press h-7 w-7 rounded-full inline-flex items-center justify-center cursor-pointer ${
                      tuneOpen
                        ? "bg-white/[0.12] text-white"
                        : "text-muted hover:text-white"
                    }`}
                  >
                    <AppSlidersIcon size={12} />
                  </button>
                  {streamRole === "host" ? (
                    <button
                      type="button"
                      disabled={streamBusy}
                      onClick={() => {
                        if (streamBusy) return;
                        setStreamBusy(true);
                        void streamHostStop()
                          .then(() => {
                            resetStreamStore();
                            playSoundCue("streamStopped");
                          })
                          .finally(() => {
                            setStreamBusy(false);
                          });
                      }}
                      className="ep-bar-pill ep-press h-7 px-2.5 rounded-full text-[11px] font-medium text-bad hover:text-white hover:bg-bad/15 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      <span>{t("stream.stopShort")}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={streamBusy}
                      onClick={() => {
                        if (streamBusy) return;
                        setStreamBusy(true);
                        void Promise.resolve(
                          onLeaveStream
                            ? onLeaveStream()
                            : streamViewerLeave().then(() => {
                                resetStreamStore();
                              }),
                        )
                          .then(() => {
                            playSoundCue("streamStopped");
                          })
                          .finally(() => {
                            setStreamBusy(false);
                          });
                      }}
                      className="ep-bar-pill ep-press h-7 px-2.5 rounded-full text-[11px] font-medium text-bad hover:text-white hover:bg-bad/15 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      <span>{t("stream.leaveShort")}</span>
                    </button>
                  )}
                </div>
              </div>

              <AnimatedCollapse open={tuneOpen} variant="liquid">
                <div className="space-y-2 pt-2 pb-0.5">
                  {streamRole === "host" && (
                    <SegmentedTabs
                      ariaLabel={isAr ? "جودة البث" : "Stream quality"}
                      size="xs"
                      variant="subtle"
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
                        if (streamBusy) return;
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
                        setStreamBusy(true);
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
                            setStreamBusy(false);
                          });
                      }}
                    />
                  )}
                  <GlassHoverTip
                    className="block w-full"
                    label={t("stream.dataSaverTip")}
                    placement="top"
                  >
                    <SegmentedTabs
                      ariaLabel={isAr ? "وضع مشاركة البيانات" : "Data sharing mode"}
                      size="xs"
                      variant="subtle"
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
                  {streamRole === "viewer" && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={audioOnlyEmergency}
                      onClick={() => {
                        const next = !audioOnlyEmergency;
                        setAudioOnlyEmergency(next);
                        void streamViewerSetAudioOnly(next).catch(() => undefined);
                      }}
                      className="ep-menu-row ep-press w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-start text-[11px] font-medium text-primary/90 hover:text-white cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <AppStreamAudioSubIcon
                          size={14}
                          className={`w-3.5 h-3.5 shrink-0 ${audioOnlyEmergency ? "text-ok" : "text-secondary"}`}
                        />
                        <span className="truncate">{t("stream.audioOnlyEmergency")}</span>
                      </span>
                      <GlassSwitchTrack checked={audioOnlyEmergency} size="sm" />
                    </button>
                  )}
                </div>
              </AnimatedCollapse>
            </div>
          )}
        </div>
      </div>
    </AnimatedCollapse>
  );
});
