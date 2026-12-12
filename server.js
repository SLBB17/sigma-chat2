const express = require('express');
const http = require('http');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { pool, init } = require('./db');
const mod = require('./moderation');
const cos = require('./cosmetics');
const trophies = require('./trophies');
const s3 = require('./s3');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'secret-local-a-changer';
const SIGMA_LOGIN_URL = process.env.SIGMA_LOGIN_URL || '';
const PSEUDO_RE = /^[A-Za-z0-9_]{3,20}$/;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || '';
// Sons trolls : les ids doivent exister dans public/sounds.js
const SOUND_IDS = ['airhorn', 'trombone', 'siren', 'error', 'ding', 'boing', 'laser', 'rimshot', 'prout', 'alarm'];
const soundLast = new Map(); // anti-spam : un son toutes les 5 secondes par personne

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json({ limit: '300kb' }));
app.use(express.static('public'));

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    res.status(500).json({ error: 'Erreur serveur' });
  });
const sign = (u) => jwt.sign({ id: u.id, username: u.username }, JWT_SECRET, { expiresIn: '30d' });
const like = (s) => String(s || '').trim().replace(/[%_\\]/g, '');

async function auth(req, res, next) {
  try {
    const p = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), JWT_SECRET);
    const r = await pool.query('SELECT id, username, is_admin, banned, muted_until FROM users WHERE id=$1', [p.id]);
    const u = r.rows[0];
    if (!u) return res.status(401).json({ error: 'Compte introuvable' });
    if (u.banned) return res.status(401).json({ error: 'Ce compte a été banni.' });
    req.user = { id: u.id, username: u.username, is_admin: u.is_admin, muted: !!u.muted_until && new Date(u.muted_until) > new Date() };
    next();
  } catch {
    res.status(401).json({ error: 'Non connecté' });
  }
}
const adminOnly = (req, res, next) => (req.user.is_admin ? next() : res.status(403).json({ error: 'Réservé aux administrateurs' }));
const admin = [auth, adminOnly]; // à utiliser avec ...admin pour les routes réservées à l'admin

/* Modération automatique : chaque infraction = 1 avertissement.
   3 avertissements = sourdine de 30 min, 6 = 60 min, 9 = bannissement automatique. Les admins sont exemptés. */
async function strike(userId, kind, detail, weight = 1) {
  const r = await pool.query('UPDATE users SET strikes = strikes + $2 WHERE id=$1 AND NOT is_admin RETURNING strikes', [userId, weight]);
  if (!r.rows[0]) return 'warned';
  const n = r.rows[0].strikes, old = n - weight;
  await pool.query('INSERT INTO mod_log(user_id, kind, detail) VALUES($1,$2,$3)', [userId, kind, String(detail).slice(0, 200)]);
  if (n >= 9) { await pool.query('UPDATE users SET banned=true WHERE id=$1', [userId]); return 'banned'; }
  const tiers = Math.floor(n / 3);
  if (tiers > Math.floor(old / 3)) { // on franchit un palier de 3 : sourdine de 30 min x palier
    await pool.query("UPDATE users SET muted_until = now() + ($2 * interval '30 minutes') WHERE id=$1", [userId, tiers]);
    return 'muted';
  }
  return 'warned';
}
/* Modération des séries publiées : langage interdit, trop de liens, publications trop rapides.
   Une tentative de publier du contenu interdit donne un avertissement (comme pour les messages). */
const deckText = (d) => [d.title, d.description, ...d.cards.map((c) => c.front + ' ' + c.back)].join(' ');
async function deckIssue(user, d) {
  if (!d.published || user.is_admin) return null;
  if (user.muted) return 'Tu es en sourdine : tu ne peux pas publier pour le moment.';
  const text = deckText(d);
  const bad = mod.badWords(text, 'deck');
  if (bad || mod.countLinks(text) > 3) {
    const st = await strike(user.id, bad ? 'serie_langage' : 'serie_liens', text.slice(0, 150));
    let msg = bad ? 'Cette série contient un langage interdit : elle ne peut pas être publiée.' : 'Cette série contient trop de liens : elle ne peut pas être publiée.';
    if (st === 'banned') msg += ' Ton compte a été banni.';
    else if (st === 'muted') msg += ' Tu es mis en sourdine.';
    return msg;
  }
  if (!mod.allowPublish(user.id)) return 'Tu publies trop vite, réessaie dans quelques minutes.';
  return null;
}

app.get('/health', (req, res) => res.send('ok'));
app.get('/api/config', (req, res) => res.json({ sigma: !!SIGMA_LOGIN_URL, imageMaxKb: IMG.maxKb, theme: effectiveTheme() }));

/* ---------- Connexion via Sigma Exchange (option B) ----------
   Sigma Chat envoie l'identifiant et le mot de passe à la route de connexion
   de Sigma Exchange. Si elle répond OK, le compte est créé/retrouvé ici.
   ADAPTE les noms de champs (variables SIGMA_FIELD_*) et la lecture de la réponse. */
async function sigmaLogin(username, password) {
  const r = await fetch(SIGMA_LOGIN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      [process.env.SIGMA_FIELD_USER || 'username']: username,
      [process.env.SIGMA_FIELD_PASS || 'password']: password
    })
  });
  if (!r.ok) return null;
  const data = await r.json().catch(() => ({}));
  return data.username || (data.user && data.user.username) || username;
}

/* ---------- Comptes ---------- */
app.post('/api/register', wrap(async (req, res) => {
  if (SIGMA_LOGIN_URL) return res.status(403).json({ error: 'Connecte-toi avec ton compte Sigma Exchange.' });
  const { username, password } = req.body || {};
  if (!PSEUDO_RE.test(username || '')) return res.status(400).json({ error: 'Pseudo : 3 à 20 caractères (lettres, chiffres, _)' });
  if (mod.badWords(username, 'pseudo')) return res.status(400).json({ error: 'Ce pseudo n\'est pas autorisé' });
  if (ADMIN_USERNAME && username.toLowerCase() === ADMIN_USERNAME.toLowerCase()) return res.status(409).json({ error: 'Ce pseudo est déjà pris' });
  if (!password || password.length < 6) return res.status(400).json({ error: 'Mot de passe : 6 caractères minimum' });
  const hash = await bcrypt.hash(password, 10);
  try {
    // username_lower est UNIQUE : un pseudo pris ne peut pas être repris tant que le compte existe.
    // Si le compte est supprimé, la ligne disparaît et le pseudo redevient libre.
    const r = await pool.query(
      'INSERT INTO users(username, username_lower, password_hash) VALUES($1,$2,$3) RETURNING id, username',
      [username, username.toLowerCase(), hash]
    );
    await joinInfoGroup(r.rows[0].id).catch(() => {});
    res.json({ token: sign(r.rows[0]), user: r.rows[0] });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ce pseudo est déjà pris' });
    throw e;
  }
}));

app.post('/api/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Champs manquants' });
  let user;
  if (SIGMA_LOGIN_URL) {
    const name = await sigmaLogin(username, password);
    if (!name) return res.status(401).json({ error: 'Identifiants Sigma Exchange invalides' });
    if (!PSEUDO_RE.test(name)) return res.status(400).json({ error: 'Le pseudo Sigma Exchange doit faire 3 à 20 caractères (lettres, chiffres, _)' });
    const r = await pool.query(
      `INSERT INTO users(username, username_lower) VALUES($1,$2)
       ON CONFLICT (username_lower) DO UPDATE SET username = EXCLUDED.username
       RETURNING id, username, banned, is_admin`,
      [name, name.toLowerCase()]
    );
    user = r.rows[0];
    if (ADMIN_USERNAME && name.toLowerCase() === ADMIN_USERNAME.toLowerCase() && !user.is_admin) {
      await pool.query('UPDATE users SET is_admin=true WHERE id=$1', [user.id]);
      user.is_admin = true;
    }
  } else {
    const r = await pool.query('SELECT id, username, password_hash, banned, is_admin FROM users WHERE username_lower=$1', [username.toLowerCase()]);
    const u = r.rows[0];
    if (!u || !u.password_hash || !(await bcrypt.compare(password, u.password_hash)))
      return res.status(401).json({ error: 'Pseudo ou mot de passe incorrect' });
    user = u;
  }
  if (user.banned) return res.status(403).json({ error: 'Ce compte a été banni.' });
  await joinInfoGroup(user.id).catch(() => {});
  if (user.is_admin) await ensureInfoGroup().catch((e) => console.error(e));
  res.json({ token: sign(user), user: { id: user.id, username: user.username, is_admin: user.is_admin } });
}));

app.get('/api/me', auth, wrap(async (req, res) => {
  const r = await pool.query('SELECT eq_name, eq_bubble, eq_badge, eq_frame FROM users WHERE id=$1', [req.user.id]);
  res.json({ id: req.user.id, username: req.user.username, is_admin: req.user.is_admin, ...r.rows[0] });
}));

app.delete('/api/me', auth, wrap(async (req, res) => {
  await releaseGroups(req.user.id);
  await deleteUserVideos(req.user.id);
  await pool.query('DELETE FROM users WHERE id=$1', [req.user.id]); // libère le pseudo
  res.json({ ok: true });
}));

/* ---------- Contacts & conversations ---------- */
app.get('/api/users/search', auth, wrap(async (req, res) => {
  const q = like(req.query.q).toLowerCase();
  if (q.length < 2) return res.json([]);
  const r = await pool.query(
    'SELECT id, username, eq_name, eq_bubble, eq_badge, eq_frame FROM users WHERE username_lower LIKE $1 AND id<>$2 AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id=users.id AND b.blocked_id=$2) OR (b.blocker_id=$2 AND b.blocked_id=users.id)) ORDER BY username_lower LIMIT 10',
    [q + '%', req.user.id]
  );
  res.json(r.rows);
}));

app.post('/api/contacts', auth, wrap(async (req, res) => {
  const id = parseInt(req.body.userId, 10);
  if (!id || id === req.user.id) return res.status(400).json({ error: 'Contact invalide' });
  await pool.query(
    'INSERT INTO contacts(user_id, contact_id) SELECT $1, id FROM users WHERE id=$2 AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id=users.id AND b.blocked_id=$1) ON CONFLICT DO NOTHING',
    [req.user.id, id]
  );
  checkSoon(req.user.id);
  res.json({ ok: true });
}));

/* ---------- Contacts bloqués ----------
   Bloquer quelqu'un : tu ne vois plus ses messages (privés ni dans les groupes), il disparaît de tes recherches et de tes discussions,
   et il ne reçoit aucun avertissement : ses messages lui semblent envoyés mais ne te sont jamais livrés (même après un déblocage).
   Les administrateurs ne peuvent pas être bloqués. */
const isBlockedBy = async (blockerId, userId) =>
  (await pool.query('SELECT 1 FROM blocks WHERE blocker_id=$1 AND blocked_id=$2', [blockerId, userId])).rows.length > 0;

