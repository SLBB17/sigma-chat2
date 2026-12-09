const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hm = (d) => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

let token = localStorage.getItem('token');
let me = null, socket = null, chatWith = null, lastConvs = [];
let appCfg = {}, sigma = false, registerMode = false, deckView = 'public', editingId = null, shopType = 'name';
let study = { cards: [], i: 0, flipped: false };
const CAT = {}; // catalogue de cosmétiques : id -> objet
let shop = { points: 0, today: 0, cap: 0, equipped: {}, owned: new Set(), catalog: [], unlimited: false, unseen: 0, transfer: {} };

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
/* ---------- Thème de saison ---------- */
let siteTheme = 'default'; // thème réellement appliqué pour tout le monde (l'admin peut en prévisualiser un autre)
const THEME_NAME = { default: 'Classique', noel: 'Noël', paques: 'Pâques', halloween: 'Halloween' };
const THEME_BG = { noel: '#050805', halloween: '#070509', paques: '#070a08' };
const THEME_FX = { noel: ['❄', '❅', '❆', '✨'], halloween: ['🦇', '🎃', '👻', '🕸️'], paques: ['🥚', '🐣', '🌷', '🐇'] };
function applyTheme(name) {
  name = THEME_NAME[name] ? name : 'default';
  document.documentElement.dataset.theme = name;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = THEME_BG[name] || '#000000';
  const fx = $('#fx');
  fx.innerHTML = '';
  const set = THEME_FX[name];
  if (!set || matchMedia('(prefers-reduced-motion: reduce)').matches) return; // pas d'animation si la personne les a désactivées
  const n = innerWidth < 600 ? 12 : 22;
  for (let i = 0; i < n; i++) {
    const s = document.createElement('span');
    s.textContent = set[i % set.length];
    s.style.cssText = 'left:' + Math.random() * 100 + '%;font-size:' + (12 + Math.random() * 16) + 'px;animation-duration:' + (9 + Math.random() * 10)
      + 's;animation-delay:' + -Math.random() * 18 + 's;--dx:' + (Math.random() * 120 - 60) + 'px;--rot:' + Math.round(Math.random() * 360) + 'deg';
    fx.append(s);
  }
}
function setSiteTheme(name) { siteTheme = name; applyTheme(name); }
function autoThemeClient(now = new Date()) { // même règle que sur le serveur, pour l'aperçu du mode Auto
  const y = now.getFullYear(), t = new Date(y, now.getMonth(), now.getDate()).getTime(), md = (m, d) => new Date(y, m - 1, d).getTime(), DAY = 86400000;
  if (t >= md(10, 15) && t <= md(11, 1)) return 'halloween';
  if (t >= md(12, 1) || t <= md(1, 6)) return 'noel';
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const easter = new Date(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1).getTime();
  return t >= easter - 14 * DAY && t <= easter + DAY ? 'paques' : 'default';
}

document.addEventListener('pointerdown', () => Sounds.unlock(), { once: true }); // le navigateur exige un geste avant de jouer un son
function sysLine(text) {
  const div = document.createElement('div');
  div.className = 'sys'; div.textContent = text;
  $('#msgs').append(div); $('#msgs').scrollTop = 1e9;
}

/* ---------- Images dans les discussions ---------- */
const imgCache = new Map(); // id -> promesse d'une adresse locale (l'image est téléchargée avec ton jeton de connexion)
function fetchImage(id) {
  if (!imgCache.has(id)) {
    imgCache.set(id, fetch('/api/images/' + id, { headers: { Authorization: 'Bearer ' + token } })
      .then(async (r) => { if (!r.ok) throw new Error('indisponible'); return URL.createObjectURL(await r.blob()); }));
  }
  return imgCache.get(id);
}
function openLightbox(url) { $('#lbImg').src = url; $('#lightbox').hidden = false; }
$('#lightbox').onclick = () => { $('#lightbox').hidden = true; $('#lbImg').removeAttribute('src'); };
function loadMsgImage(img, id) {
  img.onload = () => { $('#msgs').scrollTop = 1e9; };
  fetchImage(id).then((u) => { img.src = u; img.onclick = () => openLightbox(u); })
    .catch(() => { imgCache.delete(id); img.parentElement.innerHTML = '<span class="sub">Image expirée ou indisponible</span>'; });
}
async function compressImage(file, maxKb) { // réduit à 1280 px et recompresse en JPEG (retire aussi la localisation GPS)
  if (!/^image\//.test(file.type)) throw new Error('Ce fichier n\'est pas une image.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Image illisible (essaie un JPEG, un PNG ou un WebP).'));
      i.src = url;
    });
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale)); c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    for (const q of [0.85, 0.72, 0.6, 0.45]) {
      const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', q));
      if (blob && blob.size <= maxKb * 1024) return blob;
    }
    throw new Error('Image trop lourde, même après compression.');
  } finally { URL.revokeObjectURL(url); }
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
  shop = { points: s.points, today: s.today, cap: s.cap, equipped: s.equipped, owned: new Set(s.owned), catalog: s.catalog, unlimited: !!s.unlimited, unseen: s.unseen || 0, transfer: s.transfer || {} };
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
  imgCache.forEach((p) => p.then((u) => URL.revokeObjectURL(u)).catch(() => {})); imgCache.clear();
  if (socket) socket.disconnect();
  $('#adminTabBtn').hidden = true;
  $('#banners').innerHTML = ''; sizeBanners();
  $('#app').hidden = true;
  $$('.overlay').forEach((o) => (o.hidden = true));
  $('#auth').hidden = false;
}

