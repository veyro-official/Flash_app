/* =========================================================
   game.js — Рулетка ролей, режимы игры, таймеры, звонки,
             фаза пряток, чаты, статистика
   ========================================================= */

const ROLE_META = {
  seeker: {
    emoji: '🔴',
    label: 'Вода / Искатель',
    desc: 'Найдите всех прячущихся в батутном центре или вызовите их на встроенный видеозвонок!'
  },
  hider: {
    emoji: '🟢',
    label: 'Прячущийся',
    desc: 'Спрячьтесь на арене и не попадайтесь воде. Будьте готовы ответить на встроенный видеозвонок!'
  },
  zombie: {
    emoji: '🧟',
    label: 'Зомби',
    desc: 'Вы заражены! Теперь вы помогаете воде искать остальных прячущихся.'
  }
};

const MODE_LABELS = {
  classic: 'Обычный',
  zombie: 'Зомби',
  double_seeker: 'Двойной искатель',
  chaos: 'Хаос'
};

const EXISTING_MODES = ['classic', 'zombie', 'double_seeker', 'chaos'];
const ROULETTE_DURATION_MS = 3500;

let gameTimerInterval = null;
let rouletteInterval = null;
let rouletteForceTimeout = null;
let callModalCountdownInterval = null;
let activeRouletteToken = null;
let lastAlertPlayedAt = null;
let lastSignalAllValue = null;
// Защита от локального «эха» сигнала, отправленного с этого же устройства.
let selfSignalEchoGuardUntil = 0;
let lastPersonalAlertAt = null;
let lastPersonalAlertFlag = null;
let lastHandledCallId = null;
let subscribedAlertRoomCode = null;
let dbRoomAlertRef = null;
let lastRenderedRole = null;
let lastRenderedCallSignature = null;
let callTimeoutHandledId = null;
let forceClosedCallId = null;
let gameEventsBound = false;
let lastHideBeepsForHideUntil = null;
let lastChaosSeekerId = null;
let lastChaosAtSeen = null;
let lastAutoAlertKey = null;
let lastRoomWideAlertKey = null;
let lastPersonalAlertKey = null;
let rouletteRevealToken = null;
let currentChatChannel = null;
let lastMutedState = null;

// Единое серверное время (см. firebase.js). Все таймеры и кулдауны в игре
// должны считаться только через эту функцию, а не через локальные часы устройства.
function serverNow() {
  if (window.FirebaseModule && typeof window.FirebaseModule.serverNow === 'function') {
    return window.FirebaseModule.serverNow();
  }
  return Date.now();
}

function resolveActiveRoomCode(explicitCode) {
  if (explicitCode) {
    const clean = String(explicitCode).trim().toUpperCase();
    window.roomCode = clean;
    if (window.AppState) window.AppState.roomCode = clean;
    return clean;
  }
  const fromState = window.AppState?.roomCode || window.AppState?.roomData?.code;
  if (fromState) {
    const clean = String(fromState).trim().toUpperCase();
    window.roomCode = clean;
    return clean;
  }
  if (window.roomCode) {
    return String(window.roomCode).trim().toUpperCase();
  }
  try {
    const saved = localStorage.getItem('fp_hide_seek_active_room_v1');
    if (saved) {
      const clean = String(saved).trim().toUpperCase();
      window.roomCode = clean;
      if (window.AppState) window.AppState.roomCode = clean;
      return clean;
    }
  } catch {}
  return '';
}

function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function getPlayerByUid(room, uid) {
  if (!room || !room.players) return null;
  if (uid && room.players[uid]) {
    return { id: uid, uid, ...room.players[uid] };
  }
  if (uid) {
    const found = Object.entries(room.players).find(([key, val]) => val && (val.id === uid || val.uid === uid || key === uid));
    if (found) {
      return { id: found[0], uid, ...found[1] };
    }
  }
  return null;
}

function getCurrentPlayerRecord(room) {
  const players = room?.players || {};
  const user = window.AppState?.user || {};
  const uid = user.id || user.uid || '';

  const byUid = getPlayerByUid(room, uid);
  if (byUid) {
    return byUid;
  }

  if (user.nick) {
    const matchedByNick = Object.entries(players).find(
      ([, p]) => p && p.nick && String(p.nick).toLowerCase() === String(user.nick).toLowerCase()
    );
    if (matchedByNick) {
      return { id: matchedByNick[0], uid: uid || matchedByNick[0], ...matchedByNick[1] };
    }
  }

  return { id: uid || 'player', uid, role: 'hider', status: 'alive' };
}

