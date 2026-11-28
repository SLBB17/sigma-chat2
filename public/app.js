const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hm = (d) => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

let token = localStorage.getItem('token');
let me = null, socket = null, chatWith = null;
let sigma = false, registerMode = false, deckView = 'public', editingId = null;
let study = { cards: [], i: 0, flipped: false };

function toast(m) {
  const t = $('#toast');
  t.textContent = m; t.classList.add('on');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 2500);
}

async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && token && path !== '/login') { logout(); throw new Error(data.error || 'Session expirée'); }
  if (!r.ok) throw new Error(data.error || 'Erreur');
  return data;
}
const safe = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

/* ---------- Connexion ---------- */
function setAuthMode() {
  $('#authBtn').textContent = registerMode ? 'Créer mon compte' : 'Se connecter';
  $('#switch').textContent = registerMode ? 'J\'ai déjà un compte' : 'Créer un compte';
  $('#authPass').autocomplete = registerMode ? 'new-password' : 'current-password';
  $('#authErr').textContent = '';
}
$('#switch').onclick = () => { registerMode = !registerMode; setAuthMode(); };
$('#authBtn').onclick = async () => {
  try {
    const d = await api(registerMode ? '/register' : '/login', 'POST', { username: $('#authUser').value.trim(), password: $('#authPass').value });
    token = d.token; localStorage.setItem('token', token); me = d.user;
    start();
  } catch (e) { $('#authErr').textContent = e.message; }
};
$('#authPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#authBtn').click(); });

function logout() {
  token = null; me = null; localStorage.removeItem('token');
  if (socket) socket.disconnect();
  $('#adminTabBtn').hidden = true;
  $('#app').hidden = true; $('#chat').hidden = $('#editor').hidden = $('#study').hidden = true;
  $('#auth').hidden = false;
}

async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  sigma = (await fetch('/api/config').then((r) => r.json()).catch(() => ({}))).sigma;
  if (sigma) {
    $('#switch').hidden = true;
    $('#authHint').textContent = 'Connecte-toi avec ton compte Sigma Exchange.';
  }
  setAuthMode();
  if (token) { try { me = await api('/me'); return start(); } catch {} }
  $('#auth').hidden = false;
}

function start() {
  $('#auth').hidden = true; $('#app').hidden = false;
  $('#meName').textContent = me.username;
  $('#meAvatar').textContent = me.username[0].toUpperCase();
  $('#adminTabBtn').hidden = !me.is_admin;
  connect(); loadConvs(); showTab('chats');
}

/* ---------- Onglets ---------- */
function showTab(name) {
  $$('.tab').forEach((t) => (t.hidden = t.id !== 'tab-' + name));
  $$('#tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $('#chatEmpty').hidden = name !== 'chats';
  if (name !== 'chats' && chatWith) { chatWith = null; $('#chat').hidden = true; }
  if (name === 'chats') loadConvs();
  if (name === 'cards') loadDecks();
  if (name === 'admin') loadAdmin();
}
$$('#tabbar button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));

/* ---------- Temps réel ---------- */
function connect() {
  if (socket) socket.disconnect();
  socket = io({ auth: { token } });
  socket.on('message', (m) => {
    const other = m.sender_id === me.id ? m.receiver_id : m.sender_id;
    if (chatWith && chatWith.id === other) {
      addMsg(m);
      if (m.sender_id !== me.id) api('/read/' + other, 'POST').catch(() => {});
    } else if (m.sender_id !== me.id) toast('Nouveau message');
    if (!$('#tab-chats').hidden) loadConvs();
  });
  socket.on('blocked', (b) => toast(b.reason));
}

/* ---------- Discussions ---------- */
const loadConvs = safe(async () => {
  const list = await api('/conversations');
  $('#convs').innerHTML = list.length ? list.map((c) => `
    <button class="row${chatWith && String(chatWith.id) === String(c.id) ? ' active' : ''}" data-id="${c.id}">
      <div class="avatar">${esc(c.username[0].toUpperCase())}</div>
      <div class="grow"><div class="name">${esc(c.username)}</div><div class="sub">${esc(c.last_body || 'Dis bonjour !')}</div></div>
      ${c.unread ? `<span class="badge">${c.unread}</span>` : ''}
    </button>`).join('') : '<p class="empty">Aucune discussion. Cherche un pseudo ci-dessus pour commencer.</p>';
  $$('#convs .row').forEach((r) => (r.onclick = () => openChat(r.dataset.id)));
});

let searchTimer;
$('#search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(safe(async () => {
    const q = $('#search').value.trim();
    if (q.length < 2) { $('#results').innerHTML = ''; return; }
    const users = await api('/users/search?q=' + encodeURIComponent(q));
    $('#results').innerHTML = users.length ? users.map((u) => `
      <button class="row" data-id="${u.id}"><div class="avatar">${esc(u.username[0].toUpperCase())}</div>
      <div class="grow"><div class="name">${esc(u.username)}</div><div class="sub">Ajouter et écrire</div></div></button>`).join('')
      : '<p class="empty">Aucun pseudo trouvé.</p>';
    $$('#results .row').forEach((r) => (r.onclick = safe(async () => {
      await api('/contacts', 'POST', { userId: r.dataset.id });
      $('#search').value = ''; $('#results').innerHTML = '';
      openChat(r.dataset.id);
    })));
  }), 250);
});

