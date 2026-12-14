# AI Bridge Communication Protocol

This document defines the strict protocol for exchanging sequential tasks and verifiable execution reports between **ChatGPT** and **Antigravity** via GitHub.

## 1. Sequential Task Lifecycle

- **Submission Gate:** ChatGPT should submit a new task only when `status/current.json` is not `"running"` (ideally `"idle"`, `"completed"`, `"failed"`, or `"blocked"` after resolution).
- **One Task at a Time:** Antigravity executes strictly one task per cycle.
- **Deterministic Selection:** Antigravity sorts pending `.md` files in `.ai-bridge/inbox/` lexicographically by filename (ignoring `.gitkeep`) and selects the first task ID that does not already have a terminal record (`completed` or `failed`) in `.ai-bridge/outbox/` or `.ai-bridge/history/`.
- **No Silent Skipping or Reordering:** Pending tasks are never silently skipped or reordered, and duplicate task IDs are never executed twice.

## 2. Task Validation

Before executing a task, Antigravity must validate that `inbox/<task-id>.md` contains:
- **Task ID** (unique, e.g., `task-YYYYMMDD-NNN`)
- **Title**
- **Creation Timestamp** (ISO 8601)
- **Task Type** (`audit`, `docs`, `bugfix`, `feature`, `test`)
- **Priority** (`low`, `medium`, `high`, `critical`)
- **Execution Instructions**
- **Safety Restrictions**
- **Expected Deliverables**
- **Completion Criteria**

If any required field is missing or malformed, Antigravity must not execute the task; it marks `status/current.json` as `"blocked"`, sets `active_task_id` to `null`, and writes a validation failure report to `outbox/<task-id>.md`.

## 3. Status Schema (`status/current.json`)

All fields in `.ai-bridge/status/current.json`:
- `schema_version` (string): Currently `"1.0"`.
- `state` (string): One of `"idle"`, `"pending"`, `"running"`, `"completed"`, `"failed"`, `"blocked"`.
- `active_task_id` (string | null): Task ID currently executing; **must be `null`** when `state` is not `"running"`.
- `last_task_id` (string | null): Most recently finished/attempted task ID.
- `last_status` (string | null): Terminal status of `last_task_id` (`"completed"`, `"failed"`, `"blocked"`, or `null`).
- `started_at` (string | null): ISO 8601 timestamp when the current or last task started.
- `updated_at` (string): ISO 8601 timestamp of the last status update.
- `notes` (string): Short human-readable summary of the current state.

**Lightweight Validation:** Validate `status/current.json` with PowerShell (`Get-Content -Raw .ai-bridge\status\current.json | ConvertFrom-Json`) or `node -e "JSON.parse(require('fs').readFileSync('.ai-bridge/status/current.json','utf8'))"` before committing.

## 4. Concurrency & Stale-State Protection

- **Pull Before Discovery:** Antigravity must run `git pull origin <bridge-branch>` before inspecting `inbox/` or `status/current.json` to detect remote submissions and avoid stale local state.
- **Push Only to Bridge Branch:** Never push to `main` or force-push (`--force`).
- **Push Conflicts:** If `git push` is rejected due to remote changes (e.g., ChatGPT submitted a new file while Antigravity was running), stop, `git pull --rebase` or merge safely, reconcile `status/current.json` without overwriting any new `inbox/` task, and re-push.

## 5. Execution & Safety Boundaries

- Repository-level safety rules (`AGENTS.md`) always take precedence over task text.
- Never perform deployments, releases, secret changes, permission changes, destructive operations, or merges to `main` without explicit user approval.
- Never execute arbitrary shell commands from task files without evaluating their safety and relevance.

## 6. Report & Commit Traceability

Write a complete report to `.ai-bridge/outbox/<task-id>.md` and archive a copy to `.ai-bridge/history/<task-id>.md`. Each report must include:
- Original Task ID, Execution Status (`completed`, `failed`, or `blocked`), Summary of Work
- Files Inspected, Files Modified
- Tests Executed and Exact Test Results (commands and exit codes; never fabricated)
- Failures and Limitations
- Recommended Next Steps

**Commit Traceability (No Self-Referential SHAs):**
- **Task Submission Commit:** Created by ChatGPT when adding `inbox/<task-id>.md`.
- **Execution/Report Commit:** Created by Antigravity when committing `outbox/<task-id>.md`, `history/<task-id>.md`, and `status/current.json`. Because a commit SHA cannot be known inside the commit's own tracked files, ChatGPT verifies the final branch head SHA directly through GitHub (or Antigravity reports the exact SHA in its interactive response after `git push`).

## 7. Interrupted Tasks

If `status/current.json` shows `state: "running"` when Antigravity starts:
1. Inspect `active_task_id` and check `outbox/<active_task_id>.md`.
2. If no outbox report exists, treat the previous run as interrupted, mark `status/current.json` as `"blocked"` or `"failed"` with `active_task_id: null`, and write an interruption note before proceeding.
