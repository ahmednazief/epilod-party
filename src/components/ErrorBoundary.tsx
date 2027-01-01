import { getCurrentWindow } from "@tauri-apps/api/window";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { isDesktop } from "../lib/bridge";
import { applyBackupEnvelope, parseAndValidateBackup } from "../lib/dataBackup";
import { logFrontendEvent } from "../lib/logger";
import { storageListSnapshots, storageReadSnapshot } from "../lib/storageBridge";
import { AppAlertIcon, AppCloseIcon, AppRecoverIcon, AppResetIcon } from "./ui/AppIcons";
import { Button } from "./ui/Button";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { getLocale } from "../i18n";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  errorMessage: string | null;
  errorDetail: string | null;
  showDetails: boolean;
  copied: boolean;
  copyError: string | null;
  confirmRestore: boolean;
  restoring: boolean;
  restoreError: string | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  private confirmRestoreTimer: number | null = null;

  state: ErrorBoundaryState = {
    errorMessage: null,
    errorDetail: null,
    showDetails: false,
    copied: false,
    copyError: null,
    confirmRestore: false,
    restoring: false,
    restoreError: null,
  };

  componentWillUnmount(): void {
    if (this.confirmRestoreTimer !== null) {
      window.clearTimeout(this.confirmRestoreTimer);
      this.confirmRestoreTimer = null;
    }
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      errorMessage:
        error?.message ||
        (getLocale() === "ar" ? "تعذّر عرض هذه الشاشة مؤقتاً." : "Couldn't render this view."),
      copied: false,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const detail = `${error?.message || "Unknown render error"}\n${info.componentStack || ""}`.trim();
    this.setState({ errorDetail: detail });
    void logFrontendEvent("error", "ui.error_boundary", detail, "ERR_UI_RENDER");
    if (isDesktop()) {
      try {
        void getCurrentWindow().show().catch(() => undefined);
      } catch {
        // Ignore outside Tauri runtime
      }
    }
  }

  private handleCopyError = (): void => {
    const isAr = getLocale() === "ar";
    const text = [
      `Epilod Party UI Error (${new Date().toISOString()})`,
      this.state.errorDetail || this.state.errorMessage || "Unknown error",
    ].join("\n\n");
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(text)
        .then(() => {
          this.setState({ copied: true, copyError: null });
          window.setTimeout(() => this.setState({ copied: false }), 2000);
        })
        .catch(() => {
          this.setState({
            copyError: isAr ? "تعذّر نسخ الخطأ للحافظة." : "Could not copy error to clipboard.",
          });
        });
    } else {
      this.setState({
        copyError: isAr ? "تعذّر نسخ الخطأ للحافظة." : "Could not copy error to clipboard.",
      });
    }
  };

  private handleRestoreSnapshot = async (): Promise<void> => {
    if (!this.state.confirmRestore) {
      this.setState({ confirmRestore: true, restoreError: null });
      if (this.confirmRestoreTimer !== null) window.clearTimeout(this.confirmRestoreTimer);
      this.confirmRestoreTimer = window.setTimeout(() => {
        this.confirmRestoreTimer = null;
        this.setState({ confirmRestore: false });
      }, 4000);
      return;
    }
    if (this.confirmRestoreTimer !== null) {
      window.clearTimeout(this.confirmRestoreTimer);
      this.confirmRestoreTimer = null;
    }
    this.setState({ confirmRestore: false, restoring: true, restoreError: null });
    try {
      const snapshots = await storageListSnapshots();
      if (snapshots.length === 0) {
        this.setState({
          restoring: false,
          restoreError:
            getLocale() === "ar"
              ? "لا توجد نسخ احتياطية تلقائية بعد."
              : "No automatic snapshots available yet.",
        });
        return;
      }
      const raw = await storageReadSnapshot(snapshots[0].fileName);
      const summary = parseAndValidateBackup(raw);
      await applyBackupEnvelope(summary.envelope, "replace");
      window.location.reload();
    } catch (err) {
      this.setState({
        restoring: false,
        restoreError: err instanceof Error ? err.message : String(err),
      });
    }
  };

  private handleCloseWindow = (): void => {
    if (!isDesktop()) return;
    try {
      void getCurrentWindow().close();
    } catch {
      // Ignore outside Tauri runtime
    }
  };

  render(): ReactNode {
    if (this.state.errorMessage) {
      return (
        <div className="ep-amethyst-canvas fixed inset-0 z-[100] flex items-center justify-center text-primary p-6">
          <div
            data-tauri-drag-region
            className="absolute top-0 inset-x-0 z-20 h-11 flex items-center justify-end px-3"
          >
            <GlassHoverTip label={getLocale() === "ar" ? "إغلاق النافذة" : "Close window"}>
              <button
                type="button"
                onClick={this.handleCloseWindow}
                aria-label={getLocale() === "ar" ? "إغلاق النافذة" : "Close window"}
                className="ep-bar-icon-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer"
              >
                <AppCloseIcon size={15} />
              </button>
            </GlassHoverTip>
          </div>
          <div
            aria-hidden="true"
            className="ep-ambient-orb-purple pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 h-80 w-96 rounded-full opacity-45"
          />
          <div dir={getLocale() === "ar" ? "rtl" : "ltr"} className="ep-glass-error relative z-10 max-w-md w-full rounded-[24px] px-7 py-7 flex flex-col items-center text-center gap-4">
            <div className="ep-error-badge h-12 w-12 rounded-2xl flex items-center justify-center text-rose-200">
              <AppAlertIcon variant="error" size={24} />
            </div>
            <div className="space-y-1.5 text-center max-w-full">
              <h2 className="text-[15px] font-semibold tracking-tight text-white">
                {getLocale() === "ar" ? "توقفت الشاشة مؤقتاً" : "This screen hit a snag"}
              </h2>
              <p className="text-xs text-secondary leading-relaxed break-words">
                {getLocale() === "ar"
                  ? "حسابك وإعداداتك محفوظة بالكامل. يمكنك استعادة الشاشة أو إعادة فتح التطبيق."
                  : "Your profile and settings are intact. Restore this view or reopen the app."}
              </p>
              {this.state.showDetails && (
                <div
                  dir="ltr"
                  className="mt-2 bg-white/[0.04] rounded-xl px-3 py-2 text-[11px] font-mono text-white/65 text-start max-h-24 overflow-y-auto break-words"
                >
                  {this.state.errorMessage}
                </div>
              )}
              {this.state.copyError && (
                <p className="text-[11px] text-warn leading-snug break-words">
                  {this.state.copyError}
                </p>
              )}
              {this.state.restoreError && (
                <p className="text-[11px] text-warn leading-snug break-words">
                  {this.state.restoreError}
                </p>
              )}
            </div>
            <div className="w-full pt-1 space-y-3">
              <div className="grid grid-cols-2 gap-2.5 w-full">
                <Button
                  variant="primary"
                  size="sm"
                  className="w-full justify-center"
                  onClick={() => this.setState({ errorMessage: null, restoreError: null })}
                >
                  <AppRecoverIcon size={14} />
                  <span>{getLocale() === "ar" ? "استعادة الشاشة" : "Restore View"}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="w-full justify-center"
                  onClick={() => window.location.reload()}
                >
                  <AppResetIcon clockwise size={13.5} />
                  <span>{getLocale() === "ar" ? "إعادة فتح التطبيق" : "Reload App"}</span>
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-[11.5px] text-secondary">
                <button
                  type="button"
                  onClick={() => this.setState((s) => ({ showDetails: !s.showDetails }))}
                  className="hover:text-white transition-colors cursor-pointer"
                >
                  {this.state.showDetails
                    ? (getLocale() === "ar" ? "إخفاء التفاصيل" : "Hide Details")
                    : (getLocale() === "ar" ? "التفاصيل" : "Details")}
                </button>
                <span aria-hidden="true" className="text-white/25">·</span>
                <button
                  type="button"
                  disabled={this.state.restoring}
                  onClick={() => void this.handleRestoreSnapshot()}
                  className="hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                >
                  {this.state.restoring
                    ? (getLocale() === "ar" ? "جارٍ الاستعادة…" : "Restoring…")
                    : this.state.confirmRestore
                      ? (getLocale() === "ar" ? "تأكيد الاستعادة؟" : "Confirm Restore?")
                      : (getLocale() === "ar" ? "استعادة نسخة احتياطية" : "Restore Snapshot")}
                </button>
                <span aria-hidden="true" className="text-white/25">·</span>
                <button
                  type="button"
                  onClick={this.handleCopyError}
                  className="hover:text-white transition-colors cursor-pointer"
                >
                  {this.state.copied
                    ? (getLocale() === "ar" ? "تم النسخ!" : "Copied!")
                    : (getLocale() === "ar" ? "نسخ التقرير" : "Copy Report")}
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
