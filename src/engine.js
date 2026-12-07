// FGO-IF battle engine — server-authoritative.
// A turn: the active player locks in a plan (moves/swap + one action per servant). Resolution then plays
// as an ordered timeline of steps: all movement first, then each lane 1 → 5 acts (attack, skill or Noble Phantasm).
const { fighters, assists, HP_SCALE, TEAM_COST, AFFINITY, CLASS_BASE } = require('./data');
const { pattern, OFF, DIR } = require('../public/patterns');

const COLS = 5;
const POW = { attack: 100, partner: 90 };
// Shared NP gauge (%). Gains: each hit of an attack (Arts hits more), being attacked, KOs and breaks.
const METER = { hit: 3, artsChain: 3, hurt: 3, ko: 5, brk: 8, max: 300, fs: 100, secondStart: 25 };
const FS_COOLDOWN = 2; // can't fire an NP on back-to-back turns
const PVE_GAUGE = 4;
const TURN_LIMIT = 200; // total turns (both sides) before a battle is called a draw
// Crit chance comes from each servant's Crit stat (FGO star generation and star absorption); Quick hits add a little more.
const CRIT = { mult: 1.5 };
// Card types have no bonus on their own (card buffs like Arts up still apply). A chain where every servant
// attacks with the same card type gets that card's bonus on its chain attacks:
// Buster chain ×1.2 damage, Arts chain +3% NP gauge per hit (on top of +3%), Quick chain +20% crit chance.
const CARD_CHAIN = { busterMult: 1.2, quickCrit: 0.2 };

const rnd = () => Math.random();
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const clone = (o) => JSON.parse(JSON.stringify(o));
const shuffle = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pct = (n) => Math.round(n * 100);

// ---------- setup ----------
function makeUnit(st, fid, aid, side, scale = 1) {
  const f = fighters[fid];
  const a = assists[aid] && (!assists[aid].servant || assists[aid].servant === fid) ? assists[aid] : null;
  const maxHp = Math.round(f.hp * HP_SCALE * scale);
  const u = {
    uid: 'u' + (++st.uidSeq), fid, form: null, skin: null, scale, aid: a ? aid : null, fx: a ? a.effect : null, side,
    maxHp, hp: maxHp,
    base: { atk: f.atk * scale, def: f.def * scale },
    cd: Math.max(0, f.skill.startCd - (a && a.effect === 'preemption' ? 1 : 0)), fsCd: 0, gauge: 0,
    statuses: {}, mods: [], breakCount: f.break, ko: false,
    guards: [], next: {}, timed: {}, cursePct: 0,
    npMode: fid === 'emiya' ? 'Buster' : null,
    guts: [], evadeCharges: 0, stacks: 0, takenAcc: 0, takenPrev: 0, cls: null, bondUsed: false,
  };
  if (u.fx === 'cu-chulainn') u.guts.push({ hp: 1, label: 'Battle Continuation' });
  if (u.fx === 'heracles') u.guts.push({ hp: 0.5, label: 'God Hand', godHand: true });
  if (u.fx === 'hassan-of-the-hundred-personas') u.guts.push({ hp: 1, label: 'Delusional Illusion', evade: true });
  if (u.fx === 'jack-the-ripper' || u.fx === 'parted-sea') u.evadeCharges = 1;
  if (u.fx === 'volumen-hydrargyrum') u.shieldHits = 2;
  if (u.fx === 'vessel-of-the-saint') u.timed.noDebuff = 4;
  return u;
}

function makeSide(st, name, team, side, opts = {}) {
  const units = {}, order = [];
  for (const t of team) {
    const u = makeUnit(st, t.fid, t.aid, side, opts.scale || 1);
    units[u.uid] = u; order.push(u.uid);
  }
  const slots = [null, null, null, null, null];
  const place = opts.placement || [0, 2, 4];
  order.slice(0, 3).forEach((uid, i) => { slots[place[i]] = uid; });
  return { name, slots, bench: order.slice(3), units, meter: 0, swapCd: 0, turnNo: 0, waveStart: 0, isCpu: !!opts.isCpu, stacks: {}, actions: {} };
}

function validateTeam(team) {
  if (!Array.isArray(team) || team.length !== 6) return 'A team needs exactly 6 servants.';
  if (team.some((t) => !t.aid)) return 'Every servant needs a CE.';
  const seen = new Set(), seenCE = new Set();
  const cost = team.reduce((n, t) => n + ((fighters[t.fid] || {}).cost || 0) + ((assists[t.aid] || {}).fgoCost || 0), 0);
  if (cost > TEAM_COST) return `Team cost ${cost} is over the limit of ${TEAM_COST}.`;
  for (const t of team) {
    if (!fighters[t.fid]) return 'Unknown servant.';
    if (seen.has(t.fid)) return 'Each servant can only be picked once.';
    seen.add(t.fid);
    if (t.aid) {
      if (!assists[t.aid]) return 'Unknown CE.';
      if (assists[t.aid].servant && assists[t.aid].servant !== t.fid) return `${assists[t.aid].name} only works on ${assists[t.aid].servantName}.`;
      if (seenCE.has(t.aid)) return 'Each CE can only be used once per team.';
      seenCE.add(t.aid);
    }
  }
  return null;
}

// n random servants, each with a CE, that fit under the team cost (servants + CEs)
function randomTeam(n, excludeF = []) {
  const regular = shuffle(Object.keys(assists).filter((id) => !assists[id].servant));
  const ceFloor = (k) => regular.map((id) => assists[id].fgoCost).sort((a, b) => a - b).slice(0, k).reduce((x, y) => x + y, 0); // cheapest k CEs
  const fids = [];
  let cost = 0;
  for (const f of shuffle(Object.keys(fighters).filter((x) => !excludeF.includes(x)))) {
    if (fids.length >= n) break;
    const left = n - fids.length - 1; // leave room for the cheapest servants in the remaining slots, and a CE for everyone
    if (cost + fighters[f].cost + left * 3 + ceFloor(n) <= TEAM_COST) { fids.push(f); cost += fighters[f].cost; }
  }
  const used = new Set();
  // cheapest k unused regular CEs, not counting `skip`
  const floorLeft = (k, skip) => regular.filter((id) => !used.has(id) && id !== skip).map((id) => assists[id].fgoCost).sort((x, y) => x - y).slice(0, k).reduce((x, y) => x + y, 0);
  return fids.map((fid, i) => {
    const later = fids.length - i - 1;
    const fits = (id) => cost + assists[id].fgoCost + floorLeft(later, id) <= TEAM_COST;
    const options = [fighters[fid].bond, ...regular.filter((id) => !used.has(id))].filter(fits);
    const aid = rnd() < 0.35 && options.includes(fighters[fid].bond) ? fighters[fid].bond
      : options.find((id) => !assists[id].bond) || options.reduce((x, y) => (assists[y].fgoCost < assists[x].fgoCost ? y : x), options[0]);
    used.add(aid); cost += assists[aid].fgoCost;
    return { fid, aid };
  });
}

function newGame({ mode, names, teams, placements, difficulty }) {
  const st = {
    mode, turn: 1, active: 0, phase: 'plan', winner: null, uidSeq: 0, koCount: 0,
    sides: [], log: [], timeline: [], cur: null, stats: {}, wave: 0, waves: mode === 'pve' ? 3 : 0, difficulty: difficulty || 'normal',
  };
  CUR = st;
  st.sides.push(makeSide(st, names[0], teams[0], 0, { placement: placements && placements[0] }));
  if (mode === 'pve') {
    st.sides.push(makeSide(st, 'Wave 1', [], 1, { isCpu: true }));
    spawnWave(st);
    kaleidoscope(st, 0);
    st.newWave = false;
    st.active = 0;
  } else {
    st.sides.push(makeSide(st, names[1], teams[1], 1, { placement: placements && placements[1] }));
    st.active = rnd() < 0.5 ? 0 : 1;
    const second = st.sides[1 - st.active];
    second.meter = METER.secondStart;
    step(st, 'info', null, 'Battle start');
    log(st, `${st.sides[st.active].name} goes first. ${second.name} starts with ${METER.secondStart}% NP gauge.`);
    endStep(st);
    kaleidoscope(st, 0); kaleidoscope(st, 1);
  }
  startTurn(st);
  if (st.cur) endStep(st);
  CUR = null; delete st.spPending;
  return st;
}

// Kaleidoscope: +30% NP gauge at the start of the battle for each one on the team
function kaleidoscope(st, side) {
  const ks = Object.values(st.sides[side].units).filter((u) => u.fx === 'kaleidoscope');
  if (!ks.length) return;
  step(st, 'assist', ks[0], SN(ks[0]));
  addMeter(st, side, 30 * ks.length);
  log(st, `${SN(ks[0])}: ${st.sides[side].name} starts with +${30 * ks.length}% NP gauge.`);
  endStep(st);
}

function spawnWave(st) {
  st.wave++;
  const scales = { easy: [0.75, 0.85, 0.95], normal: [0.8, 0.9, 1.0], hard: [0.95, 1.05, 1.15] }[st.difficulty] || [0.8, 0.9, 1.0];
  const scale = scales[st.wave - 1];
  const exclude = Object.values(st.sides[0].units).map((u) => u.fid);
  const team = randomTeam(3, exclude);
  st.sides[1] = makeSide(st, `Wave ${st.wave}`, team, 1, { isCpu: true, scale, placement: shuffle([0, 1, 2, 3, 4]).slice(0, 3) });
  st.sides[0].waveStart = st.sides[0].turnNo;
  st.newWave = true;
  for (const u of Object.values(st.sides[0].units)) { // once-per-wave effects reset
    if (u.fx === 'jack-the-ripper' || u.fx === 'parted-sea') u.evadeCharges = 1;
    u.nyUsed = false; u.meridianUsed = false;
  }
  step(st, 'wave', null, `Wave ${st.wave}`);
  log(st, `— Wave ${st.wave} of ${st.waves}: ${team.map((t) => fighters[t.fid].name).join(', ')} —`);
  endStep(st);
}

