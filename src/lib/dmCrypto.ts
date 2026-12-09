const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
export const E2EE_DM_PREFIX = "__EP_E2EE_V1__:";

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