function formatSeconds(totalSec) {
  const sec = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getSignalDuration(room, player) {
  const pDur = Number(player?.alertDurationSec);
  if (pDur > 0) return pDur;
  const rDur = Number(room?.signalDurationSeconds || room?.settings?.signalDurationSeconds);
  if (rDur > 0) return rDur;
  return 5;
}

function getCurrentUserId() {
  return window.AppState?.user?.id || window.AppState?.user?.uid || '';
}

function getSignalInitiatorId(room) {
  const initiatorId = room?.signalAllBy || room?.signalAllInitiatorId || room?.forceAlertBy || '';
  if (!initiatorId) return '';
  // Инициатор относится только к своему сигналу: если signalAll обновили
  // извне (например, админ), старый инициатор больше не считается текущим.
  const signalValue = room?.signalAll;
  const initiatorSignal = room?.signalAllByAt ?? room?.signalAllInitiatorAt;
  if (signalValue && initiatorSignal && initiatorSignal !== signalValue) return '';
  return initiatorId;
}

function isSignalAllInitiator(room, player) {
  const initiatorId = getSignalInitiatorId(room);
  if (!initiatorId) return false;
  const uid = getCurrentUserId();
  const meId = player?.id || player?.uid || '';
  return Boolean(uid && initiatorId === uid) || Boolean(meId && initiatorId === meId);
}

// Проверяем, что текущий игрок — «Вода» (по uid, id и нику), даже если
// локальная запись игрока ещё не успела обновиться после смены роли.
function isCurrentPlayerSeeker(room, player) {
  if (player?.role === 'seeker') return true;
  const uid = getCurrentUserId();
  const meId = player?.id || player?.uid || '';
  const byUid = uid ? getPlayerByUid(room, uid) : null;
  if (byUid?.role === 'seeker') return true;
  if (meId && meId !== uid) {
    const byId = getPlayerByUid(room, meId);
    if (byId?.role === 'seeker') return true;
  }
  if (player?.nick) {
    const nick = String(player.nick).toLowerCase();
    const byNick = Object.values(room?.players || {}).find(
      (p) => p && p.role === 'seeker' && p.nick && String(p.nick).toLowerCase() === nick
    );
    if (byNick) return true;
  }
  return false;
}

// «Вода» (seeker) не должна слышать звук, который сама же инициировала.
function shouldPlaySignalAllSound(room, player) {
  if (!player) return false;
  // «Вода» никогда не слышит оповещение «Оповестить всех».
  if (isCurrentPlayerSeeker(room, player)) return false;
  if (isSignalAllInitiator(room, player)) return false;
  // Свежий сигнал, отправленный с этого устройства, не проигрываем локально.
  if (serverNow() < selfSignalEchoGuardUntil) return false;
  return true;
}

// Общий сигнал комнаты. Админ и Вода пишут и forceAlertAt, и signalAll,
// поэтому объединяем их в один ключ — сигнал должен прозвучать ровно один раз.
function getRoomWideAlertEvent(room) {
  const signalAll = room?.signalAll;
  const forceAlertAt = room?.forceAlertAt;
  if (signalAll) {
    return { key: `signalAll:${signalAll}`, timestamp: Number(signalAll) || 0 };
  }
  if (forceAlertAt) {
    return { key: `forceAlertAt:${forceAlertAt}`, timestamp: Number(forceAlertAt) || 0 };
  }
  return null;
}

// Подавляет локальное воспроизведение сигнала, отправленного с этого устройства.
function suppressSelfSignalEcho(durationMs = 5000) {
  selfSignalEchoGuardUntil = Math.max(selfSignalEchoGuardUntil, serverNow() + Math.max(0, Number(durationMs) || 0));
}

// Персональное оповещение пишется сразу двумя полями (personalAlertAt и alertFlag).
// Объединяем их в одно событие, чтобы звук не проигрывался дважды.
function getPersonalAlertEvent(player) {
  const personalAlertAt = player?.personalAlertAt;
  const alertFlag = player?.alertFlag;
  if (personalAlertAt) {
    return { key: `personalAlertAt:${personalAlertAt}`, timestamp: Number(alertFlag) || Number(personalAlertAt) || 0 };
  }
  if (alertFlag) {
    return { key: `alertFlag:${alertFlag}`, timestamp: Number(alertFlag) || 0 };
  }
  return null;
}

function handlePersonalAlert(room, player, dur, { fromSync } = {}) {
  const event = getPersonalAlertEvent(player);
  if (!event || event.key === lastPersonalAlertKey) return;
  lastPersonalAlertKey = event.key;
  if (player?.personalAlertAt) lastPersonalAlertAt = player.personalAlertAt;
  if (player?.alertFlag) lastPersonalAlertFlag = player.alertFlag;
  playUniqueRoomAlert({
    id: event.key,
    timestamp: event.timestamp,
    durationSec: dur,
    message: fromSync
      ? '🔊 Персональное звуковое оповещение от воды!'
      : '🔊 Персональное звуковое оповещение!',
    log: fromSync
      ? '🔊 Вода отправила вам персональное звуковое оповещение!'
      : '🔊 Получено персональное звуковое оповещение!'
  });
}

function getCallRingDuration(room) {
  const callTimeoutSec = Number(room?.settings?.callTimeoutSeconds) || 60;
  return Math.max(60, callTimeoutSec + 5);
}

// Кулдауны способностей роли «Вода».
const WATER_SOUND_COOLDOWN_MS = 60 * 1000;
// Интервал видеозвонков Воды: по умолчанию 5 минут, меняется в админке
// (room.settings.waterCallIntervalSeconds / global_settings).
const WATER_CALL_INTERVAL_DEFAULT_SEC = 300;
const WATER_CALL_INTERVAL_MIN_SEC = 10;
const WATER_CALL_INTERVAL_MAX_SEC = 3600;
const WATER_SOUND_COOLDOWN_FIELD = 'waterSoundCooldownUntil';
const WATER_CALL_COOLDOWN_FIELD = 'waterCallCooldownUntil';

function getWaterCallIntervalSec(room) {
  const value = Number(room?.settings?.waterCallIntervalSeconds);
  if (Number.isFinite(value) && value > 0) {
    return Math.min(WATER_CALL_INTERVAL_MAX_SEC, Math.max(WATER_CALL_INTERVAL_MIN_SEC, Math.round(value)));
  }
  return WATER_CALL_INTERVAL_DEFAULT_SEC;
}

function getWaterCallCooldownMs(room) {
  return getWaterCallIntervalSec(room) * 1000;
}

function getWaterCooldownRemainingSec(player, field) {
  const until = Number(player?.[field]) || 0;
  if (!until) return 0;
  return Math.max(0, Math.ceil((until - serverNow()) / 1000));
}

function setLocalPlayerAbilityField(playerId, field, value) {
  const room = window.AppState?.roomData;
  if (!room || !room.players || !playerId) return;
  if (room.players[playerId]) {
    room.players[playerId] = { ...room.players[playerId], [field]: value };
    return;
  }
  const key = Object.keys(room.players).find((id) => room.players[id]?.id === playerId);
  if (key) {
    room.players[key] = { ...room.players[key], [field]: value };
  }
}

function markWaterAbilityUsed(room, player, field, cooldownMs) {
  if (!player?.id) return 0;
  const until = Math.round(serverNow()) + cooldownMs;
  setLocalPlayerAbilityField(player.id, field, until);
  updatePlayerInDb(room?.code, player.id, { [field]: until });
  return until;
}

function isRoomHidePhase(room) {
  const hideUntil = Number(room?.hideUntil) || 0;
  return hideUntil > 0 && serverNow() < hideUntil;
}

// Возвращает настройки таймингов раунда. Время считается от окончания фазы
// пряток (hideUntil / startTime / gameStartedAt), т.е. от реального старта игры.
function getRoundTiming(room) {
  const now = serverNow();
  const settings = room?.settings || {};
  const hideUntil = Number(room?.hideUntil) || 0;
  const activeStartedAt = hideUntil
    || Number(room?.gameStartedAt)
    || Number(room?.startTime)
    || Number(room?.roundStartedAt)
    || now;
  const elapsedSec = Math.max(0, Math.floor((now - activeStartedAt) / 1000));
  const alertSec = Math.round((settings.alertAfterMinutes ?? 15) * 60);
  // Видеозвонки Воды открываются через waterCallIntervalSeconds
  // после старта активной игры (по умолчанию 5 минут = 300 с).
  const waterCallIntervalSec = getWaterCallIntervalSec(room);
  const callUnlockSec = waterCallIntervalSec;
  const totalLimitSec = Math.round((settings.totalGameMinutes ?? 45) * 60);
  return {
    now,
    activeStartedAt,
    elapsedSec,
    alertSec,
    waterCallIntervalSec,
    callUnlockSec,
    totalLimitSec,
    inHidePhase: hideUntil > 0 && now < hideUntil,
    callUnlocked: elapsedSec >= callUnlockSec
  };
}

function updateWaterAlertAllButton(room, player) {
  const btn = document.getElementById('btn-seeker-alert-all');
  if (!btn) return;
  const currentRoom = room || window.AppState?.roomData;
  const me = player || getCurrentPlayerRecord(currentRoom);

  if (!me || me.role !== 'seeker') {
    btn.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = '🔊 Оповестить всех';
    return;
  }

  const muted = Boolean(me.muted);
  const remaining = getWaterCooldownRemainingSec(me, WATER_SOUND_COOLDOWN_FIELD);
  btn.classList.toggle('hidden', muted);
  btn.disabled = muted || isRoomHidePhase(currentRoom) || remaining > 0;
  btn.textContent = remaining > 0
    ? `🔊 Оповестить всех (${remaining} с)`
    : '🔊 Оповестить всех';
}

function refreshWaterAbilityButtons(room) {
  const currentRoom = room || window.AppState?.roomData;
  const me = getCurrentPlayerRecord(currentRoom);
  updateWaterAlertAllButton(currentRoom, me);
  if (me.role === 'seeker' || me.role === 'zombie') {
    renderTargetsList(currentRoom, me.role === 'seeker');
  }
}

function playAlertSoundSafe(durationSec = 5) {
  if (window.AudioModule && typeof window.AudioModule.playSiren === 'function') {
    window.AudioModule.playSiren(durationSec);
  } else if (window.AudioModule && typeof window.AudioModule.playCallRing === 'function') {
    window.AudioModule.playCallRing(durationSec);
  }
}

// Каждое оповещение имеет уникальный id (timestamp из Firebase).
// Уже проигранные id хранятся в localStorage (audio.js#claimAlert), поэтому
// visibilitychange / focus / перезагрузка вкладки не проигрывают сигнал повторно.
function playUniqueRoomAlert({ id, timestamp, durationSec, message, log }) {
  const alertId = String(id || '').trim();
  if (!alertId) return false;

  if (window.AudioModule?.claimAlert) {
    if (!window.AudioModule.claimAlert(alertId, Number(timestamp) || 0)) {
      return false;
    }
  }

  playAlertSoundSafe(durationSec);
  if (message) {
    if (typeof window.showAlertToast === 'function') {
      window.showAlertToast(alertId, message);
    } else if (typeof window.showToast === 'function') {
      window.showToast(message);
    }
  }
  if (log) appendHiderLog(log);
  return true;
}

function getDbRoomRef(roomCode) {
  const code = resolveActiveRoomCode(roomCode);
  if (!code) return null;
  if (typeof firebase !== 'undefined' && firebase.database) {
    return firebase.database().ref(`rooms/${code}`);
  }
  return null;
}

function getServerTimestampValue() {
  if (window.FirebaseModule && typeof window.FirebaseModule.serverTimestamp === 'function') {
    return window.FirebaseModule.serverTimestamp();
  }
  if (typeof firebase !== 'undefined' && firebase.database && firebase.database.ServerValue) {
    return firebase.database.ServerValue.TIMESTAMP;
  }
  return Date.now();
}

function updateRoomInDb(roomCode, patch) {
  const code = resolveActiveRoomCode(roomCode);
  if (!code) return Promise.resolve();
  const ref = getDbRoomRef(code);
  if (ref) {
    return ref.update(patch).catch((e) => {
      console.error('[updateRoomInDb] error:', e);
    });
  }
  if (window.FirebaseModule && typeof window.FirebaseModule.updateRoomFields === 'function') {
    return window.FirebaseModule.updateRoomFields(code, patch).catch((e) => {
      console.error('[updateRoomInDb fallback] error:', e);
    });
  }
  return Promise.resolve();
}

function updatePlayerInDb(roomCode, playerId, patch) {
  const code = resolveActiveRoomCode(roomCode);
  if (!code || !playerId) return Promise.resolve();
  if (typeof firebase !== 'undefined' && firebase.database) {
    return firebase.database().ref(`rooms/${code}/players/${playerId}`).update(patch).catch((e) => {
      console.error('[updatePlayerInDb] error:', e);
    });
  }
  if (window.FirebaseModule && typeof window.FirebaseModule.updatePlayerInRoom === 'function') {
    return window.FirebaseModule.updatePlayerInRoom(code, playerId, patch).catch((e) => {
      console.error('[updatePlayerInDb fallback] error:', e);
    });
  }
  return Promise.resolve();
}

function resetAlertState() {
  lastAlertPlayedAt = null;
  lastSignalAllValue = null;
  lastRoomWideAlertKey = null;
  lastPersonalAlertKey = null;
  rouletteRevealToken = null;
  selfSignalEchoGuardUntil = 0;
  lastPersonalAlertAt = null;
  lastPersonalAlertFlag = null;
  lastHandledCallId = null;
  callTimeoutHandledId = null;
  forceClosedCallId = null;
  lastRenderedRole = null;
  lastRenderedCallSignature = null;
  lastHideBeepsForHideUntil = null;
  lastChaosSeekerId = null;
  lastChaosAtSeen = null;
  lastAutoAlertKey = null;
  currentChatChannel = null;
  lastMutedState = null;
}

function detachAlerts() {
  if (dbRoomAlertRef) {
    try { dbRoomAlertRef.off(); } catch (e) {}
    dbRoomAlertRef = null;
  }
  subscribedAlertRoomCode = null;
  if (window.AudioModule?.stopAll) window.AudioModule.stopAll();
  if (window.VoiceCallModule?.detach) {
    try { window.VoiceCallModule.detach(); } catch (e) {}
  } else if (window.VoiceCallModule?.leaveCall) {
    try { window.VoiceCallModule.leaveCall('room_exit', false); } catch (e) {}
  }
  resetAlertState();
}

function subscribeToAlertSignals(room) {
  const roomCode = resolveActiveRoomCode(room?.code);
  if (!roomCode || subscribedAlertRoomCode === roomCode) return;
  const ref = getDbRoomRef(roomCode);
  if (!ref) return;

  if (dbRoomAlertRef) {
    dbRoomAlertRef.off();
  }
  resetAlertState();
  subscribedAlertRoomCode = roomCode;
  dbRoomAlertRef = ref;

  ref.on('value', (snap) => {
    const val = snap.val();
    if (!val) return;
    const mergedRoom = { ...(window.AppState?.roomData || {}), ...val, code: roomCode };
    if (window.AppState) {
      window.AppState.roomCode = roomCode;
      window.AppState.roomData = mergedRoom;
    }

    const uid = window.AppState?.user?.id || window.AppState?.user?.uid || '';
    const playerData = getPlayerByUid(mergedRoom, uid) || getCurrentPlayerRecord(mergedRoom);
    console.log("Моя роль из БД:", playerData?.role);

    const myId = playerData?.id || uid;
    const dur = getSignalDuration(val, playerData);

    const roomWideAlert = getRoomWideAlertEvent(val);
    if (roomWideAlert && roomWideAlert.key !== lastRoomWideAlertKey) {
      lastRoomWideAlertKey = roomWideAlert.key;
      if (val.signalAll) lastSignalAllValue = val.signalAll;
      if (val.forceAlertAt) lastAlertPlayedAt = val.forceAlertAt;
      if (shouldPlaySignalAllSound(val, playerData)) {
        playUniqueRoomAlert({
          id: roomWideAlert.key,
          timestamp: roomWideAlert.timestamp,
          durationSec: dur,
          message: val.signalAll ? '🔊 Сигнал всем игрокам!' : '🚨 Внимание! Звуковой сигнал!',
          log: val.signalAll ? '🔊 Отправлен сигнал всем игрокам!' : '🚨 Прозвучал звуковой сигнал!'
        });
      }
    }
    if (playerData) {
      handlePersonalAlert(val, playerData, dur, { fromSync: false });
    }

    const roleChanged = Boolean(playerData?.role && playerData.role !== lastRenderedRole);

    if (val.mode === 'chaos' && val.status === 'playing') {
      const seekerEntry = Object.entries(val.players || {})
        .find(([, p]) => p && p.role === 'seeker');
      const currentSeekerId = seekerEntry ? (seekerEntry[1].id || seekerEntry[0]) : null;
      const chaosStamp = val.lastChaosAt || null;
      const chaosJustHappened = chaosStamp !== lastChaosAtSeen;
      if (currentSeekerId && currentSeekerId !== lastChaosSeekerId) {
        const shouldAnnounce = currentSeekerId === myId
          && playerData?.role === 'seeker'
          && (lastChaosSeekerId !== null || chaosJustHappened || roleChanged);
        if (shouldAnnounce) {
          window.AudioModule?.playChaosSeekerSound?.();
          window.showToast('🌀 Вы теперь Вода!');
        }
      }
      if (currentSeekerId) lastChaosSeekerId = currentSeekerId;
      lastChaosAtSeen = chaosStamp;
    }

    if (!window.AppState?.isAdminView) {
      if (val.status === 'playing') {
        syncGameState(mergedRoom);
      } else if (val.status === 'roulette') {
        if (roleChanged) handleRoulettePhase(mergedRoom);
      }
    }

    if (window.VoiceCallModule && typeof window.VoiceCallModule.sync === 'function') {
      try {
        window.VoiceCallModule.sync(mergedRoom, playerData);
      } catch (e) {
        console.warn('[voice-calls] sync failed:', e);
      }
    }

    if (currentChatChannel) {
      renderChatModalMessages();
    }
  });
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function assignRolesForPlayers(playersMap, mode) {
  const rawIds = Object.keys(playersMap || {});
  // Выбывшие игроки не могут снова стать Водой (важно для режима «Хаос»).
  const aliveIds = rawIds.filter((id) => playersMap?.[id]?.status !== 'eliminated');
  const pool = aliveIds.length ? aliveIds : rawIds;
  const ids = shuffle(pool);
  const roles = {};
  rawIds.forEach((id) => {
    roles[id] = 'hider';
  });

  if (ids.length === 0) return roles;

  if (mode === 'double_seeker') {
    roles[ids[0]] = 'seeker';
    if (ids.length >= 2) {
      roles[ids[1]] = 'seeker';
    }
  } else {
    const seekerIndex = Math.floor(Math.random() * ids.length);
    roles[ids[seekerIndex]] = 'seeker';
  }
  return roles;
}

function hasAssignedSeeker(playersMap) {
  return Object.values(playersMap || {}).some((p) => p && p.role === 'seeker');
}

function stopRouletteTimers() {
  if (rouletteInterval) {
    clearInterval(rouletteInterval);
    rouletteInterval = null;
  }
  if (rouletteForceTimeout) {
    clearTimeout(rouletteForceTimeout);
    rouletteForceTimeout = null;
  }
}

function stopCallModalCountdown() {
  if (callModalCountdownInterval) {
    clearInterval(callModalCountdownInterval);
    callModalCountdownInterval = null;
  }
}

function forceCloseCallModalLocally(callId) {
  stopCallModalCountdown();
  if (callId) {
    forceClosedCallId = callId;
  }
  document.getElementById('hider-call-modal')?.classList.add('hidden');
  document.getElementById('seeker-call-modal')?.classList.add('hidden');
  if (window.AudioModule?.stopRingtone) {
    window.AudioModule.stopRingtone();
  } else if (window.AudioModule?.stopAll) {
    window.AudioModule.stopAll();
  }
}

// Момент старта активной игры (после фазы пряток).
function getEffectiveRoundStartedAt(room) {
  if (!room) return serverNow();
  if (Number(room.hideUntil) > 0) return Number(room.hideUntil);
  if (Number(room.gameStartedAt) > 0) return Number(room.gameStartedAt);
  if (Number(room.startTime) > 0) return Number(room.startTime);
  if (Number(room.roundStartedAt) > 0) return Number(room.roundStartedAt);
  if (Number(room.rouletteStartedAt) > 0) return Number(room.rouletteStartedAt) + ROULETTE_DURATION_MS;
  return serverNow();
}

// Переход из рулетки в игру. Записывать таймеры в БД должен только хост
// (или админ) и только один раз — через транзакцию, чтобы устройства
// не перезаписывали hideUntil/roundStartedAt друг друга.
async function transitionToPlaying(roomCode, baseRoom) {
  stopRouletteTimers();
  const code = resolveActiveRoomCode(roomCode);
  const currentRoom = window.AppState?.roomData || baseRoom || {};
  if (!code) return;

  // Игра уже идёт — не сбрасываем таймеры, просто синхронизируем экран.
  if (currentRoom.status === 'playing' && Number(currentRoom.hideUntil) > 0) {
    syncGameState(currentRoom);
    return;
  }

  // Не начинаем игру раньше, чем закончится показ рулетки на всех устройствах.
  if (currentRoom.status === 'roulette') {
    const rouletteStartedAt = Number(currentRoom.rouletteStartedAt) || 0;
    if (rouletteStartedAt > 0 && serverNow() < rouletteStartedAt + ROULETTE_DURATION_MS) {
      return;
    }
  }

  const myUid = getCurrentUserId();
  const me = getCurrentPlayerRecord(currentRoom);
  const isHostOrAdmin = Boolean(window.AppState?.user?.isAdmin)
    || Boolean(myUid && currentRoom.hostId === myUid)
    || Boolean(currentRoom.hostId && me.id === currentRoom.hostId);
  // Переход пишет хост/админ. Если хост пропал, любой клиент может безопасно
  // выполнить идемпотентную транзакцию (повторный запуск таймеров исключён).
  void isHostOrAdmin;

  // Время пряток берём строго из актуальных настроек комнаты,
  // а если поля нет — из global_settings. Не сбрасываем на дефолт.
  let fallbackHideSec = Number(currentRoom.settings?.hideDurationSeconds ?? currentRoom.settings?.prepSeconds);
  if (!Number.isFinite(fallbackHideSec) || fallbackHideSec <= 0) {
    try {
      const gs = await window.FirebaseModule?.getGlobalSettings?.();
      fallbackHideSec = Number(gs?.hideDurationSeconds ?? gs?.prepSeconds);
    } catch (e) {}
  }
  if (!Number.isFinite(fallbackHideSec) || fallbackHideSec <= 0) fallbackHideSec = 90;
  fallbackHideSec = Math.min(300, Math.max(10, fallbackHideSec));

  let appliedRoom = null;
  const dbRef = getDbRoomRef(code);

  if (dbRef && typeof dbRef.transaction === 'function') {
    try {
      const tx = await dbRef.transaction((cur) => {
        if (!cur) return cur;
        if (cur.status === 'playing' && Number(cur.hideUntil) > 0) {
          // Игра уже запущена (другим клиентом/ранее) — не трогаем таймеры.
          // Возвращаем cur (а не undefined), чтобы snapshоt транзакции
          // гарантированно содержал актуальные серверные таймеры.
          return cur;
        }
        const roomSettings = cur.settings || {};
        let hideSec = Number(roomSettings.hideDurationSeconds ?? roomSettings.prepSeconds);
        if (!Number.isFinite(hideSec) || hideSec <= 0) hideSec = fallbackHideSec;
        hideSec = Math.min(300, Math.max(10, hideSec));
        const now = Math.round(serverNow());
        const hideUntil = now + Math.round(hideSec) * 1000;
        return {
          ...cur,
          status: 'playing',
          startTime: hideUntil,
          gameStartedAt: hideUntil,
          roundStartedAt: now,
          hideUntil,
          lastChaosAt: now
        };
      });
      if (tx && tx.snapshot && tx.snapshot.exists()) {
        appliedRoom = { ...currentRoom, ...(tx.snapshot.val() || {}), code };
      }
    } catch (e) {
      console.warn('[transitionToPlaying] transaction failed:', e);
    }
  }

  if (!appliedRoom) {
    const now = Math.round(serverNow());
    const hideUntil = now + Math.round(fallbackHideSec) * 1000;
    const patch = {
      status: 'playing',
      startTime: hideUntil,
      gameStartedAt: hideUntil,
      roundStartedAt: now,
      hideUntil,
      lastChaosAt: now
    };
    appliedRoom = { ...currentRoom, ...patch, code: code || currentRoom.code };
    updateRoomInDb(code, patch);
  }

  if (window.AppState) {
    window.AppState.roomCode = code;
    window.AppState.roomData = appliedRoom;
  }

  syncGameState(appliedRoom);
}

function startGameWithRoulette(roomCode, room, options = {}) {
  const code = resolveActiveRoomCode(roomCode || room?.code);
  if (!code || !room) return;
  subscribeToAlertSignals({ ...room, code });

  const selectedMode = options.randomMode
    ? EXISTING_MODES[Math.floor(Math.random() * EXISTING_MODES.length)]
    : (room.mode || 'classic');

  const assigned = assignRolesForPlayers(room.players, selectedMode);
  const updatedPlayers = {};

  Object.entries(room.players || {}).forEach(([id, p]) => {
    const playerId = p?.id || id;
    const assignedRole = assigned[playerId] || assigned[id] || 'hider';
    updatedPlayers[playerId] = {
      ...p,
      id: playerId,
      role: assignedRole,
      status: 'alive',
      eliminatedReason: '',
      muted: false
    };
    updatePlayerInDb(code, playerId, {
      role: assignedRole,
      status: 'alive',
      eliminatedReason: '',
      muted: false
    });
  });

  const startedRouletteAt = Math.round(serverNow());
  const patch = {
    mode: selectedMode,
    status: 'roulette',
    rolesGenerated: true,
    rouletteStartedAt: startedRouletteAt,
    roundStartedAt: null,
    startTime: null,
    gameStartedAt: null,
    hideUntil: null,
    lastChaosAt: null,
    players: updatedPlayers,
    callRequest: null,
    forceAlertAt: null,
    signalAll: null,
    signalAllBy: null,
    signalAllByAt: null,
    chats: null
  };

  activeRouletteToken = null;
  resetAlertState();
  stopRouletteTimers();
  stopCallModalCountdown();
  if (window.AudioModule?.stopAll) window.AudioModule.stopAll();

  const nextRoom = { ...(window.AppState?.roomData || room), ...patch, code };
  if (window.AppState) {
    window.AppState.roomCode = code;
    window.AppState.roomData = nextRoom;
  }

  updateRoomInDb(code, patch);
  handleRoulettePhase(nextRoom);
}

function handleRoulettePhase(room) {
  if (!room) return;
  const code = resolveActiveRoomCode(room.code);
  subscribeToAlertSignals({ ...room, code });

  let workingRoom = { ...room, code: code || room.code };
  const meRecord = getCurrentPlayerRecord(workingRoom);
  const isHostOrAdmin =
    workingRoom.hostId === meRecord.id ||
    workingRoom.hostId === window.AppState?.user?.id ||
    Boolean(window.AppState?.user?.isAdmin);

  if (!hasAssignedSeeker(workingRoom.players) && isHostOrAdmin && workingRoom.code) {
    const assigned = assignRolesForPlayers(workingRoom.players, workingRoom.mode || 'classic');
    const fixedPlayers = {};
    Object.entries(workingRoom.players || {}).forEach(([id, p]) => {
      const playerId = p?.id || id;
      const assignedRole = assigned[playerId] || assigned[id] || 'hider';
      fixedPlayers[playerId] = {
        ...p,
        id: playerId,
        role: assignedRole,
        status: p.status || 'alive',
        eliminatedReason: p.eliminatedReason || ''
      };
      updatePlayerInDb(workingRoom.code, playerId, {
        role: assignedRole,
        status: p.status || 'alive',
        eliminatedReason: p.eliminatedReason || ''
      });
    });
    workingRoom = { ...workingRoom, rolesGenerated: true, players: fixedPlayers };
    if (window.AppState) {
      window.AppState.roomData = workingRoom;
    }
    updateRoomInDb(workingRoom.code, {
      rolesGenerated: true,
      players: fixedPlayers
    });
  }

  if (workingRoom.status === 'playing') {
    transitionToPlaying(workingRoom.code, workingRoom);
    return;
  }

  const rouletteStartedAt = Number(workingRoom.rouletteStartedAt) || 0;
  const token = `${workingRoom.code}_${rouletteStartedAt}`;
  if (activeRouletteToken === token && window.AppState?.currentScreen !== 'screen-role-reveal') {
    // Возврат на экран рулетки (например, после выхода из админ-панели).
    window.showScreen('screen-role-reveal', { isDark: true });
  } else if (activeRouletteToken !== token) {
    window.showScreen('screen-role-reveal', { isDark: true });
  }

  const myPlayer = getCurrentPlayerRecord(workingRoom);

  const counts = { seeker: 0, hider: 0, zombie: 0 };
  Object.values(workingRoom.players || {}).forEach((p) => {
    if (counts[p.role] !== undefined) counts[p.role]++;
  });

  const countsGrid = document.getElementById('role-counts-grid');
  if (countsGrid) {
    countsGrid.innerHTML = '';
    Object.entries(counts).forEach(([roleKey, count]) => {
      if (count > 0) {
        const div = document.createElement('div');
        div.className = 'role-count-pill';
        div.textContent = `${ROLE_META[roleKey].emoji} ${ROLE_META[roleKey].label}: ${count}`;
        countsGrid.appendChild(div);
      }
    });
  }

  const card = document.getElementById('roulette-card');
  const emojiEl = document.getElementById('roulette-emoji');
  const titleEl = document.getElementById('roulette-title');
  const descEl = document.getElementById('roulette-desc');
  const statusEl = document.getElementById('roulette-status');
  const enterBtn = document.getElementById('btn-enter-game-screen');

  const showFinalRole = () => {
    const latestRoom = window.AppState?.roomData || workingRoom;
    const latestPlayer = getCurrentPlayerRecord(latestRoom);
    if (card) card.classList.remove('roulette-spinning');
    const finalRole = ROLE_META[latestPlayer.role] || ROLE_META.hider;
    if (emojiEl) emojiEl.textContent = finalRole.emoji;
    if (titleEl) titleEl.textContent = finalRole.label;
    if (descEl) descEl.textContent = finalRole.desc;
    if (statusEl) statusEl.textContent = 'Ваша роль определена!';
    if (enterBtn) enterBtn.classList.remove('hidden');
  };

  const startedAt = rouletteStartedAt;
  // Время рулетки считаем только по серверным часам, а не по локальному таймеру.
  const elapsedMs = startedAt ? Math.max(0, serverNow() - startedAt) : 0;
  const remainingMs = Math.max(0, ROULETTE_DURATION_MS - elapsedMs);

  const playRevealOnce = () => {
    if (rouletteRevealToken === token) return;
    rouletteRevealToken = token;
    if (window.AudioModule && typeof window.AudioModule.playRoleReveal === 'function') {
      const latestPlayer = getCurrentPlayerRecord(window.AppState?.roomData || workingRoom);
      window.AudioModule.playRoleReveal(latestPlayer.role === 'seeker');
    }
  };

  if (activeRouletteToken === token) {
    if (elapsedMs >= ROULETTE_DURATION_MS) {
      showFinalRole();
      playRevealOnce();
      transitionToPlaying(workingRoom.code, workingRoom);
    }
    return;
  }

  activeRouletteToken = token;
  stopRouletteTimers();

  if (elapsedMs >= ROULETTE_DURATION_MS) {
    // Игрок зашёл/вернулся в середине или в конце рулетки.
    showFinalRole();
    playRevealOnce();
    rouletteForceTimeout = setTimeout(() => {
      transitionToPlaying(workingRoom.code, workingRoom);
    }, 120);
    return;
  }

  if (card) card.classList.add('roulette-spinning');
  if (enterBtn) enterBtn.classList.add('hidden');
  if (statusEl) statusEl.textContent = 'Крутим рулетку ролей...';

  const pool = ['seeker', 'hider', 'zombie'];
  let ticks = 0;
  const maxTicks = Math.max(1, Math.min(10, Math.floor(remainingMs / 220) - 1));

  rouletteInterval = setInterval(() => {
    ticks++;
    const sample = ROLE_META[pool[ticks % pool.length]];
    if (emojiEl) emojiEl.textContent = sample.emoji;
    if (titleEl) titleEl.textContent = sample.label;
    if (descEl) descEl.textContent = 'Определяем вашу роль...';
    if (window.AudioModule && typeof window.AudioModule.playRouletteTick === 'function') {
      window.AudioModule.playRouletteTick();
    }

    if (ticks >= maxTicks || (startedAt && serverNow() - startedAt >= ROULETTE_DURATION_MS - 250)) {
      if (rouletteInterval) {
        clearInterval(rouletteInterval);
        rouletteInterval = null;
      }
      showFinalRole();
      playRevealOnce();
    }
  }, 220);

  rouletteForceTimeout = setTimeout(() => {
    stopRouletteTimers();
    showFinalRole();
    playRevealOnce();
    transitionToPlaying(workingRoom.code, workingRoom);
  }, remainingMs + 120);
}

function syncGameState(room) {
  stopRouletteTimers();
  if (!room) return;
  const code = resolveActiveRoomCode(room.code);
  const workingRoom = { ...room, code: code || room.code };
  subscribeToAlertSignals(workingRoom);

  const me = getCurrentPlayerRecord(workingRoom);
  console.log("Моя роль из БД:", me?.role);
  lastRenderedRole = me.role || 'hider';
  const dur = getSignalDuration(workingRoom, me);

  const roomWideAlert = getRoomWideAlertEvent(workingRoom);
  if (roomWideAlert && roomWideAlert.key !== lastRoomWideAlertKey) {
    lastRoomWideAlertKey = roomWideAlert.key;
    if (workingRoom.signalAll) lastSignalAllValue = workingRoom.signalAll;
    if (workingRoom.forceAlertAt) lastAlertPlayedAt = workingRoom.forceAlertAt;
    if (shouldPlaySignalAllSound(workingRoom, me)) {
      playUniqueRoomAlert({
        id: roomWideAlert.key,
        timestamp: roomWideAlert.timestamp,
        durationSec: dur,
        message: workingRoom.signalAll ? '🔊 Сигнал всем игрокам!' : '🚨 Внимание! Звуковой сигнал!',
        log: workingRoom.signalAll ? '🔊 Отправлен сигнал всем игрокам!' : '🚨 Прозвучал звуковой сигнал!'
      });
    }
  }

  handlePersonalAlert(workingRoom, me, dur, { fromSync: true });

  if (me.status === 'eliminated') {
    if (gameTimerInterval) {
      clearInterval(gameTimerInterval);
      gameTimerInterval = null;
    }
    forceCloseCallModalLocally();
    const reasonEl = document.getElementById('eliminated-reason');
    if (reasonEl) reasonEl.textContent = me.eliminatedReason || 'Вы выбыли из раунда.';
    document.getElementById('btn-eliminated-admin')?.classList.toggle('hidden', !window.AppState?.user?.isAdmin);
    window.showScreen('screen-eliminated', { isDark: true });
    return;
  }

  window.showScreen('screen-game', { isDark: true });

  const roleMeta = ROLE_META[me.role] || ROLE_META.hider;
  const roleBadgeEl = document.getElementById('game-my-role-badge');
  if (roleBadgeEl) {
    roleBadgeEl.textContent = `${roleMeta.emoji} ${roleMeta.label}${me.role === 'seeker' && me.muted ? ' 🔇 (мут)' : ''}`;
  }
  const modeBadgeEl = document.getElementById('game-mode-badge');
  if (modeBadgeEl) {
    modeBadgeEl.textContent = MODE_LABELS[workingRoom.mode] || 'Обычный';
  }

  if (me.role === 'seeker') {
    if (lastMutedState !== null && lastMutedState !== Boolean(me.muted)) {
      window.showToast(me.muted
        ? '🔇 Админ заглушил вас до конца раунда'
        : '🔊 Вам снова разрешены звуковые оповещения и звонки');
    }
    lastMutedState = Boolean(me.muted);
  }

  const isSeeker = me.role === 'seeker';
  const isSeekerOrZombie = me.role === 'seeker' || me.role === 'zombie';

  document.getElementById('seeker-panel')?.classList.toggle('hidden', !isSeekerOrZombie);
  document.getElementById('hider-panel')?.classList.toggle('hidden', isSeekerOrZombie);

  // Звуковые оповещения и звонки — только у роли «Вода».
  updateWaterAlertAllButton(workingRoom, me);

  const isAdmin = Boolean(window.AppState?.user?.isAdmin);
  document.getElementById('btn-game-admin')?.classList.toggle('hidden', !isAdmin);
  document.getElementById('btn-end-game')?.classList.toggle('hidden', !(isSeekerOrZombie || isAdmin));

  startTimersLoop(workingRoom);
  if (isSeekerOrZombie) {
    renderTargetsList(workingRoom, isSeeker, me);
  } else {
    const listEl = document.getElementById('seeker-targets-list');
    if (listEl) listEl.innerHTML = '';
  }
  syncCallModals(workingRoom, me);

  ensureGameChatControls(me.role);

  if (window.VoiceCallModule && typeof window.VoiceCallModule.sync === 'function') {
    try {
      window.VoiceCallModule.sync(workingRoom, me);
    } catch (e) {
      console.warn('[voice-calls] sync failed:', e);
    }
  }

  maybeAutoEndGame(workingRoom);
}

function maybeAutoEndGame(room) {
  if (!room || room.status !== 'playing') return;
  const uid = window.AppState?.user?.id;
  if (!uid) return;
  if (room.hostId !== uid && !window.AppState?.user?.isAdmin) return;

  const players = Object.values(room.players || {});
  if (players.length === 0) return;
  // Прячущихся не осталось (все пойманы или в режиме «Зомби» стали зомби) —
  // раунд завершается победой Воды. Раньше при нуле ролей «hider» выход был
  // ранним и игра в режиме «Зомби» никогда не заканчивалась автоматически.
  const aliveHiders = players.filter((p) => p && p.role === 'hider' && p.status !== 'eliminated');
  if (aliveHiders.length === 0) {
    endGame(room.code, { winner: 'seeker' });
  }
}

function ensureEndGameConfirmModal() {
  let modal = document.getElementById('end-game-confirm-modal');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'end-game-confirm-modal';
  modal.className = 'hidden';
  modal.style.cssText =
    'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:2500;' +
    'display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#1a1a1a;color:#fff;border-radius:16px;width:100%;max-width:420px;padding:24px;border:1px solid rgba(255,255,255,0.12);box-shadow:0 8px 40px rgba(0,0,0,0.5);text-align:center;">
      <h3 style="margin:0 0 12px;font-size:20px;line-height:1.3;">Вы действительно хотите выйти из игры?</h3>
      <p style="margin:0 0 20px;color:#cfcfcf;font-size:14px;line-height:1.45;">Текущий раунд будет завершён, все вернутся в лобби.</p>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
        <button id="btn-end-game-confirm-yes" type="button" class="btn btn-danger btn-lg">Да (выйти)</button>
        <button id="btn-end-game-confirm-no" type="button" class="btn btn-ghost btn-lg" style="background:rgba(255,255,255,0.14);">Нет (остаться)</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  return modal;
}

function showEndGameConfirm(onConfirm) {
  const modal = ensureEndGameConfirmModal();
  modal.classList.remove('hidden');

  const yesBtn = document.getElementById('btn-end-game-confirm-yes');
  const noBtn = document.getElementById('btn-end-game-confirm-no');

  const close = () => {
    modal.classList.add('hidden');
    yesBtn?.removeEventListener('click', onYes);
    noBtn?.removeEventListener('click', onNo);
    modal.removeEventListener('click', onBackdrop);
  };
  const onYes = () => {
    close();
    if (typeof onConfirm === 'function') onConfirm();
  };
  const onNo = () => close();
  const onBackdrop = (e) => { if (e.target === modal) close(); };

  yesBtn?.addEventListener('click', onYes);
  noBtn?.addEventListener('click', onNo);
  modal.addEventListener('click', onBackdrop);
}
window.showEndGameConfirm = showEndGameConfirm;

function ensureGameChatControls(role) {
  const gameScreen = document.getElementById('screen-game');
  if (!gameScreen) return;

  let container = document.getElementById('game-chat-controls');
  if (!container) {
    container = document.createElement('div');
    container.id = 'game-chat-controls';
    container.style.cssText =
      'display:flex;gap:8px;justify-content:center;width:100%;' +
      'margin-top:4px;padding:8px 0 16px;box-sizing:border-box;';
  }

  const footerActions = gameScreen.querySelector('.game-footer-actions');
  if (footerActions) {
    if (footerActions.nextElementSibling !== container) {
      footerActions.insertAdjacentElement('afterend', container);
    }
  } else if (container.parentElement !== gameScreen) {
    gameScreen.appendChild(container);
  }

  const canPrivate = role === 'hider';
  const buttons = [];
  if (canPrivate) {
    buttons.push(`<button id="btn-chat-private" class="btn btn-secondary btn-sm" style="padding:10px 14px;flex:1;">💬 Личный</button>`);
  }
  buttons.push(`<button id="btn-chat-global" class="btn btn-primary btn-sm" style="padding:10px 14px;flex:1;">🌐 Общий</button>`);

  if (container.dataset.signature !== buttons.join('')) {
    container.innerHTML = buttons.join('');
    container.dataset.signature = buttons.join('');
    document.getElementById('btn-chat-private')?.addEventListener('click', () => openChatModal('private'));
    document.getElementById('btn-chat-global')?.addEventListener('click', () => openChatModal('global'));
  }
}

function ensureChatModal() {
  let modal = document.getElementById('chat-modal');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'chat-modal';
  modal.className = 'hidden';
  modal.style.cssText =
    'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:1000;' +
    'display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#1a1a1a;color:#fff;border-radius:16px;width:100%;max-width:480px;max-height:80vh;display:flex;flex-direction:column;border:1px solid rgba(255,255,255,0.1);">
      <div style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.1);display:flex;justify-content:space-between;align-items:center;">
        <strong id="chat-modal-title" style="font-size:15px;">Чат</strong>
        <button id="btn-chat-close" style="background:none;border:none;color:#fff;font-size:20px;cursor:pointer;padding:4px 8px;">✕</button>
      </div>
      <div id="chat-messages" style="flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:12px;min-height:200px;font-size:14px;"></div>
      <div style="padding:12px;border-top:1px solid rgba(255,255,255,0.1);display:flex;gap:8px;">
        <input id="chat-input" type="text" placeholder="Сообщение..." maxlength="300" style="flex:1;padding:10px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);color:#fff;font-size:14px;outline:none;" />
        <button id="btn-chat-send" class="btn btn-primary btn-sm">Отправить</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  document.getElementById('btn-chat-close').addEventListener('click', closeChatModal);
  document.getElementById('btn-chat-send').addEventListener('click', handleSendChat);
  document.getElementById('chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleSendChat();
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeChatModal();
  });
  return modal;
}

