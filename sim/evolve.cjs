// Evolutionary hunter tuning (v0.8): population of hunter-parameter
// genomes, short sim matches, selection + crossover + mutation.
// Fitness optimises WINNING (player kills vs best enemy bot) + kills,
// with hits/loot shaping because kills are rare in short matches.
// Candidate-generations = population x generations, counted honestly.
// Run: node sim/evolve.cjs [pop] [generations] [matchesPerCandidate] [seconds]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { runMatch, rng } = require('./simulator.cjs');

const PARAMS = {
  leadK: [0.05, 2.2], steerLead: [0, 0.35], fireWindow: [0.02, 0.14],
  fireWindowClose: [0, 0.18], fireYMin: [0.05, 0.5], fireYMax: [0.6, 0.98],
  wallThreshold: [0.45, 0.92], fleeHp: [0, 2], avoidDist: [0.35, 0.7],
  wHunt: [0.5, 5], wLoot: [0, 3], wFlee: [-2, 2], wAvoid: [0, 3], wDanger: [0, 3], finishBias: [0, 4],
  wallSoft: [0.45, 0.85], wallReverse: [0.7, 1.0], steerDeadband: [0.005, 0.06],
  huntFarPenalty: [0, 4], maxFireVx: [0.25, 2.5],
};
const FLAGS = ['driftHunt', 'brakeClose', 'fireSettled', 'lastChargeClose', 'strafeFlee'];
const DEFAULT_GENOME = { // v0.8.3 baked genome (round-7 tournament winner, in src/hunter.js)
  leadK: 0.05, steerLead: 0.022, fireWindow: 0.0344, fireWindowClose: 0.0233,
  fireYMin: 0.2377, fireYMax: 0.6943, wallThreshold: 0.8153,
  driftHunt: true, brakeClose: false, fireSettled: true, lastChargeClose: false, strafeFlee: false, fleeHp: 0.1913, avoidDist: 0.6308,
  wHunt: 4.502, wLoot: 1.6057, wFlee: -0.2016, wAvoid: 0.7832, wDanger: 0.1712, finishBias: 0.2287,
  wallSoft: 0.7885, wallReverse: 1, steerDeadband: 0.0216, huntFarPenalty: 0.5649, maxFireVx: 2.1393,
};
const clampP = (k, v) => Math.max(PARAMS[k][0], Math.min(PARAMS[k][1], v));

function fitnessOf(m, seconds) {
  // Smart predator: kills dominant, but survival matters and useless
  // movement (walls, spin) is penalised. Kill-and-survive beats
  // kill-once-and-die.
  return m.kills * 10 + m.hits * 1.0 + m.win * 3 + m.top2 * 0.5
    + (m.survival / (seconds || 45)) * 2 + m.loot * 0.15
    - m.deaths * 1.5 - m.wallHits * 0.12 - (m.spinEvents || 0) * 0.2; // round 8: wall penalty up (v0.8.3 wallHits 37.3)
}
function evaluateGenome(genome, seeds, seconds) {
  const tot = { kills: 0, deaths: 0, loot: 0, wallHits: 0, shots: 0, hits: 0, enemyBestKills: 0, win: 0, top2: 0, survival: 0, spinEvents: 0 };
  let fitness = 0;
  for (const seed of seeds) {
    const m = runMatch(seed, 'hunter', null, seconds, null, { ...genome, fleeHp: Math.round(genome.fleeHp ?? 1) });
    for (const k in tot) tot[k] += m[k];
    fitness += fitnessOf(m, seconds);
  }
  const avg = {};
  for (const k in tot) avg[k] = +(tot[k] / seeds.length).toFixed(3);
  return { fitness: +(fitness / seeds.length).toFixed(3), avg };
}

