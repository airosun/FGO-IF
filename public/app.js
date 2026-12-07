/* FGO IF client — planning + timeline playback */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const socket = io();
const { pattern, OFF } = window.Patterns;

let DATA = null;
let room = null, you = 0;
let view = null; // what's on screen (updated step by step during playback)
let queue = [], playing = false, seenKey = '';
let team = [], focusF = null;
let sel = null, mode = null, inspect = null; // mode: move | swap | combo | choice
let plan = null;
// list order everywhere: Smash number ("no") or name ("name")
let sortBy = localStorage.getItem('fgoif-sort') === 'name' ? 'name' : 'no';
const bySort = (a, b) => (sortBy === 'name' ? a.name.localeCompare(b.name) : (a.no ?? 9999) - (b.no ?? 9999) || a.name.localeCompare(b.name));
function setSort(v) {
  sortBy = v; localStorage.setItem('fgoif-sort', v);
  document.querySelectorAll('.sortSeg button').forEach((b) => b.classList.toggle('on', b.dataset.sort === sortBy));
  rerenderAll();
}
const noTag = (x) => (x.no != null ? `<span class="noTag">#${x.noLabel || x.no}</span>` : '');
let spot = null; // uids in the spotlight while a step plays
let speed = Number(localStorage.getItem('fgoif-speed') || 1);

// Animation names per fighter action can be set here later, e.g. ANIMS['marth.skill'] = 'slash'.
// Built-in types: slash, shot, burst, ring. Defaults: physical → slash, special → shot, support → ring.
const ANIMS = {};

const token = localStorage.getItem('fgoif-token') || (() => { const t = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('fgoif-token', t); return t; })();
$('#name').value = localStorage.getItem('fgoif-name') || '';

const ICON_ME = { L: '↖', F: '↑', R: '↗' };
const ICON_EN = { L: '↙', F: '↓', R: '↘' };
const STATUS_SHORT = { burn: 'Burn', poison: 'Psn', bleed: 'Bleed', curse: 'Curse', stun: 'Stun', charm: 'Charm', skillseal: 'Seal', npseal: 'NP Seal', noheal: 'NoHeal', broken: 'Break' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms * speed));

const tk = (c) => String(c || '').replace(/\s+/g, '');
// class icon (images/classes/<class>.png); the three Beasts share one icon
const ci = (c) => `<img class="cicon" src="images/classes/${String(c || '').toLowerCase().replace(/^beast.*/, 'beast').replace(/\s+/g, '-')}.png" alt="${esc(c)}" title="${esc(c)}">`;
// rarity stars: 5/4 gold, 3 silver, 2/1 bronze, 0 black
const starsHTML = (r) => `<span class="stars ${r >= 4 ? 'gold' : r === 3 ? 'silver' : r >= 1 ? 'bronze' : 'black'}">${r ? '★'.repeat(r) : '★'}</span>`;
const CARD_CLS = { Buster: 'ctB', Arts: 'ctA', Quick: 'ctQ' };
const cardChip = (c, label) => `<span class="chip cardc ${CARD_CLS[c] || ''}">${label ? esc(label) + ': ' : ''}${esc(c)}</span>`;
const cardWord = (c) => `<b class="cw ${CARD_CLS[c] || ''}">${esc(c)}</b>`;
function initials(n) { return n.split(/\s+/).map((w) => w[0]).join('').slice(0, 2); }
// sprite focus (set in the Studio): zoom toward a point of the image
let FOCUS = {};
// z >= 1 zooms in on a cover-cropped image; z < 1 zooms out from the whole image (fit inside),
// where k = how much bigger "cover" is than "fit inside" for that image, so z = 1 looks the same either way.
function focusCSS(key, f) {
  if (!f) return '';
  const spirit = key.startsWith('spirit:') || key.startsWith('bosses/'); // these fit inside their frame by default
  if (!spirit && f.z < 1) return `object-fit:contain;object-position:${f.x}% ${f.y}%;transform:scale(${(f.z * (f.k || 1)).toFixed(3)});transform-origin:${f.x}% ${f.y}%`;
  return `object-position:${f.x}% ${f.y}%;transform:scale(${f.z});transform-origin:${f.x}% ${f.y}%`;
}
window.focusCSS = focusCSS;
function focusStyle(key) { return focusCSS(key, FOCUS[key]); }
let IMG_BY_ART = {};
const imgSrc = (f) => `images/${f.img || IMG_BY_ART[f.art] || f.art + '.png'}`;
function portrait(f) { return `<div class="portrait ${f.boss ? 'bossP' : ''}"><img src="${imgSrc(f)}" style="${focusStyle(f.art)}" alt="" onerror="this.remove()"></div>`; }
function spiritImg(a) { return `<img src="images/ces/${a.img}" style="${focusStyle('spirit:' + a.id)}" alt="" onerror="this.remove()">`; }
function spiritIcon(a) { return `<span class="sicon">${spiritImg(a)}</span>`; }
const skinOf = (fid, sid) => (sid && (DATA.fighters[fid].skins || []).find((x) => x.id === sid)) || null;
// fighter data for a unit/team entry, with its form and costume applied
function FD(u) {
  if (DATA.bosses && DATA.bosses[u.fid]) { const b = DATA.bosses[u.fid]; return u.phase === 2 && b.p2name ? { ...b, name: b.p2name, ...(b.p2img ? { img: b.p2img, art: b.p2art } : {}) } : b; }
  const f = DATA.fighters[u.fid];
  const sk = skinOf(u.fid, u.skin);
  if (!f.forms) return sk ? { ...f, art: sk.art, name: sk.display || f.name } : f;
  const form = u.form || f.startForm;
  return { ...f, ...f.forms[form], name: `${f.name} (${form})`, form, baseArt: sk ? sk.art : f.art };
}
const costumesOf = (f) => [{ id: null, name: f.defaultSkin || 'Default', art: f.art }, ...(f.skins || [])];
function show(id) { document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id)); }
let toastT;
function toast(msg, ok) { const t = $('#toast'); t.textContent = msg; t.classList.toggle('ok', !!ok); t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600); }
const myName = () => { const n = $('#name').value.trim() || 'Player'; localStorage.setItem('fgoif-name', n); return n; };

fetch('/api/focus').then((r) => r.json()).then((f) => { FOCUS = f || {}; rerenderAll(); }).catch(() => {});
socket.on('focus', (f) => { FOCUS = f || {}; rerenderAll(); });
function rerenderAll() {
  if (!DATA) return;
  const a = document.querySelector('.screen.active');
  if (!a) return;
  if (a.id === 'builder') renderBuilder();
  else if (a.id === 'dex') renderDex();
  else if (a.id === 'spiritPick') renderSpiritPick();
  else if (a.id === 'battle' && view) render();
  else if (a.id === 'studio' && window.Studio) window.Studio.refresh();
}
document.querySelectorAll('.sortSeg button').forEach((b) => { b.classList.toggle('on', b.dataset.sort === sortBy); b.onclick = () => setSort(b.dataset.sort); });
window.SSBU = window.FGOIF = { sortBy: () => sortBy, data: () => DATA, focus: () => FOCUS, setFocus: (f) => { FOCUS = f || {}; rerenderAll(); }, toast, show };
$('#btnStudio').onclick = () => { if (DATA) window.Studio.open(); };
fetch('/api/data').then((r) => r.json()).then((d) => {
  DATA = d;
  IMG_BY_ART = Object.fromEntries(Object.values(d.fighters).map((f) => [f.art, f.img]));
  const saved = JSON.parse(localStorage.getItem('fgoif-team') || '[]');
  team = saved.filter((t) => DATA.fighters[t.fid]).map((t) => ({ fid: t.fid, aid: DATA.assists[t.aid] && (!DATA.assists[t.aid].servant || DATA.assists[t.aid].servant === t.fid) ? t.aid : null, form: DATA.fighters[t.fid].forms && DATA.fighters[t.fid].forms[t.form] ? t.form : undefined, skin: skinOf(t.fid, t.skin) ? t.skin : undefined }));
  const lastRoom = sessionStorage.getItem('fgoif-room');
  if (lastRoom) socket.emit('join', { code: lastRoom, name: myName(), token });
});

// ---------- home ----------
$('#btnCreate').onclick = () => socket.emit('create', { name: myName(), token, mode: 'pvp' });
$('#btnJoin').onclick = () => { const c = $('#joinCode').value.trim().toUpperCase(); if (c.length !== 4) return toast('Enter the 4-letter room code.'); socket.emit('join', { code: c, name: myName(), token }); };
$('#btnPve').onclick = () => socket.emit('create', { name: myName(), token, mode: 'pve', difficulty: $('#difficulty').value });
$('#btnHow').onclick = () => $('#how').classList.add('open');
$('#btnHowClose').onclick = () => $('#how').classList.remove('open');
const leave = () => { socket.emit('leave'); sessionStorage.removeItem('fgoif-room'); room = null; view = null; queue = []; seenKey = ''; show('home'); $('#result').classList.remove('open'); };
$('#btnLeave').onclick = leave;
$('#btnQuit').onclick = () => { if (confirm('Leave this battle?')) leave(); };
$('#btnSpeed').textContent = speed < 1 ? '2x' : '1x';
function renderAffinity() {
  if (!DATA || !DATA.affinity) return;
  const C = DATA.allClasses || DATA.classes, A = DATA.affinity, B = DATA.classBase || {};
  const inGame = new Set(DATA.classes);
  const ab = (c) => ({ Shielder: 'SH', Saber: 'SB', Archer: 'AR', Lancer: 'LN', Rider: 'RD', Caster: 'CS', Assassin: 'AS', Berserker: 'BS', Ruler: 'RL', Avenger: 'AV', 'Moon Cancer': 'MC', 'Alter Ego': 'AE', Foreigner: 'FR', Pretender: 'PR', 'Beast-D': 'BD', 'Beast-S': 'BSt', 'Beast-U': 'BU' }[c] || c.slice(0, 2));
  const fmt = (v) => String(v).replace(/^0\./, '.');
  const cell = (a, d) => { const v = (A[a] || {})[d]; return v == null || v === 1 ? '<td></td>' : `<td class="aff ${v >= 2 ? 'up2' : v > 1 ? 'up' : 'dn'}">${fmt(v)}</td>`; };
  const cls = (c) => (inGame.has(c) ? '' : 'class="offRoster"');
  $('#affTable').innerHTML = `<table class="affT"><thead><tr><th></th><th title="Base damage">Base</th>${C.map((c) => `<th title="${c}" ${cls(c)}>${ci(c)}${ab(c)}</th>`).join('')}</tr></thead><tbody>${C.map((a) => `<tr ${cls(a)}><th title="${a}">${ci(a)}${a}</th><td class="base ${B[a] > 1 ? 'up' : B[a] < 1 ? 'dn' : ''}">×${B[a] ?? 1}</td>${C.map((d) => cell(a, d)).join('')}</tr>`).join('')}</tbody></table>`;
}
document.querySelectorAll('.btnTypes').forEach((b) => b.onclick = () => { renderAffinity(); $('#types').classList.add('open'); });
$('#types').onclick = (e) => { if (e.target.id === 'types') $('#types').classList.remove('open'); };
$('#how').onclick = (e) => { if (e.target.id === 'how') $('#how').classList.remove('open'); };
$('#btnTypesClose').onclick = () => $('#types').classList.remove('open');
$('#types').onclick = (e) => { if (e.target.id === 'types') $('#types').classList.remove('open'); };
$('#btnSpeed').onclick = () => { speed = speed < 1 ? 1 : 0.5; localStorage.setItem('fgoif-speed', speed); $('#btnSpeed').textContent = speed < 1 ? '2x' : '1x'; };

