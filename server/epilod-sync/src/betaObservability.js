const MAX_SCREENSHOT_BYTES = 400 * 1024;
const MAX_TITLE_CHARS = 180;
const MAX_DESC_CHARS = 2000;
const MAX_STACK_CHARS = 4000;
const MAX_JSON_CHARS = 8000;

const VALID_KINDS = new Set(["auto_error", "user_bug", "visual_anomaly", "server_error"]);
const VALID_CATEGORIES = new Set([
  "functional",
  "visual",
  "voice",
  "sync",
  "playback",
  "chat",
  "server",
  "other",
]);
const VALID_SEVERITIES = new Set(["fatal", "error", "warn", "info"]);
const VALID_STATUSES = new Set(["open", "in_progress", "resolved", "ignored"]);
const VALID_USAGE_CATEGORIES = new Set([
  "playback_sync",
  "voice_signaling",
  "chat_social",
  "room_lifecycle",
  "presence_friends",
  "squads",
  "sqlite_writes",
  "worker_http",
  "admin_http",
  "ws_upgrades",
  "turn_grants",
]);

const CF_FREE_TIER = {
  workerHttpPerDay: 100_000,
  doRequestsPerDay: 100_000,
  sqliteWritesPerDay: 100_000,
  r2StorageBytes: 10 * 1024 * 1024 * 1024,
};

let schemaEnsured = false;

const BETA_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS beta_issues (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'auto_error',
    category TEXT NOT NULL DEFAULT 'functional',
    severity TEXT NOT NULL DEFAULT 'error',
    status TEXT NOT NULL DEFAULT 'open',
    fingerprint TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    first_seen_ms INTEGER NOT NULL,
    last_seen_ms INTEGER NOT NULL,
    app_version TEXT NOT NULL DEFAULT '',
    os_label TEXT NOT NULL DEFAULT '',
    watcher_id TEXT NOT NULL DEFAULT '',
    handle TEXT NOT NULL DEFAULT '',
    r2_screenshot_key TEXT NOT NULL DEFAULT '',
    context_json TEXT NOT NULL DEFAULT '{}',
    breadcrumbs_json TEXT NOT NULL DEFAULT '[]',
    stack_trace TEXT NOT NULL DEFAULT '',
    updated_at_ms INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_beta_issues_status_seen ON beta_issues(status, last_seen_ms DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_beta_issues_fingerprint ON beta_issues(fingerprint, status)`,
  `CREATE INDEX IF NOT EXISTS idx_beta_issues_category ON beta_issues(category, status)`,
  `CREATE TABLE IF NOT EXISTS cf_usage_hourly (
    day_utc TEXT NOT NULL,
    hour_utc INTEGER NOT NULL,
    category TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (day_utc, hour_utc, category)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_cf_usage_day ON cf_usage_hourly(day_utc)`,
];

export async function ensureBetaObservabilitySchema(db) {
  if (!db || schemaEnsured) return;
  try {
    await db.batch(BETA_SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
    schemaEnsured = true;
  } catch {
    // Allow retry on next call if transient
  }
}

export function resetBetaSchemaCacheForTests() {
  schemaEnsured = false;
}

function clampStr(v, maxLen) {
  if (typeof v !== "string") return "";
  return v.replace(/\0/g, "").trim().slice(0, maxLen);
}

function sanitizeText(v, maxLen) {
  return clampStr(v, maxLen)
    .replace(/[A-Za-z]:\\[^\s"'<>|]{3,}/g, "[win-path]")
    .replace(/\/(?:Users|home)\/[^\s"'<>|]{3,}/g, "[unix-path]")
    .replace(/(?:Bearer\s+)[A-Za-z0-9._\-]{12,}/gi, "Bearer [redacted]")
    .replace(/(?:token|secret|password|apikey|api_key)=[^\s&"']+/gi, "[redacted]");
}

function safeJsonString(val, fallback, maxLen = MAX_JSON_CHARS) {
  try {
    const raw = typeof val === "string" ? val : JSON.stringify(val ?? fallback);
    return sanitizeText(raw, maxLen) || JSON.stringify(fallback);
  } catch {
    return JSON.stringify(fallback);
  }
}

function utcDayAndHour(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return {
    dayUtc: d.toISOString().slice(0, 10),
    hourUtc: d.getUTCHours(),
  };
}

function randomId(prefix = "bi") {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${Date.now().toString(36)}_${hex}`;
}

export function detectImageFormat(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12) return null;
  if (bytes.byteLength > MAX_SCREENSHOT_BYTES) return null;
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  // PNG
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  return null;
}

export function decodeBase64Image(input) {
  if (typeof input !== "string" || !input.trim()) return null;
  let b64 = input.trim();
  const commaIdx = b64.indexOf(",");
  if (b64.startsWith("data:") && commaIdx >= 0) {
    b64 = b64.slice(commaIdx + 1).trim();
  }
  if (b64.length > Math.ceil((MAX_SCREENSHOT_BYTES * 4) / 3) + 64) {
    return null;
  }
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const fmt = detectImageFormat(bytes);
    if (!fmt) return null;
    return { bytes, ext: fmt.ext, mime: fmt.mime };
  } catch {
    return null;
  }
}

