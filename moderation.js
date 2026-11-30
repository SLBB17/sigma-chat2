/* Modération automatique de Sigma Chat.
   - dictionnaire de mots interdits par niveau (badwords.js) + mots ajoutés/autorisés par l'admin (Admin > Mots)
   - 3 réglages : souple (propos graves) / normal (+ insultes) / strict (+ langage vulgaire)
   - anti-flood, anti-spam, limite de liens, majuscules et répétitions excessives */

const D = require('./badwords');

const RANK = { grave: 3, insulte: 2, vulgaire: 1 };
const WEIGHT = { grave: 2, insulte: 1, vulgaire: 1 }; // avertissements donnés par infraction
const MODES = { souple: ['grave'], normal: ['grave', 'insulte'], strict: ['grave', 'insulte', 'vulgaire'] };
const REASONS = {
  grave: 'Message bloqué : propos haineux ou menaçants interdits.',
  insulte: 'Message bloqué : insultes interdites.',
  vulgaire: 'Message bloqué : langage vulgaire interdit.'
};

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', '$': 's', '!': 'i', '€': 'e' };
const collapse = (s) => s.replace(/(.)\1+/g, '$1');
const base = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/ß/g, 'ss').replace(/œ/g, 'oe').replace(/æ/g, 'ae');
const seqOf = (s) => s.replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean).map(collapse);

/* ---------- Index du dictionnaire ---------- */
let mode = MODES[process.env.MODERATION_LEVEL] ? process.env.MODERATION_LEVEL : 'normal';
let custom = { ban: [], allow: [] };
let words, rawWords, prefixes, phrases, allowed;

function compile() {
  words = new Map(); rawWords = new Map(); prefixes = []; phrases = []; allowed = new Set();
  const add = (entry, level, edu) => {
    const e = String(entry).trim().toLowerCase();
    if (!e) return;
    if (e.startsWith('=')) { // mot exact : on garde les doubles lettres d'origine
      const r = base(e.slice(1)).replace(/[^a-z]/g, '').replace(/(.)\1{2,}/g, '$1$1');
      if (r) rawWords.set(r, { level, edu, shown: e.slice(1) });
      return;
    }
    if (e.endsWith('*')) {
      const p = seqOf(base(e.slice(0, -1))).join('');
      if (p.length >= 4) prefixes.push({ p, level, edu, shown: e });
      return;
    }
    const seq = seqOf(base(e));
    if (!seq.length) return;
    if (seq.length > 1) { phrases.push({ s: ' ' + seq.join(' ') + ' ', level, edu, shown: e }); return; }
    const cur = words.get(seq[0]);
    if (!cur || RANK[level] > RANK[cur.level]) words.set(seq[0], { level, edu, shown: e });
  };
  D.GRAVE.forEach((w) => add(w, 'grave', false));
  D.GRAVE_EDU.forEach((w) => add(w, 'grave', true));
  D.INSULTE.forEach((w) => add(w, 'insulte', false));
  D.INSULTE_EDU.forEach((w) => add(w, 'insulte', true));
  D.VULGAIRE.forEach((w) => add(w, 'vulgaire', false));
  (process.env.BANNED_WORDS || '').split(',').forEach((w) => add(w, 'insulte', false));
  custom.ban.forEach((b) => add(b.word, RANK[b.level] ? b.level : 'insulte', false));
  const allowList = [...(process.env.ALLOWED_WORDS || '').split(','), ...custom.allow];
  allowList.forEach((w) => { const s = seqOf(base(w)); if (s.length === 1) allowed.add(s[0]); });
}

function configure(opts = {}) {
  if (MODES[opts.level]) mode = opts.level;
  custom = { ban: opts.ban || [], allow: opts.allow || [] };
  compile();
}
compile();

/* ---------- Analyse d'un texte ---------- */
function variants(text) {
  const b = base(text);
  const a = b.replace(/[0134578@$!€]/g, (c) => LEET[c]); // chiffres lus comme des lettres : c0nnard
  return [a, b].map((v) => { // b : sans les chiffres (salope123)
    const raw = v.replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean);
    const extra = [], runs = [];
    let run = '';
    for (const t of [...raw, '']) { // lettres espacées : c o n n a r d
      if (t.length === 1) run += t;
      else { if (run.length >= 3) { extra.push(collapse(run)); runs.push(run); } run = ''; }
    }
    const trim3 = (x) => x.replace(/(.)\1{2,}/g, '$1$1');
    return { seq: raw.map(collapse), extra, raw: [...raw, ...runs].map(trim3) };
  });
}
const forms = (t) => {
  const f = [t];
  if (t.length > 3) {
    if (t.endsWith('es')) f.push(t.slice(0, -2));
    if (t.endsWith('s') || t.endsWith('x')) f.push(t.slice(0, -1));
  }
  return f;
};

