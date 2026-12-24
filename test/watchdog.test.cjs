// Run: node test/watchdog.test.cjs
// Regression for the v0.8.3 live bug: bot rotating in place in real game.
// Root cause: hunter steering bypassed the brain-only anti-spin cap, so a
// persistent hunter steer held A/D (+drift) forever.
const assert = require('node:assert');
const { createWatchdog } = require('../src/watchdog.js');
const { hunterAction } = require('../src/hunter.js');
const W = 0, A = 1, S = 2, D = 3, SHIFT = 5;

// 1) Reproduce the source: hunter "wander" steers the same way every frame
//    when nothing is seen (openLeft > openRight), indefinitely.
for (let f = 0; f < 200; f++) {
  const act = hunterAction(
    { loot: null, enemy: null, enemyCandidates: [], wallAhead: 0, openLeft: 0.9, openRight: 0.4 },
    { hasWeapon: false, frameCount: f });
  assert.strictEqual(act.steer, -1, 'hunter wander steers left every frame (spin source)');
}

// 2) Watchdog breaks a continuous D+drift hold: D never held > ~770ms,
//    recovery = W-only then W+opposite (A), W always present, fires repeat.
{
  const wd = createWatchdog();
  let heldSince = null, maxHold = 0, sawStraight = false, sawOpposite = false, fires = 0;
  for (let t = 0; t <= 6000; t += 70) { // ~14fps, like page-hook
    const out = wd.filter(new Set([W, D, SHIFT]), t);
    if (out.fired) fires++;
    assert.ok(out.wanted.has(W), 'W always re-asserted');
    assert.ok(!out.wanted.has(S), 'no reverse in recovery');
    if (out.wanted.has(D)) { if (heldSince === null) heldSince = t; }
    else if (heldSince !== null) { maxHold = Math.max(maxHold, t - heldSince); heldSince = null; }
    if (!out.wanted.has(A) && !out.wanted.has(D)) sawStraight = true;
    if (out.wanted.has(A)) sawOpposite = true;
    if (!out.wanted.has(D)) assert.ok(!out.wanted.has(SHIFT), 'drift released with steering');
  }
  assert.ok(maxHold <= 770, 'continuous D capped, maxHold=' + maxHold);
  assert.ok(sawStraight && sawOpposite, 'recovery does straight then opposite steer');
  assert.ok(fires >= 2, 'watchdog fires repeatedly under persistent steer, fires=' + fires);
  console.log('continuous-hold: maxHold', maxHold, 'ms, fires', fires);
}

// 3) Pulsed steering (300ms on / 100ms off, same dir) still nets a spin -> fires.
{
  const wd = createWatchdog();
  let fires = 0;
  for (let t = 0; t <= 5000; t += 50) {
    const on = (t % 400) < 300;
    const out = wd.filter(on ? new Set([W, A]) : new Set([W]), t);
    if (out.fired) fires++;
  }
  assert.ok(fires >= 1, 'duty-cycle spin triggers watchdog');
  console.log('pulsed-hold: fires', fires);
}

// 4) Legit driving does not trigger: alternating short turns, straights.
{
  const wd = createWatchdog();
  let fires = 0;
  for (let t = 0; t <= 10000; t += 70) {
    const phase = Math.floor(t / 350) % 3;
    const want = phase === 0 ? new Set([W, A]) : phase === 1 ? new Set([W]) : new Set([W, D]);
    if (wd.filter(want, t).fired) fires++;
  }
  assert.strictEqual(fires, 0, 'normal alternating steering never triggers');
}

// 5) W re-asserted when upstream forgets it; deliberate reverse keeps S, no W.
{
  const wd = createWatchdog();
  assert.ok(wd.filter(new Set([D]), 0).wanted.has(W));
  const rev = wd.filter(new Set([S, A]), 70).wanted;
  assert.ok(rev.has(S) && !rev.has(W), 'unstick reverse allowed');
}

// 6) reset() clears state (mode switch): no stale ban/recovery.
{
  const wd = createWatchdog();
  for (let t = 0; t <= 800; t += 70) wd.filter(new Set([W, D]), t);
  wd.reset();
  const out = wd.filter(new Set([W, D]), 900);
  assert.ok(out.wanted.has(D) && !out.fired, 'after reset steering works immediately');
}

console.log('watchdog.test.cjs: all passed');