socket.on('fail', (m) => { toast(m); if (m === 'Room not found.') sessionStorage.removeItem('fgoif-room'); if (plan && !playing) render(); });
socket.on('room', (r) => {
  room = r; you = r.you;
  sessionStorage.setItem('fgoif-room', r.code);
  if (!r.started) { view = null; queue = []; seenKey = ''; $('#result').classList.remove('open'); if (!document.querySelector('#spiritPick.active')) show('builder'); renderBuilder(); }
});
socket.on('state', ({ state: s, you: y }) => {
  you = y;
  const key = s.turn + ':' + s.log.length + ':' + s.phase;
  if (key === seenKey) return;
  seenKey = key;
  if (!document.querySelector('#battle.active')) show('battle');
  queue.push({ s, fresh: !view && !queue.length });
  if (!playing) playQueue();
});

// ---------- builder ----------
function renderBuilder() {
  if (!DATA || !room) return;
  $('#roomInfo').textContent = room.mode === 'pve' ? '' : room.code;
  const me = room.players[you];
  $('#lobby').innerHTML = room.mode === 'pve'
    ? '<span class="p">Solo vs CPU</span>'
    : room.players.map((p, i) => p ? `<span class="p ${p.ready ? 'ready' : ''}">${esc(p.name)}${i === you ? ' (you)' : ''} · ${p.ready ? 'ready' : 'building'}${p.connected ? '' : ' · offline'}</span>` : `<span class="p">Waiting for opponent… share code <b>${room.code}</b></span>`).join('');
  let html = '';
  for (let i = 0; i < 6; i++) {
    const t = team[i];
    const lbl = i < 3 ? `Starter ${i + 1}` : `Bench ${i - 2}`;
    if (!t) { html += `<div class="tslot"><span class="lbl">${lbl}</span><span class="muted" style="font-size:12px">Empty</span></div>`; continue; }
    const f = FD(t);
    const a = t.aid && DATA.assists[t.aid];
    html += `<div class="tslot filled"><button class="x" data-rm="${i}">✕</button><span class="lbl">${lbl}</span>
      <span class="nm" data-focus="${f.id}">${portrait({ art: f.baseArt || f.art })}<span>${ci(f.type)}${esc(f.name)} <small class="muted">· ${DATA.fighters[t.fid].cost}${a ? ` + ${a.fgoCost}` : ''}</small></span></span>
      ${DATA.fighters[t.fid].forms ? `<select data-form="${i}" class="formSel">${DATA.fighters[t.fid].formOrder.map((fn) => `<option value="${fn}" ${fn === (t.form || DATA.fighters[t.fid].startForm) ? 'selected' : ''}>Start: ${esc(fn)}</option>`).join('')}</select>` : ''}
      ${(DATA.fighters[t.fid].skins || []).length ? `<select data-skin="${i}" class="formSel">${costumesOf(DATA.fighters[t.fid]).map((c) => `<option value="${c.id || ''}" ${(c.id || null) === (t.skin || null) ? 'selected' : ''}>Costume: ${esc(c.name)}</option>`).join('')}</select>` : ''}
      <button class="spBtn ${a ? 'has' : ''}" data-sp="${i}">${a ? `${spiritIcon(a)}<span><b>${esc(a.name)}</b><small>${a.bond ? 'Bond CE' : starsHTML(a.rarity)} · ${esc(a.skillName)}</small></span>` : '<span class="plus">＋</span><span>Choose CE</span>'}</button></div>`;
  }
  $('#team').innerHTML = html;
  const cost = teamCost(), cap = DATA.teamCost || 999;
  $('#costInfo').innerHTML = `Cost <b class="${cost > cap ? 'over' : ''}">${cost}</b> / ${cap}`;
  $('#team').querySelectorAll('[data-rm]').forEach((b) => b.onclick = () => { team.splice(+b.dataset.rm, 1); saveTeam(); renderBuilder(); });
  $('#team').querySelectorAll('[data-form]').forEach((s) => s.onchange = () => { team[+s.dataset.form].form = s.value; saveTeam(); renderBuilder(); });
  $('#team').querySelectorAll('[data-skin]').forEach((s) => s.onchange = () => { team[+s.dataset.skin].skin = s.value || undefined; saveTeam(); renderBuilder(); });
  $('#team').querySelectorAll('[data-sp]').forEach((b) => b.onclick = () => openSpiritPick(+b.dataset.sp));
  $('#team').querySelectorAll('[data-focus]').forEach((s) => s.onclick = () => { focusF = s.dataset.focus; openDexEntry('f', s.dataset.focus, { pick: true }); });
  document.querySelectorAll('#fTypes button').forEach((b) => b.classList.toggle('on', b.dataset.type === bfilter.type));
  const bq = bfilter.q.toLowerCase();
  const bmatch = (f) => (!bfilter.type || f.type === bfilter.type || (f.forms && Object.values(f.forms).some((fm) => fm.type === bfilter.type))) && (!bq || f.name.toLowerCase().includes(bq) || f.series.toLowerCase().includes(bq));
  $('#fGrid').innerHTML = Object.values(DATA.fighters).filter(bmatch).sort(bySort).map((f) => `<div class="gcell ${team.some((t) => t.fid === f.id) ? 'picked' : ''} ${focusF === f.id ? 'focus' : ''}" data-f="${f.id}">${portrait(f)}${noTag(f)}<div class="gstars">${starsHTML(f.rarity)}</div><div class="nm">${ci(f.type)} ${esc(f.name)}</div><span class="costTag ${!team.some((t) => t.fid === f.id) && teamCost() + f.cost > (DATA.teamCost || 999) ? 'over' : ''}">${f.cost}</span></div>`).join('');
  $('#fGrid').querySelectorAll('.gcell').forEach((c) => c.onclick = () => { focusF = c.dataset.f; openDexEntry('f', c.dataset.f, { pick: true }); });
  const ready = me && me.ready;
  const over = cost > cap;
  const noCE = team.filter((t) => !t.aid).length;
  $('#btnReady').textContent = ready ? 'Waiting for opponent…' : team.length < 6 ? `Pick ${6 - team.length} more` : noCE ? `${noCE} servant${noCE > 1 ? 's need' : ' needs'} a CE` : over ? `Over cost by ${cost - cap}` : 'Ready';
  $('#btnReady').disabled = ready || team.length < 6 || noCE > 0 || over;
  $('#btnClear').disabled = ready || !team.length;
}
const bfilter = { q: '', type: '' };
$('#fSearch').oninput = (e) => { bfilter.q = e.target.value; renderBuilder(); };
document.querySelectorAll('#fTypes button').forEach((b) => b.onclick = () => { bfilter.type = bfilter.type === b.dataset.type ? '' : b.dataset.type; renderBuilder(); });
// servants + their CEs
const teamCost = () => team.reduce((n, t) => n + ((DATA.fighters[t.fid] || {}).cost || 0) + ((DATA.assists[t.aid] || {}).fgoCost || 0), 0);
function saveTeam() { localStorage.setItem('fgoif-team', JSON.stringify(team)); }
// Clear team: second tap within 3s confirms
let clearArm = null;
$('#btnClear').onclick = () => {
  const b = $('#btnClear');
  if (!team.length) return;
  if (!clearArm) {
    b.textContent = 'Tap again to clear'; b.classList.add('danger');
    clearArm = setTimeout(() => { clearArm = null; b.textContent = 'Clear team'; b.classList.remove('danger'); }, 3000);
    return;
  }
  clearTimeout(clearArm); clearArm = null; b.textContent = 'Clear team'; b.classList.remove('danger');
  team = []; focusF = null; saveTeam(); renderBuilder(); toast('Team cleared', true);
};
$('#btnRandom').onclick = () => {
  // 6 servants, each with a CE, under the team cost (same rules as the server's randomTeam)
  const cap = DATA.teamCost || 999, A = DATA.assists;
  const regular = Object.values(A).filter((a) => !a.servant).map((a) => a.id).sort(() => Math.random() - .5);
  const cheap = regular.map((id) => A[id].fgoCost).sort((a, b) => a - b);
  const floor = (k) => cheap.slice(0, k).reduce((x, y) => x + y, 0);
  const fs = [];
  let c = 0;
  for (const f of Object.keys(DATA.fighters).sort(() => Math.random() - .5)) {
    if (fs.length >= 6) break;
    if (c + DATA.fighters[f].cost + (5 - fs.length) * 3 + floor(6) <= cap) { fs.push(f); c += DATA.fighters[f].cost; }
  }
  const used = new Set();
  const floorLeft = (k, skip) => regular.filter((id) => !used.has(id) && id !== skip).map((id) => A[id].fgoCost).sort((x, y) => x - y).slice(0, k).reduce((x, y) => x + y, 0);
  team = fs.map((fid, i) => {
    const later = fs.length - i - 1;
    const bond = DATA.fighters[fid].bond;
    const opts = [bond, ...regular.filter((id) => !used.has(id))].filter((id) => c + A[id].fgoCost + floorLeft(later, id) <= cap);
    const aid = Math.random() < 0.35 && opts.includes(bond) ? bond : opts.find((id) => !A[id].bond) || opts.reduce((a, b) => (A[b].fgoCost < A[a].fgoCost ? b : a), opts[0]);
    used.add(aid); c += A[aid].fgoCost;
    return { fid, aid };
  });
  saveTeam(); renderBuilder();
};
$('#btnReady').onclick = () => socket.emit('team', { team, placement: [0, 2, 4] });

function arrowsHTML(pat, enemy, changed) {
  const icons = enemy ? ICON_EN : ICON_ME;
  return `<div class="arrows3 ${changed ? 'changed' : ''}">${['L', 'F', 'R'].map((a) => `<span class="${pat.arrows.includes(a) ? 'on' : ''}">${icons[a]}</span>`).join('')}${pat.all ? '<b class="all">ALL</b>' : ''}</div>`;
}
function fighterDetail(f) {
  const inTeam = team.some((t) => t.fid === f.id);
  return `<h3>${ci(f.type)}${esc(f.name)} <span class="muted" style="font-size:12px;font-weight:400">${esc(f.series)}</span></h3>
  <div class="chips"><span class="chip">${ci(f.type)} ${f.type}</span>${starsHTML(f.rarity)}<span class="chip">Cost ${f.cost}</span>${cardChip(f.dmg, 'Attacks')}${cardChip(f.npCard, 'NP')}<span class="chip">Weak: ${f.weak} · Break ${f.break}</span></div>
  ${arrowsHTML(pattern(f, {}, { type: 'attack' }), false)}
  <div class="stats"><div><b>${f.hp * 10}</b><small>HP</small></div><div><b>${f.atk}</b><small>ATK</small></div><div><b>${f.def}</b><small>DEF</small></div><div><b>${f.crit}%</b><small>Crit</small></div><div><b>${f.deathRate}%</b><small>Death</small></div></div>
  <div class="kit"><p><b>${esc(f.skill.name)}</b> <span class="muted">${f.skill.kind} · CD ${f.skill.cd} · ready turn ${f.skill.startCd + 1}</span> — ${esc(f.skill.text)}</p>
  <p><b>${esc(f.final.name)}</b> <span class="muted">Noble Phantasm · ${esc(f.npCard)}</span> — ${esc(f.final.text)}</p></div>
  <p class="muted" style="margin:6px 0 0"><a href="#" class="dexLink" data-dexf="${f.id}">Full Dex entry</a> · ${inTeam ? 'Tap again to remove.' : team.length >= 6 ? 'Team is full.' : 'Tap again to add to your team.'}</p>`;
}

