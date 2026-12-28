// Indoor coverage card on Venues: the live CDN index matched to the US catalog, with review notes.
// Maintenance: docs/indoor-coverage.md.
'use strict';
import { html, badge, fmtNum, fmtDate, rel, qs } from './util.js';
import * as api from './api.js';
import catalog from './indoor-catalog.js';
import { blocked, apple, publishes } from './indoor-records.js';

const expand = groups => new Map(groups.flatMap(([names, note]) => names.split(' ').map(name => [name, note])));
const reasons = expand(blocked), comparison = expand(apple);

export function inventory(cells, areas = catalog) {
  const venues = new Map(areas.map(row => [row[0], row]));
  for (const name of reasons.keys()) if (!venues.has(name)) venues.set(name, [name, 'airport', []]);
  return Array.from(venues.values(), ([name, kind, keys]) => {
    const count = cells ? keys.filter(key => Object.hasOwn(cells, key)).length : null;
    const published = !!count && count === keys.length;
    const status = reasons.has(name) ? 'Blocked' : !cells ? 'Unknown' : published ? 'Live' : 'Staged';
    const reason = reasons.get(name) || (status === 'Staged' ? 'Waiting for all catalog cells on the CDN.' : '');
    const note = comparison.get(name) || (kind === 'mall' ? 'Apple lists regions only. Verify this mall individually.' : 'Unclassified');
    return { name, kind, count, expected: keys.length, published, status, reason, note };
  });
}

const metric = (n, label) => html`<div class="tile"><strong>${fmtNum(n)}</strong><span>${label}</span></div>`;
export async function showCoverage(host, refresh = false) {
  host.innerHTML = '<p class="loading">Checking indoor coverage…</p>';
  let manifest, problem;
  try { manifest = await api.indoorManifest(refresh); } catch (e) { problem = e.message; /* The review records stay readable without it. */ }
  const rows = inventory(manifest?.cells);
  const published = rows.filter(r => r.published);
  const history = publishes.slice();
  if (manifest && !history.some(([rev]) => rev === manifest.rev)) history.unshift([manifest.rev, 'Current CDN · batch notes pending']);
  host.innerHTML = html`
    <div class="card-head"><h2>Indoor coverage</h2><button class="ghost sm" data-refresh>Refresh</button></div>
    ${manifest ? html`<div class="tiles">
      ${metric(Object.keys(manifest.cells).length, 'CDN cells · global')}
      ${metric(published.length, 'US venue records')}
      ${metric(published.filter(r => r.kind === 'airport').length, 'US airports')}
      ${metric(rows.filter(r => r.status === 'Staged').length, 'Staged')}
      ${metric(reasons.size, 'Blocked')}
    </div><div class="small">Revision <code>${manifest.rev}</code>${manifest.last ? html` <span class="muted" title="${fmtDate(manifest.last)}">published ${rel(manifest.last)}</span>` : ''}</div>`
    : html`<p class="alert alert-warn" role="status">${problem} Live coverage is unknown. Showing saved review notes and history.</p>`}
    <details class="collapse"><summary>Publish history</summary>
      ${history.map(([rev, note]) => html`<div class="coverage-entry">${rev === manifest?.rev ? badge('Current', 'ok') : ''} ${note}<br><code>${rev}</code></div>`)}
    </details>
    <p class="muted small">US catalog including Puerto Rico. Published records include empty cells and blocked repairs. Cell presence does not verify floors. Apple Maps comparison from <a href="https://github.com/kovamaps/kova-maps-ios/issues/182">#182</a> after batch 1.</p>
    <div class="coverage-filter"><input type="search" aria-label="Find indoor venue" placeholder="Find venue or code">
      <select aria-label="Coverage status">${['All statuses', ...new Set(rows.map(r => r.status))].map(s => html`<option>${s}</option>`)}</select></div>
    <div class="coverage-list" role="region" tabindex="0" aria-label="Indoor venue results"></div>`.s;
  const search = qs('input', host), filter = qs('select', host), list = qs('.coverage-list', host);
  function render() {
    const matches = rows.filter(r => (!filter.selectedIndex || filter.value === r.status) &&
      r.name.toLowerCase().includes(search.value.trim().toLowerCase()));
    list.innerHTML = html`${matches.length ? matches.map(r => html`<div class="coverage-entry">
      <div><strong>${r.name}</strong> · ${r.kind} ${badge(r.status, { Live: 'ok', Blocked: 'danger', Staged: 'warn' }[r.status])}
      ${r.expected && manifest ? html`<span class="muted small">${r.count}/${r.expected} cells</span>` : ''}</div>
      ${r.reason ? html`<div>${r.reason}</div>` : ''}
      <div class="muted small">Apple Maps · ${r.note}</div></div>`) : 'No matching venues.'}`.s;
    list.scrollTop = 0;
  }
  qs('[data-refresh]', host).onclick = () => showCoverage(host, true);
  search.oninput = filter.onchange = render;
  render();
}
