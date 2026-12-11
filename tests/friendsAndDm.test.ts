import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function installLocalStorageMock() {
  const store = new Map<string, string>();
  const mock = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mock,
    configurable: true,
    writable: true,
  });
  return mock;
}

async function loadBundle() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-friends-dm-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      stdin: {
        contents: `
          export * from "./src/lib/presence.ts";
          export * from "./src/lib/dmCrypto.ts";
          export * from "./src/store/useFriendsStore.ts";
          export * from "./src/store/useAppStore.ts";
          export * from "./src/store/useSyncStore.ts";
        `,
        resolveDir: REPO_ROOT,
        loader: "ts",
      },
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      logLevel: "silent",
    });
    return (await import(`${pathToFileURL(outFile).href}?t=${Date.now()}-${Math.random()}`)) as {
      encodeFriendCode: typeof import("../src/lib/presence").encodeFriendCode;
      decodeFriendCode: typeof import("../src/lib/presence").decodeFriendCode;
      normalizeFriendHandle: typeof import("../src/lib/presence").normalizeFriendHandle;
      getOrCreateWatcherIdentity: typeof import("../src/lib/presence").getOrCreateWatcherIdentity;
      rotateFriendTag: typeof import("../src/lib/presence").rotateFriendTag;
      isValidFriendTag: typeof import("../src/lib/presence").isValidFriendTag;
      resolvePresenceEndpoint: typeof import("../src/lib/presence").resolvePresenceEndpoint;
      useFriendsStore: typeof import("../src/store/useFriendsStore").useFriendsStore;
      useAppStore: typeof import("../src/store/useAppStore").useAppStore;
      useSyncStore: typeof import("../src/store/useSyncStore").useSyncStore;
      computeSafetyNumber: typeof import("../src/lib/dmCrypto").computeSafetyNumber;
      derivePairAesKey: typeof import("../src/lib/dmCrypto").derivePairAesKey;
      encryptDmText: typeof import("../src/lib/dmCrypto").encryptDmText;
      decryptDmText: typeof import("../src/lib/dmCrypto").decryptDmText;
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("Friend Code Crockford Base32 encoding, typo tolerance, deep-link parsing, and rotation", async () => {
  installLocalStorageMock();
  const mod = await loadBundle();

  const wid = "w_0123456789abcdef01234567";
  const tag = "a9b8c7";
  const code = mod.encodeFriendCode(wid, tag);
  assert.match(code, /^EP-[0-9A-Z]{4}(?:-[0-9A-Z]{4}){5}$/);
  assert.equal(
    mod.resolvePresenceEndpoint("syncplay.pl:8999"),
    "wss://epilod-sync.ahmednazief.workers.dev",
  );
  assert.equal(
    mod.resolvePresenceEndpoint("wss://custom.example.com"),
    "wss://custom.example.com",
  );

  assert.deepEqual(mod.decodeFriendCode(code), { watcherId: wid, friendTag: tag });

  // Case-insensitive + O/I/L Crockford normalization + deep-link wrapper + spaces
  const mangled = `  epilod://friend/${code.toLowerCase().replace(/0/g, "o").replace(/1/g, "l")}  `;
  assert.deepEqual(mod.decodeFriendCode(mangled), { watcherId: wid, friendTag: tag });

  assert.equal(mod.decodeFriendCode("EP-1234"), null);
  assert.equal(mod.decodeFriendCode("EP-UUUU-UUUU-UUUU-UUUU-UUUU-UUUU"), null);
  assert.equal(mod.decodeFriendCode(""), null);

  // Rotating friend tag changes only the tag while keeping watcherId & inviteCap intact
  const initial = mod.getOrCreateWatcherIdentity();
  assert.equal(mod.isValidFriendTag(initial.friendTag), true);
  const oldCode = mod.encodeFriendCode(initial.watcherId, initial.friendTag);
  const rotated = await mod.rotateFriendTag();
  assert.equal(rotated.watcherId, initial.watcherId);
  assert.equal(rotated.inviteCap, initial.inviteCap);
  assert.notEqual(rotated.friendTag, initial.friendTag);
  assert.notEqual(mod.encodeFriendCode(rotated.watcherId, rotated.friendTag), oldCode);

  // Human-friendly Name#1234 handle normalization
  assert.equal(mod.normalizeFriendHandle("Ahmed#4821"), "ahmed#4821");
  assert.equal(mod.normalizeFriendHandle("  epilod://add/Ahmed Ali # 4821 "), "ahmed ali#4821");
  assert.equal(mod.normalizeFriendHandle("Ahmed#12"), null);
  assert.equal(mod.normalizeFriendHandle("#4821"), null);
  assert.equal(mod.normalizeFriendHandle(""), null);
});

test("useFriendsStore reconciles ready payload, tracks unread/requests/live presence, and clears cleanly on removal", async () => {
  const storage = installLocalStorageMock();
  const mod = await loadBundle();
  const store = mod.useFriendsStore;

  const friendA = "w_111122223333444455556666";
  const strangerReq = "w_999988887777666655554444";

  // Hydrate initial server ready state with 1 friend, 1 request, and 1 queued offline DM
  store.getState().handlePresenceReady({
    serverTimeMs: Date.now(),
    friends: [
      {
        watcherId: friendA,
        username: "Mina",
        avatarId: "maya",
        online: true,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: 1000,
      },
    ],
    requests: [
      {
        fromWatcherId: strangerReq,
        fromUsername: "Omar",
        fromAvatarId: "omar",
        sentAt: 2000,
      },
    ],
    blocked: [
      {
        watcherId: "w_777777777777777777777777",
        username: "BlockedSpam",
        blockedAt: 2500,
      },
    ],
    inbox: [
      {
        seq: 7,
        msgId: "off-1",
        fromWatcherId: friendA,
        fromUsername: "Mina",
        fromAvatarId: "maya",
        text: "You around to watch?",
        kind: "text",
        sentAt: 3000,
      },
    ],
  });

  assert.equal(store.getState().friends.length, 1);
  assert.equal(store.getState().blockedUsers.length, 1);
  assert.equal(store.getState().blockedUsers[0]?.username, "BlockedSpam");
  assert.equal(store.getState().friends[0]?.unreadCount, 1);
  assert.equal(store.getState().friends[0]?.lastMessagePreview, "You around to watch?");
  assert.equal(store.getState().incomingRequests.length, 1);
  assert.equal(store.getState().threadsByPeer[friendA]?.messages.length, 1);

  // Cache persisted to ep.friendsCache.v1 without storing message contents
  const cachedJson = storage.getItem("ep.friendsCache.v1");
  assert.ok(cachedJson && cachedJson.includes("Mina"));

  // Push presence update + live DM
  store.getState().handlePresenceEvent({
    type: "friendPresence",
    watcherId: friendA,
    username: "Mina",
    avatarId: "maya",
    online: true,
    inRoom: true,
    mediaLabel: "Severance S02E01",
    lastSeenAt: 4000,
  });
  assert.equal(store.getState().friends[0]?.inRoom, true);
  assert.equal(store.getState().friends[0]?.mediaLabel, "Severance S02E01");

  store.getState().handlePresenceEvent({
    type: "directMessage",
    msgId: "live-1",
    fromWatcherId: friendA,
    fromUsername: "Mina",
    fromAvatarId: "maya",
    text: "Starting now!",
    kind: "text",
    sentAt: 4100,
  });
  assert.equal(store.getState().friends[0]?.unreadCount, 2);
  assert.ok(store.getState().activeDmPeek?.fromWatcherId === friendA);

  // Opening drawer to that friend resets unread & clears peek
  store.getState().openDrawer(friendA);
  assert.equal(store.getState().friends[0]?.unreadCount, 0);
  assert.equal(store.getState().activeDmPeek, null);
  assert.equal(store.getState().activeChatPeerId, friendA);

  // Deduplication rejects repeated msgId
  store.getState().handlePresenceEvent({
    type: "directMessage",
    msgId: "live-1",
    fromWatcherId: friendA,
    fromUsername: "Mina",
    fromAvatarId: "maya",
    text: "Starting now!",
    kind: "text",
    sentAt: 4100,
  });
  assert.equal(store.getState().threadsByPeer[friendA]?.messages.length, 2);

  // Incoming dmEdit & dmDelete mutate peer's messages cleanly and sync preview
  store.getState().handlePresenceEvent({
    type: "dmEdit",
    fromWatcherId: friendA,
    msgId: "live-1",
    text: "Starting right now!",
    editedAtMs: 4200,
  });
  assert.equal(store.getState().threadsByPeer[friendA]?.messages[1]?.text, "Starting right now!");
  assert.equal(store.getState().friends[0]?.lastMessagePreview, "Starting right now!");

  store.getState().handlePresenceEvent({
    type: "dmDelete",
    fromWatcherId: friendA,
    msgId: "live-1",
  });
  assert.equal(store.getState().threadsByPeer[friendA]?.messages.length, 1);
  assert.equal(store.getState().friends[0]?.lastMessagePreview, "You around to watch?");

  // Outgoing editDirectMessage & deleteDirectMessage mutate own message cleanly
  store.setState((s) => ({
    threadsByPeer: {
      ...s.threadsByPeer,
      [friendA]: {
        loaded: true,
        hasMore: false,
        loadingMore: false,
        messages: [
          ...s.threadsByPeer[friendA].messages,
          {
            id: "self-1",
            sender: "Ahmed",
            avatarId: "leo",
            text: "Wait 1 min",
            isSelf: true,
            timestampMs: 4500,
            reactions: {},
            kind: "text",
            delivery: "delivered",
          },
        ],
      },
    },
  }));
  assert.equal(store.getState().editDirectMessage(friendA, "self-1", "Wait 2 mins"), true);
  assert.equal(store.getState().threadsByPeer[friendA]?.messages[1]?.text, "Wait 2 mins");
  assert.equal(store.getState().friends[0]?.lastMessagePreview, "Wait 2 mins");
  assert.equal(store.getState().deleteDirectMessage(friendA, "self-1"), true);
  assert.equal(store.getState().threadsByPeer[friendA]?.messages.length, 1);
  assert.equal(store.getState().friends[0]?.lastMessagePreview, "You around to watch?");

  // Incoming friend request event pushes request & peek
  store.getState().closeDrawer();
  store.getState().handlePresenceEvent({
    type: "friendRequest",
    fromWatcherId: "w_abcdef0123456789abcdef01",
    fromUsername: "Salma",
    fromAvatarId: "luna",
    sentAt: 5000,
  });
  assert.equal(store.getState().incomingRequests.length, 2);
  assert.equal(store.getState().activeDmPeek?.kind, "friendRequest");

  // friendRemoved marks peer in removedPeerIds while keeping active chat readable
  store.getState().openDrawer(friendA);
  store.getState().handlePresenceEvent({
    type: "friendRemoved",
    watcherId: friendA,
  });
  assert.equal(store.getState().friends.length, 0);
  assert.equal(store.getState().removedPeerIds[friendA], true);
  assert.equal(store.getState().activeChatPeerId, friendA);

  // myHandle syncs from ready & handleUpdated and rejects self-add
  store.getState().handlePresenceReady({
    serverTimeMs: 6000,
    myHandle: "Ahmed#4821",
    friends: [],
    requests: [],
    inbox: [],
  });
  assert.equal(store.getState().myHandle, "Ahmed#4821");
  store.getState().handlePresenceEvent({ type: "handleUpdated", handle: "Ahmed#9012" });
  assert.equal(store.getState().myHandle, "Ahmed#9012");
  const selfRes = await store.getState().sendFriendRequest({ code: "ahmed # 9012" });
  assert.equal(selfRes.ok, false);
  assert.equal(selfRes.reason, "cannotAddSelf");

  // Incoming dmKnock triggers knock peek and firstUnreadMsgId tracks earliest unread
  store.getState().handlePresenceEvent({
    type: "friendAccepted",
    friend: {
      watcherId: friendA,
      username: "Mina",
      avatarId: "maya",
      online: true,
      inRoom: true,
      mediaLabel: "Severance",
      lastSeenAt: 6100,
    },
  });
  store.getState().closeDrawer();
  store.getState().handlePresenceEvent({
    type: "directMessage",
    msgId: "burst-1",
    fromWatcherId: friendA,
    fromUsername: "Mina",
    fromAvatarId: "maya",
    text: "First burst message",
    kind: "text",
    sentAt: 6200,
  });
  store.getState().handlePresenceEvent({
    type: "directMessage",
    msgId: "burst-2",
    fromWatcherId: friendA,
    fromUsername: "Mina",
    fromAvatarId: "maya",
    text: "Second burst message",
    kind: "text",
    sentAt: 6250,
  });
  assert.equal(store.getState().firstUnreadMsgIdByPeer[friendA], "burst-1");
  assert.equal(store.getState().activeDmPeek?.id, `dm-peer-${friendA}`);
  assert.equal(store.getState().activeDmPeek?.preview, "Second burst message");

  store.getState().handlePresenceEvent({
    type: "dmKnock",
    fromWatcherId: friendA,
    fromUsername: "Mina",
    fromAvatarId: "maya",
    sentAt: 6300,
  });
  assert.equal(store.getState().activeDmPeek?.kind, "knock");

  store.getState().setPresencePrivacy("invisible");
  assert.equal(store.getState().presencePrivacy, "invisible");
  assert.equal(storage.getItem("ep.presencePrivacy.v1"), "invisible");
  store.getState().setQuietWhilePlaying(true);
  assert.equal(store.getState().quietWhilePlaying, true);
});

test("useFriendsStore handles offline status reset, respondFriendRequest retry retention, and failed DM invite marking", async () => {
  installLocalStorageMock();
  const mod = await loadBundle();
  const store = mod.useFriendsStore;

  const friendA = "w_111122223333444455556666";
  const requesterB = "w_222233334444555566667777";

  store.getState().handlePresenceReady({
    serverTimeMs: 10_000,
    friends: [
      {
        watcherId: friendA,
        username: "Mina",
        avatarId: "maya",
        online: true,
        inRoom: true,
        mediaLabel: "Inception",
        lastSeenAt: 9_500,
      },
    ],
    requests: [
      {
        fromWatcherId: requesterB,
        fromUsername: "Omar",
        fromAvatarId: "omar",
        sentAt: 9_800,
      },
    ],
    inbox: [],
  });
  assert.equal(store.getState().presenceConnectionState, "connected");
  assert.equal(store.getState().friends[0]?.online, true);

  // Presence drops offline -> stale online/inRoom cleared while friend and lastSeenAt remain cached
  store.getState().setPresenceConnectionState("offline");
  assert.equal(store.getState().presenceConnectionState, "offline");
  assert.equal(store.getState().friends.length, 1);
  assert.equal(store.getState().friends[0]?.online, false);
  assert.equal(store.getState().friends[0]?.inRoom, false);
  assert.equal(store.getState().friends[0]?.typingAt, null);
  assert.equal(store.getState().friends[0]?.lastSeenAt, 9_500);

  // Mock desktop Tauri invoke to simulate friendsFull / error vs success in respondFriendRequest
  const prevWindow = (globalThis as Record<string, unknown>).window;
  let mockRpcOutcome: Record<string, unknown> = { ok: false, reason: "friendsFull" };
  (globalThis as Record<string, unknown>).window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string) => {
        if (cmd === "presence_rpc") {
          return mockRpcOutcome;
        }
        return null;
      },
    },
  };

  try {
    // friendsFull or transient error must NOT discard the incoming request
    const fullOk = await store.getState().respondFriendRequest(requesterB, "accept");
    assert.equal(fullOk, false);
    assert.equal(store.getState().incomingRequests.length, 1);

    mockRpcOutcome = { ok: false, reason: "error" };
    const errOk = await store.getState().respondFriendRequest(requesterB, "accept");
    assert.equal(errOk, false);
    assert.equal(store.getState().incomingRequests.length, 1);

    // Succeeding removes the incoming request and adds the friend
    mockRpcOutcome = {
      ok: true,
      action: "accept",
      friend: {
        watcherId: requesterB,
        username: "Omar",
        avatarId: "omar",
        online: true,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: 10_500,
      },
    };
    const acceptOk = await store.getState().respondFriendRequest(requesterB, "accept");
    assert.equal(acceptOk, true);
    assert.equal(store.getState().incomingRequests.length, 0);
    assert.equal(store.getState().friends.some((f) => f.watcherId === requesterB), true);

    // Failing sendPartyInviteInDm marks the optimistic invite message as delivery: "failed"
    mod.useAppStore.setState({ screen: "room", roomCode: "482917" });
    mod.useSyncStore.setState({
      status: {
        state: "connected",
        endpoint: "sync.epilod.app:443",
        tls: true,
        username: "Ahmed",
      },
    });
    (
      (globalThis as Record<string, unknown>).window as {
        __TAURI_INTERNALS__: { invoke: () => Promise<never> };
      }
    ).__TAURI_INTERNALS__.invoke = async () => {
      throw new Error("Presence channel disconnected");
    };
    const sentOk = await store.getState().sendPartyInviteInDm(friendA);
    assert.equal(sentOk, false);
    const threadMsgs = store.getState().threadsByPeer[friendA]?.messages ?? [];
    const lastMsg = threadMsgs[threadMsgs.length - 1];
    assert.equal(lastMsg?.kind, "partyInvite");
    assert.equal(lastMsg?.delivery, "failed");
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
});

