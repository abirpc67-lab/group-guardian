// GROUP GUARDIAN — 3-warning system (DEMO data only)
// Exactly 1/3 → 2/3 → 3/3. Stored in SQLite, survives bot/server restarts.
// 3rd-warning removal is AUTO by default (user order 2026-11-27 ~21:37):
// the BOT itself removes the member on warning 3/3.
// Auto-removal can be turned OFF in the dashboard (auto_remove_on_3rd_warning),
// which falls back to manual admin removal (manual_remove_pending).
const db = require('./db');
const { config } = require('./config');
const baileysClient = require('./baileysClient');
const logger = require('./logger');

const MAX_WARNINGS = 3;

function issueWarning(memberJid, memberName, reason, violationType, issuedBy) {
  const d = db.getDb();
  // Ensure the member row exists (warnings can arrive for members the engine
  // has not seen yet). INSERT OR IGNORE never touches an existing row.
  d.prepare(
    'INSERT OR IGNORE INTO members (jid, name, is_group_admin, is_bot_admin, is_active) VALUES (?, ?, 0, 0, 1)'
  ).run(memberJid, memberName || null);
  const count = db.getActiveWarningCount(memberJid) + 1;
  const level = `${count}/${MAX_WARNINGS}`;
  const settings = db.getSettings();
  const autoRemove = settings.auto_remove_on_3rd_warning === 'true';
  let actionTaken = 'warn';
  let manualRemovePending = 0;
  let autoRemoved = 0;
  let removed = false;

  if (count >= MAX_WARNINGS) {
    if (autoRemove) {
      // Bot removes the member itself.
      actionTaken = 'auto_remove';
      autoRemoved = 1;
      removed = true;
      d.prepare(
        'INSERT INTO removed_members (member_jid, member_name, reason, removed_by, removal_type) VALUES (?, ?, ?, ?, ?)'
      ).run(memberJid, memberName || null, reason, issuedBy || 'GROUP GUARDIAN', 'auto');
      d.prepare("UPDATE members SET is_active = 0, updated_at = datetime('now') WHERE jid = ?").run(memberJid);
      // Baileys group-participant removal path. In DEMO mode (WhatsApp
      // disabled) this returns a simulated { removed: true } without
      // connecting; in live mode it calls groupParticipantsUpdate 'remove'.
      // Fire-and-forget: the DB already records the removal as done.
      baileysClient.removeGroupParticipant(config.GROUP_JID, memberJid).catch((e) => {
        logger.logError('warnings', new Error('Group removal call failed for ' + memberJid + ': ' + e.message));
      });
    } else {
      // Manual fallback — flag for an admin to decide, do NOT remove.
      actionTaken = 'manual_remove_pending';
      manualRemovePending = 1;
    }
  }

  const r = d.prepare(
    'INSERT INTO warnings (member_jid, member_name, reason, violation_type, warning_number, level, issued_by, status, action_taken, manual_remove_pending, auto_removed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(memberJid, memberName || null, reason, violationType || 'general', count, level,
    issuedBy || 'GROUP GUARDIAN', 'active', actionTaken, manualRemovePending, autoRemoved);

  d.prepare("UPDATE members SET warning_count = ?, updated_at = datetime('now') WHERE jid = ?").run(count, memberJid);

  db.logModeration({
    memberJid, memberName, action: actionTaken, violationType: violationType || 'general',
    reason: `Warning ${level}: ${reason}`, performedBy: issuedBy || 'GROUP GUARDIAN',
  });
  logger.info('warnings', `Warning ${level} issued to ${memberName || memberJid} (${violationType}) — action: ${actionTaken}`);
  return {
    id: r.lastInsertRowid, memberJid, memberName, count, level,
    actionTaken, manualRemovePending: !!manualRemovePending, autoRemoved: !!autoRemoved,
    removed,
  };
}

function resetWarnings(memberJid, resetBy) {
  const d = db.getDb();
  const r = d.prepare(
    "UPDATE warnings SET status = 'reset', resolved_at = datetime('now') WHERE member_jid = ? AND status = 'active'"
  ).run(memberJid);
  d.prepare("UPDATE members SET warning_count = 0, updated_at = datetime('now') WHERE jid = ?").run(memberJid);
  db.logModeration({
    memberJid, action: 'reset_warnings', reason: `Warnings reset by ${resetBy || 'admin'}`,
    performedBy: resetBy || 'admin',
  });
  return { memberJid, resetCount: r.changes, activeCount: 0 };
}

function removeWarning(warningId, removedBy) {
  const d = db.getDb();
  const row = d.prepare('SELECT * FROM warnings WHERE id = ?').get(warningId);
  if (!row) return { removed: false, reason: 'warning not found' };
  d.prepare("UPDATE warnings SET status = 'removed', resolved_at = datetime('now') WHERE id = ?").run(warningId);
  const remaining = db.getActiveWarningCount(row.member_jid);
  d.prepare("UPDATE members SET warning_count = ?, updated_at = datetime('now') WHERE jid = ?").run(remaining, row.member_jid);
  db.logModeration({
    memberJid: row.member_jid, memberName: row.member_name, action: 'remove_warning',
    reason: `Warning #${warningId} manually removed by ${removedBy || 'admin'}`, performedBy: removedBy || 'admin',
  });
  return { removed: true, warningId, memberJid: row.member_jid, activeCount: remaining };
}

function getWarningCount(memberJid) { return db.getActiveWarningCount(memberJid); }
function getHistory(memberJid) { return db.getWarningHistory(memberJid); }

module.exports = { issueWarning, resetWarnings, removeWarning, getWarningCount, getHistory, MAX_WARNINGS };
