import { useEffect, useRef } from "react";
import {
  isUpdateMandatory,
  parseReleaseNotes,
  type AppUpdateStatus,
} from "../../lib/updater";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { useAppStore } from "../../store/useAppStore";
import { useUpdaterStore } from "../../store/useUpdaterStore";
import { useI18n } from "../../i18n";
import { AppDownloadIcon } from "./AppIcons";

function isDevPreview(): boolean {
  if (!import.meta.env.DEV || typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("previewMandatoryUpdate") === "1";
}

const PREVIEW_STATUS: AppUpdateStatus = {
  currentVersion: "0.4.9",
  availability: "updateAvailable",
  availableRelease: {
    version: "0.5.0",
    releasedAt: "2026-12-19",
    notes:
      "**OG Beta Badges** — Gold crest for early testers\n**Faster Room Sync** — Smoother reconnect recovery",
    downloadUrl: "",
    sha256: "",
    sizeBytes: 14_889_779,
    mandatory: true,
  },
  downloadedInstallerPath: null,
  cacheDir: "",
  checkedAtUnix: null,
  effectiveSizeBytes: 14_889_779,
  isPatchUpdate: true,
  message: "Update available",
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  const mbps = bps / (1024 * 1024);
  if (mbps >= 1) return `${mbps.toFixed(1)} MB/s`;
  return `${Math.round(bps / 1024)} KB/s`;
}

export function MandatoryUpdateModal() {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const storeStatus = useUpdaterStore((s) => s.status);
  const progress = useUpdaterStore((s) => s.progress);
  const isDownloading = useUpdaterStore((s) => s.isDownloading);
  const isPaused = useUpdaterStore((s) => s.isPaused);
  const isApplying = useUpdaterStore((s) => s.isApplying);
  const error = useUpdaterStore((s) => s.error);
  const startDownload = useUpdaterStore((s) => s.startDownload);
  const applyAndRestart = useUpdaterStore((s) => s.applyAndRestart);

  const previewMode = isDevPreview();
  const status = previewMode ? PREVIEW_STATUS : storeStatus;
  const open = previewMode || isUpdateMandatory(status);
  const modalVisible = open && Boolean(status?.availableRelease);

  useModalFocusTrap(modalVisible, dialogRef);

  useEffect(() => {
    if (!modalVisible) return;
    useAppStore.getState().incrementOverlayModal();
    return () => {
      useAppStore.getState().decrementOverlayModal();
    };
  }, [modalVisible]);

  if (!modalVisible || !status?.availableRelease) return null;

  const release = status.availableRelease;
  const effectiveSize = status.effectiveSizeBytes ?? release.sizeBytes;
  const sizeLabel = formatBytes(effectiveSize);
  const updateKind = status.isPatchUpdate
    ? (isAr ? "تحديث سريع" : "Quick patch")
    : (isAr ? "تحديث كامل" : "Full update");
  const highlights = parseReleaseNotes(release.notes).slice(0, 3);
  const bodyCopy =
    release.mandatoryReason?.trim() ||
    (isAr
      ? "يتضمن هذا التحديث إصلاحات مهمة لضمان عمل Epilod Party بسلاسة. ثبّته الآن للعودة إلى المشاهدة."
      : "This update brings important fixes needed to keep Epilod Party running smoothly. Install it now to jump back in.");

  const isReady = status.availability === "downloadedReady";
  const percent = Math.max(0, Math.min(100, Math.round(progress?.percent ?? 0)));
  const speedLabel = progress?.speedBps ? formatSpeed(progress.speedBps) : "";

  const handleAction = () => {
    if (previewMode || isApplying || isDownloading) return;
    if (isReady) {
      void applyAndRestart();
    } else {
      void startDownload();
    }
  };

  let buttonLabel = isAr ? "تحديث الآن" : "Update Now";
  if (isApplying) buttonLabel = isAr ? "جارٍ تثبيت التحديث…" : "Installing update...";
  else if (isDownloading) buttonLabel = isAr ? "جارٍ تنزيل التحديث…" : "Downloading update...";
  else if (isReady) buttonLabel = isAr ? "إعادة التشغيل والتثبيت" : "Restart & Install";
  else if (isPaused) buttonLabel = isAr ? "استئناف التنزيل" : "Resume Download";
  else if (error) buttonLabel = isAr ? "إعادة المحاولة" : "Try Again";

  return (
    <div
      className="fixed inset-0 z-[145] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ep-mandatory-update-title"
    >
      <div
        aria-hidden="true"
        className="ep-modal-backdrop fixed inset-0 anim-backdrop-in"
      />

      <div
        ref={dialogRef}
        dir={dir}
        className="ep-glass-sheet relative z-10 w-full max-w-[420px] rounded-[24px] p-6 border border-white/[0.10] shadow-2xl space-y-5 anim-modal-in"
      >
        {/* Header */}
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-11 w-11 rounded-2xl bg-accent/15 flex items-center justify-center shrink-0">
            <AppDownloadIcon size={20} className="text-accent-soft" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] font-semibold tracking-wide text-accent-soft/90">
              {isAr ? "تحديث إلزامي" : "Required Update"}
            </div>
            <h2
              id="ep-mandatory-update-title"
              className="text-[17px] font-semibold tracking-tight text-white truncate"
            >
              {isAr ? `التحديث إلى v${release.version}` : `Update to v${release.version}`}
            </h2>
          </div>
        </div>

        {/* Copy */}
        <p dir="auto" className="text-[13px] leading-[1.6] text-white/75 rtl:text-right">{bodyCopy}</p>

        {/* Version & Size Strip */}
        <div className="rounded-2xl bg-white/[0.045] px-3.5 py-3 flex items-center justify-between gap-3">
          <div dir="ltr" className="flex items-center gap-2 min-w-0">
            <span className="text-[12px] font-mono text-white/50">
              v{status.currentVersion}
            </span>
            <span className="text-white/30 text-[12px]" aria-hidden="true">
              →
            </span>
            <span className="text-[12.5px] font-mono font-semibold text-white">
              v{release.version}
            </span>
          </div>
          <span className="text-[11.5px] text-white/55 shrink-0">
            {sizeLabel ? <><span dir="ltr" className="inline-block">{sizeLabel}</span> · {updateKind}</> : updateKind}
          </span>
        </div>

        {/* Highlights */}
        {highlights.length > 0 && (
          <ul className="space-y-2">
            {highlights.map((item, idx) => (
              <li
                key={idx}
                className="flex items-start gap-2.5 text-[12.5px] leading-[1.5] text-white/70"
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-accent mt-[7px] shrink-0"
                />
                <span dir="auto" className="min-w-0 rtl:text-right">
                  {item.title ? (
                    <>
                      <span className="font-medium text-white/90">{item.title}</span>
                      {item.segments.length > 0 ? " · " : item.body ? ` · ${item.body}` : ""}
                      {item.segments.map((seg, si) =>
                        seg.bold ? (
                          <strong key={si} className="font-medium text-white/90">{seg.text}</strong>
                        ) : (
                          <span key={si}>{seg.text}</span>
                        ),
                      )}
                    </>
                  ) : item.segments.length > 0 ? (
                    item.segments.map((seg, si) =>
                      seg.bold ? (
                        <strong key={si} className="font-medium text-white/90">{seg.text}</strong>
                      ) : (
                        <span key={si}>{seg.text}</span>
                      ),
                    )
                  ) : (
                    item.body
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}

        {/* Download Progress */}
        {isDownloading && (
          <div className="space-y-2">
            <div
              role="progressbar"
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={isAr ? "تقدّم تنزيل التحديث" : "Update download progress"}
              className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden"
            >
              <div
                className="h-full rounded-full ep-update-progress-fill transition-[width] duration-200"
                style={{ width: `${percent}%` }}
              />
            </div>
            <div dir="ltr" className="flex items-center justify-between text-[11.5px] text-white/55 font-mono num">
              <span>{percent}%</span>
              {speedLabel ? <span>{speedLabel}</span> : null}
            </div>
          </div>
        )}

        {/* Error */}
        {error && !isDownloading && (
          <p className="text-[12px] leading-relaxed text-rose-300">{error}</p>
        )}

        {/* Action */}
        <button
          type="button"
          onClick={handleAction}
          disabled={isApplying || isDownloading}
          className="ep-glass-primary-pill ep-press w-full h-10 rounded-full text-[13px] font-semibold text-white cursor-pointer disabled:opacity-60 disabled:cursor-default"
        >
          {buttonLabel}
        </button>
      </div>
    </div>
  );
}
