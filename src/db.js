// GROUP GUARDIAN — SQLite layer (DEMO data only)
// Tries better-sqlite3 first; falls back to Node 24 built-in node:sqlite.
// Both expose a synchronous prepare().run/.get/.all API, so one wrapper fits both.
const fs = require('fs');
const path = require('path');
const { config } = require('./config');

let DatabaseImpl = null;
let engineName = null;
try {
  DatabaseImpl = require('better-sqlite3');
  engineName = 'better-sqlite3';
} catch (e) {
  try {
    const nodeSqlite = require('node:sqlite');
    DatabaseImpl = nodeSqlite.DatabaseSync;
    engineName = 'node:sqlite';
  } catch (e2) {
    throw new Error('No SQLite engine available: better-sqlite3 and node:sqlite both failed. ' + e.message);
  }
}

let db = null;
let dbPath = null;

function openDatabase(dbFilePath) {
  const target = dbFilePath || config.DB_PATH;
  if (db && dbPath === target) return db;
  if (db) { try { db.close(); } catch (_) {} db = null; }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  db = new DatabaseImpl(target);
  dbPath = target;
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);
  // Seed default settings (idempotent)
  const defaults = config.DEFAULT_SETTINGS;
  const insert = db.prepare("INSERT OR IGNORE INTO group_settings (key, value) VALUES (?, ?)");
  for (const [k, v] of Object.entries(defaults)) insert.run(k, v);
  const welcome = db.prepare('SELECT COUNT(*) AS c FROM welcome_settings').get();
  if (!welcome || welcome.c === 0) {
    db.prepare('INSERT INTO welcome_settings (enabled, message_template) VALUES (1, ?)').run(config.WELCOME_TEMPLATE);
  }
  return db;
}

function getDb() {
  if (!db) return openDatabase();
  return db;
}

function closeDatabase() {
  if (db) { try { db.close(); } catch (_) {} db = null; dbPath = null; }
}

function getEngineName() { return engineName; }
function getDbPath() { return dbPath || config.DB_PATH; }

// ---- settings ----
function getSettings() {
  const rows = getDb().prepare('SELECT key, value FROM group_settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}
function getSetting(key, fallback) {
  const row = getDb().prepare('SELECT value FROM group_settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}
function setSetting(key, value) {
  getDb().prepare(
    "INSERT INTO group_settings (key, value, updated_at) VALUES (?, ?, datetime('now')) " +
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')"
  ).run(key, String(value));
  return { key, value: String(value) };
}
function setSettings(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = setSetting(k, v);
  return out;
}
function deleteSetting(key) {
  getDb().prepare('DELETE FROM group_settings WHERE key = ?').run(key);
  return { key, deleted: true };
}

// ---- members ----
function upsertMember(jid, name, opts = {}) {
  const d = getDb();
  d.prepare(
    "INSERT INTO members (jid, name, is_group_admin, is_bot_admin, is_active) VALUES (?, ?, ?, ?, 1) " +
    "ON CONFLICT(jid) DO UPDATE SET name = excluded.name, is_group_admin = excluded.is_group_admin, " +
    "is_bot_admin = excluded.is_bot_admin, updated_at = datetime('now')"
  ).run(jid, name, opts.isGroupAdmin ? 1 : 0, opts.isBotAdmin ? 1 : 0);
  return getMember(jid);
}
function getMember(jid) {
  return getDb().prepare('SELECT * FROM members WHERE jid = ?').get(jid) || null;
}
function listMembers() {
  return getDb().prepare('SELECT * FROM members ORDER BY id').all();
}
function isGroupAdmin(jid) {
  const m = getMember(jid);
  return !!(m && m.is_group_admin);
}
function isBotAdmin(jid) {
  const m = getMember(jid);
  if (m && m.is_bot_admin) return true;
  const a = getDb().prepare('SELECT * FROM admins WHERE jid = ?').get(jid);
  return !!a;
}

// ---- warnings ----
function listWarnings() {
  return getDb().prepare('SELECT * FROM warnings ORDER BY id DESC').all();
}
function getActiveWarningCount(jid) {
  const row = getDb().prepare("SELECT COUNT(*) AS c FROM warnings WHERE member_jid = ? AND status = 'active'").get(jid);
  return row ? row.c : 0;
}
function getWarningHistory(jid) {
  return getDb().prepare('SELECT * FROM warnings WHERE member_jid = ? ORDER BY id').all(jid);
}

// ---- logs ----
function listLogs(limit = 100) {
  return getDb().prepare('SELECT * FROM moderation_logs ORDER BY id DESC LIMIT ?').all(limit);
}
function logModeration(entry) {
  const d = getDb();
  const r = d.prepare(
    'INSERT INTO moderation_logs (member_jid, member_name, action, violation_type, reason, message_id, message_text, performed_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(entry.memberJid || null, entry.memberName || null, entry.action, entry.violationType || null,
    entry.reason || null, entry.messageId || null, entry.messageText || null, entry.performedBy || 'GROUP GUARDIAN');
  return r.lastInsertRowid;
}
function listTable(table, limit = 100) {
  const allowed = ['admins','members','warnings','moderation_logs','group_settings','bot_sessions','message_history','welcome_settings','banned_members','removed_members','media_logs','link_logs','spam_logs','bot_activity_logs','system_errors'];
  if (!allowed.includes(table)) throw new Error('Unknown table: ' + table);
  return getDb().prepare(`SELECT * FROM ${table} ORDER BY id DESC LIMIT ?`).all(limit);
}

module.exports = {
  openDatabase, getDb, closeDatabase, getEngineName, getDbPath,
  getSettings, getSetting, setSetting, setSettings, deleteSetting,
  upsertMember, getMember, listMembers, isGroupAdmin, isBotAdmin,
  listWarnings, getActiveWarningCount, getWarningHistory,
  listLogs, logModeration, listTable,
};
