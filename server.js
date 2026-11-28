const express = require('express');
const http = require('http');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { pool, init } = require('./db');
const mod = require('./moderation');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'secret-local-a-changer';
const SIGMA_LOGIN_URL = process.env.SIGMA_LOGIN_URL || '';
const PSEUDO_RE = /^[A-Za-z0-9_]{3,20}$/;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || '';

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

/* Modération automatique : chaque infraction = 1 avertissement.
   3 avertissements = sourdine de 30 min, 6 = 60 min, 9 = bannissement automatique. Les admins sont exemptés. */
async function strike(userId, kind, detail) {
  const r = await pool.query('UPDATE users SET strikes = strikes + 1 WHERE id=$1 AND NOT is_admin RETURNING strikes', [userId]);
  if (!r.rows[0]) return 'warned';
  const n = r.rows[0].strikes;
  await pool.query('INSERT INTO mod_log(user_id, kind, detail) VALUES($1,$2,$3)', [userId, kind, String(detail).slice(0, 200)]);
  if (n >= 9) { await pool.query('UPDATE users SET banned=true WHERE id=$1', [userId]); return 'banned'; }
  if (n % 3 === 0) {
    await pool.query("UPDATE users SET muted_until = now() + ($2 * interval '30 minutes') WHERE id=$1", [userId, n / 3]);
    return 'muted';
  }
  return 'warned';
}
function deckIssue(user, d) {
  if (!d.published || user.is_admin) return null;
  if (user.muted) return 'Tu es en sourdine : tu ne peux pas publier pour le moment.';
  const text = [d.title, d.description, ...d.cards.map((c) => c.front + ' ' + c.back)].join(' ');
  if (mod.badWords(text)) return 'Cette série contient un langage interdit : elle ne peut pas être publiée.';
  return null;
}

app.get('/health', (req, res) => res.send('ok'));
app.get('/api/config', (req, res) => res.json({ sigma: !!SIGMA_LOGIN_URL }));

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
  if (mod.badWords(username)) return res.status(400).json({ error: 'Ce pseudo n\'est pas autorisé' });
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
  res.json({ token: sign(user), user: { id: user.id, username: user.username, is_admin: user.is_admin } });
}));

app.get('/api/me', auth, wrap(async (req, res) => {
  res.json({ id: req.user.id, username: req.user.username, is_admin: req.user.is_admin });
}));

app.delete('/api/me', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM users WHERE id=$1', [req.user.id]); // libère le pseudo
  res.json({ ok: true });
}));

/* ---------- Contacts & conversations ---------- */
app.get('/api/users/search', auth, wrap(async (req, res) => {
  const q = like(req.query.q).toLowerCase();
  if (q.length < 2) return res.json([]);
  const r = await pool.query(
    'SELECT id, username FROM users WHERE username_lower LIKE $1 AND id<>$2 ORDER BY username_lower LIMIT 10',
    [q + '%', req.user.id]
  );
  res.json(r.rows);
}));

app.post('/api/contacts', auth, wrap(async (req, res) => {
  const id = parseInt(req.body.userId, 10);
  if (!id || id === req.user.id) return res.status(400).json({ error: 'Contact invalide' });
  await pool.query(
    'INSERT INTO contacts(user_id, contact_id) SELECT $1, id FROM users WHERE id=$2 ON CONFLICT DO NOTHING',
    [req.user.id, id]
  );
  res.json({ ok: true });
}));