// ---------- battle helpers ----------
const sideOf = (i) => view.sides[i];
const unitById = (uid) => { for (const s of view.sides) if (s.units[uid]) return s.units[uid]; return null; };
const has = (u, s) => ((u.statuses || {})[s] || 0) > 0;
const isMyTurn = () => view && view.phase === 'plan' && view.active === you && !playing;
const canPlan = () => isMyTurn() && !!plan && !plan.locked;
const slotsOf = (sideIdx) => (sideIdx === you && plan && isMyTurn() ? plan.slots : sideOf(sideIdx).slots);
const stacksOf = (sideIdx) => (sideIdx === you && plan && isMyTurn() ? plan.stacks : sideOf(sideIdx).stacks || {});
const leaderOfUid = (sideIdx, uid) => { for (const [b, ps] of Object.entries(stacksOf(sideIdx))) if (ps.includes(uid)) return b; return null; };
const benchOf = (sideIdx) => (sideIdx === you && plan && isMyTurn() ? plan.bench : sideOf(sideIdx).bench);
const colIn = (sideIdx, uid) => { const i = slotsOf(sideIdx).indexOf(uid); if (i >= 0) return i; const l = leaderOfUid(sideIdx, uid); return l ? slotsOf(sideIdx).indexOf(l) : -1; };
function bossOf(sideIdx) { const s = sideOf(sideIdx); const b = s && s.boss && s.units[s.boss]; return b && !b.ko ? b : null; }
function enemyAt(col) {
  if (col < 0 || col > 4) return null;
  const s = sideOf(1 - you); const uid = s.slots[col];
  if (uid && !s.units[uid].ko) return s.units[uid];
  const b = bossOf(1 - you); return b && col >= 1 && col <= 3 ? b : null;
}

function resetPlan() {
  plan = null; sel = null; mode = null;
  if (!view || view.phase !== 'plan' || view.active !== you) return;
  const s = sideOf(you);
  plan = { ops: [], actions: {}, slots: s.slots.slice(), bench: s.bench.slice(), stacks: JSON.parse(JSON.stringify(s.stacks || {})), swapped: false, locked: false };
}
function actionOf(uid) { if (plan && leaderOfUid(you, uid)) return { type: 'combo' }; return (plan && plan.actions[uid]) || { type: 'attack' }; }
function patternFor(u, sideIdx) {
  const f = FD(u);
  const lead = leaderOfUid(sideIdx, u.uid);
  if (lead) {
    const lu = sideOf(sideIdx).units[lead];
    const lp = patternFor(lu, sideIdx);
    return lp.none ? pattern(FD(lu), lu, { type: 'attack' }) : lp;
  }
  const planning = sideIdx === you && plan && isMyTurn();
  // during a resolving turn (either side) the locked-in action decides the arrows
  const act = planning ? actionOf(u.uid) : ((sideOf(sideIdx).actions || {})[u.uid] || { type: 'attack' });
  if (act.type === 'combo') return pattern(f, u, { type: 'attack' });
  const ctx = {};
  const col = sideOf(sideIdx).slots.indexOf(u.uid);
  const auid = col >= 0 ? sideOf(1 - sideIdx).slots[col] : null;
  const across = auid ? sideOf(1 - sideIdx).units[auid] : null;
  if (across && !across.ko) ctx.copied = FD(across);
  return pattern(f, u, act, ctx);
}
const ocOf = (a) => Math.max(1, Math.round((parseInt(a && a.choice, 10) || 100) / 100));
const plannedFs = () => (plan ? Object.values(plan.actions).filter((a) => a.type === 'final').reduce((n, a) => n + ocOf(a), 0) : 0);

// ---------- rendering ----------
function meterHTML(side, spent) {
  const m = side.meter || 0;
  const avail = Math.max(0, m - spent * 100);
  return `<div class="track ${avail >= 100 ? 'full' : ''}"><i style="width:${m / 3}%" class="spent"></i><i style="width:${avail / 3}%"></i></div><b>${Math.floor(avail)}%</b>`;
}

function cardHTML(u, sideIdx) {
  const f = FD(u);
  const enemy = sideIdx !== you;
  const hpPct = Math.max(0, u.hp / u.maxHp * 100);
  const hpCls = hpPct < 25 ? 'low' : hpPct < 55 ? 'mid' : '';
  const weakPos = f.weak === 'Front' ? (enemy ? 'bottom' : 'top') : f.weak === 'Left' ? 'left' : 'right';
  const pips = Array.from({ length: f.break }, (_, i) => `<i class="${i < u.breakCount ? 'on' : ''}"></i>`).join('');
  const sts = Object.entries(u.statuses || {}).filter(([, n]) => n > 0).map(([s]) => `<span>${STATUS_SHORT[s] || s}</span>`);
  const buffs = (u.buffs || []).slice();
  if (u.npMode) buffs.unshift(`UBW: ${u.npMode}`);
  const pve = view.mode === 'pve' && sideIdx === 1;
  const pat = patternFor(u, sideIdx);
  const basePat = pattern(f, u, { type: 'attack' });
  const changed = pat.all !== basePat.all || pat.none || pat.arrows.join() !== basePat.arrows.join();
  let tag = '';
  if (!enemy && plan && isMyTurn()) {
    const a = actionOf(u.uid);
    if (a.type === 'skill') tag = `<span class="atag ${f.skill.kind === 'Support' ? 'support' : 'skill'}">${esc(f.skill.name)}${a.choice ? ' · ' + esc(a.choice) : ''}</span>`;
    else if (a.type === 'final') tag = `<span class="atag final">NOBLE PHANTASM${ocOf(a) > 1 ? ` · OC ${ocOf(a) * 100}%` : ''}</span>`;
  }
  const cd = u.cd > 0 ? `<span class="badge">CD ${u.cd}</span>` : '<span class="badge ready">SKILL</span>';
  const sp = u.aid && (u.side === you || u.revealed) ? DATA.assists[u.aid] : null; // enemy Spirits stay hidden until they activate
  const ast = sp ? '<span class="badge ast">CE</span>' : '';
  const sub = pve ? `NP ${u.gauge}/4` : u.fsCd > 0 ? 'NP cooldown' : '';
  return `<div class="card ${has(u, 'broken') ? 'broken' : ''} ${u.ko ? 'ko' : ''}" data-uid="${u.uid}">
    <span class="weak ${weakPos}"></span>${cd}${ast}
    ${portrait(f)}
    <div class="nm">${ci(f.type)}${esc(f.form || f.name)}</div>
    <div class="bar2 hp ${hpCls}"><i style="width:${hpPct}%"></i></div>
    <div class="hpnum"><span>${u.hp}</span><span>${sub}</span></div>
    ${pve ? `<div class="bar2 gauge"><i style="width:${u.gauge / 4 * 100}%"></i></div>` : ''}
    ${arrowsHTML(pat, enemy, changed && !enemy)}
    <div class="pips">${pips}</div>
    <div class="sts">${sts.join('')}${buffs.map((b) => `<span class="buff ${/↓|Vuln/.test(b) ? 'down' : ''}">${esc(b)}</span>`).join('')}</div>
    ${tag}
  </div>`;
}

function miniHTML(u, k) {
  if (!u) return '';
  const f = FD(u);
  const hpPct = Math.max(0, u.hp / u.maxHp * 100);
  const sts = Object.entries(u.statuses || {}).filter(([, n]) => n > 0).map(([s]) => STATUS_SHORT[s] || s).slice(0, 2).join(' ');
  return `<div class="mcard pos${k} ${u.ko ? 'ko' : ''} ${u.uid === sel ? 'selected' : ''}" data-uid="${u.uid}">${portrait(f)}<div class="mnm">${ci(f.type)}${esc(f.name)}</div><div class="bar2 hp ${hpPct < 25 ? 'low' : hpPct < 55 ? 'mid' : ''}"><i style="width:${hpPct}%"></i></div>${sts ? `<div class="msts">${esc(sts)}</div>` : ''}</div>`;
}

function render() {
  if (!view || !DATA) return;
  const me = sideOf(you), en = sideOf(1 - you);
  const selU = sel ? me.units[sel] : null;
  if (!selU || selU.ko) sel = null;
  const turnTxt = view.phase === 'over' ? 'Battle over' : playing ? 'Playing…' : view.active === you ? 'Your turn' : `${esc(en.name)}'s turn`;
  $('#turnInfo').innerHTML = `${turnTxt} <span class="muted" style="font-weight:400">· T${view.turn}${view.mode === 'pve' ? ` · Wave ${view.wave}/${view.waves}` : ''}</span>`;
  $('#enemyName').textContent = en.name;
  $('#myName').textContent = `${me.name} (you)`;
  $('#enemyMeter').innerHTML = view.mode === 'pve' ? '' : meterHTML(en, 0);
  $('#myMeter').innerHTML = meterHTML(me, isMyTurn() ? plannedFs() : 0);

  let tgts = [];
  if (sel && canPlan() && colIn(you, sel) >= 0) {
    const act = actionOf(sel);
    const pat = patternFor(me.units[sel], you);
    const c = colIn(you, sel);
    const inSlot = (col) => { const t = enemyAt(col); return t ? [t.uid, ...((en.stacks || {})[t.uid] || [])] : []; };
    if (pat.all) for (let k = 0; k < 5; k++) tgts.push(...inSlot(k).map((uid) => ({ uid, dir: null })));
    else for (const a of pat.arrows) tgts.push(...inSlot(c + OFF[a]).map((uid) => ({ uid, dir: { F: 'Front', L: 'Right', R: 'Left' }[a] })));
  }

  const boss = bossOf(1 - you);
  const danger = new Set();
  if (boss && boss.intent && !boss.flying) { if (boss.intent.kind === 'cols') (boss.intent.cols || []).forEach((c) => danger.add(c)); else if (boss.intent.kind === 'all') [0, 1, 2, 3, 4].forEach((c) => danger.add(c)); }
  if (boss && boss.intent && boss.intent.id === 'dive') (boss.intent.cols || []).forEach((c) => danger.add(c));
  const row = (sideIdx) => (sideIdx !== you && boss ? [0, 'B', 4] : slotsOf(sideIdx)).map((uid0, c0) => {
    if (sideIdx !== you && boss) {
      if (uid0 === 'B') return `<div class="slot bossSlot" data-col="2">${bossCardHTML(boss)}</div>`;
      const c = uid0; const uid = sideOf(sideIdx).slots[c]; const u = uid ? sideOf(sideIdx).units[uid] : null;
      return `<div class="slot ${u ? '' : 'empty'}" data-col="${c}">${u ? cardHTML(u, sideIdx) : ''}</div>`;
    }
    const uid = uid0, c = c0;
    const u = uid ? sideOf(sideIdx).units[uid] : null;
    const moveable = sideIdx === you && mode === 'move' ? 'moveable' : '';
    const minis = u ? (stacksOf(sideIdx)[uid] || []).map((pid, k) => miniHTML(sideOf(sideIdx).units[pid], k)).join('') : '';
    const dz = sideIdx === you && danger.has(c) ? `danger ${boss.intent.kind === 'all' ? 'dangerAll' : ''}` : '';
    return `<div class="slot ${u ? '' : 'empty'} ${moveable} ${minis ? 'stacked' : ''} ${dz}" data-col="${c}">${u ? cardHTML(u, sideIdx) : ''}${minis}</div>`;
  }).join('');
  $('#enemyRow').innerHTML = row(1 - you);
  $('#myRow').innerHTML = row(you);
  document.querySelectorAll('#myRow .card').forEach((el) => {
    if (el.dataset.uid === sel) el.classList.add('selected');
    if (mode === 'combo' && el.dataset.uid !== sel) el.classList.add('moveable');
  });
  const fieldEl = $('#field');
  fieldEl.classList.toggle('focusing', !!(sel || inspect) && !spot);
  fieldEl.classList.toggle('spotlight', !!spot);
  if (inspect) { const el = document.querySelector(`#field [data-uid="${inspect}"]`); if (el) el.classList.add('inspected'); }
  if (spot) document.querySelectorAll('#field .card, #field .mcard').forEach((el) => el.classList.toggle('spot', spot.has(el.dataset.uid)));
  for (const t of tgts) {
    const el = document.querySelector(`#enemyRow [data-uid="${t.uid}"]`);
    if (!el) continue;
    el.classList.add('targeted');
    const u = en.units[t.uid];
    if (t.dir && t.dir === FD(u).weak && !has(u, 'broken')) el.classList.add('weakhit');
  }
  const benchHTML = (sideIdx) => {
    const side = sideOf(sideIdx), mine = sideIdx === you;
    const list = benchOf(sideIdx).filter((b) => side.units[b] && !side.units[b].ko);
    return '<span class="label">Bench</span>' + (list.length ? list.map((uid) => {
      const u = side.units[uid], f = FD(u);
      return `<div class="bcard ${mine && mode === 'swap' ? 'pickable' : ''}" data-bench="${uid}">${portrait(f)}${esc(f.name)} <span class="muted">${u.hp}</span></div>`;
    }).join('') : '<span class="muted" style="font-size:11px">empty</span>') + (mine ? `<span class="muted" style="font-size:10px;margin-left:auto">swap ${side.swapCd ? 'CD ' + side.swapCd : 'ready'}</span>` : '');
  };
  $('#enemyBench').innerHTML = benchHTML(1 - you);
  $('#myBench').innerHTML = benchHTML(you);
  $('#myRow').querySelectorAll('.slot').forEach((s) => s.onclick = () => { if (dragJustEnded) return; onMySlot(+s.dataset.col); });
  $('#myRow').querySelectorAll('.mcard').forEach((m) => m.onclick = (ev) => { ev.stopPropagation(); if (dragJustEnded) return; inspect = null; sel = sel === m.dataset.uid ? null : m.dataset.uid; mode = null; render(); });
  if (canPlan()) $('#myRow').querySelectorAll('.card, .mcard').forEach((el) => { el.classList.add('draggable'); el.onpointerdown = (e) => dragStart(e, el.dataset.uid); });
  $('#enemyRow').querySelectorAll('.mcard').forEach((m) => m.onclick = (ev) => { ev.stopPropagation(); inspect = m.dataset.uid; sel = null; mode = null; render(); });
  $('#enemyRow').querySelectorAll('.slot').forEach((s) => s.onclick = () => { const uid = sideOf(1 - you).slots[+s.dataset.col]; if (uid) { inspect = uid; sel = null; mode = null; render(); } });
  $('#enemyRow').classList.toggle('hasBoss', !!boss);
  $('#myBench').querySelectorAll('[data-bench]').forEach((b) => b.onclick = () => onBench(b.dataset.bench));
  $('#enemyBench').querySelectorAll('[data-bench]').forEach((b) => b.onclick = () => { inspect = b.dataset.bench; sel = null; render(); });
  renderPanel();
  $('#btnEnd').disabled = !canPlan();
  $('#btnReset').disabled = !canPlan();
  $('#btnEnd').textContent = canPlan() ? 'Lock in' : plan && plan.locked ? 'Locked in…' : view.phase === 'over' ? 'Battle over' : playing ? 'Playing…' : 'Opponent is planning…';
}

