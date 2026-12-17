-- Tests for migration 0030 (traffic_reports.reporter_count). Run by supabase/tests/run.sh after 0030.
-- One transaction, rolled back, so it can run again (after a re-apply, a 0027 re-run, the iOS schema).
\set ON_ERROR_STOP 1
\o /dev/null
begin;
set local timezone = 'UTC';

create schema test;
grant usage on schema test to anon, authenticated, service_role;
create table test.results (n serial primary key, ok boolean not null, msg text not null);
grant all on test.results to anon, authenticated, service_role;
grant usage on sequence test.results_n_seq to anon, authenticated, service_role;
-- Act as someone: 'postgres' (the owner), 'anon', 'service', or a user id (authenticated, aal1).
create function test.as_(who text) returns void language plpgsql as $$
begin
    execute 'reset role';
    perform set_config('request.headers', json_build_object('cf-connecting-ip', '203.0.113.30')::text, true);
    if who = 'postgres' then
        perform set_config('request.jwt.claims', '', true);
    elsif who = 'anon' then
        perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
        execute 'set local role anon';
    elsif who = 'service' then
        perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
        execute 'set local role service_role';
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
create function test.err(stmt text, code text, msg text) returns void language plpgsql as $$
begin
    execute stmt;
    perform test.ok(false, msg || ' (no error)');
exception when others then
    perform test.ok(sqlstate = code, msg || ' (got ' || sqlstate || ': ' || sqlerrm || ')');
end $$;
-- What the current caller reads for one report (invoker: runs as whoever is acting).
create function test.rc(report uuid) returns integer language sql as $$
    select reporter_count from public.traffic_reports where id = report $$;
create function test.seen(report uuid) returns boolean language sql as $$
    select exists (select 1 from public.traffic_reports where id = report) $$;
-- id -> reporter_count for everything the caller sees with a 3030 id (a fixed string, for comparisons).
create function test.filed_by(who uuid) returns bigint language sql security definer set search_path = ''
as $$ select count(*) from kova_private.traffic_reports where user_id = who $$;
create function test.counts() returns text language sql as $$
    select string_agg(id::text || '=' || coalesce(reporter_count::text, 'null'), ',' order by id)
      from public.traffic_reports where id::text like '3030%' $$;
grant execute on all functions in schema test to anon, authenticated, service_role;

-- Metres to degrees on 0030's sphere (6,371,008.8 m): north, and east at a latitude.
create function test.north(m double precision) returns double precision language sql immutable as $$ select m / 111195.0802 $$;
create function test.east(m double precision, lat double precision) returns double precision language sql immutable
as $$ select m / (111195.0802 * cos(radians(lat))) $$;

update kova_private.settings set value = 'false' where key = 'require_admin_mfa';
-- An owner and a viewer (both admins), and drivers d1..d7 (a few days old, so 10 reports an hour each).
insert into auth.users (id, email, created_at) values
    ('00000000-0000-0000-0000-0000000030a1', 'rc-owner@kova.test', now() - interval '30 days'),
    ('00000000-0000-0000-0000-0000000030a3', 'rc-viewer@kova.test', now() - interval '30 days'),
    ('00000000-0000-0000-0000-0000000030d1', 'rc-d1@example.com', now() - interval '3 days'),
    ('00000000-0000-0000-0000-0000000030d2', 'rc-d2@example.com', now() - interval '3 days'),
    ('00000000-0000-0000-0000-0000000030d3', 'rc-d3@example.com', now() - interval '3 days'),
    ('00000000-0000-0000-0000-0000000030d4', 'rc-d4@example.com', now() - interval '3 days'),
    ('00000000-0000-0000-0000-0000000030d5', 'rc-d5@example.com', now() - interval '3 days'),
    ('00000000-0000-0000-0000-0000000030d6', 'rc-d6@example.com', now() - interval '3 days'),
    ('00000000-0000-0000-0000-0000000030d7', 'rc-d7@example.com', now() - interval '3 days');
insert into public.admin_users (user_id, role) values
    ('00000000-0000-0000-0000-0000000030a1', 'owner'), ('00000000-0000-0000-0000-0000000030a3', 'viewer');