const openChat = safe(async (id) => {
  const d = await api('/messages/' + id);
  chatWith = d.user;
  loadConvs();
  $('#chatName').textContent = d.user.username;
  $('#msgs').innerHTML = '';
  d.messages.forEach(addMsg);
  $('#chat').hidden = false;
  $('#msgInput').focus();
});
function addMsg(m) {
  const div = document.createElement('div');
  div.className = 'msg ' + (m.sender_id === me.id ? 'out' : 'in');
  div.innerHTML = esc(m.body) + '<time>' + hm(m.created_at) + '</time>';
  if (m.sender_id !== me.id) {
    const b = document.createElement('button');
    b.className = 'rep'; b.textContent = 'Signaler';
    b.onclick = safe(async () => {
      if (!confirm('Signaler ce message aux modérateurs ?')) return;
      await api('/reports', 'POST', { type: 'message', id: m.id });
      toast('Message signalé');
    });
    div.append(b);
  }
  $('#msgs').append(div);
  $('#msgs').scrollTop = 1e9;
}
$('#chatBack').onclick = () => { chatWith = null; $('#chat').hidden = true; loadConvs(); };
$('#sendForm').onsubmit = (e) => {
  e.preventDefault();
  const body = $('#msgInput').value.trim();
  if (!body || !chatWith) return;
  socket.emit('message', { to: chatWith.id, body });
  $('#msgInput').value = '';
};

/* ---------- Cartes de révision ---------- */
$$('.seg button').forEach((b) => (b.onclick = () => {
  deckView = b.dataset.view;
  $$('.seg button').forEach((x) => x.classList.toggle('on', x === b));
  $('#deckSearchWrap').hidden = deckView !== 'public';
  loadDecks();
}));
let deckTimer;
$('#deckSearch').addEventListener('input', () => { clearTimeout(deckTimer); deckTimer = setTimeout(loadDecks, 300); });

const loadDecks = safe(async () => {
  const q = $('#deckSearch').value.trim();
  const list = await api(deckView === 'mine' ? '/decks/mine' : '/decks/public?q=' + encodeURIComponent(q));
  $('#decks').innerHTML = list.length ? list.map((d) => `
    <div class="row deck" data-id="${d.id}">
      <div class="top" data-open="${d.id}">
        <div class="grow"><div class="name">${esc(d.title)}</div>
          <div class="sub">${esc(d.description || '')}</div>
          <div class="sub">par ${esc(d.author)} — ${d.count} carte${d.count > 1 ? 's' : ''}</div></div>
        ${deckView === 'mine' && d.hidden ? '<span class="tag">Masquée</span>' : deckView === 'mine' && d.published ? '<span class="tag">Publiée</span>' : ''}
      </div>
      ${deckView === 'mine' ? `<div class="acts">
        <button data-edit="${d.id}">Modifier</button>
        <button data-pub="${d.id}" data-state="${d.published}">${d.published ? 'Retirer' : 'Publier'}</button>
        <button class="del" data-del="${d.id}">Supprimer</button></div>` : `<div class="acts"><button class="del" data-rep="${d.id}">Signaler</button></div>`}
    </div>`).join('')
    : `<p class="empty">${deckView === 'mine' ? 'Tu n\'as pas encore de série. Crée-en une avec « Nouvelle série ».' : 'Aucune série publiée pour le moment.'}</p>`;
  $$('[data-open]').forEach((e) => (e.onclick = () => openStudy(e.dataset.open)));
  $$('[data-edit]').forEach((e) => (e.onclick = () => openEditor(e.dataset.edit)));
  $$('[data-pub]').forEach((e) => (e.onclick = safe(async () => {
    await api('/decks/' + e.dataset.pub + '/publish', 'POST', { published: e.dataset.state !== 'true' });
    toast(e.dataset.state === 'true' ? 'Série retirée' : 'Série publiée'); loadDecks();
  })));
  $$('[data-del]').forEach((e) => (e.onclick = safe(async () => {
    if (!confirm('Supprimer cette série ?')) return;
    await api('/decks/' + e.dataset.del, 'DELETE'); toast('Série supprimée'); loadDecks();
  })));
  $$('[data-rep]').forEach((e) => (e.onclick = safe(async () => {
    if (!confirm('Signaler cette série aux modérateurs ?')) return;
    await api('/reports', 'POST', { type: 'deck', id: e.dataset.rep }); toast('Série signalée');
  })));
});

