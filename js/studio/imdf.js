// OGC IMDF 1.0.0 (OGC 20-094) in and out. An IMDF venue has buildings, one Level per building and floor, and Units,
// Amenities and Occupants on those levels; Studio has floors shared by the whole venue. The `kova_studio` extension
// member on each record says which Studio feature it came from, so a Studio export reads back as the same features.
'use strict';
import { polygonsOf, runsOf, inGeometry, edgeDistance, insidePoint, centroid, covers, overlaps, hull, wind, areaM2, distance, same, round7, mapGeometry, bboxOf, boxesTouch, canon, coincide } from './geo.js';
import { CATEGORIES, SHOPS, VENUE_CATEGORIES, ADDRESS_FIELDS, SOURCE_FIELDS, stableUuid, freeKey, isUuid, shapeFits, makeFeature, makeFloor, orderFloors, cleanGeometry, floorsOf, labelOf, kindOf, signOf, levelFromSign, cleanStd, forbiddenSource, cleanRecord, MAX_TEXT, MAX_SIGN, recordLinks, goodLevel, goodOrdinal, tooMuch, EDITS, IMDF_PROPS as PROPS } from './model.js';
import { IMDF_CATEGORIES } from './imdf-categories.js';
import { settle, chosenSource, editedOf, placedOf, deletedOf } from './cells.js';

/** Records that must lie within the level they name, and those of which no two may share space. */
export const ON_LEVEL = new Set(['unit', 'opening', 'fixture', 'kiosk', 'section', 'detail']), NO_OVERLAP = new Set(['fixture', 'kiosk']);
/** The levels a section or geofence names. */
export const levelsNamed = f => [f.properties.level_id, ...(f.properties.level_ids || [])].filter(Boolean);
const shapeOf = geom => stableUuid(JSON.stringify(canon(mapGeometry(geom, p => p.map(round7))))).slice(0, 13); // tells whether another tool changed a shape
export const EXTENSION = 'imdf:extension:kova-maps:studio#1.0.0', EXT = 'kova_studio';
export const FEATURE_TYPES = ['address', 'venue', 'building', 'footprint', 'level', 'unit', 'amenity', 'anchor', 'occupant', 'relationship', 'opening', 'fixture', 'kiosk', 'section', 'geofence', 'detail'];
export const PROFILES = { ogc: 'OGC IMDF 1.0.0', kova: 'Kova importer (imdf_to_indoor.py)' };

const label = s => (s ? { en: s } : null);
const pointGeom = p => ({ type: 'Point', coordinates: p.map(round7) });
const smallest = units => units.reduce((a, b) => (!a || b.area < a.area ? b : a), null);
const sizeOf = g => polygonsOf(g).reduce((n, p) => n + areaM2(p[0]), 0);

// The standard category of a feature's pin, and of its tenant, before anything an imported file said more exactly.
const amenityOf = f => (f.type === 'connector' ? f.cat : kindOf(f).amenity || (kindOf(f).unit === 'foodservice' ? 'foodservice' : 'service'));
const occupantOf = f => (f.cat === 'shop' ? SHOPS[f.sub] || (IMDF_CATEGORIES.occupant.has(f.sub) ? f.sub : 'shopping') : kindOf(f).occupant);

const names = f => { const name = f.cat === 'gate' ? f.ref || f.name : f.name || f.ref, other = f.cat === 'gate' ? f.name : f.ref; return { name: label(name), alt_name: name && other && other !== name ? label(other) : null }; };
const std = (f, kind, fallback) => (f.std?.cat === f.cat && f.std[kind] && IMDF_CATEGORIES[kind].has(f.std[kind]) ? f.std[kind] : fallback);
const extra = (f, ...keys) => Object.fromEntries(keys.map(k => [k, f.std?.cat === f.cat ? f.std.props?.[k] ?? null : null]));
/** The Amenity or Occupant a feature makes, or null when it is only a Unit: { type, properties }. */
function pinOf(f) {
  const k = kindOf(f), as = f.std?.cat === f.cat ? f.std.as : null, business = !!f.name && (as ? as === 'occupant' : !!k.occupant);
  if (f.type === 'unit' && !k.amenity && !business && as !== 'amenity') return null;
  return business ? { type: 'occupant', properties: { category: std(f, 'occupant', occupantOf(f)), name: label(f.name), ...extra(f, 'phone', 'website', 'hours') } }
    : { type: 'amenity', properties: { category: std(f, 'amenity', amenityOf(f)), ...extra(f, 'accessibility'), ...names(f), ...extra(f, 'phone', 'website', 'hours') } };
}

// Whether a place drawn inside a room of its kind is the room's own pin, and not another shop or gate in there.
const called = f => { const s = (f.cat === 'gate' ? f.ref || f.name : f.name || f.ref).trim().toLowerCase(); return f.cat === 'gate' ? s.replace(/^gate\s+/, '') : s; };
const sameOne = (room, place, business) => called(room) === called(place) || (!business && (!called(room) || !called(place)));

/** Builds the IMDF records of a document: { data: { venue: [...], ... }, notes: [{ code, text, ids, floor }] }.
 *  Nothing is invented to fill a gap: what cannot be placed is left out and named in `notes`. */