async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  appCfg = await fetch('/api/config').then((r) => r.json()).catch(() => ({}));
  sigma = !!appCfg.sigma;
  setSiteTheme(appCfg.theme || 'default'); // le thème s'applique dès l'écran de connexion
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
  if (shop.unseen) setTimeout(() => toast('🎁 Tu as reçu ' + shop.unseen + ' cadeau(x) ou virement(s) : Boutique > Cadeaux'), 1200);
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
  if (name !== 'admin') applyTheme(siteTheme); // on quitte l'admin : fin de l'aperçu d'un thème
  if (name !== 'videos') $$('#vidFeed video').forEach((v) => v.pause());
  if (name === 'videos') loadVideos(true);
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
  socket.on('received', (e) => { // cadeau ou virement reçu
    shop.points = e.points; shop.unseen++; updatePoints();
    if (e.kind === 'gift') shop.owned.add(e.item_id);
    const what = e.kind === 'gift' ? 't\'a offert « ' + ((CAT[e.item_id] || {}).name || 'un objet') + ' »' : 't\'a envoyé ' + e.amount + ' points';
    toast('🎁 ' + e.from_name + ' ' + what + (e.message ? ' : ' + e.message : ''));
    if (!$('#tab-shop').hidden) renderShop();
  });
  socket.on('announce', () => { loadBanners(); toast('📢 Nouvelle annonce'); });
  socket.on('announce_removed', () => loadBanners());
  socket.on('theme', (e) => { setSiteTheme(e.theme); if (!$('#tab-admin').hidden && adminView === 'theme') loadAdmin(); });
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
  $('#blockBtn').hidden = g;
  $('#giftBtn').hidden = g;
}
$('#blockBtn').onclick = safe(async () => {
  if (!chatWith || chatWith.kind !== 'user') return;
  if (!confirm('Bloquer ' + chatWith.username + ' ? Tu ne recevras plus ses messages et cette personne ne saura pas qu\'elle est bloquée.')) return;
  await api('/blocks', 'POST', { userId: chatWith.id });
  toast(chatWith.username + ' est bloqué'); chatWith = null; $('#chat').hidden = true; loadConvs();
});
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
  const hasImg = !!m.image_id;
  div.innerHTML = who + (hasImg ? '<div class="mimg"><img alt="Photo envoyée"></div>' : '') + esc(hasImg && m.body === '📷 Photo' ? '' : m.body) + '<time>' + hm(m.created_at) + '</time>';
  if (hasImg) loadMsgImage($('img', div), m.image_id);
  if (!mine) {
    const b = document.createElement('button');
    b.className = 'rep'; b.textContent = 'Signaler';
    b.onclick = safe(async () => {
      if (!confirm('Signaler ce message aux modérateurs ?')) return;
      await api('/reports', 'POST', { type: chatWith.kind === 'group' ? 'gmessage' : 'message', id: m.id });
      toast('Message signalé');
    });
    div.append(b);
    if (chatWith && chatWith.kind === 'group') { // dans un groupe, on peut bloquer l'auteur d'un message
      const k = document.createElement('button');
      k.className = 'rep'; k.textContent = 'Bloquer ' + m.sender_name;
      k.onclick = safe(async () => {
        if (!confirm('Bloquer ' + m.sender_name + ' ? Tu ne verras plus ses messages, y compris dans les groupes.')) return;
        await api('/blocks', 'POST', { userId: m.sender_id });
        toast(m.sender_name + ' est bloqué'); openGroup(chatWith.id);
      });
      div.append(k);
    }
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
$('#imgBtn').onclick = () => $('#imgFile').click();
$('#imgFile').onchange = safe(async () => {
  const file = $('#imgFile').files[0];
  $('#imgFile').value = '';
  if (!file || !chatWith) return;
  toast('Envoi de l\'image…');
  const blob = await compressImage(file, appCfg.imageMaxKb || 1500);
  const r = await fetch('/api/images', { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: 'Bearer ' + token }, body: blob });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Envoi impossible');
  const caption = $('#msgInput').value.trim(); $('#msgInput').value = '';
  if (chatWith.kind === 'group') socket.emit('group_message', { group_id: chatWith.id, body: caption, image_id: d.id });
  else socket.emit('message', { to: chatWith.id, body: caption, image_id: d.id });
});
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
  if (shopType === 'gifts') return renderGifts();
  const items = shop.catalog.filter((i) => i.type === shopType);
  $('#shopList').innerHTML = items.map((i) => {
    const owned = i.price === 0 || shop.owned.has(i.id);
    const on = shop.equipped[i.type] === i.id;
    const btn = owned
      ? `<button class="btn small${on ? ' ghost' : ''}" data-eq="${i.id}" data-on="${on}">${on ? 'Retirer' : 'Équiper'}</button>`
      : `<button class="btn small" data-buy="${i.id}" ${!shop.unlimited && shop.points < i.price ? 'disabled title="Pas assez de points"' : ''}>Acheter</button>`;
    return `<div class="row deck shopitem"><div class="prev">${previewHTML(i)}</div>
      <div class="top"><div class="grow"><div class="name">${esc(i.name)}</div>
      <div class="sub">${owned ? (on ? 'Équipé' : 'Possédé') : shop.unlimited ? 'Gratuit pour toi' : '◆ ' + i.price + ' points'}</div></div>${btn}${i.price > 0 ? `<button class="btn small ghost" data-gift="${i.id}">Offrir</button>` : ''}</div></div>`;
  }).join('');
  $$('[data-gift]').forEach((b) => (b.onclick = () => openSend({ mode: 'gift', itemId: b.dataset.gift })));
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

