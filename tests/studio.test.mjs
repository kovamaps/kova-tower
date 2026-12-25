// Floor Plan Studio's data rules: cell files in and out, IMDF in and out, the validator, drafts and ZIP files.
// No dependencies: node tests/studio.test.mjs
import * as M from '../js/studio/model.js';
import * as G from '../js/studio/geo.js';
import { importCells, importElements, exportCells, parseCell, cellFile, cellKeyOf, hiddenIn, openProject, kindWith, derived, sameGeometry } from '../js/studio/cells.js';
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
{ // Found by random edits and damaged files
  const { doc } = importCells(blank(), around({ [KEY]: cell([terminal, node(7, at(0, 0), { highway: 'elevator', level: '3' })]) })), lift = doc.features.find(f => f.cat === 'elevator');
  const out = JSON.parse(exportCells(M.updateFeature(doc, lift.id, { ref: 'E1' })).files.find(f => f.key === KEY).text).elements.find(e => e.id === 7);
  eq(out.tags, { highway: 'elevator', level: '3', ref: 'E1' }, 'numbering a published elevator adds the number and nothing else');
  throws(() => readImdf([{ name: 'unit.geojson', text: '{"type":"FeatureCollection","features":{"a":1}}' }]), /not a list/, 'IMDF features that are not a list are refused in words');
  throws(() => openProject({ ...doc, base: { ...doc.base, [KEY]: '{"elements":' } }), /published cells saved/, 'a project with damaged cells is refused when opened');
}
// ---- Review round 1 -----------------------------------------------------------------------------------------------------
const atm = (id, x, tags = {}) => node(id, at(x, 0), { amenity: 'atm', level: '1', ...tags }), OSM = { osm_base: '2026-12-01T00:00:00Z' };
const cellOut = d => JSON.parse(exportCells(d).files.find(f => f.key === KEY).text).elements;
{ // Element numbers in a file that is not a published cell never stand for published elements.
  let d = importElements(blank(), cell([atm(1, 0, { name: 'A' })], OSM), 'a.json').doc; d = M.removeFeatures(d, [d.features[0].id]);
  d = importCells(d, around({ [KEY]: cell([atm(1, 20, { name: 'B' })]) })).doc;
  eq([d.features.map(f => f.name), cellOut(d).length, exportCells(d).removed], [['B'], 1, 0], 'deleting a feature from another file deletes nothing published');
  let e = importElements(blank(), cell([atm(1, 0, { name: 'A' })], OSM), 'a.json').doc; e = importCells(e, around({ [KEY]: cell([atm(1, 20, { name: 'B' })]) })).doc;
  eq([e.features.map(f => [f.name, !!f.osm]), exportCells(e).changed, cellOut(e).map(x => x.tags.name).sort(), new Set(cellOut(e).map(x => x.id)).size], [[['A', false], ['B', true]], 0, ['A', 'B'], 2], 'the same number for two things makes two things');
  let g = importCells(blank(), around({ [KEY]: cell([atm(1, 20, { name: 'B' })]) })).doc; g = importElements(g, cell([atm(1, 0, { name: 'A' }), atm(1, 20, { name: 'B' })], OSM), 'a.json').doc;
  eq([g.features.map(f => f.name), exportCells(g).changed], [['B', 'A'], 0], 'in either order, and the same thing is not added twice');
  let h = importCells(blank(), around({ [KEY]: cell([atm(1, 20, { name: 'B' })]) })).doc; h = M.removeFeatures(h, [h.features[0].id]); eq([exportCells(h).removed, cellOut(h)], [1, []], 'a published feature can still be deleted');
}
{ // A sign read from one element is not written onto its neighbours.
  const text = cell([atm(1, 0, { 'level:ref': 'G' }), atm(2, 20)]); let d = importCells(blank(), around({ [KEY]: text })).doc;
  eq([d.floors[0].short, exportCells(d).changed, exportCells(d).files.find(f => f.key === KEY).text === text], ['G', 0, true], 'an unedited cell with one signed element is untouched');
  d = M.updateFloor(d, d.floors[0].id, { short: 'L' }); eq(cellOut(d).map(e => e.tags['level:ref']), ['L', 'L'], 'changing the sign writes it');
  d = openProject(JSON.parse(JSON.stringify(importCells(blank(), around({ [KEY]: text })).doc))).doc; eq(exportCells(d).changed, 0, 'also after the draft is saved and read back');
}
{ // Damaged numbers and shapes end quickly.
  eq([M.parseLevels('9007199254740992-9007199254740992'), M.parseLevels('1e9'), M.parseLevels('99999'), M.parseLevels('-1-1'), M.levelFromSign('99999')], [[], [], [], [-1, 0, 1], null], 'impossible floor numbers are not floors');
  const world = { type: 'Polygon', coordinates: [[[-179, -89], [179, -89], [179, 89], [-179, 89], [-179, -89]]] };
  const r = importElements(blank(), cell([way(1, world, { indoor: 'room', level: '1' })], OSM)); eq([r.added, r.kept, M.cleanGeometry(world)], [0, 1, null], 'a room as large as the world is not read');
  ok(checkDoc(M.addFeature(blank(), M.makeFeature('unit', 'room', world))).issues.some(i => i.code === 'too-big'), 'and the checks name one');
}
{ // Where a file says it came from.
  const load = tags => importCells(blank(), around({ [KEY]: cell([atm(1, 0, tags)]) })).doc, codes = d => checkDoc(d).issues.filter(i => i.level === 'error' && i.for === 'both').map(i => i.code);
  ok(codes(load({ source: 'Google Maps' })).includes('source-forbidden') && checkDoc(load({ source: 'Google Maps' })).errors.cells > 0, 'a cell that names Google Maps is refused, license or not');
  eq([load({ source: 'survey' }).features[0].src, load({ source: 'Bing' }).features[0].src, exportCells(load({ source: 'survey' })).changed], ['osm', 'osm', 0], 'an OpenStreetMap mapper\'s own note is left alone');
  ok(codes(load({ 'source:attribution': 'Someone' })).includes('license'), 'half a source has to be completed');
  const u = importElements(blank(), cell([atm(1, 0)]), 'mystery.json').doc; ok(u.features[0].src !== 'osm' && codes(u).includes('source') && codes(u).includes('license'), 'a file of unknown origin has to be explained');
  eq(importElements(blank(), cell([atm(1, 0)], OSM), 'x.json').doc.features[0].src, 'osm', 'one from the pipeline does not');
}
{ // IMDF records Studio cannot edit: kept when sound, dropped when not, never a crash.
  const built = checkDoc(plan().d).imdf, id = n => M.stableUuid('kept', n), files = extra => [...imdfFiles(built, 'x'), { name: 'more.json', text: JSON.stringify({ type: 'FeatureCollection', features: extra }) }];
  const rec = (n, type, geometry, properties) => ({ id: id(n), type: 'Feature', feature_type: type, geometry, properties }), door = { type: 'LineString', coordinates: [at(0, -10), at(2, -10)] }, level = built.data.level[0].id, units = built.data.unit.map(u => ({ id: u.id, feature_type: 'unit' }));
  const read = extra => importImdf(blank(), readImdf(files(extra)), 'other.zip').doc;
  eq(read([rec(1, 'opening', door, { category: 'pedestrian' }), rec(2, 'relationship', null, { category: 'stairs', direction: 'undirected', origin: units[0], destination: units[1], intermediary: 1 }), rec(3, 'opening', null, { category: 'pedestrian', level_id: level }), rec(4, 'fixture', door, { category: 'wall', level_id: level })]).extra, [], 'incomplete or malformed records are skipped');
  let d = read([rec(1, 'opening', door, { category: 'pedestrian', level_id: level })]); const c = checkDoc(d);
  eq([d.extra.length, c.imdf.data.opening.length, 'src' in c.imdf.data.opening[0], c.issues.filter(i => /license|source/.test(i.code)).length > 0], [1, 1, false, true], 'a sound door is kept, and its source has to be named');
  const k = d.extra[0].src; d = { ...d, sources: { ...d.sources, [k]: { ...M.SOURCE_PRESETS.survey } } }; const c2 = checkDoc(d); eq([c2.errors.imdf, c2.imdf.data.opening[0][EXT].source.license], [0, 'LicenseRef-Kova-Survey'], 'then it exports with it');
  const gone = checkDoc(M.removeFloor(d, d.floors.find(f => Object.values(f.imdf || {}).includes(level)).id)); eq([gone.imdf.data.opening.length, gone.errors.imdf, gone.issues.some(i => i.code === 'kept-out')], [0, 0, true], 'a door whose floor is deleted goes with it, and is named');
  eq(openProject(JSON.parse(JSON.stringify({ ...d, extra: [...d.extra, { id: id(9), feature_type: 'opening', properties: {} }] }))).doc.extra.length, 1, 'a project cannot bring one in damaged');
}
{ // Holes.
  const holed = (...holes) => ({ type: 'Polygon', coordinates: [box(0, 0, 20, 20).coordinates[0], ...holes.map(h => h.coordinates[0])] });
  eq([ringProblem(holed(box(5, 5, 5, 5))), /outside/.test(ringProblem(holed(box(40, 40, 5, 5)))), /outside/.test(ringProblem(holed(box(15, 5, 10, 5)))), /overlap/.test(ringProblem(holed(box(5, 5, 5, 5), box(7, 7, 5, 5)))), /area/.test(ringProblem(holed(box(0, 0, 20, 20))))], ['', true, true, true, true], 'holes must be inside and apart');
  let d = importCells(blank(), around({ [KEY]: cell([way(3, box(0, 0, 20, 20), { indoor: 'room', level: '1', wheelchair: 'yes' }), { type: 'relation', id: 3, tags: { type: 'route' }, members: [] }]) })).doc;
  d = M.updateFeature(d, d.features[0].id, { geom: holed(box(5, 5, 5, 5)) }); const out = cellOut(d), rel = out.find(e => e.tags.type === 'multipolygon');
  eq([out.length, out.some(e => e.type === 'way'), rel.type, rel.id !== 3, rel.tags.wheelchair, exportCells(d).missing], [2, false, 'relation', true, 'yes', []], 'a room given a hole becomes a relation with an id of its own');
}
{ // A category changed in another tool wins, in Studio and in cells.
  const built = checkDoc(plan().d).imdf, data = structuredClone(built.data);
  data.amenity.find(a => a.properties.category === 'atm').properties.category = 'information'; data.occupant.find(o => o.properties.name.en === 'Diner').properties.category = 'cafe';
  const d = importImdf(blank(), { data }).doc; eq([d.features.some(f => f.cat === 'atm'), d.features.some(f => f.type === 'place' && f.cat === 'information'), feature(d, 'Diner').cat], [false, true, 'cafe'], 'pins and tenants take the new category');
  data.amenity.filter(a => a[EXT].derived && a.properties.category === 'restroom').forEach(a => { a.properties.category = 'information'; });
  ok(importImdf(blank(), { data }).doc.features.some(f => f.type === 'unit' && f.cat === 'information'), 'a room takes its pin\'s');
}
// ---- Review round 2 -----------------------------------------------------------------------------------------------------
{ // A feature from another file stands for a published element only when that changes nothing.
  const both = (mine, theirs, file = OSM) => { const d = importCells(importElements(blank(), cell([atm(1, 0, mine)], file), 'a.json').doc, around({ [KEY]: cell([atm(1, 0, theirs)]) })).doc; return [d.features.length, exportCells(d).changed, checkDoc(d).issues.some(i => i.code === 'source-forbidden')]; };
  eq([both({}, {}), both({ level: '2' }, {}), both({ ref: '9' }, {}), both({ operator: 'X' }, {}), both({}, { source: 'Google Maps' })], [[1, 0, false], [2, 0, false], [2, 0, false], [1, 0, false], [2, 0, true]], 'floors, numbers and sources all count');
}
{ // Whatever can be made can be read back.
  const back = d => openProject(JSON.parse(JSON.stringify(d))).doc;
  let d = importCells(blank(), around({ [KEY]: cell([atm(1, 0)]) })).doc; d = M.updateFloor(d, d.floors[0].id, { level: 2, ordinal: 2 }); d = importElements(d, cell([atm(2, 20)], OSM)).doc;
  eq([new Set(d.floors.map(f => f.id)).size, back(d).floors.length], [2, 2], 'a renumbered floor and a new one with its old number are two floors');
  let e = blank(); for (const [short, level] of [['199', 199], ['200', 200], ['199A', 199.5]]) e = M.addFloor(e, { short, level }).doc; eq(back(e).floors.map(f => f.ordinal), [199, 200, 201], 'the top floors survive a mezzanine');
  const many = Array.from({ length: M.MAX_FEATURES + 1 }, (_, i) => atm(i + 1, i % 50)); throws(() => importElements(blank(), cell(many, OSM)), /more than one plan can hold/, 'too many cells\' elements are refused');
  const b = checkDoc(plan().d).imdf.data, a0 = b.amenity[0]; throws(() => importImdf(blank(), { data: { ...b, amenity: Array.from({ length: M.MAX_FEATURES }, (_, i) => ({ ...a0, id: M.stableUuid('many', i), kova_studio: undefined, geometry: { type: 'Point', coordinates: at(i % 90 - 45, -20 - i / 1e3) } })) } }), /more than one plan can hold/, 'and too many IMDF records');
}
{ // Kept records hold the standard's properties and nothing else.
  const base = { id: M.stableUuid('k', 1), feature_type: 'opening', geometry: { type: 'LineString', coordinates: [at(0, 0), at(2, 0)] } }, p = { category: 'pedestrian', level_id: M.stableUuid('l') };
  const x = M.cleanRecord({ ...base, properties: { ...p, intermediary: 1, origin: 5, junk: {}, accessibility: 'x', door: { type: 'open', automatic: 'yes' } } }, 's');
  eq(x.properties, { category: 'pedestrian', accessibility: null, access_control: null, door: { type: 'open', automatic: null, material: null }, name: null, alt_name: null, display_point: null, level_id: p.level_id }, 'an opening has an opening\'s properties'); eq(M.recordLinks(x), [[p.level_id, 'level']], 'and names its level');
  eq(M.cleanRecord({ ...base, feature_type: 'geofence', geometry: box(0, 0, 5, 5), properties: { category: 'concourse', level_ids: 7 } }, 's'), null, 'a damaged reference is refused');
}
{ // Long numbers survive anywhere in the file, and so does everything else about an element nobody edited.
  const big = '9223372036854775807', text = cell([atm(1, 0), 'REL', 'WAY']).replace('"REL"', `{"type":"relation","id":-${big},"tags":{"type":"site","id":"7","n":"${big}"},"members":[{"type":"node","ref":${big},"id":5,"role":""}]}`).replace('"WAY"', `{"type":"way","id":8,"nodes":[${big},2],"tags":{"note":"x"}}`);
  let d = importCells(blank(), around({ [KEY]: text })).doc; d = M.updateFeature(d, d.features[0].id, { name: 'New' }); const out = exportCells(d).files.find(f => f.key === KEY).text;
  for (const bit of [`"ref":${big}`, `"id":-${big}`, `"n":"${big}"`, `"nodes":[${big},2]`, '"id":"7"', '"id":5,']) ok(out.includes(bit), 'kept exactly: ' + bit);
}
{ const src = s => importCells(blank(), around({ [KEY]: cell([atm(1, 0, { source: s })]) })).doc.features[0].src; eq(['Bing', 'bing aerial; survey', 'Bing;Google Maps', 'survey, google'].map(s => src(s) === 'osm'), [true, true, false, false], 'every name in a source tag is checked');
  const d = importCells(blank(), around({ [KEY]: cell([atm(1, 0)]) })).doc; eq(openProject({ ...d, sources: { ...d.sources, osm: { ...M.SOURCE_PRESETS.survey } } }).doc.sources.osm, M.SOURCE_PRESETS.osm, 'the OpenStreetMap source cannot become something else');
  const t = Object.fromEntries([['source', 'name'], ['source:license', 'license'], ['source:attribution', 'attribution'], ['source:url', 'url']].map(([k, n]) => [k, M.SOURCE_PRESETS.osm[n]])); eq(exportCells(importCells(blank(), around({ [KEY]: cell([atm(1, 0, t)]) })).doc).changed, 0, 'an element that spells OpenStreetMap out keeps its tags'); }
{ // Rings may touch at a point, not along an edge, and may not cut the shape in two.
  const outer = box(0, 0, 20, 20).coordinates[0], r = (...holes) => ringProblem({ type: 'Polygon', coordinates: [outer, ...holes] }), h = (...p) => [...p, p[0]].map(q => at(...q));
  eq([/along/.test(r(h([0, 5], [5, 5], [5, 10], [0, 10]))), r(h([0, 5], [5, 3], [5, 8])), /cut in two/.test(r(h([0, 10], [10, 5], [20, 10], [10, 15]))), /share an edge/.test(r(h([5, 5], [8, 5], [8, 8], [5, 8]), h([8, 5], [12, 5], [12, 8], [8, 8])))], [true, '', true, true], 'holes against edges');
  ok(/share an edge/.test(ringProblem({ type: 'MultiPolygon', coordinates: [[box(0, 0, 5, 5).coordinates[0]], [box(5, 1, 5, 5).coordinates[0]]] })), 'and parts side by side');
}
{ // A room's pin turned into something no room can be stays, and stays changed.
  const data = structuredClone(checkDoc(plan().d).imdf.data), pin = data.amenity.find(a => a[EXT].derived && a.properties.category === 'restroom'); pin.properties.category = 'atm';
  const d = importImdf(blank(), { data }).doc, again = checkDoc(openProject(JSON.parse(JSON.stringify(d))).doc).imdf.data;
  eq([d.features.some(f => f.type === 'unit' && f.cat === 'restroom'), again.amenity.find(a => a.id === pin.id)?.properties.category, again.amenity.some(a => a.properties.category === 'restroom')], [true, 'atm', false], 'the room and the new pin are both there');
  data.amenity[0].properties.category = 'constructor'; data.unit[0].properties.category = '__proto__'; data.occupant[0].properties.category = 'toString'; ok(checkDoc(importImdf(blank(), { data }).doc).imdf, 'odd category names are only names');
}
// ---- Review round 3 -----------------------------------------------------------------------------------------------------
{ // Neighbouring cells hold different copies of one element; the one in its own cell counts, whenever it arrives.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), pin = tags => cell([node(1, p, { amenity: 'atm', ...tags })]);
  const old = importCells(blank(), { [other]: pin({ name: 'OLD', level: '1' }) }).doc, now = { [home]: pin({ name: 'NEW', level: '2', source: 'Google Maps' }) };
  let d = importCells(old, now).doc; eq([d.features.length, d.features[0].name, M.floorsOf(d, d.features[0]).map(f => f.level), exportCells(d).changed, checkDoc(d).issues.some(i => i.code === 'source-forbidden')], [1, 'NEW', [2], 0, true], 'an untouched feature follows it');
  d = importCells(M.updateFeature(old, old.features[0].id, { ref: '7' }), now).doc; const out = JSON.parse(exportCells(d).files.find(f => f.key === home).text).elements[0].tags; eq(out, { amenity: 'atm', name: 'NEW', level: '2', source: 'Google Maps', ref: '7' }, 'an edited one keeps the edit and takes the rest');
}
{ // Floors that trade places take their signs along.
  let d = importCells(blank(), around({ [KEY]: cell([atm(1, 0, { level: '1;2', 'level:ref': 'L1;L2' })]) })).doc; eq(exportCells(d).changed, 0, 'signs as published');
  d = M.moveFloor(d, d.floors[0].id, 1); eq([d.floors.map(f => f.short), cellOut(d)[0].tags['level:ref']], [['L2', 'L1'], 'L2;L1'], 'moving a floor rewrites them'); eq(importCells(blank(), around({ [KEY]: exportCells(d).files.find(f => f.key === KEY).text })).doc.floors.map(f => f.short), ['L2', 'L1'], 'and they read back so');
}
{ // One floor's pin or room changed in another tool leaves the other floors alone.
  const p0 = plan().d, room = p0.features.find(f => f.cat === 'restroom'), d0 = M.updateFeature(p0, room.id, { floors: [p0.floors[0].id, p0.floors[2].id] }), data = structuredClone(checkDoc(d0).imdf.data);
  const pins = data.amenity.filter(a => a.properties.category === 'restroom'), cats = d => checkDoc(d).imdf.data.amenity.filter(a => pins.some(x => x.id === a.id)).map(a => a.properties.category), read = x => importImdf(blank(), { data: x }).doc;
  eq(cats(read(data)), ['restroom', 'restroom'], 'unchanged pins');
  let x = structuredClone(data); x.amenity.find(a => a.id === pins[1].id).properties.category = 'information'; eq(cats(read(x)), ['restroom', 'information'], 'one changed pin changes one floor');
  x = structuredClone(data); for (const q of pins) x.amenity.find(a => a.id === q.id).properties.category = 'information'; eq([cats(read(x)), read(x).features.filter(f => f.cat === 'information' && f.type === 'unit').length], [['information', 'information'], 1], 'both changed change the room');
  x = structuredClone(data); const rooms = x.unit.filter(u => u.properties.category === 'restroom'); rooms[1].properties.name = { en: 'Annex' }; const r = read(x); eq(checkDoc(r).imdf.data.unit.filter(u => u.properties.category === 'restroom').map(u => u.properties.name?.en || ''), ['', 'Annex'], 'one renamed room renames one floor');
}
{ // Details that are not IMDF never reach an export.
  const data = structuredClone(checkDoc(plan().d).imdf.data), u = data.unit[0], v = data.unit[1]; delete u[EXT]; Object.assign(u.properties, { accessibility: 42, restriction: { bad: 1 } }); Object.assign(v.properties, { restriction: 'employeesonly', accessibility: ['wheelchair'] });
  const r = importImdf(blank(), { data }), out = checkDoc(r.doc).imdf.data.unit, by = id => out.find(x => x.id === id).properties;
  eq([by(u.id).accessibility, by(u.id).restriction, by(v.id).restriction, by(v.id).accessibility, r.notes.some(n => /2 details do not fit/.test(n))], [null, null, 'employeesonly', ['wheelchair'], true], 'bad ones are dropped and said, good ones are kept, edits to them included');
  Object.assign(data.unit[2].properties, { accessibility: 5 }); ok(checkImdf(data).some(i => i.code === 'AccessibilityMustBeValid'), 'and the validator would name one');
}
{ // A file name says nothing about where data came from, and a note Studio wrote is no permission.
  const files = around({ [KEY]: cell([atm(1, 0, { source: 'SurveyCo' })]) }), hand = importCells(blank(), files, 'Imported from x.json').doc; ok(checkDoc(hand).issues.some(i => i.code === 'license') && hand.sources[hand.features[0].src].name === 'SurveyCo', 'a cell opened from disk has to be explained');
  eq(importCells(blank(), around({ [KEY]: cell([atm(1, 0)], OSM) }), 'Imported from x.json').doc.features[0].src, 'osm', 'unless it says it is OpenStreetMap data');
  const venue = note => importCells(blank(), around({ [KEY]: cell([atm(1, 0, { source: 'Plan', 'source:license': 'LicenseRef-Venue-Permission', 'source:attribution': 'V', ...note })]) })).doc, codes = d => checkDoc(d).issues.map(i => i.code);
  eq([codes(venue({})).includes('permission'), codes(venue({ 'source:note': 'Ms. A, 2026-12-01' })).includes('permission')], [true, false], 'permission needs its own words, which cells carry');
}
{ // Direction, reserved characters and untouched drafts.
  const text = exportCells(importCells(plan().d, Object.fromEntries(exportCells(plan().d).missing.map(k => [k, null]))).doc).files.map(f => f.text).join(''); ok(/"conveying":"forward","incline":"up"/.test(text), 'an escalator says which way it goes');
  const esc = tags => importCells(blank(), around({ [KEY]: cell([way(4, { type: 'LineString', coordinates: [at(0, 0), at(5, 0)] }, { highway: 'steps', level: '1;2', ...tags })]) })).doc, dir = t => esc(t).features[0].dir || '';
  eq([dir({ conveying: 'yes' }), dir({ conveying: 'forward', incline: 'up' }), dir({ conveying: 'backward', incline: 'up' }), exportCells(esc({ conveying: 'backward', incline: 'up' })).changed], ['', 'up', 'down', 0], 'and is read back');
  const odd = importCells(blank(), around({ [KEY]: cell([atm(1, 0)]) })).doc; eq(cellOut(M.updateFeature(odd, odd.features[0].id, { name: '\u0001123' }))[0].tags.name, '123', 'a name is never turned into a number');
  const b = M.newDoc(VENUE); eq([M.isPristine(b, VENUE), M.isPristine({ ...b, venue: { ...b.venue, address } }, VENUE), M.isEmpty({ ...b, venue: { ...b.venue, address } })], [true, false, true], 'a draft with only an address is not untouched');
}
// ---- Review round 4 -----------------------------------------------------------------------------------------------------
{ // A copy Studio cannot read never turns one element into two.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), a = { [other]: cell([node(1, p, { amenity: 'atm', level: '1' })]) }, b = { [home]: cell([node(1, p, { tourism: 'artwork' })]) };
  const count = d => exportCells(d).files.filter(f => f.key === home || f.key === other).map(f => JSON.parse(f.text).elements.length), first = importCells(blank(), a).doc;
  const both = [importCells(first, b).doc, importCells(importCells(blank(), b).doc, a).doc, importCells(blank(), { ...a, ...b }).doc]; eq(both.map(d => [d.features.length, exportCells(d).changed, exportCells(d).added, count(d)]), Array(3).fill([1, 0, 0, [1, 1]]), 'in any order');
  const e = importCells(M.updateFeature(first, first.features[0].id, { name: 'X' }), b).doc; eq([exportCells(e).changed, exportCells(e).added, count(e)], [1, 0, [1, 1]], 'nor when it was edited in between');
}
{ // Every way an escalator can be written, turned every way.
  const load = t => importCells(blank(), around({ [KEY]: cell([way(4, { type: 'LineString', coordinates: [at(0, 0), at(5, 0)] }, { highway: 'steps', level: '1;2', ...t })]) })).doc, wrong = [];
  for (const conveying of ['yes', 'forward', 'backward', 'reversible']) for (const incline of ['up', 'down', '']) for (const to of ['up', 'down', '']) { const d = load({ conveying, ...(incline ? { incline } : {}) }), n = M.updateFeature(d, d.features[0].id, { dir: to || undefined }), same = (d.features[0].dir || '') === to, x = exportCells(n); const back = load(JSON.parse(x.files.find(f => f.key === KEY).text).elements[0].tags).features[0].dir || ''; if (back !== to || (same && x.changed)) wrong.push([conveying, incline, to, back]); }
  eq(wrong, [], 'the direction chosen is the direction written');
  const { d } = plan(), lift = d.features.find(f => f.cat === 'elevator'); eq(checkDoc(M.updateFeature(d, lift.id, { dir: 'up' })).imdf.data.relationship.find(r => r.properties.category === 'elevator').properties.direction, 'undirected', 'an elevator never has one');
}
{ // A room's pins, edited in another tool, come back as edited, and nothing else moves.
  const p0 = plan().d, room = p0.features.find(f => f.cat === 'restroom'), on = [p0.floors[0].id, p0.floors[2].id]; let d = M.updateFeature(p0, room.id, { floors: on });
  d = M.addFeature(d, M.makeFeature('place', 'restroom', { type: 'Point', coordinates: at(-5, 5) }, { floors: [on[0]], src: 'survey' }));
  const data = structuredClone(checkDoc(d).imdf.data), says = x => Object.fromEntries([...x.unit, ...x.amenity, ...x.occupant].map(f => [f.id, [f.properties.category, f.properties.name, f.properties.alt_name, f.properties.hours, f.properties.accessibility].map(v => v ?? null)]).sort((a, b) => (a[0] < b[0] ? -1 : 1))), trip = x => says(checkDoc(importImdf(blank(), { data: x }).doc).imdf.data);
  const tries = { 'one pin of two floors': x => { x.amenity.find(a => a[EXT].derived && a.properties.category === 'restroom').properties.category = 'information'; }, 'a tenant\'s hours': x => { x.occupant.find(o => o[EXT].derived).properties.hours = 'Mo-Fr 09:00-17:00'; }, 'a second name': x => { x.unit.find(u => u.properties.name).properties.alt_name = { en: 'Other' }; }, 'a room and not its pin': x => { x.unit.filter(u => u.properties.category === 'restroom').forEach(u => { u.properties.category = 'office'; }); }, 'a room\'s access and not its pin\'s': x => { x.unit.find(u => u.properties.category === 'restroom').properties.accessibility = ['wheelchair']; } };
  eq(trip(data), says(data), 'untouched'); for (const [what, edit] of Object.entries(tries)) { const x = structuredClone(data); edit(x); eq(trip(x), says(x), what); }
  const x = structuredClone(data); x.unit[0].properties.name = { en: 'Hall', es: 'Sala' }; ok(importImdf(blank(), { data: x }).notes.some(n => /language/.test(n)), 'names in other languages are reported');
}
{ // Choosing OpenStreetMap for a file that never said so is written down; a type longer than a tag is left alone.
  const files = around({ [KEY]: cell([atm(1, 0, { source: 'SurveyCo' })]) }); let d = importCells(blank(), files, 'Imported from x.json').doc; eq(exportCells(d).changed, 0, 'opening changes nothing'); d = openProject(JSON.parse(JSON.stringify(M.updateFeature(d, d.features[0].id, { src: 'osm' })))).doc;
  eq([cellOut(d)[0].tags.source, cellOut(d)[0].tags['source:license'], checkDoc(d).errors.cells], ['OpenStreetMap', 'ODbL-1.0', 0], 'the source chosen is the source written');
  eq(importCells(blank(), around({ [KEY]: cell([node(1, at(0, 0), { amenity: 'x'.repeat(301), level: '1' })]) })).doc.features.length, 0, 'an overlong kind stays in its file');
}
// ---- Review round 5 -----------------------------------------------------------------------------------------------------
{ // Floors held in repeat_on can be taken away and added, and unusual tags still read back as drawn.
  const load = tags => importCells(blank(), around({ [KEY]: cell([way(4, box(0, 0, 10, 10), { indoor: 'room', wheelchair: 'yes', ...tags })]) })).doc, levels = d => M.floorsOf(d, d.features[0]).map(f => f.level), wrong = [];
  for (const tags of [{ level: '1', repeat_on: '2;3' }, { level: '1;2', repeat_on: '2-3' }, { repeat_on: '1-3' }, { level: '1-3', 'level:ref': 'A;B;C' }]) {
    const d = load(tags); if (exportCells(d).changed) wrong.push(['untouched', tags]);
    for (const want of [[1], [2], [3], [1, 2], [1, 3], [2, 3], [1, 2, 3]]) { const n = M.updateFeature(d, d.features[0].id, { floors: d.floors.filter(f => want.includes(f.level)).map(f => f.id) }), x = exportCells(n), t = JSON.parse(x.files.find(f => f.key === KEY).text).elements[0].tags, back = levels(importCells(blank(), around({ [KEY]: x.files.find(f => f.key === KEY).text })).doc); if (back.join() !== want.join() || t.wheelchair !== 'yes') wrong.push([tags, want, back]); }
  }
  eq(wrong, [], 'the floors chosen are the floors written');
}
{ // What another tool changes in an exported IMDF file comes back, or is named.
  const p0 = plan().d, d0 = M.updateFeature(p0, p0.features.find(f => f.cat === 'escalator').id, { geom: box(0, -45, 4, 4) }), data = structuredClone(checkDoc(d0).imdf.data), trip = x => { const r = importImdf(blank(), { data: x }); return { notes: r.notes.join(' '), out: checkDoc(openProject(JSON.parse(JSON.stringify(r.doc))).doc).imdf.data }; }, find = (x, id) => Object.values(x).flat().find(f => f.id === id);
  ok(!/not be quite the same/.test(trip(data).notes), 'an untouched export has nothing to report');
  const change = (what, edit) => { const x = structuredClone(data), f = edit(x), { out, notes } = trip(x), g = find(out, f.id); ok(g?.feature_type === f.feature_type && JSON.stringify([g.geometry, g.properties]) === JSON.stringify([f.geometry, f.properties]), `${what}: ${JSON.stringify([g?.feature_type, g?.geometry, g?.properties])} is not ${JSON.stringify([f.feature_type, f.geometry, f.properties])}`); return { x, out, notes }; };
  change('a moved pin', x => { const a = x.amenity.find(f => f[EXT].derived && f.properties.category === 'restroom'); a.geometry.coordinates = [G.round7(a.geometry.coordinates[0] + 2e-5), a.geometry.coordinates[1]]; return a; });
  change('a moved tenant label', x => { const o = x.occupant.find(f => f[EXT].derived), a = x.anchor.find(f => f.id === o.properties.anchor_id); a.geometry.coordinates = [G.round7(a.geometry.coordinates[0] + 2e-5), a.geometry.coordinates[1]]; return a; });
  change('a turned escalator', x => { const r = x.relationship.find(f => f.properties.direction === 'directed'), p = r.properties; [p.origin, p.destination] = [p.destination, p.origin]; p.intermediary.reverse(); return r; });
  change('an escalator without a direction', x => { const r = x.relationship.find(f => f.properties.direction === 'directed'); r.properties.direction = 'undirected'; return r; });
  const x = structuredClone(data), rooms = x.unit.filter(u => u.properties.category !== 'walkway'); x.level[0].properties.display_point = { type: 'Point', coordinates: at(1, 1) }; ok(rooms.length && /not be quite the same.*level.*label point/.test(trip(x).notes), 'a change Studio redraws is said');
  { const y = structuredClone(data), a = y.amenity.findIndex(f => f[EXT].derived && f.properties.category === 'restroom'); y.amenity.splice(a, 1); const r = trip(y); ok(!r.out.amenity.some(f => f.properties.category === 'restroom') || /1 amenity \(added\)/.test(r.notes), 'and so is a pin it adds'); }
}
{ // An amenity stays an amenity and an occupant an occupant, whichever Studio would have chosen.
  const { d } = plan(), data = structuredClone(checkDoc(d).imdf.data), floor = data.level.find(l => l.properties.short_name.en === '3A'), hall = data.unit.find(u => u.properties.level_id === floor.id && u.properties.category === 'walkway'), id = n => `00000000-0000-4000-8000-00000000000${n}`, P = { type: 'Point', coordinates: at(30, -30) };
  const base = data.amenity.find(a => a.properties.category === 'atm').properties, food = { id: id(1), type: 'Feature', feature_type: 'amenity', geometry: P, properties: { ...base, category: 'foodservice', name: { en: 'Food hall' }, alt_name: { en: 'Eats' }, accessibility: ['wheelchair'], unit_ids: [hall.id], address_id: null, correlation_id: null } };
  const anchor = { id: id(2), type: 'Feature', feature_type: 'anchor', geometry: { type: 'Point', coordinates: at(35, -30) }, properties: { address_id: null, unit_id: hall.id } }, car = { id: id(3), type: 'Feature', feature_type: 'occupant', geometry: null, properties: { ...data.occupant[0].properties, category: 'carrental', name: { en: 'Cars' }, anchor_id: id(2), correlation_id: null } };
  data.amenity.push(food); data.anchor.push(anchor); data.occupant.push(car);
  const out = checkDoc(importImdf(blank(), { data }).doc).imdf.data, a = out.amenity.find(f => f.id === id(1)), o = out.occupant.find(f => f.id === id(3)); eq([a?.properties, a?.geometry], [food.properties, P], 'a food amenity'); eq([o?.properties, out.anchor.find(f => f.id === id(2))?.geometry], [car.properties, anchor.geometry], 'a car rental occupant');
}
{ // A commercial map is refused wherever it is named.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), load = el => importCells(blank(), { [home]: cell([node(1, p, { amenity: 'atm', level: '1' })]), [other]: cell([el]) }).doc, issues = d => checkDoc(d).issues.map(i => i.code + ':' + i.level);
  const d = load(node(1, p, { amenity: 'atm', level: '1', source: 'Google Maps' })), id = d.features[0].id; ok(issues(d).includes('source-forbidden:error'), 'in the other copy of an element'); ok(!issues(M.removeFeatures(d, [id])).some(i => /^source-forbidden/.test(i)), 'until it is deleted');
  const own = M.updateFeature(d, id, { src: 'survey' }); ok(!issues(own).includes('source-forbidden:error') && exportCells(own).files.filter(f => f.key === home || f.key === other).every(f => !/Google/.test(f.text)), 'or drawn from another source, which replaces it in every copy');
  ok(!issues(load(node(1, p, { amenity: 'atm', level: '1' }))).some(i => /^source-forbidden/.test(i)) && issues(load(node(2, p, { tourism: 'artwork', source: 'Apple Maps' }))).includes('source-forbidden-kept:warn'), 'and something Studio cannot edit is reported');
  const data = structuredClone(checkDoc(plan().d).imdf.data); Object.assign(data.amenity.find(a => a[EXT].derived)[EXT], { source: { name: 'Google Maps', license: 'x', attribution: 'x' } }); throws(() => importImdf(blank(), { data }), /copyrighted/, 'in any record of an IMDF file');
}
{ // Damaged neighbours and odd ids are carried along as they are.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), bare = { type: 'node', id: 1, lat: p[1], lon: p[0] };
  for (const el of [bare, { ...bare, tags: null }, { ...bare, tags: 'x' }]) { const d = importCells(blank(), { [home]: cell([node(1, p, { amenity: 'atm', level: '1' })]), [other]: cell([el]) }).doc, x = exportCells(M.updateFeature(d, d.features[0].id, { name: 'X' })); eq([JSON.parse(x.files.find(f => f.key === home).text).elements[0].tags.name, JSON.parse(x.files.find(f => f.key === other).text).elements], ['X', [el]], 'a copy that cannot be read stays as it is'); }
  const ids = ['001', 'w5', null, true, 1.5], d = importCells(blank(), around({ [KEY]: cell([node(1, at(0, 0), { amenity: 'atm', level: '1' }), ...ids.map(i => node(i, at(1, 1), { amenity: 'atm', level: '1' }))]) })).doc, x = exportCells(M.updateFeature(d, d.features[0].id, { name: 'X' })); eq([d.features.length, JSON.parse(x.files.find(f => f.key === KEY).text).elements.map(e => e.id)], [1, [1, ...ids]], 'odd ids are kept word for word');
}
// ---- Review round 6 -----------------------------------------------------------------------------------------------------
{ // Changing what something is keeps who may enter it and what is written about it.
  const tags = { indoor: 'room', shop: 'yes', access: 'customers', description: 'Airside only', craft: 'optician', level: '1' }, d = importCells(blank(), around({ [KEY]: cell([way(4, box(0, 0, 10, 10), tags)]) })).doc, out = p => cellOut(M.updateFeature(d, d.features[0].id, p))[0].tags;
  eq(out({ sub: 'books' }), { ...tags, shop: 'books' }, 'another kind of shop'); const cafe = out({ cat: 'cafe', sub: '' }); eq([cafe.amenity, cafe.shop, cafe.craft, cafe.access, cafe.description], ['cafe', undefined, undefined, 'customers', 'Airside only'], 'a cafe instead');
  const lost = []; for (const access of ['private', 'no', 'customers']) for (const from of [{ indoor: 'area' }, { indoor: 'room', shop: 'yes' }]) { const s = importCells(blank(), around({ [KEY]: cell([way(4, box(0, 0, 10, 10), { ...from, access, level: '1' })]) })).doc, f = s.features[0]; for (const [cat, c] of Object.entries(M.CATEGORIES)) if (c.shapes.includes('A')) { const n = M.updateFeature(s, f.id, { cat, sub: c.sub ? 'yes' : '' }), t = cellOut(n)[0].tags, r = importCells(blank(), around({ [KEY]: exportCells(n).files.find(x => x.key === KEY).text })).doc.features[0]; if (r.cat !== cat || (t.access !== access && !['area', 'restricted'].includes(cat) && f.cat !== 'restricted')) lost.push([access, f.cat, cat, r.cat, t]); } }
  eq(lost, [], 'every kind reads back, and access stays unless it is what the kind means');
}
{ // What an import accepts, a saved draft keeps.
  const d = plan().d, lift = d.features.find(f => f.cat === 'elevator'), read = x => importImdf(blank(), { data: x }), again = x => openProject(JSON.parse(JSON.stringify(x))), one = structuredClone(checkDoc(d).imdf.data), more = structuredClone(one);
  for (const u of one.unit.filter(u => u.properties.category === 'elevator')) u.geometry = { type: 'MultiPolygon', coordinates: [u.geometry.coordinates] };
  const a = read(one), b = again(a.doc); eq([b.dropped, feature(b.doc, 'Lift 1')?.geom.type, feature(b.doc, 'Lift 1')?.floors.length, a.notes.length], [0, 'Polygon', 3, 0], 'a shape in one piece is one shape'); void lift;
  for (const u of more.unit.filter(u => u.properties.category === 'elevator')) u.geometry = { type: 'MultiPolygon', coordinates: [u.geometry.coordinates, box(30, 30, 4, 4).coordinates] };
  const c = read(more); eq([again(c.doc).dropped, c.doc.features.some(f => f.cat === 'elevator' && f.type === 'connector' && f.geom.type === 'MultiPolygon'), c.notes.some(n => /separate pieces/.test(n))], [0, false, true], 'an elevator in two pieces is refused with a word');
}
{ // Naming something later does not change which record it is.
  const data = structuredClone(checkDoc(plan().d).imdf.data), hall = data.unit.find(u => u.properties.category === 'walkway'), id = '00000000-0000-4000-8000-000000000009', base = data.amenity[0].properties;
  data.amenity.push({ id, type: 'Feature', feature_type: 'amenity', geometry: { type: 'Point', coordinates: at(30, -30) }, properties: { ...base, category: 'foodservice', name: null, alt_name: null, accessibility: ['wheelchair'], unit_ids: [hall.id], correlation_id: null } });
  const d = importImdf(blank(), { data }).doc, f = d.features.find(x => Object.values(x.imdf || {}).includes(id)), get = p => checkDoc(M.updateFeature(d, f.id, p)).imdf.data, a = get({ name: 'Food hall' }).amenity.find(x => x.id === id);
  eq([a?.properties.category, a?.properties.name?.en, a?.properties.accessibility], ['foodservice', 'Food hall', ['wheelchair']], 'a named amenity'); ok(get({ name: 'X', cat: 'shop', sub: 'books' }).occupant.some(o => o.properties.name.en === 'X'), 'until it is made another kind');
}
{ // Differences of source, venue and address are said, and a draft's own records are not.
  const d0 = plan().d, data = structuredClone(checkDoc(d0).imdf.data), notes = (edit, into = blank()) => { const x = structuredClone(data); edit(x); return importImdf(into, { data: x }).notes.join(' '); };
  ok(/1 record would name another source than now: "City"/.test(notes(x => { x.anchor[0][EXT] = { ...x.anchor[0][EXT], source: { name: 'City', license: 'CC0-1.0', attribution: 'City' } }; })), 'an anchor from elsewhere');
  ok(/venue \(website\).*address \(unit\)/.test(notes(x => { x.venue[0].properties.website = 'https://x.y'; x.address[0].properties.unit = '4'; })), 'a venue website and an address unit');
  let own = blank(); const r = M.addFloor(own, { short: '9', level: 9 }); own = M.addFeature(r.doc, M.makeFeature('outline', 'terminal', box(100, 100, 50, 50), { name: 'Mine', src: 'survey' })); own = M.addFeature(own, M.makeFeature('unit', 'room', box(110, 110, 9, 9), { name: 'Room', src: 'survey', floors: [r.id] })); eq(notes(() => {}, own), '', 'nothing is said about what was drawn before');
}
{ // A second shop in a room is another shop; a pin for the room itself is not.
  const { d, ids } = plan(), inside = (cat, x, y, over) => checkDoc(M.addFeature(d, M.makeFeature('place', cat, { type: 'Point', coordinates: at(x, y) }, { src: 'survey', floors: [ids['3A']], ...over }))).imdf.data, shops = x => x.occupant.map(o => o.properties.name.en).filter(n => n !== 'Diner').sort();
  eq([shops(inside('shop', -45, 5, { name: 'Other', sub: 'books' })), shops(inside('shop', -45, 5, { name: 'news & co', sub: 'newsagent' })), inside('restroom', -5, 5, {}).amenity.filter(a => a.properties.category === 'restroom').length, inside('gate', -25, 5, { ref: '52' }).amenity.filter(a => a.properties.category.startsWith('boardinggate')).length], [['News & Co', 'Other'], ['news & co'], 1, 1], 'shops, restrooms and gates');
}
{ // A commercial map is seen in copies Studio cannot read, and stays reported while they carry it.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), codes = d => checkDoc(d).issues.filter(i => /^source-forbidden/.test(i.code)).map(i => i.level);
  for (const odd of [{ height: 3 }, { name: 'x'.repeat(301) }]) { const d = importCells(blank(), { [home]: cell([node(1, p, { amenity: 'atm', level: '1' })]), [other]: cell([node(1, p, { amenity: 'atm', source: 'Google Maps', ...odd })]) }).doc, id = d.features[0].id; eq([codes(d), codes(M.updateFeature(d, id, { src: 'survey' })), codes(M.removeFeatures(d, [id]))], [['error'], ['warn'], []], 'until it is deleted'); }
  const two = importCells(blank(), around({ [KEY]: cell([atm(1, 0), node('1', at(1, 1), { amenity: 'atm' })]) })).doc; eq(cellOut(M.removeFeatures(two, [two.features[0].id])).map(e => e.id), ['1'], 'the text "1" is not the element 1');
}
// ---- Review round 7 -----------------------------------------------------------------------------------------------------
{ // An edit is checked in every copy, and one no cell can hold is stopped.
  const g = box(0, 0, 10, 10), shop = { indoor: 'room', shop: 'yes', level: '1' }, load = (a, b = a) => { const d = importCells(blank(), Object.fromEntries(G.cellsTouching([...at(0, 0), ...at(10, 10)]).map(k => [k, cell([way(4, g, k === KEY ? a : b)])]))).doc; return [d, d.features[0].id]; };
  ok(G.cellsTouching([...at(0, 0), ...at(10, 10)]).length > 1, 'the fixture is in more than one cell');
  const [d, id] = load(shop, { ...shop, access: 'private', wheelchair: 'yes' }), files = exportCells(M.updateFeature(d, id, { cat: 'area', sub: '' })).files; eq([...new Set(files.map(f => importCells(blank(), { [f.key]: f.text }).doc.features[0].cat))], ['area'], 'every copy says public area'); ok(files.filter(f => f.key !== KEY).every(f => JSON.parse(f.text).elements[0].tags.wheelchair === 'yes'), 'and keeps the rest of its own');
  const [w, wid] = load({ indoor: 'room', amenity: 'drinking_water', access: 'customers', level: '1' }), f = w.features[0]; eq([kindWith(f, 'cafe').cat, kindWith(f, 'bench').sub], ['cafe', 'bench'], 'a service that is a kind of its own is known');
  eq([checkDoc(M.updateFeature(w, wid, { sub: 'cafe' })).issues.some(i => i.code === 'unwritable'), checkDoc(M.updateFeature(w, wid, { cat: 'cafe', sub: '' })).issues.some(i => i.code === 'unwritable'), cellOut(M.updateFeature(w, wid, { cat: 'cafe', sub: '' }))[0].tags.access], [true, false, 'customers'], 'what would read as something else blocks the export, and access stays');
}
{ // Files from other tools: a new shop type, levels outside every building, long difference lists.
  const bare = x => { for (const f of Object.values(x).flat()) delete f[EXT]; return x; }, data = bare(structuredClone(checkDoc(plan().d).imdf.data)), d = importImdf(blank(), { data }).doc, news = d.features.find(f => f.name === 'News & Co' && f.type === 'place') || feature(d, 'News & Co');
  const was = checkDoc(d).imdf.data.occupant.find(o => o.properties.name.en === 'News & Co'), now = checkDoc(M.updateFeature(d, news.id, { sub: 'books' })).imdf.data.occupant.find(o => o.properties.name.en === 'News & Co'); ok(now.id === was.id && now.properties.category !== was.properties.category, `a shop's new type reaches IMDF (${now.properties.category})`);
  const p = plan().d, open = bare(structuredClone(checkDoc(M.removeFeatures(p, [p.features.find(f => f.type === 'outline').id])).imdf.data)), lv = open.level[0]; open.opening.push({ id: '00000000-0000-4000-8000-0000000000aa', type: 'Feature', feature_type: 'opening', geometry: { type: 'LineString', coordinates: [at(0, -50), at(2, -50)] }, properties: { category: 'pedestrian', accessibility: null, access_control: null, door: null, name: null, alt_name: null, display_point: null, level_id: lv.id } });
  const r = importImdf(blank(), { data: open }), out = checkDoc(openProject(JSON.parse(JSON.stringify(r.doc))).doc).imdf.data; eq([out.level.map(l => l.id).sort(), out.opening.length], [open.level.map(l => l.id).sort(), 1], 'outdoor levels keep their ids and doors');
  const x = structuredClone(checkDoc(plan().d).imdf.data); Object.assign(x.venue[0].properties, { category: 'parkingfacility', restriction: 'restricted', hours: 'a', phone: 'b', website: 'c', name: { en: 'd' }, alt_name: { en: 'e' } }); Object.assign(x.address[0].properties, { address: 'f', unit: 'g', locality: 'h', province: 'US-CA', postal_code: '1' }); x.anchor[0][EXT] = { ...x.anchor[0][EXT], source: { name: 'City', license: 'CC0-1.0', attribution: 'City' } };
  ok(/City/.test(importImdf(blank(), { data: x }).notes[0]), 'a changed source is said first');
}
{ // Names that look like gates, sources made of spaces, and a forbidden source replaced by OpenStreetMap.
  const { d, ids } = plan(), room = feature(d, 'News & Co'), n = M.addFeature(M.updateFeature(d, room.id, { name: 'Gate One' }), M.makeFeature('place', 'shop', { type: 'Point', coordinates: at(-45, 5) }, { src: 'survey', name: 'One', sub: 'books', floors: [ids['3A']] })); eq(checkDoc(n).imdf.data.occupant.map(o => o.properties.name.en).sort(), ['Diner', 'Gate One', 'One'], 'two shops');
  const s = { ...d, sources: { ...d.sources, survey: { ...d.sources.survey, name: ' ', attribution: ' ', license: 'LicenseRef-Venue-Permission', note: ' ', url: '' } } }; eq(['source', 'attribution', 'permission'].filter(c => !checkDoc(s).issues.some(i => i.code === c)), [], 'spaces are not a source');
  const g = importCells(blank(), around({ [KEY]: cell([atm(1, 0, { source: 'Google Maps' })]) })).doc, fixed = M.updateFeature(g, g.features[0].id, { src: 'osm' }); eq([checkDoc(g).errors.cells > 0, checkDoc(fixed).issues.some(i => /^source-forbidden/.test(i.code)), cellOut(fixed)[0].tags.source], [true, false, undefined], 'a new source clears it');
}
// ---- Review round 8 -----------------------------------------------------------------------------------------------------
{ // What a restricted area says about entry outlives its kind; floors keep their own signs in every copy.
  const g = box(0, 0, 10, 10), keys = G.cellsTouching([...at(0, 0), ...at(10, 10)]), load = (a, b) => { const d = importCells(blank(), Object.fromEntries(keys.map(k => [k, cell([way(4, g, k === KEY ? a : b)])]))).doc; return [d, d.features[0].id]; }, tags = d => { const x = Object.fromEntries(exportCells(d).files.map(f => [f.key, JSON.parse(f.text).elements[0].tags])); return [x[KEY], x[keys.find(k => k !== KEY)]]; };
  for (const cat of ['room', 'cafe']) { const [d, id] = load({ indoor: 'area', access: 'permit', level: '1' }, { indoor: 'area', access: 'no', level: '1' }); eq(tags(M.updateFeature(d, id, { cat })).map(t => t.access), ['permit', 'no'], 'a restricted area made a ' + cat); }
  const [d] = load({ indoor: 'room', level: '1' }, { indoor: 'room', level: '2' }), one = d.floors.find(f => f.level === 1).id; eq(tags(M.updateFloor(d, one, { short: 'G' })).map(t => [t.level, t['level:ref']]), [['1', 'G'], ['2', undefined]], 'a new sign goes only where that floor is');
  const [m] = load({ indoor: 'room', level: '1' }, { indoor: 'room', level: '1;2', 'level:ref': 'L1;L2' }); eq(tags(M.updateFloor(m, m.floors[0].id, { short: 'G' }))[1], { indoor: 'room', level: '1;2', 'level:ref': 'G;L2' }, 'and beside the other floors of a copy');
}
{ // A line back to its start is an area in map data.
  const ring = box(0, 0, 10, 10).coordinates[0], codes = d => checkDoc(d).issues.filter(i => i.level === 'error').map(i => i.code), { d, ids } = plan(), line = (cat, c) => M.addFeature(d, M.makeFeature('line', cat, { type: 'LineString', coordinates: c }, { src: 'survey', floors: [ids['3']] }));
  eq([codes(line('wall', ring)).includes('closed-line'), codes(line('path', ring)).includes('closed-line'), codes(line('wall', ring.slice(0, 4))).includes('closed-line'), codes(d)], [true, true, false, []], 'drawn');
  const w = importCells(blank(), around({ [KEY]: cell([way(4, { type: 'LineString', coordinates: ring.slice(0, 4) }, { indoor: 'wall', level: '1' })]) })).doc; ok(codes(M.updateFeature(w, w.features[0].id, { geom: { type: 'LineString', coordinates: ring } })).includes('closed-line') && !codes(w).includes('closed-line'), 'or closed later');
}
{ // A source corrected here stays corrected when more data with the old one arrives.
  const src = { source: 'City', 'source:license': 'CC0-1.0', 'source:attribution': 'Old' }, far = G.cellKey(...G.cellOf(at(3000, 0))); let d = importCells(blank(), around({ [KEY]: cell([atm(1, 0, src)]) })).doc; const k = d.features[0].src; d = { ...d, sources: { ...d.sources, [k]: { ...d.sources[k], attribution: 'Fixed' } } };
  const n = importCells(d, { [far]: cell([node(2, at(3000, 0), { amenity: 'atm', level: '1', ...src })]) }).doc; eq([n.sources[k].attribution, cellOut(n)[0].tags['source:attribution'], n.sources[n.features[1].src].attribution], ['Fixed', 'Fixed', 'Old'], 'from cells');
  const data = structuredClone(checkDoc(plan().d).imdf.data); for (const f of Object.values(data).flat()) delete f[EXT]; let i = importImdf(blank(), { data }).doc; const q = i.features[0].src; i = { ...i, sources: { ...i.sources, [q]: { ...i.sources[q], name: 'Me', license: 'CC0-1.0', attribution: 'Me' } } }; const again = importImdf(i, { data }).doc; eq([again.sources[q].name, Object.keys(again.sources).length, again.features.length], ['Me', Object.keys(i.sources).length, i.features.length], 'and from IMDF, which adds nothing twice');
}
{ // Every changed source is named, and one can vouch for the source shown.
  const x = JSON.parse(JSON.stringify(checkDoc(plan().d).imdf.data)), a = x.anchor[0], u = x.unit[0]; for (let n = 0; n < 24; n++) x.anchor.push({ ...a, id: `00000000-0000-4000-8000-0000000001${n + 10}`, [EXT]: { ...a[EXT], source: { name: 'City' + n, license: 'CC0-1.0', attribution: 'x' } } }), x.occupant.push({ ...x.occupant[0], id: `00000000-0000-4000-8000-0000000002${n + 10}`, properties: { ...x.occupant[0].properties, name: { en: 'T' + n }, anchor_id: `00000000-0000-4000-8000-0000000001${n + 10}` } }); void u;
  const note = importImdf(blank(), { data: x }).notes[0]; ok(Array.from({ length: 24 }, (_, n) => note.includes(`"City${n}"`)).every(Boolean), 'all of 24 sources');
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), d = importCells(blank(), { [home]: cell([node(1, p, { amenity: 'atm', level: '1' })]), [other]: cell([node(1, p, { amenity: 'atm', level: '1', source: 'Google Maps' })]) }).doc, i = checkDoc(d).issues.find(i => i.code === 'source-forbidden'), v = openProject(JSON.parse(JSON.stringify(M.updateFeature(d, i.ids[0], { said: true })))).doc, files = exportCells(v).files;
  eq([i.fix, checkDoc(v).issues.some(i => /^source-forbidden/.test(i.code)), files.some(f => /Google/.test(f.text)), files.find(f => f.key === home).changed], ['own-source', false, false, false], 'a source from a neighbouring copy is cleared, and only there');
}
// ---- Review round 9 -----------------------------------------------------------------------------------------------------
{ // A record without an ID is never lost without a word.
  const { d, ids } = plan(), data = checkDoc(M.addFeature(d, M.makeFeature('unit', 'room', box(20, 20, 9, 9), { name: 'Office', src: 'survey', floors: [ids['3A']] }))).imdf.data, file = (t, edit) => { const x = JSON.parse(JSON.stringify(data)); edit(x[t].find(u => u.properties.name?.en === 'Office') || x[t][0], x); return [{ name: 'a.json', text: JSON.stringify(x) }]; };
  throws(() => readImdf(file('unit', u => { delete u.id; })), /a\.json has a unit \("Office"\) without an ID/, 'a room'); throws(() => readImdf(file('occupant', u => { u.id = 5; })), /an occupant/, 'a number is no ID'); throws(() => readImdf(file('level', u => { delete u.properties; })), /without properties/, 'nor one without properties');
  ok(importImdf(blank(), readImdf(file('unit', (u, x) => { x.unit.push({ id: 'x', feature_type: 'turnstile', properties: {} }); }))).notes.some(n => /1 record is of a type/.test(n)), 'unknown types are counted');
}
{ // Every copy follows a renumbered or removed floor, also when the one that counts has nothing to change.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), g = box(0, 0, 1, 1), els = l => [way(1, g, { indoor: 'room', level: l }), node(2, p, { amenity: 'atm', level: '2' })], d = importCells(blank(), { [home]: cell(els('1')), [other]: cell(els('2')) }).doc, two = d.floors.find(f => f.level === 2).id;
  const levels = n => { const files = exportCells(openProject(JSON.parse(JSON.stringify(n))).doc).files; return [home, other].map(k => JSON.parse(files.find(f => f.key === k).text).elements.map(e => e.tags.level)); };
  eq([levels(d), levels(M.updateFloor(d, two, { level: 3, short: '3' })), levels(M.removeFloor(d, two))], [[['1', '2'], ['2', '2']], [['1', '3'], ['3', '3']], [['1'], ['1']]], 'in every cell');
  const bent = importCells(blank(), { [home]: cell([way(1, g, { indoor: 'room', level: '1' })]), [other]: cell([way(1, { type: 'LineString', coordinates: g.coordinates[0].slice(0, 3) }, { indoor: 'wall', level: '1' })]) }).doc; eq([bent, M.updateFeature(bent, bent.features[0].id, { geom: box(1, 1, 1, 1) })].map(x => checkDoc(x).issues.some(i => i.code === 'unwritable')), [false, true], 'a move that would make a copy vanish is stopped');
}
{ // The same element with another direction or source is said; a wall that cells cannot hold does not hold up IMDF.
  const steps = (id, t) => JSON.stringify({ osm_base: 'x', elements: [way(4, { type: 'LineString', coordinates: [at(0, 0), at(5, 0)] }, { highway: 'steps', level: '1;2', conveying: 'forward', ...t })] }), a = importElements(blank(), steps(4, { incline: 'up' })).doc; eq([{ incline: 'up' }, { incline: 'down' }, { incline: 'up', source: 'City', 'source:license': 'CC0-1.0' }].map(t => { const r = importElements(a, steps(4, t)); return [r.added, r.unlike]; }), [[0, 0], [0, 1], [0, 1]], 'one of them');
  const { d, ids } = plan(), e = checkDoc(M.addFeature(d, M.makeFeature('line', 'wall', { type: 'LineString', coordinates: box(0, 0, 9, 9).coordinates[0] }, { src: 'survey', floors: [ids['3']] }))).errors; eq(e, { imdf: 0, cells: 1 }, 'a closed wall');
}
{ // Rooms from another tool get no tenant or pin the file did not have.
  const data = JSON.parse(JSON.stringify(checkDoc(plan().d).imdf.data)); for (const f of Object.values(data).flat()) delete f[EXT]; data.occupant.find(o => o.properties.name.en === 'News & Co').properties.name.en = 'News Kiosk'; data.amenity = data.amenity.filter(a => a.properties.category !== 'restroom');
  const r = importImdf(blank(), { data }), out = x => checkDoc(x).imdf.data, n = r.doc.features.find(f => f.type === 'unit' && f.cat === 'restroom'); eq([out(r.doc).occupant.length, out(r.doc).amenity.length, r.notes.some(x => /added/.test(x))], [data.occupant.length, data.amenity.length, false], 'when opened'); eq(out(M.updateFeature(r.doc, n.id, { name: 'WC' })).amenity.length, data.amenity.length, 'or renamed');
}
// ---- Review round 10 ----------------------------------------------------------------------------------------------------
{ // Floors given new numbers, traded or removed: every copy keeps the stops that were not touched, and cells loaded later follow.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), lift = l => node(1, p, { highway: 'elevator', level: l }), a = cell([lift('1;2')]), b = cell([lift('1;2;3'), node(2, p, { amenity: 'atm', level: '3' })]), d = importCells(blank(), { [home]: a, [other]: b }).doc, by = l => d.floors.find(f => f.level === l).id, stops = x => { const f = exportCells(x).files; return [home, other].map(k => JSON.parse(f.find(y => y.key === k).text).elements[0].tags.level); };
  eq([stops(d), stops(M.updateFloor(d, by(1), { level: 4, short: '4' })), stops(M.removeFloor(d, by(1))), stops(M.moveFloor(d, by(1), 1))], [['1;2', '1;2;3'], ['2;4', '2;3;4'], ['2', '2;3'], ['1;2', '1;2;3']], 'an elevator'); eq(stops(M.updateFeature(d, d.features.find(f => f.cat === 'elevator').id, { floors: [by(1)] })), ['1', '1'], 'a stop taken away here goes everywhere');
  const one = importCells(blank(), { [home]: cell([node(5, p, { amenity: 'atm', level: '1' }), node(6, p, { amenity: 'bank', level: '2' })]) }).doc, late = { [other]: cell([node(7, p, { amenity: 'cafe', level: '1' })]) }, swapped = importCells(M.moveFloor(one, one.floors[0].id, 1), late).doc, level = (x, id) => JSON.parse(exportCells(x).files.find(f => f.key === (id === 7 ? other : home)).text).elements.find(e => e.id === id).tags.level;
  eq([5, 6, 7].map(i => level(swapped, i)), ['2', '1', '2'], 'a cell loaded after two floors traded places'); const only = importCells(blank(), { [home]: cell([node(5, p, { amenity: 'atm', level: '2' })]) }).doc; throws(() => importCells(M.updateFloor(only, only.floors[0].id, { level: 1 }), late), /gave the number 1 to another floor/, 'or one whose floor number is taken');
}
{ // Sources are compared as they are meant, and checked in every copy an edit writes.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), t = m => ({ amenity: 'atm', level: '1', ...m }), one = m => JSON.stringify({ osm_base: 'x', elements: [node(1, p, t(m))] }), city = { source: 'City', 'source:license': 'CC0-1.0', 'source:attribution': 'City' };
  eq([[{}, city], [city, {}], [city, city], [{}, {}]].map(([a, b]) => importElements(importElements(blank(), one(a)).doc, one(b)).unlike), [1, 1, 0, 0], 'in either order');
  const d = importCells(blank(), { [home]: cell([node(1, p, t())], OSM), [other]: cell([node(1, p, t({ source: 'Foo', 'source:license': 'Unknown' }))], OSM) }).doc, n = M.updateFeature(d, d.features[0].id, { name: 'A' }), has = x => checkDoc(x).issues.filter(i => i.code === 'copy-source').map(i => i.fix); eq([has(d), has(n), has(M.updateFeature(n, n.features[0].id, { said: true }))], [[], ['own-source'], []], 'a neighbouring copy without a license');
}
{ // A room read without a pin has none on another floor either.
  const data = JSON.parse(JSON.stringify(checkDoc(plan().d).imdf.data)); data.amenity = data.amenity.filter(a => a.properties.category !== 'restroom'); const d = openProject(JSON.parse(JSON.stringify(importImdf(blank(), { data }).doc))).doc, r = d.features.find(f => f.cat === 'restroom'), pins = x => checkDoc(x).imdf.data.amenity.filter(a => a.properties.category === 'restroom').length;
  eq([pins(d), pins(M.updateFeature(d, r.id, { floors: [d.floors.at(-1).id] })), pins(M.updateFeature(M.updateFeature(d, r.id, { cat: 'room' }), r.id, { cat: 'restroom' }))], [0, 0, 1], 'until it is made another kind');
}
// ---- Review round 11 ----------------------------------------------------------------------------------------------------
{ // Floors only a neighbouring copy names are floors, and a removed floor stays removed, whatever is loaded when.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), lift = l => cell([node(1, p, { highway: 'elevator', level: l })]), by = (x, l) => x.floors.find(f => f.level === l).id, stops = x => { const f = exportCells(x).files; return [home, other].map(k => JSON.parse(f.find(y => y.key === k).text).elements.map(e => e.tags.level).join()); };
  const d = importCells(blank(), { [home]: lift('1;2'), [other]: lift('1;2;3') }).doc; eq([d.floors.map(f => f.level), exportCells(d).changed], [[1, 2, 3], 0], 'a floor in one copy only is listed'); eq(stops(M.updateFloor(M.updateFloor(d, by(d, 3), { level: 5 }), by(d, 2), { level: 3 })), ['1;3', '1;3;5'], 'so two floors never become one');
  const n = importCells(blank(), { [other]: lift('1;2') }).doc, cut = importCells(M.removeFloor(n, by(n, 1)), { [home]: lift('1;2;3') }).doc; eq([stops(cut), cut.floors.map(f => f.level)], [['2;3', '2'], [2, 3]], 'removed before the element\'s own cell was loaded');
  const gone = importCells(M.removeFloor(n, by(n, 1)), { [home]: cell([node(1, p, { highway: 'elevator', level: '1;2' }), node(9, p, { amenity: 'atm', level: '1' })]) }); eq([gone.gone, stops(gone.doc)[0]], [1, '2'], 'what stands only there goes too, and is counted');
  const only = importCells(blank(), { [other]: lift('1') }).doc, back = importCells(openProject(JSON.parse(JSON.stringify(M.removeFloor(only, by(only, 1))))).doc, { [home]: lift('3') }).doc; eq(stops(back)[0], '3', 'unless its own cell has it on another floor');
}
{ // Unknown and blank sources.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), t = m => [node(1, p, { amenity: 'atm', level: '1', ...m })], city = { source: 'City', 'source:license': 'CC0-1.0', 'source:attribution': 'City' }, has = x => checkDoc(x).issues.some(i => i.code === 'copy-source');
  for (const [more, about] of [[{ source: 'Private survey' }, {}], [{ ...city, 'source:attribution': '  ' }, OSM]]) { const d = importCells(blank(), { [home]: cell(t(), OSM), [other]: cell(t(more), about) }, 'files').doc, n = M.updateFeature(d, d.features[0].id, { name: 'A' }), v = M.updateFeature(n, n.features[0].id, { said: true }); eq([has(d), has(n), has(v), checkDoc(v).errors.cells], [false, true, false, 0], 'a written copy has to say where it is from'); }
  const one = m => JSON.stringify({ elements: t(m) }); eq([[{}, city], [city, {}], [{}, {}]].map(([a, b]) => importElements(importElements(blank(), one(a)).doc, one(b)).unlike), [1, 1, 0], 'unknown and known sources differ in either order');
}
{ // A pin another tool puts back is back.
  const data = JSON.parse(JSON.stringify(checkDoc(plan().d).imdf.data)), pin = data.amenity.find(a => a.properties.category === 'restroom'), read = x => checkDoc(importImdf(blank(), { data: JSON.parse(JSON.stringify(x)) }).doc).imdf.data, less = read({ ...data, amenity: data.amenity.filter(a => a !== pin) });
  eq([less.amenity.length, read({ ...less, amenity: [...less.amenity, pin] }).amenity.some(a => a.id === pin.id)], [data.amenity.length - 1, true], 'a restroom');
}

