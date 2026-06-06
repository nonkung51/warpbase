-- Example app schema: a todos table with owner-based RLS, mirroring how you'd
-- set this up in Supabase.

CREATE TABLE IF NOT EXISTS todos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  done       INTEGER NOT NULL DEFAULT 0,
  user_id    TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

INSERT OR REPLACE INTO rls_tables (table_name, rls_enabled) VALUES ('todos', 1);

INSERT OR REPLACE INTO rls_policies (table_name, name, command, roles, using_expr, check_expr)
VALUES ('todos', 'owner_all', 'ALL', '["authenticated"]', 'user_id = auth.uid()', 'user_id = auth.uid()');
