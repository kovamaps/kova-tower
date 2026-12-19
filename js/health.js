// Data health: turns the answers Tower already reads (admin_map_data, admin_cameras, incident_feeds, venues,
// admin_coverage, traffic_reports, admin_digest_runs, tower-tiles) into one list of checks, each ok / warn /
// fail / unknown. Pure functions, no DOM, so tests can feed them fixed data and a fixed clock.
'use strict';

const DAY = 864e5;
// Imports (speed limits, transit, cameras) are re-run by hand from the iOS repo; older than this is worth a look.
export const IMPORT_WARN_DAYS = 180, IMPORT_FAIL_DAYS = 365;
export const DRIVE_WARN_DAYS = 2, DRIVE_FAIL_DAYS = 7;   // last day the apps reported drive coverage
export const DIGEST_WARN_HOURS = 30, DIGEST_FAIL_HOURS = 54; // daily digest
export const US_STATES = 50;
export const RANK = { fail: 0, warn: 1, unknown: 2, ok: 3 };

export const ageDays = (ts, now = Date.now()) => { const t = Date.parse(ts); return Number.isFinite(t) ? (now - t) / DAY : null; };

/** ok / warn / fail by age, unknown without a usable time. */
export function freshness(ts, warnDays, failDays, now = Date.now()) {
  const a = ageDays(ts, now);
  if (a == null) return 'unknown';
  return a >= failDays ? 'fail' : a >= warnDays ? 'warn' : 'ok';
}

/** Days (YYYY-MM-DD, UTC) in the last `span` whole days with no rows in `daily` ([{day, n}]); today is left out. */
export function gapDays(daily, span = 14, now = Date.now()) {
  const seen = new Map((daily || []).map(d => [String(d.day).slice(0, 10), +d.n || 0]));
  const out = [];
  for (let i = span; i >= 1; i--) { const day = new Date(now - i * DAY).toISOString().slice(0, 10); if (!seen.get(day)) out.push(day); }
  return out;
}

/** The newest day in daily with a non-zero count, or null. */
export const lastActiveDay = daily => (daily || []).filter(d => +d.n > 0).map(d => String(d.day).slice(0, 10)).sort().pop() || null;

const check = (area, name, status, detail, extra = {}) => ({ area, name, status, detail, updated: null, to: null, ...extra });
const errCheck = (area, name, e) => check(area, name, 'unknown', e?.needsUpgrade ? `Needs a migration (${e.migration || 'see System'})` : 'Unavailable: ' + (e?.message || e));
const importStatus = (r, now) => !r.enabled ? 'warn' : freshness(r.updated_at, IMPORT_WARN_DAYS, IMPORT_FAIL_DAYS, now);
const ageText = (ts, now) => { const a = ageDays(ts, now); return a == null ? 'no update time' : a < 1 ? 'updated today' : `updated ${Math.floor(a)} d ago`; };

