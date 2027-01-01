import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build, buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function setupMockLocalStorage(): Map<string, string> {
  const backing = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(k: string) {
      return backing.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(backing.keys())[i] ?? null;
    },
    removeItem(k: string) {
      backing.delete(k);
    },
    setItem(k: string, v: string) {
      backing.set(k, String(v));
    },
  };
  return backing;
}

interface BundledChatModules {
  chat: typeof import("../src/lib/chat");
  chatImages: typeof import("../src/lib/chatImages");
  chatStore: typeof import("../src/store/useChatStore");
  appStore: typeof import("../src/store/useAppStore");
}

async function loadBundledChatModules(): Promise<BundledChatModules> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-chat-test-"));
  try {
    const entryFile = path.join(outDir, "entry.ts");
    const outFile = path.join(outDir, "bundle.mjs");
    fs.writeFileSync(
      entryFile,
      [
        `export * as chat from ${JSON.stringify(path.join(REPO_ROOT, "src/lib/chat.ts"))};`,
        `export * as chatImages from ${JSON.stringify(path.join(REPO_ROOT, "src/lib/chatImages.ts"))};`,
        `export * as chatStore from ${JSON.stringify(path.join(REPO_ROOT, "src/store/useChatStore.ts"))};`,
        `export * as appStore from ${JSON.stringify(path.join(REPO_ROOT, "src/store/useAppStore.ts"))};`,
      ].join("\n"),
      "utf8",
    );
    buildSync({
      entryPoints: [entryFile],
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
    });
    return (await import(pathToFileURL(outFile).href)) as BundledChatModules;
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("chat draft sanitization, inline token parsing (spoilers, timestamps, mentions, URLs), and grouping work", async () => {
  setupMockLocalStorage();
  const { chat } = await loadBundledChatModules();

  assert.equal(chat.sanitizeChatDraft("   \n\n  "), null);
  assert.equal(chat.sanitizeChatDraft("  hello\r\n\r\n\r\nworld  "), "hello\n\nworld");

  const tooLong = "x".repeat(chat.MAX_CHAT_MESSAGE_CHARS + 30);
  assert.equal(chat.sanitizeChatDraft(tooLong)?.length, chat.MAX_CHAT_MESSAGE_CHARS);

  const id = chat.generateChatMessageId();
  assert.match(id, /^[a-z0-9]{10,12}$/);

  const tokens = chat.parseChatTokens(
    "Hey @Maya check 14:32 at https://example.com/clip!",
  );
  assert.equal(tokens.some((t) => t.type === "mention" && t.username === "Maya"), true);
  assert.equal(tokens.some((t) => t.type === "timestamp" && t.secs === 872 && t.label === "14:32"), true);
  assert.equal(tokens.some((t) => t.type === "url" && t.href === "https://example.com/clip"), true);

  assert.equal(chat.textMentionsUsername("yo @Maya ready?", "maya"), true);
  assert.equal(chat.textMentionsUsername("notmaya", "maya"), false);

  const base = 1_700_000_000_000;
  const msgs = [
    {
      id: "1",
      kind: "message" as const,
      sender: "Maya",
      avatarId: "maya",
      text: "hey",
      replyToId: null,
      isSelf: false,
      timestampMs: base,
      editedAtMs: null,
      reactions: {},
      via: "p2p" as const,
    },
    {
      id: "2",
      kind: "message" as const,
      sender: "Maya",
      avatarId: "maya",
      text: "ready?",
      replyToId: null,
      isSelf: false,
      timestampMs: base + 15_000,
      editedAtMs: null,
      reactions: {},
      via: "p2p" as const,
    },
    {
      id: "3",
      kind: "message" as const,
      sender: "Maya",
      avatarId: "maya",
      text: "starting!",
      replyToId: null,
      isSelf: false,
      timestampMs: base + 30_000,
      editedAtMs: null,
      reactions: {},
      via: "p2p" as const,
    },
    {
      id: "4",
      kind: "message" as const,
      sender: "Maya",
      avatarId: "maya",
      text: "much later",
      replyToId: null,
      isSelf: false,
      timestampMs: base + 5 * 60_000,
      editedAtMs: null,
      reactions: {},
      via: "p2p" as const,
    },
    {
      id: "5",
      kind: "message" as const,
      sender: "Me",
      avatarId: "luna",
      text: "yep",
      replyToId: "2",
      isSelf: true,
      timestampMs: base + 5 * 60_000 + 2_000,
      editedAtMs: null,
      reactions: {},
      via: "local" as const,
    },
  ];

  assert.equal(chat.computeMessageGroupPosition(msgs, 0), "first");
  assert.equal(chat.computeMessageGroupPosition(msgs, 1), "middle");
  assert.equal(chat.computeMessageGroupPosition(msgs, 2), "last");
  assert.equal(chat.computeMessageGroupPosition(msgs, 3), "solo");
  assert.equal(chat.computeMessageGroupPosition(msgs, 4), "solo");

  assert.equal(chat.shouldShowTimeDivider(msgs, 0), true);
  assert.equal(chat.shouldShowTimeDivider(msgs, 1), false);
  assert.equal(chat.shouldShowTimeDivider(msgs, 3), true); // +4m30s gap after idx 2
  assert.equal(chat.shouldShowTimeDivider(msgs, 4), false);

  assert.equal(chat.isPureEmojiMessage("😮"), true);
  assert.equal(chat.isPureEmojiMessage("❤️ 😂🔥"), true);
  assert.equal(chat.isPureEmojiMessage("😮😂😂🔥"), false); // >3 emoji clusters
  assert.equal(chat.isPureEmojiMessage("14:32"), false);
  assert.equal(chat.isPureEmojiMessage("🍿 nice"), false);

  assert.equal(chat.resolvePeerNameTint("Maya"), chat.resolvePeerNameTint("maya"));
  assert.match(chat.resolvePeerNameTint("Tariq"), /^text-\[#/);
});

test("useChatStore tracks unread/mentions, edits, micro-reactions, sidebar width, and clears on leaveRoom", async () => {
  const ls = setupMockLocalStorage();
  const { chatStore, appStore } = await loadBundledChatModules();

  const app = appStore.useAppStore.getState();
  assert.equal(app.chatPeeksEnabled, true);
  app.setChatPeeksEnabled(false);
  assert.equal(ls.get("ep.chatPeeksEnabled"), "false");
  app.setChatPeeksEnabled(true);

  assert.equal(app.chatTriggerPlacement, "playbar");
  app.setChatTriggerPlacement("edge");
  assert.equal(ls.get("ep.chatTriggerPlacement"), "edge");
  app.setChatTriggerPlacement("playbar");

  const store = chatStore.useChatStore.getState();
  store.clearChat();
  store.setSidebarWidth(999);
  assert.equal(chatStore.useChatStore.getState().sidebarWidth, chatStore.MAX_CHAT_SIDEBAR_WIDTH);
  store.setSidebarWidth(100);
  assert.equal(chatStore.useChatStore.getState().sidebarWidth, chatStore.MIN_CHAT_SIDEBAR_WIDTH);
  store.setSidebarWidth(380);

  const added1 = store.receiveRemoteMessage(
    {
      id: "m1",
      sender: "Tariq",
      avatarId: "fox",
      text: "Hey @You grabbed popcorn 🍿",
      via: "p2p",
      timestampMs: 1000,
    },
    { allowPeek: false, localUsername: "You" },
  );
  assert.equal(added1, true);

  // Duplicate from same sender is ignored
  const addedDup = store.receiveRemoteMessage({
    id: "m1",
    sender: "tariq",
    avatarId: "fox",
    text: "dup",
    via: "syncplay",
    timestampMs: 1005,
  });
  assert.equal(addedDup, false);

  let snap = chatStore.useChatStore.getState();
  assert.equal(snap.messages.length, 1);
  assert.equal(snap.unreadCount, 1);
  assert.equal(snap.unreadSinceId, "m1");
  // @Mention triggers peek even when allowPeek is false
  assert.equal(snap.peeks.length, 1);
  assert.equal(snap.peeks[0]?.isMention, true);

  // Micro-reaction toggle on message
  assert.equal(snap.toggleMessageReaction("m1", "You", "🔥"), true);
  assert.deepEqual(chatStore.useChatStore.getState().messages[0]?.reactions["🔥"], ["You"]);
  assert.equal(snap.toggleMessageReaction("m1", "You", "🔥"), true);
  assert.equal(chatStore.useChatStore.getState().messages[0]?.reactions["🔥"], undefined);

  // Remote edit only works for matching sender within edit window
  assert.equal(snap.applyMessageEdit("m1", "SomeoneElse", "hacked", { editedAtMs: 1500 }), false);
  assert.equal(snap.applyMessageEdit("m1", "Tariq", "Hey @You ready now!", { editedAtMs: 1500 }), true);
  assert.equal(chatStore.useChatStore.getState().messages[0]?.text, "Hey @You ready now!");
  assert.ok(chatStore.useChatStore.getState().messages[0]?.editedAtMs);

  // Typing status expires cleanly
  snap.setPeerTyping("Tariq", true, 5000);
  assert.equal(Object.keys(chatStore.useChatStore.getState().typingPeers).length, 1);
  snap.pruneExpiredTyping(10_000);
  assert.equal(Object.keys(chatStore.useChatStore.getState().typingPeers).length, 0);

  // Opening chat clears unread and peeks
  snap.setChatOpen(true);
  snap = chatStore.useChatStore.getState();
  assert.equal(snap.unreadCount, 0);
  assert.equal(snap.peeks.length, 0);

  // Leaving room clears all session chat state
  appStore.useAppStore.getState().enterRoom("123456");
  appStore.useAppStore.getState().leaveRoom();
  snap = chatStore.useChatStore.getState();
  assert.equal(snap.messages.length, 0);
  assert.equal(snap.chatOpen, false);
});

test("useChatStore tracks seenByPeer and manages ephemeral image modes and 30m/session retention", async () => {
  setupMockLocalStorage();
  const { chatStore } = await loadBundledChatModules();
  const store = chatStore.useChatStore;
  store.getState().clearChat();

  // Seen-by updates per peer
  store.getState().recordPeerSeen("Maya", "m1", 1000);
  store.getState().recordPeerSeen("Maya", "m2", 2000);
  assert.equal(store.getState().seenByPeer.maya?.lastMsgId, "m2");

  // Off mode drops image data cleanly
  store.getState().receiveRemoteImageMeta(
    {
      id: "imgOff",
      sender: "Maya",
      avatarId: "maya",
      spoiler: false,
      width: 640,
      height: 360,
      byteLen: 45000,
      via: "p2p",
      timestampMs: 1000,
    },
    { mode: "off", retention: "30m" },
  );
  assert.equal(store.getState().messages[0]?.image?.status, "disabled");

  // Tap mode waits for explicit request, then becomes ready with 30m expiry
  store.getState().receiveRemoteImageMeta(
    {
      id: "imgTap",
      sender: "Maya",
      avatarId: "maya",
      spoiler: true,
      width: 800,
      height: 450,
      byteLen: 82000,
      via: "p2p",
      timestampMs: 2000,
    },
    { mode: "tap", retention: "30m" },
  );
  const tapMsg = store.getState().messages.find((m) => m.id === "imgTap");
  assert.equal(tapMsg?.image?.status, "pending-tap");
  assert.equal(tapMsg?.image?.revealed, false);

  store.getState().receiveRemoteImageData("imgTap", "blob:mock-1", "30m", 5000);
  const readyMsg = store.getState().messages.find((m) => m.id === "imgTap");
  assert.equal(readyMsg?.image?.status, "ready");
  assert.equal(readyMsg?.image?.expiresAtMs, 5000 + chatStore.CHAT_IMAGE_30M_MS);

  store.getState().revealImageSpoiler("imgTap");
  assert.equal(store.getState().messages.find((m) => m.id === "imgTap")?.image?.revealed, true);

  // In session mode, pruneExpiredImages does not expire at 30m
  store.getState().pruneExpiredImages("session", 5000 + chatStore.CHAT_IMAGE_30M_MS + 1000);
  assert.equal(store.getState().messages.find((m) => m.id === "imgTap")?.image?.status, "ready");

  // In 30m mode, pruneExpiredImages expires it cleanly
  store.getState().pruneExpiredImages("30m", 5000 + chatStore.CHAT_IMAGE_30M_MS + 1);
  assert.equal(store.getState().messages.find((m) => m.id === "imgTap")?.image?.status, "expired");
  assert.equal(store.getState().messages.find((m) => m.id === "imgTap")?.image?.objectUrl, null);
});

async function loadBundledAvatarResolver(): Promise<{
  resolvePeerAvatarId: typeof import("../src/components/ui/ProfileAvatar")["resolvePeerAvatarId"];
  encodeCustomAvatar: typeof import("../src/components/ui/avatar/customAvatarSchema")["encodeCustomAvatar"];
  presetToStartingRecipe: typeof import("../src/components/ui/avatar/customAvatarSchema")["presetToStartingRecipe"];
}> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-avatar-test-"));
  try {
    const outFile = path.join(outDir, "avatar.mjs");
    await build({
      stdin: {
        contents: [
          `export { resolvePeerAvatarId } from "./src/components/ui/ProfileAvatar.tsx";`,
          `export { encodeCustomAvatar, presetToStartingRecipe } from "./src/components/ui/avatar/customAvatarSchema.ts";`,
        ].join("\n"),
        resolveDir: REPO_ROOT,
        loader: "ts",
      },
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      plugins: [
        {
          name: "react-test-stub",
          setup(build) {
            build.onResolve({ filter: /^react(-dom)?(\/.*)?$/ }, (args) => ({
              path: args.path,
              namespace: "react-stub",
            }));
            build.onLoad({ filter: /.*/, namespace: "react-stub" }, () => ({
              contents: `
                const noop = () => {};
                export const Fragment = Symbol("Fragment");
                export const useEffect = noop;
                export const useLayoutEffect = noop;
                export const useSyncExternalStore = (_sub, getSnap) => getSnap();
                export const useState = (v) => [typeof v === "function" ? v() : v, noop];
                export const useRef = (v) => ({ current: v });
                export const useMemo = (fn) => fn();
                export const useCallback = (fn) => fn;
                export const useId = () => "test-id";
                export const createContext = (v) => ({ Provider: noop, Consumer: noop, _currentValue: v });
                export const useContext = () => undefined;
                export const forwardRef = (fn) => fn;
                export const lazy = () => () => null;
                export const Suspense = ({ children }) => children;
                export const memo = (c) => c;
                export const createPortal = (el) => el;
                export const createElement = () => null;
                export const cloneElement = () => null;
                export const jsx = () => null;
                export const jsxs = () => null;
                export default { Fragment, createElement, memo, forwardRef };
              `,
              loader: "js",
            }));
          },
        },
      ],
    });
    return (await import(pathToFileURL(outFile).href)) as {
      resolvePeerAvatarId: typeof import("../src/components/ui/ProfileAvatar")["resolvePeerAvatarId"];
      encodeCustomAvatar: typeof import("../src/components/ui/avatar/customAvatarSchema")["encodeCustomAvatar"];
      presetToStartingRecipe: typeof import("../src/components/ui/avatar/customAvatarSchema")["presetToStartingRecipe"];
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("resolvePeerAvatarId resolves custom c1-... recipes via peerAvatars and explicit fallback while scoping localAvatarId", async () => {
  const { resolvePeerAvatarId, encodeCustomAvatar, presetToStartingRecipe } =
    await loadBundledAvatarResolver();

  const mayaCustom = encodeCustomAvatar(presetToStartingRecipe("luna"));
  const kaiCustom = encodeCustomAvatar(presetToStartingRecipe("kai"));
  const localCustom = encodeCustomAvatar(presetToStartingRecipe("nova"));

  assert.equal(mayaCustom.startsWith("c1-"), true);
  assert.equal(kaiCustom.startsWith("c1-"), true);
  assert.equal(localCustom.startsWith("c1-"), true);

  const peerAvatars = {
    Maya: mayaCustom,
  };

  // Exact and case-insensitive peer lookup returns custom c1-... recipe
  assert.equal(resolvePeerAvatarId("Maya", "Omar", localCustom, peerAvatars), mayaCustom);
  assert.equal(resolvePeerAvatarId("maya", "Omar", localCustom, peerAvatars), mayaCustom);
  assert.equal(resolvePeerAvatarId("MAYA", "Omar", localCustom, peerAvatars), mayaCustom);

  // Explicit peer avatar fallback is used when peerAvatars lacks an entry
  assert.equal(
    resolvePeerAvatarId("Kai", "Omar", localCustom, peerAvatars, kaiCustom),
    kaiCustom,
  );
  // peerAvatars takes precedence over stale/different explicit fallback
  assert.equal(
    resolvePeerAvatarId("maya", "Omar", localCustom, peerAvatars, kaiCustom),
    mayaCustom,
  );

  // localAvatarId remains scoped strictly to localUsername and never leaks onto peers
  assert.equal(resolvePeerAvatarId("Omar", "omar", localCustom, peerAvatars), localCustom);
  assert.notEqual(resolvePeerAvatarId("Stranger", "Omar", localCustom, peerAvatars), localCustom);
  assert.notEqual(
    resolvePeerAvatarId("Stranger", "Omar", localCustom, peerAvatars, "invalid-avatar"),
    localCustom,
  );
});

test("parseChatTokens handles ||spoiler|| segments without breaking URLs or unclosed pipes", async () => {
  setupMockLocalStorage();
  const { chat } = await loadBundledChatModules();

  const toks = chat.parseChatTokens("Watch out ||he dies at 12:34|| lol");
  assert.deepEqual(toks, [
    { type: "text", value: "Watch out " },
    { type: "spoiler", value: "he dies at 12:34" },
    { type: "text", value: " lol" },
  ]);

  // Unclosed || stays plain text
  assert.deepEqual(chat.parseChatTokens("oops ||not closed"), [
    { type: "text", value: "oops ||not closed" },
  ]);

  // URLs remain intact
  assert.deepEqual(chat.parseChatTokens("see https://example.com/a||b"), [
    { type: "text", value: "see " },
    { type: "url", href: "https://example.com/a||b", label: "https://example.com/a||b" },
  ]);
});

test("Unified Party Lounge integrates Room Code pill, Viewers strip, Timing & Sync, and solo auto-handoff", () => {
  const viewersSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/PartyViewersStrip.tsx"),
    "utf8",
  );
  assert.match(viewersSrc, /MAX_INLINE_VIEWERS\s*=\s*4/);
  assert.match(viewersSrc, /watchingOnlyMembers\s*=\s*memberEntries\.filter\(\(m\)\s*=>\s*!m\.meta\.peerInVoice\)/);
  assert.match(viewersSrc, /onToggleReady=\{toggleReadyStatus\}/);
  assert.match(viewersSrc, /MemberActionMenuPortal/);

  const chatSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ChatSidebar.tsx"),
    "utf8",
  );
  assert.match(chatSrc, /<PartyViewersStrip\s*\/>/);
  assert.match(chatSrc, /Copy room code/);
  assert.match(chatSrc, /Timing &amp; Sync|Timing & Sync|room\.timingAndSync/);
  assert.match(chatSrc, /Leave Watch Party|room\.leaveRoom/);

  const watchSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/WatchRoom.tsx"),
    "utf8",
  );
  assert.match(watchSrc, /prevRoomCodeRef/);
  assert.match(watchSrc, /popover\.value\.tab === "room" && !roomCode/);
  assert.match(watchSrc, /onLeaveRoom=\{handleLeavePartyFromLounge\}/);
});

test("Chat messages support fast right-click edit/delete, ownership guards, and Party Lounge context-menu suppression", async () => {
  setupMockLocalStorage();
  const { chatStore } = await loadBundledChatModules();
  const store = chatStore.useChatStore;
  store.getState().clearChat();

  store.getState().appendLocalMessage({
    id: "m_self",
    sender: "Alice",
    avatarId: "1",
    text: "hello",
  });
  store.getState().receiveRemoteMessage({
    id: "m_peer",
    sender: "Bob",
    avatarId: "2",
    text: "yo",
    via: "p2p",
  });

  store.getState().setEditingMsgId("m_self");
  store.getState().setReplyToId("m_self");

  // Stranger cannot delete Alice's message or Bob's message as wrong sender
  assert.equal(
    store.getState().applyMessageDelete("m_peer", "Mallory", { isSelf: false }),
    false,
  );
  assert.equal(
    store.getState().applyMessageDelete("m_peer", "Alice", { isSelf: true }),
    false,
  );

  // Self delete removes message and clears stale editing/reply state
  assert.equal(
    store.getState().applyMessageDelete("m_self", "Alice", { isSelf: true }),
    true,
  );
  assert.equal(store.getState().editingMsgId, null);
  assert.equal(store.getState().replyToId, null);
  assert.equal(store.getState().messages.some((m) => m.id === "m_self"), false);

  // Remote owner delete removes peer's message
  assert.equal(
    store.getState().applyMessageDelete("m_peer", "Bob", { isSelf: false }),
    true,
  );
  assert.equal(store.getState().messages.length, 0);

  // UI wiring: ChatSidebar blocks player context menu on the lounge and exposes message ContextMenu + Delete
  const chatSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/ChatSidebar.tsx"), "utf8");
  assert.equal(chatSrc.includes("onContextMenu={(e) => {"), true);
  assert.equal(chatSrc.includes("Delete Message"), true);
  assert.equal(chatSrc.includes("Edit Message"), true);
  assert.equal(chatSrc.includes("sendPartyChatDelete"), true);

  const watchSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/WatchRoom.tsx"), "utf8");
  assert.equal(watchSrc.includes("onSyncChatDelete"), true);
});

test("Chat reactions use hover-triggered Liquid Glass pill, corner-hugged bubble badge, top ContextMenu strip, and customizable slots", async () => {
  setupMockLocalStorage();
  const { appStore } = await loadBundledChatModules();
  const app = appStore.useAppStore;
  app.getState().resetChatQuickReactions();
  assert.deepEqual(app.getState().chatQuickReactions, ["❤️", "😂", "🔥", "😱"]);

  app.getState().setChatQuickReactionAt(1, "🎬");
  app.getState().setChatQuickReactionAt(1, "plain-text"); // rejected
  assert.deepEqual(app.getState().chatQuickReactions, ["❤️", "🎬", "🔥", "😱"]);
  app.getState().resetChatQuickReactions();
  assert.deepEqual(app.getState().chatQuickReactions, ["❤️", "😂", "🔥", "😱"]);

  const chatSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/ChatSidebar.tsx"), "utf8");
  assert.equal(chatSrc.includes("ep-chat-reaction-badge"), true);
  assert.equal(chatSrc.includes("-mt-2.5 mx-2.5"), true);
  assert.equal(chatSrc.includes("max-w-[86%]"), true);
  assert.equal(chatSrc.includes("reactionPopoverPresence"), true);
  assert.equal(chatSrc.includes('type: "reactions"'), true);

  const ctxSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ui/ContextMenu.tsx"),
    "utf8",
  );
  assert.equal(ctxSrc.includes('entry.type === "reactions"'), true);
});

test("Message editing skips 'edited' marker on unchanged text and enforces 5-minute edit window", async () => {
  setupMockLocalStorage();
  const { appStore, chatStore, chat } = await loadBundledChatModules();
  const store = chatStore.useChatStore;
  store.getState().clearChat();
  appStore.useAppStore.setState({ roomCode: "482917", username: "Alice" });

  const sentAt = 1_000_000;
  store.getState().appendLocalMessage({
    id: "m_edit",
    sender: "Alice",
    avatarId: "1",
    text: "hello world",
    timestampMs: sentAt,
  });

  // Unchanged text via store returns false and does not stamp editedAtMs
  assert.equal(
    store.getState().applyMessageEdit("m_edit", "Alice", "hello world", {
      isSelf: true,
      editedAtMs: sentAt + 10_000,
    }),
    false,
  );
  assert.equal(store.getState().messages[0].editedAtMs, null);

  // Unchanged text via sendPartyChatEdit exits edit mode cleanly without marking edited
  store.getState().setEditingMsgId("m_edit");
  assert.equal(chat.sendPartyChatEdit("m_edit", "  hello world  "), true);
  assert.equal(store.getState().editingMsgId, null);
  assert.equal(store.getState().messages[0].editedAtMs, null);

  // Within 5 minutes: actual edit succeeds and stamps editedAtMs
  assert.equal(
    chatStore.canEditChatMessage(store.getState().messages[0], sentAt + 60_000),
    true,
  );
  assert.equal(
    store.getState().applyMessageEdit("m_edit", "Alice", "hello universe", {
      isSelf: true,
      editedAtMs: sentAt + 60_000,
    }),
    true,
  );
  assert.equal(store.getState().messages[0].text, "hello universe");
  assert.equal(store.getState().messages[0].editedAtMs, sentAt + 60_000);

  // Past 5-minute window: both helper and store reject self edits
  const expiredAt = sentAt + chatStore.CHAT_EDIT_WINDOW_MS + 1;
  assert.equal(chatStore.canEditChatMessage(store.getState().messages[0], expiredAt), false);
  assert.equal(
    store.getState().applyMessageEdit("m_edit", "Alice", "too late", {
      isSelf: true,
      editedAtMs: expiredAt,
    }),
    false,
  );
  assert.equal(store.getState().messages[0].text, "hello universe");
});

test("receiveRemoteImageData ignores colliding IDs on self-sent images and leaveRoom clears timers", async () => {
  setupMockLocalStorage();
  const { chatStore, appStore } = await loadBundledChatModules();
  const store = chatStore.useChatStore;
  store.getState().clearChat();

  store.getState().appendLocalImageMessage({
    id: "selfImg1",
    sender: "Alice",
    avatarId: "alice",
    caption: "local",
    width: 640,
    height: 360,
    byteLen: 1000,
    spoiler: false,
    objectUrl: "blob:local-original",
    retention: "session",
  });

  // Remote image packet with colliding ID must not overwrite self image
  store.getState().receiveRemoteImageData("selfImg1", "blob:remote-hijack", "session");
  const selfMsg = store.getState().messages.find((m) => m.id === "selfImg1");
  assert.equal(selfMsg?.image?.objectUrl, "blob:local-original");

  appStore.useAppStore.getState().enterRoom("123456");
  appStore.useAppStore.getState().leaveRoom();
  assert.equal(store.getState().messages.length, 0);
});

test("useChatStore hydrates persisted history, sets session divider on first live message, prepends older pages, and clears room history", async () => {
  setupMockLocalStorage();
  const { chatStore } = await loadBundledChatModules();
  const store = chatStore.useChatStore;
  store.getState().clearChat();

  const roomId = "wss://sync.epilod.app::482915::0";
  store.getState().hydrateRoomHistory(
    roomId,
    [
      {
        id: "hist2",
        kind: "message",
        sender: "Maya",
        avatarId: "maya",
        text: "Earlier 2",
        replyToId: null,
        isSelf: false,
        timestampMs: 2000,
        editedAtMs: null,
        reactions: {},
        via: "syncplay",
      },
    ],
    true,
  );

  assert.equal(store.getState().messages.length, 1);
  assert.equal(store.getState().hasMoreHistory, true);
  assert.equal(store.getState().sessionDividerBeforeId, null);

  // First live message sets the session divider
  store.getState().appendLocalMessage({
    id: "live1",
    sender: "Alice",
    avatarId: "alice",
    text: "Back for Ep 2!",
    timestampMs: 5000,
  });
  assert.equal(store.getState().sessionDividerBeforeId, "live1");

  // Prepending older history deduplicates and preserves order
  store.getState().prependOlderHistory(
    roomId,
    [
      {
        id: "hist1",
        kind: "message",
        sender: "Alice",
        avatarId: "alice",
        text: "Earlier 1",
        replyToId: null,
        isSelf: true,
        timestampMs: 1000,
        editedAtMs: null,
        reactions: {},
        via: "local",
      },
      {
        id: "hist2",
        kind: "message",
        sender: "Maya",
        avatarId: "maya",
        text: "Duplicate should be skipped",
        replyToId: null,
        isSelf: false,
        timestampMs: 2000,
        editedAtMs: null,
        reactions: {},
        via: "syncplay",
      },
    ],
    false,
  );

  assert.deepEqual(
    store.getState().messages.map((m) => m.id),
    ["hist1", "hist2", "live1"],
  );
  assert.equal(store.getState().hasMoreHistory, false);

  // Clearing loaded history removes persisted messages while keeping live session messages
  store.getState().clearLoadedHistory(roomId);
  assert.deepEqual(
    store.getState().messages.map((m) => m.id),
    ["live1"],
  );
  assert.equal(store.getState().sessionDividerBeforeId, null);
});

test("chat image cache populates on base64ToObjectUrl, cleans up on unregister, CSP permits blob/posters, and lightbox has Save button", async () => {
  setupMockLocalStorage();
  const { chatImages } = await loadBundledChatModules();

  const b64 = Buffer.from([82, 73, 70, 70, 0, 0, 0, 0]).toString("base64");
  const { objectUrl, byteLen } = chatImages.base64ToObjectUrl(b64, "image/webp");
  assert.equal(byteLen, 8);
  const cached = chatImages.getCachedChatImageBytes(objectUrl);
  assert.ok(cached);
  assert.equal(cached.mime, "image/webp");
  assert.equal(cached.bytes.length, 8);

  chatImages.unregisterChatImageObjectUrl(objectUrl);
  assert.equal(chatImages.getCachedChatImageBytes(objectUrl), undefined);
  URL.revokeObjectURL(objectUrl);

  const tauriConf = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "src-tauri/tauri.conf.json"), "utf8"),
  ) as { app?: { security?: { csp?: string } } };
  const csp = tauriConf.app?.security?.csp ?? "";
  assert.match(csp, /connect-src[^;]*\bblob:/);
  assert.match(csp, /connect-src[^;]*\bdata:/);
  assert.match(csp, /img-src[^;]*https:\/\/static\.tvmaze\.com/);

  const chatSidebarSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ChatSidebar.tsx"),
    "utf8",
  );
  assert.match(chatSidebarSrc, /aria-label=(?:"Download image"|\{[^}]*"Download image"[^}]*\})/);
  assert.match(chatSidebarSrc, /handleSaveChatImage\(lightboxPresence\.value\.objectUrl\)/);
});

