import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore,
  doc,
  onSnapshot,
  setDoc,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBlts9y2ygofcakFMmiXfwX2K7rAsdF1R0",
  authDomain: "daily-track-56bf6.firebaseapp.com",
  projectId: "daily-track-56bf6",
  storageBucket: "daily-track-56bf6.firebasestorage.app",
  messagingSenderId: "758437704510",
  appId: "1:758437704510:web:f6f7e1bcb5570225aa726f",
  measurementId: "G-ERB3X87W2K",
};

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);
const googleProvider = new GoogleAuthProvider();

const LOCAL_STORAGE_KEY = "reset_dopamine_state_v1";
const BASE_TITLE = "ResetDopamine — Cai nghiện Dopamine nhanh & Đếm ngày không Goon";

const MILESTONES = [
  { days: 1, title: "Khởi đầu", desc: "24 giờ đầu tiên tỉnh táo" },
  { days: 3, title: "Vượt bão đầu", desc: "Vượt qua đỉnh thèm 72h" },
  { days: 7, title: "1 Tuần sạch sẽ", desc: "Năng lượng bắt đầu ổn định" },
  { days: 14, title: "Tái thiết lập", desc: "Thụ thể Dopamine nhạy lại" },
  { days: 30, title: "1 Tháng làm chủ", desc: "Thói quen mới hình thành" },
  { days: 60, title: "Tâm trí vững vàng", desc: "Tập trung sâu rõ rệt" },
  { days: 90, title: "Reboot hoàn toàn", desc: "Tự do khỏi lệ thuộc" },
];

const PRIORITY_META = {
  high: { label: "Cao", cls: "prio-high", next: "medium" },
  medium: { label: "Trung bình", cls: "prio-medium", next: "low" },
  low: { label: "Thấp", cls: "prio-low", next: "high" },
};

let currentUser = null;
let appState = null;

// Focus timer & Session Intention state
let focusTargetSeconds = 25 * 60;
let focusRemaining = 25 * 60;
let focusEndTime = null;
let focusInterval = null;
let activeIntention = "";
let lastBestSaveMs = 0;

// Priority Tasks state
let activeTaskScope = "day";
let draggedTaskId = null;

// Audio noise & chime state (Web Audio API, 100% offline)
let audioCtx = null;
let noiseSource = null;
let noiseGain = null;

// Panic overlay state
let panicTimerInterval = null;
let breathInterval = null;
let pendingPanicAutoOpen = new URLSearchParams(window.location.search).get("panic") === "1";

const $ = (id) => document.getElementById(id);

function makeId(prefix = "id") {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), 2800);
}

function getLocalIsoString(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

function getLocalDateString(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function defaultState() {
  const nowIso = getLocalIsoString();
  return {
    no_goon: {
      start_time: nowIso,
      best_streak_seconds: 0,
      urges_resisted: 0,
      relapses: [],
    },
    social_detox: {
      start_time: nowIso,
      best_streak_seconds: 0,
      urges_resisted: 0,
      daily_goal_minutes: 30,
      relapses: [],
    },
    why_i_started:
      "Lấy lại sự tập trung, năng lượng và quyền kiểm soát cuộc sống của chính mình.",
    focus_daily_goal_minutes: 90,
    focus_sessions: [],
    checkins: [],
    parking_lot: [],
    tasks: [],
  };
}

function mergeWithDefault(data) {
  const base = defaultState();
  if (!data || typeof data !== "object") return base;
  const merged = {
    ...base,
    ...data,
    no_goon: { ...base.no_goon, ...(data.no_goon || {}) },
    social_detox: { ...base.social_detox, ...(data.social_detox || {}) },
    focus_daily_goal_minutes: Number(data.focus_daily_goal_minutes) || 90,
    focus_sessions: Array.isArray(data.focus_sessions) ? data.focus_sessions : [],
    checkins: Array.isArray(data.checkins) ? data.checkins : [],
    parking_lot: Array.isArray(data.parking_lot) ? data.parking_lot : [],
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
  };
  delete merged.healthy_actions_count;
  delete merged.healthy_activities;
  return merged;
}

let unsubscribeSnapshot = null;

function maybeOpenPendingPanic() {
  if (pendingPanicAutoOpen && appState) {
    pendingPanicAutoOpen = false;
    startPanicMode();
  }
}

async function loadState() {
  if (unsubscribeSnapshot) {
    unsubscribeSnapshot();
    unsubscribeSnapshot = null;
  }

  if (currentUser) {
    const ref = doc(db, "users", currentUser.uid);
    unsubscribeSnapshot = onSnapshot(
      ref,
      async (snap) => {
        if (snap.exists()) {
          appState = mergeWithDefault(snap.data());
          try {
            localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(appState));
          } catch (_) {}
        } else {
          const localRaw = localStorage.getItem(LOCAL_STORAGE_KEY);
          appState = localRaw ? mergeWithDefault(JSON.parse(localRaw)) : defaultState();
          await setDoc(ref, appState);
        }
        renderAll();
        maybeOpenPendingPanic();
      },
      (err) => {
        console.error("Firestore realtime sync error:", err);
        showToast("Lỗi đồng bộ Cloud, đang dùng bản cục bộ.");
        try {
          const localRaw = localStorage.getItem(LOCAL_STORAGE_KEY);
          appState = localRaw ? mergeWithDefault(JSON.parse(localRaw)) : defaultState();
        } catch {
          appState = defaultState();
        }
        renderAll();
        maybeOpenPendingPanic();
      }
    );
    return;
  }

  try {
    const localRaw = localStorage.getItem(LOCAL_STORAGE_KEY);
    appState = localRaw ? mergeWithDefault(JSON.parse(localRaw)) : defaultState();
  } catch {
    appState = defaultState();
  }
  renderAll();
  maybeOpenPendingPanic();
}

async function saveState() {
  if (!appState) return;
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(appState));
  } catch (_) {}

  if (currentUser) {
    try {
      const ref = doc(db, "users", currentUser.uid);
      await setDoc(ref, appState);
    } catch (err) {
      console.error("Firestore save error:", err);
      showToast("Không thể đồng bộ lên Cloud!");
    }
  }
}

