const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
  loadTasks,
  listTasks,
  createTaskIn,
  updateTaskById,
  deleteTaskById,
  moveTaskById,
  incrementPomodoro,
  computeStats,
  isValidPriority,
  isValidColumn,
  validateTitle,
  validateDescription,
  validateTags,
} = require('./store');

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const API_PREFIX = '/api';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveStaticPath(publicDir, pathname) {
  let rel = pathname;
  if (rel === '/' || rel === '') rel = '/index.html';
  const normalized = path.posix.normalize(rel);
  const safe = normalized === '..' || normalized.startsWith('../') ? null : normalized;
  if (safe === null) return null;
  const filePath = path.resolve(publicDir, `.${safe}`);
  if (filePath !== publicDir && !filePath.startsWith(`${publicDir}${path.sep}`)) {
    return null;
  }
  return filePath;
}

async function serveStatic(req, res, pathname) {
  const publicDir = PUBLIC_DIR;
  const filePath = resolveStaticPath(publicDir, pathname);
  if (filePath) {
    try {
      const data = await fs.readFile(filePath);
      const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(data);
      return;
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        sendError(res, 500, 'Failed to read static file');
        return;
      }
    }
  }
  // SPA fallback: serve index.html for unknown non-API paths.
  try {
    const data = await fs.readFile(path.join(publicDir, 'index.html'));
    res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'] });
    res.end(data);
    return;
  } catch (err) {
    sendError(res, 404, 'Not Found');
  }
}

async function handleApiRequest(req, res, dataFile, tasks) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  if (pathname === '/api/tasks') {
    if (req.method === 'GET') {
      const taskList = await listTasks(dataFile);
      sendJson(res, 200, taskList);
      return;
    }
    if (req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        sendError(res, 400, 'Invalid JSON body');
        return;
      }
      if (!isPlainObject(body)) {
        sendError(res, 400, 'Request body must be a JSON object');
        return;
      }
      const titleError = validateTitle(body.title);
      if (titleError) {
        sendError(res, 400, titleError);
        return;
      }
      if (body.description !== undefined) {
        const descriptionError = validateDescription(body.description);
        if (descriptionError) {
          sendError(res, 400, descriptionError);
          return;
        }
      }
      const priority = body.priority === undefined ? 'low' : body.priority;
      if (body.priority !== undefined && !isValidPriority(body.priority)) {
        sendError(res, 400, 'Priority must be one of low, medium, high');
        return;
      }
      const tagsResult = validateTags(body.tags);
      if (tagsResult.error) {
        sendError(res, 400, tagsResult.error);
        return;
      }
      const task = await createTaskIn(tasks, dataFile, {
        title: body.title,
        description: body.description,
        priority,
        tags: body.tags,
      });
      sendJson(res, 201, task);
      return;
    }
    sendError(res, 404, 'Not Found');
    return;
  }

  if (pathname === '/api/stats') {
    if (req.method === 'GET') {
      sendJson(res, 200, computeStats(tasks));
      return;
    }
    sendError(res, 404, 'Not Found');
    return;
  }

  const taskActionMatch = pathname.match(/^\/api\/tasks\/([^/]+)(\/.*)?$/);
  if (taskActionMatch) {
    const id = taskActionMatch[1];
    const action = taskActionMatch[2] || '';

    if (action === '') {
      if (req.method === 'PATCH') {
        let body;
        try {
          body = await readBody(req);
        } catch (err) {
          sendError(res, 400, 'Invalid JSON body');
          return;
        }
        if (!isPlainObject(body)) {
          sendError(res, 400, 'Request body must be a JSON object');
          return;
        }
        const patch = {};
        if (body.title !== undefined) patch.title = body.title;
        if (body.description !== undefined) patch.description = body.description;
        if (body.priority !== undefined) patch.priority = body.priority;
        if (body.tags !== undefined) patch.tags = body.tags;
        const result = await updateTaskById(tasks, dataFile, id, patch);
        if (result && result.error) {
          sendError(res, 400, result.error);
          return;
        }
        if (!result) {
          sendError(res, 404, 'Task not found');
          return;
        }
        sendJson(res, 200, result);
        return;
      }
      if (req.method === 'DELETE') {
        const task = await deleteTaskById(tasks, dataFile, id);
        if (!task) {
          sendError(res, 404, 'Task not found');
          return;
        }
        sendJson(res, 200, { deleted: true, id });
        return;
      }
      sendError(res, 404, 'Not Found');
      return;
    }

    if (action === '/move') {
      if (req.method === 'POST') {
        let body;
        try {
          body = await readBody(req);
        } catch (err) {
          sendError(res, 400, 'Invalid JSON body');
          return;
        }
        const column = body ? body.column : undefined;
        const result = await moveTaskById(tasks, dataFile, id, column);
        if (result && result.error) {
          sendError(res, 400, result.error);
          return;
        }
        if (!result) {
          sendError(res, 404, 'Task not found');
          return;
        }
        sendJson(res, 200, result);
        return;
      }
      sendError(res, 404, 'Not Found');
      return;
    }

    if (action === '/pomodoro') {
      if (req.method === 'POST') {
        const task = await incrementPomodoro(tasks, dataFile, id);
        if (!task) {
          sendError(res, 404, 'Task not found');
          return;
        }
        sendJson(res, 200, { pomodoro: true, task });
        return;
      }
      sendError(res, 404, 'Not Found');
      return;
    }

    sendError(res, 404, 'Not Found');
    return;
  }

  sendError(res, 404, 'Not Found');
}

async function handleRequest(req, res, dataFile, tasks) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  if (pathname === '/api' || pathname.startsWith('/api/')) {
    await handleApiRequest(req, res, dataFile, tasks);
    return;
  }

  if (req.method === 'GET') {
    await serveStatic(req, res, pathname);
    return;
  }

  sendError(res, 404, 'Not Found');
}

function createHandler(dataFile, tasks) {
  return async (req, res) => {
    try {
      await handleRequest(req, res, dataFile, tasks);
    } catch (err) {
      if (!res.headersSent) {
        sendError(res, 500, 'Internal Server Error');
      } else {
        res.end();
      }
    }
  };
}

async function createServer(options = {}) {
  const dataFile = options.dataFile;
  const tasks = await loadTasks(dataFile);
  const server = http.createServer(createHandler(dataFile, tasks));
  const port = options.port || Number(process.env.PORT) || 3456;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const boundPort = typeof address === 'object' && address ? address.port : port;
  const close = () =>
    new Promise((resolve) => {
      server.close(() => resolve());
    });
  return { server, port: boundPort, close };
}

async function main() {
  const port = Number(process.env.PORT) || 3456;
  const dataFile = process.env.DATA_FILE ? path.resolve(process.env.DATA_FILE) : undefined;
  const { server, port: boundPort } = await createServer({ dataFile, port });
  const shutdown = () => {
    server.close(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  console.log(`FocusBoard server listening on port ${boundPort}`);
}

if (require.main === module) {
  main();
}

module.exports = { createServer, PUBLIC_DIR };
