# Kova app controls: data contract

How the iOS, Android and web apps read the switches and messages that Kova Tower controls, and how they report their version back. All three apps must behave the same way.

## Connection

- Base URL: `https://fbumdslhguoytlhlrkyr.supabase.co/rest/v1`
- Every request sends the public anon key as `apikey: <key>` and `Authorization: Bearer <token>`. Use the signed-in user's access token when there is one, otherwise the anon key.
- The anon key is public (it is in `config.js` of this repo). Never ship a service-role key.

## When to fetch

- At launch, and each time the app returns to the foreground (web: tab becomes visible), at most once every 30 seconds.
- Fetch config and messages independently; one failing must not block the other.
- Cache the last successfully parsed config on the device and use it at the next launch before the network answers.

## 1. Config: `GET /app_config?select=key,value`

Returns an array of `{ "key": string, "value": object }`. Decode each key on its own. Ignore unknown keys.

| key | value |
|---|---|
| `maintenance` | `{ "enabled": bool, "message": string }` |
| `min_version` | `{ "ios": "1.0", "android": "1.0", "web": "0.1", "message": string }` |
| `latest_version` | `{ "ios": "1.0.0", "android": "1.0.0", "web": "0.1.0", "message": string, "store_urls": { "ios": url, "android": url, "web": url } }` |
| `released_versions` | `{ "ios": { "version": "1.0.0", "build": "4" }, "android": { "version": "1.0.0", "build": "1" }, "web": { "version": "1.0.0", "build": null }, "site": {…} }`. Informational record of what shipped; apps may ignore it. |
| `features` | `{ "indoor_maps": bool, "traffic_reports": bool, "feedback": bool, "incident_feeds": bool, "sync": bool, "speed_limits": bool, "traffic_coloring": bool, "transit": bool, "voice_guidance": bool, "carplay": bool, "carplay_safe": bool, "carplay_b17": bool, "android_auto": bool, "place_labels": bool, "flat_turns": bool, "rural_detail": bool, "map_trees": bool, "route_road_matching": bool, "toll_traffic_cameras": bool }` |
| `google` | `{ "enabled": bool, "daily_budget": int, "daily_photo_budget": int }`: Google Maps Platform spend guard, per device per day (iOS, `GoogleCallGate`). `enabled: false` means no Google calls. Missing or invalid budgets fall back to the app defaults. |
| `platform_overrides` | `{ "ios" \| "android" \| "web": { "features": { <feature key>: false, … }, "maintenance": { "enabled": bool, "message": string }, "announcement": { same shape as announcement } } }` (added in migration 0012; optional to adopt) |
| `announcement` | `{ "enabled": bool, "title": string, "body": string, "level": "info" \| "warning" \| "critical", "url": url \| null, "starts_at": ISO-8601 \| null, "ends_at": ISO-8601 \| null }` |
| `rules_v2` | `{ "schema": 1, "rules": [ … ] }`: targeted kill switches and new-behaviour switches (migration 0031; see 1b) |
| `endpoints` | `{ "<endpoint name>": "https://…" \| null }`: endpoint overrides, allowlisted hosts only (migration 0031; see 1b) |
| `min_build` | `{ "ios": int \| null, "android": int \| null, "message": string }`: forced update by build number (migration 0031; see 1b) |
| `latest_build` | `{ "ios": int \| null, "android": int \| null, "message": string }`: update nudge by build number (migration 0031; see 1b) |

### Version rules

- Compare the app's marketing version (iOS `CFBundleShortVersionString`, Android `versionName`, web the deployed package version) as dotted integers: `1.10 > 1.9`, `1.2 == 1.2.0`, missing parts count as 0.
- **Minimum:** if the running version is below `min_version[platform]`, show a full-screen, non-dismissible "Update required" screen with `message` and a button to `latest_version.store_urls[platform]` (web: reload the page). Nothing else in the app is usable.
- **Latest:** if the running version is below `latest_version[platform]` but not below the minimum, show a dismissible "Update available" nudge with `message` and the store link. Remember the dismissal per latest version, so it shows again only when `latest_version` changes.
- An empty, missing or unparseable version (anything other than digits and dots) **never** blocks or nudges.

### Maintenance

- When `maintenance.enabled` is true, show a full-screen screen with `maintenance.message` and a "Try again" button that refetches config.
- While in maintenance, every network feature below is treated as off.
- The update-required screen wins over maintenance when both apply.

### Feature switches

