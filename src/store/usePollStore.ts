import { create } from "zustand";
import { getLocale } from "../i18n";
import { useSyncStore } from "./useSyncStore";

export interface ActivePoll {
  id: string;
  question: string;
  options: string[];
  creator: string;
  createdAtMs: number;
  expiresAtMs: number;
  closed: boolean;
  /** Map of lowercase username -> selected option index (0..3). */
  votes: Record<string, number>;
}

interface PollState {
  activePoll: ActivePoll | null;
  createOrReceivePoll: (payload: {
    id: string;
    question: string;
    options: string[];
    ttlSecs: number;
    creator: string;
  }) => void;
  castOrReceiveVote: (pollId: string, username: string, optionIdx: number) => void;
  dismissPoll: () => void;
  resetSession: () => void;
}

export const usePollStore = create<PollState>((set) => ({
  activePoll: null,

  createOrReceivePoll: ({ id, question, options, ttlSecs, creator }) => {
    const cleanId = id.trim();
    const cleanQuestion = question.trim();
    const cleanOptions = options.map((o) => o.trim()).filter(Boolean).slice(0, 4);
    if (!cleanId || !cleanQuestion || cleanOptions.length < 2) return;
    const now = Date.now();
    const ttl = Math.max(10, Math.min(120, Math.round(ttlSecs || 30)));
    set({
      activePoll: {
        id: cleanId,
        question: cleanQuestion,
        options: cleanOptions,
        creator: creator.trim() || (getLocale() === "ar" ? "أحد الأعضاء" : "Someone"),
        createdAtMs: now,
        expiresAtMs: now + ttl * 1000,
        closed: false,
        votes: {},
      },
    });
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
