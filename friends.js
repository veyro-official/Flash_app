/* =========================================================
   friends.js — Друзья, заявки, приглашения в лобби, presence.
   Модуль полностью изолирован: работает поверх Firebase,
   не переписывает существующие экраны и логику.
   ========================================================= */

const FriendsModule = (() => {
  let unsubscribeFriendsData = null;
  const unsubscribePresenceList = [];
  const unsubscribeBalanceList = [];
  const balanceCache = {}; // uid -> balance
  let presenceInterval = null;
  let watchUidInterval = null;
  let lastSubscribedUid = null;
  let lastRoomCode = null;

  let notificationsInitialized = false;
  const seenRequestKeys = new Set();
  const seenInviteKeys = new Set();

  const inFlightInvites = new Set();
  const markedAcceptInvites = new Set();

  let currentData = {
    friends: {},
    friend_requests: {},
    lobby_invites: {},
    outgoing_requests: {},
    outgoing_lobby_invites: {}
  };
  const presenceCache = {}; // uid -> presence
  let currentScreenOpen = false;
  let initialized = false;

  function myUid() {
    return window.AppState?.user?.id || null;
  }
  function myUser() {
    return window.AppState?.user || null;
  }

  function ensureFriendsScreen() {
    return window.ensureDynamicScreen('screen-friends', `
      <div class="screen-header-row">
        <button id="btn-friends-back" class="btn btn-ghost btn-sm">← Назад</button>
        <h2>👥 Друзья</h2>
      </div>

      <div class="card">
        <h3 style="margin-bottom:8px;font-size:15px;">🔍 Добавить друга</h3>
        <div style="display:flex;gap:8px;">
          <input id="friends-search-input" type="text" placeholder="Ник или @telegram" maxlength="40"
                 style="flex:1;padding:8px;border:1px solid rgba(0,0,0,0.2);border-radius:8px;outline:none;" />
          <button id="btn-friends-search" class="btn btn-primary btn-sm">Добавить</button>
        </div>
        <p id="friends-search-status" class="hint" style="margin-top:8px;min-height:18px;"></p>
      </div>

      <div class="card" style="margin-top:12px;">
        <h3 style="margin-bottom:8px;font-size:15px;">📥 Входящие заявки</h3>
        <div id="friends-requests-list"></div>
      </div>

      <div class="card" style="margin-top:12px;">
        <h3 style="margin-bottom:8px;font-size:15px;">👥 Мои друзья</h3>
        <div id="friends-list"></div>
      </div>

      <div class="card" style="margin-top:12px;">
        <h3 style="margin-bottom:8px;font-size:15px;">📨 Приглашения в лобби</h3>
        <div id="friends-invites-list"></div>
      </div>
    `);
  }

  function openFriendsScreen() {
    if (!myUid()) {
      window.showToast('Войдите в профиль, чтобы работать с друзьями');
      return;
    }
    ensureFriendsScreen();
    currentScreenOpen = true;
    window.showScreen('screen-friends', { isDark: false });

    document.getElementById('btn-friends-back').onclick = () => {
      currentScreenOpen = false;
      window.enterLobby();
    };
    document.getElementById('btn-friends-search').onclick = handleSearchSubmit;
    document.getElementById('friends-search-input').onkeydown = (e) => {
      if (e.key === 'Enter') handleSearchSubmit();
    };

    renderAll();
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function serverNowMs() {
    if (window.FirebaseModule && typeof window.FirebaseModule.serverNow === 'function') {
      try { return window.FirebaseModule.serverNow(); } catch (e) {}
    }
    return Date.now();
  }

  function presenceLabel(presence) {
    if (!presence || !presence.online) return { text: '⚫ Оффлайн', color: '#888' };
    const age = serverNowMs() - Number(presence.lastSeenAt || 0);
    if (age > 60000) return { text: '⚫ Оффлайн', color: '#888' };
    if (presence.inLobby) return { text: '🟢 В лобби', color: '#2ecc71' };
    return { text: '🟡 В игре', color: '#f1c40f' };
  }

  function getFriendInviteButtonState(friendUid) {
    const roomCode = window.AppState?.roomCode || null;

    const presence = presenceCache[friendUid];
    if (
      roomCode && presence && presence.online && presence.inLobby &&
      presence.roomCode && presence.roomCode === roomCode
    ) {
      return { disabled: true, label: '✅ В лобби', cls: 'btn-secondary' };
    }

    if (roomCode) {
      const key = `${roomCode}_${friendUid}`;
      const inv = currentData.outgoing_lobby_invites?.[key];
      if (inv) {
        if (inv.status === 'pending') {
          return { disabled: true, label: 'Отправлено...', cls: 'btn-secondary' };
        }
        if (inv.status === 'accepted') {
          return { disabled: true, label: '✅ В лобби', cls: 'btn-secondary' };
        }
      }
    }

    return { disabled: false, label: 'Пригласить', cls: 'btn-primary' };
  }

  async function sendInviteFromUI(friendUid, buttonEl) {
    const roomCode = window.AppState?.roomCode;
    if (!roomCode || !friendUid) return;
    const key = `${roomCode}_${friendUid}`;
    if (inFlightInvites.has(key)) return;
    inFlightInvites.add(key);

    if (buttonEl) {
      buttonEl.disabled = true;
      buttonEl.textContent = 'Отправлено...';
      buttonEl.classList.remove('btn-primary');
      buttonEl.classList.add('btn-secondary');
    }

    try {
      await window.FirebaseModule.sendLobbyInvite(myUser(), friendUid, roomCode);
      window.showToast('📨 Приглашение отправлено');
      setTimeout(() => inFlightInvites.delete(key), 5000);
    } catch (e) {
      inFlightInvites.delete(key);
      window.showToast('Не удалось отправить приглашение');
      if (currentScreenOpen) renderFriendsList();
      renderInviteModalList();
    }
  }

  function resubscribe(uid) {
    if (unsubscribeFriendsData) {
      try { unsubscribeFriendsData(); } catch (e) {}
      unsubscribeFriendsData = null;
    }
    unsubscribePresenceList.forEach((u) => { try { u(); } catch (e) {} });
    unsubscribePresenceList.length = 0;
    unsubscribeBalanceList.forEach((u) => { try { u(); } catch (e) {} });
    unsubscribeBalanceList.length = 0;

    seenRequestKeys.clear();
    seenInviteKeys.clear();
    markedAcceptInvites.clear();
    inFlightInvites.clear();
    notificationsInitialized = false;
    currentData = {
      friends: {}, friend_requests: {}, lobby_invites: {},
      outgoing_requests: {}, outgoing_lobby_invites: {}
    };
    Object.keys(presenceCache).forEach((k) => delete presenceCache[k]);
    Object.keys(balanceCache).forEach((k) => delete balanceCache[k]);

    if (!uid) {
      if (currentScreenOpen) renderAll();
      return;
    }

    window.FirebaseModule.configurePresenceDisconnect(uid);
    updateMyPresence().catch(() => {});

    unsubscribeFriendsData = window.FirebaseModule.subscribeToFriendsData(uid, (data) => {
      currentData = data || {};
      processNotifications(currentData);
      refreshPresenceSubscriptions();
      refreshBalanceSubscriptions();
      renderAll();
      const inviteModal = document.getElementById('invite-friends-modal');
      if (inviteModal && !inviteModal.classList.contains('hidden')) {
        renderInviteModalList();
      }
      Object.keys(currentData.friends || {}).forEach((fuid) => {
        maybeMarkInviteAccepted(fuid, presenceCache[fuid]);
      });
    });
  }

  function refreshPresenceSubscriptions() {
    unsubscribePresenceList.forEach((u) => { try { u(); } catch (e) {} });
    unsubscribePresenceList.length = 0;

    const friends = Object.keys(currentData.friends || {});
    friends.forEach((fuid) => {
      const u = window.FirebaseModule.subscribeToUserPresence(fuid, (presence) => {
        presenceCache[fuid] = presence;
        if (currentScreenOpen) renderFriendsList();
        const inviteModal = document.getElementById('invite-friends-modal');
        if (inviteModal && !inviteModal.classList.contains('hidden')) {
          renderInviteModalList();
        }
        maybeMarkInviteAccepted(fuid, presence);
      });
      unsubscribePresenceList.push(u);
    });

    if (currentScreenOpen) renderFriendsList();
  }

  function refreshBalanceSubscriptions() {
    unsubscribeBalanceList.forEach((u) => { try { u(); } catch (e) {} });
    unsubscribeBalanceList.length = 0;

    const friends = Object.keys(currentData.friends || {});
    friends.forEach((fuid) => {
      if (typeof window.FirebaseModule.subscribeToUserBalance !== 'function') return;
      const u = window.FirebaseModule.subscribeToUserBalance(fuid, (balance) => {
        balanceCache[fuid] = balance;
        if (currentScreenOpen) renderFriendsList();
        const inviteModal = document.getElementById('invite-friends-modal');
        if (inviteModal && !inviteModal.classList.contains('hidden')) {
          renderInviteModalList();
        }
      });
      unsubscribeBalanceList.push(u);
    });
  }

  function maybeMarkInviteAccepted(friendUid, presence) {
    if (!presence || !presence.online || !presence.inLobby) return;
    if (!presence.roomCode) return;
    const outgoing = currentData.outgoing_lobby_invites || {};
    Object.entries(outgoing).forEach(([key, inv]) => {
      if (!inv || inv.toUid !== friendUid) return;
      if (inv.status !== 'pending') return;
      if (!inv.roomCode || inv.roomCode !== presence.roomCode) return;
      if (markedAcceptInvites.has(key)) return;
      markedAcceptInvites.add(key);
      window.FirebaseModule.markLobbyInviteAccepted(myUid(), friendUid, inv.roomCode)
        .catch(() => markedAcceptInvites.delete(key));
    });
  }

  async function updateMyPresence() {
    const uid = myUid();
    if (!uid) return;
    const room = window.AppState?.roomData;
    const roomCode = window.AppState?.roomCode || null;
    const inLobby = !roomCode || (room && room.status === 'waiting');
    await window.FirebaseModule.updateUserPresence(uid, {
      online: true,
      inLobby: Boolean(inLobby),
      roomCode: roomCode || null
    });
  }

  function processNotifications(data) {
    const reqs = data.friend_requests || {};
    const invs = data.lobby_invites || {};

    if (!notificationsInitialized) {
      Object.keys(reqs).forEach((k) => seenRequestKeys.add(k));
      Object.keys(invs).forEach((k) => seenInviteKeys.add(k));
      notificationsInitialized = true;
      return;
    }

    Object.entries(reqs).forEach(([uid, r]) => {
      if (!seenRequestKeys.has(uid)) {
        seenRequestKeys.add(uid);
        window.showToast(`📥 Заявка в друзья от ${r.fromNick || uid}`);
        try { window.AudioModule?.playTick?.(); } catch (e) {}
      }
    });

    Object.entries(invs).forEach(([invId, inv]) => {
      if (!seenInviteKeys.has(invId)) {
        seenInviteKeys.add(invId);
        const st = inv?.status;
        if (st && st !== 'pending') return;
        window.showToast(`📨 ${inv.fromNick || 'Друг'} приглашает в лобби (${inv.roomCode || '?'})`);
        try { window.AudioModule?.playTick?.(); } catch (e) {}
      }
    });

    const currentReqKeys = new Set(Object.keys(reqs));
    const currentInvKeys = new Set(Object.keys(invs));
    Array.from(seenRequestKeys).forEach((k) => {
      if (!currentReqKeys.has(k)) seenRequestKeys.delete(k);
    });
    Array.from(seenInviteKeys).forEach((k) => {
      if (!currentInvKeys.has(k)) seenInviteKeys.delete(k);
    });
  }

  function renderAll() {
    if (!currentScreenOpen) return;
    renderRequests();
    renderFriendsList();
    renderInvites();
  }

  function renderRequests() {
    const container = document.getElementById('friends-requests-list');
    if (!container) return;
    const reqs = Object.entries(currentData.friend_requests || {});
    if (!reqs.length) {
      container.innerHTML = '<p class="hint" style="opacity:0.7;">Нет входящих заявок</p>';
      return;
    }
    container.innerHTML = reqs.map(([uid, r]) => `
      <div class="player-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <div>
          <strong>${esc(r.fromNick || uid)}</strong>
          ${r.fromTelegram ? `<span class="hint" style="margin-left:6px;">${esc(r.fromTelegram)}</span>` : ''}
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-success btn-sm" data-fr-accept="${esc(uid)}">Принять</button>
          <button class="btn btn-danger btn-sm" data-fr-decline="${esc(uid)}">Отклонить</button>
        </div>
      </div>
    `).join('');

    container.querySelectorAll('[data-fr-accept]').forEach((b) => {
      b.onclick = () => acceptReq(b.getAttribute('data-fr-accept'));
    });
    container.querySelectorAll('[data-fr-decline]').forEach((b) => {
      b.onclick = () => declineReq(b.getAttribute('data-fr-decline'));
    });
  }

  function renderFriendsList() {
    const container = document.getElementById('friends-list');
    if (!container) return;
    const friends = Object.entries(currentData.friends || {});
    if (!friends.length) {
      container.innerHTML = '<p class="hint" style="opacity:0.7;">Пока нет друзей</p>';
      return;
    }

    const canInvite = Boolean(window.AppState?.roomCode);

    container.innerHTML = friends.map(([uid, f]) => {
      const presence = presenceCache[uid];
      const label = presenceLabel(presence);
      const inv = getFriendInviteButtonState(uid);
      const inviteBtn = canInvite
        ? `<button class="btn ${inv.cls} btn-sm" ${inv.disabled ? 'disabled' : ''} data-invite="${esc(uid)}">${inv.label}</button>`
        : '';
      const bal = balanceCache[uid];
      const balText = bal !== undefined ? `${bal} BYN` : '…';
      return `
        <div class="player-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div>
            <strong>${esc(f.nick || uid)}</strong>
            ${f.telegram ? `<span class="hint" style="margin-left:6px;">${esc(f.telegram)}</span>` : ''}
            <span style="margin-left:8px;font-size:12px;color:${label.color};">${label.text}</span>
            <span class="balance-pill" style="margin-left:6px;">${balText}</span>
          </div>
          <div style="display:flex;gap:6px;">
            ${inviteBtn}
            <button class="btn btn-ghost btn-sm" data-remove-friend="${esc(uid)}">Удалить</button>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-invite]').forEach((b) => {
      if (b.disabled) return;
      b.onclick = () => inviteFriend(b.getAttribute('data-invite'), b);
    });
    container.querySelectorAll('[data-remove-friend]').forEach((b) => {
      b.onclick = () => removeFriendConfirm(b.getAttribute('data-remove-friend'));
    });
  }

  function renderInvites() {
    const container = document.getElementById('friends-invites-list');
    if (!container) return;
    const invs = Object.entries(currentData.lobby_invites || {});
    if (!invs.length) {
      container.innerHTML = '<p class="hint" style="opacity:0.7;">Нет приглашений</p>';
      return;
    }
    container.innerHTML = invs.map(([invId, inv]) => {
      const st = inv?.status;
      const isAccepted = st === 'accepted';
      return `
        <div class="player-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div>
            <strong>${esc(inv.fromNick || inv.fromUid)}</strong>
            <span class="hint" style="margin-left:6px;">комната ${esc(inv.roomCode || '?')}</span>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn ${isAccepted ? 'btn-secondary' : 'btn-success'} btn-sm" ${isAccepted ? 'disabled' : ''} data-join-invite="${esc(invId)}" data-join-code="${esc(inv.roomCode || '')}">${isAccepted ? '✅ Присоединились' : 'Присоединиться'}</button>
            <button class="btn btn-ghost btn-sm" data-dismiss-invite="${esc(invId)}">Скрыть</button>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-join-invite]').forEach((b) => {
      if (b.disabled) return;
      b.onclick = () => joinFromInvite(b.getAttribute('data-join-invite'), b.getAttribute('data-join-code'));
    });
    container.querySelectorAll('[data-dismiss-invite]').forEach((b) => {
      b.onclick = () => dismissInvite(b.getAttribute('data-dismiss-invite'));
    });
  }

  async function handleSearchSubmit() {
    const input = document.getElementById('friends-search-input');
    const statusEl = document.getElementById('friends-search-status');
    if (!input) return;

    const q = input.value.trim();
    if (!q) {
      if (statusEl) statusEl.textContent = 'Введите ник или @telegram';
      return;
    }

    if (statusEl) statusEl.textContent = 'Поиск…';

    let found = null;
    try {
      found = await window.FirebaseModule.findUserByNickOrTelegram(q);
    } catch (e) {
      if (statusEl) statusEl.textContent = 'Ошибка поиска';
      return;
    }

    if (!found) {
      if (statusEl) statusEl.textContent = 'Игрок не найден';
      return;
    }
    if (found.uid === myUid()) {
      if (statusEl) statusEl.textContent = 'Это вы';
      return;
    }
    if (currentData.friends && currentData.friends[found.uid]) {
      if (statusEl) statusEl.textContent = `${found.nick || found.uid} уже у вас в друзьях`;
      return;
    }
    if (currentData.outgoing_requests && currentData.outgoing_requests[found.uid]) {
      if (statusEl) statusEl.textContent = `Заявка уже отправлена ${found.nick || found.uid}`;
      return;
    }
    if (currentData.friend_requests && currentData.friend_requests[found.uid]) {
      if (statusEl) statusEl.textContent = `${found.nick || found.uid} уже отправил вам заявку — примите её выше`;
      return;
    }

    try {
      await window.FirebaseModule.sendFriendRequest(myUser(), found.uid);
      if (statusEl) statusEl.textContent = `Заявка отправлена ${found.nick || found.uid}`;
      window.showToast(`✅ Заявка отправлена ${found.nick || found.uid}`);
    } catch (e) {
      if (statusEl) statusEl.textContent = 'Ошибка отправки заявки';
    }
  }

  async function acceptReq(fromUid) {
    try {
      await window.FirebaseModule.acceptFriendRequest(myUid(), fromUid);
      window.showToast('✅ Заявка принята');
    } catch (e) {
      window.showToast('Не удалось принять заявку');
    }
  }

  async function declineReq(fromUid) {
    try {
      await window.FirebaseModule.declineFriendRequest(myUid(), fromUid);
    } catch (e) {}
  }

  async function removeFriendConfirm(friendUid) {
    const friend = currentData.friends?.[friendUid];
    if (!window.confirm(`Удалить ${friend?.nick || friendUid} из друзей?`)) return;
    try {
      await window.FirebaseModule.removeFriend(myUid(), friendUid);
      window.showToast('Друг удалён');
    } catch (e) {
      window.showToast('Не удалось удалить друга');
    }
  }

  async function inviteFriend(friendUid, buttonEl) {
    if (!window.AppState?.roomCode) {
      window.showToast('Сначала создайте или войдите в лобби');
      return;
    }
    await sendInviteFromUI(friendUid, buttonEl);
  }

  async function joinFromInvite(inviteId, roomCode) {
    if (!roomCode) return;
    try {
      await window.FirebaseModule.acceptLobbyInvite(myUid(), inviteId);
    } catch (e) {}

    if (window.AppState?.roomCode && window.AppState.roomCode !== roomCode) {
      try {
        await window.leaveCurrentRoom();
      } catch (e) {}
    }

    currentScreenOpen = false;
    try {
      await window.joinRoomByCode(roomCode);
    } catch (e) {
      window.showToast('Не удалось присоединиться к комнате');
    }
  }

  async function dismissInvite(inviteId) {
    try {
      await window.FirebaseModule.dismissLobbyInvite(myUid(), inviteId);
    } catch (e) {}
  }

  function ensureInviteModal() {
    let modal = document.getElementById('invite-friends-modal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'invite-friends-modal';
    modal.className = 'modal-overlay hidden';
    modal.style.cssText =
      'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:2000;' +
      'display:flex;align-items:center;justify-content:center;padding:16px;';
    modal.innerHTML = `
      <div style="background:#1a1a1a;color:#fff;border-radius:16px;width:100%;max-width:480px;max-height:80vh;display:flex;flex-direction:column;border:1px solid rgba(255,255,255,0.1);">
        <div style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.1);display:flex;justify-content:space-between;align-items:center;">
          <strong style="font-size:15px;">👥 Пригласить друзей в лобби</strong>
          <button id="btn-invite-modal-close" type="button" style="background:none;border:none;color:#fff;font-size:20px;cursor:pointer;padding:4px 8px;">✕</button>
        </div>
        <div id="invite-modal-list" style="flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:12px;min-height:120px;"></div>
      </div>
    `;
    document.body.appendChild(modal);

    document.getElementById('btn-invite-modal-close').addEventListener('click', closeInviteModal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeInviteModal();
    });

    return modal;
  }

  function closeInviteModal() {
    document.getElementById('invite-friends-modal')?.classList.add('hidden');
  }

  function openInviteFriendsModal() {
    if (!myUid()) {
      window.showToast('Войдите в профиль');
      return;
    }
    const roomCode = window.AppState?.roomCode;
    if (!roomCode) {
      window.showToast('Сначала создайте или войдите в лобби');
      return;
    }
    ensureInviteModal();
    document.getElementById('invite-friends-modal').classList.remove('hidden');
    renderInviteModalList();
  }

  function renderInviteModalList() {
    const container = document.getElementById('invite-modal-list');
    if (!container) return;
    const friends = Object.entries(currentData.friends || {});
    if (!friends.length) {
      container.innerHTML = '<p style="text-align:center;padding:24px 8px;color:#cfcfcf;">У вас пока нет друзей</p>';
      return;
    }

    container.innerHTML = friends.map(([uid, f]) => {
      const presence = presenceCache[uid];
      const label = presenceLabel(presence);
      const inv = getFriendInviteButtonState(uid);
      const bal = balanceCache[uid];
      const balText = bal !== undefined ? ` • ${bal} BYN` : '';
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px;margin-bottom:8px;background:rgba(255,255,255,0.06);border-radius:8px;flex-wrap:wrap;">
          <div style="min-width:0;">
            <strong style="color:#fff;">${esc(f.nick || uid)}</strong>
            ${f.telegram ? `<span style="margin-left:6px;font-size:12px;color:#cfcfcf;">${esc(f.telegram)}</span>` : ''}
            <span style="margin-left:8px;font-size:12px;color:${label.color};">${label.text}${balText}</span>
          </div>
          <button class="btn ${inv.cls} btn-sm" ${inv.disabled ? 'disabled' : ''} data-inv-modal="${esc(uid)}">${inv.label}</button>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-inv-modal]').forEach((b) => {
      if (b.disabled) return;
      b.onclick = async () => {
        const uid = b.getAttribute('data-inv-modal');
        await sendInviteFromUI(uid, b);
      };
    });
  }

  function init() {
    if (initialized) return;
    initialized = true;

    watchUidInterval = setInterval(() => {
      const uid = myUid();
      if (uid !== lastSubscribedUid) {
        lastSubscribedUid = uid;
        resubscribe(uid);
      }
      const rc = window.AppState?.roomCode || null;
      if (rc !== lastRoomCode) {
        lastRoomCode = rc;
        updateMyPresence().catch(() => {});
      }
    }, 1000);

    presenceInterval = setInterval(() => {
      updateMyPresence().catch(() => {});
    }, 8000);
    updateMyPresence().catch(() => {});
  }

  return {
    init,
    openFriendsScreen,
    openInviteFriendsModal
  };
})();

window.FriendsModule = FriendsModule;