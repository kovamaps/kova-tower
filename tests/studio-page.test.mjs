// Floor Plan Studio in jsdom: hostile venue and file text stays text, drafts save and come back, tools and floors
// work from the page's own controls. Needs jsdom: npm install, then node tests/studio-page.test.mjs
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

const EVIL = '"><img src=x onerror="window.__xss=1">';
const row = { short_name: EVIL, name: EVIL, kind: 'airport', latitude: 40.773, longitude: -73.873, radius_m: 300, enabled: true };
globalThis.__rows = [row, { ...row, short_name: 'LGA', name: 'LaGuardia Airport' }];
registerHooks({
  resolve(spec, ctx, next) { const r = next(spec, ctx); return r.url.endsWith('/js/api.js') ? { ...r, url: 'data:text/javascript,' + encodeURIComponent('export const venues = async () => globalThis.__rows; export const venueOne = async s => globalThis.__rows.find(r => r.short_name === s) || null;') } : r; },
});
const { window } = new JSDOM('<!doctype html><html><body><main id="main"></main></body></html>', { url: 'https://tower.kovamaps.com/#/studio', pretendToBeVisual: true });
for (const k of ['window', 'document', 'location', 'Node', 'Event', 'localStorage', 'Image', 'AbortController', 'requestAnimationFrame', 'cancelAnimationFrame']) Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
globalThis.matchMedia = window.matchMedia = () => ({ matches: false }); globalThis.devicePixelRatio = 1; globalThis.confirm = () => true; globalThis.prompt = () => null;
let served = {}; globalThis.fetch = async url => { const k = /indoor_(.+)\.json$/.exec(url)[1]; return k in served ? { ok: true, status: 200, text: async () => served[k] } : { ok: false, status: 404 }; };

let passed = 0, failed = 0;
const ok = (c, m) => { if (c) passed++; else { failed++; console.log('FAIL ' + m); } };
const wait = ms => new Promise(r => setTimeout(r, ms));
const { default: studio, studioVenue } = await import('../js/pages/studio.js');
const G = await import('../js/studio/geo.js');
const notices = [], fails = [];
let live = 0;
async function page(fn, params = []) { const el = document.createElement('div'); document.querySelector('main').replaceChildren(el); const me = ++live; await fn({ el, params, query: {}, alive: () => me === live, title() {}, notice: t => notices.push(t), fail: e => fails.push(e) }); await wait(40); return el; }
const audit = (el, m) => ok(!window.__xss && ![...el.querySelectorAll('*')].some(n => (n.tagName === 'IMG' && n.getAttribute('src') === 'x') || [...n.attributes].some(a => /^on/i.test(a.name))), m + ': no live markup from data');
const click = (el, sel) => { const b = el.querySelector(sel); if (!b) throw new Error('no ' + sel); b.click(); };
const set = (el, sel, v) => { const i = el.querySelector(sel); if (!i) throw new Error('no ' + sel); if (i.type === 'checkbox') i.checked = v; else i.value = v; i.dispatchEvent(new window.Event('change', { bubbles: true })); };
const draft = k => JSON.parse(localStorage.getItem('tower-studio:' + k));

let el = await page(studio); audit(el, 'picker');
ok(el.querySelector('a[href="#/studio/LGA"]') && /JFK is not in/.test(el.textContent), 'the picker jumps to the airports that exist and says which do not');
el = await page(studioVenue, [EVIL]); audit(el, 'editor with a hostile venue name');
el = await page(studioVenue, ['nope']); ok(/not found/i.test(el.textContent), 'an unknown venue says so');

