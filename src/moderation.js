// GROUP GUARDIAN — moderation engine (rule-based, DEMO data only)
// No AI moderation (budget ৳0). Group calls cannot be controlled — not implemented.
const db = require('./db');
const logger = require('./logger');

const URL_RE = /https?:\/\/[^\s]+|www\.[^\s]+/gi;
const REFERRAL_PATTERNS = [
  /ref(er(r)?al)?[=\/?]/i, /referral/i, /affiliate/i, /invite[=\/?]/i,
  /[?&](ref|r|referral|aff|invite)=/i, /\/ref\//i, /\/r\//i,
  /bit\.ly/i, /tinyurl\.com/i, /t\.co\//i, /cutt\.ly/i, /shorturl/i,
];
const SUSPICIOUS_PROMO_PATTERNS = [
  /earn[- ]?money[- ]?fast/i, /double your money/i, /free (money|cash|gift|iphone|prize)/i,
  /click here to (win|earn|claim)/i, /limited (offer|time)/i, /100% (free|guaranteed|profit)/i,
  /make \$\d+/i, /invest(ment)? (now|today)/i, /crypto.*(double|guaranteed|profit)/i,
];
const MEDIA_TYPES = ['image', 'video', 'audio', 'voice', 'document', 'sticker', 'gif'];

function extractLinks(text) {
  if (!text) return [];
  return (text.match(URL_RE) || []).map((u) => u.trim());
}
function isReferralLink(url) {
  return REFERRAL_PATTERNS.some((p) => p.test(url));
}
function isSuspiciousPromo(text, url) {
  const hay = `${text || ''} ${url || ''}`;
  return SUSPICIOUS_PROMO_PATTERNS.some((p) => p.test(hay));
}
function classifyLink(url, text) {
  if (isReferralLink(url)) return 'referral';
  if (isSuspiciousPromo(text, url)) return 'suspicious_promo';
  return 'plain';
}

// --- Bad-words filter (user order 2026-11-27 ~21:38) ---
// Banned list lives in group_settings key 'banned_words' as a JSON array, so
// the owner can edit it from the dashboard (POST /api/settings).
function getBannedWords() {
  try {
    const raw = db.getSetting('banned_words', '[]');
    if (!raw) return [];
    try { const arr = JSON.parse(raw); if (Array.isArray(arr)) return arr.filter(Boolean); } catch (_) {}
    return String(raw).split(',').map((w) => w.trim()).filter(Boolean);
  } catch (e) { return []; }
}
// Returns the first banned word found in text, or null.
// ASCII words match on word boundaries (so "class" does not match "ass");
// Bengali-script words match as substrings (JS \b does not cover Bengali).
function findBannedWord(text) {
  if (!text) return null;
  const lower = text.toLowerCase();
  for (const word of getBannedWords()) {
    const w = String(word).trim();
    if (!w) continue;
    if (/^[a-z]+$/i.test(w)) {
      const re = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(text)) return w;
    } else if (lower.includes(w.toLowerCase())) {
      return w;
    }
  }
  return null;
}

