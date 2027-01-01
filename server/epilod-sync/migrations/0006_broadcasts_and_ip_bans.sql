ALTER TABLE installs ADD COLUMN last_ip_hash TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS ip_bans (
  ip_hash TEXT PRIMARY KEY,
  reason TEXT NOT NULL DEFAULT '',
  source_watcher_id TEXT NOT NULL DEFAULT '',
  source_username TEXT NOT NULL DEFAULT '',
  expires_at_ms INTEGER,
  created_by TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ip_bans_expires ON ip_bans(expires_at_ms);

CREATE TABLE IF NOT EXISTS global_broadcasts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  active INTEGER NOT NULL DEFAULT 1,
  expires_at_ms INTEGER,
  delivered_live INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_global_broadcasts_active ON global_broadcasts(active, created_at_ms DESC);
