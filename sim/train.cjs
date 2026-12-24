// Parallel bulk training (v0.7): 6 workers each
//   1. imitate the combat hunter across seeded sim matches
//      (+ smash/hit reinforcement, wall-escape lessons, fire oversampling)
//   2. fine-tune on a shard of real internet-gameplay frames with
//      hunter/flow pseudo-labels (sim/gameplay.cjs; frames not shipped)
// Main process evaluates every candidate (sim-only AND gameplay-tuned) plus
// weight-averaged brains on held-out seeds, kills weighted heavily, and
// ships the winner as default-brain.json — whichever is better, no
// regression shipping. Run: node sim/train.cjs
// Gameplay frames dir: $GAMEPLAY_DIR or /tmp/gameplay/raw
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { Brain } = require('../src/nn.js');
const { runMatch } = require('./simulator.cjs');
const { evaluate } = require('./eval.cjs');
const { forEachSample, listRaw } = require('./gameplay.cjs');

const WORKERS = 6;
const MATCHES_PER_WORKER = 36;
const MATCH_SECONDS = 90;
const GAMEPLAY_EPOCHS = 2;
const GAMEPLAY_DIR = process.env.GAMEPLAY_DIR || require('path').join(__dirname,'..','..','.gameplay-data','raw');
const HELD_OUT = Array.from({ length: 8 }, (_, i) => 5000 + i * 31);
const score = (m) => m.kills * 10 + m.hits * 1 + (m.winRate||0) * 3 + (m.top2Rate||0) * 0.5 + ((m.survival||0)/90) * 2 + m.loot * 0.3 - m.deaths * 1.5 - m.wallHits * 0.03 - (m.spinEvents||0) * 0.2;

function freshBrain() {
  const brain = new Brain(1728, 48, 6);
  brain.b2.set([1.4, -0.4, -1.4, -0.4, -0.6, -1.2]);
  return brain;
}

function trainWorker(workerIndex) {
  const brain = freshBrain();
  const totals = { kills: 0, deaths: 0, loot: 0, wallHits: 0, shots: 0, hits: 0 };
  let steps = 0, smashes = 0, failures = 0;
  const replay = []; let seen = 0;
  const rngState = { s: 12345 + workerIndex * 99991 };
  const rnd = () => { rngState.s = (rngState.s * 1664525 + 1013904223) >>> 0; return rngState.s / 4294967296; };
  for (let m = 0; m < MATCHES_PER_WORKER; m++) {
    const seed = 10000 + workerIndex * 100000 + m * 137;
    const recent = [];
    const metrics = runMatch(seed, 'hunter', null, MATCH_SECONDS, ({ x, y, events }) => {
      const lr = 0.035 * Math.pow(0.6, m / MATCHES_PER_WORKER);
      brain.trainOne(x, y, lr);
      steps++;
      // Fire frames are ~1% of steps; without oversampling the brain
      // learns "never fire" (v0.6 brain-only shots = 0).
      if (y[4]) { for (let p = 0; p < 3; p++) { brain.trainOne(x, y, lr * 1.4); steps++; } }
      recent.push({ x, y });
      seen++;
      if (replay.length < 4000) replay.push({ x, y });
      else { const j = Math.floor(rnd() * seen); if (j < 4000) replay[j] = { x, y }; }
      if (recent.length > 45) recent.shift();
      if (events.includes('smash')) {
        smashes++;
        for (const s of recent) { brain.trainOne(s.x, s.y, 0.05); brain.trainOne(s.x, s.y, 0.03); steps += 2; }
      } else if (events.includes('hit')) {
        for (const s of recent.slice(-20)) { brain.trainOne(s.x, s.y, 0.04); steps++; }
      }
      if (events.includes('wall')) {
        failures++;
        for (const s of recent.slice(-10)) {
          const escape = [1, s.y[3] ? 1 : 0, 0, s.y[1] ? 1 : 0, 0, 0];
          brain.trainOne(s.x, escape, 0.03); steps++;
        }
      }
    });
    for (const k in totals) totals[k] += metrics[k];
    if (parentPort) parentPort.postMessage({ type: 'progress', worker: workerIndex, match: m + 1, of: MATCHES_PER_WORKER });
  }
  const simBrain = brain.toJSON();
  const simSteps = steps;

  // Gameplay fine-tune v0.8 anti-forgetting: gameplay frames interleaved
  // 1:1 with sim replay, low LR. v0.7 gameplay-only fine-tune wrecked
  // brain-only driving (wallHits 63-69); mixing + low LR is the fix.
  // Two variants (1 epoch, 2 epochs) so selection can early-stop.
  let gameplay = null, brainMix1 = null;
  const samples = [];
  const gStats = forEachSample(GAMEPLAY_DIR, workerIndex, WORKERS, (s) => samples.push(s));
  if (samples.length) {
    for (let epoch = 0; epoch < GAMEPLAY_EPOCHS; epoch++) {
      const lr = 0.012 * Math.pow(0.65, epoch);
      let ri = epoch * 977;
      for (const s of samples) {
        brain.trainOne(s.x, s.y, lr);
        steps++;
        if (s.fire) { brain.trainOne(s.x, s.y, lr * 1.4); steps++; }
        const r = replay[ri++ % replay.length];
        if (r) { brain.trainOne(r.x, r.y, lr); steps++; }
      }
      if (epoch === 0) brainMix1 = brain.toJSON();
    }
    gameplay = { stats: gStats, samples: samples.length, epochs: GAMEPLAY_EPOCHS, mixedReplay: true };
  }
  if (parentPort) parentPort.postMessage({ type: 'progress', worker: workerIndex, match: MATCHES_PER_WORKER, of: MATCHES_PER_WORKER, gameplay: samples.length });
  return { simBrain, brain: brain.toJSON(), brainMix1, steps, simSteps, smashes, failures, totals, gameplay };
}