// Start empty, add floors, draw without a pointer.
el = await page(studioVenue, ['LGA']); ok(!el.querySelector('[data-start]').hidden, 'a new venue offers a start');
click(el, '[data-start] [data-do=blank]');
const addFloor = async s => { const f = el.querySelector('[data-form=floor]'); f.elements.short.value = s; f.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await wait(20); };
await addFloor('3'); await addFloor('3A'); await addFloor('3');
ok(/already number 3/.test(notices.at(-1)), 'a second floor 3 is refused');
click(el, '[data-do=add-here]'); await wait(20);
set(el, '[data-k=name]', EVIL); await wait(20); audit(el, 'a hostile room name');
set(el, '[data-k=coords]', '40.7,-73.8\n40.7 nonsense'); await wait(20); ok(/one corner per line/.test(notices.at(-1)), 'bad coordinates are refused');
await wait(700); let d = draft('LGA'); ok(d.features.length === 1 && d.features[0].name === EVIL && d.floors.map(f => f.level).join() === '3,3.5' && d.features[0].floors[0] === d.floors[1].id, 'the draft saves itself, room on 3A');
ok(d.features[0].geom.coordinates[0].length === 5, 'the refused coordinates changed nothing');
click(el, '[data-do=undo]'); click(el, '[data-do=undo]'); await wait(700); ok(draft('LGA').features.length === 0, 'undo takes the room away again');
click(el, '[data-do=redo]'); await wait(700); ok(draft('LGA').features.length === 1, 'redo brings it back');
for (const t of ['details', 'checks', 'files', 'setup']) { click(el, `[role=tab][data-id=${t}]`); await wait(20); audit(el, 'the ' + t + ' tab'); ok(el.querySelector('[data-panel=side]').textContent.length > 40, t + ' has content'); }
set(el, '[data-k="floor.level"]', '3'); await wait(20); ok(/already number 3/.test(notices.at(-1)), 'a floor cannot take another floor\'s number');

// Published cells: loaded with their text kept, exported unchanged, and never overwritten unseen.
const key = G.cellKey(...G.cellOf([-73.873, 40.773]));
served = { [key]: JSON.stringify({ version: 0.6, elements: [{ type: 'node', id: 1, lat: 40.773, lon: -73.873, tags: { amenity: 'atm', name: EVIL, level: '3' } }] }) };
click(el, '[role=tab][data-id=files]'); await wait(300); click(el, '[data-panel=side] [data-do=load]'); await wait(400);
ok(/1 published cell: 1 feature added/.test(notices.at(-1)), 'loading says what it found (' + notices.at(-1) + ')'); audit(el, 'hostile cell text');
await wait(700); ok(draft('LGA').base[key] === served[key], 'the published text is kept word for word');

// The page redrawn (Tower's refresh button): the session, undo and all, is still there.
el = await page(studioVenue, ['LGA']); ok(!el.querySelector('[data-do=undo]').disabled && el.querySelectorAll('[data-do=pick]').length > 0, 'a refresh keeps undo and the drawing');
// Another tab saved the same draft: this one stops saving until told.
window.dispatchEvent(Object.assign(new window.Event('storage'), { key: 'tower-studio:LGA', newValue: '{}' })); await wait(20);
ok(/changed in another tab/.test(el.textContent), 'a change in another tab is noticed');
const before = localStorage.getItem('tower-studio:LGA'); click(el, '[data-do=add-here]'); await wait(700); ok(localStorage.getItem('tower-studio:LGA') === before, 'and nothing is written over it');
click(el, '[data-do=stale-keep]'); await wait(50); ok(localStorage.getItem('tower-studio:LGA') !== before, 'until this copy is chosen');
// The same, while this tab was on another page and heard nothing: it notices on return, and before it writes.
await page(studio); { const other = draft('LGA'); other.floors[0].short = 'Other'; localStorage.setItem('tower-studio:LGA', JSON.stringify(other)); }
el = await page(studioVenue, ['LGA']); ok(/changed in another tab/.test(el.textContent), 'a change made while away is noticed on return');
await addFloor('7'); await wait(700); ok(draft('LGA').floors[0].short === 'Other', 'and is not written over'); click(el, '[data-do=stale-keep]'); await wait(50); ok(draft('LGA').floors.some(f => f.short === '7'), 'until told to');
{ const other = draft('LGA'); other.floors[0].short = 'Quiet'; localStorage.setItem('tower-studio:LGA', JSON.stringify(other)); } await addFloor('8'); await wait(700); ok(draft('LGA').floors[0].short === 'Quiet' && /changed in another tab/.test(el.textContent), 'a change nobody announced stops the next save too');
click(el, '[data-do=stale-keep]'); await wait(50);
// A long list is reachable without a pointer.
{ const d = draft('LGA'), f = d.features[0], many = { ...d, features: Array.from({ length: 301 }, (_, i) => ({ ...f, id: crypto.randomUUID(), osm: null, name: 'Room ' + i, type: 'unit', cat: 'room', floors: [d.floors[0].id], geom: { type: 'Polygon', coordinates: [[[-73.873, 40.773], [-73.872, 40.773], [-73.872, 40.774], [-73.873, 40.773]]] } })) };
  localStorage.setItem('tower-studio:LGA', JSON.stringify(many)); window.dispatchEvent(Object.assign(new window.Event('storage'), { key: 'tower-studio:LGA', newValue: 'x' })); await wait(20); click(el, '[data-do=stale-take]'); await wait(60); el = document.querySelector('main > div');
  click(el, `[data-do=floor][data-id="${d.floors[0].id}"]`); await wait(30); const n = () => el.querySelectorAll('.feature-list button').length; const was = n(); click(el, '[data-do=list-more]'); await wait(30);
  ok(was === 300 && n() === 301 && document.activeElement === el.querySelectorAll('.feature-list button')[300], 'the list shows the rest and moves focus to it');
  // A service type that is a kind of its own becomes that kind; one the map cannot hold is refused.
  click(el, '.feature-list button'); await wait(30); const picked = el.querySelector('.feature-list [aria-pressed=true]').dataset.id, now = () => draft('LGA').features.find(f => f.id === picked); set(el, '[data-set=kind]', 'cat:amenity'); await wait(30); set(el, '[data-set=sub]', 'bench'); await wait(700); const bench = now(); set(el, '[data-set=sub]', 'cafe'); await wait(700); const cafe = now(); set(el, '[data-set=kind]', 'cat:shop'); await wait(30); set(el, '[data-set=sub]', 'mall'); await wait(700);
  ok(bench.cat === 'amenity' && bench.sub === 'bench' && cafe.cat === 'cafe' && !cafe.sub && now().cat === 'shop' && now().sub === 'yes' && /cannot be used/.test(notices.at(-1)), 'service and shop types settle on a kind: ' + JSON.stringify([bench.cat, bench.sub, cafe.cat, now().cat, now().sub, notices.at(-1)])); }