app.get('/api/blocks', auth, wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT u.id, u.username, u.eq_name, u.eq_bubble, u.eq_badge, u.eq_frame FROM blocks b
     JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=$1 ORDER BY b.created_at DESC`, [req.user.id]);
  res.json(r.rows);
}));

app.post('/api/blocks', auth, wrap(async (req, res) => {
  const id = parseInt((req.body || {}).userId, 10);
  if (!id || id === req.user.id) return res.status(400).json({ error: 'Action impossible' });
  const t = (await pool.query('SELECT is_admin FROM users WHERE id=$1', [id])).rows[0];
  if (!t) return res.status(404).json({ error: 'Utilisateur introuvable' });
  if (t.is_admin) return res.status(400).json({ error: 'Tu ne peux pas bloquer un administrateur.' });
  await pool.query('INSERT INTO blocks(blocker_id, blocked_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [req.user.id, id]);
  await pool.query('DELETE FROM contacts WHERE user_id=$1 AND contact_id=$2', [req.user.id, id]);
  io.to('u:' + req.user.id).emit('refresh', {});
  res.json({ ok: true });
}));

app.delete('/api/blocks/:id', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM blocks WHERE blocker_id=$1 AND blocked_id=$2', [req.user.id, parseInt(req.params.id, 10)]);
  io.to('u:' + req.user.id).emit('refresh', {});
  res.json({ ok: true });
}));

const MSG_SELECT = `SELECT m.id, m.sender_id, m.receiver_id, m.body, m.image_id, m.created_at, u.username AS sender_name,
  u.eq_name, u.eq_bubble, u.eq_badge, u.eq_frame FROM messages m JOIN users u ON u.id=m.sender_id`;
const GMSG_SELECT = `SELECT gm.id, gm.group_id, gm.sender_id, gm.body, gm.image_id, gm.created_at, u.username AS sender_name,
  u.eq_name, u.eq_bubble, u.eq_badge, u.eq_frame FROM chat_group_messages gm JOIN users u ON u.id=gm.sender_id`;

app.get('/api/conversations', auth, wrap(async (req, res) => {
  const users = await pool.query(
    `SELECT u.id, u.username, u.eq_name, u.eq_bubble, u.eq_badge, u.eq_frame,
      (SELECT body FROM messages m WHERE ((m.sender_id=$1 AND m.receiver_id=u.id) OR (m.sender_id=u.id AND m.receiver_id=$1)) AND NOT (m.receiver_id=$1 AND m.hidden_for_receiver) ORDER BY m.id DESC LIMIT 1) AS last_body,
      (SELECT created_at FROM messages m WHERE ((m.sender_id=$1 AND m.receiver_id=u.id) OR (m.sender_id=u.id AND m.receiver_id=$1)) AND NOT (m.receiver_id=$1 AND m.hidden_for_receiver) ORDER BY m.id DESC LIMIT 1) AS last_at,
      (SELECT COUNT(*) FROM messages m WHERE m.sender_id=u.id AND m.receiver_id=$1 AND NOT m.is_read AND NOT m.hidden_for_receiver)::int AS unread
     FROM users u
     WHERE u.id IN (
       SELECT contact_id FROM contacts WHERE user_id=$1
       UNION SELECT sender_id FROM messages WHERE receiver_id=$1 AND NOT hidden_for_receiver
       UNION SELECT receiver_id FROM messages WHERE sender_id=$1)
     AND u.id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id=$1)`,
    [req.user.id]
  );
  const groups = await pool.query(
    `SELECT g.id, g.name, g.read_only, g.is_system,
      (SELECT body FROM chat_group_messages gm WHERE gm.group_id=g.id AND gm.id > mem.from_id AND NOT EXISTS (SELECT 1 FROM blocks bl WHERE bl.blocker_id=$1 AND bl.blocked_id=gm.sender_id) ORDER BY gm.id DESC LIMIT 1) AS last_body,
      COALESCE((SELECT created_at FROM chat_group_messages gm WHERE gm.group_id=g.id AND gm.id > mem.from_id AND NOT EXISTS (SELECT 1 FROM blocks bl WHERE bl.blocker_id=$1 AND bl.blocked_id=gm.sender_id) ORDER BY gm.id DESC LIMIT 1), mem.joined_at) AS last_at,
      (SELECT COUNT(*) FROM chat_group_messages gm WHERE gm.group_id=g.id AND gm.id > GREATEST(mem.last_read_id, mem.from_id) AND gm.sender_id<>$1 AND NOT EXISTS (SELECT 1 FROM blocks bl WHERE bl.blocker_id=$1 AND bl.blocked_id=gm.sender_id))::int AS unread,
      (SELECT COUNT(*) FROM chat_group_members x WHERE x.group_id=g.id)::int AS members
     FROM chat_groups g JOIN chat_group_members mem ON mem.group_id=g.id AND mem.user_id=$1`,
    [req.user.id]
  );
  const all = [...users.rows.map((u) => ({ kind: 'user', ...u })), ...groups.rows.map((g) => ({ kind: 'group', ...g }))];
  const t = (x) => (x.last_at ? new Date(x.last_at).getTime() : 0);
  all.sort((a, b) => t(b) - t(a) || String(a.username || a.name).localeCompare(String(b.username || b.name)));
  res.json(all);
}));

app.get('/api/messages/:id', auth, wrap(async (req, res) => {
  const other = parseInt(req.params.id, 10);
  const u = await pool.query('SELECT id, username, eq_name, eq_bubble, eq_badge, eq_frame FROM users WHERE id=$1', [other]);
  if (!u.rows[0]) return res.status(404).json({ error: 'Utilisateur introuvable' });
  if (await isBlockedBy(req.user.id, other)) return res.status(403).json({ error: 'Contact bloqué' });
  const r = await pool.query(
    `SELECT * FROM (${MSG_SELECT}
      WHERE ((m.sender_id=$1 AND m.receiver_id=$2) OR (m.sender_id=$2 AND m.receiver_id=$1)) AND NOT (m.receiver_id=$1 AND m.hidden_for_receiver)
      ORDER BY m.id DESC LIMIT 100) t ORDER BY id`,
    [req.user.id, other]
  );
  await pool.query('UPDATE messages SET is_read=true WHERE sender_id=$1 AND receiver_id=$2 AND NOT is_read', [other, req.user.id]);
  res.json({ user: u.rows[0], messages: r.rows });
}));

app.post('/api/read/:id', auth, wrap(async (req, res) => {
  await pool.query('UPDATE messages SET is_read=true WHERE sender_id=$1 AND receiver_id=$2 AND NOT is_read', [parseInt(req.params.id, 10), req.user.id]);
  res.json({ ok: true });
}));

/* ---------- Cartes de révision ---------- */
function cleanDeck(b) {
  const title = String(b.title || '').trim().slice(0, 100);
  const description = String(b.description || '').trim().slice(0, 300);
  const cards = (Array.isArray(b.cards) ? b.cards : []).slice(0, 200)
    .map((c) => ({ front: String(c.front || '').trim().slice(0, 500), back: String(c.back || '').trim().slice(0, 1000) }))
    .filter((c) => c.front && c.back);
  return { title, description, cards, published: !!b.published };
}
async function saveCards(client, deckId, cards) {
  await client.query('DELETE FROM cards WHERE deck_id=$1', [deckId]);
  for (let i = 0; i < cards.length; i++)
    await client.query('INSERT INTO cards(deck_id, front, back, position) VALUES($1,$2,$3,$4)', [deckId, cards[i].front, cards[i].back, i]);
}
async function tx(fn) {
  const client = await pool.connect();
  try { await client.query('BEGIN'); const out = await fn(client); await client.query('COMMIT'); return out; }
  catch (e) { await client.query('ROLLBACK'); throw e; }
  finally { client.release(); }
}
const DECK_LIST = `SELECT d.id, d.title, d.description, d.published, d.hidden, u.username AS author,
  (SELECT COUNT(*) FROM cards c WHERE c.deck_id=d.id)::int AS count
  FROM decks d JOIN users u ON u.id=d.owner_id`;

app.get('/api/decks/public', auth, wrap(async (req, res) => {
  const q = like(req.query.q);
  const r = await pool.query(
    DECK_LIST + ` WHERE d.published AND NOT d.hidden AND ($1='' OR d.title ILIKE '%'||$1||'%' OR u.username ILIKE '%'||$1||'%')
    ORDER BY d.updated_at DESC LIMIT 50`, [q]);
  res.json(r.rows);
}));

app.get('/api/decks/mine', auth, wrap(async (req, res) => {
  const r = await pool.query(DECK_LIST + ' WHERE d.owner_id=$1 ORDER BY d.updated_at DESC', [req.user.id]);
  res.json(r.rows);
}));

app.get('/api/decks/:id', auth, wrap(async (req, res) => {
  const d = await pool.query(
    'SELECT d.id, d.owner_id, d.title, d.description, d.published, d.hidden, u.username AS author FROM decks d JOIN users u ON u.id=d.owner_id WHERE d.id=$1',
    [parseInt(req.params.id, 10)]);
  const deck = d.rows[0];
  if (!deck || (deck.owner_id !== req.user.id && !req.user.is_admin && (!deck.published || deck.hidden))) return res.status(404).json({ error: 'Série introuvable' });
  const c = await pool.query('SELECT front, back FROM cards WHERE deck_id=$1 ORDER BY position', [deck.id]);
  res.json({ ...deck, cards: c.rows });
}));

app.post('/api/decks', auth, wrap(async (req, res) => {
  const d = cleanDeck(req.body || {});
  if (!d.title) return res.status(400).json({ error: 'Donne un titre à la série' });
  if (!d.cards.length) return res.status(400).json({ error: 'Ajoute au moins une carte complète' });
  const issue = await deckIssue(req.user, d);
  if (issue) return res.status(400).json({ error: issue });
  const id = await tx(async (client) => {
    const r = await client.query(
      'INSERT INTO decks(owner_id, title, description, published) VALUES($1,$2,$3,$4) RETURNING id',
      [req.user.id, d.title, d.description, d.published]);
    await saveCards(client, r.rows[0].id, d.cards);
    return r.rows[0].id;
  });
  checkSoon(req.user.id);
  res.json({ id });
}));

app.put('/api/decks/:id', auth, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const d = cleanDeck(req.body || {});
  if (!d.title) return res.status(400).json({ error: 'Donne un titre à la série' });
  if (!d.cards.length) return res.status(400).json({ error: 'Ajoute au moins une carte complète' });
  const issue = await deckIssue(req.user, d);
  if (issue) return res.status(400).json({ error: issue });
  const ok = await tx(async (client) => {
    const r = await client.query(
      'UPDATE decks SET title=$1, description=$2, published=$3, updated_at=now() WHERE id=$4 AND owner_id=$5 RETURNING id',
      [d.title, d.description, d.published, id, req.user.id]);
    if (!r.rows[0]) return false;
    await saveCards(client, id, d.cards);
    return true;
  });
  if (!ok) return res.status(404).json({ error: 'Série introuvable' });
  checkSoon(req.user.id);
  res.json({ ok: true });
}));

app.post('/api/decks/:id/publish', auth, wrap(async (req, res) => {
  if (req.body.published) {
    const t = await pool.query(
      `SELECT d.title, d.description, COALESCE((SELECT string_agg(front || ' ' || back, ' ') FROM cards WHERE deck_id=d.id), '') AS txt
       FROM decks d WHERE d.id=$1 AND d.owner_id=$2`, [parseInt(req.params.id, 10), req.user.id]);
    if (t.rows[0]) {
      const issue = await deckIssue(req.user, { published: true, title: t.rows[0].title, description: t.rows[0].description, cards: [{ front: t.rows[0].txt, back: '' }] });
      if (issue) return res.status(400).json({ error: issue });
    }
  }
  const r = await pool.query('UPDATE decks SET published=$1, updated_at=now() WHERE id=$2 AND owner_id=$3 RETURNING id',
    [!!req.body.published, parseInt(req.params.id, 10), req.user.id]);
  if (!r.rows[0]) return res.status(404).json({ error: 'Série introuvable' });
  checkSoon(req.user.id);
  res.json({ ok: true });
}));

app.delete('/api/decks/:id', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM decks WHERE id=$1 AND owner_id=$2', [parseInt(req.params.id, 10), req.user.id]);
  res.json({ ok: true });
}));

/* ---------- Trophées ---------- */
async function getStats(userId) {
  const r = await pool.query(
    `SELECT u.msg_count, u.points_total,
      (SELECT COUNT(*) FROM decks d WHERE d.owner_id=u.id)::int AS decks,
      (SELECT COUNT(*) FROM decks d WHERE d.owner_id=u.id AND d.published AND NOT d.hidden)::int AS published,
      (SELECT COUNT(*) FROM cards c JOIN decks d ON d.id=c.deck_id WHERE d.owner_id=u.id)::int AS cards,
      (SELECT COUNT(*) FROM chat_groups g WHERE g.owner_id=u.id)::int AS groups,
      (SELECT COUNT(*) FROM contacts c WHERE c.user_id=u.id)::int AS contacts,
      (SELECT COUNT(*) FROM user_cosmetics x WHERE x.user_id=u.id)::int AS owned,
      (SELECT COUNT(*) FROM study_log sl WHERE sl.user_id=u.id)::int AS studied,
      (SELECT COUNT(*) FROM transfers t WHERE t.sender_id=u.id)::int AS gifts_sent,
      (SELECT COUNT(*) FROM videos v WHERE v.owner_id=u.id AND v.status='published')::int AS videos,
      COALESCE((SELECT SUM(v.views) FROM videos v WHERE v.owner_id=u.id AND v.status='published'), 0)::int AS video_views,
      GREATEST(0, (CURRENT_DATE - u.created_at::date))::int AS days,
      ((u.eq_name IS NOT NULL) OR (u.eq_bubble IS NOT NULL) OR (u.eq_badge IS NOT NULL) OR (u.eq_frame IS NOT NULL)) AS equipped
     FROM users u WHERE u.id=$1`, [userId]);
  return r.rows[0];
}

/* Débloque les trophées atteints, ajoute les points bonus et prévient le joueur en direct. */
async function checkTrophies(userId) {
  const stats = await getStats(userId);
  if (!stats) return;
  const have = new Set((await pool.query('SELECT trophy_id FROM user_trophies WHERE user_id=$1', [userId])).rows.map((r) => r.trophy_id));
  const won = [];
  for (const t of trophies.TROPHIES) {
    if (have.has(t.id) || (Number(stats[t.metric]) || 0) < t.goal) continue;
    const r = await pool.query('INSERT INTO user_trophies(user_id, trophy_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING trophy_id', [userId, t.id]);
    if (r.rows[0]) won.push(t);
  }
  if (!won.length) return;
  const bonus = won.reduce((n, t) => n + t.reward, 0);
  const pts = (await pool.query('UPDATE users SET points = points + $1 WHERE id=$2 RETURNING points', [bonus, userId])).rows[0].points;
  io.to('u:' + userId).emit('trophy', { trophies: won.map((t) => ({ id: t.id, name: t.name, icon: t.icon, reward: t.reward })), bonus, points: pts });
}
const checkSoon = (userId) => checkTrophies(userId).catch((e) => console.error(e));

app.get('/api/trophies', auth, wrap(async (req, res) => {
  const stats = await getStats(req.user.id);
  const earned = new Map((await pool.query('SELECT trophy_id, earned_at FROM user_trophies WHERE user_id=$1', [req.user.id])).rows.map((r) => [r.trophy_id, r.earned_at]));
  res.json(trophies.TROPHIES.map((t) => ({
    id: t.id, name: t.name, desc: t.desc, icon: t.icon, tier: t.tier, reward: t.reward, goal: t.goal,
    progress: Math.min(Number(stats[t.metric]) || 0, t.goal), earned_at: earned.get(t.id) || null
  })));
}));

app.post('/api/study', auth, wrap(async (req, res) => { // appelé quand on arrive à la dernière carte d'une série
  const id = parseInt((req.body || {}).deckId, 10);
  const d = (await pool.query('SELECT owner_id, published, hidden FROM decks WHERE id=$1', [id])).rows[0];
  if (!d || (d.owner_id !== req.user.id && (!d.published || d.hidden))) return res.status(404).json({ error: 'Série introuvable' });
  await pool.query('INSERT INTO study_log(user_id, deck_id, day) VALUES($1,$2,CURRENT_DATE) ON CONFLICT DO NOTHING', [req.user.id, id]);
  checkSoon(req.user.id);
  res.json({ ok: true });
}));

/* ---------- Boutique de cosmétiques ---------- */
app.get('/api/shop', auth, wrap(async (req, res) => {
  const u = (await pool.query(
    `SELECT points, CASE WHEN points_day = CURRENT_DATE THEN points_today ELSE 0 END AS today,
            eq_name, eq_bubble, eq_badge, eq_frame FROM users WHERE id=$1`, [req.user.id])).rows[0];
  const owned = (await pool.query('SELECT item_id FROM user_cosmetics WHERE user_id=$1', [req.user.id])).rows.map((r) => r.item_id);
  const unseen = (await pool.query('SELECT COUNT(*)::int AS n FROM transfers WHERE receiver_id=$1 AND NOT seen', [req.user.id])).rows[0].n;
  res.json({
    points: u.points, today: u.today, cap: cos.DAILY_CAP, owned, catalog: cos.CATALOG, unlimited: !!req.user.is_admin,
    unseen, transfer: { max: TR.max, dailyMax: TR.dailyMax, feePercent: TR.feePercent, minAgeHours: TR.minAgeHours, sentToday: await sentToday(req.user.id) },
    equipped: { name: u.eq_name, bubble: u.eq_bubble, badge: u.eq_badge, frame: u.eq_frame }
  });
}));

app.post('/api/shop/buy', auth, wrap(async (req, res) => {
  const item = cos.byId[(req.body || {}).itemId];
  if (!item) return res.status(404).json({ error: 'Objet introuvable' });
  const out = await tx(async (client) => {
    if (req.user.is_admin) { // points illimités pour l'administrateur : rien n'est débité
      await client.query('INSERT INTO user_cosmetics(user_id, item_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [req.user.id, item.id]);
      return { points: (await client.query('SELECT points FROM users WHERE id=$1', [req.user.id])).rows[0].points };
    }
    if (item.price === 0) return { points: (await client.query('SELECT points FROM users WHERE id=$1', [req.user.id])).rows[0].points };
    const own = await client.query('SELECT 1 FROM user_cosmetics WHERE user_id=$1 AND item_id=$2', [req.user.id, item.id]);
    if (own.rows[0]) return { error: 'Tu possèdes déjà cet objet' };
    const r = await client.query('UPDATE users SET points = points - $1 WHERE id=$2 AND points >= $1 RETURNING points', [item.price, req.user.id]);
    if (!r.rows[0]) return { error: 'Pas assez de points' };
    await client.query('INSERT INTO user_cosmetics(user_id, item_id) VALUES($1,$2)', [req.user.id, item.id]);
    return { points: r.rows[0].points };
  });
  if (out.error) return res.status(400).json(out);
  checkSoon(req.user.id);
  res.json(out);
}));

app.post('/api/shop/equip', auth, wrap(async (req, res) => {
  const { type, itemId } = req.body || {};
  const col = cos.COLUMN[type];
  if (!col) return res.status(400).json({ error: 'Type inconnu' });
  if (itemId) {
    const item = cos.byId[itemId];
    if (!item || item.type !== type) return res.status(404).json({ error: 'Objet introuvable' });
    if (item.price > 0) {
      const own = await pool.query('SELECT 1 FROM user_cosmetics WHERE user_id=$1 AND item_id=$2', [req.user.id, itemId]);
      if (!own.rows[0]) return res.status(403).json({ error: 'Achète d\'abord cet objet' });
    }
  }
  await pool.query(`UPDATE users SET ${col}=$1 WHERE id=$2`, [itemId || null, req.user.id]); // col vient d'une liste fixe
  checkSoon(req.user.id);
  res.json({ ok: true });
}));

/* ---------- Groupes ---------- */
const GROUP_MAX = 50;          // membres par groupe
const GROUPS_OWNED_MAX = 10;   // groupes créés par personne
const isMember = async (gid, uid) => (await pool.query('SELECT 1 FROM chat_group_members WHERE group_id=$1 AND user_id=$2', [gid, uid])).rows.length > 0;
async function notifyGroup(gid, extraIds = []) {
  const m = await pool.query('SELECT user_id FROM chat_group_members WHERE group_id=$1', [gid]);
  const rooms = [...new Set([...m.rows.map((r) => r.user_id), ...extraIds])].map((id) => 'u:' + id);
  if (rooms.length) io.to(rooms).emit('refresh', { group_id: gid });
}
async function groupAudience(gid, senderId) { // membres qui doivent recevoir : tous, sauf ceux qui ont bloqué l'expéditeur
  const r = await pool.query(
    `SELECT m.user_id FROM chat_group_members m WHERE m.group_id=$1
     AND (m.user_id=$2 OR NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id=m.user_id AND b.blocked_id=$2))`, [gid, senderId]);
  return r.rows.map((x) => 'u:' + x.user_id);
}
/* Groupe « Informations » : créé automatiquement, tout le monde y entre (inscription et connexion), seuls les admins y écrivent. */
const INFO_GROUP_NAME = '📢 Informations';
async function ensureInfoGroup() {
  let g = (await pool.query('SELECT id FROM chat_groups WHERE is_system LIMIT 1')).rows[0];
  if (!g) {
    const a = (await pool.query('SELECT id FROM users WHERE is_admin ORDER BY id LIMIT 1')).rows[0];
    if (!a) return null; // pas encore d'admin : on réessaie au prochain démarrage ou à la connexion d'un admin
    g = (await pool.query('INSERT INTO chat_groups(name, owner_id, read_only, is_system) VALUES($1,$2,true,true) RETURNING id', [INFO_GROUP_NAME, a.id])).rows[0];
  }
  await pool.query('INSERT INTO chat_group_members(group_id, user_id) SELECT $1, u.id FROM users u WHERE NOT u.banned ON CONFLICT DO NOTHING', [g.id]);
  return g.id;
}
const joinInfoGroup = (userId) => pool.query(
  'INSERT INTO chat_group_members(group_id, user_id) SELECT g.id, $1 FROM chat_groups g WHERE g.is_system ON CONFLICT DO NOTHING', [userId]);
async function releaseGroups(userId) { // un groupe ne reste jamais sans propriétaire
  const owned = await pool.query('SELECT id FROM chat_groups WHERE owner_id=$1', [userId]);
  for (const g of owned.rows) {
    const next = await pool.query('SELECT user_id FROM chat_group_members WHERE group_id=$1 AND user_id<>$2 ORDER BY joined_at LIMIT 1', [g.id, userId]);
    if (next.rows[0]) await pool.query('UPDATE chat_groups SET owner_id=$1 WHERE id=$2', [next.rows[0].user_id, g.id]);
    else await pool.query('DELETE FROM chat_groups WHERE id=$1', [g.id]);
  }
}
const markGroupRead = (gid, uid) => pool.query(
  `UPDATE chat_group_members SET last_read_id = GREATEST(last_read_id, COALESCE((SELECT MAX(id) FROM chat_group_messages WHERE group_id=$1), 0))
   WHERE group_id=$1 AND user_id=$2`, [gid, uid]);
const cleanGroupName = (v) => String(v || '').trim().slice(0, 40);

app.post('/api/groups', auth, wrap(async (req, res) => {
  if (req.user.muted) return res.status(400).json({ error: 'Tu es en sourdine : tu ne peux pas créer de groupe pour le moment.' });
  const name = cleanGroupName(req.body.name);
  if (!name) return res.status(400).json({ error: 'Donne un nom au groupe' });
  if (!req.user.is_admin && mod.badWords(name, 'pseudo')) return res.status(400).json({ error: 'Ce nom de groupe n\'est pas autorisé' });
  const ids = [...new Set((Array.isArray(req.body.members) ? req.body.members : []).map((n) => parseInt(n, 10)).filter((n) => n && n !== req.user.id))].slice(0, GROUP_MAX - 1);
  const owned = await pool.query('SELECT COUNT(*)::int AS n FROM chat_groups WHERE owner_id=$1', [req.user.id]);
  if (owned.rows[0].n >= GROUPS_OWNED_MAX) return res.status(400).json({ error: 'Tu as atteint la limite de ' + GROUPS_OWNED_MAX + ' groupes créés.' });
  const readOnly = !!req.body.readonly && !!req.user.is_admin; // groupe en lecture seule : seuls les admins écrivent
  const id = await tx(async (client) => {
    const g = await client.query('INSERT INTO chat_groups(name, owner_id, read_only) VALUES($1,$2,$3) RETURNING id', [name, req.user.id, readOnly]);
    const gid = g.rows[0].id;
    await client.query('INSERT INTO chat_group_members(group_id, user_id) VALUES($1,$2)', [gid, req.user.id]);
    if (ids.length) await client.query(
      'INSERT INTO chat_group_members(group_id, user_id) SELECT $1, id FROM users WHERE id = ANY($2::int[]) AND NOT banned AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id=users.id AND b.blocked_id=$3) ON CONFLICT DO NOTHING', [gid, ids, req.user.id]);
    return gid;
  });
  await notifyGroup(id);
  checkSoon(req.user.id);
  res.json({ id });
}));

app.get('/api/groups/:id', auth, wrap(async (req, res) => {
  const gid = parseInt(req.params.id, 10);
  const me = await pool.query('SELECT from_id FROM chat_group_members WHERE group_id=$1 AND user_id=$2', [gid, req.user.id]);
  if (!me.rows[0]) return res.status(404).json({ error: 'Groupe introuvable' });
  const g = (await pool.query('SELECT id, name, owner_id, read_only, is_system FROM chat_groups WHERE id=$1', [gid])).rows[0];
  const members = await pool.query(
    `SELECT u.id, u.username, u.eq_name, u.eq_bubble, u.eq_badge, u.eq_frame FROM chat_group_members m
     JOIN users u ON u.id=m.user_id WHERE m.group_id=$1 ORDER BY m.joined_at`, [gid]);
  const msgs = await pool.query(
    `SELECT * FROM (${GMSG_SELECT} WHERE gm.group_id=$1 AND gm.id > $2
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id=$3 AND b.blocked_id=gm.sender_id)
      ORDER BY gm.id DESC LIMIT 100) t ORDER BY id`,
    [gid, me.rows[0].from_id, req.user.id]);
  await markGroupRead(gid, req.user.id);
  res.json({ group: g, members: members.rows, messages: msgs.rows });
}));

app.post('/api/groups/:id/read', auth, wrap(async (req, res) => {
  await markGroupRead(parseInt(req.params.id, 10), req.user.id);
  res.json({ ok: true });
}));

app.put('/api/groups/:id', auth, wrap(async (req, res) => {
  const gid = parseInt(req.params.id, 10);
  const name = cleanGroupName(req.body.name);
  if (!name) return res.status(400).json({ error: 'Donne un nom au groupe' });
  if (!req.user.is_admin && mod.badWords(name, 'pseudo')) return res.status(400).json({ error: 'Ce nom de groupe n\'est pas autorisé' });
  const r = await pool.query('UPDATE chat_groups SET name=$1 WHERE id=$2 AND (owner_id=$3 OR (is_system AND $4)) RETURNING id', [name, gid, req.user.id, !!req.user.is_admin]);
  if (!r.rows[0]) return res.status(403).json({ error: 'Seul le propriétaire peut renommer le groupe' });
  await notifyGroup(gid);
  res.json({ ok: true });
}));

app.post('/api/groups/:id/members', auth, wrap(async (req, res) => {
  const gid = parseInt(req.params.id, 10);
  const uid = parseInt(req.body.userId, 10);
  const g = await pool.query('SELECT 1 FROM chat_groups WHERE id=$1 AND (owner_id=$2 OR (is_system AND $3))', [gid, req.user.id, !!req.user.is_admin]);
  if (!g.rows[0]) return res.status(403).json({ error: 'Seul le propriétaire peut ajouter des membres' });
  const n = await pool.query('SELECT COUNT(*)::int AS n FROM chat_group_members WHERE group_id=$1', [gid]);
  if (n.rows[0].n >= GROUP_MAX) return res.status(400).json({ error: 'Groupe plein (' + GROUP_MAX + ' membres maximum)' });
  const r = await pool.query(
    `INSERT INTO chat_group_members(group_id, user_id, from_id, last_read_id)
     SELECT $1, u.id, COALESCE((SELECT MAX(id) FROM chat_group_messages WHERE group_id=$1), 0), COALESCE((SELECT MAX(id) FROM chat_group_messages WHERE group_id=$1), 0)
     FROM users u WHERE u.id=$2 AND NOT u.banned AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id=u.id AND b.blocked_id=$3) ON CONFLICT DO NOTHING RETURNING user_id`, [gid, uid, req.user.id]);
  if (!r.rows[0]) return res.status(400).json({ error: 'Impossible d\'ajouter ce membre' });
  await notifyGroup(gid);
  res.json({ ok: true });
}));

app.delete('/api/groups/:id/members/:userId', auth, wrap(async (req, res) => { // retirer quelqu'un (propriétaire) ou quitter (soi-même)
  const gid = parseInt(req.params.id, 10);
  const uid = parseInt(req.params.userId, 10);
  const sys = (await pool.query('SELECT is_system FROM chat_groups WHERE id=$1', [gid])).rows[0];
  if (sys && sys.is_system && !req.user.is_admin) return res.status(403).json({ error: 'Ce groupe est obligatoire : on ne peut pas le quitter.' });
  if (uid !== req.user.id) {
    const g = await pool.query('SELECT 1 FROM chat_groups WHERE id=$1 AND (owner_id=$2 OR (is_system AND $3))', [gid, req.user.id, !!req.user.is_admin]);
    if (!g.rows[0]) return res.status(403).json({ error: 'Seul le propriétaire peut retirer un membre' });
  }
  const del = await pool.query('DELETE FROM chat_group_members WHERE group_id=$1 AND user_id=$2 RETURNING user_id', [gid, uid]);
  if (!del.rows[0]) return res.status(404).json({ error: 'Membre introuvable' });
  const left = await pool.query('SELECT user_id FROM chat_group_members WHERE group_id=$1 ORDER BY joined_at LIMIT 1', [gid]);
  if (!left.rows[0]) await pool.query('DELETE FROM chat_groups WHERE id=$1', [gid]);
  else await pool.query('UPDATE chat_groups SET owner_id=$2 WHERE id=$1 AND (owner_id IS NULL OR owner_id=$3)', [gid, left.rows[0].user_id, uid]);
  await notifyGroup(gid, [uid]);
  res.json({ ok: true });
}));

app.delete('/api/groups/:id', auth, wrap(async (req, res) => {
  const gid = parseInt(req.params.id, 10);
  const sysg = (await pool.query('SELECT is_system FROM chat_groups WHERE id=$1', [gid])).rows[0];
  if (sysg && sysg.is_system) return res.status(400).json({ error: 'Ce groupe ne peut pas être supprimé.' });
  const m = await pool.query('SELECT user_id FROM chat_group_members WHERE group_id=$1', [gid]);
  const r = await pool.query('DELETE FROM chat_groups WHERE id=$1 AND owner_id=$2 RETURNING id', [gid, req.user.id]);
  if (!r.rows[0]) return res.status(403).json({ error: 'Seul le propriétaire peut supprimer le groupe' });
  io.to(m.rows.map((x) => 'u:' + x.user_id)).emit('refresh', { group_id: gid });
  res.json({ ok: true });
}));

/* ---------- Vidéos (Shorts et vidéos longues) ----------
   Les fichiers vont directement du navigateur vers le stockage S3 (voir s3.js). Ici : lien d'envoi, vérification, publication, modération. */
const numEnv = (name, def) => { const n = Number(process.env[name]); return n > 0 ? n : def; };
const VID = {
  shortMaxSec: 60,
  shortMaxMb: numEnv('VIDEO_SHORT_MAX_MB', 60),
  longMaxMb: numEnv('VIDEO_LONG_MAX_MB', 500),
  longMaxMin: numEnv('VIDEO_LONG_MAX_MIN', 30),
  quotaMb: numEnv('VIDEO_USER_QUOTA_MB', 2000),
  dailyLimit: numEnv('VIDEO_DAILY_LIMIT', 5),
  review: process.env.VIDEO_REVIEW !== 'off' // validation par un admin avant publication (sauf comptes de confiance)
};
const VIDEO_MIMES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
const MB = 1024 * 1024;
const viewSeen = new Map(); // anti-gonflage des vues : une vue par personne et par vidéo et par heure

async function removeObjects(keys) { // suppression des fichiers dans le stockage (sans bloquer si ça échoue)
  keys = keys.filter((k) => !k.startsWith('youtube:')); // les vidéos YouTube n'ont aucun fichier chez nous
  if (!s3.configured() || !keys.length) return;
  await Promise.all(keys.map((k) => s3.remove(k).catch((e) => console.error('suppression fichier :', e.message))));
}
async function deleteVideos(where, params) { // supprime fichiers + lignes
  const r = await pool.query('SELECT object_key FROM videos WHERE ' + where, params);
  await removeObjects(r.rows.map((x) => x.object_key));
  await pool.query('DELETE FROM videos WHERE ' + where, params);
}
const deleteUserVideos = (userId) => deleteVideos('owner_id=$1', [userId]).catch((e) => console.error(e));

setInterval(() => { // nettoyage des envois jamais terminés
  deleteVideos("status='uploading' AND created_at < now() - interval '3 hours'", []).catch(() => {});
}, 3600000).unref();

const VIDEO_SELECT = `SELECT v.id, v.owner_id, v.kind, v.title, v.description, v.duration, v.views, v.status, v.object_key, v.source, v.external_id, v.created_at,
  u.username AS author, u.eq_name, u.eq_bubble, u.eq_badge, u.eq_frame,
  (SELECT COUNT(*) FROM video_likes l WHERE l.video_id=v.id)::int AS likes,
  EXISTS (SELECT 1 FROM video_likes l WHERE l.video_id=v.id AND l.user_id=$1) AS liked
  FROM videos v JOIN users u ON u.id=v.owner_id`;
const shapeVideo = (v) => { const { object_key, ...rest } = v; return { ...rest, url: v.source === 'youtube' ? null : s3.publicUrl(object_key) }; };

app.get('/api/videos/config', auth, (req, res) => res.json({
  enabled: true, upload: s3.configured(), youtube: true, // les liens YouTube marchent sans aucun stockage
 shortMaxSec: VID.shortMaxSec, shortMaxMb: VID.shortMaxMb, longMaxMb: VID.longMaxMb,
  longMaxMin: VID.longMaxMin, dailyLimit: VID.dailyLimit, review: VID.review
}));

// Validation : un admin, ou une personne de confiance (3 vidéos déjà publiées et aucun avertissement), publie directement
async function videoStatusFor(user) {
  let trusted = user.is_admin || !VID.review;
  if (!trusted) {
    const t = (await pool.query(
      "SELECT (SELECT COUNT(*) FROM videos WHERE owner_id=$1 AND status='published')::int AS n, (SELECT strikes FROM users WHERE id=$1) AS strikes", [user.id])).rows[0];
    trusted = t.n >= 3 && t.strikes === 0;
  }
  return trusted ? 'published' : 'pending';
}

/* ----- Vidéos par lien YouTube : aucun stockage, aucun paiement ----- */
function youtubeId(input) {
  let u;
  try { u = new URL(String(input).trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^(www|m)\./, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else { const m = u.pathname.match(/^\/(shorts|embed|live|v)\/([^/?]+)/); if (m) id = m[2]; }
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}
async function youtubeInfo(id) { // YouTube confirme que la vidéo existe, est publique et peut être intégrée
  const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id), { signal: AbortSignal.timeout(6000) });
  if (r.status === 404 || r.status === 400) return { error: 'Vidéo introuvable ou privée (mets-la en « publique » ou « non répertoriée »).' };
  if (r.status === 401 || r.status === 403) return { error: 'Le propriétaire de cette vidéo n\'autorise pas son affichage sur d\'autres sites.' };
  if (!r.ok) throw new Error('YouTube a répondu ' + r.status);
  const d = await r.json();
  return { title: String(d.title || '') };
}

app.post('/api/videos/youtube', auth, wrap(async (req, res) => {
  if (req.user.muted) return res.status(400).json({ error: 'Tu es en sourdine : tu ne peux pas publier pour le moment.' });
  const id = youtubeId(req.body.url);
  if (!id) return res.status(400).json({ error: 'Lien YouTube invalide. Colle l\'adresse d\'une vidéo ou d\'un short YouTube.' });
  if (req.body.certified !== true) return res.status(400).json({ error: 'Coche la case de certification.' });
  const kind = req.body.kind === 'long' && !/\/shorts\//.test(String(req.body.url)) ? 'long' : 'short';
  if (!req.user.is_admin) {
    const day = await pool.query("SELECT COUNT(*)::int AS n FROM videos WHERE owner_id=$1 AND created_at > now() - interval '1 day'", [req.user.id]);
    if (day.rows[0].n >= VID.dailyLimit) return res.status(400).json({ error: 'Limite atteinte : ' + VID.dailyLimit + ' vidéos par jour.' });
  }
  const dup = await pool.query("SELECT 1 FROM videos WHERE external_id=$1 AND status<>'uploading' LIMIT 1", [id]);
  if (dup.rows[0]) return res.status(400).json({ error: 'Cette vidéo est déjà sur Sigma Chat.' });
  let info;
  try { info = await youtubeInfo(id); } catch (e) { return res.status(502).json({ error: 'Impossible de vérifier la vidéo auprès de YouTube pour le moment, réessaie dans un instant.' }); }
  if (info.error) return res.status(400).json({ error: info.error });
  const title = String(req.body.title || '').trim().slice(0, 100) || info.title.slice(0, 100);
  const description = String(req.body.description || '').trim().slice(0, 500);
  if (!title) return res.status(400).json({ error: 'Donne un titre à ta vidéo' });
  if (!req.user.is_admin) {
    const text = title + ' ' + description + ' ' + info.title;
    if (mod.badWords(text, 'deck') || mod.countLinks(text) > 3) return res.status(400).json({ error: 'Le titre ou la description contient un langage interdit ou trop de liens.' });
  }
  const status = await videoStatusFor(req.user);
  await pool.query(
    `INSERT INTO videos(owner_id, kind, title, description, object_key, mime, size, duration, status, source, external_id)
     VALUES($1,$2,$3,$4,$5,'video/youtube',0,0,$6,'youtube',$7)`,
    [req.user.id, kind, title, description, 'youtube:' + crypto.randomUUID(), status, id]);
  if (status === 'published') checkSoon(req.user.id);
  res.json({ status });
}));

app.post('/api/videos/upload-url', auth, wrap(async (req, res) => {
  if (!s3.configured()) return res.status(503).json({ error: 'Les vidéos ne sont pas activées sur ce site.' });
  if (req.user.muted) return res.status(400).json({ error: 'Tu es en sourdine : tu ne peux pas publier pour le moment.' });
  const kind = req.body.kind === 'long' ? 'long' : 'short';
  const mime = String(req.body.contentType || '').toLowerCase();
  const ext = VIDEO_MIMES[mime];
  if (!ext) return res.status(400).json({ error: 'Format non accepté (MP4, WebM ou MOV).' });
  const size = Number(req.body.size) || 0;
  const maxMb = kind === 'short' ? VID.shortMaxMb : VID.longMaxMb;
  if (size <= 0 || size > maxMb * MB) return res.status(400).json({ error: 'Fichier trop lourd (maximum ' + maxMb + ' Mo pour ce type de vidéo).' });
  if (!req.user.is_admin) {
    const day = await pool.query("SELECT COUNT(*)::int AS n FROM videos WHERE owner_id=$1 AND created_at > now() - interval '1 day'", [req.user.id]);
    if (day.rows[0].n >= VID.dailyLimit) return res.status(400).json({ error: 'Limite atteinte : ' + VID.dailyLimit + ' vidéos par jour.' });
    const used = await pool.query("SELECT COALESCE(SUM(size), 0)::bigint AS s FROM videos WHERE owner_id=$1 AND status<>'uploading'", [req.user.id]);
    if (Number(used.rows[0].s) + size > VID.quotaMb * MB) return res.status(400).json({ error: 'Espace de stockage plein (' + VID.quotaMb + ' Mo par personne). Supprime d\'anciennes vidéos.' });
  }
  const key = `videos/${req.user.id}/${crypto.randomUUID()}.${ext}`;
  const r = await pool.query(
    "INSERT INTO videos(owner_id, kind, object_key, mime, size, status) VALUES($1,$2,$3,$4,$5,'uploading') RETURNING id",
    [req.user.id, kind, key, mime, size]);
  res.json({ id: r.rows[0].id, uploadUrl: s3.presignPut(key), contentType: mime });
}));

app.post('/api/videos/:id/complete', auth, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const v = (await pool.query("SELECT * FROM videos WHERE id=$1 AND owner_id=$2 AND status='uploading'", [id, req.user.id])).rows[0];
  if (!v) return res.status(404).json({ error: 'Envoi introuvable ou déjà terminé' });
  if (req.body.certified !== true) return res.status(400).json({ error: 'Coche la case de certification.' });
  const title = String(req.body.title || '').trim().slice(0, 100);
  const description = String(req.body.description || '').trim().slice(0, 500);
  const duration = Math.round(Number(req.body.duration) || 0);
  if (!title) return res.status(400).json({ error: 'Donne un titre à ta vidéo' });
  if (!req.user.is_admin) {
    const text = title + ' ' + description;
    if (mod.badWords(text, 'deck') || mod.countLinks(text) > 3) return res.status(400).json({ error: 'Le titre ou la description contient un langage interdit ou trop de liens.' });
  }
  if (v.kind === 'short' && (duration < 1 || duration > VID.shortMaxSec)) return res.status(400).json({ error: 'Un short dure ' + VID.shortMaxSec + ' secondes maximum.' });
  if (v.kind === 'long' && (duration < 1 || duration > VID.longMaxMin * 60)) return res.status(400).json({ error: 'Une vidéo longue dure ' + VID.longMaxMin + ' minutes maximum.' });
  const info = await s3.head(v.object_key);
  if (!info || info.size <= 0) return res.status(400).json({ error: 'Le fichier n\'est pas arrivé : recommence l\'envoi.' });
  const maxMb = v.kind === 'short' ? VID.shortMaxMb : VID.longMaxMb;
  if (info.size > maxMb * MB) {
    await deleteVideos('id=$1', [id]);
    return res.status(400).json({ error: 'Fichier trop lourd (maximum ' + maxMb + ' Mo).' });
  }
  const status = await videoStatusFor(req.user);
  await pool.query('UPDATE videos SET title=$1, description=$2, duration=$3, size=$4, status=$5 WHERE id=$6', [title, description, duration, info.size, status, id]);
  if (status === 'published') checkSoon(req.user.id);
  res.json({ status });
}));

app.get('/api/videos', auth, wrap(async (req, res) => {
  const kind = req.query.kind === 'long' ? 'long' : 'short';
  const limit = kind === 'short' ? 8 : 12;
  const before = parseInt(req.query.before, 10) || 2147483647;
  const r = await pool.query(
    `${VIDEO_SELECT} WHERE v.status='published' AND v.kind=$2 AND v.id < $3
     AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id=$1 AND b.blocked_id=v.owner_id)
     ORDER BY v.id DESC LIMIT ${limit + 1}`, [req.user.id, kind, before]);
  const more = r.rows.length > limit;
  res.json({ videos: r.rows.slice(0, limit).map(shapeVideo), more });
}));

app.get('/api/videos/mine', auth, wrap(async (req, res) => {
  const r = await pool.query(`${VIDEO_SELECT} WHERE v.owner_id=$1 AND v.status<>'uploading' ORDER BY v.id DESC LIMIT 100`, [req.user.id]);
  res.json(r.rows.map(shapeVideo));
}));

app.post('/api/videos/:id/view', auth, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const k = req.user.id + ':' + id;
  if (Date.now() - (viewSeen.get(k) || 0) > 3600000) {
    viewSeen.set(k, Date.now());
    if (viewSeen.size > 50000) viewSeen.clear();
    await pool.query("UPDATE videos SET views = views + 1 WHERE id=$1 AND status='published'", [id]);
  }
  res.json({ ok: true });
}));

app.post('/api/videos/:id/like', auth, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const v = (await pool.query("SELECT 1 FROM videos WHERE id=$1 AND status='published'", [id])).rows[0];
  if (!v) return res.status(404).json({ error: 'Vidéo introuvable' });
  const del = await pool.query('DELETE FROM video_likes WHERE video_id=$1 AND user_id=$2 RETURNING 1', [id, req.user.id]);
  if (!del.rows[0]) await pool.query('INSERT INTO video_likes(video_id, user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, req.user.id]);
  const n = await pool.query('SELECT COUNT(*)::int AS n FROM video_likes WHERE video_id=$1', [id]);
  res.json({ liked: !del.rows[0], likes: n.rows[0].n });
}));

app.delete('/api/videos/:id', auth, wrap(async (req, res) => {
  await deleteVideos('id=$1 AND owner_id=$2', [parseInt(req.params.id, 10), req.user.id]);
  res.json({ ok: true });
}));

app.get('/api/admin/videos', ...admin, wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT v.id, v.owner_id, v.kind, v.title, v.description, v.duration, v.size, v.views, v.status, v.object_key, v.source, v.external_id, v.created_at,
      u.username AS author, 0 AS likes, false AS liked,
      (SELECT COUNT(*) FROM reports r WHERE r.type='video' AND r.target_id=v.id AND r.status='open')::int AS reports
     FROM videos v JOIN users u ON u.id=v.owner_id WHERE v.status<>'uploading'
     ORDER BY (v.status='pending') DESC, reports DESC, v.id DESC LIMIT 60`);
  res.json(r.rows.map(shapeVideo));
}));

