// Floor Plan Studio: pick a venue, then draw its floors over a map, check them and export IMDF or Kova cell files.
// Nothing here writes to a database or publishes: drafts live in this browser and exports are downloads.
'use strict';
import { html, qs, qsa, href } from '../util.js';
import * as api from '../api.js';
import { icon } from '../icons.js';
import { bboxOf, joinBoxes, cellsAround, toWorld, frame, tooBig, mapGeometry, round7, same, polygonsOf } from '../studio/geo.js';
import * as M from '../studio/model.js';
import { openProject, importCells, importElements, exportCells, kindWith, derived, cellFile, cellKeyOf } from '../studio/cells.js';
import { importImdf, readImdf, imdfFiles, imdfJson } from '../studio/imdf.js';
import { checkDoc, floorAreasNeeded } from '../studio/validate.js';
import { readZip, writeZip } from '../studio/zip.js';
import { createMap, BASEMAPS } from '../studio/map.js';
import * as P from '../studio/panels.js';
import { lookOf } from '../studio/look.js';

const JUMP = ['JFK', 'LGA', 'EWR'], CELLS = 'https://kovamaps.com/indoor/', DRAFT = 'tower-studio:', INDEX = 'tower-studio-index';
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => localStorage.setItem(k, v), drop: k => { try { localStorage.removeItem(k); } catch {} } };
const drafts = () => { try { const d = JSON.parse(store.get(INDEX) || '{}'); return d && typeof d === 'object' ? d : {}; } catch { return {}; } };
const NO_SEMICOLON = 'A floor sign cannot have a semicolon: cell files use it between floors.';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ---- The venue picker ---------------------------------------------------------------------------------------------
export default async function studio(ctx) {
  const rows = await api.venues(); if (!ctx.alive()) return;
  const have = drafts(), find = s => rows.find(r => String(r.short_name).toUpperCase() === s);
  ctx.el.innerHTML = html`<section class="card studio-pick"><div class="card-head"><div><h2>Choose a venue</h2><p class="muted small">Draw floors, rooms and places, then export IMDF and Kova cell files. Drafts stay in this browser until you export them.</p></div></div>
    <div class="row">${JUMP.map(s => (find(s) ? html`<a class="btn" href="${href('/studio/' + encodeURIComponent(find(s).short_name))}">${icon('plan')}${s}</a>` : html`<span class="muted small">${s} is not in <a href="#/venues">Venues</a> yet</span>`))}</div>
    <input type="search" data-q placeholder="Find a venue by name, code or kind" aria-label="Find a venue"><div data-list></div></section>`.s;
  const list = qs('[data-list]', ctx.el), show = q => {
    const hit = rows.filter(r => !q || `${r.short_name} ${r.name} ${r.kind}`.toLowerCase().includes(q)); const markup = P.pickerRows(hit, have);
    list.innerHTML = markup.s;
    qsa('tr[data-id]', list).forEach(tr => { tr.onclick = e => { if (!e.target.closest('a')) location.hash = '/studio/' + encodeURIComponent(tr.dataset.id); }; });
  };
  show(''); qs('[data-q]', ctx.el).oninput = e => show(e.target.value.trim().toLowerCase());
}

// ---- The editor ------------------------------------------------------------------------------------------------------
// A session outlives a redraw of the page (Tower's refresh button, coming back to the tab), so undo and the view stay.
const sessions = new Map();
let open = null; // the editor on screen
// Where a venue is comes from Tower's record, not from a file.
const placed = (doc, v) => ({ ...doc, venue: { ...doc.venue, name: v.name, kind: v.kind, lat: +v.latitude, lon: +v.longitude, radius: +v.radius_m || 200 } });
const elsewhere = S => store.get(DRAFT + S.key) !== S.saved; // another tab saved this draft since we last read or wrote it
// The two basemaps that are sources too. The map and the source of new drawings go together, also after undo and in a new
// session, whichever of them is changed; no basemap, or a source of one's own, is left alone.
const baseFor = (doc, now) => (now === 'none' ? now : M.basemapOf(doc) || now);
function sessionFor(venue) {
  const key = venue.short_name; if (sessions.has(key)) { const S = sessions.get(key); if (elsewhere(S)) S.stale = true; return S; }
  let doc = M.newDoc(venue), problem = '';
  const saved = store.get(DRAFT + key);
  if (saved) try { const r = openProject(JSON.parse(saved)); doc = placed(r.doc, venue); if (r.dropped) problem = `${plural(r.dropped, 'damaged feature was', 'damaged features were')} left out of the saved draft.`; } catch (e) { problem = 'The saved draft could not be read, so it was set aside. ' + e.message; try { store.set(DRAFT + key + ':damaged', saved); } catch {} }
  const w = toWorld([doc.venue.lon, doc.venue.lat]);
  const S = { key, hist: M.history(doc), get doc() { return this.hist.doc; }, view: { x: w[0], y: w[1], z: 16 }, fresh: true, floor: doc.floors.find(f => f.level >= 0)?.id || doc.floors[0]?.id || null, sel: [], tool: 'select', kind: 'cat:room', base: baseFor(doc, 'osm'), preview: false, show: { rooms: true, places: true, connectors: true, paths: false, below: false, loose: true }, tab: 'details', filter: '', open: {}, profile: 'ogc', check: null, cells: null, busy: '', report: null, saved, status: saved ? 'saved' : 'new', problem, stale: false };
  sessions.set(key, S); return S;
}

