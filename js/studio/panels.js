// The Studio's side panels as markup. Everything here is a pure function of the editor's state; js/pages/studio.js binds
// it. Controls carry data-do (a click), data-set (a change) and data-k (where keyboard focus returns after a redraw).
'use strict';
import { html, raw, fmtNum, table, href } from '../util.js';
import { icon } from '../icons.js';
import { polygonsOf, runsOf, areaM2 } from './geo.js';
import { CATEGORIES, CONNECTORS, OUTLINES, LINES, TYPES, SHOPS, VENUE_CATEGORIES, LICENSES, ADDRESS_FIELDS, kindOf, labelOf, signOf } from './model.js';
import { PROFILES } from './imdf.js';
import { IMDF_CATEGORIES } from './imdf-categories.js';
import { hiddenIn } from './cells.js';
import { LEVELS } from './validate.js';

const opt = (v, text, now) => html`<option value="${v}" ${raw(String(v) === String(now ?? '') ? 'selected' : '')}>${text}</option>`;
const field = (label, k, value, more = '') => html`<label>${label}<input data-set="${k}" data-k="${k}" value="${value ?? ''}" autocomplete="off" ${more}></label>`;
const plural = (n, one, many) => `${fmtNum(n)} ${n === 1 ? one : many}`;
export const TABS = { details: 'Details', checks: 'Checks', files: 'Files', setup: 'Setup' };
const GROUPS = [...new Set(Object.values(CATEGORIES).map(c => c.group))];

/** Every kind that can be drawn, grouped, as options whose value is "type:category". */
export const kindOptions = (now, types = ['outline', 'cat', 'connector', 'line'], shape = '') => html`
  ${types.includes('outline') ? html`<optgroup label="Buildings">${Object.entries(OUTLINES).map(([k, v]) => opt('outline:' + k, v.label + ' outline', now))}</optgroup>` : ''}
  ${types.includes('cat') ? GROUPS.map(g => html`<optgroup label="${g}">${Object.entries(CATEGORIES).filter(([, c]) => c.group === g && c.shapes.includes(shape)).map(([k, c]) => opt('cat:' + k, c.label, now))}</optgroup>`) : ''}
  ${types.includes('connector') ? html`<optgroup label="Between floors">${Object.entries(CONNECTORS).map(([k, v]) => opt('connector:' + k, v.label, now))}</optgroup>` : ''}
  ${types.includes('line') ? html`<optgroup label="Lines">${Object.entries(LINES).map(([k, v]) => opt('line:' + k, v.label, now))}</optgroup>` : ''}`;

