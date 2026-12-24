// Run: node test/nn.test.cjs
const assert = require('node:assert');
const { Brain, encodeReplay, decodeReplay } = require('../src/nn.js');

// Synthetic task: bright left half -> press A, bright right half -> press D,
// bright centre -> Space. W always. The brain must actually learn this.
const I = 32 * 18;
function sample(kind) {
  const x = new Float32Array(I).fill(-0.4);
  const y = [1, 0, 0, 0, 0, 0];
  for (let r = 0; r < 18; r++) {
    for (let c = 0; c < 32; c++) {
      if (kind === 'left' && c < 10) x[r * 32 + c] = 0.6;
      if (kind === 'right' && c > 21) x[r * 32 + c] = 0.6;
      if (kind === 'centre' && c >= 13 && c <= 18 && r >= 6 && r <= 11) x[r * 32 + c] = 0.6;
    }
  }
  if (kind === 'left') y[1] = 1;
  if (kind === 'right') y[3] = 1;
  if (kind === 'centre') y[4] = 1;
  return { x, y };
}
const kinds = ['left', 'right', 'centre', 'none'];
const data = kinds.map(sample);

const brain = new Brain(I, 64, 6);
let firstLoss = 0, lastLoss = 0;
for (let step = 0; step < 1200; step++) {
  const s = data[step % data.length];
  const r = brain.trainOne(s.x, s.y, 0.05);
  if (step < 40) firstLoss += r.loss / 40;
  if (step >= 1160) lastLoss += r.loss / 40;
}
console.log('loss', firstLoss.toFixed(3), '->', lastLoss.toFixed(3));
assert.ok(lastLoss < firstLoss * 0.4, 'loss should drop a lot');

for (const [i, kind] of kinds.entries()) {
  const p = brain.predict(data[i].x);
  const got = Array.from(p, (v) => (v > 0.5 ? 1 : 0));
  console.log(kind, 'want', data[i].y.join(''), 'got', got.join(''),
    'p=', Array.from(p, (v) => v.toFixed(2)).join(' '));
  assert.deepStrictEqual(got, data[i].y, kind + ' keys learned');
}

// Brain survives export -> import with identical predictions.
const clone = Brain.fromJSON(JSON.parse(JSON.stringify(brain.toJSON())));
const a = brain.predict(data[0].x), b = clone.predict(data[0].x);
for (let k = 0; k < 6; k++) assert.ok(Math.abs(a[k] - b[k]) < 0.01, 'round-trip prediction');
// Shareable save file: replay survives encode -> JSON -> decode.
const replayIn = data.map((s) => ({ x: Array.from(s.x), y: s.y }));
const packed = JSON.parse(JSON.stringify(encodeReplay(replayIn, I, 6)));
const replayOut = decodeReplay(packed);
assert.strictEqual(replayOut.length, replayIn.length);
replayIn.forEach((s, n) => {
  assert.deepStrictEqual(replayOut[n].y, s.y, 'keys survive save file');
  for (let i = 0; i < I; i += 37) {
    assert.ok(Math.abs(replayOut[n].x[i] - s.x[i]) < 0.02, 'frame survives save file');
  }
});
// Brain expansion (gray -> gray+colour+motion) keeps old predictions.
const grown = Brain.expand(brain, 3, 80);
assert.strictEqual(grown.inputSize, I * 3);
const x3 = new Float32Array(I * 3);
x3.set(data[1].x, 0);
const before = brain.predict(data[1].x), after = grown.predict(x3);
for (let k = 0; k < 6; k++) {
  assert.ok(Math.abs(before[k] - after[k]) < 0.001, 'expansion preserves predictions');
}
console.log('OK — brain learns, save round-trips, expansion preserves it');
