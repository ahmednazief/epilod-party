# Epilod Party — GitHub AI Bridge

A lightweight, Git-backed communication bridge between **ChatGPT** (via its GitHub integration) and **Antigravity** (operating in the local repository).

## Directory Layout

- `inbox/` — Task files submitted by ChatGPT (`<task-id>.md`).
- `outbox/` — Execution reports written by Antigravity (`<task-id>.md`).
- `status/current.json` — Current bridge state (`idle`, `pending`, `running`, `completed`, `failed`, `blocked`) and active task metadata.
- `history/` — Chronological, append-only record of completed and failed tasks (`<task-id>.md` or `<timestamp>_<task-id>.md`).
- `examples/` — Reference templates (see `examples/sample-task.md`).
- `protocol.md` — Strict state-transition and execution protocol.

## How It Works

1. **ChatGPT** creates a new task file in `.ai-bridge/inbox/<task-id>.md` on the bridge branch (`ai-bridge/setup` or a designated task branch) and commits/pushes it.
2. **Antigravity** is opened or instructed to check the bridge. It reads `.ai-bridge/protocol.md`, inspects `inbox/`, executes one task at a time, writes a report to `.ai-bridge/outbox/<task-id>.md`, updates `.ai-bridge/status/current.json`, and records the outcome in `.ai-bridge/history/`.
3. **ChatGPT** reads `.ai-bridge/status/current.json` and `.ai-bridge/outbox/<task-id>.md` via GitHub to retrieve the result.

> **Note:** Antigravity does not continuously poll GitHub in the background. Bridge processing is agent-triggered when Antigravity is opened or instructed to check `.ai-bridge/inbox/`.
