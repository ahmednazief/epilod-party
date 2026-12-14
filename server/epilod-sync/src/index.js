export { RoomDO } from "./room.js";
export { PresenceDO } from "./presence.js";
export { SquadDO } from "./squad.js";
import {
  constantTimeEqual,
  renderDiagAdminAppJs,
  renderDiagAdminDashboardHtml,
  sanitizeAndValidateReport,
} from "./diag.js";

const MAX_PEEK_ROOMS = 8;
const PEEK_CACHE_TTL_MS = 15_000;
const PEEK_CACHE_MAX_ENTRIES = 500;
const peekCache = new Map();
const presencePeekCache = new Map();
const MAX_PRESENCE_PEEK = 16;

function isQuotaExceededError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  return msg.includes("exceeded") || msg.includes("quota") || msg.includes("free tier");
}

function setBoundedCache(cache, key, value, nowMs) {
  if (cache.size >= PEEK_CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, { value, cachedAt: nowMs });
}

export function _resetPeekCachesForTests() {
  peekCache.clear();
  presencePeekCache.clear();
}
const MAX_OAUTH_BODY_BYTES = 1024 * 1024;
const MAX_OAUTH_DEVICES = 8;
const OAUTH_SIG_MAX_SKEW_MS = 5 * 60_000;
const TEXT_ENCODER = new TextEncoder();
const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/i;
const HEX32_RE = /^[0-9a-f]{32}$/i;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const HEX128_RE = /^[0-9a-f]{128}$/i;

const CONTINENT_TO_HINT = {
  EU: "weur",
  NA: "enam",
  AS: "apac",
  OC: "oc",
  SA: "sam",
  AF: "afr",
};

export function pickLocationHint(request) {
  const continent = request?.cf?.continent;
  if (typeof continent === "string" && CONTINENT_TO_HINT[continent]) {
    return CONTINENT_TO_HINT[continent];
  }
  return undefined;
}

function getRoomStub(env, room, request) {
  const hint = pickLocationHint(request);
  if (hint) {
    return env.ROOMS.get(env.ROOMS.idFromName(room), { locationHint: hint });
  }
  return env.ROOMS.getByName(room);
}

function getPresenceStub(env, id, request) {
  const hint = pickLocationHint(request);
  if (hint) {
    return env.PRESENCE.get(env.PRESENCE.idFromName(id), { locationHint: hint });
  }
  return env.PRESENCE.getByName(id);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function randomHexBytes(byteCount = 32) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function hashClientIp(ip) {
  const data = TEXT_ENCODER.encode("epilod-ip-v1:" + (ip || "unknown"));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sanitizeRoomId(raw) {
  if (typeof raw !== "string") return "";
  const clean = raw
    .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, "")
    .trim();
  if (!clean || clean.length > 64) return "";
  return clean;
}

function resolveAllowedCorsOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  return isAllowedWsOrigin(request) ? origin.trim() : null;
}

async function verifyOAuthEd25519({ pubkeyHex, sigHex, mode, provider, watcherId, ts, nowMs }) {
  if (
    !HEX64_RE.test(pubkeyHex) ||
    !HEX128_RE.test(sigHex) ||
    !WATCHER_ID_RE.test(watcherId) ||
    !Number.isFinite(ts) ||
    Math.abs(nowMs - ts) > OAUTH_SIG_MAX_SKEW_MS
  ) {
    return false;
  }
  try {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      bytes[i] = parseInt(pubkeyHex.slice(i * 2, i * 2 + 2), 16);
    }
    const sigBytes = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      sigBytes[i] = parseInt(sigHex.slice(i * 2, i * 2 + 2), 16);
    }
    const key = await crypto.subtle.importKey("raw", bytes, { name: "Ed25519" }, false, ["verify"]);
    const msg = TEXT_ENCODER.encode(`epilod-oauth-v1:${mode}:${provider}:${watcherId}:${ts}`);
    return await crypto.subtle.verify("Ed25519", key, sigBytes, msg);
  } catch {
    return false;
  }
}

function addOAuthDeviceToken(existing, deviceId, tokenHash, nowMs) {
  const prevMap =
    existing && existing.syncTokenHashes && typeof existing.syncTokenHashes === "object"
      ? { ...existing.syncTokenHashes }
      : {};
  if (existing?.syncTokenHash && !prevMap.legacy) {
    prevMap.legacy = { hash: existing.syncTokenHash, updatedAt: existing.updatedAt || nowMs };
  }
  prevMap[deviceId] = { hash: tokenHash, updatedAt: nowMs };
  const entries = Object.entries(prevMap)
    .sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0))
    .slice(0, MAX_OAUTH_DEVICES);
  return Object.fromEntries(entries);
}

