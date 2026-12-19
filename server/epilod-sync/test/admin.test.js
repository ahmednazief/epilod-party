import { SELF, env } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { ensureOwnerSeeded, OWNER_EMAIL } from "../src/adminAuth.js";
import {
  classifyReleaseAsset,
  ensureAnalyticsSchema,
  extractWatcherIdFromPayload,
  queryAdminAnalytics,
  queryAdminWatchers,
  recordPresenceLifecycle,
  recordRoomActivityBatch,
  recordRoomSnapshot,
  recordTelemetryEvent,
  syncRegisteredWatchersBatch,
} from "../src/telemetry.js";
import { renderEpilodAvatarSvg } from "../src/adminAvatar.tsx";

const TEST_OWNER_PW = "OwnerStrongPass!2026";
const SECOND_ADMIN_EMAIL = "partner@example.com";
const SECOND_ADMIN_PW = "PartnerTempPass!2026";

async function cleanAnalyticsTables() {
  await ensureAnalyticsSchema(env.ANALYTICS_DB);
  await env.ANALYTICS_DB.batch([
    env.ANALYTICS_DB.prepare("DELETE FROM admin_sessions"),
    env.ANALYTICS_DB.prepare("DELETE FROM admin_login_attempts"),
    env.ANALYTICS_DB.prepare("DELETE FROM admin_audit_log"),
    env.ANALYTICS_DB.prepare("DELETE FROM admin_users"),
    env.ANALYTICS_DB.prepare("DELETE FROM sessions"),
    env.ANALYTICS_DB.prepare("DELETE FROM daily_install_activity"),
    env.ANALYTICS_DB.prepare("DELETE FROM hourly_activity"),
    env.ANALYTICS_DB.prepare("DELETE FROM installs"),
    env.ANALYTICS_DB.prepare("DELETE FROM live_rooms"),
    env.ANALYTICS_DB.prepare("DELETE FROM github_cache"),
  ]);
}

function extractCookieValue(res) {
  const setCookie = res.headers.get("Set-Cookie") || "";
  const m = setCookie.match(/epilod_admin_session=([^;]+)/);
  return m ? `epilod_admin_session=${m[1]}` : "";
}