app.post('/api/admin/videos/:id/approve', ...admin, wrap(async (req, res) => {
  const r = await pool.query("UPDATE videos SET status='published' WHERE id=$1 AND status IN ('pending','hidden') RETURNING owner_id", [parseInt(req.params.id, 10)]);
  if (r.rows[0]) checkSoon(r.rows[0].owner_id);
  res.json({ ok: true });
}));

app.post('/api/admin/videos/:id/hide', ...admin, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const hide = !!req.body.hidden;
  await pool.query('UPDATE videos SET status=$1 WHERE id=$2 AND status IN (\'published\',\'hidden\')', [hide ? 'hidden' : 'published', id]);
  if (!hide) await pool.query("UPDATE reports SET status='dismissed' WHERE type='video' AND target_id=$1 AND status='open'", [id]);
  res.json({ ok: true });
}));

app.delete('/api/admin/videos/:id', ...admin, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  await deleteVideos('id=$1', [id]);
  await pool.query("UPDATE reports SET status='resolved' WHERE type='video' AND target_id=$1", [id]);
  res.json({ ok: true });
}));

/* ---------- Virements de points et cadeaux ----------
   Ce sont des points VIRTUELS du site, sans valeur réelle. Garde-fous : compte de plus de 24 h, plafond par envoi et par jour,
   pas d'envoi à soi-même ni à quelqu'un qui a bloqué l'expéditeur (ou que l'expéditeur a bloqué), note filtrée par la modération.
   L'administrateur a des points illimités : ses envois ne coûtent rien et n'ont pas de limite. */