export function buildImdf(doc, { profile = 'ogc' } = {}) {
  const kova = profile === 'kova', data = Object.fromEntries(FEATURE_TYPES.map(t => [t, []])), notes = [], note = (code, text, ids = [], floor) => notes.push({ code, text, ids, floor });
  const taken = new Set();
  const idFor = (owner, key, ...parts) => { let id = owner?.imdf?.[key] || stableUuid(doc.venue.id, key, ...parts); while (taken.has(id)) id = stableUuid(id); taken.add(id); return id; };
  const put = (type, id, geometry, properties, ext) => { const f = { id, type: 'Feature', feature_type: type, geometry, properties, ...(ext ? { [EXT]: ext } : {}) }; data[type].push(f); return f; };
  // The floors each feature really gets a record on. Filled in below, after the records that show it.
  const wrote = new Map(), floorsIn = f => { if (!wrote.has(f.id)) wrote.set(f.id, []); return wrote.get(f.id); };
  const extOf = (f, more) => {
    const s = doc.sources[f.src], e = { id: f.id, type: f.type, cat: f.cat };
    for (const k of ['sub', 'name', 'ref', 'dir', 'std']) if (f[k]) e[k] = f[k];
    if (f.nopin) e.nopin = f.nopin; if (f.pinless) e.pinless = true;
    if (f.osm) e.osm = f.osm.type + '/' + f.osm.id; else if (f.from) e.from = f.from.type + '/' + f.from.id;
    if ((f.osm || f.from) && chosenSource(doc, f)) e.chosen = true;
    // What was changed by hand, so that everything else can be read from the published cells again; and what the file says now.
    const edited = f.osm && editedOf(doc, f); if (edited) { e.edited = edited; e.shape = shapeOf(f.geom); if (f.type !== 'outline') e.floors = floorsIn(f); const placed = placedOf(doc, f); if (placed) e.placed = placed; }
    e.source = s ? Object.fromEntries(SOURCE_FIELDS.filter(k => s[k]).map(k => [k, s[k]])) : {};
    return { ...e, ...more };
  };

  // Address and venue. The venue's shape is worked out last, from everything inside it.
  const addressId = idFor(null, 'address'), a = doc.venue.address;
  put('address', addressId, null, { address: a.address || null, unit: null, locality: a.locality || null, province: a.province || null, country: a.country || null, postal_code: a.postal_code || null, postal_code_ext: null, postal_code_vanity: null });

  // Rooms, areas and drawn connectors, sorted into the building that holds them.
  const outlines = doc.features.filter(f => f.type === 'outline'), groups = new Map();
  const homeOf = geom => {
    const p = polygonsOf(geom).length ? insidePoint(geom) : centroid(geom), inside = outlines.filter(o => inGeometry(p, o.geom));
    if (inside.length) return inside.reduce((x, y) => (sizeOf(y.geom) < sizeOf(x.geom) ? y : x));
    return outlines.map(o => ({ o, d: edgeDistance(p, o.geom) })).filter(x => x.d <= 5).sort((x, y) => x.d - y.d)[0]?.o || null;
  };
  const unitsOn = new Map(doc.floors.map(f => [f.id, []])), unitOf = new Map();
  const lost = new Map(), lose = (f, why) => { const k = why + '|' + f.type; if (!lost.has(k)) lost.set(k, { why, type: f.type, ids: [] }); lost.get(k).ids.push(f.id); };
  for (const f of doc.features) {
    if (f.type === 'outline') continue;
    if (f.type === 'line') { lose(f, 'line'); continue; }
    if (!f.floors.length) { lose(f, 'floor'); continue; }
    if (!polygonsOf(f.geom).length) continue;
    const home = homeOf(f.geom), area = sizeOf(f.geom), k = kindOf(f);
    for (const floor of floorsOf(doc, f)) {
      const gk = (home?.id || '') + '|' + floor.id;
      if (!groups.has(gk)) groups.set(gk, { home, floor, units: [] });
      const u = { f, floor, home, area, geom: f.geom, id: idFor(f, 'u/' + floor.id, f.id, floor.id), category: std(f, 'unit', k.unit) };
      groups.get(gk).units.push(u); floorsIn(f).push(floor.id); unitsOn.get(floor.id).push(u); unitOf.set(f.id + '|' + floor.id, u);
    }
  }

  const buildings = outlines.filter(o => [...groups.values()].some(g => g.home === o)), bare = outlines.filter(o => !buildings.includes(o));
  if (bare.length) note('empty-building', `${bare.length} ${bare.length === 1 ? 'building has' : 'buildings have'} no rooms or areas on any floor, so IMDF leaves ${bare.length === 1 ? 'it' : 'them'} out.`, bare.map(o => o.id));
  const buildingId = new Map();
  for (const o of buildings) {
    const id = idFor(o, 'b', o.id); buildingId.set(o.id, id);
    const category = std(o, 'building', o.cat === 'station' ? 'transit.train' : 'unspecified');
    put('building', id, null, { category, restriction: extra(o, 'restriction').restriction, ...names(o), display_point: pointGeom(insidePoint(o.geom)), address_id: addressId }, extOf(o));
    put('footprint', idFor(o, 'f', o.id), wind(o.geom), { category: 'ground', name: null, building_ids: [id] }, extOf(o));
  }
  // One level per building and floor; anything outside every building goes on an outdoor level of its own.
  const levelGeoms = [];
  for (const { home, floor, units } of [...groups.values()].sort((x, y) => x.floor.level - y.floor.level)) {
    const shapes = units.map(u => u.geom); let geom;
    if (home && shapes.every(g => covers(home.geom, g))) geom = home.geom;
    else if (home) { geom = { type: 'Polygon', coordinates: [hull([...runsOf(home.geom), ...shapes.flatMap(runsOf)].flat())] }; note('level-grown', `Floor ${floor.short} of ${labelOf(home)} reaches past the building outline, so its IMDF level is a simple shape around both.`, units.filter(u => !covers(home.geom, u.geom)).map(u => u.f.id), floor.id); }
    else geom = shapes.length === 1 ? shapes[0] : shapes.some((g, i) => shapes.slice(i + 1).some(h => overlaps(g, h, 0) || edgeTouch(g, h))) ? { type: 'Polygon', coordinates: [hull(shapes.flatMap(runsOf).flat())] } : { type: 'MultiPolygon', coordinates: shapes.flatMap(polygonsOf) };
    const id = idFor(floor, 'l/' + (home?.id || ''), home?.id || '', floor.id);
    levelGeoms.push(geom);
    put('level', id, wind(geom), {
      category: IMDF_CATEGORIES.level.has(floor.category) ? floor.category : 'unspecified', restriction: null, outdoor: !home || floor.outdoor, ordinal: floor.ordinal,
      name: label(floor.name || 'Floor ' + (floor.short || signOf(floor.level))), short_name: label(floor.short || signOf(floor.level)), display_point: pointGeom(insidePoint(geom)), address_id: null, building_ids: home ? [buildingId.get(home.id)] : null,
    }, { id: floor.id, type: 'floor', level: floor.level, name: floor.name, ...(floor.level0 === undefined ? {} : { level0: floor.level0, sign0: floor.sign0, ...(floor.own ? { own: true } : {}) }), ...(home ? { building: home.id } : {}) });
    for (const u of units) { u.level = id; u.rec = put('unit', u.id, wind(u.geom), { category: u.category, ...extra(u.f, 'restriction', 'accessibility'), ...names(u.f), display_point: pointGeom(insidePoint(u.geom)), level_id: id }, extOf(u.f)); }
  }

  // Points: amenities for services and gates, occupants (on an anchor) for named shops and food.
  const spots = [];
  for (const f of doc.features) {
    if (f.type === 'outline' || f.type === 'line' || !f.floors.length) continue;
    const drawn = polygonsOf(f.geom).length > 0, k = kindOf(f), pin = pinOf(f), business = pin?.type === 'occupant';
    let category = amenityOf(f);
    if (drawn) { // a room that is itself the service also gets the pin, unless a place of the same kind is drawn in it
      if (!pin) continue;
      if (kova && !['gate', 'checkpoint', 'information'].includes(f.cat) && !business) continue;
    }
    category = std(f, 'amenity', category);
    if (kova && k.kovaAmenity) category = k.kovaAmenity;
    const at = drawn ? insidePoint(f.geom) : f.geom.type === 'Point' ? f.geom.coordinates : f.geom.coordinates[Math.floor((f.geom.coordinates.length - 1) / 2)];
    for (const floor of floorsOf(doc, f)) {
      let unit;
      if (drawn && (f.pinless || f.nopin?.includes(floor.id))) continue; // another tool made this room's pin something else, kept as a place of its own
      if (drawn) { unit = unitOf.get(f.id + '|' + floor.id); if (doc.features.some(p => p !== f && p.type === 'place' && p.cat === f.cat && p.floors.includes(floor.id) && sameOne(f, p, business) && inGeometry(p.geom.coordinates, f.geom))) continue; }
      else {
        const on = unitsOn.get(floor.id); unit = on.find(u => u.id === f.imdf?.['in/' + floor.id] && inGeometry(at, u.geom)) || smallest(on.filter(u => inGeometry(at, u.geom))); // the room a file named, while it is still there
        if (!unit && !business) unit = on.map(u => ({ u, d: edgeDistance(at, u.geom) })).filter(x => x.d <= 1.5).sort((x, y) => x.d - y.d)[0]?.u;
        if (!unit) { note('no-unit', `${labelOf(f)} has no room or area under it on floor ${floor.short}, so IMDF leaves it out there.`, [f.id], floor.id); continue; }
      }
      if (!drawn) floorsIn(f).push(floor.id);
      spots.push({ f, floor, unit, at, business, category, drawn });
    }
  }
  const times = new Map(); for (const s of spots) times.set(s.f.id, (times.get(s.f.id) || 0) + 1);
  for (const { f, floor, unit, at, business, category, drawn } of spots) {
    const correlation_id = times.get(f.id) > 1 ? f.imdf?.c || stableUuid(doc.venue.id, 'c', f.id) : null, line = f.geom.type === 'LineString' ? { line: f.geom.coordinates } : {};
    const ext = extOf(f, { ...(drawn ? { derived: true } : {}), ...line });
    if (business) {
      const anchor = idFor(f, 'n/' + floor.id, f.id, floor.id);
      put('anchor', anchor, pointGeom(at), { address_id: null, unit_id: unit.id }, ext);
      put('occupant', idFor(f, 'o/' + floor.id, f.id, floor.id), null, { ...pinOf(f).properties, validity: null, anchor_id: anchor, correlation_id }, ext);
    } else put('amenity', idFor(f, 'a/' + floor.id, f.id, floor.id), pointGeom(at), { ...pinOf(f).properties, category, unit_ids: [unit.id], address_id: null, correlation_id }, ext);
  }

  // Connectors that are drawn as areas and serve two or more floors link the spaces they open into.
  for (const f of doc.features) {
    if (f.type !== 'connector' || !polygonsOf(f.geom).length) continue;
    const mine = floorsOf(doc, f).map(x => unitOf.get(f.id + '|' + x.id)).filter(Boolean);
    if (mine.length < 2) continue;
    const c = insidePoint(f.geom), into = u => smallest(unitsOn.get(u.floor.id).filter(o => o.f.type !== 'connector' && inGeometry(c, o.geom))) || smallest(unitsOn.get(u.floor.id).filter(o => o.f.type !== 'connector' && overlaps(o.geom, f.geom, 0)));
    let from = into(mine[0]), to = into(mine.at(-1));
    if (!from || !to) { note('no-landing', `${labelOf(f)} opens into no room or area on floor ${(from ? mine.at(-1) : mine[0]).floor.short}, so IMDF gets no link between its floors.`, [f.id], (from ? mine.at(-1) : mine[0]).floor.id); continue; }
    const dir = f.cat === 'elevator' ? '' : f.dir; if (dir === 'down') [from, to] = [to, from];
    const ref = u => ({ id: u.id, feature_type: 'unit' });
    put('relationship', idFor(f, 'r', f.id), null, { category: f.cat, direction: dir ? 'directed' : 'undirected', origin: ref(from), intermediary: (dir === 'down' ? [...mine].reverse() : mine).map(ref), destination: ref(to), hours: null }, extOf(f));
  }

  // Records Studio cannot edit go back in while everything they name is still in the file.
  // Their floor's shape follows the building here, so each is checked against it again; two of a kind may not share space.
  let kept = doc.extra.filter(x => !taken.has(x.id)); const fits = new Map(), onFloor = (x, level) => { if (!fits.has(x)) fits.set(x, covers(level.geometry, x.geometry, .1)); return fits.get(x); };
  const sift = () => { for (let n = -1; n !== kept.length;) {
    n = kept.length; const there = new Map([...Object.values(data).flat(), ...kept].map(f => [f.id, f]));
    kept = kept.filter(x => recordLinks(x).every(([id, t]) => there.has(id) && (!t || there.get(id).feature_type === t)) && (!ON_LEVEL.has(x.feature_type) || !x.properties.level_id || onFloor(x, there.get(x.properties.level_id))) && (x.feature_type !== 'anchor' || covers(there.get(x.properties.unit_id).geometry, x.geometry, .05)));
  } };
  sift();
  const solid = new Map(), over = new Set(), isRoom = x => data.unit.some(u => u.properties.level_id === x.properties.level_id && coincide(u.geometry, x.geometry));
  for (const x of kept) if (NO_OVERLAP.has(x.feature_type)) { const k = x.feature_type + x.properties.level_id, b = bboxOf(x.geometry), those = solid.get(k) || []; if (isRoom(x) || those.some(o => boxesTouch(o.b, b) && overlaps(o.g, x.geometry, .1))) over.add(x); else solid.set(k, [...those, { g: x.geometry, b }]); }
  for (const x of kept) if (x.feature_type === 'footprint' && x.properties.category === 'aerial') { const those = solid.get('aerial') || []; if (those.some(g => covers(g, x.geometry, 0) || covers(x.geometry, g, 0))) over.add(x); else solid.set('aerial', [...those, x.geometry]); }
  if (over.size) { kept = kept.filter(x => !over.has(x)); sift(); }
  // One thing on several floors: a record whose partners are gone, or on its own floor, stands alone.
  const linked = new Map(), alone = new Set(); for (const x of kept) if (x.properties.correlation_id) { const k = x.feature_type + x.properties.correlation_id; linked.set(k, [...(linked.get(k) || []), x]); }
  for (const xs of linked.values()) { const on = new Set(), good = xs.filter(x => { const ls = levelsNamed(x); if (ls.some(l => on.has(l))) return false; ls.forEach(l => on.add(l)); return true; }); for (const x of xs) if (good.length < 2 || !good.includes(x)) alone.add(x); }
  if (alone.size) { kept = kept.map(x => (alone.has(x) ? { ...x, properties: { ...x.properties, correlation_id: null } } : x)); note('kept-alone', `${alone.size} ${alone.size === 1 ? 'record' : 'records'} kept from an IMDF file no longer ${alone.size === 1 ? 'has its' : 'have their'} counterpart on another floor, so IMDF does not link ${alone.size === 1 ? 'it' : 'them'} to one.`); }
  for (const { src, ...x } of kept) { const s = doc.sources[src]; taken.add(x.id); data[x.feature_type].push({ ...x, [EXT]: { type: 'record', source: s ? Object.fromEntries(SOURCE_FIELDS.filter(k => s[k]).map(k => [k, s[k]])) : {} } }); }
  const out = doc.extra.length - kept.length;
  if (out) note('kept-out', `${out} ${out === 1 ? 'record' : 'records'} kept from an IMDF file ${out === 1 ? 'belongs' : 'belong'} to floors, buildings or rooms that are no longer drawn, or ${out === 1 ? 'reaches' : 'reach'} outside ${out === 1 ? 'its' : 'their'} floor or over a room or another of the same kind, so IMDF leaves ${out === 1 ? 'it' : 'them'} out.`);
  for (const { why, type, ids } of lost.values()) {
    const n = ids.length, what = `${n} ${type === 'line' ? (n === 1 ? 'path or wall' : 'paths and walls') : type === 'connector' ? (n === 1 ? 'connector' : 'connectors') : type === 'unit' ? (n === 1 ? 'room or area' : 'rooms and areas') : n === 1 ? 'place' : 'places'}`;
    note(why === 'line' ? 'line' : 'no-floor', why === 'line' ? `${what} ${n === 1 ? 'is a line' : 'are lines'}. IMDF has no place for ${n === 1 ? 'it' : 'them'}; cell files keep ${n === 1 ? 'it' : 'them'}.` : `${what} ${n === 1 ? 'has' : 'have'} no floor, so IMDF leaves ${n === 1 ? 'it' : 'them'} out.`, ids);
  }
  const all = FEATURE_TYPES.flatMap(t => data[t]).map(f => f.geometry).filter(Boolean).flatMap(runsOf).flat(), ring = all.length ? hull(all, 10) : null;
  const venueGeom = ring && { type: 'Polygon', coordinates: [ring] };
  const shown = new Set(data.level.map(l => l[EXT].id)), bareFloors = doc.floors.filter(f => !shown.has(f.id)).map(({ imdf, given, ...f }) => f); // floors without a room have no Level
  const gone = deletedOf(doc); // published elements and floors this draft takes away
  put('venue', isUuid(doc.venue.id) ? doc.venue.id : idFor(null, 'venue'), venueGeom, { category: doc.venue.category || null, restriction: null, name: label(doc.venue.name), alt_name: doc.venue.short && doc.venue.short !== doc.venue.name ? label(doc.venue.short) : null, hours: null, phone: null, website: null, display_point: venueGeom && pointGeom(insidePoint(venueGeom)), address_id: addressId }, { type: 'venue', short: doc.venue.short, ...(bareFloors.length ? { floors: bareFloors } : {}), ...(gone.length ? { removed: gone } : {}), ...(doc.razed?.length ? { razed: doc.razed } : {}) });
  return { data, notes, profile };
}
const edgeTouch = (a, b) => runsOf(a).flat().some(p => runsOf(b).some(r => r.some(q => same(p, q))) || edgeDistance(p, b) < 1e-3) || runsOf(b).flat().some(p => edgeDistance(p, a) < 1e-3);

