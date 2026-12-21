// Minimal api stub for the Controls page test.
export const ctl = { readers: [], saved: [] };
const at = { updated_at: '2026-11-20T00:00:00Z', updated_by: null };
const rows = [{ key: 'features', value: { flat_turns: true, map_trees: true }, ...at },
  // Config v2 rows (migration 0031), for the pre-save checks.
  { key: 'rules_v2', value: { schema: 1, rules: [] }, ...at },
  { key: 'min_build', value: { ios: null, android: null, message: '' }, ...at },
  { key: 'latest_build', value: { ios: 90, android: null, message: '' }, ...at },
  { key: 'released_versions', value: { ios: { version: '1.0.0', build: '90' }, android: { version: '1.0.0', build: '6' } }, ...at }];
export const client = () => ({ supabaseUrl: 'https://x.supabase.co' });
export async function config() { return rows; }
export async function liveBuilds() { return [{ platform: 'web', version: '1.0.8', build: '57', n: 3, beta: 0, no_keys: 0, reports_keys: true, car_keys: [] }]; }
export async function labels() { return () => null; }
// Each call returns a promise the test resolves by hand, in any order.
export function configReaders() { return new Promise(r => ctl.readers.push(r)); }
export async function saveConfig(key, value) { ctl.saved.push([key, value]); return {}; }
