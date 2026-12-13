import { isDesktop, safeInvoke } from "./bridge";
import { applyBackupEnvelope, buildBackupEnvelopeJson, parseAndValidateBackup } from "./dataBackup";
import {
  hasPresenceBootstrapCredentials,
  initWatcherIdentity,
  presenceConfigure,
  presenceReconnect,
  resetCachedWatcherIdentity,
  resolvePresenceEndpoint,
} from "./presence";
import { useAppStore } from "../store/useAppStore";
import { useFriendsStore } from "../store/useFriendsStore";
import { useRecentWatchersStore } from "../store/useRecentWatchersStore";

export type OAuthProvider = "google" | "discord";

export interface LinkedAccountInfo {
  provider: OAuthProvider;
  subject: string;
  displayHint: string;
  watcherId: string;
  syncToken?: string;
  updatedAt: number;
}

export const LINKED_ACCOUNT_STORAGE_KEY = "ep.linkedAccount.v1";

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
      updatedAt: Number(parsed.updatedAt || Date.now()),
    };
  } catch {
    return null;
  }
}

function writeLinkedAccount(info: LinkedAccountInfo | null): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (!info) {
      localStorage.removeItem(LINKED_ACCOUNT_STORAGE_KEY);
    } else {
      localStorage.setItem(LINKED_ACCOUNT_STORAGE_KEY, JSON.stringify(info));
    }
  } catch {
    // ignore storage errors
  }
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

export async function runOAuthAccountAction(params: {
  provider: OAuthProvider;
  mode: "link" | "restore" | "switch";
  serverEndpoint: string;
  appVersion: string;
}): Promise<
  | { ok: true; mode: "link" | "restore" | "switch"; linked: LinkedAccountInfo }
  | { ok: false; conflict?: boolean; displayHint?: string; error: string }
> {
  if (!isDesktop()) {
    return { ok: false, error: "Account linking requires the Windows desktop app." };
  }

  const base = resolveOAuthHttpBase(params.serverEndpoint);
  const cfgRes = await fetchWithTimeout(`${base}/oauth/config`).catch(() => null);
  if (!cfgRes) {
    return {
      ok: false,
      error: "Could not reach the sync server. Check your connection and try again.",
    };
  }
  const cfg = (await cfgRes.json().catch(() => null)) as {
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

  if (params.mode !== "restore") {
    const vault = await safeInvoke<{ watcherId?: string; watcher_id?: string } | null>(
      "presence_get_exportable_vault_identity",
    );
    if (!vault) {
      return { ok: false, error: "Local watcher identity is not ready yet." };
    }
    watcherId = (vault.watcher_id ?? vault.watcherId ?? "").trim().toLowerCase();
    vaultPayload = vault;
    backupPayload = buildBackupEnvelopeJson(params.appVersion);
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
    vaultPayload?: unknown;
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
    await safeInvoke("presence_restore_vault_identity", { vault: exJson.vaultPayload });
    if (typeof exJson.backupPayload === "string" && exJson.backupPayload.trim()) {
      const summary = parseAndValidateBackup(exJson.backupPayload);
      await applyBackupEnvelope(summary.envelope, "replace");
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
        inRoom:
          friendsState.presencePrivacy === "public" &&
          appState.screen === "room" &&
          Boolean(appState.roomCode),
        invisible: friendsState.presencePrivacy === "invisible",
        mediaLabel: "",
        muted: invitesMuted,
        dmMuted: friendsState.dmMuted,
      }).catch(() => undefined);
    } else {
      await presenceReconnect().catch(() => undefined);
    }
    const linked: LinkedAccountInfo = {
      provider: params.provider,
      subject: exJson.subject || "",
      displayHint: exJson.displayHint || "",
      watcherId: exJson.watcherId || "",
      syncToken: typeof exJson.syncToken === "string" ? exJson.syncToken : undefined,
      updatedAt: exJson.updatedAt || Date.now(),
    };
    writeLinkedAccount(linked);
    return { ok: true, mode: "restore", linked };
  }

  const linked = exJson.linked!;
  writeLinkedAccount(linked);
  return { ok: true, mode: params.mode, linked };
}

export async function syncLinkedAccountBackup(
  serverEndpoint: string,
  appVersion: string,
): Promise<LinkedAccountInfo> {
  const linked = readLinkedAccount();
  if (!linked) {
    throw new Error("No linked account.");
  }
  const base = resolveOAuthHttpBase(serverEndpoint);
  const vault = await safeInvoke("presence_get_exportable_vault_identity");
  const backupPayload = buildBackupEnvelopeJson(appVersion);
  const res = await fetchWithTimeout(`${base}/oauth/sync`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(linked.syncToken ? { "X-Epilod-OAuth-Token": linked.syncToken } : {}),
    },
    body: JSON.stringify({
      provider: linked.provider,
      subject: linked.subject,
      watcherId: linked.watcherId,
      syncToken: linked.syncToken,
      vaultPayload: vault,
      backupPayload,
    }),
  });
  const json = (await res.json().catch(() => null)) as { ok?: boolean; updatedAt?: number; error?: string } | null;
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || "Could not sync cloud backup.");
  }
  const next = { ...linked, updatedAt: json.updatedAt || Date.now() };
  writeLinkedAccount(next);
  return next;
}

export async function unlinkLinkedAccount(serverEndpoint: string): Promise<void> {
  const linked = readLinkedAccount();
  if (!linked) return;
  const base = resolveOAuthHttpBase(serverEndpoint);
  await fetchWithTimeout(`${base}/oauth/unlink`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(linked.syncToken ? { "X-Epilod-OAuth-Token": linked.syncToken } : {}),
    },
    body: JSON.stringify({
      provider: linked.provider,
      subject: linked.subject,
      watcherId: linked.watcherId,
      syncToken: linked.syncToken,
    }),
  }).catch(() => undefined);
  writeLinkedAccount(null);
}
