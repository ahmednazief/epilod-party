import { isDesktop, safeInvoke } from "./bridge";
import { applyBackupEnvelope, buildBackupEnvelopeJson, parseAndValidateBackup } from "./dataBackup";
import { resetCachedLocalDmEcdhKeyPair } from "./dmCrypto";
import {
  hasPresenceBootstrapCredentials,
  initWatcherIdentity,
  presenceConfigure,
  presenceReconnect,
  resetCachedWatcherIdentity,
  resolvePresenceEndpoint,
} from "./presence";
import { storageCreateSnapshot } from "./storageBridge";
import { useAppStore } from "../store/useAppStore";
import { clearEcdhAdvertisementCache, useFriendsStore } from "../store/useFriendsStore";
import { resetSquadsSessionState } from "../store/useSquadsStore";
import { useRecentWatchersStore } from "../store/useRecentWatchersStore";
import { useSyncStore } from "../store/useSyncStore";
import { leaveVoiceSession } from "./voiceActions";

export type OAuthProvider = "google" | "discord";

export interface LinkedAccountInfo {
  provider: OAuthProvider;
  subject: string;
  displayHint: string;
  watcherId: string;
  syncToken?: string;
  encryptedSyncToken?: string;
  updatedAt: number;
}

export const LINKED_ACCOUNT_STORAGE_KEY = "ep.linkedAccount.v1";

const ACCOUNT_SCOPED_LOCAL_KEYS = [
  "ep.dmEcdh.v1",
  "ep.peerEcdhPub.v1",
  "ep.dmDrafts.v1",
  "ep.dmOutbox.v1",
  "ep.dmBookmarks.v1",
  "ep.watchSquads.v1",
  "ep.watchSquadTokens.v1",
  "ep.watchSquadInvites.v1",
] as const;

export function clearAccountScopedLocalKeys(): void {
  if (typeof localStorage === "undefined") return;
  for (const key of ACCOUNT_SCOPED_LOCAL_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {}
  }
}

export function readLinkedAccount(): LinkedAccountInfo | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(LINKED_ACCOUNT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LinkedAccountInfo> | null;
    if (
      !parsed ||
      (parsed.provider !== "google" && parsed.provider !== "discord") ||
      !parsed.subject ||
      !parsed.watcherId
    ) {
      return null;
    }
    return {
      provider: parsed.provider,
      subject: String(parsed.subject),
      displayHint: String(parsed.displayHint || ""),
      watcherId: String(parsed.watcherId),
      syncToken: typeof parsed.syncToken === "string" ? parsed.syncToken : undefined,
      encryptedSyncToken:
        typeof parsed.encryptedSyncToken === "string" ? parsed.encryptedSyncToken : undefined,
      updatedAt: Number(parsed.updatedAt || Date.now()),
    };
  } catch {
    return null;
  }
}

async function persistLinkedAccountSecurely(info: LinkedAccountInfo | null): Promise<LinkedAccountInfo | null> {
  if (typeof localStorage === "undefined") return info;
  try {
    if (!info) {
      localStorage.removeItem(LINKED_ACCOUNT_STORAGE_KEY);
      return null;
    }
    const toStore: LinkedAccountInfo = { ...info };
    if (toStore.syncToken && isDesktop()) {
      const protectedTok = await safeInvoke<string>("dpapi_protect_secret", {
        plaintext: toStore.syncToken,
      }).catch(() => "");
      if (protectedTok) {
        toStore.encryptedSyncToken = protectedTok;
        delete toStore.syncToken;
      }
    }
    localStorage.setItem(LINKED_ACCOUNT_STORAGE_KEY, JSON.stringify(toStore));
    return toStore;
  } catch {
    return info;
  }
}

async function resolveLinkedSyncToken(linked: LinkedAccountInfo): Promise<string> {
  if (linked.encryptedSyncToken && isDesktop()) {
    try {
      return await safeInvoke<string>("dpapi_unprotect_secret", {
        encoded: linked.encryptedSyncToken,
      });
    } catch {
      // fall through to legacy syncToken if present
    }
  }
  return linked.syncToken ?? "";
}

