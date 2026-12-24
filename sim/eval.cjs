const { runMatch } = require('./simulator.cjs');
function evaluate(kind, brain, seeds, seconds=90) {
  const tot={kills:0,deaths:0,loot:0,wallHits:0,shots:0,hits:0,enemyBestKills:0,win:0,top2:0,rank:0,survival:0,spinEvents:0};
  for (const seed of seeds) { const m=runMatch(seed,kind,brain,seconds); for(const k in tot) tot[k]+=m[k]; }
  const avg={}; for(const k in tot) avg[k]=+(tot[k]/seeds.length).toFixed(2);
  avg.winRate=avg.win; avg.top2Rate=avg.top2; delete avg.win; delete avg.top2;
  avg.score=+(avg.kills*3 - avg.deaths*1.2 + avg.loot*0.5 + avg.hits*0.4 - avg.wallHits*0.04).toFixed(2);
  return avg;
}
if (require.main===module) {
  const seeds=Array.from({length:8},(_,s)=>1000+s*17);
  for (const kind of ['random','hunter']) console.log(kind, evaluate(kind,null,seeds));
}
module.exports={evaluate};