/* Éditeur */
function addRow(front = '', back = '') {
  const div = document.createElement('div');
  div.className = 'edrow';
  div.innerHTML = '<button class="rm" aria-label="Retirer la carte">×</button><input class="f" placeholder="Recto (question)" maxlength="500"><input class="b" placeholder="Verso (réponse)" maxlength="1000">';
  $('.f', div).value = front; $('.b', div).value = back;
  $('.rm', div).onclick = () => div.remove();
  $('#edRows').append(div);
}
const openEditor = safe(async (id) => {
  editingId = id || null;
  $('#edTitle').textContent = id ? 'Modifier la série' : 'Nouvelle série';
  $('#edName').value = ''; $('#edDesc').value = ''; $('#edPub').checked = false; $('#edRows').innerHTML = '';
  if (id) {
    const d = await api('/decks/' + id);
    $('#edName').value = d.title; $('#edDesc').value = d.description; $('#edPub').checked = d.published;
    d.cards.forEach((c) => addRow(c.front, c.back));
  } else { addRow(); addRow(); }
  $('#editor').hidden = false;
});
$('#newDeck').onclick = () => openEditor();
$('#addRow').onclick = () => addRow();
$('#edBack').onclick = () => ($('#editor').hidden = true);
$('#edSave').onclick = safe(async () => {
  const body = {
    title: $('#edName').value, description: $('#edDesc').value, published: $('#edPub').checked,
    cards: $$('.edrow').map((r) => ({ front: $('.f', r).value, back: $('.b', r).value }))
  };
  if (editingId) await api('/decks/' + editingId, 'PUT', body); else await api('/decks', 'POST', body);
  toast(body.published ? 'Série publiée' : 'Série enregistrée');
  $('#editor').hidden = true;
  deckView = 'mine';
  $$('.seg button').forEach((x) => x.classList.toggle('on', x.dataset.view === 'mine'));
  $('#deckSearchWrap').hidden = true;
  loadDecks();
});

/* Mode révision */
const openStudy = safe(async (id) => {
  const d = await api('/decks/' + id);
  study = { cards: d.cards, i: 0, flipped: false };
  $('#stTitle').textContent = d.title;
  $('#stMeta').textContent = 'par ' + d.author;
  renderCard();
  $('#study').hidden = false;
});
function renderCard() {
  const c = study.cards[study.i];
  const f = $('#flash');
  f.textContent = study.flipped ? c.back : c.front;
  f.classList.toggle('back', study.flipped);
  $('#stPos').textContent = (study.i + 1) + ' / ' + study.cards.length;
}
$('#flash').onclick = () => { study.flipped = !study.flipped; renderCard(); };
$('#flash').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#flash').click(); } };
$('#stNext').onclick = () => { study.i = (study.i + 1) % study.cards.length; study.flipped = false; renderCard(); };
$('#stPrev').onclick = () => { study.i = (study.i - 1 + study.cards.length) % study.cards.length; study.flipped = false; renderCard(); };
$('#stBack').onclick = () => ($('#study').hidden = true);

/* ---------- Profil ---------- */
$('#logout').onclick = logout;
$('#deleteAcc').onclick = safe(async () => {
  if (!confirm('Supprimer définitivement ton compte, tes messages et tes séries ?')) return;
  await api('/me', 'DELETE'); logout();
});