// ---- Floors and features ----------------------------------------------------------------------------------------
export function floorsPanel(S) {
  const { doc } = S, count = new Map(), loose = doc.features.filter(f => !f.floors.length && f.type !== 'outline').length;
  for (const f of doc.features) for (const x of f.floors) count.set(x, (count.get(x) || 0) + 1);
  const now = doc.floors.find(f => f.id === S.floor), i = doc.floors.indexOf(now);
  return html`<div class="card-head"><h2 id="floors-h">Floors</h2></div>
    ${doc.floors.length ? html`<ul class="floor-list" aria-labelledby="floors-h">${[...doc.floors].reverse().map(f => html`<li><button type="button" data-do="floor" data-id="${f.id}" data-k="floor-${f.id}" aria-pressed="${f.id === S.floor}"><span class="mono sign">${f.short || '?'}</span><span class="grow">${f.name || 'Floor ' + (f.short || signOf(f.level))}</span><span class="mono muted">${count.get(f.id) || 0}</span></button></li>`)}</ul>` : html`<p class="muted small">No floors yet. Add the first one to start drawing.</p>`}
    ${loose ? html`<ul class="floor-list"><li><button type="button" data-do="floor" data-id="none" data-k="floor-none" aria-pressed="${S.floor === 'none'}"><span class="mono sign">–</span><span class="grow">No floor</span><span class="mono muted">${loose}</span></button></li></ul>` : ''}
    <form data-form="floor" class="floor-add"><label>Sign<input name="short" data-k="fa-short" required maxlength="20" placeholder="3A" autocomplete="off"></label><label>Name<input name="name" data-k="fa-name" maxlength="100" placeholder="Optional" autocomplete="off"></label><button data-k="fa-go">${icon('plus')}Add floor</button></form>
    ${now ? html`<details class="collapse" data-open="floor" ${raw(S.open.floor ? 'open' : '')}><summary data-k="floor-more">Edit floor ${now.short}</summary><div class="stack">
      <div class="pair">${field('Sign', 'floor.short', now.short)}${field('Name', 'floor.name', now.name)}</div>
      <div class="pair">${field('Number in the apps', 'floor.level', now.level, raw('inputmode="decimal"'))}${field('IMDF order', 'floor.ordinal', now.ordinal, raw('inputmode="numeric"'))}</div>
      <p class="footnote">The apps sort and label floors by number. IMDF orders them with whole numbers and shows the sign.</p>
      <label>IMDF category<select data-set="floor.category" data-k="floor.category">${[...IMDF_CATEGORIES.level].map(c => opt(c, c, now.category))}</select></label>
      <label class="inline"><input type="checkbox" data-set="floor.outdoor" data-k="floor.outdoor" ${raw(now.outdoor ? 'checked' : '')}> Outdoors</label>
      <div class="row"><button type="button" class="sm" data-do="floor-up" data-k="floor-up" ${raw(i === doc.floors.length - 1 ? 'disabled' : '')}>Move up</button><button type="button" class="sm" data-do="floor-down" data-k="floor-down" ${raw(i === 0 ? 'disabled' : '')}>Move down</button><button type="button" class="sm danger" data-do="floor-remove" data-k="floor-remove">Delete floor</button></div>
    </div></details>` : ''}`;
}
export const LIMIT = 300;
export function listPanel(S) {
  const q = S.filter.trim().toLowerCase(), all = S.doc.features.filter(f => (f.type === 'outline' ? S.floor !== 'none' : S.floor === 'none' ? !f.floors.length : f.floors.includes(S.floor)));
  const rows = all.filter(f => !q || (labelOf(f) + ' ' + f.ref + ' ' + (kindOf(f)?.label || '')).toLowerCase().includes(q)).sort((a, b) => (a.type === 'outline' ? 0 : 1) - (b.type === 'outline' ? 0 : 1) || labelOf(a).localeCompare(labelOf(b), undefined, { numeric: true }));
  return html`<div class="card-head"><h2>On this floor</h2><span class="small muted mono">${rows.length}</span></div>
    <input type="search" data-filter data-k="filter" value="${S.filter}" placeholder="Filter by name or kind" aria-label="Filter features">
    ${rows.length ? html`<ul class="feature-list" data-scroll="list">${rows.slice(0, S.listed || LIMIT).map(f => html`<li><button type="button" data-do="pick" data-id="${f.id}" data-k="f-${f.id}" aria-pressed="${S.sel.includes(f.id)}"><i class="swatch ${tone(f)}"></i><span class="grow">${labelOf(f)}</span><span class="muted">${labelOf(f) === kindOf(f)?.label ? '' : kindOf(f)?.label}</span></button></li>`)}</ul>${rows.length > (S.listed || LIMIT) ? html`<button type="button" class="sm" data-do="list-more" data-k="list-more">Show ${Math.min(LIMIT, rows.length - (S.listed || LIMIT))} more of ${rows.length}</button>` : ''}` : html`<p class="muted small">${q ? 'Nothing matches.' : 'Nothing drawn here yet.'}</p>`}`;
}
/** The color family of a feature, shared by the map and the list. */
export function tone(f) {
  if (f.type === 'outline') return 'k-outline';
  if (f.type === 'connector') return 'k-connector';
  if (f.type === 'line') return 'k-line';
  return { room: 'k-room', corridor: 'k-corridor', area: 'k-area', restricted: 'k-restricted', gate: 'k-gate' }[f.cat] || { Airport: 'k-airport', 'Shops and food': 'k-shop', Services: 'k-service', 'Getting here': 'k-travel' }[CATEGORIES[f.cat]?.group] || 'k-room';
}