export async function studioVenue(ctx) {
  const venue = await api.venueOne(ctx.params[0]); if (!ctx.alive()) return;
  if (!venue) { ctx.el.innerHTML = '<section class="card"><h2>Venue not found</h2><p class="muted"><a href="#/studio">Back to Floor Plan Studio</a></p></section>'; return; }
  ctx.title('Floor Plan Studio'); open?.close();
  const S = sessionFor(venue), el = ctx.el;
  el.innerHTML = html`<div class="studio">
    <div class="studio-bar"><p class="breadcrumb"><a href="#/studio">Studio</a> / <a href="${href('/venues/' + encodeURIComponent(venue.short_name))}">${venue.short_name}</a></p><strong class="grow">${venue.name}</strong>
      <span class="small muted" data-saved role="status"></span><button type="button" class="icon" data-do="undo" aria-label="Undo" title="Undo (⌘Z)">${icon('undo')}</button><button type="button" class="icon" data-do="redo" aria-label="Redo" title="Redo (⇧⌘Z)">${icon('redo')}</button><button type="button" class="sm" data-do="preview" aria-pressed="false" aria-label="Preview" title="Show the floor as the Kova apps do">${icon('eye')}<span>Preview</span></button><button type="button" class="sm" data-do="tab" data-id="checks" data-checks>Checks</button><button type="button" class="sm primary" data-do="tab" data-id="files">Export</button></div>
    <div data-alert></div>
    <aside class="studio-left" aria-label="Floors and features"><section data-panel="floors"></section><section data-panel="list"></section></aside>
    <section class="studio-map" aria-label="Map"><div class="studio-tools" role="toolbar" aria-label="Drawing tools" data-panel="tools"></div>
      <div class="studio-canvas"><div class="smap" tabindex="0" role="application" aria-label="Floor map. Arrow keys move the map or the selection, plus and minus zoom, Escape goes back to selecting." data-map></div><div class="studio-look" data-panel="look"></div></div>
      <div class="studio-zoom"><button type="button" class="icon" data-do="zoom" data-id="1" aria-label="Zoom in">${icon('plus')}</button><button type="button" class="icon" data-do="zoom" data-id="-1" aria-label="Zoom out">${icon('minus')}</button><button type="button" class="icon" data-do="fit" aria-label="Fit this floor" title="Fit this floor">${icon('fit')}</button></div>
      <div class="studio-start" data-start hidden></div>
      <div class="studio-foot"><span class="grow" data-hint role="status"></span><span class="mono" data-cursor></span><span class="scale" data-scale></span><span data-credit></span></div></section>
    <aside class="studio-right" aria-label="Inspector"><div class="tabs" role="tablist" aria-label="Inspector">${Object.entries(P.TABS).map(([k, l]) => html`<button type="button" role="tab" id="st-${k}" aria-controls="studio-panel" data-do="tab" data-id="${k}">${l}</button>`)}</div><div class="studio-panel" id="studio-panel" role="tabpanel" tabindex="-1" data-panel="side"></div></aside>
  </div>`.s;
  const root = qs('.studio', el), $ = s => qs(s, root), abort = new AbortController(), alive = () => ctx.alive() && !abort.signal.aborted;
  let timers = {}, held = false, waiting = false, itemsFor = null, picking = null, owed = false;

  // ---- Changing the document ---------------------------------------------------------------------------------------
  const feature = id => S.doc.features.find(f => f.id === id), floorNow = () => S.doc.floors.find(f => f.id === S.floor);
  const chosen = () => S.sel.map(feature).filter(Boolean);
  function commit(next, more = {}) {
    const had = new Set(S.doc.features), over = next.features.some(f => !had.has(f) && tooBig(f.geom)) ? 'That shape is larger than any building could be.' : M.tooMuch(next);
    if (over) { ctx.notice(over + ' Nothing was changed.'); for (const b of qsa('[data-panel]', root)) b.markup = null; draw(); return false; }
    S.hist.commit(next); Object.assign(S, more); changed(); return true;
  }
  function changed() {
    const to = baseFor(S.doc, S.base); if (to !== S.base) { S.base = to; map.setBasemap(to); }
    S.sel = S.sel.filter(id => feature(id)); if (S.floor !== 'none' && !floorNow()) S.floor = S.doc.floors[0]?.id || null;
    S.check = null; S.cells = null; itemsFor = null; later('check', recheck, 250); later('save', () => save(), 500); if (!S.stale) S.status = 'saving'; draw();
  }
  function later(k, fn, ms) { clearTimeout(timers[k]); timers[k] = setTimeout(() => { if (!abort.signal.aborted) fn(); }, ms); }
  function recheck() { S.check = checkDoc(S.doc, { profile: S.profile }); try { S.cells = exportCells(S.doc); } catch (e) { S.cells = null; ctx.fail(e); } itemsFor = null; draw(); }
  function save(force) {
    if (!force && !S.stale && elsewhere(S)) { S.stale = true; drawBar(); }
    if (S.stale) return;
    const text = JSON.stringify(S.doc);
    try {
      const index = drafts();
      if (M.isPristine(S.doc, venue)) { store.drop(DRAFT + S.key); delete index[S.key]; S.saved = null; S.status = 'new'; } else { store.set(DRAFT + S.key, text); index[S.key] = { at: new Date().toISOString(), n: S.doc.features.length }; S.saved = text; S.status = 'saved'; }
      store.set(INDEX, JSON.stringify(index));
    } catch { S.status = 'failed'; }
    drawBar();
  }

  // ---- Painting -----------------------------------------------------------------------------------------------------
  const map = createMap($('[data-map]'), {
    select(id, add) { S.sel = !id ? (add ? S.sel : []) : add ? (S.sel.includes(id) ? S.sel.filter(x => x !== id) : [...S.sel, id]) : [id]; if (id && S.tab !== 'details') S.tab = 'details'; draw(); },
    move(ids, dx, dy) { const set = new Set(ids); commit({ ...S.doc, features: S.doc.features.map(f => (set.has(f.id) ? M.patched(S.doc, f, { geom: mapGeometry(f.geom, p => [round7(p[0] + dx), round7(p[1] + dy)]) }) : f)) }); },
    nudge(dx, dy) { const at = map.centre(), d = frame(at).from([dx, dy]); this.move(S.sel, d[0] - at[0], d[1] - at[1]); },
    reshape(id, geom) { commit(M.updateFeature(S.doc, id, { geom })); },
    remove, draw: drawn,
    tool(t) { setTool(t); },
    view() { foot(); },
    status(t) { $('[data-hint]').textContent = t; },
    cursor(p) { $('[data-cursor]').textContent = `${p[1].toFixed(6)}, ${p[0].toFixed(6)}`; },
    tileError() { if (!S.tileNote) { S.tileNote = true; ctx.notice('Some map images did not load. Drawing still works.'); } },
  }, S.view);

  const TYPE_LAYER = { unit: 'rooms', place: 'places', connector: 'connectors', line: 'paths' };
  function items() {
    const key = S.floor + S.preview + JSON.stringify(S.show); if (itemsFor?.doc === S.doc && itemsFor.key === key) return itemsFor.list;
    const i = S.doc.floors.findIndex(f => f.id === S.floor), under = S.show.below && i > 0 ? S.doc.floors[i - 1].id : null, bad = new Set(S.check?.issues.filter(x => x.level === 'error').flatMap(x => x.ids) || []), list = [];
    for (const f of S.doc.features) {
      const item = (cls, more) => list.push({ id: f.id, geom: f.geom, cls: P.tone(f) + cls + (bad.has(f.id) ? ' bad' : ''), label: f.name || f.ref || '', rank: f.type === 'outline' ? 0 : f.cat === 'gate' ? 3 : f.type === 'unit' ? 2 : 1, square: f.type === 'connector', ...(S.preview ? { look: lookOf(f) } : {}), ...more });
      if (f.type === 'outline') { item('', { outline: true }); continue; }
      if (!S.show[TYPE_LAYER[f.type]] && !S.sel.includes(f.id)) continue;
      if (S.floor === 'none' ? !f.floors.length : f.floors.includes(S.floor)) item('', {});
      else if (!f.floors.length && S.show.loose) item(' loose', {});
      else if (under && f.floors.includes(under)) list.push({ id: f.id, geom: f.geom, cls: P.tone(f), label: '', rank: 0, ghost: true });
    }
    const size = x => { const b = bboxOf(x.geom); return (b[2] - b[0]) * (b[3] - b[1]); };
    list.sort((a, b) => (b.outline ? 1 : 0) - (a.outline ? 1 : 0) || size(b) - size(a));
    itemsFor = { doc: S.doc, key, list }; return list;
  }
  // A panel is replaced whole. That waits while a mouse button is down (or its click would land on nothing), while a list
  // is open, and while a field holds text not yet taken in: replacing it would lose the text, or the change event that
  // reports it. Focus, the caret and scroll positions are put back after.
  const isText = i => !!i?.matches('input[data-set]:not([type=checkbox]),textarea[data-set]'), typing = i => isText(i) && (i.type === 'date' || i.value !== i.was);
  function take(i) {
    if (isText(i)) { if (i.value === i.was) return; i.was = i.value; }
    const box = i.closest('[data-panel]'); if (box) box.markup = null; // it no longer shows what was drawn, even if an undo comes first
    set(i.dataset.set, i); draw();
  }
  /** Takes in what is being typed, before anything replaces the drawing or the page without the field losing focus. */
  function settle() { const i = document.activeElement; if (root.contains(i) && isText(i)) take(i); }
  function draw() { if (waiting) return; waiting = true; setTimeout(() => { waiting = false; if (alive() && !held) paint(); }, 0); }
  function put(name, markup) {
    const box = $(`[data-panel="${name}"]`); if (box.markup === markup.s) return;
    const focus = box.contains(document.activeElement) ? document.activeElement : null; if (typing(focus) || (picking && box.contains(picking))) { owed = true; return; } box.markup = markup.s;
    const k = focus?.dataset.k, caret = focus && 'selectionStart' in focus ? (() => { try { return [focus.selectionStart, focus.selectionEnd, focus.value]; } catch { return null; } })() : null;
    const typed = Object.fromEntries(qsa('form [data-k]', box).map(i => [i.dataset.k, i.value])), scroll = qs('[data-scroll]', box)?.scrollTop, top = box.scrollTop;
    box.innerHTML = markup.s;
    for (const i of qsa('form [data-k]', box)) if (typed[i.dataset.k] && i.tagName === 'INPUT') i.value = typed[i.dataset.k];
    for (const i of qsa('[data-set]', box)) i.was = i.value;
    qsa('[data-some]', box).forEach(i => { i.indeterminate = true; });
    if (scroll != null && qs('[data-scroll]', box)) qs('[data-scroll]', box).scrollTop = scroll; box.scrollTop = top;
    if (k) { const next = qsa('[data-k]', box).find(n => n.dataset.k === k); if (next && !next.disabled) { next.focus({ preventScroll: true }); if (caret && next.value === caret[2]) try { next.setSelectionRange(caret[0], caret[1]); } catch {} } else { box.tabIndex = -1; box.focus({ preventScroll: true }); } }
  }
  function paint() {
    owed = false;
    put('floors', P.floorsPanel(S)); put('list', P.listPanel(S)); put('tools', toolsBar()); put('look', P.lookPanel(S));
    const side = $('[data-panel="side"]'), panel = { details: P.detailsPanel, checks: P.checksPanel, files: P.filesPanel, setup: P.setupPanel }[S.tab](S);
    if (side.dataset.tab !== S.tab) { side.scrollTop = 0; side.markup = null; } side.dataset.tab = S.tab; put('side', panel); side.setAttribute('aria-labelledby', 'st-' + S.tab);
    qsa('[role=tab]', root).forEach(t => { const on = t.dataset.id === S.tab; t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; });
    map.draw(items(), S.sel); drawBar(); foot(); start();
  }
  function drawBar() {
    $('[data-do="preview"]').setAttribute('aria-pressed', S.preview);
    $('[data-saved]').textContent = { new: 'Nothing saved yet', saving: 'Saving…', saved: 'Saved in this browser', failed: 'Not saved' }[S.status];
    $('[data-do="undo"]').disabled = !S.hist.canUndo; $('[data-do="redo"]').disabled = !S.hist.canRedo;
    const n = S.check?.issues.filter(i => i.level === 'error').length, b = $('[data-checks]'); b.textContent = n ? plural(n, 'error', 'errors') : 'Checks'; b.classList.toggle('danger', !!n);
    const alert = S.stale ? html`<div class="alert alert-warn">This draft was changed in another tab. Saving here is off, so neither copy is lost. <button type="button" class="sm" data-do="stale-take">Use the other copy</button> <button type="button" class="sm" data-do="stale-keep">Keep this one</button></div>` : S.status === 'failed' ? html`<div class="alert alert-danger">This browser has no room left for the draft. Your work is only in this tab: <button type="button" class="sm" data-do="project">Download the project</button></div>` : S.problem ? html`<div class="alert alert-warn">${S.problem}</div>` : html``;
    if ($('[data-alert]').markup !== alert.s) { $('[data-alert]').markup = alert.s; $('[data-alert]').innerHTML = alert.s; }
  }
  function foot() {
    const m = map.metresPerPx(), nice = [.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 1e4, 1e5, 1e6].find(n => n / m > 48) || 1e6, s = $('[data-scale]');
    s.style.width = Math.round(nice / m) + 'px'; s.textContent = nice >= 1000 ? nice / 1000 + ' km' : nice + ' m';
    const c = $('[data-credit]'), shown = !S.preview ? S.base : S.doc.features.some(f => f.src === 'osm') ? 'osm' : 'none', b = BASEMAPS[shown]; if (c.dataset.base !== shown) { c.dataset.base = shown; c.innerHTML = b.credit ? html`<a href="${b.href}" target="_blank" rel="noopener noreferrer">${b.credit}</a>`.s : ''; }
  }
  function start() {
    const box = $('[data-start]'), show = M.isEmpty(S.doc) && !S.skipStart; box.hidden = !show;
    const markup = html`<h2>Start ${S.doc.venue.short}</h2><p class="muted">Begin with what the Kova apps already show there, or with an empty floor.</p><div class="row"><button type="button" class="primary" data-do="load" ${S.busy ? html`disabled` : ''}>${icon('download')}${S.busy || 'Load published map'}</button><button type="button" data-do="blank">Start empty</button><label class="btn-file"><input type="file" data-file multiple accept=".json,.geojson,.zip,application/json,application/zip"><span>Open files</span></label></div>`;
    if (show && box.markup !== markup.s) { box.markup = markup.s; box.innerHTML = markup.s; }
  }

  // ---- Tools ---------------------------------------------------------------------------------------------------------
  const SHAPES = { rect: ['Rectangle', 'R', 'rect'], poly: ['Polygon', 'P', 'poly'], line: ['Line', 'L', 'line'], point: ['Point', 'O', 'point'] };
  const shapesFor = kind => { const [t, c] = kind.split(':'); return t === 'outline' ? ['rect', 'poly'] : t === 'line' ? ['line'] : t === 'connector' ? (c === 'elevator' ? ['rect', 'poly', 'point'] : ['line', 'rect', 'poly']) : [...(M.CATEGORIES[c].shapes.includes('A') ? ['rect', 'poly'] : []), ...(M.CATEGORIES[c].shapes.includes('P') ? ['point'] : [])]; };
  function toolsBar() {
    const can = shapesFor(S.kind), b = (t, label, key, ic, off) => html`<button type="button" class="icon" data-do="tool" data-id="${t}" data-k="tool-${t}" aria-pressed="${S.tool === t}" aria-label="${label}" aria-keyshortcuts="${key}" title="${label} (${key})" ${off ? html`disabled` : ''}>${icon(ic)}</button>`;
    return html`<div class="tool-group">${b('select', 'Select', 'V', 'cursor')}${b('hand', 'Pan', 'H', 'hand')}</div>
      <div class="tool-group draw"><select data-set="tool-kind" data-k="tool-kind" aria-label="What to draw">${allKinds()}</select>${Object.entries(SHAPES).map(([t, [l, k, ic]]) => b(t, l, k, ic, !can.includes(t)))}<button type="button" class="sm" data-do="add-here" data-k="add-here" title="Adds one in the middle of the map, without a pointer">Add at center</button></div>
      <div class="tool-group"><details class="layers" data-open="layers" ${S.open.layers ? html`open` : ''}><summary class="sm" data-k="layers">${icon('layers')}Layers</summary><div class="layers-menu stack"><label>Basemap<select data-set="base" data-k="base">${Object.entries(BASEMAPS).map(([k, v]) => html`<option value="${k}" ${k === S.base ? html`selected` : ''}>${v.label}</option>`)}</select></label>
        ${Object.entries({ rooms: 'Rooms and areas', places: 'Places', connectors: 'Connectors', paths: 'Paths and walls', loose: 'Things with no floor', below: 'Floor below, faded' }).map(([k, l]) => html`<label class="inline"><input type="checkbox" data-set="show" data-id="${k}" data-k="show-${k}" ${S.show[k] ? html`checked` : ''}>${l}</label>`)}</div></details></div>`;
  }
  // Rooms and places share a list: the shape decides which one it becomes.
  const allKinds = () => html`${P.kindOptions(S.kind, ['outline'])}${[...new Set(Object.values(M.CATEGORIES).map(c => c.group))].map(g => html`<optgroup label="${g}">${Object.entries(M.CATEGORIES).filter(([, c]) => c.group === g).map(([k, c]) => html`<option value="cat:${k}" ${S.kind === 'cat:' + k ? html`selected` : ''}>${c.label}</option>`)}</optgroup>`)}${P.kindOptions(S.kind, ['connector', 'line'])}`;
  function setTool(t) {
    if (SHAPES[t]) {
      if (!shapesFor(S.kind).includes(t)) t = shapesFor(S.kind)[0];
      if (!canDraw()) t = 'select'; else { S.sel = []; if (S.kind.startsWith('line:')) S.show.paths = true; }
    }
    S.tool = t; map.setTool(t); draw();
  }
  function canDraw() {
    const [t, c] = S.kind.split(':'); if (t === 'outline' || floorNow() || (S.floor === 'none' && t === 'cat' && (M.CATEGORIES[c].ground || c === 'gate'))) return true;
    ctx.notice(S.doc.floors.length ? 'Pick a floor to draw on first.' : 'Add a floor first.'); if (!S.doc.floors.length) { S.skipStart = true; paint(); $('[data-k="fa-short"]')?.focus(); } return false;
  }
  function drawn(geom) {
    if (!canDraw()) return;
    const [t, cat] = S.kind.split(':'), type = t === 'cat' ? (geom.type === 'Point' ? 'place' : 'unit') : t, f = M.makeFeature(type, cat, geom, { floors: type === 'outline' || !floorNow() ? [] : [S.floor], src: S.doc.src, sub: M.CATEGORIES[cat]?.sub === 'shop' && t === 'cat' ? 'yes' : M.CATEGORIES[cat]?.sub && t === 'cat' ? 'service' : '' });
    // A line back to its start would read as a room in the cell files, so it is kept as two.
    const line = geom.type === 'LineString' && geom.coordinates, half = line && line.length > 3 && same(line[0], line.at(-1)) ? line.length >> 1 : 0, parts = half ? [line.slice(0, half + 1), line.slice(half)].map((coordinates, i) => (i ? { ...f, id: M.uuid(), geom: { ...geom, coordinates } } : { ...f, geom: { ...geom, coordinates } })) : [f];
    S.skipStart = true; if (commit(parts.reduce(M.addFeature, S.doc), { sel: parts.map(p => p.id), tab: 'details' }) && half) ctx.notice('A line back to its start is kept as two lines, so that it does not read as a room.');
  }
  function addHere() {
    const at = map.centre(), can = shapesFor(S.kind), f = frame(at), p = (x, y) => f.from([x, y]).map(round7), [t] = S.kind.split(':'), h = t === 'outline' ? 30 : t === 'connector' ? 2 : 5;
    drawn(can.includes('point') ? { type: 'Point', coordinates: at } : can.includes('rect') ? { type: 'Polygon', coordinates: [[p(-h, -h), p(h, -h), p(h, h), p(-h, h), p(-h, -h)]] } : { type: 'LineString', coordinates: [p(-h, 0), p(h, 0)] });
  }
  function remove() { if (!S.sel.length) return; const n = S.sel.length; commit(M.removeFeatures(S.doc, S.sel), { sel: [] }); ctx.notice(`Deleted ${plural(n, 'feature', 'features')}. Undo brings ${n === 1 ? 'it' : 'them'} back.`); }
  const copyOf = (f, over) => { const { imdf, placed: was, ...rest } = f; return derived(S.doc, f, { ...rest, id: M.uuid(), osm: null, ...over }); };
  function zoomTo(fs) { if (fs.length) map.fit(joinBoxes(fs.map(f => bboxOf(f.geom))), 21); }
  function fitFloor() { const on = S.doc.features.filter(f => (S.floor === 'none' ? f.type !== 'outline' && !f.floors.length : f.floors.includes(S.floor))); const fs = on.length ? on : S.doc.features; if (fs.length) zoomTo(fs); else { const f = frame([S.doc.venue.lon, S.doc.venue.lat]), r = S.doc.venue.radius; map.fit([...f.from([-r, -r]), ...f.from([r, r])]); } }

  // ---- Files ----------------------------------------------------------------------------------------------------------
  async function fetchCells(keys) {
    const out = {}, queue = [...keys]; let failed = 0;
    const one = async () => { for (let k; (k = queue.shift());) { const r = await fetch(CELLS + cellFile(k), { cache: 'no-cache', signal: abort.signal }).catch(e => { if (e.name === 'AbortError') throw e; return null; }); if (r?.status === 404) out[k] = null; else if (r?.ok) out[k] = await r.text(); else failed++; } };
    await Promise.all(Array.from({ length: 6 }, one)); return { out, failed };
  }
  async function load(keys) {
    S.busy = 'Loading…'; draw();
    try {
      const { out, failed } = await fetchCells(keys); if (!alive()) return; settle();
      if (failed) throw new Error(`${plural(failed, 'cell', 'cells')} could not be loaded from kovamaps.com, so nothing was added. Try again.`);
      const found = Object.values(out).filter(Boolean).length, was = M.isEmpty(S.doc), r = importCells(S.doc, out);
      S.report = { text: found ? `Loaded ${plural(found, 'published cell', 'published cells')}: ${plural(r.added, 'feature', 'features')} added${r.kept ? `, ${r.kept} other elements kept as they are` : ''}.${r.gone ? ` ${plural(r.gone, 'feature', 'features')} on floors you removed ${r.gone === 1 ? 'was' : 'were'} left out, and will leave the published cells too.` : ''}` : `Kova has no published indoor map here yet (${plural(keys.length, 'cell', 'cells')} checked). Draw it from the start.` };
      S.skipStart = true; commit(r.doc, was ? { floor: r.doc.floors.find(f => f.level === 1)?.id || r.doc.floors[0]?.id || null } : {});
      if (was && r.added) { paint(); const o = r.doc.features.filter(f => f.type === 'outline'); zoomTo(o.length ? o : r.doc.features); }
      ctx.notice(S.report.text);
    } catch (e) { if (e.name !== 'AbortError') ctx.fail(e); } finally { S.busy = ''; if (alive()) draw(); }
  }
  const published = () => cellsAround([S.doc.venue.lon, S.doc.venue.lat], Math.min(S.doc.venue.radius, 5000)).filter(k => !Object.hasOwn(S.doc.base, k));
  async function openFiles(list) {
    const began = S.doc; let doc = began; const was = M.isEmpty(doc), notes = [], said = [];
    try {
      const cells = {}, imdf = [], single = [];
      for (const file of list) {
        if (file.size > 80e6) throw new Error(`${file.name} is too large.`);
        const bytes = new Uint8Array(await file.arrayBuffer()), zip = bytes[0] === 0x50 && bytes[1] === 0x4B;
        for (const f of zip ? await readZip(bytes, n => /\.(json|geojson)$/i.test(n)) : [{ name: file.name, text: new TextDecoder().decode(bytes).replace(/^\ufeff/, '') }]) {
          const key = cellKeyOf(f.name); if (key) { if (Object.hasOwn(cells, key) && cells[key] !== f.text) throw new Error(`There are two different copies of ${cellFile(key)} in these files. Open only the one you want.`); cells[key] = f.text; continue; }
          let head; try { head = JSON.parse(f.text); } catch { throw new Error(`${f.name} is not valid JSON.`); }
          if (head?.v && head.venue && head.features) {
            const r = openProject(head); if (r.doc.venue.short !== S.doc.venue.short) throw new Error(`${f.name} is a project for ${r.doc.venue.short}. Open that venue in Studio first.`);
            if (!was && !confirm('Replace this draft with the project file? Undo brings the current draft back.')) return;
            if (!alive()) return; doc = placed(r.doc, venue); said.push(`Opened ${f.name}`); if (r.dropped) notes.push(`${plural(r.dropped, 'feature was', 'features were')} damaged and left out.`);
          } else if (Array.isArray(head?.elements)) single.push(f); else imdf.push(f);
        }
      }
      if (Object.keys(cells).length) { const r = importCells(doc, cells, 'Imported from ' + (list.length === 1 ? list[0].name : 'cell files')); doc = r.doc; said.push(`${plural(Object.keys(cells).length, 'cell file', 'cell files')}: ${plural(r.added, 'feature', 'features')} added`); if (r.gone) notes.push(`${plural(r.gone, 'feature', 'features')} on floors you removed ${r.gone === 1 ? 'was' : 'were'} left out, and will leave the published cells too.`); if (r.kept) notes.push(`${r.kept} elements Studio does not edit stay in the files.`); }
      for (const f of single) { const r = importElements(doc, f.text, f.name); doc = r.doc; said.push(`${f.name}: ${plural(r.added, 'feature', 'features')} added`); if (r.kept) notes.push(`${r.kept} elements in ${f.name} are of a kind Studio does not read.`); if (r.unlike) notes.push(`${plural(r.unlike, 'element', 'elements')} in ${f.name} ${r.unlike === 1 ? 'is' : 'are'} here already with another direction or source. What was here is kept.`); }
      if (imdf.length) { const r = importImdf(doc, readImdf(imdf), list.length === 1 ? list[0].name : 'IMDF files'); doc = r.doc; said.push(`IMDF: ${plural(r.added, 'feature', 'features')} added`); notes.push(...r.notes); }
      if (!alive()) return; settle();
      if (S.doc !== began) throw new Error('The draft changed while the files were being read, so nothing was added. Open them again.');
      S.report = { text: said.join('. ') + '.', notes }; S.skipStart = true; commit(doc, { tab: 'files', ...(was ? { floor: doc.floors.find(f => f.level === 1)?.id || doc.floors[0]?.id || null } : {}) });
      if (was) { paint(); fitFloor(); }
    } catch (e) { ctx.fail(e); }
  }
  function download(name, data, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
  const slug = () => S.doc.venue.short.replace(/[^\w-]+/g, '-').toLowerCase() || 'venue', now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  // ---- Commands ---------------------------------------------------------------------------------------------------------
  const COMMANDS = {
    undo() { S.hist.undo(); changed(); }, redo() { S.hist.redo(); changed(); },
    tab(id) { S.tab = id; if (matchMedia('(max-width: 900px)').matches) $('.studio-right').scrollIntoView({ block: 'start' }); },
    'list-more'() { const n = S.listed || P.LIMIT; S.listed = n + P.LIMIT; paint(); qsa('.feature-list button', root)[n]?.focus(); },
    floor(id) { S.floor = id; S.listed = P.LIMIT; S.sel = S.sel.filter(x => { const f = feature(x); return f?.type === 'outline' || (id === 'none' ? !f?.floors.length : f?.floors.includes(id)); }); if (S.tool !== 'hand' && S.tool !== 'select' && id === 'none') setTool('select'); },
    'floor-up'() { commit(M.moveFloor(S.doc, S.floor, 1)); }, 'floor-down'() { commit(M.moveFloor(S.doc, S.floor, -1)); },
    'floor-remove'() { const n = M.onlyOnFloor(S.doc, S.floor).length, f = floorNow(); commit(M.removeFloor(S.doc, S.floor)); ctx.notice(`Deleted floor ${f.short}${n ? ` and ${plural(n, 'feature', 'features')} only on it` : ''}. Undo brings it back.`); },
    pick(id, e) { const f = feature(id); if (!f) return; S.sel = e.shiftKey || e.metaKey || e.ctrlKey ? (S.sel.includes(id) ? S.sel.filter(x => x !== id) : [...S.sel, id]) : [id]; S.tab = 'details'; if (S.tool !== 'select') setTool('select'); if (!map.sees(f.geom)) zoomTo([f]); },
    preview() { S.preview = !S.preview; S.open.lookFloors = false; map.setPreview(S.preview); },
    'look-floors'() { S.open.lookFloors = !S.open.lookFloors; }, 'look-floor'(id) { S.open.lookFloors = false; COMMANDS.floor(id); paint(); $('[data-k="look-floors"]')?.focus(); },
    browse() { $('[data-filter]').focus(); },
    tool: setTool, 'add-here': addHere, zoom(id) { map.zoom(+id); }, fit: fitFloor,
    duplicate() { const at = map.centre(), d = frame(at).from([2, -2]), copies = chosen().map(f => copyOf(f, { geom: mapGeometry(f.geom, p => [round7(p[0] + d[0] - at[0]), round7(p[1] + d[1] - at[1])]) })); commit({ ...S.doc, features: [...S.doc.features, ...copies] }, { sel: copies.map(f => f.id) }); },
    'zoom-sel'() { zoomTo(chosen()); }, remove,
    issue(id) {
      const i = S.check?.issues[id]; if (!i) return;
      if (i.source) { S.tab = 'setup'; S.open['src-' + i.source] = true; if (S.sel.length !== i.ids.length) S.sel = []; return; }
      const fs = i.ids.map(feature).filter(Boolean); if (!fs.length) { if (i.floor) { S.floor = i.floor; S.open.floor = true; } else S.tab = 'setup'; return; }
      const home = i.floor && fs.some(f => f.floors.includes(i.floor)) ? i.floor : fs[0].type === 'outline' ? S.floor : fs[0].floors.includes(S.floor) ? S.floor : fs[0].floors[0] || 'none';
      S.floor = home; S.sel = fs.map(f => f.id); for (const f of fs) if (TYPE_LAYER[f.type]) S.show[TYPE_LAYER[f.type]] = true; if (S.tool !== 'select') setTool('select'); zoomTo(fs);
    },
    // The person vouches for the source shown: it replaces what every published copy says.
    'own-source'(id) { const ids = new Set(S.check?.issues[+id]?.ids || []); if (ids.size) commit({ ...S.doc, features: S.doc.features.map(f => (ids.has(f.id) ? { ...f, said: true } : f)) }); },
    'floor-areas'() { const need = floorAreasNeeded(S.doc); if (!need.length) { ctx.notice('These places are outside every building outline. Draw a room or area under them.'); return; } if (commit({ ...S.doc, features: [...S.doc.features, ...need.map(n => derived(S.doc, n.outline, M.makeFeature('unit', 'area', n.outline.geom, { floors: [n.floor], src: n.outline.src, ...(n.outline.said ? { said: true } : {}) })))] })) ctx.notice(`Added ${plural(need.length, 'floor area', 'floor areas')} shaped like the building outline.`); },
    load() { const keys = published(); if (keys.length) return load(keys); ctx.notice('Every published cell around this venue is already loaded.'); }, 'load-missing'() { return load(S.cells.missing); },
    blank() { S.skipStart = true; paint(); $('[data-k="fa-short"]')?.focus(); },
    'imdf-zip'() { const c = current(); if (c) download(`${slug()}-imdf${S.profile === 'kova' ? '-kova' : ''}.zip`, writeZip(imdfFiles(c.imdf, now())), 'application/zip'); },
    'imdf-json'() { const c = current(); if (c) download(`${slug()}-imdf${S.profile === 'kova' ? '-kova' : ''}.json`, imdfJson(c.imdf, now()), 'application/json'); },
    async 'cells-zip'() { const x = cellsReady(); if (x && await unchanged(x.files.filter(f => f.changed))) download(`${slug()}-cells.zip`, writeZip(x.files.filter(f => f.changed).map(f => ({ name: f.name, text: f.text }))), 'application/zip'); },
    async 'cell-file'(id) { const f = cellsReady()?.files.find(y => y.key === id); if (f && await unchanged([f])) download(f.name, f.text, 'application/json'); },
    project() { download(`${slug()}-studio.json`, JSON.stringify(S.doc), 'application/json'); },
    reset() { if (!confirm(`Clear the whole ${S.doc.venue.short} draft? Undo brings it back until you leave Tower.`)) return; commit(M.newDoc(venue), { sel: [], report: null, tab: 'details', skipStart: false }); },
    'source-add'() { const k = 'src-' + M.uuid().slice(0, 8); S.open['src-' + k] = true; commit({ ...S.doc, sources: { ...S.doc.sources, [k]: { name: '', license: '', attribution: '', url: '', collected: '', note: '' } } }); paint(); $(`[data-k="source.${k}.name"]`)?.focus(); },
    'source-remove'(k) { const { [k]: _, ...sources } = S.doc.sources; const next = { ...S.doc, sources }; commit(S.doc.src !== k ? next : M.drawnFrom(next, S.base === 'usgs' && M.basemapOf(S.doc, k) !== 'usgs' ? 'usgs' : 'osm')); },
    'stale-take'() { sessions.delete(S.key); const old = S.view; S.stale = false; close(); sessionFor(venue).view = old; if (ctx.alive()) studioVenue(ctx); }, 'stale-keep'() { S.stale = false; save(true); },
  };
  // Exports are made from the draft as it is now, never from a check that is still catching up.
  function current() { clearTimeout(timers.check); recheck(); if (S.check.errors.imdf) { S.tab = 'checks'; return null; } return S.check; }
  function cellsReady() { clearTimeout(timers.check); recheck(); if (S.check.errors.cells) { S.tab = 'checks'; return null; } return S.cells && !S.cells.missing.length ? S.cells : null; }

  /** A cell file replaces the published one, so ask first when that has changed since this draft read it. */
  async function unchanged(files) {
    S.busy = 'Checking…'; draw(); const { out, failed } = await fetchCells(files.map(f => f.key)).finally(() => { S.busy = ''; if (alive()) draw(); }); if (!alive()) return false;
    const n = Object.entries(out).filter(([k, t]) => t !== S.doc.base[k]).length;
    return !(n || failed) || confirm(n ? `${plural(n, 'cell differs', 'cells differ')} from the copy on kovamaps.com now, so this file would undo someone else's change. Export anyway?` : 'The published copy could not be checked for newer changes. Export anyway?');
  }

  // ---- Settings ------------------------------------------------------------------------------------------------------------
  const patchAll = patch => { const ids = new Set(S.sel); commit({ ...S.doc, features: S.doc.features.map(f => (ids.has(f.id) ? M.patched(S.doc, f, typeof patch === 'function' ? patch(f) : patch) : f)) }); };
  function set(k, input) {
    const v = input.type === 'checkbox' ? input.checked : input.value.trim(), refuse = why => { ctx.notice(why); for (const b of qsa('[data-panel]', root)) b.markup = null; draw(); };
    if (typeof v === 'string' && v.length > (k === 'floor.short' ? M.MAX_SIGN : M.MAX_TEXT) && k !== 'coords') return refuse(`That is too long. ${k === 'floor.short' ? 'A sign' : 'This field'} holds ${k === 'floor.short' ? M.MAX_SIGN : M.MAX_TEXT} characters.`);
    if (k === 'floor.short' && v.includes(';')) return refuse(NO_SEMICOLON);
    if (k === 'tool-kind') { S.kind = v; if (SHAPES[S.tool] || S.tool === 'select') setTool(SHAPES[S.tool] ? S.tool : shapesFor(v)[0]); return draw(); }
    if (k === 'base') { S.base = v; map.setBasemap(v); const from = M.basemapOf(S.doc); if (v !== 'none' && from && from !== v) { commit(M.drawnFrom(S.doc, v)); ctx.notice(`New drawings will say they come from ${S.doc.sources[S.doc.src].name}.`); } return draw(); }
    if (k === 'show') { S.show = { ...S.show, [input.dataset.id]: v }; return draw(); }
    if (k === 'profile') { S.profile = v; S.check = null; later('check', recheck, 0); return draw(); }
    if (k.startsWith('floor.')) {
      const f = floorNow(), key = k.slice(6); let to = v; if (!f) return;
      if (key === 'level' || key === 'ordinal') {
        to = v === '' ? NaN : Number(v); if (!Number.isFinite(to) || Math.abs(to) > 200 || (key === 'ordinal' && !Number.isInteger(to))) return refuse(key === 'ordinal' ? 'The IMDF order must be a whole number.' : 'Enter a number, such as 3 or 3.5.');
        const after = M.updateFloor(S.doc, f.id, { [key]: to }).floors; if (new Set(after.map(x => x.level)).size < after.length) return refuse(`Another floor is already number ${to}.`);
        if (after.some((x, i) => i && x.ordinal <= after[i - 1].ordinal)) return refuse('IMDF order must rise with the floor numbers. Change the other floor first, or use Move up and Move down.');
      }
      return commit(M.updateFloor(S.doc, f.id, { [key]: to }));
    }
    if (k.startsWith('venue.')) return commit({ ...S.doc, venue: { ...S.doc.venue, [k.slice(6)]: v } });
    if (k.startsWith('address.')) return commit({ ...S.doc, venue: { ...S.doc.venue, address: { ...S.doc.venue.address, [k.slice(8)]: ['address.country', 'address.province'].includes(k) ? v.toUpperCase() : v } } });
    if (k.startsWith('source.')) { const [, id, key] = k.split('.'); if (id === 'osm') return; return commit(M.updateSource(S.doc, id, { [key]: v })); }
    if (k === 'default-src') return commit({ ...S.doc, src: v });
    if (!S.sel.length) return;
    if (k === 'on-floor') { const id = input.dataset.id, order = S.doc.floors.map(f => f.id); return patchAll(f => (f.type === 'outline' ? {} : { floors: v ? order.filter(x => x === id || f.floors.includes(x)) : f.floors.filter(x => x !== id) })); }
    if (k === 'copy-to') { if (!v) return; const copies = chosen().filter(f => f.type !== 'outline').map(f => copyOf(f, { floors: [v] })); if (commit({ ...S.doc, features: [...S.doc.features, ...copies] }, { floor: v, sel: copies.map(f => f.id) })) ctx.notice(`Copied to floor ${floorNow().short}.`); return; }
    if (k === 'kind') { const cat = v.split(':')[1], sub = chosen()[0].type === 'unit' || chosen()[0].type === 'place' ? M.CATEGORIES[cat].sub : ''; return patchAll({ cat, ...(cat === 'elevator' ? { dir: undefined } : {}), sub: sub === 'shop' ? 'yes' : sub ? 'service' : '' }); }
    if (k === 'sub') { if (!/^[\w:;-]{1,60}$/.test(v)) return refuse('Use a map tag value such as duty_free: letters, digits and underscores.');
      // Some words name a kind of their own: a service "cafe" is a cafe. Others name nothing the map can hold here.
      const real = new Map(chosen().map(f => [f.id, kindWith(f, v)])), kinds = chosen().map(f => real.get(f.id)), other = kinds.find((k, i) => k && k.cat !== chosen()[i].cat); if (kinds.some((k, i) => !k || k.type !== chosen()[i].type || (k.cat !== chosen()[i].cat && k.cat === 'room'))) return refuse(`"${v}" cannot be used for this. Choose another type.`);
      patchAll(f => ({ cat: real.get(f.id).cat, sub: real.get(f.id).sub })); if (other) ctx.notice(`That is its own type here: ${M.CATEGORIES[other.cat].label}.`); return; }
    if (k === 'dir') return patchAll(f => { const { dir, ...rest } = f; return v ? { dir: v } : { ...rest, dir: undefined }; });
    if (k === 'coords') {
      const f = chosen()[0], area = polygonsOf(f.geom).length > 0, runs = v.split(/\n\s*\n/).map(b => b.split('\n').filter(l => l.trim()).map(l => { const m = /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(l); return m ? [round7(+m[2]), round7(+m[1])] : null; }));
      const g = runs.flat().includes(null) ? null : M.cleanGeometry({ type: f.geom.type, coordinates: area ? runs : f.geom.type === 'Point' ? runs[0]?.[0] : runs[0] });
      return g ? patchAll({ geom: g }) : refuse('Write one corner per line as latitude, longitude. Leave an empty line before a hole.');
    }
    if (['name', 'ref', 'src'].includes(k)) patchAll({ [k]: v });
  }

  // ---- Events ----------------------------------------------------------------------------------------------------------------
  const listen = (on, type, fn, o) => on.addEventListener(type, fn, { ...o, signal: abort.signal });
  listen(root, 'click', e => { const b = e.target.closest('[data-do]'); if (!b || b.disabled) return; const r = COMMANDS[b.dataset.do]?.(b.dataset.id, e); draw(); r?.catch?.(ctx.fail); });
  listen(root, 'change', e => { held = false; const i = e.target; if (i === picking) picking = null; if (i.matches('[data-file]')) { const files = [...i.files]; i.value = ''; if (files.length) openFiles(files); return; } if (i.dataset.set) take(i); });
  listen(root, 'focusout', e => { if (e.target === picking) picking = null; if (owed) draw(); });
  listen(root, 'input', e => { if (e.target.matches('[data-filter]')) { S.filter = e.target.value; S.listed = P.LIMIT; draw(); } });
  listen(root, 'submit', e => {
    if (e.target.dataset.form !== 'floor') return; e.preventDefault();
    const short = e.target.elements.short.value.trim(), name = e.target.elements.name.value.trim(); if (!short) return; if (short.includes(';')) { ctx.notice(NO_SEMICOLON); return; }
    let level = M.levelFromSign(short); const known = S.doc.floors.map(f => f.level);
    if (level === null) { const top = known.length ? Math.max(...known) : -1; const said = prompt(`What number is floor "${short}" in the apps? A mezzanine between 1 and 2 is 1.5.`, String(top + 1)); if (said === null) return; level = said.trim() === '' ? NaN : Number(said); }
    if (!Number.isFinite(level) || Math.abs(level) > 200) { ctx.notice('Enter a number, such as 3 or 3.5.'); return; }
    if (known.includes(level)) { ctx.notice(`Floor ${S.doc.floors.find(f => f.level === level).short} is already number ${level}.`); return; }
    const r = M.addFloor(S.doc, { short, name, level }); e.target.reset(); S.skipStart = true; commit(r.doc, { floor: r.id });
  });
  listen(root, 'toggle', e => { const k = e.target.dataset?.open; if (k && !!S.open[k] !== e.target.open) { S.open[k] = e.target.open; for (const b of qsa('[data-panel]', root)) if (b.contains(e.target)) b.markup = null; } }, { capture: true });
  listen(root, 'pointerdown', e => { picking = e.target.closest('select'); held = !picking; // a native list may swallow the release
    if (S.open.lookFloors && !e.target.closest('.look-side')) S.open.lookFloors = false;
    const l = $('.layers'); if (l?.open && !l.contains(e.target)) { l.open = false; S.open.layers = false; } }, { capture: true });
  for (const t of ['pointerup', 'pointercancel']) listen(window, t, () => { if (held) { held = false; setTimeout(() => { if (alive()) paint(); }, 0); } });
  listen(root, 'keydown', e => {
    if (picking && !e.target.closest('select')) picking = null;
    if (e.target.getAttribute('role') === 'tab' && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) { const all = Object.keys(P.TABS), i = all.indexOf(S.tab); S.tab = e.key === 'Home' ? all[0] : e.key === 'End' ? all.at(-1) : all[(i + (e.key === 'ArrowLeft' ? all.length - 1 : 1)) % all.length]; e.preventDefault(); paint(); $('#st-' + S.tab).focus(); }
    if (e.key === 'Escape' && S.open.lookFloors && e.target.closest('.look-side')) { S.open.lookFloors = false; paint(); $('[data-k="look-floors"]').focus(); }
    if (e.key === 'Escape' && S.open.layers && e.target.closest('.layers')) { S.open.layers = false; $('.layers').open = false; $('[data-k="layers"]').focus(); }
    if (e.target.matches('.feature-list button,.floor-list button') && ['ArrowDown', 'ArrowUp'].includes(e.key)) { const li = e.target.closest('li')[e.key === 'ArrowDown' ? 'nextElementSibling' : 'previousElementSibling']; if (li) { e.preventDefault(); qs('button', li).focus(); } }
  });
  listen(document, 'keydown', e => {
    if (!alive() || e.target.closest?.('input:not([type=checkbox]):not([type=file]),textarea,select,[contenteditable]') || (e.target !== document.body && !root.contains(e.target) && e.target.id !== 'main')) return;
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    if (mod && k === 'z') { e.preventDefault(); COMMANDS[e.shiftKey ? 'redo' : 'undo'](); return; }
    if (mod && k === 'y') { e.preventDefault(); COMMANDS.redo(); return; }
    if (mod && k === 'd' && S.sel.length) { e.preventDefault(); COMMANDS.duplicate(); return; }
    if (mod || e.altKey) return;
    const t = { v: 'select', h: 'hand', r: 'rect', p: 'poly', l: 'line', o: 'point' }[k]; if (t) { e.preventDefault(); if (SHAPES[t] && !shapesFor(S.kind).includes(t)) { ctx.notice(`${M.kindOf({ type: S.kind.startsWith('cat:') ? 'unit' : S.kind.split(':')[0], cat: S.kind.split(':')[1] }).label} cannot be drawn as a ${SHAPES[t][0].toLowerCase()}.`); return; } setTool(t); $('[data-map]').focus({ preventScroll: true }); }
  });
  listen(window, 'storage', e => { if (e.key === DRAFT + S.key && e.newValue !== S.saved) { S.stale = true; drawBar(); } });
  listen(window, 'pagehide', () => { settle(); if (S.status === 'saving') save(); }); listen(document, 'visibilitychange', () => { if (document.hidden) { settle(); if (S.status === 'saving') save(); } });
  listen(window, 'hashchange', () => close());
  function close() { if (abort.signal.aborted) return; settle(); if (S.status === 'saving') save(); Object.values(timers).forEach(clearTimeout); abort.abort(); map.destroy(); if (open === me) open = null; }
  const me = { close }; open = me;

  map.setBasemap(S.base); map.setPreview(S.preview); map.setTool(S.tool); paint();
  if (S.fresh) { S.fresh = false; fitFloor(); }
  if (!S.check) later('check', recheck, 0);
}
