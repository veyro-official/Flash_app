/* =========================================================
   admin.js — Панель администратора (доступ только для niko_admin2233)
   ========================================================= */

let adminEventsBound = false;
let adminChatCurrentTab = 'global';

// === БАЛАНС ===
const adminBalanceUnsubs = new Map();
let adminFriendsCache = null;
let adminFriendsCacheAt = 0;
let adminBalanceRenderedUids = '';
let adminBalanceRenderedHtml = '';
let adminBalanceRenderToken = 0;

// Защита от «вечной загрузки»: если Firebase не отвечает, не ждём бесконечно.
function adminWithTimeout(promise, ms, fallback) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms))
  ]);
}

function resolveRoomCode() {
  const fromState = window.AppState?.roomCode || window.AppState?.roomData?.code;
  if (fromState) {
    window.roomCode = fromState;
    return String(fromState).trim().toUpperCase();
  }
  if (window.roomCode) {
    return String(window.roomCode).trim().toUpperCase();
  }
  try {
    const saved = localStorage.getItem('fp_hide_seek_active_room_v1');
    if (saved) {
      window.roomCode = saved;
      if (window.AppState) window.AppState.roomCode = saved;
      return String(saved).trim().toUpperCase();
    }
  } catch {}
  return '';
}

function getRoomRef(roomCode) {
  const code = roomCode || resolveRoomCode();
  if (!code) return null;
  if (typeof firebase !== 'undefined' && firebase.database) {
    return firebase.database().ref(`rooms/${code}`);
  }
  return null;
}

function getServerTs() {
  if (window.FirebaseModule && typeof window.FirebaseModule.serverTimestamp === 'function') {
    return window.FirebaseModule.serverTimestamp();
  }
  if (typeof firebase !== 'undefined' && firebase.database && firebase.database.ServerValue) {
    return firebase.database.ServerValue.TIMESTAMP;
  }
  return Date.now();
}

// Серверное время в мс (для меток, которые сравниваются с серверными таймерами).
function adminServerNow() {
  if (window.FirebaseModule && typeof window.FirebaseModule.serverNow === 'function') {
    return window.FirebaseModule.serverNow();
  }
  return Date.now();
}

function getSignalDurationSec(room) {
  const inputVal = Number(document.getElementById('admin-signal-duration-sec')?.value);
  if (inputVal > 0) return inputVal;
  const roomVal = Number(room?.settings?.signalDurationSeconds);
  if (roomVal > 0) return roomVal;
  return 5;
}

const ADMIN_SETTINGS_FIELDS = [
  ['admin-alert-min', 'alertAfterMinutes'],
  ['admin-call-delay-min', 'callDelayAfterAlertMinutes'],
  ['admin-call-timeout-sec', 'callTimeoutSeconds'],
  ['admin-audio-call-duration-sec', 'audioCallDurationSeconds'],
  ['admin-video-call-duration-sec', 'videoCallDurationSeconds'],
  ['admin-seeker-call-duration-sec', 'seekerCallDurationSeconds'],
  ['admin-total-min', 'totalGameMinutes'],
  ['admin-signal-duration-sec', 'signalDurationSeconds'],
  ['admin-hide-duration-sec', 'hideDurationSeconds'],
  ['admin-water-call-interval-sec', 'waterCallIntervalSeconds']
];

function applyAdminSettingsToInputs(settings) {
  if (!settings) return;
  ADMIN_SETTINGS_FIELDS.forEach(([id, key]) => {
    const input = document.getElementById(id);
    if (input && document.activeElement !== input) {
      input.value = settings[key];
    }
  });
}

// Старые комнаты могли быть созданы до появления настройки длительности
// видеозвонка. Для них подставляем актуальное значение из global_settings.
async function fillCallDurationFromGlobal(input, key = 'videoCallDurationSeconds') {
  if (!input || !window.FirebaseModule || typeof window.FirebaseModule.getGlobalSettings !== 'function') return;
  try {
    const globalSettings = await window.FirebaseModule.getGlobalSettings();
    const value = Number(globalSettings?.[key]);
    if (Number.isFinite(value) && value > 0 && document.activeElement !== input) {
      input.value = value;
    }
  } catch (e) {
    console.warn('[admin settings] failed to load global call duration:', e);
  }
}

async function loadGlobalSettingsIntoPanel() {
  ensureAdminHideDurationInput();
  ensureAdminWaterCallIntervalInput();
  if (!window.FirebaseModule || typeof window.FirebaseModule.getGlobalSettings !== 'function') return;
  try {
    const settings = await window.FirebaseModule.getGlobalSettings();
    applyAdminSettingsToInputs(settings);
  } catch (e) {
    console.warn('[admin settings] failed to load global settings:', e);
  }
}

function writeRoomPatch(roomCode, patch) {
  const code = resolveRoomCode() || roomCode;
  if (!code) return Promise.resolve();
  window.roomCode = code;
  if (window.AppState) {
    window.AppState.roomCode = code;
    if (window.AppState.roomData) {
      window.AppState.roomData = { ...window.AppState.roomData, ...patch, code };
    }
  }
  const ref = getRoomRef(code);
  if (ref) {
    return ref.update(patch).catch(() => {});
  }
  if (window.FirebaseModule && typeof window.FirebaseModule.updateRoomFields === 'function') {
    return window.FirebaseModule.updateRoomFields(code, patch).catch(() => {});
  }
  return Promise.resolve();
}

function writePlayerPatch(roomCode, playerId, patch) {
  const code = resolveRoomCode() || roomCode;
  if (!code || !playerId) return Promise.resolve();
  if (
    window.AppState &&
    window.AppState.roomData &&
    window.AppState.roomData.players &&
    window.AppState.roomData.players[playerId]
  ) {
    window.AppState.roomData.players[playerId] = {
      ...window.AppState.roomData.players[playerId],
      ...patch
    };
  }
  if (typeof firebase !== 'undefined' && firebase.database) {
    return firebase.database().ref(`rooms/${code}/players/${playerId}`).update(patch).catch(() => {});
  }
  if (window.FirebaseModule && typeof window.FirebaseModule.updatePlayerInRoom === 'function') {
    return window.FirebaseModule.updatePlayerInRoom(code, playerId, patch).catch(() => {});
  }
  return Promise.resolve();
}

function deletePlayerFromDb(roomCode, playerId) {
  const code = resolveRoomCode() || roomCode;
  if (!code || !playerId) return Promise.resolve();
  if (
    window.AppState &&
    window.AppState.roomData &&
    window.AppState.roomData.players &&
    window.AppState.roomData.players[playerId]
  ) {
    delete window.AppState.roomData.players[playerId];
  }
  if (typeof firebase !== 'undefined' && firebase.database) {
    return firebase.database().ref(`rooms/${code}/players/${playerId}`).remove().catch(() => {});
  }
  if (window.FirebaseModule && typeof window.FirebaseModule.removePlayerFromRoom === 'function') {
    return window.FirebaseModule.removePlayerFromRoom(code, playerId).catch(() => {});
  }
  return Promise.resolve();
}

