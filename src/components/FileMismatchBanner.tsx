import { useEffect, useState } from "react";
import type { PartyFileMismatch } from "../lib/fileMismatch";
import type { LocalMatchCandidate } from "../lib/localLibrary";
import { maskPeerDisplayName } from "../lib/syncController";
import { useAppStore } from "../store/useAppStore";
import { usePresencePayload } from "../lib/useAnimatedPresence";
import { useStreamRequestState } from "../lib/useStreamRequestState";
import { useI18n } from "../i18n";
import { formatPlural } from "../i18n/plural";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import {
  AppAlertIcon,
  AppChevronIcon,
  AppCloseIcon,
  AppFolderIcon,
  AppResetIcon,
  AppSeasonFolderIcon,
  AppStreamBroadcastIcon,
} from "./ui/AppIcons";
import {
  PartyAlignSceneIcon,
  PartyFpsMatchIcon,
  PartyMismatchIcon,
  PlayerPlayIcon,
} from "./ui/PlayerIcons";

interface FileMismatchBannerProps {
  mismatch: PartyFileMismatch | null;
  localMatches?: LocalMatchCandidate[];
  searchingLocalMatches?: boolean;
  partyAutoOpenMedia?: "auto" | "ask";
  showWindowBar: boolean;
  inline?: boolean;
  onChooseFile: () => void;
  onChooseFolder?: () => void;
  onSwitchEpisode?: (index: number) => void;
  onOpenLocalMatch?: (candidate: LocalMatchCandidate) => void;
  onRescanLocalMatches?: () => void;
  onEnableAutoOpen?: () => void;
  onMatchFps?: (scale: number, label: string | null) => void;
  onAlignScene?: () => void;
  onWatchStream?: () => void;
  onRequestStream?: () => void;
  activeStreamHost?: string | null;
  onDismiss: () => void;
}

