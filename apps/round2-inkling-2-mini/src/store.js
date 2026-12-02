'use strict';
/**
 * FocusBoard — Kanban & Pomodoro Studio
 * src/store.js
 *
 * Local-first JSON file store for tasks. Zero external dependencies; node:* builtins only.
 *
 * Persistence model (sync fs by design — single-process local app, deterministic):
 *   - All state lives in a single JSON file (default ./data/tasks.json, overridden by
 *     the DATA_FILE env var when wired through src/server.js).
 *   - Writes are atomic: write to a temp file in the same directory, fsync it,
 *     then fs.renameSync(tmp, dataFile) (atomic on POSIX and within one volume
 *     on Windows). The data/ directory is auto-created (mkdir -p semantics).
 *   - Reads: a missing file or an empty/whitespace-only file yields [].
 *     A file that exists but cannot be parsed as JSON throws a CorruptFileError —
 *     corruption must fail loudly so data is never silently discarded. The HTTP
 *     layer translates this into a 500 rather than returning stale/empty data.
 *
 * Public API (module.exports): { createStore, validateCreateInput, validatePatchInput }
 *   - validateCreateInput(input) -> { ok: boolean, value?: normalized-payload | undefined, error?: string }
 *   - validatePatchInput(patch)  -> same shape (only writable fields present in the patch are validated)
 *   - createStore(dataFile) -> store object with methods:
 *       list(), get(id), create(input), update(id, patch), delete(id),
 *       recordPomodoro(id, count=1), move(id, status)
 *
 * Error-handling pattern (picked deliberately and documented here):
 *   - Validation failures are reported as `{ ok:false, error }` from the validate*
 *     helpers AND thrown as StoreError / CorruptFileError inside store methods.
 *   - Not-found semantics return `undefined` (get/update/recordPomodoro/move) or
 *     `false` (delete). The HTTP server maps: StoreError => 400, not-found => 404,
 *     unreadable/corrupt data file => 500.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/** Canonical vocabularies. */
const STATUSES = ['todo', 'in_progress', 'done'];
const PRIORITIES = ['low', 'medium', 'high'];

/** Limits (see SHARED API CONTRACT). */
const LIMITS = {
  TITLE_MAX: 200,        // chars after trim (1..200)
  DESCRIPTION_MAX: 2000, // chars after trim
  TAG_MAX_CHARS: 40,     // per tag, after trim
  MAX_TAGS: 20,          // total tags per task
};

/** Base error thrown by store operations (validation failures, config errors). */
class StoreError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StoreError';
  }
}

/** Error thrown when the on-disk JSON cannot be parsed or is not an array. */
class CorruptFileError extends StoreError {
  constructor(message, cause) {
    super(message);
    this.name = 'CorruptFileError';
    if (cause) this.cause = cause;
  }
}

// ---------------------------------------------------------------------------
// Validation helpers (also imported by the HTTP server for consistent errors)
// ---------------------------------------------------------------------------

/** True if value is a finite integer (number type, within safe range). */
function isInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
}

/** Normalize + validate a tags array. Returns { ok, value?, error? }. */
function normalizeTags(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, error: 'tags must be an array of strings' };
  if (raw.length > LIMITS.MAX_TAGS) {
    return { ok: false, error: `tags cannot exceed ${LIMITS.MAX_TAGS} entries` };
  }
  const tags = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'string') return { ok: false, error: `tag at index ${i} must be a string` };
    const tag = item.trim();
    if (tag.length === 0) {
      return { ok: false, error: `tag at index ${i} cannot be empty after trimming` };
    }
    if (tag.length > LIMITS.TAG_MAX_CHARS) {
      return { ok: false, error: `tag at index ${i} exceeds max length of ${LIMITS.TAG_MAX_CHARS} chars` };
    }
    const lower = tag.toLowerCase(); // canonical: lowercased, deduped
    if (!tags.includes(lower)) tags.push(lower);
  }
  return { ok: true, value: tags };
}

/**
 * Validate + normalize a create payload.
 * @param {object} input raw client body (title required).
 * @returns {{ ok: boolean, value?: object, error?: string }}
 */