function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function renderAdminPanel(room) {
  bindEvents();
  syncAdminDevicesButton();

  const container = document.getElementById('admin-players-container');
  if (!container) return;

  const activeRoom = room || window.AppState?.roomData;
  const code = activeRoom?.code || resolveRoomCode();
  if (code) {
    window.roomCode = code;
    if (window.AppState) window.AppState.roomCode = code;
  }

  if (!activeRoom && !code) {
    container.innerHTML = '<p class="hint">Вы не подключены к комнате. Создайте или войдите в комнату, чтобы управлять игроками.</p>';
    loadGlobalSettingsIntoPanel();
    // Баланс должен загружаться и с главного экрана (вне комнаты).
    renderAdminBalanceSection(activeRoom || null);
    renderAdminActiveCalls(null);
    return;
  }

  const settings = activeRoom?.settings || {};

  const alertInput = document.getElementById('admin-alert-min');
  const delayInput = document.getElementById('admin-call-delay-min');
  const timeoutInput = document.getElementById('admin-call-timeout-sec');
  const audioDurationInput = document.getElementById('admin-audio-call-duration-sec');
  const videoDurationInput = document.getElementById('admin-video-call-duration-sec');
  const seekerDurationInput = document.getElementById('admin-seeker-call-duration-sec');
  const totalInput = document.getElementById('admin-total-min');
  const durationInput = document.getElementById('admin-signal-duration-sec');

  if (alertInput && document.activeElement !== alertInput) {
    alertInput.value = settings.alertAfterMinutes ?? 15;
  }
  if (delayInput && document.activeElement !== delayInput) {
    delayInput.value = settings.callDelayAfterAlertMinutes ?? 5;
  }
  if (timeoutInput && document.activeElement !== timeoutInput) {
    timeoutInput.value = settings.callTimeoutSeconds ?? 60;
  }
  if (audioDurationInput && document.activeElement !== audioDurationInput) {
    const roomDuration = Number(settings.audioCallDurationSeconds);
    if (Number.isFinite(roomDuration) && roomDuration > 0) {
      audioDurationInput.value = roomDuration;
    } else {
      audioDurationInput.value = 60;
      fillCallDurationFromGlobal(audioDurationInput, 'audioCallDurationSeconds');
    }
  }
  if (videoDurationInput && document.activeElement !== videoDurationInput) {
    const roomDuration = Number(settings.videoCallDurationSeconds);
    if (Number.isFinite(roomDuration) && roomDuration > 0) {
      videoDurationInput.value = roomDuration;
    } else {
      videoDurationInput.value = 60;
      fillCallDurationFromGlobal(videoDurationInput);
    }
  }
  if (seekerDurationInput && document.activeElement !== seekerDurationInput) {
    const roomDuration = Number(settings.seekerCallDurationSeconds);
    if (Number.isFinite(roomDuration) && roomDuration > 0) {
      seekerDurationInput.value = roomDuration;
    } else {
      seekerDurationInput.value = 5;
      fillCallDurationFromGlobal(seekerDurationInput, 'seekerCallDurationSeconds');
    }
  }
  if (totalInput && document.activeElement !== totalInput) {
    totalInput.value = settings.totalGameMinutes ?? 45;
  }
  if (durationInput && document.activeElement !== durationInput) {
    durationInput.value = settings.signalDurationSeconds ?? 5;
  }

  ensureAdminHideDurationInput();
  ensureAdminWaterCallIntervalInput();

  const hideInput = document.getElementById('admin-hide-duration-sec');
  if (hideInput && document.activeElement !== hideInput) {
    hideInput.value = settings.hideDurationSeconds ?? 90;
  }

  const waterIntervalInput = document.getElementById('admin-water-call-interval-sec');
  if (waterIntervalInput && document.activeElement !== waterIntervalInput) {
    const roomInterval = Number(settings.waterCallIntervalSeconds);
    waterIntervalInput.value = Number.isFinite(roomInterval) && roomInterval > 0 ? roomInterval : 300;
  }

  const players = Object.entries(activeRoom?.players || {}).map(([id, p]) => ({
    ...p,
    id: p?.id || id
  }));

  container.innerHTML = '';

  if (players.length === 0) {
    container.innerHTML = '<p class="hint">В комнате пока нет игроков.</p>';
  } else {
    players.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'admin-player-row';

      const isSeeker = p.role === 'seeker';
      const muted = Boolean(p.muted);
      const isSelf = p.id === window.AppState?.user?.id;
      const isTargetAdmin = Boolean(p.isAdmin);
      const muteBtnHtml = isSeeker
        ? `<button type="button" class="btn ${muted ? 'btn-success' : 'btn-warning'} btn-sm admin-btn-mute" title="${muted ? 'Размьютить' : 'Заглушить'}">${muted ? '🔊 Размьютить' : '🔇 Заглушить'}</button>`
        : '';

      row.innerHTML = `
        <div class="admin-player-info">
          <strong>${escapeHtml(p.nick || p.id)}</strong>
          <span class="hint">${p.role || 'hider'} • ${p.status || 'alive'} ${p.telegram ? '• ' + escapeHtml(p.telegram) : ''} ${muted ? '• 🔇 мут' : ''} ${isTargetAdmin ? '• 🛡️ админ' : ''}</span>
        </div>
        <div class="admin-player-controls">
          <select class="select-input admin-role-select" aria-label="Роль игрока ${escapeHtml(p.nick || p.id)}">
            <option value="hider" ${p.role === 'hider' ? 'selected' : ''}>Прячущийся</option>
            <option value="seeker" ${p.role === 'seeker' ? 'selected' : ''}>Вода</option>
            <option value="zombie" ${p.role === 'zombie' ? 'selected' : ''}>Зомби</option>
          </select>
          ${muteBtnHtml}
          <button type="button" class="btn btn-warning btn-sm admin-btn-alert" title="Сигнал игроку">🔊</button>
          <button type="button" class="btn btn-secondary btn-sm admin-btn-call-audio" title="Встроенный аудиозвонок" ${isSelf ? 'disabled' : ''}>📞 Аудиозвонок</button>
          <button type="button" class="btn btn-secondary btn-sm admin-btn-call-video" title="Встроенный видеозвонок" ${isSelf ? 'disabled' : ''}>📹 Видеозвонок</button>
          <button type="button" class="btn btn-success btn-sm admin-btn-found" title="Отметить найденным">✅ Найден</button>
          <button type="button" class="btn btn-danger btn-sm admin-btn-kick" title="Кикнуть">Кик</button>
        </div>
      `;

      const roleSelect = row.querySelector('.admin-role-select');
      if (roleSelect) {
        roleSelect.addEventListener('change', async () => {
          const targetCode = resolveRoomCode();
          if (!targetCode) {
            window.showToast('Нет активной комнаты');
            return;
          }
          const newRole = roleSelect.value;
          const patch = {
            role: newRole,
            status: 'alive',
            eliminatedReason: ''
          };
          if (newRole !== 'seeker') {
            patch.muted = false;
          }
          await writePlayerPatch(targetCode, p.id, patch);
          if (window.AppState?.roomData?.status === 'playing' && window.GameModule?.syncGameState) {
            window.GameModule.syncGameState(window.AppState.roomData);
          }
          window.showToast(`Роль игрока ${p.nick || p.id} изменена на ${newRole}`);
        });
      }

      const muteBtn = row.querySelector('.admin-btn-mute');
      if (muteBtn) {
        muteBtn.addEventListener('click', async () => {
          const targetCode = resolveRoomCode();
          if (!targetCode) {
            window.showToast('Нет активной комнаты');
            return;
          }
          const newMuted = !muted;
          await writePlayerPatch(targetCode, p.id, { muted: newMuted });
          window.showToast(newMuted
            ? `🔇 ${p.nick || p.id} замьючен до конца раунда`
            : `🔊 ${p.nick || p.id} размьючен`);
          if (window.AppState?.roomData && window.AdminModule) {
            window.AdminModule.renderAdminPanel(window.AppState.roomData);
          }
        });
      }

      const alertBtn = row.querySelector('.admin-btn-alert');
      if (alertBtn) {
        alertBtn.addEventListener('click', async () => {
          const targetCode = resolveRoomCode();
          if (!targetCode) {
            window.showToast('Нет активной комнаты');
            return;
          }
          const dur = getSignalDurationSec(window.AppState?.roomData || activeRoom);
          await writePlayerPatch(targetCode, p.id, {
            personalAlertAt: getServerTs(),
            alertFlag: Math.round(adminServerNow()),
            alertDurationSec: dur
          });
          window.showToast(`🔊 Сигнал отправлен ${p.nick || p.id}`);
        });
      }

      const startAdminCall = async (callType, btn) => {
        const targetCode = resolveRoomCode();
        if (!targetCode) {
          window.showToast('Нет активной комнаты');
          return;
        }
        if (p.id === window.AppState?.user?.id) {
          window.showToast('Нельзя позвонить самому себе');
          return;
        }
        if (!window.VoiceCallModule || typeof window.VoiceCallModule.startCall !== 'function') {
          window.showToast('Встроенный звонок недоступен', 'error');
          return;
        }
        const currentRoom = { ...(window.AppState?.roomData || activeRoom || {}), code: targetCode };
        if (btn) btn.disabled = true;
        try {
          const started = await window.VoiceCallModule.startCall(p.id, {
            asAdmin: true,
            callType,
            allowAdd: p.role !== 'seeker'
          });
          if (started) {
            window.showToast(callType === 'audio'
              ? `📞 Аудиозвонок для ${p.nick || p.id}`
              : `📹 Видеозвонок для ${p.nick || p.id}`);
          }
        } catch (e) {
          console.error('[admin call] error:', e);
          window.showToast('Не удалось запустить звонок', 'error');
        } finally {
          if (btn) btn.disabled = false;
        }
        void currentRoom;
      };

      const audioCallBtn = row.querySelector('.admin-btn-call-audio');
      if (audioCallBtn) {
        audioCallBtn.addEventListener('click', () => startAdminCall('audio', audioCallBtn));
      }

      const videoCallBtn = row.querySelector('.admin-btn-call-video');
      if (videoCallBtn) {
        videoCallBtn.addEventListener('click', () => startAdminCall('video', videoCallBtn));
      }

      const foundBtn = row.querySelector('.admin-btn-found');
      if (foundBtn) {
        foundBtn.addEventListener('click', async () => {
          const targetCode = resolveRoomCode();
          if (!targetCode) {
            window.showToast('Нет активной комнаты');
            return;
          }
          const currentRoom = window.AppState?.roomData || activeRoom || {};
          if (currentRoom.mode === 'zombie') {
            await writePlayerPatch(targetCode, p.id, {
              role: 'zombie',
              status: 'alive',
              eliminatedReason: '',
              eliminatedAt: null,
              muted: false
            });
          } else {
            await writePlayerPatch(targetCode, p.id, {
              status: 'eliminated',
              eliminatedReason: 'Отмечен найденным администратором.'
            });
          }
          window.showToast(`✅ ${p.nick || p.id} отмечен найденным`);
        });
      }

      const kickBtn = row.querySelector('.admin-btn-kick');
      if (kickBtn) {
        kickBtn.addEventListener('click', async () => {
          const targetCode = resolveRoomCode();
          if (!targetCode) {
            window.showToast('Нет активной комнаты');
            return;
          }
          if (p.id === window.AppState?.user?.id) {
            window.showToast('Нельзя кикнуть самого себя');
            return;
          }
          await deletePlayerFromDb(targetCode, p.id);
          window.showToast(`${p.nick || p.id} удалён из комнаты`);
        });
      }

      container.appendChild(row);
    });
  }

  ensureAdminChatUI(activeRoom);
  renderAdminChatMessages(adminChatCurrentTab);

  // БАЛАНС
  renderAdminBalanceSection(activeRoom);

  // АКТИВНЫЕ ЗВОНКИ (реальное время из calls/{roomCode})
  subscribeAdminActiveCalls();
}

