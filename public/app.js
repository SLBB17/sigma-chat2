const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hm = (d) => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

let token = localStorage.getItem('token');
let me = null, socket = null, chatWith = null, lastConvs = [];
let sigma = false, registerMode = false, deckView = 'public', editingId = null, shopType = 'name';
let study = { cards: [], i: 0, flipped: false };
const CAT = {}; // catalogue de cosmétiques : id -> objet
let shop = { points: 0, today: 0, cap: 0, equipped: {}, owned: new Set(), catalog: [], unlimited: false };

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

/* ---------- Annonces (bandeau en haut) ---------- */
const BANNER_ICON = { info: '📢', important: '⚠️', fete: '🎉' };
const dismissedAnn = () => { try { return JSON.parse(localStorage.getItem('dismissed') || '[]'); } catch { return []; } };
function sizeBanners() { document.documentElement.style.setProperty('--banner-h', $('#banners').offsetHeight + 'px'); }
window.addEventListener('resize', sizeBanners);
async function loadBanners() {
  const box = $('#banners');
  try {
    const hide = dismissedAnn();
    const list = (await api('/announcements')).filter((a) => !hide.includes(a.id));
    box.innerHTML = list.map((a) => `<div class="banner ${esc(a.kind)}" data-id="${a.id}">
      <span class="bi">${BANNER_ICON[a.kind] || '📢'}</span><span class="bt">${esc(a.body)}</span>
      <button class="bx" aria-label="Fermer l'annonce">×</button></div>`).join('');
    $$('.bx', box).forEach((b) => (b.onclick = () => {
      localStorage.setItem('dismissed', JSON.stringify([...dismissedAnn(), Number(b.parentElement.dataset.id)].slice(-50)));
      loadBanners();
    }));
  } catch { box.innerHTML = ''; }
  sizeBanners();
}

/* ---------- Sons trolls ---------- */
const soundsEnabled = () => localStorage.getItem('soundOn') !== 'off';
document.addEventListener('pointerdown', () => Sounds.unlock(), { once: true }); // le navigateur exige un geste avant de jouer un son
function sysLine(text) {
  const div = document.createElement('div');
  div.className = 'sys'; div.textContent = text;
  $('#msgs').append(div); $('#msgs').scrollTop = 1e9;
}

/* ---------- Cosmétiques (affichage) ---------- */
const styleOf = (id) => (id && CAT[id] && CAT[id].css) || '';
const myLook = () => ({ eq_name: shop.equipped.name, eq_bubble: shop.equipped.bubble, eq_badge: shop.equipped.badge, eq_frame: shop.equipped.frame });
function nameHTML(username, o = {}) {
  const b = o.eq_badge && CAT[o.eq_badge] ? `<span class="bdg">${CAT[o.eq_badge].emoji}</span>` : '';
  return `${b}<span class="uname" style="${styleOf(o.eq_name)}">${esc(username)}</span>`;
}
const avatarHTML = (username, o = {}, cls = '') =>
  `<div class="avatar ${cls}" style="${styleOf(o.eq_frame)}">${esc(username[0].toUpperCase())}</div>`;

async function loadShop() {
  const s = await api('/shop');
  s.catalog.forEach((i) => (CAT[i.id] = i));
  shop = { points: s.points, today: s.today, cap: s.cap, equipped: s.equipped, owned: new Set(s.owned), catalog: s.catalog, unlimited: !!s.unlimited };
  updatePoints();
}
function updatePoints() {
  $$('.ptsval').forEach((e) => (e.textContent = shop.unlimited ? '∞' : shop.points));
  $('#shopInfo').textContent = shop.unlimited
    ? 'Points illimités (administrateur) : tout est gratuit pour toi.'
    : '1 point par message envoyé. Aujourd\'hui : ' + shop.today + ' / ' + shop.cap + ' points gagnés. Les trophées rapportent des points bonus.';
}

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
    token = d.token; localStorage.setItem('token', token);
    await start();
  } catch (e) { $('#authErr').textContent = e.message; }
};
$('#authPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#authBtn').click(); });

