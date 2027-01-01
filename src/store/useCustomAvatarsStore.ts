import { create } from "zustand";
import {
  loadSavedCustomAvatars,
  MAX_SAVED_CUSTOM_AVATARS,
  removeSavedCustomAvatar,
  saveCustomAvatarsList,
  upsertSavedCustomAvatar,
  type CustomAvatarId,
} from "../components/ui/avatar/customAvatarSchema";

interface CustomAvatarsState {
  savedCustoms: CustomAvatarId[];
  ensureSaved: (id: CustomAvatarId) => void;
  upsert: (nextId: CustomAvatarId, replaceId?: CustomAvatarId | null) => CustomAvatarId[];
  remove: (targetId: CustomAvatarId) => { removedIndex: number; nextSaved: CustomAvatarId[] };
  restoreAt: (id: CustomAvatarId, index: number) => CustomAvatarId[];
  hydrateFromStorage: () => void;
}

export const useCustomAvatarsStore = create<CustomAvatarsState>((set, get) => ({
  savedCustoms: loadSavedCustomAvatars(),

  ensureSaved: (id) => {
    const cur = get().savedCustoms;
    if (cur.includes(id)) return;
    const next = upsertSavedCustomAvatar(cur, id);
    saveCustomAvatarsList(next);
    set({ savedCustoms: next });
  },

  upsert: (nextId, replaceId = null) => {
    const next = upsertSavedCustomAvatar(get().savedCustoms, nextId, replaceId);
    saveCustomAvatarsList(next);
    set({ savedCustoms: next });
    return next;
  },

  remove: (targetId) => {
    const cur = get().savedCustoms;
    const removedIndex = cur.indexOf(targetId);
    const nextSaved = removeSavedCustomAvatar(cur, targetId);
    saveCustomAvatarsList(nextSaved);
    set({ savedCustoms: nextSaved });
    return { removedIndex, nextSaved };
  },

  restoreAt: (id, index) => {
    const filtered = get().savedCustoms.filter((item) => item !== id);
    const insertIdx = Math.max(0, Math.min(index, filtered.length));
    const next = [
      ...filtered.slice(0, insertIdx),
      id,
      ...filtered.slice(insertIdx),
    ].slice(0, MAX_SAVED_CUSTOM_AVATARS);
    saveCustomAvatarsList(next);
    set({ savedCustoms: next });
    return next;
  },

  hydrateFromStorage: () => {
    set({ savedCustoms: loadSavedCustomAvatars() });
  },
}));
