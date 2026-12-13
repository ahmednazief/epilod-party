const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
export const E2EE_DM_PREFIX = "__EP_E2EE_V1__:";
export const E2EE_DM_PREFIX_V2 = "__EP_E2EE_V2__:";

export interface DmEcdhKeyPair {
  privateKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
}

export async function generateDmEcdhKeyPair(): Promise<DmEcdhKeyPair> {
  const kp = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const publicKeyJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  return { privateKey: kp.privateKey, publicKeyJwk };
}

function pairAadBytes(idA: string, idB: string): Uint8Array {
  const a = idA.trim().toLowerCase();
  const b = idB.trim().toLowerCase();
  const ordered = a <= b ? `${a}:${b}` : `${b}:${a}`;
  return TEXT_ENCODER.encode(`epilod-dm-e2ee-v2:${ordered}`);
}

export async function deriveEcdhPairAesKey(
  myPrivateKey: CryptoKey,
  peerPublicKeyJwk: JsonWebKey,
  myId: string,
  peerId: string,
): Promise<CryptoKey> {
  const peerPub = await crypto.subtle.importKey(
    "jwk",
    peerPublicKeyJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peerPub },
    myPrivateKey,
    256,
  );
  const shared = new Uint8Array(sharedBits);
  const context = pairAadBytes(myId, peerId);
  const ikm = new Uint8Array(shared.length + context.length);
  ikm.set(shared, 0);
  ikm.set(context, shared.length);
  const keyDigest = await crypto.subtle.digest("SHA-256", ikm);
  return await crypto.subtle.importKey("raw", keyDigest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encryptDmTextV2(
  key: CryptoKey,
  plaintext: string,
  myId: string,
  peerId: string,
): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const aad = pairAadBytes(myId, peerId);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad as BufferSource },
      key,
      TEXT_ENCODER.encode(plaintext),
    ),
  );
  return `${E2EE_DM_PREFIX_V2}${bytesToB64(iv)}:${bytesToB64(cipher)}`;
}

export async function decryptDmTextV2(
  key: CryptoKey,
  encoded: string,
  myId: string,
  peerId: string,
): Promise<string | null> {
  if (!encoded.startsWith(E2EE_DM_PREFIX_V2)) return null;
  const rest = encoded.slice(E2EE_DM_PREFIX_V2.length);
  const sep = rest.indexOf(":");
  if (sep <= 0) return null;
  try {
    const iv = b64ToBytes(rest.slice(0, sep));
    const cipher = b64ToBytes(rest.slice(sep + 1));
    const aad = pairAadBytes(myId, peerId);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource },
      key,
      cipher as BufferSource,
    );
    return TEXT_DECODER.decode(plain);
  } catch {
    return null;
  }
}

const LOCAL_ECDH_STORAGE_KEY = "ep.dmEcdh.v1";
const PEER_ECDH_STORAGE_KEY = "ep.peerEcdhPub.v1";
let cachedLocalEcdh: DmEcdhKeyPair | null = null;
const peerEcdhMemCache = new Map<string, JsonWebKey>();

export function isEncryptedDmText(text: string): boolean {
  return text.startsWith(E2EE_DM_PREFIX_V2) || text.startsWith(E2EE_DM_PREFIX);
}

export async function getOrCreateLocalDmEcdhKeyPair(): Promise<DmEcdhKeyPair> {
  if (cachedLocalEcdh) return cachedLocalEcdh;
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(LOCAL_ECDH_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { priv?: JsonWebKey; pub?: JsonWebKey } | null;
        if (parsed?.priv && parsed?.pub) {
          const privateKey = await crypto.subtle.importKey(
            "jwk",
            parsed.priv,
            { name: "ECDH", namedCurve: "P-256" },
            false,
            ["deriveBits"],
          );
          cachedLocalEcdh = { privateKey, publicKeyJwk: parsed.pub };
          return cachedLocalEcdh;
        }
      }
    } catch {
      // regenerate below
    }
  }
  const kp = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const publicKeyJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  if (typeof localStorage !== "undefined") {
    try {
      const privateKeyJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
      localStorage.setItem(
        LOCAL_ECDH_STORAGE_KEY,
        JSON.stringify({ priv: privateKeyJwk, pub: publicKeyJwk }),
      );
    } catch {
      // ignore storage errors
    }
  }
  cachedLocalEcdh = { privateKey: kp.privateKey, publicKeyJwk };
  return cachedLocalEcdh;
}

export function rememberPeerEcdhPublicKey(watcherId: string, jwk: JsonWebKey): void {
  const clean = watcherId.trim().toLowerCase();
  if (!clean || jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) return;
  const sanitized: JsonWebKey = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
  peerEcdhMemCache.set(clean, sanitized);
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(PEER_ECDH_STORAGE_KEY);
      const map = raw ? (JSON.parse(raw) as Record<string, JsonWebKey>) : {};
      map[clean] = sanitized;
      localStorage.setItem(PEER_ECDH_STORAGE_KEY, JSON.stringify(map));
    } catch {
      // ignore
    }
  }
}

