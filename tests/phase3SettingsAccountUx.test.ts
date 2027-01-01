import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");

function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("oauthRecovery stops active P2P stream and mpv before switching accounts", () => {
  const src = read("src/lib/oauthRecovery.ts");
  assert.match(src, /import\s*\{\s*mpvStop,\s*streamHostStop,\s*streamViewerLeave\s*\}\s*from\s*"\.\/mpv"/);
  assert.match(src, /streamHostStop\(\)/);
  assert.match(src, /streamViewerLeave\(\)/);
  assert.match(src, /useStreamStore\.getState\(\)\.reset\(\)/);
  assert.match(src, /mpvStop\(\)/);
  assert.ok(
    src.indexOf("mpvStop()") < src.indexOf("presence_restore_encrypted_cloud_vault"),
    "mpvStop must run before vault restore",
  );
});

test("Windows mic privacy button invokes safe Tauri command instead of blocked ms-settings anchor", () => {
  const rust = read("src-tauri/src/lib.rs");
  const settings = read("src/components/SettingsModal.tsx");
  assert.match(rust, /fn open_windows_mic_privacy_settings\(\)/);
  assert.match(rust, /ms-settings:privacy-microphone/);
  assert.match(rust, /open_windows_mic_privacy_settings,\s*\n/);
  assert.doesNotMatch(settings, /href="ms-settings:privacy-microphone"/);
  assert.match(settings, /safeInvoke\("open_windows_mic_privacy_settings"\)/);
});

