// Kova cell JSON (indoor_<row>_<column>.json): what the iOS and web apps draw. Import keeps each published file's text;
// export returns untouched files byte for byte and applies edits to each file's own copy of an element, because
// neighbouring cells repeat elements and their copies differ in tags. Element ids stay strings here: the pipeline's
// 63-bit ids do not fit a JavaScript number.
'use strict';
import { finite, same, polygonsOf, inRing, bboxOf, centroid, cellOf, cellKey, cellsTouching, round7, signedArea, wind } from './geo.js';
import { CATEGORIES, CONNECTORS, OUTLINES, SHOPS, SOURCE_PRESETS, makeFeature, makeFloor, orderFloors, stableUuid, parseLevels, levelText, signOf, cellId, floorsOf } from './model.js';

export const GENERATOR = 'Kova Tower Floor Plan Studio';
export const cellFile = key => `indoor_${key}.json`;
export const cellKeyOf = name => /(?:^|\/)indoor_(-?\d+_-?\d+)\.json$/.exec(name)?.[1] || null;

/** A cell file's JSON with every element id as a string. Throws on anything that is not a complete cell. */
export function parseCell(text) {
  // Inside a JSON string these quotes would be escaped, so this only ever matches a real id key.
  const data = JSON.parse(text.replace(/"id"\s*:\s*(-?\d+)(?=\s*[,}])/g, '"id":"$1"'));
  if (!data || typeof data !== 'object' || !Array.isArray(data.elements)) throw new Error('Not a Kova cell file: it has no elements list.');
  if (data.remark) throw new Error('This cell is a partial map download (it carries a remark), so it cannot be a starting layer.');
  return data;
}
// Only an element's own id becomes a number again: a tag called "id" stays a string.
const cellText = data => JSON.stringify({ ...data, elements: data.elements.map(el => ({ ...el, id: '\u0001' + el.id })) }).replace(/"id":"\\u0001(-?\d+)"/g, '"id":$1');

// ---- Reading elements ----------------------------------------------------------------------------------------------
const pos = p => [p.lon, p.lat];
const goodPoints = g => Array.isArray(g) && g.length > 1 && g.every(p => p && finite([p.lon, p.lat]));
function stitch(segments) {
  const left = segments.filter(s => s.length > 1).map(s => s), rings = [];
  while (left.length) {
    let ring = left.shift(), grew = true;
    while (!same(ring[0], ring.at(-1)) && grew) {
      grew = false;
      for (let i = 0; i < left.length; i++) {
        const s = left[i];
        if (same(ring.at(-1), s[0])) ring = [...ring, ...s.slice(1)]; else if (same(ring.at(-1), s.at(-1))) ring = [...ring, ...[...s].reverse().slice(1)]; else continue;
        left.splice(i, 1); grew = true; break;
      }
    }
    if (!same(ring[0], ring.at(-1)) || ring.length < 4) return null;
    rings.push(ring);
  }
  return rings;
}
export function geometryOf(el) {
  if (el.type === 'node') return finite([el.lon, el.lat]) ? { type: 'Point', coordinates: [el.lon, el.lat] } : null;
  if (el.type === 'way') {
    if (!goodPoints(el.geometry)) return null;
    const run = el.geometry.map(pos);
    return run.length > 3 && same(run[0], run.at(-1)) ? { type: 'Polygon', coordinates: [run] } : { type: 'LineString', coordinates: run };
  }
  if (el.type !== 'relation' || !Array.isArray(el.members)) return null;
  const ways = want => el.members.filter(m => (m?.role === 'inner') === want && m?.geometry);
  if (![...ways(false), ...ways(true)].every(m => goodPoints(m.geometry))) return null;
  const outers = stitch(ways(false).map(m => m.geometry.map(pos))), inners = stitch(ways(true).map(m => m.geometry.map(pos)));
  if (!outers?.length || !inners) return null;
  const polys = outers.map(r => [r]);
  for (const h of inners) { const home = polys.filter(p => inRing(h[0], p[0]) || h.some(v => inRing(v, p[0]))).sort((a, b) => Math.abs(signedArea(a[0])) - Math.abs(signedArea(b[0])))[0]; if (!home) return null; home.push(h); }
  return polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys };
}