function renderPanel() {
  const p = $('#panel');
  const me = sideOf(you);
  const u = sel ? me.units[sel] : inspect ? unitById(inspect) : null;
  if (!u) {
    p.innerHTML = `<p class="muted">${canPlan() ? 'Tap one of your servants to pick its action or move it. Everyone attacks by default. Red outlines show who it will hit; a glow means a weak-side hit.' : 'Tap any servant to see its kit.'}</p>`;
    return;
  }
  const f = FD(u);
  const a = u.aid && (u.side === you || u.revealed) ? DATA.assists[u.aid] : null;
  const onField = colIn(u.side, u.uid) >= 0;
  const stTxt = Object.entries(u.statuses || {}).filter(([, n]) => n > 0).map(([s, n]) => `${DATA.statuses[s] ? DATA.statuses[s].name : s} (${n})`).join(', ');
  const npc = u.npMode || f.npCard;
  let html = `<h3>${ci(u.cls || f.type)}${esc(f.name)} <span class="muted" style="font-size:12px;font-weight:400">${u.cls ? `${esc(u.cls)} (Morph)` : f.type} · attacks ${cardWord(f.dmg)} · NP ${cardWord(npc)} · weak ${f.weak}</span></h3>`;
  const leadUid = u.side === you ? leaderOfUid(you, u.uid) : null;
  if (u.side === you && canPlan() && leadUid && !u.ko) {
    const lf = FD(me.units[leadUid]);
    html += `<div class="row2" style="grid-template-columns:1fr"><button data-a="disband" class="${mode === 'disband' ? 'on' : ''}">${mode === 'disband' ? 'Tap an empty lane…' : 'Break chain'}</button></div>
      <p class="note">In a chain with ${esc(lf.name)}: attacks right after it, along its arrows, with its own ${esc(f.dmg)} card but ${esc(lf.name)}'s class affinity (${esc(lf.type)}), every turn until the chain is broken. Enemy hits on that lane hit both.${f.dmg === lf.dmg ? ` <b class="cw ${CARD_CLS[f.dmg]}">${esc(f.dmg)} chain</b>: ${{ Buster: '×1.2 damage', Arts: '+3% more NP gauge per hit', Quick: '+20% crit chance' }[f.dmg]}.` : ''}</p>`;
  } else if (u.side === you && canPlan() && onField && !u.ko) {
    const act = actionOf(u.uid);
    const leading = (plan.stacks[u.uid] || []).length;
    const avail = me.meter - plannedFs() * 100 + (act.type === 'final' ? 100 : 0);
    const fsOk = u.fsCd === 0 && avail >= 100 && !has(u, 'npseal');
    html += `<div class="seg">
      <button data-act="attack" class="${act.type === 'attack' && mode !== 'combo' ? 'on' : ''}">Attack</button>
      <button data-act="skill" class="${act.type === 'skill' ? 'on' : ''}" ${u.cd === 0 && !leading ? '' : 'disabled'}>${u.cd ? `Skill (CD ${u.cd})` : 'Skill'}</button>
      <button data-act="final" class="fs ${act.type === 'final' ? 'on' : ''}" ${fsOk && !leading ? '' : 'disabled'}>${u.fsCd ? 'NP (cooldown)' : has(u, 'npseal') ? 'NP Sealed' : 'Noble Phantasm'}</button>
      <button data-act="combo" class="${mode === 'combo' ? 'on' : ''}" ${leading ? 'disabled' : ''}>${mode === 'combo' ? 'Tap leader' : 'Chain'}</button>
    </div>
    <div class="row2">
      <button data-a="move" class="${mode === 'move' ? 'on' : ''}" ${has(u, 'charm') ? 'disabled' : ''}>${mode === 'move' ? 'Tap a lane…' : 'Move'}</button>
      <button data-a="swap" class="${mode === 'swap' ? 'on' : ''}" ${me.swapCd || plan.swapped || leading || !plan.bench.some((b) => me.units[b] && !me.units[b].ko) ? 'disabled' : ''}>${mode === 'swap' ? 'Tap a bench servant…' : me.swapCd ? `Swap (CD ${me.swapCd})` : 'Swap with bench'}</button>
    </div>`;
    if (act.type === 'final') html += `<div class="ocRow"><span class="muted">Overcharge</span>${[1, 2, 3].map((k) => `<button data-oc="${k}" class="${ocOf(act) === k ? 'on' : ''}" ${avail >= k * 100 ? '' : 'disabled'}>${k * 100}%</button>`).join('')}</div>`;
    const pat = patternFor(u, you);
    const note = leading ? `Leading a chain with ${leading} partner${leading > 1 ? 's' : ''} — normal attacks only until the chain is broken.` : pat.none ? (act.type === 'skill' ? 'Support skill — no attack this turn.' : 'No attack this turn.') : pat.all ? 'Hits every enemy.' : '';
    if (note) html += `<p class="note">${note}</p>`;
  }
  html += `<p><b>${esc(f.skill.name)}</b> <span class="muted">${f.skill.kind} · CD ${f.skill.cd}${u.cd ? ` · ready in ${u.cd}` : ' · ready'}</span> — ${esc(f.skill.text)}</p>`;
  html += `<p><b>${esc(f.final.name)}</b> <span class="muted">${cardWord(npc)} NP · ${u.fsCd ? 'cooling down' : '100% gauge'}</span> — ${esc(f.final.text)}</p>`;
  if (a) html += `<p>${spiritIcon(a)} <b>${esc(a.name)}</b> <span class="muted">${a.bond ? 'Bond CE' : `${a.rarity}★ CE`} · ${esc(a.skillName)}</span> — ${esc(a.effectText)}</p>`;
  if ((u.buffs || []).length) html += `<p class="muted">On it: ${esc(u.buffs.join(', '))}</p>`;
  html += `<p class="muted">HP ${u.hp}/${u.maxHp} · Break ${u.breakCount}/${f.break}${stTxt ? ' · ' + esc(stTxt) : ''}</p>`;
  p.innerHTML = html;
  p.querySelectorAll('[data-act]').forEach((b) => b.onclick = () => setAction(u, b.dataset.act));
  p.querySelectorAll('[data-a]').forEach((b) => b.onclick = () => { mode = mode === b.dataset.a ? null : b.dataset.a; render(); });
  p.querySelectorAll('[data-oc]').forEach((b) => b.onclick = () => { plan.actions[u.uid] = { type: 'final', choice: `${+b.dataset.oc * 100}%` }; render(); });
}

function setAction(u, type) {
  const f = FD(u);
  if (type === 'combo') { mode = mode === 'combo' ? null : 'combo'; return render(); }
  mode = null;
  if (type === 'attack') delete plan.actions[u.uid];
  else if (type === 'skill') plan.actions[u.uid] = { type: 'skill', choice: f.skill.choices ? f.skill.choices[0] : null };
  else if (type === 'final') plan.actions[u.uid] = { type: 'final', choice: '100%' };
  // action picked: deselect (an NP stays selected so its Overcharge can be picked)
  if (type !== 'final') sel = null;
  render();
}

function onMySlot(col) {
  inspect = null;
  if (!canPlan()) { sel = slotsOf(you)[col] || null; return render(); }
  const uid = plan.slots[col];
  if (mode === 'disband' && sel) { if (uid) return toast('Pick an empty lane.'); planDisband(sel, col); mode = null; return render(); }
  if (mode === 'move' && sel) { planMove(sel, col); mode = null; return render(); }
  if (mode === 'combo' && sel && uid && uid !== sel) { planCombo(sel, uid); mode = null; return render(); }
  if (!uid) { if (sel && !leaderOfUid(you, sel)) planMove(sel, col); else if (sel) toast('Break the chain first.'); mode = null; return render(); }
  if (sel && sel !== uid && plan.slots.includes(sel) && !mode) { planMove(sel, col); sel = null; return render(); } // tap two fighters to swap them
  sel = sel === uid ? null : uid; mode = null;
  render();
}
function onBench(uid) {
  if (mode === 'swap' && sel && canPlan()) {
    if (leaderOfUid(you, sel) || (plan.stacks[sel] || []).length) { mode = null; toast('Break the chain first.'); return render(); }
    const c = plan.slots.indexOf(sel);
    plan.slots[c] = uid;
    plan.bench = plan.bench.map((b) => (b === uid ? sel : b));
    plan.ops.push({ type: 'swap', uid: sel, benchUid: uid });
    plan.swapped = true;
    delete plan.actions[sel];
    sel = uid; mode = null;
  } else { inspect = uid; sel = null; }
  render();
}
function planDisband(uid, col) {
  const lead = leaderOfUid(you, uid);
  if (!lead) return;
  plan.stacks[lead] = plan.stacks[lead].filter((x) => x !== uid);
  if (!plan.stacks[lead].length) delete plan.stacks[lead];
  plan.slots[col] = uid;
  plan.ops.push({ type: 'disband', uid, col });
}
function planMove(uid, col) {
  const me = sideOf(you), u = me.units[uid];
  if (leaderOfUid(you, uid)) return toast('Break the chain first.');
  if (has(u, 'charm')) return toast(`${FD(u).name} is Charmed and can't move.`);
  const from = plan.slots.indexOf(uid);
  if (from === col) return;
  const other = plan.slots[col];
  if (other && has(me.units[other], 'charm')) return toast('That servant is Charmed and can\'t move.');
  plan.slots[col] = uid; plan.slots[from] = other || null;
  plan.ops.push({ type: 'move', uid, col });
}
function planCombo(uid, baseUid) {
  const me = sideOf(you), u = me.units[uid];
  if (leaderOfUid(you, baseUid)) return toast('Pick the servant leading that lane.');
  if (leaderOfUid(you, uid)) return toast('Break the chain first.');
  const base = me.units[baseUid], bf = FD(base);
  const blocked = ['stun', 'charm', 'broken'].find((x) => has(base, x));
  if (blocked) return toast(`${bf.name} is ${{ stun: 'stunned', charm: 'charmed', broken: 'staggered' }[blocked]} and can't lead a chain.`);
  const cap = bf.arrows.length === 1 ? 2 : bf.arrows.length === 2 ? 1 : 0;
  if (!cap) return toast('3-arrow servants can only join a chain, not lead one.');
  if ((plan.stacks[uid] || []).length) return toast('A chain leader can\'t join another chain.');
  if (has(u, 'charm')) return toast(`${FD(u).name} is Charmed and can't move.`);
  const cur = plan.stacks[baseUid] || [];
  if (cur.length >= cap) return toast(`${bf.name} can only take ${cap} partner${cap > 1 ? 's' : ''}.`);
  plan.slots[plan.slots.indexOf(uid)] = null;
  plan.stacks[baseUid] = [...cur, uid];
  delete plan.actions[uid];
  delete plan.actions[baseUid]; // a leader can only normal attack while stacked
  plan.ops.push({ type: 'join', uid, base: baseUid });
  sel = uid;
  return true;
}
$('#btnEnd').onclick = () => {
  if (!canPlan()) return;
  socket.emit('lock', { ops: plan.ops, actions: plan.actions });
  plan.locked = true; sel = null; mode = null;
  render();
};
socket.on('fail', () => { if (plan && plan.locked) { plan.locked = false; render(); } });
$('#btnReset').onclick = () => { if (canPlan()) { resetPlan(); render(); } };