test("Phase 4 (4.1-4.12): idempotent message delivery, delete/edit/reaction race safety, and midnight/RTL grouping", async () => {
  setupMockLocalStorage();
  const { appStore, chatStore, chat } = await loadBundledChatModules();
  const store = chatStore.useChatStore;
  store.getState().clearChat();
  appStore.useAppStore.setState({ roomCode: "482917", username: "Alice" });

  const baseNow = new Date(2026, 11, 12, 12, 0, 0).getTime();
  // 1. Idempotent append/receive for same message ID
  store.getState().appendLocalMessage({
    id: "dup-1",
    sender: "Alice",
    avatarId: "1",
    text: "مرحبا بكم",
    timestampMs: baseNow,
  });
  store.getState().receiveRemoteMessage({
    id: "dup-1",
    sender: "Alice",
    avatarId: "1",
    text: "مرحبا بكم",
    timestampMs: baseNow,
    isSelf: true,
  });
  assert.equal(store.getState().messages.filter((m) => m.id === "dup-1").length, 1);

  // 2. Delete wins over late edit/reaction race
  assert.equal(store.getState().applyMessageDelete("dup-1", "Alice", { isSelf: true }), true);
  assert.equal(
    store.getState().applyMessageEdit("dup-1", "Alice", "late edit", {
      isSelf: true,
      editedAtMs: baseNow + 5000,
    }),
    false,
  );
  assert.equal(store.getState().messages.filter((m) => m.id === "dup-1").length, 0);

  // 3. Midnight day divider labels (Today / Yesterday / older) & RTL token parsing
  assert.equal(chat.formatChatDayLabel(baseNow, baseNow), "Today");
  assert.equal(chat.formatChatDayLabel(baseNow - 24 * 3600_000, baseNow), "Yesterday");
  const olderLabel = chat.formatChatDayLabel(baseNow - 5 * 24 * 3600_000, baseNow);
  assert.notEqual(olderLabel, "Today");
  assert.notEqual(olderLabel, "Yesterday");

  const rtlTokens = chat.parseChatTokens("السلام عليكم @Bob 12:34");
  assert.equal(rtlTokens.some((t: { type: string }) => t.type === "mention"), true);
  assert.equal(rtlTokens.some((t: { type: string }) => t.type === "timestamp"), true);

  // DEF-024: remote peer chatEdit beyond 5-minute CHAT_EDIT_WINDOW_MS must be rejected
  store.getState().receiveRemoteMessage({
    id: "remote-old-1",
    sender: "Bob",
    avatarId: "1",
    text: "original",
    timestampMs: baseNow,
    isSelf: false,
  });
  assert.equal(
    store.getState().applyMessageEdit("remote-old-1", "Bob", "too late", {
      isSelf: false,
      editedAtMs: baseNow + 6 * 60_000,
    }),
    false,
  );
  assert.equal(
    store.getState().messages.find((m) => m.id === "remote-old-1")?.text,
    "original",
  );
});

