CREATE TABLE IF NOT EXISTS watcher_controls (
  watcher_id TEXT PRIMARY KEY,
  badge_tier TEXT NOT NULL DEFAULT 'none',
  badge_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  ban_reason TEXT NOT NULL DEFAULT '',
  ban_expires_at_ms INTEGER,
  voice_muted INTEGER NOT NULL DEFAULT 0,
  chat_muted INTEGER NOT NULL DEFAULT 0,
  admin_note TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_watcher_controls_status ON watcher_controls(status);
CREATE INDEX IF NOT EXISTS idx_watcher_controls_badge ON watcher_controls(badge_tier);