function createModerationEngine(dbPath) {
  if (dbPath) db.openDatabase(dbPath);
  // In-memory recent-message window for spam detection (per sender).
  const recent = new Map(); // jid -> [{ text, type, at, links }]

  function prune(jid, now, windowMs) {
    const list = (recent.get(jid) || []).filter((m) => now - m.at <= windowMs);
    recent.set(jid, list);
    return list;
  }
  function recordHistory(msg) {
    try {
      const d = db.getDb();
      const links = extractLinks(msg.text || '');
      d.prepare(
        'INSERT INTO message_history (member_jid, message_id, message_text, message_type, media_type, has_link) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(msg.senderJid, msg.id || null, (msg.text || '').slice(0, 500), msg.type || 'text', msg.mediaType || null, links.length ? 1 : 0);
    } catch (e) { logger.logError('moderation', e); }
  }

  // Main entry: feed a simulated message object.
  // msg: { id, senderJid, senderName, text, type:'text'|'media', mediaType, isGroupAdmin, isBotAdmin }
  // Returns { action: 'allow'|'warn', violation: null|{type, reason, detail}, reasons: [] }
  function processMessage(msg) {
    const settings = db.getSettings();
    const isAdmin = !!(msg.isGroupAdmin || msg.isBotAdmin || db.isGroupAdmin(msg.senderJid) || db.isBotAdmin(msg.senderJid));
    const now = Date.now();
    const reasons = [];
    let violation = null;

    // Ensure member exists (DEMO only)
    if (msg.senderJid && msg.senderName) {
      db.upsertMember(msg.senderJid, msg.senderName, { isGroupAdmin: !!msg.isGroupAdmin, isBotAdmin: !!msg.isBotAdmin });
    }
    recordHistory(msg);

    if (isAdmin) {
      return { action: 'allow', violation: null, reasons: ['admin_exempt'], isAdmin: true };
    }

    const text = msg.text || '';
    const links = extractLinks(text);

    // --- Link protection ---
    if (links.length && settings.block_links === 'true') {
      for (const url of links) {
        const kind = classifyLink(url, text);
        const blocked =
          (kind === 'referral' && settings.block_referral_links === 'true') ||
          (kind === 'suspicious_promo' && settings.block_suspicious_promo_links === 'true') ||
          kind === 'plain';
        if (blocked) {
          violation = { type: kind === 'plain' ? 'link' : kind, reason: `Unauthorized ${kind} link: ${url}`, detail: url };
          reasons.push(violation.type);
          try {
            db.getDb().prepare(
              'INSERT INTO link_logs (member_jid, member_name, url, link_type, action, reason) VALUES (?, ?, ?, ?, ?, ?)'
            ).run(msg.senderJid, msg.senderName || null, url, kind, 'warn', violation.reason);
          } catch (e) { logger.logError('moderation', e); }
          break;
        }
      }
    }

    // --- Media protection ---
    if (!violation && msg.type === 'media' && msg.mediaType && MEDIA_TYPES.includes(msg.mediaType)) {
      const key = `block_media_${msg.mediaType}`;
      if (settings[key] === 'true') {
        violation = { type: 'media', reason: `Unauthorized ${msg.mediaType} media is blocked for regular members`, detail: msg.mediaType };
        reasons.push('media:' + msg.mediaType);
        try {
          db.getDb().prepare(
            'INSERT INTO media_logs (member_jid, member_name, media_type, action, reason) VALUES (?, ?, ?, ?, ?)'
          ).run(msg.senderJid, msg.senderName || null, msg.mediaType, 'warn', violation.reason);
        } catch (e) { logger.logError('moderation', e); }
      }
    }

    // --- Bad-words filter ---
    // Message is "deleted" (simulated in test mode — the caller deletes it
    // via Baileys in live mode) and the sender earns a warning on the same
    // 1/3 → 2/3 → 3/3 ladder. Admins are exempt (checked above).
    if (!violation && msg.type === 'text' && text && settings.badwords_protection !== 'false') {
      const bad = findBannedWord(text);
      if (bad) {
        violation = { type: 'badword', reason: `Banned word used: ${bad}`, detail: bad };
        reasons.push('badword');
      }
    }

    // --- Spam protection ---
    if (!violation && settings.spam_protection === 'true') {
      const windowMs = parseInt(settings.repeat_window_seconds || '60', 10) * 1000;
      const floodWindowMs = parseInt(settings.flood_window_seconds || '10', 10) * 1000;
      const floodLimit = parseInt(settings.flood_limit || '5', 10);
      const repeatLimit = parseInt(settings.repeat_limit || '3', 10);
      const list = prune(msg.senderJid, now, Math.max(windowMs, floodWindowMs));
      list.push({ text, type: msg.type || 'text', mediaType: msg.mediaType || null, at: now, links });
      recent.set(msg.senderJid, list);

      // Flooding: many messages fast
      const inFloodWindow = list.filter((m) => now - m.at <= floodWindowMs);
      if (inFloodWindow.length > floodLimit) {
        violation = { type: 'spam_flood', reason: `Flooding: ${inFloodWindow.length} messages in ${floodWindowMs / 1000}s`, detail: String(inFloodWindow.length) };
        reasons.push('spam_flood');
      } else if (text) {
        // Repeated identical message
        const same = list.filter((m) => m.text === text && now - m.at <= windowMs);
        if (same.length >= repeatLimit) {
          violation = { type: 'spam_repeat', reason: `Repeated message ${same.length} times`, detail: text.slice(0, 100) };
          reasons.push('spam_repeat');
        }
      }
      // Duplicate links
      if (!violation && links.length) {
        const dupLinks = list.flatMap((m) => m.links || []).filter((u) => links.includes(u));
        if (dupLinks.length >= repeatLimit) {
          violation = { type: 'spam_duplicate_link', reason: `Duplicate link sent ${dupLinks.length} times`, detail: links[0] };
          reasons.push('spam_duplicate_link');
        }
      }
      // Sticker / media spam
      if (!violation && (msg.mediaType === 'sticker' || msg.type === 'media')) {
        const recentMedia = list.filter((m) => m.type === 'media' && now - m.at <= windowMs);
        if (recentMedia.length >= repeatLimit) {
          violation = { type: 'spam_media', reason: `Media/sticker spam: ${recentMedia.length} media messages`, detail: msg.mediaType || 'media' };
          reasons.push('spam_media');
        }
      }
      if (violation && violation.type.startsWith('spam')) {
        try {
          db.getDb().prepare(
            'INSERT INTO spam_logs (member_jid, member_name, spam_type, message_text, action) VALUES (?, ?, ?, ?, ?)'
          ).run(msg.senderJid, msg.senderName || null, violation.type, text.slice(0, 500), 'warn');
        } catch (e) { logger.logError('moderation', e); }
      }
    }

    if (violation) {
      db.logModeration({
        memberJid: msg.senderJid, memberName: msg.senderName, action: 'warn',
        violationType: violation.type, reason: violation.reason,
        messageId: msg.id || null, messageText: text.slice(0, 500),
      });
      return { action: 'warn', violation, reasons, isAdmin: false };
    }
    return { action: 'allow', violation: null, reasons, isAdmin: false };
  }

  function resetSpamWindow(jid) { recent.delete(jid); }

  return { processMessage, extractLinks, isReferralLink, isSuspiciousPromo, classifyLink, resetSpamWindow, getBannedWords, findBannedWord, MEDIA_TYPES };
}

module.exports = { createModerationEngine, extractLinks, isReferralLink, isSuspiciousPromo, classifyLink, getBannedWords, findBannedWord, MEDIA_TYPES };