export function computeIssueFingerprint(kind, category, title, stackTrace = "") {
  const firstFrame = String(stackTrace || "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0) || "";
  const norm = `${kind}|${category}|${String(title || "").toLowerCase().replace(/\d+/g, "#").slice(0, 120)}|${firstFrame.slice(0, 80)}`;
  let h = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fp_${(h >>> 0).toString(16).padStart(8, "0")}`;
}

export async function recordBetaIssue(db, r2, input, nowMs = Date.now()) {
  if (!db) return { ok: false, error: "analytics_db_unavailable" };
  await ensureBetaObservabilitySchema(db);

  const kind = VALID_KINDS.has(input?.kind) ? input.kind : "auto_error";
  const category = VALID_CATEGORIES.has(input?.category) ? input.category : "functional";
  const severity = VALID_SEVERITIES.has(input?.severity) ? input.severity : "error";
  const title = sanitizeText(input?.title || "Untitled issue", MAX_TITLE_CHARS);
  if (!title) return { ok: false, error: "missing_title" };
  const description = sanitizeText(input?.description || "", MAX_DESC_CHARS);
  const stackTrace = sanitizeText(input?.stackTrace || "", MAX_STACK_CHARS);
  const appVersion = clampStr(input?.appVersion || "", 32);
  const osLabel = clampStr(input?.osLabel || "", 48);
  const watcherId = clampStr(input?.watcherId || "", 40);
  const handle = clampStr(input?.handle || "", 48);
  const contextJson = safeJsonString(input?.context, {}, MAX_JSON_CHARS);
  const breadcrumbsJson = safeJsonString(
    Array.isArray(input?.breadcrumbs) ? input.breadcrumbs.slice(-40) : [],
    [],
    MAX_JSON_CHARS
  );

  const rawFp = clampStr(input?.fingerprint || "", 80);
  const fingerprint =
    kind === "user_bug"
      ? `ub_${randomId("k").slice(3)}`
      : rawFp || computeIssueFingerprint(kind, category, title, stackTrace);

  let r2Key = "";
  const decodedImg = input?.screenshotBase64 ? decodeBase64Image(input.screenshotBase64) : null;
  if (input?.screenshotBase64 && !decodedImg) {
    return { ok: false, error: "invalid_screenshot" };
  }

  // Deduplicate open/in_progress auto/server errors by fingerprint
  if (kind !== "user_bug" && fingerprint) {
    const existing = await db
      .prepare(
        `SELECT id, occurrence_count FROM beta_issues
         WHERE fingerprint = ? AND status IN ('open', 'in_progress')
         ORDER BY last_seen_ms DESC LIMIT 1`
      )
      .bind(fingerprint)
      .first();
    if (existing?.id) {
      await db
        .prepare(
          `UPDATE beta_issues
           SET occurrence_count = occurrence_count + 1,
               last_seen_ms = ?,
               updated_at_ms = ?,
               app_version = CASE WHEN ? != '' THEN ? ELSE app_version END,
               os_label = CASE WHEN ? != '' THEN ? ELSE os_label END,
               context_json = CASE WHEN ? != '{}' THEN ? ELSE context_json END,
               breadcrumbs_json = CASE WHEN ? != '[]' THEN ? ELSE breadcrumbs_json END
           WHERE id = ?`
        )
        .bind(
          nowMs,
          nowMs,
          appVersion,
          appVersion,
          osLabel,
          osLabel,
          contextJson,
          contextJson,
          breadcrumbsJson,
          breadcrumbsJson,
          existing.id
        )
        .run();
      return { ok: true, id: existing.id, deduped: true, hasScreenshot: false };
    }
  }

  const id = randomId(kind === "user_bug" ? "bug" : kind === "server_error" ? "srv" : "err");
  if (decodedImg && r2) {
    const ym = new Date(nowMs).toISOString().slice(0, 7);
    r2Key = `bugs/${ym}/${id}.${decodedImg.ext}`;
    await r2.put(r2Key, decodedImg.bytes, {
      httpMetadata: {
        contentType: decodedImg.mime,
        cacheControl: "private, max-age=86400",
      },
      customMetadata: {
        issueId: id,
        uploadedAtMs: String(nowMs),
      },
    });
  }

  await db
    .prepare(
      `INSERT INTO beta_issues (
        id, kind, category, severity, status, fingerprint, title, description,
        occurrence_count, first_seen_ms, last_seen_ms, app_version, os_label,
        watcher_id, handle, r2_screenshot_key, context_json, breadcrumbs_json,
        stack_trace, updated_at_ms
      ) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      kind,
      category,
      severity,
      fingerprint,
      title,
      description,
      nowMs,
      nowMs,
      appVersion,
      osLabel,
      watcherId,
      handle,
      r2Key,
      contextJson,
      breadcrumbsJson,
      stackTrace,
      nowMs
    )
    .run();

  return { ok: true, id, deduped: false, hasScreenshot: Boolean(r2Key), r2Key };
}

