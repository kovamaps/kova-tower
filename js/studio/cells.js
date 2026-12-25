// Kova cell JSON (indoor_<row>_<column>.json): what the iOS and web apps draw. Import keeps each published file's text;
// export returns untouched files byte for byte and applies edits to each file's own copy of an element, because
// neighbouring cells repeat elements and their copies differ in tags. Element ids stay strings here: the pipeline's
// 63-bit ids do not fit a JavaScript number.
'use strict';
import { finite, same, polygonsOf, inRing, bboxOf, centroid, cellOf, cellKey, cellsTouching, round7, signedArea, canon, tooBig, mapGeometry } from './geo.js';
import { CATEGORIES, CONNECTORS, OUTLINES, SHOPS, SOURCE_PRESETS, forbiddenSource, tooMuch, MAX_TEXT, MAX_SIGN, makeFeature, makeFloor, orderFloors, stableUuid, freeKey, parseLevels, levelsAsWritten, levelText, signOf, cellId, floorsOf, readDoc, SOURCE_FIELDS, EDITS } from './model.js';

export const GENERATOR = 'Kova Tower Floor Plan Studio';
export const cellFile = key => `indoor_${key}.json`;
export const cellKeyOf = name => /(?:^|\/)indoor_(-?\d+_-?\d+)\.json$/.exec(name)?.[1] || null;

