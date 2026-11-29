const API_BASE = '/api';

const state = {
  tasks: [],
  search: '',
  priorityFilter: '',
  tagFilter: '',
  editingId: null,
  draggedTaskId: null,
};

// ---------- DOM refs ----------
const taskListEls = {
  todo: document.querySelector('[data-status="todo"] .task-list'),
  in_progress: document.querySelector('[data-status="in_progress"] .task-list'),
  done: document.querySelector('[data-status="done"] .task-list'),
};

const columns = {
  todo: document.querySelector('[data-status="todo"]'),
  in_progress: document.querySelector('[data-status="in_progress"]'),
  done: document.querySelector('[data-status="done"]'),
};

const modal = {
  backdrop: document.getElementById('task-modal'),
  title: document.getElementById('task-title'),
  description: document.getElementById('task-description'),
  priority: document.getElementById('task-priority'),
  tags: document.getElementById('task-tags'),
  titleEl: document.getElementById('modal-title'),
  closeBtn: document.getElementById('modal-close'),
  saveBtn: document.getElementById('save-task'),
  cancelBtn: document.getElementById('cancel-task'),
  deleteBtn: document.getElementById('delete-task'),
};

const statsEls = {
  total: document.getElementById('stat-total'),
  done: document.getElementById('stat-done'),
  pomodoros: document.getElementById('stat-pomodoros'),
};

const pomodoro = {
  time: 25 * 60,
  mode: 'Focus',
  intervalId: null,
};

const searchInput = document.getElementById('search-input');
const filterPriority = document.getElementById('filter-priority');
const filterTags = document.getElementById('filter-tags');
const clearFiltersBtn = document.getElementById('clear-filters');
const pomodoroTime = document.getElementById('pomodoro-time');
const pomodoroMode = document.getElementById('pomodoro-mode');
const pomodoroStart = document.getElementById('pomodoro-start');
const pomodoroPause = document.getElementById('pomodoro-pause');
const pomodoroReset = document.getElementById('pomodoro-reset');
const pomodoroTask = document.getElementById('pomodoro-task');

