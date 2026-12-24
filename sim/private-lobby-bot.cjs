// One GitHub Actions runner = one bot in da's PRIVATE Smash Karts room.
//
// Opens da's private room link in Chrome (extension loaded unpacked from
// this repo), the extension's autostart hook (#autopilot=1&bot=N) turns
// autopilot on, bot plays until the time cap, then fitness is read from
// localStorage (content.js publishes smashBrainResult) and written as
// bot-N-result.json for sim/select-generation.cjs.
//
// SAFETY: refuses any URL that is not smashkarts.io with a ?room= code.
// Never joins public lobbies. Host (da) creates the room, keeps it open,
// and starts the match.
//
// Env: ROOM_URL (required), BOT_N (1..8), MINUTES (cap 30),
//      GENOME_FILE (optional bot-*.json), OUT_DIR (default lobby-results),
//      CHROME_PATH (default /usr/bin/google-chrome), HEADLESS=1 to force
//      headless (default headed under xvfb in Actions — extensions +
//      WebGL are far more reliable headed; swiftshader does the GL).
'use strict';
const fs = require('fs');
const path = require('path');
const A = require('../src/autostart.js');

const ROOT = path.join(__dirname, '..');
const botN = Math.max(1, Math.min(8, parseInt(process.env.BOT_N || '1', 10) || 1));
const minutes = Math.max(1, Math.min(30, parseFloat(process.env.MINUTES || '10') || 10));
const outDir = process.env.OUT_DIR || 'lobby-results';
const roomUrlRaw = process.env.ROOM_URL || '';

function fail(msg) { console.error('❌ ' + msg); process.exit(2); }

// ---- validate private room link (hard gate, mirrors extension) ----
let url;
try { url = new URL(roomUrlRaw); } catch (e) { fail('ROOM_URL is not a valid URL'); }
const gate = A.parseAutostart('#autopilot=1&bot=' + botN, url.search, url.hostname);
if (!gate.allowed) fail('refusing to join: ' + gate.reason + ' (private room link with ?room=CODE chahiye)');

// ---- genome for this bot (optional) ----
let genome = null, generation = 0;
if (process.env.GENOME_FILE && fs.existsSync(process.env.GENOME_FILE)) {
  try {
    const data = JSON.parse(fs.readFileSync(process.env.GENOME_FILE, 'utf8'));
    genome = data.genome || data;
    generation = data.generation || 0;
    console.log('genome loaded from ' + process.env.GENOME_FILE + ' gen ' + generation);
  } catch (e) { console.log('genome file unreadable, default genome: ' + e.message); }
}
url.hash = 'autopilot=1&bot=' + botN + '&gen=' + generation +
  (genome ? '&genome=' + A.encodeGenome(genome) : '');

fs.mkdirSync(outDir, { recursive: true });
const statusPath = path.join(outDir, 'bot-' + botN + '-status.json');
const resultPath = path.join(outDir, 'bot-' + botN + '-result.json');
function writeStatus(stage, extra) {
  fs.writeFileSync(statusPath, JSON.stringify(
    { bot: botN, stage, at: new Date().toISOString(), room: gate.room, ...(extra || {}) }, null, 2));
  console.log('[' + stage + '] bot-' + botN);
}

