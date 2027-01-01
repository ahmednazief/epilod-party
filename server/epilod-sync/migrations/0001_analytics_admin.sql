-- Epilod Party Admin Analytics & Access Schema

CREATE TABLE IF NOT EXISTS installs (
  install_id TEXT PRIMARY KEY,
  first_seen_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  last_heartbeat_ms INTEGER NOT NULL,
  app_version TEXT NOT NULL,
  os_label TEXT NOT NULL,
  country TEXT NOT NULL,
  last_activity TEXT NOT NULL DEFAULT 'idle',
  last_room_size INTEGER NOT NULL DEFAULT 0,
  used_voice INTEGER NOT NULL DEFAULT 0,
  used_subtitles INTEGER NOT NULL DEFAULT 0,
  total_seconds INTEGER NOT NULL DEFAULT 0,
  watch_party_seconds INTEGER NOT NULL DEFAULT 0,
  solo_seconds INTEGER NOT NULL DEFAULT 0,
  idle_seconds INTEGER NOT NULL DEFAULT 0,
  session_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_installs_last_hb ON installs(last_heartbeat_ms);
CREATE INDEX IF NOT EXISTS idx_installs_first_seen ON installs(first_seen_ms);
CREATE INDEX IF NOT EXISTS idx_installs_version ON installs(app_version);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  install_id TEXT NOT NULL,
  started_at_ms INTEGER NOT NULL,
  last_heartbeat_ms INTEGER NOT NULL,
  ended_at_ms INTEGER,
  app_version TEXT NOT NULL,
  os_label TEXT NOT NULL,
  country TEXT NOT NULL,
  total_seconds INTEGER NOT NULL DEFAULT 0,
  watch_party_seconds INTEGER NOT NULL DEFAULT 0,
  solo_seconds INTEGER NOT NULL DEFAULT 0,
  idle_seconds INTEGER NOT NULL DEFAULT 0,
  max_room_size INTEGER NOT NULL DEFAULT 0,
  used_voice INTEGER NOT NULL DEFAULT 0,
  used_subtitles INTEGER NOT NULL DEFAULT 0,
  day_utc TEXT NOT NULL,
  hour_utc INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_day ON sessions(day_utc);
CREATE INDEX IF NOT EXISTS idx_sessions_install ON sessions(install_id, started_at_ms);
CREATE INDEX IF NOT EXISTS idx_sessions_hb ON sessions(last_heartbeat_ms);

CREATE TABLE IF NOT EXISTS daily_install_activity (
  day_utc TEXT NOT NULL,
  install_id TEXT NOT NULL,
  is_new INTEGER NOT NULL DEFAULT 0,
  total_seconds INTEGER NOT NULL DEFAULT 0,
  watch_party_seconds INTEGER NOT NULL DEFAULT 0,
  solo_seconds INTEGER NOT NULL DEFAULT 0,
  idle_seconds INTEGER NOT NULL DEFAULT 0,
  used_voice INTEGER NOT NULL DEFAULT 0,
  used_subtitles INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day_utc, install_id)
);
CREATE INDEX IF NOT EXISTS idx_daily_install ON daily_install_activity(install_id, day_utc);

CREATE TABLE IF NOT EXISTS hourly_activity (
  day_utc TEXT NOT NULL,
  hour_utc INTEGER NOT NULL,
  weekday_utc INTEGER NOT NULL,
  heartbeats INTEGER NOT NULL DEFAULT 0,
  watch_party_beats INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day_utc, hour_utc)
);

CREATE TABLE IF NOT EXISTS github_cache (
  cache_key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  fetched_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_users (
  email TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('owner', 'admin')),
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL,
  created_by TEXT,
  last_login_ms INTEGER
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  user_agent TEXT,
  ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_email ON admin_sessions(email);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_exp ON admin_sessions(expires_at_ms);

CREATE TABLE IF NOT EXISTS admin_login_attempts (
  key TEXT PRIMARY KEY,
  fail_count INTEGER NOT NULL DEFAULT 0,
  locked_until_ms INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_ms INTEGER NOT NULL,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  ip_hash TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_ts ON admin_audit_log(ts_ms DESC);