/** ctx : 'chat' (messages), 'deck' (séries de cartes : ni vulgaire ni mots « _EDU »), 'pseudo' (pseudos, noms de groupe : tout bloqué).
    Renvoie { word, level } pour le pire mot trouvé, ou null. */
function analyze(text, ctx = 'chat') {
  const levels = ctx === 'pseudo' ? ['grave', 'insulte', 'vulgaire'] : ctx === 'deck' ? MODES[mode].filter((l) => l !== 'vulgaire') : MODES[mode];
  let best = null;
  const consider = (m, shown) => {
    if (!levels.includes(m.level) || (ctx === 'deck' && m.edu)) return;
    if (!best || RANK[m.level] > RANK[best.level]) best = { word: shown || m.shown, level: m.level };
  };
  for (const v of variants(text)) {
    for (const t of [...v.seq, ...v.extra]) {
      if (allowed.has(t)) continue;
      for (const f of forms(t)) {
        const m = words.get(f);
        if (m) consider(m);
        for (const p of prefixes) if (f.startsWith(p.p) && f.length - p.p.length <= 8) consider(p, t);
      }
    }
    for (const t of v.raw) { // mots « exacts » (sans simplification des doubles lettres)
      if (allowed.has(t)) continue;
      for (const f of forms(t)) { const m = rawWords.get(f); if (m) consider(m); }
    }
    if (phrases.length && v.seq.length > 1) {
      const hay = ' ' + v.seq.join(' ') + ' ';
      for (const ph of phrases) if (hay.includes(ph.s)) consider(ph);
    }
  }
  return best;
}
const badWords = (text, ctx) => { const r = analyze(text, ctx); return r ? r.word : null; };

function countLinks(text) {
  const m = String(text).match(/(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|fr|net|org|io|ru|xyz|gg|me|ly|cc)\b/gi);
  return m ? m.length : 0;
}

/* ---------- Anti-flood, anti-spam ---------- */
const recent = new Map(); // userId -> [timestamps]
const lastMsg = new Map(); // userId -> { body, n, t }
setInterval(() => {
  const now = Date.now();
  for (const [id, arr] of recent) if (!arr.length || now - arr[arr.length - 1] > 60000) recent.delete(id);
  for (const [id, m] of lastMsg) if (now - m.t > 60000) lastMsg.delete(id);
}, 60000).unref();

const FLOOD_MAX = 8;        // messages max...
const FLOOD_WINDOW = 10000; // ...par 10 secondes
const SPAM_REPEATS = 3;     // même message répété 3 fois en 30 s
const MAX_LINKS = 3;

/** Vérifie un message. Renvoie { ok:true } ou { ok:false, kind, reason, strike, weight } */
function checkMessage(userId, body) {
  const now = Date.now();
  const arr = (recent.get(userId) || []).filter((t) => now - t < FLOOD_WINDOW);
  if (arr.length >= FLOOD_MAX) {
    recent.set(userId, arr);
    return { ok: false, kind: 'flood', strike: false, reason: 'Tu envoies trop vite, ralentis un peu.' };
  }
  const hit = analyze(body, 'chat');
  if (hit) return { ok: false, kind: 'mot_' + hit.level, strike: true, weight: WEIGHT[hit.level], level: hit.level, word: hit.word, reason: REASONS[hit.level] };
  if (countLinks(body) > MAX_LINKS) return { ok: false, kind: 'liens', strike: true, weight: 1, reason: 'Message bloqué : trop de liens.' };
  if (/(.)\1{19,}/.test(body)) return { ok: false, kind: 'repetition', strike: false, reason: 'Message bloqué : trop de caractères répétés.' };
  const letters = body.replace(/[^A-Za-zÀ-ÿ]/g, '');
  if (letters.length >= 25 && letters.replace(/[^A-ZÀ-Þ]/g, '').length / letters.length >= 0.8)
    return { ok: false, kind: 'majuscules', strike: false, reason: 'Évite d\'écrire tout en majuscules.' };
  const norm = collapse(base(body).replace(/[^a-z0-9]/g, ''));
  const last = lastMsg.get(userId);
  if (last && last.body === norm && now - last.t < 30000) {
    last.n++; last.t = now;
    if (last.n >= SPAM_REPEATS) return { ok: false, kind: 'spam', strike: true, weight: 1, reason: 'Message bloqué : tu répètes le même message.' };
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

const getLevel = () => mode;
const stats = () => ({ words: words.size + rawWords.size, phrases: phrases.length, prefixes: prefixes.length });

module.exports = { analyze, badWords, checkMessage, countLinks, allowPublish, configure, getLevel, stats };
