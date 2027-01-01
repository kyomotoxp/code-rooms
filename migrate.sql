-- Full schema for a new database. Safe to run again on an existing one.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS app_settings (id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  room_lifespan_minutes int NOT NULL DEFAULT 240 CHECK (room_lifespan_minutes > 0));
INSERT INTO app_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS admin_credentials (
  username text PRIMARY KEY CHECK (username = 'kyo'),
  password_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS rooms (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40), is_private boolean NOT NULL DEFAULT false,
  passcode_hash text, pinned_slot smallint CHECK (pinned_slot BETWEEN 1 AND 4),
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS rooms_expires_at_idx ON rooms (expires_at);

CREATE TABLE IF NOT EXISTS admin_visitors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  session_hash text NOT NULL, username text NOT NULL CHECK (username = 'kyo'),
  entered_at timestamptz NOT NULL DEFAULT now(), seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, session_hash));
CREATE INDEX IF NOT EXISTS admin_visitors_seen_idx ON admin_visitors (room_id, seen_at);

CREATE TABLE IF NOT EXISTS members (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, session_hash text NOT NULL,
  nickname text NOT NULL CHECK (char_length(nickname) BETWEEN 1 AND 24),
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('leader','user')),
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 4), can_save boolean NOT NULL DEFAULT true,
  content text NOT NULL DEFAULT '' CHECK (char_length(content) <= 50000),
  joined_at timestamptz NOT NULL DEFAULT now(), saved_at timestamptz,
  UNIQUE (room_id, slot), UNIQUE (room_id, session_hash));
ALTER TABLE members ADD COLUMN IF NOT EXISTS seen_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE rooms ADD COLUMN IF NOT EXISTS chaos_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS chaos_level text NOT NULL DEFAULT 'mild'
  CHECK (chaos_level IN ('mild','wild'));
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS chaos_theme text NOT NULL DEFAULT 'neon';
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS chaos_options text[] NOT NULL DEFAULT ARRAY[]::text[];
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS chaos_next_at timestamptz;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS chaos_event_at timestamptz;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS chaos_activation int NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS chaos_votes (
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  theme text NOT NULL,
  PRIMARY KEY (room_id, member_id));

CREATE TABLE IF NOT EXISTS bans (room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  session_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (room_id, session_hash));

CREATE TABLE IF NOT EXISTS runner (room_id uuid PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  code text NOT NULL, version int NOT NULL DEFAULT 0, result jsonb, ran_by text, run_id int NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS hits (key text NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS hits_key_at_idx ON hits (key, at);
