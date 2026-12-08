import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  resolveDisplayNameLabel,
  sanitizeUsername,
  sanitizeUsernameDraft,
} from "./webviewHardening.ts";
import {
  decodeCustomAvatar,
  encodeCustomAvatar,
  isValidCustomAvatarId,
  presetToStartingRecipe,
} from "../components/ui/avatar/customAvatarSchema.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

test("UX-01: display name preserves trailing spaces while typing and trims on commit", () => {
  // Typing a trailing space and continuing to type
  assert.equal(sanitizeUsernameDraft("John "), "John ");
  assert.equal(sanitizeUsernameDraft("John Doe"), "John Doe");
  assert.equal(sanitizeUsernameDraft("Ahmed "), "Ahmed ");
  assert.equal(sanitizeUsernameDraft("Ahmed Nazif"), "Ahmed Nazif");

  // Leading whitespace stripped during draft; internal/trailing kept until commit
  assert.equal(sanitizeUsernameDraft("  Ahmed "), "Ahmed ");

  // Final commit / blur normalizes leading & trailing whitespace
  assert.equal(sanitizeUsername("  John Doe  "), "John Doe");
  assert.equal(sanitizeUsername("  Ahmed Nazif  "), "Ahmed Nazif");

  // Empty & whitespace-only names
  assert.equal(sanitizeUsernameDraft("   "), "");
  assert.equal(sanitizeUsername("   "), "");
  assert.equal(sanitizeUsername(""), "");

  // Unsafe Unicode / control characters stripped in both draft and commit
  assert.equal(sanitizeUsernameDraft("Ah\u202Emed \u0007"), "Ahmed ");
  assert.equal(sanitizeUsername("Ah\u202Emed \u0000"), "Ahmed");

  // Maximum 32-character limit preserved
  const longName = "A".repeat(40);
  assert.equal(sanitizeUsernameDraft(longName).length, 32);
  assert.equal(sanitizeUsername(longName).length, 32);
});

test("UX-02: cleared empty display name resolves to 'Set name' and does not masquerade as Viewer", () => {
  // Fresh default "Viewer" stays "Viewer"
  assert.equal(resolveDisplayNameLabel("Viewer", "Set name"), "Viewer");

  // Manually clearing name -> empty string, UI shows "Set name" / "Set display name"
  assert.equal(resolveDisplayNameLabel("", "Set name"), "Set name");
  assert.equal(resolveDisplayNameLabel("   ", "Set name"), "Set name");
  assert.equal(resolveDisplayNameLabel("", "Set display name"), "Set display name");

  // Room validation rejects empty name consistently with visible UI
  assert.equal(sanitizeUsername(""), "");

  // Restoring valid display name updates label cleanly
  assert.equal(resolveDisplayNameLabel("Ahmed Nazif", "Set name"), "Ahmed Nazif");

  // Verify useAppStore preserves explicit empty string in ep.username while defaulting null to "Viewer"
  const storeSrc = fs.readFileSync(path.join(REPO_ROOT, "src/store/useAppStore.ts"), "utf8");
  assert.match(storeSrc, /if \(raw === null\) return "Viewer";/);
  assert.match(storeSrc, /setUsernameDraft:\s*\(name\)/);
  assert.match(storeSrc, /commitUsername:\s*\(\)/);

  // Verify HomeScreen & SettingsModal wire draft onChange, commit onBlur, and non-Viewer empty label
  const homeSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/HomeScreen.tsx"), "utf8");
  assert.match(homeSrc, /resolveDisplayNameLabel\(username,\s*"Set name"\)/);
  assert.match(homeSrc, /resolveDisplayNameLabel\(username,\s*"Set display name"\)/);
  assert.match(homeSrc, /setUsernameDraft\(e\.target\.value\)/);
  assert.match(homeSrc, /onBlur=\{\(\)\s*=>\s*commitUsername\(\)\}/);

  const settingsSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/SettingsModal.tsx"),
    "utf8",
  );
  assert.match(settingsSrc, /setUsernameDraft\(e\.target\.value\)/);
  assert.match(settingsSrc, /onBlur=\{\(\)\s*=>\s*commitUsername\(\)\}/);
});

test("UX-03: every preset, custom avatar ID, and unknown/empty/missing/deprecated fallback are handled safely", () => {
  const profileAvatarSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ui/ProfileAvatar.tsx"),
    "utf8",
  );

  // Extract all PresetAvatarId entries from AVATAR_PRESETS
  const presetMatches = [...profileAvatarSrc.matchAll(/\{\s*id:\s*"([^"]+)",\s*label:/g)].map(
    (m) => m[1],
  );
  assert.equal(presetMatches.length, 24);
  for (const presetId of presetMatches) {
    assert.ok(
      profileAvatarSrc.includes(`case "${presetId}":`),
      `Preset ${presetId} must have a rendering case in AvatarIllustration`,
    );
    // Custom avatar studio conversion works for every preset
    const customId = encodeCustomAvatar(presetToStartingRecipe(presetId));
    assert.equal(isValidCustomAvatarId(customId), true);
    assert.ok(decodeCustomAvatar(customId));
  }

  // Verify default fallback branch exists in AvatarIllustration and resolveValidAvatarId validates boundaries
  assert.match(profileAvatarSrc, /export function resolveValidAvatarId\(/);
  assert.match(profileAvatarSrc, /const resolvedId = resolveValidAvatarId\(id\);/);
  assert.match(profileAvatarSrc, /case "snoo-violet":\s*\r?\n\s*default:/);

  // Reject unknown, empty, missing, and deprecated custom prefixes
  assert.equal(isValidCustomAvatarId(""), false);
  assert.equal(isValidCustomAvatarId("unknown-avatar"), false);
  assert.equal(isValidCustomAvatarId("c0-000000000000000"), false);
  assert.equal(isValidCustomAvatarId("c1-invalid!"), false);
});

test("Visual QA fixes: monospace font token, room-code tooltip detail, and Voice Settings tooltip suppression", () => {
  const globalsCss = fs.readFileSync(
    path.join(REPO_ROOT, "src/styles/globals.css"),
    "utf8",
  );
  assert.match(
    globalsCss,
    /--font-mono:\s*"Cascadia Mono",\s*"Consolas",\s*ui-monospace,\s*SFMono-Regular,\s*Menlo,\s*monospace;/,
  );

  const chatSidebarSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ChatSidebar.tsx"),
    "utf8",
  );
  assert.match(
    chatSidebarSrc,
    /<GlassHoverTip\s+placement="top"\s+allowFlip=\{false\}[\s\S]*?detail=\{\s*roomCodeCopied \|\| roomLinkCopied\s*\?\s*undefined\s*:\s*"Right-click: invite link"\s*\}/,
  );

  const voiceStageSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/PartyVoiceStage.tsx"),
    "utf8",
  );
  assert.match(
    voiceStageSrc,
    /<GlassHoverTip\s+label="Voice Settings"\s+placement="top"\s+disabled=\{voiceSetupOpen\}\s*>/,
  );
});
