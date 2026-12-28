// Indoor coverage: the US catalog, venue status, the CDN index reader and the Venues card.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { init, indoorManifest, clearCaches } from '../js/api.js';
import catalog from '../js/indoor-catalog.js';
import { blocked, apple, publishes } from '../js/indoor-records.js';
import { inventory, showCoverage } from '../js/indoor.js';

// The committed catalog and records.
const names = catalog.map(r => r[0]);
assert.equal(new Set(names).size, names.length, 'one row per venue');
for (const [name, kind, keys] of catalog) {
  assert.ok(['airport', 'mall', 'station', 'other'].includes(kind), name);
  assert.ok(keys.length && new Set(keys).size === keys.length && keys.every(k => /^-?\d+_-?\d+$/.test(k)), name);
}
assert.ok(publishes.every(([rev]) => /^[a-f0-9]{32}$/.test(rev)) && new Set(publishes.map(p => p[0])).size === publishes.length, 'publish revisions');
const list = groups => groups.flatMap(([n]) => n.split(' '));
assert.equal(new Set(list(blocked)).size, list(blocked).length, 'a venue is blocked once');
assert.equal(new Set(list(apple)).size, list(apple).length, 'a venue has one Apple note');
for (const name of list(apple)) assert.ok(names.includes(name) || list(blocked).includes(name), `${name} is in the catalog or blocked`);

// Status rules.
const areas = [['OAK', 'airport', ['1_1']], ['CVG', 'airport', ['2_1', '2_2']], ['Mall', 'mall', ['1_1']]];
const rows = inventory({ '1_1': false, '2_1': true }, areas);
assert.equal(rows[0].status, 'Blocked');
assert.equal(rows[0].published, true);
assert.equal(rows[1].status, 'Staged');
assert.equal(rows[2].status, 'Live');
assert.match(rows[2].note, /regions/);
assert.equal(rows.find(r => r.name === 'GRR').note, 'Apple only');
assert.equal(inventory(null, areas)[1].status, 'Unknown');

// The reader.
const good = () => ({ version: 1, rev: 'a'.repeat(32), cells: { '1_1': true }, last: '2026-12-28T04:00:31Z' });
let reply = { data: good() };
const calls = [];
init({ functions: { invoke: async (...args) => { calls.push(args); return reply; } } });
assert.equal((await indoorManifest()).rev, 'a'.repeat(32));
await indoorManifest();
assert.deepEqual(calls, [['tower-tiles?dataset=indoor', { method: 'GET' }]], 'one request, then kept');
await indoorManifest(true);
assert.equal(calls.length, 2, 'refresh asks again');
clearCaches();
await indoorManifest();
assert.equal(calls.length, 3, 'signing out forgets it');
const failsWith = async (r, message) => { reply = r; await assert.rejects(indoorManifest(true), message); };
await failsWith({ data: { host: 'https://tiles.kovamaps.com', lanes: { generation: 7 }, sample: null } }, /updated tower-tiles/); // today's deployed function
await failsWith({ error: { context: { status: 403 } } }, /two-factor/);
await failsWith({ error: { context: { status: 429 } } }, /Too many/);
await failsWith({ error: { context: { status: 502 } } }, /CDN did not answer/);
await failsWith({ error: new Error('Failed to fetch') }, /unavailable/);
for (const bad of [null, {}, { ...good(), version: 2 }, { ...good(), rev: '<b>' }, { ...good(), cells: {} }, { ...good(), cells: [true] }, { ...good(), cells: 'abc' }, { ...good(), cells: { '1_1': 'false' } }, { ...good(), cells: { '<img>': true } }]) {
  await failsWith({ data: bad }, /expected format/);
}

// The card.
const settle = () => new Promise(r => setTimeout(r, 0));
const host = new JSDOM('<main></main>').window.document.querySelector('main');
reply = { data: good() };
clearCaches();
await showCoverage(host);
assert.match(host.textContent, /batch notes pending/);
assert.match(host.textContent, /published /);
const search = host.querySelector('input'), filter = host.querySelector('select');
search.value = 'grr';
search.oninput();
assert.match(host.querySelector('.coverage-list').textContent, /Blocked.*OSM.*Apple only/s);
search.value = 'no such venue';
search.oninput();
assert.match(host.querySelector('.coverage-list').textContent, /No matching venues/);
search.value = '';
filter.value = 'Blocked';
filter.onchange();
assert.equal(host.querySelectorAll('.coverage-list .coverage-entry').length, list(blocked).length);
reply = { data: { lanes: null } };
host.querySelector('[data-refresh]').onclick();
await settle();
assert.match(host.textContent, /updated tower-tiles Edge Function/);
assert.match(host.textContent, /CVG gate floors/, 'history stays readable');
assert.equal(host.querySelector('.tiles'), null, 'no live counts without the index');
assert.ok(host.querySelectorAll('.coverage-list .coverage-entry').length >= names.length, 'and so does the inventory');
console.log('PASS indoor coverage');
