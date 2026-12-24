// Always-learn: menu pause / match record state machine + live-match gate.
'use strict';
const assert = require('assert');
const { createAlwaysLearn, isLiveMatch } = require('../src/always-learn.js');

// --- live-match gate: menu frames must not count as a match ---
assert.strictEqual(isLiveMatch({ std: 30, hud: { healthRed: 0, weaponVar: 2 }, humanActive: true }), false, 'menu: no HUD');
assert.strictEqual(isLiveMatch({ std: 30, hud: { healthRed: 0.5, weaponVar: 20 }, humanActive: false }), false, 'HUD but da not driving');
assert.strictEqual(isLiveMatch({ std: 1, hud: { healthRed: 0.5, weaponVar: 20 }, humanActive: true }), false, 'blank frame');
assert.strictEqual(isLiveMatch({ std: 30, hud: { healthRed: 0.5, weaponVar: 20 }, humanActive: true }), true, 'live match');
assert.strictEqual(isLiveMatch({ std: 30, hud: { healthRed: 0, weaponVar: 12 }, humanActive: true }), true, 'weapon HUD alone counts');
assert.strictEqual(isLiveMatch(null), false);

// --- disabled by default: never records ---
{
  const a = createAlwaysLearn();
  for (let t = 0; t <= 5000; t += 100) assert.strictEqual(a.update(true, t).recording, false);
  assert.strictEqual(a.matches, 0);
}

// --- match starts after debounce, menu pauses, next match counts ---
{
  const a = createAlwaysLearn({ enabled: true });
  let st = a.update(true, 0);
  assert.strictEqual(st.recording, false, 'debounce: not yet');
  st = a.update(true, 700);
  assert.strictEqual(st.recording, false);
  st = a.update(true, 800);
  assert.deepStrictEqual([st.recording, st.started, a.matches], [true, true, 1], 'match 1 recording');
  // brief HUD flicker (respawn) must not end the match
  a.update(false, 2000);
  st = a.update(true, 3500);
  assert.strictEqual(st.recording, true, 'flicker tolerated');
  // menu: not-live sustained ends it
  a.update(false, 10000);
  st = a.update(false, 12900);
  assert.strictEqual(st.recording, true, 'end debounce');
  st = a.update(false, 13000);
  assert.deepStrictEqual([st.recording, st.ended], [false, true], 'menu pause');
  assert.ok(a.recordedMinutes > 0.1, 'recorded minutes accumulate: ' + a.recordedMinutes);
  // second match, no button press needed
  a.update(true, 20000);
  st = a.update(true, 20800);
  assert.deepStrictEqual([st.recording, st.started, a.matches], [true, true, 2], 'match 2 auto-records');
  // toggling off stops immediately
  a.setEnabled(false);
  assert.strictEqual(a.update(true, 21000).recording, false);
  assert.strictEqual(a.matches, 2, 'history kept after toggle off');
}

console.log('always-learn.test.cjs: all pass');
