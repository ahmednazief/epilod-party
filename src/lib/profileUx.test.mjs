import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  MAX_DISPLAY_NAME_LENGTH,
  normalizeFriendHandle,
  resolveDisplayNameLabel,
  sanitizeStoredUsername,
  sanitizeUsername,
  sanitizeUsernameDraft,
} from "./webviewHardening.ts";
import {
  decodeCustomAvatar,
  encodeCustomAvatar,
  isValidCustomAvatarId,
  presetToStartingRecipe,
} from "../components/ui/avatar/customAvatarSchema.ts";
import {
  ACHROMATIC_AVATAR_ACCENT_RGB,
  hexToRgbTriplet,
  isChromaticHex,
} from "./avatarAccent.ts";
import {
  getUserVerificationTier,
  getWatcherVerificationTier,
  isOgBetaWatcherId,
  isVerifiedUser,
  isVerifiedWatcherId,
} from "./verifiedUsers.ts";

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

  // Maximum 24-codepoint limit (matching Name#1234 handle limit) without splitting emojis
  const longName = "A".repeat(40);
  assert.equal(sanitizeUsernameDraft(longName).length, MAX_DISPLAY_NAME_LENGTH);
  assert.equal(sanitizeUsername(longName).length, MAX_DISPLAY_NAME_LENGTH);

  // Strips `#` to avoid conflict with Name#1234 friend handles
  assert.equal(sanitizeUsernameDraft("Mkawy#9649"), "Mkawy9649");
  assert.equal(sanitizeUsername("Engy #1234"), "Engy 1234");

  // Arabic & emoji codepoints are counted cleanly without splitting surrogate pairs
  const arabicEmoji = "أحمد 🎬✨".repeat(5);
  const clamped = sanitizeUsername(arabicEmoji);
  assert.equal(Array.from(clamped).length, MAX_DISPLAY_NAME_LENGTH);
  assert.equal(clamped.includes("\uFFFD"), false);
  const exact24Emojis = "🎬".repeat(24);
  assert.equal(Array.from(sanitizeUsername(exact24Emojis)).length, 24);
  assert.equal(normalizeFriendHandle(`${exact24Emojis}#4821`), `${exact24Emojis}#4821`);
  assert.equal(normalizeFriendHandle(`${"🎬".repeat(25)}#4821`), null);

  // Legacy stored usernames (>24 chars, including emoji boundary at codepoint 24-25)
  // sanitizeStoredUsername preserves the legacy value for inspection without rewriting storage,
  // while sanitizeUsername produces the exact 24-codepoint runtime username matching Name#1234 handles.
  const legacyEmojiBoundary = `${"A".repeat(23)}🎬BCDEF`;
  assert.equal(sanitizeStoredUsername(legacyEmojiBoundary), legacyEmojiBoundary);
  const effectiveRuntime = sanitizeUsername(legacyEmojiBoundary);
  assert.equal(effectiveRuntime, `${"A".repeat(23)}🎬`);
  assert.equal(Array.from(effectiveRuntime).length, MAX_DISPLAY_NAME_LENGTH);
  assert.equal(effectiveRuntime.includes("\uFFFD"), false);
  assert.equal(
    normalizeFriendHandle(`${effectiveRuntime}#4821`),
    `${effectiveRuntime.toLowerCase()}#4821`,
  );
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
  assert.match(homeSrc, /resolveDisplayNameLabel\(username,\s*(?:isAr\s*\?\s*"[^"]+"\s*:\s*)?"Set name"\)/);
  assert.match(homeSrc, /resolveDisplayNameLabel\(username,\s*(?:isAr\s*\?\s*"[^"]+"\s*:\s*)?"Set (?:display )?name"\)/);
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
    /<GlassHoverTip\s+placement="top"\s+allowFlip=\{false\}[\s\S]*?detail=\{\s*roomCodeCopied \|\| roomLinkCopied\s*\?\s*undefined\s*:\s*(?:isAr\s*\?\s*"[^"]+"\s*:\s*)?"Right-click: invite link"\s*\}/,
  );

  const voiceStageSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/PartyVoiceStage.tsx"),
    "utf8",
  );
  assert.match(
    voiceStageSrc,
    /<GlassHoverTip\s+label=\{(?:isAr\s*\?\s*"[^"]+"\s*:\s*)?"Voice Settings"\}\s+placement="top"\s+disabled=\{voiceSetupOpen\}\s*>/,
  );
});

test("Avatar accent normalization handles black, gray, white, cream, dark, bright, and vivid colors", () => {
  // Achromatic colors (black, gray, slate, white, pearl cream) map to refined silver-indigo
  for (const hex of ["#000000", "#18181B", "#334155", "#475569", "#808080", "#F3EFEA", "#FFFFFF"]) {
    assert.equal(isChromaticHex(hex), false, `${hex} should be treated as achromatic`);
    assert.equal(hexToRgbTriplet(hex), ACHROMATIC_AVATAR_ACCENT_RGB);
  }

  // Chromatic dark & bright colors normalize into luminous, non-muddy RGB triplets
  for (const hex of ["#047857", "#78350F", "#1E1B4B", "#FEF3C7", "#3B82F6", "#F472B6", "#E11D48"]) {
    assert.equal(isChromaticHex(hex), true, `${hex} should be treated as chromatic`);
    const triplet = hexToRgbTriplet(hex);
    const parts = triplet.split(",").map((n) => Number.parseInt(n.trim(), 10));
    assert.equal(parts.length, 3);
    const max = Math.max(...parts);
    const min = Math.min(...parts);
    const avg = (parts[0] + parts[1] + parts[2]) / 3;
    assert.ok(max - min >= 36, `Expected vivid spread for ${hex}, got ${triplet}`);
    assert.ok(avg >= 105 && avg <= 220, `Expected balanced lightness for ${hex}, got ${triplet}`);
  }
});

test("Verified badge identity resolution is bound to watcherId and resists name spoofing", () => {
  assert.equal(isVerifiedWatcherId("w_8cb3eab1426e98babcc3aaf6"), true);
  assert.equal(isVerifiedWatcherId("W_C6A71F08453822E4433E142D"), true);
  assert.equal(isVerifiedWatcherId("w_000000000000000000000000"), false);

  // Verified user keeps badge even after renaming
  assert.equal(
    isVerifiedUser({
      username: "SomeoneElse",
      watcherId: "w_8cb3eab1426e98babcc3aaf6",
    }),
    true,
  );

  // Impersonator using Mkawy/Engy display name without verified watcherId is rejected
  assert.equal(
    isVerifiedUser({
      username: "Mkawy",
      peerWatcherIds: { mkawy: "w_999999999999999999999999" },
    }),
    false,
  );
  assert.equal(
    isVerifiedUser({
      username: "Engy",
      localUsername: "Engy",
      localWatcherId: "w_111111111111111111111111",
    }),
    false,
  );

  // Official accounts vs OG Beta Testers (Haneen & MAHMOUD)
  assert.equal(getWatcherVerificationTier("w_8cb3eab1426e98babcc3aaf6"), "official");
  assert.equal(isOgBetaWatcherId("w_8cb3eab1426e98babcc3aaf6"), false);
  assert.equal(getWatcherVerificationTier("w_c6a71f08453822e4433e142d"), "official");
  assert.equal(isOgBetaWatcherId("w_c6a71f08453822e4433e142d"), false);

  assert.equal(isOgBetaWatcherId("w_314b0999751943e317ee1d94"), true);
  assert.equal(isVerifiedWatcherId("w_314b0999751943e317ee1d94"), true);
  assert.equal(getWatcherVerificationTier("w_314b0999751943e317ee1d94"), "og_beta");

  assert.equal(isOgBetaWatcherId("W_89479710AB2F6E1A941D90D6"), true);
  assert.equal(isVerifiedWatcherId("W_89479710AB2F6E1A941D90D6"), true);
  assert.equal(getWatcherVerificationTier("W_89479710AB2F6E1A941D90D6"), "og_beta");

  // OG Beta badge persists across renames and resists name spoofing
  assert.equal(
    getUserVerificationTier({
      username: "RenamedUser",
      watcherId: "w_314b0999751943e317ee1d94",
    }),
    "og_beta",
  );
  assert.equal(
    getUserVerificationTier({
      username: "Haneen",
      peerWatcherIds: { haneen: "w_000000000000000000000000" },
    }),
    null,
  );
  assert.equal(
    isVerifiedUser({
      username: "MAHMOUD",
      localUsername: "MAHMOUD",
      localWatcherId: "w_999999999999999999999999",
    }),
    false,
  );
});