| key | when false |
|---|---|
| `indoor_maps` | Do not fetch new indoor plans. Plans already on screen may stay. |
| `traffic_reports` | Do not post or fetch community reports. A report the user files may stay local. |
| `feedback` | Refuse new feedback with "Feedback is paused right now" and do not flush the offline queue. |
| `incident_feeds` | Do not fetch state DOT work-zone feeds; clear any shown. |
| `sync` | Do not pull or push favorites and recents. |
| `speed_limits` | Hide the speed-limit sign and do not fetch `speed_limit_segments` or OpenStreetMap limits. |
| `traffic_coloring` | Draw routes and roads without live traffic colours. |
| `transit` | Do not fetch `transit_stops` / `transit_lines`; hide the transit layer and transit stops. |
| `voice_guidance` | No spoken directions; on-screen guidance continues. |
| `carplay` | iOS builds 7–14: the CarPlay scene shows "Kova is unavailable in the car right now" instead of the map. Checked when the car connects. |
| `carplay_safe` | Same, for iOS builds 15–16. |
| `carplay_b17` | Same, for iOS build 17 and later. A new key per fixed build lets Tower keep crashing builds off the car. |
| `map_trees` | 3D trees planted from satellite tree cover (`tree_cover_tiles`). iOS build 19+, web 1.0.7+. Off: no trees drawn, no tiles fetched. |
| `route_road_matching` | Driving routes matched to Mapbox roads (Map Matching). iOS build 53+. Off: Apple's route line is drawn as is. |
| `toll_traffic_cameras` | The toll-point layer and NYC DOT traffic cameras on the driving map. Default on; only an explicit false turns it off. Not paused by maintenance (it calls OpenStreetMap and NYC DOT, not Kova servers). Android reads it (branch `android/cameras-tolls`, next release) and lists `features.toll_traffic_cameras` in `config_keys`; iOS reads the same key from build 83 (`integration/build-83`). Added by Tower migration 0025. |
| `android_auto` | Android's counterpart of iOS `carplay_b17` (Android build 3+). Default on. When false, a new Android Auto session shows "Kova is unavailable in the car right now"; a car trip already running is never interrupted. Not paused by maintenance. Tower's toggle: App controls → Feature switches → Android Auto, and per platform under Platform overrides → Android. |
| `place_labels` | Web 1.0.3+: do not name shops, restaurants and attractions on the map (venues and streets). |
| `flat_turns` | Once an app reads it (none does yet): keep the driving map's tilt through turns instead of dropping to 2D. |
| `rural_detail` | Web: draw minor roads, small towns and unpaved surfaces with the standard style. |

Switches after the first five were added by Tower migrations 0012, 0017, 0019, 0021 and 0025. Every switch is added as on in the live config, so an app that starts honouring them changes nothing until someone switches one off. A missing key means **enabled**. Check the switch where the feature starts its network work, not only in the UI.

### Platform overrides (`platform_overrides`)

Optional, for apps that adopt it; apps that ignore the key keep working with the global values. Read only your own platform's entry:

- **Features:** a feature runs only if `features[key]` is not `false` **and** `platform_overrides[platform].features[key]` is not `false`. Only `false` is stored there; a missing key means "follow the global switch".
- **Maintenance:** in maintenance if `maintenance.enabled` **or** `platform_overrides[platform].maintenance.enabled` is true. Show the platform message when that one is on, else the global one.
- **Announcement:** if the platform announcement is live (same rules as below), show it **instead of** the global one on that platform; otherwise show the global one.
- Same fail-safe rules: a missing or malformed entry is ignored.

### Announcement

- Show a banner while `enabled` is true, `title` or `body` is non-empty, and `starts_at <= now < ends_at` (a null bound is open).
- Use `level` for color and icon. Show `url` as a "Learn more" link; accept only `http` and `https`.
- The banner is dismissible. Key the dismissal on title, body and `starts_at`, so editing the text shows it again.
- Hide it behind the update-required and maintenance screens.

## 1b. Config v2 (migration 0031, not applied yet)

Four more `app_config` rows let Tower target one platform, a build range, a channel or a share of installs, steer apps to another endpoint, and gate by build number, without new per-build keys (such as `carplay`, `carplay_safe`, `carplay_b17`) and without new server endpoints. Builds that do not read them change nothing: every v1 row above stays exactly as it is, and unknown keys have always been ignored.

| key | value | seeded (inert) |
|---|---|---|
| `rules_v2` | `{ "schema": 1, "rules": [ <rule>, … ] }` | `{ "schema": 1, "rules": [] }` |
| `endpoints` | `{ "<endpoint name>": "https://…" \| null, … }` | `{}` |
| `min_build` | `{ "ios": int \| null, "android": int \| null, "message": string }` | both `null` |
| `latest_build` | `{ "ios": int \| null, "android": int \| null, "message": string }` | both `null` |

