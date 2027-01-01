import { useEffect, useState } from "react";
import { maskPeerDisplayName, resolveEffectiveUsername } from "../lib/syncController";
import { syncSendSpotPing } from "../lib/syncplay";
import { useSyncStore } from "../store/useSyncStore";
import { useI18n } from "../i18n";
import { useAppStore } from "../store/useAppStore";

import type { AspectMode } from "../lib/mpv";

interface SpotPingOverlayProps {
  enabled: boolean;
  videoWidth?: number | null;
  videoHeight?: number | null;
  aspectMode?: AspectMode;
}

export function computeVideoRect(
  boxW: number,
  boxH: number,
  videoW?: number | null,
  videoH?: number | null,
  aspectMode: AspectMode = "auto",
): { left: number; top: number; width: number; height: number } {
  if (boxW <= 0 || boxH <= 0) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  if (aspectMode === "fill") {
    return { left: 0, top: 0, width: boxW, height: boxH };
  }
  const aspect =
    aspectMode === "16:9"
      ? 16 / 9
      : aspectMode === "21:9"
        ? 21 / 9
        : aspectMode === "4:3"
          ? 4 / 3
          : videoW && videoH && videoW > 0 && videoH > 0
            ? videoW / videoH
            : 16 / 9;
  const boxAspect = boxW / boxH;
  if (boxAspect > aspect) {
    const height = boxH;
    const width = height * aspect;
    return { left: (boxW - width) / 2, top: 0, width, height };
  }
  const width = boxW;
  const height = width / aspect;
  return { left: 0, top: (boxH - height) / 2, width, height };
}

export function SpotPingOverlay({
  enabled,
  videoWidth,
  videoHeight,
  aspectMode = "auto",
}: SpotPingOverlayProps) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const spotPings = useSyncStore((s) => s.spotPings);
  const addSpotPing = useSyncStore((s) => s.addSpotPing);
  const pruneSpotPings = useSyncStore((s) => s.pruneSpotPings);
  const syncStatus = useSyncStore((s) => s.status);
  const appUsername = useAppStore((s) => s.username);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const username = resolveEffectiveUsername(syncStatus, appUsername) || (isAr ? "أنت" : "You");
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!hostEl) return;
    const update = () => {
      setBoxSize({ w: hostEl.clientWidth, h: hostEl.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(hostEl);
    return () => ro.disconnect();
  }, [hostEl]);

  useEffect(() => {
    if (spotPings.length === 0) return;
    const id = window.setInterval(() => pruneSpotPings(), 350);
    return () => window.clearInterval(id);
  }, [spotPings.length, pruneSpotPings]);

  useEffect(() => {
    if (!enabled || !hostEl) return;
    const parent = hostEl.parentElement;
    if (!parent) return;

    const onMouseDown = (e: MouseEvent) => {
      if (!e.altKey || e.button !== 0) return;
      const rect = parent.getBoundingClientRect();
      const vr = computeVideoRect(rect.width, rect.height, videoWidth, videoHeight, aspectMode);
      if (vr.width <= 0 || vr.height <= 0) return;
      const relX = e.clientX - rect.left - vr.left;
      const relY = e.clientY - rect.top - vr.top;
      if (relX < 0 || relY < 0 || relX > vr.width || relY > vr.height) return;
      e.preventDefault();
      e.stopPropagation();
      const xNorm = Math.min(1, Math.max(0, relX / vr.width));
      const yNorm = Math.min(1, Math.max(0, relY / vr.height));
      addSpotPing({
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sender: username,
        xNorm,
        yNorm,
      });
      void syncSendSpotPing(xNorm, yNorm).catch(() => {});
    };

    parent.addEventListener("mousedown", onMouseDown, true);
    return () => parent.removeEventListener("mousedown", onMouseDown, true);
  }, [enabled, hostEl, videoWidth, videoHeight, aspectMode, username, addSpotPing]);

  const vr = computeVideoRect(boxSize.w, boxSize.h, videoWidth, videoHeight, aspectMode);

  return (
    <div
      ref={setHostEl}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
      aria-hidden="true"
    >
      {spotPings.map((ping) => {
        const px = vr.left + ping.xNorm * vr.width;
        const py = vr.top + ping.yNorm * vr.height;
        return (
          <div
            key={ping.id}
            style={{ left: `${px}px`, top: `${py}px` }}
            className="ep-spot-ping absolute h-0 w-0"
          >
            <span className="ep-spot-ping-ring pointer-events-none absolute left-0 top-0 h-10 w-10 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--color-accent)] bg-[var(--color-accent)]/20" />
            <span className="pointer-events-none absolute left-0 top-0 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--color-accent)] shadow-[0_0_12px_rgba(139,92,246,0.9)]" />
            <span
              dir="auto"
              className="pointer-events-none absolute left-0 top-5 -translate-x-1/2 whitespace-nowrap rounded-full border border-white/20 bg-black/75 px-2 py-0.5 text-[10px] font-medium text-white shadow-lg"
            >
              {maskPeerDisplayName(ping.sender, hideParticipants, isAr, username)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
