// Near-live spectator data for the dashboard (da, 2026-12-24: "action run
// ho, ek link kholu, har pod kya dekh raha hai / kya kar raha hai dikhe").
//
// Honest mechanics: Actions runners cannot stream per-second. Each shard
// publishes its OWN file live/shard-N.json to the `live-data` branch via
// the GitHub Contents API (sole writer per file = no push conflicts),
// throttled to >=15s between writes; the dashboard polls the raw files
// every 15s with cache-busting. Realistic freshness: ~20-60s, not live
// video. The snapshot is REAL data fed to the bot: a short probe match
// with the island's current best genome, capturing perception targets
// (wall sectors, loot/enemy screen position), hunter mode/reason and the
// exact keys pressed at that tick.
'use strict';
const fs = require('fs');
const path = require('path');
const { runMatch } = require('./simulator.cjs');

const KEYS = ['W', 'A', 'S', 'D', 'Space', 'Shift'];
const round = (v, n = 3) => (v == null || Number.isNaN(+v) ? null : +(+v).toFixed(n));
const marker = (m) => (m ? { x: round(m.x), y: round(m.y), size: round(m.size, 4), score: round(m.score) } : null);

// Run a short probe match with this genome and capture what the bot sees
// and does at a mid-match tick (perception + hunter reason + keys).
function probeBot(genome, seed, seconds = 14, captureAt = 7) {
  let snap = null;
  const opts = { ...genome, fleeHp: Math.round(genome.fleeHp ?? 1) };
  const metrics = runMatch(seed, 'hunter', null, seconds, ({ sim, y, targets, reason }) => {
    if (snap || sim.t < captureAt) return;
    const keys = {};
    KEYS.forEach((k, i) => { keys[k] = !!y[i]; });
    snap = {
      mode: reason || 'wander',
      keys,
      health: sim.player.health,
      weapon: sim.player.weapon,
      speed: round(sim.player.speed, 1),
      wallAhead: round(targets.wallAhead),
      openLeft: round(targets.openLeft),
      openRight: round(targets.openRight),
      wallSectors: Object.fromEntries(Object.entries(targets.wallSectors || {}).map(([k, v]) => [k, round(v)])),
      enemy: marker(targets.enemy),
      loot: marker(targets.loot),
      enemies: (targets.enemyCandidates || []).map(marker).filter(Boolean),
      loots: (targets.lootCandidates || []).map(marker).filter(Boolean),
      probeT: round(sim.t, 1),
    };
  }, opts);
  return { bot: snap, probeMetrics: { kills: metrics.kills, hits: metrics.hits, loot: metrics.loot, deaths: metrics.deaths, wallHits: metrics.wallHits } };
}

function liveSnapshot({ shard, style, stage, gen, gens, pop, best, bot, progress, status }) {
  return {
    shard: +shard, style, stage: stage || 'stage1',
    gen, gens, pop, status: status || 'running',
    updatedAt: new Date().toISOString(),
    runId: process.env.GITHUB_RUN_ID || null,
    runNumber: process.env.GITHUB_RUN_NUMBER ? +process.env.GITHUB_RUN_NUMBER : null,
    best: best ? { fitness: round(best.fitness), avg: best.avg } : null,
    progress: progress || null,
    bot: bot || null,
  };
}

// Publisher: local file (SMASH_LIVE_DIR, for demo/tests) and/or GitHub
// Contents API PUT to live-data branch (SMASH_LIVE=1 + GITHUB_TOKEN +
// GITHUB_REPOSITORY in Actions). Throttled; failures never kill training.
function makePublisher(shard) {
  const dir = process.env.SMASH_LIVE_DIR || null;
  const token = process.env.GITHUB_TOKEN || null;
  const repo = process.env.GITHUB_REPOSITORY || null;
  const enabled = !!(dir || (process.env.SMASH_LIVE && token && repo));
  let lastAt = 0, sha = null, inFlight = false;
  async function publish(snap, force = false) {
    if (!enabled) return false;
    const now = Date.now();
    if (!force && (inFlight || now - lastAt < 15000)) return false;
    lastAt = now; inFlight = true;
    try {
      const body = JSON.stringify(snap);
      if (dir) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `shard-${shard}.json`), body);
      }
      if (process.env.SMASH_LIVE && token && repo) {
        const url = `https://api.github.com/repos/${repo}/contents/live/shard-${shard}.json`;
        const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'smashkart-live' };
        // First write of the run: learn existing sha (file may exist from
        // a previous run on the live-data branch).
        if (!sha) {
          const g = await fetch(`${url}?ref=live-data`, { headers });
          if (g.ok) sha = (await g.json()).sha || null;
        }
        const put = () => fetch(url, {
          method: 'PUT', headers,
          body: JSON.stringify({
            message: `live shard ${shard} gen ${snap.gen}/${snap.gens}`,
            content: Buffer.from(body).toString('base64'),
            branch: 'live-data', ...(sha ? { sha } : {}),
          }),
        });
        let res = await put();
        if (res.status === 409 || res.status === 422) { // stale sha: refetch once
          const g = await fetch(`${url}?ref=live-data`, { headers });
          sha = g.ok ? (await g.json()).sha || null : null;
          res = await put();
        }
        if (res.ok) sha = (await res.json()).content?.sha || sha;
        else console.log(`live publish shard ${shard}: HTTP ${res.status} (training continues)`);
      }
      return true;
    } catch (e) {
      console.log(`live publish shard ${shard} failed: ${e.message} (training continues)`);
      return false;
    } finally { inFlight = false; }
  }
  return { enabled, publish };
}

module.exports = { probeBot, liveSnapshot, makePublisher, KEYS };
