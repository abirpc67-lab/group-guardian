// GROUP GUARDIAN — Baileys WhatsApp client (LIVE connection)
// ---------------------------------------------------------------------------
// HARD GATE: nothing connects unless ENABLE_WHATSAPP is exactly "true".
// With ENABLE_WHATSAPP=false (the default) this module never requires
// Baileys, never opens a socket, never prints a QR — DEMO mode is untouched.
//
// LIVE mode (owner approved + ENABLE_WHATSAPP=true):
// - Auth state lives in SQLite (table wa_auth_state), NOT in files — so the
//   session survives restarts on a persistent disk and the owner scans the
//   QR only once. Values use Baileys' own BufferJSON encoding, the same
//   format useMultiFileAuthState writes to its JSON files.
// - The QR is printed as ASCII art to stdout (Render Logs) via
//   qrcode-terminal, because Baileys v7 deprecated printQRInTerminal.
// - Pairing-code fallback: requestPairingCode(phone) returns the 8-char code
//   the owner types into WhatsApp instead of scanning.
// - Incoming group messages go through the SAME moderation engine
//   (src/moderation.js) and warnings engine (src/warnings.js) as the DEMO
//   tests — no duplicated logic. Only the configured group is moderated.
// - Reconnects with exponential backoff (max ~5 min) unless logged out
//   (401) — then the auth state is cleared and a fresh QR is required.
const { config, isWhatsAppEnabled } = require('./config');
const logger = require('./logger');

// Standard Chrome identity. WhatsApp rejected the link while the client
// announced itself as "GROUP GUARDIAN" (official WhatsApp Web linked fine
// from the same phone on 2026-11-28), so identify as plain Chrome.
const BROWSER_IDENTITY = ['Chrome (Windows)', 'Chrome', '140.0.6099.109'];
const SESSION_ID = 'main';
const MAX_BACKOFF_MS = 5 * 60 * 1000; // ~5 min
const QR_TIMEOUT_MS = 600 * 1000; // 10 min per QR — the socket kept dying at
// every 2-min QR refresh (428 → 401), killing the pairing code with it.
// A longer window gives the owner time to type the code. The QR image
// itself goes stale after ~2 min server-side, but the owner links by
// pairing code, not by scanning — so the code's window matters, not the QR's.
const GROUP_META_CACHE_MS = 5 * 60 * 1000;
const DEMO_GROUP_JID = 'demo-group@demo.local';

let sock = null;
let connecting = false;
let shouldReconnect = false;
let reconnectTimer = null;
let reconnectAttempt = 0;
let lastQrAt = null;
let lastQr = null; // latest QR string (kept in memory only — never logged)
let lastPairingCode = null; // latest auto/manual pairing code (in memory only)
let lastPairingCodeAt = null;
let botJid = null;
let groupMetaCache = { at: 0, data: null };
let groupJidLocked = false; // true once a real group JID is resolved
let engine = null; // lazily created moderation engine (live mode only)

let status = {
  connected: false,
  disabled: true,
  lastQrAt: null,
  botJid: null,
  reason: 'ENABLE_WHATSAPP is not "true" — WhatsApp connection disabled by default',
};

function getStatus() {
  return { ...status, lastQrAt, botJid, pairingCode: lastPairingCode, pairingCodeAt: lastPairingCodeAt };
}

function setStatus(patch) {
  status = { ...status, ...patch };
  if ('lastQrAt' in patch) lastQrAt = patch.lastQrAt;
  if ('botJid' in patch) botJid = patch.botJid;
}

