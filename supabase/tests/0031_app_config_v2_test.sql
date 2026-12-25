-- Tests for migration 0031 (app controls Config v2). Run by supabase/tests/run.sh after 0031, with
-- KOVA_V2_CASES set to the contents of fixtures/config_v2_cases.json (the cases tests/config-v2.test.mjs runs
-- through Tower's checks). One transaction, rolled back, so it can run again.
\set ON_ERROR_STOP 1
\getenv v2cases KOVA_V2_CASES
\o /dev/null
begin;
set local timezone = 'UTC';

create schema test;
grant usage on schema test to anon, authenticated, service_role;
create table test.results (n serial primary key, ok boolean not null, msg text not null);
grant all on test.results to anon, authenticated, service_role;
grant usage on sequence test.results_n_seq to anon, authenticated, service_role;
create function test.as_(who text) returns void language plpgsql as $$
begin
    execute 'reset role';
    perform set_config('request.headers', json_build_object('cf-connecting-ip', '203.0.113.31')::text, true);
    if who = 'postgres' then
        perform set_config('request.jwt.claims', '', true);
    elsif who in ('anon', 'service_role') then
        perform set_config('request.jwt.claims', json_build_object('role', who)::text, true);
        execute format('set local role %I', who);
    else
        insert into auth.sessions (id, user_id, aal) values (md5(who || ':session')::uuid, who::uuid, 'aal1')
        on conflict (id) do update set aal = excluded.aal;
        perform set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated', 'aal', 'aal1',
                                                                  'session_id', md5(who || ':session')::uuid)::text, true);
        execute 'set local role authenticated';
    end if;
end $$;
create function test.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
    insert into test.results (ok, msg) values (coalesce(cond, false), msg);
    if not coalesce(cond, false) then raise warning 'FAIL: %', msg; end if;
end $$;
create function test.err(stmt text, code text, msg text, pattern text default null) returns void language plpgsql as $$
begin
    execute stmt;
    perform test.ok(false, msg || ' (no error)');
exception when others then
    perform test.ok(sqlstate = code and (pattern is null or sqlerrm ~ pattern), msg || ' (got ' || sqlstate || ': ' || sqlerrm || ')');
end $$;
-- Rows an UPDATE changed, for checking that RLS refused it silently.
create function test.rows(stmt text) returns integer language plpgsql as $$
declare n integer; begin execute stmt; get diagnostics n = row_count; return n; end $$;
grant execute on all functions in schema test to anon, authenticated, service_role;
-- Read-outs that bypass RLS, for checks made while acting as an API role.
create function test.value(k text) returns jsonb language sql security definer set search_path = ''
as $$ select value from public.app_config where key = k $$;
create function test.revisions(k text) returns bigint language sql security definer set search_path = ''
as $$ select count(*) from public.app_config_revisions where key = k $$;
create function test.last_rev(k text) returns public.app_config_revisions language sql security definer set search_path = ''
as $$ select * from public.app_config_revisions where key = k order by id desc limit 1 $$;
grant execute on function test.value(text), test.revisions(text), test.last_rev(text) to anon, authenticated, service_role;

update kova_private.settings set value = 'false' where key = 'require_admin_mfa';
insert into auth.users (id, email, created_at) values
    ('00000000-0000-0000-0000-000000003101', 'v2-owner@kova.test', now() - interval '30 days'),
    ('00000000-0000-0000-0000-000000003102', 'v2-editor@kova.test', now() - interval '30 days'),
    ('00000000-0000-0000-0000-000000003103', 'v2-viewer@kova.test', now() - interval '30 days'),
    ('00000000-0000-0000-0000-000000003104', 'v2-user@kova.test', now() - interval '30 days');
insert into public.admin_users (user_id, role) values
    ('00000000-0000-0000-0000-000000003101', 'owner'),
    ('00000000-0000-0000-0000-000000003102', 'editor'),
    ('00000000-0000-0000-0000-000000003103', 'viewer');
-- The tests set the v2 rows from known values (a re-run of this file over a database where run.sh changed them).
select test.as_('postgres');
update public.app_config set value = '{"schema": 1, "rules": []}' where key = 'rules_v2';
update public.app_config set value = '{}' where key = 'endpoints';
update public.app_config set value = '{"ios": null, "android": null, "message": "Please update Kova Maps to keep using it."}' where key = 'min_build';
update public.app_config set value = '{"ios": null, "android": null, "message": "A new version of Kova Maps is available."}' where key = 'latest_build';