function logout() {
  token = null; me = null; chatWith = null; localStorage.removeItem('token');
  if (socket) socket.disconnect();
  $('#adminTabBtn').hidden = true;
  $('#banners').innerHTML = ''; sizeBanners();
  $('#app').hidden = true;
  $$('.overlay').forEach((o) => (o.hidden = true));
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
  if (token) { try { await start(); return; } catch {} }
  $('#auth').hidden = false;
}

async function start() {
  me = await api('/me');
  await loadShop();
  $('#auth').hidden = true; $('#app').hidden = false;
  $('#adminTabBtn').hidden = !me.is_admin;
  connect(); showTab('chats'); loadBanners();
}

/* ---------- Onglets ---------- */
function showTab(name) {
  $$('.tab').forEach((t) => (t.hidden = t.id !== 'tab-' + name));
  $$('#tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $('#chatEmpty').hidden = name !== 'chats';
  if (name !== 'chats' && chatWith) { chatWith = null; $('#chat').hidden = true; }
  if (name === 'chats') loadConvs();
  if (name === 'cards') loadDecks();
  if (name === 'shop') renderShop();
  if (name === 'profile') renderProfile();
  if (name === 'admin') loadAdmin();
}
$$('#tabbar button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));

/* ---------- Temps réel ---------- */
function connect() {
  if (socket) socket.disconnect();
  socket = io({ auth: { token } });
  socket.on('message', (m) => {
    const other = m.sender_id === me.id ? m.receiver_id : m.sender_id;
    if (chatWith && chatWith.kind === 'user' && chatWith.id === other) {
      addMsg(m);
      if (m.sender_id !== me.id) api('/read/' + other, 'POST').catch(() => {});
    } else if (m.sender_id !== me.id) toast('Nouveau message');
    if (!$('#tab-chats').hidden) loadConvs();
  });
  socket.on('group_message', (m) => {
    if (chatWith && chatWith.kind === 'group' && chatWith.id === m.group_id) {
      addMsg(m);
      if (m.sender_id !== me.id) api('/groups/' + m.group_id + '/read', 'POST').catch(() => {});
    } else if (m.sender_id !== me.id) toast('Nouveau message de groupe');
    if (!$('#tab-chats').hidden) loadConvs();
  });
  socket.on('blocked', (b) => toast(b.reason));
  socket.on('announce', () => { loadBanners(); toast('📢 Nouvelle annonce'); });
  socket.on('announce_removed', () => loadBanners());
  socket.on('sound', (e) => {
    const info = Sounds.list.find((s) => s.id === e.sound);
    if (!info) return;
    const mine = e.from_id === me.id;
    if (soundsEnabled()) Sounds.play(e.sound);
    const here = chatWith && (e.group_id
      ? chatWith.kind === 'group' && chatWith.id === e.group_id
      : chatWith.kind === 'user' && chatWith.id === (mine ? e.to_id : e.from_id));
    const label = info.icon + ' ' + info.label;
    if (e.broadcast) toast('📢 ' + e.from_name + ' diffuse : ' + label);
    else if (here) sysLine((mine ? 'Tu as' : e.from_name + ' a') + ' envoyé un son : ' + label);
    else if (!mine) toast(info.icon + ' ' + e.from_name + ' t\'a envoyé : ' + info.label);
  });
  socket.on('trophy', (e) => {
    shop.points = e.points; updatePoints();
    toast('🏆 Trophée débloqué : ' + e.trophies.map((t) => t.name).join(', ') + (e.bonus ? ' (+' + e.bonus + ' points)' : ''));
    if (!$('#tab-profile').hidden) loadTrophies();
  });
  socket.on('points', (p) => { shop.points = p.points; shop.today = p.today; shop.cap = p.cap; updatePoints(); if (!$('#tab-shop').hidden) renderShop(); });
  socket.on('refresh', (e) => {
    if (!$('#tab-chats').hidden) loadConvs();
    if (chatWith && chatWith.kind === 'group' && chatWith.id === e.group_id) refreshGroup();
  });
}

/* ---------- Discussions ---------- */
const loadConvs = safe(async () => {
  lastConvs = await api('/conversations');
  $('#convs').innerHTML = lastConvs.length ? lastConvs.map((c) => {
    const g = c.kind === 'group';
    const active = chatWith && chatWith.kind === c.kind && String(chatWith.id) === String(c.id);
    return `<button class="row${active ? ' active' : ''}" data-kind="${c.kind}" data-id="${c.id}">
      ${g ? '<div class="avatar group">👥</div>' : avatarHTML(c.username, c)}
      <div class="grow"><div class="name">${g ? esc(c.name) : nameHTML(c.username, c)}</div>
      <div class="sub">${esc(c.last_body || (g ? c.members + ' membres' : 'Dis bonjour !'))}</div></div>
      ${c.unread ? `<span class="badge">${c.unread}</span>` : ''}</button>`;
  }).join('') : '<p class="empty">Aucune discussion. Cherche un pseudo ci-dessus ou crée un groupe.</p>';
  $$('#convs .row').forEach((r) => (r.onclick = () => (r.dataset.kind === 'group' ? openGroup(r.dataset.id) : openChat(r.dataset.id))));
});

function userRows(users, hint) {
  return users.length ? users.map((u) => `
    <button class="row" data-id="${u.id}" data-n="${esc(u.username)}">${avatarHTML(u.username, u)}
    <div class="grow"><div class="name">${nameHTML(u.username, u)}</div>${hint ? `<div class="sub">${hint}</div>` : ''}</div></button>`).join('')
    : '<p class="empty">Aucun pseudo trouvé.</p>';
}
function debounceSearch(input, onResults) {
  let t;
  input.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(safe(async () => {
      const q = input.value.trim();
      onResults(q.length < 2 ? null : await api('/users/search?q=' + encodeURIComponent(q)));
    }), 250);
  });
}
debounceSearch($('#search'), (users) => {
  if (!users) { $('#results').innerHTML = ''; return; }
  $('#results').innerHTML = userRows(users, 'Ajouter et écrire');
  $$('#results .row').forEach((r) => (r.onclick = safe(async () => {
    await api('/contacts', 'POST', { userId: r.dataset.id });
    $('#search').value = ''; $('#results').innerHTML = '';
    openChat(r.dataset.id);
  })));
});

