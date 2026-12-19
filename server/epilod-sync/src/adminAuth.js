import { constantTimeEqual } from "./diag.js";
import { ensureAnalyticsSchema } from "./telemetry.js";

export const OWNER_EMAIL = "ahmednazief@gmail.com";
export const SESSION_COOKIE_NAME = "epilod_admin_session";
const SESSION_TTL_MS = 7 * 86_400_000;
const SESSION_TTL_SEC = 7 * 86_400;
const MAX_LOGIN_FAILS = 5;
const LOCKOUT_MS = 15 * 60_000;
const PBKDF2_ITERATIONS = 100_000;
const MIN_PASSWORD_LEN = 10;
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const TEXT_ENCODER = new TextEncoder();

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  const clean = String(hex || "").trim().toLowerCase();
  if (!/^[0-9a-f]*$/.test(clean) || clean.length % 2 !== 0) return new Uint8Array(0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(String(text || "")));
  return bytesToHex(digest);
}

export function normalizeEmail(raw) {
  if (typeof raw !== "string") return "";
  const clean = raw.trim().toLowerCase();
  if (!clean || clean.length > 160 || !EMAIL_RE.test(clean)) return "";
  return clean;
}

export async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey("raw", TEXT_ENCODER.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key,
    256
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(bits)}`;
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== "string" || typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > 500_000) return false;
  const salt = hexToBytes(parts[2]);
  const expectedHex = parts[3];
  if (salt.length < 8 || expectedHex.length !== 64) return false;
  const key = await crypto.subtle.importKey("raw", TEXT_ENCODER.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    256
  );
  return constantTimeEqual(bytesToHex(bits), expectedHex);
}

export async function ensureOwnerSeeded(db, env, nowMs = Date.now()) {
  await ensureAnalyticsSchema(db);
  const owner = await db
    .prepare("SELECT email, role FROM admin_users WHERE email = ?")
    .bind(OWNER_EMAIL)
    .first();
  if (owner) return { ok: true };

  const initialPassword =
    typeof env?.ADMIN_INITIAL_PASSWORD === "string" ? env.ADMIN_INITIAL_PASSWORD.trim() : "";
  if (!initialPassword || initialPassword.length < 8) {
    return { ok: false, error: "Admin initial password not configured" };
  }

  const passwordHash = await hashPassword(initialPassword);
  await db
    .prepare(
      `INSERT OR IGNORE INTO admin_users (
        email, role, password_hash, must_change_password, created_at_ms, created_by
      ) VALUES (?, 'owner', ?, 1, ?, 'system')`
    )
    .bind(OWNER_EMAIL, passwordHash, nowMs)
    .run();

  return { ok: true };
}

export function buildSessionCookie(token, url, maxAgeSec = SESSION_TTL_SEC) {
  const isHttps = url.protocol === "https:";
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/admin",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

export function parseSessionCookie(request) {
  const cookieHeader = request.headers.get("Cookie") || "";
  if (!cookieHeader) return "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name === SESSION_COOKIE_NAME) {
      return part.slice(idx + 1).trim();
    }
  }
  return "";
}

export function checkCsrfOrigin(request, url) {
  const origin = request.headers.get("Origin");
  if (origin) {
    return origin.trim() === url.origin;
  }
  const fetchSite = (request.headers.get("Sec-Fetch-Site") || "").trim().toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }
  return true;
}

export async function logAudit(db, { actorEmail, action, target = null, ipHash = null, detail = null, nowMs = Date.now() }) {
  try {
    await db
      .prepare(
        "INSERT INTO admin_audit_log (ts_ms, actor_email, action, target, ip_hash, detail) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .bind(nowMs, String(actorEmail || "unknown"), String(action), target, ipHash, detail)
      .run();
  } catch {
    // Audit logging must not crash callers
  }
}

async function getLockoutState(db, ipHash, email, nowMs) {
  const keys = [`ip:${ipHash}`];
  if (email) keys.push(`email:${email}`);
  for (const key of keys) {
    const row = await db
      .prepare("SELECT fail_count, locked_until_ms FROM admin_login_attempts WHERE key = ?")
      .bind(key)
      .first();
    if (row && Number(row.locked_until_ms || 0) > nowMs) {
      return {
        locked: true,
        retryAfterSec: Math.max(1, Math.ceil((Number(row.locked_until_ms) - nowMs) / 1000)),
      };
    }
  }
  return { locked: false, retryAfterSec: 0 };
}

async function recordLoginFailure(db, ipHash, email, nowMs) {
  const keys = [`ip:${ipHash}`];
  if (email) keys.push(`email:${email}`);
  for (const key of keys) {
    const row = await db
      .prepare("SELECT fail_count, updated_at_ms FROM admin_login_attempts WHERE key = ?")
      .bind(key)
      .first();
    const prevCount = row && nowMs - Number(row.updated_at_ms || 0) < LOCKOUT_MS ? Number(row.fail_count || 0) : 0;
    const nextCount = prevCount + 1;
    const lockedUntil = nextCount >= MAX_LOGIN_FAILS ? nowMs + LOCKOUT_MS : 0;
    await db
      .prepare(
        `INSERT INTO admin_login_attempts (key, fail_count, locked_until_ms, updated_at_ms)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          fail_count = excluded.fail_count,
          locked_until_ms = excluded.locked_until_ms,
          updated_at_ms = excluded.updated_at_ms`
      )
      .bind(key, nextCount, lockedUntil, nowMs)
      .run();
  }
}

async function clearLoginFailures(db, ipHash, email) {
  const batch = [db.prepare("DELETE FROM admin_login_attempts WHERE key = ?").bind(`ip:${ipHash}`)];
  if (email) {
    batch.push(db.prepare("DELETE FROM admin_login_attempts WHERE key = ?").bind(`email:${email}`));
  }
  await db.batch(batch);
}

export async function authenticateAdminSession(request, env, url, nowMs = Date.now()) {
  const db = env?.ANALYTICS_DB;
  if (!db) return { ok: false, status: 503, error: "Analytics database not configured" };
  await ensureAnalyticsSchema(db);
  const token = parseSessionCookie(request);
  if (!token || !/^[0-9a-f]{64}$/i.test(token)) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.token_hash, s.email, s.expires_at_ms, u.role, u.must_change_password
      FROM admin_sessions s
      JOIN admin_users u ON u.email = s.email
      WHERE s.token_hash = ?`
    )
    .bind(tokenHash)
    .first();

  if (!row || Number(row.expires_at_ms || 0) <= nowMs) {
    if (row) {
      await db.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").bind(tokenHash).run();
    }
    return { ok: false, status: 401, error: "Session expired" };
  }

  let refreshedCookie = null;
  if (Number(row.expires_at_ms) - nowMs < SESSION_TTL_MS / 2) {
    const newExp = nowMs + SESSION_TTL_MS;
    await db
      .prepare("UPDATE admin_sessions SET expires_at_ms = ?, last_seen_ms = ? WHERE token_hash = ?")
      .bind(newExp, nowMs, tokenHash)
      .run();
    refreshedCookie = buildSessionCookie(token, url, SESSION_TTL_SEC);
  } else {
    await db.prepare("UPDATE admin_sessions SET last_seen_ms = ? WHERE token_hash = ?").bind(nowMs, tokenHash).run();
  }

  return {
    ok: true,
    user: {
      email: String(row.email),
      role: String(row.role),
      mustChangePassword: Boolean(row.must_change_password),
    },
    tokenHash,
    refreshedCookie,
  };
}

