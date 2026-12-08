export { RoomDO } from "./room.js";
export { PresenceDO } from "./presence.js";

const MAX_PEEK_ROOMS = 8;
const MAX_PRESENCE_PEEK = 16;
const TEXT_ENCODER = new TextEncoder();
const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/i;
const HEX32_RE = /^[0-9a-f]{32}$/i;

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

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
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
    if (request.method !== "GET") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
    }

    const url = new URL(request.url);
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

      const entries = await Promise.all(
        rooms.map(async (room) => {
          try {
            const stub = getRoomStub(env, room, request);
            const proof = roomProofMap.get(room) || null;
            const info = await stub.peek(proof);
            return [room, info];
          } catch {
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

      const entries = await Promise.all(
        validPairs.map(async ([id, cap]) => {
          try {
            const stub = getPresenceStub(env, id, request);
            const info = await stub.peekPresence(cap);
            return [id, { online: Boolean(info?.online), inRoom: Boolean(info?.inRoom) }];
          } catch {
            return [id, { online: false, inRoom: false }];
          }
        })
      );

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
      const stub = getPresenceStub(env, id, request);
      return stub.fetch(request);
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

      const stub = getRoomStub(env, room, request);
      return stub.fetch(fwdReq);
    }

    return jsonResponse({ ok: false, error: "Not found" }, 404);
  },
};
