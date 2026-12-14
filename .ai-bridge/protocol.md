# AI Bridge Communication Protocol

This document defines the strict protocol for exchanging tasks and execution reports between **ChatGPT** and **Antigravity** via GitHub.

## 1. Task Discovery

Antigravity discovers pending tasks by:
1. Reading `.ai-bridge/status/current.json`.
2. Listing all `.md` files in `.ai-bridge/inbox/` (ignoring `.gitkeep`).
3. Checking whether each task ID already has a matching report in `.ai-bridge/outbox/` or `.ai-bridge/history/`.
4. Any task in `inbox/` without a completed/failed record in `outbox/` or `history/` is considered **pending**.

## 2. Task Validation

Before executing a task, Antigravity must validate that the task file in `inbox/<task-id>.md` contains:
- **Task ID** (unique, e.g., `task-20261214-001`)
- **Title**
- **Creation Timestamp** (ISO 8601)
- **Task Type** (e.g., `audit`, `docs`, `bugfix`, `feature`, `test`)
- **Priority** (`low`, `medium`, `high`, `critical`)
- **Execution Instructions**
- **Safety Restrictions**
- **Expected Deliverables**
- **Completion Criteria**

If any required field is missing or malformed, Antigravity must not execute the task; instead, it marks `status/current.json` as `blocked` and writes a validation failure report to `outbox/<task-id>.md`.

## 3. Marking a Task as Running

Before starting execution:
1. Update `.ai-bridge/status/current.json` to:
   - `state`: `"running"`
   - `active_task_id`: `"<task-id>"`
   - `started_at`: current ISO 8601 timestamp
   - `updated_at`: current ISO 8601 timestamp
2. Process **only one task at a time**.

## 4. Executing the Task

- Follow all **Safety Restrictions** in the task file and repository rules.
- Never automatically execute arbitrary shell commands from task files without evaluating their safety and relevance.
- Never perform deployments, releases, secret changes, or destructive operations without explicit user approval.
- Record all files inspected, files modified, commands/tests executed, and exact outputs.

## 5. Writing the Result

Write a complete report to `.ai-bridge/outbox/<task-id>.md` containing:
- Original Task ID
- Execution Status (`completed`, `failed`, or `blocked`)
- Summary of Work
- Files Inspected
- Files Modified
- Tests Executed
- Exact Test Results
- Failures and Limitations
- Commit SHA (if applicable)
- Recommended Next Steps

Never fabricate a result, test, commit, or execution status.

## 6. Marking Completion, Failure, or Block

After writing the outbox report and verifying all completion criteria:
- Update `.ai-bridge/status/current.json`:
  - `state`: `"completed"`, `"failed"`, or `"blocked"`
  - `active_task_id`: `null` (or the task ID if `blocked` awaiting intervention)
  - `last_task_id`: `"<task-id>"`
  - `last_status`: `"completed"` | `"failed"` | `"blocked"`
  - `updated_at`: current ISO 8601 timestamp
- Never claim `completed` before verification. Never report success if tests failed or were not executed when required.

## 7. Preventing Duplicate Execution

- Before running any task in `inbox/`, check `outbox/<task-id>.md` and `history/`.
- If `outbox/<task-id>.md` already exists with a terminal status (`completed` or `failed`), skip it.
- Never process the same task ID twice.

## 8. Handling Interrupted Tasks

If `status/current.json` shows `state: "running"` when Antigravity starts:
1. Inspect `active_task_id` and check `outbox/<active_task_id>.md`.
2. If no outbox report exists, treat the previous run as interrupted, mark `status/current.json` as `failed` or `blocked` with a note, or resume only if safe and idempotent.

## 9. Preserving Task History

- Copy or archive each finished task's summary/report into `.ai-bridge/history/<task-id>.md`.
- Never silently overwrite previous task results in `outbox/` or `history/`.

## 10. Retrieving Results (ChatGPT)

ChatGPT retrieves results through its GitHub integration by:
1. Reading `.ai-bridge/status/current.json` on the bridge branch.
2. Reading `.ai-bridge/outbox/<task-id>.md` for the full execution report.
3. Checking `.ai-bridge/history/` for past task records.
