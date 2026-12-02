'use strict';
/**
 * FocusBoard — Kanban & Pomodoro Studio
 * src/server.js
 *
 * HTTP server (zero external dependencies — node:http). createServer({ dataFile })
 * returns an http.Server instance that is NOT listening, so tests can require() it
 * without binding a port. listen() happens only when this file runs directly via
 * `require.main === module` (npm start / node src/server.js), binding
 * PORT || 3456 and persisting to DATA_FILE (default ./data/tasks.json).
 *
 * Design notes:
 *   - All heavy persistence/validation work lives in ./store.js — this file owns
 *     ONLY transport concerns: routing, body reading with a size cap, JSON I/O
 *     envelopes, static file serving and error mapping.
 *   - All JSON responses use Content-Type: application/json; charset=utf-8.
 *   - Errors use JSON { "error": message } for API routes; non-API GETs that miss
 *     serve a small HTML Not Found page (or plain text fallback).
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

// Shared validation helpers stay in sync by importing them from the store module.
const { createStore, StoreError, CorruptFileError, STATUSES } = require('./store');

// Defaults & limits (see SHARED API CONTRACT).
const DEFAULT_PORT = 3456;
const MAX_BODY_BYTES = 1024 * 1024; // ~1 MiB request-body cap
const DEFAULT_DATA_FILE = path.join(__dirname, '..', 'data', 'tasks.json');
const DEFAULT_PUBLIC_DIR = path.join(__dirname, '..', 'public');

// Static content types served from public/.
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.map': 'application/json; charset=utf-8',
};

function mimeForFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

// ---------------------------------------------------------------------------
// Low-level response helpers
// ---------------------------------------------------------------------------

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function sendError(res, statusCode, message) {
  if (res.writableEnded) return;
  sendJson(res, statusCode, { error: message });
}

function sendMethodNotAllowed(res, allowHeader) {
  if (res.writableEnded) return;
  res.writeHead(405, { 'Allow': allowHeader, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: `Method not allowed. Use ${allowHeader}` }));
}

function sendHtmlNotFound(res, message) {
  const msg = escapeHtml(message || 'The requested resource was not found.');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Not Found</title>` +
    `<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1.5rem;color:#222}` +
    `h1{font-size:1.5rem;margin-bottom:0.25rem}p{color:#555}</style></head>` +
    `<body><h1>Not Found</h1><p>${msg}</p></body></html>`;
  if (!res.writableEnded) {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
  }
}

function sendTextNotFound(res, message) {
  if (!res.writableEnded) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(message || 'Not Found');
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------------------
// Request-body handling — streaming, size-capped.
// ---------------------------------------------------------------------------

async function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    // Fast path: known oversize Content-Length → reject before reading.
    const len = req.headers['content-length'];
    if (len !== undefined) {
      const n = Number(len);
      if (Number.isFinite(n) && n > maxBytes) {
        reject(Object.assign(new Error('Request body too large (max ~1 MiB)'), { code: 'PAYLOAD_TOO_LARGE' }));
        return;
      }
    }
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Request body too large (max ~1 MiB)'), { code: 'PAYLOAD_TOO_LARGE' }));
        req.destroy(); // abort the stream on oversized bodies
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', err => reject(err));
  });
}

async function readAndParseJsonBody(req, maxBytes) {
  const buf = await readBody(req, maxBytes);
  if (!buf || buf.length === 0) return {}; // empty body => treated as {}
  let parsed;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch (err) {
    const e = new Error('Request body must be valid JSON: ' + err.message);
    e.code = 'BAD_JSON';
    throw e;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const e = new Error('Request body must be a JSON object');
    e.code = 'BAD_JSON';
    throw e;
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// API routing — pure functions.
// ---------------------------------------------------------------------------

/**
 * Classify an API pathname. Returns one of:
 *   { kind: 'tasks_collection' }            — /api/tasks
 *   { kind: 'task_item', id }                — /api/tasks/:id
 *   { kind: 'action', id, action }           — /api/tasks/:id/move | .../pomodoro
 *   { kind: 'stats' }                        — /api/stats
 *   { kind: 'other', raw }                   — anything else
 */
function matchApiRoute(pathname) {
  const p = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
  if (p === '/api/tasks') return { kind: 'tasks_collection' };
  if (p === '/api/stats') return { kind: 'stats' };
  const item = p.match(/^\/api\/tasks\/([^/]+)$/);
  if (item) return { kind: 'task_item', id: item[1] };
  const act = p.match(/^\/api\/tasks\/([^/]+)\/(move|pomodoro)$/);
  if (act) return { kind: 'action', id: act[1], action: act[2] };
  return { kind: 'other' };
}

async function handleApi(req, res, route, store) {
  if (route.kind === 'tasks_collection') return handleTasksCollection(req, res, store);
  if (route.kind === 'task_item') return handleTaskItem(req, res, route, store);
  if (route.kind === 'action') return handleAction(req, res, route, store);
  if (route.kind === 'stats') return handleStats(req, res, store);
  // 'other' — falls through to the outer static/404 handling.
  return false; // signal: not an API route — let the caller handle it.
}