function verifyOAuthDeviceToken(existing, providedHash) {
  if (!existing || !providedHash) return false;
  if (existing.syncTokenHash && constantTimeEqualHex(providedHash, existing.syncTokenHash)) {
    return true;
  }
  const map = existing.syncTokenHashes;
  if (map && typeof map === "object") {
    for (const entry of Object.values(map)) {
      if (entry?.hash && constantTimeEqualHex(providedHash, String(entry.hash))) {
        return true;
      }
    }
  }
  return false;
}

function jsonResponse(body, status = 200, extraHeaders = {}, corsOrigin = null) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extraHeaders,
  };
  if (corsOrigin) {
    headers["Access-Control-Allow-Origin"] = corsOrigin;
    headers["Vary"] = "Origin";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

// Per-IP edge rate limit (Workers Rate Limiting binding) with bounded in-isolate fallback
// if the binding is unavailable or errors, preventing silent unlimited fail-open.
const FALLBACK_RL_CFG = {
  ws: { max: 120, windowMs: 60_000 },
  peek: { max: 60, windowMs: 60_000 },
};
const FALLBACK_RL_MAP = new Map();
const MAX_FALLBACK_RL_KEYS = 2048;
let lastRlErrorLogAt = 0;

function checkFallbackRateLimit(key, kind, nowMs = Date.now()) {
  const cfg = FALLBACK_RL_CFG[kind] || FALLBACK_RL_CFG.peek;
  if (FALLBACK_RL_MAP.size >= MAX_FALLBACK_RL_KEYS) {
    for (const [k, entry] of FALLBACK_RL_MAP) {
      if (nowMs - entry.windowStart >= cfg.windowMs) {
        FALLBACK_RL_MAP.delete(k);
      }
      if (FALLBACK_RL_MAP.size < MAX_FALLBACK_RL_KEYS) break;
    }
    if (FALLBACK_RL_MAP.size >= MAX_FALLBACK_RL_KEYS) {
      const oldest = FALLBACK_RL_MAP.keys().next().value;
      if (oldest) FALLBACK_RL_MAP.delete(oldest);
    }
  }
  const mapKey = `${kind}:${key}`;
  let entry = FALLBACK_RL_MAP.get(mapKey);
  if (!entry || nowMs - entry.windowStart >= cfg.windowMs) {
    entry = { windowStart: nowMs, count: 0 };
    FALLBACK_RL_MAP.set(mapKey, entry);
  }
  if (entry.count >= cfg.max) {
    return true;
  }
  entry.count += 1;
  return false;
}

function isAllowedWsOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return true; // Native desktop / non-browser clients send no Origin header
  const low = origin.trim().toLowerCase();
  return (
    low === "tauri://localhost" ||
    low === "https://tauri.localhost" ||
    low === "http://tauri.localhost" ||
    low === "http://localhost:1420" ||
    low === "http://127.0.0.1:1420"
  );
}