test("NET-01: hasPresenceBootstrapCredentials accepts DPAPI pubkeyHex or legacy secret and rejects missing credentials", async () => {
  const mod = await loadBundle();
  assert.equal(
    mod.hasPresenceBootstrapCredentials({ secret: "", pubkeyHex: "ab".repeat(32) }),
    true,
  );
  assert.equal(
    mod.hasPresenceBootstrapCredentials({ secret: "cd".repeat(32), pubkeyHex: "" }),
    true,
  );
  assert.equal(mod.hasPresenceBootstrapCredentials({ secret: "", pubkeyHex: "" }), false);
  assert.equal(mod.hasPresenceBootstrapCredentials(null), false);
  assert.equal(mod.hasPresenceBootstrapCredentials(undefined), false);

  const appSrc = fs.readFileSync(path.join(REPO_ROOT, "src", "App.tsx"), "utf8");
  assert.match(appSrc, /hasPresenceBootstrapCredentials\(identity\)/);
});

test("Batch 3: clock skew, offline outbox queue/drain, removedPeerIds retention, and firstUnreadMsgId", async () => {
  const mod = await loadBundle();
  const store = mod.useFriendsStore;
  const friendA = "w_111122223333444455556666";

  // Reset relevant fields
  store.setState({
    friends: [],
    threadsByPeer: {},
    removedPeerIds: {},
    firstUnreadMsgIdByPeer: {},
    activeChatPeerId: null,
    drawerOpen: false,
  });

  // 1. handlePresenceReady computes clockOffsetMs relative to Date.now()
  store.getState().handlePresenceReady({
    serverTimeMs: Date.now() + 60_000,
    myHandle: "Ahmed#1111",
    friends: [
      {
        watcherId: friendA,
        username: "Mina",
        avatarId: "mina",
        online: true,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: Date.now(),
      },
    ],
    incomingRequests: [],
    outgoingRequests: [],
    offlineInbox: [],
    mutations: [],
  });
  // Verify clock skew via selfDirectMessageEcho without sentAt
  store.getState().handlePresenceEvent({
    type: "selfDirectMessageEcho",
    targetId: friendA,
    msgId: "skew-1",
    text: "Skew check",
  });
  assert.ok((store.getState().threadsByPeer[friendA]?.messages.at(-1)?.timestampMs ?? 0) >= Date.now() + 55_000);

  // 2. Receiving a DM while closed sets firstUnreadMsgIdByPeer[friendA]
  store.getState().handlePresenceEvent({
    type: "directMessage",
    fromWatcherId: friendA,
    fromUsername: "Mina",
    fromAvatarId: "mina",
    msgId: "unread-1",
    text: "First unread",
    sentAt: Date.now(),
  });
  assert.equal(store.getState().firstUnreadMsgIdByPeer[friendA], "unread-1");

  // 3. Offline send queues into offline outbox with delivery: "sending" (pending drain)
  store.setState({ presenceConnectionState: "offline" });
  const sendOk = await store.getState().sendDirectMessage(friendA, "Queued hello");
  assert.equal(sendOk, true);
  const queuedMsg = store.getState().threadsByPeer[friendA]?.messages.at(-1);
  assert.equal(queuedMsg?.delivery, "sending");
  const outboxRaw = globalThis.localStorage.getItem("ep.dmOutbox.v1") || "[]";
  assert.ok(outboxRaw.includes("Queued hello"));

  // 4. friendRemoved marks peer in removedPeerIds without wiping thread history when chat is open
  store.getState().openDrawer(friendA);
  store.getState().handlePresenceEvent({
    type: "friendRemoved",
    watcherId: friendA,
  });
  assert.equal(store.getState().removedPeerIds[friendA], true);
  assert.ok((store.getState().threadsByPeer[friendA]?.messages.length ?? 0) >= 2);

  // 5. selfDirectMessageEcho & selfDmMutationEcho apply cleanly
  store.getState().handlePresenceEvent({
    type: "selfDirectMessageEcho",
    targetId: friendA,
    msgId: "echo-1",
    text: "From my laptop",
    sentAt: Date.now(),
  });
  assert.equal(store.getState().threadsByPeer[friendA]?.messages.at(-1)?.text, "From my laptop");
  store.getState().handlePresenceEvent({
    type: "selfDmMutationEcho",
    mutationType: "dmEdit",
    targetId: friendA,
    msgId: "echo-1",
    text: "Edited from laptop",
    editedAtMs: Date.now(),
  });
  assert.equal(store.getState().threadsByPeer[friendA]?.messages.at(-1)?.text, "Edited from laptop");
});