async function handleTasksCollection(req, res, store) {
  if (req.method === 'GET') return handleList(res, store);
  if (req.method === 'POST') return handleCreate(req, res, store);
  // Existing path with wrong method → 405.
  return sendMethodNotAllowed(res, 'GET, POST');
}

async function handleTaskItem(req, res, route, store) {
  const id = route.id; // raw segment — do NOT percent-decode (encoded '/' is a different id)
  if (req.method === 'PATCH' || req.method === 'PUT') return handleUpdate(req, res, store, id);
  if (req.method === 'DELETE') return handleDelete(res, store, id);
  // Existing path with wrong method → 405. (Single-task GET is not in the contract;
  // it belongs to the static Not Found path, never here.)
  return sendMethodNotAllowed(res, 'PATCH, DELETE');
}

async function handleAction(req, res, route, store) {
  if (!route.action || !['move', 'pomodoro'].includes(route.action)) {
    return sendTextNotFound(res, 'Not Found');
  }
  if (req.method !== 'POST') return sendMethodNotAllowed(res, 'POST');
  const id = route.id;
  if (route.action === 'move') return handleMove(req, res, store, id);
  if (route.action === 'pomodoro') return handlePomodoro(req, res, store, id);
  // Unreachable — kept for exhaustive safety.
  return sendTextNotFound(res, 'Not Found');
}

async function handleStats(req, res, store) {
  if (req.method !== 'GET') return sendMethodNotAllowed(res, 'GET');
  const tasks = store.list(); // may throw CorruptFileError → outer catch → 500
  let done = 0, inProgress = 0, todo = 0, totalPomodoros = 0;
  for (const t of tasks) {
    if (t.status === 'done') done++;
    else if (t.status === 'in_progress') inProgress++;
    else if (t.status === 'todo') todo++;
    totalPomodoros += Number(t.pomodoroCount) || 0; // ignore non-numbers defensively
  }
  return sendJson(res, 200, { total: tasks.length, done, inProgress, todo, totalPomodoros });
}

async function handleList(res, store) {
  const tasks = store.list(); // missing file => [] (handled in the store)
  return sendJson(res, 200, { tasks });
}

async function handleCreate(req, res, store) {
  const body = await readAndParseJsonBody(req); // rejects with PAYLOAD_TOO_LARGE / BAD_JSON
  try {
    const task = store.create(body); // validation throws StoreError → 400
    return sendJson(res, 201, { task });
  } catch (err) {
    if (err instanceof StoreError && !(err instanceof CorruptFileError)) return sendError(res, 400, err.message);
    throw err; // CorruptFileError → outer catch → 500
  }
}

async function handleUpdate(req, res, store, id) {
  const patch = await readAndParseJsonBody(req);
  try {
    const task = store.update(id, patch); // validates → StoreError → 400 ; missing id → undefined
    if (!task) return sendError(res, 404, 'Task not found');
    return sendJson(res, 200, { task });
  } catch (err) {
    if (err instanceof StoreError && !(err instanceof CorruptFileError)) return sendError(res, 400, err.message);
    throw err;
  }
}

async function handleDelete(res, store, id) {
  const ok = store.delete(id); // readAll throws CorruptFileError → outer catch → 500
  if (!ok) return sendError(res, 404, 'Task not found');
  return sendJson(res, 200, { ok: true, deletedId: id });
}

async function handleMove(req, res, store, id) {
  const body = await readAndParseJsonBody(req);
  // Body must carry a valid status (400 otherwise, including missing body/status).
  const status = body && typeof body === 'object' ? body.status : undefined;
  if (typeof status !== 'string' || !STATUSES.includes(status)) {
    return sendError(res, 400, "Missing or invalid 'status'; must be one of: todo, in_progress, done");
  }
  try {
    const task = store.move(id, status); // invalid → StoreError (unreachable here) ; missing id → undefined
    if (!task) return sendError(res, 404, 'Task not found');
    return sendJson(res, 200, { task });
  } catch (err) {
    if (err instanceof StoreError && !(err instanceof CorruptFileError)) return sendError(res, 400, err.message);
    throw err;
  }
}

async function handlePomodoro(req, res, store, id) {
  const raw = await readBody(req);
  let body = {};
  if (raw && raw.length > 0) {
    try { body = JSON.parse(raw.toString('utf8')); }
    catch (err) { return sendError(res, 400, 'Request body must be valid JSON: ' + err.message); }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return sendError(res, 400, 'Request body must be a JSON object');
    }
  }
  const count = body && typeof body === 'object' ? (body.count === undefined ? 1 : body.count) : 1;
  if (!Number.isInteger(count) || count < 1) {
    return sendError(res, 400, "Field 'count' must be an integer >= 1");
  }
  try {
    const task = store.recordPomodoro(id, count); // invalid → StoreError (unreachable here) ; missing id → undefined
    if (!task) return sendError(res, 404, 'Task not found');
    return sendJson(res, 200, { task });
  } catch (err) {
    if (err instanceof StoreError && !(err instanceof CorruptFileError)) return sendError(res, 400, err.message);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Static serving (public/) — with traversal containment guard.
// ---------------------------------------------------------------------------

function resolveWithinPublic(publicDir, requestPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(requestPathname);
  } catch (_) {
    return null; // malformed encoding → reject
  }
  if (decoded.includes('\0')) return null; // NUL bytes are never allowed
  const publicNorm = path.resolve(publicDir);
  // "./" anchors the decoded path relative to publicDir while preserving any subdir depth.
  const target = path.resolve(publicNorm, '.' + decoded);
  if (target !== publicNorm && !target.startsWith(publicNorm + path.sep)) return null; // traversal
  return target;
}