// === Настройка времени пряток в админ-панели ===
function ensureAdminHideDurationInput() {
  if (document.getElementById('admin-hide-duration-sec')) return;
  const durationInput = document.getElementById('admin-signal-duration-sec');
  if (!durationInput) return;
  const wrapper = durationInput.closest('.form-group') || durationInput.parentElement;
  if (!wrapper || !wrapper.parentElement) return;

  const newGroup = document.createElement('div');
  newGroup.className = 'form-group';
  newGroup.innerHTML = `
    <label for="admin-hide-duration-sec">Время на прятки (сек)</label>
    <input type="number" id="admin-hide-duration-sec" class="input" min="10" max="300" step="5" value="90" style="width:100%;padding:8px;border:1px solid #ccc;border-radius:8px;" />
    <small class="hint">Сколько секунд прячущиеся прячутся перед стартом. Синхронизируется со всеми игроками.</small>
  `;
  wrapper.parentElement.insertBefore(newGroup, wrapper.nextSibling);
}

// === Настройка интервала видеозвонков Воды в админ-панели ===
function ensureAdminWaterCallIntervalInput() {
  if (document.getElementById('admin-water-call-interval-sec')) return;
  const hideInput = document.getElementById('admin-hide-duration-sec');
  const anchor = hideInput || document.getElementById('admin-signal-duration-sec');
  if (!anchor) return;
  const wrapper = anchor.closest('.form-group') || anchor.parentElement;
  if (!wrapper || !wrapper.parentElement) return;

  const newGroup = document.createElement('div');
  newGroup.className = 'form-group';
  newGroup.innerHTML = `
    <label for="admin-water-call-interval-sec">Интервал видеозвонков Воды (сек)</label>
    <input type="number" id="admin-water-call-interval-sec" class="input" min="10" max="3600" step="10" value="300" style="width:100%;padding:8px;border:1px solid #ccc;border-radius:8px;" />
    <small class="hint">Через сколько секунд после старта игры открывается видеозвонок Воды и кулдаун между её звонками. По умолчанию 300 сек (5 минут).</small>
  `;
  wrapper.parentElement.insertBefore(newGroup, wrapper.nextSibling);
}

