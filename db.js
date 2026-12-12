const { Pool } = require('pg');

const url = process.env.DATABASE_URL || '';
const local = !url || url.includes('localhost') || url.includes('127.0.0.1');

const pool = new Pool({
  connectionString: url,
  ssl: local ? false : { rejectUnauthorized: false }
});

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      username_lower TEXT NOT NULL UNIQUE,
      password_hash TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS contacts (
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      contact_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id, contact_id)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id SERIAL PRIMARY KEY,
      sender_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receiver_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      is_read BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS messages_pair ON messages (sender_id, receiver_id);
    CREATE TABLE IF NOT EXISTS decks (
      id SERIAL PRIMARY KEY,
      owner_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      published BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS cards (
      id SERIAL PRIMARY KEY,
      deck_id INT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
      front TEXT NOT NULL,
      back TEXT NOT NULL,
      position INT NOT NULL DEFAULT 0
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS banned BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS muted_until TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS strikes INT NOT NULL DEFAULT 0;
    ALTER TABLE decks ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS reports (
      id SERIAL PRIMARY KEY,
      reporter_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      target_id INT NOT NULL,
      target_user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      snippet TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (reporter_id, type, target_id)
    );
    CREATE TABLE IF NOT EXISTS mod_log (
      id SERIAL PRIMARY KEY,
      user_id INT REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- Points et cosmétiques
    ALTER TABLE users ADD COLUMN IF NOT EXISTS points INT NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS points_today INT NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS points_day DATE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS eq_name TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS eq_bubble TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS eq_badge TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS eq_frame TEXT;
    CREATE TABLE IF NOT EXISTS user_cosmetics (
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, item_id)
    );

    -- Groupes
    CREATE TABLE IF NOT EXISTS chat_groups (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      owner_id INT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS chat_group_members (
      group_id INT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      from_id INT NOT NULL DEFAULT 0,
      last_read_id INT NOT NULL DEFAULT 0,
      PRIMARY KEY (group_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS chat_group_messages (
      id SERIAL PRIMARY KEY,
      group_id INT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
      sender_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS chat_group_messages_group ON chat_group_messages (group_id, id);

    -- Modération : niveau choisi par l'admin et mots ajoutés / autorisés
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mod_words (
      word TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'insulte',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- Vidéos (les fichiers sont dans le stockage S3 ; ici seulement les informations)
    CREATE TABLE IF NOT EXISTS videos (
      id SERIAL PRIMARY KEY,
      owner_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      object_key TEXT NOT NULL UNIQUE,
      mime TEXT NOT NULL,
      size BIGINT NOT NULL DEFAULT 0,
      duration INT NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'uploading',
      views INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE videos ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'upload';
    ALTER TABLE videos ADD COLUMN IF NOT EXISTS external_id TEXT;
    CREATE INDEX IF NOT EXISTS videos_feed ON videos (status, kind, id);
    CREATE TABLE IF NOT EXISTS video_likes (
      video_id INT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (video_id, user_id)
    );

    -- Virements de points et cadeaux (points virtuels, sans valeur réelle)
    CREATE TABLE IF NOT EXISTS transfers (
      id SERIAL PRIMARY KEY,
      sender_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receiver_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      amount INT NOT NULL DEFAULT 0,
      fee INT NOT NULL DEFAULT 0,
      item_id TEXT,
      message TEXT NOT NULL DEFAULT '',
      seen BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS transfers_receiver ON transfers (receiver_id, id);
    CREATE INDEX IF NOT EXISTS transfers_sender ON transfers (sender_id, created_at);

    -- Images envoyées dans les discussions (stockées dans la base : aucun service payant à ajouter)
    CREATE TABLE IF NOT EXISTS images (
      id SERIAL PRIMARY KEY,
      owner_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mime TEXT NOT NULL,
      size INT NOT NULL,
      data BYTEA NOT NULL,
      used BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS images_owner ON images (owner_id, created_at);
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS image_id INT;
    ALTER TABLE chat_group_messages ADD COLUMN IF NOT EXISTS image_id INT;

    -- Contacts bloqués
    CREATE TABLE IF NOT EXISTS blocks (
      blocker_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (blocker_id, blocked_id)
    );
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS hidden_for_receiver BOOLEAN NOT NULL DEFAULT false;

    -- Les annonces en bandeau ont été remplacées par le groupe « Informations » (lecture seule)
    DROP TABLE IF EXISTS announcements;

    -- Groupes en lecture seule (seuls les admins écrivent) et groupe « Informations » obligatoire pour tout le monde
    ALTER TABLE chat_groups ADD COLUMN IF NOT EXISTS read_only BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE chat_groups ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT false;
    CREATE UNIQUE INDEX IF NOT EXISTS one_system_group ON chat_groups ((is_system)) WHERE is_system;

    -- Trophées
    ALTER TABLE users ADD COLUMN IF NOT EXISTS msg_count INT NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS points_total INT NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS user_trophies (
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      trophy_id TEXT NOT NULL,
      earned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, trophy_id)
    );
    CREATE TABLE IF NOT EXISTS study_log (
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      deck_id INT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
      day DATE NOT NULL,
      PRIMARY KEY (user_id, deck_id, day)
    );
  `);
  // Comptes existants : on reprend le nombre de messages déjà envoyés pour les trophées
  await pool.query(`UPDATE users u SET msg_count =
    (SELECT COUNT(*) FROM messages m WHERE m.sender_id = u.id) + (SELECT COUNT(*) FROM chat_group_messages g WHERE g.sender_id = u.id)
    WHERE u.msg_count = 0`);
}

module.exports = { pool, init };