test("destructive actions in SettingsModal are guarded by requestConfirm", () => {
  const src = read("src/components/SettingsModal.tsx");
  assert.match(src, /data-setting-id="watch-history"[\s\S]{0,1200}requestConfirm\(/);
  assert.match(src, /requestConfirm\(\{[\s\S]{0,900}unlinkLinkedAccount\(serverEndpoint\)/);
  assert.match(src, /requestConfirm\(\{[\s\S]{0,900}unlinkLinkedAccount\(serverEndpoint,\s*\{\s*forceLocal:\s*true\s*\}\)/);
  assert.match(src, /requestConfirm\(\{[\s\S]{0,1100}deleteChatHistoryRoom\(/);
  assert.match(src, /const handleRevokeOthers[\s\S]{0,900}requestConfirm\(/);
});

test("ActiveSessionsSection lives in storage tab and is searchable", () => {
  const settings = read("src/components/SettingsModal.tsx");
  const index = read("src/lib/settingsSearchIndex.ts");
  assert.match(settings, /data-setting-id="active-sessions"[\s\S]{0,80}<ActiveSessionsSection/);
  assert.match(index, /id:\s*"active-sessions",\s*tab:\s*"storage"/);
  assert.match(index, /id:\s*"webview-permissions",\s*tab:\s*"storage"/);
  assert.match(index, /id:\s*"skip-intro-mode",\s*tab:\s*"playback"/);
  assert.match(index, /id:\s*"outro-next-mode",\s*tab:\s*"playback"/);
  assert.match(index, /id:\s*"media-library-folders",\s*tab:\s*"server"/);
  assert.match(index, /id:\s*"watch-history",\s*tab:\s*"playback"/);
});

test("SettingsModal search supports keyboard nav, auto-expands collapsed sections, and protects discordGuideOpen", () => {
  const src = read("src/components/SettingsModal.tsx");
  assert.match(src, /useModalFocusTrap\(open && !exiting && !discordGuideOpen && !avatarStudioOpen,\s*modalSheetRef\)/);
  assert.match(src, /if \(!open \|\| exiting \|\| capturingBind \|\| discordGuideOpen \|\| avatarStudioOpen\) return;/);
  assert.match(src, /e\.key === "ArrowDown"/);
  assert.match(src, /e\.key === "ArrowUp"/);
  assert.match(src, /setVoiceAdvancedOpen\(true\)/);
  assert.match(src, /setPlaybackAdvancedOpen\(true\)/);
  const saveServerMatch = src.match(/const handleSaveServer = \(\) => \{[\s\S]{0,300}\};/);
  assert.ok(saveServerMatch, "handleSaveServer not found");
  assert.doesNotMatch(saveServerMatch[0], /onClose\(\)/);
});

test("SettingsModal masks Voice Health peer names, catches cache clear errors, localizes pre-oauth-restore, and uses clean UI craft", () => {
  const src = read("src/components/SettingsModal.tsx");
  assert.match(src, /maskPeerDisplayName\(peer\.username,\s*hideParticipants,\s*isAr\)/);
  assert.match(src, /storageClearCache\("all"\)[\s\S]{0,700}\}\s*catch\s*\(err\)/);
  assert.match(src, /snap\.reason === "pre-oauth-restore"/);
  assert.doesNotMatch(src, /title=\{folder\}/);
  assert.doesNotMatch(src, /[▾◂▸]/);
  assert.match(src, /formatPlural\("ar"/);
});

test("AvatarCustomizerStudio guards dirty cancel/Escape, syncs draft refs on undo/redo, and includes Redo button", () => {
  const src = read("src/components/ui/avatar/AvatarCustomizerStudio.tsx");
  assert.match(src, /syncDraftRefsFromRecipe/);
  assert.match(src, /handleRequestCancel/);
  assert.match(src, /if \(e\.key === "Escape"\)/);
  assert.match(src, /aria-label=\{isAr \? "إعادة" : "Redo"\}/);
  assert.match(src, /useConfirmStore\.getState\(\)\.pending/);
});

test("companion modals uphold Phase 3 UX invariants", () => {
  const toast = read("src/components/ui/DiscordLinkPromptToast.tsx");
  const webview = read("src/components/ui/WebviewPermissionModal.tsx");
  const ogBeta = read("src/components/ui/OgBetaWelcomeModal.tsx");
  const guide = read("src/components/ui/DiscordRecoveryGuide.tsx");

  assert.match(toast, /if \(screen === "room"\) return;/);
  assert.match(toast, /autoDismiss\(\)/);
  assert.match(toast, /<GlassHoverTip label=\{isAr \? "إغلاق" : "Close"\}>/);

  assert.match(webview, /export function clearGrantedWebviewPermissions\(\)/);
  assert.match(webview, /export function getGrantedWebviewPermissionsCount\(\)/);
  assert.match(webview, /e\.stopPropagation\(\)/);
  assert.match(webview, /window\.addEventListener\("keydown", onKey, true\)/);

  assert.match(ogBeta, /createPortal\(/);
  assert.match(ogBeta, /e\.stopPropagation\(\)/);
  assert.match(ogBeta, /dir="auto"/);

  assert.match(guide, /<GlassHoverTip label=\{isAr \? "إغلاق" : "Close"\}>/);
});

test("FALLBACK_APP_VERSION is unified across backup, Discord prompt, SettingsModal, telemetry, errorCapture, and updater", () => {
  const versionMod = read("src/lib/appVersion.ts");
  const backup = read("src/lib/dataBackup.ts");
  const toast = read("src/components/ui/DiscordLinkPromptToast.tsx");
  const settings = read("src/components/SettingsModal.tsx");
  const errorCapture = read("src/lib/errorCapture.ts");
  const telemetry = read("src/lib/telemetry.ts");
  const updaterStore = read("src/store/useUpdaterStore.ts");

  assert.match(versionMod, /export const FALLBACK_APP_VERSION = "0\.6\.5";/);
  assert.match(backup, /appVersion = FALLBACK_APP_VERSION/);
  assert.match(toast, /currentVersion \|\| FALLBACK_APP_VERSION/);
  assert.doesNotMatch(settings, /currentVersion \?\? "(0\.6\.4|0\.1\.5|0\.1\.0)"/);
  assert.match(errorCapture, /FALLBACK_APP_VERSION/);
  assert.match(errorCapture, /MAX_RECENT_FINGERPRINTS/);
  assert.match(errorCapture, /document\.hidden/);
  assert.match(telemetry, /FALLBACK_APP_VERSION/);
  assert.match(updaterStore, /currentVersion \?\? FALLBACK_APP_VERSION/);
});