-- =========================================================================================================
-- Shape, options, grants: what 0027 had, plus one integer at the end
-- =========================================================================================================
select test.ok((select array_agg(attname::text || ':' || format_type(atttypid, atttypmod) order by attnum) from pg_attribute
                 where attrelid = 'public.traffic_reports'::regclass and attnum > 0 and not attisdropped)
               = array['id:uuid', 'user_id:uuid', 'kind:text', 'latitude:double precision', 'longitude:double precision',
                       'created_at:timestamp with time zone', 'reporter_count:integer'],
               'the view keeps its six columns in order and appends reporter_count integer (no other new column)');
select test.ok((select relkind = 'v' and 'security_barrier=true' = any (reloptions) and 'security_invoker=false' = any (reloptions)
                       and pg_get_userbyid(relowner) = 'postgres'
                  from pg_class where oid = 'public.traffic_reports'::regclass),
               'still an owner-run security-barrier view owned by postgres');
select test.ok(position('00000000-0000-0000-0000-000000000000' in pg_get_viewdef('public.traffic_reports'::regclass)) > 0,
               'the view still masks other reporters');
select test.ok((select array_agg(tgname::text || ':' || tgfoid::regproc::text order by tgname) from pg_trigger
                 where tgrelid = 'public.traffic_reports'::regclass and not tgisinternal)
               = array['traffic_reports_delete:traffic_reports_delete', 'traffic_reports_insert:traffic_reports_insert',
                       'traffic_reports_insert_count:kova_private.traffic_reports_insert_count'],
               'the INSTEAD OF insert and delete triggers are 0027''s, plus only the count read-back (which fires after the insert)');
select test.ok((select not prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = 'kova_private.traffic_reports_insert_count()'::regprocedure)
               and not has_function_privilege('authenticated', 'kova_private.traffic_reports_insert_count()', 'execute')
               and not has_function_privilege('anon', 'kova_private.traffic_reports_insert_count()', 'execute'),
               'the read-back runs with the filer''s rights (not security definer), pinned search_path, not callable by the API roles');
select test.ok(has_table_privilege('authenticated', 'public.traffic_reports', 'select')
               and has_table_privilege('authenticated', 'public.traffic_reports', 'insert')
               and has_table_privilege('authenticated', 'public.traffic_reports', 'delete')
               and not has_table_privilege('authenticated', 'public.traffic_reports', 'update, truncate, references, trigger'),
               'authenticated: select, insert, delete (no update)');
select test.ok(has_table_privilege('anon', 'public.traffic_reports', 'select')
               and not has_table_privilege('anon', 'public.traffic_reports', 'insert, update, delete, truncate, references, trigger'),
               'anon: select only');
select test.ok(has_table_privilege('service_role', 'public.traffic_reports', 'select')
               and has_table_privilege('service_role', 'public.traffic_reports', 'insert')
               and has_table_privilege('service_role', 'public.traffic_reports', 'update')
               and has_table_privilege('service_role', 'public.traffic_reports', 'delete')
               and has_table_privilege('service_role', 'public.traffic_reports', 'truncate'),
               'service_role: all');
select test.ok(has_column_privilege('authenticated', 'public.traffic_reports', 'reporter_count', 'select')
               and has_column_privilege('anon', 'public.traffic_reports', 'reporter_count', 'select')
               and not has_column_privilege('authenticated', 'public.traffic_reports', 'reporter_count', 'update'),
               'reporter_count is readable under the same grants (and not writable)');
select test.ok((select array_agg(a.privilege_type::text order by a.privilege_type)
                  from pg_class c, aclexplode(c.relacl) a
                 where c.oid = 'public.traffic_reports'::regclass and a.grantee = 'authenticated'::regrole)
               = array['DELETE', 'INSERT', 'SELECT'] and
               (select array_agg(a.privilege_type::text order by a.privilege_type)
                  from pg_class c, aclexplode(c.relacl) a
                 where c.oid = 'public.traffic_reports'::regclass and a.grantee = 'anon'::regrole)
               = array['SELECT'] and
               not exists (select 1 from pg_class c, aclexplode(c.relacl) a where c.oid = 'public.traffic_reports'::regclass and a.grantee = 0),
               'the view''s ACL is exactly 0027''s for the browser roles (nothing for PUBLIC)');
select test.ok(not has_table_privilege('anon', 'kova_private.traffic_reports', 'select, insert, update, delete')
               and not has_table_privilege('authenticated', 'kova_private.traffic_reports', 'select, insert, update, delete')
               and not has_schema_privilege('authenticated', 'kova_private', 'usage'),
               'browser roles still cannot reach the base table or kova_private');