test("Batch 4: directMedia, offlineMedia, selfDirectMediaEcho, and movie stickers", async () => {
  const mod = await loadBundle();
  const store = mod.useFriendsStore;
  const friendA = "w_222233334444555566667777";

  store.setState({
    friends: [
      {
        watcherId: friendA,
        username: "Sara",
        avatarId: "mina",
        online: true,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: Date.now(),
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: 0,
        peerReadUpToTs: 0,
        typingAt: null,
      },
    ],
    threadsByPeer: {},
    activeChatPeerId: null,
    drawerOpen: false,
  });

  // 1. Incoming directMedia (ephemeral WebP photo)
  store.getState().handlePresenceEvent({
    type: "directMedia",
    mediaId: "med-photo-1",
    fromWatcherId: friendA,
    fromUsername: "Sara",
    fromAvatarId: "mina",
    kind: "image",
    mime: "image/webp",
    dataB64: "UklGRg==",
    meta: { width: 800, height: 600, spoiler: true },
    sentAt: Date.now(),
  });
  const photoEntry = store.getState().threadsByPeer[friendA]?.messages.at(-1);
  assert.equal(photoEntry?.kind, "image");
  assert.equal(photoEntry?.mediaMeta?.spoiler, true);
  assert.equal(store.getState().friends[0]?.lastMessagePreview, "Sent a photo");

  // 2. selfDirectMediaEcho (voice note from own other device)
  store.getState().handlePresenceEvent({
    type: "selfDirectMediaEcho",
    targetId: friendA,
    mediaId: "med-voice-1",
    kind: "voice",
    mime: "audio/webm;codecs=opus",
    dataB64: "GkXf",
    meta: { durationMs: 4200, waveform: [10, 50, 80] },
    delivery: "delivered",
    sentAt: Date.now(),
  });
  const voiceEntry = store.getState().threadsByPeer[friendA]?.messages.at(-1);
  assert.equal(voiceEntry?.kind, "voice");
  assert.equal(voiceEntry?.isSelf, true);
  assert.equal(voiceEntry?.mediaMeta?.durationMs, 4200);

  // 3. Movie sticker decoded cleanly from incoming text
  store.getState().handlePresenceEvent({
    type: "directMessage",
    fromWatcherId: friendA,
    fromUsername: "Sara",
    msgId: "st-1",
    text: "__EP_DM_STICKER__:popcorn",
    sentAt: Date.now(),
  });
  const stEntry = store.getState().threadsByPeer[friendA]?.messages.at(-1);
  assert.equal(stEntry?.kind, "sticker");
  assert.equal(stEntry?.stickerId, "popcorn");
  assert.match(store.getState().friends[0]?.lastMessagePreview || "", /Popcorn Ready/);
});

