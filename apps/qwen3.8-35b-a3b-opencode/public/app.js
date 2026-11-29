/**
 * FocusBoard — Kanban & Pomodoro Studio (vanilla JS SPA)
 * All API calls target localhost:3456 by default.
 */

// ===== Configuration =====
const API_BASE = 'http://localhost:3456';
const FOCUS_DURATION = 25 * 60; // 25 minutes in seconds
const BREAK_DURATION = 5 * 60;   // 5 minutes in seconds

// ===== State =====
const state = {
  tasks: [],          // all tasks from API
  activeTaskId: null, // currently selected task for Pomodoro
  searchQuery: '',    // live search text
  filterPriority: '', // '' | 'high' | 'medium' | 'low'
  filterTag: '',      // '' | tag name
  editingTaskId: null,// id of task being edited in modal (null = new)
};

// ===== Pomodoro State =====
const pomo = {
  intervalId: null,
  timeLeft: FOCUS_DURATION,
  isRunning: false,
  mode: 'focus', // 'focus' | 'break'
  cycleCount: 1,
};

// ===== DOM References =====
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const dom = {
  board: $('#board'),
  lists: {
    todo: $('#listTodo'),
    inProgress: $('#listInProgress'),
    done: $('#listDone'),
  },
  counts: {
    todo: $('#countTodo'),
    inProgress: $('#countInProgress'),
    done: $('#countDone'),
  },
  stats: {
    total: $('#statTotal'),
    done: $('#statDone'),
    pomodoros: $('#statPomodoros'),
  },
  searchInput: $('#searchInput'),
  modalOverlay: $('#modalOverlay'),
  taskForm: $('#taskForm'),
  taskIdField: $('#taskId'),
  taskTitle: $('#taskTitle'),
  taskDesc: $('#taskDesc'),
  taskPriority: $('#taskPriority'),
  taskTags: $('#taskTags'),
  btnDeleteTask: $('#btnDeleteTask'),
  timerDisplay: $('#timerDisplay'),
  activeTaskLabel: $('#activeTaskLabel'),
  cycleInfo: $('#cycleInfo'),
  loadingOverlay: $('#loadingOverlay'),
};

// ===== Utility =====
function showLoading() { dom.loadingOverlay.hidden = false; }
function hideLoading() { dom.loadingOverlay.hidden = true; }

async function api(path, options = {}) {
  const url = `${API_BASE}${path}`;
  try {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...options.headers },
      ...options,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return res.json();
  } catch (err) {
    console.error('API error:', path, err.message);
    return null;
  }
}

