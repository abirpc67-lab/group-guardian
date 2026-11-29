// GROUP GUARDIAN — whatsapp-web.js WhatsApp client (LIVE connection)
// ---------------------------------------------------------------------------
// Replaces the Baileys client (src/baileysClient.js) on 2026-11-28.
// WHY: WhatsApp's server blocked the Baileys client outright — pairing
// codes failed on the phone with "Couldn't link device" 13 times, the
// socket 428-disconnected constantly, and fresh sockets 401'd immediately.
// Official WhatsApp Web linked FINE from the same phone (2026-11-28
// ~09:55), so this client runs a REAL Chrome + the official WhatsApp Web
// protocol via whatsapp-web.js instead of Baileys' unofficial protocol.
//
// HARD GATE: nothing connects unless ENABLE_WHATSAPP is exactly "true".
// With ENABLE_WHATSAPP=false (the default) this module never requires
// whatsapp-web.js, never launches Chrome, never prints a QR — DEMO mode
// is untouched.
//
// LIVE mode (owner approved + ENABLE_WHATSAPP=true):
// - Auth: LocalAuth, session folder .wwebjs_auth/ in the project root.
//   NOTE: Render's filesystem is EPHEMERAL (no paid disk), so a redeploy
//   or restart WIPES the saved session and the owner must scan the QR
//   again — once per deploy. A persistent disk (Render paid disk) or a
//   host with a persistent filesystem (Enzonic panel server) makes the
//   session survive restarts and the QR becomes one-time.
// - QR: whatsapp-web.js emits a 'qr' event with the QR string — the same
//   in-memory lastQr / getLastQr mechanism as before, so GET
//   /api/whatsapp/qr keeps serving a PNG.
// - Pairing code: whatsapp-web.js HAS a built-in flow (v1.26+):
//   client.requestPairingCode(phoneNumber) returns the 8-char code
//   (verified live 2026-11-28: returned "T6TAFV2F" for the bot number).
//   The code is stored like the QR (lastPairingCode/lastPairingCodeAt)
//   and served by GET /api/whatsapp/pairing. The page ALSO keeps emitting
//   fresh QRs after a code is requested (verified: QR #2 arrived 34s
//   after the code request), so QR and code coexist — the owner picks
//   either. 'code' events refresh the stored code when the page
//   regenerates it (every 3 min while unpaired). cancelPairingCode()
//   returns the page to QR mode.
// - Incoming group messages go through the SAME moderation engine
//   (src/moderation.js) and warnings engine (src/warnings.js) as the
//   Baileys client did — no duplicated logic. Only the configured group
//   is moderated.
// - Reconnect: whatsapp-web.js emits 'disconnected'; this module destroys
//   the client and re-initializes with backoff (max ~5 min). On LOGOUT
//   (logged out from the phone) or auth_failure the saved session is
//   DELETED so a fresh QR is required.
// - Puppeteer flags for Render Starter (512 MB RAM): --no-sandbox,
//   --disable-setuid-sandbox, --disable-dev-shm-usage, --disable-gpu,
//   --single-process, --no-zygote. MEMORY EXPECTATION: headless Chrome
//   with --single-process runs ~150–250 MB RSS; Node adds ~100–150 MB,
//   so the service should sit at ~250–400 MB of the 512 MB plan — tight
//   but workable. If Chrome OOMs, the service restarts and re-scans.
//   (Kerit's free 256 MB plan CANNOT run this client — Chrome alone
//   exceeds it. The Kerit migration plan needs revisiting if this client
//   ships: Enzonic 512 MB or Render Starter 512 MB are the minimum.)
// - CHROME INSTALL: Render's BUILD installs Chrome into a cache dir, but
//   the build-time install repeatedly did NOT reach the live server
//   (proven 2026-11-28: deploys at 11:12, 11:57, 11:59 and 12:04 all
//   failed at runtime with "Could not find Chrome", and the build log
//   shows no install output at all — `npx puppeteer browsers install
//   chrome` prints nothing and exits 0). So this module installs Chrome
//   ITSELF at runtime, before the first connect, into a project-local
//   cache dir (see ensureChrome below). Whatever the build did, the
//   runtime guarantees Chrome exists before WhatsApp connects. The env
//   var PUPPETEER_CACHE_DIR (set on Render 2026-11-28) is honoured when
//   present; otherwise the project-local dir is used.
const fs = require('fs');
const path = require('path');
const { config, isWhatsAppEnabled } = require('./config');
const logger = require('./logger');

// Session folder for LocalAuth (resolved once, so the clear-session code
// deletes exactly the folder the client uses, whatever the cwd is).
const AUTH_DIR = path.resolve('.wwebjs_auth');
const SESSION_ID = 'main';
// Puppeteer flags tuned for a 512 MB container (see header). --single-process
// is the big memory saver (one Chrome process instead of ~6); --no-zygote
// pairs with it. --disable-dev-shm-usage avoids /dev/shm exhaustion in
// containers (Chrome would otherwise crash on large pages).
// --disable-crashpad + --disable-crash-reporter + --disable-breakpad:
// Suga (2026-11-29) denies spawning Chrome's crash-reporting helper
// (chrome_crashpad_handler: Permission denied, errno 13) — Chrome then
// aborts with signal 6 and whatsapp-web.js initialize() fails forever
// ("Failed to launch the browser process"). These flags stop Chrome from
// trying to spawn the crash handler at all. Harmless everywhere else.
const PUPPETEER_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--single-process',
  '--no-zygote',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-crashpad',
  '--disable-crash-reporter',
  '--disable-breakpad',
];
const MAX_BACKOFF_MS = 5 * 60 * 1000; // ~5 min
const GROUP_META_CACHE_MS = 5 * 60 * 1000;
const DEMO_GROUP_JID = 'demo-group@demo.local';