test("Chat UX fixes: partyTabActive unread/peeks, voice note notifications, Unicode mentions, reply previews, and UI invariants", async () => {
  setupMockLocalStorage();
  const { chat, chatStore } = await loadBundledChatModules();
  const store = chatStore.useChatStore;
  store.getState().clearChat();

  // When sidebar is open on Friends tab (chatOpen=true, partyTabActive=false),
  // incoming party messages still increment unreadCount, set unreadSinceId, and push peeks.
  store.getState().setChatOpen(true);
  store.getState().setPartyTabActive(false);
  store.getState().receiveRemoteMessage(
    {
      id: "m_friends_tab",
      sender: "Maya",
      avatarId: "maya",
      text: "يلا نبدأ @أحمد!",
      via: "p2p",
      timestampMs: 1000,
    },
    { allowPeek: true, localUsername: "أحمد" },
  );
  let snap = store.getState();
  assert.equal(snap.unreadCount, 1);
  assert.equal(snap.unreadSinceId, "m_friends_tab");
  assert.equal(snap.peeks.length, 1);
  assert.equal(snap.peeks[0]?.isMention, true);

  // Incoming voice note also notifies when Party tab is not visible
  store.getState().appendVoiceNoteMessage(
    {
      id: "vn_remote_1",
      sender: "Maya",
      avatarId: "maya",
      durationMs: 4200,
      dataB64: "AAAA",
      waveform: [30, 50, 70],
      isSelf: false,
      via: "p2p",
      timestampMs: 2000,
    },
    { allowPeek: true },
  );
  snap = store.getState();
  assert.equal(snap.unreadCount, 2);
  assert.equal(snap.peeks.length, 2);
  assert.equal(snap.peeks[1]?.id, "vn_remote_1");

  // Switching back to Party tab clears unreadCount and peeks while preserving unreadSinceId
  store.getState().setPartyTabActive(true);
  snap = store.getState();
  assert.equal(snap.unreadCount, 0);
  assert.equal(snap.peeks.length, 0);
  assert.equal(snap.unreadSinceId, "m_friends_tab");

  // Unicode/Arabic mentions work accurately without substring false positives
  const arTokens = chat.parseChatTokens("أهلاً @أحمد، جاهز؟");
  assert.equal(arTokens.some((t) => t.type === "mention" && t.username === "أحمد"), true);
  assert.equal(chat.textMentionsUsername("أهلاً @أحمد، جاهز؟", "أحمد"), true);
  assert.equal(chat.textMentionsUsername("مش @أحمدي", "أحمد"), false);

  // Reply previews never return empty for voice notes, captionless photos, or polls
  const vnPreview = chat.formatChatReplyPreview(
    { text: "", voiceNote: { id: "v1", durationMs: 5000, dataB64: "AA", waveform: [] } },
    false,
  );
  assert.match(vnPreview, /Voice note/i);
  const imgPreview = chat.formatChatReplyPreview(
    {
      text: "",
      image: {
        id: "i1",
        width: 100,
        height: 100,
        byteLen: 500,
        spoiler: false,
        revealed: true,
        status: "ready",
        objectUrl: null,
        receivedAtMs: 0,
        expiresAtMs: null,
      },
    },
    false,
  );
  assert.match(imgPreview, /Photo/i);
  const pollPreview = chat.formatChatReplyPreview(
    {
      text: "",
      pollResult: {
        id: "p1",
        question: "Next?",
        options: ["A", "B"],
        addedBy: {},
        creator: "Maya",
        votes: {},
        totalVotes: 0,
        endedAtMs: 0,
      },
    },
    false,
  );
  assert.match(pollPreview, /Next\?/);

  // Source invariants across chat components
  const vnBubbleSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ui/RoomVoiceNoteBubble.tsx"),
    "utf8",
  );
  assert.equal(vnBubbleSrc.includes("ep-chat-bubble-out"), false);
  assert.equal(vnBubbleSrc.includes("ep-chat-bubble-in"), false);

  const pollCardSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ui/PollCardSurface.tsx"),
    "utf8",
  );
  assert.equal(pollCardSrc.includes("hideParticipants"), true);
  assert.equal(pollCardSrc.includes("rtl:space-x-reverse"), true);

  const chatSidebarSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ChatSidebar.tsx"),
    "utf8",
  );
  assert.equal(chatSidebarSrc.includes("searchChatHistory"), true);
  assert.equal(chatSidebarSrc.includes("pendingDelete"), true);
  assert.equal(chatSidebarSrc.includes("editDraft"), true);
  assert.equal(chatSidebarSrc.includes("externalLinkConfirm"), true);
  assert.equal(chatSidebarSrc.includes("sendPartyChatVoiceNote"), true);

  const friendsSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/FriendsDrawer.tsx"),
    "utf8",
  );
  assert.equal(friendsSrc.includes("st.labelAr"), true);
  assert.equal(friendsSrc.includes("handleSendPendingImage"), true);

  const dmPeekSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ui/DirectMessagePeekToast.tsx"),
    "utf8",
  );
  assert.equal(dmPeekSrc.includes('rtl:-scale-x-100'), true);
});