describe("Admin Dashboard UI, Auth & Allowlist", () => {
  beforeEach(async () => {
    await cleanAnalyticsTables();
  });

  it("serves hardened HTML, CSS, and JS at /admin", async () => {
    const htmlRes = await SELF.fetch("https://epilod.anvum.com/admin");
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(htmlRes.headers.get("Cache-Control")).toBe("no-store");
    expect(htmlRes.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    const html = await htmlRes.text();
    expect(html).toContain("Epilod Party");
    expect(html).toContain("/admin/styles.css");
    expect(html).toContain("/admin/app.js");

    const cssRes = await SELF.fetch("https://epilod.anvum.com/admin/styles.css");
    expect(cssRes.status).toBe(200);
    expect(await cssRes.text()).toContain("--color-accent: #7C3AED");

    const jsRes = await SELF.fetch("https://epilod.anvum.com/admin/app.js");
    expect(jsRes.status).toBe(200);
    const jsText = await jsRes.text();
    expect(jsText).toContain("/admin/api/login");
    expect(jsText).toContain('placeholder: "Email"');
    expect(jsText).not.toContain("ahmednazief@gmail.com");
  });

  it("rejects unauthenticated /admin/api/stats and non-allowlisted emails", async () => {
    await ensureOwnerSeeded(env.ANALYTICS_DB, { ADMIN_INITIAL_PASSWORD: TEST_OWNER_PW });

    const unauth = await SELF.fetch("https://epilod.anvum.com/admin/api/stats");
    expect(unauth.status).toBe(401);

    const badEmail = await SELF.fetch("https://epilod.anvum.com/admin/api/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://epilod.anvum.com",
      },
      body: JSON.stringify({ email: "intruder@gmail.com", password: TEST_OWNER_PW }),
    });
    expect(badEmail.status).toBe(401);
  });

  it("authenticates owner, enforces CSRF, manages second admin email, and locks out brute-force", async () => {
    await ensureOwnerSeeded(env.ANALYTICS_DB, { ADMIN_INITIAL_PASSWORD: TEST_OWNER_PW });

    // Owner login succeeds and sets HttpOnly SameSite=Strict cookie
    const loginRes = await SELF.fetch("https://epilod.anvum.com/admin/api/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://epilod.anvum.com",
        "CF-Connecting-IP": "198.51.100.10",
      },
      body: JSON.stringify({ email: OWNER_EMAIL, password: TEST_OWNER_PW }),
    });
    expect(loginRes.status).toBe(200);
    const setCookieHeader = loginRes.headers.get("Set-Cookie") || "";
    expect(setCookieHeader).toContain("HttpOnly");
    expect(setCookieHeader).toContain("SameSite=Strict");
    expect(setCookieHeader).toContain("Secure");
    const ownerCookie = extractCookieValue(loginRes);
    expect(ownerCookie).toContain("epilod_admin_session=");

    // Cross-origin POST rejected (CSRF)
    const csrfRes = await SELF.fetch("https://epilod.anvum.com/admin/api/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerCookie,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ email: SECOND_ADMIN_EMAIL, password: SECOND_ADMIN_PW }),
    });
    expect(csrfRes.status).toBe(403);

    // Owner adds second admin email
    const addRes = await SELF.fetch("https://epilod.anvum.com/admin/api/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerCookie,
        Origin: "https://epilod.anvum.com",
      },
      body: JSON.stringify({ email: SECOND_ADMIN_EMAIL, password: SECOND_ADMIN_PW }),
    });
    expect(addRes.status).toBe(200);

    // Second admin logs in
    const secondLogin = await SELF.fetch("https://epilod.anvum.com/admin/api/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://epilod.anvum.com",
        "CF-Connecting-IP": "198.51.100.11",
      },
      body: JSON.stringify({ email: SECOND_ADMIN_EMAIL, password: SECOND_ADMIN_PW }),
    });
    expect(secondLogin.status).toBe(200);
    const secondCookie = extractCookieValue(secondLogin);

    // Second admin can read stats/me, but cannot add/delete users (403)
    const secondMe = await SELF.fetch("https://epilod.anvum.com/admin/api/me", {
      headers: { Cookie: secondCookie },
    });
    expect(secondMe.status).toBe(200);
    const secondAdd = await SELF.fetch("https://epilod.anvum.com/admin/api/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: secondCookie,
        Origin: "https://epilod.anvum.com",
      },
      body: JSON.stringify({ email: "another@example.com", password: "AnotherStrong!2026" }),
    });
    expect(secondAdd.status).toBe(403);

    // Owner cannot delete self
    const delOwner = await SELF.fetch(`https://epilod.anvum.com/admin/api/users?email=${encodeURIComponent(OWNER_EMAIL)}`, {
      method: "DELETE",
      headers: { Cookie: ownerCookie, Origin: "https://epilod.anvum.com" },
    });
    expect(delOwner.status).toBe(400);

    // Owner removes second admin -> second admin session is immediately invalidated
    const delSecond = await SELF.fetch(
      `https://epilod.anvum.com/admin/api/users?email=${encodeURIComponent(SECOND_ADMIN_EMAIL)}`,
      {
        method: "DELETE",
        headers: { Cookie: ownerCookie, Origin: "https://epilod.anvum.com" },
      }
    );
    expect(delSecond.status).toBe(200);
    const secondMeAfter = await SELF.fetch("https://epilod.anvum.com/admin/api/me", {
      headers: { Cookie: secondCookie },
    });
    expect(secondMeAfter.status).toBe(401);

    // Brute-force lockout after 5 bad attempts
    for (let i = 0; i < 5; i++) {
      const fail = await SELF.fetch("https://epilod.anvum.com/admin/api/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://epilod.anvum.com",
          "CF-Connecting-IP": "198.51.100.77",
        },
        body: JSON.stringify({ email: OWNER_EMAIL, password: "wrong-password" }),
      });
      expect(fail.status).toBe(401);
    }
    const locked = await SELF.fetch("https://epilod.anvum.com/admin/api/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://epilod.anvum.com",
        "CF-Connecting-IP": "198.51.100.77",
      },
      body: JSON.stringify({ email: OWNER_EMAIL, password: TEST_OWNER_PW }),
    });
    expect(locked.status).toBe(429);
  });
});

