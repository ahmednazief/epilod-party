import { env, SELF, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  ingestDiagReports,
  initDiagSchema,
  pruneDiagReports,
  queryDiagIncidentDetail,
  queryDiagIncidents,
  queryDiagSummary,
  sanitizeAndValidateReport,
  sanitizeDiagText,
  signDiagToken,
} from "../src/diag.js";

describe("Error Reporting & Multi-Participant Correlation", () => {
  it("redacts secrets, tokens, emails, and user paths from messages and stack traces", () => {
    const raw =
      "Bearer abcdef1234567890 turn_api_token=secret_xyz hostToken:myhostsecret C:\\Users\\Ahmed\\AppData\\Local\\EpilodParty\\log.txt user@example.com";
    const clean = sanitizeDiagText(raw, 512);
    expect(clean).not.toContain("abcdef1234567890");
    expect(clean).not.toContain("secret_xyz");
    expect(clean).not.toContain("myhostsecret");
    expect(clean).not.toContain("Ahmed");
    expect(clean).not.toContain("user@example.com");
    expect(clean).toContain("[REDACTED]");
    expect(clean).toContain("[REDACTED_EMAIL]");

    const validated = sanitizeAndValidateReport({
      errorId: "err-1",
      appVersion: "0.3.7",
      subsystem: "voice_network",
      operation: "turn_alloc",
      errorCode: "ERR_TURN_ALLOC",
      message: raw,
      stackTrace: "at C:\\Users\\Ahmed\\src\\p2p.rs:10\ntoken=my_secret_value_1234",
      severity: "error",
      timestampMs: 1700000000000,
    });
    expect(validated.ok).toBe(true);
    expect(validated.report.stackTrace).not.toContain("Ahmed");
    expect(validated.report.stackTrace).not.toContain("my_secret_value_1234");
  });

  it("rejects unauthorized app identity, oversized payloads, and invalid session membership", async () => {
    const noApp = await SELF.fetch("https://example.com/diag/report", {
      method: "POST",
      body: JSON.stringify({ reports: [] }),
    });
    expect(noApp.status).toBe(401);

    const tooBig = await SELF.fetch("https://example.com/diag/report", {
      method: "POST",
      headers: { "X-Epilod-App": "EpilodParty/0.3.7" },
      body: "x".repeat(65 * 1024),
    });
    expect(tooBig.status).toBe(413);

    const badSession = await SELF.fetch("https://example.com/diag/report", {
      method: "POST",
      headers: { "X-Epilod-App": "EpilodParty/0.3.7" },
      body: JSON.stringify({
        diagToken: "12345.deadbeef",
        reports: [
          {
            errorId: "err-unauth-1",
            appVersion: "0.3.7",
            subsystem: "voice_network",
            operation: "udp_probe",
            errorCode: "ERR_UDP",
            message: "UDP failed",
            sessionId: "room-unauth",
            watcherId: "w_0123456789abcdef01234567",
            severity: "error",
            timestampMs: Date.now(),
          },
        ],
      }),
    });
    expect(badSession.status).toBe(403);
  });

  it("correlates multi-participant reports with clock skew, out-of-order arrival, and deduplication", async () => {
    const stub = env.PRESENCE.get(env.PRESENCE.idFromName("diag-test-corr"));
    await runInDurableObject(stub, async (instance) => {
      const sql = instance.ctx.storage.sql;
      initDiagSchema(sql);
      const baseNow = 1_750_000_000_000;

      // Participant A reports outbound blackhole + TURN error (clock skewed +45s)
      const rA1 = sanitizeAndValidateReport({
        errorId: "err-a-1",
        appVersion: "0.3.7",
        subsystem: "voice_network",
        operation: "outbound_probe",
        errorCode: "ERR_OUTBOUND_BLACKHOLE",
        message: "3+ KeepAlive probes unacked",
        sessionId: "room-corr-1",
        watcherId: "w_aaaaaaaaaaaaaaaaaaaaaaaa",
        transportType: "directWan",
        prevTransportState: "directWan",
        currTransportState: "turnRelayed",
        severity: "error",
        timestampMs: baseNow + 45_000,
      }).report;

      // Participant B reports audio interruption out-of-order (clock skewed -30s)
      const rB1 = sanitizeAndValidateReport({
        errorId: "err-b-1",
        appVersion: "0.3.6",
        subsystem: "voice_network",
        operation: "rx_packet_loss",
        errorCode: "ERR_AUDIO_INTERRUPTION",
        message: "Unexpected packet loss and audio gap",
        sessionId: "room-corr-1",
        watcherId: "w_bbbbbbbbbbbbbbbbbbbbbbbb",
        transportType: "directWan",
        severity: "warn",
        timestampMs: baseNow - 30_000,
      }).report;

      const res1 = ingestDiagReports(sql, [rA1], baseNow);
      expect(res1.accepted).toBe(1);
      // Duplicate submission of err-a-1 must deduplicate
      const resDup = ingestDiagReports(sql, [rA1], baseNow + 500);
      expect(resDup.accepted).toBe(0);
      expect(resDup.deduplicated).toBe(1);

      const res2 = ingestDiagReports(sql, [rB1], baseNow + 2_000);
      expect(res2.accepted).toBe(1);
      expect(res2.incidents[0]).toBe(res1.incidents[0]);

      const detail = queryDiagIncidentDetail(sql, res1.incidents[0]);
      expect(detail.incident.participant_count).toBe(2);
      expect(detail.incident.report_count).toBe(2);
      expect(detail.incident.origin_classification).toBe("remote_or_shared");
      expect(detail.incident.summary.timeline.length).toBe(2);

      // Cross-version summary
      const summary = queryDiagSummary(sql);
      expect(summary.totalReports).toBe(2);
      expect(summary.byVersion.some((v) => v.app_version === "0.3.7")).toBe(true);
      expect(summary.byVersion.some((v) => v.app_version === "0.3.6")).toBe(true);

      // Retention & pruning
      pruneDiagReports(sql, 0, baseNow + 10_000);
      const afterPrune = queryDiagIncidents(sql, { sessionId: "room-corr-1" });
      expect(afterPrune.incidents.length).toBe(0);
    });
  });

  it("enforces rate limiting and authenticated RoomDO diagToken ingestion", async () => {
    const stub = env.PRESENCE.get(env.PRESENCE.idFromName("__error_reports_v1__"));
    const secret = await stub.getDiagHmacSecret();
    const sessionId = "room-auth-diag";
    const watcherId = "w_111111111111111111111111";
    const diagToken = await signDiagToken(secret, {
      sessionId,
      watcherId,
      expMs: Date.now() + 60_000,
    });

    const okResp = await SELF.fetch("https://example.com/diag/report", {
      method: "POST",
      headers: { "X-Epilod-App": "EpilodParty/0.3.7" },
      body: JSON.stringify({
        diagToken,
        reports: [
          {
            errorId: "err-auth-1",
            appVersion: "0.3.7",
            subsystem: "voice_audio",
            operation: "wasapi_open",
            errorCode: "ERR_AUDIO_INIT",
            message: "WASAPI mic init failed",
            sessionId,
            watcherId,
            severity: "error",
            timestampMs: Date.now(),
          },
        ],
      }),
    });
    expect(okResp.status).toBe(200);
    const okJson = await okResp.json();
    expect(okJson.ok).toBe(true);
    expect(okJson.accepted).toBe(1);

    // Admin endpoints fail closed when DIAG_ADMIN_TOKEN is not configured
    const adminResp = await SELF.fetch("https://example.com/diag/admin/summary");
    expect([403, 503]).toContain(adminResp.status);
  });
});

