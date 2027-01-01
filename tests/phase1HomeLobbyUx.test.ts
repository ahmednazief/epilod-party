import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

test("QuickSwitcherModal uses joinRecentRoomSafely, respects hideParticipants, handles Enter, and uses requestOpenSquads", () => {
  const src = read("src/components/ui/QuickSwitcherModal.tsx");
  assert.match(src, /joinRecentRoomSafely\(item\.room\)/);
  assert.doesNotMatch(src, /enterRoom\([^)]*hasPassword/);
  assert.match(src, /if \(!hideParticipants\)/);
  assert.match(src, /requestOpenSquads\(\)/);
  assert.doesNotMatch(src, /setTimeout\(\(\) => \{\s*window\.dispatchEvent\(new CustomEvent\("epilod:open-squads"\)\)/);
  assert.match(src, /e\.key === "Enter" && results\[selectedIdx\]/);
  assert.match(src, /ep-menu-scroll mt-2\.5/);
  assert.doesNotMatch(src, /title=\{item\.friend\.username\}/);
});

test("roomJoinHelper stops active host/viewer P2P streams before switching rooms and exports joinRecentRoomSafely", () => {
  const src = read("src/lib/roomJoinHelper.ts");
  assert.match(src, /export async function joinRecentRoomSafely/);
  const stopMatches = src.match(/streamHostStop\(\)\.catch/g) ?? [];
  const leaveMatches = src.match(/streamViewerLeave\(\)\.catch/g) ?? [];
  assert.ok(stopMatches.length >= 2, "Both applyDeepLinkInviteInternal and joinRecentRoomSafely must stop host streams");
  assert.ok(leaveMatches.length >= 2, "Both applyDeepLinkInviteInternal and joinRecentRoomSafely must leave viewer streams");
  assert.match(src, /enterRoom\(room\.roomName, room\.literalRoom, Boolean\(room\.hostOnly\), false\)/);
});

test("OtpCodeInput supports invite-link paste interception, clears lastCompletedRef after verifying, and supports Enter retry", () => {
  const src = read("src/components/ui/OtpCodeInput.tsx");
  assert.match(src, /onPasteInviteLink\?: \(rawText: string\) => boolean/);
  assert.match(src, /if \(onPasteInviteLink\?\.\(rawText\)\) return;/);
  assert.match(src, /if \(onPasteInviteLink\?\.\(pasted\)\) return;/);
  assert.match(src, /if \(prevVerifyingRef\.current && !verifying\) \{\s*lastCompletedRef\.current = "";/);
  assert.match(src, /if \(e\.key === "Enter" && slots\.every/);
});

test("HomeScreen preserves password during OTP auto-verify, confirms Clear All Rooms, handles Arabic digits & Resume prefix, and removes duplicate updater init", () => {
  const src = read("src/components/HomeScreen.tsx");
  const autoVerifyStart = src.indexOf("const startAutoVerifyOtp");
  const autoVerifyEnd = src.indexOf("const handleAutoVerifyOtp");
  const autoVerifyBody = src.slice(autoVerifyStart, autoVerifyEnd);
  assert.ok(autoVerifyStart > 0 && autoVerifyEnd > autoVerifyStart);
  assert.doesNotMatch(autoVerifyBody, /setServerPassword\(""\)/);

  assert.match(src, /normalizeAsciiDigits\(clip\)\.replace\(\/\\D\/g, ""\)/);
  assert.match(src, /requestConfirm\(\{[\s\S]{0,700}clearAllRecentRooms\(\)/);
  assert.match(read("src/components/ui/LocalLibraryShelf.tsx"), /replace\(\/\^\(\?:Resume\|متابعة\)\\s\+\/i, ""\)/);
  assert.doesNotMatch(src, /initUpdater\(\)/);
  assert.doesNotMatch(src, /\bpl-0\.5\b/);
  assert.match(src, /hideParticipants\s*\?\s*isAr/);
  assert.match(src, /missingSeriesKey=\{missingSeriesKey\}/);
  assert.match(src, /aria-label=\{isAr \? "إغلاق التنبيه" : "Dismiss error"\}/);
});

test("LocalLibraryShelf uses formatPlural, omits Tailwind transition with ep-press, and renders missing folder recovery UI", () => {
  const src = read("src/components/ui/LocalLibraryShelf.tsx");
  assert.match(src, /formatPlural\(/);
  assert.doesNotMatch(src, /ep-press[^"]*\btransition\b/);
  assert.match(src, /onLocateSeriesFolder/);
  assert.match(src, /missingSeriesKey/);
});

test("PartyVoiceStage fixes overflow member click fallback, confirms kick, masks activeStreamHost, and uses -end-1", () => {
  const src = read("src/components/PartyVoiceStage.tsx");
  assert.match(src, /memberAnchorRefs\.current\[openMemberUser\] \?\? membersOverflowRef\.current/);
  assert.match(src, /const ok = await requestConfirm\(\{[\s\S]{0,400}syncKickPeer\(targetUsername\)/);
  assert.match(src, /maskPeerDisplayName\(\s*activeStreamHost,/);
  assert.doesNotMatch(src, /-right-1\b/);
  assert.match(src, /-end-1\b/);
});

test("RoomPanel supports invite links & Arabic digits on paste, grants admins hasMemberActions, masks hideParticipants, and removes native title on share/lag controls", () => {
  const src = read("src/components/RoomPanel.tsx");
  assert.match(src, /parseInviteLink\(clip\)/);
  assert.match(src, /normalizeAsciiDigits\(clip\)\.replace\(\/\\D\/g, ""\)/);
  assert.match(src, /canModeratePeer/);
  assert.match(src, /const hasMemberActions =[\s\S]{0,120}canModeratePeer/);
  assert.match(src, /maskPeerDisplayName\(\s*relayedVoicePeers\[0\]\.relayVia/);
  assert.match(src, /roomActiveSpeakers\.length > 0\s*\?\s*hideParticipants/);
  assert.doesNotMatch(src, /title=\{isAr \? "نسخ رمز الغرفة"/);
  assert.doesNotMatch(src, /title=\{isAr \? "نسخ رابط الدعوة"/);
});

test("App.tsx guards Ctrl+K and Alt+F with isBlockingModalOpen and uses requestOpenSquads", () => {
  const src = read("src/App.tsx");
  assert.match(src, /if \(!useFriendsStore\.getState\(\)\.drawerOpen && isBlockingModalOpen\(\)\) return;/);
  assert.match(src, /if \(!quickSwitcherOpenRef\.current && isBlockingModalOpen\(\)\) return;/);
  assert.match(src, /useFriendsStore\.getState\(\)\.requestOpenSquads\(\)/);
});

test("WatchTogetherCard uses formatPlural and GlassHoverTip instead of native title", () => {
  const src = read("src/components/ui/WatchTogetherCard.tsx");
  assert.match(src, /formatPlural\(/);
  assert.match(src, /<GlassHoverTip label=\{isAr \? "اضغط للتحية!" : "Tap to high-five!"\}/);
  assert.doesNotMatch(src, /title=\{isAr \? "اضغط للتحية!"/);
});
