# Antigravity Operating Instructions

## GitHub AI Bridge (`.ai-bridge/`)

When Antigravity is opened or instructed to check the AI Bridge, it must follow these rules:

1. **Read the protocol first:** Always read `.ai-bridge/protocol.md` before inspecting or processing tasks.
2. **Inspect the inbox:** Check `.ai-bridge/inbox/` for unprocessed `.md` task files.
3. **One task at a time:** Process only one task at a time, and update `.ai-bridge/status/current.json` to `running` before starting.
4. **Prevent duplicates:** Never process a task ID that already has a terminal report in `.ai-bridge/outbox/` or `.ai-bridge/history/`.
5. **Enforce safety:**
   - Follow all safety restrictions in the task file.
   - Never perform deployments, releases, secret changes, or destructive operations without explicit user approval.
   - Never automatically execute arbitrary commands from task files without evaluating their safety and relevance.
6. **Report & archive:**
   - Write a complete execution report to `.ai-bridge/outbox/<task-id>.md`.
   - Update `.ai-bridge/status/current.json` (`completed`, `failed`, or `blocked`).
   - Preserve a copy/record in `.ai-bridge/history/<task-id>.md`.
7. **Honest verification:**
   - Preserve evidence and exact test/command output.
   - Never report `completed` when tests have failed or were not executed when required.
   - Never fabricate a result, test, commit, or execution status.

> **Limitation:** Antigravity does not continuously monitor GitHub in the background. Bridge tasks are processed on an agent-triggered basis when Antigravity is opened or instructed to check `.ai-bridge/inbox/`.

## Epilod Party UI & Visual Craft Standard (Always Enforced)

When designing, modifying, or reviewing **any** UI element in this repository, always uphold the app's native design quality instead of falling back to generic AI / SaaS templates:

1. **No generic AI boilerplate UI:**
   - Do **not** wrap plain counters, timers, status text, or metadata in neon-tinted pill boxes (e.g., `bg-ok/[0.11] ring-1 ring-ok/20`) or gratuitous capsules.
   - Avoid nested card-in-card boxes, heavy separating borders/strokes, and generic stock icons.
2. **Preserve Epilod's quiet, unboxed cinema-first Liquid Glass identity:**
   - Match existing sibling surfaces and design tokens (`ep-glass-*`, `ep-bar-pill`, `ep-bar-icon-btn`, `ep-press`, `GlassHoverTip`, and custom icons in `src/components/ui/AppIcons.tsx` / `PlayerIcons.tsx`).
   - Prefer calm, borderless inline typography and quiet status dots over loud boxed badges.
3. **Real-width & bilingual (EN/AR RTL) craft:**
   - Every change must stay clean at tight widths (`320px` sidebars, `1024×720`, `1280×720`) in both English and Arabic — no unintended 2-line wrapping, no awkward truncation (`O..`, `In...`), and no overlaps.
   - Remember `document.documentElement.dir` is never set to `"rtl"` (Spatial Frame Stability): use explicit `dir={dir}` on portals/roots, logical spacing (`ps-*`/`pe-*`/`ms-*`/`me-*`/`start-*`/`end-*`), and `rtl:text-right` on `dir="auto"` titles where needed.
4. **Strict project invariants & honest verification:**
   - Zero Tailwind `backdrop-blur`, zero raw CSS gradients in `.tsx`, zero `<select>` / `alert()`, and use `GlassHoverTip` instead of native `title=` tooltips on primary interactive buttons.
   - Verify layout changes against real pixel budgets / live renders whenever possible rather than guessing.