// Whole numbers too long for JavaScript, wherever they stand (ids, member refs, node lists), travel as marked text.
const NUMBERS = /"[^"\\]*(?:\\.[^"\\]*)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, MARK = '\u0001';
const oddIds = new WeakSet(); // elements whose id is not a whole number: kept word for word, never editable
/** A cell file's JSON, with every element's id as a string. Throws on anything that is not a complete cell. */
export function parseCell(text) {
  if (/\\u0001/.test(text)) throw new Error('This cell file has control characters in it, so it cannot be read safely.');
  const data = JSON.parse(text.replace(NUMBERS, t => (t[0] !== '"' && /^-?\d+$/.test(t) && !Number.isSafeInteger(+t) ? `"\\u0001${t}"` : t)));
  if (!data || typeof data !== 'object' || !Array.isArray(data.elements)) throw new Error('Not a Kova cell file: it has no elements list.');
  if (data.remark) throw new Error('This cell is a partial map download (it carries a remark), so it cannot be a starting layer.');
  for (const el of data.elements) if (el && typeof el === 'object') { if (Number.isInteger(el.id) || (typeof el.id === 'string' && el.id[0] === MARK)) el.id = String(el.id).replace(MARK, ''); else oddIds.add(el); }
  return data;
}
const cellText = data => JSON.stringify({ ...data, elements: data.elements.map(el => (el && typeof el === 'object' && !oddIds.has(el) ? { ...el, id: MARK + el.id } : el)) }).replace(/"\\u0001(-?\d+)"/g, '$1');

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

const SOURCE_TAGS = { name: 'source', license: 'source:license', attribution: 'source:attribution', url: 'source:url', collected: 'source:date', note: 'source:note' };
const stringTags = t => t && typeof t === 'object' && !Array.isArray(t) && Object.values(t).every(v => typeof v === 'string');
/** An element read into Studio's terms, or null when it is kept in its file but not editable. */
function readElement(el) {
  if (!el || !stringTags(el.tags) || oddIds.has(el)) return null;
  const t = el.tags, geom = geometryOf(el), kind = geom && classify(t, geom.type);
  if (!kind || tooBig(geom) || kind.sub.length > MAX_TEXT || ['name', 'ref', ...Object.values(SOURCE_TAGS)].some(k => t[k]?.length > MAX_TEXT)) return null; // longer than any tag may be
  return { ...kind, ...describe(t, kind), geom, tags: t };
}
const describe = (t, kind) => ({ name: t.name || '', ref: t.ref || '', levels: kind.type === 'outline' ? [] : [...new Set([...parseLevels(t.level), ...parseLevels(t.repeat_on)])].sort((a, b) => a - b), dir: kind.cat === 'escalator' ? wayUp(t) : '' });
/** What `level:ref` calls each floor of an element: Map of number to sign, in the order `level` is written ("3;2" with
 *  "L3;L2"), or empty when the two lists do not go together. */
function signsOn(t) {
  const refs = (t['level:ref'] || '').split(';').map(s => s.trim()), own = levelsAsWritten(t.level), all = [...new Set([...own, ...parseLevels(t.repeat_on)])];
  const levels = [own, [...new Set(own)], all.sort((a, b) => a - b)].find(l => l.length === refs.length), out = new Map();
  if (t['level:ref'] && levels) levels.forEach((l, i) => { if (refs[i] && !out.has(l)) out.set(l, refs[i]); });
  return out;
}
// Which way an escalator carries people: OpenStreetMap says how the way slopes and whether the belt runs along it.
const wayUp = t => (!['up', 'down'].includes(t.incline) || !['forward', 'backward'].includes(t.conveying) ? '' : (t.incline === 'up') === (t.conveying === 'forward') ? 'up' : 'down');
// Bing's imagery is what OpenStreetMap mappers may trace from.
const untraced = v => v.split(/[;,]/).filter(x => !/^\s*bing([\s_-]*(maps?|aerial|imagery|satellite))*\s*$/i.test(x)).join(';');
/** Tags that say where one part of an element is from ("source:geometry", "name:source") and name a map nobody may copy: [tag, whose]. */
const partsTaken = t => Object.entries(t).flatMap(([k, v]) => { const who = /(^|[:_])(source|attribution|copyright|credits?|import(ed_from)?)([:_]|$)/i.test(k) && !Object.values(SOURCE_TAGS).includes(k) && forbiddenSource({ name: untraced(v) }); return who ? [[k, who]] : []; });
/** Where an element says it came from, or null when it says nothing beyond what mappers note in OpenStreetMap: a bare
 *  "source" tag there ("survey", "Bing") names what an OSM mapper used, unless it is a map nobody may copy. */
function sourceOf(t) {
  const part = partsTaken(t)[0]; if (!part && !Object.values(SOURCE_TAGS).some(tag => t[tag])) return null;
  if (part) return { ...Object.fromEntries(Object.entries(SOURCE_TAGS).map(([k, tag]) => [k, t[tag] || ''])), name: [part[1], t.source].filter(Boolean).join('; ').slice(0, MAX_TEXT) };
  const s = Object.fromEntries(Object.entries(SOURCE_TAGS).map(([k, tag]) => [k, t[tag] || '']));
  const bare = !Object.values(SOURCE_TAGS).some(tag => tag !== 'source' && t[tag]);
  return bare && !forbiddenSource({ name: untraced(s.name) }) ? null : s;
}
// A floor is known by the number it was published with, `level0`, whatever number it has here; one drawn here has none.
// `razed` holds the published floors this draft took away. They stay away, also from cells loaded later.
const razed = (doc, level) => !!doc.razed?.includes(level);
const standing = (doc, read) => read.levels.filter(l => !razed(doc, l));
/** Whether a feature's floors were changed by hand: not by a floor's new number, nor by a floor taken away. */
const refloored = (doc, f, read) => !!f.placed || String(floorsOf(doc, f).map(x => x.level0 ?? 'drawn ' + x.id).sort()) !== String(standing(doc, read).sort());
const elKey = el => el.type + '/' + (oddIds.has(el) ? '?' + JSON.stringify(el.id) : el.id); // the text "1" is not the number 1

const takenIn = el => { const t = el?.tags; return t && typeof t === 'object' ? forbiddenSource(sourceOf(Object.fromEntries(Object.entries(t).filter(([, v]) => typeof v === 'string')))) : null; };

// Every element in the starting cells: its canonical copy (from the cell that holds its middle, when Studio can read that one) and the cells it is in.
const parsedBase = new WeakMap();
export function readBase(base) {
  if (parsedBase.has(base)) return parsedBase.get(base);
  const cells = new Map(), elements = new Map();
  for (const [key, text] of Object.entries(base).sort((a, b) => (a[0] < b[0] ? -1 : 1))) { // sorted, so the order cells were loaded in never matters
    const data = text === null ? null : parseCell(text);
    cells.set(key, data);
    for (const el of data?.elements || []) {
      const k = elKey(el), hit = elements.get(k);
      const taken = takenIn(el), stuck = taken && !readElement(el) ? taken : null; // named by any copy, not only the one that counts; `stuck` when an edit cannot reach it
      if (hit) { hit.cells.push(key); hit.copies.push(el); hit.taken ||= taken; hit.stuck ||= stuck; } if (hit?.settled) continue;
      const read = hit && hit.read && hit.home !== key ? null : readElement(el); // the first copy Studio can read stands in until the one in its own cell
      if (!read) { if (!hit) elements.set(k, { el, read, home: '', settled: false, taken, stuck, cells: [key], copies: [el] }); continue; }
      const home = hit?.home || cellKey(...cellOf(centroid(read.geom))); read.cell = key;
      if (hit) Object.assign(hit, { el, read, home, settled: home === key }); else elements.set(k, { el, read, home, settled: home === key, taken, stuck, cells: [key], copies: [el] });
    }
  }
  for (const hit of elements.values()) if (hit.read) hit.read.cells = hit.cells;
  const out = { cells, elements };
  parsedBase.set(base, out);
  return out;
}

/** A saved project or draft, with the published cells inside it proven readable. */
export function openProject(raw) {
  const r = readDoc(raw);
  try { readBase(r.doc.base); } catch { throw new Error('The published cells saved in this project are damaged.'); }
  return r;
}

/** The floors a set of level numbers needs, added to the floors a document has. */
function withLevels(floors, levels, signs = new Map()) {
  const have = new Set(floors.map(f => f.level)), add = [...new Set(levels)].filter(l => !have.has(l));
  if (!add.length) return floors;
  const ids = new Set(floors.map(f => f.id)); // a floor renumbered since keeps the ID its old number gave it
  let prev = null; // whole floors keep their number as ordinal; a mezzanine takes the next one up
  return orderFloors([...floors, ...add.sort((a, b) => a - b).map(l => { const ordinal = Math.floor(l) === prev ? prev + 1 : Math.floor(l); prev = ordinal; let id = stableUuid('floor', levelText(l)); while (ids.has(id)) id = stableUuid(id); ids.add(id); return makeFloor(l, { id, ordinal, short: signs.get(l) || signOf(l) }); })]);
}
/** What elements call the floors they are on: the first one to name a floor counts, and other cells' copies only where none does. */
function signsIn(entries) {
  const signs = new Map();
  for (const tags of [...entries.map(e => e.read.tags), ...entries.flatMap(e => (e.copies || []).filter(el => readElement(el)).map(el => el.tags))]) for (const [l, sign] of signsOn(tags)) if (sign.length <= MAX_SIGN && !signs.has(l)) signs.set(l, sign);
  return signs;
}
/** The published floors' signs, read again from every cell there is now. A sign changed here, or a floor drawn here, keeps its own. */
function resign(doc, had, before, after) {
  const was = signsIn([...before.values()].filter(e => e.read)), now = signsIn([...after.values()].filter(e => e.read)), old = new Map(had.map(f => [f.id, f]));
  const floors = doc.floors.map(f => {
    const o = old.get(f.id);
    if (f.given) { // its sign came along with an IMDF file, and is read again once a loaded cell has the floor
      if (![...after.values()].some(e => e.copies.some(el => readElement(el)?.levels.includes(f.level0)))) return f;
      const { given, ...x } = f, sign0 = now.get(f.level0) || signOf(f.level0); return f.own ? x : f.short !== f.sign0 ? { ...x, own: true } : { ...x, sign0, short: sign0 };
    }
    if (f.level0 === undefined || f.own || (o ? o.level0 === undefined || o.sign0 !== (was.get(f.level0) || signOf(f.level0)) : false)) return f;
    const sign0 = now.get(f.level0) || signOf(f.level0); return f.sign0 === sign0 ? f : { ...f, sign0, short: f.short === f.sign0 ? sign0 : f.short };
  });
  return { ...doc, floors };
}
/** `origin` names the file, when it is not the published map. An entry's `told` is false when its file does not say it is
 *  OpenStreetMap data, so what has no source of its own there has none. */
function addRead(doc, entries, origin = null, more = []) {
  const signs = signsIn(entries);
  // `sign0` and `level0` are a floor's sign and number as the files had them. Until that is changed, elements keep their own level:ref, or none.
  // Published cells mean a floor by the number it had there, whatever it was given here; a file means the numbers used here.
  const file = !!entries[0]?.file, on = (floors, l) => (file ? null : floors.find(f => f.level0 === l)) || floors.find(f => f.level === l && (file || f.level0 === undefined)), fresh = [...new Set([...entries.flatMap(e => e.read.levels), ...more])].filter(l => !on(doc.floors, l) && (file || !razed(doc, l)));
  const clash = fresh.find(l => doc.floors.some(f => f.level === l)); if (clash !== undefined) throw new Error(`These cells have a floor ${signs.get(clash) || signOf(clash)}, but this draft gave the number ${levelText(clash)} to another floor. Give that floor another number first. Nothing was added.`);
  // A floor drawn here becomes the published one only when these cells have a floor of its number that is no other floor here.
  const named = new Set(entries.flatMap(e => e.read.levels).concat(more).filter(l => file || !razed(doc, l)));
  const had = new Set(doc.floors.map(f => f.id)); // `own`: drawn here, so its sign was given by hand
  let floors = withLevels(doc.floors, fresh, signs); if (!file) for (const l of named) { const at = on(floors, l); if (at.level0 === undefined) floors = floors.map(f => (f === at ? { ...f, sign0: f.short, level0: l, ...(had.has(f.id) ? { own: true } : {}) } : f)); }
  const idOf = l => (named.has(l) ? on(floors, l).id : null), sources = { ...doc.sources };
  const sourceKey = (read, told) => {
    const said = sourceOf(read.tags), s = said || (told === false && { name: read.tags.source || '', license: '', attribution: '', url: '', collected: '', note: '' }); if (!s) return 'osm';
    for (const [k, have] of Object.entries(sources)) if (Object.keys(s).every(n => (have[n] || '') === s[n]) && (said || have.origin === origin)) return k;
    const k = freeKey(sources, 'cell-', ...Object.values(s), said ? '' : origin); sources[k] = { ...s, origin: origin || 'Read from the published map' }; return k;
  };
  const used = new Set(doc.features.map(f => f.id));
  const features = entries.map(({ el, read, osm, told, file }) => { let id = file ? stableUuid('file', elKey(el)) : elementId(el); while (used.has(id)) id = stableUuid(id); used.add(id);
    return makeFeature(read.type, read.cat, read.geom, { id, sub: read.sub, name: read.name, ref: read.ref, floors: read.levels.map(idOf).filter(Boolean), src: sourceKey(read, told), ...(read.dir ? { dir: read.dir } : {}), osm: osm === false ? null : { type: el.type, id: el.id } }); });
  const out = { ...doc, floors, sources, features: [...doc.features, ...features] }, over = tooMuch(out); if (over) throw new Error(over + ' Nothing was added.');
  return out;
}
const elementId = o => stableUuid('element', elKey(o));
/** Settles which features stand for which published elements. Files bring element ids of their own, and the same number can
 *  mean something else in the published map; editing or deleting by number alone would hit the wrong thing. A feature is
 *  the published element when it already was (`was`), when its Studio ID was made from that element, or when standing for
 *  it would change nothing at all. Otherwise both are kept, side by side. */
export function bindElements(doc, was = () => false) {
  const { elements } = readBase(doc.base), held = new Map();
  const claim = test => { for (const f of doc.features) { const k = f.osm && elKey(f.osm), hit = k && elements.get(k); if (hit?.read && !held.has(k) && test(f, k, hit.read)) held.set(k, f.id); } };
  claim(was); claim((f, k, read) => f.id === elementId(f.osm) && !forbiddenSource(sourceOf(read.tags))); claim((f, k, read) => !differs(doc, f, read));
  // A source nobody chose (`given`) follows what the cells say about the element, whatever it was, also when the feature is
  // a copy or cannot stand for the element. A copy in another cell that names no source says nothing against one that did.
  const sources = { ...doc.sources };
  const features = doc.features.map(x => {
    const loose = x.osm && elements.has(elKey(x.osm)) && held.get(elKey(x.osm)) !== x.id, f = loose ? { ...x, osm: null, edited: undefined, ...(x.given && !x.said ? { from: x.osm } : {}) } : x, o = f.osm || f.from, hit = o && elements.get(elKey(o)), read = hit?.read;
    if (!read || f.said || !f.given) return f;
    const s = sourceOf(read.tags) || (doc.untold.includes(read.cell) ? { name: read.tags.source || '', license: '', attribution: '', url: '', collected: '', note: '' } : null); if (!s) return hit.settled && f.src !== 'osm' ? { ...f, src: 'osm' } : f;
    const key = Object.keys(sources).find(k => sources[k].origin && SOURCE_FIELDS.every(n => (sources[k][n] || '') === s[n])) || freeKey(sources, 'cell-', ...Object.values(s)); sources[key] ||= { ...s, origin: 'Read from the published map' };
    return { ...f, src: key };
  });
  return { ...doc, sources, features, removed: doc.removed.filter(o => !held.has(elKey(o))) };
}
// The pipeline's own files and Overpass answers say they are OpenStreetMap data. Anything else opened from disk has to be told.
const saysOsm = data => !!data.osm_base || /openstreetmap/i.test(data.osm3s?.copyright || '') || /fetch_indoor_venues|build_indoor_plans/.test(data.generator || '');
/** Neighbouring cells hold copies of an element that can differ, and the one in its own cell counts. When that one arrives
 *  after another, features follow it: what the draft changed stays changed, the rest is read again. */
function followCopies(doc, before, elements, told, origin) {
  // What came through IMDF says itself what was changed (`edited`, `placed`): there may have been no cells to compare it with.
  const moved = new Map();
  for (const f of doc.features) { const o = f.osm || f.from, k = o && elKey(o), now = k && elements.get(k), had = k && before.get(k), was = f.osm && f.edited && !had?.read ? now : had; if (was?.read && now?.read && ((f.osm && f.edited) || now.read.cell !== was.read.cell && (told(now) !== told(was) || JSON.stringify(now.el) !== JSON.stringify(was.el)))) moved.set(f.id, { f, was, now }); }
  if (!moved.size) return doc;
  const all = [...moved.values()], scratch = { ...doc, features: [], extra: [] };
  const old = addRead(scratch, all.map(m => ({ el: m.was.el, read: m.was.read, told: told(m.was) })), origin);
  const next = addRead({ ...scratch, floors: doc.floors }, all.map(m => ({ el: m.now.el, read: m.now.read, told: told(m.now) })), origin);
  const oldOf = new Map(all.map((m, i) => [m.f.id, old.features[i]])), newOf = new Map(all.map((m, i) => [m.f.id, next.features[i]]));
  // A source as a file gave it, whichever file that was. One chosen or filled in by a person is theirs, finished or not.
  const read0 = (a, b) => { const x = doc.sources[a], y = old.sources[b]; return a === b || !!(x?.origin && y?.origin) && SOURCE_FIELDS.every(k => (x[k] || '') === (y[k] || '')); };
  const features = doc.features.map(f => {
    if (!moved.has(f.id)) return f;
    const o = oldOf.get(f.id), n = newOf.get(f.id), out = { ...f }; if (!f.osm) return !f.said && read0(f.src, o.src) ? { ...f, src: n.src } : f; // made from its shape: only the source follows
    const kept = { kind: ['type', 'cat', 'sub'].every(k => f[k] === o[k]), name: f.name === o.name, ref: f.ref === o.ref, dir: (f.dir || '') === (o.dir || ''), floors: !refloored(doc, f, moved.get(f.id).was.read), geom: sameGeometry(f.geom, o.geom), src: !f.said && !f.edited && read0(f.src, o.src) };
    if (f.edited) { for (const k of ['kind', 'name', 'ref', 'dir', 'geom']) kept[k] = !f.edited.includes(k); kept.floors = !f.placed; kept.src = !!f.given && !f.said && (moved.get(f.id).now.settled || n.src !== 'osm'); }
    if (kept.kind && (kept.geom || n.geom.type === f.geom.type)) Object.assign(out, { type: n.type, cat: n.cat, sub: n.sub });
    for (const k of ['name', 'ref', 'dir', 'floors', 'geom', 'src']) if (kept[k] && (k !== 'geom' || kept.kind || n.geom.type === f.geom.type)) out[k] = n[k];
    if (!out.dir) delete out.dir;
    if (f.placed) { // put by hand on just the floors its own cell has it on: nothing was changed
      const to = f.placed.to.map(x => (typeof x === 'string' ? doc.floors.find(q => q.id === x)?.level0 ?? null : x));
      if (moved.get(f.id).now.settled && String(to.sort()) === String(moved.get(f.id).now.read.levels.filter(l => !f.placed.off.includes(l)).sort())) { delete out.placed; out.floors = n.floors; } else out.placed = { ...f.placed, from: n.floors };
    }
    return out;
  });
  // Its own cell has it only on floors that were taken away here: it goes with them, unless it was put on another floor by hand.
  const gone = features.filter(f => { const m = moved.get(f.id); return m && f.osm && !f.floors.length && m.now.read.levels.length && !(f.edited ? m.f.placed : refloored(doc, m.f, m.was.read)); });
  return { ...doc, floors: next.floors, sources: next.sources, features: features.filter(f => !gone.includes(f)), removed: [...doc.removed, ...gone.map(f => ({ ...f.osm, was: f }))] };
}
/** Features just read from an IMDF file, brought up to date with the published cells the draft has already. */
export function settle(doc, was) {
  const { elements } = readBase(doc.base); return followCopies(bindElements(doc, was), elements, elements, e => !doc.untold.includes(e.read.cell), null);
}
/** Adds published cells ({ "row_col": text, or null where none is published }) under the features already drawn. `origin`
 *  names the files when they were opened from disk rather than read from the published map. */
export function importCells(doc, cells, origin = null) {
  for (const [k, text] of Object.entries(cells)) if (Object.hasOwn(doc.base, k) && doc.base[k] !== text) throw new Error(`This draft already started from a different copy of cell ${k}. Start a new draft to use this file.`);
  const before = readBase(doc.base).elements, base = { ...doc.base, ...cells }, { elements, cells: cellsBy } = readBase(base);
  // Only what was published in this draft can have been deleted from it.
  const untold = [...doc.untold, ...(origin ? Object.keys(cells).filter(k => cellsBy.get(k) && !Object.hasOwn(doc.base, k) && !saysOsm(cellsBy.get(k))) : [])], told = e => !untold.includes(e.read.cell), floors0 = doc.floors;
  doc = bindElements({ ...doc, base, untold, removed: doc.removed.filter(o => o.given || before.has(elKey(o))) }, (f, k) => before.has(k));
  // What went with its floor comes back when its own cell, loaded only now, has it on another floor as well.
  const back = o => { const was = before.get(elKey(o)), now = elements.get(elKey(o)); return !!o.was && !!was?.read && !!now?.read && now.read.cell !== was.read.cell && !standing(doc, was.read).length && standing(doc, now.read).length > 0; }, came = doc.removed.filter(back);
  if (came.length) { const used = new Set(doc.features.map(f => f.id)), of = new Set(came); doc = { ...doc, removed: doc.removed.filter(o => !of.has(o)), features: [...doc.features, ...came.filter(o => !used.has(o.was.id)).map(o => ({ ...o.was, src: Object.hasOwn(doc.sources, o.was.src) ? o.was.src : '' }))] }; }
  const had = doc.removed.length; doc = followCopies(doc, before, elements, told, origin); const followed = doc.removed.length - had;
  const have = new Set([...doc.features.filter(f => f.osm).map(f => elKey(f.osm)), ...doc.removed.map(elKey)]);
  const all = [...elements.values()].filter(e => e.read && !have.has(elKey(e.el)));
  // What stands only on a floor this draft removed goes with it, as it would have had it been here then.
  const gone = all.filter(e => e.read.levels.length && !standing(doc, e.read).length), fresh = all.filter(e => !gone.includes(e));
  if (gone.length) { const r = addRead({ ...doc, features: [], extra: [] }, gone.map(e => ({ el: e.el, read: e.read, told: told(e) })), origin); doc = { ...doc, sources: r.sources, removed: [...doc.removed, ...r.features.map(f => ({ ...f.osm, was: f }))] }; }
  // Floors that only a neighbouring copy names are floors too: no other may take their number.
  const levels = [...elements.values()].flatMap(e => (e.read && e.read.type !== 'outline' && e.copies.length > 1 ? e.copies.flatMap(el => readElement(el)?.levels || []) : []));
  return { doc: resign(addRead(doc, fresh.map(e => ({ el: e.el, read: e.read, told: told(e) })), origin, levels), floors0, before, elements), added: fresh.length, gone: gone.length + followed, kept: [...elements.values()].filter(e => !e.read).length };
}
/** Adds a cell-format file that is not one published cell (imdf_to_indoor.py --single, or a renamed file). */
export function importElements(doc, text, fileName = 'a cell file') {
  const have = new Map(doc.features.filter(f => f.osm).map(f => [elKey(f.osm), { ...f, levels: floorsOf(doc, f).map(x => x.level), from: doc.sources[f.src] }])), published = readBase(doc.base).elements, entries = [], data = parseCell(text);
  const told = saysOsm(data), from = read => sourceOf(read.tags) || (told ? SOURCE_PRESETS.osm : { name: read.tags.source || '' });
  let skipped = 0, unlike = 0;
  for (const el of data.elements) {
    const read = readElement(el), k = read && elKey(el); if (!read) { skipped++; continue; }
    if (have.has(k) && ['type', 'cat', 'sub', 'name', 'ref'].every(n => have.get(k)[n] === read[n]) && have.get(k).levels.join() === read.levels.join() && sameGeometry(have.get(k).geom, read.geom)) { // here already
      const s = from(read), h = have.get(k); if ((h.dir || '') !== (read.dir || '') || ['name', 'license', 'attribution', 'url', 'collected', 'note'].some(n => (h.from?.[n] || '') !== (s[n] || ''))) unlike++; continue;
    }
    entries.push({ el, read, told, file: true, osm: !have.has(k) && !published.has(k) }); if (!have.has(k)) have.set(k, { ...read, from: from(read) });
  }
  return { doc: addRead(doc, entries, 'Imported from ' + fileName), added: entries.length, kept: skipped, unlike };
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
  if (f.cat === 'escalator' && f.dir) Object.assign(t, { conveying: 'forward', incline: f.dir });
  if (f.cat === 'elevator' && f.geom.type === 'Point' && !f.name) t.name = 'Elevator';
  if (f.type !== 'outline' && floors.length) {
    t.level = floors.map(x => levelText(x.level)).join(';');
    if (floors.some(x => x.short && x.short !== signOf(x.level))) t['level:ref'] = floors.map(x => x.short || signOf(x.level)).join(';');
  }
  if (source) for (const [k, tag] of Object.entries(SOURCE_TAGS)) if (source[k]) t[tag] = source[k];
  for (const k in t) t[k] = t[k].replaceAll(MARK, ''); // reserved for long numbers
  return t;
}
const wanted = (doc, f) => tagsFor(f, floorsOf(doc, f), f.osm && f.src === 'osm' ? null : doc.sources[f.src] || {});
/** An element's own `level:ref`, in the rising order Studio writes `level` in. */
const refOf = read => { const signs = signsOn(read.tags); return signs.size && read.levels.every(l => signs.has(l)) ? read.levels.map(l => signs.get(l)).join(';') : read.tags['level:ref']; };
function published(read) {
  const t = tagsFor(read, read.levels.map(level => ({ level, short: '' })), sourceOf(read.tags));
  if (read.tags['level:ref']) t['level:ref'] = refOf(read);
  if (read.cat === 'elevator' && !read.name) delete t.name;
  return t;
}
const LEVEL_TAGS = ['level', 'level:ref', 'repeat_on', 'level:inferred', 'level:ways', 'level:jet_bridge'];
const KIND_TAGS = ['aeroway', 'amenity', 'shop', 'room', 'indoor', 'highway', 'conveying', 'incline', 'female', 'male', 'craft', 'cuisine', 'railway', 'public_transport', 'station', 'parking'];
/** What to change on an element's tags: { drop: [...], set: {...} }, or null. */
function tagPatch(doc, f, read) {
  const want = wanted(doc, f), was = published(read), set = {}, drop = new Set();
  const on = floorsOf(doc, f), theirs = sourceOf(read.tags);
  // Published data without a source is OpenStreetMap's and stays as it is. In a file that never said so, choosing it is an edit.
  if (f.src === 'osm' && (doc.untold.includes(read.cell) || (f.said && read.cells?.some(k => doc.untold.includes(k))))) Object.assign(want, tagsFor(f, [], SOURCE_PRESETS.osm));
  else if (f.src === 'osm' && theirs && ['name', 'license', 'attribution', 'url', 'collected', 'note'].every(k => theirs[k] === SOURCE_PRESETS.osm[k])) for (const tag of Object.values(SOURCE_TAGS)) if (read.tags[tag]) want[tag] = read.tags[tag]; // it already says so itself
  if (!f.placed && want.level === was.level && on.every(x => x.short === x.sign0 && x.level === x.level0)) { if (read.tags['level:ref']) want['level:ref'] = refOf(read); else delete want['level:ref']; }
  if (f.cat === 'elevator' && !f.name && !read.name) delete want.name; // the stand-in name is for new pins only
  if (f.type !== read.type || f.cat !== read.cat) { // a different kind of thing: nothing that named the old kind stays. Who may enter, a description and the like do.
    for (const k of KIND_TAGS) if (!(k in want)) drop.add(k);
    Object.assign(set, shapeTags(f));
  }
  for (const k of Object.keys(was)) if (!(k in want) && k !== 'access') drop.add(k); // who may enter outlives what it is; see rewrite()
  for (const [k, v] of Object.entries(want)) if (was[k] !== v && read.tags[k] !== v) set[k] = v;
  if (f.cat === 'escalator' && (f.dir || '') !== (read.dir || '')) { set.conveying = want.conveying; if (want.incline) set.incline = want.incline; else drop.add('incline'); } // the two only mean something together
  if ((f.placed || on.map(x => x.level).join() !== read.levels.join()) && f.type !== 'outline') { // floors chosen by hand go to every copy, also when its own cell has just these by now
    if (want.level) set.level = want.level; else drop.add('level'); if (want['level:ref']) set['level:ref'] = want['level:ref']; } // repeat_on is part of where it was
  // Read as pairs: signs that traded places can spell the very text that was there, beside other numbers.
  const signs = signsOn(read.tags), called = (l, sign) => sign || signOf(l);
  if (f.type !== 'outline' && on.some(x => x.short !== x.sign0 || x.level !== x.level0) && on.some(x => called(x.level, signs.get(x.level)) !== called(x.level, x.short))) { set.level = want.level; if (want['level:ref']) set['level:ref'] = want['level:ref']; else drop.add('level:ref'); }
  const sources = Object.values(SOURCE_TAGS), parts = [{ tags: read.tags }, ...(f.osm && readBase(doc.base).elements.get(elKey(f.osm))?.copies || [])].flatMap(el => (stringTags(el.tags) ? partsTaken(el.tags).map(p => p[0]) : [])); if (f.said || sources.some(k => k in set || drop.has(k))) for (const k of sources) if (want[k]) set[k] = want[k]; else drop.add(k); // a source changes as a whole, in every copy
  if (sources.some(k => k in set || drop.has(k))) for (const k of parts) drop.add(k); // and so do its parts
  if ('level:ref' in set && want.level) set.level = want.level; // signs are told by their place in the list, so the two are written together
  if ('level' in set || drop.has('level')) for (const k of LEVEL_TAGS) if (!(k in want)) drop.add(k);
  if ('name' in set || drop.has('name')) for (const k of ['name:source', 'ref:overture', 'overture:added']) if (!parts.includes(k)) drop.add(k); // a map nobody may copy stays named until another source is chosen
  if (!f.said && !Object.keys(set).length && ![...drop].some(k => k in read.tags)) return null;
  return { set, drop, want };
}
const EVERY = { kind: true, name: true, ref: true, dir: true, floors: true };
const levelsOf = (doc, f) => floorsOf(doc, f).map(x => x.level).join();
/** What was changed about a published element. Its copies may already disagree about the rest, and keep doing so. */
const editsOf = (doc, f, read) => ({ kind: ['type', 'cat', 'sub'].some(k => f[k] !== read[k]), name: f.name !== read.name, ref: f.ref !== read.ref, dir: (f.dir || '') !== (read.dir || ''), floors: refloored(doc, f, read) });
/** Whether tags on a shape say, when read again, what was drawn. */
function says(doc, f, tags, shape, e = EVERY, levels = levelsOf(doc, f)) {
  const kind = classify(tags, shape), got = kind && describe(tags, kind), plain = s => s.replaceAll(MARK, ''), sub = f.type === 'unit' || f.type === 'place' ? CATEGORIES[f.cat].sub : ''; if (!kind) return false;
  return (!e.kind || (kind.type === f.type && kind.cat === f.cat && kind.sub === (f.sub || (sub === 'shop' ? 'yes' : sub ? 'service' : '')))) && (!e.ref || got.ref === plain(f.ref))
    && (!e.name || got.name === plain(f.name) || (!f.name && f.cat === 'elevator' && got.name === 'Elevator')) && (!e.dir || f.cat !== 'escalator' || got.dir === (f.dir || '')) && (!e.floors || f.type === 'outline' || got.levels.join() === levels);
}
/** One copy's tags with an edit made to them, or null when no tags would say what was drawn. Whatever unusual tags a copy
 *  has, the edit is read back from it: first the plain change, then all of Studio's tags for what was edited, and last
 *  without "access", which only matters where it is what tells a restricted area from a public one. */
function rewrite(doc, f, hit, patch, el, shape) {
  if (!patch) return el.tags;
  const own = el === hit.el, e = own ? EVERY : editsOf(doc, f, hit.read), renumbered = !own && !e.floors && f.type !== 'outline' ? relevel(doc, f, el.tags) : null;
  const first = { set: { ...patch.set }, drop: new Set(patch.drop) };
  if (renumbered) { for (const k of LEVEL_TAGS) { delete first.set[k]; first.drop.delete(k); } Object.assign(first.set, renumbered.set); for (const k of renumbered.drop) first.drop.add(k); }
  if (first.set.access && isPrivate(el.tags)) delete first.set.access; // restricted already, in its own words
  const set = { ...first.set }, drop = new Set(first.drop), tries = [first, { set, drop }];
  for (const k of [...(e.kind ? [...KIND_TAGS, ...Object.keys(shapeTags(f)).filter(k => k !== 'access')] : []), ...(e.floors ? LEVEL_TAGS : []), ...(e.name ? ['name'] : []), ...(e.ref ? ['ref'] : []), ...(e.dir ? ['conveying', 'incline'] : [])]) if (k in patch.want) set[k] = patch.want[k]; else drop.add(k);
  if (f.cat === 'area') tries.push({ set, drop: new Set([...drop, 'access']) });
  for (const p of tries) { const tags = patchTags(el.tags, p); if (says(doc, f, tags, shape, e, renumbered ? renumbered.levels : undefined)) return tags; }
  return null;
}
/** A copy that names other floors than the one that counts, when floors were given new numbers or signs: each of its own
 *  floors follows, and the rest stay as they are. */
function relevel(doc, f, tags) {
  const levels = describe(tags, { type: 'unit' }).levels, signs = signsOn(tags); let changed = false;
  const now = levels.flatMap(l => {
    const x = doc.floors.find(q => q.level0 === l), sign = signs.get(l) || '';
    if (razed(doc, l)) { changed = true; return []; }
    if (!x || (x.level === l && x.short === x.sign0)) return [{ level: l, sign: sign || signOf(l), said: !!sign }];
    changed = true; return [{ level: x.level, sign: x.short || signOf(x.level), said: false }];
  });
  if (!changed) return { set: {}, drop: [], levels: levels.join(), changed };
  const all = (now.length ? now : floorsOf(doc, f).map(x => ({ level: x.level, sign: x.short || signOf(x.level), said: false }))).sort((a, b) => a.level - b.level), out = all.filter((x, i) => !i || x.level !== all[i - 1].level);
  const set = out.length ? { level: out.map(x => levelText(x.level)).join(';'), ...(out.some(x => x.said || x.sign !== signOf(x.level)) ? { 'level:ref': out.map(x => x.sign).join(';') } : {}) } : {};
  return { set, drop: LEVEL_TAGS.filter(k => !(k in set)), levels: out.length < now.length ? 'two floors became one' : out.map(x => x.level).join(), changed };
}
const shapeIn = (f, hit, el) => (sameGeometry(f.geom, hit.read.geom) ? geometryOf(el).type : f.geom.type);
/** One published copy with an edit made to it: { el, ok }. It is read again as written, whatever the edit was: `ok` is false
 *  when it would be gone, or would say something other than what was drawn or what it said before. */
function written(doc, { f, hit, patch, moved }, el) {
  const was = readElement(el); if (!was) return { el, ok: true }; // a copy Studio cannot read is not the thing that was edited: it stays as it is
  const tags = rewrite(doc, f, hit, patch, el, shapeIn(f, hit, el)), next = { ...el, tags: tags || patchTags(el.tags, patch) };
  const out = moved ? shaped(next, f.geom) : JSON.stringify(next.tags) === JSON.stringify(el.tags) ? el : next; if (out === el) return { el, ok: !!tags };
  const now = readElement(out), e = !patch ? {} : el === hit.el ? EVERY : editsOf(doc, f, hit.read);
  return { el: out, ok: !!tags && !!now && (e.kind || ['type', 'cat', 'sub'].every(k => now[k] === was[k])) && ['name', 'ref'].every(k => e[k] || now[k] === was[k]) };
}
/** Sources that other cells' copies of an edited element name, as they would be written: [{ id, source }]. */
export const copySources = doc => changesOf(doc).changed.flatMap(c => c.hit.copies.flatMap((el, i) => {
  if (el === c.hit.el || !readElement(el)) return [];
  const out = written(doc, c, el).el, source = out !== el && (sourceOf(out.tags) || (doc.untold.includes(c.hit.cells[i]) && { name: out.tags.source || '' })); return source ? [{ id: c.f.id, source }] : [];
}));
/** Features no cell file can describe as drawn, in one of the cells they are in: exporting would change what they are. */
export function unwritable(doc) {
  const { added, changed } = changesOf(doc);
  return [...added.filter(f => !says(doc, f, wanted(doc, { ...f, osm: null }), f.geom.type)), ...changed.filter(c => (c.moved && shaped(c.hit.el, c.f.geom).type !== c.hit.el.type ? [c.hit.el] : c.hit.copies).some(el => !written(doc, c, el).ok)).map(c => c.f)].map(f => f.id);
}
/** Drawn shapes a cell file would give back as another: a line that ends where it began is an area there. */
export function misshapen(doc) {
  const { added, changed } = changesOf(doc);
  return [...added, ...changed.filter(c => c.moved).map(c => c.f)].filter(f => { const back = geometryOf(shaped({ type: f.osm?.type || 'node', id: '1', tags: {} }, f.geom)); return !back || !sameGeometry(back, mapGeometry(f.geom, p => p.map(round7))); }).map(f => f.id);
}
/** What a kind with this subtype really is: { type, cat, sub }. "cafe" is no "other service" but a kind of its own. */
export const kindWith = (f, sub) => classify(shapeTags({ ...f, sub }), f.geom.type);
/** The commercial map a published element's copies would still name after an export, or null. */
export function takenFrom(doc, f) {
  if (!f.osm && f.from) return f.said ? null : readBase(doc.base).elements.get(elKey(f.from))?.taken || null;
  const hit = f.osm && readBase(doc.base).elements.get(elKey(f.osm)); if (!hit?.taken || !hit.read) return null;
  if (f.given && !f.said) return hit.taken; // its source came along with a file
  const patch = tagPatch(doc, f, hit.read);
  if (hit.stuck && !f.said && !Object.values(SOURCE_TAGS).some(k => patch && (k in patch.set || (patch.drop.has(k) && k in hit.read.tags)))) return hit.stuck;
  for (const el of hit.copies) if (readElement(el)) { const who = takenIn({ tags: rewrite(doc, f, hit, patch, el, shapeIn(f, hit, el)) || patchTags(el.tags, patch) }); if (who) return who; }
  return null;
}
const resourced = (doc, f, read) => { const p = tagPatch(doc, f, read); return !!p && Object.values(SOURCE_TAGS).some(k => k in p.set || (p.drop.has(k) && k in read.tags)); };
/** What a person changed about a published element, by field, and undefined when nothing here can tell. Floors are in `placed`. */
export function editedOf(doc, f) {
  const read = f.osm && readBase(doc.base).elements.get(elKey(f.osm))?.read; if (!read) return f.edited;
  const e = { ...editsOf(doc, f, read), geom: !sameGeometry(f.geom, read.geom) }; return Object.keys(EDITS).filter(k => e[k] || f.edited?.includes(k));
}
/** The floors chosen by hand for a feature: { from, to, off } as in `placed`, or null. */
export function placedOf(doc, f) {
  if (f.placed) return f.placed; const read = f.osm && f.type !== 'outline' && readBase(doc.base).elements.get(elKey(f.osm))?.read;
  return read && refloored(doc, f, read) ? { from: doc.floors.filter(x => read.levels.includes(x.level0)).map(x => x.id), to: floorsOf(doc, f).map(x => x.level0 ?? x.id), off: doc.razed || [] } : null;
}
/** The published elements this draft deletes by itself. Those that went with a floor go with it again. */
export const deletedOf = doc => doc.removed.filter(o => !o.was && (o.given || readBase(doc.base).elements.has(elKey(o)))).map(elKey);
/** Whether a person chose the source a published element has here, or vouched for it. */
export function chosenSource(doc, f) {
  const read = f.osm && readBase(doc.base).elements.get(elKey(f.osm))?.read;
  return !!f.said || (!f.given && (read ? resourced(doc, f, read) : f.src !== 'osm'));
}
/** A new feature made from another's shape. It remembers the published element that shape is `from`, so that what any copy of
 *  it says about its source counts here too, also a copy loaded later or after the first one is deleted. Choosing or vouching
 *  for a source ends that. */
export function derived(doc, from, f) {
  const { from: was, given, said, edited, ...out } = f, origin = from.osm ? (!chosenSource(doc, from) ? { type: from.osm.type, id: from.osm.id } : null) : from.said ? null : from.from;
  return origin ? { ...out, from: origin, given: true } : said ? { ...out, said } : out;
}
const differs = (doc, f, read) => !!tagPatch(doc, f, read) || !sameGeometry(f.geom, read.geom);
const patchTags = (tags, p) => { const out = {}; for (const [k, v] of Object.entries(tags)) if (!p.drop.has(k)) out[k] = v; return Object.assign(out, p.set); };
/** The same shape, whichever way round its rings run and wherever they start (IMDF wants them one way, map data comes either way). */
export const sameGeometry = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b) || (a.type === b.type && JSON.stringify(canon(a)) === JSON.stringify(canon(b)));
const ll = p => ({ lat: round7(p[1]), lon: round7(p[0]) });
function shaped(el, geom) {
  const { geometry, members, lat, lon, nodes, bounds, center, ...rest } = el;
  if (geom.type === 'Point') return { ...rest, type: 'node', ...ll(geom.coordinates) };
  if (geom.type === 'LineString') return { ...rest, type: 'way', geometry: geom.coordinates.map(ll) };
  const polys = polygonsOf(geom);
  if (el.type !== 'relation' && polys.length === 1 && polys[0].length === 1) return { ...rest, type: 'way', geometry: polys[0][0].map(ll) };
  return { ...rest, type: 'relation', members: polys.flatMap(rings => rings.map((r, i) => ({ type: 'way', role: i ? 'inner' : 'outer', geometry: r.map(ll) }))) };
}
const freshId = (f, taken) => { let id = String(cellId(f.id)); while (taken.has(id)) id = String(+id - 1); taken.add(id); return id; };
/** An element under an id nothing else has. It keeps the one it came with when that is free and still the same type. */
function newElement(f, taken, tags, more = {}) {
  const el = shaped({ ...more, type: f.osm?.type || 'node', id: '', tags }, f.geom), keep = f.osm && f.osm.type === el.type && !taken.has(f.osm.id);
  el.id = keep ? f.osm.id : freshId(f, taken); taken.add(el.id);
  if (el.type === 'relation') el.tags = { ...el.tags, type: 'multipolygon' };
  return el;
}

/** What differs from the published cells: { added, changed, removed } as features and element keys. */
export function changesOf(doc) {
  const { elements } = readBase(doc.base), added = [], changed = [], moved0 = !!doc.razed?.length || doc.floors.some(x => x.level0 !== undefined && (x.level !== x.level0 || x.short !== x.sign0));
  for (const f of doc.features) {
    const hit = f.osm && elements.get(elKey(f.osm));
    if (!hit?.read) { added.push(f); continue; }
    // Another cell's copy may stand on a floor that was given a new number or sign, though the one that counts does not.
    const other = () => moved0 && f.type !== 'outline' && !editsOf(doc, f, hit.read).floors && hit.copies.some(el => el !== hit.el && readElement(el) && relevel(doc, f, el.tags).changed);
    const patch = tagPatch(doc, f, hit.read) || (other() ? { set: {}, drop: new Set(), want: wanted(doc, f) } : null), moved = !sameGeometry(f.geom, hit.read.geom);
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
    const apply = el => written(doc, { f, hit, patch, moved }, el).el;
    const now = new Set(cellsTouching(bboxOf(f.geom)));
    if (moved && shaped(hit.el, f.geom).type !== hit.el.type) { // a way given a hole becomes a relation: another element, so it needs its own id
      const { type, id, tags, ...more } = hit.el, el = newElement({ ...f, osm: null }, taken, rewrite(doc, f, hit, patch, hit.el, f.geom.type) || patchTags(tags, patch), more);
      edits.set(elKey(hit.el), () => null); [...hit.cells, ...cellsTouching(bboxOf(hit.read.geom))].forEach(reach); for (const key of now) addTo(key, el);
      continue;
    }
    edits.set(elKey(hit.el), (el, key) => (moved && !now.has(key) ? null : apply(el)));
    [...hit.cells, ...cellsTouching(bboxOf(hit.read.geom))].forEach(reach);
    if (moved) for (const key of now) if (!hit.cells.includes(key)) addTo(key, apply(hit.el));
  }
  for (const f of added) { const el = newElement(f, taken, wanted(doc, { ...f, osm: null })); for (const key of cellsTouching(bboxOf(f.geom))) addTo(key, el); }
  const files = [];
  for (const key of new Set([...cells.keys(), ...touched])) {
    const data = cells.get(key) || null, more = additions.get(key) || [];
    if (!data && !more.length) continue;
    const before = data?.elements || [], after = [];
    let dirty = more.length > 0;
    for (const el of before) { const edit = edits.get(elKey(el)), out = edit ? edit(el, key) : el; if (out !== el) dirty = true; if (out) after.push(out); }
    const text = dirty ? cellText({ ...(data || { version: 0.6, generator: GENERATOR }), elements: [...after, ...more] }) + '\n' : doc.base[key];
    if (dirty) parseCell(text); // never offer a file that does not read back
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
