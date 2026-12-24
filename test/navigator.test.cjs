// Navigator + fireFix tests: gap choice, proportional steering, drift
// discipline, front-enemy must fire.
'use strict';
const assert = require('assert');
const { createNavigator } = require('../src/navigator.js');
const { hunterAction } = require('../src/hunter.js');

const open = { wallAhead: 0, openLeft: 1, openRight: 1,
  wallSectors: { farL: 0, farC: 0, farR: 0, nearL: 0, nearC: 0, nearR: 0 } };
// Centre blocked, left gap open, target straight ahead -> steer left.
const blockedLeftGap = { wallAhead: 0.9, openLeft: 0.95, openRight: 0.2,
  wallSectors: { farL: 0.05, farC: 0.95, farR: 0.8, nearL: 0.05, nearC: 0.9, nearR: 0.75 } };
{
  const nav = createNavigator();
  let left = 0, right = 0;
  for (let f = 0; f < 30; f++) {
    const d = nav.steer(0.5, blockedLeftGap, { frameCount: f, urgency: 0.7 });
    if (d.steer < 0) left++; if (d.steer > 0) right++;
    assert.strictEqual(d.nav.gap, -1, 'gap should commit left');
  }
  assert.ok(left > 10 && right === 0, `should route via left gap, got L${left} R${right}`);
  console.log('gap choice: left gap chosen, no flip-flop');
}
// Proportional: gentle target offset = occasional taps, not held steer.
{
  const nav = createNavigator();
  let held = 0;
  for (let f = 0; f < 100; f++) {
    if (nav.steer(0.62, open, { frameCount: f }).steer !== 0) held++;
  }
  assert.ok(held > 3 && held < 45, `gentle correction duty cycle sane, held ${held}/100`);
  const nav2 = createNavigator();
  let held2 = 0;
  for (let f = 0; f < 100; f++) {
    if (nav2.steer(0.95, open, { frameCount: f }).steer > 0) held2++;
  }
  assert.ok(held2 > 70, `hairpin should hold steer, held ${held2}/100`);
  console.log(`proportional steering: gentle ${held}/100, hairpin ${held2}/100`);
}
// Drift only on sharp turns.
{
  const nav = createNavigator();
  let driftGentle = 0;
  for (let f = 0; f < 50; f++) if (nav.steer(0.58, open, { frameCount: f }).drift) driftGentle++;
  assert.strictEqual(driftGentle, 0, 'no drift on gentle turn');
  console.log('drift discipline ok');
}
// Front enemy + fireFix = fire, even if weapon belief says unarmed.
{
  const targets = { ...open, loot: null, enemyCandidates: [{}],
    enemy: { x: 0.51, y: 0.5, vx: 0, coasted: false, lockedFor: 1 } };
  const act = hunterAction(targets, { hasWeapon: false, weaponCharges: 0, health: 3, frameCount: 5, fireFix: true, nav: createNavigator() });
  assert.strictEqual(act.fire, true, 'enemy in face must fire');
  const actOld = hunterAction(targets, { hasWeapon: false, weaponCharges: 0, health: 3, frameCount: 5 });
  assert.strictEqual(actOld.fire, false, 'v0.8.4 baseline did not fire (the bug)');
  assert.strictEqual(actOld.fireBlock, 'weapon-belief');
  console.log('front-enemy fire: fixed, baseline bug reproduced');
}
console.log('navigator.test.cjs: all passed');
