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
export const SHOPS = { convenience: 'conveniencestore', newsagent: 'newspapersandmagazines', duty_free: 'dutyfree', clothes: 'clothing', books: 'books', gift: 'giftshops', electronics: 'electronicappliances', mobile_phone: 'mobilephones', cosmetics: 'cosmetics', perfumery: 'perfume', jewelry: 'jewelry', shoes: 'shoes', bag: 'luggage', candy: 'candy', chocolate: 'chocolate', sports: 'sportinggoods', toys: 'toys', optician: 'opticians', florist: 'florist', supermarket: 'supermarket', travel_agency: 'travelagent', hairdresser: 'haircutsstyling', massage: 'massagetherapy' };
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
const COMMERCIAL = /\b(apple|google|mapbox|tomtom|waze|bing|yandex|baidu|mapquest|navteq|here (maps|technologies|wego)|mazemap|pointr|locuslabs|mappedin)\b|gstatic|(^|\.)(here|apple|google)\.com/i;
/** The commercial map a source names, or null. Their maps cannot be copied, whatever license is claimed. */
export const forbiddenSource = s => { for (const k of ['name', 'attribution', 'url', 'note', 'license']) { const m = COMMERCIAL.exec(s?.[k] || ''); if (m) return m[0]; } return null; };

// ---- Levels ------------------------------------------------------------------------------------------------------
export const MAX_LEVEL = 200, MAX_FEATURES = 20000; // no venue comes near these; damaged files do
export const goodLevel = n => Number.isFinite(n) && Math.abs(n) <= MAX_LEVEL;
export const levelText = n => String(Object.is(n, -0) ? 0 : n);
/** How the iOS app labels a floor number: 3 → "3", -1 → "B1". A floor's sign starts as this. */
export const signOf = n => (n < 0 ? 'B' + levelText(-n) : levelText(n));
/** OSM's free-form `level` ("1", "0;1", "1-3", "-1--2", "0,5"), read the way the iOS app reads it. */
export function parseLevels(raw) {
  const out = new Set();
  for (const part of String(raw ?? '').split(';')) {
    const piece = part.trim(), commas = piece.split(',').map(s => s.trim());
    const list = commas.length > 1 && commas.every(s => /^[+-]?\d+$/.test(s)) && !(commas.length === 2 && commas[1] === '5');
    for (const item of list ? commas : [piece]) {
      const text = item.replace(',', '.');
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) { out.add(Number(text)); continue; }
      const m = /^([+-]?\d+(?:\.\d+)?)-([+-]?\d+(?:\.\d+)?)$/.exec(text);
      if (!m) continue;
      const lo = Math.min(+m[1], +m[2]), hi = Math.max(+m[1], +m[2]);
      if (hi - lo <= 60) for (let i = 0; i <= hi - lo; i++) out.add(lo + i);
    }
  }
  return [...out].filter(goodLevel).map(n => (n === 0 ? 0 : n)).sort((a, b) => a - b);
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
/** Features only on this floor; removing the floor removes them. */
export const onlyOnFloor = (doc, id) => doc.features.filter(f => f.floors.length === 1 && f.floors[0] === id);
export function removeFloor(doc, id) {
  const gone = onlyOnFloor(doc, id).map(f => f.id), next = removeFeatures(doc, gone);
  return { ...next, floors: next.floors.filter(f => f.id !== id), features: next.features.map(f => (f.floors.includes(id) ? { ...f, floors: f.floors.filter(x => x !== id) } : f)) };
}
export const floorsOf = (doc, f) => doc.floors.filter(x => f.floors.includes(x.id));

