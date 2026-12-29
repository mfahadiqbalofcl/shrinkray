/**
 * ShrinkRay browser app — controller. Wires the Studio UI to the worker pool.
 * Everything runs on the device; no network calls beyond loading the app itself.
 */
import { getPool } from './engine/pool.js';
import { autoFormats, pickBest } from './engine/pick.js';
import { outputName, savedText, warningsFor } from './ui/text.js';
import { zipSync, strToU8 } from 'fflate';

const $ = (s, r = document) => r.querySelector(s);
const results = $('#results');
const pool = getPool();

const state = {
  mode: 'quality',
  preset: 'balanced',
  target: 'balanced',
  targetKB: 200,
  format: 'webp', // fast + tiny WASM by default; AVIF/Auto are opt-in
  maxEdge: 0,
  effort: null, // null = auto (fast search / small final per format)
  renamePattern: '',
};

const PRESETS = [
  { id: 'balanced', title: 'Balanced', sub: 'Great for web', cfg: { mode: 'quality', target: 'balanced' } },
  { id: 'high', title: 'High', sub: 'Barely touched', cfg: { mode: 'quality', target: 'high' } },
  { id: 'small', title: 'Small', sub: 'Lightest, still good', cfg: { mode: 'quality', target: 'small' } },
  { id: 'lossless', title: 'Lossless', sub: 'No pixels change', cfg: { mode: 'quality', target: 'lossless', format: 'png' } },
];

const done = []; // { name, best, order } for finished results, in the order they were added
let added = 0; // files added so far; numbers the results
let working = 0; // files still compressing
let session = 0; // goes up on Clear, so late results from before it are dropped

let formatBeforePreset = null; // Lossless switches to PNG; leaving it switches back

// localStorage throws when the browser blocks site data; the theme then just isn't remembered.
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* not remembered */ } },
};

init();

function init() {
  buildPresets();
  bindControls();
  bindDrop();
  bindTheme();
  wireModal();
  pool.warm('webp'); // prime the HTTP cache + compile the default codec on one worker while the user picks a file
}

// --- controls ---------------------------------------------------------------

function buildPresets() {
  const box = $('#presets');
  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'preset' + (p.id === state.preset ? ' on' : '');
    b.setAttribute('aria-pressed', String(p.id === state.preset));
    b.dataset.id = p.id;
    const t = document.createElement('span'); t.className = 'pt'; t.textContent = p.title;
    const s = document.createElement('span'); s.className = 'ps'; s.textContent = p.sub;
    b.append(t, s);
    b.addEventListener('click', () => applyPreset(p));
    box.appendChild(b);
  }
}

function applyPreset(p) {
  state.preset = p.id;
  if (p.cfg.format) formatBeforePreset ??= state.format;
  else if (formatBeforePreset) { state.format = formatBeforePreset; formatBeforePreset = null; }
  Object.assign(state, p.cfg);
  document.querySelectorAll('.preset').forEach((el) => { el.classList.toggle('on', el.dataset.id === p.id); el.setAttribute('aria-pressed', String(el.dataset.id === p.id)); });
  $('#format').value = state.format;
}

