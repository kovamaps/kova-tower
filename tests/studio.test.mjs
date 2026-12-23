// Floor Plan Studio's data rules: cell files in and out, IMDF in and out, the validator, drafts and ZIP files.
// No dependencies: node tests/studio.test.mjs
import * as M from '../js/studio/model.js';
import * as G from '../js/studio/geo.js';
import { importCells, importElements, exportCells, parseCell, cellFile, cellKeyOf, hiddenIn } from '../js/studio/cells.js';
import { buildImdf, imdfFiles, imdfJson, readImdf, importImdf, EXT, EXTENSION } from '../js/studio/imdf.js';
import { checkDoc, checkImdf, floorAreasNeeded, ringProblem } from '../js/studio/validate.js';
import { readZip, writeZip } from '../js/studio/zip.js';
import { IMDF_CATEGORIES } from '../js/studio/imdf-categories.js';

let passed = 0, failed = 0;
const ok = (c, m) => { if (c) passed++; else { failed++; console.log('FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`);
const throws = (fn, re, m) => { try { fn(); ok(false, m + ' (nothing thrown)'); } catch (e) { ok(re.test(e.message), `${m} (${e.message})`); } };

// ---- Fixtures: a made-up terminal in one cell, near its border with the next ------------------------------------
const VENUE = { short_name: 'TST', name: 'Test Airport', kind: 'airport', latitude: 40.773, longitude: -73.873, radius_m: 400 };
const at = (x, y) => [G.round7(-73.873 + x * 1e-5), G.round7(40.773 + y * 1e-5)];
const box = (x, y, w, h) => ({ type: 'Polygon', coordinates: [[at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h), at(x, y)]] });
const ll = p => ({ lat: p[1], lon: p[0] }), way = (id, g, tags) => ({ type: 'way', id, tags, geometry: (g.type === 'Polygon' ? g.coordinates[0] : g.coordinates).map(ll) }), node = (id, p, tags) => ({ type: 'node', id, ...ll(p), tags });
const KEY = G.cellKey(...G.cellOf(at(0, 0)));
const cell = (elements, more = {}) => JSON.stringify({ version: 0.6, generator: 'test', ...more, elements });
const terminal = way(100, box(-50, -50, 100, 100), { aeroway: 'terminal', building: 'yes', name: 'Terminal T' });
const around = over => Object.fromEntries(G.cellsTouching([...at(-60, -60), ...at(60, 60)]).map(k => [k, over[k] ?? null]));
const address = { address: '1 Test Way', locality: 'Queens', province: 'US-NY', country: 'US', postal_code: '11371' };
const blank = () => { const d = M.newDoc(VENUE); return { ...d, venue: { ...d.venue, address } }; };
const feature = (d, name) => d.features.find(f => f.name === name || f.ref === name);

/** A drawn plan: two floors and a mezzanine signed 3A, with an elevator through all three. */
function plan() {
  let d = blank(); const ids = {};
  for (const [short, level] of [['3', 3], ['4', 4], ['3A', 3.5]]) { const r = M.addFloor(d, { short, level }); d = r.doc; ids[short] = r.id; }
  const add = (type, cat, geom, over) => { d = M.addFeature(d, M.makeFeature(type, cat, geom, { src: 'survey', ...over })); return d.features.at(-1); };
  add('outline', 'terminal', box(-50, -50, 100, 100), { name: 'Terminal T' });
  for (const s of ['3', '3A', '4']) add('unit', 'corridor', box(-50, -50, 100, 50), { name: 'Hall ' + s, floors: [ids[s]] });
  add('unit', 'shop', box(-50, 0, 20, 20), { name: 'News & Co', sub: 'newsagent', floors: [ids['3A']] });
  add('unit', 'gate', box(-30, 0, 20, 20), { ref: '52', name: 'Gate lounge', floors: [ids['3A']] });
  add('unit', 'restroom', box(-10, 0, 10, 10), { floors: [ids['3A']] });
  add('place', 'restaurant', { type: 'Point', coordinates: at(10, -20) }, { name: 'Diner', floors: [ids['3A']] });
  add('place', 'atm', { type: 'Point', coordinates: at(20, -20) }, { floors: [ids['3A']] });
  add('connector', 'elevator', box(-40, -40, 4, 4), { name: 'Lift 1', floors: [ids['3'], ids['3A'], ids['4']] });
  add('connector', 'escalator', { type: 'LineString', coordinates: [at(0, -40), at(10, -40)] }, { floors: [ids['3'], ids['3A']], dir: 'up' });
  return { d, ids };
}

// ---- Geometry ----------------------------------------------------------------------------------------------------------
ok(G.selfIntersects([[0, 0], [2, 2], [2, 0], [0, 2], [0, 0]]), 'a bow tie crosses itself');
ok(!G.selfIntersects(box(0, 0, 5, 5).coordinates[0]), 'a rectangle does not');
ok(/crosses/.test(ringProblem({ type: 'Polygon', coordinates: [[at(0, 0), at(20, 20), at(20, 0), at(0, 20), at(0, 0)]] })), 'the validator names a crossing ring');
ok(/closed/.test(ringProblem({ type: 'Polygon', coordinates: [[at(0, 0), at(20, 0), at(20, 20), at(0, 20)]] })), 'and an open one');
ok(G.covers(box(0, 0, 10, 10), box(0, 0, 5, 5)) && !G.covers(box(0, 0, 10, 10), box(5, 5, 10, 10)), 'covers() sees a shared edge as inside and an overhang as not');
ok(G.overlaps(box(0, 0, 10, 10), box(5, 5, 10, 10)) && !G.overlaps(box(0, 0, 10, 10), box(10, 0, 10, 10)), 'rooms sharing a wall do not overlap');
{ const u = { type: 'Polygon', coordinates: [[at(0, 0), at(30, 0), at(30, 30), at(20, 30), at(20, 10), at(10, 10), at(10, 30), at(0, 30), at(0, 0)]] }; ok(G.inGeometry(G.insidePoint(u), u), 'a label point is inside a U-shaped room'); }

// ---- Floors ----------------------------------------------------------------------------------------------------------
eq(['3', '3A', 'B1', 'G', 'M', '-2', '3M'].map(M.levelFromSign), [3, 3.5, -1, 0, null, -2, 3.5], 'floor numbers from signs');
eq(['0;1', '1-3', '-1--2', '0,5', '1,2', 'x'].map(M.parseLevels), [[0, 1], [1, 2, 3], [-2, -1], [.5], [1, 2], []], 'OSM level strings');
{ const { d, ids } = plan(); eq(d.floors.map(f => [f.short, f.level, f.ordinal]), [['3', 3, 3], ['3A', 3.5, 4], ['4', 4, 5]], 'a mezzanine gets its own IMDF order between whole floors');
  const up = M.moveFloor(d, ids['3'], 1); eq(up.floors.map(f => [f.short, f.level]), [['3A', 3], ['3', 3.5], ['4', 4]], 'moving a floor trades places, not signs');
  const gone = M.removeFloor(d, ids['3A']); ok(!gone.features.some(f => f.name === 'News & Co') && feature(gone, 'Lift 1').floors.length === 2, 'removing a floor removes what is only on it');
  ok(d.floors.length === 3, 'documents are never changed in place'); }

// ---- Cells: what was published stays as it was -----------------------------------------------------------------------------
const BIG = '-9223372036854775807'; // the pipeline's ids use 63 bits, more than a JavaScript number holds
const text = cell([terminal, node(7, at(10, 10), { aeroway: 'gate', ref: '1', level: '1', 'level:inferred': 'yes' }), way(8, box(0, 0, 10, 10), { indoor: 'room', level: '1;2', repeat_on: '3', wheelchair: 'yes' }), node(9, at(0, 5), { natural: 'tree' })]).replace('"id":8', `"id":${BIG}`) + '\n';
{
  const start = importCells(blank(), around({ [KEY]: text })), d = start.doc;
  eq([start.added, start.kept], [3, 1], 'a cell reads as its outline, gate and room; the tree is kept aside');
  const same = exportCells(d); ok(same.files.every(f => !f.changed) && same.files.find(f => f.key === KEY).text === text, 'an untouched cell comes back byte for byte, 63-bit id and all');
  const gate = feature(d, '1'), renamed = exportCells(M.updateFeature(d, gate.id, { ref: '2' })), out = parseCell(renamed.files.find(f => f.key === KEY).text);
  eq(out.elements[1].tags, { aeroway: 'gate', ref: '2', level: '1', 'level:inferred': 'yes' }, 'renumbering a gate changes its number and nothing else');
  ok(renamed.files.find(f => f.key === KEY).text.includes(`"id":${BIG}`) && out.elements[3].tags.natural === 'tree', 'and neither the long id nor the tree');
  const moved = d.floors.find(f => f.level === 2), lv = parseCell(exportCells(M.updateFeature(d, gate.id, { floors: [moved.id] })).files.find(f => f.key === KEY).text).elements[1].tags;
  eq(lv, { aeroway: 'gate', ref: '1', level: '2' }, 'a floor set by hand drops the "inferred" mark');
  const gone = exportCells(M.removeFeatures(d, [gate.id])); ok(!parseCell(gone.files.find(f => f.key === KEY).text).elements.some(e => e.id === '7'), 'a deleted gate leaves its cell');
  eq(d.features.find(f => f.osm.id === BIG).floors.length, 3, 'level and repeat_on both count as floors');
}
{ // The same element differs between neighbouring cells: each file keeps its own copy, changed only where edited.
  const keys = G.cellsTouching(G.bboxOf({ type: 'Point', coordinates: [-73.872, 40.775] })), [a, b] = keys, g = extra => node(5, [-73.872, 40.775], { aeroway: 'gate', ref: '9', level: '1', ...extra });
  const d = importCells(blank(), Object.fromEntries(keys.map(k => [k, k === a ? cell([g({ operator: 'A' })]) : k === b ? cell([g({ note: 'B' })]) : null]))).doc;
  const x = exportCells(M.updateFeature(d, d.features[0].id, { ref: '10' })), tags = k => parseCell(x.files.find(f => f.key === k).text).elements[0].tags;
  eq([tags(a), tags(b)], [{ aeroway: 'gate', ref: '10', level: '1', operator: 'A' }, { aeroway: 'gate', ref: '10', level: '1', note: 'B' }], 'conflicting copies keep their differences');
  const away = exportCells(M.updateFeature(d, d.features[0].id, { geom: { type: 'Point', coordinates: [-73.9, 40.8] } }));
  ok(away.files.filter(f => f.changed && f.elements === 0 && [a, b].includes(f.key)).length === 2 && away.missing.length > 0, 'moving it away empties cells it no longer touches');
}
{ // A file replaces the published one, so a cell nobody loaded cannot be written.
  const { d } = plan(), x = exportCells(d); ok(x.missing.length > 0, 'a new plan names the cells it reaches that were never loaded');
  const loaded = importCells(d, around({})).doc, y = exportCells(loaded); eq(y.missing, [], 'loading them (even as "none published") clears that');
  const els = parseCell(y.files.find(f => f.key === KEY).text).elements, lift = els.find(e => e.tags.name === 'Lift 1');
  eq([lift.tags.level, lift.tags['level:ref'], lift.tags['source:license'], lift.tags.highway], ['3;3.5;4', '3;3A;4', 'LicenseRef-Kova-Survey', 'elevator'], 'a drawn elevator carries its floors, signs and license');
  ok(els.every(e => Object.values(e.tags).every(v => typeof v === 'string')), 'every tag is text, as the apps require');
  eq(exportCells(loaded).files.map(f => f.text), y.files.map(f => f.text), 'the same draft always exports the same bytes');
  const back = importCells(blank(), Object.fromEntries(y.files.map(f => [f.key, f.text]))).doc; eq([back.features.length, back.floors.map(f => f.short)], [d.features.length, ['3', '3A', '4']], 'cells read back as the same features and floor signs');
  eq(back.sources[back.features[0].src].license, 'LicenseRef-Kova-Survey', 'and keep their source');
}
{ const hole = { type: 'relation', id: 11, tags: { type: 'multipolygon', indoor: 'room', level: '0' }, members: [{ type: 'way', role: 'outer', geometry: box(0, 0, 20, 20).coordinates[0].map(ll) }, { type: 'way', role: 'inner', geometry: box(5, 5, 5, 5).coordinates[0].map(ll) }] };
  const r = importElements(blank(), cell([hole, { ...hole, id: 12, members: [{ ...hole.members[0], geometry: hole.members[0].geometry.slice(0, 3) }] }, way(13, box(0, 0, 5, 5), { indoor: 'room', level: 3 })]));
  eq([r.added, r.kept, r.doc.features[0].geom.coordinates.length], [1, 2, 2], 'holes are read; a broken relation and a non-text tag are left alone'); }
throws(() => parseCell(cell([], { remark: 'timeout' })), /partial/, 'a partial download is refused');
throws(() => importCells(importCells(blank(), { [KEY]: text }).doc, { [KEY]: cell([]) }), /different copy/, 'a second, different copy of a cell is refused');
eq([cellKeyOf('x/indoor_6795_-12312.json'), cellKeyOf('indoor.json'), cellFile('1_-2')], ['6795_-12312', null, 'indoor_1_-2.json'], 'cell file names');
{ const { d } = plan(); eq([hiddenIn(d, M.makeFeature('place', 'atm', { type: 'Point', coordinates: at(0, 0) }))?.ios, hiddenIn(d, feature(d, 'Lift 1'))], ['it has no floor', null], 'Studio says when an app will not draw something'); }

// ---- IMDF ---------------------------------------------------------------------------------------------------------------------
{
  const { d, ids } = plan(), c = checkDoc(d), t = c.imdf.data;
  eq(c.issues.filter(i => i.level === 'error').map(i => i.code + ': ' + i.text), [], 'the plan passes the validator');
  eq([t.venue.length, t.building.length, t.footprint.length, t.level.length, t.relationship.length], [1, 1, 1, 3, 1], 'one venue, building, footprint, three levels, one elevator link');
  eq(t.level.map(l => [l.properties.short_name.en, l.properties.ordinal]), [['3', 3], ['3A', 4], ['4', 5]], 'levels keep their signs and get whole-number ordinals');
  const all = Object.values(t).flat(); ok(all.every(f => M.isUuid(f.id)) && new Set(all.map(f => f.id)).size === all.length, 'every record has its own v4 UUID');
  ok(all.filter(f => f[EXT]?.source).every(f => f[EXT].source.license && f[EXT].source.attribution), 'every drawn record carries its license and attribution');
  const lift = t.unit.filter(u => u.properties.category === 'elevator'), r = t.relationship[0].properties;
  eq([lift.length, r.direction, r.intermediary.map(x => x.id)], [3, 'undirected', lift.map(u => u.id)], 'the elevator is a unit on each floor, linked through all of them');
  ok(![r.origin.id, r.destination.id].some(x => lift.some(u => u.id === x)), 'and the link runs from hall to hall');
  const gate = t.amenity.find(a => a.properties.category === 'boardinggate.aircraft'); eq([gate.properties.name.en, gate.properties.alt_name.en], ['52', 'Gate lounge'], 'a gate is named by its number');
  eq(t.occupant.map(o => [o.properties.name.en, o.properties.category]), [['News & Co', 'newspapersandmagazines'], ['Diner', 'restaurant']], 'named shops and food are occupants');
  const links = t.amenity.filter(a => a.properties.category === 'elevator'); ok(links.length === 3 && new Set(links.map(a => a.properties.correlation_id)).size === 1, 'the elevator pin is correlated across floors');
  const files = imdfFiles(c.imdf, '2026-01-02T03:04:05Z'), manifest = JSON.parse(files[0].text);
  eq([files[0].name, manifest.version, manifest.extensions], ['manifest.json', '1.0.0', [EXTENSION]], 'the archive starts with an IMDF 1.0.0 manifest');
  ok(['address', 'venue', 'building', 'footprint', 'level', 'unit'].every(n => files.some(f => f.name === n + '.geojson')), 'and holds the core files');
  // There and back.
  const strip = f => { const { imdf, std, ...rest } = f; return JSON.stringify(rest, Object.keys(rest).sort()); };
  const packed = await readZip(writeZip(files)), back = importImdf(blank(), readImdf(packed));
  eq(back.doc.features.map(strip).sort(), d.features.map(strip).sort(), 'an exported archive reads back as the same features');
  eq(back.doc.floors.map(f => [f.id, f.short, f.level]), d.floors.map(f => [f.id, f.short, f.level]), 'and the same floors, 3A at 3.5');
  eq(Object.values(buildImdf(back.doc).data).flat().map(f => f.id).sort(), all.map(f => f.id).sort(), 'and exports again under the same IDs');
  const again = importImdf(back.doc, readImdf(packed)); eq([again.added, again.doc.features.length], [0, d.features.length], 'reading it twice adds nothing');
  eq(importImdf(blank(), readImdf([{ name: 'x.json', text: imdfJson(c.imdf, '2026-01-02T03:04:05Z') }])).added, d.features.length, 'the one-file form reads the same');
  // Someone else edited the file: their words win over the extension's.
  const edited = structuredClone(t), unit = edited.unit.find(u => u.properties.name?.en === 'News & Co'); unit.properties.name.en = 'Books'; unit.properties.category = 'lounge';
  const f = importImdf(blank(), { data: edited }).doc.features.find(x => x.name === 'Books'); eq([f.type, f.cat], ['unit', 'lounge'], 'an outside edit is read, not the old extension');
  // The importer profile speaks imdf_to_indoor.py's own category.
  const kova = checkDoc(d, { profile: 'kova' }); ok(kova.imdf.data.amenity.some(a => a.properties.category === 'gate') && !kova.errors.imdf && !IMDF_CATEGORIES.amenity.has('gate'), 'the Kova profile writes "gate", which strict IMDF does not have');
  ok(ids['3A'] !== undefined && checkDoc(d).issues.some(i => i.code === 'floor-number' && /3\.5/.test(i.text)), 'the checks say the apps show 3A as 3.5');
}
{ // A plain IMDF file from elsewhere.
  const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, F = (feature_type, n, geometry, properties) => ({ id: id(n), type: 'Feature', feature_type, geometry, properties }), P = p => ({ type: 'Point', coordinates: p });
  const level = (n, ordinal, short) => F('level', n, box(-50, -50, 100, 100), { category: 'unspecified', ordinal, outdoor: false, name: { en: 'Level ' + short }, short_name: { en: short }, building_ids: [id(2)] });
  const lift = (n, l) => F('unit', n, box(0, 0, 4, 4), { category: 'elevator', level_id: id(l) });
  const list = [F('venue', 1, box(-60, -60, 120, 120), { category: 'airport', name: { en: 'X' }, address_id: id(9) }), F('address', 9, null, address), F('building', 2, null, { category: 'unspecified', name: { en: 'Main' } }), F('footprint', 3, box(-50, -50, 100, 100), { category: 'ground', building_ids: [id(2)] }),
    level(4, 0, '1'), level(5, 1, '2'), F('unit', 6, box(-50, -50, 100, 40), { category: 'walkway', level_id: id(4) }), F('unit', 7, box(-50, 0, 10, 10), { category: 'kitchen', name: { en: 'Kitchen' }, level_id: id(5) }), lift(10, 4), lift(11, 5),
    F('amenity', 12, P(at(0, -40)), { category: 'boardinggate.aircraft', name: { en: 'A1' }, unit_ids: [id(6)] }), F('anchor', 13, P(at(5, -40)), { unit_id: id(6) }), F('occupant', 14, null, { category: 'coffee', name: { en: 'Beans' }, hours: 'Mo-Su 06:00-20:00', anchor_id: id(13) }), F('opening', 15, { type: 'LineString', coordinates: [at(0, -50), at(2, -50)] }, { category: 'pedestrian', level_id: id(4) })];
  const r = importImdf(blank(), readImdf([{ name: 'all.json', text: JSON.stringify(list) }]), 'them.zip'), d = r.doc;
  eq(d.floors.map(f => [f.short, f.level, f.ordinal]), [['1', 1, 0], ['2', 2, 1]], 'floors follow their signs when those rise with the ordinals');
  eq(d.features.map(f => [f.type, f.cat, f.name || f.ref, f.floors.length]), [['outline', 'terminal', 'Main', 0], ['unit', 'corridor', '', 1], ['unit', 'room', 'Kitchen', 1], ['connector', 'elevator', '', 2], ['place', 'gate', 'A1', 1], ['place', 'cafe', 'Beans', 1]], 'its records become Studio features, the elevator joined across floors');
  eq(d.extra.map(x => x.feature_type), ['opening'], 'doors are kept for the next export');
  const c = checkDoc(d); ok(c.errors.imdf > 0 && c.errors.cells > 0 && c.issues.some(i => i.code === 'license'), 'it cannot be exported until someone says what license it has');
  const src = d.features[0].src, fixed = { ...d, sources: { ...d.sources, [src]: { ...d.sources[src], name: 'Port Authority', license: 'CC-BY-4.0', attribution: 'Port Authority' } } }, t = checkDoc(fixed);
  eq(t.issues.filter(i => i.level === 'error').map(i => i.text), [], 'then it can');
  ok(t.imdf.data.unit.some(u => u.id === id(7) && u.properties.category === 'kitchen') && t.imdf.data.occupant[0].properties.hours === 'Mo-Su 06:00-20:00' && t.imdf.data.opening.length === 1, 'and its own IDs, categories, hours and doors come back out');
  throws(() => readImdf([{ name: 'manifest.json', text: '{"version":"2.0.0"}' }, { name: 'a.geojson', text: JSON.stringify(list) }]), /2\.0\.0/, 'another IMDF version is refused');
  throws(() => readImdf([{ name: 'a.json', text: '{"type":"FeatureCollection","features":[]}' }]), /No IMDF/, 'a file with no IMDF records is refused');
}

// ---- The validator -----------------------------------------------------------------------------------------------------------------
{
  const { d, ids } = plan(), codes = (doc, more) => checkDoc(doc, more).issues.filter(i => i.level === 'error').map(i => i.code), patch = (name, p) => M.updateFeature(d, feature(d, name).id, p);
  ok(codes(patch('News & Co', { geom: { type: 'Polygon', coordinates: [[at(0, 0), at(9, 9), at(9, 0), at(0, 9), at(0, 0)]] } })).includes('geometry'), 'a crossed room is an error');
  ok(codes(patch('News & Co', { floors: [] })).includes('unit-floor'), 'a room with no floor is an error');
  ok(codes(patch('News & Co', { floors: ['gone'] })).includes('floor-missing'), 'so is one on a floor that is gone');
  ok(codes(patch('News & Co', { src: '' })).includes('source'), 'so is one with no source');
  const src = s => ({ ...d, sources: { ...d.sources, survey: { ...d.sources.survey, ...s } } });
  ok(codes(src({ license: '' })).includes('license') && codes(src({ license: 'All rights reserved' })).includes('license'), 'a missing or unknown license is an error');
  ok(codes(src({ attribution: '' })).includes('attribution'), 'a missing attribution is an error');
  for (const s of [{ name: 'Google Maps' }, { url: 'https://maps.apple.com/x' }, { note: 'traced from Mapbox' }]) ok(codes(src(s)).includes('source-forbidden'), 'a commercial map is refused: ' + JSON.stringify(s));
  ok(!M.forbiddenSource({ name: 'Survey', note: 'measured at Gate 5, here and there' }), 'ordinary words are not');
  ok(codes(src({ license: 'LicenseRef-Venue-Permission' })).includes('permission'), 'venue permission needs a note saying whose');
  ok(codes({ ...d, venue: { ...d.venue, category: '' } }).includes('CategoryMustBePresent') && codes({ ...d, venue: { ...d.venue, address: { ...address, province: 'NY' } } }).includes('InvalidIsoProvinceCode'), 'the venue needs a category and a real ISO address');
  ok(codes({ ...d, features: d.features.filter(f => f.type !== 'outline') }).includes('VenueMustHaveBuilding'), 'IMDF needs a building outline');
  ok(checkDoc(M.addFeature(d, M.makeFeature('unit', 'room', box(-45, 5, 20, 5), { floors: [ids['3A']], src: 'survey' }))).issues.some(i => i.code === 'UnitsShouldNotOverlap'), 'overlapping rooms are a warning');
  // Broken records, as another tool might write them.
  const raw = fn => { const t = structuredClone(checkDoc(d).imdf.data); fn(t); return checkImdf(t).filter(i => i.level === 'error').map(i => i.code); };
  ok(raw(t => { t.unit[0].properties.level_id = M.uuid(); }).includes('ReferencedFeatureIDMustBeResolvable'), 'a unit on a missing level');
  ok(raw(t => { t.unit[1].id = t.unit[0].id; }).includes('FeatureIdMustBeUnique'), 'a repeated ID');
  ok(raw(t => { t.unit[0].id = 'u1'; }).includes('InvalidFeatureID'), 'an ID that is not a UUID');
  ok(raw(t => { t.level[0].geometry.coordinates[0].pop(); }).includes('FileMustBeValidGeoJSON'), 'an open polygon');
  ok(raw(t => { t.level[0].properties.ordinal = 3.5; }).includes('OrdinalMustBeInteger'), 'a fractional ordinal');
  ok(raw(t => { t.amenity[0].properties.category = 'gate'; }).includes('CategoryMustBeValid'), 'a category IMDF does not have');
  ok(raw(t => { t.unit.find(u => u.properties.category === 'room').geometry = box(200, 0, 10, 10); }).includes('UnitMustBeCoveredByReferencedLevel'), 'a room outside its level');
  // Places with nothing under them are named, not given an invented room; one click adds the areas.
  const bare = { ...d, features: d.features.filter(f => f.type !== 'unit') }, need = floorAreasNeeded(bare); ok(need.length === 2 && checkDoc(bare).issues.some(i => i.code === 'no-unit'), 'floors with places but no areas are listed');
  const filled = { ...bare, features: [...bare.features, ...need.map(n => M.makeFeature('unit', 'area', n.outline.geom, { floors: [n.floor], src: 'survey' }))] }; eq([codes(filled), floorAreasNeeded(filled).length], [[], 0], 'the suggested areas fix them');
}

{ // What is already wrong in the published map does not hold up someone else's edit to it.
  const bow = [at(0, 0), at(9, 9), at(9, 0), at(0, 5), at(0, 0)], old = importCells(blank(), around({ [KEY]: cell([terminal, way(21, box(0, 0, 9, 9), { indoor: 'room' }), way(22, { type: 'Polygon', coordinates: [bow] }, { indoor: 'room', level: '1' })]) })).doc, c = checkDoc(old);
  eq([c.errors.cells, c.issues.some(i => i.code === 'geometry' && i.for === 'imdf')], [0, true], 'a published room with no floor or a crossed ring blocks IMDF at most');
  const room = old.features.find(f => f.osm.id === '22'), again = checkDoc(M.updateFeature(old, room.id, { geom: { type: 'Polygon', coordinates: [[at(0, 0), at(8, 9), at(9, 0), at(0, 5), at(0, 0)]] } })); eq(again.errors.cells, 1, 'editing it without mending it does');
}

// ---- Drafts, undo, ZIP ---------------------------------------------------------------------------------------------------------------
{
  const { d } = plan(), again = M.readDoc(JSON.parse(JSON.stringify(d))); eq([again.dropped, JSON.stringify(again.doc)], [0, JSON.stringify(d)], 'a draft reads back exactly');
  const bad = JSON.parse(JSON.stringify(d)); bad.features[0].geom.coordinates[0][0] = ['x', null]; bad.features[1].cat = '__proto__'; bad.features[2].id = 'no'; bad.features[3].sub = { a: 1 }; bad.features[3].imdf = { x: '<b>' };
  const r = M.readDoc(bad); eq([r.dropped, r.doc.features.length, r.doc.features[0].sub, r.doc.features[0].imdf], [3, d.features.length - 3, '', {}], 'damaged features are dropped and odd fields emptied');
  throws(() => M.readDoc({ v: 99, venue: {}, features: [], floors: [] }), /newer version/, 'a project from a newer version is refused');
  const h = M.history(d); h.commit(M.removeFeatures(d, [d.features[0].id])); ok(h.canUndo && !h.canRedo && h.undo() === d && h.canRedo && h.redo().features.length === d.features.length - 1, 'undo and redo');
}
{
  const files = [{ name: 'a.json', text: '{"é":"✓"}' }, { name: 'd/b.geojson', text: 'x'.repeat(9000) }], bytes = writeZip(files); eq(await readZip(bytes), files, 'a ZIP reads back');
  const { deflateRawSync } = await import('node:zlib'), { crc32 } = await import('../js/studio/zip.js'); ok(typeof deflateRawSync === 'function' && crc32(new TextEncoder().encode('123456789')) === 0xCBF43926, 'CRC-32 check value');
  // The same archive, deflated by zlib: rebuild the first entry's record by hand.
  const plain = new TextEncoder().encode(files[1].text), packed = deflateRawSync(plain), one = writeZip([files[1]]), v = new DataView(one.buffer), head = 30 + files[1].name.length, z = new Uint8Array(one.length - plain.length + packed.length), tail = one.subarray(head + plain.length);
  v.setUint16(8, 8, true); v.setUint32(18, packed.length, true); z.set(one.subarray(0, head)); z.set(packed, head); z.set(tail, head + packed.length);
  const w = new DataView(z.buffer), c = head + packed.length; w.setUint16(c + 10, 8, true); w.setUint32(c + 20, packed.length, true); w.setUint32(z.length - 6, c, true);
  eq(await readZip(z), [files[1]], 'a compressed ZIP reads too');
  const hurt = bytes.slice(); hurt[40] ^= 1; for (const [b, m] of [[hurt, 'a damaged ZIP'], [bytes.subarray(0, 60), 'a cut-off ZIP']]) { let e = null; try { await readZip(b); } catch (x) { e = x; } ok(/cannot be read/.test(e?.message), m + ' is refused'); }
}
{ for (const [k, c] of Object.entries({ ...M.CATEGORIES, ...M.CONNECTORS })) for (const t of ['unit', 'amenity', 'occupant']) if (c[t]) ok(IMDF_CATEGORIES[t].has(c[t]), `${k}: ${c[t]} is an IMDF ${t} category`); ok(Object.values(M.SHOPS).every(v => IMDF_CATEGORIES.occupant.has(v)) && Object.keys(M.VENUE_CATEGORIES).every(v => IMDF_CATEGORIES.venue.has(v)), 'shop and venue categories are IMDF ones'); }

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