function renderChatHeader() {
  const g = chatWith.kind === 'group';
  $('#chatName').innerHTML = g ? esc(chatWith.name) + ' <span class="muted small-text">' + chatWith.members.length + ' membres</span>' : nameHTML(chatWith.username, chatWith);
  $('#groupInfoBtn').hidden = !g;
}
const openChat = safe(async (id) => {
  const d = await api('/messages/' + id);
  chatWith = { kind: 'user', ...d.user };
  renderChatHeader();
  $('#msgs').innerHTML = ''; d.messages.forEach(addMsg);
  $('#chat').hidden = false; $('#msgInput').focus(); loadConvs();
});
const openGroup = safe(async (id) => {
  const d = await api('/groups/' + id);
  chatWith = { kind: 'group', id: d.group.id, name: d.group.name, owner_id: d.group.owner_id, members: d.members };
  renderChatHeader();
  $('#msgs').innerHTML = ''; d.messages.forEach(addMsg);
  $('#chat').hidden = false; $('#msgInput').focus(); loadConvs();
});
function addMsg(m) {
  const mine = m.sender_id === me.id;
  const div = document.createElement('div');
  div.className = 'msg ' + (mine ? 'out' : 'in');
  const bub = styleOf(m.eq_bubble);
  if (bub) div.setAttribute('style', bub);
  const who = chatWith && chatWith.kind === 'group' && !mine ? `<div class="who">${nameHTML(m.sender_name, m)}</div>` : '';
  div.innerHTML = who + esc(m.body) + '<time>' + hm(m.created_at) + '</time>';
  if (!mine) {
    const b = document.createElement('button');
    b.className = 'rep'; b.textContent = 'Signaler';
    b.onclick = safe(async () => {
      if (!confirm('Signaler ce message aux modérateurs ?')) return;
      await api('/reports', 'POST', { type: chatWith.kind === 'group' ? 'gmessage' : 'message', id: m.id });
      toast('Message signalé');
    });
    div.append(b);
  }
  $('#msgs').append(div);
  $('#msgs').scrollTop = 1e9;
}
$('#soundPanel').innerHTML = Sounds.list.map((s) => `<button type="button" class="snd" data-s="${s.id}">${s.icon} ${esc(s.label)}</button>`).join('');
$('#soundBtn').onclick = () => ($('#soundPanel').hidden = !$('#soundPanel').hidden);
$$('#soundPanel .snd').forEach((b) => (b.onclick = () => {
  if (!chatWith) return;
  socket.emit('sound', chatWith.kind === 'group' ? { group_id: chatWith.id, sound: b.dataset.s } : { to: chatWith.id, sound: b.dataset.s });
  $('#soundPanel').hidden = true;
}));
$('#chatBack').onclick = () => { chatWith = null; $('#chat').hidden = true; $('#groupInfo').hidden = true; loadConvs(); };
$('#sendForm').onsubmit = (e) => {
  e.preventDefault();
  const body = $('#msgInput').value.trim();
  if (!body || !chatWith) return;
  if (chatWith.kind === 'group') socket.emit('group_message', { group_id: chatWith.id, body });
  else socket.emit('message', { to: chatWith.id, body });
  $('#msgInput').value = '';
};

