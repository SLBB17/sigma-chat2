/* Modération automatique de Sigma Chat.
   - filtre de mots interdits (insensible aux accents, majuscules, chiffres-lettres, lettres espacées)
   - anti-flood (trop de messages d'affilée) et anti-spam (même message répété)
   - limite de liens
   Pour ajouter des mots : variable d'environnement BANNED_WORDS="mot1,mot2" (sur Render > Environment). */

const DEFAULT_WORDS = [
  'connard', 'connasse', 'salope', 'pute', 'encule', 'enculer', 'nique', 'niquer', 'ntm', 'fdp',
  'batard', 'pd', 'pedale', 'tarlouze', 'tapette', 'negre', 'negro', 'bougnoule', 'youpin', 'nazi',
  'nigger', 'nigga', 'faggot', 'fag', 'cunt', 'whore', 'slut', 'retard', 'kys'
];

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i', '€': 'e' };
const collapse = (s) => s.replace(/(.)\1+/g, '$1');

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[0134578@$!€]/g, (c) => LEET[c] || c);
}

function tokens(text) {
  const raw = normalize(text).replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean);
  const out = raw.map(collapse);
  // "c o n n a r d" : on recolle les suites de lettres isolées
  let run = '';
  for (const t of [...raw, '']) {
    if (t.length === 1) run += t;
    else { if (run.length >= 3) out.push(collapse(run)); run = ''; }
  }
  return out;
}

const extra = (process.env.BANNED_WORDS || '').split(',').map((w) => w.trim()).filter(Boolean);
const WORDS = new Set([...DEFAULT_WORDS, ...extra].map((w) => collapse(normalize(w).replace(/[^a-z]/g, ''))).filter(Boolean));

/** Renvoie le mot interdit trouvé, ou null. */
function badWords(text) {
  for (const t of tokens(text)) {
    if (WORDS.has(t) || WORDS.has(t.replace(/(s|x|es)$/, ''))) return t;
  }
  return null;
}

function countLinks(text) {
  const m = String(text).match(/(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|fr|net|org|io|ru|xyz|gg|me|ly|cc)\b/gi);
  return m ? m.length : 0;
}

/* Mémoire en RAM (se vide si le serveur redémarre, c'est suffisant pour un anti-spam) */
const recent = new Map(); // userId -> [timestamps]
const lastMsg = new Map(); // userId -> { body, n, t }
setInterval(() => {
  const now = Date.now();
  for (const [id, arr] of recent) if (!arr.length || now - arr[arr.length - 1] > 60000) recent.delete(id);
  for (const [id, m] of lastMsg) if (now - m.t > 60000) lastMsg.delete(id);
}, 60000).unref();

const FLOOD_MAX = 8;       // messages max...
const FLOOD_WINDOW = 10000; // ...par 10 secondes
const SPAM_REPEATS = 3;    // même message répété 3 fois en 30 s
const MAX_LINKS = 3;

/** Vérifie un message. Renvoie { ok:true } ou { ok:false, kind, reason, strike } */
function checkMessage(userId, body) {
  const now = Date.now();
  const arr = (recent.get(userId) || []).filter((t) => now - t < FLOOD_WINDOW);
  if (arr.length >= FLOOD_MAX) {
    recent.set(userId, arr);
    return { ok: false, kind: 'flood', strike: false, reason: 'Tu envoies trop vite, ralentis un peu.' };
  }
  if (badWords(body)) {
    return { ok: false, kind: 'mot_interdit', strike: true, reason: 'Message bloqué : langage interdit.' };
  }
  if (countLinks(body) > MAX_LINKS) {
    return { ok: false, kind: 'liens', strike: true, reason: 'Message bloqué : trop de liens.' };
  }
  const norm = collapse(normalize(body).replace(/[^a-z0-9]/g, ''));
  const last = lastMsg.get(userId);
  if (last && last.body === norm && now - last.t < 30000) {
    last.n++; last.t = now;
    if (last.n >= SPAM_REPEATS) {
      return { ok: false, kind: 'spam', strike: true, reason: 'Message bloqué : tu répètes le même message.' };
    }
  } else lastMsg.set(userId, { body: norm, n: 1, t: now });
  arr.push(now); recent.set(userId, arr);
  return { ok: true };
}

/* Anti-abus des publications de séries : 20 publications ou modifications de séries publiées par heure. */
const publishLog = new Map();
function allowPublish(userId) {
  const now = Date.now();
  const arr = (publishLog.get(userId) || []).filter((t) => now - t < 3600000);
  if (arr.length >= 20) { publishLog.set(userId, arr); return false; }
  arr.push(now); publishLog.set(userId, arr);
  return true;
}

module.exports = { badWords, checkMessage, countLinks, allowPublish };
