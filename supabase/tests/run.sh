#!/usr/bin/env bash
# Runs the database tests on a throwaway local Postgres cluster (no Docker or Supabase CLI needed).
#
#   supabase/tests/run.sh            # every migration in supabase/migrations, in file-name order (C locale)
#
# All migrations live in this tree (0021-0026b were consolidated from the feature branches); nothing is read
# from other branches.
# Needs initdb/pg_ctl/psql (Postgres 15+) on PATH or in /opt/homebrew/bin. The cluster lives in a temp
# directory and is removed on exit. Steps: Supabase stand-ins (stubs.sql), the pre-migration base schema
# (fixtures/base_schema.sql), every migration in order, 0027 a second time (rerunnable), the 0027 tests,
# then the rollback, the tests' "rolled back" checks, 0027 again and the tests again. The sync_snapshots
# contract (0027_sync_contract_test.sql) is checked in every schema order: the iOS schema then 0027 (a
# database of its own), the older schema then 0027, 0027 then the iOS schema, the iOS schema plus an earlier
# 0027 revision's clamp then 0027, and after the rollback and a re-apply.
# The full iOS schema (fixtures/ios_schema.sql; IOS_SCHEMA=<path> for another copy) gets two databases of its
# own, each running the whole suite (security tests, sync contract, every two-session race, the rollback and
# its checks):
#   - ios_full_first: the iOS schema, then 0027 (whole suite), then the iOS schema over 0027 (whole suite
#     again), then the rollback, its checks, and 0027 re-applied;
#   - tower_then_ios: a clean pre-0027 Tower database, then 0027, then the iOS schema (the documented
#     deployment order: iOS only after 0027), then the whole suite.
# On the main database: 0028 (Phase 1 fixture, then the current file), its tests, 0027 re-run over it, its
# rollback and a re-apply; then 0029 over stand-ins of the two leftovers it drops (also applied in tower_then_ios).
# 0030 (reporter_count on the traffic view) after 0029: its tests, a re-run, 0027 re-run over it (0027 rebuilds its
# own view byte for byte, with a warning) and 0030 again; 0030 is re-applied after the later 0027 re-runs and stays
# until the rollback block, which checks the 0027 rollback refuses, rolls 0030 back (0027's view again, byte for
# byte), re-applies it and rolls it back before 0027's. In tower_then_ios: 0030, then the full iOS schema over it,
# its tests and the 0027 tests, then its rollback before 0027's.
# 0031 (Config v2) after the 0030 re-apply: v1 rows and app_config's grants and policies unchanged, its tests (with
# the shared shape cases of fixtures/config_v2_cases.json), the two-session build-gate race, a re-run that keeps
# edited rows, the non-superuser probe,
# 0027 re-run over it (rollback RPC still granted, nothing reported) and 0030 again, the tests again; its rollback
# refusing while a v2 row is in use, then discarding on request, re-runnable, and a re-apply; rolled back again
# before 0027's rollback.
#
#   ONLY_0031=1 supabase/tests/run.sh   # targeted: stand-ins, every migration up to 0026b, 0027, 0030, then the
#                                       # 0031 block only (its own race included; skips the iOS-schema databases
#                                       # and the 0027 races)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
export PATH="/opt/homebrew/bin:$PATH"

work="$(mktemp -d "${TMPDIR:-/tmp}/kova-pgtest.XXXXXX")"
port=$((54000 + RANDOM % 1000))
cleanup() { [ -n "${KEEP:-}" ] && { echo "KEEP: cluster left running: PGHOST=$work PGPORT=$port"; return; }; pg_ctl -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

initdb -D "$work/data" -U postgres -A trust >/dev/null
pg_ctl -D "$work/data" -o "-p $port -k $work -c listen_addresses=''" -l "$work/log" -w start >/dev/null
export PGHOST="$work" PGPORT="$port" PGUSER=postgres PGDATABASE=postgres
# pg_net is not installable on a plain Postgres; stubs.sql provides net.http_post, so drop that one statement.
prep() { sed -E 's/^create extension if not exists pg_net.*$/-- (pg_net: stubbed in tests)/' "$1" >"$work/current.sql"; }
run() { echo "== $1"; prep "$2"; psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1 || { cat "$work/out"; exit 1; }; grep -E 'WARNING|FAIL' "$work/out" || true; }
run_quiet_notices() { echo "== $1"; prep "$2"; PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1 || { cat "$work/out"; exit 1; }; cat "$work/out"; }

# Everything up to 0027: Supabase stand-ins, the older app schema (no sync version column), every migration.
before_0027() {
    run stubs "${stubs:-$here/stubs.sql}"
    run "base schema" "$here/fixtures/base_schema.sql"
    # C-locale order, so 0026_cameras_google_b83 runs before 0026b_ios_b79_tiles whatever the caller's locale.
    while IFS= read -r f; do
        # 0027 and everything after it (0028 needs 0027; 0029 runs after 0028; 0031 needs 0027) are applied by the steps below.
        case "$f" in *_rollback.sql|*/0027_*|*/0028_*|*/0029_*|*/0030_*|*/0031_*) continue ;; esac
        run "$(basename "$f")" "$f"
        case "$f" in */0020_*) run "enforcement_cameras (iOS import schema)" "$here/fixtures/after_0020_cameras.sql" ;; esac
    done < <(find "$repo/supabase/migrations" -maxdepth 1 -name '*.sql' | LC_ALL=C sort)
    "$@"
    run "pre-0027 data" "$here/fixtures/before_0027.sql"
}
q1() { psql -X -q -t -A -v ON_ERROR_STOP=1 -c "$1"; }
newest_wins_src() { q1 "select md5(prosrc) from pg_proc where oid = 'public.sync_snapshots_newest_wins()'::regprocedure"; }
# Every two-session race, against $PGDATABASE. REQUIRE_IOS=1 makes the iOS-only paths mandatory.
races() {
    echo "== owner race (two sessions)"
    bash "$here/0027_owner_race_test.sh"
    echo "== report hidden during its author's delete (two sessions)"
    bash "$here/0027_report_race_test.sh"
    echo "== screenshot quota race (two sessions)"
    bash "$here/0027_screenshot_race_test.sh"
    echo "== three flags at once (three sessions)"
    bash "$here/0027_flag_race_test.sh"
    echo "== coverage racing an install's binding (two sessions)"
    bash "$here/0027_coverage_race_test.sh"
    echo "== MFA approval and admin revocation race (two sessions)"
    bash "$here/0027_mfa_race_test.sh"
    echo "== feedback filed during account deletion (two sessions)"
    bash "$here/0027_feedback_delete_race_test.sh"
    echo "== feedback with a screenshot filed during account deletion, every path (two sessions)"
    bash "$here/0027_screenshot_delete_race_test.sh"
    echo "== Apple linked during account deletion (two sessions)"
    bash "$here/0027_apple_delete_race_test.sh"
}
# The whole 0027 suite against $PGDATABASE (label prefix $1): security tests, sync contract, every race.
suite() {
    run_quiet_notices "$1: 0027 tests" "$here/0027_security_test.sql"
    run_quiet_notices "$1: sync contract" "$here/0027_sync_contract_test.sql"
    races
}
# Every function SET clause in the database, re-declared as a non-superuser (hosted Supabase's postgres is one).
hosted_role() { run_quiet_notices "$1: function settings a non-superuser can declare" "$here/hosted_role_test.sql"; echo "ok - $1: no function setting needs a superuser"; }
rollback_check() { # $1 label prefix
    run_quiet_notices "$1: 0027 rollback" "$repo/supabase/rollback/0027_security_hardening_rollback.sql"
    run_quiet_notices "$1: rollback checks" "$here/0027_rollback_test.sql"
}

