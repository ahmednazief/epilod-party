import type { CapsuleTab } from "../components/TransportBar";

export type SideTab = CapsuleTab;

export interface CapsulePopoverLayout {
  left: number;
  bottom: number;
  width: number;
}

export const POPOVER_EDGE_INSET = 14;
export const POPOVER_SIDEBAR_GAP = 16;

/**
 * Returns the viewport X coordinate of the open side chat panel's left edge,
 * or null when the chat sidebar is closed or exiting.
 */
export function getOpenChatSidebarLeftEdge(winW = window.innerWidth): number | null {
  if (typeof document === "undefined") return null;
  const sidebarEl = document.querySelector<HTMLElement>('[data-sidebar-surface="true"]');
  if (!sidebarEl || sidebarEl.classList.contains("pointer-events-none")) return null;
  const rect = sidebarEl.getBoundingClientRect();
  if (rect.width > 0 && rect.left > 0 && rect.left < winW - 8) {
    return Math.round(rect.left);
  }
  return null;
}

/**
 * Anchors play bar menus (Watch Party, Episodes, CC, Audio) centered directly above
 * their trigger button and clamped inside the play bar's horizontal footprint,
 * keeping clean breathing room away from the window edges and any open side chat panel.
 */
export function computeCapsulePopoverLayout(tab: SideTab): CapsulePopoverLayout {
  const winW = window.innerWidth;
  const maxWidth =
    tab === "room"
      ? 352
      : tab === "episodes"
        ? 412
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

  const sidebarLeft = getOpenChatSidebarLeftEdge(winW);
  const rawBarLeft = barRect && barRect.width > 0 ? Math.round(barRect.left) : POPOVER_EDGE_INSET;
  const rawBarRight =
    barRect && barRect.width > 0 ? Math.round(barRect.right) : winW - POPOVER_EDGE_INSET;

  const minLeft = Math.max(
    POPOVER_EDGE_INSET,
    isFullWidth ? rawBarLeft + POPOVER_EDGE_INSET : rawBarLeft,
  );
  let maxRight = Math.min(
    winW - POPOVER_EDGE_INSET,
    isFullWidth ? rawBarRight - POPOVER_EDGE_INSET : rawBarRight,
  );
  if (sidebarLeft !== null && sidebarLeft - POPOVER_SIDEBAR_GAP - minLeft >= 200) {
    maxRight = Math.min(maxRight, sidebarLeft - POPOVER_SIDEBAR_GAP);
  }

  const stageAvailableW = Math.max(200, maxRight - minLeft);
  const width = Math.min(
    maxWidth,
    Math.min(Math.max(200, winW - POPOVER_EDGE_INSET * 2), stageAvailableW),
  );
  const viewportMaxLeft = Math.max(POPOVER_EDGE_INSET, maxRight - width);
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