// --- Baileys logger shim ----------------------------------------------------
// Baileys expects a pino-like logger (child/trace/debug/info/warn/error).
// We map it onto the project logger so Baileys noise stays out of the logs
// (trace/debug are dropped; info/warn/error go to bot_activity_logs + console).
function makeBaileysLogger() {
  const log = {
    trace: () => {},
    debug: () => {},
    info: (obj, msg) => logger.info('baileys', fmtLog(obj, msg)),
    warn: (obj, msg) => logger.warn('baileys', fmtLog(obj, msg)),
    error: (obj, msg) => logger.error('baileys', fmtLog(obj, msg)),
    fatal: (obj, msg) => logger.error('baileys', fmtLog(obj, msg)),
    child: () => log,
    isLevelEnabled: () => false,
    level: 'warn',
  };
  return log;
}
function fmtLog(obj, msg) {
  if (typeof obj === 'string') return msg ? `${obj} ${msg}` : obj;
  if (obj && typeof obj === 'object') {
    const err = obj.err || obj.error;
    const detail = err ? (err.message || String(err)) : '';
    const extra = msg || '';
    return [extra, detail].filter(Boolean).join(' ') || JSON.stringify(obj).slice(0, 300);
  }
  return msg || '';
}

// --- SQLite auth state (mirrors useMultiFileAuthState) ----------------------
// Keys in wa_auth_state:
//   'creds'            -> full AuthenticationCreds JSON
//   'key:<type>:<id>'  -> one Signal key value JSON
// Encoding is Baileys' BufferJSON (base64 for Uint8Array/Buffer).
function useSQLiteAuthState(baileys) {
  const db = require('./db');
  const { BufferJSON, initAuthCreds, proto } = baileys;
  const d = db.getDb();

  const readRow = (key) => {
    try {
      const row = d.prepare('SELECT value FROM wa_auth_state WHERE key = ?').get(key);
      return row ? JSON.parse(row.value, BufferJSON.reviver) : null;
    } catch (e) {
      logger.logError('baileys-auth', e);
      return null;
    }
  };
  const writeRow = (key, value) => {
    d.prepare(
      "INSERT INTO wa_auth_state (key, value, updated_at) VALUES (?, ?, datetime('now')) " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')"
    ).run(key, JSON.stringify(value, BufferJSON.replacer));
  };
  const deleteRow = (key) => {
    d.prepare('DELETE FROM wa_auth_state WHERE key = ?').run(key);
  };

  const creds = readRow('creds') || initAuthCreds();

  const keys = {
    get: async (type, ids) => {
      const data = {};
      for (const id of ids) {
        let value = readRow(`key:${type}:${id}`);
        if (type === 'app-state-sync-key' && value) {
          value = proto.Message.AppStateSyncKeyData.fromObject(value);
        }
        if (value !== null && value !== undefined) data[id] = value;
      }
      return data;
    },
    set: async (data) => {
      for (const type in data) {
        for (const id in data[type]) {
          const value = data[type][id];
          if (value) writeRow(`key:${type}:${id}`, value);
          else deleteRow(`key:${type}:${id}`);
        }
      }
    },
    clear: async () => {
      d.prepare("DELETE FROM wa_auth_state WHERE key LIKE 'key:%'").run();
    },
  };

  const saveCreds = async () => {
    writeRow('creds', creds);
  };
  const clearAuth = async () => {
    d.prepare('DELETE FROM wa_auth_state').run();
  };

  return { state: { creds, keys }, saveCreds, clearAuth };
}

// --- Session bookkeeping (bot_sessions table) --------------------------------
function setSessionStatus(s) {
  try {
    const db = require('./db');
    const now = new Date().toISOString();
    db.getDb().prepare(
      "INSERT INTO bot_sessions (session_id, status, connected_at, last_seen_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(session_id) DO UPDATE SET status = excluded.status, " +
      "connected_at = COALESCE(excluded.connected_at, bot_sessions.connected_at), last_seen_at = excluded.last_seen_at"
    ).run(SESSION_ID, s, s === 'connected' ? now : null, now);
  } catch (e) {
    logger.logError('baileys', e);
  }
}

