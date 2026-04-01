-- Optional bootstrap script for the playlist database.
-- Keep it minimal; the API also ensures schema on startup.

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS user_album_favorites (
  id BIGSERIAL PRIMARY KEY,
  owner_key TEXT NOT NULL,
  album_id TEXT NOT NULL,
  album_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(owner_key, album_id)
);
CREATE INDEX IF NOT EXISTS idx_uaf_owner ON user_album_favorites(owner_key);

CREATE TABLE IF NOT EXISTS user_artist_follows (
  id BIGSERIAL PRIMARY KEY,
  owner_key TEXT NOT NULL,
  artist_id TEXT NOT NULL,
  artist_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(owner_key, artist_id)
);
CREATE INDEX IF NOT EXISTS idx_uaf_artist_owner ON user_artist_follows(owner_key);

CREATE TABLE IF NOT EXISTS app_users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ NULL,
  last_failed_login_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);

CREATE TABLE IF NOT EXISTS user_navidrome_credentials (
  user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  enc_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS jam_sessions (
  id UUID PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL DEFAULT 'cloud',
  cloud_fingerprint TEXT NOT NULL,
  host_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  host_email TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_jam_sessions_code ON jam_sessions(code);
CREATE INDEX IF NOT EXISTS idx_jam_sessions_active ON jam_sessions(active);

CREATE TABLE IF NOT EXISTS jam_session_members (
  id BIGSERIAL PRIMARY KEY,
  session_id UUID NOT NULL REFERENCES jam_sessions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'listener',
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(session_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_jam_session_members_session ON jam_session_members(session_id);

CREATE TABLE IF NOT EXISTS jam_session_queues (
  session_id UUID PRIMARY KEY REFERENCES jam_sessions(id) ON DELETE CASCADE,
  queue_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  current_song_id TEXT NULL,
  position_ms INTEGER NOT NULL DEFAULT 0,
  is_playing BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by_user_id UUID NULL REFERENCES app_users(id) ON DELETE SET NULL,
  updated_by_email TEXT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
