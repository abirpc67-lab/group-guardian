// GROUP GUARDIAN — DEMO seed data (all fake, clearly labeled DEMO)
// Never use any real person's name, number or message.
const db = require('./db');
const { createAdmin } = require('./admin');

function seedDemo() {
  const d = db.getDb();
  const memberCount = d.prepare('SELECT COUNT(*) AS c FROM members').get().c;
  if (memberCount > 0) return { seeded: false, reason: 'members already exist' };

  const members = [
    { jid: 'demo-member-01@demo.local', name: 'Demo Member 01', admin: false },
    { jid: 'demo-member-02@demo.local', name: 'Demo Member 02', admin: false },
    { jid: 'demo-member-03@demo.local', name: 'Demo Member 03', admin: false },
    { jid: 'demo-member-04@demo.local', name: 'Demo Member 04', admin: false },
    { jid: 'demo-member-05@demo.local', name: 'Demo Member 05', admin: false },
    { jid: 'demo-member-06@demo.local', name: 'Demo Member 06', admin: false },
    { jid: 'demo-admin-01@demo.local', name: 'Demo Group Admin 01', admin: true },
    { jid: 'demo-member-08@demo.local', name: 'Demo Member 08', admin: false },
  ];
  for (const m of members) {
    db.upsertMember(m.jid, m.name, { isGroupAdmin: m.admin });
  }
  // Demo dashboard admin (bot admin level — separate from group admin)
  try { createAdmin('Demo Bot Admin', 'demo-bot-admin@demo.local', 'bot_admin', 'demo-password-change-me'); } catch (_) {}

  // Demo warnings: member 02 at 1/3, member 03 at 2/3
  const warnings = require('./warnings');
  warnings.issueWarning('demo-member-02@demo.local', 'Demo Member 02', 'Demo: unauthorized link shared', 'link', 'Demo Group Admin 01');
  warnings.issueWarning('demo-member-03@demo.local', 'Demo Member 03', 'Demo: unauthorized link shared', 'link', 'Demo Group Admin 01');
  warnings.issueWarning('demo-member-03@demo.local', 'Demo Member 03', 'Demo: repeated spam message', 'spam_repeat', 'Demo Group Admin 01');

  // Demo logs
  db.logModeration({ memberJid: 'demo-member-02@demo.local', memberName: 'Demo Member 02', action: 'warn', violationType: 'link', reason: 'Demo: unauthorized link shared' });
  db.logModeration({ memberJid: 'demo-member-04@demo.local', memberName: 'Demo Member 04', action: 'delete', violationType: 'media', reason: 'Demo: unauthorized image deleted (simulated)' });
  d.prepare("INSERT INTO link_logs (member_jid, member_name, url, link_type, action, reason) VALUES (?, ?, ?, ?, ?, ?)")
    .run('demo-member-02@demo.local', 'Demo Member 02', 'https://demo-example.com/promo', 'plain', 'warn', 'Demo: unauthorized link');
  d.prepare("INSERT INTO spam_logs (member_jid, member_name, spam_type, message_text, action) VALUES (?, ?, ?, ?, ?)")
    .run('demo-member-03@demo.local', 'Demo Member 03', 'spam_repeat', 'Demo repeated message text', 'warn');
  d.prepare("INSERT INTO media_logs (member_jid, member_name, media_type, action, reason) VALUES (?, ?, ?, ?, ?)")
    .run('demo-member-04@demo.local', 'Demo Member 04', 'image', 'warn', 'Demo: unauthorized image');
  d.prepare("INSERT INTO bot_sessions (session_id, status) VALUES (?, ?)").run('demo-session-001', 'disabled');
  d.prepare("INSERT INTO bot_activity_logs (level, component, message) VALUES (?, ?, ?)")
    .run('info', 'server', 'GROUP GUARDIAN started in DEMO mode — WhatsApp disabled');
  return { seeded: true, members: members.length };
}

module.exports = { seedDemo };