Fetching, caching and fail-safe are unchanged: the same `GET /app_config?select=key,value` at launch and on return to the foreground (at most every 30 s), the last good copy cached and used before the network answers, and normal behaviour on any failure. Decode each v2 key on its own: one malformed row never affects another, or any v1 row. Secrets stay server-side behind the `google` Edge Function; config never carries keys (rule values are booleans, endpoint URLs cannot have a query string).

**What an app needs to evaluate v2:**

- `platform`: `ios`, `android` or `web`.
- `build`: the build number as a whole number: iOS `CFBundleVersion`, Android `versionCode`, web the deploy workflow's run number. Anything that is not only digits (a local `dev` build, an empty value) is **unknown**: build-targeted rules never match it and build gates never apply to it.
- `channel`: the value it sends as `channel` to `report_client` (`production`, `beta`, `test`, `dev`); missing means `production`.
- `rollout id`: a random UUID made on first use, kept on the device and **never sent anywhere** (it is not the install id, so it exists even when "Share install count" is off). Web: `localStorage`, or a fresh one per page load where storage is unavailable.

### Two kinds of switch

| kind | rule key | default (no rule, no row, any failure) | how it combines |
|---|---|---|---|
| **Kill switch** for an existing feature | `features.<name>`, where `<name>` is a key of the v1 `features` row | **on** (as today: a missing key means on) | Runs only if v1 `features[name]` is not `false` **and** `platform_overrides[platform].features[name]` is not `false` **and** the first matching rule for `features.<name>` does not say `false`. A rule can only switch a feature off for the installs it matches (or, saying `true`, exempt them from later rules); it can never turn on what a v1 switch turned off. |
| **New behaviour** | `enable.<name>`, from the list below | **off** | On only if the first matching rule for `enable.<name>` says `true`. Not mentioned in the v1 `features` row, so builds that predate it never see it. |

Kill switches: every v1 feature key (`indoor_maps`, `traffic_reports`, `feedback`, `incident_feeds`, `sync`, `speed_limits`, `traffic_coloring`, `transit`, `voice_guidance`, `carplay`, `carplay_safe`, `carplay_b17`, `android_auto`, `place_labels`, `flat_turns`, `rural_detail`, `map_trees`, `route_road_matching`, `toll_traffic_cameras`) and any key added to `features` later. A v2 build keeps reading the v1 key it already reads (iOS b17+ reads `carplay_b17`); Tower targets single builds with a rule on that same key, so no new per-build keys are needed.

New-behaviour switches (Tower refuses any other `enable.` name; adding one is a Tower migration plus a line here):

| rule key | when on | when off |
|---|---|---|
| `enable.steer_confirmed_reports` | Routing may steer around a traffic report only when its `reporter_count` (Tower migration 0030) is 2 or more. A report without the column, or with `null`, is shown and never steered on. | Today's behaviour. |
| `enable.google_proxy_fallback` | When the `google_proxy` endpoint answers 404, 5xx or times out, the app retries once on its built-in endpoint (if `endpoints` moved it) and then degrades quietly to its no-Google behaviour (for example, results without Google data) instead of showing an error. | Today's behaviour. |

**Never key behaviour on server schema.** Whether a column, table or function exists (for example `traffic_reports.reporter_count`) must never turn behaviour on: applying a migration must not change what an app does. Only a switch turns new behaviour on; a missing column or function may only keep it off (fail safe).

### `rules_v2`

```json
{ "schema": 1,
  "rules": [
    { "key": "features.carplay_b17", "platform": "ios", "min_build": 88, "max_build": 88, "value": false, "note": "b88 crashes in the car" },
    { "key": "enable.steer_confirmed_reports", "platform": "ios", "min_build": 90, "channel": "beta", "value": true },
    { "key": "enable.steer_confirmed_reports", "platform": "ios", "min_build": 90, "rollout_percent": 10, "value": true } ] }
```

| field | type | absent or `null` | meaning |
|---|---|---|---|
| `key` | string, `features.<name>` or `enable.<name>` (`[a-z][a-z0-9_]{0,59}` after the dot) | required | The switch this rule decides. |
| `value` | boolean | required | What the switch is for matching installs. |
| `platform` | `"ios"` \| `"android"` \| `"web"` \| `"*"` | any platform (same as `"*"`) | Exact, lowercase. |
| `channel` | `"production"` \| `"beta"` \| `"test"` \| `"dev"` \| `"*"` | any channel (same as `"*"`) | Compared with the app's channel (missing means `production`). |
| `min_build` | whole number 0–2147483647 | no lower bound | Matches builds `>= min_build`. Needs a specific `platform` (build numbers differ per platform). |
| `max_build` | whole number 0–2147483647, `>= min_build` | no upper bound | Matches builds `<= max_build`. Needs a specific `platform`. |
| `rollout_percent` | whole number 0–100 | 100 | Matches only installs whose bucket for this key is below it. 0 matches nobody (a rule kept but parked). |
| `note` | string, at most 200 characters | none | For people in Tower. Apps ignore it. **Public**: like every value, it is served to every signed-out app, so never put names, ticket links or anything internal in it. |