let client = null;
let connecting = false;
let shouldReconnect = false;
let reconnectTimer = null;
let reconnectAttempt = 0;
let lastQrAt = null;
let lastQr = null; // latest QR string (kept in memory only — never logged)
let lastPairingCode = null; // latest pairing code (in memory only)
let lastPairingCodeAt = null;
let botJid = null;
// Chrome install state (see ensureChrome): exposed via getStatus() so the
// dashboard / /api/status shows whether Chrome is ready, installing or
// failed — the owner can see it without opening the Render logs.
if (!process.env.PUPPETEER_CACHE_DIR) {
  process.env.PUPPETEER_CACHE_DIR = path.resolve(__dirname, '..', '.cache', 'puppeteer');
}
const CHROME_CACHE_DIR = process.env.PUPPETEER_CACHE_DIR;
let chromeState = { ready: false, path: null, buildId: null, installing: false, lastInstallError: null, lastInstallLog: null, downloadedBytes: 0, totalBytes: 0, downloadPct: 0 };
let groupMetaCache = { at: 0, data: null };
let groupJidLocked = false; // true once a real group JID is resolved
let engine = null; // lazily created moderation engine (live mode only)

let status = {
  connected: false,
  disabled: true,
  lastQrAt: null,
  botJid: null,
  pairingCode: null,
  pairingCodeAt: null,
  reason: 'ENABLE_WHATSAPP is not "true" — WhatsApp connection disabled by default',
};

function getStatus() {
  const qr = validity(lastQrAt, QR_TTL_MS);
  const code = validity(lastPairingCodeAt, CODE_TTL_MS);
  return { ...status, lastQrAt, botJid, pairingCode: lastPairingCode, pairingCodeAt: lastPairingCodeAt,
    // When the current QR / pairing code stops working (shown on the
    // dashboard so the owner knows how long each one is valid).
    qrValidUntil: qr.validUntil, qrExpiresInSec: qr.expiresInSec,
    codeValidUntil: code.validUntil, codeExpiresInSec: code.expiresInSec,
    qrTtlSec: QR_TTL_MS / 1000, codeTtlSec: CODE_TTL_MS / 1000,
    // Chrome install state — visible without opening Render logs.
    chrome: { ...chromeState } };
}

// Validity windows, grounded in whatsapp-web.js itself:
// - QR: WhatsApp rotates the QR about every 20s — each rotation emits a
//   fresh `qr` event, which updates lastQrAt, so a QR is good for ~20s.
// - Pairing code: requestPairingCode() regenerates a code every 180s by
//   default ("WhatsApp default to 3 minutes" in the library's own docs).
const QR_TTL_MS = 20 * 1000;
const CODE_TTL_MS = 180 * 1000;
function validity(issuedAt, ttlMs) {
  if (!issuedAt) return { validUntil: null, expiresInSec: null };
  const until = new Date(new Date(issuedAt).getTime() + ttlMs);
  const secs = Math.max(0, Math.round((until.getTime() - Date.now()) / 1000));
  return { validUntil: until.toISOString(), expiresInSec: secs };
}

function setStatus(patch) {
  status = { ...status, ...patch };
  if ('lastQrAt' in patch) lastQrAt = patch.lastQrAt;
  if ('botJid' in patch) botJid = patch.botJid;
}

// Safety net (2026-11-29): whatsapp-web.js throws bare-string rejections
// ('auth timeout', 'ready timeout') from promises the connect() try/catch
// cannot see — without a handler Node kills the whole process
// (ERR_UNHANDLED_REJECTION, exit 1), which is exactly what killed the
// link attempts on Enzonic on 2026-11-29. Catch it here: log it, and if
// a client is mid-connect, destroy the stuck client and re-enter the
// normal reconnect loop instead of dying. Other rejections are only
// logged — the process stays up so the dashboard stays reachable.
let rejectionGuardInstalled = false;
function installRejectionGuard() {
  if (rejectionGuardInstalled) return;
  rejectionGuardInstalled = true;
  process.on('unhandledRejection', (reason) => {
    const msg = String((reason && reason.message) || reason || '');
    logger.error('wwebjs', 'Unhandled rejection (process kept alive): ' + msg);
    if (/auth timeout|ready timeout/i.test(msg) && client && !status.connected) {
      logger.warn('wwebjs', 'Auth/ready timed out on this slow host — destroying the stuck client and reconnecting…');
      destroyClient().finally(() => scheduleReconnect());
    }
  });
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
    logger.logError('wwebjs', e);
  }
}

// Delete the saved LocalAuth session so the next connect starts a fresh
// QR flow (used on LOGOUT and auth_failure).
function clearSession() {
  try {
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    logger.warn('wwebjs', 'Saved WhatsApp Web session cleared — a fresh QR is needed.');
  } catch (e) {
    logger.logError('wwebjs', e);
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
    logger.warn('wwebjs', `GROUP_JID was still the DEMO placeholder — locked onto group ${remoteJid}. Set GROUP_JID env to lock the bot to one group.`);
  }
  return remoteJid === config.GROUP_JID;
}

async function refreshGroupMeta(force) {
  if (!client) return null;
  const now = Date.now();
  if (!force && groupMetaCache.data && now - groupMetaCache.at < GROUP_META_CACHE_MS) return groupMetaCache.data;
  try {
    const chat = await client.getChatById(config.GROUP_JID);
    // GroupChat.participants: [{ id: { _serialized }, isAdmin, isSuperAdmin }]
    groupMetaCache = { at: now, data: chat };
    return chat;
  } catch (e) {
    logger.logError('wwebjs', e);
    return groupMetaCache.data;
  }
}