// --- Group helpers ----------------------------------------------------------
function resolveGroupJid(remoteJid) {
  // Configured group wins. If GROUP_JID is still the DEMO placeholder, the
  // owner never configured a real group — lock onto the first real group the
  // bot sees and log it loudly, so the bot is not silently dead.
  if (config.GROUP_JID && config.GROUP_JID !== DEMO_GROUP_JID) return remoteJid === config.GROUP_JID;
  if (!groupJidLocked) {
    groupJidLocked = true;
    config.GROUP_JID = remoteJid;
    logger.warn('baileys', `GROUP_JID was still the DEMO placeholder — locked onto group ${remoteJid}. Set GROUP_JID env to lock the bot to one group.`);
  }
  return remoteJid === config.GROUP_JID;
}

async function refreshGroupMeta(force) {
  if (!sock) return null;
  const now = Date.now();
  if (!force && groupMetaCache.data && now - groupMetaCache.at < GROUP_META_CACHE_MS) return groupMetaCache.data;
  try {
    const meta = await sock.groupMetadata(config.GROUP_JID);
    groupMetaCache = { at: now, data: meta };
    return meta;
  } catch (e) {
    logger.logError('baileys', e);
    return groupMetaCache.data;
  }
}

function isSenderGroupAdmin(senderJid) {
  const meta = groupMetaCache.data;
  if (meta && Array.isArray(meta.participants)) {
    const p = meta.participants.find((x) => x.id === senderJid || x.id.split('@')[0] === senderJid.split('@')[0]);
    if (p) return p.admin === 'admin' || p.admin === 'superadmin';
  }
  // Fallback: the members table (kept in sync by moderation + joins).
  try {
    return require('./db').isGroupAdmin(senderJid);
  } catch (_) {
    return false;
  }
}

function getEngine() {
  if (!engine) {
    const { createModerationEngine } = require('./moderation');
    engine = createModerationEngine();
  }
  return engine;
}

// --- Message routing (live path) --------------------------------------------
// Extracts plain text + media type from a Baileys message, then feeds the
// SAME normalized object the DEMO tests use into the moderation engine.
function normalizeMessage(baileys, msg) {
  const { extractMessageContent, getContentType } = baileys;
  const remoteJid = msg.key.remoteJid;
  const content = extractMessageContent(msg.message) || {};
  const type = getContentType(content) || 'conversation';
  const text =
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.documentWithCaptionMessage?.message?.documentMessage?.caption ||
    '';
  const MEDIA_MAP = {
    imageMessage: 'image',
    videoMessage: 'video',
    audioMessage: 'audio',
    documentMessage: 'document',
    stickerMessage: 'sticker',
  };
  let mediaType = MEDIA_MAP[type] || null;
  if (type === 'videoMessage' && content.videoMessage?.gifPlayback) mediaType = 'gif';
  return {
    id: msg.key.id,
    remoteJid,
    senderJid: msg.key.participant || remoteJid,
    senderName: msg.pushName || null,
    text,
    type: mediaType ? 'media' : 'text',
    mediaType,
    isGroupAdmin: false,
    isBotAdmin: false,
  };
}

async function routeMessage(baileys, msg) {
  const norm = normalizeMessage(baileys, msg);
  norm.isGroupAdmin = isSenderGroupAdmin(norm.senderJid);
  let result;
  try {
    result = getEngine().processMessage(norm);
  } catch (e) {
    logger.logError('baileys', e);
    return { action: 'error', reason: e.message };
  }
  if (result.action !== 'warn' || !result.violation) return result;

  // Violation: delete the offending message, issue the warning on the
  // 1/3 → 2/3 → 3/3 ladder (auto-remove on 3/3 is handled inside
  // warnings.issueWarning via removeGroupParticipant), then tell the group.
  const warnings = require('./warnings');
  let w = null;
  try {
    w = warnings.issueWarning(norm.senderJid, norm.senderName, result.violation.reason, result.violation.type, 'GROUP GUARDIAN');
  } catch (e) {
    logger.logError('baileys', e);
  }
  try {
    await sock.sendMessage(norm.remoteJid, { delete: msg.key });
  } catch (e) {
    logger.warn('baileys', 'Could not delete violating message (bot may not be group admin): ' + e.message);
  }
  try {
    const level = (w && w.level) || '?/3';
    const mention = norm.senderJid.split('@')[0];
    await sock.sendMessage(norm.remoteJid, {
      text: `⚠️ Warning ${level} — @${mention}: ${result.violation.reason}`,
      mentions: [norm.senderJid],
    });
  } catch (e) {
    logger.warn('baileys', 'Could not send warning message: ' + e.message);
  }
  return { ...result, warning: w };
}

