// GROUP GUARDIAN — merged message templates (single source of truth)
//
// Merged 2026-11-28 from two sources:
//   (1) The owner's 20 templates (Google Play Points community) — the base.
//   (2) The repo's earlier templates (GROUP-GUARDIAN-Message-Templates.md) —
//       merged in where they added something the owner's set lacked:
//       the "no group calls" rule (now rule 9 in the rules template).
//
// Every template is editable from the Dashboard (💬 Message Templates):
// text override + enable/disable + preview + restore default. Overrides live
// in group_settings as `template_<id>` (text) and `template_<id>_enabled`
// ('true'/'false'); deleting both keys restores the default below.
//
// Implementation rules the owner set for these templates:
//   1. Every warning is saved in the database (warnings.issueWarning).
//   2. Warning count persists even after bot restart (members.warning_count).
//   3. First warning = 1/3, second = 2/3, third = 3/3.
//   4. Third-warning removal happens only after the removal action succeeds.
//   5. Admins are exempt from ordinary automatic warnings and removal.
//   6. No duplicate warnings for the same violation.
//   7. No welcome message before the member successfully joins.
//   8. Never claim a link/message/member was removed unless it actually was.
//   9. Every message editable from the Dashboard.
//  10. Admin can Enable, Disable, Preview and Restore Default per template.
//  11. Warning messages support Bengali and English text.
//  12. All moderation rules configurable from the Dashboard.
'use strict';