/* ---------- Groupes : création ---------- */
const gn = { members: new Map(), results: null };
function renderGn() {
  $('#gnChips').innerHTML = [...gn.members].map(([id, n]) => `<button class="chip" data-id="${id}">${esc(n)} ×</button>`).join('');
  const source = gn.results || lastConvs.filter((c) => c.kind === 'user');
  const list = source.filter((u) => !gn.members.has(u.id));
  $('#gnList').innerHTML = list.length ? userRows(list, 'Toucher pour ajouter')
    : `<p class="empty">${gn.results ? 'Aucun pseudo trouvé.' : 'Cherche un pseudo pour ajouter des membres.'}</p>`;
  $$('#gnChips .chip').forEach((c) => (c.onclick = () => { gn.members.delete(Number(c.dataset.id)); renderGn(); }));
  $$('#gnList .row').forEach((r) => (r.onclick = () => { gn.members.set(Number(r.dataset.id), r.dataset.n); renderGn(); }));
}
$('#newGroup').onclick = () => {
  gn.members = new Map(); gn.results = null;
  $('#gnName').value = ''; $('#gnSearch').value = '';
  renderGn(); $('#groupNew').hidden = false;
};
debounceSearch($('#gnSearch'), (users) => { gn.results = users; renderGn(); });
$('#gnBack').onclick = () => ($('#groupNew').hidden = true);
$('#gnCreate').onclick = safe(async () => {
  const d = await api('/groups', 'POST', { name: $('#gnName').value, members: [...gn.members.keys()] });
  $('#groupNew').hidden = true; toast('Groupe créé');
  openGroup(d.id);
});

