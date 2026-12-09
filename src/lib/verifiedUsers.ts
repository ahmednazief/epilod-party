/**
 * Immutable registry of verified Epilod Party accounts keyed by their cryptographic watcherId.
 * Keeping verification bound to watcherId ensures the badge persists across username changes
 * and cannot be spoofed by impersonating a display name.
 */
export const VERIFIED_WATCHER_IDS: ReadonlySet<string> = new Set([
  // Mkawy
  "w_8cb3eab1426e98babcc3aaf6",
  "w_049b9c6d7e8266046c77da93",
  // Engy
  "w_c6a71f08453822e4433e142d",
  "w_1296659504133c1256400cce",
]);

export function isVerifiedWatcherId(watcherId: string | null | undefined): boolean {
  if (!watcherId) return false;
  return VERIFIED_WATCHER_IDS.has(watcherId.trim().toLowerCase());
}

export interface VerifiedLookupInput {
  watcherId?: string | null;
  username?: string | null;
  peerWatcherIds?: Record<string, string> | null;
  localUsername?: string | null;
  localWatcherId?: string | null;
}

/**
 * Resolves whether a user/peer is verified using explicit watcherId first,
 * then local self identity match, then room peerWatcherIds map.
 */
export function isVerifiedUser({
  watcherId,
  username,
  peerWatcherIds,
  localUsername,
  localWatcherId,
}: VerifiedLookupInput): boolean {
  if (isVerifiedWatcherId(watcherId)) return true;

  const cleanUser = username?.trim().toLowerCase() ?? "";
  if (!cleanUser) return false;

  if (
    localUsername &&
    localWatcherId &&
    cleanUser === localUsername.trim().toLowerCase() &&
    isVerifiedWatcherId(localWatcherId)
  ) {
    return true;
  }

  const mappedId = peerWatcherIds?.[cleanUser];
  return isVerifiedWatcherId(mappedId);
}