/* ---------- Cadeaux et virements ---------- */
const TYPE_LABEL = { name: 'Pseudo', bubble: 'Bulle', badge: 'Badge', frame: 'Cadre' };
const sd = { to: null, mode: 'points' };

async function renderGifts() {
  const t = shop.transfer || {};
  $('#shopList').innerHTML = `
    <div class="row deck full"><div class="grow"><div class="name">Envoyer à quelqu'un</div>
      <div class="sub wrap">${shop.unlimited ? 'Points illimités : tes envois ne coûtent rien et n\'ont pas de limite.'
        : 'Maximum ' + t.max + ' points par virement et ' + t.dailyMax + ' points par jour (déjà envoyé aujourd\'hui : ' + t.sentToday + ').'
          + (t.feePercent ? ' Frais de virement : ' + t.feePercent + ' %.' : '') + ' Compte de plus de ' + t.minAgeHours + ' h requis.'}</div>
      <div class="inline"><button class="btn small" id="gfPoints">Virement de points</button>
      <button class="btn small ghost" id="gfItem">Offrir un objet</button></div></div></div>
    <div id="gfHistory" class="full"></div>`;
  $('#gfPoints').onclick = () => openSend({ mode: 'points' });
  $('#gfItem').onclick = () => openSend({ mode: 'gift' });
  try {
    const list = await api('/transfers');
    const had = shop.unseen;
    $('#gfHistory').innerHTML = '<h3 class="sect">Historique</h3>' + (list.length ? list.map((x) => {
      const mine = x.sender_id === me.id;
      const what = x.kind === 'gift' ? '« ' + esc((CAT[x.item_id] || {}).name || x.item_id) + ' »' : x.amount + ' points';
      const who = mine ? 'Tu as envoyé ' + what + ' à ' + esc(x.receiver_name) + (x.fee ? ' (+' + x.fee + ' de frais)' : '')
                       : esc(x.sender_name) + ' t\'a envoyé ' + what;
      return `<div class="row static"><div class="ticon on">${x.kind === 'gift' ? '🎁' : '◆'}</div><div class="grow"><div class="name">${who}</div>
        ${x.message ? `<div class="sub wrap">« ${esc(x.message)} »</div>` : ''}<div class="sub">${new Date(x.created_at).toLocaleString('fr-FR')}</div></div>
        ${!mine && !x.seen ? '<span class="tag">Nouveau</span>' : ''}</div>`;
    }).join('') : '<p class="empty">Aucun cadeau ni virement pour l\'instant.</p>');
    if (had) { await api('/transfers/seen', 'POST'); shop.unseen = 0; }
  } catch (e) { toast(e.message); }
}

function renderSend() {
  const t = shop.transfer || {};
  $$('#sdMode button').forEach((x) => x.classList.toggle('on', x.dataset.m === sd.mode));
  $('#sdPoints').hidden = sd.mode !== 'points'; $('#sdGift').hidden = sd.mode !== 'gift';
  $('#sdTo').innerHTML = sd.to ? `<button class="chip" id="sdClear">Pour : ${esc(sd.to.username)} ×</button>` : '';
  if (sd.to) $('#sdClear').onclick = () => { sd.to = null; renderSend(); };
  $('#sdSearch').hidden = !!sd.to; $('#sdResults').hidden = !!sd.to;
  $('#sdInfo').textContent = shop.unlimited ? 'Points illimités : cet envoi ne te coûte rien.'
    : (sd.mode === 'points' ? 'Maximum ' + t.max + ' points par virement' + (t.feePercent ? ', ' + t.feePercent + ' % de frais en plus' : '') + '. '
      : 'L\'objet est payé au prix de la boutique. ') + 'Tu as ' + shop.points + ' points ; limite du jour : ' + Math.max(0, t.dailyMax - t.sentToday) + ' points restants.';
}
function openSend({ mode = 'points', itemId = null, to = null } = {}) {
  sd.mode = mode; sd.to = to;
  $('#sdItem').innerHTML = shop.catalog.filter((i) => i.price > 0)
    .map((i) => `<option value="${i.id}">${TYPE_LABEL[i.type]} · ${esc(i.name)} (${i.price} pts)</option>`).join('');
  if (itemId) $('#sdItem').value = itemId;
  $('#sdSearch').value = ''; $('#sdResults').innerHTML = ''; $('#sdAmount').value = ''; $('#sdNote').value = '';
  renderSend();
  $('#send').hidden = false;
}
$$('#sdMode button').forEach((b) => (b.onclick = () => { sd.mode = b.dataset.m; renderSend(); }));
debounceSearch($('#sdSearch'), (users) => {
  if (!users) { $('#sdResults').innerHTML = ''; return; }
  $('#sdResults').innerHTML = userRows(users, 'Envoyer à cette personne');
  $$('#sdResults .row').forEach((r) => (r.onclick = () => {
    sd.to = users.find((u) => String(u.id) === r.dataset.id); renderSend();
  }));
});
$('#sdBack').onclick = () => ($('#send').hidden = true);
$('#giftBtn').onclick = () => { if (chatWith && chatWith.kind === 'user') openSend({ to: chatWith }); };
$('#sdGo').onclick = safe(async () => {
  if (!sd.to) throw new Error('Choisis une personne');
  $('#sdGo').disabled = true;
  try {
    const note = $('#sdNote').value;
    const r = sd.mode === 'points'
      ? await api('/transfers/points', 'POST', { toUserId: sd.to.id, amount: Number($('#sdAmount').value), message: note })
      : await api('/transfers/gift', 'POST', { toUserId: sd.to.id, itemId: $('#sdItem').value, message: note });
    shop.points = r.points; shop.transfer.sentToday = r.sentToday; updatePoints();
    toast(sd.mode === 'points' ? 'Virement envoyé à ' + r.to : 'Cadeau offert à ' + r.to + ' !');
    if (chatWith && chatWith.kind === 'user' && chatWith.id === sd.to.id) sysLine('🎁 Tu as envoyé un ' + (sd.mode === 'points' ? 'virement' : 'cadeau') + ' à ' + r.to);
    $('#send').hidden = true;
    if (!$('#tab-shop').hidden) renderShop();
  } finally { $('#sdGo').disabled = false; }
});

