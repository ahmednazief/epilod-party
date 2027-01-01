import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");

function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("CinemaTicketCard masks companions, handles heart-only tickets, localizes PNG, and notifies on clipboard failure", () => {
  const src = read("src/components/ui/CinemaTicketCard.tsx");
  assert.match(src, /hideParticipants/);
  assert.match(src, /displayCompanions/);
  assert.match(src, /const hasScore = ticket\.rating >= 0\.75;/);
  assert.match(src, /تذكرة إيبيلود · دخول فردي/);
  assert.match(src, /pushNote\(/);
  assert.match(src, /<GlassHoverTip label=\{isAr \? "نسخ التذكرة كصورة PNG"/);
});

test("EpisodesPanel confirms clearQueue, isolates breakdown Escape, uses formatPlural, and replaces native titles", () => {
  const src = read("src/components/EpisodesPanel.tsx");
  assert.match(src, /requestConfirm\(\{[\s\S]{0,600}clearQueue\(\)/);
  assert.match(src, /e\.stopPropagation\(\);\s*\n\s*setBreakdownPopover\(null\);/);
  assert.match(src, /window\.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(src, /formatPlural\("ar", diffDays/);
  assert.match(src, /formatPlural\("ar", watchedCount/);
  assert.doesNotMatch(src, /\btitle=/);
  assert.doesNotMatch(src, /\bpr-0\.5\b/);
  assert.match(src, /dir="auto"[^>]*>[\s\S]{0,40}\{headerTitle\}/);
});

test("MyRatingsModal fixes ep-press transition conflict, normalizes Arabic search, clears on Escape, and auto-resets confirmDelete", () => {
  const src = read("src/components/ui/MyRatingsModal.tsx");
  assert.doesNotMatch(src, /ep-press[^"]*transition/);
  assert.match(src, /function normalizeSearchText\(/);
  assert.match(src, /if \(query\.trim\(\)\.length > 0\) \{\s*\n\s*setQuery\(""\);\s*\n\s*return;\s*\n\s*\}/);
  assert.match(src, /window\.setTimeout\(\(\) => setConfirmDelete\(false\), 3500\)/);
  assert.match(src, /formatPlural\("ar", count,/);
  assert.doesNotMatch(src, /title=\{t\("ratings\.love"\)\}/);
  assert.match(src, /<GlassHoverTip label=\{t\("common\.close"\)\}>/);
});

test("ReactionPopover clears query on close/Escape, confirms resetReactionPresets, uses ms-1, and wraps clear/slot tips", () => {
  const src = read("src/components/ReactionPopover.tsx");
  assert.match(src, /if \(!pickerOpen\) \{[\s\S]{0,120}setQuery\(""\);/);
  assert.match(src, /else if \(query\.trim\(\)\.length > 0\) \{\s*\n\s*setQuery\(""\);/);
  assert.match(src, /requestConfirm\(\{[\s\S]{0,600}resetReactionPresets\(\)/);
  assert.match(src, /className="inline-flex items-center ms-1 shrink-0"/);
  assert.doesNotMatch(src, /className="inline-flex items-center ml-1 shrink-0"/);
  assert.match(src, /<GlassHoverTip label=\{isAr \? "مسح البحث" : "Clear search"\}/);
  assert.doesNotMatch(src, /aria-pressed=\{isSelected\}\s*\n\s*title=/);
});

test("RatingOverlay adds GlassHoverTip to close buttons, keyboard access on collapsed voters, and softens badge", () => {
  const src = read("src/components/RatingOverlay.tsx");
  assert.match(src, /<GlassHoverTip label=\{isAr \? "إغلاق" : "Close"\}>/);
  assert.match(src, /<GlassHoverTip label=\{isAr \? "إغلاق \(Esc\)" : "Close \(Esc\)"\}>/);
  assert.match(src, /role=\{barCollapsed \? "button" : undefined\}/);
  assert.match(src, /tabIndex=\{barCollapsed \? 0 : undefined\}/);
  assert.doesNotMatch(src, /bg-black\/45 border border-white\/10/);
});

test("NextEpisodeOverlay resets postRatingQuickAdvance on videoKey change and SkipIntroOverlay uses formatPlural", () => {
  const nextSrc = read("src/components/NextEpisodeOverlay.tsx");
  const skipSrc = read("src/components/SkipIntroOverlay.tsx");
  assert.match(nextSrc, /setPostRatingQuickAdvance\(false\);[\s\S]{0,160}\}, \[videoKey\]\);/);
  assert.match(nextSrc, /ep-glass-liquid-pill ep-press/);
  assert.match(skipSrc, /formatPlural\(locale, voters\.length,/);
  assert.match(skipSrc, /ep-glass-liquid-pill ep-press/);
});

test("FloatingReactionsOverlay truncates Unicode safely and EpisodeTitleCard uses logical start offset", () => {
  const floatSrc = read("src/components/FloatingReactionsOverlay.tsx");
  const titleSrc = read("src/components/ui/EpisodeTitleCard.tsx");
  assert.match(floatSrc, /Array\.from\(clean\)/);
  assert.match(floatSrc, /measureCanvasRef/);
  assert.match(titleSrc, /start-5 sm:start-7/);
  assert.doesNotMatch(titleSrc, /left-5 sm:left-7/);
});
