// Genome identity + private-lobby evolution helpers (v0.8.6).
// Shared verbatim between extension (content + side panel) and the local
// selector (sim/select-generation.cjs). A "genome" is the hunter parameter
// set evolved in the simulator; in a private lobby each bot/tab runs one
// genome, exports its match result, and the selector breeds the next
// generation from the winners. Private room / friends / bots only.
(function (root) {
  'use strict';
  // Same ranges as sim/evolve.cjs PARAMS/FLAGS.
  const PARAMS = {
    leadK: [0.05, 2.2], steerLead: [0, 0.35], fireWindow: [0.02, 0.14],
    fireWindowClose: [0, 0.18], fireYMin: [0.05, 0.5], fireYMax: [0.6, 0.98],
    wallThreshold: [0.45, 0.92], fleeHp: [0, 2], avoidDist: [0.35, 0.7],
    wHunt: [0.5, 5], wLoot: [0, 3], wFlee: [-2, 2], wAvoid: [0, 3],
    wDanger: [0, 3], finishBias: [0, 4], wallSoft: [0.45, 0.85],
    wallReverse: [0.7, 1.0], steerDeadband: [0.005, 0.06],
    huntFarPenalty: [0, 4], maxFireVx: [0.25, 2.5],
  };
  const FLAGS = ['driftHunt', 'brakeClose', 'fireSettled', 'lastChargeClose', 'strafeFlee'];
  // v0.8.3 baked genome = hunter.js defaults; the lobby gen-0 ancestor.
  const DEFAULT_GENOME = {
    leadK: 0.05, steerLead: 0.022, fireWindow: 0.0344, fireWindowClose: 0.0233,
    fireYMin: 0.2377, fireYMax: 0.6943, wallThreshold: 0.8153,
    driftHunt: true, brakeClose: false, fireSettled: true, lastChargeClose: false,
    strafeFlee: false, fleeHp: 0.1913, avoidDist: 0.6308,
    wHunt: 4.502, wLoot: 1.6057, wFlee: -0.2016, wAvoid: 0.7832,
    wDanger: 0.1712, finishBias: 0.2287, wallSoft: 0.7885, wallReverse: 1,
    steerDeadband: 0.0216, huntFarPenalty: 0.5649, maxFireVx: 2.1393,
  };
  const clampP = (k, v) => Math.max(PARAMS[k][0], Math.min(PARAMS[k][1], v));

  // Keep only known keys, clamp numbers into evolved ranges, coerce flags.
  // Unknown/missing keys fall back to the baked default, so a partial or
  // hand-edited genome file can never break the hunter.
  function sanitizeGenome(g) {
    const out = { ...DEFAULT_GENOME };
    if (!g || typeof g !== 'object') return out;
    for (const k in PARAMS) {
      const v = Number(g[k]);
      if (Number.isFinite(v)) out[k] = +clampP(k, v).toFixed(4);
    }
    for (const f of FLAGS) if (typeof g[f] === 'boolean') out[f] = g[f];
    return out;
  }

  // Accept: our genome file, {genome:{...}} (sim/evolved*.json), or a raw
  // genome object. Returns {botId, generation, genome} or throws.
  function parseGenomeFile(data) {
    if (!data || typeof data !== 'object') throw new Error('not a genome file');
    const raw = data.genome && typeof data.genome === 'object' ? data.genome : data;
    const known = Object.keys(PARAMS).filter((k) => k in raw).length;
    if (known < 3) throw new Error('no hunter genome inside (need a bot-*.json from the selector)');
    return {
      botId: data.botId != null ? String(data.botId) : null,
      generation: Number.isFinite(+data.generation) ? +data.generation : null,
      genome: sanitizeGenome(raw),
    };
  }

  function makeGenomeFile(botId, generation, genome, parents) {
    return {
      format: 'smashkart-genome', version: 1,
      botId: String(botId), generation: generation | 0,
      parents: parents || [], exportedAt: new Date().toISOString(),
      genome: sanitizeGenome(genome),
    };
  }

  // Deterministic RNG so a generation can be reproduced from its seed.
  function rng(seed) {
    let a = (seed >>> 0) || 1;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function mutateGenome(g, rand, scale) {
    const out = sanitizeGenome(g);
    const s = scale == null ? 0.12 : scale;
    for (const k in PARAMS) {
      if (rand() < 0.75) {
        const span = PARAMS[k][1] - PARAMS[k][0];
        out[k] = +clampP(k, out[k] + (rand() * 2 - 1) * span * s).toFixed(4);
      }
    }
    for (const f of FLAGS) if (rand() < 0.08) out[f] = !out[f];
    return out;
  }

  function crossover(a, b, rand) {
    const out = {};
    for (const k in PARAMS) out[k] = rand() < 0.5 ? a[k] : b[k];
    for (const f of FLAGS) out[f] = rand() < 0.5 ? a[f] : b[f];
    return sanitizeGenome(out);
  }

  // Private-lobby fitness: kills dominant, survival + loot shaping,
  // movement quality penalised (wall events, anti-rotate fires, deaths).
  // Mirrors sim/evolve.cjs fitnessOf so lobby and sim selection agree.
  function fitnessOfResult(m) {
    m = m || {};
    const mins = Math.max((m.durationSec || 180) / 60, 0.25);
    const per = (v) => (Number(v) || 0) / mins; // normalise by match length
    return +(per(m.kills) * 10 + per(m.loot) * 0.15
      + Math.min(m.survivalSec || m.durationSec || 0, 180) / 180 * 2
      - per(m.deaths) * 1.5 - per(m.wallEvents) * 0.12
      - per(m.rotations) * 0.2).toFixed(3);
  }

  // results: [{botId, generation, genome, metrics}] -> ranked + next gen.
  // Elites pass unchanged, the rest are crossover/mutations of the top half.
  function selectGeneration(results, opts) {
    opts = opts || {};
    const pop = opts.pop || results.length;
    const keep = Math.max(1, Math.min(opts.keep || 2, results.length));
    const rand = rng(opts.seed || 20261224);
    const ranked = results
      .map((r) => ({ ...r, fitness: fitnessOfResult(r.metrics) }))
      .sort((a, b) => b.fitness - a.fitness);
    const generation = Math.max(...ranked.map((r) => r.generation || 0)) + 1;
    const parents = ranked.slice(0, Math.max(2, Math.ceil(ranked.length / 2)));
    const next = [];
    for (let i = 0; i < pop; i++) {
      let genome, from;
      if (i < keep) { genome = sanitizeGenome(ranked[i].genome); from = [ranked[i].botId]; }
      else {
        const p1 = parents[Math.floor(rand() * parents.length)];
        const p2 = parents[Math.floor(rand() * parents.length)];
        genome = mutateGenome(crossover(p1.genome, p2.genome, rand), rand, i % 4 === 3 ? 0.25 : 0.12);
        from = [p1.botId, p2.botId];
      }
      next.push(makeGenomeFile('bot-' + (i + 1), generation, genome, from));
    }
    return { ranked, generation, next };
  }

  // Gen-0 population: default ancestor + mutations, ready to import.
  function initialPopulation(pop, seed) {
    const rand = rng(seed || 20261224);
    const out = [makeGenomeFile('bot-1', 0, DEFAULT_GENOME, ['v0.8.3-baked'])];
    for (let i = 1; i < pop; i++) {
      out.push(makeGenomeFile('bot-' + (i + 1), 0,
        mutateGenome(DEFAULT_GENOME, rand, i % 3 === 2 ? 0.25 : 0.12), ['v0.8.3-baked']));
    }
    return out;
  }

  const api = { PARAMS, FLAGS, DEFAULT_GENOME, sanitizeGenome, parseGenomeFile,
    makeGenomeFile, mutateGenome, crossover, fitnessOfResult, selectGeneration,
    initialPopulation, rng };
  root.SmashGenome = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