const TEMPLATES = [
  {
    id: 'welcome',
    name: 'Welcome Message',
    group: 'Join',
    description: 'Sent when a new member joins the group.',
    defaultEnabled: true,
    text: `🎉 Welcome to Online Earning BD!

আসসালামু আলাইকুম, {member_name}! 👋💚

আমাদের Google Play Points Community-তে তোমাকে আন্তরিক স্বাগতম!

🌟 What You Can Explore Here:

🎮 Google Play Points Updates
🎁 Latest Points Offers
💎 Google Play Rewards
🏆 Points Collection & Redeem Information
🌍 Country-Based Offers & Updates
📢 Google Play Promotions
🤝 Tips, Discussions & Member Support

📌 Community Guidelines:

🔹 No Spam or Unwanted Promotions.
🔹 No Unauthorized Links.
🔹 No Abusive Language or Harassment.
🔹 No Fake Offers or Misleading Information.
🔹 Respect Every Member.
🔹 Share Only Relevant Google Play Points Content.

💚 Let's Explore, Share & Enjoy Google Play Points Together!

━━━━━━━━━━━━━━━━━━
🛡️ GROUP GUARDIAN
Stay Updated • Share Rewards • Stay Safe`,
  },
  {
    id: 'warn1_abusive',
    name: 'First Warning — Abusive Language',
    group: 'Warnings',
    description: 'First warning (1/3) when a member uses abusive language.',
    defaultEnabled: true,
    text: `⚠️ Community Rule Violation!

Hey {member_name},

তোমার মেসেজে আপত্তিকর বা অশালীন ভাষা পাওয়া গেছে।

আমাদের কমিউনিটিতে সবাইকে সম্মান করে কথা বলতে হবে।

📌 Warning Details:
• Reason: Abusive Language
• Warning: 1/3
• Status: First Warning

দয়া করে ভবিষ্যতে এমন ভাষা ব্যবহার থেকে বিরত থাকো।

💚 Keep the Community Respectful!

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'warn1_link',
    name: 'First Warning — Unauthorized Link',
    group: 'Warnings',
    description: 'First warning (1/3) when a member shares an unauthorized link.',
    defaultEnabled: true,
    text: `🔗 Unauthorized Link Detected!

Hey {member_name},

তোমার শেয়ার করা লিংকটি আমাদের গ্রুপের নিয়মের সঙ্গে সামঞ্জস্যপূর্ণ নয়।

Unauthorized, suspicious অথবা unwanted promotional links শেয়ার করা নিষিদ্ধ।

📌 Violation Details:
• Reason: Unauthorized Link
• Warning: 1/3
• Action: {action_taken}

⚠️ ভবিষ্যতে Google Play Points সম্পর্কিত নির্ভরযোগ্য তথ্য ছাড়া অন্য কোনো লিংক শেয়ার করবে না।

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'warn1_spam',
    name: 'First Warning — Repeated Message Spam',
    group: 'Warnings',
    description: 'First warning (1/3) for repeated / spam messages.',
    defaultEnabled: true,
    text: `🔁 Spam Activity Detected!

Hey {member_name},

তুমি অল্প সময়ের মধ্যে একই বা অতিরিক্ত মেসেজ পাঠাচ্ছ।

এতে গ্রুপের স্বাভাবিক আলোচনা ব্যাহত হচ্ছে।

📌 Violation Details:
• Reason: Repeated Messages / Spam
• Warning: 1/3
• Status: First Warning

দয়া করে একই মেসেজ বারবার পাঠানো বন্ধ করো।

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'warn1_media',
    name: 'First Warning — Restricted Media',
    group: 'Warnings',
    description: 'First warning (1/3) for unauthorized media (photo/video/voice/sticker).',
    defaultEnabled: true,
    text: `📁 Restricted Media Detected!

Hey {member_name},

তোমার শেয়ার করা {media_type} গ্রুপের বর্তমান Media Rules-এর সঙ্গে সামঞ্জস্যপূর্ণ নয়।

📌 Violation Details:
• Media Type: {media_type}
• Warning: 1/3
• Reason: Restricted Media

দয়া করে অনুমোদিত মিডিয়া শেয়ার করো।

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'warn1_fake_offer',
    name: 'First Warning — Fake Offer / Misleading Info',
    group: 'Warnings',
    description: 'First warning (1/3) for unverified or misleading offers. (No auto-detector yet — admin use.)',
    defaultEnabled: true,
    text: `🚫 Misleading Information Detected!

Hey {member_name},

তোমার শেয়ার করা Google Play Points Offer বা Redeem Information যাচাই করা যাচ্ছে না অথবা বিভ্রান্তিকর মনে হচ্ছে।

📌 Violation Details:
• Reason: Unverified / Misleading Information
• Warning: 1/3

⚠️ যাচাই ছাড়া Fake Offers, False Claims বা Misleading Information শেয়ার করবে না।

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'warn2',
    name: 'Second Warning — Final Chance',
    group: 'Warnings',
    description: 'Second warning (2/3) for any repeat violation — the final chance.',
    defaultEnabled: true,
    text: `⚠️ Second Warning — Final Notice!

Hey {member_name},

তুমি ইতোমধ্যে একবার গ্রুপের নিয়ম ভঙ্গ করেছ। আবারও নিয়ম ভঙ্গ করায় এটি তোমার দ্বিতীয় সতর্কবার্তা।

📌 Warning Details:
• Member: {member_name}
• Latest Violation: {violation_reason}
• Warning: 2/3
• Status: Final Chance

🚨 Important Notice:

পরবর্তীবার গ্রুপের নিয়ম ভঙ্গ করলে তৃতীয় সতর্কবার্তা অনুযায়ী তোমাকে গ্রুপ থেকে Remove করা হতে পারে।

দয়া করে নিয়ম মেনে চলবে।

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'warn3_removed',
    name: 'Third Warning — Member Removed',
    group: 'Warnings',
    description: 'Third warning (3/3) — the member is removed by the bot (or flagged for admin removal).',
    defaultEnabled: true,
    text: `⛔ Third Warning — Membership Terminated!

{member_name},

বারবার গ্রুপের নিয়ম ভঙ্গ করার কারণে তোমার বিরুদ্ধে তিনটি Warning সম্পন্ন হয়েছে।

📌 Moderation Report:
• Latest Violation: {violation_reason}
• Total Warnings: 3/3
• Action: {action_taken}

🚫 গ্রুপের নিয়ম অনুযায়ী তোমাকে গ্রুপ থেকে Remove করা হয়েছে।

ধন্যবাদ।

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'admin_exempt',
    name: 'Admin Exemption Notice',
    group: 'Rules & Info',
    description: 'Explains that admins are exempt from automatic warnings/removal.',
    defaultEnabled: true,
    text: `👑 Admin Protection Notice

{member_name} একজন Group Admin।

এই অ্যাকাউন্টের ওপর সাধারণ Member Warning বা Automatic Removal Rule প্রয়োগ করা হবে না।

📌 Account Type: Administrator
🛡️ Protection Status: Enabled

Admin actions এবং permissions আলাদাভাবে পরিচালিত হবে।`,
  },
  {
    id: 'join_approved',
    name: 'Join Request Approved',
    group: 'Join',
    description: 'Sent when a join request is approved. (No auto-detector — admin use.)',
    defaultEnabled: true,
    text: `✅ Join Request Approved!

Congratulations! 🎉

{member_name}-এর Join Request সফলভাবে Approved হয়েছে।

💚 Welcome to Online Earning BD — Google Play Points Community!

📌 এখন থেকে তুমি গ্রুপের নিয়ম মেনে আলোচনা ও তথ্য শেয়ার করতে পারবে।

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'member_left',
    name: 'Member Left Group',
    group: 'Join',
    description: 'Sent when a member leaves the group.',
    defaultEnabled: true,
    text: `👋 Member Left the Community

{member_name} গ্রুপ থেকে চলে গেছেন।

📊 Updated Group Information:
• Member: {member_name}
• Total Members: {total_members}

💚 Thank you for being part of our community!

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'moderation_notice',
    name: 'Moderation Action Notice',
    group: 'Rules & Info',
    description: 'General moderation report for a rule violation.',
    defaultEnabled: true,
    text: `🛡️ Moderation Action Report

একটি Group Rule Violation শনাক্ত করা হয়েছে।

📌 Action Details:
• Member: {member_name}
• Violation: {violation_reason}
• Warning Count: {warning_count}/3
• Action Taken: {action_taken}
• Status: {moderation_status}

GROUP GUARDIAN স্বয়ংক্রিয়ভাবে গ্রুপের নিয়ম পর্যবেক্ষণ করছে।`,
  },
  {
    id: 'warn_flood',
    name: 'Flood / Excessive Messaging Warning',
    group: 'Warnings',
    description: 'Warning when a member floods the group with messages.',
    defaultEnabled: true,
    text: `🚨 Message Flood Detected!

Hey {member_name},

তুমি খুব অল্প সময়ের মধ্যে অতিরিক্ত মেসেজ পাঠাচ্ছ।

এটি গ্রুপের স্বাভাবিক কার্যক্রমে সমস্যা তৈরি করছে।

📌 Details:
• Reason: Excessive Messaging
• Warning: {warning_count}/3

দয়া করে মেসেজ পাঠানোর ক্ষেত্রে বিরতি বজায় রাখো।

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'warn_repeat_link',
    name: 'Repeated Link Warning',
    group: 'Warnings',
    description: 'Warning when a member keeps sharing the same unauthorized link.',
    defaultEnabled: true,
    text: `🔁 Repeated Link Sharing Detected!

Hey {member_name},

তুমি একই বা একাধিক অননুমোদিত লিংক বারবার শেয়ার করছ।

📌 Details:
• Reason: Repeated Link Sharing
• Warning: {warning_count}/3

⚠️ অনুমোদনহীন লিংক শেয়ার করা থেকে বিরত থাকো।

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'warn_offtopic',
    name: 'Off-topic Message Warning',
    group: 'Warnings',
    description: 'Warning for messages unrelated to Google Play Points. (No auto-detector — admin use.)',
    defaultEnabled: true,
    text: `🎯 Off-topic Content Detected!

Hey {member_name},

তোমার মেসেজটি আমাদের Google Play Points Community-এর আলোচনার সঙ্গে সম্পর্কিত নয়।

এই গ্রুপে মূলত নিচের বিষয়গুলো নিয়ে আলোচনা করা হয়:

🎮 Google Play Points
🎁 Points Offers
💎 Rewards & Redeem
🌍 Country-Based Offers
📢 Google Play Promotions

দয়া করে আলোচনাকে প্রাসঙ্গিক রাখো।

📌 Warning: {warning_count}/3

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'rules',
    name: 'Group Rules Reminder',
    group: 'Rules & Info',
    description: 'The full rules list — sent on /rules and from the Dashboard.',
    defaultEnabled: true,
    text: `📢 Online Earning BD — Community Rules

আমাদের Google Play Points Community সবার জন্য নিরাপদ ও সুন্দর রাখতে নিচের নিয়মগুলো মেনে চলুন:

1. No Spam or Flood Messages.
2. No Unauthorized Links.
3. No Abusive Language.
4. No Fake Offers or Misleading Information.
5. No Unwanted Promotions.
6. Respect All Members.
7. Share Relevant Google Play Points Content.
8. Follow Media and Link Restrictions.
9. No group calls (voice/video calls are not allowed in the group).

⚠️ নিয়ম ভঙ্গ করলে 3-Warning System অনুযায়ী Moderation Action নেওয়া হতে পারে।

💚 Thank you for keeping our community safe!

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'bot_online',
    name: 'Bot Online Notification',
    group: 'System',
    description: 'Announces the bot is online. Off by default (avoids spamming the group on every restart).',
    defaultEnabled: false,
    text: `🟢 GROUP GUARDIAN IS ONLINE!

Group Guardian সফলভাবে Online হয়েছে।

📌 System Status:
• Bot Status: {bot_status}
• Group Monitoring: {monitoring_status}
• Database: {database_status}
• Spam Protection: {spam_status}
• Link Protection: {link_status}

🛡️ Your Community Protection System is Running!`,
  },
  {
    id: 'bot_offline',
    name: 'Bot Offline / Connection Lost',
    group: 'System',
    description: 'Connection-lost notice. Off by default (a disconnected bot usually cannot send it anyway).',
    defaultEnabled: false,
    text: `🔴 GROUP GUARDIAN CONNECTION LOST!

Bot-এর WhatsApp Connection বর্তমানে বিচ্ছিন্ন।

📌 System Report:
• Bot Status: Offline
• Connection: Disconnected
• Last Status: {last_status}

⚠️ এই সময়ে Automatic Moderation কাজ নাও করতে পারে।

Admin-কে Bot Connection পরীক্ষা করতে হবে।`,
  },
  {
    id: 'mod_failed',
    name: 'Moderation Action Failed',
    group: 'System',
    description: 'Reports a moderation action that could not be completed.',
    defaultEnabled: true,
    text: `⚠️ Moderation Action Failed!

একটি Moderation Action সম্পন্ন করা সম্ভব হয়নি।

📌 Failure Details:
• Member: {member_name}
• Requested Action: {requested_action}
• Reason: {failure_reason}
• Status: Failed

Admin-এর প্রয়োজনীয় Permission অথবা Bot Connection পরীক্ষা করা প্রয়োজন।

🛡️ GROUP GUARDIAN`,
  },
  {
    id: 'daily_summary',
    name: 'Daily Moderation Summary',
    group: 'System',
    description: 'Daily activity report. Off by default — no daily schedule exists yet; render via renderDailySummary().',
    defaultEnabled: false,
    text: `📊 Daily Moderation Report

আজকের Group Moderation Summary:

📌 Today's Activity:
• Total Messages: {total_messages}
• Total Warnings: {total_warnings}
• Spam Detected: {spam_count}
• Unauthorized Links: {link_count}
• Restricted Media: {media_count}
• Members Removed: {removed_count}

🟢 System Status: {bot_status}

🛡️ GROUP GUARDIAN
Keeping Online Earning BD Safe.`,
  },
];

const BY_ID = Object.fromEntries(TEMPLATES.map((t) => [t.id, t]));
const PREFIX = 'template_';

// Sample values used by the Dashboard Preview button.
const SAMPLES = {
  welcome: { member_name: 'Rahim' },
  warn1_abusive: { member_name: 'Rahim' },
  warn1_link: { member_name: 'Rahim', action_taken: 'Message deleted' },
  warn1_spam: { member_name: 'Rahim' },
  warn1_media: { member_name: 'Rahim', media_type: 'photo' },
  warn1_fake_offer: { member_name: 'Rahim' },
  warn2: { member_name: 'Rahim', violation_reason: 'Unauthorized link' },
  warn3_removed: { member_name: 'Rahim', violation_reason: 'Unauthorized link', action_taken: 'Removed from group' },
  admin_exempt: { member_name: 'Rahim' },
  join_approved: { member_name: 'Rahim' },
  member_left: { member_name: 'Rahim', total_members: 38 },
  moderation_notice: { member_name: 'Rahim', violation_reason: 'Unauthorized link', warning_count: 1, action_taken: 'Message deleted', moderation_status: 'Warning issued' },
  warn_flood: { member_name: 'Rahim', warning_count: 1 },
  warn_repeat_link: { member_name: 'Rahim', warning_count: 1 },
  warn_offtopic: { member_name: 'Rahim', warning_count: 1 },
  rules: {},
  bot_online: { bot_status: 'Online', monitoring_status: 'Active', database_status: 'Connected', spam_status: 'Active', link_status: 'Active' },
  bot_offline: { last_status: 'Connected' },
  mod_failed: { member_name: 'Rahim', requested_action: 'Remove member', failure_reason: 'Bot is not a group admin' },
  daily_summary: { total_messages: 120, total_warnings: 3, spam_count: 1, link_count: 2, media_count: 0, removed_count: 0, bot_status: 'Online' },
};

function getSetting(key) {
  try {
    return require('./db').getSetting(key, null);
  } catch (e) {
    return null;
  }
}

function isEnabled(id) {
  const tpl = BY_ID[id];
  if (!tpl) return false;
  const v = getSetting(PREFIX + id + '_enabled');
  if (v !== null && v !== undefined) return v === 'true';
  // Legacy welcome toggle from the old Dashboard Welcome section.
  if (id === 'welcome') {
    const legacy = getSetting('welcome_enabled');
    if (legacy !== null && legacy !== undefined) return legacy === 'true';
  }
  return tpl.defaultEnabled !== false;
}

function getText(id) {
  const tpl = BY_ID[id];
  if (!tpl) return null;
  const override = getSetting(PREFIX + id);
  return override !== null && override !== undefined && override !== '' ? override : tpl.text;
}

function fill(text, params) {
  let out = String(text);
  for (const [k, v] of Object.entries(params || {})) {
    out = out.split('{' + k + '}').join(v === undefined || v === null ? '' : String(v));
  }
  return out;
}

// Render a template with {placeholders} filled. Returns null when the
// template does not exist or is disabled — the caller must not send anything.
function renderTemplate(id, params) {
  const tpl = BY_ID[id];
  if (!tpl) return null;
  if (!isEnabled(id)) return null;
  return fill(getText(id), params);
}

function listTemplates() {
  return TEMPLATES.map((t) => ({
    id: t.id,
    name: t.name,
    group: t.group,
    description: t.description,
    text: getText(t.id),
    enabled: isEnabled(t.id),
    isDefault: getSetting(PREFIX + t.id) === null,
  }));
}

function setTemplate(id, patch) {
  const tpl = BY_ID[id];
  if (!tpl) throw new Error('Unknown template: ' + id);
  const db = require('./db');
  if (patch.text !== undefined) db.setSetting(PREFIX + id, String(patch.text));
  if (patch.enabled !== undefined) db.setSetting(PREFIX + id + '_enabled', patch.enabled ? 'true' : 'false');
  return listTemplates().find((t) => t.id === id);
}

function resetTemplate(id) {
  const tpl = BY_ID[id];
  if (!tpl) throw new Error('Unknown template: ' + id);
  const db = require('./db');
  db.deleteSetting(PREFIX + id);
  db.deleteSetting(PREFIX + id + '_enabled');
  return listTemplates().find((t) => t.id === id);
}

function previewTemplate(id) {
  const tpl = BY_ID[id];
  if (!tpl) return null;
  // Preview renders even a disabled template (the Dashboard shows the text).
  return fill(getText(id), SAMPLES[id] || {});
}

// Pick the warning template for a violation: 1/3 by violation type,
// 2/3 = final chance, 3/3 = removal. Violation types come from moderation.js.
function pickWarningTemplate(count, violationType) {
  if (count >= 3) return 'warn3_removed';
  if (count === 2) return 'warn2';
  switch (violationType) {
    case 'badword':
      return 'warn1_abusive';
    case 'link':
      return 'warn1_link';
    case 'spam_repeat':
    case 'spam_duplicate_link':
      return 'warn1_spam';
    case 'spam_flood':
      return 'warn_flood';
    case 'spam_media':
    case 'media':
      return 'warn1_media';
    default:
      return 'warn1_spam';
  }
}

// Render today's moderation summary from the DB (each count is best-effort:
// a missing table/column yields 0 rather than breaking the report).
function renderDailySummary() {
  const counts = { total_messages: 0, total_warnings: 0, spam_count: 0, link_count: 0, media_count: 0, removed_count: 0 };
  try {
    const d = require('./db').getDb();
    const countToday = (table) => {
      try {
        const r = d.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE date(created_at) = date('now')`).get();
        return r ? r.c : 0;
      } catch (e) {
        return 0;
      }
    };
    counts.total_messages = countToday('message_history');
    counts.total_warnings = countToday('warnings');
    counts.spam_count = countToday('spam_logs');
    counts.link_count = countToday('link_logs');
    counts.media_count = countToday('media_logs');
    counts.removed_count = countToday('removed_members');
  } catch (e) {
    // Keep the zeros — a summary with zeros is better than no summary.
  }
  return renderTemplate('daily_summary', { ...counts, bot_status: 'Online' });
}

module.exports = {
  TEMPLATES,
  renderTemplate,
  listTemplates,
  setTemplate,
  resetTemplate,
  previewTemplate,
  pickWarningTemplate,
  renderDailySummary,
  isEnabled,
};
