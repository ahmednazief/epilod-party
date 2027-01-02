import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

test("MenuIcons exports bespoke crystal SVG icons for all menus", () => {
  const menuIconsSrc = readRepoFile("src/components/ui/MenuIcons.tsx");
  const expectedExports = [
    "MenuControlsIcon",
    "MenuSpeedIcon",
    "MenuAspectFrameIcon",
    "MenuPlayBarLayoutIcon",
    "MenuScreenIcon",
    "MenuMediaDiscIcon",
    "MenuTrackListIcon",
    "MenuSubtitlesOffIcon",
    "MenuAddFileIcon",
    "MenuTimingSyncIcon",
    "MenuPaletteIcon",
    "MenuFontIcon",
    "MenuBoldIcon",
    "MenuOverrideFansubIcon",
    "MenuEncodingIcon",
    "MenuAutoNextIcon",
    "MenuInterfaceIcon",
  ];

  for (const name of expectedExports) {
    assert.match(
      menuIconsSrc,
      new RegExp(`export function ${name}\\(`),
      `Missing exported custom menu icon ${name}`,
    );
  }
  assert.equal(menuIconsSrc.includes("<svg"), true);
  assert.equal(menuIconsSrc.includes('aria-hidden="true"'), true);
});

test("Playback, Subtitles, Episodes, and Select menus render clean custom crystal icons without section-title clutter", () => {
  const playback = readRepoFile("src/components/PlaybackPanel.tsx");
  for (const sym of ["PlayerVolumeIcon", "AppLockIcon", "AppRepeatIcon", "AppCheckIcon"]) {
    assert.equal(playback.includes(sym), true, `PlaybackPanel must use ${sym}`);
  }
  assert.equal(playback.includes("MenuSpeedIcon"), false);
  assert.equal(playback.includes("MenuAspectFrameIcon"), false);

  const subtitles = readRepoFile("src/components/SubtitlePanel.tsx");
  for (const sym of [
    "PlayerCaptionsIcon",
    "MenuAddFileIcon",
    "MenuSubtitlesOffIcon",
    "MenuEncodingIcon",
    "MenuFontIcon",
    "MenuBoldIcon",
    "MenuOverrideFansubIcon",
  ]) {
    assert.equal(subtitles.includes(sym), true, `SubtitlePanel must use ${sym}`);
  }
  assert.equal(subtitles.includes("MenuTimingSyncIcon"), false);
  assert.equal(subtitles.includes("MenuPaletteIcon"), false);

  const episodes = readRepoFile("src/components/EpisodesPanel.tsx");
  for (const sym of [
    "PlayerAutoNextIcon",
    "PlayerFollowIcon",
    "AppFolderIcon",
    "AppPlusIcon",
    "PlayerCaptionsIcon",
    "PlayerWatchedCheckIcon",
  ]) {
    assert.equal(episodes.includes(sym), true, `EpisodesPanel must use ${sym}`);
  }
  assert.equal(episodes.includes("lucide-react"), false, "EpisodesPanel must not import stock lucide-react icons");
  const playerIcons = readRepoFile("src/components/ui/PlayerIcons.tsx");
  assert.match(playerIcons, /export function PlayerAutoNextIcon\(/);
  assert.match(playerIcons, /export function PlayerFollowIcon\(/);
  assert.match(playerIcons, /export function PlayerCaptionsIcon[\s\S]*Stepped luminous subtitle bars inside screen frame/);

  const selectMenu = readRepoFile("src/components/ui/SelectMenu.tsx");
  assert.equal(selectMenu.includes("triggerIcon"), true);
  assert.equal(selectMenu.includes("MenuInterfaceIcon"), true);
});

test("ContextMenu component supports sectioned headers with icons and nested flyout submenus", () => {
  const ctx = readRepoFile("src/components/ui/ContextMenu.tsx");
  assert.equal(ctx.includes('type: "submenu"'), true);
  assert.equal(ctx.includes("ContextMenuSubmenuEntry"), true);
  assert.equal(ctx.includes('aria-haspopup="menu"'), true);
  assert.equal(ctx.includes("aria-expanded={subOpen}"), true);
  assert.equal(ctx.includes("fitsRight"), true);
  assert.equal(ctx.includes("ArrowRight"), true);
  assert.equal(ctx.includes("ArrowLeft"), true);
  assert.equal(ctx.includes("subPresence.mounted"), true);
  assert.equal(ctx.includes("entry.icon"), true);
});

test("WatchRoom and HomeScreen right-click menus are divided into sections with custom icons and submenus", () => {
  const watchRoom = readRepoFile("src/components/WatchRoom.tsx");
  assert.equal(watchRoom.includes("ctx-lbl-playback"), false, "Top-level bloated section headers should be removed");
  assert.equal(watchRoom.includes('id: "sub-close-media"'), false, "Duplicate sub-close-media entry should be removed");
  for (const dividerId of ["div-media-party", "div-app"]) {
    assert.equal(watchRoom.includes(dividerId), true, `WatchRoom ContextMenu missing divider ${dividerId}`);
  }
  for (const preservedId of [
    "rate-current-watch",
    "stream-start",
    "stream-controls",
    "ctx-highlight",
    "ctx-brb",
    "close-media",
  ]) {
    assert.equal(watchRoom.includes(`id: "${preservedId}"`), true, `WatchRoom ContextMenu missing preserved action ${preservedId}`);
  }
  for (const submenuId of [
    "sub-playback-opts",
    "sub-audio",
    "sub-subtitles",
    "sub-open-media",
    "sub-episodes",
    "sub-picture-window",
    "sub-party-controls",
    "sub-prefs-help",
  ]) {
    assert.equal(watchRoom.includes(submenuId), true, `WatchRoom ContextMenu missing submenu ${submenuId}`);
  }

  const homeScreen = readRepoFile("src/components/HomeScreen.tsx");
  assert.equal(homeScreen.includes("lobby-lbl-watch"), true);
  assert.equal(homeScreen.includes("lobby-lbl-app"), true);
  assert.equal(homeScreen.includes("lobby-sub-prefs"), true);
  assert.equal(homeScreen.includes("MenuMediaDiscIcon"), true);
});

test("Settings left sidebar clips ambient ::before aura so no phantom scrollbar appears", () => {
  const globalsCss = readRepoFile("src/styles/globals.css");
  assert.match(globalsCss, /\.ep-settings-sidebar\s*\{[\s\S]*overflow:\s*hidden;/);

  const settingsModal = readRepoFile("src/components/SettingsModal.tsx");
  assert.match(settingsModal, /<aside className="[^"]*ep-settings-sidebar[^"]*overflow-hidden/);
  assert.doesNotMatch(settingsModal, /<aside className="[^"]*ep-settings-sidebar[^"]*overflow-y-auto/);
});

test("TitleBar supports dragging out of maximized window state smoothly", () => {
  const titleBar = readRepoFile("src/components/TitleBar.tsx");
  assert.match(titleBar, /data-tauri-drag-region=\{isMaximized \? "false" : "deep"\}/);
  assert.equal(titleBar.includes("windowDragFromMaximized"), true);
  assert.equal(titleBar.includes("handleMaximizedTitleMouseDown"), true);

  const watchRoom = readRepoFile("src/components/WatchRoom.tsx");
  assert.doesNotMatch(watchRoom, /<span[^>]*data-tauri-drag-region/);

  const rustLib = readRepoFile("src-tauri/src/lib.rs");
  assert.equal(rustLib.includes("window_drag_from_maximized"), true);
  assert.equal(rustLib.includes("compute_drag_restore_bounds"), true);
});

test("All remaining app and installer controls use dedicated custom crystal icon components with zero raw inline SVGs", () => {
  const iconDirs = ["src/components", "installer/src"];
  const allowedSvgModules = new Set([
    path.normalize("src/components/ui/AppIcons.tsx"),
    path.normalize("src/components/ui/LobbyIcons.tsx"),
    path.normalize("src/components/ui/MenuIcons.tsx"),
    path.normalize("src/components/ui/PlayerIcons.tsx"),
    path.normalize("src/components/ui/ProfileAvatar.tsx"),
    path.normalize("src/components/ui/RoomNameEmoji.tsx"),
    path.normalize("src/components/ui/avatar/AvatarCustomizerStudio.tsx"),
    path.normalize("installer/src/components/InstallerIcons.tsx"),
  ]);

  const walk = (relDir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(path.join(REPO_ROOT, relDir), { withFileTypes: true })) {
      const rel = path.join(relDir, entry.name);
      if (entry.isDirectory()) {
        out.push(...walk(rel));
      } else if (entry.name.endsWith(".tsx") || entry.name.endsWith(".ts")) {
        out.push(rel);
      }
    }
    return out;
  };

  for (const dir of iconDirs) {
    for (const rel of walk(dir)) {
      if (allowedSvgModules.has(path.normalize(rel))) continue;
      const src = readRepoFile(rel).replace(/<svg[^>]*\bwidth="8"[\s\S]*?<\/svg>/g, "");
      assert.equal(src.includes("<svg"), false, `Unexpected raw inline <svg> in ${rel}`);
    }
  }

  const appIcons = readRepoFile("src/components/ui/AppIcons.tsx");
  for (const sym of [
    "AppMaximizeIcon",
    "AppUpdateProgressIcon",
    "AppSearchIcon",
    "AppSeasonFolderIcon",
  ]) {
    assert.match(appIcons, new RegExp(`export function ${sym}\\(`));
  }

  const playerIcons = readRepoFile("src/components/ui/PlayerIcons.tsx");
  for (const sym of [
    "PlayerReactionPickerIcon",
    "PartyAdminIcon",
    "PartyMismatchIcon",
    "PartyFpsMatchIcon",
    "PartyAlignSceneIcon",
  ]) {
    assert.match(playerIcons, new RegExp(`export function ${sym}\\(`));
  }

  const installerIcons = readRepoFile("installer/src/components/InstallerIcons.tsx");
  for (const sym of [
    "InstallerMinimizeIcon",
    "InstallerCloseIcon",
    "InstallerArrowIcon",
    "InstallerCheckIcon",
    "InstallerSlidersIcon",
    "InstallerFolderIcon",
    "InstallerResetIcon",
    "InstallerLaunchIcon",
  ]) {
    assert.match(installerIcons, new RegExp(`export function ${sym}\\(`));
  }

  const titleBar = readRepoFile("src/components/TitleBar.tsx");
  assert.equal(titleBar.includes("<AppMaximizeIcon"), true);
  assert.equal(titleBar.includes("<AppUpdateProgressIcon"), true);

  const reactionPopover = readRepoFile("src/components/ReactionPopover.tsx");
  assert.equal(reactionPopover.includes("<AppSearchIcon"), true);
  assert.equal(reactionPopover.includes("<PlayerReactionPickerIcon"), true);

  const mismatchBanner = readRepoFile("src/components/FileMismatchBanner.tsx");
  assert.equal(mismatchBanner.includes("<PartyMismatchIcon"), true);
  assert.equal(mismatchBanner.includes("<PartyFpsMatchIcon"), true);
  assert.equal(mismatchBanner.includes("<PartyAlignSceneIcon"), true);
  assert.equal(mismatchBanner.includes("<AppSeasonFolderIcon"), true);

  const roomPanel = readRepoFile("src/components/RoomPanel.tsx");
  assert.equal(roomPanel.includes("<PartyAdminIcon"), true);
  assert.equal(roomPanel.includes("<PartyFpsMatchIcon"), true);
  assert.equal(roomPanel.includes("<PartyAlignSceneIcon"), true);
  assert.equal(roomPanel.includes("<AppSeasonFolderIcon"), true);
});

test("Rounded floating menus clip corners with overflow-hidden shells and scroll via inset .ep-menu-scroll containers", () => {
  const globalsCss = readRepoFile("src/styles/globals.css");
  assert.match(globalsCss, /\.ep-menu-scroll\s*\{[^}]*overflow-anchor:\s*none;/);
  assert.match(
    globalsCss,
    /\.ep-menu-scroll::-webkit-scrollbar-thumb\s*\{[^}]*background-clip:\s*content-box;/,
  );
  assert.match(globalsCss, /\.ep-collapse\s*\{[\s\S]*grid-template-rows:\s*0fr;/);
  assert.doesNotMatch(globalsCss, /\.ep-collapse\s*\{[^}]*transform:\s*translateY/);

  const ctxMenu = readRepoFile("src/components/ui/ContextMenu.tsx");
  assert.doesNotMatch(ctxMenu, /ep-glass-submenu[\s\S]{0,180}overflow-y-auto/);
  assert.equal(ctxMenu.includes("menuScrollRef"), true);
  assert.equal(ctxMenu.includes("subScrollRef"), true);
  assert.match(ctxMenu, /overflow-hidden rounded-\[18px\] py-2 flex flex-col select-none/);
  assert.match(ctxMenu, /ep-menu-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-1\.5/);

  const selectMenu = readRepoFile("src/components/ui/SelectMenu.tsx");
  assert.doesNotMatch(selectMenu, /ep-glass-submenu[^"]*overflow-y-auto/);
  assert.match(selectMenu, /ep-glass-submenu fixed z-\[132\] overflow-hidden rounded-2xl py-2 flex flex-col/);
  assert.match(selectMenu, /ep-menu-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-1\.5/);

  const watchRoom = readRepoFile("src/components/WatchRoom.tsx");
  assert.doesNotMatch(watchRoom, /popover\.value\.tab === "reactions"[\s\S]{0,200}: "overflow-y-auto/);
  assert.match(watchRoom, /flex flex-col overflow-hidden rounded-\[22px\] p-3\.5/);
  assert.match(watchRoom, /ep-menu-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden -me-2\.5 pe-2\.5/);

  const homeScreen = readRepoFile("src/components/HomeScreen.tsx");
  assert.doesNotMatch(homeScreen, /max-h-\[calc\(100vh-4rem\)\] overflow-y-auto/);
  assert.match(homeScreen, /max-h-\[calc\(100vh-4rem\)\] overflow-hidden rounded-\[26px\] flex flex-col/);
});

function listSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

test("Source files use bespoke custom SVG icons with zero lucide-react imports", () => {
  const sourceFiles = listSourceFiles(path.join(REPO_ROOT, "src"));
  assert.equal(sourceFiles.length > 0, true);
  for (const file of sourceFiles) {
    const content = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(
      content,
      /from\s+["']lucide-react["']|import\s*\(\s*["']lucide-react["']\s*\)/,
      `Found generic lucide-react import in ${path.relative(REPO_ROOT, file)}`,
    );
  }
});

test("Close series/video action lives in the right-click context menu instead of the play bar", () => {
  const transportBar = readRepoFile("src/components/TransportBar.tsx");
  assert.equal(transportBar.includes("onCloseMedia"), false);
  assert.equal(transportBar.includes("Close current video"), false);

  const watchRoom = readRepoFile("src/components/WatchRoom.tsx");
  assert.equal(watchRoom.includes('id: "close-media"'), true);
  assert.equal(watchRoom.includes("Close Series"), true);
  assert.equal(watchRoom.includes("Close Video"), true);
});

test("Phase 8 (8.1-8.3): GlassHoverTip placement/edge-clamp runtime math, peer menu distinct icons, and frosted date pills", async () => {
  // 8.1: Runtime unit test of GlassHoverTip placement & horizontal edge clamping
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-tip-test-"));
  try {
    const outFile = path.join(outDir, "tip.mjs");
    buildSync({
      stdin: {
        contents: `export { computeGlassHoverTipCoords, computeGlassHoverTipNudgeX } from "./src/components/ui/GlassHoverTip.tsx";`,
        resolveDir: REPO_ROOT,
        loader: "ts",
      },
      outfile: outFile,
      bundle: true,
      treeShaking: true,
      format: "esm",
      platform: "node",
      target: "node22",
      logLevel: "silent",
    });
    const tipMod = (await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`)) as {
      computeGlassHoverTipCoords: typeof import("../src/components/ui/GlassHoverTip").computeGlassHoverTipCoords;
      computeGlassHoverTipNudgeX: typeof import("../src/components/ui/GlassHoverTip").computeGlassHoverTipNudgeX;
    };

    // Normal button in middle of viewport stays above ("top")
    const mid = tipMod.computeGlassHoverTipCoords({ left: 400, width: 40, top: 300, bottom: 332 }, 720);
    assert.equal(mid.resolvedPlacement, "top");
    assert.equal(mid.anchorX, 420);
    assert.equal(mid.bottom, 720 - 300 + 9);

    // Button at very top edge (top=10 < 26) flips cleanly to "bottom"
    const topEdge = tipMod.computeGlassHoverTipCoords({ left: 100, width: 32, top: 10, bottom: 36 }, 720, "top", true);
    assert.equal(topEdge.resolvedPlacement, "bottom");
    assert.equal(topEdge.top, 45);

    // Multi-line tooltip threshold (minSpace=88) flips near top edge and stays "top" when clear
    const multiFlip = tipMod.computeGlassHoverTipCoords({ left: 100, width: 32, top: 60, bottom: 88 }, 720, "top", true, 88);
    assert.equal(multiFlip.resolvedPlacement, "bottom");
    const multiClear = tipMod.computeGlassHoverTipCoords({ left: 100, width: 32, top: 120, bottom: 148 }, 720, "top", true, 88);
    assert.equal(multiClear.resolvedPlacement, "top");

    // Horizontal clamping prevents left/right viewport overflow
    assert.equal(tipMod.computeGlassHoverTipNudgeX(20, 120, 1280), 52); // minCenter=72 -> +52
    assert.equal(tipMod.computeGlassHoverTipNudgeX(1265, 120, 1280), -57); // maxCenter=1208 -> -57
    assert.equal(tipMod.computeGlassHoverTipNudgeX(640, 120, 1280), 0);

    // Bottom-placed tooltips shift right past the cursor while still clamping inside viewport
    assert.equal(tipMod.computeGlassHoverTipNudgeX(640, 120, 1280, 12, "bottom"), 66);
    assert.equal(tipMod.computeGlassHoverTipNudgeX(1240, 120, 1280, 12, "bottom"), -32);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }

  const homeScreen = readRepoFile("src/components/HomeScreen.tsx");
  const globeIdx = homeScreen.indexOf("<AppGlobeIcon");
  assert.ok(globeIdx > 0, "Language toggle AppGlobeIcon must exist in HomeScreen.tsx");
  const tipStart = homeScreen.lastIndexOf("<GlassHoverTip", globeIdx);
  const tipEnd = homeScreen.indexOf("</GlassHoverTip>", globeIdx);
  assert.ok(tipStart > 0 && tipEnd > globeIdx, "Language toggle must be wrapped in GlassHoverTip");
  const globeSlice = homeScreen.slice(tipStart, tipEnd);
  assert.equal(globeSlice.includes("title={"), false, "Language toggle must not use native title tooltip");

  const tipSource = readRepoFile("src/components/ui/GlassHoverTip.tsx");
  assert.equal(tipSource.includes('placement = "top"'), true);
  assert.equal(tipSource.includes("allowFlip = true"), true);

  const sourceFiles = listSourceFiles(path.join(REPO_ROOT, "src"));
  for (const file of sourceFiles) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    if (
      rel === "src/components/TitleBar.tsx" ||
      rel === "src/components/ui/GlassHoverTip.tsx" ||
      rel === "src/components/ui/avatar/AvatarCustomizerStudio.tsx"
    ) continue;
    const content = fs.readFileSync(file, "utf8");
    const tipMatches = content.match(/<GlassHoverTip[^>]*placement=["']bottom["']/g);
    assert.equal(tipMatches, null, `Unexpected GlassHoverTip placement="bottom" in ${rel}`);
  }

  // 8.2: FriendsDrawer peer menu uses distinct icons for Clear chat (AppTrashIcon), Remove friend (AppUserRemoveIcon), Block user (AppShieldBlockIcon)
  const friendsDrawer = readRepoFile("src/components/FriendsDrawer.tsx");
  const removeIdx = friendsDrawer.indexOf("Remove friend");
  assert.ok(removeIdx > 0, "Remove friend button must exist in FriendsDrawer.tsx");
  const peerMenuSlice = friendsDrawer.slice(Math.max(0, removeIdx - 2200), removeIdx + 2200);
  assert.equal(peerMenuSlice.includes("Clear chat"), true);
  assert.equal(peerMenuSlice.includes("<AppTrashIcon"), true);
  assert.equal(peerMenuSlice.includes("<AppUserRemoveIcon"), true);
  assert.equal(peerMenuSlice.includes("<AppShieldBlockIcon"), true);

  // 8.3: Both ChatSidebar and FriendsDrawer render formatChatDayLabel inside .ep-chat-day-pill with frosted backdrop-filter CSS
  const chatSidebar = readRepoFile("src/components/ChatSidebar.tsx");
  assert.match(chatSidebar, /ep-chat-day-pill[\s\S]{0,200}formatChatDayLabel\(dayGroup\.dayTimestampMs\)/);
  assert.match(friendsDrawer, /ep-chat-day-pill[\s\S]{0,200}formatChatDayLabel\(dayGroup\.dayTimestampMs\)/);

  const css = readRepoFile("src/styles/globals.css");
  const dayPillMatch = css.match(/\.ep-chat-day-pill[\s\S]*?\}/);
  assert.ok(dayPillMatch, ".ep-chat-day-pill rule must exist in src/styles/globals.css");
  assert.equal(dayPillMatch[0].includes("rgba(16, 16, 28, 0.56)"), true);
  assert.equal(dayPillMatch[0].includes("backdrop-filter: blur(18px) saturate(185%)"), true);
});

test("Pre-play poster, play bar, and context menu expose change and close video controls cleanly", () => {
  const stage = readRepoFile("src/components/PartyVoiceStage.tsx");
  assert.equal(stage.includes("onCloseMedia?: () => void;"), true);
  assert.equal(stage.includes("renderPrePlayPrimaryAction(false)"), true);
  assert.equal(stage.includes("renderPrePlayPrimaryAction(true)"), true);
  assert.equal(stage.includes("ep-popover-bloom"), true);
  assert.equal(stage.includes("ep-popover-bloom-out"), true);
  assert.equal(stage.includes("dockMediaBoxRef"), true);
  assert.equal(stage.includes("Change Movie"), true);
  assert.equal(stage.includes("تغيير الفيلم"), true);
  assert.equal(stage.includes("Close Video"), true);
  assert.equal(stage.includes("إغلاق الفيديو"), true);

  const watchRoom = readRepoFile("src/components/WatchRoom.tsx");
  assert.equal(watchRoom.includes("onCloseMedia={() => void handleCloseMedia()}"), true);

  const closeMediaStart = watchRoom.indexOf("const handleCloseMedia = useCallback");
  assert.ok(closeMediaStart > 0, "handleCloseMedia must exist in WatchRoom.tsx");
  const closeMediaSlice = watchRoom.slice(closeMediaStart, closeMediaStart + 2200);
  assert.equal(closeMediaSlice.includes("setPrePlayDismissed(false)"), true);
  assert.equal(closeMediaSlice.includes("setRoomEntryPrePlayEligible(false)"), true);
  assert.equal(closeMediaSlice.includes("streamHostStop()"), true);
  assert.equal(closeMediaSlice.includes("streamViewerLeave()"), true);
  assert.equal(closeMediaSlice.includes("useStreamStore.getState().reset()"), true);

  const subPrefsIdx = watchRoom.indexOf('id: "sub-prefs-help"');
  const closeMediaEntryIdx = watchRoom.indexOf('id: "close-media"');
  const leaveRoomIdx = watchRoom.indexOf('id: "leave-room"');
  assert.ok(subPrefsIdx > 0 && closeMediaEntryIdx > subPrefsIdx && leaveRoomIdx > closeMediaEntryIdx,
    "id: \"close-media\" must live at top level after id: \"sub-prefs-help\" and immediately before id: \"leave-room\"");

  const menuIcons = readRepoFile("src/components/ui/MenuIcons.tsx");
  assert.equal(menuIcons.includes("export function MenuCloseVideoIcon"), true);
  assert.equal(watchRoom.includes("MenuCloseVideoIcon"), true);
  const partyVoiceStage = readRepoFile("src/components/PartyVoiceStage.tsx");
  assert.equal(partyVoiceStage.includes("MenuCloseVideoIcon"), true);

  const transportBar = readRepoFile("src/components/TransportBar.tsx");
  const fitStart = transportBar.indexOf("function applyPlayBarFitLevel");
  const fitEnd = transportBar.indexOf("function getPlayBarLayoutKey");
  assert.ok(fitStart > 0 && fitEnd > fitStart);
  const fitBody = transportBar.slice(fitStart, fitEnd);
  const step1 = fitBody.slice(fitBody.indexOf("if (fitLevel >= 1)"), fitBody.indexOf("if (fitLevel >= 2)"));
  const step4 = fitBody.slice(fitBody.indexOf("if (fitLevel >= 4)"), fitBody.indexOf("if (fitLevel >= 5)"));
  assert.equal(step1.includes("showOpenFileButton = false"), false, "fitLevel 1 must not hide Open/Change video button");
  assert.equal(step4.includes("showOpenFileButton = false"), true, "fitLevel 4 should hide Open/Change video button as last resort");
  assert.equal(transportBar.includes("Change video"), true);
  assert.equal(transportBar.includes("تغيير الفيديو"), true);
});
