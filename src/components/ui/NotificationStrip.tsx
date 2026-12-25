import { useEffect, useLayoutEffect, useRef, useState } from "react";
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

interface PillRect {
  left: number;
  top: number;
  width: number;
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

  const containerRef = useRef<HTMLDivElement | null>(null);
  const pillRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const prevRectsRef = useRef<Map<number, PillRect>>(new Map());
  const exitingPosRef = useRef<Map<number, PillRect>>(new Map());
  const exitTimersRef = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    const activeIds = new Set(items.map((i) => i.id));
    for (const id of activeIds) {
      const existingTimer = exitTimersRef.current.get(id);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        exitTimersRef.current.delete(id);
      }
      exitingPosRef.current.delete(id);
    }
    const contRect = containerRef.current?.getBoundingClientRect();
    setEntries((prev) => {
      const next: RenderedNotification[] = [];
      const seen = new Set<number>();
      for (const entry of prev) {
        seen.add(entry.item.id);
        const fresh = items.find((i) => i.id === entry.item.id);
        if (fresh) {
          next.push({ item: fresh, exiting: false });
        } else if (!prefersReducedMotion()) {
          if (!entry.exiting && contRect) {
            const el = pillRefs.current.get(entry.item.id);
            const elRect = el?.getBoundingClientRect();
            if (elRect) {
              exitingPosRef.current.set(entry.item.id, {
                left: elRect.left - contRect.left,
                top: elRect.top - contRect.top,
                width: elRect.width,
              });
            }
          }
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

  // GPU FLIP: smoothly nudge surviving pills horizontally as siblings enter or exit.
  useLayoutEffect(() => {
    const aliveIds = new Set(entries.map((e) => e.item.id));
    for (const id of Array.from(prevRectsRef.current.keys())) {
      if (!aliveIds.has(id)) {
        prevRectsRef.current.delete(id);
      }
    }
    for (const id of Array.from(exitingPosRef.current.keys())) {
      if (!aliveIds.has(id)) {
        exitingPosRef.current.delete(id);
      }
    }
    if (prefersReducedMotion()) return;
    for (const entry of entries) {
      if (entry.exiting) continue;
      const el = pillRefs.current.get(entry.item.id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const prev = prevRectsRef.current.get(entry.item.id);
      if (prev) {
        const dx = prev.left - rect.left;
        if (Math.abs(dx) > 0.5) {
          el.style.transition = "none";
          el.style.transform = `translate3d(${dx}px, 0, 0)`;
          void el.offsetWidth;
          el.style.transition = "transform 380ms cubic-bezier(0.22, 1.12, 0.36, 1)";
          el.style.transform = "translate3d(0, 0, 0)";
        }
      }
      prevRectsRef.current.set(entry.item.id, {
        left: rect.left,
        top: rect.top,
        width: rect.width,
      });
    }
  }, [entries]);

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
      ref={containerRef}
      dir={dir}
      className={
        inline
          ? "pointer-events-none relative flex flex-row items-center justify-center gap-2 max-w-[min(92vw,960px)] w-full"
          : `pointer-events-none fixed left-1/2 -translate-x-1/2 z-[120] flex flex-row items-center justify-center gap-2 max-w-[min(92vw,960px)] w-full px-4 transition-[top] duration-300 ${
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
        const hasAction = Boolean(item.action);
        const exitPos = exiting ? exitingPosRef.current.get(item.id) : undefined;

        return (
          <div
            key={item.id}
            ref={(el) => {
              if (el) pillRefs.current.set(item.id, el);
              else pillRefs.current.delete(item.id);
            }}
            style={
              exitPos
                ? {
                    position: "absolute",
                    left: `${exitPos.left}px`,
                    top: `${exitPos.top}px`,
                    width: `${exitPos.width}px`,
                    zIndex: 0,
                  }
                : undefined
            }
            className={`max-w-[min(44vw,440px)] min-w-0 will-change-transform ${
              exiting ? "pointer-events-none" : "shrink-0"
            }`}
          >
            <div
              role="status"
              dir={dir}
              data-glass-region="true"
              onMouseEnter={() => pauseAutoDismiss(item.id)}
              onMouseLeave={() => resumeAutoDismiss(item.id)}
              className={`${
                exiting
                  ? "pointer-events-none ep-notif-pill-out"
                  : "pointer-events-auto ep-notif-pill-in"
              } ep-glass-liquid-pill flex items-center justify-between rounded-full ${
                hasAction
                  ? "h-10 ps-1 pe-3.5 gap-3.5 text-[12.5px]"
                  : "h-8 px-3.5 gap-2.5 text-[12px]"
              } ${KIND_STYLES[item.kind]}`}
            >
              {item.action && (
                <button
                  type="button"
                  onClick={() => {
                    const fn = item.action?.onClick;
                    dismiss(item.id);
                    fn?.();
                  }}
                  className="ep-glass-primary-pill ep-press h-[30px] px-3.5 rounded-full inline-flex items-center justify-center leading-none text-[11.5px] font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {item.action.label}
                </button>
              )}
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
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                aria-label={isAr ? "إغلاق الإشعار" : "Dismiss notification"}
                className="ep-bar-icon-btn ep-press h-6 w-6 -me-1 rounded-full inline-flex items-center justify-center text-muted opacity-75 hover:opacity-100 hover:text-primary shrink-0 cursor-pointer transition-opacity"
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
