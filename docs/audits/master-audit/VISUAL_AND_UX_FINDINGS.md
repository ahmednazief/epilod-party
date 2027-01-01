# Epilod Party — Phase 13 & 14 Visual UI, Animations, UX, Responsiveness, Accessibility & Localization Findings (`v0.4.3`)

**Audit Phases:** Phase 13 (Animations, Visual UI, Interaction, Navigation & UX) & Phase 14 (Responsiveness across 7 Viewports, Accessibility & i18n) — Batch 3  
**Domains Covered:** `D17`, `D18`, `D19`, `D20`, `D21`, `D27`, `D28`, `D36`, `D38`  
**Baseline Commit:** `4f5b24c`  
**Live Inspection Target:** Local Vite dev server (`http://localhost:1420/`) — **0 console errors, 0 uncaught page errors**.  
**Captured Screenshots (`14` files in `docs/audits/master-audit/evidence/screenshots/`):**
`phase13-homescreen-1366x768.png`, `phase13-avatar-studio-1366x768.png`, `phase13-friends-drawer-1366x768.png`, `phase13-watch-squads-modal.png`, `phase13-settings-playback.png`, `phase13-shortcuts-modal.png`, `phase13-quick-switcher-modal.png`, `phase14-800x600-homescreen.png`, `phase14-1024x768-homescreen.png`, `phase14-1280x720-homescreen.png`, `phase14-1600x900-homescreen.png`, `phase14-1920x1080-homescreen.png`, `phase14-2560x1440-homescreen.png`, `phase14-800x600-friends-overlap.png`.

---

## 1. Inspected vs. Unreachable Surfaces (Honest Boundary)

| Surface | Status | Verdict | Notes |
| --- | --- | --- | --- |
| `HomeScreen`, Profile Popover, `AvatarCustomizerStudio` | Visually & interactively tested | `PARTIAL` | `DEF-035` (`maxLength={48}` vs 24 cap, missing `dir="auto"`); studio height `907.7px` at `1366×768` |
| `FriendsDrawer` & `WatchSquadsModal` | Visually & interactively tested | `FAIL` | `DEF-021` (broken join UI), `DEF-034` (missing `role="dialog"`, close `aria-label`, focus trap, Escape), lingering tooltip |
| `SettingsModal` (all 9 tabs), `ShortcutsModal`, `QuickSwitcherModal` | Visually & interactively tested | `PARTIAL` | `DEF-033` (Playback switch misalignment), `DEF-034` (`QuickSwitcherModal` missing `role="dialog"`), `DEF-017` (Discord-only UI & `0.1.5`) |
| **7 Viewport Sizes (`800×600`..`2560×1440`)** | Screenshot-verified at all 7 sizes | `PARTIAL` | `1024×768` through `2560×1440` pass with zero horizontal overflow; **`800×600` overlaps header buttons when `FriendsDrawer` is open (`DEF-036`)** (mitigated in Tauri desktop by `minWidth: 1024, minHeight: 640`) |
| **Animations & `prefers-reduced-motion`** | Code + live modal/drawer transitions | `PASS` | `globals.css:5319` + `reducedMotion` store respected across `ChatSidebar`, `FloatingReactionsOverlay`, `PartyVoiceStage`, `TransportBar`, `AnimatedCollapse` |
| **In-Room `WatchRoom` + `mpv` HWND + Native File Dialogs** | Unreachable in browser-only Vite mode | `BLOCKED` | Marked `BLOCKED` (`BLK-004`, `BLK-010`) — requires live Windows desktop Tauri + `mpv.exe` |

---

## 2. Confirmed Phase 13 & 14 Defects

### `DEF-033` [`P4` Cosmetic — `D18.1`] `"Seekbar thumbnail previews"` Switch Misaligned Left in `SettingsModal` → `Playback`
- **Location:** [SettingsModal.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/SettingsModal.tsx#L1231-L1240), [phase13-settings-playback.png](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/screenshots/phase13-settings-playback.png)
- **Root Cause:** The row container adds `pr-3` (12px right padding) around `ComfortSwitchRow` so the switch sits ~12px left of the toggles directly above it.

### `DEF-034` [`P3` Low — `D27` Accessibility / `D20`] `WatchSquadsModal` & `QuickSwitcherModal` Missing Dialog ARIA Semantics, Focus Trap, and Close Button `aria-label`
- **Location:** [WatchSquadsModal.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/ui/WatchSquadsModal.tsx#L128-L144), [QuickSwitcherModal.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/ui/QuickSwitcherModal.tsx)
- **Root Cause:** Unlike `SettingsModal` and `ShortcutsModal` (which use `useModalFocusTrap`), `WatchSquadsModal` lacks `useModalFocusTrap`, `Escape` dismissal, `role="dialog"`, `aria-modal="true"`, and an `aria-label` on its icon-only close button. `QuickSwitcherModal` also omits `role="dialog"` / `aria-modal="true"`.

### `DEF-035` [`P4` Cosmetic — `D28` / `D18.5`] Profile Display Name `<input>` Uses `maxLength={48}` Despite 24-Char Cap and Lacks `dir="auto"`
- **Location:** [HomeScreen.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/HomeScreen.tsx#L3327)
- **Root Cause:** `sanitizeUsernameDraft` truncates at `MAX_DISPLAY_NAME_LENGTH = 24`, while the HTML attribute is `maxLength={48}` and omits `dir="auto"` for Arabic/RTL input alignment.

### `DEF-036` [`P3` Low — `D19` Responsiveness] `800×600` Viewport Overlaps `Viewer` Pill & `Friends` Button When `FriendsDrawer` Is Open
- **Location:** [HomeScreen.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/HomeScreen.tsx), [phase14-800x600-friends-overlap.png](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/screenshots/phase14-800x600-friends-overlap.png)
- **Root Cause:** At `800×600`, opening the `352px` `FriendsDrawer` compresses the header so `Friends` overlaps `Viewer` by ~38.6px. (Desktop Tauri enforces `minWidth: 1024`, so this affects browser/narrow-viewport contexts only.)
