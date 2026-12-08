/**
 * Strips any legacy plaintext or DPAPI-wrapped secret fields from `ep.watcherIdentity.v1`
 * before exporting a data-only backup or restoring settings into `localStorage`.
 */
export function sanitizeWatcherIdentityForStorage(rawJson: string): string | null {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    delete parsed.secret;
    delete parsed.encryptedSecret;
    return JSON.stringify(parsed);
  } catch {
    return null;
  }
}
