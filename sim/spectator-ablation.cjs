// Spectator pseudo-label ablation (da asked 2026-12-24: stats up or
// down?). Feasible-in-sim estimate, honestly noisy:
//   1. "Spectate" hybrid baked-policy matches; pseudo-label each frame
//      with src/spectator.js inferPseudoKeys (scene shift + HUD), exactly
//      like the extension does on da's screen. Measure pseudo vs true
//      key agreement.
//   2. Train A: baked copy + true-label samples (da-equivalent).
//      Train B: same + pseudo-labelled samples at 0.3 weight.
//   3. Gate A vs B vs baked hybrid on fresh seeds; report delta.
// Sim pseudo-labels lack real HUD fire events, so fire agreement will
// read low — real spectator data has the SMASH/weapon HUD signal.
//   node sim/spectator-ablation.cjs [--collect-matches 8] [--gate-seeds 48]
//        [--seconds 60] [--epochs 2]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { Brain } = require('../src/nn.js');
const { inferPseudoKeys } = require('../src/spectator.js');
const { runMatch, rng } = require('./simulator.cjs');

const METRICS = ['kills', 'deaths', 'loot', 'wallHits', 'shots', 'hits', 'win', 'top2', 'survival'];
const KEYS = ['W', 'A', 'S', 'D', 'Space', 'Shift'];

if (!isMainThread) {
  const out = {};
  for (const name of Object.keys(workerData.brains)) {
    const brain = Brain.fromJSON(workerData.brains[name]);
    const tot = {}; METRICS.forEach((k) => { tot[k] = 0; });
    for (const seed of workerData.seeds) {
      const m = runMatch(seed, 'hybrid', brain, workerData.seconds);
      METRICS.forEach((k) => { tot[k] += m[k] || 0; });
    }
    out[name] = { tot, n: workerData.seeds.length };
  }
  parentPort.postMessage(out);
  return;
}

function parseArgs(argv) {
  const o = { collectMatches: 8, gateSeeds: 48, seconds: 60, epochs: 2, seedBase: 9100000 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--collect-matches') o.collectMatches = +argv[++i];
    else if (argv[i] === '--gate-seeds') o.gateSeeds = +argv[++i];
    else if (argv[i] === '--seconds') o.seconds = +argv[++i];
    else if (argv[i] === '--epochs') o.epochs = +argv[++i];
    else if (argv[i] === '--seed-base') o.seedBase = +argv[++i];
  }
  return o;
}