function isSenderGroupAdmin(senderJid) {
  const chat = groupMetaCache.data;
  if (chat && Array.isArray(chat.participants)) {
    const p = chat.participants.find((x) => {
      const id = (x.id && x.id._serialized) || x.id;
      return id === senderJid || String(id).split('@')[0] === String(senderJid).split('@')[0];
    });
    if (p) return p.isAdmin === true || p.isSuperAdmin === true;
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
// whatsapp-web.js message shapes (verified against 1.34.8 source):
//   msg.from      '120363...@g.us' (group) or '8801...@c.us' (DM)
//   msg.author    sender in a group ('8801...@c.us'); undefined in DMs
//   msg.fromMe    true for the bot's own messages (only on 'message_create')
//   msg.body      text, or the caption for media messages
//   msg.type      'chat' | 'image' | 'video' | 'audio' | 'ptt' (voice) |
//                 'document' | 'sticker' | ... (see MessageTypes)
//   msg.isGif     true when a video message is a GIF
//   msg.id        { _serialized, id, ... }
//   msg._data.notifyName  sender's display name (best-effort)
function normalizeMessage(msg) {
  const remoteJid = msg.from;
  const type = msg.type || 'chat';
  let mediaType = null;
  if (type === 'image') mediaType = 'image';
  else if (type === 'video') mediaType = msg.isGif ? 'gif' : 'video';
  else if (type === 'audio') mediaType = 'audio';
  else if (type === 'ptt') mediaType = 'voice';
  else if (type === 'document') mediaType = 'document';
  else if (type === 'sticker') mediaType = 'sticker';
  return {
    id: (msg.id && (msg.id._serialized || msg.id.id)) || null,
    remoteJid,
    senderJid: msg.author || remoteJid,
    senderName: (msg._data && msg._data.notifyName) || null,
    text: msg.body || '',
    type: mediaType ? 'media' : 'text',
    mediaType,
    isGroupAdmin: false,
    isBotAdmin: false,
  };
}

async function routeMessage(msg) {
  const norm = normalizeMessage(msg);
  norm.isGroupAdmin = isSenderGroupAdmin(norm.senderJid);
  let result;
  try {
    result = getEngine().processMessage(norm);
  } catch (e) {
    logger.logError('wwebjs', e);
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
    logger.logError('wwebjs', e);
  }
  // Delete the offending message first, and record whether it worked —
  // the warning text must never claim a deletion that failed (rule 8).
  let deleted = false;
  try {
    await msg.delete(true); // delete for everyone (needs bot = group admin)
    deleted = true;
  } catch (e) {
    logger.warn('wwebjs', 'Could not delete violating message (bot may not be group admin): ' + e.message);
  }
  try {
    const { renderTemplate, pickWarningTemplate } = require('./messageTemplates');
    const count = (w && w.count) || 1;
    const tplId = pickWarningTemplate(count, result.violation.type);
    const actionTaken = count >= 3
      ? (w && w.removed ? 'Removed from group' : 'Removal pending — admin action needed')
      : (deleted ? 'Message deleted' : 'Delete failed — message may still be visible');
    const text = renderTemplate(tplId, {
      member_name: norm.senderName || norm.senderJid.split('@')[0],
      violation_reason: result.violation.reason,
      warning_count: count,
      action_taken: actionTaken,
      media_type: result.violation.detail || '',
    });
    if (text) {
      await client.sendMessage(norm.remoteJid, text, {
        mentions: [norm.senderJid],
      });
    }
  } catch (e) {
    logger.warn('wwebjs', 'Could not send warning message: ' + e.message);
  }
  return { ...result, warning: w };
}

async function onMessage(msg) {
  try {
    if (!client || !msg || !msg.from) return;
    if (msg.fromMe) return; // ignore the bot's own messages
    if (msg.from === 'status@broadcast') return; // ignore status broadcasts
    if (!msg.from.endsWith('@g.us')) return; // group moderation only
    if (!resolveGroupJid(msg.from)) return; // only the configured group
    // /rules — any member can ask for the group rules (merged templates).
    if (msg.body && String(msg.body).trim() === '/rules') {
      try {
        const { renderTemplate } = require('./messageTemplates');
        const text = renderTemplate('rules', {});
        if (text) await client.sendMessage(msg.from, text);
      } catch (e) {
        logger.warn('wwebjs', 'Could not send rules: ' + e.message);
      }
      return;
    }
    await refreshGroupMeta(false);
    await routeMessage(msg);
  } catch (e) {
    logger.logError('wwebjs', e);
  }
}

// Group join/leave notifications (whatsapp-web.js 'group_join' /
// 'group_leave' with a GroupNotification: { chatId, author, recipientIds }).
async function onParticipantsUpdate(notification, joined) {
  try {
    const id = notification && notification.chatId;
    const participants = (notification && notification.recipientIds) || [];
    if (!id || !participants.length) return;
    if (!resolveGroupJid(id)) return;
    groupMetaCache = { at: 0, data: null }; // membership changed — refresh next time
    const db = require('./db');
    for (const jid of participants) {
      if (joined) {
        logger.info('wwebjs', `Member joined ${id}: ${jid}`);
        try {
          db.upsertMember(jid, jid, {});
        } catch (e) {
          logger.logError('wwebjs', e);
        }
        // Welcome message (same template the dashboard/test flow uses).
        try {
          const { generateWelcomeMessage } = require('./admin');
          const text = generateWelcomeMessage(jid.split('@')[0], config.GROUP_NAME);
          if (text && client) {
            await client.sendMessage(id, text, { mentions: [jid] });
          }
        } catch (e) {
          logger.warn('wwebjs', 'Could not send welcome message: ' + e.message);
        }
      } else {
        logger.info('wwebjs', `Member left ${id}: ${jid}`);
        try {
          db.getDb().prepare("UPDATE members SET is_active = 0, updated_at = datetime('now') WHERE jid = ?").run(jid);
        } catch (e) {
          logger.logError('wwebjs', e);
        }
        // Member-left notice (merged template; skips itself if disabled).
        try {
          const { renderTemplate } = require('./messageTemplates');
          const row = db.getDb().prepare('SELECT COUNT(*) AS c FROM members WHERE is_active = 1').get();
          const text = renderTemplate('member_left', {
            member_name: jid.split('@')[0],
            total_members: row ? row.c : '',
          });
          if (text && client) {
            await client.sendMessage(id, text, { mentions: [jid] });
          }
        } catch (e) {
          logger.warn('wwebjs', 'Could not send member-left message: ' + e.message);
        }
      }
    }
  } catch (e) {
    logger.logError('wwebjs', e);
  }
}

// --- Connection lifecycle ----------------------------------------------------
function scheduleReconnect() {
  if (!shouldReconnect || !isWhatsAppEnabled()) return;
  if (reconnectTimer) return;
  reconnectAttempt += 1;
  const delay = Math.min(1000 * Math.pow(2, reconnectAttempt - 1), MAX_BACKOFF_MS);
  logger.warn('wwebjs', `Reconnecting in ${Math.round(delay / 1000)}s (attempt ${reconnectAttempt})…`);
  setStatus({ connected: false, reason: `Disconnected — reconnecting in ${Math.round(delay / 1000)}s (attempt ${reconnectAttempt})` });
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect().catch((e) => logger.logError('wwebjs', e));
  }, delay);
  if (reconnectTimer.unref) reconnectTimer.unref();
}

