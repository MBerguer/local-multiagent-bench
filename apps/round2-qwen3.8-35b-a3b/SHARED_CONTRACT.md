# FocusBoard — Kanban & Pomodoro Studio: Shared API Contract

## Data Model (stored as JSON array in `data/tasks.json`)

```json
[
  {
    "id": "uuid-v4-string",
    "title": "string (required, non-empty)",
    "description": "string (optional)",
    "priority": "low | medium | high (default: 'medium')",
    "tags": ["string"],
    "column": "todo | in_progress | done",
    "pomodoros": [
      { "focusMinutes": 25, "breakMinutes": 5, "completedAt": "ISO-8601" }
    ],
    "createdAt": "ISO-8601"
  }
]
```

## REST API Endpoints (JSON responses)

| Method | Path | Description | Status Codes |
|--------|------|-------------|--------------|
| GET | `/api/tasks` | Return all tasks as JSON array `[]` | 200 |
| POST | `/api/tasks` | Create task. Body: `{title, description?, priority?, tags?}` | 201 created, 400 bad request |
| PATCH | `/api/tasks/:id` | Update fields (partial). Body: `{title?, description?, priority?, tags?, column?}` | 200, 400, 404 |
| DELETE | `/api/tasks/:id` | Delete task by id | 204 no content, 404 |
| POST | `/api/tasks/:id/move` | Move to column. Body: `{column}` (must be valid) | 200, 400, 404 |
| POST | `/api/tasks/:id/pomodoro` | Log pomodoro session. Body: `{focusMinutes?: number, breakMinutes?: number}` (defaults 25/5). Returns updated task with new pomodoro appended to `pomodoros[]`. | 201 created, 400, 404 |
| GET | `/api/stats` | Return stats object. | 200 |

## Response Shapes

**GET /api/tasks:**
```json
[ { "id": "...", "title": "...", ... } ]
```

**POST /api/tasks (success):**
```json
{ "task": { /* full task object */ }, "status": "created" }
```

**PATCH /api/tasks/:id (success):**
```json
{ "task": { /* updated full task object */ }, "status": "updated" }
```

**DELETE /api/tasks/:id:**
- 204 No Content (no body)

**POST /api/tasks/:id/move (success):**
```json
{ "task": { /* updated task with new column */ }, "status": "moved" }
```

**POST /api/tasks/:id/pomodoro (success):**
```json
{ "task": { /* full task object with new pomodoro appended */ }, "status": "pomodoro_logged", "pomodoroId": "...", "totalPomodoros": N }
```

**GET /api/stats:**
```json
{
  "totalTasks": N,
  "tasksByColumn": { "todo": N, "in_progress": N, "done": N },
  "totalPomodoros": N,
  "priorityBreakdown": { "low": N, "medium": N, "high": N }
}
```

## Validation Rules (return 400)

- `POST /api/tasks` requires `title` (non-empty string). Returns `{error: "...", status: "bad_request"}`.
- `PATCH /api/tasks/:id`: if `priority` provided, must be valid enum; if `tags` provided, must be array of strings; if `column` provided, must be valid enum.
- `POST /api/tasks/:id/move`: body `column` must be one of the three valid values.
- `POST /api/tasks/:id/pomodoro`: `focusMinutes` and `breakMinutes` must be positive numbers (default 25/5).

## Server API (for testing)

```js
// src/server.js exports:
const createServer = ({ dataFile }) => { ... }; // returns http.Server instance
module.exports = { createServer };

// In server.js top-level, only call listen() if run directly:
if (require.main === module) {
  const PORT = process.env.PORT || 3456;
  const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'tasks.json');
  const server = createServer({ dataFile: DATA_FILE });
  server.listen(PORT, () => console.log(`FocusBoard running on http://localhost:${PORT}`));
}
```

## Persistence

- `src/store.js` exports `{ read(), write(tasksArray) }` functions.
- File path configurable via `DATA_FILE` env var (default: `data/tasks.json`).
- On server start, if file doesn't exist or is invalid JSON, initialize with `[]`.
- All writes are synchronous (fs.writeFileSync).

## Frontend Requirements

- Single-page app in `public/index.html`, `public/styles.css`, `public/app.js`
- Dark mode UI with 3 Kanban columns: `todo`, `in_progress`, `done`
- HTML5 drag-and-drop between columns (draggable cards)
- Modal for create/edit task: title, description, priority selector, tags input (comma-separated)
- Live search bar + priority/tag filters
- Pomodoro timer (25m focus / 5m break) with start/pause/reset linked to active task
- Keyboard shortcuts: `n` = new task, `/` = focus search, `Escape` = close modal
- Stats header: total tasks, done count, total pomodoros
- All API calls use `fetch()` against relative paths (e.g., `/api/tasks`)

## Test Requirements (tests/api.test.js)

Use Node built-in `node:test` and `node:assert/strict`.
Cover: task CRUD, validation errors (400), move across columns, pomodoro logging, stats, deletion + 404s, persistence across restart.