// Settings alone are worth keeping, and nothing longer than a field holds gets in.
globalThis.__rows.push({ ...row, short_name: 'EWR', name: 'Newark' }); { const was = el; el = await page(studioVenue, ['EWR']); click(el, '[role=tab][data-id=setup]'); await wait(30); set(el, '[data-k="address.address"]', '3 Brewster Rd'); await wait(700); ok(draft('EWR')?.venue.address.address === '3 Brewster Rd', 'an address alone is saved');
  set(el, '[data-k="source.survey.attribution"]', 'x'.repeat(301)); await wait(30); ok(/too long/.test(notices.at(-1)), 'a source longer than a cell tag is refused'); click(el, '[data-do=undo]'); await wait(700); ok(!draft('EWR'), 'and undoing everything leaves no draft'); void was; el = await page(studioVenue, ['LGA']); }
// A commercial map named in one cell's copy is cleared by vouching for the source shown.
{ const M = await import('../js/studio/model.js'), C = await import('../js/studio/cells.js'), p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), text = more => JSON.stringify({ osm_base: 'x', elements: [{ type: 'node', id: 1, lat: p[1], lon: p[0], tags: { amenity: 'atm', level: '1', ...more } }] });
  const d = C.importCells(M.newDoc({ ...row, short_name: 'EWR', name: 'Newark' }), Object.fromEntries(G.cellsTouching([...p, ...p]).map(k => [k, text(k === home ? {} : { source: 'Google Maps' })]))).doc; localStorage.setItem('tower-studio:EWR', JSON.stringify(d));
  el = await page(studioVenue, ['EWR']); click(el, '[data-do=stale-take]'); await wait(300); click(document, '[role=tab][data-id=checks]'); await wait(50); el = document.querySelector('main > div'); const had = /Google/.test(el.querySelector('[data-panel=side]').textContent); click(el, '[data-do=own-source]'); await wait(700);
  ok(had && draft('EWR').features[0].said === true && !/Google/.test(el.querySelector('[data-panel=side]').textContent), 'the button beside the issue clears it'); localStorage.removeItem('tower-studio:EWR'); el = await page(studioVenue, ['LGA']); }