const isPrivate = t => ['private', 'no', 'permit'].includes(t.access);
const FOOD = { restaurant: 1, cafe: 1, fast_food: 1, bar: 1, information: 1, atm: 1, bank: 1, pharmacy: 1, lounge: 1, taxi: 1, car_rental: 1, parking: 1 };
/** What an element is, as { type, cat, sub }, or null when the apps draw nothing for it. Mirrors IndoorMapParsing (iOS). */
export function classify(t, shape) {
  const area = shape === 'Polygon' || shape === 'MultiPolygon', at = (cat, sub = '') => (area || shape === 'Point' ? { type: area ? 'unit' : 'place', cat, sub } : { type: 'line', cat: 'path', sub: '' });
  if (area && !t.indoor) {
    if (t.aeroway === 'terminal') return { type: 'outline', cat: 'terminal', sub: '' };
    if (t.shop === 'mall') return { type: 'outline', cat: 'mall', sub: '' };
    if (t.building === 'stadium' || (t.building && (t.leisure === 'stadium' || ['conference_centre', 'exhibition_centre'].includes(t.amenity)))) return { type: 'outline', cat: 'hall', sub: '' };
    if (['train_station', 'transportation'].includes(t.building)) return { type: 'outline', cat: 'station', sub: '' };
  }
  if (t.aeroway === 'gate') return shape === 'LineString' ? null : at('gate');
  for (const v of [t.aeroway, t.amenity, t.room]) {
    if (['security_check', 'security_checkpoint'].includes(v)) return at('checkpoint');
    if (['baggage_claim', 'baggage_reclaim'].includes(v)) return at('baggage');
  }
  if (t.highway === 'steps' && shape !== 'MultiPolygon') return { type: 'connector', cat: t.conveying && t.conveying !== 'no' ? 'escalator' : 'stairs', sub: '' };
  if (t.highway === 'elevator' && shape !== 'MultiPolygon') return { type: 'connector', cat: 'elevator', sub: '' };
  if (t.shop && t.shop !== 'mall') return at('shop', t.shop);
  if (t.aeroway === 'passenger_pickup') return at('pickup');
  if (t.amenity === 'toilets') return at(t.female === 'yes' && t.male !== 'yes' ? 'restroom_female' : t.male === 'yes' && t.female !== 'yes' ? 'restroom_male' : 'restroom');
  if (t.amenity === 'bus_station') return at('bus');
  if (t.amenity === 'check_in') return at('checkin');
  if (t.amenity) return Object.hasOwn(FOOD, t.amenity) && (t.amenity !== 'atm' || shape === 'Point') ? at(t.amenity) : at('amenity', t.amenity);
  if (t.railway === 'station' || t.public_transport === 'station') return at(t.station === 'bus' ? 'bus' : 'rail');
  if (t.room === 'check-in_counter') return at('checkin');
  if (area) {
    if (t.highway && t.indoor === 'yes') return at('corridor');
    if (t.indoor === 'room' || t.indoor === 'yes') return at('room');
    if (t.indoor === 'corridor') return at('corridor');
    if (t.indoor === 'area') return at(isPrivate(t) ? 'restricted' : 'area');
  }
  if (shape === 'LineString' && (t.indoor || t.highway || t.aeroway === 'jet_bridge')) return { type: 'line', cat: t.indoor === 'wall' ? 'wall' : 'path', sub: '' };
  return null;
}

const SOURCE_TAGS = { name: 'source', license: 'source:license', attribution: 'source:attribution', url: 'source:url', collected: 'source:date' };
const stringTags = t => t && typeof t === 'object' && !Array.isArray(t) && Object.values(t).every(v => typeof v === 'string');
/** An element read into Studio's terms, or null when it is kept in its file but not editable. */
function readElement(el) {
  if (!el || !stringTags(el.tags) || !/^-?\d+$/.test(el.id)) return null;
  const t = el.tags, geom = geometryOf(el), kind = geom && classify(t, geom.type);
  if (!kind) return null;
  const levels = kind.type === 'outline' ? [] : [...new Set([...parseLevels(t.level), ...parseLevels(t.repeat_on)])].sort((a, b) => a - b);
  return { ...kind, name: t.name || '', ref: t.ref || '', levels, geom, tags: t };
}
const sourceOf = t => (t['source:license'] ? Object.fromEntries(Object.entries(SOURCE_TAGS).map(([k, tag]) => [k, t[tag] || ''])) : null);
const elKey = el => el.type + '/' + el.id;

