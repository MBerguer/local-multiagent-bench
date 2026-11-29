Build a complete, production-quality local-first web application called **FocusBoard — Kanban & Pomodoro Studio** in the current directory using **Node.js (v22, zero external npm dependencies)** and vanilla HTML/CSS/JS.

### Multi-Agent Execution Requirement
You are the **orchestrator**. Break this project into clean, parallelizable subtasks and **delegate them to your subagents** (`general` / `explore`) using the `task` tool:
1. **Subtask A (Backend + Persistence)**: Implement `src/store.js` (atomic JSON file storage in `data/tasks.json`, configurable via `DATA_FILE` env var) and `src/server.js` (HTTP server on `PORT || 3456` serving static files from `public/` plus JSON REST API: `GET /api/tasks`, `POST /api/tasks`, `PATCH /api/tasks/:id`, `DELETE /api/tasks/:id`, `POST /api/tasks/:id/move`, `POST /api/tasks/:id/pomodoro`, `GET /api/stats`). Include strict input validation and proper HTTP status codes (`200`, `201`, `400`, `404`). Export `createServer({ dataFile })` so tests can spin up isolated instances on ephemeral port `0`.
2. **Subtask B (Frontend SPA)**: Implement `public/index.html`, `public/styles.css`, and `public/app.js` with:
   - Modern dark-mode UI with 3 Kanban columns (`todo`, `in_progress`, `done`) and working HTML5 drag-and-drop between columns
   - Create/edit/delete task modal with title, description, priority (`low`, `medium`, `high`), and comma-separated tags
   - Live search bar + priority/tag filters
   - Built-in Pomodoro timer (25m focus / 5m break, start/pause/reset) linked to an active task that logs completed pomodoros via `POST /api/tasks/:id/pomodoro`
   - Keyboard shortcuts (`n` to create task, `/` to focus search, `Escape` to close modal)
   - Live stats header (total tasks, done count, total pomodoros)
3. **Subtask C (Automated Tests + Verification)**: Implement `tests/api.test.js` using Node's built-in `node:test` and `node:assert/strict` covering: task creation & validation errors, listing & updating, moving across columns, logging pomodoros, stats calculation, deletion & 404s, and persistence across server restarts. Add `package.json` with `"start"` and `"test"` scripts.

### Final Orchestrator Gate
After subagents finish, verify integration across backend, frontend, and tests, run `node --test`, fix any issues until 100% of tests pass, and summarize the architecture and test results.
