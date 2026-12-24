// Driving curriculum (v0.8.5): target-reaching episodes in the sim arena.
// Spawn at a random free spot, target point 28-65 units away with
// obstacles between, drive there. Reward = reach fast via shortest path;
// penalties = wall hits, spinning, wandering. Evolves navigator params
// over thousands of episodes; baseline = v0.8.4 hunter steering
// (steerToward + wall/wallsoft overrides). Same anti-spin cap as shipped.
// Run: node sim/navtrain.cjs [pop] [gens] [epsPerCand]
'use strict';
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { Sim, rng } = require('./simulator.cjs');
const { analyzeFrame } = require('../src/perception.js');
const { steerToward } = require('../src/hunter.js');
const { createNavigator, DEFAULT_PARAMS, PARAM_KEYS } = require('../src/navigator.js');

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function runEpisode(seed, params) {
  const sim = new Sim(seed);
  const rand = rng(seed * 31 + 7);
  for (const e of sim.enemies) { e.respawn = 1e9; e.weapon = 0; }
  for (const b of sim.loot) b.respawn = 1e9;
  const start = sim.freeSpot(6, 6, 98, 64);
  let target = null, startDist = 0;
  for (let i = 0; i < 60; i++) {
    const t = sim.freeSpot(6, 6, 98, 64);
    const d = Math.hypot(t.x - start.x, t.y - start.y);
    if (d >= 28 && d <= 65) { target = t; startDist = d; break; }
    if (!target || d > startDist) { target = t; startDist = d; }
  }
  Object.assign(sim.player, { x: start.x, y: start.y, angle: rand() * Math.PI * 2, speed: 0, weapon: 0, health: 3, respawn: 0 });
  const nav = params ? createNavigator(params) : null;
  let prevPx = null, pathLen = 0, spin = 0, prevAngle = sim.player.angle;
  let steerDir = 0, steerSince = 0, straightUntil = 0, reverseTime = 0;
  const maxSteps = 140; // 14s
  let steps = 0, success = false;
  for (steps = 0; steps < maxSteps; steps++) {
    const p = sim.player;
    const dist = Math.hypot(target.x - p.x, target.y - p.y);
    if (dist < 2.6) { success = true; break; }
    const px = sim.render();
    const targets = analyzeFrame(px, 96, 54, prevPx);
    prevPx = px;
    // Target bearing -> screen x, as perception would report a visible
    // target (behind = pinned to the nearer edge).
    const dx = target.x - p.x, dy = target.y - p.y;
    const fy = dx * Math.cos(p.angle) + dy * Math.sin(p.angle);
    const fx = dx * Math.sin(p.angle) - dy * Math.cos(p.angle);
    const tx = clamp(0.5 + 0.5 * Math.atan2(fx, Math.max(fy, -2)) / 0.95, 0.02, 0.98);
    let steer, drift = false, reverse = false;
    if (nav) {
      const d = nav.steer(tx, targets, { frameCount: steps, urgency: 0.65, allowDrift: true });
      steer = d.steer; drift = d.drift; reverse = d.brake;
    } else {
      // v0.8.4 hunter steering baseline, verbatim thresholds.
      if (targets.wallAhead > 0.8153) {
        steer = steerToward(targets.openLeft > targets.openRight ? 0.1 : 0.9, steps, 0.0216);
        drift = true;
      } else if (targets.wallAhead > 0.7885) {
        steer = steerToward(targets.openLeft > targets.openRight ? 0.22 : 0.78, steps, 0.0216);
      } else steer = steerToward(tx, steps, 0.0216);
    }
    // Shipped anti-spin cap, both policies.
    const t = steps * 0.1;
    if (t < straightUntil) { steer = 0; drift = false; }
    else if (steer !== 0) {
      if (steer !== steerDir) { steerDir = steer; steerSince = t; }
      else if (t - steerSince > 0.9) { straightUntil = t + 0.45; steerDir = 0; steer = 0; drift = false; }
    } else steerDir = 0;
    if (reverse) reverseTime += 0.1;
    const ox = p.x, oy = p.y;
    sim.step({ steer, drift, reverse, fire: false }, 0.1);
    pathLen += Math.hypot(p.x - ox, p.y - oy);
    let da = p.angle - prevAngle;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    spin += Math.abs(da); prevAngle = p.angle;
  }
  const time = steps * 0.1;
  const finalDist = Math.hypot(target.x - sim.player.x, target.y - sim.player.y);
  const efficiency = success ? clamp(startDist / Math.max(pathLen, 1), 0, 1) : 0;
  const progress = clamp(1 - finalDist / startDist, -0.5, 1);
  const wallHits = sim.metrics.wallHits;
  const fitness = (success ? 3 + efficiency * 2.2 - time * 0.07 : progress * 1.6 - time * 0.02)
    - wallHits * 0.14 - Math.max(0, spin - 4) * 0.08 - reverseTime * 0.4;
  return { success: success ? 1 : 0, time, pathLen, startDist, efficiency, wallHits, spin, fitness };
}

