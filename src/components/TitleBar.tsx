import { getCurrentWindow, LogicalSize, PhysicalSize } from "@tauri-apps/api/window";
import {
  AppBugReportIcon,
  AppCloseIcon,
  AppMaximizeIcon,
  AppMinimizeIcon,
  AppMiniPlayerIcon,
  AppPinIcon,
  AppResetIcon,
  AppUpdateArrowIcon,
  AppUpdateProgressIcon,
} from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { isDesktop } from "../lib/bridge";
import { openBugReport } from "../lib/errorCapture";
import { windowDragFromMaximized } from "../lib/mpv";
import { playSoundCue } from "../lib/soundEffects";
import { useAppStore } from "../store/useAppStore";
import { useUpdaterStore } from "../store/useUpdaterStore";
import { useI18n } from "../i18n";

function isTitleBarInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'button, a, input, select, textarea, label, summary, [role="button"], [role="link"], [role="menuitem"]',
    ),
  );
}

// Kept at module scope so exiting WatchRoom while in mini mode still restores
// the pre-mini window dimensions after TitleBar remounts on HomeScreen.
let savedMiniBounds: { width: number; height: number; wasMaximized: boolean } | null = null;

interface TitleBarProps {
  leftSlot: ReactNode;
  rightActions?: ReactNode;
  onOpenUpdates?: () => void;
  glassControls?: boolean;
}

