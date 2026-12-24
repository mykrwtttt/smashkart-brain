// Spectator learning: detection state machine, pseudo-label steering
// sign on synthetic shifting frames, export flag round-trip.
'use strict';
const assert = require('assert');
const { createSpectator, inferPseudoKeys } = require('../src/spectator.js');
const { createRecorder, decodeDrivingData, FLAGS } = require('../src/driving-data.js');

const W = 32, H = 18;
const live = { enabled: true, live: true, hudPresent: true, humanActive: false, deadHint: false };

// --- detection: sustained off-keys + live HUD -> spectating ---
{
  const sp = createSpectator();
  let st = sp.update(live, 0);
  assert.strictEqual(st.spectating, false, 'not instant');
  st = sp.update(live, 3999);
  assert.strictEqual(st.spectating, false, 'still inside idle threshold');
  st = sp.update(live, 4000);
  assert.strictEqual(st.spectating, true, 'spectating after 4s off keys');
  assert.strictEqual(st.started, true);
  assert.strictEqual(sp.sessions, 1);
  // da presses a key -> back driving, ends immediately
  st = sp.update({ ...live, humanActive: true }, 4500);
  assert.strictEqual(st.spectating, false, 'keys end spectating');
  assert.strictEqual(st.ended, true);
}

// --- detection: dead hint starts faster; menu/disabled never ---
{
  const sp = createSpectator();
  sp.update({ ...live, deadHint: true }, 0);
  assert.strictEqual(sp.update({ ...live, deadHint: true }, 1200).spectating, true,
    'dead hint -> spectating at 1.2s');

  const menu = createSpectator();
  menu.update({ ...live, hudPresent: false }, 0);
  assert.strictEqual(menu.update({ ...live, hudPresent: false }, 10000).spectating, false,
    'menu (no HUD) never spectates');

  const off = createSpectator();
  off.update({ ...live, enabled: false }, 0);
  assert.strictEqual(off.update({ ...live, enabled: false }, 10000).spectating, false,
    'learn toggles off -> never spectates (autopilot excluded by caller)');

  const driving = createSpectator();
  driving.update({ ...live, humanActive: true }, 0);
  assert.strictEqual(driving.update({ ...live, humanActive: true }, 10000).spectating, false,
    'da driving -> not spectating');
}

// --- detection: brief HUD flicker does not end a session ---
{
  const sp = createSpectator();
  sp.update(live, 0);
  sp.update(live, 4000);
  assert.strictEqual(sp.spectating, true);
  let st = sp.update({ ...live, hudPresent: false }, 5000);
  assert.strictEqual(st.spectating, true, 'flicker tolerated');
  st = sp.update({ ...live, hudPresent: false }, 6600);
  assert.strictEqual(st.spectating, false, 'sustained not-live ends it');
  assert.strictEqual(st.ended, true);
}

// --- pseudo-label steering sign on synthetic shifting frames ---
function frameWithBars(offset) {
  // Vertical bars at pseudo-random columns; shifting offset moves the
  // whole scene horizontally, like a camera turn.
  const gray = new Float32Array(W * H).fill(40);
  const bars = [2, 7, 11, 17, 23, 29];
  for (let y = 0; y < H; y++) {
    for (const b of bars) {
      const x = ((b + offset) % W + W) % W;
      gray[y * W + x] = 220;
      gray[y * W + ((x + 1) % W)] = 160;
    }
  }
  return gray;
}
{
  const base = frameWithBars(0);
  // Features moved RIGHT by 2 -> camera turned LEFT -> A
  const right = inferPseudoKeys(base, frameWithBars(2), {});
  assert.strictEqual(right.shift, 2, 'shift detected +2, got ' + right.shift);
  assert.strictEqual(right.y[1], 1, 'features right -> A');
  assert.strictEqual(right.y[3], 0);
  assert.strictEqual(right.y[0], 1, 'scene moving -> W');
  assert.ok(right.confidence >= 0.6, 'clear flow = high confidence ' + right.confidence);

  // Features moved LEFT by 2 -> camera turned RIGHT -> D
  const left = inferPseudoKeys(base, frameWithBars(-2), {});
  assert.strictEqual(left.shift, -2, 'shift detected -2, got ' + left.shift);
  assert.strictEqual(left.y[3], 1, 'features left -> D');
  assert.strictEqual(left.y[1], 0);

  // No movement: no steering, no W, low-ish confidence
  const still = inferPseudoKeys(base, frameWithBars(0), {});
  assert.strictEqual(still.y[1] + still.y[3], 0, 'still frame -> no steer');
  assert.strictEqual(still.y[0], 0, 'still frame -> no W');
  assert.ok(still.confidence < 0.6, 'still frame not high confidence');

  // Fire from SMASH popup rising
  const fire = inferPseudoKeys(base, frameWithBars(1), {
    hud: { centerWhite: 0.3, weaponVar: 20 },
    prevHud: { centerWhite: 0.02, weaponVar: 20 },
  });
  assert.strictEqual(fire.y[4], 1, 'SMASH popup -> Space pseudo-label');
  const noFire = inferPseudoKeys(base, frameWithBars(1), {
    hud: { centerWhite: 0.02, weaponVar: 20 },
    prevHud: { centerWhite: 0.02, weaponVar: 20 },
  });
  assert.strictEqual(noFire.y[4], 0, 'no HUD event -> no fire label');
}

// --- export flag round-trip: spectator + pseudoHighConf survive ---
{
  const rec = createRecorder({ inputSize: 1728, cap: 100, intervalMs: 100 });
  const x = new Float32Array(1728).fill(0.1);
  rec.push(x, [1, 1, 0, 0, 0, 0], FLAGS.spectator | FLAGS.pseudoHighConf | FLAGS.enemySeen, 1000);
  rec.push(x, [1, 0, 0, 1, 1, 0], FLAGS.hasWeapon, 1100); // da's own sample
  const obj = rec.exportObject({ extensionVersion: 'test', spectatorSamples: 1 });
  assert.strictEqual(obj.spectatorSamples, 1);
  assert.strictEqual(obj.flagBits.spectator, 64);
  const decoded = decodeDrivingData(JSON.parse(JSON.stringify(obj)));
  assert.ok(decoded[0].flags & FLAGS.spectator, 'spectator flag round-trips');
  assert.ok(decoded[0].flags & FLAGS.pseudoHighConf, 'confidence flag round-trips');
  assert.ok(!(decoded[1].flags & FLAGS.spectator), 'da sample not flagged spectator');
  assert.deepStrictEqual(decoded[0].y, [1, 1, 0, 0, 0, 0]);
}

console.log('spectator tests pass');
