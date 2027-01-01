import { ensureAnalyticsSchema } from "./telemetry.js";

export const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/i;

export const VALID_BADGE_TIERS = new Set([
  "none",
  "verified",
  "og_beta",
  "founder",
  "vip",
  "early_supporter",
  "staff",
]);

export const BADGE_DEFAULTS = {
  verified: "Verified",
  og_beta: "Beta Verified",
  founder: "Founder",
  vip: "VIP",
  early_supporter: "Early Supporter",
  staff: "Staff",
};

/**
 * Built-in default badges mirrored from the desktop app's legacy static registry
 * (`src/lib/verifiedUsers.ts`). An explicit row in `watcher_controls` (including
 * `badge_tier = 'none'`) always takes precedence over these defaults.
 */
export const BUILT_IN_DEFAULT_BADGES = Object.freeze({
  // Mkawy
  w_8cb3eab1426e98babcc3aaf6: Object.freeze({ badgeTier: "verified", badgeLabel: "" }),
  w_049b9c6d7e8266046c77da93: Object.freeze({ badgeTier: "verified", badgeLabel: "" }),
  // Engy
  w_c6a71f08453822e4433e142d: Object.freeze({ badgeTier: "verified", badgeLabel: "" }),
  w_1296659504133c1256400cce: Object.freeze({ badgeTier: "verified", badgeLabel: "" }),
  // Haneen (Haneen#3194)
  w_314b0999751943e317ee1d94: Object.freeze({ badgeTier: "og_beta", badgeLabel: "" }),
  // MAHMOUD (MAHMOUD#2514)
  w_89479710ab2f6e1a941d90d6: Object.freeze({ badgeTier: "og_beta", badgeLabel: "" }),
});

export function getBuiltInDefaultBadge(watcherId) {
  const cleanId = normalizeWatcherId(watcherId);
  if (!cleanId) return null;
  const def = BUILT_IN_DEFAULT_BADGES[cleanId];
  return def ? { badgeTier: def.badgeTier, badgeLabel: def.badgeLabel } : null;
}

function clampText(raw, maxLen) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function clampMultiline(raw, maxLen) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, "")
    .trim()
    .slice(0, maxLen);
}

export function normalizeWatcherId(raw) {
  const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return WATCHER_ID_RE.test(clean) ? clean : "";
}

export function normalizeWatcherControlsRow(row, nowMs = Date.now()) {
  if (!row || typeof row !== "object") {
    return {
      watcherId: "",
      badgeTier: "none",
      badgeLabel: "",
      status: "active",
      banReason: "",
      banExpiresAtMs: null,
      voiceMuted: false,
      chatMuted: false,
      adminNote: "",
      updatedBy: "",
      updatedAtMs: 0,
    };
  }
  const rawTier = String(row.badge_tier ?? row.badgeTier ?? "none").trim().toLowerCase();
  const badgeTier = VALID_BADGE_TIERS.has(rawTier) ? rawTier : "none";
  const badgeLabel =
    badgeTier === "none" ? "" : clampText(row.badge_label ?? row.badgeLabel ?? "", 32);

  let status = String(row.status || "active").trim().toLowerCase();
  if (status !== "banned" && status !== "suspended" && status !== "active") {
    status = "active";
  }

  const rawExp = row.ban_expires_at_ms ?? row.banExpiresAtMs;
  let banExpiresAtMs =
    rawExp !== null && rawExp !== undefined && Number.isFinite(Number(rawExp)) && Number(rawExp) > 0
      ? Math.floor(Number(rawExp))
      : null;
  let banReason = clampText(row.ban_reason ?? row.banReason ?? "", 200);

  if (status === "suspended" && banExpiresAtMs && banExpiresAtMs <= nowMs) {
    status = "active";
    banReason = "";
    banExpiresAtMs = null;
  } else if (status === "active") {
    banReason = "";
    banExpiresAtMs = null;
  } else if (status === "banned") {
    banExpiresAtMs = null;
  }

  return {
    watcherId: String(row.watcher_id ?? row.watcherId ?? "").trim().toLowerCase(),
    badgeTier,
    badgeLabel,
    status,
    banReason,
    banExpiresAtMs,
    voiceMuted: Boolean(Number(row.voice_muted ?? row.voiceMuted ?? 0)),
    chatMuted: Boolean(Number(row.chat_muted ?? row.chatMuted ?? 0)),
    adminNote: clampMultiline(row.admin_note ?? row.adminNote ?? "", 400),
    updatedBy: clampText(row.updated_by ?? row.updatedBy ?? "", 160),
    updatedAtMs: Number(row.updated_at_ms ?? row.updatedAtMs ?? 0) || 0,
  };
}

