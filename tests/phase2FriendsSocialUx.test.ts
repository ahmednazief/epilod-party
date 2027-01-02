import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

test("useRecentWatchersStore confirms room switch and stops active P2P streams before leaving", () => {
  const src = read("src/store/useRecentWatchersStore.ts");
  assert.match(src, /requestConfirm\(\{[\s\S]{0,400}Switch Watch Party Room/);
  assert.match(src, /streamHostStop\(\)\.catch/);
  assert.match(src, /streamViewerLeave\(\)\.catch/);
  assert.match(src, /streamState\.reset\(\)/);
});

test("WatchSquadsModal uses real loading state, confirms leave, auto-scrolls chat, filters existing members, supports watchlist removal, and follows AGENTS.md craft", () => {
  const src = read("src/components/ui/WatchSquadsModal.tsx");
  assert.doesNotMatch(src, /const loading = false;/);
  assert.match(src, /const \[busyAction, setBusyAction\]/);
  assert.match(src, /requestConfirm\(\{[\s\S]{0,350}Leave Watch Squad/);
  assert.match(src, /loungeFeedRef\.current\.scrollTop = loungeFeedRef\.current\.scrollHeight/);
  assert.match(src, /invitableFriends\.map/);
  assert.match(src, /handleRemoveWatchlistItem/);
  assert.match(src, /const ok = await sendDirectMessage\(/);
  assert.doesNotMatch(src, /ep-press[^"]*\btransition\b/);
  assert.match(src, /rtl:space-x-reverse/);
  assert.match(src, /ep-menu-scroll/);
});

test("FriendProfileCardModal preserves nickname input while typing, validates episode codes in hasMatchingFile, and handles QR clipboard errors cleanly", () => {
  const src = read("src/components/ui/FriendProfileCardModal.tsx");
  assert.match(src, /\}, \[open, friend\?\.watcherId\]\);/);
  assert.match(src, /parseEpisodeCode\(selectedFileName\)/);
  assert.match(src, /Could not copy PNG card/);
  assert.match(src, /Could not copy link\./);
  assert.match(src, /aria-label=\{isAr \? "إغلاق البطاقة" : "Close QR pass"\}/);
  assert.doesNotMatch(src, /border-emerald-400\/25/);
  assert.match(src, /ep-profile-poster/);
  assert.match(src, /ep-profile-ledger/);
  assert.match(src, /useWatchTogetherStore/);
  assert.match(src, /editingNick/);
  assert.match(src, /resolveAvatarPosterPalette/);
  assert.match(src, /avatarPosterCssVars/);

  const home = read("src/components/HomeScreen.tsx");
  assert.match(home, /ep-profile-poster/);
  assert.match(home, /resolveAvatarPosterPalette/);

  const friendsDrawer = read("src/components/FriendsDrawer.tsx");
  assert.match(friendsDrawer, /<MyQrShareModal/);

  const lounge = read("src/components/PartyLoungeShared.tsx");
  assert.match(lounge, /ep-profile-poster/);
  assert.match(lounge, /resolveAvatarPosterPalette/);
});

test("DirectMessagePeekToast saves draft on peek switch, notifies on send failure, respects hideParticipants, and separates Decline from Dismiss", () => {
  const src = read("src/components/ui/DirectMessagePeekToast.tsx");
  assert.match(src, /prevPeekDraftRef/);
  assert.match(src, /setDraft\(prev\.watcherId, prev\.text\)/);
  assert.match(src, /Could not send — check your connection\./);
  assert.match(src, /New message \(Privacy Mode\)/);
  assert.match(src, /label=\{isAr \? "رفض الطلب" : "Decline request"\}/);
  assert.match(src, /label=\{isAr \? "إغلاق الإشعار" : "Dismiss"\}/);
});

test("PartyInviteToast respects hideParticipants and uses logical RTL positioning and dir=auto", () => {
  const src = read("src/components/ui/PartyInviteToast.tsx");
  assert.match(src, /const displaySender = hideParticipants/);
  assert.doesNotMatch(src, /-right-1\b|-right-0\.5\b/);
  assert.match(src, /-end-1\b/);
  assert.match(src, /dir="auto" className="flex items-center gap-1 min-w-0 max-w-full text-\[12px\] leading-snug rtl:text-right"/);
});

test("StreamRequestToast respects hideParticipants, uses ASCII 3 minutes numeral, and uses formatPlural", () => {
  const src = read("src/components/ui/StreamRequestToast.tsx");
  assert.match(src, /maskPeerDisplayName\(activeRequesters\[0\], hideParticipants, isAr\)/);
  assert.match(src, /3 دقائق/);
  assert.doesNotMatch(src, /٣ دقائق/);
  assert.match(src, /formatPlural\(/);
});

test("TopFriendsPill respects hideParticipants and uses formatPlural for overflow labels", () => {
  const src = read("src/components/ui/TopFriendsPill.tsx");
  assert.match(src, /!hideParticipants &&\s*!isOpen/);
  assert.match(src, /const showHomeAvatarStack = isHome && !hideParticipants && stackFriends\.length > 0;/);
  assert.doesNotMatch(src, /محادثات غير مقروءة أخرى`:\s*`/);
  assert.match(src, /formatPlural\(\s*locale,\s*unreadFriends\.length/);
  assert.match(src, /formatPlural\(\s*locale,\s*onlineOnlyPreviewFriends\.length/);
});

test("InviteFriendsPopover sorts alreadyHere below invitable peers, adds search filter, and uses RTL logical classes", () => {
  const src = read("src/components/ui/InviteFriendsPopover.tsx");
  assert.match(src, /if \(aHere !== bHere\) return aHere \? 1 : -1;/);
  assert.match(src, /sortedWatchers\.length > 6/);
  assert.doesNotMatch(src, /\bpr-0\.5\b|-right-0\.5\b/);
  assert.match(src, /\bpe-0\.5\b/);
  assert.match(src, /-end-0\.5\b/);
});

test("DmMediaBubbles supports keyboard voice note seeking, focus-visible Save button, and save toast feedback", () => {
  const src = read("src/components/ui/DmMediaBubbles.tsx");
  assert.match(src, /focus-visible:opacity-100/);
  assert.match(src, /Photo saved to disk/);
  assert.match(src, /tabIndex=\{0\}/);
  assert.match(src, /if \(e\.key === "ArrowRight"\)/);
});

test("FriendsDrawer confirms clear chat & block request, guards Ctrl+F, handles Escape layers, adds Lightbox/External link buttons, and removes native title attributes", () => {
  const src = read("src/components/FriendsDrawer.tsx");
  assert.match(src, /title: isAr \? "حظر المستخدم" : "Block user"/);
  assert.match(src, /title: isAr \? "مسح الدردشة" : "Clear chat"/);
  assert.match(src, /if \(confirmRotate\) \{\s*setConfirmRotate\(false\);/);
  assert.match(src, /if \(bookmarksOnly\) \{\s*setBookmarksOnly\(false\);/);
  assert.match(src, /if \(hubSearch\) \{\s*setHubSearch\(""\);/);
  assert.match(src, /if \(!activeFriend \|\| profileCardOpen \|\| qrModalOpen \|\| squadsModalOpen/);
  assert.match(src, /messages will queue and send once reconnected/);
  assert.match(src, /aria-label=\{isAr \? "إغلاق المعاينة" : "Close preview"\}/);
  assert.match(src, /\{isAr \? "إلغاء" : "Cancel"\}/);
  assert.doesNotMatch(src, /title=\{dir === "rtl" \? "اسحب لتغيير العرض"/);
  assert.doesNotMatch(src, /title=\{\s*open\s*\?/);
});