function getLastQr() {
  return lastQr ? { qr: lastQr, lastQrAt } : null;
}

// Latest pairing code issued (manually or auto-requested on connect), or
// null when none has been issued yet.
function getLastPairingCode() {
  return lastPairingCode ? { code: lastPairingCode, at: lastPairingCodeAt } : null;
}

function storePairingCode(code) {
  if (!code) return;
  lastPairingCode = String(code);
  lastPairingCodeAt = new Date().toISOString();
  setStatus({ pairingCode: lastPairingCode, pairingCodeAt: lastPairingCodeAt });
}

function printQr(qr) {
  lastQrAt = new Date().toISOString();
  lastQr = qr; // kept in memory so the dashboard can serve it as an image
  setStatus({ lastQrAt, connected: false, reason: 'Waiting for QR scan — scan the QR on this page to link WhatsApp' });
  // qrcode-terminal is a tiny zero-dependency package; the ASCII QR shows up
  // in Render Logs where the owner can scan it with the BOT number's
  // WhatsApp (Linked Devices → Link a Device). Never log the raw QR string.
  try {
    const qrcode = require('qrcode-terminal');
    console.log('\n===== GROUP GUARDIAN — SCAN THIS QR (bot number\'s WhatsApp → Linked Devices → Link a Device) =====');
    qrcode.generate(qr, { small: true });
    console.log('===== QR above is valid for ~2 minutes. A fresh QR is printed automatically if it expires. =====\n');
  } catch (e) {
    logger.error('wwebjs', 'Could not print QR: ' + e.message);
  }
  logger.warn('wwebjs', 'WhatsApp QR ready — scan it with the BOT number\'s WhatsApp (Linked Devices). A pairing code is also available: POST /api/whatsapp/pairing with the bot phone number.');
}

// --- Runtime Chrome install (see header note) ------------------------------
// The Chrome version the installed puppeteer expects, parsed from
// puppeteer's own data — never hard-coded, so a puppeteer upgrade keeps
// working. executablePath() returns the path when Chrome is present
// (the version is in the path); when it is missing it throws the same
// "Could not find Chrome (ver. X)" error the runtime logs showed.
function puppeteerChromeBuildId() {
  try {
    const p = require('puppeteer').executablePath();
    const m = String(p).match(/(\d+\.\d+\.\d+\.\d+)/);
    if (m) return m[1];
  } catch (e) {
    const m = String((e && e.message) || '').match(/ver\. (\d+\.\d+\.\d+\.\d+)/);
    if (m) return m[1];
  }
  return null;
}

function chromeExecutablePath(buildId) {
  try {
    const { computeExecutablePath } = require('@puppeteer/browsers');
    return computeExecutablePath({ browser: 'chrome', buildId, cacheDir: CHROME_CACHE_DIR });
  } catch (_) {
    return null;
  }
}

// Pre-flight check: is the Chrome download server reachable from this
// host at all? A HEAD request with a short timeout — if it times out,
// the download would hang forever, so fail fast instead and say so in
// the status (that points at a Docker install or another host, not
// another download attempt).
function probeChromeDownload(buildId, timeoutMs) {
  return new Promise((resolve) => {
    const url = `https://storage.googleapis.com/chrome-for-testing-public/${buildId}/linux64/chrome-linux64.zip`;
    let req;
    try {
      req = require('https').request(url, { method: 'HEAD' }, (res) => {
        resolve(`HEAD ${url} -> HTTP ${res.statusCode}`);
        res.resume();
      });
    } catch (e) {
      resolve(`HEAD ${url} -> ERROR ${e.message}`);
      return;
    }
    req.on('error', (e) => resolve(`HEAD ${url} -> ERROR ${e.message}`));
    req.setTimeout(timeoutMs, () => { try { req.destroy(); } catch (_) {} resolve(`HEAD ${url} -> TIMEOUT after ${timeoutMs}ms`); });
    req.end();
  });
}

// Direct Chrome download with plain https.get — the exact stack the
// HEAD probe uses. @puppeteer/browsers' own downloader (https.request
// + ProxyAgent) stalls at 0 bytes on Render even with the proxy env
// vars removed (proven 2026-11-28: two 5-minute attempts, 0 bytes
// each). This streams the zip straight to disk with progress, follows
// redirects, and is capped at 5 minutes.
function downloadChromeZip(url, destPath, timeoutMs) {
  return new Promise((resolve, reject) => {
    let done = false;
    let currentReq = null;
    let currentFile = null;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { if (currentReq) currentReq.destroy(); } catch (_) {}
      try { if (currentFile) currentFile.destroy(); } catch (_) {}
      reject(new Error('Chrome download timed out after 5 minutes (stalled — downloaded ' + chromeState.downloadedBytes + ' of ' + (chromeState.totalBytes || '?') + ' bytes)'));
    }, timeoutMs);
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };
    // The cache dir may not exist yet on a fresh host — the write
    // stream fails with ENOENT if its parent folder is missing.
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const get = (u, redirectsLeft) => {
      currentReq = require('https').get(u, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (redirectsLeft <= 0) return finish(new Error('Chrome download: too many redirects'));
          res.resume();
          get(new URL(res.headers.location, u).toString(), redirectsLeft - 1);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          return finish(new Error('Chrome download failed: server returned HTTP ' + res.statusCode + ' for ' + u));
        }
        chromeState.totalBytes = parseInt(res.headers['content-length'] || '0', 10) || 0;
        currentFile = fs.createWriteStream(destPath);
        currentFile.on('error', (e) => finish(e));
        res.on('data', (chunk) => {
          chromeState.downloadedBytes += chunk.length;
          const total = chromeState.totalBytes;
          chromeState.downloadPct = total ? Math.floor((chromeState.downloadedBytes / total) * 100) : 0;
        });
        res.on('error', (e) => finish(e));
        res.pipe(currentFile);
        currentFile.on('finish', () => finish(null));
      });
      currentReq.on('error', (e) => finish(e));
    };
    get(url, 5);
  });
}

