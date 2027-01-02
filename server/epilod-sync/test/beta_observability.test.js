import { SELF, env } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { ensureOwnerSeeded, OWNER_EMAIL } from "../src/adminAuth.js";
import { ensureAnalyticsSchema } from "../src/telemetry.js";
import {
  deleteBetaIssue,
  ensureBetaObservabilitySchema,
  flushCfUsageCounters,
  getCfQuotaSummary,
  recordBetaIssue,
} from "../src/betaObservability.js";

const TEST_OWNER_PW = "OwnerStrongPass!2026";
// Valid 1x1 transparent PNG base64
const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function cleanTables() {
  await ensureAnalyticsSchema(env.ANALYTICS_DB);
  await ensureBetaObservabilitySchema(env.ANALYTICS_DB);
  await env.ANALYTICS_DB.batch([
    env.ANALYTICS_DB.prepare("DELETE FROM admin_sessions"),
    env.ANALYTICS_DB.prepare("DELETE FROM admin_login_attempts"),
    env.ANALYTICS_DB.prepare("DELETE FROM admin_audit_log"),
    env.ANALYTICS_DB.prepare("DELETE FROM admin_users"),
    env.ANALYTICS_DB.prepare("DELETE FROM daily_install_activity"),
    env.ANALYTICS_DB.prepare("DELETE FROM beta_issues"),
    env.ANALYTICS_DB.prepare("DELETE FROM cf_usage_hourly"),
    env.ANALYTICS_DB.prepare("DELETE FROM session_network_usage"),
  ]);
}