const TR = {
  max: numEnv('TRANSFER_MAX', 500),                       // points par virement
  dailyMax: numEnv('TRANSFER_DAILY_MAX', 1000),           // points envoyés (virements + valeur des cadeaux) par jour
  minAgeHours: process.env.TRANSFER_MIN_AGE_HOURS === undefined ? 24 : Math.max(0, Number(process.env.TRANSFER_MIN_AGE_HOURS) || 0),
  feePercent: Math.min(50, Math.max(0, Number(process.env.TRANSFER_FEE_PERCENT) || 0)) // frais sur les virements, payés en plus par l'expéditeur
};
const sentToday = async (userId) => (await pool.query(
  "SELECT COALESCE(SUM(amount + fee), 0)::int AS n FROM transfers WHERE sender_id=$1 AND created_at > now() - interval '1 day'", [userId])).rows[0].n;

async function transferGuard(req, res, toId, noteRaw) { // renvoie le destinataire, ou null après avoir répondu à l'erreur
  const fail = (code, error) => { res.status(code).json({ error }); return null; };
  if (req.user.muted) return fail(400, 'Tu es en sourdine : tu ne peux pas envoyer de cadeau pour le moment.');
  if (!toId || toId === req.user.id) return fail(400, 'Choisis une autre personne.');
  const to = (await pool.query('SELECT id, username, banned FROM users WHERE id=$1', [toId])).rows[0];
  if (!to || to.banned) return fail(404, 'Utilisateur introuvable.');
  const blocked = await pool.query(
    'SELECT 1 FROM blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)', [req.user.id, toId]);
  if (blocked.rows[0]) return fail(400, 'Impossible d\'envoyer quelque chose à cette personne.');
  if (!req.user.is_admin) {
    const me = (await pool.query("SELECT created_at > now() - ($1 * interval '1 hour') AS too_new FROM users WHERE id=$2", [TR.minAgeHours, req.user.id])).rows[0];
    if (me.too_new) return fail(400, 'Ton compte doit avoir au moins ' + TR.minAgeHours + ' h pour envoyer des points ou des cadeaux.');
    if (noteRaw && mod.analyze(noteRaw, 'chat')) return fail(400, 'Ton message contient un langage interdit.');
  }
  return to;
}
const cleanNote = (v) => String(v || '').trim().slice(0, 100);

