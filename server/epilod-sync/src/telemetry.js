import { describeAvatarLabel, isValidAvatarId, renderEpilodAvatarSvg, resolveEffectiveAvatarId } from "./adminAvatar.tsx";
import { getAllWatcherControlsMap, listIpBans } from "./watcherModeration.js";

const TEXT_ENCODER = new TextEncoder();
const MAX_PAYLOAD_BYTES = 2048;
const HEARTBEAT_CAP_SEC = 360;
const SLEEP_GAP_MS = 10 * 60_000;
const DAILY_CAP_SEC = 86_400;
const LIVE_WINDOW_MS = 6 * 60_000;
const GITHUB_CACHE_TTL_MS = 15 * 60_000;
const SESSION_RETENTION_DAYS = 90;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SESSION_ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|sess_[a-z0-9_-]{8,48})$/i;
const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/i;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i;
const VALID_ACTIVITIES = new Set(["idle", "solo", "in_room"]);
const PRESENCE_STALE_MS = 6 * 3_600_000;
const LIVE_ROOM_STALE_MS = 5 * 60_000;

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(String(text || "")));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function extractWatcherIdFromPayload(watcherPayload) {
  if (typeof watcherPayload !== "string") return "";
  const m = watcherPayload.match(/^~EP2:WT:(w_[0-9a-f]{24}):/i);
  return m ? m[1].toLowerCase() : "";
}

