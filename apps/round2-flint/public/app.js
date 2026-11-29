const COLUMNS = ['todo', 'in_progress', 'done'];
const FOCUS_DURATION_MS = 25 * 60 * 1000;
const BREAK_DURATION_MS = 5 * 60 * 1000;

const state = {
  tasks: [],
  search: '',
  priority: 'all',
  tag: null,
  modalOpen: false,
  editingTaskId: null,
  timerTaskId: null,
  timerMode: 'focus',
  timerEndAt: null,
  timerInterval: null,
};

// ---------- API helpers ----------

async function apiFetch(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data;
}

async function loadTasks() {
  const tasks = await apiFetch('/api/tasks');
  state.tasks = tasks;
  return tasks;
}

async function loadStats() {
  return apiFetch('/api/stats');
}

async function refreshAll() {
  const [tasks, stats] = await Promise.all([loadTasks(), loadStats()]);
  renderTasks(tasks);
  renderStats(stats);
  return { tasks, stats };
}

// ---------- Stats ----------

function renderStats(stats) {
  const totalEl = document.getElementById('statTotal');
  const doneEl = document.getElementById('statDone');
  const pomodoroEl = document.getElementById('statPomodoros');
  if (totalEl && stats) totalEl.textContent = String(stats.total ?? 0);
  if (doneEl && stats) doneEl.textContent = String(stats.done ?? 0);
  if (pomodoroEl && stats) pomodoroEl.textContent = String(stats.totalPomodoros ?? 0);
}

// ---------- Rendering ----------

function taskMatchesFilters(task) {
  const search = state.search.trim().toLowerCase();
  if (search) {
    const haystack = [task.title, task.description, ...(task.tags || [])]
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(search)) return false;
  }
  if (state.priority !== 'all' && task.priority !== state.priority) return false;
  if (state.tag && !(task.tags || []).includes(state.tag)) return false;
  return true;
}

function visibleTasks() {
  const filtered = state.tasks.filter(taskMatchesFilters);
  const byColumn = {};
  for (const column of COLUMNS) byColumn[column] = [];
  for (const task of filtered) {
    if (!byColumn[task.column]) byColumn[task.column] = [];
    byColumn[task.column].push(task);
  }
  return byColumn;
}

function renderTasks(tasks) {
  state.tasks = tasks;
  const board = document.getElementById('board');
  const byColumn = visibleTasks();
  for (const column of COLUMNS) {
    const section = board.querySelector(`.column[data-column="${column}"]`);
    const body = section.querySelector('.column-body');
    const countEl = section.querySelector('.column-count');
    const tasksInColumn = byColumn[column] || [];
    countEl.textContent = String(tasksInColumn.length);
    body.innerHTML = tasksInColumn.length
      ? ''
      : '<div class="empty-column">No tasks</div>';
    for (const task of tasksInColumn) {
      body.appendChild(createTaskCard(task));
    }
  }
  populateTagFilter();
}

function populateTagFilter() {
  const tagFilter = document.getElementById('tagFilter');
  const allTags = new Set();
  for (const task of state.tasks) {
    for (const tag of task.tags || []) allTags.add(tag);
  }
  tagFilter.innerHTML = '<option value="all">All tags</option>';
  for (const tag of [...allTags].sort()) {
    const option = document.createElement('option');
    option.value = tag;
    option.textContent = `#${tag}`;
    tagFilter.appendChild(option);
  }
}

