// Parallel validation: baked hunter/hybrid vs candidate genome hunter/hybrid
// on a fresh seed set. Run: node sim/validate.cjs [genomeJson] [seedBase] [count] [seconds]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { runMatch } = require('./simulator.cjs');
const { Brain } = require('../src/nn.js');

const KEYS = ['kills','deaths','loot','wallHits','shots','hits','enemyBestKills','win','top2','rank','survival','spinEvents'];
function runSet(seeds, seconds, genome) {
  const brain = Brain.fromJSON(JSON.parse(fs.readFileSync(path.join(__dirname,'..','default-brain.json'),'utf8')).brain);
  const variants = {
    hunterBaked: () => ({}),
    hybridBaked: () => ({}),
  };
  if (genome) { variants.hunterCand = () => genome; variants.hybridCand = () => genome; }
  const out = {};
  for (const name in variants) {
    const kind = name.startsWith('hybrid') ? 'hybrid' : 'hunter';
    const tot = {}; KEYS.forEach(k => tot[k] = 0);
    const decisions = {};
    for (const seed of seeds) {
      const g = variants[name]();
      const m = runMatch(seed, kind, kind === 'hybrid' ? brain : null, seconds, null,
        g.fleeHp === undefined ? g : { ...g, fleeHp: Math.round(g.fleeHp) });
      KEYS.forEach(k => tot[k] += m[k] || 0);
      for (const d in (m.decisions || {})) decisions[d] = (decisions[d] || 0) + m.decisions[d];
    }
    out[name] = { tot, decisions, n: seeds.length };
  }
  return out;
}
if (!isMainThread) {
  parentPort.postMessage(runSet(workerData.seeds, workerData.seconds, workerData.genome));
} else {
  const genomeFile = process.argv[2];
  const seedBase = +(process.argv[3] || 900000);
  const count = +(process.argv[4] || 64);
  const seconds = +(process.argv[5] || 90);
  let genome = null;
  if (genomeFile && genomeFile !== 'none') {
    const g = JSON.parse(fs.readFileSync(genomeFile, 'utf8'));
    genome = g.genome || g;
  }
  const seeds = Array.from({ length: count }, (_, i) => seedBase + i * 37);
  const WORKERS = 6;
  const chunks = Array.from({ length: WORKERS }, () => []);
  seeds.forEach((s, i) => chunks[i % WORKERS].push(s));
  (async () => {
    const t0 = Date.now();
    const parts = await Promise.all(chunks.filter(c => c.length).map(c => new Promise((res, rej) => {
      const w = new Worker(__filename, { workerData: { seeds: c, seconds, genome } });
      w.on('message', res); w.on('error', rej);
    })));
    const agg = {};
    for (const part of parts) for (const name in part) {
      if (!agg[name]) agg[name] = { tot: {}, decisions: {}, n: 0 };
      KEYS.forEach(k => agg[name].tot[k] = (agg[name].tot[k] || 0) + part[name].tot[k]);
      for (const d in part[name].decisions) agg[name].decisions[d] = (agg[name].decisions[d] || 0) + part[name].decisions[d];
      agg[name].n += part[name].n;
    }
    const score = a => +(a.kills*10 + a.hits + a.win*3 + a.top2*0.5 + (a.survival/seconds)*2 + a.loot*0.3 - a.deaths*1.5 - a.wallHits*0.03 - a.spinEvents*0.2).toFixed(3);
    const result = { seedBase, count, seconds, wallSec: Math.round((Date.now()-t0)/1000), variants: {} };
    for (const name in agg) {
      const avg = {}; KEYS.forEach(k => avg[k] = +(agg[name].tot[k] / agg[name].n).toFixed(3));
      avg.score = score(avg);
      const dTot = Object.values(agg[name].decisions).reduce((a,b)=>a+b,0) || 1;
      avg.decisionMix = Object.fromEntries(Object.entries(agg[name].decisions).map(([d,v]) => [d, +(100*v/dTot).toFixed(1)]));
      result.variants[name] = avg;
      console.log(name, JSON.stringify(avg));
    }
    const outFile = path.join(__dirname, `validate-${seedBase}-${count}.json`);
    fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
    console.log('wrote', outFile, 'wall', result.wallSec + 's');
  })().catch(e => { console.error(e); process.exit(1); });
}