(async () => {
  let puppeteer;
  try { puppeteer = require('puppeteer-core'); }
  catch (e) { fail('puppeteer-core not installed (workflow runs npm install)'); }

  const profileDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'smash-bot-' + botN + '-'));
  writeStatus('launching-chrome');
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: process.env.HEADLESS === '1' ? 'new' : false,
    userDataDir: profileDir, // unique profile = unique guest identity
    args: [
      '--no-sandbox', '--disable-dev-shm-usage',
      '--use-gl=swiftshader', '--enable-unsafe-swiftshader',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=1280,800',
      '--disable-extensions-except=' + ROOT,
      '--load-extension=' + ROOT,
    ],
  });
  const page = (await browser.pages())[0] || await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('console', (m) => { if (m.type() === 'error') console.log('page error: ' + m.text().slice(0, 200)); });

  writeStatus('opening-room');
  await page.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: 90000 });
  await new Promise((r) => setTimeout(r, 8000));
  await page.screenshot({ path: path.join(outDir, 'bot-' + botN + '-start.png') }).catch(() => {});

  // Dismiss popups / enter lobby. Only generic buttons, only inside the
  // private-room URL we already validated. Host starts the match.
  async function clickByText(texts) {
    return page.evaluate((texts) => {
      const els = [...document.querySelectorAll('button, div, span, a')];
      for (const t of texts) {
        const el = els.find((e) => e.children.length === 0 &&
          e.textContent.trim().toLowerCase() === t.toLowerCase() &&
          e.offsetParent !== null);
        if (el) { el.click(); return t; }
      }
      return null;
    }, texts).catch(() => null);
  }
  for (const t of ['Ok', 'OK', 'Close', 'No thanks']) await clickByText([t]);
  // Name the guest so da can see which bot is which, if a name field exists.
  await page.evaluate((name) => {
    const inp = document.querySelector('input[type="text"], input:not([type])');
    if (inp && !inp.value) {
      inp.focus(); document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, name);
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, 'BrewBot' + botN).catch(() => {});
  const joined = await clickByText(['Play', 'Join', 'Ready', 'Start']);
  console.log('lobby button clicked: ' + (joined || 'none found (host start / already in)'));
  writeStatus('in-lobby-waiting-host');

  // Play until time cap. Poll fitness; re-click Play/Ready between matches
  // so max-time rooms keep rolling. Screenshot mid + end for debugging.
  const deadline = Date.now() + minutes * 60 * 1000;
  let lastResult = null, shotMid = false;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15000));
    lastResult = await page.evaluate(() => {
      try { return JSON.parse(localStorage.getItem('smashBrainResult') || 'null'); }
      catch (e) { return null; }
    }).catch(() => null);
    if (lastResult) {
      const m = lastResult.metrics || {};
      console.log('bot-' + botN + ' mode=' + lastResult.mode + ' frameOk=' + lastResult.frameOk +
        ' kills=' + m.kills + ' deaths=' + m.deaths + ' loot=' + m.loot + ' shots=' + m.shots);
      writeStatus('playing', { metrics: m, mode: lastResult.mode, frameOk: lastResult.frameOk });
    } else {
      console.log('bot-' + botN + ' no extension result yet (game loading / extension blocked?)');
    }
    if (!shotMid && Date.now() > deadline - minutes * 30 * 1000) {
      shotMid = true;
      await page.screenshot({ path: path.join(outDir, 'bot-' + botN + '-mid.png') }).catch(() => {});
    }
    await clickByText(['Play', 'Ready', 'Rematch', 'Play again']);
  }

  await page.screenshot({ path: path.join(outDir, 'bot-' + botN + '-end.png') }).catch(() => {});
  if (lastResult && lastResult.format === 'smashkart-match-result') {
    fs.writeFileSync(resultPath, JSON.stringify(lastResult, null, 2));
    writeStatus('done', { metrics: lastResult.metrics });
    console.log('result -> ' + resultPath);
  } else {
    // Honest empty result so selector still ranks (fitness ~0) and da sees why.
    fs.writeFileSync(resultPath, JSON.stringify({
      format: 'smashkart-match-result', version: 1, botId: 'bot-' + botN,
      generation, roomCode: gate.room, exportedAt: new Date().toISOString(),
      genome: genome || {}, metrics: { kills: 0, deaths: 0, loot: 0, shots: 0,
        wallEvents: 0, rotations: 0, durationSec: 0, survivalSec: 0 },
      note: 'no extension result captured — see screenshots/status (WebGL/headless/host-start?)',
    }, null, 2));
    writeStatus('done-no-result');
  }
  await browser.close().catch(() => {});
})().catch((e) => { writeStatus('error', { error: String(e && e.message || e) }); console.error(e); process.exit(1); });