async function onMessagesUpsert(baileys, { messages, type }) {
  if (type !== 'notify' || !Array.isArray(messages)) return;
  if (!sock) return;
  for (const msg of messages) {
    try {
      const remoteJid = msg.key && msg.key.remoteJid;
      if (!remoteJid) continue;
      if (msg.key.fromMe) continue; // ignore the bot's own messages
      if (baileys.isJidBroadcast(remoteJid)) continue; // ignore status broadcasts
      if (!baileys.isJidGroup(remoteJid)) continue; // group moderation only
      if (!resolveGroupJid(remoteJid)) continue; // only the configured group
      await refreshGroupMeta(false);
      await routeMessage(baileys, msg);
    } catch (e) {
      logger.logError('baileys', e);
    }
  }
}

async function onParticipantsUpdate({ id, participants, action }) {
  try {
    if (!id || !Array.isArray(participants)) return;
    if (!resolveGroupJid(id)) return;
    groupMetaCache = { at: 0, data: null }; // membership changed — refresh next time
    const db = require('./db');
    for (const jid of participants) {
      if (action === 'add') {
        logger.info('baileys', `Member joined ${id}: ${jid}`);
        try {
          db.upsertMember(jid, jid, {});
        } catch (e) {
          logger.logError('baileys', e);
        }
        // Welcome message (same template the dashboard/test flow uses).
        try {
          const { generateWelcomeMessage } = require('./admin');
          const text = generateWelcomeMessage(jid.split('@')[0], config.GROUP_NAME);
          if (text && sock) {
            await sock.sendMessage(id, { text, mentions: [jid] });
          }
        } catch (e) {
          logger.warn('baileys', 'Could not send welcome message: ' + e.message);
        }
      } else if (action === 'remove' || action === 'leave') {
        logger.info('baileys', `Member left ${id}: ${jid} (${action})`);
        try {
          db.getDb().prepare("UPDATE members SET is_active = 0, updated_at = datetime('now') WHERE jid = ?").run(jid);
        } catch (e) {
          logger.logError('baileys', e);
        }
      }
    }
  } catch (e) {
    logger.logError('baileys', e);
  }
}

// --- Connection lifecycle ----------------------------------------------------
function scheduleReconnect(baileys) {
  if (!shouldReconnect || !isWhatsAppEnabled()) return;
  if (reconnectTimer) return;
  reconnectAttempt += 1;
  const delay = Math.min(1000 * Math.pow(2, reconnectAttempt - 1), MAX_BACKOFF_MS);
  logger.warn('baileys', `Reconnecting in ${Math.round(delay / 1000)}s (attempt ${reconnectAttempt})…`);
  setStatus({ connected: false, reason: `Disconnected — reconnecting in ${Math.round(delay / 1000)}s (attempt ${reconnectAttempt})` });
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect().catch((e) => logger.logError('baileys', e));
  }, delay);
  if (reconnectTimer.unref) reconnectTimer.unref();
}

function getLastQr() {
  return lastQr ? { qr: lastQr, lastQrAt } : null;
}

function getLastPairingCode() {
  return lastPairingCode ? { code: lastPairingCode, at: lastPairingCodeAt } : null;
}

