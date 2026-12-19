// Data health: one page to see whether every feed and data-collection pipeline is running, what is stale
// or failing, and how much coverage each source has. Read-only; reads only what Tower already reads.
'use strict';
import { html, raw, qs, qsa, fmtNum, fmtDate, rel, href, table, badge, barChart, downloadCSV } from '../util.js';
import * as api from '../api.js';
import { buildChecks, summarize, sortChecks, gapDays, US_STATES } from '../health.js';
import { indoorPlans } from './mapdata.js';

const TONE = { ok: ['OK', 'ok'], warn: ['Check', 'tone-seen'], fail: ['Failing', 'danger'], unknown: ['Unknown', ''] };
const pill = s => badge(TONE[s][0], TONE[s][1]);
const AREAS = ['Venues & floors', 'Speed cameras', 'Traffic feeds', 'Pipelines'];
const settle = p => p.then(v => v, error => ({ error }));
const tile = (v, l, sub, tone) => html`<div class="tile health-${tone || 'none'}"><strong>${v}</strong><span>${l}</span>${sub ? html`<em class="delta muted" style="color:var(--muted)">${sub}</em>` : ''}</div>`;
const meter = (n, of) => { const p = of > 0 ? Math.min(100, Math.round(n / of * 100)) : 0; return html`<div class="meter" role="img" aria-label="${p}%"><span style="width:${p}%"></span></div><span class="small muted">${fmtNum(n)}/${fmtNum(of)} · ${p}%</span>`; };

async function recentReports() {
  const rows = await api.reports({ days: 1 });
  return { count: rows.length, capped: rows.length >= api.PAGE, latest: rows[0]?.created_at || null };
}

export async function gather() {
  const [mapData, cameras, feeds, venues, coverage, reports24h, digest, tiles, plans] = await Promise.all([
    settle(api.mapData()), settle(api.cameras()), settle(api.feeds()), settle(api.venues()), settle(api.coverage(30)),
    settle(recentReports()), settle(api.digestRuns()), settle(api.tileStatus()), settle(indoorPlans()),
  ]);
  return { mapData, cameras, feeds, venues, coverage, reports24h, digest, tiles, indoorPlans: plans };
}

export default async function health(ctx) {
  ctx.el.innerHTML = '<p class="loading">Checking every source…</p>';
  const src = await gather(), now = Date.now();
  if (!ctx.alive()) return;
  const checks = sortChecks(buildChecks(src, now)), s = summarize(checks);
  const problems = s.fail + s.warn;
  const venues = Array.isArray(src.venues) ? src.venues : null, feeds = Array.isArray(src.feeds) ? src.feeds : null, cams = Array.isArray(src.cameras) ? src.cameras : null;
  const na = html`<span class="small muted">unavailable</span>`, m = (list, f) => list ? f(list) : na;
  const liveVen = (venues || []).filter(v => v.enabled), planned = liveVen.filter(v => (v.sources || []).includes('mapbox'));
  const cov = src.coverage && !src.coverage.error ? src.coverage : null;
  const gaps = cov ? gapDays(cov.daily, 14, now) : [];

  ctx.el.innerHTML = html`
    <div class="tiles">
      ${tile(fmtNum(s.fail), 'Failing', 'needs action now', s.fail ? 'fail' : 'ok')}
      ${tile(fmtNum(s.warn), 'To check', 'stale, off or partial', s.warn ? 'warn' : 'ok')}
      ${tile(fmtNum(s.ok), 'Healthy', `of ${checks.length} checks`, 'ok')}
      ${tile(fmtNum(s.unknown), 'Unknown', 'source did not answer', s.unknown ? 'warn' : 'none')}
    </div>

    <section class="card" style="margin-top:18px"><div class="card-head"><h2>Coverage</h2><span class="muted small">How much of each source we collect</span></div>
      <div class="cov-grid">
        <div><h3 class="eyebrow">Venues on</h3>${m(venues, v => meter(liveVen.length, v.length))}</div>
        <div><h3 class="eyebrow">Live venues with Mapbox floor plans</h3>${m(venues, () => meter(planned.length, liveVen.length))}</div>
        <div><h3 class="eyebrow">Camera sources on</h3>${m(cams, c => html`${meter(c.filter(r => r.enabled).length, c.length)}<span class="small muted"> · ${fmtNum(c.reduce((n, r) => n + (+r.cameras || 0), 0))} cameras</span>`)}</div>
        <div><h3 class="eyebrow">States with a work-zone feed</h3>${m(feeds, f => meter(new Set(f.filter(x => x.enabled).map(x => x.state)).size, US_STATES))}</div>
        <div><h3 class="eyebrow">Days with drive reports (last 14)</h3>${cov ? meter(14 - gaps.length, 14) : html`<span class="small muted">unavailable</span>`}</div>
      </div>
      ${cov && (cov.daily || []).length ? html`<div style="margin-top:14px">${barChart('Drive miles reported per day', cov.daily)}</div>` : ''}
      ${gaps.length ? html`<p class="small muted" style="margin:8px 0 0">No drive reports on ${gaps.join(', ')} (UTC).</p>` : ''}
    </section>

    <section class="card" style="margin-top:18px"><div class="card-head"><h2>Checks</h2><div class="row">
        <label class="inline small" style="margin:0"><input type="checkbox" data-problems ${raw(problems ? 'checked' : '')}> Problems only</label>
        <button type="button" class="ghost sm" data-export>Export CSV</button></div></div>
      ${problems || s.unknown ? '' : html`<p class="alert" style="margin:0 0 10px">${badge('All clear', 'ok')} Every source that answered looks healthy.</p>`}
      <div data-groups></div>
      <p class="muted small" style="margin:10px 0 0">Imports (speed limits, transit, cameras) are flagged after ${180} days without a refresh and failing after a year; drive coverage after 2 and 7 days without a report; the digest after 30 and 54 hours. Tower records no per-fetch status for work-zone feeds (the apps pull them directly), so a feed is checked for being on, https and having terms. Drive days come from daily miles rounded to 0.1, so a day with only a few hundred feet of reports reads as empty. Generated ${fmtDate(now)}.</p>
    </section>`.s;

  const groups = qs('[data-groups]', ctx.el), only = qs('[data-problems]', ctx.el);
  const render = () => {
    const shown = only.checked ? checks.filter(c => c.status !== 'ok') : checks;
    groups.innerHTML = html`${AREAS.map(a => {
      const rows = shown.filter(c => c.area === a), all = summarize(checks.filter(c => c.area === a));
      return html`<h3 class="eyebrow health-area" style="margin-top:14px">${a} <span class="muted small">${all.fail ? html`${all.fail} failing · ` : ''}${all.warn ? html`${all.warn} to check · ` : ''}${all.ok} ok</span></h3>
        ${table(['Status', 'Source', 'Detail', 'Updated'], rows.map(c => [pill(c.status), c.to ? html`<a href="${href(c.to)}">${c.name}</a>` : c.name, html`<span class="small">${c.detail}</span>`, c.updated ? html`<span title="${fmtDate(c.updated)}">${rel(c.updated)}</span>` : '—']),
          { emptyText: only.checked ? 'No problems here.' : 'Nothing to check.' })}`;
    })}`.s;
  };
  only.onchange = render; render();
  qs('[data-export]', ctx.el).onclick = () => downloadCSV('tower-data-health', ['area', 'source', 'status', 'detail', 'updated'], checks.map(c => [c.area, c.name, c.status, c.detail, c.updated || '']));
}