export function TitleBar({ leftSlot, rightActions, onOpenUpdates, glassControls = false }: TitleBarProps) {
  const { t, locale, dir } = useI18n();
  const isAr = locale === "ar";
  const [isMaximized, setIsMaximized] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const openSettings = useAppStore((s) => s.openSettings);
  const screen = useAppStore((s) => s.screen);
  const alwaysOnTop = useAppStore((s) => s.alwaysOnTop);
  const miniMode = useAppStore((s) => s.miniMode);
  const setAlwaysOnTop = useAppStore((s) => s.setAlwaysOnTop);
  const setMiniMode = useAppStore((s) => s.setMiniMode);
  const updateStatus = useUpdaterStore((s) => s.status);
  const updateProgress = useUpdaterStore((s) => s.progress);
  const isDownloadingUpdate = useUpdaterStore((s) => s.isDownloading);
  const isUpdatePaused = useUpdaterStore((s) => s.isPaused);
  const isApplyingUpdate = useUpdaterStore((s) => s.isApplying);
  const updateError = useUpdaterStore((s) => s.error);
  const startUpdateDownload = useUpdaterStore((s) => s.startDownload);
  const applyAndRestartUpdate = useUpdaterStore((s) => s.applyAndRestart);

  const handleOpenUpdates = () => {
    if (onOpenUpdates) {
      onOpenUpdates();
    } else {
      openSettings("updates");
    }
  };

  const showUpdatePill = screen === "home";
  const availableRelease = updateStatus?.availableRelease ?? null;
  const availability = updateStatus?.availability;
  const rawPercent = Math.max(0, Math.min(100, Math.round(updateProgress?.percent ?? 0)));
  const progressFraction = rawPercent / 100;
  const isVerifying = updateProgress?.stage === "verifying";

  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    let unlisten: (() => void) | null = null;

    const bind = async () => {
      try {
        const win = getCurrentWindow();
        if (useAppStore.getState().alwaysOnTop) {
          await win.setAlwaysOnTop(true);
        }
        const max = await win.isMaximized();
        if (active) setIsMaximized(max);
        const fn = await win.onResized(async () => {
          try {
            const next = await win.isMaximized();
            if (active) setIsMaximized(next);
          } catch {
            // Ignore resize query failure during teardown
          }
        });
        if (active) unlisten = fn;
        else fn();
      } catch {
        // Ignore outside Tauri runtime
      }
    };

    void bind();
    return () => {
      active = false;
      unlisten?.();
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handleMinimize = async () => {
    if (!isDesktop()) return;
    await getCurrentWindow().minimize().catch(() => undefined);
  };

  const handleToggleMaximize = async () => {
    if (!isDesktop()) return;
    const win = getCurrentWindow();
    await win.toggleMaximize().catch(() => undefined);
    try {
      setIsMaximized(await win.isMaximized());
    } catch {
      // Ignore state refresh failure
    }
  };

  const handleClose = async () => {
    if (!isDesktop()) return;
    await getCurrentWindow().close().catch(() => undefined);
  };

  const handleToggleAlwaysOnTop = async () => {
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    if (!isDesktop()) return;
    try {
      await getCurrentWindow().setAlwaysOnTop(next);
    } catch {
      // Ignore outside Tauri runtime
    }
  };

  const handleToggleMiniMode = async () => {
    const next = !miniMode;
    setMiniMode(next);
    playSoundCue("miniModeSnap");
    if (!isDesktop()) return;
    try {
      const win = getCurrentWindow();
      if (next) {
        const wasMax = await win.isMaximized();
        if (wasMax) {
          await win.unmaximize();
        }
        const size = await win.innerSize();
        savedMiniBounds = {
          width: size.width,
          height: size.height,
          wasMaximized: wasMax,
        };
        await win.setMinSize(new LogicalSize(360, 200));
        await win.setSize(new LogicalSize(480, 270));
        await win.setAlwaysOnTop(true);
      } else {
        const prev = savedMiniBounds;
        savedMiniBounds = null;
        await win.setMinSize(new LogicalSize(1024, 640));
        await win.setAlwaysOnTop(useAppStore.getState().alwaysOnTop);
        if (prev) {
          await win.setSize(new PhysicalSize(prev.width, prev.height));
          if (prev.wasMaximized) {
            await win.maximize();
          }
        }
      }
      window.dispatchEvent(new Event("resize"));
    } catch {
      // Ignore outside Tauri runtime
    }
  };

  useEffect(() => {
    // Leaving the room while in mini mode must restore the normal window size.
    if (screen !== "room" && miniMode) {
      void handleToggleMiniMode();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, miniMode]);

  useEffect(() => {
    const onSetMini = (e: Event) => {
      const enabled = Boolean((e as CustomEvent<{ enabled?: boolean }>).detail?.enabled);
      if (enabled !== miniMode) {
        void handleToggleMiniMode();
      }
    };
    window.addEventListener("epilod:set-mini-mode", onSetMini);
    return () => window.removeEventListener("epilod:set-mini-mode", onSetMini);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [miniMode]);

  const handleMaximizedTitleMouseDown = (e: ReactMouseEvent<HTMLElement>) => {
    if (!isDesktop() || !isMaximized || e.button !== 0 || isTitleBarInteractiveTarget(e.target)) {
      return;
    }
    if (e.detail === 2) {
      e.preventDefault();
      void handleToggleMaximize();
      return;
    }
    if (e.detail !== 1) return;

    e.preventDefault();
    dragCleanupRef.current?.();
    const startX = e.screenX;
    const startY = e.screenY;

    const cleanup = () => {
      window.removeEventListener("mousemove", handleMove, true);
      window.removeEventListener("mouseup", handleUp, true);
      window.removeEventListener("blur", handleUp);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    const handleUp = () => {
      cleanup();
    };

    const handleMove = (moveEv: MouseEvent) => {
      if ((moveEv.buttons & 1) === 0) {
        cleanup();
        return;
      }
      if (Math.hypot(moveEv.screenX - startX, moveEv.screenY - startY) >= 4) {
        cleanup();
        setIsMaximized(false);
        void windowDragFromMaximized().catch(() => undefined);
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", handleMove, true);
    window.addEventListener("mouseup", handleUp, true);
    window.addEventListener("blur", handleUp);
  };

  return (
    <header
      data-tauri-drag-region={isMaximized ? "false" : "deep"}
      onMouseDown={handleMaximizedTitleMouseDown}
      className="h-[46px] shrink-0 flex items-center select-none px-4 pt-1"
    >
      <div className="flex items-center gap-2.5 min-w-0 shrink overflow-hidden pe-3 h-full">
        {leftSlot}
      </div>

      <div
        className="flex-1 h-full min-w-4"
        aria-hidden="true"
      />

      <div className="flex items-center gap-2 h-full shrink-0">
        {showUpdatePill && (
          isDownloadingUpdate ? (
            <GlassHoverTip
              placement="bottom"
              label={
                isAr
                  ? isVerifying
                    ? "جارٍ التحقق من حزمة التحديث"
                    : "جارٍ تحميل التحديث في الخلفية"
                  : updateProgress?.message || "Downloading update in background"
              }
              className="inline-flex items-center shrink-0"
            >
              <button
                type="button"
                data-glass-region={glassControls ? "true" : undefined}
                onClick={handleOpenUpdates}
                dir={dir}
                aria-label={
                  isVerifying
                    ? isAr
                      ? "جارٍ التحقق من التحديث 100%"
                      : "Updating — Verifying package 100%"
                    : isAr
                      ? `جارٍ التحديث${availableRelease ? ` v${availableRelease.version}` : ""} (${rawPercent}%)`
                      : `Updating${availableRelease ? ` v${availableRelease.version}` : ""} (${rawPercent}%)`
                }
                className="ep-glass-pill ep-update-pill ep-press relative overflow-hidden h-7 ps-2 pe-2.5 rounded-full inline-flex items-center gap-1.5 text-[11.5px] font-medium text-white/90 hover:text-white cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-0 bg-sky-300/[0.12] ${isAr ? "origin-right" : "origin-left"} transition-transform duration-150 ease-out`}
                  style={{ transform: `scaleX(${isVerifying ? 1 : progressFraction})` }}
                />
                <AppUpdateProgressIcon
                  progress={progressFraction}
                  verifying={isVerifying}
                  size={15}
                  className="relative z-10 text-sky-200/90 shrink-0"
                />
                <span className="relative z-10 whitespace-nowrap">
                  {isVerifying ? (
                    <>
                      <span className="hidden sm:inline">
                        {isAr ? "جارٍ التحقق" : "Verifying Update"}
                      </span>
                      <span className="sm:hidden">{isAr ? "تحقق" : "Verifying"}</span>
                    </>
                  ) : (
                    <>
                      <span className="hidden sm:inline">
                        {isAr
                          ? `جارٍ التحديث${availableRelease ? ` v${availableRelease.version}` : ""}`
                          : `Updating${availableRelease ? ` v${availableRelease.version}` : ""}`}
                      </span>
                      <span className="sm:hidden">
                        {availableRelease
                          ? `v${availableRelease.version}`
                          : isAr
                            ? "تحديث"
                            : "Updating"}
                      </span>
                    </>
                  )}
                </span>
                <span className="relative z-10 num text-[11px] font-medium text-white/60 shrink-0">
                  {isVerifying ? 100 : rawPercent}%
                </span>
              </button>
            </GlassHoverTip>
          ) : availability === "downloadedReady" && availableRelease ? (
            <div
              dir={dir}
              data-glass-region={glassControls ? "true" : undefined}
              data-update-state="ready"
              className="ep-glass-pill ep-update-pill h-7 ps-2.5 pe-[3px] rounded-full inline-flex items-center gap-1.5"
            >
              <GlassHoverTip
                placement="bottom"
                label={
                  isAr
                    ? `عرض تفاصيل الإصدار v${availableRelease.version}`
                    : `View v${availableRelease.version} release details`
                }
                className="inline-flex items-center"
              >
                <button
                  type="button"
                  onClick={handleOpenUpdates}
                  className="ep-press inline-flex items-center gap-1.5 text-[11.5px] font-medium text-white/90 hover:text-white cursor-pointer"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0" />
                  <span className="whitespace-nowrap">
                    <span className="hidden sm:inline">
                      {isAr ? "تحديث جاهز · " : "Update Ready · "}
                    </span>
                    <span className="num text-white/65">v{availableRelease.version}</span>
                  </span>
                </button>
              </GlassHoverTip>
              <GlassHoverTip
                placement="bottom"
                label={
                  isAr
                    ? `إعادة التشغيل وتثبيت v${availableRelease.version}`
                    : `Restart & install v${availableRelease.version}`
                }
                className="inline-flex items-center shrink-0"
              >
                <button
                  type="button"
                  disabled={isApplyingUpdate}
                  onClick={() => void applyAndRestartUpdate()}
                  className="ep-update-action ep-press h-[22px] px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium text-white cursor-pointer disabled:opacity-60 shrink-0"
                >
                  <AppResetIcon clockwise size={11} className={isApplyingUpdate ? "animate-spin" : ""} />
                  <span className="whitespace-nowrap">
                    {isApplyingUpdate
                      ? isAr
                        ? "جارٍ الإعادة…"
                        : "Restarting..."
                      : isAr
                        ? "إعادة التشغيل"
                        : "Restart"}
                  </span>
                </button>
              </GlassHoverTip>
            </div>
          ) : availability === "updateAvailable" && availableRelease ? (
            <div
              dir={dir}
              data-glass-region={glassControls ? "true" : undefined}
              className="ep-glass-pill ep-update-pill h-7 ps-2.5 pe-[3px] rounded-full inline-flex items-center gap-1.5"
            >
              <GlassHoverTip
                placement="bottom"
                label={
                  isAr
                    ? `تحديث متاح: v${availableRelease.version}`
                    : `Update available: v${availableRelease.version}`
                }
                className="inline-flex items-center"
              >
                <button
                  type="button"
                  onClick={handleOpenUpdates}
                  className="ep-press inline-flex items-center gap-1.5 text-[11.5px] font-medium text-white/90 hover:text-white cursor-pointer"
                >
                  <AppUpdateArrowIcon size={13} className="text-sky-200/85 shrink-0" />
                  <span className="whitespace-nowrap">
                    {isUpdatePaused ? (
                      <>
                        <span className="hidden sm:inline">{t("title.updatePaused")} · </span>
                        <span className="num text-white/65">v{availableRelease.version}</span>
                      </>
                    ) : updateError ? (
                      <>
                        <span className="hidden sm:inline">{t("title.updateRetry")} · </span>
                        <span className="num text-white/65">v{availableRelease.version}</span>
                      </>
                    ) : (
                      <>
                        <span className="hidden sm:inline">{t("title.updateAvailable")} · </span>
                        <span className="num text-white/65">v{availableRelease.version}</span>
                      </>
                    )}
                  </span>
                  {isUpdatePaused && rawPercent > 0 && (
                    <span className="num text-[11px] font-medium text-white/60 shrink-0">
                      {rawPercent}%
                    </span>
                  )}
                </button>
              </GlassHoverTip>
              <GlassHoverTip
                placement="bottom"
                label={
                  isUpdatePaused
                    ? isAr
                      ? `استكمال تحميل v${availableRelease.version}`
                      : `Resume downloading v${availableRelease.version}`
                    : isAr
                      ? `تحميل v${availableRelease.version} الآن`
                      : `Download v${availableRelease.version} now`
                }
                className="inline-flex items-center shrink-0"
              >
                <button
                  type="button"
                  onClick={() => void startUpdateDownload()}
                  className="ep-update-action ep-press h-[22px] px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium text-white cursor-pointer shrink-0"
                >
                  <span>{isUpdatePaused ? t("title.resume") : t("title.update")}</span>
                </button>
              </GlassHoverTip>
            </div>
          ) : null
        )}

        {rightActions && (
          <div className="flex items-center gap-2">
            {rightActions}
          </div>
        )}

        <div className="flex items-center gap-1 ps-1" data-tauri-drag-region="false">
          {screen === "room" && (
            <GlassHoverTip
              label={miniMode ? t("title.exitMiniMode") : t("title.miniMode")}
              detail={miniMode ? t("title.restoreWindow") : t("title.compactWindow")}
              placement="bottom"
              accent={miniMode ? "admin" : "default"}
            >
              <button
                type="button"
                aria-label={miniMode ? t("title.exitMiniMode") : t("title.miniMode")}
                aria-pressed={miniMode}
                onClick={() => void handleToggleMiniMode()}
                className={`ep-bar-icon-btn h-7 w-7 rounded-full inline-flex items-center justify-center cursor-pointer ${
                  miniMode ? "text-accent-soft bg-white/[0.12]" : "text-white/70 hover:text-white"
                }`}
              >
                <AppMiniPlayerIcon active={miniMode} size={13} />
              </button>
            </GlassHoverTip>
          )}

          <GlassHoverTip
            label={t("title.reportIssue")}
            detail={t("title.reportIssueDetail")}
            placement="bottom"
          >
            <button
              type="button"
              aria-label={isAr ? "إبلاغ عن مشكلة والتقاط لقطة شاشة" : "Report issue and capture screenshot"}
              onClick={() => openBugReport()}
              className="ep-bar-icon-btn h-7 w-7 rounded-full inline-flex items-center justify-center cursor-pointer text-white/70 hover:text-white"
            >
              <AppBugReportIcon size={13} />
            </button>
          </GlassHoverTip>

          <GlassHoverTip
            label={alwaysOnTop ? t("title.pinnedOnTop") : t("title.alwaysOnTop")}
            detail={alwaysOnTop ? t("title.unpinDetail") : t("title.pinDetail")}
            placement="bottom"
            accent={alwaysOnTop ? "admin" : "default"}
          >
            <button
              type="button"
              aria-label={
                alwaysOnTop
                  ? isAr
                    ? "إلغاء تثبيت النافذة بالأعلى"
                    : "Unpin window from top"
                  : isAr
                    ? "تثبيت النافذة بالأعلى دائماً"
                    : "Keep window always on top"
              }
              aria-pressed={alwaysOnTop}
              onClick={() => void handleToggleAlwaysOnTop()}
              className={`ep-bar-icon-btn h-7 w-7 rounded-full inline-flex items-center justify-center cursor-pointer ${
                alwaysOnTop ? "text-accent-soft bg-white/[0.12]" : "text-white/70 hover:text-white"
              }`}
            >
              <AppPinIcon pinned={alwaysOnTop} size={13} />
            </button>
          </GlassHoverTip>

          <GlassHoverTip label={t("title.minimize")} placement="bottom">
            <button
              type="button"
              aria-label={t("title.minimize")}
              onClick={() => void handleMinimize()}
              className="ep-bar-icon-btn h-7 w-7 rounded-full inline-flex items-center justify-center text-white/70 hover:text-white cursor-pointer"
            >
              <AppMinimizeIcon size={14} />
            </button>
          </GlassHoverTip>

          <GlassHoverTip label={isMaximized ? t("title.restore") : t("title.maximize")} placement="bottom">
            <button
              type="button"
              aria-label={isMaximized ? t("title.restore") : t("title.maximize")}
              onClick={() => void handleToggleMaximize()}
              className="ep-bar-icon-btn h-7 w-7 rounded-full inline-flex items-center justify-center text-white/70 hover:text-white cursor-pointer"
            >
              <AppMaximizeIcon restored={isMaximized} size={13} />
            </button>
          </GlassHoverTip>

          <GlassHoverTip label={t("title.close")} placement="bottom">
            <button
              type="button"
              aria-label={t("title.close")}
              onClick={() => void handleClose()}
              className="ep-press h-7 w-7 rounded-full inline-flex items-center justify-center text-white/70 hover:text-white hover:bg-bad/80 cursor-pointer"
            >
              <AppCloseIcon size={14} />
            </button>
          </GlassHoverTip>
        </div>
      </div>
    </header>
  );
}