if (!isMainThread) {
  const { genomes, seeds, seconds } = workerData;
  parentPort.postMessage(genomes.map((g) => evaluateGenome(g, seeds, seconds)));
} else {
  const POP = +(process.argv[2] || 32);
  const GENS = +(process.argv[3] || 48);
  const MATCHES = +(process.argv[4] || 3);
  const SECONDS = +(process.argv[5] || 30);
  const WORKERS = 6;
  const rand = rng(20261224);
  const mutate = (g, scale) => {
    const out = { ...g };
    for (const k in PARAMS) {
      if (rand() < 0.75) {
        const span = PARAMS[k][1] - PARAMS[k][0];
        out[k] = +clampP(k, out[k] + (rand() * 2 - 1) * span * scale).toFixed(4);
      }
    }
    for (const f of FLAGS) if (rand() < 0.08) out[f] = !out[f];
    return out;
  };
  const randomGenome = () => {
    const g = {};
    for (const k in PARAMS) g[k] = +(PARAMS[k][0] + rand() * (PARAMS[k][1] - PARAMS[k][0])).toFixed(4);
    for (const f of FLAGS) g[f] = rand() < 0.3;
    return g;
  };

  async function evalPop(pop, seeds) {
    const chunks = Array.from({ length: WORKERS }, () => []);
    pop.forEach((g, i) => chunks[i % WORKERS].push(g));
    const parts = await Promise.all(chunks.map((genomes) => new Promise((resolve, reject) => {
      const w = new Worker(__filename, { workerData: { genomes, seeds, seconds: SECONDS } });
      w.on('message', resolve); w.on('error', reject);
    })));
    const results = new Array(pop.length);
    parts.forEach((part, wi) => part.forEach((r, j) => { results[wi + j * WORKERS] = r; }));
    return results;
  }

  (async () => {
    const started = Date.now();
    let pop = [DEFAULT_GENOME];
    try {
      const prev = JSON.parse(fs.readFileSync(path.join(__dirname, 'evolved.json'), 'utf8'));
      if (prev.genome) pop.push({ ...DEFAULT_GENOME, ...Object.fromEntries(Object.entries(prev.genome).filter(([,v]) => v !== null && !(typeof v === 'number' && Number.isNaN(v)))) });
    } catch (e) {}
    while (pop.length < POP) {
      const base = pop[pop.length % Math.min(pop.length, 2)];
      pop.push(pop.length % 4 === 0 ? randomGenome() : mutate(base, 0.15));
    }
    let bestEver = null;
    const history = [];
    const genBests = [];
    for (let gen = 0; gen < GENS; gen++) {
      // Common seeds within a generation (fair comparison), rotating
      // across generations so nobody overfits one arena set.
      const SEED_BASE = +(process.argv[6] || 700000);
      const seeds = Array.from({ length: MATCHES }, (_, i) => SEED_BASE + gen * 1009 + i * 131);
      const results = await evalPop(pop, seeds);
      const ranked = pop.map((g, i) => ({ genome: g, ...results[i] }))
        .sort((a, b) => b.fitness - a.fitness);
      const best = ranked[0];
      if (!bestEver || best.fitness > bestEver.fitness) bestEver = { ...best, gen };
      genBests.push({ genome: best.genome, gen, sampleFitness: best.fitness });
      history.push({ gen, bestFitness: best.fitness, bestAvg: best.avg,
        medianFitness: ranked[Math.floor(POP / 2)].fitness });
      console.log(`gen ${gen + 1}/${GENS} best fitness ${best.fitness} kills ${best.avg.kills} hits ${best.avg.hits} win ${best.avg.win} deaths ${best.avg.deaths} loot ${best.avg.loot} (${Math.round((Date.now() - started) / 1000)}s)`);
      fs.writeFileSync(path.join(__dirname, 'evolved.json'), JSON.stringify({
        genome: bestEver.genome, fitness: bestEver.fitness, avg: bestEver.avg,
        population: POP, generations: gen + 1, candidateGenerations: POP * (gen + 1),
        matchesPerCandidate: MATCHES, matchSeconds: SECONDS, history,
      }, null, 2));
      if (gen === GENS - 1) break;
      const elites = ranked.slice(0, 6).map((r) => r.genome);
      const next = elites.slice();
      const scale = 0.16 * Math.pow(0.55, gen / GENS) + 0.03;
      while (next.length < POP) {
        const pick = () => ranked[Math.min(POP - 1,
          Math.floor(Math.pow(rand(), 2) * POP))].genome;
        const a = pick(), b = pick();
        const child = {};
        for (const k in PARAMS) child[k] = rand() < 0.5 ? a[k] : b[k];
        for (const f of FLAGS) child[f] = rand() < 0.5 ? a[f] : b[f];
        next.push(mutate(child, scale));
      }
      pop = next;
    }
    // Tournament of champions: per-gen bests re-evaluated on 48 common
    // fresh seeds. Kills the winner's-curse (12-seed samples kept lying:
    // round-5 best sample kills 0.833 -> 0.262 on 256 fresh seeds).
    const seen = new Set(); const champs = [];
    for (const c of [...genBests, { genome: DEFAULT_GENOME, gen: -1 }]) {
      const key = JSON.stringify(c.genome);
      if (!seen.has(key)) { seen.add(key); champs.push(c); }
    }
    const tSeeds = Array.from({ length: 48 }, (_, i) => (+(process.argv[6] || 700000)) + 999983 + i * 149);
    const tResults = await evalPop(champs.map((c) => c.genome), tSeeds);
    const rankedChamps = champs.map((c, i) => ({ ...c, ...tResults[i] }))
      .sort((a, b) => b.fitness - a.fitness);
    console.log('TOURNAMENT', JSON.stringify(rankedChamps.map((c) => ({
      gen: c.gen, fitness: c.fitness, kills: c.avg.kills, hits: c.avg.hits,
      deaths: c.avg.deaths, wallHits: c.avg.wallHits, win: c.avg.win }))));
    const champ = rankedChamps[0];
    bestEver = { genome: champ.genome, fitness: champ.fitness, avg: champ.avg, gen: champ.gen, tournamentSeeds: 48 };
    fs.writeFileSync(path.join(__dirname, 'evolved.json'), JSON.stringify({
      genome: bestEver.genome, fitness: bestEver.fitness, avg: bestEver.avg,
      population: POP, generations: GENS, candidateGenerations: POP * GENS,
      matchesPerCandidate: MATCHES, matchSeconds: SECONDS, history,
      tournament: rankedChamps.map((c) => ({ gen: c.gen, fitness: c.fitness, avg: c.avg, genome: c.genome })),
    }, null, 2));
    console.log('BEST', JSON.stringify(bestEver));
    console.log(`candidate-generations ${POP * GENS}, total matches ${POP * GENS * MATCHES}, wall ${Math.round((Date.now() - started) / 1000)}s`);
  })().catch((e) => { console.error(e); process.exit(1); });
}