# 0031: app_config before and after, its tests, re-runs, 0027 over it, its rollback (refused while in use, then
# discarded on request) and a re-apply. Leaves 0031 applied.
v2_rows="'rules_v2', 'endpoints', 'min_build', 'latest_build'"
v1_state() { q1 "select md5(string_agg(key || '=' || value::text || '|' || coalesce(description, '') || '|' || updated_at::text || '|' || coalesce(updated_by::text, ''), ',' order by key))
                   from public.app_config where key not in ($v2_rows)"; }
app_config_acl() { q1 "select coalesce(c.relacl::text, '') || ' ' || (select string_agg(attname || ':' || coalesce(attacl::text, ''), ',' order by attnum) from pg_attribute where attrelid = c.oid and attnum > 0 and not attisdropped)
                        || ' ' || (select string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, '/') || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), ',' order by policyname) from pg_policies where schemaname = 'public' and tablename = 'app_config')
                        || ' ' || (select string_agg(tgname || ':' || tgfoid::regproc::text || ':' || tgtype, ',' order by tgname) from pg_trigger where tgrelid = c.oid and not tgisinternal and tgname not in ('app_config_v2_check', 'app_config_revision'))
                      from pg_class c where c.oid = 'public.app_config'::regclass"; }
gone_0031() { q1 "select to_regclass('public.app_config_revisions') is null and to_regprocedure('public.admin_config_rollback(bigint,text,bigint)') is null
                   and not exists (select 1 from pg_trigger where tgrelid = 'public.app_config'::regclass and tgname in ('app_config_v2_check', 'app_config_revision'))
                   and not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'kova_private'
                                    and (p.proname like 'config_v2_%' or p.proname in ('app_config_revision', 'app_config_revisions_append_only', 'app_config_v2_check', 'app_config_v2_error', 'app_config_build_pair_error')))
                   and not exists (select 1 from public.app_config where key in ($v2_rows))"; }
block_0031() {
    local v1 acl revs
    export KOVA_V2_CASES; KOVA_V2_CASES="$(cat "$here/fixtures/config_v2_cases.json")"
    v1="$(v1_state)"; acl="$(app_config_acl)"
    run_quiet_notices "0031 (Config v2)" "$repo/supabase/migrations/0031_app_config_v2.sql"
    [ "$(v1_state)" = "$v1" ] && [ "$(app_config_acl)" = "$acl" ] || { echo "FAIL: 0031 changed a v1 row or app_config's grants, policies or triggers"; exit 1; }
    [ "$(q1 "select count(*) from public.app_config_revisions where key in ($v2_rows) and op = 'added' and changed_by is null")" = 4 ] \
        || { echo "FAIL: 0031's seeded rows are not each recorded as added"; exit 1; }
    echo "ok - 0031 adds the four v2 rows (recorded in the history) and leaves every v1 row, grant, policy and trigger exactly as it was"
    run_quiet_notices "0031 tests" "$here/0031_app_config_v2_test.sql"
    echo "== build gates saved at once (two sessions)"
    bash "$here/0031_build_gate_race_test.sh"
    # Re-running keeps rows someone edited (insert-if-absent) and writes no history.
    # Build gates and an endpoint set too: the seed must not be checked against them (a BEFORE INSERT trigger runs
    # even for rows ON CONFLICT skips).
    q1 "update public.app_config set value = '{\"schema\": 1, \"rules\": [{\"key\": \"enable.google_proxy_fallback\", \"value\": true}]}' where key = 'rules_v2';
        update public.app_config set value = '{\"google_proxy\": \"https://fbumdslhguoytlhlrkyr.supabase.co/functions/v1/google-v2\"}' where key = 'endpoints';
        update public.app_config set value = '{\"ios\": 92, \"android\": 6}' where key = 'latest_build';
        update public.app_config set value = '{\"ios\": 85, \"android\": 5}' where key = 'min_build';" >/dev/null
    revs="$(q1 "select count(*) from public.app_config_revisions")"
    run_quiet_notices "0031 (second run)" "$repo/supabase/migrations/0031_app_config_v2.sql"
    [ "$(q1 "select value->'rules'->0->>'key' from public.app_config where key = 'rules_v2'")" = enable.google_proxy_fallback ] \
      && [ "$(q1 "select string_agg(key || '=' || value::text, ' ' order by key) from public.app_config where key in ('min_build', 'latest_build', 'endpoints')")" \
           = 'endpoints={"google_proxy": "https://fbumdslhguoytlhlrkyr.supabase.co/functions/v1/google-v2"} latest_build={"ios": 92, "android": 6} min_build={"ios": 85, "android": 5}' ] \
      && [ "$(q1 "select count(*) from public.app_config_revisions")" = "$revs" ] && [ "$(v1_state)" = "$v1" ] \
        || { echo "FAIL: re-running 0031 changed an existing row or wrote history"; exit 1; }
    echo "ok - re-running 0031 keeps edited v2 rows (rules, an endpoint, build gates) and writes no history"
    # Inert gates again for what follows (minimum first).
    q1 "update public.app_config set value = '{\"ios\": null, \"android\": null}' where key = 'min_build';
        update public.app_config set value = '{\"ios\": null, \"android\": null}' where key = 'latest_build';
        update public.app_config set value = '{}' where key = 'endpoints';" >/dev/null
    hosted_role "0031"
    # 0027 re-run over 0031: the rollback RPC stays granted (0027's reviewed list names it) and nothing is reported.
    run_quiet_notices "0027 over 0031" "$repo/supabase/migrations/0027_security_hardening.sql"
    if grep -qE 'admin_config_rollback|app_config_v2|config_v2_' "$work/out"; then cat "$work/out"; echo "FAIL: 0027 re-run over 0031 reported a 0031 routine"; exit 1; fi
    [ "$(q1 "select has_function_privilege('authenticated', 'public.admin_config_rollback(bigint,text,bigint)', 'execute') and not has_function_privilege('anon', 'public.admin_config_rollback(bigint,text,bigint)', 'execute')")" = t ] \
        || { echo "FAIL: 0027 re-run over 0031 changed the rollback RPC's grants"; exit 1; }
    echo "ok - 0027 re-run over 0031 keeps the rollback RPC granted to authenticated only and reports nothing"
    run_quiet_notices "0030 (after 0027 re-ran over 0031)" "$repo/supabase/migrations/0030_traffic_reporter_count.sql"
    run_quiet_notices "0031 tests (after 0027 and 0030 re-ran)" "$here/0031_app_config_v2_test.sql"
    # The rollback refuses while a v2 row is in use (rules_v2 has a rule) and changes nothing.
    prep "$repo/supabase/rollback/0031_app_config_v2_rollback.sql"
    if psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1; then echo "FAIL: the 0031 rollback ran with a v2 rule in use"; exit 1; fi
    grep -q "Config v2 rows still in use: rules_v2" "$work/out" || { cat "$work/out"; echo "FAIL: the 0031 rollback failed for another reason"; exit 1; }
    [ "$(q1 "select to_regclass('public.app_config_revisions') is not null and exists (select 1 from public.app_config where key = 'rules_v2')")" = t ] \
        || { echo "FAIL: the refused 0031 rollback changed something"; exit 1; }
    echo "ok - the 0031 rollback refuses while a v2 row is in use and changes nothing"
    echo "== 0031 rollback (discarding on request)"
    PGOPTIONS='-c client_min_messages=warning -c kova.rollback_0031_discard=on' psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1 || { cat "$work/out"; exit 1; }
    grep -q "Discarding Config v2 rows still in use: rules_v2" "$work/out" || { cat "$work/out"; echo "FAIL: the discarding 0031 rollback did not name what it discarded"; exit 1; }
    [ "$(gone_0031)" = t ] && [ "$(v1_state)" = "$v1" ] && [ "$(app_config_acl)" = "$acl" ] \
        || { echo "FAIL: the 0031 rollback left something behind or changed a v1 row, grant, policy or trigger"; exit 1; }
    run_quiet_notices "0031 rollback (second run)" "$repo/supabase/rollback/0031_app_config_v2_rollback.sql"
    echo "ok - the 0031 rollback removes everything 0031 added, leaves v1 exactly as it was, and re-runs"
    run_quiet_notices "0031 (after its rollback)" "$repo/supabase/migrations/0031_app_config_v2.sql"
    run_quiet_notices "0031 tests (after its rollback and a re-apply)" "$here/0031_app_config_v2_test.sql"
    # Inert v2 rows do not hold the rollback up.
    [ "$(q1 "select count(*) from public.app_config where key in ($v2_rows)")" = 4 ] || { echo "FAIL: 0031 re-applied without its rows"; exit 1; }
}