// ---- Review round 12: cells load in any order --------------------------------------------------------------------------
{
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), far = '6800_-12312', by = (x, l) => x.floors.find(f => f.level === l).id, by0 = (x, l) => x.floors.find(f => f.level0 === l).id, saved = x => openProject(JSON.parse(JSON.stringify(x))).doc;
  const lift = (l, tags = {}) => cell([node(1, p, { highway: 'elevator', level: l, ...tags })], OSM), atm = l => cell([node(1, p, { amenity: 'atm', level: l })], OSM), load = (x, k, t) => importCells(x, { [k]: t }).doc;
  const says = (x, tag = 'level') => { const f = exportCells(x).files; return [home, other].map(k => { const e = JSON.parse(f.find(z => z.key === k).text).elements[0]; return e ? e.tags[tag] : null; }); };
  const swap = x => M.addFloor(M.updateFloor(x, by0(x, 1), { level: 2, short: '2' }), { short: '1', level: 1 }).doc;
  let d = load(saved(swap(load(blank(), home, atm('1')))), other, atm('1')); eq([says(d), d.floors.map(f => f.level0 ?? null)], [['2', '2'], [null, 1]], 'a floor drawn with a freed number is not the published one');

  const add = (x, l) => { const r = M.addFloor(x, { short: String(l), level: l }); return M.updateFeature(r.doc, r.doc.features[0].id, { floors: [r.id] }); };
  d = add(importCells(blank(), { [home]: atm('1'), [other]: atm('1') }).doc, 2); d = load(saved(M.removeFloor(d, by(d, 2))), far, null); eq([d.features.length, says(d)], [0, [null, null]], 'loading an unrelated cell brings nothing back');

  const cut = (x, l) => saved(M.removeFloor(x, by0(x, l))), both = importCells(blank(), { [home]: lift('1'), [other]: lift('1;2') }).doc;
  eq([cut(both, 1), load(cut(load(blank(), other, lift('1;2')), 1), home, lift('1'))].map(x => [x.features.length, says(x)]), [[0, [null, null]], [0, [null, null]]], 'gone with its floor, whichever cell came first');

  const named = x => M.updateFeature(x, x.features[0].id, { name: 'Lift Q' }); d = load(cut(named(load(blank(), other, lift('1'))), 1), home, lift('1;2')); eq([says(d), says(d, 'name')], [says(cut(named(importCells(blank(), { [home]: lift('1;2'), [other]: lift('1') }).doc), 1)), ['Lift Q', 'Lift Q']], 'what comes back keeps its edits');
  const put = (x, l) => M.updateFeature(x, x.features[0].id, { floors: l.map(n => by0(x, n)) }); d = cut(load(put(load(blank(), other, lift('1;2;3')), [1]), home, lift('1')), 3); eq([says(d), !!d.features[0].placed], [['1', '1;2'], false], 'floors chosen by hand that its own cell already had are no edit');
  eq(says(load(put(load(blank(), other, lift('1;3')), [3]), home, lift('1;2;3'))), ['3', '3'], 'other ones are');

  const untold = JSON.stringify({ generator: 'test', elements: JSON.parse(lift('1')).elements });
  const files = order => { let x = blank(); for (const [k, t, o] of order) x = importCells(x, { [k]: t }, o).doc; return x; }, a = [other, lift('1'), null], b = [home, untold, 'files'];
  const one = files([a, b]), two = files([b, a]), errors = x => [...new Set(checkDoc(x).issues.filter(i => i.level === 'error').map(i => i.code))].sort(); eq([errors(one), one.features[0].src === 'osm'], [errors(two), two.features[0].src === 'osm'], 'a file that never said where it is from is asked about in either order'); ok(!!M.sourceGaps(one.sources[one.features[0].src]).length, 'and has gaps to fill');
}
{ const r = M.addFloor(blank(), { short: 'o3', level: 1 }), d = M.addFloor(r.doc, { short: '3', level: 3 }).doc; ok(d.floors.some(f => f.ordinal === 3) && !checkDoc(d).issues.some(i => /Distinct|floor-(sign|ordinal|twice)/.test(i.code)), 'a floor signed o3 does not clash with the third floor'); }

