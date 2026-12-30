-- Already applied to the Neon project "code-rooms". Run only for a new database that has the original tables.
CREATE TABLE IF NOT EXISTS runner (room_id uuid PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, code text NOT NULL, version int NOT NULL DEFAULT 0, result jsonb, ran_by text, run_id int NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS hits (key text NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS hits_key_at_idx ON hits (key, at);