export function FileMismatchBanner({
  mismatch,
  localMatches = [],
  searchingLocalMatches = false,
  partyAutoOpenMedia,
  showWindowBar,
  inline = false,
  onChooseFile,
  onChooseFolder,
  onSwitchEpisode,
  onOpenLocalMatch,
  onRescanLocalMatches,
  onEnableAutoOpen,
  onMatchFps,
  onAlignScene,
  onWatchStream,
  onRequestStream,
  activeStreamHost = null,
  onDismiss,
}: FileMismatchBannerProps) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const displayStreamHost = activeStreamHost
    ? maskPeerDisplayName(activeStreamHost, hideParticipants, isAr)
    : null;
  const reqState = useStreamRequestState();
  const presence = usePresencePayload(mismatch, 180);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const mismatchSig = mismatch?.signature ?? null;
  useEffect(() => {
    setSelectedIdx(0);
    setPickerOpen(false);
    setDetailsOpen(false);
  }, [mismatchSig, localMatches.length]);

  if (!presence.mounted || !presence.value) {
    return null;
  }

  const item = presence.value;
  const activeLocalMatch =
    !item.matchedPlaylistItem && localMatches.length > 0
      ? localMatches[Math.min(selectedIdx, localMatches.length - 1)]
      : null;
  const topClass = showWindowBar ? "top-14" : "top-5";

  const showFpsButton =
    item.kind === "fpsMismatch" &&
    typeof item.suggestedFpsScale === "number" &&
    Boolean(onMatchFps);
  const showAlignButton =
    item.kind === "durationMismatch" &&
    item.sourceRelation === "differentCut" &&
    Boolean(onAlignScene);

  const hasPrimaryFix = Boolean(
    item.matchedPlaylistItem || activeLocalMatch || showFpsButton || showAlignButton,
  );
  const showInlineSeasonFolder =
    !hasPrimaryFix && item.kind === "notOpenOnPc" && Boolean(onChooseFolder);
  const hasSecondaryDetails = Boolean(
    (item.localChip && item.peerChip) || activeLocalMatch || hasPrimaryFix,
  );

  return (
    <div
      role="alert"
      dir={dir}
      aria-live="polite"
      className={
        inline
          ? "w-full max-w-[500px] pointer-events-none select-none"
          : `fixed left-1/2 -translate-x-1/2 z-30 max-w-[500px] w-[calc(100vw-2rem)] transition-[top] duration-300 ${topClass} pointer-events-none select-none`
      }
    >
      <div
        data-glass-region="true"
        className={`ep-glass-warning rounded-[16px] px-3.5 py-2.5 flex items-start gap-3 ${
          presence.exiting
            ? "pointer-events-none anim-fade-slide-down"
            : "pointer-events-auto anim-fade-slide-up"
        }`}
      >
        <div className="ep-warning-badge h-7.5 w-7.5 rounded-xl flex items-center justify-center text-amber-200 shrink-0 mt-0.5">
          <AppAlertIcon variant="warn" size={16} />
        </div>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[12.5px] font-semibold tracking-tight text-white">
                  {item.title}
                </span>
                {item.deltaBadge && (
                  <span className="num text-[10.5px] font-semibold text-warn/90 shrink-0">
                    {item.deltaBadge}
                  </span>
                )}
              </div>
              <GlassHoverTip label={item.message} className="block min-w-0">
                <p className="text-[11px] text-secondary leading-snug mt-0.5 line-clamp-2">{item.message}</p>
              </GlassHoverTip>
            </div>

            <GlassHoverTip label={isAr ? "إغلاق التنبيه" : "Dismiss warning"} className="inline-flex shrink-0 -me-1 -mt-0.5">
              <button
                type="button"
                onClick={onDismiss}
                aria-label={isAr ? "إغلاق تنبيه اختلاف الملف" : "Dismiss mismatch warning"}
                className="ep-bar-icon-btn h-6 w-6 rounded-full flex items-center justify-center text-muted hover:text-white shrink-0 cursor-pointer"
              >
                <AppCloseIcon size={13} />
              </button>
            </GlassHoverTip>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onWatchStream && displayStreamHost && (
              <button
                type="button"
                onClick={onWatchStream}
                className="ep-glass-stream-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer whitespace-nowrap"
              >
                <AppStreamBroadcastIcon size={12} className="shrink-0 text-emerald-200/95" />
                {isAr ? "مشاهدة البث" : "Watch Stream"}
              </button>
            )}
            {!activeStreamHost && item.kind === "notOpenOnPc" && onRequestStream && (
              <button
                type="button"
                disabled={reqState.disabled}
                onClick={onRequestStream}
                className="ep-bar-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-200/90 hover:text-white cursor-pointer whitespace-nowrap disabled:opacity-65 disabled:cursor-default"
              >
                <AppStreamBroadcastIcon size={12} className="shrink-0 text-emerald-300/90" />
                <span>
                  {reqState.requestPending
                    ? isAr
                      ? "بانتظار البث…"
                      : "Waiting…"
                    : reqState.cooldownSecs > 0
                      ? isAr
                        ? `طلب بث (${reqState.cooldownSecs}ث)`
                        : `Request (${reqState.cooldownSecs}s)`
                      : isAr
                        ? "طلب بث"
                        : "Request Stream"}
                </span>
              </button>
            )}
            {item.matchedPlaylistItem && onSwitchEpisode && (
              <button
                type="button"
                onClick={() => onSwitchEpisode(item.matchedPlaylistItem!.index)}
                className="ep-warning-action ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer"
              >
                <PlayerPlayIcon size={11} />
                <span>{isAr ? `فتح ${item.matchedPlaylistItem.label}` : `Open ${item.matchedPlaylistItem.label}`}</span>
              </button>
            )}

            {activeLocalMatch && onOpenLocalMatch && (
              <>
                <GlassHoverTip label={activeLocalMatch.fileName} detail={activeLocalMatch.reason || activeLocalMatch.path} className="inline-flex max-w-[260px]">
                  <button
                    type="button"
                    onClick={() => onOpenLocalMatch(activeLocalMatch)}
                    className="ep-warning-action ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer max-w-[260px]"
                  >
                    <PlayerPlayIcon size={11} className="shrink-0" />
                    <span className="truncate">
                      {activeLocalMatch.isCloudPlaceholder
                        ? isAr
                          ? `تنزيل ومزامنة: ${activeLocalMatch.fileName}`
                          : `Download & Sync: ${activeLocalMatch.fileName}`
                        : isAr
                          ? `فتح ومزامنة: ${activeLocalMatch.fileName}`
                          : `Open & Sync: ${activeLocalMatch.fileName}`}
                    </span>
                  </button>
                </GlassHoverTip>
                {localMatches.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setPickerOpen((v) => !v)}
                    aria-expanded={pickerOpen}
                    className="ep-bar-pill ep-press h-6.5 px-2 rounded-full inline-flex items-center gap-1 text-[10.5px] font-medium text-secondary hover:text-white cursor-pointer"
                  >
                    <span>
                      {formatPlural(locale, localMatches.length, {
                        one: isAr ? "نتيجة واحدة" : "{count} match",
                        two: "نتيجتان",
                        few: "{count} نتائج",
                        many: "{count} نتيجة",
                        other: isAr ? "{count} نتيجة" : "{count} matches",
                      })}
                    </span>
                    <AppChevronIcon
                      direction={isAr ? "left" : "right"}
                      size={10}
                      className={`transition-transform duration-150 ${pickerOpen ? (isAr ? "-rotate-90" : "rotate-90") : ""}`}
                    />
                  </button>
                )}
              </>
            )}

            {!activeLocalMatch && searchingLocalMatches && !item.matchedPlaylistItem && (
              <span className="text-[10.5px] text-muted px-1">
                {isAr ? "جارٍ البحث في جهازك…" : "Searching your PC…"}
              </span>
            )}

            {showFpsButton && (
              <button
                type="button"
                onClick={() =>
                  onMatchFps?.(item.suggestedFpsScale!, item.suggestedFpsLabel)
                }
                className="ep-warning-action ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer"
              >
                <PartyFpsMatchIcon size={12} />
                <span>
                  {item.suggestedFpsLabel
                    ? isAr
                      ? `مطابقة ${item.suggestedFpsLabel}`
                      : `Match ${item.suggestedFpsLabel}`
                    : isAr
                      ? "مطابقة FPS"
                      : "Match FPS"}
                </span>
              </button>
            )}

            {showAlignButton && (
              <button
                type="button"
                onClick={onAlignScene}
                className="ep-warning-action ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer"
              >
                <PartyAlignSceneIcon size={12} />
                <span>{isAr ? "مواءمة المشهد…" : "Align Scene…"}</span>
              </button>
            )}

            {!hasPrimaryFix && (
              <>
                <button
                  type="button"
                  onClick={onChooseFile}
                  className="ep-warning-action ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer"
                >
                  <AppFolderIcon size={12} />
                  <span>
                    {item.kind === "notOpenOnPc"
                      ? (isAr ? "فتح فيديو…" : "Open Video…")
                      : (isAr ? "اختيار فيديو مختلف…" : "Choose Different Video…")}
                  </span>
                </button>
                {showInlineSeasonFolder && (
                  <button
                    type="button"
                    onClick={onChooseFolder}
                    className="ep-bar-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-secondary hover:text-white cursor-pointer"
                  >
                    <AppSeasonFolderIcon size={12} />
                    <span>{isAr ? "مجلد الموسم…" : "Season Folder…"}</span>
                  </button>
                )}
                {!searchingLocalMatches &&
                  onRescanLocalMatches &&
                  (item.kind === "notOpenOnPc" || item.kind === "differentFile") && (
                    <GlassHoverTip
                      label={isAr ? "إعادة البحث في مجلدات الوسائط" : "Re-scan media folders"}
                      detail={
                        isAr
                          ? "البحث عن ملف تم تنزيله حديثاً"
                          : "Look for a newly downloaded file"
                      }
                    >
                      <button
                        type="button"
                        onClick={onRescanLocalMatches}
                        className="ep-bar-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-secondary hover:text-white cursor-pointer"
                      >
                        <AppResetIcon size={11} />
                        <span>{isAr ? "إعادة البحث" : "Rescan"}</span>
                      </button>
                    </GlassHoverTip>
                  )}
              </>
            )}

            {partyAutoOpenMedia === "ask" &&
              (activeLocalMatch || item.matchedPlaylistItem) &&
              onEnableAutoOpen && (
                <GlassHoverTip
                  label={isAr ? "فتح تلقائي دائماً" : "Always auto-open"}
                  detail={
                    isAr
                      ? "فتح فيديوهات الغرفة المطابقة تلقائياً بدون سؤال"
                      : "Open matching party videos without asking"
                  }
                >
                  <button
                    type="button"
                    onClick={onEnableAutoOpen}
                    className="ep-bar-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1 text-[10.5px] font-medium text-secondary hover:text-white cursor-pointer"
                  >
                    <span>{isAr ? "فتح تلقائي دائماً" : "Always auto-open"}</span>
                  </button>
                </GlassHoverTip>
              )}

            {hasSecondaryDetails && (
              <button
                type="button"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((v) => !v)}
                className="ep-bar-pill ep-press h-6.5 px-2 rounded-full inline-flex items-center gap-1 text-[10.5px] font-medium text-secondary hover:text-white cursor-pointer"
              >
                <span>{detailsOpen ? (isAr ? "أقل" : "Less") : (isAr ? "التفاصيل" : "Details")}</span>
                <AppChevronIcon
                  direction={isAr ? "left" : "right"}
                  size={10}
                  className={`transition-transform duration-150 ${detailsOpen ? (isAr ? "-rotate-90" : "rotate-90") : ""}`}
                />
              </button>
            )}
          </div>

          <AnimatedCollapse open={detailsOpen} innerClassName="pt-1 space-y-1.5">
            {item.localChip && item.peerChip && (
              <div className="flex items-center gap-1.5 text-[10.5px] min-w-0">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/[0.06] text-secondary min-w-0 max-w-[46%]">
                  <span className="text-white/70 shrink-0">{isAr ? "جهازك:" : "Your PC:"}</span>
                  <GlassHoverTip label={item.localChipTitle ?? item.localChip} className="min-w-0 truncate">
                    <span className="truncate text-primary/90 font-medium">
                      {item.localChip}
                    </span>
                  </GlassHoverTip>
                </span>
                <span className="inline-flex items-center text-muted/75 shrink-0" aria-hidden="true">
                  <PartyMismatchIcon size={13} />
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-warn/[0.08] text-warn min-w-0 max-w-[48%]">
                  <span className="opacity-80 shrink-0">{item.peerChipOwner}:</span>
                  <GlassHoverTip label={item.peerChipTitle ?? item.peerChip} className="min-w-0 truncate">
                    <span className="truncate font-medium">
                      {item.peerChip}
                    </span>
                  </GlassHoverTip>
                </span>
              </div>
            )}

            {activeLocalMatch && (
              <div className="text-[10.5px] text-secondary/90 truncate">
                {isAr ? "موجود في " : "Found in "}
                <span className="text-primary">{activeLocalMatch.folderLabel}</span> ·{" "}
                {activeLocalMatch.reason}
              </div>
            )}

            {hasPrimaryFix && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={onChooseFile}
                  className="ep-bar-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-secondary hover:text-white cursor-pointer"
                >
                  <AppFolderIcon size={12} />
                  <span>
                    {item.kind === "notOpenOnPc"
                      ? isAr
                        ? "فتح فيديو…"
                        : "Open Video…"
                      : isAr
                        ? "اختيار فيديو مختلف…"
                        : "Choose Different Video…"}
                  </span>
                </button>
              </div>
            )}
          </AnimatedCollapse>

          <AnimatedCollapse
            open={pickerOpen && localMatches.length > 1}
            innerClassName="pt-1 space-y-1"
          >
            {localMatches.map((cand, idx) => (
              <button
                key={cand.path}
                type="button"
                onClick={() => {
                  setSelectedIdx(idx);
                  setPickerOpen(false);
                  onOpenLocalMatch?.(cand);
                }}
                className={`ep-menu-row ep-press w-full text-start rounded-xl px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2 cursor-pointer ${
                  idx === selectedIdx
                    ? "bg-white/[0.12] text-white"
                    : "bg-white/[0.04] text-secondary hover:bg-white/[0.09] hover:text-white"
                }`}
              >
                <span className="truncate font-medium">{cand.fileName}</span>
                <span className="text-[10px] text-muted shrink-0">
                  {cand.folderLabel} · {cand.reason}
                </span>
              </button>
            ))}
          </AnimatedCollapse>
        </div>
      </div>
    </div>
  );
}
