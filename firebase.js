/* =========================================================
   firebase.js — Синхронизация через Firebase Realtime Database
   ========================================================= */

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyA3chEwysWGOfYR4Wj8FZDbFw5fZSectjY",
  authDomain: "flash-park-pryaki.firebaseapp.com",
  databaseURL: "https://flash-park-pryaki-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "flash-park-pryaki",
  storageBucket: "flash-park-pryaki.firebasestorage.app",
  messagingSenderId: "161662554130",
  appId: "1:161662554130:web:041aaa61c109f678ff08cb"
};

let db = null;
const roomListeners = new Map();

// Единое серверное время для всех устройств (Firebase .info/serverTimeOffset).
let serverTimeOffset = 0;
let serverTimeBound = false;
let serverTimeRef = null;

const DEFAULT_BALANCE = 15;

const DEFAULT_GLOBAL_SETTINGS = {
  alertAfterMinutes: 15,
  callDelayAfterAlertMinutes: 5,
  callTimeoutSeconds: 60,
  audioCallDurationSeconds: 60,
  videoCallDurationSeconds: 60,
  seekerCallDurationSeconds: 5,
  totalGameMinutes: 45,
  signalDurationSeconds: 5,
  hideDurationSeconds: 90,
  waterCallIntervalSeconds: 300
};

function normalizeGlobalSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const readNumber = (key, fallback, min, max) => {
    const val = Number(src[key]);
    if (!Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, val));
  };
  return {
    alertAfterMinutes: readNumber('alertAfterMinutes', DEFAULT_GLOBAL_SETTINGS.alertAfterMinutes, 0, 120),
    callDelayAfterAlertMinutes: readNumber('callDelayAfterAlertMinutes', DEFAULT_GLOBAL_SETTINGS.callDelayAfterAlertMinutes, 0, 60),
    callTimeoutSeconds: readNumber('callTimeoutSeconds', DEFAULT_GLOBAL_SETTINGS.callTimeoutSeconds, 10, 300),
    audioCallDurationSeconds: readNumber('audioCallDurationSeconds', DEFAULT_GLOBAL_SETTINGS.audioCallDurationSeconds, 5, 600),
    videoCallDurationSeconds: readNumber('videoCallDurationSeconds', DEFAULT_GLOBAL_SETTINGS.videoCallDurationSeconds, 5, 600),
    seekerCallDurationSeconds: readNumber('seekerCallDurationSeconds', DEFAULT_GLOBAL_SETTINGS.seekerCallDurationSeconds, 5, 600),
    totalGameMinutes: readNumber('totalGameMinutes', DEFAULT_GLOBAL_SETTINGS.totalGameMinutes, 0, 240),
    signalDurationSeconds: readNumber('signalDurationSeconds', DEFAULT_GLOBAL_SETTINGS.signalDurationSeconds, 1, 60),
    waterCallIntervalSeconds: readNumber('waterCallIntervalSeconds', DEFAULT_GLOBAL_SETTINGS.waterCallIntervalSeconds, 10, 3600),
    // Поддерживаем оба имени настройки пряток: hideDurationSeconds и prepSeconds.
    hideDurationSeconds: (() => {
      const direct = Number(src.hideDurationSeconds);
      const prep = Number(src.prepSeconds);
      const raw = Number.isFinite(direct) && direct > 0
        ? direct
        : (Number.isFinite(prep) && prep > 0 ? prep : DEFAULT_GLOBAL_SETTINGS.hideDurationSeconds);
      return Math.min(300, Math.max(10, raw));
    })()
  };
}

function bindServerTime() {
  if (serverTimeBound || !db) return;
  serverTimeBound = true;
  try {
    const ref = db.ref('.info/serverTimeOffset');
    serverTimeRef = ref;
    ref.on('value', (snap) => {
      const value = Number(snap.val());
      serverTimeOffset = Number.isFinite(value) ? value : 0;
    });
  } catch (e) {
    serverTimeBound = false;
    serverTimeRef = null;
    console.warn('[firebase] server time bind failed:', e);
  }
}

function getServerTimeOffset() {
  return serverTimeOffset;
}

// Текущее серверное время в мс. Используется вместо Date.now() для всех
// игровых таймеров, кулдаунов и временных меток, чтобы устройства не расходились.
function serverNow() {
  return Date.now() + serverTimeOffset;
}