function createTaskCard(task) {
  const card = document.createElement('article');
  card.className = 'task-card';
  card.dataset.taskId = task.id;
  card.draggable = true;

  const topRow = document.createElement('div');
  topRow.className = 'task-card-top';

  const title = document.createElement('h3');
  title.className = 'task-title';
  title.textContent = task.title;
  topRow.appendChild(title);

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'btn-icon';
  deleteBtn.dataset.action = 'delete';
  deleteBtn.setAttribute('aria-label', `Delete task ${task.title}`);
  deleteBtn.textContent = '✕';
  topRow.appendChild(deleteBtn);

  card.appendChild(topRow);

  const description = document.createElement('p');
  description.className = 'task-description';
  description.textContent = task.description || '';
  if (task.description) card.appendChild(description);

  const meta = document.createElement('div');
  meta.className = 'task-meta';

  const badge = document.createElement('span');
  badge.className = `badge badge-${task.priority}`;
  badge.textContent = task.priority;
  meta.appendChild(badge);

  for (const tag of task.tags || []) {
    const chip = document.createElement('span');
    chip.className = 'tag-chip';
    chip.textContent = `#${tag}`;
    meta.appendChild(chip);
  }

  card.appendChild(meta);

  const actions = document.createElement('div');
  actions.className = 'task-actions';

  const leftBtn = document.createElement('button');
  leftBtn.type = 'button';
  leftBtn.className = 'btn';
  leftBtn.textContent = '←';
  leftBtn.dataset.action = 'move-left';

  const pomodoroBtn = document.createElement('button');
  pomodoroBtn.type = 'button';
  pomodoroBtn.className = 'btn';
  pomodoroBtn.textContent = state.timerTaskId === task.id && state.timerInterval ? '⏸ Stop' : '▶ Pomodoro';
  pomodoroBtn.dataset.action = 'pomodoro';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'btn';
  editBtn.textContent = 'Edit';
  editBtn.dataset.action = 'edit';

  const rightBtn = document.createElement('button');
  rightBtn.type = 'button';
  rightBtn.className = 'btn';
  rightBtn.textContent = '→';
  rightBtn.dataset.action = 'move-right';

  const deleteActionBtn = document.createElement('button');
  deleteActionBtn.type = 'button';
  deleteActionBtn.className = 'btn btn-danger';
  deleteActionBtn.textContent = 'Delete';
  deleteActionBtn.dataset.action = 'delete-action';

  actions.appendChild(leftBtn);
  actions.appendChild(pomodoroBtn);
  actions.appendChild(editBtn);
  actions.appendChild(rightBtn);
  actions.appendChild(deleteActionBtn);
  card.appendChild(actions);

  wireCardEvents(card, task);
  return card;
}

function wireCardEvents(card, task) {
  card.addEventListener('dragstart', (event) => {
    event.dataTransfer.setData('text/task-id', task.id);
    event.dataTransfer.effectAllowed = 'move';
    card.classList.add('dragging');
  });

  card.addEventListener('dragend', () => {
    card.classList.remove('dragging');
    clearDragOver();
  });

  const body = card.parentElement;
  body.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    body.classList.add('drag-over');
  });
  body.addEventListener('dragleave', () => {
    body.classList.remove('drag-over');
  });
  body.addEventListener('drop', (event) => {
    event.preventDefault();
    body.classList.remove('drag-over');
    const id = event.dataTransfer.getData('text/task-id') || task.id;
    const targetColumn = body.parentElement.getAttribute('data-column');
    moveTask(id, targetColumn);
  });

  card.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'delete' || action === 'delete-action') deleteTask(task.id);
    else if (action === 'move-left') moveTask(task.id, prevColumn(task.column));
    else if (action === 'move-right') moveTask(task.id, nextColumn(task.column));
    else if (action === 'edit') openEditModal(task);
    else if (action === 'pomodoro') togglePomodoro(task);
  });
}

function prevColumn(column) {
  const idx = COLUMNS.indexOf(column);
  return idx > 0 ? COLUMNS[idx - 1] : null;
}

function nextColumn(column) {
  const idx = COLUMNS.indexOf(column);
  return idx < COLUMNS.length - 1 ? COLUMNS[idx + 1] : null;
}

function clearDragOver() {
  for (const section of document.querySelectorAll('.column')) {
    section.querySelector('.column-body').classList.remove('drag-over');
  }
}