function averageBrain(jsons) {
  const avg = freshBrain();
  for (const key of ['w1', 'b1', 'w2', 'b2']) {
    avg[key].fill(0);
    for (const j of jsons) {
      const arr = j[key];
      for (let i = 0; i < arr.length; i++) avg[key][i] += arr[i] / jsons.length;
    }
  }
  return avg;
}

async function main() {
  const started = Date.now();
  const raw = listRaw(GAMEPLAY_DIR);
  const totalFrames = raw.reduce((s, f) => s + f.frames, 0);
  console.log(`gameplay: ${raw.length} videos, ${totalFrames} frames @10fps (${(totalFrames / 600).toFixed(1)} min) in ${GAMEPLAY_DIR}`);
  console.log(`training ${WORKERS} workers x ${MATCHES_PER_WORKER} sim matches + gameplay fine-tune (parallel)`);
  const candidates = await Promise.all(Array.from({ length: WORKERS }, (_, w) =>
    new Promise((resolve, reject) => {
      const worker = new Worker(__filename, { workerData: { workerIndex: w } });
      worker.on('message', (msg) => {
        if (msg.type === 'progress' && (msg.match % 8 === 0)) {
          console.log(`  worker ${msg.worker}: ${msg.match}/${msg.of} matches${msg.gameplay ? `, gameplay samples ${msg.gameplay}` : ''} (${Math.round((Date.now() - started) / 1000)}s)`);
        }
        if (msg.type === 'done') resolve(msg.result);
      });
      worker.on('error', reject);
    })));
  console.log(`training done in ${Math.round((Date.now() - started) / 1000)}s, evaluating held-out ${HELD_OUT.join(',')}`);

  const report = { heldOutSeeds: HELD_OUT, matchSeconds: MATCH_SECONDS, policies: {}, candidates: [] };
  report.policies.random = evaluate('random', null, HELD_OUT, MATCH_SECONDS);
  report.policies.hunter = evaluate('hunter', null, HELD_OUT, MATCH_SECONDS);
  console.log('random', report.policies.random);
  console.log('hunter', report.policies.hunter);

  const entries = [];
  candidates.forEach((c, i) => {
    entries.push({ name: `worker-${i}-sim`, brain: Brain.fromJSON(c.simBrain), meta: c, gameplay: false });
    if (c.gameplay) entries.push({ name: `worker-${i}-mix2`, brain: Brain.fromJSON(c.brain), meta: c, gameplay: true });
    if (c.brainMix1) entries.push({ name: `worker-${i}-mix1`, brain: Brain.fromJSON(c.brainMix1), meta: c, gameplay: true });
  });
  try {
    const v07 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '.gameplay-data', 'v07-default.json'), 'utf8'));
    entries.push({ name: 'v07-shipped', brain: Brain.fromJSON(v07.brain), meta: null, gameplay: false });
  } catch (e) { console.log('no v07 candidate', e.message); }
  entries.push({ name: 'averaged-sim', brain: averageBrain(candidates.map((c) => c.simBrain)), meta: null, gameplay: false });
  if (candidates.some((c) => c.gameplay)) {
    entries.push({ name: 'averaged-gameplay', brain: averageBrain(candidates.map((c) => c.brain)), meta: null, gameplay: true });
  }

  // Hybrid (as shipped) for everyone; brain-only for the top few.
  for (const entry of entries) {
    entry.hybrid = evaluate('hybrid', entry.brain, HELD_OUT, MATCH_SECONDS);
    entry.hybridScore = score(entry.hybrid);
    console.log(entry.name, 'hybrid', entry.hybrid, 'score', entry.hybridScore.toFixed(2));
  }
  entries.sort((a, b) => b.hybridScore - a.hybridScore);
  let winner = null;
  for (const entry of entries.slice(0, 6)) {
    entry.brainOnly = evaluate('brain', entry.brain, HELD_OUT, MATCH_SECONDS);
    entry.total = entry.hybridScore * 1.5 + score(entry.brainOnly);
    console.log(entry.name, 'brainOnly', entry.brainOnly, 'total', entry.total.toFixed(2));
    if (!winner || entry.total > winner.total) winner = entry;
  }
  for (const entry of entries) {
    report.candidates.push({
      name: entry.name, gameplay: entry.gameplay, hybrid: entry.hybrid,
      brainOnly: entry.brainOnly || null,
      score: +(entry.total ?? entry.hybridScore).toFixed(2),
    });
  }
  report.policies.brainOnly = winner.brainOnly;
  report.policies.hybrid = winner.hybrid;
  report.winner = winner.name;

  const gAgg = { videos: raw.length, frames: totalFrames, minutes: +(totalFrames / 600).toFixed(1),
    framesUsed: 0, skipped: 0, lootDet: 0, enemyDet: 0, wallDet: 0, fireLabels: 0, flowLabels: 0, hunterLabels: 0 };
  for (const c of candidates) {
    if (!c.gameplay) continue;
    const s = c.gameplay.stats;
    gAgg.framesUsed += s.framesUsed; gAgg.skipped += s.skipped;
    gAgg.lootDet += s.lootDet; gAgg.enemyDet += s.enemyDet; gAgg.wallDet += s.wallDet;
    gAgg.fireLabels += s.fireLabels; gAgg.flowLabels += s.flowLabels; gAgg.hunterLabels += s.hunterLabels;
  }
  if (gAgg.framesUsed) {
    gAgg.detectionRate = {
      loot: +(gAgg.lootDet / gAgg.framesUsed).toFixed(3),
      enemy: +(gAgg.enemyDet / gAgg.framesUsed).toFixed(3),
      wall: +(gAgg.wallDet / gAgg.framesUsed).toFixed(3),
    };
  }
  report.gameplay = gAgg;
  report.training = {
    workers: WORKERS, matchesPerWorker: MATCHES_PER_WORKER,
    stepsPerWorker: candidates.map((c) => c.steps),
    simStepsPerWorker: candidates.map((c) => c.simSteps),
    gameplayEpochs: GAMEPLAY_EPOCHS,
    wallSeconds: Math.round((Date.now() - started) / 1000),
  };

  const meta = winner.meta;
  const save = {
    format: 'smashkart-brain-save',
    version: 3,
    exportedAt: new Date().toISOString(),
    brain: winner.brain.toJSON(),
    stats: {
      generations: WORKERS * MATCHES_PER_WORKER,
      smashes: meta ? meta.smashes : Math.round(candidates.reduce((s, c) => s + c.smashes, 0) / WORKERS),
      samples: meta ? meta.steps : Math.round(candidates.reduce((s, c) => s + c.steps, 0) / WORKERS),
      corrections: 0,
      failures: meta ? meta.failures : Math.round(candidates.reduce((s, c) => s + c.failures, 0) / WORKERS),
      bestFitness: Math.round(Math.max(0, winner.total) * 100),
      fitnessHistory: report.candidates.map((c) => Math.round(Math.max(0, c.score) * 50)),
      loss: null, acc: null,
    },
    autoLoop: false,
    hunter: true,
    simReport: report,
  };
  const root = path.join(__dirname, '..');
  fs.writeFileSync(path.join(root, 'default-brain.json'), JSON.stringify(save));
  fs.writeFileSync(path.join(__dirname, 'sim-report.json'), JSON.stringify(report, null, 2));
  console.log('winner:', winner.name, '-> default-brain.json written');
  console.log('gameplay aggregate:', JSON.stringify(gAgg));
}

if (isMainThread) {
  main().catch((e) => { console.error(e); process.exit(1); });
} else {
  const result = trainWorker(workerData.workerIndex);
  parentPort.postMessage({ type: 'done', result });
}