const ALWAYS = new Set(['address', 'venue', 'building', 'footprint', 'level', 'unit']);
/** The files of an IMDF archive, manifest first: [{ name, text }]. `created` is an ISO 8601 date-time. */
export function imdfFiles({ data }, created) {
  const manifest = { version: '1.0.0', created, generated_by: 'Kova Tower Floor Plan Studio', language: 'en', extensions: [EXTENSION] };
  return [{ name: 'manifest.json', text: JSON.stringify(manifest, null, 2) + '\n' }, ...FEATURE_TYPES.filter(t => ALWAYS.has(t) || data[t].length).map(t => ({ name: t + '.geojson', text: JSON.stringify({ type: 'FeatureCollection', name: t, features: data[t] }) + '\n' }))];
}
/** The same archive as one JSON file, for tools and diffs. */
export const imdfJson = (built, created) => JSON.stringify({ manifest: JSON.parse(imdfFiles(built, created)[0].text), ...Object.fromEntries(FEATURE_TYPES.filter(t => ALWAYS.has(t) || built.data[t].length).map(t => [t, { type: 'FeatureCollection', features: built.data[t] }])) }, null, 1) + '\n';

// ---- Reading ---------------------------------------------------------------------------------------------------------
const UNIT_TO = Object.assign(Object.create(null), { walkway: 'corridor', corridor: 'corridor', 'walkway.island': 'corridor', unspecified: 'area', unenclosedarea: 'area', lobby: 'area', waitingroom: 'area', platform: 'area', terrace: 'area', nonpublic: 'restricted', privatelounge: 'lounge', lounge: 'lounge', foodservice: 'restaurant', restroom: 'restroom', 'restroom.female': 'restroom_female', 'restroom.male': 'restroom_male', parking: 'parking', gate: 'gate' });
const UNIT_KEEP = new Set(['brick', 'column', 'concrete', 'drywall', 'glass', 'structure', 'wood', 'wall', 'opentobelow', 'vegetation', 'movingwalkway', 'ramp', 'road', 'footbridge']);
const VERTICAL = Object.assign(Object.create(null), { elevator: 'elevator', escalator: 'escalator', stairs: 'stairs', steps: 'stairs' });
const AMENITY_TO = [['boardinggate', 'gate'], ['gate', 'gate'], ['security.checkpoint', 'checkpoint'], ['security', 'checkpoint'], ['baggageclaim', 'baggage'], ['baggagecarousel', 'baggage'], ['checkin', 'checkin'], ['privatelounge', 'lounge'], ['restroom.female', 'restroom_female'], ['restroom.male', 'restroom_male'], ['restroom', 'restroom'], ['information', 'information'], ['atm', 'atm'], ['taxi', 'taxi'], ['bus', 'bus'], ['rideshare', 'pickup'], ['carrental', 'car_rental'], ['transit', 'rail'], ['rail', 'rail'], ['parking', 'parking'], ['foodservice', 'restaurant'], ['eatingdrinking', 'restaurant']];
const OCCUPANT_TO = [['fastfood', 'fast_food'], ['cafe', 'cafe'], ['coffee', 'cafe'], ['bar', 'bar'], ['bank', 'bank'], ['pharmacy', 'pharmacy'], ['restaurant', 'restaurant'], ['foodcourt', 'fast_food'], ['carrental', 'car_rental']];
const under = (list, cat) => list.find(([k]) => cat === k || cat.startsWith(k + '.'))?.[1];
const SHOP_OF = Object.assign(Object.create(null), Object.fromEntries(Object.entries(SHOPS).map(([k, v]) => [v, k])));
const nameOf = v => { if (typeof v === 'string') return v; if (!v || typeof v !== 'object') return ''; const s = v.en ?? v['en-US'] ?? Object.values(v)[0]; return typeof s === 'string' ? s : ''; };