select test.ok(exists (select 1 from pg_indexes where schemaname = 'kova_private' and indexname = 'traffic_reports_kind_cell_idx')
               and not exists (select 1 from pg_indexes where schemaname = 'kova_private' and indexname = 'traffic_reports_kind_recent_idx'),
               'the (kind, latitude cell, created_at) index exists (and the earlier revision''s does not)');

-- =========================================================================================================
-- Fixtures, written straight to the base table (fixed times and places)
-- =========================================================================================================
-- Cluster A, (40, -73), Hazard unless said:
--   a1 d1 at the spot (10 min ago)              a2 d2 50 m north (20 min)      a3 d2 again 10 m north (5 min)
--   a4 d3 70 m south (outside 60 m of a1-a3)    a5 d4 Accident at the spot     a6 d5 at the spot, 2h05m ago (expired)
--   a7 d6 at the spot, hidden for review
insert into kova_private.traffic_reports (id, user_id, kind, latitude, longitude, created_at) values
    ('30300000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000030d1', 'Hazard', 40, -73, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000030d2', 'Hazard', 40 + test.north(50), -73, now() - interval '20 minutes'),
    ('30300000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000030d2', 'Hazard', 40 + test.north(10), -73, now() - interval '5 minutes'),
    ('30300000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000030d3', 'Hazard', 40 - test.north(70), -73, now() - interval '15 minutes'),
    ('30300000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000030d4', 'Accident', 40, -73, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000030d5', 'Hazard', 40, -73, now() - interval '2 hours 5 minutes'),
    ('30300000-0000-0000-0000-0000000000a7', '00000000-0000-0000-0000-0000000030d6', 'Hazard', 40, -73, now() - interval '15 minutes');
update kova_private.traffic_reports set hidden_at = now(), hidden_reason = 'flags' where id = '30300000-0000-0000-0000-0000000000a7';
-- Cluster B, (41, -73), Hazard: the 60 m edge. b1 d1 at the spot, b2 d2 59.5 m east, b3 d3 60.5 m east (1 m from b2).
insert into kova_private.traffic_reports (id, user_id, kind, latitude, longitude, created_at) values
    ('30300000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000030d1', 'Hazard', 41, -73, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000030d2', 'Hazard', 41, -73 + test.east(59.5, 41), now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000030d3', 'Hazard', 41, -73 + test.east(60.5, 41), now() - interval '10 minutes');
-- Cluster C: the antimeridian, 22 m apart across it. Cluster D: latitude 80, 50 m apart east-west (0.0026 degrees of
-- longitude, far wider than the latitude band).
insert into kova_private.traffic_reports (id, user_id, kind, latitude, longitude, created_at) values
    ('30300000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000030d1', 'Accident', 0, 179.9999, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000030d2', 'Accident', 0, -179.9999, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000030d1', 'Road Closed', 80, 10, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000030d2', 'Road Closed', 80, 10 + test.east(50, 80), now() - interval '10 minutes');
-- Cluster E, (42, -73), Hazard: the two-hour edge. e1 d1 1h59m ago, e2 d2 exactly 2h ago (out: the window is
-- "more recent than"), e3 d3 2h and a second ago, e4 d4 four minutes ahead (a phone clock; inside the window).
insert into kova_private.traffic_reports (id, user_id, kind, latitude, longitude, created_at) values
    ('30300000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000030d1', 'Hazard', 42, -73, now() - interval '1 hour 59 minutes'),
    ('30300000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000030d2', 'Hazard', 42, -73, now() - interval '2 hours'),
    ('30300000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000030d3', 'Hazard', 42, -73, now() - interval '2 hours 1 second'),
    ('30300000-0000-0000-0000-0000000000e4', '00000000-0000-0000-0000-0000000030d4', 'Hazard', 42, -73, now() + interval '4 minutes');
-- Cluster G, (44, -73): one driver filing the same Hazard five times (the spoof S2 is about) and a sixth time 30 m
-- away. Each counts one reporter.
insert into kova_private.traffic_reports (id, user_id, kind, latitude, longitude, created_at)
select ('30300000-0000-0000-0000-0000000000f' || i)::uuid, '00000000-0000-0000-0000-0000000030d6', 'Hazard',
       44 + case when i = 6 then test.north(30) else 0 end, -73, now() - make_interval(mins => i)
  from generate_series(1, 6) i;
-- Cluster H, (45, -73), Hazard: d1 and d2 together; d2 is blocked later. Cluster P: the pole, 22 m apart on
-- opposite meridians. Clusters K and S: 50 m apart across a 0.001-degree latitude cell edge, north and south.
insert into kova_private.traffic_reports (id, user_id, kind, latitude, longitude, created_at) values
    ('30300000-0000-0000-0000-0000000000b8', '00000000-0000-0000-0000-0000000030d1', 'Hazard', 45, -73, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000b9', '00000000-0000-0000-0000-0000000030d2', 'Hazard', 45, -73, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000a8', '00000000-0000-0000-0000-0000000030d2', 'Accident', 47, -73, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000c8', '00000000-0000-0000-0000-0000000030d1', 'Slow Traffic', 89.9999, 0, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000c9', '00000000-0000-0000-0000-0000000030d2', 'Slow Traffic', 89.9999, 180, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000d8', '00000000-0000-0000-0000-0000000030d1', 'Hazard', 46.0009, -73, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000d9', '00000000-0000-0000-0000-0000000030d2', 'Hazard', 46.0009 + test.north(50), -73, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000e8', '00000000-0000-0000-0000-0000000030d1', 'Hazard', -33.0009, 151, now() - interval '10 minutes'),
    ('30300000-0000-0000-0000-0000000000e9', '00000000-0000-0000-0000-0000000030d2', 'Hazard', -33.0009 - test.north(50), 151, now() - interval '10 minutes');

-- =========================================================================================================
-- Counting, as a driver who sees other people's reports masked (d7 has no report of their own here)
-- =========================================================================================================
select test.as_('00000000-0000-0000-0000-0000000030d7');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a1') = 2,
               'a1: d1 and d2 within 60 m count 2 (computed before masking: both show as the zero id)');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a2') = 2 and test.rc('30300000-0000-0000-0000-0000000000a3') = 2,
               'd2''s two reports count d2 once, and the row''s own author is included');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a4') = 1, 'a report 70 m away is not within 60 m: a4 counts only its author');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a5') = 1, 'another kind at the same spot does not count (a5 Accident: 1; a1 Hazard unaffected)');
