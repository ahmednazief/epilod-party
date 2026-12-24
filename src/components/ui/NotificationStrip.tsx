import { useEffect, useRef, useState } from "react";
import { AppCloseIcon } from "./AppIcons";
import { resolvePeerNameTint } from "../../lib/chat";
import { prefersReducedMotion } from "../../lib/useAnimatedPresence";
import { useI18n } from "../../i18n";
import {
  useNotificationStore,
  type NotificationItem,
  type NotificationKind,
} from "../../store/useNotificationStore";

const KIND_STYLES: Record<NotificationKind, string> = {
  info: "text-primary",
  success: "text-white/95",
  warn: "text-warn",
  error: "text-bad",
};

const KIND_DOT_STYLES: Record<NotificationKind, string> = {
  info: "bg-accent-bright",
  success: "bg-ok",
  warn: "bg-warn",
  error: "bg-bad",
};

interface RenderedNotification {
  item: NotificationItem;
  exiting: boolean;
}

interface NotificationStripProps {
  inline?: boolean;
  belowTitleBar?: boolean;
}

export function NotificationStrip({
  inline = false,
  belowTitleBar = true,
}: NotificationStripProps = {}) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const items = useNotificationStore((s) => s.items);
  const dismiss = useNotificationStore((s) => s.dismiss);
  const pauseAutoDismiss = useNotificationStore((s) => s.pauseAutoDismiss);
  const resumeAutoDismiss = useNotificationStore((s) => s.resumeAutoDismiss);
  const [entries, setEntries] = useState<RenderedNotification[]>(() =>
    items.map((item) => ({ item, exiting: false })),
  );

  const exitTimersRef = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    const activeIds = new Set(items.map((i) => i.id));
    for (const id of activeIds) {
      const existingTimer = exitTimersRef.current.get(id);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        exitTimersRef.current.delete(id);
      }
    }
    setEntries((prev) => {
      const next: RenderedNotification[] = [];
      const seen = new Set<number>();
      for (const entry of prev) {
        seen.add(entry.item.id);
        const fresh = items.find((i) => i.id === entry.item.id);
        if (fresh) {
          next.push({ item: fresh, exiting: false });
        } else if (!prefersReducedMotion()) {
          next.push({ item: entry.item, exiting: true });
        }
      }
      for (const item of items) {
        if (!seen.has(item.id)) {
          next.push({ item, exiting: false });
        }
      }
      return next;
    });
  }, [items]);

  const exitingIds = entries.filter((e) => e.exiting).map((e) => e.item.id);
  const exitingKey = exitingIds.join(",");

  useEffect(() => {
    if (!exitingKey) return;
    for (const id of exitingIds) {
      if (exitTimersRef.current.has(id)) continue;
      const timer = window.setTimeout(() => {
        exitTimersRef.current.delete(id);
        const activeIdsNow = new Set(useNotificationStore.getState().items.map((i) => i.id));
        setEntries((prev) =>
          prev.filter((entry) => entry.item.id !== id || activeIdsNow.has(entry.item.id)),
        );
      }, 250);
      exitTimersRef.current.set(id, timer);
    }
  }, [exitingKey]);

  useEffect(() => {
    return () => {
      for (const timer of exitTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      exitTimersRef.current.clear();
    };
  }, []);

  if (entries.length === 0) {
    return null;
  }

  return (
    <div
      className={
        inline
          ? "pointer-events-none flex flex-col items-center gap-1.5 max-w-md w-full"
          : `pointer-events-none fixed left-1/2 -translate-x-1/2 z-[120] flex flex-col items-center gap-1.5 max-w-md w-full px-4 transition-[top] duration-300 ${
              belowTitleBar ? "top-14" : "top-4"
            }`
      }
    >
      {entries.map(({ item, exiting }) => {
        const inferredPeer =
          item.peerUsername ??
          (item.tag?.startsWith("peer-left:")
            ? item.tag.slice("peer-left:".length)
            : item.tag?.startsWith("not-ready:")
              ? item.tag.slice("not-ready:".length)
              : undefined);
        const peerName = inferredPeer?.trim() || undefined;
        const peerTint = peerName ? resolvePeerNameTint(peerName) : "";
        const nameIdx = peerName
          ? item.message.toLowerCase().indexOf(peerName.toLowerCase())
          : -1;

        return (
          <div
            key={item.id}
            role="status"
            dir={dir}
            data-glass-region="true"
            onMouseEnter={() => pauseAutoDismiss(item.id)}
            onMouseLeave={() => resumeAutoDismiss(item.id)}
            className={`${
              exiting
                ? "pointer-events-none ep-fluid-overlay-out"
                : "pointer-events-auto ep-fluid-overlay-in"
            } ep-glass-liquid-pill h-8 flex items-center justify-between gap-2.5 px-3.5 text-[12px] rounded-full ${KIND_STYLES[item.kind]}`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                aria-hidden="true"
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${KIND_DOT_STYLES[item.kind]}`}
              />
              <span className="truncate leading-none">
                {peerName && nameIdx !== -1 ? (
                  <>
                    {item.message.slice(0, nameIdx)}
                    <span className={`font-semibold ${peerTint}`}>
                      {item.message.slice(nameIdx, nameIdx + peerName.length)}
                    </span>
                    {item.message.slice(nameIdx + peerName.length)}
                  </>
                ) : (
                  item.message
                )}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
            {item.action && (
              <button
                type="button"
                onClick={() => {
                  const fn = item.action?.onClick;
                  dismiss(item.id);
                  fn?.();
                }}
                className="ep-glass-primary-pill ep-press h-6 px-2.5 rounded-full text-[11px] font-semibold text-white cursor-pointer"
              >
                {item.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label={isAr ? "إغلاق الإشعار" : "Dismiss notification"}
              className="ep-bar-icon-btn ep-press h-5 w-5 -me-1 rounded-full inline-flex items-center justify-center text-muted opacity-60 hover:opacity-100 hover:text-primary shrink-0 cursor-pointer transition-opacity"
            >
              <AppCloseIcon size={11} />
            </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