function formatDuration(totalSec) {
  const safe = Math.max(0, Math.floor(totalSec));
  const days = Math.floor(safe / 86400);
  const hrs = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return {
    days,
    hms: `${pad(hrs)} giờ : ${pad(mins)} phút : ${pad(secs)} giây`,
  };
}

function formatBest(totalSec) {
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  if (d > 0) return `${d} ngày ${h} giờ`;
  return `${h} giờ`;
}

function getElapsedSeconds(startIso) {
  const startMs = new Date(startIso).getTime();
  if (Number.isNaN(startMs)) return 0;
  return Math.max(0, Math.floor((Date.now() - startMs) / 1000));
}

function switchTab(tabName) {
  document.querySelectorAll(".tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${tabName}`);
  });
}

function updateCounters() {
  if (!appState) return;

  const ngSec = getElapsedSeconds(appState.no_goon.start_time);
  const ngFmt = formatDuration(ngSec);
  $("nogoon-days").textContent = ngFmt.days;
  $("nogoon-hms").textContent = ngFmt.hms;

  let bestUpdated = false;
  if (ngSec > (appState.no_goon.best_streak_seconds || 0)) {
    appState.no_goon.best_streak_seconds = ngSec;
    bestUpdated = true;
  }
  $("nogoon-best").textContent = formatBest(appState.no_goon.best_streak_seconds || 0);
  $("nogoon-urges").textContent = `${appState.no_goon.urges_resisted || 0} lần`;

  const ngDaysFloat = ngSec / 86400;
  let currentRank = "Khởi đầu";
  let nextMilestone = MILESTONES[0];
  let prevDays = 0;

  for (let i = 0; i < MILESTONES.length; i++) {
    if (ngDaysFloat >= MILESTONES[i].days) {
      currentRank = MILESTONES[i].title;
      prevDays = MILESTONES[i].days;
      nextMilestone = MILESTONES[i + 1] || null;
    } else {
      nextMilestone = MILESTONES[i];
      break;
    }
  }

  $("nogoon-rank").textContent = `Cấp độ: ${currentRank}`;
  if (nextMilestone) {
    const span = nextMilestone.days - prevDays;
    const pct = Math.min(100, Math.max(0, ((ngDaysFloat - prevDays) / span) * 100));
    $("nogoon-progress").style.width = `${pct.toFixed(1)}%`;
    $("nogoon-next-label").textContent = `Mục tiêu tiếp: ${nextMilestone.days} ngày (${nextMilestone.title})`;
  } else {
    $("nogoon-progress").style.width = "100%";
    $("nogoon-next-label").textContent = "Đã đạt toàn bộ cột mốc!";
  }

  if (bestUpdated && Date.now() - lastBestSaveMs >= 60000) {
    lastBestSaveMs = Date.now();
    saveState();
  }
}

function renderProductivityOverview() {
  const today = getLocalDateString();
  const sessions = appState.focus_sessions || [];
  const todaySessions = sessions.filter((s) => (s.time || "").startsWith(today));
  const todayMins = todaySessions.reduce((sum, s) => sum + (s.minutes || 0), 0);
  const goalMins = appState.focus_daily_goal_minutes || 90;
  const pct = Math.min(100, Math.round((todayMins / goalMins) * 100));

  const dayTasks = (appState.tasks || []).filter((t) => t.scope === "day");
  const doneDayTasks = dayTasks.filter((t) => t.done).length;

  $("prod-focus-mins").textContent = todayMins;
  $("prod-focus-sub").textContent = `${todaySessions.length} phiên Deep Focus hôm nay`;
  $("prod-goal-label").textContent = `${todayMins} / ${goalMins} phút (${pct}%)`;
  $("prod-progress").style.width = `${pct}%`;
  $("prod-goal-select").value = String(goalMins);
  $("prod-tasks-done").textContent = `${doneDayTasks} / ${dayTasks.length} việc`;
  $("prod-total-sessions").textContent = `${sessions.length} phiên`;
}

function renderMilestones() {
  const ngDays = getElapsedSeconds(appState.no_goon.start_time) / 86400;
  const grid = $("milestones-grid");
  grid.innerHTML = MILESTONES.map((m) => {
    const unlocked = ngDays >= m.days;
    return `
      <div class="milestone-item ${unlocked ? "unlocked" : ""}">
        <strong>${unlocked ? "✅" : "🔒"} ${m.days} ngày — ${m.title}</strong>
        <span>${m.desc}</span>
      </div>
    `;
  }).join("");
}

function sendTaskToFocus(title) {
  if (focusInterval || activeIntention) {
    showToast("Phiên hiện tại đang khóa mục tiêu. Hãy kết thúc hoặc đặt lại trước!");
    return;
  }
  $("focus-intention-input").value = title;
  switchTab("focus");
  window.scrollTo({ top: 0, behavior: "smooth" });
  showToast("Đã chọn mục tiêu phiên! Bấm Bắt đầu để khóa.");
}

