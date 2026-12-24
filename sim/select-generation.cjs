// Private-lobby generation selector (v0.8.6).
//
// Da runs N bots (one genome each) in ONE private Smash Karts room, exports
// each bot's match-result JSON from the side panel (Lobby tab), then:
//
//   node sim/select-generation.cjs lobby/results-gen0/ --out lobby/gen1
//
// Ranks bots by kills + survival + movement quality (wall/rotation
// penalties), keeps the elites unchanged, breeds the rest by
// crossover+mutation of the top half, and writes importable bot-*.json
// genome files for the next generation + a report.
//
// First generation (no results yet):
//   node sim/select-generation.cjs --init 8 --out lobby/gen0
//
// Options: --out DIR (default lobby/next-gen) --pop N --keep N --seed N
'use strict';
const fs = require('fs');
const path = require('path');
const G = require('../src/genome.js');

const argv = process.argv.slice(2);
const opt = { out: 'lobby/next-gen', pop: null, keep: 2, seed: 20261224, init: null };
const inputs = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--out') opt.out = argv[++i];
  else if (a === '--pop') opt.pop = +argv[++i];
  else if (a === '--keep') opt.keep = +argv[++i];
  else if (a === '--seed') opt.seed = +argv[++i];
  else if (a === '--init') opt.init = +argv[++i];
  else inputs.push(a);
}

function writeGenomes(files, dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of files) {
    fs.writeFileSync(path.join(dir, f.botId + '.json'), JSON.stringify(f, null, 2));
  }
}

if (opt.init) {
  const files = G.initialPopulation(opt.init, opt.seed);
  writeGenomes(files, opt.out);
  console.log(`gen 0: ${files.length} bot genomes -> ${opt.out}/ (bot-1 = v0.8.3 baked, rest mutations)`);
  console.log('Import one bot-*.json per tab/profile (Lobby tab), join the SAME private room, autopilot each.');
  process.exit(0);
}

if (!inputs.length) {
  console.error('usage: node sim/select-generation.cjs <result.json|dir> [...] [--out DIR] [--pop N] [--keep N] [--seed N]');
  console.error('   or: node sim/select-generation.cjs --init 8 --out lobby/gen0');
  process.exit(1);
}

const files = [];
for (const input of inputs) {
  const st = fs.statSync(input);
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(input).filter((n) => n.endsWith('.json')).sort()) {
      files.push(path.join(input, name));
    }
  } else files.push(input);
}

const results = [];
for (const file of files) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.format !== 'smashkart-match-result') { console.warn('skip (not a match result):', file); continue; }
    results.push({
      botId: String(data.botId || path.basename(file, '.json')),
      generation: data.generation | 0,
      genome: G.sanitizeGenome(data.genome),
      metrics: data.metrics || {},
      file,
    });
  } catch (e) { console.warn('skip (unreadable):', file, e.message); }
}
if (results.length < 2) {
  console.error(`need at least 2 match-result files, got ${results.length}. Export each bot's result from the Lobby tab after the match.`);
  process.exit(1);
}

const { ranked, generation, next } = G.selectGeneration(results, {
  pop: opt.pop || results.length, keep: opt.keep, seed: opt.seed,
});
writeGenomes(next, opt.out);

const lines = [
  `# Private-lobby generation ${generation - 1} results`,
  '',
  '| rank | bot | fitness | kills | deaths | loot | wall | rotations | survival s |',
  '|---|---|---|---|---|---|---|---|---|',
  ...ranked.map((r, i) => {
    const m = r.metrics;
    return `| ${i + 1} | ${r.botId} | ${r.fitness} | ${m.kills || 0} | ${m.deaths || 0} | ${m.loot || 0} | ${m.wallEvents || 0} | ${m.rotations || 0} | ${m.survivalSec || 0} |`;
  }),
  '',
  `Winner: ${ranked[0].botId} (fitness ${ranked[0].fitness}). Next generation ${generation}: ${next.length} genomes in ${opt.out}/ (top ${Math.min(opt.keep, ranked.length)} elite unchanged, rest crossover+mutation of top half, seed ${opt.seed}).`,
];
fs.writeFileSync(path.join(opt.out, 'report.md'), lines.join('\n') + '\n');
fs.writeFileSync(path.join(opt.out, 'report.json'), JSON.stringify({
  generation, seed: opt.seed,
  ranked: ranked.map((r) => ({ botId: r.botId, fitness: r.fitness, metrics: r.metrics })),
  next: next.map((n) => ({ botId: n.botId, parents: n.parents })),
}, null, 2));

console.log(lines.join('\n'));
console.log(`\nNext: import ${opt.out}/bot-*.json (one per tab/profile), same private room, fight again.`);
