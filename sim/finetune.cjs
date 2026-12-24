// DAgger fine-tune of the parallel-training winner + fast-adaptation test.
// Brain drives, hunter labels the correct action on the states the brain
// actually visits; fire frames are oversampled (they are rare and the
// brain had learned to never shoot). Also measures: brain-only metrics
// before vs after just 2 matches of boosted adaptation training.
'use strict';
const fs = require('fs');
const path = require('path');
const { Brain } = require('../src/nn.js');
const { runMatch } = require('./simulator.cjs');
const { hunterAction } = require('../src/hunter.js');
const { evaluate } = require('./eval.cjs');

const HELD_OUT = Array.from({ length: 8 }, (_, i) => 5000 + i * 31);
const root = path.join(__dirname, '..');
const save = JSON.parse(fs.readFileSync(path.join(root, 'default-brain.json'), 'utf8'));

function daggerMatch(brain, seed, { lr, firePasses, passes }) {
  let frame = 0, fleeUntil = 0, steps = 0;
  return runMatch(seed, 'brain', brain, 90, ({ sim, x, events, targets }) => {
    frame++;
    if (events.includes('hurt')) fleeUntil = sim.t + 2.5;
    const act = hunterAction(targets, {
      hasWeapon: sim.player.weapon > 0,
      fleeing: sim.t < fleeUntil || (sim.player.health === 1 && !!targets.enemy),
      frameCount: frame,
    });
    if (act.steer === null && !act.fire) return;
    const y = [act.reverse ? 0 : 1, act.steer < 0 ? 1 : 0, act.reverse ? 1 : 0,
               act.steer > 0 ? 1 : 0, act.fire ? 1 : 0, act.drift ? 1 : 0];
    const n = act.fire ? firePasses : passes;
    for (let i = 0; i < n; i++) { brain.trainOne(x, y, lr); steps++; }
  });
}

const score = (m) => m.kills * 3 - m.deaths * 1.2 + m.loot * 0.5 + m.hits * 0.4 - m.wallHits * 0.04;

// --- adaptation test: 2 boosted matches from the shipped brain ---
const adaptBrain = Brain.fromJSON(save.brain);
const beforeBrain = evaluate('brain', adaptBrain, HELD_OUT, 90);
for (let m = 0; m < 2; m++) daggerMatch(adaptBrain, 777000 + m * 101, { lr: 0.08, firePasses: 10, passes: 3 });
const afterBrain = evaluate('brain', adaptBrain, HELD_OUT, 90);
console.log('adaptation brain-only before', beforeBrain);
console.log('adaptation brain-only after 2 boosted matches', afterBrain);

// --- full fine-tune of the winner ---
const brain = Brain.fromJSON(save.brain);
const beforeHybrid = evaluate('hybrid', brain, HELD_OUT, 90);
let steps = 0;
for (let m = 0; m < 16; m++) {
  daggerMatch(brain, 300000 + m * 211, { lr: 0.045 * Math.pow(0.7, m / 16), firePasses: 8, passes: 2 });
}
for (let m = 0; m < 8; m++) {
  runMatch(400000 + m * 173, 'hybrid', brain, 90, ({ x, y, events }) => {
    brain.trainOne(x, y, 0.03); steps++;
    if (y[4]) for (let i = 0; i < 5; i++) brain.trainOne(x, y, 0.04);
    if (events.includes('smash')) for (let i = 0; i < 3; i++) brain.trainOne(x, y, 0.05);
  });
}
const afterBrainOnly = evaluate('brain', brain, HELD_OUT, 90);
const afterHybrid = evaluate('hybrid', brain, HELD_OUT, 90);
console.log('finetune brain-only', afterBrainOnly);
console.log('finetune hybrid', afterHybrid);

const oldTotal = score(beforeBrain) + score(beforeHybrid);
const newTotal = score(afterBrainOnly) + score(afterHybrid);
console.log('score before', oldTotal.toFixed(2), 'after finetune', newTotal.toFixed(2));

save.simReport.adaptation = { before: beforeBrain, after2Matches: afterBrain };
save.simReport.finetune = { brainOnly: afterBrainOnly, hybrid: afterHybrid, scoreBefore: +oldTotal.toFixed(2), scoreAfter: +newTotal.toFixed(2) };
if (newTotal > oldTotal) {
  save.brain = brain.toJSON();
  save.stats.samples += steps;
  save.simReport.policies.brainOnly = afterBrainOnly;
  save.simReport.policies.hybrid = afterHybrid;
  save.simReport.winner += '+dagger-finetune';
  console.log('fine-tuned brain wins -> default-brain.json updated');
} else {
  console.log('fine-tune did not beat winner -> keeping original brain');
}
fs.writeFileSync(path.join(root, 'default-brain.json'), JSON.stringify(save));
fs.writeFileSync(path.join(__dirname, 'sim-report.json'), JSON.stringify(save.simReport, null, 2));