/* ---------- Groupes : infos et gestion ---------- */
async function refreshGroup() {
  try {
    const d = await api('/groups/' + chatWith.id);
    chatWith = { kind: 'group', id: d.group.id, name: d.group.name, owner_id: d.group.owner_id, members: d.members };
    renderChatHeader();
    if (!$('#groupInfo').hidden) renderGroupInfo();
  } catch {
    chatWith = null; $('#chat').hidden = true; $('#groupInfo').hidden = true;
    toast('Tu n\'es plus dans ce groupe');
  }
  loadConvs();
}
function renderGroupInfo() {
  const owner = chatWith.owner_id === me.id;
  $('#giTitle').textContent = chatWith.name;
  $('#giRename').hidden = !owner; $('#giAdd').hidden = !owner; $('#giDelete').hidden = !owner;
  $('#giName').value = chatWith.name;
  $('#giMembers').innerHTML = chatWith.members.map((m) => `
    <div class="row static">${avatarHTML(m.username, m)}
      <div class="grow"><div class="name">${nameHTML(m.username, m)}</div></div>
      ${m.id === chatWith.owner_id ? '<span class="tag">Propriétaire</span>' : ''}
      ${owner && m.id !== me.id ? `<button class="mini del" data-rm="${m.id}">Retirer</button>` : ''}</div>`).join('');
  $$('[data-rm]').forEach((b) => (b.onclick = safe(async () => {
    if (!confirm('Retirer ce membre du groupe ?')) return;
    await api('/groups/' + chatWith.id + '/members/' + b.dataset.rm, 'DELETE');
    refreshGroup();
  })));
}
$('#groupInfoBtn').onclick = () => { renderGroupInfo(); $('#giSearch').value = ''; $('#giResults').innerHTML = ''; $('#groupInfo').hidden = false; };
$('#giBack').onclick = () => ($('#groupInfo').hidden = true);
$('#giSave').onclick = safe(async () => {
  await api('/groups/' + chatWith.id, 'PUT', { name: $('#giName').value });
  toast('Groupe renommé'); refreshGroup();
});
debounceSearch($('#giSearch'), (users) => {
  if (!users) { $('#giResults').innerHTML = ''; return; }
  const free = users.filter((u) => !chatWith.members.some((m) => m.id === u.id));
  $('#giResults').innerHTML = userRows(free, 'Ajouter au groupe');
  $$('#giResults .row').forEach((r) => (r.onclick = safe(async () => {
    await api('/groups/' + chatWith.id + '/members', 'POST', { userId: r.dataset.id });
    $('#giSearch').value = ''; $('#giResults').innerHTML = '';
    toast('Membre ajouté'); refreshGroup();
  })));
});
$('#giLeave').onclick = safe(async () => {
  if (!confirm('Quitter ce groupe ?')) return;
  await api('/groups/' + chatWith.id + '/members/' + me.id, 'DELETE');
  chatWith = null; $('#groupInfo').hidden = true; $('#chat').hidden = true; loadConvs();
});
$('#giDelete').onclick = safe(async () => {
  if (!confirm('Supprimer définitivement ce groupe pour tous ses membres ?')) return;
  await api('/groups/' + chatWith.id, 'DELETE');
  chatWith = null; $('#groupInfo').hidden = true; $('#chat').hidden = true; loadConvs();
});

/* ---------- Boutique ---------- */
$$('#shopSeg button').forEach((b) => (b.onclick = () => {
  shopType = b.dataset.t;
  $$('#shopSeg button').forEach((x) => x.classList.toggle('on', x === b));
  renderShop();
}));
function previewHTML(item) {
  if (item.type === 'name') return `<span class="uname" style="${item.css}">${esc(me.username)}</span>`;
  if (item.type === 'bubble') return `<div class="msg out" style="${item.css}">Salut !</div>`;
  if (item.type === 'badge') return `<span class="big-emoji">${item.emoji}</span>`;
  return avatarHTML(me.username, { eq_frame: item.id });
}
function renderShop() {
  const items = shop.catalog.filter((i) => i.type === shopType);
  $('#shopList').innerHTML = items.map((i) => {
    const owned = i.price === 0 || shop.owned.has(i.id);
    const on = shop.equipped[i.type] === i.id;
    const btn = owned
      ? `<button class="btn small${on ? ' ghost' : ''}" data-eq="${i.id}" data-on="${on}">${on ? 'Retirer' : 'Équiper'}</button>`
      : `<button class="btn small" data-buy="${i.id}" ${!shop.unlimited && shop.points < i.price ? 'disabled title="Pas assez de points"' : ''}>Acheter</button>`;
    return `<div class="row deck shopitem"><div class="prev">${previewHTML(i)}</div>
      <div class="top"><div class="grow"><div class="name">${esc(i.name)}</div>
      <div class="sub">${owned ? (on ? 'Équipé' : 'Possédé') : shop.unlimited ? 'Gratuit pour toi' : '◆ ' + i.price + ' points'}</div></div>${btn}</div></div>`;
  }).join('');
  $$('[data-buy]').forEach((b) => (b.onclick = safe(async () => {
    const r = await api('/shop/buy', 'POST', { itemId: b.dataset.buy });
    shop.points = r.points; shop.owned.add(b.dataset.buy);
    updatePoints(); renderShop(); toast('Objet acheté');
  })));
  $$('[data-eq]').forEach((b) => (b.onclick = safe(async () => {
    const type = CAT[b.dataset.eq].type, off = b.dataset.on === 'true';
    await api('/shop/equip', 'POST', { type, itemId: off ? null : b.dataset.eq });
    shop.equipped[type] = off ? null : b.dataset.eq;
    renderShop(); toast(off ? 'Objet retiré' : 'Objet équipé');
  })));
}