/** What stands over the preview: north, the floor button under it, and the venue's own list. */
export function lookPanel(S) {
  if (!S.preview) return html``;
  const { doc } = S, now = doc.floors.find(f => f.id === S.floor), sign = now ? now.short || signOf(now.level) : '–', spoken = now ? `Floor ${sign}` : 'No floor';
  return html`<div class="look-side"><span class="look-round look-north" role="img" aria-label="North is up"><i></i>N</span>
      ${doc.floors.length ? html`<button type="button" class="look-round" data-do="look-floors" data-k="look-floors" aria-expanded="${!!S.open.lookFloors}" aria-label="${spoken}. Change floor" title="Change floor"><span class="${sign.length > 3 ? 'long' : ''}">${sign}</span></button>` : ''}
      ${S.open.lookFloors && doc.floors.length ? html`<ul class="look-floors" aria-label="Floors">${[...doc.floors].reverse().map(f => html`<li><button type="button" data-do="look-floor" data-id="${f.id}" data-k="look-${f.id}" aria-pressed="${f.id === S.floor}" aria-label="Floor ${f.short || signOf(f.level)}${f.name ? ', ' + f.name : ''}">${f.short || signOf(f.level)}</button></li>`)}</ul>` : ''}</div>
    <button type="button" class="look-browse" data-do="browse" data-k="browse">Browse ${doc.venue.short}</button>`;
}