function openChatModal(channel) {
  const modal = ensureChatModal();
  currentChatChannel = channel;
  modal.classList.remove('hidden');
  const titleEl = document.getElementById('chat-modal-title');
  if (titleEl) {
    titleEl.textContent = channel === 'private' ? '💬 Личный чат (прячущиеся)' : '🌐 Общий чат';
  }
  renderChatModalMessages();
  setTimeout(() => document.getElementById('chat-input')?.focus(), 100);
}

function closeChatModal() {
  document.getElementById('chat-modal')?.classList.add('hidden');
  currentChatChannel = null;
}

function renderChatModalMessages() {
  const container = document.getElementById('chat-messages');
  if (!container || !currentChatChannel) return;
  const messages = Object.entries(window.AppState?.roomData?.chats?.[currentChatChannel] || {})
    .map(([key, val]) => ({ ...val, _key: key }))
    .sort((a, b) => {
      const ta = Number(a.timestamp || a.at) || 0;
      const tb = Number(b.timestamp || b.at) || 0;
      if (ta !== tb) return ta - tb;
      return String(a._key).localeCompare(String(b._key));
    });

  if (!messages.length) {
    container.innerHTML = '<p style="opacity:0.55;text-align:center;padding:20px;">Сообщений пока нет</p>';
    return;
  }

  container.innerHTML = messages.map((m) => {
    const msgTs = Number(m.timestamp || m.at) || 0;
    const time = msgTs ? new Date(msgTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    return `
      <div style="margin-bottom:10px;padding:8px 10px;background:rgba(255,255,255,0.06);border-radius:8px;">
        <div style="font-size:12px;opacity:0.7;margin-bottom:2px;">
          <strong style="color:${m.isAdmin ? '#f1c40f' : '#ff6a00'};">${escapeHtml(m.senderNick || '?')}${m.isAdmin ? ' 🛡️' : ''}</strong>
          <span style="margin-left:8px;font-size:11px;">${time}</span>
        </div>
        <div style="font-size:14px;word-wrap:break-word;">${escapeHtml(m.text || '')}</div>
      </div>
    `;
  }).join('');
  container.scrollTop = container.scrollHeight;
}

async function handleSendChat() {
  const input = document.getElementById('chat-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const channel = currentChatChannel;
  if (!channel) return;

  const code = resolveActiveRoomCode();
  const user = window.AppState?.user;
  if (!code || !user) return;

  const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const msg = {
    id: msgId,
    senderId: user.id,
    senderNick: user.nick || 'Игрок',
    isAdmin: Boolean(user.isAdmin),
    text: text.slice(0, 300),
    timestamp: getServerTimestampValue(),
    at: getServerTimestampValue()
  };

  input.value = '';
  await updateRoomInDb(code, { [`chats/${channel}/${msgId}`]: msg });
}
window.sendChatFromGame = handleSendChat;

function startTimersLoop(room) {
  if (gameTimerInterval) {
    clearInterval(gameTimerInterval);
    gameTimerInterval = null;
  }
  let tickBusy = false;

  const tick = async () => {
    if (tickBusy) return;
    tickBusy = true;
    try {
      const currentRoom = window.AppState?.roomData || room;
      if (!currentRoom) return;
      if (currentRoom.status && currentRoom.status !== 'playing') {
        if (gameTimerInterval) {
          clearInterval(gameTimerInterval);
          gameTimerInterval = null;
        }
        return;
      }

      const timing = getRoundTiming(currentRoom);
      const now = timing.now;
      const hideUntil = Number(currentRoom.hideUntil) || 0;
      const elapsedSec = timing.elapsedSec;
      const alertSec = timing.alertSec;
      const callUnlockSec = timing.callUnlockSec;
      const totalLimitSec = timing.totalLimitSec;

      const myPlayer = getCurrentPlayerRecord(currentRoom);
      const myRole = myPlayer?.role || 'hider';
      const isSeekerSide = myRole === 'seeker' || myRole === 'zombie';

      const mainTimerEl = document.getElementById('game-main-timer');
      const timerLabelEl = document.getElementById('game-timer-label');
      const subTimerEl = document.getElementById('game-sub-timer');

      // --- Фаза пряток ---
      if (timing.inHidePhase) {
        const left = Math.max(1, Math.ceil((hideUntil - now) / 1000));
        if (timerLabelEl) {
          timerLabelEl.textContent = isSeekerSide
            ? '⏳ Прячущиеся прячутся. Ждите...'
            : '🏃 Спрячьтесь! Игра начнётся через';
        }
        if (mainTimerEl) {
          mainTimerEl.textContent = formatSeconds(left);
          mainTimerEl.classList.toggle('urgent', left <= 10);
        }
        if (subTimerEl) subTimerEl.textContent = 'Фаза пряток';

        // Обновляем кулдауны и список целей, чтобы интерфейс не замирал.
        updateWaterAlertAllButton(currentRoom, myPlayer);
        if (isSeekerSide) {
          renderTargetsList(currentRoom, myRole === 'seeker', myPlayer);
        }

        if (left <= 5 && left > 0 && window.AudioModule?.playTick) window.AudioModule.playTick();
        return;
      }

      // --- Конец фазы пряток (ровно один раз за раунд) ---
      if (hideUntil > 0 && lastHideBeepsForHideUntil !== hideUntil) {
        lastHideBeepsForHideUntil = hideUntil;
        // Если игрок зашёл уже после старта игры — не проигрываем запоздавшие гудки.
        if (now - hideUntil <= 15000) {
          window.AudioModule?.playHideEndBeeps?.();
          window.showToast('🎮 Игра началась!');
        }
      }

      // --- Первое автоматическое звуковое оповещение ---
      // Флагуем по серверному времени начала активной игры; уникальный id
      // защищает от повторного проигрывания на других вкладках/устройствах.
      const autoAlertKey = `auto_${timing.activeStartedAt}`;
      if (elapsedSec >= alertSec && lastAutoAlertKey !== autoAlertKey) {
        lastAutoAlertKey = autoAlertKey;
        playUniqueRoomAlert({
          id: `autoAlert:${timing.activeStartedAt}`,
          timestamp: timing.activeStartedAt + alertSec * 1000,
          durationSec: getSignalDuration(currentRoom, myPlayer),
          log: '🚨 Прошло время поиска! Прозвучал сигнал тревоги.'
        });
      }

      if (subTimerEl) {
        subTimerEl.textContent = `Общее время раунда: ${formatSeconds(elapsedSec)}`;
      }

      if (elapsedSec < alertSec) {
        const left = alertSec - elapsedSec;
        if (timerLabelEl) timerLabelEl.textContent = 'До первого звукового оповещения';
        if (mainTimerEl) {
          mainTimerEl.textContent = formatSeconds(left);
          mainTimerEl.classList.toggle('urgent', left <= 10);
        }
        if (left <= 5 && left > 0 && window.AudioModule?.playTick) window.AudioModule.playTick();
      } else if (elapsedSec < callUnlockSec) {
        const leftToCall = callUnlockSec - elapsedSec;
        if (timerLabelEl) timerLabelEl.textContent = 'До разблокировки видеозвонков';
        if (mainTimerEl) {
          mainTimerEl.textContent = formatSeconds(leftToCall);
          mainTimerEl.classList.toggle('urgent', leftToCall <= 10);
        }
      } else {
        if (timerLabelEl) {
          timerLabelEl.textContent = totalLimitSec > 0 ? 'До конца раунда' : 'Видеозвонки разблокированы';
        }
        const remaining = totalLimitSec > 0 ? Math.max(0, totalLimitSec - elapsedSec) : elapsedSec;
        if (mainTimerEl) {
          mainTimerEl.textContent = formatSeconds(remaining);
          mainTimerEl.classList.remove('urgent');
        }
      }

      const myUid = getCurrentUserId();
      const isHostOrAdmin = Boolean(window.AppState?.user?.isAdmin)
        || Boolean(myUid && currentRoom.hostId === myUid);

      if (totalLimitSec > 0 && elapsedSec >= totalLimitSec && isHostOrAdmin) {
        await endGame(currentRoom.code, { winner: 'hider' });
        return;
      }

      // --- Режим «Хаос»: перемешивание ролей каждые 3 минуты ---
      if (currentRoom.mode === 'chaos' && isHostOrAdmin) {
        const lastChaos = Number(currentRoom.lastChaosAt) || Number(currentRoom.roundStartedAt) || timing.activeStartedAt;
        if (now - lastChaos >= 180000) {
          const newRoles = assignRolesForPlayers(currentRoom.players, 'chaos');
          const patched = {};
          Object.entries(currentRoom.players || {}).forEach(([id, p]) => {
            const isEliminated = p?.status === 'eliminated';
            const assignedRole = newRoles[id] || newRoles[p?.id] || 'hider';
            patched[id] = {
              ...p,
              role: isEliminated ? 'hider' : assignedRole
            };
          });
          const chaosNow = Math.round(serverNow());
          // Локально помечаем время сразу, чтобы не отправить перемешивание
          // повторно до прихода снапшота из Firebase.
          currentRoom.lastChaosAt = chaosNow;
          if (window.AppState?.roomData) {
            window.AppState.roomData = {
              ...window.AppState.roomData,
              players: patched,
              lastChaosAt: chaosNow
            };
          }
          await updateRoomInDb(currentRoom.code, {
            players: patched,
            lastChaosAt: chaosNow
          });
          window.showToast('🌀 ХАОС! Роли перемешаны заново!');
        }
      }

      const meNow = getCurrentPlayerRecord(currentRoom);
      updateWaterAlertAllButton(currentRoom, meNow);
      if (meNow.role === 'seeker' || meNow.role === 'zombie') {
        renderTargetsList(currentRoom, meNow.role === 'seeker', meNow);
      }
      updateCallModalTimers(currentRoom);
    } finally {
      tickBusy = false;
    }
  };

  tick();
  gameTimerInterval = setInterval(tick, 1000);
}

function appendHiderLog(text) {
  const log = document.getElementById('hider-alert-log');
  if (!log) return;
  const item = document.createElement('div');
  item.textContent = `[${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}] ${text}`;
  log.prepend(item);
}

function renderTargetsList(room, isSeeker = false) {
  const listEl = document.getElementById('seeker-targets-list');
  if (!listEl) return;

  const code = resolveActiveRoomCode(room?.code);
  const me = getCurrentPlayerRecord(room);
  const canUseSeekerActions = isSeeker || me.role === 'seeker' || me.role === 'zombie';
  const timing = getRoundTiming(room);
  const inHidePhase = timing.inHidePhase;
  // Видеозвонок Воды разблокируется через waterCallIntervalSeconds
  // после окончания пряток (по умолчанию 5 минут, считается по серверному времени).
  const callLocked = !inHidePhase && !timing.callUnlocked;
  const callUnlockLeftSec = Math.max(0, timing.callUnlockSec - timing.elapsedSec);
  const isWater = me.role === 'seeker';
  const isMutedSeeker = isWater && Boolean(me.muted);
  const soundCooldownSec = isWater ? getWaterCooldownRemainingSec(me, WATER_SOUND_COOLDOWN_FIELD) : 0;
  const callCooldownSec = isWater ? getWaterCooldownRemainingSec(me, WATER_CALL_COOLDOWN_FIELD) : 0;

  const targets = Object.entries(room.players || {})
    .map(([id, p]) => ({ ...p, id: p?.id || id }))
    .filter((p) => p.id !== me.id && p.role !== 'seeker' && p.role !== 'zombie');

  listEl.innerHTML = '';
  if (targets.length === 0) {
    listEl.innerHTML = '<li class="target-item">Активных прячущихся не осталось.</li>';
    return;
  }

  targets.forEach((target) => {
    const li = document.createElement('li');
    li.className = 'target-item';
    const isEliminated = target.status === 'eliminated';
    const disabled = !canUseSeekerActions || isEliminated || inHidePhase;

    // Кнопки звука и видеозвонка существуют только у роли «Вода».
    const canShowAbilityButtons = isWater && !isMutedSeeker;
    const soundDisabled = disabled || soundCooldownSec > 0;
    const callDisabled = disabled || callCooldownSec > 0 || callLocked;
    const callBtnLabel = callLocked
      ? `📹 Через ${formatSeconds(callUnlockLeftSec)}`
      : (callCooldownSec > 0 ? `📹 ${callCooldownSec} с` : '📹 Видеозвонок');
    const alertBtnHtml = canShowAbilityButtons
      ? `<button type="button" class="btn btn-warning btn-sm btn-alert-one" ${soundDisabled ? 'disabled' : ''}>${soundCooldownSec > 0 ? `🔊 ${soundCooldownSec} с` : '🔊'}</button>`
      : '';
    const callBtnHtml = canShowAbilityButtons
      ? `<button type="button" class="btn btn-secondary btn-sm btn-call-one" ${callDisabled ? 'disabled' : ''}>${callBtnLabel}</button>`
      : '';

    const balance = window.AppState?.roomBalances?.[target.id];
    const balanceText = balance !== undefined ? `${balance} BYN` : '…';

    li.innerHTML = `
      <div>
        <strong>${escapeHtml(target.nick || target.id)}</strong>
        <span class="balance-pill" data-balance-uid="${escapeHtml(target.id)}" style="margin-left:6px;">${balanceText}</span>
        <div class="hint">${isEliminated ? '💀 Выбыл (eliminated)' : 'Доступен для встроенного видеозвонка'}</div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${alertBtnHtml}
        ${callBtnHtml}
        <button type="button" class="btn btn-success btn-sm btn-found-one" ${disabled ? 'disabled' : ''}>✅ Пойман</button>
      </div>
    `;

    li.querySelector('.btn-alert-one')?.addEventListener('click', async () => {
      if (disabled) return;
      const currentRoom = window.AppState?.roomData || room;
      const currentMe = getCurrentPlayerRecord(currentRoom);
      if (currentMe.role !== 'seeker') {
        window.showToast('🔊 Звуковое оповещение доступно только роли «Вода»');
        return;
      }
      if (currentMe.muted) {
        window.showToast('🔇 Вы замьючены админом до конца раунда');
        return;
      }
      const cooldownLeft = getWaterCooldownRemainingSec(currentMe, WATER_SOUND_COOLDOWN_FIELD);
      if (cooldownLeft > 0) {
        window.showToast(`⏳ Оповещение будет доступно через ${cooldownLeft} с`);
        updateWaterAlertAllButton(currentRoom, currentMe);
        return;
      }

      markWaterAbilityUsed(currentRoom, currentMe, WATER_SOUND_COOLDOWN_FIELD, WATER_SOUND_COOLDOWN_MS);
      const dur = getSignalDuration(currentRoom, target);
      await updatePlayerInDb(code, target.id, {
        personalAlertAt: getServerTimestampValue(),
        alertFlag: Math.round(serverNow()),
        alertDurationSec: dur
      });
      refreshWaterAbilityButtons(currentRoom);
      window.showToast(`🔊 Персональный сигнал отправлен ${target.nick || target.id}`);
    });

    li.querySelector('.btn-call-one')?.addEventListener('click', async () => {
      if (disabled) return;
      const currentRoom = window.AppState?.roomData || room;
      const started = await requestVideoCallToPlayer({ ...currentRoom, code }, target);
      if (started) {
        window.showToast(`📹 Запрошен видеозвонок для ${target.nick || target.id}`);
      }
    });

    li.querySelector('.btn-found-one')?.addEventListener('click', async () => {
      if (disabled) return;
      if (room.mode === 'zombie') {
        await updatePlayerInDb(code, target.id, {
          role: 'zombie',
          status: 'alive',
          eliminatedReason: '',
          eliminatedAt: null,
          muted: false
        });
        window.showToast(`🧟 ${target.nick || target.id} стал зомби`);
      } else {
        await updatePlayerInDb(code, target.id, {
          status: 'eliminated',
          eliminatedReason: 'Пойман искателем.'
        });
        window.showToast(`✅ ${target.nick || target.id} отмечен как пойманный`);
      }
    });

    listEl.appendChild(li);
  });
}

async function requestVideoCallToPlayer(room, targetPlayer, options = {}) {
  const code = resolveActiveRoomCode(room?.code);
  if (!code || !targetPlayer?.id) return false;
  const currentRoom = window.AppState?.roomData || room || {};
  const me = getCurrentPlayerRecord(currentRoom);
  const isAdminAction = Boolean(options?.isAdminAction);

  // Обычный игрок (Вода) может звонить не чаще, чем раз в
  // waterCallIntervalSeconds (по умолчанию 5 минут), после фазы пряток
  // и после открытия доступа (waterCallIntervalSeconds от старта игры).
  if (!isAdminAction) {
    if (me.role !== 'seeker') {
      if (typeof window.showToast === 'function') {
        window.showToast('📹 Видеозвонки доступны только роли «Вода»');
      }
      return false;
    }
    if (me.muted) {
      if (typeof window.showToast === 'function') {
        window.showToast('🔇 Вы замьючены админом до конца раунда');
      }
      return false;
    }
    if (isRoomHidePhase(currentRoom)) {
      if (typeof window.showToast === 'function') {
        window.showToast('⏳ Дождитесь окончания фазы пряток');
      }
      return false;
    }
    const timing = getRoundTiming(currentRoom);
    if (!timing.callUnlocked) {
      const leftSec = Math.max(0, timing.callUnlockSec - timing.elapsedSec);
      if (typeof window.showToast === 'function') {
        window.showToast(`⏳ Видеозвонок разблокируется через ${formatSeconds(leftSec)}`);
      }
      return false;
    }
    const cooldownLeft = getWaterCooldownRemainingSec(me, WATER_CALL_COOLDOWN_FIELD);
    if (cooldownLeft > 0) {
      if (typeof window.showToast === 'function') {
        window.showToast(`⏳ Видеозвонок будет доступен через ${cooldownLeft} с`);
      }
      updateWaterAlertAllButton(currentRoom, me);
      return false;
    }
  }

  if (!window.VoiceCallModule || typeof window.VoiceCallModule.startCall !== 'function') {
    if (typeof window.showToast === 'function') {
      window.showToast('Встроенный видеозвонок недоступен', 'error');
    }
    return false;
  }

  const started = await window.VoiceCallModule.startCall(targetPlayer.id, {
    asAdmin: isAdminAction,
    fromSeeker: me.role === 'seeker',
    allowAdd: isAdminAction ? targetPlayer.role !== 'seeker' : false
  });

  if (!started) return false;

  // Кулдаун Воды (waterCallIntervalSeconds, по умолчанию 5 минут)
  // выставляется внутри VoiceCallModule.startCall
  // (единый источник — там же обновляется локальная запись и UI кулдауна).
  refreshWaterAbilityButtons(window.AppState?.roomData || currentRoom);
  return true;
}

function syncCallModals(room, me) {
  // Видеозвонки полностью переведены на встроенный WebRTC-модуль.
  // Старые модалки запросов звонка больше не используются.
  lastRenderedCallSignature = 'none';
  stopCallModalCountdown();
  document.getElementById('hider-call-modal')?.classList.add('hidden');
  document.getElementById('seeker-call-modal')?.classList.add('hidden');
  void room;
  void me;
}

function updateCallModalTimers(room) {
  stopCallModalCountdown();
  void room;
}

async function endGame(roomCode, options = {}) {
  const code = resolveActiveRoomCode(roomCode);
  const room = window.AppState?.roomData || {};
  const forStats = options.forStats !== false;
  const explicitWinner = options.winner || null;

  if (window.VoiceCallModule?.leaveCall) {
    try { window.VoiceCallModule.leaveCall('game_end', false); } catch (e) {}
  }

  let winner = explicitWinner;
  if (forStats && !winner) {
    const players = Object.values(room.players || {});
    const aliveHiders = players.filter(
      (p) => p.role === 'hider' && p.status === 'alive'
    );
    winner = aliveHiders.length > 0 ? 'hider' : 'seeker';
  }

  stopRouletteTimers();
  stopCallModalCountdown();
  clearInterval(gameTimerInterval);
  gameTimerInterval = null;

  if (window.AudioModule?.stopAll) window.AudioModule.stopAll();
  resetAlertState();

  document.getElementById('hider-call-modal')?.classList.add('hidden');
  document.getElementById('seeker-call-modal')?.classList.add('hidden');

  const patch = {
    status: 'waiting',
    rolesGenerated: false,
    roundStartedAt: null,
    startTime: null,
    gameStartedAt: null,
    hideUntil: null,
    lastChaosAt: null,
    callRequest: null,
    forceAlertAt: null,
    signalAll: null,
    signalAllBy: null,
    signalAllByAt: null
  };

  Object.keys(room.players || {}).forEach((id) => {
    patch[`players/${id}/muted`] = false;
  });

  if (forStats && winner) {
    patch.lastGameWinner = winner;
    patch.lastGameEndedAt = getServerTimestampValue();
  }

  await updateRoomInDb(code, patch);
}

function handleGameEnded(room) {
  stopRouletteTimers();
  stopCallModalCountdown();
  clearInterval(gameTimerInterval);
  gameTimerInterval = null;

  if (window.VoiceCallModule?.leaveCall) {
    try { window.VoiceCallModule.leaveCall('game_end', false); } catch (e) {}
  }

  if (window.AudioModule?.stopAll) window.AudioModule.stopAll();
  resetAlertState();

  document.getElementById('hider-call-modal')?.classList.add('hidden');
  document.getElementById('seeker-call-modal')?.classList.add('hidden');

  if (window.AppState) {
    window.AppState.inWaitingRoom = false;
    window.AppState.isCaughtNotificationShown = false;
  }
  window.showScreen('screen-create-room', { isDark: false });
}

function bindEvents() {
  if (gameEventsBound) return;
  gameEventsBound = true;

  document.getElementById('btn-enter-game-screen')?.addEventListener('click', () => {
    const code = resolveActiveRoomCode();
    const room = window.AppState?.roomData || { code };
    transitionToPlaying(code, room);
  });

  document.getElementById('btn-seeker-alert-all')?.addEventListener('click', async () => {
    const code = resolveActiveRoomCode();
    if (!code) return;
    const currentRoom = window.AppState?.roomData || {};
    const me = getCurrentPlayerRecord(currentRoom);
    if (me.role !== 'seeker') {
      window.showToast('🔊 Звуковое оповещение доступно только роли «Вода»');
      updateWaterAlertAllButton(currentRoom, me);
      return;
    }
    if (me.muted) {
      window.showToast('🔇 Вы замьючены админом до конца раунда');
      return;
    }
    const cooldownLeft = getWaterCooldownRemainingSec(me, WATER_SOUND_COOLDOWN_FIELD);
    if (cooldownLeft > 0) {
      window.showToast(`⏳ Оповещение будет доступно через ${cooldownLeft} с`);
      updateWaterAlertAllButton(currentRoom, me);
      return;
    }

    markWaterAbilityUsed(currentRoom, me, WATER_SOUND_COOLDOWN_FIELD, WATER_SOUND_COOLDOWN_MS);
    const dur = getSignalDuration(currentRoom);
    const initiatorId = getCurrentUserId() || me.uid || me.id || '';
    const signalAllAt = Math.round(serverNow());
    // Не даём локальному слушателю Firebase воспроизвести собственный сигнал:
    // помечаем значение как уже обработанное и включаем короткий эхо-щит.
    lastSignalAllValue = signalAllAt;
    suppressSelfSignalEcho(5000);
    await updateRoomInDb(code, {
      forceAlertAt: getServerTimestampValue(),
      signalAll: signalAllAt,
      signalAllBy: initiatorId,
      signalAllByAt: signalAllAt,
      signalDurationSeconds: dur
    });
    refreshWaterAbilityButtons(currentRoom);
    window.showToast('🔊 Сигнал отправлен всем игрокам');
  });

  document.getElementById('btn-end-game')?.addEventListener('click', () => {
    const code = resolveActiveRoomCode();
    if (!code) return;
    window.showEndGameConfirm(async () => {
      await endGame(code);
    });
  });
}

window.GameModule = {
  startGameWithRoulette,
  handleRoulettePhase,
  syncGameState,
  requestVideoCallToPlayer,
  endGame,
  handleGameEnded,
  detachAlerts,
  bindEvents,
  openChatModal,
  closeChatModal,
  suppressSelfSignalEcho,
  refreshWaterAbilityButtons
};