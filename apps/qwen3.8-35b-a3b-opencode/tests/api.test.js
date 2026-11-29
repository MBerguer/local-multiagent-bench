import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createStore } from "../src/store.js";

// ── helpers ────────────────────────────────────────────────────────────────

import { fileURLToPath } from "node:url";
const __filename = fileURLToPath(import.meta.url);
const __dir = path.dirname(__filename);
const TEST_DATA_DIR = path.join(__dir, "..", "data-test");

function cleanStore() {
  const f = path.join(TEST_DATA_DIR, "tasks.json");
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

let store, server;

// ── setup / teardown ───────────────────────────────────────────────────────

test.beforeEach(async () => {
  cleanStore();
  const { createStore } = await import(path.resolve(__dir, "..", "src/store.js"));
  store = createStore({ dataFile: path.join(TEST_DATA_DIR, "tasks.json") });

  const { createServer } = await import(path.resolve(__dir, "..", "src/server.js"));
  server = createServer({ dataFile: path.join(TEST_DATA_DIR, "tasks.json") });

  return new Promise((resolve) => {
    server.listen(0, () => {
      global.__SERVER_URL__ = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
});

test.afterEach(async () => {
  await new Promise((resolve) => server.close(() => resolve()));
});

// ── HTTP client ────────────────────────────────────────────────────────────

function api(urlPath, opts = {}) {
  const url = global.__SERVER_URL__ + urlPath;
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      { method: opts.method || "GET", headers: { "Content-Type": "application/json" } },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(body || "{}") }));
      }
    );
    req.on("error", reject);
    if (opts.body) req.end(JSON.stringify(opts.body));
    else req.end();
  });
}

// ── store unit tests ───────────────────────────────────────────────────────

test("store creates file on first write", async () => {
  const f = path.join(TEST_DATA_DIR, "tasks.json");
  assert.equal(fs.existsSync(f), false);
  await store.createTask({ title: "x" });
  assert.ok(fs.existsSync(f));
});

test("store persistence across restarts", async () => {
  await store.createTask({ title: "persisted" });
  const s2 = createStore({ dataFile: path.join(TEST_DATA_DIR, "tasks.json") });
  const tasks = await s2.getTasks();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, "persisted");
});

test("create task returns valid shape", async () => {
  const t = await store.createTask({ title: "New task", priority: "high" });
  assert.ok(t.id);
  assert.equal(t.title, "New task");
  assert.equal(t.priority, "high");
  assert.equal(t.status, "todo");
  assert.ok(Array.isArray(t.tags));
  assert.ok(typeof t.createdAt === "string");
});

test("create rejects missing title", () => {
  assert.throws(() => store.createTask({ priority: "low" }), /title/);
});

test("create rejects invalid priority", () => {
  assert.throws(() => store.createTask({ title: "x", priority: "urgent" }), /priority/);
});

test("list tasks returns all", async () => {
  await store.createTask({ title: "A" });
  await store.createTask({ title: "B" });
  const list = await store.getTasks();
  assert.equal(list.length, 2);
});

test("update task fields", async () => {
  const t = await store.createTask({ title: "old" });
  const updated = await store.updateTask(t.id, { title: "new", priority: "medium" });
  assert.equal(updated.title, "new");
  assert.equal(updated.priority, "medium");
});

test("update returns null for missing id", async () => {
  assert.equal(await store.updateTask(crypto.randomUUID(), {}), null);
});

test("delete task", async () => {
  const t = await store.createTask({ title: "gone" });
  const deleted = await store.deleteTask(t.id);
  assert.ok(deleted);
  assert.equal((await store.getTasks()).length, 0);
});

test("delete returns null for missing id", async () => {
  assert.equal(await store.deleteTask(crypto.randomUUID()), null);
});

// ── API tests (via HTTP) ───────────────────────────────────────────────────

test("POST /api/tasks creates task → 201", async () => {
  const r = await api("/api/tasks", { method: "POST", body: { title: "API task", priority: "high" } });
  assert.equal(r.status, 201);
  assert.ok(r.json.id);
});

test("POST /api/tasks rejects missing title → 400", async () => {
  const r = await api("/api/tasks", { method: "POST", body: { priority: "low" } });
  assert.equal(r.status, 400);
});

test("GET /api/tasks returns list", async () => {
  await store.createTask({ title: "list me" });
  const r = await api("/api/tasks");
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json));
  assert.ok(r.json.some((t) => t.title === "list me"));
});

test("GET /api/tasks?status=done filters", async () => {
  const t = await store.createTask({ title: "x" });
  await store.updateTask(t.id, { status: "done" });
  const r = await api("/api/tasks?status=done");
  assert.equal(r.status, 200);
  assert.ok(r.json.every((t) => t.status === "done"));
});

test("GET /api/stats", async () => {
  const t1 = await store.createTask({ title: "a" });
  const t2 = await store.createTask({ title: "b" });
  await store.updateTask(t1.id, { status: "done" });
  await api(`/api/tasks/${t1.id}/pomodoro`, { method: "POST", body: {} });
  const r = await api("/api/stats");
  assert.equal(r.status, 200);
  assert.equal(r.json.totalTasks, 2);
  assert.equal(r.json.doneCount, 1);
  assert.ok(typeof r.json.totalPomodoros === "number");
});

test("POST /api/tasks/:id/move", async () => {
  const t = await store.createTask({ title: "move me" });
  const r = await api(`/api/tasks/${t.id}/move`, { method: "POST", body: { status: "in_progress" } });
  assert.equal(r.status, 200);
  assert.ok(r.json.status === "in_progress");
});

test("PATCH /api/tasks/:id updates", async () => {
  const t = await store.createTask({ title: "patch me" });
  const r = await api(`/api/tasks/${t.id}`, { method: "PATCH", body: { priority: "low" } });
  assert.equal(r.status, 200);
  assert.equal(r.json.priority, "low");
});

test("DELETE /api/tasks/:id removes task", async () => {
  const t = await store.createTask({ title: "delete me" });
  const r = await api(`/api/tasks/${t.id}`, { method: "DELETE" });
  assert.equal(r.status, 200);
});

test("PATCH /api/tasks/:id returns 404 for unknown id", async () => {
  const r = await api(`/api/tasks/${crypto.randomUUID()}`, { method: "PATCH", body: {} });
  assert.equal(r.status, 404);
});

// ── integration: persistence survives server restart ───────────────────────

test("data survives server restart via store factory", async () => {
  const t = await store.createTask({ title: "survives" });
  // Simulate a new process reading the same file on disk (no cleanStore)
  const s2 = createStore({ dataFile: path.join(TEST_DATA_DIR, "tasks.json") });
  const tasks = await s2.getTasks();
  assert.equal(tasks.length, 1);
});
