// One-off verification of the runtime Chrome installer: point the
// cache at an EMPTY temp dir and prove ensureChrome() downloads Chrome
// and the executable resolves afterwards. NOTE: the temp dir lives
// under $HOME, NOT /tmp — /tmp is a 512 MB tmpfs and a Chrome install
// (~350 MB incl. the zip) fills it. Run: node scripts/test-ensure-chrome.js
const os = require('os');
process.env.PUPPETEER_CACHE_DIR = os.homedir() + '/tmp-chrome-ensure-test-' + Date.now();
process.env.ENABLE_WHATSAPP = 'true';
const fs = require('fs');
const mod = require('../src/wwebjsClient');

(async () => {
  const t0 = Date.now();
  const ok = await mod._internals.ensureChrome();
  const st = mod._internals.getChromeState();
  const exe = require('puppeteer').executablePath();
  console.log(JSON.stringify({
    ok, secs: Math.round((Date.now() - t0) / 1000),
    chromeState: st, executablePath: exe, exists: fs.existsSync(exe),
  }, null, 2));
  if (!ok || !fs.existsSync(exe)) { process.exit(1); }
  console.log('ENSURE-CHROME TEST PASSED');
  process.exit(0);
})().catch((e) => { console.error('TEST FAILED:', e); process.exit(1); });
