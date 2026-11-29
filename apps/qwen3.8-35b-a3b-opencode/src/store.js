import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const VALID_STATUSES = ["todo", "in_progress", "done"];
const VALID_PRIORITIES = ["low", "medium", "high"];
const DEFAULT_DATA_FILE = path.join(process.cwd(), "data", "tasks.json");

function ensureDir(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readTasks(dataFile) {
  try {
    const raw = fs.readFileSync(dataFile, "utf-8");
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === "ENOENT") {
      ensureDir(dataFile);
      fs.writeFileSync(dataFile, JSON.stringify([]), "utf-8");
      return [];
    }
    throw err;
  }
}

function writeTasks(dataFile, tasks) {
  const tmp = dataFile + ".tmp." + crypto.randomUUID();
  try {
    ensureDir(dataFile);
    fs.writeFileSync(tmp, JSON.stringify(tasks, null, 2), "utf-8");
    fs.renameSync(tmp, dataFile);
  } catch (err) {
    // Clean up temp file on failure
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

export function createStore({ dataFile = DEFAULT_DATA_FILE }) {
  return {
    getTasks() {
      const tasks = readTasks(dataFile);
      return structuredClone(tasks);
    },

    createTask(taskData) {
      const now = new Date().toISOString();
      const task = {
        id: crypto.randomUUID(),
        title: "",
        description: "",
        status: "todo",
        priority: "medium",
        tags: [],
        pomodoros: 0,
        createdAt: now,
        updatedAt: now,
        ...structuredClone(taskData),
      };

      // Validate required fields from input
      if (task.title === undefined || task.title === null) {
        throw new Error("title is required");
      }
      if (typeof task.title !== "string" || task.title.trim() === "") {
        throw new Error("title must be a non-empty string");
      }
      if (!VALID_PRIORITIES.includes(task.priority)) {
        throw new Error(`priority must be one of: ${VALID_PRIORITIES.join(", ")}`);
      }

      const tasks = readTasks(dataFile);
      task.updatedAt = new Date().toISOString();
      tasks.push(task);
      writeTasks(dataFile, tasks);
      return structuredClone(task);
    },

    updateTask(id, updates) {
      const tasks = readTasks(dataFile);
      const idx = tasks.findIndex((t) => t.id === id);
      if (idx === -1) return null;

      // Validate fields being updated
      if (updates.title !== undefined) {
        if (typeof updates.title !== "string" || updates.title.trim() === "") {
          throw new Error("title must be a non-empty string");
        }
      }
      if (updates.priority !== undefined && !VALID_PRIORITIES.includes(updates.priority)) {
        throw new Error(`priority must be one of: ${VALID_PRIORITIES.join(", ")}`);
      }
      if (updates.status !== undefined && !VALID_STATUSES.includes(updates.status)) {
        throw new Error(`status must be one of: ${VALID_STATUSES.join(", ")}`);
      }

      const task = structuredClone(tasks[idx]);
      Object.assign(task, updates);
      task.updatedAt = new Date().toISOString();
      tasks[idx] = task;
      writeTasks(dataFile, tasks);
      return task;
    },

    deleteTask(id) {
      const tasks = readTasks(dataFile);
      const idx = tasks.findIndex((t) => t.id === id);
      if (idx === -1) return null;

      const [deleted] = tasks.splice(idx, 1);
      writeTasks(dataFile, tasks);
      return structuredClone(deleted);
    },
  };
}
