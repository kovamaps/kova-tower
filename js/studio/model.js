// Floor Plan Studio's own document: a venue, its floors, features and where each came from. It is neither IMDF nor
// cell JSON; cells.js and imdf.js translate. Documents are never changed in place: every edit returns a new one.
'use strict';
import { finite, same, closeRing, polygonsOf, tooBig, ringProblem } from './geo.js';
import { IMDF_CATEGORIES } from './imdf-categories.js';

export const DOC_VERSION = 1;
export const uuid = () => crypto.randomUUID();
const mix = (text, seed) => { let h = seed ^ text.length; for (let i = 0; i < text.length; i++) { h = Math.imul(h ^ text.charCodeAt(i), 2654435761); h = h << 13 | h >>> 19; } h = Math.imul(h ^ h >>> 16, 2246822507); h = Math.imul(h ^ h >>> 13, 3266489909); return (h ^ h >>> 16) >>> 0; };
/** The same v4-shaped UUID for the same parts, so exports and re-imports keep their IDs. */
export function stableUuid(...parts) {
  const text = parts.join('\u0000'), h = [11, 23, 47, 91].map(s => mix(text, s).toString(16).padStart(8, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) & 3]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export const isUuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
/** A negative cell element id (OpenStreetMap's are positive) that JavaScript, Swift and Kotlin all hold exactly. */
export const cellId = id => -(mix(id, 101) * 65536 + (mix(id, 211) & 65535) + 1);

// ---- Categories --------------------------------------------------------------------------------------------------
// tags: what the cell JSON says (read by the iOS and web parsers). unit / amenity / occupant: OGC IMDF 1.0.0 categories.
// kova: the unit category Scripts/imdf_to_indoor.py understands, where the standard one would be dropped.
const C = (label, group, shapes, tags, rest = {}) => ({ label, group, shapes, tags, ...rest });
export const CATEGORIES = {
  room: C('Room', 'Spaces', 'A', { indoor: 'room' }, { unit: 'room' }),
  corridor: C('Corridor', 'Spaces', 'A', { indoor: 'corridor' }, { unit: 'walkway' }),
  area: C('Open area', 'Spaces', 'A', { indoor: 'area' }, { unit: 'unspecified' }),
  restricted: C('Restricted area', 'Spaces', 'A', { indoor: 'area', access: 'private' }, { unit: 'nonpublic' }),
  gate: C('Gate', 'Airport', 'AP', { aeroway: 'gate' }, { area: { indoor: 'area' }, unit: 'waitingroom', amenity: 'boardinggate.aircraft', kovaAmenity: 'gate' }),
  checkpoint: C('Security checkpoint', 'Airport', 'AP', { amenity: 'security_checkpoint' }, { area: { indoor: 'area' }, unit: 'unspecified', amenity: 'security.checkpoint' }),
  checkin: C('Check-in', 'Airport', 'AP', { room: 'check-in_counter' }, { area: { indoor: 'room' }, point: { amenity: 'check_in' }, unit: 'unspecified', amenity: 'checkin.desk' }),
  baggage: C('Baggage claim', 'Airport', 'AP', { amenity: 'baggage_claim' }, { area: { indoor: 'area' }, unit: 'unspecified', amenity: 'baggageclaim' }),
  lounge: C('Lounge', 'Airport', 'AP', { amenity: 'lounge' }, { area: { indoor: 'room' }, unit: 'privatelounge', amenity: 'privatelounge' }),
  shop: C('Shop', 'Shops and food', 'AP', {}, { sub: 'shop', area: { indoor: 'room' }, unit: 'room', occupant: 'shopping' }),
  restaurant: C('Restaurant', 'Shops and food', 'AP', { amenity: 'restaurant' }, { area: { indoor: 'room' }, unit: 'foodservice', occupant: 'restaurant' }),
  cafe: C('Café', 'Shops and food', 'AP', { amenity: 'cafe' }, { area: { indoor: 'room' }, unit: 'foodservice', occupant: 'cafe' }),
  fast_food: C('Fast food', 'Shops and food', 'AP', { amenity: 'fast_food' }, { area: { indoor: 'room' }, unit: 'foodservice', occupant: 'fastfood' }),
  bar: C('Bar', 'Shops and food', 'AP', { amenity: 'bar' }, { area: { indoor: 'room' }, unit: 'foodservice', occupant: 'bar' }),
  restroom: C('Restroom', 'Services', 'AP', { amenity: 'toilets' }, { area: { indoor: 'room' }, unit: 'restroom', amenity: 'restroom' }),
  restroom_female: C('Restroom, women', 'Services', 'AP', { amenity: 'toilets', female: 'yes' }, { area: { indoor: 'room' }, unit: 'restroom.female', amenity: 'restroom.female' }),
  restroom_male: C('Restroom, men', 'Services', 'AP', { amenity: 'toilets', male: 'yes' }, { area: { indoor: 'room' }, unit: 'restroom.male', amenity: 'restroom.male' }),
  information: C('Information', 'Services', 'AP', { amenity: 'information' }, { area: { indoor: 'area' }, unit: 'unspecified', amenity: 'information' }),
  atm: C('ATM', 'Services', 'P', { amenity: 'atm' }, { amenity: 'atm' }),
  bank: C('Bank', 'Services', 'AP', { amenity: 'bank' }, { area: { indoor: 'room' }, unit: 'room', occupant: 'bank' }),
  pharmacy: C('Pharmacy', 'Services', 'AP', { amenity: 'pharmacy' }, { area: { indoor: 'room' }, unit: 'room', occupant: 'pharmacy' }),
  amenity: C('Other service', 'Services', 'AP', {}, { sub: 'amenity', area: { indoor: 'room' }, unit: 'unspecified', amenity: 'unspecified' }),
  taxi: C('Taxi stop', 'Getting here', 'AP', { amenity: 'taxi' }, { amenity: 'taxi', unit: 'unspecified', ground: true }),
  bus: C('Bus stop', 'Getting here', 'AP', { amenity: 'bus_station' }, { amenity: 'bus', unit: 'unspecified', ground: true }),
  pickup: C('Pick-up area', 'Getting here', 'AP', { aeroway: 'passenger_pickup' }, { amenity: 'rideshare', unit: 'unspecified', ground: true }),
  car_rental: C('Car rental', 'Getting here', 'AP', { amenity: 'car_rental' }, { amenity: 'carrental', unit: 'unspecified', ground: true }),
  rail: C('Train station', 'Getting here', 'AP', { railway: 'station', public_transport: 'station' }, { amenity: 'transit', unit: 'platform', ground: true }),
  parking: C('Parking', 'Getting here', 'AP', { amenity: 'parking' }, { amenity: 'parking', unit: 'parking', ground: true }),
};
export const CONNECTORS = {
  elevator: { label: 'Elevator', tags: { highway: 'elevator' }, area: { indoor: 'room' }, point: { amenity: 'elevator' }, unit: 'elevator' },
  escalator: { label: 'Escalator', tags: { highway: 'steps', conveying: 'yes' }, unit: 'escalator' },
  stairs: { label: 'Stairs', tags: { highway: 'steps' }, unit: 'stairs' },
};
export const OUTLINES = {
  terminal: { label: 'Terminal', tags: { aeroway: 'terminal', building: 'yes' } },
  station: { label: 'Station', tags: { building: 'train_station' } },
  mall: { label: 'Mall', tags: { shop: 'mall', building: 'yes' } },
  hall: { label: 'Arena or hall', tags: { building: 'stadium' } },
};
export const TYPES = { outline: 'Building outline', unit: 'Room or area', place: 'Place', connector: 'Vertical connector', line: 'Path or wall' };
export const LINES = { path: { label: 'Path' }, wall: { label: 'Wall' } };
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : null);
export const kindOf = f => own(f.type === 'outline' ? OUTLINES : f.type === 'connector' ? CONNECTORS : f.type === 'line' ? LINES : CATEGORIES, f.cat);
/** What a feature is called in lists: its name or number, else its kind. */
export const labelOf = f => f.name || (f.cat === 'gate' && f.ref ? 'Gate ' + f.ref : f.ref) || kindOf(f)?.label || 'Feature';