before_0027
if [ -n "${ONLY_0031:-}" ]; then
    run_quiet_notices "0027" "$repo/supabase/migrations/0027_security_hardening.sql"
    run_quiet_notices "0030" "$repo/supabase/migrations/0030_traffic_reporter_count.sql"
    block_0031
    run_quiet_notices "0031 rollback (inert rows)" "$repo/supabase/rollback/0031_app_config_v2_rollback.sql"
    [ "$(gone_0031)" = t ] || { echo "FAIL: the 0031 rollback over inert rows left something behind"; exit 1; }
    echo "ok - with inert v2 rows the 0031 rollback runs without the discard setting"
    echo "0031 database tests passed (ONLY_0031: the rest of the suite was skipped)."
    exit 0
fi
# Sync order 1: the iOS schema (newest-wins, version) is already there when 0027 lands, in a database of its
# own (made here, once the main run has created the cluster's roles).
createdb ios_first
# Roles are cluster-wide: the second database's stand-ins skip creating them again.
grep -v '^create role ' "$here/stubs.sql" >"$work/stubs_no_roles.sql"
stubs="$work/stubs_no_roles.sql" PGDATABASE=ios_first before_0027 run "iOS schema: sync newest-wins (before 0027)" "$here/fixtures/ios_sync_newest_wins.sql"
ios_src="$(PGDATABASE=ios_first newest_wins_src)"
PGDATABASE=ios_first run_quiet_notices "0027 over the iOS schema" "$repo/supabase/migrations/0027_security_hardening.sql"
PGDATABASE=ios_first run_quiet_notices "sync contract: iOS schema, then 0027" "$here/0027_sync_contract_test.sql"
[ "$(PGDATABASE=ios_first newest_wins_src)" = "$ios_src" ] || { echo "FAIL: 0027 changed the iOS newest-wins trigger"; exit 1; }
echo "ok - 0027 over the iOS schema keeps the iOS newest-wins trigger exactly"
dropdb ios_first

# The FULL iOS schema first (Build 85's supabase/schema.sql: its feedback policy and kova_policy helper, its
# deletion RPCs, orphan sweep, traffic masking and newest-wins), over Tower's migrations and the pre-0027 data,
# then 0027 and the whole suite. Then the iOS schema once more over 0027 (the other order), the whole suite
# again, and the rollback with its checks. 0027 re-applies over that rollback (the iOS schema cannot: see
# docs/security-migration.md, "Order of deployment").
ios_schema="${IOS_SCHEMA:-$here/fixtures/ios_schema.sql}"
forget_src() { q1 "select md5(prosrc) from pg_proc where oid = 'kova_private.forget_account_feedback(uuid)'::regprocedure"; }
createdb ios_full_first
stubs="$work/stubs_no_roles.sql" PGDATABASE=ios_full_first before_0027
PGDATABASE=ios_full_first run "0008's traffic view as the iOS checks require" "$here/fixtures/ios_first_traffic_reports.sql"
PGDATABASE=ios_full_first run "full iOS schema (before 0027)" "$ios_schema"
# Build 85's signed-out screenshot helper and stand-alone upload limit (created only if this copy predates them).
PGDATABASE=ios_full_first run "iOS screenshot helper and upload limit (Build 85)" "$here/fixtures/ios_b85_screenshot_leftovers.sql"
proven_anon_fn() { q1 "select to_regprocedure('kova_policy.feedback_screenshot_proven_anonymous(text,uuid)') is not null"; }
ios_limit_trigger() { q1 "select count(*) from pg_trigger where tgrelid = 'storage.objects'::regclass and tgname = 'kova_limit_screenshot_uploads'"; }
[ "$(PGDATABASE=ios_full_first proven_anon_fn)" = t ] && [ "$(PGDATABASE=ios_full_first ios_limit_trigger)" = 1 ] \
    || { echo "FAIL: the iOS screenshot helper or upload-limit trigger is missing before 0027"; exit 1; }
