// GROUP GUARDIAN — Express server + REST API + dashboard (DEMO data only)
// WhatsApp connection is DISABLED by default (see src/baileysClient.js).
// Baileys is never required here — the server runs even if Baileys is absent.
const express = require('express');
const path = require('path');
const { config, isWhatsAppEnabled } = require('./config');
const db = require('./db');
const logger = require('./logger');
const warnings = require('./warnings');
const baileysClient = require('./baileysClient');
const { seedDemo } = require('./seedData');

function createApp(dbPath) {
  db.openDatabase(dbPath);
  // Seed DEMO data only if the DB is empty (idempotent).
  try {
    const count = db.getDb().prepare('SELECT COUNT(*) AS c FROM members').get().c;
    if (count === 0) seedDemo();
  } catch (e) { logger.logError('server', e); }

  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const ok = (res, data) => res.json({ success: true, demo: true, data });
  const fail = (res, code, message) => res.status(code).json({ success: false, demo: true, error: message });

  app.get('/api/health', (req, res) => ok(res, {
    status: 'ok', service: 'GROUP GUARDIAN', whatsappEnabled: isWhatsAppEnabled(),
    sqliteEngine: db.getEngineName(), dbPath: db.getDbPath(), time: new Date().toISOString(),
  }));

  app.get('/api/status', (req, res) => {
    const members = db.listMembers();
    const warns = db.listWarnings();
    ok(res, {
      botName: 'GROUP GUARDIAN', groupName: config.GROUP_NAME,
      whatsapp: baileysClient.getStatus(),
      whatsappEnabled: isWhatsAppEnabled(),
      hostingPrimary: config.HOSTING_PRIMARY, hostingBackup: config.HOSTING_BACKUP,
      groupCallsControllable: false,
      totalMembers: members.length,
      activeMembers: members.filter((m) => m.is_active).length,
      totalWarnings: warns.filter((w) => w.status === 'active').length,
      totalLogs: db.getDb().prepare('SELECT COUNT(*) AS c FROM moderation_logs').get().c,
      sqliteEngine: db.getEngineName(),
    });
  });

  app.get('/api/members', (req, res) => ok(res, db.listMembers()));
  app.get('/api/warnings', (req, res) => ok(res, db.listWarnings()));
  app.get('/api/logs', (req, res) => {
    const type = req.query.type;
    if (type === 'media') return ok(res, db.listTable('media_logs', 100));
    if (type === 'link') return ok(res, db.listTable('link_logs', 100));
    if (type === 'spam') return ok(res, db.listTable('spam_logs', 100));
    if (type === 'activity') return ok(res, db.listTable('bot_activity_logs', 100));
    if (type === 'errors') return ok(res, db.listTable('system_errors', 100));
    return ok(res, db.listLogs(100));
  });
  app.get('/api/settings', (req, res) => ok(res, db.getSettings()));
  app.post('/api/settings', (req, res) => {
    const body = req.body || {};
    // Accept { key, value } or a { key: value } map.
    if (body.key) return ok(res, db.setSetting(body.key, body.value));
    if (typeof body === 'object' && Object.keys(body).length) return ok(res, db.setSettings(body));
    return fail(res, 400, 'Provide { key, value } or a settings map');
  });
  app.get('/api/stats', (req, res) => {
    const d = db.getDb();
    const q = (sql) => d.prepare(sql).get().c;
    ok(res, {
      totalMembers: q('SELECT COUNT(*) AS c FROM members'),
      activeMembers: q('SELECT COUNT(*) AS c FROM members WHERE is_active = 1'),
      totalWarnings: q("SELECT COUNT(*) AS c FROM warnings WHERE status = 'active'"),
      totalLogs: q('SELECT COUNT(*) AS c FROM moderation_logs'),
      bannedMembers: q('SELECT COUNT(*) AS c FROM banned_members'),
      removedMembers: q('SELECT COUNT(*) AS c FROM removed_members'),
      spamDetections: q('SELECT COUNT(*) AS c FROM spam_logs'),
      linkDetections: q('SELECT COUNT(*) AS c FROM link_logs'),
      mediaDetections: q('SELECT COUNT(*) AS c FROM media_logs'),
      systemErrors: q('SELECT COUNT(*) AS c FROM system_errors'),
    });
  });
  app.get('/api/admins', (req, res) => {
    const { listAdmins } = require('./admin');
    ok(res, listAdmins());
  });
  app.get('/api/banned', (req, res) => ok(res, db.listTable('banned_members', 100)));
  app.get('/api/removed', (req, res) => ok(res, db.listTable('removed_members', 100)));
  app.get('/api/welcome', (req, res) => ok(res, db.listTable('welcome_settings', 5)));

  app.post('/api/warnings/reset', (req, res) => {
    const { memberJid, resetBy } = req.body || {};
    if (!memberJid) return fail(res, 400, 'memberJid is required');
    ok(res, warnings.resetWarnings(memberJid, resetBy || 'dashboard_admin'));
  });
  app.post('/api/warnings/:id/remove', (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return fail(res, 400, 'valid warning id is required');
    const result = warnings.removeWarning(id, (req.body && req.body.removedBy) || 'dashboard_admin');
    if (!result.removed) return fail(res, 404, result.reason);
    ok(res, result);
  });

  app.get('/', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
  return app;
}

if (require.main === module) {
  const app = createApp();
  const server = app.listen(config.PORT, config.HOST, () => {
    logger.info('server', `GROUP GUARDIAN dashboard listening on http://${config.HOST}:${config.PORT} (DEMO, WhatsApp ${isWhatsAppEnabled() ? 'ENABLED' : 'DISABLED'})`);
  });
  const shutdown = () => { server.close(() => { db.closeDatabase(); process.exit(0); }); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