Whole numbers are written without a decimal point or sign (`88`, not `88.0` or `"88"`).

**Evaluation (every app, identically):**

1. If `rules_v2` is missing, not an object, `schema` is not exactly `1`, or `rules` is not a list: there are **no rules** (kill switches follow v1 only, every new behaviour is off).
2. Go through `rules` **in order**. A rule is **unusable** if it is not an object, has a field not in the table above, or any field breaks its row (wrong type, unknown enum, out of range, `min_build > max_build`, build bounds without a specific platform). Skip unusable rules. If an unusable rule's `key` is a string starting with `enable.`, that new-behaviour switch is **off for this app, whatever other rules say** (a rule this build cannot read might have been the one keeping it off here). An unusable `features.` rule is just skipped (the feature stays on, as with every other failure).
3. A usable rule **matches** when platform, channel and build bounds all fit (an unknown build matches only rules without `min_build` and `max_build`) and, if `rollout_percent < 100`, `bucket(rollout id, key) < rollout_percent`.
4. **First match wins**, per key: the first matching rule for a key decides it; later rules for that key are ignored. Put specific rules first and broad ones after.
5. A rule for a switch this build does not implement is ignored (but still counts for step 2's `enable.` rule).

Server-side, Tower also refuses a new rule whose `features.<name>` is not a key of the `features` row (a rule already stored is kept if that switch is later removed from `features`) and an `enable.<name>` not in the list above; an app treats any of them like a key it does not implement.

**Rollout bucket**, stable per install and per key: `bucket = uint32_big_endian(first 4 bytes of SHA-256(UTF-8("<rollout id, lowercase>:<rule key>"))) mod 100`. Keying on the rule's `key` (not the rule) means raising a rollout from 10 to 50 keeps the first 10% in, and different switches get independent cohorts. Test vectors:

| rollout id | key | bucket |
|---|---|---|
| `3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f` | `enable.steer_confirmed_reports` | 64 |
| `3F2B8C1E-4D5A-4B6C-9E7F-0A1B2C3D4E5F` (lowercased first) | `enable.steer_confirmed_reports` | 64 |
| `3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f` | `features.carplay_b17` | 80 |
| `00000000-0000-4000-8000-000000000000` | `enable.google_proxy_fallback` | 34 |

With the example above: an iOS build 88 install has CarPlay off (rule 1), everyone else keeps it. Confirmed-report steering is on for every iOS beta build 90+ (rule 2), and for production iOS 90+ installs whose bucket is below 10 (rule 3); that install with bucket 64 stays off. Android and web stay off (no rule matches).

### `endpoints`

```json
{ "google_proxy": "https://fbumdslhguoytlhlrkyr.supabase.co/functions/v1/google-v2", "mta_proxy": null }
```

| endpoint name | what it is |
|---|---|
| `google_proxy` | Kova's Google Maps Platform proxy (the `google` Edge Function, which holds the key server-side). |
| `mta_proxy` | Kova's MTA realtime proxy. |

- A name maps to a URL, or `null` / absent for the app's built-in endpoint. Names not in this table are ignored by apps and refused by Tower.
- **Allowlist, compiled into every app:** a URL is used only if the whole string matches `^https://(fbumdslhguoytlhlrkyr\.supabase\.co)(/[A-Za-z0-9._~/-]*)?$`: https, exactly an allowed host (lowercase), no port, no user info, no query string, no fragment, a plain path. Match the raw string against this pattern as a **whole-string** match (Swift `wholeMatch`, Kotlin `Regex.matches` / Java `Matcher.matches()`, or anchors `\A…\z`; a find-style `$` also matches before a final newline in ICU and Java), rather than with a URL parser, so every platform decides the same way. Anything else (another host, `http`, an unknown name, a number) is **ignored** and the built-in endpoint is used, so a bad or hijacked config cannot send traffic elsewhere. Tower refuses the same values before saving. Adding a host is an app release plus a Tower migration.
- The app joins its own request path to the configured base exactly as it does with its built-in one. Endpoint overrides apply from the next request; nothing is retried in a loop.

### `min_build` / `latest_build` (build-number update gates)

```json
min_build:    { "ios": 85, "android": 4, "message": "This version of Kova Maps is no longer supported. Please update." }
latest_build: { "ios": 92, "android": 6, "message": "A new version of Kova Maps is available." }
```

- Builds are compared as whole numbers on `ios` (`CFBundleVersion`) and `android` (`versionCode`). Web has no build gate (it already loads the latest on reload; `min_version`/`latest_version` still apply there).
- **Forced update:** if the app's build is below `min_build[platform]`, show the full-screen, non-dismissible "Update required" screen (as for `min_version`) with `min_build.message` (empty: `min_version.message`) and a button to `latest_version.store_urls[platform]` (missing: the app's own store link).
- **Nudge:** otherwise, if the build is below `latest_build[platform]`, show the dismissible "Update available" nudge with `latest_build.message` (empty: `latest_version.message`). Remember the dismissal per `latest_build[platform]` value.
- **Never blocks by mistake:** a missing, `null` or non-integer value, an unknown app build, or a `min_build` with no valid `latest_build` at least as high on that platform (Tower refuses both; if one ever arrives, ignore `min_build`) never blocks. Tower also asks before saving a gate above `released_versions[platform].build`.
- **Never during active navigation**, on the phone or the car screen: a gate that becomes due mid-trip waits until the trip ends (or the next launch / foreground without a trip).
- **v1 still works:** old builds keep using `min_version`/`latest_version` (marketing version). A v2 build checks both: forced if either the v1 minimum or `min_build` says so; nudged if either latest says so. Forced update wins over maintenance, which wins over the nudge, as before.

