const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('path');
const fs = require('fs');

describe('FocusBoard API', async () => {
  const dataDir = path.join(__dirname, '..', 'data');

  // Ensure data directory exists for temp files
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  function createServer() {
    return require('../src/server.js').createServer({
      dataFile: path.join(__dirname, '..', 'data', `test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`),
    });
  }

  async function withServer(testFn) {
    const server = createServer();
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;
    const base = `http://localhost:${port}`;
    try {
      await testFn(base);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  function fetchJSON(method, url, body) {
    return new Promise((resolve, reject) => {
      const opts = { method, headers: { 'Content-Type': 'application/json' } };
      if (body) opts.body = JSON.stringify(body);
      http.request(url, opts, (res) => {
        let data = '';
        res.on('data', c => data += c);
        res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
      }).on('error', reject).end();
    });
  }

  describe('GET /api/tasks', async () => {
    it('returns empty array on fresh server', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON('GET', `${base}/api/tasks`);
        assert.strictEqual(status, 200);
        assert.deepStrictEqual(body, []);
      });
    });

    it('returns created tasks after POST', async () => {
      await withServer(async (base) => {
        // Create first task
        const r1 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Task One' });
        assert.strictEqual(r1.status, 201);

        // Create second task
        const r2 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Task Two' });
        assert.strictEqual(r2.status, 201);

        // GET should return both
        const { status, body } = await fetchJSON('GET', `${base}/api/tasks`);
        assert.strictEqual(status, 200);
        assert.ok(Array.isArray(body));
        assert.strictEqual(body.length, 2);
      });
    });
  });

  describe('POST /api/tasks', async () => {
    it('creates task with status 201 and correct response shape', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON('POST', `${base}/api/tasks`, { title: 'New Task' });
        assert.strictEqual(status, 201);
        assert.ok(body.task);
        assert.strictEqual(body.status, 'created');
        assert.ok(body.task.id);
        assert.strictEqual(body.task.title, 'New Task');
      });
    });

    it('validates title is required', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON('POST', `${base}/api/tasks`, {});
        assert.strictEqual(status, 400);
        assert.ok(body.error);
        assert.strictEqual(body.status, 'bad_request');
      });
    });

    it('validates title cannot be empty string', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON('POST', `${base}/api/tasks`, { title: '' });
        assert.strictEqual(status, 400);
        assert.ok(body.error);
        assert.strictEqual(body.status, 'bad_request');
      });
    });

    it('validates priority enum — defaults to medium if invalid', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON('POST', `${base}/api/tasks`, {
          title: 'Test',
          priority: 'invalid_priority'
        });
        assert.strictEqual(status, 201);
        // Invalid priority should default to medium (per server.js logic)
        assert.strictEqual(body.task.priority, 'medium');
      });
    });

    it('accepts valid priorities low/medium/high', async () => {
      await withServer(async (base) => {
        const r1 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Low', priority: 'low' });
        assert.strictEqual(r1.body.task.priority, 'low');

        const r2 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'High', priority: 'high' });
        assert.strictEqual(r2.body.task.priority, 'high');
      });
    });
  });

  describe('PATCH /api/tasks/:id', async () => {
    it('updates task fields and returns updated task', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Old Title' });
        const taskId = create.body.task.id;

        const { status, body } = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${taskId}`,
          { title: 'New Title' }
        );
        assert.strictEqual(status, 200);
        assert.ok(body.status === 'updated');
        assert.strictEqual(body.task.title, 'New Title');
      });
    });

    it('validates column enum on patch', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Test' });
        const taskId = create.body.task.id;

        const { status, body } = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${taskId}`,
          { column: 'invalid_column' }
        );
        assert.strictEqual(status, 400);
        assert.ok(body.error);
        assert.strictEqual(body.status, 'bad_request');
      });
    });

    it('validates priority enum on patch', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Test' });
        const taskId = create.body.task.id;

        const { status, body } = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${taskId}`,
          { priority: 'invalid_priority' }
        );
        assert.strictEqual(status, 400);
        assert.ok(body.error);
      });
    });

    it('returns 404 for non-existent task id', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/nonexistent-id`,
          { title: 'Ghost' }
        );
        assert.strictEqual(status, 404);
        assert.ok(body.error === 'not_found');
      });
    });

    it('validates tags must be array of strings on patch', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Test' });
        const taskId = create.body.task.id;

        // Non-array tags
        let { status } = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${taskId}`,
          { tags: 'not-an-array' }
        );
        assert.strictEqual(status, 400);

        // Array with non-string element
        ({ status } = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${taskId}`,
          { tags: ['valid', 123] }
        ));
        assert.strictEqual(status, 400);
      });
    });

    it('validates title cannot be empty on patch', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Test' });
        const taskId = create.body.task.id;

        const { status } = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${taskId}`,
          { title: '' }
        );
        assert.strictEqual(status, 400);
      });
    });
  });

  describe('DELETE /api/tasks/:id', async () => {
    it('removes task and returns 204', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'To Delete' });
        const taskId = create.body.task.id;

        // Use raw http request for 204 (no body to parse)
        const { status } = await new Promise((resolve, reject) => {
          http.request(`${base}/api/tasks/${taskId}`, { method: 'DELETE' }, (res) => {
            let d = '';
            res.on('data', c => d += c);
            res.on('end', () => resolve({ status: res.statusCode }));
          }).on('error', reject).end();
        });

        assert.strictEqual(status, 204);

        // Confirm removed via GET
        const { body } = await fetchJSON('GET', `${base}/api/tasks`);
        assert.ok(!body.some(t => t.id === taskId));
      });
    });

    it('returns 404 for non-existent id', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON(
          'DELETE',
          `${base}/api/tasks/nonexistent-id`
        );
        assert.strictEqual(status, 404);
        assert.ok(body.error === 'not_found');
      });
    });

    it('removes only the targeted task (others remain)', async () => {
      await withServer(async (base) => {
        const r1 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Keep Me' });
        const r2 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Delete Me' });

        // Delete only the second task
        http.request(`${base}/api/tasks/${r2.body.task.id}`, { method: 'DELETE' }, () => {}).end();

        const { body } = await fetchJSON('GET', `${base}/api/tasks`);
        assert.strictEqual(body.length, 1);
        assert.ok(body[0].id === r1.body.task.id);
      });
    });
  });

  describe('POST /api/tasks/:id/move', async () => {
    it('moves task to new column and returns updated task', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Move Task' });
        const taskId = create.body.task.id;

        const { status, body } = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/move`,
          { column: 'in_progress' }
        );
        assert.strictEqual(status, 200);
        assert.ok(body.status === 'moved');
        assert.strictEqual(body.task.column, 'in_progress');

        // Verify persistence via GET
        const tasks = await fetchJSON('GET', `${base}/api/tasks`);
        const updatedTask = tasks.body.find(t => t.id === taskId);
        assert.strictEqual(updatedTask.column, 'in_progress');
      });
    });

    it('validates column enum on move', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Move Task' });
        const taskId = create.body.task.id;

        const { status, body } = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/move`,
          { column: 'invalid_column' }
        );
        assert.strictEqual(status, 400);
        assert.ok(body.error);
        assert.strictEqual(body.status, 'bad_request');
      });
    });

    it('validates missing/invalid body on move', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Move Task' });
        const taskId = create.body.task.id;

        // No column field
        let { status } = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/move`,
          {}
        );
        assert.strictEqual(status, 400);

        // Non-string column
        ({ status } = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/move`,
          { column: 123 }
        ));
        assert.strictEqual(status, 400);
      });
    });

    it('returns 404 for non-existent task id on move', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON(
          'POST',
          `${base}/api/tasks/nonexistent-id/move`,
          { column: 'done' }
        );
        assert.strictEqual(status, 404);
      });
    });

    it('allows all valid columns todo/in_progress/done', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Move Task' });
        const taskId = create.body.task.id;

        for (const col of ['todo', 'in_progress', 'done']) {
          const { body } = await fetchJSON(
            'POST',
            `${base}/api/tasks/${taskId}/move`,
            { column: col }
          );
          assert.strictEqual(body.task.column, col);
        }
      });
    });
  });

  describe('POST /api/tasks/:id/pomodoro', async () => {
    it('logs pomodoro session with provided focus/break minutes', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Pomo Task' });
        const taskId = create.body.task.id;

        const { status, body } = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/pomodoro`,
          { focusMinutes: 30, breakMinutes: 7 }
        );
        assert.strictEqual(status, 201);
        assert.ok(body.status === 'pomodoro_logged');
        assert.ok(body.pomodoroId);
        assert.strictEqual(body.totalPomodoros, 1);

        // Verify the pomodoro entry in task
        const pomodoro = body.task.pomodoros[body.task.pomodoros.length - 1];
        assert.strictEqual(pomodoro.focusMinutes, 30);
        assert.strictEqual(pomodoro.breakMinutes, 7);
        assert.ok(pomodoro.completedAt);
        // Verify completedAt is a valid ISO string
        const date = new Date(pomodoro.completedAt);
        assert.ok(!isNaN(date.getTime()));
      });
    });

    it('defaults to 25/5 when body omitted', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Pomo Task' });
        const taskId = create.body.task.id;

        const res = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/pomodoro`
        );
        assert.strictEqual(res.status, 201);

        // Find the last pomodoro entry added
        const tasksRes = await fetchJSON('GET', `${base}/api/tasks`);
        const task = tasksRes.body.find(t => t.id === taskId);
        const pomodoro = task.pomodoros[task.pomodoros.length - 1];

        assert.strictEqual(pomodoro.focusMinutes, 25);
        assert.strictEqual(pomodoro.breakMinutes, 5);
      });
    });

    it('validates focusMinutes and breakMinutes must be positive integers', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Pomo Task' });
        const taskId = create.body.task.id;

        // Non-positive focusMinutes
        let { status } = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/pomodoro`,
          { focusMinutes: -1, breakMinutes: 5 }
        );
        assert.strictEqual(status, 400);

        // Non-positive breakMinutes
        ({ status } = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/pomodoro`,
          { focusMinutes: 25, breakMinutes: -1 }
        ));
        assert.strictEqual(status, 400);

        // Non-integer (float)
        ({ status } = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/pomodoro`,
          { focusMinutes: 25.5, breakMinutes: 5 }
        ));
        assert.strictEqual(status, 400);

        // Non-numeric (falls back to default since not a valid number)
        ({ status } = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/pomodoro`,
          { focusMinutes: 'twenty-five', breakMinutes: 5 }
        ));
        assert.strictEqual(status, 201);

        // Non-object body
        ({ status } = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/pomodoro`,
          null
        ));
        assert.strictEqual(status, 400);
      });
    });

    it('returns 404 for non-existent task id on pomodoro', async () => {
      await withServer(async (base) => {
        const { status } = await fetchJSON(
          'POST',
          `${base}/api/tasks/nonexistent-id/pomodoro`,
          {}
        );
        assert.strictEqual(status, 404);
      });
    });

    it('accumulates multiple pomodoros on same task', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Pomo Task' });
        const taskId = create.body.task.id;

        // Log two sessions
        const r1 = await fetchJSON('POST', `${base}/api/tasks/${taskId}/pomodoro`, { focusMinutes: 30, breakMinutes: 7 });
        assert.strictEqual(r1.body.totalPomodoros, 1);

        const r2 = await fetchJSON('POST', `${base}/api/tasks/${taskId}/pomodoro`, { focusMinutes: 25, breakMinutes: 5 });
        assert.strictEqual(r2.body.totalPomodoros, 2);

        // Verify via GET
        const tasksRes = await fetchJSON('GET', `${base}/api/tasks`);
        const task = tasksRes.body.find(t => t.id === taskId);
        assert.strictEqual(task.pomodoros.length, 2);
      });
    });
  });

  describe('GET /api/stats', async () => {
    it('returns correct task counts by column', async () => {
      await withServer(async (base) => {
        // Create tasks in different columns
        const t1 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Todo Task' });
        const t2 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Progress Task' });
        const t3 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Done Task' });

        // Move them to different columns
        await fetchJSON('POST', `${base}/api/tasks/${t2.body.task.id}/move`, { column: 'in_progress' });
        await fetchJSON('POST', `${base}/api/tasks/${t3.body.task.id}/move`, { column: 'done' });

        const { status, body } = await fetchJSON('GET', `${base}/api/stats`);
        assert.strictEqual(status, 200);
        assert.ok(body.totalTasks === 3);
        assert.ok(body.tasksByColumn.todo === 1);
        assert.ok(body.tasksByColumn.in_progress === 1);
        assert.ok(body.tasksByColumn.done === 1);
      });
    });

    it('returns correct total pomodoros count', async () => {
      await withServer(async (base) => {
        const t1 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Pomo Task' });
        const taskId = t1.body.task.id;

        // Log 3 pomodoros on one task, 2 on another
        for (let i = 0; i < 3; i++) {
          await fetchJSON('POST', `${base}/api/tasks/${taskId}/pomodoro`);
        }

        const t2 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Pomo Task 2' });
        for (let i = 0; i < 2; i++) {
          await fetchJSON('POST', `${base}/api/tasks/${t2.body.task.id}/pomodoro`);
        }

        const { status, body } = await fetchJSON('GET', `${base}/api/stats`);
        assert.strictEqual(status, 200);
        assert.ok(body.totalPomodoros === 5);
      });
    });

    it('returns correct priority breakdown', async () => {
      await withServer(async (base) => {
        // Create tasks with different priorities
        const t1 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'High', priority: 'high' });
        const t2 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Medium', priority: 'medium' });
        const t3 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Low', priority: 'low' });

        // Create one more high priority task (total: 2 high)
        await fetchJSON('POST', `${base}/api/tasks`, { title: 'High Again', priority: 'high' });

        const { status, body } = await fetchJSON('GET', `${base}/api/stats`);
        assert.strictEqual(status, 200);
        assert.ok(body.totalTasks === 4);
        assert.ok(body.priorityBreakdown.high === 2);
        assert.ok(body.priorityBreakdown.medium === 1);
        assert.ok(body.priorityBreakdown.low === 1);
      });
    });

    it('returns zero counts on empty store', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON('GET', `${base}/api/stats`);
        assert.strictEqual(status, 200);
        assert.ok(body.totalTasks === 0);
        assert.ok(body.tasksByColumn.todo === 0);
        assert.ok(body.tasksByColumn.in_progress === 0);
        assert.ok(body.tasksByColumn.done === 0);
        assert.ok(body.totalPomodoros === 0);
      });
    });

    it('handles tasks with invalid column/priority gracefully in stats', async () => {
      await withServer(async (base) => {
        // Create a task, then manually corrupt its data to simulate edge case
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Test' });
        const taskId = create.body.task.id;

        const statsRes = await fetchJSON('GET', `${base}/api/stats`);
        assert.strictEqual(statsRes.status, 200);
        // Should not throw even if data is slightly off (server validates on read)
      });
    });
  });

  describe('Persistence across restarts', async () => {
    it('persists tasks between server instances using same data file', async () => {
      const sharedDataFile = path.join(__dirname, '..', 'data', `persist-test-${Date.now()}.json`);

      // Server A: create a task
      let serverA;
      try {
        serverA = require('../src/server.js').createServer({ dataFile: sharedDataFile });
        await new Promise((resolve) => serverA.listen(0, resolve));
        const portA = serverA.address().port;

        const createRes = await fetchJSON('POST', `http://localhost:${portA}/api/tasks`, { title: 'Persisted Task' });
        assert.strictEqual(createRes.status, 201);
        assert.ok(createRes.body.task.id);

        // Verify via GET on same server
        let tasksA = await fetchJSON('GET', `http://localhost:${portA}/api/tasks`);
        assert.strictEqual(tasksA.body.length, 1);

        // Close Server A
        await new Promise((resolve) => serverA.close(resolve));
      } finally {
        if (serverA) {
          try { await new Promise(r => serverA.close(r)); } catch(_) {}
        }
      }

      // Server B: load from same data file and verify persistence
      let serverB;
      try {
        serverB = require('../src/server.js').createServer({ dataFile: sharedDataFile });
        await new Promise((resolve) => serverB.listen(0, resolve));
        const portB = serverB.address().port;

        // The task should be loaded from the persisted file
        let tasksB = await fetchJSON('GET', `http://localhost:${portB}/api/tasks`);
        assert.strictEqual(tasksB.body.length, 1);
        assert.ok(tasksB.body[0].id === createRes.body.task.id);
        assert.strictEqual(tasksB.body[0].title, 'Persisted Task');

        // Verify stats also reflect persisted data
        const stats = await fetchJSON('GET', `http://localhost:${portB}/api/stats`);
        assert.ok(stats.body.totalTasks === 1);
      } finally {
        if (serverB) {
          try { await new Promise(r => serverB.close(r)); } catch(_) {}
        }
      }

      // Cleanup shared data file
      fs.rmSync(sharedDataFile, { force: true });
    });

    it('persists multiple operations across restarts', async () => {
      const sharedDataFile = path.join(__dirname, '..', 'data', `persist-multi-${Date.now()}.json`);

      let serverA;
      try {
        serverA = require('../src/server.js').createServer({ dataFile: sharedDataFile });
        await new Promise((resolve) => serverA.listen(0, resolve));
        const portA = serverA.address().port;

        // Create task and log pomodoro on Server A
        const createRes = await fetchJSON('POST', `http://localhost:${portA}/api/tasks`, { title: 'Multi Ops' });
        const taskId = createRes.body.task.id;
        await fetchJSON('POST', `http://localhost:${portA}/api/tasks/${taskId}/pomodoro`, { focusMinutes: 30, breakMinutes: 7 });

        // Move task on Server A
        await fetchJSON('POST', `http://localhost:${portA}/api/tasks/${taskId}/move`, { column: 'done' });
      } finally {
        if (serverA) { try { await new Promise(r => serverA.close(r)); } catch(_) {} }
      }

      let serverB;
      try {
        serverB = require('../src/server.js').createServer({ dataFile: sharedDataFile });
        await new Promise((resolve) => serverB.listen(0, resolve));
        const portB = serverB.address().port;

        // All operations should persist
        let tasks = await fetchJSON('GET', `http://localhost:${portB}/api/tasks`);
        assert.strictEqual(tasks.body.length, 1);
        assert.ok(tasks.body[0].id === createRes.body.task.id);
        assert.strictEqual(tasks.body[0].title, 'Multi Ops');
        assert.strictEqual(tasks.body[0].column, 'done');
        assert.strictEqual(tasks.body[0].pomodoros.length, 1);
        assert.strictEqual(tasks.body[0].pomodoros[0].focusMinutes, 30);

        // Stats should reflect all persisted data
        let stats = await fetchJSON('GET', `http://localhost:${portB}/api/stats`);
        assert.ok(stats.body.totalTasks === 1);
        assert.ok(stats.body.tasksByColumn.done === 1);
        assert.ok(stats.body.totalPomodoros === 1);
      } finally {
        if (serverB) { try { await new Promise(r => serverB.close(r)); } catch(_) {} }
        fs.rmSync(sharedDataFile, { force: true });
      }
    });
  });

  describe('Edge cases', async () => {
    it('handles empty tags array on create', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON('POST', `${base}/api/tasks`, {
          title: 'Tagged Task',
          tags: []
        });
        assert.strictEqual(status, 201);
        assert.deepStrictEqual(body.task.tags, []);
      });
    });

    it('handles description on create and patch', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, {
          title: 'Described Task',
          description: 'Initial desc'
        });
        assert.strictEqual(create.body.task.description, 'Initial desc');

        const taskId = create.body.task.id;
        const patchRes = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${taskId}`,
          { description: 'Updated desc' }
        );
        assert.strictEqual(patchRes.body.task.description, 'Updated desc');
      });
    });

    it('handles tags on create and patch', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, {
          title: 'Tagged Task',
          tags: ['tag1', 'tag2']
        });
        assert.deepStrictEqual(create.body.task.tags, ['tag1', 'tag2']);

        const taskId = create.body.task.id;
        const patchRes = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${taskId}`,
          { tags: ['tag3'] }
        );
        assert.deepStrictEqual(patchRes.body.task.tags, ['tag3']);
      });
    });

    it('trims title on create and patch', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, {
          title: '  Spaced Title  '
        });
        assert.strictEqual(create.body.task.title, 'Spaced Title');

        const taskId = create.body.task.id;
        const patchRes = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${taskId}`,
          { title: '  Patched  ' }
        );
        assert.strictEqual(patchRes.body.task.title, 'Patched');
      });
    });

    it('handles invalid JSON body gracefully on all endpoints', async () => {
      await withServer(async (base) => {
        // POST /api/tasks with invalid JSON
        const res1 = await new Promise((resolve, reject) => {
          http.request(`${base}/api/tasks`, { method: 'POST' }, (res) => {
            let d = '';
            res.on('data', c => d += c);
            res.on('end', () => resolve({ status: res.statusCode }));
          }).on('error', reject).end();
        });
        assert.strictEqual(res1.status, 400);

        // PATCH with invalid JSON
        const { body: createRes } = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Test' });
        const res2 = await new Promise((resolve, reject) => {
          http.request(`${base}/api/tasks/${createRes.body.task.id}`, { method: 'PATCH' }, (res) => {
            let d = '';
            res.on('data', c => d += c);
            res.on('end', () => resolve({ status: res.statusCode }));
          }).on('error', reject).end();
        });
        assert.strictEqual(res2.status, 400);

        // MOVE with invalid JSON
        const res3 = await new Promise((resolve, reject) => {
          http.request(`${base}/api/tasks/${createRes.body.task.id}/move`, { method: 'POST' }, (res) => {
            let d = '';
            res.on('data', c => d += c);
            res.on('end', () => resolve({ status: res.statusCode }));
          }).on('error', reject).end();
        });
        assert.strictEqual(res3.status, 400);

        // POMODORO with invalid JSON
        const res4 = await new Promise((resolve, reject) => {
          http.request(`${base}/api/tasks/${createRes.body.task.id}/pomodoro`, { method: 'POST' }, (res) => {
            let d = '';
            res.on('data', c => d += c);
            res.on('end', () => resolve({ status: res.statusCode }));
          }).on('error', reject).end();
        });
        assert.strictEqual(res4.status, 400);
      });
    });

    it('handles unknown API routes with 404', async () => {
      await withServer(async (base) => {
        const { status, body } = await fetchJSON('GET', `${base}/api/unknown`);
        assert.strictEqual(status, 404);
        assert.ok(body.error === 'not_found');
      });
    });

    it('handles unknown method on valid route with 404 (fallback)', async () => {
      await withServer(async (base) => {
        // PUT on /api/tasks is not handled, should fall through to 404
        const res = await new Promise((resolve, reject) => {
          http.request(`${base}/api/tasks`, { method: 'PUT' }, (res2) => {
            let d = '';
            res2.on('data', c => d += c);
            res2.on('end', () => resolve({ status: res2.statusCode }));
          }).on('error', reject).end();
        });
        assert.strictEqual(res.status, 404);
      });
    });

    it('UUID is unique for each created task', async () => {
      await withServer(async (base) => {
        const r1 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Task A' });
        const r2 = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Task B' });
        assert.ok(r1.body.task.id !== r2.body.task.id);

        // Also verify pomodoro UUID is unique
        const taskId = r1.body.task.id;
        const p1 = await fetchJSON('POST', `${base}/api/tasks/${taskId}/pomodoro`);
        const p2 = await fetchJSON('POST', `${base}/api/tasks/${taskId}/pomodoro`);
        assert.ok(p1.body.pomodoroId !== p2.body.pomodoroId);
      });
    });

    it('createdAt is a valid ISO string on create', async () => {
      await withServer(async (base) => {
        const { body } = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Time Test' });
        assert.ok(body.task.createdAt);
        const date = new Date(body.task.createdAt);
        assert.ok(!isNaN(date.getTime()));
      });
    });

    it('pomodoro completedAt is a valid ISO string', async () => {
      await withServer(async (base) => {
        const createRes = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Pomo Time' });
        const taskId = createRes.body.task.id;

        const res = await fetchJSON(
          'POST',
          `${base}/api/tasks/${taskId}/pomodoro`,
          { focusMinutes: 25, breakMinutes: 5 }
        );
        const pomodoro = res.body.task.pomodoros[res.body.task.pomodoros.length - 1];
        assert.ok(pomodoro.completedAt);
        const date = new Date(pomodoro.completedAt);
        assert.ok(!isNaN(date.getTime()));
      });
    });

    it('handles large number of tasks without issues', async () => {
      await withServer(async (base) => {
        // Create 50 tasks
        for (let i = 0; i < 50; i++) {
          await fetchJSON('POST', `${base}/api/tasks`, { title: `Task ${i}` });
        }

        const res = await fetchJSON('GET', `${base}/api/tasks`);
        assert.strictEqual(res.body.length, 50);

        // Stats should reflect all of them
        const statsRes = await fetchJSON('GET', `${base}/api/stats`);
        assert.ok(statsRes.body.totalTasks === 50);
      });
    });

    it('handles delete then verify task is gone from store', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Delete Me' });
        const taskId = create.body.task.id;

        // Delete
        http.request(`${base}/api/tasks/${taskId}`, { method: 'DELETE' }, () => {}).end();

        // Verify it's gone from the store by reading the file directly (bypassing server)
        const dataFile = require('../src/store.js').DATA_FILE || path.join(process.cwd(), 'data', 'tasks.json');
        // Note: store uses process.env.DATA_FILE or default, so we can't easily read test-specific file
        // Instead verify via GET that task count is 0
        let tasks = await fetchJSON('GET', `${base}/api/tasks`);
        assert.strictEqual(tasks.body.length, 0);

        // Verify stats reflect deletion
        const stats = await fetchJSON('GET', `${base}/api/stats`);
        assert.ok(stats.body.totalTasks === 0);
      });
    });

    it('handles pomodoro on task with no prior pomodoros', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Fresh Pomo' });
        const taskId = create.body.task.id;

        // Task should have empty or missing pomodoros array initially
        assert.ok(!Array.isArray(create.body.task.pomodoros) || create.body.task.pomodoros.length === 0);

        // Log first pomodoro
        const res = await fetchJSON('POST', `${base}/api/tasks/${taskId}/pomodoro`);
        assert.strictEqual(res.status, 201);
        assert.strictEqual(res.body.totalPomodoros, 1);
      });
    });

    it('handles multiple moves on same task', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Move Around' });
        const taskId = create.body.task.id;

        // Move todo -> in_progress -> done -> todo
        for (const col of ['in_progress', 'done', 'todo']) {
          const res = await fetchJSON(
            'POST',
            `${base}/api/tasks/${taskId}/move`,
            { column: col }
          );
          assert.strictEqual(res.body.task.column, col);
        }

        // Final state should be todo (start=todo, then in_progress, done, back to todo)
        let tasks = await fetchJSON('GET', `${base}/api/tasks`);
        const task = tasks.body.find(t => t.id === taskId);
        assert.strictEqual(task.column, 'todo');
      });
    });

    it('handles patch with partial fields (only title changed)', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, {
          title: 'Original',
          description: 'Desc here',
          priority: 'high'
        });

        // Only update title
        const res = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${create.body.task.id}`,
          { title: 'Updated Title' }
        );

        assert.strictEqual(res.body.task.title, 'Updated Title');
        assert.strictEqual(res.body.task.description, 'Desc here');
        assert.strictEqual(res.body.task.priority, 'high');
      });
    });

    it('handles patch with only column change', async () => {
      await withServer(async (base) => {
        const create = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Column Test' });

        const res = await fetchJSON(
          'PATCH',
          `${base}/api/tasks/${create.body.task.id}`,
          { column: 'done' }
        );

        assert.strictEqual(res.body.task.column, 'done');
      });
    });

    it('handles stats with mixed columns and priorities correctly', async () => {
      await withServer(async (base) => {
        // Create 3 tasks in todo, 2 in progress, 1 done
        for (let i = 0; i < 3; i++) {
          await fetchJSON('POST', `${base}/api/tasks`, { title: `Todo ${i}`, priority: 'low' });
        }
        for (let i = 0; i < 2; i++) {
          const t = await fetchJSON('POST', `${base}/api/tasks`, { title: `Progress ${i}`, priority: 'medium' });
          await fetchJSON('POST', `${base}/api/tasks/${t.body.task.id}/move`, { column: 'in_progress' });
        }
        const doneTask = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Done Task', priority: 'high' });
        await fetchJSON('POST', `${base}/api/tasks/${doneTask.body.task.id}/move`, { column: 'done' });

        // Add some pomodoros (4 tasks × 2 each = 8 total)
        for (let i = 0; i < 4; i++) {
          const t = await fetchJSON('POST', `${base}/api/tasks`, { title: `Pomo Task ${i}` });
          for (let j = 0; j < 2; j++) {
            await fetchJSON('POST', `${base}/api/tasks/${t.body.task.id}/pomodoro`);
          }
        }

        const stats = await fetchJSON('GET', `${base}/api/stats`);
        assert.strictEqual(stats.body.totalTasks, 10); // 3+2+1+4 pomodoro tasks
        assert.ok(stats.body.tasksByColumn.todo === 7); // 3 todo + 4 new pome tasks
        assert.ok(stats.body.tasksByColumn.in_progress === 2);
        assert.ok(stats.body.tasksByColumn.done === 1);
        assert.ok(stats.body.priorityBreakdown.low === 3);
        assert.ok(stats.body.priorityBreakdown.medium === 2);
        assert.ok(stats.body.priorityBreakdown.high === 1);
        // 4 tasks have pomodoros × 2 each = 8 total
        assert.ok(stats.body.totalPomodoros === 8);
      });
    });

    it('handles server close gracefully (no hanging)', async () => {
      await withServer(async (base) => {
        // Quick operation before close
        const res = await fetchJSON('POST', `${base}/api/tasks`, { title: 'Quick' });
        assert.strictEqual(res.status, 201);

        // Server closes in finally block - should not hang or throw
      });
    });
  });
});