// ---- Review round 13 ----------------------------------------------------------------------------------------------------
{
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), saved = x => openProject(JSON.parse(JSON.stringify(x))).doc, load = (x, k, t, o) => importCells(x, { [k]: t }, o).doc;
  const atm = (tags = {}, about = OSM) => cell([node(1, p, { amenity: 'atm', level: '3', ...tags })], about), errors = x => checkDoc(x).issues.filter(i => i.level === 'error').map(i => i.code), mine = x => x.features.find(f => f.osm);
  const choose = (x, s) => { const f = mine(x); return saved(M.updateFeature({ ...x, sources: { ...x.sources, mine: { url: '', collected: '', note: '', license: '', attribution: '', ...s } } }, f.id, { src: 'mine', geom: { type: 'Point', coordinates: [-73.87296, 40.7728] } })); };
  for (const [s, code] of [[{ name: 'Google Maps', attribution: 'Google' }, 'source-forbidden'], [{ name: 'City' }, null]]) {
    const d = choose(load(plan().d, other, atm()), s), was = errors(d), after = load(d, home, atm({ name: 'ATM' })); eq([after.sources[mine(after).src].name, mine(after).name, errors(after)], [s.name, 'ATM', was], `${s.name} stays the source chosen by hand`); ok(was.length && (!code || was.includes(code)), 'and stops the export');
    const lift = l => cell([node(1, p, { highway: 'elevator', level: l })], OSM), cut = x => saved(M.removeFloor(x, x.floors.find(f => f.level === 7).id)), back = load(cut(choose(load(blank(), other, lift('7')), s)), home, lift('7;8')); eq(back.sources[mine(back).src].name, s.name, 'also when it went with its floor and came back');
  }
  const untold = load(load(blank(), other, atm({}, {}), 'files'), home, atm()); eq(mine(untold).src, 'osm', 'a source nobody chose follows the element\'s own cell');
  const vouched = load(M.updateFeature(untold, mine(untold).id, { said: true }), '6800_-12312', null); eq([mine(vouched).src, mine(vouched).said], ['osm', true], 'one that was vouched for stays');

  const sign = (x, s) => load(x, s === 'G' ? other : home, atm({ 'level:ref': s })), short = x => x.floors.map(f => [f.short, f.sign0]); eq([short(sign(sign(blank(), 'G'), 'L1')), short(sign(sign(blank(), 'L1'), 'G'))], [[['L1', 'L1']], [['L1', 'L1']]], 'a floor has the sign its elements\' own cells give it, in either order');
  const g = sign(blank(), 'G'); eq(short(sign(saved(M.updateFloor(g, g.floors[0].id, { short: 'X' })), 'L1')), [['X', 'L1']], 'unless another was given here');

  const n = load(blank(), other, atm()), ghost = JSON.parse(JSON.stringify(n)), f = ghost.features.pop(); ghost.removed = [{ ...f.osm, was: { ...f, floors: [], name: 'ghost' } }]; eq(load(load(openProject(ghost).doc, '0_0', null), home, atm()).features.length, 0, 'a damaged record of a removed element brings nothing back');
}