// ---- Features ----------------------------------------------------------------------------------------------------
export const makeFeature = (type, cat, geom, over = {}) => ({ id: uuid(), type, cat, sub: '', name: '', ref: '', floors: [], geom, src: 'osm', osm: null, ...over });
export const updateFeature = (doc, id, patch) => ({ ...doc, features: doc.features.map(f => (f.id === id ? { ...f, ...patch } : f)) });
export const addFeature = (doc, f) => ({ ...doc, features: [...doc.features, f] });
export function removeFeatures(doc, ids) {
  const set = new Set(ids);
  // Elements that came from a published cell are remembered, so an export takes them out of every cell they are in.
  const removed = doc.features.filter(f => set.has(f.id) && f.osm).map(f => f.osm);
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
    floors: [], features: [], removed: [], base: {}, extra: [],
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
  if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates) && g.coordinates.length) { const c = g.coordinates.map(rings); return c.every(Boolean) ? { type: 'MultiPolygon', coordinates: c } : null; }
  return null;
}
const shapeFits = f => (f.type === 'outline' || f.type === 'unit' ? polygonsOf(f.geom).length > 0 : f.type === 'place' ? f.geom.type === 'Point' : f.type === 'line' ? f.geom.type === 'LineString' : f.geom.type !== 'MultiPolygon');
export const IMDF_PROPS = ['restriction', 'accessibility', 'hours', 'phone', 'website'];
/** The IMDF details Studio has no field for, kept small and plain. */
export function cleanStd(s) {
  if (!s || typeof s !== 'object' || typeof s.cat !== 'string') return null;
  const out = { cat: s.cat };
  for (const k of ['unit', 'amenity', 'occupant', 'building']) if (typeof s[k] === 'string' && IMDF_CATEGORIES[k].has(s[k])) out[k] = s[k];
  const p = {}; for (const k of IMDF_PROPS) { const v = s.props?.[k]; if (typeof v === 'string' && v) p[k] = v.slice(0, 500); else if (k === 'accessibility' && Array.isArray(v) && v.length && v.every(x => typeof x === 'string')) p[k] = v.slice(0, 20); }
  if (Object.keys(p).length) out.props = p;
  return Object.keys(out).length > 1 ? out : null;
}
// IMDF records Studio has no tool for (doors, fixtures, walls…): the shape each must have, and the records it must name.
const RECORDS = { opening: 'LineString', detail: 'LineString', fixture: 'Polygon', kiosk: 'Polygon', section: 'Polygon', geofence: 'Polygon', unit: 'Polygon', footprint: 'Polygon', anchor: 'Point', relationship: null };
/** One of those records with everything unsafe or malformed gone, or null when it cannot be a valid record. */
export function cleanRecord(f, src) {
  if (!f || typeof f !== 'object' || !isUuid(f.id) || !Object.hasOwn(RECORDS, f.feature_type) || !f.properties || typeof f.properties !== 'object' || Array.isArray(f.properties)) return null;
  const type = f.feature_type, shape = RECORDS[type], geometry = shape ? cleanGeometry(f.geometry) : null, p = structuredClone(f.properties);
  if (shape && (!geometry || (shape === 'Polygon' ? !polygonsOf(geometry).length || ringProblem(geometry) : geometry.type !== shape))) return null;
  if (Object.hasOwn(IMDF_CATEGORIES, type) && !IMDF_CATEGORIES[type].has(p.category)) return null;
  const list = v => Array.isArray(v) && v.length > 0 && v.every(isUuid);
  if (['opening', 'detail', 'fixture', 'kiosk', 'section', 'unit'].includes(type) && !isUuid(p.level_id)) return null;
  if (type === 'anchor' && !isUuid(p.unit_id)) return null;
  if (type === 'footprint' && !list(p.building_ids)) return null;
  for (const k of ['anchor_id']) if (p[k] != null && !isUuid(p[k])) return null;
  if (type !== 'footprint') for (const k of ['building_ids', 'level_ids', 'parents']) if (p[k] != null && !list(p[k])) return null;
  if (type === 'relationship') {
    const end = e => e && typeof e === 'object' && isUuid(e.id) && typeof e.feature_type === 'string', free = /^traversal(\.|$)/.test(p.category);
    if (!['directed', 'undirected'].includes(p.direction) || (p.category === 'elevator' && p.direction !== 'undirected')) return null;
    if (p.intermediary != null && !(Array.isArray(p.intermediary) && p.intermediary.every(end))) return null;
    for (const k of ['origin', 'destination']) if (p[k] == null ? !free : !end(p[k])) return null;
  }
  for (const k of ['name', 'alt_name', 'short_name']) if (p[k] != null && (typeof p[k] !== 'object' || Array.isArray(p[k]) || !Object.keys(p[k]).length || Object.values(p[k]).some(v => typeof v !== 'string' || !v.trim()))) p[k] = null;
  if (p.display_point != null) { const g = cleanGeometry(p.display_point); p.display_point = g?.type === 'Point' ? g : null; }
  if (p.address_id != null) p.address_id = null; // addresses are not kept
  return { id: f.id, type: 'Feature', feature_type: type, geometry, properties: p, src };
}
/** The records a kept record names: [[id, feature type or null for any], ...]. */
export function recordLinks({ properties: p }) {
  const out = [], add = (v, t) => { for (const id of Array.isArray(v) ? v : v == null ? [] : [v]) out.push([id, t]); };
  add(p.level_id, 'level'); add(p.level_ids, 'level'); add(p.unit_id, 'unit'); add(p.anchor_id, 'anchor'); add(p.building_ids, 'building'); add(p.parents, null);
  for (const e of [p.origin, ...(p.intermediary || []), p.destination]) if (e) out.push([e.id, e.feature_type]);
  return out;
}
const uuids = o => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([k, v]) => k.length < 120 && isUuid(v))) : null);
export function readDoc(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== DOC_VERSION || !raw.venue || !Array.isArray(raw.features) || !Array.isArray(raw.floors)) throw new Error('This is not a Floor Plan Studio project, or it was made by a newer version.');
  const v = raw.venue, doc = newDoc({ short_name: text(v.short, 100), name: text(v.name, 300), kind: text(v.kind, 40), latitude: Number(v.lat), longitude: Number(v.lon), radius_m: Number(v.radius) });
  if (!doc.venue.short || !finite([doc.venue.lon, doc.venue.lat])) throw new Error('The project has no venue location.');
  doc.venue.category = Object.hasOwn(VENUE_CATEGORIES, v.category) ? v.category : '';
  for (const k of ADDRESS_FIELDS) doc.venue.address[k] = text(v.address?.[k], 200);
  if (isUuid(v.id)) doc.venue.id = v.id;
  if (raw.features.length > MAX_FEATURES || raw.floors.length > MAX_LEVEL) throw new Error('The project has more in it than any venue could. It is damaged.');
  const ids = new Set();
  for (const f of raw.floors) {
    if (!f || !isUuid(f.id) || ids.has(f.id) || !goodLevel(f.level) || !goodLevel(f.ordinal) || !Number.isInteger(f.ordinal)) throw new Error('A floor in the project is damaged.');
    ids.add(f.id); doc.floors.push({ id: f.id, level: f.level, ordinal: f.ordinal, short: text(f.short, 20), name: text(f.name, 100), ...(typeof f.sign0 === 'string' ? { sign0: f.sign0.slice(0, 20) } : {}), outdoor: f.outdoor === true, category: text(f.category, 40) || 'unspecified', ...(uuids(f.imdf) ? { imdf: uuids(f.imdf) } : {}) });
  }
  doc.floors.sort(byLevel);
  if (raw.sources && typeof raw.sources === 'object') for (const [k, s] of Object.entries(raw.sources)) if (/^[\w-]{1,60}$/.test(k) && s && typeof s === 'object') doc.sources[k] = Object.fromEntries(SOURCE_FIELDS.map(n => [n, text(s[n])]));
  const osm = o => (o && ['node', 'way', 'relation'].includes(o.type) && /^-?\d{1,19}$/.test(o.id) ? { type: o.type, id: String(o.id) } : null);
  const seen = new Set(); let dropped = 0;
  for (const f of raw.features) {
    const geom = cleanGeometry(f?.geom);
    const out = geom && { ...makeFeature(f.type, f.cat, geom), id: f.id, sub: text(f.sub, 60), name: text(f.name, 300), ref: text(f.ref, 60), floors: Array.isArray(f.floors) ? f.floors.filter(x => ids.has(x)) : [], src: Object.hasOwn(doc.sources, f.src) ? f.src : '', osm: osm(f.osm), ...(uuids(f.imdf) ? { imdf: uuids(f.imdf) } : {}), ...(cleanStd(f.std) ? { std: cleanStd(f.std) } : {}), ...(['up', 'down'].includes(f.dir) ? { dir: f.dir } : {}) };
    if (!out || !Object.hasOwn(TYPES, f.type) || !kindOf(out) || !shapeFits(out) || !isUuid(f.id) || seen.has(f.id)) { dropped++; continue; }
    seen.add(f.id); doc.features.push(out);
  }
  doc.removed = (Array.isArray(raw.removed) ? raw.removed : []).map(osm).filter(Boolean);
  if (raw.base && typeof raw.base === 'object') for (const [k, b] of Object.entries(raw.base)) if (/^-?\d+_-?\d+$/.test(k) && (b === null || typeof b === 'string')) doc.base[k] = b;
  for (const x of Array.isArray(raw.extra) ? raw.extra : []) {
    let src = x?.src; if (typeof src !== 'string' || !Object.hasOwn(doc.sources, src)) { src = 'kept'; doc.sources.kept ||= { name: '', license: '', attribution: '', url: '', collected: '', note: 'Records kept from an IMDF file' }; }
    const f = cleanRecord(x, src); if (f) doc.extra.push(f); else dropped++;
  }
  if (Object.hasOwn(doc.sources, raw.src)) doc.src = raw.src;
  return { doc, dropped };
}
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
