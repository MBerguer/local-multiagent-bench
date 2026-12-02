const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const PRIORITIES = ['low', 'medium', 'high'];
const COLUMNS = ['todo', 'in_progress', 'done'];

const DEFAULT_DATA_FILE = path.resolve(process.cwd(), 'data', 'tasks.json');
const TASK_TITLE_MAX = 120;
const TASK_DESCRIPTION_MAX = 2000;
const TASK_TAG_MAX = 30;

function resolveDataFile(dataFile) {
  if (!dataFile) return DEFAULT_DATA_FILE;
  return path.resolve(dataFile);
}

function isValidPriority(priority) {
  return typeof priority === 'string' && PRIORITIES.includes(priority);
}

function isValidColumn(column) {
  return typeof column === 'string' && COLUMNS.includes(column);
}

function validateTitle(title) {
  if (typeof title !== 'string') return 'Title must be a string';
  const trimmed = title.trim();
  if (trimmed.length < 1 || trimmed.length > TASK_TITLE_MAX) {
    return `Title must be between 1 and ${TASK_TITLE_MAX} characters`;
  }
  return null;
}

function validateDescription(description) {
  if (typeof description !== 'string') return 'Description must be a string';
  if (description.trim().length > TASK_DESCRIPTION_MAX) {
    return `Description must be at most ${TASK_DESCRIPTION_MAX} characters`;
  }
  return null;
}

function validateTags(tags) {
  if (tags === undefined) return { error: null, value: [] };
  if (!Array.isArray(tags)) return { error: 'Tags must be an array of strings', value: null };
  const seen = new Set();
  const result = [];
  for (const tag of tags) {
    if (typeof tag !== 'string') return { error: 'Tags must be an array of strings', value: null };
    const trimmed = tag.trim();
    if (trimmed.length < 1 || trimmed.length > TASK_TAG_MAX) {
      return { error: `Tags must be between 1 and ${TASK_TAG_MAX} characters`, value: null };
    }
    if (seen.has(trimmed)) return { error: `Duplicate tag: ${trimmed}`, value: null };
    seen.add(trimmed);
    result.push(trimmed);
  }
  return { error: null, value: result };
}

function createTask({ title, description, priority, tags }) {
  const now = new Date().toISOString();
  const task = {
    id: crypto.randomUUID(),
    title: title.trim(),
    description: (description ?? '').trim(),
    priority: priority ?? 'low',
    tags: tags ?? [],
    column: 'todo',
    createdAt: now,
    updatedAt: now,
    pomodoroCount: 0,
    lastPomodoroAt: null,
  };
  return task;
}

function applyPatch(task, patch) {
  const next = { ...task };
  if (patch.title !== undefined) {
    const error = validateTitle(patch.title);
    if (error) return { error };
    next.title = patch.title.trim();
  }
  if (patch.description !== undefined) {
    const error = validateDescription(patch.description);
    if (error) return { error };
    next.description = patch.description.trim();
  }
  if (patch.priority !== undefined) {
    if (!isValidPriority(patch.priority)) {
      return { error: 'Priority must be one of low, medium, high' };
    }
    next.priority = patch.priority;
  }
  if (patch.tags !== undefined) {
    const tagResult = validateTags(patch.tags);
    if (tagResult.error) return { error: tagResult.error };
    next.tags = tagResult.value;
  }
  next.updatedAt = new Date().toISOString();
  return { task: next };
}

async function loadTasks(dataFile) {
  const file = resolveDataFile(dataFile);
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t) => t && typeof t.id === 'string');
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    return [];
  }
}

async function saveTasks(tasks, dataFile) {
  const file = resolveDataFile(dataFile);
  const directory = path.dirname(file);
  await fs.mkdir(directory, { recursive: true });
  const tempFile = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  await fs.writeFile(tempFile, JSON.stringify(tasks, null, 2));
  await fs.rename(tempFile, file);
}

function sortByCreatedAt(tasks) {
  return [...tasks].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
}

async function listTasks(dataFile) {
  const tasks = await loadTasks(dataFile);
  return sortByCreatedAt(tasks);
}

async function getTaskById(tasks, id) {
  const task = tasks.find((t) => t.id === id);
  if (!task) return null;
  return task;
}

async function createTaskIn(tasks, dataFile, input) {
  const task = createTask(input);
  tasks.push(task);
  await saveTasks(tasks, dataFile);
  return task;
}

async function updateTaskById(tasks, dataFile, id, patch) {
  const task = await getTaskById(tasks, id);
  if (!task) return null;
  const result = applyPatch(task, patch);
  if (result.error) return { error: result.error };
  Object.assign(task, result.task);
  task.updatedAt = new Date().toISOString();
  await saveTasks(tasks, dataFile);
  return task;
}

async function deleteTaskById(tasks, dataFile, id) {
  const task = await getTaskById(tasks, id);
  if (!task) return null;
  const remaining = tasks.filter((t) => t.id !== id);
  await saveTasks(remaining, dataFile);
  return task;
}

async function moveTaskById(tasks, dataFile, id, column) {
  const task = await getTaskById(tasks, id);
  if (!task) return null;
  if (!isValidColumn(column)) return { error: 'Column must be one of todo, in_progress, done' };
  task.column = column;
  task.updatedAt = new Date().toISOString();
  await saveTasks(tasks, dataFile);
  return task;
}

async function incrementPomodoro(tasks, dataFile, id) {
  const task = await getTaskById(tasks, id);
  if (!task) return null;
  task.pomodoroCount = (task.pomodoroCount ?? 0) + 1;
  task.lastPomodoroAt = new Date().toISOString();
  task.updatedAt = new Date().toISOString();
  await saveTasks(tasks, dataFile);
  return task;
}

function computeStats(tasks) {
  const total = tasks.length;
  const done = tasks.filter((t) => t.column === 'done').length;
  const totalPomodoros = tasks.reduce((sum, t) => sum + (t.pomodoroCount ?? 0), 0);
  const active = tasks.filter((t) => t.column !== 'done').length;
  return { total, done, totalPomodoros, active };
}

module.exports = {
  PRIORITIES,
  COLUMNS,
  DEFAULT_DATA_FILE,
  TASK_TITLE_MAX,
  TASK_DESCRIPTION_MAX,
  TASK_TAG_MAX,
  resolveDataFile,
  isValidPriority,
  isValidColumn,
  validateTitle,
  validateDescription,
  validateTags,
  createTask,
  applyPatch,
  loadTasks,
  saveTasks,
  sortByCreatedAt,
  listTasks,
  getTaskById,
  createTaskIn,
  updateTaskById,
  deleteTaskById,
  moveTaskById,
  incrementPomodoro,
  computeStats,
};