app.get('/api/conversations', auth, wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT u.id, u.username,
      (SELECT body FROM messages m WHERE (m.sender_id=$1 AND m.receiver_id=u.id) OR (m.sender_id=u.id AND m.receiver_id=$1) ORDER BY m.id DESC LIMIT 1) AS last_body,
      (SELECT created_at FROM messages m WHERE (m.sender_id=$1 AND m.receiver_id=u.id) OR (m.sender_id=u.id AND m.receiver_id=$1) ORDER BY m.id DESC LIMIT 1) AS last_at,
      (SELECT COUNT(*) FROM messages m WHERE m.sender_id=u.id AND m.receiver_id=$1 AND NOT m.is_read)::int AS unread
     FROM users u
     WHERE u.id IN (
       SELECT contact_id FROM contacts WHERE user_id=$1
       UNION SELECT sender_id FROM messages WHERE receiver_id=$1
       UNION SELECT receiver_id FROM messages WHERE sender_id=$1)
     ORDER BY last_at DESC NULLS LAST, u.username`,
    [req.user.id]
  );
  res.json(r.rows);
}));

app.get('/api/messages/:id', auth, wrap(async (req, res) => {
  const other = parseInt(req.params.id, 10);
  const u = await pool.query('SELECT id, username FROM users WHERE id=$1', [other]);
  if (!u.rows[0]) return res.status(404).json({ error: 'Utilisateur introuvable' });
  const r = await pool.query(
    `SELECT * FROM (SELECT id, sender_id, receiver_id, body, created_at FROM messages
      WHERE (sender_id=$1 AND receiver_id=$2) OR (sender_id=$2 AND receiver_id=$1)
      ORDER BY id DESC LIMIT 100) t ORDER BY id`,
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
  const issue = deckIssue(req.user, d);
  if (issue) return res.status(400).json({ error: issue });
  const id = await tx(async (client) => {
    const r = await client.query(
      'INSERT INTO decks(owner_id, title, description, published) VALUES($1,$2,$3,$4) RETURNING id',
      [req.user.id, d.title, d.description, d.published]);
    await saveCards(client, r.rows[0].id, d.cards);
    return r.rows[0].id;
  });
  res.json({ id });
}));

app.put('/api/decks/:id', auth, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const d = cleanDeck(req.body || {});
  if (!d.title) return res.status(400).json({ error: 'Donne un titre à la série' });
  if (!d.cards.length) return res.status(400).json({ error: 'Ajoute au moins une carte complète' });
  const issue = deckIssue(req.user, d);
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
  res.json({ ok: true });
}));

app.post('/api/decks/:id/publish', auth, wrap(async (req, res) => {
  if (req.body.published) {
    const t = await pool.query(
      `SELECT d.title, d.description, COALESCE((SELECT string_agg(front || ' ' || back, ' ') FROM cards WHERE deck_id=d.id), '') AS txt
       FROM decks d WHERE d.id=$1 AND d.owner_id=$2`, [parseInt(req.params.id, 10), req.user.id]);
    if (t.rows[0]) {
      const issue = deckIssue(req.user, { published: true, title: t.rows[0].title, description: t.rows[0].description, cards: [{ front: t.rows[0].txt, back: '' }] });
      if (issue) return res.status(400).json({ error: issue });
    }
  }
  const r = await pool.query('UPDATE decks SET published=$1, updated_at=now() WHERE id=$2 AND owner_id=$3 RETURNING id',
    [!!req.body.published, parseInt(req.params.id, 10), req.user.id]);
  if (!r.rows[0]) return res.status(404).json({ error: 'Série introuvable' });
  res.json({ ok: true });
}));

app.delete('/api/decks/:id', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM decks WHERE id=$1 AND owner_id=$2', [parseInt(req.params.id, 10), req.user.id]);
  res.json({ ok: true });
}));

/* ---------- Signalements ---------- */
app.post('/api/reports', auth, wrap(async (req, res) => {
  const { type } = req.body || {};
  const tid = parseInt((req.body || {}).id, 10);
  if (!tid) return res.status(400).json({ error: 'Signalement invalide' });
  let targetUser, snippet;
  if (type === 'message') {
    const m = await pool.query('SELECT sender_id, body FROM messages WHERE id=$1 AND receiver_id=$2', [tid, req.user.id]);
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
  if (type === 'deck') { // 3 signalements différents = série masquée automatiquement en attendant un admin
    const c = await pool.query("SELECT COUNT(*)::int AS n FROM reports WHERE type='deck' AND target_id=$1 AND status='open'", [tid]);
    if (c.rows[0].n >= 3) await pool.query('UPDATE decks SET hidden=true WHERE id=$1', [tid]);
  }
  res.json({ ok: true });
}));

/* ---------- Administration ---------- */
const admin = [auth, adminOnly];

app.get('/api/admin/stats', ...admin, wrap(async (req, res) => {
  const r = await pool.query(`SELECT
    (SELECT COUNT(*) FROM users)::int AS users, (SELECT COUNT(*) FROM messages)::int AS messages,
    (SELECT COUNT(*) FROM decks)::int AS decks, (SELECT COUNT(*) FROM reports WHERE status='open')::int AS reports,
    (SELECT COUNT(*) FROM users WHERE banned)::int AS banned`);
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
  const r = await pool.query('DELETE FROM users WHERE id=$1 AND NOT is_admin RETURNING id', [parseInt(req.params.id, 10)]); // libère le pseudo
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
  } else if (action === 'ban') {
    await pool.query('UPDATE users SET banned=true WHERE id=$1 AND NOT is_admin', [rep.target_user_id]);
    await pool.query("UPDATE reports SET status='resolved' WHERE target_user_id=$1 AND status='open'", [rep.target_user_id]);
  } else if (action === 'dismiss') {
    if (rep.type === 'deck') await pool.query('UPDATE decks SET hidden=false WHERE id=$1', [rep.target_id]);
    await pool.query("UPDATE reports SET status='dismissed' WHERE type=$1 AND target_id=$2 AND status='open'", [rep.type, rep.target_id]);
  } else return res.status(400).json({ error: 'Action inconnue' });
  res.json({ ok: true });
}));

app.get('/api/admin/log', ...admin, wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT l.id, l.kind, l.detail, l.created_at, u.username FROM mod_log l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 60`);
  res.json(r.rows);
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
io.on('connection', (socket) => {
  socket.join('u:' + socket.user.id);
  socket.on('message', async ({ to, body } = {}) => {
    try {
      body = String(body || '').trim().slice(0, 2000);
      to = parseInt(to, 10);
      if (!body || !to || to === socket.user.id) return;

      const me = (await pool.query('SELECT banned, muted_until, is_admin FROM users WHERE id=$1', [socket.user.id])).rows[0];
      if (!me || me.banned) { socket.emit('blocked', { reason: 'Ce compte a été banni.' }); return socket.disconnect(); }
      if (!me.is_admin) {
        if (me.muted_until && new Date(me.muted_until) > new Date()) {
          const min = Math.ceil((new Date(me.muted_until) - new Date()) / 60000);
          return socket.emit('blocked', { reason: 'Tu es en sourdine encore ' + min + ' min.' });
        }
        const c = mod.checkMessage(socket.user.id, body);
        if (!c.ok) {
          let reason = c.reason;
          if (c.strike) {
            const s = await strike(socket.user.id, c.kind, body);
            if (s === 'banned') reason += ' Ton compte a été banni.';
            else if (s === 'muted') reason += ' Tu es mis en sourdine.';
          }
          return socket.emit('blocked', { reason });
        }
      }

      const r = await pool.query(
        `INSERT INTO messages(sender_id, receiver_id, body) SELECT $1, id, $3 FROM users WHERE id=$2
         RETURNING id, sender_id, receiver_id, body, created_at`,
        [socket.user.id, to, body]);
      if (r.rows[0]) io.to('u:' + to).to('u:' + socket.user.id).emit('message', r.rows[0]);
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
  .then(ensureAdmin)
  .then(() => server.listen(PORT, () => console.log('Sigma Chat sur le port ' + PORT)))
  .catch((e) => { console.error('Erreur base de données :', e.message); process.exit(1); });