function printQr(qr) {
  lastQrAt = new Date().toISOString();
  lastQr = qr; // kept in memory so the dashboard can serve it as an image
  setStatus({ lastQrAt, connected: false, reason: 'Waiting for QR scan — QR printed in the logs below' });
  // qrcode-terminal is a tiny zero-dependency package; the ASCII QR shows up
  // in Render Logs where the owner can scan it with the BOT number's
  // WhatsApp (Linked Devices → Link a Device). Never log the raw QR string.
  try {
    const qrcode = require('qrcode-terminal');
    console.log('\n===== GROUP GUARDIAN — SCAN THIS QR (bot number\'s WhatsApp → Linked Devices → Link a Device) =====');
    qrcode.generate(qr, { small: true });
    console.log('===== QR above is valid for ~2 minutes. A fresh QR is printed automatically if it expires. =====\n');
  } catch (e) {
    logger.error('baileys', 'Could not print QR: ' + e.message);
  }
  logger.warn('baileys', 'WhatsApp QR ready — scan it with the BOT number\'s WhatsApp (Linked Devices). Pairing-code alternative: POST /api/whatsapp/pairing with the bot phone number.');
}

async function connect(_opts = {}) {
  if (!isWhatsAppEnabled()) {
    setStatus({ connected: false, disabled: true, lastQrAt, botJid, reason: 'ENABLE_WHATSAPP is not "true" — refusing to connect. No QR, no session, no login attempted.' });
    logger.warn('baileys', status.reason);
    return { connected: false, disabled: true, reason: status.reason };
  }
  if (sock && status.connected) {
    return { connected: true, disabled: false, botJid, reason: 'Already connected as ' + (botJid || 'bot') };
  }
  if (connecting) {
    return { connected: false, disabled: false, reason: 'Connection already in progress…' };
  }
  connecting = true;
  shouldReconnect = true;

  let baileys;
  try {
    baileys = require('@whiskeysockets/baileys');
  } catch (e) {
    connecting = false;
    setStatus({ connected: false, disabled: false, reason: 'Baileys package not installed: ' + e.message });
    logger.error('baileys', status.reason);
    return { connected: false, disabled: false, reason: status.reason };
  }

  const { makeWASocket, fetchLatestBaileysVersion, DisconnectReason, makeCacheableSignalKeyStore } = baileys;
  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch (e) {
    logger.warn('baileys', 'Could not fetch latest Baileys version, using built-in default: ' + e.message);
    version = undefined;
  }

  let auth;
  try {
    auth = useSQLiteAuthState(baileys);
  } catch (e) {
    connecting = false;
    setStatus({ connected: false, disabled: false, reason: 'Auth state failed: ' + e.message });
    logger.error('baileys', status.reason);
    return { connected: false, disabled: false, reason: status.reason };
  }
  // Cacheable wrapper (same as useMultiFileAuthState) — key reads are hot.
  const cachedKeys = makeCacheableSignalKeyStore(auth.state.keys, makeBaileysLogger());

  setStatus({ connected: false, disabled: false, reason: 'Connecting to WhatsApp… watch the logs for the QR.' });
  logger.info('baileys', 'Connecting to WhatsApp (SQLite auth state, browser: Chrome)…');

  try {
    sock = makeWASocket({
      version,
      auth: { creds: auth.state.creds, keys: cachedKeys },
      browser: BROWSER_IDENTITY,
      logger: makeBaileysLogger(),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      qrTimeout: QR_TIMEOUT_MS,
      // NOTE: printQRInTerminal is deprecated in Baileys v7 and no longer
      // prints anything — the QR is printed by us in connection.update.
    });
  } catch (e) {
    connecting = false;
    setStatus({ connected: false, disabled: false, reason: 'makeWASocket failed: ' + e.message });
    logger.error('baileys', status.reason);
    scheduleReconnect(baileys);
    return { connected: false, disabled: false, reason: status.reason };
  }
  connecting = false;

  sock.ev.on('creds.update', auth.saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update || {};
    if (qr) printQr(qr);
    if (connection === 'open') {
      reconnectAttempt = 0;
      botJid = (sock.user && sock.user.id) || null;
      setStatus({ connected: true, disabled: false, botJid, reason: 'Connected as ' + (botJid || 'bot') });
      setSessionStatus('connected');
      logger.info('baileys', 'WhatsApp connected as ' + (botJid || 'bot') + ' — GROUP GUARDIAN is live in the group.');
    } else if (connection === 'close') {
      const err = lastDisconnect && lastDisconnect.error;
      const code = err && err.output ? err.output.statusCode : null;
      botJid = null;
      setStatus({ connected: false, botJid: null });
      setSessionStatus('disconnected');
      if (code === DisconnectReason.loggedOut) {
        // 401: the session was logged out from the phone — the saved auth is
        // dead. Clear it so the next connect starts a fresh QR flow.
        shouldReconnect = false;
        auth.clearAuth().catch((e) => logger.logError('baileys', e));
        setStatus({ connected: false, disabled: false, reason: 'Logged out from WhatsApp — scan a fresh QR to reconnect.' });
        logger.warn('baileys', 'Logged out (401) — auth state cleared. A fresh QR is needed.');
      } else if (code === DisconnectReason.badSession) {
        logger.warn('baileys', 'Bad session — clearing auth state and reconnecting with a fresh QR.');
        auth.clearAuth().catch((e) => logger.logError('baileys', e));
        setStatus({ connected: false, disabled: false, reason: 'Bad session — auth cleared, reconnecting with a fresh QR…' });
        scheduleReconnect(baileys);
      } else {
        logger.warn('baileys', `Connection closed (code ${code || 'unknown'}) — reconnecting…`);
        setStatus({ connected: false, disabled: false, reason: `Connection closed (code ${code || 'unknown'}) — reconnecting…` });
        scheduleReconnect(baileys);
      }
    } else if (connection === 'connecting') {
      setStatus({ connected: false, disabled: false, reason: 'Connecting to WhatsApp…' });
    }
  });

  sock.ev.on('messages.upsert', (upsert) => {
    onMessagesUpsert(baileys, upsert).catch((e) => logger.logError('baileys', e));
  });

  sock.ev.on('group-participants.update', (update) => {
    onParticipantsUpdate(update).catch((e) => logger.logError('baileys', e));
  });

  // Auto pairing code: when BOT_PHONE_NUMBER is configured on the server
  // (Render env), keep requesting a code until one is issued, so the owner
  // never has to send the number again. The code is printed in the logs and
  // served by GET /api/whatsapp/pairing. Retries matter: the socket often
  // fails its first connects (408/428) and a one-shot request would die
  // with "Connection Closed" — this retries every 10s (up to 6 times) until
  // the socket is actually up and a code is issued. Only while still
  // unconnected and only for THIS socket (a reconnect starts its own cycle).
  if (config.BOT_PHONE_NUMBER) {
    const mySock = sock;
    let attempts = 0;
    const timer = setInterval(() => {
      if (status.connected || sock !== mySock || !mySock) { clearInterval(timer); return; }
      attempts += 1;
      if (attempts > 6) { clearInterval(timer); return; }
      requestPairingCode(config.BOT_PHONE_NUMBER).then((r) => {
        if (r.ok) {
          clearInterval(timer);
          console.log(`\n===== GROUP GUARDIAN — PAIRING CODE (bot number +${config.BOT_PHONE_NUMBER}) =====`);
          console.log(`===== Type this code in the bot number's WhatsApp → Linked Devices → Link a Device → "Link with phone number instead": ${r.code} =====\n`);
        }
      }).catch((e) => logger.logError('baileys', e));
    }, 10000);
  }

  return { connected: false, disabled: false, reason: 'Connecting — watch the logs for the QR (or use pairing code).' };
}

