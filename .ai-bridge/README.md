# Epilod Party — GitHub AI Bridge

A lightweight, Git-backed communication bridge between **ChatGPT** (via its GitHub integration) and **Antigravity** (operating in the local repository).

## Directory Layout

- `inbox/` — Task files submitted by ChatGPT (`<task-id>.md`).
- `outbox/` — Execution reports written by Antigravity (`<task-id>.md`).
- `status/current.json` — Current bridge state (`idle`, `pending`, `running`, `completed`, `failed`, `blocked`) and active task metadata.
- `history/` — Chronological, append-only record of completed and failed tasks (`<task-id>.md`).
- `examples/` — Reusable task templates (`sample-task.md`).
- `protocol.md` — Strict state-transition, validation, and traceability protocol.

## Sequential Round-Trip Workflow

```text
ChatGPT submits task (.ai-bridge/inbox/<task-id>.md)
  → GitHub branch (ai-bridge/setup)
  → User triggers Antigravity: pulls, processes 1 task, writes outbox/ + history/ + status/, pushes
  → ChatGPT reads status/current.json and outbox/<task-id>.md via GitHub
```

> **Important:** Antigravity does **not** continuously poll GitHub in the background. A project-local `SessionStart` hook runs at the start of a new Antigravity conversation session, fetches and inspects the remote `ai-bridge/setup` branch, and injects a discovery message into the Agent context (for example: `[AI Bridge] Remote status='completed'. No pending inbox tasks on origin/ai-bridge/setup.`). It does not run merely because the workspace is opened, and it does not execute tasks by itself—after discovery, the Agent still follows `AGENTS.md` and `.ai-bridge/protocol.md` to validate and process one pending task.

## Troubleshooting

- **Missing task:** Ensure ChatGPT committed and pushed to `ai-bridge/setup`, and Antigravity ran `git pull origin ai-bridge/setup`.
- **Stale local branch:** Run `git pull origin ai-bridge/setup` before inspecting `inbox/` or `status/current.json`.
- **Push rejection:** Do not force-push. Pull/rebase safely, ensure `inbox/` tasks are preserved, and re-push.
- **Malformed task:** Antigravity marks `status/current.json` as `"blocked"` (`active_task_id: null`) and writes the missing fields to `outbox/<task-id>.md`.
- **Interrupted run (`state: "running"` on startup):** Antigravity inspects `active_task_id`; if no outbox report exists, it marks the task `"failed"` or `"blocked"` before accepting the next task.
