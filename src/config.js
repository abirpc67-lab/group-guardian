// GROUP GUARDIAN — config
// All data is SIMULATED / DEMO. WhatsApp connection is DISABLED by default.
// Never set ENABLE_WHATSAPP=true without the owner's explicit approval.
const path = require('path');

const config = {
  // Explicit opt-in only: must be exactly the string "true".
  ENABLE_WHATSAPP: process.env.ENABLE_WHATSAPP || 'false',
  PORT: parseInt(process.env.PORT || '3000', 10),
  HOST: process.env.HOST || '0.0.0.0',
  DB_PATH: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'group-guardian-demo.db'),
  GROUP_NAME: process.env.GROUP_NAME || 'Online Earning BD (DEMO)',
  GROUP_JID: process.env.GROUP_JID || 'demo-group@demo.local',
  // The bot number's phone in international digits (e.g. 8801350482950).
  // Set as the BOT_PHONE_NUMBER env var on the host (Render). When set, the
  // bot auto-requests a pairing code on every fresh connect, so the owner
  // never has to send the number again — the code is in the logs and in
  // GET /api/whatsapp/pairing. No QR scan needed for the code path.
  BOT_PHONE_NUMBER: (process.env.BOT_PHONE_NUMBER || '').replace(/[^0-9]/g, ''),
  BOT_NAME: 'GROUP GUARDIAN',
  // Hosting decisions (from Phase 1 Feasibility Report — not deployed here)
  HOSTING_PRIMARY: 'Enzonic Free Forever',
  HOSTING_BACKUP: 'Google Cloud e2-micro Always Free',
  // Group calls cannot be controlled by any integration — never claim otherwise.
  GROUP_CALLS_CONTROLLABLE: false,
  // Moderation defaults
  DEFAULT_SETTINGS: {
    link_protection: 'true',
    block_links: 'true',
    block_referral_links: 'true',
    block_suspicious_promo_links: 'true',
    spam_protection: 'true',
    flood_limit: '5',
    flood_window_seconds: '10',
    repeat_limit: '3',
    repeat_window_seconds: '60',
    block_media_image: 'true',
    block_media_video: 'true',
    block_media_audio: 'true',
    block_media_voice: 'true',
    block_media_document: 'true',
    block_media_sticker: 'true',
    block_media_gif: 'true',
    welcome_enabled: 'true',
    // 3rd-warning removal is AUTO by default (user order 2026-11-27 ~21:37):
    // the BOT itself removes the member on warning 3/3. Turn the toggle OFF
    // in the dashboard to go back to manual admin removal.
    auto_remove_on_3rd_warning: 'true',
    max_warnings: '3',
    // Bad-words filter (user order 2026-11-27 ~21:38): ON by default.
    // A regular member's message containing any of these words is deleted
    // (simulated in test mode) and earns a warning on the same 1/3 → 2/3 → 3/3
    // ladder. Stored as a JSON array so the owner can edit it from the dashboard.
    badwords_protection: 'true',
    banned_words: JSON.stringify([
      // English (common abusive words)
      'fuck', 'shit', 'bitch', 'bastard', 'asshole', 'dick', 'pussy',
      'slut', 'whore', 'motherfucker', 'fucker', 'bullshit', 'cunt',
      // Bengali script (common abusive words)
      'শালা', 'হারামজাদা', 'বোকাচোদা', 'মাদারচোদ', 'খানকি', 'বেশ্যা',
      'বাইনচোদ', 'চুদির', 'কুত্তা', 'শুয়োরের বাচ্চা',
      // Banglish / transliterated (as typed in WhatsApp chats)
      'shala', 'haramjada', 'bokachoda', 'madarchod', 'khanki',
      'bainchod', 'kutta', 'chudi', 'bessa',
    ]),
  },
  WELCOME_TEMPLATE:
    'Welcome to {group}, {name}! 👋 This group is protected by GROUP GUARDIAN. Please read the group rules: no unauthorized links, no spam, no unauthorized media, no bad words. 3 warnings (1/3 → 2/3 → 3/3) lead to automatic removal by the bot. Thank you!',
};

function isWhatsAppEnabled() {
  return config.ENABLE_WHATSAPP === 'true';
}

module.exports = { config, isWhatsAppEnabled };
