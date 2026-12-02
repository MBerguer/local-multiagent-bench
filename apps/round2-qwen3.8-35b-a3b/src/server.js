const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { read, write } = require('./store');

// UUID v4 implementation using crypto.randomUUID() if available, fallback to Math.random-based
let uuid;
if (typeof crypto.randomUUID === 'function') {
  uuid = () => crypto.randomUUID();
} else {
  // Simple UUID v4 based on Math.random (fallback)
  const hexChars = '0123456789abcdef';
  function randomHex(len) {
    let result = '';
    for (let i = 0; i < len; i++) {
      result += hexChars[Math.floor(Math.random() * 16)];
    }
    return result;
  }
  uuid = () => {
    const r = randomHex(32);
    // Set version and variant bits per RFC 4122
    return (
      r.slice(0, 8) + '-' +
      r.slice(8, 12) + '-4' + r.slice(13, 15) + '-' +
      ('89ab'[Math.floor(Math.random() * 4)]) + r.slice(17, 19) + '-' +
      r.slice(20, 32)
    );
  };
}

const VALID_PRIORITIES = ['low', 'medium', 'high'];
const VALID_COLUMNS = ['todo', 'in_progress', 'done'];

function createServer({ dataFile }) {
  const storePath = dataFile;

  function handleRequest(req, res) {
    const url = new URL(req.url, `http://localhost:3000`);
    const pathname = url.pathname;

    // API routes
    if (pathname.startsWith('/api/')) {
      return handleApi(req, res, url);
    }

    // Static file serving from public/ directory
    serveStaticFile(req, res, pathname);
  }

  function handleApi(req, res, url) {
    const method = req.method;
    const pathname = url.pathname;

    if (method === 'GET' && pathname === '/api/tasks') {
      return getTasks(res);
    }

    if (method === 'POST' && pathname === '/api/tasks') {
      return createTask(req, res);
    }

    // PATCH /api/tasks/:id
    const patchMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (patchMatch && method === 'PATCH') {
      return updateTask(patchMatch[1], req, res);
    }

    // DELETE /api/tasks/:id
    if (patchMatch && method === 'DELETE') {
      return deleteTask(patchMatch[1], res);
    }

    // POST /api/tasks/:id/move
    const moveMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/move$/);
    if (moveMatch && method === 'POST') {
      return moveTask(moveMatch[1], req, res);
    }

    // POST /api/tasks/:id/pomodoro
    const pomodoroMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/pomodoro$/);
    if (pomodoroMatch && method === 'POST') {
      return logPomodoro(pomodoroMatch[1], req, res);
    }

    // GET /api/stats
    if (method === 'GET' && pathname === '/api/stats') {
      return getStats(res);
    }

    // Unknown API route — 404 JSON
    sendJson(res, 404, { error: 'not_found' });
  }

  function getTasks(res) {
    const tasks = read(storePath);
    sendJson(res, 200, tasks);
  }

  async function createTask(req, res) {
    let body;
    try {
      body = await parseBody(req);
    } catch (e) {
      return sendJson(res, 400, { error: 'invalid JSON', status: 'bad_request' });
    }

    if (!body || typeof body.title !== 'string' || body.title.trim() === '') {
      return sendJson(res, 400, { error: 'title is required and must be a non-empty string', status: 'bad_request' });
    }

    const priority = VALID_PRIORITIES.includes(body.priority) ? body.priority : 'medium';
    const tags = Array.isArray(body.tags) ? body.tags : [];
    // Validate each tag is a string
    const validTags = tags.filter(t => typeof t === 'string');

    const task = {
      id: uuid(),
      title: body.title.trim(),
      description: (typeof body.description === 'string' ? body.description : '') || '',
      priority,
      tags: validTags,
      column: 'todo',
      pomodoros: [],
      createdAt: new Date().toISOString()
    };

    const tasks = read(storePath);
    tasks.push(task);
    write(tasks, storePath);

    sendJson(res, 201, { task, status: 'created' });
  }

  async function updateTask(id, req, res) {
    let body;
    try {
      body = await parseBody(req);
    } catch (e) {
      return sendJson(res, 400, { error: 'invalid JSON', status: 'bad_request' });
    }

    if (!body || typeof body !== 'object') {
      return sendJson(res, 400, { error: 'request body must be an object', status: 'bad_request' });
    }

    // Validate priority if provided
    if (body.priority !== undefined && !VALID_PRIORITIES.includes(body.priority)) {
      return sendJson(res, 400, { error: 'priority must be one of: low, medium, high', status: 'bad_request' });
    }

    // Validate tags if provided
    if (body.tags !== undefined) {
      if (!Array.isArray(body.tags)) {
        return sendJson(res, 400, { error: 'tags must be an array of strings', status: 'bad_request' });
      }
      for (const tag of body.tags) {
        if (typeof tag !== 'string') {
          return sendJson(res, 400, { error: 'all tags must be strings', status: 'bad_request' });
        }
      }
    }

    // Validate column if provided
    if (body.column !== undefined && !VALID_COLUMNS.includes(body.column)) {
      return sendJson(res, 400, { error: 'column must be one of: todo, in_progress, done', status: 'bad_request' });
    }

    const tasks = read(storePath);
    const taskIndex = tasks.findIndex(t => t.id === id);
    if (taskIndex === -1) {
      return sendJson(res, 404, { error: 'not_found', status: 'not_found' });
    }

    // Apply updates
    if (body.title !== undefined) {
      const trimmed = typeof body.title === 'string' ? body.title.trim() : '';
      if (trimmed === '') {
        return sendJson(res, 400, { error: 'title cannot be empty', status: 'bad_request' });
      }
      tasks[taskIndex].title = trimmed;
    }

    if (body.description !== undefined) {
      tasks[taskIndex].description = typeof body.description === 'string' ? body.description : '';
    }

    if (body.priority !== undefined) {
      tasks[taskIndex].priority = body.priority;
    }

    if (body.tags !== undefined) {
      tasks[taskIndex].tags = body.tags;
    }

    if (body.column !== undefined) {
      tasks[taskIndex].column = body.column;
    }

    write(tasks, storePath);
    sendJson(res, 200, { task: tasks[taskIndex], status: 'updated' });
  }

  function deleteTask(id, res) {
    const tasks = read(storePath);
    const taskIndex = tasks.findIndex(t => t.id === id);
    if (taskIndex === -1) {
      return sendJson(res, 404, { error: 'not_found', status: 'not_found' });
    }

    tasks.splice(taskIndex, 1);
    write(tasks, storePath);
    res.writeHead(204);
    res.end();
  }

  async function moveTask(id, req, res) {
    let body;
    try {
      body = await parseBody(req);
    } catch (e) {
      return sendJson(res, 400, { error: 'invalid JSON', status: 'bad_request' });
    }

    if (!body || typeof body.column !== 'string') {
      return sendJson(res, 400, { error: 'column is required and must be a string', status: 'bad_request' });
    }

    if (!VALID_COLUMNS.includes(body.column)) {
      return sendJson(res, 400, { error: 'column must be one of: todo, in_progress, done', status: 'bad_request' });
    }

    const tasks = read(storePath);
    const taskIndex = tasks.findIndex(t => t.id === id);
    if (taskIndex === -1) {
      return sendJson(res, 404, { error: 'not_found', status: 'not_found' });
    }

    tasks[taskIndex].column = body.column;
    write(tasks, storePath);
    sendJson(res, 200, { task: tasks[taskIndex], status: 'moved' });
  }

  async function logPomodoro(id, req, res) {
    let body;
    try {
      body = await parseBody(req);
    } catch (e) {
      return sendJson(res, 400, { error: 'invalid JSON', status: 'bad_request' });
    }

    if (!body || typeof body !== 'object') {
      return sendJson(res, 400, { error: 'request body must be an object', status: 'bad_request' });
    }

    // Validate focusMinutes and breakMinutes
    const focusMinutes = (typeof body.focusMinutes === 'number' && Number.isFinite(body.focusMinutes) && body.focusMinutes > 0) ? Math.floor(body.focusMinutes) : 25;
    const breakMinutes = (typeof body.breakMinutes === 'number' && Number.isFinite(body.breakMinutes) && body.breakMinutes > 0) ? Math.floor(body.breakMinutes) : 5;

    if (!Number.isInteger(focusMinutes) || !Number.isInteger(breakMinutes)) {
      return sendJson(res, 400, { error: 'focusMinutes and breakMinutes must be positive integers', status: 'bad_request' });
    }

    const tasks = read(storePath);
    const taskIndex = tasks.findIndex(t => t.id === id);
    if (taskIndex === -1) {
      return sendJson(res, 404, { error: 'not_found', status: 'not_found' });
    }

    const pomodoro = {
      id: uuid(),
      focusMinutes,
      breakMinutes,
      completedAt: new Date().toISOString()
    };

    if (!Array.isArray(tasks[taskIndex].pomodoros)) {
      tasks[taskIndex].pomodoros = [];
    }
    tasks[taskIndex].pomodoros.push(pomodoro);
    write(tasks, storePath);

    sendJson(res, 201, {
      task: tasks[taskIndex],
      status: 'pomodoro_logged',
      pomodoroId: pomodoro.id,
      totalPomodoros: tasks[taskIndex].pomodoros.length
    });
  }

  function getStats(res) {
    const tasks = read(storePath);
    const stats = {
      totalTasks: tasks.length,
      tasksByColumn: { todo: 0, in_progress: 0, done: 0 },
      totalPomodoros: 0,
      priorityBreakdown: { low: 0, medium: 0, high: 0 }
    };

    for (const task of tasks) {
      if (VALID_COLUMNS.includes(task.column)) {
        stats.tasksByColumn[task.column]++;
      }
      if (VALID_PRIORITIES.includes(task.priority)) {
        stats.priorityBreakdown[task.priority]++;
      }
      if (Array.isArray(task.pomodoros)) {
        stats.totalPomodoros += task.pomodoros.length;
      }
    }

    sendJson(res, 200, stats);
  }

  function serveStaticFile(req, res, pathname) {
    // Map root path to index.html
    let filePath = pathname === '/' ? '/index.html' : pathname;
    const publicDir = path.join(__dirname, '..', 'public');
    const fullPath = path.join(publicDir, filePath);

    // Prevent directory traversal
    if (!fullPath.startsWith(publicDir)) {
      return sendJson(res, 403, { error: 'forbidden' });
    }

    try {
      const content = fs.readFileSync(fullPath);
      const ext = path.extname(filePath).toLowerCase();
      const mimeTypes = {
        '.html': 'text/html',
        '.css': 'text/css',
        '.js': 'application/javascript',
        '.json': 'application/json',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.gif': 'image/gif',
        '.svg': 'image/svg+xml'
      };

      res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
      res.end(content);
    } catch (err) {
      if (err.code === 'ENOENT') {
        sendJson(res, 404, { error: 'not_found' });
      } else {
        sendJson(res, 500, { error: 'internal_server_error' });
      }
    }
  }

  const server = http.createServer(handleRequest);
  return server;
}

/**
 * Parse request body as JSON. Collects all data chunks and returns parsed result.
 */
function parseBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : null);
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

/**
 * Send a JSON response.
 */
function sendJson(res, statusCode, body) {
  const json = JSON.stringify(body);
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(json);
}

// Only listen if run directly (not imported as module)
if (require.main === module) {
  const server = createServer({ dataFile: process.env.DATA_FILE || undefined });
  const PORT = parseInt(process.env.PORT || '3456', 10);
  server.listen(PORT, () => {
    console.log(`FocusBoard server running on port ${server.address().port}`);
  });
}

module.exports = { createServer };
