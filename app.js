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

const MILESTONES = [
  { days: 1, title: "Khởi đầu", desc: "24 giờ đầu tiên tỉnh táo" },
  { days: 3, title: "Vượt bão đầu", desc: "Vượt qua đỉnh thèm 72h" },
  { days: 7, title: "1 Tuần sạch sẽ", desc: "Năng lượng bắt đầu ổn định" },
  { days: 14, title: "Tái thiết lập", desc: "Thụ thể Dopamine nhạy lại" },
  { days: 30, title: "1 Tháng làm chủ", desc: "Thói quen mới hình thành" },
  { days: 60, title: "Tâm trí vững vàng", desc: "Tập trung sâu rõ rệt" },
  { days: 90, title: "Reboot hoàn toàn", desc: "Tự do khỏi lệ thuộc" },
];

let currentUser = null;
let appState = null;

// Focus timer state
let focusTargetSeconds = 25 * 60;
let focusRemaining = 25 * 60;
let focusEndTime = null;
let focusInterval = null;
let lastBestSaveMs = 0;

// Audio noise state (Web Audio API, 100% offline)
let audioCtx = null;
let noiseSource = null;
let noiseGain = null;

// Panic overlay state
let panicTimerInterval = null;
let breathInterval = null;

const $ = (id) => document.getElementById(id);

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
    focus_sessions: [],
    checkins: [],
    healthy_actions_count: 0,
    healthy_activities: [
      { id: "walk", label: "Đi bộ không mang điện thoại (10 phút)", count: 0 },
      { id: "pushups", label: "Hít đất / vận động mạnh (20 cái)", count: 0 },
      { id: "water", label: "Uống 1 ly nước lớn & rời khỏi ghế", count: 0 },
      { id: "read", label: "Đọc 5 trang sách giấy", count: 0 },
      { id: "cold_shower", label: "Rửa mặt / tắm nước mát", count: 0 },
      { id: "meditate", label: "Ngồi yên hít thở 5 phút", count: 0 },
    ],
  };
}

function mergeWithDefault(data) {
  const base = defaultState();
  if (!data || typeof data !== "object") return base;
  return {
    ...base,
    ...data,
    no_goon: { ...base.no_goon, ...(data.no_goon || {}) },
    social_detox: { ...base.social_detox, ...(data.social_detox || {}) },
  };
}

let unsubscribeSnapshot = null;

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
}