/* ---------- Profil ---------- */
function renderProfile() {
  $('#meAvatar').textContent = me.username[0].toUpperCase();
  $('#meAvatar').setAttribute('style', styleOf(shop.equipped.frame));
  $('#meName').innerHTML = nameHTML(me.username, myLook());
  loadTrophies();
}
const loadTrophies = safe(async () => {
  const list = await api('/trophies');
  $('#trophyCount').textContent = '(' + list.filter((t) => t.earned_at).length + '/' + list.length + ')';
  $('#trophyList').innerHTML = list.map((t) => {
    const pct = Math.round((100 * t.progress) / t.goal);
    return `<div class="row deck trophy ${t.tier}${t.earned_at ? ' got' : ''}">
      <div class="ticon">${t.icon}</div>
      <div class="grow"><div class="name">${esc(t.name)}</div><div class="sub wrap">${esc(t.desc)}</div>
        <div class="bar"><span style="width:${pct}%"></span></div>
        <div class="sub">${t.earned_at ? 'Débloqué' : t.progress + ' / ' + t.goal} · +${t.reward} points</div></div></div>`;
  }).join('');
});
$('#soundOn').checked = soundsEnabled();
$('#soundOn').onchange = () => localStorage.setItem('soundOn', $('#soundOn').checked ? 'on' : 'off');
$('#logout').onclick = logout;
$('#deleteAcc').onclick = safe(async () => {
  if (!confirm('Supprimer définitivement ton compte, tes messages, tes séries et tes points ?')) return;
  await api('/me', 'DELETE'); logout();
});

