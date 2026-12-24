// Generate REAL sample live snapshots (probe matches, one per island
// style) and build the local demo dashboard with them embedded, so da
// sees the layout today. The real page is docs/index.html on GitHub
// Pages; it polls live-data branch files and falls back to this sample
// only when no run is live.
// Usage: node sim/live-sample.cjs [outHtml]
'use strict';
const fs = require('fs');
const path = require('path');
const { probeBot, liveSnapshot } = require('./live.cjs');
const { DEFAULT_GENOME, ISLAND_PROFILES, profileForShard, evaluateGenome } = require('./shard.cjs');

const samples = [];
for (let shard = 0; shard < 20; shard++) {
  const profile = profileForShard(shard);
  const genome = { ...DEFAULT_GENOME };
  for (const k in profile.bias) genome[k] = (genome[k] + profile.bias[k]) / 2;
  const seed = 5000000 + shard * 100000 + 17;
  const { bot } = probeBot(genome, seed);
  const best = evaluateGenome(genome, [seed + 1, seed + 2, seed + 3], 30, profile.w);
  samples.push(liveSnapshot({
    shard, style: profile.name, stage: 'demo', gen: 3, gens: 8, pop: 16,
    best, bot, progress: { candidatesDone: 8, candidatesTotal: 16 }, status: 'demo',
  }));
  console.log(`sample pod ${shard} (${profile.name}) mode ${bot && bot.mode} fitness ${best.fitness}`);
}
const root = path.join(__dirname, '..');
fs.writeFileSync(path.join(__dirname, 'live-sample.json'), JSON.stringify(samples, null, 1));
const html = fs.readFileSync(path.join(root, 'docs', 'index.html'), 'utf8')
  .replace('/*__SAMPLE__*/null', JSON.stringify(samples));
const out = process.argv[2] || path.join(root, '..', 'your_files', 'smashkart-live.html');
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, html);
console.log(`demo dashboard -> ${out} (${Math.round(html.length / 1024)}KB, ${ISLAND_PROFILES.length} styles)`);