async function disconnect() {
  shouldReconnect = false;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (sock) {
    try { sock.end(); } catch (_) {}
    sock = null;
  }
  connecting = false;
  botJid = null;
  setStatus({ connected: false, disabled: !isWhatsAppEnabled(), botJid: null, reason: 'Disconnected by owner' });
  setSessionStatus('disconnected');
  logger.info('baileys', 'WhatsApp disconnected by owner.');
  return getStatus();
}

// Pairing-code fallback (Baileys v7: sock.requestPairingCode).
// Returns { ok, code } — the 8-char code the owner types into WhatsApp
// (Linked Devices → Link with phone number) instead of scanning the QR.
async function requestPairingCode(phoneNumber) {
  if (!isWhatsAppEnabled()) {
    return { ok: false, reason: 'whatsapp_disabled — ENABLE_WHATSAPP is not "true"' };
  }
  if (!sock) {
    return { ok: false, reason: 'not_connected — call connect() first (POST /api/whatsapp/connect)' };
  }
  if (status.connected) {
    return { ok: false, reason: 'already_connected as ' + (botJid || 'bot') };
  }
  const clean = String(phoneNumber || '').replace(/[^0-9]/g, '');
  if (clean.length < 8 || clean.length > 15) {
    return { ok: false, reason: 'invalid_phone_number — send the bot number in international format, e.g. 8801XXXXXXXXX' };
  }
  try {
    const code = await sock.requestPairingCode(clean);
    lastPairingCode = code;
    lastPairingCodeAt = new Date().toISOString();
    setStatus({ pairingCode: code, pairingCodeAt: lastPairingCodeAt });
    logger.info('baileys', `Pairing code issued for +${clean} (valid a few minutes — type it into WhatsApp → Linked Devices → Link with phone number).`);
    return { ok: true, code };
  } catch (e) {
    logger.error('baileys', 'Pairing code failed: ' + e.message);
    return { ok: false, reason: e.message };
  }
}