function evalParams(params, seeds) {
  const tot = { success: 0, time: 0, efficiency: 0, wallHits: 0, spin: 0, fitness: 0, pathRatio: 0 };
  for (const seed of seeds) {
    const r = runEpisode(seed, params);
    tot.success += r.success; tot.time += r.time; tot.wallHits += r.wallHits;
    tot.spin += r.spin; tot.fitness += r.fitness;
    tot.efficiency += r.efficiency;
    tot.pathRatio += r.pathLen / r.startDist;
  }
  const n = seeds.length, avg = {};
  for (const k in tot) avg[k] = +(tot[k] / n).toFixed(4);
  avg.n = n;
  return avg;
}

if (!isMainThread) {
  parentPort.postMessage(workerData.jobs.map((j) => evalParams(j.params, j.seeds)));
} else {
  const POP = +(process.argv[2] || 20), GENS = +(process.argv[3] || 18), EPS = +(process.argv[4] || 40);
  const rand = rng(20261224);
  const gauss = () => (rand() + rand() + rand() - 1.5) / 1.5;
  const RANGES = { navGain: [0.6, 5], navWall: [0.2, 4], navNear: [0.2, 2.5], navFar: [0, 2],
    navGap: [0, 2.5], navHyst: [0, 1], navJitter: [0, 1.2], navResp: [0.15, 1],
    navDead: [0, 0.14], navDriftErr: [0.25, 0.95], navDriftWall: [0.3, 1],
    navBrakeWall: [0.7, 1.01], navBrakeErr: [0.4, 1] };
  const mutate = (base, scale) => {
    const p = { ...base };
    for (const k of PARAM_KEYS) {
      if (rand() < 0.75) p[k] = clamp(p[k] * (1 + gauss() * scale) + gauss() * 0.02, RANGES[k][0], RANGES[k][1]);
    }
    return p;
  };
  async function evalPop(pop, seeds) {
    const jobs = pop.map((params) => ({ params, seeds }));
    const chunks = Array.from({ length: 6 }, () => []);
    jobs.forEach((j, i) => chunks[i % 6].push(j));
    const parts = await Promise.all(chunks.filter((c) => c.length).map((c) => new Promise((res, rej) => {
      const w = new Worker(__filename, { workerData: { jobs: c } });
      w.on('message', res); w.on('error', rej);
    })));
    const out = new Array(pop.length);
    parts.forEach((part, ci) => part.forEach((r, j) => { out[ci + j * 6] = r; }));
    return out;
  }
  (async () => {
    const t0 = Date.now();
    let pop = [{ ...DEFAULT_PARAMS }];
    while (pop.length < POP) pop.push(mutate(DEFAULT_PARAMS, 0.45));
    let best = null;
    for (let gen = 0; gen < GENS; gen++) {
      const seeds = Array.from({ length: EPS }, (_, i) => 5000000 + gen * 100000 + i * 131);
      const results = await evalPop(pop, seeds);
      const ranked = pop.map((params, i) => ({ params, ...results[i] }))
        .sort((a, b) => b.fitness - a.fitness);
      best = ranked[0];
      console.log(`gen ${gen} best fitness ${best.fitness} success ${best.success} eff ${best.efficiency} time ${best.time} wall ${best.wallHits} (${Math.round((Date.now() - t0) / 1000)}s)`);
      const elites = ranked.slice(0, 4).map((r) => r.params);
      pop = [...elites];
      while (pop.length < POP) {
        const a = elites[Math.floor(rand() * elites.length)];
        const b = elites[Math.floor(rand() * elites.length)];
        const child = {};
        for (const k of PARAM_KEYS) child[k] = rand() < 0.5 ? a[k] : b[k];
        pop.push(mutate(child, gen < GENS / 2 ? 0.3 : 0.16));
      }
    }
    // Fresh-seed final: baseline vs hand defaults vs evolved, 400 episodes.
    const fresh = Array.from({ length: 400 }, (_, i) => 9000000 + i * 173);
    const [baseline, defaults, evolved] = await evalPop([null, { ...DEFAULT_PARAMS }, best.params], fresh);
    const report = { pop: POP, gens: GENS, epsPerCand: EPS,
      candidateEpisodes: POP * GENS * EPS, wallSec: Math.round((Date.now() - t0) / 1000),
      evolvedParams: best.params, fresh400: { baseline, defaults, evolved } };
    fs.writeFileSync(path.join(__dirname, 'nav-evolved.json'), JSON.stringify(report, null, 2));
    console.log('FRESH400 baseline', JSON.stringify(baseline));
    console.log('FRESH400 defaults', JSON.stringify(defaults));
    console.log('FRESH400 evolved ', JSON.stringify(evolved));
    console.log('params', JSON.stringify(best.params));
  })().catch((e) => { console.error(e); process.exit(1); });
}
