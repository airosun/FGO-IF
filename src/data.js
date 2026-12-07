// Game data for FGO-IF. Servant rows live in ./servants.js (generated from the "FGO-IF Servant Kits" Sheet).
// Stats are on the Sheet's scale; HP is multiplied by HP_SCALE in battle.
const ROWS = require('./servants');

const HP_SCALE = 10;

// Class affinity, same two-way chart as FGO-Brawl: AFFINITY[attacker][defender] = bonus.
// +50 → ×1.5, +100 → ×2, −50 → ×0.75 (see affinityMult in the engine).
const AFFINITY = {
  Saber: { Lancer: 50, Berserker: 100, Archer: -50, Ruler: -50 },
  Archer: { Saber: 50, Berserker: 100, Lancer: -50, Ruler: -50 },
  Lancer: { Archer: 50, Berserker: 100, Saber: -50, Ruler: -50 },
  Rider: { Caster: 50, Berserker: 100, Assassin: -50, Ruler: -50 },
  Caster: { Assassin: 50, Berserker: 100, Rider: -50, Ruler: -50 },
  Assassin: { Rider: 50, Berserker: 100, Caster: -50, Ruler: -50 },
  Berserker: { Saber: 100, Archer: 100, Lancer: 100, Rider: 100, Caster: 100, Assassin: 100, Berserker: 100, Ruler: 100, Avenger: 100, 'Moon Cancer': 100, 'Alter Ego': 100 },
  Ruler: { 'Moon Cancer': 50, Berserker: 100, Avenger: -50 },
  Avenger: { Ruler: 50, Berserker: 100, 'Moon Cancer': -50 },
  'Moon Cancer': { Avenger: 50, Berserker: 100, Ruler: -50 },
  'Alter Ego': { Rider: 50, Caster: 50, Assassin: 50, Berserker: 100, Saber: -50, Archer: -50, Lancer: -50 },
};
const CLASSES = ['Saber', 'Archer', 'Lancer', 'Rider', 'Caster', 'Assassin', 'Berserker', 'Ruler', 'Avenger', 'Moon Cancer', 'Alter Ego'];

const STATUSES = {
  stun: ['Stun', 'Can\'t act (no attack, skill or NP).', 1],
  charm: ['Charm', 'Can\'t act or move, and can\'t lead a chain.', 1],
  skillseal: ['Skill Seal', 'Can\'t use its skill.', 1],
  npseal: ['NP Seal', 'Can\'t use its Noble Phantasm.', 1],
  burn: ['Burn', 'Takes 5% max HP at the start of each of its turns.', 2],
  poison: ['Poison', 'Takes 8% max HP at the start of each of its turns.', 3],
  curse: ['Curse', 'Takes the stated % of max HP at the start of each of its turns.', 2],
  bleed: ['Bleed', 'Takes 5% max HP each time it attacks.', 3],
  noheal: ['Heal Block', 'Can\'t be healed.', 3],
  broken: ['Broken', 'Can\'t act and takes 30% more damage; stays broken through its next turn.', 1],
};

const fighters = {};
const assists = {}; // Bond CEs (kept under the internal name "assists")
for (const r of ROWS) {
  const [sName, sKind, sCd, sStart, sText, sShape] = r.skill;
  const [npName, npShape, npText] = r.final;
  fighters[r.id] = {
    id: r.id, name: r.name, type: r.cls, series: r.cls, rarity: r.rarity, no: r.no, noLabel: String(r.no),
    art: r.art.replace(/\.[^.]+$/, ''), img: r.art,
    dmg: r.dmg, npCard: r.np, deck: r.deck, hits: r.hits, npHits: r.npHits,
    arrows: r.arrows.split(' '), hp: r.hp, buster: r.buster, arts: r.arts, quick: r.quick, def: r.df,
    weak: r.weak, break: r.brk, traits: r.traits,
    skill: { name: sName, cd: sCd, startCd: sStart, text: sText, choices: null, kind: sKind, shape: sShape || null },
    final: { name: npName, text: npText, shape: npShape },
    bond: r.bond.id,
    skins: [], defaultSkin: 'Default',
  };
  const b = r.bond;
  assists[b.id] = {
    id: b.id, art: b.id, img: b.img, name: b.name, servant: r.id, servantName: r.name,
    series: r.name, type: r.cls, effect: r.id, trigger: 'Passive', effectText: b.text, skillName: b.skillName, bonus: '', no: r.no,
    hp: 0, buster: 0, arts: 0, quick: 0, def: 0,
  };
}

const statuses = {};
for (const [id, s] of Object.entries(STATUSES)) statuses[id] = { id, name: s[0], text: s[1], turns: s[2] };

const TYPE_BONUS = 1;
function formOf(fid) { return fighters[fid]; }

module.exports = { fighters, assists, statuses, bosses: {}, HP_SCALE, TYPE_BONUS, AFFINITY, CLASSES, formOf };