// Every element in the starting cells: its canonical copy (from the cell that holds its middle) and the cells it is in.
const parsedBase = new WeakMap();
export function readBase(base) {
  if (parsedBase.has(base)) return parsedBase.get(base);
  const cells = new Map(), elements = new Map();
  for (const [key, text] of Object.entries(base)) {
    const data = text === null ? null : parseCell(text);
    cells.set(key, data);
    for (const el of data?.elements || []) {
      const k = elKey(el), hit = elements.get(k);
      if (hit) { hit.cells.push(key); if (key === hit.home && !hit.settled) { hit.el = el; hit.read = readElement(el); hit.settled = true; } continue; }
      const read = readElement(el), home = read ? cellKey(...cellOf(centroid(read.geom))) : key;
      elements.set(k, { el, read, home, settled: home === key, cells: [key] });
    }
  }
  const out = { cells, elements };
  parsedBase.set(base, out);
  return out;
}

/** The floors a set of level numbers needs, added to the floors a document has. */
function withLevels(floors, levels, signs = new Map()) {
  const have = new Set(floors.map(f => f.level)), add = [...new Set(levels)].filter(l => !have.has(l));
  if (!add.length) return floors;
  let prev = null; // whole floors keep their number as ordinal; a mezzanine takes the next one up
  return orderFloors([...floors, ...add.sort((a, b) => a - b).map(l => { const ordinal = Math.floor(l) === prev ? prev + 1 : Math.floor(l); prev = ordinal; return makeFloor(l, { id: stableUuid('floor', levelText(l)), ordinal, short: signs.get(l) || signOf(l) }); })]);
}
function addRead(doc, entries) {
  const signs = new Map();
  for (const { read } of entries) { const refs = (read.tags['level:ref'] || '').split(';').map(s => s.trim()); if (refs.length === read.levels.length) read.levels.forEach((l, i) => { if (refs[i] && !signs.has(l)) signs.set(l, refs[i]); }); }
  const floors = withLevels(doc.floors, entries.flatMap(e => e.read.levels), signs);
  const idOf = new Map(floors.map(f => [f.level, f.id])), sources = { ...doc.sources };
  const sourceKey = read => {
    const s = sourceOf(read.tags); if (!s) return 'osm';
    for (const [k, have] of Object.entries(sources)) if (Object.keys(s).every(n => (have[n] || '') === s[n])) return k;
    const k = 'cell-' + stableUuid(...Object.values(s)).slice(0, 8); sources[k] = { ...s, note: 'Read from a cell file' }; return k;
  };
  const used = new Set(doc.features.map(f => f.id));
  const features = entries.map(({ el, read }) => { let id = stableUuid('element', elKey(el)); while (used.has(id)) id = stableUuid(id); used.add(id);
    return makeFeature(read.type, read.cat, read.geom, { id, sub: read.sub, name: read.name, ref: read.ref, floors: read.levels.map(l => idOf.get(l)), src: sourceKey(read), osm: { type: el.type, id: el.id } }); });
  return { ...doc, floors, sources, features: [...doc.features, ...features] };
}
/** Adds published cells ({ "row_col": text, or null where none is published }) under the features already drawn. */
export function importCells(doc, cells) {
  for (const [k, text] of Object.entries(cells)) if (Object.hasOwn(doc.base, k) && doc.base[k] !== text) throw new Error(`This draft already started from a different copy of cell ${k}. Start a new draft to use this file.`);
  const base = { ...doc.base, ...cells }, { elements } = readBase(base);
  const have = new Set([...doc.features.filter(f => f.osm).map(f => elKey(f.osm)), ...doc.removed.map(elKey)]);
  const fresh = [...elements.values()].filter(e => e.read && !have.has(elKey(e.el)));
  return { doc: addRead({ ...doc, base }, fresh), added: fresh.length, kept: [...elements.values()].filter(e => !e.read).length };
}
/** Adds a cell-format file that is not one published cell (imdf_to_indoor.py --single, or a renamed file). */
export function importElements(doc, text) {
  const have = new Set(doc.features.filter(f => f.osm).map(f => elKey(f.osm))), entries = [];
  let skipped = 0;
  for (const el of parseCell(text).elements) { const read = readElement(el); if (!read) { skipped++; continue; } if (have.has(elKey(el))) continue; have.add(elKey(el)); entries.push({ el, read }); }
  return { doc: addRead(doc, entries), added: entries.length, kept: skipped };
}