function bindControls() {
  $('#mode').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    state.mode = btn.dataset.mode;
    document.querySelectorAll('#mode button').forEach((b) => { b.classList.toggle('on', b === btn); b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'); });
    document.querySelectorAll('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== state.mode; });
  });
  $('#targetKB').addEventListener('input', (e) => { const kb = Number(e.target.value); if (kb > 0) state.targetKB = kb; });
  $('#targetKB').addEventListener('change', (e) => { e.target.value = state.targetKB; }); // an empty or negative box goes back to the last good size
  $('#format').addEventListener('change', (e) => {
    state.format = e.target.value;
    formatBeforePreset = null; // the visitor chose, so leave it alone
    // prime the chosen codec(s) so the next compress doesn't wait on a WASM fetch.
    // One worker each: enough to warm the HTTP cache without a herd of cold compiles.
    if (state.format === 'auto') { pool.warm('avif'); pool.warm('webp'); pool.warm('jpeg'); }
    else if (state.format !== 'png') pool.warm(state.format);
  });
  $('#resize').addEventListener('change', (e) => (state.maxEdge = Number(e.target.value) || 0));
  const effort = $('#effort'), effortVal = $('#effortVal');
  effort.addEventListener('input', (e) => {
    state.effort = Number(e.target.value);
    effortVal.textContent = String(state.effort);
  });
  const autoEffort = () => { state.effort = null; effort.value = '4'; effortVal.textContent = 'auto'; };
  effort.addEventListener('dblclick', autoEffort);
  $('#effortAuto').addEventListener('click', autoEffort);
  $('#clearAll').addEventListener('click', clearAll);
  $('#downloadAll').addEventListener('click', downloadAll);
  $('#renamePattern').addEventListener('input', (e) => { state.renamePattern = e.target.value; applyRename(); });
}

function bindTheme() {
  const root = document.documentElement;
  const saved = store.get('sr-theme');
  if (saved) { root.dataset.theme = saved; applyThemeVars(saved); }
  const btn = $('#theme');
  const sync = () => (btn.textContent = current() === 'dark' ? '☀' : '☾');
  const current = () => root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  btn.addEventListener('click', () => {
    const next = current() === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next; store.set('sr-theme', next); sync();
    applyThemeVars(next);
  });
  sync();
}
// data-theme overrides the media query
function applyThemeVars(theme) {
  const s = document.documentElement.style;
  if (theme === 'dark') {
    s.setProperty('--paper', '#16150f'); s.setProperty('--paper-2', '#100f0a'); s.setProperty('--card', '#201e17');
    s.setProperty('--ink', '#f4f1e8'); s.setProperty('--ink-70', '#c7c2b4'); s.setProperty('--ink-45', '#8f897a');
    s.setProperty('--line', '#322f26'); s.setProperty('--line-2', '#413d31');
    s.setProperty('--accent', '#2fd08c'); s.setProperty('--accent-strong', '#2fd08c'); s.setProperty('--accent-bright', '#4ee0a3'); s.setProperty('--accent-ink', '#0c1510'); s.setProperty('--accent-wash', '#16261e');
    s.setProperty('--warn', '#e0a94a'); s.setProperty('--danger', '#ef8078');
  } else {
    s.setProperty('--paper', '#f6f4ee'); s.setProperty('--paper-2', '#efece3'); s.setProperty('--card', '#fffdf8');
    s.setProperty('--ink', '#1a1815'); s.setProperty('--ink-70', '#4a463f'); s.setProperty('--ink-45', '#6d685c');
    s.setProperty('--line', '#e2ddd1'); s.setProperty('--line-2', '#d3cdbf');
    s.setProperty('--accent', '#0f9d6b'); s.setProperty('--accent-strong', '#0b7d54'); s.setProperty('--accent-bright', '#17c281'); s.setProperty('--accent-ink', '#ffffff'); s.setProperty('--accent-wash', '#e7f4ee');
    s.setProperty('--warn', '#8f5e12'); s.setProperty('--danger', '#b23b3b');
  }
}

// --- drop / input -----------------------------------------------------------

function bindDrop() {
  const drop = $('#drop'), file = $('#file');
  $('#browse').addEventListener('click', (e) => { e.stopPropagation(); file.click(); });
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
  file.addEventListener('change', () => { handleFiles([...file.files]); file.value = ''; });
  // Listen on the whole window: a file that lands beside the box would otherwise
  // make the browser open it and throw away every result on the page.
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  ['dragenter', 'dragover'].forEach((ev) => window.addEventListener(ev, (e) => { if (!hasFiles(e)) return; e.preventDefault(); drop.classList.add('drag'); }));
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('drag'); });
  window.addEventListener('drop', (e) => { drop.classList.remove('drag'); if (!hasFiles(e)) return; e.preventDefault(); handleFiles([...e.dataTransfer.files]); });
  window.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])].filter((x) => x.type.startsWith('image/')); if (f.length) handleFiles(f); });
}

function currentOpts() {
  return {
    format: state.format === 'auto' ? undefined : state.format,
    mode: state.mode,
    target: state.mode === 'quality' ? state.target : undefined,
    targetKB: state.mode === 'size' ? state.targetKB : undefined,
    maxEdge: state.maxEdge || undefined,
    effort: state.effort ?? undefined,
  };
}

async function handleFiles(files) {
  if (!files.length) return;
  const opts = currentOpts();
  await Promise.all(files.map((file) => compressOne(file, opts)));
}

async function readFile(file) {
  if (/\.zip$/i.test(file.name)) throw new Error('This page takes pictures, not ZIP files. Unzip it first, then drop the pictures in together.');
  return file.arrayBuffer().catch(() => { throw new Error('Could not read this. If it is a folder, open it and drop the pictures inside.'); });
}