// ---- Details --------------------------------------------------------------------------------------------------------
export const coordText = g => runsOf(g).map(r => (polygonsOf(g).length ? r.slice(0, -1) : r).map(p => p[1] + ', ' + p[0]).join('\n')).join('\n\n');
const sizeText = f => { const p = polygonsOf(f.geom); return p.length ? fmtNum(Math.round(p.reduce((n, r) => n + areaM2(r[0]) - r.slice(1).reduce((m, h) => m + areaM2(h), 0), 0))) + ' m²' : ''; };
export function detailsPanel(S) {
  const { doc } = S, chosen = S.sel.map(id => doc.features.find(f => f.id === id)).filter(Boolean), sources = Object.entries(doc.sources);
  if (!chosen.length) return html`<h2>Details</h2><p class="muted">Pick something on the map or in the list, or choose a kind and a shape above the map to draw.</p>
    <dl class="kv keys"><dt><kbd>V</kbd></dt><dd>Select and move</dd><dt><kbd>R</kbd> <kbd>P</kbd></dt><dd>Rectangle, polygon</dd><dt><kbd>L</kbd> <kbd>O</kbd></dt><dd>Line, point</dd><dt><kbd>Space</kbd></dt><dd>Hold to pan while drawing</dd><dt><kbd>Shift</kbd></dt><dd>Keep a side square</dd><dt><kbd>Alt</kbd></dt><dd>Turn snapping off</dd><dt><kbd>Enter</kbd></dt><dd>Finish a shape</dd><dt><kbd>⌫</kbd></dt><dd>Remove the last corner, or the selection</dd></dl>`;
  const floorBoxes = html`<fieldset class="floors"><legend>Floors</legend>${doc.floors.map(x => { const n = chosen.filter(f => f.floors.includes(x.id)).length; return html`<label class="inline"><input type="checkbox" data-set="on-floor" data-id="${x.id}" data-k="on-${x.id}" ${raw(n === chosen.length ? 'checked' : '')} ${raw(n && n < chosen.length ? 'data-some' : '')}><span class="mono">${x.short}</span></label>`; })}</fieldset>`;
  const same = k => (chosen.every(f => f[k] === chosen[0][k]) ? chosen[0][k] : ''), src = same('src');
  const sourceField = html`<label>Source<select data-set="src" data-k="src">${src ? '' : html`<option value="" selected disabled>${chosen.length > 1 ? 'Different sources' : 'Choose a source'}</option>`}${sources.map(([k, s]) => opt(k, s.name || 'Unnamed source', src))}</select></label>${src && doc.sources[src] ? html`<p class="footnote">${Object.hasOwn(LICENSES, doc.sources[src].license) ? LICENSES[doc.sources[src].license] : 'No license set'}${doc.sources[src].attribution ? ' · ' + doc.sources[src].attribution : ''}. <button type="button" class="ghost sm" data-do="tab" data-id="setup">Edit sources</button></p>` : ''}`;
  const actions = html`<div class="row"><button type="button" class="sm" data-do="duplicate" data-k="duplicate">${icon('copy')}Duplicate</button><button type="button" class="sm" data-do="zoom-sel" data-k="zoom-sel">Zoom to</button><button type="button" class="sm danger" data-do="remove" data-k="remove">${icon('trash')}Delete</button></div>
    ${doc.floors.length > 1 && chosen.some(f => f.type !== 'outline') ? html`<label>Copy to floor<select data-set="copy-to" data-k="copy-to"><option value="">Choose a floor</option>${doc.floors.filter(x => x.id !== S.floor).map(x => opt(x.id, `${x.short} ${x.name}`.trim()))}</select></label>` : ''}`;
  if (chosen.length > 1) return html`<h2>${chosen.length} selected</h2>${chosen.every(f => f.type !== 'outline') ? floorBoxes : ''}${sourceField}${actions}`;
  const f = chosen[0], k = kindOf(f), kind = (f.type === 'unit' || f.type === 'place' ? 'cat' : f.type) + ':' + f.cat, hidden = hiddenIn(doc, f), issues = S.check?.issues.filter(i => i.level !== 'info' && i.ids.length < 40 && i.ids.includes(f.id)) || [];
  return html`<div class="card-head"><h2>${labelOf(f)}</h2><span class="badge">${TYPES[f.type]}</span></div>
    ${issues.length ? html`<ul class="alerts">${issues.slice(0, 4).map(i => html`<li class="alert ${i.level === 'error' ? 'alert-danger' : 'alert-warn'}">${i.text}</li>`)}</ul>` : ''}
    <label>Kind<select data-set="kind" data-k="kind">${kindOptions(kind, [f.type === 'unit' || f.type === 'place' ? 'cat' : f.type], f.type === 'place' ? 'P' : 'A')}</select></label>
    ${k.sub ? html`<label>${k.sub === 'shop' ? 'Shop type' : 'Service type'}<input data-set="sub" data-k="sub" value="${f.sub}" ${raw(k.sub === 'shop' ? 'list="studio-shops"' : '')} autocomplete="off" placeholder="${k.sub === 'shop' ? 'duty_free' : 'drinking_water'}"></label>${k.sub === 'shop' ? html`<datalist id="studio-shops">${Object.keys(SHOPS).map(s => html`<option value="${s}">`)}</datalist>` : ''}` : ''}
    <div class="pair">${field('Name', 'name', f.name)}${field(f.cat === 'gate' ? 'Gate number' : 'Number', 'ref', f.ref)}</div>
    ${f.type !== 'outline' ? floorBoxes : ''}
    ${f.type === 'connector' && f.cat !== 'elevator' ? html`<label>Direction<select data-set="dir" data-k="dir">${opt('', 'Both ways', f.dir)}${opt('up', 'Up', f.dir)}${opt('down', 'Down', f.dir)}</select></label>` : ''}
    ${sourceField}
    ${hidden ? html`<p class="alert">${hidden.ios && hidden.web ? `The apps will not show this: ${hidden.ios}.` : hidden.ios ? `The iOS app will not show this: ${hidden.ios}.` : `The web map will not show this: ${hidden.web}.`}</p>` : ''}
    ${actions}
    <details class="collapse" data-open="coords" ${raw(S.open.coords ? 'open' : '')}><summary data-k="coords-more">Coordinates and IDs</summary><div class="stack">
      ${f.geom.type === 'MultiPolygon' ? html`<p class="footnote">This shape has ${f.geom.coordinates.length} parts. Edit its corners on the map.</p>` : html`<label>Latitude, longitude<textarea data-set="coords" data-k="coords" class="mono" rows="6" spellcheck="false">${coordText(f.geom)}</textarea></label>`}
      <dl class="kv">${sizeText(f) ? html`<dt>Area</dt><dd class="mono">${sizeText(f)}</dd>` : ''}${f.osm ? html`<dt>Map element</dt><dd class="mono">${f.osm.type} ${f.osm.id}</dd>` : ''}<dt>Studio ID</dt><dd class="mono">${f.id}</dd></dl></div></details>`;
}