// A copy of something drawn from a commercial map is held back like the first one, however it was made.
{ const M = await import('../js/studio/model.js'), C = await import('../js/studio/cells.js'), p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), text = more => JSON.stringify({ osm_base: 'x', elements: [{ type: 'node', id: 1, lat: p[1], lon: p[0], tags: { amenity: 'atm', level: '1;2', ...more } }] });
  const d = C.importCells(M.newDoc({ ...row, short_name: 'EWR', name: 'Newark' }), Object.fromEntries(G.cellsTouching([...p, ...p]).map(k => [k, text(k === home ? {} : { 'source:geometry': 'Google Maps' })]))).doc;
  for (const how of ['duplicate', 'copy-to']) {
    localStorage.setItem('tower-studio:EWR', JSON.stringify(d)); el = await page(studioVenue, ['EWR']); const take = el.querySelector('[data-do=stale-take]'); if (take) { take.click(); await wait(60); el = document.querySelector('main > div'); }
    click(el, '.feature-list button'); await wait(30); if (how === 'duplicate') click(el, '[data-do=duplicate]'); else set(el, '[data-set=copy-to]', d.floors[1].id); await wait(700);
    const now = draft('EWR'), made = now.features.find(f => !f.osm); ok(made && C.takenFrom(M.readDoc(now).doc, made), how + ' keeps the source of the shape');
  }
  const short = () => draft('EWR').floors.map(f => f.short).join(); const was = short(); await addFloor('G;Lobby'); await wait(700); ok(short() === was && /semicolon/.test(notices.at(-1)), 'a sign with a semicolon is refused');
  localStorage.removeItem('tower-studio:EWR'); el = await page(studioVenue, ['LGA']); }
// Files read slowly must not undo what was drawn meanwhile.
{ const input = el.querySelector('[data-panel=side] [data-file]') || (click(el, '[role=tab][data-id=files]'), await wait(30), el.querySelector('[data-panel=side] [data-file]'));
  let finish; const text = JSON.stringify({ osm_base: 'x', elements: [{ type: 'node', id: 77, lat: 40.773, lon: -73.873, tags: { amenity: 'atm', name: 'Late', level: '3' } }] });
  Object.defineProperty(input, 'files', { value: [{ name: 'late.json', size: 9, arrayBuffer: () => new Promise(r => { finish = () => r(new TextEncoder().encode(text).buffer); }) }], configurable: true }); Object.defineProperty(input, 'value', { value: '', writable: true, configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true })); await wait(20); await addFloor('9'); finish(); await wait(700);
  ok(draft('LGA').floors.some(f => f.short === '9') && !draft('LGA').features.some(f => f.name === 'Late') && /draft changed while/.test(fails.pop()?.message), 'a slow file does not replace newer edits'); }
// Two different copies of one cell are not a choice to make silently.
{ const input = el.querySelector('[data-panel=side] [data-file]') || (click(el, '[role=tab][data-id=files]'), await wait(30), el.querySelector('[data-panel=side] [data-file]')), buf = name => new TextEncoder().encode(JSON.stringify({ osm_base: 'x', elements: [{ type: 'node', id: 78, lat: 40.773, lon: -73.873, tags: { amenity: 'atm', name, level: '3' } }] })).buffer;
  Object.defineProperty(input, 'files', { value: ['Copy one', 'Copy two'].map(n => ({ name: 'indoor_20386_-36937.json', size: 9, arrayBuffer: async () => buf(n) })), configurable: true }); Object.defineProperty(input, 'value', { value: '', writable: true, configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true })); await wait(700); ok(/two different copies/.test(fails.pop()?.message) && !draft('LGA').features.some(f => /^Copy/.test(f.name)), 'two copies of one cell are refused'); }