/** src: { mapData, cameras, feeds, venues, coverage, reports24h, digest, tiles }, each the RPC's answer or { error }. */
export function buildChecks(src, now = Date.now()) {
  const out = [], bad = x => x == null || x.error;

  // 1. Venues, stores and floors.
  const A1 = 'Venues & floors';
  if (bad(src.venues)) out.push(errCheck(A1, 'Venue list', src.venues?.error));
  else {
    const vs = src.venues, on = vs.filter(v => v.enabled);
    const kinds = [...new Set(vs.map(v => v.kind || 'other'))].sort();
    for (const k of kinds) {
      const of = vs.filter(v => (v.kind || 'other') === k), live = of.filter(v => v.enabled), plans = live.filter(v => (v.sources || []).includes('mapbox'));
      const noSrc = of.filter(v => !(v.sources || []).length).length;
      const missing = k === 'airport' ? live.length - plans.length : 0;
      out.push(check(A1, `${k} venues`, noSrc ? 'fail' : missing ? 'warn' : live.length ? 'ok' : 'warn',
        `${live.length}/${of.length} on · ${plans.length} with Mapbox floor plans${missing ? ` · ${missing} airport${missing === 1 ? '' : 's'} without one` : ''}${noSrc ? ` · ${noSrc} with no plan source` : ''}`,
        { updated: of.map(v => v.updated_at).sort().pop() || null, to: '/venues', metric: { on: live.length, total: of.length, plans: plans.length } }));
    }
    if (!vs.length) out.push(check(A1, 'Venue list', 'warn', 'No venues configured.', { to: '/venues' }));
    else if (!on.length) out.push(check(A1, 'Venue list', 'fail', 'Every venue is switched off.', { to: '/venues' }));
  }
  if (src.indoorPlans) {
    const p = src.indoorPlans;
    out.push(p.error || p.cells == null ? check(A1, 'OpenStreetMap indoor plans', 'unknown', 'Nightly job status unavailable (GitHub)')
      : check(A1, 'OpenStreetMap indoor plans', p.cells ? freshness(p.last, 2, 7, now) : 'fail', `${p.cells} plan cells · nightly job ${ageText(p.last, now)}`, { updated: p.last }));
  }

  // 2. Speed cameras.
  const A2 = 'Speed cameras';
  if (bad(src.cameras)) out.push(errCheck(A2, 'Camera sources', src.cameras?.error));
  else if (!src.cameras.length) out.push(check(A2, 'Camera sources', 'warn', 'No cameras imported yet.', { to: '/map-data' }));
  else for (const r of src.cameras) {
    const n = +r.cameras || 0;
    out.push(check(A2, r.source, !n ? 'fail' : importStatus(r, now),
      `${n} cameras (${+r.speed || 0} speed, ${+r.redlight || 0} red light)${r.enabled ? '' : ' · switched off'} · ${ageText(r.updated_at, now)}`,
      { updated: r.updated_at, to: '/map-data', metric: { cameras: n } }));
  }

  // 3. Traffic feeds: work-zone incident feeds and driver traffic reports.
  const A3 = 'Traffic feeds';
  if (bad(src.feeds)) out.push(errCheck(A3, 'Incident feeds', src.feeds?.error));
  else {
    for (const f of src.feeds) {
      const https = /^https:\/\//i.test(f.url || '');
      out.push(check(A3, `${f.state} · ${f.name}`, !f.enabled || !https || !f.terms_url ? 'warn' : 'ok',
        `${f.format || 'wzdx'}${f.enabled ? '' : ' · disabled, skipped by the apps'}${https ? '' : ' · not https'}${f.terms_url ? '' : ' · no terms URL'}`,
        { updated: f.updated_at, to: '/feeds/' + encodeURIComponent(f.url) }));
    }
    const states = new Set(src.feeds.filter(f => f.enabled).map(f => f.state));
    out.push(check(A3, 'State coverage', !states.size ? 'fail' : 'ok', `${states.size}/${US_STATES} states with an enabled work-zone feed`, { to: '/feeds', metric: { states: states.size } }));
  }
  if (src.reports24h != null) {
    const r = src.reports24h;
    out.push(r.error ? errCheck(A3, 'Driver traffic reports', r.error)
      : check(A3, 'Driver traffic reports', r.count ? 'ok' : 'warn', r.count ? `${r.count}${r.capped ? '+' : ''} reports in the last 24 h` : 'No reports in the last 24 h', { updated: r.latest || null, to: '/reports' }));
  }

  // 4. Data-collection pipelines.
  const A4 = 'Pipelines';
  if (bad(src.mapData)) out.push(errCheck(A4, 'Map data', src.mapData?.error));
  else {
    const md = src.mapData;
    const regionOff = new Set((md.speed_limits || []).filter(r => !r.enabled).map(r => r.region));
    for (const r of md.speed_limit_sources || []) { const off = regionOff.has(r.region);
      out.push(check(A4, `Speed limits · ${r.source}`, off ? 'warn' : importStatus(r, now), `${+r.segments || 0} segments in ${r.region}${r.enabled ? '' : ' · switched off'}${off ? ` · region ${r.region} switched off` : ''} · ${ageText(r.updated_at, now)}`, { updated: r.updated_at, to: '/map-data' })); }
    if (!(md.speed_limit_sources || []).length) for (const r of md.speed_limits || []) out.push(check(A4, `Speed limits · ${r.region}`, importStatus(r, now), `${+r.segments || 0} segments · ${ageText(r.updated_at, now)}`, { updated: r.updated_at, to: '/map-data' }));
    for (const r of md.transit || []) out.push(check(A4, `Transit · ${r.region}`, importStatus(r, now), `${+r.stops || 0} stops, ${+r.agencies || 0} agencies${r.enabled ? '' : ' · switched off'} · ${ageText(r.updated_at, now)}`, { updated: r.updated_at, to: '/map-data' }));
  }
  if (src.coverage) {
    const c = src.coverage;
    if (c.error) out.push(errCheck(A4, 'Drive coverage reports', c.error));
    else {
      const last = lastActiveDay(c.daily), gaps = gapDays(c.daily, 14, now);
      const st = !last ? 'fail' : freshness(last + 'T23:59:59Z', DRIVE_WARN_DAYS, DRIVE_FAIL_DAYS, now);
      out.push(check(A4, 'Drive coverage reports', st === 'ok' && gaps.length ? 'warn' : st,
        last ? `${Math.round(+c.totals?.miles || 0)} miles in 30 d from ${+c.totals?.installs || 0} installs · last day ${last}${gaps.length ? ` · ${gaps.length} empty day${gaps.length === 1 ? '' : 's'} in the last 14` : ''}` : 'No drives reported in 30 days',
        { updated: last, to: '/map-data', gaps }));
    }
  }
  if (src.tiles) {
    const t = src.tiles;
    if (t.error) out.push(errCheck(A4, 'Lane tiles', t.error));
    else {
      const L = t.lanes || {}, fu = Date.parse(L.fresh_until);
      const upstream = !L.generation && L.status != null ? `Manifest unreachable (${L.status ? 'HTTP ' + L.status : L.error || 'network error'})` : null;
      out.push(check(A4, 'Lane tiles', upstream ? 'fail' : !L.generation ? 'warn' : !Number.isFinite(fu) ? 'warn' : fu < now ? 'fail' : 'ok',
        upstream || (L.generation ? `${L.tile_count ?? '?'} tiles · ${Number.isFinite(fu) ? 'fresh until ' + String(L.fresh_until).slice(0, 10) : 'no valid fresh-until date'}` : 'No manifest'), { updated: L.built || null, to: '/map-data' }));
    }
  }
  if (src.digest) {
    const d = src.digest;
    if (d.error) out.push(errCheck(A4, 'Daily digest', d.error));
    else {
      const last = [...d].sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
      const failed = last && !['sent', 'skipped', 'sending'].includes(last.outcome);
      const st = !last ? 'warn' : failed ? 'fail' : freshness(last.at, DIGEST_WARN_HOURS / 24, DIGEST_FAIL_HOURS / 24, now);
      out.push(check(A4, 'Daily digest', st, last ? `Last run ${last.outcome}${last.detail ? ' · ' + last.detail : ''}` : 'No scheduled sends yet', { updated: last?.at || null, to: '/admins' }));
    }
  }
  return out;
}

export function summarize(checks) {
  const s = { ok: 0, warn: 0, fail: 0, unknown: 0 };
  for (const c of checks) s[c.status] = (s[c.status] || 0) + 1;
  return s;
}

/** Worst first, then by area and name. */
export const sortChecks = checks => [...checks].sort((a, b) => RANK[a.status] - RANK[b.status] || a.area.localeCompare(b.area) || a.name.localeCompare(b.name));
