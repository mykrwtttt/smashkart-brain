// Run: node test/perception.test.cjs
const assert = require('node:assert');
const { analyzeFrame } = require('../src/perception.js');

const W = 96, H = 54;
function blank(r, g, b) {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = b; px[i * 4 + 3] = 255; }
  return px;
}
function rect(px, x0, y0, x1, y1, r, g, b) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 4;
    px[i] = r; px[i + 1] = g; px[i + 2] = b;
  }
}

// Loot box (red + yellow) on the left, moving saturated enemy on the right.
const prev = blank(90, 95, 100);
const frame = blank(90, 95, 100);
rect(frame, 14, 26, 22, 34, 220, 40, 35);    // red box body (kart/box scale)
rect(frame, 16, 28, 20, 32, 245, 205, 40);   // yellow ?
rect(frame, 74, 22, 82, 30, 30, 90, 235);    // blue enemy kart (was grey in prev = motion)
const seen = analyzeFrame(frame, W, H, prev);
console.log(seen);
assert.ok(seen.loot && seen.loot.x < 0.35, 'loot found on the left');
assert.ok(seen.enemy && seen.enemy.x > 0.65, 'enemy found on the right');

// Uniform centre = wall ahead; varied sides = open.
const wall = blank(128, 92, 172);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  if (x < 30 || x > 66) { const i = (y * W + x) * 4; const v = (x * 37 + y * 91) % 200; wall[i] = v; wall[i + 1] = 255 - v; wall[i + 2] = v; }
}
const wallSeen = analyzeFrame(wall, W, H, wall);
console.log('wallAhead', wallSeen.wallAhead.toFixed(2));
assert.ok(wallSeen.wallAhead > 0.7, 'wall ahead detected');

// Empty grey frame: no targets, no crash.
const empty = analyzeFrame(blank(100, 100, 100), W, H, null);
assert.strictEqual(empty.loot, null);
assert.strictEqual(empty.enemy, null);
// Saturated scenery filling whole cells is not an enemy (real-game
// calibration: green/pink arena blocks + ego-motion).
const scenery = blank(90, 95, 100);
rect(scenery, 30, 10, 70, 40, 40, 220, 60);
const scenerySeen = analyzeFrame(scenery, W, H, prev);
assert.strictEqual(scenerySeen.enemy, null, 'scenery blob rejected as enemy');
console.log('OK — perception finds loot, enemy, wall; rejects scenery');