// ---------- timeline ----------
function snapshot(st) {
  return {
    turn: st.turn, active: st.active, wave: st.wave, waves: st.waves,
    sides: st.sides.map((s) => ({
      name: s.name, boss: null, slots: s.slots.slice(), bench: s.bench.slice(), stacks: clone(s.stacks || {}), meter: s.meter, swapCd: s.swapCd, actions: clone(s.actions || {}),
      units: Object.fromEntries(Object.values(s.units).map((u) => [u.uid, {
        uid: u.uid, fid: u.fid, form: null, skin: null, aid: u.aid, revealed: !!u.revealed, side: u.side, hp: u.hp, maxHp: u.maxHp, ko: u.ko, statuses: { ...u.statuses },
        breakCount: u.breakCount, cd: u.cd, fsCd: u.fsCd, gauge: u.gauge, timed: clone(u.timed), guards: u.guards.slice(), npMode: u.npMode,
        buffs: buffList(u), next: { ...u.next }, cls: u.cls,
      }])),
    })),
  };
}
// short labels of what a unit has on it, for the card
function buffList(u) {
  const out = [];
  const add = (s) => { if (!out.includes(s)) out.push(s); };
  for (const m of u.mods) {
    const up = m.mult > 1;
    const lbl = { atk: 'ATK', def: 'DEF', buster: 'Buster', arts: 'Arts', quick: 'Quick', taken: 'Cut' }[m.stat] || m.stat;
    if (m.stat === 'taken') add(m.mult < 1 ? 'Cut' : 'Vuln');
    else add(`${lbl}${up ? '↑' : '↓'}`);
  }
  if (u.guards.includes('invincible')) add('Invincible');
  if (u.guards.includes('evadeAll') || u.guards.includes('evade') || u.evadeCharges > 0) add('Evade');
  if (u.guts.length) add('Guts');
  if (u.next.mult || u.next.critChance) add('Charged');
  if (u.timed.noDebuff) add('Debuff Immune');
  if (u.timed.ccImmune) add('Unshakable');
  return out;
}
// kind: move | attack | skill | final | combo | effect | assist | turn | wave | info
function step(st, kind, actor, label, extra = {}) {
  const pend = st.spPending; st.spPending = [];
  if (st.cur) endStep(st);
  st.spPending = pend;
  st.cur = { kind, actor: actor ? actor.uid : null, side: actor ? actor.side : null, label: label || '', events: [], logs: [], ...extra };
}
function flushSpirits(st) {
  const p = st.spPending; if (!p || !p.length) return;
  st.spPending = [];
  for (const u of p) spiritEv(st, u);
}
function endStep(st) {
  if (st.cur) flushSpirits(st);
  const c = st.cur; if (!c) return;
  st.cur = null;
  if (!c.events.length && !c.logs.length && !['move', 'turn', 'final'].includes(c.kind)) return;
  c.snap = snapshot(st);
  st.timeline.push(c);
}
function log(st, msg) {
  st.log.push(msg); if (st.log.length > 300) st.log.shift();
  if (!st.cur) step(st, 'info', null, '');
  st.cur.logs.push(msg);
  flushSpirits(st);
}
function ev(st, e) {
  if (!st.cur) step(st, 'info', null, '');
  st.cur.events.push(e);
}

// ---------- helpers ----------
const F = (u) => fighters[u.fid];
const hasAssist = (u, id) => u.fx === id && !u.ko;
let CUR = null;
// name of a unit's Bond CE effect, and queue its activation splash
function SN(u) {
  if (!u || !u.aid) return 'Bond CE';
  if (CUR) (CUR.spPending = CUR.spPending || []).push(u);
  return assists[u.aid].skillName;
}
function spiritEv(st, u) {
  if (!st.cur) step(st, 'info', null, '');
  u.revealed = true;
  if (!st.cur.events.some((e) => e.t === 'spirit' && e.uid === u.uid)) st.cur.events.push({ t: 'spirit', uid: u.uid, aid: u.aid });
  return true;
}
const unitBy = (st, uid) => { for (const s of st.sides) if (s.units[uid]) return s.units[uid]; return null; };
// Chains: side.stacks[leaderUid] = [partnerUid, ...]. Partners have no lane of their own.
const leaderOf = (st, u) => { const s = st.sides[u.side]; for (const [b, ps] of Object.entries(s.stacks || {})) if (ps.includes(u.uid)) return s.units[b]; return null; };
const colOf = (st, u) => { const i = st.sides[u.side].slots.indexOf(u.uid); if (i >= 0) return i; const l = leaderOf(st, u); return l ? st.sides[u.side].slots.indexOf(l.uid) : -1; };
const onField = (st, u) => colOf(st, u) >= 0;
function slotUnits(st, side, col) {
  if (col < 0 || col >= COLS) return [];
  const s = st.sides[side], uid = s.slots[col];
  if (!uid) return [];
  return [uid, ...((s.stacks || {})[uid] || [])].map((id) => s.units[id]).filter((u) => u && !u.ko);
}
function at(st, side, col) {
  if (col < 0 || col >= COLS) return null;
  const uid = st.sides[side].slots[col];
  const u = uid ? st.sides[side].units[uid] : null;
  return u && !u.ko ? u : null;
}
const fieldUnits = (st, side) => { const out = []; for (let c = 0; c < COLS; c++) for (const u of slotUnits(st, side, c)) if (!out.includes(u)) out.push(u); return out; };
const allAlive = (st, side) => Object.values(st.sides[side].units).filter((u) => !u.ko);
const has = (u, s) => (u.statuses[s] || 0) > 0;
const name = (u) => F(u).name;
const traitOf = (u, t) => (F(u).traits || []).includes(t);
const clsOf = (u) => u.cls || F(u).type;
const addMeter = (st, side, n) => { if (st.mode === 'pve' && side === 1) return; st.sides[side].meter = Math.max(0, Math.min(METER.max, st.sides[side].meter + n)); };
function stats(st, u) {
  st.stats = st.stats || {};
  return st.stats[u.uid] || (st.stats[u.uid] = { fid: u.fid, skin: null, aid: u.aid, side: u.side, wave: st.wave || 0, dealt: 0, taken: 0, healed: 0, kos: 0, skills: 0, fs: 0, stuns: 0, lostTurns: 0 });
}
function healUnit(st, u, amt) {
  if (u.ko) return 0;
  if (has(u, 'noheal')) { ev(st, { t: 'status', uid: u.uid, s: 'noheal' }); return 0; }
  const h = Math.min(u.maxHp - u.hp, Math.round(amt));
  u.hp += h;
  if (h > 0) { stats(st, u).healed += h; ev(st, { t: 'heal', uid: u.uid, n: h }); }
  return h;
}
// heal from a specific servant (Tamamo's Bond CE cleanses on heal)
function healBy(st, src, u, amt) {
  const h = healUnit(st, u, amt);
  if (hasAssist(src, 'tamamo-no-mae') && !u.ko) { if (removeDebuffs(st, u, 1)) log(st, `${SN(src)}: ${name(u)} is cleansed.`); }
  return h;
}
const NEGATIVE = ['stun', 'charm', 'skillseal', 'npseal', 'burn', 'poison', 'curse', 'bleed', 'noheal'];
function addStatus(st, u, s, turns, src) {
  if (u.ko) return false;
  if (NEGATIVE.includes(s) && u.timed.noDebuff) { ev(st, { t: 'status', uid: u.uid, s: 'immune' }); return false; }
  if ((s === 'stun' || s === 'charm') && u.timed.ccImmune) { ev(st, { t: 'status', uid: u.uid, s: 'immune' }); return false; }
  if (s === 'charm' && hasAssist(u, 'astolfo')) { log(st, `${SN(u)}: ${name(u)} can't be Charmed.`); return false; }
  u.statuses[s] = Math.max(u.statuses[s] || 0, turns);
  if ((s === 'stun' || s === 'charm') && src) stats(st, src).stuns++;
  ev(st, { t: 'status', uid: u.uid, s });
  return true;
}
function buff(u, stat, mult, turns) { u.mods.push({ stat, mult, turns, buff: true }); }
function debuff(st, u, stat, mult, turns) {
  if (u.timed.noDebuff) { ev(st, { t: 'status', uid: u.uid, s: 'immune' }); return false; }
  u.mods.push({ stat, mult, turns, buff: false });
  return true;
}
function removeBuffs(st, u) {
  const gone = u.mods.filter((m) => m.buff);
  const n = gone.length + u.guards.length + (u.timed.noDebuff ? 1 : 0) + (u.timed.ccImmune ? 1 : 0) + (u.next.mult || u.next.critChance ? 1 : 0);
  u.mods = u.mods.filter((m) => !m.buff);
  u.guards = []; delete u.timed.noDebuff; delete u.timed.ccImmune; u.next = {};
  if (n) ev(st, { t: 'status', uid: u.uid, s: 'buffs removed' });
  return gone;
}
function removeDebuffs(st, u, max = 99) {
  let n = 0;
  for (const k of NEGATIVE) if (n < max && u.statuses[k]) { delete u.statuses[k]; n++; }
  while (n < max) { const i = u.mods.findIndex((m) => !m.buff); if (i < 0) break; u.mods.splice(i, 1); n++; }
  if (n) ev(st, { t: 'status', uid: u.uid, s: 'cleansed' });
  return n;
}
const modProd = (u, key, filter) => u.mods.filter((m) => m.stat === key && (!filter || filter(m))).reduce((p, m) => p * m.mult, 1);
// atkCls: the class the hit counts as (a chain partner takes on its leader's class affinity)
function affinityMult(st, att, tgt, atkCls) {
  const v = (AFFINITY[atkCls || clsOf(att)] || {})[clsOf(tgt)];
  return v == null ? 1 : v;
}
const enemyAcross = (st, u) => at(st, 1 - u.side, colOf(st, u));
const neighbors = (st, u) => [...slotUnits(st, u.side, colOf(st, u) - 1), ...slotUnits(st, u.side, colOf(st, u) + 1)];
const reach = (st, u) => targetsFor(st, u, pattern(F(u), u, { type: 'attack' })).map((x) => x.t);
function cardStat(u, card) { return { Buster: 'buster', Arts: 'arts', Quick: 'quick' }[card]; }