ios_forget="$(PGDATABASE=ios_full_first forget_src)"
PGDATABASE=ios_full_first run_quiet_notices "0027 over the full iOS schema" "$repo/supabase/migrations/0027_security_hardening.sql"
if grep -q 'proven_anonymous' "$work/out"; then echo "FAIL: 0027 warned about the iOS proven_anonymous helper instead of dropping it"; exit 1; fi
[ "$(PGDATABASE=ios_full_first proven_anon_fn)" = f ] || { echo "FAIL: 0027 left the iOS proven_anonymous helper"; exit 1; }
echo "ok - 0027 drops the unused iOS proven_anonymous helper, with no review warning"
[ "$(PGDATABASE=ios_full_first ios_limit_trigger)" = 0 ] || { echo "FAIL: 0027 left the iOS kova_limit_screenshot_uploads trigger beside its own"; exit 1; }
echo "ok - 0027 replaces the iOS upload-limit trigger with its own"
grep -q 'Dropped FOR ALL policy "Legacy feedback access" on public.feedback' "$work/out" \
    || { echo "FAIL: 0027 dropped the inherited FOR ALL feedback policy without naming it"; exit 1; }
echo "ok - 0027 names the inherited FOR ALL feedback policy it drops"
[ "$(PGDATABASE=ios_full_first forget_src)" = "$ios_forget" ] || { echo "FAIL: 0027's forget_account_feedback differs from the iOS one"; exit 1; }
echo "ok - 0027's forget_account_feedback is the iOS one, byte for byte"
PGDATABASE=ios_full_first hosted_role "full iOS schema, then 0027"
PGDATABASE=ios_full_first REQUIRE_IOS=1 suite "full iOS schema, then 0027"
PGDATABASE=ios_full_first run "full iOS schema again (after 0027)" "$ios_schema"
[ "$(PGDATABASE=ios_full_first forget_src)" = "$ios_forget" ] || { echo "FAIL: the iOS schema over 0027 changed forget_account_feedback"; exit 1; }
PGDATABASE=ios_full_first hosted_role "0027, then the full iOS schema"
PGDATABASE=ios_full_first REQUIRE_IOS=1 suite "0027, then the full iOS schema"
PGDATABASE=ios_full_first rollback_check "full iOS schema"
[ "$(PGDATABASE=ios_full_first ios_limit_trigger)" = 0 ] || { echo "FAIL: the iOS upload-limit trigger is back after the rollback"; exit 1; }
echo "ok - after the rollback the iOS upload-limit trigger stays gone"
PGDATABASE=ios_full_first run_quiet_notices "0027 over the full iOS schema's rollback" "$repo/supabase/migrations/0027_security_hardening.sql"
PGDATABASE=ios_full_first run_quiet_notices "full iOS schema, rollback, 0027 again: 0027 tests" "$here/0027_security_test.sql"
dropdb ios_full_first

# The documented order on a Tower database: a clean pre-0027 database, then 0027, then the full iOS schema,
# then the whole suite and the rollback with its checks.
createdb tower_then_ios
stubs="$work/stubs_no_roles.sql" PGDATABASE=tower_then_ios before_0027
PGDATABASE=tower_then_ios run_quiet_notices "0027 over a clean pre-0027 database" "$repo/supabase/migrations/0027_security_hardening.sql"
own_forget="$(PGDATABASE=tower_then_ios forget_src)"
PGDATABASE=tower_then_ios run "full iOS schema (after 0027)" "$ios_schema"
[ "$(PGDATABASE=tower_then_ios forget_src)" = "$own_forget" ] || { echo "FAIL: the iOS schema over 0027 changed forget_account_feedback"; exit 1; }
PGDATABASE=tower_then_ios hosted_role "clean, 0027, then the full iOS schema"
PGDATABASE=tower_then_ios REQUIRE_IOS=1 suite "clean, 0027, then the full iOS schema"
# 0030 next to the iOS schema: the iOS file leaves a Tower view alone (its masking block returns when
# kova_private.traffic_reports exists) and its checks (security barrier, masking, grants) still pass over 0030.
PGDATABASE=tower_then_ios run_quiet_notices "0030 (clean, 0027, then the full iOS schema)" "$repo/supabase/migrations/0030_traffic_reporter_count.sql"
PGDATABASE=tower_then_ios run "full iOS schema again (after 0030)" "$ios_schema"
PGDATABASE=tower_then_ios run_quiet_notices "0030 tests (0027, the iOS schema, 0030, the iOS schema)" "$here/0030_reporter_count_test.sql"
PGDATABASE=tower_then_ios run_quiet_notices "0027 tests (with 0030 and the iOS schema)" "$here/0027_security_test.sql"
PGDATABASE=tower_then_ios run_quiet_notices "0030 rollback (before 0027's)" "$repo/supabase/rollback/0030_traffic_reporter_count_rollback.sql"
PGDATABASE=tower_then_ios rollback_check "clean, 0027, then the full iOS schema"
# 0029 with the full iOS schema present: a no-op there (neither leftover exists), and Tower's clear function stays.
PGDATABASE=tower_then_ios run_quiet_notices "0029 (clean, 0027, then the full iOS schema)" "$repo/supabase/migrations/0029_drop_leftovers.sql"
[ "$(PGDATABASE=tower_then_ios q1 "select to_regprocedure('public.admin_clear_error_group(text,text,bigint[])') is not null")" = t ] \
    || { echo "FAIL: 0029 removed Tower's clear function next to the iOS schema"; exit 1; }
# What the runbook says: after the rollback (0008's traffic view again, no security barrier) the iOS schema's own
# checks refuse it, and the whole file rolls back. Re-apply 0027 first.
prep "$ios_schema"
if PGDATABASE=tower_then_ios psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1; then
    echo "FAIL: the iOS schema re-applied over 0027's rollback (the runbook says it cannot; update docs/security-migration.md)"; exit 1