export async function handleAdminLogin(request, env, url, ipHash, nowMs = Date.now()) {
  const db = env?.ANALYTICS_DB;
  if (!db) return { status: 503, body: { ok: false, error: "Analytics database not configured" } };
  const seeded = await ensureOwnerSeeded(db, env, nowMs);
  if (!seeded.ok) {
    return { status: 503, body: { ok: false, error: seeded.error } };
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, body: { ok: false, error: "Invalid JSON" } };
  }

  const email = normalizeEmail(body?.email);
  const password = typeof body?.password === "string" ? body.password : "";
  const lock = await getLockoutState(db, ipHash, email, nowMs);
  if (lock.locked) {
    await logAudit(db, {
      actorEmail: email || "unknown",
      action: "login_locked",
      ipHash,
      detail: `retryAfter=${lock.retryAfterSec}s`,
      nowMs,
    });
    return {
      status: 429,
      headers: { "Retry-After": String(lock.retryAfterSec) },
      body: { ok: false, error: `Too many failed attempts. Try again in ${Math.ceil(lock.retryAfterSec / 60)} min.` },
    };
  }

  if (!email || !password) {
    await recordLoginFailure(db, ipHash, email, nowMs);
    return { status: 401, body: { ok: false, error: "Invalid email or password" } };
  }

  const user = await db
    .prepare("SELECT email, role, password_hash, must_change_password FROM admin_users WHERE email = ?")
    .bind(email)
    .first();

  const valid = user ? await verifyPassword(password, String(user.password_hash)) : false;
  if (!valid) {
    await recordLoginFailure(db, ipHash, email, nowMs);
    await logAudit(db, {
      actorEmail: email,
      action: "login_failed",
      ipHash,
      detail: user ? "bad_password" : "not_allowlisted",
      nowMs,
    });
    return { status: 401, body: { ok: false, error: "Access denied: invalid credentials or email not allowlisted" } };
  }

  await clearLoginFailures(db, ipHash, email);

  const tokenBytes = new Uint8Array(32);
  crypto.getRandomValues(tokenBytes);
  const rawToken = bytesToHex(tokenBytes);
  const tokenHash = await sha256Hex(rawToken);
  const ua = String(request.headers.get("User-Agent") || "").slice(0, 180);

  await db.batch([
    db
      .prepare(
        "INSERT INTO admin_sessions (token_hash, email, created_at_ms, expires_at_ms, last_seen_ms, user_agent, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(tokenHash, email, nowMs, nowMs + SESSION_TTL_MS, nowMs, ua, ipHash),
    db.prepare("UPDATE admin_users SET last_login_ms = ? WHERE email = ?").bind(nowMs, email),
    db.prepare("DELETE FROM admin_sessions WHERE expires_at_ms < ?").bind(nowMs),
  ]);

  await logAudit(db, { actorEmail: email, action: "login_success", ipHash, nowMs });

  return {
    status: 200,
    cookie: buildSessionCookie(rawToken, url, SESSION_TTL_SEC),
    body: {
      ok: true,
      user: {
        email: String(user.email),
        role: String(user.role),
        mustChangePassword: Boolean(user.must_change_password),
      },
    },
  };
}

