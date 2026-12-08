(function () {
  'use strict';

  const STORAGE_KEY = 'octo_pomodoro_v1';
  const CIRCUMFERENCE = 2 * Math.PI * 112;

  const state = {
    settings: {
      focusMin: 25,
      shortMin: 5,
      longMin: 15,
      cyclesPerLong: 4,
      autoBreak: false,
      autoFocus: false,
      wakeLock: true,
      sound: true
    },
    mode: 'focus', // 'focus' | 'short' | 'long'
    running: false,
    totalSec: 25 * 60,
    remainingSec: 25 * 60,
    endTimeMs: null,
    cycleDone: 0,
    sessions: [] // { ts, min, task }
  };

  let tickInterval = null;
  let deferredPrompt = null;
  let audioCtx = null;
  let wakeLockSentinel = null;

  async function acquireWakeLock() {
    if (!state.settings.wakeLock || !state.running || !('wakeLock' in navigator)) return;
    try {
      if (!wakeLockSentinel) {
        wakeLockSentinel = await navigator.wakeLock.request('screen');
        wakeLockSentinel.addEventListener('release', () => {
          wakeLockSentinel = null;
        });
      }
    } catch (_) {}
  }

  function releaseWakeLock() {
    if (wakeLockSentinel) {
      wakeLockSentinel.release().catch(() => {});
      wakeLockSentinel = null;
    }
  }

  const $ = (id) => document.getElementById(id);
  const appEl = $('app');
  const ringProgress = $('ringProgress');
  const phaseLabel = $('phaseLabel');
  const timeText = $('timeText');
  const cycleDots = $('cycleDots');
  const taskInput = $('taskInput');
  const startPauseLabel = $('startPauseLabel');
  const todayCountEl = $('todayCount');
  const todayMinutesEl = $('todayMinutes');
  const iconSoundOn = $('iconSoundOn');
  const iconSoundOff = $('iconSoundOff');
  const btnInstall = $('btnInstall');
  const toastEl = $('toast');

  ringProgress.style.strokeDasharray = `${CIRCUMFERENCE}`;

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (saved.settings) Object.assign(state.settings, saved.settings);
      if (Array.isArray(saved.sessions)) state.sessions = saved.sessions.slice(0, 200);
      if (typeof saved.cycleDone === 'number') state.cycleDone = saved.cycleDone;
      if (typeof saved.task === 'string') taskInput.value = saved.task;
    } catch (_) {}
    setMode('focus', false);
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        settings: state.settings,
        sessions: state.sessions,
        cycleDone: state.cycleDone,
        task: taskInput.value
      }));
    } catch (_) {}
  }

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
  }

  function playChime() {
    if (!state.settings.sound) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
      notes.forEach((freq, i) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.14);
        gain.gain.setValueAtTime(0.0001, now + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.22, now + i * 0.14 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.55);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + i * 0.14);
        osc.stop(now + i * 0.14 + 0.6);
      });
    } catch (_) {}
    if (navigator.vibrate) {
      navigator.vibrate([180, 90, 180]);
    }
  }

  function notify(title, body) {
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, { body, icon: 'icons/icon-192.png' });
      } catch (_) {}
    }
  }

  function durationForMode(mode) {
    if (mode === 'short') return state.settings.shortMin * 60;
    if (mode === 'long') return state.settings.longMin * 60;
    return state.settings.focusMin * 60;
  }

  function setMode(mode, shouldRender = true) {
    pauseTimer();
    state.mode = mode;
    state.totalSec = durationForMode(mode);
    state.remainingSec = state.totalSec;
    if (shouldRender) render();
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.ceil(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function isToday(ts) {
    const d = new Date(ts);
    const now = new Date();
    return d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
  }

  function render() {
    const isBreak = state.mode !== 'focus';
    appEl.classList.toggle('is-break', isBreak);

    document.querySelectorAll('.mode-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.mode);
    });

    phaseLabel.textContent =
      state.mode === 'focus' ? 'SESSION FOCUS' :
      state.mode === 'short' ? 'PAUSE COURTE' : 'PAUSE LONGUE';

    const formatted = formatTime(state.remainingSec);
    timeText.innerHTML = [...formatted]
      .map((ch) => ch === ':' ? '<span class="time-colon">:</span>' : `<span class="time-digit">${ch}</span>`)
      .join('');
    document.title = state.running ? `${formatted} · Octo Pomodoro` : 'Octo Pomodoro';

    const ratio = state.totalSec > 0 ? (state.remainingSec / state.totalSec) : 0;
    const offset = CIRCUMFERENCE * (1 - Math.max(0, Math.min(1, ratio)));
    ringProgress.style.strokeDashoffset = `${offset}`;

    startPauseLabel.textContent = state.running ? 'Pause' : (state.remainingSec < state.totalSec ? 'Reprendre' : 'Démarrer');

    // Cycle dots
    cycleDots.innerHTML = '';
    const total = state.settings.cyclesPerLong;
    for (let i = 0; i < total; i++) {
      const dot = document.createElement('span');
      dot.className = 'cycle-dot';
      if (i < state.cycleDone) dot.classList.add('done');
      else if (i === state.cycleDone && state.mode === 'focus') dot.classList.add('current');
      cycleDots.appendChild(dot);
    }

    // Sound icons
    iconSoundOn.classList.toggle('hidden', !state.settings.sound);
    iconSoundOff.classList.toggle('hidden', state.settings.sound);

    // Today stats
    const todaySessions = state.sessions.filter((s) => isToday(s.ts));
    const todayMin = todaySessions.reduce((sum, s) => sum + s.min, 0);
    todayCountEl.textContent = String(todaySessions.length);
    todayMinutesEl.textContent = `${todayMin} min`;
  }

  function unlockAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (_) {}
  }

  function startTimer() {
    if (state.running) return;
    unlockAudio();
    if (state.remainingSec <= 0) {
      state.remainingSec = state.totalSec;
    }
    state.running = true;
    state.endTimeMs = Date.now() + state.remainingSec * 1000;
    tickInterval = setInterval(onTick, 250);
    acquireWakeLock();
    render();
  }

  function pauseTimer() {
    if (!state.running) return;
    if (state.endTimeMs !== null) {
      state.remainingSec = Math.max(0, (state.endTimeMs - Date.now()) / 1000);
    }
    state.running = false;
    state.endTimeMs = null;
    clearInterval(tickInterval);
    tickInterval = null;
    releaseWakeLock();
    render();
  }

  function onTick() {
    if (!state.running || state.endTimeMs === null) return;
    const left = (state.endTimeMs - Date.now()) / 1000;
    if (left <= 0) {
      state.remainingSec = 0;
      completePhase(false);
    } else {
      state.remainingSec = left;
      render();
    }
  }

  function completePhase(skipped) {
    pauseTimer();
    if (!skipped) playChime();

    if (state.mode === 'focus') {
      if (!skipped) {
        const mins = Math.max(1, Math.round(state.totalSec / 60));
        state.sessions.unshift({
          ts: Date.now(),
          min: mins,
          task: taskInput.value.trim() || 'Session Focus'
        });
        if (state.sessions.length > 200) state.sessions.length = 200;
        state.cycleDone++;
      }
      const nextIsLong = state.cycleDone >= state.settings.cyclesPerLong;
      if (nextIsLong) state.cycleDone = 0;
      save();
      const nextMode = nextIsLong ? 'long' : 'short';
      setMode(nextMode);
      if (!skipped) {
        const msg = nextIsLong ? 'Bravo ! Pause longue bien méritée.' : 'Focus terminé ! C’est l’heure de la pause.';
        showToast(msg);
        notify('Octo Pomodoro', msg);
        if (state.settings.autoBreak) startTimer();
      }
    } else {
      setMode('focus');
      if (!skipped) {
        const msg = 'Pause terminée ! Prêt pour un nouveau Focus ?';
        showToast(msg);
        notify('Octo Pomodoro', msg);
        if (state.settings.autoFocus) startTimer();
      }
    }
  }

  function adjustMinutes(deltaMin) {
    const deltaSec = deltaMin * 60;
    state.remainingSec = Math.max(60, state.remainingSec + deltaSec);
    if (state.remainingSec > state.totalSec) {
      state.totalSec = state.remainingSec;
    }
    if (state.running) {
      state.endTimeMs = Date.now() + state.remainingSec * 1000;
    }
    render();
  }

  function renderStatsModal() {
    const todaySessions = state.sessions.filter((s) => isToday(s.ts));
    const totalMin = state.sessions.reduce((sum, s) => sum + s.min, 0);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;

    $('statTodayCount').textContent = String(todaySessions.length);
    $('statTotalCount').textContent = String(state.sessions.length);
    $('statTotalHours').textContent = `${h}h ${String(m).padStart(2, '0')}m`;

    const list = $('sessionList');
    list.innerHTML = '';
    if (state.sessions.length === 0) {
      list.innerHTML = `<div class="session-empty"><strong>Aucune session enregistrée</strong><span>Termine un cycle Focus pour le voir ici</span></div>`;
      return;
    }
    state.sessions.slice(0, 50).forEach((s) => {
      const d = new Date(s.ts);
      const timeStr = d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) + ' · ' +
        d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      const row = document.createElement('div');
      row.className = 'session-item';
      row.innerHTML = `<div><div class="session-task"></div><div class="session-meta"></div></div><div class="stat-num" style="font-size:15px;"></div>`;
      row.querySelector('.session-task').textContent = s.task;
      row.querySelector('.session-meta').textContent = timeStr;
      row.querySelector('.stat-num').textContent = `${s.min} min`;
      list.appendChild(row);
    });
  }

  // Controls
  $('btnStartPause').addEventListener('click', () => {
    if (state.running) pauseTimer();
    else startTimer();
  });

  $('btnReset').addEventListener('click', () => {
    pauseTimer();
    state.totalSec = durationForMode(state.mode);
    state.remainingSec = state.totalSec;
    render();
  });

  $('btnSkip').addEventListener('click', () => completePhase(true));
  $('btnMinus1').addEventListener('click', () => adjustMinutes(-1));
  $('btnPlus1').addEventListener('click', () => adjustMinutes(1));
  $('btnPlus5').addEventListener('click', () => adjustMinutes(5));

  document.querySelectorAll('.mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  taskInput.addEventListener('input', save);

  $('btnSound').addEventListener('click', () => {
    state.settings.sound = !state.settings.sound;
    save();
    render();
    showToast(state.settings.sound ? 'Son activé' : 'Son coupé');
  });

  // Settings modal
  const settingsOverlay = $('settingsOverlay');
  const statsOverlay = $('statsOverlay');

  $('btnSettings').addEventListener('click', () => {
    $('inFocus').value = state.settings.focusMin;
    $('inShort').value = state.settings.shortMin;
    $('inLong').value = state.settings.longMin;
    $('inCycles').value = state.settings.cyclesPerLong;
    $('inAutoBreak').checked = state.settings.autoBreak;
    $('inAutoFocus').checked = state.settings.autoFocus;
    $('inWakeLock').checked = state.settings.wakeLock;
    const perm = ('Notification' in window) ? Notification.permission : 'denied';
    $('btnNotifPerm').textContent = perm === 'granted' ? 'Activées ✓' : 'Activer';
    settingsOverlay.classList.add('open');
  });

  $('btnSettingsClose').addEventListener('click', () => settingsOverlay.classList.remove('open'));
  $('btnTestSound').addEventListener('click', () => {
    const prev = state.settings.sound;
    state.settings.sound = true;
    playChime();
    state.settings.sound = prev;
  });

  $('btnNotifPerm').addEventListener('click', async () => {
    if (!('Notification' in window)) return;
    const res = await Notification.requestPermission();
    $('btnNotifPerm').textContent = res === 'granted' ? 'Activées ✓' : 'Refusées';
  });

  $('btnSettingsSave').addEventListener('click', () => {
    state.settings.focusMin = Math.max(1, Math.min(120, parseInt($('inFocus').value, 10) || 25));
    state.settings.shortMin = Math.max(1, Math.min(60, parseInt($('inShort').value, 10) || 5));
    state.settings.longMin = Math.max(1, Math.min(90, parseInt($('inLong').value, 10) || 15));
    state.settings.cyclesPerLong = Math.max(2, Math.min(8, parseInt($('inCycles').value, 10) || 4));
    state.settings.autoBreak = $('inAutoBreak').checked;
    state.settings.autoFocus = $('inAutoFocus').checked;
    state.settings.wakeLock = $('inWakeLock').checked;
    if (state.settings.wakeLock && state.running) acquireWakeLock();
    else releaseWakeLock();
    save();
    if (!state.running) {
      state.totalSec = durationForMode(state.mode);
      state.remainingSec = state.totalSec;
    }
    settingsOverlay.classList.remove('open');
    render();
    showToast('Réglages enregistrés');
  });

  // Stats modal
  $('btnStats').addEventListener('click', () => {
    renderStatsModal();
    statsOverlay.classList.add('open');
  });
  $('btnStatsClose').addEventListener('click', () => statsOverlay.classList.remove('open'));
  $('btnClearStats').addEventListener('click', () => {
    state.sessions = [];
    state.cycleDone = 0;
    save();
    renderStatsModal();
    render();
    showToast('Statistiques effacées');
  });

  [settingsOverlay, statsOverlay].forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target === el) el.classList.remove('open');
    });
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (document.activeElement === taskInput || settingsOverlay.classList.contains('open')) return;
    if (e.code === 'Space') { e.preventDefault(); state.running ? pauseTimer() : startTimer(); }
    else if (e.key === 'r' || e.key === 'R') { pauseTimer(); state.totalSec = durationForMode(state.mode); state.remainingSec = state.totalSec; render(); }
    else if (e.key === 's' || e.key === 'S') completePhase(true);
    else if (e.key === '1') setMode('focus');
    else if (e.key === '2') setMode('short');
    else if (e.key === '3') setMode('long');
  });

  // Keep accurate when returning from background tab
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.running) {
      onTick();
      acquireWakeLock();
    }
  });

  // Install prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    btnInstall.classList.remove('hidden');
  });
  btnInstall.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    btnInstall.classList.add('hidden');
  });

  // Auto-update PWA cleanly
  let swReg = null;
  let reloading = false;

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          swReg = reg;
          reg.update().catch(() => {});
        })
        .catch(() => {});
    });

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading) return;
      if (state.running) {
        showToast('Mise à jour prête (rechargez à la pause)');
        return;
      }
      reloading = true;
      window.location.reload();
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && swReg) swReg.update().catch(() => {});
    });
  }

  $('btnForceUpdate').addEventListener('click', async () => {
    showToast('Mise à jour en cours…');
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if (swReg) await swReg.update();
    } catch (_) {}
    window.location.reload();
  });

  load();
  render();
})();