export function toPublicControls(controls) {
  const c = controls || {};
  const tier = VALID_BADGE_TIERS.has(String(c.badgeTier || "none")) ? String(c.badgeTier) : "none";
  return {
    badgeTier: tier,
    badgeLabel: tier === "none" ? "" : clampText(c.badgeLabel || "", 32),
    status: c.status === "banned" || c.status === "suspended" ? c.status : "active",
    banReason: c.status === "active" ? "" : clampText(c.banReason || "", 200),
    banExpiresAtMs: c.status === "suspended" && c.banExpiresAtMs ? Number(c.banExpiresAtMs) : null,
    voiceMuted: Boolean(c.voiceMuted),
    chatMuted: Boolean(c.chatMuted),
  };
}

export async function getWatcherControls(db, watcherId, nowMs = Date.now()) {
  const cleanId = normalizeWatcherId(watcherId);
  if (!cleanId) return normalizeWatcherControlsRow(null, nowMs);
  await ensureAnalyticsSchema(db);
  const row = await db
    .prepare("SELECT * FROM watcher_controls WHERE watcher_id = ?")
    .bind(cleanId)
    .first();
  if (!row) {
    const def = getBuiltInDefaultBadge(cleanId);
    return {
      ...normalizeWatcherControlsRow(null, nowMs),
      watcherId: cleanId,
      badgeTier: def ? def.badgeTier : "none",
      badgeLabel: def ? def.badgeLabel : "",
    };
  }
  return normalizeWatcherControlsRow(row, nowMs);
}

export async function getAllWatcherControlsMap(db, nowMs = Date.now()) {
  await ensureAnalyticsSchema(db);
  const map = new Map();
  let rows = [];
  try {
    const res = await db.prepare("SELECT * FROM watcher_controls").all();
    rows = res?.results || [];
  } catch {
    return map;
  }
  for (const r of rows) {
    const norm = normalizeWatcherControlsRow(r, nowMs);
    if (norm.watcherId) {
      map.set(norm.watcherId, norm);
    }
  }
  for (const [wid, def] of Object.entries(BUILT_IN_DEFAULT_BADGES)) {
    if (!map.has(wid)) {
      map.set(
        wid,
        normalizeWatcherControlsRow(
          { watcher_id: wid, badge_tier: def.badgeTier, badge_label: def.badgeLabel },
          nowMs
        )
      );
    }
  }
  return map;
}

export async function getWatcherAuditHistory(db, watcherId, limit = 15) {
  const cleanId = normalizeWatcherId(watcherId);
  if (!cleanId) return [];
  await ensureAnalyticsSchema(db);
  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 15)));
  const res = await db
    .prepare(
      `SELECT id, ts_ms, actor_email, action, target, detail
       FROM admin_audit_log
       WHERE target = ?
       ORDER BY ts_ms DESC
       LIMIT ?`
    )
    .bind(cleanId, safeLimit)
    .all();
  return (res?.results || []).map((r) => ({
    id: Number(r.id || 0),
    tsMs: Number(r.ts_ms || 0),
    actorEmail: String(r.actor_email || ""),
    action: String(r.action || ""),
    target: String(r.target || ""),
    detail: String(r.detail || ""),
  }));
}

async function upsertWatcherControls(db, controls, actorEmail, nowMs) {
  await db
    .prepare(
      `INSERT INTO watcher_controls (
        watcher_id, badge_tier, badge_label, status, ban_reason, ban_expires_at_ms,
        voice_muted, chat_muted, admin_note, updated_by, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(watcher_id) DO UPDATE SET
        badge_tier = excluded.badge_tier,
        badge_label = excluded.badge_label,
        status = excluded.status,
        ban_reason = excluded.ban_reason,
        ban_expires_at_ms = excluded.ban_expires_at_ms,
        voice_muted = excluded.voice_muted,
        chat_muted = excluded.chat_muted,
        admin_note = excluded.admin_note,
        updated_by = excluded.updated_by,
        updated_at_ms = excluded.updated_at_ms`
    )
    .bind(
      controls.watcherId,
      controls.badgeTier,
      controls.badgeLabel,
      controls.status,
      controls.banReason,
      controls.banExpiresAtMs,
      controls.voiceMuted ? 1 : 0,
      controls.chatMuted ? 1 : 0,
      controls.adminNote,
      clampText(actorEmail || "", 160),
      nowMs
    )
    .run();
}