select test.ok(not test.seen('30300000-0000-0000-0000-0000000000a6') and not test.seen('30300000-0000-0000-0000-0000000000a7'),
               'others'' expired and hidden reports stay invisible to a driver, as in 0027');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000b1') = 2 and test.rc('30300000-0000-0000-0000-0000000000b2') = 3
               and test.rc('30300000-0000-0000-0000-0000000000b3') = 2,
               '59.5 m counts and 60.5 m does not (b1: 2, b2: 3, b3: 2)');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000c1') = 2 and test.rc('30300000-0000-0000-0000-0000000000c2') = 2,
               'reports 22 m apart across the antimeridian count each other');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000d1') = 2 and test.rc('30300000-0000-0000-0000-0000000000d2') = 2,
               'at latitude 80, 50 m east-west (0.0026 degrees of longitude) still counts');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000c8') = 2 and test.rc('30300000-0000-0000-0000-0000000000c9') = 2,
               'at the pole, reports 22 m apart on opposite meridians count each other');
select test.ok((select floor(latitude * 1000) from public.traffic_reports where id = '30300000-0000-0000-0000-0000000000d8')
                 <> (select floor(latitude * 1000) from public.traffic_reports where id = '30300000-0000-0000-0000-0000000000d9')
               and (select floor(latitude * 1000) from public.traffic_reports where id = '30300000-0000-0000-0000-0000000000e8')
                 <> (select floor(latitude * 1000) from public.traffic_reports where id = '30300000-0000-0000-0000-0000000000e9')
               and test.rc('30300000-0000-0000-0000-0000000000d8') = 2 and test.rc('30300000-0000-0000-0000-0000000000d9') = 2
               and test.rc('30300000-0000-0000-0000-0000000000e8') = 2 and test.rc('30300000-0000-0000-0000-0000000000e9') = 2,
               'reports 50 m apart in neighbouring latitude cells count each other (north and south of the equator)');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000e1') = 2 and test.rc('30300000-0000-0000-0000-0000000000e4') = 2,
               'the window: 1h59m ago and 4 minutes ahead count; exactly 2h and 2h01s ago do not');
select test.ok(not test.seen('30300000-0000-0000-0000-0000000000e2') and not test.seen('30300000-0000-0000-0000-0000000000e3'),
               'reports at and past two hours are not visible to other drivers');