// Remove a member from a group.
// - DEMO mode (WhatsApp disabled or no socket): NO connection is attempted.
//   The removal is recorded as done (simulated) so the warning engine can
//   mark the member removed in the DB. Returns { removed: true, simulated: true }.
// - LIVE mode (owner approved + ENABLE_WHATSAPP=true + connected socket):
//   calls the real Baileys group-participant removal.
async function removeGroupParticipant(groupJid, memberJid) {
  if (!isWhatsAppEnabled() || !sock) {
    logger.info('baileys', `Simulated group removal (WhatsApp disabled): ${memberJid} from ${groupJid} — recorded as removed, no connection attempted.`);
    return { removed: true, simulated: true, reason: 'whatsapp_disabled' };
  }
  try {
    const res = await sock.groupParticipantsUpdate(groupJid, [memberJid], 'remove');
    logger.info('baileys', `Group removal executed for ${memberJid} in ${groupJid}.`);
    return { removed: true, simulated: false, result: res };
  } catch (e) {
    logger.error('baileys', 'Group removal failed: ' + e.message);
    return { removed: false, simulated: false, reason: e.message };
  }
}

// Compatibility wrapper: route one message through the moderation engine.
// Accepts a raw Baileys message ({ key, message, pushName }) or a normalized
// object ({ senderJid, text, ... }). In DEMO mode it only logs and ignores.
async function handleIncomingMessage(msg, engineOverride) {
  if (!isWhatsAppEnabled() || !sock) {
    logger.warn('baileys', 'handleIncomingMessage called while WhatsApp is disabled — message ignored (DEMO mode).');
    return { action: 'ignored', reason: 'whatsapp_disabled' };
  }
  try {
    const baileys = require('@whiskeysockets/baileys');
    if (msg && msg.key && msg.message) return routeMessage(baileys, msg);
    const eng = engineOverride || getEngine();
    const res = eng.processMessage(msg);
    if (res.action === 'warn' && res.violation) {
      const warnings = require('./warnings');
      const w = warnings.issueWarning(msg.senderJid, msg.senderName, res.violation.reason, res.violation.type, 'GROUP GUARDIAN');
      return { ...res, warning: w };
    }
    return res;
  } catch (e) {
    logger.logError('baileys', e);
    return { action: 'error', reason: e.message };
  }
}

module.exports = {
  connect,
  disconnect,
  getStatus,
  getLastQr,
  getLastPairingCode,
  handleIncomingMessage,
  removeGroupParticipant,
  requestPairingCode,
  // Exposed for tests/verification only — not part of the public API.
  _internals: { useSQLiteAuthState, normalizeMessage, resolveGroupJid },
};
