// Class affinity — mirrors the Affinity tab of the Sheet (from Tim's affinity.xlsx).
// CLASS_BASE: damage multiplier every attack of that class gets. AFFINITY[attacker][defender]: damage multiplier (missing = 1).
const ALL_CLASSES = ["Shielder", "Saber", "Archer", "Lancer", "Rider", "Caster", "Assassin", "Berserker", "Ruler", "Avenger", "Moon Cancer", "Alter Ego", "Foreigner", "Pretender", "Beast-D", "Beast-S", "Beast-U"];
const CLASS_BASE = {"Shielder": 1, "Saber": 1, "Archer": 0.95, "Lancer": 1.05, "Rider": 1, "Caster": 0.9, "Assassin": 0.9, "Berserker": 1.1, "Ruler": 1.1, "Avenger": 1.1, "Moon Cancer": 1, "Alter Ego": 1, "Foreigner": 1, "Pretender": 1, "Beast-D": 1, "Beast-S": 1, "Beast-U": 1};
const AFFINITY = {
  "Shielder": {},
  "Saber": {"Archer": 0.5, "Lancer": 2, "Berserker": 2, "Ruler": 0.5, "Beast-D": 0.5, "Beast-U": 0.5},
  "Archer": {"Saber": 2, "Lancer": 0.5, "Berserker": 2, "Ruler": 0.5, "Beast-D": 0.5, "Beast-U": 0.5},
  "Lancer": {"Saber": 0.5, "Archer": 2, "Berserker": 2, "Ruler": 0.5, "Beast-D": 0.5, "Beast-U": 0.5},
  "Rider": {"Caster": 2, "Assassin": 0.5, "Berserker": 2, "Ruler": 0.5, "Beast-D": 0.5, "Beast-U": 0.5},
  "Caster": {"Rider": 0.5, "Assassin": 2, "Berserker": 2, "Ruler": 0.5, "Beast-D": 0.5, "Beast-U": 0.5},
  "Assassin": {"Rider": 2, "Caster": 0.5, "Berserker": 2, "Ruler": 0.5, "Beast-D": 0.5, "Beast-U": 0.5},
  "Berserker": {"Saber": 1.5, "Archer": 1.5, "Lancer": 1.5, "Rider": 1.5, "Caster": 1.5, "Assassin": 1.5, "Berserker": 1.5, "Ruler": 1.5, "Avenger": 1.5, "Moon Cancer": 1.5, "Alter Ego": 1.5, "Foreigner": 0.5, "Pretender": 1.5, "Beast-D": 0.5, "Beast-U": 1.5},
  "Ruler": {"Berserker": 2, "Avenger": 0.5, "Moon Cancer": 2, "Beast-D": 2, "Beast-S": 0.5},
  "Avenger": {"Berserker": 2, "Ruler": 2, "Moon Cancer": 0.5, "Beast-D": 2, "Beast-S": 2, "Beast-U": 2},
  "Moon Cancer": {"Berserker": 2, "Ruler": 0.5, "Avenger": 2, "Beast-D": 2, "Beast-S": 0.5, "Beast-U": 0.5},
  "Alter Ego": {"Saber": 0.5, "Archer": 0.5, "Lancer": 0.5, "Rider": 1.5, "Caster": 1.5, "Assassin": 1.5, "Berserker": 2, "Foreigner": 2, "Pretender": 0.5, "Beast-D": 2, "Beast-S": 0.5},
  "Foreigner": {"Berserker": 2, "Alter Ego": 0.5, "Foreigner": 2, "Pretender": 2, "Beast-D": 2, "Beast-S": 0.5, "Beast-U": 2},
  "Pretender": {"Saber": 1.5, "Archer": 1.5, "Lancer": 1.5, "Rider": 0.5, "Caster": 0.5, "Assassin": 0.5, "Berserker": 2, "Alter Ego": 2, "Foreigner": 0.5, "Beast-D": 2, "Beast-S": 0.5},
  "Beast-D": {"Saber": 1.5, "Archer": 1.5, "Lancer": 1.5, "Rider": 1.5, "Caster": 1.5, "Assassin": 1.5, "Berserker": 2, "Ruler": 0.5, "Avenger": 0.5, "Moon Cancer": 0.5, "Alter Ego": 0.5, "Foreigner": 0.5, "Pretender": 0.5},
  "Beast-S": {"Ruler": 1.5, "Avenger": 0.5, "Moon Cancer": 1.5, "Alter Ego": 1.5, "Foreigner": 1.5, "Pretender": 1.5},
  "Beast-U": {"Berserker": 2, "Avenger": 0.5, "Moon Cancer": 2, "Foreigner": 2},
};
module.exports = { ALL_CLASSES, CLASS_BASE, AFFINITY };
