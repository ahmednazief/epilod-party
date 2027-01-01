/**
 * Immutable registry of verified Epilod Party accounts keyed by their cryptographic watcherId.
 * Keeping verification bound to watcherId ensures the badge persists across username changes
 * and cannot be spoofed by impersonating a display name.
 */
export type VerificationTier = "official" | "og_beta";

export const VERIFIED_WATCHER_IDS: ReadonlySet<string> = new Set([
  // Mkawy
  "w_8cb3eab1426e98babcc3aaf6",
  "w_049b9c6d7e8266046c77da93",
  // Engy
  "w_c6a71f08453822e4433e142d",
  "w_1296659504133c1256400cce",
]);

export const OG_BETA_WATCHER_IDS: ReadonlySet<string> = new Set([
  // Haneen (Haneen#3194)
  "w_314b0999751943e317ee1d94",
  // MAHMOUD (MAHMOUD#2514)
  "w_89479710ab2f6e1a941d90d6",
]);

export function isOgBetaWatcherId(watcherId: string | null | undefined): boolean {
  if (!watcherId) return false;
  return OG_BETA_WATCHER_IDS.has(watcherId.trim().toLowerCase());
}

export function getWatcherVerificationTier(
  watcherId: string | null | undefined,
): VerificationTier | null {
  if (!watcherId) return null;
  const clean = watcherId.trim().toLowerCase();
  if (VERIFIED_WATCHER_IDS.has(clean)) return "official";
  if (OG_BETA_WATCHER_IDS.has(clean)) return "og_beta";
  return null;
}

export function isVerifiedWatcherId(watcherId: string | null | undefined): boolean {
  return getWatcherVerificationTier(watcherId) !== null;
}

export interface VerifiedLookupInput {
  watcherId?: string | null;
  username?: string | null;
  peerWatcherIds?: Record<string, string> | null;
  localUsername?: string | null;
  localWatcherId?: string | null;
}

/**
 * Resolves a user/peer's verification tier using explicit watcherId first,
 * then local self identity match, then room peerWatcherIds map.
 */
export function getUserVerificationTier({
  watcherId,
  username,
  peerWatcherIds,
  localUsername,
  localWatcherId,
}: VerifiedLookupInput): VerificationTier | null {
  const directTier = getWatcherVerificationTier(watcherId);
  if (directTier) return directTier;

  const cleanUser = username?.trim().toLowerCase() ?? "";
  if (!cleanUser) return null;

  if (
    localUsername &&
    localWatcherId &&
    cleanUser === localUsername.trim().toLowerCase()
  ) {
    const localTier = getWatcherVerificationTier(localWatcherId);
    if (localTier) return localTier;
  }

  const mappedId = peerWatcherIds?.[cleanUser];
  return getWatcherVerificationTier(mappedId);
}

/**
 * Resolves whether a user/peer is verified using explicit watcherId first,
 * then local self identity match, then room peerWatcherIds map.
 */
export function isVerifiedUser(input: VerifiedLookupInput): boolean {
  return getUserVerificationTier(input) !== null;
}
