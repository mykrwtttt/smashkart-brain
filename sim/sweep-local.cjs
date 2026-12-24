// Local coordinate sweep around v0.8.3 baked genome (round 9, 2026-12-24).
// One param at a time, common seeds, hunter only. Winner must still pass
// 256-seed fresh validation via validate.cjs before shipping (winner's curse).
// Run: node sim/sweep-local.cjs [seedBase] [count]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { runMatch } = require('./simulator.cjs');

const BASE = { // v0.8.3 baked (same as evolve.cjs DEFAULT_GENOME)
  leadK: 0.05, steerLead: 0.022, fireWindow: 0.0344, fireWindowClose: 0.0233,
  fireYMin: 0.2377, fireYMax: 0.6943, wallThreshold: 0.8153,
  driftHunt: true, brakeClose: false, fireSettled: true, lastChargeClose: false, strafeFlee: false,
  fleeHp: 0.1913, avoidDist: 0.6308,
  wHunt: 4.502, wLoot: 1.6057, wFlee: -0.2016, wAvoid: 0.7832, wDanger: 0.1712, finishBias: 0.2287,
  wallSoft: 0.7885, wallReverse: 1, steerDeadband: 0.0216, huntFarPenalty: 0.5649, maxFireVx: 2.1393,
};
const VARIANTS = { base: {} };
for (const [k, vals] of Object.entries({
  leadK: [0, 0.15, 0.3, 0.6],
  fireWindow: [0.02, 0.05, 0.07],
  fireWindowClose: [0, 0.05, 0.09],
  fireYMin: [0.12, 0.35],
  fireYMax: [0.6, 0.8, 0.9],
  steerLead: [0, 0.06, 0.12],
  steerDeadband: [0.01, 0.035],
  maxFireVx: [0.6, 1.2],
  wLoot: [0.8, 2.4],
  wHunt: [3.5, 5],
  finishBias: [1, 2],
  wallSoft: [0.65],
  wallThreshold: [0.7],
  driftHunt: [false],
  fireSettled: [false],
  lastChargeClose: [true],
  brakeClose: [true],
})) for (const v of vals) VARIANTS[`${k}=${v}`] = { [k]: v };

const KEYS = ['kills','deaths','loot','wallHits','shots','hits','win','top2','survival','spinEvents'];
function runVariant(name, seeds) {
  const genome = { ...BASE, ...VARIANTS[name] };
  const tot = {}; KEYS.forEach(k => tot[k] = 0);
  for (const seed of seeds) {
    const m = runMatch(seed, 'hunter', null, 90, null, { ...genome, fleeHp: Math.round(genome.fleeHp) });
    KEYS.forEach(k => tot[k] += m[k] || 0);
  }
  const avg = {}; KEYS.forEach(k => avg[k] = +(tot[k] / seeds.length).toFixed(3));
  avg.hitRate = avg.shots ? +(avg.hits / avg.shots).toFixed(3) : 0;
  avg.score = +(avg.kills*10 + avg.hits + avg.win*3 + avg.top2*0.5 + (avg.survival/90)*2
    + avg.loot*0.15 - avg.deaths*1.5 - avg.wallHits*0.12 - avg.spinEvents*0.2).toFixed(3);
  return { name, genome, avg };
}
if (!isMainThread) {
  parentPort.postMessage(workerData.names.map(n => runVariant(n, workerData.seeds)));
} else {
  const seedBase = +(process.argv[2] || 3200000);
  const count = +(process.argv[3] || 64);
  const seeds = Array.from({ length: count }, (_, i) => seedBase + i * 37);
  const names = Object.keys(VARIANTS);
  const WORKERS = 6;
  const chunks = Array.from({ length: WORKERS }, () => []);
  names.forEach((n, i) => chunks[i % WORKERS].push(n));
  (async () => {
    const t0 = Date.now();
    const parts = await Promise.all(chunks.filter(c => c.length).map(c => new Promise((res, rej) => {
      const w = new Worker(__filename, { workerData: { names: c, seeds } });
      w.on('message', res); w.on('error', rej);
    })));
    const results = parts.flat().sort((a, b) => b.avg.score - a.avg.score);
    for (const r of results) console.log(r.name, JSON.stringify(r.avg));
    const out = { seedBase, count, seconds: 90, wallSec: Math.round((Date.now()-t0)/1000), results };
    const f = path.join(__dirname, `sweep-local-${seedBase}-${count}.json`);
    fs.writeFileSync(f, JSON.stringify(out, null, 2));
    console.log('wrote', f, 'wall', out.wallSec + 's', 'variants', names.length, 'matches', names.length * count);
  })().catch(e => { console.error(e); process.exit(1); });
}
