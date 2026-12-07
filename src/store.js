// Durable key/value store for Studio focus edits.
// With DATABASE_URL (a Neon Postgres URL) set, rows live in Postgres, reached over Neon's HTTPS SQL
// endpoint with plain fetch (no driver needed). Without it, they live in data/focus.json, which is
// wiped whenever Render restarts or redeploys the app.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'focus.json');
const URL_ = process.env.DATABASE_URL || '';

function endpoints() {
  const host = new URL(URL_).hostname;
  return [`https://${host.replace(/^[^.]+\./, 'api.')}/sql`, `https://${host}/sql`];
}
let goodEndpoint = null;
async function sql(query, params = []) {
  const list = goodEndpoint ? [goodEndpoint] : endpoints();
  let lastErr;
  for (const ep of list) {
    try {
      const r = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Neon-Connection-String': URL_ },
        body: JSON.stringify({ query, params }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
      goodEndpoint = ep;
      return j.rows || [];
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

const readFile = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return {}; } };
const writeFile = (all) => { try { fs.writeFileSync(FILE, JSON.stringify(all, null, 1)); } catch (e) { /* read-only disk */ } };

module.exports = {
  durable: !!URL_,
  async load() {
    const base = readFile();
    if (!URL_) return base;
    await sql('CREATE TABLE IF NOT EXISTS fgoif_focus (key text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())');
    const rows = await sql('SELECT key, data FROM fgoif_focus');
    for (const r of rows) base[r.key] = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
    return base;
  },
  async set(key, val) {
    if (URL_) await sql('INSERT INTO fgoif_focus (key, data) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = now()', [key, JSON.stringify(val)]);
  },
  async del(key) {
    if (URL_) await sql('DELETE FROM fgoif_focus WHERE key = $1', [key]);
  },
  async replaceAll(all) {
    if (!URL_) return;
    await sql('DELETE FROM fgoif_focus');
    for (const [k, v] of Object.entries(all)) await this.set(k, v);
  },
  saveFile: writeFile,
};