### Revision history and rollback (Tower; apps never read these)

- Every change to any `app_config` value (v1 or v2, by Tower, a rollback, a migration or the service role) writes one row to `public.app_config_revisions`: `id`, `key`, `op` (`added` / `changed` / `removed`), `previous_value`, `new_value`, `changed_by` (the admin's account id, or null; kept after the account is deleted, as in the audit log), `changed_via` (`authenticated` for Tower, `service_role`, or the database login for a migration or the SQL editor), `changed_at`, and `rollback_of` (the revision a rollback used). A save that leaves the value unchanged adds nothing. The table is append-only (written only by the trigger on `app_config`; no edits, no deletes) and readable by Tower admins only, through RLS.
- It sits beside Tower's audit log: the audit log keeps its `config_added` / `config_changed` / `config_removed` rows (same actor, same transaction time as the revision), a rollback adds `config_rolled_back` with `{ revision, rolled_back, restore }`, and the revision table is what carries the previous value and what rollback restores from.
- **Checks before saving** (the database refuses with code `22023` and a message Tower shows; Tower runs the same checks first, `js/config-v2.js`): each v2 row's shape and types as above, `schema` exactly the integer `1`, `rollout_percent` 0–100, `min_build <= max_build` in a rule, build bounds only with a specific platform, at most 200 rules and 64 KB (as Postgres prints the JSON), `features.` keys of new rules present in the `features` row, known `enable.` and endpoint names, allowlisted endpoint URLs, build gates 1–2147483647, and per platform a `min_build` only with a `latest_build` at least as high (checked against the other row under a lock, so two concurrent saves cannot each pass alone). v1 values keep their own rules (unchanged); no control's key can be renamed. The four v2 rows cannot be deleted through the API (set them to their inert values instead: a deleted kill rule would turn its feature back on), and `latest_build` cannot be cleared or deleted while a minimum depends on it.
- **One-click rollback:** `POST /rpc/admin_config_rollback` with `{ "revision_id": 42, "restore": "previous", "expected_latest": 57 }`, editors and owners only (same rule as saving). `restore: "previous"` (default) undoes that revision; `"new"` returns to the value it saved. The restored value passes the same checks, and the rollback is itself recorded as a new revision (and audit row). `expected_latest` (optional) is the newest revision id of that key Tower showed; if another save came in since, nothing changes (`40001`). A rollback never deletes a control (restoring the empty side of an add or remove is refused); a control restored after a removal comes back without its description. The RPC restores any key, v1 included, and asks nothing itself: Tower must show the same confirmations before calling it as before saving that key (turning maintenance on, a minimum above the latest release, and so on).

### Reporting (`config_keys`)

A v2 build adds the v2 rows it reads (`rules_v2`, `endpoints`, `min_build`, `latest_build`) and each new-behaviour switch it implements (`enable.steer_confirmed_reports`, …) to `config_keys`, next to its `features.<name>` entries (at most 64 in all).

### Example: the whole response, and what three installs do

```json
[
  { "key": "features", "value": { "carplay_b17": true, "transit": true, "traffic_reports": true } },
  { "key": "platform_overrides", "value": { "android": { "features": { "transit": false } } } },
  { "key": "min_version", "value": { "ios": "1.0", "android": "1.0", "web": "0.1", "message": "Please update Kova Maps to keep using it." } },
  { "key": "latest_version", "value": { "ios": "1.0.0", "android": "1.0.0", "web": "1.0.9", "message": "A new version is available.", "store_urls": { "ios": "…", "android": "…" } } },
  { "key": "rules_v2", "value": { "schema": 1, "rules": [
      { "key": "features.carplay_b17", "platform": "ios", "min_build": 88, "max_build": 88, "value": false },
      { "key": "enable.google_proxy_fallback", "platform": "ios", "min_build": 88, "value": true },
      { "key": "enable.steer_confirmed_reports", "rollout_percent": 50, "value": true } ] } },
  { "key": "endpoints", "value": { "google_proxy": "https://fbumdslhguoytlhlrkyr.supabase.co/functions/v1/google-v2", "mta_proxy": "https://evil.example/mta" } },
  { "key": "min_build", "value": { "ios": 85, "android": null, "message": "" } },
  { "key": "latest_build", "value": { "ios": 92, "android": 6, "message": "Kova Maps 92 is out." } }
]
```

| install | result |
|---|---|
| iOS build 88, production, rollout id `3f2b8c1e-…-0a1b2c3d4e5f` | CarPlay off (rule 1); Google fallback on (rule 2); confirmed-report steering off (bucket 64, not below 50); Google requests go to `…/google-v2`; MTA requests stay on the built-in endpoint (host not allowed); transit on; "Update available" nudge with "Kova Maps 92 is out." (88 < 92), no forced update (88 ≥ 85). |
| iOS build 84 | Forced "Update required" with `min_version.message` (`min_build.message` is empty). If it is mid-trip, after the trip. |
| Android build 6, beta | CarPlay rules do not apply; transit requests off (v1 platform override); Google fallback off (rule 2 is iOS only); steering decided by its own bucket; no gate (no `min_build`, 6 is not below 6). |

`js/config-v2.js` (`evaluate`) is a reference implementation of this section, and `tests/config-v2.test.mjs` runs it on these rules and vectors.

## 2. Messages: `GET /app_messages?select=id,title,body,level,url,created_at&limit=20`

Row-level security already returns only live messages: those sent to everyone, plus those sent to the signed-in user. Withdrawn, scheduled and expired messages never come back.

- Fields: `id` (UUID), `title`, `body`, `level` (`info` | `warning` | `critical`), `url` (`http(s)` or null), `created_at` (ISO-8601).
- Show unread messages one at a time, oldest first, as a card the user dismisses with "Got it". Not over the update-required or maintenance screens.
- Remember shown ids on the device (keep the last 500), so signed-out users see each message once.
- When signed in, record the read so Tower can count it:
  `POST /app_message_reads` with body `{ "message_id": "<id>", "user_id": "<auth user id>" }` and `Prefer: return=minimal`. A `409` or error code `23505` means it was already recorded; treat it as success.

## 3. Version report: `POST /rpc/report_client`

Tells Tower which version is installed. Builds without 0028 support call it once per launch, after the first config fetch, fire-and-forget; builds that use the hourly check-in (3b) call it only as 3b's fallback.

```json
{ "install_id": "<uuid>", "platform": "ios" | "android" | "web", "app_version": "1.0.0", "build": "4", "os_version": "iOS 27.1" }
```

- `install_id`: a random UUID generated on first launch and kept on the device (web: `localStorage`). It is not derived from the device or the user, but when the user is signed in the server stores the account id next to it.
- `build` and `os_version` are optional. Strings are cut to 32, 32 and 64 characters.
- The server attaches the signed-in user if there is one. Any other `platform` value is rejected.

Two optional fields (migration 0016; omitting them keeps the old behaviour, so builds that send five fields are unchanged):

```json
{ …, "channel": "production" | "beta" | "test" | "dev",
     "config_keys": ["maintenance", "min_version", "latest_version", "announcement", "platform_overrides",
                     "features.indoor_maps", "features.speed_limits", "features.traffic_coloring", "…"] }
```

- `channel`: what kind of build this is. **Only `production` and `beta` count** as installs in Tower. Send `test` from every CI, end-to-end or cross-browser run, and `dev` from local builds. Missing means `production`. Web: set it at build time (e.g. `VITE_CHANNEL=test` for pull-request and cross-browser workflows, `production` only for the deploy-on-main build).
- `config_keys`: the keys and feature switches **this build honours** (lowercase, `features.<key>` for switches, at most 64). Tower shows "last seen reading this" on each control from it, so an admin knows a switch actually reaches users before flipping it. Send the same list every launch.
- Build numbers must be unique per platform. On web, take `build` from the deploy workflow's run number only; other workflows must send `channel: "test"`. Tower also lets an editor mark a specific platform/version/build as a test build (System → Install sources).

## 3b. Hourly check-in: `POST /rpc/report_client_hour` (migration 0028)

Replaces the once-per-launch `report_client` call, so Tower's usage chart counts the hours an app is used.

```json
{ …the report_client body above…, "utc_offset_minutes": -300 }
```

- `utc_offset_minutes`: the device's current offset from UTC in minutes **east** (New York in winter is `-300`, India `330`, Nepal `345`). It must be from -720 to 840; anything else (or null) is stored as unknown and that hour shows in Eastern time. Never send the time zone name or a location.
- **When:** at launch and every time the app comes back to the foreground (web: the tab becomes visible), **at most once per UTC hour per install**. Not tied to the config fetch's throttle.
- **Remember the UTC hour only after a 2xx.** A failure is retried on the next foreground; never retry in a loop. Concurrent triggers (launch and foreground together) send one request.
- **Fallback:** a `404` whose JSON `code` is `PGRST202` means the function does not exist yet (0028 not applied): send the same body without `utc_offset_minutes` to `report_client`, and keep using `report_client` until the process ends. Any other error is fire-and-forget.
- **Opt-out:** where the app has a "Share install count" switch (iOS, Android), it gates every check-in. While it is off, send nothing and do not create an install id (nor send one anywhere else).
- The server runs `report_client` first (same checks, rate limit and account binding) and stores the offset only when that recorded the check-in, on the current UTC hour's row.

## Fail-safe behaviour (required)

- Any failure means **the app works normally**: no network, an HTTP error, a timeout, invalid JSON, a missing key, a wrongly typed value or an unknown enum.
- On failure, keep the last cached config. With no cache, use the defaults: maintenance off, no minimum, no latest, every feature on, no announcement.
- Never block the app on the config request. Render immediately with the cache or the defaults, and apply new values when they arrive.
- Only a successfully parsed `true` for `maintenance.enabled`, a valid minimum version above the running one, or an explicit `false` switch may take anything away.
- Config v2 (1b) follows the same rule: a malformed or unknown `rules_v2` means no rules, an unusable rule is skipped (and keeps the new-behaviour switch it names off), an endpoint off the allowlist means the built-in endpoint, and only a valid build gate above the running build may block. New behaviour is only ever turned on by a matching rule, never by a default, a failure or the server's schema.

## 4. Map data the apps read (no app change needed for Tower's switches)

| Table | Read by | Tower control |
|---|---|---|
| `venues` (`enabled=eq.true`) | iOS, web | Venues page: per-venue on/off, add and edit. |
| `incident_feeds` (`enabled=eq.true`) | iOS, web | Incident feeds page: per-feed on/off. |
| `speed_limit_segments` | iOS (Florida, FDOT) | Map data page: per-region on/off. A region switched off is hidden by a restrictive RLS policy, so the app simply gets no rows and falls back to OpenStreetMap. |
| `transit_stops`, `transit_lines` | iOS | Map data page: per-region on/off, same mechanism. |

These tables are public read-only data: `anon`/`authenticated` have SELECT only (write grants revoked in migration 0012). Imports run as the database owner. New regions appear in Tower automatically after an import; to be switchable they need a row in `data_regions`, which migration 0012 seeds and Tower's Map data page lists (re-run its seed after importing a new region, or ask the Tower thread).

## 5. Coverage report: `POST /rpc/report_coverage` (optional, added in migration 0013)

Tells Tower how well our map data covers real drives. Send once at the end of a trip (or every ~30 minutes of driving), fire-and-forget, anon key is enough:

```json
{ "install_id": "<same uuid as report_client>", "platform": "ios", "app_version": "1.0.0",
  "cells": [ { "lat": 28.43, "lon": -81.31, "region": "FL", "miles": 3.2,
               "limit_db": 2.9, "limit_osm": 0.2, "limit_none": 0.1, "rural": 1.0, "sparse": 0.4 } ] }
```

- One entry per ~11 km cell driven (round lat/lon to one decimal, or let the server do it); at most 100 per call. No exact positions, no account.
- `miles`: distance driven in the cell. `limit_db`: miles where the speed limit shown came from `speed_limit_segments`; `limit_osm`: from OpenStreetMap; `limit_none`: no limit shown. `rural`: miles on rural roads (your own classification, e.g. outside urban areas or OSM `highway` classes unclassified/track/tertiary outside towns). `sparse`: miles where map detail was thin (no lanes, no name, or no limit tag). Each part is capped at `miles`; values are added up per install, day and cell.
- Respect the `speed_limits` feature switch and the user's privacy settings: skip the report if location sharing for analytics is off.

## Adoption status (Nov 22 2026)

| | Global keys | Extended switches | `platform_overrides` | `report_client` | `channel` / `config_keys` | `report_coverage` |
|---|---|---|---|---|---|---|
| iOS 1.0.0 b5 | ✅ | ❌ | ❌ | ✅ | ❌ | ❌ |
| iOS 1.0.0 b6–b11 | ✅ | ✅ speed_limits, traffic_coloring, transit, voice_guidance; carplay from b7 | ✅ | ✅ | ❌ (please add) | ❌ |
| iOS 1.0.0 b12–b17 | ✅ | ✅ as b11; car screen reads `carplay` (b7–14), `carplay_safe` (b15–16), `carplay_b17` (b17+) | ✅ | ✅ | ✅ | ❌ |
| iOS 1.0.0 b18–b75 (latest `ios-v1.0.0-b75`) | ✅ | ✅ as b17; `map_trees` from b19, `route_road_matching` from b53 | ✅ | ✅ | ✅ | ❌ |
| iOS builds 3, 4 | read nothing | | | | | |
| Web 1.0.3–1.0.8 | ✅ | ✅ as 1.0.2; `place_labels`, `rural_detail` from 1.0.3, `map_trees` from 1.0.7 | ✅ | ✅ | ✅ | ❌ |
| Web 1.0.2 (deploy build 41) | ✅ | ✅ speed_limits, traffic_coloring, transit, voice_guidance | ✅ | ✅ (skips automated browsers) | ❌ (please add; CI runs are marked as test in Tower by hand until then) | ❌ |
| Android 1.0.0 (1–2) | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Android 1.0.0 build 3+ (next release; branch `android/kova-android`) | ✅ | ✅ indoor_maps, traffic_reports, sync, transit, speed_limits, traffic_coloring, voice_guidance, `android_auto` (no `feedback` or `incident_feeds`: Android has neither) | ✅ | ✅ (channel, config_keys) | ✅ | ❌ |

Config v2 (`rules_v2`, `endpoints`, `min_build`, `latest_build`, migration 0031): no build reads it yet. iOS (I1) and Android (A1) readers are to be built against section 1b; until then the seeded rows are inert.

Android differs from the iOS rules:
- **Requests, not drawing.** Turning off `transit` or `indoor_maps`, or a maintenance window, stops network requests only. The bundled New York subway map, bundled floor plans and anything already downloaded keep drawing.
- **Maintenance needs a fresh answer.** Android pauses or gates anything for maintenance only after it has read Tower's own `maintenance` row in the current launch; a cached value alone never does. It never shows the maintenance or update screen during active navigation.
- **What maintenance pauses.** Sync, reports, indoor maps and transit requests pause; speed limits, traffic colouring, voice guidance and Android Auto keep running.
- **Check-in.** `report_client` gets `install_id`, `platform: "android"`, `app_version` (versionName, e.g. "1.0.0"), `build` (versionCode, e.g. "2"), `os_version` ("Android 15"), plus `channel` ("production" or "dev") and `config_keys` (migration 0016). On a 404 it retries with the five original fields. `config_keys` lists only the eight switches above, never `feedback` or `incident_feeds`.
- **Messages.** `app_messages` are fetched with `order=created_at.asc,id.asc` and paged by `offset`.

`flat_turns` is not read by any build yet; it is on. `android_auto` is read by Android build 3+. `place_labels` and `rural_detail` are read by web 1.0.3+ only. Tower marks a switch "No app reads this yet" only when no build is documented to read it; a documented switch with no recent reports shows "No recent readers confirmed".

Tower controls every key above, including those no app reads yet; each control shows which builds were last seen reading it once apps send `config_keys`.

## Reference implementation

iOS: `Waypoint/Models/RemoteConfig.swift` and `Waypoint/Services/RemoteConfigService.swift` in the waypoint-ios repo (branch `feat/remote-app-controls`, PR #33), with tests in `WaypointTests/RemoteConfigTests.swift`.

## Data switches the apps don't read

Some Tower switches act in the database, so they need no app support:

- `data_regions` speed-limit regions and sources hide rows through RLS.
- Enforcement camera sources (`camera_sources`, migration 0026) are filtered inside `cameras_in_box(p_south, p_west, p_north, p_east)`. The function's signature and its `{id, kind, lat, lon, bearing, mph, name}` JSON shape never change.
