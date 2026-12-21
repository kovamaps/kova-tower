// Config v2 (docs/app-controls-contract.md, section 1b, migration 0031).
// 1. v2Error / buildPairError: Tower's pre-save checks, identical to the database's
//    (kova_private.app_config_v2_error / app_config_build_pair_error). The same cases run through both
//    (supabase/tests/fixtures/config_v2_cases.json).
// 2. evaluate: a reference evaluator for app readers (iOS I1, Android A1, web), run by tests/config-v2.test.mjs
//    against the contract's examples and test vectors. Pure; no network, no storage.
'use strict';

export const V2_KEYS = ['rules_v2', 'endpoints', 'min_build', 'latest_build'];
// Keep these three identical to the contract and to 0031's kova_private.config_v2_* functions.
export const NEW_SWITCHES = ['steer_confirmed_reports', 'google_proxy_fallback'];
export const ENDPOINT_NAMES = ['google_proxy', 'mta_proxy'];
export const ENDPOINT_PATTERN = /^https:\/\/(fbumdslhguoytlhlrkyr\.supabase\.co)(\/[A-Za-z0-9._~/-]*)?$/;
export const PLATFORMS = ['ios', 'android', 'web'];
export const CHANNELS = ['production', 'beta', 'test', 'dev'];
const RULE_FIELDS = ['key', 'platform', 'channel', 'min_build', 'max_build', 'rollout_percent', 'value', 'note'];
const INT_MAX = 2147483647;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const given = v => v !== undefined && v !== null;
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const extra = (o, allowed) => Object.keys(o).filter(k => !allowed.includes(k)).sort();
// String length in characters (code points), as Postgres char_length counts them.
const chars = s => [...s].length;
// JSON as Postgres prints jsonb (a space after each ':' and ','), for the 64 KB limit measured the same way.
const jsonbText = v => (Array.isArray(v) ? `[${v.map(jsonbText).join(', ')}]`
  : isObj(v) ? `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${jsonbText(x)}`).join(', ')}}` : JSON.stringify(v));
// Equality as jsonb compares (object key order does not matter).
const same = (a, b) => (Array.isArray(a) ? Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]))
  : isObj(a) ? isObj(b) && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b, k) && same(a[k], b[k])) : a === b);

// The checks one rule must pass, without the features-row membership (the server adds that; an app ignores a
// "features.<name>" it does not honour). Null when usable, else the reason.
export function ruleError(r) {
  if (!isObj(r)) return 'must be an object';
  const x = extra(r, RULE_FIELDS);
  if (x.length) return `has unknown fields: ${x.join(', ')}`;
  if (typeof r.key !== 'string' || !/^(features|enable)\.[a-z][a-z0-9_]{0,59}$/.test(r.key)) return 'key must be "features.<switch>" or "enable.<switch>"';
  if (typeof r.value !== 'boolean') return 'value must be true or false';
  if (given(r.platform) && !['*', ...PLATFORMS].includes(r.platform)) return 'platform must be ios, android, web or *';
  if (given(r.channel) && !['*', ...CHANNELS].includes(r.channel)) return 'channel must be production, beta, test, dev or *';
  if (given(r.min_build) && !intIn(r.min_build, 0, INT_MAX)) return `min_build must be a whole number from 0 to ${INT_MAX}`;
  if (given(r.max_build) && !intIn(r.max_build, 0, INT_MAX)) return `max_build must be a whole number from 0 to ${INT_MAX}`;
  if (given(r.min_build) && given(r.max_build) && r.min_build > r.max_build) return `min_build (${r.min_build}) is above max_build (${r.max_build})`;
  if ((given(r.min_build) || given(r.max_build)) && !PLATFORMS.includes(r.platform)) return 'build bounds need a platform (ios, android or web): build numbers differ per platform';
  if (given(r.rollout_percent) && !intIn(r.rollout_percent, 0, 100)) return 'rollout_percent must be a whole number from 0 to 100';
  if (given(r.note) && (typeof r.note !== 'string' || chars(r.note) > 200)) return 'note must be text of at most 200 characters';
  return null;
}

// Null when (key, value) is a valid v2 row, else the reason. features: the current features row's value;
// previous: the value being replaced (its rules are not re-checked against features).
export function v2Error(key, value, features, previous = null) {
  if (key === 'rules_v2') {
    if (!isObj(value)) return 'rules_v2 must be an object: {"schema": 1, "rules": [...]}';
    const x = extra(value, ['schema', 'rules']);
    if (x.length) return `rules_v2 has unknown fields: ${x.join(', ')}`;
    if (value.schema !== 1) return 'rules_v2.schema must be 1';
    if (!Array.isArray(value.rules)) return 'rules_v2.rules must be a list';
    if (value.rules.length > 200) return 'rules_v2 holds at most 200 rules';
    if (new TextEncoder().encode(jsonbText(value)).length > 65536) return 'rules_v2 must be at most 64 KB';
    for (const [i, r] of value.rules.entries()) {
      const e = ruleError(r);
      if (e) return `Rule ${i + 1}: ${e}`;
      const [ns, name] = r.key.split('.');
      const kept = isObj(previous) && Array.isArray(previous.rules) && previous.rules.some(o => same(o, r));
      if (ns === 'features' && !kept && !(isObj(features) && Object.hasOwn(features, name))) return `Rule ${i + 1}: ${r.key} is not a switch in the features control`;
      if (ns === 'enable' && !NEW_SWITCHES.includes(name)) return `Rule ${i + 1}: ${r.key} is not a known new-behaviour switch (known: ${NEW_SWITCHES.join(', ')})`;
    }
    return null;
  }
  if (key === 'endpoints') {
    if (!isObj(value)) return 'endpoints must be an object: {"<name>": "https://..."}';
    for (const [name, url] of Object.entries(value)) {
      if (!ENDPOINT_NAMES.includes(name)) return `endpoints: ${name} is not a known endpoint (known: ${ENDPOINT_NAMES.join(', ')})`;
      if (url !== null && !endpointAllowed(url)) return `endpoints.${name} must be null or an https URL on the allowed hosts (no port, user, query or fragment)`;
    }
    return null;
  }
  if (key === 'min_build' || key === 'latest_build') {
    if (!isObj(value)) return `${key} must be an object: {"ios": <build>, "android": <build>, "message": "..."}`;
    const x = extra(value, ['ios', 'android', 'message']);
    if (x.length) return `${key} has unknown fields: ${x.join(', ')}`;
    for (const p of ['ios', 'android']) if (given(value[p]) && !intIn(value[p], 1, INT_MAX)) return `${key}.${p} must be null or a whole build number from 1 to ${INT_MAX}`;
    if (given(value.message) && (typeof value.message !== 'string' || chars(value.message) > 500)) return `${key}.message must be text of at most 500 characters`;
  }
  return null;
}

// saving: the row being written ('min_build' or 'latest_build'), for a message that says what to do.
export function buildPairError(min, latest, saving = 'min_build') {
  const L = saving === 'latest_build';
  for (const p of ['ios', 'android']) {
    const lo = min?.[p], hi = latest?.[p], hasLo = intIn(lo, 1, INT_MAX), hasHi = intIn(hi, 1, INT_MAX);
    if (hasLo && !hasHi) return `min_build.${p} (${lo}) needs latest_build.${p}: ${L ? 'clear min_build first' : 'set latest_build first'}`;
    if (hasLo && hasHi && lo > hi) return `min_build.${p} (${lo}) is above latest_build.${p} (${hi}): ${L ? 'lower min_build first' : 'raise latest_build first'}`;
  }
  return null;
}

// An endpoint URL an app may use: exactly the pattern (checked on the raw string, so URL parsers cannot differ).
export const endpointAllowed = url => typeof url === 'string' && chars(url) <= 512 && ENDPOINT_PATTERN.test(url);

// ---- Reference evaluator ----------------------------------------------------------------------------------
// Stable rollout bucket 0-99: SHA-256 of "<rollout id, lowercase>:<rule key>" (UTF-8), first four bytes as an
// unsigned big-endian integer, modulo 100.
export async function rolloutBucket(rolloutId, key) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${String(rolloutId).toLowerCase()}:${key}`)));
  return (((d[0] << 24) >>> 0) + (d[1] << 16) + (d[2] << 8) + d[3]) % 100;
}