function initFirebase() {
  if (!firebase.apps.length) {
    firebase.initializeApp(FIREBASE_CONFIG);
  }
  initAppCheck();
  db = firebase.database();
  bindServerTime();
  // Тихий анонимный вход: нужен для authUid и правил безопасности.
  ensureAnonymousAuth().catch(() => {});
}

// =========================================================
// FIREBASE APP CHECK + ANONYMOUS AUTH
// =========================================================

const APP_CHECK_ENTERPRISE_SITE_KEY = '6LeTwEcuAAAAAGNL43YpbEEnU3cblRTox33rTcmA';
let appCheckInitialized = false;
let appCheckAttempts = 0;
let anonymousAuthPromise = null;

// Безопасная инициализация App Check. Вызывается после initializeApp(),
// когда firebase-app-check-compat.js уже загружен.
function initAppCheck() {
  if (appCheckInitialized) return;
  try {
    if (typeof firebase === 'undefined' || typeof firebase.appCheck !== 'function') {
      // SDK ещё не готов — пробуем ограниченное число раз, не роняя приложение.
      if (appCheckAttempts < 10) {
        appCheckAttempts++;
        setTimeout(initAppCheck, 300);
      } else {
        console.warn('[firebase] App Check SDK недоступен, пропускаем инициализацию');
      }
      return;
    }

    if (!firebase.apps || firebase.apps.length === 0) {
      // activate() требует инициализированное приложение.
      return;
    }

    const AppCheckNamespace = firebase.appCheck;
    if (typeof AppCheckNamespace.ReCaptchaEnterpriseProvider !== 'function') {
      console.warn('[firebase] ReCaptchaEnterpriseProvider недоступен, проверьте firebase-app-check-compat.js');
      return;
    }

    const provider = new AppCheckNamespace.ReCaptchaEnterpriseProvider(APP_CHECK_ENTERPRISE_SITE_KEY);
    // Второй аргумент — isTokenAutoRefreshEnabled.
    firebase.appCheck().activate(provider, true);
    appCheckInitialized = true;
    console.info('[firebase] App Check (reCAPTCHA Enterprise) активирован');
  } catch (e) {
    console.warn('[firebase] App Check init failed:', e);
  }
}

// Тихий анонимный вход. Возвращает firebase user или null.
async function ensureAnonymousAuth() {
  if (typeof firebase === 'undefined' || typeof firebase.auth !== 'function') return null;
  let auth = null;
  try {
    auth = firebase.auth();
  } catch (e) {
    return null;
  }
  if (auth.currentUser) return auth.currentUser;
  if (anonymousAuthPromise) return anonymousAuthPromise;

  anonymousAuthPromise = (async () => {
    try {
      const cred = await auth.signInAnonymously();
      return cred?.user || auth.currentUser || null;
    } catch (e) {
      console.warn('[firebase] anonymous sign-in failed:', e);
      return null;
    } finally {
      anonymousAuthPromise = null;
    }
  })();

  return anonymousAuthPromise;
}

// Сохраняет auth.uid в users/{uid}/authUid и (для админа) admins/{uid}/ownerAuthUid.
async function linkAuthUidToProfile(user) {
  if (!db || !user || !user.id) return null;
  const fbUser = await ensureAnonymousAuth();
  const authUid = fbUser?.uid || '';
  if (!authUid) return null;

  try {
    const ref = db.ref(`users/${user.id}/authUid`);
    const snap = await ref.once('value');
    if (snap.val() !== authUid) {
      await ref.set(authUid);
    }
  } catch (e) {
    console.warn('[firebase] users authUid write failed:', e);
  }

  if (user.isAdmin) {
    try {
      const ref = db.ref(`admins/${user.id}/ownerAuthUid`);
      const snap = await ref.once('value');
      if (!snap.exists() || !snap.val()) {
        await ref.set(authUid);
      }
    } catch (e) {
      console.warn('[firebase] admins ownerAuthUid write failed:', e);
    }
  }

  return authUid;
}

// =========================================================
// ADMIN NODE: устройства, мастер-код, сессии, анти-спам
// =========================================================

async function getAdminNode(adminId) {
  if (!db || !adminId) return null;
  try {
    const snap = await db.ref(`admins/${adminId}`).once('value');
    return snap.exists() ? snap.val() : null;
  } catch (e) {
    console.warn('[firebase] getAdminNode failed:', e);
    return null;
  }
}

