/* =========================================================
   app.js — Роутинг SPA, профиль (LocalStorage), авторизация,
            лобби, создание и подключение к комнате,
            профиль/достижения/статистика
   ========================================================= */

const STORAGE_KEYS = {
  PROFILE: 'fp_hide_seek_profile_v1',
  SOUND_MUTED: 'fp_hide_seek_muted_v1',
  ACTIVE_ROOM: 'fp_hide_seek_active_room_v1',
  PLAYER_ID: 'fp_hide_seek_player_id_v1',
  LAST_PROCESSED_END: 'fp_hide_seek_last_end_v1',
  // Привязка главного админ-устройства
  DEVICE_ID: 'fp_admin_device_id_v1',
  OWNER_SECRET: 'fp_admin_owner_secret_v1',
  ADMIN_SESSION_ID: 'fp_admin_session_id_v1',
  ADMIN_FAILS: 'fp_admin_login_fails_v1'
};



const MODE_DESCRIPTIONS = {
  classic: 'Классика: 1 искатель (вода), остальные прячутся. Встроенные видеозвонки во время игры.',
  zombie: 'Зомби: найденные игроки становятся зомби и ищут вместе с водой!',
  double_seeker: 'Двойной искатель: в игре 2 воды, но они не знают друг о друге.',
  chaos: 'Хаос: каждые 3 минуты роли перемешиваются заново — вода меняется!'
};

const MODE_RULES = {
  classic: {
    title: 'Обычный',
    text: `• 1 игрок становится Водой (искателем), все остальные — Прячущиеся.
• Вода не знает, где спрятались игроки, а Прячущиеся не знают, кто Вода.
• Через несколько минут после старта открывается доступ к встроенным видеозвонкам.
• Вода выбирает прячущегося и запускает видеозвонок прямо в окне игры.
• Длительность видеозвонка задаётся в админ-панели.
• Вода также может отправлять звуковые оповещения всем игрокам.
• Победа Воды: все Прячущиеся выбыли или найдены.
• Победа Прячущихся: кто-то дожил до конца раунда.`
  },
  zombie: {
    title: 'Зомби',
    text: `• 1 игрок — Вода (искатель), остальные — Прячущиеся.
• Найденные Прячущиеся НЕ выбывают — они становятся Зомби 🧟.
• Зомби играют на стороне Воды и помогают искать оставшихся Прячущихся.
• Зомби также могут отправлять звуковые оповещения (через интерфейс искателя).
• С каждым новым заражённым охота на выживших усиливается.
• Победа Зомби: все Прячущиеся заражены.
• Победа Прячущихся: кто-то дожил до конца раунда, не будучи заражённым.`
  },
  double_seeker: {
    title: 'Двойной искатель',
    text: `• 2 игрока становятся Водой (искателями), остальные — Прячущиеся.
• Две Воды НЕ ЗНАЮТ друг о друге — каждая думает, что она единственная Вода в игре.
• Это добавляет хаоса: Воды могут мешать друг другу или действовать параллельно, что усложняет жизнь прячущимся.
• Все остальные механики (встроенные видеозвонки, оповещения) — как в «Обычном» режиме.
• Каждая из Вод может запрашивать звонки и отправлять оповещения независимо.
• Победа Вод: все Прячущиеся выбыли.
• Победа Прячущихся: кто-то дожил до конца раунда.`
  },
  chaos: {
    title: 'Хаос',
    text: `• В начале раунда назначается случайная Вода, как в «Обычном» режиме.
• Каждые 3 минуты роли случайно перемешиваются заново — Вода меняется!
• Новый игрок-Вода получает специальный звук и уведомление «🌀 Вы теперь Вода!».
• Бывшая Вода может стать Прячущимся, а бывший Прячущийся — новой Водой.
• Все игроки должны быть готовы в любой момент стать искателем и начать охоту.
• Отслеживайте плашку режима и свой текущий статус: роль отображается в игровом экране.
• Раунд идёт до конца таймера или пока все текущие Прячущиеся не будут найдены.
• Победа Воды: все текущие Прячущиеся выбыли до истечения таймера.
• Победа Прячущихся: кто-то дожил до конца таймера без выбывания.`
  }
};

const ACHIEVEMENTS = [
  {
    id: 'start', name: 'Начало', desc: 'Сыграйте 1 игру',
    rarity: 'common', rarityLabel: 'Обычное', color: '#95a5a6', icon: '⚪',
    progress: (s) => Math.min((s.gamesPlayed || 0) / 1, 1),
    current: (s) => Math.min(s.gamesPlayed || 0, 1), max: 1
  },
  {
    id: 'stealthy', name: 'Скрытный', desc: 'Прячьтесь 10 минут и не будьте найдены',
    rarity: 'rare', rarityLabel: 'Редкое', color: '#3498db', icon: '🔵',
    progress: (s) => Math.min((s.maxHidingTimeSec || 0) / 600, 1),
    current: (s) => Math.floor(Math.min(s.maxHidingTimeSec || 0, 600)), max: 600
  },
  {
    id: 'elusive', name: 'Неуловимый', desc: 'Выиграйте 3 раза подряд прячущимся',
    rarity: 'epic', rarityLabel: 'Эпическое', color: '#9b59b6', icon: '🟣',
    progress: (s) => Math.min((s.hiderWinStreak || 0) / 3, 1),
    current: (s) => Math.min(s.hiderWinStreak || 0, 3), max: 3
  },
  {
    id: 'ninja', name: 'Ниндзя', desc: 'Прячьтесь 20 минут и не будьте найдены',
    rarity: 'legendary', rarityLabel: 'Легендарное', color: '#f1c40f', icon: '🟡',
    progress: (s) => Math.min((s.maxHidingTimeSec || 0) / 1200, 1),
    current: (s) => Math.floor(Math.min(s.maxHidingTimeSec || 0, 1200)), max: 1200
  },
  {
    id: 'legend', name: 'Легенда', desc: 'Выиграйте 10 раз',
    rarity: 'legendary', rarityLabel: 'Легендарное', color: '#f1c40f', icon: '🟡',
    progress: (s) => Math.min((s.wins || 0) / 10, 1),
    current: (s) => Math.min(s.wins || 0, 10), max: 10
  }
];

const AppState = {
  currentScreen: 'screen-auth',
  user: null,
  roomCode: null,
  roomData: null,
  isAdminView: false,
  inWaitingRoom: false,
  isCaughtNotificationShown: false,
  isLeavingRoom: false,
  balance: null,
  roomBalances: {}
};

window.AppState = AppState;

// === БАЛАНС: подписки на свой баланс и pending-уведомления ===
let unsubscribeMyBalance = null;
let unsubscribePendingBalance = null;
const shownBalanceNotifications = new Set();

// === БАЛАНС: подписки на балансы игроков комнаты ===
const roomBalanceUnsubs = new Map();

