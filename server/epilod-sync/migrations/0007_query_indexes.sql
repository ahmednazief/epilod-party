-- Additional indexes to eliminate full-table scans on D1 analytics/moderation queries.
CREATE INDEX IF NOT EXISTS idx_installs_lower_username
  ON installs(LOWER(username))
  WHERE watcher_id != '';

CREATE INDEX IF NOT EXISTS idx_installs_online_last_seen
  ON installs(is_online DESC, last_seen_ms DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_target_ts
  ON admin_audit_log(target, ts_ms DESC);