/* ---------- Administration ---------- */
let adminView = 'reports';
$$('#adminSeg button').forEach((b) => (b.onclick = () => {
  adminView = b.dataset.v;
  $$('#adminSeg button').forEach((x) => x.classList.toggle('on', x === b));
  $('#adminSearchWrap').hidden = adminView !== 'users';
  loadAdmin();
}));
let adminTimer;
$('#adminSearch').addEventListener('input', () => { clearTimeout(adminTimer); adminTimer = setTimeout(loadAdmin, 300); });

const adminAct = (btn, fn) => (btn.onclick = safe(async () => {
  if (btn.dataset.confirm && !confirm(btn.dataset.confirm)) return;
  await fn(btn.dataset); toast('Fait'); loadAdmin();
}));

const loadAdmin = safe(async () => {
  const st = await api('/admin/stats');
  $('#adminStats').textContent = st.users + ' comptes, ' + st.messages + ' messages, ' + st.decks + ' séries, ' +
    st.reports + ' signalement(s) ouvert(s), ' + st.banned + ' banni(s)';
  const box = $('#adminList');
  if (adminView === 'reports') {
    const list = await api('/admin/reports');
    box.innerHTML = list.length ? list.map((r) => `
      <div class="row deck"><div class="grow">
        <div class="name">${r.type === 'deck' ? 'Série' : 'Message'} de ${esc(r.target_name)}</div>
        <div class="sub wrap">${esc(r.snippet)}</div>
        <div class="sub">signalé par ${esc(r.reporter_name)}</div></div>
        <div class="acts">
          <button data-a="dismiss" data-id="${r.id}">Ignorer</button>
          ${r.type === 'deck' ? `<button class="del" data-a="delete_deck" data-id="${r.id}" data-confirm="Supprimer cette série ?">Supprimer la série</button>` : ''}
          <button class="del" data-a="ban" data-id="${r.id}" data-confirm="Bannir l'auteur ?">Bannir l'auteur</button>
        </div></div>`).join('') : '<p class="empty">Aucun signalement ouvert.</p>';
    $$('[data-a]', box).forEach((b) => adminAct(b, (d) => api('/admin/reports/' + d.id + '/resolve', 'POST', { action: d.a })));
  } else if (adminView === 'users') {
    const list = await api('/admin/users?q=' + encodeURIComponent($('#adminSearch').value.trim()));
    box.innerHTML = list.length ? list.map((u) => `
      <div class="row deck"><div class="top"><div class="grow"><div class="name">${esc(u.username)}</div>
        <div class="sub">${u.strikes} avertissement(s)</div></div>
        ${u.is_admin ? '<span class="tag">Admin</span>' : u.banned ? '<span class="tag">Banni</span>' : u.muted ? '<span class="tag">Sourdine</span>' : ''}</div>
        ${u.is_admin ? '' : `<div class="acts">
          <button data-u="ban" data-id="${u.id}" data-state="${u.banned}">${u.banned ? 'Débannir' : 'Bannir'}</button>
          <button data-u="mute" data-id="${u.id}" data-min="${u.muted ? 0 : 60}">${u.muted ? 'Lever la sourdine' : 'Sourdine 1 h'}</button>
          <button class="del" data-u="del" data-id="${u.id}" data-confirm="Supprimer ce compte ? Son pseudo sera libéré.">Supprimer</button></div>`}
      </div>`).join('') : '<p class="empty">Aucun utilisateur.</p>';
    $$('[data-u]', box).forEach((b) => adminAct(b, (d) => {
      if (d.u === 'ban') return api('/admin/users/' + d.id + '/ban', 'POST', { banned: d.state !== 'true' });
      if (d.u === 'mute') return api('/admin/users/' + d.id + '/mute', 'POST', { minutes: Number(d.min) });
      return api('/admin/users/' + d.id, 'DELETE');
    }));
  } else {
    const list = await api('/admin/log');
    box.innerHTML = list.length ? list.map((l) => `
      <div class="row"><div class="grow"><div class="name">${esc(l.username || 'compte supprimé')} : ${esc(l.kind)}</div>
      <div class="sub wrap">${esc(l.detail)}</div>
      <div class="sub">${new Date(l.created_at).toLocaleString('fr-FR')}</div></div></div>`).join('')
      : '<p class="empty">Aucune infraction détectée.</p>';
  }
});

boot();