// ---- Review round 14 ----------------------------------------------------------------------------------------------------
for (const name of ['google_maps', 'GoogleMaps', 'AppleMaps', 'googlemaps', 'survey;apple-maps', 'HERE', 'Go\u200bogle', 'maps.google.com', 'https://maps.app.goo.gl/x']) ok(M.forbiddenSource({ name }), `${name} is a map nobody may copy`);
eq(["Applebee's", 'Overture Maps', 'mapped in person', 'see here', 'OpenStreetMap'].map(name => M.forbiddenSource({ name })), [null, null, null, null, null], 'and these are not');
{
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), saved = x => openProject(JSON.parse(JSON.stringify(x))).doc, load = (x, k, t) => importCells(x, { [k]: t }).doc;
  const atm = tags => cell([node(1, p, { amenity: 'atm', level: '3', ...tags })], OSM), tagsIn = (x, k = home) => JSON.parse(exportCells(x).files.find(f => f.key === k).text).elements[0].tags;
  for (const source of ['google_maps', 'AppleMaps']) { const d = load(plan().d, home, atm({ source })), n = M.updateFeature(d, d.features.find(f => f.osm).id, { name: 'A' }), c = checkDoc(n); ok(c.issues.some(i => i.level === 'error' && i.code === 'source-forbidden'), `"${source}" on a published element stops the export`); }
  ok(!checkDoc(load(plan().d, home, atm({ source: 'bing_aerial' }))).issues.some(i => i.code === 'source-forbidden'), 'imagery OpenStreetMap may trace does not');

  const drawn = M.addFloor(blank(), { short: 'M', level: 3 }).doc, cells = [[other, atm({ 'level:ref': 'M' })], [home, atm({ 'level:ref': '3A' })]], signs = order => order.reduce((x, [k, t]) => saved(load(x, k, t)), drawn).floors.map(f => f.short);
  eq([signs(cells), signs([...cells].reverse())], [['M'], ['M']], 'a floor drawn here keeps its sign, also when a cell happened to use the same');

  const lift = (l, r) => cell([node(1, p, { highway: 'elevator', level: l, 'level:ref': r })], OSM), d = importCells(blank(), { [home]: lift('3;2', 'L3;L2'), [other]: lift('2;3', 'L2;L3') }).doc, by = l => d.floors.find(f => f.level0 === l).id;
  eq([d.floors.map(f => [f.level, f.short]), exportCells(d).changed], [[[2, 'L2'], [3, 'L3']], 0], 'signs go with the floors they are written beside');
  const up = M.updateFloor(d, by(3), { level: 5 }); eq([home, other].map(k => [tagsIn(up, k).level, tagsIn(up, k)['level:ref']]), [['2;5', 'L2;L3'], ['2;5', 'L2;L3']], 'in every copy, after a new number');
  const named = tagsIn(M.updateFeature(d, d.features[0].id, { name: 'Lift' })); eq([named.level, named['level:ref']], ['3;2', 'L3;L2'], 'and another edit leaves them alone');
}
{ const d = plan().d, says = province => checkDoc({ ...d, venue: { ...d.venue, address: { ...address, province } } }).issues.some(i => i.code === 'InvalidIsoProvinceCode'); eq([says('US-NY'), says('US-NYC'), says('CA-ON')], [false, true, false], 'a state the United States does not have'); }