test("Batch 6: rename hint, DND/customStatus, and E2EE AES-GCM + Safety Number", async () => {
  const mod = await loadBundle();
  const store = mod.useFriendsStore;
  const friendA = "w_333344445555666677778888";

  store.setState({
    friends: [
      {
        watcherId: friendA,
        username: "Omar",
        avatarId: "omar",
        online: true,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: Date.now(),
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: 0,
        peerReadUpToTs: 0,
        typingAt: null,
      },
    ],
  });

  // 1. Rename hint ("Formerly Omar") & DND/customStatus
  store.getState().handlePresenceEvent({
    type: "friendPresence",
    watcherId: friendA,
    username: "OmarX",
    avatarId: "omar",
    online: true,
    inRoom: false,
    mediaLabel: "",
    availability: "dnd",
    customStatus: "Watching Dune",
    lastSeenAt: Date.now(),
  });
  const updatedFriend = store.getState().friends[0];
  assert.equal(updatedFriend?.username, "OmarX");
  assert.equal(updatedFriend?.formerlyKnownAs, "Omar");
  assert.equal(updatedFriend?.availability, "dnd");
  assert.equal(updatedFriend?.customStatus, "Watching Dune");

  // 2. E2EE AES-GCM & symmetric Safety Number
  const pubA = "aa".repeat(32);
  const pubB = "bb".repeat(32);
  const fp1 = await mod.computeSafetyNumber(pubA, pubB);
  const fp2 = await mod.computeSafetyNumber(pubB, pubA);
  assert.equal(fp1, fp2);
  assert.equal(fp1.split(" ").length, 6);

  const key = await mod.derivePairAesKey(pubA, pubB, "shared-test-secret");
  const encrypted = await mod.encryptDmText(key, "Secret movie link");
  assert.ok(encrypted.startsWith("__EP_E2EE_V1__:"));
  const decrypted = await mod.decryptDmText(key, encrypted);
  assert.equal(decrypted, "Secret movie link");
});