describe("Telemetry Ingestion & Edge Cases", () => {
  beforeEach(async () => {
    await cleanAnalyticsTables();
  });

  it("rejects missing X-Epilod-App header and ignores dev builds", async () => {
    const noHdr = await SELF.fetch("https://epilod-sync.ahmednazief.workers.dev/telemetry/heartbeat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(noHdr.status).toBe(401);

    const devRes = await SELF.fetch("https://epilod-sync.ahmednazief.workers.dev/telemetry/heartbeat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": "EpilodParty/0.4.9",
      },
      body: JSON.stringify({ env: "dev", installId: "11111111-1111-4111-8111-111111111111" }),
    });
    expect(devRes.status).toBe(200);
    const body = await devRes.json();
    expect(body.ignored).toBe("dev");
  });

  it("classifies GitHub release assets accurately into installer, patch, and manifest", () => {
    expect(classifyReleaseAsset("Epilod.Party.Setup.exe")).toBe("installer");
    expect(classifyReleaseAsset("Epilod.Party.CoreUpdate.exe")).toBe("patch");
    expect(classifyReleaseAsset("epilod-update-manifest.json")).toBe("manifest");
  });

  it("credits 5-min heartbeats, discards sleep gaps > 10m, computes retention & analytics", async () => {
    const installA = "11111111-1111-4111-8111-111111111111";
    const installB = "22222222-2222-4222-8222-222222222222";
    const sessA1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const sessB1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    const t0 = Date.UTC(2026, 11, 10, 18, 0, 0);
    // Day 0: installA starts session
    const r1 = await recordTelemetryEvent(
      env.ANALYTICS_DB,
      {
        installId: installA,
        sessionId: sessA1,
        appVersion: "0.4.9",
        os: "Windows 11",
        activity: "in_room",
        roomSize: 3,
        voiceActive: true,
        subtitlesActive: true,
      },
      { country: "EG", nowMs: t0 }
    );
    expect(r1.creditedSeconds).toBe(0);

    // +5 minutes -> credits 300s
    const r2 = await recordTelemetryEvent(
      env.ANALYTICS_DB,
      {
        installId: installA,
        sessionId: sessA1,
        appVersion: "0.4.9",
        os: "Windows 11",
        activity: "in_room",
        roomSize: 3,
        voiceActive: true,
        subtitlesActive: false,
      },
      { country: "EG", nowMs: t0 + 5 * 60_000 }
    );
    expect(r2.creditedSeconds).toBe(300);

    // +30 minutes sleep gap -> credits 0s (sleep protection!)
    const r3 = await recordTelemetryEvent(
      env.ANALYTICS_DB,
      {
        installId: installA,
        sessionId: sessA1,
        appVersion: "0.4.9",
        os: "Windows 11",
        activity: "solo",
        roomSize: 0,
        voiceActive: false,
        subtitlesActive: false,
      },
      { country: "EG", nowMs: t0 + 35 * 60_000 }
    );
    expect(r3.creditedSeconds).toBe(0);

    // +2 minutes -> credits 120s solo + session-end
    const r4 = await recordTelemetryEvent(
      env.ANALYTICS_DB,
      {
        installId: installA,
        sessionId: sessA1,
        appVersion: "0.4.9",
        os: "Windows 11",
        activity: "solo",
        roomSize: 0,
        voiceActive: false,
        subtitlesActive: false,
      },
      { country: "EG", isSessionEnd: true, nowMs: t0 + 37 * 60_000 }
    );
    expect(r4.creditedSeconds).toBe(120);

    // Day +1: installA returns (D1 retention = 100% of 1 eligible install), installB joins
    const tDay1 = t0 + 24 * 3600_000;
    await recordTelemetryEvent(
      env.ANALYTICS_DB,
      {
        installId: installA,
        sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        appVersion: "0.4.9",
        os: "Windows 11",
        activity: "in_room",
        roomSize: 2,
        voiceActive: false,
        subtitlesActive: true,
      },
      { country: "EG", nowMs: tDay1 }
    );
    await recordTelemetryEvent(
      env.ANALYTICS_DB,
      {
        installId: installB,
        sessionId: sessB1,
        appVersion: "0.4.8",
        os: "Windows 10",
        activity: "idle",
        roomSize: 0,
        voiceActive: false,
        subtitlesActive: false,
      },
      { country: "SA", nowMs: tDay1 }
    );

    // Seed github_cache so queryAdminAnalytics doesn't depend on live network during test
    await env.ANALYTICS_DB.prepare(
      "INSERT INTO github_cache (cache_key, payload_json, fetched_at_ms) VALUES (?, ?, ?)"
    )
      .bind(
        "releases_v3",
        JSON.stringify({
          repo: "ahmednazief/epilod-party",
          totalDownloads: 100,
          installerDownloads: 80,
          patchDownloads: 20,
          manifestChecks: 250,
          latestTag: "v0.4.9",
          releases: [],
        }),
        tDay1
      )
      .run();

    const analytics = await queryAdminAnalytics(env.ANALYTICS_DB, env, {
      rangeDays: 30,
      nowMs: tDay1 + 60_000,
    });

    expect(analytics.ok).toBe(true);
    expect(analytics.live.onlineNow).toBe(2);
    expect(analytics.live.inRoomNow).toBe(1);
    expect(analytics.live.idleNow).toBe(1);
    expect(analytics.kpis.totalInstalls).toBe(2);
    expect(analytics.kpis.dau).toBe(2);
    expect(analytics.kpis.allTimeHours).toBe(0.1); // 420s = 0.116h -> 0.1h
    expect(analytics.retention.d1.cohort).toBe(1);
    expect(analytics.retention.d1.retained).toBe(1);
    expect(analytics.retention.d1.pct).toBe(100);
    expect(analytics.versions.length).toBe(2);
    expect(analytics.osBreakdown.map((x) => x.os)).toContain("Windows 11");
    expect(analytics.countries.map((x) => x.country)).toContain("EG");
  });

  it("tracks live PresenceDO & RoomDO lifecycle and merges watcherId telemetry without double counting", async () => {
    const watcherA = "w_aaaaaaaaaaaaaaaaaaaaaaaa";
    const watcherB = "w_bbbbbbbbbbbbbbbbbbbbbbbb";
    const t0 = Date.UTC(2026, 11, 17, 17, 0, 0);

    await env.ANALYTICS_DB.prepare(
      "INSERT INTO github_cache (cache_key, payload_json, fetched_at_ms) VALUES (?, ?, ?)"
    )
      .bind(
        "releases_v3",
        JSON.stringify({
          repo: "ahmednazief/epilod-party",
          totalDownloads: 219,
          installerDownloads: 193,
          patchDownloads: 26,
          manifestChecks: 536,
          latestTag: "v0.4.9",
          releases: [],
        }),
        t0
      )
      .run();

    // 2 v0.4.9 users connect to PresenceDO and join a room
    await recordPresenceLifecycle(env.ANALYTICS_DB, {
      watcherId: watcherA,
      event: "connect",
      inRoom: true,
      country: "EG",
      onlineSinceMs: t0,
      elapsedSec: 0,
      nowMs: t0,
    });
    await recordPresenceLifecycle(env.ANALYTICS_DB, {
      watcherId: watcherB,
      event: "connect",
      inRoom: true,
      country: "SA",
      onlineSinceMs: t0,
      elapsedSec: 0,
      nowMs: t0,
    });
    await recordRoomSnapshot(env.ANALYTICS_DB, {
      roomName: "123456",
      participantCount: 2,
      voiceCount: 1,
      nowMs: t0,
    });

    // Future v0.5.0 telemetry with watcherA merges into the same row without double counting online or hours
    const mergedHb = await recordTelemetryEvent(
      env.ANALYTICS_DB,
      {
        installId: "33333333-3333-4333-8333-333333333333",
        watcherId: watcherA,
        sessionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        appVersion: "0.5.0",
        os: "Windows 11",
        activity: "in_room",
        roomSize: 2,
        voiceActive: true,
        subtitlesActive: true,
      },
      { country: "EG", nowMs: t0 + 5 * 60_000 }
    );
    expect(mergedHb.creditedSeconds).toBe(0);

    const midStats = await queryAdminAnalytics(env.ANALYTICS_DB, env, {
      rangeDays: 30,
      nowMs: t0 + 5 * 60_000,
    });
    expect(midStats.live.onlineNow).toBe(2);
    expect(midStats.live.inRoomNow).toBe(2);
    expect(midStats.live.activeRooms).toBe(1);
    expect(midStats.live.liveVoiceNow).toBe(1);
    expect(midStats.kpis.totalInstalls).toBe(2);

    // watcherB disconnects after 10 minutes of solo playback
    await recordPresenceLifecycle(env.ANALYTICS_DB, {
      watcherId: watcherB,
      event: "disconnect",
      prevActivity: "solo",
      inRoom: false,
      country: "SA",
      onlineSinceMs: t0,
      elapsedSec: 600,
      nowMs: t0 + 10 * 60_000,
    });
    await recordRoomSnapshot(env.ANALYTICS_DB, {
      roomName: "123456",
      participantCount: 1,
      voiceCount: 1,
      nowMs: t0 + 10 * 60_000,
    });

    const afterStats = await queryAdminAnalytics(env.ANALYTICS_DB, env, {
      rangeDays: 30,
      nowMs: t0 + 10 * 60_000,
    });
    expect(afterStats.live.onlineNow).toBe(1);
    expect(afterStats.kpis.dau).toBe(2);
    expect(afterStats.kpis.allTimeHours).toBe(0.2); // 600s = 0.166h -> 0.2h
  });

  it("populates full Engagement & Overview metrics from RoomDO recordRoomActivityBatch without Presence double-counting", async () => {
    const watcherA = "w_cccccccccccccccccccccccc";
    const watcherB = "w_dddddddddddddddddddddddd";
    const t0 = Date.UTC(2026, 11, 17, 19, 0, 0);

    expect(extractWatcherIdFromPayload(`~EP2:WT:${watcherA}:abcd:av1:1234`)).toBe(watcherA);
    expect(extractWatcherIdFromPayload("invalid")).toBe("");

    await env.ANALYTICS_DB.prepare(
      "INSERT INTO github_cache (cache_key, payload_json, fetched_at_ms) VALUES (?, ?, ?)"
    )
      .bind(
        "releases_v3",
        JSON.stringify({
          repo: "ahmednazief/epilod-party",
          totalDownloads: 219,
          installerDownloads: 193,
          patchDownloads: 26,
          manifestChecks: 536,
          latestTag: "v0.4.9",
          releases: [],
        }),
        t0
      )
      .run();

    // PresenceDO state transition from in_room must NOT credit extra hours (RoomDO handles it)
    const presSkip = await recordPresenceLifecycle(env.ANALYTICS_DB, {
      watcherId: watcherA,
      event: "state",
      prevActivity: "in_room",
      inRoom: false,
      country: "EG",
      onlineSinceMs: t0,
      elapsedSec: 900,
      nowMs: t0 + 900_000,
    });
    expect(presSkip.creditedSeconds).toBe(0);

    await recordRoomActivityBatch(env.ANALYTICS_DB, {
      roomName: "889900",
      voiceCount: 2,
      activeCount: 2,
      nowMs: t0 + 900_000,
      peers: [
        {
          peerKey: "peer-a",
          watcherId: watcherA,
          sessionKey: "conn-a",
          clientVersion: "0.4.9",
          country: "EG",
          inVoice: true,
          hasFile: true,
          joinedAtMs: t0,
          elapsedSec: 900,
          ended: false,
        },
        {
          peerKey: "peer-b",
          watcherId: watcherB,
          sessionKey: "conn-b",
          clientVersion: "0.4.9",
          country: "AE",
          inVoice: true,
          hasFile: true,
          joinedAtMs: t0,
          elapsedSec: 900,
          ended: false,
        },
      ],
    });

    const stats = await queryAdminAnalytics(env.ANALYTICS_DB, env, {
      rangeDays: 30,
      nowMs: t0 + 900_000,
    });

    expect(stats.live.onlineNow).toBe(2);
    expect(stats.live.activeRooms).toBe(1);
    expect(stats.live.liveVoiceNow).toBe(2);
    expect(stats.kpis.dau).toBe(2);
    expect(stats.kpis.sessionCountRange).toBe(2); // empty 0s ps_ presence handshake filtered; 2 real room sessions counted
    expect(stats.kpis.partySessionsRange).toBe(2);
    expect(stats.kpis.avgSessionMinutes).toBe(15);
    expect(stats.kpis.avgRoomSize).toBe(2);
    expect(stats.kpis.voiceAdoptionPct).toBe(100);
    expect(stats.kpis.partySharePct).toBe(100);
    expect(stats.kpis.watchPartyHoursRange).toBe(0.5); // 1800s total across 2 peers
    expect(stats.versions.some((v) => v.version === "0.4.9")).toBe(true);
    expect(stats.countries.map((c) => c.country)).toContain("EG");
    expect(stats.countries.map((c) => c.country)).toContain("AE");
    expect(stats.peakHours[19].wpBeats).toBeGreaterThan(0);
    expect(stats.peakDays[new Date(t0 + 900_000).getUTCDay()].wpBeats).toBeGreaterThan(0);
  });

  it("merges temporary r_<peerKey> room installs into w_<watcherId>, preserves online state on room leave, and computes release rollout", async () => {
    const watcher = "w_eeeeeeeeeeeeeeeeeeeeeeee";
    const oldWatcher = "w_ffffffffffffffffffffffff";
    const t0 = Date.UTC(2026, 11, 17, 20, 0, 0);

    await env.ANALYTICS_DB.prepare(
      "INSERT INTO github_cache (cache_key, payload_json, fetched_at_ms) VALUES (?, ?, ?)"
    )
      .bind(
        "releases_v3",
        JSON.stringify({
          repo: "ahmednazief/epilod-party",
          totalDownloads: 10,
          installerDownloads: 6,
          patchDownloads: 4,
          manifestChecks: 50,
          latestTag: "v0.4.9",
          releases: [
            {
              tag: "v0.4.9",
              name: "v0.4.9",
              publishedAt: "2026-12-16T00:00:00Z",
              prerelease: false,
              totalDownloads: 6,
              installerDownloads: 2,
              patchDownloads: 4,
              manifestChecks: 30,
            },
            {
              tag: "v0.4.8",
              name: "v0.4.8",
              publishedAt: "2026-12-10T00:00:00Z",
              prerelease: false,
              totalDownloads: 4,
              installerDownloads: 4,
              patchDownloads: 0,
              manifestChecks: 20,
            },
          ],
        }),
        t0
      )
      .run();

    // PresenceDO connects before room join
    await recordPresenceLifecycle(env.ANALYTICS_DB, {
      watcherId: watcher,
      event: "connect",
      inRoom: false,
      country: "EG",
      onlineSinceMs: t0,
      nowMs: t0,
    });

    // Room join initially happens BEFORE ~EP2:WT arrives (watcherId === "") -> creates temporary r_<peerKey>
    await recordRoomActivityBatch(env.ANALYTICS_DB, {
      roomName: "554433",
      voiceCount: 1,
      activeCount: 1,
      nowMs: t0 + 300_000,
      peers: [
        {
          peerKey: "peer-late-wt",
          watcherId: "",
          sessionKey: "conn-late",
          clientVersion: "0.4.9",
          country: "EG",
          inVoice: true,
          hasFile: true,
          joinedAtMs: t0 + 60_000,
          elapsedSec: 240,
          ended: false,
        },
      ],
    });

    // 5 minutes later ~EP2:WT arrives with real watcherId -> merges r_<peerKey> into w_<watcherId> with 1 install & 1 session!
    await recordRoomActivityBatch(env.ANALYTICS_DB, {
      roomName: "554433",
      voiceCount: 1,
      activeCount: 1,
      nowMs: t0 + 600_000,
      peers: [
        {
          peerKey: "peer-late-wt",
          watcherId: watcher,
          sessionKey: "conn-late",
          clientVersion: "0.4.9",
          country: "EG",
          inVoice: true,
          hasFile: true,
          joinedAtMs: t0 + 60_000,
          elapsedSec: 300,
          ended: false,
        },
      ],
    });

    // Add a second active user on older version v0.4.8 who left a room earlier
    await recordRoomActivityBatch(env.ANALYTICS_DB, {
      roomName: "778899",
      voiceCount: 0,
      activeCount: 0,
      nowMs: t0 + 600_000,
      peers: [
        {
          peerKey: "peer-older",
          watcherId: oldWatcher,
          sessionKey: "conn-older",
          clientVersion: "0.4.8",
          country: "DE",
          inVoice: false,
          hasFile: true,
          joinedAtMs: t0 + 120_000,
          elapsedSec: 180,
          ended: true,
        },
      ],
    });

    // Watcher leaves the room (`ended: true`), while app (`PresenceDO`) is still open
    await recordRoomActivityBatch(env.ANALYTICS_DB, {
      roomName: "554433",
      voiceCount: 0,
      activeCount: 0,
      nowMs: t0 + 660_000,
      peers: [
        {
          peerKey: "peer-late-wt",
          watcherId: watcher,
          sessionKey: "conn-late",
          clientVersion: "0.4.9",
          country: "EG",
          inVoice: true,
          hasFile: true,
          joinedAtMs: t0 + 60_000,
          elapsedSec: 60,
          ended: true,
        },
      ],
    });

    const mid = await queryAdminAnalytics(env.ANALYTICS_DB, env, {
      rangeDays: 30,
      nowMs: t0 + 660_000,
    });
    expect(mid.kpis.totalInstalls).toBe(2); // NO ghost r_ install!
    expect(mid.kpis.sessionCountRange).toBe(2); // 1 session for watcher, 1 for oldWatcher
    expect(mid.live.onlineNow).toBe(1); // watcher still online via PresenceDO
    expect(mid.live.inRoomNow).toBe(0);
    expect(mid.live.idleNow).toBe(1);
    expect(mid.rollout.latestTag).toBe("v0.4.9");
    expect(mid.rollout.updatedCount).toBe(4);
    expect(mid.rollout.freshSetupCount).toBe(2);
    expect(mid.rollout.activeOnLatest).toBe(1);
    expect(mid.rollout.activeOnOlder).toBe(1);
    expect(mid.rollout.adoptionPct).toBe(50);
    expect(mid.downloads.releases[0].activeWatchers).toBe(1);
    expect(mid.downloads.releases[1].activeWatchers).toBe(1);

    // Watcher finally closes the app
    await recordPresenceLifecycle(env.ANALYTICS_DB, {
      watcherId: watcher,
      event: "disconnect",
      prevActivity: "idle",
      inRoom: false,
      country: "EG",
      onlineSinceMs: t0,
      elapsedSec: 120,
      nowMs: t0 + 780_000,
    });

    const finalStats = await queryAdminAnalytics(env.ANALYTICS_DB, env, {
      rangeDays: 30,
      nowMs: t0 + 780_000,
    });
    expect(finalStats.live.onlineNow).toBe(0);
  });

  it("renders Epilod preset and Studio custom avatars server-side, backfills registered handle shards, and serves /admin/api/watchers", async () => {
    await ensureOwnerSeeded(env.ANALYTICS_DB, { ADMIN_INITIAL_PASSWORD: TEST_OWNER_PW });
    const loginRes = await SELF.fetch("https://epilod.anvum.com/admin/api/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://epilod.anvum.com",
        "CF-Connecting-IP": "198.51.100.88",
      },
      body: JSON.stringify({ email: OWNER_EMAIL, password: TEST_OWNER_PW }),
    });
    const cookie = extractCookieValue(loginRes);
    expect(cookie).not.toBe("");

    // Render preset & custom Studio SVG avatars directly
    const presetSvg = renderEpilodAvatarSvg("luna", "Engy");
    expect(presetSvg).toContain("<svg");
    expect(presetSvg).toContain("</svg>");
    const customSvg = renderEpilodAvatarSvg("c1-01m900020141040", "Ahmed");
    expect(customSvg).toContain("<svg");
    expect(customSvg).toContain('id="epav-hg"');

    // Register a historical user on a hdir:XX shard + PresenceDO (using claimHandle + direct meta isn't needed if claimHandle + recordPresenceLifecycle/adminGetProfile work)
    const histId = "w_1234567890abcdef12345678";
    const enc = new TextEncoder();
    const digest = await crypto.subtle.digest("SHA-256", enc.encode("ahmednazief#4242"));
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    const shardStub = env.PRESENCE.get(env.PRESENCE.idFromName(`hdir:${hex.slice(0, 2)}`));
    const claimRes = await shardStub.claimHandle({
      handleKey: "ahmednazief#4242",
      watcherId: histId,
      friendTag: "001122",
    });
    expect(claimRes.ok).toBe(true);

    const claims = await shardStub.adminListHandleClaims();
    expect(claims.some((c) => c.watcherId === histId && c.handleKey === "ahmednazief#4242")).toBe(true);

    // Also record live profile data via PresenceDO lifecycle & RoomDO
    const liveWatcher = "w_abcdef1234567890abcdef12";
    const nowMs = Date.now() - 120_000;
    await recordPresenceLifecycle(env.ANALYTICS_DB, {
      watcherId: liveWatcher,
      event: "connect",
      inRoom: true,
      hasMedia: true,
      country: "EG",
      onlineSinceMs: nowMs,
      username: "Engy",
      avatarId: "sakura",
      handle: "Engy#7788",
      availability: "online",
      mediaLabel: "Inception (2010)",
      customStatus: "Movie night",
      friendsCount: 4,
      nowMs,
    });
    await recordRoomActivityBatch(env.ANALYTICS_DB, {
      roomName: "991122",
      voiceCount: 1,
      activeCount: 1,
      nowMs: nowMs + 60_000,
      peers: [
        {
          peerKey: "peer-engy",
          watcherId: liveWatcher,
          username: "Engy",
          avatarId: "sakura",
          mediaLabel: "Inception (2010)",
          sessionKey: "conn-engy",
          clientVersion: "0.4.9",
          country: "EG",
          inVoice: true,
          hasFile: true,
          joinedAtMs: nowMs,
          elapsedSec: 60,
          ended: false,
        },
      ],
    });

    // Also add an abandoned/reinstalled 0h/0-friend duplicate of Engy with the same avatar
    await recordPresenceLifecycle(env.ANALYTICS_DB, {
      watcherId: "w_999999999999999999999999",
      event: "disconnect",
      inRoom: false,
      country: "EG",
      username: "Engy",
      avatarId: "sakura",
      handle: "Engy#1111",
      friendsCount: 0,
      nowMs: nowMs - 86_400_000,
    });

    // Run backfill batches until done (discovers historical user `histId` from `hdir:XX`)
    let backfillDone = false;
    for (let i = 0; i < 20 && !backfillDone; i++) {
      const bRes = await syncRegisteredWatchersBatch(env.ANALYTICS_DB, env, { mode: "backfill", nowMs: nowMs + 60_000 });
      backfillDone = Boolean(bRes.done);
    }
    expect(backfillDone).toBe(true);

    const watchersApi = await SELF.fetch("https://epilod.anvum.com/admin/api/watchers", {
      headers: { Cookie: cookie },
    });
    expect(watchersApi.status).toBe(200);
    const wData = await watchersApi.json();
    expect(wData.ok).toBe(true);
    expect(wData.summary.totalWatchers).toBe(2); // Engy#1111 collapsed into Engy#7788
    expect(wData.summary.rawTotalCount).toBe(3);
    expect(wData.summary.onlineNow).toBe(1);
    expect(wData.summary.inPartyNow).toBe(1);
    expect(wData.summary.inVoiceNow).toBe(1);

    const engy = wData.watchers.find((u) => u.handle === "Engy#7788");
    expect(engy).toBeTruthy();
    expect(engy.duplicateCount).toBe(1);
    expect(engy.altHandles).toContain("Engy#1111");
    expect(engy.username).toBe("Engy");
    expect(engy.avatarId).toBe("sakura");
    expect(engy.statusKind).toBe("in_party");
    expect(engy.inVoiceNow).toBe(true);
    expect(engy.mediaLabel).toBe("Inception (2010)");
    expect(engy.friendsCount).toBe(4);
    expect(wData.avatars["sakura"]).toContain("<svg");

    const ahmed = wData.watchers.find((u) => u.handle === "ahmednazief#4242");
    expect(ahmed).toBeTruthy();
    expect(ahmed.online).toBe(false);
    expect(wData.avatars[ahmed.avatarId]).toContain("<svg");
  });
});