function renderDashboardTopTasks() {
  const container = $("dashboard-top-tasks");
  const activeDayTasks = (appState.tasks || []).filter((t) => t.scope === "day" && !t.done);
  const top3 = activeDayTasks.slice(0, 3);

  if (top3.length === 0) {
    container.innerHTML = `<p class="muted" style="margin:0;">Chưa có việc ưu tiên nào cho hôm nay. Hãy thêm việc ở tab <strong>Việc ưu tiên</strong>.</p>`;
    return;
  }

  container.innerHTML = top3
    .map((t, idx) => {
      const prio = PRIORITY_META[t.priority] || PRIORITY_META.medium;
      return `
        <div class="top-task-row">
          <span class="rank-badge rank-top">#${idx + 1}</span>
          <input class="task-check dash-task-check" type="checkbox" data-id="${t.id}" aria-label="Đánh dấu hoàn thành" />
          <span class="task-title">${escapeHtml(t.title)}</span>
          <span class="priority-pill ${prio.cls}" style="cursor:default;">${prio.label}</span>
          <button class="icon-btn focus-link dash-task-focus" data-id="${t.id}" type="button">🎯 Focus</button>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll(".dash-task-check").forEach((cb) => {
    cb.addEventListener("change", async () => {
      const task = appState.tasks.find((t) => t.id === cb.dataset.id);
      if (!task) return;
      task.done = cb.checked;
      task.completed_at = cb.checked ? getLocalIsoString() : null;
      await saveState();
      renderAll();
      showToast("Tuyệt vời! Đã hoàn thành 1 việc ưu tiên.");
    });
  });

  container.querySelectorAll(".dash-task-focus").forEach((btn) => {
    btn.addEventListener("click", () => {
      const task = appState.tasks.find((t) => t.id === btn.dataset.id);
      if (task) sendTaskToFocus(task.title);
    });
  });
}

function renderIntentionQuickPicks() {
  const wrap = $("intention-quick-picks");
  const topDay = (appState.tasks || []).filter((t) => t.scope === "day" && !t.done).slice(0, 3);
  if (topDay.length === 0) {
    wrap.innerHTML = "";
    return;
  }

  wrap.innerHTML = topDay
    .map(
      (t, i) => `
      <button class="quick-pick-chip" type="button" data-title="${escapeHtml(t.title)}" title="Chọn làm mục tiêu phiên">
        #${i + 1}: ${escapeHtml(t.title)}
      </button>
    `
    )
    .join("");

  wrap.querySelectorAll(".quick-pick-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      $("focus-intention-input").value = chip.dataset.title;
      $("focus-intention-input").classList.remove("input-error");
    });
  });
}

function renderTodaySessions() {
  const today = getLocalDateString();
  const listEl = $("today-sessions-list");
  const sessions = (appState.focus_sessions || [])
    .filter((s) => (s.time || "").startsWith(today))
    .slice()
    .reverse();

  const totalMins = sessions.reduce((sum, s) => sum + (s.minutes || 0), 0);
  $("today-sessions-summary").textContent = `${sessions.length} phiên • ${totalMins} phút`;

  if (sessions.length === 0) {
    listEl.innerHTML = `<p class="muted" style="margin:0;">Chưa có phiên Deep Focus nào hôm nay. Hãy khóa 1 mục tiêu và bắt đầu!</p>`;
    return;
  }

  listEl.innerHTML = sessions
    .map((s, idx) => {
      const hhmm = (s.time || "").slice(11, 16) || "--:--";
      const completed = s.completed !== false;
      const intentionText = s.intention ? escapeHtml(s.intention) : "Tập trung sâu (không ghi mục tiêu)";
      const keyAttr = s.id ? `data-id="${s.id}"` : `data-time="${escapeHtml(s.time || "")}"`;
      return `
        <div class="session-item">
          <div class="session-info">
            <div class="session-intention">${intentionText}</div>
            <div class="session-meta">
              🕒 ${hhmm} &bull; ⏱️ ${s.minutes || 0} phút${s.early_finish ? " (xong sớm)" : ""}
            </div>
          </div>
          <div class="session-actions">
            <button class="session-status-btn ${completed ? "" : "pending"} session-toggle-btn" ${keyAttr} data-idx="${idx}" type="button">
              ${completed ? "✅ Đạt mục tiêu" : "⏳ Chưa xong"}
            </button>
            <button class="icon-btn danger session-del-btn" ${keyAttr} type="button" title="Xóa phiên này">&times;</button>
          </div>
        </div>
      `;
    })
    .join("");

  const findSessionByBtn = (btn) => {
    if (btn.dataset.id) {
      return appState.focus_sessions.findIndex((s) => s.id === btn.dataset.id);
    }
    return appState.focus_sessions.findIndex((s) => s.time === btn.dataset.time);
  };

  listEl.querySelectorAll(".session-toggle-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = findSessionByBtn(btn);
      if (idx < 0) return;
      const cur = appState.focus_sessions[idx].completed !== false;
      appState.focus_sessions[idx].completed = !cur;
      await saveState();
      renderTodaySessions();
    });
  });

  listEl.querySelectorAll(".session-del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = findSessionByBtn(btn);
      if (idx < 0) return;
      appState.focus_sessions.splice(idx, 1);
      await saveState();
      renderTodaySessions();
      renderProductivityOverview();
      renderHeatmapAndLogs();
      showToast("Đã xóa phiên khỏi nhật ký.");
    });
  });
}

function renderParkingLot() {
  const items = appState.parking_lot || [];
  const pending = items.filter((p) => !p.done).slice().reverse();
  const done = items.filter((p) => p.done).slice().reverse();
  const ordered = [...pending, ...done];

  $("parking-pending-count").textContent = pending.length;
  const listEl = $("parking-list");

  if (ordered.length === 0) {
    listEl.innerHTML = `<p class="muted" style="margin:4px 0;">Bãi đậu đang trống. Mọi xung lực xao nhãng nảy ra khi Deep Focus hãy gửi tạm vào đây.</p>`;
    return;
  }

  listEl.innerHTML = ordered
    .map((item) => {
      const hhmm = (item.created_at || "").slice(11, 16);
      return `
        <div class="parking-item ${item.done ? "done" : ""}">
          <div class="parking-main">
            <div class="parking-text">${escapeHtml(item.text)}</div>
            ${hhmm ? `<div class="parking-time">Đậu lúc ${hhmm}</div>` : ""}
          </div>
          <div class="parking-actions">
            <button class="icon-btn park-toggle-btn" data-id="${item.id}" type="button" title="${item.done ? "Đánh dấu chưa xong" : "Đã xử lý"}">
              ${item.done ? "↺" : "✓"}
            </button>
            <button class="icon-btn focus-link park-promote-btn" data-id="${item.id}" type="button" title="Chuyển thành việc cần làm hôm nay">
              &rarr; Việc
            </button>
            <button class="icon-btn danger park-del-btn" data-id="${item.id}" type="button" title="Xóa">&times;</button>
          </div>
        </div>
      `;
    })
    .join("");

  listEl.querySelectorAll(".park-toggle-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const item = appState.parking_lot.find((p) => p.id === btn.dataset.id);
      if (!item) return;
      item.done = !item.done;
      await saveState();
      renderParkingLot();
    });
  });

  listEl.querySelectorAll(".park-promote-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const item = appState.parking_lot.find((p) => p.id === btn.dataset.id);
      if (!item) return;
      appState.tasks = appState.tasks || [];
      appState.tasks.push({
        id: makeId("tk"),
        title: item.text,
        scope: "day",
        priority: "medium",
        done: false,
        created_at: getLocalIsoString(),
        completed_at: null,
      });
      item.done = true;
      await saveState();
      renderAll();
      showToast("Đã chuyển sang danh sách Việc ưu tiên hôm nay!");
    });
  });

  listEl.querySelectorAll(".park-del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      appState.parking_lot = appState.parking_lot.filter((p) => p.id !== btn.dataset.id);
      await saveState();
      renderParkingLot();
      renderHeatmapAndLogs();
    });
  });
}

function swapTaskOrder(taskId, direction) {
  const activeIds = appState.tasks
    .filter((t) => t.scope === activeTaskScope && !t.done)
    .map((t) => t.id);
  const pos = activeIds.indexOf(taskId);
  const targetPos = pos + direction;
  if (pos < 0 || targetPos < 0 || targetPos >= activeIds.length) return;

  const idxA = appState.tasks.findIndex((t) => t.id === activeIds[pos]);
  const idxB = appState.tasks.findIndex((t) => t.id === activeIds[targetPos]);
  if (idxA < 0 || idxB < 0) return;

  const temp = appState.tasks[idxA];
  appState.tasks[idxA] = appState.tasks[idxB];
  appState.tasks[idxB] = temp;
}

function reorderDraggedTask(dragId, dropId) {
  if (!dragId || !dropId || dragId === dropId) return;
  const fromIdx = appState.tasks.findIndex((t) => t.id === dragId);
  if (fromIdx < 0) return;
  const [moved] = appState.tasks.splice(fromIdx, 1);
  const toIdx = appState.tasks.findIndex((t) => t.id === dropId);
  if (toIdx < 0) {
    appState.tasks.push(moved);
  } else {
    appState.tasks.splice(toIdx, 0, moved);
  }
}

function renderTasks() {
  const allTasks = appState.tasks || [];
  const dayActiveCount = allTasks.filter((t) => t.scope === "day" && !t.done).length;
  const weekActiveCount = allTasks.filter((t) => t.scope === "week" && !t.done).length;

  $("count-scope-day").textContent = dayActiveCount;
  $("count-scope-week").textContent = weekActiveCount;

  const scoped = allTasks.filter((t) => t.scope === activeTaskScope);
  const activeTasks = scoped.filter((t) => !t.done);
  const doneTasks = scoped.filter((t) => t.done);

  $("tasks-summary").textContent = `${doneTasks.length} / ${scoped.length} hoàn thành`;

  const listEl = $("task-list");
  if (scoped.length === 0) {
    const scopeLabel = activeTaskScope === "day" ? "hôm nay" : "trong tuần";
    listEl.innerHTML = `<p class="muted" style="margin:6px 0;">Chưa có công việc nào cho ${scopeLabel}. Hãy thêm việc ở trên để xếp hạng ưu tiên.</p>`;
    return;
  }

  const ordered = [...activeTasks, ...doneTasks];
  listEl.innerHTML = ordered
    .map((t) => {
      const prio = PRIORITY_META[t.priority] || PRIORITY_META.medium;
      const activeIdx = activeTasks.findIndex((a) => a.id === t.id);
      const isTop3 = !t.done && activeIdx >= 0 && activeIdx < 3;
      const rankText = t.done ? "✓" : `#${activeIdx + 1}`;
      const moveLabel = t.scope === "day" ? "→ Tuần" : "→ Hôm nay";

      return `
        <div class="task-item ${t.done ? "done" : ""}" data-id="${t.id}" ${t.done ? "" : 'draggable="true"'}>
          ${t.done ? '<span class="drag-handle" style="opacity:0.25;cursor:default;">⋮⋮</span>' : '<span class="drag-handle" title="Kéo để xếp hạng ưu tiên">⋮⋮</span>'}
          <span class="rank-badge ${isTop3 ? "rank-top" : ""}">${rankText}</span>
          <input class="task-check task-done-cb" type="checkbox" data-id="${t.id}" ${t.done ? "checked" : ""} />
          <span class="task-title">${escapeHtml(t.title)}</span>
          <button class="priority-pill ${prio.cls} task-prio-btn" data-id="${t.id}" type="button" title="Bấm để đổi mức độ ưu tiên">
            ${prio.label}
          </button>
          <div class="task-actions">
            ${
              t.done
                ? ""
                : `
              <button class="icon-btn task-up-btn" data-id="${t.id}" type="button" title="Đẩy lên" ${activeIdx === 0 ? "disabled" : ""}>&uarr;</button>
              <button class="icon-btn task-down-btn" data-id="${t.id}" type="button" title="Đưa xuống" ${activeIdx === activeTasks.length - 1 ? "disabled" : ""}>&darr;</button>
              <button class="icon-btn focus-link task-focus-btn" data-id="${t.id}" type="button" title="Đặt làm mục tiêu Deep Focus">🎯 Focus</button>
            `
            }
            <button class="icon-btn task-scope-btn" data-id="${t.id}" type="button" title="Chuyển danh sách">${moveLabel}</button>
            <button class="icon-btn danger task-del-btn" data-id="${t.id}" type="button" title="Xóa">&times;</button>
          </div>
        </div>
      `;
    })
    .join("");

  // Drag & Drop handlers on active tasks
  listEl.querySelectorAll('.task-item[draggable="true"]').forEach((row) => {
    row.addEventListener("dragstart", (e) => {
      draggedTaskId = row.dataset.id;
      row.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", draggedTaskId);
    });

    row.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (row.dataset.id !== draggedTaskId) {
        row.classList.add("drag-over");
      }
    });

    row.addEventListener("dragleave", () => {
      row.classList.remove("drag-over");
    });

    row.addEventListener("drop", async (e) => {
      e.preventDefault();
      row.classList.remove("drag-over");
      const dropId = row.dataset.id;
      const sourceId = draggedTaskId || e.dataTransfer.getData("text/plain");
      if (sourceId && dropId && sourceId !== dropId) {
        reorderDraggedTask(sourceId, dropId);
        await saveState();
        renderAll();
      }
    });

    row.addEventListener("dragend", () => {
      draggedTaskId = null;
      listEl.querySelectorAll(".task-item").forEach((el) => {
        el.classList.remove("dragging", "drag-over");
      });
    });
  });

  // Checkbox toggle
  listEl.querySelectorAll(".task-done-cb").forEach((cb) => {
    cb.addEventListener("change", async () => {
      const task = appState.tasks.find((t) => t.id === cb.dataset.id);
      if (!task) return;
      task.done = cb.checked;
      task.completed_at = cb.checked ? getLocalIsoString() : null;
      await saveState();
      renderAll();
    });
  });

  // Cycle priority
  listEl.querySelectorAll(".task-prio-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const task = appState.tasks.find((t) => t.id === btn.dataset.id);
      if (!task) return;
      const curMeta = PRIORITY_META[task.priority] || PRIORITY_META.medium;
      task.priority = curMeta.next;
      await saveState();
      renderAll();
    });
  });

  // Move up / down
  listEl.querySelectorAll(".task-up-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      swapTaskOrder(btn.dataset.id, -1);
      await saveState();
      renderAll();
    });
  });

  listEl.querySelectorAll(".task-down-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      swapTaskOrder(btn.dataset.id, 1);
      await saveState();
      renderAll();
    });
  });

  // Send to Focus Session Intention
  listEl.querySelectorAll(".task-focus-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const task = appState.tasks.find((t) => t.id === btn.dataset.id);
      if (task) sendTaskToFocus(task.title);
    });
  });

  // Move between day / week
  listEl.querySelectorAll(".task-scope-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const task = appState.tasks.find((t) => t.id === btn.dataset.id);
      if (!task) return;
      task.scope = task.scope === "day" ? "week" : "day";
      await saveState();
      renderAll();
      showToast(task.scope === "day" ? "Đã chuyển sang Hôm nay." : "Đã chuyển sang Trong tuần.");
    });
  });

  // Delete task
  listEl.querySelectorAll(".task-del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      appState.tasks = appState.tasks.filter((t) => t.id !== btn.dataset.id);
      await saveState();
      renderAll();
    });
  });
}