fi
grep -q "check failed: the traffic_reports view must be a security barrier" "$work/out" || { cat "$work/out"; echo "FAIL: the iOS schema failed over the rollback for another reason"; exit 1; }
echo "ok - after 0027's rollback the iOS schema refuses to apply (its traffic view check), as the runbook says"
dropdb tower_then_ios

# Sync order 2 (the main run): the older schema, with no version column, then 0027.
run_quiet_notices "0027 (first run)" "$repo/supabase/migrations/0027_security_hardening.sql"
grep -q 'Dropped FOR ALL policy "Legacy feedback access" on public.feedback' "$work/out" \
    || { echo "FAIL: 0027 dropped the inherited FOR ALL feedback policy without naming it"; exit 1; }
echo "ok - 0027 names the inherited FOR ALL feedback policy it drops"
hosted_role "every migration, then 0027"
# 0028 (usage by weekday and hour) on top of 0027; then 0027 again (it is re-runnable and must keep 0028's grant
# and trigger), 0028 again (re-runnable) and its tests; its rollback, the objects gone, and 0028 once more.
# Phase 1's 0028 first (fixtures/0028_phase1.sql, as kova-admin#5 first wrote it), then the current file over it:
# re-running 0028 must add Phase 2 (the offset column and report_client_hour) to a database that has only Phase 1.
run_quiet_notices "0028, Phase 1 only (fixture)" "$here/fixtures/0028_phase1.sql"
[ "$(q1 "select to_regprocedure('public.report_client_hour(uuid,text,text,text,text,text,text[],integer)') is null")" = t ] \
    || { echo "FAIL: the Phase 1 fixture already has report_client_hour"; exit 1; }
run_quiet_notices "0028 (usage hours)" "$repo/supabase/migrations/0028_usage_hours.sql"
run_quiet_notices "0028 tests" "$here/0028_usage_test.sql"
hosted_role "0027, then 0028"
run_quiet_notices "0027 over 0028" "$repo/supabase/migrations/0027_security_hardening.sql"
if grep -qE 'admin_usage_heatmap|report_client_hour' "$work/out"; then cat "$work/out"; echo "FAIL: 0027 re-run over 0028 reported a 0028 routine for review"; exit 1; fi
run_quiet_notices "0028 tests (after 0027 re-ran)" "$here/0028_usage_test.sql"
run_quiet_notices "0028 (second run)" "$repo/supabase/migrations/0028_usage_hours.sql"
run_quiet_notices "0028 rollback" "$repo/supabase/rollback/0028_usage_hours_rollback.sql"
[ "$(q1 "select to_regclass('kova_private.app_client_hours') is null and to_regprocedure('public.admin_usage_heatmap(integer,text)') is null
          and to_regprocedure('kova_private.usage_bucket(timestamptz)') is null and to_regprocedure('kova_private.usage_bucket(timestamptz,integer)') is null
          and to_regprocedure('public.report_client_hour(uuid,text,text,text,text,text,text[],integer)') is null and to_regprocedure('kova_private.prune_client_hours()') is null
          and to_regprocedure('kova_private.log_client_hour()') is null
          and not exists (select 1 from pg_trigger where tgname = 'kova_log_client_hour') and not exists (select 1 from cron.job where jobname = 'tower-usage-hours-prune')")" = t ] \
    || { echo "FAIL: the 0028 rollback left something behind"; exit 1; }
echo "ok - the 0028 rollback removes the table, trigger, functions and prune job"
run_quiet_notices "0028 (after its rollback)" "$repo/supabase/migrations/0028_usage_hours.sql"
run_quiet_notices "0028 tests (after its rollback and a re-apply)" "$here/0028_usage_test.sql"
# 0029 drops two leftovers production still had: 0022's clear-by-time admin_clear_error_group (0023 drops it, so
# this tree never has it) and the hand-made tree import loader. Stand-ins first, then 0029 twice (re-runnable).
# Tower's admin_clear_error_group(text, text, bigint[]) must survive.
q1 "create function public.admin_clear_error_group(app text, message text, until timestamptz) returns integer language sql as 'select 0';
    create function public.tmp_import_tree_peaks(p_token text, p_rows jsonb) returns integer language sql as 'select 0';" >/dev/null
[ "$(q1 "select count(*) from kova_private.unreviewed_routines() where routine in ('public.admin_clear_error_group(text,text,timestamp with time zone)', 'public.tmp_import_tree_peaks(text,jsonb)')")" = 2 ] \
    || { echo "FAIL: the 0029 stand-ins are not reported for review"; exit 1; }
run_quiet_notices "0029 (drop leftovers)" "$repo/supabase/migrations/0029_drop_leftovers.sql"
run_quiet_notices "0029 (second run)" "$repo/supabase/migrations/0029_drop_leftovers.sql"
[ "$(q1 "select to_regprocedure('public.admin_clear_error_group(text,text,timestamptz)') is null and to_regprocedure('public.tmp_import_tree_peaks(text,jsonb)') is null
          and to_regprocedure('public.admin_clear_error_group(text,text,bigint[])') is not null")" = t ] \
    || { echo "FAIL: 0029 left a leftover or removed Tower's clear function"; exit 1; }
[ "$(q1 "select count(*) from kova_private.unreviewed_routines() where routine ~ '^public\.(admin_clear_error_group|tmp_import_tree_peaks)\('")" = 0 ] \
    || { echo "FAIL: a 0029 leftover is still waiting for review"; exit 1; }
