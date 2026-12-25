// Config v2 (docs/app-controls-contract.md, section 1b): Tower's pre-save checks agree with the database's on the
// shared cases, and the reference evaluator gives the contract's examples and test vectors.
//   node tests/config-v2.test.mjs
import { readFileSync } from 'node:fs';
import { v2Error, buildPairError, rolloutBucket, evaluate, endpointAllowed, NEW_SWITCHES, ENDPOINT_NAMES, ENDPOINT_PATTERN } from '../js/config-v2.js';

let failed = 0, passed = 0;
const ok = (c, m) => { if (c) passed++; else { failed++; console.log('FAIL ' + m); } };

// 1. Shape checks: the same cases supabase/tests/0031_app_config_v2_test.sql runs through the database.
const fx = JSON.parse(readFileSync(new URL('../supabase/tests/fixtures/config_v2_cases.json', import.meta.url)));
for (const c of fx.cases) {
  const err = v2Error(c.key, c.value, fx.features, c.previous ?? null);
  ok((err === null) === c.valid, `${c.key}: ${c.note} (${c.valid ? 'valid' : 'invalid'}; got ${err ?? 'valid'})`);
}
ok(v2Error('rules_v2', { schema: 1, rules: Array.from({ length: 200 }, () => ({ key: 'features.carplay', value: false })) }, fx.features) === null, '200 rules are allowed');
ok(/at most 200/.test(v2Error('rules_v2', { schema: 1, rules: Array.from({ length: 201 }, () => ({ key: 'features.carplay', value: false })) }, fx.features)), '201 rules are refused');
ok(/features control/.test(v2Error('rules_v2', { schema: 1, rules: [{ key: 'features.carplay', value: false }] }, null)), 'without a features row no features.* rule passes');
ok(buildPairError({ ios: 90 }, { ios: 89 })?.startsWith('min_build.ios (90) is above latest_build.ios (89)'), 'min above latest is refused');
ok(buildPairError({ ios: 90, android: 3 }, { ios: 90, android: 4 }) === null, 'min equal to latest is fine');
ok(buildPairError({ ios: 90 }, { ios: null, android: 2 })?.startsWith('min_build.ios (90) needs latest_build.ios'), 'a minimum needs a latest build on that platform');
ok(buildPairError({ ios: null }, { ios: null, android: 2 }) === null && buildPairError({}, {}) === null, 'no minimum: nothing to compare');
ok(buildPairError({ ios: 90 }, { ios: 89 }, 'latest_build')?.endsWith('lower min_build first') && buildPairError({ ios: 90 }, {}, 'latest_build')?.endsWith('clear min_build first')
   && buildPairError({ ios: 90 }, {})?.endsWith('set latest_build first') && buildPairError({ ios: 90 }, { ios: 89 })?.endsWith('raise latest_build first'), 'messages say what to do for the row being saved');
ok(buildPairError({ android: 5 }, { android: 4 })?.includes('android'), 'checked per platform');

// 2. Lists the database and the contract share.
const sql = readFileSync(new URL('../supabase/migrations/0031_app_config_v2.sql', import.meta.url), 'utf8');
const doc = readFileSync(new URL('../docs/app-controls-contract.md', import.meta.url), 'utf8');
ok(sql.includes(`array[${NEW_SWITCHES.map(s => `'${s}'`).join(', ')}]`), 'new-behaviour switches match 0031');
ok(sql.includes(`array[${ENDPOINT_NAMES.map(s => `'${s}'`).join(', ')}]`), 'endpoint names match 0031');
ok(sql.includes(`'${ENDPOINT_PATTERN.source.replaceAll('\\/', '/')}'::text`), 'endpoint pattern matches 0031');
ok(doc.includes('`' + ENDPOINT_PATTERN.source.replaceAll('\\/', '/') + '`'), 'endpoint pattern matches the contract');
for (const s of NEW_SWITCHES) ok(doc.includes('`enable.' + s + '`'), `contract lists enable.${s}`);
for (const s of ENDPOINT_NAMES) ok(doc.includes('`' + s + '`'), `contract lists endpoint ${s}`);