async function compressOne(file, opts) {
  const card = renderPending(file.name);
  const order = added++, mine = session;
  working++;
  refreshSummary();
  try {
    const buf = await readFile(file);
    const auto = !opts.format;
    let best, candidates;
    if (auto) {
      // Run the formats in PARALLEL across workers (not sequentially in one),
      // so Auto takes about as long as its slowest format instead of the sum.
      const formats = autoFormats(opts);
      const settled = await Promise.all(formats.map((f) =>
        pool.run(buf.slice(0), file.type, { ...opts, format: f }).catch((e) => ({ error: e.message }))
      ));
      const ok = settled.filter((r) => !r.error);
      if (!ok.length) throw new Error(settled[0]?.error || 'Compression failed');
      best = pickBest(ok);
      candidates = ok.slice().sort((a, b) => a.size - b.size);
    } else {
      best = await pool.run(buf, file.type, { ...opts, format: opts.format });
      candidates = [best];
    }
    if (mine !== session) return;
    const entry = { name: file.name, best, order };
    done.push(entry);
    done.sort((a, b) => a.order - b.order);
    renderResult(card, file, best, candidates, entry);
  } catch (err) {
    if (mine === session) renderError(card, file.name, err.message);
  } finally {
    if (mine === session) { working--; refreshSummary(); }
  }
}

// --- rendering --------------------------------------------------------------

function renderPending(name) {
  const card = document.createElement('article');
  card.className = 'card pending';
  const sp = document.createElement('span'); sp.className = 'spinner';
  const wrap = document.createElement('div');
  const nm = document.createElement('div'); nm.className = 'pending-name'; nm.textContent = name;
  const sub = document.createElement('div'); sub.className = 'pending-sub'; sub.textContent = 'finding the smallest file…';
  wrap.append(nm, sub);
  card.append(sp, wrap);
  results.prepend(card);
  return card;
}

function renderError(card, name, msg) {
  card.className = 'card error';
  card.textContent = '';
  const wrap = document.createElement('div');
  const nm = document.createElement('div'); nm.className = 'pending-name'; nm.textContent = name;
  const sub = document.createElement('div'); sub.className = 'pending-sub'; sub.textContent = msg;
  wrap.append(nm, sub);
  card.append(wrap);
}

function renderResult(pendingCard, file, best, candidates, entry) {
  const tpl = $('#cardTpl').content.cloneNode(true);
  const root = tpl.querySelector('.card');
  const el = (r) => root.querySelector(`[data-role="${r}"]`);
  const beforeUrl = URL.createObjectURL(file);
  let outUrl = null;
  entry.release = () => { URL.revokeObjectURL(beforeUrl); URL.revokeObjectURL(outUrl); };

  // paint() fills the card from a result, and can be re-run when the user tunes.
  const paint = (res, cands) => {
    if (outUrl) URL.revokeObjectURL(outUrl);
    outUrl = URL.createObjectURL(new Blob([res.bytes], { type: res.mime }));
    const saved = savedText(res.ratio);
    el('before').src = beforeUrl;
    el('after').src = outUrl;
    el('name').textContent = file.name;
    el('badge').textContent = res.label;
    el('newSize').textContent = fmtSize(res.size);
    el('saved').textContent = saved.figure;
    el('savedWord').textContent = saved.word;
    el('score').textContent = String(res.score);
    el('meter').style.width = `${Math.max(2, res.score)}%`;
    el('meta').textContent = `${res.width}×${res.height} · ${res.note}` + (cands && cands.length > 1 ? ' · ' + cands.map((c) => `${c.label} ${fmtSize(c.size)}`).join('  ') : '');
    const w = el('warn');
    const warns = warningsFor(res);
    if (warns.length) { w.hidden = false; w.textContent = '⚠ ' + warns.join(' '); } else { w.hidden = true; }
    const dl = el('download');
    dl.href = outUrl;
    dl.download = outputName(file.name, res.ext, '', 1);
  };

  entry.el = root;
  entry.repaint = paint; // so a tune-apply can re-render this exact card
  paint(best, candidates);
  el('tune').addEventListener('click', () => openTune(file, entry.best, (tuned) => { entry.best = tuned; paint(tuned, [tuned]); applyRename(); refreshSummary(); }));

  pendingCard.replaceWith(root);
  wireCompare(root.querySelector('.cmp'));
  applyRename();
}