// ---------- API ----------
async function apiFetch(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed: ${res.status}`);
  }
  return data;
}

async function loadTasks() {
  const data = await apiFetch('/tasks');
  state.tasks = data.tasks || [];
  renderBoard();
  updateStats();
}

async function loadStats() {
  const data = await apiFetch('/stats');
  if (statsEls.total) statsEls.total.textContent = data.total ?? 0;
  if (statsEls.done) statsEls.done.textContent = data.done ?? 0;
  if (statsEls.pomodoros) statsEls.pomodoros.textContent = data.pomodoros ?? 0;
}

// ---------- Board rendering ----------
function taskCardHtml(task) {
  const tags = (task.tags || [])
    .map((t) => `<span class="tag">${escapeHtml(t)}</span>`)
    .join('');
  const description = task.description
    ? `<div class="description">${escapeHtml(task.description)}</div>`
    : '';
  const priorityLabel = task.priority ? task.priority.toUpperCase() : '';
  const pomodoros = task.pomodoros ? `🍅 ×${task.pomodoros}` : '';

  return `
    <div class="task-card priority-${task.priority} status-${task.status}" data-id="${task.id}" draggable="true">
      <div class="task-card-top">
        <h3>${escapeHtml(task.title)}</h3>
        <button class="delete-btn" data-id="${task.id}" title="Delete task">✕</button>
      </div>
      ${description}
      <div class="tags">${tags}</div>
      <div class="meta">
        <span class="priority-label">${priorityLabel}</span>
        <span class="status-label">${task.status}</span>
        <span>${pomodoros}</span>
      </div>
    </div>
  `;
}

function escapeHtml(s) {
  const div = document.createElement('div');
  div.textContent = s == null ? '' : String(s);
  return div.innerHTML;
}

function visibleTasks() {
  let tasks = state.tasks;
  const search = state.search.trim().toLowerCase();
  if (search) {
    tasks = tasks.filter(
      (t) =>
        (t.title || '').toLowerCase().includes(search) ||
        (t.description || '').toLowerCase().includes(search) ||
        (t.tags || []).some((tag) => tag.toLowerCase().includes(search)),
    );
  }
  if (state.priorityFilter) {
    tasks = tasks.filter((t) => t.priority === state.priorityFilter);
  }
  const tagFilter = state.tagFilter
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (tagFilter.length) {
    tasks = tasks.filter((t) => (t.tags || []).some((tag) => tagFilter.includes(String(tag).toLowerCase())));
  }
  return tasks;
}

function renderBoard() {
  Object.keys(taskListEls).forEach((status) => {
    const list = taskListEls[status];
    const tasks = visibleTasks().filter((t) => t.status === status);
    const countEl = document.querySelector(`[data-status="${status}"] .task-count`);
    if (countEl) countEl.textContent = tasks.length;

    if (!list) return;
    list.innerHTML = tasks.length
      ? tasks.map((t) => taskCardHtml(t)).join('')
      : `<div class="empty-column">No tasks</div>`;
  });
}

function updateStats() {
  const data = {
    total: state.tasks.length,
    done: state.tasks.filter((t) => t.status === 'done').length,
    pomodoros: state.tasks.reduce((sum, t) => sum + (t.pomodoros || 0), 0),
  };
  if (statsEls.total) statsEls.total.textContent = data.total;
  if (statsEls.done) statsEls.done.textContent = data.done;
  if (statsEls.pomodoros) statsEls.pomodoros.textContent = data.pomodoros;
}

// ---------- Task CRUD ----------
async function saveTask() {
  const title = modal.title.value.trim();
  if (!title) return;
  const payload = {
    title,
    description: modal.description.value.trim() || undefined,
    priority: modal.priority.value,
    tags: modal.tags.value
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
  };

  if (state.editingId) {
    const task = state.tasks.find((t) => t.id === state.editingId);
    const data = await apiFetch(`/tasks/${state.editingId}`, {
      method: 'PATCH',
      body: JSON.stringify({ ...payload, status: task ? task.status : 'todo' }),
    });
    state.tasks = state.tasks.map((t) => (t.id === state.editingId ? data.task : t));
  } else {
    const data = await apiFetch('/tasks', { method: 'POST', body: JSON.stringify(payload) });
    state.tasks = [...state.tasks, data.task];
  }

  closeModal();
  await loadTasks();
}

async function deleteTask(id) {
  await apiFetch(`/tasks/${id}`, { method: 'DELETE' });
  state.tasks = state.tasks.filter((t) => t.id !== id);
  if (state.editingId === id) closeModal();
}

function openModal(task) {
  state.editingId = task ? task.id : null;
  modal.titleEl.textContent = task ? 'Edit Task' : 'New Task';
  modal.title.value = task ? task.title : '';
  modal.description.value = task ? task.description || '' : '';
  modal.priority.value = task ? task.priority : 'medium';
  modal.tags.value = (task ? task.tags : []).join(', ');
  modal.deleteBtn.hidden = !task;
  if (task) modal.deleteBtn.dataset.id = task.id;
  modal.backdrop.hidden = false;
  modal.backdrop.removeAttribute('hidden');
  modal.title.focus();
}

function closeModal() {
  state.editingId = null;
  modal.backdrop.setAttribute('hidden', '');
  modal.title.value = '';
  modal.description.value = '';
  modal.tags.value = '';
  modal.priority.value = 'medium';
  modal.deleteBtn.hidden = true;
}

// ---------- Drag and drop ----------
function handleDragStart(e) {
  const card = e.target.closest('.task-card');
  if (!card) return;
  state.draggedTaskId = card.dataset.id;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', card.dataset.id);
  card.classList.add('dragging');
}

function handleDragOver(e) {
  const column = e.target.closest('.column');
  if (!column) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const indicator = column.querySelector('.drop-indicator');
  if (indicator) indicator.remove();
  const list = column.querySelector('.task-list');
  const after = e.clientY - list.getBoundingClientRect().top;
  const cards = [...list.querySelectorAll('.task-card:not(.dragging)')];
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (after < rect.top + rect.height / 2) {
      card.insertAdjacentElement('beforebegin', document.createElement('div')).classList.add('drop-indicator');
      break;
    }
  }
}

function handleDrop(e) {
  e.preventDefault();
  const column = e.target.closest('.column');
  if (!column) return;
  const taskId = e.dataTransfer.getData('text/plain') || state.draggedTaskId;
  const indicator = column.querySelector('.drop-indicator');
  const beforeId = indicator ? indicator.dataset.id : null;
  const task = state.tasks.find((t) => t.id === taskId);
  if (task) {
    const status = column.dataset.status;
    if (task.status !== status) {
      await apiFetch(`/tasks/${taskId}/move`, { method: 'POST', body: JSON.stringify({ status }) });
    }
    state.tasks = state.tasks.map((t) => (t.id === taskId ? { ...t, status } : t));
  }
  cleanupDropIndicators();
  await loadTasks();
}

function cleanupDropIndicators() {
  document.querySelectorAll('.drop-indicator').forEach((el) => el.remove());
}

function handleDragEnd(e) {
  const card = e.target.closest('.task-card');
  if (card) card.classList.remove('dragging');
  cleanupDropIndicators();
}

// ---------- Pomodoro ----------
function startPomodoro() {
  if (pomodoro.intervalId) return;
  pomodoro.intervalId = setInterval(() => {
    pomodoro.time -= 1;
    if (pomodoro.time <= 0) {
      clearInterval(pomodoro.intervalId);
      pomodoro.intervalId = null;
      completePomodoro();
    }
    renderPomodoro();
  }, 1000);
  renderPomodoro();
}

function pausePomodoro() {
  if (!pomodoro.intervalId) return;
  clearInterval(pomodoro.intervalId);
  pomodoro.intervalId = null;
}

function resetPomodoro() {
  pausePomodoro();
  pomodoro.time = pomodoro.mode === 'Break' ? 5 * 60 : 25 * 60;
  pomodoro.mode = 'Focus';
  renderPomodoro();
}

function completePomodoro() {
  pausePomodoro();
  renderPomodoro();
  const activeTask = state.tasks.find((t) => t.status === 'in_progress');
  if (activeTask) {
    apiFetch(`/tasks/${activeTask.id}/pomodoro`).then(() => loadTasks());
  }
  pomodoro.time = pomodoro.mode === 'Break' ? 5 * 60 : 25 * 60;
  pomodoro.mode = 'Focus';
}

function renderPomodoro() {
  const mins = String(Math.floor(pomodoro.time / 60)).padStart(2, '0');
  const secs = String(pomodoro.time % 60).padStart(2, '0');
  pomodoroTime.textContent = `${mins}:${secs}`;
  pomodoroMode.textContent = pomodoro.mode;
}

function setPomodoroMode(mode) {
  pausePomodoro();
  pomodoro.mode = mode;
  pomodoro.time = mode === 'Break' ? 5 * 60 : 25 * 60;
  renderPomodoro();
}

// ---------- Event wiring ----------
async function init() {
  await loadTasks();
  await loadStats();

  modal.saveBtn.addEventListener('click', saveTask);
  modal.cancelBtn.addEventListener('click', closeModal);
  modal.closeBtn.addEventListener('click', closeModal);
  modal.backdrop.addEventListener('click', (e) => {
    if (e.target === modal.backdrop) closeModal();
  });
  modal.deleteBtn.addEventListener('click', async () => {
    if (modal.deleteBtn.dataset.id) {
      await deleteTask(modal.deleteBtn.dataset.id);
      closeModal();
    }
  });

  pomodoroStart.addEventListener('click', startPomodoro);
  pomodoroPause.addEventListener('click', pausePomodoro);
  pomodoroReset.addEventListener('click', resetPomodoro);

  searchInput.addEventListener('input', (e) => {
    state.search = e.target.value;
    renderBoard();
  });
  filterPriority.addEventListener('change', (e) => {
    state.priorityFilter = e.target.value;
    renderBoard();
  });
  filterTags.addEventListener('input', (e) => {
    state.tagFilter = e.target.value;
    renderBoard();
  });
  clearFiltersBtn.addEventListener('click', () => {
    state.search = '';
    state.priorityFilter = '';
    state.tagFilter = '';
    searchInput.value = '';
    filterPriority.value = '';
    filterTags.value = '';
    renderBoard();
  });

  document.addEventListener('keydown', (e) => {
    const target = e.target;
    const typing =
      target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
    if (e.key === 'n' && !typing) {
      e.preventDefault();
      openModal(null);
    } else if (e.key === '/' && !typing) {
      e.preventDefault();
      searchInput.focus();
    } else if (e.key === 'Escape') {
      if (!modal.backdrop.hasAttribute('hidden')) closeModal();
      else if (pomodoro.intervalId) pausePomodoro();
    }
  });

  Object.values(columns).forEach((col) => {
    col.addEventListener('dragstart', handleDragStart);
    col.addEventListener('dragover', handleDragOver);
    col.addEventListener('drop', handleDrop);
    col.addEventListener('dragend', handleDragEnd);
  });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('dragleave', (e) => {
    if (e.target === document) cleanupDropIndicators();
  });

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('.delete-btn');
    if (!btn) return;
    await deleteTask(btn.dataset.id);
    await loadTasks();
  });

  searchInput.focus();
}

init().catch((err) => console.error('Failed to load tasks:', err));