// Reference lists that are not lists are nothing to refer to. A link's list of stops is left for cleanRecord to refuse.
const tidy = f => { const p = { ...f.properties }; for (const k of ['unit_ids', 'building_ids', 'level_ids']) if (p[k] != null && !Array.isArray(p[k])) p[k] = null; if (p.category != null && typeof p.category !== 'string') p.category = ''; return { ...f, properties: p }; };
/** Collections from archive files or one JSON file: { data, manifest }. */
export function readImdf(files) {
  const data = Object.fromEntries(FEATURE_TYPES.map(t => [t, []])); let manifest = null, found = false, unknown = 0;
  const add = (c, name) => { const list = Array.isArray(c) ? c : c?.type === 'Feature' ? [c] : c?.features ?? []; if (!Array.isArray(list)) throw new Error('This IMDF file is damaged: its features are not a list.');
    for (const f of list) {
      const t = f?.feature_type || f?.properties?.feature_type; if (!FEATURE_TYPES.includes(t)) { unknown++; continue; }
      // A record that cannot be told from others would be lost without a word, so the file is not opened.
      const who = nameOf(f.properties?.name).slice(0, 80); if (typeof f.id !== 'string' || !f.id) throw new Error(`${name} has ${t === 'address' || t === 'amenity' || t === 'anchor' || t === 'occupant' || t === 'opening' ? 'an' : 'a'} ${t}${who ? ` ("${who}")` : ''} without an ID. IMDF needs one on every record. Nothing was added.`);
      if (!f.properties || typeof f.properties !== 'object') throw new Error(`${name} has a ${t} without properties, so it is damaged. Nothing was added.`);
      data[t].push(tidy(f)); found = true;
    } };
  for (const { name, text } of files) {
    let json; try { json = JSON.parse(text); } catch { throw new Error(`${name} is not valid JSON.`); }
    if (/(^|\/)manifest\.json$/i.test(name)) { manifest = json; continue; }
    if (json?.type === 'FeatureCollection' || json?.type === 'Feature' || Array.isArray(json)) { add(json, name); continue; }
    if (json?.manifest) manifest = json.manifest;
    for (const t of FEATURE_TYPES) if (json && Object.hasOwn(json, t)) add(json[t], name);
  }
  if (!found) throw new Error('No IMDF features were found in this file.');
  if (manifest && manifest.version !== '1.0.0') throw new Error(`This archive is IMDF ${manifest.version}. Studio reads IMDF 1.0.0.`);
  return { data, manifest, unknown };
}

/** What an export would write differently from the file it was read from, in words, or ''. Studio redraws some of IMDF
 *  (levels, label points, links); this is how a person learns that a change made elsewhere did not carry over. */
