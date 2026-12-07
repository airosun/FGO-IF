const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { fighters, assists, statuses, bosses, AFFINITY, CLASS_BASE, ALL_CLASSES, CLASSES, TEAM_COST } = require('./src/data');
const engine = require('./src/engine');

const app = express();
app.set('trust proxy', 1); // Render sits in front: use the client's IP
app.use(express.static(path.join(__dirname, 'public')));
app.get('/api/data', (req, res) => res.json({ fighters, assists, statuses, bosses, affinity: AFFINITY, classBase: CLASS_BASE, allClasses: ALL_CLASSES, classes: CLASSES, teamCost: TEAM_COST }));
app.get('/healthz', (req, res) => res.send('ok'));

// ---- Sprite Studio: per-image focus (zoom + focal point) ----
const store = require('./src/store');
let FOCUS = {};
let focusReady = store.load().then((f) => { FOCUS = cleanFocus(f); console.log(`Focus: ${Object.keys(FOCUS).length} entries (${store.durable ? 'database' : 'file only, lost on restart'})`); })
  .catch((e) => { console.error('Focus load failed:', e.message); });
const KEY_RE = /^(spirit:)?[A-Za-z0-9_\-/]{1,80}$/;
const clampN = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
function cleanFocus(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (!KEY_RE.test(k) || !v || typeof v !== 'object') continue;
    out[k] = { x: Math.round(clampN(v.x, 0, 100, 50) * 10) / 10, y: Math.round(clampN(v.y, 0, 100, 50) * 10) / 10, z: Math.round(clampN(v.z, 0.3, 4, 1) * 100) / 100 };
    if (v.k != null) out[k].k = Math.round(clampN(v.k, 1, 4, 1) * 1000) / 1000;
  }
  return out;
}
function saveFocus() { store.saveFile(FOCUS); }
app.use('/api/focus', express.json({ limit: '200kb' }));
app.get('/api/focus', async (req, res) => { await focusReady; res.json(FOCUS); });
app.get('/api/focus/status', (req, res) => res.json({ durable: store.durable, locked: !process.env.STUDIO_KEY }));
// Saving needs the STUDIO_KEY env var; with none set, the Studio is read-only.
const crypto = require('crypto');
function keyOk(req) {
  const want = process.env.STUDIO_KEY || '';
  const got = String(req.get('x-studio-key') || '');
  if (!want || !got) return false;
  const a = crypto.createHash('sha256').update(want).digest();
  const b = crypto.createHash('sha256').update(got).digest();
  return crypto.timingSafeEqual(a, b);
}
const tries = new Map(); // ip -> { n, t } — slow down key guessing
function limited(req) {
  const ip = req.ip, now = Date.now(), r = tries.get(ip) || { n: 0, t: now };
  if (now - r.t > 10 * 60 * 1000) { r.n = 0; r.t = now; }
  tries.set(ip, r);
  return r.n >= 20;
}
app.post('/api/focus/check', (req, res) => {
  if (!process.env.STUDIO_KEY) return res.status(503).json({ error: 'Saving is turned off: no STUDIO_KEY is set on the server.' });
  if (limited(req)) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' });
  if (!keyOk(req)) { tries.get(req.ip).n++; return res.status(401).json({ error: 'Wrong key.' }); }
  res.json({ ok: true });
});
app.post('/api/focus', async (req, res) => {
  await focusReady;
  if (!process.env.STUDIO_KEY) return res.status(503).json({ error: 'Saving is turned off: no STUDIO_KEY is set on the server.' });
  if (limited(req)) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' });
  if (!keyOk(req)) { tries.get(req.ip).n++; return res.status(401).json({ error: 'Wrong key.' }); }
  const b = req.body || {};
  try {
    if (b.replace && typeof b.all === 'object') { FOCUS = cleanFocus(b.all); await store.replaceAll(FOCUS); } // import a whole file
    else if (b.merge && typeof b.all === 'object') { const add = cleanFocus(b.all); for (const [k, v] of Object.entries(add)) { FOCUS[k] = v; await store.set(k, v); } } // restore a device backup
    else if (typeof b.key === 'string' && KEY_RE.test(b.key)) {
      if (b.reset) { delete FOCUS[b.key]; await store.del(b.key); }
      else { FOCUS[b.key] = cleanFocus({ [b.key]: b })[b.key]; await store.set(b.key, FOCUS[b.key]); }
    } else return res.status(400).json({ error: 'Bad focus entry.' });
  } catch (e) {
    console.error('Focus save failed:', e.message);
    return res.status(500).json({ error: 'Could not save to the database. Try again.' });
  }
  saveFocus();
  io.emit('focus', FOCUS);
  res.json({ ok: true, focus: FOCUS });
});

const server = http.createServer(app);
const io = new Server(server);

const rooms = new Map(); // code -> room
const CPU_DELAY = 600;

const code = () => {
  let c;
  do { c = Math.random().toString(36).slice(2, 6).toUpperCase(); } while (rooms.has(c));
  return c;
};

function publicRoom(room) {
  return {
    code: room.code, mode: room.mode, started: !!room.state,
    players: room.players.map((p) => (p ? { name: p.name, ready: !!p.team, connected: !!p.socketId } : null)),
  };
}