export async function recordServerError(db, source, err, extra = {}) {
  if (!db) return;
  try {
    const msg = err instanceof Error ? err.message : String(err || "Unknown server error");
    const stack = err instanceof Error ? err.stack || "" : "";
    await recordBetaIssue(db, null, {
      kind: "server_error",
      category: "server",
      severity: extra.severity || "error",
      title: `[${source}] ${msg}`,
      description: extra.description || "",
      stackTrace: stack,
      context: {
        source,
        route: extra.route || "",
        status: extra.status || 500,
        room: extra.room || "",
      },
    });
  } catch {
    // Never throw from error logging
  }
}

export async function flushCfUsageCounters(db, counters, nowMs = Date.now()) {
  if (!db || !counters || typeof counters !== "object") return false;
  await ensureBetaObservabilitySchema(db);
  const { dayUtc, hourUtc } = utcDayAndHour(nowMs);
  const stmts = [];
  for (const [cat, rawVal] of Object.entries(counters)) {
    if (!VALID_USAGE_CATEGORIES.has(cat)) continue;
    const count = Math.floor(Number(rawVal) || 0);
    if (count <= 0) continue;
    stmts.push(
      db
        .prepare(
          `INSERT INTO cf_usage_hourly (day_utc, hour_utc, category, count, updated_at_ms)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(day_utc, hour_utc, category)
           DO UPDATE SET count = count + excluded.count, updated_at_ms = excluded.updated_at_ms`
        )
        .bind(dayUtc, hourUtc, cat, count, nowMs)
    );
  }
  if (stmts.length === 0) return false;
  await db.batch(stmts);
  return true;
}