export function resolveOAuthHttpBase(serverEndpoint: string): string {
  const wsUrl = resolvePresenceEndpoint(serverEndpoint).trim();
  const httpUrl = wsUrl
    .replace(/^wss:\/\//i, "https://")
    .replace(/^ws:\/\//i, "http://");
  return httpUrl.replace(/\/+$/, "");
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function createPkcePair(): Promise<{ verifier: string; challenge: string; state: string }> {
  const verifierBytes = new Uint8Array(32);
  crypto.getRandomValues(verifierBytes);
  const verifier = toBase64Url(verifierBytes);
  const stateBytes = new Uint8Array(16);
  crypto.getRandomValues(stateBytes);
  const state = toBase64Url(stateBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = toBase64Url(new Uint8Array(digest));
  return { verifier, challenge, state };
}

function buildAuthorizeUrl(
  provider: OAuthProvider,
  clientId: string,
  redirectUri: string,
  challenge: string,
  state: string,
): string {
  if (provider === "google") {
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      prompt: "select_account",
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "identify",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

const OAUTH_FETCH_TIMEOUT_MS = 10_000;

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OAUTH_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const OAUTH_CONFIG_CACHE_TTL_MS = 5 * 60_000;
const oauthConfigCache = new Map<
  string,
  {
    fetchedAt: number;
    cfg: {
      ok?: boolean;
      googleEnabled?: boolean;
      discordEnabled?: boolean;
      googleClientId?: string;
      discordClientId?: string;
    };
  }
>();

export async function runOAuthAccountAction(params: {
  provider: OAuthProvider;
  mode: "link" | "restore" | "switch";
  serverEndpoint: string;
  appVersion: string;
  passphrase: string;
}): Promise<
  | { ok: true; mode: "link" | "restore" | "switch"; linked: LinkedAccountInfo }
  | { ok: false; conflict?: boolean; displayHint?: string; error: string }
> {
  if (!isDesktop()) {
    return { ok: false, error: "Account linking requires the Windows desktop app." };
  }
  const cleanPass = params.passphrase.trim();
  if (cleanPass.length < 6) {
    return {
      ok: false,
      error: "Enter a recovery passphrase (at least 6 characters) to protect your cloud identity.",
    };
  }

  const base = resolveOAuthHttpBase(params.serverEndpoint);
  const cached = oauthConfigCache.get(base);
  let cfg: {
    ok?: boolean;
    googleEnabled?: boolean;
    discordEnabled?: boolean;
    googleClientId?: string;
    discordClientId?: string;
  } | null = null;
  if (cached && Date.now() - cached.fetchedAt < OAUTH_CONFIG_CACHE_TTL_MS) {
    cfg = cached.cfg;
  } else {
    const cfgRes = await fetchWithTimeout(`${base}/oauth/config`).catch(() => null);
    if (!cfgRes) {
      return {
        ok: false,
        error: "Could not reach the sync server. Check your connection and try again.",
      };
    }
    cfg = (await cfgRes.json().catch(() => null)) as {
      ok?: boolean;
      googleEnabled?: boolean;
      discordEnabled?: boolean;
      googleClientId?: string;
      discordClientId?: string;
    } | null;

    if (!cfgRes.ok || !cfg?.ok) {
      return {
        ok: false,
        error: `Sync server could not start sign-in (HTTP ${cfgRes.status}).`,
      };
    }
    oauthConfigCache.set(base, { fetchedAt: Date.now(), cfg });
  }

  const clientId =
    params.provider === "google" ? cfg.googleClientId?.trim() : cfg.discordClientId?.trim();
  if (!clientId) {
    return {
      ok: false,
      error: `${
        params.provider === "google" ? "Google" : "Discord"
      } sign-in is not configured on the server yet.`,
    };
  }

  const loopback = await safeInvoke<{ sessionId: string; port: number }>(
    "oauth_start_loopback",
    { provider: params.provider },
  );
  const redirectUri = `http://127.0.0.1:${loopback.port}/auth/callback`;
  const pkce = await createPkcePair();
  const authUrl = buildAuthorizeUrl(
    params.provider,
    clientId,
    redirectUri,
    pkce.challenge,
    pkce.state,
  );

  await safeInvoke("oauth_open_url", { url: authUrl });
  const cb = await safeInvoke<{ code?: string; state?: string; error?: string }>(
    "oauth_await_loopback_callback",
    { sessionId: loopback.sessionId },
  );

  if (cb.error) {
    return { ok: false, error: "Sign-in was cancelled." };
  }
  if (!cb.code || cb.state !== pkce.state) {
    return { ok: false, error: "Sign-in verification failed (state mismatch)." };
  }

  let vaultPayload: unknown = null;
  let backupPayload: string | null = null;
  let watcherId = "";
  let pubkey = "";
  let sig = "";
  const ts = Date.now();

  if (params.mode !== "restore") {
    const exported = await safeInvoke<{ watcherId: string; encryptedVaultJson: string }>(
      "presence_export_encrypted_cloud_vault",
      { passphrase: cleanPass, appVersion: params.appVersion },
    );
    watcherId = exported.watcherId.trim().toLowerCase();
    vaultPayload = { encryptedVaultJson: exported.encryptedVaultJson };
    const rawEnvelope = buildBackupEnvelopeJson(params.appVersion);
    backupPayload = await safeInvoke<string>("backup_encrypt_envelope", {
      envelopeJson: rawEnvelope,
      passphrase: cleanPass,
      appVersion: params.appVersion,
      createdAt: Math.floor(ts / 1000),
    });
    const signed = await safeInvoke<{ watcherId: string; pubkeyHex: string; sigHex: string }>(
      "presence_sign_payload",
      { payload: `epilod-oauth-v1:${params.mode}:${params.provider}:${watcherId}:${ts}` },
    );
    pubkey = signed.pubkeyHex;
    sig = signed.sigHex;
  }

  const exRes = await fetchWithTimeout(`${base}/oauth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: params.provider,
      mode: params.mode,
      code: cb.code,
      codeVerifier: pkce.verifier,
      redirectUri,
      watcherId,
      pubkey,
      sig,
      ts,
      vaultPayload,
      backupPayload,
    }),
  });
  const exJson = (await exRes.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    conflict?: boolean;
    displayHint?: string;
    restored?: boolean;
    provider?: OAuthProvider;
    subject?: string;
    watcherId?: string;
    syncToken?: string;
    vaultPayload?: { encryptedVaultJson?: string } | null;
    backupPayload?: string | null;
    updatedAt?: number;
    linked?: LinkedAccountInfo;
  } | null;

  if (!exRes.ok || !exJson?.ok) {
    return {
      ok: false,
      conflict: Boolean(exJson?.conflict),
      displayHint: exJson?.displayHint,
      error: exJson?.error || "Could not complete account sign-in.",
    };
  }

  if (params.mode === "restore" && exJson.vaultPayload) {
    const encryptedVaultJson = exJson.vaultPayload.encryptedVaultJson;
    if (typeof encryptedVaultJson !== "string" || !encryptedVaultJson.trim()) {
      return {
        ok: false,
        error: "Cloud recovery vault uses an older unsupported format.",
      };
    }

    // Validate BOTH encryptedVaultJson and backupPayload read-only BEFORE touching disk or disconnecting.
    await safeInvoke("presence_validate_encrypted_cloud_vault", {
      encryptedVaultJson,
      passphrase: cleanPass,
    });
    let validatedBackup: ReturnType<typeof parseAndValidateBackup> | null = null;
    if (typeof exJson.backupPayload === "string" && exJson.backupPayload.trim()) {
      const plainBackupJson = await safeInvoke<string>("backup_decrypt_envelope_readonly", {
        encryptedJson: exJson.backupPayload,
        passphrase: cleanPass,
      });
      validatedBackup = parseAndValidateBackup(plainBackupJson);
    }

    // Snapshot account-scoped localStorage keys for rollback in case restore fails mid-apply.
    const prevScopedLocalStorage: Record<string, string | null> = {};
    if (typeof localStorage !== "undefined") {
      for (const k of ACCOUNT_SCOPED_LOCAL_KEYS) {
        try {
          prevScopedLocalStorage[k] = localStorage.getItem(k);
        } catch {
          prevScopedLocalStorage[k] = null;
        }
      }
    }

    // Take an automatic local safety snapshot before switching accounts.
    await storageCreateSnapshot(
      "pre-oauth-restore",
      buildBackupEnvelopeJson(params.appVersion),
    ).catch(() => undefined);

    // Cleanly tear down active room/voice sessions before identity switch.
    await leaveVoiceSession().catch(() => undefined);
    await safeInvoke("sync_disconnect").catch(() => undefined);
    useSyncStore.getState().reset();
    useAppStore.getState().leaveRoom();

    try {
      await safeInvoke("presence_restore_encrypted_cloud_vault", {
        encryptedVaultJson,
        passphrase: cleanPass,
      });
      clearAccountScopedLocalKeys();
      resetSquadsSessionState();
      resetCachedLocalDmEcdhKeyPair();
      clearEcdhAdvertisementCache();
      if (validatedBackup) {
        await applyBackupEnvelope(validatedBackup.envelope, "replace");
      }
      await safeInvoke("presence_commit_vault_restore").catch(() => undefined);
    } catch (err) {
      await safeInvoke("presence_rollback_vault_restore").catch(() => undefined);
      if (typeof localStorage !== "undefined") {
        for (const k of ACCOUNT_SCOPED_LOCAL_KEYS) {
          try {
            const v = prevScopedLocalStorage[k];
            if (v === null) localStorage.removeItem(k);
            else localStorage.setItem(k, v);
          } catch {}
        }
      }
      resetCachedWatcherIdentity();
      resetCachedLocalDmEcdhKeyPair();
      throw err;
    }

    resetCachedWatcherIdentity();
    const restoredIdentity = await initWatcherIdentity().catch(() => null);
    if (restoredIdentity && hasPresenceBootstrapCredentials(restoredIdentity)) {
      const appState = useAppStore.getState();
      const friendsState = useFriendsStore.getState();
      const invitesMuted = useRecentWatchersStore.getState().invitesMuted;
      await presenceConfigure({
        endpoint: resolvePresenceEndpoint(appState.serverEndpoint || params.serverEndpoint),
        watcherId: restoredIdentity.watcherId,
        secret: restoredIdentity.secret,
        cap: restoredIdentity.inviteCap,
        friendTag: restoredIdentity.friendTag,
        username: appState.username,
        avatarId: appState.avatarId,
        inRoom: false,
        invisible: friendsState.presencePrivacy === "invisible",
        mediaLabel: "",
        muted: invitesMuted,
        dmMuted: friendsState.dmMuted,
      }).catch(() => undefined);
    } else {
      await presenceReconnect().catch(() => undefined);
    }
    const storedLinked = await persistLinkedAccountSecurely({
      provider: params.provider,
      subject: exJson.subject || "",
      displayHint: exJson.displayHint || "",
      watcherId: exJson.watcherId || "",
      syncToken: typeof exJson.syncToken === "string" ? exJson.syncToken : undefined,
      updatedAt: exJson.updatedAt || Date.now(),
    });
    return { ok: true, mode: "restore", linked: storedLinked! };
  }

  const storedLinked = await persistLinkedAccountSecurely(exJson.linked!);
  return { ok: true, mode: params.mode, linked: storedLinked! };
}

export async function syncLinkedAccountBackup(
  serverEndpoint: string,
  appVersion: string,
  passphrase: string,
): Promise<LinkedAccountInfo> {
  const linked = readLinkedAccount();
  if (!linked) {
    throw new Error("No linked account.");
  }
  const cleanPass = passphrase.trim();
  if (cleanPass.length < 6) {
    throw new Error("Enter your recovery passphrase (at least 6 characters) to encrypt the sync.");
  }
  const syncToken = await resolveLinkedSyncToken(linked);
  if (!syncToken) {
    throw new Error("Missing local OAuth sync token; please re-link your account.");
  }
  const base = resolveOAuthHttpBase(serverEndpoint);
  const exported = await safeInvoke<{ watcherId: string; encryptedVaultJson: string }>(
    "presence_export_encrypted_cloud_vault",
    { passphrase: cleanPass, appVersion },
  );
  const rawEnvelope = buildBackupEnvelopeJson(appVersion);
  const backupPayload = await safeInvoke<string>("backup_encrypt_envelope", {
    envelopeJson: rawEnvelope,
    passphrase: cleanPass,
    appVersion,
    createdAt: Math.floor(Date.now() / 1000),
  });
  const res = await fetchWithTimeout(`${base}/oauth/sync`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Epilod-OAuth-Token": syncToken,
    },
    body: JSON.stringify({
      provider: linked.provider,
      subject: linked.subject,
      watcherId: linked.watcherId,
      vaultPayload: { encryptedVaultJson: exported.encryptedVaultJson },
      backupPayload,
    }),
  });
  const json = (await res.json().catch(() => null)) as { ok?: boolean; updatedAt?: number; error?: string } | null;
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || "Could not sync cloud backup.");
  }
  const updated = await persistLinkedAccountSecurely({
    ...linked,
    syncToken,
    updatedAt: json.updatedAt || Date.now(),
  });
  return updated!;
}

export async function unlinkLinkedAccount(
  serverEndpoint: string,
  options?: { forceLocal?: boolean },
): Promise<void> {
  const linked = readLinkedAccount();
  if (!linked) return;
  if (options?.forceLocal) {
    await persistLinkedAccountSecurely(null);
    return;
  }
  const syncToken = await resolveLinkedSyncToken(linked);
  const base = resolveOAuthHttpBase(serverEndpoint);
  const res = await fetchWithTimeout(`${base}/oauth/unlink`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(syncToken ? { "X-Epilod-OAuth-Token": syncToken } : {}),
    },
    body: JSON.stringify({
      provider: linked.provider,
      subject: linked.subject,
      watcherId: linked.watcherId,
    }),
  });
  if (!res.ok && res.status !== 404) {
    const json = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(json?.error || `Could not unlink account on server (HTTP ${res.status}).`);
  }
  await persistLinkedAccountSecurely(null);
}
