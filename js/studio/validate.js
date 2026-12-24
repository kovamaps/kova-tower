// Checks a floor plan: the drawing itself, where it came from, and the IMDF records it makes. The IMDF rules are the ones
// in the "Validations" list of OGC IMDF 1.0.0 that this data can break; a rule's name is its `code`.
'use strict';
import { polygonsOf, runsOf, bboxOf, boxesTouch, ringProblem, tooBig, finite, covers, overlaps, inGeometry, areaM2, signedArea, distance, edgeDistance, insidePoint, coincide } from './geo.js';
import { isLanguage, phoneOf, isWebsite, sourceGaps, forbiddenSource, labelOf, kindOf, isUuid, TYPES, OUTLINES, signOf } from './model.js';
import { readBase, sameGeometry, takenFrom, unwritable, misshapen, copySources } from './cells.js';
import { buildImdf, FEATURE_TYPES, EXT, ON_LEVEL, NO_OVERLAP, levelsNamed } from './imdf.js';
import { IMDF_CATEGORIES } from './imdf-categories.js';

export const LEVELS = { error: 'Errors', warn: 'Warnings', info: 'Notes' };
// The countries of ISO 3166-1, by two-letter code.
const COUNTRIES = new Set('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' '));
// Those for which ISO 3166-2 has no subdivisions, so that there is no province to give.
const NO_PROVINCE = new Set('AI AQ AS AW AX BL BM BV CC CK CW CX EH FK FO GF GG GI GP GS GU HK HM IM IO JE KY MF MO MP MQ MS NC NF NU PF PM PN PR RE SJ SX TC TF TK VA VG VI YT'.split(' '));
const PROVINCE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
// Only United States codes are checked against the list; elsewhere the form is.
const STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY AS GU MP PR UM VI'.split(' '));
const STRUCTURE = new Set(['brick', 'column', 'concrete', 'drywall', 'glass', 'structure', 'wood']);

export { ringProblem };

/** IMDF rules on finished records. Issues: { level, code, text, ids: [Studio feature ids], floor }. */
export function checkImdf(data, { profile = 'ogc' } = {}) {
  const out = [], byId = new Map(), of = f => f?.[EXT]?.id && f[EXT].type !== 'floor' && f[EXT].type !== 'venue' ? [f[EXT].id] : [];
  const name = f => { const n = f?.properties?.name; return (n && Object.values(n)[0]) || (f?.properties?.short_name && Object.values(f.properties.short_name)[0]) || f?.properties?.category || f?.feature_type; };
  const say = (level, code, text, f, more = {}) => out.push({ level, code, text, ids: of(f), ...(f?.[EXT]?.type === 'floor' ? { floor: f[EXT].id } : {}), ...more });
  const all = FEATURE_TYPES.flatMap(t => data[t] || []);
  for (const f of all) {
    if (typeof f.id !== 'string' || !f.id) say('error', 'FeatureMustHaveId', `A ${f.feature_type} has no ID.`, f);
    else if (byId.has(f.id)) say('error', 'FeatureIdMustBeUnique', `Two records share the ID ${f.id}.`, f);
    else if (!isUuid(f.id)) say('error', 'InvalidFeatureID', `The ID of ${name(f)} is not a version 4 UUID.`, f);
    byId.set(f.id, f);
    const p = f.properties || {}, g = f.geometry, list = IMDF_CATEGORIES[f.feature_type];
    if (list) {
      if (!p.category) say('error', 'CategoryMustBePresent', f.feature_type === 'venue' ? 'The venue has no category. Choose one under Venue.' : `${name(f)} has no IMDF category.`, f);
      else if (!list.has(p.category) && !(profile === 'kova' && ['gate', 'corridor', 'wall'].includes(p.category))) say('error', 'CategoryMustBeValid', `"${p.category}" is not an IMDF ${f.feature_type} category.`, f);
    }
    for (const k of ['name', 'alt_name', 'short_name']) if (p[k] != null && (typeof p[k] !== 'object' || !Object.keys(p[k]).length || Object.values(p[k]).some(v => typeof v !== 'string' || !v.trim()))) say('error', 'LabelMustNotBeBlank', `A ${f.feature_type} has a blank or malformed ${k}.`, f);
    for (const k of ['name', 'alt_name', 'short_name']) if (p[k] && typeof p[k] === 'object' && Object.keys(p[k]).length && !('en' in p[k])) say('error', 'LabelMustContainDefaultLanguage', `The ${k} of ${name(f)} has no English text, the language of the file.`, f);
    for (const k of ['name', 'alt_name', 'short_name']) if (p[k] && typeof p[k] === 'object' && Object.keys(p[k]).some(l => !isLanguage(l))) say('error', 'InvalidLanguageTag', `The ${k} of ${name(f)} is in a language with no such code.`, f);
    if (p.access_control != null && !(Array.isArray(p.access_control) && p.access_control.length && p.access_control.every(x => IMDF_CATEGORIES.access_control.has(x)))) say('error', 'AccessControlMustBeValid', `${name(f)} has an access control IMDF does not know.`, f);
    if (p.door != null && ((p.door.type != null && !IMDF_CATEGORIES.door.has(p.door.type)) || (p.door.material != null && !IMDF_CATEGORIES.door_material.has(p.door.material)))) say('error', 'OpeningDoorMustBeValid', `${name(f)} has a door of a type or material IMDF does not know.`, f);
    if (typeof p.phone === 'string' && p.phone.trim() && phoneOf(p.phone) !== p.phone) say('error', 'InvalidPhoneNumber', `The phone number of ${name(f)} must be written like +17185551234.`, f);
    if (typeof p.website === 'string' && p.website.trim() && !isWebsite(p.website)) say('error', 'InvalidWebsite', `The website of ${name(f)} must start with http:// or https://.`, f);
    for (const k of ['hours', 'phone', 'website']) if (p[k] != null && (typeof p[k] !== 'string' || !p[k].trim())) say('error', 'PropertyMustBeText', `The ${k} of ${name(f)} is not text.`, f);
    if (p.restriction != null && !IMDF_CATEGORIES.restriction.has(p.restriction)) say('error', 'RestrictionMustBeValid', `${name(f)} has a restriction IMDF does not know.`, f);
    if (p.accessibility != null && !(Array.isArray(p.accessibility) && p.accessibility.length && p.accessibility.every(x => IMDF_CATEGORIES.accessibility.has(x)))) say('error', 'AccessibilityMustBeValid', `${name(f)} has accessibility details IMDF does not know.`, f);
    if (['venue', 'footprint', 'level', 'unit', 'fixture', 'kiosk', 'section', 'geofence'].includes(f.feature_type)) {
      if (!polygonsOf(g).length) { if (f.feature_type !== 'venue' || data.building?.length) say('error', 'MustHavePolygonalGeometry', `${name(f)} must be a polygon.`, f); }
      else { const bad = ringProblem(g); if (bad) say('error', 'FileMustBeValidGeoJSON', `The ${f.feature_type} ${name(f)} ${bad}.`, f); else if (polygonsOf(g).some(r => signedArea(r[0]) < 0)) say('warn', 'RingOrientation', `The outer ring of ${name(f)} runs clockwise.`, f); }
    }
    if (['amenity', 'anchor'].includes(f.feature_type) && (g?.type !== 'Point' || !finite(g.coordinates))) say('error', 'MustHavePointGeometry', `${name(f)} must be a point.`, f);
    if (['opening', 'detail'].includes(f.feature_type) && (g?.type !== 'LineString' || !(g.coordinates?.length > 1) || !g.coordinates.every(finite))) say('error', 'MustHaveLineStringGeometry', `${name(f)} must be a line.`, f);
    if (['building', 'address', 'occupant', 'relationship'].includes(f.feature_type) && g) say('error', 'GeometryMustBeNull', `A ${f.feature_type} must have no geometry.`, f);
    if (p.display_point && (p.display_point.type !== 'Point' || !finite(p.display_point.coordinates))) say('error', 'DisplayPointMustBePointGeometry', `The label point of ${name(f)} is not a point.`, f);
    else if (p.display_point && polygonsOf(g).length && !covers(g, p.display_point, .1)) say(f.feature_type === 'venue' ? 'error' : 'warn', 'DisplayPointMustBeInside', `The label point of ${name(f)} is outside it.`, f);
  }
  const link = (f, id, type, code) => { const t = byId.get(id); if (!t || (type && t.feature_type !== type)) { say('error', code || 'ReferencedFeatureIDMustBeResolvable', `${name(f)} (${f.feature_type}) refers to a ${type || 'record'} that is not in the file.`, f); return null; } return t; };

  // Venue and address
  if ((data.venue || []).length !== 1) say('error', 'VenueCountMustBeExactlyOne', `There must be exactly one venue, not ${(data.venue || []).length}.`);
  const venue = data.venue?.[0], referenced = new Set();
  if (venue && !venue.properties.name) say('error', 'VenueMustHaveName', 'The venue has no name.', venue);
  for (const f of all) if (f.properties?.address_id) { referenced.add(f.properties.address_id); link(f, f.properties.address_id, 'address'); }
  if (venue && !venue.properties.address_id) say('error', 'VenueMustHaveAddress', 'The venue has no address.', venue);
  for (const a of data.address || []) {
    const p = a.properties;
    if (!p.address) say('error', 'AddressMustHaveAddressLine', 'The venue address has no address line. The venue\'s name is allowed where there is no street address.', a);
    if (!p.locality) say('error', 'AddressMustHaveLocality', 'The venue address has no city or locality.', a);
    if (!COUNTRIES.has(p.country)) say('error', 'InvalidCountryCode', `${p.country ? `"${p.country}" is not a country code. ` : ''}The country must be a two-letter ISO 3166 code such as US${p.country === 'UK' ? '; the United Kingdom is GB' : ''}.`, a);
    if (!p.province && NO_PROVINCE.has(p.country)) { /* nothing to give */ } else if (!PROVINCE.test(p.province || '')) say('error', 'InvalidIsoProvinceCode', 'The state or province must be an ISO 3166-2 code such as US-NY.', a);
    else if (p.province.startsWith('US-') && !STATES.has(p.province.slice(3))) say('error', 'InvalidIsoProvinceCode', `${p.province} is not a state or territory of the United States.`, a);
    else if (!p.province.startsWith(p.country + '-')) say('error', 'InvalidISOCountryAndISOProvinceCodeCombination', `The province ${p.province} is not in ${p.country}.`, a);
    if (!p.postal_code) say('warn', 'AddressShouldHavePostalCode', 'The venue address has no postal code.', a);
    if (!referenced.has(a.id)) say('error', 'AddressMustBeReferenced', 'An address is used by nothing.', a);
  }

  // Buildings, footprints and levels
  const levels = data.level || [], units = data.unit || [], unitsBy = new Map(levels.map(l => [l.id, []]));
  if (!(data.building || []).length) say('error', 'VenueMustHaveBuilding', 'There is no building to export. Draw a building outline with at least one room or area inside it.');
  for (const f of data.footprint || []) { if (!f.properties.building_ids?.length) say('error', 'FootprintMustReferenceBuilding', 'A footprint belongs to no building.', f); for (const id of f.properties.building_ids || []) link(f, id, 'building'); }
  for (const b of data.building || []) {
    if (!(data.footprint || []).some(f => f.properties.building_ids?.includes(b.id))) say('error', 'BuildingMustHaveAtLeastOneFootprint', `${name(b)} has no footprint.`, b);
    if (!levels.some(l => l.properties.building_ids?.includes(b.id))) say('error', 'BuildingHasNoLevel', `${name(b)} has no level.`, b);
  }
  for (const kind of ['ground', 'aerial']) { const prints = (data.footprint || []).filter(f => f.properties.category === kind && polygonsOf(f.geometry).length);
  prints.forEach((a, i) => prints.slice(i + 1).forEach(b => {
    if (!boxesTouch(bboxOf(a.geometry), bboxOf(b.geometry))) return;
    const ab = covers(a.geometry, b.geometry, 0), ba = covers(b.geometry, a.geometry, 0);
    if (ab || ba) say('error', kind === 'ground' ? 'GroundFootprintMustNotContainFootprint' : 'AerialFootprintMustNotContainFootprint', `One building ${kind === 'ground' ? 'outline' : 'overhang'} lies inside another. Give them separate footprints, or delete one.`, a, { ids: [...of(a), ...of(b)] });
  })); }
  for (const u of units) { const l = u.properties.level_id && link(u, u.properties.level_id, 'level'); if (!u.properties.level_id) say('error', 'UnitMustReferenceLevel', `${name(u)} is on no level.`, u); else if (l) unitsBy.get(l.id).push(u); }
  for (const l of levels) {
    const p = l.properties;
    if (!Number.isInteger(p.ordinal)) say('error', 'OrdinalMustBeInteger', `Floor ${name(l)} needs a whole number as its order.`, l);
    if (!p.name) say('error', 'LevelMustHaveName', 'A floor has no name.', l);
    if (!p.short_name) say('error', 'LevelMustHaveShortName', `Floor ${name(l)} has no sign.`, l);
    if (typeof p.outdoor !== 'boolean') say('error', 'OutdoorMustBeBoolean', `Floor ${name(l)} does not say whether it is outdoors.`, l);
    for (const id of p.building_ids || []) link(l, id, 'building');
    if (!unitsBy.get(l.id).length) say('error', 'LevelMustBeReferencedByUnit', `Floor ${name(l)} has no rooms or areas.`, l);
    for (const u of unitsBy.get(l.id)) if (polygonsOf(u.geometry).length && polygonsOf(l.geometry).length && !covers(l.geometry, u.geometry, .1)) say('error', 'UnitMustBeCoveredByReferencedLevel', `${name(u)} reaches outside its floor.`, u);
  }
  const ordinals = [...new Set(levels.map(l => l.properties.ordinal))].sort((a, b) => a - b);
  if (levels.length && !ordinals.includes(0)) say('warn', 'VenueShouldHaveGroundLevel', 'No exported floor has order 0, the ground floor.');
  const gap = ordinals.find((o, i) => i && o !== ordinals[i - 1] + 1);
  if (gap !== undefined) say('warn', 'OrdinalsShouldBeSequential', `The exported floor order jumps to ${gap}. A floor between may be missing or have nothing on it.`);
  for (const b of data.building || []) {
    const seen = new Set(), orders = new Set();
    for (const l of levels.filter(x => x.properties.building_ids?.includes(b.id))) {
      const s = Object.values(l.properties.short_name || {})[0], o = l.properties.ordinal;
      if (seen.has(s)) say('warn', 'LevelShortNameShouldBeDistinct', `Two floors of ${name(b)} are signed "${s}".`, l); seen.add(s);
      if (orders.has(o)) say('error', 'OrdinalMustBeDistinct', `Two floors of ${name(b)} have the same order.`, l); orders.add(o);
    }
  }

  // Rooms on each level
  const overlapped = new Map();
  for (const [id, us] of unitsBy) {
    const good = us.filter(u => polygonsOf(u.geometry).length).map(u => ({ u, b: bboxOf(u.geometry) }));
    good.forEach((a, i) => { for (let j = i + 1; j < good.length; j++) { const b = good[j]; if (boxesTouch(a.b, b.b) && overlaps(a.u.geometry, b.u.geometry, .15)) { if (!overlapped.has(id)) overlapped.set(id, { ids: new Set(), n: 0 }); const o = overlapped.get(id); o.n++; [...of(a.u), ...of(b.u)].forEach(x => o.ids.add(x)); } } });
  }
  for (const [id, o] of overlapped) say('warn', 'UnitsShouldNotOverlap', `On floor ${name(byId.get(id))}, ${o.n} ${o.n === 1 ? 'pair' : 'pairs'} of rooms or areas overlap. IMDF expects each spot to belong to one.`, null, { ids: [...o.ids], floor: byId.get(id)[EXT]?.id });

  // Places
  const repeats = list => new Set(list).size < list.length;
  const levelOf = f => byId.get(f.feature_type === 'occupant' ? byId.get(byId.get(f.properties.anchor_id)?.properties.unit_id)?.properties.level_id : byId.get(f.properties.unit_ids?.[0])?.properties.level_id)?.id;
  const spots = new Map(), gates = new Map(), pairs = new Map();
  for (const a of data.amenity || []) {
    const p = a.properties, l = levelOf(a);
    if (!p.unit_ids?.length) { say('error', 'AmenityMustReferenceUnit', `${name(a)} is in no room or area.`, a); continue; }
    const us = p.unit_ids.map(id => link(a, id, 'unit')).filter(Boolean);
    if (a.geometry?.type === 'Point') {
      for (const u of us) {
        if (!covers(u.geometry, a.geometry, .05)) say('warn', 'AmenityShouldBeCoveredByReferencedUnit', `${name(a)} is just outside the room it belongs to.`, a);
        const c = u.properties.category, v = ['elevator', 'escalator', 'stairs', 'movingwalkway'].includes(c);
        if ((v && p.category !== c) || (c.startsWith('restroom') && !p.category.startsWith('restroom')) || STRUCTURE.has(c) || c === 'opentobelow' || c === 'steps') say('warn', 'UnitMayOnlyContainMatchingAmenity', `${name(a)} is drawn inside ${/^[aeiou]/.test(c) ? 'an' : 'a'} ${c.replace(/\./g, ' ')}.`, a);
      }
      const at = l + '|' + a.geometry.coordinates.join(); if (spots.has(at)) say('warn', 'AmenityShouldNotEqualAmenity', `${name(a)} and ${name(spots.get(at))} are in exactly the same spot.`, a, { ids: [...of(a), ...of(spots.get(at))] }); spots.set(at, a);
    }
    if (p.category === 'unspecified' && !p.name) say('warn', 'UnspecifiedAmenityShouldHaveName', 'A place of an unspecified kind has no name.', a);
    if (p.category === 'boardinggate.aircraft' || p.category === 'gate') { if (!p.name) say('warn', 'AircraftBoardingGateAmenityShouldHaveName', 'A gate has no number.', a); else { const k = name(a) + '|' + l; if (gates.has(k)) say('warn', 'AmenityNameShouldNotBeDuplicate', `Gate ${name(a)} is on this floor twice.`, a, { ids: [...of(a), ...of(gates.get(k))] }); gates.set(k, a); } }
  }
  for (const a of data.anchor || []) { const u = a.properties.unit_id ? link(a, a.properties.unit_id, 'unit') : (say('error', 'AnchorMustReferenceUnit', 'An anchor is in no room.', a), null); if (u && a.geometry && !covers(u.geometry, a.geometry, .05)) say('error', 'AnchorMustBeCoveredByReferencedUnit', 'A shop is outside the room it belongs to.', a); }
  for (const o of data.occupant || []) { if (!o.properties.name) say('error', 'OccupantMustHaveName', 'A shop has no name.', o); if (!o.properties.anchor_id) say('error', 'OccupantMustReferenceAnchor', `${name(o)} has no anchor.`, o); else link(o, o.properties.anchor_id, 'anchor'); }
  for (const f of ['amenity', 'occupant', 'section', 'geofence'].flatMap(t => data[t] || [])) { const c = f.properties.correlation_id; if (!c) continue; if (!isUuid(c)) say('error', 'InvalidCorrelationID', `${name(f)} has a malformed correlation ID.`, f); const k = f.feature_type + c; if (!pairs.has(k)) pairs.set(k, []); pairs.get(k).push(f); }
  for (const fs of pairs.values()) { if (fs.length < 2) say('error', 'CorrelationIdMustBeMatched', `${name(fs[0])} claims to be on another floor too, but is not.`, fs[0]); else if (repeats(fs.flatMap(f => (levelsNamed(f).length ? levelsNamed(f) : f.feature_type === 'geofence' ? [] : [levelOf(f)])))) say('error', 'LevelIDsMustBeDissimilarForCorrelationID', `${name(fs[0])} is on one floor twice.`, fs[0]); }

  // Links between floors
  for (const r of data.relationship || []) {
    const p = r.properties;
    if (!['directed', 'undirected'].includes(p.direction)) say('error', 'DirectionMustBeValid', `The link ${name(r)} has no valid direction.`, r);
    const ends = [p.origin, ...(Array.isArray(p.intermediary) ? p.intermediary : []), p.destination];
    if (p.intermediary != null && !Array.isArray(p.intermediary)) say('error', 'IntermediaryMustBeList', `The link ${name(r)} has a malformed list of stops.`, r);
    if (p.category !== 'traversal' && !p.category?.startsWith('traversal.') && (!p.origin || !p.destination)) say('error', 'RelationshipMustHaveEnds', `The link ${name(r)} is missing an end.`, r);
    for (const e of ends) if (e) link(r, e.id, e.feature_type);
    if (p.category === 'elevator' && p.direction !== 'undirected') say('error', 'ElevatorMustBeUndirected', 'An elevator link must work both ways.', r);
    if (r[EXT] && ['escalator', 'stairs'].includes(p.category)) say('info', 'EscalatorConvention', `${labelFor(r)} is linked room to room. IMDF prefers links to the doors at each end, which Studio does not draw.`, r);
  }
  for (const t of ['opening', 'fixture', 'kiosk', 'section', 'detail']) for (const f of data[t] || []) if (f.properties.level_id) link(f, f.properties.level_id, 'level'); else say('error', 'MustReferenceLevel', `${name(f)} (${t}) is on no level.`, f);
  // Records kept from another tool, beside the floors and rooms as they are now.
  const flat = f => polygonsOf(f.geometry).length > 0, loose = new Map(), stray = (what, f) => { if (!loose.has(what)) loose.set(what, []); loose.get(what).push(f); };
  for (const t of ON_LEVEL) if (t !== 'unit') for (const f of data[t] || []) {
    const l = byId.get(f.properties.level_id), us = unitsBy.get(f.properties.level_id); if (!us || !f.geometry) continue;
    if (flat(l) && !covers(l.geometry, f.geometry, .1)) say('error', t[0].toUpperCase() + t.slice(1) + 'MustBeCoveredByReferencedLevel', `${name(f)} (${t}) reaches outside its floor.`, f);
    if (t === 'opening' && f.geometry.type === 'LineString' && !us.some(u => f.geometry.coordinates.every(p => edgeDistance(p, u.geometry) <= .3))) stray('OpeningMustBeCoveredByUnitBoundary', f);
    if (NO_OVERLAP.has(t) && us.some(u => coincide(u.geometry, f.geometry))) say('error', t === 'kiosk' ? 'KioskMustNotEqualUnit' : 'FixtureMustNotEqualUnit', `${name(f)} (${t}) is exactly a room.`, f);
    if (NO_OVERLAP.has(t) && flat(f)) { const p = insidePoint(f.geometry); if (!us.some(u => inGeometry(p, u.geometry))) stray(t === 'kiosk' ? 'KioskMustBeCoveredByUnit' : 'FixtureMustBeCoveredByUnit', f); }
  }
  for (const [code, fs] of loose) { const n = fs.length, one = n === 1, t = fs[0].feature_type; say('warn', code, t === 'opening' ? `${n} ${one ? 'door or opening is' : 'doors or openings are'} not on the edge of any room.` : `${n} ${t}${one ? ' is' : 's are'} in no room or area.`); }
  for (const t of NO_OVERLAP) { const fs = (data[t] || []).filter(flat).map(f => ({ f, b: bboxOf(f.geometry) })); fs.forEach((x, i) => { for (const y of fs.slice(i + 1)) if (x.f.properties.level_id === y.f.properties.level_id && boxesTouch(x.b, y.b) && overlaps(x.f.geometry, y.f.geometry, .1)) say('error', t === 'kiosk' ? 'KiosksMustNotOverlap' : 'FixturesMustNotOverlap', `${name(x.f)} and ${name(y.f)} (${t}s) take up the same space.`, x.f); }); }
  for (const f of data.geofence || []) if (!f.properties.level_ids?.length && !f.properties.building_ids?.length) say('error', 'GeofenceMustHaveLevelOrBuildingReference', `${name(f)} (geofence) names no floor or building.`, f);
  for (const f of data.geofence || []) for (const [k, t] of [['level_ids', 'level'], ['building_ids', 'building']]) for (const id of f.properties[k] || []) link(f, id, t);
  if (venue && polygonsOf(venue.geometry).length) for (const f of all) if (f !== venue && f.geometry && !covers(venue.geometry, f.geometry, .1)) say('error', 'FeatureMustBeWithinVenue', `${name(f)} is outside the venue.`, f);
  return out;
}
const labelFor = r => Object.values(r.properties.name || {})[0] || r[EXT]?.name || { escalator: 'An escalator', stairs: 'A staircase' }[r.properties.category] || 'A connector';

/** Everything to know before an export: { issues, imdf, errors }. Each issue says where it applies: `for` 'both', 'imdf' or 'cells'. */
export function checkDoc(doc, { profile = 'ogc' } = {}) {
  const issues = [], say = (level, code, text, ids = [], more = {}) => issues.push({ level, code, text, ids, for: 'both', ...more });
  const signs = new Map(), ids = new Set(), published = readBase(doc.base).elements;
  for (const f of doc.floors) {
    const s = f.short.trim();
    if (!s) say('error', 'floor-sign', `Floor ${f.name || signOf(f.level)} has no sign.`, [], { floor: f.id });
    if (signs.has(s) && s) say('warn', 'floor-sign-twice', `Two floors are signed "${s}".`, [], { floor: f.id }); signs.set(s, f);
    if (f.short.includes(';')) say('error', 'floor-sign', `The sign "${f.short}" has a semicolon, which cell files use between floors. Give the floor another sign.`, [], { floor: f.id, for: 'cells' });
    if (f.level !== f.ordinal) say('info', 'floor-number', `Floor ${s || f.level} is number ${f.level} in the apps and ${f.ordinal} in IMDF order. That is expected with mezzanines${Number.isInteger(f.level) ? ' or when signs start at 1' : `; the apps show it as "${signOf(f.level)}"`}.`, [], { floor: f.id });
  }
  const bySource = new Map(), geomSeen = new Map(), far = [], noFloor = [], oneFloor = [];
  for (const f of doc.features) {
    if (ids.has(f.id) || !isUuid(f.id)) say('error', 'feature-id', `${labelOf(f)} has a missing or repeated ID.`, [f.id]); ids.add(f.id);
    if (!kindOf(f) || !Object.hasOwn(TYPES, f.type)) say('error', 'feature-kind', 'A feature has an unknown kind.', [f.id]);
    const bad = polygonsOf(f.geom).length ? ringProblem(f.geom) : runsOf(f.geom).every(r => r.every(finite)) ? '' : 'has a point that is not on Earth';
    // A shape that is already broken in the published cells cannot go into IMDF, but it does not hold up a cell export.
    const before = f.osm && published.get(f.osm.type + '/' + f.osm.id)?.read, asPublished = before && sameGeometry(before.geom, f.geom);
    if (tooBig(f.geom)) { say('error', 'too-big', `${labelOf(f)} is larger or more detailed than any building could be.`, [f.id]); }
    if (bad) say('error', 'geometry', `${labelOf(f)} ${bad}.`, [f.id], asPublished ? { for: 'imdf' } : {});
    if (f.floors.some(x => !doc.floors.some(y => y.id === x))) say('error', 'floor-missing', `${labelOf(f)} is on a floor that no longer exists.`, [f.id]);
    if (!f.floors.length && f.type === 'unit' && !kindOf(f)?.ground && !(before && !before.levels.length)) noFloor.push(f.id); // published ones are named with the IMDF notes below
    if (f.type === 'connector' && f.floors.length === 1) oneFloor.push(f.id);
    if (f.type === 'place' && !f.name && !f.ref && kindOf(f)?.occupant) say('warn', 'place-name', `A ${kindOf(f).label.toLowerCase()} has no name.`, [f.id]);
    if (!bySource.has(f.src)) bySource.set(f.src, []); bySource.get(f.src).push(f.id);
    const k = f.type + f.cat + f.floors.join() + JSON.stringify(f.geom), twin = geomSeen.get(k); if (twin) say('warn', 'duplicate', `${labelOf(f)} is drawn twice in the same place.`, [f.id, twin]); geomSeen.set(k, f.id);
    if (doc.venue.radius && f.osm === null && distance(runsOf(f.geom)[0][0], [doc.venue.lon, doc.venue.lat]) > doc.venue.radius * 2 + 500) far.push(f.id);
  }
  for (const x of doc.extra) { if (!bySource.has(x.src)) bySource.set(x.src, []); bySource.get(x.src).push(null); } // kept IMDF records need a source too
  if (noFloor.length) say('error', 'unit-floor', `${noFloor.length} ${noFloor.length === 1 ? 'room or area has' : 'rooms and areas have'} no floor.`, noFloor);
  if (oneFloor.length) say('warn', 'connector-floors', `${oneFloor.length} ${oneFloor.length === 1 ? 'connector is' : 'connectors are'} on one floor only. Give each every floor it serves.`, oneFloor);
  if (far.length) say('warn', 'far', `${far.length} drawn ${far.length === 1 ? 'feature is' : 'features are'} far from ${doc.venue.name}.`, far);
  const copied = new Map(), passed = new Map(), edited = new Set(doc.features.filter(f => f.osm).map(f => f.osm.type + '/' + f.osm.id)), gone = new Set(doc.removed.map(o => o.type + '/' + o.id));
  for (const f of doc.features) { const o = f.osm || f.from, who = published.get(o?.type + '/' + o?.id)?.taken && !forbiddenSource(doc.sources[f.src]) && takenFrom(doc, f); if (who) copied.set(who, [...(copied.get(who) || []), f.id]); }
  for (const [who, list] of copied) say('error', 'source-forbidden', `${list.length} published ${list.length === 1 ? 'feature names' : 'features name'} ${who} as a source in one of the cells. Delete ${list.length === 1 ? 'it' : 'them'}, or draw ${list.length === 1 ? 'it' : 'them'} from another source and choose that one.`, list, { fix: 'own-source' });
  const named = new Set([...copied.values()].flat()), told = new Set(doc.features.filter(f => f.osm && named.has(f.id)).map(f => f.osm.type + '/' + f.osm.id));
  for (const [k, e] of published) if ((edited.has(k) ? e.stuck && !told.has(k) : e.taken) && !gone.has(k)) passed.set(e.taken, (passed.get(e.taken) || 0) + 1);
  for (const [who, n] of passed) say('warn', 'source-forbidden-kept', `${n} published ${n === 1 ? 'element' : 'elements'} Studio cannot edit, or cannot edit in every cell, ${n === 1 ? 'names' : 'name'} ${who} as a source. ${n === 1 ? 'It was' : 'They were'} there before this draft and should be taken out of the map.`);
  const unsure = [...new Set(copySources(doc).filter(({ source: s }) => !forbiddenSource(s) && sourceGaps(s).length).map(x => x.id))];
  if (unsure.length) say('error', 'copy-source', `${unsure.length} edited ${unsure.length === 1 ? 'feature has' : 'features have'} a copy in a neighbouring cell that names a source without a license or attribution we accept.`, unsure, { for: 'cells', fix: 'own-source' });
  const lines = new Set(doc.features.filter(f => f.geom.type === 'LineString').map(f => f.id)), bent = misshapen(doc), rings = bent.filter(i => lines.has(i)), broken = bent.filter(i => !lines.has(i) && !issues.some(x => x.level === 'error' && x.ids.includes(i)));
  if (rings.length) say('error', 'closed-line', `${rings.length} ${rings.length === 1 ? 'line ends where it begins and' : 'lines end where they begin and'} would read as a room in the cell files. Leave a small gap, or draw ${rings.length === 1 ? 'it' : 'each'} as two lines.`, rings, { for: 'cells' });
  if (broken.length) say('error', 'unwritable-shape', `${broken.length} ${broken.length === 1 ? 'shape has' : 'shapes have'} edges that cell files cannot tell apart. Draw ${broken.length === 1 ? 'it' : 'them'} again more simply.`, broken, { for: 'cells' });
  const odd = unwritable(doc).filter(i => !bent.includes(i)); if (odd.length) say('error', 'unwritable', `${odd.length} ${odd.length === 1 ? 'feature' : 'features'} would read as something else in the cell files, because of what ${odd.length === 1 ? 'its' : 'their'} other tags say. Choose another type, or delete and draw ${odd.length === 1 ? 'it' : 'them'} again.`, odd, { for: 'cells' });
  for (const [key, all] of bySource) {
    const s = doc.sources[key], gaps = sourceGaps(s), list = all.filter(Boolean), kept = all.length - list.length, n = [list.length && `${list.length} ${list.length === 1 ? 'feature' : 'features'}`, kept && `${kept} kept IMDF ${kept === 1 ? 'record' : 'records'}`].filter(Boolean).join(' and '), taken = s && forbiddenSource(s);
    if (gaps.includes('name')) say('error', 'source', `${n} ${all.length === 1 ? 'has' : 'have'} no source. Say where the drawing came from.`, list, { source: key });
    if (!s) continue;
    if (taken) { say('error', 'source-forbidden', `The source "${s.name || taken}" names ${taken}. Their maps are copyrighted and must not be copied; draw from another source.`, list, { source: key }); continue; }
    if (gaps.includes('license')) say('error', 'license', `${n} from "${s.name || 'an unnamed source'}" ${all.length === 1 ? 'has' : 'have'} no license we accept.`, list, { source: key });
    if (gaps.includes('attribution')) say('error', 'attribution', `The source "${s.name || 'unnamed'}" has no attribution.`, list, { source: key });
    if (gaps.includes('permission')) say('error', 'permission', `The source "${s.name}" relies on the venue's permission. Say in its note who gave it and when.`, list, { source: key });
  }
  const imdf = buildImdf(doc, { profile });
  // Notes that lose drawn work are warnings; the rest is expected.
  const LEVEL = { 'no-unit': 'warn', 'no-floor': 'warn', 'level-grown': 'warn', 'no-landing': 'warn', 'kept-out': 'warn', 'kept-alone': 'warn', 'empty-building': 'info', line: 'info' }, perFloor = new Map();
  for (const n of imdf.notes) {
    if (n.code === 'no-unit') { if (!perFloor.has(n.floor)) perFloor.set(n.floor, new Set()); n.ids.forEach(i => perFloor.get(n.floor).add(i)); continue; }
    say(LEVEL[n.code], n.code, n.text, n.ids, { floor: n.floor, for: 'imdf' });
  }
  let first = true; // one fix covers every floor, so it is offered once
  for (const [floor, set] of perFloor) { say('warn', 'no-unit', `On floor ${doc.floors.find(f => f.id === floor)?.short}, ${set.size} ${set.size === 1 ? 'place has' : 'places have'} no room or area under ${set.size === 1 ? 'it' : 'them'}, so IMDF leaves ${set.size === 1 ? 'it' : 'them'} out.`, [...set], { floor, for: 'imdf', ...(first ? { fix: 'floor-area' } : {}) }); first = false; }
  // Broken shapes were already named above.
  for (const i of checkImdf(imdf.data, { profile })) if (i.code !== 'FileMustBeValidGeoJSON') issues.push({ ...i, for: 'imdf' });
  const order = { error: 0, warn: 1, info: 2 }; issues.sort((a, b) => order[a.level] - order[b.level]);
  return { issues, imdf, errors: { imdf: issues.filter(i => i.level === 'error' && i.for !== 'cells').length, cells: issues.filter(i => i.level === 'error' && i.for !== 'imdf').length } };
}

/** For the "Add floor area" fix: [{ outline, floor }] where places stand on a floor of a building with nothing under them. */
export function floorAreasNeeded(doc) {
  const out = new Map(), outlines = doc.features.filter(f => f.type === 'outline');
  for (const n of buildImdf(doc).notes) if (n.code === 'no-unit') for (const id of n.ids) {
    const f = doc.features.find(x => x.id === id), p = runsOf(f.geom)[0], at = p[Math.floor((p.length - 1) / 2)];
    const o = outlines.filter(x => inGeometry(at, x.geom)).sort((a, b) => areaM2(polygonsOf(a.geom)[0][0]) - areaM2(polygonsOf(b.geom)[0][0]))[0];
    if (o) out.set(o.id + n.floor, { outline: o, floor: n.floor });
  }
  return [...out.values()];
}