async function isRateLimited(request, env, kind) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ipKey = await hashClientIp(ip);
  const limiter = kind === "ws" && env.RL_WS ? env.RL_WS : env.RL;
  if (!limiter) {
    return checkFallbackRateLimit(ipKey, kind);
  }
  try {
    const { success } = await limiter.limit({ key: kind + ":" + ip });
    return !success;
  } catch (err) {
    const nowMs = Date.now();
    if (nowMs - lastRlErrorLogAt >= 30_000) {
      lastRlErrorLogAt = nowMs;
      try {
        console.log(
          JSON.stringify({
            level: "warn",
            event: "rate_limiter.fallback",
            kind,
            error: String(err?.name || "Error"),
            ts: nowMs,
          }),
        );
      } catch {}
    }
    return checkFallbackRateLimit(ipKey, kind, nowMs);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const corsOrigin = resolveAllowedCorsOrigin(request);
    if (request.method === "OPTIONS" && (url.pathname.startsWith("/oauth/") || url.pathname === "/squad")) {
      if (request.headers.get("Origin") && !corsOrigin) {
        return jsonResponse({ ok: false, error: "Forbidden origin" }, 403);
      }
      const headers = {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-Epilod-OAuth-Token, X-Squad-Token, Authorization",
        "Access-Control-Max-Age": "86400",
      };
      if (corsOrigin) {
        headers["Access-Control-Allow-Origin"] = corsOrigin;
        headers["Vary"] = "Origin";
      }
      return new Response(null, { status: 204, headers });
    }
    const isAllowedWrite =
      (request.method === "POST" &&
        (url.pathname === "/oauth/exchange" ||
          url.pathname === "/oauth/sync" ||
          url.pathname === "/oauth/unlink" ||
          url.pathname === "/squad" ||
          url.pathname === "/diag/report")) ||
      (request.method === "DELETE" &&
        (url.pathname === "/diag/admin/incident" || url.pathname === "/diag/admin/prune"));
    if (request.method !== "GET" && !isAllowedWrite) {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
    }

    if (url.href.length > 2048) {
      return jsonResponse({ ok: false, error: "URL too long" }, 414);
    }

    if (url.pathname === "/health") {
      return jsonResponse({ ok: true, service: "epilod-sync", version: 1 });
    }

    if (url.pathname === "/peek") {
      if (await isRateLimited(request, env, "peek")) {
        return jsonResponse({ ok: false, error: "Rate limited" }, 429, { "Retry-After": "30" });
      }
      const repeated = url.searchParams.getAll("room").map(sanitizeRoomId).filter(Boolean);
      const commaList = (url.searchParams.get("rooms") || "")
        .split(",")
        .map(sanitizeRoomId)
        .filter(Boolean);
      const rawRooms = [...repeated, ...commaList];
      const proofsParam = url.searchParams.get("proofs") || "";
      const proofList = proofsParam ? proofsParam.split(",") : [];
      const roomProofMap = new Map();
      for (let i = 0; i < rawRooms.length; i++) {
        const r = rawRooms[i];
        if (!roomProofMap.has(r)) {
          roomProofMap.set(r, proofList[i] || url.searchParams.get("proof") || null);
        } else if (!roomProofMap.get(r) && proofList[i]) {
          roomProofMap.set(r, proofList[i]);
        }
        if (roomProofMap.size >= MAX_PEEK_ROOMS) break;
      }
      const rooms = Array.from(roomProofMap.keys());

      if (rooms.length === 0) {
        return jsonResponse({ ok: true, rooms: {} });
      }

      const nowMs = Date.now();
      let quotaExceeded = false;
      const entries = await Promise.all(
        rooms.map(async (room) => {
          const proof = roomProofMap.get(room) || null;
          const cacheKey = `${room}:${proof || ""}`;
          const cached = peekCache.get(cacheKey);
          if (cached && nowMs - cached.cachedAt < PEEK_CACHE_TTL_MS) {
            return [room, cached.value];
          }
          try {
            const stub = getRoomStub(env, room, request);
            const info = await stub.peek(proof);
            setBoundedCache(peekCache, cacheKey, info, nowMs);
            return [room, info];
          } catch (err) {
            if (isQuotaExceededError(err)) {
              quotaExceeded = true;
            }
            return [
              room,
              {
                onlineCount: 0,
                usernamesPreview: [],
                peersPreview: [],
                activeMediaHint: null,
                locked: false,
              },
            ];
          }
        })
      );

      if (quotaExceeded) {
        return jsonResponse(
          { ok: false, error: "Service capacity temporarily exceeded" },
          503,
          { "Retry-After": "60" },
        );
      }

      return jsonResponse({ ok: true, rooms: Object.fromEntries(entries) });
    }

    if (url.pathname === "/presence-peek") {
      if (await isRateLimited(request, env, "peek")) {
        return jsonResponse({ ok: false, error: "Rate limited" }, 429, { "Retry-After": "30" });
      }
      const rawPairs = (url.searchParams.get("peers") || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const validPairs = [];
      const seenIds = new Set();
      for (const pair of rawPairs) {
        const colonIdx = pair.indexOf(":");
        if (colonIdx <= 0) continue;
        const id = pair.slice(0, colonIdx).toLowerCase();
        const cap = pair.slice(colonIdx + 1).toLowerCase();
        if (!WATCHER_ID_RE.test(id) || !HEX32_RE.test(cap) || seenIds.has(id)) continue;
        seenIds.add(id);
        validPairs.push([id, cap]);
        if (validPairs.length >= MAX_PRESENCE_PEEK) break;
      }

      if (validPairs.length === 0) {
        return jsonResponse({ ok: true, peers: {} });
      }

      const nowMs = Date.now();
      let quotaExceeded = false;
      const entries = await Promise.all(
        validPairs.map(async ([id, cap]) => {
          const cacheKey = `${id}:${cap}`;
          const cached = presencePeekCache.get(cacheKey);
          if (cached && nowMs - cached.cachedAt < PEEK_CACHE_TTL_MS) {
            return [id, cached.value];
          }
          try {
            const stub = getPresenceStub(env, id, request);
            const info = await stub.peekPresence(cap);
            const val = { online: Boolean(info?.online), inRoom: Boolean(info?.inRoom) };
            setBoundedCache(presencePeekCache, cacheKey, val, nowMs);
            return [id, val];
          } catch (err) {
            if (isQuotaExceededError(err)) {
              quotaExceeded = true;
            }
            return [id, { online: false, inRoom: false }];
          }
        })
      );

      if (quotaExceeded) {
        return jsonResponse(
          { ok: false, error: "Service capacity temporarily exceeded" },
          503,
          { "Retry-After": "60" },
        );
      }

      return jsonResponse({ ok: true, peers: Object.fromEntries(entries) });
    }

    if (url.pathname === "/presence") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return jsonResponse({ ok: false, error: "WebSocket upgrade required" }, 426);
      }
      if (!isAllowedWsOrigin(request)) {
        return jsonResponse({ ok: false, error: "Forbidden origin" }, 403);
      }
      if (url.searchParams.get("v") !== "1") {
        return jsonResponse({ ok: false, error: "Unsupported protocol version" }, 400);
      }
      const id = (url.searchParams.get("id") || "").trim().toLowerCase();
      if (!WATCHER_ID_RE.test(id)) {
        return jsonResponse({ ok: false, error: "Invalid watcher identifier" }, 400);
      }
      if (await isRateLimited(request, env, "ws")) {
        return jsonResponse({ ok: false, error: "Rate limited" }, 429, { "Retry-After": "30" });
      }
      try {
        const stub = getPresenceStub(env, id, request);
        return await stub.fetch(request);
      } catch (err) {
        if (isQuotaExceededError(err)) {
          return jsonResponse(
            { ok: false, error: "Service capacity temporarily exceeded" },
            503,
            { "Retry-After": "60" },
          );
        }
        throw err;
      }
    }

    if (url.pathname === "/ws" || url.pathname === "/watch") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return jsonResponse({ ok: false, error: "WebSocket upgrade required" }, 426);
      }
      if (!isAllowedWsOrigin(request)) {
        return jsonResponse({ ok: false, error: "Forbidden origin" }, 403);
      }
      const version = url.searchParams.get("v");
      if (version !== "1") {
        return jsonResponse({ ok: false, error: "Unsupported protocol version" }, 400);
      }
      const room = sanitizeRoomId(url.searchParams.get("room") || "");
      if (!room) {
        return jsonResponse({ ok: false, error: "Invalid room identifier" }, 400);
      }
      if (await isRateLimited(request, env, "ws")) {
        return jsonResponse({ ok: false, error: "Rate limited" }, 429, { "Retry-After": "30" });
      }

      const clientIpHash = await hashClientIp(request.headers.get("CF-Connecting-IP") || "unknown");
      const headers = new Headers(request.headers);
      headers.set("X-Epilod-Client", clientIpHash);
      const fwdReq = new Request(request.url, { headers, method: request.method });

      try {
        const stub = getRoomStub(env, room, request);
        return await stub.fetch(fwdReq);
      } catch (err) {
        if (isQuotaExceededError(err)) {
          return jsonResponse(
            { ok: false, error: "Service capacity temporarily exceeded" },
            503,
            { "Retry-After": "60" },
          );
        }
        throw err;
      }
    }

    if (url.pathname === "/oauth/config" && request.method === "GET") {
      const googleClientId = typeof env.GOOGLE_OAUTH_CLIENT_ID === "string" ? env.GOOGLE_OAUTH_CLIENT_ID.trim() : "";
      const discordClientId = typeof env.DISCORD_OAUTH_CLIENT_ID === "string" ? env.DISCORD_OAUTH_CLIENT_ID.trim() : "";
      return jsonResponse({
        ok: true,
        googleEnabled: Boolean(googleClientId),
        discordEnabled: Boolean(discordClientId),
        googleClientId,
        discordClientId,
      }, 200, {}, corsOrigin);
    }

    if (url.pathname === "/oauth/exchange" && request.method === "POST") {
      if (await isRateLimited(request, env, "peek")) {
        return jsonResponse({ ok: false, error: "Rate limited" }, 429, { "Retry-After": "30" }, corsOrigin);
      }
      const rawText = await request.text();
      if (TEXT_ENCODER.encode(rawText).length > MAX_OAUTH_BODY_BYTES) {
        return jsonResponse({ ok: false, error: "Payload too large" }, 413, {}, corsOrigin);
      }
      let body;
      try {
        body = JSON.parse(rawText);
      } catch {
        return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400, {}, corsOrigin);
      }
      const provider = body?.provider === "google" || body?.provider === "discord" ? body.provider : "";
      const mode =
        body?.mode === "link" || body?.mode === "restore" || body?.mode === "switch"
          ? body.mode
          : "link";
      const code = typeof body?.code === "string" ? body.code.trim() : "";
      const codeVerifier = typeof body?.codeVerifier === "string" ? body.codeVerifier.trim() : "";
      const redirectUri = typeof body?.redirectUri === "string" ? body.redirectUri.trim() : "";
      const watcherId = typeof body?.watcherId === "string" ? body.watcherId.trim().toLowerCase() : "";

      if (!provider || !code || !codeVerifier) {
        return jsonResponse({ ok: false, error: "Missing OAuth parameters" }, 400, {}, corsOrigin);
      }
      if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/auth\/callback$/i.test(redirectUri)) {
        return jsonResponse({ ok: false, error: "Invalid redirect URI" }, 400, {}, corsOrigin);
      }

      const clientId =
        provider === "google"
          ? (typeof env.GOOGLE_OAUTH_CLIENT_ID === "string" ? env.GOOGLE_OAUTH_CLIENT_ID.trim() : "")
          : (typeof env.DISCORD_OAUTH_CLIENT_ID === "string" ? env.DISCORD_OAUTH_CLIENT_ID.trim() : "");
      const clientSecret =
        provider === "google"
          ? (typeof env.GOOGLE_OAUTH_CLIENT_SECRET === "string" ? env.GOOGLE_OAUTH_CLIENT_SECRET.trim() : "")
          : (typeof env.DISCORD_OAUTH_CLIENT_SECRET === "string" ? env.DISCORD_OAUTH_CLIENT_SECRET.trim() : "");

      if (!clientId) {
        return jsonResponse(
          {
            ok: false,
            code: "not_configured",
            error: `${provider === "google" ? "Google" : "Discord"} sign-in is not configured on this server yet.`,
          },
          501,
          {},
          corsOrigin,
        );
      }

      let subject = "";
      let displayHint = "";
      try {
        if (provider === "google") {
          const tokenParams = new URLSearchParams({
            client_id: clientId,
            code,
            code_verifier: codeVerifier,
            grant_type: "authorization_code",
            redirect_uri: redirectUri,
          });
          if (clientSecret) tokenParams.set("client_secret", clientSecret);
          const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: tokenParams.toString(),
          });
          const tokenJson = await tokenRes.json().catch(() => null);
          const accessToken = tokenJson?.access_token;
          if (!tokenRes.ok || !accessToken) {
            return jsonResponse({ ok: false, error: "Google token exchange failed" }, 401, {}, corsOrigin);
          }
          const userRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          const userJson = await userRes.json().catch(() => null);
          subject = typeof userJson?.sub === "string" ? userJson.sub.trim() : "";
          displayHint =
            (typeof userJson?.email === "string" && userJson.email.trim()) ||
            (typeof userJson?.name === "string" && userJson.name.trim()) ||
            "Google account";
        } else {
          const tokenParams = new URLSearchParams({
            client_id: clientId,
            code,
            code_verifier: codeVerifier,
            grant_type: "authorization_code",
            redirect_uri: redirectUri,
          });
          if (clientSecret) tokenParams.set("client_secret", clientSecret);
          const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: tokenParams.toString(),
          });
          const tokenJson = await tokenRes.json().catch(() => null);
          const accessToken = tokenJson?.access_token;
          if (!tokenRes.ok || !accessToken) {
            return jsonResponse({ ok: false, error: "Discord token exchange failed" }, 401, {}, corsOrigin);
          }
          const userRes = await fetch("https://discord.com/api/users/@me", {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          const userJson = await userRes.json().catch(() => null);
          subject = typeof userJson?.id === "string" ? userJson.id.trim() : "";
          const uname = typeof userJson?.username === "string" ? userJson.username.trim() : "";
          const globalName = typeof userJson?.global_name === "string" ? userJson.global_name.trim() : "";
          displayHint = globalName || uname || "Discord account";
        }
      } catch {
        return jsonResponse({ ok: false, error: "OAuth provider request failed" }, 502, {}, corsOrigin);
      }

      if (!subject) {
        return jsonResponse({ ok: false, error: "Could not verify account identity" }, 401, {}, corsOrigin);
      }

      const bindingStub = getPresenceStub(env, `oauth:${provider}:${subject}`, request);
      const existing = await bindingStub.oauthGetBinding();

      if (mode === "restore") {
        if (!existing || !existing.vaultPayload) {
          return jsonResponse(
            { ok: false, error: "No Epilod account is linked to this sign-in yet." },
            404,
            {},
            corsOrigin,
          );
        }
        const nowMs = Date.now();
        const syncToken = randomHexBytes(32);
        const syncTokenHash = await sha256Hex(syncToken);
        const deviceId = typeof body?.deviceId === "string" && body.deviceId.trim()
          ? body.deviceId.trim().slice(0, 64)
          : `dev_${syncTokenHash.slice(0, 12)}`;
        const syncTokenHashes = addOAuthDeviceToken(existing, deviceId, syncTokenHash, nowMs);
        await bindingStub.oauthSetBinding({
          ...existing,
          syncTokenHash,
          syncTokenHashes,
        });
        return jsonResponse({
          ok: true,
          restored: true,
          provider,
          subject,
          displayHint: existing.displayHint || displayHint,
          watcherId: existing.watcherId,
          syncToken,
          vaultPayload: existing.vaultPayload,
          backupPayload: existing.backupPayload ?? null,
          updatedAt: existing.updatedAt ?? nowMs,
        }, 200, {}, corsOrigin);
      }

      if (!WATCHER_ID_RE.test(watcherId) || !body?.vaultPayload || typeof body.vaultPayload !== "object") {
        return jsonResponse({ ok: false, error: "Invalid local watcher identity" }, 400, {}, corsOrigin);
      }
      if (typeof body.vaultPayload.ed25519_seed_hex === "string" || typeof body.vaultPayload.ed25519SeedHex === "string") {
        return jsonResponse({ ok: false, error: "Unencrypted vault payloads are rejected" }, 400, {}, corsOrigin);
      }
      const nowMs = Date.now();
      const validSig = await verifyOAuthEd25519({
        pubkeyHex: typeof body?.pubkey === "string" ? body.pubkey.trim().toLowerCase() : "",
        sigHex: typeof body?.sig === "string" ? body.sig.trim().toLowerCase() : "",
        mode,
        provider,
        watcherId,
        ts: Number(body?.ts),
        nowMs,
      });
      if (!validSig) {
        return jsonResponse({ ok: false, error: "Invalid watcher signature proof" }, 403, {}, corsOrigin);
      }
      const pubkeyHex = typeof body?.pubkey === "string" ? body.pubkey.trim().toLowerCase() : "";
      const boundPubkey = await getPresenceStub(env, watcherId, request).getBoundPubkey().catch(() => null);
      if (boundPubkey && !constantTimeEqualHex(boundPubkey, pubkeyHex)) {
        return jsonResponse({ ok: false, error: "Watcher identity key mismatch" }, 403, {}, corsOrigin);
      }
      if (existing && existing.watcherId && existing.watcherId !== watcherId && mode !== "switch") {
        return jsonResponse(
          {
            ok: false,
            conflict: true,
            provider,
            displayHint: existing.displayHint || displayHint,
            existingWatcherId: existing.watcherId,
          },
          409,
          {},
          corsOrigin,
        );
      }

      const syncToken = randomHexBytes(32);
      const syncTokenHash = await sha256Hex(syncToken);
      const deviceId = typeof body?.deviceId === "string" && body.deviceId.trim()
        ? body.deviceId.trim().slice(0, 64)
        : `dev_${syncTokenHash.slice(0, 12)}`;
      const syncTokenHashes = addOAuthDeviceToken(existing, deviceId, syncTokenHash, nowMs);
      await bindingStub.oauthSetBinding({
        provider,
        subject,
        displayHint,
        watcherId,
        syncTokenHash,
        syncTokenHashes,
        vaultPayload: body.vaultPayload,
        backupPayload: body.backupPayload ?? null,
        updatedAt: nowMs,
      });

      return jsonResponse({
        ok: true,
        syncToken,
        linked: {
          provider,
          subject,
          displayHint,
          watcherId,
          syncToken,
          updatedAt: nowMs,
        },
      }, 200, {}, corsOrigin);
    }

    if (url.pathname === "/oauth/sync" && request.method === "POST") {
      if (await isRateLimited(request, env, "peek")) {
        return jsonResponse({ ok: false, error: "Rate limited" }, 429, { "Retry-After": "30" }, corsOrigin);
      }
      const rawText = await request.text();
      if (TEXT_ENCODER.encode(rawText).length > MAX_OAUTH_BODY_BYTES) {
        return jsonResponse({ ok: false, error: "Payload too large" }, 413, {}, corsOrigin);
      }
      let body;
      try {
        body = JSON.parse(rawText);
      } catch {
        return jsonResponse({ ok: false, error: "Invalid JSON" }, 400, {}, corsOrigin);
      }
      const provider = body?.provider === "google" || body?.provider === "discord" ? body.provider : "";
      const subject = typeof body?.subject === "string" ? body.subject.trim() : "";
      const watcherId = typeof body?.watcherId === "string" ? body.watcherId.trim().toLowerCase() : "";
      const syncToken =
        (request.headers.get("X-Epilod-OAuth-Token") || "").trim() ||
        (typeof body?.syncToken === "string" ? body.syncToken.trim() : "");
      if (!provider || !subject || !WATCHER_ID_RE.test(watcherId)) {
        return jsonResponse({ ok: false, error: "Invalid sync request" }, 400, {}, corsOrigin);
      }
      if (!syncToken) {
        return jsonResponse({ ok: false, error: "Missing OAuth sync token" }, 401, {}, corsOrigin);
      }
      if (body?.vaultPayload && (typeof body.vaultPayload.ed25519_seed_hex === "string" || typeof body.vaultPayload.ed25519SeedHex === "string")) {
        return jsonResponse({ ok: false, error: "Unencrypted vault payloads are rejected" }, 400, {}, corsOrigin);
      }
      const bindingStub = getPresenceStub(env, `oauth:${provider}:${subject}`, request);
      const existing = await bindingStub.oauthGetBinding();
      if (!existing || existing.watcherId !== watcherId) {
        return jsonResponse({ ok: false, error: "Account binding mismatch" }, 403, {}, corsOrigin);
      }
      const providedHash = await sha256Hex(syncToken);
      if (!verifyOAuthDeviceToken(existing, providedHash)) {
        return jsonResponse({ ok: false, error: "Invalid OAuth sync token" }, 403, {}, corsOrigin);
      }
      const nowMs = Date.now();
      await bindingStub.oauthSetBinding({
        ...existing,
        vaultPayload: body?.vaultPayload ?? existing.vaultPayload,
        backupPayload: body?.backupPayload ?? existing.backupPayload,
        updatedAt: nowMs,
      });
      return jsonResponse({ ok: true, updatedAt: nowMs }, 200, {}, corsOrigin);
    }

    if (url.pathname === "/oauth/unlink" && request.method === "POST") {
      if (await isRateLimited(request, env, "peek")) {
        return jsonResponse({ ok: false, error: "Rate limited" }, 429, { "Retry-After": "30" }, corsOrigin);
      }
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: "Invalid JSON" }, 400, {}, corsOrigin);
      }
      const provider = body?.provider === "google" || body?.provider === "discord" ? body.provider : "";
      const subject = typeof body?.subject === "string" ? body.subject.trim() : "";
      const watcherId = typeof body?.watcherId === "string" ? body.watcherId.trim().toLowerCase() : "";
      const syncToken =
        (request.headers.get("X-Epilod-OAuth-Token") || "").trim() ||
        (typeof body?.syncToken === "string" ? body.syncToken.trim() : "");
      if (!provider || !subject || !WATCHER_ID_RE.test(watcherId)) {
        return jsonResponse({ ok: false, error: "Invalid unlink request" }, 400, {}, corsOrigin);
      }
      const bindingStub = getPresenceStub(env, `oauth:${provider}:${subject}`, request);
      const existing = await bindingStub.oauthGetBinding();
      if (!existing) {
        return jsonResponse({ ok: true }, 200, {}, corsOrigin);
      }
      if (existing.watcherId !== watcherId) {
        return jsonResponse({ ok: false, error: "Account binding mismatch" }, 403, {}, corsOrigin);
      }
      if (!syncToken || (!existing.syncTokenHash && !existing.syncTokenHashes)) {
        return jsonResponse({ ok: false, error: "Missing OAuth sync token" }, 401, {}, corsOrigin);
      }
      const providedHash = await sha256Hex(syncToken);
      if (!verifyOAuthDeviceToken(existing, providedHash)) {
        return jsonResponse({ ok: false, error: "Invalid OAuth sync token" }, 403, {}, corsOrigin);
      }
      await bindingStub.oauthClearBinding();
      return jsonResponse({ ok: true }, 200, {}, corsOrigin);
    }

    if (url.pathname === "/squad") {
      if (await isRateLimited(request, env, "peek")) {
        return jsonResponse({ ok: false, error: "Rate limited" }, 429, { "Retry-After": "30" }, corsOrigin);
      }
      const squadId = (url.searchParams.get("id") || "").trim();
      if (!/^[a-z0-9_-]{4,40}$/i.test(squadId)) {
        return jsonResponse({ ok: false, error: "Invalid squad id" }, 400, {}, corsOrigin);
      }
      const stub = env.SQUAD.getByName(squadId);
      const fwdHeaders = new Headers(request.headers);
      if (corsOrigin) {
        fwdHeaders.set("X-Epilod-Cors-Origin", corsOrigin);
      } else {
        fwdHeaders.delete("X-Epilod-Cors-Origin");
      }
      try {
        return await stub.fetch(new Request(request, { headers: fwdHeaders }));
      } catch (err) {
        if (isQuotaExceededError(err)) {
          return jsonResponse(
            { ok: false, error: "Service capacity temporarily exceeded" },
            503,
            { "Retry-After": "60" },
            corsOrigin,
          );
        }
        throw err;
      }
    }

    if (url.pathname === "/diag/report" && request.method === "POST") {
      const appHeader = request.headers.get("X-Epilod-App") || "";
      if (!appHeader.startsWith("EpilodParty/")) {
        return jsonResponse({ ok: false, error: "Unauthorized application identity" }, 401);
      }
      if (await isRateLimited(request, env, "peek")) {
        return jsonResponse({ ok: false, error: "Rate limited" }, 429, { "Retry-After": "30" });
      }
      const rawText = await request.text();
      if (TEXT_ENCODER.encode(rawText).length > 64 * 1024) {
        return jsonResponse({ ok: false, error: "Payload too large" }, 413);
      }
      let body;
      try {
        body = JSON.parse(rawText);
      } catch {
        return jsonResponse({ ok: false, error: "Invalid JSON" }, 400);
      }
      const rawList = Array.isArray(body?.reports) ? body.reports : body?.report ? [body.report] : [];
      if (rawList.length === 0 || rawList.length > 10) {
        return jsonResponse({ ok: false, error: "Batch must contain 1..10 reports" }, 400);
      }
      const sanitized = [];
      for (const item of rawList) {
        const res = sanitizeAndValidateReport(item);
        if (!res.ok) {
          return jsonResponse({ ok: false, error: res.error }, 400);
        }
        sanitized.push(res.report);
      }
      const clientIpHash = await hashClientIp(request.headers.get("CF-Connecting-IP") || "unknown");
      const diagStub = getPresenceStub(env, "__error_reports_v1__", request);
      const maxStored = Number(env?.DIAG_MAX_REPORTS) > 0 ? Number(env.DIAG_MAX_REPORTS) : 5000;
      const retentionDays = Number(env?.DIAG_RETENTION_DAYS) > 0 ? Number(env.DIAG_RETENTION_DAYS) : 30;
      try {
        const out = await diagStub.ingestDiagBatch({
          reports: sanitized,
          diagToken: typeof body?.diagToken === "string" ? body.diagToken : "",
          tokenSessionId: typeof body?.sessionId === "string" ? body.sessionId : "",
          tokenWatcherId: typeof body?.watcherId === "string" ? body.watcherId : undefined,
          clientIpHash,
          maxStored,
          retentionDays,
        });
        return jsonResponse(out, out.status || (out.ok ? 200 : 400));
      } catch (err) {
        if (isQuotaExceededError(err)) {
          return jsonResponse(
            { ok: false, error: "Service capacity temporarily exceeded" },
            503,
            { "Retry-After": "60" },
          );
        }
        throw err;
      }
    }

    if (url.pathname === "/diag/admin" && request.method === "GET") {
      return new Response(renderDiagAdminDashboardHtml(), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
          "X-Frame-Options": "DENY",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (url.pathname === "/diag/admin/app.js" && request.method === "GET") {
      return new Response(renderDiagAdminAppJs(), {
        status: 200,
        headers: {
          "Content-Type": "application/javascript; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (url.pathname.startsWith("/diag/admin/")) {
      if (await isRateLimited(request, env, "peek")) {
        return jsonResponse({ ok: false, error: "Rate limited" }, 429, { "Retry-After": "30" });
      }
      const configuredToken = typeof env?.DIAG_ADMIN_TOKEN === "string" ? env.DIAG_ADMIN_TOKEN.trim() : "";
      if (!configuredToken) {
        return jsonResponse({ ok: false, error: "Admin dashboard not configured" }, 503);
      }
      const provided =
        (request.headers.get("X-Epilod-Diag-Admin") || "").trim() ||
        (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
      if (!provided || !constantTimeEqual(provided, configuredToken)) {
        return jsonResponse({ ok: false, error: "Forbidden" }, 403);
      }
      const diagStub = getPresenceStub(env, "__error_reports_v1__", request);
      if (url.pathname === "/diag/admin/summary" && request.method === "GET") {
        return jsonResponse(await diagStub.diagAdminSummary());
      }
      if (url.pathname === "/diag/admin/incidents" && request.method === "GET") {
        return jsonResponse(
          await diagStub.diagAdminIncidents({
            version: url.searchParams.get("version") || "",
            category: url.searchParams.get("category") || "",
            severity: url.searchParams.get("severity") || "",
            sessionId: url.searchParams.get("sessionId") || "",
            incidentId: url.searchParams.get("incidentId") || "",
            limit: url.searchParams.get("limit") || "50",
          })
        );
      }
      if (url.pathname === "/diag/admin/incident" && request.method === "GET") {
        const res = await diagStub.diagAdminIncidentDetail(url.searchParams.get("id") || "");
        return jsonResponse(res, res.ok ? 200 : 404);
      }
      if (url.pathname === "/diag/admin/incident" && request.method === "DELETE") {
        return jsonResponse(await diagStub.diagAdminDeleteIncident(url.searchParams.get("id") || ""));
      }
      if (url.pathname === "/diag/admin/prune" && request.method === "DELETE") {
        return jsonResponse(await diagStub.diagAdminPrune(url.searchParams.get("days") || "30"));
      }
    }

    return jsonResponse({ ok: false, error: "Not found" }, 404);
  },
};
