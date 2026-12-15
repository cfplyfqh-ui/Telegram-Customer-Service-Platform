CREATE TABLE platform_user (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_user_id INTEGER NOT NULL UNIQUE,
  tg_username TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX idx_platform_user_tg_user_id ON platform_user (tg_user_id);

CREATE TABLE service_system (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_tg_user_id INTEGER NOT NULL,
  bot_token TEXT NOT NULL,
  bot_username TEXT NOT NULL,
  group_id INTEGER NOT NULL,
  rate_limit_seconds INTEGER NOT NULL DEFAULT 5,
  verify_enabled INTEGER NOT NULL DEFAULT 1,
  webhook_url TEXT,
  owner_alert_at INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE UNIQUE INDEX idx_service_system_bot_username ON service_system (bot_username);
CREATE INDEX idx_service_system_owner ON service_system (owner_tg_user_id);
CREATE INDEX idx_service_system_group ON service_system (group_id);

CREATE TABLE service_customer (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  system_id INTEGER NOT NULL,
  tg_user_id INTEGER NOT NULL,
  tg_username TEXT,
  first_name TEXT,
  last_name TEXT,
  nickname TEXT,
  is_premium INTEGER,
  verified INTEGER NOT NULL DEFAULT 0,
  verify_answer INTEGER,
  last_message_time INTEGER NOT NULL DEFAULT 0,
  message_thread_id INTEGER NOT NULL DEFAULT 0,
  last_broadcast TEXT NOT NULL DEFAULT '-',
  last_chat_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT
);
CREATE UNIQUE INDEX idx_customer_system_user ON service_customer (system_id, tg_user_id);
CREATE INDEX idx_customer_thread ON service_customer (system_id, message_thread_id);
CREATE INDEX idx_customer_system_id_id ON service_customer (system_id, id);

CREATE TABLE media_group_message (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  system_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  media_group_id TEXT NOT NULL,
  is_header INTEGER NOT NULL DEFAULT 0,
  caption_html TEXT
);
CREATE INDEX idx_media_group ON media_group_message (system_id, media_group_id, chat_id);

CREATE TABLE media_group_job (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  system_id INTEGER NOT NULL,
  media_group_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  from_chat_id INTEGER NOT NULL,
  target_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE UNIQUE INDEX idx_media_job ON media_group_job (system_id, media_group_id, direction, from_chat_id);

CREATE TABLE forum_status (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  system_id INTEGER NOT NULL,
  chat_id INTEGER,
  message_thread_id INTEGER NOT NULL,
  status TEXT NOT NULL
);
CREATE INDEX idx_forum_status_thread ON forum_status (system_id, message_thread_id);

CREATE TABLE message_map (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  system_id INTEGER NOT NULL,
  user_chat_message_id INTEGER NOT NULL,
  group_chat_message_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL
);
CREATE INDEX idx_message_map_user_msg ON message_map (system_id, user_chat_message_id);
CREATE INDEX idx_message_map_group_msg ON message_map (system_id, group_chat_message_id);
CREATE INDEX idx_message_map_user ON message_map (system_id, user_id);

CREATE TABLE forum_chat_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  system_id INTEGER NOT NULL,
  message_thread_id INTEGER NOT NULL,
  direction TEXT,
  from_user_id INTEGER,
  from_username TEXT,
  message_id INTEGER,
  message_text TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX idx_forum_chat_log_thread ON forum_chat_log (system_id, message_thread_id);

CREATE TABLE broadcast_job (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  system_id INTEGER NOT NULL,
  bot_username TEXT NOT NULL,
  from_chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  message_thread_id INTEGER NOT NULL DEFAULT 0,
  cursor_id INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  total_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE broadcast_delivery (
  job_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  PRIMARY KEY (job_id, user_id)
);
