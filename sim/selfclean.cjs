// Self-cleaning measurement: prune tiny brain weights, verify hybrid
// performance/bad-behaviour rates do not drop on fresh seeds.
'use strict';
const fs = require('fs');
const path = require('path');
const { runMatch } = require('./simulator.cjs');
const { Brain } = require('../src/nn.js');

const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'default-brain.json'), 'utf8')).brain;
const seeds = Array.from({ length: 48 }, (_, i) => 31000000 + i * 53);
const KEYS = ['kills', 'deaths', 'loot', 'wallHits', 'hits', 'spinEvents', 'missedOpp', 'steerReversals'];
function evalBrain(brain, opts) {
  const tot = {}; KEYS.forEach((k) => tot[k] = 0);
  for (const seed of seeds) {
    const m = runMatch(seed, 'hybrid', brain, 90, null, opts);
    KEYS.forEach((k) => tot[k] += m[k] || 0);
  }
  const avg = {}; KEYS.forEach((k) => avg[k] = +(tot[k] / seeds.length).toFixed(3));
  return avg;
}
const opts = { nav: true, fireFix: true, fireWindowMul: 1.4 };
const before = evalBrain(Brain.fromJSON(raw), opts);
console.log('before prune', JSON.stringify(before));
for (const threshold of [0.004, 0.01, 0.02]) {
  const brain = Brain.fromJSON(raw);
  const total = brain.w1.length + brain.w2.length;
  const pruned = brain.selfClean(threshold, 1);
  const after = evalBrain(brain, opts);
  console.log(`prune<${threshold}: ${pruned}/${total} (${(100 * pruned / total).toFixed(1)}%)`, JSON.stringify(after));
}