function simpleHash(str) {
  let hash = 2166136261;
  const text = String(str || '');
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function generatePlayerId() {
  return 'p_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
}

function generateRoomCode(length = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < length; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

// =========================================================
// SHA-256 / ИНФОРМАЦИЯ ОБ УСТРОЙСТВЕ / ГЛАВНОЕ УСТРОЙСТВО АДМИНА
// =========================================================

async function sha256Hex(text) {
  const value = String(text == null ? '' : text);
  try {
    if (window.crypto && window.crypto.subtle && window.TextEncoder) {
      const buffer = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
      return Array.from(new Uint8Array(buffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch (e) {
    console.warn('[sha256] subtle crypto unavailable:', e);
  }
  // Fallback для небезопасного контекста (SHA-256 недоступен без HTTPS).
  return 'fb' + simpleHash(value) + simpleHash(value + '|flashpark');
}
window.sha256Hex = sha256Hex;

function getDeviceDescriptor() {
  const ua = String(navigator.userAgent || '');
  let os = 'Неизвестная ОС';
  if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Браузер';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/YaBrowser/i.test(ua)) browser = 'Yandex';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const deviceName = `${os} • ${browser}${isMobile ? ' • Mobile' : ''}`;
  return { os, browser, deviceName, userAgent: ua.slice(0, 200) };
}
window.getDeviceDescriptor = getDeviceDescriptor;

function getOrCreateLocalDeviceId() {
  let deviceId = '';
  try {
    deviceId = localStorage.getItem(STORAGE_KEYS.DEVICE_ID) || '';
  } catch (e) {}
  if (!deviceId) {
    deviceId = 'dev_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    try { localStorage.setItem(STORAGE_KEYS.DEVICE_ID, deviceId); } catch (e) {}
  }
  return deviceId;
}

function generateOwnerSecret() {
  const bytes = new Uint8Array(32);
  if (window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

const AdminDeviceState = {
  adminId: null,
  recordId: null,
  node: null,
  isOwner: false,
  checked: false
};

// Ключ пользователя (users/{id}) может не совпадать с ключом записи в admins.
// Храним найденный ключ админ-записи, чтобы все операции шли по нужному пути.
const resolvedAdminRecordIds = new Map();
let lastResolvedAdminRecordId = '';
const FALLBACK_ADMIN_RECORD_IDS = ['admin_nikk', 'admin_nikk_id'];

function isLinkedAdminNode(node) {
  return Boolean(node && typeof node === 'object' && (node.masterCodeHash || node.ownerDeviceId));
}

function rememberResolvedAdminRecordId(preferredId, recordId, profileId) {
  const chosen = String(recordId || '').trim();
  if (!chosen) return '';
  lastResolvedAdminRecordId = chosen;
  [preferredId, profileId].forEach((id) => {
    const key = String(id || '').trim();
    if (key) resolvedAdminRecordIds.set(key, chosen);
  });
  return chosen;
}

function findMatchingAdminKey(entries, id) {
  const clean = String(id || '').trim();
  if (!clean) return '';
  if (entries.includes(clean)) return clean;
  const lower = clean.toLowerCase();
  return entries.find((key) => key.toLowerCase() === lower) || '';
}

function getKnownAdminRecordId(profileOrId) {
  const profileId = typeof profileOrId === 'string'
    ? profileOrId
    : String(profileOrId?.id || '');
  const cleanId = String(profileId || '').trim();
  if (cleanId && resolvedAdminRecordIds.has(cleanId)) {
    return resolvedAdminRecordIds.get(cleanId) || cleanId;
  }
  if (lastResolvedAdminRecordId) return lastResolvedAdminRecordId;
  return cleanId || FALLBACK_ADMIN_RECORD_IDS[0];
}

function pickLinkedAdminId(adminsVal, preferredId, profile, expectedPasswordHash) {
  const admins = (adminsVal && typeof adminsVal === 'object') ? adminsVal : {};
  const entries = Object.keys(admins).filter((key) => {
    const val = admins[key];
    return val && typeof val === 'object';
  });
  if (!entries.length) return '';

  const preferred = String(preferredId || profile?.id || '').trim();
  const preferredKey = findMatchingAdminKey(entries, preferred);
  if (preferredKey && isLinkedAdminNode(admins[preferredKey])) return preferredKey;

  const hash = String(expectedPasswordHash || profile?.passwordHash || '');
  const score = (key) => {
    const node = admins[key] || {};
    const hashMatch = hash && node.passwordHash === hash ? 1 : 0;
    const bothFields = node.ownerDeviceId && node.masterCodeHash ? 1 : 0;
    const hasOwner = node.ownerDeviceId ? 1 : 0;
    return hashMatch * 100 + bothFields * 10 + hasOwner;
  };
  const nick = String(profile?.nick || '').trim().toLowerCase();
  const name = String(profile?.name || '').trim().toLowerCase();
  const findNickMatch = (keys) => keys.find((key) => {
    const lower = key.toLowerCase();
    return (nick && (lower === `admin_${nick}` || lower === nick))
      || (name && (lower === `admin_${name}` || lower === name));
  });

  const linked = entries.filter((key) => isLinkedAdminNode(admins[key]));
  if (linked.length) {
    const ordered = linked.slice().sort((a, b) => score(b) - score(a));
    return findNickMatch(ordered) || ordered[0];
  }

  // Если привязанных записей нет, сначала берём существующую запись пользователя,
  // затем канонические admin_nikk / admin_nikk_id, затем подходящую по нику или любую.
  if (preferredKey) return preferredKey;

  for (const fallbackId of FALLBACK_ADMIN_RECORD_IDS) {
    const key = findMatchingAdminKey(entries, fallbackId);
    if (key) return key;
  }
  const anyNikk = entries.find((key) => key.toLowerCase().startsWith('admin_nikk'));
  if (anyNikk) return anyNikk;
  const nickMatch = findNickMatch(entries);
  if (nickMatch) return nickMatch;
  return entries.slice().sort((a, b) => score(b) - score(a))[0] || '';
}

async function resolveAdminRecordId(preferredId, profile, options = {}) {
  const directId = String(preferredId || profile?.id || '').trim();
  const profileId = String(profile?.id || directId || '').trim();
  const cached = (profileId && resolvedAdminRecordIds.get(profileId))
    || (directId && resolvedAdminRecordIds.get(directId))
    || '';
  let adminsVal = null;
  let loaded = false;
  try {
    if (typeof firebase !== 'undefined' && firebase.database) {
      const adminsSnap = await firebase.database().ref('admins').once('value');
      adminsVal = adminsSnap.val() || {};
      loaded = true;
    }
  } catch (e) {}

  if (!loaded || !adminsVal || typeof adminsVal !== 'object') {
    const chosen = String(cached || directId || FALLBACK_ADMIN_RECORD_IDS[0]).trim();
    rememberResolvedAdminRecordId(directId, chosen, profileId);
    return chosen;
  }

  const entries = Object.keys(adminsVal).filter((key) => {
    const val = adminsVal[key];
    return val && typeof val === 'object';
  });

  if (!entries.length) {
    const directFallback = FALLBACK_ADMIN_RECORD_IDS.includes(directId) ? directId : '';
    const chosen = String(cached || directFallback || FALLBACK_ADMIN_RECORD_IDS[0]).trim();
    rememberResolvedAdminRecordId(directId, chosen, profileId);
    return chosen;
  }

  const chosen = pickLinkedAdminId(
    adminsVal,
    directId || cached,
    profile || { id: profileId },
    options.passwordHash
  ) || cached || entries[0] || FALLBACK_ADMIN_RECORD_IDS[0];

  rememberResolvedAdminRecordId(directId || cached, chosen, profileId);
  return chosen;
}

async function getAdminNodeSafe(adminId) {
  const id = String(adminId || '').trim();
  if (!id) return null;
  try {
    return (await window.FirebaseModule?.getAdminNode?.(id)) || null;
  } catch (e) {
    return null;
  }
}

// Возвращает не только вычисленный ключ, но и гарантированно существующий узел admins.
// Если по исходному ключу записи нет, перебирает admin_nikk / admin_nikk_id,
// привязанные записи и любые доступные ключи из admins.
async function resolveExistingAdminRecord(preferredId, profile, options = {}) {
  const directId = String(preferredId || profile?.id || '').trim();
  const profileId = String(profile?.id || directId || '').trim();
  let resolvedId = '';
  try {
    resolvedId = await resolveAdminRecordId(directId, profile, options);
  } catch (e) {}
  resolvedId = String(resolvedId || '').trim();

  const ordered = [];
  const add = (id) => {
    const clean = String(id || '').trim();
    if (clean && !ordered.includes(clean)) ordered.push(clean);
  };
  add(resolvedId);
  add(directId);
  FALLBACK_ADMIN_RECORD_IDS.forEach(add);

  let adminsVal = null;
  try {
    if (typeof firebase !== 'undefined' && firebase.database) {
      const adminsSnap = await firebase.database().ref('admins').once('value');
      adminsVal = adminsSnap.val() || {};
    }
  } catch (e) {}

  if (adminsVal && typeof adminsVal === 'object') {
    const preferredFallback = pickLinkedAdminId(
      adminsVal,
      directId || resolvedId,
      profile || { id: profileId },
      options.passwordHash
    );
    add(preferredFallback);
    Object.keys(adminsVal)
      .filter((key) => adminsVal[key] && typeof adminsVal[key] === 'object')
      .sort((a, b) => Number(isLinkedAdminNode(adminsVal[b])) - Number(isLinkedAdminNode(adminsVal[a])))
      .forEach(add);
  }

  for (const candidateId of ordered) {
    const node = await getAdminNodeSafe(candidateId);
    if (node) {
      rememberResolvedAdminRecordId(directId || candidateId, candidateId, profileId);
      return { id: candidateId, node };
    }
  }

  const fallbackId = resolvedId || directId || FALLBACK_ADMIN_RECORD_IDS[0];
  rememberResolvedAdminRecordId(directId || fallbackId, fallbackId, profileId);
  return { id: fallbackId, node: null };
}

async function isThisOwnerDevice(node) {
  const ownerDeviceId = String(node?.ownerDeviceId || '');
  if (!ownerDeviceId) return false;
  let localDeviceId = '';
  let localSecret = '';
  try {
    localDeviceId = localStorage.getItem(STORAGE_KEYS.DEVICE_ID) || '';
    localSecret = localStorage.getItem(STORAGE_KEYS.OWNER_SECRET) || '';
  } catch (e) {}
  if (!localDeviceId || localDeviceId !== ownerDeviceId) return false;
  if (!node?.ownerSecretHash) return Boolean(localSecret);
  if (!localSecret) return false;
  const hash = await sha256Hex(localSecret);
  return hash === node.ownerSecretHash;
}

async function refreshAdminDeviceState(adminId) {
  const profileId = adminId || AppState.user?.id;
  if (!profileId) return false;
  const profile = (AppState.user && AppState.user.id === profileId)
    ? AppState.user
    : { id: profileId };
  let recordId = profileId;
  let node = null;
  try {
    const resolved = await resolveExistingAdminRecord(profileId, profile);
    recordId = resolved.id || recordId;
    node = resolved.node;
  } catch (e) {}
  AdminDeviceState.adminId = profileId;
  AdminDeviceState.recordId = recordId;
  AdminDeviceState.node = node;
  AdminDeviceState.isOwner = await isThisOwnerDevice(node);
  AdminDeviceState.checked = true;
  updateAdminDevicesButton();
  return AdminDeviceState.isOwner;
}

function updateAdminDevicesButton() {
  const btn = document.getElementById('btn-admin-devices');
  const adminBtn = document.getElementById('btn-admin-open-devices');
  const user = AppState.user;
  const isAdmin = Boolean(user && user.isAdmin);
  const sameAdmin = AdminDeviceState.adminId === (user?.id);
  const isOwner = Boolean(isAdmin && sameAdmin && AdminDeviceState.isOwner);
  const onAuth = AppState.currentScreen === 'screen-auth';
  const onAdminScreen = AppState.currentScreen === 'screen-admin'
    || AppState.currentScreen === 'screen-admin-devices'
    || AppState.isAdminView;

  if (btn) btn.classList.toggle('hidden', !(isOwner && !onAuth && !onAdminScreen));
  if (adminBtn) adminBtn.classList.toggle('hidden', !isOwner);

  const badge = document.getElementById('admin-devices-badge');
  if (badge) {
    const hasPending = Boolean(isOwner && AdminDeviceState.node?.pendingLogin);
    badge.textContent = hasPending ? '1' : '';
    badge.classList.toggle('hidden', !hasPending);
  }
}
window.updateAdminDevicesButton = updateAdminDevicesButton;

// =========================================================
// СЕССИИ АДМИНА: ПРОВЕРКА, ВОССТАНОВЛЕНИЕ, УДАЛЁННЫЙ ВЫХОД
// =========================================================

let adminSessionWatcherOff = null;
let adminDevicesWatcherOff = null;

async function validateSavedAdminSession(profile) {
  if (!profile || !profile.id) return false;
  if (!profile.isAdmin) return true;
  let adminRecordId = profile.id;
  let node = null;
  try {
    const resolved = await resolveExistingAdminRecord(profile.id, profile);
    adminRecordId = resolved.id || adminRecordId;
    node = resolved.node;
  } catch (e) {}
  if (!node) return true;

  const ownerDeviceId = String(node.ownerDeviceId || '');
  if (!ownerDeviceId) return true;

  let localDeviceId = '';
  let localSecret = '';
  let sessionId = '';
  try {
    localDeviceId = localStorage.getItem(STORAGE_KEYS.DEVICE_ID) || '';
    localSecret = localStorage.getItem(STORAGE_KEYS.OWNER_SECRET) || '';
    sessionId = localStorage.getItem(STORAGE_KEYS.ADMIN_SESSION_ID) || '';
  } catch (e) {}

  if (ownerDeviceId === localDeviceId) {
    if (!node.ownerSecretHash) return Boolean(localSecret);
    if (!localSecret) return false;
    return (await sha256Hex(localSecret)) === node.ownerSecretHash;
  }

  if (!sessionId) return false;
  try {
    const snap = await firebase.database().ref(`admins/${adminRecordId}/sessions/${sessionId}`).once('value');
    const session = snap.val();
    if (!session) return false;
    if (session.deviceId && localDeviceId && session.deviceId !== localDeviceId) return false;
    return true;
  } catch (e) {
    return false;
  }
}

function detachAdminSessionWatcher() {
  if (adminSessionWatcherOff) {
    try { adminSessionWatcherOff(); } catch (e) {}
    adminSessionWatcherOff = null;
  }
}

// Реактивный выход: как только главное устройство удаляет сессию,
// вторичное устройство мгновенно выходит на экран авторизации.
function attachAdminSessionWatcher() {
  detachAdminSessionWatcher();
  const user = AppState.user;
  if (!user || !user.isAdmin) return;
  if (AdminDeviceState.isOwner) return;
  let sessionId = '';
  try { sessionId = localStorage.getItem(STORAGE_KEYS.ADMIN_SESSION_ID) || ''; } catch (e) {}
  if (!sessionId) return;

  adminSessionWatcherOff = window.FirebaseModule?.subscribeToAdminSession?.(getKnownAdminRecordId(user), sessionId, (session) => {
    if (AppState.user?.id !== user.id) {
      detachAdminSessionWatcher();
      return;
    }
    if (!session) {
      forceAdminLogout('Сеанс завершён с главного устройства');
    }
  }) || null;
}

function startAdminDevicesWatcher() {
  if (adminDevicesWatcherOff) {
    try { adminDevicesWatcherOff(); } catch (e) {}
    adminDevicesWatcherOff = null;
  }
  const user = AppState.user;
  if (!user || !user.isAdmin) return;
  if (!AdminDeviceState.isOwner) return;
  adminDevicesWatcherOff = window.FirebaseModule?.subscribeToAdminNode?.(getKnownAdminRecordId(user), (node) => {
    if (AppState.user?.id !== user.id) return;
    AdminDeviceState.node = node;
    updateAdminDevicesButton();
  }) || null;
}

function forceAdminLogout(reason) {
  try {
    if (window.AudioModule?.stopAll) window.AudioModule.stopAll();
    if (window.GameModule?.detachAlerts) window.GameModule.detachAlerts();
    if (window.VoiceCallModule?.detach) window.VoiceCallModule.detach();
    window.FirebaseModule?.unsubscribeFromRoom?.(AppState.roomCode || '');
  } catch (e) {}

  clearSavedProfile();
  try {
    localStorage.removeItem(STORAGE_KEYS.ACTIVE_ROOM);
    localStorage.removeItem(STORAGE_KEYS.PLAYER_ID);
    localStorage.removeItem(STORAGE_KEYS.ADMIN_SESSION_ID);
  } catch (e) {}

  detachAdminSessionWatcher();
  if (adminDevicesWatcherOff) {
    try { adminDevicesWatcherOff(); } catch (e) {}
    adminDevicesWatcherOff = null;
  }
  window.AdminModule?.stopDevicesSubscription?.();
  window.AdminModule?.detachCalls?.();
  unsubscribeMyBalanceAll();
  clearRoomBalanceSubscriptions();

  AdminDeviceState.adminId = null;
  AdminDeviceState.recordId = null;
  AdminDeviceState.isOwner = false;
  AdminDeviceState.node = null;
  AdminDeviceState.checked = false;

  AppState.user = null;
  AppState.roomCode = null;
  AppState.roomData = null;
  AppState.inWaitingRoom = false;
  AppState.isCaughtNotificationShown = false;
  AppState.isLeavingRoom = false;
  AppState.balance = null;

  updateAdminDevicesButton();
  showScreen('screen-auth', { isDark: false });
  if (reason && typeof window.showToast === 'function') {
    window.showToast(reason, 'error');
  }
}
window.forceAdminLogout = forceAdminLogout;

// =========================================================
// УЧЁТ НЕВЕРНЫХ ПОПЫТОК ВХОДА АДМИНА (3 → блокировка 15 минут)
// =========================================================

const ADMIN_MAX_FAILS = 3;
const ADMIN_LOCKOUT_MS = 15 * 60 * 1000;

function readAdminFails() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.ADMIN_FAILS);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeAdminFails(state) {
  try {
    localStorage.setItem(STORAGE_KEYS.ADMIN_FAILS, JSON.stringify(state || {}));
  } catch (e) {}
}

function clearAdminAuthFailures(adminId) {
  if (!adminId) return;
  const state = readAdminFails();
  if (state[adminId]) {
    delete state[adminId];
    writeAdminFails(state);
  }
}

async function recordAdminAuthFailure(adminId) {
  if (!adminId) return 0;
  let targetId = adminId;
  try {
    const resolved = await resolveExistingAdminRecord(adminId, { id: adminId });
    if (resolved.id) targetId = resolved.id;
  } catch (e) {}
  const state = readAdminFails();
  const entry = state[targetId] || { count: 0 };
  entry.count = (Number(entry.count) || 0) + 1;
  entry.at = Math.round(getServerNowMs());

  if (entry.count >= ADMIN_MAX_FAILS) {
    const until = Math.round(getServerNowMs()) + ADMIN_LOCKOUT_MS;
    entry.count = 0;
    state[targetId] = entry;
    writeAdminFails(state);
    try {
      await window.FirebaseModule?.updateAdminNode?.(targetId, { lockoutUntil: until });
    } catch (e) {}
    return until;
  }

  state[targetId] = entry;
  writeAdminFails(state);
  return 0;
}

async function getAdminLockoutRemaining(adminId) {
  if (!adminId) return 0;
  let targetId = adminId;
  let node = null;
  try {
    const resolved = await resolveExistingAdminRecord(adminId, { id: adminId });
    if (resolved.id) targetId = resolved.id;
    node = resolved.node;
  } catch (e) {}
  if (!node) {
    node = await getAdminNodeSafe(targetId);
  }
  if (!node) return 0;
  const until = Number(node?.lockoutUntil) || 0;
  return Math.max(0, until - getServerNowMs());
}

function formatLockoutRemaining(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  return `${minutes} мин.`;
}

window.AdminDevice = {
  refreshState: refreshAdminDeviceState,
  getState: () => AdminDeviceState,
  isOwner: () => Boolean(AdminDeviceState.isOwner),
  getDeviceDescriptor,
  sha256Hex,
  generateOwnerSecret,
  getOrCreateLocalDeviceId,
  forceLogout: forceAdminLogout,
  updateButton: updateAdminDevicesButton
};
window.resolveAdminRecordId = resolveAdminRecordId;


function showToast(message, type) {
  if (AppState.isLeavingRoom && /игра\s+началась/i.test(String(message))) {
    return;
  }
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = 'toast';
  if (type === 'success') el.classList.add('toast-success');
  else if (type === 'error') el.classList.add('toast-error');
  el.textContent = message;
  container.appendChild(el);
  const ttl = type ? 5000 : 3200;
  setTimeout(() => {
    el.remove();
  }, ttl);
}
window.showToast = showToast;

// Тосты для звуковых оповещений: один и тот же сигнал показываем только один раз,
// в том числе после перезагрузки страницы (id храним в localStorage).
const ALERT_TOASTS_KEY = 'fp_hide_seek_alert_toasts_v1';
const ALERT_TOASTS_TTL_MS = 6 * 60 * 60 * 1000;
const shownAlertToasts = new Set();

function readAlertToastIds() {
  try {
    const raw = localStorage.getItem(ALERT_TOASTS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    const now = getServerNowMs();
    return arr.filter((item) => item && typeof item.id === 'string' && now - (Number(item.at) || 0) < ALERT_TOASTS_TTL_MS);
  } catch (e) {
    return [];
  }
}

function writeAlertToastIds(list) {
  try {
    localStorage.setItem(ALERT_TOASTS_KEY, JSON.stringify(list.slice(-300)));
  } catch (e) {}
}

function showAlertToast(alertId, message, type) {
  const key = String(alertId || '').trim();
  if (key) {
    if (shownAlertToasts.has(key)) return;
    const stored = readAlertToastIds();
    if (stored.some((item) => item.id === key)) {
      shownAlertToasts.add(key);
      return;
    }
    shownAlertToasts.add(key);
    stored.push({ id: key, at: Math.round(getServerNowMs()) });
    writeAlertToastIds(stored);
  }
  showToast(message, type);
}
window.showAlertToast = showAlertToast;

function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
window.escapeHtml = escapeHtml;

// === БАЛАНС: подписка на свой баланс + показ полноэкранного окна получателю ===
function subscribeToMyBalance() {
  const uid = AppState.user?.id;
  if (!uid || !window.FirebaseModule) return;

  if (unsubscribeMyBalance) {
    try { unsubscribeMyBalance(); } catch (e) {}
    unsubscribeMyBalance = null;
  }
  if (unsubscribePendingBalance) {
    try { unsubscribePendingBalance(); } catch (e) {}
    unsubscribePendingBalance = null;
  }
  shownBalanceNotifications.clear();

  unsubscribeMyBalance = window.FirebaseModule.subscribeToUserBalance(uid, (bal) => {
    AppState.balance = bal;
    if (AppState.user) AppState.user.balance = bal;
    const profBalEl = document.getElementById('profile-balance-value');
    if (profBalEl) profBalEl.textContent = `${bal} BYN`;
  });

  unsubscribePendingBalance = window.FirebaseModule.subscribeToPendingBalanceNotifications(uid, (items) => {
    items.forEach((item) => {
      if (!item || !item.txId) return;
      if (shownBalanceNotifications.has(item.txId)) return;
      shownBalanceNotifications.add(item.txId);

      // Показываем получателю ТО ЖЕ САМОЕ полноэкранное окно, что и у админа.
      const user = window.AppState?.user;
      const txForModal = {
        type: item.type,
        amount: item.amount,
        reason: item.reason,
        toNick: user?.nick || user?.id || 'Вы',
        balanceAfter: Number(window.AppState?.balance ?? user?.balance ?? 0)
        // requestedAmount не передаём — блок "Запрошено X — списано Y" не нужен получателю
      };
      if (typeof window.showBalanceResultModal === 'function') {
        window.showBalanceResultModal(txForModal);
      }

      window.FirebaseModule.dismissPendingBalanceNotification(uid, item.txId).catch(() => {});
    });
  });
}

function unsubscribeMyBalanceAll() {
  if (unsubscribeMyBalance) { try { unsubscribeMyBalance(); } catch (e) {} unsubscribeMyBalance = null; }
  if (unsubscribePendingBalance) { try { unsubscribePendingBalance(); } catch (e) {} unsubscribePendingBalance = null; }
  shownBalanceNotifications.clear();
}

// === БАЛАНС: подписки на балансы игроков комнаты ===
function updateRoomBalanceSubscriptions(room) {
  if (!window.FirebaseModule) return;
  if (!AppState.roomBalances) AppState.roomBalances = {};

  const currentIds = new Set(Object.keys(room?.players || {}));

  for (const [uid, unsub] of roomBalanceUnsubs.entries()) {
    if (!currentIds.has(uid)) {
      try { unsub(); } catch (e) {}
      roomBalanceUnsubs.delete(uid);
      delete AppState.roomBalances[uid];
    }
  }

  for (const uid of currentIds) {
    if (!roomBalanceUnsubs.has(uid)) {
      const unsub = window.FirebaseModule.subscribeToUserBalance(uid, (bal) => {
        if (!AppState.roomBalances) AppState.roomBalances = {};
        AppState.roomBalances[uid] = bal;
        updateAllRoomBalanceDisplays();
      });
      roomBalanceUnsubs.set(uid, unsub);
    }
  }
}

function updateAllRoomBalanceDisplays() {
  document.querySelectorAll('[data-balance-uid]').forEach((el) => {
    const uid = el.getAttribute('data-balance-uid');
    const bal = AppState.roomBalances?.[uid];
    if (bal !== undefined) el.textContent = `${bal} BYN`;
  });
}

function clearRoomBalanceSubscriptions() {
  for (const [, unsub] of roomBalanceUnsubs.entries()) {
    try { unsub(); } catch (e) {}
  }
  roomBalanceUnsubs.clear();
  AppState.roomBalances = {};
}

function showScreen(screenId, options = {}) {
  if (screenId === 'screen-eliminated') {
    if (AppState.inWaitingRoom) {
      const room = AppState.roomData;
      if (room && !AppState.isAdminView) {
        renderWaitingRoomScreen(room);
      }
      return;
    }
    if (!AppState.isCaughtNotificationShown) {
      AppState.isCaughtNotificationShown = true;
      const reasonEl = document.getElementById('eliminated-reason');
      const reason = reasonEl?.textContent || 'Вы выбыли из раунда.';
      showCaughtNotification(reason);
      return;
    }
    return;
  }

  const { isDark = false } = options;
  document.querySelectorAll('.screen').forEach((sec) => {
    sec.classList.remove('active');
  });
  const target = document.getElementById(screenId);
  if (target) {
    target.classList.add('active');
    AppState.currentScreen = screenId;
  }

  document.body.classList.toggle('dark-mode', isDark);

  const topBar = document.getElementById('top-bar');
  const leaveBtn = document.getElementById('btn-leave-room');
  const globalAdminBtn = document.getElementById('btn-global-admin');
  const showTopBar = screenId !== 'screen-auth';
  topBar?.classList.toggle('hidden', !showTopBar);

  const inRoom = Boolean(AppState.roomCode) && screenId !== 'screen-lobby';
  leaveBtn?.classList.toggle('hidden', !inRoom);

  const isAdmin = Boolean(AppState.user && AppState.user.isAdmin);
  const inAdminScreen = screenId === 'screen-admin' || screenId === 'screen-admin-devices' || AppState.isAdminView;
  if (globalAdminBtn) {
    globalAdminBtn.classList.toggle('hidden', !(isAdmin && showTopBar && !inAdminScreen));
  }
  updateAdminDevicesButton();

  if (screenId !== 'screen-game') {
    document.getElementById('game-chat-controls')?.remove();
    document.getElementById('chat-modal')?.classList.add('hidden');
    closeModeRulesModal();
  }
}
window.showScreen = showScreen;

function openAdminPanel() {
  if (!AppState.user || !AppState.user.isAdmin) return;
  AppState.isAdminView = true;
  showScreen('screen-admin', { isDark: true });
  if (window.AdminModule?.renderAdminPanel) {
    // renderAdminPanel умеет работать и без комнаты (с главного экрана):
    // тогда он всё равно загружает настройки и баланс пользователей.
    window.AdminModule.renderAdminPanel(AppState.roomData || null);
  } else if (window.AdminModule?.loadGlobalSettingsIntoPanel) {
    window.AdminModule.loadGlobalSettingsIntoPanel();
  }
}

function ensureRulesModal() {
  let modal = document.getElementById('mode-rules-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'mode-rules-modal';
  modal.className = 'hidden';
  modal.style.cssText =
    'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:2200;' +
    'display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#1a1a1a;color:#fff;border-radius:16px;width:100%;max-width:520px;max-height:80vh;display:flex;flex-direction:column;border:1px solid rgba(255,255,255,0.12);box-shadow:0 8px 40px rgba(0,0,0,0.5);position:relative;">
      <button id="btn-mode-rules-close" type="button" aria-label="Закрыть" title="Закрыть" style="position:absolute;top:8px;right:8px;background:none;border:none;color:#fff;font-size:22px;cursor:pointer;padding:6px 10px;line-height:1;">✖</button>
      <div style="padding:16px 48px 12px 20px;border-bottom:1px solid rgba(255,255,255,0.1);">
        <h3 id="mode-rules-title" style="margin:0;font-size:18px;color:#ff6a00;">Режим</h3>
      </div>
      <div id="mode-rules-body" style="padding:16px 20px 20px;overflow-y:auto;-webkit-overflow-scrolling:touch;font-size:14px;line-height:1.6;color:#eaeaea;white-space:pre-line;"></div>
    </div>
  `;
  document.body.appendChild(modal);

  document.getElementById('btn-mode-rules-close').addEventListener('click', closeModeRulesModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModeRulesModal();
  });

  return modal;
}

function openModeRulesModal() {
  const mode = AppState.roomData?.mode || 'classic';
  const rules = MODE_RULES[mode] || MODE_RULES.classic;
  ensureRulesModal();
  const titleEl = document.getElementById('mode-rules-title');
  const bodyEl = document.getElementById('mode-rules-body');
  if (titleEl) titleEl.textContent = `📜 Режим: ${rules.title}`;
  if (bodyEl) bodyEl.textContent = rules.text;
  document.getElementById('mode-rules-modal')?.classList.remove('hidden');
}
window.openModeRulesModal = openModeRulesModal;

function closeModeRulesModal() {
  document.getElementById('mode-rules-modal')?.classList.add('hidden');
}
window.closeModeRulesModal = closeModeRulesModal;

function loadSavedProfile() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PROFILE);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveProfile(profile) {
  localStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(profile));
}

function clearSavedProfile() {
  localStorage.removeItem(STORAGE_KEYS.PROFILE);
}

function validateNick(nick) {
  const clean = (nick || '').trim();
  if (!/^[a-zA-Zа-яА-ЯёЁ0-9_]{3,20}$/.test(clean)) {
    return 'Ник должен содержать от 3 до 20 символов (буквы, цифры или _).';
  }
  return null;
}

async function handleAuthSubmit(e) {
  e.preventDefault();
  const errorBox = document.getElementById('auth-error');
  errorBox.classList.add('hidden');

  const name = document.getElementById('auth-name').value.trim();
  const nick = document.getElementById('auth-nick').value.trim();
  const password = document.getElementById('auth-password').value;
  const tgRaw = document.getElementById('auth-tg').value.trim();

  if (!name) {
    return showAuthError('Введите ваше личное имя.');
  }
  const nickErr = validateNick(nick);
  if (nickErr) {
    return showAuthError(nickErr);
  }
  if (!password || password.length < 4) {
    return showAuthError('Код-пароль должен быть не короче 4 символов.');
  }

  let normalizedTg = '';
  if (tgRaw) {
    const tgCheck = window.TelegramModule.validateAndNormalizeUsername(tgRaw);
    if (!tgCheck.valid) {
      return showAuthError(tgCheck.error);
    }
    normalizedTg = tgCheck.normalized;
  }

  const passwordHash = simpleHash(password);

  let adminsVal = {};
  try {
    const adminsSnap = await firebase.database().ref('admins').once('value');
    adminsVal = adminsSnap.val() || {};
  } catch (e) {}

  const hasAdmins = Object.keys(adminsVal).length > 0;
  const isMainAdminInput = (name === 'admin_nikk' && nick === 'Николай');

  let adminUid = null;
  if (!hasAdmins && isMainAdminInput) {
    adminUid = 'admin_nikk_id';
  } else if (hasAdmins) {
    const existingUser = await window.FirebaseModule.findUserByNick(nick);
    if (existingUser && (adminsVal[existingUser.id] || existingUser.isAdmin)) {
      adminUid = existingUser.id;
    } else if (isMainAdminInput) {
      const userSnap = await firebase.database().ref('users').orderByChild('nickLower').equalTo('николай').once('value');
      if (userSnap.exists()) {
        const uVal = userSnap.val();
        const uKey = Object.keys(uVal)[0];
        if (adminsVal[uKey] || uVal[uKey]?.isAdmin) adminUid = uKey;
      }
    }
  }

  if (!hasAdmins && isMainAdminInput) {
    const userId = 'admin_nikk_id';
    const userProfile = {
      id: userId,
      name,
      nick,
      passwordHash,
      telegram: normalizedTg,
      isAdmin: true
    };
    const creationAdminId = await resolveAdminRecordId(userId, userProfile);
    await firebase.database().ref(`admins/${creationAdminId || userId}`).set({
      isAdmin: true,
      passwordHash,
      createdAt: window.FirebaseModule.serverTimestamp()
    }).catch(() => {});
    await startAdminLogin(userProfile, true);
    return;
  }

  if (adminUid || (isMainAdminInput && hasAdmins)) {
    const targetAdminId = adminUid || Object.keys(adminsVal)[0];
    const resolvedAdminId = pickLinkedAdminId(
      adminsVal,
      targetAdminId,
      { id: targetAdminId, nick, name, passwordHash },
      passwordHash
    );
    if (targetAdminId && resolvedAdminId) {
      rememberResolvedAdminRecordId(targetAdminId, resolvedAdminId, targetAdminId);
    }

    const lockRemaining = await getAdminLockoutRemaining(resolvedAdminId);
    if (lockRemaining > 0) {
      return showAuthError(`Вход заблокирован после 3 неверных попыток. Попробуйте через ${formatLockoutRemaining(lockRemaining)}.`);
    }

    let storedHash = adminsVal[resolvedAdminId]?.passwordHash;
    if (!storedHash && resolvedAdminId !== targetAdminId) {
      storedHash = adminsVal[targetAdminId]?.passwordHash;
    }
    if (!storedHash) {
      const userSnap = await firebase.database().ref(`users/${targetAdminId}`).once('value');
      storedHash = userSnap.val()?.passwordHash;
    }
    if (!storedHash && resolvedAdminId !== targetAdminId) {
      const adminUserSnap = await firebase.database().ref(`users/${resolvedAdminId}`).once('value');
      storedHash = adminUserSnap.val()?.passwordHash;
    }

    if (storedHash && storedHash !== passwordHash) {
      const lockedUntil = await recordAdminAuthFailure(resolvedAdminId);
      if (lockedUntil) {
        return showAuthError('3 неверные попытки. Вход в админку заблокирован на 15 минут.');
      }
      return showAuthError('Неверный код-пароль администратора.');
    }

    clearAdminAuthFailures(resolvedAdminId);

    const userProfile = {
      id: targetAdminId,
      name,
      nick,
      passwordHash,
      telegram: normalizedTg,
      isAdmin: true
    };
    await startAdminLogin(userProfile, false);
    return;
  }

  const existingUser = await window.FirebaseModule.findUserByNick(nick);
  const saved = loadSavedProfile();

  if (existingUser && (!saved || saved.id !== existingUser.id)) {
    if (existingUser.passwordHash !== passwordHash) {
      return showAuthError('Этот ник уже занят другим игроком или пароль неверный.');
    }
  }

  const userProfile = {
    id: existingUser?.id || saved?.id || generatePlayerId(),
    name,
    nick,
    passwordHash,
    telegram: normalizedTg,
    isAdmin: Boolean(existingUser?.isAdmin || saved?.isAdmin)
  };

  saveProfile(userProfile);
  await window.FirebaseModule.registerOrUpdateUser(userProfile);
  AppState.user = userProfile;
  try {
    await window.FirebaseModule.linkAuthUidToProfile(userProfile);
  } catch (e) {}

  subscribeToMyBalance();
  enterLobby();
}

function bufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

// Запускает админ-вход: определяет, главное это устройство или вторичное.
async function startAdminLogin(userProfile, isFirstTimeAdmin) {
  const resolved = await resolveExistingAdminRecord(userProfile.id, userProfile);
  const adminRecordId = resolved.id || getKnownAdminRecordId(userProfile);
  let node = resolved.node;

  const lockRemaining = Math.max(0, (Number(node?.lockoutUntil) || 0) - getServerNowMs());
  if (lockRemaining > 0) {
    showAuthError(`Вход заблокирован после 3 неверных попыток. Попробуйте через ${formatLockoutRemaining(lockRemaining)}.`);
    return;
  }

  const ownerDeviceId = String(node?.ownerDeviceId || '');
  const ownerDevice = ownerDeviceId ? await isThisOwnerDevice(node) : false;

  // Вход с чужого устройства — только через запрос на главное.
  if (ownerDeviceId && !ownerDevice) {
    openSecondaryDeviceLogin(userProfile, node, adminRecordId);
    return;
  }

  const needsSetup = Boolean(isFirstTimeAdmin) || !ownerDeviceId || !node?.masterCodeHash;
  runAdmin2FAAndLogin(userProfile, needsSetup, adminRecordId);
}

function runAdmin2FAAndLogin(userProfile, setupNeeded, adminRecordId) {
  const adminId = adminRecordId || getKnownAdminRecordId(userProfile);
  let modal = document.getElementById('admin-2fa-modal');
  if (modal) modal.remove();

  const hintText = setupNeeded
    ? 'Первая настройка главного устройства: привяжите биометрию и задайте резервный мастер-код. В Firebase сохранится только SHA-256 хеш мастер-кода, и эта форма больше не появится.'
    : 'Подтвердите вход биометрией этого устройства или резервным мастер-кодом.';

  modal = document.createElement('div');
  modal.id = 'admin-2fa-modal';
  modal.style.cssText =
    'position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:4000;' +
    'display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#0f172a;border-radius:20px;border:2px solid #ff6a00;max-width:420px;width:100%;padding:28px;text-align:center;color:#fff;box-shadow:0 10px 50px rgba(0,0,0,0.6);">
      <div style="font-size:56px;margin-bottom:12px;">🛡️🔐</div>
      <h2 style="color:#ff6a00;margin:0 0 8px;font-size:22px;">Двухэтапная аутентификация (2FA)</h2>
      <p style="margin:0 0 20px;font-size:14px;color:#cbd5e1;line-height:1.45;">
        ${hintText}
      </p>
      <button id="btn-admin-2fa-verify" class="btn btn-primary btn-lg btn-block" style="margin-bottom:12px;">
        ${setupNeeded ? 'Привязать биометрию и войти' : 'Подтвердить биометрию'}
      </button>
      <div style="margin-top:12px;">
        <input type="password" id="admin-fallback-code" placeholder="${setupNeeded ? 'Придумайте мастер-код (мин. 4 символа)' : 'Резервный мастер-код'}" style="padding:10px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);color:#fff;width:100%;margin-bottom:8px;text-align:center;" />
        <button id="btn-admin-fallback-submit" class="btn btn-secondary btn-sm btn-block">
          ${setupNeeded ? 'Задать мастер-код' : 'Войти по резервному коду'}
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const completeAdminLogin = async () => {
    const welcomeAudio = new Audio('admin_welcome.mp3');
    welcomeAudio.load();
    if (!sessionStorage.getItem('admin_welcomed_v1')) {
      sessionStorage.setItem('admin_welcomed_v1', '1');
      welcomeAudio.play().catch(() => {});
      window.AudioModule?.playRoleReveal?.(true);
    }

    modal.remove();
    userProfile.isAdmin = true;
    try { localStorage.removeItem(STORAGE_KEYS.ADMIN_SESSION_ID); } catch (e) {}
    saveProfile(userProfile);
    if (typeof window.FirebaseModule?.registerOrUpdateUser === 'function') {
      await window.FirebaseModule.registerOrUpdateUser(userProfile);
    }
    if (typeof firebase !== 'undefined' && firebase.database) {
      let resolvedAdminId = adminId;
      try {
        const resolved = await resolveExistingAdminRecord(adminId, userProfile);
        resolvedAdminId = resolved.id || resolvedAdminId;
      } catch (e) {}
      if (userProfile?.id) resolvedAdminRecordIds.set(userProfile.id, resolvedAdminId);
      // Важно: update, а не set — иначе затрём привязку устройства и сессии.
      await firebase.database().ref(`admins/${resolvedAdminId}`).update({
        isAdmin: true,
        passwordHash: userProfile.passwordHash,
        updatedAt: window.FirebaseModule.serverTimestamp()
      }).catch(() => {});
    }
    try {
      await window.FirebaseModule?.linkAuthUidToProfile?.(userProfile);
    } catch (e) {}

    AppState.user = userProfile;
    await refreshAdminDeviceState(userProfile.id);
    attachAdminSessionWatcher();
    startAdminDevicesWatcher();
    subscribeToMyBalance();
    enterLobby();
    openAdminPanel();
  };

  // Первичная привязка главного устройства: deviceId + секрет + WebAuthn + мастер-код.
  const applyOwnerBinding = async ({ webauthnId, masterCode }) => {
    const current = (await window.FirebaseModule.getAdminNode(adminId)) || {};
    if (current.ownerDeviceId) {
      const stillOwner = await isThisOwnerDevice(current);
      if (!stillOwner) {
        throw new Error('Привязка биометрии уже выполнена на другом устройстве. Повторная привязка запрещена.');
      }
    }

    const deviceId = current.ownerDeviceId || getOrCreateLocalDeviceId();
    let ownerSecret = '';
    try { ownerSecret = localStorage.getItem(STORAGE_KEYS.OWNER_SECRET) || ''; } catch (e) {}
    if (!ownerSecret) {
      ownerSecret = generateOwnerSecret();
      try { localStorage.setItem(STORAGE_KEYS.OWNER_SECRET, ownerSecret); } catch (e) {}
    }
    try { localStorage.setItem(STORAGE_KEYS.DEVICE_ID, deviceId); } catch (e) {}
    try { localStorage.removeItem(STORAGE_KEYS.ADMIN_SESSION_ID); } catch (e) {}

    const patch = {
      ownerDeviceId: deviceId,
      ownerSecretHash: await sha256Hex(ownerSecret),
      biometricLocked: Boolean(webauthnId),
      ownerBoundAt: Math.round(getServerNowMs()),
      updatedAt: window.FirebaseModule.serverTimestamp()
    };
    if (webauthnId) patch.webauthnId = webauthnId;
    if (masterCode && String(masterCode).length >= 4) {
      patch.masterCodeHash = await sha256Hex(masterCode);
    }
    await window.FirebaseModule.updateAdminNode(adminId, patch);
    await window.FirebaseModule.linkAuthUidToProfile?.({ ...userProfile, isAdmin: true });
    await refreshAdminDeviceState(userProfile.id);
  };

  document.getElementById('btn-admin-2fa-verify').onclick = async () => {
    try {
      if (!navigator.credentials || !window.PublicKeyCredential) {
        throw new Error('WebAuthn не поддерживается на этом устройстве. Задайте мастер-код.');
      }

      const challenge = new Uint8Array(32);
      window.crypto.getRandomValues(challenge);
      const userIdBytes = new TextEncoder().encode(userProfile.id);

      let node = null;
      try {
        node = await window.FirebaseModule.getAdminNode(adminId);
      } catch (e) {}
      const storedWebauthnId = node?.webauthnId || null;

      if (!storedWebauthnId) {
        if (node?.ownerDeviceId && !(await isThisOwnerDevice(node))) {
          throw new Error('Привязка биометрии уже выполнена на другом устройстве. Повторная привязка запрещена.');
        }
        // Новый мастер-код запрашиваем ТОЛЬКО при первой настройке.
        // Если мастер-код уже задан, повторную форму не показываем.
        let masterCode = '';
        if (setupNeeded) {
          const masterCodeInput = document.getElementById('admin-fallback-code');
          masterCode = (masterCodeInput?.value || '').trim();
          if (!masterCode || masterCode.length < 4) {
            window.showToast('Задайте мастер-код не короче 4 символов', 'error');
            return;
          }
        }

        const credential = await navigator.credentials.create({
          publicKey: {
            challenge,
            rp: { name: "Flash Park Arena", id: window.location.hostname || "localhost" },
            user: {
              id: userIdBytes,
              name: userProfile.nick || userProfile.id,
              displayName: userProfile.name || userProfile.nick || userProfile.id
            },
            pubKeyCredParams: [{ alg: -7, type: "public-key" }, { alg: -257, type: "public-key" }],
            timeout: 60000,
            attestation: "none"
          }
        });
        const rawIdB64 = bufferToBase64(credential.rawId);
        await applyOwnerBinding({ webauthnId: rawIdB64, masterCode });
        await completeAdminLogin();
        return;
      }

      const credIdBuffer = base64ToBuffer(storedWebauthnId);
      await navigator.credentials.get({
        publicKey: {
          challenge,
          allowCredentials: [{
            id: credIdBuffer,
            type: "public-key"
          }],
          timeout: 60000
        }
      });

      clearAdminAuthFailures(adminId);
      await completeAdminLogin();
    } catch (e) {
      console.warn('[2FA WebAuthn] failed or unsupported:', e);
      const message = e && /Привязка биометрии/.test(String(e.message || ''))
        ? e.message
        : 'Биометрия не прошла или отменена. Используйте резервный мастер-код.';
      window.showToast(message, 'error');
    }
  };

  document.getElementById('btn-admin-fallback-submit').onclick = async () => {
    const codeInput = document.getElementById('admin-fallback-code');
    const code = (codeInput?.value || '').trim();
    if (!code) {
      window.showToast('Введите мастер-код', 'error');
      return;
    }

    const node = await window.FirebaseModule.getAdminNode(adminId);

    // Форма создания мастер-кода показывается только один раз: если хеш уже
    // сохранён в Firebase, введённый код проверяем как обычный мастер-код.
    if (setupNeeded && !node?.masterCodeHash) {
      if (code.length < 4) {
        window.showToast('Мастер-код должен быть не короче 4 символов', 'error');
        return;
      }
      try {
        if (node?.ownerDeviceId && !(await isThisOwnerDevice(node))) {
          window.showToast('Привязка уже выполнена на другом устройстве', 'error');
          return;
        }
        await applyOwnerBinding({ webauthnId: node?.webauthnId || null, masterCode: code });
        await completeAdminLogin();
      } catch (e) {
        console.warn('[2FA master-code setup] error:', e);
        window.showToast('Не удалось задать мастер-код', 'error');
      }
      return;
    }

    if (!node?.masterCodeHash) {
      window.showToast('Мастер-код ещё не задан на главном устройстве', 'error');
      return;
    }

    const hash = await sha256Hex(code);
    if (hash === node.masterCodeHash) {
      clearAdminAuthFailures(adminId);
      await completeAdminLogin();
      return;
    }

    const lockedUntil = await recordAdminAuthFailure(adminId);
    if (lockedUntil) {
      modal.remove();
      showAuthError('3 неверные попытки. Вход в админку заблокирован на 15 минут.');
    } else {
      window.showToast('Неверный мастер-код', 'error');
    }
  };
}

// Вход с вторичного устройства: мастер-код → pendingLogin → ожидание главного.
function openSecondaryDeviceLogin(userProfile, node, adminRecordId) {
  const adminId = adminRecordId || getKnownAdminRecordId(userProfile);
  if (userProfile?.id && adminId) resolvedAdminRecordIds.set(userProfile.id, adminId);
  let modal = document.getElementById('admin-secondary-modal');
  if (modal) modal.remove();

  const lockRemaining = Math.max(0, (Number(node?.lockoutUntil) || 0) - getServerNowMs());
  let blockedMessage = '';
  if (node?.freezeNewLogins === true) {
    blockedMessage = 'Вход с новых устройств заморожен на главном устройстве.';
  } else if (lockRemaining > 0) {
    blockedMessage = `Вход заблокирован после неверных попыток. Попробуйте через ${formatLockoutRemaining(lockRemaining)}.`;
  } else if (node?.pendingLogin) {
    blockedMessage = 'На главном устройстве уже есть активный запрос на подтверждение входа.';
  } else if (!node?.masterCodeHash) {
    blockedMessage = 'На главном устройстве ещё не задан резервный мастер-код. Войдите с главного телефона.';
  }

  modal = document.createElement('div');
  modal.id = 'admin-secondary-modal';
  modal.style.cssText =
    'position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:4000;' +
    'display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#0f172a;border-radius:20px;border:2px solid #00a8ff;max-width:420px;width:100%;padding:28px;text-align:center;color:#fff;box-shadow:0 10px 50px rgba(0,0,0,0.6);">
      <div style="font-size:56px;margin-bottom:12px;">📱🔐</div>
      <h2 style="color:#00a8ff;margin:0 0 8px;font-size:22px;">Новое устройство</h2>
      <p style="margin:0 0 20px;font-size:14px;color:#cbd5e1;line-height:1.45;">
        ${blockedMessage || 'Введите резервный мастер-код, заданный на главном устройстве. Запрос на вход отправится на подтверждение.'}
      </p>
      ${blockedMessage ? `
        <button id="btn-admin-secondary-close" class="btn btn-primary btn-block">Понятно</button>
      ` : `
        <input type="password" id="admin-secondary-master" placeholder="Резервный мастер-код" style="padding:10px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);color:#fff;width:100%;margin-bottom:10px;text-align:center;" />
        <button id="btn-admin-secondary-request" class="btn btn-primary btn-block" style="margin-bottom:8px;">Отправить запрос на вход</button>
        <button id="btn-admin-secondary-cancel" class="btn btn-ghost btn-block">Отмена</button>
      `}
    </div>
  `;
  document.body.appendChild(modal);

  document.getElementById('btn-admin-secondary-close')?.addEventListener('click', () => modal.remove());
  document.getElementById('btn-admin-secondary-cancel')?.addEventListener('click', () => modal.remove());

  const requestBtn = document.getElementById('btn-admin-secondary-request');
  if (!requestBtn) return;

  requestBtn.onclick = async () => {
    const input = document.getElementById('admin-secondary-master');
    const code = (input?.value || '').trim();
    if (!code) {
      window.showToast('Введите мастер-код', 'error');
      return;
    }

    let resolvedAuth = { id: '', node: null };
    try {
      resolvedAuth = await resolveExistingAdminRecord(
        getKnownAdminRecordId(userProfile) || adminId || userProfile?.id || '',
        userProfile
      );
    } catch (e) {}
    let targetAdminId = String(
      resolvedAuth.id
      || getKnownAdminRecordId(userProfile)
      || adminId
      || userProfile?.id
      || FALLBACK_ADMIN_RECORD_IDS[0]
    ).trim();
    if (!targetAdminId) targetAdminId = FALLBACK_ADMIN_RECORD_IDS[0];
    if (userProfile?.id) resolvedAdminRecordIds.set(userProfile.id, targetAdminId);

    let fresh = resolvedAuth.node;
    if (!fresh) {
      fresh = await getAdminNodeSafe(targetAdminId);
    }
    if (!fresh) {
      // Последняя попытка: вдруг запись уже доступна под каноническим ключом.
      const retry = await resolveExistingAdminRecord(targetAdminId, userProfile);
      if (retry.node) {
        targetAdminId = retry.id || targetAdminId;
        fresh = retry.node;
        if (userProfile?.id) resolvedAdminRecordIds.set(userProfile.id, targetAdminId);
      }
    }
    if (!fresh) {
      window.showToast('Запись администратора ещё не настроена в базе. Войдите с главного устройства.', 'error');
      return;
    }
    if (fresh.freezeNewLogins === true) {
      window.showToast('Вход с новых устройств заморожен', 'error');
      return;
    }
    if (Number(fresh.lockoutUntil) > getServerNowMs()) {
      window.showToast('Вход временно заблокирован', 'error');
      return;
    }
    if (fresh.pendingLogin) {
      window.showToast('На главном устройстве уже есть запрос на подтверждение', 'error');
      return;
    }
    if (!fresh.masterCodeHash) {
      window.showToast('Мастер-код ещё не задан на главном устройстве', 'error');
      return;
    }

    const hash = await sha256Hex(code);
    if (hash !== fresh.masterCodeHash) {
      const lockedUntil = await recordAdminAuthFailure(targetAdminId);
      if (lockedUntil) {
        modal.remove();
        showAuthError('3 неверные попытки. Вход в админку заблокирован на 15 минут.');
      } else {
        window.showToast('Неверный мастер-код', 'error');
      }
      return;
    }

    const deviceId = getOrCreateLocalDeviceId();
    const info = getDeviceDescriptor();
    let authUid = '';
    try {
      const fbUser = await window.FirebaseModule?.ensureAnonymousAuth?.();
      authUid = fbUser?.uid || '';
    } catch (e) {}

    const sessionId = 'sess_' + Math.random().toString(36).slice(2, 10) + Math.round(getServerNowMs()).toString(36);
    const pendingLogin = {
      sessionId,
      deviceId,
      deviceName: info.deviceName,
      os: info.os,
      browser: info.browser,
      authUid,
      createdAt: Math.round(getServerNowMs())
    };

    requestBtn.disabled = true;
    let result = await window.FirebaseModule.createAdminPendingLogin(targetAdminId, pendingLogin);
    if (result && !result.ok && result.reason === 'notfound') {
      const retryAuth = await resolveExistingAdminRecord(targetAdminId, userProfile);
      if (retryAuth.node && retryAuth.id && retryAuth.id !== targetAdminId) {
        targetAdminId = retryAuth.id;
        if (userProfile?.id) resolvedAdminRecordIds.set(userProfile.id, targetAdminId);
        result = await window.FirebaseModule.createAdminPendingLogin(targetAdminId, pendingLogin);
      }
    }
    requestBtn.disabled = false;

    if (!result || !result.ok) {
      const reasons = {
        frozen: 'Вход с новых устройств заморожен на главном устройстве',
        locked: 'Вход временно заблокирован',
        pending: 'На главном устройстве уже есть запрос на подтверждение',
        notfound: 'Не удалось отправить запрос на вход. Попробуйте войти с главного устройства.'
      };
      window.showToast(result?.message || reasons[result?.reason] || 'Не удалось отправить запрос на вход', 'error');
      return;
    }

    showWaitingForDeviceApproval(userProfile, sessionId, modal, targetAdminId);
  };
}

function showWaitingForDeviceApproval(userProfile, sessionId, modal, adminRecordId) {
  if (!modal) return;
  const adminId = adminRecordId || getKnownAdminRecordId(userProfile);

  modal.innerHTML = `
    <div style="background:#0f172a;border-radius:20px;border:2px solid #00a8ff;max-width:420px;width:100%;padding:28px;text-align:center;color:#fff;box-shadow:0 10px 50px rgba(0,0,0,0.6);">
      <div style="font-size:56px;margin-bottom:12px;">⏳</div>
      <h2 style="color:#00a8ff;margin:0 0 8px;font-size:22px;">Ожидание подтверждения</h2>
      <p style="margin:0 0 20px;font-size:14px;color:#cbd5e1;line-height:1.45;">
        Запрос отправлен на главное устройство. Подтвердите вход в разделе «📱 Устройства» на главном телефоне администратора.
      </p>
      <button id="btn-admin-secondary-cancel-wait" class="btn btn-ghost btn-block">Отмена</button>
    </div>
  `;

  let sessionOff = null;
  let pendingOff = null;
  let finished = false;

  const cleanup = () => {
    if (sessionOff) { try { sessionOff(); } catch (e) {} sessionOff = null; }
    if (pendingOff) { try { pendingOff(); } catch (e) {} pendingOff = null; }
  };

  sessionOff = window.FirebaseModule.subscribeToAdminSession(adminId, sessionId, async (session) => {
    if (finished || !session) return;
    finished = true;
    cleanup();
    try {
      if (session.deviceId) localStorage.setItem(STORAGE_KEYS.DEVICE_ID, session.deviceId);
      localStorage.setItem(STORAGE_KEYS.ADMIN_SESSION_ID, sessionId);
    } catch (e) {}
    modal.remove();
    await completeSecondaryAdminLogin(userProfile);
  });

  pendingOff = window.FirebaseModule.subscribeToAdminNode(adminId, (node) => {
    if (finished) return;
    if (node && node.pendingLogin) return;
    // Запрос исчез: либо одобрен (сессия придёт отдельным событием), либо отклонён.
    setTimeout(() => {
      if (finished) return;
      finished = true;
      cleanup();
      modal.remove();
      showAuthError('Запрос на вход отклонён главным устройством или сброшен.');
    }, 1500);
  });

  document.getElementById('btn-admin-secondary-cancel-wait').onclick = () => {
    if (finished) return;
    finished = true;
    cleanup();
    modal.remove();
    window.showToast('Запрос на вход отменён');
  };
}

async function completeSecondaryAdminLogin(userProfile) {
  userProfile.isAdmin = true;
  saveProfile(userProfile);
  try {
    await window.FirebaseModule.registerOrUpdateUser(userProfile);
  } catch (e) {}
  try {
    await window.FirebaseModule?.linkAuthUidToProfile?.(userProfile);
  } catch (e) {}
  AppState.user = userProfile;
  await refreshAdminDeviceState(userProfile.id);
  attachAdminSessionWatcher();
  startAdminDevicesWatcher();
  subscribeToMyBalance();
  enterLobby();
  openAdminPanel();
  window.showToast('Вход подтверждён главным устройством', 'success');
}

function showAuthError(msg) {
  const errorBox = document.getElementById('auth-error');
  errorBox.textContent = msg;
  errorBox.classList.remove('hidden');
}

function getServerNowMs() {
  if (window.FirebaseModule && typeof window.FirebaseModule.serverNow === 'function') {
    return window.FirebaseModule.serverNow();
  }
  return Date.now();
}

function enterLobby() {
  AppState.isAdminView = false;
  const u = AppState.user || {};
  const nick = String(u.nick || 'Игрок');
  document.getElementById('lobby-avatar').textContent = nick.slice(0, 2).toUpperCase();
  document.getElementById('lobby-nick').textContent = nick;
  document.getElementById('lobby-tg').textContent = u.telegram || '@telegram не указан';
  document.getElementById('lobby-admin-badge').classList.toggle('hidden', !u.isAdmin);
  document.getElementById('btn-lobby-admin').classList.toggle('hidden', !u.isAdmin);

  ensureLobbyExtras();

  showScreen('screen-lobby', { isDark: false });
}
window.enterLobby = enterLobby;

function ensureLobbyExtras() {
  const lobbyScreen = document.getElementById('screen-lobby');
  if (!lobbyScreen) return;
  if (document.getElementById('lobby-bottom-extras')) return;

  const actionsContainer = lobbyScreen.querySelector('.lobby-actions') || lobbyScreen;

  const extras = document.createElement('div');
  extras.id = 'lobby-bottom-extras';
  extras.style.cssText = 'display:flex;gap:20px;justify-content:center;margin-top:24px;flex-wrap:wrap;';

  const btnStyle =
    'width:88px;height:88px;border-radius:50%;border:2px solid #ff6a00;' +
    'background:rgba(255,106,0,0.08);color:#ff6a00;font-size:28px;cursor:pointer;' +
    'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;' +
    'transition:transform 0.15s ease;padding:0;';

  extras.innerHTML = `
    <button id="btn-open-achievements" style="${btnStyle}" title="Достижения">
      <span>🏆</span>
      <span style="font-size:10px;font-weight:700;">ДОСТИЖЕНИЯ</span>
    </button>
    <button id="btn-open-friends" style="${btnStyle}" title="Друзья">
      <span>👥</span>
      <span style="font-size:10px;font-weight:700;">ДРУЗЬЯ</span>
    </button>
    <button id="btn-open-profile" style="${btnStyle}" title="Профиль">
      <span>👤</span>
      <span style="font-size:10px;font-weight:700;">ПРОФИЛЬ</span>
    </button>
  `;

  actionsContainer.appendChild(extras);

  document.getElementById('btn-open-achievements').addEventListener('click', openAchievementsScreen);
  document.getElementById('btn-open-friends').addEventListener('click', () => {
    window.FriendsModule?.openFriendsScreen?.();
  });
  document.getElementById('btn-open-profile').addEventListener('click', openProfileScreen);
}

function ensureDynamicScreen(id, html) {
  if (document.getElementById(id)) return document.getElementById(id);
  const sec = document.createElement('section');
  sec.id = id;
  sec.className = 'screen';
  sec.innerHTML = html;
  document.getElementById('app').appendChild(sec);
  return sec;
}
window.ensureDynamicScreen = ensureDynamicScreen;

function ensureCaughtScreen() {
  const sec = ensureDynamicScreen('screen-caught', `
    <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;width:100%;padding:24px;text-align:center;box-sizing:border-box;background:#0f0f0f;color:#fff;">
      <div style="font-size:96px;line-height:1;margin-bottom:18px;filter:drop-shadow(0 0 18px rgba(231,76,60,0.45));">💀</div>
      <h2 style="font-size:34px;font-weight:800;margin-bottom:12px;color:#e74c3c;">Тебя поймали!</h2>
      <p id="caught-reason" style="font-size:15px;max-width:420px;margin-bottom:24px;color:#cfcfcf;">Пойман искателем.</p>
      <p style="font-size:14px;color:#9a9a9a;">Переход в комнату ожидания через <span id="caught-countdown">3</span> с...</p>
    </div>
  `);
  sec.style.background = '#0f0f0f';
  sec.style.color = '#fff';
  return sec;
}

function showCaughtNotification(reason) {
  ensureCaughtScreen();
  const reasonEl = document.getElementById('caught-reason');
  const countdownEl = document.getElementById('caught-countdown');

  const r = String(reason || '').trim();
  const genericReasons = ['', 'Вы выбыли из раунда.'];
  if (reasonEl) {
    reasonEl.textContent = genericReasons.includes(r) ? 'Пойман искателем.' : r;
  }
  if (countdownEl) countdownEl.textContent = '3';

  showScreen('screen-caught', { isDark: true });

  let remaining = 3;
  const timer = setInterval(() => {
    remaining -= 1;
    if (countdownEl) countdownEl.textContent = String(Math.max(remaining, 0));
    if (remaining <= 0) clearInterval(timer);
  }, 1000);

  setTimeout(() => {
    clearInterval(timer);
    // Если раунд уже закончился/сменился, не переводим игрока в «комнату ожидания».
    if (!AppState.roomData || AppState.roomData.status !== 'playing') return;
    AppState.inWaitingRoom = true;
    if (AppState.isAdminView) return;
    const room = AppState.roomData;
    if (room && room.status === 'playing') {
      renderWaitingRoomScreen(room);
    }
  }, 3000);
}

function ensureWaitingRoomScreen() {
  const screen = ensureDynamicScreen('screen-waiting-room', `
    <div class="screen-header-row" style="padding:12px 0;">
      <button id="btn-waiting-room-leave" class="btn btn-ghost btn-sm" style="color:#fff;border-color:rgba(255,255,255,0.25);">Покинуть комнату</button>
      <h2 style="color:#fff;">⏳ Комната ожидания</h2>
    </div>
    <div class="card" style="margin-bottom:12px;background:#1a1a1a;color:#fff;border:1px solid rgba(255,255,255,0.1);">
      <h3 style="margin-bottom:8px;font-size:15px;color:#fff;">Кто в комнате ожидания</h3>
      <div id="waiting-room-players" style="display:flex;flex-wrap:wrap;gap:6px;"></div>
    </div>
    <div class="card" style="background:#1a1a1a;color:#fff;border:1px solid rgba(255,255,255,0.1);">
      <h3 style="margin-bottom:8px;font-size:15px;color:#fff;">💬 Общий чат</h3>
      <div id="waiting-room-chat" style="max-height:280px;overflow-y:auto;-webkit-overflow-scrolling:touch;border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:8px;margin-bottom:10px;min-height:120px;font-size:14px;background:#111;color:#fff;"></div>
      <div style="display:flex;gap:8px;">
        <input id="waiting-room-chat-input" type="text" placeholder="Сообщение..." maxlength="300" style="flex:1;padding:8px;border:1px solid rgba(255,255,255,0.2);border-radius:8px;outline:none;background:#111;color:#fff;" />
        <button id="btn-waiting-room-chat-send" class="btn btn-primary btn-sm">Отправить</button>
      </div>
    </div>
  `);
  screen.style.background = '#0f0f0f';
  screen.style.color = '#fff';

  if (!screen.dataset.bound) {
    screen.dataset.bound = '1';
    document.getElementById('btn-waiting-room-leave').addEventListener('click', () => {
      AppState.inWaitingRoom = false;
      AppState.isCaughtNotificationShown = false;
      leaveCurrentRoom();
    });
    document.getElementById('btn-waiting-room-chat-send').addEventListener('click', handleSendWaitingRoomChat);
    document.getElementById('waiting-room-chat-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleSendWaitingRoomChat();
    });
  }
  return screen;
}

function renderWaitingRoomScreen(room) {
  ensureWaitingRoomScreen();
  showScreen('screen-waiting-room', { isDark: true });

  const playersEl = document.getElementById('waiting-room-players');
  if (playersEl) {
    const caught = Object.entries(room?.players || {})
      .filter(([, p]) => p && p.status === 'eliminated')
      .map(([id, p]) => ({ ...p, id: p.id || id }));
    if (caught.length === 0) {
      playersEl.innerHTML = '<span style="color:#9a9a9a;">Пока никого.</span>';
    } else {
      playersEl.innerHTML = caught.map((p) =>
        `<span style="padding:4px 10px;border-radius:6px;background:rgba(255,255,255,0.08);color:#fff;font-size:13px;">${escapeHtml(p.nick || p.id)}</span>`
      ).join('');
    }
  }

  renderWaitingRoomChatMessages();
}

function renderWaitingRoomChatMessages() {
  const container = document.getElementById('waiting-room-chat');
  if (!container) return;

  const messages = Object.entries(window.AppState?.roomData?.waitingRoom?.chat || {})
    .map(([key, val]) => ({ ...(val || {}), _key: key }))
    .sort((a, b) => {
      const ta = Number(a.timestamp || a.at) || 0;
      const tb = Number(b.timestamp || b.at) || 0;
      if (ta !== tb) return ta - tb;
      return String(a._key).localeCompare(String(b._key));
    });

  if (!messages.length) {
    container.innerHTML = '<p style="text-align:center;padding:16px;color:#9a9a9a;">Нет сообщений</p>';
    return;
  }

  container.innerHTML = messages.map((m) => {
    const msgTs = Number(m.timestamp || m.at) || 0;
    const time = msgTs
      ? new Date(msgTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '';
    return `
      <div style="margin-bottom:8px;padding:6px 8px;background:rgba(255,255,255,0.06);border-radius:6px;color:#fff;">
        <div style="font-size:12px;color:#cfcfcf;margin-bottom:2px;">
          <strong style="color:#ff8c42;">${escapeHtml(m.senderNick || '?')}${m.isAdmin ? ' 🛡️' : ''}</strong>
          <span style="margin-left:8px;font-size:11px;">${time}</span>
        </div>
        <div style="font-size:14px;color:#fff;word-wrap:break-word;">${escapeHtml(m.text || '')}</div>
      </div>
    `;
  }).join('');

  container.scrollTop = container.scrollHeight;
}

async function handleSendWaitingRoomChat() {
  const input = document.getElementById('waiting-room-chat-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const code = AppState.roomCode;
  const user = AppState.user;
  if (!code || !user) return;

  const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const ts = window.FirebaseModule?.serverTimestamp?.() || Date.now();
  const msg = {
    id: msgId,
    senderId: user.id,
    senderNick: user.nick || 'Игрок',
    isAdmin: Boolean(user.isAdmin),
    text: text.slice(0, 300),
    timestamp: ts
  };

  input.value = '';
  try {
    await window.FirebaseModule.updateRoomFields(code, {
      [`waitingRoom/chat/${msgId}`]: msg
    });
  } catch (e) {
    console.error('[waiting room chat] error:', e);
  }
}

async function loadUserStats(uid) {
  if (!uid) return {};
  try {
    if (typeof firebase !== 'undefined' && firebase.database) {
      const snap = await firebase.database().ref(`users/${uid}/stats`).once('value');
      return snap.val() || {};
    }
  } catch (e) {
    console.error('[loadUserStats] error:', e);
  }
  return {};
}

async function openProfileScreen() {
  ensureDynamicScreen('screen-profile', `
    <div class="screen-header-row">
      <button id="btn-profile-back" class="btn btn-ghost btn-sm">← Назад</button>
      <h2>👤 Профиль</h2>
    </div>
    <div id="profile-content"><p class="hint">Загрузка...</p></div>
  `);

  showScreen('screen-profile', { isDark: false });
  document.getElementById('btn-profile-back').onclick = () => enterLobby();

  await renderProfileContent();
}

async function renderProfileContent() {
  const content = document.getElementById('profile-content');
  if (!content) return;
  const uid = AppState.user?.id;
  const stats = uid ? await loadUserStats(uid) : {};
  const games = stats.gamesPlayed || 0;
  const wins = stats.wins || 0;
  const losses = stats.losses || 0;
  const winrate = games > 0 ? Math.round((wins / games) * 100) : 0;
  const balance = AppState.user?.balance ?? AppState.balance ?? 0;

  const statRow = (label, value, color) => `
    <div style="padding:12px;background:rgba(0,0,0,0.03);border-radius:10px;border:1px solid rgba(0,0,0,0.08);">
      <div style="font-size:12px;opacity:0.7;">${label}</div>
      <div style="font-size:22px;font-weight:800;color:${color || 'inherit'};">${value}</div>
    </div>
  `;

  content.innerHTML = `
    <div class="card">
      <div style="display:flex;align-items:center;gap:14px;margin-bottom:16px;">
        <div class="avatar" style="width:56px;height:56px;font-size:20px;">${(AppState.user?.nick || 'U').slice(0, 2).toUpperCase()}</div>
        <div>
          <div style="font-size:20px;font-weight:800;">${escapeHtml(AppState.user?.nick || 'Игрок')}</div>
          <div class="hint">${escapeHtml(AppState.user?.telegram || '@telegram не указан')}</div>
        </div>
      </div>
      <div style="padding:14px;background:linear-gradient(135deg,rgba(234,179,8,0.12),rgba(255,106,0,0.12));border-radius:12px;border:1px solid rgba(234,179,8,0.35);margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;">
        <span style="font-size:14px;font-weight:700;">💰 Баланс</span>
        <span id="profile-balance-value" style="font-size:22px;font-weight:900;color:#eab308;">${balance} BYN</span>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        ${statRow('Винрейт', winrate + '%', '#2ecc71')}
        ${statRow('Всего игр', games)}
        ${statRow('Был Водой', stats.seekerGames || 0, '#e74c3c')}
        ${statRow('Побед как Вода', stats.seekerWins || 0, '#e74c3c')}
        ${statRow('Побед как Прячущийся', stats.hiderWins || 0, '#2ecc71')}
        ${statRow('Проигрышей', losses, '#e67e22')}
        ${statRow('Лучшая серия (прячущийся)', stats.hiderWinStreak || 0, '#9b59b6')}
        ${statRow('Макс. прятки', formatHidingTime(stats.maxHidingTimeSec || 0), '#3498db')}
      </div>
    </div>
  `;
}

function formatHidingTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}м ${r}с`;
}

async function openAchievementsScreen() {
  ensureDynamicScreen('screen-achievements', `
    <div class="screen-header-row">
      <button id="btn-achievements-back" class="btn btn-ghost btn-sm">← Назад</button>
      <h2>🏆 Достижения</h2>
    </div>
    <div id="achievements-content"><p class="hint">Загрузка...</p></div>
  `);

  showScreen('screen-achievements', { isDark: false });
  document.getElementById('btn-achievements-back').onclick = () => enterLobby();

  await renderAchievementsContent();
}

async function renderAchievementsContent() {
  const content = document.getElementById('achievements-content');
  if (!content) return;
  const uid = AppState.user?.id;
  const stats = uid ? await loadUserStats(uid) : {};
  const achieved = stats.achievements || {};

  const grouped = { common: [], rare: [], epic: [], legendary: [] };
  ACHIEVEMENTS.forEach((ach) => {
    if (grouped[ach.rarity]) grouped[ach.rarity].push(ach);
  });

  const rarityNames = {
    common: '⚪ Обычные',
    rare: '🔵 Редкие',
    epic: '🟣 Эпические',
    legendary: '🟡 Легендарные'
  };

  let html = '';
  ['common', 'rare', 'epic', 'legendary'].forEach((rarity) => {
    if (!grouped[rarity].length) return;
    html += `<div class="card" style="margin-bottom:16px;">`;
    html += `<h3 style="margin-bottom:12px;">${rarityNames[rarity]}</h3>`;
    grouped[rarity].forEach((ach) => {
      const progress = Math.round(ach.progress(stats) * 100);
      const isUnlocked = Boolean(achieved[ach.id]) || progress >= 100;
      const cur = ach.current(stats);
      const maxVal = ach.max;
      const isTime = ach.id === 'stealthy' || ach.id === 'ninja';
      const curLabel = isTime ? formatHidingTime(cur) : cur;
      const maxLabel = isTime ? formatHidingTime(maxVal) : maxVal;

      html += `
        <div style="padding:12px;margin-bottom:10px;border-radius:10px;border:2px solid ${ach.color}${isUnlocked ? '' : '44'};background:${isUnlocked ? ach.color + '14' : 'transparent'};">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div style="flex:1;">
              <div style="font-weight:800;font-size:15px;color:${ach.color};">
                ${ach.icon} ${ach.name}
                ${isUnlocked ? ' ✅' : ''}
              </div>
              <div class="hint" style="margin-top:4px;">${ach.desc}</div>
            </div>
            <div style="font-size:12px;opacity:0.7;white-space:nowrap;">${curLabel} / ${maxLabel}</div>
          </div>
          <div style="margin-top:10px;height:10px;background:rgba(0,0,0,0.08);border-radius:6px;overflow:hidden;">
            <div style="height:100%;width:${progress}%;background:${ach.color};transition:width 0.5s ease;"></div>
          </div>
          <div style="font-size:11px;opacity:0.6;margin-top:4px;text-align:right;">${progress}%</div>
        </div>
      `;
    });
    html += `</div>`;
  });

  content.innerHTML = html || '<p class="hint">Пока нет доступных достижений.</p>';
}

async function handleGameEndedStats(room) {
  if (!room || !room.lastGameEndedAt) return;
  const stored = Number(localStorage.getItem(STORAGE_KEYS.LAST_PROCESSED_END)) || 0;
  if (room.lastGameEndedAt <= stored) return;
  localStorage.setItem(STORAGE_KEYS.LAST_PROCESSED_END, String(room.lastGameEndedAt));

  const uid = AppState.user?.id;
  if (!uid) return;
  const player = room.players?.[uid] || Object.values(room.players || {}).find((p) => p && p.id === uid);
  if (!player) return;

  const winner = room.lastGameWinner;
  if (!winner) return;

  const statsRef = firebase.database().ref(`users/${uid}/stats`);
  let stats = {};
  try {
    const snap = await statsRef.once('value');
    stats = snap.val() || {};
  } catch (e) {
    stats = {};
  }

  const role = player.role;
  const isSeekerSide = role === 'seeker' || role === 'zombie';
  const isHiderSide = role === 'hider';
  const didWin = (winner === 'hider' && isHiderSide) || (winner === 'seeker' && isSeekerSide);
  const didLose = (winner === 'hider' && isSeekerSide) || (winner === 'seeker' && isHiderSide);

  stats.gamesPlayed = (stats.gamesPlayed || 0) + 1;
  if (isSeekerSide) stats.seekerGames = (stats.seekerGames || 0) + 1;
  else if (isHiderSide) stats.hiderGames = (stats.hiderGames || 0) + 1;

  if (didWin) {
    stats.wins = (stats.wins || 0) + 1;
    if (isSeekerSide) stats.seekerWins = (stats.seekerWins || 0) + 1;
    if (isHiderSide) {
      stats.hiderWins = (stats.hiderWins || 0) + 1;
      stats.hiderWinStreak = (stats.hiderWinStreak || 0) + 1;
    } else {
      stats.hiderWinStreak = 0;
    }
  } else if (didLose) {
    stats.losses = (stats.losses || 0) + 1;
    if (isHiderSide) stats.hiderWinStreak = 0;
  }

  if (isHiderSide && player.status === 'alive') {
    const nowMs = getServerNowMs();
    // Начало раунда — серверное время (roundStartedAt), а не локальные часы.
    const roundStart = room.roundStartedAt || room.hideUntil || room.startTime || nowMs;
    const hideTime = Math.max(0, Math.floor((nowMs - roundStart) / 1000));
    if (hideTime > (stats.maxHidingTimeSec || 0)) {
      stats.maxHidingTimeSec = hideTime;
    }
  }

  const newAchievements = [];
  const achState = stats.achievements || {};
  ACHIEVEMENTS.forEach((ach) => {
    if (!achState[ach.id] && ach.progress(stats) >= 1) {
      achState[ach.id] = { unlockedAt: getServerNowMs() };
      newAchievements.push(ach);
    }
  });
  stats.achievements = achState;

  try {
    await statsRef.update(stats);
  } catch (e) {
    console.error('[stats update] error:', e);
    return;
  }

  newAchievements.forEach((ach) => {
    window.AudioModule?.playAchievementSound?.();
    showToast(`🏆 Получено достижение: ${ach.name}!`);
  });
}
window.handleGameEndedStats = handleGameEndedStats;

async function openCreateRoom() {
  const code = generateRoomCode(6);
  const maxPlayers = Number(document.getElementById('room-max-players').value) || 8;
  const mode = document.getElementById('room-mode').value || 'classic';

  // Новые комнаты всегда стартуют с глобальных настроек админа из БД.
  let settings;
  try {
    settings = await window.FirebaseModule.getGlobalSettings();
  } catch (e) {
    console.warn('[create room] failed to load global settings:', e);
    settings = { ...window.FirebaseModule.DEFAULT_GLOBAL_SETTINGS };
  }

  const initialRoom = {
    code,
    hostId: AppState.user.id,
    maxPlayers,
    mode,
    status: 'waiting',
    rolesGenerated: false,
    createdAt: window.FirebaseModule.serverTimestamp(),
    roundStartedAt: null,
    lastChaosAt: null,
    hideUntil: null,
    signalDurationSeconds: settings.signalDurationSeconds,
    settings,
    callRequest: null,
    players: {
      [AppState.user.id]: buildPlayerRoomPayload(AppState.user, 'hider')
    }
  };

  await window.FirebaseModule.createRoom(code, initialRoom);
  attachToRoom(code, 'screen-create-room');
}

function buildPlayerRoomPayload(user, role = 'hider') {
  return {
    id: user.id,
    nick: user.nick,
    telegram: user.telegram || '',
    isAdmin: Boolean(user.isAdmin),
    role,
    status: 'alive',
    eliminatedReason: '',
    joinedAt: Math.round(getServerNowMs()),
    online: true
  };
}

async function joinRoomByCode(rawCode) {
  const errEl = document.getElementById('lobby-error');
  errEl.classList.add('hidden');

  const code = (rawCode || '').trim().toUpperCase();
  if (code.length !== 6) {
    errEl.textContent = 'Код комнаты должен состоять из 6 символов.';
    errEl.classList.remove('hidden');
    return;
  }

  const room = await window.FirebaseModule.getRoomOnce(code);
  if (!room) {
    errEl.textContent = 'Комната с таким кодом не найдена.';
    errEl.classList.remove('hidden');
    return;
  }

  const playersCount = Object.keys(room.players || {}).length;
  const alreadyInside = Boolean(room.players && room.players[AppState.user.id]);
  if (!alreadyInside && playersCount >= (room.maxPlayers || 20)) {
    errEl.textContent = 'В комнате уже максимальное количество игроков.';
    errEl.classList.remove('hidden');
    return;
  }

  await window.FirebaseModule.addPlayerToRoom(
    code,
    AppState.user.id,
    buildPlayerRoomPayload(AppState.user, 'hider')
  );

  const nextScreen = room.status === 'playing' || room.status === 'roulette'
    ? 'screen-game'
    : 'screen-create-room';
  attachToRoom(code, nextScreen);
}
window.joinRoomByCode = joinRoomByCode;

function attachToRoom(code, initialScreen) {
  AppState.isLeavingRoom = false;

  if (window.AudioModule?.stopAll) window.AudioModule.stopAll();
  if (window.GameModule?.detachAlerts) window.GameModule.detachAlerts();

  AppState.roomCode = code;
  localStorage.setItem(STORAGE_KEYS.ACTIVE_ROOM, code);
  if (AppState.user?.id) {
    localStorage.setItem(STORAGE_KEYS.PLAYER_ID, AppState.user.id);
  }

  window.FirebaseModule.setPlayerOnline(code, AppState.user.id).catch(() => {});
  window.FirebaseModule.configureDisconnectCleanup(code, AppState.user.id);

  showScreen(initialScreen, { isDark: initialScreen !== 'screen-create-room' });

  window.FirebaseModule.subscribeToRoom(code, (room) => {
    if (AppState.currentScreen === 'screen-friends') {
      if (room) AppState.roomData = room;
      return;
    }

    if (!room) {
      AppState.roomCode = null;
      AppState.roomData = null;
      AppState.inWaitingRoom = false;
      AppState.isCaughtNotificationShown = false;
      localStorage.removeItem(STORAGE_KEYS.ACTIVE_ROOM);
      localStorage.removeItem(STORAGE_KEYS.PLAYER_ID);
      clearRoomBalanceSubscriptions();
      if (window.VoiceCallModule?.detach) {
        try { window.VoiceCallModule.detach(); } catch (e) {}
      }
      showToast('Комната закрыта');
      enterLobby();
      return;
    }

    AppState.roomData = room;
    updateRoomBalanceSubscriptions(room);

    if (window.VoiceCallModule && typeof window.VoiceCallModule.sync === 'function') {
      try {
        window.VoiceCallModule.sync(room, null);
      } catch (e) {
        console.warn('[voice-calls] sync failed:', e);
      }
    }

    if (!room.players || !room.players[AppState.user.id]) {
      AppState.roomCode = null;
      AppState.inWaitingRoom = false;
      AppState.isCaughtNotificationShown = false;
      localStorage.removeItem(STORAGE_KEYS.ACTIVE_ROOM);
      localStorage.removeItem(STORAGE_KEYS.PLAYER_ID);
      clearRoomBalanceSubscriptions();
      if (window.VoiceCallModule?.detach) {
        try { window.VoiceCallModule.detach(); } catch (e) {}
      }
      showToast('Вы были исключены из комнаты');
      enterLobby();
      return;
    }

    if (room.status === 'waiting' && room.lastGameEndedAt) {
      handleGameEndedStats(room).catch(() => {});
    }

    if (room.status === 'waiting' || room.status === 'roulette') {
      AppState.inWaitingRoom = false;
      AppState.isCaughtNotificationShown = false;
    }

    if (AppState.isAdminView && AppState.user.isAdmin) {
      window.AdminModule.renderAdminPanel(room);
      return;
    }

    if (AppState.inWaitingRoom && room.status === 'playing') {
      renderWaitingRoomScreen(room);
      return;
    }

    if (room.status === 'waiting') {
      renderWaitingRoom(room);
      if (AppState.currentScreen !== 'screen-create-room') {
        showScreen('screen-create-room', { isDark: false });
      }
    } else if (room.status === 'roulette') {
      window.GameModule.handleRoulettePhase(room);
    } else if (room.status === 'playing') {
      window.GameModule.syncGameState(room);
    } else if (room.status === 'ended') {
      AppState.inWaitingRoom = false;
      AppState.isCaughtNotificationShown = false;
      window.GameModule.handleGameEnded(room);
    }
  });
}

function renderWaitingRoom(room) {
  document.getElementById('create-room-code').textContent = room.code;
  const maxP = room.maxPlayers || 8;
  document.getElementById('room-max-players').value = maxP;
  document.getElementById('max-players-label').textContent = maxP;
  document.getElementById('room-mode').value = room.mode || 'classic';
  document.getElementById('room-mode-desc').textContent = MODE_DESCRIPTIONS[room.mode] || '';

  const players = Object.values(room.players || {});
  document.getElementById('room-players-count').textContent = `${players.length} / ${maxP}`;

  const listEl = document.getElementById('room-players-list');
  listEl.innerHTML = '';
  players.forEach((p) => {
    const li = document.createElement('li');
    li.className = 'player-item';
    const bal = AppState.roomBalances?.[p.id];
    const balText = bal !== undefined ? `${bal} BYN` : '…';
    li.innerHTML = `
      <div class="player-name-wrap">
        <span>${escapeHtml(p.nick)}</span>
        <span class="balance-pill" data-balance-uid="${escapeHtml(p.id)}">${balText}</span>
        ${p.id === room.hostId ? '<span class="badge-info">ХОСТ</span>' : ''}
        ${p.isAdmin ? '<span class="badge-admin">ADMIN</span>' : ''}
      </div>
      <span class="badge-muted">${escapeHtml(p.telegram || 'без TG')}</span>
    `;
    listEl.appendChild(li);
  });

  const canStart = (room.hostId === AppState.user.id || AppState.user.isAdmin) && players.length >= 2;
  const startBtn = document.getElementById('btn-start-game');
  startBtn.disabled = !canStart;
  startBtn.classList.toggle('hidden', !(room.hostId === AppState.user.id || AppState.user.isAdmin));

  const inviteBtn = document.getElementById('btn-invite-friends-to-lobby');
  if (inviteBtn) {
    const canInvite = room.hostId === AppState.user.id || AppState.user.isAdmin;
    inviteBtn.classList.toggle('hidden', !canInvite);
  }
}

async function leaveCurrentRoom() {
  if (!AppState.roomCode || !AppState.user) return;
  const code = AppState.roomCode;
  const uid = AppState.user.id;

  AppState.isLeavingRoom = true;

  window.FirebaseModule.unsubscribeFromRoom(code);
  if (window.GameModule?.detachAlerts) window.GameModule.detachAlerts();
  window.AdminModule?.detachCalls?.();
  clearRoomBalanceSubscriptions();

  try {
    await window.FirebaseModule.removePlayerFromRoom(code, uid);
  } catch (e) {
    // ignore
  }

  if (window.AudioModule?.stopAll) window.AudioModule.stopAll();

  AppState.roomCode = null;
  AppState.roomData = null;
  AppState.isAdminView = false;
  AppState.inWaitingRoom = false;
  AppState.isCaughtNotificationShown = false;
  localStorage.removeItem(STORAGE_KEYS.ACTIVE_ROOM);
  localStorage.removeItem(STORAGE_KEYS.PLAYER_ID);
  enterLobby();

  setTimeout(() => {
    AppState.isLeavingRoom = false;
  }, 2000);
}
window.leaveCurrentRoom = leaveCurrentRoom;

// Мгновенное восстановление сессии из localStorage (без экрана автологина и 2FA).
async function restoreSessionFromStorage(options = {}) {
  if (AppState.user) return true;
  const saved = loadSavedProfile();
  if (!saved || !saved.id) return false;

  const nameInput = document.getElementById('auth-name');
  const nickInput = document.getElementById('auth-nick');
  const tgInput = document.getElementById('auth-tg');
  if (nameInput) nameInput.value = saved.name || '';
  if (nickInput) nickInput.value = saved.nick || '';
  if (tgInput) tgInput.value = saved.telegram || '';

  const valid = await validateSavedAdminSession(saved);
  if (!valid) {
    clearSavedProfile();
    try {
      localStorage.removeItem(STORAGE_KEYS.ACTIVE_ROOM);
      localStorage.removeItem(STORAGE_KEYS.PLAYER_ID);
      localStorage.removeItem(STORAGE_KEYS.ADMIN_SESSION_ID);
    } catch (e) {}
    if (!options.silent) {
      window.showToast('Сеанс завершён. Войдите снова.', 'error');
    }
    return false;
  }

  AppState.user = saved;
  // Показываем профиль сразу, сетевые обновления — в фоне (без «Автологина»).
  enterLobby();
  subscribeToMyBalance();

  window.FirebaseModule.registerOrUpdateUser(saved)
    .then(() => window.FirebaseModule.linkAuthUidToProfile?.(saved))
    .catch(() => {});

  if (saved.isAdmin) {
    await refreshAdminDeviceState(saved.id);
    attachAdminSessionWatcher();
    startAdminDevicesWatcher();
  }

  const activeRoom = localStorage.getItem(STORAGE_KEYS.ACTIVE_ROOM);
  if (activeRoom) {
    let exists = null;
    try {
      exists = await window.FirebaseModule.getRoomOnce(activeRoom);
    } catch (e) {}
    if (exists && exists.players && exists.players[saved.id]) {
      let initialScreen = 'screen-create-room';
      if (exists.status === 'playing') initialScreen = 'screen-game';
      else if (exists.status === 'roulette') initialScreen = 'screen-role-reveal';
      attachToRoom(activeRoom, initialScreen);
    } else {
      localStorage.removeItem(STORAGE_KEYS.ACTIVE_ROOM);
      localStorage.removeItem(STORAGE_KEYS.PLAYER_ID);
    }
  }

  return true;
}

let lastVisibilityRestoreAt = 0;
async function handleAppVisibility() {
  if (document.visibilityState === 'hidden') return;
  const now = Date.now();
  if (now - lastVisibilityRestoreAt < 1500) return;
  lastVisibilityRestoreAt = now;

  // После возврата из фона возобновляем аудио и воспроизведение видео (iOS/Android).
  try { window.AudioModule?.resume?.(); } catch (e) {}
  try { window.VoiceCallModule?.resumePlayback?.(); } catch (e) {}

  // Если пользователь не авторизован, но профиль сохранён — восстанавливаем
  // его сразу, без экрана «Автологин» и повторной 2FA.
  if (!AppState.user) {
    const saved = loadSavedProfile();
    if (saved) {
      await restoreSessionFromStorage({ silent: true });
    }
  }

  // Пересинхронизируем активную комнату: таймеры, звонок и экран после
  // сворачивания вкладки/блокировки телефона.
  const room = AppState.roomData;
  if (AppState.user && AppState.roomCode && room && !AppState.isAdminView) {
    try {
      window.VoiceCallModule?.sync?.(room, null);
    } catch (e) {}
    try {
      if (room.status === 'playing' && !AppState.inWaitingRoom) {
        window.GameModule?.syncGameState?.(room);
      } else if (room.status === 'roulette') {
        window.GameModule?.handleRoulettePhase?.(room);
      }
    } catch (e) {}
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  window.FirebaseModule.initFirebase();
  window.FirebaseModule.ensureAnonymousAuth?.().catch(() => {});
  window.AudioModule.init();
  window.VoiceCallModule?.init?.();

  const muted = localStorage.getItem(STORAGE_KEYS.SOUND_MUTED) === '1';
  window.AudioModule.setMuted(muted);
  document.getElementById('btn-sound-toggle').textContent = muted ? '🔇' : '🔊';

  document.getElementById('btn-sound-toggle').addEventListener('click', () => {
    const nextMuted = !window.AudioModule.isMuted();
    window.AudioModule.setMuted(nextMuted);
    if (nextMuted) {
      // Рингтон видеозвонка живёт в voice-calls.js — гасим его отдельно.
      try { window.VoiceCallModule?.stopRingtone?.(); } catch (e) {}
    }
    localStorage.setItem(STORAGE_KEYS.SOUND_MUTED, nextMuted ? '1' : '0');
    document.getElementById('btn-sound-toggle').textContent = nextMuted ? '🔇' : '🔊';
    showToast(nextMuted ? 'Звук выключен' : 'Звук включён');
  });

  document.getElementById('btn-global-admin')?.addEventListener('click', openAdminPanel);
  document.getElementById('btn-admin-devices')?.addEventListener('click', () => {
    window.AdminModule?.openDevicesScreen?.();
  });
  document.getElementById('btn-admin-open-devices')?.addEventListener('click', () => {
    window.AdminModule?.openDevicesScreen?.();
  });
  document.getElementById('btn-leave-room').addEventListener('click', leaveCurrentRoom);

  document.getElementById('auth-form').addEventListener('submit', handleAuthSubmit);

  document.getElementById('btn-logout').addEventListener('click', () => {
    clearSavedProfile();
    localStorage.removeItem(STORAGE_KEYS.ACTIVE_ROOM);
    localStorage.removeItem(STORAGE_KEYS.PLAYER_ID);
    localStorage.removeItem(STORAGE_KEYS.ADMIN_SESSION_ID);
    if (window.AudioModule?.stopAll) window.AudioModule.stopAll();
    if (window.GameModule?.detachAlerts) window.GameModule.detachAlerts();
    detachAdminSessionWatcher();
    if (adminDevicesWatcherOff) {
      try { adminDevicesWatcherOff(); } catch (e) {}
      adminDevicesWatcherOff = null;
    }
    unsubscribeMyBalanceAll();
    clearRoomBalanceSubscriptions();
    AdminDeviceState.isOwner = false;
    AdminDeviceState.node = null;
    AdminDeviceState.checked = false;
    AppState.user = null;
    AppState.inWaitingRoom = false;
    AppState.isCaughtNotificationShown = false;
    AppState.isLeavingRoom = false;
    AppState.balance = null;
    updateAdminDevicesButton();
    showScreen('screen-auth', { isDark: false });
  });

  document.getElementById('btn-go-create-room').addEventListener('click', openCreateRoom);
  document.getElementById('btn-join-room').addEventListener('click', () => {
    joinRoomByCode(document.getElementById('join-room-code').value);
  });

  document.getElementById('btn-back-to-lobby').addEventListener('click', leaveCurrentRoom);
  document.getElementById('btn-copy-code').addEventListener('click', () => {
    const code = document.getElementById('create-room-code').textContent;
    navigator.clipboard?.writeText(code);
    showToast(`Код ${code} скопирован`);
  });

  document.getElementById('btn-invite-friends-to-lobby')?.addEventListener('click', () => {
    window.FriendsModule?.openInviteFriendsModal?.();
  });

  document.getElementById('btn-show-mode-rules')?.addEventListener('click', openModeRulesModal);

  document.getElementById('room-max-players').addEventListener('input', async (e) => {
    const val = Number(e.target.value);
    document.getElementById('max-players-label').textContent = val;
    if (AppState.roomCode) {
      await window.FirebaseModule.updateRoomFields(AppState.roomCode, { maxPlayers: val });
    }
  });

  document.getElementById('room-mode').addEventListener('change', async (e) => {
    const mode = e.target.value;
    document.getElementById('room-mode-desc').textContent = MODE_DESCRIPTIONS[mode] || '';
    if (AppState.roomCode) {
      await window.FirebaseModule.updateRoomFields(AppState.roomCode, { mode });
    }
  });

  const randomModeCheckbox = document.getElementById('room-random-mode');
  const modeSelect = document.getElementById('room-mode');
  if (randomModeCheckbox && modeSelect) {
    randomModeCheckbox.addEventListener('change', () => {
      const isRandom = randomModeCheckbox.checked;
      modeSelect.disabled = isRandom;
      modeSelect.style.opacity = isRandom ? '0.55' : '1';
    });
  }

  document.getElementById('btn-start-game').addEventListener('click', async () => {
    if (!AppState.roomCode || !AppState.roomData) return;

    const startBtn = document.getElementById('btn-start-game');
    if (startBtn) startBtn.disabled = true;
    try {
      // Перед каждой новой игрой подтягиваем актуальные глобальные настройки.
      const globalSettings = await window.FirebaseModule.getGlobalSettings();
      const mergedSettings = { ...(AppState.roomData.settings || {}), ...globalSettings };
      await window.FirebaseModule.updateRoomFields(AppState.roomCode, {
        settings: mergedSettings,
        signalDurationSeconds: mergedSettings.signalDurationSeconds
      });
      AppState.roomData = {
        ...AppState.roomData,
        settings: mergedSettings,
        signalDurationSeconds: mergedSettings.signalDurationSeconds
      };

      const randomMode = Boolean(document.getElementById('room-random-mode')?.checked);
      window.GameModule.startGameWithRoulette(AppState.roomCode, AppState.roomData, { randomMode });
    } catch (e) {
      console.error('[start game] failed to load global settings:', e);
      window.showToast('Не удалось загрузить глобальные настройки', 'error');
      if (startBtn) startBtn.disabled = false;
    }
  });

  document.getElementById('btn-lobby-admin').addEventListener('click', openAdminPanel);
  document.getElementById('btn-game-admin').addEventListener('click', openAdminPanel);
  document.getElementById('btn-eliminated-admin').addEventListener('click', openAdminPanel);

  document.getElementById('btn-admin-back-to-game').addEventListener('click', () => {
    AppState.isAdminView = false;
    window.AdminModule?.detachCalls?.();
    window.AdminModule?.stopDevicesSubscription?.();
    const room = AppState.roomData;
    if (!room) {
      enterLobby();
      return;
    }
    if (room.status === 'waiting') {
      renderWaitingRoom(room);
      showScreen('screen-create-room', { isDark: false });
    } else if (room.status === 'roulette') {
      window.GameModule.handleRoulettePhase(room);
    } else {
      window.GameModule.syncGameState(room);
    }
  });

  window.GameModule.bindEvents();
  window.AdminModule.bindEvents();
  window.FriendsModule?.init?.();

  const saved = await restoreSessionFromStorage({ silent: true });
  if (!saved) {
    const profile = loadSavedProfile();
    if (profile) {
      document.getElementById('auth-name').value = profile.name || '';
      document.getElementById('auth-nick').value = profile.nick || '';
      document.getElementById('auth-tg').value = profile.telegram || '';
    }
  }

  document.addEventListener('visibilitychange', handleAppVisibility);
  window.addEventListener('focus', handleAppVisibility);
});