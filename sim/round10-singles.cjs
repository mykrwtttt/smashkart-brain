// Round 10 (2026-12-24): test round-9 sweep top singles SEPARATELY on fresh
// seeds (combo leadK=0+driftHunt=false failed validation). Hunter only,
// common seeds, per-half split to check consistency. Winner still needs a
// second fresh-seed confirmation run before shipping.
// Run: node sim/round10-singles.cjs [seedBase] [count] [variant,variant,...]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { runMatch } = require('./simulator.cjs');

const BASE = { // v0.8.3 baked
  leadK: 0.05, steerLead: 0.022, fireWindow: 0.0344, fireWindowClose: 0.0233,
  fireYMin: 0.2377, fireYMax: 0.6943, wallThreshold: 0.8153,
  driftHunt: true, brakeClose: false, fireSettled: true, lastChargeClose: false, strafeFlee: false,
  fleeHp: 0.1913, avoidDist: 0.6308,
  wHunt: 4.502, wLoot: 1.6057, wFlee: -0.2016, wAvoid: 0.7832, wDanger: 0.1712, finishBias: 0.2287,
  wallSoft: 0.7885, wallReverse: 1, steerDeadband: 0.0216, huntFarPenalty: 0.5649, maxFireVx: 2.1393,
};
const ALL = {
  base: {},
  leadK0: { leadK: 0 },
  driftFalse: { driftHunt: false },
  fireYMin035: { fireYMin: 0.35 },
  leadK0_fireYMin035: { leadK: 0, fireYMin: 0.35 },
  driftFalse_fireYMin035: { driftHunt: false, fireYMin: 0.35 },
};
const KEYS = ['kills','deaths','loot','wallHits','shots','hits','win','top2','rank','survival','spinEvents'];

function runChunk(seeds, names, halfOf) {
  const out = {};
  for (const name of names) {
    const genome = { ...BASE, ...ALL[name] };
    const halves = [{}, {}];
    const ns = [0, 0];
    for (const seed of seeds) {
      const h = halfOf[seed];
      const m = runMatch(seed, 'hunter', null, 90, null, { ...genome, fleeHp: Math.round(genome.fleeHp) });
      KEYS.forEach(k => halves[h][k] = (halves[h][k] || 0) + (m[k] || 0));
      ns[h]++;
    }
    out[name] = { halves, ns };
  }
  return out;
}
if (!isMainThread) {
  parentPort.postMessage(runChunk(workerData.seeds, workerData.names, workerData.halfOf));
} else {
  const seedBase = +(process.argv[2] || 3500000);
  const count = +(process.argv[3] || 256);
  const names = process.argv[4] ? process.argv[4].split(',') : Object.keys(ALL);
  const seeds = Array.from({ length: count }, (_, i) => seedBase + i * 37);
  const halfOf = {};
  seeds.forEach((s, i) => halfOf[s] = i < count / 2 ? 0 : 1);
  const WORKERS = 6;
  const chunks = Array.from({ length: WORKERS }, () => []);
  seeds.forEach((s, i) => chunks[i % WORKERS].push(s));
  (async () => {
    const t0 = Date.now();
    const parts = await Promise.all(chunks.filter(c => c.length).map(c => new Promise((res, rej) => {
      const w = new Worker(__filename, { workerData: { seeds: c, names, halfOf } });
      w.on('message', res); w.on('error', rej);
    })));
    const score = a => +(a.kills*10 + a.hits + a.win*3 + a.top2*0.5 + (a.survival/90)*2
      + a.loot*0.15 - a.deaths*1.5 - a.wallHits*0.03 - a.spinEvents*0.2).toFixed(3);
    const avgOf = (tot, n) => { const a = {}; KEYS.forEach(k => a[k] = +(tot[k] / n).toFixed(3));
      a.hitRate = a.shots ? +(a.hits / a.shots).toFixed(3) : 0; a.score = score(a); return a; };
    const result = { seedBase, count, seconds: 90, wallSec: Math.round((Date.now()-t0)/1000), variants: {} };
    for (const name of names) {
      const tot = {}, halfTots = [{}, {}], ns = [0, 0];
      for (const part of parts) {
        for (let h = 0; h < 2; h++) {
          KEYS.forEach(k => { halfTots[h][k] = (halfTots[h][k] || 0) + (part[name].halves[h][k] || 0);
                              tot[k] = (tot[k] || 0) + (part[name].halves[h][k] || 0); });
          ns[h] += part[name].ns[h];
        }
      }
      const avg = avgOf(tot, count);
      avg.halves = [avgOf(halfTots[0], ns[0]), avgOf(halfTots[1], ns[1])];
      avg.genome = { ...BASE, ...ALL[name] };
      result.variants[name] = avg;
      const { genome, ...print } = avg;
      console.log(name, JSON.stringify(print));
    }
    const f = path.join(__dirname, `round10-${seedBase}-${count}.json`);
    fs.writeFileSync(f, JSON.stringify(result, null, 2));
    console.log('wrote', f, 'wall', result.wallSec + 's', 'matches', names.length * count);
  })().catch(e => { console.error(e); process.exit(1); });
}