/** Compute an output filename for an entry, honouring the rename pattern. */
const computeName = (entry, i) => outputName(entry.name, entry.best.ext, state.renamePattern, i + 1);

/** Push current filenames onto every card's download link. */
function applyRename() {
  done.forEach((e, i) => {
    const a = e.el?.querySelector('[data-role="download"]');
    if (a) a.download = computeName(e, i);
  });
}

function wireCompare(cmp) {
  if (!cmp) return;
  let pos = 50;
  const setPos = (pct) => {
    pos = Math.min(100, Math.max(0, pct));
    cmp.style.setProperty('--pos', `${pos}%`);
    cmp.setAttribute('aria-valuenow', String(Math.round(pos)));
  };
  const set = (e) => { const r = cmp.getBoundingClientRect(); setPos(((e.clientX - r.left) / r.width) * 100); };
  // The CSS keeps up and down swipes for the page (touch-action: pan-y), so a
  // finger on a picture can still scroll; sideways moves arrive here.
  cmp.addEventListener('pointerdown', (e) => { cmp.setPointerCapture(e.pointerId); set(e); });
  cmp.addEventListener('pointermove', set); // a mouse scrubs on hover too
  cmp.addEventListener('dragstart', (e) => e.preventDefault());
  cmp.addEventListener('keydown', (e) => {
    const to = { ArrowLeft: pos - 5, ArrowRight: pos + 5, Home: 0, End: 100 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setPos(to);
  });
}

// --- precision tuning modal -------------------------------------------------

const TUNE_FORMATS = [
  { id: 'avif', label: 'AVIF' }, { id: 'webp', label: 'WebP' },
  { id: 'jpeg', label: 'JPEG' }, { id: 'png', label: 'PNG' },
];
let tuneCtx = null; // { file, onApply, format, quality, last }

function openTune(file, current, onApply) {
  const modal = $('#tune');
  const q = parseInt(/^q(\d+)/.exec(current.note)?.[1], 10);
  tuneCtx = {
    file, onApply, format: current.format, quality: Number.isFinite(q) ? q : 75, last: current,
    maxEdge: Math.max(current.width, current.height), // stay at the size this card was made at
  };

  $('#tuneTitle').textContent = file.name;
  setTuneImage('before', file);
  paintTune(current);
  tuneBusy(false);

  // format tabs
  const box = $('#tuneFormats'); box.textContent = '';
  for (const f of TUNE_FORMATS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tune-fmt' + (f.id === tuneCtx.format ? ' on' : ''); b.setAttribute('aria-pressed', String(f.id === tuneCtx.format));
    b.textContent = f.label; b.dataset.id = f.id;
    b.addEventListener('click', () => { tuneCtx.format = f.id; document.querySelectorAll('.tune-fmt').forEach((e) => { e.classList.toggle('on', e.dataset.id === f.id); e.setAttribute('aria-pressed', String(e.dataset.id === f.id)); }); reflectPngState(); scheduleProbe(); });
    box.appendChild(b);
  }
  const slider = $('#tuneQ');
  slider.value = String(tuneCtx.quality);
  $('#tuneQVal').textContent = String(tuneCtx.quality);
  reflectPngState();

  tuneCtx.opener = document.activeElement; // restore focus here on close
  modal.hidden = false;
  document.body.style.overflow = 'hidden';
  (modal.querySelector('.icon-btn') || slider).focus();
}

// Keep Tab focus inside the open modal (basic focus trap).
function trapFocus(e) {
  const modal = $('#tune');
  if (modal.hidden || e.key !== 'Tab') return;
  const f = [...modal.querySelectorAll('button, [href], input, select, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled && el.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

function reflectPngState() {
  $('#tuneQualityBox').classList.toggle('off', tuneCtx.format === 'png');
  $('#tuneQ').disabled = tuneCtx.format === 'png';
}

function paintTune(res) {
  setTuneImage('after', new Blob([res.bytes], { type: res.mime }));
  const saved = savedText(res.ratio);
  $('#tuneSize').textContent = fmtSize(res.size);
  $('#tuneSaved').textContent = saved.figure;
  $('#tuneSavedWord').textContent = saved.word;
  $('#tuneScore').textContent = res.format === 'png' ? '100' : String(res.score);
  tuneCtx.last = res;
}

/** Show a blob in the tuner, letting go of the one it replaces. */
function setTuneImage(role, blob) {
  const img = $(`#tuneCmp [data-role="${role}"]`);
  if (img.src) URL.revokeObjectURL(img.src);
  img.src = URL.createObjectURL(blob);
}

/** While an encode runs, "Use this version" waits, so it can't apply an older one. */
function tuneBusy(busy, error = '') {
  $('#tuneBusy').hidden = !busy && !error;
  $('#tuneBusy .spinner').hidden = !busy;
  $('#tuneBusyText').textContent = error || 'encoding…';
  $('#tuneApply').disabled = busy || !!error;
}

let probeTimer = null;
function scheduleProbe() {
  clearTimeout(probeTimer);
  tuneBusy(true);
  probeTimer = setTimeout(runProbe, 180);
}
// One encode at a time per open tuner. Moves made meanwhile are folded into a
// single follow-up, so a slow encode can't land on top of a newer one.
async function runProbe() {
  const ctx = tuneCtx;
  if (!ctx) return;
  if (ctx.encoding) { ctx.again = true; return; }
  ctx.encoding = true;
  let error;
  do {
    ctx.again = false;
    error = '';
    try {
      const res = await pool.probe(await ctx.file.arrayBuffer(), ctx.file.type, {
        format: ctx.format, quality: ctx.quality, maxEdge: ctx.maxEdge, effort: state.effort ?? undefined,
      });
      if (ctx === tuneCtx) paintTune(res);
    } catch (err) {
      error = err.message;
    }
  } while (ctx.again && ctx === tuneCtx);
  ctx.encoding = false;
  if (ctx === tuneCtx) tuneBusy(false, error);
}

function wireModal() {
  const modal = $('#tune');
  modal.addEventListener('click', (e) => { if (e.target.dataset.close !== undefined) closeTune(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) closeTune(); trapFocus(e); });
  const slider = $('#tuneQ');
  slider.addEventListener('input', (e) => { tuneCtx.quality = Number(e.target.value); $('#tuneQVal').textContent = e.target.value; scheduleProbe(); });
  $('#tuneApply').addEventListener('click', () => { if (tuneCtx?.last) tuneCtx.onApply(tuneCtx.last); closeTune(); });
  wireCompare($('#tuneCmp'));
}
function closeTune() {
  clearTimeout(probeTimer);
  $('#tune').hidden = true;
  document.body.style.overflow = '';
  tuneCtx?.opener?.focus?.(); // restore focus to the Tune button
  tuneCtx = null;
}

// --- summary + download all -------------------------------------------------

function refreshSummary() {
  const summary = $('#summary');
  // Clear lives in this bar, so show it as soon as there is anything to clear.
  summary.classList.toggle('show', results.childElementCount > 0);
  $('#renameWrap').hidden = !done.length;
  $('#downloadAll').hidden = done.length < 2;
  const left = working ? `${working} still working` : '';
  if (!done.length) {
    $('#summaryBig').textContent = '';
    $('#summarySub').textContent = left || 'Nothing compressed';
    return;
  }
  const totalIn = done.reduce((a, d) => a + d.best.originalSize, 0);
  const totalOut = done.reduce((a, d) => a + d.best.size, 0);
  const saved = savedText(totalOut / totalIn);
  $('#summaryBig').innerHTML = `<span class="accent">${saved.figure}</span> ${saved.word}`;
  $('#summarySub').textContent = `${done.length} image${done.length > 1 ? 's' : ''} · ${fmtSize(totalIn)} → ${fmtSize(totalOut)}` + (left && ` · ${left}`);
}

function downloadAll() {
  const taken = new Set();
  const tree = {};
  done.forEach((d, i) => {
    let name = computeName(d, i);
    const base = name.replace(/\.[^.]+$/, ''), ext = d.best.ext;
    let n = 2;
    while (taken.has(name)) name = `${base}-${n++}.${ext}`;
    taken.add(name);
    tree[name] = [new Uint8Array(d.best.bytes.slice(0)), { level: 0 }];
  });
  tree['README.txt'] = [strToU8('Compressed with ShrinkRay. https://github.com/mfahadiqbalofcl/shrinkray\n'), { level: 6 }];
  const zip = zipSync(tree);
  const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url; a.download = 'shrinkray-images.zip';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function clearAll() {
  session++;
  pool.cancelQueued();
  working = 0;
  added = 0;
  done.forEach((d) => d.release());
  done.length = 0;
  results.textContent = '';
  refreshSummary();
}

function fmtSize(b) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1024 / 1024).toFixed(2)} MB`;
}