async function moveTask(id, column) {
  if (!column) return;
  const task = state.tasks.find((t) => t.id === id);
  if (task && task.column === column) return;
  try {
    await apiFetch(`/api/tasks/${id}/move`, { method: 'POST', body: { column } });
    await refreshAll();
  } catch (err) {
    showError(`Could not move task: ${err.message}`);
  }
}

// ---------- Mutations ----------

async function createTask(input) {
  const task = await apiFetch('/api/tasks', { method: 'POST', body: input });
  await refreshAll();
  return task;
}

async function updateTask(id, input) {
  const task = await apiFetch(`/api/tasks/${id}`, { method: 'PATCH', body: input });
  await refreshAll();
  return task;
}

async function deleteTask(id) {
  await apiFetch(`/api/tasks/${id}`, { method: 'DELETE' });
  if (state.timerTaskId === id) stopTimer();
  await refreshAll();
}

// ---------- Modal ----------

function openCreateModal() {
  state.editingTaskId = null;
  state.modalOpen = true;
  document.getElementById('taskModal').hidden = false;
  document.getElementById('modalTitle').textContent = 'New Task';
  document.getElementById('fieldTitle').value = '';
  document.getElementById('fieldDescription').value = '';
  document.getElementById('fieldPriority').value = 'medium';
  document.getElementById('fieldTags').value = '';
}

function openEditModal(task) {
  state.editingTaskId = task.id;
  state.modalOpen = true;
  document.getElementById('taskModal').hidden = false;
  document.getElementById('modalTitle').textContent = 'Edit Task';
  document.getElementById('fieldTitle').value = task.title;
  document.getElementById('fieldDescription').value = task.description || '';
  document.getElementById('fieldPriority').value = task.priority;
  document.getElementById('fieldTags').value = (task.tags || []).join(', ');
}

function closeModal() {
  state.modalOpen = false;
  document.getElementById('taskModal').hidden = true;
}