/* ---------- Profil ---------- */
function renderProfile() {
  $('#meAvatar').textContent = me.username[0].toUpperCase();
  $('#meAvatar').setAttribute('style', styleOf(shop.equipped.frame));
  $('#meName').innerHTML = nameHTML(me.username, myLook());
  loadTrophies(); loadBlocks();
}
const loadBlocks = safe(async () => {
  const list = await api('/blocks');
  $('#blockList').innerHTML = list.length ? list.map((u) => `
    <div class="row static">${avatarHTML(u.username, u)}<div class="grow"><div class="name">${nameHTML(u.username, u)}</div></div>
    <button class="mini" data-unblock="${u.id}">Débloquer</button></div>`).join('')
    : '<p class="empty">Tu n\'as bloqué personne.</p>';
  $$('[data-unblock]').forEach((b) => (b.onclick = safe(async () => {
    await api('/blocks/' + b.dataset.unblock, 'DELETE'); toast('Contact débloqué'); loadBlocks();
  })));
});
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
$('#inviteBtn').onclick = safe(async () => {
  const data = { title: 'Sigma Chat', text: 'Rejoins-moi sur Sigma Chat : discussions, groupes, cartes de révision, trophées et cosmétiques !', url: location.origin };
  if (navigator.share) { try { await navigator.share(data); } catch {} return; }
  await navigator.clipboard.writeText(data.url);
  toast('Lien copié : colle-le où tu veux !');
});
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

/* ---------- Vidéos : shorts, vidéos longues, mes vidéos ---------- */
let vidKind = 'short', vidCfg = null, shortsMuted = true, shortObs = null, moreObs = null;
const vids = new Map(); // id -> vidéo (pour le lecteur)
const vidFmt = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
const vidDur = (v) => (v.source === 'youtube' ? 'YouTube' : vidFmt(v.duration));
const ytThumb = (id) => 'https://i.ytimg.com/vi/' + encodeURIComponent(id) + '/hqdefault.jpg';
const ytFrame = (id, extra = '') => `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?playsinline=1&rel=0${extra}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin" title="Vidéo YouTube"></iframe>`;
function ytLoad(emb) { // charge le lecteur YouTube (muet pour que l'autoplay soit autorisé)
  if ($('iframe', emb)) return;
  emb.insertAdjacentHTML('beforeend', ytFrame(emb.dataset.yt, '&autoplay=1&mute=1&loop=1&playlist=' + encodeURIComponent(emb.dataset.yt)));
  emb.classList.add('on');
}
function ytUnload(emb) { const f = $('iframe', emb); if (f) f.remove(); emb.classList.remove('on'); }
const vidConfig = async () => (vidCfg ||= await api('/videos/config'));
const VID_STATUS = { pending: 'En attente de validation', published: 'Publiée', hidden: 'Masquée' };

$$('#vidSeg button').forEach((b) => (b.onclick = () => {
  vidKind = b.dataset.k;
  $$('#vidSeg button').forEach((x) => x.classList.toggle('on', x === b));
  loadVideos(true);
}));

function shortHTML(v) {
  return `<div class="short" data-id="${v.id}"><div class="s-wrap">
    ${v.source === 'youtube'
      ? `<div class="s-embed" data-yt="${esc(v.external_id)}"><img src="${esc(ytThumb(v.external_id))}" alt=""><button class="s-play" aria-label="Lire">▶</button></div>`
      : `<video src="${esc(v.url)}" loop playsinline preload="metadata" muted></video>`}
    <div class="s-info"><div>${nameHTML(v.author, v)}</div><div class="s-title">${esc(v.title)}</div></div>
    <div class="s-side">
      <button class="s-btn${v.liked ? ' on' : ''}" data-like="${v.id}" aria-label="J'aime">❤<small>${v.likes}</small></button>
      ${v.source === 'youtube' ? '' : `<button class="s-btn" data-mute aria-label="Son">${shortsMuted ? '🔇' : '🔊'}</button>`}
      <button class="s-btn" data-vrep="${v.id}" aria-label="Signaler">⚑</button>
    </div></div></div>`;
}
function cardHTML(v) {
  return `<div class="row deck vcard" data-play="${v.id}"><div class="vthumb">
    ${v.source === 'youtube' ? `<img src="${esc(ytThumb(v.external_id))}" alt="" loading="lazy">` : `<video src="${esc(v.url)}#t=0.5" preload="metadata" muted playsinline></video>`}<span class="vdur">${vidDur(v)}</span></div>
    <div class="top"><div class="grow"><div class="name">${esc(v.title)}</div>
    <div class="sub">${nameHTML(v.author, v)}</div><div class="sub">${v.views} vue(s), ❤ ${v.likes}</div></div></div></div>`;
}