async function saveState() {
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

  function updateCounters() {
    if (!appState) return;

    // No-Goon counter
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

    // Milestone calculation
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
    const today = getLocalIsoString().slice(0, 10);
    const sessions = appState.focus_sessions || [];
    const todaySessions = sessions.filter((s) => (s.time || "").startsWith(today));
    const todayMins = todaySessions.reduce((sum, s) => sum + (s.minutes || 0), 0);
    const goalMins = appState.focus_daily_goal_minutes || 90;
    const pct = Math.min(100, Math.round((todayMins / goalMins) * 100));

    $("prod-focus-mins").textContent = todayMins;
    $("prod-focus-sub").textContent = `${todaySessions.length} phiên Deep Focus hôm nay`;
    $("prod-goal-label").textContent = `${todayMins} / ${goalMins} phút (${pct}%)`;
    $("prod-progress").style.width = `${pct}%`;
    $("prod-goal-select").value = String(goalMins);
    $("prod-healthy-count").textContent = `${appState.healthy_actions_count || 0} lần`;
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

  function renderHealthyActivities() {
    $("healthy-total").textContent = appState.healthy_actions_count || 0;
    const list = $("healthy-list");
    list.innerHTML = (appState.healthy_activities || [])
      .map(
        (item) => `
      <div class="healthy-item">
        <span>${item.label}</span>
        <div class="healthy-right">
          <span class="count-pill">${item.count} lần</span>
          <button class="btn-secondary btn-sm healthy-do-btn" data-id="${item.id}" type="button">+1 Hoàn thành</button>
        </div>
      </div>
    `
      )
      .join("");

    list.querySelectorAll(".healthy-do-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.id;
        const target = appState.healthy_activities.find((a) => a.id === id);
        if (target) {
          target.count += 1;
          appState.healthy_actions_count = (appState.healthy_actions_count || 0) + 1;
          await saveState();
          renderHealthyActivities();
          renderProductivityOverview();
          showToast("Tuyệt vời! +1 Dopamine lành mạnh.");
        }
      });
    });
  }

  function renderHeatmapAndLogs() {
    const checkins = appState.checkins || [];
    const relapses = [
      ...(appState.no_goon.relapses || []).map((r) => ({ ...r, kind: "No-Goon" })),
      ...(appState.social_detox.relapses || []).map((r) => ({ ...r, kind: "Social Media" })),
    ].sort((a, b) => new Date(b.time) - new Date(a.time));

    $("stat-focus-count").textContent = `${(appState.focus_sessions || []).length} phiên`;
    $("stat-checkin-count").textContent = `${checkins.length} lần`;

    // Build 30-day heatmap
    const relapseDates = new Set(relapses.map((r) => r.time.slice(0, 10)));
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

    // Render recent check-ins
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
            <span>📅 ${c.date}</span>
            <span>Mood: ${c.mood}/5 &bull; Thèm: ${c.urge}/5</span>
          </div>
          <div><strong>Trigger:</strong> ${c.trigger}</div>
          ${c.note ? `<div class="muted">${escapeHtml(c.note)}</div>` : ""}
        </div>
      `
        )
        .join("");
    }

    // Render relapses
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
            <span>⚠️ ${r.kind}</span>
            <span>${r.time.replace("T", " ").slice(0, 16)}</span>
          </div>
          <div><strong>Trigger:</strong> ${escapeHtml(r.trigger)}</div>
          ${r.note ? `<div class="muted">Bài học: ${escapeHtml(r.note)}</div>` : ""}
        </div>
      `
        )
        .join("");
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function renderAll() {
    $("why-text").textContent = appState.why_i_started || "";
    updateCounters();
    renderProductivityOverview();
    renderMilestones();
    renderHealthyActivities();
    renderHeatmapAndLogs();
  }

  // Tabs
  document.querySelectorAll(".tab").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      tabBtn.classList.add("active");
      $(`tab-${tabBtn.dataset.tab}`).classList.add("active");
    });
  });

  // Urge Resisted buttons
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

  $("btn-go-focus").addEventListener("click", () => {
    const focusTab = document.querySelector('.tab[data-tab="focus"]');
    if (focusTab) focusTab.click();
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
    $("panic-why-reminder").textContent = `"${appState.why_i_started}"`;
    $("panic-modal").classList.remove("hidden");

    // 90s Urge Wave countdown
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

    // 4-7-8 Breathing loop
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

  // Focus Timer
  function renderFocusDisplay() {
    const m = String(Math.floor(focusRemaining / 60)).padStart(2, "0");
    const s = String(focusRemaining % 60).padStart(2, "0");
    $("focus-display").textContent = `${m}:${s}`;
  }

  document.querySelectorAll(".preset-row .btn-chip[data-mins]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (focusInterval) return;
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
      renderFocusDisplay();
      $("btn-focus-toggle").textContent = "▶ Tiếp tục";
      $("focus-status").textContent = "Đang tạm dừng";
      return;
    }

    focusEndTime = Date.now() + focusRemaining * 1000;
    $("btn-focus-toggle").textContent = "⏸ Tạm dừng";
    $("focus-status").textContent = "Đang tập trung sâu...";
    focusInterval = setInterval(async () => {
      focusRemaining = Math.max(0, Math.ceil((focusEndTime - Date.now()) / 1000));
      renderFocusDisplay();
      if (focusRemaining <= 0) {
        clearInterval(focusInterval);
        focusInterval = null;
        focusEndTime = null;
        $("btn-focus-toggle").textContent = "▶ Bắt đầu tập trung";
        $("focus-status").textContent = "Hoàn thành phiên tập trung!";
        appState.focus_sessions = appState.focus_sessions || [];
        appState.focus_sessions.push({
          time: getLocalIsoString(),
          minutes: Math.round(focusTargetSeconds / 60),
        });
        await saveState();
        renderHeatmapAndLogs();
        renderProductivityOverview();
        showToast("Hoàn thành phiên tập trung sâu!");
        focusRemaining = focusTargetSeconds;
        renderFocusDisplay();
      }
    }, 500);
  });

  $("btn-focus-reset").addEventListener("click", () => {
    clearInterval(focusInterval);
    focusInterval = null;
    focusEndTime = null;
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
      // Brown noise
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

  if (new URLSearchParams(window.location.search).get("panic") === "1") {
    $("btn-panic")?.click();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && appState) {
      saveState();
    }
  });