// ---- Writing elements ------------------------------------------------------------------------------------------------
const shapeTags = f => {
  if (f.type === 'outline') return OUTLINES[f.cat].tags;
  if (f.type === 'line') return f.cat === 'wall' ? { indoor: 'wall' } : { indoor: 'yes', highway: 'footway' };
  const k = f.type === 'connector' ? CONNECTORS[f.cat] : CATEGORIES[f.cat], sub = k.sub ? { [k.sub]: f.sub || (k.sub === 'shop' ? 'yes' : 'service') } : {};
  return { ...k.tags, ...sub, ...(f.geom.type === 'Point' ? k.point : f.geom.type === 'LineString' ? null : k.area) };
};
/** The tags Studio is responsible for on a feature. `floors` are { level, short }; `source` null for plain OpenStreetMap data. */
function tagsFor(f, floors, source) {
  const t = { ...shapeTags(f) };
  if (f.name) t.name = f.name;
  if (f.ref) t.ref = f.ref;
  if (f.cat === 'elevator' && f.geom.type === 'Point' && !f.name) t.name = 'Elevator';
  if (f.type !== 'outline' && floors.length) {
    t.level = floors.map(x => levelText(x.level)).join(';');
    if (floors.some(x => x.short && x.short !== signOf(x.level))) t['level:ref'] = floors.map(x => x.short || signOf(x.level)).join(';');
  }
  if (source) for (const [k, tag] of Object.entries(SOURCE_TAGS)) if (source[k]) t[tag] = source[k];
  return t;
}
const wanted = (doc, f) => tagsFor(f, floorsOf(doc, f), f.osm && f.src === 'osm' ? null : doc.sources[f.src] || {});
function published(read) {
  const t = tagsFor(read, read.levels.map(level => ({ level, short: '' })), sourceOf(read.tags));
  if (read.tags['level:ref']) t['level:ref'] = read.tags['level:ref'];
  if (read.cat === 'elevator' && !read.name) delete t.name;
  return t;
}
const LEVEL_TAGS = ['level', 'level:ref', 'repeat_on', 'level:inferred', 'level:ways', 'level:jet_bridge'];
const KIND_TAGS = ['aeroway', 'amenity', 'shop', 'room', 'indoor', 'highway', 'conveying', 'female', 'male', 'craft', 'cuisine', 'railway', 'public_transport', 'station', 'parking', 'description', 'access'];
/** What to change on an element's tags: { drop: [...], set: {...} }, or null. */
function tagPatch(doc, f, read) {
  const want = wanted(doc, f), was = published(read), set = {}, drop = new Set();
  if (f.cat === 'elevator' && !f.name && !f.ref && want.name && !read.name) { delete want.name; }
  if (f.type !== read.type || f.cat !== read.cat || f.sub !== read.sub) { // a different kind of thing: nothing of the old kind stays
    for (const k of KIND_TAGS) if (!(k in want)) drop.add(k);
    Object.assign(set, shapeTags(f));
  }
  for (const k of Object.keys(was)) if (!(k in want)) drop.add(k);
  for (const [k, v] of Object.entries(want)) if (was[k] !== v) set[k] = v;
  if ('level' in set || drop.has('level')) for (const k of LEVEL_TAGS) if (!(k in want)) drop.add(k);
  if ('name' in set || drop.has('name')) for (const k of ['name:source', 'ref:overture', 'overture:added']) drop.add(k);
  return Object.keys(set).length || [...drop].some(k => k in read.tags) ? { set, drop } : null;
}
const patchTags = (tags, p) => { const out = {}; for (const [k, v] of Object.entries(tags)) if (!p.drop.has(k)) out[k] = v; return Object.assign(out, p.set); };
/** The same shape, whichever way round its rings run (IMDF wants them one way, map data comes either way). */
export const sameGeometry = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b) || (a.type === b.type && JSON.stringify(wind(a)) === JSON.stringify(wind(b)));
const ll = p => ({ lat: round7(p[1]), lon: round7(p[0]) });
function shaped(el, geom) {
  const { geometry, members, lat, lon, nodes, bounds, center, ...rest } = el;
  if (geom.type === 'Point') return { ...rest, type: 'node', ...ll(geom.coordinates) };
  if (geom.type === 'LineString') return { ...rest, type: 'way', geometry: geom.coordinates.map(ll) };
  const polys = polygonsOf(geom);
  if (el.type !== 'relation' && polys.length === 1 && polys[0].length === 1) return { ...rest, type: 'way', geometry: polys[0][0].map(ll) };
  return { ...rest, type: 'relation', members: polys.flatMap(rings => rings.map((r, i) => ({ type: 'way', role: i ? 'inner' : 'outer', geometry: r.map(ll) }))) };
}
function newElement(doc, f, taken) {
  let id = f.osm ? f.osm.id : String(cellId(f.id));
  while (!f.osm && taken.has(id)) id = String(+id - 1);
  taken.add(id);
  const el = shaped({ type: f.osm?.type || 'node', id, tags: wanted(doc, f) }, f.geom);
  if (el.type === 'relation') el.tags = { ...el.tags, type: 'multipolygon' };
  return el;
}