const toggleLike = safe(async (id, btn) => {
  const r = await api('/videos/' + id + '/like', 'POST');
  btn.classList.toggle('on', r.liked);
  const small = $('small', btn); if (small) small.textContent = r.likes; else btn.textContent = '❤ ' + r.likes;
  const v = vids.get(Number(id)); if (v) { v.liked = r.liked; v.likes = r.likes; }
});
const reportVideo = safe(async (id) => {
  if (!confirm('Signaler cette vidéo aux modérateurs ?')) return;
  await api('/reports', 'POST', { type: 'video', id }); toast('Vidéo signalée');
});

function wireShorts() {
  const feed = $('#vidFeed');
  $$('.short', feed).forEach((el) => {
    if (el.dataset.wired) return;
    el.dataset.wired = '1';
    const video = $('video', el), emb = $('.s-embed', el);
    if (video) video.onclick = () => (video.paused ? video.play() : video.pause());
    if (emb) $('.s-play', emb).onclick = () => ytLoad(emb);
    $('[data-like]', el).onclick = (e) => toggleLike(el.dataset.id, e.currentTarget);
    $('[data-vrep]', el).onclick = () => reportVideo(el.dataset.id);
    const muteBtn = $('[data-mute]', el);
    if (muteBtn) muteBtn.onclick = () => {
      shortsMuted = !shortsMuted;
      $$('#vidFeed video').forEach((x) => (x.muted = shortsMuted));
      $$('#vidFeed [data-mute]').forEach((x) => (x.textContent = shortsMuted ? '🔇' : '🔊'));
    };
    shortObs.observe(el);
  });
}
function setupShortObservers() {
  if (shortObs) shortObs.disconnect();
  shortObs = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      const video = $('video', e.target), emb = $('.s-embed', e.target);
      if (e.isIntersecting && e.intersectionRatio >= 0.6) {
        if (video) { video.muted = shortsMuted; video.play().catch(() => {}); }
        if (emb) ytLoad(emb);
        if (!e.target.dataset.seen) { e.target.dataset.seen = '1'; api('/videos/' + e.target.dataset.id + '/view', 'POST').catch(() => {}); }
      } else { if (video) video.pause(); if (emb) ytUnload(emb); }
    });
  }, { root: $('#vidFeed'), threshold: [0, 0.6] });
}

let vidMore = null; // { before }
const loadVideos = safe(async (reset = true) => {
  const cfg = await vidConfig();
  const feed = $('#vidFeed'), note = $('#vidNote');
  $$('#vidFeed video').forEach((v) => v.pause());
  if (!cfg.enabled) {
    feed.innerHTML = ''; $('#uploadBtn').hidden = true; note.hidden = false;
    note.textContent = me.is_admin ? 'Les vidéos ne sont pas encore configurées : ajoute les variables S3_* sur Render (voir le README).' : 'Les vidéos arrivent bientôt !';
    return;
  }
  note.hidden = true; $('#uploadBtn').hidden = false;
  if (vidKind === 'mine') {
    feed.className = 'vgrid list';
    const list = await api('/videos/mine');
    list.forEach((v) => vids.set(v.id, v));
    feed.innerHTML = list.length ? list.map((v) => `
      <div class="row deck"><div class="top" data-play="${v.id}"><div class="grow"><div class="name">${esc(v.title)}</div>
        <div class="sub">${v.kind === 'short' ? 'Short' : 'Vidéo longue'}, ${vidDur(v)}, ${v.views} vue(s), ❤ ${v.likes}</div></div>
        <span class="tag">${VID_STATUS[v.status] || v.status}</span></div>
        <div class="acts"><button class="del" data-vdel="${v.id}">Supprimer</button></div></div>`).join('')
      : '<p class="empty">Tu n\'as pas encore publié de vidéo. Touche « Publier » pour commencer.</p>';
    $$('[data-play]', feed).forEach((e) => (e.onclick = () => openPlayer(Number(e.dataset.play))));
    $$('[data-vdel]', feed).forEach((b) => (b.onclick = safe(async () => {
      if (!confirm('Supprimer cette vidéo ?')) return;
      await api('/videos/' + b.dataset.vdel, 'DELETE'); toast('Vidéo supprimée'); loadVideos(true);
    })));
    return;
  }
  const isShort = vidKind === 'short';
  const url = '/videos?kind=' + vidKind + (reset || !vidMore ? '' : '&before=' + vidMore);
  const d = await api(url);
  d.videos.forEach((v) => vids.set(v.id, v));
  if (reset) { feed.className = isShort ? 'shorts' : 'vgrid list'; feed.innerHTML = ''; feed.scrollTop = 0; }
  $$('.vmore, .vsentinel', feed).forEach((x) => x.remove());
  if (!d.videos.length && reset) {
    feed.innerHTML = '<p class="empty">Aucune vidéo pour le moment. Sois le premier à publier !</p>'; return;
  }
  feed.insertAdjacentHTML('beforeend', d.videos.map(isShort ? shortHTML : cardHTML).join(''));
  vidMore = d.videos.length ? d.videos[d.videos.length - 1].id : null;
  if (isShort) {
    if (reset || !shortObs) setupShortObservers();
    wireShorts();
    if (d.more) { // charge la suite quand on arrive au dernier short
      feed.insertAdjacentHTML('beforeend', '<div class="vsentinel"></div>');
      if (moreObs) moreObs.disconnect();
      moreObs = new IntersectionObserver((en) => { if (en[0].isIntersecting) { moreObs.disconnect(); loadVideos(false); } }, { root: feed });
      moreObs.observe($('.vsentinel', feed));
    }
  } else {
    $$('[data-play]', feed).forEach((e) => (e.onclick = () => openPlayer(Number(e.dataset.play))));
    if (d.more) {
      feed.insertAdjacentHTML('beforeend', '<button class="btn ghost full vmore">Voir plus</button>');
      $('.vmore', feed).onclick = () => loadVideos(false);
    }
  }
});