// damage the attacker deals on top of the base formula (buffs, Bond CEs)
function dealtMult(st, att, tgt, o) {
  let m = modProd(att, 'atk') * modProd(att, cardStat(att, o.card));
  if (o.attack || o.final) {
    if (hasAssist(att, 'artoria-pendragon')) m *= 1.15;
    if (hasAssist(att, 'sasaki-kojiro') && !att.movedThisTurn) m *= 1.3;
    if (hasAssist(att, 'mordred') && att.hp < att.maxHp * 0.5) m *= 1.25;
    if (hasAssist(att, 'lancelot')) m *= tgt.fid === 'artoria-pendragon' ? 1.5 : clsOf(tgt) === 'Saber' ? 1.3 : 1;
    if (hasAssist(att, 'lu-bu-fengxian')) m *= 1.3;
    if (hasAssist(att, 'gilles-de-rais')) m *= 1 + Math.min(0.5, 0.1 * st.koCount);
    if (hasAssist(att, 'passionlip') || hasAssist(att, 'amakusa-shiro') || hasAssist(att, 'emiya') || hasAssist(att, 'meltryllis')) m *= 1 + att.stacks;
    if (hasAssist(att, 'gawain') && st.sides[att.side].turnNo - st.sides[att.side].waveStart <= 3) m *= 1.2;
    if (onField(st, att)) for (const n of neighbors(st, att)) { if (hasAssist(n, 'william-shakespeare')) m *= 1.15; if (hasAssist(n, 'covering-fire')) m *= 1.1; }
    // regular CEs
    const fx = att.fx;
    if ((fx === 'verdant-sound-of-destruction' && o.card === 'Buster') || (fx === 'projection' && o.card === 'Arts') || (fx === 'gandr' && o.card === 'Quick')) m *= 1.15;
    if (o.final) m *= fx === 'heavens-feel' ? 1.3 : fx === 'the-black-grail' ? 1.5 : fx === 'jack-o-lantern' ? 1.15 : 1;
    if (fx === 'fruitful') m *= 1.1;
    if (fx === 'mana-gauge' && clsOf(tgt) === 'Caster') m *= 1.4;
    if (fx === 'motored-cuirassier' && clsOf(tgt) === 'Rider') m *= 1.4;
    if (fx === 'storch-ritter') m *= F(att).type === 'Berserker' ? 1.4 : 1.1;
    if (fx === 'fate-gudaguda-order') m *= F(att).rarity <= 3 ? 1.25 : 1.05;
    if (fx === 'origin-bullet') m *= clsOf(tgt) === 'Caster' ? 1.5 : 1.2;
    if (fx === 'ideal-holy-king' && onField(st, att)) m *= 1 + 0.1 * Math.min(2, fieldUnits(st, att.side).length - 1);
  }
  return m;
}
// damage the target takes on top of the base formula
function takenMult(st, att, tgt, o) {
  let m = 1;
  if (has(tgt, 'broken')) m *= 1.3;
  const cut = (x) => { if (!o.ignoreCut) m *= x; };
  for (const md of tgt.mods) if (md.stat === 'taken') { if (md.mult < 1) cut(md.mult); else m *= md.mult; }
  if (hasAssist(tgt, 'karna')) cut(0.8);
  if (hasAssist(tgt, 'siegfried')) cut(0.8);
  if (hasAssist(tgt, 'achilles') && !traitOf(att, 'Divine')) cut(0.7);
  if (hasAssist(tgt, 'lu-bu-fengxian')) m *= 1.15;
  if (hasAssist(tgt, 'avicebron') && onField(st, tgt) && neighbors(st, tgt).length) cut(0.8);
  if (onField(st, tgt)) for (const n of neighbors(st, tgt)) if (hasAssist(n, 'jeanne-darc')) cut(0.85);
  return m;
}

// the card type of the chain this servant is in, if every servant in it attacks with that card (else null)
function chainCard(st, u) {
  if (!onField(st, u)) return null;
  const lane = slotUnits(st, u.side, colOf(st, u));
  if (lane.length < 2 || !lane.includes(u)) return null;
  const c = F(lane[0]).dmg;
  return lane.every((x) => F(x).dmg === c) ? c : null;
}

// ---------- damage ----------
// o: { power, card, hits, attack (normal/skill attack), final (NP), dir, mult, crit, critBonus, pierce, ignoreDef (0-1 or 'all'),
//      ignoreDefBuffs, ignoreCut, statuses, breakExtra, iko, noDisadv, fixed (raw damage) }
function hit(st, att, tgt, o) {
  if (!tgt || tgt.ko) return 0;
  if (st.cur && !st.cur.targets) st.cur.targets = [];
  if (st.cur && !st.cur.targets.includes(tgt.uid)) st.cur.targets.push(tgt.uid);
  const enemy = att.side !== tgt.side;
  // evasion
  if (enemy && !o.pierce) {
    if (tgt.guards.includes('invincible')) { log(st, `${name(tgt)} is Invincible — ${name(att)}'s hit is nullified.`); ev(st, { t: 'miss', uid: tgt.uid }); return 0; }
    const ob = hasAssist(att, 'origin-bullet'); // ignores defensive CEs
    if (tgt.shieldHits > 0 && !ob) { tgt.shieldHits--; log(st, `${SN(tgt)}: the hit on ${name(tgt)} is nullified.`); ev(st, { t: 'block', uid: tgt.uid }); return 0; }
    if (o.attack && !o.final && !hasAssist(att, 'trueshot')) {
      const gi = tgt.guards.indexOf('evade');
      if (tgt.guards.includes('evadeAll')) { log(st, `${name(tgt)} evades!`); ev(st, { t: 'miss', uid: tgt.uid }); return 0; }
      if (gi >= 0) { tgt.guards.splice(gi, 1); log(st, `${name(tgt)} evades!`); ev(st, { t: 'miss', uid: tgt.uid }); return 0; }
      if (tgt.evadeCharges > 0 && !(ob && tgt.fx === 'parted-sea')) { tgt.evadeCharges--; log(st, `${SN(tgt)}: ${name(tgt)} evades!`); ev(st, { t: 'miss', uid: tgt.uid }); return 0; }
    }
  }

  let tm = 1, dmg, crit = false;
  if (o.fixed != null) {
    dmg = Math.max(0, Math.round(o.fixed));
  } else {
    const A = att.base.atk;
    let D = tgt.base.def * (o.ignoreDefBuffs ? modProd(tgt, 'def', (m) => m.mult < 1) : modProd(tgt, 'def'));
    if (!o.ignoreDefBuffs) D *= (1 + (tgt.ironDef || 0)) * (tgt.fx === 'fate-gudaguda-order' && F(tgt).rarity <= 3 ? 1.15 : 1);
    if (o.ignoreDef === 'all') D = Math.min(D, 50);
    else if (o.ignoreDef) D *= 1 - o.ignoreDef;
    let m = (o.mult || 1) * dealtMult(st, att, tgt, o) * takenMult(st, att, tgt, o);
    tm = enemy ? affinityMult(st, att, tgt, o.atkCls) : 1;
    if ((o.noDisadv || hasAssist(att, 'chiron')) && tm < 1) tm = 1;
    if (hasAssist(att, 'mystic-eyes-of-distortion') && tm < 1) tm = 1.5;
    if (enemy && tm > 1 && !hasAssist(att, 'origin-bullet')) {
      if (hasAssist(tgt, 'holy-shroud-of-magdalene')) tm = 1;
      else if (hasAssist(tgt, 'heroic-new-year') && !tgt.nyUsed) { tgt.nyUsed = true; log(st, `${SN(tgt)}: ${name(tgt)} shrugs off the class advantage!`); ev(st, { t: 'block', uid: tgt.uid }); return 0; }
    }
    m *= tm * (CLASS_BASE[F(att).type] || 1); // class base damage
    const cc = o.attack ? chainCard(st, att) : null;
    if (o.attack && onField(st, att)) {
      const lane = slotUnits(st, att.side, colOf(st, att));
      if (lane.length > 1 && lane.includes(att)) m *= Math.pow(1.1, lane.length); // chain bonus: ×1.1 per servant in the chain
    }
    if (cc === 'Buster') m *= CARD_CHAIN.busterMult;
    if (hasAssist(tgt, 'siegfried') && o.dir && o.dir === F(tgt).weak) m *= 1.3;
    crit = !!o.crit;
    if (!crit && (o.attack || o.final)) {
      const ch = F(att).crit / 100 + (hasAssist(att, 'rins-pendant') ? 0.1 : 0) + (cc === 'Quick' ? CARD_CHAIN.quickCrit : 0) + (o.critBonus || 0) + (att.next.critChance || 0);
      crit = rnd() < ch;
    }
    if (crit) m *= hasAssist(att, 'hassan-of-the-cursed-arm') ? 2 : CRIT.mult;
    m *= 0.95 + rnd() * 0.1;
    dmg = Math.max(1, Math.round(o.power * (A / D) * m));
  }
  const before = tgt.hp;
  tgt.hp = Math.max(0, tgt.hp - dmg);
  const real = Math.min(dmg, before);
  stats(st, tgt).taken += real;
  tgt.takenAcc += real;
  if (enemy) { stats(st, att).dealt += real; st.lastHit = st.lastHit || {}; st.lastHit[tgt.uid] = att.uid; }
  const e = { t: 'dmg', uid: tgt.uid, n: dmg, crit, adv: tm > 1, eff: tm > 1 ? 'weak' : tm < 1 ? 'resist' : '', weak: false, from: att.uid };
  ev(st, e);

  if (enemy) {
    if (!o.final && o.attack) addMeter(st, att.side, (o.hits || 1) * (METER.hit + (o.card === 'Arts' && chainCard(st, att) === 'Arts' ? METER.artsChain : 0)));
    addMeter(st, tgt.side, METER.hurt);
    if (dmg >= before) addMeter(st, att.side, METER.ko);
    if (crit && hasAssist(att, 'francis-drake')) addMeter(st, att.side, 5);
    if (hasAssist(tgt, 'spartacus')) addMeter(st, tgt.side, 3);
    if (hasAssist(tgt, 'angra-mainyu')) addMeter(st, tgt.side, 5);
    if (hasAssist(tgt, 'frankenstein') && o.final) { addMeter(st, tgt.side, 10); log(st, `${SN(tgt)}: the jolt charges the NP gauge (+10%).`); }
    if (hasAssist(tgt, 'passionlip') && tgt.stacks < 0.5) tgt.stacks = Math.min(0.5, tgt.stacks + 0.05);
    if (hasAssist(tgt, 'iron-willed-training') && dmg > 0) tgt.ironDef = Math.min(0.25, (tgt.ironDef || 0) + 0.05);
  }

  // break
  const unbreakable = hasAssist(tgt, 'artoria-pendragon') && tgt.hp > tgt.maxHp * 0.5;
  if (!has(tgt, 'broken') && tgt.hp > 0 && !unbreakable) {
    let dec = o.breakExtra || 0;
    if (o.dir && o.dir === F(tgt).weak) { dec += 1; e.weak = true; }
    if (dec > 0) {
      tgt.breakCount -= dec;
      if (tgt.breakCount <= 0) breakUnit(st, att, tgt);
    }
  }
  log(st, `${name(att)} hits ${name(tgt)} for ${dmg}${crit ? ' (crit!)' : ''}${e.weak ? ' (weak side)' : ''}${tm > 1 ? ' — class advantage' : tm < 1 ? ' — resisted' : ''}.`);

  // finishing effects
  // instant death: the effect's chance × the target's Death Rate
  if (tgt.hp > 0 && enemy && o.iko) {
    const p = Math.min(1, o.iko * F(tgt).deathRate / 100);
    if (rnd() < p) { log(st, `Instant death! ${name(tgt)} falls (${pct(p)}% chance).`); tgt.hp = 0; }
    else log(st, `${name(tgt)} resists instant death (${pct(p)}% chance).`);
  }
  if (tgt.hp > 0 && enemy && hasAssist(att, 'li-shuwen') && (o.attack || o.final) && tgt.hp < tgt.maxHp * 0.1) { log(st, `${SN(att)}: no second strike is needed.`); tgt.hp = 0; }
  if (tgt.hp <= 0) koUnit(st, tgt, att, o.card);
  else {
    if (o.statuses) for (const [s, n, p] of o.statuses) { if (s === 'curse') tgt.cursePct = Math.max(tgt.cursePct || 0, p || 0.05); addStatus(st, tgt, s, n, att); }
    if (enemy && o.attack) {
      if (hasAssist(att, 'medusa') && addStatus(st, tgt, 'curse', 2)) { tgt.cursePct = Math.max(tgt.cursePct, 0.05); SN(att); }
      if (hasAssist(att, 'vlad-iii')) { if (addStatus(st, tgt, 'bleed', 3)) SN(att); }
      if (hasAssist(att, 'iskandar') && rnd() < 0.3 && addStatus(st, tgt, 'stun', 1, att)) log(st, `${SN(att)}: ${name(tgt)} is Stunned!`);
      if (hasAssist(att, 'meltryllis')) { debuff(st, tgt, 'atk', 0.95, 3); att.stacks = Math.min(0.25, att.stacks + 0.05); }
    }
  }
  if (enemy && (o.attack || o.final) && hasAssist(tgt, 'vlad-iii-extra') && !tgt.ko && !att.ko && st.cur && !(st.cur.thorned || []).includes(att.uid)) {
    st.cur.thorned = (st.cur.thorned || []).concat(att.uid);
    const d = Math.round(att.maxHp * 0.05); att.hp -= d; ev(st, { t: 'dmg', uid: att.uid, n: d });
    log(st, `${SN(tgt)}: ${name(att)} is impaled for ${d}.`);
    if (att.hp <= 0) koUnit(st, att, tgt, null);
  }
  return dmg;
}
// several hits that share one total power (multi-hit NPs and skills)
function multiHit(st, att, tgt, o, n) {
  let total = 0;
  for (let i = 0; i < n && !tgt.ko; i++) total += hit(st, att, tgt, { ...o, power: o.power / n, statuses: i === n - 1 ? o.statuses : null, breakExtra: i === 0 ? o.breakExtra : 0, iko: i === n - 1 ? o.iko : 0 });
  return total;
}