function subscribeToAdminNode(adminId, cb) {
  if (!db || !adminId || typeof cb !== 'function') return () => {};
  const ref = db.ref(`admins/${adminId}`);
  const handler = (snap) => cb(snap.exists() ? snap.val() : null);
  ref.on('value', handler);
  return () => {
    try { ref.off('value', handler); } catch (e) {}
  };
}

async function updateAdminNode(adminId, patch) {
  if (!db || !adminId || !patch) return;
  await db.ref(`admins/${adminId}`).update(patch);
}

// Атомарно занимает единственный слот pendingLogin (если он свободен,
// нет блокировки и не включена заморозка). Новая запись не создаётся,
// если слот занят — запрос отклоняется сразу, без записи в базу.
async function createAdminPendingLogin(adminId, pendingLogin) {
  if (!db || !adminId || !pendingLogin) return { ok: false, reason: 'invalid' };
  const adminRef = db.ref(`admins/${adminId}`);

  try {
    if (window.FirebaseModule?.ensureAnonymousAuth) {
      await window.FirebaseModule.ensureAnonymousAuth();
    } else {
      await ensureAnonymousAuth();
    }
  } catch (e) {
    console.warn('[firebase] createAdminPendingLogin auth failed:', e);
  }

  let data = null;
  try {
    const snap = await adminRef.once('value');
    data = snap.exists() ? snap.val() : null;
  } catch (e) {
    console.error('[firebase] createAdminPendingLogin read failed:', e);
    return { ok: false, reason: 'error', message: (e && e.message) || String(e) };
  }

  if (!data) return { ok: false, reason: 'notfound' };
  if (data.freezeNewLogins === true) return { ok: false, reason: 'frozen' };
  if (Number(data.lockoutUntil) > serverNow()) return { ok: false, reason: 'locked' };
  if (data.pendingLogin) return { ok: false, reason: 'pending' };

  try {
    const pendingRef = db.ref(`admins/${adminId}/pendingLogin`);
    const tx = await pendingRef.transaction((cur) => {
      if (cur) return undefined; // слот уже занят — прерываем транзакцию
      return pendingLogin;
    });
    if (!tx.committed) return { ok: false, reason: 'pending' };
  } catch (e) {
    console.error('[firebase] createAdminPendingLogin write failed:', e);
    return { ok: false, reason: 'error', message: (e && e.message) || String(e) };
  }

  // Отметка времени — отдельный разрешённый путь, не блокирует вход.
  try {
    await db.ref(`admins/${adminId}/updatedAt`).set(serverNow());
  } catch (e) {
    console.warn('[firebase] createAdminPendingLogin updatedAt failed:', e);
  }

  // Необязательный сброс счётчика неудачных попыток.
  try {
    const resetFn = window.FirebaseModule && window.FirebaseModule.resetAdminAuthFailures;
    if (typeof resetFn === 'function') {
      await resetFn(adminId);
    } else {
      await db.ref(`admins/${adminId}/failedAttempts`).set(0);
    }
  } catch (e) {
    console.warn('[firebase] createAdminPendingLogin reset failedAttempts failed:', e);
  }

  return { ok: true, reason: 'ok' };
}

// Одобрение: pendingLogin → sessions/{sessionId}, слот очищается.
async function approveAdminPendingLogin(adminId, sessionId) {
  if (!db || !adminId) return null;
  const pendingPath = `admins/${adminId}/pendingLogin`;
  let pending = null;
  try {
    const snap = await firebase.database().ref(pendingPath).once('value');
    pending = snap.exists() ? snap.val() : null;
  } catch (e) {
    console.warn('[firebase] approveAdminPendingLogin read failed:', e);
    return null;
  }
  if (!pending) return null;

  const sid = String(sessionId || pending.sessionId || ('sess_' + serverNow())).trim();
  const now = serverNow();
  const session = {
    sessionId: sid,
    deviceId: pending.deviceId || sid,
    deviceName: pending.deviceName || 'Устройство',
    os: pending.os || '',
    browser: pending.browser || '',
    authUid: pending.authUid || '',
    createdAt: Number(pending.createdAt) || now,
    approvedAt: now,
    lastSeenAt: now
  };

  try {
    await firebase.database().ref(`admins/${adminId}/sessions/${sid}`).set(session);
  } catch (e) {
    console.warn('[firebase] approveAdminPendingLogin session write failed:', e);
    return null;
  }

  try {
    await firebase.database().ref(`admins/${adminId}/pendingLogin`).remove();
  } catch (e) {
    console.warn('[firebase] approveAdminPendingLogin pending remove failed:', e);
  }

  try {
    await firebase.database().ref(`admins/${adminId}/lockoutUntil`).set(null);
  } catch (e) {
    console.warn('[firebase] approveAdminPendingLogin lockout reset failed:', e);
  }

  return { sessionId: sid, session };
}