// Make every binary in the extracted chrome-linux64 folder executable.
// The native `unzip` CLI preserves the zip's +x bits, but the `unzipper`
// fallback extracts everything as 0644 — then the main `chrome` binary
// gets chmodded by verify() but the helpers (chrome_crashpad_handler,
// chrome_sandbox, ...) stay non-executable, and Chrome aborts on launch
// with "posix_spawn ... chrome_crashpad_handler: Permission denied (13)"
// (proven on Suga 2026-11-29: --disable-crashpad flags alone do NOT stop
// Chrome from spawning the handler). Runs on every boot path, including
// an already-installed Chrome, so a broken earlier install heals itself.
function chmodChromeBinaries(targetDir) {
  const binDir = path.join(targetDir, 'chrome-linux64');
  let fixed = 0;
  try {
    for (const name of fs.readdirSync(binDir)) {
      const p = path.join(binDir, name);
      try {
        if (fs.statSync(p).isFile()) { fs.chmodSync(p, 0o755); fixed++; }
      } catch (_) {}
    }
  } catch (_) {}
  if (fixed) logger.info('wwebjs', `chmod +x on ${fixed} Chrome binaries in ${binDir}.`);
}

// Extract the downloaded Chrome zip into the cache folder puppeteer
// expects (…/chrome/linux-<buildId>/chrome-linux64/chrome) and verify
// the executable. extract-zip HANGS on Render (proven 2026-11-28:
// download finished 100% at 13:15, extraction still stuck 11 min
// later with no error — while the same code extracts the same zip
// locally in ~5s), so the native `unzip` CLI runs first (one process,
// no Node stream pipeline), with the streaming `unzipper` package as
// the fallback. Both are capped at 5 minutes so a stuck extraction
// fails fast instead of hanging the connect loop forever.
async function extractChromeZip(zipPath, buildId) {
  const targetDir = path.join(CHROME_CACHE_DIR, 'chrome', `linux-${buildId}`);
  fs.mkdirSync(targetDir, { recursive: true });
  const withTimeout = (promise, label) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(label + ' timed out after 5 minutes')), 5 * 60 * 1000)),
  ]);
  const verify = () => {
    const exe = path.join(targetDir, 'chrome-linux64', 'chrome');
    if (!fs.existsSync(exe)) throw new Error('Chrome zip extracted but the executable is missing at ' + exe);
    chmodChromeBinaries(targetDir);
    return exe;
  };
  // 1) Native unzip CLI.
  try {
    await withTimeout(new Promise((resolve, reject) => {
      const { spawn } = require('child_process');
      const child = spawn('unzip', ['-o', zipPath, '-d', targetDir], { stdio: ['ignore', 'pipe', 'pipe'] });
      let errOut = '';
      child.stderr.on('data', (d) => { errOut += d; });
      child.on('error', (e) => reject(e));
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error('unzip exited with code ' + code + (errOut ? ': ' + errOut.trim().slice(0, 200) : '')));
      });
    }), 'Chrome extraction (unzip CLI)');
    return verify();
  } catch (cliErr) {
    logger.warn('wwebjs', 'Native unzip extraction failed (' + cliErr.message + ') — trying the unzipper package instead.');
    try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch (_) {}
    fs.mkdirSync(targetDir, { recursive: true });
  }
  // 2) unzipper (streaming parser — a different mechanism from the
  // random-access yauzl reader that extract-zip uses).
  await withTimeout((async () => {
    const { createReadStream } = require('fs');
    const unzipper = require('unzipper');
    await new Promise((resolve, reject) => {
      createReadStream(zipPath)
        .pipe(unzipper.Extract({ path: targetDir }))
        .on('close', resolve)
        .on('error', reject);
    });
  })(), 'Chrome extraction (unzipper)');
  return verify();
}