// ---- Review round 15 ----------------------------------------------------------------------------------------------------
{
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), tagsIn = (x, k) => JSON.parse(exportCells(x).files.find(f => f.key === k).text).elements[0].tags;
  const lift = l => cell([node(1, p, { highway: 'elevator', level: l, 'level:ref': l.split(';').map(x => 'L' + x).join(';') })], OSM), d = importCells(blank(), { [home]: lift('3;2'), [other]: lift('3;1;2') }).doc, m = M.updateFloor(d, d.floors.find(f => f.level === 2).id, { short: 'M' });
  eq([home, other].map(k => [tagsIn(m, k).level, tagsIn(m, k)['level:ref']]), [['2;3', 'M;L3'], ['1;2;3', 'L1;M;L3']], 'a new sign alone stands beside its own floor, in every copy');
  const again = importCells(blank(), Object.fromEntries(exportCells(m).files.map(f => [f.key, f.text]))).doc; eq(again.floors.map(f => [f.level, f.short]), [[1, 'L1'], [2, 'M'], [3, 'L3']], 'and reads back so');

  const two = importCells(blank(), { [home]: lift('2'), [other]: lift('1;2;3') }).doc, by = (x, l) => x.floors.find(f => f.level === l).id, put = M.updateFeature(two, two.features[0].id, { floors: [by(two, 1), by(two, 2)] }), cut = M.removeFloor(put, by(put, 1)); eq([home, other].map(k => tagsIn(cut, k).level), ['2', '2'], 'floors chosen by hand reach every copy, also after one of them was removed');
  const atm = tags => cell([node(1, p, { amenity: 'atm', level: '3', ...tags })], OSM), own = x => x.features.find(f => f.osm), stops = x => checkDoc(x).issues.some(i => i.level === 'error' && i.code === 'source-forbidden' && i.for === 'both');
  for (const part of [{ 'source:geometry': 'Google Maps' }, { 'name:source': 'Apple Maps' }, { attribution: 'google_maps' }]) for (const [where, a, b] of [['itself', part, {}], ['a neighbouring copy', {}, part]]) {
    const x = importCells(plan().d, { [home]: atm(a), [other]: atm(b) }).doc, e = M.updateFeature(x, own(x).id, { ref: 'A' }), key = Object.keys(part)[0]; ok(stops(e), `${key} on ${where} stops both exports`);
    const mine = M.updateFeature(e, own(e).id, { src: 'survey' }), done = { ...mine, sources: { ...mine.sources, survey: { ...mine.sources.survey, name: 'Survey', license: 'CC0-1.0', attribution: 'Us' } } }; eq([stops(done), [home, other].map(k => key in tagsIn(done, k))], [false, [false, false]], 'until it is drawn from another source, which takes it out');
  }
  const bing = importCells(plan().d, { [home]: atm({ 'source:geometry': 'Bing' }) }).doc; ok(!stops(bing) && own(bing).src === 'osm', 'imagery OpenStreetMap traces does not');
  const file = importElements(plan().d, atm({ 'name:source': 'Google' })).doc; ok(stops(file), 'also from a single file');
}