// ---------- playback ----------
function appendLogs(lines) {
  const box = $('#logList');
  for (const l of lines) {
    const d = document.createElement('div');
    d.textContent = l;
    d.className = (l.startsWith('—') ? 'turn ' : '') + 'new';
    box.appendChild(d);
  }
  while (box.children.length > 250) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}
function applySnap(snap) {
  view.turn = snap.turn; view.active = snap.active; view.wave = snap.wave;
  snap.sides.forEach((s, i) => { view.sides[i] = { ...view.sides[i], ...s }; });
}
const cardEl = (uid) => document.querySelector(`.card[data-uid="${uid}"], .mcard[data-uid="${uid}"]`);
function centerOf(el) { const r = el.getBoundingClientRect(), fr = $('#field').getBoundingClientRect(); return { x: r.left - fr.left + r.width / 2, y: r.top - fr.top + r.height / 2 }; }
function fxAt(el, kind) {
  if (!el) return;
  const c = centerOf(el);
  const fx = document.createElement('div');
  fx.className = 'fx ' + kind; fx.style.left = c.x + 'px'; fx.style.top = c.y + 'px';
  $('#field').appendChild(fx);
  setTimeout(() => fx.remove(), 800);
}
function shot(fromEl, toEl, ms) {
  if (!fromEl || !toEl) return;
  const a = centerOf(fromEl), b = centerOf(toEl);
  const fx = document.createElement('div');
  fx.className = 'fx shot'; fx.style.left = a.x + 'px'; fx.style.top = a.y + 'px';
  $('#field').appendChild(fx);
  fx.animate([{ left: a.x + 'px', top: a.y + 'px' }, { left: b.x + 'px', top: b.y + 'px' }], { duration: ms, easing: 'ease-in', fill: 'forwards' });
  setTimeout(() => fx.remove(), ms + 60);
}
function floats(events) {
  let i = 0;
  for (const e of events) {
    const card = e.uid && cardEl(e.uid);
    if (!card) continue;
    let txt = null, cls = '';
    let sub = '';
    if (e.t === 'dmg') {
      txt = String(e.n);
      cls = 'dmg ' + (e.eff === 'weak' ? 'eff-weak' : e.eff === 'resist' ? 'eff-resist' : 'eff-neutral');
      sub = [e.eff === 'weak' ? 'WEAK' : e.eff === 'resist' ? 'RESIST' : '', e.crit ? 'CRIT' : ''].filter(Boolean).join(' · ');
      card.classList.add('hitfx'); setTimeout(() => card.classList.remove('hitfx'), 400);
    }
    else if (e.t === 'heal') { txt = '+' + e.n; cls = 'heal'; }
    else if (e.t === 'block') { txt = 'BLOCK'; cls = 'info'; }
    else if (e.t === 'miss') { txt = 'MISS'; cls = 'info'; }
    else if (e.t === 'reflect') { txt = 'REFLECT'; cls = 'info'; }
    else if (e.t === 'ko') { txt = 'KO!'; cls = 'crit'; }
    else if (e.t === 'break') { txt = 'BREAK!'; cls = 'crit'; }
    else if (e.t === 'status') { txt = (STATUS_SHORT[e.s] || e.s).toUpperCase(); cls = 'info'; }
    else if (e.t === 'enter') { txt = 'IN!'; cls = 'info'; }
    else if (e.t === 'form') { txt = e.form.toUpperCase() + '!'; cls = 'info'; }
    if (txt === null) continue;
    const el = document.createElement('div');
    el.className = 'float ' + cls;
    if (cls.startsWith('dmg')) el.innerHTML = `<b>${esc(txt)}</b>${sub ? `<small>${sub}</small>` : ''}`;
    else el.textContent = txt;
    const delay = i++ * 0.18;
    el.style.animationDelay = delay + 's';
    card.appendChild(el);
    setTimeout(() => el.remove(), (cls.startsWith('dmg') ? 2600 : 1800) + delay * 1000);
  }
}
function caption(text, sideIdx) {
  const c = $('#caption');
  if (!text) { c.classList.remove('show'); return; }
  c.textContent = text; c.className = 'caption show ' + (sideIdx === you ? 'mine' : sideIdx == null ? '' : 'enemy');
}
function turnBanner(text, mine) {
  const b = document.createElement('div');
  b.className = 'turnBanner ' + (mine ? 'mine' : 'enemy'); b.textContent = text;
  b.style.animationDuration = Math.max(speed, 0.6) + 's';
  document.body.appendChild(b); setTimeout(() => b.remove(), 1100 * Math.max(speed, 0.6));
}
function animFor(step, u) {
  const key = `${u.fid}.${step.kind}`;
  if (ANIMS[key]) return ANIMS[key];
  if (step.kind === 'skill' && step.skillKind === 'Support') return 'ring';
  if (step.kind === 'assist' || step.kind === 'effect') return 'burst';
  return FD(u).dmg === 'Arts' ? 'shot' : 'slash';
}

function laneOf(uid) {
  for (let si = 0; si < 2; si++) {
    const s = sideOf(si); if (!s) continue;
    const c = s.slots.indexOf(uid); if (c >= 0) return c;
    for (const [b, ps] of Object.entries(s.stacks || {})) if (ps.includes(uid)) return s.slots.indexOf(b);
  }
  return 9;
}
// announce Spirit activations one at a time, left to right
async function spiritSplash(events) {
  const seen = new Set();
  const list = events.filter((e) => e.t === 'spirit' && DATA.assists[e.aid] && !seen.has(e.uid) && seen.add(e.uid))
    .map((e) => ({ e, col: laneOf(e.uid), u: unitById(e.uid) }))
    .sort((a, b) => a.col - b.col || ((a.u && a.u.side) === you) - ((b.u && b.u.side) === you));
  for (const { e, u } of list) {
    const a = DATA.assists[e.aid];
    const el = document.createElement('div');
    const mine = u && u.side === you;
    el.className = 'spiritSplash ' + (mine ? 'mine' : 'enemy');
    el.style.animationDuration = (1.5 * speed) + 's';
    el.innerHTML = `<div class="spImg t-${tk(a.type)}">${spiritImg(a)}</div><div class="spTxt"><div class="spSkill">${esc(a.skillName)}</div><div class="spName">${esc(a.name)}${u ? ` · ${esc(FD(u).name)}` : ''}</div></div>`;
    document.body.appendChild(el);
    await wait(1250);
    setTimeout(() => el.remove(), 400 * speed);
  }
}

async function playStep(step) {
  const actorU = step.actor ? unitById(step.actor) : null;
  const ids = new Set(step.events.map((e) => e.uid || e.tgt).filter(Boolean));
  if (step.actor) ids.add(step.actor);
  spot = ['attack', 'skill', 'final', 'combo', 'assist', 'effect'].includes(step.kind) && ids.size ? ids : null;
  if (step.logs.length) appendLogs(step.logs);
  if (!['turn', 'wave', 'move'].includes(step.kind) && step.events.some((e) => e.t === 'spirit')) await spiritSplash(step.events);
  if (step.kind === 'turn') {
    applySnap(step.snap); render();
    turnBanner(step.side === you ? 'YOUR TURN' : `${sideOf(step.side).name.toUpperCase()}'S TURN`, step.side === you);
    await wait(1000); return;
  }
  if (step.kind === 'wave') { applySnap(step.snap); render(); turnBanner(step.label.toUpperCase(), true); await wait(1300); return; }
  if (step.kind === 'move') {
    const before = {};
    document.querySelectorAll('.card, .mcard').forEach((el) => { before[el.dataset.uid] = el.getBoundingClientRect(); });
    applySnap(step.snap); render();
    caption(step.label, step.side);
    let movedAny = false;
    document.querySelectorAll('.card, .mcard').forEach((el) => {
      const b = before[el.dataset.uid];
      if (!b) { el.animate([{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'none' }], { duration: 450 * speed }); movedAny = true; return; }
      const a = el.getBoundingClientRect();
      const dx = b.left - a.left, dy = b.top - a.top;
      if (Math.abs(dx) + Math.abs(dy) < 2) return;
      movedAny = true;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 600 * speed, easing: 'cubic-bezier(.2,.8,.2,1)' });
    });
    await wait(movedAny ? 1000 : 500);
    caption(null); return;
  }
  if (step.kind === 'final' && !step.small && actorU) {
    const f = FD(actorU);
    const fsWho = f.name;
    const o = $('#fsOverlay');
    o.innerHTML = `<div class="fsWrap ${actorU.boss ? 'bossFs' : ''}"><div class="fsPort" style="animation-duration:${1.9 * speed}s"><img src="${imgSrc(f)}" alt="" onerror="this.remove()"></div><div class="fsTitle">NOBLE PHANTASM</div><div class="fsName">${esc(step.label)}</div><div class="fsWho">${esc(fsWho)}</div></div>`;
    o.classList.add('open');
    await wait(1900);
    o.classList.remove('open');
    applySnap(step.snap); render();
    const tg = (step.targets || []).map(cardEl).filter(Boolean);
    $('#field').classList.add('shake'); setTimeout(() => $('#field').classList.remove('shake'), 520);
    tg.forEach((el) => fxAt(el, 'burst'));
    floats(step.events);
    await wait(1400);
    return;
  }
  caption(actorU ? `${FD(actorU).name}${step.label && step.label !== 'Attack' ? ' — ' + step.label : ''}` : step.label, actorU ? actorU.side : null);
  const actEl = actorU ? cardEl(actorU.uid) : null;
  if (actEl) actEl.classList.add('acting');
  await wait(350);
  const targets = (step.targets || []).map(cardEl).filter(Boolean);
  const kind = actorU ? animFor(step, actorU) : 'burst';
  if (actEl && targets.length && ['attack', 'skill', 'combo', 'final'].includes(step.kind)) {
    actEl.classList.add(actorU.side === you ? 'lunge-up' : 'lunge-down');
    await wait(220);
    if (kind === 'shot') { targets.forEach((t) => shot(actEl, t, 340 * speed)); await wait(350); }
    targets.forEach((t) => fxAt(t, kind === 'shot' ? 'burst' : kind));
  } else if (kind === 'ring' && actEl) fxAt(actEl, 'ring');
  else targets.forEach((t) => fxAt(t, 'burst'));
  await wait(150);
  applySnap(step.snap); render();
  const actEl2 = actorU ? cardEl(actorU.uid) : null;
  if (actEl2) actEl2.classList.add('acting');
  floats(step.events);
  await wait(step.kind === 'info' ? 800 : 1150);
  if (actEl2) actEl2.classList.remove('acting');
  caption(null);
  await wait(200);
}