test("Identity & Friend Tag stay immutable across restarts, synchronous startup race, and vault read errors", async () => {
  const storage = installLocalStorageMock();
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const vaultedId = {
    watcherId: "w_abcdef0123456789abcdef01",
    pubkeyHex: "12".repeat(32),
    inviteCap: "34".repeat(16),
    friendTag: "56".repeat(16),
    hasLegacySecret: false,
  };

  try {
    // 1. Existing post-update localStorage (pubkeyHex + 32-hex friendTag, no secret)
    storage.setItem(
      "ep.watcherIdentity.v1",
      JSON.stringify({
        watcherId: vaultedId.watcherId,
        inviteCap: vaultedId.inviteCap,
        friendTag: vaultedId.friendTag,
        pubkeyHex: vaultedId.pubkeyHex,
      }),
    );

    let vaultCalls = 0;
    (globalThis as Record<string, unknown>).window = {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string) => {
          if (cmd === "identity_get_or_create") {
            vaultCalls += 1;
            return vaultedId;
          }
          return null;
        },
      },
    };

    const mod1 = await loadBundle();
    // Synchronous call before initWatcherIdentity() MUST preserve vaulted watcherId & 32-hex friendTag
    const syncId = mod1.getOrCreateWatcherIdentity();
    assert.equal(syncId.watcherId, vaultedId.watcherId);
    assert.equal(syncId.friendTag, vaultedId.friendTag);
    assert.equal(syncId.pubkeyHex, vaultedId.pubkeyHex);

    const asyncId = await mod1.initWatcherIdentity();
    assert.equal(asyncId.watcherId, vaultedId.watcherId);
    assert.equal(asyncId.friendTag, vaultedId.friendTag);
    assert.equal(vaultCalls, 0);

    // 2. Empty localStorage on desktop: synchronous getOrCreateWatcherIdentity() MUST NOT poison localStorage
    storage.clear();
    const mod2 = await loadBundle();
    const preInit = mod2.getOrCreateWatcherIdentity();
    assert.equal(preInit.watcherId, "");
    assert.equal(storage.getItem("ep.watcherIdentity.v1"), null);

    const initialized = await mod2.initWatcherIdentity();
    assert.equal(vaultCalls, 1);
    assert.equal(initialized.watcherId, vaultedId.watcherId);
    assert.equal(initialized.friendTag, vaultedId.friendTag);

    // 3. Vault read failure MUST fail safely without wiping localStorage or generating a replacement tag
    const savedBeforeError = storage.getItem("ep.watcherIdentity.v1");
    (
      (globalThis as Record<string, unknown>).window as {
        __TAURI_INTERNALS__: { invoke: () => Promise<never> };
      }
    ).__TAURI_INTERNALS__.invoke = async () => {
      throw new Error("Unable to read existing Epilod identity vault");
    };
    const mod3 = await loadBundle();
    await assert.rejects(() => mod3.initWatcherIdentity(), /Unable to read existing Epilod identity vault/);
    assert.equal(storage.getItem("ep.watcherIdentity.v1"), savedBeforeError);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
});