// Guarantee Chrome exists before WhatsApp connects. Returns true when
// the executable is present (already installed, or just installed now).
// Runs at most once at a time; concurrent connect() calls wait for the
// install in progress instead of downloading twice.
async function ensureChrome() {
  if (chromeState.ready && chromeState.path && fs.existsSync(chromeState.path)) return true;
  if (chromeState.installing) {
    while (chromeState.installing) await new Promise((r) => setTimeout(r, 2000));
    return chromeState.ready && !!chromeState.path && fs.existsSync(chromeState.path);
  }
  const buildId = puppeteerChromeBuildId();
  if (!buildId) {
    chromeState.lastInstallError = 'Could not determine the Chrome version puppeteer expects';
    logger.error('wwebjs', chromeState.lastInstallError);
    return false;
  }
  chromeState.buildId = buildId;
  let exe = chromeExecutablePath(buildId);
  if (exe && fs.existsSync(exe)) {
    // Already installed — but an earlier install may have left the helper
    // binaries non-executable (unzipper fallback); fix permissions on
    // every boot so a broken install heals without a reinstall.
    try { chmodChromeBinaries(path.resolve(exe, '..', '..')); } catch (_) {}
    chromeState = { ...chromeState, ready: true, path: exe, lastInstallError: null };
    logger.info('wwebjs', `Chrome ${buildId} found at ${exe} — no install needed.`);
    return true;
  }
  // A previous install may have left a PARTIAL folder: the folder exists
  // but the executable is missing. Proven on Render 2026-11-28 — the
  // build cache restores the partial folder into the project dir, and
  // @puppeteer/browsers REFUSES to re-download while the folder exists
  // ("The browser folder ... exists but the executable ... is missing"),
  // so every install attempt fails the same way forever. Remove the
  // stale folder so the install starts clean.
  const chromeFolder = path.join(CHROME_CACHE_DIR, 'chrome', `linux-${buildId}`);
  if (fs.existsSync(chromeFolder)) {
    logger.warn('wwebjs', `Removing stale partial Chrome folder ${chromeFolder} (folder exists, executable missing) — reinstalling clean.`);
    try { fs.rmSync(chromeFolder, { recursive: true, force: true }); } catch (e) {
      logger.error('wwebjs', 'Could not remove stale Chrome folder: ' + e.message);
    }
  }
  chromeState.installing = true;
  chromeState.lastInstallError = null;
  chromeState.downloadedBytes = 0;
  chromeState.totalBytes = 0;
  chromeState.downloadPct = 0;
  setStatus({ connected: false, disabled: false, reason: `Installing Chrome ${buildId} (first start, ~1 min) — then WhatsApp will connect.` });
  logger.info('wwebjs', `Chrome ${buildId} not found under ${CHROME_CACHE_DIR} — installing it now at runtime (the build-time install did not reach the server).`);
  try {
    let installed = false;
    // On Render the download stalled for 10+ minutes with no error and
    // no progress (2026-11-28), so: probe reachability first, then cap
    // the download at 5 minutes — a stalled install must fail fast and
    // retry instead of hanging the connect loop forever.
    const probe = await probeChromeDownload(buildId, 10000);
    chromeState.lastInstallLog = 'Probe: ' + probe;
    logger.info('wwebjs', 'Chrome download probe: ' + probe);
    // The probe only checks Google. If Google is unreachable, skip it
    // and go straight to the GitHub release — do not block the second
    // source on the first one's failure.
    const googleReachable = !/TIMEOUT|ERROR/.test(probe);
    if (!googleReachable) logger.warn('wwebjs', 'Google CDN unreachable from this host — skipping it and trying the GitHub release.');
    // @puppeteer/browsers routes downloads through ProxyAgent, which
    // reads HTTP(S)_PROXY env vars. On Render those vars point at a
    // proxy that stalls large downloads: the direct HEAD probe above
    // returns HTTP 200, but the GET through the proxy receives 0 bytes
    // in 5 minutes (proven 2026-11-28). Direct internet works from
    // Render (the probe proves it), so drop the proxy vars — the
    // direct download below goes straight out.
    const proxyVars = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'].filter((v) => process.env[v]);
    if (proxyVars.length) {
      logger.warn('wwebjs', `Removing proxy env vars for the Chrome download (${proxyVars.join(', ')}) — the proxy stalls large downloads; direct works.`);
      for (const v of proxyVars) delete process.env[v];
    }
    process.env.NO_PROXY = '*';
    // @puppeteer/browsers' own downloader stalls at 0 bytes on Render
    // even with the proxy vars removed (proven 2026-11-28), so the
    // install() / CLI paths are NOT used here. Download the zip with
    // plain https.get (the exact stack the HEAD probe uses) and
    // extract it ourselves. Google first; the GitHub release second
    // (Render clones from GitHub on every deploy, so that host is
    // proven reachable from here).
    const googleUrl = `https://storage.googleapis.com/chrome-for-testing-public/${buildId}/linux64/chrome-linux64.zip`;
    const githubUrl = `https://github.com/abirpc67-lab/group-guardian/releases/download/chrome-${buildId}/chrome-${buildId}-linux64.zip`;
    const sources = googleReachable ? [['Google CDN', googleUrl], ['GitHub release', githubUrl]] : [['GitHub release', githubUrl]];
    const zipPath = path.join(CHROME_CACHE_DIR, `chrome-${buildId}-linux64.zip`);
    let lastDlErr = null;
    for (const [srcName, srcUrl] of sources) {
      try {
        chromeState.downloadedBytes = 0;
        chromeState.totalBytes = 0;
        chromeState.downloadPct = 0;
        logger.info('wwebjs', `Downloading Chrome ${buildId} from ${srcName}…`);
        await downloadChromeZip(srcUrl, zipPath, 5 * 60 * 1000);
        await extractChromeZip(zipPath, buildId);
        installed = true;
        logger.info('wwebjs', `Chrome ${buildId} downloaded from ${srcName} and extracted.`);
        break;
      } catch (e) {
        lastDlErr = e;
        chromeState.lastInstallLog = (chromeState.lastInstallLog ? chromeState.lastInstallLog + '\n' : '') + srcName + ': ' + e.message;
        logger.warn('wwebjs', `Chrome download from ${srcName} failed (${e.message})`);
        try { fs.rmSync(zipPath, { force: true }); } catch (_) {}
        // Clean a partial extraction before the next source tries.
        try { fs.rmSync(chromeFolder, { recursive: true, force: true }); } catch (_) {}
      }
    }
    if (!installed) throw lastDlErr || new Error('Chrome download failed from both sources');
    try { fs.rmSync(zipPath, { force: true }); } catch (_) {}
    if (!installed) throw new Error('Chrome install produced no result');
    exe = chromeExecutablePath(buildId);
    if (exe && fs.existsSync(exe)) {
      chromeState = { ready: true, path: exe, buildId, lastInstallError: null, lastInstallLog: null, installing: false };
      logger.info('wwebjs', `Chrome ${buildId} installed at ${exe}.`);
      setStatus({ connected: false, disabled: false, reason: 'Chrome installed — connecting to WhatsApp…' });
      return true;
    }
    throw new Error('Install finished but the Chrome executable is still missing at ' + (exe || CHROME_CACHE_DIR));
  } catch (e) {
    chromeState.installing = false;
    chromeState.lastInstallError = e.message;
    logger.error('wwebjs', 'Chrome install failed: ' + e.message);
    setStatus({ connected: false, disabled: false, reason: 'Chrome install failed: ' + e.message + ' — will retry.' });
    return false;
  }
}