async function serveFile(res, absoluteFilePath) {
  let stat;
  try {
    stat = await fs.promises.stat(absoluteFilePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return sendHtmlNotFound(res, 'The requested resource was not found.');
    throw err; // unexpected filesystem error → outer catch (500)
  }
  if (stat.isDirectory()) {
    // Directory without an explicit index → try public/<dir>/index.html (e.g. '/')
    const index = path.join(absoluteFilePath, 'index.html');
    let indexStat = null;
    try { indexStat = await fs.promises.stat(index); } catch (_) { /* ignore */ }
    if (indexStat && indexStat.isFile()) return await serveReadAndSend(res, index);
    return sendHtmlNotFound(res, 'The requested resource was not found.');
  }
  if (!stat.isFile()) return sendHtmlNotFound(res, 'The requested resource was not found.');
  return await serveReadAndSend(res, absoluteFilePath);
}

async function serveReadAndSend(res, filePath) {
  let data;
  try {
    data = await fs.promises.readFile(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return sendHtmlNotFound(res, 'The requested resource was not found.');
    throw err; // outer catch → 500 (with safe message)
  }
  if (!res.writableEnded) {
    res.writeHead(200, {
      'Content-Type': mimeForFile(filePath),
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    res.end(data); // Node suppresses the body automatically for HEAD requests
  }
}

async function serveStatic(req, res, publicDir, pathname) {
  const resolved = resolveWithinPublic(publicDir, pathname);
  if (resolved === null) return sendTextNotFound(res, 'Not Found'); // 404 (traversal rejected silently)
  return await serveFile(res, resolved);
}

// ---------------------------------------------------------------------------
// createServer — public factory used by the script entry and tests alike.
// ---------------------------------------------------------------------------

/**
 * Build an http.Server (not listening) backed by a JSON file store.
 * @param {object} options
 * @param {string} [options.dataFile] — JSON file path (default: DATA_FILE env var, then ./data/tasks.json)
 * @param {string} [options.publicDir] — directory for static assets (default: ./public)
 * @returns {http.Server}
 */
function createServer(options = {}) {
  const dataFile = options.dataFile || process.env.DATA_FILE || DEFAULT_DATA_FILE;
  const publicDir = options.publicDir ? path.resolve(options.publicDir) : DEFAULT_PUBLIC_DIR;
  const store = createStore(dataFile);

  const server = http.createServer(async (req, res) => {
    try {
      if (!req.url) return sendError(res, 400, 'Malformed request');

      let pathname;
      try {
        // Parse with a dummy base — only the pathname is used.
        pathname = new URL(req.url, 'http://localhost').pathname;
      } catch (_) {
        return sendError(res, 400, 'Malformed request URL');
      }

      // ----- API routes (matched first) ----------------------------------
      const route = matchApiRoute(pathname);
      const handledByApi = await handleApi(req, res, route, store);
      if (handledByApi !== false) return; // API route handled the response (or already wrote it)

      // ----- Static / index ------------------------------------------------
      if (req.method === 'GET' || req.method === 'HEAD') {
        return await serveStatic(req, res, publicDir, pathname);
      }

      // ----- Other non-GET requests that are not API routes → Not Found/405
      if (req.method === 'GET') return sendHtmlNotFound(res, 'The requested resource was not found.');
      return sendTextNotFound(res, 'Not Found'); // non-API, non-GET → 404 (safe default)
    } catch (err) {
      // Centralised error mapping — never leak stack traces.
      if (err && err.code === 'PAYLOAD_TOO_LARGE') return sendError(res, 413, err.message || 'Request body too large');
      if (err && err.code === 'BAD_JSON') return sendError(res, 400, err.message || 'Request body must be valid JSON');
      if (err instanceof StoreError) return sendError(res, 400, err.message || 'Bad request');
      if (err instanceof CorruptFileError) return sendError(res, 500, 'Data file is unreadable or corrupt: ' + err.message);
      if (!res.headersSent && !res.writableEnded) return sendError(res, 500, 'Internal server error');
    }
  });

  return server;
}

// ----- Bootstrap — run only when invoked directly (never on import). -------

if (require.main === module) {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const dataFile = process.env.DATA_FILE || path.join(process.cwd(), 'data', 'tasks.json');
  const server = createServer({ dataFile });
  server.listen(port, () => {
    const url = `http://localhost:${port}`;
    // eslint-disable-next-line no-console
    console.log(`FocusBoard server listening on ${url}`);
    // eslint-disable-next-line no-console
    console.log(`Data file: ${path.resolve(dataFile)}`);
  });
}

module.exports = { createServer };
