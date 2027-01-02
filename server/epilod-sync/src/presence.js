import { DurableObject } from "cloudflare:workers";
import {
  deleteDiagIncident,
  getOrCreateDiagSecret,
  ingestDiagReports,
  initDiagSchema,
  pruneDiagReports,
  queryDiagIncidentDetail,
  queryDiagIncidents,
  queryDiagSummary,
  verifyDiagToken,
} from "./diag.js";
import { recordPresenceLifecycle } from "./telemetry.js";
import { getActiveBroadcast, getBuiltInDefaultBadge } from "./watcherModeration.js";
import { flushCfUsageCounters } from "./betaObservability.js";

const TEXT_ENCODER = new TextEncoder();
const MAX_PRESENCE_MSG_BYTES = 8192;
const MAX_PRESENCE_MEDIA_MSG_BYTES = 225 * 1024;
const MAX_OFFLINE_MEDIA_PER_USER = 3;
const OFFLINE_MEDIA_TTL_MS = 24 * 3_600_000;
const VOICE_MEDIA_TTL_MS = 30 * 60_000;
const MAX_DM_MEDIA_B64_LEN = 180_000;
const MEDIA_MIN_RATE_LIMIT = { max: 5, windowMs: 60_000 };
const MEDIA_HOUR_RATE_LIMIT = { max: 20, windowMs: 3_600_000 };
const CLOSE_FRIEND_RATE_LIMIT = { max: 15, windowMs: 60_000 };
const WATCHLIST_RATE_LIMIT = { max: 30, windowMs: 60_000 };
const MAX_SHARED_WATCHLIST = 15;

function parseSharedWatchlistJson(raw) {
  if (typeof raw !== "string" || !raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out = [];
  const seen = new Set();
  for (const item of parsed) {
    if (typeof item !== "string") continue;
    const clean = clampString(item, 48).trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_SHARED_WATCHLIST) break;
  }
  return out;
}

function applySharedWatchlistOp(items, action, title) {
  const cleanTitle = clampString(title || "", 48).trim();
  if (!cleanTitle) return items;
  const key = cleanTitle.toLowerCase();
  if (action === "add") {
    if (items.some((t) => t.toLowerCase() === key)) return items;
    return [cleanTitle, ...items].slice(0, MAX_SHARED_WATCHLIST);
  }
  if (action === "remove") {
    return items.filter((t) => t.toLowerCase() !== key);
  }
  return items;
}
const MAX_WATCHER_CONNECTIONS = 8;
const MAX_FRIENDS = 60;
const MAX_BLOCKED = 500;
const MAX_PENDING_REQUESTS = 20;
const MAX_DECLINED_REQUESTS = 100;
const MAX_OUTBOUND_REQUESTS = 50;
const MAX_ROOM_TOKENS = 10;
const MAX_OFFLINE_INBOX = 60;
const MAX_OFFLINE_INBOX_PER_SENDER = 15;
const MAX_OFFLINE_MUTATIONS = 50;
const OFFLINE_INBOX_TTL_MS = 14 * 86_400_000;
const REQUEST_TTL_MS = 30 * 86_400_000;
const DECLINE_COOLDOWN_MS = 7 * 86_400_000;
const ROOM_TOKEN_TTL_MS = 6 * 3_600_000;
const HANDLE_CLAIM_TTL_MS = 180 * 86_400_000;
const HANDLE_REFRESH_INTERVAL_MS = 7 * 86_400_000;
const AUTH_CHALLENGE_TTL_MS = 30_000;
const PRESENCE_LIVENESS_ALARM_MS = 45_000;
const PRESENCE_GHOST_IDLE_TIMEOUT_MS = 40_000;
const STATE_PUSH_DEBOUNCE_MS = 1_500;

const INVITE_RATE_LIMIT = { max: 12, windowMs: 60_000 };
const DM_RATE_LIMIT = { max: 25, windowMs: 10_000 };
const FRIEND_REQ_RATE_LIMIT = { max: 5, windowMs: 60_000 };
const RESPOND_REQ_RATE_LIMIT = { max: 20, windowMs: 60_000 };
const REMOVE_FRIEND_RATE_LIMIT = { max: 20, windowMs: 60_000 };
const AUTH_FAIL_RATE_LIMIT = { max: 10, windowMs: 60_000 };
const STATE_RATE_LIMIT = { max: 10, windowMs: 10_000 };
const EPHEMERAL_RATE_LIMIT = { max: 30, windowMs: 10_000 };
const MAX_READY_INBOX_BYTES = 180_000;
const HELLO_PEEK_TIMEOUT_MS = 1_000;
const SENDER_COOLDOWN_MS = 10_000;
const TYPING_COOLDOWN_MS = 4_000;
const KNOCK_COOLDOWN_MS = 20_000;
const DEVICE_ID_RE = /^(?:dev|pk)[_-][a-z0-9_-]{1,56}$/i;
const ACCEPT_RETRY_BASE_MS = 15_000;
const ACCEPT_RETRY_MAX_MS = 3_600_000;
const MAX_ACCEPT_RETRIES = 8;

function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([
    Promise.resolve(promise).finally(() => {
      if (timer !== null) clearTimeout(timer);
    }),
    timeout,
  ]);
}

const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const HEX128_RE = /^[0-9a-f]{128}$/i;
const HEX32_RE = /^[0-9a-f]{32}$/i;
const HEX6_RE = /^[0-9a-f]{6}$/i;
const FRIEND_TAG_RE = /^(?:[0-9a-f]{6}|[0-9a-f]{32})$/i;
const HANDLE_TAG_RE = /^\d{4}$/;

