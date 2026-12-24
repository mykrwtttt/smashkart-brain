// Train the brain on da's own driving (Learn-from-me export files).
//
//   node sim/train-from-da.cjs da-driving-20261224.json [more.json ...]
//        [--epochs 3] [--lr 0.03] [--gate-seeds 256] [--seed-base 7300000]
//        [--seconds 90] [--sim-replay-matches 12] [--out sim/da-trained-brain.json]
//        [--bake]
//
// What it does, honestly gated:
//   1. Decodes the export(s) (src/driving-data.js format), splits each
//      file chronologically: last 20% is held out, never trained on.
//   2. Fine-tunes a COPY of the baked default brain by imitation
//      (class-weighted: Space/steering positives count extra, correction
//      and SMASH-flagged samples get an extra pass), mixed 1:1 with
//      simulator replay so sim skills are not forgotten. Spectator
//      samples (flagged, inferred pseudo-labels from watching another
//      player) train at 0.3x weight (0.15x if low-confidence) — they
//      teach routes/positioning, but must not outvote da's real keys.
//   3. Reports held-out key accuracy before/after, da vs spectator
//      samples separately.
//   4. Gates hybrid (hunter + brain) candidate vs baked on fresh sim
//      seeds. Only with --bake AND a passed gate does it replace
//      default-brain.json (old one backed up first). Otherwise the
//      candidate is just written to --out for inspection.
// No sim rigging; private-room/friends/bots framing as everywhere else.
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { Brain } = require('../src/nn.js');
const { decodeDrivingData, uniqueFrameCount, FLAGS, KEYS } = require('../src/driving-data.js');
const { runMatch, rng } = require('./simulator.cjs');

const ROOT = path.join(__dirname, '..');
const METRICS = ['kills', 'deaths', 'loot', 'wallHits', 'shots', 'hits', 'win', 'top2', 'survival', 'spinEvents', 'steerReversals'];

// ---------- gate worker ----------
if (!isMainThread) {
  const brains = {
    baked: Brain.fromJSON(workerData.baked),
    candidate: Brain.fromJSON(workerData.candidate),
  };
  const out = {};
  for (const name of Object.keys(brains)) {
    const tot = {}; METRICS.forEach((k) => { tot[k] = 0; });
    for (const seed of workerData.seeds) {
      const m = runMatch(seed, 'hybrid', brains[name], workerData.seconds);
      METRICS.forEach((k) => { tot[k] += m[k] || 0; });
    }
    out[name] = { tot, n: workerData.seeds.length };
  }
  parentPort.postMessage(out);
  return;
}

// ---------- helpers ----------
function parseArgs(argv) {
  const opts = { files: [], epochs: 3, lr: 0.03, gateSeeds: 256, seedBase: 7300000,
                 seconds: 90, simReplayMatches: 12, out: path.join(__dirname, 'da-trained-brain.json'),
                 bake: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--bake') opts.bake = true;
    else if (a === '--epochs') opts.epochs = +argv[++i];
    else if (a === '--lr') opts.lr = +argv[++i];
    else if (a === '--gate-seeds') opts.gateSeeds = +argv[++i];
    else if (a === '--seed-base') opts.seedBase = +argv[++i];
    else if (a === '--seconds') opts.seconds = +argv[++i];
    else if (a === '--sim-replay-matches') opts.simReplayMatches = +argv[++i];
    else if (a === '--out') opts.out = path.resolve(argv[++i]);
    else if (a.startsWith('--')) throw new Error('unknown flag ' + a);
    else opts.files.push(a);
  }
  return opts;
}

function accuracy(brain, samples) {
  if (!samples.length) return { keyAcc: null, exact: null, perKey: {} };
  const perKey = {};
  KEYS.forEach((k) => { perKey[k] = { correct: 0, pos: 0, posCorrect: 0 }; });
  let correct = 0, total = 0, exact = 0;
  for (const s of samples) {
    const p = brain.predict(s.x);
    let all = true;
    for (let k = 0; k < KEYS.length; k++) {
      const pred = p[k] > 0.5 ? 1 : 0;
      if (pred === s.y[k]) { correct++; perKey[KEYS[k]].correct++; } else all = false;
      if (s.y[k]) { perKey[KEYS[k]].pos++; if (pred) perKey[KEYS[k]].posCorrect++; }
      total++;
    }
    if (all) exact++;
  }
  const per = {};
  for (const k of KEYS) {
    per[k] = {
      acc: +(perKey[k].correct / samples.length).toFixed(3),
      recall: perKey[k].pos ? +(perKey[k].posCorrect / perKey[k].pos).toFixed(3) : null,
      posRate: +(perKey[k].pos / samples.length).toFixed(3),
    };
  }
  return { keyAcc: +(correct / total).toFixed(4), exact: +(exact / samples.length).toFixed(4), perKey: per };
}