app.post('/api/transfers/points', auth, wrap(async (req, res) => {
  const note = cleanNote(req.body.message);
  const toId = parseInt(req.body.toUserId, 10);
  const amount = Math.floor(Number(req.body.amount));
  if (!(amount >= 1)) return res.status(400).json({ error: 'Indique un nombre de points (1 minimum).' });
  if (!req.user.is_admin && amount > TR.max) return res.status(400).json({ error: 'Maximum ' + TR.max + ' points par virement.' });
  const to = await transferGuard(req, res, toId, note);
  if (!to) return;
  const fee = req.user.is_admin ? 0 : Math.floor((amount * TR.feePercent) / 100);
  const out = await tx(async (client) => {
    const ids = [req.user.id, toId].sort((a, b) => a - b); // même ordre de verrouillage partout : pas d'interblocage
    const rows = (await client.query('SELECT id, points FROM users WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [ids])).rows;
    const mine = rows.find((r) => r.id === req.user.id);
    if (!req.user.is_admin) {
      const sent = (await client.query("SELECT COALESCE(SUM(amount + fee), 0)::int AS n FROM transfers WHERE sender_id=$1 AND created_at > now() - interval '1 day'", [req.user.id])).rows[0].n;
      if (sent + amount + fee > TR.dailyMax) return { error: 'Limite quotidienne : ' + TR.dailyMax + ' points par jour (déjà envoyé : ' + sent + ').' };
      if (mine.points < amount + fee) return { error: 'Pas assez de points.' };
      await client.query('UPDATE users SET points = points - $1 WHERE id=$2', [amount + fee, req.user.id]);
    }
    const r = await client.query('UPDATE users SET points = points + $1 WHERE id=$2 RETURNING points', [amount, toId]);
    await client.query("INSERT INTO transfers(sender_id, receiver_id, kind, amount, fee, message) VALUES($1,$2,'points',$3,$4,$5)", [req.user.id, toId, amount, fee, note]);
    return { points: req.user.is_admin ? mine.points : mine.points - amount - fee, toPoints: r.rows[0].points };
  });
  if (out.error) return res.status(400).json({ error: out.error });
  io.to('u:' + toId).emit('received', { kind: 'points', from_name: req.user.username, amount, message: note, points: out.toPoints });
  checkSoon(req.user.id);
  res.json({ ok: true, points: out.points, sentToday: await sentToday(req.user.id), to: to.username, fee });
}));

app.post('/api/transfers/gift', auth, wrap(async (req, res) => {
  const note = cleanNote(req.body.message);
  const toId = parseInt(req.body.toUserId, 10);
  const item = cos.byId[(req.body || {}).itemId];
  if (!item || item.price <= 0) return res.status(400).json({ error: 'Objet inconnu.' });
  const to = await transferGuard(req, res, toId, note);
  if (!to) return;
  const out = await tx(async (client) => {
    const ids = [req.user.id, toId].sort((a, b) => a - b);
    const rows = (await client.query('SELECT id, points FROM users WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [ids])).rows;
    const mine = rows.find((r) => r.id === req.user.id);
    const has = await client.query('SELECT 1 FROM user_cosmetics WHERE user_id=$1 AND item_id=$2', [toId, item.id]);
    if (has.rows[0]) return { error: to.username + ' possède déjà cet objet.' };
    if (!req.user.is_admin) {
      const sent = (await client.query("SELECT COALESCE(SUM(amount + fee), 0)::int AS n FROM transfers WHERE sender_id=$1 AND created_at > now() - interval '1 day'", [req.user.id])).rows[0].n;
      if (sent + item.price > TR.dailyMax) return { error: 'Limite quotidienne : ' + TR.dailyMax + ' points par jour (déjà envoyé : ' + sent + ').' };
      if (mine.points < item.price) return { error: 'Pas assez de points.' };
      await client.query('UPDATE users SET points = points - $1 WHERE id=$2', [item.price, req.user.id]);
    }
    await client.query('INSERT INTO user_cosmetics(user_id, item_id) VALUES($1,$2)', [toId, item.id]);
    await client.query("INSERT INTO transfers(sender_id, receiver_id, kind, amount, item_id, message) VALUES($1,$2,'gift',$3,$4,$5)", [req.user.id, toId, item.price, item.id, note]);
    return { points: req.user.is_admin ? mine.points : mine.points - item.price, toPoints: rows.find((r) => r.id === toId).points };
  });
  if (out.error) return res.status(400).json({ error: out.error });
  io.to('u:' + toId).emit('received', { kind: 'gift', from_name: req.user.username, item_id: item.id, amount: item.price, message: note, points: out.toPoints });
  checkSoon(req.user.id); checkSoon(toId);
  res.json({ ok: true, points: out.points, sentToday: await sentToday(req.user.id), to: to.username });
}));

app.get('/api/transfers', auth, wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT t.id, t.kind, t.amount, t.fee, t.item_id, t.message, t.seen, t.created_at, t.sender_id, t.receiver_id,
      su.username AS sender_name, ru.username AS receiver_name
     FROM transfers t JOIN users su ON su.id=t.sender_id JOIN users ru ON ru.id=t.receiver_id
     WHERE t.sender_id=$1 OR t.receiver_id=$1 ORDER BY t.id DESC LIMIT 50`, [req.user.id]);
  res.json(r.rows);
}));

app.post('/api/transfers/seen', auth, wrap(async (req, res) => {
  await pool.query('UPDATE transfers SET seen=true WHERE receiver_id=$1 AND NOT seen', [req.user.id]);
  res.json({ ok: true });
}));

app.get('/api/admin/transfers', ...admin, wrap(async (req, res) => { // pour repérer les abus (comptes multiples, etc.)
  const r = await pool.query(
    `SELECT t.id, t.kind, t.amount, t.fee, t.item_id, t.message, t.created_at, su.username AS sender_name, ru.username AS receiver_name
     FROM transfers t JOIN users su ON su.id=t.sender_id JOIN users ru ON ru.id=t.receiver_id ORDER BY t.id DESC LIMIT 100`);
  res.json(r.rows);
}));

/* ---------- Images dans les discussions ----------
   Le navigateur réduit et recompresse l'image en JPEG (ce qui retire aussi les données de localisation), puis l'envoie ici.
   Elle est stockée dans PostgreSQL : aucun service payant à ajouter. Elle n'est visible que par les personnes de la discussion (et les admins). */
const IMG = {
  maxKb: numEnv('IMAGE_MAX_KB', 1500),            // poids maximum d'une image envoyée
  dailyLimit: numEnv('IMAGE_DAILY_LIMIT', 20),    // images par jour et par personne
  quotaMb: numEnv('IMAGE_QUOTA_MB', 20),          // espace total par personne
  minAgeHours: process.env.IMAGE_MIN_AGE_HOURS === undefined ? 1 : Math.max(0, Number(process.env.IMAGE_MIN_AGE_HOURS) || 0),
  retentionDays: process.env.IMAGE_RETENTION_DAYS === undefined ? 14 : Math.max(0, Number(process.env.IMAGE_RETENTION_DAYS) || 0) // 0 = pour toujours
};

function detectImage(buf) { // on ne se fie pas à ce que dit le navigateur : on lit les premiers octets du fichier
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

app.post('/api/images', auth, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '3mb' }), wrap(async (req, res) => {
  if (req.user.muted) return res.status(400).json({ error: 'Tu es en sourdine : tu ne peux pas envoyer d\'image pour le moment.' });
  const mime = detectImage(req.body);
  if (!mime) return res.status(415).json({ error: 'Image non reconnue (JPEG, PNG ou WebP).' });
  if (req.body.length > IMG.maxKb * 1024) return res.status(400).json({ error: 'Image trop lourde (maximum ' + IMG.maxKb + ' Ko).' });
  if (!req.user.is_admin) {
    const day = await pool.query("SELECT COUNT(*)::int AS n FROM images WHERE owner_id=$1 AND created_at > now() - interval '1 day'", [req.user.id]);
    if (day.rows[0].n >= IMG.dailyLimit) return res.status(400).json({ error: 'Limite atteinte : ' + IMG.dailyLimit + ' images par jour.' });
    const used = await pool.query('SELECT COALESCE(SUM(size), 0)::bigint AS s FROM images WHERE owner_id=$1', [req.user.id]);
    if (Number(used.rows[0].s) + req.body.length > IMG.quotaMb * 1048576) return res.status(400).json({ error: 'Espace d\'images plein (' + IMG.quotaMb + ' Mo par personne).' });
  }
  const r = await pool.query('INSERT INTO images(owner_id, mime, size, data) VALUES($1,$2,$3,$4) RETURNING id', [req.user.id, mime, req.body.length, req.body]);
  res.json({ id: r.rows[0].id });
}));

app.get('/api/images/:id', auth, wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT i.mime, i.data FROM images i WHERE i.id=$1 AND (
       $3 OR i.owner_id=$2
       OR EXISTS (SELECT 1 FROM messages m WHERE m.image_id=i.id AND (m.sender_id=$2 OR (m.receiver_id=$2 AND NOT m.hidden_for_receiver)))
       OR EXISTS (SELECT 1 FROM chat_group_messages g JOIN chat_group_members mem ON mem.group_id=g.group_id AND mem.user_id=$2
                  WHERE g.image_id=i.id AND g.id > mem.from_id
                  AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id=$2 AND b.blocked_id=g.sender_id)))`,
    [parseInt(req.params.id, 10), req.user.id, !!req.user.is_admin]);
  if (!r.rows[0]) return res.status(404).json({ error: 'Image introuvable ou expirée' });
  res.set({ 'Content-Type': r.rows[0].mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' });
  res.send(r.rows[0].data);
}));

/* Contrôles avant d'attacher une image à un message (compte assez ancien, conversation existante, image à soi et pas encore utilisée) */
async function imageOk(socket, kind, target, imageId) {
  const refuse = (reason) => { socket.emit('blocked', { reason }); return false; };
  const me = socket.user.id;
  if (!socket.isAdmin) {
    const a = (await pool.query("SELECT created_at > now() - ($1 * interval '1 hour') AS too_new FROM users WHERE id=$2", [IMG.minAgeHours, me])).rows[0];
    if (a.too_new) return refuse('Ton compte doit avoir au moins ' + IMG.minAgeHours + ' h pour envoyer des images.');
  }
  if (kind === 'dm' && !socket.isAdmin) {
    const t = await pool.query('SELECT 1 FROM messages WHERE (sender_id=$1 AND receiver_id=$2) OR (sender_id=$2 AND receiver_id=$1) LIMIT 1', [me, target]);
    if (!t.rows[0]) return refuse('Échange d\'abord un message avec cette personne avant de lui envoyer une image.');
  }
  if (kind === 'group' && !(await isMember(target, me))) return false;
  const r = await pool.query('UPDATE images SET used=true WHERE id=$1 AND owner_id=$2 AND NOT used RETURNING id', [imageId, me]);
  if (!r.rows[0]) return refuse('Image introuvable ou déjà envoyée.');
  return true;
}

setInterval(() => { // nettoyage : images jamais envoyées, et anciennes images (le message reste, l'image devient « expirée »)
  pool.query("DELETE FROM images WHERE NOT used AND created_at < now() - interval '2 hours'").catch(() => {});
  if (IMG.retentionDays > 0) pool.query("DELETE FROM images WHERE created_at < now() - ($1 * interval '1 day')", [IMG.retentionDays]).catch(() => {});
}, 3600000).unref();

/* ---------- Thème de saison (Admin > Thème) ----------
   L'admin choisit Classique, Noël, Pâques ou Halloween pour tout le site, ou « Auto » : le thème suit la date.
   Auto : Halloween du 15 octobre au 1er novembre, Noël du 1er décembre au 6 janvier, Pâques de 14 jours avant à lundi de Pâques. */
const THEMES = ['default', 'noel', 'paques', 'halloween'];
const THEME_MODES = ['auto', ...THEMES];
let themeMode = 'default';

function easterDate(y) { // calcul de la date de Pâques (méthode de Meeus, Jones et Butcher)
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day));
}
function autoTheme(now = new Date()) {
  const y = now.getUTCFullYear(), t = Date.UTC(y, now.getUTCMonth(), now.getUTCDate());
  const md = (m, d) => Date.UTC(y, m - 1, d), DAY = 86400000;
  if (t >= md(10, 15) && t <= md(11, 1)) return 'halloween';
  if (t >= md(12, 1) || t <= md(1, 6)) return 'noel';
  const easter = easterDate(y).getTime();
  if (t >= easter - 14 * DAY && t <= easter + DAY) return 'paques';
  return 'default';
}
const effectiveTheme = () => (themeMode === 'auto' ? autoTheme() : themeMode);
let lastTheme = 'default';
async function loadTheme() {
  const r = (await pool.query("SELECT value FROM settings WHERE key='site_theme'")).rows[0];
  themeMode = r && THEME_MODES.includes(r.value) ? r.value : 'default';
  lastTheme = effectiveTheme();
}
setInterval(() => { // en mode Auto, prévient tout le monde quand la date change le thème
  const t = effectiveTheme();
  if (t !== lastTheme) { lastTheme = t; io.emit('theme', { theme: t }); }
}, 3600000).unref();

app.get('/api/admin/theme', ...admin, (req, res) => res.json({ mode: themeMode, effective: effectiveTheme() }));

app.post('/api/admin/theme', ...admin, wrap(async (req, res) => {
  const mode = (req.body || {}).mode;
  if (!THEME_MODES.includes(mode)) return res.status(400).json({ error: 'Thème inconnu' });
  await pool.query("INSERT INTO settings(key, value) VALUES('site_theme', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [mode]);
  themeMode = mode; lastTheme = effectiveTheme();
  io.emit('theme', { theme: lastTheme }); // le changement est visible tout de suite chez tout le monde
  res.json({ mode, effective: lastTheme });
}));

/* ---------- Signalements ---------- */
app.post('/api/reports', auth, wrap(async (req, res) => {
  const { type } = req.body || {};
  const tid = parseInt((req.body || {}).id, 10);
  if (!tid) return res.status(400).json({ error: 'Signalement invalide' });
  let targetUser, snippet;
  if (type === 'message') {
    const m = await pool.query("SELECT sender_id, (CASE WHEN image_id IS NOT NULL THEN '[image #' || image_id || '] ' ELSE '' END) || body AS body FROM messages WHERE id=$1 AND receiver_id=$2", [tid, req.user.id]);
    if (!m.rows[0]) return res.status(404).json({ error: 'Message introuvable' });
    targetUser = m.rows[0].sender_id; snippet = m.rows[0].body.slice(0, 300);
  } else if (type === 'video') {
    const d = await pool.query("SELECT owner_id, title FROM videos WHERE id=$1 AND status='published'", [tid]);
    if (!d.rows[0]) return res.status(404).json({ error: 'Vidéo introuvable' });
    if (d.rows[0].owner_id === req.user.id) return res.status(400).json({ error: 'Tu ne peux pas signaler ta propre vidéo' });
    targetUser = d.rows[0].owner_id; snippet = 'Vidéo : ' + d.rows[0].title;
  } else if (type === 'gmessage') {
    const m = await pool.query(
      `SELECT gm.sender_id, (CASE WHEN gm.image_id IS NOT NULL THEN '[image #' || gm.image_id || '] ' ELSE '' END) || gm.body AS body FROM chat_group_messages gm
       JOIN chat_group_members mem ON mem.group_id=gm.group_id AND mem.user_id=$2
       WHERE gm.id=$1 AND gm.sender_id<>$2`, [tid, req.user.id]);
    if (!m.rows[0]) return res.status(404).json({ error: 'Message introuvable' });
    targetUser = m.rows[0].sender_id; snippet = m.rows[0].body.slice(0, 300);
  } else if (type === 'deck') {
    const d = await pool.query('SELECT owner_id, title FROM decks WHERE id=$1 AND published AND NOT hidden', [tid]);
    if (!d.rows[0]) return res.status(404).json({ error: 'Série introuvable' });
    if (d.rows[0].owner_id === req.user.id) return res.status(400).json({ error: 'Tu ne peux pas signaler ta propre série' });
    targetUser = d.rows[0].owner_id; snippet = d.rows[0].title;
  } else return res.status(400).json({ error: 'Signalement invalide' });
  await pool.query(
    'INSERT INTO reports(reporter_id, type, target_id, target_user_id, snippet) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
    [req.user.id, type, tid, targetUser, snippet]);
  if (type === 'video') { // 3 signalements différents = vidéo masquée automatiquement en attendant un admin
    const c = await pool.query("SELECT COUNT(*)::int AS n FROM reports WHERE type='video' AND target_id=$1 AND status='open'", [tid]);
    if (c.rows[0].n >= 3) await pool.query("UPDATE videos SET status='hidden' WHERE id=$1 AND status='published'", [tid]);
  }
  if (type === 'deck') { // 3 signalements différents = série masquée automatiquement en attendant un admin
    const c = await pool.query("SELECT COUNT(*)::int AS n FROM reports WHERE type='deck' AND target_id=$1 AND status='open'", [tid]);
    if (c.rows[0].n >= 3) await pool.query('UPDATE decks SET hidden=true WHERE id=$1', [tid]);
  }
  res.json({ ok: true });
}));

/* ---------- Administration ---------- */

app.get('/api/admin/stats', ...admin, wrap(async (req, res) => {
  const r = await pool.query(`SELECT
    (SELECT COUNT(*) FROM users)::int AS users, (SELECT COUNT(*) FROM messages)::int AS messages,
    (SELECT COUNT(*) FROM decks)::int AS decks, (SELECT COUNT(*) FROM reports WHERE status='open')::int AS reports,
    (SELECT COUNT(*) FROM users WHERE banned)::int AS banned,
    (SELECT COUNT(*) FROM videos WHERE status='pending')::int AS pending_videos,
    (SELECT COALESCE(SUM(size), 0) / 1048576 FROM images)::int AS image_mb`);
  res.json(r.rows[0]);
}));

app.get('/api/admin/users', ...admin, wrap(async (req, res) => {
  const q = like(req.query.q).toLowerCase();
  const r = await pool.query(
    `SELECT id, username, is_admin, banned, strikes, (muted_until IS NOT NULL AND muted_until > now()) AS muted
     FROM users WHERE username_lower LIKE $1 ORDER BY created_at DESC LIMIT 40`, ['%' + q + '%']);
  res.json(r.rows);
}));

app.post('/api/admin/users/:id/ban', ...admin, wrap(async (req, res) => {
  const banned = !!req.body.banned;
  const r = banned
    ? await pool.query('UPDATE users SET banned=true WHERE id=$1 AND NOT is_admin RETURNING id', [parseInt(req.params.id, 10)])
    : await pool.query('UPDATE users SET banned=false, strikes=0, muted_until=NULL WHERE id=$1 RETURNING id', [parseInt(req.params.id, 10)]);
  if (!r.rows[0]) return res.status(400).json({ error: 'Action impossible' });
  res.json({ ok: true });
}));

app.post('/api/admin/users/:id/mute', ...admin, wrap(async (req, res) => {
  const minutes = Math.max(0, Math.min(parseInt(req.body.minutes, 10) || 0, 60 * 24 * 30));
  const r = await pool.query(
    "UPDATE users SET muted_until = CASE WHEN $2 = 0 THEN NULL ELSE now() + ($2 * interval '1 minute') END WHERE id=$1 AND NOT is_admin RETURNING id",
    [parseInt(req.params.id, 10), minutes]);
  if (!r.rows[0]) return res.status(400).json({ error: 'Action impossible' });
  res.json({ ok: true });
}));

app.delete('/api/admin/users/:id', ...admin, wrap(async (req, res) => {
  const uid = parseInt(req.params.id, 10);
  const target = await pool.query('SELECT 1 FROM users WHERE id=$1 AND NOT is_admin', [uid]);
  if (target.rows[0]) { await releaseGroups(uid); await deleteUserVideos(uid); }
  const r = await pool.query('DELETE FROM users WHERE id=$1 AND NOT is_admin RETURNING id', [uid]); // libère le pseudo
  if (!r.rows[0]) return res.status(400).json({ error: 'Action impossible' });
  res.json({ ok: true });
}));

app.get('/api/admin/reports', ...admin, wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT r.id, r.type, r.target_id, r.snippet, r.created_at, tu.username AS target_name, ru.username AS reporter_name
     FROM reports r JOIN users tu ON tu.id=r.target_user_id JOIN users ru ON ru.id=r.reporter_id
     WHERE r.status='open' ORDER BY r.id DESC LIMIT 100`);
  res.json(r.rows);
}));

app.post('/api/admin/reports/:id/resolve', ...admin, wrap(async (req, res) => {
  const rep = (await pool.query("SELECT * FROM reports WHERE id=$1 AND status='open'", [parseInt(req.params.id, 10)])).rows[0];
  if (!rep) return res.status(404).json({ error: 'Signalement introuvable' });
  const action = req.body.action;
  if (action === 'delete_deck' && rep.type === 'deck') {
    await pool.query('DELETE FROM decks WHERE id=$1', [rep.target_id]);
    await pool.query("UPDATE reports SET status='resolved' WHERE type='deck' AND target_id=$1", [rep.target_id]);
  } else if (action === 'delete_video' && rep.type === 'video') {
    await deleteVideos('id=$1', [rep.target_id]);
    await pool.query("UPDATE reports SET status='resolved' WHERE type='video' AND target_id=$1", [rep.target_id]);
  } else if (action === 'ban') {
    await pool.query('UPDATE users SET banned=true WHERE id=$1 AND NOT is_admin', [rep.target_user_id]);
    await pool.query("UPDATE reports SET status='resolved' WHERE target_user_id=$1 AND status='open'", [rep.target_user_id]);
  } else if (action === 'dismiss') {
    if (rep.type === 'deck') await pool.query('UPDATE decks SET hidden=false WHERE id=$1', [rep.target_id]);
    if (rep.type === 'video') await pool.query("UPDATE videos SET status='published' WHERE id=$1 AND status='hidden'", [rep.target_id]);
    await pool.query("UPDATE reports SET status='dismissed' WHERE type=$1 AND target_id=$2 AND status='open'", [rep.type, rep.target_id]);
  } else return res.status(400).json({ error: 'Action inconnue' });
  res.json({ ok: true });
}));

app.get('/api/admin/log', ...admin, wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT l.id, l.kind, l.detail, l.created_at, u.username FROM mod_log l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 60`);
  res.json(r.rows);
}));

