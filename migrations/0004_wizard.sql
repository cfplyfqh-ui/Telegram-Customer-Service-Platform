CREATE TABLE platform_wizard (
  tg_user_id INTEGER PRIMARY KEY,
  flow TEXT NOT NULL,
  step TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