echo "ok - 0029 drops both leftovers and keeps Tower's clear function"
# 0030: reporter_count appended to 0027's traffic view. What 0027 left (definition, ACL, comment, triggers) is
# recorded first: 0030 must keep the ACL and triggers, and its rollback must restore all four exactly.
view_state() { q1 "select md5(pg_get_viewdef('public.traffic_reports'::regclass)) || ' ' || c.relacl::text || ' ' || coalesce(obj_description(c.oid, 'pg_class'), '')
                     || ' ' || coalesce((select string_agg(tgname || ':' || tgfoid::regproc::text || ':' || tgtype, ',' order by tgname) from pg_trigger where tgrelid = c.oid and not tgisinternal), '')
                     || ' ' || array_to_string(c.reloptions, ',')
                   from pg_class c where c.oid = 'public.traffic_reports'::regclass"; }
view_acl_triggers() { q1 "select c.relacl::text || ' ' || (select string_agg(tgname || ':' || tgfoid::regproc::text || ':' || tgtype, ',' order by tgname) from pg_trigger where tgrelid = c.oid and not tgisinternal and tgname in ('traffic_reports_insert', 'traffic_reports_delete'))
                   from pg_class c where c.oid = 'public.traffic_reports'::regclass"; }
has_count() { q1 "select count(*) from pg_attribute where attrelid = 'public.traffic_reports'::regclass and attname = 'reporter_count' and not attisdropped"; }
view_0027="$(view_state)"
acl_0027="$(view_acl_triggers)"
run_quiet_notices "0030 (reporter count)" "$repo/supabase/migrations/0030_traffic_reporter_count.sql"
[ "$(view_acl_triggers)" = "$acl_0027" ] || { echo "FAIL: 0030 changed the traffic view's grants or triggers"; exit 1; }
echo "ok - 0030 keeps the traffic view's ACL and 0027's INSTEAD OF triggers exactly"
run_quiet_notices "0030 tests" "$here/0030_reporter_count_test.sql"
view_0030="$(view_state)"
run_quiet_notices "0030 (second run)" "$repo/supabase/migrations/0030_traffic_reporter_count.sql"
[ "$(view_state)" = "$view_0030" ] || { echo "FAIL: re-running 0030 changed the view"; exit 1; }
# 0027 re-run over 0030: CREATE OR REPLACE VIEW cannot drop reporter_count, so 0027 rebuilds its own view from
# scratch (fail closed: never keeps a definition it did not write) and warns that 0030 must be re-run.
prep "$repo/supabase/migrations/0027_security_hardening.sql"
PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1 || { cat "$work/out"; echo "FAIL: 0027 does not re-run over 0030"; exit 1; }
grep -q "without 0030's reporter_count: re-run 0030_traffic_reporter_count.sql now" "$work/out" || { cat "$work/out"; echo "FAIL: 0027 over 0030 did not warn that 0030 must be re-run"; exit 1; }
[ "$(has_count)" = 0 ] && [ "$(view_state)" = "$view_0027" ] || { echo "FAIL: 0027 re-run over 0030 did not rebuild 0027's view exactly"; exit 1; }
echo "ok - 0027 re-run over 0030 rebuilds 0027's view byte for byte (definition, ACL, comment, triggers, options) and says to re-run 0030"
run_quiet_notices "0027 tests (re-run over 0030)" "$here/0027_security_test.sql"
run_quiet_notices "0030 (after 0027 re-ran)" "$repo/supabase/migrations/0030_traffic_reporter_count.sql"
[ "$(view_state)" = "$view_0030" ] || { echo "FAIL: 0030 after a 0027 re-run differs from the first apply"; exit 1; }
run_quiet_notices "0030 tests (after 0027 re-ran and 0030 again)" "$here/0030_reporter_count_test.sql"
run_quiet_notices "sync contract: older schema, then 0027" "$here/0027_sync_contract_test.sql"
run_quiet_notices "0027 (second run)" "$repo/supabase/migrations/0027_security_hardening.sql"
[ "$(q1 "select to_regprocedure('public.admin_clear_error_group(text,text,timestamptz)') is null and to_regprocedure('public.tmp_import_tree_peaks(text,jsonb)') is null")" = t ] \
    || { echo "FAIL: re-running 0027 brought back a leftover 0029 dropped"; exit 1; }
if grep -q 'Dropped FOR ALL policy' "$work/out"; then echo "FAIL: a re-run warned about a FOR ALL policy again"; exit 1; fi
run_quiet_notices "0027 tests" "$here/0027_security_test.sql"
# Sync order 3: 0027, then the iOS schema. Same function, same single trigger.
own_src="$(newest_wins_src)"
run "iOS schema: sync newest-wins (after 0027)" "$here/fixtures/ios_sync_newest_wins.sql"
run_quiet_notices "sync contract: 0027, then the iOS schema" "$here/0027_sync_contract_test.sql"
[ "$(newest_wins_src)" = "$own_src" ] || { echo "FAIL: 0027's newest-wins trigger differs from the iOS one"; exit 1; }
echo "ok - 0027's newest-wins trigger is the iOS one"
# Sync order 4: what the reviewed revision left over the iOS schema, both triggers (the clamp running after
# newest-wins and rewriting its validated time). 0027 must remove the clamp.
run "earlier 0027 revision's clamp beside newest-wins" "$here/fixtures/earlier_0027_sync_touch.sql"
[ "$(q1 "select count(*) from pg_trigger where tgrelid = 'public.sync_snapshots'::regclass and tgname in ('sync_snapshots_touch', 'sync_snapshots_newest_wins')")" = 2 ] \
    || { echo "FAIL: the fixture did not recreate both triggers"; exit 1; }
run_quiet_notices "0027 over the clamp and newest-wins" "$repo/supabase/migrations/0027_security_hardening.sql"
run_quiet_notices "sync contract: iOS schema and the old clamp, then 0027" "$here/0027_sync_contract_test.sql"
# The 0027 re-runs above rebuilt 0027's view; re-apply 0030 as the runbook says, and test it there.
run_quiet_notices "0030 (after the later 0027 re-runs)" "$repo/supabase/migrations/0030_traffic_reporter_count.sql"
[ "$(view_state)" = "$view_0030" ] || { echo "FAIL: 0030 after the later 0027 re-runs differs from the first apply"; exit 1; }
run_quiet_notices "0030 tests (0027 re-runs, iOS sync schema, old clamp, then 0030)" "$here/0030_reporter_count_test.sql"
# 0031 (Config v2) on top; rolled back again before 0027's rollback below.
block_0031
[ "$(view_state)" = "$view_0030" ] || { echo "FAIL: the 0031 block (0027 and 0030 re-runs) changed the traffic view"; exit 1; }
if [ -f "$repo/supabase/rollback/0027_security_hardening_rollback.sql" ]; then
    # 0027's rollback refuses while 0030 is applied (0008's view cannot drop reporter_count) and changes nothing.
    prep "$repo/supabase/rollback/0027_security_hardening_rollback.sql"
    if psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1; then echo "FAIL: the 0027 rollback ran with 0030 applied"; exit 1; fi
    grep -q "Roll back 0030 first" "$work/out" || { cat "$work/out"; echo "FAIL: the 0027 rollback failed for another reason"; exit 1; }
    [ "$(view_state)" = "$view_0030" ] && [ "$(q1 "select count(*) from pg_trigger where tgname = 'hold_hidden_report'")" = 1 ] \
        || { echo "FAIL: the refused 0027 rollback changed something"; exit 1; }
    echo "ok - the 0027 rollback refuses while 0030 is applied, names 0030's rollback, and changes nothing"
    run_quiet_notices "0030 rollback" "$repo/supabase/rollback/0030_traffic_reporter_count_rollback.sql"
    [ "$(has_count)" = 0 ] && [ "$(view_state)" = "$view_0027" ] \
      && [ "$(q1 "select to_regclass('kova_private.traffic_reports_kind_cell_idx') is null and to_regprocedure('kova_private.traffic_reports_insert_count()') is null")" = t ] \
        || { echo "FAIL: the 0030 rollback did not restore 0027's view exactly (definition, ACL, comment, triggers, options) or left its index or function"; exit 1; }
    run_quiet_notices "0030 rollback (second run)" "$repo/supabase/rollback/0030_traffic_reporter_count_rollback.sql"
    [ "$(view_state)" = "$view_0027" ] || { echo "FAIL: re-running the 0030 rollback changed the view"; exit 1; }
    echo "ok - the 0030 rollback restores 0027's traffic view exactly and drops its index and function (re-runnable)"
    run_quiet_notices "0027 tests (after the 0030 rollback)" "$here/0027_security_test.sql"
    run_quiet_notices "0030 (after its rollback)" "$repo/supabase/migrations/0030_traffic_reporter_count.sql"
    [ "$(view_state)" = "$view_0030" ] || { echo "FAIL: 0030 re-applied over its rollback differs from the first apply"; exit 1; }
    run_quiet_notices "0030 tests (after its rollback and a re-apply)" "$here/0030_reporter_count_test.sql"
    run_quiet_notices "0030 rollback (before 0027's)" "$repo/supabase/rollback/0030_traffic_reporter_count_rollback.sql"
    run_quiet_notices "0031 rollback (before 0027's)" "$repo/supabase/rollback/0031_app_config_v2_rollback.sql"
    [ "$(gone_0031)" = t ] || { echo "FAIL: the 0031 rollback left something behind"; exit 1; }
    run_quiet_notices "0027 rollback" "$repo/supabase/rollback/0027_security_hardening_rollback.sql"
    run_quiet_notices "rollback checks" "$here/0027_rollback_test.sql"
    run "approvals as an earlier 0027 revision left them" "$here/fixtures/earlier_0027_mfa_approvals.sql"
    run_quiet_notices "0027 (after rollback)" "$repo/supabase/migrations/0027_security_hardening.sql"
    [ "$(q1 "select value from kova_private.settings where key = 'require_admin_mfa'")" = true ] \
        || { echo "FAIL: stale unconfirmed approvals switched two-factor off"; exit 1; }
    [ "$(q1 "select count(*) from kova_private.admin_mfa_approvals where factor_id in ('00000000-0000-0000-0000-00000000e0a2', '00000000-0000-0000-0000-00000000e0a3')")" = 0 ] \
        || { echo "FAIL: stale approvals were kept"; exit 1; }
    echo "ok - stale approvals are dropped and never switch two-factor off"
    # Every owner's active approval unconfirmed: the migration stops and changes nothing.
    owner="$(q1 "select user_id from public.admin_users where role = 'owner' order by user_id limit 1")"
    q1 "delete from public.admin_users where role = 'owner' and user_id <> '$owner';" >/dev/null 2>&1 || true
    q1 "insert into auth.mfa_factors (id, user_id, friendly_name, status) values ('00000000-0000-0000-0000-00000000e0f1', '$owner', 'owner phone', 'verified');
        insert into kova_private.admin_mfa_approvals (factor_id, user_id) values ('00000000-0000-0000-0000-00000000e0f1', '$owner');
        insert into auth.users (id, email, created_at) values ('00000000-0000-0000-0000-00000000e0e1', 'upgrade-editor@kova.test', now() - interval '9 days');
        insert into public.admin_users (user_id, role) values ('00000000-0000-0000-0000-00000000e0e1', 'editor');
        insert into auth.mfa_factors (id, user_id, friendly_name, status) values ('00000000-0000-0000-0000-00000000e0f2', '00000000-0000-0000-0000-00000000e0e1', 'editor phone', 'verified');
        insert into kova_private.admin_mfa_approvals (factor_id, user_id) values ('00000000-0000-0000-0000-00000000e0f2', '00000000-0000-0000-0000-00000000e0e1');" >/dev/null
    prep "$repo/supabase/migrations/0027_security_hardening.sql"
    if PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1; then
        echo "FAIL: 0027 applied although it would lock every owner out"; exit 1
    fi
    grep -q "would lock all owners out" "$work/out" || { cat "$work/out"; exit 1; }
    [ "$(q1 "select value from kova_private.settings where key = 'require_admin_mfa'")" = true ] \
      && [ "$(q1 "select count(*) from kova_private.admin_mfa_approvals where confirmed_at is null and factor_id in ('00000000-0000-0000-0000-00000000e0f1', '00000000-0000-0000-0000-00000000e0f2')")" = 2 ] \
        || { echo "FAIL: the stopped migration changed something"; exit 1; }
    echo "ok - applying over unconfirmed owner approvals stops with the break-glass hint and changes nothing"
    # A disabled (banned) owner with a confirmed approval never counts as the owner who keeps access.
    q1 "insert into auth.users (id, email, created_at, banned_until) values ('00000000-0000-0000-0000-00000000e0b1', 'banned-owner@kova.test', now() - interval '90 days', now() + interval '10 years');
        insert into public.admin_users (user_id, role) values ('00000000-0000-0000-0000-00000000e0b1', 'owner');
        insert into auth.mfa_factors (id, user_id, friendly_name, status) values ('00000000-0000-0000-0000-00000000e0f3', '00000000-0000-0000-0000-00000000e0b1', 'banned phone', 'verified');
        insert into kova_private.admin_mfa_approvals (factor_id, user_id, confirmed_at) values ('00000000-0000-0000-0000-00000000e0f3', '00000000-0000-0000-0000-00000000e0b1', now());" >/dev/null
    if PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1; then
        echo "FAIL: 0027 applied with only a disabled owner holding a confirmed approval"; exit 1
    fi
    grep -q "would lock all owners out" "$work/out" || { cat "$work/out"; exit 1; }
    echo "ok - a disabled owner's confirmed approval does not count: applying still stops"
    q1 "delete from auth.mfa_factors where id = '00000000-0000-0000-0000-00000000e0f3';
        delete from kova_private.admin_mfa_approvals where factor_id = '00000000-0000-0000-0000-00000000e0f3';
        delete from public.admin_users where user_id = '00000000-0000-0000-0000-00000000e0b1';
        delete from auth.users where id = '00000000-0000-0000-0000-00000000e0b1';" >/dev/null
    # A revision that predates confirmed_at: applying stops, and the stop rolls the new column back too.
    q1 "alter table kova_private.admin_mfa_approvals drop column confirmed_at;" >/dev/null
    if PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1; then
        echo "FAIL: 0027 applied over a pre-confirmed_at revision although it would lock every owner out"; exit 1
    fi
    grep -q "would lock all owners out" "$work/out" || { cat "$work/out"; exit 1; }
    [ "$(q1 "select count(*) from information_schema.columns where table_schema = 'kova_private' and table_name = 'admin_mfa_approvals' and column_name = 'confirmed_at'")" = 0 ] \
        || { echo "FAIL: the stopped migration left confirmed_at behind"; exit 1; }
    echo "ok - over a revision without confirmed_at, applying stops and leaves the table as it was"
    # Break-glass A, running the runbook's own SQL (read from docs/security-migration.md, placeholders filled in):
    # add the column if missing, then insert-or-confirm each of the owner's authenticators. The owner also has
    # a second verified authenticator with no approval row at all, so the insert path runs as well as the
    # on-conflict path. Then 0027 applies; two-factor stays required and the editor is named for re-approval.
    doc="$repo/docs/security-migration.md"
    add_column="$(grep -o '`alter table kova_private.admin_mfa_approvals add column if not exists confirmed_at timestamptz;`' "$doc" | tr -d '`')"
    confirm="$(grep -o '`insert into kova_private.admin_mfa_approvals (factor_id, user_id, approved_by, confirmed_at) values .*on conflict (factor_id) do update set confirmed_at = now();`' "$doc" | tr -d '`')"
    [ -n "$add_column" ] && [ -n "$confirm" ] || { echo "FAIL: break-glass A SQL not found in the runbook"; exit 1; }
    q1 "insert into auth.mfa_factors (id, user_id, friendly_name, status) values ('00000000-0000-0000-0000-00000000e0f4', '$owner', 'owner second phone', 'verified');" >/dev/null
    q1 "$add_column" >/dev/null
    for factor in 00000000-0000-0000-0000-00000000e0f1 00000000-0000-0000-0000-00000000e0f4; do
        q1 "$(echo "$confirm" | sed -e "s/<factor id>/$factor/g" -e "s/<your user id>/$owner/g")" >/dev/null
    done
    [ "$(q1 "select count(*) from kova_private.admin_mfa_approvals where user_id = '$owner' and approved_by = '$owner' and confirmed_at is not null and factor_id = '00000000-0000-0000-0000-00000000e0f4'")" = 1 ] \
      && [ "$(q1 "select count(*) from kova_private.admin_mfa_approvals where factor_id = '00000000-0000-0000-0000-00000000e0f1' and confirmed_at is not null")" = 1 ] \
        || { echo "FAIL: the runbook's break-glass SQL did not approve and confirm both authenticators"; exit 1; }
    PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1 || { cat "$work/out"; exit 1; }
    grep -q "00000000-0000-0000-0000-00000000e0e1" "$work/out" && [ "$(q1 "select value from kova_private.settings where key = 'require_admin_mfa'")" = true ] \
        || { cat "$work/out"; echo "FAIL: break-glass re-apply"; exit 1; }
    echo "ok - after the break-glass steps 0027 applies, two-factor stays required, and admins to re-approve are named"
    # A revision from before approvals existed (rounds 1-2): two-factor required, owners with verified factors,
    # no approval rows at all. Applying must stop, not exit 0 with every owner locked out.
    q1 "delete from kova_private.admin_mfa_approvals;" >/dev/null
    if PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1; then
        echo "FAIL: 0027 applied with two-factor required and no approvals, locking every owner out"; exit 1
    fi
    grep -q "would lock all owners out" "$work/out" || { cat "$work/out"; exit 1; }
    [ "$(q1 "select count(*) from kova_private.admin_mfa_approvals")" = 0 ] && [ "$(q1 "select value from kova_private.settings where key = 'require_admin_mfa'")" = true ] \
        || { echo "FAIL: the stopped migration changed something"; exit 1; }
    echo "ok - with two-factor required and no approvals at all, applying stops and changes nothing"
    # The other documented break-glass: the owner switches two-factor off themselves, applies, then approves
    # authenticators and requires two-factor again in Tower.
    q1 "update kova_private.settings set value = 'false' where key = 'require_admin_mfa';" >/dev/null
    PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -f "$work/current.sql" >"$work/out" 2>&1 || { cat "$work/out"; exit 1; }
    [ "$(q1 "select value from kova_private.settings where key = 'require_admin_mfa'")" = false ] \
        || { echo "FAIL: applying switched two-factor back on by itself"; exit 1; }
    echo "ok - after the owner switches two-factor off themselves, 0027 applies and leaves it off"
    q1 "delete from auth.mfa_factors where id in ('00000000-0000-0000-0000-00000000e0f1', '00000000-0000-0000-0000-00000000e0f2', '00000000-0000-0000-0000-00000000e0f4');
        delete from public.admin_users where user_id = '00000000-0000-0000-0000-00000000e0e1';
        delete from auth.users where id = '00000000-0000-0000-0000-00000000e0e1';
        delete from kova_private.admin_mfa_approvals where factor_id in ('00000000-0000-0000-0000-00000000e0f1', '00000000-0000-0000-0000-00000000e0f2');
        update kova_private.settings set value = 'false' where key = 'require_admin_mfa';" >/dev/null
    run_quiet_notices "0027 tests (after rollback and re-apply)" "$here/0027_security_test.sql"
    run_quiet_notices "sync contract (after rollback and re-apply)" "$here/0027_sync_contract_test.sql"
fi
echo "== staging checks parse (results only meaningful on staging)"
psql -X -q -v ON_ERROR_STOP=1 -f "$repo/supabase/staging/checks.sql" >/dev/null
bash -n "$repo/supabase/staging/smoke.sh"
# macOS's bash 3.2 parses a $( ) only when it runs it, so `bash -n` misses a case pattern's `)` closing one early.
# Also the layout where a line ends in `$(` and the next line starts with `case`.
if grep -nE '\$\((.*[^A-Za-z_])?case[[:space:]].*[[:space:]]in([[:space:]]|$)' "$repo/supabase/staging/smoke.sh" \
   || awk '/\$\([[:space:]]*$/ { open = NR; next } open && NR == open + 1 && /^[[:space:]]*case[[:space:]]/ { print FILENAME ":" NR ": " $0; bad = 1 } { open = 0 } END { exit !bad }' "$repo/supabase/staging/smoke.sh"; then
    echo "FAIL: smoke.sh has a case inside \$( ), which macOS's bash 3.2 cannot parse"; exit 1
fi
echo "ok - smoke.sh parses, with no case inside \$( ) (macOS bash 3.2)"
races
echo "All database tests passed."