// ---- Checks -----------------------------------------------------------------------------------------------------------
const SHOWN = 100;
export function checksPanel(S) {
  const c = S.check; if (!c) return html`<h2>Checks</h2><p class="loading">Checking…</p>`;
  const errors = c.issues.filter(i => i.level === 'error').length, warns = c.issues.filter(i => i.level === 'warn').length;
  return html`<div class="card-head"><h2>Checks</h2><span class="badge ${errors ? 'danger' : warns ? 'tone-seen' : 'ok'}">${errors ? plural(errors, 'error', 'errors') : warns ? plural(warns, 'warning', 'warnings') : 'Ready'}</span></div>
    <p class="muted small">${errors ? 'Errors stop an export. ' : 'This plan can be exported. '}Rules follow OGC IMDF 1.0.0 and what the Kova apps read.</p>
    ${Object.keys(LEVELS).map(l => { const list = c.issues.filter(i => i.level === l); return list.length ? html`<h3>${LEVELS[l]} <span class="mono muted">${list.length}</span></h3><ul class="issues">${list.slice(0, SHOWN).map(i => { const n = c.issues.indexOf(i); return html`<li class="${l}">${i.ids.length || i.floor || i.source || i.code.startsWith('Address') || i.code.startsWith('Invalid') || i.code === 'CategoryMustBePresent' ? html`<button type="button" data-do="issue" data-id="${n}" data-k="i-${n}">${i.text}</button>` : html`<p>${i.text}</p>`}<span class="code">${i.for === 'imdf' ? 'IMDF' : i.for === 'cells' ? 'Cells' : 'All exports'} · ${i.code}</span>${i.fix === 'floor-area' ? html`<button type="button" class="sm" data-do="floor-areas" data-k="fix-${n}">Add building-shaped areas on every floor</button>` : i.fix === 'own-source' ? html`<button type="button" class="sm" data-do="own-source" data-id="${n}" data-k="fix-${n}">I drew ${i.ids.length === 1 ? 'it' : 'them'} from the source chosen here</button>` : ''}</li>`; })}</ul>${list.length > SHOWN ? html`<p class="footnote">${list.length - SHOWN} more.</p>` : ''}` : ''; })}
    ${c.issues.length ? '' : html`<div class="empty"><p>Nothing to fix.</p></div>`}`;
}

