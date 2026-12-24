// Fire training sweep (v0.8.5): hunter matches, reward hits/kills,
// penalise missed opportunities (armed + enemy front + not firing).
// Variants over fire window/range/lead/settled/opportunistic width, all
// with navigator driving. Run: node sim/firesweep.cjs [seeds] [seconds]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { runMatch } = require('./simulator.cjs');

const VARIANTS = [
  ['v084-base', {}],
  ['nav-only', { nav: true }],
  ['nav+fireFix', { nav: true, fireFix: true }],
  ['mul1.4', { nav: true, fireFix: true, fireWindowMul: 1.4 }],
  ['mul2.6', { nav: true, fireFix: true, fireWindowMul: 2.6 }],
  ['mul3.4', { nav: true, fireFix: true, fireWindowMul: 3.4 }],
  ['opp0.06', { nav: true, fireFix: true, oppWindow: 0.06 }],
  ['opp0.12', { nav: true, fireFix: true, oppWindow: 0.12 }],
  ['opp0.16', { nav: true, fireFix: true, oppWindow: 0.16 }],
  ['lead0', { nav: true, fireFix: true, leadK: 0 }],
  ['lead0.12', { nav: true, fireFix: true, leadK: 0.12 }],
  ['lead0.25', { nav: true, fireFix: true, leadK: 0.25 }],
  ['yMin0.30', { nav: true, fireFix: true, fireYMin: 0.30 }],
  ['yMin0.35', { nav: true, fireFix: true, fireYMin: 0.35 }],
  ['settledOff', { nav: true, fireFix: true, fireSettled: false }],
  ['mul2.6+opp0.12', { nav: true, fireFix: true, fireWindowMul: 2.6, oppWindow: 0.12 }],
  ['mul2.6+lead0.12', { nav: true, fireFix: true, fireWindowMul: 2.6, leadK: 0.12 }],
  ['mul2.6+yMin0.32', { nav: true, fireFix: true, fireWindowMul: 2.6, fireYMin: 0.32 }],
];
const KEYS = ['kills', 'deaths', 'loot', 'wallHits', 'shots', 'hits', 'win', 'top2',
  'frontTicks', 'frontFires', 'missedOpp', 'steerReversals', 'spinEvents'];

function runJobs(jobs) {
  return jobs.map(({ name, opts, seeds, seconds }) => {
    const tot = {}; KEYS.forEach((k) => tot[k] = 0);
    for (const seed of seeds) {
      const m = runMatch(seed, 'hunter', null, seconds, null, opts);
      KEYS.forEach((k) => tot[k] += m[k] || 0);
    }
    const avg = {}; KEYS.forEach((k) => avg[k] = +(tot[k] / seeds.length).toFixed(3));
    avg.frontFireRate = +(tot.frontFires / Math.max(1, tot.frontFires + tot.missedOpp)).toFixed(3);
    avg.hitRate = +(tot.hits / Math.max(1, tot.shots)).toFixed(3);
    avg.fitness = +(avg.kills * 10 + avg.hits * 1.5 - avg.missedOpp * 0.08
      - avg.deaths * 1.2 - avg.wallHits * 0.03 + avg.loot * 0.3).toFixed(3);
    return { name, opts, avg };
  });
}
if (!isMainThread) {
  parentPort.postMessage(runJobs(workerData.jobs));
} else {
  const count = +(process.argv[2] || 48), seconds = +(process.argv[3] || 60);
  const seedBase = +(process.argv[4] || 11000000);
  const seeds = Array.from({ length: count }, (_, i) => seedBase + i * 41);
  const jobs = VARIANTS.map(([name, opts]) => ({ name, opts, seeds, seconds }));
  const chunks = Array.from({ length: 6 }, () => []);
  jobs.forEach((j, i) => chunks[i % 6].push(j));
  (async () => {
    const t0 = Date.now();
    const parts = await Promise.all(chunks.filter((c) => c.length).map((c) => new Promise((res, rej) => {
      const w = new Worker(__filename, { workerData: { jobs: c } });
      w.on('message', res); w.on('error', rej);
    })));
    const results = parts.flat().sort((a, b) => b.avg.fitness - a.avg.fitness);
    for (const r of results) console.log(r.name, JSON.stringify(r.avg));
    fs.writeFileSync(path.join(__dirname, 'firesweep.json'),
      JSON.stringify({ count, seconds, seedBase, wallSec: Math.round((Date.now() - t0) / 1000), results }, null, 2));
    console.log('wall', Math.round((Date.now() - t0) / 1000) + 's');
  })().catch((e) => { console.error(e); process.exit(1); });
}