function breakUnit(st, att, tgt) {
  tgt.statuses.broken = 1;
  tgt.breakCount = 0;
  addMeter(st, att.side, METER.brk);
  log(st, `BREAK! ${name(tgt)} is staggered.`);
  ev(st, { t: 'break', uid: tgt.uid });
}

function koUnit(st, u, by, card) {
  if (u.ko) return;
  if (u.fx === 'necromancy' && !u.necroUsed) {
    u.necroUsed = true;
    if (rnd() < 0.5) { u.hp = Math.round(u.maxHp * 0.2); log(st, `${SN(u)}! ${name(u)} rises again (${u.hp} HP).`); ev(st, { t: 'heal', uid: u.uid, n: u.hp }); return; }
    log(st, `${SN(u)} fails — ${name(u)} stays down.`);
  }
  if (u.guts.length) {
    const g = u.guts.shift();
    u.hp = g.hp < 1 ? Math.max(1, Math.round(u.maxHp * g.hp)) : 1;
    log(st, `${SN(u)}! ${name(u)} refuses to fall (${u.hp} HP).`);
    ev(st, { t: 'heal', uid: u.uid, n: u.hp });
    if (g.godHand) { buff(u, 'atk', 1.2, 999); log(st, `${name(u)} rises stronger: +20% damage for the rest of the battle.`); ev(st, { t: 'status', uid: u.uid, s: 'ATK↑' }); }
    if (g.evade) u.guards.push('evadeAll');
    return;
  }
  const col = colOf(st, u);
  if (col >= 0) st.lastKoCol = st.lastKoCol || {}, st.lastKoCol[u.side] = col;
  const killer = by || (st.lastHit && st.lastHit[u.uid] && unitBy(st, st.lastHit[u.uid]));
  if (killer && killer.side !== u.side) stats(st, killer).kos++;
  u.ko = true; u.hp = 0;
  st.koCount++;
  log(st, `${name(u)} is defeated!`);
  ev(st, { t: 'ko', uid: u.uid });
  if (killer && killer.side !== u.side && !killer.ko) {
    if (hasAssist(killer, 'nero-claudius')) { addMeter(st, killer.side, 20); log(st, `${SN(killer)}! The crowd roars (+20% NP gauge).`); }
  }
  if (u.fx === 'battle-of-camlann') {
    const allies = allAlive(st, u.side);
    if (allies.length) { allies.forEach((x) => { buff(x, 'atk', 1.2, 3); ev(st, { t: 'status', uid: x.uid, s: 'ATK↑' }); }); log(st, `${SN(u)}: the fall of ${name(u)} spurs every ally on (+20% damage for 3 turns).`); }
  }
  if (hasAssist(u, 'angra-mainyu') && killer && killer.side !== u.side && !killer.ko) {
    killer.cursePct = Math.max(killer.cursePct || 0, 0.1);
    if (addStatus(st, killer, 'curse', 3)) log(st, `${SN(u)}: ${name(killer)} is Cursed!`);
  }
}

// ---------- attacks ----------
function targetsFor(st, u, pat) {
  if (pat.none) return [];
  if (pat.all) return fieldUnits(st, 1 - u.side).map((t) => ({ t, dir: null, arrow: null }));
  const c = colOf(st, u), out = [];
  const arrows = pat.arrows.includes('F') ? ['F', ...pat.arrows.filter((a) => a !== 'F')] : pat.arrows;
  for (const a of arrows) for (const t of slotUnits(st, 1 - u.side, c + OFF[a])) if (!out.some((o) => o.t === t)) out.push({ t, dir: DIR[a], arrow: a });
  return out;
}
const unitPattern = (st, u, action) => pattern(F(u), u, action || { type: 'attack' });

// Normal attack (also used by Attack-type skills). a = attacker, base = chain leader (or a itself).
function performAttack(st, a, base, pat, o = {}) {
  const isP = a !== base;
  if (has(a, 'bleed')) {
    const d = Math.round(a.maxHp * 0.05); a.hp -= d; ev(st, { t: 'dmg', uid: a.uid, n: d });
    log(st, `${name(a)} bleeds for ${d}.`);
    if (a.hp <= 0) { koUnit(st, a, null, null); if (a.ko) return 0; }
  }
  const targets = targetsFor(st, base, pat);
  if (!targets.length) { log(st, `${name(a)} has nothing to hit.`); return 0; }
  // a chain partner attacks with its own card type but takes on the leader's class affinity
  const card = o.card || F(a).dmg;
  const atkCls = isP ? clsOf(base) : null;
  const hits = F(a).hits[card] || 1;
  const nx = a.next || {};
  let total = 0;
  const opener = hasAssist(a, 'dragons-meridian') && !a.meridianUsed ? 1.5 : 1;
  if (opener > 1) { a.meridianUsed = true; SN(a); }
  for (const { t, dir } of targets) {
    if (t.ko || a.ko) continue;
    const reps = o.reps || [1];
    for (const r of reps) {
      if (t.ko || a.ko) continue;
      const d = hit(st, a, t, {
        power: (o.power || (isP ? POW.partner : POW.attack)) * r, card, hits, atkCls, dir: pat.all ? null : dir, attack: true,
        mult: (o.mult || 1) * (nx.mult || 1) * opener * (o.vs ? o.vs(t) : 1), crit: !!o.crit, critBonus: o.critBonus || 0,
        pierce: !!o.pierce, ignoreDefBuffs: !!o.ignoreDefBuffs, breakExtra: o.breakExtra || 0,
        statuses: o.statuses ? o.statuses.slice() : null,
      });
      total += d;
      if (o.drain && d > 0) healUnit(st, a, d * o.drain);
      if (o.afterHit && !t.ko && d > 0) o.afterHit(t);
    }
  }
  if (hasAssist(a, 'gilgamesh') && !a.ko) addMeter(st, a.side, 5);
  a.next = {};
  return total;
}