// Отклонение: удаляем запрос и ставим блокировку на 15 минут.
async function rejectAdminPendingLogin(adminId, lockoutMs) {
  if (!db || !adminId) return;
  const duration = Number(lockoutMs) > 0 ? Number(lockoutMs) : 15 * 60 * 1000;
  try {
    await firebase.database().ref(`admins/${adminId}/pendingLogin`).remove();
  } catch (e) {
    console.warn('[firebase] rejectAdminPendingLogin pending remove failed:', e);
  }
  try {
    await firebase.database().ref(`admins/${adminId}/lockoutUntil`).set(serverNow() + duration);
  } catch (e) {
    console.warn('[firebase] rejectAdminPendingLogin lockout write failed:', e);
  }
}

async function deleteAdminSession(adminId, sessionId) {
  if (!db || !adminId || !sessionId) return;
  try {
    await db.ref(`admins/${adminId}/sessions/${sessionId}`).remove();
  } catch (e) {
    console.warn('[firebase] deleteAdminSession failed:', e);
  }
}

// Удаляет все сессии, кроме сессии текущего главного устройства.
async function deleteOtherAdminSessions(adminId, keepDeviceId) {
  if (!db || !adminId) return;
  try {
    const snap = await db.ref(`admins/${adminId}/sessions`).once('value');
    const sessions = snap.val() || {};
    const updates = {};
    Object.entries(sessions).forEach(([sid, session]) => {
      if (session && keepDeviceId && session.deviceId === keepDeviceId) return;
      updates[`admins/${adminId}/sessions/${sid}`] = null;
    });
    if (Object.keys(updates).length) {
      await db.ref().update(updates);
    }
  } catch (e) {
    console.warn('[firebase] deleteOtherAdminSessions failed:', e);
  }
}

function subscribeToAdminSession(adminId, sessionId, cb) {
  if (!db || !adminId || !sessionId || typeof cb !== 'function') return () => {};
  const ref = db.ref(`admins/${adminId}/sessions/${sessionId}`);
  const handler = (snap) => cb(snap.exists() ? snap.val() : null);
  ref.on('value', handler);
  return () => {
    try { ref.off('value', handler); } catch (e) {}
  };
}

function serverTimestamp() {
  return firebase.database.ServerValue.TIMESTAMP;
}

// Регистрация / обновление профиля пользователя в /users/{userId}
async function registerOrUpdateUser(user) {
  if (!db || !user) return;
  await db.ref(`users/${user.id}`).update({
    id: user.id,
    nick: user.nick,
    nickLower: user.nick.toLowerCase(),
    telegram: user.telegram || '',
    passwordHash: user.passwordHash,
    isAdmin: Boolean(user.isAdmin),
    updatedAt: serverTimestamp()
  });
  // Инициализация баланса для нового пользователя (15 BYN)
  await ensureUserBalance(user.id);
}

// Поиск пользователя по нику (для проверки уникальности)
async function findUserByNick(nick) {
  if (!db) return null;
  const target = (nick || '').trim().toLowerCase();
  const snap = await db.ref('users').orderByChild('nickLower').equalTo(target).once('value');
  if (!snap.exists()) return null;
  const val = snap.val();
  const firstKey = Object.keys(val)[0];
  return val[firstKey];
}

// Создание комнаты
async function createRoom(code, roomPayload) {
  await db.ref(`rooms/${code}`).set(roomPayload);
}

// Однократное чтение комнаты
async function getRoomOnce(code) {
  const snap = await db.ref(`rooms/${code}`).once('value');
  return snap.exists() ? snap.val() : null;
}

// Подписка на комнату в реальном времени.
function subscribeToRoom(code, callback) {
  roomListeners.forEach((entry) => {
    try {
      entry.ref.off('value', entry.handler);
    } catch (e) {}
  });
  roomListeners.clear();

  const ref = db.ref(`rooms/${code}`);
  const handler = (snap) => {
    callback(snap.exists() ? snap.val() : null);
  };
  ref.on('value', handler);
  roomListeners.set(code, { ref, handler });
}

