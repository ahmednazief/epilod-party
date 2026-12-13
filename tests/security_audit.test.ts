import assert from "node:assert/strict";
import test from "node:test";
import {
  deriveEcdhPairAesKey,
  derivePairAesKey,
  encryptDmTextV2,
  decryptDmTextV2,
  generateDmEcdhKeyPair,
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