// ---- Review round 16 ----------------------------------------------------------------------------------------------------
{
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), tagsIn = (x, k) => JSON.parse(exportCells(x).files.find(f => f.key === k).text).elements[0].tags;
  const lift = (l, r) => cell([node(1, p, { highway: 'elevator', level: l, 'level:ref': r })], OSM), d = importCells(blank(), { [home]: lift('3;2', 'L3;L2'), [other]: lift('2;3', 'L2;L3') }).doc, by = l => d.floors.find(f => f.level === l).id;
  const swapped = [['Temp', 2], ['L2', 3], ['L3', 2]].reduce((x, [short, l]) => M.updateFloor(x, by(l), { short }), d); eq([home, other].map(k => [tagsIn(swapped, k).level, tagsIn(swapped, k)['level:ref']]), [['2;3', 'L3;L2'], ['2;3', 'L3;L2']], 'signs that traded places are written, though they spell the old text');

  const atm = tags => cell([node(1, p, { amenity: 'atm', level: '3', ...tags })], OSM), stops = x => checkDoc(x).issues.some(i => i.level === 'error' && i.code === 'source-forbidden' && i.for === 'both'), own = x => x.features.find(f => f.osm);
  const x = importCells(plan().d, { [home]: atm({ name: 'ATM' }), [other]: atm({ name: 'Bank of Example', 'name:source': 'Apple Maps' }) }).doc, named = M.updateFeature(x, own(x).id, { name: 'Bank of Example' });
  eq([stops(x), stops(named), tagsIn(named, other)['name:source']], [true, true, 'Apple Maps'], 'a new name does not hide where the old one came from');
  const vouched = M.updateFeature(named, own(named).id, { said: true }); eq([stops(vouched), 'name:source' in tagsIn(vouched, other)], [false, false], 'a person vouching for the source does');
}
{
  const data = JSON.parse(JSON.stringify(checkDoc(plan().d).imdf.data)), level = data.level[0], door = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', type: 'Feature', feature_type: 'opening', geometry: { type: 'LineString', coordinates: [at(-10, -50), at(-5, -50)] }, properties: { category: 'pedestrian', accessibility: null, access_control: null, door: null, name: { fr: 'Entrée' }, alt_name: null, display_point: null, level_id: level.id } };
  const back = importImdf(blank(), { data: { ...data, opening: [door] } }), made = checkDoc(back.doc); eq([made.imdf.data.opening[0]?.properties.name, checkImdf(made.imdf.data).filter(i => i.level === 'error').length], [{ en: 'Entrée', fr: 'Entrée' }, 0], 'a kept record has a label in the language of the file');
  const raw = JSON.parse(JSON.stringify(made.imdf.data)); raw.opening[0].properties.name = { fr: 'Entrée' }; ok(checkImdf(raw).some(i => i.level === 'error' && i.code === 'LabelMustContainDefaultLanguage'), 'and the validator asks for one');

  const o = data.occupant[0], told = (phone, website) => { const r = importImdf(blank(), { data: { ...data, occupant: [{ ...o, properties: { ...o.properties, phone, website } }] } }), c = checkDoc(r.doc), q = c.imdf.data.occupant[0].properties; return [q.phone, q.website, c.errors.imdf, r.notes.some(n => /do(es)? not fit the IMDF standard/.test(n))]; };
  eq([told('555-1234', 'www.example.org'), told('+1 (718) 555-1234', 'https://example.org/a')], [[null, null, 0, true], ['+17185551234', 'https://example.org/a', 0, false]], 'phone numbers and websites are what the standard asks, or left out and reported');
  raw.occupant[0].properties.phone = '555-1234'; raw.occupant[0].properties.website = 'www.example.org'; eq(checkImdf(raw).filter(i => /^Invalid(Phone|Web)/.test(i.code)).length, 2, 'the validator checks both');
}

// ---- Review round 17 ----------------------------------------------------------------------------------------------------
{
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), atm = tags => cell([node(1, p, { amenity: 'atm', level: '3', ...tags })], OSM), saved = x => openProject(JSON.parse(JSON.stringify(x))).doc;
  const stops = x => checkDoc(x).issues.some(i => i.level === 'error' && i.code === 'source-forbidden' && i.for === 'both'), own = x => x.features.find(f => f.osm), copy = x => { const f = derived(x, own(x), { ...own(x), id: M.uuid(), osm: null }); return { doc: M.addFeature(x, f), made: [f] }; };
  const x = importCells(plan().d, { [home]: atm({}), [other]: atm({ 'source:geometry': 'Google Maps' }) }).doc, { doc, made } = copy(x), left = saved(M.removeFeatures(doc, [own(x).id])); eq([stops(x), stops(left)], [true, true], 'a copy keeps what its shape was drawn from, also without the first one and after saving');
  ok(!stops(M.updateFeature(left, made[0].id, { src: 'survey' })) && !stops(M.updateFeature(left, made[0].id, { said: true })), 'until a source is chosen or vouched for'); const vouched = copy(M.updateFeature(x, own(x).id, { said: true })); eq(vouched.made[0].from, undefined, 'one that was vouched for is copied as it is');
  const clean = importCells(plan().d, { [home]: atm({}), [other]: atm({}) }).doc; ok(!stops(copy(clean).doc), 'and others are not held back');
  // Round 18: the same, when the copy that names the map is loaded only after.
  for (const first of [home, other]) { // whichever of the two cells comes first
    const text = { [home]: atm(first === home ? {} : { 'source:geometry': 'Google Maps' }), [other]: atm(first === home ? { 'source:geometry': 'Google Maps' } : {}) }, then = first === home ? other : home, one = importCells(plan().d, { [first]: text[first] }).doc, c = copy(one);
    const alone = saved(M.removeFeatures(c.doc, [own(c.doc).id])), late = importCells(alone, { [then]: text[then] }).doc; eq([stops(one), stops(late)], [false, true], 'a copy hears of it when another cell is loaded');
    const twice = derived(late, late.features.find(f => f.id === c.made[0].id), { ...c.made[0], id: M.uuid(), osm: null }); ok(stops(M.addFeature(M.removeFeatures(late, [c.made[0].id]), twice)), 'and so does a copy of a copy');
    const chosen = importCells(M.updateFeature(alone, c.made[0].id, { src: 'survey' }), { [then]: text[then] }).doc; ok(!stops(chosen), 'not when it was given a source of its own');
  }
  const sent = copy(importCells(plan().d, { [home]: atm({}) }).doc), got = importImdf(plan().d, { data: JSON.parse(JSON.stringify(buildImdf(M.removeFeatures(sent.doc, [own(sent.doc).id])).data)) }).doc; ok(stops(importCells(got, { [home]: atm({}), [other]: atm({ 'name:source': 'Apple' }) }).doc) || !got.features.some(f => f.id === sent.made[0].id), 'also through an IMDF file'); eq(got.features.find(f => f.id === sent.made[0].id)?.from, { type: 'node', id: '1' }, 'which says what a copy is from');
  const outline = l => cell([way(7, box(-50, -50, 100, 100), { aeroway: 'terminal', building: 'yes', name: 'T', ...l })], OSM), near = Object.keys(around({})), base = importCells(blank(), { [KEY]: outline({}) }).doc, o = base.features[0], area = derived(base, o, M.makeFeature('unit', 'area', o.geom, { src: o.src })), beside = near.find(k => k !== KEY);
  ok(stops(importCells(M.removeFeatures(M.addFeature(base, area), [o.id]), { [beside]: outline({ source: 'Google Maps' }) }).doc), 'a floor area made from an outline too');
  const city = { source: 'City', 'source:license': 'CC0-1.0', 'source:attribution': 'City' }, prov = importCells(plan().d, { [other]: atm({}) }).doc, dup = copy(prov), told = importCells(M.removeFeatures(dup.doc, [own(prov).id]), { [home]: atm(city) }).doc; eq(told.sources[told.features.find(f => f.id === dup.made[0].id).src]?.name, 'City', 'and a source its own cell names later is credited');
}
{ const d = plan().d, bad = M.updateFloor(d, d.floors[0].id, { short: 'G;Lobby' }); ok(checkDoc(bad).issues.some(i => i.level === 'error' && i.code === 'floor-sign' && i.for === 'cells') && !checkDoc(d).issues.some(i => i.code === 'floor-sign'), 'a sign cell files would read as two is an error there'); }
eq(['+44 (0)20 7946 0958', '+44 20 7946 0958', '+1 (718) 555-1234', 'tel:+17185551234', '+0 123', '7185551234'].map(M.phoneOf), [null, '+442079460958', '+17185551234', '+17185551234', null, null], 'phone numbers whose digits are a guess are left out');
eq(['https://example.org/bad path', 'https://exam\nple.org', 'https://example.org/a?b=c#d', 'http://example.org', 'javascript:alert(1)', 'https://', 'https://a.b/<x>', 'https:///example.org', 'https://example.org/%ZZ', 'https://a..b', 'https://example.org/%C3%A9'].map(M.isWebsite), [false, false, true, true, false, false, false, false, false, false, true], 'websites are checked as they are written');