/* ---------- Cartes de révision ---------- */
$$('#tab-cards .seg button').forEach((b) => (b.onclick = () => {
  deckView = b.dataset.view;
  $$('#tab-cards .seg button').forEach((x) => x.classList.toggle('on', x === b));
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
  $$('#tab-cards .seg button').forEach((x) => x.classList.toggle('on', x.dataset.view === 'mine'));
  $('#deckSearchWrap').hidden = true;
  loadDecks();
});

const openStudy = safe(async (id) => {
  const d = await api('/decks/' + id);
  study = { id: d.id, cards: d.cards, i: 0, flipped: false, sent: false };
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
  if (study.i === study.cards.length - 1 && !study.sent) { // dernière carte atteinte = série révisée (trophées)
    study.sent = true;
    api('/study', 'POST', { deckId: study.id }).catch(() => {});
  }
}
$('#flash').onclick = () => { study.flipped = !study.flipped; renderCard(); };
$('#flash').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#flash').click(); } };
$('#stNext').onclick = () => { study.i = (study.i + 1) % study.cards.length; study.flipped = false; renderCard(); };
$('#stPrev').onclick = () => { study.i = (study.i - 1 + study.cards.length) % study.cards.length; study.flipped = false; renderCard(); };
$('#stBack').onclick = () => ($('#study').hidden = true);

/* ---------- Administration ---------- */
let adminView = 'reports';
$$('#adminSeg button').forEach((b) => (b.onclick = () => {
  adminView = b.dataset.v;
  $$('#adminSeg button').forEach((x) => x.classList.toggle('on', x === b));
  $('#adminSearchWrap').hidden = adminView !== 'users' && adminView !== 'decks';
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
  } else if (adminView === 'words') {
    const m = await api('/admin/moderation');
    const LV = { souple: 'Souple', normal: 'Normal', strict: 'Strict' };
    const LVL = { grave: 'Grave', insulte: 'Insulte', vulgaire: 'Grossier' };
    box.innerHTML = `
      <div class="row deck full"><div class="grow"><div class="name">Niveau de modération des messages</div>
        <div class="seg inline-seg" id="modLevel">${Object.keys(LV).map((k) => `<button data-lv="${k}" class="${m.level === k ? 'on' : ''}">${LV[k]}</button>`).join('')}</div>
        <div class="sub wrap"><b>Souple</b> : propos haineux, racistes, homophobes et menaces. <b>Normal</b> : + insultes. <b>Strict</b> : + langage vulgaire et grossier.
        Dictionnaire intégré : ${m.stats.words} mots, ${m.stats.phrases} expressions, ${m.stats.prefixes} racines (français, anglais, espagnol, portugais, italien, allemand, turc, arabe, russe, polonais).</div></div></div>
      <div class="row deck full"><div class="grow"><div class="name">Tester un texte</div>
        <div class="inline"><input id="modTest" placeholder="Écris un texte à tester…" style="margin:0;flex:1;min-width:180px"><button class="btn small" id="modTestBtn">Tester</button></div>
        <div class="sub wrap" id="modTestOut"></div></div></div>
      <div class="row deck full"><div class="grow"><div class="name">Ajouter un mot</div>
        <div class="inline"><input id="modWord" placeholder="mot ou expression (mot* = tous les mots qui commencent ainsi)" style="margin:0;flex:1;min-width:180px" maxlength="40">
          <select id="modKind"><option value="ban">Interdire</option><option value="allow">Autoriser (faux positif)</option></select>
          <select id="modWLevel"><option value="insulte">Insulte</option><option value="grave">Grave</option><option value="vulgaire">Grossier</option></select>
          <button class="btn small" id="modAdd">Ajouter</button></div></div></div>`
      + (m.words.length ? m.words.map((w) => `
      <div class="row deck"><div class="top"><div class="grow"><div class="name">${esc(w.word)}</div>
        <div class="sub">${w.kind === 'allow' ? 'Autorisé' : 'Interdit, niveau ' + (LVL[w.level] || w.level)}</div></div>
        <span class="tag">${w.kind === 'allow' ? 'Autorisé' : 'Interdit'}</span></div>
        <div class="acts"><button class="del" data-mw="${esc(w.word)}">Supprimer</button></div></div>`).join('')
      : '<p class="empty">Aucun mot personnalisé. Ajoute des mots à bloquer, ou autorise un mot bloqué à tort.</p>');
    $$('#modLevel button').forEach((b) => (b.onclick = safe(async () => {
      await api('/admin/moderation/level', 'POST', { level: b.dataset.lv }); toast('Niveau : ' + LV[b.dataset.lv]); loadAdmin();
    })));
    $('#modTestBtn').onclick = safe(async () => {
      const r = await api('/admin/moderation/test', 'POST', { text: $('#modTest').value });
      const f = (x) => (x ? '🚫 ' + esc(x.word) + ' (' + (LVL[x.level] || x.level) + ')' : '✅ accepté');
      $('#modTestOut').innerHTML = 'Message : ' + f(r.chat) + '<br>Série de cartes : ' + f(r.deck) + '<br>Pseudo / nom de groupe : ' + f(r.pseudo)
        + (r.links > 3 ? '<br>🚫 trop de liens (' + r.links + ')' : '');
    });
    $('#modAdd').onclick = safe(async () => {
      await api('/admin/moderation/words', 'POST', { word: $('#modWord').value, kind: $('#modKind').value, level: $('#modWLevel').value });
      toast('Mot enregistré'); loadAdmin();
    });
    $$('[data-mw]', box).forEach((b) => (b.onclick = safe(async () => {
      await api('/admin/moderation/words?word=' + encodeURIComponent(b.dataset.mw), 'DELETE'); toast('Mot supprimé'); loadAdmin();
    })));
  } else if (adminView === 'news') {
    const list = await api('/admin/announcements');
    box.innerHTML = `
      <div class="row deck full"><div class="grow"><div class="name">Nouvelle annonce</div>
        <textarea id="annText" maxlength="500" placeholder="Ton annonce, affichée en haut pour tout le monde"></textarea>
        <div class="inline">
          <select id="annKind"><option value="info">Info</option><option value="important">Important</option><option value="fete">Fête</option></select>
          <select id="annHours"><option value="1">1 heure</option><option value="24" selected>24 heures</option><option value="168">7 jours</option><option value="0">Illimitée</option></select>
          <button class="btn small" id="annPub">Publier</button></div></div></div>
      <div class="row deck full"><div class="grow"><div class="name">Sons trolls : diffuser à toutes les personnes connectées</div>
        <div class="sound-grid">${Sounds.list.map((s) => `<button type="button" class="snd" data-bs="${s.id}">${s.icon} ${esc(s.label)}</button>`).join('')}</div></div></div>`
      + (list.length ? list.map((a) => `
      <div class="row deck full"><div class="grow"><div class="name">${BANNER_ICON[a.kind] || '📢'} ${esc(a.body)}</div>
        <div class="sub">${a.expires_at ? 'jusqu\'au ' + new Date(a.expires_at).toLocaleString('fr-FR') : 'sans limite de durée'}</div></div>
        <div class="acts"><button class="del" data-an="${a.id}">Supprimer</button></div></div>`).join('')
      : '<p class="empty">Aucune annonce en cours.</p>');
    $('#annPub').onclick = safe(async () => {
      await api('/admin/announcements', 'POST', { body: $('#annText').value, kind: $('#annKind').value, hours: Number($('#annHours').value) });
      toast('Annonce publiée'); loadAdmin();
    });
    $$('[data-an]', box).forEach((b) => (b.onclick = safe(async () => {
      await api('/admin/announcements/' + b.dataset.an, 'DELETE'); toast('Annonce supprimée'); loadAdmin();
    })));
    $$('[data-bs]', box).forEach((b) => (b.onclick = safe(async () => {
      await api('/admin/sound', 'POST', { sound: b.dataset.bs });
    })));
  } else if (adminView === 'decks') {
    const list = await api('/admin/decks?q=' + encodeURIComponent($('#adminSearch').value.trim()));
    box.innerHTML = '<button class="btn ghost full" id="scanBtn">Analyser toutes les séries publiées</button>' + (list.length ? list.map((d) => `
      <div class="row deck"><div class="top" data-open="${d.id}"><div class="grow"><div class="name">${esc(d.title)}</div>
        <div class="sub">par ${esc(d.author)}, ${d.count} carte(s), ${d.reports} signalement(s)</div></div>
        ${d.hidden ? '<span class="tag">Masquée</span>' : ''}</div>
        <div class="acts">
          <button data-d="hide" data-id="${d.id}" data-state="${d.hidden}">${d.hidden ? 'Réafficher' : 'Masquer'}</button>
          <button class="del" data-d="del" data-id="${d.id}" data-confirm="Supprimer cette série ?">Supprimer</button></div></div>`).join('')
      : '<p class="empty">Aucune série publiée.</p>');
    $('#scanBtn').onclick = safe(async () => {
      const r = await api('/admin/decks/scan', 'POST');
      toast(r.scanned + ' séries analysées, ' + r.hidden + ' masquée(s)'); loadAdmin();
    });
    $$('[data-open]', box).forEach((e) => (e.onclick = () => openStudy(e.dataset.open)));
    $$('[data-d]', box).forEach((b) => adminAct(b, (d) => d.d === 'hide'
      ? api('/admin/decks/' + d.id + '/hide', 'POST', { hidden: d.state !== 'true' })
      : api('/admin/decks/' + d.id, 'DELETE')));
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
