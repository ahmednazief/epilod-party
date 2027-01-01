import { useEffect, useSyncExternalStore, type RefObject } from "react";

let activeModalTrapCount = 0;
const trapListeners = new Set<() => void>();

function notifyTrapListeners(): void {
  for (const listener of trapListeners) {
    listener();
  }
}

function subscribeTrapCount(listener: () => void): () => void {
  trapListeners.add(listener);
  return () => {
    trapListeners.delete(listener);
  };
}

function getHasActiveModalTrap(): boolean {
  return activeModalTrapCount > 0;
}

/**
 * Reactive hook that reports whether any modal using `useModalFocusTrap` is
 * currently active (e.g. QuickSwitcher, BugReport, Settings, WatchSquads, etc.).
 */
export function useHasActiveModalTrap(): boolean {
  return useSyncExternalStore(subscribeTrapCount, getHasActiveModalTrap, () => false);
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el.getClientRects().length > 0,
  );
}

/**
 * Saves the previously focused element when `active` becomes true, moves focus
 * inside `containerRef`, traps Tab/Shift+Tab within `containerRef`, and restores
 * focus to the saved element when `active` becomes false or on unmount.
 */
export function useModalFocusTrap(
  active: boolean,
  containerRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!active) return;
    activeModalTrapCount += 1;
    notifyTrapListeners();
    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusFirst = () => {
      const container = containerRef.current;
      if (!container) return;
      if (container.contains(document.activeElement)) return;
      const items = getFocusableElements(container);
      if (items.length > 0) {
        items[0].focus({ preventScroll: true });
      } else {
        container.focus({ preventScroll: true });
      }
    };

    const rafId = window.requestAnimationFrame(focusFirst);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const container = containerRef.current;
      if (!container) return;
      const items = getFocusableElements(container);
      if (items.length === 0) {
        e.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement as HTMLElement | null;
      if (!current || !container.contains(current)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus({ preventScroll: true });
        return;
      }
      if (e.shiftKey && current === first) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!e.shiftKey && current === last) {
        e.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown, true);
      if (prevFocused && prevFocused.isConnected) {
        prevFocused.focus({ preventScroll: true });
      }
      activeModalTrapCount = Math.max(0, activeModalTrapCount - 1);
      notifyTrapListeners();
    };
  }, [active, containerRef]);
}