// ---- Review round 19: a source nobody chose is never lost ------------------------------------------------------------------
{ // Every order of up to four steps, for every pair of sources the element's two published copies can name.
  const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), city = { source: 'City', 'source:license': 'CC0-1.0', 'source:attribution': 'City' };
  const county = { ...city, 'source:license': 'CC-BY-4.0', 'source:attribution': 'City and County' }, credit = s => (s?.name ? [s.name, s.license, s.attribution].join() : ''), OF = { none: credit(M.SOURCE_PRESETS.osm), city: 'City,CC0-1.0,City', county: 'City,CC-BY-4.0,City and County' };
  const SAYS = { none: {}, city, county, google: { source: 'Google Maps' }, part: { 'source:geometry': 'google_maps' } }, isMap = s => s === 'google' || s === 'part', drawn = (d, f) => d.sources[f.src]?.name === 'Survey', mine = d => d.features.filter(f => !drawn(d, f));
  const src = { src: 'mine' }, start = (() => { let d = M.addFloor(blank(), { short: '1', level: 1 }).doc; d = { ...d, sources: { ...d.sources, mine: { name: 'Survey', license: 'CC0-1.0', attribution: 'Us', url: '', collected: '', note: '' } } };
    d = M.addFeature(d, M.makeFeature('outline', 'terminal', box(-60, -60, 120, 120), src)); return M.addFeature(d, M.makeFeature('unit', 'area', box(-50, -50, 100, 100), { ...src, floors: [d.floors[0].id] })); })();
  const load = (d, k, s) => importCells(d, { [k]: cell([node(1, p, { amenity: 'atm', level: '1', ...SAYS[s] })], OSM) }).doc;
  const STEPS = {
    copy: d => { const f = mine(d)[0]; return f && M.addFeature(d, derived(d, f, { ...f, id: M.uuid(), osm: null })); }, remove: d => mine(d)[0] && M.removeFeatures(d, [mine(d)[0].id]), reopen: d => openProject(JSON.parse(JSON.stringify(d))).doc,
    rename: d => mine(d).reduce((x, f) => M.updateFeature(x, f.id, { name: 'N' }), d), imdf: d => mine(d).length && importImdf(blank(), { data: JSON.parse(JSON.stringify(buildImdf(d).data)) }).doc };
  let states = 0; const bad = [];
  // `knew` is what the counting copy said last: a neighbouring copy that names no source says nothing against it.
  const walk = (d, h, o, left, seen, path, knew = 'none') => { for (const step of left) {
    if (step === 'imdf' && ((seen.home && isMap(h)) || (seen.other && isMap(o)))) continue; // an export of this is refused
    const next = step === 'home' ? load(d, home, h) : step === 'other' ? load(d, other, o) : STEPS[step](d); if (!next) continue;
    const now = step === 'imdf' ? {} : { ...seen, [step]: true }, steps = [...path, step], map = (now.home && isMap(h)) || (now.other && isMap(o)); states++;
    const counts = now.home ? h : now.other ? o : knew, known = counts === 'none' && !now.home ? knew : counts, quiet = known !== counts;
    if (!map) { const want = quiet ? [OF[known], OF.none] : [OF[known]]; if (mine(next).some(f => !want.includes(credit(next.sources[f.src])))) bad.push(['credit', h, o, ...steps].join(' '));
      // The published copies keep the credits they had, whatever else was changed about the element.
      if (!quiet) for (const { key: k, text } of exportCells(next).files) if (now[k === home ? 'home' : 'other']) for (const e of JSON.parse(text).elements.filter(e => e.id === 1)) if (e.tags.source !== SAYS[k === home ? h : o].source || e.tags['source:attribution'] !== SAYS[k === home ? h : o]['source:attribution']) bad.push(['cells', h, o, ...steps].join(' ')); }
    for (const f of mine(next)) { const alone = { ...next, features: next.features.filter(x => x === f || drawn(next, x)) }; if (map ? !checkDoc(alone).issues.some(i => i.code === 'source-forbidden' && i.for === 'both') : false) bad.push([h, o, ...steps].join(' ')); }
    if (steps.length < 4) walk(next, h, o, step === 'imdf' ? [...new Set([...left.filter(x => x !== 'imdf'), 'home', 'other'])] : left.filter(x => x !== step), now, steps, known); } };
  for (const h in SAYS) for (const o in SAYS) walk(start, h, o, ['home', 'other', ...Object.keys(STEPS)], {}, []);
  ok(states > 1000 && !bad.length, `sources survive every order of loading, copying, deleting, reopening and IMDF (${states} states): ${bad.slice(0, 5).join(' | ')}`);
  // A choice made here is a choice after a round trip, and what came along is not.
  const d = load(start, home, 'none'), f = mine(d)[0], trip = x => importImdf(blank(), { data: JSON.parse(JSON.stringify(buildImdf(x).data)) }).doc, there = trip(M.updateFeature(d, f.id, { src: 'mine' })), at1 = there.features.find(x => x.osm);
  eq([at1.said, at1.given, trip(d).features.find(x => x.osm).given], [true, undefined, true], 'IMDF files say which sources a person chose'); eq(checkDoc(load(load(there, home, 'none'), other, 'part')).issues.filter(i => i.code === 'source-forbidden').length, 0, 'and that one replaces what the cells say');
}
eq(['https://\\example.org', 'https://\nexample.org', 'https://example.org'].map(M.isWebsite), [false, false, true], 'the first letter of a host counts too');
eq(['https://a.b:8080/x?q=1&r=(2)#top', 'https://exämple.org/é', 'https://a.b#x#y', 'https://user:pw@a.b/', 'https://a.b/[x]', 'https:/a.b', 'https://-a.b', 'ftp://a.b', 'https://a.b/\u200b', 'HTTPS://A.B/%c3'].map(M.websiteOf), ['https://a.b:8080/x?q=1&r=(2)#top', 'https://xn--exmple-cua.org/%C3%A9', null, null, null, null, null, null, null, 'HTTPS://A.B/%c3'], 'only what an address may have');

// ---- Review round 20: a source nobody chose follows the cells, one a person chose stays -----------------------------------
{ const p = [-73.873, 40.773], home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), by = who => ({ source: 'City', 'source:license': 'CC-BY-4.0', 'source:attribution': who });
  const load = (d, k, tags) => importCells(d, { [k]: cell([node(1, p, { amenity: 'atm', level: '1', ...tags })], OSM) }).doc, trip = d => importImdf(blank(), { data: JSON.parse(JSON.stringify(buildImdf(d).data)) }).doc;
  const roomy = d => { const src = { src: 'mine' }; d = { ...d, sources: { ...d.sources, mine: { name: 'Survey', license: 'CC0-1.0', attribution: 'Us', url: '', collected: '', note: '' } } }; d = M.addFeature(d, M.makeFeature('outline', 'terminal', box(-60, -60, 120, 120), src)); return M.addFeature(d, M.makeFeature('unit', 'area', box(-50, -50, 100, 100), { ...src, floors: [d.floors[0].id] })); };
  const atm = d => d.features.find(f => f.cat === 'atm'), who = d => d.sources[atm(d).src].attribution, there = trip(roomy(load(blank(), other, by('City'))));
  const both = [[home, by('City and County')], [other, by('City')]]; for (const order of [both, [...both].reverse()]) eq(who(order.reduce((d, [k, t]) => load(d, k, t), there)), 'City and County', 'the credit in its own cell counts after IMDF');
  eq(who(load(load(there, home, {}), other, by('City'))), M.SOURCE_PRESETS.osm.attribution, 'also when that is OpenStreetMap'); eq(who(load(there, other, {})), 'City', 'a neighbouring copy that names none takes no credit away');
  // Details a person changed are theirs.
  eq(who(load(M.updateSource(there, atm(there).src, { attribution: 'Mine' }), home, by('City and County'))), 'Mine', 'changed details stay'); eq(who(load(trip(M.updateSource(load(there, other, by('City')), atm(load(there, other, by('City'))).src, { attribution: 'Mine' })), home, by('City and County'))), 'Mine', 'also through IMDF');
  // Vouching for a copy holds through IMDF, and a copy nobody vouched for stays refused.
  const d = roomy(load(blank(), home, {})), f = atm(d), copy = M.removeFeatures(M.addFeature(d, derived(d, f, { ...f, id: M.uuid(), osm: null })), [f.id]), refused = x => checkDoc(x).issues.some(i => i.code === 'source-forbidden' && i.ids.includes(atm(copy).id)), again = x => { const y = load(load(trip(x), home, {}), other, { 'source:geometry': 'Google Maps' }); return [y.features.find(q => q.id === atm(copy).id).said === true, refused(y)]; };
  eq([again({ ...copy, features: copy.features.map(x => (x.cat === 'atm' ? { ...x, said: true } : x)) }), again(copy)], [[true, false], [false, true]], 'a copy a person vouched for stays vouched for');
}
eq(['https:münchen.de', 'https:///münchen.de', 'https:/münchen.de', 'https://@münchen.de', 'https://münchen.de:/x', 'https://münchen.de/<x>', 'https://münchen.de/a?b=é#ü'].map(M.websiteOf), [null, null, null, null, null, null, 'https://xn--mnchen-3ya.de/a?b=%C3%A9#%C3%BC'], 'addresses with letters outside ASCII are not mended either');

// ---- Review round 21: a trip through IMDF changes nothing about what the published cells say, or about what was changed --------
{ const p = at(0, 0), home = G.cellKey(...G.cellOf(p)), other = G.cellsTouching([...p, ...p]).find(k => k !== home), src = { src: 'mine' }, q = at(12, 5);
  const start = (() => { let d = blank(); d = { ...d, sources: { ...d.sources, mine: { name: 'Survey', license: 'CC0-1.0', attribution: 'Us', url: '', collected: '', note: '' } } }; return M.addFeature(d, M.makeFeature('outline', 'terminal', box(-60, -60, 120, 120), src)); })();
  const area = d => d.floors.filter(f => !d.features.some(x => x.cat === 'area' && x.floors.includes(f.id))).reduce((x, f) => M.addFeature(x, M.makeFeature('unit', 'area', box(-50, -50, 100, 100), { ...src, floors: [f.id] })), d);
  const TAGS = { [home]: { amenity: 'atm', level: '1;2', name: 'New Bank', ref: 'N', 'level:ref': 'A;B' }, [other]: { amenity: 'bank', level: '1', name: 'Old Bank', ref: 'O', source: 'City', 'source:license': 'CC0-1.0', 'source:attribution': 'City' } }, WHERE = { [home]: p, [other]: q };
  const text = k => cell([node(1, WHERE[k], TAGS[k]), node(2, WHERE[k], { amenity: 'atm', level: '2' })], OSM), load = (d, ...ks) => ks.reduce((x, k) => importCells(x, { [k]: text(k) }).doc, d), both = d => importCells(d, { [home]: text(home), [other]: text(other) }).doc;
  const trip = d => importImdf(blank(), { data: JSON.parse(JSON.stringify(buildImdf(area(d)).data)) }).doc, one = d => d.features.find(f => f.osm?.id === '1'), upd = patch => d => M.updateFeature(d, one(d).id, patch), floor = (d, l) => d.floors.find(f => f.level0 === l).id;
  const out = d => JSON.stringify(exportCells(d).files.map(f => [f.key, JSON.parse(f.text).elements.filter(e => e.id > 0)]).filter(x => x[0] === home || x[0] === other).sort());
  const EDIT = { nothing: d => d, name: upd({ name: 'Old Bank' }), ref: upd({ ref: 'O' }), shape: upd({ geom: { type: 'Point', coordinates: q } }), kind: upd({ cat: 'bank' }), floors: d => upd({ floors: [floor(d, 1)] })(d), source: d => upd({ src: 'mine' })({ ...d, sources: { ...d.sources, mine: start.sources.mine } }), delete: d => M.removeFeatures(d, [one(d).id]), 'remove floor': d => M.removeFloor(d, floor(d, 2)), sign: d => M.updateFloor(d, floor(d, 1), { short: 'Z' }), number: d => M.updateFloor(d, floor(d, 2), { level: 5, ordinal: 5 }), all: d => upd({ name: 'Old Bank', cat: 'bank', geom: { type: 'Point', coordinates: q } })(d) };
  const ORDERS = { 'home first': d => load(d, home, other), 'neighbour first': d => load(d, other, home), together: both, twice: d => both(trip(load(d, other))) };
  for (const [what, edit] of Object.entries(EDIT)) for (const [how, order] of Object.entries(ORDERS)) {
    const straight = out(edit(both(start))); eq(out(order(trip(edit(both(start))))), straight, `${what}, IMDF, then cells ${how}`);
    if (what !== 'nothing' && !['floors', 'remove floor', 'number'].includes(what)) eq(out(order(edit(trip(both(start))))), straight, `IMDF, ${what}, then cells ${how}`); }
  eq(out(load(trip(load(start, other)), home, other)), out(both(start)), 'a neighbouring copy that went through IMDF does not write over the home cell');
  // A change another tool made counts as one made here.
  const file = buildImdf(area(load(start, home))).data, mine = (t, f) => f.kova_studio?.osm === 'node/1' && file[t].includes(f); for (const f of file.amenity.filter(f => mine('amenity', f))) { f.properties.name = { en: 'Theirs' }; f.geometry = { type: 'Point', coordinates: at(20, 20) }; }
  const theirs = one(both(importImdf(blank(), { data: JSON.parse(JSON.stringify(file)) }).doc)); eq([theirs.name, theirs.ref, theirs.geom.coordinates], ['Theirs', 'N', at(20, 20)], 'a name and a place another tool changed stay changed');
  // Back in a saved project, and with cells already there.
  eq(out(both(openProject(JSON.parse(JSON.stringify(trip(EDIT.all(both(start)))))).doc)), out(EDIT.all(both(start))), 'also after saving in between');
  // Choosing OpenStreetMap by hand is a choice.
  const osm = M.updateFeature(trip(load(start, other)), one(load(start, other)).id, { src: 'osm' }), copy = M.addFeature(osm, derived(osm, one(osm), { ...one(osm), id: M.uuid(), osm: null })), srcs = d => d.features.filter(f => f.cat !== 'area' && f.type === 'place' && f.name === 'Old Bank').map(f => f.src);
  eq([one(load(trip(osm), other)).src, srcs(load(copy, other))], ['osm', ['osm', 'osm']], 'OpenStreetMap chosen by hand stays, through IMDF and in a copy');
  // Removed with its floor and back again: it has its own credit.
  const gone = importCells(M.removeFloor(load(start, home), floor(load(start, home), 1)), { [other]: text(other) }).doc; ok(gone.sources[one(gone).src], 'a feature always has a source that exists');
}