function renderHeatmapAndLogs() {
  const checkins = appState.checkins || [];
  const relapses = [
    ...(appState.no_goon.relapses || []).map((r) => ({ ...r, kind: "No-Goon" })),
    ...(appState.social_detox.relapses || []).map((r) => ({ ...r, kind: "Social Media" })),
  ].sort((a, b) => new Date(b.time) - new Date(a.time));

  const doneTasksCount = (appState.tasks || []).filter((t) => t.done).length;
  $("stat-focus-count").textContent = `${(appState.focus_sessions || []).length} phiên`;
  $("stat-checkin-count").textContent = `${checkins.length} lần`;
  $("stat-parking-count").textContent = `${(appState.parking_lot || []).length} mục`;
  $("stat-tasks-done-count").textContent = `${doneTasksCount} việc`;

  const relapseDates = new Set(relapses.map((r) => (r.time || "").slice(0, 10)));
  const checkinDates = new Set(checkins.map((c) => c.date));
  const grid = $("heatmap-grid");
  const cells = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const isoDate = getLocalDateString(d);
    const dayNum = d.getDate();
    let cls = "";
    if (relapseDates.has(isoDate)) cls = "relapse";
    else if (checkinDates.has(isoDate)) cls = "clean";
    cells.push(`<div class="heat-cell ${cls}" title="${isoDate}">${dayNum}</div>`);
  }
  grid.innerHTML = cells.join("");

  const ciList = $("checkin-list");
  if (checkins.length === 0) {
    ciList.innerHTML = `<p class="muted">Chưa có check-in nào.</p>`;
  } else {
    ciList.innerHTML = [...checkins]
      .reverse()
      .slice(0, 15)
      .map(
        (c) => `
      <div class="log-item">
        <div class="log-meta">
          <span>📅 ${escapeHtml(c.date)}</span>
          <span>Mood: ${c.mood}/5 &bull; Thèm: ${c.urge}/5</span>
        </div>
        <div><strong>Trigger:</strong> ${escapeHtml(c.trigger)}</div>
        ${c.note ? `<div class="muted">${escapeHtml(c.note)}</div>` : ""}
      </div>
    `
      )
      .join("");
  }

  const relList = $("relapse-list");
  if (relapses.length === 0) {
    relList.innerHTML = `<p class="muted">Chưa có lần tái phạm nào được ghi nhận. Giữ vững phong độ!</p>`;
  } else {
    relList.innerHTML = relapses
      .slice(0, 15)
      .map(
        (r) => `
      <div class="log-item">
        <div class="log-meta">
          <span>⚠️ ${escapeHtml(r.kind)}</span>
          <span>${escapeHtml((r.time || "").replace("T", " ").slice(0, 16))}</span>
        </div>
        <div><strong>Trigger:</strong> ${escapeHtml(r.trigger)}</div>
        ${r.note ? `<div class="muted">Bài học: ${escapeHtml(r.note)}</div>` : ""}
      </div>
    `
      )
      .join("");
  }
}