// ---------- skills ----------
const tgtsOf = (st, u, pat) => targetsFor(st, u, pat).map((x) => x.t);
const strongestAlly = (st, u, others) => {
  const list = fieldUnits(st, u.side).filter((x) => !others || x !== u);
  if (!list.length) return others ? null : u;
  return list.reduce((a, b) => (b.base.atk > a.base.atk ? b : a));
};
const weakestAlly = (st, u) => fieldUnits(st, u.side).reduce((a, b) => (b.hp / b.maxHp < a.hp / a.maxHp ? b : a), u);
const markT = (st, t) => { st.cur.targets = st.cur.targets || []; if (!st.cur.targets.includes(t.uid)) st.cur.targets.push(t.uid); };
function randomBuff(st, u, opts) {
  const k = pick(opts);
  k.fn(); log(st, `${name(u)} gets ${k.label}.`);
}
// Support skills: effect only, no attack. Attack skills: the skill is this turn's attack.
const SKILL_FN = {
  'artoria-pendragon': (st, u, pat) => performAttack(st, u, u, pat, { mult: 1.5, breakExtra: 1 }),
  emiya: (st, u, pat) => {
    u.npMode = u.npMode === 'Buster' ? 'Arts' : 'Buster';
    log(st, `Trace on — Unlimited Blade Works is now ${u.npMode}.`); ev(st, { t: 'status', uid: u.uid, s: u.npMode });
    performAttack(st, u, u, pat, { card: u.npMode });
  },
  'cu-chulainn': (st, u) => { u.guards.push('evade', 'evade'); log(st, 'Cú will evade the first 2 normal attacks this enemy turn.'); ev(st, { t: 'status', uid: u.uid, s: 'evade' }); },
  medusa: (st, u) => { const t = enemyAcross(st, u); if (!t) return log(st, 'No one across to petrify.'); markT(st, t); if (addStatus(st, t, 'stun', 1, u)) log(st, `${name(t)} is petrified — Stunned!`); },
  'sasaki-kojiro': (st, u) => { u.guards.push('evadeAll'); u.next.critChance = 0.4; log(st, 'Kojirō reads every blade this enemy turn.'); ev(st, { t: 'status', uid: u.uid, s: 'evade' }); },
  medea: (st, u) => { addMeter(st, u.side, 40); log(st, 'High-Speed Divine Words: +40% NP gauge.'); ev(st, { t: 'status', uid: u.uid, s: '+40% NP' }); },
  heracles: (st, u, pat) => { u.timed.ccImmune = 1; performAttack(st, u, u, pat, { mult: 1.6 }); },
  gilgamesh: (st, u, pat) => performAttack(st, u, u, pat, { power: 70, afterHit: (t) => debuff(st, t, 'def', 0.85, 2) }),
  diarmuid: (st, u) => {
    const fem = reach(st, u).filter((t) => traitOf(t, 'Female'));
    if (fem.length) { const t = fem.reduce((a, b) => (b.hp > a.hp ? b : a)); markT(st, t); if (addStatus(st, t, 'charm', 1, u)) log(st, `${name(t)} is Charmed by the love spot!`); return; }
    const t = enemyAcross(st, u);
    if (!t) return log(st, 'No one to charm.');
    markT(st, t); if (debuff(st, t, 'atk', 0.8, 2)) { log(st, `${name(t)} is distracted — deals 20% less damage.`); ev(st, { t: 'status', uid: t.uid, s: 'ATK↓' }); }
  },
  iskandar: (st, u) => { fieldUnits(st, u.side).forEach((x) => { buff(x, 'atk', 1.2, 3); ev(st, { t: 'status', uid: x.uid, s: 'ATK↑' }); }); log(st, 'Charisma: every ally deals +20% damage for 3 turns.'); },
  'gilles-de-rais': (st, u, pat) => {
    const ts = tgtsOf(st, u, unitPattern(st, u));
    if (!ts.length) return log(st, 'No one in reach.');
    ts.forEach((t) => { markT(st, t); debuff(st, t, 'def', 0.9, 3); ev(st, { t: 'status', uid: t.uid, s: 'DEF↓' }); if (rnd() < 0.4 && addStatus(st, t, 'stun', 1, u)) log(st, `${name(t)} is paralysed by terror — Stunned!`); });
    log(st, 'The Evil Eye lowers their DEF.');
  },
  'hassan-of-the-hundred-personas': (st, u) => randomBuff(st, u, [
    { label: '+40% damage for 2 turns', fn: () => buff(u, 'atk', 1.4, 2) },
    { label: 'Evade for this enemy turn', fn: () => u.guards.push('evadeAll') },
    { label: '+25% NP gauge', fn: () => addMeter(st, u.side, 25) },
  ]),
  'hassan-of-the-cursed-arm': (st, u, pat) => performAttack(st, u, u, pat, { power: 60, critBonus: 0.2 }),
  lancelot: (st, u, pat) => performAttack(st, u, u, pat, { mult: 1.4, crit: true }),
  mordred: (st, u, pat) => performAttack(st, u, u, pat, { mult: 1.4, ignoreDefBuffs: true }),
  siegfried: (st, u, pat) => performAttack(st, u, u, pat, { mult: 1.6, vs: (t) => (traitOf(t, 'Dragon') ? 2.2 / 1.6 : 1) }),
  'vlad-iii': (st, u, pat) => performAttack(st, u, u, pat, { drain: 0.4 }),
  karna: (st, u, pat) => performAttack(st, u, u, pat, { mult: 1.5, statuses: [['burn', 2]] }),
  atalanta: (st, u) => { addMeter(st, u.side, 20); u.guards.push('evade'); log(st, 'Beyond Arcadia: +20% NP gauge, and Atalanta is ready to dodge.'); ev(st, { t: 'status', uid: u.uid, s: 'evade' }); },
  chiron: (st, u) => { const t = strongestAlly(st, u, false); buff(t, 'atk', 1.3, 2); t.cd = Math.max(0, t.cd - 1); log(st, `Chiron teaches ${name(t)}: +30% damage for 2 turns, skill cooldown −1.`); ev(st, { t: 'status', uid: t.uid, s: 'ATK↑' }); },
  achilles: (st, u, pat) => { performAttack(st, u, u, pat, { mult: 1.3 }); if (!u.ko) { u.guards.push('evade'); ev(st, { t: 'status', uid: u.uid, s: 'evade' }); } },
  astolfo: (st, u, pat) => performAttack(st, u, u, pat, { statuses: [['stun', 1]] }),
  'william-shakespeare': (st, u) => {
    addMeter(st, u.side, 20);
    const t = strongestAlly(st, u, true);
    if (t) { t.next.mult = Math.max(t.next.mult || 1, 1.4); log(st, `Enchant: +20% NP gauge; ${name(t)}'s next attack or NP deals +40%.`); ev(st, { t: 'status', uid: t.uid, s: 'Charged' }); }
    else log(st, 'Enchant: +20% NP gauge.');
  },
  avicebron: (st, u) => { const t = weakestAlly(st, u); buff(t, 'taken', 0.7, 2); log(st, `A Golem guards ${name(t)}: 30% damage cut for 2 turns.`); ev(st, { t: 'status', uid: t.uid, s: 'Cut' }); },
  'jack-the-ripper': (st, u, pat) => performAttack(st, u, u, pat, { crit: true }),
  semiramis: (st, u, pat) => performAttack(st, u, u, pat, {
    afterHit: (t) => { if (addStatus(st, t, 'poison', 3, u) && hasAssist(u, 'semiramis')) { debuff(st, t, 'def', 0.9, 3); SN(u); } },
  }),
  spartacus: (st, u) => { healUnit(st, u, u.maxHp * 0.3); buff(u, 'atk', 1.3, 2); log(st, 'Spartacus smiles through the pain: +30% damage for 2 turns.'); },
  frankenstein: (st, u, pat) => {
    performAttack(st, u, u, pat, { mult: 1.6 });
    if (!u.ko) { const r = Math.round(u.maxHp * 0.1); u.hp = Math.max(1, u.hp - r); ev(st, { t: 'dmg', uid: u.uid, n: r }); log(st, `Overload burns Frankenstein for ${r}.`); }
  },
  'jeanne-darc': (st, u) => { const t = enemyAcross(st, u); if (!t) return log(st, 'No one across to judge.'); markT(st, t); if (addStatus(st, t, 'stun', 1, u)) log(st, `Divine Judgment! ${name(t)} is Stunned.`); },
  'amakusa-shiro': (st, u, pat) => performAttack(st, u, u, pat, {
    power: 55, vs: (t) => (traitOf(t, 'Undead') || traitOf(t, 'Demonic') ? 1.5 : 1),
    afterHit: (t) => removeBuffs(st, t),
  }),
  'angra-mainyu': (st, u) => { addMeter(st, u.side, 20); log(st, 'Annihilation Wish: +20% NP gauge.'); ev(st, { t: 'status', uid: u.uid, s: '+20% NP' }); },
  'nero-claudius': (st, u) => randomBuff(st, u, [
    { label: 'a 30% heal', fn: () => healUnit(st, u, u.maxHp * 0.3) },
    { label: '+40% damage for 2 turns', fn: () => buff(u, 'atk', 1.4, 2) },
    { label: '+40% DEF for 2 turns', fn: () => buff(u, 'def', 1.4, 2) },
  ]),
  'tamamo-no-mae': (st, u) => { const t = weakestAlly(st, u); healBy(st, u, t, t.maxHp * 0.2); buff(t, 'arts', 1.4, 3); log(st, `Fox's Wedding: ${name(t)} heals and deals +40% Arts damage for 3 turns.`); ev(st, { t: 'status', uid: t.uid, s: 'Arts↑' }); },
  'lu-bu-fengxian': (st, u, pat) => {
    performAttack(st, u, u, pat, { mult: 1.3 });
    const others = fieldUnits(st, 1 - u.side).filter((t) => t !== enemyAcross(st, u));
    if (others.length && !u.ko) { const t = pick(others); const c = F(u).dmg; hit(st, u, t, { power: POW.attack, card: c, hits: F(u).hits[c], attack: true, mult: 1.3 }); }
  },
  'francis-drake': (st, u) => { addMeter(st, u.side, 20); fieldUnits(st, u.side).forEach((x) => { buff(x, 'atk', 1.15, 2); ev(st, { t: 'status', uid: x.uid, s: 'ATK↑' }); }); log(st, 'Voyager of the Storm: +20% NP gauge and every ally deals +15% for 2 turns.'); },
  gawain: (st, u) => { buff(u, 'atk', 1.4, 3); log(st, 'Numeral of the Saint: Gawain deals +40% damage for 3 turns.'); ev(st, { t: 'status', uid: u.uid, s: 'ATK↑' }); },
  'robin-hood': (st, u) => {
    const ts = tgtsOf(st, u, unitPattern(st, u));
    if (!ts.length) return log(st, 'No one in reach to sabotage.');
    ts.forEach((t) => { markT(st, t); debuff(st, t, 'atk', 0.8, 2); addStatus(st, t, 'poison', 2, u); });
    log(st, 'Sabotage: enemies in reach deal 20% less damage and are Poisoned.');
  },
  'nursery-rhyme': (st, u) => { addMeter(st, u.side, 20); healUnit(st, u, u.maxHp * 0.2); log(st, 'Meanwhile: +20% NP gauge.'); },
  'li-shuwen': (st, u, pat) => performAttack(st, u, u, pat, { mult: 1.6, pierce: true }),
  'vlad-iii-extra': (st, u) => { removeDebuffs(st, u); healUnit(st, u, u.maxHp * 0.3); u.timed.noDebuff = 2; log(st, 'Protection of the Faith: Vlad cleanses himself and can\'t be debuffed for 2 turns.'); },
  meltryllis: (st, u, pat) => performAttack(st, u, u, pat, { reps: [0.7, 0.7] }),
  passionlip: (st, u, pat) => performAttack(st, u, u, pat, {
    mult: 1.5, afterHit: (t) => { if (t.hp < t.maxHp * 0.2) { log(st, `Trash & Crush! ${name(t)} is crushed.`); t.hp = 0; koUnit(st, t, u, 'Buster'); } },
  }),
  bb: (st, u) => { const ts = fieldUnits(st, 1 - u.side); ts.forEach((t) => { markT(st, t); t.cd += 1; ev(st, { t: 'status', uid: t.uid, s: 'CD+1' }); }); log(st, 'Domina Cornam: every enemy skill cooldown +1.'); },
};

