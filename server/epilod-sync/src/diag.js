const TEXT_ENCODER = new TextEncoder();
const MAX_REPORT_BYTES = 16 * 1024;
const MAX_BATCH_REPORTS = 10;
const MAX_STORED_REPORTS = 5000;
const DEFAULT_RETENTION_DAYS = 30;
const CORRELATION_WINDOW_MS = 30_000;

const VALID_SEVERITIES = new Set(["warn", "error", "fatal"]);
const SEVERITY_RANK = { warn: 1, error: 2, fatal: 3 };
const VALID_SUBSYSTEMS = new Set(["voice_network", "voice_audio", "app_runtime"]);
const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/i;

export function sanitizeDiagText(input, maxLen = 1024) {
  if (typeof input !== "string") return "";
  let s = input
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, " ")
    // Redact Bearer / Basic auth headers and tokens
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 [REDACTED]")
    // Redact URL query parameters containing sensitive credentials/codes
    .replace(
      /([?&](?:token|code|key|secret|password|credential|api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token)=)[^&\s"'#\\]+/gi,
      "$1[REDACTED]"
    )
    // Redact JSON-quoted / escaped or unquoted key=value / key:value secrets
    .replace(
      /(\\?["']?)([a-z0-9_-]*(?:token|key[_-]?id|credential|password|secret|api[_-]?key|room[_-]?psk)|peek[_-]?proof)\1\s*([:=])\s*(\\?["']?)([^"'\s,;}{\\]+)\4/gi,
      "$1$2$1$3$4[REDACTED]$4"
    )
    // Redact Windows / macOS / Linux user profile paths
    .replace(/([A-Za-z]:\\Users\\)[^\\/\r\n"']+/gi, "$1[REDACTED]")
    .replace(/(\/Users\/|\/home\/)[^/\r\n"']+/gi, "$1[REDACTED]")
    // Redact email addresses
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]");

  if (s.length > maxLen) {
    s = s.slice(0, maxLen) + "...";
  }
  return s;
}

function clampStr(v, maxLen = 128) {
  if (typeof v !== "string") return "";
  return sanitizeDiagText(v.trim(), maxLen);
}

export function sanitizeAndValidateReport(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "invalid_object" };
  }
  const encodedLen = TEXT_ENCODER.encode(JSON.stringify(raw)).length;
  if (encodedLen > MAX_REPORT_BYTES) {
    return { ok: false, error: "report_too_large" };
  }
  const errorId = clampStr(raw.errorId, 64);
  const appVersion = clampStr(raw.appVersion, 32);
  const buildId = clampStr(raw.buildId, 64);
  const severity = VALID_SEVERITIES.has(raw.severity) ? raw.severity : "error";
  const subsystem = VALID_SUBSYSTEMS.has(raw.subsystem) ? raw.subsystem : "";
  const operation = clampStr(raw.operation, 64);
  const errorCode = clampStr(raw.errorCode, 64);
  const message = sanitizeDiagText(String(raw.message || ""), 1024);
  const stackTrace = raw.stackTrace ? sanitizeDiagText(String(raw.stackTrace), 4096) : "";
  const sourceLocation = clampStr(raw.sourceLocation, 128);
  const sessionId = clampStr(raw.sessionId, 96);
  const watcherIdRaw = typeof raw.watcherId === "string" ? raw.watcherId.trim().toLowerCase() : "";
  const watcherId = WATCHER_ID_RE.test(watcherIdRaw) ? watcherIdRaw : "";
  const peerRef = clampStr(raw.peerRef, 64);
  const transportType = clampStr(raw.transportType, 32);
  const prevTransportState = clampStr(raw.prevTransportState, 32);
  const currTransportState = clampStr(raw.currTransportState, 32);
  const recoveryOutcome = clampStr(raw.recoveryOutcome || "unknown", 32);
  const timestampMs =
    typeof raw.timestampMs === "number" && Number.isFinite(raw.timestampMs) && raw.timestampMs > 0
      ? Math.floor(raw.timestampMs)
      : Date.now();

  if (!errorId || !appVersion || !subsystem || !operation || !message) {
    return { ok: false, error: "missing_required_fields" };
  }

  const breadcrumbs = Array.isArray(raw.breadcrumbs)
    ? raw.breadcrumbs.slice(-12).map((b) => ({
        tsMs: typeof b?.tsMs === "number" && Number.isFinite(b.tsMs) ? Math.floor(b.tsMs) : 0,
        event: clampStr(b?.event, 64),
        detail: sanitizeDiagText(String(b?.detail || ""), 256),
      }))
    : [];

  const deviceOrNetMeta =
    raw.deviceOrNetMeta && typeof raw.deviceOrNetMeta === "object" && !Array.isArray(raw.deviceOrNetMeta)
      ? Object.fromEntries(
          Object.entries(raw.deviceOrNetMeta)
            .slice(0, 16)
            .map(([k, v]) => [clampStr(k, 40), sanitizeDiagText(String(v ?? ""), 128)])
        )
      : {};

  return {
    ok: true,
    report: {
      errorId,
      // Client-supplied incidentId is ignored; server owns correlation identity.
      incidentId: "",
      timestampMs,
      appVersion,
      buildId,
      severity,
      subsystem,
      operation,
      errorCode,
      message,
      stackTrace,
      sourceLocation,
      watcherId,
      sessionId,
      peerRef,
      transportType,
      prevTransportState,
      currTransportState,
      deviceOrNetMeta,
      recoveryOutcome,
      breadcrumbs,
      crashReport: Boolean(raw.crashReport),
    },
  };
}

function toHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

async function hmacSha256Hex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    TEXT_ENCODER.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, TEXT_ENCODER.encode(message));
  return toHex(new Uint8Array(sig));
}

