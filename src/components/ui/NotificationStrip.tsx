import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  AppAlertIcon,
  AppCheckIcon,
  AppCloseIcon,
  AppSparkleIcon,
  AppStreamBroadcastIcon,
} from "./AppIcons";
import {
  ProfileAvatar,
  resolveAvatarAccentRgb,
  resolvePeerAvatarId,
} from "./ProfileAvatar";
import { resolvePeerNameTint } from "../../lib/chat";
import { prefersReducedMotion } from "../../lib/useAnimatedPresence";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import {
  useNotificationStore,
  type NotificationItem,
  type NotificationKind,
} from "../../store/useNotificationStore";

const KIND_TEXT_STYLES: Record<NotificationKind, string> = {
  info: "text-white/95",
  success: "text-emerald-50",
  warn: "text-amber-50",
  error: "text-rose-50",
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

function inferPeerUsername(item: NotificationItem): string | undefined {
  if (item.peerUsername?.trim()) return item.peerUsername.trim();
  const tag = item.tag ?? "";
  for (const prefix of ["peer-left:", "not-ready:", "peer-joined:", "stream-peer:"]) {
    if (tag.startsWith(prefix)) {
      const name = tag.slice(prefix.length).trim();
      if (name) return name;
    }
  }
  return undefined;
}

function renderKindIcon(kind: NotificationKind, isStreamNote = false) {
  if (isStreamNote) return <AppStreamBroadcastIcon size={15} className="ep-stream-toast-icon" />;
  if (kind === "error") return <AppAlertIcon variant="warn" size={14} />;
  if (kind === "warn") return <AppAlertIcon variant="warn" size={14} />;
  if (kind === "success") return <AppCheckIcon size={13} />;
  return <AppSparkleIcon size={13} active className="ep-notif-sparkle-icon" />;
}

export function NotificationStrip({
  inline = false,
  belowTitleBar = true,
}: NotificationStripProps = {}) {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const items = useNotificationStore((s) => s.items);
  const pending = useNotificationStore((s) => s.pending);
  const dismiss = useNotificationStore((s) => s.dismiss);
  const pauseAutoDismiss = useNotificationStore((s) => s.pauseAutoDismiss);
  const resumeAutoDismiss = useNotificationStore((s) => s.resumeAutoDismiss);
  const localUsername = useAppStore((s) => s.username);
  const localAvatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);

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

  // GPU FLIP: smoothly nudge surviving cards horizontally as siblings enter or exit.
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

  const activeCount = entries.filter((e) => !e.exiting).length;

  return (
    <div
      ref={containerRef}
      dir={dir}
      style={
        inline
          ? undefined
          : { left: "calc((100vw - var(--ep-right-dock-offset, 0px)) / 2)" }
      }
      className={
        inline
          ? "pointer-events-none relative flex flex-row flex-wrap items-center justify-center gap-2 max-w-[min(92vw,960px)] w-full"
          : `pointer-events-none fixed -translate-x-1/2 z-[120] flex flex-row flex-wrap items-center justify-center gap-2 max-w-[min(92vw,calc(100vw-var(--ep-right-dock-offset,0px)-24px))] w-full px-4 transition-[top,left] duration-300 ${
              belowTitleBar ? "top-14" : "top-4"
            }`
      }
    >
      {entries.map(({ item, exiting }) => {
        const peerName = inferPeerUsername(item);
        const isPeerTinted = Boolean(peerName && item.kind === "info");
        const isStreamNote = Boolean(item.tag?.startsWith("stream:"));
        const resolvedTone = isPeerTinted
          ? "peer"
          : isStreamNote && item.kind === "info"
            ? "success"
            : item.kind;
        const peerAvatarId = peerName
          ? resolvePeerAvatarId(peerName, localUsername, localAvatarId, peerAvatars)
          : null;
        const peerAccentRgb =
          isPeerTinted && peerAvatarId ? resolveAvatarAccentRgb(peerAvatarId) : undefined;
        const peerTintClass = isPeerTinted && peerName ? resolvePeerNameTint(peerName) : "";
        const nameIdx = peerName
          ? item.message.toLowerCase().indexOf(peerName.toLowerCase())
          : -1;
        const hasAction = Boolean(item.action);
        const exitPos = exiting ? exitingPosRef.current.get(item.id) : undefined;
        const cardStyle: CSSProperties | undefined = peerAccentRgb
          ? ({ "--peer-accent-rgb": peerAccentRgb } as CSSProperties)
          : undefined;
        const widthClass =
          activeCount <= 1 ? "max-w-[min(90vw,520px)]" : "max-w-[min(44vw,430px)]";
        const repeatAnimClass =
          item.repeatSeq > 0
            ? item.kind === "error"
              ? "ep-notif-shake ep-notif-repeat-bump"
              : "ep-notif-repeat-bump"
            : item.kind === "error"
              ? "ep-notif-shake"
              : "";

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
            className={`${widthClass} min-w-0 will-change-transform ${
              exiting ? "pointer-events-none" : "shrink-0"
            }`}
          >
            <div
              key={`${item.id}-${item.repeatSeq}`}
              className={exiting ? "" : repeatAnimClass}
            >
              <div
                role="status"
                dir={dir}
                data-glass-region="true"
                data-tone={resolvedTone}
                data-paused={item.paused ? "true" : "false"}
                style={cardStyle}
                onMouseEnter={() => pauseAutoDismiss(item.id)}
                onMouseLeave={() => resumeAutoDismiss(item.id)}
                className={`${
                  exiting
                    ? "pointer-events-none ep-notif-pill-out"
                    : "pointer-events-auto ep-notif-pill-in"
                } ep-notif-card flex items-center justify-between ${
                  hasAction ? "p-[5px] pe-2.5 gap-2.5" : "py-1.5 ps-3 pe-2 gap-2.5"
                } ${KIND_TEXT_STYLES[item.kind]}`}
              >
                {item.ttlMs > 0 && !exiting && (
                  <span
                    key={`ttl-${item.id}-${item.repeatSeq}`}
                    aria-hidden="true"
                    className="ep-notif-liquid-fill"
                    style={{ "--ep-notif-ttl": `${item.ttlMs}ms` } as CSSProperties}
                  />
                )}

                <div className="relative z-[1] flex items-center gap-2 min-w-0">
                  {item.action && (
                    <button
                      type="button"
                      onClick={() => {
                        const fn = item.action?.onClick;
                        dismiss(item.id);
                        fn?.();
                      }}
                      className="ep-notif-action ep-press cursor-pointer"
                    >
                      {item.action.label}
                    </button>
                  )}

                  {isPeerTinted && peerAvatarId ? (
                    <span className="ep-notif-badge overflow-hidden">
                      <ProfileAvatar avatarId={peerAvatarId} size={22} />
                    </span>
                  ) : hasAction && item.kind === "info" ? null : (
                    <span aria-hidden="true" className="ep-notif-badge">
                      {renderKindIcon(item.kind, isStreamNote)}
                    </span>
                  )}

                  <span className="text-[12.5px] leading-snug line-clamp-2 min-w-0">
                    {peerName && nameIdx !== -1 ? (() => {
                      const before = item.message.slice(0, nameIdx);
                      const nameText = item.message.slice(nameIdx, nameIdx + peerName.length);
                      const after = item.message.slice(nameIdx + peerName.length);
                      const tightAfter = /^['’,.!?:;]/.test(after);
                      const chipMargin = `${nameIdx > 0 ? "ms-0.5" : ""} ${tightAfter ? "" : "me-0.5"}`.trim();
                      return (
                        <>
                          {before}
                          {isPeerTinted ? (
                            <span className={`font-semibold ${peerTintClass}`}>
                              {nameText}
                            </span>
                          ) : (
                            <span
                              className={`inline-flex items-center ${tightAfter ? "px-1" : "px-1.5"} py-[1px] ${chipMargin} rounded-[6px] bg-white/[0.13] text-white font-semibold align-baseline`}
                            >
                              {nameText}
                            </span>
                          )}
                          {after}
                        </>
                      );
                    })() : (
                      item.message
                    )}
                  </span>

                  {item.count > 1 && (
                    <span
                      dir="ltr"
                      className="ep-notif-count"
                      aria-label={`Repeated ${item.count} times`}
                    >
                      ×{item.count}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => dismiss(item.id)}
                  aria-label={isAr ? "إغلاق الإشعار" : "Dismiss notification"}
                  title={isAr ? "إغلاق" : "Dismiss"}
                  className="ep-notif-close ep-press relative z-[1]"
                >
                  <AppCloseIcon size={13} />
                </button>
              </div>
            </div>
          </div>
        );
      })}

      {pending.length > 0 && (
        <div
          dir="ltr"
          data-glass-region="true"
          data-tone="info"
          title={
            isAr
              ? `${pending.length} تنبيهات إضافية في الانتظار`
              : `${pending.length} more queued`
          }
          className="ep-notif-card pointer-events-auto rounded-[10px] min-h-[28px] h-7 px-2 inline-flex items-center justify-center text-[11px] font-semibold text-white/90 num shrink-0"
        >
          +{pending.length}
        </div>
      )}
    </div>
  );
}