-- =====================================================================================================
-- 1. Objects, grants, policies
-- =====================================================================================================
select test.ok((select relrowsecurity from pg_class where oid = 'public.app_config_revisions'::regclass), 'revisions have RLS on');
select test.ok(not has_table_privilege('anon', 'public.app_config_revisions', 'select')
               and not has_table_privilege('anon', 'public.app_config_revisions', 'insert'), 'anon has no privilege on revisions');
select test.ok(has_table_privilege('authenticated', 'public.app_config_revisions', 'select')
               and not has_table_privilege('authenticated', 'public.app_config_revisions', 'insert')
               and not has_table_privilege('authenticated', 'public.app_config_revisions', 'update')
               and not has_table_privilege('authenticated', 'public.app_config_revisions', 'delete')
               and not has_table_privilege('authenticated', 'public.app_config_revisions', 'truncate'), 'signed-in roles may only select revisions (RLS decides which)');
select test.ok(has_table_privilege('service_role', 'public.app_config_revisions', 'select')
               and not has_table_privilege('service_role', 'public.app_config_revisions', 'insert')
               and not has_table_privilege('service_role', 'public.app_config_revisions', 'update')
               and not has_table_privilege('service_role', 'public.app_config_revisions', 'delete'), 'the service role may only select revisions');
select test.ok(not has_sequence_privilege('authenticated', pg_get_serial_sequence('public.app_config_revisions', 'id'), 'usage')
               and not has_sequence_privilege('anon', pg_get_serial_sequence('public.app_config_revisions', 'id'), 'usage'), 'API roles cannot use the revision id sequence');
select test.ok((select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename = 'app_config_revisions')
               = array['Admins read config revisions'], 'one policy on revisions: admins read');
select test.ok(has_function_privilege('authenticated', 'public.admin_config_rollback(bigint,text,bigint)', 'execute')
               and not has_function_privilege('anon', 'public.admin_config_rollback(bigint,text,bigint)', 'execute'), 'rollback: authenticated may call it, anon may not');
select test.ok(exists (select 1 from kova_private.api_grants() where sig = 'public.admin_config_rollback(bigint,text,bigint)' and grantees = 'authenticated')
               and not exists (select 1 from kova_private.unreviewed_routines() where routine like '%config%'), 'rollback is on 0027''s reviewed list; nothing of 0031 awaits review');
select test.ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                            where n.nspname = 'kova_private' and (p.proname like 'config_v2_%' or p.proname like 'app_config_%')
                              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
               '0031''s helpers are not executable by the API roles');
select test.ok((select array_agg(tgname::text order by tgname) from pg_trigger where tgrelid = 'public.app_config'::regclass and not tgisinternal)
               = array['admin_audit', 'app_config_builds_only_up', 'app_config_revision', 'app_config_v2_check', 'touch'], 'app_config triggers: the old three plus 0031''s two');
select test.ok((select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename = 'app_config')
               = array['Admins write app config', 'Anyone reads app config'], 'app_config policies unchanged');
select test.ok(not has_column_privilege('anon', 'public.app_config', 'description', 'select') and has_column_privilege('anon', 'public.app_config', 'value', 'select'),
               'anon still reads only key and value of app_config');

-- =====================================================================================================
-- 2. Seeded rows are inert and public
-- =====================================================================================================
select test.ok((select count(*) from public.app_config where key in ('rules_v2', 'endpoints', 'min_build', 'latest_build')) = 4, 'the four v2 rows exist');
select test.ok(test.value('rules_v2') = '{"schema": 1, "rules": []}' and test.value('endpoints') = '{}'
               and test.value('min_build') - 'message' = '{"ios": null, "android": null}' and test.value('latest_build') - 'message' = '{"ios": null, "android": null}',
               'seeded v2 rows: no rules, no endpoints, no gates');
select test.ok((select bool_and(kova_private.app_config_v2_error(key, value, test.value('features')) is null) from public.app_config
                 where key in ('rules_v2', 'endpoints', 'min_build', 'latest_build')), 'seeded v2 rows pass their own checks');
