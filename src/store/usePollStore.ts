import { create } from "zustand";
import { getLocale } from "../i18n";
import { useSyncStore } from "./useSyncStore";

export const MAX_POLL_OPTIONS = 8;
export const MAX_ADDED_OPTIONS_PER_MEMBER = 3;

export interface ActivePoll {
  id: string;
  question: string;
  options: string[];
  allowAddOptions: boolean;
  /** Map of option index -> username who added it dynamically. */
  addedBy: Record<number, string>;
  creator: string;
  createdAtMs: number;
  expiresAtMs: number;
  closed: boolean;
  /** Map of lowercase username -> selected option index (0..MAX_POLL_OPTIONS-1). */
  votes: Record<string, number>;
}

interface PollState {
  activePoll: ActivePoll | null;
  createOrReceivePoll: (payload: {
    id: string;
    question: string;
    options: string[];
    ttlSecs: number;
    allowAddOptions?: boolean;
    creator: string;
  }) => ActivePoll | null;
  addOptionToPoll: (pollId: string, text: string, username: string) => boolean;
  castOrReceiveVote: (pollId: string, username: string, optionIdx: number) => void;
  dismissPoll: () => void;
  resetSession: () => void;
}

export const usePollStore = create<PollState>((set) => ({
  activePoll: null,

  createOrReceivePoll: ({ id, question, options, ttlSecs, allowAddOptions = false, creator }) => {
    const cleanId = id.trim();
    const cleanQuestion = question.trim();
    const cleanOptions = options.map((o) => o.trim()).filter(Boolean).slice(0, 4);
    if (!cleanId || !cleanQuestion || cleanOptions.length < 2) return null;
    const now = Date.now();
    const ttl = Math.max(10, Math.min(120, Math.round(ttlSecs || 30)));
    let displaced: ActivePoll | null = null;
    set((s) => {
      if (s.activePoll && s.activePoll.id !== cleanId) {
        displaced = s.activePoll;
      }
      return {
        activePoll: {
          id: cleanId,
          question: cleanQuestion,
          options: cleanOptions,
          allowAddOptions: Boolean(allowAddOptions),
          addedBy: {},
          creator: creator.trim() || (getLocale() === "ar" ? "أحد الأعضاء" : "Someone"),
          createdAtMs: now,
          expiresAtMs: now + ttl * 1000,
          closed: false,
          votes: {},
        },
      };
    });
    return displaced;
  },

  addOptionToPoll: (pollId, text, username) => {
    let added = false;
    set((s) => {
      const cur = s.activePoll;
      if (!cur || cur.id !== pollId || !cur.allowAddOptions) return s;
      if (cur.closed || Date.now() > cur.expiresAtMs) return s;
      if (cur.options.length >= MAX_POLL_OPTIONS) return s;
      const clean = text.trim().slice(0, 32);
      if (!clean) return s;
      const normClean = clean.toLowerCase();
      if (cur.options.some((opt) => opt.trim().toLowerCase() === normClean)) return s;
      const cleanUser = username.trim() || (getLocale() === "ar" ? "أحد الأعضاء" : "Someone");
      const userKey = cleanUser.toLowerCase();
      const creatorKey = cur.creator.trim().toLowerCase();
      const hostKey =
        useSyncStore.getState().roomControl.hostUsername?.trim().toLowerCase() ?? "";
      const isPrivileged = userKey === creatorKey || (Boolean(hostKey) && userKey === hostKey);
      if (!isPrivileged) {
        const userAddedCount = Object.values(cur.addedBy).filter(
          (u) => u.trim().toLowerCase() === userKey,
        ).length;
        if (userAddedCount >= MAX_ADDED_OPTIONS_PER_MEMBER) return s;
      }
      const nextIdx = cur.options.length;
      added = true;
      return {
        activePoll: {
          ...cur,
          options: [...cur.options, clean],
          addedBy: {
            ...cur.addedBy,
            [nextIdx]: cleanUser,
          },
        },
      };
    });
    return added;
  },

  castOrReceiveVote: (pollId, username, optionIdx) =>
    set((s) => {
      const cur = s.activePoll;
      if (!cur || cur.id !== pollId) return s;
      if (optionIdx === 255) {
        const key = username.trim().toLowerCase();
        const creatorKey = cur.creator.trim().toLowerCase();
        const hostKey =
          useSyncStore.getState().roomControl.hostUsername?.trim().toLowerCase() ?? "";
        if (!key || (key !== creatorKey && (!hostKey || key !== hostKey))) {
          return s;
        }
        return { activePoll: { ...cur, closed: true } };
      }
      if (cur.closed || Date.now() > cur.expiresAtMs) return s;
      if (optionIdx < 0 || optionIdx >= cur.options.length) return s;
      const key = username.trim().toLowerCase();
      if (!key) return s;
      return {
        activePoll: {
          ...cur,
          votes: {
            ...cur.votes,
            [key]: optionIdx,
          },
        },
      };
    }),

  dismissPoll: () => set({ activePoll: null }),
  resetSession: () => set({ activePoll: null }),
}));