/* Lecteur (vidéos longues, Mes vidéos, admin) */
function openPlayer(id) {
  const v = vids.get(id); if (!v) return;
  $('#plTitle').textContent = v.title;
  const p = $('#plVideo'), emb = $('#plEmbed');
  if (v.source === 'youtube') { p.pause(); p.removeAttribute('src'); p.hidden = true; emb.hidden = false; emb.innerHTML = ytFrame(v.external_id, '&autoplay=1'); }
  else { emb.hidden = true; emb.innerHTML = ''; p.hidden = false; p.src = v.url; p.play().catch(() => {}); }
  $('#plMeta').innerHTML = `<div>${nameHTML(v.author, v)}</div>
    <div class="sub">${v.views} vue(s)${v.status && v.status !== 'published' ? ' · ' + (VID_STATUS[v.status] || v.status) : ''}</div>
    <p class="vdesc">${esc(v.description || '')}</p>
    <div class="inline"><button class="btn small ${v.liked ? '' : 'ghost'}" id="plLike">❤ ${v.likes}</button>
    ${v.owner_id === me.id ? '' : '<button class="btn small ghost" id="plRep">Signaler</button>'}</div>`;
  $('#plLike').onclick = (e) => toggleLike(id, e.currentTarget);
  const rep = $('#plRep'); if (rep) rep.onclick = () => reportVideo(id);
  $('#player').hidden = false;
  if (v.status === 'published') api('/videos/' + id + '/view', 'POST').catch(() => {});
}
$('#plBack').onclick = () => { $('#plEmbed').innerHTML = ''; $('#plVideo').pause(); $('#plVideo').removeAttribute('src'); $('#player').hidden = true; };