// OSM shop values offered in the inspector, with their IMDF occupant category. Any other value can be typed.
export const SHOPS = Object.assign(Object.create(null), { convenience: 'conveniencestore', newsagent: 'newspapersandmagazines', duty_free: 'dutyfree', clothes: 'clothing', books: 'books', gift: 'giftshops', electronics: 'electronicappliances', mobile_phone: 'mobilephones', cosmetics: 'cosmetics', perfumery: 'perfume', jewelry: 'jewelry', shoes: 'shoes', bag: 'luggage', candy: 'candy', chocolate: 'chocolate', sports: 'sportinggoods', toys: 'toys', optician: 'opticians', florist: 'florist', supermarket: 'supermarket', travel_agency: 'travelagent', hairdresser: 'haircutsstyling', massage: 'massagetherapy' });
export const VENUE_CATEGORIES = { airport: 'Airport', 'airport.intl': 'International airport', trainstation: 'Train station', transitstation: 'Transit station', shoppingcenter: 'Shopping center', stadium: 'Stadium', conventioncenter: 'Convention center', museum: 'Museum', hotel: 'Hotel', university: 'University' };

// ---- Sources and licenses ----------------------------------------------------------------------------------------
export const LICENSES = {
  'ODbL-1.0': 'Open Database License 1.0', 'CC0-1.0': 'Creative Commons Zero', 'CC-BY-4.0': 'Creative Commons Attribution 4.0', 'CDLA-Permissive-2.0': 'CDLA Permissive 2.0', 'PDDL-1.0': 'Public Domain Dedication',
  'LicenseRef-US-Public-Domain': 'US government public domain', 'LicenseRef-Kova-Survey': 'Kova original work', 'LicenseRef-Venue-Permission': 'Written permission from the venue',
};
export const SOURCE_PRESETS = {
  osm: { name: 'OpenStreetMap', license: 'ODbL-1.0', attribution: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright', collected: '', note: '' },
  survey: { name: 'Kova survey', license: 'LicenseRef-Kova-Survey', attribution: 'Kova Maps', url: '', collected: '', note: '' },
  usgs: { name: 'USGS imagery', license: 'LicenseRef-US-Public-Domain', attribution: 'U.S. Geological Survey', url: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits', collected: '', note: '' },
  venue: { name: 'Venue floor plan', license: 'LicenseRef-Venue-Permission', attribution: '', url: '', collected: '', note: '' },
};
export const SOURCE_FIELDS = ['name', 'license', 'attribution', 'url', 'collected', 'note'];
/** The longest text each field may hold. Editing, reading files and reading drafts share these, so nothing is cut short later. */
export const MAX_TEXT = 300, MAX_SIGN = 20;
const COMMERCIAL = /\b(((apple|google|bing|yandex|baidu|mapbox|tom ?tom|waze|navteq) ?(maps?|earth|street ?view|places|indoors?|mymaps)?|gmaps?|map ?quest|here ?(maps?|technologies|wego|global)|maze ?map|pointr|locus ?labs|mappedin)\b|gstatic)|(^|[/.])((here|apple|google)\.com|goo\.gl)|^\W*here\W*$/i;
// Names as tags spell them: google_maps, GoogleMaps, google-maps, Google2024.
const spellings = v => { const s = v.normalize('NFKC').replace(/\p{Cf}/gu, ''); return [s, s.replace(/[_\-+]+/g, ' ').replace(/(\p{L})(?=\p{N})|(\p{N})(?=\p{L})|(\p{Ll})(?=\p{Lu})/gu, '$& ')]; };
/** The commercial map a source names, or null. Their maps cannot be copied, whatever license is claimed. */
export const forbiddenSource = s => { for (const k of ['name', 'attribution', 'url', 'note', 'license']) for (const v of spellings(s?.[k] || '')) { const m = COMMERCIAL.exec(v); if (m) return m[0].trim(); } return null; };

// ---- Levels ------------------------------------------------------------------------------------------------------
export const MAX_LEVEL = 200, MAX_FEATURES = 20000; // no venue comes near these; damaged files do
export const goodOrdinal = n => Number.isInteger(n) && Math.abs(n) <= 5 * MAX_LEVEL; // mezzanines push the order past the numbers
export const goodLevel = n => Number.isFinite(n) && Math.abs(n) <= MAX_LEVEL;
export const levelText = n => String(Object.is(n, -0) ? 0 : n);
/** How the iOS app labels a floor number: 3 → "3", -1 → "B1". A floor's sign starts as this. */
export const signOf = n => (n < 0 ? 'B' + levelText(-n) : levelText(n));
/** OSM's free-form `level` ("1", "0;1", "1-3", "-1--2", "0,5"), read the way the iOS app reads it. */
export const parseLevels = raw => [...new Set(levelsAsWritten(raw))].sort((a, b) => a - b);
/** The same numbers in the order they are written, which is the order `level:ref` names them in. */
export function levelsAsWritten(raw) {
  const out = [];
  for (const part of String(raw ?? '').split(';')) {
    const piece = part.trim(), commas = piece.split(',').map(s => s.trim());
    const list = commas.length > 1 && commas.every(s => /^[+-]?\d+$/.test(s)) && !(commas.length === 2 && commas[1] === '5');
    for (const item of list ? commas : [piece]) {
      const text = item.replace(',', '.');
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) { out.push(Number(text)); continue; }
      const m = /^([+-]?\d+(?:\.\d+)?)-([+-]?\d+(?:\.\d+)?)$/.exec(text);
      if (!m) continue;
      const lo = Math.min(+m[1], +m[2]), hi = Math.max(+m[1], +m[2]);
      if (hi - lo <= 60) for (let i = 0; i <= hi - lo; i++) out.push(lo + i);
    }
  }
  return out.filter(goodLevel).map(n => (n === 0 ? 0 : n));
}
/** The app's number for a floor from its sign: "3" → 3, "B1" → -1, "G" → 0, "3A" and "3M" → 3.5, else null. */
export function levelFromSign(sign) { const n = signLevel(sign); return n !== null && goodLevel(n) ? n : null; }
function signLevel(sign) {
  const s = String(sign).trim().toUpperCase(); let m;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((m = /^B(\d+)$/.exec(s))) return -m[1];
  if ((m = /^(\d+)[A-Z]$/.exec(s))) return +m[1] + .5;
  return s === 'G' ? 0 : null;
}
const byLevel = (a, b) => a.level - b.level || a.ordinal - b.ordinal;
/** Floors sorted from the lowest up, each ordinal above the one below it. */
export function orderFloors(floors) {
  let prev = -Infinity;
  return [...floors].sort(byLevel).map(f => { const ordinal = Math.max(prev + 1, f.ordinal); prev = ordinal; return ordinal === f.ordinal ? f : { ...f, ordinal }; });
}
export const makeFloor = (level, over = {}) => ({ id: uuid(), level, ordinal: Math.floor(level), short: signOf(level), name: '', outdoor: false, category: 'unspecified', ...over });
export function addFloor(doc, { short, name = '', level }) {
  const floor = makeFloor(level, { short, name, ordinal: Math.floor(level) });
  // A mezzanine takes the next ordinal up and moves the floors above it; a whole floor keeps its own number.
  const below = doc.floors.filter(f => f.level < level).at(-1);
  if (below && floor.ordinal <= below.ordinal) floor.ordinal = below.ordinal + 1;
  return { doc: { ...doc, floors: orderFloors([...doc.floors, floor]) }, id: floor.id };
}
export const updateFloor = (doc, id, patch) => ({ ...doc, floors: [...doc.floors.map(f => (f.id === id ? { ...f, ...patch } : f))].sort(byLevel) });
/** Swaps a floor with the one above (+1) or below (-1): their places in the stack trade, their names stay. */
export function moveFloor(doc, id, by) {
  const i = doc.floors.findIndex(f => f.id === id), j = i + by;
  if (i < 0 || j < 0 || j >= doc.floors.length) return doc;
  const a = doc.floors[i], b = doc.floors[j];
  return { ...doc, floors: doc.floors.map(f => (f === a ? { ...a, level: b.level, ordinal: b.ordinal } : f === b ? { ...b, level: a.level, ordinal: a.ordinal } : f)).sort(byLevel) };
}
/** A deleted element. One that came through IMDF is `given`: it stays deleted though its cells were never here. */
const taken = f => ({ ...f.osm, ...(f.edited ? { given: true } : {}) });
/** Features only on this floor; removing the floor removes them. */
export const onlyOnFloor = (doc, id) => doc.features.filter(f => f.floors.length === 1 && f.floors[0] === id);
export function removeFloor(doc, id) {
  const gone = onlyOnFloor(doc, id), ids = new Set(gone.map(f => f.id)), { level0 } = doc.floors.find(f => f.id === id) || {}, off = list => list.filter(x => x !== id);
  // What goes with its floor is remembered whole: its own cell, loaded later, may have it on another floor too. Not so what was put there by hand.
  const removed = gone.filter(f => f.osm).map(f => (f.placed ? taken(f) : { ...f.osm, was: { ...f, floors: [] } }));
  return { ...doc, removed: removed.length ? [...doc.removed, ...removed] : doc.removed, ...(level0 === undefined ? {} : { razed: [...(doc.razed || []), level0] }), // so that every published copy leaves it
    floors: doc.floors.filter(f => f.id !== id), features: doc.features.filter(f => !ids.has(f.id)).map(f => (f.floors.includes(id) || f.placed?.from.includes(id) ? { ...f, floors: off(f.floors), ...(f.placed ? { placed: { ...f.placed, from: off(f.placed.from) } } : {}) } : f)) };
}
export const floorsOf = (doc, f) => doc.floors.filter(x => f.floors.includes(x.id));

// ---- Features ----------------------------------------------------------------------------------------------------
export const makeFeature = (type, cat, geom, over = {}) => ({ id: uuid(), type, cat, sub: '', name: '', ref: '', floors: [], geom, src: 'osm', osm: null, ...over });
/** What a source still has to say before anything from it may be exported: any of name, license, attribution, permission. */
export function sourceGaps(s) {
  const has = k => typeof s?.[k] === 'string' && s[k].trim() !== '';
  return [...['name', 'attribution'].filter(k => !has(k)), ...(Object.hasOwn(LICENSES, s?.license) ? [] : ['license']), ...(s?.license === 'LicenseRef-Venue-Permission' && !has('note') && !has('url') ? ['permission'] : [])];
}
/** A key for a source read from a file, always the same one, unless something else has it by now. */
export const freeKey = (sources, start, ...parts) => { let id = stableUuid(...parts), k; while (Object.hasOwn(sources, k = start + id.slice(0, 8))) id = stableUuid(id); return k; };
const sameSet = (a, b) => String([...a].sort()) === String([...b].sort());
/** Whether a feature may stand for a published element whose cells are not here to compare it with: what is done to it is noted on it. */
const unproven = f => !!(f.given || f.from || f.edited || (f.osm && f.id !== stableUuid('element', f.osm.type + '/' + f.osm.id)));
export const EDITS = { kind: ['type', 'cat', 'sub'], name: ['name'], ref: ['ref'], dir: ['dir'], geom: ['geom'] };
/** A feature with a change made to it. A new shop or service type also ends the finer IMDF category a file gave the old one. */
export function patched(doc, f, patch) {
  const out = { ...f, ...patch }; if (out.src !== f.src) { if (unproven(f)) out.said = true; delete out.from; delete out.given; } if (out.cat !== f.cat) { delete out.nopin; delete out.pinless; }
  if (f.edited) out.edited = [...new Set([...f.edited, ...Object.keys(EDITS).filter(k => EDITS[k].some(n => JSON.stringify(out[n] || '') !== JSON.stringify(f[n] || '')))])];
  if (f.osm && !sameSet(out.floors, f.floors)) { // chosen by hand: the floors it had `from` the map, the ones it was put `to` (by published number where they have one), and those already `off` the draft
    const from = f.placed ? f.placed.from : f.floors; if (sameSet(from, out.floors)) delete out.placed; else out.placed = { from, to: doc.floors.filter(x => out.floors.includes(x.id)).map(x => x.level0 ?? x.id), off: doc.razed || [] };
  }
  if (!f.std || out.sub === f.sub) return out;
  const { occupant, amenity, ...rest } = f.std; out.std = f.sub === 'service' && amenity ? { ...rest, amenity } : rest;
  if (Object.keys(out.std).length < 2) delete out.std;
  return out;
}
/** A source with its details changed. That is a person's word for everything that names it, as choosing another source is. */
const sameSource = (a, b) => ['name', 'license', 'attribution', 'url'].every(k => (a?.[k] || '') === (b?.[k] || ''));
/** The basemap a source stands for, 'osm' or 'usgs', or null when it is a source of one's own. Told by what it says: a
 *  source can be removed, or changed into another. */
export const basemapOf = (doc, src = doc.src) => ['osm', 'usgs'].find(k => sameSource(doc.sources[src], SOURCE_PRESETS[k])) || null;
/** The draft with what is on the map as the source of new drawings, added when it is not there any more. */
export function drawnFrom(doc, basemap) {
  const has = Object.keys(doc.sources).find(k => basemapOf(doc, k) === basemap), key = has || (Object.hasOwn(doc.sources, basemap) ? freeKey(doc.sources, basemap + '-', basemap) : basemap);
  return { ...doc, src: key, sources: has ? doc.sources : { ...doc.sources, [key]: { ...SOURCE_PRESETS[basemap] } } };
}
export const updateSource = (doc, id, patch) => ({ ...doc, sources: { ...doc.sources, [id]: { ...doc.sources[id], ...patch } }, features: doc.features.map(f => { if (f.src !== id || !unproven(f)) return f; const { given, from, ...out } = f; return { ...out, said: true }; }) });
export const updateFeature = (doc, id, patch) => ({ ...doc, features: doc.features.map(f => (f.id === id ? patched(doc, f, patch) : f)) });
export const addFeature = (doc, f) => ({ ...doc, features: [...doc.features, f] });
export function removeFeatures(doc, ids) {
  const set = new Set(ids);
  // Elements that came from a published cell are remembered, so an export takes them out of every cell they are in.
  const removed = doc.features.filter(f => set.has(f.id) && f.osm).map(taken);
  return { ...doc, features: doc.features.filter(f => !set.has(f.id)), removed: removed.length ? [...doc.removed, ...removed] : doc.removed };
}

export const VENUE_ADDRESSES = {
  JFK: { address: 'John F. Kennedy International Airport', locality: 'Queens', province: 'US-NY', country: 'US', postal_code: '11430' },
  LGA: { address: 'LaGuardia Airport', locality: 'Queens', province: 'US-NY', country: 'US', postal_code: '11371' },
  EWR: { address: '3 Brewster Road', locality: 'Newark', province: 'US-NJ', country: 'US', postal_code: '07114' },
};
export const ADDRESS_FIELDS = ['address', 'locality', 'province', 'country', 'postal_code'];
export function newDoc(v) {
  const key = String(v.short_name), empty = { address: '', locality: '', province: '', country: 'US', postal_code: '' };
  return {
    v: DOC_VERSION,
    venue: { id: stableUuid('venue', key), short: key, name: v.name || key, kind: v.kind || 'other', lat: +v.latitude, lon: +v.longitude, radius: +v.radius_m || 200,
      category: { airport: 'airport', station: 'trainstation', mall: 'shoppingcenter' }[v.kind] || '', address: { ...empty, ...(own(VENUE_ADDRESSES, key.toUpperCase()) || {}) } },
    floors: [], features: [], removed: [], base: {}, untold: [], extra: [],
    sources: Object.fromEntries(Object.entries(SOURCE_PRESETS).map(([k, s]) => [k, { ...s }])), src: 'osm',
  };
}

// ---- Reading a saved document back -------------------------------------------------------------------------------
// Drafts and project files are data from outside: anything unexpected is dropped or refused, never trusted.
const text = (v, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '');
export function cleanGeometry(g) { const out = readGeometry(g); return out && !tooBig(out) ? out : null; }
function readGeometry(g) {
  if (!g || typeof g !== 'object') return null;
  const run = (r, min) => { if (!Array.isArray(r) || !r.every(finite)) return null; const out = r.map(p => [p[0], p[1]]); return out.length >= min ? out : null; };
  const rings = p => { if (!Array.isArray(p) || !p.length) return null; const out = p.map(r => run(r, 3)).map(r => r && closeRing(r)); return out.every(r => r && r.length >= 4) ? out : null; };
  if (g.type === 'Point') return finite(g.coordinates) ? { type: 'Point', coordinates: [g.coordinates[0], g.coordinates[1]] } : null;
  if (g.type === 'LineString') { const c = run(g.coordinates, 2); return c && { type: 'LineString', coordinates: c }; }
  if (g.type === 'Polygon') { const c = rings(g.coordinates); return c && { type: 'Polygon', coordinates: c }; }
  if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates) && g.coordinates.length) { const c = g.coordinates.map(rings); return c.every(Boolean) ? c.length === 1 ? { type: 'Polygon', coordinates: c[0] } : { type: 'MultiPolygon', coordinates: c } : null; }
  return null;
}
/** Whether a feature's shape is one its type can have. A draft is not read back with any other. */
export const shapeFits = f => (f.type === 'outline' || f.type === 'unit' ? polygonsOf(f.geom).length > 0 : f.type === 'place' ? f.geom.type === 'Point' : f.type === 'line' ? f.geom.type === 'LineString' : f.geom.type !== 'MultiPolygon');
export const IMDF_PROPS = ['restriction', 'accessibility', 'hours', 'phone', 'website'];
/** The IMDF details Studio has no field for, kept small and plain. */
export function cleanStd(s) {
  if (!s || typeof s !== 'object' || typeof s.cat !== 'string') return null;
  const out = { cat: s.cat };
  for (const k of ['unit', 'amenity', 'occupant', 'building']) if (typeof s[k] === 'string' && IMDF_CATEGORIES[k].has(s[k])) out[k] = s[k];
  if (s.as === 'amenity' || s.as === 'occupant') out.as = s.as; // which of the two a place came as, kept until it becomes another kind
  const p = {}; for (const k of IMDF_PROPS) { const v = PROPERTY[k](s.props?.[k]); if (v !== null) p[k] = v; }
  if (Object.keys(p).length) out.props = p;
  return Object.keys(out).length > 1 ? out : null;
}
// IMDF records Studio has no tool for (doors, fixtures, walls…): the shape each must have and the standard's properties.
const RECORDS = {
  opening: ['LineString', 'category accessibility access_control door name alt_name display_point level_id'], detail: ['LineString', 'level_id'],
  fixture: ['Polygon', 'category name alt_name anchor_id level_id display_point'], kiosk: ['Polygon', 'name alt_name anchor_id level_id display_point'],
  section: ['Polygon', 'category restriction accessibility name alt_name display_point level_id address_id correlation_id parents'],
  geofence: ['Polygon', 'category restriction name alt_name correlation_id display_point building_ids level_ids parents'],
  unit: ['Polygon', 'category restriction accessibility name alt_name display_point level_id'], footprint: ['Polygon', 'category name building_ids'],
  anchor: ['Point', 'address_id unit_id'], relationship: [null, 'category direction origin intermediary destination hours'],
};
const isText = v => typeof v === 'string' && v.trim() !== '' && v.length <= 500, plain = v => v && typeof v === 'object' && !Array.isArray(v);
const isEnd = v => plain(v) && isUuid(v.id) && typeof v.feature_type === 'string', listOf = test => v => (Array.isArray(v) && v.length > 0 && v.length <= 500 && v.every(test) ? v : null);
// Each property read by its type. What does not fit is null, as the standard writes "not given".
// Files are written with English as their language, and every label must have its file's language.
/** Whether a language tag is well formed (BCP 47), such as en or zh-Hant-TW. */
export const isLanguage = tag => { if (!/^[a-z]{2,3}(-|$)/i.test(tag)) return false; try { return Intl.getCanonicalLocales(tag).length === 1; } catch { return false; } };
const labels = v => { if (!plain(v) || !Object.keys(v).length || !Object.entries(v).every(([k, s]) => isLanguage(k) && isText(s))) return null; return 'en' in v ? { ...v } : { en: v['en-US'] ?? Object.values(v)[0], ...v }; };
/** A phone number as the standard writes it (E.164: +17185551234), or null. "+44 (0)20" is not one: which digits to dial is a guess. */
export const phoneOf = v => { const s = typeof v === 'string' && !/\(\s*0+\s*\)/.test(v) ? v.replace(/^tel:/i, '').replace(/[\s().\u2010-\u2013-]/g, '') : ''; return /^\+[1-9]\d{1,14}$/.test(s) ? s : null; };
/** A website as the standard writes it: http or https, a host, and only characters an address may have (RFC 3986). One with
 *  letters outside ASCII is written the way browsers send it. Null for anything a browser would have to repair. */