// ---------- Noble Phantasms ----------
// oc: Overcharge level 1-3. E = secondary effects ×1 / ×1.5 / ×2. D = damage-only NPs ×1 / ×1.25 / ×1.5.
function noblePhantasm(st, u, oc) {
  const E = [1, 1.5, 2][oc - 1], D = [1, 1.25, 1.5][oc - 1];
  const f = F(u);
  const card = u.fid === 'emiya' ? u.npMode : f.npCard;
  const hits = f.npHits;
  const foes = fieldUnits(st, 1 - u.side);
  const c = colOf(st, u);
  const fronts = slotUnits(st, 1 - u.side, c);
  const sides = [...slotUnits(st, 1 - u.side, c - 1), ...slotUnits(st, 1 - u.side, c + 1)];
  const lane3 = [...fronts, ...sides];
  const nx = u.next.mult || 1; u.next = {};
  const P = (power, extra = {}) => ({ final: true, card, hits, power: power * nx, ...extra });
  const H = (t, power, extra) => hit(st, u, t, P(power, extra));
  const M = (t, power, n, extra) => multiHit(st, u, t, P(power, extra), n);
  const allies = fieldUnits(st, u.side);
  switch (u.fid) {
    case 'artoria-pendragon': lane3.forEach((t) => H(t, 230 * D)); break;
    case 'emiya':
      if (card === 'Buster') foes.forEach((t) => H(t, 150, { ignoreDef: Math.min(0.9, 0.3 * E) }));
      else { foes.forEach((t) => H(t, 140)); addMeter(st, u.side, Math.round(20 * E)); log(st, `+${Math.round(20 * E)}% NP gauge.`); }
      break;
    case 'cu-chulainn': fronts.forEach((t) => H(t, 260, { pierce: true, iko: 0.3 * E })); fronts.filter((t) => !t.ko).forEach((t) => { debuff(st, t, 'def', 1 - 0.3 * E, 3); ev(st, { t: 'status', uid: t.uid, s: 'DEF↓' }); }); break;
    case 'medusa': foes.forEach((t) => H(t, 150 * D)); break;
    case 'sasaki-kojiro': fronts.forEach((t) => M(t, 285 * D, 3, { pierce: true, critBonus: 0.3 })); break;
    case 'medea': fronts.forEach((t) => { H(t, 140 * D); if (!t.ko) { removeBuffs(st, t); t.cd = Math.max(t.cd, F(t).skill.cd); log(st, `Rule Breaker severs ${name(t)}'s magecraft — buffs gone, skill back on full cooldown.`); } }); break;
    case 'heracles': fronts.forEach((t) => {
      const before = t.hp;
      const d = M(t, 270 * D, 9);
      const over = d - before;
      if (t.ko && over > 0) {
        const near = [at(st, 1 - u.side, c - 1), at(st, 1 - u.side, c + 1)].filter(Boolean);
        if (near.length) { const n2 = pick(near); log(st, `Nine Lives keeps going into ${name(n2)}!`); hit(st, u, n2, { fixed: over, card, final: true }); }
      }
    }); break;
    case 'gilgamesh': foes.forEach((t) => H(t, 175 * D, { ignoreDefBuffs: true })); break;
    case 'diarmuid': fronts.forEach((t) => { H(t, 130); if (!t.ko) removeBuffs(st, t); if (!t.ko) H(t, 130, { statuses: [['noheal', Math.round(3 * E)]] }); }); break;
    case 'iskandar': { const allyN = allAlive(st, u.side).length - 1; foes.forEach((t) => H(t, 165 * D * (1 + 0.1 * allyN))); log(st, `The Army of the King: +${allyN * 10}% damage.`); break; }
    case 'gilles-de-rais': foes.forEach((t) => { H(t, 150); if (!t.ko) { debuff(st, t, 'def', 1 - 0.2 * E, 3); ev(st, { t: 'status', uid: t.uid, s: 'DEF↓' }); } }); break;
    case 'hassan-of-the-hundred-personas': fronts.forEach((t) => { M(t, 250, 13); addMeter(st, u.side, Math.round(13 * E)); }); break;
    case 'hassan-of-the-cursed-arm': fronts.forEach((t) => H(t, 230, { iko: 0.3 + 0.15 * (oc - 1) })); break;
    case 'lancelot': foes.forEach((t) => M(t, 150, 2, { breakExtra: Math.round(E) })); break;
    case 'mordred': { const ko0 = st.koCount; foes.forEach((t) => H(t, 170)); if (st.koCount > ko0) { addMeter(st, u.side, Math.round(20 * E)); log(st, `Clarent Blood Arthur claims a victim: +${Math.round(20 * E)}% NP gauge.`); } break; }
    case 'siegfried': lane3.forEach((t) => H(t, 220 * D * (traitOf(t, 'Dragon') ? 1.5 : 1))); break;
    case 'vlad-iii': fronts.forEach((t) => M(t, 250, 5)); healUnit(st, u, u.maxHp * 0.2 * E); break;
    case 'karna': foes.forEach((t) => H(t, 170 * D * (traitOf(t, 'Divine') ? 1.5 : 1), { ignoreCut: true })); break;
    case 'atalanta': foes.forEach((t) => M(t, 155 * D, 2)); break;
    case 'chiron': fronts.forEach((t) => { H(t, 240 * (clsOf(t) === 'Rider' ? 1.5 : 1)); if (!t.ko) { debuff(st, t, 'def', 1 - 0.2 * E, 3); ev(st, { t: 'status', uid: t.uid, s: 'DEF↓' }); } }); break;
    case 'achilles': foes.forEach((t) => H(t, 165 * D)); break;
    case 'astolfo': foes.forEach((t) => H(t, 135 * D)); u.guards.push('evadeAll'); ev(st, { t: 'status', uid: u.uid, s: 'evade' }); break;
    case 'william-shakespeare': foes.forEach((t) => { H(t, 130); if (!t.ko && rnd() < 0.5 * E && addStatus(st, t, 'stun', 1, u)) log(st, `${name(t)} is lost in the play — Stunned!`); }); break;
    case 'avicebron': {
      foes.forEach((t) => H(t, 135));
      const mult = hasAssist(u, 'avicebron') ? 2 : 1;
      allies.forEach((x) => { healBy(st, u, x, x.maxHp * 0.15 * E * mult); buff(x, 'def', 1 + 0.2 * E, 2); });
      if (mult > 1) SN(u);
      log(st, 'The Golem shelters the team.'); break;
    }
    case 'jack-the-ripper': fronts.forEach((t) => M(t, 280 * D * (traitOf(t, 'Female') ? 1.5 : 1), 4)); break;
    case 'semiramis': foes.forEach((t) => { H(t, 170 * D); if (!t.ko) removeBuffs(st, t); }); break;
    case 'spartacus': { const miss = 1 - u.hp / u.maxHp; foes.forEach((t) => H(t, 140 * D * (1 + miss))); break; }
    case 'frankenstein': foes.forEach((t) => H(t, 165 * D)); if (oc < 3) { u.statuses.stun = 2; ev(st, { t: 'status', uid: u.uid, s: 'stun' }); log(st, 'Frankenstein burns out — Stunned.'); } break;
    case 'jeanne-darc':
      allies.forEach((x) => { x.guards.push('invincible'); buff(x, 'def', 1 + 0.2 * E, 3); ev(st, { t: 'status', uid: x.uid, s: 'Invincible' }); });
      { const r = Math.round(u.maxHp * 0.1); u.hp = Math.max(1, u.hp - r); ev(st, { t: 'dmg', uid: u.uid, n: r }); }
      log(st, 'Luminosité Eternelle: every ally is Invincible this enemy turn.'); break;
    case 'amakusa-shiro': foes.forEach((t) => H(t, 170)); addMeter(st, u.side, Math.round(20 * E)); log(st, `+${Math.round(20 * E)}% NP gauge.`); break;
    case 'angra-mainyu': fronts.forEach((t) => { const n = Math.round(2 * u.takenPrev * D); if (!n) log(st, 'Verg Avesta has no wounds to return.'); H(t, 0, { fixed: n }); }); break;
    case 'nero-claudius': foes.forEach((t) => { H(t, 150); if (!t.ko) { debuff(st, t, 'def', 1 - 0.2 * E, 3); ev(st, { t: 'status', uid: t.uid, s: 'DEF↓' }); } }); break;
    case 'tamamo-no-mae': { const k = Math.floor(E); allies.forEach((x) => { healBy(st, u, x, x.maxHp * 0.25 * E); x.cd = Math.max(0, x.cd - k); }); log(st, `Every ally heals and their skill cooldowns go down by ${k}.`); break; }
    case 'lu-bu-fengxian': fronts.forEach((t) => H(t, 300, { ignoreDef: 'all' })); sides.forEach((t) => { markT(st, t); if (rnd() < 0.5 * E && addStatus(st, t, 'stun', 1, u)) log(st, `${name(t)} is caught in the blast — Stunned!`); }); break;
    case 'francis-drake': foes.forEach((t) => M(t, 175 * D, 2)); break;
    case 'gawain': foes.forEach((t) => H(t, 165, { statuses: [['burn', 1 + oc]] })); break;
    case 'robin-hood': fronts.forEach((t) => H(t, 180 * D * (has(t, 'poison') ? 2 : 1))); break;
    case 'nursery-rhyme': foes.forEach((t) => { H(t, 140); if (!t.ko) { debuff(st, t, 'atk', 1 - 0.2 * E, 2); ev(st, { t: 'status', uid: t.uid, s: 'ATK↓' }); } }); break;
    case 'li-shuwen': fronts.forEach((t) => { if (t.guts.length) { t.guts = []; log(st, `${name(t)}'s Guts is stripped away.`); } M(t, 250 * D, 3, { ignoreDef: 'all', pierce: true }); }); break;
    case 'vlad-iii-extra': fronts.forEach((t) => M(t, 270 * D, 3)); sides.forEach((t) => H(t, 135 * D)); break;
    case 'meltryllis': fronts.forEach((t) => {
      M(t, 280, 4);
      if (!t.ko) {
        const stolen = removeBuffs(st, t); stolen.forEach((m) => u.mods.push({ ...m }));
        debuff(st, t, 'def', 1 - 0.2 * E, 3); ev(st, { t: 'status', uid: t.uid, s: 'DEF↓' });
        if (stolen.length) log(st, `Meltryllis drains ${stolen.length} buff${stolen.length > 1 ? 's' : ''} from ${name(t)}.`);
      }
    }); break;
    case 'passionlip': foes.forEach((t) => H(t, 150, { breakExtra: Math.round(E) })); break;
    case 'bb': fronts.forEach((t) => { H(t, 160); if (!t.ko) { removeBuffs(st, t); addStatus(st, t, 'skillseal', Math.round(2 * E), u); } }); break;
    default: foes.forEach((t) => H(t, 150));
  }
  if (!foes.length && f.final.shape !== 'none') log(st, 'No enemies to hit!');
}

// ---------- turn flow ----------
const blockedReason = (u) => (has(u, 'broken') ? 'is staggered' : has(u, 'charm') ? 'is Charmed' : has(u, 'stun') ? 'is Stunned' : null);