function generateUUID() {
  // RFC-4122 v4 UUID format
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

function formatTime(seconds) {
  const m = String(Math.floor(seconds / 60)).padStart(2, '0');
  const s = String(seconds % 60).padStart(2, '0');
  return `${m}:${s}`;
}

// ===== Rendering =====
function getFilteredTasks() {
  let tasks = [...state.tasks];

  // Priority filter
  if (state.filterPriority) {
    tasks = tasks.filter(t => t.priority === state.filterPriority);
  }

  // Tag filter
  if (state.filterTag) {
    tasks = tasks.filter(t => t.tags && t.tags.includes(state.filterTag));
  }

  // Search filter (title + tags)
  const q = state.searchQuery.toLowerCase().trim();
  if (q) {
    tasks = tasks.filter(t => {
      const titleMatch = t.title.toLowerCase().includes(q);
      const tagMatch = t.tags && t.tags.some(tag => tag.toLowerCase().includes(q));
      return titleMatch || tagMatch;
    });
  }

  return tasks;
}

function renderBoard() {
  const filtered = getFilteredTasks();

  // Clear all lists
  Object.values(dom.lists).forEach(list => list.innerHTML = '');

  // Distribute tasks into columns
  filtered.forEach(task => {
    const card = createCardElement(task);
    dom.lists[task.status].appendChild(card);
  });

  // Update counts
  ['todo', 'inProgress', 'done'].forEach(status => {
    const count = state.tasks.filter(t => t.status === status).length;
    dom.counts[status].textContent = count;
  });

  // Update stats
  updateStats();
}

function createCardElement(task) {
  const card = document.createElement('div');
  card.className = 'task-card';
  card.draggable = true;
  card.dataset.id = task.id;

  if (state.activeTaskId === task.id) {
    card.classList.add('selected');
  }

  // Priority dot
  const priorityDot = document.createElement('div');
  priorityDot.className = `priority-dot ${task.priority}`;

  // Title
  const titleEl = document.createElement('div');
  titleEl.className = 'card-title';
  titleEl.textContent = task.title;

  // Description (truncated)
  if (task.description && task.description.length > 100) {
    const descEl = document.createElement('div');
    descEl.className = 'card-desc';
    descEl.textContent = task.description.substring(0, 100) + '…';
    card.appendChild(descEl);
  }

  // Tags
  if (task.tags && task.tags.length > 0) {
    const tagsContainer = document.createElement('div');
    tagsContainer.className = 'task-tags';
    task.tags.forEach(tag => {
      const pill = document.createElement('span');
      pill.className = 'tag-pill';
      pill.textContent = tag;
      tagsContainer.appendChild(pill);
    });
    card.appendChild(tagsContainer);
  }

  // Footer with pomodoro count and timestamp
  const footer = document.createElement('div');
  footer.className = 'card-footer';
  const pomoCount = task.pomodoroCount || 0;
  footer.innerHTML = `
    <span class="pomo-count">🍅 ${pomoCount}</span>
    <span>${task.updatedAt ? new Date(task.updatedAt).toLocaleDateString() : ''}</span>
  `;

  card.appendChild(titleEl);
  card.appendChild(priorityDot);
  card.appendChild(footer);

  // Click to select task for Pomodoro
  card.addEventListener('click', () => {
    state.activeTaskId = task.id;
    renderBoard();
    updateActiveTaskLabel();
  });

  // Drag events
  card.addEventListener('dragstart', handleDragStart);
  card.addEventListener('dragend', handleDragEnd);

  return card;
}

function updateStats() {
  dom.stats.total.textContent = state.tasks.length;
  dom.stats.done.textContent = state.tasks.filter(t => t.status === 'done').length;

  // Total pomodoros across all tasks
  const totalPomos = state.tasks.reduce((sum, t) => sum + (t.pomodoroCount || 0), 0);
  dom.stats.pomodoros.textContent = totalPomos;
}

function updateActiveTaskLabel() {
  if (!state.activeTaskId) {
    dom.activeTaskLabel.textContent = 'No active task selected';
    return;
  }
  const task = state.tasks.find(t => t.id === state.activeTaskId);
  if (task) {
    dom.activeTaskLabel.textContent = `📌 ${task.title}`;
  } else {
    dom.activeTaskLabel.textContent = 'No active task selected';
  }
}

// ===== Modal CRUD =====
function openModal(task = null) {
  state.editingTaskId = task ? task.id : null;

  if (task) {
    $('#modalTitle').textContent = 'Edit Task';
    dom.taskIdField.value = task.id;
    dom.taskTitle.value = task.title;
    dom.taskDesc.value = task.description || '';
    dom.taskPriority.value = task.priority;
    dom.taskTags.value = (task.tags || []).join(', ');
    dom.btnDeleteTask.hidden = false;
  } else {
    $('#modalTitle').textContent = 'New Task';
    dom.taskIdField.value = '';
    dom.taskTitle.value = '';
    dom.taskDesc.value = '';
    dom.taskPriority.value = 'medium';
    dom.taskTags.value = '';
    dom.btnDeleteTask.hidden = true;
  }

  dom.modalOverlay.hidden = false;
}

function closeModal() {
  state.editingTaskId = null;
  dom.modalOverlay.hidden = true;
}

async function saveTask(e) {
  e.preventDefault();

  const id = dom.taskIdField.value.trim();
  const title = dom.taskTitle.value.trim();
  const description = dom.taskDesc.value.trim();
  const priority = dom.taskPriority.value;
  const tagsRaw = dom.taskTags.value.trim();
  const tags = tagsRaw ? tagsRaw.split(',').map(t => t.trim()).filter(Boolean) : [];

  if (!title) return; // HTML5 required handles this, but be safe

  showLoading();

  let task;
  if (id) {
    // Update existing
    task = await api(`/api/tasks/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ title, description, priority, tags }),
    });
  } else {
    // Create new
    const newId = generateUUID();
    task = await api('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ id: newId, title, description, priority, tags, status: 'todo' }),
    });
  }

  hideLoading();

  if (task) {
    // Refresh full task list from server to get all fields
    await loadTasks();
    closeModal();
    renderBoard();
  } else {
    alert('Failed to save task. Check that the API is running on localhost:3456.');
  }
}

async function deleteTask(id) {
  if (!confirm('Delete this task?')) return;

  showLoading();
  const result = await api(`/api/tasks/${id}`, { method: 'DELETE' });
  hideLoading();

  if (result !== null) {
    if (state.activeTaskId === id) state.activeTaskId = null;
    await loadTasks();
    renderBoard();
  }
}

// ===== Pomodoro Timer =====
function startTimer() {
  pomo.isRunning = true;
  $('#btnStartPause').textContent = 'Pause';

  pomo.intervalId = setInterval(() => {
    pomo.timeLeft--;

    if (pomo.timeLeft <= 0) {
      completePomodoro();
      return;
    }

    dom.timerDisplay.textContent = formatTime(pomo.timeLeft);
  }, 1000);
}

function pauseTimer() {
  pomo.isRunning = false;
  $('#btnStartPause').textContent = 'Resume';
  clearInterval(pomo.intervalId);
}

function resetTimer() {
  pauseTimer();
  pomo.mode = 'focus';
  pomo.timeLeft = FOCUS_DURATION;
  dom.timerDisplay.textContent = formatTime(FOCUS_DURATION);
  $('#btnStartPause').textContent = 'Start';
  updateCycleInfo();
}

async function completePomodoro() {
  pauseTimer();

  // Log pomodoro to API if a task is active
  if (state.activeTaskId) {
    await api(`/api/tasks/${state.activeTaskId}/pomodoro`, { method: 'POST' });
    // Refresh tasks to get updated count
    await loadTasks();
    renderBoard();
  }

  // Switch mode
  if (pomo.mode === 'focus') {
    pomo.mode = 'break';
    pomo.timeLeft = BREAK_DURATION;
    pomo.cycleCount++;
  } else {
    pomo.mode = 'focus';
    pomo.timeLeft = FOCUS_DURATION;
  }

  dom.timerDisplay.textContent = formatTime(pomo.timeLeft);
  updateCycleInfo();
}

function updateCycleInfo() {
  const modeLabel = pomo.mode === 'focus' ? 'Focus mode' : 'Break mode';
  dom.cycleInfo.textContent = `Cycle: ${pomo.cycleCount} / ${modeLabel}`;
}

// ===== Drag and Drop =====
let draggedTaskId = null;

function handleDragStart(e) {
  draggedTaskId = e.currentTarget.dataset.id;
  e.currentTarget.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', draggedTaskId);
}

function handleDragEnd(e) {
  e.currentTarget.classList.remove('dragging');
  // Remove drag-over from all columns
  $$('.task-list').forEach(list => list.classList.remove('drag-over'));
  draggedTaskId = null;
}

// Set up drop zones on each column's task-list
function setupDropZones() {
  const lists = [dom.lists.todo, dom.lists.inProgress, dom.lists.done];

  lists.forEach(list => {
    list.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      list.classList.add('drag-over');
    });

    list.addEventListener('dragleave', () => {
      list.classList.remove('drag-over');
    });

    list.addEventListener('drop', async (e) => {
      e.preventDefault();
      list.classList.remove('drag-over');

      const taskId = e.dataTransfer.getData('text/plain');
      if (!taskId) return;

      // Determine target status from the column
      const column = list.closest('.column');
      const newStatus = column.dataset.status;

      showLoading();
      const result = await api(`/api/tasks/${taskId}`, {
        method: 'PUT',
        body: JSON.stringify({ status: newStatus }),
      });
      hideLoading();

      if (result !== null) {
        await loadTasks();
        renderBoard();
      }
    });
  });
}

// ===== Data Loading =====
async function loadTasks() {
  showLoading();
  const tasks = await api('/api/tasks');
  hideLoading();

  if (tasks) {
    state.tasks = Array.isArray(tasks) ? tasks : [];
  } else {
    // Fallback: use empty list and notify user
    console.warn('Could not load tasks from API. Ensure the server is running on localhost:3456.');
  }
}

// ===== Keyboard Shortcuts =====
function setupKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    // Ignore if typing in an input/textarea/select
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    switch (e.key.toLowerCase()) {
      case 'n':
        e.preventDefault();
        openModal();
        break;
      case '/':
        e.preventDefault();
        dom.searchInput.focus();
        break;
      case 'escape':
        if (!dom.modalOverlay.hidden) {
          closeModal();
        } else if (pomo.isRunning) {
          pauseTimer();
          pomo.timeLeft = pomo.mode === 'focus' ? FOCUS_DURATION : BREAK_DURATION;
          dom.timerDisplay.textContent = formatTime(pomo.timeLeft);
          $('#btnStartPause').textContent = 'Start';
        }
        break;
    }
  });
}

// ===== Event Bindings =====
function bindEvents() {
  // New task button
  $('#btnNewTask').addEventListener('click', () => openModal());

  // Form submit (create or update)
  dom.taskForm.addEventListener('submit', saveTask);

  // Delete button in modal
  dom.btnDeleteTask.addEventListener('click', () => {
    if (state.editingTaskId) deleteTask(state.editingTaskId);
  });

  // Cancel / close modal
  $('#btnCancelModal').addEventListener('click', closeModal);
  dom.modalOverlay.addEventListener('click', (e) => {
    if (e.target === dom.modalOverlay) closeModal();
  });

  // Timer controls
  $('#btnStartPause').addEventListener('click', () => {
    if (pomo.isRunning) pauseTimer(); else startTimer();
  });
  $('#btnReset').addEventListener('click', resetTimer);

  // Search input
  dom.searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderBoard();
  });

  // Filter buttons (priority + tag)
  $$('.filter-group button').forEach(btn => {
    btn.addEventListener('click', () => {
      const filterType = btn.dataset.filter; // 'priority' or 'tag'
      const value = btn.dataset.value;       // '' | priority | tag

      // Toggle: if clicking the same active value, deselect (set to '')
      if (btn.classList.contains('active') && value) {
        btn.classList.remove('active');
        state[filterType === 'priority' ? 'filterPriority' : 'filterTag'] = '';
      } else {
        // Deactivate siblings in same group
        btn.parentElement.querySelectorAll(`button[data-filter="${filterType}"]`).forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state[filterType === 'priority' ? 'filterPriority' : 'filterTag'] = value;
      }

      renderBoard();
    });
  });

  // Setup drag-and-drop zones
  setupDropZones();

  // Keyboard shortcuts
  setupKeyboardShortcuts();
}

// ===== Initialization =====
async function init() {
  bindEvents();
  await loadTasks();
  renderBoard();
  updateActiveTaskLabel();
}

init();