select test.ok((select bool_and(description is not null) from public.app_config where key in ('rules_v2', 'endpoints', 'min_build', 'latest_build')), 'v2 rows carry a description for Tower');
select test.as_('anon');
select test.ok((select count(*) from public.app_config where key in ('rules_v2', 'endpoints', 'min_build', 'latest_build')) = 4, 'anon reads the v2 rows (key, value)');
select test.err($$select * from public.app_config_revisions$$, '42501', 'anon cannot read revisions');
select test.err($$update public.app_config set value = '{}' where key = 'endpoints'$$, '42501', 'anon cannot write app_config');
select test.err($$select public.admin_config_rollback(1)$$, '42501', 'anon cannot call the rollback');

-- =====================================================================================================
-- 3. Shape checks: the shared cases (same as Tower's js/config-v2.js), straight through the checker
-- =====================================================================================================
select test.as_('postgres');
create temp table cases as select (c->>'key') as key, c->'value' as value, c->'previous' as previous, (c->>'valid')::boolean as valid, c->>'note' as note
                            from jsonb_array_elements((:'v2cases')::jsonb->'cases') c;
select test.ok((select count(*) from cases) >= 100, 'the shared cases were loaded');
select test.ok(kova_private.app_config_v2_error(c.key, c.value, (:'v2cases')::jsonb->'features', c.previous) is null = c.valid,
               format('%s: %s (%s; got %s)', c.key, c.note, case when c.valid then 'valid' else 'invalid' end,
                      coalesce(kova_private.app_config_v2_error(c.key, c.value, (:'v2cases')::jsonb->'features', c.previous), 'valid')))
  from cases c;
select test.ok(kova_private.app_config_v2_error('rules_v2', '{"schema": 1.0, "rules": []}', '{}') = 'rules_v2.schema must be 1'
               and kova_private.app_config_v2_error('rules_v2', '{"schema": "1", "rules": []}', '{}') = 'rules_v2.schema must be 1',
               'schema must be the integer 1 exactly (not 1.0, which strict decoders refuse)');
select test.ok(kova_private.app_config_v2_error('rules_v2', jsonb_build_object('schema', 1, 'rules',
                   (select jsonb_agg('{"key": "features.carplay", "value": false}'::jsonb) from generate_series(1, 200))), '{"carplay": true}') is null,
               '200 rules are allowed');
select test.ok(kova_private.app_config_v2_error('rules_v2', jsonb_build_object('schema', 1, 'rules',
                   (select jsonb_agg('{"key": "features.carplay", "value": false}'::jsonb) from generate_series(1, 201))), '{"carplay": true}') ~ 'at most 200',
               '201 rules are refused');
select test.ok(kova_private.app_config_v2_error('rules_v2', '{"schema": 1, "rules": [{"key": "features.carplay", "value": false}]}', null) ~ 'features control',
               'without a features row no features.* rule passes');
select test.ok(kova_private.app_config_build_pair_error('{"ios": 90}', '{"ios": 89}') ~ '^min_build.ios \(90\) is above latest_build.ios \(89\)'
               and kova_private.app_config_build_pair_error('{"ios": 90, "android": 3}', '{"ios": 90, "android": 4}') is null
               and kova_private.app_config_build_pair_error('{"ios": 90}', '{"ios": null, "android": 2}') ~ '^min_build.ios \(90\) needs latest_build.ios'
               and kova_private.app_config_build_pair_error('{"ios": null}', '{}') is null
               and kova_private.app_config_build_pair_error('{"ios": 90}', '{"ios": 89}', 'latest_build') ~ 'lower min_build first$'
               and kova_private.app_config_build_pair_error('{"ios": 90}', '{}', 'latest_build') ~ 'clear min_build first$'
               and kova_private.app_config_build_pair_error('{"ios": 90}', '{}') ~ 'set latest_build first$'
               and kova_private.app_config_build_pair_error('{"android": 5}', '{"android": 4}') ~ 'android', 'build pair checks match Tower''s');

-- =====================================================================================================
-- 4. Saving through Tower's path (REST update as each role)
-- =====================================================================================================
select test.revisions('endpoints') as endpoint_revs \gset
select test.as_('00000000-0000-0000-0000-000000003102');  -- editor
select test.ok(test.rows($$update public.app_config set value = '{"schema": 1, "rules": [{"key": "features.carplay_b17", "platform": "ios", "min_build": 88, "max_build": 88, "value": false, "note": "b88"}]}' where key = 'rules_v2'$$) = 1,
               'an editor saves a valid rule');
select test.ok((test.last_rev('rules_v2')).op = 'changed' and (test.last_rev('rules_v2')).previous_value = '{"schema": 1, "rules": []}'
               and (test.last_rev('rules_v2')).new_value->'rules'->0->>'note' = 'b88'
               and (test.last_rev('rules_v2')).changed_by = '00000000-0000-0000-0000-000000003102'
               and (test.last_rev('rules_v2')).changed_via = 'authenticated'
               and (test.last_rev('rules_v2')).changed_at = now() and (test.last_rev('rules_v2')).rollback_of is null,
               'the save wrote a revision: who (account and role), when, previous and new value');
select (test.last_rev('rules_v2')).id as first_save \gset
select test.as_('postgres');
select test.ok(exists (select 1 from public.admin_audit_log where action = 'config_changed' and target_type = 'config' and target_id = 'rules_v2'
                        and actor = '00000000-0000-0000-0000-000000003102' and at = now()), 'the audit log still records the save (same actor and time)');
select test.as_('00000000-0000-0000-0000-000000003102');
select test.err($$update public.app_config set value = '{"schema": 1, "rules": [{"key": "features.carplay_b17", "value": false, "min_build": 88}]}' where key = 'rules_v2'$$,
                '22023', 'a rule with build bounds but no platform is refused', 'need a platform');
select test.err($$update public.app_config set value = '{"schema": 1, "rules": [{"key": "features.nope", "value": false}]}' where key = 'rules_v2'$$,
                '22023', 'a rule naming a feature not in the features control is refused', 'features.nope is not a switch');
select test.err($$update public.app_config set value = '{"google_proxy": "https://evil.example/x"}' where key = 'endpoints'$$,
                '22023', 'an endpoint off the allowlist is refused', 'allowed hosts');
select test.err($$update public.app_config set value = '[]' where key = 'rules_v2'$$, '22023', 'rules_v2 as a list is refused');
select test.ok(test.value('rules_v2')->'rules'->0->>'note' = 'b88' and test.revisions('endpoints') = :endpoint_revs, 'refused saves change nothing and write no revision');
select (test.last_rev('rules_v2')).id as rules_rev \gset
select test.rows($$update public.app_config set description = 'Edited' where key = 'rules_v2'$$);
select test.ok((test.last_rev('rules_v2')).id = :rules_rev and (select description from public.app_config where key = 'rules_v2') = 'Edited',
               'a write that leaves the value alone adds no revision');
select test.rows($$update public.app_config set value = value where key = 'endpoints'$$);
select test.ok(test.revisions('endpoints') = :endpoint_revs, 'saving an unchanged value adds no revision');
select test.err($$update public.app_config set key = 'rules_v3' where key = 'rules_v2'$$, '22023', 'a control''s key cannot be changed');
-- Removing a feature switch a stored rule names does not make rules_v2 unsaveable: stored rules are kept,
-- a new rule naming it is refused.
select test.as_('postgres');
update public.app_config set value = value || '{"zz_gone": true}' where key = 'features';
select test.as_('00000000-0000-0000-0000-000000003102');
select test.ok(test.rows($$update public.app_config set value = jsonb_set(value, '{rules}', value->'rules' || '[{"key": "features.zz_gone", "value": false}]') where key = 'rules_v2'$$) = 1, 'a rule on zz_gone is saved');
select test.ok(test.rows($$update public.app_config set value = value - 'zz_gone' where key = 'features'$$) = 1, 'zz_gone is removed from features (v1 saves never consult rules)');
select test.ok(test.rows($$update public.app_config set value = jsonb_set(value, '{rules,0,note}', '"b88 crash"') where key = 'rules_v2'$$) = 1,
               'rules_v2 stays saveable: the stored zz_gone rule is kept while another rule changes');
select test.err($$update public.app_config set value = jsonb_set(value, '{rules}', value->'rules' || '[{"key": "features.zz_gone", "platform": "ios", "value": false}]') where key = 'rules_v2'$$,
                '22023', 'a new rule naming the removed switch is refused', 'zz_gone is not a switch');
select test.ok(test.rows($$update public.app_config set value = jsonb_set(value, '{rules}', (value->'rules') - 1) where key = 'rules_v2'$$) = 1
               and test.rows($$update public.app_config set value = jsonb_set(value, '{rules,0,note}', '"b88"') where key = 'rules_v2'$$) = 1, 'back to the one b88 rule');
-- v1 rows: recorded in the history, never checked by 0031.
select test.ok(test.rows($$update public.app_config set value = value || '{"transit": false}' where key = 'features'$$) = 1
               and (test.last_rev('features')).previous_value->'transit' = 'true' and (test.last_rev('features')).new_value->'transit' = 'false',
               'a v1 save (features) is recorded too');
select test.ok(test.rows($$update public.app_config set value = '"not an object"' where key = 'announcement'$$) = 1, 'v1 rows keep their old rules: any JSON is accepted, as before');
select test.as_('postgres');
select test.err($$update public.app_config set value = jsonb_set(value, '{ios,build}', '"1"') where key = 'released_versions'$$,
                '22023', 'the released_versions guard still refuses a lower build', 'only go up');
-- Viewers, signed-in non-admins and the service role.
select test.as_('00000000-0000-0000-0000-000000003103');
select test.ok(test.rows($$update public.app_config set value = '{}' where key = 'min_build'$$) = 0 and test.value('min_build') ? 'ios', 'a viewer''s save changes nothing (RLS)');
select test.ok((select count(*) from public.app_config_revisions) > 0, 'a viewer reads the history');
select test.err($$select public.admin_config_rollback((test.last_rev('rules_v2')).id)$$, '42501', 'a viewer cannot roll back', 'Editors and owners only');
select test.as_('00000000-0000-0000-0000-000000003104');
select test.ok(test.rows($$update public.app_config set value = '{}' where key = 'min_build'$$) = 0, 'a signed-in non-admin''s save changes nothing');
select test.ok((select count(*) from public.app_config_revisions) = 0, 'a signed-in non-admin reads no history');
select test.err($$select public.admin_config_rollback((test.last_rev('rules_v2')).id)$$, '42501', 'a signed-in non-admin cannot roll back');
select test.as_('service_role');
select test.ok((select count(*) from public.app_config_revisions) > 0, 'the service role reads the history');
update public.app_config set value = value || '{"message": "From the service role"}' where key = 'latest_build';
select test.ok((test.last_rev('latest_build')).changed_by is null and (test.last_rev('latest_build')).changed_via = 'service_role',
               'a service-role write is recorded as such');
select test.err($$insert into public.app_config_revisions (key, op, new_value) values ('x', 'added', '{}')$$, '42501', 'the service role cannot write history');

-- =====================================================================================================
-- 5. Build gates: min_build <= latest_build per platform
-- =====================================================================================================
select test.as_('00000000-0000-0000-0000-000000003102');
select test.ok(test.rows($$update public.app_config set value = value || '{"ios": 90, "android": 4}' where key = 'latest_build'$$) = 1, 'latest_build set');
select test.err($$update public.app_config set value = value || '{"ios": 91}' where key = 'min_build'$$, '22023', 'min_build above latest_build is refused',
                'min_build.ios \(91\) is above latest_build.ios \(90\)');
select test.ok(test.rows($$update public.app_config set value = value || '{"ios": 90, "android": 3}' where key = 'min_build'$$) = 1, 'min_build equal to latest_build is fine');
select test.err($$update public.app_config set value = value || '{"ios": 89}' where key = 'latest_build'$$, '22023', 'lowering latest_build below min_build is refused');
select test.err($$update public.app_config set value = value || '{"android": 2}' where key = 'latest_build'$$, '22023', 'checked per platform (Android)');
select test.err($$update public.app_config set value = value || '{"ios": "92"}' where key = 'latest_build'$$, '22023', 'a build number as text is refused');
select test.err($$update public.app_config set value = value || '{"web": 5}' where key = 'min_build'$$, '22023', 'web has no build gate');
select test.err($$update public.app_config set value = value || '{"ios": null}' where key = 'latest_build'$$, '22023',
                'clearing latest_build while a minimum is set is refused', 'needs latest_build.ios');
select test.ok(test.rows($$update public.app_config set value = value || '{"ios": 95}' where key = 'latest_build'$$) = 1
               and test.rows($$update public.app_config set value = value || '{"ios": 95}' where key = 'min_build'$$) = 1, 'raise latest_build, then min_build');
-- Deletes: never through the API for the v2 rows; latest_build never under a minimum, not even by the owner.
select test.err($$delete from public.app_config where key = 'rules_v2'$$, '42501', 'an editor cannot delete a v2 row', 'not deleted');
select test.err($$delete from public.app_config where key = 'latest_build'$$, '42501', 'nor latest_build');
select test.as_('postgres');
insert into public.app_config (key, value) values ('zz_v1_probe', '{}');
select test.err($$delete from public.app_config where key = 'latest_build'$$, '22023', 'the owner cannot delete latest_build while a minimum needs it', 'clear min_build first');
select test.ok(test.value('latest_build')->'ios' = '95', '... and it stays');
select test.as_('service_role');
select test.err($$delete from public.app_config where key = 'endpoints'$$, '42501', 'the service role cannot delete a v2 row');
select test.as_('00000000-0000-0000-0000-000000003102');
select test.ok(test.rows($$delete from public.app_config where key = 'zz_v1_probe'$$) = 1, 'v1 rows can still be deleted by an editor, as before');

-- =====================================================================================================
-- 6. Rollback
-- =====================================================================================================
select test.as_('postgres');
create temp table r_ as select :first_save::bigint as first_save, (test.last_rev('rules_v2')).id as latest,
                                (select min(id) from public.app_config_revisions where key = 'rules_v2' and op = 'added') as added;
grant select on r_ to authenticated;
select test.as_('00000000-0000-0000-0000-000000003102');
select test.err($$select public.admin_config_rollback(-1)$$, 'P0002', 'an unknown revision is refused');
select test.err($$select public.admin_config_rollback((select first_save from r_), 'sideways')$$, '22023', 'restore must be previous or new');
select test.err($$select public.admin_config_rollback((select first_save from r_), null)$$, '22023', 'restore may not be null');
select test.err($$select public.admin_config_rollback((select first_save from r_), 'previous', (select first_save from r_) - 1)$$, '40001',
                'a stale expected_latest is refused', 'reload and try again');
select test.ok(test.value('rules_v2')->'rules'->0->>'note' = 'b88', '... and changes nothing');
select test.err($$select public.admin_config_rollback((select first_save from r_), 'previous', (select first_save from r_))$$, '40001',
                'expected_latest naming an older revision of the key is refused');
select test.ok((public.admin_config_rollback((select first_save from r_), 'previous', (select latest from r_)))::jsonb->'value' = '{"schema": 1, "rules": []}',
               'an editor rolls back the save (expected_latest current)');
select test.ok(test.value('rules_v2') = '{"schema": 1, "rules": []}', 'rules_v2 is back to no rules');
select test.ok((test.last_rev('rules_v2')).rollback_of = (select first_save from r_) and (test.last_rev('rules_v2')).op = 'changed'
               and (test.last_rev('rules_v2')).changed_by = '00000000-0000-0000-0000-000000003102'
               and (test.last_rev('rules_v2')).new_value = '{"schema": 1, "rules": []}', 'the rollback is itself a revision, marked rollback_of');
select test.as_('postgres');
select test.ok(exists (select 1 from public.admin_audit_log where action = 'config_rolled_back' and target_id = 'rules_v2'
                        and details->>'rolled_back' = (select first_save from r_)::text and (details->>'revision')::bigint = (test.last_rev('rules_v2')).id),
               'the audit log records config_rolled_back with both revisions');
select test.as_('00000000-0000-0000-0000-000000003102');
select test.err($$select public.admin_config_rollback((select first_save from r_))$$, '22023', 'rolling back to the value it already has is refused', 'already has that value');
select test.ok((public.admin_config_rollback((select first_save from r_), 'new'))::jsonb->'value'->'rules'->0->>'note' = 'b88', 'restore new: back to that version');
select test.err($$select public.admin_config_rollback((select added from r_))$$, '22023', 'the revision that added a key has no previous value (rollback never deletes)', 'no previous value');
-- A rollback goes through the same checks: restoring min_build 95 while latest_build is 90 again is refused.
select test.ok(test.rows($$update public.app_config set value = value || '{"ios": 90}' where key = 'min_build'$$) = 1
               and test.rows($$update public.app_config set value = value || '{"ios": 90}' where key = 'latest_build'$$) = 1, 'gates at 90/90');
select test.err($$select public.admin_config_rollback((select id from public.app_config_revisions where key = 'min_build' and new_value->'ios' = '95' order by id desc limit 1), 'new')$$,
                '22023', 'a rollback that would put min_build above latest_build is refused', 'above latest_build');
select test.ok(test.value('min_build')->'ios' = '90', '... and changes nothing');
-- A removed row comes back.
select test.as_('postgres');
delete from public.app_config where key = 'endpoints';
select test.ok((test.last_rev('endpoints')).op = 'removed' and (test.last_rev('endpoints')).changed_by is null and (test.last_rev('endpoints')).new_value is null
               and (test.last_rev('endpoints')).changed_via = session_user::text,
               'a removal by the owner (a migration) is recorded, with no account and the database login');
select test.as_('00000000-0000-0000-0000-000000003101');  -- owner
select test.ok((public.admin_config_rollback((test.last_rev('endpoints')).id))::jsonb->'value' = '{}' and test.value('endpoints') = '{}',
               'an owner rolls back a removal: the row is back');
select test.ok((test.last_rev('endpoints')).op = 'added' and (test.last_rev('endpoints')).rollback_of is not null, '... recorded as added, marked rollback_of');
select test.err($$select public.admin_config_rollback((select id from public.app_config_revisions where key = 'endpoints' and op = 'removed'), 'new')$$,
                '22023', 'restoring the new side of a removal is refused (rollback never deletes)', 'no new value');
-- Two-factor required and this session not aal2: refused like every other write.
select test.as_('postgres');
update kova_private.settings set value = 'true' where key = 'require_admin_mfa';
select test.as_('00000000-0000-0000-0000-000000003101');
select test.err($$select public.admin_config_rollback((select first_save from r_), 'new')$$, '42501', 'with two-factor required, an aal1 owner cannot roll back');
select test.as_('postgres');
update kova_private.settings set value = 'false' where key = 'require_admin_mfa';

-- =====================================================================================================
-- 7. History is append-only and its marker cannot be pointed at another key
-- =====================================================================================================
select test.as_('postgres');
select test.err($$insert into public.app_config_revisions (key, op, new_value) values ('rules_v2', 'added', '{}')$$, '42501', 'not even the owner inserts history directly');
select test.err($$update public.app_config_revisions set new_value = '{}' where key = 'rules_v2'$$, '42501', 'history cannot be edited');
select test.err($$delete from public.app_config_revisions where key = 'rules_v2'$$, '42501', 'history cannot be deleted');
select test.err($$update public.app_config_revisions set changed_by = null where changed_by = '00000000-0000-0000-0000-000000003102'$$, '42501',
               'not even changed_by can be edited');
delete from public.admin_users where user_id = '00000000-0000-0000-0000-000000003102';
delete from auth.users where id = '00000000-0000-0000-0000-000000003102';
select test.ok((select count(*) from public.app_config_revisions where changed_by = '00000000-0000-0000-0000-000000003102') > 0,
               'deleting an account that wrote revisions works, and its revisions still name it (as the audit log does)');
select set_config('kova.config_rollback_of', (select min(id) from public.app_config_revisions where key = 'features')::text, true);
update public.app_config set value = value || '{"ios": 91}' where key = 'latest_build';
select test.ok((test.last_rev('latest_build')).rollback_of is null, 'a rollback marker naming another key''s revision is ignored');
select set_config('kova.config_rollback_of', '', true);
select test.ok((select count(*) from public.app_config_revisions where not (
                   (op = 'added' and previous_value is null and new_value is not null)
                or (op = 'changed' and previous_value is not null and new_value is not null)
                or (op = 'removed' and previous_value is not null and new_value is null))) = 0, 'every revision''s values fit its op');

-- =====================================================================================================
\o
select n, msg from test.results where not ok order by n;
do $$ begin
    if exists (select 1 from test.results where not ok) then raise exception '% test(s) failed', (select count(*) from test.results where not ok); end if;
    raise notice 'ok - 0031: % checks passed', (select count(*) from test.results);
end $$;
rollback;