function differences(data, made, before) {
  const now = new Map(Object.values(made).flat().map(f => [f.id, f])), found = new Map(), credits = new Map();
  const WORD = { display_point: 'label point', unit_ids: 'room', unit_id: 'room', level_id: 'level', building_ids: 'building', alt_name: 'second name', short_name: 'sign', address_id: 'address' };
  const add = (type, what) => { const k = type + '|' + what; found.set(k, (found.get(k) || 0) + 1); };
  const flat = v => (v == null || v === '' || (Array.isArray(v) && !v.length) ? 'null' : JSON.stringify(v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v).sort((a, b) => (a[0] < b[0] ? -1 : 1)) : v));
  // Tower has a venue record of its own, so of the file's venue and address only what it says and the export would not counts.
  const venue = data.venue[0], home = venue?.properties.address_id, homes = { venue: [venue, made.venue[0]], address: [data.address.find(f => f.id === home), made.address[0]] };
  const place = (f, id) => (id === (f ? home : made.address[0].id) ? 'home' : id);
  const credit = f => { const s = f[EXT]?.source; return s && typeof s === 'object' ? JSON.stringify(SOURCE_FIELDS.map(k => (typeof s[k] === 'string' ? s[k] : ''))) : null; };
  for (const [t, [f, g]] of Object.entries(homes)) if (f) { for (const k in f.properties) if (k !== 'address_id' && flat(f.properties[k]) !== 'null' && flat(f.properties[k]) !== flat(g.properties[k])) { if (k !== 'display_point' || !before.size) add(t, WORD[k] || k.replace(/_/g, ' ')); }
    if (t === 'venue' && !before.size && JSON.stringify(cleanGeometry(f.geometry)) !== JSON.stringify(cleanGeometry(g.geometry))) add(t, 'shape'); }
  for (const f of data.address) if (f.id !== home) add('address', 'left out');
  for (const t of FEATURE_TYPES) if (t !== 'venue' && t !== 'address') for (const f of data[t]) {
    const g = now.get(f.id); if (!g) { add(t, 'left out'); continue; }
    const a = cleanGeometry(f.geometry), b = cleanGeometry(g.geometry); if (JSON.stringify(a && wind(a)) !== JSON.stringify(b && wind(b))) add(t, 'shape');
    if (credit(f) && credit(f) !== credit(g)) credits.set(f[EXT].source.name || 'an unnamed source', (credits.get(f[EXT].source.name || 'an unnamed source') || 0) + 1);
    if (f.properties.address_id != null && place(true, f.properties.address_id) !== place(false, g.properties.address_id)) add(t, 'address');
    for (const k of new Set([...Object.keys(f.properties), ...Object.keys(g.properties)])) if (k !== 'address_id' && flat(f.properties[k]) !== flat(g.properties[k]) && !(k === 'category' && f.properties[k] === 'gate')) add(t, WORD[k] || k.replace(/_/g, ' '));
  }
  const had = new Set(FEATURE_TYPES.flatMap(t => data[t]).map(f => f.id).concat([...before])); for (const [t, list] of Object.entries(made)) if (t !== 'venue' && t !== 'address') for (const g of list) if (!had.has(g.id)) add(t, 'added');
  const NAMES = { address: 'addresses', amenity: 'amenities', building: 'buildings', relationship: 'links between floors' };
  const list = [...found].map(([k, n]) => { const [t, what] = k.split('|'); return `${n} ${n === 1 ? (t === 'relationship' ? 'link between floors' : t) : NAMES[t] || t + 's'} (${what})`; });
  // Who made something matters more than a changed detail, so it is never at the end of a long list.
  return [...(credits.size ? [`${[...credits.values()].reduce((a, b) => a + b)} ${credits.size === 1 && [...credits.values()][0] === 1 ? 'record' : 'records'} would name another source than now: ${[...credits].map(([who, n]) => `"${String(who).slice(0, 80)}" (${n})`).join(', ')}. Change it under Sources if that is wrong.`] : []), ...(found.size ? [`Exported again, this file would not be quite the same: ${list.slice(0, 40).join(', ')}${found.size > 40 ? ' and more' : ''}.`] : [])];
}
/** Adds an IMDF archive to a document: { doc, added, skipped, notes }. Records already in the draft are left alone. */
export function importImdf(doc, { data, unknown = 0 }, fileName = 'IMDF file') {
  const notes = [], features = [], sources = { ...doc.sources }, extras = [...doc.extra], haveExtra = new Set(extras.map(x => x.id)); let damaged = 0;
  const keep = f => { if (haveExtra.has(f.id)) return; const x = cleanRecord(f, sourceKey(f[EXT])); if (!x) { damaged++; return; } haveExtra.add(x.id); extras.push(x); };
  for (const f of FEATURE_TYPES.flatMap(t => data[t])) { const who = f[EXT] && typeof f[EXT] === 'object' && forbiddenSource(f[EXT].source); if (who) throw new Error(`This file says some of it comes from ${who}, whose maps are copyrighted and must not be copied. Nothing was added.`); }
  const mineOf = f => (f[EXT] && typeof f[EXT] === 'object' && isUuid(f[EXT].id) ? f[EXT] : null);
  const byId = new Map(FEATURE_TYPES.flatMap(t => data[t]).map(f => [f.id, f]));
  const uuidMap = (...pairs) => Object.fromEntries(pairs.filter(p => isUuid(p[1])));

  // Floors: levels of the same ordinal are one floor. A Studio export says its own floor number; elsewhere the signs are
  // used when they rise with the ordinals, else the ordinals themselves (what imdf_to_indoor.py does).
  const levels = data.level.filter(l => goodOrdinal(l.properties.ordinal)), rows = new Map();
  if (levels.length < data.level.length) notes.push(`${data.level.length - levels.length} levels have no usable whole-number ordinal and were skipped.`);
  for (const l of levels) { const o = l.properties.ordinal; if (!rows.has(o)) rows.set(o, []); rows.get(o).push(l); }
  const ords = [...rows.keys()].sort((a, b) => a - b), shortOf = l => nameOf(l.properties.short_name).trim(), numbers = ords.map(o => { const e = rows.get(o).map(mineOf).find(x => goodLevel(x?.level)); return e ? e.level : levelFromSign(shortOf(rows.get(o)[0])); });
  const rising = numbers.every((n, i) => goodLevel(n) && (i === 0 || n > numbers[i - 1]));
  if (!rising && ords.length) notes.push('The floor signs do not give a clear order, so floors use the IMDF ordinals as their numbers. Check them in the floor list.');
  let floors = [...doc.floors]; const floorOfLevel = new Map(), floorNow = new Map();
  const publishedAs = x => (typeof x?.sign0 === 'string' && goodLevel(x.level0) && !floors.some(f => f.level0 === x.level0) ? { level0: x.level0, sign0: x.sign0.slice(0, MAX_SIGN), given: true, ...(x.own === true ? { own: true } : {}) } : {});
  ords.forEach((o, i) => {
    const ls = rows.get(o), level = rising ? numbers[i] : o, ext = ls.map(mineOf).find(Boolean), l = ls[0].properties;
    let floor = floors.find(f => f.level === level);
    if (!floor) {
      const long = nameOf(l.name), short = shortOf(ls[0]) || signOf(level);
      let id = ext ? ext.id : stableUuid('imdf-floor', ls[0].id); while (floors.some(f => f.id === id)) id = stableUuid(id);
      floor = makeFloor(level, { id, ordinal: o, short: short.slice(0, MAX_SIGN), name: (ext && typeof ext.name === 'string' ? ext.name : long).slice(0, MAX_TEXT), outdoor: ls.every(x => x.properties.outdoor === true && x.properties.building_ids?.length), category: IMDF_CATEGORIES.level.has(l.category) ? l.category : 'unspecified',
        ...publishedAs(ext) });
      floors.push(floor);
    }
    for (const x of ls) { floorOfLevel.set(x.id, floor.id); if (mineOf(x)) floorNow.set(mineOf(x).id, floor.id); }
    const open = ls.find(x => !x.properties.building_ids?.length && isUuid(x.id)); if (open && !floor.imdf?.['l/']) floors = floors.map(f => (f === floor ? { ...f, imdf: { ...f.imdf, 'l/': open.id } } : f)); // the level outside every building
  });

  // Floors the file has no Level for, because nothing on them has a room.
  const bareFloors = data.venue[0]?.[EXT]?.floors; if (rising || !ords.length) for (const x of (Array.isArray(bareFloors) ? bareFloors : []).slice(0, 200)) {
    if (!isUuid(x?.id) || !goodLevel(x.level) || !goodOrdinal(x.ordinal) || typeof x.short !== 'string') continue;
    const at = floors.find(f => f.level === x.level || f.id === x.id); if (at) { if (!floorNow.has(x.id)) floorNow.set(x.id, at.id); continue; }
    floors.push(makeFloor(x.level, { id: x.id, ordinal: x.ordinal, short: x.short.slice(0, MAX_SIGN), name: typeof x.name === 'string' ? x.name.slice(0, MAX_TEXT) : '', outdoor: x.outdoor === true, category: IMDF_CATEGORIES.level.has(x.category) ? x.category : 'unspecified', ...publishedAs(x) })); floorNow.set(x.id, x.id);
  }

  const owned = new Set(doc.features.map(f => f.id)), fresh = new Set();
  function sourceKey(ext) {
    const s = ext?.source && typeof ext.source === 'object' ? Object.fromEntries(SOURCE_FIELDS.map(k => [k, typeof ext.source[k] === 'string' ? ext.source[k].slice(0, MAX_TEXT) : ''])) : { name: '', license: '', attribution: '', url: '', collected: '', note: '', origin: 'Imported from ' + fileName };
    for (const [k, have] of Object.entries(sources)) if (SOURCE_FIELDS.every(n => (have[n] || '') === s[n]) && (!s.origin || have.origin === s.origin)) return k;
    const k = freeKey(sources, 'imdf-', ...Object.values(s)); sources[k] = s; return k;
  }
  const osmOf = (ext, k = 'osm') => { const m = /^(node|way|relation)\/(-?\d{1,19})$/.exec(ext?.[k] || ''); return m ? { type: m[1], id: m[2] } : null; };
  // Records of one thing on several floors become one feature with several floors.
  const merged = new Map(), madeFrom = new Map(), extFor = new Map(); let uneven = 0;
  const take = (key, type, cat, geom, floorId, { ext, name = '', ref = '', sub = '', imdf = {}, std }) => {
    const g = cleanGeometry(geom); if (!g) return null;
    if (!shapeFits({ type, geom: g })) { notes.push(`${name || ref || 'A ' + cat} is in several separate pieces, which Studio cannot hold for ${type === 'connector' ? 'elevators, escalators and stairs' : 'this kind of record'}, so it was left out.`); return null; }
    // Rooms and places that say something different on each floor stay apart. A connector is one thing whatever it is called.
    const says = JSON.stringify([cat, sub, name, ref, std?.unit, std?.amenity, std?.occupant, std?.as, std?.props]), full = key + '|' + type + '|' + JSON.stringify(wind(g)) + '|' + sourceKey(ext) + (type === 'connector' ? '' : says), hit = merged.get(full);
    if (hit) {
      if (hit.says !== says && !hit.skip) uneven++; if (floorId && !hit.floors.includes(floorId)) hit.floors.push(floorId); Object.assign(hit.imdf, imdf); return hit; }
    let id = ext?.id || key; if (!isUuid(id)) id = stableUuid('imdf', key);
    if (owned.has(id)) { merged.set(full, { floors: [], imdf: {}, skip: true }); return null; }
    while (fresh.has(id)) id = stableUuid(id);
    fresh.add(id);
    const f = makeFeature(type, cat, g, { id, name: name.slice(0, 300), ref: ref.slice(0, MAX_TEXT), sub, floors: floorId ? [floorId] : [], src: sourceKey(ext), osm: osmOf(ext), ...(!osmOf(ext) && osmOf(ext, 'from') ? { from: osmOf(ext, 'from') } : {}), ...(osmOf(ext) || osmOf(ext, 'from') ? (ext.chosen === true ? { said: true } : { given: true }) : {}), imdf: { ...imdf }, ...(std ? { std } : {}), ...(['up', 'down'].includes(ext?.dir) ? { dir: ext.dir } : {}), ...(Array.isArray(ext?.nopin) ? { nopin: ext.nopin.filter(isUuid).slice(0, 200) } : {}), ...(ext?.pinless === true ? { pinless: true } : {}) });
    Object.defineProperty(f, 'says', { value: says }); merged.set(full, f); madeFrom.set(f, ext?.id); if (f.osm && Array.isArray(ext.edited)) extFor.set(f, ext); features.push(f); return f;
  };
  // Studio's own words for a record, trusted only while the record still says the same thing.
  const own = (f, ext, type, record) => {
    if (!ext || ext.type !== type) return null;
    const cat = typeof ext.cat === 'string' ? ext.cat : '', probe = { type, cat }, k = kindOf(probe); if (!k) return null;
    const std = ext.std && typeof ext.std === 'object' && ext.std.cat === cat ? cleanStd(ext.std) : null;
    const as = { ...probe, sub: typeof ext.sub === 'string' ? ext.sub : '' }, said = f.properties.category;
    if (record === 'unit' && (std?.unit || k.unit) !== said) return null;
    if (record === 'amenity' && (std?.amenity || amenityOf(as)) !== said && k.kovaAmenity !== said) return null;
    if (record === 'occupant' && (std?.occupant || occupantOf(as)) !== said) return null;
    const shown = nameOf(f.properties.name), other = nameOf(f.properties.alt_name), a = typeof ext.name === 'string' ? ext.name : '', b = typeof ext.ref === 'string' ? ext.ref : '', gate = cat === 'gate', was = names({ cat, name: a, ref: b });
    const same = nameOf(was.name) === shown && (record === 'occupant' || nameOf(was.alt_name) === other); // an occupant has no second name to compare
    return { cat, name: same ? a : gate ? other : shown, ref: same ? b : gate ? shown : record === 'occupant' ? b : other, sub: typeof ext.sub === 'string' ? ext.sub.slice(0, MAX_TEXT) : '', std };
  };
  // The standard's own details, as this record has them now. What does not fit the standard is dropped and counted.
  let misfits = 0; const counted = new WeakSet();
  const props = p => { const given = Object.fromEntries(PROPS.filter(k => p[k] != null && p[k] !== '' && !(Array.isArray(p[k]) && !p[k].length)).map(k => [k, p[k]])), out = cleanStd({ cat: '-', props: given })?.props || {}; if (!counted.has(p)) { counted.add(p); misfits += Object.keys(given).length - Object.keys(out).length; } return { props: out }; };
  const detail = (o, p, more) => { const std = { ...(o.std || { cat: o.cat, ...more }), ...props(p) }; if (!Object.keys(std.props).length) delete std.props; return Object.keys(std).length > 1 ? std : undefined; };

  // Buildings: their outline is the ground footprint.
  const used = new Set();
  for (const b of data.building) {
    const prints = data.footprint.filter(f => f.properties.building_ids?.includes(b.id)), main = prints.find(f => f.properties.category === 'ground') || prints[0], ext = mineOf(b);
    if (!main?.geometry) { notes.push(`${nameOf(b.properties.name) || 'A building'} has no footprint, so it has no outline here.`); continue; }
    used.add(main.id);
    const v = data.venue[0]?.properties.category || '', cat = own(b, ext, 'outline')?.cat || (/^transit|^parking/.test(b.properties.category) && b.properties.category !== 'parking' ? 'station' : v.startsWith('airport') ? 'terminal' : /station$/.test(v) ? 'station' : ['shoppingcenter', 'stripmall', 'retailstore'].includes(v) ? 'mall' : ['stadium', 'conventioncenter', 'theater'].includes(v) ? 'hall' : 'terminal');
    const o = own(b, ext, 'outline') || { cat, name: nameOf(b.properties.name), ref: nameOf(b.properties.alt_name) };
    const made = take(ext?.id || b.id, 'outline', o.cat, main.geometry, null, { ...o, ext, imdf: uuidMap(['b', b.id], ['f', main.id]), std: detail({ cat: o.cat }, b.properties, { building: b.properties.category }) });
    if (made) for (const l of data.level) if (l.properties.building_ids?.[0] === b.id) { const f = floors.find(x => x.id === floorOfLevel.get(l.id)); if (f && isUuid(l.id)) floors = floors.map(x => (x === f ? { ...f, imdf: { ...f.imdf, ['l/' + made.id]: l.id } } : x)); }
  }
  for (const f of data.footprint) if (!used.has(f.id)) keep(f);

  // Units. Elevators, escalators and stairs are joined across floors by their relationship, else by standing in one place.
  const links = new Map();
  for (const r of data.relationship) {
    const mids = (Array.isArray(r.properties.intermediary) ? r.properties.intermediary : []).map(x => byId.get(x?.id)).filter(u => u?.feature_type === 'unit' && VERTICAL[u.properties.category]);
    if (mids.length > 1 && mids.every(u => distance(centroid(u.geometry), centroid(mids[0].geometry)) < 5)) { for (const u of mids) links.set(u.id, r); } else if (!mineOf(r)) keep(r);
  }
  const stacks = [], stairOf = new Map(), unitFloor = new Map();
  for (const u of data.unit) {
    const p = u.properties, ext = mineOf(u), floorId = floorOfLevel.get(p.level_id), geom = cleanGeometry(u.geometry);
    unitFloor.set(u.id, floorId);
    if (!geom || !polygonsOf(geom).length) { notes.push('A unit has no usable shape and was skipped.'); continue; }
    if (!floorId) { notes.push(`${nameOf(p.name) || 'A unit'} refers to a level that is not in the file and was skipped.`); continue; }
    const vertical = VERTICAL[p.category], imdf = uuidMap(['u/' + floorId, u.id]);
    if (vertical) {
      const o = own(u, ext, 'connector', 'unit') || { cat: vertical, name: nameOf(p.name), ref: nameOf(p.alt_name) }, rel = links.get(u.id), at = centroid(geom);
      let key = ext?.id || rel?.id;
      if (!key) { const s = stacks.find(x => x.cat === vertical && !x.floors.has(floorId) && distance(x.at, at) < 1.5); if (s) { s.floors.add(floorId); key = s.key; } else { key = u.id; stacks.push({ cat: vertical, at, floors: new Set([floorId]), key }); } }
      const first = stairOf.get(key), g = first && !ext ? first.geom : geom; // one shape for the stack: Studio draws a connector once
      const made = take(key, 'connector', o.cat, g, floorId, { ...o, ext, imdf: { ...imdf, ...uuidMap(['r', rel?.id]) }, std: detail(o, p, { unit: p.category }) });
      if (made && !first) stairOf.set(key, made);
      if (made && rel) delete made.dir; // the link itself says which way
      if (made && rel?.properties.direction === 'directed') { const a = floors.find(f => f.id === unitFloor.get(rel.properties.origin?.id) || f.id === floorOfLevel.get(byId.get(rel.properties.origin?.id)?.properties.level_id)), z = floors.find(f => f.id === floorOfLevel.get(byId.get(rel.properties.destination?.id)?.properties.level_id)); if (a && z && a !== z) made.dir = z.level > a.level ? 'up' : 'down'; }
      continue;
    }
    if (UNIT_KEEP.has(p.category)) { keep(u); continue; }
    const cat = UNIT_TO[p.category] || (p.category?.startsWith('restroom') ? 'restroom' : 'room');
    const o = own(u, ext, 'unit', 'unit') || { cat, name: nameOf(p.name), ref: nameOf(p.alt_name) };
    take(ext?.id || u.id, 'unit', o.cat, geom, floorId, { ...o, ext, imdf, std: detail(o, p, IMDF_CATEGORIES.unit.has(p.category) && CATEGORIES[o.cat].unit !== p.category ? { unit: p.category } : {}) });
  }
  const pinned = new Set(), pin = (home, on) => { for (const x of on) pinned.add(home.id + x); delete home.pinless; if (home.nopin) { home.nopin = home.nopin.filter(x => !on.includes(x)); if (!home.nopin.length) delete home.nopin; } }; // the file has it again
  const alone = (home, key, on) => { home.nopin = [...new Set([...(home.nopin || []), ...on])]; for (const f of on) delete home.imdf[key + f]; };
  // A room keeps its pin or tenant only while it would write exactly what the file says. When another tool changed those on
  // every floor of the room alike, the room takes the new kind and details; anything else stays a place of its own.
  const PIN_PROPS = { amenity: ['accessibility', 'hours', 'phone', 'website'], occupant: ['hours', 'phone', 'website'] };
  const saysOf = (type, p, category = p.category) => JSON.stringify([type, category, nameOf(p.name), type === 'amenity' ? nameOf(p.alt_name) : '', PIN_PROPS[type].map(k => p[k] ?? null)]);
  const saysIn = f => saysOf(f.feature_type, { category: f.properties.category, name: f.properties.name, alt_name: f.properties.alt_name, ...props(f.properties).props });
  const spotOf = f => (f.feature_type === 'amenity' ? f : byId.get(f.properties.anchor_id)), roomsOf = f => (f.feature_type === 'amenity' ? f.properties.unit_ids || [] : [spotOf(f)?.properties.unit_id]);
  // In the same spot, in the same room and from the same source, too.
  const stands = (home, f) => { const at = cleanGeometry(spotOf(f)?.geometry), rooms = roomsOf(f), on = polygonsOf(home.geom).length ? insidePoint(home.geom).map(round7) : null; return !on || (at?.type === 'Point' && same(at.coordinates, on) && rooms.length === 1 && home.floors.some(x => home.imdf['u/' + x] === rooms[0]) && sourceKey(f[EXT]) === home.src); };
  const makes = (home, f) => { if (!stands(home, f)) return false; const pin = pinOf(home), said = saysIn(f); return !!pin && pin.type === f.feature_type && (saysOf(pin.type, pin.properties) === said || (!!kindOf(home).kovaAmenity && saysOf(pin.type, pin.properties, kindOf(home).kovaAmenity) === said)); };
  const pinFloors = f => roomsOf(f).map(id => unitFloor.get(id)).filter(Boolean);
  const pinsOf = new Map(); for (const f of [...data.amenity, ...data.occupant]) if (mineOf(f)?.derived) { const k = f[EXT].id; if (!pinsOf.has(k)) pinsOf.set(k, []); pinsOf.get(k).push({ says: saysIn(f), floors: pinFloors(f) }); }
  const repin = (home, f, ext, cat, sub) => {
    if (makes(home, f)) { if (home.type !== 'connector') home.std = asIs(home, home.std?.cat === home.cat ? home.std : null, f.feature_type); return true; }
    if (home.type !== 'unit') { uneven++; return true; }
    const type = f.feature_type, p = f.properties, pins = pinsOf.get(ext.id);
    if (home.cat !== ext.cat || !CATEGORIES[cat]?.shapes.includes('A') || new Set(pins.map(x => x.says)).size > 1 || !home.floors.every(x => pins.some(q => q.floors.includes(x)))) return false;
    const next = { ...home }, now = props(p).props, details = { ...(home.std?.cat === home.cat ? home.std.props : null) }, unit = std(home, 'unit', kindOf(home).unit);
    if (!own(f, ext, 'unit', type)) { next.cat = cat; next.sub = CATEGORIES[cat].sub ? sub : ''; }
    for (const k of PIN_PROPS[type]) if (k !== 'accessibility') { if (now[k] === undefined) delete details[k]; else details[k] = now[k]; }
    next.std = cleanStd({ cat: next.cat, ...(unit !== kindOf(next).unit ? { unit } : {}), [type]: p.category, as: type, props: details }) || undefined;
    if (!makes(next, f)) return false;
    Object.assign(home, next); if (!home.std) delete home.std; return true;
  };
  const connectorIn = (p, floorId, cat) => [...features, ...doc.features].find(f => f.type === 'connector' && f.cat === cat && f.floors.includes(floorId) && polygonsOf(f.geom).length && inGeometry(p, f.geom));

  // The std of a place, noting which record it came as: naming it later does not turn an amenity into an occupant.
  const asIs = (o, std, type) => ({ ...(std || { cat: o.cat }), as: type });
  for (const a of data.amenity) {
    const p = a.properties; let ext = mineOf(a); const g = cleanGeometry(a.geometry), on = [...new Set((p.unit_ids || []).map(id => unitFloor.get(id) || floorOfLevel.get(byId.get(id)?.properties.level_id)).filter(Boolean))];
    if (g?.type !== 'Point') { notes.push('An amenity has no point and was skipped.'); continue; }
    const imdf = uuidMap(...on.map(f => ['a/' + f, a.id]), ...(p.unit_ids || []).map(id => ['in/' + unitFloor.get(id), id]).reverse(), ['c', p.correlation_id]);
    if (ext?.derived) {
      const homes = features.filter(f => madeFrom.get(f) === ext.id && f.floors.some(x => on.includes(x)));
      if (!homes.length && owned.has(ext.id)) continue;
      if (homes.length) { for (const h of homes) Object.assign(h.imdf, imdf); if (homes.every(h => repin(h, a, ext, VERTICAL[p.category] ? '' : under(AMENITY_TO, p.category || '') || 'amenity', 'service'))) { for (const h of homes) pin(h, on); continue; } for (const h of homes) alone(h, 'a/', on); ext = { source: ext.source }; }
    }
    if (!on.length) notes.push(`${nameOf(p.name) || 'An amenity'} is in no unit, so it has no floor here.`);
    const vertical = VERTICAL[p.category];
    if (vertical && !ext) { const c = connectorIn(g.coordinates, on[0], vertical); if (c) { if (features.includes(c)) Object.assign(c.imdf, imdf); continue; } }
    const type = vertical ? 'connector' : 'place', cat = vertical || under(AMENITY_TO, p.category || '') || 'amenity';
    const o = own(a, ext, type, 'amenity') || { cat, name: cat === 'gate' ? nameOf(p.alt_name) : nameOf(p.name), ref: cat === 'gate' ? nameOf(p.name) : nameOf(p.alt_name), sub: cat === 'amenity' ? 'service' : '' };
    const line = ext && type === 'connector' && cleanGeometry({ type: 'LineString', coordinates: ext.line }), expected = line && line.coordinates[Math.floor((line.coordinates.length - 1) / 2)].map(round7);
    const wantedCat = kindOf({ type, cat: o.cat }).amenity;
    const std = vertical ? detail(o, p, {}) : asIs(o, detail(o, p, !vertical && IMDF_CATEGORIES.amenity.has(p.category) && wantedCat !== p.category ? { amenity: p.category } : {}), 'amenity');
    for (const floorId of on.length ? on : [null]) take(ext?.id || p.correlation_id || a.id, type, o.cat, line && same(expected, g.coordinates) ? line : g, floorId, { ...o, ext, imdf, std });
  }
  for (const oc of data.occupant) {
    const p = oc.properties; let ext = mineOf(oc); const anchor = byId.get(p.anchor_id), unit = byId.get(anchor?.properties.unit_id), floorId = unit && floorOfLevel.get(unit.properties.level_id);
    if (!anchor?.geometry || !floorId) { notes.push(`${nameOf(p.name) || 'An occupant'} has no anchor on a floor and was skipped.`); continue; }
    const imdf = uuidMap(['n/' + floorId, anchor.id], ['o/' + floorId, oc.id], ['in/' + floorId, unit.id], ['c', p.correlation_id]);
    if (ext?.derived) {
      const home = features.find(f => madeFrom.get(f) === ext.id && f.floors.includes(floorId));
      if (!home && owned.has(ext.id)) continue;
      if (home) { Object.assign(home.imdf, imdf); if (repin(home, oc, ext, under(OCCUPANT_TO, p.category || '') || 'shop', SHOP_OF[p.category] || 'yes')) { pin(home, [floorId]); continue; } alone(home, 'o/', [floorId]); delete home.imdf['n/' + floorId]; ext = { source: ext.source }; }
    }
    const cat = under(OCCUPANT_TO, p.category || '') || 'shop', o = own(oc, ext, 'place', 'occupant') || { cat, name: nameOf(p.name), ref: '', sub: cat === 'shop' ? SHOP_OF[p.category] || 'yes' : '' };
    take(ext?.id || p.correlation_id || oc.id, 'place', o.cat, anchor.geometry, floorId, { ...o, ext, imdf, std: asIs(o, detail(o, p, IMDF_CATEGORIES.occupant.has(p.category) ? { occupant: p.category } : {}), 'occupant') });
  }
  // The file says which pins there are. A room from it gets none of its own beside them, now or when it is given another name.
  for (const f of features) if (f.type === 'unit' && pinOf(f)) { const none = f.floors.filter(x => !pinned.has(f.id + x)); if (none.length === f.floors.length) f.pinless = true; else if (none.length) f.nopin = [...new Set([...(f.nopin || []), ...none])]; }
  const usedAnchors = new Set(data.occupant.map(o => o.properties.anchor_id));
  for (const a of data.anchor) if (!usedAnchors.has(a.id)) keep(a);
  for (const t of ['opening', 'fixture', 'kiosk', 'section', 'geofence', 'detail']) data[t].forEach(keep);

  const tongues = FEATURE_TYPES.flatMap(t => data[t]).filter(f => ['name', 'alt_name', 'short_name'].some(k => { const l = f.properties[k]; return l && typeof l === 'object' && Object.keys(l).some(x => !/^en(-US)?$/.test(x)); })).length;
  if (tongues) notes.push(`${tongues} ${tongues === 1 ? 'record has a name' : 'records have names'} in a language other than English. Studio holds one name for each, and writes it as English.`);
  if (unknown) notes.push(`${unknown} ${unknown === 1 ? 'record is' : 'records are'} of a type IMDF 1.0.0 does not have and ${unknown === 1 ? 'was' : 'were'} skipped.`);
  if (misfits) notes.push(`${misfits} ${misfits === 1 ? 'detail does' : 'details do'} not fit the IMDF standard (hours, phone, restriction, accessibility) and ${misfits === 1 ? 'was' : 'were'} dropped.`);
  if (uneven) notes.push('Some connectors are described differently on different floors. Studio keeps one description for each, from the first floor read.');
  if (damaged) notes.push(`${damaged} ${damaged === 1 ? 'record Studio cannot edit is' : 'records Studio cannot edit are'} damaged or incomplete and ${damaged === 1 ? 'was' : 'were'} skipped.`);
  if ([...features, ...extras].some(f => !sources[f.src]?.license)) notes.push('This file does not say who made it or under what license. Fill that in under Sources before you export.');
  // Venue details fill gaps only: Tower's own venue record decides what the venue is.
  const v = data.venue[0]?.properties, addr = byId.get(v?.address_id)?.properties, venue = { ...doc.venue, address: { ...doc.venue.address } };
  const theirs = data.venue[0]?.[EXT]?.short; if (theirs && theirs !== doc.venue.short) notes.push(`This file was made for ${String(theirs).slice(0, 40)}, not ${doc.venue.short}.`);
  if (v && !venue.category && Object.hasOwn(VENUE_CATEGORIES, v.category)) venue.category = v.category;
  if (addr && !venue.address.address) for (const k of ADDRESS_FIELDS) venue.address[k] = typeof addr[k] === 'string' ? addr[k].slice(0, 200) : '';
  for (const f of features) { for (const k of ['imdf', 'std']) if (f[k] && (k === 'std' ? Object.keys(f.std).length < 2 : !Object.keys(f.imdf).length)) delete f[k]; f.floors.sort((a, b) => floors.findIndex(x => x.id === a) - floors.findIndex(x => x.id === b)); }
  // What was changed by hand before the export, and by another tool since. The rest follows the published cells.
  for (const [f, ext] of extFor) {
    const says = { kind: EDITS.kind.some(k => (f[k] || '') !== (ext[k] || '')), name: f.name !== (ext.name || ''), ref: f.ref !== (ext.ref || ''), dir: (f.dir || '') !== (ext.dir || ''), geom: shapeOf(f.geom) !== ext.shape };
    f.edited = Object.keys(EDITS).filter(k => says[k] || ext.edited.includes(k)); if (f.type === 'outline') continue;
    const list = v => (Array.isArray(v) ? v : []), here = v => list(v).map(x => floorNow.get(x)).filter(Boolean), was = here(ext.floors);
    if (ext.placed || String([...was].sort()) !== String([...f.floors].sort())) f.placed = { from: ext.placed ? here(ext.placed.from) : was, to: floors.filter(x => f.floors.includes(x.id)).map(x => x.level0 ?? x.id), off: list(ext.placed?.off).filter(goodLevel) };
  }
  const away = data.venue[0]?.[EXT], held = new Set([...doc.features, ...features, ...doc.removed].filter(o => o.osm || o.id && !o.geom).map(o => { const x = o.osm || o; return x.type + '/' + x.id; }));
  const removed = (Array.isArray(away?.removed) ? away.removed : []).slice(0, 20000).filter(k => typeof k === 'string' && !held.has(k)).map(k => osmOf({ osm: k })).filter(Boolean).map(o => ({ ...o, given: true }));
  const razed = (Array.isArray(away?.razed) ? away.razed : []).slice(0, 1000).filter(l => goodLevel(l) && !doc.razed?.includes(l) && !floors.some(f => (f.level0 ?? f.level) === l));
  if (removed.length || razed.length) notes.push(`${[removed.length && `${removed.length} published ${removed.length === 1 ? 'feature' : 'features'}`, razed.length && `${razed.length} published ${razed.length === 1 ? 'floor' : 'floors'}`].filter(Boolean).join(' and ')} had been removed in this file's draft, and will be left out here too when the published map is loaded.`);
  const mine = new Set(doc.features.map(f => f.id));
  const inUse = new Set([...features, ...extras].map(x => x.src)); for (const k of Object.keys(sources)) if (!inUse.has(k) && !Object.hasOwn(doc.sources, k)) delete sources[k]; // only what something came from
  const next = { ...doc, venue, floors: orderFloors(floors), sources, features: [...doc.features, ...features], extra: extras, removed: [...doc.removed, ...removed], ...(razed.length ? { razed: [...(doc.razed || []), ...razed] } : {}) }, over = tooMuch(next); if (over) throw new Error(over + ' Nothing was added.');
  const bound = settle(next, f => mine.has(f.id)), again = buildImdf(bound).data, already = new Set(doc.features.length ? Object.values(buildImdf(doc).data).flat().map(f => f.id) : []);
  notes.unshift(...differences(data, again, already));
  const out = new Set(Object.values(again).flat().map(f => f.id)), kept = extras.slice(doc.extra.length).filter(x => out.has(x.id)).length;
  if (kept) notes.push(`${kept} ${kept === 1 ? 'record' : 'records'} Studio cannot edit (doors, fixtures, structure) ${kept === 1 ? 'is' : 'are'} kept and will be written to IMDF again. Cell files leave ${kept === 1 ? 'it' : 'them'} out.`);
  return { doc: bound, added: features.length, notes: [...new Set(notes)] };
}
