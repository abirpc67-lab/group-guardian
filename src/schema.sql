-- GROUP GUARDIAN — SQLite schema (DEMO data only)
-- Tables: admins, members, warnings, moderation_logs, group_settings,
-- bot_sessions, message_history, welcome_settings, banned_members,
-- removed_members, media_logs, link_logs, spam_logs, bot_activity_logs, system_errors

CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  jid TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL DEFAULT 'bot_admin',
  level TEXT NOT NULL DEFAULT 'bot_admin',
  password_hash TEXT,
  password_salt TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  jid TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  is_group_admin INTEGER NOT NULL DEFAULT 0,
  is_bot_admin INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  is_banned INTEGER NOT NULL DEFAULT 0,
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT,
  warning_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS warnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_jid TEXT NOT NULL,
  member_name TEXT,
  reason TEXT NOT NULL,
  violation_type TEXT NOT NULL,
  warning_number INTEGER NOT NULL,
  level TEXT NOT NULL,
  issued_by TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  action_taken TEXT NOT NULL DEFAULT 'warn',
  manual_remove_pending INTEGER NOT NULL DEFAULT 0,
  auto_removed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS moderation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_jid TEXT,
  member_name TEXT,
  action TEXT NOT NULL,
  violation_type TEXT,
  reason TEXT,
  message_id TEXT,
  message_text TEXT,
  performed_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS group_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bot_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'disabled',
  connected_at TEXT,
  last_seen_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Baileys WhatsApp auth state (SQLite-backed, survives restarts on a
-- persistent disk — no auth files on disk, so Render restarts cannot wipe
-- the session by deleting files; the DB file is the single source of truth).
-- One row per item: key 'creds' = full auth creds JSON; keys
-- 'key:<type>:<id>' = one Signal key each. Values are JSON encoded with
-- Baileys' BufferJSON (Uint8Array/Buffer stored as base64) — the exact
-- format useMultiFileAuthState uses for its JSON files.
CREATE TABLE IF NOT EXISTS wa_auth_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS message_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_jid TEXT NOT NULL,
  message_id TEXT,
  message_text TEXT,
  message_type TEXT NOT NULL DEFAULT 'text',
  media_type TEXT,
  has_link INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS welcome_settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enabled INTEGER NOT NULL DEFAULT 1,
  message_template TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS banned_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_jid TEXT NOT NULL,
  member_name TEXT,
  reason TEXT,
  banned_by TEXT,
  banned_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS removed_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_jid TEXT NOT NULL,
  member_name TEXT,
  reason TEXT,
  removed_by TEXT,
  removal_type TEXT NOT NULL DEFAULT 'manual',
  removed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS media_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_jid TEXT,
  member_name TEXT,
  media_type TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS link_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_jid TEXT,
  member_name TEXT,
  url TEXT NOT NULL,
  link_type TEXT NOT NULL DEFAULT 'plain',
  action TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS spam_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_jid TEXT,
  member_name TEXT,
  spam_type TEXT NOT NULL,
  message_text TEXT,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bot_activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL DEFAULT 'info',
  component TEXT,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS system_errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  component TEXT,
  error_message TEXT NOT NULL,
  stack TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_warnings_member ON warnings(member_jid);
CREATE INDEX IF NOT EXISTS idx_warnings_status ON warnings(status);
CREATE INDEX IF NOT EXISTS idx_logs_member ON moderation_logs(member_jid);
CREATE INDEX IF NOT EXISTS idx_history_member ON message_history(member_jid, created_at);
CREATE INDEX IF NOT EXISTS idx_members_jid ON members(jid);