// === АДМИН-ЧАТЫ ===
function ensureAdminChatUI(activeRoom) {
  const adminScreen = document.getElementById('screen-admin');
  if (!adminScreen) return;
  if (document.getElementById('admin-chat-section')) return;

  const section = document.createElement('div');
  section.id = 'admin-chat-section';
  section.className = 'card';
  section.style.cssText = 'margin-top:16px;color:#000;';
  section.innerHTML = `
    <h3 style="margin-bottom:12px;color:#000;">💬 Чаты</h3>
    <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;">
      <button id="btn-admin-chat-global" class="btn btn-primary btn-sm">Общий чат</button>
      <button id="btn-admin-chat-private" class="btn btn-secondary btn-sm">Личный (прячущиеся)</button>
    </div>
    <div id="admin-chat-messages" style="max-height:280px;overflow-y:auto;-webkit-overflow-scrolling:touch;border:1px solid rgba(0,0,0,0.12);border-radius:8px;padding:8px;margin-bottom:10px;min-height:120px;font-size:14px;color:#000;background:#fff;"></div>
    <div style="display:flex;gap:8px;">
      <input id="admin-chat-input" type="text" placeholder="Сообщение от админа..." maxlength="300" style="flex:1;padding:8px;border:1px solid rgba(0,0,0,0.2);border-radius:8px;outline:none;color:#000;background:#fff;" />
      <button id="btn-admin-chat-send" class="btn btn-primary btn-sm">Отправить</button>
    </div>
  `;

  const leaveBtn = document.getElementById('btn-admin-back-to-game');
  if (leaveBtn && leaveBtn.parentElement === adminScreen) {
    adminScreen.insertBefore(section, leaveBtn);
  } else {
    adminScreen.appendChild(section);
  }

  document.getElementById('btn-admin-chat-global').addEventListener('click', () => {
    adminChatCurrentTab = 'global';
    updateAdminChatTabStyles();
    renderAdminChatMessages('global');
  });
  document.getElementById('btn-admin-chat-private').addEventListener('click', () => {
    adminChatCurrentTab = 'private';
    updateAdminChatTabStyles();
    renderAdminChatMessages('private');
  });
  document.getElementById('btn-admin-chat-send').addEventListener('click', handleAdminSendChat);
  document.getElementById('admin-chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleAdminSendChat();
  });

  updateAdminChatTabStyles();
  void activeRoom;
}

function updateAdminChatTabStyles() {
  const g = document.getElementById('btn-admin-chat-global');
  const p = document.getElementById('btn-admin-chat-private');
  if (g) g.className = adminChatCurrentTab === 'global' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
  if (p) p.className = adminChatCurrentTab === 'private' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
}

