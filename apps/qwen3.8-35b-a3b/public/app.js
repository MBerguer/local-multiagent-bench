/* ===== FocusBoard SPA - Main Application Logic ===== */
(function () {
  'use strict';

  // ===== State =====
  let tasks = [];
  let editingTaskId = null;
  let pomodoroInterval = null;
  let pomodoroTimeLeft = 25 * 60; // seconds (focus)
  let isPomodoroActive = false;
  let isBreakMode = false;
  let activeTaskForPomodoro = null;
  let draggedCardId = null;

  // ===== DOM References =====
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const els = {
    statsBar: $('#statsBar'),
    statTotal: $('#statTotal'),
    statDone: $('#statDone'),
    statPomodoros: $('#statPomodoros'),
    searchInput: $('#searchInput'),
    priorityFilter: $('#priorityFilter'),
    tagFilter: $('#tagFilter'),
    kanbanBoard: $('#kanbanBoard'),
    listTodo: $('#listTodo'),
    listInProgress: $('#listInProgress'),
    listDone: $('#listDone'),
    countTodo: $('#countTodo'),
    countInProgress: $('#countInProgress'),
    countDone: $('#countDone'),
    modalOverlay: $('#modalOverlay'),
    taskModal: $('#taskModal'),
    modalTitle: $('#modalTitle'),
    taskId: $('#taskId'),
    taskForm: $('#taskForm'),
    taskTitle: $('#taskTitle'),
    taskDescription: $('#taskDescription'),
    taskPriority: $('#taskPriority'),
    taskTags: $('#taskTags'),
    btnSaveTask: $('#btnSaveTask'),
    btnCloseModal: $('#btnCloseModal'),
    btnCancelModal: $('#btnCancelModal'),
    timerDisplay: $('#timerDisplay'),
    progressBar: $('#progressBar'),
    activeTaskName: $('#activeTaskName'),
    btnStartPause: $('#btnStartPause'),
    btnReset: $('#btnReset'),
    pomodoroList: $('#pomodoroList'),
  };

  // ===== API Helpers =====
  async function apiFetch(url, options = {}) {
    const defaultHeaders = { 'Content-Type': 'application/json' };
    try {
      const res = await fetch(url, { ...options, headers: { ...defaultHeaders, ...(options.headers || {}) } });
      if (!res.ok) throw new Error(`API error ${res.status}: ${res.statusText}`);
      return res.json();
    } catch (err) {
      console.error('API call failed:', err.message);
      showToast(err.message, 'error');
      return null;
    }
  }

  // ===== Toast Notification =====
  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.style.cssText = `
      position: fixed; top: 1rem; left: 50%; transform: translateX(-50%);
      padding: 0.6rem 1.2rem; border-radius: 8px; font-size: 0.85rem; z-index: 999;
      background-color: ${type === 'error' ? '#ef4444' : type === 'success' ? '#4ade80' : '#60a5fa'};
      color: white; box-shadow: 0 4px 12px rgba(0,0,0,0.3); animation: fadeInOut 2s ease forwards;
    `;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 2500);
  }

  // ===== Stats Update =====
  function updateStats() {
    const total = tasks.length;
    const done = tasks.filter(t => t.status === 'done').length;
    const pomodoros = tasks.reduce((sum, t) => sum + (t.pomodoroCount || 0), 0);

    els.statTotal.textContent = total;
    els.statDone.textContent = done;
    els.statPomodoros.textContent = pomodoros;
  }

  // ===== Filter Logic =====
  function getFilteredTasks() {
    const search = els.searchInput.value.toLowerCase().trim();
    const priority = els.priorityFilter.value;
    const tagFilter = els.tagFilter.value.toLowerCase().split(',').map(t => t.trim()).filter(Boolean);

    return tasks.filter(task => {
      // Search filter
      if (search) {
        const matchTitle = task.title.toLowerCase().includes(search);
        const matchDesc = (task.description || '').toLowerCase().includes(search);
        const matchTags = task.tags.some(tag => tag.toLowerCase().includes(search));
        if (!matchTitle && !matchDesc && !matchTags) return false;
      }

      // Priority filter
      if (priority && task.priority !== priority) return false;

      // Tag filter
      if (tagFilter.length > 0) {
        const hasAll = tagFilter.every(ft => task.tags.some(tag => tag.toLowerCase().includes(ft)));
        if (!hasAll) return false;
      }

      return true;
    });
  }

  // ===== Render Tasks =====
  function renderTasks() {
    const filtered = getFilteredTasks();

    els.listTodo.innerHTML = '';
    els.listInProgress.innerHTML = '';
    els.listDone.innerHTML = '';

    let todoCount = 0, inProgressCount = 0, doneCount = 0;

    filtered.forEach(task => {
      const card = createTaskCard(task);
      switch (task.status) {
        case 'todo':
          els.listTodo.appendChild(card);
          todoCount++;
          break;
        case 'in_progress':
          els.listInProgress.appendChild(card);
          inProgressCount++;
          break;
        case 'done':
          els.listDone.appendChild(card);
          doneCount++;
          break;
      }
    });

    // Update counts
    els.countTodo.textContent = todoCount;
    els.countInProgress.textContent = inProgressCount;
    els.countDone.textContent = doneCount;

    updateStats();
  }

  function createTaskCard(task) {
    const card = document.createElement('div');
    card.className = 'task-card';
    card.draggable = true;
    card.dataset.id = task._id || task.id;

    const tagsHtml = (task.tags || []).map(tag =>
      `<span class="tag-pill">${escapeHtml(tag)}</span>`
    ).join('');

    const pomodoroCount = task.pomodoroCount || 0;
    const pomodoroBadge = pomodoroCount > 0 ?
      `<span class="pomodoro-badge">🍅 ${pomodoroCount}</span>` : '';

    card.innerHTML = `
      <div class="task-card-title">${escapeHtml(task.title)}</div>
      ${task.description ? `<div class="task-card-desc">${escapeHtml(task.description.substring(0, 120))}${task.description.length > 120 ? '...' : ''}</div>` : ''}
      <div class="task-card-meta">
        <span class="priority-badge ${task.priority}">${task.priority}</span>
        ${tagsHtml}
        ${pomodoroBadge}
      </div>
      <div class="task-card-actions">
        <button class="btn-icon" data-action="edit" title="Edit" aria-label="Edit task">✏️</button>
        <button class="btn-icon" data-action="delete" title="Delete" aria-label="Delete task">🗑️</button>
      </div>
    `;

    // Drag events
    card.addEventListener('dragstart', handleDragStart);
    card.addEventListener('dragend', handleDragEnd);

    // Action buttons
    card.querySelector('[data-action="edit"]').addEventListener('click', () => openEditModal(task));
    card.querySelector('[data-action="delete"]').addEventListener('click', () => deleteTask(task._id || task.id));

    return card;
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ===== Drag and Drop =====
  function handleDragStart(e) {
    draggedCardId = e.currentTarget.dataset.id;
    e.currentTarget.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', draggedCardId);
  }

  function handleDragEnd(e) {
    e.currentTarget.classList.remove('dragging');
    $$('.kanban-column').forEach(col => col.classList.remove('drag-over'));
    $$('.task-list').forEach(list => list.classList.remove('drag-over'));
    draggedCardId = null;
  }

  function setupDragDrop() {
    const columns = document.querySelectorAll('.kanban-column');

    columns.forEach(column => {
      column.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        column.classList.add('drag-over');
        const taskList = column.querySelector('.task-list');
        if (taskList) taskList.classList.add('drag-over');
      });

      column.addEventListener('dragleave', () => {
        column.classList.remove('drag-over');
        const taskList = column.querySelector('.task-list');
        if (taskList) taskList.classList.remove('drag-over');
      });

      column.addEventListener('drop', async (e) => {
        e.preventDefault();
        column.classList.remove('drag-over');
        const taskList = column.querySelector('.task-list');
        if (taskList) taskList.classList.remove('drag-over');

        const taskId = e.dataTransfer.getData('text/plain');
        const newStatus = column.dataset.status;

        if (!taskId || !newStatus) return;

        // Find the card being dropped and reorder within the list
        const cards = [...taskList.querySelectorAll('.task-card')];
        const dropTarget = getDropTarget(e, taskList);

        await updateTaskStatus(taskId, newStatus);

        if (dropTarget && dropTarget.dataset.id !== taskId) {
          // Reorder: insert before the target card
          taskList.insertBefore(
            document.querySelector(`.task-card[data-id="${taskId}"]`),
            dropTarget
          );
        } else {
          renderTasks();
        }
      });
    });
  }

  function getDropTarget(e, list) {
    const cards = [...list.querySelectorAll('.task-card:not(.dragging)')];
    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      if (e.clientY < rect.top + rect.height / 2) return card;
    }
    return null;
  }

  // ===== Task CRUD =====
  async function fetchTasks() {
    const data = await apiFetch('/api/tasks');
    if (data && Array.isArray(data)) {
      tasks = data;
      renderTasks();
    } else {
      tasks = [];
      renderTasks();
    }
  }

  async function createTask(taskData) {
    const result = await apiFetch('/api/tasks', { method: 'POST', body: JSON.stringify(taskData) });
    if (result) {
      showToast('Task created!', 'success');
      fetchTasks();
    }
  }

  async function updateTask(id, taskData) {
    const result = await apiFetch(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(taskData) });
    if (result) {
      showToast('Task updated!', 'success');
      fetchTasks();
    }
  }

  async function deleteTask(id) {
    const result = await apiFetch(`/api/tasks/${id}`, { method: 'DELETE' });
    if (result) {
      showToast('Task deleted!', 'success');
      fetchTasks();
    }
  }

  async function updateTaskStatus(taskId, newStatus) {
    return updateTask(taskId, { status: newStatus });
  }

  // ===== Modal =====
  function openCreateModal() {
    editingTaskId = null;
    els.modalTitle.textContent = 'New Task';
    els.btnSaveTask.textContent = 'Create Task';
    els.taskForm.reset();
    els.taskPriority.value = 'medium';
    showModal();
  }

  function openEditModal(task) {
    editingTaskId = task._id || task.id;
    els.modalTitle.textContent = 'Edit Task';
    els.btnSaveTask.textContent = 'Save Changes';
    els.taskId.value = editingTaskId;
    els.taskTitle.value = task.title;
    els.taskDescription.value = task.description || '';
    els.taskPriority.value = task.priority;
    els.taskTags.value = (task.tags || []).join(', ');
    showModal();
  }

  function showModal() {
    els.modalOverlay.classList.add('active');
    setTimeout(() => els.taskTitle.focus(), 100);
  }

  function closeModal() {
    els.modalOverlay.classList.remove('active');
    editingTaskId = null;
  }

  // ===== Pomodoro Timer =====
  function initPomodoroTimer() {
    els.btnStartPause.addEventListener('click', togglePomodoro);
    els.btnReset.addEventListener('click', resetPomodoro);
    updateTimerDisplay();
  }

  function togglePomodoro() {
    if (isPomodoroActive) {
      pausePomodoro();
    } else {
      startPomodoro();
    }
  }

  function startPomodoro() {
    isPomodoroActive = true;
    els.btnStartPause.textContent = '⏸ Pause';
    els.activeTaskName.textContent = activeTaskForPomodoro ? `Working on: ${activeTaskForPomodoro}` : 'No task selected';

    pomodoroInterval = setInterval(() => {
      pomodoroTimeLeft--;
      updateTimerDisplay();

      if (pomodoroTimeLeft <= 0) {
        completePomodoro();
      }
    }, 1000);
  }

  function pausePomodoro() {
    isPomodoroActive = false;
    clearInterval(pomodoroInterval);
    els.btnStartPause.textContent = '▶ Resume';
  }

  function resetPomodoro() {
    isPomodoroActive = false;
    clearInterval(pomodoroInterval);
    pomodoroTimeLeft = isBreakMode ? 5 * 60 : 25 * 60;
    els.btnStartPause.textContent = '▶ Start';
    updateTimerDisplay();
  }

  function completePomodoro() {
    clearInterval(pomodoroInterval);
    isPomodoroActive = false;

    if (!isBreakMode) {
      // Focus session completed - log pomodoro for active task
      if (activeTaskForPomodoro) {
        const taskId = tasks.find(t => t.title === activeTaskForPomodoro)?._id || tasks.find(t => t.title === activeTaskForPomodoro)?.id;
        if (taskId) {
          apiFetch(`/api/tasks/${taskId}/pomodoro`, { method: 'POST' }).then(() => {
            fetchTasks();
            addPomodoroLogEntry(activeTaskForPomodoro);
          });
        } else {
          showToast('Could not find active task to log pomodoro', 'error');
        }
      }

      // Switch to break mode
      isBreakMode = true;
      pomodoroTimeLeft = 5 * 60;
      els.activeTaskName.textContent = '🎉 Break time! (5 min)';
      els.btnStartPause.textContent = '▶ Start Break';
    } else {
      // Break completed - switch back to focus
      isBreakMode = false;
      pomodoroTimeLeft = 25 * 60;
      els.activeTaskName.textContent = activeTaskForPomodoro ? `Ready: ${activeTaskForPomodoro}` : 'Focus session ready';
      els.btnStartPause.textContent = '▶ Start Focus';

      // Auto-start next focus session if there's an active task
      if (activeTaskForPomodoro) {
        setTimeout(() => startPomodoro(), 1000);
      }
    }

    updateTimerDisplay();
  }

  function updateTimerDisplay() {
    const minutes = Math.floor(pomododoroTimeLeft / 60).toString().padStart(2, '0');
    const seconds = (pomodoroTimeLeft % 60).toString().padStart(2, '0');
    els.timerDisplay.textContent = `${minutes}:${seconds}`;

    // Update progress bar
    const totalTime = isBreakMode ? 5 * 60 : 25 * 60;
    const progress = ((totalTime - pomodoroTimeLeft) / totalTime) * 100;
    els.progressBar.style.width = `${progress}%`;

    // Color change based on mode
    if (isBreakMode) {
      els.timerDisplay.style.color = '#4ade80';
      els.progressBar.style.background = 'linear-gradient(90deg, #4ade80, #22c55e)';
    } else {
      els.timerDisplay.style.color = '';
      els.progressBar.style.background = '';
    }
  }

  function addPomodoroLogEntry(taskName) {
    const li = document.createElement('li');
    const now = new Date();
    li.textContent = `🍅 ${taskName} — ${now.toLocaleTimeString()}`;
    els.pomodoroList.prepend(li);
  }

  // ===== Keyboard Shortcuts =====
  function setupKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
      const tag = e.target.tagName.toLowerCase();
      const isInput = tag === 'input' || tag === 'textarea' || tag === 'select';

      if (e.key === '/' && !isInput) {
        e.preventDefault();
        els.searchInput.focus();
        return;
      }

      if (e.key === 'n' && !isInput && !els.modalOverlay.classList.contains('active')) {
        e.preventDefault();
        openCreateModal();
        return;
      }

      if (e.key === 'Escape') {
        if (els.modalOverlay.classList.contains('active')) {
          closeModal();
        } else if (document.activeElement === els.searchInput) {
          els.searchInput.blur();
        }
        return;
      }
    });
  }

  // ===== Event Listeners Setup =====
  function setupEventListeners() {
    // Search & filters - live update on input
    ['input', 'change'].forEach(evt => {
      els.searchInput.addEventListener(evt, renderTasks);
      els.priorityFilter.addEventListener(evt, renderTasks);
      els.tagFilter.addEventListener(evt, renderTasks);
    });

    // Modal buttons
    els.btnCloseModal.addEventListener('click', closeModal);
    els.btnCancelModal.addEventListener('click', closeModal);
    els.modalOverlay.addEventListener('click', (e) => {
      if (e.target === els.modalOverlay) closeModal();
    });

    // Form submit
    els.taskForm.addEventListener('submit', async (e) => {
      e.preventDefault();

      const title = els.taskTitle.value.trim();
      if (!title) {
        showToast('Title is required!', 'error');
        els.taskTitle.focus();
        return;
      }

      const taskData = {
        title,
        description: els.taskDescription.value.trim(),
        priority: els.taskPriority.value,
        tags: els.taskTags.value.split(',').map(t => t.trim()).filter(Boolean),
        status: 'todo', // default to todo for new tasks
      };

      if (editingTaskId) {
        await updateTask(editingTaskId, taskData);
      } else {
        await createTask(taskData);
      }

      closeModal();
    });

    // Pomodoro - set active task from card click
    document.addEventListener('click', async (e) => {
      const card = e.target.closest('.task-card');
      if (!card) return;

      const taskId = card.dataset.id;
      const task = tasks.find(t => (t._id || t.id) === taskId);
      if (!task) return;

      // If clicking the card itself (not buttons), set as active pomodoro task
      if (!e.target.closest('[data-action]')) {
        activeTaskForPomodoro = task.title;
        els.activeTaskName.textContent = `Working on: ${activeTaskForPomodoro}`;

        // Auto-start focus session
        if (!isPomodoroActive) {
          isBreakMode = false;
          pomodoroTimeLeft = 25 * 60;
          startPomodoro();
        }
      }
    });
  }

  // ===== Initialize =====
  async function init() {
    await fetchTasks();
    setupDragDrop();
    setupKeyboardShortcuts();
    setupEventListeners();
    initPomodoroTimer();
    updateStats();
  }

  // Start the app
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