async function playQueue() {
  try { return await playQueueInner(); } finally { spot = null; if (view) render(); }
}
async function playQueueInner() {
  playing = true;
  while (queue.length) {
    const { s, fresh } = queue.shift();
    if (!view || fresh) {
      view = JSON.parse(JSON.stringify(s));
      $('#logList').innerHTML = '';
      const tl = s.timeline || [];
      const lastTurn = Math.max(0, tl.map((t) => t.kind).lastIndexOf('turn'));
      const replay = tl.slice(lastTurn);
      const replayLogs = replay.reduce((n, t) => n + t.logs.length, 0);
      appendLogs(s.log.slice(0, Math.max(0, s.log.length - replayLogs)));
      if (replay.length && replay[0].snap) applySnap(replay[0].snap);
      render();
      for (const stp of replay) await playStep(stp);
    } else {
      plan = null; sel = null; mode = null;
      view.phase = 'resolving'; render();
      for (const stp of s.timeline || []) await playStep(stp);
    }
    view = JSON.parse(JSON.stringify(s));
  }
  playing = false;
  resetPlan();
  render();
  renderResult();
}

function statsHTML() {
  const S = view.stats || {};
  const rows = (si) => {
    const ids = new Set(Object.keys(sideOf(si).units));
    for (const [uid, x] of Object.entries(S)) if (x.side === si) ids.add(uid);
    return [...ids].map((uid) => {
      const u = sideOf(si).units[uid] || S[uid];
      const x = S[uid] || {};
      const fid = (u && u.fid) || x.fid;
      if (!DATA.fighters[fid] && !(DATA.bosses || {})[fid]) return '';
      const f0 = FD({ fid, skin: (u && u.skin) || x.skin });
      const f = { ...f0, art: f0.baseArt || f0.art, name: DATA.fighters[fid] && DATA.fighters[fid].forms ? DATA.fighters[fid].name : f0.name };
      const ko = sideOf(si).units[uid] ? sideOf(si).units[uid].ko : true;
      const a = (u && u.aid) || x.aid;
      return { html: `<tr class="${ko ? 'ko' : ''}"><td class="who"><div class="whoIn">${portrait(f)}<span>${esc(f.name)}${x.wave && view.mode === 'pve' && si === 1 ? ` <i class="muted">W${x.wave}</i>` : ''}${a && DATA.assists[a] ? `<br><small class="muted">${esc(DATA.assists[a].name)}</small>` : ''}</span></div></td><td>${x.dealt || 0}</td><td>${x.taken || 0}</td><td>${x.healed || 0}</td><td>${x.kos || 0}</td><td>${x.skills || 0}</td><td>${x.fs || 0}</td><td>${x.stuns || 0}</td></tr>`, dealt: x.dealt || 0 };
    }).filter(Boolean).sort((p, q) => q.dealt - p.dealt).map((r) => r.html).join('');
  };
  const table = (si, title) => `<h4>${esc(title)}</h4><table class="bstats"><thead><tr><th>Servant</th><th title="Damage dealt">Dealt</th><th title="Damage taken">Taken</th><th title="HP healed">Healed</th><th>KOs</th><th title="Skills used">Skills</th><th title="Noble Phantasms">NP</th><th title="Stuns and Charms landed">Stuns</th></tr></thead><tbody>${rows(si)}</tbody></table>`;
  return `<div class="statsWrap">${table(you, sideOf(you).name + ' (you)')}${table(1 - you, view.mode === 'pve' ? 'CPU waves' : sideOf(1 - you).name)}</div>`;
}
$('#btnResults').onclick = () => { $('#result').classList.add('open'); $('#btnResults').hidden = true; };
function renderResult() {
  const r = $('#result');
  $('#btnResults').hidden = true;
  if (!view || view.phase !== 'over') { r.classList.remove('open'); return; }
  const win = view.winner === you;
  const txt = view.winner === -1 ? 'DRAW' : win ? 'VICTORY' : 'DEFEAT';
  const best = view.rush ? Math.max(view.bossesBeaten || 0, +(localStorage.getItem('fgoif-rush-best') || 0)) : 0;
  if (view.rush) localStorage.setItem('fgoif-rush-best', best);
  const sub = view.rush ? `${win ? 'Every boss defeated!' : `Bosses defeated: ${view.bossesBeaten || 0} of ${view.waves}.`} Best: ${best}.`
    : view.mode === 'pve' ? (win ? `All ${view.waves} waves cleared!` : `Fell on wave ${view.wave}.`) : view.winner === -1 ? '' : `${esc(view.sides[view.winner].name)} wins!`;
  r.innerHTML = `<div class="sheet result"><div class="muted">BATTLE OVER</div><div class="big-t">${txt}</div><p>${sub}</p>${statsHTML()}<div class="stack"><button class="big" id="btnRematch">Rematch</button><button class="ghost" id="btnBoard">View board</button><button class="ghost" id="btnHome">Home</button></div></div>`;
  setTimeout(() => r.classList.add('open'), 600);
  $('#btnBoard').onclick = () => { r.classList.remove('open'); $('#btnResults').hidden = false; };
  $('#btnRematch').onclick = () => { r.classList.remove('open'); view = null; seenKey = ''; socket.emit('rematch'); };
  $('#btnHome').onclick = leave;
}


