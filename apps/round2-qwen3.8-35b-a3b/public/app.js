/**
 * FocusBoard — Kanban & Pomodoro Studio (Vanilla JS SPA)
 * All API calls via fetch() to relative /api/* endpoints.
 */
const App = (() => {
  // ======================== STATE ========================
  let tasks = [];
  let activeTaskId = null;
  let searchQuery = '';
  let filterPriority = '';
  let filterTags = [];
  let allTags = new Set();

  // Pomodoro timer state
  const pomodoroTimer = {
    minutesRemaining: 25,
    isRunning: false,
    focusMinutes: 25,
    breakMinutes: 5,
    mode: 'focus', // 'focus' | 'break'
    intervalId: null,
    activeTaskName: ''
  };

  const COLUMN_ORDER = ['todo', 'in_progress', 'done'];

  // ======================== INITIALIZATION ========================
  document.addEventListener('DOMContentLoaded', () => {
    loadTasks();
    loadStats();
    setupEventListeners();
    setupDragAndDrop();
    updateTagFilters();
  });

  function setupEventListeners() {
    // Search input
    const searchInput = document.getElementById('search-input');
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value.toLowerCase().trim();
      renderBoard();
    });

    // Priority filter
    document.getElementById('filter-priority').addEventListener('change', (e) => {
      filterPriority = e.target.value;
      renderBoard();
    });

    // Modal form submit
    document.getElementById('task-form').addEventListener('submit', handleSubmit);

    // Keyboard shortcuts
    document.addEventListener('keydown', handleKeyboardShortcuts);

    // Close modal on backdrop click
    document.querySelector('.modal-backdrop')?.addEventListener('click', closeModal);
  }

  function handleKeyboardShortcuts(e) {
    // 'n' → new task modal (not when focused on input/textarea/select)
    if (e.key === 'n' && !isInputFocused()) {
      e.preventDefault();
      openModal();
    }
    // '/' → focus search input
    if (e.key === '/' && !isInputFocused()) {
      e.preventDefault();
      document.getElementById('search-input').focus();
    }
    // Escape → close modal
    if (e.key === 'Escape') {
      closeModal();
    }
  }

  function isInputFocused() {
    const tag = document.activeElement?.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  // ======================== API CALLS ========================
  async function loadTasks() {
    try {
      const res = await fetch('/api/tasks');
      if (!res.ok) throw new Error('Failed to load tasks');
      tasks = await res.json();
      collectTags();
      renderBoard();
      updateStats();
    } catch (err) {
      showToast(err.message, 'error');
      console.error('loadTasks error:', err);
    }
  }

  async function createTask(data) {
    try {
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      if (!res.ok) throw new Error('Failed to create task');
      showToast('Task created successfully!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
      console.error('createTask error:', err);
    }
  }

  async function updateTask(id, data) {
    try {
      const res = await fetch(`/api/tasks/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      if (!res.ok) throw new Error('Failed to update task');
      showToast('Task updated successfully!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
      console.error('updateTask error:', err);
    }
  }

  async function deleteTask(id) {
    try {
      const res = await fetch(`/api/tasks/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete task');
      showToast('Task deleted', 'success');
    } catch (err) {
      showToast(err.message, 'error');
      console.error('deleteTask error:', err);
    }
  }

  async function moveTask(id, column) {
    try {
      const res = await fetch(`/api/tasks/${id}/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ column })
      });
      if (!res.ok) throw new Error('Failed to move task');
    } catch (err) {
      showToast(err.message, 'error');
      console.error('moveTask error:', err);
    }
  }

  async function logPomodoro(id) {
    try {
      const res = await fetch(`/api/tasks/${id}/pomodoro`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          focusMinutes: pomodoroTimer.focusMinutes,
          breakMinutes: pomodoroTimer.breakMinutes
        })
      });
      if (!res.ok) throw new Error('Failed to log pomodoro');
    } catch (err) {
      showToast(err.message, 'error');
      console.error('logPomodoro error:', err);
    }
  }

  async function loadStats() {
    try {
      const res = await fetch('/api/stats');
      if (!res.ok) throw new Error('Failed to load stats');
      const stats = await res.json();
      renderStats(stats);
    } catch (err) {
      console.error('loadStats error:', err);
    }
  }

  // ======================== RENDERING ========================
  function getFilteredTasks() {
    return tasks.filter((task) => {
      // Search filter
      if (searchQuery) {
        const searchIn = `${task.title} ${task.description || ''} ${(task.tags || []).join(' ')}`.toLowerCase();
        if (!searchIn.includes(searchQuery)) return false;
      }

      // Priority filter
      if (filterPriority && task.priority !== filterPriority) return false;

      // Tag filters
      if (filterTags.length > 0) {
        const taskTags = task.tags || [];
        if (!filterTags.some((tag) => taskTags.includes(tag))) return false;
      }

      return true;
    });
  }

  function renderBoard() {
    const filtered = getFilteredTasks();

    COLUMN_ORDER.forEach((column) => {
      const boardEl = document.getElementById(`board-${column}`);
      const countEl = document.getElementById(`count-${column}`);
      const columnTasks = filtered.filter((t) => t.status === column);

      countEl.textContent = columnTasks.length;

      if (columnTasks.length === 0) {
        boardEl.innerHTML = `<div class="empty-state">No tasks</div>`;
        return;
      }

      boardEl.innerHTML = columnTasks.map(renderTaskCard).join('');
    });

    // Re-setup drag events on new cards
    setupDragAndDrop();
  }

  function renderTaskCard(task) {
    const priorityClass = `priority-badge--${task.priority}`;
    const tagsHtml = (task.tags || [])
      .slice(0, 4)
      .map((tag) => `<span class="tag-badge">${escapeHtml(tag)}</span>`)
      .join('');

    return `
      <div class="task-card" draggable="true" data-task-id="${task.id}">
        <div class="task-card-title">${escapeHtml(task.title)}</div>
        ${task.description ? `<div class="task-card-desc">${escapeHtml(task.description)}</div>` : ''}
        <div class="task-card-meta">
          <span class="priority-badge ${priorityClass}">${task.priority}</span>
          ${tagsHtml}
        </div>
        <div class="task-card-actions">
          <button class="btn-icon-small" onclick="App.openModal('${task.id}')" title="Edit">✏️</button>
          <button class="btn-icon-small" onclick="App.deleteTaskCard('${task.id}')" title="Delete">🗑️</button>
        </div>
      </div>`;
  }

  function renderStats(stats) {
    const statTotal = document.getElementById('stat-total-tasks');
    const statDone = document.getElementById('stat-done');
    const statPomodoros = document.getElementById('stat-pomodoros');

    if (statTotal) statTotal.textContent = stats.totalTasks || 0;
    if (statDone) statDone.textContent = stats.tasksByColumn?.done || 0;
    if (statPomodoros) statPomodoros.textContent = stats.totalPomodoros || 0;
  }

  function updateStats() {
    const doneCount = tasks.filter((t) => t.status === 'done').length;
    document.getElementById('stat-total-tasks')?.textContent = tasks.length;
    document.getElementById('stat-done')?.textContent = doneCount;
  }

  function collectTags() {
    allTags.clear();
    tasks.forEach((task) => {
      (task.tags || []).forEach((tag) => allTags.add(tag));
    });
    updateTagFilters();
  }

  function updateTagFilters() {
    const container = document.getElementById('tag-filters');
    if (!container) return;

    const tagArray = Array.from(allTags).slice(0, 20); // limit to 20 tags
    container.innerHTML = tagArray.map((tag) => {
      const isActive = filterTags.includes(tag);
      return `<span class="tag-badge" style="cursor:pointer; ${isActive ? 'background-color:rgba(139,92,246,0.5);' : ''}" onclick="App.toggleTagFilter('${escapeHtml(tag)}')">${escapeHtml(tag)}</span>`;
    }).join('');
  }

  // ======================== DRAG AND DROP ========================
  let draggedTaskId = null;

  function setupDragAndDrop() {
    const cards = document.querySelectorAll('.task-card[draggable="true"]');
    const columns = document.querySelectorAll('.kanban-column');

    cards.forEach((card) => {
      card.addEventListener('dragstart', handleDragStart);
      card.addEventListener('dragend', handleDragEnd);
    });

    columns.forEach((col) => {
      col.addEventListener('dragover', handleDragOver);
      col.addEventListener('dragleave', handleDragLeave);
      col.addEventListener('drop', handleDrop);
    });
  }

  function handleDragStart(e) {
    draggedTaskId = e.currentTarget.dataset.taskId;
    e.currentTarget.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', draggedTaskId);
  }

  function handleDragEnd(e) {
    e.currentTarget.classList.remove('dragging');
    document.querySelectorAll('.kanban-column').forEach((col) => col.classList.remove('drag-over'));
    draggedTaskId = null;
  }

  function handleDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const column = e.currentTarget.closest('.kanban-column');
    if (column) column.classList.add('drag-over');
  }

  function handleDragLeave(e) {
    // Only remove highlight if we're leaving the column entirely
    const col = e.currentTarget;
    const relatedTarget = e.relatedTarget;
    if (!col.contains(relatedTarget)) {
      col.classList.remove('drag-over');
    }
  }

  function handleDrop(e) {
    e.preventDefault();
    const targetColumn = e.currentTarget.closest('.kanban-column');
    if (!targetColumn) return;

    targetColumn.classList.remove('drag-over');
    const column = targetColumn.dataset.column;
    const taskId = e.dataTransfer.getData('text/plain') || draggedTaskId;

    if (taskId && column) {
      moveTask(taskId, column).then(() => loadTasks());
    }
  }

  // ======================== MODAL ========================
  function openModal(taskId = null) {
    const overlay = document.getElementById('modal-overlay');
    const titleEl = document.getElementById('modal-title');
    const idInput = document.getElementById('modal-task-id');
    const submitBtn = document.getElementById('modal-submit-btn');

    if (taskId) {
      // Edit mode
      const task = tasks.find((t) => t.id === taskId);
      if (!task) return;

      titleEl.textContent = 'Edit Task';
      idInput.value = task.id;
      document.getElementById('task-title').value = task.title || '';
      document.getElementById('task-description').value = task.description || '';
      document.getElementById('task-priority').value = task.priority || 'medium';
      document.getElementById('task-status').value = task.status || 'todo';
      document.getElementById('task-tags').value = (task.tags || []).join(', ');
      submitBtn.textContent = 'Update Task';
    } else {
      // Create mode
      titleEl.textContent = 'New Task';
      idInput.value = '';
      document.getElementById('task-title').value = '';
      document.getElementById('task-description').value = '';
      document.getElementById('task-priority').value = 'medium';
      document.getElementById('task-status').value = 'todo';
      document.getElementById('task-tags').value = '';
      submitBtn.textContent = 'Create Task';
    }

    overlay.classList.add('active');
  }

  function closeModal() {
    const overlay = document.getElementById('modal-overlay');
    if (overlay) overlay.classList.remove('active');
  }

  async function handleSubmit(e) {
    e.preventDefault();

    const id = document.getElementById('modal-task-id').value;
    const title = document.getElementById('task-title').value.trim();
    const description = document.getElementById('task-description').value.trim();
    const priority = document.getElementById('task-priority').value;
    const status = document.getElementById('task-status').value;
    const tagsStr = document.getElementById('task-tags').value.trim();
    const tags = tagsStr ? tagsStr.split(',').map((t) => t.trim()).filter(Boolean) : [];

    if (!title) {
      showToast('Title is required', 'error');
      return;
    }

    if (id) {
      // Update existing task
      await updateTask(id, { title, description, priority, status, tags });
    } else {
      // Create new task
      await createTask({ title, description, priority, status, tags });
    }

    closeModal();
    loadTasks();
  }

  async function deleteTaskCard(taskId) {
    if (!confirm('Are you sure you want to delete this task?')) return;
    await deleteTask(taskId);
    loadTasks();
  }

  // ======================== POMODORO TIMER ========================
  function startTimer() {
    if (pomodoroTimer.isRunning) return;

    pomodoroTimer.isRunning = true;
    document.getElementById('btn-start').style.display = 'none';
    document.getElementById('btn-pause').style.display = '';

    pomodoroTimer.intervalId = setInterval(() => {
      pomodoroTimer.minutesRemaining--;

      if (pomodoroTimer.minutesRemaining < 0) {
        handlePomodoroComplete();
      } else {
        updateTimerDisplay();
      }
    }, 1000);
  }

  function pauseTimer() {
    pomodoroTimer.isRunning = false;
    clearInterval(pomodoroTimer.intervalId);
    document.getElementById('btn-start').style.display = '';
    document.getElementById('btn-pause').style.display = 'none';
  }

  function resetTimer() {
    pauseTimer();
    pomodoroTimer.mode = 'focus';
    pomodoroTimer.minutesRemaining = pomodoroTimer.focusMinutes;
    updateTimerDisplay();
  }

  function handlePomodoroComplete() {
    clearInterval(pomodoroTimer.intervalId);
    pomodoroTimer.isRunning = false;
    document.getElementById('btn-start').style.display = '';
    document.getElementById('btn-pause').style.display = 'none';

    if (pomodoroTimer.mode === 'focus') {
      // Switch to break mode
      pomodoroTimer.mode = 'break';
      pomodoroTimer.minutesRemaining = pomodoroTimer.breakMinutes;
      updateTimerDisplay();
      showToast(`Focus session complete! Time for a ${pomodoroTimer.breakMinutes}min break.`, 'success');
    } else {
      // Break is over — log pomodoro and switch back to focus
      if (activeTaskId) {
        logPomodoro(activeTaskId);
      }
      pomodoroTimer.mode = 'focus';
      pomodoroTimer.minutesRemaining = pomodoroTimer.focusMinutes;
      updateTimerDisplay();
      showToast('Break over! Ready for another focus session?', 'success');
    }
  }

  function updateTimerDisplay() {
    const displayEl = document.getElementById('timer-time');
    const labelEl = document.getElementById('timer-mode-label');
    const taskNameEl = document.getElementById('active-task-name');

    if (displayEl) {
      const mins = Math.floor(pomodoroTimer.minutesRemaining / 60);
      const secs = pomodoroTimer.minutesRemaining % 60;
      displayEl.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }

    if (labelEl) {
      labelEl.textContent = pomodoroTimer.mode === 'focus' ? 'FOCUS' : 'BREAK';
      labelEl.className = `timer-mode ${pomodoroTimer.mode === 'break' ? 'break' : ''}`;
    }

    if (taskNameEl) {
      const task = tasks.find((t) => t.id === activeTaskId);
      taskNameEl.textContent = task ? `"${task.title}"` : 'No active task';
    }
  }

  function updateSettings() {
    pomodoroTimer.focusMinutes = parseInt(document.getElementById('focus-minutes-input').value, 10) || 25;
    pomodoroTimer.breakMinutes = parseInt(document.getElementById('break-minutes-input').value, 10) || 5;

    if (!pomodoroTimer.isRunning && pomodoroTimer.mode === 'focus') {
      pomodoroTimer.minutesRemaining = pomodoroTimer.focusMinutes;
      updateTimerDisplay();
    } else if (!pomodoroTimer.isRunning && pomodoroTimer.mode === 'break') {
      pomodoroTimer.minutesRemaining = pomodoroTimer.breakMinutes;
      updateTimerDisplay();
    }
  }

  // ======================== FILTERS ========================
  function toggleTagFilter(tag) {
    const idx = filterTags.indexOf(tag);
    if (idx > -1) {
      filterTags.splice(idx, 1);
    } else {
      filterTags.push(tag);
    }
    updateTagFilters();
    renderBoard();
  }

  // ======================== TOAST NOTIFICATIONS ========================
  function showToast(message, type = 'success') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 300ms ease';
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

  // ======================== UTILITY ========================
  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ======================== PUBLIC API ========================
  return {
    openModal,
    closeModal,
    deleteTaskCard,
    toggleTagFilter,
    startTimer,
    pauseTimer,
    resetTimer,
    updateSettings,
    loadTasks,
    createTask,
    updateTask,
    deleteTask,
    moveTask,
    logPomodoro,
    loadStats
  };
})();