async function connect(_opts = {}) {
  if (!isWhatsAppEnabled()) {
    setStatus({ connected: false, disabled: true, lastQrAt, botJid, reason: 'ENABLE_WHATSAPP is not "true" — refusing to connect. No QR, no session, no login attempted.' });
    logger.warn('wwebjs', status.reason);
    return { connected: false, disabled: true, reason: status.reason };
  }
  if (client && status.connected) {
    return { connected: true, disabled: false, botJid, reason: 'Already connected as ' + (botJid || 'bot') };
  }
  if (connecting) {
    return { connected: false, disabled: false, reason: 'Connection already in progress…' };
  }
  connecting = true;
  shouldReconnect = true;
  installRejectionGuard(); // keep 'auth timeout' rejections from killing the process (see above)

  let wwebjs;
  try {
    wwebjs = require('whatsapp-web.js');
  } catch (e) {
    connecting = false;
    setStatus({ connected: false, disabled: false, reason: 'whatsapp-web.js package not installed: ' + e.message });
    logger.error('wwebjs', status.reason);
    return { connected: false, disabled: false, reason: status.reason };
  }

  // Chrome must exist before the client is created — the runtime
  // installs it if the build did not (see ensureChrome). On failure the
  // reconnect loop retries, and ensureChrome runs again then.
  const chromeOk = await ensureChrome();
  if (!chromeOk) {
    connecting = false;
    scheduleReconnect();
    return { connected: false, disabled: false, reason: status.reason };
  }

  setStatus({ connected: false, disabled: false, reason: 'Connecting to WhatsApp… watch the logs for the QR.' });
  logger.info('wwebjs', 'Connecting to WhatsApp Web (LocalAuth, real Chrome)…');

  let next;
  try {
    const { Client, LocalAuth } = wwebjs;
    next = new Client({
      authStrategy: new LocalAuth({ dataPath: AUTH_DIR }),
      puppeteer: { headless: true, args: PUPPETEER_ARGS },
      // Auth timeout (2026-11-29): whatsapp-web.js defaults to 30s
      // (Client.js: authTimeoutMs || 30000) and throws a bare 'auth
      // timeout' rejection when WhatsApp Web's page is not ready in
      // time. On this slow 512 MB / 1-core host the page + handshake
      // take longer than 30s, so the process died with
      // ERR_UNHANDLED_REJECTION on every link attempt. 3 minutes
      // gives the slow host room; the rejection guard below covers
      // the rest. (0 does NOT disable it — the library falls back
      // to 30000 for falsy values, so a real number is required.)
      authTimeoutMs: 180000,
    });
  } catch (e) {
    connecting = false;
    setStatus({ connected: false, disabled: false, reason: 'Client creation failed: ' + e.message });
    logger.error('wwebjs', status.reason);
    scheduleReconnect();
    return { connected: false, disabled: false, reason: status.reason };
  }
  client = next;
  connecting = false;

  client.on('qr', (qr) => printQr(qr));

  // The page regenerates the pairing code every ~3 min while unpaired
  // and emits it here — keep the stored code fresh automatically.
  // NOTE: the event name is 'code' (Events.CODE_RECEIVED in
  // whatsapp-web.js/src/util/Constants.js), NOT 'code_received'.
  client.on('code', (code) => {
    storePairingCode(code);
    logger.info('wwebjs', 'Pairing code refreshed (code event).');
  });

  client.on('authenticated', () => {
    logger.info('wwebjs', 'WhatsApp Web session authenticated.');
  });

  client.on('ready', () => {
    reconnectAttempt = 0;
    try {
      botJid = (client.info && client.info.wid && client.info.wid._serialized) || null;
    } catch (_) {
      botJid = null;
    }
    setStatus({ connected: true, disabled: false, botJid, reason: 'Connected as ' + (botJid || 'bot') });
    setSessionStatus('connected');
    logger.info('wwebjs', 'WhatsApp connected as ' + (botJid || 'bot') + ' — GROUP GUARDIAN is live in the group.');
    // Bot-online announcement (merged template bot_online; OFF by default
    // so restarts do not spam the group — enable it from the Dashboard).
    try {
      const { renderTemplate } = require('./messageTemplates');
      const text = renderTemplate('bot_online', {
        bot_status: 'Online',
        monitoring_status: 'Active',
        database_status: 'Connected',
        spam_status: 'Active',
        link_status: 'Active',
      });
      const gid = config.GROUP_JID;
      if (text && gid && !String(gid).includes('DEMO')) {
        client.sendMessage(gid, text).catch(() => {});
      }
    } catch (_) {
      // Never break the connect flow on a template failure.
    }
  });

  client.on('auth_failure', (msg) => {
    logger.error('wwebjs', 'Auth failure — saved session is invalid, clearing it: ' + (msg || ''));
    botJid = null;
    setStatus({ connected: false, botJid: null, reason: 'Auth failure — session cleared, scan a fresh QR.' });
    setSessionStatus('disconnected');
    clearSession();
    // Destroy the dead client, then re-initialize for a fresh QR.
    destroyClient().finally(() => scheduleReconnect());
  });

  client.on('disconnected', (reason) => {
    botJid = null;
    setStatus({ connected: false, botJid: null });
    setSessionStatus('disconnected');
    if (reason === 'LOGOUT') {
      // Logged out from the phone — the saved session is dead.
      shouldReconnect = false;
      clearSession();
      setStatus({ connected: false, disabled: false, reason: 'Logged out from WhatsApp — scan a fresh QR to reconnect.' });
      logger.warn('wwebjs', 'Logged out (LOGOUT) — session cleared. A fresh QR is needed.');
      destroyClient().catch(() => {});
    } else {
      logger.warn('wwebjs', `Disconnected (${reason || 'unknown'}) — reconnecting…`);
      setStatus({ connected: false, disabled: false, reason: `Disconnected (${reason || 'unknown'}) — reconnecting…` });
      destroyClient().finally(() => scheduleReconnect());
    }
  });

  client.on('message', (msg) => {
    onMessage(msg).catch((e) => logger.logError('wwebjs', e));
  });

  client.on('group_join', (notification) => {
    onParticipantsUpdate(notification, true).catch((e) => logger.logError('wwebjs', e));
  });

  client.on('group_leave', (notification) => {
    onParticipantsUpdate(notification, false).catch((e) => logger.logError('wwebjs', e));
  });

  try {
    await client.initialize();
  } catch (e) {
    setStatus({ connected: false, disabled: false, reason: 'Initialize failed: ' + e.message });
    logger.error('wwebjs', status.reason);
    await destroyClient(); // kill the failed client's Chrome before retrying
    scheduleReconnect();
    return { connected: false, disabled: false, reason: status.reason };
  }

  // Auto pairing code: when BOT_PHONE_NUMBER is configured on the server
  // (Render env), request a code so the owner never has to send the
  // number again. The code is printed in the logs and served by GET
  // /api/whatsapp/pairing. Verified 2026-11-28 that requesting a code
  // does NOT stop the QR flow (fresh QRs keep coming), so QR and code
  // coexist. Only after the first QR is captured, only while still
  // unconnected, and only for THIS client (a reconnect starts its own
  // cycle). Only 3 attempts, 20s apart: if WhatsApp's server is refusing
  // codes (it did on 2026-11-28 after one code was issued — the page
  // throws a bare minified error "t"), hammering it every 10s only makes
  // a rate limit worse. The QR stays available the whole time, and the
  // owner can request a fresh code later from the dashboard button.
  if (config.BOT_PHONE_NUMBER) {
    const myClient = client;
    let attempts = 0;
    const timer = setInterval(() => {
      if (status.connected || client !== myClient || !myClient) { clearInterval(timer); return; }
      if (!lastQr) return; // wait until the first QR is captured
      attempts += 1;
      if (attempts > 3) {
        clearInterval(timer);
        logger.warn('wwebjs', 'Auto pairing-code requests stopped after 3 failures — WhatsApp is refusing codes right now. The QR still works; the owner can request a code later from the dashboard.');
        return;
      }
      requestPairingCode(config.BOT_PHONE_NUMBER).then((r) => {
        if (r.ok) {
          clearInterval(timer);
          console.log(`\n===== GROUP GUARDIAN — PAIRING CODE (bot number +${config.BOT_PHONE_NUMBER}) =====`);
          console.log(`===== Type this code in the bot number's WhatsApp → Linked Devices → Link a Device → "Link with phone number instead": ${r.code} =====\n`);
        }
      }).catch((e) => logger.logError('wwebjs', e));
    }, 20000);
  }

  return { connected: false, disabled: false, reason: 'Connecting — watch the logs for the QR (or use pairing code).' };
}