/* Diffuser un son troll à toutes les personnes connectées (admin) */
app.post('/api/admin/sound', ...admin, wrap(async (req, res) => {
  const sound = (req.body || {}).sound;
  if (!SOUND_IDS.includes(sound)) return res.status(400).json({ error: 'Son inconnu' });
  io.emit('sound', { sound, from_id: req.user.id, from_name: req.user.username, broadcast: true });
  res.json({ ok: true });
}));

/* ---------- Réglages de la modération (Admin > Mots) ---------- */
const MOD_LEVELS = ['souple', 'normal', 'strict'];
const MOD_WORD_LEVELS = ['grave', 'insulte', 'vulgaire'];

async function loadModeration() { // recharge le niveau et les mots perso depuis la base
  const lv = (await pool.query("SELECT value FROM settings WHERE key='mod_level'")).rows[0];
  const rows = (await pool.query('SELECT word, kind, level FROM mod_words')).rows;
  mod.configure({
    level: lv ? lv.value : process.env.MODERATION_LEVEL || 'normal',
    ban: rows.filter((w) => w.kind === 'ban').map((w) => ({ word: w.word, level: w.level })),
    allow: rows.filter((w) => w.kind === 'allow').map((w) => w.word)
  });
}

app.get('/api/admin/moderation', ...admin, wrap(async (req, res) => {
  const words = await pool.query('SELECT word, kind, level FROM mod_words ORDER BY kind, word');
  res.json({ level: mod.getLevel(), words: words.rows, stats: mod.stats() });
}));