// ---- Files --------------------------------------------------------------------------------------------------------------
export function filesPanel(S) {
  const { doc } = S, c = S.check, x = S.cells, any = doc.features.length > 0, files = x?.files.filter(f => f.changed) || [];
  return html`<h2>Files</h2>
    <section><h3>Open</h3><p class="muted small">Published Kova cells, an IMDF archive (.zip or .json), cell files, or a Studio project.</p>
      <div class="row"><button type="button" data-do="load" data-k="load" ${raw(S.busy ? 'disabled' : '')}>${icon('download')}Load published map</button><label class="btn-file"><input type="file" data-file data-k="file" multiple accept=".json,.geojson,.zip,application/json,application/zip"><span>Open files</span></label></div>
      ${S.report ? html`<div class="alert" role="status">${S.report.text}${S.report.notes?.length ? html`<ul>${S.report.notes.slice(0, 8).map(n => html`<li>${n}</li>`)}</ul>${S.report.notes.length > 8 ? html`<details><summary>${S.report.notes.length - 8} more</summary><ul>${S.report.notes.slice(8).map(n => html`<li>${n}</li>`)}</ul></details>` : ''}` : ''}</div>` : ''}</section>
    <section><h3>Export IMDF</h3>
      <label>Format<select data-set="profile" data-k="profile">${Object.entries(PROFILES).map(([k, v]) => opt(k, v, S.profile))}</select></label>
      ${S.profile === 'kova' ? html`<p class="footnote">Uses the gate category that Scripts/imdf_to_indoor.py reads. It is not an OGC category, so other tools may refuse the file.</p>` : ''}
      ${c?.errors.imdf ? html`<p class="alert alert-danger">${plural(c.errors.imdf, 'error stops', 'errors stop')} this export. <button type="button" class="ghost sm" data-do="tab" data-id="checks">Show checks</button></p>` : ''}
      <div class="row"><button type="button" class="primary" data-do="imdf-zip" data-k="imdf-zip" ${raw(!any || !c || c.errors.imdf ? 'disabled' : '')}>${icon('download')}IMDF archive (.zip)</button><button type="button" data-do="imdf-json" data-k="imdf-json" ${raw(!any || !c || c.errors.imdf ? 'disabled' : '')}>One JSON file</button></div></section>
    <section><h3>Export Kova cells</h3>
      ${!any && !doc.removed.length ? html`<p class="muted small">Nothing to export yet.</p>` : !x ? html`<p class="loading">Working out the cells…</p>` : html`
        <p class="muted small">${x.added || x.changed || x.removed ? `${plural(x.added, 'feature', 'features')} added, ${fmtNum(x.changed)} changed, ${fmtNum(x.removed)} removed since the published map. ` : 'No difference from the published map. '}A cell file replaces the published one, so everything else in it is kept.</p>
        ${x.missing.length ? html`<p class="alert alert-warn">This plan reaches ${plural(x.missing.length, 'cell', 'cells')} whose published copy is not loaded. Load ${x.missing.length === 1 ? 'it' : 'them'} first, so nothing in ${x.missing.length === 1 ? 'it' : 'them'} is lost. <button type="button" class="sm" data-do="load-missing" data-k="load-missing" ${raw(S.busy ? 'disabled' : '')}>Load ${plural(x.missing.length, 'cell', 'cells')}</button></p>` : ''}
        ${c?.errors.cells ? html`<p class="alert alert-danger">${plural(c.errors.cells, 'error stops', 'errors stop')} this export. <button type="button" class="ghost sm" data-do="tab" data-id="checks">Show checks</button></p>` : ''}
        <div class="row"><button type="button" class="primary" data-do="cells-zip" data-k="cells-zip" ${raw(!files.length || x.missing.length || !c || c.errors.cells ? 'disabled' : '')}>${icon('download')}${files.length ? plural(files.length, 'changed cell', 'changed cells') + ' (.zip)' : 'Changed cells (.zip)'}</button></div>
        ${files.length ? html`<ul class="cell-files">${files.map(f => html`<li><button type="button" class="ghost sm mono" data-do="cell-file" data-id="${f.key}" data-k="cell-${f.key}" ${raw(x.missing.length || !c || c.errors.cells ? 'disabled' : '')}>${f.name}</button><span class="small muted">${f.isNew ? 'New, ' : ''}<span class="mono">${f.elements}</span> ${f.elements === 1 ? 'element' : 'elements'}</span></li>`)}</ul>` : ''}`}
      <p class="footnote">Files only. Studio never publishes: these go through the indoor map pipeline like any other cell.</p></section>
    <section><h3>Project</h3><p class="muted small">The whole draft, with floors, sources and undrawn details. Use it to move work to another browser.</p>
      <div class="row"><button type="button" data-do="project" data-k="project" ${raw(any || doc.floors.length ? '' : 'disabled')}>${icon('download')}Studio project (.json)</button><button type="button" class="danger" data-do="reset" data-k="reset" ${raw(any || doc.floors.length ? '' : 'disabled')}>Start over</button></div></section>`;
}