export async function listBetaIssues(db, opts = {}) {
  if (!db) return { ok: true, issues: [], summary: { open: 0, inProgress: 0, resolved: 0, userBugs: 0 } };
  await ensureBetaObservabilitySchema(db);

  const status = opts.status && opts.status !== "all" && VALID_STATUSES.has(opts.status) ? opts.status : null;
  const category = opts.category && opts.category !== "all" && VALID_CATEGORIES.has(opts.category) ? opts.category : null;
  const kind = opts.kind && opts.kind !== "all" && VALID_KINDS.has(opts.kind) ? opts.kind : null;
  const limit = Math.max(1, Math.min(200, Math.floor(Number(opts.limit) || 100)));

  const where = [];
  const binds = [];
  if (status) {
    where.push("status = ?");
    binds.push(status);
  }
  if (category) {
    where.push("category = ?");
    binds.push(category);
  }
  if (kind) {
    where.push("kind = ?");
    binds.push(kind);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const rowsRes = await db
    .prepare(
      `SELECT id, kind, category, severity, status, fingerprint, title, description,
              occurrence_count, first_seen_ms, last_seen_ms, app_version, os_label,
              watcher_id, handle, r2_screenshot_key, context_json, breadcrumbs_json,
              stack_trace, updated_at_ms
       FROM beta_issues ${whereSql}
       ORDER BY
         CASE status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END,
         CASE severity WHEN 'fatal' THEN 0 WHEN 'error' THEN 1 WHEN 'warn' THEN 2 ELSE 3 END,
         occurrence_count DESC,
         last_seen_ms DESC
       LIMIT ?`
    )
    .bind(...binds, limit)
    .all();

  const summaryRow = await db
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_count,
         SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_count,
         SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) AS resolved_count,
         SUM(CASE WHEN kind = 'user_bug' AND status IN ('open', 'in_progress') THEN 1 ELSE 0 END) AS user_bugs_open,
         SUM(CASE WHEN r2_screenshot_key != '' THEN 1 ELSE 0 END) AS with_screenshots
       FROM beta_issues`
    )
    .first();

  const issues = (rowsRes.results || []).map((r) => ({
    id: r.id,
    kind: r.kind,
    category: r.category,
    severity: r.severity,
    status: r.status,
    fingerprint: r.fingerprint,
    title: r.title,
    description: r.description,
    occurrenceCount: Number(r.occurrence_count || 1),
    firstSeenMs: Number(r.first_seen_ms || 0),
    lastSeenMs: Number(r.last_seen_ms || 0),
    appVersion: r.app_version || "",
    osLabel: r.os_label || "",
    watcherId: r.watcher_id || "",
    handle: r.handle || "",
    hasScreenshot: Boolean(r.r2_screenshot_key),
    r2ScreenshotKey: r.r2_screenshot_key || "",
    context: safeParseJson(r.context_json, {}),
    breadcrumbs: safeParseJson(r.breadcrumbs_json, []),
    stackTrace: r.stack_trace || "",
    updatedAtMs: Number(r.updated_at_ms || 0),
  }));

  return {
    ok: true,
    issues,
    summary: {
      open: Number(summaryRow?.open_count || 0),
      inProgress: Number(summaryRow?.in_progress_count || 0),
      resolved: Number(summaryRow?.resolved_count || 0),
      userBugs: Number(summaryRow?.user_bugs_open || 0),
      withScreenshots: Number(summaryRow?.with_screenshots || 0),
    },
  };
}

function safeParseJson(str, fallback) {
  if (typeof str !== "string" || !str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export async function updateBetaIssueStatus(db, id, status, nowMs = Date.now()) {
  if (!db || !id || !VALID_STATUSES.has(status)) return false;
  await ensureBetaObservabilitySchema(db);
  const res = await db
    .prepare(`UPDATE beta_issues SET status = ?, updated_at_ms = ? WHERE id = ?`)
    .bind(status, nowMs, id)
    .run();
  return Boolean(res?.meta?.changes > 0);
}

export async function getBetaIssueScreenshotKey(db, id) {
  if (!db || !id) return "";
  await ensureBetaObservabilitySchema(db);
  const row = await db
    .prepare(`SELECT r2_screenshot_key FROM beta_issues WHERE id = ? LIMIT 1`)
    .bind(id)
    .first();
  return row?.r2_screenshot_key || "";
}

export async function deleteBetaIssue(db, r2, id) {
  if (!db || !id) return false;
  await ensureBetaObservabilitySchema(db);
  const row = await db
    .prepare(`SELECT r2_screenshot_key FROM beta_issues WHERE id = ? LIMIT 1`)
    .bind(id)
    .first();
  if (!row) return false;
  if (row.r2_screenshot_key && r2) {
    try {
      await r2.delete(row.r2_screenshot_key);
    } catch {
      // Proceed with D1 row deletion
    }
  }
  await db.prepare(`DELETE FROM beta_issues WHERE id = ?`).bind(id).run();
  return true;
}

export async function exportBetaIssuesMarkdown(db, opts = {}) {
  const data = await listBetaIssues(db, {
    status: opts.status || "open",
    category: opts.category || "all",
    kind: opts.kind || "all",
    limit: opts.limit || 200,
  });
  const lines = [
    `# Epilod Party Beta Bug & Error Report`,
    ``,
    `- Generated: \`${new Date().toISOString()}\``,
    `- Filter: status=\`${opts.status || "open"}\``,
    `- Summary: Open=${data.summary.open} | In Progress=${data.summary.inProgress} | Resolved=${data.summary.resolved} | With Screenshots=${data.summary.withScreenshots}`,
    ``,
    `---`,
    ``,
  ];

  if (data.issues.length === 0) {
    lines.push(`No issues matched this filter.`);
    return lines.join("\n");
  }

  for (const issue of data.issues) {
    lines.push(`## [${issue.severity.toUpperCase()}] ${issue.title}`);
    lines.push(`- **ID:** \`${issue.id}\``);
    lines.push(`- **Type / Category:** \`${issue.kind}\` / \`${issue.category}\``);
    lines.push(`- **Status:** \`${issue.status}\` | **Occurrences:** \`${issue.occurrenceCount}\``);
    lines.push(`- **App / OS:** \`${issue.appVersion || "unknown"}\` / \`${issue.osLabel || "unknown"}\``);
    if (issue.handle) lines.push(`- **Reporter:** \`${issue.handle}\``);
    lines.push(`- **Last Seen:** \`${new Date(issue.lastSeenMs).toISOString()}\``);
    if (issue.hasScreenshot) {
      lines.push(`- **Screenshot:** \`screenshots/${issue.id}.${issue.r2ScreenshotKey.split(".").pop() || "webp"}\``);
    }
    if (issue.description) {
      lines.push(``);
      lines.push(`**Description:**`);
      lines.push(issue.description);
    }
    if (issue.context && Object.keys(issue.context).length > 0) {
      lines.push(``);
      lines.push(`**Context:**`);
      lines.push("```json");
      lines.push(JSON.stringify(issue.context, null, 2));
      lines.push("```");
    }
    if (issue.stackTrace) {
      lines.push(``);
      lines.push(`**Stack Trace:**`);
      lines.push("```");
      lines.push(issue.stackTrace);
      lines.push("```");
    }
    if (Array.isArray(issue.breadcrumbs) && issue.breadcrumbs.length > 0) {
      lines.push(``);
      lines.push(`**Recent Breadcrumbs (${issue.breadcrumbs.length}):**`);
      lines.push("```json");
      lines.push(JSON.stringify(issue.breadcrumbs.slice(-20), null, 2));
      lines.push("```");
    }
    lines.push(``);
    lines.push(`---`);
    lines.push(``);
  }

  return lines.join("\n");
}

