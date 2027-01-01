# Reusable AI Bridge Task Template

- **Task ID:** `task-YYYYMMDD-NNN`
- **Title:** Short descriptive title
- **Creation Timestamp:** `2026-12-14T14:00:00+02:00`
- **Task Type:** `audit` | `docs` | `bugfix` | `feature` | `test`
- **Priority:** `low` | `medium` | `high` | `critical`
- **Mode:** `read-only` | `implementation`

## Execution Instructions

1. Pull the latest changes from `ai-bridge/setup`.
2. Step-by-step instructions for Antigravity.
3. For `read-only` tasks: inspect files and run read-only checks only; do not modify application source code.
4. For `implementation` tasks: make only the scoped changes, run relevant tests, and record exact outputs.

## Safety Restrictions

- Do not modify or merge into `main`.
- Do not deploy, release, change secrets, or alter repository permissions.
- Do not perform destructive operations or force-push.

## Expected Deliverables

- `.ai-bridge/outbox/task-YYYYMMDD-NNN.md`
- `.ai-bridge/history/task-YYYYMMDD-NNN.md`
- Updated `.ai-bridge/status/current.json` (`active_task_id: null`)

## Completion Criteria

- All required deliverables are written, validated, committed, and pushed to `ai-bridge/setup`.
- Exact commands and exit codes are recorded honestly.
