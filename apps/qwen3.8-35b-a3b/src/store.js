const fs = require('fs');
const path = require('path');

const DEFAULT_DATA_FILE = './data/tasks.json';
const VALID_STATUSES = ['todo', 'in_progress', 'done'];
const VALID_PRIORITIES = ['low', 'medium', 'high'];

function getDataFile() {
  return process.env.DATA_FILE || DEFAULT_DATA_FILE;
}

function ensureDir(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function loadTasks() {
  const dataFile = getDataFile();
  try {
    const raw = fs.readFileSync(dataFile, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT') {
      ensureDir(dataFile);
      fs.writeFileSync(dataFile, '[]', 'utf-8');
      return [];
    }
    throw err;
  }
}

function saveTasks(tasks) {
  const dataFile = getDataFile();
  ensureDir(dataFile);
  const tmpPath = dataFile + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(tasks, null, 2), 'utf-8');
  fs.renameSync(tmpPath, dataFile);
}

function createTask(data) {
  if (!data || !data.title || typeof data.title !== 'string' || data.title.trim() === '') {
    throw new Error('title is required and must be a non-empty string');
  }
  const priority = (data.priority && VALID_PRIORITIES.includes(data.priority))
    ? data.priority
    : 'medium';

  const status = (VALID_STATUSES.includes(data.status))
    ? data.status
    : 'todo';

  const now = new Date().toISOString();
  const task = {
    id: crypto.randomUUID(),
    title: data.title.trim(),
    description: data.description || '',
    priority,
    tags: Array.isArray(data.tags) ? data.tags.filter(t => typeof t === 'string') : [],
    status,
    pomodoros: 0,
    createdAt: now,
    updatedAt: now,
  };

  const tasks = loadTasks();
  tasks.push(task);
  saveTasks(tasks);
  return task;
}

function updateTask(id, patch) {
  if (!id || typeof id !== 'string') {
    throw new Error('id is required');
  }

  const allowedFields = ['title', 'description', 'priority', 'tags', 'status'];
  for (const key of Object.keys(patch)) {
    if (!allowedFields.includes(key)) {
      throw new Error(`unknown field: ${key}`);
    }
  }

  if (patch.title !== undefined) {
    if (typeof patch.title !== 'string' || patch.title.trim() === '') {
      throw new Error('title must be a non-empty string');
    }
  }

  if (patch.priority !== undefined && !VALID_PRIORITIES.includes(patch.priority)) {
    throw new Error(`priority must be one of: ${VALID_PRIORITIES.join(', ')}`);
  }

  if (patch.status !== undefined && !VALID_STATUSES.includes(patch.status)) {
    throw new Error(`status must be one of: ${VALID_STATUSES.join(', ')}`);
  }

  const tasks = loadTasks();
  const idx = tasks.findIndex(t => t.id === id);
  if (idx === -1) {
    return null;
  }

  const task = { ...tasks[idx] };
  for (const key of allowedFields) {
    if (patch[key] !== undefined) {
      if (key === 'tags') {
        task.tags = Array.isArray(patch.tags) ? patch.tags.filter(t => typeof t === 'string') : [];
      } else {
        task[key] = patch[key];
      }
    }
  }

  task.updatedAt = new Date().toISOString();
  tasks[idx] = task;
  saveTasks(tasks);
  return task;
}

function deleteTask(id) {
  const tasks = loadTasks();
  const idx = tasks.findIndex(t => t.id === id);
  if (idx === -1) {
    return null;
  }
  tasks.splice(idx, 1);
  saveTasks(tasks);
  return true;
}

function addPomodoro(id) {
  const tasks = loadTasks();
  const idx = tasks.findIndex(t => t.id === id);
  if (idx === -1) {
    throw new Error(`task not found: ${id}`);
  }

  const task = { ...tasks[idx] };
  task.pomodoros += 1;
  task.updatedAt = new Date().toISOString();
  tasks[idx] = task;
  saveTasks(tasks);
  return task;
}

module.exports = { loadTasks, saveTasks, createTask, updateTask, deleteTask, addPomodoro };