const anyOr = (want, have) => !given(want) || want === '*' || want === have;

// rows: the app_config array ({key, value}) or an object keyed by key. app: { platform: 'ios'|'android'|'web',
// build: the app's build as an integer, or null when it is not one, channel: as sent to report_client
// ('production' when missing), rolloutId: the local random id }.
// Returns { feature(name), enabled(name), endpoint(name, builtIn), gate: { force, nudge, message } }.
export async function evaluate(rows, app) {
  const cfg = Array.isArray(rows) ? Object.fromEntries(rows.map(r => [r.key, r.value])) : (rows || {});
  const platform = app.platform, channel = app.channel || 'production';
  const build = Number.isInteger(app.build) && app.build >= 0 ? app.build : null;
  const decided = new Map(), poisoned = new Set(), buckets = new Map();
  const v2 = cfg.rules_v2;
  if (isObj(v2) && v2.schema === 1 && Array.isArray(v2.rules)) {
    for (const r of v2.rules) {
      const err = ruleError(r);
      if (err) {
        // A new-behaviour switch named by a rule this app cannot fully read stays off: the rule might have been
        // the one that kept it off here.
        if (isObj(r) && typeof r.key === 'string' && r.key.startsWith('enable.')) poisoned.add(r.key);
        continue;
      }
      if (decided.has(r.key)) continue; // first matching rule wins
      if (!anyOr(r.platform, platform) || !anyOr(r.channel, channel)) continue;
      if (given(r.min_build) && (build === null || build < r.min_build)) continue;
      if (given(r.max_build) && (build === null || build > r.max_build)) continue;
      const pct = given(r.rollout_percent) ? r.rollout_percent : 100;
      if (pct < 100) {
        if (!buckets.has(r.key)) buckets.set(r.key, await rolloutBucket(app.rolloutId, r.key));
        if (buckets.get(r.key) >= pct) continue;
      }
      decided.set(r.key, r.value);
    }
  }
  const v1 = isObj(cfg.features) ? cfg.features : {};
  const po = isObj(cfg.platform_overrides) && isObj(cfg.platform_overrides[platform]) && isObj(cfg.platform_overrides[platform].features) ? cfg.platform_overrides[platform].features : {};
  const ep = isObj(cfg.endpoints) ? cfg.endpoints : {};
  const intOr = v => (intIn(v, 1, INT_MAX) ? v : null);
  const minB = isObj(cfg.min_build) ? cfg.min_build : {}, latB = isObj(cfg.latest_build) ? cfg.latest_build : {};
  let lo = null, hi = null;
  if (platform === 'ios' || platform === 'android') { lo = intOr(minB[platform]); hi = intOr(latB[platform]); }
  if (lo !== null && (hi === null || lo > hi)) lo = null; // a minimum without a latest build at least as high never blocks
  const force = build !== null && lo !== null && build < lo;
  const nudge = !force && build !== null && hi !== null && build < hi;
  const text = v => (typeof v === 'string' && v.trim() ? v : null);
  return {
    // Kill switch for an existing feature: on unless v1 global, v1 platform override or the first matching rule says false.
    feature: name => v1[name] !== false && po[name] !== false && decided.get(`features.${name}`) !== false,
    // New behaviour: off unless the first matching rule says true (and no unreadable rule names it).
    enabled: name => !poisoned.has(`enable.${name}`) && decided.get(`enable.${name}`) === true,
    endpoint: (name, builtIn) => (Object.hasOwn(ep, name) && endpointAllowed(ep[name]) ? ep[name] : builtIn),
    gate: {
      force, nudge,
      message: force ? text(minB.message) ?? text(cfg.min_version?.message) : nudge ? text(latB.message) ?? text(cfg.latest_version?.message) : null,
    },
  };
}
