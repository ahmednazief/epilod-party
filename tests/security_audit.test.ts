import assert from "node:assert/strict";
import test from "node:test";
import {
  deriveEcdhPairAesKey,
  derivePairAesKey,
  encryptDmForPeer,
  encryptDmTextV2,
  decryptDmTextV2,
  generateDmEcdhKeyPair,
  rememberVerifiedPeerEcdhPublicKey,
  verifySignedDmEcdhPublicKey,
} from "../src/lib/dmCrypto.ts";

test("SEC-001: ECDH P-256 DM v2 encrypts/decrypts between peers and resists pubkey-only attacker", async () => {
  const alice = await generateDmEcdhKeyPair();
  const bob = await generateDmEcdhKeyPair();
  const eve = await generateDmEcdhKeyPair();

  const aliceId = "w_aaaaaaaaaaaaaaaaaaaaaaaa";
  const bobId = "w_bbbbbbbbbbbbbbbbbbbbbbbb";

  const aliceKey = await deriveEcdhPairAesKey(alice.privateKey, bob.publicKeyJwk, aliceId, bobId);
  const bobKey = await deriveEcdhPairAesKey(bob.privateKey, alice.publicKeyJwk, bobId, aliceId);
  const eveKey = await deriveEcdhPairAesKey(eve.privateKey, bob.publicKeyJwk, aliceId, bobId);

  // Even if an attacker knows both public keys, legacy v1 derivation cannot decrypt v2 ciphertext
  const legacyPubkeyOnly = await derivePairAesKey("aa".repeat(32), "bb".repeat(32), "epilod-e2ee-pair-v1");

  const cipher = await encryptDmTextV2(aliceKey, "secret watch party", aliceId, bobId);
  assert.ok(cipher.startsWith("__EP_E2EE_V2__:"));

  assert.equal(await decryptDmTextV2(bobKey, cipher, bobId, aliceId), "secret watch party");
  assert.equal(await decryptDmTextV2(eveKey, cipher, aliceId, bobId), null);
  assert.equal(await decryptDmTextV2(legacyPubkeyOnly, cipher, aliceId, bobId), null);
  // AAD binds ciphertext to the specific pair
  assert.equal(
    await decryptDmTextV2(bobKey, cipher, bobId, "w_cccccccccccccccccccccccc"),
    null,
  );
});

test("DEF-001 & DEF-002: encryptDmForPeer rejects missing ECDH key (no v1 fallback) and rejects unsigned ECDH keys", async () => {
  const myId = "w_aaaaaaaaaaaaaaaaaaaaaaaa";
  const peerId = "w_bbbbbbbbbbbbbbbbbbbbbbbb";
  const edKp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const edPubHex = Array.from(
    new Uint8Array(await crypto.subtle.exportKey("raw", edKp.publicKey)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const ecdh = await generateDmEcdhKeyPair();

  await assert.rejects(
    () =>
      encryptDmForPeer({
        myId,
        peerId,
        myEdPubHex: edPubHex,
        peerEdPubHex: edPubHex,
        plaintext: "should not fall back to v1",
      }),
    /E2EE_PEER_KEY_REQUIRED/,
  );

  const forgedOk = await rememberVerifiedPeerEcdhPublicKey({
    watcherId: peerId,
    pubkeyHex: edPubHex,
    jwk: ecdh.publicKeyJwk,
    sigHex: "0".repeat(128),
  });
  assert.equal(forgedOk, false);

  const msg = new TextEncoder().encode(
    `epilod-dm-ecdh-v2:${peerId}:${ecdh.publicKeyJwk.x}:${ecdh.publicKeyJwk.y}`,
  );
  const sigHex = Array.from(
    new Uint8Array(await crypto.subtle.sign("Ed25519", edKp.privateKey, msg)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  assert.equal(
    await verifySignedDmEcdhPublicKey({
      watcherId: peerId,
      pubkeyHex: edPubHex,
      jwk: ecdh.publicKeyJwk,
      sigHex,
    }),
    true,
  );
});

test("W4-07: getOrCreateLocalDmEcdhKeyPair fails closed without overwriting encPriv when DPAPI unlock fails", async () => {
  const { getOrCreateLocalDmEcdhKeyPair, resetCachedLocalDmEcdhKeyPair } = await import("../src/lib/dmCrypto.ts");
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const store = new Map<string, string>();
  const sealedValue = JSON.stringify({
    encPriv: "v2:sealed_blob",
    pub: { kty: "EC", crv: "P-256", x: "testx", y: "testy" },
  });
  store.set("ep.dmEcdh.v1", sealedValue);
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };
  try {
    resetCachedLocalDmEcdhKeyPair();
    await assert.rejects(() => getOrCreateLocalDmEcdhKeyPair(), /DM_ECDH_KEY_UNLOCK_FAILED/);
    assert.equal(store.get("ep.dmEcdh.v1"), sealedValue);
  } finally {
    resetCachedLocalDmEcdhKeyPair();
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }
});