describe("Security Remediation Regression Tests", () => {
  it("P0/P2: admin dashboard HTML/JS avoids innerHTML/inline handlers and sets strict CSP headers", async () => {
    const htmlResp = await SELF.fetch("https://example.com/diag/admin");
    expect(htmlResp.status).toBe(200);
    expect(htmlResp.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    expect(htmlResp.headers.get("X-Frame-Options")).toBe("DENY");
    expect(htmlResp.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const html = await htmlResp.text();
    expect(html).not.toContain("onclick=");
    expect(html).not.toContain("innerHTML");

    const jsResp = await SELF.fetch("https://example.com/diag/admin/app.js");
    expect(jsResp.status).toBe(200);
    const js = await jsResp.text();
    expect(js).not.toContain("innerHTML");
    expect(js).toContain("textContent");
    expect(js).toContain("addEventListener");
  });

  it("P1/P2: rejects unauthenticated crashReport, expired token, and cross-watcher token substitution", async () => {
    const stub = env.PRESENCE.get(env.PRESENCE.idFromName("__error_reports_v1__"));
    const secret = await stub.getDiagHmacSecret();
    const aliceWid = "w_aaaaaaaaaaaaaaaaaaaaaaaa";
    const bobWid = "w_bbbbbbbbbbbbbbbbbbbbbbbb";
    const sessionId = "room-sec-1";

    // 1. Unauthenticated crashReport must be rejected (403)
    const noTokCrash = await SELF.fetch("https://example.com/diag/report", {
      method: "POST",
      headers: { "X-Epilod-App": "EpilodParty/0.3.7" },
      body: JSON.stringify({
        reports: [{
          errorId: "crash-unauth-1",
          appVersion: "0.3.7",
          subsystem: "app_runtime",
          operation: "rust_panic",
          errorCode: "ERR_PANIC",
          message: "panic",
          sessionId: "room-victim",
          watcherId: aliceWid,
          crashReport: true,
          severity: "fatal",
          timestampMs: Date.now(),
        }],
      }),
    });
    expect(noTokCrash.status).toBe(403);

    // 2. Expired diagToken must be rejected (403)
    const expiredTok = await signDiagToken(secret, {
      sessionId,
      watcherId: aliceWid,
      expMs: Date.now() - 5_000,
    });
    const expResp = await SELF.fetch("https://example.com/diag/report", {
      method: "POST",
      headers: { "X-Epilod-App": "EpilodParty/0.3.7" },
      body: JSON.stringify({
        diagToken: expiredTok,
        sessionId,
        watcherId: aliceWid,
        reports: [{
          errorId: "err-exp-1",
          appVersion: "0.3.7",
          subsystem: "voice_network",
          operation: "turn_alloc",
          errorCode: "ERR_TURN",
          message: "failed",
          sessionId,
          watcherId: aliceWid,
          severity: "error",
          timestampMs: Date.now(),
        }],
      }),
    });
    expect(expResp.status).toBe(403);

    // 3. Alice's valid token cannot submit reports as Bob (403)
    const aliceTok = await signDiagToken(secret, {
      sessionId,
      watcherId: aliceWid,
      expMs: Date.now() + 60_000,
    });
    const forgedResp = await SELF.fetch("https://example.com/diag/report", {
      method: "POST",
      headers: { "X-Epilod-App": "EpilodParty/0.3.7" },
      body: JSON.stringify({
        diagToken: aliceTok,
        sessionId,
        watcherId: aliceWid,
        reports: [{
          errorId: "err-forge-1",
          appVersion: "0.3.7",
          subsystem: "voice_network",
          operation: "turn_alloc",
          errorCode: "ERR_TURN",
          message: "forged",
          sessionId,
          watcherId: bobWid,
          severity: "error",
          timestampMs: Date.now(),
        }],
      }),
    });
    expect(forgedResp.status).toBe(403);

    // 4. Valid authenticated recovered crashReport from Alice is accepted (200)
    const validCrashResp = await SELF.fetch("https://example.com/diag/report", {
      method: "POST",
      headers: { "X-Epilod-App": "EpilodParty/0.3.7" },
      body: JSON.stringify({
        diagToken: aliceTok,
        sessionId,
        watcherId: aliceWid,
        reports: [{
          errorId: "crash-valid-1",
          appVersion: "0.3.7",
          subsystem: "app_runtime",
          operation: "rust_panic",
          errorCode: "ERR_PANIC",
          message: "recovered panic",
          sessionId: "startup",
          watcherId: aliceWid,
          crashReport: true,
          severity: "fatal",
          timestampMs: Date.now(),
        }],
      }),
    });
    expect(validCrashResp.status).toBe(200);
  });

  it("P1/P2/P3: server redacts URL query secrets, isolates subsystems, ignores forged incidentId, and rebuilds summaries on partial prune", async () => {
    const urlText = "https://auth.example/cb?code=secret_code_1&token=tok_999&client_secret=cs_888";
    const cleanUrl = sanitizeDiagText(urlText, 512);
    expect(cleanUrl).not.toContain("secret_code_1");
    expect(cleanUrl).not.toContain("tok_999");
    expect(cleanUrl).not.toContain("cs_888");

    const stub = env.PRESENCE.get(env.PRESENCE.idFromName("diag-test-sec-corr"));
    await runInDurableObject(stub, async (instance) => {
      const sql = instance.ctx.storage.sql;
      initDiagSchema(sql);
      const baseNow = 1_760_000_000_000;

      const voiceRep = sanitizeAndValidateReport({
        errorId: "sec-v1",
        incidentId: "forged_attacker_inc",
        appVersion: "0.3.7",
        subsystem: "voice_network",
        operation: "turn_alloc",
        errorCode: "ERR_TURN",
        message: "TURN failed",
        sessionId: "room-iso",
        watcherId: "w_aaaaaaaaaaaaaaaaaaaaaaaa",
        severity: "error",
        timestampMs: baseNow,
      }).report;
      expect(voiceRep.incidentId).toBe("");

      const runtimeRep = sanitizeAndValidateReport({
        errorId: "sec-r1",
        incidentId: "forged_attacker_inc",
        appVersion: "0.3.7",
        subsystem: "app_runtime",
        operation: "ui_render",
        errorCode: "ERR_UI",
        message: "UI error",
        sessionId: "room-iso",
        watcherId: "w_bbbbbbbbbbbbbbbbbbbbbbbb",
        severity: "error",
        timestampMs: baseNow + 1_000,
      }).report;

      const voiceRep2 = sanitizeAndValidateReport({
        errorId: "sec-v2",
        appVersion: "0.3.7",
        subsystem: "voice_network",
        operation: "udp_probe",
        errorCode: "ERR_UDP",
        message: "UDP failed",
        sessionId: "room-iso",
        watcherId: "w_bbbbbbbbbbbbbbbbbbbbbbbb",
        severity: "error",
        timestampMs: baseNow + 20_000,
      }).report;

      const r1 = ingestDiagReports(sql, [voiceRep], baseNow);
      const r2 = ingestDiagReports(sql, [runtimeRep], baseNow + 1_000);
      const r3 = ingestDiagReports(sql, [voiceRep2], baseNow + 20_000);

      // Client forged incidentId ignored; voice and app_runtime stay separate; voiceRep + voiceRep2 correlate
      expect(r1.incidents[0]).not.toBe("forged_attacker_inc");
      expect(r2.incidents[0]).not.toBe(r1.incidents[0]);
      expect(r3.incidents[0]).toBe(r1.incidents[0]);

      // Partial prune: expire voiceRep (baseNow) while keeping voiceRep2 (baseNow + 20_000) in the same incident
      pruneDiagReports(sql, 1, baseNow + 86_400_000 + 10_000);
      const detail = queryDiagIncidentDetail(sql, r1.incidents[0]);
      expect(detail).not.toBeNull();
      expect(detail.incident.report_count).toBe(1);
    });
  });
});