// 3. Rollout buckets: the contract's test vectors.
const VECTORS = [
  ['3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f', 'enable.steer_confirmed_reports', 64],
  ['3F2B8C1E-4D5A-4B6C-9E7F-0A1B2C3D4E5F', 'enable.steer_confirmed_reports', 64],
  ['3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f', 'features.carplay_b17', 80],
  ['00000000-0000-4000-8000-000000000000', 'enable.google_proxy_fallback', 34],
];
for (const [id, key, want] of VECTORS) ok(await rolloutBucket(id, key) === want, `bucket(${id}, ${key}) = ${want}`);
for (const [, key, want] of VECTORS) ok(doc.includes(`| \`${key}\` | ${want} |`) || doc.includes(`${key}\` | ${want}`), `contract shows the vector for ${key}`);

// 4. Evaluation.
const V1 = { features: { carplay_b17: true, transit: true, traffic_reports: true }, platform_overrides: { ios: { features: {} } },
             min_version: { ios: '1.0', message: 'v1 min message' }, latest_version: { ios: '1.0.0', message: 'v1 latest message' } };
const ID = '3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f'; // bucket 64 for steer_confirmed_reports, 80 for carplay_b17
const ios = build => ({ platform: 'ios', build, channel: 'production', rolloutId: ID });
const cfg = (rules, more = {}) => ({ ...V1, rules_v2: { schema: 1, rules }, ...more });

let e = await evaluate({ ...V1 }, ios(88));
ok(e.feature('carplay_b17') && e.feature('anything_unknown'), 'no rules_v2: kill switches on, as today');
ok(!e.enabled('steer_confirmed_reports') && !e.enabled('google_proxy_fallback'), 'no rules_v2: new behaviour off');
ok(!e.gate.force && !e.gate.nudge, 'no build gates');

const KILL_88 = { key: 'features.carplay_b17', platform: 'ios', min_build: 88, max_build: 88, value: false };
ok(!(await evaluate(cfg([KILL_88]), ios(88))).feature('carplay_b17'), 'build 88 kill rule turns CarPlay off on 88');
ok((await evaluate(cfg([KILL_88]), ios(89))).feature('carplay_b17'), '... and not on 89');
ok((await evaluate(cfg([KILL_88]), { ...ios(88), platform: 'android' })).feature('carplay_b17'), '... nor on Android build 88');
ok((await evaluate(cfg([KILL_88]), ios(null))).feature('carplay_b17'), '... nor on an unparseable build');
ok(!(await evaluate(cfg([{ key: 'features.transit', value: false }]), ios(null))).feature('transit'), 'a rule with no build bounds still applies to an unparseable build');

ok(!(await evaluate({ ...cfg([{ key: 'features.carplay_b17', value: true }]), features: { carplay_b17: false } }, ios(88))).feature('carplay_b17'),
   'a rule saying true never overrides the v1 global false');
ok(!(await evaluate({ ...cfg([{ key: 'features.carplay_b17', value: true }]), platform_overrides: { ios: { features: { carplay_b17: false } } } }, ios(88))).feature('carplay_b17'),
   'nor a v1 platform override false');

const FIRST = [{ key: 'features.carplay_b17', platform: 'ios', min_build: 90, value: true }, { key: 'features.carplay_b17', platform: 'ios', value: false }];
ok((await evaluate(cfg(FIRST), ios(90))).feature('carplay_b17') && !(await evaluate(cfg(FIRST), ios(89))).feature('carplay_b17'), 'first matching rule wins (exempt 90+, off below)');

const ON = { key: 'enable.steer_confirmed_reports', value: true };
ok((await evaluate(cfg([ON]), ios(88))).enabled('steer_confirmed_reports'), 'a rule turns new behaviour on');
ok(!(await evaluate(cfg([{ ...ON, channel: 'beta' }]), ios(88))).enabled('steer_confirmed_reports'), 'beta-only rule: production stays off');
ok((await evaluate(cfg([{ ...ON, channel: 'beta' }]), { ...ios(88), channel: 'beta' })).enabled('steer_confirmed_reports'), '... beta gets it');
ok((await evaluate(cfg([{ ...ON, channel: 'production' }]), { ...ios(88), channel: undefined })).enabled('steer_confirmed_reports'), 'a missing channel is production');
ok(!(await evaluate(cfg([{ ...ON, rollout_percent: 64 }]), ios(88))).enabled('steer_confirmed_reports'), 'bucket 64 is outside a 64% rollout');
ok((await evaluate(cfg([{ ...ON, rollout_percent: 65 }]), ios(88))).enabled('steer_confirmed_reports'), '... and inside 65%');
ok(!(await evaluate(cfg([{ ...ON, rollout_percent: 0 }]), ios(88))).enabled('steer_confirmed_reports'), '0% reaches nobody');
ok((await evaluate(cfg([{ ...ON, rollout_percent: 10 }, { key: 'enable.steer_confirmed_reports', value: false }, ON]), ios(88))).enabled('steer_confirmed_reports') === false,
   'outside a rollout the next matching rule decides');
