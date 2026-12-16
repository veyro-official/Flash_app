/* =========================================================
   voice-calls.js — встроенные групповые видеозвонки (WebRTC Mesh)
   Сигналинг: Firebase Realtime Database, ветка calls/{roomCode}
   Без сторонних библиотек. Камера + микрофон, сетка участников.
   ========================================================= */

(() => {
  'use strict';

  const DEFAULT_AUDIO_CALL_DURATION_SEC = 60;   // если админ не задал иное
  const DEFAULT_VIDEO_CALL_DURATION_SEC = 60;   // если админ не задал иное
  const HIDER_CALL_COOLDOWN_MS = 5 * 60 * 1000; // кулдаун исходящих звонков прячущегося
  const COOLDOWN_FIELD = 'voiceCallCooldownUntil';
  const RING_TIMEOUT_MS = 60 * 1000;            // если никто не ответил за минуту
  // «Вода» звонит не чаще, чем раз в waterCallIntervalSeconds (по умолчанию 5 минут).
  const WATER_CALL_INTERVAL_DEFAULT_SEC = 300;
  const WATER_CALL_INTERVAL_MIN_SEC = 10;
  const WATER_CALL_INTERVAL_MAX_SEC = 3600;

  function getWaterCallIntervalSec(room) {
    const value = Number(room?.settings?.waterCallIntervalSeconds);
    if (Number.isFinite(value) && value > 0) {
      return Math.min(WATER_CALL_INTERVAL_MAX_SEC, Math.max(WATER_CALL_INTERVAL_MIN_SEC, Math.round(value)));
    }
    return WATER_CALL_INTERVAL_DEFAULT_SEC;
  }

  function getSeekerCallCooldownMs(room) {
    return getWaterCallIntervalSec(room) * 1000;
  }

  // По умолчанию всегда используем основную (заднюю) камеру.
  function buildVideoConstraints(facingMode) {
    return {
      facingMode: { ideal: facingMode || 'environment' },
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 24 }
    };
  }

  const AUDIO_CONSTRAINTS = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  };

  const ICE_SERVERS = [
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
        'stun:stun2.l.google.com:19302',
        'stun:stun3.l.google.com:19302',
        'stun:stun4.l.google.com:19302'
      ]
    }
  ];

  let inited = false;
  let uiBound = false;
  let serverTimeBound = false;
  let serverOffset = 0;

  let callRef = null;
  let callRoomCode = '';
  let lastSyncRoomCode = '';
  let currentRoom = null;
  let currentCall = null;

  let localCooldownUntil = 0;
  let localSeekerCooldownUntil = 0;
  let tickTimer = null;
  let lastEndedNotifiedId = null;
  let globalCallDurations = { audio: 0, video: 0, seeker: 0 };
  let globalSettingsPromise = null;
  const noAnswerHandled = new Set();

  const peers = new Map();

  // Рингтон входящего звонка — строго из файла ringtone.mp3.
  const ringtoneAudio = new Audio('ringtone.mp3');
  ringtoneAudio.loop = true;
  ringtoneAudio.preload = 'auto';

  const local = {
    callId: null,
    callType: 'video',
    stream: null,
    mediaPromise: null,
    micMuted: false,
    videoMuted: false,
    hasVideo: false,
    cameraBusy: false,
    facingMode: 'environment',
    speakerOn: true,
    isAdminCall: false,
    starting: false,
    accepted: false,
    finishing: false,
    cleaning: false,
    ringingFor: null,
    verifyContext: null,
    verifyShownForCallId: null
  };

  // ---------------------------------------------------------
  // УТИЛИТЫ
  // ---------------------------------------------------------
  function getMyUid() {
    return window.AppState?.user?.id || window.AppState?.user?.uid || '';
  }

  function serverNow() {
    if (window.FirebaseModule && typeof window.FirebaseModule.serverNow === 'function') {
      try { return window.FirebaseModule.serverNow(); } catch (e) {}
    }
    return Date.now() + serverOffset;
  }

  // Является ли текущий игрок «Водой» в этом звонке (Вода не использует камеру,
  // только принимает видео прячущегося).
  function isSelfWaterInCall(call) {
    const me = currentMeRecord();
    if (me?.role === 'seeker') return true;
    if (call && String(call.initiatorId) === String(getMyUid()) && call.initiatorRole === 'seeker') return true;
    return false;
  }

  // Тайминги раунда по серверному времени (синхронно с game.js).
  function getRoomTiming(room) {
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
    // Видеозвонок Воды открывается через waterCallIntervalSeconds после
    // старта активной игры (по умолчанию 5 минут = 300 с).
    const callUnlockSec = getWaterCallIntervalSec(room);
    return {
      now,
      hideUntil,
      activeStartedAt,
      elapsedSec,
      alertSec,
      callUnlockSec,
      inHidePhase: hideUntil > 0 && now < hideUntil,
      callUnlocked: elapsedSec >= callUnlockSec
    };
  }

  function registerRoomCode(room) {
    if (typeof resolveActiveRoomCode === 'function') {
      return resolveActiveRoomCode(room?.code);
    }
    return String(room?.code || window.AppState?.roomCode || '').trim().toUpperCase();
  }

  function currentMeRecord() {
    if (typeof getCurrentPlayerRecord === 'function') {
      return getCurrentPlayerRecord(currentRoom || window.AppState?.roomData || {});
    }
    const user = window.AppState?.user || {};
    return { id: user.id, uid: user.id, nick: user.nick, role: window.AppState?.roomData?.players?.[user.id]?.role || 'hider' };
  }

  function safeToast(msg, type) {
    if (typeof window.showToast === 'function') window.showToast(msg, type);
  }

  function escapeText(value) {
    if (typeof escapeHtml === 'function') return escapeHtml(value);
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function initials(nick) {
    const clean = String(nick || '?').trim();
    const parts = clean.split(/[\s_-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase() || '?';
  }

  function roleTag(role) {
    if (role === 'seeker') return '🔴 Вода';
    if (role === 'zombie') return '🧟 Зомби';
    return '🟢 Прячущийся';
  }

  function pairKey(a, b) {
    return [String(a), String(b)].sort().join('__vs__');
  }

  function formatTimer(sec) {
    if (typeof formatSeconds === 'function') return formatSeconds(sec);
    const s = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  function isWaterCall(call) {
    const myRole = currentMeRecord().role;
    const initiatorRole = call?.initiatorRole;
    return (myRole === 'seeker' || initiatorRole === 'seeker' || isSeekerInCall(call)) && (call?.callType === 'video' || local.callType === 'video');
  }

  function getConfiguredCallDuration(room, callType, call) {
    const isWater = Boolean(call?.isSeekerTarget || call?.initiatorRole === 'seeker' || (currentMeRecord().role === 'seeker'));
    if (isWater) {
      const seekerVal = Number(room?.settings?.seekerCallDurationSeconds);
      if (Number.isFinite(seekerVal) && seekerVal > 0) {
        return Math.min(600, Math.max(3, Math.round(seekerVal)));
      }
      if (globalCallDurations.seeker > 0) return globalCallDurations.seeker;
      return 5;
    }
    const type = callType === 'audio' ? 'audio' : 'video';
    const key = type === 'audio' ? 'audioCallDurationSeconds' : 'videoCallDurationSeconds';
    const value = Number(room?.settings?.[key]);
    if (Number.isFinite(value) && value > 0) return Math.max(5, Math.round(value));
    if (globalCallDurations[type] > 0) return globalCallDurations[type];
    return type === 'audio' ? DEFAULT_AUDIO_CALL_DURATION_SEC : DEFAULT_VIDEO_CALL_DURATION_SEC;
  }

  async function refreshGlobalCallDurations(force) {
    if (globalCallDurations.audio > 0 && globalCallDurations.video > 0 && globalCallDurations.seeker > 0 && !force) {
      return globalCallDurations;
    }
    // Все одновременные вызовы ждут один и тот же запрос, чтобы звонок
    // не стартовал с дефолтными 60 секундами, пока настройки ещё грузятся.
    if (globalSettingsPromise) return globalSettingsPromise;
    if (typeof window.FirebaseModule?.getGlobalSettings !== 'function') {
      return globalCallDurations;
    }

    globalSettingsPromise = (async () => {
      try {
        const settings = await window.FirebaseModule.getGlobalSettings();
        const videoValue = Number(settings?.videoCallDurationSeconds);
        if (Number.isFinite(videoValue) && videoValue > 0) {
          globalCallDurations.video = Math.max(5, Math.min(600, Math.round(videoValue)));
        }
        const audioValue = Number(settings?.audioCallDurationSeconds);
        if (Number.isFinite(audioValue) && audioValue > 0) {
          globalCallDurations.audio = Math.max(5, Math.min(600, Math.round(audioValue)));
        } else if (globalCallDurations.video > 0) {
          // Старые настройки без аудио — используем видеодлительность как безопасный фолбэк.
          globalCallDurations.audio = globalCallDurations.video;
        }
        const seekerValue = Number(settings?.seekerCallDurationSeconds);
        if (Number.isFinite(seekerValue) && seekerValue > 0) {
          globalCallDurations.seeker = Math.max(3, Math.min(600, Math.round(seekerValue)));
        } else if (!(globalCallDurations.seeker > 0)) {
          globalCallDurations.seeker = 5;
        }
      } catch (e) {
        console.warn('[voice-calls] failed to load global call durations:', e);
      } finally {
        globalSettingsPromise = null;
      }
      return globalCallDurations;
    })();

    return globalSettingsPromise;
  }

  function getCallDurationSec(call) {
    const value = Number(call?.durationSec);
    if (Number.isFinite(value) && value > 0) return value;
    return getConfiguredCallDuration(currentRoom || window.AppState?.roomData, call?.callType, call);
  }

  function getConfiguredRingTimeoutMs(room) {
    const sec = Number(room?.settings?.callTimeoutSeconds);
    if (Number.isFinite(sec) && sec > 0) return Math.max(10, Math.min(300, sec)) * 1000;
    return RING_TIMEOUT_MS;
  }

  function isCallLive(call) {
    if (!call || call.status === 'ended' || call.endedAt) return false;
    const startedAt = Number(call.startedAt) || 0;
    if (startedAt > 0) return serverNow() < startedAt + getCallDurationSec(call) * 1000;
    if (call.status === 'ringing') {
      const createdAt = Number(call.createdAt) || 0;
      return !createdAt || serverNow() - createdAt < getConfiguredRingTimeoutMs(currentRoom) + 15000;
    }
    return true;
  }

  function getRoomPlayers(room) {
    return Object.entries(room?.players || {}).map(([id, p]) => ({
      ...(p || {}),
      id: p?.id || id
    }));
  }

  function getMyParticipant(call) {
    return call?.participants?.[getMyUid()] || null;
  }

  function findParticipantById(call, uid) {
    return call?.participants?.[uid] || null;
  }

  function isSeekerInCall(call) {
    if (!call) return false;
    if (call.isSeekerTarget || call.initiatorRole === 'seeker') return true;

    // Учитываем не только роль на момент создания звонка, но и актуальные
    // роли в комнате: в режиме «Хаос» Вода могла смениться во время звонка.
    const currentSeekerIds = new Set(
      getRoomPlayers(currentRoom || window.AppState?.roomData)
        .filter((p) => p.role === 'seeker')
        .map((p) => String(p.id))
    );

    return Object.entries(call.participants || {}).some(([uid, p]) => {
      if (!p) return false;
      return p.role === 'seeker'
        || currentSeekerIds.has(String(uid))
        || currentSeekerIds.has(String(p.id || ''));
    });
  }

  // ---------------------------------------------------------
  // РИНГТОН
  // ---------------------------------------------------------
  function playIncomingRingtone() {
    if (window.AudioModule?.isMuted?.()) return;
    try {
      stopIncomingRingtone();
      ringtoneAudio.loop = true;
      const p = ringtoneAudio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {}
  }

  function stopIncomingRingtone() {
    try {
      ringtoneAudio.pause();
      ringtoneAudio.currentTime = 0;
    } catch (e) {}
  }

  // Возобновляет воспроизведение видео/рингтона после сворачивания вкладки
  // или первого касания (ограничения автоплея iOS Safari / Android Chrome).
  function resumePlayback() {
    if (local.ringingFor && ringtoneAudio.paused) {
      playIncomingRingtone();
    }
    peers.forEach((peer) => {
      const videoEl = peer.videoEl;
      if (!videoEl || !videoEl.paused) return;
      try {
        const p = videoEl.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (e) {}
    });
  }

  // ---------------------------------------------------------
  // ИНИЦИАЛИЗАЦИЯ И FIREBASE-ПОДПИСКИ
  // ---------------------------------------------------------
  function init() {
    ensureUI();
    bindUI();
    if (!inited) {
      inited = true;
      tickTimer = setInterval(tick, 500);
      refreshGlobalCallDurations();
      window.addEventListener('beforeunload', () => {
        try { leaveCall('page_unload', false); } catch (e) {}
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') resumePlayback();
      });
      window.addEventListener('focus', resumePlayback);
      window.addEventListener('pageshow', resumePlayback);
      window.addEventListener('pointerdown', resumePlayback, { passive: true });
    }
  }

  function bindServerTime() {
    if (serverTimeBound) return;
    if (window.FirebaseModule && typeof window.FirebaseModule.bindServerTime === 'function') {
      try {
        window.FirebaseModule.bindServerTime();
        serverTimeBound = true;
        return;
      } catch (e) {}
    }
    if (typeof firebase === 'undefined' || !firebase.database || !firebase.apps?.length) return;
    serverTimeBound = true;
    try {
      firebase.database().ref('.info/serverTimeOffset').on('value', (snap) => {
        serverOffset = Number(snap.val()) || 0;
      });
    } catch (e) {
      serverTimeBound = false;
    }
  }

  function attachCallRef(code) {
    if (!code) return;
    if (typeof firebase === 'undefined' || !firebase.database) return;
    if (callRef) {
      try { callRef.off(); } catch (e) {}
    }
    callRoomCode = code;
    currentCall = null;
    callRef = firebase.database().ref(`calls/${code}`);
    callRef.on('value', (snap) => {
      handleCallSnapshot(snap.exists() ? snap.val() : null);
    });
  }

  function detachCallRef() {
    if (callRef) {
      try { callRef.off(); } catch (e) {}
    }
    callRef = null;
    callRoomCode = '';
    currentCall = null;
    cleanupSession();
  }

  // ---------------------------------------------------------
  // СИНХРОНИЗАЦИЯ С КОМНАТОЙ
  // ---------------------------------------------------------
  function sync(room, me) {
    init();
    bindServerTime();

    currentRoom = room || window.AppState?.roomData || null;
    if (!currentRoom) return;

    const code = registerRoomCode(currentRoom);
    if (!code) {
      detachCallRef();
      return;
    }
    if (code !== callRoomCode || !callRef) attachCallRef(code);

    const myRecord = me || currentMeRecord();
    const isPlaying = currentRoom.status === 'playing';
    const isHider = isPlaying && myRecord?.role === 'hider' && myRecord?.status !== 'eliminated';
    if (!isPlaying) hideVerificationResult();

    const section = document.getElementById('vc-hider-section');
    section?.classList.toggle('hidden', !isHider);

    const hintEl = document.getElementById('vc-section-hint');
    if (hintEl) {
      const audioSeconds = getConfiguredCallDuration(currentRoom, 'audio');
      const videoSeconds = getConfiguredCallDuration(currentRoom, 'video');
      hintEl.textContent = `Позвоните другому прячущемуся: аудио — до ${audioSeconds} с, видео — до ${videoSeconds} с. После звонка кулдаун 5 минут. Воде звонить запрещено.`;
    }

    const dbCooldown = Number(myRecord?.[COOLDOWN_FIELD]) || 0;
    const dbSeekerCooldown = Number(myRecord?.waterCallCooldownUntil) || 0;
    if (code !== lastSyncRoomCode) {
      // Новая комната — кулдаун берём из её записи игрока.
      lastSyncRoomCode = code;
      localCooldownUntil = dbCooldown;
      localSeekerCooldownUntil = dbSeekerCooldown;
    } else {
      // Кулдаун мог обновиться с другого устройства — берём максимум.
      if (dbCooldown > localCooldownUntil) localCooldownUntil = dbCooldown;
      if (dbSeekerCooldown > localSeekerCooldownUntil) localSeekerCooldownUntil = dbSeekerCooldown;
    }

    if (isHider) {
      renderTargets(currentRoom, myRecord);
    }
    updateCooldownUI();

    // Если раунд закончился или игрок выбыл — принудительно закрываем звонок.
    // Учитываем и входящий звонок (ringing), у которого local.callId ещё null:
    // иначе рингтон мог продолжать звучать после завершения раунда.
    // Звонок, запущенный админом из панели, не зависит от статуса раунда.
    const myUid = getMyUid();
    const myPart = currentCall?.participants?.[myUid] || null;
    const hasCallSession = Boolean(
      local.callId
      || local.accepted
      || local.ringingFor
      || (currentCall && currentCall.status !== 'ended' && myPart)
    );
    const adminCallActive = local.isAdminCall || Boolean(currentCall?.isAdminCall);
    // В режиме «Зомби» пойманный игрок становится зомби, но не выбывает —
    // из звонка его всё равно нужно вывести, как и любого выбывшего.
    const becameZombie = isPlaying && myRecord?.role === 'zombie';
    if (hasCallSession && !adminCallActive && (!isPlaying || myRecord?.status === 'eliminated' || becameZombie)) {
      leaveCall('room_inactive', false);
    }
  }

  // ---------------------------------------------------------
  // UI: создание и привязка
  // ---------------------------------------------------------
  function ensureUI() {
    if (!document.getElementById('vc-hider-section')) {
      const section = document.createElement('div');
      section.id = 'vc-hider-section';
      section.className = 'card dark-card hidden';
      section.innerHTML = `
        <div class="vc-section-head">
          <h3>📞📹 Звонки прячущихся</h3>
          <span id="vc-cooldown-badge" class="vc-cooldown-badge hidden"></span>
        </div>
        <p id="vc-section-hint" class="hint vc-section-hint">Позвоните другому прячущемуся. Аудио- и видеозвонок — до ${escapeText(DEFAULT_VIDEO_CALL_DURATION_SEC)} секунд по умолчанию. После звонка кулдаун 5 минут.</p>
        <ul id="vc-targets-list" class="vc-targets-list"></ul>
      `;
      const hiderPanel = document.getElementById('hider-panel');
      const gameScreen = document.getElementById('screen-game');
      if (hiderPanel && hiderPanel.parentElement) {
        hiderPanel.insertAdjacentElement('afterend', section);
      } else if (gameScreen) {
        gameScreen.appendChild(section);
      }
    }

    if (!document.getElementById('vc-overlays')) {
      const overlays = document.createElement('div');
      overlays.id = 'vc-overlays';
      overlays.innerHTML = `
        <div id="vc-incoming-overlay" class="vc-overlay hidden">
          <div class="vc-incoming-card">
            <div class="vc-incoming-avatar" id="vc-incoming-avatar">?</div>
            <div class="vc-incoming-kicker" id="vc-incoming-kicker">Входящий видеозвонок</div>
            <h2 id="vc-incoming-name" class="vc-incoming-name">Игрок</h2>
            <p id="vc-incoming-sub" class="vc-incoming-sub">Видеозвонок</p>
            <div class="vc-incoming-actions">
              <button id="vc-decline-btn" type="button" class="vc-action-btn vc-action-btn--decline" aria-label="Отклонить">
                <span>✕</span><small>Отклонить</small>
              </button>
              <button id="vc-accept-btn" type="button" class="vc-action-btn vc-action-btn--accept" aria-label="Принять">
                <span id="vc-accept-icon">📹</span><small>Принять</small>
              </button>
            </div>
          </div>
        </div>

        <div id="vc-active-overlay" class="vc-overlay hidden">
          <div class="vc-call-card">
            <div class="vc-call-head">
              <div class="vc-call-kicker" id="vc-call-kicker">Видеозвонок</div>
              <div class="vc-call-timer" id="vc-call-timer">01:00</div>
            </div>
            <div class="vc-participants" id="vc-participants"></div>
            <div class="vc-controls">
              <button id="vc-spk-btn" type="button" class="vc-ctrl" aria-label="Динамик">
                <span class="vc-ctrl-icon">🔊</span><small>Динамик</small>
              </button>
              <button id="vc-mic-btn" type="button" class="vc-ctrl" aria-label="Микрофон">
                <span class="vc-ctrl-icon">🎤</span><small>Микрофон</small>
              </button>
              <button id="vc-cam-btn" type="button" class="vc-ctrl" aria-label="Камера">
                <span class="vc-ctrl-icon">📷</span><small>Камера</small>
              </button>
              <button id="vc-switch-cam-btn" type="button" class="vc-ctrl" aria-label="Переключить камеру">
                <span class="vc-ctrl-icon">🔄</span><small>Камера</small>
              </button>
              <button id="vc-add-btn" type="button" class="vc-ctrl" aria-label="Добавить">
                <span class="vc-ctrl-icon">➕</span><small>Добавить</small>
              </button>
              <button id="vc-end-btn" type="button" class="vc-ctrl vc-ctrl--end" aria-label="Завершить звонок">
                <span class="vc-ctrl-icon">📞</span><small>Завершить</small>
              </button>
            </div>
          </div>
        </div>

        <div id="vc-verify-overlay" class="vc-overlay hidden">
          <div class="vc-incoming-card vc-verify-card">
            <div class="vc-verify-icon" id="vc-verify-icon">🔎</div>
            <div class="vc-incoming-kicker">Проверка прячущегося</div>
            <h2 id="vc-verify-name" class="vc-incoming-name">Игрок</h2>
            <p id="vc-verify-sub" class="vc-incoming-sub">Видеозвонок завершён. Выберите результат проверки.</p>
            <div class="vc-verify-actions">
              <button id="vc-verify-ok-btn" type="button" class="btn btn-success btn-block">✅ Ответил. Всё ок</button>
              <button id="vc-verify-fail-btn" type="button" class="btn btn-danger btn-block">❌ Не увидел / Контрольный звонок</button>
            </div>
          </div>
        </div>

        <div id="vc-add-overlay" class="vc-overlay vc-overlay--nested hidden">
          <div class="vc-add-card">
            <div class="vc-add-head">
              <strong>Добавить в видеозвонок</strong>
              <button id="vc-add-close" type="button" class="vc-add-close" aria-label="Закрыть">✕</button>
            </div>
            <div id="vc-add-list" class="vc-add-list"></div>
          </div>
        </div>
      `;
      document.body.appendChild(overlays);
    }
  }

  function bindUI() {
    if (uiBound) return;
    uiBound = true;

    document.getElementById('vc-targets-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.vc-call-btn');
      if (!btn || btn.disabled) return;
      const callType = btn.getAttribute('data-call-type') === 'audio' ? 'audio' : 'video';
      startCall(btn.getAttribute('data-uid'), { callType });
    });

    document.getElementById('vc-accept-btn')?.addEventListener('click', acceptIncoming);
    document.getElementById('vc-decline-btn')?.addEventListener('click', () => declineIncoming(false));
    document.getElementById('vc-end-btn')?.addEventListener('click', () => finishCall('ended_by_user'));
    document.getElementById('vc-mic-btn')?.addEventListener('click', toggleMic);
    document.getElementById('vc-cam-btn')?.addEventListener('click', toggleCamera);
    document.getElementById('vc-switch-cam-btn')?.addEventListener('click', switchCamera);
    document.getElementById('vc-spk-btn')?.addEventListener('click', toggleSpeaker);
    document.getElementById('vc-add-btn')?.addEventListener('click', openAddPanel);
    document.getElementById('vc-add-close')?.addEventListener('click', closeAddPanel);
    document.getElementById('vc-verify-ok-btn')?.addEventListener('click', closeVerificationResult);
    document.getElementById('vc-verify-fail-btn')?.addEventListener('click', handleVerificationFail);
    document.getElementById('vc-add-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.vc-add-btn');
      if (!btn || btn.disabled) return;
      addParticipantToCall(btn.getAttribute('data-uid'));
    });
  }

  // ---------------------------------------------------------
  // СПИСОК ИГРОКОВ ДЛЯ ИСХОДЯЩЕГО ЗВОНКА
  // ---------------------------------------------------------
  function renderTargets(room, me) {
    const listEl = document.getElementById('vc-targets-list');
    if (!listEl) return;

    // Прячущиеся видят в списке только других прячущихся:
    // звонить «Воде» запрещено правилами.
    const targets = getRoomPlayers(room).filter(
      (p) => p.id !== me.id
        && p.role === 'hider'
        && p.status !== 'eliminated'
    );

    const signature = targets.map((t) => `${t.id}:${t.nick}:${t.role}:${t.status}`).join('|');
    if (listEl.dataset.signature !== signature) {
      listEl.dataset.signature = signature;
      if (!targets.length) {
        listEl.innerHTML = '<li class="vc-empty">В комнате нет других активных прячущихся.</li>';
      } else {
        listEl.innerHTML = targets.map((p) => `
          <li class="vc-target-item">
            <div class="vc-target-main">
              <span class="vc-avatar-sm">${escapeText(initials(p.nick || p.id))}</span>
              <div class="vc-target-info">
                <strong>${escapeText(p.nick || p.id)}</strong>
                <span class="vc-target-role">${roleTag(p.role)}</span>
              </div>
            </div>
            <div class="vc-target-actions">
              <button type="button" class="btn btn-secondary btn-sm vc-call-btn vc-call-audio-btn" data-uid="${escapeText(p.id)}" data-call-type="audio">📞 Аудиозвонок</button>
              <button type="button" class="btn btn-secondary btn-sm vc-call-btn vc-call-video-btn" data-uid="${escapeText(p.id)}" data-call-type="video">📹 Видеозвонок</button>
            </div>
          </li>
        `).join('');
      }
    }
    updateTargetButtons();
  }

  function updateTargetButtons() {
    const cooldownLeft = Math.max(0, Math.ceil((localCooldownUntil - serverNow()) / 1000));
    const callLive = isCallLive(currentCall);
    const room = currentRoom || window.AppState?.roomData;
    const timing = getRoomTiming(room);
    const inHidePhase = room?.status === 'playing' && timing.inHidePhase;
    const buttons = document.querySelectorAll('#vc-targets-list .vc-call-btn');

    buttons.forEach((btn) => {
      const isAudio = btn.getAttribute('data-call-type') === 'audio';
      const baseLabel = isAudio ? '📞 Аудиозвонок' : '📹 Видеозвонок';
      if (inHidePhase) {
        btn.disabled = true;
        btn.textContent = `⏳ Прятки ${formatTimer(Math.max(1, Math.ceil((timing.hideUntil - timing.now) / 1000)))}`;
      } else if (cooldownLeft > 0) {
        btn.disabled = true;
        btn.textContent = `⏳ ${cooldownLeft} с`;
      } else if (callLive) {
        btn.disabled = true;
        btn.textContent = local.accepted ? 'В звонке' : 'Идёт звонок';
      } else {
        btn.disabled = false;
        btn.textContent = baseLabel;
      }
    });

    const badge = document.getElementById('vc-cooldown-badge');
    if (badge) {
      badge.classList.toggle('hidden', cooldownLeft <= 0);
      badge.textContent = cooldownLeft > 0 ? `Кулдаун: ${cooldownLeft} с` : '';
    }
  }

  function updateCooldownUI() {
    updateTargetButtons();
    updateCallControls(currentCall);
  }

  // Обновляет поле кулдауна в локальной записи игрока, чтобы UI (game.js)
  // сразу увидел новый кулдаун, не дожидаясь снапшота Firebase.
  function applyLocalCooldownField(uid, field, until) {
    const roomData = window.AppState?.roomData;
    if (!roomData?.players || !uid) return;
    const key = Object.keys(roomData.players).find((id) => String(roomData.players[id]?.id || id) === String(uid)) || uid;
    if (roomData.players[key]) {
      roomData.players[key] = { ...roomData.players[key], [field]: until };
    }
    try {
      if (typeof refreshWaterAbilityButtons === 'function') refreshWaterAbilityButtons(roomData);
    } catch (e) {}
  }

  // ---------------------------------------------------------
  // ИСХОДЯЩИЙ ЗВОНОК
  // ---------------------------------------------------------
  async function startCall(targetUid, options = {}) {
    init();
    const room = window.AppState?.roomData || currentRoom;
    const code = registerRoomCode(room);
    const me = currentMeRecord();
    const myUid = getMyUid() || me.id;
    const isAdminAction = Boolean(options.asAdmin);
    const isSeeker = me.role === 'seeker' || Boolean(options.fromSeeker);
    const callType = options.callType === 'audio' ? 'audio' : 'video';
    const isControlCall = Boolean(options.controlCall) && isSeeker && !isAdminAction;

    if (!code || !room || !targetUid) return false;
    if (local.starting) return false;
    if (targetUid === myUid) {
      safeToast('Нельзя позвонить самому себе');
      return false;
    }

    if (!isAdminAction) {
      if (me.role !== 'hider' && me.role !== 'seeker') {
        safeToast('📞 Звонки доступны только игрокам комнаты');
        return false;
      }
      if (room.status !== 'playing' || me.status === 'eliminated') {
        safeToast('📞 Звонки доступны во время игры');
        return false;
      }
      // «Воде» доступен только видеозвонок.
      if (isSeeker && callType !== 'video') {
        safeToast('📹 Воде доступен только видеозвонок');
        return false;
      }
      // Во время фазы пряток звонки запрещены всем, кроме админа.
      const timing = getRoomTiming(room);
      if (timing.inHidePhase) {
        safeToast('⏳ Дождитесь окончания фазы пряток');
        return false;
      }
      // Видеозвонок Воды разблокируется через waterCallIntervalSeconds
      // после старта активной игры (по умолчанию 5 минут, по серверному времени).
      if (isSeeker && !isControlCall && !options.skipCooldown && !timing.callUnlocked) {
        const leftSec = Math.max(0, timing.callUnlockSec - timing.elapsedSec);
        safeToast(`⏳ Видеозвонок разблокируется через ${formatTimer(leftSec)}`);
        return false;
      }
      if (isSeeker && !isControlCall && !options.skipCooldown) {
        localSeekerCooldownUntil = Math.max(localSeekerCooldownUntil, Number(me.waterCallCooldownUntil) || 0);
        const cooldownLeft = Math.max(0, Math.ceil((localSeekerCooldownUntil - serverNow()) / 1000));
        if (cooldownLeft > 0) {
          safeToast(`⏳ Видеозвонок будет доступен через ${cooldownLeft} с`);
          return false;
        }
      }
      if (!isSeeker) {
        // Кулдаун мог обновиться с другого устройства — сверяемся с записью игрока.
        localCooldownUntil = Math.max(localCooldownUntil, Number(me[COOLDOWN_FIELD]) || 0);
        const cooldownLeft = Math.max(0, Math.ceil((localCooldownUntil - serverNow()) / 1000));
        if (cooldownLeft > 0) {
          safeToast(`⏳ Следующий звонок будет доступен через ${cooldownLeft} с`);
          return false;
        }
      }
    }

    if (isCallLive(currentCall)) {
      safeToast('📞 В комнате уже идёт звонок');
      return false;
    }

    const target = getRoomPlayers(room).find((p) => p.id === targetUid);
    if (!target) {
      safeToast('Игрок не найден в комнате');
      return false;
    }
    if (!isAdminAction) {
      if (target.status === 'eliminated') {
        safeToast('Этот игрок уже выбыл');
        return false;
      }
      // Прячущиеся звонят только другим прячущимся, «Вода» — только прячущимся.
      if (target.role !== 'hider') {
        safeToast(isSeeker
          ? '📹 Вода может звонить только прячущимся'
          : '📞 Прячущиеся могут звонить только другим прячущимся');
        return false;
      }
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      safeToast('Ваш браузер не поддерживает звонки', 'error');
      return false;
    }

    // Старые комнаты могли быть созданы до появления настройки длительности.
    // Дожидаемся свежего значения global_settings, чтобы звонок не стартовал
    // с дефолтными 60 с, если админ уже изменил настройку.
    const durationKey = callType === 'audio' ? 'audioCallDurationSeconds' : 'videoCallDurationSeconds';
    const needsSeekerDuration = isSeeker && !(Number(room?.settings?.seekerCallDurationSeconds) > 0);
    if (!Number(room?.settings?.[durationKey]) || needsSeekerDuration) {
      await refreshGlobalCallDurations(true);
    }

    // Убираем локальные остатки прошлого звонка (стрим, peer-соединения,
    // рингтон, окно результата проверки), чтобы новый звонок стартовал
    // с чистого состояния.
    if (local.stream || local.callId || local.accepted || local.ringingFor || peers.size) {
      cleanupSession();
    }
    hideVerificationResult();

    local.starting = true;
    // Флаг нужен до записи в Firebase: sync() не должен закрыть админский
    // звонок, если комната в этот момент ещё не в статусе playing.
    local.isAdminCall = isAdminAction;
    if (!callRef) attachCallRef(code);
    if (!callRef) {
      local.starting = false;
      return false;
    }

    const callId = 'vc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    try {
      // Запрашиваем камеру и микрофон сразу из клика пользователя.
      // Вода (и любой аудиозвонок) получает только микрофон — без камеры.
      await ensureLocalMedia(callId, callType, isSeeker);
    } catch (e) {
      console.warn('[voice-calls] media unavailable:', e);
      safeToast('Нет доступа к микрофону — звонок отменён', 'error');
      local.starting = false;
      cleanupSession();
      return false;
    }

    const now = Math.round(serverNow());
    const isSeekerTarget = target.role === 'seeker';
    const allowAdd = callType === 'video' && (options.allowAdd !== undefined
      ? Boolean(options.allowAdd)
      : (!isSeekerTarget && me.role !== 'seeker'));
    const isVerification = !isAdminAction && isSeeker && target.role === 'hider' && callType === 'video';

    const call = {
      callId,
      callType,
      initiatorId: myUid,
      initiatorNick: me.nick || window.AppState?.user?.nick || 'Игрок',
      initiatorRole: me.role,
      targetId: target.id,
      targetNick: target.nick || target.id,
      isSeekerTarget,
      isVerification,
      isControlCall,
      allowAdd,
      isAdminCall: isAdminAction,
      status: 'ringing',
      createdAt: now,
      durationSec: getConfiguredCallDuration(room, callType, {
        initiatorRole: me.role,
        isSeekerTarget
      }),
      startedAt: null,
      endedAt: null,
      endedReason: '',
      participants: {
        [myUid]: {
          id: myUid,
          nick: me.nick || window.AppState?.user?.nick || 'Игрок',
          role: me.role,
          state: 'accepted',
          joinedAt: now,
          micMuted: Boolean(local.micMuted),
          videoMuted: callType === 'audio' ? true : Boolean(local.videoMuted),
          hasVideo: callType === 'audio' ? false : Boolean(local.hasVideo)
        },
        [target.id]: {
          id: target.id,
          nick: target.nick || target.id,
          role: target.role || 'hider',
          state: 'ringing',
          invitedAt: now,
          invitedBy: myUid,
          micMuted: false,
          videoMuted: true,
          hasVideo: false
        }
      },
      signals: null
    };

    try {
      await callRef.set(call);
    } catch (e) {
      console.error('[voice-calls] failed to start call:', e);
      safeToast('Не удалось начать звонок', 'error');
      local.starting = false;
      cleanupSession();
      return false;
    }

    if (!isAdminAction && !isSeeker) {
      const cooldownUntil = Math.round(serverNow()) + HIDER_CALL_COOLDOWN_MS;
      localCooldownUntil = cooldownUntil;
      // Кулдаун пишем только после успешно созданного звонка,
      // чтобы неудачная попытка не блокировала игрока на 5 минут.
      if (typeof updatePlayerInDb === 'function') {
        updatePlayerInDb(code, myUid, {
          [COOLDOWN_FIELD]: cooldownUntil,
          voiceCallLastAt: Math.round(serverNow())
        });
      }
      applyLocalCooldownField(myUid, COOLDOWN_FIELD, cooldownUntil);
    } else if (!isAdminAction && isSeeker && !isControlCall) {
      // Основной видеозвонок Воды запускает кулдаун waterCallIntervalSeconds
      // (по умолчанию 5 минут). Последний контрольный звонок кулдаун не расходует.
      localSeekerCooldownUntil = Math.round(serverNow()) + getSeekerCallCooldownMs(room || currentRoom);
      if (typeof updatePlayerInDb === 'function') {
        updatePlayerInDb(code, myUid, {
          waterCallCooldownUntil: localSeekerCooldownUntil,
          waterCallLastAt: Math.round(serverNow())
        });
      }
      applyLocalCooldownField(myUid, 'waterCallCooldownUntil', localSeekerCooldownUntil);
    }

    local.accepted = true;
    local.finishing = false;
    local.isAdminCall = isAdminAction;
    local.starting = false;
    local.callId = callId;
    local.callType = callType;
    local.verifyShownForCallId = null;
    currentCall = call;
    showActiveCall(call);
    renderParticipants(call);
    updateCooldownUI();
    const callLabel = callType === 'audio' ? '📞 Аудиозвонок' : '📹 Видеозвонок';
    safeToast(isControlCall ? `📹 Последний контрольный звонок для ${target.nick || target.id}` : `${callLabel} для ${target.nick || target.id}`);
    return true;
  }

  // Обратная совместимость со старым названием.
  function startCallTo(targetUid) {
    return startCall(targetUid);
  }

  // ---------------------------------------------------------
  // ВХОДЯЩИЙ ЗВОНОК
  // ---------------------------------------------------------
  function showIncoming(call) {
    const overlay = document.getElementById('vc-incoming-overlay');
    if (!overlay || !call) return;

    // Защита от запоздавшего Firebase-снимка: после принятия звонка
    // не показываем входящее окно и не запускаем рингтон повторно.
    if (call.status === 'ended' || call.endedAt || local.finishing) {
      hideIncoming();
      return;
    }
    if (local.accepted && local.callId === call.callId) {
      hideIncoming();
      return;
    }

    const initiator = call.participants?.[call.initiatorId] || {};
    const name = initiator.nick || call.initiatorNick || 'Игрок';
    const initiatorRole = initiator.role || call.initiatorRole || 'hider';
    const total = Object.keys(call.participants || {}).length;
    const isAudio = call.callType === 'audio';
    const isControl = Boolean(call.isControlCall);

    const avatarEl = document.getElementById('vc-incoming-avatar');
    const nameEl = document.getElementById('vc-incoming-name');
    const subEl = document.getElementById('vc-incoming-sub');
    const kickerEl = document.getElementById('vc-incoming-kicker');
    const acceptIconEl = document.getElementById('vc-accept-icon');
    if (avatarEl) avatarEl.textContent = initials(name);
    if (nameEl) nameEl.textContent = name;
    if (kickerEl) {
      kickerEl.textContent = isControl
        ? 'Последний контрольный звонок'
        : (isAudio ? 'Входящий аудиозвонок' : 'Входящий видеозвонок');
    }
    if (acceptIconEl) acceptIconEl.textContent = isAudio ? '📞' : '📹';
    if (subEl) {
      if (isControl) {
        subEl.textContent = 'Вода проводит последний контрольный видеозвонок. Примите его!';
      } else if (initiatorRole === 'seeker') {
        subEl.textContent = 'Вода звонит вам. Примите видеозвонок!';
      } else if (isAudio) {
        subEl.textContent = total > 2 ? 'Групповой аудиозвонок' : 'Аудиозвонок';
      } else {
        subEl.textContent = total > 2 ? 'Групповой видеозвонок' : 'Видеозвонок';
      }
    }

    document.getElementById('vc-active-overlay')?.classList.add('hidden');
    overlay.classList.remove('hidden');

    if (local.ringingFor !== call.callId) {
      local.ringingFor = call.callId;
      playIncomingRingtone();
    }
  }

  function hideIncoming() {
    document.getElementById('vc-incoming-overlay')?.classList.add('hidden');
    stopIncomingRingtone();
    local.ringingFor = null;
  }

  async function acceptIncoming() {
    const call = currentCall;
    if (!call || !callRef) return;
    const myUid = getMyUid();
    const myPart = call.participants?.[myUid];
    if (!myPart || myPart.state !== 'ringing') return;

    const btn = document.getElementById('vc-accept-btn');
    if (btn) btn.disabled = true;
    // Рингтон должен замолчать сразу по нажатию «Принять», не дожидаясь,
    // пока браузер запросит камеру/микрофон.
    stopIncomingRingtone();
    try {
      const selfWater = isSelfWaterInCall(call);
      await ensureLocalMedia(call.callId, call.callType, selfWater);
      local.accepted = true;
      local.finishing = false;
      local.isAdminCall = Boolean(call.isAdminCall);
      local.callId = call.callId;
      local.callType = call.callType === 'audio' ? 'audio' : 'video';

      const joinedAt = Math.round(serverNow());
      await callRef.child(`participants/${myUid}`).update({
        state: 'accepted',
        joinedAt,
        micMuted: Boolean(local.micMuted),
        videoMuted: Boolean(local.videoMuted),
        hasVideo: Boolean(local.hasVideo)
      });

      // Обновляем локальную копию звонка, чтобы интерфейс и WebRTC
      // не ждали снапшота Firebase.
      if (currentCall && currentCall.callId === call.callId && currentCall.participants?.[myUid]) {
        currentCall.participants[myUid] = {
          ...currentCall.participants[myUid],
          state: 'accepted',
          joinedAt,
          micMuted: Boolean(local.micMuted),
          videoMuted: Boolean(local.videoMuted),
          hasVideo: Boolean(local.hasVideo)
        };
      }
      const liveCall = currentCall || call;

      hideIncoming();
      showActiveCall(liveCall);
      renderParticipants(liveCall);
      syncPeers(liveCall);
      // Первый принявший запускает единый таймер звонка.
      // Не блокируем интерфейс ожиданием записи в базу.
      ensureCallStarted(liveCall).catch(() => {});
    } catch (e) {
      console.warn('[voice-calls] accept failed:', e);
      safeToast('Не удалось получить доступ к микрофону', 'error');
      await declineIncoming(true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function declineIncoming(silent) {
    const call = currentCall;
    const myUid = getMyUid();
    hideIncoming();
    if (!call || !callRef) return;

    try {
      if (call.participants?.[myUid]) {
        await callRef.child(`participants/${myUid}`).update({
          state: 'declined',
          declinedAt: Math.round(serverNow())
        });
      }
    } catch (e) {
      console.warn('[voice-calls] decline failed:', e);
    }

    if (call.initiatorId === myUid) {
      await endIfNobodyAccepted(call);
    } else if (!silent && call.isVerification && String(call.targetId) === String(myUid)) {
      // Отказ от проверочного/контрольного звонка Воды = не ответил, проигрыш.
      const reason = call.isControlCall
        ? 'Не ответил на последний контрольный видеозвонок Воды.'
        : 'Не ответил на видеозвонок Воды.';
      await eliminatePlayerForVerification(myUid, reason);
    }
    if (!silent) safeToast(call?.callType === 'audio' ? 'Аудиозвонок отклонён' : 'Видеозвонок отклонён');
  }

  async function endIfNobodyAccepted(call) {
    if (!call) return;
    const myUid = getMyUid();
    const entries = Object.entries(call.participants || {});
    const anyRinging = entries.some(([uid, p]) => uid !== myUid && p.state === 'ringing');
    const acceptedOthers = entries.some(([uid, p]) => uid !== myUid && p.state === 'accepted');
    if (!anyRinging && !acceptedOthers) {
      await finishCall('declined');
    }
  }

  // ---------------------------------------------------------
  // АКТИВНЫЙ ЗВОНОК
  // ---------------------------------------------------------
  function showActiveCall(call) {
    hideIncoming();
    const activeOverlay = document.getElementById('vc-active-overlay');
    activeOverlay?.classList.remove('hidden');
    const cardEl = activeOverlay?.querySelector('.vc-call-card');
    if (cardEl) {
      cardEl.classList.toggle('is-water-call', isWaterCall(call));
      cardEl.classList.toggle('is-water-self', isSelfWaterInCall(call));
    }

    const isAudio = call?.callType === 'audio';
    const isControl = Boolean(call?.isControlCall);
    const kicker = document.getElementById('vc-call-kicker');
    if (kicker) {
      if (Number(call?.startedAt) > 0) {
        kicker.textContent = isControl
          ? 'Последний контрольный звонок'
          : (isAudio ? 'Аудиозвонок' : 'Видеозвонок');
      } else {
        kicker.textContent = isControl
          ? 'Последний контрольный звонок — ожидание ответа…'
          : 'Ожидание ответа…';
      }
    }
    const timerEl = document.getElementById('vc-call-timer');
    if (timerEl && !call?.startedAt) {
      timerEl.textContent = formatTimer(getCallDurationSec(call));
    }
    updateCallControls(call);
  }

  function hideActiveCall() {
    document.getElementById('vc-active-overlay')?.classList.add('hidden');
    closeAddPanel();
  }

  // ---------------------------------------------------------
  // РЕЗУЛЬТАТ ПРОВЕРКИ (Вода → прячущийся)
  // ---------------------------------------------------------
  function hideVerificationResult() {
    document.getElementById('vc-verify-overlay')?.classList.add('hidden');
    local.verifyContext = null;
  }

  function closeVerificationResult() {
    hideVerificationResult();
  }

  function showVerificationResult(call) {
    const overlay = document.getElementById('vc-verify-overlay');
    if (!overlay || !call) return;

    const isControl = Boolean(call.isControlCall);
    const targetNick = call.targetNick
      || call.participants?.[call.targetId]?.nick
      || call.targetId
      || 'Игрок';

    local.verifyContext = {
      targetId: call.targetId,
      targetNick,
      isControl,
      callId: call.callId
    };

    const iconEl = document.getElementById('vc-verify-icon');
    const nameEl = document.getElementById('vc-verify-name');
    const subEl = document.getElementById('vc-verify-sub');
    const okBtn = document.getElementById('vc-verify-ok-btn');
    const failBtn = document.getElementById('vc-verify-fail-btn');

    if (iconEl) iconEl.textContent = isControl ? '🚨' : '🔎';
    if (nameEl) nameEl.textContent = targetNick;
    if (subEl) {
      subEl.textContent = isControl
        ? 'Последний контрольный видеозвонок завершён. Если игрок снова не показался — засчитайте проигрыш.'
        : 'Видеозвонок завершён. Что показала проверка?';
    }
    if (okBtn) okBtn.textContent = '✅ Ответил. Всё ок';
    if (failBtn) {
      failBtn.textContent = isControl
        ? '❌ Не увидел — засчитать проигрыш'
        : '❌ Не увидел / Контрольный звонок';
    }

    overlay.classList.remove('hidden');
  }

  function maybeShowVerificationResult(prevCall, endedCall) {
    const call = (prevCall && prevCall.callId) ? prevCall : endedCall;
    if (!call || !call.callId) return;
    if (!call.isVerification) return;
    if (String(call.initiatorId) !== String(getMyUid())) return;
    if (call.isAdminCall || local.isAdminCall) return;
    if (local.verifyShownForCallId === call.callId) return;

    const targetPart = call.participants?.[call.targetId];
    const answered = Number(call.startedAt) > 0 || targetPart?.state === 'accepted';
    // Если прячущийся не ответил, проигрыш уже засчитан автоматически,
    // и повторно предлагать проверку не нужно.
    if (!answered) return;

    local.verifyShownForCallId = call.callId;
    showVerificationResult(call);
  }

  async function handleVerificationFail() {
    const ctx = local.verifyContext;
    if (!ctx || !ctx.targetId) {
      closeVerificationResult();
      return;
    }
    const { targetId, isControl } = ctx;
    closeVerificationResult();

    if (isControl) {
      const ok = await eliminatePlayerForVerification(
        targetId,
        'Вода не увидела игрока на последнем контрольном видеозвонке.'
      );
      safeToast(ok ? '❌ Проверка не пройдена — игрок выбыл' : 'Не удалось засчитать проигрыш', ok ? undefined : 'error');
      return;
    }

    const started = await startCall(targetId, {
      fromSeeker: true,
      callType: 'video',
      controlCall: true,
      skipCooldown: true,
      allowAdd: false
    });
    if (!started) {
      safeToast('Не удалось запустить последний контрольный звонок', 'error');
    }
  }

  function ensureParticipantTile(container, uid) {
    let tile = Array.from(container.children).find((el) => el.dataset.uid === String(uid));
    if (tile) return tile;

    tile = document.createElement('div');
    tile.className = 'vc-participant';
    tile.dataset.uid = String(uid);
    tile.innerHTML = `
      <div class="vc-video-wrap">
        <video class="vc-video" autoplay playsinline muted></video>
        <div class="vc-avatar" aria-hidden="true"></div>
        <div class="vc-participant-muted hidden">🔇</div>
        <div class="vc-video-off-badge hidden">📷</div>
      </div>
      <div class="vc-participant-name"></div>
      <div class="vc-participant-role"></div>
    `;
    container.appendChild(tile);
    return tile;
  }

  function renderParticipants(call) {
    const container = document.getElementById('vc-participants');
    if (!container || !call) return;

    const cardEl = document.getElementById('vc-active-overlay')?.querySelector('.vc-call-card');
    if (cardEl) {
      cardEl.classList.toggle('is-water-call', isWaterCall(call));
      cardEl.classList.toggle('is-water-self', isSelfWaterInCall(call));
    }

    const accepted = Object.entries(call.participants || {})
      .filter(([, p]) => p && p.state === 'accepted')
      .map(([uid, p]) => ({ uid, ...p }));

    const activeIds = new Set(accepted.map((p) => String(p.uid)));
    Array.from(container.children).forEach((el) => {
      if (!activeIds.has(el.dataset.uid)) el.remove();
    });

    const myUid = getMyUid();
    accepted.forEach((p) => {
      const tile = ensureParticipantTile(container, p.uid);
      const isMe = p.uid === myUid;
      const peer = peers.get(p.uid);
      const videoEl = tile.querySelector('.vc-video');
      const avatarEl = tile.querySelector('.vc-avatar');
      const nameEl = tile.querySelector('.vc-participant-name');
      const roleEl = tile.querySelector('.vc-participant-role');
      const mutedEl = tile.querySelector('.vc-participant-muted');
      const camOffEl = tile.querySelector('.vc-video-off-badge');

      const isWaterSide = p.role === 'seeker'
        || (String(p.uid) === String(call.initiatorId) && call.initiatorRole === 'seeker');
      tile.classList.toggle('is-me', isMe);
      tile.classList.toggle('is-water-side', isWaterSide);
      tile.classList.toggle('is-video-off', Boolean(p.videoMuted) || (isMe && !local.hasVideo));

      if (videoEl) {
        if (isMe) {
          // Своё превью всегда без звука — иначе будет эхо собственного микрофона.
          videoEl.muted = true;
          videoEl.setAttribute('muted', '');
          if (videoEl.srcObject !== local.stream) videoEl.srcObject = local.stream;
          if (videoEl.paused) videoEl.play?.().catch(() => {});
        } else {
          videoEl.muted = false;
          videoEl.removeAttribute('muted');
          const remoteStream = peer?.remoteStream || null;
          if (videoEl.srcObject !== remoteStream) videoEl.srcObject = remoteStream;
          if (remoteStream && videoEl.paused) videoEl.play?.().catch(() => {});
          if (peer) peer.videoEl = videoEl;
        }
      }
      if (avatarEl) avatarEl.textContent = initials(p.nick || p.uid);
      if (nameEl) nameEl.textContent = `${p.nick || p.uid}${isMe ? ' (вы)' : ''}`;
      if (roleEl) roleEl.textContent = roleTag(p.role);
      mutedEl?.classList.toggle('hidden', !p.micMuted);
      camOffEl?.classList.toggle('hidden', !(Boolean(p.videoMuted) || (isMe && !local.hasVideo)));
    });

    applySpeakerToAll();
    updateCallControls(call);
  }

  function updateCallControls(call) {
    const spkBtn = document.getElementById('vc-spk-btn');
    const micBtn = document.getElementById('vc-mic-btn');
    const camBtn = document.getElementById('vc-cam-btn');
    const switchCamBtn = document.getElementById('vc-switch-cam-btn');
    const addBtn = document.getElementById('vc-add-btn');
    const isAudioCall = (call?.callType || local.callType) === 'audio';

    // Камера отключена только у самой Воды, а не у прячущегося, который
    // принимает её видеозвонок (он должен показывать видео).
    const isWater = isSelfWaterInCall(call);

    if (spkBtn) {
      spkBtn.classList.toggle('vc-ctrl--off', !local.speakerOn);
      const icon = spkBtn.querySelector('.vc-ctrl-icon');
      if (icon) icon.textContent = local.speakerOn ? '🔊' : '🔈';
    }
    if (micBtn) {
      micBtn.classList.toggle('vc-ctrl--off', local.micMuted);
      const icon = micBtn.querySelector('.vc-ctrl-icon');
      if (icon) icon.textContent = local.micMuted ? '🔇' : '🎤';
    }
    if (camBtn) {
      // В аудиозвонке или у Воды камеры нет — прячем кнопку.
      camBtn.classList.toggle('hidden', isAudioCall || isWater);
      const cameraOff = local.videoMuted || !local.hasVideo;
      camBtn.classList.toggle('vc-ctrl--off', cameraOff);
      const icon = camBtn.querySelector('.vc-ctrl-icon');
      if (icon) icon.textContent = cameraOff ? '📵' : '📷';
      camBtn.title = local.hasVideo
        ? (local.videoMuted ? 'Включить камеру' : 'Выключить камеру')
        : 'Камера недоступна — нажмите, чтобы попробовать снова';
    }
    if (switchCamBtn) {
      switchCamBtn.classList.toggle('hidden', isAudioCall || isWater);
      const canSwitch = !isAudioCall && !isWater && Boolean(local.hasVideo) && !local.cameraBusy;
      switchCamBtn.disabled = !canSwitch;
      switchCamBtn.classList.toggle('vc-ctrl--off', !canSwitch);
      const icon = switchCamBtn.querySelector('.vc-ctrl-icon');
      if (icon) icon.textContent = local.facingMode === 'user' ? '🤳' : '🔄';
      switchCamBtn.title = local.facingMode === 'user'
        ? 'Переключить на основную камеру'
        : 'Переключить на фронтальную камеру';
    }
    if (addBtn) {
      const timeLeft = call && Number(call.startedAt) > 0
        ? Math.ceil(getCallDurationSec(call) - (serverNow() - Number(call.startedAt)) / 1000)
        : getCallDurationSec(call);
      const myPart = getMyParticipant(call);
      const canAdd = Boolean(call)
        && !isAudioCall
        && canInviteMore(call)
        && timeLeft > 0
        && getAddCandidates(call).length > 0;
      addBtn.disabled = !canAdd;
      addBtn.classList.toggle('vc-ctrl--off', !canAdd);
      if (!call) {
        addBtn.title = '';
      } else if (isSeekerInCall(call)) {
        addBtn.title = 'В звонке с Водой добавление игроков недоступно';
      } else if (timeLeft <= 0) {
        addBtn.title = 'Время звонка истекло';
      } else if (myPart?.state !== 'accepted') {
        addBtn.title = 'Добавлять участников может только участник звонка';
      } else if (!canInviteMore(call)) {
        addBtn.title = 'Приглашать других прячущихся может только прячущийся';
      } else if (!getAddCandidates(call).length) {
        addBtn.title = 'Нет свободных прячущихся в комнате';
      } else {
        addBtn.title = 'Добавить прячущегося в видеозвонок';
      }
    }
  }

  function toggleMic() {
    if (!local.stream) return;
    local.micMuted = !local.micMuted;
    applyMicState();
    if (currentCall && callRef) {
      callRef.child(`participants/${getMyUid()}/micMuted`).set(Boolean(local.micMuted)).catch(() => {});
    }
    safeToast(local.micMuted ? '🔇 Микрофон выключен' : '🎤 Микрофон включён');
  }

  function applyMicState() {
    const tracks = local.stream?.getAudioTracks?.() || [];
    tracks.forEach((track) => {
      track.enabled = !local.micMuted;
    });
    const micBtn = document.getElementById('vc-mic-btn');
    if (micBtn) {
      micBtn.classList.toggle('vc-ctrl--off', local.micMuted);
      const icon = micBtn.querySelector('.vc-ctrl-icon');
      if (icon) icon.textContent = local.micMuted ? '🔇' : '🎤';
    }
  }

  async function toggleCamera() {
    if (!local.stream) return;
    if (local.cameraBusy) return;
    if (local.callType === 'audio') {
      safeToast('В аудиозвонке камера недоступна');
      return;
    }
    if (isSelfWaterInCall(currentCall)) {
      safeToast('📹 Вода участвует в звонке без камеры');
      return;
    }

    if (!local.hasVideo) {
      // Камеры не было при старте — пробуем получить её сейчас.
      local.cameraBusy = true;
      try {
        const videoStream = await navigator.mediaDevices.getUserMedia({
          video: buildVideoConstraints(local.facingMode)
        });
        const track = videoStream.getVideoTracks()[0];
        if (!track) throw new Error('no video track');
        local.stream.getVideoTracks().forEach((oldTrack) => {
          if (oldTrack.readyState === 'ended') {
            try { local.stream.removeTrack(oldTrack); } catch (e) {}
          }
        });
        local.stream.addTrack(track);
        watchVideoTrack(track);
        local.hasVideo = true;
        local.videoMuted = false;
        applyVideoState();
        reattachVideoTrack(track);
        syncVideoStateToDb();
        renderParticipants(currentCall);
        safeToast('📷 Камера включена');
      } catch (e) {
        console.warn('[voice-calls] camera unavailable:', e);
        local.videoMuted = true;
        safeToast('Камера недоступна — звонок продолжается без видео', 'error');
        syncVideoStateToDb();
        updateCallControls(currentCall);
      } finally {
        local.cameraBusy = false;
      }
      return;
    }

    local.videoMuted = !local.videoMuted;
    applyVideoState();
    syncVideoStateToDb();
    renderParticipants(currentCall);
    safeToast(local.videoMuted ? '📵 Камера выключена' : '📷 Камера включена');
  }

  // Переключение задняя (environment) ↔ фронтальная (user) камера.
  // Новая видеодорожка подменяется в активном WebRTC-соединении через replaceTrack.
  async function switchCamera() {
    if (!local.stream || local.callType === 'audio') {
      safeToast('Камера недоступна в аудиозвонке');
      return;
    }
    if (isSelfWaterInCall(currentCall)) {
      safeToast('📹 Вода участвует в звонке без камеры');
      return;
    }
    if (local.cameraBusy) return;

    const nextFacing = local.facingMode === 'user' ? 'environment' : 'user';
    local.cameraBusy = true;
    updateCallControls(currentCall);
    try {
      const videoStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: buildVideoConstraints(nextFacing)
      });
      const track = videoStream.getVideoTracks()[0];
      if (!track) throw new Error('no video track');

      const oldTrack = local.stream.getVideoTracks()[0] || null;
      if (oldTrack && oldTrack !== track) {
        try { local.stream.removeTrack(oldTrack); } catch (e) {}
        try { oldTrack.stop(); } catch (e) {}
      }
      if (!local.stream.getVideoTracks().includes(track)) {
        local.stream.addTrack(track);
      }

      local.facingMode = nextFacing;
      local.hasVideo = true;
      local.videoMuted = false;
      watchVideoTrack(track);
      applyVideoState();
      reattachVideoTrack(track);
      syncVideoStateToDb();
      renderParticipants(currentCall);
      safeToast(nextFacing === 'user'
        ? '🤳 Включена фронтальная камера'
        : '🔄 Включена основная камера');
    } catch (e) {
      console.warn('[voice-calls] switch camera failed:', e);
      safeToast('Не удалось переключить камеру', 'error');
    } finally {
      local.cameraBusy = false;
      updateCallControls(currentCall);
    }
  }

  function applyVideoState() {
    const tracks = local.stream?.getVideoTracks?.() || [];
    tracks.forEach((track) => {
      track.enabled = !local.videoMuted;
    });
    const camBtn = document.getElementById('vc-cam-btn');
    if (camBtn) {
      const cameraOff = local.videoMuted || !local.hasVideo;
      camBtn.classList.toggle('vc-ctrl--off', cameraOff);
      const icon = camBtn.querySelector('.vc-ctrl-icon');
      if (icon) icon.textContent = cameraOff ? '📵' : '📷';
    }
  }

  function reattachVideoTrack(track) {
    peers.forEach((peer) => {
      try {
        if (peer.videoSender) {
          peer.videoSender.replaceTrack(track).catch(() => {});
        } else {
          const sender = peer.pc.addTrack(track, local.stream);
          peer.videoSender = sender;
          // Трансивер добавляется вручную — нужна повторная негоциация.
          if (getMyUid() < peer.uid) {
            peer.sentOffer = false;
            maybeCreateOffer(peer.uid, peer);
          }
        }
      } catch (e) {}
    });
  }

  function syncVideoStateToDb() {
    if (!currentCall || !callRef) return;
    callRef.child(`participants/${getMyUid()}`).update({
      videoMuted: Boolean(local.videoMuted),
      hasVideo: Boolean(local.hasVideo)
    }).catch(() => {});
  }

  function toggleSpeaker() {
    local.speakerOn = !local.speakerOn;
    applySpeakerToAll();
    safeToast(local.speakerOn ? '🔊 Громкая связь включена' : '🔈 Режим разговора');
    updateCallControls(currentCall);
  }

  let audioOutputsCache = null;

  async function getAudioOutputs() {
    if (audioOutputsCache) return audioOutputsCache;
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return [];
      const devices = await navigator.mediaDevices.enumerateDevices();
      audioOutputsCache = devices.filter((d) => d.kind === 'audiooutput' && d.deviceId);
    } catch (e) {
      audioOutputsCache = [];
    }
    return audioOutputsCache;
  }

  function applySpeakerToAll() {
    // Громкость меняем сразу — это работает во всех браузерах.
    peers.forEach((peer) => applySpeakerToVideo(peer.videoEl));
    if (local.speakerOn) {
      peers.forEach((peer) => {
        if (peer.videoEl && typeof peer.videoEl.setSinkId === 'function') {
          peer.videoEl.setSinkId('default').catch(() => {});
        }
      });
    } else {
      applyEarpieceSink().catch(() => {});
    }
  }

  async function applyEarpieceSink() {
    const outputs = await getAudioOutputs();
    const external = outputs.find(
      (d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications'
    );
    if (!external) return;
    peers.forEach(({ videoEl }) => {
      if (videoEl && typeof videoEl.setSinkId === 'function') {
        videoEl.setSinkId(external.deviceId).catch(() => {});
      }
    });
  }

  function applySpeakerToVideo(videoEl) {
    if (!videoEl) return;
    videoEl.volume = local.speakerOn ? 1 : 0.55;
  }

  // ---------------------------------------------------------
  // ДОБАВЛЕНИЕ УЧАСТНИКОВ
  // ---------------------------------------------------------
  function canInviteMore(call) {
    if (!call || call.status === 'ended' || call.endedAt) return false;
    if ((call.callType || local.callType) === 'audio') return false;
    // Любой обычный прячущийся в активном звонке может приглашать других,
    // если в звонке нет Воды. Флаг allowAdd оставлен для обратной совместимости,
    // но больше не блокирует + у hider.
    if (isSeekerInCall(call)) return false;
    const myPart = getMyParticipant(call);
    if (!myPart || myPart.state !== 'accepted') return false;

    const myUid = getMyUid();
    const roomMe = getRoomPlayers(currentRoom).find((p) => String(p.id) === String(myUid));
    const effectiveRole = roomMe?.role || myPart.role || 'hider';
    return effectiveRole === 'hider';
  }

  function getAddCandidates(call) {
    if (!canInviteMore(call)) return [];
    const participants = call.participants || {};
    const myUid = getMyUid();
    return getRoomPlayers(currentRoom).filter((p) => {
      const role = p.role || 'hider';
      return role === 'hider'
        && p.status !== 'eliminated'
        && p.online !== false
        && String(p.id) !== String(myUid)
        && !participants[p.id]
        && !participants[String(p.id)];
    });
  }

  function openAddPanel() {
    const call = currentCall;
    if (!call || !callRef) return;
    if (!canInviteMore(call)) {
      safeToast(isSeekerInCall(call)
        ? 'В звонке с Водой добавление других игроков отключено'
        : 'Приглашать других прячущихся может только прячущийся — участник звонка');
      return;
    }
    if (Number(call.startedAt) > 0 && serverNow() - Number(call.startedAt) >= getCallDurationSec(call) * 1000) {
      safeToast('⏱ Время звонка истекло');
      return;
    }
    const candidates = getAddCandidates(call);
    const listEl = document.getElementById('vc-add-list');
    if (listEl) {
      listEl.innerHTML = candidates.length
        ? candidates.map((p) => `
            <div class="vc-add-item">
              <div class="vc-target-main">
                <span class="vc-avatar-sm">${escapeText(initials(p.nick || p.id))}</span>
                <div class="vc-target-info">
                  <strong>${escapeText(p.nick || p.id)}</strong>
                  <span class="vc-target-role">${roleTag(p.role)}</span>
                </div>
              </div>
              <button type="button" class="btn btn-success btn-sm vc-add-btn" data-uid="${escapeText(p.id)}">Добавить</button>
            </div>
          `).join('')
        : '<p class="vc-empty">Нет доступных прячущихся для добавления.</p>';
    }
    document.getElementById('vc-add-overlay')?.classList.remove('hidden');
  }

  function closeAddPanel() {
    document.getElementById('vc-add-overlay')?.classList.add('hidden');
  }

  async function addParticipantToCall(uid) {
    const call = currentCall;
    if (!call || !callRef || !uid) return;
    if (!canInviteMore(call)) {
      safeToast(isSeekerInCall(call)
        ? 'При звонке с Водой добавление других игроков отключено'
        : 'Приглашать участников может только прячущийся в этом звонке');
      return;
    }
    if (Number(call.startedAt) > 0 && serverNow() - Number(call.startedAt) >= getCallDurationSec(call) * 1000) {
      safeToast('⏱ Время звонка истекло');
      closeAddPanel();
      return;
    }
    const target = getRoomPlayers(currentRoom).find((p) => String(p.id) === String(uid));
    if (!target || (target.role || 'hider') !== 'hider' || target.status === 'eliminated') {
      safeToast('Этот игрок недоступен для приглашения', 'error');
      return;
    }

    try {
      await callRef.child(`participants/${uid}`).update({
        id: uid,
        nick: target.nick || uid,
        role: target.role || 'hider',
        state: 'ringing',
        invitedAt: Math.round(serverNow()),
        invitedBy: getMyUid(),
        micMuted: false,
        videoMuted: true,
        hasVideo: false
      });
      closeAddPanel();
      safeToast(`➕ ${target.nick || uid} приглашён в видеозвонок`);
    } catch (e) {
      console.warn('[voice-calls] add participant failed:', e);
      safeToast('Не удалось добавить игрока', 'error');
    }
  }

  // ---------------------------------------------------------
  // WEBRTC MESH
  // ---------------------------------------------------------
  function stopStream(stream) {
    if (!stream) return;
    stream.getTracks().forEach((track) => {
      try { track.stop(); } catch (e) {}
    });
  }

  // Микрофон запрашиваем через audio: true (как требует сценарий звонка),
  // а шумоподавление/эхоподавление включаем поверх полученной дорожки.
  function applyAudioConstraints(stream) {
    const track = stream?.getAudioTracks?.()[0];
    if (!track || typeof track.applyConstraints !== 'function') return;
    try {
      Promise.resolve(track.applyConstraints(AUDIO_CONSTRAINTS)).catch(() => {});
    } catch (e) {}
  }

  function watchVideoTrack(track) {
    if (!track || track.__vcWatched) return;
    track.__vcWatched = true;
    track.addEventListener('ended', () => {
      // Плановая остановка при выходе из звонка сюда не должна попадать:
      // cleanupSession уже обнулил local.stream.
      if (local.cleaning || !local.stream || !local.stream.getVideoTracks().includes(track)) return;
      try { local.stream.removeTrack(track); } catch (e) {}
      local.hasVideo = false;
      local.videoMuted = true;
      applyVideoState();
      syncVideoStateToDb();
      renderParticipants(currentCall);
    });
  }

  async function acquireAudioOnly(callId) {
    local.mediaPromise = navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      .then((stream) => {
        if (local.callId !== callId) {
          stopStream(stream);
          return stream;
        }
        applyAudioConstraints(stream);
        local.stream = stream;
        local.hasVideo = false;
        local.videoMuted = true;
        applyMicState();
        applyVideoState();
        return stream;
      })
      .catch((err) => {
        local.mediaPromise = null;
        throw err;
      });
    return local.mediaPromise;
  }

  function ensureLocalMedia(callId, callType, forceAudioOnly) {
    const type = callType === 'audio' ? 'audio' : 'video';
    if (local.stream && local.callId === callId && local.callType === type) return Promise.resolve(local.stream);
    if (local.mediaPromise && local.callId === callId && local.callType === type) return local.mediaPromise;

    // Не оставляем камеру/микрофон от предыдущего звонка включёнными.
    if (local.stream) {
      stopStream(local.stream);
      local.stream = null;
    }
    local.mediaPromise = null;
    local.callId = callId;
    local.callType = type;
    local.hasVideo = false;
    local.videoMuted = true;
    local.facingMode = 'environment';

    const isWater = forceAudioOnly !== undefined
      ? Boolean(forceAudioOnly)
      : isSelfWaterInCall(currentCall);
    if (type === 'audio' || isWater) {
      // Аудиозвонок или звонок Воды — только микрофон, камеру не запрашиваем.
      return acquireAudioOnly(callId);
    }

    local.mediaPromise = navigator.mediaDevices.getUserMedia({
      audio: true,
      video: buildVideoConstraints('environment')
    }).then((stream) => {
      if (local.callId !== callId) {
        stopStream(stream);
        return stream;
      }
      applyAudioConstraints(stream);
      local.stream = stream;
      local.hasVideo = stream.getVideoTracks().length > 0;
      local.videoMuted = !local.hasVideo;
      watchVideoTrack(stream.getVideoTracks()[0]);
      applyMicState();
      applyVideoState();
      return stream;
    }).catch(async (err) => {
      // Камера недоступна/запрещена — переходим в режим только аудио.
      console.warn('[voice-calls] camera failed, falling back to audio only:', err);
      if (local.callId !== callId) throw err;
      try {
        return await acquireAudioOnly(callId);
      } catch (audioErr) {
        local.mediaPromise = null;
        throw audioErr;
      }
    });
    return local.mediaPromise;
  }

  function ensurePeer(peerUid) {
    if (!local.stream || !peerUid || peerUid === getMyUid()) return null;
    if (peers.has(peerUid)) return peers.get(peerUid);

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

    const peer = {
      uid: peerUid,
      pc,
      remoteStream: null,
      videoEl: null,
      videoSender: null,
      sentOffer: false,
      lastOfferAt: 0,
      lastAnswerAt: 0,
      seenIce: new Set(),
      pendingIce: [],
      iceFlushed: false
    };
    peers.set(peerUid, peer);

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const key = 'ice_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      writeSignal(peerUid, {
        [`ice/${key}`]: {
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid,
          sdpMLineIndex: event.candidate.sdpMLineIndex,
          at: Math.round(serverNow())
        }
      });
    };

    pc.ontrack = (event) => {
      if (!peer.remoteStream) peer.remoteStream = new MediaStream();
      if (event.streams?.[0]) {
        // Сохраняем ссылку на исходный поток, чтобы видеоэлемент получил все дорожки.
        peer.remoteStream = event.streams[0];
      } else if (event.track && !peer.remoteStream.getTracks().includes(event.track)) {
        peer.remoteStream.addTrack(event.track);
      }
      if (peer.videoEl) {
        peer.videoEl.srcObject = peer.remoteStream;
        applySpeakerToVideo(peer.videoEl);
        peer.videoEl.play?.().catch(() => {});
      }
      renderParticipants(currentCall);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        console.warn('[voice-calls] peer connection failed:', peerUid);
      }
    };

    const audioTracks = local.stream.getAudioTracks();
    audioTracks.forEach((track) => {
      try { pc.addTrack(track, local.stream); } catch (e) {}
    });

    const isWater = isSelfWaterInCall(currentCall);
    const videoTrack = isWater ? null : (local.stream.getVideoTracks()[0] || null);
    if (videoTrack) {
      try {
        peer.videoSender = pc.addTrack(videoTrack, local.stream);
      } catch (e) {}
    } else if (local.callType !== 'audio' || isWater) {
      // Видео-трансивер создаём сразу (или для Воды с recvonly):
      // позже можно заменить дорожку без полной пересборки звонка.
      try {
        const transceiver = pc.addTransceiver('video', { direction: isWater ? 'recvonly' : 'sendrecv' });
        peer.videoSender = transceiver.sender;
      } catch (e) {}
    }

    return peer;
  }

  function closePeer(peerUid) {
    const peer = peers.get(peerUid);
    if (!peer) return;
    try {
      peer.pc.onicecandidate = null;
      peer.pc.ontrack = null;
      peer.pc.onconnectionstatechange = null;
      peer.pc.close();
    } catch (e) {}
    if (peer.videoEl) {
      try {
        peer.videoEl.pause();
        peer.videoEl.srcObject = null;
      } catch (e) {}
    }
    peers.delete(peerUid);
  }

  function syncPeers(call) {
    if (!call || call.status === 'ended' || !local.stream) return;
    const myUid = getMyUid();
    const accepted = Object.entries(call.participants || {})
      .filter(([uid, p]) => uid !== myUid && p && p.state === 'accepted');

    const activeIds = new Set(accepted.map(([uid]) => uid));
    Array.from(peers.keys()).forEach((uid) => {
      if (!activeIds.has(uid)) closePeer(uid);
    });

    accepted.forEach(([peerUid]) => {
      const peer = ensurePeer(peerUid);
      if (!peer) return;
      processSignals(call, peerUid, peer);
      maybeCreateOffer(peerUid, peer);
    });
  }

  function maybeCreateOffer(peerUid, peer) {
    if (peer.sentOffer || !local.stream) return;
    // Оффер создаёт участник с меньшим uid — детерминированно, без glare.
    if (getMyUid() > peerUid) return;
    peer.sentOffer = true;

    (async () => {
      try {
        const offer = await peer.pc.createOffer();
        await peer.pc.setLocalDescription(offer);
        await writeSignal(peerUid, {
          offer: {
            type: 'offer',
            sdp: peer.pc.localDescription?.sdp || '',
            at: Math.round(serverNow())
          }
        });
      } catch (e) {
        console.warn('[voice-calls] createOffer failed:', e);
        peer.sentOffer = false;
      }
    })();
  }

  function processSignals(call, peerUid, peer) {
    const myUid = getMyUid();
    const pair = pairKey(myUid, peerUid);
    const signal = call.signals?.[pair]?.[peerUid];
    if (!signal) return;

    if (signal.offer?.sdp) handleRemoteOffer(peerUid, peer, signal.offer);
    if (signal.answer?.sdp) handleRemoteAnswer(peer, signal.answer);
    if (signal.ice) handleRemoteIce(peer, signal.ice);
  }

  function handleRemoteOffer(peerUid, peer, offer) {
    const at = Number(offer.at) || 0;
    if (at && at <= peer.lastOfferAt) return;
    peer.lastOfferAt = at;

    (async () => {
      try {
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        flushPendingIce(peer);
        await writeSignal(peerUid, {
          answer: {
            type: 'answer',
            sdp: peer.pc.localDescription?.sdp || '',
            at: Math.round(serverNow())
          }
        });
      } catch (e) {
        console.warn('[voice-calls] handle offer failed:', e);
      }
    })();
  }

  function handleRemoteAnswer(peer, answer) {
    const at = Number(answer.at) || 0;
    if (at && at <= peer.lastAnswerAt) return;
    peer.lastAnswerAt = at;

    (async () => {
      try {
        if (peer.pc.signalingState !== 'have-local-offer') return;
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
        flushPendingIce(peer);
      } catch (e) {
        console.warn('[voice-calls] handle answer failed:', e);
      }
    })();
  }

  function handleRemoteIce(peer, iceMap) {
    Object.entries(iceMap || {}).forEach(([key, raw]) => {
      if (!raw || peer.seenIce.has(key)) return;
      peer.seenIce.add(key);
      if (!raw.candidate) return;
      const candidate = {
        candidate: raw.candidate,
        sdpMid: raw.sdpMid ?? null,
        sdpMLineIndex: raw.sdpMLineIndex ?? null
      };
      if (peer.pc.remoteDescription && peer.pc.remoteDescription.type) {
        peer.pc.addIceCandidate(candidate).catch(() => {});
      } else {
        peer.pendingIce.push(candidate);
      }
    });
  }

  function flushPendingIce(peer) {
    if (!peer.pc.remoteDescription || !peer.pc.remoteDescription.type) return;
    const pending = peer.pendingIce.splice(0);
    pending.forEach((candidate) => {
      peer.pc.addIceCandidate(candidate).catch(() => {});
    });
  }

  function writeSignal(peerUid, payload) {
    if (!callRef) return Promise.resolve();
    const myUid = getMyUid();
    if (!myUid || !peerUid) return Promise.resolve();
    const pair = pairKey(myUid, peerUid);
    return callRef.child(`signals/${pair}/${myUid}`)
      .update(payload)
      .catch((e) => console.warn('[voice-calls] signal write failed:', e));
  }

  // ---------------------------------------------------------
  // ТАЙМЕРЫ, СТАРТ И ЗАВЕРШЕНИЕ
  // ---------------------------------------------------------
  async function ensureCallStarted(call) {
    if (!callRef || !call) return;
    if (!Number(call.startedAt)) {
      const now = Math.round(serverNow());
      try {
        await callRef.child('startedAt').transaction((cur) => (cur == null ? now : cur));
      } catch (e) {
        console.warn('[voice-calls] startedAt transaction failed:', e);
      }
    }
    try {
      await callRef.update({ status: 'active' });
    } catch (e) {}
  }

  function tick() {
    updateCooldownUI();

    const call = currentCall;
    if (!call || call.status === 'ended') return;

    // Приглашённый, который так и не ответил, не должен держать рингтон
    // и входящее окно бесконечно (например, если инициатор закрыл вкладку).
    const myPartNow = getMyParticipant(call);
    const myUid = getMyUid();
    const createdAt = Number(call.createdAt) || 0;
    const ringTimeoutMs = getConfiguredRingTimeoutMs(currentRoom);

    if (!local.accepted) {
      if (myPartNow?.state === 'ringing' && !Number(call.startedAt) && !local.finishing && createdAt) {
        const elapsed = serverNow() - createdAt;
        const isVerificationTarget = call.isVerification && String(call.targetId) === String(myUid);
        if (isVerificationTarget && elapsed > ringTimeoutMs) {
          // Не ответил на проверочный звонок Воды — проигрыш.
          handleVerificationNoAnswer(call, 'target').catch(() => {});
        } else if (elapsed > ringTimeoutMs + 5000) {
          declineIncoming(true);
        }
      }
      return;
    }

    // Периодически пробуем возобновить воспроизведение удалённых видео,
    // если браузер заблокировал автоплей (iOS Safari / Android Chrome).
    const nowTick = serverNow();
    peers.forEach((peer) => {
      const videoEl = peer.videoEl;
      if (!videoEl || !videoEl.paused) return;
      if (nowTick - (peer.lastPlayTryAt || 0) < 2000) return;
      peer.lastPlayTryAt = nowTick;
      try {
        const p = videoEl.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (e) {}
    });

    const timerEl = document.getElementById('vc-call-timer');
    const kicker = document.getElementById('vc-call-kicker');
    const startedAt = Number(call.startedAt) || 0;
    const duration = getCallDurationSec(call);
    const isAudio = call.callType === 'audio';
    const isControl = Boolean(call.isControlCall);
    const activeKicker = isControl
      ? 'Последний контрольный звонок'
      : (isAudio ? 'Аудиозвонок' : 'Видеозвонок');

    if (startedAt > 0) {
      const left = Math.max(0, Math.ceil(duration - (serverNow() - startedAt) / 1000));
      if (timerEl) {
        timerEl.textContent = formatTimer(left);
        timerEl.classList.toggle('is-critical', left <= 10);
      }
      if (kicker) kicker.textContent = activeKicker;

      if (left <= 0 && !local.finishing) {
        finishCall('timeout');
      }
    } else if (timerEl) {
      timerEl.textContent = formatTimer(duration);
      timerEl.classList.remove('is-critical');
      if (kicker) {
        kicker.textContent = isControl
          ? 'Последний контрольный звонок — ожидание ответа…'
          : 'Ожидание ответа…';
      }
    }

    // Если никто не ответил — инициатор отменяет звонок.
    if (call.status === 'ringing' && !startedAt && call.initiatorId === myUid) {
      if (createdAt && serverNow() - createdAt > ringTimeoutMs && !local.finishing) {
        if (call.isVerification) {
          handleVerificationNoAnswer(call, 'initiator').catch(() => {});
        } else {
          finishCall('no_answer');
        }
      }
    }
  }

  // Проверочный видеозвонок Воды остался без ответа:
  // звонок сбрасывается, прячущемуся засчитывается проигрыш.
  async function handleVerificationNoAnswer(call, side) {
    if (!call || !call.isVerification || call.status === 'ended' || call.endedAt) return;
    const callId = call.callId || '';
    if (!callId || noAnswerHandled.has(callId)) return;
    if (side === 'target' && String(call.targetId) !== String(getMyUid())) return;
    noAnswerHandled.add(callId);

    const reason = call.isControlCall
      ? 'Не ответил на последний контрольный видеозвонок Воды.'
      : 'Не ответил на видеозвонок Воды.';
    await eliminatePlayerForVerification(call.targetId, reason);

    if (side === 'initiator') {
      finishCall('no_answer');
    } else {
      await declineIncoming(true);
    }
  }

  // Переводит игрока в статус выбывшего. Экран поражения покажет game.js
  // после обновления комнаты из Firebase.
  async function eliminatePlayerForVerification(targetUid, reason) {
    const room = currentRoom || window.AppState?.roomData;
    const code = registerRoomCode(room);
    if (!code || !targetUid) return false;

    const player = getRoomPlayers(room).find((p) => String(p.id) === String(targetUid));
    if (!player) return false;
    if (player.status === 'eliminated') return true;
    if (room?.mode === 'zombie' && player.role === 'zombie') return true;

    // В режиме «Зомби» пойманный/неответивший прячущийся становится зомби,
    // а не выбывает — иначе ломается логика режима.
    const patch = room?.mode === 'zombie'
      ? {
          role: 'zombie',
          status: 'alive',
          eliminatedReason: '',
          eliminatedAt: null,
          muted: false
        }
      : {
          status: 'eliminated',
          eliminatedReason: reason || 'Не прошёл проверку видеозвонком.',
          eliminatedAt: Math.round(serverNow())
        };

    try {
      if (typeof updatePlayerInDb === 'function') {
        await updatePlayerInDb(code, targetUid, patch);
      } else if (window.FirebaseModule?.updatePlayerInRoom) {
        await window.FirebaseModule.updatePlayerInRoom(code, targetUid, patch);
      } else if (typeof firebase !== 'undefined' && firebase.database) {
        await firebase.database().ref(`rooms/${code}/players/${targetUid}`).update(patch);
      }
      return true;
    } catch (e) {
      console.warn('[voice-calls] failed to eliminate player:', e);
      return false;
    }
  }

  async function finishCall(reason) {
    if (local.finishing) return;
    local.finishing = true;
    stopIncomingRingtone();

    const call = currentCall;
    const myUid = getMyUid();

    if (call && callRef && call.status !== 'ended' && call.participants?.[myUid]) {
      try {
        await callRef.update({
          status: 'ended',
          endedAt: Math.round(serverNow()),
          endedReason: reason || 'ended'
        });
      } catch (e) {
        console.warn('[voice-calls] failed to end call in DB:', e);
      }
    }

    cleanupSession();
    const isAudio = call?.callType === 'audio';
    if (reason === 'timeout') {
      safeToast(`⏱ ${getCallDurationSec(call)} секунд истекли — ${isAudio ? 'аудиозвонок' : 'видеозвонок'} завершён`);
    } else if (reason === 'ended_by_user') {
      safeToast(isAudio ? '📞 Аудиозвонок завершён' : '📹 Видеозвонок завершён');
    }
  }

  function leaveCall(reason, notify) {
    const call = currentCall;
    const myUid = getMyUid();
    const myPart = call?.participants?.[myUid];
    const hasSession = Boolean(local.callId || local.accepted || local.ringingFor || myPart);

    if (!hasSession) {
      hideIncoming();
      return;
    }

    if (call && callRef && call.status !== 'ended' && myPart && !local.finishing) {
      if (myPart.state === 'ringing') {
        // Отклоняем приглашение, чтобы инициатор не ждал 60 секунд.
        callRef.child(`participants/${myUid}`).update({
          state: 'declined',
          declinedAt: Math.round(serverNow())
        }).catch(() => {});
      } else {
        local.finishing = true;
        callRef.update({
          status: 'ended',
          endedAt: Math.round(serverNow()),
          endedReason: reason || 'left'
        }).catch(() => {});
      }
    }
    cleanupSession();
    if (notify) safeToast(call?.callType === 'audio' ? '📞 Аудиозвонок завершён' : '📹 Видеозвонок завершён');
  }

  // Полный выход из комнаты: завершаем звонок и снимаем подписку на calls/{code}.
  function detach() {
    try { leaveCall('room_exit', false); } catch (e) {}
    detachCallRef();
    currentRoom = null;
    lastSyncRoomCode = '';
    localCooldownUntil = 0;
    localSeekerCooldownUntil = 0;
    noAnswerHandled.clear();
    hideVerificationResult();
    const section = document.getElementById('vc-hider-section');
    if (section) section.classList.add('hidden');
  }

  // ---------------------------------------------------------
  // ОБРАБОТКА СНИМКА calls/{roomCode}
  // ---------------------------------------------------------
  function handleCallSnapshot(call) {
    const prevCall = currentCall;
    currentCall = call || null;

    if (!call || call.status === 'ended' || call.endedAt) {
      maybeShowVerificationResult(prevCall, call);
      if (local.callId && !local.starting) {
        const endedId = call?.callId || '';
        // Не трогаем локальную сессию, если это снимок прошлого звонка,
        // пока мы уже готовим новый.
        if (!endedId || endedId === local.callId) {
          cleanupSession();
          if (call?.status === 'ended' && endedId && endedId !== lastEndedNotifiedId) {
            lastEndedNotifiedId = endedId;
            if (call.endedReason === 'timeout') {
              safeToast('⏱ Время видеозвонка истекло');
            }
          }
        }
      }
      hideIncoming();
      if (!call) hideActiveCall();
      updateCooldownUI();
      if (currentRoom) {
        const me = currentMeRecord();
        if (me?.role === 'hider') renderTargets(currentRoom, me);
      }
      return;
    }

    const myUid = getMyUid();
    const myPart = call.participants?.[myUid];

    if (!myPart) {
      if (local.callId === call.callId) cleanupSession();
      hideIncoming();
      hideActiveCall();
      updateCooldownUI();
      return;
    }

    if (myPart.state === 'ringing') {
      showIncoming(call);
      updateCooldownUI();
      return;
    }

    if (myPart.state === 'declined') {
      hideIncoming();
      if (local.callId === call.callId) cleanupSession();
      updateCooldownUI();
      return;
    }

    if (myPart.state === 'accepted') {
      hideIncoming();
      if (local.callId !== call.callId) {
        if (local.callId) cleanupSession();
        local.callId = call.callId;
        local.finishing = false;
        local.isAdminCall = Boolean(call.isAdminCall);
      }
      local.callType = call.callType === 'audio' ? 'audio' : 'video';
      local.accepted = true;

      const apply = async () => {
        try {
          await ensureLocalMedia(call.callId, call.callType, isSelfWaterInCall(call));
        } catch (e) {
          console.warn('[voice-calls] microphone unavailable:', e);
          safeToast('Нет доступа к микрофону — звонок отменён', 'error');
          await declineIncoming(true);
          return;
        }
        if (currentCall?.callId !== call.callId || currentCall?.status === 'ended') return;

        // Синхронизируем состояние медиа с текущим участником.
        // Пишем только при реальном изменении, чтобы не зациклить снапшоты.
        const currentPart = currentCall?.participants?.[myUid] || {};
        const mediaChanged = Boolean(currentPart.micMuted) !== Boolean(local.micMuted)
          || Boolean(currentPart.videoMuted) !== Boolean(local.videoMuted)
          || Boolean(currentPart.hasVideo) !== Boolean(local.hasVideo);
        if (callRef && mediaChanged) {
          callRef.child(`participants/${myUid}`).update({
            micMuted: Boolean(local.micMuted),
            videoMuted: Boolean(local.videoMuted),
            hasVideo: Boolean(local.hasVideo)
          }).catch(() => {});
        }

        showActiveCall(currentCall);
        renderParticipants(currentCall);
        syncPeers(currentCall);

        // Первый ПРИНЯВШИЙ (не инициатор) запускает единый таймер звонка.
        const acceptedOthers = Object.entries(currentCall.participants || {})
          .some(([uid, p]) => uid !== currentCall.initiatorId && p.state === 'accepted');
        if (acceptedOthers && !Number(currentCall.startedAt)) {
          ensureCallStarted(currentCall);
        }
      };
      apply();

      // Если инициатор и все приглашённые отклонились — завершаем.
      if (call.initiatorId === myUid && !Number(call.startedAt)) {
        const entries = Object.entries(call.participants || {});
        const anyRinging = entries.some(([uid, p]) => uid !== myUid && p.state === 'ringing');
        const acceptedOthers = entries.some(([uid, p]) => uid !== myUid && p.state === 'accepted');
        if (!anyRinging && !acceptedOthers) {
          finishCall('declined');
        }
      }

      // Обновляем сетку при изменении micMuted/videoMuted у участников.
      renderParticipants(call);
      updateCooldownUI();
    }
  }

  // ---------------------------------------------------------
  // ОЧИСТКА
  // ---------------------------------------------------------
  function cleanupSession() {
    local.cleaning = true;
    Array.from(peers.keys()).forEach(closePeer);
    peers.clear();

    if (local.stream) stopStream(local.stream);
    local.stream = null;
    local.mediaPromise = null;
    local.callId = null;
    local.callType = 'video';
    local.facingMode = 'environment';
    local.micMuted = false;
    local.videoMuted = false;
    local.hasVideo = false;
    local.cameraBusy = false;
    local.isAdminCall = false;
    local.starting = false;
    local.accepted = false;
    local.finishing = false;
    local.ringingFor = null;

    const participantsEl = document.getElementById('vc-participants');
    if (participantsEl) {
      participantsEl.dataset.signature = '';
      participantsEl.innerHTML = '';
    }

    hideIncoming();
    hideActiveCall();
    updateCallControls(currentCall);
    updateTargetButtons();
    local.cleaning = false;
  }

  window.VoiceCallModule = {
    init,
    sync,
    startCall,
    startCallTo,
    acceptIncoming,
    declineIncoming,
    leaveCall,
    detach,
    finishCall,
    toggleCamera,
    switchCamera,
    stopRingtone: stopIncomingRingtone,
    resumePlayback,
    cleanupSession
  };
})();
