// GROUP GUARDIAN — test harness (simulated scenarios, NO WhatsApp connection)
// Feeds simulated message objects directly into the moderation + warning engine.
// Writes a JSON summary to scripts/test-results.json and prints a table.
// Exit code 0 only if all scenarios pass.
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../src/db');
const { createModerationEngine } = require('../src/moderation');
const warnings = require('../src/warnings');
const admin = require('../src/admin');

const results = [];
function record(id, name, expected, actual, pass) {
  results.push({ id, name, expected, actual, pass: !!pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  #${String(id).padStart(2, '0')} ${name}\n      expected: ${expected}\n      actual:   ${actual}`);
}
function msg(senderJid, senderName, text, extra = {}) {
  return { id: `demo-msg-${Math.random().toString(36).slice(2, 8)}`, senderJid, senderName, text, type: 'text', ...extra };
}
let seq = 0;
function handle(engine, m) {
  const res = engine.processMessage(m);
  if (res.action === 'warn' && res.violation) {
    const w = warnings.issueWarning(m.senderJid, m.senderName, res.violation.reason, res.violation.type, 'GROUP GUARDIAN (test)');
    return { ...res, warning: w };
  }
  return res;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-test-'));
  const testDb = path.join(tmpDir, 'test.db');
  db.openDatabase(testDb);
  const engine = createModerationEngine(testDb);
  console.log('Test DB:', testDb, '| SQLite engine:', db.getEngineName());
  console.log('WhatsApp connection: DISABLED (no Baileys connect in tests)\n');

  // 1 — normal text
  try {
    const r = handle(engine, msg('demo-t01@demo.local', 'Demo Test 01', 'Hello everyone, good morning!'));
    record(1, 'Normal text', 'allow, no warning', `${r.action}, warnings=${warnings.getWarningCount('demo-t01@demo.local')}`, r.action === 'allow' && warnings.getWarningCount('demo-t01@demo.local') === 0);
  } catch (e) { record(1, 'Normal text', 'allow', 'error: ' + e.message, false); }

  // 2 — plain link
  try {
    const r = handle(engine, msg('demo-t02@demo.local', 'Demo Test 02', 'Check this out https://demo-example.com/page'));
    record(2, 'Plain link', 'warn, violation=link', `${r.action}, violation=${r.violation && r.violation.type}`, r.action === 'warn' && r.violation && r.violation.type === 'link');
  } catch (e) { record(2, 'Plain link', 'warn link', 'error: ' + e.message, false); }

  // 3 — referral link
  try {
    const r = handle(engine, msg('demo-t03@demo.local', 'Demo Test 03', 'Join here https://demo-example.com/?ref=abc123 earn money'));
    record(3, 'Referral link', 'warn, violation=referral', `${r.action}, violation=${r.violation && r.violation.type}`, r.action === 'warn' && r.violation && r.violation.type === 'referral');
  } catch (e) { record(3, 'Referral link', 'warn referral', 'error: ' + e.message, false); }

  // 4 — repeated message (same text 3x)
  try {
    const jid = 'demo-t04@demo.local';
    handle(engine, msg(jid, 'Demo Test 04', 'Demo repeated promo text'));
    handle(engine, msg(jid, 'Demo Test 04', 'Demo repeated promo text'));
    const r = handle(engine, msg(jid, 'Demo Test 04', 'Demo repeated promo text'));
    record(4, 'Repeated message', '3rd identical message warns spam_repeat', `${r.action}, violation=${r.violation && r.violation.type}`, r.action === 'warn' && r.violation && r.violation.type === 'spam_repeat');
  } catch (e) { record(4, 'Repeated message', 'warn spam_repeat', 'error: ' + e.message, false); }

  // 5 — flooding (6 distinct messages fast)
  try {
    const jid = 'demo-t05@demo.local';
    let last = null;
    for (let i = 1; i <= 6; i++) last = handle(engine, msg(jid, 'Demo Test 05', `Demo flood message number ${i} unique text ${i}`));
    record(5, 'Flooding (6 fast messages)', '6th message warns spam_flood', `${last.action}, violation=${last.violation && last.violation.type}`, last.action === 'warn' && last.violation && last.violation.type === 'spam_flood');
  } catch (e) { record(5, 'Flooding', 'warn spam_flood', 'error: ' + e.message, false); }

  // 6–10 — media types (regular member, default block)
  const mediaCases = [
    [6, 'Image', 'image'], [7, 'Video', 'video'], [8, 'Voice message', 'voice'],
    [9, 'Document', 'document'], [10, 'Sticker', 'sticker'],
  ];
  for (const [id, label, mediaType] of mediaCases) {
    try {
      const jid = `demo-t${String(id).padStart(2, '0')}@demo.local`;
      const r = handle(engine, msg(jid, `Demo Test ${id}`, '', { type: 'media', mediaType }));
      record(id, label, 'warn, violation=media', `${r.action}, violation=${r.violation && r.violation.type}`, r.action === 'warn' && r.violation && r.violation.type === 'media');
    } catch (e) { record(id, label, 'warn media', 'error: ' + e.message, false); }
  }

  // 11 — admin message with link (exempt)
  try {
    db.upsertMember('demo-t11-admin@demo.local', 'Demo Test Admin', { isGroupAdmin: true });
    const r = handle(engine, msg('demo-t11-admin@demo.local', 'Demo Test Admin', 'Official link https://demo-example.com/page', { isGroupAdmin: true }));
    record(11, 'Admin message with link (exempt)', 'allow, no warning', `${r.action}, warnings=${warnings.getWarningCount('demo-t11-admin@demo.local')}`, r.action === 'allow' && warnings.getWarningCount('demo-t11-admin@demo.local') === 0);
  } catch (e) { record(11, 'Admin exempt', 'allow', 'error: ' + e.message, false); }

  // 12–14 — warning ladder on one member
  const wjid = 'demo-t12@demo.local';
  try {
    const w1 = warnings.issueWarning(wjid, 'Demo Test 12', 'Demo violation one', 'link', 'Demo Group Admin 01');
    record(12, 'Warning 1/3', 'level=1/3, action=warn', `level=${w1.level}, action=${w1.actionTaken}`, w1.level === '1/3' && w1.actionTaken === 'warn');
  } catch (e) { record(12, 'Warning 1/3', 'level=1/3', 'error: ' + e.message, false); }
  try {
    const w2 = warnings.issueWarning(wjid, 'Demo Test 12', 'Demo violation two', 'spam_repeat', 'Demo Group Admin 01');
    record(13, 'Warning 2/3', 'level=2/3, action=warn', `level=${w2.level}, action=${w2.actionTaken}`, w2.level === '2/3' && w2.actionTaken === 'warn');
  } catch (e) { record(13, 'Warning 2/3', 'level=2/3', 'error: ' + e.message, false); }
  try {
    const w3 = warnings.issueWarning(wjid, 'Demo Test 12', 'Demo violation three', 'media', 'Demo Group Admin 01');
    const removedRows = db.getDb().prepare('SELECT COUNT(*) AS c FROM removed_members WHERE member_jid = ?').get(wjid).c;
    const member = db.getMember(wjid);
    record(14, 'Warning 3/3 (auto-remove)', 'level=3/3, autoRemoved=true, removed=true, manual_pending=false, removed_members=1, member inactive',
      `level=${w3.level}, action=${w3.actionTaken}, manualPending=${w3.manualRemovePending}, autoRemoved=${w3.autoRemoved}, removed=${w3.removed}, removed_members=${removedRows}, is_active=${member && member.is_active}`,
      w3.level === '3/3' && w3.manualRemovePending === false && w3.autoRemoved === true && w3.removed === true && removedRows === 1 && member && member.is_active === 0);
  } catch (e) { record(14, 'Warning 3/3', '3/3 auto-remove', 'error: ' + e.message, false); }

  // 15 — warning reset by admin
  try {
    const r = warnings.resetWarnings(wjid, 'Demo Group Admin 01');
    record(15, 'Warning reset by admin', 'activeCount=0 after reset', `resetCount=${r.resetCount}, activeCount=${warnings.getWarningCount(wjid)}`, warnings.getWarningCount(wjid) === 0 && r.resetCount === 3);
  } catch (e) { record(15, 'Warning reset', 'activeCount=0', 'error: ' + e.message, false); }

  // 16 — bot restart: re-create engine from same DB file, warnings persist
  try {
    const pjid = 'demo-t16@demo.local';
    warnings.issueWarning(pjid, 'Demo Test 16', 'Demo persistence violation', 'link', 'Demo Group Admin 01');
    const before = warnings.getWarningCount(pjid);
    db.closeDatabase();
    db.openDatabase(testDb);
    const engine2 = createModerationEngine(testDb);
    const after = warnings.getWarningCount(pjid);
    // engine2 must work on the reopened DB
    const check = engine2.processMessage(msg('demo-t16b@demo.local', 'Demo Test 16b', 'Hello demo'));
    record(16, 'Bot restart (engine re-created, same DB)', 'warning count persists (1) and engine still works',
      `before=${before}, after=${after}, engine2 action=${check.action}`, before === 1 && after === 1 && check.action === 'allow');
  } catch (e) { record(16, 'Bot restart', 'count persists', 'error: ' + e.message, false); }

  // 17 — DB persistence across process restart (close + reopen file)
  try {
    const pjid = 'demo-t16@demo.local';
    db.closeDatabase();
    db.openDatabase(testDb);
    const count = warnings.getWarningCount(pjid);
    const row = db.getDb().prepare("SELECT COUNT(*) AS c FROM warnings WHERE member_jid = ? AND status = 'active'").get(pjid).c;
    const fileExists = fs.existsSync(testDb);
    record(17, 'DB persistence (warnings survive restart)', 'active warning row still in DB file (count=1)',
      `count=${count}, rows=${row}, fileExists=${fileExists}`, count === 1 && row === 1 && fileExists);
  } catch (e) { record(17, 'DB persistence', 'count=1', 'error: ' + e.message, false); }

  // 18 — unauthorized admin command by regular member
  try {
    db.upsertMember('demo-t18@demo.local', 'Demo Test 18', { isGroupAdmin: false });
    const auth = admin.authorizeAdminCommand('demo-t18@demo.local', '/warn');
    record(18, 'Unauthorized admin command rejected', 'allowed=false for regular member',
      `allowed=${auth.allowed}, reason=${auth.reason}`, auth.allowed === false);
  } catch (e) { record(18, 'Unauthorized admin command', 'allowed=false', 'error: ' + e.message, false); }

  // 19 — welcome message on simulated join
  try {
    const welcome = admin.generateWelcomeMessage('Demo Member 19', 'Online Earning BD (DEMO)');
    const okWelcome = !!welcome && welcome.includes('Demo Member 19') && welcome.includes('Online Earning BD') && welcome.includes('GROUP GUARDIAN');
    record(19, 'Welcome message on simulated join', 'message contains member name, group name, GROUP GUARDIAN',
      okWelcome ? welcome.slice(0, 90) + '…' : String(welcome), okWelcome);
  } catch (e) { record(19, 'Welcome message', 'contains name+group', 'error: ' + e.message, false); }

  // 20 — dashboard settings change via API takes effect in engine
  try {
    const { createApp } = require('../src/server');
    const app = createApp(testDb);
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const post = async (key, value) => {
      const r = await fetch(`${base}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, value }) });
      return r.json();
    };
    await post('block_links', 'false');
    const engineNow = createModerationEngine(testDb);
    const allowed = engineNow.processMessage(msg('demo-t20@demo.local', 'Demo Test 20', 'Link now https://demo-example.com/page'));
    await post('block_links', 'true');
    const blocked = engineNow.processMessage(msg('demo-t20b@demo.local', 'Demo Test 20b', 'Link now https://demo-example.com/page'));
    const settings = await (await fetch(`${base}/api/settings`)).json();
    await new Promise((resolve) => server.close(resolve));
    record(20, 'Dashboard settings change via API', 'block_links=false → link allowed; block_links=true → link warns',
      `off: ${allowed.action}; on: ${blocked.action} (${blocked.violation && blocked.violation.type}); setting=${settings.data && settings.data.block_links}`,
      allowed.action === 'allow' && blocked.action === 'warn' && settings.data && settings.data.block_links === 'true');
  } catch (e) { record(20, 'Settings via API', 'toggle takes effect', 'error: ' + e.message, false); }

  // 21 — bad word in a regular member's message → warn + warning 1/3
  try {
    const jid = 'demo-t21@demo.local';
    const r = handle(engine, msg(jid, 'Demo Test 21', 'Hey you bokachoda, shut up'));
    const count = warnings.getWarningCount(jid);
    record(21, 'Bad word detected (regular member)', 'warn, violation=badword, warning 1/3',
      `${r.action}, violation=${r.violation && r.violation.type}, warnings=${count}, warningLevel=${r.warning && r.warning.level}`,
      r.action === 'warn' && r.violation && r.violation.type === 'badword' && count === 1 && r.warning && r.warning.level === '1/3');
  } catch (e) { record(21, 'Bad word detected', 'warn badword 1/3', 'error: ' + e.message, false); }

  // 22 — admin uses a bad word → exempt, no warning
  try {
    const jid = 'demo-t22-admin@demo.local';
    db.upsertMember(jid, 'Demo Test Admin 22', { isGroupAdmin: true });
    const r = handle(engine, msg(jid, 'Demo Test Admin 22', 'That bokachoda spammer is gone', { isGroupAdmin: true }));
    record(22, 'Bad word by admin (exempt)', 'allow, no warning',
      `${r.action}, warnings=${warnings.getWarningCount(jid)}`, r.action === 'allow' && warnings.getWarningCount(jid) === 0);
  } catch (e) { record(22, 'Bad word by admin', 'allow', 'error: ' + e.message, false); }

  const total = results.length;
  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass);
  console.log(`\nTOTAL: ${passed}/${total} passed, ${failed.length} failed`);
  if (failed.length) console.log('Failed:', failed.map((f) => `#${f.id} ${f.name}`).join('; '));
  const outPath = path.join(__dirname, 'test-results.json');
  fs.writeFileSync(outPath, JSON.stringify({ total, passed, failed: failed.length, date: new Date().toISOString(), sqliteEngine: db.getEngineName(), results }, null, 2));
  console.log('JSON summary:', outPath);
  db.closeDatabase();
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('Harness crashed:', e); process.exit(2); });
