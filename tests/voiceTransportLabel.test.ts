import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { transformSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function loadProductionVoiceTransportLabel(locale: "en" | "ar"): (transport: string | undefined) => string {
  const src = readRepoFile("src/components/PartyLoungeShared.tsx");
  const match = src.match(/export function voiceTransportLabel\([\s\S]*?\n\}/);
  assert.ok(match, "Could not locate exported voiceTransportLabel in PartyLoungeShared.tsx");
  const js = transformSync(match[0].replace(/^export\s+/, ""), {
    loader: "ts",
    target: "es2022",
  }).code;
  const factory = new Function("getLocale", `${js}\nreturn voiceTransportLabel;`);
  return factory(() => locale);
}

test("voiceTransportLabel returns exact EN labels for turnRelayed, direct, relayed, blocked, unavailable, and fallback", () => {
  const label = loadProductionVoiceTransportLabel("en");

  assert.equal(label("turnRelayed"), "TURN Relay");
  assert.equal(label("directWan"), "Direct P2P");
  assert.equal(label("directLan"), "Direct LAN");
  assert.equal(label("directIpv6"), "Direct IPv6");
  assert.equal(label("relayed"), "Relayed P2P");
  assert.equal(label("blocked"), "Voice blocked");
  assert.equal(label("unavailable"), "Reconnecting");
  assert.equal(label("unknownTransport"), "Direct P2P");
  assert.equal(label(undefined), "Direct P2P");
});

test("voiceTransportLabel returns exact AR labels for turnRelayed, direct, relayed, blocked, unavailable, and fallback", () => {
  const label = loadProductionVoiceTransportLabel("ar");

  assert.equal(label("turnRelayed"), "ترحيل عبر TURN");
  assert.equal(label("directWan"), "P2P مباشر");
  assert.equal(label("directLan"), "شبكة محلية");
  assert.equal(label("directIpv6"), "IPv6 مباشر");
  assert.equal(label("relayed"), "اتصال وسيط (Relay)");
  assert.equal(label("blocked"), "الصوت محجوب");
  assert.equal(label("unavailable"), "إعادة اتصال");
  assert.equal(label("unknownTransport"), "P2P مباشر");
  assert.equal(label(undefined), "P2P مباشر");
});

test("RoomPanel and ChatVoiceStrip share the single exported voiceTransportLabel from PartyLoungeShared", () => {
  const roomPanel = readRepoFile("src/components/RoomPanel.tsx");
  const chatVoiceStrip = readRepoFile("src/components/ChatVoiceStrip.tsx");

  assert.match(roomPanel, /import\s*\{[^}]*\bvoiceTransportLabel\b[^}]*\}\s*from\s*"\.\/PartyLoungeShared"/);
  assert.doesNotMatch(roomPanel, /\bfunction\s+voiceTransportLabel\s*\(/);
  assert.match(chatVoiceStrip, /import\s*\{[^}]*\bvoiceTransportLabel\b[^}]*\}\s*from\s*"\.\/PartyLoungeShared"/);
});