function unsubscribeFromRoom(code) {
  const cleanCode = String(code || '').trim().toUpperCase();
  const entry = roomListeners.get(cleanCode) || roomListeners.get(code);
  if (entry) {
    entry.ref.off('value', entry.handler);
    roomListeners.delete(cleanCode);
    roomListeners.delete(code);
    return;
  }
  // Если ключ не совпал (например, код передан в другом регистре) —
  // всё равно снимаем оставшиеся слушатели комнат, чтобы не было утечек.
  roomListeners.forEach((item) => {
    try { item.ref.off('value', item.handler); } catch (e) {}
  });
  roomListeners.clear();
}

// Добавление / удаление игрока
async function addPlayerToRoom(code, playerId, playerPayload) {
  await db.ref(`rooms/${code}/players/${playerId}`).set(playerPayload);
}

async function removePlayerFromRoom(code, playerId) {
  if (!db || !code || !playerId) return;
  const ref = db.ref(`rooms/${code}/players/${playerId}`);
  try {
    await ref.onDisconnect().cancel();
  } catch (e) {}
  await ref.remove();
}

// Пометка игрока как online
async function setPlayerOnline(code, playerId) {
  if (!db || !code || !playerId) return;
  try {
    const ref = db.ref(`rooms/${code}/players/${playerId}`);
    const snap = await ref.once('value');
    if (snap.exists()) {
      await ref.update({
        online: true,
        lastSeenAt: firebase.database.ServerValue.TIMESTAMP
      });
    }
  } catch (e) {}
}

function configureDisconnectCleanup(code, playerId) {
  if (!db || !code || !playerId) return;
  db.ref(`rooms/${code}/players/${playerId}`).onDisconnect().update({
    online: false,
    lastSeenAt: firebase.database.ServerValue.TIMESTAMP
  });
}

async function updateRoomFields(code, patch) {
  await db.ref(`rooms/${code}`).update(patch);
}

async function updatePlayerInRoom(code, playerId, patch) {
  await db.ref(`rooms/${code}/players/${playerId}`).update(patch);
}

// =========================================================
// БАЛАНС ПОЛЬЗОВАТЕЛЯ (BYN)
// =========================================================

async function ensureUserBalance(uid) {
  if (!db || !uid) return DEFAULT_BALANCE;
  const ref = db.ref(`users/${uid}/balance`);
  let current = DEFAULT_BALANCE;
  await ref.transaction((cur) => {
    if (cur === null) {
      current = DEFAULT_BALANCE;
      return DEFAULT_BALANCE;
    }
    current = Number(cur) || 0;
    return cur; // no change
  });
  return Number(current) || DEFAULT_BALANCE;
}

async function getUserBalance(uid) {
  if (!db || !uid) return 0;
  const snap = await db.ref(`users/${uid}/balance`).once('value');
  if (!snap.exists()) return 0;
  return Number(snap.val()) || 0;
}

function subscribeToUserBalance(uid, cb) {
  if (!db || !uid) return () => {};
  const ref = db.ref(`users/${uid}/balance`);
  const handler = (snap) => {
    const val = snap.exists() ? Number(snap.val()) || 0 : 0;
    cb(val);
  };
  ref.on('value', handler);
  return () => {
    try { ref.off('value', handler); } catch (e) {}
  };
}