function parseTags(value) {
  return value
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

async function submitTaskForm(event) {
  event.preventDefault();
  const title = document.getElementById('fieldTitle').value.trim();
  const description = document.getElementById('fieldDescription').value.trim();
  const priority = document.getElementById('fieldPriority').value;
  const tags = parseTags(document.getElementById('fieldTags').value);
  const editingId = state.editingTaskId;

  const input = { title, priority, tags };
  if (description) input.description = description;

  try {
    if (editingId) {
      await updateTask(editingId, input);
    } else {
      await createTask(input);
    }
    closeModal();
  } catch (err) {
    showError(`Could not save task: ${err.message}`);
  }
}

// ---------- Pomodoro timer ----------

function startTimer(taskId) {
  stopTimer();
  state.timerTaskId = taskId;
  state.timerMode = 'focus';
  state.timerEndAt = Date.now() + FOCUS_DURATION_MS;
  state.timerInterval = window.setInterval(tick, 250);
  document.getElementById('pomodoroOverlay').hidden = false;
  updateTimerDisplay();
}

function togglePomodoro(task) {
  if (state.timerTaskId === task.id && state.timerInterval) {
    stopTimer();
    return;
  }
  startTimer(task.id);
}

function stopTimer() {
  if (state.timerInterval) {
    window.clearInterval(state.timerInterval);
    state.timerInterval = null;
  }
  state.timerTaskId = null;
  state.timerEndAt = null;
  document.getElementById('pomodoroOverlay').hidden = true;
  document.getElementById('timerDisplay').hidden = true;
}

function tick() {
  if (!state.timerEndAt) return;
  const remaining = Math.max(0, state.timerEndAt - Date.now());
  updateTimerDisplay(remaining);
  if (remaining <= 0) {
    completePomodoro();
  }
}

function updateTimerDisplay(remainingMs) {
  const remaining = remainingMs === undefined ? Math.max(0, (state.timerEndAt || Date.now()) - Date.now()) : remainingMs;
  const totalSec = Math.ceil(remaining / 1000);
  const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const secs = String(totalSec % 60).padStart(2, '0');
  const timeText = `${mins}:${secs}`;
  const timeEl = document.getElementById('pomodoroTime');
  if (timeEl) timeEl.textContent = timeText;
  const timerDisplay = document.getElementById('timerDisplay');
  if (timerDisplay) {
    timerDisplay.textContent = timeText;
    timerDisplay.hidden = !state.timerInterval;
  }
}

function completePomodoro() {
  if (!state.timerTaskId) {
    stopTimer();
    return;
  }
  const taskId = state.timerTaskId;
  stopTimer();
  apiFetch(`/api/tasks/${taskId}/pomodoro`, { method: 'POST', body: {} })
    .then(() => refreshAll())
    .catch((err) => showError(`Pomodoro completion failed: ${err.message}`));
}

// ---------- Error / loading UI ----------

function showError(message) {
  const banner = document.getElementById('errorBanner');
  if (!banner) return;
  banner.textContent = message;
  banner.hidden = false;
}

function hideError() {
  const banner = document.getElementById('errorBanner');
  if (banner) banner.hidden = true;
}

function showLoading() {
  document.getElementById('loading').hidden = false;
}

function hideLoading() {
  document.getElementById('loading').hidden = true;
}

// ---------- Init ----------

async function init() {
  showLoading();
  hideError();
  try {
    const { tasks, stats } = await refreshAll();
    renderStats(stats);
  } catch (err) {
    showError(`Failed to load tasks: ${err.message}`);
    return;
  } finally {
    hideLoading();
  }
  document.getElementById('createTaskBtn').addEventListener('click', openCreateModal);
  wireModal();
  wirePomodoro();
  wireGlobalKeys();
}

function wireToolbar() {
  const searchInput = document.getElementById('searchInput');
  const priorityFilter = document.getElementById('priorityFilter');
  const tagFilter = document.getElementById('tagFilter');

  searchInput.addEventListener('input', (event) => {
    state.search = event.target.value;
    renderTasks(state.tasks);
  });

  priorityFilter.addEventListener('change', (event) => {
    state.priority = event.target.value;
    renderTasks(state.tasks);
  });

  tagFilter.addEventListener('change', (event) => {
    state.tag = event.target.value === 'all' ? null : event.target.value;
    renderTasks(state.tasks);
  });
}

function wireModal() {
  const form = document.getElementById('taskForm');
  form.addEventListener('submit', submitTaskForm);

  document.getElementById('closeModalBtn').addEventListener('click', closeModal);
  document.getElementById('cancelModalBtn').addEventListener('click', closeModal);
}

function wirePomodoro() {
  document.getElementById('pomodoroStartPauseBtn').addEventListener('click', () => {
    if (state.timerInterval) {
      stopTimer();
      return;
    }
    const taskId = state.timerTaskId;
    if (taskId) {
      startTimer(taskId);
    } else {
      const firstActive = state.tasks.find((t) => t.column !== 'done');
      if (firstActive) startTimer(firstActive.id);
    }
  });
  document.getElementById('pomodoroResetBtn').addEventListener('click', () => {
    stopTimer();
    if (state.timerTaskId) startTimer(state.timerTaskId);
  });
  document.getElementById('pomodoroCloseBtn').addEventListener('click', stopTimer);
}

function wireGlobalKeys() {
  document.addEventListener('keydown', (event) => {
    const target = event.target;
    const typing =
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable;

    if (event.key === 'Escape') {
      if (state.modalOpen) {
        event.preventDefault();
        closeModal();
      }
      return;
    }

    if (state.modalOpen) return;

    if (typing) return;

    if (event.key === 'n' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      openCreateModal();
      return;
    }

    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const search = document.getElementById('searchInput');
      search.focus();
      search.select();
    }
  });
}

init();
