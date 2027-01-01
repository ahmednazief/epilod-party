import { useAppStore } from "../store/useAppStore";
import { useConfirmStore } from "../store/useConfirmStore";
import { useFriendsStore } from "../store/useFriendsStore";

/**
 * Returns true when any blocking modal or drawer is currently open so global
 * player shortcuts (Space/F/M/Arrows/Esc) do not leak behind it.
 */
export function isBlockingModalOpen(): boolean {
  const app = useAppStore.getState();
  if (app.settingsOpen || app.shortcutsOpen || app.myRatingsOpen) {
    return true;
  }
  if (useFriendsStore.getState().drawerOpen) {
    return true;
  }
  if (useConfirmStore.getState().pending !== null) {
    return true;
  }
  if (
    typeof document !== "undefined" &&
    Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'))
  ) {
    return true;
  }
  return false;
}