test("useFriendsStore hydrateFromStorage restores owner-scoped cache and tracks hasSyncedReadyOnce", async () => {
  const storage = installLocalStorageMock();
  const myId = "w_" + "a".repeat(24);
  const friendId = "w_" + "b".repeat(24);
  storage.setItem(
    "ep.watcherIdentity.v1",
    JSON.stringify({
      watcherId: myId,
      inviteCap: "34".repeat(16),
      friendTag: "56".repeat(16),
      pubkeyHex: "12".repeat(32),
    }),
  );
  storage.setItem("ep.friendsCacheOwner.v1", myId);
  storage.setItem(
    "ep.friendsCache.v1",
    JSON.stringify([
      {
        watcherId: friendId,
        friendTag: "Mina#1234",
        username: "Mina",
        avatarId: "maya",
        online: false,
        roomCode: null,
        roomTitle: null,
        activityText: null,
        activityUpdatedAt: 0,
        lastSeenAt: 1000,
        lastMessagePreview: "Hey",
        lastMessageAt: 1000,
        unreadCount: 0,
      },
    ]),
  );

  const { useFriendsStore } = await loadBundle();

  // Simulate store starting empty before disk hydration, then hydrateFromStorage() runs
  useFriendsStore.setState({ friends: [], hasSyncedReadyOnce: false });
  useFriendsStore.getState().hydrateFromStorage();
  assert.equal(useFriendsStore.getState().friends.length, 1);
  assert.equal(useFriendsStore.getState().friends[0]?.watcherId, friendId);
  assert.equal(useFriendsStore.getState().hasSyncedReadyOnce, false);

  // Ready payload marks hasSyncedReadyOnce = true
  useFriendsStore.getState().handlePresenceReady({
    watcherId: myId,
    handle: "Mkawy#6342",
    friends: useFriendsStore.getState().friends.map((f) => ({
      watcherId: f.watcherId,
      username: f.username,
      avatarId: f.avatarId,
      online: f.online,
      inRoom: f.inRoom,
      mediaLabel: f.mediaLabel,
      lastSeenAt: f.lastSeenAt,
    })),
    incomingRequests: [],
    outgoingRequests: [],
    blocked: [],
    inbox: [],
  });
  assert.equal(useFriendsStore.getState().hasSyncedReadyOnce, true);

  // Disconnect preserves friends list in memory
  useFriendsStore.getState().handlePresenceEvent({ type: "disconnected" });
  assert.equal(useFriendsStore.getState().friends.length, 1);

  // Different cache owner does NOT hydrate another user's friends
  storage.setItem("ep.friendsCacheOwner.v1", "w_" + "c".repeat(24));
  useFriendsStore.setState({ friends: [] });
  useFriendsStore.getState().hydrateFromStorage();
  assert.equal(useFriendsStore.getState().friends.length, 0);
});