async function gate(brains, seeds, seconds) {
  const WORKERS = 4;
  const chunks = Array.from({ length: WORKERS }, () => []);
  seeds.forEach((s, i) => chunks[i % WORKERS].push(s));
  const parts = await Promise.all(chunks.filter((c) => c.length).map((c) => new Promise((res, rej) => {
    const w = new Worker(__filename, { workerData: { seeds: c, seconds, brains } });
    w.on('message', res); w.on('error', rej);
  })));
  const agg = {};
  for (const part of parts) for (const name in part) {
    if (!agg[name]) { agg[name] = { tot: {}, n: 0 }; METRICS.forEach((k) => { agg[name].tot[k] = 0; }); }
    METRICS.forEach((k) => { agg[name].tot[k] += part[name].tot[k]; });
    agg[name].n += part[name].n;
  }
  const result = {};
  for (const name in agg) {
    const avg = {};
    METRICS.forEach((k) => { avg[k] = +(agg[name].tot[k] / agg[name].n).toFixed(3); });
    avg.score = +(avg.kills * 10 + avg.hits + avg.win * 3 + avg.top2 * 0.5
      + (avg.survival / seconds) * 2 + avg.loot * 0.3 - avg.deaths * 1.5
      - avg.wallHits * 0.03).toFixed(3);
    result[name] = avg;
  }
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  const defaultData = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'default-brain.json'), 'utf8'));
  const baked = Brain.fromJSON(defaultData.brain);

  // 1. Spectate hybrid matches; pseudo-label from scene shift only.
  const trueSamples = [], pseudoSamples = [];
  const agree = KEYS.map(() => ({ correct: 0, pos: 0, posCorrect: 0, n: 0 }));
  let confSum = 0;
  for (let m = 0; m < opts.collectMatches; m++) {
    let prevGray = null, step = 0;
    runMatch(9200000 + m * 101, 'hybrid', baked, opts.seconds, ({ x, y }) => {
      step++;
      // Brightness channel back to gray-ish (mean was removed; column
      // profile correlation only needs relative structure).
      const gray = new Float32Array(576);
      for (let i = 0; i < 576; i++) gray[i] = x[i] * 128 + 128;
      if (prevGray && step % 2 === 0) {
        const pseudo = inferPseudoKeys(prevGray, gray, {});
        trueSamples.push({ x, y });
        pseudoSamples.push({ x, y: pseudo.y, confidence: pseudo.confidence });
        confSum += pseudo.confidence;
        KEYS.forEach((_, k) => {
          agree[k].n++;
          if (pseudo.y[k] === y[k]) agree[k].correct++;
          if (y[k]) { agree[k].pos++; if (pseudo.y[k]) agree[k].posCorrect++; }
        });
      }
      prevGray = gray;
    });
  }
  const agreement = {};
  KEYS.forEach((k, i) => {
    agreement[k] = {
      acc: +(agree[i].correct / agree[i].n).toFixed(3),
      recall: agree[i].pos ? +(agree[i].posCorrect / agree[i].pos).toFixed(3) : null,
      posRate: +(agree[i].pos / agree[i].n).toFixed(3),
    };
  });
  console.log('spectated samples', pseudoSamples.length,
    'mean pseudo confidence', +(confSum / pseudoSamples.length).toFixed(3));
  console.log('pseudo vs true agreement', JSON.stringify(agreement));

  // 2. Train A (true only) vs B (true + pseudo @0.3/0.15).
  function train(withPseudo) {
    const brain = Brain.fromJSON(JSON.parse(JSON.stringify(defaultData.brain)));
    brain.posWeight = [1, 2, 2, 2, 8, 3];
    const rand = rng(777);
    for (let epoch = 0; epoch < opts.epochs; epoch++) {
      const order = trueSamples.map((_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const lr = 0.03 * Math.pow(0.7, epoch);
      for (const idx of order) {
        brain.trainOne(trueSamples[idx].x, trueSamples[idx].y, lr);
        if (withPseudo) {
          const p = pseudoSamples[idx % pseudoSamples.length];
          brain.trainOne(p.x, p.y, lr * (p.confidence >= 0.6 ? 0.3 : 0.15));
        }
      }
    }
    return brain;
  }
  const brainA = train(false);
  const brainB = train(true);

  // 3. Fresh-seed gate.
  const seeds = Array.from({ length: opts.gateSeeds }, (_, i) => opts.seedBase + i * 37);
  const result = await gate(
    { baked: defaultData.brain, trueOnly: brainA.toJSON(), truePlusPseudo: brainB.toJSON() },
    seeds, opts.seconds);
  for (const name of Object.keys(result)) console.log(name, JSON.stringify(result[name]));
  const delta = {
    kills: +(result.truePlusPseudo.kills - result.trueOnly.kills).toFixed(3),
    hits: +(result.truePlusPseudo.hits - result.trueOnly.hits).toFixed(3),
    deaths: +(result.truePlusPseudo.deaths - result.trueOnly.deaths).toFixed(3),
    wallHits: +(result.truePlusPseudo.wallHits - result.trueOnly.wallHits).toFixed(3),
    score: +(result.truePlusPseudo.score - result.trueOnly.score).toFixed(3),
  };
  console.log('delta pseudo-minus-trueOnly', JSON.stringify(delta),
    'on', opts.gateSeeds, 'fresh seeds x', opts.seconds + 's (noisy, small sample)');
  const report = { at: new Date().toISOString(), opts, samples: pseudoSamples.length,
    meanConfidence: +(confSum / pseudoSamples.length).toFixed(3),
    agreement, gate: result, delta, wallSec: Math.round((Date.now() - t0) / 1000) };
  fs.writeFileSync(path.join(__dirname, 'spectator-ablation.json'), JSON.stringify(report, null, 2));
  console.log('report sim/spectator-ablation.json wall', report.wallSec + 's');
}

main().catch((e) => { console.error(e); process.exit(1); });