/* Envoi d'une vidéo : directement vers le stockage (le serveur ne reçoit pas le fichier) */
let upKind = 'short', upSrc = 'youtube';
const readDuration = (file) => new Promise((resolve, reject) => {
  const v = document.createElement('video'), url = URL.createObjectURL(file);
  v.preload = 'metadata';
  v.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(Math.ceil(v.duration || 0)); };
  v.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Impossible de lire cette vidéo (essaie un fichier MP4).')); };
  v.src = url;
});
const putFile = (url, file, type, onProgress) => new Promise((resolve, reject) => {
  const x = new XMLHttpRequest();
  x.open('PUT', url);
  x.setRequestHeader('Content-Type', type);
  x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((100 * e.loaded) / e.total)); };
  x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error('Échec de l\'envoi (' + x.status + '). Vérifie la configuration CORS du stockage.')));
  x.onerror = () => reject(new Error('Envoi impossible : vérifie la configuration CORS du stockage.'));
  x.send(file);
});
function upInfoText(cfg) {
  if (upSrc === 'youtube')
    return 'Publie ta vidéo sur YouTube (en « publique » ou « non répertoriée », intégration autorisée), puis colle son lien ici. Aucun fichier à envoyer, aucune limite de durée.';
  return upKind === 'short'
    ? 'Short : ' + cfg.shortMaxSec + ' secondes maximum, ' + cfg.shortMaxMb + ' Mo maximum. MP4, WebM ou MOV.'
    : 'Vidéo longue : ' + cfg.longMaxMin + ' minutes maximum, ' + cfg.longMaxMb + ' Mo maximum. MP4, WebM ou MOV.';
}
async function refreshUp() {
  const cfg = await vidConfig();
  if (!cfg.upload) upSrc = 'youtube'; // pas de stockage configuré : liens YouTube seulement
  $$('#upSrc button').forEach((x) => { x.classList.toggle('on', x.dataset.s === upSrc); if (x.dataset.s === 'file') x.hidden = !cfg.upload; });
  $('#upLink').hidden = upSrc !== 'youtube'; $('#upFile').hidden = upSrc !== 'file';
  $('#upTitle').placeholder = upSrc === 'youtube' ? 'Titre (facultatif : repris de YouTube)' : 'Titre';
  $('#upInfo').textContent = upInfoText(cfg) + (cfg.review && !me.is_admin ? ' Tes premières vidéos sont vérifiées par un modérateur avant publication.' : '');
}
$$('#upKind button').forEach((b) => (b.onclick = safe(async () => {
  upKind = b.dataset.k;
  $$('#upKind button').forEach((x) => x.classList.toggle('on', x === b));
  await refreshUp();
})));
$$('#upSrc button').forEach((b) => (b.onclick = safe(async () => { upSrc = b.dataset.s; await refreshUp(); })));
$('#uploadBtn').onclick = safe(async () => {
  $('#upFile').value = ''; $('#upLink').value = ''; $('#upTitle').value = ''; $('#upDesc').value = ''; $('#upCert').checked = false;
  $('#upBar').hidden = true;
  await refreshUp();
  $('#upload').hidden = false;
});
async function sendYoutube() {
  const link = $('#upLink').value.trim();
  if (!link) throw new Error('Colle le lien de ta vidéo YouTube');
  if (!$('#upCert').checked) throw new Error('Coche la case de certification');
  $('#upGo').disabled = true;
  try {
    const r = await api('/videos/youtube', 'POST', { url: link, kind: upKind, title: $('#upTitle').value, description: $('#upDesc').value, certified: true });
    toast(r.status === 'published' ? 'Vidéo publiée !' : 'Vidéo envoyée : elle sera visible après validation.');
    $('#upload').hidden = true;
    vidKind = 'mine';
    $$('#vidSeg button').forEach((x) => x.classList.toggle('on', x.dataset.k === 'mine'));
    loadVideos(true);
  } finally { $('#upGo').disabled = false; }
}
$('#upBack').onclick = () => ($('#upload').hidden = true);
$('#upGo').onclick = safe(async () => {
  const cfg = await vidConfig();
  if (upSrc === 'youtube') return sendYoutube();
  const file = $('#upFile').files[0];
  if (!file) throw new Error('Choisis une vidéo');
  const title = $('#upTitle').value.trim();
  if (!title) throw new Error('Donne un titre à ta vidéo');
  if (!$('#upCert').checked) throw new Error('Coche la case de certification');
  const maxMb = upKind === 'short' ? cfg.shortMaxMb : cfg.longMaxMb;
  if (file.size > maxMb * 1048576) throw new Error('Fichier trop lourd (maximum ' + maxMb + ' Mo)');
  const duration = await readDuration(file);
  if (upKind === 'short' && duration > cfg.shortMaxSec) throw new Error('Un short dure ' + cfg.shortMaxSec + ' secondes maximum (ta vidéo : ' + duration + ' s)');
  if (upKind === 'long' && duration > cfg.longMaxMin * 60) throw new Error('Une vidéo longue dure ' + cfg.longMaxMin + ' minutes maximum');
  const bar = $('#upBar'), fill = $('span', bar);
  $('#upGo').disabled = true; bar.hidden = false; fill.style.width = '0%';
  try {
    const type = file.type || 'video/mp4';
    const u = await api('/videos/upload-url', 'POST', { kind: upKind, contentType: type, size: file.size });
    await putFile(u.uploadUrl, file, u.contentType, (p) => (fill.style.width = p + '%'));
    const r = await api('/videos/' + u.id + '/complete', 'POST', { title, description: $('#upDesc').value, duration, certified: true });
    toast(r.status === 'published' ? 'Vidéo publiée !' : 'Vidéo envoyée : elle sera visible après validation.');
    $('#upload').hidden = true;
    vidKind = 'mine';
    $$('#vidSeg button').forEach((x) => x.classList.toggle('on', x.dataset.k === 'mine'));
    loadVideos(true);
  } finally { $('#upGo').disabled = false; bar.hidden = true; }
});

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
    st.reports + ' signalement(s) ouvert(s), ' + st.banned + ' banni(s), ' + st.pending_videos + ' vidéo(s) à valider, ' + st.image_mb + ' Mo d\'images stockées';
  const box = $('#adminList');
  if (adminView !== 'theme') applyTheme(siteTheme); // sort de la vue Thème : on enlève l'aperçu
  if (adminView === 'reports') {
    const list = await api('/admin/reports');
    box.innerHTML = list.length ? list.map((r) => `
      <div class="row deck"><div class="grow">
        <div class="name">${r.type === 'deck' ? 'Série' : r.type === 'video' ? 'Vidéo' : 'Message'} de ${esc(r.target_name)}</div>
        <div class="sub wrap">${esc(r.snippet)}</div>
        ${(r.snippet.match(/\[image #(\d+)\]/) || [])[1] ? `<button class="mini" data-rimg="${(r.snippet.match(/\[image #(\d+)\]/) || [])[1]}">Voir l'image</button>` : ''}
        <div class="sub">signalé par ${esc(r.reporter_name)}</div></div>
        <div class="acts">
          <button data-a="dismiss" data-id="${r.id}">Ignorer</button>
          ${r.type === 'deck' ? `<button class="del" data-a="delete_deck" data-id="${r.id}" data-confirm="Supprimer cette série ?">Supprimer la série</button>` : ''}
          ${r.type === 'video' ? `<button class="del" data-a="delete_video" data-id="${r.id}" data-confirm="Supprimer cette vidéo ?">Supprimer la vidéo</button>` : ''}
          <button class="del" data-a="ban" data-id="${r.id}" data-confirm="Bannir l'auteur ?">Bannir l'auteur</button>
        </div></div>`).join('') : '<p class="empty">Aucun signalement ouvert.</p>';
    $$('[data-rimg]', box).forEach((b) => (b.onclick = safe(async () => { openLightbox(await fetchImage(Number(b.dataset.rimg))); })));
    $$('[data-a]', box).forEach((b) => adminAct(b, (d) => api('/admin/reports/' + d.id + '/resolve', 'POST', { action: d.a })));
  } else if (adminView === 'theme') {
    const t = await api('/admin/theme');
    const MODES = [['auto', 'Auto'], ['default', 'Classique'], ['noel', 'Noël 🎄'], ['paques', 'Pâques 🐣'], ['halloween', 'Halloween 🎃']];
    box.innerHTML = `<div class="row deck full"><div class="grow"><div class="name">Thème du site</div>
      <div class="sub wrap">Déplace le curseur : tu vois un <b>aperçu</b> (toi seul). « Appliquer » change le style pour <b>tout le monde</b>, tout de suite.
      <b>Auto</b> suit la date : Halloween du 15 octobre au 1er novembre, Noël du 1er décembre au 6 janvier, Pâques de 2 semaines avant jusqu'au lundi de Pâques.</div>
      <input type="range" id="thSlider" class="slider" min="0" max="${MODES.length - 1}" step="1" value="${Math.max(0, MODES.findIndex((m) => m[0] === t.mode))}">
      <div class="ticks">${MODES.map((m) => `<span>${m[1]}</span>`).join('')}</div>
      <div class="sub wrap" id="thState"></div>
      <div class="inline"><button class="btn small" id="thApply">Appliquer pour tout le monde</button>
      <button class="btn small ghost" id="thReset">Annuler l'aperçu</button></div></div></div>`;
    const chosen = () => MODES[Number($('#thSlider').value)];
    const preview = () => {
      const [mode, label] = chosen();
      const shown = mode === 'auto' ? autoThemeClient() : mode;
      applyTheme(shown);
      $('#thState').textContent = 'Aperçu : ' + label + (mode === 'auto' ? ' (aujourd\'hui : ' + THEME_NAME[shown] + ')' : '')
        + (mode === t.mode ? ' · c\'est le réglage actuel du site' : '') + '.';
    };
    $('#thSlider').oninput = preview;
    $('#thReset').onclick = () => { $('#thSlider').value = Math.max(0, MODES.findIndex((m) => m[0] === t.mode)); preview(); };
    $('#thApply').onclick = safe(async () => {
      const r = await api('/admin/theme', 'POST', { mode: chosen()[0] });
      setSiteTheme(r.effective); toast('Thème appliqué pour tout le monde : ' + THEME_NAME[r.effective]); loadAdmin();
    });
    preview();
  } else if (adminView === 'videos') {
    const list = await api('/admin/videos');
    list.forEach((v) => vids.set(v.id, v));
    const ST = { pending: 'À valider', published: 'Publiée', hidden: 'Masquée' };
    box.innerHTML = list.length ? list.map((v) => `
      <div class="row deck"><div class="top" data-pv="${v.id}"><div class="grow"><div class="name">${esc(v.title)}</div>
        <div class="sub">par ${esc(v.author)}, ${v.kind === 'short' ? 'short' : 'longue'}, ${vidDur(v)}, ${Math.round(v.size / 1048576)} Mo, ${v.views} vue(s), ${v.reports} signalement(s)</div></div>
        <span class="tag">${ST[v.status] || v.status}</span></div>
        <div class="acts">
          <button data-vplay="${v.id}">Regarder</button>
          ${v.status === 'pending' ? `<button data-vd="approve" data-id="${v.id}">Approuver</button>` : ''}
          ${v.status === 'published' ? `<button data-vd="hide" data-id="${v.id}" data-state="false">Masquer</button>` : ''}
          ${v.status === 'hidden' ? `<button data-vd="hide" data-id="${v.id}" data-state="true">Réafficher</button>` : ''}
          <button class="del" data-vd="del" data-id="${v.id}" data-confirm="Supprimer cette vidéo et son fichier ?">Supprimer</button></div></div>`).join('')
      : '<p class="empty">Aucune vidéo pour le moment.</p>';
    $$('[data-pv]', box).forEach((e) => (e.onclick = () => openPlayer(Number(e.dataset.pv))));
    $$('[data-vplay]', box).forEach((b) => (b.onclick = () => openPlayer(Number(b.dataset.vplay))));
    $$('[data-vd]', box).forEach((b) => adminAct(b, (d) => {
      if (d.vd === 'approve') return api('/admin/videos/' + d.id + '/approve', 'POST');
      if (d.vd === 'hide') return api('/admin/videos/' + d.id + '/hide', 'POST', { hidden: d.state !== 'true' });
      return api('/admin/videos/' + d.id, 'DELETE');
    }));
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
    const [list, tr] = await Promise.all([api('/admin/log'), api('/admin/transfers')]);
    box.innerHTML = '<h3 class="sect full">Infractions</h3>' + (list.length ? list.map((l) => `
      <div class="row"><div class="grow"><div class="name">${esc(l.username || 'compte supprimé')} : ${esc(l.kind)}</div>
      <div class="sub wrap">${esc(l.detail)}</div>
      <div class="sub">${new Date(l.created_at).toLocaleString('fr-FR')}</div></div></div>`).join('')
      : '<p class="empty">Aucune infraction détectée.</p>')
      + '<h3 class="sect full">Derniers virements et cadeaux</h3>' + (tr.length ? tr.map((t) => `
      <div class="row"><div class="grow"><div class="name">${esc(t.sender_name)} → ${esc(t.receiver_name)}</div>
      <div class="sub wrap">${t.kind === 'gift' ? 'Cadeau : ' + esc((CAT[t.item_id] || {}).name || t.item_id) + ' (' + t.amount + ' pts)' : t.amount + ' points' + (t.fee ? ' (+' + t.fee + ' de frais)' : '')}${t.message ? ' · « ' + esc(t.message) + ' »' : ''}</div>
      <div class="sub">${new Date(t.created_at).toLocaleString('fr-FR')}</div></div></div>`).join('')
      : '<p class="empty">Aucun échange.</p>');
  }
});

boot();
