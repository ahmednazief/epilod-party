# Epilod Party — Phase 15 Performance, Resource Management & Long-Run Reliability Findings (`v0.4.3`)

**Audit Phase:** Phase 15 (Batch 3)  
**Domains Covered:** `D23` (Performance & Resource Management), `D30` (Long-Running Session Reliability)  
**Baseline Commit:** `4f5b24c`  
**Raw Evidence Log:** [phase15-bundle-and-selectors.txt](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/performance/phase15-bundle-and-selectors.txt)

---

## 1. Bundle, Listener, Timer & Selector Measurements

| Metric | Observed Value | Assessment |
| --- | --- | --- |
| Main JS Chunk (`dist/assets/index-*.js`) | **`1,109.5 KB`** | Large initial bundle (local WebView2 loads from disk, but cold-parse time scales with size) |
| Lazy `WatchRoom` JS Chunk | **`540.2 KB`** | Code-split from Home |
| CSS Bundle (`index-*.css`) | **`242.0 KB`** | Single stylesheet |
| `addEventListener` vs `removeEventListener` (`src/`) | `99` vs `94` | 5-listener delta corresponds to process-lifetime module listeners (`beforeunload`, `unhandledrejection`) |
| `setInterval` Sites (`src/`) | **`20`** across 16 files | Bounded intervals with cleanup; `FriendsDrawer` holds 4 |
| Broad Zustand Selectors (`use*Store()`) | **`1`** (`WatchSquadsModal.tsx:34`) | `const app = useAppStore();` subscribes to entire global store (`DEF-037`) |
| Long-Run Soak Tests (15m / 60m voice, 1h/3h/6h app) | `2` Rust `#[ignore]`d (`BLK-006`) | `BLOCKED` / `NOT TESTED` under bounded audit window |

---

## 2. Confirmed Phase 15 Defect

### `DEF-037` [`P3` Low — `D23` Performance] `WatchSquadsModal` Subscribes to Entire `useAppStore()` Without a Selector
- **Location:** [WatchSquadsModal.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/ui/WatchSquadsModal.tsx#L34)
- **Root Cause:** `const app = useAppStore();` subscribes the modal to every slice in `useAppStore` (including `peerWatcherIds`, `roomCode`, and unrelated settings), triggering full modal re-renders on unrelated global state updates while open.
- **Remediation:** Replace with granular selectors (`useAppStore((s) => s.username)`, `s.avatarId`, `s.enterRoom`).