function renderAll() {
  if (!appState) return;
  $("why-text").textContent = appState.why_i_started || "";
  updateCounters();
  renderProductivityOverview();
  renderDashboardTopTasks();
  renderMilestones();
  renderIntentionQuickPicks();
  renderTodaySessions();
  renderParkingLot();
  renderTasks();
  renderHeatmapAndLogs();
}

// Tabs
document.querySelectorAll(".tab").forEach((tabBtn) => {
  tabBtn.addEventListener("click", () => switchTab(tabBtn.dataset.tab));
});

$("btn-go-focus").addEventListener("click", () => switchTab("focus"));
$("btn-go-tasks").addEventListener("click", () => switchTab("tasks"));
$("btn-manage-tasks").addEventListener("click", () => switchTab("tasks"));

// Urge Resisted & Daily Goal
$("btn-nogoon-urge").addEventListener("click", async () => {
  appState.no_goon.urges_resisted = (appState.no_goon.urges_resisted || 0) + 1;
  await saveState();
  updateCounters();
  showToast("Đã cộng +1 chiến thắng cơn thèm Goon!");
});

$("prod-goal-select").addEventListener("change", async (e) => {
  appState.focus_daily_goal_minutes = Number(e.target.value);
  await saveState();
  renderProductivityOverview();
  showToast("Đã cập nhật mục tiêu Deep Focus hàng ngày.");
});

