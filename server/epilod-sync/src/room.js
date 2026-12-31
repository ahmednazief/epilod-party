import { DurableObject } from "cloudflare:workers";
import { extractWatcherIdFromPayload, recordRoomActivityBatch } from "./telemetry.js";
import { flushCfUsageCounters, recordServerError } from "./betaObservability.js";
import { signDiagToken } from "./diag.js";

const MAX_ROOM_USERS = 16;
const MAX_WATCHERS = 32;
const MAX_MESSAGE_BYTES = 4096;
const MAX_VOICE_NOTE_BYTES = 72 * 1024;
const MAX_CHAT_CHARS = 500;
const MAX_USERNAME_CHARS = 48;
const MAX_FILENAME_CHARS = 240;
const MAX_STRIKES = 10;
const STRIKE_DECAY_MS = 60_000;
const HOST_RECONNECT_GRACE_MS = 60_000;
const EMPTY_CLEANUP_ALARM_MS = 65_000;
const LIVENESS_ALARM_MS = 180_000;
const GHOST_IDLE_TIMEOUT_MS = 90_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const SERVER_VERSION = "1.1.0";
const SERVER_CAPS = ["readygate", "clientts", "status", "outbox", "peekproof", "p2pstream1"];
const RTT_PERSIST_DELTA_MS = 20;
const RTT_PERSIST_COOLDOWN_MS = 15_000;

export function shouldPersistRttAttachment({
  persistedRttMs,
  nextRttMs,
  lastPersistedAtMs = 0,
  nowMs,
  forcePersist = false,
}) {
  if (typeof nextRttMs !== "number" || !Number.isFinite(nextRttMs) || nextRttMs < 0) {
    return false;
  }
  if (forcePersist || typeof persistedRttMs !== "number" || !Number.isFinite(persistedRttMs)) {
    return true;
  }
  if (Math.abs(persistedRttMs - nextRttMs) < RTT_PERSIST_DELTA_MS) {
    return false;
  }
  return nowMs - (lastPersistedAtMs || 0) >= RTT_PERSIST_COOLDOWN_MS;
}

const TEXT_ENCODER = new TextEncoder();

const RATE_LIMITS = {
  playback: { max: 12, windowMs: 2_000 },
  chat: { max: 8, windowMs: 2_000 },
  typing: { max: 2, windowMs: 2_000 },
  p2pSignal: { max: 90, windowMs: 60_000 },
  avatar: { max: 45, windowMs: 60_000 },
  ping: { max: 6, windowMs: 10_000 },
  control: { max: 16, windowMs: 5_000 },
  status: { max: 4, windowMs: 4_000 },
  voiceStatus: { max: 16, windowMs: 4_000 },
  voiceNote: { max: 4, windowMs: 15_000 },
  turnCreds: { max: 12, windowMs: 3_600_000 },
  diagToken: { max: 6, windowMs: 60_000 },
  streamCtrl: { max: 6, windowMs: 10_000 },
  streamRequest: { max: 1, windowMs: 30_000 },
};

function log(level, event, fields = {}) {
  try {
    console.log(JSON.stringify({ level, event, ...fields, ts: Date.now() }));
  } catch {}
}

function stripUnsafeUnicode(str, { allowNewlines = false, allowJoiners = false } = {}) {
  if (typeof str !== "string") return "";
  let clean = allowNewlines ? str.replace(/\r\n?/g, "\n") : str;
  const controlPattern = allowNewlines
    ? /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g
    : /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
  clean = clean.replace(controlPattern, "");
  if (!allowJoiners) {
    clean = clean.replace(/[\u200C\u200D]/g, "");
  }
  return clean.trim();
}

function clampString(str, maxLen, opts = undefined) {
  const clean = stripUnsafeUnicode(str, opts);
  return clean.length > maxLen ? clean.slice(0, maxLen) : clean;
}

function isFiniteNonNeg(n) {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 && n < 1e7;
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
  const data = TEXT_ENCODER.encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomTokenHex() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sanitizeCaps(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 16)) {
    const clean = clampString(item, 24);
    if (clean) out.push(clean);
  }
  return out;
}

function hasCap(att, cap) {
  return Array.isArray(att?.caps) && att.caps.includes(cap);
}

function sanitizeFile(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = clampString(raw.name, MAX_FILENAME_CHARS);
  if (!name) return null;
  const size =
    typeof raw.size === "number" && Number.isFinite(raw.size) && raw.size >= 0
      ? Math.floor(raw.size)
      : null;
  const sizeHash =
    typeof raw.sizeHash === "string" ? clampString(raw.sizeHash, 64) || null : null;
  const duration = isFiniteNonNeg(raw.duration) ? raw.duration : null;
  const out = { name, size, sizeHash, duration };
  if (raw.isStreamViewer === true) {
    out.isStreamViewer = true;
  }
  return out;
}

const VALID_STREAM_MODES = new Set(["remux", "transcode", "audio_only"]);

function sanitizeStreamInfo(raw, hostUsername) {
  if (!raw || typeof raw !== "object") return null;
  const sessionId =
    typeof raw.sessionId === "string" ? raw.sessionId.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{16,64}$/.test(sessionId)) return null;
  const mode = typeof raw.mode === "string" ? raw.mode.trim().toLowerCase() : "";
  if (!VALID_STREAM_MODES.has(mode)) return null;
  const mediaName = clampString(raw.mediaName, MAX_FILENAME_CHARS);
  if (!mediaName) return null;
  const info = {
    sessionId,
    hostUsername: clampString(hostUsername, MAX_USERNAME_CHARS),
    mode,
    mediaName,
  };
  if (isFiniteNonNeg(raw.durationSecs)) {
    info.durationSecs = raw.durationSecs;
  }
  if (
    typeof raw.segDurationMs === "number" &&
    Number.isFinite(raw.segDurationMs) &&
    raw.segDurationMs >= 200 &&
    raw.segDurationMs <= 15_000
  ) {
    info.segDurationMs = Math.round(raw.segDurationMs);
  }
  if (typeof raw.sizeHash === "string") {
    const sh = clampString(raw.sizeHash, 64);
    if (sh) info.sizeHash = sh;
  }
  if (
    typeof raw.bitrateKbps === "number" &&
    Number.isFinite(raw.bitrateKbps) &&
    raw.bitrateKbps >= 32 &&
    raw.bitrateKbps <= 20_000
  ) {
    info.bitrateKbps = Math.round(raw.bitrateKbps);
  }
  if (raw.hasHdr === true) {
    info.hasHdr = true;
  }
  const hasStartSegIdx = raw.startSegIdx !== undefined && raw.startSegIdx !== null;
  const hasAlignedStartSecs = raw.alignedStartSecs !== undefined && raw.alignedStartSecs !== null;
  if (hasStartSegIdx !== hasAlignedStartSecs) {
    return null;
  }
  if (hasStartSegIdx && hasAlignedStartSecs) {
    if (
      typeof raw.startSegIdx !== "number" ||
      !Number.isInteger(raw.startSegIdx) ||
      raw.startSegIdx < 0 ||
      raw.startSegIdx > 1_000_000 ||
      typeof raw.alignedStartSecs !== "number" ||
      !Number.isFinite(raw.alignedStartSecs) ||
      raw.alignedStartSecs < 0
    ) {
      return null;
    }
    info.startSegIdx = raw.startSegIdx;
    info.alignedStartSecs = raw.alignedStartSecs;
  }
  if (TEXT_ENCODER.encode(JSON.stringify(info)).byteLength >= 500) {
    return null;
  }
  return info;
}

function defaultRoomState() {
  return {
    position: 0,
    paused: true,
    seq: 0,
    serverTimeMs: Date.now(),
    setBy: null,
    hostOnly: false,
    hostUsername: null,
    hostTokenHash: null,
    hostDisconnectedAt: null,
    admins: [],
    passwordHash: null,
    emptySince: null,
    sessionStartedAt: null,
    peekProofHash: null,
    roomNamePayload: null,
    roomNameBy: null,
    coordEpoch: 1,
    speed: 1,
    locked: false,
    kickedClients: {},
    admittedClientKeys: {},
    lastSubDelaySync: null,
    activeStream: null,
  };
}

function extractAvatarIdFromPayload(raw) {
  if (typeof raw !== "string" || !raw.startsWith("~EP2:AV:")) return "";
  return raw.slice("~EP2:AV:".length).trim().slice(0, 48);
}

function clampSpeed(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0.5, Math.min(2.0, Math.round(v * 100) / 100)) : 1;
}

export function parseTurnIceServersResponse(data) {
  const rawList = Array.isArray(data?.iceServers)
    ? data.iceServers
    : data?.iceServers && typeof data.iceServers === "object"
      ? [data.iceServers]
      : [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== "object") continue;
    const username = typeof entry.username === "string" ? entry.username.trim() : "";
    const credential = typeof entry.credential === "string" ? entry.credential.trim() : "";
    if (!username || !credential) continue;
    const rawUrls = Array.isArray(entry.urls)
      ? entry.urls
      : typeof entry.urls === "string"
        ? [entry.urls]
        : [];
    const urls = rawUrls
      .filter((u) => typeof u === "string")
      .map((u) => u.trim())
      .filter((u) => {
        const lower = u.toLowerCase();
        return lower.startsWith("turn:") || lower.startsWith("turns:");
      })
      .slice(0, 8);
    if (urls.length > 0) {
      return { username, credential, urls };
    }
  }
  return null;
}

export function classifyTurnUpstreamFailure(status, parsedBody = null) {
  const code = Number(status);
  let category = "unknown_status";
  if (code === 401) category = "auth_failed";
  else if (code === 403) category = "forbidden_or_inactive";
  else if (code === 404) category = "invalid_key_id";
  else if (code === 429) category = "rate_limited";
  else if (code >= 400 && code < 500) category = "client_error";
  else if (code >= 500 && code < 600) category = "server_error";

  const rawErrCode =
    parsedBody?.errors?.[0]?.code ?? parsedBody?.errorCode ?? parsedBody?.code ?? null;
  const errorCode =
    rawErrCode !== null && rawErrCode !== undefined
      ? String(rawErrCode).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || null
      : null;

  return {
    status: Number.isFinite(code) ? code : 0,
    category,
    errorCode,
  };
}