export async function signDiagToken(secret, { sessionId, watcherId, expMs }) {
  const payload = `${sessionId}|${watcherId || ""}|${expMs}`;
  const sig = await hmacSha256Hex(secret, payload);
  return `${expMs}.${sig}`;
}

export async function verifyDiagToken(secret, token, { sessionId, watcherId }, nowMs = Date.now()) {
  if (typeof token !== "string" || !secret || !sessionId) return false;
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const expMs = Number(token.slice(0, dot));
  const sig = token.slice(dot + 1);
  if (!Number.isFinite(expMs) || expMs < nowMs || !/^[0-9a-f]{64}$/i.test(sig)) {
    return false;
  }
  const expected = await hmacSha256Hex(secret, `${sessionId}|${watcherId || ""}|${expMs}`);
  return constantTimeEqual(sig.toLowerCase(), expected.toLowerCase());
}

export function initDiagSchema(sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS diag_meta (
      key TEXT PRIMARY KEY,
      val TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS error_reports (
      error_id TEXT PRIMARY KEY,
      incident_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      watcher_id TEXT NOT NULL DEFAULT '',
      app_version TEXT NOT NULL,
      build_id TEXT NOT NULL DEFAULT '',
      severity TEXT NOT NULL,
      subsystem TEXT NOT NULL,
      operation TEXT NOT NULL,
      error_code TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      transport_type TEXT NOT NULL DEFAULT '',
      prev_state TEXT NOT NULL DEFAULT '',
      curr_state TEXT NOT NULL DEFAULT '',
      ts_ms INTEGER NOT NULL,
      received_at_ms INTEGER NOT NULL,
      clock_skew_ms INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_err_rep_incident ON error_reports(incident_id);
    CREATE INDEX IF NOT EXISTS idx_err_rep_session_ts ON error_reports(session_id, received_at_ms);
    CREATE INDEX IF NOT EXISTS idx_err_rep_ver ON error_reports(app_version, subsystem);
    CREATE INDEX IF NOT EXISTS idx_err_rep_recv ON error_reports(received_at_ms);
    CREATE TABLE IF NOT EXISTS error_incidents (
      incident_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      subsystem TEXT NOT NULL,
      first_ts_ms INTEGER NOT NULL,
      last_ts_ms INTEGER NOT NULL,
      max_severity TEXT NOT NULL,
      participant_count INTEGER NOT NULL DEFAULT 1,
      report_count INTEGER NOT NULL DEFAULT 1,
      origin_classification TEXT NOT NULL DEFAULT 'undetermined',
      summary_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_err_inc_last ON error_incidents(last_ts_ms);
    CREATE INDEX IF NOT EXISTS idx_err_inc_session ON error_incidents(session_id);
  `);
}

export function getOrCreateDiagSecret(sql) {
  const row = sql.exec("SELECT val FROM diag_meta WHERE key = 'hmac_secret'").toArray()[0];
  if (row?.val) return String(row.val);
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const secret = toHex(bytes);
  sql.exec("INSERT OR IGNORE INTO diag_meta (key, val) VALUES ('hmac_secret', ?)", secret);
  return String(sql.exec("SELECT val FROM diag_meta WHERE key = 'hmac_secret'").toArray()[0]?.val || secret);
}

function subsystemGroup(subsystem) {
  return subsystem === "voice_network" || subsystem === "voice_audio" ? "voice" : "runtime";
}

function classifyOrigin(rows) {
  const participants = new Set(rows.map((r) => r.watcher_id || `anon:${r.error_id}`));
  const distinctWatchers = new Set(rows.filter((r) => r.watcher_id).map((r) => r.watcher_id));
  if (distinctWatchers.size >= 2) {
    const netCount = rows.filter((r) => r.subsystem === "voice_network").length;
    if (netCount >= 2) return "remote_or_shared";
  }
  if (participants.size === 1) {
    const audioOnly = rows.every((r) => r.subsystem === "voice_audio" || r.subsystem === "app_runtime");
    if (audioOnly || rows.some((r) => r.error_code === "ERR_OUTBOUND_BLACKHOLE")) {
      return "local";
    }
  }
  return "undetermined";
}

function rebuildIncidentSummary(sql, incidentId) {
  const rows = sql
    .exec(
      "SELECT error_id, session_id, watcher_id, app_version, severity, subsystem, operation, error_code, message, transport_type, prev_state, curr_state, ts_ms, received_at_ms, clock_skew_ms FROM error_reports WHERE incident_id = ? ORDER BY received_at_ms ASC",
      incidentId
    )
    .toArray();
  if (rows.length === 0) {
    sql.exec("DELETE FROM error_incidents WHERE incident_id = ?", incidentId);
    return;
  }
  let maxSev = "warn";
  let firstTs = Number(rows[0].received_at_ms);
  let lastTs = Number(rows[0].received_at_ms);
  const byParticipant = {};
  const timeline = [];
  for (const r of rows) {
    if ((SEVERITY_RANK[r.severity] || 0) > (SEVERITY_RANK[maxSev] || 0)) {
      maxSev = r.severity;
    }
    const recv = Number(r.received_at_ms);
    if (recv < firstTs) firstTs = recv;
    if (recv > lastTs) lastTs = recv;
    const pKey = r.watcher_id || "unknown";
    if (!byParticipant[pKey]) {
      byParticipant[pKey] = [];
    }
    byParticipant[pKey].push({
      errorId: r.error_id,
      subsystem: r.subsystem,
      operation: r.operation,
      errorCode: r.error_code,
      severity: r.severity,
      transportType: r.transport_type,
      alignedTsMs: recv,
    });
    timeline.push({
      alignedTsMs: recv,
      clientTsMs: Number(r.ts_ms),
      clockSkewMs: Number(r.clock_skew_ms),
      watcherId: pKey,
      appVersion: r.app_version,
      severity: r.severity,
      subsystem: r.subsystem,
      operation: r.operation,
      errorCode: r.error_code,
      message: r.message,
      transportType: r.transport_type,
      prevState: r.prev_state,
      currState: r.curr_state,
    });
  }
  const origin = classifyOrigin(rows);
  const participantCount = Object.keys(byParticipant).length;
  const summary = {
    incidentId,
    sessionId: rows[0].session_id || "",
    originClassification: origin,
    participantCount,
    reportCount: rows.length,
    participants: byParticipant,
    timeline,
  };
  sql.exec(
    `INSERT INTO error_incidents (
      incident_id, session_id, subsystem, first_ts_ms, last_ts_ms,
      max_severity, participant_count, report_count, origin_classification, summary_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(incident_id) DO UPDATE SET
      last_ts_ms = excluded.last_ts_ms,
      max_severity = excluded.max_severity,
      participant_count = excluded.participant_count,
      report_count = excluded.report_count,
      origin_classification = excluded.origin_classification,
      summary_json = excluded.summary_json`,
    incidentId,
    String(rows[0].session_id || ""),
    String(rows[0].subsystem || "voice_network"),
    firstTs,
    lastTs,
    maxSev,
    participantCount,
    rows.length,
    origin,
    JSON.stringify(summary)
  );
}

function reconcilePrunedIncidents(sql, affectedIncidentIds) {
  sql.exec(
    "DELETE FROM error_incidents WHERE incident_id NOT IN (SELECT DISTINCT incident_id FROM error_reports)"
  );
  for (const incId of affectedIncidentIds) {
    rebuildIncidentSummary(sql, incId);
  }
}

export function ingestDiagReports(sql, reports, nowMs = Date.now(), maxStored = MAX_STORED_REPORTS, retentionDays = DEFAULT_RETENTION_DAYS) {
  let accepted = 0;
  let deduplicated = 0;
  const touchedIncidents = new Set();

  for (const r of reports.slice(0, MAX_BATCH_REPORTS)) {
    const existing = sql.exec("SELECT 1 FROM error_reports WHERE error_id = ?", r.errorId).toArray()[0];
    if (existing) {
      deduplicated += 1;
      continue;
    }

    // Server-owned incident correlation: scope by (session_id, subsystem_group) within 30s.
    // Never trust client-supplied incidentId, and never merge unrelated subsystems or startup crashes.
    const group = subsystemGroup(r.subsystem);
    let incidentId = "";
    if (r.sessionId && r.sessionId !== "startup") {
      const candidates = sql
        .exec(
          "SELECT incident_id, subsystem FROM error_incidents WHERE session_id = ? AND last_ts_ms >= ? ORDER BY last_ts_ms DESC LIMIT 8",
          r.sessionId,
          nowMs - CORRELATION_WINDOW_MS
        )
        .toArray();
      const matched = candidates.find((c) => subsystemGroup(String(c.subsystem || "")) === group);
      if (matched?.incident_id) {
        incidentId = String(matched.incident_id);
      }
    }
    if (!incidentId) {
      const scope =
        r.sessionId === "startup"
          ? `startup_${r.watcherId || "anon"}`
          : `${r.sessionId || "local"}_${group}`;
      incidentId = `inc_${scope}_${Math.floor(nowMs / CORRELATION_WINDOW_MS)}`;
    }

    const clockSkewMs = Math.max(-86_400_000, Math.min(86_400_000, nowMs - r.timestampMs));
    sql.exec(
      `INSERT INTO error_reports (
        error_id, incident_id, session_id, watcher_id, app_version, build_id,
        severity, subsystem, operation, error_code, message, transport_type,
        prev_state, curr_state, ts_ms, received_at_ms, clock_skew_ms, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.errorId,
      incidentId,
      r.sessionId || "",
      r.watcherId || "",
      r.appVersion,
      r.buildId || "",
      r.severity,
      r.subsystem,
      r.operation,
      r.errorCode || "",
      r.message,
      r.transportType || "",
      r.prevTransportState || "",
      r.currTransportState || "",
      r.timestampMs,
      nowMs,
      clockSkewMs,
      JSON.stringify({ ...r, incidentId })
    );
    accepted += 1;
    touchedIncidents.add(incidentId);
  }

  for (const incId of touchedIncidents) {
    rebuildIncidentSummary(sql, incId);
  }

  // Bounded retention: track affected incidents so partial prunes rebuild summary_json accurately.
  const affectedAfterPrune = new Set();
  const cutoffMs = nowMs - Math.max(1, retentionDays) * 86_400_000;
  for (const row of sql
    .exec("SELECT DISTINCT incident_id FROM error_reports WHERE received_at_ms < ?", cutoffMs)
    .toArray()) {
    affectedAfterPrune.add(String(row.incident_id));
  }
  sql.exec("DELETE FROM error_reports WHERE received_at_ms < ?", cutoffMs);

  const countRow = sql.exec("SELECT COUNT(*) AS cnt FROM error_reports").toArray()[0];
  const total = Number(countRow?.cnt || 0);
  if (total > maxStored) {
    const excess = total - maxStored;
    const victims = sql
      .exec(
        `SELECT error_id, incident_id FROM error_reports
         ORDER BY CASE severity WHEN 'fatal' THEN 1 ELSE 0 END ASC, received_at_ms ASC
         LIMIT ?`,
        excess
      )
      .toArray();
    for (const v of victims) {
      affectedAfterPrune.add(String(v.incident_id));
      sql.exec("DELETE FROM error_reports WHERE error_id = ?", String(v.error_id));
    }
  }
  if (affectedAfterPrune.size > 0) {
    reconcilePrunedIncidents(sql, affectedAfterPrune);
  }

  return { ok: true, accepted, deduplicated, incidents: Array.from(touchedIncidents) };
}

export function queryDiagSummary(sql) {
  const totalRow = sql.exec("SELECT COUNT(*) AS cnt FROM error_reports").toArray()[0];
  const criticalRow = sql
    .exec("SELECT COUNT(*) AS cnt FROM error_reports WHERE severity IN ('error', 'fatal')")
    .toArray()[0];
  const byVersion = sql
    .exec(
      "SELECT app_version, error_code, subsystem, COUNT(*) AS cnt FROM error_reports GROUP BY app_version, error_code, subsystem ORDER BY cnt DESC LIMIT 50"
    )
    .toArray();
  const topErrors = sql
    .exec(
      "SELECT error_code, subsystem, operation, severity, COUNT(*) AS cnt, MAX(received_at_ms) AS last_seen FROM error_reports GROUP BY error_code, subsystem, operation, severity ORDER BY cnt DESC LIMIT 25"
    )
    .toArray();
  return {
    totalReports: Number(totalRow?.cnt || 0),
    criticalOrErrorReports: Number(criticalRow?.cnt || 0),
    byVersion,
    topErrors,
  };
}

export function queryDiagIncidents(sql, filters = {}) {
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 50));
  const clauses = [];
  const params = [];
  if (filters.sessionId) {
    clauses.push("i.session_id = ?");
    params.push(String(filters.sessionId));
  }
  if (filters.incidentId) {
    clauses.push("i.incident_id = ?");
    params.push(String(filters.incidentId));
  }
  if (filters.category) {
    clauses.push("i.subsystem = ?");
    params.push(String(filters.category));
  }
  if (filters.severity) {
    clauses.push("i.max_severity = ?");
    params.push(String(filters.severity));
  }
  if (filters.version) {
    clauses.push(
      "EXISTS (SELECT 1 FROM error_reports r WHERE r.incident_id = i.incident_id AND r.app_version = ?)"
    );
    params.push(String(filters.version));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  params.push(limit);
  const rows = sql
    .exec(
      `SELECT i.incident_id, i.session_id, i.subsystem, i.first_ts_ms, i.last_ts_ms, i.max_severity, i.participant_count, i.report_count, i.origin_classification FROM error_incidents i ${where} ORDER BY i.last_ts_ms DESC LIMIT ?`,
      ...params
    )
    .toArray();
  return { incidents: rows };
}

export function queryDiagIncidentDetail(sql, incidentId) {
  const inc = sql
    .exec("SELECT * FROM error_incidents WHERE incident_id = ?", String(incidentId || ""))
    .toArray()[0];
  if (!inc) return null;
  const reports = sql
    .exec(
      "SELECT payload_json, received_at_ms, clock_skew_ms FROM error_reports WHERE incident_id = ? ORDER BY received_at_ms ASC",
      String(incidentId || "")
    )
    .toArray()
    .map((r) => ({
      ...JSON.parse(String(r.payload_json)),
      receivedAtMs: Number(r.received_at_ms),
      clockSkewMs: Number(r.clock_skew_ms),
    }));
  return {
    incident: {
      ...inc,
      summary: JSON.parse(String(inc.summary_json || "{}")),
    },
    reports,
  };
}

export function deleteDiagIncident(sql, incidentId) {
  sql.exec("DELETE FROM error_reports WHERE incident_id = ?", String(incidentId || ""));
  sql.exec("DELETE FROM error_incidents WHERE incident_id = ?", String(incidentId || ""));
  return { ok: true };
}

export function pruneDiagReports(sql, olderThanDays = DEFAULT_RETENTION_DAYS, nowMs = Date.now()) {
  const cutoff = nowMs - Math.max(0, Number(olderThanDays) || 0) * 86_400_000;
  const affected = new Set(
    sql
      .exec("SELECT DISTINCT incident_id FROM error_reports WHERE received_at_ms < ?", cutoff)
      .toArray()
      .map((r) => String(r.incident_id))
  );
  sql.exec("DELETE FROM error_reports WHERE received_at_ms < ?", cutoff);
  reconcilePrunedIncidents(sql, affected);
  return { ok: true };
}

export function renderDiagAdminDashboardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Epilod Party — Internal Error Dashboard</title>
<style>
  body { font-family: system-ui, sans-serif; background: #0d1117; color: #e6edf3; margin: 24px; }
  h1, h2 { margin: 0 0 12px; }
  .bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  input, select, button { background: #161b22; color: #e6edf3; border: 1px solid #30363d; padding: 6px 10px; border-radius: 6px; }
  button { cursor: pointer; background: #238636; border-color: #2ea043; }
  button.danger { background: #da3633; border-color: #f85149; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
  th, td { border-bottom: 1px solid #21262d; padding: 8px; text-align: left; }
  pre { background: #161b22; padding: 12px; border-radius: 6px; overflow: auto; max-height: 420px; }
</style>
</head>
<body>
  <h1>Epilod Party — Internal Error Dashboard</h1>
  <div class="bar">
    <input id="tok" type="password" placeholder="Admin Token" autocomplete="off" />
    <input id="ver" placeholder="Version (e.g. 0.3.7)" />
    <select id="cat">
      <option value="">All Subsystems</option>
      <option value="voice_network">voice_network</option>
      <option value="voice_audio">voice_audio</option>
      <option value="app_runtime">app_runtime</option>
    </select>
    <select id="sev">
      <option value="">All Severities</option>
      <option value="fatal">fatal</option>
      <option value="error">error</option>
      <option value="warn">warn</option>
    </select>
    <input id="sid" placeholder="Session / Incident ID" />
    <button id="loadBtn" type="button">Load</button>
  </div>
  <div id="summary"></div>
  <h2>Incidents</h2>
  <table><thead><tr><th>Incident</th><th>Session</th><th>Subsystem</th><th>Severity</th><th>Origin</th><th>Peers</th><th>Reports</th><th>Actions</th></tr></thead><tbody id="rows"></tbody></table>
  <h2>Incident Detail &amp; Export</h2>
  <pre id="detail">Select an incident to inspect.</pre>
  <script src="/diag/admin/app.js"></script>
</body>
</html>`;
}

export function renderDiagAdminAppJs() {
  return `"use strict";
const tokEl = document.getElementById("tok");
const verEl = document.getElementById("ver");
const catEl = document.getElementById("cat");
const sevEl = document.getElementById("sev");
const sidEl = document.getElementById("sid");
const summaryEl = document.getElementById("summary");
const rowsEl = document.getElementById("rows");
const detailEl = document.getElementById("detail");
const hdr = () => ({ "X-Epilod-Diag-Admin": tokEl.value });

function makeCell(text) {
  const td = document.createElement("td");
  td.textContent = text == null ? "" : String(text);
  return td;
}

async function loadAll() {
  const s = await fetch("/diag/admin/summary", { headers: hdr() }).then((r) => r.json());
  if (!s.ok) {
    summaryEl.textContent = s.error || "Unauthorized";
    rowsEl.replaceChildren();
    return;
  }
  summaryEl.textContent = "Total: " + s.totalReports + " | Error/Fatal: " + s.criticalOrErrorReports;
  const q = new URLSearchParams();
  if (verEl.value) q.set("version", verEl.value);
  if (catEl.value) q.set("category", catEl.value);
  if (sevEl.value) q.set("severity", sevEl.value);
  if (sidEl.value) {
    if (sidEl.value.startsWith("inc_")) q.set("incidentId", sidEl.value);
    else q.set("sessionId", sidEl.value);
  }
  const d = await fetch("/diag/admin/incidents?" + q.toString(), { headers: hdr() }).then((r) => r.json());
  const frag = document.createDocumentFragment();
  for (const inc of d.incidents || []) {
    const tr = document.createElement("tr");
    tr.appendChild(makeCell(inc.incident_id));
    tr.appendChild(makeCell(inc.session_id));
    tr.appendChild(makeCell(inc.subsystem));
    tr.appendChild(makeCell(inc.max_severity));
    tr.appendChild(makeCell(inc.origin_classification));
    tr.appendChild(makeCell(inc.participant_count));
    tr.appendChild(makeCell(inc.report_count));
    const actTd = document.createElement("td");
    const inspectBtn = document.createElement("button");
    inspectBtn.type = "button";
    inspectBtn.textContent = "Inspect";
    inspectBtn.addEventListener("click", () => viewInc(String(inc.incident_id || "")));
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "danger";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => delInc(String(inc.incident_id || "")));
    actTd.appendChild(inspectBtn);
    actTd.appendChild(document.createTextNode(" "));
    actTd.appendChild(delBtn);
    tr.appendChild(actTd);
    frag.appendChild(tr);
  }
  rowsEl.replaceChildren(frag);
}

async function viewInc(id) {
  const d = await fetch("/diag/admin/incident?id=" + encodeURIComponent(id), { headers: hdr() }).then((r) => r.json());
  detailEl.textContent = JSON.stringify(d, null, 2);
}

async function delInc(id) {
  await fetch("/diag/admin/incident?id=" + encodeURIComponent(id), { method: "DELETE", headers: hdr() });
  await loadAll();
}

document.getElementById("loadBtn").addEventListener("click", loadAll);
`;
}
