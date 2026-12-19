CREATE TABLE IF NOT EXISTS beta_issues (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'auto_error',
  category TEXT NOT NULL DEFAULT 'functional',
  severity TEXT NOT NULL DEFAULT 'error',
  status TEXT NOT NULL DEFAULT 'open',
  fingerprint TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  first_seen_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  app_version TEXT NOT NULL DEFAULT '',
  os_label TEXT NOT NULL DEFAULT '',
  watcher_id TEXT NOT NULL DEFAULT '',
  handle TEXT NOT NULL DEFAULT '',
  r2_screenshot_key TEXT NOT NULL DEFAULT '',
  context_json TEXT NOT NULL DEFAULT '{}',
  breadcrumbs_json TEXT NOT NULL DEFAULT '[]',
  stack_trace TEXT NOT NULL DEFAULT '',
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_beta_issues_status_seen ON beta_issues(status, last_seen_ms DESC);
CREATE INDEX IF NOT EXISTS idx_beta_issues_fingerprint ON beta_issues(fingerprint, status);
CREATE INDEX IF NOT EXISTS idx_beta_issues_category ON beta_issues(category, status);

CREATE TABLE IF NOT EXISTS cf_usage_hourly (
  day_utc TEXT NOT NULL,
  hour_utc INTEGER NOT NULL,
  category TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (day_utc, hour_utc, category)
);

CREATE INDEX IF NOT EXISTS idx_cf_usage_day ON cf_usage_hourly(day_utc);