export async function hashAnonWatcherId(watcherId) {
  const clean = typeof watcherId === "string" ? watcherId.trim().toLowerCase() : "";
  if (!WATCHER_ID_RE.test(clean)) return "";
  const hex = await sha256Hex(`epilod-anon-watcher-v1:${clean}`);
  return `w_${hex.slice(0, 30)}`;
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS installs (
    install_id TEXT PRIMARY KEY,
    first_seen_ms INTEGER NOT NULL,
    last_seen_ms INTEGER NOT NULL,
    last_heartbeat_ms INTEGER NOT NULL,
    app_version TEXT NOT NULL,
    os_label TEXT NOT NULL,
    country TEXT NOT NULL,
    last_activity TEXT NOT NULL DEFAULT 'idle',
    last_room_size INTEGER NOT NULL DEFAULT 0,
    used_voice INTEGER NOT NULL DEFAULT 0,
    used_subtitles INTEGER NOT NULL DEFAULT 0,
    total_seconds INTEGER NOT NULL DEFAULT 0,
    watch_party_seconds INTEGER NOT NULL DEFAULT 0,
    solo_seconds INTEGER NOT NULL DEFAULT 0,
    idle_seconds INTEGER NOT NULL DEFAULT 0,
    session_count INTEGER NOT NULL DEFAULT 0,
    is_online INTEGER NOT NULL DEFAULT 0,
    online_since_ms INTEGER,
    watcher_id TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    handle TEXT NOT NULL DEFAULT '',
    avatar_id TEXT NOT NULL DEFAULT '',
    availability TEXT NOT NULL DEFAULT 'offline',
    media_label TEXT NOT NULL DEFAULT '',
    custom_status TEXT NOT NULL DEFAULT '',
    friends_count INTEGER NOT NULL DEFAULT 0,
    in_voice_now INTEGER NOT NULL DEFAULT 0,
    last_ip_hash TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS idx_installs_last_hb ON installs(last_heartbeat_ms)`,
  `CREATE INDEX IF NOT EXISTS idx_installs_first_seen ON installs(first_seen_ms)`,
  `CREATE INDEX IF NOT EXISTS idx_installs_version ON installs(app_version)`,
  `CREATE INDEX IF NOT EXISTS idx_installs_online ON installs(is_online, last_heartbeat_ms)`,
  `CREATE INDEX IF NOT EXISTS idx_installs_watcher_id ON installs(watcher_id)`,
  `CREATE INDEX IF NOT EXISTS idx_installs_last_seen ON installs(last_seen_ms DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_installs_lower_username ON installs(LOWER(username)) WHERE watcher_id != ''`,
  `CREATE INDEX IF NOT EXISTS idx_installs_online_last_seen ON installs(is_online DESC, last_seen_ms DESC)`,
  `CREATE TABLE IF NOT EXISTS live_rooms (
    room_hash TEXT PRIMARY KEY,
    participant_count INTEGER NOT NULL DEFAULT 0,
    voice_count INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY,
    install_id TEXT NOT NULL,
    started_at_ms INTEGER NOT NULL,
    last_heartbeat_ms INTEGER NOT NULL,
    ended_at_ms INTEGER,
    app_version TEXT NOT NULL,
    os_label TEXT NOT NULL,
    country TEXT NOT NULL,
    total_seconds INTEGER NOT NULL DEFAULT 0,
    watch_party_seconds INTEGER NOT NULL DEFAULT 0,
    solo_seconds INTEGER NOT NULL DEFAULT 0,
    idle_seconds INTEGER NOT NULL DEFAULT 0,
    max_room_size INTEGER NOT NULL DEFAULT 0,
    used_voice INTEGER NOT NULL DEFAULT 0,
    used_subtitles INTEGER NOT NULL DEFAULT 0,
    day_utc TEXT NOT NULL,
    hour_utc INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_day ON sessions(day_utc)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_install ON sessions(install_id, started_at_ms)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_hb ON sessions(last_heartbeat_ms)`,
  `CREATE TABLE IF NOT EXISTS daily_install_activity (
    day_utc TEXT NOT NULL,
    install_id TEXT NOT NULL,
    is_new INTEGER NOT NULL DEFAULT 0,
    total_seconds INTEGER NOT NULL DEFAULT 0,
    watch_party_seconds INTEGER NOT NULL DEFAULT 0,
    solo_seconds INTEGER NOT NULL DEFAULT 0,
    idle_seconds INTEGER NOT NULL DEFAULT 0,
    used_voice INTEGER NOT NULL DEFAULT 0,
    used_subtitles INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day_utc, install_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_install ON daily_install_activity(install_id, day_utc)`,
  `CREATE TABLE IF NOT EXISTS hourly_activity (
    day_utc TEXT NOT NULL,
    hour_utc INTEGER NOT NULL,
    weekday_utc INTEGER NOT NULL,
    heartbeats INTEGER NOT NULL DEFAULT 0,
    watch_party_beats INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day_utc, hour_utc)
  )`,
  `CREATE TABLE IF NOT EXISTS github_cache (
    cache_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    fetched_at_ms INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS admin_users (
    email TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK(role IN ('owner', 'admin')),
    password_hash TEXT NOT NULL,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    created_by TEXT,
    last_login_ms INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    last_seen_ms INTEGER NOT NULL,
    user_agent TEXT,
    ip_hash TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_admin_sessions_email ON admin_sessions(email)`,
  `CREATE INDEX IF NOT EXISTS idx_admin_sessions_exp ON admin_sessions(expires_at_ms)`,
  `CREATE TABLE IF NOT EXISTS admin_login_attempts (
    key TEXT PRIMARY KEY,
    fail_count INTEGER NOT NULL DEFAULT 0,
    locked_until_ms INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS admin_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts_ms INTEGER NOT NULL,
    actor_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    ip_hash TEXT,
    detail TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_admin_audit_ts ON admin_audit_log(ts_ms DESC)`,
  `CREATE TABLE IF NOT EXISTS watcher_controls (
    watcher_id TEXT PRIMARY KEY,
    badge_tier TEXT NOT NULL DEFAULT 'none',
    badge_label TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    ban_reason TEXT NOT NULL DEFAULT '',
    ban_expires_at_ms INTEGER,
    voice_muted INTEGER NOT NULL DEFAULT 0,
    chat_muted INTEGER NOT NULL DEFAULT 0,
    admin_note TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at_ms INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_watcher_controls_status ON watcher_controls(status)`,
  `CREATE INDEX IF NOT EXISTS idx_watcher_controls_badge ON watcher_controls(badge_tier)`,
  `CREATE TABLE IF NOT EXISTS ip_bans (
    ip_hash TEXT PRIMARY KEY,
    reason TEXT NOT NULL DEFAULT '',
    source_watcher_id TEXT NOT NULL DEFAULT '',
    source_username TEXT NOT NULL DEFAULT '',
    expires_at_ms INTEGER,
    created_by TEXT NOT NULL DEFAULT '',
    created_at_ms INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ip_bans_expires ON ip_bans(expires_at_ms)`,
  `CREATE TABLE IF NOT EXISTS global_broadcasts (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'info',
    active INTEGER NOT NULL DEFAULT 1,
    expires_at_ms INTEGER,
    delivered_live INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL DEFAULT '',
    created_at_ms INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_global_broadcasts_active ON global_broadcasts(active, created_at_ms DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_admin_audit_target_ts ON admin_audit_log(target, ts_ms DESC)`,
];

const initializedDbs = new WeakMap();

export async function ensureAnalyticsSchema(db) {
  if (!db) throw new Error("ANALYTICS_DB binding missing");
  const existing = initializedDbs.get(db);
  if (existing) return existing;
  const promise = (async () => {
    const stmts = SCHEMA_STATEMENTS.map((sql) => db.prepare(sql));
    await db.batch(stmts);
    const infoRes = await db.prepare("PRAGMA table_info(installs)").all().catch(() => null);
    const existingCols = new Set((infoRes?.results || []).map((row) => String(row.name || "")));
    const installMigrations = [
      ["is_online", "ALTER TABLE installs ADD COLUMN is_online INTEGER NOT NULL DEFAULT 0"],
      ["online_since_ms", "ALTER TABLE installs ADD COLUMN online_since_ms INTEGER"],
      ["watcher_id", "ALTER TABLE installs ADD COLUMN watcher_id TEXT NOT NULL DEFAULT ''"],
      ["username", "ALTER TABLE installs ADD COLUMN username TEXT NOT NULL DEFAULT ''"],
      ["handle", "ALTER TABLE installs ADD COLUMN handle TEXT NOT NULL DEFAULT ''"],
      ["avatar_id", "ALTER TABLE installs ADD COLUMN avatar_id TEXT NOT NULL DEFAULT ''"],
      ["availability", "ALTER TABLE installs ADD COLUMN availability TEXT NOT NULL DEFAULT 'offline'"],
      ["media_label", "ALTER TABLE installs ADD COLUMN media_label TEXT NOT NULL DEFAULT ''"],
      ["custom_status", "ALTER TABLE installs ADD COLUMN custom_status TEXT NOT NULL DEFAULT ''"],
      ["friends_count", "ALTER TABLE installs ADD COLUMN friends_count INTEGER NOT NULL DEFAULT 0"],
      ["in_voice_now", "ALTER TABLE installs ADD COLUMN in_voice_now INTEGER NOT NULL DEFAULT 0"],
      ["last_ip_hash", "ALTER TABLE installs ADD COLUMN last_ip_hash TEXT NOT NULL DEFAULT ''"],
    ];
    for (const [col, stmt] of installMigrations) {
      if (existingCols.size === 0 || !existingCols.has(col)) {
        try {
          await db.prepare(stmt).run();
        } catch {}
      }
    }
    try {
      await db.prepare("CREATE INDEX IF NOT EXISTS idx_installs_online ON installs(is_online, last_heartbeat_ms)").run();
    } catch {}
    try {
      await db.prepare("CREATE INDEX IF NOT EXISTS idx_installs_watcher_id ON installs(watcher_id)").run();
    } catch {}
    try {
      await db.prepare("CREATE INDEX IF NOT EXISTS idx_installs_last_seen ON installs(last_seen_ms DESC)").run();
    } catch {}
  })();
  initializedDbs.set(db, promise);
  try {
    await promise;
  } catch (err) {
    initializedDbs.delete(db);
    throw err;
  }
}

export function formatUtcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function addUtcDays(dayStr, deltaDays) {
  const dt = new Date(`${dayStr}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function cleanProfileStr(raw, maxLen) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function cleanAvatarIdStr(raw) {
  const s = typeof raw === "string" ? raw.trim().slice(0, 48) : "";
  return s && isValidAvatarId(s) ? s : "";
}

function cleanAvailabilityStr(raw) {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return s === "online" || s === "idle" || s === "dnd" || s === "invisible" || s === "offline" ? s : "online";
}

function clampOsLabel(raw) {
  if (typeof raw !== "string") return "Windows";
  const clean = raw.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 32);
  if (!clean) return "Windows";
  if (/windows\s*11/i.test(clean)) return "Windows 11";
  if (/windows\s*10/i.test(clean)) return "Windows 10";
  if (/windows/i.test(clean)) return "Windows";
  if (/mac|darwin/i.test(clean)) return "macOS";
  if (/linux/i.test(clean)) return "Linux";
  return clean;
}

export function validateTelemetryPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Invalid payload object" };
  }
  if (TEXT_ENCODER.encode(JSON.stringify(raw)).length > MAX_PAYLOAD_BYTES) {
    return { ok: false, error: "Payload too large" };
  }
  if (raw.env === "dev") {
    return { ok: true, ignoreDev: true };
  }

  const installId = typeof raw.installId === "string" ? raw.installId.trim().toLowerCase() : "";
  const sessionId = typeof raw.sessionId === "string" ? raw.sessionId.trim().toLowerCase() : "";
  const appVersion = typeof raw.appVersion === "string" ? raw.appVersion.trim() : "";
  const activity = typeof raw.activity === "string" && VALID_ACTIVITIES.has(raw.activity) ? raw.activity : "idle";
  const roomSizeRaw = Number(raw.roomSize);
  const roomSize = Number.isFinite(roomSizeRaw) ? Math.max(0, Math.min(64, Math.floor(roomSizeRaw))) : 0;
  const voiceActive = Boolean(raw.voiceActive);
  const subtitlesActive = Boolean(raw.subtitlesActive);
  const osLabel = clampOsLabel(raw.os);
  const watcherIdRaw = typeof raw.watcherId === "string" ? raw.watcherId.trim().toLowerCase() : "";
  const watcherId = WATCHER_ID_RE.test(watcherIdRaw) ? watcherIdRaw : "";
  const username = cleanProfileStr(raw.username, 32);
  const avatarId = cleanAvatarIdStr(raw.avatarId);

  if (!UUID_RE.test(installId)) {
    return { ok: false, error: "Invalid installId" };
  }
  if (!SESSION_ID_RE.test(sessionId)) {
    return { ok: false, error: "Invalid sessionId" };
  }
  if (!VERSION_RE.test(appVersion) || appVersion.length > 32) {
    return { ok: false, error: "Invalid appVersion" };
  }

  return {
    ok: true,
    ignoreDev: false,
    data: {
      installId,
      watcherId,
      sessionId,
      appVersion,
      osLabel,
      username,
      avatarId,
      activity,
      roomSize: activity === "in_room" ? Math.max(1, roomSize) : 0,
      voiceActive,
      subtitlesActive,
    },
  };
}

function splitDurationByActivity(deltaSec, activity) {
  if (deltaSec <= 0) return { wp: 0, solo: 0, idle: 0 };
  if (activity === "in_room") return { wp: deltaSec, solo: 0, idle: 0 };
  if (activity === "solo") return { wp: 0, solo: deltaSec, idle: 0 };
  return { wp: 0, solo: 0, idle: deltaSec };
}

export async function recordTelemetryEvent(db, rawPayload, { country = "XX", isSessionEnd = false, nowMs = Date.now() } = {}) {
  const parsed = validateTelemetryPayload(rawPayload);
  if (!parsed.ok) {
    return { ok: false, status: 400, error: parsed.error };
  }
  if (parsed.ignoreDev) {
    return { ok: true, status: 200, ignored: "dev" };
  }

  await ensureAnalyticsSchema(db);
  const d = parsed.data;
  const targetInstallId = d.watcherId ? (await hashAnonWatcherId(d.watcherId)) || d.installId : d.installId;
  const safeCountry = typeof country === "string" && /^[A-Z]{2}$/i.test(country.trim()) ? country.trim().toUpperCase() : "XX";
  const dayUtc = formatUtcDay(nowMs);
  const dt = new Date(nowMs);
  const hourUtc = dt.getUTCHours();
  const weekdayUtc = dt.getUTCDay();

  const existingInstall = await db
    .prepare("SELECT install_id, is_online FROM installs WHERE install_id = ?")
    .bind(targetInstallId)
    .first();

  const existingSession = await db
    .prepare("SELECT session_id, last_heartbeat_ms FROM sessions WHERE session_id = ?")
    .bind(d.sessionId)
    .first();

  const dailyRow = await db
    .prepare("SELECT total_seconds FROM daily_install_activity WHERE day_utc = ? AND install_id = ?")
    .bind(dayUtc, targetInstallId)
    .first();

  const isBrandNewInstall = !existingInstall;
  const isNewSession = !existingSession;
  const trackedByPresence = Boolean(d.watcherId) && Number(existingInstall?.is_online || 0) === 1;

  let rawDeltaSec = 0;
  if (!isNewSession && !trackedByPresence) {
    const gapMs = nowMs - Number(existingSession.last_heartbeat_ms || nowMs);
    if (gapMs > 0 && gapMs <= SLEEP_GAP_MS) {
      rawDeltaSec = Math.min(Math.round(gapMs / 1000), HEARTBEAT_CAP_SEC);
    }
  }

  const existingDailySec = Number(dailyRow?.total_seconds || 0);
  const deltaSec = Math.max(0, Math.min(rawDeltaSec, DAILY_CAP_SEC - existingDailySec));
  const split = splitDurationByActivity(deltaSec, d.activity);
  const voiceInt = d.voiceActive ? 1 : 0;
  const subInt = d.subtitlesActive ? 1 : 0;
  const endedAtVal = isSessionEnd ? nowMs : null;

  const batch = [];

  if (isBrandNewInstall) {
    batch.push(
      db
        .prepare(
          `INSERT INTO installs (
            install_id, first_seen_ms, last_seen_ms, last_heartbeat_ms,
            app_version, os_label, country, last_activity, last_room_size,
            used_voice, used_subtitles, total_seconds, watch_party_seconds,
            solo_seconds, idle_seconds, session_count, is_online, online_since_ms,
            watcher_id, username, avatar_id, availability, in_voice_now
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          targetInstallId,
          nowMs,
          nowMs,
          nowMs,
          d.appVersion,
          d.osLabel,
          safeCountry,
          d.activity,
          d.roomSize,
          voiceInt,
          subInt,
          deltaSec,
          split.wp,
          split.solo,
          split.idle,
          isNewSession ? 1 : 0,
          isSessionEnd ? 0 : 1,
          isSessionEnd ? null : nowMs,
          d.watcherId,
          d.username,
          d.avatarId,
          isSessionEnd ? "offline" : "online",
          voiceInt && !isSessionEnd ? 1 : 0
        )
    );
  } else {
    batch.push(
      db
        .prepare(
          `UPDATE installs SET
            last_seen_ms = ?,
            last_heartbeat_ms = ?,
            app_version = ?,
            os_label = ?,
            country = CASE WHEN ? != 'XX' THEN ? ELSE country END,
            last_activity = ?,
            last_room_size = ?,
            used_voice = MAX(used_voice, ?),
            used_subtitles = MAX(used_subtitles, ?),
            total_seconds = total_seconds + ?,
            watch_party_seconds = watch_party_seconds + ?,
            solo_seconds = solo_seconds + ?,
            idle_seconds = idle_seconds + ?,
            session_count = session_count + ?,
            is_online = CASE WHEN ? = 1 THEN is_online ELSE ? END,
            watcher_id = CASE WHEN ? != '' THEN ? ELSE watcher_id END,
            username = CASE WHEN ? != '' THEN ? ELSE username END,
            avatar_id = CASE WHEN ? != '' THEN ? ELSE avatar_id END,
            in_voice_now = CASE WHEN ? = 1 THEN in_voice_now ELSE ? END
          WHERE install_id = ?`
        )
        .bind(
          nowMs,
          nowMs,
          d.appVersion,
          d.osLabel,
          safeCountry,
          safeCountry,
          d.activity,
          d.roomSize,
          voiceInt,
          subInt,
          deltaSec,
          split.wp,
          split.solo,
          split.idle,
          isNewSession && !trackedByPresence ? 1 : 0,
          d.watcherId ? 1 : 0,
          isSessionEnd ? 0 : 1,
          d.watcherId,
          d.watcherId,
          d.username,
          d.username,
          d.avatarId,
          d.avatarId,
          d.watcherId ? 1 : 0,
          voiceInt && !isSessionEnd ? 1 : 0,
          targetInstallId
        )
    );
  }

  if (!trackedByPresence && isNewSession) {
    batch.push(
      db
        .prepare(
          `INSERT INTO sessions (
            session_id, install_id, started_at_ms, last_heartbeat_ms, ended_at_ms,
            app_version, os_label, country, total_seconds, watch_party_seconds,
            solo_seconds, idle_seconds, max_room_size, used_voice, used_subtitles,
            day_utc, hour_utc
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          d.sessionId,
          targetInstallId,
          nowMs,
          nowMs,
          endedAtVal,
          d.appVersion,
          d.osLabel,
          safeCountry,
          deltaSec,
          split.wp,
          split.solo,
          split.idle,
          d.roomSize,
          voiceInt,
          subInt,
          dayUtc,
          hourUtc
        )
    );
  } else if (!trackedByPresence) {
    batch.push(
      db
        .prepare(
          `UPDATE sessions SET
            last_heartbeat_ms = ?,
            ended_at_ms = COALESCE(?, ended_at_ms),
            app_version = ?,
            os_label = ?,
            total_seconds = total_seconds + ?,
            watch_party_seconds = watch_party_seconds + ?,
            solo_seconds = solo_seconds + ?,
            idle_seconds = idle_seconds + ?,
            max_room_size = MAX(max_room_size, ?),
            used_voice = MAX(used_voice, ?),
            used_subtitles = MAX(used_subtitles, ?)
          WHERE session_id = ?`
        )
        .bind(
          nowMs,
          endedAtVal,
          d.appVersion,
          d.osLabel,
          deltaSec,
          split.wp,
          split.solo,
          split.idle,
          d.roomSize,
          voiceInt,
          subInt,
          d.sessionId
        )
    );
  } else {
    batch.push(
      db
        .prepare(
          `UPDATE sessions SET
            app_version = CASE WHEN ? != '0.4.x' THEN ? ELSE app_version END,
            os_label = ?,
            country = CASE WHEN ? != 'XX' THEN ? ELSE country END,
            used_voice = MAX(used_voice, ?),
            used_subtitles = MAX(used_subtitles, ?)
          WHERE install_id = ? AND ended_at_ms IS NULL`
        )
        .bind(
          d.appVersion,
          d.appVersion,
          d.osLabel,
          safeCountry,
          safeCountry,
          voiceInt,
          subInt,
          targetInstallId
        )
    );
  }

  batch.push(
    db
      .prepare(
        `INSERT INTO daily_install_activity (
          day_utc, install_id, is_new, total_seconds, watch_party_seconds,
          solo_seconds, idle_seconds, used_voice, used_subtitles
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(day_utc, install_id) DO UPDATE SET
          is_new = MAX(daily_install_activity.is_new, excluded.is_new),
          total_seconds = daily_install_activity.total_seconds + excluded.total_seconds,
          watch_party_seconds = daily_install_activity.watch_party_seconds + excluded.watch_party_seconds,
          solo_seconds = daily_install_activity.solo_seconds + excluded.solo_seconds,
          idle_seconds = daily_install_activity.idle_seconds + excluded.idle_seconds,
          used_voice = MAX(daily_install_activity.used_voice, excluded.used_voice),
          used_subtitles = MAX(daily_install_activity.used_subtitles, excluded.used_subtitles)`
      )
      .bind(
        dayUtc,
        targetInstallId,
        isBrandNewInstall ? 1 : 0,
        deltaSec,
        split.wp,
        split.solo,
        split.idle,
        voiceInt,
        subInt
      )
  );

  if (!isSessionEnd) {
    batch.push(
      db
        .prepare(
          `INSERT INTO hourly_activity (day_utc, hour_utc, weekday_utc, heartbeats, watch_party_beats)
          VALUES (?, ?, ?, 1, ?)
          ON CONFLICT(day_utc, hour_utc) DO UPDATE SET
            heartbeats = hourly_activity.heartbeats + 1,
            watch_party_beats = hourly_activity.watch_party_beats + excluded.watch_party_beats`
        )
        .bind(dayUtc, hourUtc, weekdayUtc, d.activity === "in_room" ? 1 : 0)
    );
  }

  // Opportunistic rolling cleanup of raw sessions > 90 days (keeps daily aggregates forever)
  if (!isSessionEnd && Math.random() < 0.01) {
    const cutoffMs = nowMs - SESSION_RETENTION_DAYS * 86_400_000;
    batch.push(db.prepare("DELETE FROM sessions WHERE last_heartbeat_ms < ?").bind(cutoffMs));
  }

  await db.batch(batch);
  return { ok: true, status: 200, creditedSeconds: deltaSec };
}

export async function recordPresenceLifecycle(
  db,
  {
    watcherId,
    event,
    prevActivity = "idle",
    inRoom = false,
    hasMedia = false,
    country = "XX",
    onlineSinceMs = 0,
    elapsedSec = 0,
    username = "",
    avatarId = "",
    handle = "",
    availability = "online",
    mediaLabel = "",
    customStatus = "",
    friendsCount = null,
    ipHash = "",
    nowMs = Date.now(),
  } = {}
) {
  if (!db) return { ok: false };
  const cleanWatcherId = typeof watcherId === "string" ? watcherId.trim().toLowerCase() : "";
  const anonId = await hashAnonWatcherId(cleanWatcherId);
  if (!anonId) return { ok: false };

  await ensureAnalyticsSchema(db);
  const safeCountry = typeof country === "string" && /^[A-Z]{2}$/i.test(country.trim()) ? country.trim().toUpperCase() : "XX";
  const nextActivity = inRoom ? "in_room" : hasMedia ? "solo" : "idle";
  const isOnline = event === "disconnect" ? 0 : 1;
  const cleanUsername = cleanProfileStr(username, 32);
  const cleanAvatar = cleanAvatarIdStr(avatarId);
  const cleanHandle = cleanProfileStr(handle, 40);
  const cleanAvail = isOnline ? cleanAvailabilityStr(availability) : "offline";
  const cleanMedia = isOnline ? cleanProfileStr(mediaLabel, 80) : "";
  const cleanCustomStatus = isOnline ? cleanProfileStr(customStatus, 64) : "";
  const safeFriendsCount = Number.isFinite(Number(friendsCount)) && Number(friendsCount) >= 0 ? Math.floor(Number(friendsCount)) : -1;
  const cleanIpHash = typeof ipHash === "string" && /^[0-9a-f]{16}$/i.test(ipHash.trim()) ? ipHash.trim().toLowerCase() : "";
  const sessionStartMs = Number(onlineSinceMs) > 0 ? Number(onlineSinceMs) : nowMs;
  const sessionId = `ps_${anonId.slice(2, 18)}_${Math.floor(sessionStartMs / 1000)}`;
  const dayUtc = formatUtcDay(nowMs);
  const dt = new Date(nowMs);
  const hourUtc = dt.getUTCHours();
  const weekdayUtc = dt.getUTCDay();

  const [existingInstall, existingSession, dailyRow] = await Promise.all([
    db.prepare("SELECT install_id FROM installs WHERE install_id = ?").bind(anonId).first(),
    db.prepare("SELECT session_id FROM sessions WHERE session_id = ?").bind(sessionId).first(),
    db
      .prepare("SELECT total_seconds FROM daily_install_activity WHERE day_utc = ? AND install_id = ?")
      .bind(dayUtc, anonId)
      .first(),
  ]);

  // RoomDO credits exact watch_party_seconds with real room size/voice/version.
  // Skip crediting elapsed time when prevActivity === 'in_room' to prevent double-counting.
  const rawDeltaSec =
    prevActivity === "in_room" ? 0 : Math.max(0, Math.min(Math.round(Number(elapsedSec) || 0), 4 * 3600));
  const existingDailySec = Number(dailyRow?.total_seconds || 0);
  const deltaSec = Math.max(0, Math.min(rawDeltaSec, DAILY_CAP_SEC - existingDailySec));
  const split = splitDurationByActivity(deltaSec, VALID_ACTIVITIES.has(prevActivity) ? prevActivity : "idle");
  const isBrandNewInstall = !existingInstall;
  const isNewSession = !existingSession;
  const endedAtVal = event === "disconnect" ? nowMs : null;

  const batch = [];
  if (isBrandNewInstall) {
    batch.push(
      db
        .prepare(
          `INSERT INTO installs (
            install_id, first_seen_ms, last_seen_ms, last_heartbeat_ms,
            app_version, os_label, country, last_activity, last_room_size,
            used_voice, used_subtitles, total_seconds, watch_party_seconds,
            solo_seconds, idle_seconds, session_count, is_online, online_since_ms,
            watcher_id, username, handle, avatar_id, availability, media_label, custom_status, friends_count, last_ip_hash
          ) VALUES (?, ?, ?, ?, '0.4.x', 'Windows', ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          anonId,
          nowMs,
          nowMs,
          nowMs,
          safeCountry,
          nextActivity,
          inRoom ? 1 : 0,
          deltaSec,
          split.wp,
          split.solo,
          split.idle,
          1,
          isOnline,
          isOnline ? sessionStartMs : null,
          cleanWatcherId,
          cleanUsername,
          cleanHandle,
          cleanAvatar,
          cleanAvail,
          cleanMedia,
          cleanCustomStatus,
          Math.max(0, safeFriendsCount),
          cleanIpHash
        )
    );
  } else {
    batch.push(
      db
        .prepare(
          `UPDATE installs SET
            last_seen_ms = ?,
            last_heartbeat_ms = ?,
            country = CASE WHEN ? != 'XX' THEN ? ELSE country END,
            last_activity = ?,
            last_room_size = CASE WHEN ? = 1 THEN MAX(1, last_room_size) ELSE 0 END,
            total_seconds = total_seconds + ?,
            watch_party_seconds = watch_party_seconds + ?,
            solo_seconds = solo_seconds + ?,
            idle_seconds = idle_seconds + ?,
            session_count = session_count + ?,
            is_online = ?,
            online_since_ms = ?,
            watcher_id = CASE WHEN ? != '' THEN ? ELSE watcher_id END,
            username = CASE WHEN ? != '' THEN ? ELSE username END,
            handle = CASE WHEN ? != '' THEN ? ELSE handle END,
            avatar_id = CASE WHEN ? != '' THEN ? ELSE avatar_id END,
            availability = ?,
            media_label = ?,
            custom_status = ?,
            friends_count = CASE WHEN ? >= 0 THEN ? ELSE friends_count END,
            in_voice_now = CASE WHEN ? = 0 THEN 0 ELSE in_voice_now END,
            last_ip_hash = CASE WHEN ? != '' THEN ? ELSE last_ip_hash END
          WHERE install_id = ?`
        )
        .bind(
          nowMs,
          nowMs,
          safeCountry,
          safeCountry,
          nextActivity,
          inRoom ? 1 : 0,
          deltaSec,
          split.wp,
          split.solo,
          split.idle,
          event === "connect" && isNewSession ? 1 : 0,
          isOnline,
          isOnline ? sessionStartMs : null,
          cleanWatcherId,
          cleanWatcherId,
          cleanUsername,
          cleanUsername,
          cleanHandle,
          cleanHandle,
          cleanAvatar,
          cleanAvatar,
          cleanAvail,
          cleanMedia,
          cleanCustomStatus,
          safeFriendsCount,
          safeFriendsCount,
          isOnline,
          cleanIpHash,
          cleanIpHash,
          anonId
        )
    );
  }

  if (isNewSession) {
    batch.push(
      db
        .prepare(
          `INSERT INTO sessions (
            session_id, install_id, started_at_ms, last_heartbeat_ms, ended_at_ms,
            app_version, os_label, country, total_seconds, watch_party_seconds,
            solo_seconds, idle_seconds, max_room_size, used_voice, used_subtitles,
            day_utc, hour_utc
          ) VALUES (?, ?, ?, ?, ?, '0.4.x', 'Windows', ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`
        )
        .bind(
          sessionId,
          anonId,
          sessionStartMs,
          nowMs,
          endedAtVal,
          safeCountry,
          deltaSec,
          split.wp,
          split.solo,
          split.idle,
          inRoom ? 1 : 0,
          dayUtc,
          hourUtc
        )
    );
  } else {
    batch.push(
      db
        .prepare(
          `UPDATE sessions SET
            last_heartbeat_ms = ?,
            ended_at_ms = COALESCE(?, ended_at_ms),
            total_seconds = total_seconds + ?,
            watch_party_seconds = watch_party_seconds + ?,
            solo_seconds = solo_seconds + ?,
            idle_seconds = idle_seconds + ?,
            max_room_size = MAX(max_room_size, ?)
          WHERE session_id = ?`
        )
        .bind(nowMs, endedAtVal, deltaSec, split.wp, split.solo, split.idle, inRoom ? 1 : 0, sessionId)
    );
  }

  batch.push(
    db
      .prepare(
        `INSERT INTO daily_install_activity (
          day_utc, install_id, is_new, total_seconds, watch_party_seconds,
          solo_seconds, idle_seconds, used_voice, used_subtitles
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)
        ON CONFLICT(day_utc, install_id) DO UPDATE SET
          is_new = MAX(daily_install_activity.is_new, excluded.is_new),
          total_seconds = daily_install_activity.total_seconds + excluded.total_seconds,
          watch_party_seconds = daily_install_activity.watch_party_seconds + excluded.watch_party_seconds,
          solo_seconds = daily_install_activity.solo_seconds + excluded.solo_seconds,
          idle_seconds = daily_install_activity.idle_seconds + excluded.idle_seconds`
      )
      .bind(dayUtc, anonId, isBrandNewInstall ? 1 : 0, deltaSec, split.wp, split.solo, split.idle)
  );

  if (event !== "disconnect") {
    batch.push(
      db
        .prepare(
          `INSERT INTO hourly_activity (day_utc, hour_utc, weekday_utc, heartbeats, watch_party_beats)
          VALUES (?, ?, ?, 1, ?)
          ON CONFLICT(day_utc, hour_utc) DO UPDATE SET
            heartbeats = hourly_activity.heartbeats + 1,
            watch_party_beats = hourly_activity.watch_party_beats + excluded.watch_party_beats`
        )
        .bind(dayUtc, hourUtc, weekdayUtc, inRoom ? 1 : 0)
    );
  }

  await db.batch(batch);
  return { ok: true, creditedSeconds: deltaSec };
}

export async function recordRoomSnapshot(
  db,
  { roomName, participantCount, voiceCount = 0, nowMs = Date.now() } = {}
) {
  if (!db || typeof roomName !== "string" || !roomName.trim()) return { ok: false };
  await ensureAnalyticsSchema(db);
  const roomHash = (await sha256Hex(`epilod-anon-room-v1:${roomName.trim()}`)).slice(0, 24);
  const count = Math.max(0, Math.floor(Number(participantCount) || 0));
  const voice = Math.max(0, Math.min(count, Math.floor(Number(voiceCount) || 0)));

  if (count <= 0) {
    await db.prepare("DELETE FROM live_rooms WHERE room_hash = ?").bind(roomHash).run();
    return { ok: true, count: 0 };
  }

  await db.batch([
    db
      .prepare(
        `INSERT INTO live_rooms (room_hash, participant_count, voice_count, updated_at_ms)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(room_hash) DO UPDATE SET
          participant_count = excluded.participant_count,
          voice_count = excluded.voice_count,
          updated_at_ms = excluded.updated_at_ms`
      )
      .bind(roomHash, count, voice, nowMs),
    db.prepare("DELETE FROM live_rooms WHERE updated_at_ms < ?").bind(nowMs - 10 * 60_000),
  ]);
  return { ok: true, count };
}

export async function recordRoomActivityBatch(
  db,
  { roomName, peers = [], voiceCount = 0, activeCount = null, nowMs = Date.now() } = {}
) {
  if (!db || typeof roomName !== "string" || !roomName.trim()) return { ok: false };
  await ensureAnalyticsSchema(db);
  const cleanRoom = roomName.trim();
  const liveParticipantCount =
    activeCount !== null
      ? Math.max(0, Math.floor(Number(activeCount) || 0))
      : Array.isArray(peers)
        ? peers.filter((p) => !p?.ended).length
        : 0;

  await recordRoomSnapshot(db, {
    roomName: cleanRoom,
    participantCount: liveParticipantCount,
    voiceCount,
    nowMs,
  });

  if (!Array.isArray(peers) || peers.length === 0) {
    return { ok: true, count: liveParticipantCount };
  }

  const dayUtc = formatUtcDay(nowMs);
  const dt = new Date(nowMs);
  const hourUtc = dt.getUTCHours();
  const weekdayUtc = dt.getUTCDay();
  const roomSizeForMax = Math.max(liveParticipantCount, peers.length);

  for (const peer of peers) {
    if (!peer || typeof peer !== "object") continue;
    const rawWatcher = typeof peer.watcherId === "string" ? peer.watcherId.trim().toLowerCase() : "";
    const fallbackId = peer.peerKey
      ? `r_${(await sha256Hex(`epilod-anon-room-peer-v1:${String(peer.peerKey)}`)).slice(0, 30)}`
      : "";
    let resolvedWatcherId = WATCHER_ID_RE.test(rawWatcher) ? rawWatcher : "";
    let watcherAnonId = resolvedWatcherId ? await hashAnonWatcherId(resolvedWatcherId) : "";
    const peerUsername = cleanProfileStr(peer.username, 32);
    const peerAvatarId = cleanAvatarIdStr(peer.avatarId);

    // When RoomDO flushes a peer before ~EP2:WT arrives, attribute it to a matching registered account
    if (!resolvedWatcherId && peerUsername) {
      const lowerName = peerUsername.toLowerCase();
      if (lowerName !== "viewer" && lowerName !== "room guest") {
        const candidates = await db
          .prepare(
            `SELECT install_id, watcher_id, avatar_id, total_seconds
             FROM installs
             WHERE watcher_id != '' AND LOWER(username) = LOWER(?)
             ORDER BY is_online DESC, total_seconds DESC, last_seen_ms DESC
             LIMIT 5`
          )
          .bind(peerUsername)
          .all();
        const rows = candidates?.results || [];
        let matched = null;
        if (rows.length > 0) {
          if (peerAvatarId) {
            matched = rows.find((r) => String(r.avatar_id || "").trim() === peerAvatarId) || null;
          }
          if (!matched) {
            const distinctWatchers = new Set(rows.map((r) => String(r.watcher_id || "")).filter(Boolean));
            const activeRows = rows.filter((r) => Number(r.total_seconds || 0) > 0);
            if (distinctWatchers.size === 1) {
              matched = rows[0];
            } else if (activeRows.length === 1) {
              matched = activeRows[0];
            }
          }
        }
        if (matched) {
          resolvedWatcherId = String(matched.watcher_id || "");
          watcherAnonId = String(matched.install_id || "");
        }
      }
    }

    const installId = watcherAnonId || fallbackId;
    if (!installId) continue;

    // Merge temporary r_<peerKey> identity into w_<watcherId> once ~EP2:WT arrives
    if (watcherAnonId && fallbackId && watcherAnonId !== fallbackId) {
      const ghost = await db.prepare("SELECT * FROM installs WHERE install_id = ?").bind(fallbackId).first();
      if (ghost) {
        const ghostDailyRows = await db
          .prepare("SELECT * FROM daily_install_activity WHERE install_id = ?")
          .bind(fallbackId)
          .all();
        const targetExisting = await db
          .prepare("SELECT install_id FROM installs WHERE install_id = ?")
          .bind(installId)
          .first();
        const ghostVer = String(ghost.app_version || "0.4.x");
        const ghostCountry = String(ghost.country || "XX");
        const ghostTotal = Number(ghost.total_seconds || 0);
        const ghostWp = Number(ghost.watch_party_seconds || 0);
        const ghostSolo = Number(ghost.solo_seconds || 0);
        const ghostIdle = Number(ghost.idle_seconds || 0);
        const ghostFirst = Number(ghost.first_seen_ms || nowMs);
        const ghostVoice = Number(ghost.used_voice || 0);
        const ghostSub = Number(ghost.used_subtitles || 0);
        const ghostSessCnt = Number(ghost.session_count || 0);
        const mergeBatch = [];

        if (targetExisting) {
          mergeBatch.push(
            db
              .prepare(
                `UPDATE installs SET
                  first_seen_ms = MIN(first_seen_ms, ?),
                  app_version = CASE WHEN app_version = '0.4.x' AND ? != '0.4.x' THEN ? ELSE app_version END,
                  country = CASE WHEN country = 'XX' AND ? != 'XX' THEN ? ELSE country END,
                  watcher_id = CASE WHEN watcher_id = '' AND ? != '' THEN ? ELSE watcher_id END,
                  username = CASE WHEN username = '' AND ? != '' THEN ? ELSE username END,
                  handle = CASE WHEN handle = '' AND ? != '' THEN ? ELSE handle END,
                  avatar_id = CASE WHEN avatar_id = '' AND ? != '' THEN ? ELSE avatar_id END,
                  used_voice = MAX(used_voice, ?),
                  used_subtitles = MAX(used_subtitles, ?),
                  total_seconds = total_seconds + ?,
                  watch_party_seconds = watch_party_seconds + ?,
                  solo_seconds = solo_seconds + ?,
                  idle_seconds = idle_seconds + ?,
                  session_count = MAX(session_count, ?)
                WHERE install_id = ?`
              )
              .bind(
                ghostFirst,
                ghostVer,
                ghostVer,
                ghostCountry,
                ghostCountry,
                String(ghost.watcher_id || ""),
                String(ghost.watcher_id || ""),
                String(ghost.username || ""),
                String(ghost.username || ""),
                String(ghost.handle || ""),
                String(ghost.handle || ""),
                String(ghost.avatar_id || ""),
                String(ghost.avatar_id || ""),
                ghostVoice,
                ghostSub,
                ghostTotal,
                ghostWp,
                ghostSolo,
                ghostIdle,
                ghostSessCnt,
                installId
              )
          );
        } else {
          mergeBatch.push(
            db
              .prepare(
                `INSERT INTO installs (
                  install_id, first_seen_ms, last_seen_ms, last_heartbeat_ms,
                  app_version, os_label, country, last_activity, last_room_size,
                  used_voice, used_subtitles, total_seconds, watch_party_seconds,
                  solo_seconds, idle_seconds, session_count, is_online, online_since_ms,
                  watcher_id, username, handle, avatar_id, availability, media_label, custom_status, friends_count, in_voice_now
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(
                installId,
                ghostFirst,
                Number(ghost.last_seen_ms || nowMs),
                Number(ghost.last_heartbeat_ms || nowMs),
                ghostVer,
                String(ghost.os_label || "Windows"),
                ghostCountry,
                String(ghost.last_activity || "in_room"),
                Number(ghost.last_room_size || 0),
                ghostVoice,
                ghostSub,
                ghostTotal,
                ghostWp,
                ghostSolo,
                ghostIdle,
                ghostSessCnt,
                Number(ghost.is_online || 0),
                ghost.online_since_ms ?? null,
                resolvedWatcherId || String(ghost.watcher_id || ""),
                String(ghost.username || ""),
                String(ghost.handle || ""),
                String(ghost.avatar_id || ""),
                String(ghost.availability || "online"),
                String(ghost.media_label || ""),
                String(ghost.custom_status || ""),
                Number(ghost.friends_count || 0),
                Number(ghost.in_voice_now || 0)
              )
          );
        }

        mergeBatch.push(
          db.prepare("UPDATE sessions SET install_id = ? WHERE install_id = ?").bind(installId, fallbackId)
        );
        for (const gd of ghostDailyRows.results || []) {
          mergeBatch.push(
            db
              .prepare(
                `INSERT INTO daily_install_activity (
                  day_utc, install_id, is_new, total_seconds, watch_party_seconds,
                  solo_seconds, idle_seconds, used_voice, used_subtitles
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(day_utc, install_id) DO UPDATE SET
                  is_new = MAX(daily_install_activity.is_new, excluded.is_new),
                  total_seconds = daily_install_activity.total_seconds + excluded.total_seconds,
                  watch_party_seconds = daily_install_activity.watch_party_seconds + excluded.watch_party_seconds,
                  solo_seconds = daily_install_activity.solo_seconds + excluded.solo_seconds,
                  idle_seconds = daily_install_activity.idle_seconds + excluded.idle_seconds,
                  used_voice = MAX(daily_install_activity.used_voice, excluded.used_voice),
                  used_subtitles = MAX(daily_install_activity.used_subtitles, excluded.used_subtitles)`
              )
              .bind(
                String(gd.day_utc),
                installId,
                Number(gd.is_new || 0),
                Number(gd.total_seconds || 0),
                Number(gd.watch_party_seconds || 0),
                Number(gd.solo_seconds || 0),
                Number(gd.idle_seconds || 0),
                Number(gd.used_voice || 0),
                Number(gd.used_subtitles || 0)
              )
          );
        }
        mergeBatch.push(db.prepare("DELETE FROM daily_install_activity WHERE install_id = ?").bind(fallbackId));
        mergeBatch.push(db.prepare("DELETE FROM installs WHERE install_id = ?").bind(fallbackId));
        await db.batch(mergeBatch);
      }
    }

    const safeCountry =
      typeof peer.country === "string" && /^[A-Z]{2}$/i.test(peer.country.trim())
        ? peer.country.trim().toUpperCase()
        : "XX";
    const rawVer = typeof peer.clientVersion === "string" ? peer.clientVersion.trim() : "";
    const appVersion = VERSION_RE.test(rawVer) && rawVer.length <= 32 ? rawVer : "0.4.x";
    const startedAtMs = Number(peer.joinedAtMs) > 0 ? Number(peer.joinedAtMs) : nowMs;
    const sessSeed = String(peer.sessionKey || startedAtMs || dayUtc);
    const stableActor = peer.peerKey ? String(peer.peerKey) : installId;
    const primarySessionId =
      "rs_" + (await sha256Hex(`epilod-room-sess-v1:${cleanRoom}:${stableActor}:${sessSeed}`)).slice(0, 28);
    const legacyInstallSessionId =
      "rs_" + (await sha256Hex(`epilod-room-sess-v1:${cleanRoom}:${installId}:${sessSeed}`)).slice(0, 28);
    const legacyFallbackSessionId = fallbackId
      ? "rs_" + (await sha256Hex(`epilod-room-sess-v1:${cleanRoom}:${fallbackId}:${sessSeed}`)).slice(0, 28)
      : primarySessionId;
    const sessionDayUtc = formatUtcDay(startedAtMs);
    const sessionHourUtc = new Date(startedAtMs).getUTCHours();

    const [existingInstall, existingSession, dailyRow] = await Promise.all([
      db.prepare("SELECT install_id FROM installs WHERE install_id = ?").bind(installId).first(),
      db
        .prepare("SELECT session_id FROM sessions WHERE session_id IN (?, ?, ?) LIMIT 1")
        .bind(primarySessionId, legacyInstallSessionId, legacyFallbackSessionId)
        .first(),
      db
        .prepare("SELECT total_seconds FROM daily_install_activity WHERE day_utc = ? AND install_id = ?")
        .bind(dayUtc, installId)
        .first(),
    ]);
    const sessionId = existingSession ? String(existingSession.session_id) : primarySessionId;

    const rawDeltaSec = Math.max(0, Math.min(Math.round(Number(peer.elapsedSec) || 0), 4 * 3600));
    const existingDailySec = Number(dailyRow?.total_seconds || 0);
    const deltaSec = Math.max(0, Math.min(rawDeltaSec, DAILY_CAP_SEC - existingDailySec));
    const voiceInt = peer.inVoice ? 1 : 0;
    const ended = Boolean(peer.ended);
    const isOnline = ended ? 0 : 1;
    const isBrandNewInstall = !existingInstall;
    const isNewSession = !existingSession;
    const endedAtVal = ended ? nowMs : null;
    const peerWatcherId = resolvedWatcherId;
    const peerMediaLabel = !ended ? cleanProfileStr(peer.mediaLabel, 80) : "";

    const peerBatch = [];
    if (isBrandNewInstall) {
      peerBatch.push(
        db
          .prepare(
            `INSERT INTO installs (
              install_id, first_seen_ms, last_seen_ms, last_heartbeat_ms,
              app_version, os_label, country, last_activity, last_room_size,
              used_voice, used_subtitles, total_seconds, watch_party_seconds,
              solo_seconds, idle_seconds, session_count, is_online, online_since_ms,
              watcher_id, username, avatar_id, availability, media_label, in_voice_now
            ) VALUES (?, ?, ?, ?, ?, 'Windows', ?, ?, ?, ?, 0, ?, ?, 0, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            installId,
            nowMs,
            nowMs,
            nowMs,
            appVersion,
            safeCountry,
            ended ? "idle" : "in_room",
            ended ? 0 : roomSizeForMax,
            voiceInt,
            deltaSec,
            deltaSec,
            isOnline,
            isOnline ? startedAtMs : null,
            peerWatcherId,
            peerUsername,
            peerAvatarId,
            isOnline ? "online" : "offline",
            peerMediaLabel,
            voiceInt && !ended ? 1 : 0
          )
      );
    } else if (!ended) {
      peerBatch.push(
        db
          .prepare(
            `UPDATE installs SET
              last_seen_ms = ?,
              last_heartbeat_ms = ?,
              app_version = CASE WHEN ? != '0.4.x' THEN ? ELSE app_version END,
              country = CASE WHEN ? != 'XX' THEN ? ELSE country END,
              last_activity = 'in_room',
              last_room_size = ?,
              used_voice = MAX(used_voice, ?),
              total_seconds = total_seconds + ?,
              watch_party_seconds = watch_party_seconds + ?,
              session_count = session_count + ?,
              is_online = 1,
              online_since_ms = COALESCE(online_since_ms, ?),
              watcher_id = CASE WHEN ? != '' THEN ? ELSE watcher_id END,
              username = CASE WHEN ? != '' THEN ? ELSE username END,
              avatar_id = CASE WHEN ? != '' THEN ? ELSE avatar_id END,
              availability = CASE WHEN availability = 'offline' THEN 'online' ELSE availability END,
              media_label = CASE WHEN ? != '' THEN ? ELSE media_label END,
              in_voice_now = ?
            WHERE install_id = ?`
          )
          .bind(
            nowMs,
            nowMs,
            appVersion,
            appVersion,
            safeCountry,
            safeCountry,
            roomSizeForMax,
            voiceInt,
            deltaSec,
            deltaSec,
            isNewSession ? 1 : 0,
            startedAtMs,
            peerWatcherId,
            peerWatcherId,
            peerUsername,
            peerUsername,
            peerAvatarId,
            peerAvatarId,
            peerMediaLabel,
            peerMediaLabel,
            voiceInt,
            installId
          )
      );
    } else if (installId.startsWith("w_")) {
      const priorPresenceCutoff = startedAtMs - 1000;
      peerBatch.push(
        db
          .prepare(
            `UPDATE installs SET
              last_seen_ms = ?,
              last_heartbeat_ms = ?,
              app_version = CASE WHEN ? != '0.4.x' THEN ? ELSE app_version END,
              country = CASE WHEN ? != 'XX' THEN ? ELSE country END,
              last_activity = CASE WHEN last_activity = 'in_room' THEN 'idle' ELSE last_activity END,
              last_room_size = 0,
              used_voice = MAX(used_voice, ?),
              total_seconds = total_seconds + ?,
              watch_party_seconds = watch_party_seconds + ?,
              session_count = session_count + ?,
              is_online = CASE WHEN online_since_ms IS NOT NULL AND online_since_ms < ? THEN is_online ELSE 0 END,
              online_since_ms = CASE WHEN online_since_ms IS NOT NULL AND online_since_ms < ? THEN online_since_ms ELSE NULL END,
              watcher_id = CASE WHEN ? != '' THEN ? ELSE watcher_id END,
              username = CASE WHEN ? != '' THEN ? ELSE username END,
              avatar_id = CASE WHEN ? != '' THEN ? ELSE avatar_id END,
              in_voice_now = 0
            WHERE install_id = ?`
          )
          .bind(
            nowMs,
            nowMs,
            appVersion,
            appVersion,
            safeCountry,
            safeCountry,
            voiceInt,
            deltaSec,
            deltaSec,
            isNewSession ? 1 : 0,
            priorPresenceCutoff,
            priorPresenceCutoff,
            peerWatcherId,
            peerWatcherId,
            peerUsername,
            peerUsername,
            peerAvatarId,
            peerAvatarId,
            installId
          )
      );
    } else {
      peerBatch.push(
        db
          .prepare(
            `UPDATE installs SET
              last_seen_ms = ?,
              last_heartbeat_ms = ?,
              app_version = CASE WHEN ? != '0.4.x' THEN ? ELSE app_version END,
              country = CASE WHEN ? != 'XX' THEN ? ELSE country END,
              last_activity = 'idle',
              last_room_size = 0,
              used_voice = MAX(used_voice, ?),
              total_seconds = total_seconds + ?,
              watch_party_seconds = watch_party_seconds + ?,
              session_count = session_count + ?,
              is_online = 0,
              online_since_ms = NULL,
              username = CASE WHEN ? != '' THEN ? ELSE username END,
              avatar_id = CASE WHEN ? != '' THEN ? ELSE avatar_id END,
              availability = 'offline',
              media_label = '',
              in_voice_now = 0
            WHERE install_id = ?`
          )
          .bind(
            nowMs,
            nowMs,
            appVersion,
            appVersion,
            safeCountry,
            safeCountry,
            voiceInt,
            deltaSec,
            deltaSec,
            isNewSession ? 1 : 0,
            peerUsername,
            peerUsername,
            peerAvatarId,
            peerAvatarId,
            installId
          )
      );
    }

    if (isNewSession) {
      peerBatch.push(
        db
          .prepare(
            `INSERT INTO sessions (
              session_id, install_id, started_at_ms, last_heartbeat_ms, ended_at_ms,
              app_version, os_label, country, total_seconds, watch_party_seconds,
              solo_seconds, idle_seconds, max_room_size, used_voice, used_subtitles,
              day_utc, hour_utc
            ) VALUES (?, ?, ?, ?, ?, ?, 'Windows', ?, ?, ?, 0, 0, ?, ?, 0, ?, ?)`
          )
          .bind(
            sessionId,
            installId,
            startedAtMs,
            nowMs,
            endedAtVal,
            appVersion,
            safeCountry,
            deltaSec,
            deltaSec,
            roomSizeForMax,
            voiceInt,
            sessionDayUtc,
            sessionHourUtc
          )
      );
    } else {
      peerBatch.push(
        db
          .prepare(
            `UPDATE sessions SET
              install_id = ?,
              last_heartbeat_ms = ?,
              ended_at_ms = COALESCE(?, ended_at_ms),
              app_version = CASE WHEN ? != '0.4.x' THEN ? ELSE app_version END,
              country = CASE WHEN ? != 'XX' THEN ? ELSE country END,
              total_seconds = total_seconds + ?,
              watch_party_seconds = watch_party_seconds + ?,
              max_room_size = MAX(max_room_size, ?),
              used_voice = MAX(used_voice, ?)
            WHERE session_id = ?`
          )
          .bind(
            installId,
            nowMs,
            endedAtVal,
            appVersion,
            appVersion,
            safeCountry,
            safeCountry,
            deltaSec,
            deltaSec,
            roomSizeForMax,
            voiceInt,
            sessionId
          )
      );
    }

    peerBatch.push(
      db
        .prepare(
          `INSERT INTO daily_install_activity (
            day_utc, install_id, is_new, total_seconds, watch_party_seconds,
            solo_seconds, idle_seconds, used_voice, used_subtitles
          ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, 0)
          ON CONFLICT(day_utc, install_id) DO UPDATE SET
            is_new = MAX(daily_install_activity.is_new, excluded.is_new),
            total_seconds = daily_install_activity.total_seconds + excluded.total_seconds,
            watch_party_seconds = daily_install_activity.watch_party_seconds + excluded.watch_party_seconds,
            used_voice = MAX(daily_install_activity.used_voice, excluded.used_voice)`
        )
        .bind(dayUtc, installId, isBrandNewInstall ? 1 : 0, deltaSec, deltaSec, voiceInt)
    );

    if (isNewSession || deltaSec >= 30) {
      peerBatch.push(
        db
          .prepare(
            `INSERT INTO hourly_activity (day_utc, hour_utc, weekday_utc, heartbeats, watch_party_beats)
            VALUES (?, ?, ?, 1, 1)
            ON CONFLICT(day_utc, hour_utc) DO UPDATE SET
              heartbeats = hourly_activity.heartbeats + 1,
              watch_party_beats = hourly_activity.watch_party_beats + 1`
          )
          .bind(dayUtc, hourUtc, weekdayUtc)
      );
    }

    await db.batch(peerBatch);
  }

  return { ok: true, count: liveParticipantCount };
}

export function classifyReleaseAsset(name) {
  const low = String(name || "").toLowerCase();
  if (low.endsWith(".json") || low.endsWith(".sig") || low.endsWith(".sha256") || low.includes("manifest")) {
    return "manifest";
  }
  if (low.includes("coreupdate") || low.includes("patch") || low.endsWith(".epilod-patch")) {
    return "patch";
  }
  if (low.endsWith(".exe") || low.endsWith(".msi") || low.includes("setup") || low.includes("installer")) {
    return "installer";
  }
  return "other";
}

export async function getGitHubReleaseStats(db, env, { forceRefresh = false, nowMs = Date.now() } = {}) {
  await ensureAnalyticsSchema(db);
  const cacheKey = "releases_v3";
  const cachedRow = await db
    .prepare("SELECT payload_json, fetched_at_ms FROM github_cache WHERE cache_key = ?")
    .bind(cacheKey)
    .first();

  if (!forceRefresh && cachedRow && nowMs - Number(cachedRow.fetched_at_ms || 0) < GITHUB_CACHE_TTL_MS) {
    try {
      const parsed = JSON.parse(String(cachedRow.payload_json));
      return {
        ...parsed,
        cachedAtMs: Number(cachedRow.fetched_at_ms),
        stale: false,
      };
    } catch {
      // fall through to refresh
    }
  }

  const repo = typeof env?.GITHUB_REPO === "string" && env.GITHUB_REPO.trim() ? env.GITHUB_REPO.trim() : "ahmednazief/epilod-party";
  const headers = {
    "User-Agent": "Epilod-Party-Admin/1.0",
    Accept: "application/vnd.github+json",
  };
  if (typeof env?.GITHUB_TOKEN === "string" && env.GITHUB_TOKEN.trim()) {
    headers.Authorization = `Bearer ${env.GITHUB_TOKEN.trim()}`;
  }

  try {
    const rawReleases = [];
    for (let page = 1; page <= 5; page++) {
      const resp = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, {
        headers,
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) {
        throw new Error(`GitHub HTTP ${resp.status}`);
      }
      const pageItems = await resp.json();
      if (!Array.isArray(pageItems) || pageItems.length === 0) break;
      rawReleases.push(...pageItems);
      if (pageItems.length < 100) break;
    }
    const releases = [];
    let totalDownloads = 0;
    let installerDownloads = 0;
    let patchDownloads = 0;
    let manifestChecks = 0;

    if (Array.isArray(rawReleases)) {
      for (const rel of rawReleases) {
        if (!rel || rel.draft) continue;
        let relTotal = 0;
        let relInstaller = 0;
        let relPatch = 0;
        let relManifest = 0;
        const assets = Array.isArray(rel.assets) ? rel.assets : [];
        for (const asset of assets) {
          const cnt = Number(asset?.download_count || 0);
          const kind = classifyReleaseAsset(asset?.name);
          if (kind === "manifest") {
            relManifest += cnt;
          } else {
            relTotal += cnt;
            if (kind === "installer") relInstaller += cnt;
            else if (kind === "patch") relPatch += cnt;
          }
        }
        totalDownloads += relTotal;
        installerDownloads += relInstaller;
        patchDownloads += relPatch;
        manifestChecks += relManifest;
        releases.push({
          tag: String(rel.tag_name || rel.name || "unknown"),
          name: String(rel.name || rel.tag_name || "Release"),
          publishedAt: String(rel.published_at || rel.created_at || ""),
          prerelease: Boolean(rel.prerelease),
          totalDownloads: relTotal,
          installerDownloads: relInstaller,
          patchDownloads: relPatch,
          manifestChecks: relManifest,
        });
      }
    }

    const payload = {
      repo,
      totalDownloads,
      installerDownloads,
      patchDownloads,
      manifestChecks,
      latestTag: releases[0]?.tag || null,
      releases,
    };

    await db
      .prepare(
        `INSERT INTO github_cache (cache_key, payload_json, fetched_at_ms)
        VALUES (?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET
          payload_json = excluded.payload_json,
          fetched_at_ms = excluded.fetched_at_ms`
      )
      .bind(cacheKey, JSON.stringify(payload), nowMs)
      .run();

    return { ...payload, cachedAtMs: nowMs, stale: false };
  } catch (err) {
    if (cachedRow) {
      try {
        const parsed = JSON.parse(String(cachedRow.payload_json));
        return {
          ...parsed,
          cachedAtMs: Number(cachedRow.fetched_at_ms),
          stale: true,
          error: String(err?.message || "GitHub fetch failed"),
        };
      } catch {
        // ignore parse failure
      }
    }
    return {
      repo,
      totalDownloads: 0,
      installerDownloads: 0,
      patchDownloads: 0,
      manifestChecks: 0,
      latestTag: null,
      releases: [],
      cachedAtMs: null,
      stale: true,
      error: String(err?.message || "GitHub unavailable"),
    };
  }
}

async function computeCohortRetention(db, offsetDays, nowMs) {
  const cutoffMs = nowMs - offsetDays * 86_400_000;
  const row = await db
    .prepare(
      `SELECT
        COUNT(*) AS cohort_size,
        SUM(CASE WHEN EXISTS (
          SELECT 1 FROM daily_install_activity d
          WHERE d.install_id = i.install_id
            AND d.day_utc = date(i.first_seen_ms / 1000, 'unixepoch', '+' || ? || ' days')
        ) THEN 1 ELSE 0 END) AS retained
      FROM installs i
      WHERE i.first_seen_ms <= ?`
    )
    .bind(offsetDays, cutoffMs)
    .first();

  const cohort = Number(row?.cohort_size || 0);
  const retained = Number(row?.retained || 0);
  return {
    cohort,
    retained,
    pct: cohort > 0 ? Math.round((retained / cohort) * 1000) / 10 : 0,
  };
}

export async function queryAdminAnalytics(db, env, { rangeDays = 30, forceGithubRefresh = false, nowMs = Date.now() } = {}) {
  await ensureAnalyticsSchema(db);
  const validRanges = new Set([0, 1, 7, 30, 90]);
  const range = validRanges.has(Number(rangeDays)) ? Number(rangeDays) : 30;
  const todayUtc = formatUtcDay(nowMs);
  const liveCutoffMs = nowMs - LIVE_WINDOW_MS;
  const presenceCutoffMs = nowMs - PRESENCE_STALE_MS;
  const roomCutoffMs = nowMs - LIVE_ROOM_STALE_MS;
  const day1StartMs = nowMs - 86_400_000;
  const day7StartUtc = addUtcDays(todayUtc, -6);
  const day30StartUtc = addUtcDays(todayUtc, -29);
  const rangeStartUtc = range === 0 ? "1970-01-01" : addUtcDays(todayUtc, -(range - 1));
  const rangeStartMs = range === 0 ? 0 : nowMs - range * 86_400_000;

  const [
    liveRow,
    liveRoomsRow,
    totalsRow,
    dauRow,
    wauRow,
    mauRow,
    rangeHoursRow,
    sessionAggRow,
    dailyRows,
    hourlyRows,
    versionRows,
    osRows,
    countryRows,
    d1,
    d7,
    d30,
    downloads,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT
          COUNT(*) AS online_now,
          SUM(CASE WHEN last_activity = 'in_room' THEN 1 ELSE 0 END) AS in_room_now,
          SUM(CASE WHEN last_activity = 'solo' THEN 1 ELSE 0 END) AS solo_now,
          SUM(CASE WHEN last_activity = 'idle' THEN 1 ELSE 0 END) AS idle_now
        FROM installs
        WHERE (is_online = 1 AND last_heartbeat_ms >= ?)
           OR (is_online = 0 AND install_id NOT LIKE 'w_%' AND last_heartbeat_ms >= ?)`
      )
      .bind(presenceCutoffMs, liveCutoffMs)
      .first(),
    db
      .prepare(
        `SELECT
          COUNT(*) AS active_rooms,
          COALESCE(SUM(participant_count), 0) AS room_peers,
          COALESCE(SUM(voice_count), 0) AS voice_peers
        FROM live_rooms
        WHERE updated_at_ms >= ?`
      )
      .bind(roomCutoffMs)
      .first(),
    db
      .prepare(
        `SELECT
          COUNT(*) AS total_installs,
          SUM(CASE WHEN first_seen_ms >= ? THEN 1 ELSE 0 END) AS new_24h,
          SUM(CASE WHEN first_seen_ms >= ? THEN 1 ELSE 0 END) AS new_range,
          SUM(total_seconds) AS all_time_sec,
          SUM(watch_party_seconds) AS all_time_wp_sec
        FROM installs`
      )
      .bind(day1StartMs, rangeStartMs)
      .first(),
    db
      .prepare("SELECT COUNT(DISTINCT install_id) AS cnt FROM daily_install_activity WHERE day_utc = ?")
      .bind(todayUtc)
      .first(),
    db
      .prepare("SELECT COUNT(DISTINCT install_id) AS cnt FROM daily_install_activity WHERE day_utc >= ?")
      .bind(day7StartUtc)
      .first(),
    db
      .prepare("SELECT COUNT(DISTINCT install_id) AS cnt FROM daily_install_activity WHERE day_utc >= ?")
      .bind(day30StartUtc)
      .first(),
    db
      .prepare(
        `SELECT
          COALESCE(SUM(total_seconds), 0) AS total_sec,
          COALESCE(SUM(watch_party_seconds), 0) AS wp_sec,
          COALESCE(SUM(solo_seconds), 0) AS solo_sec,
          COALESCE(SUM(idle_seconds), 0) AS idle_sec
        FROM daily_install_activity
        WHERE day_utc >= ?`
      )
      .bind(rangeStartUtc)
      .first(),
    db
      .prepare(
        `SELECT
          COUNT(*) AS session_count,
          SUM(CASE WHEN max_room_size > 0 THEN 1 ELSE 0 END) AS party_session_count,
          COALESCE(AVG(CASE WHEN total_seconds > 0 THEN total_seconds END), 0) AS avg_sec,
          COALESCE(AVG(CASE WHEN max_room_size > 0 THEN max_room_size END), 0) AS avg_room_size,
          COALESCE(AVG(CASE WHEN max_room_size > 0 THEN used_voice END) * 100.0, 0) AS voice_pct,
          COALESCE(AVG(used_subtitles) * 100.0, 0) AS sub_pct,
          SUM(CASE WHEN used_subtitles > 0 OR (session_id NOT LIKE 'rs_%' AND session_id NOT LIKE 'ps_%') THEN 1 ELSE 0 END) AS client_telemetry_sessions
        FROM sessions
        WHERE day_utc >= ?
          AND (
            session_id NOT LIKE 'ps_%'
            OR total_seconds >= 30
            OR (
              ended_at_ms IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM sessions s2
                WHERE s2.install_id = sessions.install_id
                  AND s2.session_id LIKE 'rs_%'
                  AND (s2.ended_at_ms IS NULL OR s2.last_heartbeat_ms >= sessions.started_at_ms)
              )
            )
          )`
      )
      .bind(rangeStartUtc)
      .first(),
    db
      .prepare(
        `SELECT
          day_utc,
          COUNT(DISTINCT install_id) AS dau,
          SUM(CASE WHEN is_new = 1 THEN 1 ELSE 0 END) AS new_users,
          COALESCE(SUM(total_seconds), 0) AS total_sec,
          COALESCE(SUM(watch_party_seconds), 0) AS wp_sec,
          COALESCE(SUM(solo_seconds), 0) AS solo_sec,
          COALESCE(SUM(idle_seconds), 0) AS idle_sec
        FROM daily_install_activity
        WHERE day_utc >= ?
        GROUP BY day_utc
        ORDER BY day_utc ASC`
      )
      .bind(rangeStartUtc)
      .all(),
    db
      .prepare(
        `SELECT hour_utc, weekday_utc, SUM(heartbeats) AS beats, SUM(watch_party_beats) AS wp_beats
        FROM hourly_activity
        WHERE day_utc >= ?
        GROUP BY hour_utc, weekday_utc`
      )
      .bind(rangeStartUtc)
      .all(),
    db
      .prepare(
        `SELECT
          app_version,
          COUNT(*) AS cnt,
          SUM(CASE WHEN last_seen_ms >= ? THEN 1 ELSE 0 END) AS active_30d,
          SUM(CASE WHEN is_online = 1 AND last_heartbeat_ms >= ? THEN 1 ELSE 0 END) AS online_now
        FROM installs
        GROUP BY app_version
        ORDER BY active_30d DESC, cnt DESC, app_version DESC
        LIMIT 20`
      )
      .bind(nowMs - 30 * 86_400_000, presenceCutoffMs)
      .all(),
    db
      .prepare(
        `SELECT os_label, COUNT(*) AS cnt
        FROM installs
        GROUP BY os_label
        ORDER BY cnt DESC
        LIMIT 8`
      )
      .all(),
    db
      .prepare(
        `SELECT country, COUNT(*) AS installs, COALESCE(SUM(total_seconds), 0) AS total_sec
        FROM installs
        GROUP BY country
        ORDER BY installs DESC, total_sec DESC
        LIMIT 15`
      )
      .all(),
    computeCohortRetention(db, 1, nowMs),
    computeCohortRetention(db, 7, nowMs),
    computeCohortRetention(db, 30, nowMs),
    getGitHubReleaseStats(db, env, { forceRefresh: forceGithubRefresh, nowMs }),
  ]);

  const totalInstalls = Number(totalsRow?.total_installs || 0);
  const dau = Number(dauRow?.cnt || 0);
  const wau = Number(wauRow?.cnt || 0);
  const mau = Number(mauRow?.cnt || 0);
  const stickinessPct = mau > 0 ? Math.round((dau / mau) * 1000) / 10 : 0;

  const activeRooms = Number(liveRoomsRow?.active_rooms || 0);
  const roomPeers = Number(liveRoomsRow?.room_peers || 0);
  const rawOnline = Number(liveRow?.online_now || 0);
  const inRoomNow = Math.max(Number(liveRow?.in_room_now || 0), roomPeers);
  const onlineNow = Math.max(rawOnline, inRoomNow);
  const nonRoomOnline = Math.max(0, onlineNow - inRoomNow);
  const soloNow = Math.min(Number(liveRow?.solo_now || 0), nonRoomOnline);
  const idleNow = Math.max(0, nonRoomOnline - soloNow);
  const liveVoiceNow = Number(liveRoomsRow?.voice_peers || 0);

  const totalSecRange = Number(rangeHoursRow?.total_sec || 0);
  const wpSecRange = Number(rangeHoursRow?.wp_sec || 0);
  const totalHoursRange = Math.round((totalSecRange / 3600) * 10) / 10;
  const watchPartyHoursRange = Math.round((wpSecRange / 3600) * 10) / 10;
  const soloHoursRange = Math.round((Number(rangeHoursRow?.solo_sec || 0) / 3600) * 10) / 10;
  const idleHoursRange = Math.round((Number(rangeHoursRow?.idle_sec || 0) / 3600) * 10) / 10;
  const partySharePct = totalSecRange > 0 ? Math.round((wpSecRange / totalSecRange) * 1000) / 10 : activeRooms > 0 ? 100 : 0;

  // Build zero-filled daily time series for charts
  const dailyMap = new Map();
  for (const row of dailyRows.results || []) {
    dailyMap.set(String(row.day_utc), row);
  }
  const chartDaysCount = range === 0 ? Math.max(14, dailyMap.size || 14) : range;
  const seriesStartDay = addUtcDays(todayUtc, -(chartDaysCount - 1));
  const timeseries = [];
  for (let i = 0; i < chartDaysCount; i++) {
    const day = addUtcDays(seriesStartDay, i);
    const r = dailyMap.get(day);
    const dayDau = Number(r?.dau || 0);
    const newU = Number(r?.new_users || 0);
    timeseries.push({
      day,
      dau: dayDau,
      newUsers: newU,
      returningUsers: Math.max(0, dayDau - newU),
      totalHours: Math.round((Number(r?.total_sec || 0) / 3600) * 100) / 100,
      watchPartyHours: Math.round((Number(r?.wp_sec || 0) / 3600) * 100) / 100,
      soloHours: Math.round((Number(r?.solo_sec || 0) / 3600) * 100) / 100,
      idleHours: Math.round((Number(r?.idle_sec || 0) / 3600) * 100) / 100,
    });
  }

  const peakHours = Array.from({ length: 24 }, (_, hour) => ({ hour, beats: 0, wpBeats: 0 }));
  const peakDays = Array.from({ length: 7 }, (_, weekday) => ({ weekday, beats: 0, wpBeats: 0 }));
  for (const r of hourlyRows.results || []) {
    const h = Number(r.hour_utc);
    const w = Number(r.weekday_utc);
    const b = Number(r.beats || 0);
    const wp = Number(r.wp_beats || 0);
    if (h >= 0 && h < 24) {
      peakHours[h].beats += b;
      peakHours[h].wpBeats += wp;
    }
    if (w >= 0 && w < 7) {
      peakDays[w].beats += b;
      peakDays[w].wpBeats += wp;
    }
  }

  const normVer = (v) => String(v || "").trim().replace(/^v/i, "");
  const verLookup = new Map();
  const versions = (versionRows.results || []).map((r) => {
    const ver = String(r.app_version);
    const cnt = Number(r.cnt || 0);
    const active30d = Number(r.active_30d || 0);
    const onlineVer = Number(r.online_now || 0);
    const clean = normVer(ver);
    const prev = verLookup.get(clean) || { installs: 0, active30d: 0, onlineNow: 0 };
    verLookup.set(clean, {
      installs: prev.installs + cnt,
      active30d: prev.active30d + active30d,
      onlineNow: prev.onlineNow + onlineVer,
    });
    return {
      version: ver,
      installs: cnt,
      active30d,
      onlineNow: onlineVer,
      sharePct: totalInstalls > 0 ? Math.round((cnt / totalInstalls) * 1000) / 10 : 0,
    };
  });

  const enrichedReleases = (downloads.releases || []).map((rel) => {
    const statsForRel = verLookup.get(normVer(rel.tag)) || { installs: 0, active30d: 0, onlineNow: 0 };
    return {
      ...rel,
      activeWatchers: statsForRel.active30d,
      trackedInstalls: statsForRel.installs,
      onlineWatchers: statsForRel.onlineNow,
    };
  });
  const downloadsWithVersions = {
    ...downloads,
    releases: enrichedReleases,
  };

  const latestRel = enrichedReleases[0] || null;
  const latestTag = latestRel?.tag || downloads.latestTag || null;
  const latestVersion = latestTag ? normVer(latestTag) : null;
  let activeOnLatest = 0;
  let activeOnOlder = 0;
  let activePendingVersion = 0;
  let onlineOnLatest = 0;
  for (const r of versionRows.results || []) {
    const rawVer = String(r.app_version || "");
    const activeCnt = Number(r.active_30d || 0);
    const onlineCnt = Number(r.online_now || 0);
    if (rawVer === "0.4.x") {
      activePendingVersion += activeCnt;
    } else if (latestVersion && normVer(rawVer) === latestVersion) {
      activeOnLatest += activeCnt;
      onlineOnLatest += onlineCnt;
    } else {
      activeOnOlder += activeCnt;
    }
  }
  const knownActiveTotal = activeOnLatest + activeOnOlder;
  const rollout = {
    latestTag,
    latestVersion,
    publishedAt: latestRel?.publishedAt || "",
    updatedCount: Number(latestRel?.patchDownloads || 0),
    freshSetupCount: Number(latestRel?.installerDownloads || 0),
    totalReleaseDownloads: Number(latestRel?.totalDownloads || 0),
    manifestChecks: Number(latestRel?.manifestChecks || 0),
    activeOnLatest,
    activeOnOlder,
    activePendingVersion,
    knownActiveTotal,
    adoptionPct: knownActiveTotal > 0 ? Math.round((activeOnLatest / knownActiveTotal) * 1000) / 10 : 0,
    onlineOnLatest,
  };

  const osBreakdown = (osRows.results || []).map((r) => {
    const cnt = Number(r.cnt || 0);
    return {
      os: String(r.os_label),
      installs: cnt,
      sharePct: totalInstalls > 0 ? Math.round((cnt / totalInstalls) * 1000) / 10 : 0,
    };
  });

  const countries = (countryRows.results || []).map((r) => ({
    country: String(r.country || "XX"),
    installs: Number(r.installs || 0),
    hours: Math.round((Number(r.total_sec || 0) / 3600) * 10) / 10,
  }));

  return {
    ok: true,
    generatedAtMs: nowMs,
    rangeDays: range,
    live: {
      onlineNow,
      inRoomNow,
      soloNow,
      idleNow,
      activeRooms,
      liveVoiceNow,
    },
    kpis: {
      totalInstalls,
      newInstalls24h: Number(totalsRow?.new_24h || 0),
      newInstallsRange: Number(totalsRow?.new_range || 0),
      dau,
      wau,
      mau,
      stickinessPct,
      totalHoursRange,
      watchPartyHoursRange,
      soloHoursRange,
      idleHoursRange,
      partySharePct,
      allTimeHours: Math.round((Number(totalsRow?.all_time_sec || 0) / 3600) * 10) / 10,
      sessionCountRange: Number(sessionAggRow?.session_count || 0),
      partySessionsRange: Number(sessionAggRow?.party_session_count || 0),
      avgSessionMinutes: Math.round((Number(sessionAggRow?.avg_sec || 0) / 60) * 10) / 10,
      avgRoomSize: Math.round(Number(sessionAggRow?.avg_room_size || 0) * 10) / 10,
      voiceAdoptionPct: Math.round(Number(sessionAggRow?.voice_pct || 0) * 10) / 10,
      subtitleAdoptionPct: Math.round(Number(sessionAggRow?.sub_pct || 0) * 10) / 10,
      hasSubtitleTelemetry: Number(sessionAggRow?.client_telemetry_sessions || 0) > 0,
    },
    retention: { d1, d7, d30 },
    timeseries,
    peakHours,
    peakDays,
    versions,
    osBreakdown,
    countries,
    downloads: downloadsWithVersions,
    rollout,
  };
}

function withStubTimeout(promise, ms = 2000) {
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

function getStubByName(namespace, name) {
  if (!namespace) return null;
  if (typeof namespace.getByName === "function") return namespace.getByName(name);
  return namespace.get(namespace.idFromName(name));
}

async function upsertDiscoveredProfile(db, wId, profile, fallbackHint = null, nowMs = Date.now()) {
  const cleanId = typeof wId === "string" ? wId.trim().toLowerCase() : "";
  if (!WATCHER_ID_RE.test(cleanId)) return;
  const anonId = await hashAnonWatcherId(cleanId);
  if (!anonId) return;

  const existing = await db.prepare("SELECT install_id FROM installs WHERE install_id = ?").bind(anonId).first();
  const handleFromHint =
    fallbackHint && typeof fallbackHint.handleKey === "string" ? cleanProfileStr(fallbackHint.handleKey, 40) : "";
  const uname = cleanProfileStr(profile?.username || fallbackHint?.username || "", 32);
  const av = cleanAvatarIdStr(profile?.avatarId || fallbackHint?.avatarId || "");
  const handle = cleanProfileStr(profile?.handle || handleFromHint, 40);
  const country =
    typeof profile?.country === "string" && /^[A-Z]{2}$/i.test(profile.country.trim())
      ? profile.country.trim().toUpperCase()
      : "XX";
  const online = Boolean(profile?.online);
  const inRoom = Boolean(profile?.inRoom);
  const mediaLabel = online ? cleanProfileStr(profile?.mediaLabel || "", 80) : "";
  const availability = online ? cleanAvailabilityStr(profile?.availability || (profile?.invisible ? "invisible" : "online")) : "offline";
  const customStatus = online ? cleanProfileStr(profile?.customStatus || "", 64) : "";
  const friendsCount = Number.isFinite(Number(profile?.friendsCount)) ? Math.max(0, Math.floor(Number(profile.friendsCount))) : 0;
  const lastSeenAt = Number(profile?.lastSeenAt || profile?.updatedAt || fallbackHint?.updatedAt || nowMs) || nowMs;
  const firstSeenAt = Math.min(lastSeenAt, Number(profile?.updatedAt || lastSeenAt) || lastSeenAt);
  const activity = inRoom ? "in_room" : mediaLabel ? "solo" : "idle";

  if (!existing) {
    await db
      .prepare(
        `INSERT INTO installs (
          install_id, first_seen_ms, last_seen_ms, last_heartbeat_ms,
          app_version, os_label, country, last_activity, last_room_size,
          used_voice, used_subtitles, total_seconds, watch_party_seconds,
          solo_seconds, idle_seconds, session_count, is_online, online_since_ms,
          watcher_id, username, handle, avatar_id, availability, media_label, custom_status, friends_count
        ) VALUES (?, ?, ?, ?, '0.4.x', 'Windows', ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        anonId,
        firstSeenAt,
        lastSeenAt,
        lastSeenAt,
        country,
        activity,
        inRoom ? 1 : 0,
        online ? 1 : 0,
        online ? nowMs : null,
        cleanId,
        uname,
        handle,
        av,
        availability,
        mediaLabel,
        customStatus,
        friendsCount
      )
      .run();
  } else {
    await db
      .prepare(
        `UPDATE installs SET
          first_seen_ms = MIN(first_seen_ms, ?),
          last_seen_ms = MAX(last_seen_ms, ?),
          last_heartbeat_ms = CASE WHEN ? = 1 THEN MAX(last_heartbeat_ms, ?) ELSE last_heartbeat_ms END,
          country = CASE WHEN ? != 'XX' THEN ? ELSE country END,
          last_activity = CASE WHEN ? = 1 THEN ? ELSE last_activity END,
          is_online = ?,
          online_since_ms = CASE WHEN ? = 1 THEN COALESCE(online_since_ms, ?) ELSE NULL END,
          watcher_id = ?,
          username = CASE WHEN ? != '' THEN ? ELSE username END,
          handle = CASE WHEN ? != '' THEN ? ELSE handle END,
          avatar_id = CASE WHEN ? != '' THEN ? ELSE avatar_id END,
          availability = ?,
          media_label = ?,
          custom_status = ?,
          friends_count = MAX(friends_count, ?),
          in_voice_now = CASE WHEN ? = 0 THEN 0 ELSE in_voice_now END
        WHERE install_id = ?`
      )
      .bind(
        firstSeenAt,
        lastSeenAt,
        online ? 1 : 0,
        nowMs,
        country,
        country,
        online ? 1 : 0,
        activity,
        online ? 1 : 0,
        online ? 1 : 0,
        nowMs,
        cleanId,
        uname,
        uname,
        handle,
        handle,
        av,
        av,
        availability,
        mediaLabel,
        customStatus,
        friendsCount,
        online ? 1 : 0,
        anonId
      )
      .run();
  }
}

export async function syncRegisteredWatchersBatch(
  db,
  env,
  { mode = "backfill", reset = false, nowMs = Date.now() } = {}
) {
  await ensureAnalyticsSchema(db);
  const cacheKey = "watchers_backfill_v1";

  if (mode === "live") {
    const rows = await db
      .prepare("SELECT install_id, watcher_id FROM installs WHERE watcher_id != '' ORDER BY is_online DESC, last_seen_ms DESC LIMIT 20")
      .all();
    const list = rows.results || [];
    if (env?.PRESENCE && list.length > 0) {
      await Promise.all(
        list.map(async (r) => {
          const wId = String(r.watcher_id || "");
          if (!WATCHER_ID_RE.test(wId)) return;
          try {
            const stub = getStubByName(env.PRESENCE, wId);
            const prof = await withStubTimeout(stub.adminGetProfile(), 2000);
            if (prof) {
              await upsertDiscoveredProfile(db, wId, prof, null, nowMs);
            }
          } catch {}
        })
      );
    }
    return { ok: true, mode: "live", refreshed: list.length };
  }

  let state = { shardCursor: 0, queue: [], seen: [], done: false, completedAtMs: 0 };
  if (!reset) {
    const cached = await db
      .prepare("SELECT payload_json FROM github_cache WHERE cache_key = ?")
      .bind(cacheKey)
      .first();
    if (cached?.payload_json) {
      try {
        const parsed = JSON.parse(String(cached.payload_json));
        if (parsed && typeof parsed === "object") {
          state = {
            shardCursor: Number(parsed.shardCursor || 0),
            queue: Array.isArray(parsed.queue) ? parsed.queue : [],
            seen: Array.isArray(parsed.seen) ? parsed.seen : [],
            done: Boolean(parsed.done),
            completedAtMs: Number(parsed.completedAtMs || 0),
          };
        }
      } catch {}
    }
  }

  if (state.done || !env?.PRESENCE) {
    return {
      ok: true,
      mode: "backfill",
      done: true,
      shardCursor: state.shardCursor || 256,
      totalShards: 256,
      remainingQueue: 0,
      syncedBatch: 0,
    };
  }

  const seenSet = new Set(state.seen);
  if (state.queue.length < 10 && state.shardCursor < 256) {
    const batchShards = Math.min(16, 256 - state.shardCursor);
    const shardIndices = Array.from({ length: batchShards }, (_, i) => state.shardCursor + i);
    const shardResults = await Promise.all(
      shardIndices.map(async (idx) => {
        const shardName = `hdir:${idx.toString(16).padStart(2, "0")}`;
        try {
          const stub = getStubByName(env.PRESENCE, shardName);
          return (await withStubTimeout(stub.adminListHandleClaims(), 2000)) || [];
        } catch {
          return [];
        }
      })
    );
    state.shardCursor += batchShards;
    for (const claims of shardResults) {
      for (const c of claims) {
        const wId = typeof c?.watcherId === "string" ? c.watcherId.trim().toLowerCase() : "";
        if (!WATCHER_ID_RE.test(wId) || seenSet.has(wId)) continue;
        seenSet.add(wId);
        state.queue.push({
          watcherId: wId,
          handleKey: String(c.handleKey || ""),
          updatedAt: Number(c.updatedAt || 0),
        });
      }
    }
  }

  const popped = state.queue.splice(0, 10);
  if (popped.length > 0) {
    const profiles = await Promise.all(
      popped.map(async (item) => {
        try {
          const stub = getStubByName(env.PRESENCE, item.watcherId);
          const prof = await withStubTimeout(stub.adminGetProfile(), 2000);
          return { item, prof };
        } catch {
          return { item, prof: null };
        }
      })
    );
    for (const { item, prof } of profiles) {
      await upsertDiscoveredProfile(db, item.watcherId, prof, item, nowMs);
      if (Array.isArray(prof?.friendPeers)) {
        for (const fp of prof.friendPeers) {
          const fpId = typeof fp?.watcherId === "string" ? fp.watcherId.trim().toLowerCase() : "";
          if (!WATCHER_ID_RE.test(fpId) || seenSet.has(fpId) || seenSet.size >= 400) continue;
          seenSet.add(fpId);
          state.queue.push({
            watcherId: fpId,
            username: String(fp.username || ""),
            avatarId: String(fp.avatarId || ""),
            updatedAt: Number(fp.updatedAt || 0),
          });
        }
      }
    }
  }

  state.seen = Array.from(seenSet).slice(0, 500);
  if (state.shardCursor >= 256 && state.queue.length === 0) {
    state.done = true;
    state.completedAtMs = nowMs;
  }

  await db
    .prepare(
      `INSERT INTO github_cache (cache_key, payload_json, fetched_at_ms)
      VALUES (?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        payload_json = excluded.payload_json,
        fetched_at_ms = excluded.fetched_at_ms`
    )
    .bind(cacheKey, JSON.stringify(state), nowMs)
    .run();

  return {
    ok: true,
    mode: "backfill",
    done: state.done,
    shardCursor: state.shardCursor,
    totalShards: 256,
    remainingQueue: state.queue.length,
    syncedBatch: popped.length,
  };
}

export async function queryAdminWatchers(db, env, { nowMs = Date.now() } = {}) {
  await ensureAnalyticsSchema(db);
  const liveCutoffMs = nowMs - LIVE_WINDOW_MS;
  const presenceCutoffMs = nowMs - PRESENCE_STALE_MS;

  const [rowsRes, syncCacheRow, controlsMap, activeIpBans] = await Promise.all([
    db
      .prepare(
        `SELECT
          install_id, first_seen_ms, last_seen_ms, last_heartbeat_ms,
          app_version, os_label, country, last_activity, last_room_size,
          used_voice, used_subtitles, total_seconds, watch_party_seconds,
          solo_seconds, idle_seconds, session_count, is_online, online_since_ms,
          watcher_id, username, handle, avatar_id, availability,
          media_label, custom_status, friends_count, in_voice_now, last_ip_hash
        FROM installs
        ORDER BY is_online DESC, last_seen_ms DESC
        LIMIT 300`
      )
      .all(),
    db
      .prepare("SELECT payload_json FROM github_cache WHERE cache_key = 'watchers_backfill_v1'")
      .first(),
    getAllWatcherControlsMap(db, nowMs),
    listIpBans(db, nowMs),
  ]);
  const bannedIpSet = new Set(activeIpBans.map((b) => b.ipHash));

  let syncState = { done: false, shardCursor: 0, totalShards: 256 };
  if (syncCacheRow?.payload_json) {
    try {
      const parsed = JSON.parse(String(syncCacheRow.payload_json));
      syncState = {
        done: Boolean(parsed?.done),
        shardCursor: Number(parsed?.shardCursor || 0),
        totalShards: 256,
      };
    } catch {}
  }

  const avatars = {};
  const rawWatchers = (rowsRes.results || []).map((r) => {
    const installId = String(r.install_id || "");
    const watcherId = String(r.watcher_id || "");
    const isRegistered = Boolean(watcherId || installId.startsWith("w_"));

    const lastHb = Number(r.last_heartbeat_ms || 0);
    const online = Boolean(
      (Number(r.is_online || 0) === 1 && lastHb >= presenceCutoffMs) ||
        (Number(r.is_online || 0) === 0 && !installId.startsWith("w_") && lastHb >= liveCutoffMs)
    );
    const act = String(r.last_activity || "idle");
    const avail = String(r.availability || "online");
    const voiceNow = online && Number(r.in_voice_now || 0) === 1;

    let statusKind = "offline";
    if (online) {
      if (act === "in_room") statusKind = "in_party";
      else if (avail === "invisible") statusKind = "invisible";
      else if (act === "solo") statusKind = "solo";
      else if (avail === "dnd" || avail === "idle") statusKind = avail;
      else statusKind = "online";
    }

    const displayName =
      String(r.username || "").trim() ||
      (String(r.handle || "").split("#")[0] || "").trim() ||
      (isRegistered ? "Watcher" : "Room Guest");
    const handle = String(r.handle || "").trim();
    const rawAvatarId = String(r.avatar_id || "").trim();
    const effectiveAvatarId = resolveEffectiveAvatarId(rawAvatarId, displayName || handle || installId);
    const isCustomAvatar = effectiveAvatarId.startsWith("c1-");

    return {
      installId,
      watcherId: watcherId || (isRegistered ? "registered" : ""),
      isRegistered,
      username: displayName,
      handle,
      rawAvatarId,
      avatarId: effectiveAvatarId,
      avatarLabel: describeAvatarLabel(effectiveAvatarId),
      isCustomAvatar,
      online,
      statusKind,
      activity: act,
      availability: online ? avail : "offline",
      mediaLabel: online ? String(r.media_label || "") : "",
      customStatus: online ? String(r.custom_status || "") : "",
      inVoiceNow: voiceNow,
      roomSize: online && act === "in_room" ? Number(r.last_room_size || 0) : 0,
      friendsCount: Number(r.friends_count || 0),
      appVersion: String(r.app_version || "0.4.x"),
      osLabel: String(r.os_label || "Windows"),
      country: String(r.country || "XX"),
      totalHours: Math.round((Number(r.total_seconds || 0) / 3600) * 10) / 10,
      watchPartyHours: Math.round((Number(r.watch_party_seconds || 0) / 3600) * 10) / 10,
      rawWatchPartySeconds: Number(r.watch_party_seconds || 0),
      totalSeconds: Number(r.total_seconds || 0),
      sessionCount: Number(r.session_count || 0),
      firstSeenMs: Number(r.first_seen_ms || 0),
      lastSeenMs: Number(r.last_seen_ms || 0),
      lastIpHash: String(r.last_ip_hash || "").trim().toLowerCase(),
      duplicateCount: 0,
      altHandles: [],
    };
  });

  // Sort registered primary accounts first so dormant/reinstalled handles and named guest rows collapse cleanly
  rawWatchers.sort(
    (a, b) =>
      (b.isRegistered ? 1 : 0) - (a.isRegistered ? 1 : 0) ||
      (b.online ? 1 : 0) - (a.online ? 1 : 0) ||
      b.totalSeconds - a.totalSeconds ||
      b.friendsCount - a.friendsCount ||
      b.lastSeenMs - a.lastSeenMs
  );

  const watchers = [];
  for (const u of rawWatchers) {
    const uName = u.username.toLowerCase();
    const isDormantDupCandidate = !u.online && u.totalSeconds === 0 && u.friendsCount === 0;
    const isNamedGuest = !u.isRegistered && uName !== "" && uName !== "room guest" && uName !== "viewer";
    let primary = null;
    if (isNamedGuest) {
      primary =
        (u.rawAvatarId
          ? watchers.find(
              (p) => p.isRegistered && p.username.toLowerCase() === uName && u.rawAvatarId === p.rawAvatarId
            )
          : null) ||
        watchers.find((p) => p.isRegistered && p.username.toLowerCase() === uName) ||
        null;
    } else if (isDormantDupCandidate) {
      primary =
        watchers.find(
          (p) =>
            p.username.toLowerCase() === uName &&
            (u.rawAvatarId === "" || u.rawAvatarId === p.rawAvatarId)
        ) || null;
    }

    if (primary) {
      primary.duplicateCount += 1;
      if (u.handle) primary.altHandles.push(u.handle);
      if (u.firstSeenMs > 0 && (primary.firstSeenMs === 0 || u.firstSeenMs < primary.firstSeenMs)) {
        primary.firstSeenMs = u.firstSeenMs;
      }
      if (isNamedGuest) {
        primary.totalSeconds += u.totalSeconds;
        primary.rawWatchPartySeconds += u.rawWatchPartySeconds;
        primary.totalHours = Math.round((primary.totalSeconds / 3600) * 10) / 10;
        primary.watchPartyHours = Math.round((primary.rawWatchPartySeconds / 3600) * 10) / 10;
        primary.sessionCount += u.sessionCount;
        primary.lastSeenMs = Math.max(primary.lastSeenMs, u.lastSeenMs);
        if (u.online) {
          if (!primary.online) {
            primary.online = true;
            primary.statusKind = u.statusKind;
            primary.activity = u.activity;
          }
          if (u.inVoiceNow) primary.inVoiceNow = true;
        }
      }
      continue;
    }

    watchers.push(u);
  }

  let registeredAccounts = 0;
  let roomGuests = 0;
  let onlineNow = 0;
  let inPartyNow = 0;
  let inVoiceNow = 0;
  let customAvatarCount = 0;
  let verifiedCount = 0;
  let restrictedCount = 0;

  for (const u of watchers) {
    if (u.isRegistered) registeredAccounts += 1;
    else roomGuests += 1;
    if (u.online) {
      onlineNow += 1;
      if (u.statusKind === "in_party") inPartyNow += 1;
      if (u.inVoiceNow) inVoiceNow += 1;
    }
    if (u.isCustomAvatar) customAvatarCount += 1;
    const ctrl =
      WATCHER_ID_RE.test(u.watcherId || "") ? controlsMap.get(u.watcherId.toLowerCase()) : null;
    u.badgeTier = ctrl?.badgeTier || "none";
    u.badgeLabel = ctrl?.badgeLabel || "";
    u.moderationStatus = ctrl?.status || "active";
    u.banReason = ctrl?.banReason || "";
    u.banExpiresAtMs = ctrl?.banExpiresAtMs || null;
    u.voiceMuted = Boolean(ctrl?.voiceMuted);
    u.chatMuted = Boolean(ctrl?.chatMuted);
    u.adminNote = ctrl?.adminNote || "";
    u.ipBanned = Boolean(u.lastIpHash && bannedIpSet.has(u.lastIpHash));
    if (u.badgeTier !== "none") verifiedCount += 1;
    if (u.moderationStatus !== "active" || u.voiceMuted || u.chatMuted || u.ipBanned) restrictedCount += 1;
    if (!avatars[u.avatarId]) {
      avatars[u.avatarId] = renderEpilodAvatarSvg(u.avatarId, u.username);
    }
    delete u.rawAvatarId;
    delete u.rawWatchPartySeconds;
  }

  return {
    ok: true,
    generatedAtMs: nowMs,
    summary: {
      totalWatchers: watchers.length,
      rawTotalCount: rawWatchers.length,
      registeredAccounts,
      roomGuests,
      onlineNow,
      inPartyNow,
      inVoiceNow,
      customAvatarCount,
      verifiedCount,
      restrictedCount,
      activeIpBansCount: activeIpBans.length,
    },
    sync: syncState,
    watchers,
    avatars,
  };
}
