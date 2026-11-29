const { strictEqual, deepStrictEqual } = require('node:assert');
const { describe, it, before, after } = require('node:test');
const fs = require('fs');
const path = require('path');

describe('FocusBoard API', () => {
  let server;
  let dataFile;
  let testPort;

  before(async () => {
    const testDir = path.join(__dirname, '..', 'test-data');
    if (!fs.existsSync(testDir)) fs.mkdirSync(testDir, { recursive: true });
    dataFile = path.join(testDir, 'tasks.json');
    // Ensure clean state - delete stale file from previous runs
    if (fs.existsSync(dataFile)) fs.unlinkSync(dataFile);
    fs.writeFileSync(dataFile, '[]', 'utf-8');

    server = require('../src/server').createServer({ dataFile });
    await new Promise((resolve) => {
      server.listen((port) => { testPort = port; resolve(); });
    });
  });

  after(async () => {
    if (server) await server.close();
    const testDir = path.join(__dirname, '..', 'test-data');
    if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true });
  });

  function request(method, urlPath, body) {
    return new Promise((resolve, reject) => {
      const options = {
        hostname: 'localhost',
        port: testPort,
        path: urlPath,
        method,
        headers: { 'Content-Type': 'application/json' },
      };
      const req = require('http').request(options, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
      });
      req.on('error', reject);
      if (body !== undefined && body !== null) req.write(JSON.stringify(body));
      req.end();
    });
  }

  describe('GET /api/tasks', () => {
    it('returns empty array initially', async () => {
      const res = await request('GET', '/api/tasks');
      strictEqual(res.status, 200);
      deepStrictEqual(res.body, []);
    });
  });

  describe('POST /api/tasks', () => {
    it('creates a task with minimal fields', async () => {
      const res = await request('POST', '/api/tasks', { title: 'Test Task' });
      strictEqual(res.status, 201);
      strictEqual(res.body.title, 'Test Task');
      strictEqual(res.body.priority, 'medium');
      strictEqual(res.body.status, 'todo');
      strictEqual(typeof res.body.id, 'string');
      strictEqual(typeof res.body.createdAt, 'string');
    });

    it('creates a task with all fields', async () => {
      const res = await request('POST', '/api/tasks', {
        title: 'Full Task', description: 'A full task', priority: 'high', tags: ['urgent'], status: 'in_progress'
      });
      strictEqual(res.status, 201);
      strictEqual(res.body.priority, 'high');
      deepStrictEqual(res.body.tags, ['urgent']);
      strictEqual(res.body.status, 'in_progress');
    });

    it('returns 400 on missing title', async () => {
      const res = await request('POST', '/api/tasks', {});
      strictEqual(res.status, 400);
      strictEqual(typeof res.body.error, 'string');
    });

    it('defaults priority to medium when invalid', async () => {
      const res = await request('POST', '/api/tasks', { title: 'X', priority: 'urgent' });
      strictEqual(res.status, 201);
      strictEqual(res.body.priority, 'medium');
    });

    it('defaults status to todo when not provided', async () => {
      const res = await request('POST', '/api/tasks', { title: 'Y' });
      strictEqual(res.status, 201);
      strictEqual(res.body.status, 'todo');
    });
  });

  describe('PATCH /api/tasks/:id', () => {
    it('updates a task', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'Updatable' });
      const res = await request('PATCH', `/api/tasks/${createRes.body.id}`, { status: 'done' });
      strictEqual(res.status, 200);
      strictEqual(res.body.status, 'done');
    });

    it('returns 404 for non-existent task', async () => {
      const res = await request('PATCH', '/api/tasks/nonexistent-id', { status: 'done' });
      strictEqual(res.status, 404);
    });

    it('rejects invalid priority in patch', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'X' });
      const res = await request('PATCH', `/api/tasks/${createRes.body.id}`, { priority: 'urgent' });
      strictEqual(res.status, 400);
    });

    it('rejects invalid status in patch', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'X' });
      const res = await request('PATCH', `/api/tasks/${createRes.body.id}`, { status: 'invalid' });
      strictEqual(res.status, 400);
    });

    it('updates tags correctly', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'Taggy' });
      const res = await request('PATCH', `/api/tasks/${createRes.body.id}`, { tags: ['a', 'b'] });
      strictEqual(res.status, 200);
      deepStrictEqual(res.body.tags, ['a', 'b']);
    });
  });

  describe('DELETE /api/tasks/:id', () => {
    it('deletes a task and returns 204', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'Delete Me' });
      const res = await request('DELETE', `/api/tasks/${createRes.body.id}`);
      strictEqual(res.status, 204);
    });

    it('returns 404 for non-existent task', async () => {
      const res = await request('DELETE', '/api/tasks/nonexistent-id');
      strictEqual(res.status, 404);
    });

    it('task is gone after delete (verified via list)', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'Temp Delete' });
      await request('DELETE', `/api/tasks/${createRes.body.id}`);
      const res = await request('GET', '/api/tasks');
      strictEqual(res.status, 200);
      strictEqual(res.body.some(t => t.title === 'Temp Delete'), false);
    });
  });

  describe('POST /api/tasks/:id/move', () => {
    it('moves a task to in_progress', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'Move Me' });
      const res = await request('POST', `/api/tasks/${createRes.body.id}/move`, { status: 'in_progress' });
      strictEqual(res.status, 200);
      strictEqual(res.body.status, 'in_progress');
    });

    it('moves a task to done', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'Move Done' });
      const res = await request('POST', `/api/tasks/${createRes.body.id}/move`, { status: 'done' });
      strictEqual(res.status, 200);
      strictEqual(res.body.status, 'done');
    });

    it('returns 400 on invalid status', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'X' });
      const res = await request('POST', `/api/tasks/${createRes.body.id}/move`, { status: 'invalid' });
      strictEqual(res.status, 400);
    });

    it('returns 404 for non-existent task', async () => {
      const res = await request('POST', '/api/tasks/nonexistent-id/move', { status: 'done' });
      strictEqual(res.status, 404);
    });
  });

  describe('POST /api/tasks/:id/pomodoro', () => {
    it('increments pomodoro count', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'Pomo Task' });
      const id = createRes.body.id;
      let res = await request('POST', `/api/tasks/${id}/pomodoro`);
      strictEqual(res.status, 200);
      strictEqual(res.body.pomodoros, 1);
      res = await request('POST', `/api/tasks/${id}/pomodoro`);
      strictEqual(res.status, 200);
      strictEqual(res.body.pomodoros, 2);
    });

    it('returns 404 for non-existent task', async () => {
      const res = await request('POST', '/api/tasks/nonexistent-id/pomodoro');
      strictEqual(res.status, 404);
    });
  });

  describe('GET /api/stats', () => {
    it('returns correct stats', async () => {
      await request('POST', '/api/tasks', { title: 'Done Task', status: 'done' });
      const res = await request('GET', '/api/stats');
      strictEqual(res.status, 200);
      strictEqual(typeof res.body.totalTasks, 'number');
      strictEqual(typeof res.body.doneCount, 'number');
      strictEqual(typeof res.body.totalPomodoros, 'number');
    });

    it('stats reflect pomodoro counts', async () => {
      const createRes = await request('POST', '/api/tasks', { title: 'Stats Pomo' });
      await request('POST', `/api/tasks/${createRes.body.id}/pomodoro`);
      await request('POST', `/api/tasks/${createRes.body.id}/pomodoro`);
      const res = await request('GET', '/api/stats');
      strictEqual(res.status, 200);
      strictEqual(res.body.totalPomodoros >= 2, true);
    });
  });

  describe('Static file serving', () => {
    it('serves index.html at root', async () => {
      const res = await request('GET', '/');
      strictEqual(res.status, 200);
      strictEqual(typeof res.body, 'string');
      strictEqual(res.body.includes('<!DOCTYPE html>'), true);
    });

    it('serves styles.css', async () => {
      const res = await request('GET', '/styles.css');
      strictEqual(res.status, 200);
      strictEqual(typeof res.body, 'string');
      strictEqual(res.body.length > 100, true);
    });

    it('serves app.js', async () => {
      const res = await request('GET', '/app.js');
      strictEqual(res.status, 200);
      strictEqual(typeof res.body, 'string');
      strictEqual(res.body.length > 100, true);
    });

    it('returns 404 for non-existent static file', async () => {
      const res = await request('GET', '/nonexistent.css');
      strictEqual(res.status, 404);
    });
  });

  describe('Task shape validation', () => {
    it('returns valid task shape from create', async () => {
      const res = await request('POST', '/api/tasks', { title: 'Shape Check' });
      strictEqual(typeof res.body.id, 'string');
      strictEqual(typeof res.body.title, 'string');
      strictEqual(typeof res.body.description, 'string');
      strictEqual(['low','medium','high'].includes(res.body.priority), true);
      deepStrictEqual(Array.isArray(res.body.tags), true);
      strictEqual(['todo','in_progress','done'].includes(res.body.status), true);
      strictEqual(typeof res.body.pomodoros, 'number');
      strictEqual(typeof res.body.createdAt, 'string');
      strictEqual(typeof res.body.updatedAt, 'string');
    });

    it('rejects empty string title', async () => {
      const res = await request('POST', '/api/tasks', { title: '' });
      strictEqual(res.status, 400);
    });

    it('trims whitespace from title', async () => {
      const res = await request('POST', '/api/tasks', { title: '  Trimmed  ' });
      strictEqual(res.status, 201);
      strictEqual(res.body.title, 'Trimmed');
    });
  });

  describe('Persistence across restarts', () => {
    it('tasks survive server restart', async () => {
      // Create a task
      const createRes = await request('POST', '/api/tasks', { title: 'Persist Check' });
      strictEqual(createRes.status, 201);

      // Close the current server
      await server.close();

      // Start a new server with same dataFile
      const newServer = require('../src/server').createServer({ dataFile });
      await new Promise((resolve) => { newServer.listen(resolve); });

      // Verify task still exists
      const res = await request('GET', '/api/tasks');
      strictEqual(res.status, 200);
      strictEqual(res.body.some(t => t.title === 'Persist Check'), true);

      // Clean up
      await newServer.close();
    });
  });
});