// Destroy the current client (kills its Chrome). Safe to call when the
// client is already dead — errors are swallowed.
async function destroyClient() {
  const c = client;
  client = null;
  if (!c) return;
  try {
    await c.destroy();
  } catch (_) {
    // Already dead — nothing to clean up.
  }
}

async function disconnect() {
  shouldReconnect = false;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  await destroyClient();
  connecting = false;
  botJid = null;
  setStatus({ connected: false, disabled: !isWhatsAppEnabled(), botJid: null, reason: 'Disconnected by owner' });
  setSessionStatus('disconnected');
  logger.info('wwebjs', 'WhatsApp disconnected by owner.');
  return getStatus();
}

// Pairing code via whatsapp-web.js' BUILT-IN flow (v1.26+):
// client.requestPairingCode(phone) returns the 8-char code the owner
// types into WhatsApp (Linked Devices → Link with phone number) instead
// of scanning the QR. Uses the official WhatsApp Web phone-linking API
// (WAWebAltDeviceLinkingApi) — the same flow as linking WhatsApp Web by
// phone number. Verified live 2026-11-28 (returned a real 8-char code).
// The code is stored (lastPairingCode) and served by GET /api/whatsapp/pairing.
async function requestPairingCode(phoneNumber) {
  if (!isWhatsAppEnabled()) {
    return { ok: false, reason: 'whatsapp_disabled — ENABLE_WHATSAPP is not "true"' };
  }
  if (!client) {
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
    const code = await client.requestPairingCode(clean);
    storePairingCode(code);
    logger.info('wwebjs', `Pairing code issued for +${clean} (valid a few minutes — type it into WhatsApp → Linked Devices → Link with phone number).`);
    return { ok: true, code: lastPairingCode };
  } catch (e) {
    // WhatsApp Web's minified page code throws bare single-letter errors
    // (observed: "t" from WAWebAltDeviceLinkingApi.startAltLinkingFlow).
    // That is not a useful message on its own: on 2026-11-28 the library
    // issued one real code (T6TAFV2F) and every later request failed with
    // "t" — consistent with WhatsApp rate-limiting the pairing-code flow
    // for this number/IP after a code is issued and never used. Say so
    // plainly instead of returning the bare letter.
    const raw = e && e.message ? String(e.message) : 'Unknown error';
    logger.error('wwebjs', 'Pairing code failed: ' + raw);
    const reason = raw.length <= 2
      ? `WhatsApp refused the pairing-code request (page error: "${raw}") — this usually means WhatsApp is rate-limiting codes for this number right now (one code was already issued and never used). Scan the QR instead, or try a code again in a while.`
      : raw;
    return { ok: false, reason };
  }
}

// Remove a member from a group.
// - DEMO mode (WhatsApp disabled or no client): NO connection is attempted.
//   The removal is recorded as done (simulated) so the warning engine can
//   mark the member removed in the DB. Returns { removed: true, simulated: true }.
// - LIVE mode (owner approved + ENABLE_WHATSAPP=true + connected client):
//   calls the real WhatsApp Web group-participant removal.
async function removeGroupParticipant(groupJid, memberJid) {
  if (!isWhatsAppEnabled() || !client) {
    logger.info('wwebjs', `Simulated group removal (WhatsApp disabled): ${memberJid} from ${groupJid} — recorded as removed, no connection attempted.`);
    return { removed: true, simulated: true, reason: 'whatsapp_disabled' };
  }
  try {
    const chat = await client.getChatById(groupJid);
    await chat.removeParticipants([memberJid]);
    logger.info('wwebjs', `Group removal executed for ${memberJid} in ${groupJid}.`);
    return { removed: true, simulated: false };
  } catch (e) {
    logger.error('wwebjs', 'Group removal failed: ' + e.message);
    return { removed: false, simulated: false, reason: e.message };
  }
}

// Compatibility wrapper: route one message through the moderation engine.
// Accepts a whatsapp-web.js Message (has .from) or a normalized object
// ({ senderJid, text, ... }). In DEMO mode it only logs and ignores.
async function handleIncomingMessage(msg, engineOverride) {
  if (!isWhatsAppEnabled() || !client) {
    logger.warn('wwebjs', 'handleIncomingMessage called while WhatsApp is disabled — message ignored (DEMO mode).');
    return { action: 'ignored', reason: 'whatsapp_disabled' };
  }
  try {
    if (msg && msg.from && (msg.body !== undefined || msg.type)) return routeMessage(msg);
    const eng = engineOverride || getEngine();
    const res = eng.processMessage(msg);
    if (res.action === 'warn' && res.violation) {
      const warnings = require('./warnings');
      const w = warnings.issueWarning(msg.senderJid, msg.senderName, res.violation.reason, res.violation.type, 'GROUP GUARDIAN');
      return { ...res, warning: w };
    }
    return res;
  } catch (e) {
    logger.logError('wwebjs', e);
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
  _internals: { normalizeMessage, resolveGroupJid, ensureChrome, getChromeState: () => ({ ...chromeState }) },
};