// The map on screen and the source of what is traced from it go together: after undo, and in a new session.
{ localStorage.removeItem('tower-studio:EWR'); el = await page(studioVenue, ['EWR']); if (el.querySelector('[data-do=stale-take]')) { click(el, '[data-do=stale-take]'); await wait(60); el = document.querySelector('main > div'); }
  const pair = () => [el.querySelector('[data-set=base]').value, el.querySelector('[data-map] [data-base], [data-map][data-base]').dataset.base, draft('EWR')?.src || 'osm'].join(), is = async (want, m) => { await wait(700); ok(pair() === want, `${m}: ${pair()} is not ${want}`); };
  const again = async () => { localStorage.setItem('tower-studio:EWR', JSON.stringify({ ...draft('EWR'), note: Math.random() })); el = await page(studioVenue, ['EWR']); click(el, '[data-do=stale-take]'); await wait(60); el = document.querySelector('main > div'); };
  if (el.querySelector('[data-start] [data-do=blank]')) click(el, '[data-start] [data-do=blank]'); await addFloor('1'); set(el, '[data-set=base]', 'usgs'); await is('usgs,usgs,usgs', 'choosing USGS');
  await again(); await is('usgs,usgs,usgs', 'a draft opened again'); click(el, '[data-do=add-here]'); await wait(700); ok(draft('EWR').features.at(-1).src === 'usgs', 'and what is drawn says so');
  set(el, '[data-set=base]', 'osm'); await is('osm,osm,osm', 'back to OpenStreetMap'); click(el, '[data-do=undo]'); await is('usgs,usgs,usgs', 'undo'); click(el, '[data-do=redo]'); await is('osm,osm,osm', 'redo');
  set(el, '[data-set=base]', 'usgs'); click(el, '[role=tab][data-id=setup]'); await wait(30); set(el, '[data-set=default-src]', 'survey'); await is('usgs,usgs,survey', 'a source of one\'s own leaves the map alone'); set(el, '[data-set=base]', 'osm'); await is('osm,osm,survey', 'and the map leaves it alone'); await again(); await is('osm,osm,survey', 'also when opened again');
  // Whatever is done to the sources, a map on screen is never credited to the other one.
  const now = () => { const x = draft('EWR'); return [el.querySelector('[data-set=base]').value, x.sources[x.src].name].join(); }, says = async (want, m) => { await wait(700); ok(now() === want, `${m}: ${now()} is not ${want}`); };
  click(el, '.feature-list button'); await wait(30); click(el, '[data-do=remove]'); await wait(30);
  click(el, '[role=tab][data-id=setup]'); await wait(30); set(el, '[data-set=default-src]', 'osm'); await wait(30); click(el, '[data-do=source-remove][data-id=usgs]'); await says('osm,OpenStreetMap', 'USGS source removed'); set(el, '[data-set=base]', 'usgs'); await says('usgs,USGS imagery', 'choosing the map brings its source back');
  click(el, '[data-do=add-here]'); await wait(700); { const x = draft('EWR'); ok(x.sources[x.features.at(-1).src].name === 'USGS imagery', 'and what is drawn on it says so'); }
  click(el, '[data-do=undo]'); await wait(30); click(el, '[role=tab][data-id=setup]'); await wait(30); click(el, '[data-do=source-remove][data-id=survey]'); await says('usgs,USGS imagery', 'another source removed'); click(el, `[data-do=source-remove][data-id=${draft('EWR').src}]`); await says('osm,OpenStreetMap', 'the source of the map on screen removed');
  set(el, '[data-set=base]', 'usgs'); await wait(30); click(el, '[role=tab][data-id=setup]'); await wait(30); set(el, '[data-set=default-src]', 'osm'); await says('osm,OpenStreetMap', 'the other map chosen as the source');
  localStorage.removeItem('tower-studio:EWR'); el = await page(studioVenue, ['LGA']); }
// What is being typed outlives every redraw and is never lost: checks arriving, cells loading, leaving the page.
{ const field = k => el.querySelector(`[data-panel=side] [data-k="${k}"]`), type = (k, v) => { const i = field(k); i.focus(); i.value = v; return i; }, last = () => draft('LGA').features.at(-1);
  el = await page(studioVenue, ['LGA']); if (el.querySelector('[data-do=stale-take]')) { click(el, '[data-do=stale-take]'); await wait(60); el = document.querySelector('main > div'); }
  set(el, '[data-k=tool-kind]', 'cat:atm'); await wait(20); click(el, '[data-do=add-here]'); await wait(400);
  set(el, '[data-k=name]', 'North'); await wait(20); const i = type('ref', 'ATM-2'); await wait(700);
  ok(field('ref') === i && i.value === 'ATM-2' && document.activeElement === i, 'checks finishing leave a half-typed number alone');
  i.dispatchEvent(new window.Event('change', { bubbles: true })); i.blur(); await wait(700); ok(last().ref === 'ATM-2' && last().name === 'North' && field('ref') !== i && field('ref').value === 'ATM-2', 'and it is saved, then the panel catches up');
  set(el, '[data-k=ref]', 'Oops'); click(el, '[data-do=undo]'); await wait(700); ok(field('ref').value === 'ATM-2' && last().ref === 'ATM-2', 'undo pressed straight from a field shows the old value again');
  type('name', 'Typed while loading'); await wait(300); ok(field('name').value === 'Typed while loading' && last().name === 'North', 'text waits in its field');
  window.dispatchEvent(new window.Event('hashchange')); ok(last().name === 'Typed while loading', 'leaving the page keeps what was typed (' + last().name + ')');
  el = await page(studioVenue, ['LGA']); const depth = el.querySelector('[data-do=undo]').disabled; field('name').focus(); field('name').blur(); await wait(30); ok(!depth && last().name === 'Typed while loading', 'looking into a field changes nothing');
  { click(el, '[role=tab][data-id=files]'); await wait(300); const quick = globalThis.fetch, waiting = []; globalThis.fetch = async (...a) => { await new Promise(r => waiting.push(r)); return quick(...a); };
    localStorage.removeItem('tower-studio:EWR'); el = await page(studioVenue, ['EWR']); if (el.querySelector('[data-do=stale-take]')) { click(el, '[data-do=stale-take]'); await wait(60); el = document.querySelector('main > div'); }
    if (el.querySelector('[data-start] [data-do=blank]')) click(el, '[data-start] [data-do=blank]'); await addFloor('1'); click(el, '[data-do=add-here]'); await wait(400); click(el, '[role=tab][data-id=files]'); await wait(30); click(el, '[data-panel=side] [data-do=load]'); await wait(30); click(el, '[role=tab][data-id=details]'); await wait(30);
    type('name', 'Typed while cells came'); globalThis.fetch = quick; for (let k = 0; k < 40; k++) { waiting.splice(0).forEach(r => r()); await wait(10); } await wait(700);
    ok(draft('EWR').features.some(f => f.name === 'Typed while cells came') && Object.keys(draft('EWR').base).length > 0, 'cells arriving keep what was being typed'); localStorage.removeItem('tower-studio:EWR'); el = await page(studioVenue, ['LGA']); click(el, '[role=tab][data-id=details]'); await wait(30); }
  type('coords', 'nonsense').dispatchEvent(new window.Event('change', { bubbles: true })); await wait(30); ok(field('coords').value !== 'nonsense', 'refused text still goes back');
  field('coords').blur(); }
