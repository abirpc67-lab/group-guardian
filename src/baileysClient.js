// GROUP GUARDIAN — Baileys WhatsApp client wrapper (DISABLED by default)
// HARD LIMIT: no connection, no QR, no session, no login unless the owner
// explicitly approves AND ENABLE_WHATSAPP is exactly "true".
// Baileys is lazily required ONLY inside this module — never at server startup —
// so the server and dashboard run even if Baileys is absent.
const { isWhatsAppEnabled } = require('./config');
const logger = require('./logger');

let sock = null;
let status = { connected: false, disabled: true, reason: 'ENABLE_WHATSAPP is not "true" — WhatsApp connection disabled by default' };

function getStatus() { return { ...status }; }

async function connect(_opts = {}) {
  if (!isWhatsAppEnabled()) {
    status = { connected: false, disabled: true, reason: 'ENABLE_WHATSAPP is not "true" — refusing to connect. No QR, no session, no login attempted.' };
    logger.warn('baileys', status.reason);
    return { connected: false, disabled: true, reason: status.reason };
  }
  // Only reachable with explicit owner approval + ENABLE_WHATSAPP=true.
  let baileys;
  try {
    baileys = require('@whiskeysockets/baileys');
  } catch (e) {
    status = { connected: false, disabled: false, reason: 'Baileys package not installed: ' + e.message };
    logger.error('baileys', status.reason);
    return { connected: false, disabled: false, reason: status.reason };
  }
  // NOTE: real connection code lives here but is never reached in DEMO mode.
  // It would use baileys.makeWASocket with auth state — intentionally not
  // executed without approval. This stub records the attempt and refuses
  // to auto-connect in this build.
  status = { connected: false, disabled: false, reason: 'Baileys loaded, but live connection is not activated in this DEMO build. Owner approval required.' };
  logger.warn('baileys', status.reason);
  return { connected: false, disabled: false, reason: status.reason, baileysAvailable: !!baileys };
}

async function disconnect() {
  if (sock) { try { sock.end(); } catch (_) {} sock = null; }
  status = { connected: false, disabled: !isWhatsAppEnabled(), reason: 'Disconnected' };
  return status;
}

// Called by the (disabled) live path only: route an incoming message through
// the moderation engine. Never invoked in DEMO mode.
function handleIncomingMessage(_msg, _engine) {
  logger.warn('baileys', 'handleIncomingMessage called while WhatsApp is disabled — message ignored (DEMO mode).');
  return { action: 'ignored', reason: 'whatsapp_disabled' };
}

// Remove a member from a group.
// - DEMO mode (WhatsApp disabled): NO connection is attempted. The removal is
//   recorded as done (simulated) so the warning engine can mark the member
//   removed in the DB. Returns { removed: true, simulated: true }.
// - LIVE mode (owner approved + ENABLE_WHATSAPP=true + connected socket):
//   calls the real Baileys group-participant removal:
//   sock.groupParticipantsUpdate(groupJid, [memberJid], 'remove').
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

module.exports = { connect, disconnect, getStatus, handleIncomingMessage, removeGroupParticipant };