// Reset / Relapse Modal
function openResetModal(type) {
  $("reset-type").value = type;
  $("reset-modal-title").textContent =
    type === "no_goon" ? "Reset chuỗi No-Goon & Ghi nhận bài học" : "Reset chuỗi Cai Social Media";
  $("reset-note").value = "";
  $("reset-modal").classList.remove("hidden");
}

$("btn-nogoon-reset").addEventListener("click", () => openResetModal("no_goon"));
$("btn-close-reset").addEventListener("click", () => $("reset-modal").classList.add("hidden"));
$("btn-cancel-reset").addEventListener("click", () => $("reset-modal").classList.add("hidden"));

$("reset-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const type = $("reset-type").value;
  const nowIso = getLocalIsoString();
  const bucket = appState[type];
  const currentSec = getElapsedSeconds(bucket.start_time);
  if (currentSec > (bucket.best_streak_seconds || 0)) {
    bucket.best_streak_seconds = currentSec;
  }
  bucket.relapses = bucket.relapses || [];
  bucket.relapses.push({
    time: nowIso,
    trigger: $("reset-trigger").value,
    note: $("reset-note").value.trim(),
    streak_seconds: currentSec,
  });
  bucket.start_time = nowIso;
  await saveState();
  $("reset-modal").classList.add("hidden");
  renderAll();
  showToast("Đã đặt lại chuỗi về 0. Đứng dậy và đi tiếp!");
});

// Adjust Start Time Modal
function openAdjustModal(type) {
  $("adjust-type").value = type;
  $("adjust-modal-title").textContent =
    type === "no_goon" ? "Chỉnh ngày bắt đầu No-Goon" : "Chỉnh ngày bắt đầu Cai MXH";
  const iso = appState[type].start_time || getLocalIsoString();
  $("adjust-datetime").value = iso.slice(0, 16);
  $("adjust-modal").classList.remove("hidden");
}

$("btn-adjust-nogoon").addEventListener("click", () => openAdjustModal("no_goon"));
$("btn-close-adjust").addEventListener("click", () => $("adjust-modal").classList.add("hidden"));
$("btn-cancel-adjust").addEventListener("click", () => $("adjust-modal").classList.add("hidden"));

$("adjust-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const type = $("adjust-type").value;
  const val = $("adjust-datetime").value;
  if (!val) return;
  appState[type].start_time = `${val}:00`;
  await saveState();
  $("adjust-modal").classList.add("hidden");
  renderAll();
  showToast("Đã cập nhật thời gian bắt đầu.");
});

// Why I Started Modal
$("btn-edit-why").addEventListener("click", () => {
  $("why-input").value = appState.why_i_started || "";
  $("why-modal").classList.remove("hidden");
});
$("btn-close-why").addEventListener("click", () => $("why-modal").classList.add("hidden"));
$("btn-cancel-why").addEventListener("click", () => $("why-modal").classList.add("hidden"));
$("why-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  appState.why_i_started = $("why-input").value.trim();
  await saveState();
  $("why-modal").classList.add("hidden");
  renderAll();
  showToast("Đã lưu lý do cá nhân.");
});

// Panic / Urge Surfing Modal
function startPanicMode() {
  $("panic-why-reminder").textContent = `"${appState?.why_i_started || ""}"`;
  $("panic-modal").classList.remove("hidden");

  let waveSec = 90;
  const updateWave = () => {
    const m = String(Math.floor(waveSec / 60)).padStart(2, "0");
    const s = String(waveSec % 60).padStart(2, "0");
    $("urge-90-timer").textContent = `${m}:${s}`;
  };
  updateWave();
  clearInterval(panicTimerInterval);
  panicTimerInterval = setInterval(() => {
    if (waveSec > 0) {
      waveSec -= 1;
      updateWave();
    }
  }, 1000);

  const phases = [
    { name: "Hít vào", sec: 4, cls: "inhale" },
    { name: "Giữ hơi", sec: 7, cls: "hold" },
    { name: "Thở ra chậm", sec: 8, cls: "exhale" },
  ];
  let pIdx = 0;
  let pSec = phases[0].sec;
  const circle = $("breath-circle");

  const renderBreath = () => {
    const cur = phases[pIdx];
    circle.className = `breath-circle ${cur.cls}`;
    $("breath-phase").textContent = cur.name;
    $("breath-sec").textContent = pSec;
  };
  renderBreath();
  clearInterval(breathInterval);
  breathInterval = setInterval(() => {
    pSec -= 1;
    if (pSec <= 0) {
      pIdx = (pIdx + 1) % phases.length;
      pSec = phases[pIdx].sec;
    }
    renderBreath();
  }, 1000);
}

function closePanicMode() {
  $("panic-modal").classList.add("hidden");
  clearInterval(panicTimerInterval);
  clearInterval(breathInterval);
}

