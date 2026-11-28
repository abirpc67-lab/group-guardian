// GROUP GUARDIAN — logger (DEMO data only)
const db = require('./db');

function logActivity(level, component, message) {
  try {
    db.getDb().prepare(
      'INSERT INTO bot_activity_logs (level, component, message) VALUES (?, ?, ?)'
    ).run(level, component || null, message);
  } catch (_) { /* logging must never crash the bot */ }
  const stamp = new Date().toISOString();
  console.log(`[${stamp}] [${level.toUpperCase()}] [${component || 'app'}] ${message}`);
}

function logError(component, err) {
  const message = err && err.message ? err.message : String(err);
  const stack = err && err.stack ? err.stack : null;
  try {
    db.getDb().prepare(
      'INSERT INTO system_errors (component, error_message, stack) VALUES (?, ?, ?)'
    ).run(component || null, message, stack);
  } catch (_) {}
  console.error(`[ERROR] [${component || 'app'}] ${message}`);
}

module.exports = {
  info: (c, m) => logActivity('info', c, m),
  warn: (c, m) => logActivity('warn', c, m),
  error: (c, m) => logActivity('error', c, m),
  logActivity,
  logError,
};
