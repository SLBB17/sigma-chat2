/* Trophées de Sigma Chat.
   Chaque trophée se débloque une seule fois quand une statistique atteint l'objectif, et rapporte des points bonus.
   metric = statistique suivie (voir getStats dans server.js). Pour en ajouter un : copie une ligne, change l'id (unique). */

const TROPHIES = [
  // Discussions
  { id: 'msg_1', name: 'Premier mot', desc: 'Envoie ton premier message', icon: '💬', tier: 'bronze', metric: 'msg_count', goal: 1, reward: 5 },
  { id: 'msg_50', name: 'Bavard', desc: 'Envoie 50 messages', icon: '🗣️', tier: 'bronze', metric: 'msg_count', goal: 50, reward: 10 },
  { id: 'msg_500', name: 'Moulin à paroles', desc: 'Envoie 500 messages', icon: '📣', tier: 'silver', metric: 'msg_count', goal: 500, reward: 50 },
  { id: 'msg_5000', name: 'Légende du chat', desc: 'Envoie 5 000 messages', icon: '🏆', tier: 'gold', metric: 'msg_count', goal: 5000, reward: 200 },
  { id: 'contacts_5', name: 'Sociable', desc: 'Ajoute 5 contacts', icon: '🤝', tier: 'bronze', metric: 'contacts', goal: 5, reward: 10 },
  { id: 'group_1', name: 'Chef de bande', desc: 'Crée un groupe', icon: '👥', tier: 'bronze', metric: 'groups', goal: 1, reward: 10 },

  // Cartes de révision
  { id: 'deck_1', name: 'Apprenti', desc: 'Crée ta première série de cartes', icon: '📝', tier: 'bronze', metric: 'decks', goal: 1, reward: 5 },
  { id: 'deck_5', name: 'Archiviste', desc: 'Crée 5 séries', icon: '🗂️', tier: 'silver', metric: 'decks', goal: 5, reward: 25 },
  { id: 'cards_50', name: 'Mémoire d\'éléphant', desc: 'Écris 50 cartes au total', icon: '🐘', tier: 'silver', metric: 'cards', goal: 50, reward: 25 },
  { id: 'pub_1', name: 'Partageur', desc: 'Publie une série', icon: '📤', tier: 'bronze', metric: 'published', goal: 1, reward: 10 },
  { id: 'pub_5', name: 'Professeur', desc: 'Publie 5 séries', icon: '🎓', tier: 'gold', metric: 'published', goal: 5, reward: 50 },
  { id: 'study_1', name: 'Première révision', desc: 'Révise une série jusqu\'à la dernière carte', icon: '📖', tier: 'bronze', metric: 'studied', goal: 1, reward: 5 },
  { id: 'study_20', name: 'Studieux', desc: 'Révise 20 séries (une par jour et par série compte)', icon: '🧠', tier: 'silver', metric: 'studied', goal: 20, reward: 30 },

  // Vidéos
  { id: 'vid_1', name: 'Réalisateur', desc: 'Publie ta première vidéo', icon: '🎬', tier: 'bronze', metric: 'videos', goal: 1, reward: 10 },
  { id: 'vid_5', name: 'Créateur de contenu', desc: 'Publie 5 vidéos', icon: '📹', tier: 'silver', metric: 'videos', goal: 5, reward: 50 },
  { id: 'vid_views_100', name: 'Succès d\'audience', desc: 'Cumule 100 vues sur tes vidéos', icon: '📈', tier: 'gold', metric: 'video_views', goal: 100, reward: 50 },

  // Cadeaux
  { id: 'gift_1', name: 'Généreux', desc: 'Envoie un cadeau ou un virement de points', icon: '🎁', tier: 'bronze', metric: 'gifts_sent', goal: 1, reward: 10 },
  { id: 'gift_10', name: 'Mécène', desc: 'Envoie 10 cadeaux ou virements', icon: '💝', tier: 'gold', metric: 'gifts_sent', goal: 10, reward: 50 },

  // Boutique et points
  { id: 'buy_1', name: 'Premier achat', desc: 'Achète un objet dans la boutique', icon: '🛍️', tier: 'bronze', metric: 'owned', goal: 1, reward: 5 },
  { id: 'buy_10', name: 'Collectionneur', desc: 'Possède 10 objets', icon: '💎', tier: 'gold', metric: 'owned', goal: 10, reward: 50 },
  { id: 'styled', name: 'Dans le style', desc: 'Équipe un cosmétique', icon: '✨', tier: 'bronze', metric: 'equipped', goal: 1, reward: 5 },
  { id: 'pts_100', name: 'Économe', desc: 'Gagne 100 points en envoyant des messages', icon: '🪙', tier: 'bronze', metric: 'points_total', goal: 100, reward: 10 },
  { id: 'pts_1000', name: 'Fortuné', desc: 'Gagne 1 000 points en envoyant des messages', icon: '💰', tier: 'gold', metric: 'points_total', goal: 1000, reward: 50 },

  // Fidélité
  { id: 'days_7', name: 'Fidèle', desc: 'Ton compte a 7 jours', icon: '📅', tier: 'bronze', metric: 'days', goal: 7, reward: 10 },
  { id: 'days_30', name: 'Vétéran', desc: 'Ton compte a 30 jours', icon: '🎖️', tier: 'silver', metric: 'days', goal: 30, reward: 50 }
];

module.exports = { TROPHIES };
