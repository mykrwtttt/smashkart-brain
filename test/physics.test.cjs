// Physics calibration tests: slipperiness/drift must actually slide.
'use strict';
const assert = require('assert');
const { Sim, PHYSICS } = require('../sim/simulator.cjs');

function trial(drift) {
  const s = new Sim(42); s.obstacles = [];
  const k = s.player; k.x = 55; k.y = 38; k.angle = 0; k.vx = 14; k.vy = 0;
  let maxLat = 0;
  for (let i = 0; i < 30; i++) {
    s.moveKart(k, 1, false, drift, 0.1);
    const fx = Math.cos(k.angle), fy = Math.sin(k.angle);
    maxLat = Math.max(maxLat, Math.abs(-k.vx * fy + k.vy * fx));
  }
  return { maxLat, speed: k.speed };
}
const normal = trial(false), drift = trial(true);
assert(normal.maxLat > 1.5, 'normal steering should slide a little, got ' + normal.maxLat);
assert(drift.maxLat > normal.maxLat * 1.8, 'drift should slide much more: ' + drift.maxLat + ' vs ' + normal.maxLat);
assert(PHYSICS.driftGrip < PHYSICS.grip, 'drift grip looser than normal');

// Acceleration reaches near top speed in ~3s, not instantly.
const s = new Sim(1); s.obstacles = [];
const k = s.player; k.x = 20; k.y = 38; k.angle = 0;
s.moveKart(k, 0, false, false, 0.1);
assert(k.speed < 3, 'no instant top speed, got ' + k.speed);
for (let i = 0; i < 29; i++) s.moveKart(k, 0, false, false, 0.1);
assert(k.speed > 12, 'near top speed after 3s, got ' + k.speed);

// Steering lag: one tick of steer must not reach full turn.
const s2 = new Sim(2); s2.obstacles = [];
const k2 = s2.player; k2.x = 55; k2.y = 38; k2.angle = 0; k2.vx = 14;
s2.moveKart(k2, 1, false, false, 0.1);
assert(Math.abs(k2.steerSmooth) < 0.8, 'steer winds on, got ' + k2.steerSmooth);

console.log('physics.test PASS', { normal, drift });