// ---- Review round 22: kept records beside a drawing that changed, and country codes ------------------------------------------
{ const { d } = plan(), built = checkDoc(d).imdf, level = built.data.level[0].id, id = n => M.stableUuid('kept22', n), rec = (n, type, geometry, properties = {}) => ({ id: id(n), type: 'Feature', feature_type: type, geometry, properties: { category: { opening: 'pedestrian', fixture: 'furniture', section: 'retail' }[type], level_id: level, ...properties } });
  const line = (...p) => ({ type: 'LineString', coordinates: p }), open = extra => { const x = importImdf(blank(), readImdf([...imdfFiles(built, 'x'), { name: 'more.json', text: JSON.stringify({ type: 'FeatureCollection', features: extra }) }]), 'other.zip').doc; return { ...x, sources: Object.fromEntries(Object.entries(x.sources).map(([k, s]) => [k, s.license ? s : { ...M.SOURCE_PRESETS.survey }])) }; };
  const KINDS = { opening: line(at(40, 0), at(42, 0)), fixture: box(35, -30, 5, 5), kiosk: box(35, -30, 5, 5), section: box(35, -30, 5, 5), detail: line(at(36, -30), at(40, -30)) }, narrow = x => ({ ...x, features: x.features.map(f => (f.type === 'outline' || f.cat === 'corridor' ? { ...f, geom: G.mapGeometry(f.geom, p => [Math.min(p[0], at(30, 0)[0]), p[1]]) } : f)) });
  for (const [type, geom] of Object.entries(KINDS)) {
    const x = open([rec(type, type, geom)]), before = checkDoc(x), after = checkDoc(narrow(x)); eq([x.extra.length, before.imdf.data[type].length, before.errors.imdf], [1, 1, 0], `a sound ${type} is kept`);
    eq([after.imdf.data[type].length, after.errors.imdf, after.issues.some(i => i.code === 'kept-out' && i.level === 'warn')], [0, 0, true], `a ${type} outside the building as it is drawn now is left out, and named`);
    const bad = JSON.parse(JSON.stringify(before.imdf.data)); bad[type][0].geometry = G.mapGeometry(geom, p => [p[0] + 3e-4, p[1]]); ok(checkImdf(bad).some(i => i.level === 'error' && i.code.toLowerCase() === type + 'mustbecoveredbyreferencedlevel'), `the validator refuses a ${type} outside its level`); }
  const two = open([rec('a', 'fixture', box(35, -30, 5, 5)), rec('b', 'fixture', box(37, -30, 5, 5)), rec('c', 'fixture', box(43, -30, 5, 5)), rec('r', 'relationship', null, { level_id: undefined, category: 'traversal', direction: 'undirected', origin: { id: id('b'), feature_type: 'fixture' }, destination: { id: id('c'), feature_type: 'fixture' } })]), c = checkDoc(two);
  eq([two.extra.length, c.imdf.data.fixture.length, c.imdf.data.relationship.some(r => r.id === id('r')), c.errors.imdf], [4, 2, false, 0], 'of two fixtures in one place one is left out, with what names it');
  const both = JSON.parse(JSON.stringify(c.imdf.data)); both.fixture[1].geometry = both.fixture[0].geometry; ok(checkImdf(both).some(i => i.code === 'FixturesMustNotOverlap' && i.level === 'error'), 'and the validator refuses both');
  ok(checkDoc(open([rec('d', 'opening', line(at(0, -20), at(2, -20)))])).issues.some(i => i.code === 'OpeningMustBeCoveredByUnitBoundary' && i.level === 'warn'), 'a door in the middle of a room is pointed out');
  // The rest of the standard's list of violations that a kept record can break: not brought in, and refused by the validator.
  const door = v => open([rec('v', 'opening', line(at(40, 0), at(42, 0)), { door: v })]).extra[0].properties.door; eq([door({ type: 'sliding', material: 'glass', automatic: true }), door({ type: 'portal', material: 'cheese' })], [{ type: 'sliding', automatic: true, material: 'glass' }, { type: null, automatic: null, material: null }], 'door types and materials are the standard\'s');
  const print = built.data.building[0].id, sky = (n, g) => rec(n, 'footprint', g, { level_id: undefined, category: 'aerial', building_ids: [print] });
  eq([open([rec('x', 'fixture', KINDS.fixture, { category: 'sofa' })]).extra.length, open([rec('x', 'section', KINDS.section, { category: 'nook' })]).extra.length, open([rec('x', 'geofence', KINDS.section, { category: 'terminal' })]).extra.length, open([rec('x', 'geofence', KINDS.section, { category: 'terminal', level_ids: [level] })]).extra.length], [0, 0, 0, 1], 'unknown categories and geofences of nothing are not brought in');
  const news = d.features.find(f => f.name === 'News & Co'), at3A = built.data.unit.find(u => u.properties.name?.en === 'News & Co').properties.level_id, same3 = checkDoc(open([rec('s', 'fixture', news.geom, { level_id: at3A }), sky('p', box(-52, -52, 104, 104)), sky('q', box(-10, -10, 5, 5))]));
  eq([same3.imdf.data.fixture.length, same3.imdf.data.footprint.filter(f => f.properties.category === 'aerial').length, same3.errors.imdf], [0, 1, 0], 'a fixture that is exactly a room, and one overhang in another, are left out');
  const spoil = (type, edit) => { const x = JSON.parse(JSON.stringify(checkDoc(open([rec(type, type, KINDS[type] || KINDS.section, type === 'geofence' ? { category: 'terminal', level_ids: [level] } : {})])).imdf.data)); edit(x[type][0], x); return checkImdf(x).filter(i => i.level === 'error').map(i => i.code); };
  for (const [type, edit, code] of [['fixture', f => { f.properties.category = 'sofa'; }, 'CategoryMustBeValid'], ['section', f => { f.properties.category = null; }, 'CategoryMustBePresent'], ['geofence', f => { f.properties.level_ids = null; }, 'GeofenceMustHaveLevelOrBuildingReference'], ['opening', f => { f.properties.door = { type: 'portal' }; }, 'OpeningDoorMustBeValid'], ['opening', f => { f.properties.access_control = ['spell']; }, 'AccessControlMustBeValid'], ['opening', f => { f.properties.name = { en: 'A', 'not a tag': 'B' }; }, 'InvalidLanguageTag'], ['kiosk', (f, x) => { const u = x.unit.find(u => u.properties.level_id === level); f.geometry = u.geometry; }, 'KioskMustNotEqualUnit']]) ok(spoil(type, edit).includes(code), 'the validator knows ' + code);
  // Round 23. One thing on several floors: links between kept records follow the floors that are left, for every type that has them.
  const other = built.data.level[1].id, third = built.data.level[2].id, tie = M.stableUuid('tie'), floorOf = (x, l) => x.floors.find(f => Object.values(f.imdf || {}).includes(l)).id;
  for (const [type, on] of [['section', l => ({ level_id: l })], ['geofence', l => ({ level_id: undefined, level_ids: [l], category: 'terminal' })]]) {
    const pair = open([rec(type + 1, type, KINDS.section, { correlation_id: tie, ...on(level) }), rec(type + 2, type, KINDS.section, { correlation_id: tie, ...on(other) }), rec(type + 3, type, KINDS.section, { correlation_id: tie, ...on(third) })]), ties = c => c.imdf.data[type].map(f => f.properties.correlation_id === tie);
    const all = checkDoc(pair), less = M.removeFloor(pair, floorOf(pair, level)), c2 = checkDoc(less), c1 = checkDoc(M.removeFloor(less, floorOf(less, other))), says = c => c.issues.some(i => i.code === 'kept-alone' && i.level === 'warn');
    eq([ties(all), all.errors.imdf, says(all), ties(c2), c2.errors.imdf, says(c2), ties(c1), c1.errors.imdf, says(c1)], [[true, true, true], 0, false, [true, true], 0, false, [false], 0, true], `${type}s that are one thing on several floors, as floors go`);
    const odd = edit => { const x = JSON.parse(JSON.stringify(all.imdf.data)); edit(x[type]); return checkImdf(x).filter(i => i.level === 'error').map(i => i.code); };
    eq([odd(fs => fs.splice(1)), odd(fs => Object.assign(fs[1].properties, on(level))), odd(fs => { fs[0].properties.correlation_id = 'x'; })].map((x, i) => x.includes(['CorrelationIdMustBeMatched', 'LevelIDsMustBeDissimilarForCorrelationID', 'InvalidCorrelationID'][i])), [true, true, true], `the validator checks the links of ${type}s`);
  }
  // The same area is the same, wherever its corners start, whichever way they run, and with one more on an edge.
  const ring = news.geom.coordinates[0], turned = [...ring.slice(1), ring[1]], mid = [(ring[0][0] + ring[1][0]) / 2, (ring[0][1] + ring[1][1]) / 2];
  for (const [how, r] of Object.entries({ turned, backwards: [...ring].reverse(), 'with a corner more': [ring[0], mid, ...ring.slice(1)] })) { const geom = { type: 'Polygon', coordinates: [r] };
    eq([checkDoc(open([rec('t', 'fixture', geom, { level_id: at3A })])).imdf.data.fixture.length, spoil('fixture', (f, x) => { Object.assign(f, { geometry: geom }); f.properties.level_id = at3A; }).includes('FixtureMustNotEqualUnit')], [0, true], `a fixture that is a room, ${how}`); }
  // Round 24. With a concave courtyard too: its middle can lie outside it. A courtyard filled in is another shape.
  { const [ox, oy] = [Math.min(...news.geom.coordinates[0].map(p => p[0])), Math.min(...news.geom.coordinates[0].map(p => p[1]))], u = [[2, 2], [2, 16], [5, 16], [5, 5], [12, 5], [12, 16], [15, 16], [15, 2], [2, 2]].map(([x, y]) => [G.round7(ox + x * 1e-5), G.round7(oy + y * 1e-5)]), holed = { type: 'Polygon', coordinates: [ring, u] }, filled = { type: 'Polygon', coordinates: [u] };
    eq([G.ringProblem(holed), G.covers(holed, holed, .01), G.coincide(holed, holed), G.covers(holed, news.geom), G.covers(news.geom, holed), G.covers(holed, filled), G.coincide(holed, news.geom), G.overlaps(holed, filled)], ['', true, true, false, true, false, false, false], 'a room with a U-shaped courtyard equals itself, and nothing that fills the courtyard');
    const x = open([rec('u', 'fixture', holed, { level_id: at3A })]), same = checkDoc({ ...x, features: x.features.map(f => (f.name === 'News & Co' && f.type === 'unit' ? { ...f, geom: holed } : f)) });
    eq([same.imdf.data.fixture.length, same.errors.imdf, same.issues.some(i => i.code === 'kept-out'), spoil('fixture', (f, x) => { x.unit.find(u => u.properties.name?.en === 'News & Co').geometry = holed; Object.assign(f, { geometry: holed }); f.properties.level_id = at3A; }).includes('FixtureMustNotEqualUnit')], [0, 0, true, true], 'so a fixture with exactly that shape is left out with a warning, and refused by the validator'); }
  ok(sameGeometry(news.geom, { type: 'Polygon', coordinates: [turned] }) && !sameGeometry(news.geom, box(1, 1, 5, 5)), 'and a shape listed from another corner was not changed');
  eq(['en', 'en-US', 'zh-Hant-TW', 'de-1996', 'en-x', 'en-', 'e', 'en-a', 'en-x-shop', 'en_US'].map(M.isLanguage), [true, true, true, true, false, false, false, false, true, false], 'language tags are well formed'); eq(open([rec('l', 'section', KINDS.section, { name: { en: 'Shop', 'en-x': 'Foo' } })]).extra[0].properties.name, null, 'and labels with others are not brought in');
  // The basemap and its source, whatever became of the source.
  { const has = M.newDoc(VENUE), { usgs, ...rest } = has.sources, bare = { ...has, sources: rest }, own = { ...has, sources: { ...has.sources, usgs: { ...usgs, name: 'City' } } }, on = (d, b) => { const x = M.drawnFrom(d, b); return [x.sources[x.src].name, M.basemapOf(x)]; };
    eq([on(has, 'usgs'), on(bare, 'usgs'), on(own, 'usgs'), on(has, 'osm'), M.basemapOf(own, 'usgs'), M.drawnFrom(own, 'usgs').sources.usgs.name], [['USGS imagery', 'usgs'], ['USGS imagery', 'usgs'], ['USGS imagery', 'usgs'], ['OpenStreetMap', 'osm'], null, 'City'], 'drawing from the map on screen names that map'); }
  const country = (c, p) => checkDoc({ ...d, venue: { ...d.venue, address: { ...address, country: c, province: p } } }).issues.filter(i => /Country|Province/.test(i.code)).map(i => i.code);
  eq([country('UK', 'UK-ENG'), country('XX', 'XX-123'), country('GB', 'GB-ENG'), country('US', 'US-NJ'), country('HK', ''), country('US', ''), country('', '')], [['InvalidCountryCode'], ['InvalidCountryCode'], [], [], [], ['InvalidIsoProvinceCode'], ['InvalidCountryCode', 'InvalidIsoProvinceCode']], 'only countries that exist');
}

// ---- The preview: what each kind looks like -------------------------------------------------------------------------------------
{ const { lookOf, linesOf, GLYPHS } = await import('../js/studio/look.js'), point = { type: 'Point', coordinates: at(0, 0) }, room = box(0, 0, 20, 10), look = (type, cat, geom, o = {}) => lookOf(M.makeFeature(type, cat, geom, { floors: ['f'], ...o })), fill = (cat, o) => look('unit', cat, room, o).fill;
  eq([look('outline', 'terminal', room, { name: 'Terminal B' }), fill('corridor'), fill('area'), fill('room'), fill('shop'), fill('restroom_male'), fill('checkpoint'), fill('restricted'), look('unit', 'restricted', box(0, 0, 40, 2)).fill, look('connector', 'elevator', room).fill, fill('parking', { floors: [] })],
    [{ fill: 'terminal', rank: 0 }, 'hall', 'hall', 'room', 'room', 'restroom', 'security', 'service', 'strip', 'shaft', 'outside'], 'walkable floor, rooms, restrooms, checkpoints and service space each have their own fill, and a terminal no name');
  eq([look('place', 'gate', point, { ref: 'C101' }).pill, look('place', 'gate', point, { name: 'Gate 42' }).pill, look('unit', 'gate', room, { ref: 'B18' }).pill, look('place', 'gate', point).pill, look('place', 'gate', point).badge], ['C101', '42', 'B18', '', 'gate'], 'a gate is a pill with its code, or a dot without one');
  eq([look('unit', 'checkpoint', room).lines, look('place', 'checkpoint', point, { name: 'Security' }).lines, look('place', 'checkpoint', point, { name: 'TSA PreCheck' }).lines, look('unit', 'restroom', room, { name: 'Restroom 4' }).lines], [['Security', 'Checkpoint'], ['Security', 'Checkpoint'], ['TSA PreCheck'], []], 'checkpoints say so on two lines, restrooms have no text');
  eq(['restaurant', 'lounge', 'shop', 'information', 'atm', 'restroom', 'checkpoint'].map(c => look('place', c, point).badge), ['food', 'food', 'shop', 'info', 'info', 'restroom', 'security'], 'badges go by category');
  eq([look('place', 'shop', point, { sub: 'books' }).glyph, look('place', 'amenity', point, { sub: 'bureau_de_change' }).glyph, look('unit', 'corridor', room, { name: 'Hall' }).center, look('unit', 'room', room, { name: 'Kiosk' }).center], ['book', 'money', undefined, 'Kiosk'], 'books, currency, and names in plain rooms only');
  eq([linesOf('Dunkin'), linesOf('Mulberry Street Books'), linesOf('A'.repeat(40)), linesOf('  Mad   Ave Market ')], [['Dunkin'], ['Mulberry', 'Street Books'], ['A'.repeat(21) + '…'], ['Mad Ave', 'Market']], 'long names go on two lines');
  for (const [type, kinds] of [['place', M.CATEGORIES], ['connector', M.CONNECTORS]]) for (const cat of Object.keys(kinds)) { const l = look(type, cat, point); ok(l.badge && (l.glyph ? GLYPHS[l.glyph]?.d : cat === 'gate' || !kinds[cat].shapes?.includes('P')), `${cat} can be drawn as a point`); } }

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