app.post('/api/admin/moderation/level', ...admin, wrap(async (req, res) => {
  const level = (req.body || {}).level;
  if (!MOD_LEVELS.includes(level)) return res.status(400).json({ error: 'Niveau inconnu' });
  await pool.query("INSERT INTO settings(key, value) VALUES('mod_level', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [level]);
  await loadModeration();
  scanDecks().catch((e) => console.error(e));
  res.json({ ok: true, level });
}));

app.post('/api/admin/moderation/words', ...admin, wrap(async (req, res) => {
  const word = String((req.body || {}).word || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const kind = req.body.kind === 'allow' ? 'allow' : 'ban';
  const level = MOD_WORD_LEVELS.includes(req.body.level) ? req.body.level : 'insulte';
  if (!/^[\p{L}][\p{L} ]{1,38}[\p{L}*]$/u.test(word)) return res.status(400).json({ error: 'Mot invalide (2 à 40 lettres ; * à la fin = tous les mots qui commencent ainsi)' });
  if (kind === 'allow' && word.includes(' ')) return res.status(400).json({ error: 'Un mot autorisé doit être un seul mot' });
  await pool.query(
    `INSERT INTO mod_words(word, kind, level) VALUES($1,$2,$3)
     ON CONFLICT (word) DO UPDATE SET kind=EXCLUDED.kind, level=EXCLUDED.level`, [word, kind, level]);
  await loadModeration();
  if (kind === 'ban') scanDecks().catch((e) => console.error(e));
  res.json({ ok: true });
}));

app.delete('/api/admin/moderation/words', ...admin, wrap(async (req, res) => {
  await pool.query('DELETE FROM mod_words WHERE word=$1', [String(req.query.word || '')]);
  await loadModeration();
  res.json({ ok: true });
}));

app.post('/api/admin/moderation/test', ...admin, wrap(async (req, res) => { // « que se passerait-il avec ce texte ? »
  const text = String((req.body || {}).text || '').slice(0, 2000);
  res.json({ chat: mod.analyze(text, 'chat'), deck: mod.analyze(text, 'deck'), pseudo: mod.analyze(text, 'pseudo'), links: mod.countLinks(text) });
}));

/* Analyse automatique des séries déjà publiées (langage interdit / trop de liens) : les séries fautives sont masquées. */
async function scanDecks() {
  const r = await pool.query(
    `SELECT d.id, d.owner_id, d.title || ' ' || d.description || ' ' || COALESCE((SELECT string_agg(front || ' ' || back, ' ') FROM cards WHERE deck_id=d.id), '') AS txt
     FROM decks d WHERE d.published AND NOT d.hidden`);
  let hidden = 0;
  for (const d of r.rows) {
    if (mod.badWords(d.txt, 'deck') || mod.countLinks(d.txt) > 3) {
      await pool.query('UPDATE decks SET hidden=true WHERE id=$1', [d.id]);
      await pool.query("INSERT INTO mod_log(user_id, kind, detail) VALUES($1,'analyse_serie',$2)", [d.owner_id, d.txt.slice(0, 150)]);
      hidden++;
    }
  }
  return { scanned: r.rows.length, hidden };
}

app.get('/api/admin/decks', ...admin, wrap(async (req, res) => {
  const q = like(req.query.q);
  const r = await pool.query(
    `SELECT d.id, d.title, d.published, d.hidden, u.username AS author,
      (SELECT COUNT(*) FROM cards c WHERE c.deck_id=d.id)::int AS count,
      (SELECT COUNT(*) FROM reports r WHERE r.type='deck' AND r.target_id=d.id AND r.status='open')::int AS reports
     FROM decks d JOIN users u ON u.id=d.owner_id
     WHERE (d.published OR d.hidden) AND ($1='' OR d.title ILIKE '%'||$1||'%' OR u.username ILIKE '%'||$1||'%')
     ORDER BY reports DESC, d.updated_at DESC LIMIT 60`, [q]);
  res.json(r.rows);
}));

app.post('/api/admin/decks/scan', ...admin, wrap(async (req, res) => {
  res.json(await scanDecks());
}));

app.post('/api/admin/decks/:id/hide', ...admin, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const hidden = !!req.body.hidden;
  await pool.query('UPDATE decks SET hidden=$1 WHERE id=$2', [hidden, id]);
  if (!hidden) await pool.query("UPDATE reports SET status='dismissed' WHERE type='deck' AND target_id=$1 AND status='open'", [id]);
  res.json({ ok: true });
}));

