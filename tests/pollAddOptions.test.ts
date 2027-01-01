import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

type PollBundle = {
  MAX_POLL_OPTIONS: number;
  MAX_ADDED_OPTIONS_PER_MEMBER: number;
  usePollStore: typeof import("../src/store/usePollStore")["usePollStore"];
  useSyncStore: typeof import("../src/store/useSyncStore")["useSyncStore"];
  useChatStore: typeof import("../src/store/useChatStore")["useChatStore"];
  canEditChatMessage: typeof import("../src/store/useChatStore")["canEditChatMessage"];
  archivePollToChat: typeof import("../src/lib/pollArchive")["archivePollToChat"];
};

async function loadPollBundle(): Promise<PollBundle> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-poll-options-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      stdin: {
        contents: `
          export { MAX_POLL_OPTIONS, MAX_ADDED_OPTIONS_PER_MEMBER, usePollStore } from "./src/store/usePollStore.ts";
          export { useSyncStore } from "./src/store/useSyncStore.ts";
          export { useChatStore, canEditChatMessage } from "./src/store/useChatStore.ts";
          export { archivePollToChat } from "./src/lib/pollArchive.ts";
        `,
        resolveDir: REPO_ROOT,
        loader: "ts",
      },
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
    });
    return (await import(pathToFileURL(outFile).href)) as PollBundle;
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

const bundle = await loadPollBundle();
const {
  MAX_POLL_OPTIONS,
  MAX_ADDED_OPTIONS_PER_MEMBER,
  usePollStore,
  useSyncStore,
  useChatStore,
  canEditChatMessage,
  archivePollToChat,
} = bundle;

function resetStores() {
  useSyncStore.getState().reset();
  usePollStore.getState().resetSession();
  useChatStore.getState().clearChat();
}

test("poll created with allowAddOptions=false rejects member additions", () => {
  resetStores();
  usePollStore.getState().createOrReceivePoll({
    id: "poll-locked",
    question: "Movie tonight?",
    options: ["Dune", "Interstellar"],
    ttlSecs: 60,
    allowAddOptions: false,
    creator: "Alice",
  });

  const added = usePollStore.getState().addOptionToPoll("poll-locked", "Arrival", "Bob");
  assert.equal(added, false);
  assert.deepEqual(usePollStore.getState().activePoll?.options, ["Dune", "Interstellar"]);
});

test("poll with allowAddOptions=true accepts options up to MAX_POLL_OPTIONS=8 and records addedBy", () => {
  resetStores();
  assert.equal(MAX_POLL_OPTIONS, 8);
  usePollStore.getState().createOrReceivePoll({
    id: "poll-open",
    question: "What to watch?",
    options: ["Opt 1", "Opt 2", "Opt 3", "Opt 4"],
    ttlSecs: 60,
    allowAddOptions: true,
    creator: "Alice",
  });

  assert.equal(usePollStore.getState().addOptionToPoll("poll-open", "Opt 5", "Bob"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-open", "Opt 6", "Carol"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-open", "Opt 7", "Dave"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-open", "Opt 8", "Eve"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-open", "Opt 9", "Frank"), false);

  const poll = usePollStore.getState().activePoll;
  assert.ok(poll);
  assert.equal(poll.options.length, 8);
  assert.deepEqual(poll.addedBy, {
    4: "Bob",
    5: "Carol",
    6: "Dave",
    7: "Eve",
  });
});

test("addOptionToPoll rejects empty/whitespace and case-insensitive duplicates", () => {
  resetStores();
  usePollStore.getState().createOrReceivePoll({
    id: "poll-dup",
    question: "Pick a film",
    options: ["Inception", "Heat"],
    ttlSecs: 60,
    allowAddOptions: true,
    creator: "Alice",
  });

  assert.equal(usePollStore.getState().addOptionToPoll("poll-dup", "   ", "Bob"), false);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-dup", "inception", "Bob"), false);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-dup", "  HEAT ", "Bob"), false);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-dup", "Memento", "Bob"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-dup", "mEmEnTo", "Carol"), false);
  assert.deepEqual(usePollStore.getState().activePoll?.options, ["Inception", "Heat", "Memento"]);
});