// Изменить баланс. type: 'add' | 'subtract'.
// Subtract: сумма > баланса → списываем до 0 (безопасный вариант).
//
// ВАЖНО: уведомление и лог транзакции пишутся ОТДЕЛЬНЫМИ set() в независимых try/catch.
// Даже если запись лога/уведомления не удастся (например, из-за правил), функция
// всё равно вернёт txData — админ увидит модалку успеха, потому что баланс уже изменён.
async function applyBalanceChange(adminUser, toUid, toNick, amount, reason, type) {
  if (!db || !adminUser || !toUid || !amount || amount <= 0) {
    throw new Error('Некорректные параметры операции');
  }
  if (type !== 'add' && type !== 'subtract') {
    throw new Error('Некорректный тип операции');
  }

  // 1) Атомарно меняем сам баланс (это критично — если упадёт, бросаем ошибку).
  const balanceRef = db.ref(`users/${toUid}/balance`);
  let computed = null;

  const txResult = await balanceRef.transaction((cur) => {
    const startVal = cur === null ? DEFAULT_BALANCE : Number(cur) || 0;
    if (type === 'add') {
      computed = { before: startVal, after: startVal + amount, actual: amount };
      return startVal + amount;
    }
    const actualSubtract = Math.min(amount, startVal);
    computed = { before: startVal, after: startVal - actualSubtract, actual: actualSubtract };
    return startVal - actualSubtract;
  });

  if (!txResult || !txResult.committed || !computed) {
    throw new Error('Не удалось изменить баланс');
  }

  // 2) Готовим метаданные (это вернётся в admin.js для модалки).
  const txId = 'tx_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

  const txData = {
    id: txId,
    adminUid: adminUser.id,
    adminNick: adminUser.nick || 'Админ',
    toUid,
    toNick,
    amount: computed.actual,
    requestedAmount: amount,
    reason: reason || '',
    type,
    balanceBefore: computed.before,
    balanceAfter: computed.after,
    createdAt: Math.round(serverNow())
  };

  // 3) Уведомление целевому пользователю — в users/{toUid}/pending_notifications/{txId}.
  //    Путь разрешён правилом users/$userId/.write=true.
  try {
    await db.ref(`users/${toUid}/pending_notifications/${txId}`).set({
      txId,
      type,
      amount: computed.actual,
      reason: reason || '',
      adminNick: adminUser.nick || 'Админ',
      createdAt: serverTimestamp()
    });
  } catch (e) {
    console.warn('[balance] pending_notification write failed:', e);
  }

  // 4) Лог транзакции — в balance_transactions/{txId} (root-узел, добавляем в Rules).
  //    Не критичен для UX; при ошибке просто пропускаем.
  try {
    await db.ref(`balance_transactions/${txId}`).set({
      id: txId,
      adminUid: adminUser.id,
      adminNick: adminUser.nick || 'Админ',
      toUid,
      toNick,
      amount: computed.actual,
      requestedAmount: amount,
      reason: reason || '',
      type,
      balanceBefore: computed.before,
      balanceAfter: computed.after,
      createdAt: serverTimestamp()
    });
  } catch (e) {
    console.warn('[balance] balance_transactions log write failed:', e);
  }

  // 5) Возвращаем txData — админ увидит полноэкранное окно успеха,
  //    даже если п.3 или п.4 упали с ошибкой.
  return txData;
}

function subscribeToPendingBalanceNotifications(uid, cb) {
  if (!db || !uid) return () => {};
  const ref = db.ref(`users/${uid}/pending_notifications`);
  const handler = (snap) => {
    const val = snap.val() || {};
    const items = Object.entries(val).map(([id, v]) => ({ ...(v || {}), txId: v?.txId || id }));
    if (items.length) cb(items);
  };
  ref.on('value', handler);
  return () => {
    try { ref.off('value', handler); } catch (e) {}
  };
}

async function dismissPendingBalanceNotification(uid, txId) {
  if (!db || !uid || !txId) return;
  try {
    await db.ref(`users/${uid}/pending_notifications/${txId}`).remove();
  } catch (e) {}
}

// =========================================================
// ДРУЗЬЯ, ЗАЯВКИ, ПРИГЛАШЕНИЯ
// =========================================================