export async function getCfQuotaSummary(db, opts = {}) {
  const days = Math.max(1, Math.min(30, Math.floor(Number(opts.days) || 7)));
  const nowMs = Number(opts.nowMs || Date.now());
  const todayUtc = new Date(nowMs).toISOString().slice(0, 10);
  const startMs = nowMs - (days - 1) * 86_400_000;
  const startDayUtc = new Date(startMs).toISOString().slice(0, 10);

  const empty = {
    ok: true,
    todayUtc,
    days,
    limits: CF_FREE_TIER,
    today: {
      workerHttp: 0,
      adminHttp: 0,
      wsUpgrades: 0,
      playbackSync: 0,
      voiceSignaling: 0,
      chatSocial: 0,
      roomLifecycle: 0,
      presenceFriends: 0,
      squads: 0,
      sqliteWrites: 0,
      turnGrants: 0,
      estimatedDoRequests: 0,
    },
    period: {
      watchPartyHours: 0,
      totalMessages: 0,
      sqliteWrites: 0,
      workerHttp: 0,
      adminHttp: 0,
      estimatedDoRequests: 0,
    },
    perWatchHour: {
      playbackSync: 0,
      voiceSignaling: 0,
      chatSocial: 0,
      roomLifecycle: 0,
      presenceFriends: 0,
      sqliteWrites: 0,
      turnGrants: 0,
      estimatedDoRequests: 0,
    },
    forecast: {
      hoursPerDayLimit: 0,
      estimatedMaxDauAt1h: 0,
      estimatedMaxDauAt2h: 0,
      bottleneck: "sqlite_writes",
    },
    dailySeries: [],
  };
  if (!db) return empty;
  await ensureBetaObservabilitySchema(db);

  const rowsRes = await db
    .prepare(
      `SELECT day_utc, category, SUM(count) AS total
       FROM cf_usage_hourly
       WHERE day_utc >= ?
       GROUP BY day_utc, category
       ORDER BY day_utc ASC`
    )
    .bind(startDayUtc)
    .all();

  const watchRes = await db
    .prepare(
      `SELECT COALESCE(SUM(watch_party_seconds), 0) AS wp_secs
       FROM daily_install_activity
       WHERE day_utc >= ?`
    )
    .bind(startDayUtc)
    .first()
    .catch(() => ({ wp_secs: 0 }));

  const byDay = new Map();
  const periodTotals = {
    playback_sync: 0,
    voice_signaling: 0,
    chat_social: 0,
    room_lifecycle: 0,
    presence_friends: 0,
    squads: 0,
    sqlite_writes: 0,
    worker_http: 0,
    admin_http: 0,
    ws_upgrades: 0,
    turn_grants: 0,
  };

  for (const r of rowsRes.results || []) {
    const day = r.day_utc;
    const cat = r.category;
    const val = Number(r.total || 0);
    if (!byDay.has(day)) {
      byDay.set(day, { dayUtc: day, workerHttp: 0, adminHttp: 0, sqliteWrites: 0, wsMsgs: 0, wsUpgrades: 0, estimatedDoRequests: 0 });
    }
    const d = byDay.get(day);
    if (cat in periodTotals) periodTotals[cat] += val;
    if (cat === "worker_http") d.workerHttp += val;
    else if (cat === "admin_http") d.adminHttp += val;
    else if (cat === "sqlite_writes") d.sqliteWrites += val;
    else if (cat === "ws_upgrades") d.wsUpgrades += val;
    else if (cat !== "turn_grants") d.wsMsgs += val;
  }

  for (const d of byDay.values()) {
    d.estimatedDoRequests = Math.ceil(d.wsUpgrades + d.wsMsgs / 20);
  }

  const todayRows = (rowsRes.results || []).filter((r) => r.day_utc === todayUtc);
  const tMap = {};
  for (const r of todayRows) tMap[r.category] = Number(r.total || 0);
  const todayWsMsgs =
    (tMap.playback_sync || 0) +
    (tMap.voice_signaling || 0) +
    (tMap.chat_social || 0) +
    (tMap.room_lifecycle || 0) +
    (tMap.presence_friends || 0) +
    (tMap.squads || 0);
  const todayEstimatedDo = Math.ceil((tMap.ws_upgrades || 0) + todayWsMsgs / 20);

  const periodWsMsgs =
    periodTotals.playback_sync +
    periodTotals.voice_signaling +
    periodTotals.chat_social +
    periodTotals.room_lifecycle +
    periodTotals.presence_friends +
    periodTotals.squads;
  const periodEstimatedDo = Math.ceil(periodTotals.ws_upgrades + periodWsMsgs / 20);
  const watchPartyHours = Math.max(0, Number(watchRes?.wp_secs || 0) / 3600);
  const divisor = watchPartyHours > 0.01 ? watchPartyHours : 0;

  const perWatchHour = {
    playbackSync: divisor ? Number((periodTotals.playback_sync / divisor).toFixed(1)) : 0,
    voiceSignaling: divisor ? Number((periodTotals.voice_signaling / divisor).toFixed(1)) : 0,
    chatSocial: divisor ? Number((periodTotals.chat_social / divisor).toFixed(1)) : 0,
    roomLifecycle: divisor ? Number((periodTotals.room_lifecycle / divisor).toFixed(1)) : 0,
    presenceFriends: divisor ? Number((periodTotals.presence_friends / divisor).toFixed(1)) : 0,
    sqliteWrites: divisor ? Number((periodTotals.sqlite_writes / divisor).toFixed(1)) : 0,
    turnGrants: divisor ? Number((periodTotals.turn_grants / divisor).toFixed(2)) : 0,
    estimatedDoRequests: divisor ? Number((periodEstimatedDo / divisor).toFixed(1)) : 0,
  };

  // Determine first bottleneck using measured per-watch-hour burn (with sane defaults if zero data)
  const effDoPerHr = perWatchHour.estimatedDoRequests > 0 ? perWatchHour.estimatedDoRequests : 12;
  const effWritesPerHr = perWatchHour.sqliteWrites > 0 ? perWatchHour.sqliteWrites : 25;
  const effHttpPerHr = divisor && periodTotals.worker_http > 0 ? periodTotals.worker_http / divisor : 8;

  const maxHoursByDo = CF_FREE_TIER.doRequestsPerDay / Math.max(1, effDoPerHr);
  const maxHoursByWrites = CF_FREE_TIER.sqliteWritesPerDay / Math.max(1, effWritesPerHr);
  const maxHoursByHttp = CF_FREE_TIER.workerHttpPerDay / Math.max(1, effHttpPerHr);
  const hoursPerDayLimit = Math.floor(Math.min(maxHoursByDo, maxHoursByWrites, maxHoursByHttp));
  let bottleneck = "sqlite_writes";
  if (maxHoursByDo <= maxHoursByWrites && maxHoursByDo <= maxHoursByHttp) bottleneck = "do_requests";
  else if (maxHoursByHttp <= maxHoursByWrites && maxHoursByHttp <= maxHoursByDo) bottleneck = "worker_http";

  return {
    ok: true,
    todayUtc,
    days,
    limits: CF_FREE_TIER,
    today: {
      workerHttp: tMap.worker_http || 0,
      adminHttp: tMap.admin_http || 0,
      wsUpgrades: tMap.ws_upgrades || 0,
      playbackSync: tMap.playback_sync || 0,
      voiceSignaling: tMap.voice_signaling || 0,
      chatSocial: tMap.chat_social || 0,
      roomLifecycle: tMap.room_lifecycle || 0,
      presenceFriends: tMap.presence_friends || 0,
      squads: tMap.squads || 0,
      sqliteWrites: tMap.sqlite_writes || 0,
      turnGrants: tMap.turn_grants || 0,
      estimatedDoRequests: todayEstimatedDo,
    },
    period: {
      watchPartyHours: Number(watchPartyHours.toFixed(2)),
      totalMessages: periodWsMsgs,
      sqliteWrites: periodTotals.sqlite_writes,
      workerHttp: periodTotals.worker_http,
      adminHttp: periodTotals.admin_http,
      estimatedDoRequests: periodEstimatedDo,
    },
    perWatchHour,
    forecast: {
      hoursPerDayLimit,
      estimatedMaxDauAt1h: hoursPerDayLimit,
      estimatedMaxDauAt2h: Math.floor(hoursPerDayLimit / 2),
      bottleneck,
    },
    dailySeries: Array.from(byDay.values()),
  };
}
