ALTER TABLE installs ADD COLUMN watcher_id TEXT NOT NULL DEFAULT '';
ALTER TABLE installs ADD COLUMN username TEXT NOT NULL DEFAULT '';
ALTER TABLE installs ADD COLUMN handle TEXT NOT NULL DEFAULT '';
ALTER TABLE installs ADD COLUMN avatar_id TEXT NOT NULL DEFAULT '';
ALTER TABLE installs ADD COLUMN availability TEXT NOT NULL DEFAULT 'offline';
ALTER TABLE installs ADD COLUMN media_label TEXT NOT NULL DEFAULT '';
ALTER TABLE installs ADD COLUMN custom_status TEXT NOT NULL DEFAULT '';
ALTER TABLE installs ADD COLUMN friends_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE installs ADD COLUMN in_voice_now INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_installs_watcher_id ON installs(watcher_id);
CREATE INDEX IF NOT EXISTS idx_installs_last_seen ON installs(last_seen_ms DESC);
