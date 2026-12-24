// Parameter sweep for hunter tuning: node sim/sweep.cjs '{"leadK":1.5}'
// Evaluates hunter-only on tuning seeds (never the held-out set).
'use strict';
const { runMatch } = require('./simulator.cjs');
const opts = JSON.parse(process.argv[2] || '{}');
const n = +(process.argv[3] || 24);
const seeds = Array.from({ length: n }, (_, i) => 2000 + i * 17);
const tot = { kills: 0, deaths: 0, loot: 0, wallHits: 0, shots: 0, hits: 0 };
for (const seed of seeds) {
  const m = runMatch(seed, 'hunter', null, 90, null, opts);
  for (const k in tot) tot[k] += m[k];
}
const avg = {};
for (const k in tot) avg[k] = +(tot[k] / n).toFixed(2);
avg.acc = avg.shots ? +(avg.hits / avg.shots).toFixed(2) : 0;
avg.score = +(avg.kills * 5 - avg.deaths * 1.2 + avg.loot * 0.4 + avg.hits * 0.5 - avg.wallHits * 0.03).toFixed(2);
console.log(JSON.stringify(opts), JSON.stringify(avg));