select test.ok((select bool_and(reporter_count = 1) and count(*) = 6 from public.traffic_reports where id::text like '30300000-0000-0000-0000-0000000000f%'),
               'one driver filing the same report six times (five at one spot) confirms nothing: every row counts 1');
select test.ok((select count(*) = 0 from public.traffic_reports where id::text like '3030%' and reporter_count is null),
               'every active row a driver sees has a count');

-- No additional identities: a driver sees only their own id or the zero id, whatever they ask for.
select test.ok((select count(*) = 0 from public.traffic_reports
                 where user_id not in ('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-0000000030d7')),
               'a driver sees no reporter id but the zero id (and their own)');
select test.ok((select count(*) = 0 from public.traffic_reports where reporter_count > 0 and user_id <> '00000000-0000-0000-0000-000000000000'),
               'filtering on reporter_count does not unmask anyone');
select test.err($$select * from kova_private.traffic_reports$$, '42501', 'a driver still cannot read the base table');
select test.err($$update public.traffic_reports set reporter_count = 9$$, '0A000', 'reporter_count cannot be written (a computed column of the view)');
select test.err($$update public.traffic_reports set kind = 'Hazard'$$, '42501', 'reports still cannot be updated');

-- =========================================================================================================
-- Own reports (masked view of the author)
-- =========================================================================================================
select test.as_('00000000-0000-0000-0000-0000000030d1');
select test.ok((select user_id = '00000000-0000-0000-0000-0000000030d1' and reporter_count = 2 from public.traffic_reports
                 where id = '30300000-0000-0000-0000-0000000000a1'),
               'the author sees their own id and the same count, themselves included');
select test.ok((select user_id = '00000000-0000-0000-0000-000000000000' from public.traffic_reports where id = '30300000-0000-0000-0000-0000000000a2'),
               'the author still sees d2 masked');
select test.as_('00000000-0000-0000-0000-0000000030d5');
select test.ok(test.seen('30300000-0000-0000-0000-0000000000a6') and test.rc('30300000-0000-0000-0000-0000000000a6') is null,
               'an author sees their own expired report with a null count (it never steers)');
select test.as_('00000000-0000-0000-0000-0000000030d6');
select test.ok(not test.seen('30300000-0000-0000-0000-0000000000a7'), 'an author does not see their own report while it is hidden for review');

-- =========================================================================================================
-- Admins: every row and real ids, the same counts; expired and hidden rows have no count
-- =========================================================================================================
select test.as_('00000000-0000-0000-0000-0000000030d7');
create temp table driver_counts on commit drop as select test.counts() as c;
select test.as_('00000000-0000-0000-0000-0000000030a1');
select test.ok((select user_id = '00000000-0000-0000-0000-0000000030d6' and reporter_count is null from public.traffic_reports
                 where id = '30300000-0000-0000-0000-0000000000a7'),
               'an owner sees the hidden report with its real reporter and a null count');
select test.ok((select user_id = '00000000-0000-0000-0000-0000000030d5' and reporter_count is null from public.traffic_reports
                 where id = '30300000-0000-0000-0000-0000000000a6')
               and test.rc('30300000-0000-0000-0000-0000000000e2') is null and test.rc('30300000-0000-0000-0000-0000000000e3') is null,
               'an owner sees expired reports with a null count');
select test.ok((select string_agg(id::text || '=' || coalesce(reporter_count::text, 'null'), ',' order by id)
                  from public.traffic_reports where id::text like '3030%'
                   and id not in ('30300000-0000-0000-0000-0000000000a6', '30300000-0000-0000-0000-0000000000a7',
                                  '30300000-0000-0000-0000-0000000000e2', '30300000-0000-0000-0000-0000000000e3'))
               = (select c from driver_counts),
               'every row a driver also sees has the same count for an owner (the count does not depend on the caller)');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a1') = 2,
               'hidden and expired reports are not counted for admins either (a1 is still 2)');
create temp table owner_counts on commit drop as select test.counts() as c;
select test.as_('00000000-0000-0000-0000-0000000030a3');
select test.ok(test.counts() = (select c from owner_counts) and test.rc('30300000-0000-0000-0000-0000000000a7') is null
               and (select user_id = '00000000-0000-0000-0000-0000000030d1' from public.traffic_reports where id = '30300000-0000-0000-0000-0000000000a1'),
               'a viewer reads what an owner reads: every row, real ids, the same counts (null for hidden and expired rows)');