async function writeModerationAudit(db, { nowMs, actorEmail, action, watcherId, ipHash, detail }) {
  try {
    await db
      .prepare(
        `INSERT INTO admin_audit_log (ts_ms, actor_email, action, target, ip_hash, detail)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(
        nowMs,
        clampText(actorEmail || "", 160),
        clampText(action || "", 64),
        watcherId,
        clampText(ipHash || "", 64),
        clampText(detail || "", 400)
      )
      .run();
  } catch {}
}

function getPresenceStub(env, watcherId) {
  if (!env?.PRESENCE) return null;
  try {
    if (typeof env.PRESENCE.getByName === "function") {
      return env.PRESENCE.getByName(watcherId);
    }
    if (typeof env.PRESENCE.idFromName === "function" && typeof env.PRESENCE.get === "function") {
      return env.PRESENCE.get(env.PRESENCE.idFromName(watcherId));
    }
  } catch {}
  return null;
}

export async function applyWatcherAction(
  db,
  env,
  { watcherId, actorEmail = "", ipHash = "", action = "", payload = {}, nowMs = Date.now() }
) {
  const cleanId = normalizeWatcherId(watcherId);
  if (!cleanId) {
    return { status: 400, body: { ok: false, error: "Invalid watcher ID" } };
  }
  const act = String(action || "").trim().toLowerCase();
  if (!act) {
    return { status: 400, body: { ok: false, error: "Missing action" } };
  }

  await ensureAnalyticsSchema(db);
  const current = await getWatcherControls(db, cleanId, nowMs);
  const stub = getPresenceStub(env, cleanId);
  const safePayload = payload && typeof payload === "object" ? payload : {};

  if (act === "set_badge") {
    const rawTier = String(safePayload.badgeTier ?? "none").trim().toLowerCase();
    if (!VALID_BADGE_TIERS.has(rawTier)) {
      return { status: 400, body: { ok: false, error: "Invalid badge tier" } };
    }
    const badgeLabel = rawTier === "none" ? "" : clampText(safePayload.badgeLabel || "", 32);
    const next = {
      ...current,
      watcherId: cleanId,
      badgeTier: rawTier,
      badgeLabel,
      updatedBy: actorEmail,
      updatedAtMs: nowMs,
    };
    await upsertWatcherControls(db, next, actorEmail, nowMs);
    if (stub && typeof stub.adminSetControls === "function") {
      try {
        await stub.adminSetControls(toPublicControls(next));
      } catch {}
    }
    const detail =
      rawTier === "none"
        ? "Removed badge"
        : `Set badge to ${BADGE_DEFAULTS[rawTier] || rawTier}${badgeLabel ? ` (${badgeLabel})` : ""}`;
    await writeModerationAudit(db, {
      nowMs,
      actorEmail,
      action: "watcher.badge",
      watcherId: cleanId,
      ipHash,
      detail,
    });
    return { status: 200, body: { ok: true, action: act, controls: next, message: detail } };
  }

  if (act === "kick") {
    const reason = clampText(safePayload.reason || "", 160);
    let kickedSockets = 0;
    if (stub && typeof stub.adminKick === "function") {
      try {
        const res = await stub.adminKick(reason);
        kickedSockets = Number(res?.kickedSockets || 0);
      } catch {}
    }
    const detail = reason ? `Kicked live session: ${reason}` : "Kicked live session";
    await writeModerationAudit(db, {
      nowMs,
      actorEmail,
      action: "watcher.kick",
      watcherId: cleanId,
      ipHash,
      detail: `${detail} (${kickedSockets} socket${kickedSockets === 1 ? "" : "s"})`,
    });
    return {
      status: 200,
      body: {
        ok: true,
        action: act,
        kickedSockets,
        controls: current,
        message: kickedSockets > 0 ? `Disconnected ${kickedSockets} active session(s)` : "No active presence session found",
      },
    };
  }

  if (act === "ban") {
    const rawHours = safePayload.durationHours;
    const durationHours =
      rawHours === null || rawHours === undefined || rawHours === "" || Number(rawHours) === 0
        ? 0
        : Math.floor(Number(rawHours));
    if (!Number.isFinite(durationHours) || durationHours < 0 || durationHours > 8760) {
      return { status: 400, body: { ok: false, error: "Invalid suspension duration" } };
    }
    const reason = clampText(safePayload.reason || "", 200);
    const isPerm = durationHours === 0;
    const next = {
      ...current,
      watcherId: cleanId,
      status: isPerm ? "banned" : "suspended",
      banReason: reason,
      banExpiresAtMs: isPerm ? null : nowMs + durationHours * 3_600_000,
      updatedBy: actorEmail,
      updatedAtMs: nowMs,
    };
    await upsertWatcherControls(db, next, actorEmail, nowMs);
    if (stub && typeof stub.adminSetControls === "function") {
      try {
        await stub.adminSetControls(toPublicControls(next));
      } catch {}
    }
    const auditAction = isPerm ? "watcher.ban" : "watcher.suspend";
    const durLabel = isPerm ? "permanent" : `${durationHours}h`;
    const detail = `${isPerm ? "Banned permanently" : `Suspended for ${durLabel}`}${reason ? `: ${reason}` : ""}`;
    await writeModerationAudit(db, {
      nowMs,
      actorEmail,
      action: auditAction,
      watcherId: cleanId,
      ipHash,
      detail,
    });
    let ipBanResult = null;
    if (safePayload.banIp === true) {
      const instRow = await db
        .prepare("SELECT last_ip_hash, username FROM installs WHERE watcher_id = ? ORDER BY last_seen_ms DESC LIMIT 1")
        .bind(cleanId)
        .first();
      const targetIpHash = String(instRow?.last_ip_hash || "").trim().toLowerCase();
      if (IP_HASH_RE.test(targetIpHash)) {
        const ipRes = await createIpBan(db, env, {
          ipHash: targetIpHash,
          reason,
          durationHours,
          sourceWatcherId: cleanId,
          sourceUsername: String(instRow?.username || ""),
          actorEmail,
          actorIpHash: ipHash,
          skipKick: true,
          nowMs,
        });
        ipBanResult = ipRes?.body?.ban || null;
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        action: act,
        controls: next,
        ipBanned: Boolean(ipBanResult),
        message: ipBanResult ? `${detail} (+ network IP banned)` : detail,
      },
    };
  }

  if (act === "unban") {
    const next = {
      ...current,
      watcherId: cleanId,
      status: "active",
      banReason: "",
      banExpiresAtMs: null,
      updatedBy: actorEmail,
      updatedAtMs: nowMs,
    };
    await upsertWatcherControls(db, next, actorEmail, nowMs);
    if (stub && typeof stub.adminSetControls === "function") {
      try {
        await stub.adminSetControls(toPublicControls(next));
      } catch {}
    }
    const detail = "Lifted account restriction";
    await writeModerationAudit(db, {
      nowMs,
      actorEmail,
      action: "watcher.unban",
      watcherId: cleanId,
      ipHash,
      detail,
    });
    return { status: 200, body: { ok: true, action: act, controls: next, message: detail } };
  }

  if (act === "set_mute") {
    const voiceMuted =
      safePayload.voiceMuted !== undefined ? Boolean(safePayload.voiceMuted) : current.voiceMuted;
    const chatMuted =
      safePayload.chatMuted !== undefined ? Boolean(safePayload.chatMuted) : current.chatMuted;
    const next = {
      ...current,
      watcherId: cleanId,
      voiceMuted,
      chatMuted,
      updatedBy: actorEmail,
      updatedAtMs: nowMs,
    };
    await upsertWatcherControls(db, next, actorEmail, nowMs);
    if (stub && typeof stub.adminSetControls === "function") {
      try {
        await stub.adminSetControls(toPublicControls(next));
      } catch {}
    }
    const detail = `Voice ${voiceMuted ? "muted" : "unmuted"}, chat ${chatMuted ? "muted" : "unmuted"}`;
    await writeModerationAudit(db, {
      nowMs,
      actorEmail,
      action: "watcher.mute",
      watcherId: cleanId,
      ipHash,
      detail,
    });
    return { status: 200, body: { ok: true, action: act, controls: next, message: detail } };
  }

  if (act === "send_notice") {
    const message = clampMultiline(safePayload.message || "", 280);
    if (!message) {
      return { status: 400, body: { ok: false, error: "Notice message is required" } };
    }
    const title = clampText(safePayload.title || "", 64) || "Notice from Epilod";
    const severity = safePayload.severity === "warning" ? "warning" : "info";
    const notice = { title, message, severity, sentAt: nowMs };
    let delivery = "queued";
    let deliveredCount = 0;
    if (stub && typeof stub.adminSendNotice === "function") {
      try {
        const res = await stub.adminSendNotice(notice);
        delivery = res?.delivery === "live" ? "live" : "queued";
        deliveredCount = Number(res?.deliveredCount || 0);
      } catch {}
    }
    const detail = `Sent ${severity} notice (${delivery}): ${message.slice(0, 120)}`;
    await writeModerationAudit(db, {
      nowMs,
      actorEmail,
      action: "watcher.notice",
      watcherId: cleanId,
      ipHash,
      detail,
    });
    return {
      status: 200,
      body: {
        ok: true,
        action: act,
        delivery,
        deliveredCount,
        controls: current,
        message: delivery === "live" ? "Delivered live" : "Queued for next sign-in",
      },
    };
  }

  if (act === "reset_profile") {
    const resetName = Boolean(safePayload.resetName);
    const resetAvatar = Boolean(safePayload.resetAvatar);
    if (!resetName && !resetAvatar) {
      return { status: 400, body: { ok: false, error: "Specify resetName and/or resetAvatar" } };
    }
    if (stub && typeof stub.adminResetProfile === "function") {
      try {
        await stub.adminResetProfile({ resetName, resetAvatar });
      } catch {}
    }
    if (resetName && resetAvatar) {
      await db
        .prepare("UPDATE installs SET username = 'Watcher', avatar_id = 'snoo-violet' WHERE watcher_id = ?")
        .bind(cleanId)
        .run();
    } else if (resetName) {
      await db
        .prepare("UPDATE installs SET username = 'Watcher' WHERE watcher_id = ?")
        .bind(cleanId)
        .run();
    } else if (resetAvatar) {
      await db
        .prepare("UPDATE installs SET avatar_id = 'snoo-violet' WHERE watcher_id = ?")
        .bind(cleanId)
        .run();
    }
    const parts = [];
    if (resetName) parts.push("name");
    if (resetAvatar) parts.push("avatar");
    const detail = `Reset profile ${parts.join(" & ")}`;
    await writeModerationAudit(db, {
      nowMs,
      actorEmail,
      action: "watcher.reset_profile",
      watcherId: cleanId,
      ipHash,
      detail,
    });
    return {
      status: 200,
      body: {
        ok: true,
        action: act,
        resetName,
        resetAvatar,
        controls: current,
        message: detail,
      },
    };
  }

  if (act === "set_note") {
    const adminNote = clampMultiline(safePayload.adminNote || "", 400);
    const next = {
      ...current,
      watcherId: cleanId,
      adminNote,
      updatedBy: actorEmail,
      updatedAtMs: nowMs,
    };
    await upsertWatcherControls(db, next, actorEmail, nowMs);
    await writeModerationAudit(db, {
      nowMs,
      actorEmail,
      action: "watcher.note",
      watcherId: cleanId,
      ipHash,
      detail: adminNote ? "Updated private admin note" : "Cleared private admin note",
    });
    return {
      status: 200,
      body: { ok: true, action: act, controls: next, message: adminNote ? "Note saved" : "Note cleared" },
    };
  }

  return { status: 400, body: { ok: false, error: "Unsupported watcher action" } };
}

const IP_HASH_RE = /^[0-9a-f]{16}$/i;
const MAX_ONLINE_BROADCAST_FANOUT = 25;
const IP_BAN_CACHE_TTL_MS = 15_000;
const BROADCAST_CACHE_TTL_MS = 20_000;
const ipBanCache = new Map();
let activeBroadcastCache = { value: undefined, fetchedAt: 0 };

export function invalidateIpBanCache() {
  ipBanCache.clear();
}

export function invalidateBroadcastCache() {
  activeBroadcastCache = { value: undefined, fetchedAt: 0 };
}

export async function hashIpForBan(rawIp) {
  const clean = typeof rawIp === "string" ? rawIp.trim() : "";
  if (!clean) return "";
  const data = new TextEncoder().encode("epilod-ip-v1:" + clean);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function isIpHashBanned(db, ipHash, nowMs = Date.now()) {
  const clean = typeof ipHash === "string" ? ipHash.trim().toLowerCase() : "";
  if (!db || !IP_HASH_RE.test(clean)) return { banned: false };
  const cached = ipBanCache.get(clean);
  if (cached && nowMs - cached.fetchedAt < IP_BAN_CACHE_TTL_MS) {
    if (!cached.value.banned) return cached.value;
    if (cached.value.expiresAtMs && cached.value.expiresAtMs <= nowMs) {
      ipBanCache.delete(clean);
      return { banned: false };
    }
    return cached.value;
  }
  try {
    await ensureAnalyticsSchema(db);
    const row = await db
      .prepare("SELECT ip_hash, reason, expires_at_ms FROM ip_bans WHERE ip_hash = ?")
      .bind(clean)
      .first();
    if (!row) {
      const val = { banned: false };
      if (ipBanCache.size > 500) ipBanCache.clear();
      ipBanCache.set(clean, { value: val, fetchedAt: nowMs });
      return val;
    }
    const expMs = row.expires_at_ms ? Number(row.expires_at_ms) : null;
    if (expMs && expMs <= nowMs) {
      const val = { banned: false };
      ipBanCache.set(clean, { value: val, fetchedAt: nowMs });
      return val;
    }
    const val = {
      banned: true,
      reason: clampText(row.reason || "", 200),
      expiresAtMs: expMs,
    };
    if (ipBanCache.size > 500) ipBanCache.clear();
    ipBanCache.set(clean, { value: val, fetchedAt: nowMs });
    return val;
  } catch {
    return { banned: false };
  }
}

export async function listIpBans(db, nowMs = Date.now()) {
  if (!db) return [];
  try {
    await ensureAnalyticsSchema(db);
    const res = await db
      .prepare(
        `SELECT ip_hash, reason, source_watcher_id, source_username, expires_at_ms, created_by, created_at_ms
         FROM ip_bans
         WHERE expires_at_ms IS NULL OR expires_at_ms > ?
         ORDER BY created_at_ms DESC
         LIMIT 200`
      )
      .bind(nowMs)
      .all();
    return (res?.results || []).map((r) => ({
      ipHash: String(r.ip_hash || "").toLowerCase(),
      reason: String(r.reason || ""),
      sourceWatcherId: String(r.source_watcher_id || ""),
      sourceUsername: String(r.source_username || ""),
      expiresAtMs: r.expires_at_ms ? Number(r.expires_at_ms) : null,
      createdBy: String(r.created_by || ""),
      createdAtMs: Number(r.created_at_ms || 0),
    }));
  } catch {
    return [];
  }
}

export async function createIpBan(
  db,
  env,
  {
    ipHash = "",
    rawIp = "",
    reason = "",
    durationHours = 0,
    sourceWatcherId = "",
    sourceUsername = "",
    actorEmail = "",
    actorIpHash = "",
    skipKick = false,
    nowMs = Date.now(),
  } = {}
) {
  await ensureAnalyticsSchema(db);
  let targetHash = typeof ipHash === "string" ? ipHash.trim().toLowerCase() : "";
  if (!IP_HASH_RE.test(targetHash)) {
    const cleanRaw = typeof rawIp === "string" ? rawIp.trim() : "";
    if (cleanRaw && (cleanRaw.includes(".") || cleanRaw.includes(":"))) {
      targetHash = await hashIpForBan(cleanRaw);
    } else if (IP_HASH_RE.test(cleanRaw)) {
      targetHash = cleanRaw.toLowerCase();
    }
  }
  if (!IP_HASH_RE.test(targetHash)) {
    return { status: 400, body: { ok: false, error: "Provide a valid IP address or 16-char IP hash" } };
  }
  const durH =
    durationHours === null || durationHours === undefined || durationHours === "" || Number(durationHours) === 0
      ? 0
      : Math.floor(Number(durationHours));
  if (!Number.isFinite(durH) || durH < 0 || durH > 8760) {
    return { status: 400, body: { ok: false, error: "Invalid duration" } };
  }
  const cleanReason = clampText(reason || "", 200);
  const cleanSourceId = normalizeWatcherId(sourceWatcherId);
  const cleanSourceName = clampText(sourceUsername || "", 40);
  const expiresAtMs = durH === 0 ? null : nowMs + durH * 3_600_000;

  await db
    .prepare(
      `INSERT INTO ip_bans (
        ip_hash, reason, source_watcher_id, source_username, expires_at_ms, created_by, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ip_hash) DO UPDATE SET
        reason = excluded.reason,
        source_watcher_id = CASE WHEN excluded.source_watcher_id != '' THEN excluded.source_watcher_id ELSE ip_bans.source_watcher_id END,
        source_username = CASE WHEN excluded.source_username != '' THEN excluded.source_username ELSE ip_bans.source_username END,
        expires_at_ms = excluded.expires_at_ms,
        created_by = excluded.created_by,
        created_at_ms = excluded.created_at_ms`
    )
    .bind(targetHash, cleanReason, cleanSourceId, cleanSourceName, expiresAtMs, clampText(actorEmail || "", 160), nowMs)
    .run();

  invalidateIpBanCache();

  if (!skipKick && cleanSourceId) {
    const stub = getPresenceStub(env, cleanSourceId);
    if (stub && typeof stub.adminKick === "function") {
      try {
        await stub.adminKick(cleanReason || "Network banned by administrator");
      } catch {}
    }
  }

  const durLabel = durH === 0 ? "permanent" : `${durH}h`;
  await writeModerationAudit(db, {
    nowMs,
    actorEmail,
    action: "ip.ban",
    watcherId: cleanSourceId || targetHash,
    ipHash: actorIpHash,
    detail: `Banned IP ${targetHash.slice(0, 8)}… (${durLabel})${cleanReason ? `: ${cleanReason}` : ""}`,
  });

  return {
    status: 200,
    body: {
      ok: true,
      ban: {
        ipHash: targetHash,
        reason: cleanReason,
        sourceWatcherId: cleanSourceId,
        sourceUsername: cleanSourceName,
        expiresAtMs,
        createdBy: actorEmail,
        createdAtMs: nowMs,
      },
      message: `IP banned (${durLabel})`,
    },
  };
}

export async function deleteIpBan(db, { ipHash = "", actorEmail = "", actorIpHash = "", nowMs = Date.now() } = {}) {
  const clean = typeof ipHash === "string" ? ipHash.trim().toLowerCase() : "";
  if (!IP_HASH_RE.test(clean)) {
    return { status: 400, body: { ok: false, error: "Invalid IP hash" } };
  }
  await ensureAnalyticsSchema(db);
  await db.prepare("DELETE FROM ip_bans WHERE ip_hash = ?").bind(clean).run();
  invalidateIpBanCache();
  await writeModerationAudit(db, {
    nowMs,
    actorEmail,
    action: "ip.unban",
    watcherId: clean,
    ipHash: actorIpHash,
    detail: `Lifted IP ban ${clean.slice(0, 8)}…`,
  });
  return { status: 200, body: { ok: true, ipHash: clean, message: "IP ban lifted" } };
}

export async function getActiveBroadcast(db, nowMs = Date.now()) {
  if (!db) return null;
  if (
    activeBroadcastCache.value !== undefined &&
    nowMs - activeBroadcastCache.fetchedAt < BROADCAST_CACHE_TTL_MS
  ) {
    const val = activeBroadcastCache.value;
    if (val && val.expiresAtMs && val.expiresAtMs <= nowMs) {
      activeBroadcastCache = { value: null, fetchedAt: nowMs };
      return null;
    }
    return val;
  }
  try {
    await ensureAnalyticsSchema(db);
    const row = await db
      .prepare(
        `SELECT id, title, message, severity, active, expires_at_ms, delivered_live, created_by, created_at_ms
         FROM global_broadcasts
         WHERE active = 1 AND (expires_at_ms IS NULL OR expires_at_ms > ?)
         ORDER BY created_at_ms DESC
         LIMIT 1`
      )
      .bind(nowMs)
      .first();
    const val = row
      ? {
          id: String(row.id || ""),
          title: String(row.title || "Announcement"),
          message: String(row.message || ""),
          severity: row.severity === "warning" ? "warning" : "info",
          active: true,
          expiresAtMs: row.expires_at_ms ? Number(row.expires_at_ms) : null,
          deliveredLive: Number(row.delivered_live || 0),
          createdBy: String(row.created_by || ""),
          createdAtMs: Number(row.created_at_ms || 0),
        }
      : null;
    activeBroadcastCache = { value: val, fetchedAt: nowMs };
    return val;
  } catch {
    return null;
  }
}

export async function listBroadcasts(db, limit = 15, nowMs = Date.now()) {
  if (!db) return { active: null, broadcasts: [] };
  await ensureAnalyticsSchema(db);
  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 15)));
  const res = await db
    .prepare(
      `SELECT id, title, message, severity, active, expires_at_ms, delivered_live, created_by, created_at_ms
       FROM global_broadcasts
       ORDER BY created_at_ms DESC
       LIMIT ?`
    )
    .bind(safeLimit)
    .all();
  const broadcasts = (res?.results || []).map((r) => {
    const expMs = r.expires_at_ms ? Number(r.expires_at_ms) : null;
    const isActive = Boolean(Number(r.active || 0)) && (!expMs || expMs > nowMs);
    return {
      id: String(r.id || ""),
      title: String(r.title || "Announcement"),
      message: String(r.message || ""),
      severity: r.severity === "warning" ? "warning" : "info",
      active: isActive,
      expiresAtMs: expMs,
      deliveredLive: Number(r.delivered_live || 0),
      createdBy: String(r.created_by || ""),
      createdAtMs: Number(r.created_at_ms || 0),
    };
  });
  const active = broadcasts.find((b) => b.active) || null;
  return { active, broadcasts };
}

export async function createGlobalBroadcast(
  db,
  env,
  { title = "", message = "", severity = "info", durationHours = 24, actorEmail = "", ipHash = "", nowMs = Date.now() } = {}
) {
  await ensureAnalyticsSchema(db);
  const cleanMsg = clampMultiline(message || "", 280);
  if (!cleanMsg) {
    return { status: 400, body: { ok: false, error: "Broadcast message is required" } };
  }
  const cleanTitle = clampText(title || "", 64) || "Announcement";
  const cleanSeverity = severity === "warning" ? "warning" : "info";
  const durH = Math.max(1, Math.min(168, Math.floor(Number(durationHours) || 24)));
  const expiresAtMs = nowMs + durH * 3_600_000;

  const rnd = new Uint8Array(4);
  crypto.getRandomValues(rnd);
  const id = `bc_${Array.from(rnd, (b) => b.toString(16).padStart(2, "0")).join("")}`;

  await db.batch([
    db.prepare("UPDATE global_broadcasts SET active = 0 WHERE active = 1"),
    db
      .prepare(
        `INSERT INTO global_broadcasts (
          id, title, message, severity, active, expires_at_ms, delivered_live, created_by, created_at_ms
        ) VALUES (?, ?, ?, ?, 1, ?, 0, ?, ?)`
      )
      .bind(id, cleanTitle, cleanMsg, cleanSeverity, expiresAtMs, clampText(actorEmail || "", 160), nowMs),
  ]);

  let deliveredLive = 0;
  try {
    const onlineRes = await db
      .prepare("SELECT DISTINCT watcher_id FROM installs WHERE is_online = 1 AND watcher_id != '' LIMIT ?")
      .bind(MAX_ONLINE_BROADCAST_FANOUT)
      .all();
    const onlineIds = (onlineRes?.results || [])
      .map((r) => normalizeWatcherId(r.watcher_id))
      .filter(Boolean);
    if (onlineIds.length > 0 && env?.PRESENCE) {
      const results = await Promise.all(
        onlineIds.map(async (wid) => {
          const stub = getPresenceStub(env, wid);
          if (!stub || typeof stub.adminSendNotice !== "function") return 0;
          try {
            const res = await stub.adminSendNotice({
              broadcastId: id,
              title: cleanTitle,
              message: cleanMsg,
              severity: cleanSeverity,
              sentAt: nowMs,
            });
            return res?.delivery === "live" ? 1 : 0;
          } catch {
            return 0;
          }
        })
      );
      deliveredLive = results.reduce((a, b) => a + b, 0);
      if (deliveredLive > 0) {
        await db.prepare("UPDATE global_broadcasts SET delivered_live = ? WHERE id = ?").bind(deliveredLive, id).run();
      }
    }
  } catch {}

  invalidateBroadcastCache();

  await writeModerationAudit(db, {
    nowMs,
    actorEmail,
    action: "broadcast.send",
    watcherId: id,
    ipHash,
    detail: `Broadcast (${cleanSeverity}, ${durH}h, ${deliveredLive} live): ${cleanMsg.slice(0, 100)}`,
  });

  return {
    status: 200,
    body: {
      ok: true,
      broadcast: {
        id,
        title: cleanTitle,
        message: cleanMsg,
        severity: cleanSeverity,
        active: true,
        expiresAtMs,
        deliveredLive,
        createdBy: actorEmail,
        createdAtMs: nowMs,
      },
      message: deliveredLive > 0 ? `Sent to ${deliveredLive} online watcher(s)` : "Broadcast live for incoming watchers",
    },
  };
}

export async function cancelGlobalBroadcast(db, { id = "", actorEmail = "", ipHash = "", nowMs = Date.now() } = {}) {
  const cleanId = typeof id === "string" ? id.trim() : "";
  if (!/^bc_[0-9a-f]{8}$/i.test(cleanId)) {
    return { status: 400, body: { ok: false, error: "Invalid broadcast ID" } };
  }
  await ensureAnalyticsSchema(db);
  await db.prepare("UPDATE global_broadcasts SET active = 0 WHERE id = ?").bind(cleanId).run();
  invalidateBroadcastCache();
  await writeModerationAudit(db, {
    nowMs,
    actorEmail,
    action: "broadcast.cancel",
    watcherId: cleanId,
    ipHash,
    detail: `Ended broadcast ${cleanId}`,
  });
  return { status: 200, body: { ok: true, id: cleanId, message: "Broadcast ended" } };
}