export class RoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rateState = new WeakMap();
    this.attCache = new WeakMap();
    this.ephemeralMetrics = new WeakMap();
    this.cachedState = null;
    this.schemaReady = false;
    this.badPasswordMap = new Map();
    this.persistedRateLimitsState = null;
    this.recentActionIds = [];
    this.streamRequestByUser = new Map();
    this.lastRoomStreamRequestAt = 0;
    this.lastRoomAnalyticsAt = 0;
    this.knownRoomName = "";
    this.usageCounters = {};

    // Zero-compute edge auto-response for lightweight keepalive pings.
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong")
    );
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

  takeUsageCounters() {
    const cur = this.usageCounters;
    this.usageCounters = {};
    return cur;
  }

  saveAttachment(ws, att) {
    this.bumpUsage("sqlite_writes", 1);
    this.attCache.set(ws, att);
    try {
      ws.serializeAttachment(att);
    } catch {
      // Socket may already be closing or attachment temporarily over budget.
    }
  }

  getMetrics(ws) {
    let m = this.ephemeralMetrics.get(ws);
    if (!m) {
      m = {};
      this.ephemeralMetrics.set(ws, m);
    }
    return m;
  }

  computeNextLivenessAlarm(state, nowMs) {
    let target = nowMs + LIVENESS_ALARM_MS;
    if (state?.hostOnly && state?.hostDisconnectedAt) {
      const graceTarget = state.hostDisconnectedAt + HOST_RECONNECT_GRACE_MS + 1_000;
      if (graceTarget < target) {
        target = Math.max(nowMs + 1_000, graceTarget);
      }
    }
    return target;
  }

  syncRoomAnalytics(roomName, nowMs = Date.now(), force = false, departedPeer = null) {
    if (roomName) this.knownRoomName = roomName;
    const rName = roomName || this.knownRoomName;
    if (!rName || !this.env?.ANALYTICS_DB) return;
    if (!force && !departedPeer && nowMs - this.lastRoomAnalyticsAt < 180_000) return;
    this.lastRoomAnalyticsAt = nowMs;
    const active = this.getActiveSockets();
    const peers = [];
    for (const { ws, att } of active) {
      const metrics = this.getMetrics(ws);
      const prevSync = Number(metrics.lastAnalyticsSyncAt || att.lastAnalyticsSyncAt || att.joinedAt || nowMs);
      const elapsedSec = Math.max(0, Math.round((nowMs - prevSync) / 1000));
      metrics.lastAnalyticsSyncAt = nowMs;
      peers.push({
        peerKey: att.clientId || `${att.clientKey || "anon"}:${(att.username || "").toLowerCase()}`,
        watcherId: extractWatcherIdFromPayload(att.watcherPayload),
        username: clampString(att.username || "", 32),
        avatarId: extractAvatarIdFromPayload(att.avatarPayload),
        mediaLabel: att.file?.name ? clampString(att.file.name, 80) : "",
        sessionKey: att.connId || String(att.joinedAt || nowMs),
        clientVersion: att.clientVersion || "",
        country: att.country || "XX",
        inVoice: Boolean(att.inVoice),
        hasFile: Boolean(att.file),
        joinedAtMs: att.joinedAt || nowMs,
        elapsedSec,
        ended: false,
      });
    }
    if (departedPeer) {
      peers.push(departedPeer);
    }
    const voiceCount = active.filter(({ att }) => Boolean(att?.inVoice)).length;
    const usageSnap = this.takeUsageCounters();
    const hasUsage = Object.keys(usageSnap).length > 0;
    this.ctx.waitUntil(
      Promise.all([
        recordRoomActivityBatch(this.env.ANALYTICS_DB, {
          roomName: rName,
          peers,
          voiceCount,
          activeCount: active.length,
          nowMs,
        }),
        hasUsage ? flushCfUsageCounters(this.env.ANALYTICS_DB, usageSnap, nowMs) : Promise.resolve(),
      ]).catch(() => {}),
    );
  }

  ensureSchema() {
    if (this.schemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS room_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room_rate_limits (
        bucket TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_room_rl_window ON room_rate_limits(window_start);
    `);
    this.schemaReady = true;
  }

  getPersistedBadPassword(clientKey, nowMs) {
    this.ensureSchema();
    const bucket = `pw:${clientKey}`;
    const rows = this.ctx.storage.sql
      .exec("SELECT window_start, count FROM room_rate_limits WHERE bucket = ?", bucket)
      .toArray();
    if (rows.length > 0) {
      const startMs = Number(rows[0].window_start || 0);
      const count = Number(rows[0].count || 0);
      if (nowMs - startMs < 60_000) {
        return { startMs, count };
      }
    }
    return { startMs: nowMs, count: 0 };
  }

  recordPersistedBadPassword(clientKey, startMs, count) {
    this.ensureSchema();
    this.bumpUsage("sqlite_writes", 1);
    this.persistedRateLimitsState = true;
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO room_rate_limits (bucket, window_start, count) VALUES (?, ?, ?)",
      `pw:${clientKey}`,
      startMs,
      count,
    );
  }

  clearPersistedBadPassword(clientKey) {
    this.ensureSchema();
    this.bumpUsage("sqlite_writes", 1);
    this.ctx.storage.sql.exec("DELETE FROM room_rate_limits WHERE bucket = ?", `pw:${clientKey}`);
  }

  consumePersistedTurnRateLimit(clientKey, nowMs = Date.now(), maxGrants = 12, windowMs = 3_600_000) {
    this.ensureSchema();
    const bucket = `turn:${clientKey || "anon"}`;
    let allowed = false;
    this.ctx.storage.transactionSync(() => {
      const rows = this.ctx.storage.sql
        .exec("SELECT window_start, count FROM room_rate_limits WHERE bucket = ?", bucket)
        .toArray();
      let startMs = nowMs;
      let count = 0;
      if (rows.length > 0) {
        const prevStart = Number(rows[0].window_start || 0);
        const prevCount = Number(rows[0].count || 0);
        if (nowMs - prevStart < windowMs) {
          startMs = prevStart;
          count = prevCount;
        }
      }
      if (count >= maxGrants) {
        allowed = false;
        return;
      }
      this.bumpUsage("sqlite_writes", 1);
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO room_rate_limits (bucket, window_start, count) VALUES (?, ?, ?)",
        bucket,
        startMs,
        count + 1,
      );
      this.persistedRateLimitsState = true;
      allowed = true;
    });
    return allowed;
  }

  loadState() {
    if (this.cachedState) return this.cachedState;
    this.ensureSchema();
    const rows = this.ctx.storage.sql
      .exec("SELECT json FROM room_state WHERE id = 1")
      .toArray();
    if (rows.length > 0 && typeof rows[0].json === "string") {
      try {
        this.cachedState = { ...defaultRoomState(), ...JSON.parse(rows[0].json) };
        return this.cachedState;
      } catch {
        // Corrupted row fallback
      }
    }
    this.cachedState = defaultRoomState();
    return this.cachedState;
  }

  saveState(state) {
    this.bumpUsage("sqlite_writes", 1);
    this.cachedState = state;
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO room_state (id, json) VALUES (1, ?)",
      JSON.stringify(state)
    );
  }

  async ensureAlarmAt(targetMs) {
    const existing = await this.ctx.storage.getAlarm();
    if (existing === null || existing > targetMs + 2_000) {
      await this.ctx.storage.setAlarm(targetMs);
    }
  }

  evictStaleUnjoinedSockets(nowMs = Date.now()) {
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (att?.watcher) continue;
      if (!att || (!att.joined && nowMs - (att.joinedAt || 0) > HANDSHAKE_TIMEOUT_MS)) {
        try {
          ws.close(1008, "Handshake timeout");
        } catch {}
      }
    }
  }

  projectedPosition(state, nowMs = Date.now()) {
    if (state.paused) return state.position;
    const elapsed = Math.max(0, (nowMs - state.serverTimeMs) / 1000);
    return state.position + elapsed * clampSpeed(state.speed);
  }

  getActiveSockets() {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.getAttachment(ws);
      if (att && att.joined) {
        out.push({ ws, att });
      }
    }
    return out;
  }

  buildParticipants(roomName, state, nowMs = Date.now()) {
    const pos = this.projectedPosition(state, nowMs);
    const adminSet = new Set(state.admins.map((a) => a.toLowerCase()));
    return this.getActiveSockets().map(({ ws, att }) => {
      const metrics = this.ephemeralMetrics.get(ws);
      const lower = att.username.toLowerCase();
      const isHost = Boolean(
        state.hostOnly &&
        att.isHost &&
        state.hostUsername &&
        state.hostUsername.toLowerCase() === lower
      );
      const isAdmin = !isHost && adminSet.has(lower);
      const rawReportedPos =
        metrics?.reportedPosition !== undefined ? metrics.reportedPosition : att.reportedPosition;
      const reportedPosition =
        typeof rawReportedPos === "number" && Number.isFinite(rawReportedPos)
          ? rawReportedPos
          : null;
      const rawReportedLag =
        metrics?.reportedLagSecs !== undefined ? metrics.reportedLagSecs : att.reportedLagSecs;
      const lagSecs =
        typeof rawReportedLag === "number" && Number.isFinite(rawReportedLag)
          ? rawReportedLag
          : reportedPosition !== null
            ? Math.round((pos - reportedPosition) * 100) / 100
            : null;
      const rawRtt = metrics?.rttMs !== undefined ? metrics.rttMs : att.rttMs;
      return {
        username: att.username,
        room: roomName,
        position: pos,
        paused: state.paused,
        isReady: Boolean(att.isReady),
        manualNotReady: Boolean(att.manualNotReady),
        isController: state.hostOnly ? isHost || isAdmin : false,
        isHost,
        isAdmin,
        file: att.file || null,
        reportedPosition,
        buffering: Boolean(att.buffering),
        lagSecs,
        rttMs:
          typeof rawRtt === "number" && Number.isFinite(rawRtt) && rawRtt >= 0
            ? Math.round(rawRtt)
            : null,
        inVoice: Boolean(att.inVoice),
        voiceMuted: Boolean(att.inVoice && att.voiceMuted),
        voiceDeafened: Boolean(att.inVoice && att.voiceDeafened),
        p2pSync: false,
      };
    });
  }

  resolveCoordinatorUsername(state) {
    if (state.hostOnly && state.hostUsername) {
      return state.hostUsername;
    }
    const active = this.getActiveSockets();
    if (active.length === 0) return null;
    let earliest = active[0].att;
    for (const { att } of active) {
      if ((att.joinedAt || 0) < (earliest.joinedAt || 0)) {
        earliest = att;
      }
    }
    return earliest?.username || null;
  }

  buildRoomControlFor(state, username, attIsHost = false, nowMs = Date.now()) {
    const lower = (username || "").toLowerCase();
    const localIsHost = Boolean(
      state.hostOnly &&
      attIsHost &&
      state.hostUsername &&
      state.hostUsername.toLowerCase() === lower
    );
    const localIsAdmin =
      !localIsHost && state.admins.some((a) => a.toLowerCase() === lower);
    return {
      hostControlActive: Boolean(state.hostOnly),
      localIsHost,
      localIsAdmin,
      hostUsername: state.hostUsername || null,
      adminUsernames: [...state.admins],
      sessionElapsedMs: state.sessionStartedAt ? Math.max(0, nowMs - state.sessionStartedAt) : 0,
      coordinatorUsername: this.resolveCoordinatorUsername(state),
      coordinatorEpoch: state.coordEpoch || 1,
      locked: Boolean(state.locked),
    };
  }

  expireAbsentHostIfNeeded(roomName, state, nowMs = Date.now()) {
    if (
      state.hostOnly &&
      state.hostDisconnectedAt &&
      nowMs - state.hostDisconnectedAt > HOST_RECONNECT_GRACE_MS
    ) {
      state.hostOnly = false;
      state.hostUsername = null;
      state.coordEpoch = (state.coordEpoch || 1) + 1;
      state.hostTokenHash = null;
      state.hostDisconnectedAt = null;
      state.admins = [];
      state.locked = false;
      const expiredStreamId = state.activeStream?.sessionId || null;
      state.activeStream = null;
      this.saveState(state);
      log("info", "host.expired", { room: roomName });
      if (expiredStreamId) {
        let clearedViewerFile = false;
        const stopRaw = JSON.stringify({
          type: "streamStop",
          sessionId: expiredStreamId,
          by: "hostExpired",
        });
        for (const { ws: peerWs, att: peerAtt } of this.getActiveSockets()) {
          if (peerAtt.file?.isStreamViewer) {
            peerAtt.file = null;
            this.saveAttachment(peerWs, peerAtt);
            clearedViewerFile = true;
          }
          if (hasCap(peerAtt, "p2pstream1")) {
            try {
              peerWs.send(stopRaw);
            } catch {}
          }
        }
        if (clearedViewerFile && roomName) {
          this.broadcastParticipants(roomName, state);
        }
        this.ctx.waitUntil(this.notifyWatchers().catch(() => {}));
      }
      this.broadcastRoomControl(state, { kind: "hostAbsentUnlocked", actor: null });
      if (roomName) {
        this.broadcastParticipants(roomName, state);
      }
      return true;
    }
    return false;
  }

  canControlPlayback(roomName, state, att, nowMs = Date.now()) {
    this.expireAbsentHostIfNeeded(roomName, state, nowMs);
    if (!state.hostOnly) return true;
    const lower = (att?.username || "").toLowerCase();
    if (att?.isHost && state.hostUsername && state.hostUsername.toLowerCase() === lower) {
      return true;
    }
    if (state.admins.some((a) => a.toLowerCase() === lower)) {
      return true;
    }
    return false;
  }

  sendJson(ws, obj) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {}
  }

  broadcastJson(obj, excludeWs = null) {
    const raw = JSON.stringify(obj);
    for (const { ws } of this.getActiveSockets()) {
      if (ws === excludeWs) continue;
      try {
        ws.send(raw);
      } catch {}
    }
  }

  broadcastParticipants(roomName, state, excludeWs = null) {
    const participants = this.buildParticipants(roomName, state);
    this.broadcastJson({ type: "participants", participants }, excludeWs);
  }

  broadcastRoomControl(state, notice = null, targetUsername = null) {
    const targetLower = targetUsername ? targetUsername.toLowerCase() : null;
    const adminSet = state.admins.length > 0 ? new Set(state.admins.map((a) => a.toLowerCase())) : null;
    let guestPlainRaw = null;
    for (const { ws, att } of this.getActiveSockets()) {
      const includeNotice =
        notice && (!targetLower || (att.username || "").toLowerCase() === targetLower);
      const isHostOrAdmin =
        state.hostOnly &&
        (att.isHost || (adminSet && adminSet.has((att.username || "").toLowerCase())));
      if (!includeNotice && !isHostOrAdmin) {
        if (guestPlainRaw === null) {
          guestPlainRaw = JSON.stringify({
            type: "roomControl",
            roomControl: this.buildRoomControlFor(state, att.username, false),
            notice: null,
          });
        }
        try {
          ws.send(guestPlainRaw);
        } catch {}
        continue;
      }
      this.sendJson(ws, {
        type: "roomControl",
        roomControl: this.buildRoomControlFor(state, att.username, Boolean(att.isHost)),
        notice: includeNotice ? notice : null,
      });
    }
  }

  checkRateLimit(ws, bucket) {
    const cfg = RATE_LIMITS[bucket];
    if (!cfg) return true;
    let entry = this.rateState.get(ws);
    if (!entry) {
      entry = { buckets: {}, strikes: 0, lastStrikeAt: 0 };
      this.rateState.set(ws, entry);
    }
    const now = Date.now();
    if (entry.strikes > 0 && now - entry.lastStrikeAt > STRIKE_DECAY_MS) {
      entry.strikes = 0;
    }
    let arr = entry.buckets[bucket];
    if (!arr) {
      arr = [];
      entry.buckets[bucket] = arr;
    }
    while (arr.length > 0 && now - arr[0] >= cfg.windowMs) {
      arr.shift();
    }
    if (arr.length >= cfg.max) {
      entry.strikes += 1;
      entry.lastStrikeAt = now;
      if (entry.strikes >= MAX_STRIKES) {
        try {
          ws.close(1008, "Rate limit exceeded");
        } catch {}
      }
      return false;
    }
    arr.push(now);
    return true;
  }

  addStrike(ws) {
    let entry = this.rateState.get(ws);
    if (!entry) {
      entry = { buckets: {}, strikes: 0, lastStrikeAt: 0 };
      this.rateState.set(ws, entry);
    }
    const now = Date.now();
    if (entry.strikes > 0 && now - entry.lastStrikeAt > STRIKE_DECAY_MS) {
      entry.strikes = 0;
    }
    entry.strikes += 1;
    entry.lastStrikeAt = now;
    if (entry.strikes >= MAX_STRIKES) {
      try {
        ws.close(1008, "Policy violation");
      } catch {}
    }
  }

  pruneBadPasswordMap(nowMs = Date.now()) {
    for (const [key, entry] of this.badPasswordMap) {
      if (nowMs - entry.startMs >= 60_000) {
        this.badPasswordMap.delete(key);
      }
    }
  }

  deduplicateUsername(rawName, excludeWs, reservedLower = null) {
    const base = clampString(rawName, MAX_USERNAME_CHARS) || "Guest";
    const used = new Set();
    if (reservedLower) {
      used.add(reservedLower);
    }
    for (const { ws, att } of this.getActiveSockets()) {
      if (ws === excludeWs) continue;
      used.add(att.username.toLowerCase());
    }
    if (!used.has(base.toLowerCase())) return base;
    for (let i = 2; i <= MAX_ROOM_USERS + 4; i++) {
      const candidate = `${base} (${i})`;
      if (!used.has(candidate.toLowerCase())) return candidate;
    }
    return `${base}-${Math.floor(Math.random() * 900 + 100)}`;
  }

  async peek(proof = null) {
    this.evictStaleUnjoinedSockets();
    const active = this.getActiveSockets();
    if (active.length === 0) {
      return {
        onlineCount: 0,
        usernamesPreview: [],
        peersPreview: [],
        activeMediaHint: null,
        isStreaming: false,
        locked: false,
      };
    }
    const state = this.loadState();
    const locked = Boolean(state.passwordHash);
    let authorized = false;
    if (
      typeof proof === "string" &&
      proof.length > 0 &&
      proof.length <= 128 &&
      state.peekProofHash
    ) {
      const candidateHash = await sha256Hex(proof);
      authorized = constantTimeEqualHex(candidateHash, state.peekProofHash);
    }
    if (!authorized) {
      return {
        onlineCount: active.length,
        usernamesPreview: [],
        peersPreview: [],
        activeMediaHint: null,
        isStreaming: false,
        locked,
      };
    }
    const previewSockets = [...active]
      .sort((a, b) => (a.att.joinedAt || 0) - (b.att.joinedAt || 0))
      .slice(0, 12);
    const usernamesPreview = previewSockets.map(({ att }) => att.username);
    const peersPreview = previewSockets.map(({ att }) => {
      const rawAv = typeof att.avatarPayload === "string" ? att.avatarPayload : "";
      const avatarId = rawAv.startsWith("~EP2:AV:")
        ? rawAv.slice("~EP2:AV:".length).trim() || null
        : null;
      return { username: att.username, avatarId };
    });
    const activeMediaHint =
      active.find(({ att }) => att.file && att.file.name)?.att.file.name || null;
    return {
      onlineCount: active.length,
      usernamesPreview,
      peersPreview,
      activeMediaHint,
      isStreaming: Boolean(state.activeStream),
      locked,
    };
  }

  async notifyWatchers() {
    const watchers = this.ctx.getWebSockets("watcher");
    if (watchers.length === 0) return;

    const payloadByProof = new Map();
    for (const watcherWs of watchers) {
      const watt = this.getAttachment(watcherWs);
      if (!watt?.watcher) continue;
      const cacheKey = watt.proof || "";
      let serialized = payloadByProof.get(cacheKey);
      if (!serialized) {
        const info = await this.peek(watt.proof || null);
        serialized = JSON.stringify({ t: "occupancy", ...info });
        payloadByProof.set(cacheKey, serialized);
      }
      try {
        watcherWs.send(serialized);
      } catch {}
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }

    const roomName = clampString(url.searchParams.get("room") || "", 64);
    if (!roomName) {
      return new Response("Missing room", { status: 400 });
    }

    if (url.pathname === "/watch") {
      const watchers = this.ctx.getWebSockets("watcher");
      if (watchers.length >= MAX_WATCHERS) {
        const sorted = [...watchers].sort(
          (a, b) => (this.getAttachment(a)?.joinedAt || 0) - (this.getAttachment(b)?.joinedAt || 0),
        );
        const evictCount = watchers.length - MAX_WATCHERS + 1;
        for (let i = 0; i < evictCount; i++) {
          const victim = sorted[i];
          if (!victim) continue;
          this.attCache.delete(victim);
          try {
            victim.close(4008, "Replaced by newer watcher");
          } catch {}
        }
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const proof = clampString(url.searchParams.get("proof") || "", 128) || null;
      this.ctx.acceptWebSocket(server, ["watcher"]);
      this.saveAttachment(server, {
        watcher: true,
        joined: false,
        room: roomName,
        proof,
        joinedAt: Date.now(),
      });
      const info = await this.peek(proof);
      try {
        server.send(JSON.stringify({ t: "occupancy", ...info }));
      } catch {}
      return new Response(null, { status: 101, webSocket: client });
    }

    // Reclaim any stalled unauthenticated sockets before checking room capacity.
    this.evictStaleUnjoinedSockets();
    const isReconn = url.searchParams.get("reconn") === "1";
    const activeCount = this.ctx
      .getWebSockets()
      .filter((sock) => !this.getAttachment(sock)?.watcher).length;
    if (activeCount >= (isReconn ? MAX_ROOM_USERS + 2 : MAX_ROOM_USERS)) {
      return new Response(
        JSON.stringify({ ok: false, error: "ROOM_FULL" }),
        {
          status: 409,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        }
      );
    }

    const clientKey = clampString(request.headers.get("X-Epilod-Client") || "", 32) || "anon";
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const nowMs = Date.now();
    this.bumpUsage("ws_upgrades", 1);
    this.ctx.acceptWebSocket(server);
    this.saveAttachment(server, {
      joined: false,
      room: roomName,
      username: "",
      isHost: false,
      isReady: false,
      manualNotReady: false,
      file: null,
      joinedAt: nowMs,
      lastMsgAt: nowMs,
      clientKey,
      country: String(request.headers.get("X-Epilod-Country") || request?.cf?.country || "XX")
        .slice(0, 2)
        .toUpperCase(),
      clientId: null,
      caps: [],
      clientVersion: null,
      reportedPosition: null,
      buffering: false,
      rttMs: null,
      inVoice: false,
      voiceMuted: false,
      voiceDeafened: false,
    });

    await this.ensureAlarmAt(nowMs + LIVENESS_ALARM_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const preAtt = this.getAttachment(ws);
    if (preAtt?.watcher) {
      return;
    }
    try {
      await this.dispatchWebSocketMessage(ws, message);
    } catch (err) {
      this.ctx.waitUntil(
        recordServerError(this.env?.ANALYTICS_DB, "room/ws", err, {
          room: preAtt?.room || this.knownRoomName,
        }).catch(() => {}),
      );
    }
  }

  async dispatchWebSocketMessage(ws, message) {

    if (typeof message !== "string") {
      this.addStrike(ws);
      return;
    }
    if (
      message.length > MAX_VOICE_NOTE_BYTES ||
      (message.length > 24_000 && TEXT_ENCODER.encode(message).byteLength > MAX_VOICE_NOTE_BYTES)
    ) {
      this.sendJson(ws, {
        type: "error",
        code: "PAYLOAD_TOO_LARGE",
        message: "Message exceeds payload limit.",
      });
      this.addStrike(ws);
      return;
    }

    let msg;
    try {
      msg = JSON.parse(message);
    } catch {
      this.addStrike(ws);
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") {
      this.addStrike(ws);
      return;
    }
    if (
      msg.type !== "roomVoiceNote" &&
      (message.length > MAX_MESSAGE_BYTES ||
        (message.length > 1365 && TEXT_ENCODER.encode(message).byteLength > MAX_MESSAGE_BYTES))
    ) {
      this.sendJson(ws, {
        type: "error",
        code: "PAYLOAD_TOO_LARGE",
        message: "Message exceeds 4 KB limit.",
      });
      this.addStrike(ws);
      return;
    }

    const att = this.getAttachment(ws);
    if (!att) {
      ws.close(1008, "Invalid session");
      return;
    }

    const nowMs = Date.now();
    if (att.joined) {
      const metrics = this.getMetrics(ws);
      metrics.lastMsgAt = nowMs;
      att.lastMsgAt = nowMs;
    }

    if (!att.joined) {
      if (msg.type === "ping") {
        if (!this.checkRateLimit(ws, "ping")) return;
        this.sendJson(ws, {
          type: "pong",
          clientMs: typeof msg.clientMs === "number" ? msg.clientMs : 0,
          serverTimeMs: nowMs,
        });
        this.syncRoomAnalytics(att.room, nowMs, false);
        return;
      }
      if (msg.type !== "hello") {
        this.addStrike(ws);
        return;
      }
      if (att.helloInFlight) {
        return;
      }
      this.bumpUsage("room_lifecycle", 1);
      await this.handleHello(ws, att, msg, nowMs);
      return;
    }

    const state = this.loadState();

    switch (msg.type) {
      case "ping": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "ping")) return;
        if (typeof msg.rttMs === "number" && Number.isFinite(msg.rttMs) && msg.rttMs >= 0) {
          const metrics = this.getMetrics(ws);
          const nextRtt = Math.min(9999, Math.round(msg.rttMs));
          const prevRtt =
            typeof metrics.rttMs === "number"
              ? metrics.rttMs
              : typeof att.rttMs === "number"
                ? att.rttMs
                : null;
          metrics.rttMs = nextRtt;
          const rttDue =
            prevRtt === null ||
            (Math.abs(prevRtt - nextRtt) >= 20 && nowMs - (metrics.lastRttBroadcastAt || 0) >= 15_000);
          const attRttPrev = typeof att.rttMs === "number" ? att.rttMs : null;
          if (
            shouldPersistRttAttachment({
              persistedRttMs: attRttPrev,
              nextRttMs: nextRtt,
              lastPersistedAtMs: metrics.lastRttPersistAt || 0,
              nowMs,
              forcePersist: rttDue,
            })
          ) {
            att.rttMs = nextRtt;
            metrics.lastRttPersistAt = nowMs;
            this.saveAttachment(ws, att);
          }
          if (rttDue) {
            metrics.lastRttBroadcastAt = nowMs;
            this.broadcastParticipants(att.room, state);
          }
        }
        this.sendJson(ws, {
          type: "pong",
          clientMs: typeof msg.clientMs === "number" ? msg.clientMs : 0,
          serverTimeMs: nowMs,
        });
        this.syncRoomAnalytics(att.room, nowMs, false);
        return;
      }

      case "play":
      case "pause":
      case "seek": {
        this.bumpUsage("playback_sync", 1);
        if (!this.checkRateLimit(ws, "playback")) {
          log("warn", "rate.limited", {
            room: att.room,
            username: att.username,
            bucket: "playback",
          });
          this.sendJson(ws, {
            type: "rateLimited",
            bucket: "playback",
            retryAfterMs: 1000,
          });
          this.sendJson(ws, {
            type: "state",
            position: this.projectedPosition(state, nowMs),
            paused: state.paused,
            seq: state.seq,
            serverTimeMs: nowMs,
            setBy: state.setBy,
            doSeek: true,
            reason: "rateLimited",
          });
          return;
        }
        if (!this.canControlPlayback(att.room, state, att, nowMs)) {
          this.sendJson(ws, {
            type: "roomControl",
            roomControl: this.buildRoomControlFor(state, att.username, Boolean(att.isHost)),
            notice: { kind: "guestBlocked", actor: state.hostUsername },
          });
          this.sendJson(ws, {
            type: "state",
            position: this.projectedPosition(state, nowMs),
            paused: state.paused,
            seq: state.seq,
            serverTimeMs: nowMs,
            setBy: state.setBy,
            doSeek: true,
            reason: "guestBlocked",
          });
          return;
        }
        const isHostOrAdmin =
          Boolean(state.hostOnly) &&
          (Boolean(att.isHost && state.hostUsername) ||
            (Array.isArray(state.admins) &&
              state.admins.some(
                (a) => a.toLowerCase() === att.username.toLowerCase()
              )));
        const allowReadyOverride = isHostOrAdmin && msg.overrideReadyGate === true;
        if (msg.type === "play" && !allowReadyOverride) {
          const blockers = this.getActiveSockets()
            .filter(
              ({ ws: otherWs, att: otherAtt }) =>
                otherWs !== ws && otherAtt.manualNotReady && !otherAtt.isReady
            )
            .map(({ att: otherAtt }) => otherAtt.username);
          if (blockers.length > 0) {
            this.sendJson(ws, {
              type: "playBlocked",
              usernames: blockers,
            });
            this.sendJson(ws, {
              type: "state",
              position: this.projectedPosition(state, nowMs),
              paused: state.paused,
              seq: state.seq,
              serverTimeMs: nowMs,
              setBy: state.setBy,
              doSeek: true,
              reason: "readyBlocked",
            });
            return;
          }
        }

        if (
          (msg.position !== undefined && !isFiniteNonNeg(msg.position)) ||
          (msg.type === "seek" && !isFiniteNonNeg(msg.position))
        ) {
          this.addStrike(ws);
          this.sendJson(ws, {
            type: "error",
            code: "BAD_POSITION",
            message: "Invalid playback position.",
          });
          this.sendJson(ws, {
            type: "state",
            position: this.projectedPosition(state, nowMs),
            paused: state.paused,
            seq: state.seq,
            serverTimeMs: nowMs,
            setBy: state.setBy,
            doSeek: true,
            reason: "invalidPosition",
          });
          return;
        }

        if (msg.baseSeq !== undefined) {
          if (
            typeof msg.baseSeq !== "number" ||
            !Number.isInteger(msg.baseSeq) ||
            msg.baseSeq < 0
          ) {
            this.addStrike(ws);
            this.sendJson(ws, {
              type: "error",
              code: "BAD_SEQ",
              message: "Invalid baseSeq.",
            });
            return;
          }
          if (msg.baseSeq < state.seq) {
            this.sendJson(ws, {
              type: "state",
              position: this.projectedPosition(state, nowMs),
              paused: state.paused,
              seq: state.seq,
              serverTimeMs: nowMs,
              setBy: state.setBy,
              doSeek: true,
              reason: "staleSeq",
            });
            return;
          }
        }

        const nextPaused =
          msg.type === "play" ? false : msg.type === "pause" ? true : state.paused;
        const doSeek = msg.type === "seek";
        let pos = isFiniteNonNeg(msg.position)
          ? msg.position
          : this.projectedPosition(state, nowMs);
        let effectiveServerTimeMs = nowMs;

        if (
          hasCap(att, "clientts") &&
          typeof msg.clientServerMs === "number" &&
          Number.isFinite(msg.clientServerMs)
        ) {
          const latMs = Math.max(0, Math.min(1500, nowMs - msg.clientServerMs));
          if (msg.type === "play") {
            effectiveServerTimeMs = nowMs - latMs;
          } else if (!nextPaused) {
            pos += latMs / 1000;
          }
        }

        const rawActionId =
          typeof msg.actionId === "string" ? clampString(msg.actionId, 64) : "";
        const hasClientSessionTag = rawActionId.split(":").length >= 3;
        const scopedActionId = rawActionId
          ? hasClientSessionTag
            ? rawActionId
            : `${att.connId || "c0"}:${rawActionId}`
          : "";
        if (scopedActionId) {
          if (this.recentActionIds.includes(scopedActionId)) {
            return;
          }
          if (this.recentActionIds.length >= 128) {
            this.recentActionIds.shift();
          }
          this.recentActionIds.push(scopedActionId);
        }

        state.position = pos;
        state.paused = nextPaused;
        state.seq += 1;
        state.coordEpoch = (state.coordEpoch || 1) + 1;
        state.serverTimeMs = effectiveServerTimeMs;
        state.setBy = att.username;
        const broadcastObj = {
          type: "state",
          position: pos,
          paused: nextPaused,
          seq: state.seq,
          coordEpoch: state.coordEpoch,
          serverTimeMs: effectiveServerTimeMs,
          setBy: att.username,
          doSeek,
          speed: clampSpeed(state.speed),
        };
        if (scopedActionId) {
          broadcastObj.actionId = scopedActionId;
        }
        this.broadcastJson(broadcastObj);
        this.saveState(state);
        this.syncRoomAnalytics(att.room, nowMs, false);
        return;
      }

      case "syncCheckpoint": {
        this.bumpUsage("playback_sync", 1);
        if (!this.checkRateLimit(ws, "control")) return;
        const coord = this.resolveCoordinatorUsername(state);
        if (!coord || coord.toLowerCase() !== (att.username || "").toLowerCase()) {
          return;
        }
        if (!isFiniteNonNeg(msg.position) || !Number.isInteger(msg.seq) || msg.seq < 0) {
          return;
        }
        const prevServerTimeMs = state.serverTimeMs || 0;
        const nextSeq = Math.min(state.seq + 10_000, Math.max(state.seq + 1, msg.seq));
        state.position = msg.position;
        state.paused = Boolean(msg.paused);
        state.seq = nextSeq;
        state.serverTimeMs = nowMs;
        state.setBy = att.username;
        this.saveState(state);
        for (const { ws: peerWs, att: peerAtt } of this.getActiveSockets()) {
          if (peerWs === ws) continue;
          const isLegacy = !hasCap(peerAtt, "p2psync2");
          const joinedAt = peerAtt.joinedAt || 0;
          const isNewcomer = !isLegacy && nowMs - joinedAt < 15_000 && joinedAt > prevServerTimeMs;
          if (!isLegacy && !isNewcomer) continue;
          this.sendJson(peerWs, {
            type: "state",
            position: state.position,
            paused: state.paused,
            seq: state.seq,
            serverTimeMs: nowMs,
            setBy: att.username,
            doSeek: isNewcomer,
            reason: "checkpoint",
            speed: clampSpeed(state.speed),
          });
        }
        return;
      }

      case "setSpeed": {
        this.bumpUsage("playback_sync", 1);
        if (!this.checkRateLimit(ws, "control")) return;
        if (!this.canControlPlayback(att.room, state, att, nowMs)) return;
        const nextSpeed = clampSpeed(msg.speed);
        const rawActionId =
          typeof msg.actionId === "string" ? clampString(msg.actionId, 64) : "";
        const hasClientSessionTag = rawActionId.split(":").length >= 3;
        const scopedActionId = rawActionId
          ? hasClientSessionTag
            ? rawActionId
            : `${att.connId || "c0"}:${rawActionId}`
          : "";
        if (scopedActionId) {
          if (this.recentActionIds.includes(scopedActionId)) return;
          if (this.recentActionIds.length >= 128) this.recentActionIds.shift();
          this.recentActionIds.push(scopedActionId);
        }
        const curPos = this.projectedPosition(state, nowMs);
        state.position = curPos;
        state.speed = nextSpeed;
        state.seq += 1;
        state.coordEpoch = (state.coordEpoch || 1) + 1;
        state.serverTimeMs = nowMs;
        state.setBy = att.username;
        const payload = {
          type: "state",
          position: curPos,
          paused: state.paused,
          seq: state.seq,
          coordEpoch: state.coordEpoch,
          serverTimeMs: nowMs,
          setBy: att.username,
          doSeek: false,
          speed: nextSpeed,
          reason: "speed",
        };
        if (scopedActionId) payload.actionId = scopedActionId;
        this.broadcastJson(payload);
        this.saveState(state);
        return;
      }

      case "resync": {
        this.bumpUsage("playback_sync", 1);
        if (!this.checkRateLimit(ws, "ping")) return;
        this.sendJson(ws, {
          type: "state",
          position: this.projectedPosition(state, nowMs),
          paused: state.paused,
          seq: state.seq,
          serverTimeMs: nowMs,
          setBy: state.setBy,
          doSeek: true,
          reason: "resync",
          speed: clampSpeed(state.speed),
        });
        return;
      }

      case "status": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "status")) return;
        const metrics = this.getMetrics(ws);
        const prevBuf = Boolean(att.buffering);
        const nextPos = isFiniteNonNeg(msg.position) ? msg.position : null;
        const nextBuf = Boolean(msg.buffering);
        const proj = this.projectedPosition(state, nowMs);
        const prevLagRaw =
          metrics.reportedLagSecs !== undefined ? metrics.reportedLagSecs : att.reportedLagSecs;
        const prevLag =
          typeof prevLagRaw === "number" && Number.isFinite(prevLagRaw) ? prevLagRaw : 0;
        const nextLag =
          typeof nextPos === "number" ? Math.round((proj - nextPos) * 100) / 100 : null;
        const lagDelta = Math.abs((nextLag ?? 0) - prevLag);
        const prevRttRaw = metrics.rttMs !== undefined ? metrics.rttMs : att.rttMs;
        const prevRtt = typeof prevRttRaw === "number" ? prevRttRaw : null;
        const nextRtt =
          typeof msg.rttMs === "number" && Number.isFinite(msg.rttMs) && msg.rttMs >= 0
            ? Math.min(9999, Math.round(msg.rttMs))
            : prevRtt;
        const rttChanged =
          nextRtt !== null &&
          (prevRtt === null ||
            (Math.abs(prevRtt - nextRtt) >= 20 && nowMs - (metrics.lastRttBroadcastAt || 0) >= 15_000));
        metrics.reportedPosition = nextPos;
        metrics.reportedLagSecs = nextLag;
        let rttAttachmentDirty = false;
        if (nextRtt !== null) {
          metrics.rttMs = nextRtt;
          const attRttPrev = typeof att.rttMs === "number" ? att.rttMs : null;
          if (
            shouldPersistRttAttachment({
              persistedRttMs: attRttPrev,
              nextRttMs: nextRtt,
              lastPersistedAtMs: metrics.lastRttPersistAt || 0,
              nowMs,
              forcePersist: rttChanged,
            })
          ) {
            att.rttMs = nextRtt;
            metrics.lastRttPersistAt = nowMs;
            rttAttachmentDirty = true;
          }
        }
        att.buffering = nextBuf;
        if (prevBuf !== nextBuf || rttAttachmentDirty) {
          if (nextRtt !== null && !rttAttachmentDirty && att.rttMs !== nextRtt) {
            // Piggyback the latest RTT onto an unrelated attachment write for free.
            att.rttMs = nextRtt;
            metrics.lastRttPersistAt = nowMs;
          }
          this.saveAttachment(ws, att);
        }

        if (rttChanged) {
          metrics.lastRttBroadcastAt = nowMs;
        }
        if (prevBuf !== nextBuf || lagDelta >= 1.0 || rttChanged) {
          this.broadcastParticipants(att.room, state);
        }
        this.syncRoomAnalytics(att.room, nowMs, false);
        return;
      }

      case "file": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "control")) return;
        const hadFileBefore = Boolean(att.file);
        att.file = sanitizeFile(msg.file);
        this.saveAttachment(ws, att);
        const canResetSharedState = this.canControlPlayback(att.room, state, att, nowMs);
        if (
          canResetSharedState &&
          hadFileBefore &&
          !att.file &&
          this.getActiveSockets().every(({ att: a }) => !a.file) &&
          (state.position > 0 || !state.paused)
        ) {
          state.position = 0;
          state.paused = true;
          state.seq += 1;
          state.serverTimeMs = nowMs;
          state.setBy = null;
          this.saveState(state);
          this.broadcastJson({
            type: "state",
            position: 0,
            paused: true,
            seq: state.seq,
            serverTimeMs: nowMs,
            setBy: null,
            doSeek: true,
          });
        }
        this.broadcastParticipants(att.room, state);
        await this.notifyWatchers();
        return;
      }

      case "streamStart": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "streamCtrl")) return;
        const info = sanitizeStreamInfo(msg.info, att.username);
        if (!info) {
          this.sendJson(ws, {
            type: "error",
            code: "BAD_STREAM_INFO",
            message: "Invalid stream metadata.",
          });
          return;
        }
        const cur = state.activeStream;
        if (cur && cur.sessionId !== info.sessionId) {
          const curHostLower = (cur.hostUsername || "").toLowerCase();
          const meLower = (att.username || "").toLowerCase();
          const isCurStreamer = curHostLower === meLower;
          const isHost = Boolean(
            state.hostOnly &&
              att.isHost &&
              state.hostUsername &&
              state.hostUsername.toLowerCase() === meLower
          );
          const isAdmin = state.admins.some((a) => a.toLowerCase() === meLower);
          const curStillPresent = this.getActiveSockets().some(
            ({ att: other }) => (other.username || "").toLowerCase() === curHostLower
          );
          const canReplace =
            msg.replace === true && (isCurStreamer || isHost || isAdmin || !curStillPresent);
          if (!canReplace) {
            this.sendJson(ws, {
              type: "error",
              code: "STREAM_ACTIVE",
              message: "Another stream is already active in this room.",
            });
            return;
          }
        }
        state.activeStream = info;
        this.saveState(state);
        const startRaw = JSON.stringify({ type: "streamStart", info });
        for (const { ws: peerWs, att: peerAtt } of this.getActiveSockets()) {
          if (!hasCap(peerAtt, "p2pstream1")) continue;
          try {
            peerWs.send(startRaw);
          } catch {}
        }
        await this.notifyWatchers();
        return;
      }

      case "streamStop": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "streamCtrl")) return;
        const cur = state.activeStream;
        if (!cur) return;
        const sessionId =
          typeof msg.sessionId === "string" ? msg.sessionId.trim().toLowerCase() : "";
        if (!sessionId || sessionId !== cur.sessionId) return;
        const meLower = (att.username || "").toLowerCase();
        const isCurStreamer = (cur.hostUsername || "").toLowerCase() === meLower;
        const isHost = Boolean(
          state.hostOnly &&
            att.isHost &&
            state.hostUsername &&
            state.hostUsername.toLowerCase() === meLower
        );
        const isAdmin = state.admins.some((a) => a.toLowerCase() === meLower);
        if (!isCurStreamer && !isHost && !isAdmin) {
          this.sendJson(ws, {
            type: "error",
            code: "FORBIDDEN",
            message: "Only the streamer, host, or an admin can stop this stream.",
          });
          return;
        }
        state.activeStream = null;
        this.saveState(state);
        let clearedAnyViewerFile = false;
        const stopRaw = JSON.stringify({
          type: "streamStop",
          sessionId: cur.sessionId,
          by: att.username,
        });
        for (const { ws: peerWs, att: peerAtt } of this.getActiveSockets()) {
          if (peerAtt.file?.isStreamViewer) {
            peerAtt.file = null;
            this.saveAttachment(peerWs, peerAtt);
            clearedAnyViewerFile = true;
          }
          if (hasCap(peerAtt, "p2pstream1")) {
            try {
              peerWs.send(stopRaw);
            } catch {}
          }
        }
        if (clearedAnyViewerFile) {
          this.broadcastParticipants(att.room, state);
        }
        await this.notifyWatchers();
        return;
      }

      case "streamRequest": {
        this.bumpUsage("room_lifecycle", 1);
        if (state.activeStream) return;
        if (!this.checkRateLimit(ws, "streamRequest")) return;
        const reqKey = String(att.watcherId || att.username || "").trim().toLowerCase();
        if (reqKey) {
          const lastUserReqAt = this.streamRequestByUser.get(reqKey) || 0;
          if (nowMs - lastUserReqAt < 30_000) return;
        }
        if (nowMs - this.lastRoomStreamRequestAt < 10_000) return;
        if (this.streamRequestByUser.size > 32) {
          for (const [k, ts] of this.streamRequestByUser.entries()) {
            if (nowMs - ts >= 30_000) this.streamRequestByUser.delete(k);
          }
        }
        if (reqKey) this.streamRequestByUser.set(reqKey, nowMs);
        this.lastRoomStreamRequestAt = nowMs;
        const reqRaw = JSON.stringify({
          type: "streamRequest",
          username: att.username,
        });
        for (const { ws: peerWs, att: peerAtt } of this.getActiveSockets()) {
          if (peerWs === ws || !hasCap(peerAtt, "p2pstream1")) continue;
          try {
            peerWs.send(reqRaw);
          } catch {}
        }
        return;
      }

      case "ready": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "control")) return;
        const nextReady = Boolean(msg.isReady);
        const manual = Boolean(msg.manual);
        const wasReady = Boolean(att.isReady);
        att.isReady = nextReady;
        att.manualNotReady = !nextReady && manual;
        this.saveAttachment(ws, att);
        if (!nextReady && (wasReady || manual)) {
          this.broadcastJson(
            {
              type: "peerNotReady",
              username: att.username,
              manual,
            },
            ws
          );
        }
        this.broadcastParticipants(att.room, state);
        return;
      }

      case "setAdmin": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "control")) return;
        const isHost = Boolean(
          state.hostOnly &&
          att.isHost &&
          state.hostUsername &&
          state.hostUsername.toLowerCase() === att.username.toLowerCase()
        );
        if (!isHost) {
          this.sendJson(ws, {
            type: "error",
            code: "NOT_HOST",
            message: "Only the room host can manage admins.",
          });
          return;
        }
        const target = clampString(msg.username, MAX_USERNAME_CHARS);
        if (!target || target.toLowerCase() === att.username.toLowerCase()) return;
        const grant = Boolean(msg.grant);
        const targetLower = target.toLowerCase();
        const exists = state.admins.some((a) => a.toLowerCase() === targetLower);
        if (grant && !exists && state.admins.length < MAX_ROOM_USERS) {
          const activeTarget = this.getActiveSockets().find(
            ({ att: otherAtt }) => otherAtt.username.toLowerCase() === targetLower
          );
          if (!activeTarget) return;
          state.admins.push(activeTarget.att.username);
          this.saveState(state);
          this.broadcastRoomControl(
            state,
            { kind: "adminGranted", actor: att.username },
            activeTarget.att.username
          );
          this.broadcastParticipants(att.room, state);
        } else if (!grant && exists) {
          state.admins = state.admins.filter((a) => a.toLowerCase() !== targetLower);
          this.saveState(state);
          this.broadcastRoomControl(state, { kind: "adminRevoked", actor: att.username }, target);
          this.broadcastParticipants(att.room, state);
        }
        return;
      }

      case "releaseHost": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "control")) return;
        const isHost = Boolean(
          state.hostOnly &&
          att.isHost &&
          state.hostUsername &&
          state.hostUsername.toLowerCase() === att.username.toLowerCase()
        );
        if (!isHost) return;
        const prevHost = state.hostUsername;
        att.isHost = false;
        this.saveAttachment(ws, att);
        state.hostOnly = false;
        state.hostUsername = null;
        state.hostTokenHash = null;
        state.hostDisconnectedAt = null;
        state.admins = [];
        state.locked = false;
        state.coordEpoch = (state.coordEpoch || 1) + 1;
        this.saveState(state);
        this.broadcastRoomControl(state, { kind: "hostReleased", actor: prevHost });
        this.broadcastParticipants(att.room, state);
        return;
      }

      case "setRoomLock": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "control")) return;
        const isHost = Boolean(
          state.hostOnly &&
          att.isHost &&
          state.hostUsername &&
          state.hostUsername.toLowerCase() === att.username.toLowerCase()
        );
        const isAdmin = state.admins.some((a) => a.toLowerCase() === att.username.toLowerCase());
        if (!isHost && !isAdmin && state.hostOnly) {
          this.sendJson(ws, {
            type: "error",
            code: "NOT_HOST",
            message: "Only the room host or an admin can lock or unlock the room.",
          });
          return;
        }
        const nextLocked = Boolean(msg.locked);
        if (Boolean(state.locked) === nextLocked) return;
        state.locked = nextLocked;
        if (nextLocked) {
          const admitted =
            state.admittedClientKeys && typeof state.admittedClientKeys === "object"
              ? state.admittedClientKeys
              : {};
          const graceUntil = Date.now() + 300_000;
          for (const { att: activeAtt } of this.getActiveSockets()) {
            if (activeAtt.clientKey) admitted[`c:${activeAtt.clientKey}`] = graceUntil;
            if (activeAtt.clientId) admitted[`i:${activeAtt.clientId}`] = graceUntil;
          }
          state.admittedClientKeys = admitted;
        }
        this.saveState(state);
        this.broadcastRoomControl(state, {
          kind: nextLocked ? "roomLocked" : "roomUnlocked",
          actor: att.username,
        });
        this.broadcastJson({
          type: "roomLockChanged",
          locked: nextLocked,
          by: att.username,
        });
        return;
      }

      case "kickPeer": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "control")) return;
        const isHost = Boolean(
          state.hostOnly &&
          att.isHost &&
          state.hostUsername &&
          state.hostUsername.toLowerCase() === att.username.toLowerCase()
        );
        const isAdmin = state.admins.some((a) => a.toLowerCase() === att.username.toLowerCase());
        if (!isHost && !isAdmin) {
          this.sendJson(ws, {
            type: "error",
            code: "NOT_HOST",
            message: "Only the room host or an admin can remove participants.",
          });
          return;
        }
        const target = clampString(msg.username, MAX_USERNAME_CHARS);
        if (!target || target.toLowerCase() === att.username.toLowerCase()) return;
        const targetLower = target.toLowerCase();
        const targetIsHost =
          Boolean(state.hostUsername) && state.hostUsername.toLowerCase() === targetLower;
        const targetIsAdmin = state.admins.some((a) => a.toLowerCase() === targetLower);
        if (targetIsHost || (isAdmin && !isHost && targetIsAdmin)) {
          this.sendJson(ws, {
            type: "error",
            code: "FORBIDDEN",
            message: "You cannot remove this participant.",
          });
          return;
        }
        const targetEntry = this.getActiveSockets().find(
          ({ att: otherAtt }) => otherAtt.username.toLowerCase() === targetLower
        );
        if (!targetEntry) return;
        const expiresAt = Date.now() + 120_000;
        const kicked = state.kickedClients && typeof state.kickedClients === "object" ? state.kickedClients : {};
        kicked[`u:${targetLower}`] = expiresAt;
        if (targetEntry.att.clientKey) {
          kicked[`c:${targetEntry.att.clientKey}`] = expiresAt;
        }
        state.kickedClients = kicked;
        if (state.admittedClientKeys && typeof state.admittedClientKeys === "object") {
          if (targetEntry.att.clientKey) {
            delete state.admittedClientKeys[`c:${targetEntry.att.clientKey}`];
          }
          if (targetEntry.att.clientId) {
            delete state.admittedClientKeys[`i:${targetEntry.att.clientId}`];
          }
        }
        state.admins = state.admins.filter((a) => a.toLowerCase() !== targetLower);
        this.saveState(state);
        try {
          this.sendJson(targetEntry.ws, {
            type: "error",
            code: "KICKED",
            message: "You were removed from this room by the host.",
          });
          targetEntry.ws.close(4030, "Kicked by host");
        } catch {
          // Ignore close errors
        }
        this.broadcastJson({
          type: "peerKicked",
          username: targetEntry.att.username,
          by: att.username,
        });
        await this.handleDisconnect(targetEntry.ws, { suppressPeerLeft: true });
        return;
      }

      case "hostMutePeer": {
        this.bumpUsage("voice_signaling", 1);
        if (!this.checkRateLimit(ws, "control")) return;
        const isHost = Boolean(
          state.hostOnly &&
          att.isHost &&
          state.hostUsername &&
          state.hostUsername.toLowerCase() === att.username.toLowerCase()
        );
        const isAdmin = state.admins.some((a) => a.toLowerCase() === att.username.toLowerCase());
        if (!isHost && !isAdmin) {
          this.sendJson(ws, {
            type: "error",
            code: "NOT_HOST",
            message: "Only the room host or an admin can mute another participant's mic.",
          });
          return;
        }
        const target = clampString(msg.username, MAX_USERNAME_CHARS);
        if (!target || target.toLowerCase() === att.username.toLowerCase()) return;
        const targetLower = target.toLowerCase();
        const targetIsHost =
          Boolean(state.hostUsername) && state.hostUsername.toLowerCase() === targetLower;
        if (targetIsHost && !isHost) return;
        const targetEntry = this.getActiveSockets().find(
          ({ att: otherAtt }) => otherAtt.username.toLowerCase() === targetLower
        );
        if (!targetEntry) return;
        this.sendJson(targetEntry.ws, {
          type: "hostMuted",
          by: att.username,
        });
        return;
      }

      case "subDelaySync": {
        this.bumpUsage("playback_sync", 1);
        if (!this.checkRateLimit(ws, "status")) return;
        const rawDelay = Number(msg.delaySecs);
        if (!Number.isFinite(rawDelay)) return;
        const delaySecs = Math.max(-30, Math.min(30, Math.round(rawDelay * 100) / 100));
        const fileKey = clampString(msg.fileKey, 128) || "";
        const subFileName = clampString(msg.subFileName, 160) || "";
        const fromMagicSync = Boolean(msg.fromMagicSync);
        const payload = {
          delaySecs,
          fileKey,
          subFileName,
          fromMagicSync,
          by: att.username,
          atMs: Date.now(),
        };
        state.lastSubDelaySync = payload;
        this.saveState(state);
        this.broadcastJson(
          {
            type: "subDelaySync",
            ...payload,
          },
          ws
        );
        return;
      }

      case "voiceStatus": {
        this.bumpUsage("voice_signaling", 1);
        if (!this.checkRateLimit(ws, "voiceStatus")) return;
        const nextInVoice = Boolean(msg.inVoice);
        if (nextInVoice && att.adminControls?.voiceMuted) {
          this.sendJson(ws, { type: "adminMuted", scope: "voice" });
          return;
        }
        const nextMuted = nextInVoice && Boolean(msg.muted);
        const nextDeafened = nextInVoice && Boolean(msg.deafened);
        if (
          Boolean(att.inVoice) !== nextInVoice ||
          Boolean(att.voiceMuted) !== nextMuted ||
          Boolean(att.voiceDeafened) !== nextDeafened ||
          (!nextInVoice && att.voiceStatePayload)
        ) {
          att.inVoice = nextInVoice;
          att.voiceMuted = nextMuted;
          att.voiceDeafened = nextDeafened;
          if (!nextInVoice) {
            att.voiceStatePayload = null;
            att.voiceStateSentAt = 0;
          }
          this.saveAttachment(ws, att);
          this.broadcastParticipants(att.room, state);
          this.syncRoomAnalytics(att.room, nowMs, true);
        }
        return;
      }

      case "requestDiagToken": {
        this.bumpUsage("room_lifecycle", 1);
        if (!this.checkRateLimit(ws, "diagToken")) return;
        if (!this.env?.PRESENCE) {
          this.sendJson(ws, { type: "diagToken", enabled: false });
          return;
        }
        try {
          if (!this.diagHmacSecret) {
            const diagStub = this.env.PRESENCE.get(
              this.env.PRESENCE.idFromName("__error_reports_v1__")
            );
            this.diagHmacSecret = await Promise.race([
              diagStub.getDiagHmacSecret(),
              new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 1500)),
            ]);
          }
          const expMs = Date.now() + 3_600_000;
          const watcherId = typeof msg.watcherId === "string" ? msg.watcherId.trim().toLowerCase() : "";
          const token = await signDiagToken(this.diagHmacSecret, {
            sessionId: att.room,
            watcherId,
            expMs,
          });
          this.sendJson(ws, {
            type: "diagToken",
            enabled: true,
            token,
            sessionId: att.room,
            expMs,
          });
        } catch {
          this.sendJson(ws, { type: "diagToken", enabled: false });
        }
        return;
      }

      case "requestTurnCredentials": {
        this.bumpUsage("voice_signaling", 1);
        if (!this.env?.TURN_KEY_ID || !this.env?.TURN_API_TOKEN) {
          this.sendJson(ws, { type: "turnCredentials", enabled: false });
          return;
        }
        if (this.getActiveSockets().length < 2) {
          this.sendJson(ws, { type: "turnCredentials", enabled: false, reason: "alone" });
          return;
        }
        if (!this.checkRateLimit(ws, "turnCreds")) {
          this.sendJson(ws, { type: "turnCredentials", enabled: false, reason: "rateLimited" });
          return;
        }
        if (!this.consumePersistedTurnRateLimit(att.clientKey || "anon", Date.now())) {
          this.sendJson(ws, { type: "turnCredentials", enabled: false, reason: "rateLimited" });
          return;
        }
        const rawMax = Number(this.env?.TURN_MONTHLY_MAX_GRANTS);
        const monthlyCap = Number.isFinite(rawMax) && rawMax >= 0 ? Math.floor(rawMax) : 20000;
        if (monthlyCap <= 0) {
          this.sendJson(ws, { type: "turnCredentials", enabled: false, reason: "quotaExceeded" });
          return;
        }
        let turnQuotaStub = null;
        let turnMonthKey = "";
        if (this.env?.PRESENCE) {
          try {
            const now = new Date();
            const monthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
            const quotaStub =
              typeof this.env.PRESENCE.getByName === "function"
                ? this.env.PRESENCE.getByName("__turn_quota_v1__")
                : this.env.PRESENCE.get(this.env.PRESENCE.idFromName("__turn_quota_v1__"));
            const quotaRes = await Promise.race([
              quotaStub.consumeTurnQuota(monthKey, monthlyCap),
              new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000)),
            ]);
            if (!quotaRes?.allowed) {
              this.sendJson(ws, { type: "turnCredentials", enabled: false, reason: "quotaExceeded" });
              return;
            }
            turnQuotaStub = quotaStub;
            turnMonthKey = monthKey;
          } catch {
            this.sendJson(ws, { type: "turnCredentials", enabled: false, reason: "quotaUnavailable" });
            return;
          }
        }
        const refundQuotaIfConsumed = () => {
          if (turnQuotaStub && turnMonthKey && typeof turnQuotaStub.refundTurnQuota === "function") {
            this.ctx.waitUntil(turnQuotaStub.refundTurnQuota(turnMonthKey).catch(() => {}));
          }
        };
        try {
          const resp = await fetch(
            `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(this.env.TURN_KEY_ID)}/credentials/generate-ice-servers`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${this.env.TURN_API_TOKEN}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ ttl: 3600 }),
              signal: AbortSignal.timeout(3000),
            }
          );
          if (!resp.ok) {
            refundQuotaIfConsumed();
            let errBody = null;
            try {
              errBody = await resp.json();
            } catch {}
            const diag = classifyTurnUpstreamFailure(resp.status, errBody);
            log("warn", "turn.upstream_error", {
              room: att.room,
              status: diag.status,
              category: diag.category,
              ...(diag.errorCode ? { errorCode: diag.errorCode } : {}),
            });
            this.sendJson(ws, { type: "turnCredentials", enabled: false, reason: "upstreamError" });
            return;
          }
          const data = await resp.json();
          const parsedTurn = parseTurnIceServersResponse(data);
          if (!parsedTurn) {
            refundQuotaIfConsumed();
            this.sendJson(ws, { type: "turnCredentials", enabled: false, reason: "malformed" });
            return;
          }
          this.bumpUsage("turn_grants", 1);
          this.sendJson(ws, {
            type: "turnCredentials",
            enabled: true,
            username: parsedTurn.username,
            credential: parsedTurn.credential,
            urls: parsedTurn.urls,
            ttlSecs: 3600,
          });
        } catch {
          refundQuotaIfConsumed();
          this.sendJson(ws, { type: "turnCredentials", enabled: false, reason: "timeout" });
        }
        return;
      }

      case "p2pSignal": {
        this.bumpUsage("voice_signaling", 1);
        const payload = clampString(msg.payload, 1024);
        if (!payload) return;
        const isAvatar = payload.startsWith("~EP2:AV:");
        const isWatcher = payload.startsWith("~EP2:WT:");
        const isVoiceState = payload.startsWith("~EP2:VS:");
        const isBeacon =
          payload.startsWith("~EP2:V2:") ||
          (payload.startsWith("~EP2:") && !isAvatar && !isWatcher && !isVoiceState);
        if (!this.checkRateLimit(ws, isAvatar || isWatcher ? "avatar" : "p2pSignal")) return;
        const sigNowMs = Date.now();
        if (isAvatar) {
          att.avatarPayload = payload.slice(0, 48);
          this.saveAttachment(ws, att);
        } else if (isWatcher) {
          att.watcherPayload = payload.slice(0, 160);
          const wid = extractWatcherIdFromPayload(att.watcherPayload);
          if (wid && this.env?.ANALYTICS_DB) {
            try {
              const row = await this.env.ANALYTICS_DB
                .prepare(
                  "SELECT badge_tier, badge_label, status, ban_reason, ban_expires_at_ms, voice_muted, chat_muted FROM watcher_controls WHERE watcher_id = ?"
                )
                .bind(wid)
                .first();
              if (row) {
                const rawStatus = String(row.status || "active").toLowerCase();
                const expMs = row.ban_expires_at_ms ? Number(row.ban_expires_at_ms) : null;
                const isActiveSuspension = rawStatus === "suspended" && expMs && expMs > sigNowMs;
                const isBanned = rawStatus === "banned";
                att.adminControls = {
                  badgeTier: String(row.badge_tier || "none"),
                  badgeLabel: String(row.badge_label || ""),
                  status: isBanned ? "banned" : isActiveSuspension ? "suspended" : "active",
                  banReason: String(row.ban_reason || ""),
                  banExpiresAtMs: isActiveSuspension ? expMs : null,
                  voiceMuted: Boolean(Number(row.voice_muted || 0)),
                  chatMuted: Boolean(Number(row.chat_muted || 0)),
                };
                if (isBanned || isActiveSuspension) {
                  this.sendJson(ws, {
                    type: "adminRestriction",
                    status: att.adminControls.status,
                    reason: att.adminControls.banReason,
                    expiresAtMs: att.adminControls.banExpiresAtMs,
                  });
                  try {
                    ws.close(4030, isBanned ? "Account banned" : "Account suspended");
                  } catch {}
                  return;
                }
              } else {
                att.adminControls = null;
              }
            } catch {}
          }
          if (!att.joined) return;
          this.saveAttachment(ws, att);
        } else if (isVoiceState) {
          att.voiceStatePayload = payload.slice(0, 260);
          att.voiceStateSentAt = sigNowMs;
          this.saveAttachment(ws, att);
        } else if (isBeacon) {
          att.beaconPayload = payload.slice(0, 384);
          att.beaconSentAt = sigNowMs;
          this.saveAttachment(ws, att);
        }
        this.broadcastJson(
          {
            type: "p2pSignal",
            username: att.username,
            payload,
          },
          ws
        );
        if (isAvatar) {
          await this.notifyWatchers();
          this.syncRoomAnalytics(att.room, sigNowMs, true);
        }
        if (isWatcher) {
          this.syncRoomAnalytics(att.room, sigNowMs, true);
        }
        return;
      }

      case "chat": {
        this.bumpUsage("chat_social", 1);
        if (!this.checkRateLimit(ws, "chat")) return;
        if (att.adminControls?.chatMuted) {
          this.sendJson(ws, { type: "adminMuted", scope: "chat" });
          return;
        }
        const id = clampString(msg.id, 32);
        const text = clampString(msg.text, MAX_CHAT_CHARS, { allowNewlines: true, allowJoiners: true });
        const avatarId = clampString(msg.avatarId || "", 32);
        const replyToId = msg.replyToId ? clampString(msg.replyToId, 32) : null;
        if (!id || !text) return;
        if (text.startsWith("~EPN:1:")) {
          const state = this.loadState();
          if (!this.canControlPlayback(att.room, state, att, Date.now())) {
            this.sendJson(ws, {
              type: "roomControl",
              roomControl: this.buildRoomControlFor(state, att.username, Boolean(att.isHost)),
              notice: { kind: "guestBlocked", actor: state.hostUsername || att.username },
            });
            return;
          }
          if (text.length > 256) {
            return;
          }
          const body = text.slice("~EPN:1:".length);
          state.roomNamePayload = body.length > 0 ? text : null;
          state.roomNameBy = body.length > 0 ? att.username : null;
          this.saveState(state);
        }
        this.broadcastJson(
          {
            type: "chat",
            id,
            username: att.username,
            avatarId,
            text,
            replyToId,
          },
          ws
        );
        this.sendJson(ws, { type: "chatAck", id });
        return;
      }

      case "roomVoiceNote": {
        this.bumpUsage("chat_social", 1);
        if (!this.checkRateLimit(ws, "voiceNote")) return;
        if (att.adminControls?.chatMuted) {
          this.sendJson(ws, { type: "adminMuted", scope: "chat" });
          return;
        }
        const id = clampString(msg.id, 40);
        const dataB64 = typeof msg.dataB64 === "string" ? msg.dataB64.trim() : "";
        if (!id || !dataB64 || dataB64.length > 65_536) return;
        const avatarId = clampString(msg.avatarId || att.avatarId || "", 32);
        const rawDur = Number(msg.durationMs);
        const durationMs = Number.isFinite(rawDur) ? Math.max(200, Math.min(25_000, Math.round(rawDur))) : 1000;
        const waveform = Array.isArray(msg.waveform)
          ? msg.waveform
              .slice(0, 40)
              .map((n) => (Number.isFinite(Number(n)) ? Math.max(0, Math.min(100, Math.round(Number(n)))) : 30))
          : [];
        this.broadcastJson(
          {
            type: "roomVoiceNote",
            id,
            username: att.username,
            avatarId,
            durationMs,
            dataB64,
            waveform,
          },
          ws
        );
        return;
      }

      case "chatEdit": {
        this.bumpUsage("chat_social", 1);
        if (!this.checkRateLimit(ws, "chat")) return;
        const targetMsgId = clampString(msg.targetMsgId, 32);
        const text = clampString(msg.text, MAX_CHAT_CHARS, { allowNewlines: true, allowJoiners: true });
        if (!targetMsgId || !text) return;
        this.broadcastJson(
          {
            type: "chatEdit",
            targetMsgId,
            username: att.username,
            text,
          },
          ws
        );
        return;
      }

      case "chatDelete": {
        this.bumpUsage("chat_social", 1);
        if (!this.checkRateLimit(ws, "chat")) return;
        const targetMsgId = clampString(msg.targetMsgId, 32);
        if (!targetMsgId) return;
        this.broadcastJson(
          {
            type: "chatDelete",
            targetMsgId,
            username: att.username,
          },
          ws
        );
        return;
      }

      case "chatReact": {
        this.bumpUsage("chat_social", 1);
        if (!this.checkRateLimit(ws, "chat")) return;
        const targetMsgId = clampString(msg.targetMsgId, 32);
        const emoji = clampString(msg.emoji, 48, { allowJoiners: true });
        if (!targetMsgId || !emoji) return;
        this.broadcastJson(
          {
            type: "chatReact",
            targetMsgId,
            username: att.username,
            emoji,
          },
          ws
        );
        return;
      }

      case "chatSeen": {
        this.bumpUsage("chat_social", 1);
        if (!this.checkRateLimit(ws, "chat")) return;
        const lastMsgId = clampString(msg.lastMsgId, 32);
        if (!lastMsgId) return;
        this.broadcastJson(
          {
            type: "chatSeen",
            username: att.username,
            lastMsgId,
          },
          ws
        );
        return;
      }

      case "introSkipVote": {
        this.bumpUsage("chat_social", 1);
        if (!this.checkRateLimit(ws, "chat")) return;
        const segKey = clampString(msg.segKey, 128);
        if (!segKey) return;
        this.broadcastJson(
          {
            type: "introSkipVote",
            username: att.username,
            segKey,
          },
          ws
        );
        return;
      }

      case "reaction": {
        this.bumpUsage("chat_social", 1);
        if (!this.checkRateLimit(ws, "chat")) return;
        const emoji = clampString(msg.emoji, 48, { allowJoiners: true });
        const avatarId = clampString(msg.avatarId || "", 32);
        const count = Math.max(1, Math.min(25, Math.floor(Number(msg.count) || 1)));
        if (!emoji) return;
        this.broadcastJson(
          {
            type: "reaction",
            username: att.username,
            avatarId,
            emoji,
            count,
          },
          ws
        );
        return;
      }

      case "typing": {
        this.bumpUsage("chat_social", 1);
        if (!this.checkRateLimit(ws, "typing")) return;
        this.broadcastJson(
          {
            type: "typing",
            username: att.username,
            isTyping: Boolean(msg.isTyping),
          },
          ws
        );
        return;
      }

      default: {
        if (att.clientVersion && att.clientVersion !== SERVER_VERSION) {
          if (!att.warnedUnsupported) {
            att.warnedUnsupported = true;
            this.saveAttachment(ws, att);
            this.sendJson(ws, {
              type: "error",
              code: "UNSUPPORTED",
              message: `Unsupported message type: ${msg.type}`,
            });
          }
          return;
        }
        this.addStrike(ws);
      }
    }
  }

  async handleHello(ws, att, msg, recvMs = Date.now()) {
    if (att.helloInFlight || att.joined) return;
    att.helloInFlight = true;
    this.saveAttachment(ws, att);
    try {
      return await this.handleHelloInner(ws, att, msg, recvMs);
    } finally {
      const cur = this.getAttachment(ws);
      if (cur && cur.helloInFlight) {
        cur.helloInFlight = false;
        this.saveAttachment(ws, cur);
      }
    }
  }

  async handleHelloInner(ws, att, msg, recvMs = Date.now()) {
    // Precompute all async hashes/tokens BEFORE reading active sockets or room state,
    // so the join/claim check and attachment mutation execute without any interleaved awaits.
    const incomingHostTokenHash =
      typeof msg.hostToken === "string" && msg.hostToken.length > 0
        ? await sha256Hex(msg.hostToken)
        : null;
    const generatedToken = msg.hostOnly ? randomTokenHex() : null;
    const generatedTokenHash = generatedToken ? await sha256Hex(generatedToken) : null;
    const incomingPeekProofHash =
      typeof msg.peekProofHash === "string" && /^[0-9a-f]{64}$/i.test(msg.peekProofHash)
        ? msg.peekProofHash.toLowerCase()
        : null;

    const latestAtt = this.getAttachment(ws);
    if (!latestAtt || latestAtt.joined) return;

    const nowMs = Date.now();
    const active = this.getActiveSockets();
    const state = this.loadState();

    const withinGrace =
      active.length === 0 &&
      typeof state.emptySince === "number" &&
      nowMs - state.emptySince <= EMPTY_CLEANUP_ALARM_MS;
    const isEmptyReset = active.length === 0 && !withinGrace;
    const retained = active.length === 0 && withinGrace;

    if (!isEmptyReset) {
      this.expireAbsentHostIfNeeded(att.room, state, nowMs);
    }

    if (msg.claimEmpty && (active.length > 0 || withinGrace)) {
      log("info", "hello.reject", { room: att.room, code: "ROOM_OCCUPIED" });
      this.sendJson(ws, {
        type: "error",
        code: "ROOM_OCCUPIED",
        message: "Room code is already in use.",
      });
      ws.close(4009, "Room occupied");
      return;
    }

    const incomingPwHash =
      typeof msg.passwordHash === "string" && /^[0-9a-f]{64}$/i.test(msg.passwordHash)
        ? msg.passwordHash.toLowerCase()
        : null;

    const isValidHostReconnect = Boolean(
      state.hostOnly &&
        state.hostTokenHash &&
        incomingHostTokenHash &&
        (!state.hostDisconnectedAt ||
          nowMs - state.hostDisconnectedAt <= HOST_RECONNECT_GRACE_MS) &&
        constantTimeEqualHex(incomingHostTokenHash, state.hostTokenHash)
    );

    if (isEmptyReset) {
      Object.assign(state, defaultRoomState());
      state.serverTimeMs = nowMs;
      state.passwordHash = incomingPwHash;
      state.peekProofHash = incomingPeekProofHash;
      this.badPasswordMap.clear();
      this.ensureSchema();
      this.ctx.storage.sql.exec("DELETE FROM room_rate_limits");
      this.persistedRateLimitsState = false;
      log("info", "state.reset", { room: att.room });
    } else {
      if (retained) {
        log("info", "state.retained", { room: att.room, seq: state.seq });
      }
      if (state.passwordHash) {
        if (this.badPasswordMap.size > 64) {
          this.pruneBadPasswordMap(nowMs);
        }
        const clientKey = att.clientKey || "anon";
        let pwWin = this.badPasswordMap.get(clientKey);
        if (!pwWin || nowMs - pwWin.startMs >= 60_000) {
          pwWin = this.getPersistedBadPassword(clientKey, nowMs);
          this.badPasswordMap.set(clientKey, pwWin);
        }
        if (pwWin.count >= 10) {
          log("warn", "hello.reject", { room: att.room, code: "RATE_LIMITED" });
          this.sendJson(ws, {
            type: "error",
            code: "RATE_LIMITED",
            message: "Too many failed password attempts. Please wait a minute and try again.",
          });
          ws.close(4029, "Too many failed password attempts");
          return;
        }
        if (!incomingPwHash || !constantTimeEqualHex(incomingPwHash, state.passwordHash)) {
          pwWin.count += 1;
          this.badPasswordMap.set(clientKey, pwWin);
          this.recordPersistedBadPassword(clientKey, pwWin.startMs, pwWin.count);
          log("warn", "hello.reject", { room: att.room, code: "BAD_PASSWORD" });
          this.sendJson(ws, {
            type: "error",
            code: "BAD_PASSWORD",
            message: "Incorrect room password.",
          });
          ws.close(4003, "Incorrect password");
          return;
        }
        this.badPasswordMap.delete(clientKey);
        this.clearPersistedBadPassword(clientKey);
      }
      if (!state.peekProofHash && incomingPeekProofHash) {
        state.peekProofHash = incomingPeekProofHash;
      }
      // Prune expired kicked entries and block recently kicked peers
      if (state.kickedClients && typeof state.kickedClients === "object" && !isValidHostReconnect) {
        let dirty = false;
        for (const [k, exp] of Object.entries(state.kickedClients)) {
          if (typeof exp !== "number" || exp <= nowMs) {
            delete state.kickedClients[k];
            dirty = true;
          }
        }
        if (dirty) this.saveState(state);
        const lowerName = String(msg.username || "").trim().toLowerCase();
        const kickedByClient = att.clientKey && state.kickedClients[`c:${att.clientKey}`] > nowMs;
        const kickedByName = lowerName && state.kickedClients[`u:${lowerName}`] > nowMs;
        if (kickedByClient || kickedByName) {
          log("info", "hello.reject", { room: att.room, code: "KICKED" });
          this.sendJson(ws, {
            type: "error",
            code: "KICKED",
            message: "You were removed from this room by the host. Please wait before rejoining.",
          });
          ws.close(4030, "Kicked by host");
          return;
        }
      }
      // Auto-unlock empty non-hostOnly rooms so they never stay stuck locked in grace window
      if (state.locked && active.length === 0 && !state.hostOnly) {
        state.locked = false;
        state.admittedClientKeys = {};
        this.saveState(state);
      }
      // Prune expired admitted entries
      if (state.admittedClientKeys && typeof state.admittedClientKeys === "object") {
        let admDirty = false;
        for (const [k, exp] of Object.entries(state.admittedClientKeys)) {
          if (typeof exp !== "number" || exp <= nowMs) {
            delete state.admittedClientKeys[k];
            admDirty = true;
          }
        }
        if (admDirty) this.saveState(state);
      }
      // Block new peers when room is locked (host, admins, active peers, and recently admitted peers may reconnect)
      if (state.locked && !isValidHostReconnect) {
        const lowerName = String(msg.username || "").trim().toLowerCase();
        const isReturningAdmin = lowerName && state.admins.some((a) => a.toLowerCase() === lowerName);
        const incomingClientIdForLock =
          typeof msg.clientId === "string" && msg.clientId.trim().length > 0
            ? msg.clientId.trim()
            : null;
        const isAlreadyInRoom = active.some(
          ({ att: otherAtt }) =>
            (att.clientKey && otherAtt.clientKey === att.clientKey) ||
            (incomingClientIdForLock && otherAtt.clientId === incomingClientIdForLock)
        );
        const admitted =
          state.admittedClientKeys && typeof state.admittedClientKeys === "object"
            ? state.admittedClientKeys
            : {};
        const wasAdmitted = Boolean(
          (att.clientKey && admitted[`c:${att.clientKey}`] > nowMs) ||
            (incomingClientIdForLock && admitted[`i:${incomingClientIdForLock}`] > nowMs)
        );
        if (!isReturningAdmin && !isAlreadyInRoom && !wasAdmitted) {
          log("info", "hello.reject", { room: att.room, code: "ROOM_LOCKED" });
          this.sendJson(ws, {
            type: "error",
            code: "ROOM_LOCKED",
            message: "This room is currently locked by the host.",
          });
          ws.close(4031, "Room locked");
          return;
        }
      }
    }

    const stripDedupe = (name) =>
      String(name || "")
        .trim()
        .replace(/\s+\(\d+\)$/, "")
        .trim()
        .toLowerCase();
    const rawNameLower = stripDedupe(clampString(msg.username, MAX_USERNAME_CHARS) || "Guest");
    const clientKeyNow = att.clientKey || "anon";
    const incomingClientId =
      typeof msg.clientId === "string" && /^[0-9a-f]{16,64}$/i.test(msg.clientId.trim())
        ? msg.clientId.trim().toLowerCase()
        : null;
    if (incomingClientId || clientKeyNow !== "anon") {
      let evictedStateDirty = false;
      for (const { ws: otherWs, att: otherAtt } of this.getActiveSockets()) {
        if (otherWs === ws) continue;
        const matchesClientId = Boolean(
          incomingClientId && otherAtt.clientId && otherAtt.clientId === incomingClientId
        );
        const bothHaveClientIds = Boolean(incomingClientId && otherAtt.clientId);
        const matchesIpAndName = Boolean(
          !bothHaveClientIds &&
            clientKeyNow !== "anon" &&
            otherAtt.clientKey === clientKeyNow &&
            stripDedupe(otherAtt.username) === rawNameLower
        );
        if (matchesClientId || matchesIpAndName) {
          log("info", "socket.evicted_ghost", {
            room: att.room,
            username: otherAtt.username,
            by: matchesClientId ? "clientId" : "ipAndName",
          });
          const wasEvictedHost = Boolean(
            otherAtt.isHost &&
              state.hostOnly &&
              state.hostUsername &&
              state.hostUsername.toLowerCase() === (otherAtt.username || "").toLowerCase()
          );
          const evictedLower = (otherAtt.username || "").toLowerCase();
          otherAtt.joined = false;
          otherAtt.isHost = false;
          this.saveAttachment(otherWs, otherAtt);
          if (!isValidHostReconnect && wasEvictedHost) {
            state.hostDisconnectedAt = nowMs;
            evictedStateDirty = true;
          }
          if (
            evictedLower &&
            state.admins.some((a) => a.toLowerCase() === evictedLower) &&
            (!matchesClientId || rawNameLower !== stripDedupe(otherAtt.username))
          ) {
            state.admins = state.admins.filter((a) => a.toLowerCase() !== evictedLower);
            evictedStateDirty = true;
          }
          try {
            otherWs.close(1001, "Superseded by reconnect");
          } catch {}
        }
      }
      if (evictedStateDirty) {
        this.saveState(state);
      }
    }

    if (this.getActiveSockets().length >= MAX_ROOM_USERS) {
      log("info", "hello.reject", { room: att.room, code: "ROOM_FULL" });
      this.sendJson(ws, {
        type: "error",
        code: "ROOM_FULL",
        message: "Room is full.",
      });
      ws.close(4009, "Room is full");
      return;
    }

    const reservedHostLower =
      !isEmptyReset &&
      !isValidHostReconnect &&
      state.hostOnly &&
      state.hostDisconnectedAt !== null &&
      state.hostUsername
        ? state.hostUsername.toLowerCase()
        : null;
    const username = this.deduplicateUsername(msg.username, ws, reservedHostLower);
    let issuedHostToken = null;
    let hostReclaimed = false;

    if (!isEmptyReset && isValidHostReconnect) {
      state.hostUsername = username;
      state.hostDisconnectedAt = null;
      issuedHostToken = msg.hostToken;
      hostReclaimed = true;
    } else if (isEmptyReset && msg.hostOnly && generatedToken && generatedTokenHash) {
      state.hostOnly = true;
      state.hostUsername = username;
      state.hostTokenHash = generatedTokenHash;
      state.hostDisconnectedAt = null;
      state.admins = [];
      issuedHostToken = generatedToken;
    }

    if (
      retained &&
      (!state.hostOnly || isValidHostReconnect) &&
      state.seq === 0 &&
      state.setBy === null &&
      msg.resume &&
      typeof msg.resume === "object"
    ) {
      if (isFiniteNonNeg(msg.resume.position)) {
        state.position = msg.resume.position;
      }
      state.paused = Boolean(msg.resume.paused);
      state.seq = 1;
      state.serverTimeMs = nowMs;
      state.setBy = username;
    }

    if (isEmptyReset || active.length === 0) {
      this.recentActionIds = [];
    }
    if (active.length === 0 || !state.sessionStartedAt) {
      state.sessionStartedAt = nowMs;
    }
    state.emptySince = null;
    const admittedNow =
      state.admittedClientKeys && typeof state.admittedClientKeys === "object"
        ? state.admittedClientKeys
        : {};
    const admitUntil = nowMs + 300_000;
    if (att.clientKey) admittedNow[`c:${att.clientKey}`] = admitUntil;
    if (incomingClientId) admittedNow[`i:${incomingClientId}`] = admitUntil;
    state.admittedClientKeys = admittedNow;
    this.cachedState = state;

    att.joined = true;
    att.connId = `${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    att.username = username;
    att.clientId = incomingClientId;
    att.isHost = Boolean(issuedHostToken);
    att.isReady = Boolean(msg.isReady);
    att.manualNotReady = false;
    att.inVoice = Boolean(msg.inVoice);
    att.voiceMuted = att.inVoice && Boolean(msg.voiceMuted);
    att.voiceDeafened = att.inVoice && Boolean(msg.voiceDeafened);
    att.file = sanitizeFile(msg.file);
    att.lastMsgAt = nowMs;
    att.lastAnalyticsSyncAt = nowMs;
    att.caps = sanitizeCaps(msg.caps);
    att.clientVersion =
      typeof msg.clientVersion === "string" ? clampString(msg.clientVersion, 32) || null : null;
    this.saveAttachment(ws, att);
    this.saveState(state);

    log("info", "hello.ok", { room: att.room, username, retained, host: Boolean(issuedHostToken) });

    const sendMs = Date.now();
    const participants = this.buildParticipants(att.room, state, sendMs);
    this.sendJson(ws, {
      type: "welcome",
      username,
      room: att.room,
      hostToken: issuedHostToken,
      clientMs:
        typeof msg.clientMs === "number" && Number.isFinite(msg.clientMs) ? msg.clientMs : null,
      recvMs,
      serverTimeMs: sendMs,
      retained,
      serverCaps: SERVER_CAPS,
      state: {
        position: this.projectedPosition(state, sendMs),
        paused: state.paused,
        seq: state.seq,
        serverTimeMs: sendMs,
        setBy: state.setBy,
        doSeek: true,
        reason: retained ? "resume" : undefined,
        speed: clampSpeed(state.speed),
      },
      participants,
      roomControl: this.buildRoomControlFor(state, username, Boolean(att.isHost)),
      ...(hasCap(att, "p2pstream1") ? { activeStream: state.activeStream || null } : {}),
    });

    for (const { ws: otherWs, att: otherAtt } of this.getActiveSockets()) {
      if (otherWs === ws) continue;
      if (otherAtt.avatarPayload) {
        this.sendJson(ws, {
          type: "p2pSignal",
          username: otherAtt.username,
          payload: otherAtt.avatarPayload,
        });
      }
      if (otherAtt.watcherPayload) {
        this.sendJson(ws, {
          type: "p2pSignal",
          username: otherAtt.username,
          payload: otherAtt.watcherPayload,
        });
      }
      if (otherAtt.beaconPayload) {
        this.sendJson(ws, {
          type: "p2pSignal",
          username: otherAtt.username,
          payload: otherAtt.beaconPayload,
        });
      }
      if (otherAtt.inVoice && otherAtt.voiceStatePayload) {
        this.sendJson(ws, {
          type: "p2pSignal",
          username: otherAtt.username,
          payload: otherAtt.voiceStatePayload,
        });
      }
    }

    if (state.roomNamePayload) {
      this.sendJson(ws, {
        type: "chat",
        id: "rn-sync",
        username: state.roomNameBy || "Room",
        avatarId: "",
        text: state.roomNamePayload,
        replyToId: null,
      });
    }

    if (hostReclaimed && active.length > 0) {
      this.broadcastRoomControl(state, { kind: "hostReconnected", actor: username });
    }
    if (active.length > 0) {
      this.broadcastParticipants(att.room, state, ws);
    }
    await this.notifyWatchers();
    this.syncRoomAnalytics(att.room, nowMs, true);
    await this.ensureAlarmAt(nowMs + LIVENESS_ALARM_MS);
  }

  async webSocketClose(ws) {
    if (this.getAttachment(ws)?.watcher) return;
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws) {
    if (this.getAttachment(ws)?.watcher) return;
    await this.handleDisconnect(ws);
  }

  async handleDisconnect(ws, opts = {}) {
    const att = this.getAttachment(ws);
    if (!att || att.watcher || !att.joined) return;

    const prevState = this.loadState();
    const prevCoordinator = this.resolveCoordinatorUsername(prevState);

    // Immediately mark unjoined to prevent double-handling and ensure
    // getActiveSockets() / broadcastParticipants() exclude this socket.
    const departedUsername = att.username;
    const roomName = att.room;
    const wasHost = Boolean(att.isHost);
    const nowMs = Date.now();
    const prevSync = Number(att.lastAnalyticsSyncAt || att.joinedAt || nowMs);
    const departedPeer = {
      peerKey: att.clientId || `${att.clientKey || "anon"}:${(departedUsername || "").toLowerCase()}`,
      watcherId: extractWatcherIdFromPayload(att.watcherPayload),
      username: clampString(departedUsername || "", 32),
      avatarId: extractAvatarIdFromPayload(att.avatarPayload),
      mediaLabel: "",
      sessionKey: att.connId || String(att.joinedAt || nowMs),
      clientVersion: att.clientVersion || "",
      country: att.country || "XX",
      inVoice: Boolean(att.inVoice),
      hasFile: Boolean(att.file),
      joinedAtMs: att.joinedAt || nowMs,
      elapsedSec: Math.max(0, Math.round((nowMs - prevSync) / 1000)),
      ended: true,
    };
    att.joined = false;
    att.isHost = false;
    att.inVoice = false;
    att.voiceMuted = false;
    att.voiceDeafened = false;
    att.voiceStatePayload = null;
    att.voiceStateSentAt = 0;
    this.saveAttachment(ws, att);

    const state = this.loadState();
    const remaining = this.getActiveSockets();

    const departedLower = departedUsername.toLowerCase();
    if (state.admins.some((a) => a.toLowerCase() === departedLower)) {
      state.admins = state.admins.filter((a) => a.toLowerCase() !== departedLower);
    }

    if (
      wasHost &&
      state.hostOnly &&
      state.hostUsername &&
      state.hostUsername.toLowerCase() === departedLower
    ) {
      state.hostDisconnectedAt = nowMs;
    }

    if (remaining.length === 0) {
      state.emptySince = nowMs;
      state.sessionStartedAt = null;
      if (state.activeStream && !(wasHost && state.hostOnly)) {
        state.activeStream = null;
      }
      this.saveState(state);
      await this.ctx.storage.setAlarm(nowMs + EMPTY_CLEANUP_ALARM_MS);
    } else {
      let stoppedStreamId = null;
      if (
        state.activeStream &&
        (state.activeStream.hostUsername || "").toLowerCase() === departedLower &&
        !(wasHost && state.hostOnly)
      ) {
        stoppedStreamId = state.activeStream.sessionId;
        state.activeStream = null;
      }
      const nextCoordinator = this.resolveCoordinatorUsername(state);
      const coordChanged = Boolean(nextCoordinator && (!state.hostOnly || nextCoordinator !== prevCoordinator));
      if (coordChanged) {
        state.coordEpoch = (state.coordEpoch || 1) + 1;
      }
      this.saveState(state);
      if (!opts.suppressPeerLeft) {
        this.broadcastJson({ type: "peerLeft", username: departedUsername });
      }
      if (stoppedStreamId) {
        const stopRaw = JSON.stringify({
          type: "streamStop",
          sessionId: stoppedStreamId,
          by: departedUsername,
        });
        for (const { ws: peerWs, att: peerAtt } of remaining) {
          if (peerAtt.file?.isStreamViewer) {
            peerAtt.file = null;
            this.saveAttachment(peerWs, peerAtt);
          }
          if (hasCap(peerAtt, "p2pstream1")) {
            try {
              peerWs.send(stopRaw);
            } catch {}
          }
        }
      }
      this.broadcastParticipants(roomName, state);
      if (coordChanged) {
        this.broadcastRoomControl(state);
      }
      await this.ensureAlarmAt(this.computeNextLivenessAlarm(state, nowMs));
    }
    await this.notifyWatchers();
    this.syncRoomAnalytics(roomName, nowMs, true, departedPeer);
  }

  async alarm() {
    const nowMs = Date.now();
    this.evictStaleUnjoinedSockets(nowMs);

    for (const { ws, att } of this.getActiveSockets()) {
      const autoTs = this.ctx.getWebSocketAutoResponseTimestamp(ws);
      const autoMs = autoTs instanceof Date ? autoTs.getTime() : 0;
      const metrics = this.ephemeralMetrics.get(ws);
      const lastSeen = Math.max(att.joinedAt || 0, att.lastMsgAt || 0, metrics?.lastMsgAt || 0, autoMs);
      if (nowMs - lastSeen > GHOST_IDLE_TIMEOUT_MS) {
        log("info", "socket.reaped", { room: att.room, username: att.username });
        try {
          ws.close(1001, "Idle");
        } catch {}
        await this.handleDisconnect(ws);
      }
    }

    const active = this.getActiveSockets();
    const state = this.loadState();
    if (active.length === 0) {
      if (!state.emptySince || nowMs - state.emptySince >= EMPTY_CLEANUP_ALARM_MS) {
        this.cachedState = null;
        this.badPasswordMap.clear();
        this.ensureSchema();
        this.ctx.storage.sql.exec("DELETE FROM room_state");
        this.ctx.storage.sql.exec("DELETE FROM room_rate_limits");
        this.persistedRateLimitsState = false;
        await this.ctx.storage.deleteAlarm();
      } else {
        await this.ctx.storage.setAlarm(state.emptySince + EMPTY_CLEANUP_ALARM_MS);
      }
      return;
    }

    if (this.persistedRateLimitsState !== false) {
      this.ensureSchema();
      this.ctx.storage.sql.exec(
        "DELETE FROM room_rate_limits WHERE bucket IN (SELECT bucket FROM room_rate_limits WHERE (bucket LIKE 'turn:%' AND window_start < ?) OR (bucket NOT LIKE 'turn:%' AND window_start < ?) LIMIT 100)",
        nowMs - 3_600_000,
        nowMs - 60_000,
      );
      const rem = this.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM room_rate_limits").toArray();
      if (Number(rem[0]?.cnt || 0) === 0) {
        this.persistedRateLimitsState = false;
      }
    }

    const roomName = active[0]?.att?.room || "";
    this.expireAbsentHostIfNeeded(roomName, state, nowMs);
    await this.ctx.storage.setAlarm(this.computeNextLivenessAlarm(state, nowMs));
  }
}
