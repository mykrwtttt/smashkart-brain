// Fine-tune strength sweep on da's driving data.
//   node sim/da-sweep.cjs ~/workspace/user/files/da-driving-20261224.json
// Caches sim replay once, tries lr/epoch/posWeight/replay-weight configs,
// checkpoints after every epoch, ranks by held-out key accuracy (last 20%
// chronological, never trained). Selection bias on held-out is real but
// small across ~12 configs; the 256 fresh-seed hybrid gate is the ship
// decision. Writes sim/da-sweep.json + best candidate brain file.
'use strict';
const fs = require('fs');
const path = require('path');
const { Brain } = require('../src/nn.js');
const { decodeDrivingData, FLAGS, KEYS } = require('../src/driving-data.js');
const { runMatch, rng } = require('./simulator.cjs');
const ROOT = path.join(__dirname, '..');

const file = process.argv[2];
if (!file) { console.error('usage: node sim/da-sweep.cjs <da-driving.json>'); process.exit(2); }
const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
const samples = decodeDrivingData(obj);
const cut = Math.floor(samples.length * 0.8);
const train = samples.slice(0, cut), heldOut = samples.slice(cut);
const isSpec = (s) => !!(s.flags & FLAGS.spectator);
console.log('samples', samples.length, 'train', train.length, 'heldOut', heldOut.length,
  'spectator', samples.filter(isSpec).length);

const defaultData = JSON.parse(fs.readFileSync(path.join(ROOT, 'default-brain.json'), 'utf8'));

function accuracy(brain, set) {
  const per = {}; KEYS.forEach((k) => { per[k] = { c: 0, pos: 0, pc: 0 }; });
  let correct = 0, exact = 0;
  for (const s of set) {
    const p = brain.predict(s.x); let all = true;
    for (let k = 0; k < 6; k++) {
      const pred = p[k] > 0.5 ? 1 : 0;
      if (pred === s.y[k]) { correct++; per[KEYS[k]].c++; } else all = false;
      if (s.y[k]) { per[KEYS[k]].pos++; if (pred) per[KEYS[k]].pc++; }
    }
    if (all) exact++;
  }
  const perKey = {};
  for (const k of KEYS) perKey[k] = {
    acc: +(per[k].c / set.length).toFixed(3),
    recall: per[k].pos ? +(per[k].pc / per[k].pos).toFixed(3) : null,
    posRate: +(per[k].pos / set.length).toFixed(3),
  };
  return { keyAcc: +(correct / (set.length * 6)).toFixed(4), exact: +(exact / set.length).toFixed(4), perKey };
}

const baked = Brain.fromJSON(defaultData.brain);
console.log('baked held-out', JSON.stringify(accuracy(baked, heldOut)));

// cache sim replay once (anti-forgetting stream)
const simReplay = [];
for (let i = 0; i < 12; i++) {
  runMatch(8100000 + i * 101, 'hybrid', baked, 90, ({ x, y }) => { if (x && y) simReplay.push({ x, y, flags: 0 }); });
}
console.log('sim replay', simReplay.length);

const CONFIGS = [
  { name: 'e1-lr03', epochs: 1, lr: 0.03, posSpace: 8, replayW: 0.6 },
  { name: 'e2-lr01', epochs: 2, lr: 0.01, posSpace: 8, replayW: 0.6 },
  { name: 'e3-lr01', epochs: 3, lr: 0.01, posSpace: 8, replayW: 0.6 },
  { name: 'e3-lr005', epochs: 3, lr: 0.005, posSpace: 8, replayW: 0.6 },
  { name: 'e5-lr005', epochs: 5, lr: 0.005, posSpace: 8, replayW: 0.6 },
  { name: 'e3-lr01-sp3', epochs: 3, lr: 0.01, posSpace: 3, replayW: 0.6 },
  { name: 'e3-lr01-sp2', epochs: 3, lr: 0.01, posSpace: 2, replayW: 0.6 },
  { name: 'e3-lr01-noreplay', epochs: 3, lr: 0.01, posSpace: 8, replayW: 0 },
  { name: 'e3-lr01-replay1', epochs: 3, lr: 0.01, posSpace: 8, replayW: 1.0 },
  { name: 'e2-lr02', epochs: 2, lr: 0.02, posSpace: 8, replayW: 0.6 },
  { name: 'e4-lr007-sp3', epochs: 4, lr: 0.007, posSpace: 3, replayW: 0.6 },
  { name: 'e6-lr003-sp3', epochs: 6, lr: 0.003, posSpace: 3, replayW: 0.6 },
];

const results = [];
let best = null;
for (const cfg of CONFIGS) {
  const cand = Brain.fromJSON(JSON.parse(JSON.stringify(defaultData.brain)));
  cand.posWeight = [1, 2, 2, 2, cfg.posSpace, 3];
  const rand = rng(424242);
  const perEpoch = [];
  for (let epoch = 0; epoch < cfg.epochs; epoch++) {
    const order = train.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1));[order[i], order[j]] = [order[j], order[i]]; }
    const lr = cfg.lr * Math.pow(0.7, epoch);
    let simIdx = Math.floor(rand() * Math.max(1, simReplay.length));
    for (const idx of order) {
      const s = train[idx];
      const w = isSpec(s) ? ((s.flags & FLAGS.pseudoHighConf) ? 0.3 : 0.15) : 1;
      cand.trainOne(s.x, s.y, lr * w);
      if (!isSpec(s) && (s.flags & (FLAGS.correction | FLAGS.smashHud))) cand.trainOne(s.x, s.y, lr);
      if (cfg.replayW > 0 && simReplay.length) {
        const r = simReplay[simIdx++ % simReplay.length];
        cand.trainOne(r.x, r.y, lr * cfg.replayW);
      }
    }
    const acc = accuracy(cand, heldOut);
    perEpoch.push(acc.keyAcc);
    if (!best || acc.keyAcc > best.keyAcc) {
      best = { cfg: cfg.name, epoch: epoch + 1, keyAcc: acc.keyAcc, exact: acc.exact,
               perKey: acc.perKey, brain: cand.toJSON() };
    }
  }
  const final = accuracy(cand, heldOut);
  results.push({ ...cfg, perEpoch, finalKeyAcc: final.keyAcc, exact: final.exact });
  console.log(cfg.name, 'perEpoch', perEpoch.join(' '), 'exact', final.exact);
}
console.log('BEST', best.cfg, 'epoch', best.epoch, 'keyAcc', best.keyAcc, 'exact', best.exact);
console.log('BEST perKey', JSON.stringify(best.perKey));
fs.writeFileSync(path.join(__dirname, 'da-sweep.json'), JSON.stringify({
  at: new Date().toISOString(), file: path.basename(file),
  samples: samples.length, train: train.length, heldOut: heldOut.length,
  spectator: samples.filter(isSpec).length,
  baked: accuracy(baked, heldOut), results,
  best: { cfg: best.cfg, epoch: best.epoch, keyAcc: best.keyAcc, exact: best.exact, perKey: best.perKey },
}, null, 2));
fs.writeFileSync(path.join(__dirname, 'da-sweep-best-brain.json'), JSON.stringify({
  brain: best.brain, stats: defaultData.stats, hunter: defaultData.hunter,
  trainedFromDa: { cfg: best.cfg, epoch: best.epoch, keyAcc: best.keyAcc },
}));
console.log('wrote sim/da-sweep.json + sim/da-sweep-best-brain.json');