export async function handleAdminLogout(request, env, url, ipHash, allDevices = false, nowMs = Date.now()) {
  const db = env?.ANALYTICS_DB;
  if (!db) return { status: 503, body: { ok: false, error: "Analytics database not configured" } };
  const auth = await authenticateAdminSession(request, env, url, nowMs);
  if (auth.ok) {
    if (allDevices) {
      if (auth.user.role === "owner") {
        await db.prepare("DELETE FROM admin_sessions").run();
        await logAudit(db, { actorEmail: auth.user.email, action: "logout_all_global", ipHash, nowMs });
      } else {
        await db.prepare("DELETE FROM admin_sessions WHERE email = ?").bind(auth.user.email).run();
        await logAudit(db, { actorEmail: auth.user.email, action: "logout_all_self", ipHash, nowMs });
      }
    } else {
      await db.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").bind(auth.tokenHash).run();
      await logAudit(db, { actorEmail: auth.user.email, action: "logout", ipHash, nowMs });
    }
  }
  return {
    status: 200,
    cookie: buildSessionCookie("", url, 0),
    body: { ok: true },
  };
}

export async function handleChangePassword(request, env, auth, ipHash, nowMs = Date.now()) {
  const db = env.ANALYTICS_DB;
  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, body: { ok: false, error: "Invalid JSON" } };
  }
  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";
  if (newPassword.length < MIN_PASSWORD_LEN || newPassword.length > 128) {
    return { status: 400, body: { ok: false, error: `New password must be ${MIN_PASSWORD_LEN}..128 characters` } };
  }
  const row = await db
    .prepare("SELECT password_hash FROM admin_users WHERE email = ?")
    .bind(auth.user.email)
    .first();
  if (!row || !(await verifyPassword(currentPassword, String(row.password_hash)))) {
    await logAudit(db, { actorEmail: auth.user.email, action: "password_change_failed", ipHash, nowMs });
    return { status: 401, body: { ok: false, error: "Current password is incorrect" } };
  }
  const nextHash = await hashPassword(newPassword);
  await db.batch([
    db
      .prepare("UPDATE admin_users SET password_hash = ?, must_change_password = 0 WHERE email = ?")
      .bind(nextHash, auth.user.email),
    db
      .prepare("DELETE FROM admin_sessions WHERE email = ? AND token_hash != ?")
      .bind(auth.user.email, auth.tokenHash),
  ]);
  await logAudit(db, { actorEmail: auth.user.email, action: "password_changed", ipHash, nowMs });
  return { status: 200, body: { ok: true } };
}