async function loginAsOwner() {
  await ensureOwnerSeeded(env.ANALYTICS_DB, { ADMIN_INITIAL_PASSWORD: TEST_OWNER_PW });
  const res = await SELF.fetch("https://epilod.anvum.com/admin/api/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://epilod.anvum.com",
      "CF-Connecting-IP": "198.51.100.77",
    },
    body: JSON.stringify({ email: OWNER_EMAIL, password: TEST_OWNER_PW }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("Set-Cookie") || "";
  const m = setCookie.match(/epilod_admin_session=([^;]+)/);
  return m ? `epilod_admin_session=${m[1]}` : "";
}

describe("Beta Observability, Bug Capture & Quota Lab", () => {
  beforeEach(async () => {
    await cleanTables();
  });

  it("enforces X-Epilod-App, deduplicates auto_error/visual_anomaly, and rejects invalid screenshots", async () => {
    const unauthRes = await SELF.fetch("https://epilod.anvum.com/beta/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "auto_error",
        category: "functional",
        title: "Missing app header",
      }),
    });
    expect(unauthRes.status).toBe(401);

    const badImgRes = await SELF.fetch("https://epilod.anvum.com/beta/report", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": "EpilodParty/0.4.9",
        Origin: "https://tauri.localhost",
      },
      body: JSON.stringify({
        kind: "user_bug",
        category: "visual",
        title: "Broken layout",
        screenshotBase64: "data:image/png;base64,bm90LWEtcG5n",
      }),
    });
    expect(badImgRes.status).toBe(400);
    expect(badImgRes.headers.get("Access-Control-Allow-Origin")).toBe("https://tauri.localhost");

    const errPayload = {
      kind: "auto_error",
      category: "functional",
      title: "TypeError: Cannot read properties of undefined",
      stackTrace: "at SyncEngine.tick (app.js:42:10)",
      appVersion: "0.4.9",
    };
    const first = await SELF.fetch("https://epilod.anvum.com/beta/report", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": "EpilodParty/0.4.9",
      },
      body: JSON.stringify(errPayload),
    });
    expect(first.status).toBe(200);
    const firstJson = await first.json();
    expect(firstJson.ok).toBe(true);
    expect(firstJson.deduped).toBe(false);

    const second = await SELF.fetch("https://epilod.anvum.com/beta/report", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": "EpilodParty/0.4.9",
      },
      body: JSON.stringify(errPayload),
    });
    expect(second.status).toBe(200);
    const secondJson = await second.json();
    expect(secondJson.deduped).toBe(true);
    expect(secondJson.id).toBe(firstJson.id);

    const visualRes = await SELF.fetch("https://epilod.anvum.com/beta/report", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": "EpilodParty/0.4.9",
      },
      body: JSON.stringify({
        kind: "visual_anomaly",
        category: "visual",
        severity: "warn",
        title: "TransportBar horizontal overflow (900px > 600px)",
      }),
    });
    expect(visualRes.status).toBe(200);

    const cookie = await loginAsOwner();
    const listRes = await SELF.fetch("https://epilod.anvum.com/admin/api/bugs?status=open", {
      headers: { Cookie: cookie },
    });
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.issues.length).toBe(2);
    const autoRow = listJson.issues.find((i) => i.kind === "auto_error");
    const visRow = listJson.issues.find((i) => i.kind === "visual_anomaly");
    expect(autoRow.occurrenceCount).toBe(2);
    expect(visRow).toBeTruthy();
  });

  it("stores screenshots in R2, supports admin CSRF-checked PATCH/DELETE, and exports Markdown", async () => {
    const r2Store = new Map();
    const mockR2 = {
      async put(key, val, meta) {
        r2Store.set(key, { val, meta });
      },
      async get(key) {
        return r2Store.get(key) || null;
      },
      async delete(key) {
        r2Store.delete(key);
      },
    };

    const saved = await recordBetaIssue(
      env.ANALYTICS_DB,
      mockR2,
      {
        kind: "user_bug",
        category: "visual",
        severity: "info",
        title: "Subtitle overlap on Seekbar",
        description: "Happens in mini mode",
        screenshotBase64: TINY_PNG_DATA_URL,
        appVersion: "0.4.9",
        handle: "ahmed",
        breadcrumbs: [{ tsMs: 1000, event: "nav.screen", detail: "screen=room" }],
      },
      Date.now(),
    );
    expect(saved.ok).toBe(true);
    expect(saved.hasScreenshot).toBe(true);
    expect(saved.r2Key).toMatch(/^bugs\/\d{4}-\d{2}\/bug_.*\.png$/);
    expect(r2Store.has(saved.r2Key)).toBe(true);

    const cookie = await loginAsOwner();

    // Cross-origin PATCH must be blocked by CSRF guard
    const csrfPatch = await SELF.fetch(`https://epilod.anvum.com/admin/api/bugs/${saved.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(csrfPatch.status).toBe(403);

    const patchOk = await SELF.fetch(`https://epilod.anvum.com/admin/api/bugs/${saved.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: "https://epilod.anvum.com",
      },
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(patchOk.status).toBe(200);

    const mdRes = await SELF.fetch("https://epilod.anvum.com/admin/api/bugs/export.md?status=resolved", {
      headers: { Cookie: cookie },
    });
    expect(mdRes.status).toBe(200);
    const md = await mdRes.text();
    expect(md).toContain("Subtitle overlap on Seekbar");
    expect(md).toContain(`screenshots/${saved.id}.png`);

    const deleted = await deleteBetaIssue(env.ANALYTICS_DB, mockR2, saved.id);
    expect(deleted).toBe(true);
    expect(r2Store.has(saved.r2Key)).toBe(false);

    // Also verify HTTP DELETE works for a newly submitted bug
    const postRes = await SELF.fetch("https://epilod.anvum.com/beta/report", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": "EpilodParty/0.4.9",
      },
      body: JSON.stringify({
        kind: "user_bug",
        category: "other",
        title: "Temporary report for delete test",
      }),
    });
    const postJson = await postRes.json();
    const delRes = await SELF.fetch(`https://epilod.anvum.com/admin/api/bugs/${postJson.id}`, {
      method: "DELETE",
      headers: {
        Cookie: cookie,
        Origin: "https://epilod.anvum.com",
      },
    });
    expect(delRes.status).toBe(200);
  });

  it("aggregates Quota Lab metrics accurately, respects exact day windows, and excludes admin_http", async () => {
    const nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);
    const eightDaysAgoMs = nowMs - 8 * 86_400_000;
    const todayUtc = new Date(nowMs).toISOString().slice(0, 10);

    // Flush usage from 8 days ago (must be excluded when days=7)
    await flushCfUsageCounters(env.ANALYTICS_DB, { worker_http: 9999, sqlite_writes: 9999 }, eightDaysAgoMs);

    // Flush today's usage including admin_http, ws_upgrades, playback_sync, presence_friends, turn_grants
    await flushCfUsageCounters(
      env.ANALYTICS_DB,
      {
        worker_http: 40,
        admin_http: 5000,
        ws_upgrades: 10,
        playback_sync: 200,
        voice_signaling: 80,
        chat_social: 60,
        room_lifecycle: 40,
        presence_friends: 120,
        squads: 20,
        sqlite_writes: 100,
        turn_grants: 4,
      },
      nowMs,
    );

    // Seed 10 watch-party hours (36,000 seconds) for today
    await env.ANALYTICS_DB.prepare(
      `INSERT INTO daily_install_activity (
         day_utc, install_id, is_new, total_seconds, watch_party_seconds, solo_seconds, idle_seconds, used_voice, used_subtitles
       ) VALUES (?, 'inst-q1', 1, 36000, 36000, 0, 0, 1, 0)`
    )
      .bind(todayUtc)
      .run();

    const summary = await getCfQuotaSummary(env.ANALYTICS_DB, { days: 7, nowMs });
    expect(summary.today.workerHttp).toBe(40);
    expect(summary.today.adminHttp).toBe(5000);
    expect(summary.today.turnGrants).toBe(4);
    expect(summary.today.sqliteWrites).toBe(100);
    // wsMsgs = 200 + 80 + 60 + 40 + 120 + 20 = 520; DO = ceil(10 + 520 / 20) = 36
    expect(summary.today.estimatedDoRequests).toBe(36);
    expect(summary.period.watchPartyHours).toBe(10);
    expect(summary.perWatchHour.playbackSync).toBe(20);
    expect(summary.perWatchHour.presenceFriends).toBe(12);
    expect(summary.perWatchHour.sqliteWrites).toBe(10);
    expect(summary.perWatchHour.estimatedDoRequests).toBe(3.6);
    // Check 8-day-old spike was excluded
    expect(summary.period.workerHttp).toBe(40);

    const cookie = await loginAsOwner();
    const apiRes = await SELF.fetch("https://epilod.anvum.com/admin/api/quota?days=7", {
      headers: { Cookie: cookie },
    });
    expect(apiRes.status).toBe(200);
    const apiJson = await apiRes.json();
    expect(apiJson.ok).toBe(true);
    expect(apiJson.limits.doRequestsPerDay).toBe(100000);
  });

  it("records, summarizes, filters, and deletes admin session network usage reports", async () => {
    // Rejects missing X-Epilod-App header
    const unauthPost = await SELF.fetch("https://epilod.anvum.com/telemetry/network-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ durationSecs: 60, streamRxBytes: 500_000 }),
    });
    expect(unauthPost.status).toBe(401);

    // Rejects empty/tiny session
    const tinyPost = await SELF.fetch("https://epilod.anvum.com/telemetry/network-session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": "EpilodParty/0.6.4",
      },
      body: JSON.stringify({ durationSecs: 1, streamRxBytes: 512 }),
    });
    expect(tinyPost.status).toBe(400);

    // Valid viewer session with TURN voice traffic
    const viewerRes = await SELF.fetch("https://epilod.anvum.com/telemetry/network-session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": "EpilodParty/0.6.4",
      },
      body: JSON.stringify({
        watcherId: "w_0123456789abcdef01234567",
        handle: "ahmed#1001",
        appVersion: "0.6.4",
        role: "viewer",
        roomPeers: 3,
        durationSecs: 1800,
        streamTxBytes: 500_000,
        streamRxBytes: 225_000_000,
        voiceDirectTxBytes: 2_000_000,
        voiceDirectRxBytes: 2_500_000,
        voiceTurnTxBytes: 500_000,
        voiceTurnRxBytes: 500_000,
        streamMode: "SmartRemux",
        encoder: "hevc_nvenc",
        codec: "hevc",
      }),
    });
    expect(viewerRes.status).toBe(200);
    const viewerJson = await viewerRes.json();
    expect(viewerJson.ok).toBe(true);
    expect(viewerJson.usedTurn).toBe(true);
    expect(viewerJson.totalBytes).toBe(231_000_000);

    // Valid host session (no TURN)
    const hostRes = await SELF.fetch("https://epilod.anvum.com/telemetry/network-session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": "EpilodParty/0.6.4",
      },
      body: JSON.stringify({
        watcherId: "w_fedcba9876543210fedcba98",
        handle: "host#2002",
        appVersion: "0.6.4",
        role: "host",
        roomPeers: 3,
        durationSecs: 1800,
        streamTxBytes: 450_000_000,
        streamRxBytes: 1_000_000,
        voiceDirectTxBytes: 3_000_000,
        voiceDirectRxBytes: 3_000_000,
        voiceTurnTxBytes: 0,
        voiceTurnRxBytes: 0,
        streamMode: "Transcode",
        encoder: "hevc_nvenc",
        codec: "hevc",
      }),
    });
    expect(hostRes.status).toBe(200);

    // Admin API requires auth
    const unauthGet = await SELF.fetch("https://epilod.anvum.com/admin/api/network-usage");
    expect(unauthGet.status).toBe(401);

    const cookie = await loginAsOwner();
    const listRes = await SELF.fetch("https://epilod.anvum.com/admin/api/network-usage?days=14", {
      headers: { Cookie: cookie },
    });
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.ok).toBe(true);
    expect(listJson.summary.sessionCount).toBe(2);
    expect(listJson.summary.totalBytes).toBe(688_000_000);
    expect(listJson.summary.est2hMovieBytes).toBe(Math.round((688_000_000 / 3600) * 7200));
    expect(listJson.summary.turnSharePct).toBe(9);

    // Role filter
    const viewerOnly = await (
      await SELF.fetch("https://epilod.anvum.com/admin/api/network-usage?days=14&role=viewer", {
        headers: { Cookie: cookie },
      })
    ).json();
    expect(viewerOnly.sessions.length).toBe(1);
    expect(viewerOnly.sessions[0].role).toBe("viewer");

    // Delete single session
    const delRes = await SELF.fetch(
      `https://epilod.anvum.com/admin/api/network-usage/${encodeURIComponent(viewerJson.id)}`,
      {
        method: "DELETE",
        headers: { Cookie: cookie, Origin: "https://epilod.anvum.com" },
      },
    );
    expect(delRes.status).toBe(200);
    const afterDel = await (
      await SELF.fetch("https://epilod.anvum.com/admin/api/network-usage?days=14", {
        headers: { Cookie: cookie },
      })
    ).json();
    expect(afterDel.summary.sessionCount).toBe(1);
  });
});