function startTurn(st) {
  const sideIdx = st.active, side = st.sides[sideIdx], enemy = 1 - sideIdx;
  side.turnNo++;
  side.actions = {};
  step(st, 'turn', null, `${side.name}'s turn`, { side: sideIdx });
  log(st, `— Turn ${st.turn}: ${side.name} —`);
  endStep(st);
  for (const u of allAlive(st, sideIdx)) {
    u.guards = [];
    u.takenPrev = u.takenAcc; u.takenAcc = 0;
    u.movedThisTurn = false;
    for (const k of ['ccImmune', 'noDebuff']) if (u.timed[k] > 0) { u.timed[k]--; if (!u.timed[k]) delete u.timed[k]; }
    if (hasAssist(u, 'amakusa-shiro')) u.stacks = Math.min(0.5, u.stacks + 0.05);
  }
  for (const u of fieldUnits(st, sideIdx)) {
    if (hasAssist(u, 'nursery-rhyme')) { const t = enemyAcross(st, u); u.cls = t ? F(t).type : null; if (t) { step(st, 'assist', u, SN(u)); log(st, `${SN(u)}: Nursery Rhyme becomes a ${u.cls} for class affinity.`); endStep(st); } }
  }
  const ticking = allAlive(st, sideIdx).filter((u) => has(u, 'burn') || has(u, 'poison') || has(u, 'curse'));
  if (ticking.length) {
    step(st, 'effect', null, 'Status damage');
    for (const u of ticking) {
      for (const [s, p, label] of [['burn', 0.05, 'Burn'], ['poison', 0.08, 'Poison'], ['curse', null, 'Curse']]) {
        if (!has(u, s) || u.ko) continue;
        const d = Math.round(u.maxHp * (p || u.cursePct || 0.05)); u.hp -= d;
        ev(st, { t: 'dmg', uid: u.uid, n: d }); log(st, `${name(u)} takes ${d} ${label} damage.`);
        if (u.hp <= 0) koUnit(st, u, null, null);
      }
    }
    endStep(st);
  }
  for (const u of fieldUnits(st, sideIdx)) {
    if (hasAssist(u, 'prisma-cosmos')) addMeter(st, sideIdx, 3);
    if (hasAssist(u, 'vessel-of-the-saint') && u.hp < u.maxHp) healUnit(st, u, u.maxHp * 0.05);
    if (hasAssist(u, 'meditation') && removeDebuffs(st, u, 1)) log(st, `${SN(u)}: ${name(u)} clears a debuff.`);
    if (hasAssist(u, 'medea')) {
      const hurt = [u, ...neighbors(st, u)].filter((x) => x.hp < x.maxHp && !x.ko);
      if (hurt.length) { step(st, 'assist', u, SN(u)); hurt.forEach((x) => healUnit(st, x, x.maxHp * 0.05)); log(st, `${SN(u)} mends Medea and the allies beside her.`); endStep(st); }
    }
  }
  if (st.mode === 'pve' && side.isCpu) for (const u of fieldUnits(st, sideIdx)) u.gauge = Math.min(PVE_GAUGE, u.gauge + 1);
  cleanup(st);
}

function enterFromBench(st, s, col) {
  const side = st.sides[s];
  const nextUid = side.bench.find((b) => !side.units[b].ko);
  if (!nextUid) return;
  side.bench = side.bench.filter((b) => b !== nextUid);
  side.slots[col] = nextUid;
  if (st.cur) endStep(st);
  step(st, 'effect', side.units[nextUid], 'Enters from the bench');
  log(st, `${name(side.units[nextUid])} joins the battle (lane ${col + 1})!`);
  ev(st, { t: 'enter', uid: nextUid });
  endStep(st);
}

function cleanup(st) {
  for (let s = 0; s < 2; s++) {
    const side = st.sides[s];
    side.stacks = side.stacks || {};
    for (const [b, ps] of Object.entries(side.stacks)) {
      const alive = ps.filter((p) => side.units[p] && !side.units[p].ko);
      const lead = side.units[b];
      if (!lead || lead.ko) {
        delete side.stacks[b];
        const c = side.slots.indexOf(b);
        if (alive.length && c >= 0) {
          side.slots[c] = alive[0];
          if (alive.length > 1) side.stacks[alive[0]] = alive.slice(1);
          log(st, `${name(side.units[alive[0]])} takes over the lane.`);
        }
      } else if (alive.length) side.stacks[b] = alive; else delete side.stacks[b];
    }
    for (let c = 0; c < COLS; c++) {
      const uid = side.slots[c];
      if (uid && side.units[uid].ko) {
        side.slots[c] = null;
        if (fieldUnits(st, s).length < 3) enterFromBench(st, s, c);
      }
    }
    while (fieldUnits(st, s).length < 3 && side.bench.some((b) => !side.units[b].ko)) {
      const start = st.lastKoCol && st.lastKoCol[s] != null ? st.lastKoCol[s] : 0;
      let col = -1;
      for (let i = 0; i < COLS; i++) { const c = (start + i) % COLS; if (!side.slots[c]) { col = c; break; } }
      if (col < 0) break;
      enterFromBench(st, s, col);
    }
    side.bench = side.bench.filter((b) => !side.units[b].ko);
  }
  const dead = [0, 1].map((s) => allAlive(st, s).length === 0);
  if (dead[0] || dead[1]) {
    if (st.mode === 'pve' && dead[1] && !dead[0] && st.wave < st.waves) { if (st.cur) endStep(st); spawnWave(st); return; }
    if (st.phase === 'over') return;
    st.phase = 'over';
    st.winner = dead[0] && dead[1] ? -1 : dead[0] ? 1 : 0;
    if (st.cur) endStep(st);
    step(st, 'info', null, 'Battle over');
    log(st, st.winner === -1 ? 'Draw!' : `Battle over! ${st.mode === 'pve' && st.winner === 0 ? 'You cleared all waves!' : st.sides[st.winner].name + ' wins!'}`);
    endStep(st);
  }
}

// ---------- plan validation & resolution ----------
// plan: { ops: [{type:'move', uid, col} | {type:'swap', uid, benchUid} | {type:'join', uid, base} | {type:'disband', uid, col}],
//         actions: { uid: {type:'attack'|'skill'|'final', choice?} } } — choice on 'final' is the Overcharge ('100%'|'200%'|'300%')
function applyOps(st, sideIdx, ops) {
  const side = st.sides[sideIdx];
  let swapped = false;
  const moved = [];
  for (const op of ops || []) {
    const u = side.units[op.uid];
    if (!u || u.ko || !onField(st, u)) throw new Error('Pick a servant on the field.');
    const stacked = leaderOf(st, u);
    if (op.type === 'join') {
      const base = side.units[op.base];
      if (stacked) throw new Error(`${name(u)} is already in a chain.`);
      if (side.stacks[u.uid] && side.stacks[u.uid].length) throw new Error(`${name(u)} is leading a chain and can't join another.`);
      if (!base || base.ko || base === u || side.slots.indexOf(base.uid) < 0) throw new Error('Pick a chain leader on the field.');
      if (blockedReason(base)) throw new Error(`${name(base)} ${blockedReason(base)} and can't lead a chain.`);
      if (has(u, 'charm')) throw new Error(`${name(u)} is Charmed and can't move.`);
      const cap = F(base).arrows.length === 1 ? 2 : F(base).arrows.length === 2 ? 1 : 0;
      if (!cap) throw new Error('3-arrow servants can only join a chain, not lead one.');
      const cur = side.stacks[base.uid] || [];
      if (cur.length >= cap) throw new Error(`${name(base)} can only take ${cap} partner${cap > 1 ? 's' : ''}.`);
      side.slots[side.slots.indexOf(u.uid)] = null;
      side.stacks[base.uid] = [...cur, u.uid];
      moved.push(u.uid);
      continue;
    }
    if (op.type === 'disband') {
      if (!stacked) throw new Error(`${name(u)} isn't in a chain.`);
      const to = op.col;
      if (!(Number.isInteger(to) && to >= 0 && to < COLS) || side.slots[to]) throw new Error('Pick an empty lane to break the chain into.');
      side.stacks[stacked.uid] = side.stacks[stacked.uid].filter((x) => x !== u.uid);
      if (!side.stacks[stacked.uid].length) delete side.stacks[stacked.uid];
      side.slots[to] = u.uid;
      moved.push(u.uid);
      continue;
    }
    if (stacked) throw new Error(`${name(u)} is in a chain — break it first.`);
    if (op.type === 'move') {
      const to = op.col;
      if (!(Number.isInteger(to) && to >= 0 && to < COLS)) throw new Error('Bad lane.');
      if (has(u, 'charm')) throw new Error(`${name(u)} is Charmed and can't move.`);
      const from = colOf(st, u);
      if (from === to) continue;
      const other = side.slots[to] ? side.units[side.slots[to]] : null;
      if (other && has(other, 'charm')) throw new Error(`${name(other)} is Charmed and can't move.`);
      side.slots[to] = u.uid; side.slots[from] = other ? other.uid : null;
      moved.push(u.uid); if (other) moved.push(other.uid);
    } else if (op.type === 'swap') {
      if (swapped || side.swapCd > 0) throw new Error(`Swap is on cooldown (${side.swapCd}).`);
      if (side.stacks[u.uid] && side.stacks[u.uid].length) throw new Error(`${name(u)} is leading a chain — break it first.`);
      const b = side.units[op.benchUid];
      if (!b || b.ko || !side.bench.includes(b.uid)) throw new Error('Pick a servant on the bench.');
      if (has(u, 'charm')) throw new Error(`${name(u)} is Charmed and can't move.`);
      side.slots[colOf(st, u)] = b.uid;
      side.bench = side.bench.map((x) => (x === b.uid ? u.uid : x));
      side.swapCd = 6; swapped = { out: u.uid, in: b.uid };
      moved.push(b.uid);
    } else throw new Error('Bad move.');
  }
  return { moved: [...new Set(moved)], swapped };
}

const OC_CHOICES = ['100%', '200%', '300%'];
function validateActions(st, sideIdx, actions) {
  const side = st.sides[sideIdx];
  const out = {};
  const field = fieldUnits(st, sideIdx);
  let cost = 0;
  for (const u of field) {
    if (leaderOf(st, u)) { out[u.uid] = { type: 'combo' }; continue; }
    const a = (actions && actions[u.uid]) || { type: 'attack' };
    const type = ['attack', 'skill', 'final'].includes(a.type) ? a.type : 'attack';
    if (type !== 'attack' && (side.stacks[u.uid] || []).length) throw new Error(`${name(u)} is leading a chain and can only attack — break the chain first.`);
    if (type === 'skill') {
      if (u.cd > 0) throw new Error(`${F(u).skill.name} is on cooldown (${u.cd}).`);
      out[u.uid] = { type, choice: null };
    } else if (type === 'final') {
      if (u.fsCd > 0) throw new Error(`${name(u)} used its NP last turn.`);
      if (has(u, 'npseal')) throw new Error(`${name(u)} is NP Sealed.`);
      const choice = OC_CHOICES.includes(a.choice) ? a.choice : '100%';
      cost += parseInt(choice, 10);
      out[u.uid] = { type, choice };
    } else out[u.uid] = { type: 'attack' };
  }
  const free = st.mode === 'pve' && side.isCpu;
  if (!free && cost > side.meter) throw new Error('Not enough NP gauge for that.');
  for (const ps of Object.values(side.stacks || {})) for (const p of ps) out[p] = { type: 'combo' };
  return { actions: out, cost: free ? 0 : cost, free };
}

