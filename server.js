const express = require('express');
const http = require('http');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { pool, init } = require('./db');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'secret-local-a-changer';
const SIGMA_LOGIN_URL = process.env.SIGMA_LOGIN_URL || '';
const PSEUDO_RE = /^[A-Za-z0-9_]{3,20}$/;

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

function auth(req, res, next) {
  try {
    req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Non connecté' });
  }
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
       RETURNING id, username`,
      [name, name.toLowerCase()]
    );
    user = r.rows[0];
  } else {
    const r = await pool.query('SELECT id, username, password_hash FROM users WHERE username_lower=$1', [username.toLowerCase()]);
    const u = r.rows[0];
    if (!u || !u.password_hash || !(await bcrypt.compare(password, u.password_hash)))
      return res.status(401).json({ error: 'Pseudo ou mot de passe incorrect' });
    user = u;
  }
  res.json({ token: sign(user), user: { id: user.id, username: user.username } });
}));

app.get('/api/me', auth, wrap(async (req, res) => {
  const r = await pool.query('SELECT id, username FROM users WHERE id=$1', [req.user.id]);
  if (!r.rows[0]) return res.status(401).json({ error: 'Compte introuvable' });
  res.json(r.rows[0]);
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
const DECK_LIST = `SELECT d.id, d.title, d.description, d.published, u.username AS author,
  (SELECT COUNT(*) FROM cards c WHERE c.deck_id=d.id)::int AS count
  FROM decks d JOIN users u ON u.id=d.owner_id`;

app.get('/api/decks/public', auth, wrap(async (req, res) => {
  const q = like(req.query.q);
  const r = await pool.query(
    DECK_LIST + ` WHERE d.published AND ($1='' OR d.title ILIKE '%'||$1||'%' OR u.username ILIKE '%'||$1||'%')
    ORDER BY d.updated_at DESC LIMIT 50`, [q]);
  res.json(r.rows);
}));

app.get('/api/decks/mine', auth, wrap(async (req, res) => {
  const r = await pool.query(DECK_LIST + ' WHERE d.owner_id=$1 ORDER BY d.updated_at DESC', [req.user.id]);
  res.json(r.rows);
}));

app.get('/api/decks/:id', auth, wrap(async (req, res) => {
  const d = await pool.query(
    'SELECT d.id, d.owner_id, d.title, d.description, d.published, u.username AS author FROM decks d JOIN users u ON u.id=d.owner_id WHERE d.id=$1',
    [parseInt(req.params.id, 10)]);
  const deck = d.rows[0];
  if (!deck || (!deck.published && deck.owner_id !== req.user.id)) return res.status(404).json({ error: 'Série introuvable' });
  const c = await pool.query('SELECT front, back FROM cards WHERE deck_id=$1 ORDER BY position', [deck.id]);
  res.json({ ...deck, cards: c.rows });
}));

app.post('/api/decks', auth, wrap(async (req, res) => {
  const d = cleanDeck(req.body || {});
  if (!d.title) return res.status(400).json({ error: 'Donne un titre à la série' });
  if (!d.cards.length) return res.status(400).json({ error: 'Ajoute au moins une carte complète' });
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
  const r = await pool.query('UPDATE decks SET published=$1, updated_at=now() WHERE id=$2 AND owner_id=$3 RETURNING id',
    [!!req.body.published, parseInt(req.params.id, 10), req.user.id]);
  if (!r.rows[0]) return res.status(404).json({ error: 'Série introuvable' });
  res.json({ ok: true });
}));

app.delete('/api/decks/:id', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM decks WHERE id=$1 AND owner_id=$2', [parseInt(req.params.id, 10), req.user.id]);
  res.json({ ok: true });
}));

/* ---------- Temps réel (Socket.IO) ---------- */
io.use((socket, next) => {
  try { socket.user = jwt.verify(socket.handshake.auth.token, JWT_SECRET); next(); }
  catch { next(new Error('auth')); }
});
io.on('connection', (socket) => {
  socket.join('u:' + socket.user.id);
  socket.on('message', async ({ to, body } = {}) => {
    try {
      body = String(body || '').trim().slice(0, 2000);
      to = parseInt(to, 10);
      if (!body || !to || to === socket.user.id) return;
      const r = await pool.query(
        `INSERT INTO messages(sender_id, receiver_id, body) SELECT $1, id, $3 FROM users WHERE id=$2
         RETURNING id, sender_id, receiver_id, body, created_at`,
        [socket.user.id, to, body]);
      if (r.rows[0]) io.to('u:' + to).to('u:' + socket.user.id).emit('message', r.rows[0]);
    } catch (e) { console.error(e); }
  });
});

init()
  .then(() => server.listen(PORT, () => console.log('Sigma Chat sur le port ' + PORT)))
  .catch((e) => { console.error('Erreur base de données :', e.message); process.exit(1); });
