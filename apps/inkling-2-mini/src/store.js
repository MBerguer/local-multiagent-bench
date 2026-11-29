'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VALID_PRIORITIES = ['low', 'medium', 'high'];
const VALID_STATUSES = ['todo', 'in_progress', 'done'];

function createStore({ dataFile } = {}) {
  if (!dataFile) throw new Error('createStore: dataFile is required');

  const dir = path.dirname(dataFile);

  function load() {
    try {
      const raw = fs.readFileSync(dataFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed;
    } catch (err) {
      if (err.code === 'ENOENT' || err instanceof SyntaxError) return [];
      throw err;
    }
  }

  function save(tasks) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${path.basename(dataFile)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(tasks, null, 2), 'utf8');
    fs.renameSync(tmp, dataFile);
  }

  function list() {
    const tasks = load();
    return tasks.slice().sort((a, b) => {
      const at = Date.parse(a.createdAt || '') || 0;
      const bt = Date.parse(b.createdAt || '') || 0;
      if (at === bt) return String(a.id || '') < String(b.id || '') ? -1 : 1;
      return at - bt;
    });
  }

  function create({ title, description = '', priority = 'medium', tags = [] } = {}) {
    const tasks = load();
    const now = new Date().toISOString();
    const task = {
      id: crypto.randomUUID(),
      title,
      description,
      priority,
      status: 'todo',
      tags: Array.isArray(tags) ? tags : [],
      pomodoros: 0,
      createdAt: now,
      updatedAt: now,
    };
    tasks.push(task);
    save(tasks);
    return task;
  }

  function update(id, patch) {
    const tasks = load();
    const idx = tasks.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const updated = { ...tasks[idx], ...patch, id: tasks[idx].id, updatedAt: new Date().toISOString() };
    tasks[idx] = updated;
    save(tasks);
    return updated;
  }

  function remove(id) {
    const tasks = load();
    const idx = tasks.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    tasks.splice(idx, 1);
    save(tasks);
    return true;
  }

  return { load, save, list, create, update, remove };
}

module.exports = { createStore, VALID_PRIORITIES, VALID_STATUSES };
