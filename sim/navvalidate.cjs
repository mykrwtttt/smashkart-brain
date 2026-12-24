// A/B validation: v0.8.4 baseline (raw steering, old fire gates) vs
// candidate (navigator + fireFix + evolved params) on fresh seeds.
// Run: node sim/navvalidate.cjs [candidateJson] [seedBase] [count] [seconds]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { runMatch } = require('./simulator.cjs');
const { Brain } = require('../src/nn.js');

const KEYS = ['kills', 'deaths', 'loot', 'wallHits', 'shots', 'hits', 'win', 'top2',
  'rank', 'survival', 'spinEvents', 'frontTicks', 'frontFires', 'missedOpp', 'steerReversals'];
function runSet(seeds, seconds, candidate) {
  const brain = Brain.fromJSON(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'default-brain.json'), 'utf8')).brain);
  const variants = {
    hunterBase: ['hunter', {}], hybridBase: ['hybrid', {}],
    hunterCand: ['hunter', candidate], hybridCand: ['hybrid', candidate],
  };
  const out = {};
  for (const name in variants) {
    const [kind, opts] = variants[name];
    const tot = {}; KEYS.forEach((k) => tot[k] = 0);
    for (const seed of seeds) {
      const m = runMatch(seed, kind, kind === 'hybrid' ? brain : null, seconds, null, opts);
      KEYS.forEach((k) => tot[k] += m[k] || 0);
    }
    out[name] = { tot, n: seeds.length };
  }
  return out;
}
if (!isMainThread) {
  parentPort.postMessage(runSet(workerData.seeds, workerData.seconds, workerData.candidate));
} else {
  const candFile = process.argv[2];
  const seedBase = +(process.argv[3] || 21000000);
  const count = +(process.argv[4] || 256);
  const seconds = +(process.argv[5] || 90);
  const candidate = candFile ? JSON.parse(fs.readFileSync(candFile, 'utf8')) : { nav: true, fireFix: true };
  const seeds = Array.from({ length: count }, (_, i) => seedBase + i * 37);
  const chunks = Array.from({ length: 6 }, () => []);
  seeds.forEach((s, i) => chunks[i % 6].push(s));
  (async () => {
    const t0 = Date.now();
    const parts = await Promise.all(chunks.filter((c) => c.length).map((c) => new Promise((res, rej) => {
      const w = new Worker(__filename, { workerData: { seeds: c, seconds, candidate } });
      w.on('message', res); w.on('error', rej);
    })));
    const agg = {};
    for (const part of parts) for (const name in part) {
      if (!agg[name]) agg[name] = { tot: {}, n: 0 };
      KEYS.forEach((k) => agg[name].tot[k] = (agg[name].tot[k] || 0) + part[name].tot[k]);
      agg[name].n += part[name].n;
    }
    const result = { seedBase, count, seconds, candidate, wallSec: Math.round((Date.now() - t0) / 1000), variants: {} };
    for (const name in agg) {
      const avg = {}; KEYS.forEach((k) => avg[k] = +(agg[name].tot[k] / agg[name].n).toFixed(3));
      avg.frontFireRate = +(agg[name].tot.frontFires / Math.max(1, agg[name].tot.frontFires + agg[name].tot.missedOpp)).toFixed(3);
      avg.hitRate = +(agg[name].tot.hits / Math.max(1, agg[name].tot.shots)).toFixed(3);
      result.variants[name] = avg;
      console.log(name, JSON.stringify(avg));
    }
    const outFile = path.join(__dirname, `navvalidate-${seedBase}-${count}.json`);
    fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
    console.log('wrote', outFile, 'wall', result.wallSec + 's');
  })().catch((e) => { console.error(e); process.exit(1); });
}
