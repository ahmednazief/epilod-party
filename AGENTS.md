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