function leaderAct(st, sideIdx, u) {
  const side = st.sides[sideIdx];
  const act = side.actions[u.uid] || { type: 'attack' };
  delete side.actions[u.uid];
  const freeFs = st.mode === 'pve' && side.isCpu;
  const refund = () => { if (act.type === 'final' && !freeFs) { addMeter(st, sideIdx, parseInt(act.choice, 10) || 100); log(st, 'The NP gauge is refunded.'); } };
  const why = blockedReason(u);
  if (why) {
    step(st, 'info', u, why);
    log(st, `${name(u)} ${why} and can't act.`); ev(st, { t: 'miss', uid: u.uid });
    stats(st, u).lostTurns++;
    refund();
    endStep(st); return null;
  }
  if (act.type === 'final' && has(u, 'npseal')) { step(st, 'info', u, 'NP Sealed'); log(st, `${name(u)} is NP Sealed.`); refund(); endStep(st); act.type = 'attack'; }
  if (act.type === 'final') {
    const oc = Math.max(1, Math.min(3, Math.round((parseInt(act.choice, 10) || 100) / 100)));
    // BB's C.C.C. rewrites the first enemy NP
    const bb = fieldUnits(st, 1 - sideIdx).find((x) => hasAssist(x, 'bb') && !x.bondUsed);
    step(st, 'final', u, F(u).final.name + (oc > 1 ? ` (Overcharge ${oc * 100}%)` : ''));
    log(st, `NOBLE PHANTASM! ${name(u)} — ${F(u).final.name}!`);
    stats(st, u).fs++;
    u.fsCd = FS_COOLDOWN;
    if (freeFs) u.gauge = 0;
    for (const x of allAlive(st, 1 - sideIdx)) if (hasAssist(x, 'emiya') && x.stacks < 0.4) x.stacks = Math.min(0.4, x.stacks + 0.1);
    if (bb) { bb.bondUsed = true; log(st, `${SN(bb)}! BB rewrites the scene — ${F(u).final.name} is cancelled.`); ev(st, { t: 'block', uid: u.uid }); endStep(st); cleanup(st); return null; }
    noblePhantasm(st, u, oc);
    if (hasAssist(u, 'the-black-grail') && !u.ko) { const r = Math.round(u.maxHp * 0.1); u.hp = Math.max(1, u.hp - r); ev(st, { t: 'dmg', uid: u.uid, n: r }); log(st, `${SN(u)} drains ${name(u)} for ${r}.`); }
    endStep(st);
    cleanup(st);
    return null;
  }
  let pat;
  if (act.type === 'skill' && !has(u, 'skillseal')) {
    const sk = F(u).skill;
    pat = unitPattern(st, u, act);
    step(st, 'skill', u, sk.name, { skillKind: sk.kind });
    log(st, `${name(u)} uses ${sk.name}!`);
    stats(st, u).skills++;
    SKILL_FN[u.fid](st, u, pat);
    u.cd = sk.cd - (hasAssist(u, 'astolfo') ? 1 : 0);
    if (hasAssist(u, 'robin-hood') && !u.ko) { u.guards.push('evadeAll'); log(st, `${SN(u)}: Robin slips out of sight.`); }
    endStep(st);
    cleanup(st);
    if (sk.kind !== 'Attack') return null;
  } else {
    if (act.type === 'skill') { step(st, 'info', u, 'Skill Sealed'); log(st, `${name(u)} is Skill Sealed — normal attack instead.`); endStep(st); }
    pat = unitPattern(st, u, { type: 'attack' });
    step(st, 'attack', u, 'Attack');
    performAttack(st, u, u, pat);
    endStep(st);
    cleanup(st);
  }
  return pat;
}

function resolveLane(st, sideIdx, u) {
  const side = st.sides[sideIdx];
  const partners = ((side.stacks || {})[u.uid] || []).slice();
  let pat = leaderAct(st, sideIdx, u);
  for (const pid of partners) {
    const p = side.units[pid];
    if (st.newWave) break;
    if (!p || p.ko || st.phase === 'over' || !onField(st, p)) continue;
    const lead = leaderOf(st, p) || p;
    if (!pat || pat.none || u.ko) pat = unitPattern(st, lead, { type: 'attack' });
    const pw = blockedReason(p);
    if (pw) { step(st, 'info', p, pw); log(st, `${name(p)} ${pw} and misses the chain.`); stats(st, p).lostTurns++; endStep(st); continue; }
    step(st, 'combo', p, `Chain with ${name(lead)}`, { base: lead.uid });
    log(st, `Chain! ${name(p)} follows up for ${name(lead)} as a ${clsOf(lead)}.`);
    performAttack(st, p, lead, pat);
    endStep(st);
    cleanup(st);
  }
}

function lock(st0, sideIdx, plan) {
  if (st0.phase !== 'plan') return { error: 'The battle is over.' };
  if (st0.active !== sideIdx) return { error: 'It isn\'t your turn.' };
  const st = clone(st0);
  st.timeline = []; st.cur = null;
  CUR = st;
  const side = st.sides[sideIdx];
  try {
    const { moved, swapped } = applyOps(st, sideIdx, plan && plan.ops);
    const { actions, cost } = validateActions(st, sideIdx, plan && plan.actions);
    side.actions = actions;
    side.meter -= cost;
    step(st, 'move', null, `${side.name} moves`, { side: sideIdx, moved, swapped: swapped || null });
    if (swapped) log(st, `${side.name} swaps ${name(side.units[swapped.out])} out for ${name(side.units[swapped.in])}.`);
    endStep(st);
    for (const uid of moved) {
      const m = side.units[uid];
      if (!m || m.ko) continue;
      m.movedThisTurn = true;
      if (hasAssist(m, 'atalanta') && onField(st, m)) { m.guards.push('evade'); step(st, 'assist', m, SN(m)); log(st, `${SN(m)}: Atalanta is ready to evade.`); ev(st, { t: 'status', uid: m.uid, s: 'evade' }); endStep(st); }
    }
    cleanup(st);
    const order = side.slots.slice();
    for (let c = 0; c < COLS && st.phase === 'plan'; c++) {
      if (st.newWave) break;
      const u = order[c] && side.units[order[c]];
      if (!u || u.ko || !onField(st, u)) continue;
      resolveLane(st, sideIdx, u);
    }
    if (st.phase === 'plan') endTurn(st);
  } catch (e) {
    CUR = null;
    return { error: e.message };
  }
  if (st.cur) endStep(st);
  CUR = null; delete st.spPending;
  return { state: st };
}

function endTurn(st) {
  const sideIdx = st.active, side = st.sides[sideIdx];
  for (const u of allAlive(st, sideIdx)) {
    if (u.cd > 0) u.cd--;
    if (u.fsCd > 0) u.fsCd--;
    for (const k of Object.keys(u.statuses)) {
      u.statuses[k]--;
      if (u.statuses[k] <= 0) { delete u.statuses[k]; if (k === 'broken') u.breakCount = F(u).break; }
    }
    u.mods = u.mods.map((m) => ({ ...m, turns: m.turns - 1 })).filter((m) => m.turns > 0);
  }
  if (side.swapCd > 0) side.swapCd--;
  side.actions = {};
  cleanup(st);
  if (st.phase === 'over') return;
  if (st.newWave) { st.newWave = false; st.active = 0; } else st.active = 1 - st.active;
  st.turn++;
  if (st.turn > TURN_LIMIT) { // stalemate guard (e.g. nothing left that can hurt an immune Heracles)
    st.phase = 'over'; st.winner = -1;
    step(st, 'info', null, 'Battle over');
    log(st, `Turn limit (${TURN_LIMIT}) reached — draw.`);
    endStep(st);
    return;
  }
  startTurn(st);
}

// ---------- CPU ----------
function scorePlacement(st, sideIdx, placement) {
  const enemy = 1 - sideIdx;
  const eUnits = fieldUnits(st, enemy).map((e) => ({ u: e, c: colOf(st, e) }));
  const mine = Object.entries(placement).map(([uid, c]) => ({ u: st.sides[sideIdx].units[uid], c }));
  const occ = (list, c) => list.find((x) => x.c === c);
  let score = 0;
  for (const { u, c } of mine) {
    for (const a of F(u).arrows) {
      const t = occ(eUnits, c + OFF[a]);
      if (!t) continue;
      let s = affinityMult(st, u, t.u);
      if (DIR[a] === F(t.u).weak) s += 0.6;
      if (t.u.hp < t.u.maxHp * 0.3) s += 0.4;
      score += s;
    }
  }
  for (const { u: e, c } of eUnits) {
    for (const a of F(e).arrows) {
      const t = occ(mine, c + OFF[a]);
      if (!t) continue;
      let s = 0.8 * affinityMult(st, e, t.u);
      if (DIR[a] === F(t.u).weak) s += 0.5;
      score -= s * (t.u.hp < t.u.maxHp * 0.3 ? 1.5 : 1);
    }
  }
  return score + rnd() * 0.3;
}

function cpuPlan(st, sideIdx) {
  const side = st.sides[sideIdx];
  const units = fieldUnits(st, sideIdx);
  const movable = units.filter((u) => !has(u, 'charm'));
  const fixedCols = units.filter((u) => has(u, 'charm')).map((u) => colOf(st, u));
  const free = [0, 1, 2, 3, 4].filter((c) => !fixedCols.includes(c));
  let best = null, bestScore = -Infinity;
  const perm = (cur, used) => {
    if (cur.length === movable.length) {
      const pl = {};
      movable.forEach((u, i) => { pl[u.uid] = cur[i]; });
      units.filter((u) => has(u, 'charm')).forEach((u) => { pl[u.uid] = colOf(st, u); });
      const s = scorePlacement(st, sideIdx, pl);
      if (s > bestScore) { bestScore = s; best = pl; }
      return;
    }
    for (const c of free) if (!used.has(c)) { used.add(c); cur.push(c); perm(cur, used); cur.pop(); used.delete(c); }
  };
  perm([], new Set());
  const ops = [];
  if (best) {
    const slots = side.slots.slice();
    for (const u of movable) {
      const to = best[u.uid], from = slots.indexOf(u.uid);
      if (to === from) continue;
      ops.push({ type: 'move', uid: u.uid, col: to });
      const other = slots[to]; slots[to] = u.uid; slots[from] = other;
    }
  }
  const actions = {};
  const pveCpu = st.mode === 'pve' && side.isCpu;
  let meter = side.meter;
  for (const u of shuffle(units)) {
    const sk = F(u).skill;
    if (has(u, 'npseal')) { /* no NP */ } else if (pveCpu && u.gauge >= PVE_GAUGE) { actions[u.uid] = { type: 'final', choice: '100%' }; continue; }
    else if (!pveCpu && meter >= METER.fs && u.fsCd === 0 && rnd() < 0.7) {
      const oc = meter >= 300 && rnd() < 0.25 ? 3 : meter >= 200 && rnd() < 0.25 ? 2 : 1;
      actions[u.uid] = { type: 'final', choice: `${oc * 100}%` }; meter -= oc * 100; continue;
    }
    if (u.cd === 0 && rnd() < (sk.kind === 'Support' ? 0.5 : 0.75)) actions[u.uid] = { type: 'skill', choice: null };
  }
  return { ops, actions };
}

function runCpu(st, sideIdx) {
  const r = lock(st, sideIdx, cpuPlan(st, sideIdx));
  if (r.state) return r.state;
  return lock(st, sideIdx, { ops: [], actions: {} }).state || st;
}

module.exports = { newGame, lock, runCpu, cpuPlan, validateTeam, randomTeam, COLS, METER, FS_COOLDOWN, BOSSES: {} };