-- An admin whose two-factor is required but missing reads as a driver (0027's is_admin), counts included.
select test.as_('postgres');
update kova_private.settings set value = 'true' where key = 'require_admin_mfa';
select test.as_('00000000-0000-0000-0000-0000000030a1');
select test.ok(not test.seen('30300000-0000-0000-0000-0000000000a7') and test.counts() = (select c from driver_counts)
               and (select user_id = '00000000-0000-0000-0000-000000000000' from public.traffic_reports where id = '30300000-0000-0000-0000-0000000000a1'),
               'an owner without the required second factor reads exactly what a driver reads');
select test.as_('postgres');
update kova_private.settings set value = 'false' where key = 'require_admin_mfa';

-- Signed out: nothing, as before. Service role through the API (no user): nothing, as before.
select test.as_('anon');
select test.ok((select count(*) = 0 from public.traffic_reports), 'anon reads no reports (reporter_count included)');
select test.as_('service');
select test.ok((select count(*) = 0 from public.traffic_reports), 'the service role with no user reads no rows through the view, as in 0027');

-- =========================================================================================================
-- Hidden for review and restored; withdrawn
-- =========================================================================================================
select test.as_('postgres');
update kova_private.traffic_reports set hidden_at = null, hidden_reason = null where id = '30300000-0000-0000-0000-0000000000a7';
select test.as_('00000000-0000-0000-0000-0000000030d7');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a1') = 3 and test.rc('30300000-0000-0000-0000-0000000000a7') = 3,
               'a report an editor restores counts again (a1: d1, d2, d6)');
select test.as_('postgres');
update kova_private.traffic_reports set hidden_at = now(), hidden_reason = 'flags' where id = '30300000-0000-0000-0000-0000000000a7';
select test.as_('00000000-0000-0000-0000-0000000030d7');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a1') = 2, 'hidden again, it stops counting');

-- Filed through the view (0027's insert trigger, unchanged), then withdrawn through the view.
create temp table filed (id uuid, user_id uuid, reporter_count integer) on commit drop;
grant all on filed to authenticated;
with x as (insert into public.traffic_reports (kind, latitude, longitude) values ('Hazard', 40, -73) returning id, user_id, reporter_count)
insert into filed select * from x;
select test.ok((select user_id = '00000000-0000-0000-0000-0000000030d7' and id is not null from filed)
               and test.filed_by('00000000-0000-0000-0000-0000000030d7') = 1,
               'the insert path is 0027''s: one row filed, a server-made id, the caller as reporter');
select test.ok((select reporter_count from filed) = 3,
               'INSERT ... RETURNING carries the new report''s real count, its filer included (d1, d2, d7)');
select test.ok(test.rc((select id from filed)) = 3 and test.rc('30300000-0000-0000-0000-0000000000a1') = 3,
               'the new report counts for its neighbours too (a1: d1, d2, d7)');
with x as (insert into public.traffic_reports (kind, latitude, longitude, reporter_count) values ('Hazard', 40, -73, 99) returning reporter_count)
select test.ok((select reporter_count from x) = 3, 'a reporter_count sent with an insert is ignored: RETURNING gives the real count (d7 counts once)');
select test.ok((select count(*) = 2 and bool_and(reporter_count = 3) from public.traffic_reports
                 where user_id = '00000000-0000-0000-0000-0000000030d7'),
               'both of d7''s reports read 3: one driver counts once');
select test.as_('00000000-0000-0000-0000-0000000030d6');
select test.err($$insert into public.traffic_reports (kind, latitude, longitude) values ('Hazard', 95, -73)$$, '22023',
                'the insert trigger''s checks still run first (an out-of-range latitude is refused)');
select test.as_('00000000-0000-0000-0000-0000000030d7');
delete from public.traffic_reports where user_id = '00000000-0000-0000-0000-0000000030d7';
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a1') = 2, 'withdrawn reports (deleted through the view) no longer count');
select test.as_('00000000-0000-0000-0000-0000000030d1');
delete from public.traffic_reports where id = '30300000-0000-0000-0000-0000000000a2';
select test.ok(test.seen('30300000-0000-0000-0000-0000000000a2') and test.rc('30300000-0000-0000-0000-0000000000a1') = 2,
               'a driver cannot withdraw someone else''s report (a1 still 2)');

-- Blocked in Moderation: a blocked driver's reports confirm nothing (they stay visible, as before), at once.
select test.ok(test.rc('30300000-0000-0000-0000-0000000000b8') = 2, 'before the block, d1 and d2 confirm each other');
select test.as_('postgres');
insert into public.blocked_reporters (user_id, reason) values ('00000000-0000-0000-0000-0000000030d2', 'spoofing');
select test.as_('00000000-0000-0000-0000-0000000030d7');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000b8') = 1 and test.seen('30300000-0000-0000-0000-0000000000b9')
               and test.rc('30300000-0000-0000-0000-0000000000b9') = 2,
               'once d2 is blocked, d2 confirms nobody else: d1''s report counts 1; d2''s (still shown) counts d2 and the real second reporter d1');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a1') = 1, '... everywhere (a1 drops to d1 alone)');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a8') = 1,
               'a blocked author alone still counts on their own row (1, never 0, so a block is not revealed)');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000c2') = 2 and test.rc('30300000-0000-0000-0000-0000000000c1') = 1,
               '... and only there: across the antimeridian, d1''s report no longer counts blocked d2');
