// Private-lobby evolution: genome round-trip, fitness ranking, selection.
'use strict';
const assert = require('assert');
const G = require('../src/genome.js');

// Round-trip: make -> parse -> identical sanitized genome.
const file = G.makeGenomeFile('bot-3', 2, { ...G.DEFAULT_GENOME, wHunt: 3.3, driftHunt: false });
const parsed = G.parseGenomeFile(JSON.parse(JSON.stringify(file)));
assert.strictEqual(parsed.botId, 'bot-3');
assert.strictEqual(parsed.generation, 2);
assert.strictEqual(parsed.genome.wHunt, 3.3);
assert.strictEqual(parsed.genome.driftHunt, false);
assert.strictEqual(parsed.genome.wLoot, G.DEFAULT_GENOME.wLoot);

// Sim evolved.json shape {genome:{...}} also parses; junk is rejected.
assert.strictEqual(G.parseGenomeFile({ genome: G.DEFAULT_GENOME }).genome.leadK, 0.05);
assert.throws(() => G.parseGenomeFile({ hello: 1 }), /no hunter genome/);

// Sanitizer clamps out-of-range values into evolved ranges.
const clamped = G.sanitizeGenome({ wHunt: 999, fireYMin: -5, bogus: 1 });
assert.strictEqual(clamped.wHunt, G.PARAMS.wHunt[1]);
assert.strictEqual(clamped.fireYMin, G.PARAMS.fireYMin[0]);
assert.ok(!('bogus' in clamped));

// Fitness: killer+survivor beats wall-hugger spinner; length-normalised.
const killer = G.fitnessOfResult({ kills: 3, deaths: 0, loot: 4, wallEvents: 1, rotations: 0, durationSec: 180, survivalSec: 180 });
const spinner = G.fitnessOfResult({ kills: 0, deaths: 2, loot: 1, wallEvents: 9, rotations: 6, durationSec: 180, survivalSec: 120 });
assert.ok(killer > spinner, `${killer} > ${spinner}`);

// Selection: winner elite unchanged, population size + generation advance,
// deterministic for a fixed seed.
const results = [0, 1, 2, 3].map((i) => ({
  botId: 'bot-' + (i + 1), generation: 0,
  genome: G.mutateGenome(G.DEFAULT_GENOME, G.rng(100 + i), 0.2),
  metrics: { kills: 3 - i, deaths: i, loot: 4 - i, wallEvents: i * 2, rotations: i, durationSec: 180, survivalSec: 180 - i * 20 },
}));
const sel = G.selectGeneration(results, { pop: 6, keep: 2, seed: 42 });
assert.strictEqual(sel.ranked[0].botId, 'bot-1');
assert.strictEqual(sel.generation, 1);
assert.strictEqual(sel.next.length, 6);
assert.deepStrictEqual(sel.next[0].genome, G.sanitizeGenome(results[0].genome));
assert.strictEqual(sel.next[0].botId, 'bot-1');
const sel2 = G.selectGeneration(results, { pop: 6, keep: 2, seed: 42 });
assert.deepStrictEqual(sel.next.map((n) => n.genome), sel2.next.map((n) => n.genome));

// Initial population: bot-1 is the baked ancestor, rest differ.
const gen0 = G.initialPopulation(8, 7);
assert.strictEqual(gen0.length, 8);
assert.deepStrictEqual(gen0[0].genome, G.sanitizeGenome(G.DEFAULT_GENOME));
assert.notDeepStrictEqual(gen0[1].genome, gen0[0].genome);

console.log('lobby tests pass');
