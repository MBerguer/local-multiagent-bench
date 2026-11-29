const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadTasks, createTask, updateTask, deleteTask, addPomodoro } = require('./store');

function getStaticFile(filePath) {
  const root = path.resolve(__dirname, '..', 'public');
  const resolved = path.normalize(path.join(root, filePath));
  if (!resolved.startsWith(root)) return null;
  try {
    const stat = fs.statSync(resolved);
    if (stat.isFile()) return resolved;
  } catch { /* not found */ }
  return null;
}

function getContentType(ext) {
  const types = {
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'application/javascript',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
  };
  return types[ext] || 'application/octet-stream';
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (body === null || body === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }
  headers['Content-Type'] = 'application/json';
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function sendNoBody(res, status) {
  res.writeHead(status);
  res.end();
}

function createServer({ dataFile }) {
  if (dataFile !== undefined) {
    process.env.DATA_FILE = dataFile;
  }

  const server = http.createServer(async (req, res) => {
    try {
      // Serve static files
      if (req.method === 'GET') {
        const filePath = req.url.split('?')[0];
        if (filePath === '/' || filePath === '') {
          const indexFile = getStaticFile('index.html');
          if (indexFile) {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            fs.createReadStream(indexFile).pipe(res);
            return;
          }
        } else {
          const staticPath = getStaticFile(filePath);
          if (staticPath) {
            const ext = path.extname(staticPath);
            res.writeHead(200, { 'Content-Type': getContentType(ext) });
            fs.createReadStream(staticPath).pipe(res);
            return;
          }
        }
      }

      // API routes
      if (req.url.startsWith('/api/')) {
        const body = await parseBody(req);

        switch (req.method) {
          case 'GET': {
            if (req.url === '/api/tasks') {
              send(res, 200, loadTasks());
            } else if (req.url === '/api/stats') {
              const tasks = loadTasks();
              send(res, 200, {
                totalTasks: tasks.length,
                doneCount: tasks.filter(t => t.status === 'done').length,
                totalPomodoros: tasks.reduce((sum, t) => sum + (t.pomodoros || 0), 0),
              });
            } else {
              send(res, 404, { error: 'Not found' });
            }
            break;
          }

          case 'POST': {
            if (req.url === '/api/tasks') {
              try {
                const task = createTask(body);
                send(res, 201, task);
              } catch (err) {
                send(res, 400, { error: err.message });
              }
            } else if (/^\/api\/tasks\/[^/]+\/pomodoro$/.test(req.url)) {
              const id = req.url.split('/')[3];
              try {
                const task = addPomodoro(id);
                send(res, 200, { task, pomodoros: task.pomodoros });
              } catch (err) {
                if (err.message.startsWith('task not found')) {
                  send(res, 404, { error: 'Task not found' });
                } else {
                  send(res, 400, { error: err.message });
                }
              }
            } else if (/^\/api\/tasks\/[^/]+\/move$/.test(req.url)) {
              const id = req.url.split('/')[3];
              try {
                if (!body.status || !['todo', 'in_progress', 'done'].includes(body.status)) {
                  send(res, 400, { error: "status must be one of: todo, in_progress, done" });
                  break;
                }
                const task = updateTask(id, { status: body.status });
                if (!task) {
                  send(res, 404, { error: 'Task not found' });
                } else {
                  send(res, 200, task);
                }
              } catch (err) {
                send(res, 400, { error: err.message });
              }
            } else {
              send(res, 404, { error: 'Not found' });
            }
            break;
          }

          case 'PATCH': {
            const match = req.url.match(/^\/api\/tasks\/([^/]+)$/);
            if (match) {
              const id = match[1];
              try {
                const task = updateTask(id, body);
                if (!task) {
                  send(res, 404, { error: 'Task not found' });
                } else {
                  send(res, 200, task);
                }
              } catch (err) {
                send(res, 400, { error: err.message });
              }
            } else {
              send(res, 404, { error: 'Not found' });
            }
            break;
          }

          case 'DELETE': {
            const match = req.url.match(/^\/api\/tasks\/([^/]+)$/);
            if (match) {
              const id = match[1];
              try {
                const result = deleteTask(id);
                if (!result) {
                  send(res, 404, { error: 'Task not found' });
                } else {
                  sendNoBody(res, 204);
                }
              } catch (err) {
                send(res, 400, { error: err.message });
              }
            } else {
              send(res, 404, { error: 'Not found' });
            }
            break;
          }

          default:
            send(res, 405, { error: 'Method not allowed' });
        }
        return;
      }

      // Fallback - serve static or 404
      if (req.method === 'GET') {
        const indexFile = getStaticFile('index.html');
        if (indexFile) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          fs.createReadStream(indexFile).pipe(res);
          return;
        }
      }

      send(res, 404, { error: 'Not found' });

    } catch (err) {
      console.error('Server error:', err.message);
      send(res, 500, { error: 'Internal server error' });
    }
  });

  return {
    listen(callback) {
      const port = process.env.PORT || 3456;
      server.listen(port, () => {
        callback(port);
      });
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    }
  };
}

module.exports = { createServer };
