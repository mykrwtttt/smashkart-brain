// Private-lobby autostart gate tests (v0.9.0).
// Autostart must ONLY fire on smashkarts.io WITH a private room code.
'use strict';
const assert = require('assert');
const A = require('../src/autostart.js');

// private room link + autopilot -> allowed, identity parsed
let r = A.parseAutostart('#autopilot=1&bot=3&gen=2', '?mode=1&room=in640425&arena=starwarpstation', 'smashkarts.io');
assert.strictEqual(r.allowed, true);
assert.strictEqual(r.botId, '3');
assert.strictEqual(r.generation, 2);
assert.strictEqual(r.room, 'in640425');

// no room code (public lobby) -> refused even with autopilot=1
r = A.parseAutostart('#autopilot=1&bot=1', '', 'smashkarts.io');
assert.strictEqual(r.autopilot, true);
assert.strictEqual(r.allowed, false);
assert.match(r.reason, /no private room/);

// wrong host -> refused
r = A.parseAutostart('#autopilot=1&bot=1', '?room=abc', 'evil.example.com');
assert.strictEqual(r.allowed, false);

// no autopilot flag -> identity only, no autostart
r = A.parseAutostart('#bot=5', '?room=abc', 'smashkarts.io');
assert.strictEqual(r.autopilot, false);
assert.strictEqual(r.allowed, false);
assert.strictEqual(r.botId, '5');

// genome round-trip through hash
const genome = { leadK: 0.5, driftHunt: true, wHunt: 3.2 };
const enc = A.encodeGenome(genome);
assert.ok(!/[+/=]/.test(enc), 'base64url safe');
r = A.parseAutostart('#autopilot=1&bot=2&genome=' + enc, '?room=xyz', 'www.smashkarts.io');
assert.strictEqual(r.allowed, true);
assert.deepStrictEqual(r.genome, genome);

// garbage genome -> null, still allowed with default genome
r = A.parseAutostart('#autopilot=1&genome=!!!', '?room=xyz', 'smashkarts.io');
assert.strictEqual(r.genome, null);
assert.strictEqual(r.allowed, true);

console.log('autostart.test.cjs PASS');