async function findUserByNickOrTelegram(query) {
  if (!db) return null;
  const raw = String(query || '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const hasAt = raw.startsWith('@');
  const tgWithAt = hasAt ? lower : '@' + lower;
  const tgNoAt = hasAt ? lower.slice(1) : lower;
  const nickLower = lower;

  async function tryQuery(child, val) {
    if (!val) return null;
    const snap = await db.ref('users').orderByChild(child).equalTo(val).once('value');
    if (!snap.exists()) return null;
    const v = snap.val();
    const key = Object.keys(v)[0];
    return { uid: key, ...v[key] };
  }

  if (hasAt) {
    return (
      (await tryQuery('telegram', tgWithAt)) ||
      (await tryQuery('telegram', tgNoAt)) ||
      (await tryQuery('nickLower', nickLower))
    );
  }

  return (
    (await tryQuery('nickLower', nickLower)) ||
    (await tryQuery('telegram', tgWithAt)) ||
    (await tryQuery('telegram', tgNoAt))
  );
}

async function sendFriendRequest(fromUser, toUid) {
  if (!db || !fromUser || !toUid || !fromUser.id) return;
  const ts = serverTimestamp();
  const updates = {};
  updates[`users/${toUid}/friend_requests/${fromUser.id}`] = {
    fromUid: fromUser.id,
    fromNick: fromUser.nick || fromUser.id,
    fromTelegram: fromUser.telegram || '',
    createdAt: ts
  };
  updates[`users/${fromUser.id}/outgoing_requests/${toUid}`] = {
    toUid,
    createdAt: ts
  };
  await db.ref().update(updates);
}

async function acceptFriendRequest(meUid, fromUid) {
  if (!db || !meUid || !fromUid) return;
  const [meSnap, fromSnap] = await Promise.all([
    db.ref(`users/${meUid}`).once('value'),
    db.ref(`users/${fromUid}`).once('value')
  ]);
  const me = meSnap.val() || {};
  const from = fromSnap.val() || {};
  const ts = serverTimestamp();
  const updates = {};
  updates[`users/${meUid}/friends/${fromUid}`] = {
    uid: fromUid,
    nick: from.nick || fromUid,
    telegram: from.telegram || '',
    since: ts
  };
  updates[`users/${fromUid}/friends/${meUid}`] = {
    uid: meUid,
    nick: me.nick || meUid,
    telegram: me.telegram || '',
    since: ts
  };
  updates[`users/${meUid}/friend_requests/${fromUid}`] = null;
  updates[`users/${fromUid}/outgoing_requests/${meUid}`] = null;
  await db.ref().update(updates);
}

async function declineFriendRequest(meUid, fromUid) {
  if (!db || !meUid || !fromUid) return;
  const updates = {};
  updates[`users/${meUid}/friend_requests/${fromUid}`] = null;
  updates[`users/${fromUid}/outgoing_requests/${meUid}`] = null;
  await db.ref().update(updates);
}

async function removeFriend(meUid, friendUid) {
  if (!db || !meUid || !friendUid) return;
  const updates = {};
  updates[`users/${meUid}/friends/${friendUid}`] = null;
  updates[`users/${friendUid}/friends/${meUid}`] = null;
  await db.ref().update(updates);
}

async function sendLobbyInvite(fromUser, toUid, roomCode) {
  if (!db || !fromUser || !toUid || !roomCode || !fromUser.id) return;
  const inviteId = `${roomCode}_${fromUser.id}`;
  const senderKey = `${roomCode}_${toUid}`;
  const ts = serverTimestamp();
  const updates = {};
  updates[`users/${toUid}/lobby_invites/${inviteId}`] = {
    inviteId,
    fromUid: fromUser.id,
    fromNick: fromUser.nick || fromUser.id,
    fromTelegram: fromUser.telegram || '',
    roomCode,
    status: 'pending',
    createdAt: ts,
    updatedAt: ts
  };
  updates[`users/${fromUser.id}/outgoing_lobby_invites/${senderKey}`] = {
    inviteKey: senderKey,
    toUid,
    roomCode,
    status: 'pending',
    createdAt: ts,
    updatedAt: ts
  };
  await db.ref().update(updates);
}

async function acceptLobbyInvite(uid, inviteId) {
  if (!db || !uid || !inviteId) return;
  const snap = await db.ref(`users/${uid}/lobby_invites/${inviteId}`).once('value');
  const inv = snap.val();
  if (!inv || !inv.roomCode || !inv.fromUid) return;
  const senderKey = `${inv.roomCode}_${uid}`;
  const ts = serverTimestamp();
  const updates = {};
  updates[`users/${uid}/lobby_invites/${inviteId}/status`] = 'accepted';
  updates[`users/${uid}/lobby_invites/${inviteId}/updatedAt`] = ts;
  updates[`users/${inv.fromUid}/outgoing_lobby_invites/${senderKey}/status`] = 'accepted';
  updates[`users/${inv.fromUid}/outgoing_lobby_invites/${senderKey}/updatedAt`] = ts;
  await db.ref().update(updates);
}

async function markLobbyInviteAccepted(fromUid, toUid, roomCode) {
  if (!db || !fromUid || !toUid || !roomCode) return;
  const inviteId = `${roomCode}_${fromUid}`;
  const senderKey = `${roomCode}_${toUid}`;
  const ts = serverTimestamp();
  const updates = {};
  updates[`users/${toUid}/lobby_invites/${inviteId}/status`] = 'accepted';
  updates[`users/${toUid}/lobby_invites/${inviteId}/updatedAt`] = ts;
  updates[`users/${fromUid}/outgoing_lobby_invites/${senderKey}/status`] = 'accepted';
  updates[`users/${fromUid}/outgoing_lobby_invites/${senderKey}/updatedAt`] = ts;
  await db.ref().update(updates);
}

async function dismissLobbyInvite(uid, inviteId) {
  if (!db || !uid || !inviteId) return;
  const snap = await db.ref(`users/${uid}/lobby_invites/${inviteId}`).once('value');
  const inv = snap.val();
  const updates = {};
  updates[`users/${uid}/lobby_invites/${inviteId}`] = null;
  if (inv && inv.fromUid && inv.roomCode) {
    const senderKey = `${inv.roomCode}_${uid}`;
    updates[`users/${inv.fromUid}/outgoing_lobby_invites/${senderKey}`] = null;
  }
  await db.ref().update(updates);
}

function subscribeToFriendsData(uid, callback) {
  if (!db || !uid) return () => {};
  const ref = db.ref(`users/${uid}`);
  const handler = (snap) => {
    callback(snap.exists() ? snap.val() : {});
  };
  ref.on('value', handler);
  return () => {
    try { ref.off('value', handler); } catch (e) {}
  };
}

async function updateUserPresence(uid, patch) {
  if (!db || !uid) return;
  try {
    await db.ref(`users/${uid}/presence`).update({
      ...patch,
      lastSeenAt: serverTimestamp()
    });
  } catch (e) {}
}

function configurePresenceDisconnect(uid) {
  if (!db || !uid) return;
  try {
    db.ref(`users/${uid}/presence`).onDisconnect().update({
      online: false,
      inLobby: false,
      roomCode: null,
      lastSeenAt: firebase.database.ServerValue.TIMESTAMP
    });
  } catch (e) {}
}

function subscribeToUserPresence(uid, cb) {
  if (!db || !uid) return () => {};
  const ref = db.ref(`users/${uid}/presence`);
  const handler = (snap) => cb(snap.exists() ? snap.val() : null);
  ref.on('value', handler);
  return () => {
    try { ref.off('value', handler); } catch (e) {}
  };
}

// =========================================================
// ГЛОБАЛЬНЫЕ НАСТРОЙКИ АДМИНА
// =========================================================

async function getGlobalSettings() {
  if (!db) return { ...DEFAULT_GLOBAL_SETTINGS };
  try {
    const snap = await db.ref('global_settings').once('value');
    return normalizeGlobalSettings(snap.exists() ? snap.val() : null);
  } catch (e) {
    console.warn('[settings] global_settings read failed:', e);
    return { ...DEFAULT_GLOBAL_SETTINGS };
  }
}

async function saveGlobalSettings(settings, adminUid) {
  if (!db) throw new Error('Firebase не инициализирован');
  const normalized = normalizeGlobalSettings(settings);
  const payload = {
    ...normalized,
    updatedAt: serverTimestamp()
  };
  if (adminUid) payload.updatedBy = adminUid;
  await db.ref('global_settings').update(payload);
  return normalized;
}

window.FirebaseModule = {
  initFirebase,
  initAppCheck,
  ensureAnonymousAuth,
  linkAuthUidToProfile,
  // Admin node / устройства
  getAdminNode,
  subscribeToAdminNode,
  updateAdminNode,
  createAdminPendingLogin,
  approveAdminPendingLogin,
  rejectAdminPendingLogin,
  deleteAdminSession,
  deleteOtherAdminSessions,
  subscribeToAdminSession,
  serverTimestamp,
  bindServerTime,
  getServerTimeOffset,
  serverNow,
  registerOrUpdateUser,
  findUserByNick,
  createRoom,
  getRoomOnce,
  subscribeToRoom,
  unsubscribeFromRoom,
  addPlayerToRoom,
  removePlayerFromRoom,
  setPlayerOnline,
  configureDisconnectCleanup,
  updateRoomFields,
  updatePlayerInRoom,
  // Глобальные настройки
  DEFAULT_GLOBAL_SETTINGS,
  getGlobalSettings,
  saveGlobalSettings,
  // Баланс
  DEFAULT_BALANCE,
  ensureUserBalance,
  getUserBalance,
  subscribeToUserBalance,
  applyBalanceChange,
  subscribeToPendingBalanceNotifications,
  dismissPendingBalanceNotification,
  // Друзья
  findUserByNickOrTelegram,
  sendFriendRequest,
  acceptFriendRequest,
  declineFriendRequest,
  removeFriend,
  sendLobbyInvite,
  acceptLobbyInvite,
  markLobbyInviteAccepted,
  dismissLobbyInvite,
  subscribeToFriendsData,
  updateUserPresence,
  configurePresenceDisconnect,
  subscribeToUserPresence
};