function hexToBytes(hex) {
  const clean = hex.trim().toLowerCase();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function randomHexBytes(byteCount) {
  const buf = new Uint8Array(byteCount);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function verifyEd25519Challenge({ pubkeyHex, sigHex, selfId, nonce, issuedAt }) {
  if (
    !HEX64_RE.test(pubkeyHex) ||
    !HEX128_RE.test(sigHex) ||
    !WATCHER_ID_RE.test(selfId) ||
    !HEX32_RE.test(nonce) ||
    !Number.isFinite(issuedAt)
  ) {
    return false;
  }
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(pubkeyHex),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const payload = TEXT_ENCODER.encode(`epilod-presence-auth-v1:${selfId}:${nonce}:${issuedAt}`);
    return await crypto.subtle.verify("Ed25519", key, hexToBytes(sigHex), payload);
  } catch {
    return false;
  }
}

function sanitizeHandleName(raw) {
  const clean = stripUnsafeUnicode(typeof raw === "string" ? raw : "")
    .replace(/#/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "Watcher";
  const chars = Array.from(clean);
  return chars.length > 24 ? chars.slice(0, 24).join("").trim() || "Watcher" : clean;
}

function normalizeFriendHandle(raw) {
  if (typeof raw !== "string") return null;
  let text = stripUnsafeUnicode(raw);
  if (!text) return null;
  const lower = text.toLowerCase();
  const prefix = "epilod://add/";
  const idx = lower.indexOf(prefix);
  if (idx >= 0) {
    text = text.slice(idx + prefix.length).trim();
  }
  const hashPos = text.lastIndexOf("#");
  if (hashPos <= 0) return null;
  const rawName = text.slice(0, hashPos).replace(/#/g, "").replace(/\s+/g, " ").trim();
  const tag = text.slice(hashPos + 1).trim();
  if (!rawName || Array.from(rawName).length > 24 || !HANDLE_TAG_RE.test(tag)) {
    return null;
  }
  return {
    displayName: rawName,
    handleKey: `${rawName.toLowerCase()}#${tag}`,
    tag,
  };
}

function randomFourDigitTag(excludeTag = "") {
  for (let i = 0; i < 8; i++) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const tag = String(1000 + (buf[0] % 9000));
    if (tag !== excludeTag) return tag;
  }
  return String(1000 + Math.floor(Math.random() * 9000));
}

function randomHex3Bytes() {
  const buf = new Uint8Array(3);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function handleShardName(handleKey) {
  const hex = await sha256Hex(handleKey);
  return `hdir:${hex.slice(0, 2)}`;
}

function stripUnsafeUnicode(str) {
  if (typeof str !== "string") return "";
  return str
    .replace(
      /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g,
      "",
    )
    .trim();
}

function clampString(str, maxLen) {
  const clean = stripUnsafeUnicode(str);
  const chars = Array.from(clean);
  return chars.length > maxLen ? chars.slice(0, maxLen).join("") : clean;
}

function clampDmWireText(raw) {
  const s = typeof raw === "string" ? raw : "";
  const maxLen =
    s.startsWith("__EP_E2EE_V2__:") || s.startsWith("__EP_E2EE_V1__:") ? 4096 : 1000;
  return clampMultiline(s, maxLen);
}

function clampMultiline(str, maxLen) {
  if (typeof str !== "string") return "";
  const clean = str
    .replace(/\r\n?/g, "\n")
    .replace(
      /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g,
      "",
    )
    .trim();
  return clean.length > maxLen ? clean.slice(0, maxLen) : clean;
}

function constantTimeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length || a.length === 0) return false;
  const ba = TEXT_ENCODER.encode(a);
  const bb = TEXT_ENCODER.encode(b);
  if (ba.byteLength !== bb.byteLength) return false;
  return crypto.subtle.timingSafeEqual(ba, bb);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sanitizeInviteTicket(raw, includePassword) {
  if (!raw || typeof raw !== "object") return null;
  const roomName = clampString(raw.roomName || "", 64);
  if (!roomName) return null;
  const out = {
    roomName,
    roomNickname: clampString(raw.roomNickname || "", 40),
    literalRoom: Boolean(raw.literalRoom),
    serverHost: clampString(raw.serverHost || "", 128),
    mediaTitle: clampString(raw.mediaTitle || "", 80),
  };
  if (includePassword && raw.roomPassword) {
    out.roomPassword = clampString(raw.roomPassword, 128);
  }
  return out;
}

function sanitizeWatchCard(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const totalSeconds = Number(raw.totalSeconds);
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return null;
  const safeTotal = Math.min(50_000 * 3600, Math.floor(totalSeconds));
  const sessionsCount = Math.max(1, Math.min(100_000, Math.floor(Number(raw.sessionsCount) || 1)));
  const titlesCount = Math.max(1, Math.min(100_000, Math.floor(Number(raw.titlesCount) || 1)));
  const longestSessionSeconds = Math.max(
    0,
    Math.min(safeTotal, Math.floor(Number(raw.longestSessionSeconds) || 0)),
  );
  const milestoneLabel = clampString(raw.milestoneLabel || "First Spark", 40) || "First Spark";
  return {
    totalSeconds: safeTotal,
    sessionsCount,
    titlesCount,
    longestSessionSeconds,
    milestoneLabel,
  };
}

function packSubscribers(subSet) {
  if (!subSet || subSet.size === 0) return "";
  const ids = Array.from(subSet).filter((id) => WATCHER_ID_RE.test(id)).slice(0, MAX_FRIENDS);
  if (ids.length === 0) return "";
  const bytes = new Uint8Array(ids.length * 12);
  let offset = 0;
  for (const id of ids) {
    const hex = id.slice(2);
    for (let i = 0; i < 12; i++) {
      bytes[offset++] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function unpackSubscribers(packed) {
  const out = new Set();
  if (typeof packed !== "string" || !packed) return out;
  try {
    const bin = atob(packed);
    if (bin.length % 12 !== 0) return out;
    for (let off = 0; off < bin.length; off += 12) {
      let hex = "w_";
      for (let i = 0; i < 12; i++) {
        hex += bin.charCodeAt(off + i).toString(16).padStart(2, "0");
      }
      if (WATCHER_ID_RE.test(hex)) out.add(hex);
    }
  } catch {
    // Ignore malformed attachment pack
  }
  return out;
}

const LAST_SEEN_PERSIST_INTERVAL_MS = 300_000;

export class PresenceDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.attCache = new WeakMap();
    this.socketLastMsgAt = new WeakMap();
    this.inviteRateState = new WeakMap();
    this.dmRateState = new WeakMap();
    this.friendReqRateState = new WeakMap();
    this.stateRateState = new WeakMap();
    this.ephemeralRateState = new WeakMap();
    this.senderCooldowns = new Map();
    this.typingCooldowns = new Map();
    this.knockCooldowns = new Map();
    this.persistentRlCache = new Map();
    this.rotateLock = Promise.resolve();
    this.lastPushedSnapKey = "";
    this.lastPushedSnapAt = 0;
    this.onlineSubscribers = new Set();
    this.subscribersLoaded = false;
    this.lastPersistedSeenAt = 0;
    this.inMemoryLastSeenAt = 0;
    this.usageCounters = {};
    this.lastUsageFlushAt = 0;
    this.adminControlsCache = undefined;
    this.userSchemaReady = false;
    this.handleDirSchemaReady = false;
    this.turnQuotaSchemaReady = false;
    this.rateLimitSchemaReady = false;

    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  ensureRateLimitSchema() {
    if (this.rateLimitSchemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS rate_limits (
        bucket TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_presence_rl_window ON rate_limits(window_start);
    `);
    this.rateLimitSchemaReady = true;
  }

  ensureHandleDirSchema() {
    if (this.handleDirSchemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS handle_claims (
        handle_key TEXT PRIMARY KEY,
        watcher_id TEXT NOT NULL,
        friend_tag TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_handle_claims_updated ON handle_claims(updated_at);
    `);
    this.handleDirSchemaReady = true;
  }

  ensureTurnQuotaSchema() {
    if (this.turnQuotaSchemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS turn_quota (
        month_key TEXT PRIMARY KEY,
        grants INTEGER NOT NULL DEFAULT 0
      );
    `);
    this.turnQuotaSchemaReady = true;
  }

  ensureUserSchema() {
    if (this.userSchemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version INTEGER NOT NULL
      )
    `);
    const verRow = this.ctx.storage.sql
      .exec("SELECT version FROM schema_meta WHERE id = 1")
      .toArray()[0];
    if (Number(verRow?.version || 0) >= 2) {
      this.userSchemaReady = true;
      this.rateLimitSchemaReady = true;
      this.handleDirSchemaReady = true;
      this.turnQuotaSchemaReady = true;
      return;
    }

    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS presence_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        secret_hash TEXT NOT NULL,
        cap_hash TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);

    const existingCols = new Set(
      this.ctx.storage.sql
        .exec("PRAGMA table_info(presence_meta)")
        .toArray()
        .map((row) => String(row.name)),
    );
    const migrations = [
      ["self_id", "ALTER TABLE presence_meta ADD COLUMN self_id TEXT NOT NULL DEFAULT ''"],
      ["friend_tag_hash", "ALTER TABLE presence_meta ADD COLUMN friend_tag_hash TEXT NOT NULL DEFAULT ''"],
      ["username", "ALTER TABLE presence_meta ADD COLUMN username TEXT NOT NULL DEFAULT ''"],
      ["avatar_id", "ALTER TABLE presence_meta ADD COLUMN avatar_id TEXT NOT NULL DEFAULT ''"],
      ["last_seen_at", "ALTER TABLE presence_meta ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0"],
      ["handle_name", "ALTER TABLE presence_meta ADD COLUMN handle_name TEXT NOT NULL DEFAULT ''"],
      ["handle_tag", "ALTER TABLE presence_meta ADD COLUMN handle_tag TEXT NOT NULL DEFAULT ''"],
      ["friend_tag_plain", "ALTER TABLE presence_meta ADD COLUMN friend_tag_plain TEXT NOT NULL DEFAULT ''"],
      ["pubkey", "ALTER TABLE presence_meta ADD COLUMN pubkey TEXT NOT NULL DEFAULT ''"],
      ["auth_version", "ALTER TABLE presence_meta ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 1"],
      ["handle_refreshed_at", "ALTER TABLE presence_meta ADD COLUMN handle_refreshed_at INTEGER NOT NULL DEFAULT 0"],
      ["dm_ecdh_key_json", "ALTER TABLE presence_meta ADD COLUMN dm_ecdh_key_json TEXT NOT NULL DEFAULT ''"],
    ];
    for (const [col, sql] of migrations) {
      if (!existingCols.has(col)) {
        this.ctx.storage.sql.exec(sql);
      }
    }

    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS handle_claims (
        handle_key TEXT PRIMARY KEY,
        watcher_id TEXT NOT NULL,
        friend_tag TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS friends (
        peer_id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        avatar_id TEXT NOT NULL DEFAULT '',
        pubkey TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'friend',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS friend_requests (
        from_id TEXT PRIMARY KEY,
        from_username TEXT NOT NULL,
        from_avatar_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        next_retry_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS outbound_requests (
        target_id TEXT PRIMARY KEY,
        target_username TEXT NOT NULL DEFAULT '',
        target_avatar_id TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS offline_inbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        msg_id TEXT NOT NULL UNIQUE,
        from_id TEXT NOT NULL,
        from_username TEXT NOT NULL,
        from_avatar_id TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL,
        reply_to_id TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'text',
        invite_json TEXT NOT NULL DEFAULT '',
        sent_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_offline_inbox_sent ON offline_inbox(sent_at);
      CREATE INDEX IF NOT EXISTS idx_handle_claims_updated ON handle_claims(updated_at);
      CREATE TABLE IF NOT EXISTS room_tokens (
        token_hash TEXT PRIMARY KEY,
        room_hash TEXT NOT NULL,
        scope TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_room_tokens_exp ON room_tokens(expires_at);
      CREATE TABLE IF NOT EXISTS rate_limits (
        bucket TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_presence_rl_window ON rate_limits(window_start);
      CREATE TABLE IF NOT EXISTS turn_quota (
        month_key TEXT PRIMARY KEY,
        grants INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS device_cursors (
        device_id TEXT PRIMARY KEY,
        ack_seq INTEGER NOT NULL DEFAULT 0,
        ack_mut_seq INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_device_cursors_updated ON device_cursors(updated_at);
      CREATE TABLE IF NOT EXISTS offline_mutations (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        from_id TEXT NOT NULL,
        msg_id TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL DEFAULT '',
        emoji TEXT NOT NULL DEFAULT '',
        added INTEGER NOT NULL DEFAULT 0,
        ts_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_offline_mut_ts ON offline_mutations(ts_ms);
      CREATE TABLE IF NOT EXISTS offline_media (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        media_id TEXT NOT NULL UNIQUE,
        from_id TEXT NOT NULL,
        from_username TEXT NOT NULL,
        from_avatar_id TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL,
        mime TEXT NOT NULL,
        data_b64 TEXT NOT NULL,
        meta_json TEXT NOT NULL DEFAULT '',
        sent_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_offline_media_sent ON offline_media(sent_at);
    `);
    const outboundCols = new Set(
      this.ctx.storage.sql
        .exec("PRAGMA table_info(outbound_requests)")
        .toArray()
        .map((row) => String(row.name)),
    );
    if (!outboundCols.has("target_username")) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE outbound_requests ADD COLUMN target_username TEXT NOT NULL DEFAULT ''",
      );
    }
    if (!outboundCols.has("target_avatar_id")) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE outbound_requests ADD COLUMN target_avatar_id TEXT NOT NULL DEFAULT ''",
      );
    }
    const reqCols = new Set(
      this.ctx.storage.sql
        .exec("PRAGMA table_info(friend_requests)")
        .toArray()
        .map((c) => String(c.name)),
    );
    if (!reqCols.has("retry_count")) {
      this.ctx.storage.sql.exec("ALTER TABLE friend_requests ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0");
    }
    const friendCols = new Set(
      this.ctx.storage.sql
        .exec("PRAGMA table_info(friends)")
        .toArray()
        .map((c) => String(c.name)),
    );
    if (!friendCols.has("pubkey")) {
      this.ctx.storage.sql.exec("ALTER TABLE friends ADD COLUMN pubkey TEXT NOT NULL DEFAULT ''");
    }
    if (!friendCols.has("is_close_friend")) {
      this.ctx.storage.sql.exec("ALTER TABLE friends ADD COLUMN is_close_friend INTEGER NOT NULL DEFAULT 0");
    }
    if (!friendCols.has("peer_marked_close_friend")) {
      this.ctx.storage.sql.exec("ALTER TABLE friends ADD COLUMN peer_marked_close_friend INTEGER NOT NULL DEFAULT 0");
    }
    if (!friendCols.has("dm_ecdh_key_json")) {
      this.ctx.storage.sql.exec("ALTER TABLE friends ADD COLUMN dm_ecdh_key_json TEXT NOT NULL DEFAULT ''");
    }
    if (!friendCols.has("shared_watchlist_json")) {
      this.ctx.storage.sql.exec("ALTER TABLE friends ADD COLUMN shared_watchlist_json TEXT NOT NULL DEFAULT '[]'");
    }
    const cursorCols = new Set(
      this.ctx.storage.sql
        .exec("PRAGMA table_info(device_cursors)")
        .toArray()
        .map((c) => String(c.name)),
    );
    if (!cursorCols.has("ack_mut_seq")) {
      this.ctx.storage.sql.exec("ALTER TABLE device_cursors ADD COLUMN ack_mut_seq INTEGER NOT NULL DEFAULT 0");
    }
    if (!reqCols.has("next_retry_at")) {
      this.ctx.storage.sql.exec("ALTER TABLE friend_requests ADD COLUMN next_retry_at INTEGER NOT NULL DEFAULT 0");
    }
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO schema_meta (id, version) VALUES (1, 2)",
    );
    this.userSchemaReady = true;
    this.rateLimitSchemaReady = true;
    this.handleDirSchemaReady = true;
    this.turnQuotaSchemaReady = true;
  }

  getAttachment(ws) {
    let att = this.attCache.get(ws);
    if (!att) {
      att = ws.deserializeAttachment();
      if (att) this.attCache.set(ws, att);
    }
    return att;
  }

  bumpUsage(category, amount = 1) {
    if (!category) return;
    this.usageCounters[category] = (this.usageCounters[category] || 0) + amount;
  }

  flushUsageIfDue(nowMs = Date.now(), force = false) {
    if (!this.env?.ANALYTICS_DB) return;
    const keys = Object.keys(this.usageCounters);
    if (keys.length === 0) return;
    let total = 0;
    for (const k of keys) total += this.usageCounters[k] || 0;
    if (!force && total < 20 && nowMs - this.lastUsageFlushAt < 60_000) return;
    const snap = this.usageCounters;
    this.usageCounters = {};
    this.lastUsageFlushAt = nowMs;
    this.ctx.waitUntil(
      flushCfUsageCounters(this.env.ANALYTICS_DB, snap, nowMs).catch(() => {}),
    );
  }

  saveAttachment(ws, att) {
    this.bumpUsage("sqlite_writes", 1);
    this.attCache.set(ws, att);
    ws.serializeAttachment(att);
  }

  ensureSubscribersHydrated() {
    if (this.subscribersLoaded) return;
    this.subscribersLoaded = true;
    for (const { att } of this.getAuthedSockets()) {
      if (att.subPack) {
        for (const id of unpackSubscribers(att.subPack)) {
          this.onlineSubscribers.add(id);
        }
      }
    }
  }

  flushSubscribersToAttachment() {
    const authed = this.getAuthedSockets();
    if (authed.length === 0) return;
    const packed = packSubscribers(this.onlineSubscribers);
    const primary = authed[0];
    if ((primary.att.subPack || "") !== packed) {
      primary.att.subPack = packed;
      this.saveAttachment(primary.ws, primary.att);
    }
    for (let i = 1; i < authed.length; i++) {
      if (authed[i].att.subPack) {
        delete authed[i].att.subPack;
        this.saveAttachment(authed[i].ws, authed[i].att);
      }
    }
  }

  deauthSocket(ws, att) {
    if (!att) return false;
    const wasAuthed = Boolean(att.authed);
    const wasInRoom = Boolean(att.inRoom);
    const hadSubPack = Boolean(att.subPack);
    if (!wasAuthed && !wasInRoom && !hadSubPack && att.closed) return false;
    att.authed = false;
    att.inRoom = false;
    att.closed = true;
    delete att.challengeIssuedAt;
    delete att.subPack;
    this.saveAttachment(ws, att);
    return wasAuthed;
  }

  evictPresenceSocket(ws, code, reason) {
    this.ensureSubscribersHydrated();
    const att = this.getAttachment(ws);
    const wasAuthed = this.deauthSocket(ws, att);
    if (wasAuthed && this.getAuthedSockets().length > 0) {
      this.flushSubscribersToAttachment();
    }
    try {
      ws.close(code, reason);
    } catch {}
    return wasAuthed;
  }

  readMeta() {
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT secret_hash, cap_hash, self_id, friend_tag_hash, username, avatar_id, last_seen_at, handle_name, handle_tag, friend_tag_plain, pubkey, auth_version, handle_refreshed_at, dm_ecdh_key_json FROM presence_meta WHERE id = 1",
      )
      .toArray();
    if (rows.length === 0) return null;
    let dmEcdhKey = null;
    if (rows[0].dm_ecdh_key_json) {
      try {
        const parsed = JSON.parse(String(rows[0].dm_ecdh_key_json));
        if (parsed && typeof parsed === "object" && parsed.jwk && parsed.sig) {
          dmEcdhKey = parsed;
        }
      } catch {}
    }
    return {
      secretHash: String(rows[0].secret_hash || ""),
      capHash: String(rows[0].cap_hash || ""),
      selfId: String(rows[0].self_id || ""),
      friendTagHash: String(rows[0].friend_tag_hash || ""),
      username: String(rows[0].username || ""),
      avatarId: String(rows[0].avatar_id || ""),
      lastSeenAt: Number(rows[0].last_seen_at || 0),
      handleName: String(rows[0].handle_name || ""),
      handleTag: String(rows[0].handle_tag || ""),
      friendTagPlain: String(rows[0].friend_tag_plain || ""),
      pubkey: String(rows[0].pubkey || ""),
      authVersion: Number(rows[0].auth_version || 1),
      handleRefreshedAt: Number(rows[0].handle_refreshed_at || 0),
      dmEcdhKey,
    };
  }

  async ensureUserHandle(selfId, displayName, friendTag, forceRotate = false) {
    if (!WATCHER_ID_RE.test(selfId) || !FRIEND_TAG_RE.test(friendTag)) {
      return "";
    }
    const baseName = sanitizeHandleName(displayName);
    const meta = this.readMeta();
    const oldName = meta?.handleName || "";
    const oldTag = HANDLE_TAG_RE.test(meta?.handleTag || "") ? meta.handleTag : "";
    const oldKey = oldName && oldTag ? `${oldName.toLowerCase()}#${oldTag}` : "";

    if (
      !forceRotate &&
      oldKey &&
      oldName.toLowerCase() === baseName.toLowerCase() &&
      meta?.friendTagPlain === friendTag
    ) {
      const nowMs = Date.now();
      if (oldName !== baseName) {
        this.ctx.storage.sql.exec(
          "UPDATE presence_meta SET handle_name = ?, updated_at = ? WHERE id = 1",
          baseName,
          nowMs,
        );
      }
      // Keep handle claim alive for active users so 180-day TTL never evicts an active handle.
      if (nowMs - (meta?.handleRefreshedAt || 0) >= HANDLE_REFRESH_INTERVAL_MS) {
        try {
          const shard = this.env.PRESENCE.getByName(await handleShardName(oldKey));
          const refreshed = await withTimeout(
            shard.claimHandle({ handleKey: oldKey, watcherId: selfId, friendTag }),
            1200,
          );
          if (refreshed?.ok) {
            this.ctx.storage.sql.exec(
              "UPDATE presence_meta SET handle_refreshed_at = ? WHERE id = 1",
              nowMs,
            );
          }
        } catch {}
      }
      return `${baseName}#${oldTag}`;
    }

    const candidates = [];
    if (!forceRotate && oldTag) {
      candidates.push(oldTag);
    }
    const seen = new Set(candidates);
    while (candidates.length < 16) {
      const candidate = randomFourDigitTag(forceRotate ? oldTag : "");
      if (!seen.has(candidate)) {
        seen.add(candidate);
        candidates.push(candidate);
      }
    }

    for (const tag of candidates) {
      const nextKey = `${baseName.toLowerCase()}#${tag}`;
      try {
        const shard = this.env.PRESENCE.getByName(await handleShardName(nextKey));
        const res = await withTimeout(
          shard.claimHandle({ handleKey: nextKey, watcherId: selfId, friendTag }),
          1800,
        );
        if (res?.ok) {
          if (oldKey && oldKey !== nextKey) {
            try {
              const oldShard = this.env.PRESENCE.getByName(await handleShardName(oldKey));
              await withTimeout(
                oldShard.releaseHandle({ handleKey: oldKey, watcherId: selfId }),
                1000,
              );
            } catch {}
          }
          const nowMs = Date.now();
          this.ctx.storage.sql.exec(
            "UPDATE presence_meta SET handle_name = ?, handle_tag = ?, friend_tag_plain = ?, handle_refreshed_at = ?, updated_at = ? WHERE id = 1",
            baseName,
            tag,
            friendTag,
            nowMs,
            nowMs,
          );
          return `${baseName}#${tag}`;
        }
      } catch {
        // Transient RPC/timeout claiming the user's existing tag must NEVER silently rotate it.
        if (!forceRotate && oldTag && tag === oldTag) {
          return `${baseName}#${oldTag}`;
        }
        // Try next candidate only on confirmed collision or initial/forced generation
      }
    }

    return forceRotate ? "" : oldKey ? `${oldName}#${oldTag}` : "";
  }

  getFriendRow(peerId) {
    const rows = this.ctx.storage.sql
      .exec("SELECT peer_id, username, avatar_id, pubkey, status, updated_at FROM friends WHERE peer_id = ?", peerId)
      .toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  countActiveFriends() {
    const rows = this.ctx.storage.sql
      .exec("SELECT COUNT(*) AS cnt FROM friends WHERE status = 'friend'")
      .toArray();
    return Number(rows[0]?.cnt || 0);
  }

  getAuthedSockets(excludeWs = null) {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === excludeWs) continue;
      const att = this.getAttachment(ws);
      if (att && att.authed) {
        out.push({ ws, att });
      }
    }
    return out;
  }

  async reapStaleAuthedSockets(nowMs = Date.now()) {
    let reaped = 0;
    for (const { ws, att } of this.getAuthedSockets()) {
      const autoTs = this.ctx.getWebSocketAutoResponseTimestamp(ws);
      const autoMs = autoTs instanceof Date ? autoTs.getTime() : 0;
      const lastMsgMs = this.socketLastMsgAt.get(ws) || 0;
      const lastSeen = Math.max(Number(att.connectedAt || 0), lastMsgMs, autoMs);
      if (lastSeen > 0 && nowMs - lastSeen > PRESENCE_GHOST_IDLE_TIMEOUT_MS) {
        reaped += 1;
        try {
          ws.close(1001, "Idle");
        } catch {}
        await this.webSocketClose(ws);
      }
    }
    return reaped;
  }

  getPrimarySelfId() {
    const authed = this.getAuthedSockets();
    for (const { att } of authed) {
      if (WATCHER_ID_RE.test(att.selfId || "")) return att.selfId;
    }
    const meta = this.readMeta();
    return meta && WATCHER_ID_RE.test(meta.selfId) ? meta.selfId : "";
  }

  async readAdminControls(nowMs = Date.now()) {
    let raw = this.adminControlsCache;
    if (raw === undefined) {
      try {
        const stored = await this.ctx.storage.get("adminControls");
        raw = stored && typeof stored === "object" ? stored : null;
      } catch {
        raw = null;
      }
      this.adminControlsCache = raw;
    }
    if (!raw) return null;
    if (raw.status === "suspended" && raw.banExpiresAtMs && Number(raw.banExpiresAtMs) <= nowMs) {
      const cleared = {
        ...raw,
        status: "active",
        banReason: "",
        banExpiresAtMs: null,
      };
      this.adminControlsCache = cleared;
      try {
        await this.ctx.storage.put("adminControls", cleared);
      } catch {}
      return cleared;
    }
    return raw;
  }

  getCachedBadgeControls(nowMs = Date.now(), selfId = "") {
    const raw = this.adminControlsCache;
    if (raw && typeof raw === "object") {
      return {
        badgeTier: typeof raw.badgeTier === "string" && raw.badgeTier ? raw.badgeTier : "none",
        badgeLabel: typeof raw.badgeLabel === "string" ? raw.badgeLabel : "",
        badgeExplicit: true,
      };
    }
    const def = getBuiltInDefaultBadge(selfId || this.getPrimarySelfId());
    if (def) {
      return {
        badgeTier: def.badgeTier,
        badgeLabel: def.badgeLabel || "",
        badgeExplicit: false,
      };
    }
    return { badgeTier: "none", badgeLabel: "", badgeExplicit: false };
  }

  buildLiveSnapshot(meta = null) {
    const authed = this.getAuthedSockets();
    const visible = authed.filter((s) => !s.att.invisible);
    const m = meta || this.readMeta();
    const online = visible.length > 0;
    const latest = online
      ? visible[visible.length - 1].att
      : authed.length > 0
        ? authed[authed.length - 1].att
        : null;
    const resolvedId = latest?.selfId || m?.selfId || "";
    const badge = this.getCachedBadgeControls(Date.now(), resolvedId);
    return {
      watcherId: resolvedId,
      username: latest?.username || m?.username || "Friend",
      avatarId: latest?.avatarId || m?.avatarId || "",
      pubkey: HEX64_RE.test(m?.pubkey || "") ? m.pubkey.toLowerCase() : "",
      online,
      inRoom: online && visible.some((s) => Boolean(s.att.inRoom)),
      mediaLabel: online ? visible.map((s) => s.att.mediaLabel).find(Boolean) || "" : "",
      availability: online ? (latest?.availability || "online") : "offline",
      customStatus: online ? (latest?.customStatus || "") : "",
      badgeTier: badge.badgeTier,
      badgeLabel: badge.badgeLabel,
      badgeExplicit: Boolean(badge.badgeExplicit),
      lastSeenAt:
        meta?.lastSeenAt ||
        (authed.length > 0 ? Date.now() : (this.inMemoryLastSeenAt || m?.lastSeenAt || 0)),
      dmEcdhKey: m?.dmEcdhKey || null,
    };
  }

  checkRateLimit(map, ws, limit, nowMs = Date.now()) {
    let bucket = map.get(ws);
    if (!bucket || nowMs - bucket.windowStart >= limit.windowMs) {
      bucket = { count: 0, windowStart: nowMs };
      map.set(ws, bucket);
    }
    if (bucket.count >= limit.max) {
      return false;
    }
    bucket.count += 1;
    return true;
  }

  checkPersistentRateLimit(bucketName, limit, nowMs = Date.now()) {
    let entry = this.persistentRlCache.get(bucketName);
    if (!entry) {
      const rows = this.ctx.storage.sql
        .exec("SELECT window_start, count FROM rate_limits WHERE bucket = ?", bucketName)
        .toArray();
      if (rows.length > 0) {
        entry = {
          windowStart: Number(rows[0].window_start || 0),
          count: Number(rows[0].count || 0),
        };
      }
    }
    if (!entry || nowMs - entry.windowStart >= limit.windowMs) {
      entry = { windowStart: nowMs, count: 1 };
      this.persistentRlCache.set(bucketName, entry);
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO rate_limits (bucket, window_start, count) VALUES (?, ?, ?)",
        bucketName,
        entry.windowStart,
        entry.count,
      );
      return true;
    }
    if (entry.count >= limit.max) {
      this.persistentRlCache.set(bucketName, entry);
      return false;
    }
    entry.count += 1;
    this.persistentRlCache.set(bucketName, entry);
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO rate_limits (bucket, window_start, count) VALUES (?, ?, ?)",
      bucketName,
      entry.windowStart,
      entry.count,
    );
    return true;
  }

  sendJson(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {}
  }

  broadcastToAuthed(payload, excludeWs = null) {
    const encoded = JSON.stringify(payload);
    let deliveredCount = 0;
    for (const { ws } of this.getAuthedSockets(excludeWs)) {
      try {
        ws.send(encoded);
        deliveredCount += 1;
      } catch {}
    }
    return deliveredCount;
  }

  async pushStateToOnlineSubscribers(snap, force = false) {
    this.ensureSubscribersHydrated();
    const subs = Array.from(this.onlineSubscribers);
    if (subs.length === 0 || !WATCHER_ID_RE.test(snap.watcherId || "")) return;

    const nowMs = Date.now();
    const snapKey = `${snap.online ? 1 : 0}|${snap.inRoom ? 1 : 0}|${snap.mediaLabel || ""}|${snap.username || ""}|${snap.avatarId || ""}|${snap.availability || ""}|${snap.customStatus || ""}|${snap.badgeTier || "none"}|${snap.badgeLabel || ""}`;
    if (!force && snapKey === this.lastPushedSnapKey && nowMs - this.lastPushedSnapAt < STATE_PUSH_DEBOUNCE_MS) {
      return;
    }
    this.lastPushedSnapKey = snapKey;
    this.lastPushedSnapAt = nowMs;

    const results = await Promise.all(
      subs.map(async (peerId) => {
        try {
          const stub = this.env.PRESENCE.getByName(peerId);
          const res = await withTimeout(stub.pushFriendPresence(snap), 2500);
          if (res === null || res === undefined) {
            return [peerId, true];
          }
          return [peerId, Boolean(res.online)];
        } catch {
          return [peerId, true];
        }
      }),
    );

    let changed = false;
    for (const [peerId, stillOnline] of results) {
      if (!stillOnline && this.onlineSubscribers.delete(peerId)) {
        changed = true;
      }
    }
    if (changed) {
      this.flushSubscribersToAttachment();
    }
  }

  async fetch(request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }
    this.ensureUserSchema();

    const url = new URL(request.url);
    const rawId = (url.searchParams.get("id") || "").trim().toLowerCase();
    const urlId = WATCHER_ID_RE.test(rawId) ? rawId : "";

    const existing = this.ctx.getWebSockets();
    if (existing.length >= MAX_WATCHER_CONNECTIONS) {
      const unauthed = existing.find((s) => !this.getAttachment(s)?.authed);
      const victim = unauthed || existing[0];
      if (victim) {
        const wasAuthed = this.evictPresenceSocket(
          victim,
          4008,
          "Replaced by newer presence session",
        );
        if (wasAuthed && !this.getAuthedSockets().some((s) => Boolean(s.att.inRoom))) {
          this.ctx.storage.sql.exec("UPDATE room_tokens SET revoked = 1 WHERE revoked = 0");
        }
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const challengeNonce = randomHexBytes(16);
    const challengeIssuedAt = Date.now();
    this.bumpUsage("ws_upgrades", 1);
    this.ctx.acceptWebSocket(server);
    this.saveAttachment(server, {
      authed: false,
      selfId: urlId,
      inRoom: false,
      mediaLabel: "",
      username: "",
      avatarId: "",
      country: String(request.headers.get("X-Epilod-Country") || request?.cf?.country || "XX").slice(0, 2).toUpperCase(),
      ipHash: clampString(request.headers.get("X-Epilod-Client") || "", 32),
      connectedAt: challengeIssuedAt,
      authChallenge: challengeNonce,
      challengeIssuedAt,
      challengeUsed: false,
    });
    this.sendJson(server, {
      type: "challenge",
      nonce: challengeNonce,
      issuedAt: challengeIssuedAt,
      expiresInMs: AUTH_CHALLENGE_TTL_MS,
    });
    await this.scheduleNextAlarm(challengeIssuedAt);
    return new Response(null, { status: 101, webSocket: client });
  }

  async scheduleNextAlarm(nowMs = Date.now()) {
    const inboxRow = this.ctx.storage.sql
      .exec("SELECT MIN(sent_at) AS oldest FROM offline_inbox")
      .toArray();
    const retryRow = this.ctx.storage.sql
      .exec(
        "SELECT MIN(next_retry_at) AS next_retry FROM friend_requests WHERE status = 'accepting' AND retry_count < ?",
        MAX_ACCEPT_RETRIES,
      )
      .toArray();
    const candidates = [];
    const oldest = inboxRow[0]?.oldest;
    if (typeof oldest === "number" && oldest > 0) {
      candidates.push(oldest + OFFLINE_INBOX_TTL_MS);
    }
    const voiceMediaRow = this.ctx.storage.sql
      .exec("SELECT MIN(sent_at) AS oldest FROM offline_media WHERE kind = 'voice'")
      .toArray();
    const oldestVoiceMedia = voiceMediaRow[0]?.oldest;
    if (typeof oldestVoiceMedia === "number" && oldestVoiceMedia > 0) {
      candidates.push(oldestVoiceMedia + VOICE_MEDIA_TTL_MS);
    }
    const otherMediaRow = this.ctx.storage.sql
      .exec("SELECT MIN(sent_at) AS oldest FROM offline_media WHERE kind != 'voice'")
      .toArray();
    const oldestOtherMedia = otherMediaRow[0]?.oldest;
    if (typeof oldestOtherMedia === "number" && oldestOtherMedia > 0) {
      candidates.push(oldestOtherMedia + OFFLINE_MEDIA_TTL_MS);
    }
    const nextRetry = retryRow[0]?.next_retry;
    if (typeof nextRetry === "number" && nextRetry > 0) {
      candidates.push(Math.max(nextRetry, nowMs + 100));
    }
    let oldestUnauthed = 0;
    let hasAuthed = false;
    for (const sock of this.ctx.getWebSockets()) {
      const att = this.getAttachment(sock);
      if (!att || att.closed) continue;
      if (att.authed) {
        hasAuthed = true;
        continue;
      }
      const issuedAt = Number(att.challengeIssuedAt || att.connectedAt || 0);
      if (issuedAt > 0 && (oldestUnauthed === 0 || issuedAt < oldestUnauthed)) {
        oldestUnauthed = issuedAt;
      }
    }
    if (oldestUnauthed > 0) {
      candidates.push(Math.max(oldestUnauthed + AUTH_CHALLENGE_TTL_MS, nowMs + 100));
    }
    if (hasAuthed) {
      candidates.push(nowMs + PRESENCE_LIVENESS_ALARM_MS);
    }
    if (candidates.length > 0) {
      await this.ctx.storage.setAlarm(Math.min(...candidates));
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  async triggerCapacityRecoveryReconcile(nowMs = Date.now()) {
    if (this.countActiveFriends() >= MAX_FRIENDS) return;
    const hasAccepting =
      Number(
        this.ctx.storage.sql
          .exec("SELECT COUNT(*) AS cnt FROM friend_requests WHERE status = 'accepting'")
          .toArray()[0]?.cnt || 0,
      ) > 0;
    if (!hasAccepting) return;
    await this.reconcileAcceptingRequests(nowMs, null, false);
    await this.scheduleNextAlarm(nowMs);
  }

  async reconcileAcceptingRequests(nowMs, selfSnap = null, respectBackoff = false) {
    if (this.reconcileInFlight) {
      this.reconcilePending = true;
      await this.reconcileInFlight;
      return;
    }
    const run = async () => {
      do {
        this.reconcilePending = false;
        await this.reconcileAcceptingRequestsOnce(Date.now(), selfSnap, respectBackoff);
      } while (this.reconcilePending);
    };
    this.reconcileInFlight = run().finally(() => {
      this.reconcileInFlight = null;
    });
    await this.reconcileInFlight;
  }

  async reconcileAcceptingRequestsOnce(nowMs, selfSnap = null, respectBackoff = false) {
    const minValidUpdatedAt = nowMs - REQUEST_TTL_MS;
    const rows = respectBackoff
      ? this.ctx.storage.sql
          .exec(
            `SELECT from_id, from_username, from_avatar_id, retry_count
             FROM friend_requests
             WHERE status = 'accepting' AND next_retry_at <= ? AND retry_count < ? AND updated_at >= ?
             ORDER BY next_retry_at ASC LIMIT 5`,
            nowMs,
            MAX_ACCEPT_RETRIES,
            minValidUpdatedAt,
          )
          .toArray()
      : this.ctx.storage.sql
          .exec(
            `SELECT from_id, from_username, from_avatar_id, retry_count
             FROM friend_requests
             WHERE status = 'accepting' AND updated_at >= ?
             ORDER BY updated_at ASC LIMIT 5`,
            minValidUpdatedAt,
          )
          .toArray();

    if (rows.length === 0) return;
    const snap = selfSnap || this.buildLiveSnapshot();
    for (const acc of rows) {
      const peerId = String(acc.from_id || "");
      if (!WATCHER_ID_RE.test(peerId)) continue;
      if (this.countActiveFriends() >= MAX_FRIENDS) {
        const nextCount = Number(acc.retry_count || 0) + 1;
        const backoff = Math.min(
          ACCEPT_RETRY_BASE_MS * (2 ** Math.min(nextCount - 1, 10)),
          ACCEPT_RETRY_MAX_MS,
        );
        this.ctx.storage.sql.exec(
          "UPDATE friend_requests SET retry_count = ?, next_retry_at = ?, updated_at = ? WHERE from_id = ? AND status = 'accepting'",
          nextCount,
          nowMs + backoff,
          nowMs,
          peerId,
        );
        continue;
      }
      let fin = null;
      try {
        const stub = this.env.PRESENCE.getByName(peerId);
        fin = await withTimeout(stub.finalizeFriendAccept(snap), 2500);
      } catch {
        fin = null;
      }

      if (fin?.ok) {
        const uname = clampString(fin.friend?.username || acc.from_username || "Friend", 32) || "Friend";
        const av = clampString(fin.friend?.avatarId ?? acc.from_avatar_id ?? "", 48);
        const pk = HEX64_RE.test(fin.friend?.pubkey || "") ? fin.friend.pubkey.toLowerCase() : "";
        let committed = false;
        this.ctx.storage.transactionSync(() => {
          const stillAccepting = this.ctx.storage.sql
            .exec(
              "SELECT 1 FROM friend_requests WHERE from_id = ? AND status = 'accepting' AND updated_at >= ? LIMIT 1",
              peerId,
              minValidUpdatedAt,
            )
            .toArray();
          if (stillAccepting.length === 0 || this.countActiveFriends() >= MAX_FRIENDS) {
            return;
          }
          this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", peerId);
          this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", peerId);
          const finKeyJson = fin.friend?.dmEcdhKey ? JSON.stringify(fin.friend.dmEcdhKey) : "";
          this.ctx.storage.sql.exec(
            `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, dm_ecdh_key_json, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'friend', ?, ?)`,
            peerId,
            uname,
            av,
            pk,
            finKeyJson,
            nowMs,
            nowMs,
          );
          committed = true;
        });
        if (committed && this.getAuthedSockets().length > 0) {
          this.broadcastToAuthed({
            type: "friendAccepted",
            friend: {
              watcherId: peerId,
              username: uname,
              avatarId: av,
              pubkey: pk,
              dmEcdhKey: fin.friend?.dmEcdhKey || null,
              online: Boolean(fin.friend?.online),
              inRoom: Boolean(fin.friend?.inRoom),
              mediaLabel: clampString(fin.friend?.mediaLabel || "", 80),
              lastSeenAt: Number(fin.friend?.lastSeenAt || nowMs),
            },
          });
        }
      } else if (fin && (fin.reason === "blocked" || fin.reason === "unauthorized")) {
        this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", peerId);
      } else {
        const nextCount = Number(acc.retry_count || 0) + 1;
        const backoff = Math.min(
          ACCEPT_RETRY_BASE_MS * (2 ** Math.min(nextCount - 1, 10)),
          ACCEPT_RETRY_MAX_MS,
        );
        this.ctx.storage.sql.exec(
          "UPDATE friend_requests SET retry_count = ?, next_retry_at = ?, updated_at = ? WHERE from_id = ? AND status = 'accepting'",
          nextCount,
          nowMs + backoff,
          nowMs,
          peerId,
        );
      }
    }
  }

  async alarm() {
    this.ensureUserSchema();
    const nowMs = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (!att || att.authed || att.closed) continue;
      const issuedAt = Number(att.challengeIssuedAt || att.connectedAt || 0);
      if (issuedAt > 0 && nowMs - issuedAt >= AUTH_CHALLENGE_TTL_MS) {
        att.closed = true;
        delete att.challengeIssuedAt;
        this.saveAttachment(ws, att);
        this.attCache.delete(ws);
        try {
          ws.close(4008, "Authentication timeout");
        } catch {}
      }
    }
    await this.reapStaleAuthedSockets(nowMs);
    await this.reconcileAcceptingRequests(nowMs, null, true);
    this.ctx.storage.sql.exec(
      "DELETE FROM offline_inbox WHERE seq IN (SELECT seq FROM offline_inbox WHERE sent_at < ? LIMIT 100)",
      nowMs - OFFLINE_INBOX_TTL_MS,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM offline_mutations WHERE seq IN (SELECT seq FROM offline_mutations WHERE ts_ms < ? LIMIT 100)",
      nowMs - OFFLINE_INBOX_TTL_MS,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM offline_media WHERE seq IN (SELECT seq FROM offline_media WHERE (kind = 'voice' AND sent_at < ?) OR (kind != 'voice' AND sent_at < ?) LIMIT 100)",
      nowMs - VOICE_MEDIA_TTL_MS,
      nowMs - OFFLINE_MEDIA_TTL_MS,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM friend_requests WHERE from_id IN (SELECT from_id FROM friend_requests WHERE updated_at < ? LIMIT 100)",
      nowMs - REQUEST_TTL_MS,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM outbound_requests WHERE target_id IN (SELECT target_id FROM outbound_requests WHERE created_at < ? LIMIT 100)",
      nowMs - REQUEST_TTL_MS,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM room_tokens WHERE token_hash IN (SELECT token_hash FROM room_tokens WHERE expires_at < ? OR revoked = 1 LIMIT 100)",
      nowMs,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM rate_limits WHERE bucket IN (SELECT bucket FROM rate_limits WHERE window_start < ? LIMIT 100)",
      nowMs - 600_000,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM device_cursors WHERE device_id IN (SELECT device_id FROM device_cursors WHERE updated_at < ? LIMIT 100)",
      nowMs - OFFLINE_INBOX_TTL_MS,
    );
    await this.scheduleNextAlarm(nowMs);
  }

  async webSocketMessage(ws, raw) {
    this.ensureUserSchema();
    if (typeof raw !== "string" || raw.length > MAX_PRESENCE_MEDIA_MSG_BYTES) {
      return;
    }
    this.socketLastMsgAt.set(ws, Date.now());

    let msg = null;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    this.bumpUsage("presence_friends", 1);
    this.flushUsageIfDue(Date.now(), false);
    if (!msg || typeof msg !== "object") return;
    if (raw.length > MAX_PRESENCE_MSG_BYTES && msg.type !== "sendDirectMedia") {
      return;
    }

    const nowMs = Date.now();
    if (msg.type === "hello") {
      if (!this.checkPersistentRateLimit("auth_hello", { max: 30, windowMs: 60_000 }, nowMs)) {
        try {
          ws.close(4029, "Rate limit exceeded");
        } catch {}
        return;
      }

      const secret = typeof msg.secret === "string" ? msg.secret.trim().toLowerCase() : "";
      const pubkey = typeof msg.pubkey === "string" ? msg.pubkey.trim().toLowerCase() : "";
      const signature = typeof msg.signature === "string" ? msg.signature.trim().toLowerCase() : "";
      const nonce = typeof msg.nonce === "string" ? msg.nonce.trim().toLowerCase() : "";
      const cap = typeof msg.cap === "string" ? msg.cap.trim().toLowerCase() : "";
      const friendTag =
        typeof msg.friendTag === "string" ? msg.friendTag.trim().toLowerCase() : "";
      const fallbackId =
        typeof msg.watcherId === "string" ? msg.watcherId.trim().toLowerCase() : "";

      const hasEd25519 = Boolean(pubkey || signature);
      if (hasEd25519) {
        if (!HEX64_RE.test(pubkey) || !HEX128_RE.test(signature) || !HEX32_RE.test(nonce) || !HEX32_RE.test(cap)) {
          try {
            ws.close(4002, "Invalid presence credentials");
          } catch {}
          return;
        }
      } else if (!HEX64_RE.test(secret) || !HEX32_RE.test(cap)) {
        try {
          ws.close(4002, "Invalid presence credentials");
        } catch {}
        return;
      }
      if (friendTag && !FRIEND_TAG_RE.test(friendTag)) {
        try {
          ws.close(4002, "Invalid friend tag");
        } catch {}
        return;
      }

      const preAtt = this.getAttachment(ws) || {};
      const existing = this.readMeta();
      const resolvedSelfId =
        (WATCHER_ID_RE.test(preAtt.selfId || "") && preAtt.selfId) ||
        (existing && WATCHER_ID_RE.test(existing.selfId) && existing.selfId) ||
        (WATCHER_ID_RE.test(fallbackId) ? fallbackId : "");

      if (
        existing &&
        existing.selfId &&
        preAtt.selfId &&
        existing.selfId !== preAtt.selfId
      ) {
        try {
          ws.close(4003, "Unauthorized");
        } catch {}
        return;
      }

      if (hasEd25519) {
        const expectedNonce = typeof preAtt.authChallenge === "string" ? preAtt.authChallenge : "";
        const issuedAt = Number(preAtt.challengeIssuedAt || 0);
        if (
          preAtt.challengeUsed ||
          !expectedNonce ||
          !constantTimeEqualHex(nonce, expectedNonce) ||
          nowMs - issuedAt > AUTH_CHALLENGE_TTL_MS ||
          nowMs - issuedAt < -5_000
        ) {
          this.checkPersistentRateLimit("auth_fail", AUTH_FAIL_RATE_LIMIT, nowMs);
          try {
            ws.close(4003, "Challenge expired or already used");
          } catch {}
          return;
        }
        preAtt.challengeUsed = true;
        this.saveAttachment(ws, preAtt);

        const sigValid = await verifyEd25519Challenge({
          pubkeyHex: pubkey,
          sigHex: signature,
          selfId: resolvedSelfId,
          nonce: expectedNonce,
          issuedAt,
        });
        if (!sigValid) {
          this.checkPersistentRateLimit("auth_fail", AUTH_FAIL_RATE_LIMIT, nowMs);
          try {
            ws.close(4003, "Unauthorized");
          } catch {}
          return;
        }
      }

      const effectiveFriendTag = FRIEND_TAG_RE.test(friendTag)
        ? friendTag
        : existing?.friendTagPlain && FRIEND_TAG_RE.test(existing.friendTagPlain)
          ? existing.friendTagPlain
          : randomHexBytes(16);

      const [secretHash, capHash, friendTagHash] = await Promise.all([
        HEX64_RE.test(secret) ? sha256Hex(secret) : Promise.resolve(""),
        sha256Hex(cap),
        sha256Hex(effectiveFriendTag),
      ]);

      const cleanUsername = clampString(msg.username || existing?.username || "", 24);
      const cleanAvatarId = clampString(msg.avatarId || existing?.avatarId || "", 48);
      const cleanMediaLabel = clampString(msg.mediaLabel || "", 80);

      if (!existing) {
        const authVersion = hasEd25519 ? 2 : 1;
        this.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO presence_meta
           (id, secret_hash, cap_hash, self_id, friend_tag_hash, friend_tag_plain, username, avatar_id, last_seen_at, updated_at, pubkey, auth_version)
           VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          hasEd25519 ? "" : secretHash,
          capHash,
          resolvedSelfId,
          friendTagHash,
          effectiveFriendTag,
          cleanUsername,
          cleanAvatarId,
          nowMs,
          nowMs,
          hasEd25519 ? pubkey : "",
          authVersion,
        );
      } else {
        if (existing.authVersion >= 2 && existing.pubkey) {
          if (!hasEd25519 || !constantTimeEqualHex(pubkey, existing.pubkey)) {
            this.checkPersistentRateLimit("auth_fail", AUTH_FAIL_RATE_LIMIT, nowMs);
            try {
              ws.close(4003, "Unauthorized");
            } catch {}
            return;
          }
        } else {
          // Legacy v1 account: either authenticate with secret (v1) or atomically migrate to v2 (secret + Ed25519 sig).
          if (!HEX64_RE.test(secret) || !constantTimeEqualHex(secretHash, existing.secretHash)) {
            this.checkPersistentRateLimit("auth_fail", AUTH_FAIL_RATE_LIMIT, nowMs);
            try {
              ws.close(4003, "Unauthorized");
            } catch {}
            return;
          }
        }

        const upgradingToV2 = hasEd25519 && (existing.authVersion < 2 || !existing.pubkey);
        const tagHashToSave =
          friendTag ? friendTagHash : existing.friendTagHash || friendTagHash;
        const tagPlainToSave =
          friendTag ? effectiveFriendTag : existing.friendTagPlain || effectiveFriendTag;
        const selfIdToSave = existing.selfId || resolvedSelfId;
        const needsMetaUpdate =
          upgradingToV2 ||
          !constantTimeEqualHex(capHash, existing.capHash) ||
          tagHashToSave !== existing.friendTagHash ||
          tagPlainToSave !== existing.friendTagPlain ||
          cleanUsername !== existing.username ||
          cleanAvatarId !== existing.avatarId ||
          selfIdToSave !== existing.selfId ||
          nowMs - existing.lastSeenAt > 60_000;

        if (needsMetaUpdate) {
          this.ctx.storage.sql.exec(
            `UPDATE presence_meta
             SET secret_hash = ?, cap_hash = ?, self_id = ?, friend_tag_hash = ?, friend_tag_plain = ?, username = ?, avatar_id = ?, last_seen_at = ?, updated_at = ?, pubkey = ?, auth_version = ?
             WHERE id = 1`,
            upgradingToV2 ? "" : existing.secretHash,
            capHash,
            selfIdToSave,
            tagHashToSave,
            tagPlainToSave,
            cleanUsername,
            cleanAvatarId,
            nowMs,
            nowMs,
            upgradingToV2 ? pubkey : existing.pubkey,
            upgradingToV2 ? 2 : existing.authVersion,
          );
        }
      }

      const adminCtrl = await this.readAdminControls(nowMs);
      if (
        adminCtrl &&
        (adminCtrl.status === "banned" ||
          (adminCtrl.status === "suspended" && adminCtrl.banExpiresAtMs > nowMs))
      ) {
        this.sendJson(ws, {
          type: "adminRestriction",
          status: adminCtrl.status,
          reason: adminCtrl.banReason || "",
          expiresAtMs: adminCtrl.status === "suspended" ? adminCtrl.banExpiresAtMs || null : null,
        });
        try {
          ws.close(4030, adminCtrl.status === "banned" ? "Account banned" : "Account suspended");
        } catch {}
        return;
      }

      const rawDeviceId = typeof msg.deviceId === "string" ? msg.deviceId.trim().toLowerCase() : "";
      const deviceId =
        DEVICE_ID_RE.test(rawDeviceId)
          ? rawDeviceId
          : (HEX64_RE.test(pubkey) ? `pk_${pubkey.slice(0, 24)}` : `dev_${resolvedSelfId.slice(2, 14)}`);
      // Supersede any existing live connection for the exact same deviceId to avoid duplicate cursor races.
      for (const existingSock of this.getAuthedSockets()) {
        if (existingSock.ws !== ws && existingSock.att?.deviceId === deviceId) {
          this.evictPresenceSocket(existingSock.ws, 4002, "Duplicate device session");
        }
      }
      this.ensureSubscribersHydrated();
      const initActivity = Boolean(msg.inRoom) ? "in_room" : cleanMediaLabel ? "solo" : "idle";
      const countryCode = preAtt.country || "XX";
      const att = {
        authed: true,
        selfId: resolvedSelfId,
        deviceId,
        inRoom: Boolean(msg.inRoom),
        invisible: Boolean(msg.invisible),
        mediaLabel: cleanMediaLabel,
        username: cleanUsername,
        avatarId: cleanAvatarId,
        country: countryCode,
        connectedAt: nowMs,
        onlineSinceAt: nowMs,
        lastAnalyticsAt: nowMs,
        analyticsActivity: initActivity,
      };
      this.saveAttachment(ws, att);

      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO device_cursors (device_id, ack_seq, ack_mut_seq, updated_at) VALUES (?, 0, 0, ?)",
        deviceId,
        nowMs,
      );
      const cursorRow = this.ctx.storage.sql
        .exec("SELECT ack_seq, ack_mut_seq FROM device_cursors WHERE device_id = ?", deviceId)
        .toArray();
      const deviceAckSeq = Number(cursorRow[0]?.ack_seq || 0);
      const deviceAckMutSeq = Number(cursorRow[0]?.ack_mut_seq || 0);
      this.ctx.storage.sql.exec(
        "UPDATE device_cursors SET updated_at = ? WHERE device_id = ?",
        nowMs,
        deviceId,
      );

      const selfSnap = this.buildLiveSnapshot({
        selfId: resolvedSelfId,
        username: cleanUsername,
        avatarId: cleanAvatarId,
        lastSeenAt: nowMs,
      });

      // Reconcile any interrupted cross-DO friend acceptances ('accepting' state) on reconnect.
      await this.reconcileAcceptingRequests(nowMs, selfSnap, false);

      const friendRows = this.ctx.storage.sql
        .exec(
          "SELECT peer_id, username, avatar_id, pubkey, updated_at, is_close_friend, peer_marked_close_friend, dm_ecdh_key_json, shared_watchlist_json FROM friends WHERE status = 'friend' ORDER BY updated_at DESC LIMIT ?",
          MAX_FRIENDS,
        )
        .toArray();
      const reqRows = this.ctx.storage.sql
        .exec(
          "SELECT from_id, from_username, from_avatar_id, created_at FROM friend_requests WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?",
          MAX_PENDING_REQUESTS,
        )
        .toArray();
      const inboxRows = this.ctx.storage.sql
        .exec(
          "SELECT seq, msg_id, from_id, from_username, from_avatar_id, text, reply_to_id, kind, invite_json, sent_at FROM offline_inbox WHERE seq > ? ORDER BY seq ASC LIMIT ?",
          deviceAckSeq,
          MAX_OFFLINE_INBOX,
        )
        .toArray();
      const blockedRows = this.ctx.storage.sql
        .exec(
          "SELECT peer_id, username, updated_at FROM friends WHERE status = 'blocked' ORDER BY updated_at DESC LIMIT ?",
          MAX_FRIENDS,
        )
        .toArray();

      const hydratedResults = [];
      const HELLO_PEEK_BATCH_SIZE = 12;
      for (let batchStart = 0; batchStart < friendRows.length; batchStart += HELLO_PEEK_BATCH_SIZE) {
        const slice = friendRows.slice(batchStart, batchStart + HELLO_PEEK_BATCH_SIZE);
        const batchResults = await Promise.allSettled(
          slice.map(async (row) => {
          const peerId = String(row.peer_id);
          let username = String(row.username || "Friend");
          let avatarId = String(row.avatar_id || "");
          let pubkey = HEX64_RE.test(String(row.pubkey || "")) ? String(row.pubkey).toLowerCase() : "";
          let online = false;
          let inRoom = false;
          let mediaLabel = "";
          let badgeTier = "none";
          let badgeLabel = "";
          let badgeExplicit = false;
          let dmEcdhKey = null;
          const cachedKeyJson = String(row.dm_ecdh_key_json || "");
          if (cachedKeyJson) {
            try {
              const parsed = JSON.parse(cachedKeyJson);
              if (parsed && typeof parsed === "object" && parsed.jwk && parsed.sig) {
                dmEcdhKey = parsed;
              }
            } catch {}
          }
          const prevUpdatedAt = Number(row.updated_at || 0);
          let lastSeenAt = prevUpdatedAt;

          if (WATCHER_ID_RE.test(resolvedSelfId)) {
            try {
              const stub = this.env.PRESENCE.getByName(peerId);
              const res = await withTimeout(
                stub.subscribeAndPeekFriend(selfSnap),
                HELLO_PEEK_TIMEOUT_MS,
              );
              if (res?.ok && res.friend) {
                online = Boolean(res.friend.online);
                inRoom = Boolean(res.friend.inRoom);
                mediaLabel = clampString(res.friend.mediaLabel || "", 80);
                if (res.friend.username) username = clampString(res.friend.username, 32);
                if (typeof res.friend.avatarId === "string") {
                  avatarId = clampString(res.friend.avatarId, 48);
                }
                if (typeof res.friend.badgeTier === "string") {
                  badgeTier = clampString(res.friend.badgeTier, 24) || "none";
                }
                if (typeof res.friend.badgeLabel === "string") {
                  badgeLabel = clampString(res.friend.badgeLabel, 32);
                }
                if (typeof res.friend.badgeExplicit === "boolean") {
                  badgeExplicit = res.friend.badgeExplicit;
                }
                const peekPubkey = HEX64_RE.test(res.friend.pubkey || "")
                  ? res.friend.pubkey.toLowerCase()
                  : "";
                // Populate pubkey if not yet cached, but never silently replace a different cached key.
                if (!pubkey && peekPubkey) {
                  pubkey = peekPubkey;
                }
                if (typeof res.friend.lastSeenAt === "number" && res.friend.lastSeenAt > 0) {
                  lastSeenAt = res.friend.lastSeenAt;
                }
                if (res.friend.dmEcdhKey && typeof res.friend.dmEcdhKey === "object") {
                  dmEcdhKey = res.friend.dmEcdhKey;
                }
                if (online) {
                  this.onlineSubscribers.add(peerId);
                } else {
                  this.onlineSubscribers.delete(peerId);
                }
                const nextKeyJson = dmEcdhKey ? JSON.stringify(dmEcdhKey) : "";
                const nextUpdatedAt = Math.max(prevUpdatedAt, lastSeenAt);
                const seenStaleForPersist =
                  nextUpdatedAt > prevUpdatedAt && nextUpdatedAt - prevUpdatedAt >= 86_400_000;
                if (
                  username !== row.username ||
                  avatarId !== row.avatar_id ||
                  pubkey !== (row.pubkey || "") ||
                  nextKeyJson !== cachedKeyJson ||
                  seenStaleForPersist
                ) {
                  this.ctx.storage.sql.exec(
                    "UPDATE friends SET username = ?, avatar_id = ?, pubkey = ?, dm_ecdh_key_json = ?, updated_at = ? WHERE peer_id = ?",
                    username,
                    avatarId,
                    pubkey,
                    nextKeyJson,
                    nextUpdatedAt,
                    peerId,
                  );
                }
              }
            } catch {
              // Keep cached info on transient DO failure
            }
          }

          return {
            watcherId: peerId,
            username,
            avatarId,
            pubkey,
            online,
            inRoom,
            mediaLabel,
            badgeTier,
            badgeLabel,
            badgeExplicit,
            lastSeenAt,
            dmEcdhKey,
            isCloseFriend: Boolean(row.is_close_friend),
            peerMarkedCloseFriend: Boolean(row.peer_marked_close_friend),
            sharedWatchlist: parseSharedWatchlistJson(row.shared_watchlist_json),
          };
          }),
        );
        hydratedResults.push(...batchResults);
      }
      const hydratedFriends = hydratedResults.map((r, idx) => {
        if (r.status === "fulfilled") return r.value;
        const row = friendRows[idx];
        return {
          watcherId: String(row.peer_id),
          username: String(row.username || "Friend"),
          avatarId: String(row.avatar_id || ""),
          pubkey: HEX64_RE.test(String(row.pubkey || "")) ? String(row.pubkey).toLowerCase() : "",
          online: false,
          inRoom: false,
          mediaLabel: "",
          lastSeenAt: Number(row.updated_at || 0),
          isCloseFriend: Boolean(row.is_close_friend),
          peerMarkedCloseFriend: Boolean(row.peer_marked_close_friend),
          sharedWatchlist: parseSharedWatchlistJson(row.shared_watchlist_json),
        };
      });

      this.flushSubscribersToAttachment();

      const formattedInbox = [];
      let inboxBytes = 0;
      for (const row of inboxRows) {
        let invite = null;
        let watchCard = null;
        const rawKind =
          row.kind === "partyInvite"
            ? "partyInvite"
            : row.kind === "watchTogetherCard"
              ? "watchTogetherCard"
              : "text";
        if (row.invite_json) {
          try {
            const parsed = JSON.parse(String(row.invite_json));
            if (rawKind === "watchTogetherCard" && parsed && parsed.__watchCard) {
              watchCard = sanitizeWatchCard(parsed.__watchCard);
            } else if (rawKind === "partyInvite") {
              invite = parsed;
            }
          } catch {}
        }
        const item = {
          seq: Number(row.seq),
          msgId: String(row.msg_id),
          fromWatcherId: String(row.from_id),
          fromUsername: String(row.from_username),
          fromAvatarId: String(row.from_avatar_id || ""),
          text: String(row.text),
          replyToId: row.reply_to_id ? String(row.reply_to_id) : null,
          kind: rawKind,
          invite,
          watchCard,
          sentAt: Number(row.sent_at),
        };
        const itemBytes = TEXT_ENCODER.encode(JSON.stringify(item)).byteLength;
        if (formattedInbox.length > 0 && inboxBytes + itemBytes > MAX_READY_INBOX_BYTES) {
          break;
        }
        inboxBytes += itemBytes;
        formattedInbox.push(item);
      }

      const myHandle = await this.ensureUserHandle(
        resolvedSelfId,
        cleanUsername,
        effectiveFriendTag,
        false,
      );

      if (this.env?.ANALYTICS_DB && WATCHER_ID_RE.test(resolvedSelfId)) {
        this.ctx.waitUntil(
          recordPresenceLifecycle(this.env.ANALYTICS_DB, {
            watcherId: resolvedSelfId,
            event: "connect",
            inRoom: att.inRoom,
            hasMedia: Boolean(cleanMediaLabel),
            country: countryCode,
            onlineSinceMs: nowMs,
            elapsedSec: 0,
            username: cleanUsername,
            avatarId: cleanAvatarId,
            handle: myHandle,
            availability: att.invisible ? "invisible" : (att.availability || "online"),
            mediaLabel: cleanMediaLabel,
            customStatus: att.customStatus || "",
            friendsCount: friendRows.length,
            ipHash: preAtt.ipHash || "",
            nowMs,
          }).catch(() => {}),
        );
      }

      const outboundRows = this.ctx.storage.sql
        .exec(
          "SELECT target_id, target_username, target_avatar_id, created_at FROM outbound_requests ORDER BY created_at DESC LIMIT ?",
          MAX_OUTBOUND_REQUESTS,
        )
        .toArray();

      const mutationRows = this.ctx.storage.sql
        .exec(
          "SELECT seq, kind, from_id, msg_id, payload, emoji, added, ts_ms FROM offline_mutations WHERE seq > ? ORDER BY seq ASC LIMIT ?",
          deviceAckMutSeq,
          MAX_OFFLINE_MUTATIONS,
        )
        .toArray();

      this.ctx.storage.sql.exec(
        "DELETE FROM offline_media WHERE (kind = 'voice' AND sent_at < ?) OR (kind != 'voice' AND sent_at < ?)",
        nowMs - VOICE_MEDIA_TTL_MS,
        nowMs - OFFLINE_MEDIA_TTL_MS,
      );
      const offlineMediaRows = this.ctx.storage.sql
        .exec(
          "SELECT media_id, from_id, from_username, from_avatar_id, kind, mime, data_b64, meta_json, sent_at FROM offline_media ORDER BY seq ASC LIMIT ?",
          MAX_OFFLINE_MEDIA_PER_USER,
        )
        .toArray();

      const freshMeta = this.readMeta();
      const selfCtrl = await this.readAdminControls(nowMs);
      const defaultSelfBadge = !selfCtrl ? getBuiltInDefaultBadge(resolvedSelfId) : null;
      const selfBadge = selfCtrl
        ? {
            tier: selfCtrl.badgeTier || "none",
            label: selfCtrl.badgeLabel || "",
            explicit: true,
          }
        : defaultSelfBadge
          ? { tier: defaultSelfBadge.badgeTier, label: defaultSelfBadge.badgeLabel || "" }
          : null;
      const selfModeration = {
        voiceMuted: Boolean(selfCtrl?.voiceMuted),
        chatMuted: Boolean(selfCtrl?.chatMuted),
      };
      this.sendJson(ws, {
        type: "ready",
        serverTimeMs: nowMs,
        myHandle,
        selfDmEcdhKey: freshMeta?.dmEcdhKey || null,
        selfBadge,
        selfModeration,
        friends: hydratedFriends,
        requests: reqRows.map((r) => ({
          fromWatcherId: String(r.from_id),
          fromUsername: String(r.from_username),
          fromAvatarId: String(r.from_avatar_id || ""),
          sentAt: Number(r.created_at),
        })),
        outboundRequests: outboundRows.map((o) => ({
          targetWatcherId: String(o.target_id),
          targetUsername: String(o.target_username || "") || "Watcher",
          targetAvatarId: String(o.target_avatar_id || ""),
          sentAt: Number(o.created_at || 0),
        })),
        blocked: blockedRows.map((b) => ({
          watcherId: String(b.peer_id),
          username: String(b.username || "") || "User",
          blockedAt: Number(b.updated_at || 0),
        })),
        inbox: formattedInbox,
        mutations: mutationRows.map((m) => ({
          seq: Number(m.seq),
          type: String(m.kind),
          fromWatcherId: String(m.from_id),
          msgId: String(m.msg_id || ""),
          text: String(m.payload || ""),
          emoji: String(m.emoji || ""),
          added: Boolean(m.added),
          sentAt: Number(m.ts_ms || 0),
        })),
        offlineMedia: offlineMediaRows.map((m) => {
          let meta = {};
          try {
            if (m.meta_json) meta = JSON.parse(String(m.meta_json));
          } catch {}
          return {
            mediaId: String(m.media_id),
            fromWatcherId: String(m.from_id),
            fromUsername: String(m.from_username),
            fromAvatarId: String(m.from_avatar_id || ""),
            kind: String(m.kind),
            mime: String(m.mime),
            dataB64: String(m.data_b64),
            meta,
            sentAt: Number(m.sent_at || 0),
          };
        }),
      });
      try {
        const pendingNotice = await this.ctx.storage.get("pendingAdminNotice");
        if (pendingNotice && typeof pendingNotice === "object" && pendingNotice.message) {
          this.sendJson(ws, { type: "adminNotice", ...pendingNotice });
          await this.ctx.storage.delete("pendingAdminNotice");
        }
        if (this.env?.ANALYTICS_DB) {
          const activeBc = await getActiveBroadcast(this.env.ANALYTICS_DB, nowMs);
          if (activeBc && activeBc.id) {
            const seenBcId = await this.ctx.storage.get("seenBroadcastId");
            if (seenBcId !== activeBc.id) {
              this.sendJson(ws, {
                type: "adminNotice",
                broadcastId: activeBc.id,
                title: activeBc.title,
                message: activeBc.message,
                severity: activeBc.severity,
                sentAt: activeBc.createdAtMs,
              });
              await this.ctx.storage.put("seenBroadcastId", activeBc.id);
            }
          }
        }
      } catch {}
      await this.scheduleNextAlarm(nowMs);
      return;
    }

    const att = this.getAttachment(ws);
    if (!att || !att.authed) {
      return;
    }
    const selfId = att.selfId || this.getPrimarySelfId();

    if (msg.type === "state") {
      if (!this.checkRateLimit(this.stateRateState, ws, STATE_RATE_LIMIT, nowMs)) {
        return;
      }
      const nextInRoom = Boolean(msg.inRoom);
      const nextInvisible =
        msg.invisible !== undefined ? Boolean(msg.invisible) : Boolean(att.invisible);
      const nextMediaLabel = clampString(msg.mediaLabel || "", 80);
      const nextUsername =
        msg.username !== undefined ? clampString(msg.username || "", 24) : att.username || "";
      const nextAvatarId =
        msg.avatarId !== undefined ? clampString(msg.avatarId || "", 48) : att.avatarId || "";
      const nextAvailability =
        msg.availability === "dnd" || msg.availability === "idle" || msg.availability === "online"
          ? msg.availability
          : att.availability || "online";
      const nextCustomStatus =
        msg.customStatus !== undefined
          ? clampString(msg.customStatus || "", 48)
          : att.customStatus || "";

      const profileChanged =
        nextUsername !== (att.username || "") || nextAvatarId !== (att.avatarId || "");
      const presenceChanged =
        nextInRoom !== Boolean(att.inRoom) ||
        nextMediaLabel !== (att.mediaLabel || "") ||
        nextInvisible !== Boolean(att.invisible) ||
        nextAvailability !== (att.availability || "online") ||
        nextCustomStatus !== (att.customStatus || "");
      const metaBefore = profileChanged ? this.readMeta() : null;

      const prevAnalyticsAct =
        att.analyticsActivity || (att.inRoom ? "in_room" : att.mediaLabel ? "solo" : "idle");
      const nextAnalyticsAct = nextInRoom ? "in_room" : nextMediaLabel ? "solo" : "idle";
      const lastAnalyticsAt = Number(att.lastAnalyticsAt || att.connectedAt || nowMs);
      const shouldFlushTime =
        nextAnalyticsAct !== prevAnalyticsAct || nowMs - lastAnalyticsAt >= 3 * 60_000;
      const shouldSyncAnalytics = shouldFlushTime || profileChanged || presenceChanged;
      const elapsedAnalyticsSec = shouldFlushTime ? Math.max(0, (nowMs - lastAnalyticsAt) / 1000) : 0;

      const prevInRoom = Boolean(att.inRoom);
      att.inRoom = nextInRoom;
      att.invisible = nextInvisible;
      att.mediaLabel = nextMediaLabel;
      att.username = nextUsername;
      att.avatarId = nextAvatarId;
      att.availability = nextAvailability;
      att.customStatus = nextCustomStatus;
      if (shouldFlushTime) {
        att.lastAnalyticsAt = nowMs;
        att.analyticsActivity = nextAnalyticsAct;
      }
      if (presenceChanged || profileChanged || shouldFlushTime) {
        this.saveAttachment(ws, att);
      } else {
        this.attCache.set(ws, att);
      }

      let resolvedHandle =
        metaBefore?.handleName && metaBefore?.handleTag
          ? `${metaBefore.handleName}#${metaBefore.handleTag}`
          : "";
      if (profileChanged) {
        this.ctx.storage.sql.exec(
          "UPDATE presence_meta SET username = ?, avatar_id = ?, updated_at = ? WHERE id = 1",
          nextUsername,
          nextAvatarId,
          nowMs,
        );
        if (nextUsername !== (metaBefore?.username || "") && WATCHER_ID_RE.test(selfId)) {
          const tagPlain =
            metaBefore?.friendTagPlain && FRIEND_TAG_RE.test(metaBefore.friendTagPlain)
              ? metaBefore.friendTagPlain
              : "";
          if (tagPlain) {
            const prevHandle =
              metaBefore?.handleName && metaBefore?.handleTag
                ? `${metaBefore.handleName}#${metaBefore.handleTag}`
                : "";
            const nextHandle = await this.ensureUserHandle(selfId, nextUsername, tagPlain, false);
            if (nextHandle) {
              resolvedHandle = nextHandle;
              if (nextHandle !== prevHandle) {
                this.broadcastToAuthed({ type: "handleUpdated", handle: nextHandle });
              }
            }
          }
        }
      }

      if (shouldSyncAnalytics && this.env?.ANALYTICS_DB && WATCHER_ID_RE.test(selfId)) {
        if (!resolvedHandle) {
          const curMeta = this.readMeta();
          if (curMeta?.handleName && curMeta?.handleTag) {
            resolvedHandle = `${curMeta.handleName}#${curMeta.handleTag}`;
          }
        }
        this.ctx.waitUntil(
          recordPresenceLifecycle(this.env.ANALYTICS_DB, {
            watcherId: selfId,
            event: "state",
            prevActivity: prevAnalyticsAct,
            inRoom: nextInRoom,
            hasMedia: Boolean(nextMediaLabel),
            country: att.country || "XX",
            onlineSinceMs: att.onlineSinceAt || att.connectedAt || nowMs,
            elapsedSec: elapsedAnalyticsSec,
            username: nextUsername,
            avatarId: nextAvatarId,
            handle: resolvedHandle,
            availability: nextInvisible ? "invisible" : nextAvailability,
            mediaLabel: nextMediaLabel,
            customStatus: nextCustomStatus,
            nowMs,
          }).catch(() => {}),
        );
      }

      if (prevInRoom && !nextInRoom && !this.getAuthedSockets().some((s) => Boolean(s.att.inRoom))) {
        this.ctx.storage.sql.exec("UPDATE room_tokens SET revoked = 1 WHERE revoked = 0");
      }

      if (presenceChanged || profileChanged) {
        await this.pushStateToOnlineSubscribers(this.buildLiveSnapshot());
      }
      return;
    }

    if (msg.type === "issueRoomToken") {
      const reqId = clampString(msg.reqId || "", 36);
      const rawRoomInput = clampString(msg.roomHash || "", 64);
      const inRoomNow = Boolean(att.inRoom) || this.getAuthedSockets().some((s) => Boolean(s.att.inRoom));
      if (!inRoomNow) {
        this.sendJson(ws, { type: "roomTokenIssued", reqId, ok: false, reason: "notInRoom" });
        return;
      }
      if (!rawRoomInput) {
        this.sendJson(ws, { type: "roomTokenIssued", reqId, ok: false, reason: "invalidRoom" });
        return;
      }
      if (!this.checkPersistentRateLimit("room_token", INVITE_RATE_LIMIT, nowMs)) {
        this.sendJson(ws, { type: "roomTokenIssued", reqId, ok: false, reason: "rateLimited" });
        return;
      }
      const roomHash = HEX64_RE.test(rawRoomInput)
        ? rawRoomInput.toLowerCase()
        : await sha256Hex(rawRoomInput);
      const rawToken = randomHexBytes(16);
      const tokenHash = await sha256Hex(rawToken);
      const expiresAt = nowMs + ROOM_TOKEN_TTL_MS;
      this.ctx.storage.transactionSync(() => {
        if (!Boolean(att.inRoom) && !this.getAuthedSockets().some((s) => Boolean(s.att.inRoom))) {
          return;
        }
        this.ctx.storage.sql.exec(
          "DELETE FROM room_tokens WHERE token_hash IN (SELECT token_hash FROM room_tokens WHERE expires_at < ? OR revoked = 1 LIMIT 50)",
          nowMs,
        );
        const cnt = Number(
          this.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM room_tokens").toArray()[0]?.cnt || 0,
        );
        if (cnt >= MAX_ROOM_TOKENS) {
          this.ctx.storage.sql.exec(
            "DELETE FROM room_tokens WHERE token_hash IN (SELECT token_hash FROM room_tokens ORDER BY expires_at ASC LIMIT ?)",
            cnt - MAX_ROOM_TOKENS + 1,
          );
        }
        this.ctx.storage.sql.exec(
          "INSERT INTO room_tokens (token_hash, room_hash, scope, expires_at, revoked) VALUES (?, ?, 'room_invite', ?, 0)",
          tokenHash,
          roomHash,
          expiresAt,
        );
      });
      if (!Boolean(att.inRoom) && !this.getAuthedSockets().some((s) => Boolean(s.att.inRoom))) {
        this.ctx.storage.sql.exec("UPDATE room_tokens SET revoked = 1 WHERE token_hash = ?", tokenHash);
        this.sendJson(ws, { type: "roomTokenIssued", reqId, ok: false, reason: "notInRoom" });
        return;
      }
      this.sendJson(ws, { type: "roomTokenIssued", reqId, ok: true, roomToken: rawToken, expiresAt });
      return;
    }

    if (msg.type === "revokeRoomTokens") {
      this.ctx.storage.sql.exec("UPDATE room_tokens SET revoked = 1 WHERE revoked = 0");
      return;
    }

    if (msg.type === "rotateHandle") {
      const reqId = clampString(msg.reqId || "", 36);
      const runRotation = async () => {
        const rotNowMs = Date.now();
        if (
          !this.checkRateLimit(this.friendReqRateState, ws, FRIEND_REQ_RATE_LIMIT, rotNowMs) ||
          !this.checkPersistentRateLimit("rotate_handle", FRIEND_REQ_RATE_LIMIT, rotNowMs)
        ) {
          this.sendJson(ws, { type: "rotateHandleResult", reqId, ok: false, reason: "rateLimited" });
          return;
        }
        if (!WATCHER_ID_RE.test(selfId)) {
          this.sendJson(ws, { type: "rotateHandleResult", reqId, ok: false, reason: "invalid" });
          return;
        }
        const meta = this.readMeta();
        const requestedTag = typeof msg.friendTag === "string" ? msg.friendTag.trim().toLowerCase() : "";
        const nextFriendTag = FRIEND_TAG_RE.test(requestedTag) ? requestedTag : randomHexBytes(16);
        const displayName = meta?.username || att.username || "Watcher";
        const handle = await this.ensureUserHandle(selfId, displayName, nextFriendTag, true);
        if (!handle) {
          this.sendJson(ws, {
            type: "rotateHandleResult",
            reqId,
            ok: false,
            handle: "",
            friendTag: "",
            reason: "error",
          });
          return;
        }
        const nextTagHash = await sha256Hex(nextFriendTag);
        this.ctx.storage.sql.exec(
          "UPDATE presence_meta SET friend_tag_hash = ?, friend_tag_plain = ?, updated_at = ? WHERE id = 1",
          nextTagHash,
          nextFriendTag,
          rotNowMs,
        );
        this.broadcastToAuthed({ type: "handleUpdated", handle });
        this.sendJson(ws, {
          type: "rotateHandleResult",
          reqId,
          ok: true,
          handle,
          friendTag: nextFriendTag,
        });
      };
      const queued = this.rotateLock.then(runRotation, runRotation);
      this.rotateLock = queued.catch(() => {});
      await queued;
      return;
    }

    if (msg.type === "ackInbox") {
      const upToSeq = Number(msg.upToSeq || 0);
      const upToMutSeq = Number(msg.upToMutSeq || 0);
      const deviceId = att.deviceId || `dev_${selfId.slice(2, 14)}`;
      if (typeof msg.deviceId === "string" && msg.deviceId.trim().toLowerCase() !== deviceId) {
        return;
      }
      if ((Number.isInteger(upToSeq) && upToSeq > 0) || (Number.isInteger(upToMutSeq) && upToMutSeq > 0)) {
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.sql.exec(
            `INSERT INTO device_cursors (device_id, ack_seq, ack_mut_seq, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(device_id) DO UPDATE SET
               ack_seq = MAX(device_cursors.ack_seq, excluded.ack_seq),
               ack_mut_seq = MAX(device_cursors.ack_mut_seq, excluded.ack_mut_seq),
               updated_at = excluded.updated_at`,
            deviceId,
            Number.isInteger(upToSeq) && upToSeq > 0 ? upToSeq : 0,
            Number.isInteger(upToMutSeq) && upToMutSeq > 0 ? upToMutSeq : 0,
            nowMs,
          );
          const minRow = this.ctx.storage.sql
            .exec(
              "SELECT MIN(ack_seq) AS min_ack, MIN(ack_mut_seq) AS min_mut_ack FROM device_cursors WHERE updated_at >= ?",
              nowMs - OFFLINE_INBOX_TTL_MS,
            )
            .toArray();
          const minAck = Number(minRow[0]?.min_ack || 0);
          const minMutAck = Number(minRow[0]?.min_mut_ack || 0);
          if (minAck > 0) {
            this.ctx.storage.sql.exec("DELETE FROM offline_inbox WHERE seq <= ?", minAck);
          }
          if (minMutAck > 0) {
            this.ctx.storage.sql.exec("DELETE FROM offline_mutations WHERE seq <= ?", minMutAck);
          }
        });
      }
      return;
    }

    if (msg.type === "ackMedia") {
      const ids = Array.isArray(msg.mediaIds)
        ? msg.mediaIds
            .filter((id) => typeof id === "string" && id.trim().length > 0 && id.trim().length <= 48)
            .slice(0, 10)
            .map((id) => id.trim())
        : [];
      for (const mid of ids) {
        this.ctx.storage.sql.exec("DELETE FROM offline_media WHERE media_id = ?", mid);
      }
      return;
    }

    if (msg.type === "listSessions") {
      const reqId = clampString(msg.reqId || "", 36);
      const authed = this.getAuthedSockets();
      const currentDeviceId = att.deviceId || "";
      const sessions = authed.map((s) => ({
        deviceId: s.att.deviceId || "",
        username: s.att.username || "",
        connectedAt: Number(s.att.connectedAt || 0),
        isCurrent: s.ws === ws,
      }));
      this.sendJson(ws, {
        type: "listSessionsResult",
        reqId,
        ok: true,
        currentDeviceId,
        activeCount: sessions.length,
        sessions,
      });
      return;
    }

    if (msg.type === "revokeOtherSessions") {
      const reqId = clampString(msg.reqId || "", 36);
      let revokedCount = 0;
      for (const { ws: peerWs } of this.getAuthedSockets(ws)) {
        if (this.evictPresenceSocket(peerWs, 4009, "Signed out from another device")) {
          revokedCount += 1;
        }
      }
      this.sendJson(ws, {
        type: "revokeOtherSessionsResult",
        reqId,
        ok: true,
        revokedCount,
      });
      return;
    }

    if (msg.type === "sendFriendRequest") {
      const reqId = clampString(msg.reqId || "", 36);
      let targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      let friendTag =
        typeof msg.friendTag === "string" ? msg.friendTag.trim().toLowerCase() : "";
      const targetCap =
        typeof msg.targetCap === "string" ? msg.targetCap.trim().toLowerCase() : "";
      const rawHandle = typeof msg.handle === "string" ? msg.handle : "";

      if (
        !this.checkRateLimit(this.friendReqRateState, ws, FRIEND_REQ_RATE_LIMIT, nowMs) ||
        !this.checkPersistentRateLimit("friend_req", FRIEND_REQ_RATE_LIMIT, nowMs)
      ) {
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "rateLimited",
        });
        return;
      }

      if (rawHandle.trim()) {
        const parsed = normalizeFriendHandle(rawHandle);
        if (!parsed) {
          this.sendJson(ws, {
            type: "friendRequestResult",
            reqId,
            targetId: "",
            ok: false,
            reason: "invalidCode",
          });
          return;
        }
        let resolved = null;
        try {
          const shard = this.env.PRESENCE.getByName(await handleShardName(parsed.handleKey));
          resolved = await withTimeout(shard.resolveHandle(parsed.handleKey), 2500);
        } catch {}
        if (
          !resolved ||
          !WATCHER_ID_RE.test(resolved.watcherId || "") ||
          !FRIEND_TAG_RE.test(resolved.friendTag || "")
        ) {
          this.sendJson(ws, {
            type: "friendRequestResult",
            reqId,
            targetId: "",
            ok: false,
            reason: "notFound",
          });
          return;
        }
        if (resolved.watcherId === selfId) {
          this.sendJson(ws, {
            type: "friendRequestResult",
            reqId,
            targetId: selfId,
            ok: false,
            reason: "cannotAddSelf",
          });
          return;
        }
        targetId = resolved.watcherId;
        friendTag = resolved.friendTag;
      }

      if (
        !WATCHER_ID_RE.test(selfId) ||
        !WATCHER_ID_RE.test(targetId) ||
        targetId === selfId ||
        !FRIEND_TAG_RE.test(friendTag)
      ) {
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "invalidCode",
        });
        return;
      }

      const existingFriend = this.getFriendRow(targetId);
      if (existingFriend && existingFriend.status === "blocked") {
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "blocked",
        });
        return;
      }
      if (this.countActiveFriends() >= MAX_FRIENDS && !existingFriend) {
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "friendsFull",
        });
        return;
      }

      this.ctx.storage.transactionSync(() => {
        const outCount = Number(
          this.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM outbound_requests").toArray()[0]?.cnt || 0,
        );
        if (outCount >= MAX_OUTBOUND_REQUESTS) {
          this.ctx.storage.sql.exec(
            "DELETE FROM outbound_requests WHERE target_id IN (SELECT target_id FROM outbound_requests ORDER BY created_at ASC LIMIT ?)",
            outCount - MAX_OUTBOUND_REQUESTS + 1,
          );
        }
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO outbound_requests (target_id, created_at) VALUES (?, ?)",
          targetId,
          nowMs,
        );
      });

      try {
        const stub = this.env.PRESENCE.getByName(targetId);
        await this.readAdminControls();
    await this.reapStaleAuthedSockets(Date.now());
    const snap = this.buildLiveSnapshot();
        const res = await withTimeout(
          stub.deliverFriendRequest({
            fromId: selfId,
            fromUsername: snap.username,
            fromAvatarId: snap.avatarId,
            pubkey: snap.pubkey || "",
            dmEcdhKey: snap.dmEcdhKey || null,
            friendTag,
            targetCap,
            online: true,
            inRoom: snap.inRoom,
            mediaLabel: snap.mediaLabel,
            lastSeenAt: nowMs,
          }),
          4500,
        );

        if (res?.ok && (res.status === "accepted" || res.status === "alreadyFriends")) {
          const peer = res.peer || {
            watcherId: targetId,
            username: "Friend",
            avatarId: "",
            online: false,
            inRoom: false,
            mediaLabel: "",
            lastSeenAt: nowMs,
          };
          this.ctx.storage.transactionSync(() => {
            this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", targetId);
            this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", targetId);
            const peerKeyJson = peer.dmEcdhKey ? JSON.stringify(peer.dmEcdhKey) : "";
            this.ctx.storage.sql.exec(
              `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, dm_ecdh_key_json, status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'friend', ?, ?)`,
              targetId,
              clampString(peer.username || "Friend", 32),
              clampString(peer.avatarId || "", 48),
              HEX64_RE.test(peer.pubkey || "") ? peer.pubkey.toLowerCase() : "",
              peerKeyJson,
              nowMs,
              nowMs,
            );
          });
          if (peer.online) {
            this.ensureSubscribersHydrated();
            this.onlineSubscribers.add(targetId);
            this.flushSubscribersToAttachment();
          }
          this.broadcastToAuthed({ type: "friendAccepted", friend: peer });
          this.sendJson(ws, {
            type: "friendRequestResult",
            reqId,
            targetId,
            ok: true,
            status: res.status,
            peer,
          });
          return;
        }

        if (!res?.ok) {
          this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", targetId);
        } else if (res?.target) {
          this.ctx.storage.sql.exec(
            "UPDATE outbound_requests SET target_username = ?, target_avatar_id = ? WHERE target_id = ?",
            clampString(res.target.username || "Watcher", 32) || "Watcher",
            clampString(res.target.avatarId || "", 48),
            targetId,
          );
        }
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId: res?.ok || !rawHandle.trim() ? targetId : "",
          ok: Boolean(res?.ok),
          status: res?.status || null,
          reason: res ? (res.reason || null) : "error",
          ...(res?.target ? { target: res.target } : {}),
        });
      } catch {
        this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", targetId);
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "error",
        });
      }
      return;
    }

    if (msg.type === "cancelFriendRequest") {
      const reqId = clampString(msg.reqId || "", 36);
      const targetId =
        typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";

      if (!this.checkPersistentRateLimit("respond_req", RESPOND_REQ_RATE_LIMIT, nowMs)) {
        this.sendJson(ws, {
          type: "cancelFriendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "rateLimited",
        });
        return;
      }

      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(targetId) || targetId === selfId) {
        this.sendJson(ws, {
          type: "cancelFriendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "invalid",
        });
        return;
      }

      this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", targetId);
      try {
        const stub = this.env.PRESENCE.getByName(targetId);
        await withTimeout(stub.cancelIncomingFriendRequest({ fromId: selfId }), 3000);
      } catch {
        // Recipient DO cleanup is best-effort if network times out; sender's row is already cleared.
      }

      this.broadcastToAuthed({ type: "outboundRequestCancelled", targetWatcherId: targetId });
      this.sendJson(ws, {
        type: "cancelFriendRequestResult",
        reqId,
        targetId,
        ok: true,
      });
      return;
    }

    if (msg.type === "respondFriendRequest") {
      const reqId = clampString(msg.reqId || "", 36);
      const fromId =
        typeof msg.fromWatcherId === "string" ? msg.fromWatcherId.trim().toLowerCase() : "";
      const action =
        msg.action === "accept" || msg.action === "decline" || msg.action === "block"
          ? msg.action
          : "";

      if (!this.checkPersistentRateLimit("respond_req", RESPOND_REQ_RATE_LIMIT, nowMs)) {
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: "rateLimited",
        });
        return;
      }

      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(fromId) || !action) {
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: "invalid",
        });
        return;
      }

      if (action === "decline") {
        this.ctx.storage.transactionSync(() => {
          const declinedCount = Number(
            this.ctx.storage.sql
              .exec("SELECT COUNT(*) AS cnt FROM friend_requests WHERE status = 'declined'")
              .toArray()[0]?.cnt || 0,
          );
          if (declinedCount >= MAX_DECLINED_REQUESTS) {
            this.ctx.storage.sql.exec(
              "DELETE FROM friend_requests WHERE from_id IN (SELECT from_id FROM friend_requests WHERE status = 'declined' ORDER BY updated_at ASC LIMIT ?)",
              declinedCount - MAX_DECLINED_REQUESTS + 1,
            );
          }
          this.ctx.storage.sql.exec(
            "UPDATE friend_requests SET status = 'declined', updated_at = ? WHERE from_id = ?",
            nowMs,
            fromId,
          );
        });
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: true,
          action,
        });
        return;
      }

      if (action === "block") {
        const prevReq = this.ctx.storage.sql
          .exec("SELECT from_username, from_avatar_id FROM friend_requests WHERE from_id = ?", fromId)
          .toArray();
        const prevFriend = this.getFriendRow(fromId);
        const preservedName = clampString(
          prevReq[0]?.from_username || prevFriend?.username || "User",
          32,
        ) || "User";
        const preservedAv = clampString(
          prevReq[0]?.from_avatar_id || prevFriend?.avatar_id || "",
          48,
        );
        let blockRejected = false;
        this.ctx.storage.transactionSync(() => {
          const existingRow = this.getFriendRow(fromId);
          const blockedCount = Number(
            this.ctx.storage.sql
              .exec("SELECT COUNT(*) AS cnt FROM friends WHERE status = 'blocked'")
              .toArray()[0]?.cnt || 0,
          );
          if (blockedCount >= MAX_BLOCKED && existingRow?.status !== "blocked") {
            blockRejected = true;
            return;
          }
          this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", fromId);
          this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", fromId);
          this.ctx.storage.sql.exec(
            `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, status, created_at, updated_at)
             VALUES (?, ?, ?, 'blocked', ?, ?)`,
            fromId,
            preservedName,
            preservedAv,
            nowMs,
            nowMs,
          );
        });
        if (blockRejected) {
          this.sendJson(ws, {
            type: "respondFriendResult",
            reqId,
            fromWatcherId: fromId,
            ok: false,
            reason: "blockListFull",
          });
          return;
        }
        this.ensureSubscribersHydrated();
        if (this.onlineSubscribers.delete(fromId)) {
          this.flushSubscribersToAttachment();
        }
        try {
          await this.env.PRESENCE.getByName(fromId).notifyFriendRemoved(selfId);
        } catch {}
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: true,
          action,
        });
        return;
      }

      // action === "accept"
      const pendingRows = this.ctx.storage.sql
        .exec(
          "SELECT from_username, from_avatar_id FROM friend_requests WHERE from_id = ? AND status IN ('pending', 'accepting')",
          fromId,
        )
        .toArray();
      if (pendingRows.length === 0) {
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: "notFound",
        });
        return;
      }
      if (this.countActiveFriends() >= MAX_FRIENDS) {
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: "friendsFull",
        });
        return;
      }

      this.ctx.storage.sql.exec(
        "UPDATE friend_requests SET status = 'accepting', retry_count = 0, next_retry_at = ?, updated_at = ? WHERE from_id = ?",
        nowMs + ACCEPT_RETRY_BASE_MS,
        nowMs,
        fromId,
      );

      const fallbackUser = String(pendingRows[0].from_username || "Friend");
      const fallbackAvatar = String(pendingRows[0].from_avatar_id || "");

      let finalizeRes = null;
      try {
        await this.readAdminControls();
    await this.reapStaleAuthedSockets(Date.now());
    const snap = this.buildLiveSnapshot();
        const stub = this.env.PRESENCE.getByName(fromId);
        finalizeRes = await withTimeout(stub.finalizeFriendAccept(snap), 4500);
      } catch {
        finalizeRes = null;
      }

      if (!finalizeRes) {
        await this.scheduleNextAlarm(nowMs);
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: "error",
        });
        return;
      }

      if (!finalizeRes.ok) {
        if (finalizeRes.reason === "blocked" || finalizeRes.reason === "unauthorized") {
          this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", fromId);
        } else {
          await this.scheduleNextAlarm(nowMs);
        }
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: finalizeRes.reason || "unavailable",
        });
        return;
      }

      const acceptedFriend = finalizeRes.friend
        ? {
            watcherId: fromId,
            username: clampString(finalizeRes.friend.username || fallbackUser, 32) || fallbackUser,
            avatarId: clampString(finalizeRes.friend.avatarId ?? fallbackAvatar, 48),
            pubkey: HEX64_RE.test(finalizeRes.friend.pubkey || "")
              ? finalizeRes.friend.pubkey.toLowerCase()
              : "",
            dmEcdhKey: finalizeRes.friend.dmEcdhKey || null,
            online: Boolean(finalizeRes.friend.online),
            inRoom: Boolean(finalizeRes.friend.inRoom),
            mediaLabel: clampString(finalizeRes.friend.mediaLabel || "", 80),
            lastSeenAt: Number(finalizeRes.friend.lastSeenAt || nowMs),
          }
        : {
            watcherId: fromId,
            username: fallbackUser,
            avatarId: fallbackAvatar,
            pubkey: "",
            dmEcdhKey: null,
            online: false,
            inRoom: false,
            mediaLabel: "",
            lastSeenAt: nowMs,
          };

      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", fromId);
        this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", fromId);
        const accKeyJson = acceptedFriend.dmEcdhKey ? JSON.stringify(acceptedFriend.dmEcdhKey) : "";
        this.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, dm_ecdh_key_json, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'friend', ?, ?)`,
          fromId,
          acceptedFriend.username,
          acceptedFriend.avatarId,
          HEX64_RE.test(acceptedFriend.pubkey || "") ? acceptedFriend.pubkey.toLowerCase() : "",
          accKeyJson,
          nowMs,
          nowMs,
        );
      });

      if (acceptedFriend.online) {
        this.ensureSubscribersHydrated();
        this.onlineSubscribers.add(fromId);
        this.flushSubscribersToAttachment();
      }

      this.sendJson(ws, {
        type: "respondFriendResult",
        reqId,
        fromWatcherId: fromId,
        ok: true,
        action: "accept",
        friend: acceptedFriend,
      });
      return;
    }

    if (msg.type === "removeFriend") {
      const reqId = clampString(msg.reqId || "", 36);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const block = Boolean(msg.block);

      if (!this.checkPersistentRateLimit("remove_friend", REMOVE_FRIEND_RATE_LIMIT, nowMs)) {
        this.sendJson(ws, {
          type: "removeFriendResult",
          reqId,
          targetId,
          ok: false,
          reason: "rateLimited",
        });
        return;
      }

      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(targetId) || targetId === selfId) {
        this.sendJson(ws, {
          type: "removeFriendResult",
          reqId,
          targetId,
          ok: false,
          reason: "invalid",
        });
        return;
      }

      if (block) {
        const prevFriend = this.getFriendRow(targetId);
        const preservedName = clampString(prevFriend?.username || "User", 32) || "User";
        const preservedAv = clampString(prevFriend?.avatar_id || "", 48);
        let blockRejected = false;
        this.ctx.storage.transactionSync(() => {
          const existingRow = this.getFriendRow(targetId);
          const blockedCount = Number(
            this.ctx.storage.sql
              .exec("SELECT COUNT(*) AS cnt FROM friends WHERE status = 'blocked'")
              .toArray()[0]?.cnt || 0,
          );
          if (blockedCount >= MAX_BLOCKED && existingRow?.status !== "blocked") {
            blockRejected = true;
            return;
          }
          this.ctx.storage.sql.exec(
            `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, status, created_at, updated_at)
             VALUES (?, ?, ?, 'blocked', ?, ?)`,
            targetId,
            preservedName,
            preservedAv,
            nowMs,
            nowMs,
          );
          this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", targetId);
          this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", targetId);
        });
        if (blockRejected) {
          this.sendJson(ws, {
            type: "removeFriendResult",
            reqId,
            targetId,
            ok: false,
            reason: "blockListFull",
          });
          return;
        }
      } else {
        this.ctx.storage.sql.exec("DELETE FROM friends WHERE peer_id = ?", targetId);
      }

      this.ensureSubscribersHydrated();
      if (this.onlineSubscribers.delete(targetId)) {
        this.flushSubscribersToAttachment();
      }
      try {
        await this.env.PRESENCE.getByName(targetId).notifyFriendRemoved(selfId);
      } catch {}

      this.sendJson(ws, {
        type: "removeFriendResult",
        reqId,
        targetId,
        ok: true,
        blocked: block,
      });
      await this.triggerCapacityRecoveryReconcile(nowMs);
      return;
    }

    if (msg.type === "setCloseFriend") {
      const reqId = clampString(msg.reqId || "", 36);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const enabled = Boolean(msg.enabled);
      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(targetId) || targetId === selfId) {
        if (reqId) {
          this.sendJson(ws, {
            type: "setCloseFriendResult",
            reqId,
            targetId,
            ok: false,
            reason: "invalid",
          });
        }
        return;
      }
      const friendRow = this.getFriendRow(targetId);
      if (!friendRow || friendRow.status !== "friend") {
        if (reqId) {
          this.sendJson(ws, {
            type: "setCloseFriendResult",
            reqId,
            targetId,
            ok: false,
            reason: "notFriends",
          });
        }
        return;
      }
      if (!this.checkPersistentRateLimit(`close_friend:${selfId}`, CLOSE_FRIEND_RATE_LIMIT, nowMs)) {
        if (reqId) {
          this.sendJson(ws, {
            type: "setCloseFriendResult",
            reqId,
            targetId,
            ok: false,
            reason: "rateLimited",
          });
        }
        return;
      }
      this.ctx.storage.sql.exec(
        "UPDATE friends SET is_close_friend = ? WHERE peer_id = ? AND status = 'friend'",
        enabled ? 1 : 0,
        targetId,
      );
      try {
        await withTimeout(
          this.env.PRESENCE.getByName(targetId).notifyPeerCloseFriend(selfId, enabled),
          HELLO_PEEK_TIMEOUT_MS,
        );
      } catch {}
      this.broadcastToAuthed(
        { type: "selfCloseFriendSync", watcherId: targetId, isCloseFriend: enabled },
        ws,
      );
      if (reqId) {
        this.sendJson(ws, {
          type: "setCloseFriendResult",
          reqId,
          targetId,
          ok: true,
          enabled,
        });
      }
      return;
    }

    if (msg.type === "updateSharedWatchlist") {
      const reqId = clampString(msg.reqId || "", 36);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const action = msg.action === "add" || msg.action === "remove" ? msg.action : "";
      const title = clampString(typeof msg.title === "string" ? msg.title : "", 48).trim();
      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(targetId) || targetId === selfId || !action || !title) {
        if (reqId) {
          this.sendJson(ws, {
            type: "updateSharedWatchlistResult",
            reqId,
            targetId,
            ok: false,
            reason: "invalid",
          });
        }
        return;
      }
      const friendRow = this.getFriendRow(targetId);
      if (!friendRow || friendRow.status !== "friend") {
        if (reqId) {
          this.sendJson(ws, {
            type: "updateSharedWatchlistResult",
            reqId,
            targetId,
            ok: false,
            reason: "notFriends",
          });
        }
        return;
      }
      if (!this.checkPersistentRateLimit(`watchlist:${selfId}`, WATCHLIST_RATE_LIMIT, nowMs)) {
        if (reqId) {
          this.sendJson(ws, {
            type: "updateSharedWatchlistResult",
            reqId,
            targetId,
            ok: false,
            reason: "rateLimited",
          });
        }
        return;
      }
      const curRow = this.ctx.storage.sql
        .exec("SELECT shared_watchlist_json FROM friends WHERE peer_id = ? AND status = 'friend'", targetId)
        .toArray()[0];
      const curItems = parseSharedWatchlistJson(curRow?.shared_watchlist_json);
      const nextItems = applySharedWatchlistOp(curItems, action, title);
      this.ctx.storage.sql.exec(
        "UPDATE friends SET shared_watchlist_json = ? WHERE peer_id = ? AND status = 'friend'",
        JSON.stringify(nextItems),
        targetId,
      );
      try {
        await withTimeout(
          this.env.PRESENCE.getByName(targetId).syncPeerSharedWatchlist(selfId, action, title),
          HELLO_PEEK_TIMEOUT_MS,
        );
      } catch {}
      this.broadcastToAuthed(
        {
          type: "sharedWatchlistUpdated",
          watcherId: targetId,
          items: nextItems,
          actor: "self",
          action,
          title,
        },
        ws,
      );
      if (reqId) {
        this.sendJson(ws, {
          type: "updateSharedWatchlistResult",
          reqId,
          targetId,
          ok: true,
          items: nextItems,
        });
      }
      return;
    }

    if (msg.type === "unblockUser") {
      const reqId = clampString(msg.reqId || "", 36);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(targetId) || targetId === selfId) {
        this.sendJson(ws, {
          type: "unblockResult",
          reqId,
          targetId,
          ok: false,
          reason: "invalid",
        });
        return;
      }
      this.ctx.storage.sql.exec(
        "DELETE FROM friends WHERE peer_id = ? AND status = 'blocked'",
        targetId,
      );
      this.sendJson(ws, {
        type: "unblockResult",
        reqId,
        targetId,
        ok: true,
      });
      return;
    }

    if (msg.type === "sendDirectMessage") {
      const reqId = clampString(msg.reqId || "", 36);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const msgId = clampString(msg.msgId || "", 36);
      const kind =
        msg.kind === "partyInvite"
          ? "partyInvite"
          : msg.kind === "watchTogetherCard"
            ? "watchTogetherCard"
            : "text";
      const text = clampDmWireText(msg.text || "");
      const replyToId = clampString(msg.replyToId || "", 36);
      const invite = kind === "partyInvite" ? sanitizeInviteTicket(msg.invite, true) : null;
      const watchCard = kind === "watchTogetherCard" ? sanitizeWatchCard(msg.watchCard) : null;

      if (
        !this.checkRateLimit(this.dmRateState, ws, DM_RATE_LIMIT, nowMs) ||
        !this.checkPersistentRateLimit("dm_send", DM_RATE_LIMIT, nowMs)
      ) {
        this.sendJson(ws, {
          type: "dmSendResult",
          reqId,
          msgId,
          targetId,
          delivered: false,
          reason: "rateLimited",
        });
        return;
      }

      if (
        !WATCHER_ID_RE.test(selfId) ||
        !WATCHER_ID_RE.test(targetId) ||
        targetId === selfId ||
        !msgId ||
        (!text && !invite && !watchCard)
      ) {
        this.sendJson(ws, {
          type: "dmSendResult",
          reqId,
          msgId,
          targetId,
          delivered: false,
          reason: "invalid",
        });
        return;
      }

      const friendRow = this.getFriendRow(targetId);
      if (!friendRow || friendRow.status !== "friend") {
        this.sendJson(ws, {
          type: "dmSendResult",
          reqId,
          msgId,
          targetId,
          delivered: false,
          reason: "notFriends",
        });
        return;
      }

      try {
        await this.readAdminControls();
    await this.reapStaleAuthedSockets(Date.now());
    const snap = this.buildLiveSnapshot();
        const stub = this.env.PRESENCE.getByName(targetId);
        const res = await withTimeout(
          stub.deliverDirectMessage({
            fromId: selfId,
            fromUsername: snap.username,
            fromAvatarId: snap.avatarId,
            msgId,
            text,
            replyToId: replyToId || null,
            kind,
            invite,
            watchCard,
            sentAt: nowMs,
          }),
          4500,
        );
        this.sendJson(ws, {
          type: "dmSendResult",
          reqId,
          msgId,
          targetId,
          delivered: Boolean(res?.delivered),
          online: Boolean(res?.online),
          queued: Boolean(res?.queued),
          reason: res ? (res.reason || null) : "error",
          sentAt: nowMs,
        });
        if (res?.delivered) {
          this.broadcastToAuthed(
            {
              type: "selfDirectMessageEcho",
              targetId,
              msgId,
              text,
              replyToId: replyToId || null,
              kind,
              invite: kind === "partyInvite" ? sanitizeInviteTicket(invite, false) : null,
              watchCard,
              delivery: res.online ? "delivered" : "queued",
              sentAt: nowMs,
            },
            ws,
          );
        }
      } catch {
        this.sendJson(ws, {
          type: "dmSendResult",
          reqId,
          msgId,
          targetId,
          delivered: false,
          reason: "error",
        });
      }
      return;
    }

    if (msg.type === "sendDirectMedia") {
      const reqId = clampString(msg.reqId || "", 36);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const mediaId = clampString(msg.mediaId || "", 40);
      const kind = msg.kind === "voice" ? "voice" : msg.kind === "image" ? "image" : "";
      const mime = clampString(msg.mime || "", 48);
      const dataB64 = typeof msg.dataB64 === "string" ? msg.dataB64.trim() : "";

      if (
        !WATCHER_ID_RE.test(targetId) ||
        targetId === selfId ||
        !mediaId ||
        !kind ||
        !mime ||
        !dataB64 ||
        dataB64.length > MAX_DM_MEDIA_B64_LEN
      ) {
        if (reqId) {
          this.sendJson(ws, {
            type: "dmMediaSendResult",
            reqId,
            mediaId,
            targetId,
            delivered: false,
            reason: "invalid",
            sentAt: nowMs,
          });
        }
        return;
      }

      const friendRow = this.getFriendRow(targetId);
      if (!friendRow || friendRow.status !== "friend") {
        if (reqId) {
          this.sendJson(ws, {
            type: "dmMediaSendResult",
            reqId,
            mediaId,
            targetId,
            delivered: false,
            reason: "notFriends",
            sentAt: nowMs,
          });
        }
        return;
      }

      if (
        !this.checkPersistentRateLimit(`dm-media-min:${selfId}`, MEDIA_MIN_RATE_LIMIT, nowMs) ||
        !this.checkPersistentRateLimit(`dm-media-hr:${selfId}`, MEDIA_HOUR_RATE_LIMIT, nowMs)
      ) {
        if (reqId) {
          this.sendJson(ws, {
            type: "dmMediaSendResult",
            reqId,
            mediaId,
            targetId,
            delivered: false,
            reason: "rateLimited",
            sentAt: nowMs,
          });
        }
        return;
      }

      const rawMeta = msg.meta && typeof msg.meta === "object" ? msg.meta : {};
      const safeMeta = {
        width: Number.isFinite(Number(rawMeta.width)) ? Math.max(0, Math.min(2048, Number(rawMeta.width))) : 0,
        height: Number.isFinite(Number(rawMeta.height)) ? Math.max(0, Math.min(2048, Number(rawMeta.height))) : 0,
        durationMs: Number.isFinite(Number(rawMeta.durationMs)) ? Math.max(0, Math.min(35_000, Number(rawMeta.durationMs))) : 0,
        spoiler: Boolean(rawMeta.spoiler),
        replyToId: typeof rawMeta.replyToId === "string" ? clampString(rawMeta.replyToId, 36) : null,
        waveform: Array.isArray(rawMeta.waveform)
          ? rawMeta.waveform.slice(0, 32).map((n) => Math.max(0, Math.min(100, Math.round(Number(n) || 0))))
          : undefined,
      };
      await this.readAdminControls();
    await this.reapStaleAuthedSockets(Date.now());
    const snap = this.buildLiveSnapshot();
      try {
        const stub = this.env.PRESENCE.getByName(targetId);
        const res = await withTimeout(
          stub.deliverDirectMedia({
            fromId: selfId,
            fromUsername: snap.username,
            fromAvatarId: snap.avatarId,
            mediaId,
            kind,
            mime,
            dataB64,
            meta: safeMeta,
            sentAt: nowMs,
          }),
          4500,
        );
        this.sendJson(ws, {
          type: "dmMediaSendResult",
          reqId,
          mediaId,
          targetId,
          delivered: Boolean(res?.delivered),
          online: Boolean(res?.online),
          queued: Boolean(res?.queued),
          reason: res ? (res.reason || null) : "error",
          sentAt: nowMs,
        });
        if (res?.delivered) {
          this.broadcastToAuthed(
            {
              type: "selfDirectMediaEcho",
              targetId,
              mediaId,
              kind,
              mime,
              dataB64,
              meta: safeMeta,
              delivery: res.online ? "delivered" : "queued",
              sentAt: nowMs,
            },
            ws,
          );
        }
      } catch {
        this.sendJson(ws, {
        type: "dmMediaSendResult",
        reqId,
        mediaId,
        targetId,
        delivered: false,
        reason: "error",
        sentAt: nowMs,
      });
    }
    return;
  }

    if (msg.type === "publishDmEcdhKey") {
      if (!this.checkRateLimit(this.ephemeralRateState, ws, EPHEMERAL_RATE_LIMIT, nowMs)) {
        return;
      }
      const meta = this.readMeta();
      const pubkeyHex = HEX64_RE.test(meta?.pubkey || "") ? meta.pubkey.toLowerCase() : "";
      if (!WATCHER_ID_RE.test(selfId) || !pubkeyHex) return;
      const rawJwk = msg.jwk;
      const B64U_RE = /^[A-Za-z0-9_-]{32,64}$/;
      const rawSig = typeof msg.sig === "string" ? msg.sig.trim().toLowerCase() : "";
      if (
        !rawJwk ||
        typeof rawJwk !== "object" ||
        rawJwk.kty !== "EC" ||
        rawJwk.crv !== "P-256" ||
        typeof rawJwk.x !== "string" ||
        typeof rawJwk.y !== "string" ||
        !B64U_RE.test(rawJwk.x) ||
        !B64U_RE.test(rawJwk.y) ||
        !HEX128_RE.test(rawSig)
      ) {
        return;
      }
      const sanitizedJwk = { kty: "EC", crv: "P-256", x: rawJwk.x, y: rawJwk.y };
      let verified = false;
      try {
        const edKey = await crypto.subtle.importKey("raw", hexToBytes(pubkeyHex), { name: "Ed25519" }, false, ["verify"]);
        const payloadBytes = TEXT_ENCODER.encode(`epilod-dm-ecdh-v2:${selfId}:${sanitizedJwk.x}:${sanitizedJwk.y}`);
        verified = await crypto.subtle.verify("Ed25519", edKey, hexToBytes(rawSig), payloadBytes);
      } catch {
        verified = false;
      }
      if (!verified) return;
      const storedBundle = { jwk: sanitizedJwk, sig: rawSig };
      const nextJson = JSON.stringify(storedBundle);
      const prevJson = meta?.dmEcdhKey ? JSON.stringify(meta.dmEcdhKey) : "";
      if (nextJson === prevJson) {
        this.sendJson(ws, { type: "publishDmEcdhKeyResult", ok: true });
        return;
      }
      this.ctx.storage.sql.exec(
        "UPDATE presence_meta SET dm_ecdh_key_json = ? WHERE id = 1",
        nextJson,
      );
      this.sendJson(ws, { type: "publishDmEcdhKeyResult", ok: true });
      await this.pushStateToOnlineSubscribers(this.buildLiveSnapshot());
      return;
    }

    if (
      msg.type === "dmTyping" ||
      msg.type === "dmRead" ||
      msg.type === "dmReaction" ||
      msg.type === "dmKnock" ||
      msg.type === "dmEcdhKey"
    ) {
      if (!this.checkRateLimit(this.ephemeralRateState, ws, EPHEMERAL_RATE_LIMIT, nowMs)) {
        return;
      }
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(targetId) || targetId === selfId) {
        return;
      }
      const friendRow = this.getFriendRow(targetId);
      if (!friendRow || friendRow.status !== "friend") return;

      let sanitizedJwk;
      let sanitizedSig;
      if (msg.type === "dmEcdhKey") {
        const rawJwk = msg.jwk;
        const B64U_RE = /^[A-Za-z0-9_-]{32,64}$/;
        if (
          !rawJwk ||
          typeof rawJwk !== "object" ||
          rawJwk.kty !== "EC" ||
          rawJwk.crv !== "P-256" ||
          typeof rawJwk.x !== "string" ||
          typeof rawJwk.y !== "string" ||
          !B64U_RE.test(rawJwk.x) ||
          !B64U_RE.test(rawJwk.y)
        ) {
          return;
        }
        sanitizedJwk = { kty: "EC", crv: "P-256", x: rawJwk.x, y: rawJwk.y };
        const rawSig = typeof msg.sig === "string" ? msg.sig.trim().toLowerCase() : "";
        if (!HEX128_RE.test(rawSig)) {
          return;
        }
        sanitizedSig = rawSig;
      }

      if (msg.type === "dmTyping") {
        this.ensureSubscribersHydrated();
        if (!this.onlineSubscribers.has(targetId)) return;
        const prev = this.typingCooldowns.get(targetId) || 0;
        if (nowMs - prev < TYPING_COOLDOWN_MS) return;
        this.typingCooldowns.set(targetId, nowMs);
        if (this.typingCooldowns.size > 64) {
          for (const [k, ts] of this.typingCooldowns.entries()) {
            if (nowMs - ts >= TYPING_COOLDOWN_MS) this.typingCooldowns.delete(k);
          }
        }
      }

      if (msg.type === "dmKnock") {
        const prev = this.knockCooldowns.get(targetId) || 0;
        if (nowMs - prev < KNOCK_COOLDOWN_MS) return;
        this.knockCooldowns.set(targetId, nowMs);
        if (this.knockCooldowns.size > 64) {
          for (const [k, ts] of this.knockCooldowns.entries()) {
            if (nowMs - ts >= KNOCK_COOLDOWN_MS) this.knockCooldowns.delete(k);
          }
        }
      }

      const snap = msg.type === "dmKnock" ? this.buildLiveSnapshot() : null;
      const payload = {
        type: msg.type,
        fromWatcherId: selfId,
        fromUsername:
          msg.type === "dmKnock" ? snap?.username || att.username || "Friend" : undefined,
        fromAvatarId:
          msg.type === "dmKnock" ? snap?.avatarId || att.avatarId || "" : undefined,
        isTyping: msg.type === "dmTyping" ? Boolean(msg.isTyping) : undefined,
        upToTs: msg.type === "dmRead" && Number.isFinite(Number(msg.upToTs)) ? Number(msg.upToTs) : undefined,
        msgId: msg.type === "dmReaction" ? clampString(msg.msgId || "", 36) : undefined,
        emoji: msg.type === "dmReaction" ? clampString(msg.emoji || "", 16) : undefined,
        added: msg.type === "dmReaction" ? Boolean(msg.added) : undefined,
        jwk: sanitizedJwk,
        sig: sanitizedSig,
        sentAt: nowMs,
      };
      if (msg.type === "dmReaction" && (!payload.msgId || !payload.emoji)) return;

      try {
        await this.env.PRESENCE.getByName(targetId).deliverDmEphemeral(payload);
        if (msg.type === "dmReaction" || msg.type === "dmRead") {
          this.broadcastToAuthed(
            {
              type: "selfDmMutationEcho",
              mutationType: msg.type,
              targetId,
              msgId: payload.msgId,
              emoji: payload.emoji,
              added: payload.added,
              upToTs: payload.upToTs,
              sentAt: nowMs,
            },
            ws,
          );
        }
      } catch {}
      return;
    }

    if (msg.type === "dmEdit" || msg.type === "dmDelete") {
      const reqId = clampString(msg.reqId || "", 36);
      if (!this.checkRateLimit(this.ephemeralRateState, ws, EPHEMERAL_RATE_LIMIT, nowMs)) {
        if (reqId) this.sendJson(ws, { type: "dmMutationResult", reqId, ok: false, reason: "rateLimited" });
        return;
      }
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const msgId = clampString(msg.msgId || "", 36);
      if (
        !WATCHER_ID_RE.test(selfId) ||
        !WATCHER_ID_RE.test(targetId) ||
        targetId === selfId ||
        !msgId
      ) {
        if (reqId) this.sendJson(ws, { type: "dmMutationResult", reqId, ok: false, reason: "invalid" });
        return;
      }
      const friendRow = this.getFriendRow(targetId);
      if (!friendRow || friendRow.status !== "friend") {
        if (reqId) this.sendJson(ws, { type: "dmMutationResult", reqId, ok: false, reason: "notFriends" });
        return;
      }

      if (msg.type === "dmEdit") {
        const text = clampDmWireText(msg.text || "");
        if (!text) {
          if (reqId) this.sendJson(ws, { type: "dmMutationResult", reqId, ok: false, reason: "invalid" });
          return;
        }
        try {
          const res = await this.env.PRESENCE.getByName(targetId).deliverDmMutation({
            type: "dmEdit",
            fromWatcherId: selfId,
            msgId,
            text,
            editedAtMs: nowMs,
          });
          if (res?.ok) {
            this.broadcastToAuthed(
              {
                type: "selfDmMutationEcho",
                mutationType: "dmEdit",
                targetId,
                msgId,
                text,
                sentAt: nowMs,
              },
              ws,
            );
          }
          if (reqId) this.sendJson(ws, { type: "dmMutationResult", reqId, ok: Boolean(res?.ok) });
        } catch {
          if (reqId) this.sendJson(ws, { type: "dmMutationResult", reqId, ok: false, reason: "error" });
        }
        return;
      }

      try {
        const res = await this.env.PRESENCE.getByName(targetId).deliverDmMutation({
          type: "dmDelete",
          fromWatcherId: selfId,
          msgId,
          deletedAtMs: nowMs,
        });
        if (res?.ok) {
          this.broadcastToAuthed(
            {
              type: "selfDmMutationEcho",
              mutationType: "dmDelete",
              targetId,
              msgId,
              sentAt: nowMs,
            },
            ws,
          );
        }
        if (reqId) this.sendJson(ws, { type: "dmMutationResult", reqId, ok: Boolean(res?.ok) });
      } catch {
        if (reqId) this.sendJson(ws, { type: "dmMutationResult", reqId, ok: false, reason: "error" });
      }
      return;
    }

    if (msg.type === "sendInvite") {
      const reqId = clampString(msg.reqId || "", 32);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const targetCap = typeof msg.targetCap === "string" ? msg.targetCap.trim().toLowerCase() : "";
      const fromWatcherId =
        WATCHER_ID_RE.test(selfId)
          ? selfId
          : typeof msg.fromWatcherId === "string"
            ? msg.fromWatcherId.trim().toLowerCase()
            : "";
      const roomName = clampString(msg.roomName || "", 64);

      if (
        !this.checkRateLimit(this.inviteRateState, ws, INVITE_RATE_LIMIT, nowMs) ||
        !this.checkPersistentRateLimit("invite_send", INVITE_RATE_LIMIT, nowMs)
      ) {
        this.sendJson(ws, {
          type: "inviteResult",
          reqId,
          targetId,
          delivered: false,
          reason: "rateLimited",
        });
        return;
      }

      const friendRow = this.getFriendRow(targetId);
      const isFriend = Boolean(friendRow && friendRow.status === "friend");

      if (
        !WATCHER_ID_RE.test(targetId) ||
        (!HEX32_RE.test(targetCap) && !isFriend) ||
        !WATCHER_ID_RE.test(fromWatcherId) ||
        targetId === fromWatcherId ||
        !roomName
      ) {
        this.sendJson(ws, {
          type: "inviteResult",
          reqId,
          targetId,
          delivered: false,
          reason: "invalid",
        });
        return;
      }

      try {
        const stub = this.env.PRESENCE.getByName(targetId);
        await this.readAdminControls();
    await this.reapStaleAuthedSockets(Date.now());
    const snap = this.buildLiveSnapshot();
        const res = await withTimeout(
          stub.deliverInvite({
            targetCap,
            fromWatcherId,
            fromUsername: clampString(snap.username || "", 32) || "Friend",
            fromAvatarId: clampString(snap.avatarId || "", 48),
            roomName,
            roomNickname: clampString(msg.roomNickname || "", 40),
            literalRoom: Boolean(msg.literalRoom),
            serverHost: clampString(msg.serverHost || "", 128),
            mediaTitle: clampString(msg.mediaTitle || "", 80),
            roomPassword: clampString(msg.roomPassword || "", 128),
          }),
          4500,
        );
        this.sendJson(ws, {
          type: "inviteResult",
          reqId,
          targetId,
          delivered: Boolean(res?.delivered),
          reason: res ? (res.reason || null) : "error",
        });
      } catch {
        this.sendJson(ws, {
          type: "inviteResult",
          reqId,
          targetId,
          delivered: false,
          reason: "error",
        });
      }
    }
  }

  async webSocketClose(ws) {
    this.ensureUserSchema();
    const att = this.getAttachment(ws);
    const hadVisibleOrRoom = Boolean(att && att.authed && (!att.invisible || att.inRoom));
    this.ensureSubscribersHydrated();
    const wasAuthed = this.deauthSocket(ws, att);
    if (wasAuthed) {
      const remaining = this.getAuthedSockets();
      if (remaining.length === 0) {
        const nowMs = Date.now();
        const meta = this.readMeta();
        const selfId = att.selfId || meta?.selfId || "";
        const prevAnalyticsAct =
          att.analyticsActivity || (att.inRoom ? "in_room" : att.mediaLabel ? "solo" : "idle");
        const lastAnalyticsAt = Number(att.lastAnalyticsAt || att.connectedAt || nowMs);
        const elapsedAnalyticsSec = Math.max(0, (nowMs - lastAnalyticsAt) / 1000);
        if (this.env?.ANALYTICS_DB && WATCHER_ID_RE.test(selfId)) {
          const closeHandle =
            meta?.handleName && meta?.handleTag ? `${meta.handleName}#${meta.handleTag}` : "";
          this.ctx.waitUntil(
            recordPresenceLifecycle(this.env.ANALYTICS_DB, {
              watcherId: selfId,
              event: "disconnect",
              prevActivity: prevAnalyticsAct,
              inRoom: false,
              hasMedia: false,
              country: att.country || "XX",
              onlineSinceMs: att.onlineSinceAt || att.connectedAt || nowMs,
              elapsedSec: elapsedAnalyticsSec,
              username: att.username || meta?.username || "",
              avatarId: att.avatarId || meta?.avatarId || "",
              handle: closeHandle,
              availability: "offline",
              friendsCount: this.countActiveFriends(),
              nowMs,
            }).catch(() => {}),
          );
        }
        this.ctx.storage.sql.exec("UPDATE room_tokens SET revoked = 1 WHERE revoked = 0");
        this.inMemoryLastSeenAt = nowMs;
        if (this.lastPersistedSeenAt === 0 || nowMs - this.lastPersistedSeenAt >= LAST_SEEN_PERSIST_INTERVAL_MS) {
          this.lastPersistedSeenAt = nowMs;
          this.ctx.storage.sql.exec(
            "UPDATE presence_meta SET last_seen_at = ?, updated_at = ? WHERE id = 1",
            nowMs,
            nowMs,
          );
        }
        if (this.onlineSubscribers.size > 0 && WATCHER_ID_RE.test(selfId)) {
          await this.pushStateToOnlineSubscribers(
            {
              watcherId: selfId,
              username: att.username || meta?.username || "Friend",
              avatarId: att.avatarId || meta?.avatarId || "",
              online: false,
              inRoom: false,
              mediaLabel: "",
              lastSeenAt: nowMs,
            },
            true,
          );
        }
        if (this.getAuthedSockets().length === 0) {
          this.onlineSubscribers.clear();
        } else {
          this.flushSubscribersToAttachment();
        }
      } else {
        this.flushSubscribersToAttachment();
        if (!remaining.some((s) => Boolean(s.att.inRoom))) {
          this.ctx.storage.sql.exec("UPDATE room_tokens SET revoked = 1 WHERE revoked = 0");
        }
        if (hadVisibleOrRoom) {
          await this.pushStateToOnlineSubscribers(this.buildLiveSnapshot(), true);
        }
      }
    }
    try {
      ws.close();
    } catch {}
    if (wasAuthed) {
      await this.scheduleNextAlarm(Date.now());
    }
    this.flushUsageIfDue(Date.now(), true);
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }

  async hasValidRoomToken(rawToken, expectedRoomHash = null, nowMs = Date.now()) {
    this.ensureUserSchema();
    if (!HEX32_RE.test(rawToken)) return false;
    const tokenHash = await sha256Hex(rawToken);
    if (expectedRoomHash) {
      const rows = this.ctx.storage.sql
        .exec(
          "SELECT 1 FROM room_tokens WHERE token_hash = ? AND room_hash = ? AND revoked = 0 AND expires_at > ? LIMIT 1",
          tokenHash,
          expectedRoomHash,
          nowMs,
        )
        .toArray();
      return rows.length > 0;
    }
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT 1 FROM room_tokens WHERE token_hash = ? AND revoked = 0 AND expires_at > ? LIMIT 1",
        tokenHash,
        nowMs,
      )
      .toArray();
    return rows.length > 0;
  }

  async peekPresence(rawCap) {
    this.ensureUserSchema();
    const cap = typeof rawCap === "string" ? rawCap.trim().toLowerCase() : "";
    if (!HEX32_RE.test(cap)) {
      return { online: false, inRoom: false };
    }
    const meta = this.readMeta();
    if (!meta || !meta.capHash) {
      return { online: false, inRoom: false };
    }
    const capHash = await sha256Hex(cap);
    const isPrivateCap = constantTimeEqualHex(capHash, meta.capHash);
    await this.reapStaleAuthedSockets(Date.now());
    const authed = this.getAuthedSockets().filter((s) => !s.att.invisible);
    const inRoom = authed.some((s) => Boolean(s.att.inRoom));
    if (!isPrivateCap) {
      const hasRoomTok = inRoom && (await this.hasValidRoomToken(cap, null));
      if (!hasRoomTok) {
        return { online: false, inRoom: false };
      }
      return { online: true, inRoom: true };
    }
    return {
      online: authed.length > 0,
      inRoom,
    };
  }

  async subscribeAndPeekFriend(callerSnap) {
    this.ensureUserSchema();
    const fromId =
      typeof callerSnap?.watcherId === "string" ? callerSnap.watcherId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(fromId)) return { ok: false };
    const friendRow = this.getFriendRow(fromId);
    if (!friendRow || friendRow.status !== "friend") {
      return { ok: false, reason: "notFriends" };
    }

    const cleanName = clampString(callerSnap.username || friendRow.username || "", 32) || "Friend";
    const cleanAv = clampString(callerSnap.avatarId ?? friendRow.avatar_id ?? "", 48);
    if (cleanName !== friendRow.username || cleanAv !== friendRow.avatar_id) {
      const existingPubkey = HEX64_RE.test(String(friendRow.pubkey || ""))
        ? String(friendRow.pubkey).toLowerCase()
        : "";
      const callerPubkey = HEX64_RE.test(callerSnap.pubkey || "")
        ? callerSnap.pubkey.toLowerCase()
        : "";
      const resolvedPubkey = existingPubkey || callerPubkey;
      this.ctx.storage.sql.exec(
        "UPDATE friends SET username = ?, avatar_id = ?, pubkey = ?, updated_at = ? WHERE peer_id = ?",
        cleanName,
        cleanAv,
        resolvedPubkey,
        Date.now(),
        fromId,
      );
    }

    await this.readAdminControls();
    await this.reapStaleAuthedSockets(Date.now());
    const snap = this.buildLiveSnapshot();
    if (this.getAuthedSockets().length > 0) {
      this.ensureSubscribersHydrated();
      if (!this.onlineSubscribers.has(fromId)) {
        this.onlineSubscribers.add(fromId);
        this.flushSubscribersToAttachment();
      }
      if (callerSnap.online) {
        const callerPubkey = HEX64_RE.test(callerSnap.pubkey || "")
          ? callerSnap.pubkey.toLowerCase()
          : "";
        const cachedPubkey = HEX64_RE.test(String(friendRow.pubkey || ""))
          ? String(friendRow.pubkey).toLowerCase()
          : "";
        this.broadcastToAuthed({
          type: "friendPresence",
          watcherId: fromId,
          username: cleanName,
          avatarId: cleanAv,
          pubkey: cachedPubkey || callerPubkey,
          dmEcdhKey: callerSnap.dmEcdhKey || null,
          online: true,
          inRoom: Boolean(callerSnap.inRoom),
          mediaLabel: clampString(callerSnap.mediaLabel || "", 80),
          badgeTier: clampString(callerSnap.badgeTier || "none", 24) || "none",
          badgeLabel: clampString(callerSnap.badgeLabel || "", 32),
          badgeExplicit: Boolean(callerSnap.badgeExplicit),
          lastSeenAt: Number(callerSnap.lastSeenAt || Date.now()),
        });
      }
    }

    return {
      ok: true,
      friend: {
        watcherId: snap.watcherId || "",
        username: snap.username,
        avatarId: snap.avatarId,
        pubkey: snap.pubkey || "",
        dmEcdhKey: snap.dmEcdhKey || null,
        online: snap.online,
        inRoom: snap.inRoom,
        mediaLabel: snap.mediaLabel,
        badgeTier: snap.badgeTier || "none",
        badgeLabel: snap.badgeLabel || "",
        badgeExplicit: Boolean(snap.badgeExplicit),
        lastSeenAt: snap.lastSeenAt,
      },
    };
  }

  async pushFriendPresence(peerSnap) {
    this.ensureUserSchema();
    const peerId =
      typeof peerSnap?.watcherId === "string" ? peerSnap.watcherId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(peerId)) return { online: false };
    const friendRow = this.getFriendRow(peerId);
    if (!friendRow || friendRow.status !== "friend") {
      this.ensureSubscribersHydrated();
      if (this.onlineSubscribers.delete(peerId)) {
        this.flushSubscribersToAttachment();
      }
      return { online: false };
    }

    const authed = this.getAuthedSockets();
    if (authed.length === 0) {
      return { online: false };
    }

    const cleanName = clampString(peerSnap.username || friendRow.username || "", 32) || "Friend";
    const cleanAv = clampString(peerSnap.avatarId ?? friendRow.avatar_id ?? "", 48);
    const existingPubkey = HEX64_RE.test(String(friendRow.pubkey || ""))
      ? String(friendRow.pubkey).toLowerCase()
      : "";
    const incomingPubkey = HEX64_RE.test(peerSnap.pubkey || "")
      ? peerSnap.pubkey.toLowerCase()
      : "";
    const resolvedPubkey = existingPubkey || incomingPubkey;
    const lastSeenAt = Number(peerSnap.lastSeenAt || Date.now());
    const isOnline = Boolean(peerSnap.online);
    const prevUpdatedAt = Number(friendRow.updated_at || 0);
    if (!this.lastPresenceApplied) {
      this.lastPresenceApplied = new Map();
    }
    const prevMem = this.lastPresenceApplied.get(peerId);
    const effectivePrevTs = Math.max(prevUpdatedAt, prevMem?.ts || 0);

    this.ensureSubscribersHydrated();
    if (lastSeenAt > 0 && effectivePrevTs > 0 && lastSeenAt < effectivePrevTs) {
      return { online: this.onlineSubscribers.has(peerId) };
    }
    this.lastPresenceApplied.set(peerId, { ts: lastSeenAt, online: isOnline });

    let subChanged = false;
    if (isOnline && !this.onlineSubscribers.has(peerId)) {
      this.onlineSubscribers.add(peerId);
      subChanged = true;
    } else if (!isOnline && this.onlineSubscribers.delete(peerId)) {
      subChanged = true;
    }
    if (subChanged) {
      this.flushSubscribersToAttachment();
    }

    const nextKeyJson =
      peerSnap.dmEcdhKey && typeof peerSnap.dmEcdhKey === "object"
        ? JSON.stringify(peerSnap.dmEcdhKey)
        : String(friendRow.dm_ecdh_key_json || "");
    if (
      cleanName !== friendRow.username ||
      cleanAv !== friendRow.avatar_id ||
      resolvedPubkey !== (friendRow.pubkey || "") ||
      nextKeyJson !== String(friendRow.dm_ecdh_key_json || "") ||
      !isOnline ||
      lastSeenAt - prevUpdatedAt >= LAST_SEEN_PERSIST_INTERVAL_MS
    ) {
      this.ctx.storage.sql.exec(
        "UPDATE friends SET username = ?, avatar_id = ?, pubkey = ?, dm_ecdh_key_json = ?, updated_at = ? WHERE peer_id = ?",
        cleanName,
        cleanAv,
        resolvedPubkey,
        nextKeyJson,
        Math.max(prevUpdatedAt, lastSeenAt),
        peerId,
      );
    }

    this.broadcastToAuthed({
      type: "friendPresence",
      watcherId: peerId,
      username: cleanName,
      avatarId: cleanAv,
      pubkey: resolvedPubkey,
      dmEcdhKey: peerSnap.dmEcdhKey || null,
      online: isOnline,
      inRoom: Boolean(peerSnap.inRoom),
      mediaLabel: clampString(peerSnap.mediaLabel || "", 80),
      badgeTier: clampString(peerSnap.badgeTier || "none", 24) || "none",
      badgeLabel: clampString(peerSnap.badgeLabel || "", 32),
      badgeExplicit: Boolean(peerSnap.badgeExplicit),
      lastSeenAt,
    });
    return { online: true };
  }

  async consumeTurnQuota(monthKey, maxGrants = 10000) {
    this.ensureTurnQuotaSchema();
    const cleanMonth = clampString(String(monthKey || ""), 16);
    const cap = Math.max(0, Math.floor(Number(maxGrants) || 0));
    if (!cleanMonth || cap <= 0) {
      return { allowed: false, grants: 0, cap };
    }
    const row = this.ctx.storage.sql
      .exec("SELECT grants FROM turn_quota WHERE month_key = ?", cleanMonth)
      .toArray()[0];
    const current = Number(row?.grants || 0);
    if (current >= cap) {
      return { allowed: false, grants: current, cap };
    }
    const next = current + 1;
    this.ctx.storage.sql.exec(
      "INSERT INTO turn_quota (month_key, grants) VALUES (?, ?) ON CONFLICT(month_key) DO UPDATE SET grants = excluded.grants",
      cleanMonth,
      next,
    );
    return { allowed: true, grants: next, cap };
  }

  async refundTurnQuota(monthKey) {
    this.ensureTurnQuotaSchema();
    const cleanMonth = clampString(String(monthKey || ""), 16);
    if (!cleanMonth) return { ok: false };
    this.ctx.storage.sql.exec(
      "UPDATE turn_quota SET grants = MAX(0, grants - 1) WHERE month_key = ?",
      cleanMonth,
    );
    return { ok: true };
  }

  async getDiagHmacSecret() {
    initDiagSchema(this.ctx.storage.sql);
    return getOrCreateDiagSecret(this.ctx.storage.sql);
  }

  async ingestDiagBatch({
    reports,
    diagToken,
    tokenSessionId,
    tokenWatcherId,
    clientIpHash,
    maxStored,
    retentionDays,
  }) {
    initDiagSchema(this.ctx.storage.sql);
    if (!Array.isArray(reports) || reports.length === 0) {
      return { ok: false, status: 400, error: "empty_batch" };
    }
    const nowMs = Date.now();
    this.ensureRateLimitSchema();
    this.ctx.storage.sql.exec(
      "DELETE FROM rate_limits WHERE window_start < ?",
      nowMs - 300_000,
    );
    const rlBucket = `diag:${clientIpHash || "unknown"}`;
    const rlRow = this.ctx.storage.sql
      .exec("SELECT window_start, count FROM rate_limits WHERE bucket = ?", rlBucket)
      .toArray()[0];
    if (rlRow && nowMs - Number(rlRow.window_start) < 60_000) {
      if (Number(rlRow.count) >= 12) {
        return { ok: false, status: 429, error: "rate_limited" };
      }
      this.ctx.storage.sql.exec(
        "UPDATE rate_limits SET count = count + 1 WHERE bucket = ?",
        rlBucket
      );
    } else {
      this.ctx.storage.sql.exec(
        "INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1) ON CONFLICT(bucket) DO UPDATE SET window_start = excluded.window_start, count = 1",
        rlBucket,
        nowMs
      );
    }

    const secret = getOrCreateDiagSecret(this.ctx.storage.sql);
    const first = reports[0];
    const authSessionId = String(tokenSessionId || first?.sessionId || "");
    const authWatcherId = String(tokenWatcherId ?? first?.watcherId ?? "").trim().toLowerCase();
    if (!authSessionId) {
      return { ok: false, status: 403, error: "invalid_session_membership" };
    }
    const valid = await verifyDiagToken(
      secret,
      diagToken,
      { sessionId: authSessionId, watcherId: authWatcherId },
      nowMs
    );
    if (!valid) {
      return { ok: false, status: 403, error: "invalid_session_membership" };
    }

    const allAuthorized = reports.every((r) => {
      const rw = String(r.watcherId || "").trim().toLowerCase();
      if (rw !== authWatcherId) return false;
      if (r.crashReport === true) {
        return r.sessionId === "startup" || r.sessionId === authSessionId;
      }
      return r.sessionId === authSessionId;
    });
    if (!allAuthorized) {
      return { ok: false, status: 403, error: "session_mismatch" };
    }

    const res = ingestDiagReports(this.ctx.storage.sql, reports, nowMs, maxStored, retentionDays);
    return { ...res, status: 200 };
  }

  async diagAdminSummary() {
    initDiagSchema(this.ctx.storage.sql);
    return { ok: true, ...queryDiagSummary(this.ctx.storage.sql) };
  }

  async diagAdminIncidents(filters) {
    initDiagSchema(this.ctx.storage.sql);
    return { ok: true, ...queryDiagIncidents(this.ctx.storage.sql, filters) };
  }

  async diagAdminIncidentDetail(incidentId) {
    initDiagSchema(this.ctx.storage.sql);
    const detail = queryDiagIncidentDetail(this.ctx.storage.sql, incidentId);
    if (!detail) return { ok: false, error: "not_found" };
    return { ok: true, ...detail };
  }

  async diagAdminDeleteIncident(incidentId) {
    initDiagSchema(this.ctx.storage.sql);
    return deleteDiagIncident(this.ctx.storage.sql, incidentId);
  }

  async diagAdminPrune(olderThanDays) {
    initDiagSchema(this.ctx.storage.sql);
    return pruneDiagReports(this.ctx.storage.sql, olderThanDays);
  }

  async deliverFriendRequest(req) {
    this.ensureUserSchema();
    if (!req || typeof req !== "object") return { ok: false, reason: "invalid" };
    const fromId = typeof req.fromId === "string" ? req.fromId.trim().toLowerCase() : "";
    const friendTag = typeof req.friendTag === "string" ? req.friendTag.trim().toLowerCase() : "";
    const targetCap = typeof req.targetCap === "string" ? req.targetCap.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(fromId)) return { ok: false, reason: "invalid" };

    const meta = this.readMeta();
    if (!meta) return { ok: false, reason: "notFound" };

    const existingFriend = this.getFriendRow(fromId);
    if (existingFriend?.status === "blocked") {
      return { ok: false, reason: "unavailable" };
    }
    if (existingFriend?.status === "friend") {
      return { ok: true, status: "alreadyFriends", peer: this.buildLiveSnapshot(meta) };
    }

    const nowMs = Date.now();
    const declined = this.ctx.storage.sql
      .exec("SELECT status, updated_at FROM friend_requests WHERE from_id = ?", fromId)
      .toArray();
    if (
      declined.length > 0 &&
      declined[0].status === "declined" &&
      nowMs - Number(declined[0].updated_at || 0) < DECLINE_COOLDOWN_MS
    ) {
      return { ok: false, reason: "unavailable" };
    }

    let authorized = false;
    if (FRIEND_TAG_RE.test(friendTag) && meta.friendTagHash) {
      const hash = await sha256Hex(friendTag);
      authorized = constantTimeEqualHex(hash, meta.friendTagHash);
    }
    if (!authorized) {
      return { ok: false, reason: "invalidCode" };
    }

    const fromUsername = clampString(req.fromUsername || "", 32) || "Friend";
    const fromAvatarId = clampString(req.fromAvatarId || "", 48);

    // Check for mutual add (we already sent an outbound request to fromId).
    const mutual = this.ctx.storage.sql
      .exec("SELECT target_id FROM outbound_requests WHERE target_id = ?", fromId)
      .toArray();
    if (mutual.length > 0) {
      if (this.countActiveFriends() >= MAX_FRIENDS) {
        return { ok: false, reason: "unavailable" };
      }
      const fromPubkey = HEX64_RE.test(req.pubkey || "") ? req.pubkey.toLowerCase() : "";
      const fromKeyJson = req.dmEcdhKey && typeof req.dmEcdhKey === "object" ? JSON.stringify(req.dmEcdhKey) : "";
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", fromId);
        this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", fromId);
        this.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, dm_ecdh_key_json, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'friend', ?, ?)`,
          fromId,
          fromUsername,
          fromAvatarId,
          fromPubkey,
          fromKeyJson,
          nowMs,
          nowMs,
        );
      });
      if (req.online) {
        this.ensureSubscribersHydrated();
        this.onlineSubscribers.add(fromId);
        this.flushSubscribersToAttachment();
      }
      const friendObj = {
        watcherId: fromId,
        username: fromUsername,
        avatarId: fromAvatarId,
        pubkey: fromPubkey,
        dmEcdhKey: req.dmEcdhKey || null,
        online: Boolean(req.online),
        inRoom: Boolean(req.inRoom),
        mediaLabel: clampString(req.mediaLabel || "", 80),
        lastSeenAt: Number(req.lastSeenAt || nowMs),
      };
      this.broadcastToAuthed({ type: "friendAccepted", friend: friendObj });
      return { ok: true, status: "accepted", peer: this.buildLiveSnapshot(meta) };
    }

    const pendingCount = Number(
      this.ctx.storage.sql
        .exec("SELECT COUNT(*) AS cnt FROM friend_requests WHERE status = 'pending'")
        .toArray()[0]?.cnt || 0,
    );
    const alreadyPending = declined.length > 0 && declined[0].status === "pending";
    if (!alreadyPending && pendingCount >= MAX_PENDING_REQUESTS) {
      return { ok: false, reason: "unavailable" };
    }

    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO friend_requests (from_id, from_username, from_avatar_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`,
      fromId,
      fromUsername,
      fromAvatarId,
      nowMs,
      nowMs,
    );

    this.broadcastToAuthed({
      type: "friendRequest",
      fromWatcherId: fromId,
      fromUsername,
      fromAvatarId,
      sentAt: nowMs,
    });
    return {
      ok: true,
      status: "sent",
      target: {
        watcherId: meta.selfId || "",
        username: clampString(meta.username || "Watcher", 32) || "Watcher",
        avatarId: clampString(meta.avatarId || "", 48),
      },
    };
  }

  async cancelIncomingFriendRequest(input) {
    this.ensureUserSchema();
    const fromId = typeof input?.fromId === "string" ? input.fromId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(fromId)) return { ok: false };
    const existing = this.ctx.storage.sql
      .exec("SELECT status FROM friend_requests WHERE from_id = ?", fromId)
      .toArray();
    if (existing.length > 0 && existing[0].status === "pending") {
      this.ctx.storage.sql.exec(
        "DELETE FROM friend_requests WHERE from_id = ? AND status = 'pending'",
        fromId,
      );
      this.broadcastToAuthed({
        type: "friendRequestCancelled",
        fromWatcherId: fromId,
      });
    }
    return { ok: true };
  }

  async finalizeFriendAccept(peerSnap) {
    this.ensureUserSchema();
    const peerId =
      typeof peerSnap?.watcherId === "string" ? peerSnap.watcherId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(peerId)) return { ok: false };

    const existingFriend = this.getFriendRow(peerId);
    if (existingFriend?.status === "blocked") {
      return { ok: false, reason: "blocked" };
    }

    const outbound = this.ctx.storage.sql
      .exec("SELECT target_id FROM outbound_requests WHERE target_id = ?", peerId)
      .toArray();
    if (outbound.length === 0 && existingFriend?.status !== "friend") {
      return { ok: false, reason: "unauthorized" };
    }

    const nowMs = Date.now();
    const cleanName = clampString(peerSnap.username || "", 32) || "Friend";
    const cleanAv = clampString(peerSnap.avatarId || "", 48);
    const existingPubkey = HEX64_RE.test(String(existingFriend?.pubkey || ""))
      ? String(existingFriend.pubkey).toLowerCase()
      : "";
    const incomingPubkey = HEX64_RE.test(peerSnap.pubkey || "")
      ? peerSnap.pubkey.toLowerCase()
      : "";
    const resolvedPubkey = existingPubkey || incomingPubkey;

    this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", peerId);
    this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", peerId);
    const peerKeyJson =
      peerSnap.dmEcdhKey && typeof peerSnap.dmEcdhKey === "object"
        ? JSON.stringify(peerSnap.dmEcdhKey)
        : "";
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, dm_ecdh_key_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'friend', ?, ?)`,
      peerId,
      cleanName,
      cleanAv,
      resolvedPubkey,
      peerKeyJson,
      nowMs,
      nowMs,
    );

    if (peerSnap.online) {
      this.ensureSubscribersHydrated();
      this.onlineSubscribers.add(peerId);
      this.flushSubscribersToAttachment();
    }

    const friendObj = {
      watcherId: peerId,
      username: cleanName,
      avatarId: cleanAv,
      pubkey: resolvedPubkey,
      dmEcdhKey: peerSnap.dmEcdhKey || null,
      online: Boolean(peerSnap.online),
      inRoom: Boolean(peerSnap.inRoom),
      mediaLabel: clampString(peerSnap.mediaLabel || "", 80),
      lastSeenAt: Number(peerSnap.lastSeenAt || nowMs),
    };
    this.broadcastToAuthed({ type: "friendAccepted", friend: friendObj });

    return { ok: true, friend: this.buildLiveSnapshot() };
  }

  async notifyFriendRemoved(peerId) {
    this.ensureUserSchema();
    const cleanId = typeof peerId === "string" ? peerId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(cleanId)) return { ok: false };
    this.ctx.storage.sql.exec(
      "DELETE FROM friends WHERE peer_id = ? AND status = 'friend'",
      cleanId,
    );
    this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", cleanId);
    this.ensureSubscribersHydrated();
    if (this.onlineSubscribers.delete(cleanId)) {
      this.flushSubscribersToAttachment();
    }
    this.broadcastToAuthed({ type: "friendRemoved", watcherId: cleanId });
    await this.triggerCapacityRecoveryReconcile(Date.now());
    return { ok: true };
  }

  async notifyPeerCloseFriend(peerId, enabled) {
    this.ensureUserSchema();
    const cleanId = typeof peerId === "string" ? peerId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(cleanId)) return { ok: false };
    const friendRow = this.getFriendRow(cleanId);
    if (!friendRow || friendRow.status !== "friend") return { ok: false };
    const nextVal = Boolean(enabled);
    this.ctx.storage.sql.exec(
      "UPDATE friends SET peer_marked_close_friend = ? WHERE peer_id = ? AND status = 'friend'",
      nextVal ? 1 : 0,
      cleanId,
    );
    this.broadcastToAuthed({
      type: "friendCloseFriend",
      watcherId: cleanId,
      peerMarkedCloseFriend: nextVal,
    });
    return { ok: true };
  }

  async syncPeerSharedWatchlist(peerId, action, title) {
    this.ensureUserSchema();
    const cleanId = typeof peerId === "string" ? peerId.trim().toLowerCase() : "";
    const cleanAction = action === "add" || action === "remove" ? action : "";
    const cleanTitle = clampString(typeof title === "string" ? title : "", 48).trim();
    if (!WATCHER_ID_RE.test(cleanId) || !cleanAction || !cleanTitle) return { ok: false };
    const friendRow = this.getFriendRow(cleanId);
    if (!friendRow || friendRow.status !== "friend") return { ok: false };
    const curRow = this.ctx.storage.sql
      .exec("SELECT shared_watchlist_json FROM friends WHERE peer_id = ? AND status = 'friend'", cleanId)
      .toArray()[0];
    const curItems = parseSharedWatchlistJson(curRow?.shared_watchlist_json);
    const nextItems = applySharedWatchlistOp(curItems, cleanAction, cleanTitle);
    this.ctx.storage.sql.exec(
      "UPDATE friends SET shared_watchlist_json = ? WHERE peer_id = ? AND status = 'friend'",
      JSON.stringify(nextItems),
      cleanId,
    );
    this.broadcastToAuthed({
      type: "sharedWatchlistUpdated",
      watcherId: cleanId,
      items: nextItems,
      actor: "peer",
      action: cleanAction,
      title: cleanTitle,
    });
    return { ok: true, items: nextItems };
  }

  async deliverDirectMessage(dm) {
    this.ensureUserSchema();
    if (!dm || typeof dm !== "object") {
      return { delivered: false, reason: "invalid" };
    }
    const fromId = typeof dm.fromId === "string" ? dm.fromId.trim().toLowerCase() : "";
    const msgId = clampString(dm.msgId || "", 36);
    if (!WATCHER_ID_RE.test(fromId) || !msgId) {
      return { delivered: false, reason: "invalid" };
    }

    const friendRow = this.getFriendRow(fromId);
    if (!friendRow || friendRow.status !== "friend") {
      return { delivered: false, reason: "unauthorized" };
    }

    const kind =
      dm.kind === "partyInvite"
        ? "partyInvite"
        : dm.kind === "watchTogetherCard"
          ? "watchTogetherCard"
          : "text";
    const text = clampDmWireText(dm.text || "");
    const replyToId = dm.replyToId ? clampString(dm.replyToId, 36) : null;
    const fromUsername = clampString(dm.fromUsername || friendRow.username || "", 32) || "Friend";
    const fromAvatarId = clampString(dm.fromAvatarId ?? friendRow.avatar_id ?? "", 48);
    const sentAt = Number(dm.sentAt || Date.now());

    await this.reapStaleAuthedSockets(Date.now());
    const authed = this.getAuthedSockets();
    if (authed.length > 0) {
      // Zero SQLite writes when recipient is actively connected.
      const liveInvite = kind === "partyInvite" ? sanitizeInviteTicket(dm.invite, true) : null;
      const liveWatchCard = kind === "watchTogetherCard" ? sanitizeWatchCard(dm.watchCard) : null;
      const sentCount = this.broadcastToAuthed({
        type: "directMessage",
        msgId,
        fromWatcherId: fromId,
        fromUsername,
        fromAvatarId,
        text,
        replyToId,
        kind,
        invite: liveInvite,
        watchCard: liveWatchCard,
        sentAt,
      });
      if (sentCount > 0) {
        return { delivered: true, online: true, queued: false };
      }
    }

    // Store-and-forward offline drop-box (strictly capped at 50 messages, strips roomPassword).
    const safeInvite = kind === "partyInvite" ? sanitizeInviteTicket(dm.invite, false) : null;
    const safeWatchCard = kind === "watchTogetherCard" ? sanitizeWatchCard(dm.watchCard) : null;
    const storedExtrasJson =
      kind === "watchTogetherCard" && safeWatchCard
        ? JSON.stringify({ __watchCard: safeWatchCard })
        : safeInvite
          ? JSON.stringify(safeInvite)
          : "";
    this.ctx.storage.transactionSync(() => {
      const senderCount = Number(
        this.ctx.storage.sql
          .exec("SELECT COUNT(*) AS cnt FROM offline_inbox WHERE from_id = ?", fromId)
          .toArray()[0]?.cnt || 0,
      );
      if (senderCount >= MAX_OFFLINE_INBOX_PER_SENDER) {
        this.ctx.storage.sql.exec(
          "DELETE FROM offline_inbox WHERE seq IN (SELECT seq FROM offline_inbox WHERE from_id = ? ORDER BY seq ASC LIMIT ?)",
          fromId,
          senderCount - MAX_OFFLINE_INBOX_PER_SENDER + 1,
        );
      }
      const count = Number(
        this.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM offline_inbox").toArray()[0]?.cnt || 0,
      );
      if (count >= MAX_OFFLINE_INBOX) {
        this.ctx.storage.sql.exec(
          "DELETE FROM offline_inbox WHERE seq IN (SELECT seq FROM offline_inbox ORDER BY seq ASC LIMIT ?)",
          count - MAX_OFFLINE_INBOX + 1,
        );
      }

      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO offline_inbox
         (msg_id, from_id, from_username, from_avatar_id, text, reply_to_id, kind, invite_json, sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        msgId,
        fromId,
        fromUsername,
        fromAvatarId,
        text,
        replyToId || "",
        kind,
        storedExtrasJson,
        sentAt,
      );
    });

    await this.scheduleNextAlarm(sentAt);

    return { delivered: true, online: false, queued: true };
  }

  async deliverDirectMedia(media) {
    this.ensureUserSchema();
    if (!media || typeof media !== "object") {
      return { delivered: false, reason: "invalid" };
    }
    const fromId = typeof media.fromId === "string" ? media.fromId.trim().toLowerCase() : "";
    const mediaId = clampString(media.mediaId || "", 40);
    const kind = media.kind === "voice" ? "voice" : media.kind === "image" ? "image" : "";
    const mime = clampString(media.mime || "", 48);
    const dataB64 = typeof media.dataB64 === "string" ? media.dataB64.trim() : "";
    const sentAt = Number(media.sentAt || Date.now());
    if (!WATCHER_ID_RE.test(fromId) || !mediaId || !kind || !mime || !dataB64 || dataB64.length > MAX_DM_MEDIA_B64_LEN) {
      return { delivered: false, reason: "invalid" };
    }

    const friendRow = this.getFriendRow(fromId);
    if (!friendRow || friendRow.status !== "friend") {
      return { delivered: false, reason: "notFriends" };
    }

    const fromUsername = clampString(media.fromUsername || friendRow.username || "Friend", 48);
    const fromAvatarId = clampString(media.fromAvatarId || friendRow.avatar_id || "", 32);
    await this.reapStaleAuthedSockets(Date.now());
    const authed = this.getAuthedSockets();

    // Online peer -> pure WS relay, ZERO SQLite writes!
    if (authed.length > 0) {
      this.broadcastToAuthed({
        type: "directMedia",
        fromWatcherId: fromId,
        fromUsername,
        fromAvatarId,
        mediaId,
        kind,
        mime,
        dataB64,
        meta: media.meta || {},
        sentAt,
      });
      return { delivered: true, online: true, queued: false };
    }

    // Offline peer -> strict 3-item FIFO drop-box, 24h TTL (30m for voice), purge on ackMedia or alarm
    const metaJson = JSON.stringify(media.meta || {});
    const mediaTtlMs = kind === "voice" ? VOICE_MEDIA_TTL_MS : OFFLINE_MEDIA_TTL_MS;
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "DELETE FROM offline_media WHERE (kind = 'voice' AND sent_at < ?) OR (kind != 'voice' AND sent_at < ?)",
        sentAt - VOICE_MEDIA_TTL_MS,
        sentAt - OFFLINE_MEDIA_TTL_MS,
      );
      const count = Number(
        this.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM offline_media").toArray()[0]?.cnt || 0,
      );
      if (count >= MAX_OFFLINE_MEDIA_PER_USER) {
        this.ctx.storage.sql.exec(
          "DELETE FROM offline_media WHERE seq IN (SELECT seq FROM offline_media ORDER BY seq ASC LIMIT ?)",
          count - MAX_OFFLINE_MEDIA_PER_USER + 1,
        );
      }
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO offline_media (media_id, from_id, from_username, from_avatar_id, kind, mime, data_b64, meta_json, sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        mediaId,
        fromId,
        fromUsername,
        fromAvatarId,
        kind,
        mime,
        dataB64,
        metaJson,
        sentAt,
      );
    });

    await this.scheduleNextAlarm(sentAt);

    return { delivered: true, online: false, queued: true };
  }

  enqueueOfflineMutation(kind, fromId, msgId, payloadText, emoji, added, tsMs) {
    this.ctx.storage.transactionSync(() => {
      if (kind === "dmRead") {
        this.ctx.storage.sql.exec(
          "DELETE FROM offline_mutations WHERE kind = 'dmRead' AND from_id = ?",
          fromId,
        );
      }
      const count = Number(
        this.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM offline_mutations").toArray()[0]?.cnt || 0,
      );
      if (count >= MAX_OFFLINE_MUTATIONS) {
        this.ctx.storage.sql.exec(
          "DELETE FROM offline_mutations WHERE seq IN (SELECT seq FROM offline_mutations ORDER BY seq ASC LIMIT ?)",
          count - MAX_OFFLINE_MUTATIONS + 1,
        );
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO offline_mutations (kind, from_id, msg_id, payload, emoji, added, ts_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        kind,
        fromId,
        msgId || "",
        payloadText || "",
        emoji || "",
        added ? 1 : 0,
        tsMs,
      );
    });
  }

  async deliverDmEphemeral(payload) {
    this.ensureUserSchema();
    if (!payload || typeof payload !== "object") return { delivered: false };
    const fromId =
      typeof payload.fromWatcherId === "string" ? payload.fromWatcherId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(fromId)) return { delivered: false };
    const friendRow = this.getFriendRow(fromId);
    if (!friendRow || friendRow.status !== "friend") return { delivered: false };
    const authed = this.getAuthedSockets();
    if (authed.length === 0) {
      if (payload.type === "dmReaction" && payload.msgId && payload.emoji) {
        this.enqueueOfflineMutation(
          "dmReaction",
          fromId,
          clampString(payload.msgId, 36),
          "",
          clampString(payload.emoji, 16),
          Boolean(payload.added),
          Number(payload.sentAt || Date.now()),
        );
        return { delivered: true, queued: true };
      }
      if (payload.type === "dmRead" && Number(payload.upToTs || 0) > 0) {
        this.enqueueOfflineMutation(
          "dmRead",
          fromId,
          "",
          String(Number(payload.upToTs)),
          "",
          0,
          Number(payload.sentAt || Date.now()),
        );
        return { delivered: true, queued: true };
      }
      return { delivered: false };
    }
    this.broadcastToAuthed(payload);
    return { delivered: true };
  }

  async deliverDmMutation(payload) {
    this.ensureUserSchema();
    if (!payload || typeof payload !== "object") return { ok: false };
    const fromId =
      typeof payload.fromWatcherId === "string" ? payload.fromWatcherId.trim().toLowerCase() : "";
    const msgId = clampString(payload.msgId || "", 36);
    if (!WATCHER_ID_RE.test(fromId) || !msgId) return { ok: false };
    const friendRow = this.getFriendRow(fromId);
    if (!friendRow || friendRow.status !== "friend") return { ok: false };

    if (payload.type === "dmEdit") {
      const text = clampDmWireText(payload.text || "");
      if (!text) return { ok: false };
      const editedAtMs = Number(payload.editedAtMs || Date.now());
      const inboxMatch = this.ctx.storage.sql
        .exec("SELECT 1 FROM offline_inbox WHERE msg_id = ? AND from_id = ?", msgId, fromId)
        .toArray();
      if (inboxMatch.length > 0) {
        this.ctx.storage.sql.exec(
          "UPDATE offline_inbox SET text = ? WHERE msg_id = ? AND from_id = ?",
          text,
          msgId,
          fromId,
        );
      } else if (this.getAuthedSockets().length === 0) {
        this.enqueueOfflineMutation("dmEdit", fromId, msgId, text, "", 0, editedAtMs);
      }
      if (this.getAuthedSockets().length > 0) {
        this.broadcastToAuthed({
          type: "dmEdit",
          fromWatcherId: fromId,
          msgId,
          text,
          editedAtMs,
        });
      }
      return { ok: true };
    }

    if (payload.type === "dmDelete") {
      const deletedAtMs = Number(payload.deletedAtMs || Date.now());
      const inboxMatch = this.ctx.storage.sql
        .exec("SELECT 1 FROM offline_inbox WHERE msg_id = ? AND from_id = ?", msgId, fromId)
        .toArray();
      if (inboxMatch.length > 0) {
        this.ctx.storage.sql.exec(
          "DELETE FROM offline_inbox WHERE msg_id = ? AND from_id = ?",
          msgId,
          fromId,
        );
      } else if (this.getAuthedSockets().length === 0) {
        this.enqueueOfflineMutation("dmDelete", fromId, msgId, "", "", 0, deletedAtMs);
      }
      if (this.getAuthedSockets().length > 0) {
        this.broadcastToAuthed({
          type: "dmDelete",
          fromWatcherId: fromId,
          msgId,
        });
      }
      return { ok: true };
    }

    return { ok: false };
  }

  async deliverInvite(invite) {
    this.ensureUserSchema();
    if (!invite || typeof invite !== "object") {
      return { delivered: false, reason: "invalid" };
    }
    const fromWatcherId =
      typeof invite.fromWatcherId === "string" ? invite.fromWatcherId.trim().toLowerCase() : "";
    const roomName = clampString(invite.roomName || "", 64);
    if (!WATCHER_ID_RE.test(fromWatcherId) || !roomName) {
      return { delivered: false, reason: "invalid" };
    }

    const friendRow = this.getFriendRow(fromWatcherId);
    if (friendRow?.status === "blocked") {
      return { delivered: false, reason: "unauthorized" };
    }

    const isFriend = Boolean(friendRow && friendRow.status === "friend");
    const cap = typeof invite.targetCap === "string" ? invite.targetCap.trim().toLowerCase() : "";
    const meta = this.readMeta();
    if (!meta) {
      return { delivered: false, reason: "offline" };
    }

    const authed = this.getAuthedSockets();
    if (!isFriend) {
      if (!HEX32_RE.test(cap) || !meta.capHash) {
        return { delivered: false, reason: "unauthorized" };
      }
      const capHash = await sha256Hex(cap);
      const isPrivateCap = constantTimeEqualHex(capHash, meta.capHash);
      if (!isPrivateCap) {
        const expectedRoomHash = await sha256Hex(roomName);
        const inRoom = authed.some((s) => Boolean(s.att.inRoom));
        const hasRoomTok = inRoom && (await this.hasValidRoomToken(cap, expectedRoomHash));
        if (!hasRoomTok) {
          return { delivered: false, reason: "unauthorized" };
        }
      }
    }

    if (authed.length === 0) {
      return { delivered: false, reason: "offline" };
    }

    const nowMs = Date.now();
    const coolKey = `${fromWatcherId}:${roomName}`;
    const prevAt = this.senderCooldowns.get(coolKey) || 0;
    if (nowMs - prevAt < SENDER_COOLDOWN_MS) {
      return { delivered: true, reason: "coalesced" };
    }
    this.senderCooldowns.set(coolKey, nowMs);
    if (this.senderCooldowns.size > 64) {
      for (const [k, ts] of this.senderCooldowns.entries()) {
        if (nowMs - ts >= SENDER_COOLDOWN_MS) {
          this.senderCooldowns.delete(k);
        }
      }
    }

    const payload = {
      type: "invite",
      inviteId: crypto.randomUUID().slice(0, 12),
      fromWatcherId,
      fromUsername: clampString(invite.fromUsername || "", 32) || "Friend",
      fromAvatarId: clampString(invite.fromAvatarId || "", 48),
      roomName,
      roomNickname: clampString(invite.roomNickname || "", 40),
      literalRoom: Boolean(invite.literalRoom),
      serverHost: clampString(invite.serverHost || "", 128),
      mediaTitle: clampString(invite.mediaTitle || "", 80),
      // Kept ephemeral in-flight only; never persisted to SQLite storage.
      roomPassword: clampString(invite.roomPassword || "", 128),
      sentAt: nowMs,
    };

    for (const { ws } of authed) {
      this.sendJson(ws, payload);
    }
    return { delivered: true, reason: null };
  }

  async claimHandle(input) {
    this.ensureHandleDirSchema();
    const handleKey = typeof input?.handleKey === "string" ? input.handleKey.trim().toLowerCase() : "";
    const watcherId = typeof input?.watcherId === "string" ? input.watcherId.trim().toLowerCase() : "";
    const friendTag = typeof input?.friendTag === "string" ? input.friendTag.trim().toLowerCase() : "";
    if (!handleKey || !WATCHER_ID_RE.test(watcherId) || !FRIEND_TAG_RE.test(friendTag)) {
      return { ok: false, reason: "invalid" };
    }
    const nowMs = Date.now();
    this.ctx.storage.sql.exec(
      "DELETE FROM handle_claims WHERE handle_key IN (SELECT handle_key FROM handle_claims WHERE updated_at < ? LIMIT 100)",
      nowMs - HANDLE_CLAIM_TTL_MS,
    );
    const existing = this.ctx.storage.sql
      .exec("SELECT watcher_id FROM handle_claims WHERE handle_key = ?", handleKey)
      .toArray();
    if (existing.length > 0 && String(existing[0].watcher_id) !== watcherId) {
      return { ok: false, reason: "taken" };
    }
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO handle_claims (handle_key, watcher_id, friend_tag, updated_at) VALUES (?, ?, ?, ?)",
      handleKey,
      watcherId,
      friendTag,
      nowMs,
    );
    return { ok: true };
  }

  async releaseHandle(input) {
    this.ensureHandleDirSchema();
    const handleKey = typeof input?.handleKey === "string" ? input.handleKey.trim().toLowerCase() : "";
    const watcherId = typeof input?.watcherId === "string" ? input.watcherId.trim().toLowerCase() : "";
    if (!handleKey || !WATCHER_ID_RE.test(watcherId)) {
      return { ok: false };
    }
    this.ctx.storage.sql.exec(
      "DELETE FROM handle_claims WHERE handle_key = ? AND watcher_id = ?",
      handleKey,
      watcherId,
    );
    return { ok: true };
  }

  async resolveHandle(handleKey) {
    this.ensureHandleDirSchema();
    const clean = typeof handleKey === "string" ? handleKey.trim().toLowerCase() : "";
    if (!clean) return null;
    const rows = this.ctx.storage.sql
      .exec("SELECT watcher_id, friend_tag FROM handle_claims WHERE handle_key = ?", clean)
      .toArray();
    if (rows.length === 0) return null;
    return {
      watcherId: String(rows[0].watcher_id),
      friendTag: String(rows[0].friend_tag),
    };
  }

  async getBoundPubkey() {
    this.ensureUserSchema();
    const meta = this.readMeta();
    return HEX64_RE.test(meta?.pubkey || "") ? meta.pubkey.toLowerCase() : null;
  }

  async oauthGetBinding() {
    const rec = await this.ctx.storage.get("oauthBinding");
    return rec && typeof rec === "object" ? rec : null;
  }

  async oauthSetBinding(record) {
    if (!record || typeof record !== "object") return { ok: false };
    await this.ctx.storage.put("oauthBinding", record);
    return { ok: true };
  }

  async adminListHandleClaims() {
    this.ensureHandleDirSchema();
    const rows = this.ctx.storage.sql
      .exec("SELECT handle_key, watcher_id, updated_at FROM handle_claims ORDER BY updated_at DESC LIMIT 500")
      .toArray();
    return rows.map((r) => ({
      handleKey: String(r.handle_key || ""),
      watcherId: String(r.watcher_id || ""),
      updatedAt: Number(r.updated_at || 0),
    }));
  }

  async adminGetProfile() {
    this.ensureUserSchema();
    const m = this.readMeta();
    await this.reapStaleAuthedSockets(Date.now());
    const authed = this.getAuthedSockets();
    const friendRows = this.ctx.storage.sql
      .exec("SELECT peer_id, username, avatar_id, updated_at FROM friends WHERE status = 'friend' LIMIT 60")
      .toArray();
    if (!m && authed.length === 0 && friendRows.length === 0) {
      return { ok: false };
    }
    const visible = authed.filter((s) => !s.att.invisible);
    const latest = visible.length > 0
      ? visible[visible.length - 1].att
      : authed.length > 0
        ? authed[authed.length - 1].att
        : null;
    return {
      ok: true,
      watcherId: latest?.selfId || m?.selfId || "",
      username: latest?.username || m?.username || "",
      avatarId: latest?.avatarId || m?.avatarId || "",
      handle: m?.handleName && m?.handleTag ? `${m.handleName}#${m.handleTag}` : "",
      online: authed.length > 0,
      invisible: authed.length > 0 ? Boolean(latest?.invisible) : false,
      inRoom: authed.length > 0 && authed.some((s) => Boolean(s.att.inRoom)),
      mediaLabel: authed.length > 0 ? authed.map((s) => s.att.mediaLabel).find(Boolean) || "" : "",
      availability:
        authed.length > 0
          ? latest?.invisible
            ? "invisible"
            : latest?.availability || "online"
          : "offline",
      customStatus: authed.length > 0 ? latest?.customStatus || "" : "",
      country: latest?.country || "XX",
      friendsCount: friendRows.length,
      lastSeenAt:
        authed.length > 0
          ? Date.now()
          : Number(this.inMemoryLastSeenAt || m?.lastSeenAt || m?.updatedAt || 0),
      updatedAt: Number(m?.updatedAt || 0),
      friendPeers: friendRows.map((f) => ({
        watcherId: String(f.peer_id || ""),
        username: String(f.username || ""),
        avatarId: String(f.avatar_id || ""),
        updatedAt: Number(f.updated_at || 0),
      })),
    };
  }

  async adminSetControls(controls) {
    this.ensureUserSchema();
    if (!controls || typeof controls !== "object") return { ok: false };
    const nowMs = Date.now();
    const cleanTier = clampString(controls.badgeTier || "none", 24) || "none";
    const cleanLabel = cleanTier === "none" ? "" : clampString(controls.badgeLabel || "", 32);
    const cleanStatus =
      controls.status === "banned" || controls.status === "suspended" ? controls.status : "active";
    const cleanReason = cleanStatus === "active" ? "" : clampString(controls.banReason || "", 200);
    const cleanExp =
      cleanStatus === "suspended" && Number(controls.banExpiresAtMs) > 0
        ? Math.floor(Number(controls.banExpiresAtMs))
        : null;
    const saved = {
      badgeTier: cleanTier,
      badgeLabel: cleanLabel,
      status: cleanStatus,
      banReason: cleanReason,
      banExpiresAtMs: cleanExp,
      voiceMuted: Boolean(controls.voiceMuted),
      chatMuted: Boolean(controls.chatMuted),
    };
    this.adminControlsCache = saved;
    await this.ctx.storage.put("adminControls", saved);

    const isRestricted =
      saved.status === "banned" || (saved.status === "suspended" && saved.banExpiresAtMs > nowMs);
    if (isRestricted) {
      this.broadcastToAuthed({
        type: "adminRestriction",
        status: saved.status,
        reason: saved.banReason,
        expiresAtMs: saved.status === "suspended" ? saved.banExpiresAtMs : null,
      });
      const authed = this.getAuthedSockets();
      for (const { ws } of authed) {
        this.evictPresenceSocket(
          ws,
          4030,
          saved.status === "banned" ? "Account banned" : "Account suspended",
        );
      }
      await this.pushStateToOnlineSubscribers(this.buildLiveSnapshot(), true);
      return { ok: true, evictedSockets: authed.length };
    }

    this.broadcastToAuthed({
      type: "adminStatus",
      badgeTier: saved.badgeTier,
      badgeLabel: saved.badgeLabel,
      voiceMuted: saved.voiceMuted,
      chatMuted: saved.chatMuted,
    });
    await this.pushStateToOnlineSubscribers(this.buildLiveSnapshot(), true);
    return { ok: true, evictedSockets: 0 };
  }

  async adminKick(reason = "") {
    const cleanReason = clampString(reason || "", 160);
    const authed = this.getAuthedSockets();
    if (authed.length > 0) {
      this.broadcastToAuthed({
        type: "adminKick",
        reason: cleanReason,
      });
      for (const { ws } of authed) {
        this.evictPresenceSocket(ws, 4031, cleanReason || "Kicked by administrator");
      }
      await this.pushStateToOnlineSubscribers(this.buildLiveSnapshot(), true);
    }
    return { ok: true, kickedSockets: authed.length };
  }

  async adminSendNotice(notice) {
    if (!notice || typeof notice !== "object" || !notice.message) {
      return { ok: false, delivery: "failed", deliveredCount: 0 };
    }
    const cleanNotice = {
      ...(typeof notice.broadcastId === "string" && notice.broadcastId ? { broadcastId: clampString(notice.broadcastId, 32) } : {}),
      title: clampString(notice.title || "Notice from Epilod", 64) || "Notice from Epilod",
      message: clampMultiline(notice.message, 280),
      severity: notice.severity === "warning" ? "warning" : "info",
      sentAt: Number(notice.sentAt || Date.now()),
    };
    const deliveredCount = this.broadcastToAuthed({
      type: "adminNotice",
      ...cleanNotice,
    });
    if (deliveredCount > 0) {
      if (cleanNotice.broadcastId) {
        try {
          await this.ctx.storage.put("seenBroadcastId", cleanNotice.broadcastId);
        } catch {}
      }
      return { ok: true, delivery: "live", deliveredCount };
    }
    await this.ctx.storage.put("pendingAdminNotice", cleanNotice);
    return { ok: true, delivery: "queued", deliveredCount: 0 };
  }

  async adminResetProfile({ resetName = false, resetAvatar = false } = {}) {
    this.ensureUserSchema();
    const m = this.readMeta();
    const nextUsername = resetName ? "Watcher" : m?.username || "";
    const nextAvatarId = resetAvatar ? "snoo-violet" : m?.avatarId || "";
    if (m) {
      this.ctx.storage.sql.exec(
        "UPDATE presence_meta SET username = ?, avatar_id = ?, updated_at = ? WHERE id = 1",
        nextUsername,
        nextAvatarId,
        Date.now(),
      );
    }
    for (const { ws, att } of this.getAuthedSockets()) {
      if (resetName) att.username = "Watcher";
      if (resetAvatar) att.avatarId = "snoo-violet";
      this.saveAttachment(ws, att);
    }
    this.broadcastToAuthed({
      type: "adminProfileReset",
      resetName: Boolean(resetName),
      resetAvatar: Boolean(resetAvatar),
      username: resetName ? "Watcher" : undefined,
      avatarId: resetAvatar ? "snoo-violet" : undefined,
    });
    await this.pushStateToOnlineSubscribers(this.buildLiveSnapshot(), true);
    return { ok: true };
  }

  async oauthClearBinding() {
    await this.ctx.storage.delete("oauthBinding");
    return { ok: true };
  }
}