// Simulator replay for anti-forgetting: hybrid baked policy's own
// (frame, keys) stream, same distribution the brain already knows.
function collectSimReplay(brain, matches, seconds) {
  const out = [];
  for (let i = 0; i < matches; i++) {
    runMatch(8100000 + i * 101, 'hybrid', brain, Math.min(seconds, 90), ({ x, y }) => {
      if (x && y) out.push({ x, y, flags: 0 });
    });
  }
  return out;
}

async function gate(bakedJSON, candidateJSON, seeds, seconds) {
  const WORKERS = 6;
  const chunks = Array.from({ length: WORKERS }, () => []);
  seeds.forEach((s, i) => chunks[i % WORKERS].push(s));
  const parts = await Promise.all(chunks.filter((c) => c.length).map((c) => new Promise((res, rej) => {
    const w = new Worker(__filename, { workerData: { seeds: c, seconds, baked: bakedJSON, candidate: candidateJSON } });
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
  const result = {};
  for (const name in agg) {
    const avg = {};
    METRICS.forEach((k) => { avg[k] = +(agg[name].tot[k] / agg[name].n).toFixed(3); });
    avg.score = score(avg);
    result[name] = avg;
  }
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.files.length) {
    console.error('usage: node sim/train-from-da.cjs da-driving-YYYYMMDD.json [--epochs 3] [--gate-seeds 256] [--bake]');
    process.exit(2);
  }
  const t0 = Date.now();
  let train = [], heldOut = [], totalDuration = 0;
  for (const file of opts.files) {
    const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
    const samples = decodeDrivingData(obj);
    totalDuration += obj.durationSec || 0;
    const cut = Math.floor(samples.length * 0.8);
    train.push(...samples.slice(0, cut));
    heldOut.push(...samples.slice(cut));
    console.log(file, 'samples', samples.length, 'durationSec', obj.durationSec,
      'dropped', obj.dropped || 0, 'ext', obj.extensionVersion);
  }
  if (train.length < 50) throw new Error('too few training samples: ' + train.length);
  // Frozen-capture guard: da's first export had 2 unique frames in 4241
  // samples. Training on that teaches only key priors and held-out
  // accuracy lies (constant predictor looks great). Refuse to bake.
  const allSamples = [...train, ...heldOut];
  const uniqueFrames = uniqueFrameCount(allSamples);
  const uniqueRatio = uniqueFrames / allSamples.length;
  const frozenData = uniqueRatio < 0.05;
  console.log('unique frames', uniqueFrames, '/', allSamples.length,
    '(' + (uniqueRatio * 100).toFixed(1) + '%)' + (frozenData ? ' ⚠ FROZEN CAPTURE — will not bake' : ''));
  const isSpectator = (s) => !!(s.flags & FLAGS.spectator);
  const trainDa = train.filter((s) => !isSpectator(s));
  const trainSpectator = train.filter(isSpectator);
  const heldDa = heldOut.filter((s) => !isSpectator(s));
  const heldSpectator = heldOut.filter(isSpectator);
  console.log('spectator train', trainSpectator.length, 'heldOut', heldSpectator.length,
    '(pseudo-labels, weight 0.3) · da train', trainDa.length, 'heldOut', heldDa.length);
  const keyRates = {};
  KEYS.forEach((k, i) => {
    keyRates[k] = +(train.filter((s) => s.y[i]).length / train.length).toFixed(3);
  });
  console.log('train', train.length, 'heldOut', heldOut.length, 'keyRates', JSON.stringify(keyRates));

  const defaultData = JSON.parse(fs.readFileSync(path.join(ROOT, 'default-brain.json'), 'utf8'));
  const baked = Brain.fromJSON(defaultData.brain);
  const candidate = Brain.fromJSON(JSON.parse(JSON.stringify(defaultData.brain)));
  // Class weighting: steering + Space are the rare, decisive keys.
  candidate.posWeight = [1, 2, 2, 2, 8, 3];

  const accBefore = accuracy(baked, heldOut);
  const accBeforeDa = accuracy(baked, heldDa);
  const accBeforeSpectator = accuracy(baked, heldSpectator);
  console.log('held-out acc BEFORE', JSON.stringify(accBefore));
  console.log('held-out acc BEFORE da-only', JSON.stringify(accBeforeDa));
  console.log('held-out acc BEFORE spectator-only', JSON.stringify(accBeforeSpectator));

  const simReplay = opts.simReplayMatches > 0
    ? collectSimReplay(baked, opts.simReplayMatches, opts.seconds) : [];
  console.log('sim replay samples', simReplay.length);

  const rand = rng(424242);
  for (let epoch = 0; epoch < opts.epochs; epoch++) {
    const order = train.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const lr = opts.lr * Math.pow(0.7, epoch);
    let simIdx = Math.floor(rand() * Math.max(1, simReplay.length));
    for (const idx of order) {
      const s = train[idx];
      // Spectator pseudo-labels are inferred, not real keys: 0.3x weight
      // (0.15x when the flow signal was unclear). Da's samples full weight.
      const weight = isSpectator(s)
        ? ((s.flags & FLAGS.pseudoHighConf) ? 0.3 : 0.15) : 1;
      candidate.trainOne(s.x, s.y, lr * weight);
      // Gold moments teach twice: live corrections + SMASH-flagged frames
      // (da's own only — a spectator SMASH popup is not his gold moment).
      if (!isSpectator(s) && (s.flags & (FLAGS.correction | FLAGS.smashHud))) {
        candidate.trainOne(s.x, s.y, lr);
      }
      // Anti-forgetting: interleave simulator replay 1:1.
      if (simReplay.length) {
        const r = simReplay[simIdx++ % simReplay.length];
        candidate.trainOne(r.x, r.y, lr * 0.6);
      }
    }
    console.log('epoch', epoch + 1, '/', opts.epochs, 'lr', lr.toFixed(4),
      'held-out keyAcc', accuracy(candidate, heldOut).keyAcc);
  }

  const accAfter = accuracy(candidate, heldOut);
  const accAfterDa = accuracy(candidate, heldDa);
  const accAfterSpectator = accuracy(candidate, heldSpectator);
  console.log('held-out acc AFTER', JSON.stringify(accAfter));
  console.log('held-out acc AFTER da-only', JSON.stringify(accAfterDa));
  console.log('held-out acc AFTER spectator-only', JSON.stringify(accAfterSpectator));
  // Gate's accuracy leg judges da's real keys when we have them; spectator
  // pseudo-label accuracy alone must not pass a bake.
  const gateAccBefore = heldDa.length ? accBeforeDa : accBefore;
  const gateAccAfter = heldDa.length ? accAfterDa : accAfter;

  let gateResult = null, gatePassed = false, gateReason = 'gate skipped';
  if (opts.gateSeeds > 0) {
    const seeds = Array.from({ length: opts.gateSeeds }, (_, i) => opts.seedBase + i * 37);
    gateResult = await gate(defaultData.brain, candidate.toJSON(), seeds, opts.seconds);
    console.log('gate hybrid baked    ', JSON.stringify(gateResult.baked));
    console.log('gate hybrid candidate', JSON.stringify(gateResult.candidate));
    const b = gateResult.baked, c = gateResult.candidate;
    const improves = c.score > b.score + 0.05 && c.kills >= b.kills - 0.02;
    const matchesBetterDriving = c.score >= b.score - 0.05
      && c.wallHits < b.wallHits
      && gateAccAfter.keyAcc > gateAccBefore.keyAcc;
    gatePassed = !frozenData && (improves || matchesBetterDriving);
    gateReason = frozenData ? 'FROZEN capture data (' + uniqueFrames + ' unique frames) — re-record with fixed capture'
      : improves ? 'score+kills improved on fresh seeds'
      : matchesBetterDriving ? 'score matched, wallHits down, da-data accuracy up'
      : 'did not beat baked on fresh seeds';
  }
  console.log('gate', gatePassed ? 'PASSED' : 'NOT passed', '-', gateReason);

  const candidateFile = {
    brain: candidate.toJSON(),
    stats: defaultData.stats,
    hunter: defaultData.hunter,
    trainedFromDa: {
      at: new Date().toISOString(), files: opts.files.map((f) => path.basename(f)),
      trainSamples: train.length, heldOutSamples: heldOut.length,
      spectatorTrainSamples: trainSpectator.length,
      spectatorHeldOutSamples: heldSpectator.length,
      durationSec: totalDuration, epochs: opts.epochs,
      accBefore, accAfter, accBeforeDa, accAfterDa,
      accBeforeSpectator, accAfterSpectator,
      gate: gateResult, gatePassed, gateReason,
    },
  };
  fs.writeFileSync(opts.out, JSON.stringify(candidateFile));
  console.log('candidate written', opts.out);

  let bakedNow = false;
  if (opts.bake && gatePassed) {
    const backup = path.join(__dirname, 'default-brain-before-da.json');
    fs.copyFileSync(path.join(ROOT, 'default-brain.json'), backup);
    fs.writeFileSync(path.join(ROOT, 'default-brain.json'), JSON.stringify(candidateFile));
    bakedNow = true;
    console.log('BAKED into default-brain.json (backup:', backup + ')');
  } else if (opts.bake) {
    console.log('NOT baked: gate did not pass. Baked brain unchanged.');
  }

  const report = { at: new Date().toISOString(), files: opts.files, trainSamples: train.length,
    heldOutSamples: heldOut.length, spectatorTrainSamples: trainSpectator.length,
    spectatorHeldOutSamples: heldSpectator.length,
    durationSec: totalDuration, keyRates,
    accBefore, accAfter, accBeforeDa, accAfterDa,
    accBeforeSpectator, accAfterSpectator,
    gateSeeds: opts.gateSeeds, seedBase: opts.seedBase,
    gate: gateResult, gatePassed, gateReason, baked: bakedNow,
    wallSec: Math.round((Date.now() - t0) / 1000) };
  fs.writeFileSync(path.join(__dirname, 'train-from-da-report.json'), JSON.stringify(report, null, 2));
  console.log('report sim/train-from-da-report.json wall', report.wallSec + 's');
}

main().catch((e) => { console.error(e); process.exit(1); });