function validateCreateInput(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }

  // title (required) — trim first.
  if (typeof input.title !== 'string') {
    return { ok: false, error: "Field 'title' is required and must be a string" };
  }
  const title = input.title.trim();
  if (title.length === 0) return { ok: false, error: "Field 'title' is required and cannot be empty" };
  if (title.length > LIMITS.TITLE_MAX) {
    return { ok: false, error: `Field 'title' cannot exceed ${LIMITS.TITLE_MAX} characters` };
  }

  // description (optional) — default ''.
  let description = '';
  if (input.description !== undefined && input.description !== null) {
    if (typeof input.description !== 'string') return { ok: false, error: "Field 'description' must be a string" };
    description = input.description.trim();
    if (description.length > LIMITS.DESCRIPTION_MAX) {
      return { ok: false, error: `Field 'description' cannot exceed ${LIMITS.DESCRIPTION_MAX} characters` };
    }
  }

  // priority (optional) — invalid value rejected outright.
  let priority = 'medium';
  if (input.priority !== undefined && input.priority !== null) {
    if (typeof input.priority !== 'string' || !PRIORITIES.includes(input.priority)) {
      return { ok: false, error: `Field 'priority' must be one of: ${PRIORITIES.join(', ')}` };
    }
    priority = input.priority;
  }

  // status (optional) — invalid value rejected outright.
  let status = 'todo';
  if (input.status !== undefined && input.status !== null) {
    if (typeof input.status !== 'string' || !STATUSES.includes(input.status)) {
      return { ok: false, error: `Field 'status' must be one of: ${STATUSES.join(', ')}` };
    }
    status = input.status;
  }

  // tags (optional) — empty entries rejected.
  const tagsResult = normalizeTags(input.tags);
  if (!tagsResult.ok) return { ok: false, error: tagsResult.error };
  const tags = tagsResult.value;

  // pomodoroCount (optional) — integer >= 0, default 0.
  let pomodoroCount = 0;
  if (input.pomodoroCount !== undefined && input.pomodoroCount !== null) {
    const n = input.pomodoroCount;
    if (!isInteger(n) || n < 0) {
      return { ok: false, error: "Field 'pomodoroCount' must be an integer >= 0" };
    }
    pomodoroCount = n;
  }

  return { ok: true, value: { title, description, priority, status, tags, pomodoroCount } };
}

/** Fields a client is allowed to change via PATCH (writable). */
const WRITABLE_FIELDS = ['title', 'description', 'priority', 'status', 'tags', 'pomodoroCount'];

/**
 * Validate + normalize a partial update payload (PATCH).
 * Only fields present in `patch` are validated; absent fields stay untouched.
 * Unknown top-level keys (id/createdAt/updatedAt) are ignored silently.
 * A patch containing NO recognized writable field is rejected with 400.
 */
function validatePatchInput(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }

  const value = {};

  if ('title' in patch) {
    if (typeof patch.title !== 'string') return { ok: false, error: "Field 'title' must be a string" };
    const title = patch.title.trim();
    if (title.length === 0) return { ok: false, error: "Field 'title' cannot be empty after trimming" };
    if (title.length > LIMITS.TITLE_MAX) {
      return { ok: false, error: `Field 'title' cannot exceed ${LIMITS.TITLE_MAX} characters` };
    }
    value.title = title;
  }

  if ('description' in patch) {
    if (patch.description === null || typeof patch.description !== 'string') {
      return { ok: false, error: "Field 'description' must be a string" };
    }
    const description = patch.description.trim();
    if (description.length > LIMITS.DESCRIPTION_MAX) {
      return { ok: false, error: `Field 'description' cannot exceed ${LIMITS.DESCRIPTION_MAX} characters` };
    }
    value.description = description;
  }

  if ('priority' in patch) {
    if (typeof patch.priority !== 'string' || !PRIORITIES.includes(patch.priority)) {
      return { ok: false, error: `Field 'priority' must be one of: ${PRIORITIES.join(', ')}` };
    }
    value.priority = patch.priority;
  }

  if ('status' in patch) {
    if (typeof patch.status !== 'string' || !STATUSES.includes(patch.status)) {
      return { ok: false, error: `Field 'status' must be one of: ${STATUSES.join(', ')}` };
    }
    value.status = patch.status;
  }

  if ('tags' in patch) {
    const r = normalizeTags(patch.tags);
    if (!r.ok) return { ok: false, error: r.error };
    value.tags = r.value;
  }

  if ('pomodoroCount' in patch) {
    const n = patch.pomodoroCount;
    if (!isInteger(n) || n < 0) {
      return { ok: false, error: "Field 'pomodoroCount' must be an integer >= 0" };
    }
    value.pomodoroCount = n;
  }

  const known = Object.keys(patch).some(k => WRITABLE_FIELDS.includes(k));
  if (!known) {
    return { ok: false, error: 'Patch must contain at least one updatable field (title, description, priority, status, tags, pomodoroCount)' };
  }

  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// Store factory
// ---------------------------------------------------------------------------

/**
 * Create a store bound to one JSON file.
 * @param {string} dataFile — absolute or relative path to the tasks JSON file.
 */
