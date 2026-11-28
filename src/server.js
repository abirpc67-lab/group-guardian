// GROUP GUARDIAN — Express server + REST API + dashboard (DEMO data only)
// WhatsApp connection is DISABLED by default (see src/wwebjsClient.js).
// whatsapp-web.js is never required here — the server runs even if it is absent.
const express = require('express');
const path = require('path');
const { config, isWhatsAppEnabled } = require('./config');
const db = require('./db');
const logger = require('./logger');
const warnings = require('./warnings');
const wwebjsClient = require('./wwebjsClient');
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
      whatsapp: wwebjsClient.getStatus(),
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

  // --- Message templates (merged 20-template set): list, edit, preview,
  // restore default. Text/enabled overrides live in group_settings as
  // template_<id> and template_<id>_enabled.
  app.get('/api/templates', (req, res) => {
    const { listTemplates } = require('./messageTemplates');
    ok(res, listTemplates());
  });
  app.post('/api/templates/:id', (req, res) => {
    const { setTemplate } = require('./messageTemplates');
    try {
      ok(res, setTemplate(req.params.id, req.body || {}));
    } catch (e) {
      return fail(res, 400, e.message);
    }
  });
  app.post('/api/templates/:id/reset', (req, res) => {
    const { resetTemplate } = require('./messageTemplates');
    try {
      ok(res, resetTemplate(req.params.id));
    } catch (e) {
      return fail(res, 400, e.message);
    }
  });
  app.get('/api/templates/:id/preview', (req, res) => {
    const { previewTemplate } = require('./messageTemplates');
    const text = previewTemplate(req.params.id);
    if (text === null) return fail(res, 404, 'Template not found');
    ok(res, { id: req.params.id, text });
  });

  // --- WhatsApp live connection (guarded: wwebjsClient refuses unless
  // ENABLE_WHATSAPP is exactly "true"; with it false these all no-op safely).
  app.post('/api/whatsapp/connect', async (req, res) => {
    if (!isWhatsAppEnabled()) return fail(res, 400, 'ENABLE_WHATSAPP is not "true" — WhatsApp connection disabled');
    ok(res, await wwebjsClient.connect());
  });
  // QR as a scannable PNG image (the owner scans it from his phone).
  // Served from memory — the QR string is never logged or stored on disk.
  app.get('/api/whatsapp/qr', async (req, res) => {
    if (!isWhatsAppEnabled()) return fail(res, 400, 'ENABLE_WHATSAPP is not "true" — WhatsApp connection disabled');
    const last = wwebjsClient.getLastQr();
    if (!last) return fail(res, 404, 'No QR available yet — the bot is starting or already connected');
    try {
      const QRCode = require('qrcode');
      const png = await QRCode.toBuffer(last.qr, { type: 'png', width: 400, margin: 2 });
      res.set('Content-Type', 'image/png');
      res.set('Cache-Control', 'no-store');
      return res.send(png);
    } catch (e) {
      return fail(res, 500, 'Could not render QR: ' + e.message);
    }
  });
  app.post('/api/whatsapp/disconnect', async (req, res) => {
    ok(res, await wwebjsClient.disconnect());
  });
  // Pairing code via whatsapp-web.js' built-in flow (v1.26+): body
  // { phoneNumber } (bot number, international format, e.g.
  // 8801XXXXXXXXX). If the body has no number, the server uses
  // BOT_PHONE_NUMBER from the environment (set on Render). Returns the
  // 8-char code to type into WhatsApp → Linked Devices → Link with
  // phone number. The bot also auto-requests a code on connect when
  // BOT_PHONE_NUMBER is set.
  app.post('/api/whatsapp/pairing', async (req, res) => {
    const phoneNumber = (req.body && req.body.phoneNumber) || config.BOT_PHONE_NUMBER;
    if (!phoneNumber) return fail(res, 400, 'phoneNumber is required (or set BOT_PHONE_NUMBER on the server)');
    const result = await wwebjsClient.requestPairingCode(phoneNumber);
    if (!result.ok) return fail(res, 400, result.reason);
    ok(res, result);
  });
  // The pairing code the bot issued on its latest fresh connect
  // (only when BOT_PHONE_NUMBER is set) or via POST above. Same code the
  // logs print. QR and code coexist — the owner picks either.
  app.get('/api/whatsapp/pairing', async (req, res) => {
    if (!isWhatsAppEnabled()) return fail(res, 400, 'ENABLE_WHATSAPP is not "true" — WhatsApp connection disabled');
    const last = wwebjsClient.getLastPairingCode();
    if (!last) return fail(res, 404, 'No pairing code yet — the bot is starting, or BOT_PHONE_NUMBER is not set on the server');
    ok(res, { code: last.code, issuedAt: last.at, phoneNumber: config.BOT_PHONE_NUMBER || null });
  });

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
    // LIVE mode only: connect to WhatsApp (QR is printed in the logs).
    // With ENABLE_WHATSAPP=false this is a no-op — DEMO mode is untouched.
    if (isWhatsAppEnabled()) {
      wwebjsClient.connect().catch((e) => logger.logError('wwebjs', e));
    }
  });
  const shutdown = () => {
    wwebjsClient.disconnect().catch(() => {}).finally(() => {
      server.close(() => { db.closeDatabase(); process.exit(0); });
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
