import type { CapsuleTab } from "../components/TransportBar";

export type SideTab = CapsuleTab;

export interface CapsulePopoverLayout {
  left: number;
  bottom: number;
  width: number;
}

/**
 * Anchors play bar menus (Watch Party, Episodes, CC, Audio) centered directly above
 * their trigger button and clamped inside the play bar's horizontal footprint.
 */
export function computeCapsulePopoverLayout(tab: SideTab): CapsulePopoverLayout {
  const winW = window.innerWidth;
  const maxWidth =
    tab === "room"
      ? 352
      : tab === "episodes"
        ? 344
        : tab === "reactions"
          ? 368
          : tab === "stream"
            ? 336
            : 356;
  const barEl = document.querySelector<HTMLElement>('[data-capsule-bar="true"]');
  const anchorEl = document.querySelector<HTMLElement>(`[data-capsule-anchor="${tab}"]`);

  const barRect = barEl?.getBoundingClientRect();
  const isFullWidth = barEl?.dataset.barStyle === "full-width";
  const barHeight = barEl ? Math.max(barEl.offsetHeight, barRect?.height ?? 0) : isFullWidth ? 88 : 104;
  // Anchor popovers cleanly above either the floating capsule (16px inset + 18px gap) or docked full-width bar (12px gap).
  const restingBottomGap = isFullWidth ? 0 : 16;
  const popoverGap = isFullWidth ? 12 : 18;
  const barTopDist = Math.max(
    barHeight + restingBottomGap,
    barRect && barRect.height > 0 ? window.innerHeight - barRect.top : 0,
  );
  const minBottom = isFullWidth ? barHeight + 12 : 136;
  const bottom = Math.max(minBottom, Math.round(barTopDist + popoverGap));

  const minLeft = barRect && barRect.width > 0 ? Math.max(8, Math.round(barRect.left)) : 12;
  const maxRight =
    barRect && barRect.width > 0 ? Math.min(winW - 8, Math.round(barRect.right)) : winW - 12;
  const stageAvailableW = Math.max(200, maxRight - minLeft);
  const width = Math.min(maxWidth, Math.min(Math.max(200, winW - 16), stageAvailableW));
  const viewportMaxLeft = Math.max(8, winW - width - 8);
  const safeMinLeft = Math.min(minLeft, viewportMaxLeft);
  const maxLeft = Math.max(safeMinLeft, Math.min(maxRight - width, viewportMaxLeft));

  const btnRect = anchorEl?.getBoundingClientRect();
  const desiredLeft =
    btnRect && btnRect.width > 0
      ? btnRect.left + btnRect.width / 2 - width / 2
      : (safeMinLeft + maxRight) / 2 - width / 2;

  return {
    left: Math.round(Math.max(safeMinLeft, Math.min(desiredLeft, maxLeft))),
    bottom,
    width,
  };
}
