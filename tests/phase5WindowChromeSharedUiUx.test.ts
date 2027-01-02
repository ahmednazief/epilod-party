import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");

function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("TextField uses logical RTL spacing and avoids Arabic inputId collisions", () => {
  const src = read("src/components/ui/TextField.tsx");
  assert.match(src, /rightSlot \? "pe-10" : ""/);
  assert.match(src, /absolute end-2\.5 flex items-center/);
  assert.doesNotMatch(src, /rightSlot \? "pr-10"/);
  assert.match(src, /ep-field-\$\{slug\}-\$\{fallbackId\}/);
});

test("ShortcutsModal renders via createPortal above Settings and shortcuts.ts includes global keys", () => {
  const modal = read("src/components/ShortcutsModal.tsx");
  const list = read("src/lib/shortcuts.ts");
  assert.match(modal, /createPortal\(/);
  assert.match(modal, /z-\[110\]/);
  assert.match(modal, /window\.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(modal, /<GlassHoverTip label=\{isAr \? "إغلاق" : "Close"\}>/);

  assert.match(list, /"Ctrl \+ \[", "Ctrl \+ \]"/);
  assert.match(list, /"Open Quick Switcher"/);
  assert.match(list, /"Open Friends drawer"/);
  assert.match(list, /"Report an issue"/);
});

test("BugReportOverlay portals, confirms dirty close, shows char counter, and slices Unicode safely", () => {
  const src = read("src/components/BugReportOverlay.tsx");
  assert.match(src, /createPortal\(/);
  const matches = src.match(/const handleRequestClose = useCallback/g) ?? [];
  assert.equal(matches.length, 1, "handleRequestClose must be defined exactly once");
  assert.match(src, /requestConfirm\(\{/);
  assert.match(src, /\{note\.length\}\/600/);
  assert.match(src, /Array\.from\(trimmedNote\)\.slice\(0, 96\)\.join\(""\)/);
  assert.match(src, /<GlassHoverTip label=\{isAr \? "إغلاق" : "Close"\}>/);
});

test("ContextMenu supports vertical arrow navigation, reaction tips, and LTR kbd badges", () => {
  const src = read("src/components/ui/ContextMenu.tsx");
  assert.match(src, /e\.key === "ArrowDown"/);
  assert.match(src, /e\.key === "ArrowUp"/);
  assert.match(src, /e\.key === "Home"/);
  assert.match(src, /e\.key === "End"/);
  assert.match(src, /<GlassHoverTip key=\{em\}/);
  assert.match(src, /<kbd dir="ltr"/);
});

test("SegmentedTabs removes ep-press transition conflict, replaces native title, and supports arrow keys", () => {
  const src = read("src/components/ui/SegmentedTabs.tsx");
  assert.doesNotMatch(src, /ep-press[^"]*transition/);
  assert.doesNotMatch(src, /\btitle=/);
  assert.match(src, /const tipText = item\.tipLabel \?\? item\.title;/);
  assert.match(src, /if \(e\.key === "ArrowRight"\)/);
  assert.match(src, /else if \(e\.key === "ArrowLeft"\)/);
});

test("TitleBar uses ps-1 and wraps window controls in GlassHoverTip", () => {
  const src = read("src/components/TitleBar.tsx");
  assert.match(src, /flex items-center gap-1 ps-1/);
  assert.doesNotMatch(src, /flex items-center gap-1 pl-1/);
  assert.match(src, /<GlassHoverTip label=\{t\("title\.minimize"\)\} placement="bottom">/);
  assert.match(src, /<GlassHoverTip label=\{isMaximized \? t\("title\.restore"\) : t\("title\.maximize"\)\} placement="bottom">/);
  assert.match(src, /<GlassHoverTip label=\{t\("title\.close"\)\} placement="bottom">/);
});

test("DesktopToastWindow handles Escape and ErrorBoundary confirms restore & surfaces copy errors", () => {
  const toast = read("src/components/ui/DesktopToastWindow.tsx");
  const err = read("src/components/ErrorBoundary.tsx");
  assert.match(toast, /if \(e\.key === "Escape"\)/);
  assert.match(toast, /ep-bar-icon-btn ep-press/);

  assert.match(err, /confirmRestore/);
  assert.match(err, /copyError/);
  assert.match(err, /<GlassHoverTip label=\{getLocale\(\) === "ar" \? "إغلاق النافذة" : "Close window"\}/);
});

test("EmojiPickerTray, NotificationStrip, SelectMenu, and ConfirmDialogModal uphold Phase 5 UX standards", () => {
  const emoji = read("src/components/ui/EmojiPickerTray.tsx");
  const notif = read("src/components/ui/NotificationStrip.tsx");
  const select = read("src/components/ui/SelectMenu.tsx");
  const confirm = read("src/components/ui/ConfirmDialogModal.tsx");

  assert.match(emoji, /aria-label=\{isAr \? "ابحث عن إيموجي" : "Search emoji"\}/);
  assert.match(emoji, /e\.key === "Escape" && query\.trim\(\)\.length > 0/);
  assert.match(emoji, /<GlassHoverTip label=\{isAr \? "مسح البحث" : "Clear search"\}>/);

  assert.match(notif, /formatPlural\("ar", item\.count,/);
  assert.match(notif, /formatPlural\("ar", pending\.length,/);
  assert.doesNotMatch(notif, /group-hover:line-clamp-none/);
  assert.match(notif, /\[layoutOrderKey\]/);
  assert.match(notif, /el\.style\.transform = "";\s*const rect = el\.getBoundingClientRect\(\);/);

  assert.match(select, /locale === "ar" \? "اختر…" : "Select…"/);
  assert.doesNotMatch(confirm, /border border-white\/\[0\.10\]/);
  assert.match(confirm, /id="ep-confirm-dialog-title"[\s\S]{0,60}dir="auto"/);

  const watchRoom = read("src/components/WatchRoom.tsx");
  const chatSidebar = read("src/components/ChatSidebar.tsx");
  assert.doesNotMatch(watchRoom, /cleanHeaderTitle[\s\S]{0,40}max-w-\[360px\]/);
  assert.match(watchRoom, /rightActions=\{\s*<>\s*\{roomCode && !miniMode/);
  assert.match(chatSidebar, /leading-snug line-clamp-2 break-words rtl:text-right/);
});