// The preview: another way to draw the same document. Nothing in it changes, and editing goes on.
{ el = await page(studioVenue, ['LGA']); const go = () => click(el, '.studio-bar [data-do=preview]'), smap = () => el.querySelector('[data-map]'), was = JSON.stringify(draft('LGA'));
  ok(smap().dataset.look === 'plan' && !el.querySelector('.look-browse'), 'a venue opens on the drawing'); go(); await wait(60);
  ok(smap().dataset.look === 'preview' && el.querySelector('[data-do=preview]').getAttribute('aria-pressed') === 'true' && el.querySelector('.look-browse').textContent === 'Browse LGA' && !el.querySelector('.smap-tiles img'), 'the preview has its button, its venue and no basemap');
  click(el, '[data-do=look-floors]'); await wait(30); const signs = [...el.querySelectorAll('.look-floors button')].map(b => b.textContent); ok(signs.join() === [...draft('LGA').floors].reverse().map(f => f.short).join() && signs.includes('3A'), 'the floor button lists the floors from the top (' + signs + ')');
  [...el.querySelectorAll('.look-floors button')].find(b => b.textContent === '3A').click(); await wait(60); ok(el.querySelector('[data-do=look-floors]').textContent === '3A' && !el.querySelector('.look-floors') && el.querySelector('.floor-list [aria-pressed=true]').textContent.startsWith('3A') && document.activeElement.dataset.k === 'look-floors', 'and changes the floor');
  await wait(700); ok(JSON.stringify(draft('LGA')) === was, 'looking changes nothing in the draft');
  set(el, '[data-k=tool-kind]', 'cat:gate'); await wait(20); click(el, '[data-do=add-here]'); await wait(30); set(el, '[data-panel=side] [data-k=ref]', EVIL); await wait(60); audit(el, 'a hostile gate in the preview'); set(el, '[data-panel=side] [data-k=ref]', '52'); await wait(60);
  ok([...el.querySelectorAll('.smap-marks .pill')].some(g => g.textContent === '52'), 'a gate drawn in the preview is a pill'); click(el, '[data-do=undo]'); click(el, '[data-do=undo]'); click(el, '[data-do=undo]'); await wait(60); ok(!el.querySelector('.smap-marks .pill'), 'and undo takes it away');
  click(el, '.look-browse'); ok(document.activeElement.matches('[data-filter]'), 'Browse goes to the list'); go(); await wait(60); ok(smap().dataset.look === 'plan' && !el.querySelector('.smap-marks *') && !el.querySelector('.look-side'), 'and back to the drawing'); }
// No room in the browser: the failure is shown, with a way out.
const real = window.Storage.prototype.setItem; window.Storage.prototype.setItem = () => { throw new Error('quota'); }; click(el, '[data-do=add-here]'); await wait(700); window.Storage.prototype.setItem = real;
ok(/no room left/.test(el.textContent) && el.querySelector('[data-alert] [data-do=project]'), 'a failed save says so and offers the project file');
ok(!fails.length, 'no errors (' + fails.map(e => e.stack || e).join(' | ') + ')');

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
