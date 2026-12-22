// Pure helpers in js/util.js: switch eligibility and announcement reach. Run with npm test.
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
import { switchEligible as e, announcementReach as r, parseInstant as p } from '../js/util.js';
import { installCohort as ic } from '../js/util.js';
import { readersOf } from '../js/util.js';
import { readFileSync } from 'node:fs';
const placeLabels = { web: '1.0.3' }, carplay = { ios: 7, iosTo: 14 };
ok(!e({ platform: 'android', version: '1.0.8', build: '1' }, placeLabels), 'android row never eligible for a web switch');
ok(e({ platform: 'web', version: '1.0.8' }, placeLabels), 'web 1.0.8 eligible for web 1.0.3+');
ok(!e({ platform: 'web', version: '1..8' }, placeLabels), 'malformed web version not eligible');
ok(e({ platform: 'ios', build: '14' }, carplay) && !e({ platform: 'ios', build: '15' }, carplay), 'iOS range bounds');
ok(!e({ platform: 'ios', build: '7e0' }, carplay), 'non-digit build not eligible');
const ann = { enabled: true, title: 'Hi' };
ok(JSON.stringify(r({ announcement: ann }, [{ platform: 'ios', version: '1.0.0', build: '4', n: 9 }]).filter(x => x.platform === 'ios')) === '[]', 'iOS build 4 only: no iOS reach');
ok(r({ announcement: ann }, null) === null, 'unknown builds: null');
ok(Number.isNaN(p('2026-02-30T00:00:00Z')) && !Number.isNaN(p('2026-11-22T13:00:00Z')), 'strict instants');
ok(!e({ platform: 'ios', build: '20' }, null), 'no thresholds: not eligible');
ok(e({ platform: 'ios', build: '99' }, { ios: 19 }), 'iOS rule without iosTo is open-ended');
ok(!e({ platform: 'web', version: '1.0.8' }, { ios: 19 }), 'web row with no web threshold: not eligible');
ok(ic('android', { build: '2' }, {}).kind === null, 'Android build 2 without keys reads nothing');
ok(ic('android', { build: '2', reports_keys: true }, {}).kind === 'override', 'Android install that reports keys reads Tower');
ok(ic('android', { build: '3' }, {}).kind === 'override', 'Android build 3 reads Tower');
ok(e({ platform: 'android', build: '3' }, { android: 3 }) && !e({ platform: 'android', build: '2' }, { android: 3 }), 'Android switch eligibility');
const ra = r({ announcement: { enabled: true, title: 'Hi' }, platform_overrides: { android: { maintenance: { enabled: true } } } }, [{ platform: 'android', version: '1.0.0', build: '3', n: 2 }]);
ok(ra.some(x => x.platform === 'android' && x.state === 'hidden' && x.n === 2), 'Android maintenance hides the announcement for Android installs');
ok(!r({ announcement: { enabled: true, title: 'Hi' } }, []).some(x => x.platform === 'android'), 'no Android rows: no Android claim');
const mixed = { platform: 'android', version: '1.0.0', build: '2', n: 40, reports_keys: true, no_keys: 39 };
const ann2 = { announcement: { enabled: true, title: 'Hi' } };
ok(r(ann2, [mixed]).find(x => x.platform === 'android')?.n === 1, 'mixed Android build-2 row: reach 1 of 40');
ok(!r(ann2, [{ ...mixed, no_keys: null }]).some(x => x.platform === 'android'), 'mixed row without no_keys: no Android claim (unknown)');
ok(readersOf('android', { build: '3', n: 5 }) === 5 && readersOf('ios', { n: 4 }) === 4, 'readersOf full rows');
ok(readersOf('android', { build: '2', n: 5 }) === 0, 'Android build 2 without keys: 0 readers');

// table(): columns are classed by content; wide tables become labelled records on a phone and keep their roles.
{
  const { table, barChart, html, cap } = await import('../js/util.js');
  const t = String(table(['User', 'Build', 'Reports', 'Seen', 'Location', ''], [['a', '84', '1,204', '3d ago', '25.70000, -80.20000', ''], ['b', 'dev', html`7 <span class="muted">(2 beta)</span>`, 'never', '—', html`<b>x</b>`]]));
  ok(/<table class="stacks m2 r3 m4 m5 w5" role="table">/.test(t), 'columns: build and times mono, numbers right, coordinates mono and wide');
  ok(t.includes('<td role="cell" data-label="Reports">1,204</td>') && !t.includes('data-label="User"') && !t.includes('data-label=""'), 'labels on all but the first and unnamed columns');
  const s = String(table(['Day', 'Count'], [['2026-01-01', 3]]));
  ok(s.includes('<td>2026-01-01</td>') && !s.includes('role=') && !s.includes('stacks'), 'a narrow table stays a plain table');
  ok(String(table(['A"><i>', 'B', 'C', 'D'], [[1, 2, 3, 4], [1, 2, 3, 4]])).includes('&lt;i&gt;') && !String(table(['x', 'B"><i>', 'C', 'D'], [[1, 2, 3, 4]])).includes('<i>'), 'headers and labels are escaped');
  const g = String(table(['Account', 'Last sign-in', ''], [['a@b.c', '2d ago', html`<button>Grant</button>`]], { stack: true }));
  ok(g.includes('stacks') && g.includes('data-label="Last sign-in"'), 'opts.stack makes a narrow table a phone record, so its action stays on screen');
  ok(/class="m1 m2 r3"/.test(String(table(['Day', 'Hour', 'n'], [['2026-01-01', '6 PM–7 PM', 3]]))) && /m2/.test(String(table(['a', 'Limits'], [['x', '15–70 avg 37']]))), 'dates, hours and ranges are mono');
  const c = String(barChart('Sign-ups', [{ day: '2026-01-01', n: 0 }, { day: '2026-01-02', n: 4 }]));
  ok((c.match(/class="bar"/g) || []).length === 2 && c.includes('height="0.0"') && c.includes('height="100.0"') && c.includes('Show as table') && c.includes('aria-label="Sign-ups, 4 total"'), 'bar chart: a bar per day, peak full height, table view and name');
  const tiny = String(barChart('Reports', [{ day: '2026-01-01', n: 1 }, { day: '2026-01-02', n: 1000 }]));
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  ok(tiny.includes('height="2.0"') && !/\.chart rect\{[^}]*stroke/.test(css), 'bar chart: a small count next to a big one keeps a visible bar');
  ok(/@media \(forced-colors:active\)\{[^}]*\[data-enabled\][^}]*appearance:auto/.test(css), 'switches fall back to native checkboxes in forced colors');
  ok(css.includes('.form-grid:has([type=datetime-local])'), 'date and time fields get a wider column, so the time is not cut off');
  const phone = css.slice(css.indexOf('@media (width <= 640px)'));
  ok(/\.kv:has\(form\)\{grid-template-columns:minmax\(0,1fr\)/.test(phone) && /\.badge,\.chip\{white-space:normal;max-width:100%/.test(phone), 'phone: settings stack under their label, long badges and tags wrap');
  ok(cap('map_data') === 'Map data' && cap(null) === '', 'cap');
}
