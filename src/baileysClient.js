// GROUP GUARDIAN — Baileys client (RETIRED 2026-11-28)
// ---------------------------------------------------------------------------
// This file is now a thin compatibility shim. The Baileys client was
// replaced by whatsapp-web.js (src/wwebjsClient.js) because WhatsApp's
// server blocked Baileys outright (pairing codes failed 13 times with
// "Couldn't link device", constant 428 disconnects, fresh sockets 401).
// The shim exists so the one other importer — src/warnings.js, which calls
// removeGroupParticipant() on the 3rd-warning auto-remove — keeps working
// WITHOUT any change to the warnings engine. New code should require
// './wwebjsClient' directly (src/server.js already does).
// Same exported interface as before: connect, disconnect, getStatus,
// getLastQr, getLastPairingCode, handleIncomingMessage,
// removeGroupParticipant, requestPairingCode.
module.exports = require('./wwebjsClient');
