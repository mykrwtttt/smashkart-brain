// Key gate (da bug 2026-12-24): learn/always-learn/spectator modes must
// emit ZERO synthetic key presses. Simulates content.js applyBotKeys
// dispatch logic on top of the gate for every mode.
'use strict';
const assert = require('assert');
const { filterWanted } = require('../src/keygate.js');

// Mirror of content.js applyBotKeys: gate first, then keyup removed /
// keydown added, repeat keydowns only in drive mode.
function makeApplier() {
  const botKeys = new Set();
  const events = []; // [type, index]
  const blockedLog = [];
  function apply(wantedIn, mode) {
    const gated = filterWanted(wantedIn, mode);
    if (gated.blocked.length) blockedLog.push({ mode, blocked: gated.blocked });
    const wanted = gated.allowed;
    for (const i of [...botKeys]) if (!wanted.has(i)) { events.push(['keyup', i]); botKeys.delete(i); }
    for (const i of wanted) if (!botKeys.has(i)) { events.push(['keydown', i]); botKeys.add(i); }
    if (mode === 'drive') for (const i of botKeys) events.push(['keydown-repeat', i]);
  }
  return { apply, events, blockedLog, botKeys };
}

const ALL = new Set([0, 1, 2, 3, 4, 5]); // W A S D Space Shift

// Learn / idle (always-learn + spectator live in these modes): zero keys.
for (const mode of ['learn', 'idle']) {
  const a = makeApplier();
  // Every leak path tries: brain/hunter set, exploration, unstick [S,A],
  // watchdog recovery [W,D], respawn Space.
  a.apply(ALL, mode);
  a.apply(new Set([2, 1]), mode);
  a.apply(new Set([0, 3]), mode);
  a.apply(new Set([4]), mode);
  a.apply(new Set(), mode);
  const presses = a.events.filter(([t]) => t.startsWith('keydown'));
  assert.strictEqual(presses.length, 0, mode + ' mode emitted key presses: ' + JSON.stringify(a.events));
  assert.strictEqual(a.botKeys.size, 0);
  assert.ok(a.blockedLog.length >= 4, mode + ': blocked attempts are reported for panel log');
  assert.deepStrictEqual(a.blockedLog[3].blocked, [4], 'respawn Space attempt blocked + logged');
}

// Drive mode: keys pass normally.
{
  const a = makeApplier();
  a.apply(new Set([0, 3]), 'drive');
  assert.ok(a.events.some(([t, i]) => t === 'keydown' && i === 0), 'drive W passes');
  assert.ok(a.events.some(([t, i]) => t === 'keydown' && i === 3), 'drive D passes');
  // Switching to learn releases held keys (keyup only, no new presses).
  const before = a.events.length;
  a.apply(ALL, 'learn');
  const after = a.events.slice(before);
  assert.ok(after.every(([t]) => t === 'keyup'), 'mode switch only releases: ' + JSON.stringify(after));
  assert.strictEqual(a.botKeys.size, 0, 'no stuck keys after switch to learn');
}

// Gate unit shape.
assert.deepStrictEqual([...filterWanted(ALL, 'drive').allowed], [...ALL]);
assert.deepStrictEqual(filterWanted(ALL, 'learn').blocked, [...ALL]);
assert.strictEqual(filterWanted(new Set(), 'learn').blocked.length, 0);

console.log('keygate tests pass');