// ---------- Dex ----------
const dex = { tab: 'f', q: '', type: '', back: 'home' };
const STAT_KEYS = [['hp', 'HP'], ['atk', 'ATK'], ['def', 'DEF'], ['crit', 'Crit'], ['deathRate', 'Death']];
const LANE_OF = { L: 1, F: 2, R: 3 };
function rangeHTML(label, pat, note) {
  const hit = new Set(pat.none ? [] : pat.all ? [0, 1, 2, 3, 4] : pat.arrows.map((a) => LANE_OF[a]));
  const row = (cls, fn) => `<div class="rrow">${[0, 1, 2, 3, 4].map((c) => `<i class="${cls} ${fn(c)}"></i>`).join('')}</div>`;
  return `<div class="range"><div class="rlbl">${esc(label)}</div>
    ${row('en', (c) => (hit.has(c) ? 'hit' : ''))}
    ${row('me', (c) => (c === 2 ? 'self' : ''))}
    ${arrowsHTML(pat, false)}
    <div class="rnote">${esc(note || (pat.none ? 'No attack' : pat.all ? 'Every enemy' : `${hit.size} lane${hit.size === 1 ? '' : 's'}`))}</div></div>`;
}
function statBars(o, max, fmt) {
  return `<div class="sbars">${STAT_KEYS.map(([k, l]) => `<div class="sbar"><span class="sl">${l}</span><span class="st"><i style="width:${Math.min(100, (o[k] / max[k]) * 100)}%"></i></span><b>${fmt ? fmt(k, o[k]) : o[k]}</b></div>`).join('')}</div>`;
}
const FMAX = { hp: 140, atk: 125, def: 100, crit: 20, deathRate: 65 };
const SMAX = { hp: 15, patk: 15, pdef: 15, satk: 15, sdef: 15 };
function openDex(tab, id) {
  const cur = document.querySelector('.screen.active');
  if (cur && cur.id !== 'dex') dex.back = cur.id;
  dex.tab = tab || dex.tab;
  show('dex'); renderDex();
  if (id) openDexEntry(dex.tab, id);
}
function renderDex() {
  if (!DATA) return;
  document.querySelectorAll('#dexTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === dex.tab));
  document.querySelectorAll('#dexTypes button').forEach((b) => b.classList.toggle('on', b.dataset.type === dex.type));
  const q = dex.q.toLowerCase();
  const match = (x) => (!dex.type || x.type === dex.type || (x.forms && Object.values(x.forms).some((fm) => fm.type === dex.type))) && (!q || x.name.toLowerCase().includes(q) || x.series.toLowerCase().includes(q));
  const ceMatch = (a) => !q || a.name.toLowerCase().includes(q) || (a.servantName || '').toLowerCase().includes(q) || a.skillName.toLowerCase().includes(q);
  const list = dex.tab === 'f' ? Object.values(DATA.fighters).filter(match).sort(bySort) : Object.values(DATA.assists).filter(ceMatch).sort(ceSort);
  $('#dexCount').textContent = `${list.length} ${dex.tab === 'f' ? 'servants' : 'CEs'}`;
  $('#dexGrid').innerHTML = list.map((x) => dex.tab === 'f'
    ? `<div class="gcell" data-id="${x.id}">${portrait(x)}${noTag(x)}<div class="gstars">${starsHTML(x.rarity)}</div><div class="nm">${ci(x.type)} ${esc(x.name)}</div>${(x.skins || []).length ? `<span class="skinct">${x.skins.length + 1}</span>` : ''}</div>`
    : `<div class="gcell sp" data-id="${x.id}"><div class="portrait spP">${spiritImg(x)}</div><div class="gstars">${starsHTML(x.rarity)}</div>${x.bond ? '<span class="spBadges"><i title="Bond CE">Bond</i></span>' : ''}<div class="nm">${esc(x.name)}</div></div>`).join('') || '<p class="muted">Nothing matches.</p>';
  $('#dexGrid').querySelectorAll('.gcell').forEach((c) => c.onclick = () => openDexEntry(dex.tab, c.dataset.id));
}
function openDexEntry(tab, id, opt = {}) {
  const el = $('#dexSheet .sheet');
  if (tab === 'f' && opt.pick && opt.skin === undefined) { const t = team.find((x) => x.fid === id); if (t) opt = { ...opt, skin: t.skin || null, form: opt.form || t.form }; }
  el.innerHTML = tab === 'f' ? fighterDex(DATA.fighters[id], opt) : spiritDex(DATA.assists[id], opt);
  const eq = el.querySelector('[data-equip]');
  if (eq) eq.onclick = () => {
    const t = team[opt.equip]; if (!t) return;
    if (t.aid === id) t.aid = null;
    else { team.forEach((x) => { if (x.aid === id) x.aid = null; }); t.aid = id; }
    saveTeam(); $('#dexSheet').classList.remove('open'); show('builder'); renderBuilder();
  };
  $('#dexSheet').classList.add('open');
  el.classList.toggle('picking', !!opt.pick);
  el.scrollTop = 0;
  const tEntry = () => team.find((t) => t.fid === id);
  el.querySelectorAll('[data-skin]').forEach((b) => b.onclick = () => {
    const sk = b.dataset.skin || null;
    if (opt.pick && tEntry()) { tEntry().skin = sk || undefined; saveTeam(); renderBuilder(); }
    openDexEntry('f', id, { ...opt, skin: sk });
  });
  el.querySelectorAll('[data-form]').forEach((b) => b.onclick = () => {
    if (opt.pick && tEntry()) { tEntry().form = b.dataset.form; saveTeam(); renderBuilder(); }
    openDexEntry('f', id, { ...opt, form: b.dataset.form });
  });
  const pk = el.querySelector('[data-pick]');
  if (pk) pk.onclick = () => {
    if (tEntry()) team = team.filter((t) => t.fid !== id);
    else if (team.length < 6 && teamCost() + DATA.fighters[id].cost <= (DATA.teamCost || 999)) team.push({ fid: id, aid: null, skin: opt.skin || undefined, form: opt.form || undefined });
    saveTeam(); renderBuilder(); $('#dexSheet').classList.remove('open');
  };
  el.querySelectorAll('[data-gof]').forEach((b) => b.onclick = () => openDexEntry('f', b.dataset.gof));
  el.querySelectorAll('[data-gos]').forEach((b) => b.onclick = () => openDexEntry('s', b.dataset.gos));
  el.querySelector('.dexClose').onclick = () => $('#dexSheet').classList.remove('open');
}
function fighterDex(f0, opt) {
  const form = f0.forms ? (opt.form || f0.startForm) : null;
  const f = form ? { ...f0, ...f0.forms[form] } : f0;
  const fin = (form && f0.forms[form].final) || f0.final;
  const skins = costumesOf(f0);
  const sk = skins.find((c) => (c.id || null) === (opt.skin || null)) || skins[0];
  const big = form && f0.id !== 'pyra' ? sk.art : form ? f.art : sk.art;
  const unit = { form };
  const normal = pattern(f, unit, { type: 'attack' });
  let skillRanges;
  if (f0.id === 'kirby') skillRanges = rangeHTML('Skill', { arrows: ['F'], all: false, none: false }, 'Uses the copied skill');
  else if (f.skill.choices && f.skill.choices.length) {
    const seen = new Map();
    for (const c of f.skill.choices) { const p = pattern(f, unit, { type: 'skill', choice: c }); const k = JSON.stringify(p); if (!seen.has(k)) seen.set(k, { p, names: [] }); seen.get(k).names.push(c); }
    skillRanges = [...seen.values()].map((v) => rangeHTML(seen.size > 1 ? `Skill · ${v.names.join('/')}` : 'Skill', v.p)).join('');
  } else {
    const p = pattern(f, unit, { type: 'skill' });
    const nxt = f0.formOrder ? f0.formOrder[(f0.formOrder.indexOf(form) + 1) % f0.formOrder.length] : null;
    skillRanges = rangeHTML('Skill', p, nxt ? `Attacks as ${nxt}` : f.skill.kind !== 'Attack' && p.none ? 'No attack' : null);
  }
  const bond = DATA.assists[f0.bond];
  return `<button class="ghost small dexClose">✕</button>
  <div class="dexHead"><div class="dexArt">${portrait({ art: big })}</div>
    <div><h2>${esc(sk.display || f0.name)}</h2><div class="muted">#${f0.noLabel || f0.no} · ${starsHTML(f0.rarity)} · ${esc(f0.type)} · Cost ${f0.cost}</div>
    <div class="chips"><span class="chip">${ci(f.type)} ${f.type}</span>${cardChip(f.dmg, 'Attacks')}${cardChip(f.npCard, 'NP')}<span class="chip">Weak: ${f.weak}</span><span class="chip">Break ${f.break}</span></div></div></div>
  ${skins.length > 1 ? `<div class="dexSec">Costumes</div><div class="skinRow">${skins.map((c) => `<button class="skinT ${c === sk ? 'on' : ''}" data-skin="${c.id || ''}" title="${esc(c.name)}">${portrait({ art: c.art })}<small>${esc(c.name)}</small></button>`).join('')}</div>` : ''}
  ${form ? `<div class="dexSec">${f0.id === 'pt' ? 'Pokémon' : 'Blades'}</div><div class="seg">${f0.formOrder.map((fn) => `<button class="${fn === form ? 'on' : ''}" data-form="${fn}">${esc(fn)}</button>`).join('')}</div>` : ''}
  <div class="dexSec">Stats <span class="muted">· deck ${esc(f.deck)} · star gen ${f.starGen}% · star absorb ${f.starAbsorb} · NP ${f.npHits} hit${f.npHits > 1 ? 's' : ''}</span></div>
  ${statBars(f, FMAX, (k, v) => (k === 'hp' ? v * 10 : k === 'crit' || k === 'deathRate' ? v + '%' : v))}
  <div class="dexSec">Attack range</div>
  <div class="ranges">${rangeHTML('Normal attack', normal)}${skillRanges}${rangeHTML('Noble Phantasm', pattern(f, unit, { type: 'final' }), f.final.shape === 'none' ? 'Supports allies' : null)}</div>
  <div class="dexSec">Skill</div>
  <p><b>${esc(f.skill.name)}</b> <span class="muted">${f.skill.kind} · CD ${f.skill.cd} · ready turn ${f.skill.startCd + 1}</span><br>${esc(f.skill.text)}</p>
  <div class="dexSec">Noble Phantasm <span class="muted">· ${cardWord(f.npCard)}</span></div>
  <p><b>${esc(fin.name)}</b><br>${esc(fin.text)}</p>
  ${f.traits && f.traits.length ? `<div class="dexSec">Traits</div><div class="chipRow">${f.traits.map((x) => `<span class="chip">${esc(x)}</span>`).join('')}</div>` : ''}
  ${opt.pick ? (() => { const inT = team.some((t) => t.fid === f0.id); const cap = DATA.teamCost || 999; const overC = !inT && teamCost() + f0.cost > cap; return `<div class="pickBar"><button class="big ${inT ? 'danger' : ''}" data-pick ${!inT && (team.length >= 6 || overC) ? 'disabled' : ''}>${inT ? 'Remove from team' : team.length >= 6 ? 'Team is full' : overC ? `Over cost (${teamCost()} + ${f0.cost} > ${cap})` : `Add to team · ${team.length < 3 ? `Starter ${team.length + 1}` : `Bench ${team.length - 2}`} · cost ${teamCost() + f0.cost}/${cap}`}</button></div>`; })() : ''}
  ${bond ? `<div class="dexSec">Bond CE</div><div class="chipRow"><button class="chip link" data-gos="${bond.id}">${spiritIcon(bond)} ${esc(bond.name)}</button></div><p class="muted" style="margin-top:4px">${esc(bond.effectText)}</p>` : ''}`;
}
function spiritDex(a, opt = {}) {
  const f = a.servant ? DATA.fighters[a.servant] : null;
  const equip = opt.equip != null && team[opt.equip] ? (() => {
    const t = team[opt.equip], fn = DATA.fighters[t.fid].name;
    if (a.servant && a.servant !== t.fid) return `<div class="pickBar"><button class="big" disabled>Only for ${esc(a.servantName)}</button></div>`;
    const other = team.findIndex((x, j) => j !== opt.equip && x.aid === a.id);
    const cap = DATA.teamCost || 999;
    const after = teamCost() - ((DATA.assists[t.aid] || {}).fgoCost || 0) + a.fgoCost - (other >= 0 ? a.fgoCost : 0);
    if (t.aid !== a.id && after > cap) return `<div class="pickBar"><button class="big" disabled>Over cost (${after} > ${cap})</button></div>`;
    const lbl = t.aid === a.id ? `Remove from ${fn}` : other >= 0 ? `Move from ${DATA.fighters[team[other].fid].name} to ${fn}` : `Equip on ${fn} · cost ${after}/${cap}`;
    return `<div class="pickBar"><button class="big ${t.aid === a.id ? 'danger' : ''}" data-equip>${esc(lbl)}</button></div>`;
  })() : '';
  return `<button class="ghost small dexClose">✕</button>
  <div class="dexHead"><div class="dexArt"><div class="portrait spP">${spiritImg(a)}</div></div>
    <div><h2>${esc(a.name)}</h2><div class="muted">${starsHTML(a.rarity)} · ${a.bond ? `Bond CE · ${esc(a.servantName)}` : 'Craft Essence'} · Cost ${a.fgoCost}</div>
    <div class="chips"><span class="chip">${esc(a.skillName)}</span><span class="chip">Passive</span></div></div></div>
  <div class="dexSec">Effect</div>
  <p>${esc(a.effectText)}</p>
  <p class="muted">${a.bond ? `Only works when equipped to ${esc(a.servantName)}. ` : 'Each CE can be used once per team. '}Each servant can equip one CE. CEs count toward team cost.</p>
  ${equip}
  ${f ? `<div class="dexSec">Servant</div><div class="chipRow"><button class="chip link" data-gof="${f.id}">${ci(f.type)}${esc(f.name)}</button></div>` : ''}`;
}
const DATA_TYPE_BONUS = 1;
$('#btnDex').onclick = () => openDex('f');
$('#btnDex2').onclick = () => openDex('f');
$('#btnDexBack').onclick = () => { $('#dexSheet').classList.remove('open'); show(dex.back || 'home'); if (dex.back === 'builder') renderBuilder(); };
document.querySelectorAll('#dexTabs button').forEach((b) => b.onclick = () => { dex.tab = b.dataset.tab; renderDex(); });
document.querySelectorAll('#dexTypes button').forEach((b) => b.onclick = () => { dex.type = dex.type === b.dataset.type ? '' : b.dataset.type; renderDex(); });
$('#dexSearch').oninput = (e) => { dex.q = e.target.value; renderDex(); };
$('#dexSheet').onclick = (e) => { if (e.target.id === 'dexSheet') $('#dexSheet').classList.remove('open'); };


// ---------- Spirit picker (team building) ----------
const sp = { slot: 0, q: '', type: '', series: '', mSeries: false, mType: false };
// CE order: regular CEs by rarity (high first) then name, then Bond CEs by servant number
const ceSort = (a, b) => (a.bond - b.bond) || (a.bond ? (a.no - b.no) : (b.rarity - a.rarity) || a.name.localeCompare(b.name));
function openSpiritPick(i) {
  sp.slot = i; sp.q = ''; $('#spSearch').value = '';
  show('spiritPick'); renderSpiritPick(); window.scrollTo(0, 0);
}
function renderSpiritPick() {
  const t = team[sp.slot];
  if (!DATA || !t) { show('builder'); return; }
  const f = FD(t), f0 = DATA.fighters[t.fid];
  const cur = t.aid && DATA.assists[t.aid];
  $('#spFor').innerHTML = `${portrait({ art: f.art })}<div class="spForTxt"><div class="muted">${sp.slot < 3 ? `Starter ${sp.slot + 1}` : `Bench ${sp.slot - 2}`}</div><b>${esc(f0.name)}</b><div class="muted">${ci(f.type)} ${f.type} · ${starsHTML(f0.rarity)}</div></div>
    <div class="spCost">Team cost <b class="${teamCost() > (DATA.teamCost || 999) ? 'over' : ''}">${teamCost()}</b> / ${DATA.teamCost}</div>
    ${cur ? `<div class="spCur">${spiritIcon(cur)}<span>${esc(cur.name)}</span><button class="ghost small" id="spNone">Remove</button></div>` : '<div class="spCur muted">No CE yet</div>'}`;
  const nb = $('#spNone'); if (nb) nb.onclick = () => { t.aid = null; saveTeam(); renderSpiritPick(); };
  document.querySelectorAll('#spMatch [data-m]').forEach((b) => b.classList.toggle('on', b.dataset.m === (sp.m || 'all')));
  document.querySelectorAll('#spiritPick .sortSeg button').forEach((b) => b.classList.toggle('on', b.dataset.sort === sortBy));
  const q = sp.q.toLowerCase();
  const owner = new Map(); team.forEach((x, j) => { if (x.aid && j !== sp.slot) owner.set(x.aid, DATA.fighters[x.fid].name); });
  const m = sp.m || 'all';
  const list = Object.values(DATA.assists).filter((a) => (!a.servant || a.servant === t.fid) &&
    (!q || a.name.toLowerCase().includes(q) || a.skillName.toLowerCase().includes(q) || a.effectText.toLowerCase().includes(q)) &&
    (m === 'all' || (m === 'bond' ? a.bond : m === 'low' ? !a.bond && a.rarity <= 2 : !a.bond && a.rarity === +m))).sort(ceSort);
  $('#spGrid').innerHTML = list.map((a) => `<div class="gcell sp ${a.id === t.aid ? 'picked' : ''} ${owner.has(a.id) ? 'taken' : ''}" data-id="${a.id}">
      <div class="portrait spP">${spiritImg(a)}</div><div class="gstars">${starsHTML(a.rarity)}</div>
      ${a.bond ? '<span class="spBadges"><i title="Bond CE">Bond</i></span>' : ''}
      <span class="costTag ${a.id !== t.aid && teamCost() - ((DATA.assists[t.aid] || {}).fgoCost || 0) + a.fgoCost > (DATA.teamCost || 999) ? 'over' : ''}">${a.fgoCost}</span>
      <div class="nm">${esc(a.name)}</div><div class="ceEff">${esc(a.skillName)}</div>
      ${owner.has(a.id) ? `<div class="onWho">On ${esc(owner.get(a.id))}</div>` : ''}</div>`).join('') || '<p class="muted" style="padding:12px">No CEs match.</p>';
  $('#spGrid').querySelectorAll('.gcell').forEach((c) => c.onclick = () => openDexEntry('s', c.dataset.id, { equip: sp.slot }));
}
$('#spSearch').oninput = (e) => { sp.q = e.target.value; renderSpiritPick(); };
document.querySelectorAll('#spMatch [data-m]').forEach((b) => b.onclick = () => { sp.m = b.dataset.m; renderSpiritPick(); });
$('#btnSpBack').onclick = () => { show('builder'); renderBuilder(); };

// ---------- Opponent lineup: only what you've seen ----------
function renderFoes() {
  if (!view) return;
  const s = sideOf(1 - you);
  const rows = [];
  const add = (uid, where) => { const u = s.units[uid]; if (u && !rows.some((r) => r.u.uid === uid)) rows.push({ u, where }); };
  s.slots.forEach((uid, c) => { if (!uid) return; add(uid, `Lane ${c + 1}`); ((s.stacks || {})[uid] || []).forEach((p) => add(p, `Lane ${c + 1} · chain`)); });
  (s.bench || []).forEach((uid) => add(uid, 'Bench'));
  Object.keys(s.units).forEach((uid) => { if (s.units[uid].ko) add(uid, 'KO'); });
  $('#foes .sheet').innerHTML = `<button class="ghost small dexClose" id="foesClose">✕</button>
    <h2 style="margin:0 0 2px">${esc(s.name || 'Opponent')}</h2><div class="muted" style="margin-bottom:10px">CEs stay hidden until they activate.</div>
    ${rows.map(({ u, where }) => {
      const f = FD(u), f0 = DATA.fighters[u.fid] || f;
      if (u.boss) {
        const mv = (m) => `<li><b>${esc(m.name)}</b> ${dmgTag(m.dmg)} <span class="muted">${m.kind === 'cols' ? `${m.w} lane${m.w > 1 ? 's' : ''}` : m.kind === 'track' ? `${m.n} target${m.n > 1 ? 's' : ''}` : m.kind === 'all' ? 'every lane' : 'special'}${m.charge ? ' · charged' : ''}</span> — ${esc(m.text)}</li>`;
        return `<div class="foeRow boss">
          <div class="foeTop">${portrait(f)}<div><b>${esc(f.name)}</b> <span class="muted">Boss${u.phase === 2 ? ' · Phase 2' : ''}</span><div class="muted">${ci(f.type)} ${f.type} · mostly ${f.dmg === 'Phys' ? 'Physical' : 'Special'} · weak ${f.weak.toLowerCase()} · break ${f.break} · immune to Stun, Sleep, Freeze, Slow</div>
          <div class="hpline"><span class="hpbar"><i style="width:${Math.max(0, Math.round((u.hp / u.maxHp) * 100))}%"></i></span><small>${u.hp}/${u.maxHp}</small></div></div></div>
          <p class="intentLine">${intentText(u) || ''}</p>
          <div class="dexSec">Moves</div><ul class="bossMoves">${f.p1.map(mv).join('')}</ul>
          <div class="dexSec">Below half HP</div><ul class="bossMoves">${f.p2.map(mv).join('')}${f.dive ? mv(f.dive) : ''}</ul>
          <div class="dexSec">Ultimate</div><ul class="bossMoves">${mv(f.ult)}</ul>
        </div>`;
      }
      const fin = (u.form && f0.forms && f0.forms[u.form].final) || f0.final;
      const a = u.aid && DATA.assists[u.aid];
      return `<div class="foeRow ${u.ko ? 'ko' : ''}">
        <div class="foeTop" data-dexf="${u.fid}" data-form="${u.form || ''}" data-skin="${u.skin || ''}">${portrait(f)}
          <div><b>${esc(f.name)}</b><div class="muted">${ci(f.type)} ${f.type} · attacks ${cardWord(f.dmg)} · NP ${cardWord(u.npMode || f.npCard)} · ${where}</div>
          <div class="hpline"><span class="hpbar"><i style="width:${Math.max(0, Math.round((u.hp / u.maxHp) * 100))}%"></i></span><small>${u.hp}/${u.maxHp}</small></div></div></div>
        <p><b>${esc(f.skill.name)}</b> <span class="muted">${f.skill.kind}${u.cd > 0 ? ` · ready in ${u.cd}` : ' · ready'}</span><br>${esc(f.skill.text)}</p>
        <p><b>${esc(fin.name)}</b> <span class="muted">Noble Phantasm</span><br>${esc(fin.text)}</p>
        ${a && u.revealed ? `<div class="foeSpirit">${spiritIcon(a)}<div><b>${esc(a.name)}</b> <span class="muted">· ${esc(a.skillName)} · ${esc(a.trigger)}</span><br>${esc(a.effectText)}</div></div>`
          : `<div class="foeSpirit hidden"><span class="sicon q">?</span><div class="muted">${a ? 'CE hidden — revealed once it activates.' : 'No CE seen yet.'}</div></div>`}
      </div>`;
    }).join('')}`;
  $('#foesClose').onclick = () => $('#foes').classList.remove('open');
  $('#foes .sheet').querySelectorAll('[data-dexf]').forEach((d) => d.onclick = () => openDexEntry('f', d.dataset.dexf, { form: d.dataset.form || undefined, skin: d.dataset.skin || null }));
}
$('#btnFoes').onclick = () => { renderFoes(); $('#foes').classList.add('open'); };
$('#foes').onclick = (e) => { if (e.target.id === 'foes') $('#foes').classList.remove('open'); };


// ---------- Boss card ----------
// Physical vs Special label for boss moves
const dmgTag = (d) => (d ? `<span class="dmgTag ${d === 'Phys' ? 'phys' : 'spec'}">${d === 'Phys' ? 'Physical' : 'Special'}</span>` : '');
function intentText(b) {
  const it = b.intent;
  if (!it) return '';
  if (b.flying) return `<b>Airborne</b> · out of reach — dives next turn`;
  const where = it.kind === 'cols' ? `lane${it.cols.length > 1 ? 's' : ''} ${it.cols.map((c) => c + 1).join(', ')}` : it.kind === 'all' ? 'every lane' : it.kind === 'track' ? `${it.n} fighter${it.n > 1 ? 's' : ''} it picks${it.pick === 'lowest' ? ' (weakest)' : it.pick === 'highest' ? ' (healthiest)' : ''}` : '';
  const charge = it.charge ? (it.stage === 'charge' ? 'Charges up: ' : '<span class="go">FIRES:</span> ') : '';
  return `<span class="lbl">NEXT</span> ${charge}<b>${esc(it.name)}</b> ${dmgTag(it.dmg)}${where ? ` → ${where}` : ''}`;
}
function bossCardHTML(b) {
  const f = FD(b);
  const hpPct = Math.max(0, b.hp / b.maxHp * 100);
  const pips = Array.from({ length: f.break }, (_, i) => `<i class="${i < b.breakCount ? 'on' : ''}"></i>`).join('');
  const sts = Object.entries(b.statuses || {}).filter(([, n]) => n > 0).map(([s]) => `<span>${STATUS_SHORT[s] || s}</span>`);
  return `<div class="card bossCard ${(b.statuses || {}).broken ? 'broken' : ''} ${b.flying ? 'flying' : ''} ${b.phase === 2 ? 'p2' : ''}" data-uid="${b.uid}">
    <div class="bossTop"><span class="bossName">${ci(f.type)}${esc(f.name)}</span>${b.phase === 2 ? '<span class="p2tag">PHASE 2</span>' : ''}<span class="weakTag">weak ${f.weak === 'Front' ? 'front' : f.weak === 'Left' ? 'left' : 'right'}</span></div>
    ${portrait(f)}
    <div class="bar2 hp ${hpPct < 25 ? 'low' : hpPct < 55 ? 'mid' : ''}"><i style="width:${hpPct}%"></i><span class="half"></span></div>
    <div class="hpnum"><span>${b.hp} / ${b.maxHp}</span><span class="pips">${pips}</span></div>
    <div class="sts">${sts.join('')}</div>
    <div class="intent ${b.intent && b.intent.charge && b.intent.stage === 'ready' ? 'hot' : ''}">${intentText(b)}</div>
  </div>`;
}


// ---------- drag fighters between lanes ----------
// Drop on an empty lane = move there (a combo partner disbands into it). Drop on a fighter = join its combo as a partner;
// if that fighter can't take another partner, the dragged fighter just returns to where it was.
let drag = null, dragJustEnded = false;
function dragStart(e, uid) {
  if (!canPlan() || e.button > 0) return;
  if (e.pointerType === 'mouse') e.preventDefault(); // no native image drag
  drag = { uid, x: e.clientX, y: e.clientY, el: e.currentTarget, ghost: null, over: null, pid: e.pointerId };
  window.addEventListener('pointermove', dragMove);
  window.addEventListener('pointerup', dragEnd);
  window.addEventListener('pointercancel', dragCancel);
}
function dragSlotAt(x, y) {
  const el = document.elementFromPoint(x, y);
  const slot = el && el.closest('#myRow .slot');
  return slot ? +slot.dataset.col : null;
}
function dragMove(e) {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.ghost) {
    if (Math.hypot(dx, dy) < 10) return;
    const r = drag.el.getBoundingClientRect();
    const g = drag.el.cloneNode(true);
    g.classList.add('dragGhost'); g.style.width = r.width + 'px'; g.style.height = r.height + 'px';
    document.body.appendChild(g);
    drag.ghost = g; drag.ox = drag.x - r.left; drag.oy = drag.y - r.top;
    drag.el.classList.add('dragSource');
    $('#myRow').classList.add('dragging');
  }
  e.preventDefault();
  drag.ghost.style.transform = `translate(${e.clientX - drag.ox}px, ${e.clientY - drag.oy - 24}px) scale(.85)`;
  drag.ghost.style.display = 'none';
  const col = dragSlotAt(e.clientX, e.clientY);
  drag.ghost.style.display = '';
  if (col !== drag.over) {
    document.querySelectorAll('#myRow .slot.dropHere, #myRow .slot.dropCombo').forEach((s) => s.classList.remove('dropHere', 'dropCombo'));
    drag.over = col;
    if (col != null) {
      const s = document.querySelector(`#myRow .slot[data-col="${col}"]`);
      const occ = plan.slots[col];
      if (s && occ !== drag.uid) s.classList.add(occ ? 'dropCombo' : 'dropHere');
    }
  }
}
function dragCleanup() {
  window.removeEventListener('pointermove', dragMove);
  window.removeEventListener('pointerup', dragEnd);
  window.removeEventListener('pointercancel', dragCancel);
  if (drag && drag.ghost) drag.ghost.remove();
  $('#myRow').classList.remove('dragging');
  drag = null;
}
function dragCancel() { const had = drag && drag.ghost; dragCleanup(); if (had) render(); }
function dragEnd(e) {
  if (!drag) return;
  const d = drag;
  if (!d.ghost) { dragCleanup(); return; } // a plain tap: let the click handlers run
  d.ghost.style.display = 'none';
  const col = dragSlotAt(e.clientX, e.clientY);
  dragCleanup();
  dragJustEnded = true; setTimeout(() => { dragJustEnded = false; }, 0);
  if (col != null && canPlan()) {
    const occ = plan.slots[col];
    const isPartner = !!leaderOfUid(you, d.uid);
    if (!occ) { if (isPartner) planDisband(d.uid, col); else planMove(d.uid, col); sel = null; mode = null; }
    else if (occ !== d.uid && occ !== leaderOfUid(you, d.uid)) {
      if (planCombo(d.uid, occ)) { mode = null; toast(`${FD(sideOf(you).units[d.uid]).name} chains with ${FD(sideOf(you).units[occ]).name}`, true); }
    }
  }
  render();
}
