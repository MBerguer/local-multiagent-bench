const fs = require('fs');
const path = require('path');

const DEFAULT_DATA_FILE = path.join(process.cwd(), 'data', 'tasks.json');

/**
 * Read tasks from the JSON data file.
 * @param {string} [file] - Optional explicit file path; falls back to DATA_FILE env var or default.
 * @returns {Array} Array of task objects
 */
function read(file) {
  const filePath = file || process.env.DATA_FILE || DEFAULT_DATA_FILE;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(content);
    if (!Array.isArray(parsed)) {
      write([], filePath);
      return [];
    }
    return parsed;
  } catch (err) {
    // File missing or invalid JSON — create with [] and return it
    write([], filePath);
    return [];
  }
}

/**
 * Write tasks to the JSON data file synchronously.
 * @param {Array} tasksArray - Array of task objects to persist
 * @param {string} [file] - Optional explicit file path; falls back to DATA_FILE env var or default.
 */
function write(tasksArray, file) {
  const filePath = file || process.env.DATA_FILE || DEFAULT_DATA_FILE;
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(tasksArray, null, 2), 'utf8');
}

module.exports = { read, write };