$("btn-panic").addEventListener("click", startPanicMode);
$("btn-close-panic").addEventListener("click", closePanicMode);
$("btn-panic-close-2").addEventListener("click", closePanicMode);
$("btn-panic-survived").addEventListener("click", async () => {
  appState.no_goon.urges_resisted = (appState.no_goon.urges_resisted || 0) + 1;
  await saveState();
  closePanicMode();
  updateCounters();
  showToast("Bạn đã thắng cơn thèm! +1 vào bộ đếm.");
});

// Close modals on backdrop click or Escape key
["panic-modal", "reset-modal", "adjust-modal", "why-modal"].forEach((modalId) => {
  $(modalId).addEventListener("click", (e) => {
    if (e.target.id === modalId) {
      if (modalId === "panic-modal") closePanicMode();
      else $(modalId).classList.add("hidden");
    }
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("panic-modal").classList.contains("hidden")) closePanicMode();
  $("reset-modal").classList.add("hidden");
  $("adjust-modal").classList.add("hidden");
  $("why-modal").classList.add("hidden");
});

// Focus Timer & Session Intention
function playFocusChime() {
  try {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume();
    }
    const now = audioCtx.currentTime;
    [523.25, 659.25].forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.18);
      gain.gain.setValueAtTime(0.14, now + i * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.18 + 0.55);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + i * 0.18);
      osc.stop(now + i * 0.18 + 0.6);
    });
  } catch (_) {}
}

function setIntentionLocked(locked, text = "") {
  if (locked) {
    $("intention-edit-wrap").classList.add("hidden");
    $("intention-locked-wrap").classList.remove("hidden");
    $("focus-intention-locked-text").textContent = text;
  } else {
    $("intention-edit-wrap").classList.remove("hidden");
    $("intention-locked-wrap").classList.add("hidden");
    $("focus-intention-locked-text").textContent = "";
  }
}

function setPresetButtonsDisabled(disabled) {
  document.querySelectorAll(".preset-row .btn-chip[data-mins]").forEach((b) => {
    b.disabled = disabled;
  });
}

function renderFocusDisplay() {
  const m = String(Math.floor(focusRemaining / 60)).padStart(2, "0");
  const s = String(focusRemaining % 60).padStart(2, "0");
  const text = `${m}:${s}`;
  $("focus-display").textContent = text;
  if (focusInterval) {
    document.title = `${text} — Tập trung | ResetDopamine`;
  } else {
    document.title = BASE_TITLE;
  }
}

async function completeFocusSession(isEarly = false) {
  clearInterval(focusInterval);
  focusInterval = null;
  focusEndTime = null;

  const elapsedSec = Math.max(0, focusTargetSeconds - focusRemaining);
  const loggedMins = isEarly
    ? Math.max(1, Math.round(elapsedSec / 60))
    : Math.max(1, Math.round(focusTargetSeconds / 60));

  appState.focus_sessions = appState.focus_sessions || [];
  appState.focus_sessions.push({
    id: makeId("fs"),
    time: getLocalIsoString(),
    minutes: loggedMins,
    intention: activeIntention || "Tập trung sâu",
    completed: true,
    early_finish: Boolean(isEarly),
  });

  activeIntention = "";
  setIntentionLocked(false);
  $("focus-intention-input").value = "";
  $("focus-timer-circle").classList.remove("running");
  $("btn-focus-toggle").textContent = "▶ Bắt đầu tập trung";
  $("btn-focus-finish-early").classList.add("hidden");
  $("focus-status").textContent = "Hoàn thành phiên tập trung!";
  setPresetButtonsDisabled(false);

  focusRemaining = focusTargetSeconds;
  renderFocusDisplay();
  playFocusChime();

  await saveState();
  renderAll();
  showToast("Hoàn thành phiên tập trung sâu!");
}

$("focus-intention-input").addEventListener("input", () => {
  $("focus-intention-input").classList.remove("input-error");
});

document.querySelectorAll(".preset-row .btn-chip[data-mins]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (focusInterval || activeIntention) return;
    document.querySelectorAll(".preset-row .btn-chip[data-mins]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    focusTargetSeconds = Number(btn.dataset.mins) * 60;
    focusRemaining = focusTargetSeconds;
    renderFocusDisplay();
  });
});

$("btn-focus-toggle").addEventListener("click", () => {
  if (focusInterval) {
    clearInterval(focusInterval);
    focusInterval = null;
    focusRemaining = Math.max(0, Math.ceil((focusEndTime - Date.now()) / 1000));
    focusEndTime = null;
    $("focus-timer-circle").classList.remove("running");
    renderFocusDisplay();
    $("btn-focus-toggle").textContent = "▶ Tiếp tục";
    $("focus-status").textContent = "Đang tạm dừng";
    return;
  }

  if (!activeIntention) {
    const intention = $("focus-intention-input").value.trim();
    if (!intention) {
      $("focus-intention-input").classList.add("input-error");
      $("focus-intention-input").focus();
      showToast("Hãy khóa 1 mục tiêu cụ thể trước khi bấm giờ!");
      return;
    }
    activeIntention = intention;
    setIntentionLocked(true, activeIntention);
    setPresetButtonsDisabled(true);
  }

  focusEndTime = Date.now() + focusRemaining * 1000;
  $("focus-timer-circle").classList.add("running");
  $("btn-focus-toggle").textContent = "⏸ Tạm dừng";
  $("focus-status").textContent = "Đang tập trung sâu...";

  focusInterval = setInterval(async () => {
    focusRemaining = Math.max(0, Math.ceil((focusEndTime - Date.now()) / 1000));
    renderFocusDisplay();
    const elapsed = focusTargetSeconds - focusRemaining;
    if (elapsed >= 60) {
      $("btn-focus-finish-early").classList.remove("hidden");
    }
    if (focusRemaining <= 0) {
      await completeFocusSession(false);
    }
  }, 500);
});

