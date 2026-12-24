// 256 fresh-seed hybrid gate: baked brain vs da-sweep-best brain vs
// champion-genome (baked brain) vs self-cleaned baked brain.
//   node sim/da-gate.cjs [seedBase] [count] [seconds]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { runMatch } = require('./simulator.cjs');
const { Brain } = require('../src/nn.js');

const METRICS = ['kills', 'deaths', 'loot', 'wallHits', 'shots', 'hits', 'win', 'top2',
  'survival', 'spinEvents', 'steerReversals', 'missedOpp', 'frontFireRate'];

function variants() {
  const baked = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'default-brain.json'), 'utf8')).brain;
  const daBest = JSON.parse(fs.readFileSync(path.join(__dirname, 'da-sweep-best-brain.json'), 'utf8')).brain;
  let champ = null;
  try { champ = JSON.parse(fs.readFileSync(path.join(__dirname, 'champion.json'), 'utf8')).genome; } catch (e) {}
  // Self-cleaned baked: prune tiny weights + decay (auto-train cleanup leg).
  const clean = Brain.fromJSON(JSON.parse(JSON.stringify(baked)));
  const pruned = clean.selfClean(0.004, 0.999);
  return {
    hybridBaked: { brain: baked, opts: {} },
    hybridDaBest: { brain: daBest, opts: {} },
    hybridSelfClean: { brain: clean.toJSON(), opts: {}, pruned },
    ...(champ ? { hybridChampionGenome: { brain: baked, opts: { ...champ, fleeHp: Math.round(champ.fleeHp ?? 1) } } } : {}),
  };
}

if (!isMainThread) {
  const all = variants();
  const vars = {};
  for (const name of workerData.only) if (all[name]) vars[name] = all[name];
  const out = {};
  for (const name in vars) {
    const brain = Brain.fromJSON(vars[name].brain);
    const tot = {}; METRICS.forEach((k) => { tot[k] = 0; });
    for (const seed of workerData.seeds) {
      const m = runMatch(seed, 'hybrid', brain, workerData.seconds, null, vars[name].opts);
      METRICS.forEach((k) => { tot[k] += m[k] || 0; });
    }
    out[name] = { tot, n: workerData.seeds.length };
  }
  parentPort.postMessage(out);
} else {
  const seedBase = +(process.argv[2] || 7400000);
  const count = +(process.argv[3] || 256);
  const seconds = +(process.argv[4] || 90);
  const only = (process.argv[5] || 'hybridBaked,hybridDaBest').split(',');
  const seeds = Array.from({ length: count }, (_, i) => seedBase + i * 37);
  const WORKERS = 6;
  const chunks = Array.from({ length: WORKERS }, () => []);
  seeds.forEach((s, i) => chunks[i % WORKERS].push(s));
  (async () => {
    const t0 = Date.now();
    const parts = await Promise.all(chunks.filter((c) => c.length).map((c) => new Promise((res, rej) => {
      const w = new Worker(__filename, { workerData: { seeds: c, seconds, only } });
      w.on('message', res); w.on('error', rej);
    })));
    const agg = {};
    for (const part of parts) for (const name in part) {
      if (!agg[name]) { agg[name] = { tot: {}, n: 0 }; METRICS.forEach((k) => { agg[name].tot[k] = 0; }); }
      METRICS.forEach((k) => { agg[name].tot[k] += part[name].tot[k]; });
      agg[name].n += part[name].n;
    }
    const score = (a) => +(a.kills * 10 + a.hits + a.win * 3 + a.top2 * 0.5
      + (a.survival / seconds) * 2 + a.loot * 0.3 - a.deaths * 1.5
      - a.wallHits * 0.03 - a.spinEvents * 0.2).toFixed(3);
    const result = { seedBase, count, seconds, wallSec: Math.round((Date.now() - t0) / 1000), variants: {} };
    for (const name in agg) {
      const avg = {}; METRICS.forEach((k) => { avg[k] = +(agg[name].tot[k] / agg[name].n).toFixed(3); });
      avg.score = score(avg);
      result.variants[name] = avg;
      console.log(name, JSON.stringify(avg));
    }
    fs.writeFileSync(path.join(__dirname, `da-gate-${seedBase}-${count}.json`), JSON.stringify(result, null, 2));
    console.log('wrote sim/da-gate-' + seedBase + '-' + count + '.json wall', result.wallSec + 's');
  })().catch((e) => { console.error(e); process.exit(1); });
}