export async function handleListAdminUsers(db) {
  const [usersRes, auditRes, sessionsRes] = await Promise.all([
    db
      .prepare(
        "SELECT email, role, must_change_password, created_at_ms, created_by, last_login_ms FROM admin_users ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at_ms ASC"
      )
      .all(),
    db
      .prepare("SELECT id, ts_ms, actor_email, action, target, detail FROM admin_audit_log ORDER BY ts_ms DESC LIMIT 50")
      .all(),
    db.prepare("SELECT email, COUNT(*) AS cnt FROM admin_sessions GROUP BY email").all(),
  ]);

  const sessMap = new Map();
  for (const s of sessionsRes.results || []) {
    sessMap.set(String(s.email), Number(s.cnt || 0));
  }

  return {
    ok: true,
    users: (usersRes.results || []).map((u) => ({
      email: String(u.email),
      role: String(u.role),
      mustChangePassword: Boolean(u.must_change_password),
      createdAtMs: Number(u.created_at_ms || 0),
      createdBy: u.created_by ? String(u.created_by) : null,
      lastLoginMs: u.last_login_ms ? Number(u.last_login_ms) : null,
      activeSessions: sessMap.get(String(u.email)) || 0,
    })),
    auditLog: (auditRes.results || []).map((a) => ({
      id: Number(a.id),
      tsMs: Number(a.ts_ms),
      actorEmail: String(a.actor_email),
      action: String(a.action),
      target: a.target ? String(a.target) : null,
      detail: a.detail ? String(a.detail) : null,
    })),
  };
}

