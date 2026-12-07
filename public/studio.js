// Sprite Studio: set how each fighter / costume / form / Spirit image is framed.
// Focus = zoom toward a focal point; saved per image and used everywhere that image shows.
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const st = { tab: 'f', q: '', edited: false, key: null, draft: null, back: 'home' };
  let studioKey = localStorage.getItem('fgoif-studio-key') || '';
  let durable = true;
  fetch('/api/focus/status').then((r) => r.json()).then((s) => { durable = !!s.durable; }).catch(() => {});
  // every save is also kept on this device, so edits can be put back if the server loses them
  const BK = 'fgoif-focus-backup';
  const backup = () => { try { return JSON.parse(localStorage.getItem(BK) || '{}'); } catch (e) { return {}; } };
  const missing = () => { const F = window.SSBU.focus(), b = backup(); return Object.keys(b).filter((k) => JSON.stringify(F[k]) !== JSON.stringify(b[k])); };
  let unlocked = false;
  async function checkKey(k) {
    const r = await fetch('/api/focus/check', { method: 'POST', headers: { 'x-studio-key': k } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Wrong key.');
  }
  function lockHTML() {
    const miss = unlocked ? missing() : [];
    return unlocked
      ? `<div class="stLock on"><span>🔓 Editing unlocked</span><button class="ghost small" id="stLockBtn">Lock</button></div>${miss.length ? `<div class="stLock warn"><span>${miss.length} of your saved edit${miss.length === 1 ? ' is' : 's are'} missing on the server.</span><button class="small" id="stRestore">Restore from this device</button></div>` : ''}${durable ? '' : '<div class="stLock warn"><span>The server has no database yet, so saves are lost when it restarts. This device keeps a backup.</span></div>'}`
      : `<div class="stLock"><span>🔒 Enter the studio key to save changes</span><form id="stKeyForm"><input type="password" id="stKey" placeholder="Studio key" autocomplete="current-password"><button class="small">Unlock</button></form></div>`;
  }
  function bindLock() {
    const f = $('#stKeyForm');
    if (f) f.onsubmit = async (e) => {
      e.preventDefault();
      const k = $('#stKey').value.trim(); if (!k) return;
      try { await checkKey(k); studioKey = k; unlocked = true; localStorage.setItem('fgoif-studio-key', k); window.SSBU.toast('Unlocked', true); renderEditor(); }
      catch (err) { window.SSBU.toast(err.message); }
    };
    const rs = $('#stRestore');
    if (rs) rs.onclick = async () => {
      const b = backup(), all = {};
      for (const k of missing()) { if (b[k]) all[k] = b[k]; }
      try { await post({ merge: true, all }); window.SSBU.toast('Restored', true); renderEditor(); renderList(); } catch (err) { window.SSBU.toast(err.message); }
    };
    const b = $('#stLockBtn');
    if (b) b.onclick = () => { unlocked = false; studioKey = ''; localStorage.removeItem('fgoif-studio-key'); renderEditor(); };
  }

  function images() {
    const D = window.SSBU.data();
    if (!D) return [];
    if (st.tab === 'f') return Object.values(D.fighters).map((f) => ({ key: f.art, src: `images/${f.img || f.art + '.png'}`, name: f.name, sub: f.series, kind: 'f', no: f.no }));
    if (st.tab === 'b') {
      const out = [];
      Object.values(D.bosses || {}).sort((a, b) => a.name.localeCompare(b.name)).forEach((b, i) => {
        out.push({ key: b.art, src: `images/${b.img}`, name: b.name, sub: 'Boss', kind: 'b', no: i * 2 });
        if (b.p2img) out.push({ key: b.p2art, src: `images/${b.p2img}`, name: b.p2name || `${b.name} (phase 2)`, sub: `${b.name} · phase 2`, kind: 'b', no: i * 2 + 1 });
      });
      return out;
    }
    if (st.tab === 's') return Object.values(D.assists).map((a) => ({ key: 'spirit:' + a.id, src: `images/ces/${a.img}`, name: a.name, sub: a.servantName, kind: 's', no: a.no }));
    const out = [];
    for (const f of Object.values(D.fighters)) {
      for (const sk of f.skins || []) out.push({ key: sk.art, src: `images/${sk.art}.png`, name: sk.display || sk.name, sub: f.name, kind: 'f', no: f.no });
      if (f.forms) for (const [fn, fm] of Object.entries(f.forms)) out.push({ key: fm.art, src: `images/${fm.art}.png`, name: fn, sub: f.name, kind: 'f', no: f.no });
    }
    return out;
  }
  const defOf = (kind) => (kind === 's' || kind === 'b' ? { x: 50, y: 50, z: 1 } : { x: 50, y: 20, z: 1 });
  const styleOf = (f, key) => window.focusCSS(key || st.key || '', f);
  const same = (a, b) => ['x', 'y', 'z'].every((k) => Math.abs((a[k] || 0) - (b[k] || 0)) < 1e-6);
  const cur = () => images().find((i) => i.key === st.key) || st.item;

  function renderList() {
    const F = window.SSBU.focus();
    document.querySelectorAll('#stTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === st.tab));
    const q = st.q.toLowerCase();
    const byName = window.SSBU.sortBy() === 'name';
    const list = images().filter((i) => (!q || i.name.toLowerCase().includes(q) || i.sub.toLowerCase().includes(q)) && (!st.edited || F[i.key]))
      .sort((a, b) => (byName ? a.name.localeCompare(b.name) : (a.no ?? 9999) - (b.no ?? 9999) || a.sub.localeCompare(b.sub) || a.name.localeCompare(b.name)));
    $('#stGrid').innerHTML = list.map((i) => `<div class="gcell ${i.key === st.key ? 'focus' : ''} ${F[i.key] ? 'edited' : ''}" data-key="${esc(i.key)}">
      <div class="portrait ${i.kind === 's' ? 'spP' : i.kind === 'b' ? 'bossP' : ''}"><img src="${esc(i.src)}" style="${F[i.key] ? styleOf(F[i.key], i.key) : ''}" alt="" onerror="this.remove()"></div>
      <div class="nm">${esc(i.name)}</div>${F[i.key] ? '<span class="skinct">✎</span>' : ''}</div>`).join('') || '<p class="muted">Nothing here.</p>';
    $('#stGrid').querySelectorAll('.gcell').forEach((c) => c.onclick = () => select(c.dataset.key));
  }

  function select(key) {
    const item = images().find((i) => i.key === key);
    if (!item) return;
    st.key = key; st.item = item;
    const F = window.SSBU.focus();
    st.draft = { ...(F[key] || defOf(item.kind)) };
    // how much bigger cover-fit is than fit-inside for this image (lets zoom go below 1x without cropping)
    const im = new Image();
    im.onload = () => { if (st.key === key) { st.draft.k = Math.round((Math.max(im.naturalWidth, im.naturalHeight) / Math.min(im.naturalWidth, im.naturalHeight)) * 1000) / 1000; refresh(); } };
    im.src = item.src;
    renderEditor(); renderList();
    $('#stEditor').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function previews(item, f) {
    const img = `<img src="${esc(item.src)}" style="${styleOf(f)}" alt="">`;
    const sp = item.kind === 's' ? 'spP' : item.kind === 'b' ? 'bossP' : '';
    return `<div class="stPrevs">
      <div><div class="pv ${item.kind === 'b' ? 'pvBoss' : 'pvCard'}"><div class="portrait ${sp}">${img}</div></div><small>Battle card</small></div>
      <div><div class="pv pvGrid"><div class="portrait ${sp}">${img}</div></div><small>Grid</small></div>
      <div><div class="pv pvChip"><div class="portrait ${sp}">${img}</div></div><small>${item.kind === 's' ? 'Icon' : item.kind === 'b' ? 'Foes list' : 'Bench'}</small></div>
      <div><div class="pv pvSplash"><div class="portrait ${sp}">${img}</div></div><small>Splash</small></div>
    </div>`;
  }

  function renderEditor() {
    const item = cur();
    const ed = $('#stEditor');
    if (!item) { ed.innerHTML = lockHTML() + '<p class="muted">Pick an image below to adjust how it\'s framed.</p>'; bindLock(); return; }
    const f = st.draft;
    const saved = window.SSBU.focus()[item.key];
    const dirty = !same(saved || defOf(item.kind), f);
    ed.innerHTML = lockHTML() + `<div class="stHead"><div><b>${esc(item.name)}</b> <span class="muted">${esc(item.sub)}</span></div><span class="stState ${dirty ? 'dirty' : ''}">${dirty ? 'Unsaved' : saved ? 'Saved' : 'Default'}</span></div>
      <div class="stMain">
        <div class="stStage"><div class="portrait ${item.kind === 's' ? 'spP' : item.kind === 'b' ? 'bossP' : ''}" id="stDrag"><img src="${esc(item.src)}" style="${styleOf(f)}" alt="" draggable="false"></div>
          <i class="stDot" style="left:${f.x}%;top:${f.y}%"></i><div class="stTip">Drag to move the focus · scroll or use the slider to zoom (below 1× fits the whole sprite)</div></div>
        <div class="stCtl">
          <label>Zoom <b>${f.z.toFixed(2)}×</b><input type="range" min="0.4" max="3" step="0.01" value="${f.z}" data-k="z"></label>
          <label>Focus X <b>${Math.round(f.x)}%</b><input type="range" min="0" max="100" step="0.5" value="${f.x}" data-k="x"></label>
          <label>Focus Y <b>${Math.round(f.y)}%</b><input type="range" min="0" max="100" step="0.5" value="${f.y}" data-k="y"></label>
          <div class="stBtns"><button id="stReset" ${unlocked ? '' : 'disabled'}>Reset</button><button class="big" id="stSave" ${dirty && unlocked ? '' : 'disabled'}>${unlocked ? 'Save' : 'Locked'}</button></div>
          ${previews(item, f)}
        </div>
      </div>
      <div class="stIO"><button class="ghost small" id="stExport">Download focus.json</button>${unlocked ? '<label class="ghost small fileBtn">Import focus.json<input type="file" id="stImport" accept="application/json,.json"></label>' : ''}</div>`;
    bindLock();
    ed.querySelectorAll('input[type=range]').forEach((r) => r.oninput = () => { st.draft[r.dataset.k] = +r.value; refresh(); });
    $('#stReset').onclick = () => { st.draft = defOf(item.kind); save(true); };
    $('#stSave').onclick = () => save(false);
    $('#stExport').onclick = exportFile;
    if ($('#stImport')) $('#stImport').onchange = importFile;
    const stage = $('#stDrag');
    let drag = null;
    stage.onpointerdown = (e) => { drag = { x: e.clientX, y: e.clientY, f: { ...st.draft } }; stage.setPointerCapture(e.pointerId); };
    stage.onpointermove = (e) => {
      if (!drag) return;
      const r = stage.getBoundingClientRect();
      st.draft.x = Math.min(100, Math.max(0, drag.f.x + ((e.clientX - drag.x) / r.width) * 100));
      st.draft.y = Math.min(100, Math.max(0, drag.f.y + ((e.clientY - drag.y) / r.height) * 100));
      refresh();
    };
    stage.onpointerup = stage.onpointercancel = () => { drag = null; };
    stage.onwheel = (e) => { e.preventDefault(); st.draft.z = Math.min(3, Math.max(0.4, st.draft.z - e.deltaY * 0.0015)); refresh(); };
  }
  // update without rebuilding (keeps the drag / slider alive)
  function refresh() {
    const item = cur(); const f = st.draft;
    const css = styleOf(f);
    $('#stEditor').querySelectorAll('img').forEach((im) => { im.style.cssText = css; });
    const dot = $('#stEditor .stDot'); if (dot) { dot.style.left = f.x + '%'; dot.style.top = f.y + '%'; }
    $('#stEditor').querySelectorAll('input[type=range]').forEach((r) => { r.value = f[r.dataset.k]; r.previousElementSibling.textContent = r.dataset.k === 'z' ? f.z.toFixed(2) + '×' : Math.round(f[r.dataset.k]) + '%'; });
    const saved = window.SSBU.focus()[item.key];
    const dirty = !same(saved || defOf(item.kind), f);
    const s = $('#stEditor .stState'); s.textContent = dirty ? 'Unsaved' : saved ? 'Saved' : 'Default'; s.classList.toggle('dirty', dirty);
    $('#stSave').disabled = !dirty || !unlocked;
  }
  async function post(body) {
    const r = await fetch('/api/focus', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-studio-key': studioKey }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { unlocked = false; studioKey = ''; localStorage.removeItem('fgoif-studio-key'); renderEditor(); }
    if (!r.ok) throw new Error(j.error || 'Save failed');
    const bk = backup();
    if (body.replace) Object.keys(bk).forEach((k) => delete bk[k]);
    if (body.reset) delete bk[body.key];
    else if (body.key) bk[body.key] = j.focus[body.key];
    if (body.replace || body.merge) Object.assign(bk, j.focus);
    localStorage.setItem(BK, JSON.stringify(bk));
    window.SSBU.setFocus(j.focus);
  }
  async function save(reset) {
    const item = cur();
    try {
      await post(reset ? { key: item.key, reset: true } : { key: item.key, ...st.draft });
      window.SSBU.toast(reset ? 'Reset to default' : 'Saved', true);
      renderEditor(); renderList();
    } catch (e) { window.SSBU.toast(e.message); }
  }
  function exportFile() {
    const blob = new Blob([JSON.stringify(window.SSBU.focus(), null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'focus.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  async function importFile(e) {
    const file = e.target.files[0]; if (!file) return;
    try { await post({ replace: true, all: JSON.parse(await file.text()) }); window.SSBU.toast('Imported', true); select(st.key); renderList(); } catch (err) { window.SSBU.toast('Could not import: ' + err.message); }
  }

  window.Studio = {
    open() {
      if (studioKey && !unlocked) checkKey(studioKey).then(() => { unlocked = true; renderEditor(); }).catch(() => { studioKey = ''; localStorage.removeItem('fgoif-studio-key'); });
      const a = document.querySelector('.screen.active');
      if (a && a.id !== 'studio') st.back = a.id;
      window.SSBU.show('studio'); renderList(); renderEditor();
    },
    refresh() { if (document.querySelector('#studio.active')) { renderList(); if (st.key && !document.querySelector('#stEditor input:active')) renderEditor(); } },
  };
  document.querySelectorAll('#stTabs button').forEach((b) => b.onclick = () => { st.tab = b.dataset.tab; renderList(); });
  $('#stSearch').oninput = (e) => { st.q = e.target.value; renderList(); };
  $('#stEdited').onchange = (e) => { st.edited = e.target.checked; renderList(); };
  $('#btnStudioBack').onclick = () => window.SSBU.show(st.back || 'home');
})();
