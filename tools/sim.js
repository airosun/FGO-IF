// Runs CPU-vs-CPU battles to smoke-test the engine and get rough balance numbers.
// usage: node tools/sim.js [games]
const { newGame, runCpu, randomTeam } = require('../src/engine');
const { fighters, assists } = require('../src/data');
const ceW = {}, ceG = {};

const N = Number(process.argv[2] || 200);
const wins = {}, games = {}, dealt = {}, stuns = {}, lost = {};
let turns = 0, draws = 0, pveClears = 0, totStuns = 0, totLost = 0, nps = 0, gauge = 0;
const PVE = Math.max(20, Math.floor(N / 10));

for (let g = 0; g < N; g++) {
  const t0 = randomTeam(6), t1 = randomTeam(6, t0.map((t) => t.fid));
  let st = newGame({ mode: 'pvp', names: ['A', 'B'], teams: [t0, t1] });
  st.sides.forEach((s) => { s.isCpu = true; });
  let guard = 0;
  while (st.phase === 'plan' && guard++ < 3000) st = runCpu(st, st.active);
  if (st.phase !== 'over') throw new Error('Game did not finish');
  turns += st.turn;
  for (const x of Object.values(st.stats)) {
    dealt[x.fid] = (dealt[x.fid] || 0) + x.dealt; stuns[x.fid] = (stuns[x.fid] || 0) + x.stuns; lost[x.fid] = (lost[x.fid] || 0) + x.lostTurns;
    totStuns += x.stuns; totLost += x.lostTurns; nps += x.fs;
  }
  if (st.winner === -1) { draws++; continue; }
  for (const [i, t] of [t0, t1].entries()) for (const { aid } of t) if (aid && !assists[aid].servant) { ceG[aid] = (ceG[aid] || 0) + 1; if (st.winner === i) ceW[aid] = (ceW[aid] || 0) + 1; }
  for (const [i, t] of [t0, t1].entries()) for (const { fid } of t) {
    games[fid] = (games[fid] || 0) + 1;
    if (st.winner === i) wins[fid] = (wins[fid] || 0) + 1;
  }
}

for (let g = 0; g < PVE; g++) {
  let st = newGame({ mode: 'pve', names: ['P'], teams: [randomTeam(6)], difficulty: 'normal' });
  st.sides[0].isCpu = true;
  let guard = 0;
  while (st.phase === 'plan' && guard++ < 3000) st = runCpu(st, st.active);
  if (st.phase !== 'over') throw new Error('PvE did not finish');
  if (st.winner === 0) pveClears++;
}

console.log(`${N} PvP games, avg ${(turns / N).toFixed(1)} turns (${(turns / N / 2).toFixed(1)} per player), ${draws} draws`);
console.log(`per game: ${(nps / N).toFixed(1)} NPs, ${(totStuns / N).toFixed(1)} stuns/charms landed, ${(totLost / N).toFixed(1)} servant-turns lost to stun/charm/break`);
console.log(`PvE (CPU player, normal): cleared ${pveClears}/${PVE}`);
const rows = Object.keys(fighters).map((f) => [fighters[f].name, ((wins[f] || 0) / (games[f] || 1)) * 100, games[f] || 0, (dealt[f] || 0) / (games[f] || 1), (stuns[f] || 0) / (games[f] || 1)]).sort((a, b) => b[1] - a[1]);
console.log('servant                          win%  games  dmg/game  stuns/game');
for (const [n, w, gm, d, s] of rows) console.log(`${n.padEnd(32)} ${w.toFixed(0).padStart(3)}%  ${String(gm).padStart(5)}  ${d.toFixed(0).padStart(8)}  ${s.toFixed(2).padStart(6)}`);
console.log('\nCE                               win%  games');
for (const [n, w, gm] of Object.keys(ceG).map((a) => [assists[a].name, (ceW[a] || 0) / ceG[a] * 100, ceG[a]]).sort((a, b) => b[1] - a[1])) console.log(`${n.padEnd(32)} ${w.toFixed(0).padStart(3)}%  ${String(gm).padStart(5)}`);
