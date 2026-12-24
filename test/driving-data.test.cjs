// Learn-from-me driving-data: recorder throttle/cap/rotation, export
// format round-trip, and trainer smoke run on a synthetic export.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createRecorder, decodeDrivingData, uniqueFrameCount, FLAGS, FORMAT } = require('../src/driving-data.js');

const INPUT = 1728;
// Learnable synthetic pattern: feature 0 sign decides A vs D, feature 1
// high means Space. W always on.
function synthSample(i) {
  const x = new Float32Array(INPUT);
  const left = i % 2 === 0;
  const fire = i % 5 === 0;
  x[0] = left ? -0.8 : 0.8;
  x[1] = fire ? 0.9 : -0.9;
  x[2] = Math.sin(i / 10) * 0.5;
  const y = [1, left ? 1 : 0, 0, left ? 0 : 1, fire ? 1 : 0, 0];
  return { x, y };
}

// --- throttle + cap/rotation ---
{
  const rec = createRecorder({ inputSize: INPUT, cap: 10, intervalMs: 100 });
  const s = synthSample(0);
  assert.strictEqual(rec.push(s.x, s.y, 0, 1000), true);
  assert.strictEqual(rec.push(s.x, s.y, 0, 1050), false, 'throttled inside interval');
  const s2 = synthSample(1);
  assert.strictEqual(rec.push(s2.x, s2.y, 0, 1100), true);
  for (let i = 0; i < 20; i++) { const si = synthSample(i + 2); rec.push(si.x, si.y, 0, 1200 + i * 100); }
  assert.strictEqual(rec.count, 10, 'cap holds');
  assert.ok(rec.dropped > 0, 'rotation counted');
}

// --- frozen-frame guard: identical frames stop filling the buffer ---
{
  const rec = createRecorder({ inputSize: INPUT, cap: 8000, intervalMs: 100 });
  const s = synthSample(0);
  for (let i = 0; i < 100; i++) rec.push(s.x, [1, i % 2, 0, 0, 0, 0], 0, 1000 + i * 100);
  assert.ok(rec.count <= 5, 'frozen frames capped, got ' + rec.count);
  assert.ok(rec.skippedFrozen > 90, 'frozen skips counted: ' + rec.skippedFrozen);
  const obj = rec.exportObject({});
  assert.strictEqual(obj.skippedFrozen, rec.skippedFrozen);
  assert.strictEqual(uniqueFrameCount(decodeDrivingData(obj)), 1, 'one unique frame detected');
  // Frame changes -> recording resumes.
  const s2 = synthSample(7);
  assert.strictEqual(rec.push(s2.x, s2.y, 0, 1000 + 101 * 100), true);
  console.log('frozen guard ok');
}

// --- export round-trip ---
let exportFile;
{
  const rec = createRecorder({ inputSize: INPUT, cap: 8000, intervalMs: 100 });
  for (let i = 0; i < 600; i++) {
    const s = synthSample(i);
    const flags = (i % 5 === 0 ? FLAGS.enemySeen | FLAGS.hasWeapon : 0)
      | (i % 50 === 0 ? FLAGS.smashHud : 0)
      | (i % 3 === 0 ? FLAGS.spectator | FLAGS.pseudoHighConf : 0);
    rec.push(s.x, s.y, flags, 100000 + i * 100);
  }
  const obj = rec.exportObject({ extensionVersion: 'test' });
  assert.strictEqual(obj.format, FORMAT);
  assert.strictEqual(obj.count, 600);
  assert.strictEqual(obj.durationSec, 59.9);
  const json = JSON.stringify(obj);
  const perMinuteMB = (json.length / (obj.durationSec / 60)) / 1e6;
  assert.ok(perMinuteMB > 1 && perMinuteMB < 1.8, 'size/min sane: ' + perMinuteMB);
  const decoded = decodeDrivingData(JSON.parse(json));
  assert.strictEqual(decoded.length, 600);
  const orig = synthSample(5); // left=false? i=5 odd -> D, fire yes
  assert.deepStrictEqual(decoded[5].y, orig.y);
  assert.ok(Math.abs(decoded[5].x[0] - orig.x[0]) < 0.02, 'quantized feature round-trips');
  assert.ok(decoded[5].flags & FLAGS.enemySeen);
  assert.strictEqual(decoded[5].dtMs, 100);
  assert.throws(() => decodeDrivingData({ format: 'nope' }), /not a/);
  assert.throws(() => decodeDrivingData({ ...obj, data: obj.data.slice(0, 100) }), /truncated/);
  exportFile = path.join(os.tmpdir(), 'da-driving-synthetic-test.json');
  fs.writeFileSync(exportFile, json);
  console.log('round-trip ok, MB/min ~' + perMinuteMB.toFixed(2));
}

// --- trainer smoke run on the synthetic export (tiny gate) ---
{
  const out = path.join(os.tmpdir(), 'da-trained-synthetic.json');
  const stdout = execFileSync(process.execPath, [
    path.join(__dirname, '..', 'sim', 'train-from-da.cjs'), exportFile,
    '--epochs', '3', '--gate-seeds', '4', '--seconds', '10',
    '--sim-replay-matches', '1', '--out', out,
  ], { encoding: 'utf8', timeout: 240000 });
  assert.ok(/held-out acc BEFORE/.test(stdout), stdout);
  assert.ok(/held-out acc AFTER/.test(stdout), stdout);
  assert.ok(/spectator train 160 heldOut 40/.test(stdout), stdout);
  assert.ok(/spectator-only/.test(stdout), stdout);
  assert.ok(/gate/.test(stdout), stdout);
  const trained = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.ok(trained.brain && trained.trainedFromDa, 'candidate file shape');
  assert.strictEqual(trained.trainedFromDa.trainSamples, 480);
  assert.strictEqual(trained.trainedFromDa.heldOutSamples, 120);
  console.log('trainer smoke ok');
}

console.log('driving-data tests pass');