function renderAdminChatMessages(channel) {
  const container = document.getElementById('admin-chat-messages');
  if (!container) return;
  const messages = Object.entries(window.AppState?.roomData?.chats?.[channel] || {})
    .map(([key, val]) => ({ ...val, _key: key }))
    .sort((a, b) => {
      const ta = Number(a.timestamp || a.at) || 0;
      const tb = Number(b.timestamp || b.at) || 0;
      if (ta !== tb) return ta - tb;
      return String(a._key).localeCompare(String(b._key));
    });

  if (!messages.length) {
    container.innerHTML = '<p class="hint" style="color:#333;opacity:0.7;text-align:center;padding:16px;">Нет сообщений</p>';
    return;
  }

  container.innerHTML = messages.map((m) => {
    const msgTs = Number(m.timestamp || m.at) || 0;
    const time = msgTs ? new Date(msgTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    return `
      <div style="margin-bottom:8px;padding:6px 8px;background:rgba(0,0,0,0.04);border-radius:6px;color:#000;">
        <div style="font-size:12px;color:#333;margin-bottom:2px;">
          <strong style="color:${m.isAdmin ? '#f39c12' : '#ff6a00'};">${escapeHtml(m.senderNick || '?')}${m.isAdmin ? ' 🛡️' : ''}</strong>
          <span style="margin-left:8px;font-size:11px;">${time}</span>
        </div>
        <div style="font-size:14px;color:#000;word-wrap:break-word;">${escapeHtml(m.text || '')}</div>
      </div>
    `;
  }).join('');
  container.scrollTop = container.scrollHeight;
}

async function handleAdminSendChat() {
  const input = document.getElementById('admin-chat-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const code = resolveRoomCode();
  const user = window.AppState?.user;
  if (!code || !user) return;

  const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const msg = {
    id: msgId,
    senderId: user.id,
    senderNick: user.nick || 'Админ',
    isAdmin: true,
    text: text.slice(0, 300),
    timestamp: getServerTs(),
    at: getServerTs()
  };

  input.value = '';
  await writeRoomPatch(code, { [`chats/${adminChatCurrentTab}/${msgId}`]: msg });
}

// =========================================================
// БАЛАНС (админ)
// =========================================================

async function getAdminFriends() {
  const adminUid = window.AppState?.user?.id;
  if (!adminUid) return {};
  if (adminFriendsCache && Date.now() - adminFriendsCacheAt < 30000) {
    return adminFriendsCache;
  }
  if (typeof firebase === 'undefined' || !firebase.database) return {};
  try {
    const snap = await firebase.database().ref(`users/${adminUid}/friends`).once('value');
    adminFriendsCache = snap.val() || {};
    adminFriendsCacheAt = Date.now();
    return adminFriendsCache;
  } catch (e) {
    console.warn('[admin balance] failed to load friends:', e);
    return {};
  }
}

async function renderAdminBalanceSection(room) {
  const container = document.getElementById('admin-balance-list');
  if (!container) return;
  const adminUid = window.AppState?.user?.id;
  if (!adminUid) {
    adminBalanceRenderedUids = '';
    adminBalanceRenderedHtml = '';
    container.innerHTML = '<p class="hint">Войдите как админ.</p>';
    return;
  }

  const token = ++adminBalanceRenderToken;
  // «Загрузка...» показываем только при первой загрузке,
  // чтобы повторный рендер не затирал уже готовый список.
  if (!adminBalanceRenderedUids && !container.childElementCount) {
    container.innerHTML = '<p class="hint">Загрузка...</p>';
  }

  let friends = {};
  try {
    // Даже если Firebase молчит или запрос завис — через 8 секунд
    // показываем список из комнаты, а не вечную «Загрузку...».
    friends = (await adminWithTimeout(getAdminFriends(), 8000, {})) || {};
  } catch (e) {
    console.warn('[admin balance] friends load failed:', e);
    friends = {};
  }

  if (token !== adminBalanceRenderToken) return;

  const usersMap = new Map();
  Object.entries(friends).forEach(([uid, f]) => {
    usersMap.set(uid, { uid, nick: (f && f.nick) || uid, source: 'friend' });
  });

  Object.entries(room?.players || {}).forEach(([key, p]) => {
    const uid = p?.id || key;
    if (!uid || uid === adminUid) return;
    if (!usersMap.has(uid)) {
      usersMap.set(uid, { uid, nick: p?.nick || uid, source: 'room' });
    } else {
      usersMap.get(uid).source = 'friend+room';
    }
  });

  const currentUids = new Set(usersMap.keys());

  // Отписываемся от пользователей, которых больше нет в списке.
  for (const [uid, unsub] of adminBalanceUnsubs.entries()) {
    if (!currentUids.has(uid)) {
      try { unsub(); } catch (e) {}
      adminBalanceUnsubs.delete(uid);
    }
  }

  // Подписываемся на баланс оставшихся (в try/catch, чтобы одна ошибка
  // не оставила весь блок в состоянии загрузки).
  if (typeof window.FirebaseModule?.subscribeToUserBalance === 'function') {
    for (const uid of currentUids) {
      if (adminBalanceUnsubs.has(uid)) continue;
      try {
        const unsub = window.FirebaseModule.subscribeToUserBalance(uid, (bal) => {
          if (!window.AppState.roomBalances) window.AppState.roomBalances = {};
          window.AppState.roomBalances[uid] = bal;
          const el = document.getElementById(`admin-bal-${uid}`);
          if (el) el.textContent = `${bal} BYN`;
        });
        adminBalanceUnsubs.set(uid, unsub);
      } catch (e) {
        console.warn('[admin balance] subscribe failed:', uid, e);
      }
    }
  }

  if (usersMap.size === 0) {
    adminBalanceRenderedUids = '';
    adminBalanceRenderedHtml = '';
    container.innerHTML = '<p class="hint">Нет друзей и игроков в комнате для управления балансом.</p>';
    return;
  }

  const signature = Array.from(currentUids).sort().join(',');
  if (adminBalanceRenderedUids === signature) {
    // Тот же состав: не пересобираем DOM (не стираем введённые суммы),
    // но если предыдущий рендер не удался — восстанавливаем готовый HTML.
    if (!container.childElementCount || /Загрузка/.test(container.textContent || '')) {
      if (adminBalanceRenderedHtml) {
        container.innerHTML = adminBalanceRenderedHtml;
        container.querySelectorAll('.admin-bal-add').forEach((btn) => {
          btn.onclick = () => handleBalanceChange(btn, 'add');
        });
        container.querySelectorAll('.admin-bal-sub').forEach((btn) => {
          btn.onclick = () => handleBalanceChange(btn, 'subtract');
        });
      }
    }
    return;
  }

  const html = Array.from(usersMap.values()).map((u) => {
    const bal = window.AppState.roomBalances?.[u.uid];
    const balText = bal !== undefined ? `${bal} BYN` : '…';
    const sourceLabel = u.source === 'room' ? 'в комнате'
      : u.source === 'friend+room' ? 'друг • в комнате'
      : 'друг';
    return `
      <div class="admin-balance-row" data-uid="${escapeHtml(u.uid)}" style="padding:10px;margin-bottom:8px;background:rgba(255,255,255,0.04);border-radius:8px;border:1px solid rgba(255,255,255,0.08);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;">
          <div style="min-width:0;">
            <strong>${escapeHtml(u.nick)}</strong>
            <span style="font-size:11px;opacity:0.6;margin-left:6px;">${sourceLabel}</span>
          </div>
          <span style="font-weight:800;color:#eab308;" id="admin-bal-${escapeHtml(u.uid)}">${balText}</span>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
          <input type="number" class="admin-bal-amount" min="1" step="1" placeholder="Сумма BYN" style="padding:6px;border-radius:6px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);color:#fff;" />
          <input type="text" class="admin-bal-reason" placeholder="Причина" maxlength="100" style="padding:6px;border-radius:6px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);color:#fff;" />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
          <button type="button" class="btn btn-success btn-sm admin-bal-add" data-uid="${escapeHtml(u.uid)}" data-nick="${escapeHtml(u.nick)}">Добавить</button>
          <button type="button" class="btn btn-danger btn-sm admin-bal-sub" data-uid="${escapeHtml(u.uid)}" data-nick="${escapeHtml(u.nick)}">Отнять</button>
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = html;
  adminBalanceRenderedHtml = html;
  adminBalanceRenderedUids = signature;

  container.querySelectorAll('.admin-bal-add').forEach((btn) => {
    btn.onclick = () => handleBalanceChange(btn, 'add');
  });
  container.querySelectorAll('.admin-bal-sub').forEach((btn) => {
    btn.onclick = () => handleBalanceChange(btn, 'subtract');
  });

  // Дозагружаем балансы, если подписка ещё не успела прислать значение.
  if (typeof window.FirebaseModule?.getUserBalance === 'function') {
    usersMap.forEach(async (u) => {
      if (window.AppState.roomBalances?.[u.uid] !== undefined) return;
      try {
        const bal = await window.FirebaseModule.getUserBalance(u.uid);
        if (!window.AppState.roomBalances) window.AppState.roomBalances = {};
        window.AppState.roomBalances[u.uid] = bal;
        const el = document.getElementById(`admin-bal-${u.uid}`);
        if (el) el.textContent = `${bal} BYN`;
      } catch (e) {}
    });
  }
}

async function handleBalanceChange(btn, type) {
  const uid = btn.getAttribute('data-uid');
  const nick = btn.getAttribute('data-nick') || uid;
  if (!uid) return;

  const row = btn.closest('.admin-balance-row');
  const amountInput = row?.querySelector('.admin-bal-amount');
  const reasonInput = row?.querySelector('.admin-bal-reason');
  const amount = Number(amountInput?.value) || 0;
  const reason = (reasonInput?.value || '').trim();

  if (!amount || amount <= 0) {
    window.showToast('Введите положительную сумму');
    return;
  }
  if (!reason) {
    window.showToast('Укажите причину операции');
    return;
  }

  const admin = window.AppState?.user;
  if (!admin) return;

  btn.disabled = true;
  try {
    const tx = await window.FirebaseModule.applyBalanceChange(admin, uid, nick, amount, reason, type);
    if (tx) {
      if (amountInput) amountInput.value = '';
      if (reasonInput) reasonInput.value = '';
      showBalanceResultModal(tx);
    }
  } catch (e) {
    console.error('[balance change] error:', e);
    window.showToast(e?.message || 'Не удалось изменить баланс', 'error');
  } finally {
    btn.disabled = false;
  }
}

// Единая полноэкранная модалка результата операции с балансом.
// Используется и для админа (после операции), и для получателя (из app.js через window.showBalanceResultModal).
function showBalanceResultModal(tx) {
  if (!tx) return;

  const isAdd = tx.type === 'add';
  const color = isAdd ? '#22c55e' : '#ef4444';
  const icon = isAdd ? '✅' : '❌';
  const title = isAdd ? 'Успешно добавили!' : 'Успешно отняли!';
  const wasCapped = Number(tx.requestedAmount) > Number(tx.amount);
  const capNote = wasCapped
    ? `<p style="margin:4px 0;font-size:12px;color:#fbbf24;">Запрошено ${tx.requestedAmount} BYN — списано максимум доступного (${tx.amount} BYN).</p>`
    : '';

  let modal = document.getElementById('admin-balance-result-modal');
  if (modal) modal.remove();
  modal = document.createElement('div');
  modal.id = 'admin-balance-result-modal';
  modal.style.cssText =
    'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:2600;' +
    'display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#0f172a;border-radius:16px;border:2px solid ${color};max-width:420px;width:100%;padding:24px;text-align:center;color:#fff;box-shadow:0 8px 40px rgba(0,0,0,0.5);">
      <div style="font-size:64px;margin-bottom:12px;">${icon}</div>
      <h2 style="color:${color};margin:0 0 8px;font-size:22px;">${title}</h2>
      <p style="margin:4px 0;font-size:16px;"><strong>${tx.amount} BYN</strong> → ${escapeHtml(tx.toNick || '—')}</p>
      <p style="margin:4px 0;font-size:14px;color:#cbd5e1;">Причина: ${escapeHtml(tx.reason || '—')}</p>
      <p style="margin:4px 0;font-size:13px;color:#94a3b8;">Новый баланс: ${Number(tx.balanceAfter) || 0} BYN</p>
      ${capNote}
      <button id="btn-balance-modal-close" class="btn btn-primary btn-block" style="margin-top:16px;">ОК</button>
    </div>
  `;
  document.body.appendChild(modal);
  document.getElementById('btn-balance-modal-close').onclick = () => modal.remove();
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
}

// Экспортируем глобально, чтобы получатель (app.js) мог показать точно такое же окно.
window.showBalanceResultModal = showBalanceResultModal;

function bindEvents() {
  if (adminEventsBound) return;
  const saveBtn = document.getElementById('btn-save-admin-settings');
  const soundBtn = document.getElementById('btn-admin-trigger-sound');
  const endBtn = document.getElementById('btn-admin-end-game');
  if (!saveBtn && !soundBtn && !endBtn) return;

  adminEventsBound = true;

  saveBtn?.addEventListener('click', async () => {
    const targetCode = resolveRoomCode();

    const settings = {
      alertAfterMinutes: Math.max(0, Number(document.getElementById('admin-alert-min')?.value) || 0),
      callDelayAfterAlertMinutes: Math.max(0, Number(document.getElementById('admin-call-delay-min')?.value) || 0),
      callTimeoutSeconds: Math.max(10, Number(document.getElementById('admin-call-timeout-sec')?.value) || 60),
      audioCallDurationSeconds: Math.max(5, Math.min(600, Number(document.getElementById('admin-audio-call-duration-sec')?.value) || 60)),
      videoCallDurationSeconds: Math.max(5, Math.min(600, Number(document.getElementById('admin-video-call-duration-sec')?.value) || 60)),
      seekerCallDurationSeconds: Math.max(5, Math.min(600, Number(document.getElementById('admin-seeker-call-duration-sec')?.value) || 5)),
      totalGameMinutes: Math.max(0, Number(document.getElementById('admin-total-min')?.value) || 0),
      signalDurationSeconds: Math.max(1, Math.min(60, Number(document.getElementById('admin-signal-duration-sec')?.value) || 5)),
      hideDurationSeconds: Math.max(10, Math.min(300, Number(document.getElementById('admin-hide-duration-sec')?.value) || 90)),
      waterCallIntervalSeconds: Math.max(10, Math.min(3600, Number(document.getElementById('admin-water-call-interval-sec')?.value) || 300))
    };

    saveBtn.disabled = true;
    try {
      // Глобальные настройки — единый источник для всех новых комнат и игр.
      let savedSettings = settings;
      if (window.FirebaseModule && typeof window.FirebaseModule.saveGlobalSettings === 'function') {
        savedSettings = (await window.FirebaseModule.saveGlobalSettings(settings, window.AppState?.user?.id)) || settings;
      }

      if (targetCode) {
        await writeRoomPatch(targetCode, {
          settings: savedSettings,
          signalDurationSeconds: savedSettings.signalDurationSeconds
        });
      }

      applyAdminSettingsToInputs(savedSettings);
      window.showToast(targetCode
        ? 'Настройки сохранены для комнаты и глобально'
        : 'Глобальные настройки сохранены');
    } catch (e) {
      console.error('[admin settings] save failed:', e);
      window.showToast('Не удалось сохранить настройки', 'error');
    } finally {
      saveBtn.disabled = false;
    }
  });

  soundBtn?.addEventListener('click', async () => {
    const targetCode = resolveRoomCode();
    if (!targetCode) {
      window.showToast('Нет активной комнаты');
      return;
    }
    const dur = getSignalDurationSec(window.AppState?.roomData);
    // Не даём собственному слушателю комнаты проиграть сигнал второй раз.
    try { window.GameModule?.suppressSelfSignalEcho?.(6000); } catch (e) {}
    const ts = getServerTs();
    await writeRoomPatch(targetCode, {
      forceAlertAt: ts,
      signalAll: Math.round(adminServerNow()),
      signalDurationSeconds: dur
    });
    if (window.AudioModule && typeof window.AudioModule.playSiren === 'function') {
      window.AudioModule.playSiren(dur);
    }
    window.showToast('🔊 Звуковой сигнал отправлен всем игрокам');
  });

  endBtn?.addEventListener('click', async () => {
    const targetCode = resolveRoomCode();
    if (!targetCode) {
      window.showToast('Нет активной комнаты');
      return;
    }
    window.showEndGameConfirm(async () => {
      if (window.AppState) {
        window.AppState.isAdminView = false;
      }
      if (window.GameModule && typeof window.GameModule.endGame === 'function') {
        await window.GameModule.endGame(targetCode, { forStats: false });
      } else {
        await writeRoomPatch(targetCode, {
          status: 'waiting',
          rolesGenerated: false,
          roundStartedAt: null,
          startTime: null,
          hideUntil: null,
          callRequest: null
        });
      }
      window.showToast('🏁 Игра завершена администратором');
    });
  });
}

// =========================================================
// РАЗДЕЛ «УСТРОЙСТВА» (только главное устройство админа)
// =========================================================

let adminDevicesUnsub = null;
let adminDevicesNode = null;
let adminDevicesUiBound = false;

function isMainAdminDeviceNow() {
  const user = window.AppState?.user;
  const state = window.AdminDevice?.getState?.();
  return Boolean(user?.isAdmin && state && state.checked && state.isOwner && state.adminId === user.id);
}

function syncAdminDevicesButton() {
  const mainBtn = document.getElementById('btn-admin-open-devices');
  if (mainBtn) mainBtn.classList.toggle('hidden', !isMainAdminDeviceNow());
  window.AdminDevice?.updateButton?.();
}

function formatDeviceTime(ts) {
  const value = Number(ts) || 0;
  if (!value) return '—';
  try {
    return new Date(value).toLocaleString([], {
      day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
    });
  } catch (e) {
    return '—';
  }
}

function deviceNameFromRecord(record) {
  if (!record) return 'Устройство';
  return record.deviceName || [record.os, record.browser].filter(Boolean).join(' • ') || 'Устройство';
}

async function openDevicesScreen() {
  const user = window.AppState?.user;
  if (!user || !user.isAdmin) return;

  let isOwner = false;
  try {
    isOwner = await window.AdminDevice?.refreshState?.(user.id);
  } catch (e) {}
  if (!isOwner) {
    window.showToast('Раздел «Устройства» доступен только на главном устройстве', 'error');
    return;
  }

  ensureDevicesUiBound();
  if (window.AppState) window.AppState.isAdminView = true;
  window.showScreen('screen-admin-devices', { isDark: true });
  subscribeAdminDevices();
  renderDevicesScreen();
}
window.openDevicesScreen = openDevicesScreen;

function ensureDevicesUiBound() {
  if (adminDevicesUiBound) return;
  adminDevicesUiBound = true;

  document.getElementById('btn-devices-back')?.addEventListener('click', () => {
    window.AppState.isAdminView = true;
    window.showScreen('screen-admin', { isDark: true });
    renderAdminPanel(window.AppState?.roomData || null);
  });

  document.getElementById('devices-freeze-toggle')?.addEventListener('change', async (e) => {
    const adminId = window.AppState?.user?.id;
    if (!adminId || !isMainAdminDeviceNow()) return;
    const freeze = Boolean(e.target.checked);
    try {
      await window.FirebaseModule.updateAdminNode(adminId, { freezeNewLogins: freeze });
      window.showToast(freeze
        ? 'Вход с новых устройств заморожен'
        : 'Вход с новых устройств снова разрешён');
    } catch (err) {
      console.warn('[devices] freeze update failed:', err);
      window.showToast('Не удалось изменить заморозку', 'error');
    }
  });

  document.getElementById('btn-devices-terminate-others')?.addEventListener('click', () => {
    showDeviceConfirm(
      'Завершить все другие сеансы?',
      'Все устройства, кроме этого, будут мгновенно разлогинены из админки.',
      async () => {
        const adminId = window.AppState?.user?.id;
        const node = adminDevicesNode || window.AdminDevice?.getState?.()?.node || {};
        if (!adminId) return;
        await window.FirebaseModule.deleteOtherAdminSessions(adminId, node.ownerDeviceId || '');
        window.showToast('Все другие сеансы завершены');
        renderDevicesScreen();
      }
    );
  });
}

async function resolveDevicesAdminRecordId() {
  const user = window.AppState?.user;
  const rawId = String(user?.id || '').trim();
  if (!rawId) return '';
  try {
    const resolved = await window.resolveAdminRecordId?.(rawId, user);
    if (resolved) {
      const exact = String(resolved).trim();
      if (exact) return exact;
    }
  } catch (e) {}
  return String(window.AdminDevice?.getState?.()?.recordId || rawId).trim();
}

function subscribeAdminDevices() {
  const adminId = String(
    window.AdminDevice?.getState?.()?.recordId
    || getKnownAdminRecordId(window.AppState?.user)
    || window.AppState?.user?.id
    || ''
  ).trim();
  if (!adminId) return;
  if (adminDevicesUnsub) {
    try { adminDevicesUnsub(); } catch (e) {}
    adminDevicesUnsub = null;
  }
  adminDevicesUnsub = window.FirebaseModule.subscribeToAdminNode(adminId, (node) => {
    adminDevicesNode = node || {};
    if (window.AppState?.currentScreen === 'screen-admin-devices') {
      renderDevicesScreen();
    }
  });
}

function stopAdminDevicesSubscription() {
  if (adminDevicesUnsub) {
    try { adminDevicesUnsub(); } catch (e) {}
    adminDevicesUnsub = null;
  }
}

function renderDevicesScreen() {
  const node = adminDevicesNode || window.AdminDevice?.getState?.()?.node || {};

  const freezeToggle = document.getElementById('devices-freeze-toggle');
  if (freezeToggle) freezeToggle.checked = node.freezeNewLogins === true;

  const pending = node.pendingLogin;
  const pendingBox = document.getElementById('devices-pending-box');
  if (pendingBox) {
    if (pending) {
      pendingBox.classList.remove('hidden');
      pendingBox.innerHTML = `
        <div class="card dark-card devices-pending-card">
          <div class="devices-pending-head">
            <span class="devices-pending-icon">🔔</span>
            <div>
              <h3>Запрос на подтверждение входа</h3>
              <p class="hint" style="margin:2px 0 0;">Новое устройство хочет войти в админку.</p>
            </div>
          </div>
          <div class="device-card-body">
            <div class="device-card-title">📱 ${escapeHtml(deviceNameFromRecord(pending))}</div>
            <div class="device-card-meta">${escapeHtml(pending.os || '')}${pending.os && pending.browser ? ' • ' : ''}${escapeHtml(pending.browser || '')}</div>
            <div class="device-card-meta">Запрос: ${escapeHtml(formatDeviceTime(pending.createdAt))}</div>
          </div>
          <div class="device-actions-row">
            <button type="button" class="btn btn-success btn-sm" data-device-action="approve">✅ Разрешить вход</button>
            <button type="button" class="btn btn-danger btn-sm" data-device-action="reject">✖ Отклонить</button>
          </div>
        </div>
      `;

      pendingBox.querySelector('[data-device-action="approve"]')?.addEventListener('click', async () => {
        const adminId = await resolveDevicesAdminRecordId();
        if (!adminId) return;
        const result = await window.FirebaseModule.approveAdminPendingLogin(adminId, pending.sessionId);
        if (result) {
          window.showToast('Вход разрешён: устройство добавлено в сессии');
        } else {
          window.showToast('Запрос уже неактуален', 'error');
        }
        renderDevicesScreen();
      });

      pendingBox.querySelector('[data-device-action="reject"]')?.addEventListener('click', () => {
        showDeviceConfirm(
          'Отклонить вход с устройства?',
          'Устройство будет заблокировано на 15 минут.',
          async () => {
            const adminId = await resolveDevicesAdminRecordId();
            if (!adminId) return;
            await window.FirebaseModule.rejectAdminPendingLogin(adminId, 15 * 60 * 1000);
            window.showToast('Запрос отклонён, вход заблокирован на 15 минут');
            renderDevicesScreen();
          }
        );
      });
    } else {
      pendingBox.classList.add('hidden');
      pendingBox.innerHTML = '';
    }
  }

  const thisDeviceEl = document.getElementById('devices-this-device');
  const desc = window.AdminDevice?.getDeviceDescriptor?.() || { deviceName: 'Это устройство', os: '', browser: '' };
  if (thisDeviceEl) {
    thisDeviceEl.innerHTML = `
      <div class="device-session-row device-session-row--current">
        <span class="device-session-icon">📱</span>
        <span class="device-session-main">
          <strong>${escapeHtml(desc.deviceName)}</strong>
          <span class="device-session-meta">${escapeHtml(desc.os)}${desc.os && desc.browser ? ' • ' : ''}${escapeHtml(desc.browser)} · <span class="device-online-dot"></span> онлайн</span>
        </span>
      </div>
    `;
  }

  const sessionsEl = document.getElementById('devices-sessions-list');
  const sessions = Object.entries(node.sessions || {})
    .map(([sid, session]) => ({ ...(session || {}), sessionId: session?.sessionId || sid }))
    .sort((a, b) => (Number(b.approvedAt || b.createdAt) || 0) - (Number(a.approvedAt || a.createdAt) || 0));

  if (sessionsEl) {
    if (!sessions.length) {
      sessionsEl.innerHTML = '<p class="hint">Других активных сессий нет.</p>';
    } else {
      sessionsEl.innerHTML = sessions.map((s) => `
        <button type="button" class="device-session-row" data-session-id="${escapeHtml(s.sessionId)}">
          <span class="device-session-icon">📱</span>
          <span class="device-session-main">
            <strong>${escapeHtml(deviceNameFromRecord(s))}</strong>
            <span class="device-session-meta">${escapeHtml(s.os || '')}${s.os && s.browser ? ' • ' : ''}${escapeHtml(s.browser || '')} · вход ${escapeHtml(formatDeviceTime(s.approvedAt || s.createdAt))}</span>
          </span>
          <span class="device-session-chevron">›</span>
        </button>
      `).join('');

      sessionsEl.querySelectorAll('[data-session-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sessionId = btn.getAttribute('data-session-id');
          const session = sessions.find((s) => s.sessionId === sessionId);
          if (session) openDeviceSessionDetails(session);
        });
      });
    }
  }
}

function openDeviceSessionDetails(session) {
  let modal = document.getElementById('device-session-modal');
  if (modal) modal.remove();

  modal = document.createElement('div');
  modal.id = 'device-session-modal';
  modal.className = 'device-modal-overlay';
  modal.innerHTML = `
    <div class="device-modal-card">
      <div class="device-modal-head">
        <h3>📱 Сессия устройства</h3>
        <button type="button" id="btn-device-session-close" class="device-modal-close" aria-label="Закрыть">✕</button>
      </div>
      <div class="device-card-body">
        <div class="device-card-title">${escapeHtml(deviceNameFromRecord(session))}</div>
        <div class="device-card-meta"><strong>ОС:</strong> ${escapeHtml(session.os || '—')}</div>
        <div class="device-card-meta"><strong>Браузер:</strong> ${escapeHtml(session.browser || '—')}</div>
        <div class="device-card-meta"><strong>Вход:</strong> ${escapeHtml(formatDeviceTime(session.approvedAt || session.createdAt))}</div>
        <div class="device-card-meta"><strong>Устройство ID:</strong> ${escapeHtml(session.deviceId || '—')}</div>
      </div>
      <button type="button" id="btn-device-session-terminate" class="btn btn-danger btn-block" style="margin-top:14px;">
        Завершить сеанс
      </button>
    </div>
  `;
  document.body.appendChild(modal);

  const close = () => modal.remove();
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  document.getElementById('btn-device-session-close').onclick = close;
  document.getElementById('btn-device-session-terminate').onclick = async () => {
    const adminId = window.AppState?.user?.id;
    if (!adminId) return;
    await window.FirebaseModule.deleteAdminSession(adminId, session.sessionId);
    close();
    window.showToast('Сеанс завершён');
    renderDevicesScreen();
  };
}

function showDeviceConfirm(title, text, onConfirm) {
  let modal = document.getElementById('device-confirm-modal');
  if (modal) modal.remove();

  modal = document.createElement('div');
  modal.id = 'device-confirm-modal';
  modal.className = 'device-modal-overlay';
  modal.innerHTML = `
    <div class="device-modal-card">
      <h3 style="margin:0 0 10px;font-size:19px;">${escapeHtml(title)}</h3>
      <p class="hint" style="margin:0 0 18px;">${escapeHtml(text)}</p>
      <div class="device-actions-row">
        <button type="button" id="btn-device-confirm-yes" class="btn btn-danger btn-sm">Да</button>
        <button type="button" id="btn-device-confirm-no" class="btn btn-ghost btn-sm">Отмена</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const close = () => modal.remove();
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  document.getElementById('btn-device-confirm-no').onclick = close;
  document.getElementById('btn-device-confirm-yes').onclick = async () => {
    close();
    if (typeof onConfirm === 'function') await onConfirm();
  };
}

// =========================================================
// АКТИВНЫЕ ЗВОНКИ В КОМНАТЕ (calls/{roomCode})
// =========================================================

let adminCallsUnsub = null;
let adminCallsRoomCode = '';

function detachAdminCalls() {
  if (adminCallsUnsub) {
    try { adminCallsUnsub(); } catch (e) {}
    adminCallsUnsub = null;
  }
  adminCallsRoomCode = '';
}

function subscribeAdminActiveCalls() {
  const code = resolveRoomCode();
  if (!code) {
    detachAdminCalls();
    renderAdminActiveCalls(null);
    return;
  }
  if (adminCallsRoomCode === code && adminCallsUnsub) return;

  detachAdminCalls();
  adminCallsRoomCode = code;

  if (typeof firebase === 'undefined' || !firebase.database) {
    renderAdminActiveCalls(null);
    return;
  }

  const ref = firebase.database().ref(`calls/${code}`);
  const handler = (snap) => renderAdminActiveCalls(snap.exists() ? snap.val() : null);
  ref.on('value', handler);
  adminCallsUnsub = () => {
    try { ref.off('value', handler); } catch (e) {}
  };
}

function renderAdminActiveCalls(call) {
  const container = document.getElementById('admin-active-calls');
  if (!container) return;

  const isEnded = !call || call.status === 'ended' || call.endedAt;
  if (isEnded) {
    container.innerHTML = '<p class="hint">Активных звонков нет</p>';
    return;
  }

  const participants = Object.values(call.participants || {})
    .map((p) => (p && (p.nick || p.id)) || '')
    .filter(Boolean);
  let names = participants;
  if (names.length < 2) {
    names = [call.initiatorNick || names[0] || 'Игрок 1', call.targetNick || names[1] || 'Игрок 2'];
  }

  const isAudio = call.callType === 'audio';
  const typeLabel = isAudio ? 'Аудиозвонок' : 'Видеозвонок';
  const icon = isAudio ? '📞' : '📹';
  const description = `${typeLabel}: ${names.join(' + ')}`;

  container.innerHTML = `
    <div class="admin-call-row">
      <div class="admin-call-info">
        <span class="admin-call-icon">${icon}</span>
        <span>${escapeHtml(description)}</span>
      </div>
      <button type="button" class="btn btn-danger btn-sm admin-call-end">Завершить</button>
    </div>
  `;

  container.querySelector('.admin-call-end')?.addEventListener('click', () => endAdminActiveCall(call));
}

async function endAdminActiveCall(call) {
  const code = resolveRoomCode();
  if (!code) {
    window.showToast('Нет активной комнаты');
    return;
  }
  try {
    if (typeof firebase !== 'undefined' && firebase.database) {
      await firebase.database().ref(`calls/${code}`).update({
        status: 'ended',
        endedAt: Math.round(adminServerNow()),
        endedReason: 'admin_terminated'
      });
    }
    window.showToast('Звонок завершён администратором');
    renderAdminActiveCalls(null);
  } catch (e) {
    console.warn('[admin calls] failed to end call:', e);
    window.showToast('Не удалось завершить звонок', 'error');
  }
}

window.AdminModule = {
  renderAdminPanel,
  bindEvents,
  loadGlobalSettingsIntoPanel,
  applyAdminSettingsToInputs,
  openDevicesScreen,
  detachCalls: detachAdminCalls,
  stopDevicesSubscription: stopAdminDevicesSubscription
};