/** What differs from the published cells: { added, changed, removed } as features and element keys. */
export function changesOf(doc) {
  const { elements } = readBase(doc.base), added = [], changed = [];
  for (const f of doc.features) {
    const hit = f.osm && elements.get(elKey(f.osm));
    if (!hit?.read) { added.push(f); continue; }
    const patch = tagPatch(doc, f, hit.read), moved = !sameGeometry(f.geom, hit.read.geom);
    if (patch || moved) changed.push({ f, hit, patch, moved });
  }
  return { added, changed, removed: doc.removed.map(o => elements.get(elKey(o))).filter(Boolean) };
}
/** The cell files this draft makes. `missing` names cells an edit reaches whose published copy was never read: a file
 *  written for one would throw away everything else in it, so nothing should be exported until they are loaded. */
export function exportCells(doc) {
  const { cells, elements } = readBase(doc.base), { added, changed, removed } = changesOf(doc);
  const taken = new Set([...elements.keys()].map(k => k.split('/')[1])), missing = new Set(), edits = new Map(), additions = new Map(), touched = new Set();
  const reach = key => { touched.add(key); if (!cells.has(key)) missing.add(key); };
  const addTo = (key, el) => { reach(key); if (!additions.has(key)) additions.set(key, []); additions.get(key).push(el); };
  for (const { el, read, cells: inCells } of removed) { edits.set(elKey(el), () => null); [...inCells, ...(read ? cellsTouching(bboxOf(read.geom)) : [])].forEach(reach); }
  for (const { f, hit, patch, moved } of changed) {
    const apply = el => { const out = patch ? { ...el, tags: patchTags(el.tags, patch) } : el; return moved ? shaped(out, f.geom) : out; };
    const now = new Set(cellsTouching(bboxOf(f.geom)));
    edits.set(elKey(hit.el), (el, key) => (moved && !now.has(key) ? null : apply(el)));
    [...hit.cells, ...cellsTouching(bboxOf(hit.read.geom))].forEach(reach);
    if (moved) for (const key of now) if (!hit.cells.includes(key)) addTo(key, apply(hit.el));
  }
  for (const f of added) { const el = newElement(doc, f, taken); for (const key of cellsTouching(bboxOf(f.geom))) addTo(key, el); }
  const files = [];
  for (const key of new Set([...cells.keys(), ...touched])) {
    const data = cells.get(key) || null, more = additions.get(key) || [];
    if (!data && !more.length) continue;
    const before = data?.elements || [], after = [];
    let dirty = more.length > 0;
    for (const el of before) { const edit = edits.get(elKey(el)), out = edit ? edit(el, key) : el; if (out !== el) dirty = true; if (out) after.push(out); }
    const text = dirty ? cellText({ ...(data || { version: 0.6, generator: GENERATOR }), elements: [...after, ...more] }) + '\n' : doc.base[key];
    files.push({ key, name: cellFile(key), text, changed: dirty, isNew: !data, elements: after.length + more.length });
  }
  files.sort((a, b) => (a.key < b.key ? -1 : 1));
  return { files, missing: [...missing].sort(), added: added.length, changed: changed.length, removed: removed.length };
}

/** What the apps leave out: { ios, web } reasons for a feature, or null when both draw it. */
export function hiddenIn(doc, f) {
  const floors = f.floors.length > 0, g = f.geom.type, ground = CATEGORIES[f.cat]?.ground && f.type !== 'connector', out = {};
  if (f.type === 'connector' && g === 'Point' && f.cat !== 'elevator') out.ios = out.web = 'the apps skip stairs and escalators drawn as a point';
  if (f.type === 'place' && !floors && !ground && !['gate', 'checkpoint', 'baggage'].includes(f.cat)) out.ios = 'it has no floor';
  if (f.type === 'place' && ['rail', 'pickup'].includes(f.cat)) out.web = 'the web map has no pin for it';
  return out.ios || out.web ? out : null;
}
