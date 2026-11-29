/* Points et cosmétiques de Sigma Chat.
   - 1 point par message envoyé (message accepté par la modération, 3 caractères minimum)
   - plafond de points par jour (anti-farming) : variable POINTS_DAILY_CAP (200 par défaut)
   Pour ajouter un objet : copie une ligne de CATALOG, change l'id (unique), le nom, le prix et le style. */

const DAILY_CAP = parseInt(process.env.POINTS_DAILY_CAP, 10) || 200;
const MIN_LEN = 3;

const solid = (c) => `color:${c}`;
const grad = (g) => `background:${g};-webkit-background-clip:text;background-clip:text;color:transparent`;
const bub = (bg, fg = '#000') => `background:${bg};color:${fg}`;
const ring = (c) => `border-color:${c};border-width:2px`;

const CATALOG = [
  // Couleurs de pseudo
  { id: 'name_rose', type: 'name', name: 'Rose', price: 50, css: solid('#ff7eb6') },
  { id: 'name_ice', type: 'name', name: 'Glace', price: 50, css: solid('#7fd8ff') },
  { id: 'name_emerald', type: 'name', name: 'Émeraude', price: 50, css: solid('#3ddc97') },
  { id: 'name_violet', type: 'name', name: 'Améthyste', price: 50, css: solid('#b388ff') },
  { id: 'name_gold', type: 'name', name: 'Or', price: 80, css: solid('#d4af37') },
  { id: 'name_fire', type: 'name', name: 'Braise', price: 150, css: grad('linear-gradient(90deg,#ff512f,#f09819)') },
  { id: 'name_aurora', type: 'name', name: 'Aurore', price: 250, css: grad('linear-gradient(90deg,#3ddc97,#7fd8ff,#b388ff)') },
  { id: 'name_royal', type: 'name', name: 'Royal', price: 500, css: grad('linear-gradient(90deg,#f6e27a,#d4af37,#fff2b0)') },

  // Couleurs de bulle
  { id: 'bub_rose', type: 'bubble', name: 'Bulle rose', price: 100, css: bub('#ff7eb6') },
  { id: 'bub_ice', type: 'bubble', name: 'Bulle glace', price: 100, css: bub('#7fd8ff') },
  { id: 'bub_emerald', type: 'bubble', name: 'Bulle émeraude', price: 100, css: bub('#3ddc97') },
  { id: 'bub_violet', type: 'bubble', name: 'Bulle améthyste', price: 100, css: bub('#b388ff') },
  { id: 'bub_night', type: 'bubble', name: 'Bulle nuit', price: 200, css: bub('linear-gradient(135deg,#1b2a6b,#4b2a8a)', '#fff') },
  { id: 'bub_sunset', type: 'bubble', name: 'Bulle crépuscule', price: 250, css: bub('linear-gradient(135deg,#ff512f,#f09819)') },
  { id: 'bub_royal', type: 'bubble', name: 'Bulle royale', price: 400, css: bub('linear-gradient(135deg,#f6e27a,#d4af37,#b8912a)') },

  // Badges (affichés devant le pseudo)
  { id: 'badge_star', type: 'badge', name: 'Étoile', price: 30, emoji: '⭐' },
  { id: 'badge_fire', type: 'badge', name: 'Flamme', price: 60, emoji: '🔥' },
  { id: 'badge_book', type: 'badge', name: 'Diplômé', price: 60, emoji: '🎓' },
  { id: 'badge_owl', type: 'badge', name: 'Hibou', price: 100, emoji: '🦉' },
  { id: 'badge_rocket', type: 'badge', name: 'Fusée', price: 150, emoji: '🚀' },
  { id: 'badge_gem', type: 'badge', name: 'Diamant', price: 200, emoji: '💎' },
  { id: 'badge_crown', type: 'badge', name: 'Couronne', price: 400, emoji: '👑' },

  // Cadres d'avatar
  { id: 'frame_rose', type: 'frame', name: 'Cadre rose', price: 80, css: ring('#ff7eb6') },
  { id: 'frame_ice', type: 'frame', name: 'Cadre glace', price: 80, css: ring('#7fd8ff') },
  { id: 'frame_emerald', type: 'frame', name: 'Cadre émeraude', price: 80, css: ring('#3ddc97') },
  { id: 'frame_glow', type: 'frame', name: 'Cadre lumineux', price: 200, css: 'border-color:#f6e27a;border-width:2px;box-shadow:0 0 12px #d4af37' },
  { id: 'frame_rainbow', type: 'frame', name: 'Cadre arc-en-ciel', price: 300,
    css: 'border:2px solid transparent;background:linear-gradient(#1d1810,#1d1810) padding-box,conic-gradient(#ff512f,#f09819,#3ddc97,#7fd8ff,#b388ff,#ff512f) border-box' }
];

const byId = Object.fromEntries(CATALOG.map((i) => [i.id, i]));
const COLUMN = { name: 'eq_name', bubble: 'eq_bubble', badge: 'eq_badge', frame: 'eq_frame' };

module.exports = { CATALOG, byId, COLUMN, DAILY_CAP, MIN_LEN };
