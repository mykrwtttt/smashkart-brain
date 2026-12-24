// Tournament of champions + island migration.
// Default mode: every island winner + baked genome on SAME fresh seeds;
// output keeps a DIVERSE champion set (greedy fitness+distance), not just
// one winner, so the next run seeds islands from different styles.
// --migrate mode: evaluate every island's top-3 elites, pick a diverse
// top set, write migration.json — stage-2 islands receive these as
// migrants and must beat them under their own style to breed.
// Usage: node sim/champion.cjs <shardDir> [seedBase] [count] [seconds] [outFile] [--migrate]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { runMatch } = require('./simulator.cjs');
const { DEFAULT_GENOME, fitnessOf, genomeDistance } = require('./shard.cjs');
// Greedy diverse top set: next pick maximises fitness + distance to picks.
function diverseTop(ranked, k) {
  const picks = [];
  const pool = [...ranked];
  while (picks.length < k && pool.length) {
    let bi = 0, bs = -Infinity;
    pool.forEach((r, i) => {
      const d = picks.length ? Math.min(...picks.map(p => genomeDistance(p.genome, r.genome))) : 0;
      const s = r.fitness + 6 * d;
      if (s > bs) { bs = s; bi = i; }
    });
    picks.push(pool.splice(bi, 1)[0]);
  }
  return picks;
}

function evaluate(genome, seeds, seconds) {
  const tot = { kills: 0, deaths: 0, loot: 0, wallHits: 0, shots: 0, hits: 0, win: 0, top2: 0, survival: 0, spinEvents: 0 };
  let fitness = 0;
  for (const seed of seeds) {
    const m = runMatch(seed, 'hunter', null, seconds, null, { ...genome, fleeHp: Math.round(genome.fleeHp ?? 1) });
    for (const k in tot) tot[k] += m[k] || 0;
    fitness += fitnessOf(m, seconds);
  }
  const avg = {}; for (const k in tot) avg[k] = +(tot[k] / seeds.length).toFixed(3);
  return { fitness: +(fitness / seeds.length).toFixed(3), avg };
}
if (!isMainThread) {
  parentPort.postMessage(workerData.genomes.map((g) => evaluate(g, workerData.seeds, workerData.seconds)));
} else {
  const DIR = process.argv[2] || __dirname;
  const SEED_BASE = +(process.argv[3] || 9000000);
  const COUNT = +(process.argv[4] || 128);
  const SECONDS = +(process.argv[5] || 90);
  const OUT = process.argv[6] || path.join(__dirname, 'champion.json');
  const MIGRATE = process.argv.includes('--migrate');
  const files = fs.readdirSync(DIR).filter(f => /^(shard|stage1|stage2)-.*\.json$/.test(f)).sort();
  const entries = MIGRATE ? [] : [{ name: 'baked-v0.8.3', genome: DEFAULT_GENOME }];
  let candGens = 0, totalMatches = 0;
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    candGens += j.candidateGenerations || 0; totalMatches += j.totalMatches || 0;
    if (MIGRATE && Array.isArray(j.topGenomes) && j.topGenomes.length) {
      j.topGenomes.forEach((t, i) => entries.push({
        name: `island-${j.shard}-${j.style || '?'}-elite${i}`, genome: t.genome,
        from: j.shard, style: j.style,
      }));
    } else if (j.genome) {
      entries.push({ name: f.replace(/\.json$/, ''), genome: j.genome, from: j.shard, style: j.style });
    }
  }
  if (!entries.length) { console.error('no shard genomes found in ' + DIR); process.exit(1); }
  const seeds = Array.from({ length: COUNT }, (_, i) => SEED_BASE + i * 149);
  const WORKERS = Math.min(4, entries.length);
  const chunks = Array.from({ length: WORKERS }, () => []);
  entries.forEach((e, i) => chunks[i % WORKERS].push(e.genome));
  (async () => {
    const parts = await Promise.all(chunks.filter(c => c.length).map((genomes) => new Promise((resolve, reject) => {
      const w = new Worker(__filename, { workerData: { genomes, seeds, seconds: SECONDS } });
      w.on('message', resolve); w.on('error', reject);
    })));
    const results = new Array(entries.length);
    parts.forEach((part, wi) => part.forEach((r, j) => { results[wi + j * WORKERS] = r; }));
    const ranked = entries.map((e, i) => ({ name: e.name, from: e.from, style: e.style, genome: e.genome, ...results[i] }))
      .sort((a, b) => b.fitness - a.fitness);
    const champ = ranked[0], baked = ranked.find(r => r.name === 'baked-v0.8.3');
    // Diverse set: top by fitness AND far apart in genome space. In migrate
    // mode these travel to other islands; in tournament mode they seed the
    // NEXT run (each island picks a different one — anti-clone).
    const diverse = diverseTop(ranked.filter(r => r.name !== 'baked-v0.8.3'), MIGRATE ? 8 : 10)
      .map(r => ({ name: r.name, from: r.from, style: r.style, genome: r.genome, fitness: r.fitness, avg: r.avg }));
    const report = {
      mode: MIGRATE ? 'migrate' : 'tournament',
      champion: champ.name,
      beatsBaked: baked ? (champ.name !== 'baked-v0.8.3' && champ.fitness > baked.fitness) : null,
      validationSeeds: COUNT, seedBase: SEED_BASE, matchSeconds: SECONDS,
      shards: files.length, entries: entries.length,
      candidateGenerations: candGens, trainingMatches: totalMatches,
      genome: champ.genome, fitness: champ.fitness, avg: champ.avg,
      baked: baked ? { fitness: baked.fitness, avg: baked.avg } : null,
      migrants: MIGRATE ? diverse : undefined,
      diverseChampions: diverse,
      ranking: ranked.map(r => ({ name: r.name, style: r.style, fitness: r.fitness, avg: r.avg })),
    };
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    const md = [`# ${MIGRATE ? 'Migration' : 'Champion'} report`, '',
      `Islands: ${files.length} | entries: ${entries.length} | candidate-generations: ${candGens} | training matches: ${totalMatches}`,
      `Validation: ${COUNT} fresh ${SECONDS}s seeds (base ${SEED_BASE})`, '',
      '| entry | style | fitness | kills | hits | deaths | loot | wallHits | win | top2 |', '|---|---|---|---|---|---|---|---|---|---|',
      ...ranked.map(r => `| ${r.name} | ${r.style || '-'} | ${r.fitness} | ${r.avg.kills} | ${r.avg.hits} | ${r.avg.deaths} | ${r.avg.loot} | ${r.avg.wallHits} | ${r.avg.win} | ${r.avg.top2} |`),
      '', MIGRATE
        ? `Migrants travelling to stage-2 islands: ${diverse.map(d => d.name).join(', ')}`
        : `Champion: **${champ.name}** — beats baked: ${report.beatsBaked}. Diverse champions seeding next run: ${diverse.map(d => d.name).join(', ')}`].join('\n');
    fs.writeFileSync(OUT.replace(/\.json$/, '.md'), md);
    console.log(md);
  })().catch((e) => { console.error(e); process.exit(1); });
}