select test.ok((select count(*) = 0 from public.traffic_reports where reporter_count = 0), 'no visible row ever reads 0');
select test.as_('postgres');
delete from public.blocked_reporters where user_id = '00000000-0000-0000-0000-0000000030d2';
select test.as_('00000000-0000-0000-0000-0000000030d7');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000b8') = 2, 'unblocked, d2 counts again');

-- A row with no reporter (a legacy row; the column is NOT NULL today) is shown but adds nobody.
select test.as_('postgres');
alter table kova_private.traffic_reports alter column user_id drop not null;
insert into kova_private.traffic_reports (id, user_id, kind, latitude, longitude, created_at)
values ('30300000-0000-0000-0000-0000000000a9', null, 'Hazard', 40, -73, now() - interval '1 minute');
select test.as_('00000000-0000-0000-0000-0000000030d7');
select test.ok(test.rc('30300000-0000-0000-0000-0000000000a1') = 2 and test.rc('30300000-0000-0000-0000-0000000000a9') = 2,
               'a report with no reporter id is not counted (only non-null reporter ids are)');

-- The plan: with a realistic spread of reports (5,000 over the last week, 2,000 of them active, none near the
-- clusters above) and fresh statistics, each count is looked up through traffic_reports_kind_cell_idx, not the
-- apps' created_at area index (which reads every active report of the kind for each row).
select test.as_('postgres');
insert into kova_private.traffic_reports (user_id, kind, latitude, longitude, created_at)
select '00000000-0000-0000-0000-0000000030d3', (array['Accident', 'Hazard', 'Road Closed', 'Slow Traffic', 'Speed Trap'])[1 + i % 5],
       30 + (i % 97) * 0.05, -100 + (i % 89) * 0.1, now() - case when i <= 2000 then make_interval(secs => i) else make_interval(hours => 2 + i % 160) end
  from generate_series(1, 5000) i;
analyze kova_private.traffic_reports;
analyze public.blocked_reporters;
create function test.plan(q text) returns text language plpgsql as $$
declare line text; plan text := ''; begin
    for line in execute 'explain (costs off) ' || q loop plan := plan || line || E'\n'; end loop;
    return plan; end $$;
grant execute on function test.plan(text) to authenticated;
select test.as_('00000000-0000-0000-0000-0000000030d7');
create temp table cell_plan on commit drop as
select test.plan($$select reporter_count from public.traffic_reports
                   where latitude between 30 and 35 and longitude between -100 and -95 and created_at > now() - interval '2 hours'$$) as p;
select test.ok((select p ~ 'Index Scan on traffic_reports_kind_cell_idx|Index Scan using traffic_reports_kind_cell_idx'
                       and p ~ 'Index Cond: \(\(kind = r\.kind\) AND \(floor\(\(latitude \* ''1000''::double precision\)\) = ANY' from cell_plan),
               'reporter_count is looked up through traffic_reports_kind_cell_idx on kind and latitude cell (the view''s expression matches the index)');

\o
select n, msg from test.results where not ok order by n;
do $$ begin
    if exists (select 1 from test.results where not ok) then raise exception '% test(s) failed', (select count(*) from test.results where not ok); end if;
    raise notice 'ok - 0030: % checks passed', (select count(*) from test.results);
end $$;
rollback;
