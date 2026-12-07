// Game data for FGO-IF. Servant rows live in ./servants.js (generated from the "FGO-IF Servant Kits" Sheet).
// Stats are on the Sheet's scale; HP is multiplied by HP_SCALE in battle.
const ROWS = require('./servants');
const CES = require('./ces');
const CE_COST = { 5: 12, 4: 9, 3: 5, 2: 3, 1: 1 }; // FGO CE costs by rarity (count toward team cost)

const HP_SCALE = 10;

// Team cost: servants and CEs cost what they do in FGO (by rarity), and a team of up to 6 servants with their CEs
// must fit under TEAM_COST.
const COST_BY_RARITY = { 5: 16, 4: 12, 3: 7, 2: 4, 1: 3, 0: 4 }; // 0★ = Angra Mainyu, cost 4 in FGO
const TEAM_COST = 115;

const { ALL_CLASSES, CLASS_BASE, AFFINITY } = require('./affinity');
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
    id: r.id, name: r.name, type: r.cls, series: r.cls, rarity: r.rarity, cost: COST_BY_RARITY[r.rarity], no: r.no, noLabel: String(r.no),
    art: r.art.replace(/\.[^.]+$/, ''), img: r.art,
    dmg: r.dmg, npCard: r.np, deck: r.deck, hits: r.hits, npHits: r.npHits,
    arrows: r.arrows.split(' '), hp: r.hp, atk: r.atk, def: r.df, crit: r.crit, deathRate: r.deathRate, starGen: r.starGen, starAbsorb: r.starAbsorb,
    weak: r.weak, break: r.brk, traits: r.traits,
    skill: { name: sName, cd: sCd, startCd: sStart, text: sText, choices: null, kind: sKind, shape: sShape || null },
    final: { name: npName, text: npText, shape: npShape },
    bond: r.bond.id,
    skins: [], defaultSkin: 'Default',
  };
  const b = r.bond;
  assists[b.id] = {
    id: b.id, art: b.id, img: b.img, name: b.name, servant: r.id, servantName: r.name, bond: true, rarity: 4, fgoCost: 9,
    series: r.name, type: r.cls, effect: r.id, trigger: 'Passive', effectText: b.text, skillName: b.skillName, bonus: '', no: r.no,
    hp: 0, atk: 0, def: 0, crit: 0, deathRate: 0,
  };
}

// regular CEs (images: public/images/ces/<id>.png|webp)
{
  const fs = require('fs'), path = require('path');
  let files = [];
  try { files = fs.readdirSync(path.join(__dirname, '..', 'public', 'images', 'ces')); } catch (e) { /* none */ }
  CES.forEach(([id, name, rarity, skillName, text], i) => {
    assists[id] = {
      id, art: id, img: files.find((f) => f.replace(/\.[^.]+$/, '') === id) || null, name, servant: null, servantName: null, bond: false,
      rarity, fgoCost: CE_COST[rarity], series: 'CE', type: 'CE', effect: id, trigger: 'Passive', effectText: text, skillName, bonus: '', no: 1000 + i,
      hp: 0, atk: 0, def: 0, crit: 0, deathRate: 0,
    };
  });
}

const statuses = {};
for (const [id, s] of Object.entries(STATUSES)) statuses[id] = { id, name: s[0], text: s[1], turns: s[2] };

const TYPE_BONUS = 1;
function formOf(fid) { return fighters[fid]; }

module.exports = { fighters, assists, statuses, bosses: {}, HP_SCALE, TEAM_COST, TYPE_BONUS, AFFINITY, CLASS_BASE, ALL_CLASSES, CLASSES, formOf };
