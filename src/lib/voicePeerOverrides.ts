export interface PeerVoiceOverride {
  volume: number;
  muted: boolean;
}

const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/i;

export function isWatcherIdKey(raw: string | null | undefined): boolean {
  return typeof raw === "string" && WATCHER_ID_RE.test(raw.trim());
}

export function clampPeerVoiceVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1.0;
  return Math.max(0.0, Math.min(2.0, Math.round(volume * 100) / 100));
}

export function sanitizePeerOverridesMap(raw: unknown): Record<string, PeerVoiceOverride> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, PeerVoiceOverride> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = k.trim().toLowerCase();
    if (!cleanKey || !v || typeof v !== "object") continue;
    const obj = v as Partial<PeerVoiceOverride>;
    out[cleanKey] = {
      volume: clampPeerVoiceVolume(typeof obj.volume === "number" ? obj.volume : 1.0),
      muted: Boolean(obj.muted),
    };
  }
  return out;
}

/**
 * Resolves a peer's voice volume/mute override using immutable watcherId first,
 * falling back to legacy username-keyed entries for backward compatibility.
 */
export function resolvePeerVoiceOverride(
  peerOverrides: Record<string, PeerVoiceOverride>,
  username: string,
  peerWatcherIds?: Record<string, string> | null,
): PeerVoiceOverride {
  const cleanUser = username.trim().toLowerCase();
  if (!cleanUser) return { volume: 1.0, muted: false };
  const watcherId = peerWatcherIds?.[cleanUser]?.trim().toLowerCase();
  if (watcherId && isWatcherIdKey(watcherId) && peerOverrides[watcherId]) {
    return peerOverrides[watcherId];
  }
  return peerOverrides[cleanUser] ?? { volume: 1.0, muted: false };
}

/**
 * Stores a peer's volume/mute override under immutable watcherId when known,
 * migrating and removing any legacy username-keyed entry for that peer.
 */
export function setPeerVoiceOverrideEntry(
  peerOverrides: Record<string, PeerVoiceOverride>,
  username: string,
  volume: number,
  muted: boolean,
  peerWatcherIds?: Record<string, string> | null,
): Record<string, PeerVoiceOverride> {
  const cleanUser = username.trim().toLowerCase();
  const watcherId = cleanUser ? peerWatcherIds?.[cleanUser]?.trim().toLowerCase() : "";
  const targetKey = watcherId && isWatcherIdKey(watcherId) ? watcherId : cleanUser;
  if (!targetKey) return peerOverrides;

  const next = { ...peerOverrides };
  next[targetKey] = {
    volume: clampPeerVoiceVolume(volume),
    muted: Boolean(muted),
  };
  if (watcherId && isWatcherIdKey(watcherId) && cleanUser && next[cleanUser]) {
    delete next[cleanUser];
  }
  return next;
}

/**
 * Promotes a legacy username-keyed override to immutable watcherId when peer identity
 * is discovered, without overwriting an existing watcherId override.
 */
export function migrateLegacyPeerOverride(
  peerOverrides: Record<string, PeerVoiceOverride>,
  username: string,
  watcherId: string,
): { next: Record<string, PeerVoiceOverride>; changed: boolean; promoted?: PeerVoiceOverride } {
  const cleanUser = username.trim().toLowerCase();
  const cleanId = watcherId.trim().toLowerCase();
  if (!cleanUser || !isWatcherIdKey(cleanId)) {
    return { next: peerOverrides, changed: false };
  }
  const legacy = peerOverrides[cleanUser];
  if (!legacy) {
    return { next: peerOverrides, changed: false };
  }
  const next = { ...peerOverrides };
  if (!next[cleanId]) {
    next[cleanId] = legacy;
  }
  delete next[cleanUser];
  return { next, changed: true, promoted: next[cleanId] };
}

/**
 * Resolves all active (username, volume, muted) tuples to push to the Rust audio mixer.
 * WatcherId-keyed overrides are mapped to the peer's current active room username.
 */
export function resolveBackendPeerSyncEntries(
  peerOverrides: Record<string, PeerVoiceOverride>,
  peerWatcherIds?: Record<string, string> | null,
): Array<{ username: string; volume: number; muted: boolean }> {
  const usernameByWatcherId = new Map<string, string>();
  if (peerWatcherIds) {
    for (const [uname, wid] of Object.entries(peerWatcherIds)) {
      const cleanId = wid.trim().toLowerCase();
      if (isWatcherIdKey(cleanId) && uname.trim()) {
        usernameByWatcherId.set(cleanId, uname);
      }
    }
  }

  const out: Array<{ username: string; volume: number; muted: boolean }> = [];
  for (const [key, ov] of Object.entries(peerOverrides)) {
    if (isWatcherIdKey(key)) {
      const activeName = usernameByWatcherId.get(key.toLowerCase());
      if (activeName) {
        out.push({ username: activeName, volume: ov.volume, muted: ov.muted });
      }
    } else if (key.trim()) {
      out.push({ username: key, volume: ov.volume, muted: ov.muted });
    }
  }
  return out;
}