$("btn-focus-finish-early").addEventListener("click", async () => {
  await completeFocusSession(true);
});

$("btn-focus-reset").addEventListener("click", () => {
  clearInterval(focusInterval);
  focusInterval = null;
  focusEndTime = null;
  if (activeIntention) {
    $("focus-intention-input").value = activeIntention;
    activeIntention = "";
  }
  setIntentionLocked(false);
  setPresetButtonsDisabled(false);
  $("focus-timer-circle").classList.remove("running");
  $("btn-focus-finish-early").classList.add("hidden");
  focusRemaining = focusTargetSeconds;
  $("btn-focus-toggle").textContent = "▶ Bắt đầu tập trung";
  $("focus-status").textContent = "Sẵn sàng";
  renderFocusDisplay();
});

// Offline Noise Generator (Brown / White Noise)
function stopNoise() {
  if (noiseSource) {
    try {
      noiseSource.stop();
    } catch (_) {}
    noiseSource.disconnect();
    noiseSource = null;
  }
  $("noise-state").textContent = "Tắt";
}

function startNoise(type) {
  stopNoise();
  if (type === "off") return;

  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (audioCtx.state === "suspended") {
    audioCtx.resume();
  }

  const bufferSize = audioCtx.sampleRate * 2;
  const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
  const data = buffer.getChannelData(0);

  if (type === "white") {
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.15;
    }
  } else {
    let lastOut = 0.0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      data[i] = (lastOut + 0.02 * white) / 1.02;
      lastOut = data[i];
      data[i] *= 0.8;
    }
  }

  noiseSource = audioCtx.createBufferSource();
  noiseSource.buffer = buffer;
  noiseSource.loop = true;

  noiseGain = audioCtx.createGain();
  noiseGain.gain.value = 0.35;

  noiseSource.connect(noiseGain);
  noiseGain.connect(audioCtx.destination);
  noiseSource.start();
  $("noise-state").textContent = type === "brown" ? "Đang phát Brown Noise" : "Đang phát White Noise";
}

document.querySelectorAll(".noise-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".noise-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    startNoise(btn.dataset.noise);
  });
});

// Distraction Parking Lot Form
$("parking-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("parking-input").value.trim();
  if (!text) return;
  appState.parking_lot = appState.parking_lot || [];
  appState.parking_lot.push({
    id: makeId("pk"),
    text,
    created_at: getLocalIsoString(),
    done: false,
  });
  $("parking-input").value = "";
  await saveState();
  renderParkingLot();
  renderHeatmapAndLogs();
  showToast("Đã đậu xao nhãng. Quay lại mạch tập trung nhé!");
});

$("btn-parking-clear-done").addEventListener("click", async () => {
  const before = (appState.parking_lot || []).length;
  appState.parking_lot = (appState.parking_lot || []).filter((p) => !p.done);
  if (appState.parking_lot.length === before) return;
  await saveState();
  renderParkingLot();
  renderHeatmapAndLogs();
  showToast("Đã dọn các mục xao nhãng đã xử lý.");
});

// Priority Tasks Board
document.querySelectorAll(".scope-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeTaskScope = btn.dataset.scope;
    document.querySelectorAll(".scope-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.scope === activeTaskScope);
    });
    renderTasks();
  });
});

$("task-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = $("task-input").value.trim();
  if (!title) return;
  appState.tasks = appState.tasks || [];
  const newTask = {
    id: makeId("tk"),
    title,
    scope: activeTaskScope,
    priority: $("task-priority").value || "medium",
    done: false,
    created_at: getLocalIsoString(),
    completed_at: null,
  };
  appState.tasks.push(newTask);
  $("task-input").value = "";
  await saveState();
  renderAll();
  showToast("Đã thêm công việc mới.");
});

$("btn-tasks-clear-done").addEventListener("click", async () => {
  const before = (appState.tasks || []).length;
  appState.tasks = (appState.tasks || []).filter(
    (t) => !(t.scope === activeTaskScope && t.done)
  );
  if (appState.tasks.length === before) return;
  await saveState();
  renderAll();
  showToast("Đã dọn các công việc đã hoàn thành.");
});

// Daily Check-in Form
$("ci-mood").addEventListener("input", (e) => {
  $("ci-mood-val").textContent = `${e.target.value} / 5`;
});
$("ci-urge").addEventListener("input", (e) => {
  $("ci-urge-val").textContent = `${e.target.value} / 5`;
});

$("checkin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const today = getLocalDateString();
  appState.checkins = appState.checkins || [];
  const entry = {
    date: today,
    mood: Number($("ci-mood").value),
    urge: Number($("ci-urge").value),
    trigger: $("ci-trigger").value,
    note: $("ci-note").value.trim(),
  };
  const existingIdx = appState.checkins.findIndex((c) => c.date === today);
  if (existingIdx >= 0) {
    appState.checkins[existingIdx] = entry;
  } else {
    appState.checkins.push(entry);
  }
  $("ci-note").value = "";
  await saveState();
  renderHeatmapAndLogs();
  showToast("Đã lưu Check-in hôm nay!");
});

// Auth handlers
$("btn-login").addEventListener("click", async () => {
  try {
    await signInWithPopup(auth, googleProvider);
    showToast("Đăng nhập thành công! Đang đồng bộ...");
  } catch (err) {
    console.error("Login error:", err);
    showToast("Đăng nhập thất bại hoặc bị hủy.");
  }
});

$("btn-logout").addEventListener("click", async () => {
  await signOut(auth);
  showToast("Đã đăng xuất.");
});

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  if (user) {
    $("auth-user").textContent = user.displayName || user.email || "Đã đăng nhập";
    $("auth-user").classList.remove("hidden");
    $("btn-login").classList.add("hidden");
    $("btn-logout").classList.remove("hidden");
  } else {
    $("auth-user").classList.add("hidden");
    $("btn-login").classList.remove("hidden");
    $("btn-logout").classList.add("hidden");
  }
  await loadState();
});

setInterval(updateCounters, 1000);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && appState) {
    saveState();
  }
});
