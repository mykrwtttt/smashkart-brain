// Self-cleaning: unlearn reduces a taught bad behaviour; prune removes
// tiny weights without changing predictions much.
'use strict';
const assert = require('assert');
const { Brain } = require('../src/nn.js');

const brain = new Brain(24, 16, 6);
const x = Float32Array.from({ length: 24 }, (_, i) => Math.sin(i) * 0.8);
const spin = [0, 1, 0, 0, 0, 1]; // steer left + drift, no forward = spinning
for (let i = 0; i < 300; i++) brain.trainOne(x, spin, 0.05);
const before = brain.predict(x)[1];
for (let i = 0; i < 120; i++) brain.unlearn(x, spin, 0.03);
const after = brain.predict(x)[1];
assert.ok(after < before - 0.15, `unlearn should reduce spin output ${before} -> ${after}`);
console.log(`unlearn: spin output ${before.toFixed(3)} -> ${after.toFixed(3)}`);

const p1 = Array.from(brain.predict(x));
const pruned = brain.selfClean(0.01, 0.999);
const p2 = Array.from(brain.predict(x));
const maxShift = Math.max(...p1.map((v, i) => Math.abs(v - p2[i])));
assert.ok(pruned > 0, 'some tiny weights pruned');
assert.ok(maxShift < 0.08, `pruning should not wreck predictions, shift ${maxShift}`);
console.log(`selfClean: pruned ${pruned} weights, max prediction shift ${maxShift.toFixed(4)}`);
console.log('selfclean.test.cjs: all passed');