export async function handleAddAdminUser(request, env, auth, ipHash, nowMs = Date.now()) {
  if (auth.user.role !== "owner") {
    return { status: 403, body: { ok: false, error: "Only the Owner can add admin emails" } };
  }
  const db = env.ANALYTICS_DB;
  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, body: { ok: false, error: "Invalid JSON" } };
  }
  const email = normalizeEmail(body?.email);
  const tempPassword = typeof body?.password === "string" ? body.password : "";
  if (!email) {
    return { status: 400, body: { ok: false, error: "Valid email address is required" } };
  }
  if (tempPassword.length < MIN_PASSWORD_LEN || tempPassword.length > 128) {
    return { status: 400, body: { ok: false, error: `Initial password must be ${MIN_PASSWORD_LEN}..128 characters` } };
  }
  const existing = await db.prepare("SELECT email FROM admin_users WHERE email = ?").bind(email).first();
  if (existing) {
    return { status: 409, body: { ok: false, error: "This email already has admin access" } };
  }
  const passwordHash = await hashPassword(tempPassword);
  await db
    .prepare(
      `INSERT INTO admin_users (email, role, password_hash, must_change_password, created_at_ms, created_by)
      VALUES (?, 'admin', ?, 1, ?, ?)`
    )
    .bind(email, passwordHash, nowMs, auth.user.email)
    .run();

  await logAudit(db, {
    actorEmail: auth.user.email,
    action: "admin_added",
    target: email,
    ipHash,
    nowMs,
  });

  return { status: 200, body: { ok: true, email } };
}

export async function handleResetAdminUserPassword(request, env, auth, ipHash, nowMs = Date.now()) {
  if (auth.user.role !== "owner") {
    return { status: 403, body: { ok: false, error: "Only the Owner can reset another admin's password" } };
  }
  const db = env.ANALYTICS_DB;
  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, body: { ok: false, error: "Invalid JSON" } };
  }
  const email = normalizeEmail(body?.email);
  const nextPassword = typeof body?.password === "string" ? body.password : "";
  if (!email || nextPassword.length < MIN_PASSWORD_LEN || nextPassword.length > 128) {
    return { status: 400, body: { ok: false, error: `Valid email and password (${MIN_PASSWORD_LEN}+ chars) required` } };
  }
  const target = await db.prepare("SELECT email, role FROM admin_users WHERE email = ?").bind(email).first();
  if (!target) {
    return { status: 404, body: { ok: false, error: "Admin email not found" } };
  }
  if (target.role === "owner") {
    return { status: 400, body: { ok: false, error: "Use Change My Password for the owner account" } };
  }
  const passwordHash = await hashPassword(nextPassword);
  await db.batch([
    db
      .prepare("UPDATE admin_users SET password_hash = ?, must_change_password = 1 WHERE email = ?")
      .bind(passwordHash, email),
    db.prepare("DELETE FROM admin_sessions WHERE email = ?").bind(email),
  ]);
  await logAudit(db, {
    actorEmail: auth.user.email,
    action: "admin_password_reset",
    target: email,
    ipHash,
    nowMs,
  });
  return { status: 200, body: { ok: true } };
}

export async function handleDeleteAdminUser(request, env, auth, url, ipHash, nowMs = Date.now()) {
  if (auth.user.role !== "owner") {
    return { status: 403, body: { ok: false, error: "Only the Owner can remove admin emails" } };
  }
  const db = env.ANALYTICS_DB;
  let targetRaw = url.searchParams.get("email") || "";
  if (!targetRaw) {
    try {
      const body = await request.json();
      targetRaw = body?.email || "";
    } catch {
      targetRaw = "";
    }
  }
  const email = normalizeEmail(targetRaw);
  if (!email) {
    return { status: 400, body: { ok: false, error: "Valid email is required" } };
  }
  const target = await db.prepare("SELECT email, role FROM admin_users WHERE email = ?").bind(email).first();
  if (!target) {
    return { status: 404, body: { ok: false, error: "Admin email not found" } };
  }
  if (target.role === "owner" || email === OWNER_EMAIL) {
    return { status: 400, body: { ok: false, error: "Owner account cannot be deleted" } };
  }
  await db.batch([
    db.prepare("DELETE FROM admin_sessions WHERE email = ?").bind(email),
    db.prepare("DELETE FROM admin_users WHERE email = ?").bind(email),
  ]);
  await logAudit(db, {
    actorEmail: auth.user.email,
    action: "admin_removed",
    target: email,
    ipHash,
    nowMs,
  });
  return { status: 200, body: { ok: true } };
}
