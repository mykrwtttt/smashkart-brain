// One evolution island: a whole population evolving with its own STYLE.
// Island model (da, 2026-12-24): 20 islands must NOT all make same-level
// clone bots, so each island gets a different fitness emphasis, mutation
// rate and starting bias (kills-heavy / survival / clean-movement /
// fire-heavy / loot-hunter, cycling). Between generation blocks islands
// EXCHANGE their best genomes (migration file from champion.cjs --migrate):
// a migrant that is great at killing lands on a survival island and the
// cross pushes both styles up. Final selection keeps a DIVERSE champion
// set, not one winner, so the next run starts from several styles.
// Usage: node sim/shard.cjs <shardId> <seedBase> [pop] [gens] [matches]
//        [seconds] [workers] [outFile] [seedGenomeJson] [profile] [migrantsJson]
// Simulator only. No gameplay data, no network, no secrets.
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { runMatch, rng } = require('./simulator.cjs');
const { probeBot, liveSnapshot, makePublisher } = require('./live.cjs');

const PARAMS = {
  leadK: [0.05, 2.2], steerLead: [0, 0.35], fireWindow: [0.02, 0.14],
  fireWindowClose: [0, 0.18], fireYMin: [0.05, 0.5], fireYMax: [0.6, 0.98],
  wallThreshold: [0.45, 0.92], fleeHp: [0, 2], avoidDist: [0.35, 0.7],
  wHunt: [0.5, 5], wLoot: [0, 3], wFlee: [-2, 2], wAvoid: [0, 3], wDanger: [0, 3], finishBias: [0, 4],
  wallSoft: [0.45, 0.85], wallReverse: [0.7, 1.0], steerDeadband: [0.005, 0.06],
  huntFarPenalty: [0, 4], maxFireVx: [0.25, 2.5],
};
const FLAGS = ['driftHunt', 'brakeClose', 'fireSettled', 'lastChargeClose', 'strafeFlee'];
// v0.8.3 baked genome — keep in sync with src/hunter.js defaults.
const DEFAULT_GENOME = {
  leadK: 0.05, steerLead: 0.022, fireWindow: 0.0344, fireWindowClose: 0.0233,
  fireYMin: 0.2377, fireYMax: 0.6943, wallThreshold: 0.8153,
  driftHunt: true, brakeClose: false, fireSettled: true, lastChargeClose: false, strafeFlee: false,
  fleeHp: 0.1913, avoidDist: 0.6308, wHunt: 4.502, wLoot: 1.6057, wFlee: -0.2016,
  wAvoid: 0.7832, wDanger: 0.1712, finishBias: 0.2287, wallSoft: 0.7885, wallReverse: 1,
  steerDeadband: 0.0216, huntFarPenalty: 0.5649, maxFireVx: 2.1393,
};
const clampP = (k, v) => Math.max(PARAMS[k][0], Math.min(PARAMS[k][1], v));
// Island styles: same kill+survive goal, different emphasis, so islands
// explore different corners instead of converging to one clone. `bias`
// shifts the starting genome, `mut` scales mutation, `w` reweights fitness.
const ISLAND_PROFILES = [
  { name: 'kills-heavy', mut: 1.0, diversity: 0.6,
    w: { kills: 16, hits: 1.2, win: 4, top2: 0.5, survival: 1, loot: 0.1, deaths: 1.0, wall: 0.08, spin: 0.2 },
    bias: { wHunt: 5, finishBias: 2.5, wFlee: -1 } },
  { name: 'survival', mut: 0.7, diversity: 0.6,
    w: { kills: 8, hits: 0.8, win: 3, top2: 1.5, survival: 5, loot: 0.2, deaths: 4, wall: 0.12, spin: 0.3 },
    bias: { wFlee: 1.5, wAvoid: 2, fleeHp: 1.5 } },
  { name: 'clean-movement', mut: 0.55, diversity: 0.8,
    w: { kills: 9, hits: 1, win: 3, top2: 0.5, survival: 2, loot: 0.2, deaths: 1.5, wall: 0.45, spin: 1.2 },
    bias: { wallThreshold: 0.65, steerDeadband: 0.04 } },
  { name: 'fire-heavy', mut: 1.25, diversity: 0.6,
    w: { kills: 11, hits: 2.5, win: 3, top2: 0.5, survival: 1.5, loot: 0.1, deaths: 1.2, wall: 0.1, spin: 0.2 },
    bias: { fireWindow: 0.09, fireYMin: 0.12, leadK: 0.8 } },
  { name: 'loot-hunter', mut: 0.85, diversity: 0.8,
    w: { kills: 10, hits: 1, win: 3, top2: 0.5, survival: 2, loot: 0.8, deaths: 1.5, wall: 0.12, spin: 0.2 },
    bias: { wLoot: 2.8, huntFarPenalty: 1.5 } },
];
const profileForShard = (id) => ISLAND_PROFILES[Math.abs(+id || 0) % ISLAND_PROFILES.length];
// Normalised genome distance 0..~1 — used for novelty bonus + diverse picks.
function genomeDistance(a, b) {
  let s = 0, n = 0;
  for (const k in PARAMS) { const span = PARAMS[k][1] - PARAMS[k][0]; s += Math.abs((a[k] ?? 0) - (b[k] ?? 0)) / span; n++; }
  for (const f of FLAGS) { s += a[f] === b[f] ? 0 : 0.5; n++; }
  return +(s / n).toFixed(4);
}
function fitnessOf(m, seconds, w) {
  const W = w || { kills: 10, hits: 1, win: 3, top2: 0.5, survival: 2, loot: 0.15, deaths: 1.5, wall: 0.12, spin: 0.2 };
  return m.kills * W.kills + m.hits * W.hits + m.win * W.win + m.top2 * W.top2
    + (m.survival / (seconds || 45)) * W.survival + m.loot * W.loot
    - m.deaths * W.deaths - m.wallHits * W.wall - (m.spinEvents || 0) * W.spin;
}
function evaluateGenome(genome, seeds, seconds, weights) {
  const tot = { kills: 0, deaths: 0, loot: 0, wallHits: 0, shots: 0, hits: 0, win: 0, top2: 0, survival: 0, spinEvents: 0 };
  let fitness = 0;
  for (const seed of seeds) {
    const m = runMatch(seed, 'hunter', null, seconds, null, { ...genome, fleeHp: Math.round(genome.fleeHp ?? 1) });
    for (const k in tot) tot[k] += m[k] || 0;
    fitness += fitnessOf(m, seconds, weights);
  }
  const avg = {}; for (const k in tot) avg[k] = +(tot[k] / seeds.length).toFixed(3);
  return { fitness: +(fitness / seeds.length).toFixed(3), avg };
}
if (!isMainThread) {
  const { genomes, seeds, seconds, weights } = workerData;
  parentPort.postMessage(genomes.map((g) => evaluateGenome(g, seeds, seconds, weights)));
} else if (require.main === module) {
  const SHARD = process.argv[2] || '0';
  const SEED_BASE = +(process.argv[3] || 5000000);
  const POP = +(process.argv[4] || 20), GENS = +(process.argv[5] || 20);
  const MATCHES = +(process.argv[6] || 12), SECONDS = +(process.argv[7] || 90);
  const WORKERS = Math.max(1, +(process.argv[8] || 4));
  const OUT = process.argv[9] || path.join(__dirname, `shard-${SHARD}.json`);
  const SEED_GENOME_FILE = process.argv[10];
  const PROFILE = ISLAND_PROFILES.find(p => p.name === process.argv[11]) || profileForShard(SHARD);
  const MIGRANTS_FILE = process.argv[12];
  const rand = rng(SEED_BASE ^ 0x9e3779b9);
  const mutate = (g, scale) => {
    const out = { ...g };
    for (const k in PARAMS) if (rand() < 0.75) {
      const span = PARAMS[k][1] - PARAMS[k][0];
      out[k] = +clampP(k, out[k] + (rand() * 2 - 1) * span * scale).toFixed(4);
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
  async function evalPop(pop, seeds, onProgress) {
    // Evaluate in two halves so the live dashboard gets a mid-generation
    // progress publish (~20-30s freshness) instead of one update per gen.
    const results = new Array(pop.length);
    const half = Math.ceil(pop.length / 2);
    for (const [lo, hi] of [[0, half], [half, pop.length]]) {
      if (lo >= hi) continue;
      const slice = pop.slice(lo, hi);
      const chunks = Array.from({ length: WORKERS }, () => []);
      slice.forEach((g, i) => chunks[i % WORKERS].push(g));
      const parts = await Promise.all(chunks.filter(c => c.length).map((genomes) => new Promise((resolve, reject) => {
        const w = new Worker(__filename, { workerData: { genomes, seeds, seconds: SECONDS, weights: PROFILE.w } });
        w.on('message', resolve); w.on('error', reject);
      })));
      parts.forEach((part, wi) => part.forEach((r, j) => { results[lo + wi + j * WORKERS] = r; }));
      if (onProgress) await onProgress(hi, pop.length, results);
    }
    return results;
  }
  (async () => {
    const started = Date.now();
    let seedGenome = DEFAULT_GENOME;
    if (SEED_GENOME_FILE && fs.existsSync(SEED_GENOME_FILE)) {
      try {
        const j = JSON.parse(fs.readFileSync(SEED_GENOME_FILE, 'utf8'));
        // Diverse champion set from last run: each island starts from a
        // DIFFERENT champion, so run N+1 does not collapse to one clone.
        const div = j.diverseChampions || j.migrants;
        if (Array.isArray(div) && div.length) {
          const pick = div[Math.abs(+SHARD || 0) % div.length];
          if (pick.genome) seedGenome = { ...DEFAULT_GENOME, ...pick.genome };
        } else if (j.genome) seedGenome = { ...DEFAULT_GENOME, ...j.genome };
      } catch (e) {}
    }
    // Island starting bias: same seed, different lean per style.
    const biased = { ...seedGenome };
    for (const k in PROFILE.bias) biased[k] = clampP(k, (biased[k] + PROFILE.bias[k]) / 2);
    let pop = [biased, seedGenome, DEFAULT_GENOME];
    // Migration: best genomes from OTHER islands join this population.
    // They must survive this island's fitness emphasis to breed — that
    // cross-style pressure is what pushes islands above each other.
    let migrantCount = 0;
    if (MIGRANTS_FILE && fs.existsSync(MIGRANTS_FILE)) {
      try {
        const j = JSON.parse(fs.readFileSync(MIGRANTS_FILE, 'utf8'));
        for (const m of (j.migrants || j.diverseChampions || [])) {
          if (m.genome && String(m.from) !== String(SHARD) && pop.length < POP) {
            pop.push({ ...DEFAULT_GENOME, ...m.genome }); migrantCount++;
          }
        }
      } catch (e) {}
    }
    if (migrantCount) console.log(`island ${SHARD} (${PROFILE.name}) received ${migrantCount} migrants from other islands`);
    while (pop.length < POP) pop.push(pop.length % 4 === 0 ? randomGenome() : mutate(biased, 0.15 * PROFILE.mut));
    pop = pop.slice(0, POP);
    const history = []; let bestEver = null;
    // Near-live dashboard: publish what this island's best bot sees/does
    // (probe match perception + keys) + generation progress. No-op unless
    // SMASH_LIVE / SMASH_LIVE_DIR is set; never blocks training on failure.
    const live = makePublisher(SHARD);
    const STAGE = process.env.SMASH_LIVE_STAGE || 'stage1';
    let liveBot = null;
    const publishLive = async (gen, status, progress, force) => {
      if (!live.enabled) return;
      try {
        const genome = (bestEver && bestEver.genome) || biased;
        liveBot = probeBot(genome, SEED_BASE + gen * 7919 + 17).bot;
      } catch (e) { /* keep previous snapshot */ }
      await live.publish(liveSnapshot({
        shard: SHARD, style: PROFILE.name, stage: STAGE, gen: gen + 1, gens: GENS,
        pop: POP, best: bestEver, bot: liveBot, progress, status,
      }), force);
    };
    await publishLive(0, 'starting', { candidatesDone: 0, candidatesTotal: POP }, true);
    for (let gen = 0; gen < GENS; gen++) {
      const seeds = Array.from({ length: MATCHES }, (_, i) => SEED_BASE + gen * 1009 + i * 131);
      const results = await evalPop(pop, seeds, async (done, total) => {
        await publishLive(gen, 'evaluating', { candidatesDone: done, candidatesTotal: total });
      });
      // Novelty bonus: a genome far from the rest of the population gets a
      // small selection edge, so one style cannot take over the island.
      const scored = pop.map((g, i) => {
        let minD = 1;
        for (let j = 0; j < pop.length; j++) if (j !== i) minD = Math.min(minD, genomeDistance(g, pop[j]));
        return { genome: g, ...results[i], novelty: +minD.toFixed(4), sel: +(results[i].fitness + PROFILE.diversity * minD).toFixed(3) };
      });
      const ranked = scored.sort((a, b) => b.sel - a.sel);
      const best = [...scored].sort((a, b) => b.fitness - a.fitness)[0];
      if (!bestEver || best.fitness > bestEver.fitness) bestEver = { ...best, gen };
      if (gen === GENS - 1) var finalRanked = ranked;
      history.push({ gen, bestFitness: best.fitness, bestAvg: best.avg });
      console.log(`island ${SHARD} (${PROFILE.name}) gen ${gen + 1}/${GENS} fitness ${best.fitness} kills ${best.avg.kills} hits ${best.avg.hits} win ${best.avg.win} deaths ${best.avg.deaths} wall ${best.avg.wallHits} (${Math.round((Date.now() - started) / 1000)}s)`);
      await publishLive(gen, gen === GENS - 1 ? 'stage-done' : 'running',
        { candidatesDone: POP, candidatesTotal: POP }, gen === GENS - 1);
      if (gen === GENS - 1) break;
      const next = ranked.slice(0, 6).map((r) => r.genome);
      const scale = (0.16 * Math.pow(0.55, gen / GENS) + 0.03) * PROFILE.mut;
      while (next.length < POP) {
        const pick = () => ranked[Math.min(POP - 1, Math.floor(Math.pow(rand(), 2) * POP))].genome;
        const a = pick(), b = pick(), child = {};
        for (const k in PARAMS) child[k] = rand() < 0.5 ? a[k] : b[k];
        for (const f of FLAGS) child[f] = rand() < 0.5 ? a[f] : b[f];
        next.push(mutate(child, scale));
      }
      pop = next;
    }
    // Top-3 elites (greedy-diverse) travel to other islands as migrants.
    const elites = [];
    for (const r of (finalRanked || [])) {
      if (elites.length >= 3) break;
      if (elites.every(e => genomeDistance(e.genome, r.genome) > 0.03)) elites.push(r);
    }
    const out = {
      shard: SHARD, style: PROFILE.name, migrantsReceived: migrantCount,
      seedBase: SEED_BASE, population: POP, generations: GENS,
      candidateGenerations: POP * GENS, matchesPerCandidate: MATCHES, matchSeconds: SECONDS,
      totalMatches: POP * GENS * MATCHES, wallSeconds: Math.round((Date.now() - started) / 1000),
      genome: bestEver.genome, fitness: bestEver.fitness, avg: bestEver.avg, history,
      topGenomes: elites.map(r => ({ genome: r.genome, fitness: r.fitness, avg: r.avg, from: SHARD, style: PROFILE.name })),
    };
    fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
    console.log(`shard ${SHARD} DONE candidate-generations ${out.candidateGenerations} matches ${out.totalMatches} best kills ${bestEver.avg.kills} -> ${OUT}`);
  })().catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { DEFAULT_GENOME, evaluateGenome, fitnessOf, ISLAND_PROFILES, profileForShard, genomeDistance };
