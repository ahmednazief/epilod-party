-- Real-time PresenceDO & RoomDO live analytics support

ALTER TABLE installs ADD COLUMN is_online INTEGER NOT NULL DEFAULT 0;
ALTER TABLE installs ADD COLUMN online_since_ms INTEGER;
CREATE INDEX IF NOT EXISTS idx_installs_online ON installs(is_online, last_heartbeat_ms);

CREATE TABLE IF NOT EXISTS live_rooms (
  room_hash TEXT PRIMARY KEY,
  participant_count INTEGER NOT NULL DEFAULT 0,
  voice_count INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL
);
