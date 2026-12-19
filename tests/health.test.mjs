// Data health checks (js/health.js): freshness, gap days and the check list on fixed data and a fixed clock.
import { freshness, gapDays, lastActiveDay, buildChecks, summarize, sortChecks } from '../js/health.js';
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const NOW = Date.parse('2026-12-18T12:00:00Z'), ago = d => new Date(NOW - d * 864e5).toISOString();
const find = (cs, name) => cs.find(c => c.name === name);

ok(freshness(ago(1), 2, 7, NOW) === 'ok' && freshness(ago(3), 2, 7, NOW) === 'warn' && freshness(ago(8), 2, 7, NOW) === 'fail', 'freshness ok / warn / fail by age');
ok(freshness(null, 2, 7, NOW) === 'unknown' && freshness('nope', 2, 7, NOW) === 'unknown', 'freshness without a time is unknown');
const daily = [{ day: '2026-12-17', n: 5 }, { day: '2026-12-15', n: 2 }, { day: '2026-12-14', n: 0 }];
const g = gapDays(daily, 4, NOW);
ok(JSON.stringify(g) === '["2026-12-14","2026-12-16"]', 'gap days: zero and missing days, today left out');
ok(lastActiveDay(daily) === '2026-12-17' && lastActiveDay([]) === null, 'last active day');

const src = {
  venues: [
    { short_name: 'msp', kind: 'airport', enabled: true, sources: ['mapbox'], updated_at: ago(3) },
    { short_name: 'ord', kind: 'airport', enabled: true, sources: ['osm'], updated_at: ago(2) },
    { short_name: 'moa', kind: 'mall', enabled: true, sources: [], updated_at: ago(1) },
  ],
  cameras: [
    { source: 'nyc', cameras: 900, speed: 800, redlight: 100, enabled: true, updated_at: ago(30) },
    { source: 'dc', cameras: 50, enabled: true, updated_at: ago(400) },
    { source: 'chi', cameras: 0, enabled: true, updated_at: ago(1) },
    { source: 'sea', cameras: 10, enabled: false, updated_at: ago(1) },
  ],
  feeds: [{ state: 'MN', name: 'MnDOT', url: 'https://x/wzdx', enabled: true, terms_url: 'https://t' }, { state: 'IA', name: 'IA', url: 'http://y', enabled: true }, { state: 'VA', name: 'VA', url: 'https://z', enabled: false }],
  mapData: { speed_limit_sources: [{ source: 'fdot', region: 'FL', segments: 10, enabled: true, updated_at: ago(200) }], transit: [{ region: 'MN', stops: 5, agencies: 1, enabled: true, updated_at: ago(10) }] },
  coverage: { totals: { miles: 120, installs: 3 }, daily: Array.from({ length: 14 }, (_, i) => ({ day: ago(i + 1).slice(0, 10), n: 10 })) },
  reports24h: { count: 0 },
  digest: [{ at: ago(0.5), outcome: 'sent' }],
  tiles: { lanes: { generation: 'g', tile_count: 3, fresh_until: ago(1) } },
  indoorPlans: { error: new Error('offline') },
};
const cs = buildChecks(src, NOW);
ok(find(cs, 'airport venues').status === 'warn' && /1 airport without one/.test(find(cs, 'airport venues').detail), 'airport without a Mapbox floor plan is flagged');
ok(find(cs, 'mall venues').status === 'fail', 'venue with no plan source fails');
ok(find(cs, 'nyc').status === 'ok' && find(cs, 'dc').status === 'fail' && find(cs, 'chi').status === 'fail' && find(cs, 'sea').status === 'warn', 'camera sources: fresh ok, year-old fail, empty fail, off warn');
ok(find(cs, 'MN · MnDOT').status === 'ok' && find(cs, 'IA · IA').status === 'warn' && find(cs, 'VA · VA').status === 'warn', 'feeds: https ok, http warn, disabled warn');
ok(/2\/50 states/.test(find(cs, 'State coverage').detail), 'state coverage counts enabled states');
ok(find(cs, 'Driver traffic reports').status === 'warn', 'no traffic reports in 24 h warns');
ok(find(cs, 'Speed limits · fdot').status === 'warn' && find(cs, 'Transit · MN').status === 'ok', 'import freshness');
ok(find(cs, 'Drive coverage reports').status === 'ok', 'drive reports every day: ok');
ok(find(cs, 'Lane tiles').status === 'fail', 'lane tiles past fresh-until fail');
ok(find(cs, 'Daily digest').status === 'ok', 'recent sent digest ok');
ok(find(cs, 'OpenStreetMap indoor plans').status === 'unknown', 'GitHub unreachable: unknown, not failing');

const gappy = buildChecks({ coverage: { totals: {}, daily: [{ day: ago(1).slice(0, 10), n: 4 }] } }, NOW);
ok(find(gappy, 'Drive coverage reports').status === 'warn' && find(gappy, 'Drive coverage reports').gaps.length === 13, 'recent but gappy drive reports warn with the gap days');
ok(find(buildChecks({ coverage: { daily: [] } }, NOW), 'Drive coverage reports').status === 'fail', 'no drives in 30 days fail');
ok(find(buildChecks({ digest: [{ at: ago(0.1), outcome: 'not_sent' }] }, NOW), 'Daily digest').status === 'fail', 'digest not sent fails');
const up = buildChecks({ cameras: { error: Object.assign(new Error('x'), { needsUpgrade: true }) }, venues: { error: new Error('denied') } }, NOW);
ok(up.every(c => c.status === 'unknown') && /Needs a migration/.test(find(up, 'Camera sources').detail) && /Unavailable: denied/.test(find(up, 'Venue list').detail), 'errors become unknown checks, missing migrations named');

ok(find(buildChecks({ feeds: [{ state: 'MN', name: 'A', url: 'https://a', enabled: true }] }, NOW), 'MN · A').status === 'warn', 'feed without terms warns');
ok(find(buildChecks({ mapData: { speed_limits: [{ region: 'FL', enabled: false }], speed_limit_sources: [{ source: 'fdot', region: 'FL', enabled: true, updated_at: ago(1) }] } }, NOW), 'Speed limits · fdot').status === 'warn', 'source in a switched-off region warns');
ok(find(buildChecks({ tiles: { lanes: { status: 503 } } }, NOW), 'Lane tiles').status === 'fail' && /HTTP 503/.test(find(buildChecks({ tiles: { lanes: { status: 503 } } }, NOW), 'Lane tiles').detail), 'unreachable lane manifest fails with the reason');
ok(find(buildChecks({ tiles: { lanes: { generation: 'g' } } }, NOW), 'Lane tiles').status === 'warn', 'manifest without fresh-until warns');
const s = summarize(cs);
ok(s.ok + s.warn + s.fail + s.unknown === cs.length, 'summary adds up');
ok(sortChecks(cs)[0].status === 'fail' && sortChecks(cs).at(-1).status === 'ok', 'sorted worst first');