export function websiteOf(v) {
  if (typeof v !== 'string' || v.length > 500 || /[\s\\\p{C}]/u.test(v)) return null;
  let url; try { url = new URL(v); } catch { return null; }
  // Letters outside ASCII are checked as plain ones first, so that nothing else in it is mended on the way.
  const text = /^[\x21-\x7e]+$/.test(v) ? v : url.href, fits = s => /^https?:\/\/(\[[0-9a-f:.]+\]|([a-z0-9]([a-z0-9_-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?)(:\d{1,5})?(\/([\w.~!$&'()*+,;=:@/-]|%[0-9a-f]{2})*)?(\?([\w.~!$&'()*+,;=:@/?-]|%[0-9a-f]{2})*)?(#([\w.~!$&'()*+,;=:@/?-]|%[0-9a-f]{2})*)?$/i.test(s);
  return fits(v.replace(/[^\x21-\x7e]/gu, 'a')) && fits(text) ? text : null;
}
export const isWebsite = v => websiteOf(v) !== null && websiteOf(v) === v;
const one = test => v => (test(v) ? v : null);
const PROPERTY = {
  category: one(isText), restriction: one(v => IMDF_CATEGORIES.restriction.has(v)), hours: one(isText), phone: phoneOf, website: websiteOf, direction: one(v => v === 'directed' || v === 'undirected'),
  accessibility: listOf(v => IMDF_CATEGORIES.accessibility.has(v)), access_control: listOf(v => IMDF_CATEGORIES.access_control.has(v)), name: labels, alt_name: labels,
  door: v => (plain(v) ? { type: one(x => IMDF_CATEGORIES.door.has(x))(v.type), automatic: one(x => typeof x === 'boolean')(v.automatic), material: one(x => IMDF_CATEGORIES.door_material.has(x))(v.material) } : null),
  display_point: v => { const g = cleanGeometry(v); return g?.type === 'Point' ? g : null; }, address_id: () => null, // addresses are not kept
  level_id: one(isUuid), unit_id: one(isUuid), anchor_id: one(isUuid), correlation_id: one(isUuid), building_ids: listOf(isUuid), level_ids: listOf(isUuid), parents: listOf(isUuid),
  origin: v => (isEnd(v) ? { id: v.id, feature_type: v.feature_type } : null), destination: v => PROPERTY.origin(v), intermediary: v => listOf(isEnd)(v)?.map(PROPERTY.origin) ?? null,
};
const NAMES_OTHERS = ['level_id', 'unit_id', 'anchor_id', 'building_ids', 'level_ids', 'parents', 'origin', 'destination', 'intermediary'];
const isNothing = v => v == null || (Array.isArray(v) && !v.length);
/** One of those records rebuilt from the standard's properties alone, or null when it cannot be a valid record. */
export function cleanRecord(f, src) {
  if (!plain(f) || !isUuid(f.id) || typeof f.feature_type !== 'string' || !Object.hasOwn(RECORDS, f.feature_type) || !plain(f.properties)) return null;
  const type = f.feature_type, [shape, keys] = RECORDS[type], geometry = shape ? cleanGeometry(f.geometry) : null, from = f.properties;
  if (shape && (!geometry || (shape === 'Polygon' ? !polygonsOf(geometry).length || ringProblem(geometry) : geometry.type !== shape))) return null;
  const p = Object.fromEntries(keys.split(' ').map(k => [k, PROPERTY[k](Object.hasOwn(from, k) ? from[k] : null)]));
  if (NAMES_OTHERS.some(k => k in p && p[k] === null && !isNothing(from[k]))) return null; // a damaged reference
  if (Object.hasOwn(IMDF_CATEGORIES, type) && !IMDF_CATEGORIES[type].has(p.category)) return null;
  if ((type !== 'geofence' && 'level_id' in p && !p.level_id) || (type === 'anchor' && !p.unit_id) || (type === 'footprint' && !p.building_ids) || (type === 'geofence' && !p.level_ids && !p.building_ids)) return null;
  if (type === 'relationship' && (!p.direction || (p.category === 'elevator' && p.direction !== 'undirected') || (!/^traversal(\.|$)/.test(p.category) && !(p.origin && p.destination)))) return null;
  return { id: f.id, type: 'Feature', feature_type: type, geometry, properties: p, src };
}
/** The records a kept record names: [[id, feature type or null for any], ...]. */
export function recordLinks({ properties: p }) {
  const out = [], add = (v, t) => { for (const id of Array.isArray(v) ? v : v == null ? [] : [v]) out.push([id, t]); };
  add(p.level_id, 'level'); add(p.level_ids, 'level'); add(p.unit_id, 'unit'); add(p.anchor_id, 'anchor'); add(p.building_ids, 'building'); add(p.parents, null);
  for (const e of [p.origin, ...(Array.isArray(p.intermediary) ? p.intermediary : []), p.destination]) if (e) out.push([e.id, e.feature_type]);
  return out;
}
const uuids = o => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([k, v]) => k.length < 120 && isUuid(v))) : null);
/** Why a document is more than Studio can hold, or ''. Reading, importing and editing share it, so nothing that can be
 *  made here is refused when it is read back. */
export function tooMuch(doc) {
  if (doc.features.length + doc.extra.length > MAX_FEATURES) return `That makes more than ${MAX_FEATURES.toLocaleString('en-US')} features, more than one plan can hold.`;
  if (doc.floors.length > MAX_LEVEL) return `That makes more than ${MAX_LEVEL} floors, more than one plan can hold.`;
  if (doc.floors.some(f => !goodLevel(f?.level) || !goodOrdinal(f.ordinal))) return 'A floor has a number no building could have.';
  return new Set(doc.floors.map(f => f.id)).size < doc.floors.length ? 'Two floors have the same ID.' : '';
}
export function readDoc(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== DOC_VERSION || !raw.venue || !Array.isArray(raw.features) || !Array.isArray(raw.floors)) throw new Error('This is not a Floor Plan Studio project, or it was made by a newer version.');
  const v = raw.venue, doc = newDoc({ short_name: text(v.short, 100), name: text(v.name, 300), kind: text(v.kind, 40), latitude: Number(v.lat), longitude: Number(v.lon), radius_m: Number(v.radius) });
  if (!doc.venue.short || !finite([doc.venue.lon, doc.venue.lat])) throw new Error('The project has no venue location.');
  doc.venue.category = Object.hasOwn(VENUE_CATEGORIES, v.category) ? v.category : '';
  for (const k of ADDRESS_FIELDS) doc.venue.address[k] = text(v.address?.[k], MAX_TEXT);
  if (isUuid(v.id)) doc.venue.id = v.id;
  const over = tooMuch({ ...raw, extra: Array.isArray(raw.extra) ? raw.extra : [] }); if (over) throw new Error(over);
  const ids = new Set();
  for (const f of raw.floors) {
    if (!f || !isUuid(f.id) || ids.has(f.id) || !goodLevel(f.level) || !goodOrdinal(f.ordinal)) throw new Error('A floor in the project is damaged.');
    ids.add(f.id); doc.floors.push({ id: f.id, level: f.level, ordinal: f.ordinal, short: text(f.short, 20), name: text(f.name, MAX_TEXT), ...(typeof f.sign0 === 'string' && goodLevel(f.level0) && !doc.floors.some(x => x.level0 === f.level0) ? { sign0: f.sign0.slice(0, MAX_SIGN), level0: f.level0, ...(f.own === true ? { own: true } : {}), ...(f.given === true ? { given: true } : {}) } : {}), outdoor: f.outdoor === true, category: text(f.category, 40) || 'unspecified', ...(uuids(f.imdf) ? { imdf: uuids(f.imdf) } : {}) });
  }
  doc.floors.sort(byLevel);
  if (raw.sources && typeof raw.sources === 'object') for (const [k, s] of Object.entries(raw.sources)) if (/^[\w-]{1,60}$/.test(k) && k !== '__proto__' && k !== 'osm' && s && typeof s === 'object') doc.sources[k] = { ...Object.fromEntries(SOURCE_FIELDS.map(n => [n, text(s[n], MAX_TEXT)])), ...(s.origin ? { origin: text(s.origin, MAX_TEXT) } : {}) };
  const osm = o => (o && ['node', 'way', 'relation'].includes(o.type) && /^-?\d{1,19}$/.test(o.id) ? { type: o.type, id: String(o.id) } : null);
  const seen = new Set(); let dropped = 0;
  const feature = f => {
    const geom = cleanGeometry(f?.geom);
    const out = geom && { ...makeFeature(f.type, f.cat, geom), id: f.id, sub: text(f.sub, 300), name: text(f.name, 300), ref: text(f.ref, 300), ...(Array.isArray(f.nopin) && f.nopin.some(x => ids.has(x)) ? { nopin: f.nopin.filter(x => ids.has(x)) } : {}), floors: Array.isArray(f.floors) ? f.floors.filter(x => ids.has(x)) : [], src: Object.hasOwn(doc.sources, f.src) ? f.src : '', osm: osm(f.osm), ...(!osm(f.osm) && osm(f.from) ? { from: osm(f.from) } : {}), ...(uuids(f.imdf) ? { imdf: uuids(f.imdf) } : {}), ...(cleanStd(f.std) ? { std: cleanStd(f.std) } : {}), ...(['up', 'down'].includes(f.dir) ? { dir: f.dir } : {}), ...(Array.isArray(f.placed?.from) && Array.isArray(f.placed.to) ? { placed: { from: f.placed.from.filter(x => ids.has(x)), to: f.placed.to.map(x => (goodLevel(x) || ids.has(x) ? x : null)), off: (Array.isArray(f.placed.off) ? f.placed.off : []).filter(goodLevel) } } : {}), ...(f.given === true ? { given: true } : {}), ...(f.said === true ? { said: true } : {}), ...(osm(f.osm) && Array.isArray(f.edited) ? { edited: Object.keys(EDITS).filter(k => f.edited.includes(k)) } : {}), ...(f.pinless === true ? { pinless: true } : {}) };
    return out && Object.hasOwn(TYPES, f.type) && kindOf(out) && shapeFits(out) && isUuid(f.id) ? out : null;
  };
  for (const f of raw.features) { const out = feature(f); if (!out || seen.has(f.id)) { dropped++; continue; } seen.add(f.id); doc.features.push(out); }
  doc.removed = (Array.isArray(raw.removed) ? raw.removed : []).map(o => { const x = osm(o); const was = x && o.was ? feature(o.was) : null; return was ? { ...x, was: { ...was, osm: x } } : x && o.given === true ? { ...x, given: true } : x; }).filter(Boolean); // `was`: it went with its floor
  if (raw.base && typeof raw.base === 'object') for (const [k, b] of Object.entries(raw.base)) if (/^-?\d+_-?\d+$/.test(k) && (b === null || typeof b === 'string')) doc.base[k] = b;
  doc.untold = (Array.isArray(raw.untold) ? raw.untold : []).filter(k => typeof k === 'string' && Object.hasOwn(doc.base, k));
  const razed = (Array.isArray(raw.razed) ? raw.razed : []).filter(goodLevel).slice(0, 1000); if (razed.length) doc.razed = razed;
  for (const x of Array.isArray(raw.extra) ? raw.extra : []) {
    let src = x?.src; if (typeof src !== 'string' || !Object.hasOwn(doc.sources, src)) { src = 'kept'; doc.sources.kept ||= { name: '', license: '', attribution: '', url: '', collected: '', note: '', origin: 'Records kept from an IMDF file' }; }
    const f = cleanRecord(x, src); if (f) doc.extra.push(f); else dropped++;
  }
  if (Object.hasOwn(doc.sources, raw.src)) doc.src = raw.src;
  return { doc, dropped };
}
/** Whether nothing at all was done to a draft, down to its sources and address. */
export const isPristine = (doc, venue) => isEmpty(doc) && JSON.stringify(doc) === JSON.stringify(newDoc(venue));
export const isEmpty = doc => !doc.features.length && !doc.floors.length && !doc.removed.length;

// ---- Undo ----------------------------------------------------------------------------------------------------------
export function history(doc, limit = 100) {
  const past = [], future = [];
  return {
    get doc() { return doc; }, get canUndo() { return past.length > 0; }, get canRedo() { return future.length > 0; },
    commit(next) { if (next === doc) return; past.push(doc); if (past.length > limit) past.shift(); future.length = 0; doc = next; },
    undo() { if (past.length) { future.push(doc); doc = past.pop(); } return doc; },
    redo() { if (future.length) { past.push(doc); doc = future.pop(); } return doc; },
  };
}