// ---- Setup: the venue and where drawings come from ------------------------------------------------------------------------
const ADDRESS = { address: 'Address, or the venue name', locality: 'City', province: 'State (ISO 3166-2)', country: 'Country', postal_code: 'Postal code' };
export function setupPanel(S) {
  const { doc } = S, v = doc.venue, used = new Map(); for (const f of [...doc.features, ...doc.extra]) used.set(f.src, (used.get(f.src) || 0) + 1);
  return html`<h2>Setup</h2>
    <section><h3>Venue</h3><label>IMDF category<select data-set="venue.category" data-k="venue.category">${v.category ? '' : html`<option value="" selected disabled>Choose one</option>`}${Object.entries(VENUE_CATEGORIES).map(([k, l]) => opt(k, l, v.category))}</select></label>
      <div class="address">${ADDRESS_FIELDS.map(k => field(ADDRESS[k], 'address.' + k, v.address[k]))}</div>
      <p class="footnote">Used only in the IMDF file. The venue's name and location come from <a href="${href('/venues/' + encodeURIComponent(v.short))}">its Tower record</a>.</p></section>
    <section><h3>Sources</h3><p class="muted small">Every feature says where it came from and under what license. Never trace Apple, Google or any other commercial map. Sources and their notes are written into the exported files, so keep private details out.</p>
      <label>New drawings come from<select data-set="default-src" data-k="default-src">${Object.entries(doc.sources).map(([k, s]) => opt(k, s.name || 'Unnamed source', doc.src))}</select></label>
      ${Object.entries(doc.sources).map(([k, s]) => html`<details class="collapse source" data-open="src-${k}" ${raw(S.open['src-' + k] ? 'open' : '')}><summary data-k="src-${k}"><span>${s.name || 'Unnamed source'}</span> <span class="small muted">${used.get(k) ? plural(used.get(k), 'feature', 'features') : 'not used'}</span></summary>${k === 'osm' ? html`<p class="footnote">${LICENSES[s.license]}. ${s.attribution}. Published map data carries this unless it says otherwise, so it cannot be changed. Add a source for anything else.</p>` : html`<div class="stack">
        ${field('Name', `source.${k}.name`, s.name)}
        <label>License<select data-set="source.${k}.license" data-k="source.${k}.license">${Object.hasOwn(LICENSES, s.license) ? '' : html`<option value="" selected disabled>${s.license ? s.license + ' (not accepted)' : 'Choose one'}</option>`}${Object.entries(LICENSES).map(([id, l]) => opt(id, l, s.license))}</select></label>
        ${field('Attribution', `source.${k}.attribution`, s.attribution)}${field('Link', `source.${k}.url`, s.url)}
        <div class="pair"><label>Collected on<input type="date" data-set="source.${k}.collected" data-k="source.${k}.collected" value="${s.collected}"></label>${field('Note', `source.${k}.note`, s.note)}</div>
        ${s.origin ? html`<p class="footnote">${s.origin}.</p>` : ''}
        ${used.get(k) || Object.keys(doc.sources).length < 2 ? '' : html`<div class="row"><button type="button" class="sm danger" data-do="source-remove" data-id="${k}">Remove source</button></div>`}</div>`}</details>`)}
      <button type="button" class="sm" data-do="source-add" data-k="source-add">${icon('plus')}Add source</button></section>`;
}

// ---- The venue picker -------------------------------------------------------------------------------------------------------
export const pickerRows = (rows, drafts) => table(['Venue', 'Name', 'Kind', 'Draft'], rows.map(r => [
  html`<a class="row-link" href="${href('/studio/' + encodeURIComponent(r.short_name))}">${r.short_name}</a>`, r.name, r.kind,
  drafts[r.short_name] ? html`<span class="badge tone-new">${plural(drafts[r.short_name].n, 'feature', 'features')}</span>` : html`<span class="muted">None</span>`,
]), { clickable: true, rowId: i => rows[i].short_name, emptyText: 'No venue matches.' });
