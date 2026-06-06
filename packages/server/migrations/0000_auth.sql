-- warpbase auth schema (GoTrue-compatible).

CREATE TABLE IF NOT EXISTS auth_users (
  id                   TEXT PRIMARY KEY,
  aud                  TEXT NOT NULL DEFAULT 'authenticated',
  role                 TEXT NOT NULL DEFAULT 'authenticated',
  email                TEXT UNIQUE,
  encrypted_password   TEXT,
  email_confirmed_at   TEXT,
  last_sign_in_at      TEXT,
  raw_app_meta_data    TEXT NOT NULL DEFAULT '{}',
  raw_user_meta_data   TEXT NOT NULL DEFAULT '{}',
  is_anonymous         INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS auth_users_email_idx ON auth_users (email);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES auth_users (id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  not_after   TEXT
);

CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx ON auth_sessions (user_id);

CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  token       TEXT NOT NULL UNIQUE,
  user_id     TEXT NOT NULL REFERENCES auth_users (id) ON DELETE CASCADE,
  session_id  TEXT REFERENCES auth_sessions (id) ON DELETE CASCADE,
  parent      TEXT,
  revoked     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS auth_refresh_tokens_token_idx ON auth_refresh_tokens (token);
CREATE INDEX IF NOT EXISTS auth_refresh_tokens_session_idx ON auth_refresh_tokens (session_id);
