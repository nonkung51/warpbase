-- warpbase Row-Level Security policy store.
-- This is what replaces Postgres' built-in RLS. The rls/ engine reads these
-- tables and rewrites every query against user tables to enforce them.

-- Which user tables have RLS enabled. A table absent here is treated as
-- RLS-disabled (open) so local dev is frictionless; production should enable it.
CREATE TABLE IF NOT EXISTS rls_tables (
  table_name   TEXT PRIMARY KEY,
  rls_enabled  INTEGER NOT NULL DEFAULT 1
);

-- Policies. `using_expr` gates which rows are visible/affected (SELECT/UPDATE/DELETE);
-- `check_expr` gates which rows may be written (INSERT/UPDATE). Expressions are a
-- restricted SQL subset and may reference auth.uid() and auth.role(), which the
-- rewriter binds from the request's JWT claims.
CREATE TABLE IF NOT EXISTS rls_policies (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  table_name  TEXT NOT NULL,
  name        TEXT NOT NULL,
  command     TEXT NOT NULL DEFAULT 'ALL'      -- ALL | SELECT | INSERT | UPDATE | DELETE
                CHECK (command IN ('ALL','SELECT','INSERT','UPDATE','DELETE')),
  roles       TEXT NOT NULL DEFAULT '["authenticated"]',  -- JSON array of role names
  using_expr  TEXT,
  check_expr  TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS rls_policies_table_idx ON rls_policies (table_name);
CREATE UNIQUE INDEX IF NOT EXISTS rls_policies_unique ON rls_policies (table_name, name);
