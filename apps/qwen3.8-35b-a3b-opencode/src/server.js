import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { URL } from "node:url";
import { createStore } from "./store.js";

const PUBLIC_DIR = path.join(process.cwd(), "public");
const DEFAULT_PORT = 3456;

const CONTENT_TYPES = new Map([
  [".html", "text/html"],
  [".css", "text/css"],
  [".js", "application/javascript"],
  [".json", "application/json"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".svg", "image/svg+xml"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

function sendJSON(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res, statusCode, message) {
  sendJSON(res, statusCode, { error: message });
}

function serveStatic(req, res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = CONTENT_TYPES.get(ext) || "application/octet-stream";

  try {
    const data = fs.readFileSync(filePath);
    res.writeHead(200, { "Content-Type": contentType });
    res.end(data);
  } catch (err) {
    if (err.code === "ENOENT") {
      sendError(res, 404, "Not found");
    } else {
      sendError(res, 500, "Internal server error");
    }
  }
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function parseQuery(urlStr) {
  const parsed = new URL(urlStr, "http://localhost");
  return Object.fromEntries(parsed.searchParams.entries());
}

export function createServer({ dataFile }) {
  const store = createStore({ dataFile });

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = urlObj.pathname;
    const method = req.method;

    // CORS headers for API routes
    if (pathname.startsWith("/api/")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");

      if (method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }
    }

    // API routes
    if (pathname.startsWith("/api/")) {
      try {
        const query = parseQuery(urlObj.pathname + urlObj.search);

        // Route matching with dynamic segments
        const tasksMatch = pathname.match(/^\/api\/tasks(?:\/([^/]+))?(?:\/(move|pomodoro))?$/);

        if (pathname === "/api/stats") {
          if (method !== "GET") { sendError(res, 405, "Method not allowed"); return; }
          const tasks = store.getTasks();
          const stats = {
            totalTasks: tasks.length,
            doneCount: tasks.filter((t) => t.status === "done").length,
            totalPomodoros: tasks.reduce((sum, t) => sum + (t.pomodoros || 0), 0),
          };
          sendJSON(res, 200, stats);
          return;
        }

        if (!tasksMatch) {
          sendError(res, 404, "API endpoint not found");
          return;
        }

        const [, id, action] = tasksMatch;

        // GET /api/tasks (no id segment)
        if (!id && !action && method === "GET") {
          let tasks = store.getTasks();
          if (query.status) {
            const validStatuses = ["todo", "in_progress", "done"];
            if (!validStatuses.includes(query.status)) { sendError(res, 400, `Invalid status filter. Must be one of: todo, in_progress, done`); return; }
            tasks = tasks.filter((t) => t.status === query.status);
          }
          if (query.priority) {
            const validPriorities = ["low", "medium", "high"];
            if (!validPriorities.includes(query.priority)) { sendError(res, 400, `Invalid priority filter. Must be one of: low, medium, high`); return; }
            tasks = tasks.filter((t) => t.priority === query.priority);
          }
          if (query.search) {
            const q = query.search.toLowerCase();
            tasks = tasks.filter((t) => t.title.toLowerCase().includes(q) || t.tags.some((tag) => tag.toLowerCase().includes(q)));
          }
          sendJSON(res, 200, tasks);
          return;
        }

        // POST /api/tasks (no id segment)
        if (!id && !action && method === "POST") {
          const body = await parseBody(req);
          try { sendJSON(res, 201, store.createTask(body)); } catch (err) { sendError(res, 400, err.message); }
          return;
        }

        // PATCH /api/tasks/:id
        if (method === "PATCH" && !action) {
          const body = await parseBody(req);
          try {
            const task = store.updateTask(id, body);
            if (!task) { sendError(res, 404, `Task not found: ${id}`); return; }
            sendJSON(res, 200, task);
          } catch (err) { sendError(res, 400, err.message); }
          return;
        }

        // DELETE /api/tasks/:id
        if (method === "DELETE" && !action) {
          const task = store.deleteTask(id);
          if (!task) { sendError(res, 404, `Task not found: ${id}`); return; }
          sendJSON(res, 200, task);
          return;
        }

        // POST /api/tasks/:id/move
        if (method === "POST" && action === "move") {
          const body = await parseBody(req);
          try {
            const validStatuses = ["todo", "in_progress", "done"];
            if (!body.status || !validStatuses.includes(body.status)) { sendError(res, 400, `status is required and must be one of: ${validStatuses.join(", ")}`); return; }
            const task = store.updateTask(id, { status: body.status });
            if (!task) { sendError(res, 404, `Task not found: ${id}`); return; }
            sendJSON(res, 200, task);
          } catch (err) { sendError(res, 400, err.message); }
          return;
        }

        // POST /api/tasks/:id/pomodoro
        if (method === "POST" && action === "pomodoro") {
          try {
            const current = store.getTasks().find((t) => t.id === id);
            if (!current) { sendError(res, 404, `Task not found: ${id}`); return; }
            const task = store.updateTask(id, { pomodoros: current.pomodoros + 1 });
            sendJSON(res, 200, task);
          } catch (err) { sendError(res, 400, err.message); }
          return;
        }

        // No matching route
        sendError(res, 404, "API endpoint not found");
      } catch (err) {
        if (err.message === "Invalid JSON") {
          sendError(res, 400, err.message);
        } else {
          sendError(res, 500, "Internal server error");
        }
      }
      return;
    }

    // Static file serving from public/
    if (pathname === "/" || pathname === "") {
      serveStatic(req, res, path.join(PUBLIC_DIR, "index.html"));
      return;
    }

    const filePath = path.join(PUBLIC_DIR, pathname);
    // Prevent directory traversal
    if (!filePath.startsWith(PUBLIC_DIR)) {
      sendError(res, 403, "Forbidden");
      return;
    }

    serveStatic(req, res, filePath);
  });

  return server;
}

// Start server when run directly
const PORT = process.env.PORT || DEFAULT_PORT;
const DATA_FILE = process.env.DATA_FILE;

if (process.argv[1] && process.argv[1].endsWith("server.js")) {
  const server = createServer({ dataFile: DATA_FILE });
  server.listen(PORT, () => {
    console.log(`FocusBoard API running on http://localhost:${PORT}`);
  });
}