ok(!(await evaluate(cfg([{ ...ON, min_os: '18' }, ON]), ios(88))).enabled('steer_confirmed_reports'),
   'a rule with a field this app does not know: that switch stays off, whatever later rules say');
ok((await evaluate(cfg([{ key: 'features.transit', value: false, min_os: '18' }]), ios(88))).feature('transit'),
   'an unreadable kill rule is skipped (the feature stays on)');
ok(!(await evaluate(cfg([ON], { rules_v2: { schema: 2, rules: [ON] } }), ios(88))).enabled('steer_confirmed_reports'), 'unknown schema: no rules at all');
ok(!(await evaluate(cfg([ON], { rules_v2: [ON] }), ios(88))).enabled('steer_confirmed_reports'), 'rules_v2 as a bare list: no rules at all');
ok((await evaluate(cfg(['junk', 7, null, ON]), ios(88))).enabled('steer_confirmed_reports'), 'junk entries are skipped');
ok((await evaluate([{ key: 'rules_v2', value: { schema: 1, rules: [ON] } }], ios(88))).enabled('steer_confirmed_reports'), 'accepts the REST array form');

const G = 'https://fbumdslhguoytlhlrkyr.supabase.co/functions/v1/google-v2', BUILT_IN = 'https://fbumdslhguoytlhlrkyr.supabase.co/functions/v1/google';
ok((await evaluate(cfg([], { endpoints: { google_proxy: G } }), ios(88))).endpoint('google_proxy', BUILT_IN) === G, 'an allowed endpoint override is used');
for (const bad of ['https://evil.example/x', 'http://fbumdslhguoytlhlrkyr.supabase.co/x', G + '?key=1', null, 5])
  ok((await evaluate(cfg([], { endpoints: { google_proxy: bad } }), ios(88))).endpoint('google_proxy', BUILT_IN) === BUILT_IN, `a disallowed endpoint is ignored: ${bad}`);
ok((await evaluate(cfg([], { endpoints: 'junk' }), ios(88))).endpoint('mta_proxy', 'X') === 'X', 'endpoints not an object: built-ins');
ok(endpointAllowed('https://fbumdslhguoytlhlrkyr.supabase.co') && !endpointAllowed('https://fbumdslhguoytlhlrkyr.supabase.co/x\n'), 'pattern anchors at both ends');

const gates = (min, latest) => cfg([], { min_build: min, latest_build: latest });
e = await evaluate(gates({ ios: 88, message: 'Update now' }, { ios: 92 }), ios(87));
ok(e.gate.force && !e.gate.nudge && e.gate.message === 'Update now', 'below min_build: forced update with its message');
e = await evaluate(gates({ ios: 88 }, { ios: 92, message: '' }), ios(90));
ok(!e.gate.force && e.gate.nudge && e.gate.message === 'v1 latest message', 'below latest_build: nudge; empty message falls back to latest_version.message');
e = await evaluate(gates({ ios: 88 }, { ios: 92 }), ios(92));
ok(!e.gate.force && !e.gate.nudge, 'at latest_build: nothing');
ok(!(await evaluate(gates({ ios: 88 }, { ios: 92 }), ios(null))).gate.force, 'an unparseable app build is never gated');
ok(!(await evaluate(gates({ ios: '88' }, { ios: 92 }), ios(10))).gate.force, 'a build number written as text never blocks');
e = await evaluate(gates({ ios: 95 }, { ios: 92 }), ios(90));
ok(!e.gate.force && e.gate.nudge, 'min above latest: the minimum is ignored, the nudge stays');
ok(!(await evaluate(gates({ android: 5 }, { android: 6 }), ios(1))).gate.force, 'gates are per platform');
ok(!(await evaluate(gates({ ios: 88 }, {}), ios(10))).gate.force, 'a minimum without a latest build never blocks');
ok(!(await evaluate(gates({ ios: 88 }, {}), { platform: 'web', build: 1, rolloutId: ID })).gate.force, 'web has no build gates');

console.log(`config-v2: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
