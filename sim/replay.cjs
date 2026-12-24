// Spectator replay recorder (da, 2026-12-24): host-style spectating of
// training matches. GitHub Actions runners have no live GUI, so matches
// are recorded per-tick and played back in sim/spectator.html (canvas
// top-down arena, kill feed, scoreboard, follow-cam). The champion job
// uploads the viewer + replay as an artifact; locally this generates a
// watchable match today.
// Usage: node sim/replay.cjs [--seed N] [--seconds 90]
//          [--genome sim/champion.json] [--name shard-1] [--island 1]
//          [--style kills-heavy] [--pick-best 6]
//          [--out-html path] [--out-json path]
'use strict';
const fs = require('fs');
const path = require('path');
const { runMatch } = require('./simulator.cjs');
const { DEFAULT_GENOME } = require('./shard.cjs');
const { Brain } = require('../src/nn.js');

// Hybrid = hunter genome + shipped ML brain, same as the extension.
// Falls back to hunter-only if default-brain.json is absent.
function loadBrain() {
  try {
    const f = path.join(__dirname, '..', 'default-brain.json');
    return Brain.fromJSON(JSON.parse(fs.readFileSync(f, 'utf8')).brain);
  } catch { return null; }
}

const ENEMY_NAMES = ['Bot Blue', 'Bot Green', 'Bot Orange', 'Bot Pink', 'Bot Cyan'];
const ENEMY_CSS = ['#1e5aeb', '#1ec85a', '#f08c14', '#eb50b4', '#14c8d2'];
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

// Record one match: champion genome drives the player kart (hunter),
// 5 scripted arena bots oppose. Returns compact replay object.
function recordMatch(seed, genome, seconds = 90, meta = {}) {
  const frames = [], feed = [];
  let arena = null, prevKills = [0, 0, 0, 0, 0, 0], deaths = [0, 0, 0, 0, 0, 0];
  let prevRespawn = [0, 0, 0, 0, 0, 0];
  const champName = meta.name || 'champion';
  const names = [champName, ...ENEMY_NAMES];
  const brain = loadBrain();
  const metrics = runMatch(seed, brain ? 'hybrid' : 'hunter', brain, seconds, ({ sim }) => {
    if (!arena) arena = { w: 110, h: 76, obstacles: sim.obstacles.map(o => ({ x: r1(o.x), y: r1(o.y), w: r1(o.w), h: r1(o.h) })) };
    const karts = [sim.player, ...sim.enemies];
    const kills = [sim.metrics.kills, ...sim.metrics.enemyKills];
    // kill feed: a kart entering respawn died; killer = whose count rose
    karts.forEach((k, i) => {
      const resp = k.respawn > 0 ? 1 : 0;
      if (resp && !prevRespawn[i]) {
        deaths[i]++;
        const killer = kills.findIndex((c, j) => c > prevKills[j]);
        feed.push({ t: r1(sim.t), kind: 'kill',
          text: killer >= 0 ? `💥 ${names[killer]} smashed ${names[i]}` : `💥 ${names[i]} got smashed` });
      }
      prevRespawn[i] = resp;
    });
    if (sim.events.includes('loot'))
      feed.push({ t: r1(sim.t), kind: 'loot', text: `📦 ${champName} picked up a weapon` });
    prevKills = kills;
    frames.push([
      r1(sim.t),
      karts.map(k => [r1(k.x), r1(k.y), r2(k.angle), Math.max(0, k.health), k.weapon, k.respawn > 0 ? 1 : 0]),
      sim.loot.map(b => [r1(b.x), r1(b.y), b.respawn > 0 ? 0 : 1]),
      sim.projectiles.map(p => [r1(p.x), r1(p.y), p.fromPlayer ? 1 : 0]),
      kills, [...deaths],
    ]);
  }, { ...genome, fleeHp: Math.round(genome.fleeHp ?? 1) });
  return {
    format: 'smashkart-spectator-replay', version: 1,
    meta: {
      title: meta.title || `${champName} vs arena bots`,
      seed, seconds, frameDt: 0.1, recordedAt: new Date().toISOString(),
      champion: { name: champName, island: meta.island ?? null, style: meta.style || null },
      metrics: { kills: metrics.kills, deaths: metrics.deaths, loot: metrics.loot,
                 hits: metrics.hits, shots: metrics.shots, wallHits: metrics.wallHits,
                 win: metrics.win, top2: metrics.top2, enemyBestKills: metrics.enemyBestKills },
    },
    arena,
    karts: [{ name: champName, color: '#e63c46', isChampion: true },
            ...ENEMY_NAMES.map((name, i) => ({ name, color: ENEMY_CSS[i], isChampion: false }))],
    frames, feed,
  };
}

// Embed replay into the spectator template -> one self-contained HTML.
function buildViewerHtml(replay) {
  const tpl = fs.readFileSync(path.join(__dirname, 'spectator.html'), 'utf8');
  const json = JSON.stringify(replay).replace(/</g, '\\u003c');
  if (!tpl.includes('/*__REPLAY__*/null')) throw new Error('spectator.html placeholder missing');
  return tpl.replace('/*__REPLAY__*/null', json);
}

function loadGenomeFile(file) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    genome: j.genome || j,
    name: j.champion || j.name || (j.shard != null ? `island-${j.shard}` : null),
    island: j.shard ?? j.island ?? null,
    style: j.style || null,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
  const seconds = +(opt('seconds', 90));
  const seed0 = +(opt('seed', 424242));
  const pickBest = +(opt('pick-best', 1));
  let genome = DEFAULT_GENOME, meta = { name: 'baked-v0.8.3' };
  const gfile = opt('genome', null);
  if (gfile) { const g = loadGenomeFile(gfile); genome = g.genome; meta = { name: g.name || 'champion', island: g.island, style: g.style }; }
  if (opt('name')) meta.name = opt('name');
  if (opt('island')) meta.island = +opt('island');
  if (opt('style')) meta.style = opt('style');
  // pick-best: try K seeds, keep the most watchable (kills first) —
  // disclosed in meta; tournament numbers stay the honest measure.
  let best = null;
  for (let i = 0; i < pickBest; i++) {
    const replay = recordMatch(seed0 + i * 149, genome, seconds, meta);
    const m = replay.meta.metrics;
    const score = m.kills * 3 + m.hits + m.loot * 0.3 - m.deaths * 0.5;
    console.log(`seed ${seed0 + i * 149}: kills ${m.kills} hits ${m.hits} loot ${m.loot} deaths ${m.deaths} win ${m.win}`);
    if (!best || score > best.score) best = { replay, score };
  }
  const replay = best.replay;
  replay.meta.pickedFromSeeds = pickBest;
  const outJson = opt('out-json', path.join(__dirname, 'replay.json'));
  const outHtml = opt('out-html', path.join(__dirname, 'spectator-replay.html'));
  fs.writeFileSync(outJson, JSON.stringify(replay));
  fs.writeFileSync(outHtml, buildViewerHtml(replay));
  console.log(`replay: ${replay.frames.length} frames, feed ${replay.feed.length} events, ` +
    `kills ${replay.meta.metrics.kills}, seed ${replay.meta.seed}`);
  console.log(`wrote ${outJson} (${fs.statSync(outJson).size} B)`);
  console.log(`wrote ${outHtml} (${fs.statSync(outHtml).size} B) — open in browser to spectate`);
}

module.exports = { recordMatch, buildViewerHtml, loadGenomeFile };