function emitRoom(room) {
  room.players.forEach((p, i) => {
    if (!p || !p.socketId) return;
    io.to(p.socketId).emit('room', { ...publicRoom(room), you: i });
    if (room.state) io.to(p.socketId).emit('state', { state: room.state, you: i });
  });
}

function maybeStart(room) {
  if (room.state) return;
  if (room.mode === 'pve') {
    const p = room.players[0];
    if (!p.team) return;
    room.state = engine.newGame({ mode: 'pve', names: [p.name], teams: [p.team], placements: [p.placement], difficulty: room.difficulty });
  } else {
    if (!room.players[0] || !room.players[1] || !room.players[0].team || !room.players[1].team) return;
    room.state = engine.newGame({
      mode: 'pvp', names: room.players.map((p) => p.name), teams: room.players.map((p) => p.team),
      placements: room.players.map((p) => p.placement),
    });
  }
  emitRoom(room);
  scheduleCpu(room);
}

function scheduleCpu(room) {
  const st = room.state;
  if (!st || st.phase !== 'plan' || room.mode !== 'pve' || st.active !== 1 || room.cpuTimer) return;
  room.cpuTimer = setTimeout(() => {
    room.cpuTimer = null;
    if (!room.state || room.state.active !== 1) return;
    room.state = engine.runCpu(room.state, 1);
    emitRoom(room);
    scheduleCpu(room);
  }, CPU_DELAY);
}

function findBySocket(id) {
  for (const room of rooms.values()) {
    const i = room.players.findIndex((p) => p && p.socketId === id);
    if (i >= 0) return { room, i };
  }
  return null;
}

io.on('connection', (socket) => {
  const fail = (msg) => socket.emit('fail', msg);

  socket.on('create', ({ name, token, mode, difficulty } = {}) => {
    const room = { code: code(), mode: mode === 'pve' ? 'pve' : 'pvp', difficulty: ['easy', 'normal', 'hard'].includes(difficulty) ? difficulty : 'normal', players: [null, null], state: null, created: Date.now() };
    room.players[0] = { name: String(name || 'Player 1').slice(0, 16), token, socketId: socket.id, team: null };
    if (room.mode === 'pve') room.players[1] = { name: 'CPU', token: null, socketId: null, team: [] };
    rooms.set(room.code, room);
    socket.join(room.code);
    emitRoom(room);
  });

  socket.on('join', ({ code: c, name, token } = {}) => {
    const room = rooms.get(String(c || '').toUpperCase());
    if (!room) return fail('Room not found.');
    // rejoin with the same token
    const back = room.players.findIndex((p) => p && token && p.token === token);
    if (back >= 0) { room.players[back].socketId = socket.id; socket.join(room.code); return emitRoom(room); }
    if (room.mode === 'pve') return fail('That is a single-player room.');
    if (room.players[1]) return fail('Room is full.');
    room.players[1] = { name: String(name || 'Player 2').slice(0, 16), token, socketId: socket.id, team: null };
    socket.join(room.code);
    emitRoom(room);
  });

  socket.on('team', ({ team, placement } = {}) => {
    const f = findBySocket(socket.id);
    if (!f) return fail('Not in a room.');
    if (f.room.state) return fail('Battle already started.');
    const err = engine.validateTeam(team);
    if (err) return fail(err);
    const pl = Array.isArray(placement) && placement.length === 3 && new Set(placement).size === 3 && placement.every((c) => Number.isInteger(c) && c >= 0 && c < 5) ? placement : [0, 2, 4];
    f.room.players[f.i].team = team.map((t) => ({ fid: t.fid, aid: t.aid || null, form: t.form || null, skin: t.skin || null }));
    f.room.players[f.i].placement = pl;
    emitRoom(f.room);
    maybeStart(f.room);
  });

  socket.on('lock', (plan = {}) => {
    const f = findBySocket(socket.id);
    if (!f || !f.room.state) return fail('No battle running.');
    const r = engine.lock(f.room.state, f.i, plan);
    if (r.error) return fail(r.error);
    f.room.state = r.state;
    emitRoom(f.room);
    scheduleCpu(f.room);
  });

  socket.on('rematch', () => {
    const f = findBySocket(socket.id);
    if (!f) return;
    const room = f.room;
    if (room.cpuTimer) { clearTimeout(room.cpuTimer); room.cpuTimer = null; }
    room.state = null;
    room.players.forEach((p) => { if (p && p.socketId !== null) p.team = null; });
    if (room.mode === 'pve') room.players[1].team = [];
    emitRoom(room);
  });

  socket.on('leave', () => {
    const f = findBySocket(socket.id);
    if (!f) return;
    f.room.players[f.i].socketId = null;
    socket.leave(f.room.code);
  });

  socket.on('disconnect', () => {
    const f = findBySocket(socket.id);
    if (!f) return;
    f.room.players[f.i].socketId = null;
    emitRoom(f.room);
  });
});

// clean up idle rooms
setInterval(() => {
  const now = Date.now();
  for (const [c, room] of rooms) {
    const anyone = room.players.some((p) => p && p.socketId);
    if (!anyone && now - room.created > 1000 * 60 * 60 * 6) rooms.delete(c);
  }
}, 1000 * 60 * 30);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`FGO IF on :${PORT}`));