test("non-creator is limited to MAX_ADDED_OPTIONS_PER_MEMBER=3 while creator can fill up to 8", () => {
  resetStores();
  assert.equal(MAX_ADDED_OPTIONS_PER_MEMBER, 3);
  usePollStore.getState().createOrReceivePoll({
    id: "poll-limit",
    question: "Snack?",
    options: ["Popcorn", "Nachos"],
    ttlSecs: 60,
    allowAddOptions: true,
    creator: "Alice",
  });

  // Non-creator Bob can add 3 options max
  assert.equal(usePollStore.getState().addOptionToPoll("poll-limit", "Pizza", "Bob"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-limit", "Candy", "Bob"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-limit", "Fries", "bob"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-limit", "Tacos", "Bob"), false);

  // Creator Alice can add remaining 3 slots up to 8 total
  assert.equal(usePollStore.getState().addOptionToPoll("poll-limit", "Sushi", "Alice"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-limit", "Waffles", "Alice"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-limit", "Burger", "Alice"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-limit", "Extra", "Alice"), false);

  assert.equal(usePollStore.getState().activePoll?.options.length, 8);
});

test("addOptionToPoll rejects additions after poll is closed or expired", () => {
  resetStores();
  usePollStore.getState().createOrReceivePoll({
    id: "poll-closed",
    question: "Genre?",
    options: ["Sci-Fi", "Drama"],
    ttlSecs: 60,
    allowAddOptions: true,
    creator: "Alice",
  });

  // Close poll via vote sentinel 255 from creator
  usePollStore.getState().castOrReceiveVote("poll-closed", "Alice", 255);
  assert.equal(usePollStore.getState().activePoll?.closed, true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-closed", "Horror", "Bob"), false);

  // Test expired poll
  usePollStore.getState().createOrReceivePoll({
    id: "poll-expired",
    question: "Episode?",
    options: ["Ep 1", "Ep 2"],
    ttlSecs: 60,
    allowAddOptions: true,
    creator: "Alice",
  });
  const cur = usePollStore.getState().activePoll;
  assert.ok(cur);
  usePollStore.setState({
    activePoll: { ...cur, expiresAtMs: Date.now() - 1000 },
  });
  assert.equal(usePollStore.getState().addOptionToPoll("poll-expired", "Ep 3", "Bob"), false);
});

test("voting succeeds and tallies votes on dynamically added options 4..7", () => {
  resetStores();
  usePollStore.getState().createOrReceivePoll({
    id: "poll-votes",
    question: "Pick a movie",
    options: ["A", "B", "C", "D"],
    ttlSecs: 60,
    allowAddOptions: true,
    creator: "Alice",
  });

  assert.equal(usePollStore.getState().addOptionToPoll("poll-votes", "E", "Bob"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-votes", "F", "Carol"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-votes", "G", "Dave"), true);
  assert.equal(usePollStore.getState().addOptionToPoll("poll-votes", "H", "Eve"), true);

  usePollStore.getState().castOrReceiveVote("poll-votes", "Alice", 4);
  usePollStore.getState().castOrReceiveVote("poll-votes", "Bob", 5);
  usePollStore.getState().castOrReceiveVote("poll-votes", "Carol", 6);
  usePollStore.getState().castOrReceiveVote("poll-votes", "Dave", 7);
  usePollStore.getState().castOrReceiveVote("poll-votes", "Eve", 7);

  assert.deepEqual(usePollStore.getState().activePoll?.votes, {
    alice: 4,
    bob: 5,
    carol: 6,
    dave: 7,
    eve: 7,
  });

  // Out-of-bounds option index is ignored
  usePollStore.getState().castOrReceiveVote("poll-votes", "Frank", 8);
  assert.equal(usePollStore.getState().activePoll?.votes.frank, undefined);
});

test("archivePollToChat appends poll-res message idempotently and marks it non-editable", () => {
  resetStores();
  usePollStore.getState().createOrReceivePoll({
    id: "poll-arch-1",
    question: "Watch next?",
    options: ["Dune", "Heat"],
    ttlSecs: 30,
    allowAddOptions: true,
    creator: "Alice",
  });
  usePollStore.getState().addOptionToPoll("poll-arch-1", "Arrival", "Bob");
  usePollStore.getState().castOrReceiveVote("poll-arch-1", "Alice", 0);
  usePollStore.getState().castOrReceiveVote("poll-arch-1", "Bob", 2);

  const poll = usePollStore.getState().activePoll;
  assert.ok(poll);

  assert.equal(archivePollToChat(poll, "Alice"), true);
  assert.equal(archivePollToChat(poll, "Alice"), false);

  const msgs = useChatStore.getState().messages;
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0]?.id, "poll-res-poll-arch-1");
  assert.ok(msgs[0]?.pollResult);
  assert.equal(msgs[0]?.pollResult?.totalVotes, 2);
  assert.deepEqual(msgs[0]?.pollResult?.options, ["Dune", "Heat", "Arrival"]);
  assert.deepEqual(msgs[0]?.pollResult?.addedBy, { 2: "Bob" });
  assert.ok(msgs[0]?.text.includes("Watch next?"));
  assert.equal(canEditChatMessage(msgs[0]!), false);
});

test("sequential polls return displaced poll and preserve all results in chronological order", () => {
  resetStores();
  const d0 = usePollStore.getState().createOrReceivePoll({
    id: "seq-1",
    question: "Poll One",
    options: ["Yes", "No"],
    ttlSecs: 30,
    creator: "Alice",
  });
  assert.equal(d0, null);
  usePollStore.getState().castOrReceiveVote("seq-1", "Alice", 0);

  const d1 = usePollStore.getState().createOrReceivePoll({
    id: "seq-2",
    question: "Poll Two",
    options: ["A", "B"],
    ttlSecs: 30,
    creator: "Bob",
  });
  assert.ok(d1);
  assert.equal(d1.id, "seq-1");
  assert.equal(archivePollToChat(d1, "Alice"), true);
  usePollStore.getState().castOrReceiveVote("seq-2", "Bob", 1);

  const d2 = usePollStore.getState().createOrReceivePoll({
    id: "seq-3",
    question: "Poll Three",
    options: ["X", "Y"],
    ttlSecs: 30,
    creator: "Carol",
  });
  assert.ok(d2);
  assert.equal(d2.id, "seq-2");
  assert.equal(archivePollToChat(d2, "Alice"), true);

  const finalPoll = usePollStore.getState().activePoll;
  assert.ok(finalPoll);
  assert.equal(archivePollToChat(finalPoll, "Alice"), true);

  const msgs = useChatStore.getState().messages;
  assert.deepEqual(
    msgs.map((m) => m.id),
    ["poll-res-seq-1", "poll-res-seq-2", "poll-res-seq-3"],
  );
});