app.delete('/api/admin/decks/:id', ...admin, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  await pool.query('DELETE FROM decks WHERE id=$1', [id]);
  await pool.query("UPDATE reports SET status='resolved' WHERE type='deck' AND target_id=$1", [id]);
  res.json({ ok: true });
}));

/* ---------- Temps réel (Socket.IO) ---------- */
io.use(async (socket, next) => {
  try {
    const p = jwt.verify(socket.handshake.auth.token, JWT_SECRET);
    const r = await pool.query('SELECT id, username, banned FROM users WHERE id=$1', [p.id]);
    if (!r.rows[0] || r.rows[0].banned) return next(new Error('auth'));
    socket.user = { id: r.rows[0].id, username: r.rows[0].username };
    next();
  } catch { next(new Error('auth')); }
});

/* Contrôle commun (messages privés et de groupe) : bannissement, sourdine, modération automatique. */
async function groupWriteBlocked(socket, gid) { // vrai (et prévient) si le groupe est en lecture seule et que l'expéditeur n'est pas admin
  const r = (await pool.query('SELECT g.read_only, u.is_admin FROM chat_groups g, users u WHERE g.id=$1 AND u.id=$2', [gid, socket.user.id])).rows[0];
  if (r && r.read_only && !r.is_admin) { socket.emit('blocked', { reason: 'Seuls les administrateurs peuvent écrire dans ce groupe.' }); return true; }
  return false;
}
async function gate(socket, body) {
  const me = (await pool.query('SELECT banned, muted_until, is_admin FROM users WHERE id=$1', [socket.user.id])).rows[0];
  if (!me || me.banned) { socket.emit('blocked', { reason: 'Ce compte a été banni.' }); socket.disconnect(); return false; }
  socket.isAdmin = !!me.is_admin;
  if (me.is_admin) return true;
  if (me.muted_until && new Date(me.muted_until) > new Date()) {
    const min = Math.ceil((new Date(me.muted_until) - new Date()) / 60000);
    socket.emit('blocked', { reason: 'Tu es en sourdine encore ' + min + ' min.' });
    return false;
  }
  const c = mod.checkMessage(socket.user.id, body);
  if (c.ok) return true;
  let reason = c.reason;
  if (c.strike) {
    const st = await strike(socket.user.id, c.kind, body, c.weight || 1);
    if (st === 'banned') reason += ' Ton compte a été banni.';
    else if (st === 'muted') reason += ' Tu es mis en sourdine.';
  }
  socket.emit('blocked', { reason });
  return false;
}

/* 1 point par message accepté (3 caractères minimum), plafonné par jour (pas de plafond pour l'admin).
   Compte aussi le nombre total de messages envoyés (trophées). */
async function award(socket, body) {
  const earns = body.length >= cos.MIN_LEN;
  const cap = socket.isAdmin ? 1000000000 : cos.DAILY_CAP;
  const r = await pool.query(
    `UPDATE users SET
       msg_count = msg_count + 1,
       points = points + (CASE WHEN $3 AND (points_day IS DISTINCT FROM CURRENT_DATE OR points_today < $2) THEN 1 ELSE 0 END),
       points_total = points_total + (CASE WHEN $3 AND (points_day IS DISTINCT FROM CURRENT_DATE OR points_today < $2) THEN 1 ELSE 0 END),
       points_today = CASE
         WHEN points_day IS DISTINCT FROM CURRENT_DATE THEN (CASE WHEN $3 THEN 1 ELSE 0 END)
         WHEN $3 AND points_today < $2 THEN points_today + 1
         ELSE points_today END,
       points_day = CURRENT_DATE
     WHERE id=$1 RETURNING points, points_today AS today`, [socket.user.id, cap, earns]);
  if (r.rows[0]) socket.emit('points', { ...r.rows[0], cap: cos.DAILY_CAP });
  checkSoon(socket.user.id);
}

io.on('connection', (socket) => {
  socket.join('u:' + socket.user.id);

  socket.on('message', async ({ to, body, image_id } = {}) => {
    try {
      body = String(body || '').trim().slice(0, 2000);
      to = parseInt(to, 10);
      const imageId = parseInt(image_id, 10) || null;
      if ((!body && !imageId) || !to || to === socket.user.id) return;
      if (!(await gate(socket, body || 'image' + imageId))) return;
      if (imageId && !(await imageOk(socket, 'dm', to, imageId))) return;
      // Si le destinataire a bloqué l'expéditeur : le message est enregistré (l'expéditeur le voit) mais jamais livré
      const ins = await pool.query(
        `INSERT INTO messages(sender_id, receiver_id, body, hidden_for_receiver, image_id)
         SELECT $1, id, $3, EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id=$2 AND b.blocked_id=$1), $4 FROM users WHERE id=$2
         RETURNING id, hidden_for_receiver`,
        [socket.user.id, to, body || '📷 Photo', imageId]);
      if (!ins.rows[0]) return;
      const msg = (await pool.query(MSG_SELECT + ' WHERE m.id=$1', [ins.rows[0].id])).rows[0];
      if (ins.rows[0].hidden_for_receiver) io.to('u:' + socket.user.id).emit('message', msg);
      else io.to('u:' + to).to('u:' + socket.user.id).emit('message', msg);
      await award(socket, body);
    } catch (e) { console.error(e); }
  });

  /* Sons trolls envoyés dans une discussion. Rien n'est stocké. Garde-fous : compte non banni/sourdine,
     un son toutes les 5 s, et en message privé il faut déjà avoir échangé un message avec la personne. */
  socket.on('sound', async ({ to, group_id, sound } = {}) => {
    try {
      if (!SOUND_IDS.includes(sound)) return;
      const me = (await pool.query('SELECT banned, muted_until, is_admin FROM users WHERE id=$1', [socket.user.id])).rows[0];
      if (!me || me.banned) { socket.emit('blocked', { reason: 'Ce compte a été banni.' }); return socket.disconnect(); }
      if (!me.is_admin) {
        if (me.muted_until && new Date(me.muted_until) > new Date()) return socket.emit('blocked', { reason: 'Tu es en sourdine : pas de sons pour le moment.' });
        if (Date.now() - (soundLast.get(socket.user.id) || 0) < 5000) return socket.emit('blocked', { reason: 'Doucement : un son toutes les 5 secondes.' });
        soundLast.set(socket.user.id, Date.now());
      }
      const payload = { sound, from_id: socket.user.id, from_name: socket.user.username };
      const gid = parseInt(group_id, 10);
      if (gid) {
        if (await groupWriteBlocked(socket, gid)) return;
        if (!(await isMember(gid, socket.user.id))) return;
        io.to(await groupAudience(gid, socket.user.id)).emit('sound', { ...payload, group_id: gid });
      } else {
        const peer = parseInt(to, 10);
        if (!peer || peer === socket.user.id) return;
        if (await isBlockedBy(peer, socket.user.id)) return; // bloqué : le son n'est jamais livré
        const talked = await pool.query(
          'SELECT 1 FROM messages WHERE (sender_id=$1 AND receiver_id=$2) OR (sender_id=$2 AND receiver_id=$1) LIMIT 1', [socket.user.id, peer]);
        if (!talked.rows[0]) return socket.emit('blocked', { reason: 'Échange d\'abord un message avec cette personne avant de lui envoyer un son.' });
        io.to('u:' + peer).to('u:' + socket.user.id).emit('sound', { ...payload, to_id: peer });
      }
    } catch (e) { console.error(e); }
  });

  socket.on('group_message', async ({ group_id, body, image_id } = {}) => {
    try {
      body = String(body || '').trim().slice(0, 2000);
      const gid = parseInt(group_id, 10);
      const imageId = parseInt(image_id, 10) || null;
      if ((!body && !imageId) || !gid) return;
      if (await groupWriteBlocked(socket, gid)) return;
      if (!(await gate(socket, body || 'image' + imageId))) return;
      if (imageId && !(await imageOk(socket, 'group', gid, imageId))) return;
      const ins = await pool.query(
        `INSERT INTO chat_group_messages(group_id, sender_id, body, image_id)
         SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM chat_group_members WHERE group_id=$1 AND user_id=$2) RETURNING id`,
        [gid, socket.user.id, body || '📷 Photo', imageId]);
      if (!ins.rows[0]) return;
      const msg = (await pool.query(GMSG_SELECT + ' WHERE gm.id=$1', [ins.rows[0].id])).rows[0];
      io.to(await groupAudience(gid, socket.user.id)).emit('group_message', msg);
      await award(socket, body);
    } catch (e) { console.error(e); }
  });
});

/* ---------- Compte administrateur ----------
   Mode comptes locaux : ADMIN_USERNAME + ADMIN_PASSWORD créent (ou remettent à jour) le compte admin à chaque démarrage.
   Mode Sigma Exchange : le compte dont le pseudo = ADMIN_USERNAME devient admin à sa connexion. */
async function ensureAdmin() {
  if (!ADMIN_USERNAME) return;
  if (!PSEUDO_RE.test(ADMIN_USERNAME)) return console.warn('ADMIN_USERNAME invalide (3 à 20 caractères : lettres, chiffres, _)');
  if (SIGMA_LOGIN_URL) {
    await pool.query('UPDATE users SET is_admin=true WHERE username_lower=$1', [ADMIN_USERNAME.toLowerCase()]);
    return;
  }
  const pass = process.env.ADMIN_PASSWORD;
  if (!pass || pass.length < 8) return console.warn('ADMIN_PASSWORD manquant ou trop court (8 caractères minimum) : compte admin non créé');
  const hash = await bcrypt.hash(pass, 10);
  await pool.query(
    `INSERT INTO users(username, username_lower, password_hash, is_admin) VALUES($1,$2,$3,true)
     ON CONFLICT (username_lower) DO UPDATE SET password_hash=EXCLUDED.password_hash, is_admin=true, banned=false, muted_until=NULL`,
    [ADMIN_USERNAME, ADMIN_USERNAME.toLowerCase(), hash]);
  console.log('Compte admin prêt : ' + ADMIN_USERNAME);
}

init()
  .then(loadModeration)
  .then(loadTheme)
  .then(ensureAdmin)
  .then(() => ensureInfoGroup().catch((e) => console.error('groupe Informations :', e.message)))
  .then(() => scanDecks().catch((e) => console.error('analyse des séries :', e.message)))
  .then(() => server.listen(PORT, () => console.log('Sigma Chat sur le port ' + PORT)))
  .catch((e) => { console.error('Erreur base de données :', e.message); process.exit(1); });