export function getPeerEcdhPublicKey(watcherId: string): JsonWebKey | null {
  const clean = watcherId.trim().toLowerCase();
  if (!clean) return null;
  const mem = peerEcdhMemCache.get(clean);
  if (mem) return mem;
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(PEER_ECDH_STORAGE_KEY);
      if (raw) {
        const map = JSON.parse(raw) as Record<string, JsonWebKey>;
        const found = map?.[clean];
        if (found && found.kty === "EC" && found.crv === "P-256" && found.x && found.y) {
          peerEcdhMemCache.set(clean, found);
          return found;
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export async function encryptDmForPeer(params: {
  myId: string;
  peerId: string;
  myEdPubHex: string;
  peerEdPubHex: string;
  plaintext: string;
}): Promise<string> {
  const peerEcdh = getPeerEcdhPublicKey(params.peerId);
  if (peerEcdh) {
    const local = await getOrCreateLocalDmEcdhKeyPair();
    const key = await deriveEcdhPairAesKey(local.privateKey, peerEcdh, params.myId, params.peerId);
    return await encryptDmTextV2(key, params.plaintext, params.myId, params.peerId);
  }
  const legacyKey = await derivePairAesKey(
    params.myEdPubHex,
    params.peerEdPubHex,
    "epilod-e2ee-pair-v1",
  );
  return await encryptDmText(legacyKey, params.plaintext);
}

export async function decryptDmFromPeer(params: {
  myId: string;
  peerId: string;
  myEdPubHex: string;
  peerEdPubHex: string;
  encoded: string;
}): Promise<string | null> {
  if (params.encoded.startsWith(E2EE_DM_PREFIX_V2)) {
    const peerEcdh = getPeerEcdhPublicKey(params.peerId);
    if (!peerEcdh) return null;
    const local = await getOrCreateLocalDmEcdhKeyPair();
    const key = await deriveEcdhPairAesKey(local.privateKey, peerEcdh, params.myId, params.peerId);
    return await decryptDmTextV2(key, params.encoded, params.myId, params.peerId);
  }
  if (params.encoded.startsWith(E2EE_DM_PREFIX)) {
    const legacyKey = await derivePairAesKey(
      params.myEdPubHex,
      params.peerEdPubHex,
      "epilod-e2ee-pair-v1",
    );
    return await decryptDmText(legacyKey, params.encoded);
  }
  return params.encoded;
}

/**
 * Computes a deterministic 30-digit Safety Number fingerprint (6 groups of 5 digits)
 * from two users' Ed25519 public keys, sorted lexicographically so both peers see
 * the exact same number.
 */
export async function computeSafetyNumber(pubkeyHexA: string, pubkeyHexB: string): Promise<string> {
  const a = pubkeyHexA.trim().toLowerCase();
  const b = pubkeyHexB.trim().toLowerCase();
  if (!a || !b) return "";
  const pair = a <= b ? `${a}:${b}` : `${b}:${a}`;
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(`epilod-safety-v1:${pair}`)),
  );
  const groups: string[] = [];
  for (let i = 0; i < 6; i++) {
    const offset = i * 4;
    const num =
      ((digest[offset] << 24) |
        (digest[offset + 1] << 16) |
        (digest[offset + 2] << 8) |
        digest[offset + 3]) >>>
      0;
    groups.push(String(num % 100000).padStart(5, "0"));
  }
  return groups.join(" ");
}

/**
 * @deprecated Legacy v1 key derivation uses public keys + a static string.
 * Use `generateDmEcdhKeyPair` + `deriveEcdhPairAesKey` + `encryptDmTextV2` for confidential E2EE.
 */
export async function derivePairAesKey(
  myPubkeyHex: string,
  peerPubkeyHex: string,
  sharedSecretHex: string,
): Promise<CryptoKey> {
  const a = myPubkeyHex.trim().toLowerCase();
  const b = peerPubkeyHex.trim().toLowerCase();
  const ordered = a <= b ? `${a}:${b}` : `${b}:${a}`;
  const material = TEXT_ENCODER.encode(`epilod-dm-e2ee-v1:${ordered}:${sharedSecretHex}`);
  const hash = await crypto.subtle.digest("SHA-256", material);
  return await crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function encryptDmText(key: CryptoKey, plaintext: string): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, TEXT_ENCODER.encode(plaintext)),
  );
  return `${E2EE_DM_PREFIX}${bytesToB64(iv)}:${bytesToB64(cipher)}`;
}

export async function decryptDmText(key: CryptoKey, encoded: string): Promise<string | null> {
  if (!encoded.startsWith(E2EE_DM_PREFIX)) return encoded;
  const rest = encoded.slice(E2EE_DM_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0) return null;
  try {
    const iv = b64ToBytes(rest.slice(0, sep));
    const cipher = b64ToBytes(rest.slice(sep + 1));
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv.buffer as ArrayBuffer },
      key,
      cipher.buffer as ArrayBuffer,
    );
    return TEXT_DECODER.decode(plain);
  } catch {
    return null;
  }
}
