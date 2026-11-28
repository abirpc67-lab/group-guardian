// GROUP GUARDIAN — admin auth helpers (DEMO data only)
// Passwords are hashed with node:crypto (scrypt). Never store plain passwords.
// Group admins and bot admins are SEPARATE levels — do not confuse them.
const crypto = require('node:crypto');
const db = require('./db');

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, s, 64).toString('hex');
  return { salt: s, hash };
}

function createAdmin(name, jid, role, password) {
  const { salt, hash } = hashPassword(password || crypto.randomBytes(12).toString('hex'));
  const d = db.getDb();
  d.prepare(
    "INSERT INTO admins (name, jid, role, level, password_hash, password_salt) VALUES (?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(jid) DO UPDATE SET name = excluded.name, role = excluded.role, level = excluded.level, " +
    "password_hash = excluded.password_hash, password_salt = excluded.password_salt, updated_at = datetime('now')"
  ).run(name, jid, role || 'bot_admin', role || 'bot_admin', hash, salt);
  return d.prepare('SELECT id, name, jid, role, level, created_at FROM admins WHERE jid = ?').get(jid);
}

function verifyAdmin(jid, password) {
  const row = db.getDb().prepare('SELECT * FROM admins WHERE jid = ?').get(jid);
  if (!row || !row.password_hash || !row.password_salt) return false;
  const { hash } = hashPassword(password, row.password_salt);
  try {
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(row.password_hash, 'hex'));
  } catch (_) { return false; }
}

function listAdmins() {
  return db.getDb().prepare('SELECT id, name, jid, role, level, created_at FROM admins ORDER BY id').all();
}

// Authorize a group admin command (e.g. /warn, /reset, /kick).
// Returns { allowed: boolean, reason: string }.
// Regular members MUST be rejected — this is tested in scenario 18.
function authorizeAdminCommand(senderJid, command) {
  const member = db.getMember(senderJid);
  const isGroupAdmin = !!(member && member.is_group_admin);
  const isBotAdmin = db.isBotAdmin(senderJid);
  if (isGroupAdmin || isBotAdmin) {
    return { allowed: true, reason: 'authorized admin', command };
  }
  return { allowed: false, reason: 'sender is not a group admin or bot admin', command };
}

function generateWelcomeMessage(memberName, groupName) {
  // Merged templates (src/messageTemplates.js) own the welcome text now;
  // the Dashboard edits it under 💬 Message Templates → welcome.
  try {
    const { renderTemplate } = require('./messageTemplates');
    const text = renderTemplate('welcome', { member_name: memberName, group_name: groupName || 'Online Earning BD' });
    if (text) return text;
    return null; // welcome template disabled — do not send anything
  } catch (e) {
    // Fallback to the legacy welcome_settings / config path if the
    // templates module cannot load (e.g. DB not ready yet).
    const row = db.getDb().prepare('SELECT * FROM welcome_settings ORDER BY id DESC LIMIT 1').get();
    const template = (row && row.message_template) || require('./config').config.WELCOME_TEMPLATE;
    const enabled = row ? row.enabled === 1 : true;
    if (!enabled) return null;
    return template.replace('{name}', memberName).replace('{group}', groupName || 'Online Earning BD (DEMO)');
  }
}

module.exports = { hashPassword, createAdmin, verifyAdmin, listAdmins, authorizeAdminCommand, generateWelcomeMessage };
