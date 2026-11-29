(() => {
  "use strict";

  const STATUSES = ["todo", "in_progress", "done"];
  const PRIORITIES = ["low", "medium", "high"];
  const FOCUS_SECONDS = 25 * 60;
  const BREAK_SECONDS = 5 * 60;
  const STORAGE_KEY = "pomo_active_task";

  const state = {
    tasks: [],
    stats: null,
    search: "",
    priority: "all",
    tags: new Set(), // selected tags (empty = all)
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  // ---------- API ----------
  async function api(path, options = {}) {
    const res = await fetch("/api" + path, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    let data = null;
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
  }

  const fetchTasks = () => api("/tasks").then(d => d.tasks || []);
  const fetchStats = () => api("/stats");

  // ---------- Toast ----------
  function toast(message, type = "info") {
    const container = $("#toast-container");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => { el.classList.add("fade-out"); setTimeout(() => el.remove(), 350); }, 3200);
  }

  // ---------- Rendering ----------
  function allTags() {
    const s = new Set();
    state.tasks.forEach(t => (t.tags || []).forEach(tag => s.add(tag)));
    return [...s].sort();
  }

  function filteredTasks() {
    const q = state.search.trim().toLowerCase();
    return state.tasks.filter(t => {
      if (state.priority !== "all" && t.priority !== state.priority) return false;
      if (state.tags.size && !(t.tags || []).some(tag => state.tags.has(tag))) return false;
      if (q && !(t.title + " " + (t.description || "") + " " + (t.tags || []).join(" ")).toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderStats(stats) {
    $("#stat-total").textContent = stats?.total ?? state.tasks.length;
    $("#stat-done").textContent = stats?.done ?? state.tasks.filter(t => t.status === "done").length;
    $("#stat-pomodoros").textContent = stats?.pomodoros ?? state.tasks.reduce((a, t) => a + (t.pomodoros || 0), 0);
  }

  function renderTagFilters() {
    const wrap = $("#tag-filters");
    wrap.innerHTML = "";
    const all = document.createElement("button");
    all.className = "chip" + (state.tags.size === 0 ? " active" : "");
    all.textContent = "all";
    all.addEventListener("click", () => { state.tags.clear(); renderAll(); });
    wrap.appendChild(all);
    allTags().forEach(tag => {
      const btn = document.createElement("button");
      btn.className = "chip" + (state.tags.has(tag) ? " active" : "");
      btn.textContent = "#" + tag;
      btn.addEventListener("click", () => {
        if (state.tags.has(tag)) state.tags.delete(tag); else state.tags.add(tag);
        renderAll();
      });
      wrap.appendChild(btn);
    });
  }

  function cardEl(task) {
    const el = document.createElement("article");
    el.className = "card";
    el.draggable = true;
    el.dataset.id = task.id;
    el.dataset.priority = task.priority || "medium";

    const h4 = document.createElement("h4");
    h4.textContent = task.title;
    el.appendChild(h4);

    if (task.description) {
      const p = document.createElement("p");
      p.textContent = task.description;
      el.appendChild(p);
    }

    if (task.tags && task.tags.length) {
      const tags = document.createElement("div");
      tags.className = "card-tags";
      task.tags.forEach(t => { const s = document.createElement("span"); s.className = "tag"; s.textContent = "#" + t; tags.appendChild(s); });
      el.appendChild(tags);
    }

    const meta = document.createElement("div");
    meta.className = "card-meta";
    const pomo = document.createElement("span");
    pomo.className = "pomo-badge";
    pomo.textContent = `🍅 ${task.pomodoros || 0}`;
    const actions = document.createElement("div");
    actions.className = "card-actions";
    const editBtn = document.createElement("button");
    editBtn.className = "icon-btn"; editBtn.textContent = "✎"; editBtn.title = "Edit";
    editBtn.addEventListener("click", () => openModal(task));
    const delBtn = document.createElement("button");
    delBtn.className = "icon-btn danger"; delBtn.textContent = "🗑"; delBtn.title = "Delete";
    delBtn.addEventListener("click", () => deleteTask(task));
    actions.append(editBtn, delBtn);
    meta.append(pomo, actions);
    el.appendChild(meta);

    el.addEventListener("dragstart", e => {
      e.dataTransfer.setData("text/plain", String(task.id));
      e.dataTransfer.effectAllowed = "move";
      setTimeout(() => el.classList.add("dragging"), 0);
    });
    el.addEventListener("dragend", () => el.classList.remove("dragging"));
    el.addEventListener("click", () => {
      const sel = $("#pomodoro-task-select");
      if (sel && task.status !== "done") { sel.value = String(task.id); setActivePomodoroTask(String(task.id)); }
    });

    return el;
  }

  function renderBoard() {
    const board = $("#board");
    const visible = filteredTasks();
    board.innerHTML = "";
    STATUSES.forEach(status => {
      const col = document.createElement("div");
      col.className = "column";
      col.dataset.status = status;
      const tasksHere = visible.filter(t => t.status === status);
      const head = document.createElement("div");
      head.className = "column-head";
      const label = status === "in_progress" ? "In Progress" : status.charAt(0).toUpperCase() + status.slice(1);
      head.innerHTML = `<h3>${label}</h3><span class="count">${tasksHere.length}</span>`;
      const list = document.createElement("div");
      list.className = "card-list";
      if (tasksHere.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "No tasks yet — drag one here or create a new task.";
        list.appendChild(empty);
      } else {
        tasksHere.forEach(t => list.appendChild(cardEl(t)));
      }
      col.append(head, list);

      col.addEventListener("dragover", e => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; col.classList.add("drag-over"); });
      col.addEventListener("dragleave", e => { if (!col.contains(e.relatedTarget)) col.classList.remove("drag-over"); });
      col.addEventListener("drop", async e => {
        e.preventDefault(); col.classList.remove("drag-over");
        const id = e.dataTransfer.getData("text/plain");
        if (!id) return;
        const task = state.tasks.find(t => String(t.id) === String(id));
        if (!task || task.status === status) return;
        try { await moveTask(id, status); } catch (err) { toast(err.message, "error"); }
      });

      board.appendChild(col);
    });
  }

  function renderPomodoroSelect() {
    const sel = $("#pomodoro-task-select");
    const nonDone = state.tasks.filter(t => t.status !== "done");
    const current = sel.value || localStorage.getItem(STORAGE_KEY) || "";
    sel.innerHTML = "";
    if (nonDone.length === 0) {
      const opt = document.createElement("option");
      opt.value = ""; opt.textContent = "No active tasks";
      sel.appendChild(opt);
    } else {
      nonDone.forEach(t => {
        const opt = document.createElement("option");
        opt.value = String(t.id); opt.textContent = t.title;
        sel.appendChild(opt);
      });
      if (nonDone.some(t => String(t.id) === current)) sel.value = current;
      else { sel.value = String(nonDone[0].id); localStorage.setItem(STORAGE_KEY, sel.value); }
    }
  }

  function renderAll() {
    renderStats(state.stats);
    renderTagFilters();
    renderBoard();
    renderPomodoroSelect();
  }

  async function refresh({ toastErrors = true } = {}) {
    try {
      const [tasks, stats] = await Promise.all([fetchTasks(), fetchStats().catch(() => null)]);
      state.tasks = tasks;
      state.stats = stats;
    } catch (err) {
      if (toastErrors) toast(`Failed to load: ${err.message}`, "error");
      return;
    }
    renderAll();
  }

  // ---------- Mutations ----------
  async function moveTask(id, status) {
    const data = await api(`/tasks/${id}/move`, { method: "POST", body: JSON.stringify({ status }) });
    await refresh();
  }

  async function deleteTask(task) {
    if (!confirm(`Delete "${task.title}"?`)) return;
    try { await api(`/tasks/${task.id}`, { method: "DELETE" }); toast("Task deleted", "success"); await refresh(); }
    catch (err) { toast(err.message, "error"); }
  }

  // ---------- Modal ----------
  let editingId = null;
  const backdrop = $("#modal-backdrop");
  const form = $("#task-form");

  function openModal(task = null) {
    editingId = task ? task.id : null;
    $("#modal-title").textContent = task ? "Edit Task" : "New Task";
    $("#form-title").value = task?.title || "";
    $("#form-description").value = task?.description || "";
    $("#form-priority").value = task?.priority || "medium";
    $("#form-tags").value = (task?.tags || []).join(", ");
    $("#form-error").hidden = true;
    backdrop.hidden = false;
    setTimeout(() => $("#form-title").focus(), 50);
  }
  function closeModal() { backdrop.hidden = true; editingId = null; }

  form.addEventListener("submit", async e => {
    e.preventDefault();
    const title = $("#form-title").value.trim();
    const description = $("#form-description").value.trim();
    const priority = $("#form-priority").value;
    const tags = $("#form-tags").value.split(",").map(s => s.trim()).filter(Boolean);
    const err = $("#form-error");
    if (!title) { err.textContent = "Title is required."; err.hidden = false; return; }
    try {
      const payload = { title, description: description || undefined, priority, tags };
      if (editingId) {
        await api(`/tasks/${editingId}`, { method: "PATCH", body: JSON.stringify(payload) });
        toast("Task updated", "success");
      } else {
        await api("/tasks", { method: "POST", body: JSON.stringify(payload) });
        toast("Task created", "success");
      }
      closeModal(); await refresh();
    } catch (err2) { err.textContent = err2.message; err.hidden = false; }
  });

  $("#new-task-btn").addEventListener("click", () => openModal());
  $("#modal-cancel").addEventListener("click", closeModal);
  backdrop.addEventListener("click", e => { if (e.target === backdrop) closeModal(); });

  // ---------- Filters ----------
  $("#search-input").addEventListener("input", e => { state.search = e.target.value; renderBoard(); });
  $("#priority-filter").addEventListener("change", e => { state.priority = e.target.value; renderBoard(); });

  // ---------- Pomodoro timer ----------
  const pomo = { phase: "focus", remaining: FOCUS_SECONDS, total: FOCUS_SECONDS, running: false, interval: null };
  const ring = $("#timer-ring"), timerText = $("#timer-text"), phaseLabel = $("#phase-label");

  function fmt(s) { const m = Math.floor(s / 60), sec = s % 60; return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`; }
  function renderTimer() {
    timerText.textContent = fmt(pomo.remaining);
    const pct = pomo.total > 0 ? (pomo.remaining / pomo.total) * 100 : 0;
    ring.style.setProperty("--pct", `${pct}%`);
    phaseLabel.textContent = pomo.phase === "focus" ? "Focus" : "Break";
    ring.classList.toggle("break", pomo.phase === "break");
  }
  function setPhase(phase) {
    pomo.phase = phase;
    pomo.total = phase === "focus" ? FOCUS_SECONDS : BREAK_SECONDS;
    pomo.remaining = pomo.total;
    renderTimer();
  }
  function tick() {
    if (!pomo.running) return;
    pomo.remaining--;
    renderTimer();
    if (pomo.remaining <= 0) {
      pomo.running = false;
      clearInterval(pomo.interval);
      pomo.interval = null;
      if (pomo.phase === "focus") {
        handleFocusComplete();
      } else {
        setPhase("focus");
        if (Notification.permission === "granted") new Notification("Break complete", { body: "Time to focus!" });
      }
    }
  }
  function startTimer() { if (pomo.running) return; pomo.running = true; pomo.interval = setInterval(tick, 1000); }
  function pauseTimer() { pomo.running = false; clearInterval(pomo.interval); pomo.interval = null; }
  function resetTimer() { pauseTimer(); setPhase(pomo.phase); }

  async function handleFocusComplete() {
    const taskId = localStorage.getItem(STORAGE_KEY);
    if (taskId && state.tasks.some(t => String(t.id) === taskId)) {
      try {
        await api(`/tasks/${taskId}/pomodoro`, { method: "POST", body: JSON.stringify({}) });
        toast("🍅 Pomodoro recorded! Break time.", "success");
        if (Notification.permission === "granted") new Notification("Focus complete", { body: "Pomodoro recorded — take a 5 min break." });
        await refresh();
      } catch (err) { toast(`Pomodoro failed: ${err.message}`, "error"); }
    } else {
      toast("Focus complete — no task selected.", "info");
    }
    setPhase("break");
  }

  $("#timer-start").addEventListener("click", startTimer);
  $("#timer-pause").addEventListener("click", pauseTimer);
  $("#timer-reset").addEventListener("click", resetTimer);
  if (Notification.permission === "default") Notification.requestPermission();

  function setActivePomodoroTask(id) { localStorage.setItem(STORAGE_KEY, id || ""); }
  $("#pomodoro-task-select").addEventListener("change", e => setActivePomodoroTask(e.target.value));

  // ---------- Keyboard shortcuts ----------
  document.addEventListener("keydown", e => {
    const target = e.target;
    const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
    if (e.key === "Escape" && !backdrop.hidden) { closeModal(); return; }
    if (typing) return;
    if (e.key === "n" || e.key === "N") { e.preventDefault(); openModal(); }
    else if (e.key === "/") { e.preventDefault(); $("#search-input").focus(); }
  });

  // break ring accent
  const style = document.createElement("style");
  style.textContent = "#timer-ring.break { background: conic-gradient(var(--done) var(--pct, 100%), rgba(255,255,255,.08) 0); }";
  document.head.appendChild(style);

  renderTimer();
  refresh();
})();
