// Every servant uses its skill, then its NP (with 300% Overcharge), with its Bond CE on — no crashes, effects happen.
const assert = require('assert');
const { newGame, lock } = require('../src/engine');
const { fighters } = require('../src/data');
const ids = Object.keys(fighters);
let n = 0;
for (const fid of ids) {
  const foes = ids.filter((x) => x !== fid).sort(() => Math.random() - 0.5).slice(0, 6);
  const mine = [fid, ...ids.filter((x) => x !== fid && !foes.includes(x)).slice(0, 2)];
  let st = newGame({ mode: 'pvp', names: ['A', 'B'], teams: [mine.map((f) => ({ fid: f, aid: fighters[f].bond })), foes.map((f) => ({ fid: f, aid: fighters[f].bond }))], placements: [[1, 2, 3], [1, 2, 3]] });
  if (st.active !== 0) st = lock(st, 1, { ops: [], actions: {} }).state;
  const uid = Object.values(st.sides[0].units).find((u) => u.fid === fid).uid;
  st.sides[0].units[uid].cd = 0;
  let r = lock(st, 0, { ops: [], actions: { [uid]: { type: 'skill' } } });
  assert(r.state, `${fid} skill: ${r.error}`);
  st = lock(r.state, 1, { ops: [], actions: {} }).state;
  if (st.phase === 'over') continue;
  const u = st.sides[0].units[uid];
  if (u.ko || st.sides[0].slots.indexOf(uid) < 0) continue;
  st.sides[0].meter = 300; u.fsCd = 0; u.statuses = {};
  r = lock(st, 0, { ops: [], actions: { [uid]: { type: 'final', choice: '300%' } } });
  assert(r.state, `${fid} NP: ${r.error}`);
  assert(r.state.timeline.some((s) => s.kind === 'final'), `${fid} NP did not fire`);
  n++;
}
console.log(`kits ok (${n}/${ids.length} fired skill + NP)`);

// chain partner uses the leader's card type with its own stat for that card
{
  const st0 = newGame({ mode: 'pvp', names: ['A', 'B'], teams: [[{ fid: 'heracles' }, { fid: 'jack-the-ripper' }, { fid: 'medea' }], [{ fid: 'jeanne-darc' }, { fid: 'gawain' }, { fid: 'bb' }]], placements: [[2, 0, 4], [2, 0, 4]] });
  const st = st0; st.active = 0; // force our turn
  const U = (f) => Object.values(st.sides[0].units).find((u) => u.fid === f);
  const r = lock(st, 0, { ops: [{ type: 'join', uid: U('jack-the-ripper').uid, base: U('heracles').uid }], actions: {} });
  assert(r.state, r.error);
  const chainStep = r.state.timeline.find((s) => s.kind === 'combo');
  assert(chainStep && chainStep.logs.some((l) => l.includes('as a Berserker')), 'chain uses leader class');
  console.log('chain ok');
}