function createStore(dataFile) {
  if (!dataFile || typeof dataFile !== 'string') {
    throw new StoreError('createStore: dataFile must be a non-empty string path');
  }
  const resolvedFile = path.resolve(dataFile);

  function ensureDataDir() {
    const dir = path.dirname(resolvedFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  function readAll() {
    let raw;
    try {
      raw = fs.readFileSync(resolvedFile, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return []; // missing file => empty store
      throw new CorruptFileError(`Failed to read data file: ${err.message}`, err);
    }
    if (raw === '' || raw.trim() === '') return []; // empty file => empty store
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new CorruptFileError(`Data file is not valid JSON (${resolvedFile}): ${err.message}`, err);
    }
    if (!Array.isArray(parsed)) {
      throw new CorruptFileError(`Data file must contain a JSON array of tasks (${resolvedFile})`);
    }
    return parsed;
  }

  function writeAll(tasks) {
    ensureDataDir();
    const tmp = `${resolvedFile}.${process.pid}.${Date.now()}.tmp`;
    const data = JSON.stringify(tasks, null, 2) + '\n';
    // Write then fsync for durability, then atomic rename.
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, data, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      try { fs.closeSync(fd); } catch (_) { /* best-effort */ }
    }
    fs.renameSync(tmp, resolvedFile);
  }

  /** list() -> Task[] ; sorted by createdAt asc (stable for equal timestamps via id tiebreak). */
  function list() {
    const tasks = readAll();
    return tasks.slice().sort((a, b) => {
      const ac = a && typeof a.createdAt === 'string' ? a.createdAt : '';
      const bc = b && typeof b.createdAt === 'string' ? b.createdAt : '';
      if (ac < bc) return -1;
      if (ac > bc) return 1;
      const ai = a && a.id != null ? String(a.id) : '';
      const bi = b && b.id != null ? String(b.id) : '';
      if (ai < bi) return -1;
      if (ai > bi) return 1;
      return 0;
    });
  }

  function get(id) {
    if (typeof id !== 'string' || id.length === 0) return undefined;
    const tasks = readAll();
    return tasks.find(t => t && t.id === id) || undefined;
  }

  function create(input) {
    const r = validateCreateInput(input);
    if (!r.ok) throw new StoreError(r.error);
    const fields = r.value;
    const now = new Date().toISOString();
    const task = {
      id: crypto.randomUUID(),
      title: fields.title,
      description: fields.description,
      priority: fields.priority,
      status: fields.status,
      tags: fields.tags.slice(),
      pomodoroCount: fields.pomodoroCount,
      createdAt: now,
      updatedAt: now,
    };
    const tasks = readAll();
    tasks.push(task);
    writeAll(tasks);
    return { ...task, tags: task.tags.slice() }; // defensive copy
  }

  function update(id, patch) {
    if (typeof id !== 'string' || id.length === 0) return undefined;
    const r = validatePatchInput(patch);
    if (!r.ok) throw new StoreError(r.error);
    const tasks = readAll();
    const idx = tasks.findIndex(t => t && t.id === id);
    if (idx === -1) return undefined;
    const existing = tasks[idx];
    const merged = { ...existing, ...r.value };
    merged.updatedAt = new Date().toISOString();
    // Canonical shapes for fields left untouched by the patch.
    merged.tags = Array.isArray(merged.tags) ? merged.tags.slice() : [];
    merged.pomodoroCount = Number.isInteger(merged.pomodoroCount) && merged.pomodoroCount >= 0 ? merged.pomodoroCount : 0;
    tasks[idx] = merged;
    writeAll(tasks);
    return { ...merged, tags: merged.tags.slice() };
  }

  function deleteTask(id) {
    if (typeof id !== 'string' || id.length === 0) return false;
    const tasks = readAll();
    const idx = tasks.findIndex(t => t && t.id === id);
    if (idx === -1) return false;
    tasks.splice(idx, 1);
    writeAll(tasks);
    return true;
  }

  function recordPomodoro(id, count = 1) {
    if (typeof id !== 'string' || id.length === 0) return undefined;
    if (!isInteger(count) || count < 1) {
      throw new StoreError('recordPomodoro: count must be an integer >= 1');
    }
    const tasks = readAll();
    const idx = tasks.findIndex(t => t && t.id === id);
    if (idx === -1) return undefined;
    const existing = tasks[idx];
    const merged = { ...existing };
    merged.pomodoroCount = (Number(merged.pomodoroCount) || 0) + count;
    merged.updatedAt = new Date().toISOString();
    tasks[idx] = merged;
    writeAll(tasks);
    return { ...merged, tags: (Array.isArray(merged.tags) ? merged.tags : []).slice() };
  }

  function move(id, status) {
    if (typeof id !== 'string' || id.length === 0) return undefined;
    if (typeof status !== 'string' || !STATUSES.includes(status)) {
      throw new StoreError(`Field 'status' must be one of: ${STATUSES.join(', ')}`);
    }
    const tasks = readAll();
    const idx = tasks.findIndex(t => t && t.id === id);
    if (idx === -1) return undefined;
    const existing = tasks[idx];
    const merged = { ...existing, status };
    merged.updatedAt = new Date().toISOString();
    tasks[idx] = merged;
    writeAll(tasks);
    return { ...merged, tags: (Array.isArray(merged.tags) ? merged.tags : []).slice() };
  }

  return { list, get, create, update, delete: deleteTask, recordPomodoro, move };
}

module.exports = { createStore, validateCreateInput, validatePatchInput, StoreError, CorruptFileError, STATUSES, PRIORITIES, LIMITS };
