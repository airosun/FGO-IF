# FGO IF

A Toaru IF (A Certain Magical Index: Imaginary Fest)-style lane battler with Fate/Grand Order servants, built on the SSBU IF engine.

- 5 lanes per side, 3 servants on the field + up to 3 on the bench
- Plan your turn (moves, bench swap, one action per servant: Attack / Skill / Noble Phantasm / Chain), then Lock in
- Playback shows all movement first, then each lane 1 → 5 acts one at a time
- Stats: HP, ATK, DEF, Crit % (from FGO star generation + star absorption) and Death % (FGO death rate, multiplies instant-death chances)
- Card types: each servant attacks with the card it has most of in its FGO deck (ties go to its NP card).
  No card bonus on its own (card buffs still apply); a chain of all one card gets Buster ×1.2 damage, Arts +3% gauge per hit, or Quick +20% crit
- One shared team NP gauge (max 300%). An NP costs 100% (Overcharge: 200% / 300%), and that servant can't fire another on its next turn
- One signature skill per servant (Attack skills are the attack; Support skills replace it)
- FGO class affinity (×1.5 / ×0.75, Berserkers deal and take ×2)
- Chains: a partner stacks on a leader's lane, keeps its own card type and takes on the leader's class affinity
- Team cost: servants (16/12/7/4/3 by rarity) and CEs (12/9/5/3/1, Bond CEs 9) cost what they do in FGO; teams are exactly 6 servants each with a CE, total ≤ 115 (`TEAM_COST` in src/data.js)
- CEs: one CE per servant: one of 30 regular CEs from FGO-Brawl (src/ces.js, each once per team, FGO rarity and cost) or its own Bond CE
- PvP rooms (4-letter code) and PvE vs CPU (3 waves; CPU servants fire their NP when their gauge fills)

Design data lives in the "FGO-IF Servant Kits" Sheet and is mirrored in `src/servants.js` (stats, kits, Bond CEs).
Decks and hit counts are the real JP values from Atlas Academy.

## Run

```
npm install
npm start        # http://localhost:3000
npm run sim      # CPU-vs-CPU balance sim (win %, damage, stuns landed)
node test/kits.test.js
```

Deploys to Render with `render.yaml` (free web service).

## Images
- Servant cards: `public/images/cards/` (from FGO-Brawl)
- Bond CEs: `public/images/ces/<bond CE id>.png|webp`
- Class icons: `public/images/classes/`

## Sprite Studio key
Saving in the Studio needs the `STUDIO_KEY` environment variable (set it in Render → Environment). Without it the Studio is view-only.
With `DATABASE_URL` (a Neon Postgres URL) set, Studio edits survive restarts.
