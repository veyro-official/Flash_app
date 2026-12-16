/* =========================================================
   audio.js — Звуковые эффекты через Web Audio API + кастомные mp3
   ========================================================= */

const AudioModule = (() => {
  let ctx = null;
  let muted = false;
  let loopTimerId = null;

  // === АНТИ-ПОВТОР ЗВУКОВЫХ ОПОВЕЩЕНИЙ ===
  // Каждый сигнал имеет уникальный id (timestamp из Firebase). Мы запоминаем
  // уже проигранные id в localStorage, чтобы одно и то же оповещение не
  // проигрывалось повторно при visibilitychange / focus / перезагрузке.
  const PLAYED_ALERTS_KEY = 'fp_hide_seek_played_alerts_v1';
  const ALERT_MAX_AGE_MS = 10000;          // сигналы старше 10 секунд игнорируем
  const ALERT_HISTORY_TTL_MS = 6 * 60 * 60 * 1000;
  const ALERT_HISTORY_LIMIT = 300;

  // Серверное время (как в firebase.js) — чтобы возраст сигнала не зависел
  // от локальных часов устройства.
  function serverNow() {
    if (window.FirebaseModule && typeof window.FirebaseModule.serverNow === 'function') {
      return window.FirebaseModule.serverNow();
    }
    return Date.now();
  }

  function readPlayedAlerts() {
    try {
      const raw = localStorage.getItem(PLAYED_ALERTS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(arr)) return [];
      const now = serverNow();
      return arr.filter((item) => item && typeof item.id === 'string' && now - (Number(item.at) || 0) < ALERT_HISTORY_TTL_MS);
    } catch (e) {
      return [];
    }
  }

  function writePlayedAlerts(list) {
    try {
      localStorage.setItem(PLAYED_ALERTS_KEY, JSON.stringify(list.slice(-ALERT_HISTORY_LIMIT)));
    } catch (e) {}
  }

  // Возвращает true, если оповещение новое и его можно проигрывать.
  // Даже устаревший сигнал помечается как обработанный, чтобы он не
  // «всплыл» позже при повторном срабатывании слушателя.
  function claimAlert(alertId, timestamp) {
    const id = String(alertId || '').trim();
    if (!id) return true;
    const now = serverNow();
    const history = readPlayedAlerts();

    if (history.some((item) => item.id === id)) {
      writePlayedAlerts(history);
      return false;
    }

    history.push({ id, at: now });
    writePlayedAlerts(history);

    const ts = Number(timestamp);
    if (Number.isFinite(ts) && ts > 0 && now - ts > ALERT_MAX_AGE_MS) {
      return false;
    }
    return true;
  }

  function resetAlertHistory() {
    try {
      localStorage.removeItem(PLAYED_ALERTS_KEY);
    } catch (e) {}
  }

  const ringtone = new Audio('ringtone.mp3');
  ringtone.loop = true;
  ringtone.preload = 'auto';

  const opoveshenie = new Audio('opoveshenie.mp3');
  opoveshenie.loop = false;
  opoveshenie.preload = 'auto';

  // Защита от звуков в момент выхода игрока из комнаты.
  function isBlockedByLeaving() {
    return Boolean(window.AppState && window.AppState.isLeavingRoom);
  }

  function ensureContext() {
    if (muted) return null;
    if (isBlockedByLeaving()) return null;
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        ctx = new AudioCtx();
      }
    }
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function init() {
    const unlock = () => {
      ensureContext();
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
  }

  function setMuted(val) {
    muted = Boolean(val);
    if (muted) {
      if (loopTimerId) {
        clearInterval(loopTimerId);
        loopTimerId = null;
      }
      stopRingtone();
      stopOpoveshenie();
    }
  }

  function isMuted() {
    return muted;
  }

  function stopAll() {
    if (loopTimerId) {
      clearInterval(loopTimerId);
      loopTimerId = null;
    }
    stopRingtone();
    stopOpoveshenie();
    // Рингтон входящего звонка живёт в voice-calls.js (отдельный Audio).
    try { window.VoiceCallModule?.stopRingtone?.(); } catch (e) {}
  }

  // Возобновление аудио после сворачивания/возврата вкладки (iOS Safari / Android Chrome).
  function resume() {
    if (muted) return;
    ensureContext();
    try {
      if (ringtone && !ringtone.paused && ringtone.play) {
        const p = ringtone.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (e) {}
  }

  function playRingtone() {
    if (muted) return;
    if (isBlockedByLeaving()) return;
    if (loopTimerId) {
      clearInterval(loopTimerId);
      loopTimerId = null;
    }
    try {
      ringtone.pause();
      ringtone.currentTime = 0;
      ringtone.loop = true;
      const p = ringtone.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {}
  }

  function stopRingtone() {
    try {
      ringtone.pause();
      ringtone.currentTime = 0;
    } catch (e) {}
  }

  function playOpoveshenie(alertId, timestamp) {
    if (muted) return;
    if (isBlockedByLeaving()) return;
    if (alertId && !claimAlert(alertId, timestamp)) return;
    try {
      opoveshenie.pause();
      opoveshenie.currentTime = 0;
      opoveshenie.loop = false;
      const p = opoveshenie.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {}
  }

  function stopOpoveshenie() {
    try {
      opoveshenie.pause();
      opoveshenie.currentTime = 0;
    } catch (e) {}
  }

  function playTone({ freq = 440, endFreq = null, duration = 0.25, type = 'sawtooth', gainPeak = 1.0, delay = 0 }) {
    const audioCtx = ensureContext();
    if (!audioCtx) return;

    const startTime = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);
    if (endFreq !== null) {
      osc.frequency.linearRampToValueAtTime(endFreq, startTime + duration);
    }

    const peak = Math.min(1.0, Math.max(0.05, gainPeak));
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.exponentialRampToValueAtTime(peak, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(audioCtx.destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  function playTick() {
    playTone({ freq: 880, duration: 0.08, type: 'square', gainPeak: 0.85 });
  }

  function playRouletteTick() {
    playTone({ freq: 560, endFreq: 740, duration: 0.07, type: 'sawtooth', gainPeak: 0.85 });
  }

  function playRoleReveal(isSeeker = false) {
    if (isSeeker) {
      playTone({ freq: 260, endFreq: 660, duration: 0.35, type: 'sawtooth', gainPeak: 1.0, delay: 0 });
      playTone({ freq: 390, endFreq: 880, duration: 0.45, type: 'square', gainPeak: 1.0, delay: 0.18 });
    } else {
      playTone({ freq: 440, duration: 0.16, type: 'triangle', gainPeak: 0.95, delay: 0 });
      playTone({ freq: 554.37, duration: 0.16, type: 'triangle', gainPeak: 0.95, delay: 0.12 });
      playTone({ freq: 659.25, duration: 0.28, type: 'triangle', gainPeak: 1.0, delay: 0.24 });
    }
  }

  function playSirenBurst() {
    playTone({ freq: 520, endFreq: 1180, duration: 0.45, type: 'sawtooth', gainPeak: 1.0, delay: 0 });
    playTone({ freq: 1180, endFreq: 520, duration: 0.45, type: 'square', gainPeak: 1.0, delay: 0.45 });
  }

  function playSiren(durationSec = 5, alertId, timestamp) {
    if (muted) return;
    if (isBlockedByLeaving()) return;
    if (alertId && !claimAlert(alertId, timestamp)) return;
    playOpoveshenie();
    const totalMs = Math.max(1000, Math.min(60000, (Number(durationSec) || 5) * 1000));
    if (loopTimerId) {
      clearInterval(loopTimerId);
      loopTimerId = null;
    }
    const startedAt = serverNow();
    loopTimerId = setInterval(() => {
      if (muted || serverNow() - startedAt >= totalMs || !opoveshenie.paused) {
        clearInterval(loopTimerId);
        loopTimerId = null;
        return;
      }
      playSirenBurst();
    }, 900);
  }

  function playCallRing(durationSec = 6) {
    if (muted) return;
    if (isBlockedByLeaving()) return;
    // Рингтон входящего звонка — только аудиофайл ringtone.mp3.
    playRingtone();
    void durationSec;
  }

  // === ЗВУКИ ===

  // 3 гудка по окончании фазы пряток
  function playHideEndBeeps() {
    if (muted) return;
    playTone({ freq: 880, duration: 0.16, type: 'square', gainPeak: 0.95, delay: 0 });
    playTone({ freq: 880, duration: 0.16, type: 'square', gainPeak: 0.95, delay: 0.4 });
    playTone({ freq: 1046.5, duration: 0.28, type: 'square', gainPeak: 1.0, delay: 0.8 });
  }

  // Звук при получении достижения
  function playAchievementSound() {
    if (muted) return;
    playTone({ freq: 523.25, duration: 0.14, type: 'triangle', gainPeak: 0.9, delay: 0 });
    playTone({ freq: 659.25, duration: 0.14, type: 'triangle', gainPeak: 0.9, delay: 0.12 });
    playTone({ freq: 783.99, duration: 0.14, type: 'triangle', gainPeak: 0.9, delay: 0.24 });
    playTone({ freq: 1046.5, duration: 0.4, type: 'triangle', gainPeak: 1.0, delay: 0.36 });
  }

  // Звук новому Воде в режиме "Хаос"
  function playChaosSeekerSound() {
    if (muted) return;
    playTone({ freq: 220, endFreq: 880, duration: 0.6, type: 'sawtooth', gainPeak: 1.0, delay: 0 });
    playTone({ freq: 440, endFreq: 1320, duration: 0.8, type: 'square', gainPeak: 0.95, delay: 0.2 });
    playTone({ freq: 1320, duration: 0.3, type: 'triangle', gainPeak: 0.9, delay: 0.9 });
  }

  return {
    init,
    setMuted,
    isMuted,
    stopAll,
    resume,
    playTick,
    playRouletteTick,
    playRoleReveal,
    playSiren,
    playCallRing,
    playRingtone,
    stopRingtone,
    playOpoveshenie,
    stopOpoveshenie,
    playHideEndBeeps,
    playAchievementSound,
    playChaosSeekerSound,
    claimAlert,
    resetAlertHistory
  };
})();

window.AudioModule = AudioModule;