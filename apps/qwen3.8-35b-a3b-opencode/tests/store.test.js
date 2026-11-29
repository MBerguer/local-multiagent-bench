import { createStore } from "../src/store.js";
import { createServer } from "../src/server.js";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert";
import { test, beforeEach, afterEach } from "node:test";

function makeRequest(server, method, pathname, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "localhost", port: server.address().port, method, path: pathname },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
      }
    );
    req.on("error", reject);
    if (body) {
      req.setHeader("Content-Type", "application/json");
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

let tmpDir;
let dataFile;

beforeEach(() => {
  tmpDir = fs.mkdtempSync("/tmp/focusboard-test-");
  dataFile = path.join(tmpDir, "tasks.json");
});

afterEach(() => {
  try { fs.rmSync(tmpDir, { recursive: true }); } catch {}
});

test("store creates and reads tasks", async () => {
  const store = createStore({ dataFile });
  const task = store.createTask({ title: "Test task", priority: "high" });
  assert.equal(task.title, "Test task");
  assert.ok(task.id);
  assert.equal(task.status, "todo");
  assert.equal(task.pomodoros, 0);

  const tasks = store.getTasks();
  assert.equal(tasks.length, 1);
});

test("store validates title", async () => {
  const store = createStore({ dataFile });
  try {
    store.createTask({ priority: "low" });
    assert.fail("should have thrown");
  } catch (err) {
    assert.ok(err.message.includes("title"));
  }
});

test("store validates priority", async () => {
  const store = createStore({ dataFile });
  try {
    store.createTask({ title: "x", priority: "urgent" });
    assert.fail("should have thrown");
  } catch (err) {
    assert.ok(err.message.includes("priority"));
  }
});

test("store updates task", async () => {
  const store = createStore({ dataFile });
  const created = store.createTask({ title: "Update me" });
  const updated = store.updateTask(created.id, { status: "done" });
  assert.equal(updated.status, "done");

  // Not found returns null
  assert.equal(store.updateTask("nonexistent", {}), null);
});

test("store deletes task", async () => {
  const store = createStore({ dataFile });
  const created = store.createTask({ title: "Delete me" });
  const deleted = store.deleteTask(created.id);
  assert.equal(deleted.title, "Delete me");
  assert.equal(store.getTasks().length, 0);

  // Not found returns null
  assert.equal(store.deleteTask("nonexistent"), null);
});

test("API GET /api/tasks", async () => {
  const store = createStore({ dataFile });
  store.createTask({ title: "A task", priority: "high" });
  store.createTask({ title: "Another", status: "done" });

  const server = createServer({ dataFile });
  await new Promise((r) => server.listen(0, r));

  const res = await makeRequest(server, "GET", "/api/tasks");
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 2);

  // Filter by status
  const doneRes = await makeRequest(server, "GET", "/api/tasks?status=done");
  assert.equal(doneRes.body.length, 1);

  server.close();
});

test("API POST /api/tasks returns 201", async () => {
  const store = createStore({ dataFile });
  const server = createServer({ dataFile });
  await new Promise((r) => server.listen(0, r));

  const res = await makeRequest(server, "POST", "/api/tasks", { title: "New task" });
  assert.equal(res.status, 201);
  assert.ok(res.body.id);
  assert.equal(res.body.title, "New task");

  server.close();
});

test("API POST /api/tasks validates input", async () => {
  const store = createStore({ dataFile });
  const server = createServer({ dataFile });
  await new Promise((r) => server.listen(0, r));

  const res = await makeRequest(server, "POST", "/api/tasks", {});
  assert.equal(res.status, 400);

  server.close();
});

test("API PATCH /api/tasks/:id", async () => {
  const store = createStore({ dataFile });
  const created = store.createTask({ title: "Patch me" });
  const server = createServer({ dataFile });
  await new Promise((r) => server.listen(0, r));

  const res = await makeRequest(server, "PATCH", `/api/tasks/${created.id}`, { status: "in_progress" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "in_progress");

  // Not found
  const notFound = await makeRequest(server, "PATCH", "/api/tasks/nonexistent", {});
  assert.equal(notFound.status, 404);

  server.close();
});

test("API DELETE /api/tasks/:id", async () => {
  const store = createStore({ dataFile });
  const created = store.createTask({ title: "Delete me" });
  const server = createServer({ dataFile });
  await new Promise((r) => server.listen(0, r));

  const res = await makeRequest(server, "DELETE", `/api/tasks/${created.id}`);
  assert.equal(res.status, 200);
  assert.equal(store.getTasks().length, 0);

  server.close();
});

test("API POST /api/tasks/:id/move", async () => {
  const store = createStore({ dataFile });
  const created = store.createTask({ title: "Move me" });
  const server = createServer({ dataFile });
  await new Promise((r) => server.listen(0, r));

  const res = await makeRequest(server, "POST", `/api/tasks/${created.id}/move`, { status: "done" });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "done");

  // Invalid status
  const badRes = await makeRequest(server, "POST", `/api/tasks/${created.id}/move`, { status: "invalid" });
  assert.equal(badRes.status, 400);

  server.close();
});

test("API POST /api/tasks/:id/pomodoro", async () => {
  const store = createStore({ dataFile });
  const created = store.createTask({ title: "Pomo task" });
  const server = createServer({ dataFile });
  await new Promise((r) => server.listen(0, r));

  const res1 = await makeRequest(server, "POST", `/api/tasks/${created.id}/pomodoro`);
  assert.equal(res1.status, 200);
  assert.equal(res1.body.pomodoros, 1);

  const res2 = await makeRequest(server, "POST", `/api/tasks/${created.id}/pomodoro`);
  assert.equal(res2.body.pomodoros, 2);

  server.close();
});

test("API GET /api/stats", async () => {
  const store = createStore({ dataFile });
  store.createTask({ title: "A" });
  store.createTask({ title: "B", status: "done", pomodoros: 3 });
  store.createTask({ title: "C", pomodoros: 1 });

  const server = createServer({ dataFile });
  await new Promise((r) => server.listen(0, r));

  const res = await makeRequest(server, "GET", "/api/stats");
  assert.equal(res.status, 200);
  assert.equal(res.body.totalTasks, 3);
  assert.equal(res.body.doneCount, 1);
  assert.equal(res.body.totalPomodoros, 4);

  server.close();
});

test("API search filter", async () => {
  const store = createStore({ dataFile });
  store.createTask({ title: "Buy groceries" });
  store.createTask({ title: "Walk the dog" });
  store.createTask({ title: "Code review", tags: ["work"] });

  const server = createServer({ dataFile });
  await new Promise((r) => server.listen(0, r));

  const res = await makeRequest(server, "GET", "/api/tasks?search=dog");
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0].title, "Walk the dog");

  server.close();
});
