import { create } from "zustand";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
}

interface ConfirmRequest extends ConfirmOptions {
  id: number;
  resolve: (accepted: boolean) => void;
}

interface ConfirmState {
  pending: ConfirmRequest | null;
  openConfirm: (options: ConfirmOptions) => Promise<boolean>;
  accept: () => void;
  cancel: () => void;
}

let nextConfirmId = 1;

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  pending: null,
  openConfirm: (options) =>
    new Promise<boolean>((resolve) => {
      const prev = get().pending;
      if (prev) {
        prev.resolve(false);
      }
      set({
        pending: {
          ...options,
          id: nextConfirmId++,
          resolve,
        },
      });
    }),
  accept: () => {
    const cur = get().pending;
    if (!cur) return;
    set({ pending: null });
    cur.resolve(true);
  },
  cancel: () => {
    const cur = get().pending;
    if (!cur) return;
    set({ pending: null });
    cur.resolve(false);
  },
}));

export function requestConfirm(options: ConfirmOptions): Promise<boolean> {
  return useConfirmStore.getState().openConfirm(options);
}
